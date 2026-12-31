'use strict';
// Between turns a conversation keeps its CLI. These cover when that process
// may be used again, and when a fresh one has to read the thread instead.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const w=require('./workspace.cjs').start();
let n=0;
const make=(provider,extra)=>w.action({op:'new',provider,cwd:w.cwd,title:provider+' '+(++n),...extra});
const claude=JSON.parse(fs.readFileSync(path.join(w.home,'claude.json'),'utf8'));
const setClaude=value=>fs.writeFileSync(path.join(w.home,'claude.json'),JSON.stringify({...claude,...value}));
const rows=(name,method)=>{
  const file=path.join(w.home,name+'.log');
  return fs.existsSync(file)?fs.readFileSync(file,'utf8').trim().split('\n').map(JSON.parse).filter(r=>r.method===method):[];
};
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function say(id,text,extra){
  await w.action({op:'send',id,request:'r'+(++n),text,...extra});
  return w.idle(id);
}
const gone=pid=>w.until(()=>{try{process.kill(pid,0)}catch{return true}});
test.after(()=>w.dialogs.close());

test('AGY 第二条消息沿用同一个进程，不再重新连接',async()=>{
  const {id}=await make('agy');
  await say(id,'一');
  const before=rows('agy','initialize').length;
  assert.equal(w.info(id).state,'idle');
  await say(id,'二');
  assert.equal(rows('agy','initialize').length,before);
  assert.equal(rows('agy','session/resume').length,0);
  const [a,b]=rows('agy','session/prompt').slice(-2);
  assert.equal(a.pid,b.pid);
});

test('AGY 换模型不重启，取消选择则重新启动',async()=>{
  const {id}=await make('agy',{model:'gemini-helium',effort:'high'});
  await say(id,'一');
  await say(id,'二',{model:'gemini-4-neon',effort:'low'});
  let [a,b]=rows('agy','session/prompt').slice(-2);
  assert.equal(a.pid,b.pid);
  assert.equal(w.info(id).model,'gemini-4-neon');
  await say(id,'三',{model:'',effort:''});
  [a,b]=rows('agy','session/prompt').slice(-2);
  assert.notEqual(a.pid,b.pid);
  assert.equal(rows('agy','session/resume').at(-1).pid,b.pid);
});

test('在别处接着聊过，就重新读取原对话',async()=>{
  const {id}=await make('agy');
  await say(id,'一');
  await pause(3200);
  const {thread}=JSON.parse(JSON.stringify(w.info(id)));
  const {DatabaseSync}=require('node:sqlite');
  const db=new DatabaseSync(path.join(w.home,'.gemini/antigravity-cli/conversations',thread+'.db'));
  db.exec('INSERT INTO steps VALUES (99)');db.close();
  await say(id,'二');
  const [a,b]=rows('agy','session/prompt').slice(-2);
  assert.notEqual(a.pid,b.pid);
  assert.equal(rows('agy','session/resume').at(-1).pid,b.pid);
});

test('停止或失败的一轮不留进程',async()=>{
  const {id}=await make('agy');
  w.setAgy({stopReason:'refusal'});
  try{await say(id,'一')}finally{w.setAgy({})}
  const {pid}=rows('agy','session/prompt').at(-1);
  await gone(pid);
  w.setAgy({delay:5000});
  try{
    await w.action({op:'send',id,request:'stop',text:'二'});
    await w.until(()=>rows('agy','session/prompt').at(-1).pid!==pid);
    await w.action({op:'stop',id,seq:w.info(id).turnSeq});
    await w.idle(id);
  }finally{w.setAgy({})}
  await gone(rows('agy','session/prompt').at(-1).pid);
});

test('Claude 第二条消息沿用同一个进程，对话不会显示成在终端打开',async()=>{
  setClaude();
  const {id}=await make('claude');
  await say(id,'一');
  await say(id,'二');
  const started=rows('claude','start'),sent=rows('claude','user');
  assert.equal(started.length,1);
  assert.deepEqual(sent.map(r=>[r.pid,r.text]),[[started[0].pid,'一'],[started[0].pid,'二']]);
  assert.equal(w.info(id).reason||'','');
  // A terminal that opens the same thread afterwards still counts.
  const {thread}=w.info(id),registry=path.join(w.home,'.claude/sessions/'+process.pid+'.json');
  fs.writeFileSync(registry,JSON.stringify({pid:process.pid,sessionId:thread,startedAt:Date.now(),status:'idle'}));
  try{await assert.rejects(w.action({op:'send',id,request:'held',text:'三'}),/终端|打开/)}
  finally{fs.rmSync(registry)}
});

test('Claude 留了后台命令，或者自己又开始工作，进程就关掉',async()=>{
  setClaude({tool:{name:'Bash',input:{command:'sleep 9',run_in_background:true}}});
  const {id}=await make('claude');
  await say(id,'一');
  await gone(rows('claude','user').at(-1).pid);
  setClaude({later:60});
  await say(id,'二');
  await gone(rows('claude','user').at(-1).pid);
  setClaude();
  await say(id,'三');
  assert.equal(w.info(id).state,'idle');
});

test('开始打字时先备好 Claude，发送时直接用，备好前后都只有一个进程',async()=>{
  setClaude({boot:300});
  const before=rows('claude','start').length,draft={provider:'claude',cwd:w.cwd,model:'opus',effort:'high'};
  await w.action({op:'prepare',...draft});
  await w.action({op:'prepare',...draft});
  await w.until(()=>rows('claude','start').length===before+1);
  assert.equal(rows('claude','user').some(r=>r.pid===rows('claude','start').at(-1).pid),false);
  const {id}=await make('claude',{model:'opus',effort:'high'});
  await say(id,'一');
  const [start]=rows('claude','start').slice(-1);
  assert.equal(rows('claude','start').length,before+1);
  assert.equal(rows('claude','user').at(-1).pid,start.pid);
  // The window the CLI was started with is the one that has the rights.
  assert.match(start.window,/^mac:/);
  // Another model needs other arguments, so the readied one is not used.
  await w.action({op:'prepare',id});
  await say(id,'二',{model:'sonnet',effort:'low'});
  assert.notEqual(rows('claude','user').at(-1).pid,start.pid);
  await gone(start.pid);
});

test('归档时关掉留着的进程',async()=>{
  setClaude();
  const {id}=await make('claude');
  await say(id,'一');
  const {pid}=rows('claude','user').at(-1);
  await w.action({op:'archive',id});
  await gone(pid);
});

const transcript=thread=>path.join(w.home,'.claude/projects/p',thread+'.jsonl');
test('Claude 对话在别处接着聊过，哪怕就在刚答完的几秒里，也重新读取',async()=>{
  setClaude();
  const {id}=await make('claude');
  await say(id,'一');
  const {pid}=rows('claude','user').at(-1),{thread}=w.info(id);
  // Its own receipts are not a turn.
  fs.appendFileSync(transcript(thread),JSON.stringify({type:'custom-title',customTitle:'新名字',sessionId:thread})+'\n');
  await say(id,'二');
  assert.equal(rows('claude','user').at(-1).pid,pid);
  fs.appendFileSync(transcript(thread),JSON.stringify({type:'assistant',uuid:'elsewhere',cwd:w.cwd,sessionId:thread,message:{role:'assistant',content:'别处的回复'}})+'\n');
  await say(id,'三');
  assert.notEqual(rows('claude','user').at(-1).pid,pid);
});

test('换模型时，上一个 Claude 退出后才启动下一个',async()=>{
  setClaude({leave:250});
  const {id}=await make('claude');
  await say(id,'一');
  const {pid}=rows('claude','user').at(-1),log=path.join(w.home,'claude.log');
  await w.action({op:'prepare',id,model:'opus',effort:'high'});
  await say(id,'二',{model:'opus',effort:'high'});
  const all=fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse);
  const left=all.findIndex(r=>r.method==='exit'&&r.pid===pid),next=all.findLastIndex(r=>r.method==='start');
  assert.ok(left>0&&left<next);
  setClaude();
});

test('没备成的 Claude 不会让别的终端里的同一段对话被当成自己的',async()=>{
  setClaude();
  const {id}=await make('claude');
  await say(id,'一');
  const {pid}=rows('claude','user').at(-1),{thread}=w.info(id);
  setClaude({broken:true});
  await w.action({op:'commands',id,model:'opus',effort:'high'});
  await gone(pid);
  setClaude();
  const other=require('node:child_process').spawn('sleep',['30'],{detached:true}),registry=path.join(w.home,'.claude/sessions/'+other.pid+'.json');
  fs.writeFileSync(registry,JSON.stringify({pid:other.pid,sessionId:thread,startedAt:Date.now(),status:'idle'}));
  try{await assert.rejects(w.action({op:'send',id,request:'held2',text:'二'}),/终端|打开/)}
  finally{other.kill();fs.rmSync(registry)}
});

test('正常结束但没有正文，进程也会关掉',async()=>{
  setClaude({silent:true});
  const {id}=await make('claude');
  await say(id,'一');
  assert.equal(w.info(id).state,'failed');
  await gone(rows('claude','user').at(-1).pid);
  // Compacting says nothing either, and is what was asked for.
  setClaude({silent:'compact'});
  await say(id,'/compact');
  assert.equal(w.info(id).state,'idle');
  setClaude();
});

test('命令清单由 CLI 自己报出，不发消息',async()=>{
  setClaude({commands:[{name:'compact',description:'压缩'},{name:'ponytail:review',description:'x'}]});
  const {id}=await make('claude'),before=rows('claude','user').length;
  assert.deepEqual((await w.action({op:'commands',id})).commands.map(c=>c.name),['compact','ponytail:review']);
  assert.equal(rows('claude','user').length,before);
  // One started by a message reports them as well.
  const other=(await make('claude',{model:'opus',effort:'low'})).id;
  await say(other,'一');
  assert.equal((await w.action({op:'commands',id:other})).commands.length,2);
  setClaude();
});

test('备好以后关掉完全访问，下一轮不会沿用跳过审批的进程',async()=>{
  const file=path.join(w.root,'cli-access.json');
  const access=on=>fs.writeFileSync(file,JSON.stringify({fullAccess:on}));
  setClaude({boot:300});
  const {id}=await make('claude');
  await say(id,'一');
  const bypass=pid=>rows('claude','start').find(r=>r.pid===pid).argv.includes('--dangerously-skip-permissions');
  try{
    access(true);
    const before=rows('claude','start').length;
    await w.action({op:'prepare',id});
    await w.until(()=>rows('claude','start').length>before);
    const readied=rows('claude','start').at(-1).pid;
    assert.equal(bypass(readied),true);
    access(false);
    await say(id,'二');
    assert.equal(bypass(rows('claude','user').at(-1).pid),false);
    await gone(readied);
  }finally{access(false);setClaude()}
});

test('Claude 输出里夹了一行警告，这一轮照常完成，不算失败',async()=>{
  setClaude({noise:'Warning: plugin cache is stale',answer:'答好了'});
  const {id}=await make('claude');
  const done=await say(id,'问');
  setClaude();
  assert.equal(done.state,'idle');
  assert.equal(done.reason||'','');
});
