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
  const resumeReason = active ? '原会话正在使用中' : reason ||
    (!cli ? '项目主机未安装对应 CLI' : '') ||
    (!path.isAbsolute(item.cwd) || !stat(item.cwd)?.isDirectory() ? '原项目目录不可用' : '');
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
    if (!line || line.length > 128 * 1024 || !/"type"\s*:\s*"(?:user|assistant|relocated|custom-title|last-prompt)"/.test(line)) continue;
    try { out.push(JSON.parse(line)); } catch { /* unfinished record */ }
  }
  return out;
}

function claudeMessage(row) {
  if (row.isMeta || row.isSidechain || row.isCompactSummary ||
      !['user', 'assistant'].includes(row.type)) return;
  const content = row.message?.content;
  const text = clean(Array.isArray(content)
    ? content.filter(part => part.type === 'text').map(part => part.text).join('\n')
    : content);
  if (!text || /^<(?:command-|local-command-|system-reminder|task-notification|teammate-message)/.test(text)) return;
  return {role:row.type, text};
}

function claudeEntry(file, id, info) {
  const {size, mtimeMs, mtime} = info;
  const cached = snippets.get(file);
  if (cached && cached.mtimeMs === mtimeMs && cached.size === size) return cached.item;
  const head = size <= 96 * 1024 ? size : 64 * 1024;
  const rows = records(file, size, 0, head);
  if (size > head) rows.push(...records(file, size, size - 32 * 1024, size));
  const own = rows.filter(row => row.sessionId === id && !row.isSidechain);
  const cwd = own.findLast(r => r.cwd || r.relocatedCwd);
  const label = own.findLast(r => r.customTitle)?.customTitle ||
    own.filter(r => r.type === 'user').map(claudeMessage).find(Boolean)?.text ||
    own.findLast(r => r.lastPrompt)?.lastPrompt;
  // Large first prompts can push cwd out of both windows. Keep the summary
  // readable but do not guess a directory from Claude's lossy project slug.
  const item = label ? {
    provider:'claude', id, source:'Claude Code', cwd:cwd?.relocatedCwd || cwd?.cwd || '',
    title:clean(label, 80).replace(/\s+/g, ' '), updatedAt:mtime.toISOString()
  } : null;
  snippets.set(file, {mtimeMs, size, item});
  return item;
}

function claudeActive() {
  const active = new Set();
  const dir = path.join(claude,'sessions');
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

function claudeRows(wanted) {
  const root = path.join(claude, 'projects');
  const cli = executable('claude');
  const active = claudeActive();
  const rows = [];
  for (const dir of directories(root)) {
    if (!dir.isDirectory()) continue;
    const folder = path.join(root, dir.name);
    for (const f of directories(folder)) {
      if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
      const id = f.name.slice(0,-6);
      if (!uuid.test(id) || (wanted && wanted !== id)) continue;
      const file = path.join(folder, f.name);
      const info = stat(file);
      if (!info?.size) continue;
      const entry = claudeEntry(file,id,info);
      if (entry) rows.push({item:state(entry,cli,active.has(id)),file,cli});
    }
  }
  return rows;
}

function agyDb(file, read) {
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
  const uri = JSON.parse(uris)?.find(s => s.startsWith('file:///'));
  return uri ? fileURLToPath(uri) : '';
}

const aliasFile=path.join(process.env.RELAY_STATE_ROOT||path.join(home,'.local/state/dual-next/studio'),'mio-imports.json');
function aliases(){return stat(aliasFile)?JSON.parse(fs.readFileSync(aliasFile,'utf8')):{}}
function remember(id,item){
  const rows=aliases();
  rows[id]={title:item.title,original:item.id};
  fs.writeFileSync(aliasFile,JSON.stringify(rows),{mode:0o600});
}
function agyRows(wanted) {
  const imported=aliases();
  const rows = [];
  const cli = executable('agy');
  for (const source of ['antigravity','antigravity-cli']) {
    const folder = path.join(gemini, source);
    const file = path.join(folder,'conversation_summaries.db');
    if (!stat(file)?.isFile()) continue;
    const desktop = source === 'antigravity';
    const data = agyDb(file, db => db.prepare(
      "SELECT conversation_id, substr(title,1,120) title, substr(preview,1,240) preview," +
      " last_modified_time,workspace_uris,status,not_fully_idle,killed FROM conversation_summaries" +
      " WHERE nesting_depth=0 AND parent_conversation_id='' AND (app_data_dir=? OR app_data_dir='')" +
      " AND (? IS NULL OR conversation_id=?) ORDER BY last_modified_time DESC"
    ).all(source,wanted || null,wanted || null));
    for (const row of data) {
      const id = row.conversation_id;
      if (!uuid.test(id) || !stat(path.join(folder,'conversations',id+'.db'))?.isFile()) continue;
      const title = clean(imported[id]?.title || row.title || row.preview || (!desktop?'AGY 会话 '+id.slice(-6):''), 80).replace(/\s+/g,' ');
      if (!title) continue;
      const cwd = agyCwd(row.workspace_uris);
      // Omit expired, auto-created temporary sandboxes from CLI history.
      if (!wanted && /^\/(?:private\/)?(?:var\/folders|tmp)\//.test(cwd) && !stat(cwd)) continue;
      const active = !row.killed && (Boolean(row.not_fully_idle) || /RUNNING|STREAMING/.test(row.status));
      const item = {provider:'agy', id, source:desktop ? 'Antigravity' : 'Antigravity CLI',
        title, cwd, updatedAt:new Date(row.last_modified_time).toISOString()};
      const reason = desktop ? '桌面记录可预览，跨端续作需先在 agy 的 /resume → Other 确认导入' : '';
      rows.push({item:state(item,cli,active,reason),file,cli,preview:clean(row.preview)});
    }
  }
  return rows;
}

// The app's own search index stores ordinary user/assistant text with UTF-8
// byte offsets. No raw_summary, encrypted transcript, tool trace or tokens.
function agyMessages(file, id) {
  if(!agyDb(file,db=>db.prepare("SELECT 1 FROM sqlite_schema WHERE name='conversations_fts'").get()))return [];
  const chunks = agyDb(file, db => db.prepare(
    'SELECT user_body, agent_body, user_step_byte_offsets, agent_step_byte_offsets ' +
    'FROM conversations_fts WHERE conversation_id=? AND archived=0 ORDER BY rowid DESC LIMIT 2'
  ).all(id));
  const result = [];
  for (const chunk of chunks) {
    for (const name of ['agent','user']) {
      const offsets = chunk[name+'_step_byte_offsets'];
      const body = Buffer.from(chunk[name+'_body'] || '');
      if (!offsets?.length || !body.length) continue;
      const steps = JSON.parse(Buffer.from(offsets).toString('utf8')) || [];
      steps.forEach(([step, pos], i) => {
        const text = clean(body.toString('utf8', pos, steps[i+1]?.[1] ?? body.length));
        if (text) result.push({step, role:name === 'agent' ? 'assistant' : 'user', text});
      });
    }
  }
  return result.sort((a,b)=>a.step-b.step).slice(-6).map(({role,text})=>({role,text}));
}

function unique(rows) {
  const byKey = new Map();
  for (const row of rows.sort((a,b)=>b.item.updatedAt.localeCompare(a.item.updatedAt))) {
    const key = row.item.provider + ':' + row.item.id;
    if (!byKey.has(key)) byKey.set(key,row);
  }
  return [...byKey.values()];
}

async function list() {
  return unique([...claudeRows(), ...agyRows()]).map(row => row.item);
}

function lookup(provider, id) {
  if (!['agy','claude'].includes(provider) || !uuid.test(id)) throw Error('无效的会话标识');
  const [row] = unique(provider === 'agy' ? agyRows(id) : claudeRows(id));
  if (!row) throw Error('原会话已不可用，请刷新列表');
  return row;
}

async function detail(provider,id) {
  const {item,file,preview} = lookup(provider,id);
  let messages;
  if (provider === 'claude') {
    const size = stat(file).size;
    messages = records(file,size,Math.max(0, size-384*1024),size)
      .filter(r => r.sessionId === id).map(claudeMessage).filter(Boolean).slice(-6);
  } else {
    messages = agyMessages(file,id);
  }
  return {...item, messages, summary:clean(messages.at(-1)?.text || preview || item.title, 320)};
}

async function command(provider,id) {
  const {item,cli} = lookup(provider,id);
  if (!item.canResume) throw Error(item.resumeReason);
  if (provider === 'agy') {
    const {stdout} = await execFile(cli,['conversations','list','--limit','0'],
      {cwd:item.cwd, timeout:8000, maxBuffer:2*1024*1024});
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
module.exports = {original,remember,lookup,list,detail,command,codexActivity,executable};
