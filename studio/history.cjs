'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {fileURLToPath} = require('node:url');
const redact = require('./redact.js');

// session_index is append-only. A rename can be many thousands of rows
// after creation. Keep one current row per ID in discovery's existing cache.
function indexRows(file) {
  if (!fs.existsSync(file)) return [];
  const {StringDecoder} = require('node:string_decoder');
  const {parseJsonLineIntoEntries} = require('./jsonl');
  const decoder = new StringDecoder('utf8'), buffer = Buffer.allocUnsafe(128 * 1024);
  const latest = new Map(), fd = fs.openSync(file,'r');
  let pending = '';
  try {
    for (;;) {
      const size = fs.readSync(fd,buffer);
      const text = size ? decoder.write(buffer.subarray(0,size)) : decoder.end();
      const lines = (pending + text).split('\n');
      if (size) pending = lines.pop();
      const rows = [];
      for (const line of lines) parseJsonLineIntoEntries(line,rows);
      for (const row of rows) if (row?.id) latest.set(row.id,row);
      if (!size) break;
    }
  } finally { fs.closeSync(fd); }
  return [...latest.values()];
}

// Prefer the explicit name from session_index. Older Codex versions record
// only a first prompt in the native thread table. Keep a short, local label
// of what was asked for, past who the assistant should be and what this is.
const setting=/^(?:你(?:现在)?(?:是|作为|扮演)|(?:现在)?(?:作为|担任|扮演)|(?:这|这里|以下|下面|上面|当前目录|当前工作目录)是|我们?(?:现在)?正在|背景[是为：:]|this is\b|you are\b|act as\b|i am\b|i'm\b|(?:任务|目标|需求|要求|说明|背景|上下文|task|goal|context|background)[：:]?$)/i;
const polite=/^(?:(?:请你?|你)?(?:先|现在)?(?:帮我|麻烦你?)|请你?(?:现在)?|please\s|can you\s)\s*/i;
function heading(prompt) {
  let source = String(prompt || '').replace(/\r/g,'').trim();
  if (source.startsWith('# Files mentioned by the user:')) source=source.split(/^## My request:\s*/m).at(-1);
  source = source.replace(/<image\b[^>]*>[\s\S]*?<\/image>/gi,'')
    .replace(/(?:\/Users\/|\/home\/|\/var\/|\/private\/|\/tmp\/|[A-Za-z]:\\)[^\s，。；、：）`'"*]+/g,name=>name.split(/[\\/]/).filter(Boolean).at(-1)||'')
    .replace(/(?:https?:\/\/|(?:sk-|dual-api-|Bearer\s+))[^\s，。；、]+/gi,'')
    .replace(/^用户原话如下[：:]\s*/,'');
  const lines = source.split('\n').map(s=>s.trim()).filter(line=>line && !/^([<{}]|\/|# (?:Files|AGENTS)|\s*\$ )/.test(line));
  const said=lines.slice(0,12).flatMap(line=>line.replace(/^(?:#+|[-*>]|\d+[.、])\s*/,'').replace(/\*\*|`/g,'').replace(/\s+/g,' ').split(/[。！；]|[.!]\s/))
    .map(s=>s.trim().replace(polite,'')).filter(Boolean);
  let title=said[0]||'';
  for(const words of said){
    if(!setting.test(words)){title=words;break}
    const ask=words.replace(/（[^）]*）/g,'').replace(/^[^，,：:]*[，,：:]\s*/,'').replace(polite,'');
    if(ask!==words&&ask.length>3&&!setting.test(ask)){title=ask;break}
  }
  // Two Latin letters take the room of one Chinese character.
  let room=56,short='';
  for(const c of title){if((room-=/[\u2e80-\uffef]/.test(c)?2:1)<0)break;short+=c}
  return short.trim();
}

const rolloutTitles=new Map();
function firstUserTitle(file){
  const {makeTranscriptEntry}=require('./codex-discovery');
  const {parseJsonLineIntoEntries}=require('./jsonl');
  const {redactSecretText}=require('./secret-redaction');
  let fd;
  try{fd=fs.openSync(file,'r')}
  catch(e){if(e.code==='ENOENT')return '';throw e}
  try{
    const {dev,ino,size,mtimeMs}=fs.fstatSync(fd);
    const previous=rolloutTitles.get(file);
    if(previous?.dev===dev&&previous.ino===ino&&previous.size===size&&previous.mtimeMs===mtimeMs)return previous.title;
    // Discovery is metadata-only. Do not read full histories or their tails
    // just to label a sidebar row.
    const bytes=Buffer.allocUnsafe(Math.min(size,1024*1024));
    const length=fs.readSync(fd,bytes),prefix=bytes.subarray(0,length);
    let title='';
    for(let start=0;start<length&&!title;){
      const next=prefix.indexOf(10,start);
      if(next<0&&length<size)break;
      const end=next<0?length:next;
      const head=prefix.toString('latin1',start,Math.min(end,start+192));
      const known=envelope.exec(head),rows=[];
      if(!known||known[1]==='event_msg'&&(!known[2]||known[2]==='user_message')||
          known[1]==='response_item'&&(!known[2]||known[2]==='message')){
        parseJsonLineIntoEntries(prefix.toString('utf8',start,end),rows,1);
        const row=rows[0],p=row?.payload;
        if(p?.role==='user'||p?.type==='user_message'){
          const entry=makeTranscriptEntry(row);
          if(entry?.speaker==='user')title=heading(redactSecretText(entry.text));
        }
      }
      start=end+1;
    }
    rolloutTitles.delete(file);
    rolloutTitles.set(file,{dev,ino,size,mtimeMs,title});
    if(rolloutTitles.size>512)rolloutTitles.delete(rolloutTitles.keys().next().value);
    return title;
  }finally{fs.closeSync(fd)}
}

function fillTitles(rows){
  return rows.map(row=>{
    if(!row.rolloutPath||row.title&&row.title!==row.sessionId)return row;
    const title=firstUserTitle(row.rolloutPath);
    return title?{...row,title}:row;
  });
}

function nativeNames(home,rows,cachedNames) {
  const dbFile=path.join(home,'state_5.sqlite');
  if(!fs.existsSync(dbFile))return;
  const pending=rows.filter(r=>!r.title||r.title===r.sessionId);
  const ids=pending.map(r=>r.sessionId).filter(id=>!cachedNames.has(id));
  if(ids.length) {
    const {DatabaseSync}=require('node:sqlite');
    const db=new DatabaseSync(dbFile,{readOnly:true});
    try {
      if(!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='threads'").get())return;
      const query=db.prepare("SELECT substr(title, 1, 512) AS title FROM threads WHERE id = ?");
      for(const id of ids) {
        const name=heading(query.get(id)?.title);
        if(name)cachedNames.set(id,name);
      }
    } catch(error) {
      if(![5,6].includes(error.errcode))throw error;
      // The native application may be committing a change. Its next scan will retry.
    } finally { db.close(); }
  }
  for(const row of pending) if(cachedNames.has(row.sessionId))row.title=cachedNames.get(row.sessionId);
}

// Native and old-workbench homes are never used as app-server work directories.
function discover(options, scan) {
  const local = scan(options);
  const history = process.env.DUAL_HISTORY_HOME;
  if (!history || (options.codexHome && options.codexHome !== process.env.CODEX_HOME)) return fillTitles(local);
  const cache = options.cache ? (options.cache.native ||= { files: new Map() }) : null;
  const external = scan({...options, codexHome: history, cache, cacheStats: {}});
  if(['mac','mac-legacy'].includes(process.env.DUAL_HOST_ID))
    nativeNames(history,external,cache?(cache.names??=new Map()):new Map());
  const byId = new Map(external.filter(s => s.rolloutPath).map(s => [s.sessionId, s]));
  for (const item of local) {
    const original = byId.get(item.sessionId);
    if (!original && item.source === 'index' && !item.rolloutPath) continue;
    const same = original && (!item.cwd || item.cwd === original.cwd);
    const title = same && item.title === item.sessionId && original.title ? original.title : item.title;
    // A renamed index entry alone must not hide the only readable rollout.
    byId.set(item.sessionId, {...(same && !item.rolloutPath ? original : item), title});
  }
  return fillTitles([...byId.values()].sort((a,b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))));
}

async function importThread(base, sessionId) {
  const home = process.env.DUAL_HISTORY_HOME;
  if (!home || !sessionId) return;
  const find = require('./codex-discovery').findCodexSessionFile;
  const {readJsonLines} = require('./jsonl');
  function rollout(codexHome) {
    // Discovery reads the header, but resume looks up a file by name. A
    // renamed copy must never cause a different session to be continued.
    const file = find({codexHome, sessionId})?.rolloutPath;
    if (!file) return;
    const [first] = readJsonLines(file,1);
    const meta = first?.type === 'session_meta' && first.payload;
    const id = meta?.id ?? meta?.session_id;
    if (id && id !== sessionId) throw Error('会话文件和这段对话对不上，打不开');
    return file;
  }
  if (rollout(base)) return;
  const source = rollout(home);
  if (!source) return;
  const dest = path.join(base, path.relative(home, source));
  fs.mkdirSync(path.dirname(dest), {recursive: true, mode: 0o700});
  const stage = dest + '.' + require('node:crypto').randomUUID() + '.tmp';
  // The original provider might no longer exist. Only rewrite session metadata
  // in the independent snapshot. Never edit or hard-link a user's own history.
  const provider = process.env.DUAL_HISTORY_PROVIDER;
  try {
    if (provider) {
      const {pipeline} = require('node:stream/promises');
      const {createInterface} = require('node:readline');
      await pipeline(fs.createReadStream(source), async function* (stream) {
        for await (let line of createInterface({input: stream, crlfDelay: Infinity})) {
          // Recent CLI versions restore the provider from the per-turn
          // settings as well as the header. Keep both on the Mio binding.
          if (line.includes('"session_meta"') || line.includes('"thread_settings_applied"')) {
            const row = JSON.parse(line);
            if (row.type === 'session_meta') {
              row.payload.model_provider = provider;
              line = JSON.stringify(row);
            } else if (row.type === 'event_msg' && row.payload?.type === 'thread_settings_applied'
                && row.payload.thread_settings?.model_provider_id) {
              row.payload.thread_settings.model_provider_id = provider;
              line = JSON.stringify(row);
            }
          }
          yield line + '\n';
        }
      }, fs.createWriteStream(stage, {flags: 'wx', mode: 0o600}));
    } else {
      fs.copyFileSync(source, stage, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
      fs.chmodSync(stage, 0o600);
    }
    fs.linkSync(stage, dest);
  } finally {
    fs.rmSync(stage, {force: true});
  }
}

// JSONL and app-server report the same counters. Keep a genuine zero and
// leave an unavailable record missing; a session total isn't a context size.
const counters = {
  inputTokens:'input_tokens', cachedInputTokens:'cached_input_tokens',
  cacheWriteInputTokens:'cache_write_input_tokens', outputTokens:'output_tokens',
  reasoningOutputTokens:'reasoning_output_tokens', totalTokens:'total_tokens',
};
function usageRecord(value) {
  if (!value) return null;
  const record = {};
  for (const [name, native] of Object.entries(counters)) {
    const count = value[name] ?? value[native];
    if (Number.isSafeInteger(count) && count >= 0) record[name] = count;
  }
  return Object.keys(record).length ? record : null;
}
function tokenUsage(info) {
  const total = usageRecord(info?.total ?? info?.total_token_usage ?? info?.totalTokenUsage);
  const last = usageRecord(info?.last ?? info?.last_token_usage ?? info?.lastTokenUsage);
  const limit = info?.modelContextWindow ?? info?.model_context_window;
  return total || last ? {total, last, modelContextWindow:Number.isSafeInteger(limit) && limit > 0 ? limit : null} : null;
}

// One meter belongs to one running thread or rollout. Notifications can
// coalesce. Only subtract known cumulative samples across a turn boundary.
function usageMeter() {
  let active, baseline, latest;
  function begin(turnId, startedAt, limit) {
    if (turnId && active?.turnId === turnId) return;
    active = turnId ? {turnId, startedAt, limit, base:baseline} : null;
    baseline = null;
  }
  function sample(info, turnId, at) {
    const usage = tokenUsage(info);
    if (!usage || (active && turnId && active.turnId !== turnId)) return;
    // A sample outside a known turn breaks continuity with the previous end.
    if (!active) baseline = null;
    const {last,total} = usage;
    const base = active?.base;
    let scope = last ? 'last' : 'session';
    let {inputTokens:input, cachedInputTokens:cached, outputTokens:output} = last || total;
    if (base && total) {
      const delta = key => total[key] - base[key];
      if (delta('inputTokens') >= 0 && delta('outputTokens') >= 0 &&
          !(delta('cachedInputTokens') < 0 || delta('totalTokens') < 0)) {
        input = delta('inputTokens');
        output = delta('outputTokens');
        if (!input && !output) return;
        const read = delta('cachedInputTokens');
        cached = Number.isFinite(read) ? read : undefined;
        scope = 'turn';
      } else active.base = null;
    }
    if (!usage.modelContextWindow && Number.isSafeInteger(active?.limit) && active.limit > 0) usage.modelContextWindow = active.limit;
    const startedAt = active?.startedAt;
    const mioMetrics = {input,cached,output,scope,turnId:turnId || active?.turnId,at,startedAt};
    if (active) mioMetrics.phase = 'running';
    if (at >= startedAt) mioMetrics.elapsedMs = at - startedAt;
    latest = {tokenUsage:usage, mioMetrics};
    return latest;
  }
  function finish(turnId, phase, at, elapsedMs) {
    if (!turnId || (active && active.turnId !== turnId)) return;
    active = null;
    const metrics = latest?.mioMetrics;
    if (metrics?.turnId !== turnId) return;
    baseline = latest.tokenUsage.total;
    const duration = elapsedMs ?? at - metrics.startedAt;
    const mioMetrics = {...metrics, phase, at};
    if (Number.isFinite(duration) && duration >= 0) mioMetrics.elapsedMs = duration;
    latest = {tokenUsage:latest.tokenUsage,mioMetrics};
    return latest;
  }
  function observe(row) {
    if (row.type !== 'event_msg' || !row.payload) return;
    const p = row.payload;
    if (!['task_started','token_count','task_complete','turn_aborted'].includes(p.type)) return;
    const at = Date.parse(row.timestamp);
    if (!Number.isFinite(at)) return;
    if (p.type === 'task_started') begin(p.turn_id, at, p.model_context_window);
    if (p.type === 'token_count') return sample(p.info, p.turn_id, at);
    if (p.type === 'task_complete' || p.type === 'turn_aborted') {
      return finish(p.turn_id, p.type === 'turn_aborted' ? 'stopped' : 'done', at, p.duration_ms);
    }
  }
  return {begin,sample,finish,observe,get latest(){return latest}};
}

// Keep what a native item did and how it went. A single exec can run
// several commands and inspect several images, each with its own item ID.
const tools = {
  CommandExecution:'command', ImageView:'image', WebSearch:'web-search',
  McpToolCall:'mcp-tool', DynamicToolCall:'tool-call', FileChange:'file-change',
  ContextCompaction:'context', Extension:'extension', Plan:'plan',
  SubAgentActivity:'collaboration', CollabAgentToolCall:'collaboration'
};
// Newer rollouts write the working directory as a file URL.
const folder = cwd => {
  if (typeof cwd !== 'string' || !cwd.startsWith('file:')) return cwd;
  try {return fileURLToPath(cwd)} catch {return ''}
};
const changed = {add:'added', delete:'deleted', update:'modified'};
// What a step worked on, kept by the same rules as Claude Code and
// Antigravity: redacted and shortened, with output only from a failure and
// never from one that opened a credential file. No patch or file content.
function subject(item, data) {
  if (item.type === 'CommandExecution') {
    const {command:line} = item, cwd = folder(item.cwd);
    const parsed = Array.isArray(item.parsed_cmd) ? item.parsed_cmd : [];
    if (!Array.isArray(line)) return;
    const source = /(?:^|\/)(?:ba|z)?sh$/.test(line[0]) && /^-l?c$/.test(line[1]) ? line[2] : line.join(' ');
    data.command = redact.command(source, cwd);
    if (parsed.length === 1) {
      const {type, name, path:file} = parsed[0] || {}, kind = {read:'read', search:'search', list_files:'listFiles'}[type];
      if (kind) data.commandActions = [kind === 'read' ? {type:kind, name:redact.place(name), path:redact.place(file, cwd)} : {type:kind}];
    }
    if (item.exit_code && !redact.sensitive(source))
      data.output = redact.output(item.aggregated_output, {rows:14, max:1200})?.text;
  } else if (item.type === 'FileChange') {
    data.fileChanges = Object.entries(item.changes || {}).slice(0, 40).map(([file, change]) => {
      const {type, unified_diff:diff, content} = change || {}, row = {path:redact.secrets(file), status:changed[type] || 'modified'};
      // A new or deleted file comes whole. In a patch only the lines of a hunk
      // count: "++count;" added there looks like a header.
      const start = typeof diff === 'string' ? diff.search(/^@@/m) : -1;
      const count = sign => diff.slice(start).split('\n').filter(line => line.startsWith(sign)).length;
      const whole = typeof content === 'string' ? content.split('\n').length - (/(?:^|\n)$/.test(content) ? 1 : 0) : 0;
      if (start >= 0) Object.assign(row, {additions:count('+'), deletions:count('-')});
      else if (type === 'add') Object.assign(row, {additions:whole, deletions:0});
      else if (type === 'delete') Object.assign(row, {additions:0, deletions:whole});
      return row;
    });
  } else if (item.type === 'ImageView') data.text = redact.place(item.path) || undefined;
  else if (item.type === 'Extension') data.query = redact.phrase(item.query || item.action?.url);
  else if (item.type === 'McpToolCall') data.server = item.server;
}
function publicActivity({type, payload, timestamp}) {
  const completed = type === 'event_msg' && payload.type === 'item_completed';
  const item = completed ? payload.item : payload;
  if (!item) return;
  const data = {itemId:item.id, itemType:item.type};
  if (!item.id && !item.call_id && timestamp) data.activityKey = item.type + ':' + timestamp;
  let kind, message;
  if (item.type === 'Reasoning' || item.type === 'reasoning') {
    const summary = completed ? item.summary_text : item.summary;
    const text = (Array.isArray(summary) ? summary : [summary])
      .map(part => typeof part === 'string' ? part : part?.type === 'summary_text' ? part.text : '')
      .filter(Boolean).join('\n').trim();
    if (!text) return;
    kind = 'reasoning';
    data.text = text;
    message = text.slice(0, 300);
  } else if (completed && item.type === 'AgentMessage' && item.phase === 'commentary') {
    const text = item.content.map(part => part.text).filter(Boolean).join('').trim();
    if (!text) return;
    kind = 'commentary';
    data.text = text;
    message = text.slice(0, 300);
  } else if (completed) {
    if (!Object.hasOwn(tools, item.type)) return;
    kind = tools[item.type];
    message = item.type;
    data.status = item.status;
    data.exitCode = item.exit_code;
    if (item.type === 'Extension' && item.kind === 'web.search') kind = 'web-search';
    if (item.type === 'SubAgentActivity') {
      data.agentThreadId = item.agent_thread_id;
      data.agentPath = item.agent_path;
      data.subagentKind = data.status = item.kind;
    } else if (item.type === 'CollabAgentToolCall') {
      data.tool = item.tool;
      data.receiverThreadIds = item.receiver_thread_ids;
    } else if (item.type === 'McpToolCall') {
      data.tool = item.tool;
    }
    subject(item, data);
    const duration = item.duration;
    if (duration) data.durationMs = Math.round(duration.secs * 1000 + duration.nanos / 1e6);
  } else {
    const name = item.name;
    if (!name) return;
    data.name = message = name;
    data.callId = item.call_id;
    kind = ['exec', 'exec_command', 'shell', 'shell_command'].includes(name) ? 'command' : 'tool-call';
    if (typeof item.arguments === 'string' && (kind === 'command' || name === 'update_plan')) try {
      const args = JSON.parse(item.arguments), command = args.cmd ?? args.command;
      if (kind === 'command') subject({type:'CommandExecution', cwd:args.workdir, command:Array.isArray(command) ? command : [command]}, data);
      else data.arguments = {plan:args.plan.slice(0, 40).map(({step, status}) => ({step:redact.phrase(step), status}))};
    } catch {} // The name alone still says which tool ran.
  }
  return {timestamp, source:'codex-jsonl', kind, method:type+'/'+payload.type, message, data,
    itemId:item.id, callId:data.callId, turnId:payload.turn_id};
}

function nativeTurn({type, payload}, current) {
  if (!payload) return current;
  if (type === 'turn_context') return payload.turn_id;
  if (type === 'event_msg') {
    if (payload.type === 'task_started') return payload.turn_id;
    if (payload.type === 'task_complete' || payload.type === 'turn_aborted') return null;
  }
  return current;
}

// Preserve source ordinals and mirror adjacency without retaining tool output
// or the copies of earlier messages embedded in compaction snapshots.
const envelope = /^\{"timestamp":"[^"]+",(?:"ordinal":\d+,)?"type":"([a-z_]+)","payload":\{(?:"type":"([a-z_]+)")?/;
const messageTypes = new Set(['message', 'agent_message', 'user_message']);
const activityTypes = new Set(['token_count', 'task_started', 'task_complete', 'turn_aborted', 'item_completed',
  'reasoning', 'function_call', 'custom_tool_call', 'web_search_end', 'patch_apply_end']);
async function transcriptRows(file, activities, {remote = false, profileThread} = {}) {
  const {parseJsonLineIntoEntries} = require('./jsonl');
  const {makeDiagnosticEntry} = require('./codex-discovery');
  const rows = [], fragments = [], skipped = {};
  const meter = usageMeter();
  let turnId;
  function consume(last) {
    const head = (fragments[0] || last).toString('latin1', 0, 192);
    const known = envelope.exec(head);
    if (known && !(activities && (known[1] === 'turn_context' || activityTypes.has(known[2])))
        && !(profileThread && (known[1] === 'session_meta' || known[1] === 'turn_context' ||
          ['task_started','task_complete','turn_aborted'].includes(known[2])))
        && (known[1] !== 'event_msg' && known[1] !== 'response_item'
        || known[2] && !messageTypes.has(known[2]))) {
      rows.push(skipped);
      return;
    }
    // Unfamiliar / reordered fields go through the regular JSON reader.
    const line = fragments.length ? Buffer.concat([...fragments, last]) : last;
    const index = rows.length;
    parseJsonLineIntoEntries(line, rows);
    const row = rows[index], p = row?.payload;
    if (profileThread && p) {
      turnId = nativeTurn(row, turnId);
      if (!profileMessage(row, profileThread, turnId)) rows[index] = skipped;
      return;
    }
    if (!activities || !p) return;
    turnId = nativeTurn(row, turnId);
    meter.observe(row);
    if (p.type === 'token_count') {
      rows[index] = skipped;
      return;
    }
    const message = messageTypes.has(p.type);
    if (message && turnId && (p.role === 'user' || p.type === 'user_message')) p.turn_id ??= turnId;
    // Older function calls may carry a full script. Project the name, the call
    // ID and a shortened command, and release the row immediately.
    let entry;
    if (row.type === 'response_item' && p.type === 'function_call') entry = publicActivity(row);
    else if (remote && row.type === 'event_msg' && ['patch_apply_end','web_search_end','turn_aborted'].includes(p.type)) {
      // The legacy diagnostic formatter otherwise includes patch contents,
      // stdout, search terms or interruption text in the remote response.
      const {type, status, success, turn_id, call_id, duration_ms, completed_at} = p;
      entry = makeDiagnosticEntry({type:row.type, timestamp:row.timestamp,
        payload:{type, status, success, turn_id, call_id, duration_ms, completed_at}});
    } else if (activityTypes.has(p.type) || p.phase === 'commentary' || p.channel === 'commentary') {
      entry = makeDiagnosticEntry(row);
    }
    if (entry) {
      entry.turnId ??= turnId;
      // Thoughts and words said on the way repeat what a command printed.
      for (const box of [entry, entry.data]) for (const key of ['message', 'text'])
        if (typeof box?.[key] === 'string') box[key] = redact.secrets(box[key]);
      activities.push(entry);
    }
    if (message) return;
    rows[index] = skipped;
  }
  for await (const chunk of fs.createReadStream(file, {highWaterMark: 512 * 1024})) {
    let start = 0;
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
      consume(chunk.subarray(start, end));
      fragments.length = 0;
      start = end + 1;
    }
    if (start < chunk.length) fragments.push(chunk.subarray(start));
  }
  if (fragments.length) consume(Buffer.alloc(0));
  // One numeric snapshot travels with existing public history, even if the
  // last model call predates the diagnostic tail.
  if (meter.latest) {
    const {turnId,at} = meter.latest.mioMetrics;
    activities.push({kind:'token-usage', method:'event_msg/token_count', source:'codex-jsonl',
      timestamp:new Date(at).toISOString(), turnId, message:'Token usage updated', data:meter.latest});
  }
  return rows;
}

// Personal histories never go through the default host's export endpoint.
// Project only visible text and image counts, not generic structured content.
function profileMessage({type,payload:p},thread,turn){
  if(p.thread_id&&p.thread_id!==thread||type==='session_meta'&&(p.id??p.session_id)!==thread)
    throw Error('原会话标识已变化。');
  if(turn&&(p.role==='user'||p.type==='user_message'))p.turn_id??=turn;
  if(type==='event_msg'){
    if(p.type==='user_message'&&Array.isArray(p.images))p.images=p.images.map(()=>null);
    return typeof p.message==='string'&&['user_message','agent_message'].includes(p.type);
  }
  if(type!=='response_item'||p.type!=='message'||!Array.isArray(p.content))return false;
  p.content=p.content.flatMap(part=>{
    if(['input_text','output_text','text'].includes(part?.type)&&typeof part.text==='string')return [part];
    if(p.role==='user'&&['input_image','image','local_image'].includes(part?.type))return [{type:part.type}];
    return [];
  });
  return p.content.length>0;
}
// Paging and exporting the same immutable version should not scan a large
// rollout once per 40 messages. Keep only the last public projection.
let lastProfile;
async function profilePage(file,thread,before,limit){
  const {ino,dev,size,mtimeMs}=fs.statSync(file);
  const version=JSON.stringify([file,thread,dev,ino,size,mtimeMs]);
  if(lastProfile?.version!==version){
    const {extractSessionTranscript}=require('./codex-discovery');
    const rows=await transcriptRows(file,null,{profileThread:thread});
    const messages=extractSessionTranscript(file,{rows,maxChars:64000})
      .map(({speaker,text})=>({role:speaker==='user'?'user':'assistant',text}));
    lastProfile={version,messages};
  }
  const transcript=lastProfile.messages;
  const end=before??transcript.length,start=Math.max(0,end-limit);
  if(end>transcript.length)throw Error('原会话记录已变化，请重新打开。');
  return {messages:transcript.slice(start,end),before:start||null,more:!!start};
}

module.exports = {discover, importThread, indexRows, heading, firstUserTitle, publicActivity, nativeTurn, transcriptRows, profileMessage, profilePage, tokenUsage, usageMeter};
