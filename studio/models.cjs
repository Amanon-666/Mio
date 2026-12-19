'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { parseReasoningMetadata } = require('../../shared/model-reasoning');
const gateway = 'http://127.0.0.1:' + (process.env.DUAL_GATEWAY_PORT || 19420);
const lists = new Map();

async function request(path, headers) {
  const response = await fetch(gateway + path, {
    headers, redirect: 'error', signal: AbortSignal.timeout(4500),
  });
  if (!response.ok) throw new Error('无法从 Mio 读取模型，请检查账号池和连接。');
  return response.json();
}

async function load(source) {
  const file = process.env.DUAL_CLIENT_KEY_FILE ||
    path.join(process.env.DUAL_STATE || path.dirname(process.env.RELAY_STATE_ROOT), 'desktop.key');
  const key = (await fs.readFile(file, 'utf8')).trim();
  const result = await request('/n/' + encodeURIComponent(source) + '/backend-api/codex/models',
    { Authorization: 'Bearer ' + key });
  const models = (result.models || result.data || []).map(row => {
    const info = parseReasoningMetadata(row);
    return {
      id: row.slug || row.id,
      displayName: row.display_name || row.name,
      visible: row.visibility !== 'hide' && !row.hidden,
      reasoningLevels: info.declared ? info.levels : undefined,
      defaultReasoningEffort: info.defaultReasoningEffort,
    };
  }).filter(m => m.id);
  if (!models.length) throw new Error('当前来源没有可用模型');
  return models;
}

// Route choice is per thread. Only model capabilities may be shared across threads.
async function catalog(thread, refresh = false) {
  const params = new URLSearchParams({ thread: thread || '' });
  const {source, ...route} = await request('/control/studio-route?' + params, { 'X-Dual': '1' });
  let entry = lists.get(source);
  if (refresh || !entry || entry.expires < Date.now()) {
    entry = { expires: Date.now() + 60_000, models: load(source) };
    lists.set(source, entry);
    entry.models.catch(() => { if (lists.get(source) === entry) lists.delete(source); });
  }
  const models = await entry.models;
  const selected = models.find(m => m.id === route.defaultModel);
  return { ...route, models, defaultEffort: selected?.defaultReasoningEffort };
}

// A transcript can include hundreds of MB of media. Search from the end and
// parse just the last turn_context record, never user prose containing a model.
async function lastTurn(file) {
  if (!file) return {};
  const fd = await fs.open(file, 'r');
  try {
    let offset = (await fd.stat()).size;
    let partial = Buffer.alloc(0);
    const marker = Buffer.from('"turn_context"');
    while (offset > 0) {
      const size = Math.min(offset, 128 * 1024);
      offset -= size;
      const bytes = Buffer.allocUnsafe(size);
      const {bytesRead} = await fd.read(bytes, 0, size, offset);
      const block = Buffer.concat([bytes.subarray(0, bytesRead), partial]);
      const start = offset ? block.indexOf(10) + 1 : 0;
      if (offset && !start) { partial = block; continue; }
      partial = block.subarray(0, start);
      let end = block.length;
      while (end > start) {
        const i = block.lastIndexOf(10, end - 1) + 1;
        const line = block.subarray(i, end);
        end = i - 1;
        if (!line.includes(marker)) continue;
        let row;
        try { row = JSON.parse(line); } catch { continue; } // A live write can be incomplete.
        if (row.type === 'turn_context') {
          return { lastModel: row.payload.model, lastEffort: row.payload.effort };
        }
      }
    }
    return {};
  } finally { await fd.close(); }
}

module.exports = { catalog, lastTurn };
