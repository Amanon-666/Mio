'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { parseReasoningMetadata } = require('../../shared/model-reasoning');
const gateway = 'http://127.0.0.1:' + (process.env.DUAL_GATEWAY_PORT || 19420);
const local = process.env.MIO_LOCAL_ONLY === '1';
const lists = new Map();
const stateDir = () => process.env.DUAL_STATE || path.dirname(process.env.RELAY_STATE_ROOT);

async function fixedRoute(id) {
  if (local) throw Error('本机模式不使用网关来源。');
  const registry = JSON.parse(await fs.readFile(path.join(stateDir(), 'sources.json'), 'utf8'));
  const item = registry.sources.find(s => s.apiRef === id);
  if (!item || !/^api-[a-f0-9]{32}$/.test(id)) {
    const { SessionContractError } = require('./session-provenance-service');
    throw new SessionContractError('session_api_binding_unavailable', '该模型来源已移除，请重新选择。', { status: 409 });
  }
  return { source: id, sourceLabel: item.name, defaultModel: registry.model };
}

async function sourceBinding(id) {
  const { source, sourceLabel } = await fixedRoute(id);
  return require('../../shared/api-binding').makeHostEnvironmentBinding({
    provider: 'openai', modelProviderHint: 'dual', label: sourceLabel,
    baseUrl: gateway + '/n/' + source + '/backend-api/codex',
  });
}

async function request(path, headers) {
  const response = await fetch(gateway + path, {
    headers, redirect: 'error', signal: AbortSignal.timeout(4500),
  });
  if (!response.ok) {
    const error = new Error('无法从 Mio 读取模型，请检查账号池和连接。');
    if (response.status === 503 && path.startsWith('/control/studio-route?')) {
      const { reason, retryAt } = await response.json();
      if (reason === 'no_available_account' || reason === 'offline') {
        error.reason = reason;
        if (Number.isFinite(retryAt)) error.retryAt = retryAt;
      }
    }
    throw error;
  }
  return response.json();
}

async function load(source) {
  const file = process.env.DUAL_CLIENT_KEY_FILE ||
    path.join(stateDir(), 'desktop.key');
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

// The CLI owns its account and catalog. Ask its stdio server in the same
// isolated home as managed turns, without reading or copying credentials.
const localHome=()=>process.env.DUAL_STUDIO_CODEX_HOME||path.join(process.env.RELAY_STATE_ROOT,'hosts/mac/codex');
function workspaceCommand(args=[]){
  const file=require('../../shared/providers.cjs').executable('codex');
  if(!file)throw Object.assign(Error('未找到 Codex CLI，请安装后再使用 Codex。'),{status:409});
  const codexHome=localHome();
  return {file,args,codexHome,env:{...process.env,CODEX_HOME:codexHome}};
}
async function localCatalog(){
  const {codexHome,file,args,env}=workspaceCommand(['app-server']);
  await fs.mkdir(codexHome,{recursive:true,mode:0o700});
  const child=require('node:child_process').spawn(file,args,{
    cwd:require('node:os').homedir(),env,stdio:['pipe','pipe','ignore'],timeout:12000
  });
  await require('node:events').once(child,'spawn');
  const lines=require('node:readline').createInterface({input:child.stdout})[Symbol.asyncIterator]();
  // If the CLI stops accepting commands, reject the pending read as well.
  child.stdin.once('error',error=>child.stdout.destroy(error));
  let serial=0;
  async function rpc(method,params){
    const id=++serial;
    child.stdin.write(JSON.stringify({method,id,params})+'\n');
    for(;;){
      const {value,done}=await lines.next();
      if(done)throw Error('本机 Codex 未返回模型信息，请检查 CLI。');
      const response=JSON.parse(value);
      if(response.id!==id)continue;
      if(response.error)throw Error(response.error.message);
      return response.result;
    }
  }
  try{
    await rpc('initialize',{clientInfo:{name:'mio',version:'1.9.0'}});
    const {account,requiresOpenaiAuth}=await rpc('account/read',{refreshToken:false});
    const models=[];
    let cursor=null;
    do{
      const page=await rpc('model/list',{cursor,limit:200});
      for(const row of page.data){
        models.push({
          id:row.id,displayName:row.displayName,default:row.isDefault,visible:!row.hidden,
          reasoningLevels:row.supportedReasoningEfforts.map(e=>e.reasoningEffort),
          defaultReasoningEffort:row.defaultReasoningEffort
        });
      }
      cursor=page.nextCursor;
    }while(cursor);
    const selected=models.find(m=>m.default&&m.visible)||models.find(m=>m.visible);
    if(!selected)throw Error('请检查本机 Codex 的可用模型。');
    return {models,defaultModel:selected.id,defaultEffort:selected.defaultReasoningEffort,
      sourceLabel:'本机 Codex',loginNeeded:requiresOpenaiAuth&&!account};
  }finally{
    child.stdin.end();
  }
}

// Route choice is per thread. Only model capabilities may be shared across threads.
async function catalog(thread, refresh = false, mioSourceId = '') {
  if(local){
    let entry=lists.get('local');
    if(refresh||!entry||entry.expires<Date.now()){
      entry={expires:Date.now()+60_000,promise:localCatalog().catch(err=>{
        if(err.status)throw err;
        throw Object.assign(Error('无法读取本机 Codex 模型，请检查 CLI。'),{status:409,cause:err});
      })};
      lists.set('local',entry);
      const discard=()=>{if(lists.get('local')===entry)lists.delete('local')};
      entry.promise.catch(discard);
    }
    return entry.promise;
  }
  const params = new URLSearchParams({ thread: thread || '' });
  const {source, ...route} = mioSourceId
    ? await fixedRoute(mioSourceId)
    : await request('/control/studio-route?' + params, { 'X-Dual': '1' });
  let entry = lists.get(source);
  if (refresh || !entry || entry.expires < Date.now()) {
    entry = { expires: Date.now() + 60_000, models: load(source) };
    lists.set(source, entry);
    entry.models.catch(() => { if (lists.get(source) === entry) lists.delete(source); });
  }
  const models = await entry.models;
  const selected = models.find(m => m.visible && m.id === route.defaultModel) || models.find(m => m.visible);
  if (!selected) throw Object.assign(Error('此来源未列出可选模型，请检查登录或切换来源。'), { status: 409 });
  return { ...route, models, defaultModel: selected.id, defaultEffort: selected.defaultReasoningEffort };
}

// Resolve the entire group before any launches. An agent may name a model,
// never a login. Only the gateway can nominate another eligible registration.
async function peerSelections(items) {
  const primary = await catalog('', local);
  const fail = message => { throw Object.assign(Error(message), { status: 409 }); };
  if (primary.loginNeeded) fail('请先在终端运行 mio login 登录工作台的 Codex。');
  const choices = new Map();
  const add = (catalog, source) => {
    for (const model of catalog.models) {
      if (model.visible && !choices.has(model.id)) choices.set(model.id, {model, source});
    }
  };
  add(primary, '');
  const alternatives = primary.alternatives;
  let unavailable = false;
  // Resolve aliases against one catalog for the entire group. A suffix on the
  // first source can be a full model ID (or a second suffix) on another.
  if (alternatives?.length && items.some(item => item.model && !choices.has(item.model))) {
    const results = await Promise.allSettled(alternatives.map(source => catalog('', false, source)));
    results.forEach((result, i) => {
      if (result.status === 'fulfilled') add(result.value, alternatives[i]);
      else unavailable = true;
    });
  }
  for (const item of items) {
    const requested = item.model || primary.defaultModel;
    const alias = requested.toLowerCase();
    const exact = choices.get(requested);
    const candidates = exact ? [exact] : [...choices.values()].filter(({model}) =>
      model.displayName?.toLowerCase() === alias || model.id.toLowerCase().split('-').at(-1) === alias);
    if (candidates.length !== 1 || (!exact && unavailable)) {
      const ids = candidates.length ? candidates.map(x => x.model.id) : [...choices.keys()];
      fail((unavailable ? '部分来源暂时无法读取，' : '') + '无法唯一确定 Codex 模型「' + requested +
        '」。请使用完整模型 ID，例如 ' + ids.join('、') + '。');
    }
    const {model, source} = candidates[0];
    if (item.effort && model.reasoningLevels && !model.reasoningLevels.includes(item.effort)) {
      if (!model.reasoningLevels.length) fail(model.id + ' 不支持指定思考强度，请移除该设置。');
      fail(model.id + ' 不支持该思考强度，请选择 ' + model.reasoningLevels.join('、') + '。');
    }
    item.model = model.id;
    item.mioSourceId = source;
  }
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

// The route is a prediction. A served response and CLI turn settings are
// independent observations, and can both outlive the next route's availability.
async function sessionModels(thread, refresh, fixed, file) {
  const [next, last, receipt] = await Promise.allSettled([
    catalog(thread, refresh, fixed),
    lastTurn(file),
    !local && thread && request('/control/studio-served?' + new URLSearchParams({ thread }), { 'X-Dual': '1' }),
  ]);
  const info = { fixed: !!fixed, ...last.value };
  info.history = (receipt.value?.history || []).map(({ sourceLabel, model, turnId, at }) =>
    ({ threadId: thread, sourceLabel, model, turnId, at }));
  const served = receipt.value?.served;
  if (served?.sourceLabel) {
    const { sourceLabel, model, turnId } = served;
    info.served = { threadId: thread, sourceLabel, model, turnId };
  }
  if (next.status === 'rejected') {
    const { code, reason, retryAt } = next.reason;
    const removed = code === 'session_api_binding_unavailable';
    return { ...info, error: local ? next.reason.message : removed ? '该模型来源已移除，请重新选择。' : '无法从 Mio 读取模型，请检查账号池和连接。',
      reason: removed ? 'source_removed' : reason || 'catalog_unavailable', retryAt };
  }
  const { sourceLabel, defaultModel, defaultEffort, models, loginNeeded } = next.value;
  return { ...info, sourceLabel, defaultModel, defaultEffort, loginNeeded, models: models.filter(item => item.visible) };
}

module.exports = { workspaceCommand, catalog, peerSelections, lastTurn, sourceBinding, sessionModels };
