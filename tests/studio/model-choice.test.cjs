'use strict';
// Agents name models from memory. A wrong guess must come back to them,
// and a slow catalog must not stop a whole batch of new chats.
const assert=require('node:assert/strict');
const {test}=require('node:test');
const w=require('./workspace.cjs').start({wire:false});
const {resolve}=w.load('apps/relay/model-choice.cjs');
const createCatalogs=w.load('apps/relay/chat-models.cjs');
const row=(id,efforts=['low','high'])=>({id,name:id,resolvedModel:id,efforts});

test('“opus 5.5”只对应 5.5，不会错配到 4.5',()=>{
  assert.throws(()=>resolve([row('claude-opus-4-5'),row('claude-sonnet-5-5')],'opus 5.5','Claude Code'),/没有名为「opus 5.5」/);
  assert.equal(resolve([row('claude-opus-4-5'),row('claude-opus-5-5')],'opus 5.5','Claude Code').id,'claude-opus-5-5');
});

test('只给思考强度时也校验：不认识的强度和默认模型不支持的强度都退回',async()=>{
  const catalogs=createCatalogs({specFor:s=>s,adapters:{claude:{models:async ()=>
    ({models:[row('claude-opus-5-5',['low','high'])],appliedModel:'claude-opus-5-5'})}}});
  const source={provider:'claude',profileId:'effort-only'};
  await assert.rejects(catalogs.select({model:'',effort:'turbo'},source,w.cwd),/不支持思考强度「turbo」/);
  await catalogs.list(source,{cwd:w.cwd});
  await assert.rejects(catalogs.select({model:'',effort:'max'},source,w.cwd),/不支持该思考强度/);
  assert.deepEqual(await catalogs.select({model:'',effort:'high'},source,w.cwd),{model:'',effort:'high'});
});

test('模型目录迟迟读不出来时，按原名继续创建，不拒掉整批',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const catalogs=createCatalogs({specFor:s=>s,adapters:{agy:{models:()=>new Promise(()=>{})}}});
  const pending=catalogs.select({model:'gemini-helium',effort:'high'},{provider:'agy',profileId:'slow'},w.cwd);
  for(let i=0;i<20;i++)await new Promise(setImmediate);
  t.mock.timers.tick(8000);
  assert.deepEqual(await pending,{model:'gemini-helium',effort:'high'});
});
