'use strict';
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {randomUUID}=require('node:crypto');

const age=60_000, backoff=15_000, limit=96;
const strings=(from,keys)=>Object.fromEntries(keys.filter(k=>typeof from[k]==='string').map(k=>[k,from[k].slice(0,256)]));
const flags=(from,keys)=>Object.fromEntries(keys.filter(k=>typeof from[k]==='boolean').map(k=>[k,from[k]]));
const levels=value=>Array.isArray(value)?value.filter(s=>['none','minimal','low','medium','high','xhigh','max'].includes(s)):undefined;
function catalog(value){
  return {...strings(value,['defaultModel','defaultEffort','appliedModel','appliedEffort']),
    models:value.models.slice(0,256).filter(row=>row&&typeof row.id==='string').map(row=>({
      ...strings(row,['id','name','displayName','resolvedModel','defaultEffort','defaultReasoningEffort']),
      ...flags(row,['default','visible']),
      ...(Array.isArray(row.efforts)&&{efforts:levels(row.efforts)}),
      ...(Array.isArray(row.reasoningLevels)&&{reasoningLevels:levels(row.reasoningLevels)})
    }))};
}
function trim(rows){
  return [...rows].sort((a,b)=>b[1].at-a[1].at).slice(0,limit);
}
function create(root){
  const file=path.join(root,'model-catalogs.json');
  function disk(){
    try{
      const rows=JSON.parse(fs.readFileSync(file,'utf8'));
      return new Map(trim(rows.filter(row=>Array.isArray(row)&&typeof row[0]==='string'&&
        Number.isFinite(row[1]?.at)&&Array.isArray(row[1]?.value?.models)))
        .map(([key,{at,value}])=>[key,{at,value:catalog(value)}]));
    }catch{return new Map()}
  }
  const entries=disk(),pending=new Map(),failed=new Map();
  const stale=entry=>Date.now()-entry.at>=age;
  function save(key,entry){
    entries.set(key,entry);
    const retained=new Map(trim(entries));
    for(const k of entries.keys())if(!retained.has(k))entries.delete(k);
    const merged=disk();
    merged.set(key,entry);
    const temporary=file+'.'+randomUUID();
    try{
      fs.mkdirSync(root,{mode:0o700,recursive:true});
      fs.writeFileSync(temporary,JSON.stringify(trim(merged)),{mode:0o600,flag:'wx'});
      fs.renameSync(temporary,file);
    }catch(error){
      fs.rmSync(temporary,{force:true});
      console.warn('mio model catalogs:',error.code||error.name);
    }
  }
  function refresh(key,load){
    if(!pending.has(key))pending.set(key,Promise.resolve().then(load).then(result=>{
      if(result.loginNeeded)throw Object.assign(Error('本机 Codex 需要登录，请运行 mio login'),{status:409,loginNeeded:true});
      const entry={at:Date.now(),value:catalog(result)};
      save(key,entry);
      failed.delete(key);
      return {...entry.value,stale:false};
    }).catch(error=>{
      if(failed.size>=limit)failed.delete(failed.keys().next().value);
      failed.set(key,{until:Date.now()+backoff,error});
      const old=entries.get(key);
      if(!old)throw error;
      return {...old.value,stale:true,error:error.message,loginNeeded:error.loginNeeded};
    }).finally(()=>pending.delete(key)));
    return pending.get(key);
  }
  async function get(scope,load,mode){
    const key=JSON.stringify(scope),entry=entries.get(key),failure=failed.get(key);
    if(mode===true)return refresh(key,load);
    if(mode==='wait'&&pending.has(key))return pending.get(key);
    if(failure?.until>Date.now()){
      if(!entry)throw failure.error;
      return {...entry.value,stale:true,error:failure.error.message,loginNeeded:failure.error.loginNeeded};
    }
    if(!entry)return refresh(key,load);
    if(!stale(entry)&&!failure)return {...entry.value,stale:false};
    const work=refresh(key,load);
    if(mode==='wait')return work;
    work.catch(()=>{});
    return {...entry.value,stale:true};
  }
  function fresh(scope){
    const key=JSON.stringify(scope),entry=entries.get(key);
    if(entry&&!stale(entry)&&!failed.has(key))return entry.value;
  }
  return {get,fresh};
}
let shared;
module.exports={create,shared:()=>shared??=create(process.env.RELAY_STATE_ROOT||path.join(os.homedir(),'.local/state/dual-next/studio'))};
