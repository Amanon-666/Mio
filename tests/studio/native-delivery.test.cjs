'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const w=require('./workspace.cjs').start({wire:false});

test('Codex 来信通知的回执丢失时保留待核对状态，不再投递',async t=>{
  const native=w.load('shared/native-replies.cjs');
  let notices=0,inbox;
  const queue=t.mock.method(native,'queueCodex',async (_identity,notice)=>{
    notices++;
    inbox=notice.match(/inbox:[a-f0-9]+/)[0];
    throw Object.assign(Error('无法确认 Codex 是否已排队。请核对原终端，避免重复发送。'),
      {status:409,deliveryUnknown:true});
  });
  const createRounds=w.load('apps/relay/live-rounds.cjs');
  queue.mock.restore();
  const from='claude:mac:caller',to='codex:mac:terminal';
  const {Terminal}=w.load('node_modules/@xterm/headless');
  const screen=new Terminal();
  t.after(()=>screen.dispose());
  const clients=new Map([[from,{id:from,conversation:true,cwd:w.cwd,ready:()=>({state:'ready'})}],
    [to,{id:to,cwd:w.cwd,teamReady:true,screen}]]);
  clients.address=id=>id;
  const rounds=createRounds({clients,sessions:{},ledger:{},publishRound(){}});
  const group=rounds.change({op:'connect',ids:[from,to]},true);
  t.after(()=>rounds.change({op:'stop',id:group.id},true));
  const ask=options=>rounds.tool(from,'mio_ask',{requests:[{to:group.labels[to],task:'审查',...options}]},[from,to],{});
  const {replies:[reply]}=await ask();
  assert.deepEqual([reply.state,reply.submitted,reply.received],['failed',false,false]);
  assert.match(reply.reason,/无法确认 Codex 是否已排队/);
  const snapshot=rounds.list()[0];
  assert.equal(snapshot.used,1);
  assert.deepEqual(snapshot.deliveryIssues.map(i=>[i.kind,i.retryableTask]),[['verify',false]]);
  assert.equal((await ask()).replies[0].id,reply.id);
  await assert.rejects(ask({repeatOf:reply.id}),/送达情况待核对/);
  await assert.rejects(rounds.tool(to,'mio_find',{id:inbox},[from,to],{}),/来信已过期/);
  assert.equal(notices,1);
});

// A letter waits in Mio until the member opens it. Closing it unopened means
// the text never left, so it may be sent again and costs nothing.
function letterbox(t){
  const from='codex:mac:caller',to='agy:mac:terminal';
  const {Terminal}=w.load('node_modules/@xterm/headless');
  const screen=new Terminal({allowProposedApi:true});
  t.after(()=>screen.dispose());
  const clients=new Map([[from,{id:from,conversation:true,cwd:w.cwd,ready:()=>({state:'ready'})}],
    [to,{id:to,cwd:w.cwd,teamReady:true,screen}]]);
  clients.address=id=>id;clients.prior=()=>{};
  const rounds=w.load('apps/relay/live-rounds.cjs')({clients,sessions:{},ledger:{},publishRound(){}});
  const group=rounds.change({op:'connect',ids:[from,to]},true);
  t.after(()=>rounds.change({op:'stop',id:group.id},true));
  const tool=(key,name,args)=>rounds.tool(key,name,args,[from,to],{});
  const rows=()=>rounds.change({op:'detail',id:group.id},true).rows;
  return {from,to,group,rounds,tool,rows,
    ask:()=>tool(from,'mio_ask',{requests:[{to:group.labels[to],task:'审查'}],background:true})};
}
const tick=async check=>{for(let i=0;i<500&&!check();i++)await new Promise(setImmediate);assert(check())};

test('来信十分钟没人领就算没送出，可以重发，原来那封作废',async t=>{
  const real=setTimeout;
  t.mock.timers.enable({apis:['setTimeout']});
  const p=letterbox(t);
  await p.ask();
  for(let i=0;i<200&&p.rows()[0].state!=='submitted';i++)await new Promise(done=>real(done,10));
  const {inbox}=await p.tool(p.to,'mio_peers',{});
  assert.match(inbox.id,/^inbox:/);
  t.mock.timers.tick(10*60_000);
  await tick(()=>p.rows()[0].state==='failed');
  const [row]=p.rows();
  assert.match(row.reason,/未领取/);
  assert.equal(row.submittedAt,undefined);
  const {used,deliveryIssues:[issue]}=p.rounds.list()[0];
  assert.deepEqual([used,issue.kind,issue.retryableTask],[0,'task',true]);
  await assert.rejects(p.tool(p.to,'mio_find',{id:inbox.id}),/来信已过期/);
  p.rounds.change({op:'retryTask',id:p.group.id,no:row.no},true);
  assert.equal(p.rows()[1].repeatOf,row.id);
});

test('领过的来信没有答复时，仍不自动重发',async t=>{
  const real=setTimeout;
  t.mock.timers.enable({apis:['setTimeout']});
  const p=letterbox(t);
  await p.ask();
  for(let i=0;i<200&&p.rows()[0].state!=='submitted';i++)await new Promise(done=>real(done,10));
  const {inbox}=await p.tool(p.to,'mio_peers',{});
  assert.equal((await p.tool(p.to,'mio_find',{id:inbox.id})).id,inbox.id);
  // A claimed letter is a lease. It expires only after an hour without
  // any activity from the member.
  t.mock.timers.tick(60*60_000);
  await tick(()=>p.rows()[0].state==='failed');
  assert(p.rows()[0].submittedAt);
  assert(!p.rows()[0].retryableTask);
  assert.equal(p.rounds.list()[0].used,1);
});

test('重启时还没人领的来信可以补送，已交给终端的不行',()=>{
  const store=w.load('apps/relay/team-store.cjs')(w.root,text=>text,row=>row);
  const row=more=>({no:1,to:'agy:mac:a',state:'submitted',submittedAt:1,...more});
  const letter=row({mail:'inbox'}),queued=row({mail:'native'}),opened=row({mail:'inbox',state:'working',acceptedAt:2});
  assert.equal(store.recover({id:'g',conversations:[],rows:[letter,queued,opened]}),true);
  assert.deepEqual([letter,queued,opened].map(r=>[r.recovery,r.submittedAt]),[['unsent',undefined],['verify',1],['verify',1]]);
});
