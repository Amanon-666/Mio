'use strict';

// Local read-only discovery. Only command() prepares a launch and never takes
// a prompt or an executable from the caller. The host PTY owns the process.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { promisify } = require('node:util');
const execFile = promisify(require('node:child_process').execFile);
const home = os.homedir();
const claude = process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
const gemini = path.join(home, '.gemini');
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const snippets = new Map();
const stat = file => fs.statSync(file, { throwIfNoEntry: false });

function directories(dir) {
  return fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : [];
}

function executable(name) {
  if (name === 'codex') {
    const cli = process.env.DUAL_REAL_CODEX_BIN;
    if (cli && path.isAbsolute(cli)) {
      const info = stat(cli);
      return info?.isFile() && (info.mode & 0o111) ? cli : undefined;
    }
  }
  const dirs = [path.join(home, '.local/bin'), path.join(gemini, 'bin'),
    ...(process.env.PATH || '').split(path.delimiter), '/opt/homebrew/bin', '/usr/local/bin'];
  for (const dir of dirs.filter(path.isAbsolute)) {
    const file = path.join(dir, name);
    const info = stat(file);
    if (info?.isFile() && (info.mode & 0o111)) return file;
  }
}

function clean(text, limit = 1200) {
  return String(text || '').replace(/\r/g, '').replace(/\x00/g,'')
    .replace(/\b(?:sk-|dual-api-|Bearer\s+)[A-Za-z0-9_.~+/=-]{8,}/gi, '[已隐藏]')
    .trim().slice(0, limit);
}

function state(item, cli, active, reason) {
  const resumeReason = active ? '原会话正在使用中。请在原终端继续，或退出后重新检查。' : reason ||
    (!cli ? '找不到 '+item.source+'，请在项目主机上安装对应 CLI 后重新检查。' : '') ||
    (!path.isAbsolute(item.cwd) ? '原记录缺少项目路径，请在原 CLI 中打开会话并确认目录。' : '') ||
    (!stat(item.cwd)?.isDirectory() ? '原项目目录不可用，请恢复原目录后重新检查。' : '');
  return {...item, active, canResume: !resumeReason, resumeReason};
}

// A .jsonl can contain hundreds of MB of tool output. Only inspect bounded
// windows; discard a partial line when the window cuts through a record.
function records(file, size, start, end) {
  const buffer = Buffer.alloc(end - start);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let n;
  try { n = fs.readSync(fd, buffer, 0, buffer.length, start); }
  finally { fs.closeSync(fd); }
  const lines = buffer.toString('utf8', 0, n).split('\n');
  if (start) lines.shift();
  if (end < size) lines.pop();
  const out = [];
  for (const line of lines) {
    // Skip large tool payloads before parsing. A writer may still be appending
    // the final line while the board is open.
    if (!line || line.length > 256 * 1024 || !/"type"\s*:\s*"(?:user|assistant|relocated|custom-title|last-prompt)"/.test(line)) continue;
    try { out.push(JSON.parse(line)); } catch { /* unfinished record */ }
  }
  return out;
}

function visibleText(value) {
  if (typeof value !== 'string') return '';
  const plain=value.replace(/<(system-reminder|task-notification|teammate-message|thinking|tool_use|tool_result|metadata)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi,'');
  const text = clean(plain,64001);
  if (/^<(?:command-|local-command-|USER_REQUEST)/i.test(text) ||
      /^\[Request interrupted by user/.test(text)) return '';
  return text.length > 64000 ? text.slice(0,64000)+'…（内容已截断）' : text;
}

function claudeMessage(row) {
  if (row.isMeta || row.isSidechain || row.isCompactSummary || row.isApiErrorMessage ||
      row.toolUseResult != null || row.sourceToolAssistantUUID ||
      !['user', 'assistant'].includes(row.type) ||
      (row.message?.role && row.message.role !== row.type)) return;
  const content = row.message?.content;
  if (row.type === 'user' && Array.isArray(content) && content.some(p=>p.type==='tool_result')) return;
  const text = Array.isArray(content)
    ? content.filter(p=>p.type==='text').map(p=>visibleText(p.text)).filter(Boolean).join('\n')
    : visibleText(content);
  if (text) return {role:row.type, text};
}

const count=n=>Number.isSafeInteger(n)&&n>=0?n:undefined;
function claudeTokens(u){
  if(!u)return;
  const input=count(u.input_tokens),cached=count(u.cache_read_input_tokens),output=count(u.output_tokens);
  if(input===undefined&&cached===undefined&&output===undefined)return;
  return {input:input===undefined?undefined:input+(count(u.cache_creation_input_tokens)??0)+(cached??0),cached,output};
}
function claudeWindow(row,model){
  const size=row.model_usage_since_last_result?.[model]?.contextWindow??row.modelUsage?.[model]?.contextWindow;
  if(model&&Number.isSafeInteger(size)&&size>0)return size;
}

// Walk backwards from a byte boundary. Keep at most one partial record, even
// for a multi-megabyte tool result. Decode UTF-8 only after joining the line.
async function claudePage(file,id,before,limit,anchors) {
  // Keep only the newest byte position for a visited message ID. A CLI
  // replay can duplicate a record several pages away from its first copy.
  const seen=snippets.get(file).offsets??=new Map();
  const log=await fs.promises.open(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  const messages=[];
  const block=256*1024;
  let tail=Buffer.alloc(0),notice='',latest;
  try {
    const {size}=await log.stat();
    if(before>size)throw Error('原始会话记录已变化，请重新打开。');
    let end=before??size;
    while(end>0){
      const start=Math.max(0,end-block);
      const chunk=Buffer.allocUnsafe(end-start);
      const {bytesRead}=await log.read(chunk,0,chunk.length,start);
      if(bytesRead!==chunk.length)throw Error('原始会话记录已变化，请重新打开。');
      const data=Buffer.concat([chunk,tail]);
      let right=data.length;
      while(right>0){
        const left=data.lastIndexOf(10,right-1);
        if(left<0&&start>0)break;
        const length=right-left-1;
        const cursor=start+right;
        right=left;
        if(!length)continue;
        if(length>block){
          notice='已略过大型记录，部分消息可能未显示。';
          continue;
        }
        let row;
        try { row=JSON.parse(data.toString('utf8',left+1,left+1+length)); }
        catch {
          notice='部分记录尚未写完或已损坏，请在原终端核对。';
          continue;
        }
        if(row?.sessionId!==id)continue;
        const message=claudeMessage(row);
        if(!message)continue;
        const key=row.uuid||row.message.id;
        if(key&&seen.get(key)>cursor)continue;
        if(key)seen.set(key,cursor);
        // End the next page at the first unseen record.
        if(messages.length===limit)return {messages:messages.reverse(),before:cursor,more:true,notice,...latest};
        if(anchors)message.anchor=key;
        // The native log reports a request, not a whole turn. Only expose
        // counts belonging to the newest visible reply on the current page.
        if(before==null&&!latest&&message.role==='assistant'){
          latest={};
          const counts=claudeTokens(row.message.usage);
          if(counts){
            const model=typeof row.message.model==='string'?clean(row.message.model,140):undefined;
            latest.metrics={scope:'last',...counts};
            if(counts.input!==undefined)latest.context={used:counts.input,model,window:claudeWindow(row,model)};
            if(anchors)Object.assign(message,latest);
          }
        }
        messages.push(message);
      }
      tail=data.subarray(0,Math.max(0,Math.min(right,block+1)));
      end=start;
    }
    return {messages:messages.reverse(),before:null,more:false,notice,...latest};
  } finally { await log.close(); }
}

function claudeEntry(file, id, info) {
  const {size, mtimeMs, mtime} = info;
  const cached = snippets.get(file);
  const same = cached?.ino === info.ino;
  if (same && cached.mtimeMs === mtimeMs && cached.size === size) return cached.item;
  const head = size <= 96 * 1024 ? size : 64 * 1024;
  const rows = records(file, size, 0, head);
  if (size > head) rows.push(...records(file, size, size - 32 * 1024, size));
  const belongs = row => row.sessionId === id && !row.isSidechain;
  let own = rows.filter(belongs);
  // A long first prompt can fill the entire preview. Match the history
  // reader's record limit once, only when the short scan missed the project.
  if(size>head&&!own.some(r=>r.cwd||r.relocatedCwd)){
    const end=Math.min(size,256*1024);
    own=records(file,size,0,end).filter(belongs);
    if(size>end)own.push(...records(file,size,Math.max(0,size-end),size).filter(belongs));
  }
  const cwd = own.findLast(r => r.cwd || r.relocatedCwd);
  const label = own.findLast(r => r.customTitle)?.customTitle ||
    own.filter(r => r.type === 'user').map(claudeMessage).find(Boolean)?.text ||
    own.findLast(r => r.lastPrompt)?.lastPrompt;
  // Large first prompts can push cwd out of both windows. Keep the summary
  // readable but do not guess a directory from Claude's lossy project slug.
  const item = own.length ? {
    provider:'claude', id, source:'Claude Code', cwd:cwd?.relocatedCwd || cwd?.cwd || '',
    title:clean(label, 80).replace(/\s+/g, ' ') || 'Claude Code 会话 '+id.slice(-6), updatedAt:mtime.toISOString()
  } : null;
  snippets.set(file, {mtimeMs, size, ino:info.ino, item, offsets:same&&cached.size<size?cached.offsets:undefined});
  return item;
}

function claudeActive(config=claude) {
  const active = new Set();
  const dir = path.join(config,'sessions');
  for (const f of directories(dir)) {
    if (!f.isFile() || !/^\d+\.json$/.test(f.name)) continue;
    const pid = Number.parseInt(f.name, 10);
    try {
      process.kill(pid, 0);
      const registration = JSON.parse(fs.readFileSync(path.join(dir, f.name), 'utf8'));
      if (registration.sessionId) active.add(registration.sessionId);
    } catch (e) {
      if (!(e instanceof SyntaxError) && !['ESRCH','ENOENT'].includes(e.code)) throw e;
    }
  }
  return active;
}

// Expired temporary workspaces stay addressable by ID, out of the project list.
function expiredTemporary(cwd) {
  return /^\/(?:private\/)?(?:var\/folders|tmp)\//.test(cwd) && !stat(cwd);
}

function claudeRows(wanted,config=claude) {
  const root = path.join(config, 'projects');
  const cli = executable('claude');
  const active = claudeActive(config);
  const rows = [];
  for (const dir of directories(root)) {
    if (!dir.isDirectory()) continue;
    const folder = path.join(root, dir.name);
    // A mounted terminal already identifies the exact log. Avoid enumerating
    // every conversation in every project for each new answer.
    const names = wanted ? [wanted+'.jsonl'] : directories(folder).filter(f=>f.isFile()).map(f=>f.name);
    for (const name of names) {
      if (!name.endsWith('.jsonl')) continue;
      const id = name.slice(0,-6);
      if (!uuid.test(id)) continue;
      const file = path.join(folder, name);
      const info = fs.lstatSync(file,{throwIfNoEntry:false});
      if (!info?.isFile() || !info.size) continue;
      const entry = claudeEntry(file,id,info);
      if (!entry || (!wanted && !active.has(id) && expiredTemporary(entry.cwd))) continue;
      rows.push({item:state(entry,cli,active.has(id)),file,cli});
    }
  }
  return rows;
}

function readDb(file, read) {
  const {DatabaseSync} = require('node:sqlite');
  // Opening a checkpointed WAL database normally can create -shm/-wal even
  // with mode=ro. Use an immutable snapshot only when there is no live WAL.
  const url = pathToFileURL(file);
  url.searchParams.set('mode','ro');
  if (!stat(file+'-wal')?.size) url.searchParams.set('immutable','1');
  const db = new DatabaseSync(url.href,{readOnly:true});
  try { return read(db); }
  finally { db.close(); }
}

function agyCwd(uris) {
  if (!uris) return '';
  try {
    const paths = JSON.parse(uris);
    const uri = Array.isArray(paths) && paths.find(s => typeof s==='string' && s.startsWith('file:///'));
    return uri ? fileURLToPath(uri) : '';
  } catch (e) {
    if(e instanceof SyntaxError||e instanceof URIError||e.code==='ERR_INVALID_URL'||e.code==='ERR_INVALID_FILE_URL_PATH')return '';
    throw e;
  }
}

const aliasFile=path.join(process.env.RELAY_STATE_ROOT||path.join(home,'.local/state/dual-next/studio'),'mio-imports.json');
function aliases(){return stat(aliasFile)?JSON.parse(fs.readFileSync(aliasFile,'utf8')):{}}
// ACP resumes the CLI store only. Keep titles for previously imported CLI
// threads, but never list a desktop conversation as a writable alternative.
function agyRows(wanted,profileHome) {
  const imported=profileHome?{}:aliases();
  const rows = [];
  const cli = executable('agy');
  const source = 'antigravity-cli';
  const folder = path.join(profileHome?path.join(profileHome,'.gemini'):gemini, source);
  const file = path.join(folder,'conversation_summaries.db');
  const index=stat(file);
  if (!index?.isFile()) return [];
  const data = readDb(file, db => db.prepare(
    "SELECT conversation_id, substr(title,1,120) title, substr(preview,1,240) preview," +
    " last_modified_time,workspace_uris,status,not_fully_idle,killed FROM conversation_summaries" +
    " WHERE nesting_depth=0 AND parent_conversation_id='' AND (app_data_dir=? OR app_data_dir='')" +
    " AND (? IS NULL OR conversation_id=?) ORDER BY last_modified_time DESC"
  ).all(source,wanted || null,wanted || null));
  for (const row of data) {
    const id = row.conversation_id;
    if (!uuid.test(id)) continue;
    const log = stat(path.join(folder,'conversations',id+'.db'));
    const title = (clean(imported[id]?.title,80)||clean(row.title,80)||clean(row.preview,80)||
      'AGY 会话 '+id.slice(-6)).replace(/\s+/g,' ');
    const cwd = agyCwd(row.workspace_uris);
    if (!wanted && expiredTemporary(cwd)) continue;
    const active = !row.killed && (Boolean(row.not_fully_idle) || /RUNNING|STREAMING/.test(row.status));
    // A missing timestamp on one imported summary must not discard the
    // entire login's inventory. Prefer its original file over the index.
    const modified=new Date(row.last_modified_time);
    const date=row.last_modified_time&&Number.isFinite(+modified)?modified:log?.mtime||index.mtime;
    const item = {provider:'agy', id, source:'Antigravity CLI',
      title, cwd, copyOf:imported[id]?.original, updatedAt:date.toISOString()};
    const reason=log?.isFile()&&log.size?'':'只找到 Antigravity 索引，请恢复原登录下的会话文件后重新检查。';
    rows.push({item:state(item,cli,active,reason),file,cli,preview:clean(row.preview)});
  }
  return rows;
}

// The app's own search index stores ordinary user/assistant text with UTF-8
// byte offsets. No raw_summary, encrypted transcript, tool trace or tokens.
function agyPage(file,id,before,limit,anchors,since) {
  return readDb(file,db=>{
    const messages=[],steps=new Map();
    const notice='Antigravity 仅显示本机搜索索引里的对话文字，可能不完整。';
    const columns=db.prepare("PRAGMA table_info(conversations_fts)").all().map(r=>r.name);
    if(!['conversation_id','archived','user_body','agent_body','user_step_byte_offsets','agent_step_byte_offsets'].every(k=>columns.includes(k)))
      return {messages,before:null,more:false,notice:'本机缺少可读取的 Antigravity 搜索索引，请在原 CLI 中查看历史正文。'};
    // A step can occur in overlapping index chunks. Prefer the latest copy.
    // Only read bodies for the page being displayed, never the encrypted log.
    const index=db.prepare('SELECT rowid,user_step_byte_offsets,agent_step_byte_offsets '+
      'FROM conversations_fts WHERE conversation_id=? AND archived=0 ORDER BY rowid DESC');
    for(const row of index.iterate(id)){
      for(const name of ['user','agent']){
        const raw=row[name+'_step_byte_offsets'];
        if(!raw?.length)continue;
        let offsets;
        try { offsets=JSON.parse(Buffer.from(raw).toString('utf8')); }
        catch { continue; }
        if(!Array.isArray(offsets)||offsets.some((entry,i)=>!Array.isArray(entry)||
            !Number.isSafeInteger(entry[0])||entry[0]<0||!Number.isSafeInteger(entry[1])||
            entry[1]<0||(i>0&&entry[1]<offsets[i-1][1])))continue;
        for(const [i,[step,pos]] of offsets.entries()){
          const key=2*step+(name==='agent'?1:0);
          if((before!=null&&key>=before)||(since!=null&&key<since)||steps.has(key))continue;
          steps.set(key,{rowid:row.rowid,name,pos,end:offsets[i+1]?.[1]});
        }
      }
    }
    const read=db.prepare('SELECT user_body,agent_body FROM conversations_fts '+
      'WHERE conversation_id=? AND archived=0 AND rowid=?');
    let last,body;
    for(const key of [...steps.keys()].sort((a,b)=>b-a)){
      const {rowid,name,pos,end}=steps.get(key);
      if(rowid!==last){
        const row=read.get(id,rowid);
        if(!row)continue;
        body={user:Buffer.from(row.user_body||''),agent:Buffer.from(row.agent_body||'')};
        last=rowid;
      }
      const bytes=body[name];
      if(pos>=bytes.length||end>bytes.length)continue;
      const raw=bytes.toString('utf8',pos,end??bytes.length);
      const value=name==='user'?raw.match(/^<USER_REQUEST>\s*([\s\S]*?)<\/USER_REQUEST>/)?.[1]??raw:raw;
      const text=visibleText(value);
      if(!text)continue;
      if(messages.length===limit)return {messages:messages.reverse(),before:key+1,more:true,notice};
      messages.push({role:name==='user'?'user':'assistant',text,...(anchors&&{anchor:key})});
    }
    return {messages:messages.reverse(),before:null,more:false,notice};
  });
}

// A personal login owns its own SQLite index and rollouts. Never merge these
// into host discovery, which runs under a different Codex login.
function codexRows(wanted,profileHome){
  const file=path.join(profileHome,'state_5.sqlite');
  if(!stat(file)?.size)return [];
  const data=readDb(file,db=>{
    const fields=db.prepare('PRAGMA table_info(threads)').all();
    if(!fields.length)return [];
    const user=fields.some(f=>f.name==='thread_source')
      ?" AND (thread_source IS NULL OR thread_source IN ('user','agent_created_thread','agent_forked_thread'))":'';
    return db.prepare('SELECT id,cwd,rollout_path,model_provider,substr(title,1,512) title FROM threads '+
      'WHERE archived=0'+user+(wanted?' AND id=?':'')).all(...(wanted?[wanted]:[]));
  });
  if(!data.length)return [];
  const cli=executable('codex'),rows=[];
  const root=path.join(fs.realpathSync(profileHome),'sessions')+path.sep;
  const {readJsonLines}=require('./jsonl');
  const {isSubagentSession}=require('./codex-discovery');
  const {heading,indexRows}=require('./history.cjs');
  const index=path.join(profileHome,'session_index.jsonl'),stamp=stat(index);
  let titles=snippets.get(index);
  if(stamp&&(!titles||titles.ino!==stamp.ino||titles.mtimeMs!==stamp.mtimeMs||titles.size!==stamp.size)){
    const {ino,mtimeMs,size}=stamp;
    titles={ino,mtimeMs,size,names:new Map(indexRows(index).map(r=>[r.id,r.thread_name]))};
    snippets.set(index,titles);
  }
  for(const {id,cwd,rollout_path:log,model_provider:provider,title} of data){
    if(!uuid.test(id)||!log?.endsWith('-'+id+'.jsonl'))continue;
    const info=fs.lstatSync(log,{throwIfNoEntry:false});
    if(!info?.isFile()||!info.size||!fs.realpathSync(log).startsWith(root))continue;
    const [header]=readJsonLines(log,1),meta=header?.payload;
    if(header?.type!=='session_meta'||(meta?.id??meta?.session_id)!==id||isSubagentSession(meta))continue;
    const item={provider:'codex',id,source:'Codex CLI',cwd:cwd||'',nativeOnly:true,
      title:clean(stamp&&titles.names.get(id),96)||heading(title)||'Codex 会话 '+id.slice(-6),updatedAt:info.mtime.toISOString()};
    const reason=provider!=='openai'||meta.model_provider&&meta.model_provider!==provider
      ?'这段会话的模型来源与个人登录不符，请在原 CLI 中核对。':'';
    const active=Date.now()-info.mtimeMs<900000&&running(log);
    rows.push({item:state(item,cli,active,reason),file:log,cli});
  }
  return rows;
}

function unique(rows) {
  const byKey = new Map();
  for (const row of rows.sort((a,b)=>b.item.updatedAt.localeCompare(a.item.updatedAt))) {
    const key = row.item.provider + ':' + row.item.id;
    const prior=byKey.get(key);
    if(!prior)byKey.set(key,row);
    else if(prior.item.cwd!==row.item.cwd)
      Object.assign(prior.item,{canResume:false,resumeReason:'同一登录的多个项目含有这段会话，请在原 CLI 中核对项目后再继续。'});
  }
  return [...byKey.values()];
}

async function list(provider,profileHome) {
  const rows=[];
  if(provider==='codex'&&profileHome)rows.push(...codexRows(undefined,profileHome));
  if(!provider||provider==='claude')rows.push(...claudeRows(undefined,profileHome));
  if(!provider||provider==='agy')rows.push(...agyRows(undefined,profileHome));
  return unique(rows).map(row => row.item);
}

function lookup(provider, id, profileHome) {
  const read=provider==='agy'?agyRows:provider==='claude'?claudeRows:provider==='codex'&&profileHome&&codexRows;
  if(!read||!uuid.test(id))throw Object.assign(Error('无效的会话标识'),{status:400});
  const [row] = unique(read(id,profileHome));
  if (!row) throw Object.assign(Error('当前登录下找不到原会话，请核对原登录和会话文件后刷新列表。'),{status:409});
  return row;
}

function page({item,file},before,limit,anchors=false) {
  if(item.provider==='codex')return require('./history.cjs').profilePage(file,item.id,before,limit);
  return item.provider==='claude'?claudePage(file,item.id,before,limit,anchors):agyPage(file,item.id,before,limit,anchors);
}

// Only sync the increment between opening and closing the same native
// session. A text match is ambiguous when a user has repeated a question.
async function terminalLog({provider,id,cwd,profileHome},since,notice) {
  const row=lookup(provider,id,profileHome);
  if(!row.item.cwd||fs.realpathSync(row.item.cwd)!==cwd)
    throw Error('原项目目录已变化，请在原终端核对记录。');
  if(since===undefined)return (await page(row,null,1,true)).messages.at(-1)?.anchor??null;
  if(since===null)throw Error('打开终端时没有可定位的历史消息，请在原生终端查看完整记录。');
  const pages=[];
  let before=null;
  do{
    // AGY step numbers let one index scan skip all bodies before the cursor.
    const part=provider==='agy'?agyPage(row.file,id,null,Infinity,true,since):await page(row,before,40,true);
    if(part.notice)notice?.(part.notice);
    const index=part.messages.findIndex(m=>m.anchor===since);
    pages.push(part.messages.slice(index+1));
    if(index>=0)return pages.reverse().flat();
    before=part.before;
  }while(before!=null);
  throw Error('原记录中找不到切换到终端时的消息，请在原生终端查看完整记录。');
}

async function history(provider,id,{cwd,source,before,limit=40},profileHome) {
  if(!Number.isSafeInteger(limit)||limit<1||limit>40||
      (before!=null&&(!Number.isSafeInteger(before)||before<0)))throw Error('无效的历史分页参数。');
  const row=lookup(provider,id,profileHome);
  if(source!==row.item.source||typeof cwd!=='string'||cwd!==row.item.cwd&&(!path.isAbsolute(cwd)||!path.isAbsolute(row.item.cwd)||
      fs.realpathSync(cwd)!==fs.realpathSync(row.item.cwd)))throw Error('会话来源或项目目录已变化，请重新打开。');
  return page(row,before,limit);
}

async function detail(provider,id,profileHome,limit=6) {
  const row=lookup(provider,id,profileHome);
  const part=await page(row,null,limit);
  return {...row.item,...part,summary:clean(part.messages.at(-1)?.text||row.preview||row.item.title,320)};
}

async function command(provider,id,env,profileHome) {
  if(provider==='codex')throw Error('请从原个人登录继续 Codex 会话。');
  const {item,cli} = lookup(provider,id,profileHome);
  if (!item.canResume) throw Error(item.resumeReason);
  if (provider === 'agy') {
    const {stdout} = await execFile(cli,[...(profileHome?['--no-server']:[]),'conversations','list','--limit','0'],
      {cwd:item.cwd, env, timeout:8000, maxBuffer:2*1024*1024});
    const status = stdout.split('\n').find(s => s.startsWith(id+' '));
    if (!status || !/^\S+\s+.*?\d{4}-\d\d-\d\d \d\d:\d\d\s+idle\b/.test(status)) {
      throw Error('无法确认原会话空闲，请在 Antigravity 中检查');
    }
  }
  return {file:cli,args:[provider === 'claude' ? '--resume' : '--conversation',id],cwd:item.cwd};
}

// Codex stores thread ancestry in SQLite, but "open" edges survive completed
// turns. Look for lifecycle headers only, never parse tool or image payloads.
const turns = new Map();
const lifecycle = ['task_started','task_complete','turn_aborted'].map(type =>
  Buffer.from('"type":"event_msg","payload":{"type":"' + type + '"'));
const overlap = Math.max(...lifecycle.map(p => p.length));

function running(file) {
  const info = stat(file);
  if (!info?.isFile()) return false;
  const old = turns.get(file);
  const same = old && old.ino === info.ino && info.size >= old.size;
  if (same && old.size === info.size && old.mtime === info.mtimeMs) return old.active;

  // Multi-image turns can exceed 16 MiB. Seed backwards once, stop at the
  // newest marker and remember a byte cursor for subsequent narrow reads.
  const append = same && info.size > old.size;
  const floor = Math.max(0, info.size - 32*1024*1024, append ? old.size - overlap : 0);
  const bytes = Buffer.allocUnsafe(Math.min(info.size-floor, 256*1024));
  let active = append && info.size - old.size < 32*1024*1024 && old.active;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    let end = info.size;
    while (end > floor) {
      const start = Math.max(floor, end - bytes.length);
      const block = bytes.subarray(0, fs.readSync(fd, bytes, 0, end-start, start));
      const [begin, done, aborted] = lifecycle.map(marker => block.lastIndexOf(marker));
      if (Math.max(begin, done, aborted) >= 0) {
        active = begin > Math.max(done, aborted);
        break;
      }
      if (start === floor) break;
      end = start + overlap;
    }
  } finally { fs.closeSync(fd); }
  turns.set(file, {size:info.size, ino:info.ino, mtime:info.mtimeMs, active:Boolean(active)});
  return Boolean(active);
}

function codexActivity() {
  if (process.platform !== 'darwin') return [];
  const native = process.env.DUAL_HISTORY_HOME || path.join(home,'.codex');
  const file = path.join(native,'state_5.sqlite');
  if (!stat(file)?.size) return [];
  const {DatabaseSync} = require('node:sqlite');
  const db = new DatabaseSync(file,{readOnly:true});
  let rows;
  try {
    // The app can create this file before the native schema is installed.
    if (db.prepare("SELECT count(*) n FROM sqlite_schema WHERE name IN ('threads','thread_spawn_edges')").get().n !== 2) return [];
    rows = db.prepare(`
      SELECT t.id, t.rollout_path, t.agent_nickname, t.thread_source,
             coalesce(e.parent_thread_id, CASE WHEN json_valid(t.source)
               THEN json_extract(t.source,'$.subagent.thread_spawn.parent_thread_id') END) AS parent
      FROM threads t LEFT JOIN thread_spawn_edges e ON e.child_thread_id=t.id
      WHERE t.archived=0 AND t.updated_at>=unixepoch()-900
        AND (t.thread_source IS NULL OR t.thread_source IN ('user','subagent','agent_created_thread','agent_forked_thread'))
      ORDER BY t.updated_at DESC LIMIT 64
    `).all();
  } catch (err) {
    if (err.errcode === 5 || err.errcode === 6) return []; // busy or locked; next board poll will see the committed state
    throw err;
  } finally { db.close(); }
  const byId = new Map(rows.map(row=>[row.id,row]));
  const files = new Set(rows.map(r=>r.rollout_path));
  for (const name of turns.keys()) if (!files.has(name)) turns.delete(name);
  const active = rows.filter(r => r.rollout_path && running(r.rollout_path));
  const roots = new Map();
  for (const row of active) {
    if (!row.parent && row.thread_source !== 'subagent') roots.set(row.id,{id:row.id,children:[]});
  }
  for (const child of active) {
    let parent = child.parent;
    for (let i=0; i<rows.length && byId.get(parent)?.parent; i++) parent = byId.get(parent).parent;
    if (parent) roots.get(parent)?.children.push({id:child.id,name:clean(child.agent_nickname,48) || 'Codex'});
  }
  return [...roots.values()];
}

function original(id){
  if(!uuid.test(id))throw Error('无效的线程 ID');
  const {DatabaseSync}=require('node:sqlite');
  const db=new DatabaseSync(path.join(home,'.codex','state_5.sqlite'),{readOnly:true});
  try{return db.prepare('SELECT model_provider,cwd,rollout_path FROM threads WHERE id=? AND archived=0').get(id)}
  finally{db.close()}
}
function active(provider,id,profileHome){
  return provider==='claude'?claudeActive(profileHome).has(id):agyRows(id,profileHome).some(row=>row.item.active);
}
module.exports = {original,lookup,list,detail,history,command,terminalLog,codexActivity,executable,active,claudeTokens,claudeWindow};
