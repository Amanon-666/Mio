'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const w=require('./workspace.cjs').start();
const bin=path.join(w.home,'.local/bin/claude');
const version='claude-opus-5-6';
const levels=['low','medium','high','xhigh','max'];

test('自动目录保留 Mac 的默认模型，指定和已归属的会话继续读单一来源',async t=>{
  const key=path.join(w.root,'desktop.key'),source='api-'+'2'.repeat(32);
  fs.writeFileSync(key,'fixture');
  fs.writeFileSync(path.join(w.root,'sources.json'),JSON.stringify({model:'sol',sources:[{name:'4090',apiRef:source}]}));
  const {DUAL_STATE, MIO_LOCAL_ONLY}=process.env;
  process.env.DUAL_STATE=w.root;
  delete process.env.MIO_LOCAL_ONLY;
  const name=path.join(w.app,'apps/relay/models.cjs'),loaded=require.cache[name];
  delete require.cache[name];
  let gateway;
  try{gateway=require(name)}
  finally{
    if(loaded)require.cache[name]=loaded;else delete require.cache[name];
    if(MIO_LOCAL_ONLY===undefined)delete process.env.MIO_LOCAL_ONLY;else process.env.MIO_LOCAL_ONLY=MIO_LOCAL_ONLY;
  }
  t.after(()=>{
    if(DUAL_STATE===undefined)delete process.env.DUAL_STATE;else process.env.DUAL_STATE=DUAL_STATE;
  });
  const calls=[];
  t.mock.method(globalThis,'fetch',async raw=>{
    const url=new URL(raw);calls.push(url.pathname);
    if(url.pathname==='/control/studio-route'){
      return Response.json({source:'gpu',sourceLabel:'自动 · 4090',defaultModel:'sol',automatic:!url.searchParams.get('thread')});
    }
    if(url.pathname==='/control/studio-served')return Response.json({});
    if(url.pathname==='/backend-api/codex/models')return Response.json({
      models:[{slug:'sol',display_name:'Sol',visibility:'list'},{slug:'luna',visibility:'hide'}],
      data:[{id:'sol'},{id:'luna'}],
    });
    return Response.json({models:[{slug:'luna',display_name:'Luna',visibility:'list'}]});
  });
  const automatic=await gateway.sessionModels('',false,'');
  assert.deepEqual([automatic.defaultModel,automatic.models.map(m=>m.id)],['sol',['sol','luna']]);
  const peer={model:'sol'};
  await gateway.peerSelections([peer]);
  assert.equal(peer.mioSourceId,'');
  assert.deepEqual((await gateway.sessionModels('existing',false,'')).models.map(m=>m.id),['luna']);
  assert.deepEqual((await gateway.sessionModels('',false,source)).models.map(m=>m.id),['luna']);
  assert.deepEqual(calls.filter(p=>p.endsWith('/models')),
    ['/backend-api/codex/models','/n/gpu/backend-api/codex/models','/n/'+source+'/backend-api/codex/models']);
});

test('Claude 从近期使用中发现固定版本，按 CLI 单独确认强度，保留默认别名',async()=>{
  fs.writeFileSync(bin,`#!/usr/bin/env node
const rows=[{value:'opus',displayName:'Opus',resolvedModel:'claude-opus-5-5',supportedEffortLevels:['low','high']}];
const id='claude-opus-5-6';
if(process.argv.includes(id))rows.push({value:id,displayName:id,resolvedModel:id,supportedEffortLevels:['low','medium','high','xhigh','max']});
require('readline').createInterface({input:process.stdin}).on('line',line=>{
  const {type,request_id,request}=JSON.parse(line);
  if(type!=='control_request')process.exit(1);
  const response=request.subtype==='initialize'?{models:rows}:request.subtype==='get_settings'?{applied:{model:'opus'}}:
    {rate_limits:null,behaviors:{week:{models:[{name:id,pct:83},{name:'claude-opus-5-5'},{name:'not-a-model'}]}}};
  console.log(JSON.stringify({type:'control_response',response:{request_id,subtype:'success',response}}));
});`);
  const list=model=>w.action({op:'models',provider:'claude',cwd:w.cwd,model});
  for(const pin of ['',version]){
    const result=await list(pin);
    assert.equal(result.appliedModel,'opus');
    assert.deepEqual(result.models.map(r=>r.id).sort(),[version,'opus']);
    assert.deepEqual(result.models.find(r=>r.id===version),{id:version,name:'Opus 5.6',resolvedModel:version,efforts:levels});
    assert.deepEqual(result.models.find(r=>r.id==='opus').efforts,['low','high']);
  }
});

test('模型目录过期立即给旧值，等刷新时共用查询，失败仍能使用旧目录',async t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});
  const {create}=require('../../studio/catalog-cache.cjs');
  const root=fs.mkdtempSync(path.join(w.root,'catalog-'));
  const cache=create(root),key=['codex','@auto'];
  const result=id=>({models:[{id,reasoningLevels:['high'],token:'never save'}],defaultModel:id,account:'private'});
  let calls=0,finish;
  const load=()=>{calls++;return calls===1?result('first'):new Promise(resolve=>{finish=resolve})};
  assert.equal((await cache.get(key,load)).stale,false);
  t.mock.timers.setTime(62000);
  assert.deepEqual(await cache.get(key,load),{models:[{id:'first',reasoningLevels:['high']}],defaultModel:'first',stale:true});
  const waiting=cache.get(key,load,'wait');
  assert.equal(calls,2);
  finish(result('second'));
  assert.equal((await waiting).defaultModel,'second');
  const failure=()=>{calls++;throw Error('需要重新登录')};
  const stale=await cache.get(key,failure,true);
  assert.deepEqual([stale.defaultModel,stale.stale,stale.error],['second',true,'需要重新登录']);
  await cache.get(key,failure);
  assert.equal(calls,3);
  const file=path.join(root,'model-catalogs.json');
  assert.equal(fs.statSync(file).mode&0o777,0o600);
  assert.doesNotMatch(fs.readFileSync(file,'utf8'),/never save|private/);
  const restarted=create(root);
  assert.equal((await restarted.get(key,failure)).defaultModel,'second');
  assert.equal(calls,3);
});
