'use strict';

// Local read-only discovery. Only command() prepares a launch and never takes
// a prompt or an executable from the caller. The host PTY owns the process.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { promisify } = require('node:util');
const {execFile:spawnFile} = require('node:child_process');
const execFile = promisify(spawnFile);
const home = os.homedir();
const claude = process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
const gemini = path.join(home, '.gemini');
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const snippets = new Map();
const stat = file => fs.statSync(file, { throwIfNoEntry: false });

function disappeared(error) {
  return ['ENOENT','ENOTDIR','ELOOP'].includes(error.code);
}
function directories(dir) {
  try{return fs.readdirSync(dir,{withFileTypes:true})}
  catch(error){if(disappeared(error))return [];throw error}
}
// Yield between files on a cold scan so PTY input can run between batches.
async function collect(iterable){
  const rows=[];
  let until=performance.now()+8;
  for(const row of iterable){
    if(row)rows.push(row);
    if(performance.now()>=until){
      await new Promise(setImmediate);
      until=performance.now()+8;
    }
  }
  return rows;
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

// What the original CLI is doing with a session it still holds. Any of these
// blocks a second writer, but only `working` means a reply is being produced.
const holds = {
  working:'原终端正在回复，完成后这里会自动更新。',
  waiting:'原终端在等你确认，请回到那里处理。',
  open:'原终端还开着这段对话，目前空闲。可以在那里继续，或退出后在这里接着聊。',
  stale:'Antigravity 的记录停在处理中，但已很久没有更新。请在原终端确认它是否还在运行。'
};
function state(item, cli, hold, reason) {
  const active = Boolean(hold);
  const activity = hold === 'stale' ? 'open' : hold || undefined;
  const resumeReason = holds[hold] || reason ||
    (!cli ? '找不到 '+item.source+'，请在项目主机上安装对应 CLI 后重新检查。' : '') ||
    (!path.isAbsolute(item.cwd) ? '原记录缺少项目路径，请在原 CLI 中打开会话并确认目录。' : '') ||
    (!stat(item.cwd)?.isDirectory() ? '原项目目录不可用，请恢复原目录后重新检查。' : '');
  return {...item, active, activity, canResume: !resumeReason, resumeReason};
}

// A .jsonl can contain hundreds of MB of tool output. Only inspect bounded
// windows; discard a partial line when the window cuts through a record.
function records(fd, size, start, end) {
  const buffer = Buffer.alloc(end - start);
  const n = fs.readSync(fd, buffer, 0, buffer.length, start);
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
  const sentAt = Date.parse(row.timestamp);
  if (text) return {role:row.type, text, ...(sentAt>0&&{sentAt})};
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
          notice='有些记录不完整，完整内容在原终端';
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
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{
    const opened=fs.fstatSync(fd);
    if(opened.dev!==info.dev||opened.ino!==info.ino||opened.size<size)return;
    const head = size <= 96 * 1024 ? size : 64 * 1024;
    const rows = records(fd, size, 0, head);
    if (size > head) rows.push(...records(fd, size, size - 32 * 1024, size));
    const belongs = row => row.sessionId === id && !row.isSidechain;
    let own = rows.filter(belongs);
    // A long first prompt can fill the entire preview. Match the history
    // reader's record limit once, only when the short scan missed the project.
    if(size>head&&!own.some(r=>r.cwd||r.relocatedCwd)){
      const end=Math.min(size,256*1024);
      own=records(fd,size,0,end).filter(belongs);
      if(size>end)own.push(...records(fd,size,Math.max(0,size-end),size).filter(belongs));
    }
    const cwd = own.findLast(r => r.cwd || r.relocatedCwd);
    const {heading} = require('./history.cjs');
    const first = clean(own.filter(r => r.type === 'user').map(claudeMessage).find(Boolean)?.text ||
      own.findLast(r => r.lastPrompt)?.lastPrompt, 4000);
    const label = own.findLast(r => r.customTitle)?.customTitle || heading(first) || first;
    // Large first prompts can push cwd out of both windows. Keep the summary
    // readable but do not guess a directory from Claude's lossy project slug.
    const item = own.length ? {
      provider:'claude', id, source:'Claude Code', cwd:cwd?.relocatedCwd || cwd?.cwd || '',
      title:clean(label, 80).replace(/\s+/g, ' ') || 'Claude Code 会话 '+id.slice(-6), updatedAt:mtime.toISOString()
    } : null;
    snippets.set(file, {mtimeMs, size, ino:info.ino, item, offsets:same&&cached.size<size?cached.offsets:undefined});
    return item;
  }finally{fs.closeSync(fd)}
}

// A crashed CLI leaves its registration behind and the system can hand the
// same pid to another program. That program started after the registration.
const verified=new Map(),verifying=new Map();
const processKey=row=>row.pid+':'+row.startedAt;
async function verifyProcesses(rows){
  const now=Date.now(),pending=new Set(),check=[];
  for(const [key,item] of verified)if(item.until<=now)verified.delete(key);
  for(const row of rows){
    const key=processKey(row);
    if(!Number.isFinite(row.startedAt)||verified.has(key))continue;
    if(verifying.has(key))pending.add(verifying.get(key));else check.push(row);
  }
  if(check.length){
    const work=(async()=>{
      let table;
      try{
        ({stdout:table}=await execFile('/bin/ps',['-o','pid=,ppid=,lstart=','-p',check.map(r=>r.pid).join(',')],
          {encoding:'utf8',timeout:1000,env:{LC_ALL:'C',TZ:'UTC'}}));
      }catch{} // Unverifiable: keep treating the session as held.
      const started=new Map((table||'').split('\n').map(line=>line.trim().match(/^(\d+)\s+(\d+)\s+(.+)$/)).filter(Boolean)
        .map(([,pid,parent,at])=>[Number(pid),{parent:Number(parent),at:Date.parse(at+' UTC')}]));
      for(const row of check){
        const key=processKey(row);
        verified.set(key,{until:Date.now()+(started.has(row.pid)?60000:5000),
          parent:started.get(row.pid)?.parent,reused:started.get(row.pid)?.at>row.startedAt+5000});
        verifying.delete(key);
      }
    })();
    for(const row of check)verifying.set(processKey(row),work);
    pending.add(work);
  }
  await Promise.all(pending);
}

// Mio keeps an idle CLI open for the next message. That one must not make its
// own conversation look open in a terminal. It is known by its process, or by
// its parent when a launcher script stays in between.
const own = new Set(), ours = new Set();
function started(child) {
  if (!child.pid) return;
  own.add(child.pid);
  child.once('exit',()=>own.delete(child.pid));
}
const foreign = row => {
  const key = processKey(row);
  if (own.has(row.pid)||own.has(verified.get(key)?.parent)) ours.add(key);
  return !ours.has(key);
};
// The last thing said in a thread, to notice a turn taken in another program.
// Claude also appends titles and receipts, so its size says nothing.
function tail(provider, id, profileHome) {
  const {file} = lookup(provider,id,profileHome);
  if (provider==='claude') {
    const fd = fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    try {
      const {size} = fs.fstatSync(fd);
      return records(fd,size,Math.max(0,size-256*1024),size).findLast(r=>['user','assistant'].includes(r.type)&&!r.isSidechain)?.uuid;
    } finally { fs.closeSync(fd); }
  }
  const log = path.join(path.dirname(file),'conversations',id+'.db');
  return readDb(log,db=>JSON.stringify(db.prepare('SELECT count(*) n,max(idx) last FROM steps').get()));
}
// Which account the default Claude login belongs to right now.
function account(provider, env) {
  if (provider!=='claude') return '';
  const file = path.join(env.CLAUDE_CONFIG_DIR||env.HOME||home,'.claude.json');
  return (stat(file)&&fs.readFileSync(file,'utf8'))?.match(/"accountUuid"\s*:\s*"([^"]+)"/)?.[1]||'';
}

// Claude keeps its own busy/idle/waiting state next to the pid. `shell` is
// idle with a background command. Older versions omit it: only claim `open`.
function* claudeRegistrations(config=claude) {
  const dir=path.join(config,'sessions');
  for (const f of directories(dir)) {
    yield;
    if (!f.isFile() || !/^\d+\.json$/.test(f.name)) continue;
    const pid = Number.parseInt(f.name, 10);
    try {
      process.kill(pid, 0);
      const {sessionId,status,startedAt} = JSON.parse(fs.readFileSync(path.join(dir, f.name), 'utf8'));
      if (sessionId) yield {pid,startedAt,id:sessionId,hold:{busy:'working',waiting:'waiting'}[status]||'open'};
    } catch (e) {
      // EPERM: the pid now belongs to another user, so it is not this CLI.
      if (!(e instanceof SyntaxError) && !['ESRCH','ENOENT','EPERM'].includes(e.code)) throw e;
    }
  }
}
function claudeHolds(rows){
  const active=new Map(),rank=['open','waiting','working'];
  for(const row of rows.filter(row=>row&&foreign(row))){
    const {id,hold}=row,verdict=verified.get(processKey(row));
    if(!(verdict?.reused&&verdict.until>Date.now())&&rank.indexOf(hold)>rank.indexOf(active.get(id)))active.set(id,hold);
  }
  return active;
}
function claudeActive(config){
  const rows=[...claudeRegistrations(config)].filter(Boolean);
  verifyProcesses(rows).catch(error=>console.warn('mio process check:',error.code||error.name));
  return claudeHolds(rows);
}

// Expired temporary workspaces stay addressable by ID, out of the project list.
function expiredTemporary(cwd) {
  return /^\/(?:private\/)?(?:var\/folders|tmp)\//.test(cwd) && !stat(cwd);
}

function* claudeRows(wanted,config=claude,active=claudeActive(config)) {
  const root = path.join(config, 'projects');
  const cli = executable('claude');
  for (const dir of directories(root)) {
    yield;
    if (!dir.isDirectory()) continue;
    const folder = path.join(root, dir.name);
    // A mounted terminal already identifies the exact log. Avoid enumerating
    // every conversation in every project for each new answer.
    const files=wanted?[{name:wanted+'.jsonl',isFile:()=>true}]:directories(folder);
    for (const child of files) {
      yield;
      if(!child.isFile())continue;
      const {name}=child;
      if (!name.endsWith('.jsonl')) continue;
      const id = name.slice(0,-6);
      if (!uuid.test(id)) continue;
      const file = path.join(folder, name);
      const info = fs.lstatSync(file,{throwIfNoEntry:false});
      if (!info?.isFile() || !info.size) continue;
      try{
        const entry=claudeEntry(file,id,info);
        if(!entry||(!wanted&&!active.has(id)&&expiredTemporary(entry.cwd)))continue;
        yield {item:state(entry,cli,active.get(id)),file,cli};
      }catch(error){if(!disappeared(error))throw error}
    }
  }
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
const agyFolder = profileHome => path.join(profileHome?path.join(profileHome,'.gemini'):gemini,'antigravity-cli');
// The index keeps its last status when the CLI is killed mid-turn. A turn
// that has written nothing for this long is no longer shown as progress.
const quiet = 15*60000;
function agyHold(row,folder) {
  if (row.killed || !(row.not_fully_idle || /RUNNING|STREAMING/.test(row.status))) return;
  const log = path.join(folder,'conversations',row.conversation_id+'.db');
  const last = Math.max(Date.parse(row.last_modified_time)||0,stat(log)?.mtimeMs||0,stat(log+'-wal')?.mtimeMs||0);
  return Date.now()-last > quiet ? 'stale' : 'working';
}
function* agyRows(wanted,profileHome) {
  const imported=profileHome?{}:aliases();
  const cli = executable('agy');
  const source = 'antigravity-cli';
  const folder = agyFolder(profileHome);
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
    yield;
    const id = row.conversation_id;
    if (!uuid.test(id)) continue;
    const log = stat(path.join(folder,'conversations',id+'.db'));
    const title = (clean(imported[id]?.title,80)||clean(row.title,80)||clean(row.preview,80)||
      'AGY 会话 '+id.slice(-6)).replace(/\s+/g,' ');
    const cwd = agyCwd(row.workspace_uris);
    if (!wanted && expiredTemporary(cwd)) continue;
    // A missing timestamp on one imported summary must not discard the
    // entire login's inventory. Prefer its original file over the index.
    const modified=new Date(row.last_modified_time);
    const date=row.last_modified_time&&Number.isFinite(+modified)?modified:log?.mtime||index.mtime;
    const item = {provider:'agy', id, source:'Antigravity CLI',
      title, cwd, copyOf:imported[id]?.original, updatedAt:date.toISOString()};
    const reason=log?.isFile()&&log.size?'':'只找到 Antigravity 索引，请恢复原登录下的会话文件后重新检查。';
    yield {item:state(item,cli,agyHold(row,folder),reason),file,cli,preview:clean(row.preview)};
  }
}

// The app's own search index stores ordinary user/assistant text with UTF-8
// byte offsets. No raw_summary, encrypted transcript, tool trace or tokens.
function agyPage(file,id,before,limit,anchors,since) {
  return readDb(file,db=>{
    const messages=[],steps=new Map();
    const notice='Antigravity 的历史可能不完整';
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
const headers=new Map();
function codexHeader(log,info,read){
  const {dev,ino,size,mtimeMs}=info,prior=headers.get(log);
  const same=prior?.dev===dev&&prior.ino===ino&&(prior.size<size||prior.size===size&&prior.mtimeMs===mtimeMs);
  const header=same?prior.header:read(log,1)[0];
  if(!same&&header?.type!=='session_meta'){headers.delete(log);return header}
  headers.delete(log);
  headers.set(log,{dev,ino,size,mtimeMs,header});
  if(headers.size>8192)headers.delete(headers.keys().next().value);
  return header;
}

function* codexRows(wanted,profileHome,recent){
  const file=path.join(profileHome,'state_5.sqlite');
  if(!stat(file)?.size)return [];
  const data=readDb(file,db=>{
    const fields=db.prepare('PRAGMA table_info(threads)').all();
    if(!fields.length)return [];
    const user=fields.some(f=>f.name==='thread_source')
      ?" AND (thread_source IS NULL OR thread_source IN ('user','agent_created_thread','agent_forked_thread'))":'';
    return db.prepare('SELECT id,cwd,rollout_path,model_provider,substr(title,1,512) title FROM threads '+
      'WHERE archived=0'+user+(recent?' AND updated_at>=unixepoch()-900':'')+(wanted?' AND id=?':'')).all(...(wanted?[wanted]:[]));
  });
  if(!data.length)return [];
  const cli=executable('codex');
  const root=path.join(fs.realpathSync(profileHome),'sessions')+path.sep;
  const {readJsonLines}=require('./jsonl');
  const {isSubagentSession}=require('./codex-discovery');
  const {heading,indexRows,firstUserTitle}=require('./history.cjs');
  const index=path.join(profileHome,'session_index.jsonl'),stamp=stat(index);
  let titles=snippets.get(index);
  if(stamp&&(!titles||titles.ino!==stamp.ino||titles.mtimeMs!==stamp.mtimeMs||titles.size!==stamp.size)){
    const {ino,mtimeMs,size}=stamp;
    titles={ino,mtimeMs,size,names:new Map(indexRows(index).map(r=>[r.id,r.thread_name]))};
    snippets.set(index,titles);
  }
  for(const {id,cwd,rollout_path:log,model_provider:provider,title} of data){
    yield;
    try{
    if(!uuid.test(id)||!log?.endsWith('-'+id+'.jsonl'))continue;
    const info=fs.lstatSync(log,{throwIfNoEntry:false});
    if(!info?.isFile()||!info.size||!fs.realpathSync(log).startsWith(root))continue;
    const header=codexHeader(log,info,readJsonLines),meta=header?.payload;
    if(header?.type!=='session_meta'||(meta?.id??meta?.session_id)!==id||isSubagentSession(meta))continue;
    const item={provider:'codex',id,source:'Codex CLI',cwd:cwd||'',nativeOnly:true,
      title:clean(stamp&&titles.names.get(id),96)||heading(title)||(!recent&&firstUserTitle(log))||'Codex 会话 '+id.slice(-6),
      updatedAt:info.mtime.toISOString()};
    const reason=provider!=='openai'||meta.model_provider&&meta.model_provider!==provider
      ?'这段对话用的是别的模型来源，在原 CLI 里继续':'';
    const active=Date.now()-info.mtimeMs<900000&&running(log)&&'working';
    yield {item:state(item,cli,active,reason),file:log,cli};
    }catch(error){if(!disappeared(error))throw error}
  }
}

// Only the sessions a CLI holds right now, without reading any transcript.
// The page compares this with its list to know when a full scan is due.
function activity(provider,profileHome) {
  if (provider==='claude') return Array.from(claudeActive(profileHome),([id,hold])=>({provider,id,activity:hold}));
  if (provider==='codex') return !profileHome ? [] : [...codexRows(undefined,profileHome,true)].filter(Boolean)
    .filter(row=>row.item.active).map(({item})=>({provider,id:item.id,activity:item.activity}));
  const folder = agyFolder(profileHome), file = path.join(folder,'conversation_summaries.db');
  if (!stat(file)?.isFile()) return [];
  return readDb(file,db=>db.prepare("SELECT conversation_id,last_modified_time,status,not_fully_idle,killed FROM conversation_summaries"+
    " WHERE nesting_depth=0 AND parent_conversation_id='' AND coalesce(killed,0)=0 AND (not_fully_idle OR status LIKE '%RUNNING%' OR status LIKE '%STREAMING%')").all())
    .map(row=>({provider,id:row.conversation_id,activity:agyHold(row,folder)==='working'?'working':'open'}));
}

function unique(rows) {
  const byKey = new Map();
  for (const row of rows.sort((a,b)=>b.item.updatedAt.localeCompare(a.item.updatedAt))) {
    const key = row.item.provider + ':' + row.item.id;
    const prior=byKey.get(key);
    if(!prior)byKey.set(key,row);
    else if(prior.item.cwd!==row.item.cwd)
      Object.assign(prior.item,{canResume:false,resumeReason:'有多个项目都包含这段对话，在原 CLI 里继续'});
  }
  return [...byKey.values()];
}

const scans=new Map();
function scan(provider,profileHome){
  const key=JSON.stringify([provider,profileHome||(provider==='claude'?claude:'')]);
  if(!scans.has(key))scans.set(key,(async()=>{
    if(provider==='codex')return profileHome?collect(codexRows(undefined,profileHome)):[];
    if(provider==='agy')return collect(agyRows(undefined,profileHome));
    const registered=await collect(claudeRegistrations(profileHome));
    await verifyProcesses(registered);
    return collect(claudeRows(undefined,profileHome,claudeHolds(registered)));
  })().finally(()=>scans.delete(key)));
  return scans.get(key);
}
async function list(provider,profileHome){
  if(provider&&!['codex','claude','agy'].includes(provider))return [];
  const rows=await Promise.all((provider?[provider]:['claude','agy']).map(kind=>scan(kind,profileHome)));
  return unique(rows.flat()).map(row=>({...row.item}));
}

function lookup(provider, id, profileHome) {
  const read=provider==='agy'?agyRows:provider==='claude'?claudeRows:provider==='codex'&&profileHome&&codexRows;
  if(!read||!uuid.test(id))throw Object.assign(Error('无效的会话标识'),{status:400});
  const [row]=unique([...read(id,profileHome)].filter(Boolean));
  if (!row) throw Object.assign(Error('当前登录里没有这段对话，可能换过账号'),{status:409});
  return row;
}

function localCodexProject(id,root){
  if(!uuid.test(id))return;
  const {findCodexSessionFile,isSubagentSession}=require('./codex-discovery');
  const {readJsonLines}=require('./jsonl');
  const homes=new Set([process.env.DUAL_HISTORY_HOME||process.env.CODEX_HOME||path.join(home,'.codex'),
    process.env.DUAL_STUDIO_CODEX_HOME||path.join(root,'hosts/mac/codex')]);
  let cwd,log,size=-1;
  for(const codexHome of homes){
    const file=findCodexSessionFile({codexHome,sessionId:id})?.rolloutPath;
    if(!file)continue;
    const [header]=readJsonLines(file,1),meta=header?.payload;
    if(header?.type!=='session_meta'||(meta?.id??meta?.session_id)!==id||isSubagentSession(meta)||
        typeof meta.cwd!=='string'||!path.isAbsolute(meta.cwd))continue;
    if(cwd&&cwd!==meta.cwd)return;
    cwd=meta.cwd;
    // Work carried on in Mio goes on in its own copy, the longer of the two.
    const length=fs.statSync(file).size;
    if(length>size){size=length;log=file}
  }
  if(cwd)return {cwd,file:log};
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
    throw Error('项目目录变了，去原终端看看');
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
  const file=path.join(home,'.codex','state_5.sqlite');
  if(!stat(file)?.size)return;
  return readDb(file,db=>{
    // Codex creates the file before its tables. No table means no thread.
    if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='threads'").get())return;
    return db.prepare('SELECT model_provider,cwd,rollout_path FROM threads WHERE id=? AND archived=0').get(id);
  });
}
module.exports = {started,tail,account,original,lookup,localCodexProject,list,detail,history,command,terminalLog,codexActivity,executable,activity,claudeTokens,claudeWindow,
  claudeMessage,clean,readDb,agyFolder,claude};
