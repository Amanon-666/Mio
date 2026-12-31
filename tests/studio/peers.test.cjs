'use strict';
// An AGY conversation creates teammates, assigns work and reads the replies.
const assert=require('node:assert/strict');
const {test,beforeEach}=require('node:test');
const w=require('./workspace.cjs').start();
let count=0;
beforeEach(()=>w.setAgy({}));
const boss=(model='gemini-helium',effort='medium')=>
  w.action({op:'new',provider:'agy',cwd:w.cwd,title:'主理 '+ ++count,model,effort});
const chats=()=>w.dialogs.list().length;
const rejects=(promise,pattern)=>assert.rejects(promise,error=>{
  assert.match(error.message,pattern);
  assert.equal(error.status,409);
  return true;
});
const prompts=()=>w.sent('session/prompt').length;

test('用简称创建的五名成员都能完成任务',async()=>{
  const {id}=await boss();
  const {peers}=await w.tool(id,'mio_create',{titles:['结构','技术','语言','图表','答辩'],provider:'agy',model:'helium',effort:'medium'});
  assert.deepEqual(peers.map(p=>p.model),Array(5).fill('gemini-helium'));
  const {replies}=await w.tool(id,'mio_ask',{requests:peers.map(p=>({to:p.name,task:'审查'+p.alias}))});
  assert.deepEqual(replies.map(r=>[r.state,r.answer]),Array(5).fill(['done','审查完成']));
  assert.equal(prompts(),5);
  for(const {params} of w.sent('session/set_config_option').filter(r=>r.params.configId==='model'))
    assert.equal(params.value,'gemini-helium');
});

test('名称有误时当场告诉发起者可选项，不留下空对话',async()=>{
  const {id}=await boss(),before=chats();
  await rejects(w.tool(id,'mio_create',{titles:['甲'],provider:'agy',model:'argon'}),/没有名为「argon」.*gemini-helium/);
  await rejects(w.tool(id,'mio_create',{titles:['甲'],provider:'agy',model:'neon'}),
    /「neon」对应多个.*gemini-4-neon、gemini-pro-orchestrator-neon/);
  await rejects(w.tool(id,'mio_create',{titles:['甲'],provider:'agy',model:'helium',effort:'max'}),/gemini-helium 不支持该思考强度.*low/);
  // One wrong entry must not leave the rest of the batch half created.
  await rejects(w.tool(id,'mio_create',{conversations:[{title:'甲',model:'helium'},{title:'乙',model:'argon'}]}),/argon/);
  assert.equal(chats(),before);
});

test('显示名和带强度的完整 ID 都能识别',async()=>{
  const {id}=await boss('gemini-4-neon','high');
  const {peers}=await w.tool(id,'mio_create',{conversations:[
    {title:'显示名',model:'Gemini Helium'},{title:'带强度',model:'gemini-helium-high'},{title:'家族名',model:'opus'}]});
  assert.deepEqual(peers.map(p=>p.model),['gemini-helium','gemini-helium','claude-opus-5-5']);
  const saved=title=>w.dialogs.list().find(d=>d.title===title);
  assert.equal(saved('带强度').effort,'high');
  assert.equal(saved('显示名').effort,'');
  await rejects(w.tool(id,'mio_create',{titles:['冲突'],model:'gemini-helium-high',effort:'low'}),/不一致/);
});

test('不指定模型时沿用发起者的选择，读不到目录也能创建',async()=>{
  const {id}=await boss('gemini-4-neon','high');
  w.setAgy({offline:true});
  const reads=w.sent('models').length;
  await w.tool(id,'mio_create',{titles:['沿用'],provider:'agy'});
  const made=w.dialogs.list().find(d=>d.title==='沿用');
  assert.deepEqual([made.model,made.effort],['gemini-4-neon','high']);
  assert.equal(w.sent('models').length,reads);
});

test('目录暂时读不到时仍可创建，发送前再确认简称',async()=>{
  const {id}=await boss();
  w.setAgy({offline:true});
  const kept=await w.action({op:'models',provider:'agy',cwd:w.cwd,refresh:true});
  assert.ok(kept.models.length&&kept.stale);
  assert.match(kept.error,/无法获取 Antigravity 模型/);
  const {peers:[peer]}=await w.tool(id,'mio_create',{titles:['离线创建'],provider:'agy',model:'helium'});
  const {replies:[reply]}=await w.tool(id,'mio_ask',{requests:[{to:peer.name,task:'审查'}]});
  assert.equal(reply.state,'done');
  assert.equal(w.dialogs.list().find(d=>d.title==='离线创建').model,'gemini-helium');
});

test('Claude 接受别名和固定版本，拒绝不存在的名称',async()=>{
  const {id}=await boss();
  const {peers}=await w.tool(id,'mio_create',{conversations:[
    {title:'别名',provider:'claude',model:'Opus',effort:'high'},{title:'固定版本',provider:'claude',model:'claude-opus-4-1'}]});
  assert.deepEqual(peers.map(p=>p.model),['opus','claude-opus-4-1']);
  await rejects(w.tool(id,'mio_create',{titles:['错误'],provider:'claude',model:'helium'}),/Claude Code 没有名为「helium」.*sonnet、opus/);
});

test('发送时模型已下架，发起者能看到原因并在恢复后重新提交',async()=>{
  const {id}=await boss();
  const {peers:[peer]}=await w.tool(id,'mio_create',{titles:['下架'],provider:'agy',model:'helium'});
  w.setAgy({acpModels:[['gemini-4-neon-high','Gemini Neon']]});
  const before=prompts();
  const {replies:[reply]}=await w.tool(id,'mio_ask',{requests:[{to:peer.name,task:'审查'}]});
  assert.equal(reply.issueCode,'model');
  assert.match(reply.reason,/没有名为「gemini-helium」.*gemini-4-neon/);
  assert.equal(prompts(),before);
  const job=w.rounds.list().find(j=>j.ids.includes(id));
  const [issue]=job.deliveryIssues;
  assert.deepEqual([issue.kind,issue.retryableTask],['task',true]);
  w.setAgy({});
  w.rounds.change({op:'retryTask',id:job.id,no:issue.no},true);
  await w.until(()=>w.rounds.list().find(j=>j.id===job.id).last.state==='done');
  assert.equal(prompts(),before+1);
  assert.throws(()=>w.rounds.change({op:'retryTask',id:job.id,no:issue.no},true),/不能补送/);
});

test('以前存成简称的对话再次发送时自动改用准确 ID',async()=>{
  const {id}=await boss('helium','medium');
  await w.action({op:'send',id,request:'legacy',text:'继续审查'});
  const row=await w.idle(id);
  assert.deepEqual([row.state,row.model],['idle','gemini-helium']);
});

test('旧版 agy 的扁平模型列表仍可使用',async()=>{
  w.setAgy({flat:true});
  const {id}=await boss('gemini-helium','high');
  await w.action({op:'send',id,request:'flat',text:'审查'});
  assert.equal((await w.idle(id)).modelLabel,'gemini-helium-high');
  const other=await boss('gemini-helium','high');
  w.setAgy({flat:true,acpModels:[['gemini-helium-low'],['gemini-helium-medium']]});
  await w.action({op:'send',id:other.id,request:'flat-high',text:'审查'});
  assert.match((await w.idle(other.id)).reason,/gemini-helium 不支持该思考强度，请选择 low、medium/);
});

test('刷新会重新读取模型，不受缓存影响',async()=>{
  const source={op:'models',provider:'agy',cwd:w.cwd};
  await w.action({...source,refresh:true});
  const reads=w.sent('models').length;
  await w.action(source);
  assert.equal(w.sent('models').length,reads);
  w.setAgy({models:[['gemini-5-argon-high','Argon']]});
  const {models}=await w.action({...source,refresh:true});
  assert.deepEqual(models.map(m=>m.id),['gemini-5-argon']);
});

test('Codex 成员沿用同一套命名规则',async()=>{
  const {peerSelections}=w.load('apps/relay/models.cjs');
  const items=[{model:'sol',effort:'high'},{model:'GPT-6 Astra'},{}];
  await peerSelections(items);
  assert.deepEqual(items.map(i=>i.model),['gpt-6-sol','gpt-6-astra','gpt-6-sol']);
  await rejects(peerSelections([{model:'gpt-6'}]),/无法唯一确定.*gpt-6-sol、gpt-6-astra/);
  await rejects(peerSelections([{model:'astra',effort:'high'}]),/gpt-6-astra 不支持该思考强度，请选择 medium/);
});
