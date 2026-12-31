'use strict';
// Topics, direct messages, groups and returned results, through the same
// entry points the browser and the MCP tools use.
const assert=require('node:assert/strict');
const {test,beforeEach}=require('node:test');
const w=require('./workspace.cjs').start();
let count=0;
beforeEach(()=>w.setAgy({}));
const chat=title=>w.action({op:'new',provider:'agy',cwd:w.cwd,title:title+ ++count,model:'gemini-helium'});
const pin=id=>w.action({op:'member',id,pinned:true,name:'成员 '+ ++count});
const change=data=>w.rounds.change(data,true);
async function team(...titles){
  const {id}=await chat('主理 ');
  const {peers}=await w.tool(id,'mio_create',{titles,provider:'agy'});
  const job=()=>w.rounds.list().find(j=>j.ids.includes(id));
  return {id,peers,job,members:job().ids.filter(k=>k!==id),rows:()=>change({op:'detail',id:job().id}).rows};
}

test('话题只对指定成员可见，私下任务不会被第三人查到',async()=>{
  const {id,peers:[a,b,c],members:[ka,kb,kc]}=await team('甲','乙','丙');
  const {channel}=await w.tool(id,'mio_share',{title:'约定',text:'统一用公制单位',to:[a.name,b.name]});
  assert.equal((await w.tool(kb,'mio_find',{channel})).items[0].title,'约定');
  await assert.rejects(w.tool(kc,'mio_find',{channel}),/没有这个话题/);
  const {replies:[reply]}=await w.tool(id,'mio_ask',{requests:[{to:a.name,task:'只给甲看的任务'}]});
  assert.equal((await w.tool(ka,'mio_find',{id:reply.id})).task,'只给甲看的任务');
  await assert.rejects(w.tool(kb,'mio_find',{id:reply.id}),/没有这条记录/);
  // A shared brief opens one topic for exactly its recipients.
  const {channel:shared}=await w.tool(id,'mio_ask',{shared:'共同背景',requests:[{to:b.name,task:'核对'},{to:c.name,task:'复核'}]});
  assert.equal((await w.tool(kb,'mio_find',{channel:shared})).items.length,3);
  await assert.rejects(w.tool(ka,'mio_find',{channel:shared}),/没有这个话题/);
});

test('后台任务完成后只唤醒发起者一次，并带回答复',async()=>{
  const {id,peers,rows}=await team('甲','乙');
  const {pending,ticket}=await w.tool(id,'mio_ask',{background:true,requests:peers.map(p=>({to:p.name,task:'审查'}))});
  assert(pending);
  await w.until(()=>rows().some(r=>r.wakeFor&&r.state==='done'));
  const wakes=rows().filter(r=>r.wakeFor);
  assert.deepEqual(wakes.map(r=>[r.to,r.wakeFor.length]),[[id,2]]);
  const {text}=w.sent('session/prompt').at(-1).params.prompt[0];
  assert.match(text,/Mio 已自动唤醒/);
  assert.equal(text.match(/审查完成/g).length,2);
  // Collected once: a later wait has nothing left to deliver.
  const later=await w.tool(id,'mio_wait',{ticket});
  assert(later.replies.every(r=>!r.answer&&r.read));
});

test('用户直接发给成员的消息不占用协作次数',async()=>{
  const from=await chat('我 '),to=await chat('对方 ');
  await pin(to.id);
  const contact=w.info(to.id).contact;
  await w.action({op:'direct',id:from.id,to:[to.id],contacts:[contact],text:'请看一下'});
  const job=()=>w.rounds.list().find(j=>j.ids.includes(from.id));
  await w.until(()=>job().last.state==='done');
  assert.equal(job().used,0);
  const {groups:[group]}=change({op:'trail',key:from.id});
  assert.deepEqual(group.rows.map(r=>[r.task,r.text]),[['请看一下','审查完成']]);
});

test('手动组可以群发、暂停、编排和断开',async()=>{
  const ids=[(await chat('甲 ')).id,(await chat('乙 ')).id];
  const {id}=change({op:'connect',ids,limit:3});
  const job=()=>w.rounds.list().find(j=>j.id===id);
  const rows=()=>change({op:'detail',id}).rows;
  change({op:'broadcast',id,ids,brief:'各自回答'});
  await w.until(()=>rows().every(r=>r.state==='done'));
  assert.equal(rows().length,2);
  change({op:'pause',id});
  assert.equal(job().phase,'paused');
  await assert.rejects(w.tool(ids[0],'mio_ask',{requests:[{to:job().labels[ids[1]],task:'审查'}]}),/已暂停发送/);
  change({op:'resume',id});
  change({op:'runFlow',id,brief:'完成报告',edges:[{from:ids[0],to:ids[1]}],returnTo:ids[0]});
  await w.until(()=>job().flow.phase==='done');
  assert.equal(job().used,3);
  assert.throws(()=>change({op:'runFlow',id,brief:'再来',edges:[{from:ids[0],to:ids[1]}]}),/剩余 0 次/);
  change({op:'extend',id});
  assert.equal(job().used,0);
  change({op:'stop',id});
  assert.equal(job().phase,'stopped');
});

test('用户可以直接 @ 未设为项目成员的群组对话并收到答复',async()=>{
  const fs=require('node:fs'),path=require('node:path');
  const otherCwd=path.join(path.dirname(w.cwd),'other-project');
  fs.mkdirSync(otherCwd,{recursive:true});
  const from=await chat('发起人 ');
  const peer=await w.action({op:'new',provider:'agy',cwd:otherCwd,title:'跨项目群友',model:'gemini-helium'});
  await w.action({op:'direct',id:from.id,to:[peer.id],contacts:[''],text:'帮忙核对下接口'});
  const job=()=>w.rounds.list().find(j=>j.ids.includes(from.id)&&j.ids.includes(peer.id));
  await w.until(()=>job()?.last?.state==='done');
  assert.equal(job().used,0);
  const {groups:[group]}=change({op:'trail',key:from.id});
  assert.deepEqual(group.rows.map(r=>[r.task,r.text]),[['帮忙核对下接口','审查完成']]);
  // 一旦对方已成为项目成员，传空 contact 会被拒绝，防身份漂移。
  await w.action({op:'member',id:peer.id,pinned:true,name:'接口专家',avatar:'azure'});
  await assert.rejects(
    w.action({op:'direct',id:from.id,to:[peer.id],contacts:[''],text:'再次确认'}),
    /收件人已变化/
  );
});
