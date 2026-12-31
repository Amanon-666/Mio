'use strict';
// Saved chats, project members and what survives a restart.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {test}=require('node:test');
const w=require('./workspace.cjs').start();
const make=(title,extra)=>w.action({op:'new',provider:'agy',cwd:w.cwd,title,...extra});
const pin=(id,name,extra)=>w.action({op:'member',id,pinned:true,name,...extra});
const png=()=>{
  const bytes=Buffer.alloc(33);
  Buffer.from('89504e470d0a1a0a','hex').copy(bytes);
  bytes.write('IHDR',12);bytes.writeUInt32BE(160,16);bytes.writeUInt32BE(160,20);
  return bytes.toString('base64');
};

test('发送一条消息，记录问答，重复提交不会再发',async()=>{
  const {id}=await make('新对话');
  await w.action({op:'send',id,request:'one',text:'检查报告'});
  const row=await w.idle(id);
  assert.deepEqual([row.state,row.title,row.count,row.unread],['idle','检查报告',2,true]);
  const {messages}=await w.action({op:'details',id});
  assert.deepEqual(messages.map(m=>[m.role,m.text]),[['user','检查报告'],['assistant','审查完成']]);
  await w.action({op:'send',id,request:'one',text:'检查报告'});
  assert.equal(w.sent('session/prompt').length,1);
  await w.action({op:'read',id});
  assert.equal(w.info(id).unread,false);
});

test('在别处看过一条答复，只清掉那一条的未读',async()=>{
  const a=await make('提问'),b=await make('答复');
  await w.action({op:'direct',id:a.id,to:[b.id],contacts:[''],text:'核对接口'});
  await w.idle(b.id);
  const answered=()=>w.rounds.list().filter(j=>j.ids.includes(b.id)).flatMap(j=>w.rounds.change({op:'detail',id:j.id},true).rows).find(r=>r.to===b.id&&r.direct&&r.state==='done');
  await w.until(answered);
  const row=answered(),first=w.info(b.id).userResult.at;
  const {no,group}=w.info(b.id).userResult;
  assert.equal(no,row.no);
  assert.equal(w.rounds.list().find(j=>j.id===group)?.ids.includes(a.id),true);
  await new Promise(next=>setTimeout(next,5));
  await w.action({op:'send',id:b.id,request:'own',text:'另一件事'});
  await w.idle(b.id);
  const second=w.info(b.id).userResult.at;
  assert.ok(second>row.at);
  await w.action({op:'read',id:b.id,at:first});
  assert.equal(w.info(b.id).unread,true);
  await w.action({op:'read',id:b.id,at:second});
  assert.equal(w.info(b.id).unread,false);
});

test('回执丢了再按一次发送，成员只收到一遍',async()=>{
  const a=await make('甲方'),b=await make('乙方'),before=w.sent('session/prompt').length;
  const send=(request,text='查一下日志')=>w.action({op:'direct',id:a.id,to:[b.id],contacts:[''],text,request});
  const first=await send('direct-1'),again=await send('direct-1');
  assert.equal(again.id,first.id);
  assert.ok(first.sent);
  await w.until(()=>w.sent('session/prompt').length>before);
  await w.idle(b.id);
  await send('direct-1');
  const asked=()=>w.rounds.change({op:'detail',id:first.id},true).rows.filter(r=>r.to===b.id&&r.direct).length;
  assert.equal(asked(),1);
  assert.equal(w.sent('session/prompt').length,before+1);
  // The same words sent on purpose are a new question.
  await send('direct-2');
  assert.equal((await send('direct-1')).sent,first.sent,'重试认得自己那一批');
  assert.equal(asked(),2);
  await w.until(()=>w.sent('session/prompt').length===before+2);
  await w.idle(b.id);
});

test('没看过的协作失败，不会随旧答复一起标成已读',async()=>{
  const a=await make('发起'),b=await make('执行');
  await w.action({op:'direct',id:a.id,to:[b.id],contacts:[''],text:'第一件'});
  await w.until(()=>w.info(b.id).userResult);
  const {at}=w.info(b.id).userResult;
  await pin(b.id,'执行人');
  w.setAgy({stopReason:'max_tokens'});
  try{
    const {peers:[peer]}=await w.tool(a.id,'mio_peers',{});
    await w.tool(a.id,'mio_ask',{requests:[{to:peer.name,task:'第二件'}]});
    await w.until(()=>w.info(b.id).state==='failed');
  }finally{w.setAgy({})}
  await w.action({op:'read',id:b.id,at});
  assert.equal(w.info(b.id).unread,true);
  await w.action({op:'read',id:b.id});
  assert.equal(w.info(b.id).unread,false);
  await w.action({op:'member',id:b.id,pinned:false});
});

test('成员在同一项目内名称和头像唯一，重启后保留',async()=>{
  const a=await make('甲'),b=await make('乙');
  const image=png();
  const saved=await pin(a.id,'审稿人',{position:'校对',description:'看术语',image});
  assert.deepEqual([saved.alias,saved.position,saved.pinned],['审稿人','校对',true]);
  assert.equal(w.dialogs.portrait(saved.avatar).toString('base64'),image);
  await assert.rejects(pin(b.id,'审稿人'),/同名成员/);
  await assert.rejects(pin(b.id,'另一人',{image}),/使用这个头像/);
  await assert.rejects(pin(b.id,''),/成员名/);
  await assert.rejects(pin(b.id,'定位太长',{position:'一二三四五六七八九十一二三'}),/12 个字/);
  await pin(b.id,'复核人',{invitedBy:a.id});
  assert.equal(w.info(b.id).invitedBy,a.id);
  // Being a member grants contact in both directions, for this project only.
  assert.deepEqual(w.dialogs.candidates(a.id),[a.id,b.id]);
  w.open();
  assert.deepEqual([w.info(a.id).alias,w.info(a.id).avatar,w.info(b.id).invitedBy],['审稿人',saved.avatar,a.id]);
  await w.action({op:'member',id:b.id,pinned:false});
  assert.deepEqual(w.dialogs.candidates(a.id),[a.id]);
});

test('主目录不能作为项目，未知头像会报错',async()=>{
  const {id}=await make('主目录',{cwd:w.home});
  await assert.rejects(pin(id,'某人'),/主目录和磁盘根目录/);
  assert.throws(()=>w.dialogs.portrait('local-missing'),/未找到该头像/);
});

test('成员须先移出项目才能归档，归档后可恢复',async()=>{
  const {id}=await make('归档');
  await pin(id,'归档人');
  await assert.rejects(w.action({op:'archive',id}),/移出项目成员/);
  await w.action({op:'member',id,pinned:false});
  await w.action({op:'archive',id});
  await assert.rejects(w.action({op:'rename',id,title:'新名'}),/不可用/);
  await w.action({op:'unarchive',id});
  assert.equal((await w.action({op:'rename',id,title:'新名'})).title,'新名');
});

test('离线成员保留名片，移除后不再出现',async()=>{
  const {id}=await make('离线');
  const {contact}=await pin(id,'离线人');
  const db=new DatabaseSync(path.join(w.root,'conversations.sqlite'));
  db.prepare('DELETE FROM conversations WHERE id=?').run(id);
  db.close();
  w.open();
  assert.equal(w.dialogs.inactive().find(m=>m.contact===contact).name,'离线人');
  await w.action({op:'forget',contact});
  assert(!w.dialogs.inactive().some(m=>m.contact===contact));
});

test('重启前正在处理的回复标为中断，不会重发',async()=>{
  const {id}=await make('中断');
  await w.action({op:'send',id,request:'busy',text:'长任务'});
  await w.idle(id);
  const db=new DatabaseSync(path.join(w.root,'conversations.sqlite'));
  db.prepare("UPDATE conversations SET data=json_set(data,'$.state','working') WHERE id=?").run(id);
  db.prepare("UPDATE messages SET body=json_set(body,'$.state','running') WHERE dialog=? AND request IS NULL").run(id);
  db.close();
  const prompts=w.sent('session/prompt').length;
  w.open();
  const row=w.info(id);
  assert.equal(row.state,'interrupted');
  assert.match(row.reason,/没有重发/);
  const {messages}=await w.action({op:'details',id});
  assert.equal(messages.at(-1).state,'interrupted');
  assert.equal(w.sent('session/prompt').length,prompts);
});

test('只能附上本项目已上传的文件',async()=>{
  const {id}=await make('附件');
  const outside=path.join(w.root,'secret.txt');
  fs.writeFileSync(outside,'x');
  await assert.rejects(w.action({op:'send',id,request:'file',text:'看附件',files:[{path:outside}]}),/上传到这个项目的文件/);
  assert.equal(w.info(id).state,'idle');
});

test('旧数据库按对话和序号定位历史，不扫描整段对话',async()=>{
  const {id}=await make('旧对话');
  const file=path.join(w.root,'conversations.sqlite'),db=new DatabaseSync(file);
  try{
    db.exec('DROP INDEX IF EXISTS messages_dialog_seq');
    const insert=db.prepare('INSERT INTO messages(dialog,at,body) VALUES (?,?,?)');
    db.exec('BEGIN');
    for(let i=0;i<1000;i++){
      insert.run('other',i,'{}');
      if(i%20===0)insert.run(id,i,JSON.stringify({role:'user',text:String(i)}));
    }
    db.exec('COMMIT');
  }finally{db.close()}
  w.open();
  const page=await w.action({op:'details',id});
  const older=await w.action({op:'details',id,before:page.messages[0].seq});
  assert.deepEqual([older.messages.length,page.messages.length],[10,40]);
  assert.equal(older.messages.at(-1).text,'180');
  assert.equal(page.messages[0].text,'200');
  const upgraded=new DatabaseSync(file);
  try{
    const plan=upgraded.prepare('EXPLAIN QUERY PLAN SELECT seq,at,body FROM messages WHERE dialog=? AND seq<? ORDER BY seq DESC LIMIT 41')
      .all(id,page.messages[0].seq);
    assert.match(plan[0].detail,/SEARCH messages USING INDEX .+ \(dialog=\? AND seq<\?\)/);
  }finally{upgraded.close()}
});

test('本轮未正常结束时说明原因',async()=>{
  const {id}=await make('截断');
  w.setAgy({stopReason:'max_tokens'});
  await w.action({op:'send',id,request:'cut',text:'长报告'});
  const row=await w.idle(id);
  w.setAgy({});
  assert.deepEqual([row.state,row.reason],['failed','Antigravity 答到长度上限，后面没写完，可以让它继续']);
});

test('排队的补充在本轮结束后发出一次，取回的不会发出',async()=>{
  const {id}=await make('排队');
  w.setAgy({delay:300});
  const start=w.sent('session/prompt').length;
  await w.action({op:'send',id,request:'first',text:'第一条'});
  await w.until(()=>w.sent('session/prompt').length===start+1);
  const seq=w.info(id).turnSeq,next=(request,text)=>w.action({op:'send',id,request,text,delivery:'next',seq});
  await next('second','第二条');
  await next('third','第三条');
  const taken=await w.action({op:'cancel-followup',id,followup:'third',by:'a'});
  assert.equal(taken.text,'第三条');
  // The words stay on record until the input box has them.
  assert.equal((await w.action({op:'cancel-followup',id,followup:'third',by:'a'})).text,'第三条');
  assert.equal(w.info(id).followups.find(f=>f.id==='third').state,'held');
  // Only one window gets them.
  await assert.rejects(w.action({op:'cancel-followup',id,followup:'third',by:'b'}),/另一个窗口/);
  // It may be taken over once the first has gone quiet, and then only the
  // window that took it over may have it dropped.
  const {now}=Date;
  Date.now=()=>now()+61000;
  try{await w.action({op:'cancel-followup',id,followup:'third',by:'b'})}finally{Date.now=now}
  await assert.rejects(w.action({op:'cancel-followup',id,followup:'third',by:'a',dismiss:true}),/只在一边发/);
  await w.action({op:'cancel-followup',id,followup:'third',by:'b',dismiss:true});
  await assert.rejects(next('third','第三条'),/不会重复发送/);
  await w.until(()=>w.info(id).count===4);
  w.setAgy({});
  const {messages,item}=await w.action({op:'details',id});
  assert.deepEqual(messages.filter(m=>m.role==='user').map(m=>m.text),['第一条','第二条']);
  assert.deepEqual(item.followups,[]);
  assert.equal(w.sent('session/prompt').length,start+2);
});

test('按下排队时这一轮刚好答完，就直接发；没答完就停了的，留着草稿',async()=>{
  const {id}=await make('赶上结束');
  await w.action({op:'send',id,request:'a',text:'第一条'});
  await w.idle(id);
  const {messages}=await w.action({op:'details',id}),seq=messages.at(-1).seq;
  await w.action({op:'send',id,request:'b',text:'第二条',delivery:'next',seq});
  await w.idle(id);
  assert.deepEqual((await w.action({op:'details',id})).messages.filter(m=>m.role==='user').map(m=>m.text),['第一条','第二条']);
  await assert.rejects(w.action({op:'send',id,request:'c',text:'第三条',delivery:'next',seq}),/这一轮已经结束/);
  await assert.rejects(w.action({op:'send',id,request:'d',text:'插话',delivery:'now',seq}),/这一轮已经结束/);
  w.setAgy({stopReason:'max_tokens'});
  await w.action({op:'send',id,request:'e',text:'长报告'});
  await w.idle(id);
  w.setAgy({});
  const failed=(await w.action({op:'details',id})).messages.at(-1).seq;
  await assert.rejects(w.action({op:'send',id,request:'f',text:'接着',delivery:'next',seq:failed}),/这一轮已经结束/);
});

test('本轮追加只提交一次，迟到的回执随原回复保存',async()=>{
  const {id}=await make('追加');
  const before=w.sent('session/prompt').length;
  w.setAgy({delay:300});
  try{
    await w.action({op:'send',id,request:'first',text:'第一条'});
    const current=await w.until(()=>w.info(id).steer==='now'&&w.info(id));
    const add=()=>w.action({op:'send',id,request:'follow',delivery:'now',seq:current.turnSeq,text:'追加要求'});
    assert.equal((await add()).followup.id,'follow');
    assert.equal((await add()).followup.id,'follow');
    await w.idle(id);
    w.open();
    const {messages}=await w.action({op:'details',id});
    assert.deepEqual(messages.at(-1).followups.map(({id,state,text})=>[id,state,text]),[['follow','accepted','追加要求']]);
    assert.equal(w.sent('session/prompt').length,before+2);
  }finally{w.setAgy({})}
});

test('文件改动可以撤回和恢复，后来改过就不覆盖',async()=>{
  const {id}=await make('改动'),file=path.join(w.cwd,'report.md');
  fs.writeFileSync(file,'旧标题\n');
  w.setAgy({edit:{path:'report.md',text:'新标题\n'}});
  await w.action({op:'send',id,request:'edit',text:'改标题'});
  await w.idle(id);
  w.setAgy({});
  const {messages}=await w.action({op:'details',id}),{seq,changes:[change]}=messages.at(-1);
  assert.deepEqual([change.path,change.status,change.added,change.removed],['report.md','M',1,1]);
  const target={id,seq,idx:change.idx};
  assert.equal((await w.action({op:'turn-change',...target})).diskState,'same');
  await w.action({op:'undo-change',...target});
  assert.equal(fs.readFileSync(file,'utf8'),'旧标题\n');
  await assert.rejects(w.action({op:'undo-change',...target}),/状态已变化/);
  await w.action({op:'redo-change',...target});
  fs.writeFileSync(file,'手动修改\n');
  await assert.rejects(w.action({op:'undo-change',...target}),/后来又改过/);
  assert.equal(fs.readFileSync(file,'utf8'),'手动修改\n');
});

test('导入 Claude 原对话后，可从已验证的回复分支',async()=>{
  const thread='01234567-89ab-4def-8012-3456789abcde',reply='11111111-1111-4111-8111-111111111111';
  const dir=path.join(w.home,'.claude/projects/course');
  fs.mkdirSync(dir,{recursive:true});
  const row={sessionId:thread,cwd:w.cwd};
  fs.writeFileSync(path.join(dir,thread+'.jsonl'),[
    {...row,type:'user',uuid:'22222222-2222-4222-8222-222222222222',message:{role:'user',content:'列提纲'}},
    {...row,type:'assistant',uuid:reply,message:{role:'assistant',stop_reason:'end_turn',content:[{type:'text',text:'提纲如下'}]}}
  ].map(JSON.stringify).join('\n')+'\n');
  const source=await w.action({op:'resume',provider:'claude',thread});
  const texts=async id=>(await w.action({op:'details',id})).messages.map(m=>m.text);
  assert.deepEqual(await texts(source.id),['列提纲','提纲如下']);
  assert.equal((await w.action({op:'resume',provider:'claude',thread})).id,source.id);
  const branch=await w.action({op:'fork',id:source.id});
  assert.deepEqual([branch.title,branch.forkPending],['分支 · 列提纲',true]);
  assert.deepEqual(await texts(branch.id),['列提纲','提纲如下']);
  const {messages}=await w.action({op:'details',id:branch.id});
  assert.equal(messages.at(-1).forkPoint,true);
  await assert.rejects(pin(branch.id,'分支成员'),/先在分支里发送第一条消息/);
});

test('停止 Claude 后，忽略退出信号的子进程也会退出并结算本轮',async()=>{
  const bin=path.join(w.home,'.local/bin/claude'),pidFile=path.join(w.root,'stuck-claude.pid');
  const original=fs.readFileSync(bin);
  let pid;
  try{
    fs.writeFileSync(bin,`#!/usr/bin/env node
process.on('SIGTERM',()=>{});
require('readline').createInterface({input:process.stdin}).once('line',()=>{
  require('fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid));
});
setInterval(()=>{},100);
`);
    const {id}=await w.action({op:'new',provider:'claude',cwd:w.cwd,title:'停止'});
    await w.action({op:'send',id,request:'stuck',text:'检查报告'});
    pid=await w.until(()=>fs.existsSync(pidFile)&&Number(fs.readFileSync(pidFile,'utf8')));
    await w.action({op:'stop',id,seq:w.info(id).turnSeq});
    const deadline=Date.now()+3500;
    while(w.info(id).state==='working'&&Date.now()<deadline)
      await new Promise(resolve=>setTimeout(resolve,25));
    const {item,messages}=await w.action({op:'details',id});
    assert.deepEqual([item.state,item.turnSeq,messages.at(-1).state],['stopped',undefined,'stopped']);
    assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});
    pid=undefined;
  }finally{
    if(pid)process.kill(pid,'SIGKILL');
    fs.writeFileSync(bin,original);
  }
});

test('停止 Antigravity 后，忽略退出信号的子进程不会留在后台',async()=>{
  const bin=path.join(w.home,'.local/bin/agy'),pidFile=path.join(w.root,'stuck-agy.pid');
  const original=fs.readFileSync(bin,'utf8');
  let pid;
  try{
    fs.writeFileSync(bin,original.replace('\n',`\nprocess.on('SIGTERM',()=>{});
require('fs').writeFileSync(${JSON.stringify(pidFile)},String(process.pid));
setInterval(()=>{},100);
`));
    w.setAgy({hang:'session/prompt'});
    const {id}=await make('停止 Antigravity');
    const before=w.sent('session/prompt').length;
    await w.action({op:'send',id,request:'stuck-agy',text:'检查报告'});
    await w.until(()=>w.sent('session/prompt').length>before);
    pid=Number(fs.readFileSync(pidFile,'utf8'));
    await w.action({op:'stop',id,seq:w.info(id).turnSeq});
    assert.equal((await w.idle(id)).state,'stopped');
    const gone=()=>{
      try{process.kill(pid,0);return false}
      catch(error){if(error.code==='ESRCH')return true;throw error}
    };
    const deadline=Date.now()+3500;
    while(!gone()&&Date.now()<deadline)await new Promise(resolve=>setTimeout(resolve,25));
    assert(gone(),'Antigravity 子进程仍在运行');
    pid=undefined;
  }finally{
    if(pid)process.kill(pid,'SIGKILL');
    w.setAgy({});
    fs.writeFileSync(bin,original);
  }
});
