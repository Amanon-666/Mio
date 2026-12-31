'use strict';
// One unreadable folder or a briefly locked file must stay a local problem.
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const fs=require('node:fs');
const path=require('node:path');
const {test}=require('node:test');
const w=require('./workspace.cjs').start();
let count=0;
const boss=(cwd=w.cwd)=>w.action({op:'new',provider:'agy',cwd,title:'主理 '+ ++count,model:'gemini-helium'});

// Another program, such as a backup, reads the database for a moment.
async function reading(name,work){
  const child=spawn(process.execPath,['-e',`
    const {DatabaseSync}=require('node:sqlite'),db=new DatabaseSync(process.argv[1]);
    db.exec('BEGIN');db.prepare('SELECT * FROM sqlite_master').all();
    if(process.argv[2])db.prepare('SELECT count(*) FROM '+process.argv[2]).get();
    console.log('locked');setTimeout(()=>db.exec('COMMIT'),700);`,path.join(w.root,name),'ledger'],{stdio:['ignore','pipe','ignore']});
  const closed=once(child,'close');
  await once(child.stdout,'data');
  try{return await work()}finally{await closed}
}

test('其他程序短暂读取协作记录时，任务照常进行',async()=>{
  const {id}=await boss();
  const {peers:[peer]}=await w.tool(id,'mio_create',{titles:['成员'],provider:'agy'});
  await reading('mio-teams.sqlite',async()=>{
    const {replies:[reply]}=await w.tool(id,'mio_ask',{requests:[{to:peer.name,task:'审查'}]});
    assert.equal(reply.state,'done');
  });
});

test('一个项目目录无法访问，不影响其他项目找成员',async()=>{
  const parent=path.join(path.dirname(w.cwd),'locked'),cwd=path.join(parent,'project');
  fs.mkdirSync(cwd,{recursive:true});
  await boss(cwd);
  const {id}=await boss();
  fs.chmodSync(parent,0);
  try{
    assert(Array.isArray((await w.tool(id,'mio_peers',{})).peers));
    assert(w.dialogs.list().length>1);
  }finally{fs.chmodSync(parent,0o755)}
});

test('消息事务回滚后保留原对话状态，重试同一消息只发一次',async()=>{
  const {id}=await w.action({op:'new',provider:'agy',cwd:w.cwd,title:'新对话'});
  const {DatabaseSync}=require('node:sqlite'),db=new DatabaseSync(path.join(w.root,'conversations.sqlite'));
  const send=()=>w.action({op:'send',id,request:'first',text:'审查'});
  const before=w.sent('session/prompt').length;
  try{
    db.exec("CREATE TRIGGER reject_reply BEFORE INSERT ON messages WHEN NEW.request IS NULL BEGIN SELECT RAISE(ABORT,'disk'); END");
    await assert.rejects(send(),/disk/);
    const {item,messages}=await w.action({op:'details',id});
    assert.deepEqual([item.state,item.title,item.turnSeq,messages],['idle','新对话',undefined,[]]);
    assert.equal(w.sent('session/prompt').length,before);
  }finally{
    db.exec('DROP TRIGGER reject_reply');
    db.close();
  }
  await send();
  await w.idle(id);
  await send();
  assert.equal(w.sent('session/prompt').length,before+1);
});

test('回复保存失败时仍交回答复，对话可以继续使用',async()=>{
  const {id}=await boss();
  const {peers:[peer]}=await w.tool(id,'mio_create',{titles:['成员'],provider:'agy'});
  const member=w.rounds.list().find(j=>j.ids.includes(id)).ids.find(k=>k!==id);
  const {DatabaseSync}=require('node:sqlite'),db=new DatabaseSync(path.join(w.root,'conversations.sqlite'));
  db.exec("CREATE TRIGGER broken BEFORE UPDATE ON messages BEGIN SELECT RAISE(ABORT,'disk'); END");
  const log=console.error,errors=[];
  console.error=(...args)=>errors.push(args.join(' '));
  try{
    w.setAgy({delay:1700});
    const {replies:[reply]}=await w.tool(id,'mio_ask',{requests:[{to:peer.name,task:'审查'}]});
    assert.equal(reply.answer,'审查完成');
  }finally{console.error=log;db.exec('DROP TRIGGER broken');db.close();w.setAgy({})}
  assert(errors.some(line=>/Mio chat/.test(line)));
  assert.equal(w.info(member).state,'idle');
  assert.equal((await w.tool(id,'mio_ask',{requests:[{to:peer.name,task:'再审查'}]})).replies[0].state,'done');
});
