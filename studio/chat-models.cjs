'use strict';
// Model catalogs for the native Claude and Antigravity chats. Each login and
// configuration has its own list. Nothing here starts a turn or keeps a login.
const {plain,matches,resolve,checkEffort,effortSuffix,refuse}=require('./model-choice.cjs');
const names={claude:'Claude Code',agy:'Antigravity'};
const effortLevels=['low','medium','high','xhigh','max'];
const levelsFor=provider=>provider==='agy'?['none',...effortLevels]:effortLevels;
const fail=(message,status=400)=>{throw Object.assign(Error(message),{status})};
// How long a request waits for a model catalog before going on without it.
const CATALOG_WAIT=8000;
function within(work,ms=CATALOG_WAIT){
  let timer;
  const late=new Promise(resolve=>{timer=setTimeout(resolve,ms,null);timer.unref?.()});
  work.catch(()=>{});
  return Promise.race([work,late]).finally(()=>clearTimeout(timer));
}

function modelId(s){
  if(s===undefined||s==='')return '';
  if(typeof s!=='string'||s.length>140||!/^[-\p{L}\d.:/()_+ \[\]]+$/u.test(s)||s[0]==='-')fail('模型名称无效。');
  return s;
}

module.exports=function({adapters,specFor}){
  const cache=require('./catalog-cache.cjs').shared();
  const scopeFor=({provider,profileId,configId},{model='',cwd=''}={})=>
    [provider,profileId||'',configId||'',...(provider==='claude'?[model,cwd]:[])];

  async function read(source,model,cwd){
    const {provider}=source;
    const result=await adapters[provider].models(specFor(source),model,cwd);
    const rows=provider==='claude'?result.models:result;
    const levels=levelsFor(provider);
    return {models:rows.map(row=>({...row,efforts:levels.filter(level=>row.efforts.includes(level))})),
      appliedModel:result.appliedModel,appliedEffort:levels.includes(result.appliedEffort)?result.appliedEffort:undefined};
  }
  function list(source,{model='',cwd='',refresh=false}={}){
    return cache.get(scopeFor(source,{model,cwd}),()=>read(source,model,cwd),refresh);
  }

  const rowFor=(rows,model)=>rows.find(row=>row.id===model)||rows.findLast(row=>row.resolvedModel===model);

  // Format checks for a selection made in the UI. The menu already offered
  // IDs from this catalog, so only contradict it with a list we have.
  function settings(data,source){
    const model=modelId(data.model),effort=data.effort??'';
    if(effort!==''&&!levelsFor(source.provider).includes(effort))fail('请选择可用的思考强度。');
    const rows=cache.fresh(scopeFor(source,{model:source.model||'',cwd:source.cwd||''}))?.models;
    const selected=effort&&rows&&rowFor(rows,model);
    if(selected&&!selected.efforts.includes(effort))fail('所选模型不支持此思考强度，请重新选择。');
    return {model,effort};
  }

  // An agent types a model from memory. Resolve it before a conversation
  // exists, so a wrong name comes back to that agent instead of failing later
  // in every new chat.
  async function select({model,effort},source,cwd){
    const {provider}=source,agent=names[provider];
    const requested=modelId(model);
    if(effort&&!levelsFor(provider).includes(effort))
      refuse(agent+' 不支持思考强度「'+effort+'」，请选择 '+levelsFor(provider).join('、')+'。');
    if(!requested){
      // An effort alone applies to the model this chat starts with. Check it
      // against that model when its catalog is already known.
      const known=effort&&cache.fresh(scopeFor(source,{cwd:provider==='claude'?cwd:''}));
      const row=known&&known.appliedModel&&rowFor(known.models,known.appliedModel);
      if(row)checkEffort(row.id,row.efforts,effort);
      return {model:'',effort};
    }
    let result;
    try{
      const scope={cwd:provider==='claude'?cwd:''};
      // A slow catalog must not hold up, or time out, a whole batch. The
      // adapter checks the same name against the live session before it
      // sends anything, so an unchecked name is still safe here.
      result=await within(list(source,scope));
      if(!result)return {model:requested,effort};
      const old=rowFor(result.models,requested);
      if(result.stale&&(!old||effort&&!old.efforts.includes(effort)))
        result=await within(list(source,{...scope,refresh:true}))||result;
    }
    catch(error){
      // A missing CLI or login is final. A slow catalog is not: the adapter
      // checks the same name against the live session before sending anything.
      if(error.status)throw error;
      return {model:requested,effort};
    }
    const rows=result.models,known=rowFor(rows,requested);
    if(result.stale&&(!known||effort&&!known.efforts.includes(effort)))return {model:requested,effort};
    let id=requested,row=known;
    // The CLI accepts pinned versions that its own menu leaves out.
    if(!known&&!(provider==='claude'&&/^claude-[\w.-]+(?:\[1m\])?$/.test(requested))){
      // `agy models` prints one ID per level, e.g. gemini-helium-high.
      const slug=plain(requested);
      const level=provider==='agy'&&!matches(rows,requested).length&&slug.match(effortSuffix)?.[1];
      if(level&&effort&&effort!==level)refuse('模型「'+requested+'」与思考强度 '+effort+' 不一致，请只指定一种。');
      row=resolve(rows,level?slug.replace(effortSuffix,''):requested,agent);
      id=row.id;effort||=level||undefined;
    }
    if(row)checkEffort(id,row.efforts,effort);
    return {model:id,effort};
  }

  return {list,settings,select};
};
module.exports.modelId=modelId;
