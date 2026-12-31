'use strict';
// What happens to a task that never reached the member, and what must not
// happen to one that might have.
const assert=require('node:assert/strict');
const {test,beforeEach,afterEach}=require('node:test');
const w=require('./workspace.cjs').start();
const now=Date.now;
let count=0;
beforeEach(()=>w.setAgy({}));
afterEach(()=>{Date.now=now});
const later=ms=>{const base=Date.now;Date.now=()=>base()+ms};
const prompts=()=>w.sent('session/prompt').length;
async function pair(){
  const {id}=await w.action({op:'new',provider:'agy',cwd:w.cwd,title:'主理 '+ ++count,model:'gemini-helium'});
  const {peers:[peer]}=await w.tool(id,'mio_create',{titles:['成员'],provider:'agy',model:'helium'});
  const job=()=>w.rounds.list().find(j=>j.ids.includes(id));
  const member=job().ids.find(k=>k!==id);
  const ask=async(task,more={},options={})=>(await w.tool(id,'mio_ask',{requests:[{to:peer.name,task,...more}],...options})).replies[0];
  const rows=()=>w.rounds.change({op:'detail',id:job().id},true).rows;
  return {id,member,peer,job,ask,rows};
}

test('没发出去的任务可以马上重派，不占调用次数',async()=>{
  const p=await pair(),before=prompts();
  w.setAgy({exit:'session/new'});
  const lost=await p.ask('审查');
  assert.deepEqual([lost.state,lost.submitted,lost.received],['failed',false,false]);
  assert.match(lost.reason,/没有发出/);
  assert.equal(p.job().used,0);
  assert.equal(p.job().deliveryIssues[0].retryableTask,true);
  w.setAgy({});
  const next=await p.ask('审查');
  assert.deepEqual([next.state,next.answer],['done','审查完成']);
  assert.equal(prompts(),before+1);
  assert.equal(p.job().used,1);
  // The new attempt replaces the old one everywhere.
  assert.equal(p.rows()[1].repeatOf,lost.id);
  assert.deepEqual(p.job().deliveryIssues,[]);
});

test('连续发不出去时不会无限重派',async()=>{
  const p=await pair();
  w.setAgy({exit:'session/new'});
  const ids=[];
  for(let i=0;i<4;i++)ids.push((await p.ask('审查')).id);
  assert.equal(p.rows().length,2);
  assert.equal(new Set(ids.slice(1)).size,1);
  assert.equal(p.job().used,0);
  // An explicit repeat, or a pause, is a deliberate new attempt.
  await p.ask('审查',{repeatOf:ids[1]});
  assert.equal(p.rows().length,3);
  later(61000);
  w.setAgy({});
  assert.equal((await p.ask('审查')).state,'done');
});

test('已经交给模型的任务断线后不自动重发，也不退次数',async()=>{
  const p=await pair(),before=prompts();
  w.setAgy({exit:'session/prompt'});
  const lost=await p.ask('审查');
  assert.deepEqual([lost.state,lost.submitted],['failed',true]);
  w.setAgy({});
  assert.equal((await p.ask('审查')).id,lost.id);
  assert.equal(prompts(),before+1);
  assert.equal(p.job().used,1);
  assert(!p.rows()[0].retryableTask);
});

test('重启后仍知道任务没有发出，可以补送一次',async()=>{
  const p=await pair();
  w.setAgy({exit:'session/new'});
  await p.ask('审查');
  w.setAgy({});
  w.open();
  const {used,deliveryIssues:[issue]}=p.job();
  assert.deepEqual([used,issue.kind,issue.retryableTask],[0,'task',true]);
  w.rounds.change({op:'retryTask',id:p.job().id,no:issue.no},true);
  await w.until(()=>p.rows().at(-1).state==='done');
  assert.equal(p.job().used,1);
  assert.deepEqual(p.job().deliveryIssues.filter(i=>i.kind==='task'),[]);
});

test('流程中没发出去的步骤不计次数',async()=>{
  const p=await pair();
  w.setAgy({exit:'session/new'});
  w.rounds.change({op:'runFlow',id:p.job().id,brief:'审查',edges:[{from:p.id,to:p.member}]},true);
  await w.until(()=>p.job().flow.phase==='failed');
  assert.equal(p.job().used,0);
});

test('对方忙或已暂停时一直排队，不会因等候过久失败',async()=>{
  const p=await pair();
  w.setAgy({delay:1500});
  await w.action({op:'send',id:p.member,request:'own',text:'先做这件事'});
  const {state}=await p.ask('审查',{},{background:true});
  assert.equal(state,'queued');
  later(11*60000);
  assert.equal((await w.until(()=>p.rows()[0].state!=='queued'&&p.rows()[0].state!=='attention'&&p.rows()[0])).reason,'');
  await w.until(()=>p.rows()[0].state==='done');

  w.rounds.change({op:'pause',id:p.job().id},true);
  w.rounds.change({op:'resume',id:p.job().id},true);
  await p.ask('再审查',{},{background:true});
  w.rounds.change({op:'pause',id:p.job().id},true);
  later(11*60000);
  await new Promise(resolve=>setTimeout(resolve,1000));
  w.rounds.change({op:'resume',id:p.job().id},true);
  await w.until(()=>p.rows()[1].state==='done');
});

test('派发前一刻用户先发了消息，任务继续排队',async()=>{
  const p=await pair(),tree=w.load('apps/relay/changes.cjs'),mark=tree.mark;
  let once=true;
  tree.mark=async cwd=>{
    if(once){once=false;await w.action({op:'send',id:p.member,request:'race',text:'用户插了一条'})}
    return mark(cwd);
  };
  try{assert.equal((await p.ask('审查')).state,'done')}
  finally{tree.mark=mark}
});

test('agy 启动后没有响应时放弃等待，任务算作未发出',async()=>{
  const p=await pair(),timer=globalThis.setTimeout;
  w.setAgy({hang:'initialize'});
  globalThis.setTimeout=(fn,ms,...args)=>timer(fn,ms===120000?50:ms,...args);
  try{
    const lost=await p.ask('审查');
    assert.deepEqual([lost.state,lost.submitted],['failed',false]);
    assert.match(lost.reason,/没有响应/);
  }finally{globalThis.setTimeout=timer}
  assert.equal(p.job().used,0);
});

test('用户停止的任务说明原因，不会被自动重派',async()=>{
  const p=await pair();
  for(const hang of ['initialize','session/prompt']){
    w.setAgy({hang});
    const task='审查 '+hang,wait=p.ask(task),before=w.sent(hang).length;
    await w.until(()=>w.sent(hang).length>before);
    await w.action({op:'stop',id:p.member,seq:w.info(p.member).turnSeq});
    const lost=await wait;
    assert.deepEqual([lost.state,lost.reason,lost.issueCode],['failed','用户已停止这次任务。','stopped']);
    w.setAgy({});
    assert.equal((await p.ask(task)).id,lost.id);
  }
  assert.equal(p.job().used,1);
  assert.deepEqual(p.job().deliveryIssues,[]);
});
