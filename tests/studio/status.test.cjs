'use strict';
// One state has one name on every page. These are the facts the relay reports
// and what a reader is told about them.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');
const studio=path.resolve(__dirname,'../../studio');
const w=require('./workspace.cjs').start({wire:false});
const {inspect}=w.load('apps/relay/live-rounds.cjs'),{publicRow}=w.load('apps/relay/team-history.cjs');

function element(){
  const el={dataset:{},children:[],append(...x){el.children.push(...x)},replaceChildren(...x){el.children=x}};
  return el;
}
function load(file,name){
  const sandbox={document:{createElement:element}};
  sandbox.window=sandbox;
  vm.runInNewContext(fs.readFileSync(path.join(studio,file),'utf8'),sandbox,{filename:file});
  return sandbox[name];
}
const S=load('status.js','MioStatus');
const text=(x,facts)=>S.read(x,facts).text;

test('同时有几种状态时，只说最要紧的一种',()=>{
  const now=1e9,busy={state:'working',updated:now};
  assert.equal(text(busy),'处理中');
  assert.equal(text({...busy,progressKind:'retry'}),'重试中');
  assert.equal(text({...busy,progressKind:'retry',disconnected:true}),'重连中');
  assert.equal(text({...busy,state:'failed',disconnected:true},{now}),'未完成');
  assert.equal(text({...busy,state:'failed',pending:{id:1}},{now}),'等你');
  assert.equal(text({state:'idle',unread:true,native:'pty'}),'新回复');
  assert.equal(text({state:'idle'}),'');
  const at=new Date(2030,4,6,19,15).getTime(),later={state:'failed',unread:true,updated:at-3600000,later:{at}};
  assert.equal(text(later,{now:at-3600000}),'19:15 继续');
  assert.equal(S.when(at,at-86400000),'明天 19:15 ');
});

test('终端开着不等于正在回复',()=>{
  assert.equal(text({state:'idle',activity:'open'}),'终端');
  const held=S.read({state:'working',native:'pty'});
  assert.deepEqual([held.text,held.live],['终端',false]);
  assert.equal(S.lock({state:'idle',native:'pty'}),'对话已在终端中打开');
  assert.equal(S.lock({state:'working'}),'等本轮结束后再操作');
  assert.equal(S.lock({state:'idle'}),'');
});

test('Codex 出错和别的助手一样显示未完成，启动失败说清怎么查',()=>{
  const now=1e9,codex={provider:'codex'};
  assert.equal(text(codex,{now,issue:'出错',updated:now}),'未完成');
  assert.equal(text(codex,{now,issue:'出错',updated:now-36e5}),'');
  assert.match(S.explain('codex app-server exited early: 1 / null'),/终端运行 codex/);
  assert.equal(S.explain('余额不足'),'余额不足');
});

test('读过的旧失败不再标红',()=>{
  const now=1e10,old={state:'failed',updated:now-60*60*1000};
  assert.equal(text(old,{now}),'');
  assert.equal(text({...old,unread:true},{now}),'未完成');
  assert.equal(text({...old,updated:now-1000},{now}),'未完成');
});

test('等你做什么说得一致',()=>{
  const ask=(x,facts)=>S.read(x,facts).prompt;
  assert.equal(ask({herdr:{state:'blocked',kind:'auth'}}),'等你登录');
  assert.equal(ask({herdr:{state:'blocked'}}),'等你处理');
  assert.equal(ask({pending:{questions:[]}}),'等你回答');
  assert.equal(ask({state:'approval'}),'等你允许');
  assert.equal(ask({},{runtime:{phase:'waiting-user-input'}}),'等你回答');
  assert.equal(ask({},{request:true,running:true}),'等你允许');
  assert.equal(ask({activity:'waiting'}),'等你处理');
});

test('不能在这里写时，给出原因和去处',()=>{
  const kind=x=>S.access(x)?.kind;
  assert.equal(kind({kind:'chat'}),undefined);
  assert.equal(kind({kind:'history',canResume:true}),undefined);
  assert.equal(kind({returning:true,native:'pty'}),'returning');
  assert.equal(kind({native:'pty'}),'native');
  assert.equal(kind({nativeOnly:true,canResume:true}),'resume');
  assert.equal(S.access({kind:'history',resumeReason:'原项目目录不可用'}).text,'原项目目录不可用');
});

test('输入框上方一次只显示一条，内容没变就不重画',()=>{
  let made=0;
  const slot=S.slot(element(),(label,icon,run)=>{made++;return {label,run}});
  const went=[],words=()=>slot.el.children[0]?.textContent;
  slot.set('model',{text:'没有这个模型',label:'改用 A',run:()=>went.push('old')});
  slot.set('model',{text:'没有这个模型',label:'改用 A',run:()=>went.push('new')});
  assert.equal(made,1);
  slot.el.children[1].run();
  assert.deepEqual(went,['new']);
  slot.set('offline',{text:'未连接'});
  assert.deepEqual([words(),slot.el.children.length],['未连接',1]);
  slot.set('offline',{text:''});
  assert.equal(words(),'没有这个模型');
  slot.set('model',null);
  assert.equal(slot.el.hidden,true);
});

test('消息送达的每一步只有一种说法，旧记录照样认得',()=>{
  const say=(r,o)=>S.delivery(r,o);
  assert.equal(say({state:'submitted',mail:'inbox'}),'等待领取');
  assert.equal(say({state:'queued'},{paused:true}),'已暂停');
  assert.equal(say({state:'submitted',wakeFor:[1]}),'正在送回');
  assert.equal(say({state:'done',returnedAt:1}),'已送回');
  assert.equal(say({state:'failed'},{outcome:()=>'未送出'}),'未送出');
  for(const [hold,reason,words] of [['login','请先在原终端完成登录。','等你登录'],['trust','请先在原终端处理目录信任提示。','等你允许'],
    ['menu','请先在原终端处理菜单或确认提示。','等你选择'],['draft','终端里有草稿，请先发送或清空。','有未发草稿'],
    ['locked','原会话正在另一个窗口使用。','原窗口占用'],['sync','正在同步终端画面','排队中']]){
    const state=hold==='sync'?'queued':'attention';
    assert.equal(say({state,hold,reason:'换了说法'}),words);
    assert.equal(say({state,reason}),words);
    assert(S.obstacle({state,hold}));
  }
  assert.equal(say({state:'working',hold:'login'}),'处理中');
});

test('后端报告的障碍带有代码，并随记录公开',()=>{
  const screen=tail=>({framed:false,entry:'',tail,settled:true,ruled:true});
  for(const [tail,hold] of [['Do you trust this folder','trust'],['Not signed in','login'],['Would you like to proceed?','menu']])
    assert.equal(inspect('claude',screen(tail)).hold,hold,tail);
  assert.equal(publicRow({no:1,hold:'login'}).hold,'login');
});

test('命令不显示退出码，旧记录里的也去掉',()=>{
  const {step}=load('work-view.js','MioWork');
  const row=detail=>({words:'运行 make',about:'make',output:'',detail});
  for(const detail of ['退出码 0','退出码 1','退出码 -1'])assert.equal(step(row(detail),'failed').detail,'');
  assert.equal(step(row('退出码 0 · 输出可能含有凭据，未保留'),'completed').peek,'输出可能含有凭据，未保留');
});

test('窗口标题先说要你处理的事，再说连接和进度',()=>{
  const at=x=>{const {tone,text}=S.terminal({reachable:true,...x});return [tone,text].join(':')};
  assert.equal(at({herdr:{state:'working'}}),'live:处理中');
  assert.equal(at({herdr:{state:'working'},info:{tone:'',text:'连接中'}}),':连接中');
  assert.equal(at({herdr:{state:'blocked',kind:'question'},info:{tone:'',text:'连接中'}}),'waiting:等你回答');
  assert.equal(at({stage:'login',herdr:{state:'blocked',kind:'permission'}}),'waiting:等你登录');
  // A terminal that cannot be reached cannot be answered either.
  assert.equal(at({reachable:false,stage:'login',info:{tone:'',text:'重连中'}}),':重连中');
  assert.equal(at({herdr:{state:'error'}}),'failed:未完成');
  assert.equal(at({}),':');
  const said=(x,facts)=>S.standing(S.read(x,facts)).text;
  assert.equal(said({},{runtime:{waitingOnApproval:true}}),'等你允许');
  assert.equal(said({unread:true}),'');
});
