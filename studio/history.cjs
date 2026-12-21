'use strict';

const fs = require('node:fs');
const path = require('node:path');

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

const cachedNames=new Map();
function nativeNames(home,rows) {
  const dbFile=path.join(home,'state_5.sqlite');
  if(!fs.existsSync(dbFile))return;
  const pending=rows.filter(r=>!r.title||r.title===r.sessionId);
  const ids=pending.map(r=>r.sessionId).filter(id=>!cachedNames.has(id));
  if(ids.length) {
    const {DatabaseSync}=require('node:sqlite');
    const db=new DatabaseSync(dbFile,{readOnly:true});
    try {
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
  if(process.env.DUAL_HOST_ID==='mac') nativeNames(history, external);
  const byId = new Map(external.filter(s => s.rolloutPath).map(s => [s.sessionId, s]));
  for (const item of local) {
    const original = byId.get(item.sessionId);
    const title = item.title === item.sessionId && original?.title ? original.title : item.title;
    byId.set(item.sessionId, {...item, title});
  }
  return [...byId.values()].sort((a,b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
}

async function importThread(base, sessionId) {
  const home = process.env.DUAL_HISTORY_HOME;
  if (!home || !sessionId) return;
  const find = require('./codex-discovery').findCodexSessionFile;
  if (find({codexHome: base, sessionId})) return;
  const source = find({codexHome: home, sessionId})?.rolloutPath;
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

// Preserve source ordinals and mirror adjacency without retaining tool output
// or the copies of earlier messages embedded in compaction snapshots.
const envelope = /^\{"timestamp":"[^"]+",(?:"ordinal":\d+,)?"type":"([a-z_]+)","payload":\{(?:"type":"([a-z_]+)")?/;
async function transcriptRows(file) {
  const {parseJsonLineIntoEntries} = require('./jsonl');
  const rows = [], fragments = [], skipped = {};
  function consume(last) {
    const head = (fragments[0] || last).toString('latin1', 0, 192);
    const known = envelope.exec(head);
    if (known && (known[1] !== 'event_msg' && known[1] !== 'response_item'
        || known[2] && !['message', 'agent_message', 'user_message'].includes(known[2]))) {
      rows.push(skipped);
      return;
    }
    // Unfamiliar / reordered fields go through the regular JSON reader.
    const line = fragments.length ? Buffer.concat([...fragments, last]) : last;
    parseJsonLineIntoEntries(line, rows);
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
  return rows;
}

module.exports = {discover, importThread, transcriptRows};
