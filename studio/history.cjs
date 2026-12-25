'use strict';

const fs = require('node:fs');
const path = require('node:path');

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
// only a first prompt in the native thread table. Keep a short, local label.
function heading(prompt) {
  let source = String(prompt || '').replace(/\r/g,'').trim();
  if (source.startsWith('# Files mentioned by the user:')) source=source.split(/^## My request:\s*/m).at(-1);
  source = source.replace(/<image\b[^>]*>[\s\S]*?<\/image>/gi,'')
    .replace(/(?:\/Users\/|\/home\/|\/var\/|\/private\/|\/tmp\/|[A-Za-z]:\\)[^\s，。；、：）]+/g,'')
    .replace(/(?:https?:\/\/|(?:sk-|dual-api-|Bearer\s+))[^\s，。；、]+/gi,'')
    .replace(/^用户原话如下[：:]\s*/,'');
  const first = source.split('\n').map(s=>s.trim()).find(line=>line && !/^([<{}]|\/|# (?:Files|AGENTS)|\s*\$ )/.test(line));
  if (!first) return '';
  const snippet=first.replace(/^#+\s*/,'').replace(/\s+/g,' ').replace(/^(?:请你|请)?(?:帮我|麻烦你)\s*/,'');
  return [...snippet.split(/[。！；]/)[0]].slice(0,28).join('').trim();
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
  if (!history || (options.codexHome && options.codexHome !== process.env.CODEX_HOME)) return local;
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
  return [...byId.values()].sort((a,b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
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
    if (id && id !== sessionId) throw Error('原会话文件与会话 ID 不符，请核对原记录后重新打开。');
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

// Keep only the public outcome of a native item. A single exec can run
// several commands and inspect several images, each with its own item ID.
const tools = {
  CommandExecution:'command', ImageView:'image', WebSearch:'web-search',
  McpToolCall:'mcp-tool', DynamicToolCall:'tool-call', FileChange:'file-change',
  ContextCompaction:'context', Extension:'extension', Plan:'plan',
  SubAgentActivity:'collaboration', CollabAgentToolCall:'collaboration'
};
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
    const duration = item.duration;
    if (duration) data.durationMs = Math.round(duration.secs * 1000 + duration.nanos / 1e6);
  } else {
    const name = item.name;
    if (!name) return;
    data.name = message = name;
    data.callId = item.call_id;
    kind = ['exec', 'exec_command', 'shell', 'shell_command'].includes(name) ? 'command' : 'tool-call';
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
    // Older function calls may carry a full script. Only project the name
    // and call ID on the history path and release the row immediately.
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

module.exports = {discover, importThread, indexRows, heading, publicActivity, nativeTurn, transcriptRows, profileMessage, profilePage, tokenUsage, usageMeter};
