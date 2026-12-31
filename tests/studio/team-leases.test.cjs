'use strict';
// A member that is busy, working for a long time, or a caller whose wake-up
// did not leave Mio must not turn finished work into a silent failure.
const assert=require('node:assert/strict');
const {test}=require('node:test');
const {spawnSync}=require('node:child_process');
const w=require('./workspace.cjs').start({wire:false});

// Codex members are reached through their native queue. Replace the queue
// and the journal reader before the relay binds them.
const native=w.load('shared/native-replies.cjs');
const codex={notices:[],release:undefined,started:false};
native.queueCodex=async (_identity,notice)=>{
  codex.notices.push(notice.match(/inbox:[a-f0-9]+/)[0]);
  return {thread:'00000000-0000-4000-8000-000000000001',since:Date.now(),offsets:new Map()};
};
native.waitForReply=async ({signal,onStart})=>{
  await new Promise(done=>{codex.release=done;signal.addEventListener('abort',done,{once:true})});
  signal.throwIfAborted();
  codex.started=true;
  await onStart?.();
  return {thread:'00000000-0000-4000-8000-000000000001',text:'结论'};
};
const createRounds=w.load('apps/relay/live-rounds.cjs');

function group(t,{to,member={},caller={}}){
  const from='claude:mac:caller';
  const {Terminal}=w.load('node_modules/@xterm/headless');
  const screen=new Terminal({allowProposedApi:true});
  t.after(()=>screen.dispose());
  const clients=new Map([[from,{id:from,conversation:true,cwd:w.cwd,ready:()=>({state:'ready'}),...caller}],
    [to,{id:to,cwd:w.cwd,teamReady:true,screen,...member}]]);
  clients.address=id=>id;clients.prior=()=>{};
  const rounds=createRounds({clients,sessions:{},ledger:{links(){},handoff(){}},publishRound(){}});
  const g=rounds.change({op:'connect',ids:[from,to]},true);
  t.after(()=>rounds.change({op:'stop',id:g.id},true));
  const tool=(key,name,args)=>rounds.tool(key,name,args,[from,to],{});
  const rows=()=>rounds.change({op:'detail',id:g.id},true).rows;
  return {from,to,group:g,rounds,tool,rows,clients,
    ask:()=>tool(from,'mio_ask',{requests:[{to:g.labels[to],task:'审查'}],background:true})};
}
const settle=async (t,check,step=0)=>{
  for(let i=0;i<500&&!check();i++){
    if(step)t.mock.timers.tick(step);
    await new Promise(setImmediate);
  }
  assert(check());
};

test('Codex 正忙超过 90 秒仍在等它处理来信，处理完照常交回',async t=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval','Date']});
  Object.assign(codex,{notices:[],started:false});
  const p=group(t,{to:'codex:mac:busy',member:{pid:process.pid}});
  await p.ask();
  await settle(t,()=>codex.notices.length===1&&codex.release);
  t.mock.timers.tick(5*60_000);
  await settle(t,()=>true);
  assert.equal(p.rows()[0].state,'submitted');
  assert.match(p.rows()[0].reason,/正忙/);
  assert.equal((await p.tool(p.to,'mio_find',{id:codex.notices[0]})).id,codex.notices[0]);
  codex.release();
  await settle(t,()=>p.rows()[0].state==='done');
  assert.equal(p.rows()[0].text,'结论');
});

test('排队期间 Codex 终端退出，来信算作没送出，可以重派',async t=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval','Date']});
  Object.assign(codex,{notices:[],started:false});
  const gone=spawnSync('true').pid;
  const p=group(t,{to:'codex:mac:gone',member:{pid:gone}});
  await p.ask();
  await settle(t,()=>codex.notices.length===1);
  await settle(t,()=>p.rows()[0].state==='failed',5000);
  const [row]=p.rows();
  assert.match(row.reason,/终端已退出/);
  assert.equal(row.submittedAt,undefined);
  assert.equal(p.rounds.list()[0].deliveryIssues[0].retryableTask,true);
  await assert.rejects(p.tool(p.to,'mio_find',{id:codex.notices[0]}),/来信已过期/);
});

test('领取来信后干活超过十分钟不会过期，成员的工具调用会续期',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const p=group(t,{to:'agy:mac:long'});
  await p.ask();
  await settle(t,()=>p.rows()[0].state==='submitted');
  const {inbox}=await p.tool(p.to,'mio_peers',{});
  await p.tool(p.to,'mio_find',{id:inbox.id});
  t.mock.timers.tick(50*60_000);
  await p.tool(p.to,'mio_peers',{});
  t.mock.timers.tick(50*60_000);
  await settle(t,()=>true);
  assert.equal(p.rows()[0].state,'working');
  assert.deepEqual(await p.tool(p.to,'mio_share',{channel:inbox.id,text:'做完了'}),{delivered:true});
  await settle(t,()=>p.rows()[0].state==='done');
  assert.equal(p.rows()[0].text,'做完了');
});

test('回执唤醒没送出时自动重试几次，之后可以手动补送',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let wakes=0,accept=false;
  const p=group(t,{to:'agy:mac:peer',caller:{turn:async ()=>{
    wakes++;
    if(!accept)throw Error('caller window not ready');
    return '';
  }}});
  await p.ask();
  await settle(t,()=>p.rows()[0].state==='submitted');
  const {inbox}=await p.tool(p.to,'mio_peers',{});
  await p.tool(p.to,'mio_find',{id:inbox.id});
  await p.tool(p.to,'mio_share',{channel:inbox.id,text:'做完了'});
  await settle(t,()=>wakes>=3,1000);
  t.mock.timers.tick(60_000);
  await settle(t,()=>true);
  assert.equal(wakes,3);
  const wake=p.rows().findLast(r=>r.wakeFor);
  assert.equal(wake.state,'failed');
  const issue=p.rounds.list()[0].deliveryIssues.find(i=>i.no===wake.no);
  assert.equal(issue.retryableReturn,true);
  accept=true;
  p.rounds.change({op:'retryReturn',id:p.group.id,no:wake.no},true);
  await settle(t,()=>wakes===4&&p.rows().findLast(r=>r.wakeFor).state==='done',100);
});

test('答复没写到发起方的连接上，就不算已取回，之后照常唤醒',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const {replyReceipt}=w.load('apps/relay/team-rules.cjs');
  let wakes=0;
  const p=group(t,{to:'agy:mac:reply',caller:{turn:async ()=>{wakes++;return ''}}});
  const {ticket}=await p.ask();
  await settle(t,()=>p.rows()[0].state==='submitted');
  const {inbox}=await p.tool(p.to,'mio_peers',{});
  await p.tool(p.to,'mio_find',{id:inbox.id});
  await p.tool(p.to,'mio_share',{channel:inbox.id,text:'做完了'});
  const receipt={taken:[]};
  const {replies:[reply]}=await replyReceipt.run(receipt,()=>p.tool(p.from,'mio_wait',{ticket}));
  assert.equal(reply.answer,'做完了');
  assert.equal(receipt.taken.length,1);
  assert.equal(p.rows()[0].returnedAt,undefined);
  receipt.taken[0].lost();
  await settle(t,()=>wakes===1,1000);
  assert(p.rows().some(r=>r.wakeFor?.includes(p.rows()[0].no)));
});

test('长答复唤醒发起方时带上结尾的结论，不只是开场白',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const prompts=[];
  const p=group(t,{to:'agy:mac:verbose',caller:{turn:async params=>{prompts.push(params.prompt);return ''}}});
  await p.ask();
  await settle(t,()=>p.rows()[0].state==='submitted');
  const {inbox}=await p.tool(p.to,'mio_peers',{});
  await p.tool(p.to,'mio_find',{id:inbox.id});
  const narration=Array.from({length:55},(_,i)=>'第 '+i+' 步：先读一遍相关文件，再检查一下调用的地方。').join('\n\n');
  await p.tool(p.to,'mio_share',{channel:inbox.id,text:narration+'\n\n结论：第 3 行少了判空，已经补上。'});
  await settle(t,()=>prompts.length===1,1000);
  assert.match(prompts[0],/结论：第 3 行少了判空，已经补上。/);
  assert.match(prompts[0],/用 mio_find 按 ID 取全文/);
});
