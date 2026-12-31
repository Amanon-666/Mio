'use strict';
// 外部 CLI 持有会话时的状态：开着、等你、在回复，以及退出后恢复。
const assert=require('node:assert/strict');
const {spawn,spawnSync}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs');
const path=require('node:path');
const {test,after}=require('node:test');
const {start}=require('./workspace.cjs');

const {home,cwd,load}=start({wire:false});
const providers=load('shared/providers.cjs');
const config=path.join(home,'.claude'),sessions=path.join(config,'sessions');
fs.mkdirSync(sessions,{recursive:true});
const children=[];
after(()=>children.forEach(child=>child.kill('SIGKILL')));
const cli=()=>{const child=spawn('/bin/sleep',['60'],{stdio:'ignore'});children.push(child);return child};
const ended=child=>new Promise(resolve=>{child.once('exit',resolve);child.kill('SIGKILL')});
function transcript(){
  const id=randomUUID(),dir=path.join(config,'projects/demo');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,id+'.jsonl'),[
    {type:'user',sessionId:id,cwd,uuid:'a',message:{role:'user',content:'画一只鹈鹕'}},
    {type:'assistant',sessionId:id,cwd,uuid:'b',message:{role:'assistant',content:[{type:'text',text:'画好了。'}]}}
  ].map(row=>JSON.stringify(row)).join('\n')+'\n');
  return id;
}
const register=(pid,row)=>fs.writeFileSync(path.join(sessions,pid+'.json'),JSON.stringify({pid,startedAt:Date.now(),...row}));
const row=id=>providers.lookup('claude',id).item;

test('原终端开着但空闲时只算占用，不算正在处理',async()=>{
  const id=transcript(),child=cli();
  assert.equal(row(id).activity,undefined);
  assert.equal(row(id).canResume,true);
  for(const [status,activity,words] of [['busy','working',/正在回复/],['waiting','waiting',/等你确认/],['idle','open',/空闲/],
    // 后台命令还在跑，模型已经停下。旧版本没有状态，不能说它在处理。
    ['shell','open',/空闲/],[undefined,'open',/空闲/]]){
    register(child.pid,{sessionId:id,status});
    const item=row(id);
    assert.equal(item.activity,activity,String(status));
    assert.equal(item.active,true);
    assert.equal(item.canResume,false);
    assert.match(item.resumeReason,words);
    assert.deepEqual(providers.activity('claude'),[{provider:'claude',id,activity}]);
  }
  await ended(child);
  assert.equal(row(id).active,false);
  assert.equal(row(id).canResume,true);
  assert.deepEqual(providers.activity('claude'),[]);
});

test('残留登记的进程号被别人用了，不再锁住会话',async t=>{
  const id=transcript();
  // 进程 1 属于系统，以前会让整个历史列表读取失败。
  register(1,{sessionId:id,status:'busy'});
  assert.equal(row(id).active,false);
  fs.rmSync(path.join(sessions,'1.json'));
  const child=cli();
  if(spawnSync('/bin/ps',['-o','lstart=','-p',String(child.pid)]).status!==0)return t.skip('此环境不允许读取进程启动时间');
  register(child.pid,{sessionId:id,status:'busy',startedAt:Date.now()-3600000});
  const inventory=await providers.list('claude');
  assert.equal(inventory.find(item=>item.id===id).active,false);
  assert.equal(row(id).active,false);
});

test('AGY 中断后留下的处理中标记不会一直转圈',()=>{
  const folder=path.join(home,'.gemini/antigravity-cli');
  fs.mkdirSync(path.join(folder,'conversations'),{recursive:true});
  const db=new DatabaseSync(path.join(folder,'conversation_summaries.db'));
  db.exec('CREATE TABLE conversation_summaries (conversation_id TEXT,title TEXT,preview TEXT,last_modified_time TEXT,workspace_uris TEXT,'+
    'status TEXT,not_fully_idle INT,killed INT,nesting_depth INT,parent_conversation_id TEXT,app_data_dir TEXT)');
  const add=(age,status,busy,killed=0)=>{
    const id=randomUUID(),file=path.join(folder,'conversations',id+'.db'),at=new Date(Date.now()-age);
    fs.writeFileSync(file,'x');fs.utimesSync(file,at,at);
    db.prepare('INSERT INTO conversation_summaries VALUES (?,?,?,?,?,?,?,?,0,?,?)').run(id,'t','',at.toISOString(),
      JSON.stringify(['file://'+cwd]),status,busy,killed,'','antigravity-cli');
    return id;
  };
  const live=add(1000,'CASCADE_RUN_STATUS_RUNNING',1),left=add(3600000,'CASCADE_RUN_STATUS_RUNNING',1);
  const idle=add(1000,'CASCADE_RUN_STATUS_IDLE',0),killed=add(1000,'CASCADE_RUN_STATUS_RUNNING',1,1);
  db.close();
  const item=id=>providers.lookup('agy',id).item;
  assert.equal(item(live).activity,'working');
  assert.equal(item(left).activity,'open');
  assert.match(item(left).resumeReason,/很久没有更新/);
  assert.equal(item(idle).active,false);
  assert.equal(item(killed).active,false);
  assert.deepEqual(new Map(providers.activity('agy').map(r=>[r.id,r.activity])),new Map([[live,'working'],[left,'open']]));
});

test('冷扫描让出事件循环，同一登录的并发请求只扫描一次',async t=>{
  const profile=path.join(home,'scan-login'),folder=path.join(profile,'projects/demo');
  fs.mkdirSync(folder,{recursive:true});
  const total=24;
  for(let i=0;i<total;i++){
    const id=randomUUID();
    fs.writeFileSync(path.join(folder,id+'.jsonl'),JSON.stringify({type:'user',sessionId:id,cwd,message:{role:'user',content:'扫描样本'}})+'\n');
  }
  let read=0;
  const inspect=fs.lstatSync;
  t.mock.method(fs,'lstatSync',function(file,...args){
    if(typeof file==='string'&&file.startsWith(folder+path.sep)){
      read++;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,1);
    }
    return inspect.call(this,file,...args);
  });
  const first=providers.list('claude',profile),second=providers.list('claude',profile);
  const during=await new Promise(resolve=>setImmediate(()=>resolve(read)));
  const [a,b]=await Promise.all([first,second]);
  assert.ok(during<total,'事件循环应在整批文件读完前得到执行机会');
  assert.equal(read,total);
  assert.deepEqual(a,b);
  assert.equal(a.length,total);
});

test('Codex 目录还没有对话表，或刚装好没有库，都当作没有这段对话',()=>{
  const file=path.join(home,'.codex/state_5.sqlite'),id=randomUUID();
  assert.equal(providers.original(id),undefined);
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const db=new DatabaseSync(file);
  db.exec('CREATE TABLE other(x)');
  assert.equal(providers.original(id),undefined);
  db.exec('CREATE TABLE threads(id,model_provider,cwd,rollout_path,archived)');
  db.prepare('INSERT INTO threads VALUES(?,?,?,?,0)').run(id,'openai',cwd,'/x');
  db.close();
  assert.equal(providers.original(id).cwd,cwd);
});
