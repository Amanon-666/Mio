'use strict';
// 按聊过的内容找对话：只收双方说的话，续读新增部分，原记录没了就不再出现。
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs');
const path=require('node:path');
const {test}=require('node:test');
const w=require('./workspace.cjs').start({wire:false});
const search=w.load('apps/relay/history-search.cjs');
const root=process.env.RELAY_STATE_ROOT,index=path.join(root,'history-search.sqlite');
const homes=['codex','claude'].map(provider=>({provider,home:path.join(w.home,'.'+provider)}))
  .concat({provider:'agy',home:path.join(w.home,'agy')});
const lines=rows=>rows.map(row=>JSON.stringify(row)+'\n').join('');
const wait=ms=>new Promise(done=>setTimeout(done,ms));
// 列表里打得开的对话。
const among=['agy:agy-1','agy:agy-2','agy:agy-long'];
async function find(...words){
  for(;;){
    const {hits,progress}=await search(root,words,homes,among);
    if(progress===null)return hits.map(({owner,...hit})=>({...hit,provider:owner.split(':')[0],thread:owner.split(':').slice(1).join(':')}));
    await wait(50);
  }
}
// 刚读过的历史一秒内不再重读。
const later=()=>wait(1100);

const stamp='2026-12-27T12:00:00.000Z';
const item=(role,text)=>({timestamp:stamp,type:'response_item',payload:{type:'message',role,content:[{type:'input_text',text}]}});
function codex(rows,source='cli'){
  const id=randomUUID(),dir=path.join(homes[0].home,'sessions/2026/12/27'),file=path.join(dir,'rollout-2026-12-27T12-00-00-'+id+'.jsonl');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(file,lines([{timestamp:stamp,type:'session_meta',payload:{id,timestamp:stamp,cwd:w.cwd,source}},...rows]));
  among.push('codex:'+id);
  return {id,file};
}
function claude(rows,home=homes[1],id=randomUUID()){
  const dir=path.join(home.home,'projects/demo'),file=path.join(dir,id+'.jsonl');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(file,lines(rows.map(([role,content])=>({type:role,sessionId:id,cwd:w.cwd,uuid:randomUUID(),timestamp:stamp,message:{role,content}}))));
  among.push(['claude',home.login,id].filter(Boolean).join(':'));
  return {id,file};
}

test('三家的对话都能按说过的话找到，工具输出和注入的说明不算',async()=>{
  const a=codex([item('developer','内部说明 鹈鹕'),item('user','<environment_context>鹈鹕</environment_context>'),
    item('user','画一只鹈鹕，骑自行车'),{timestamp:stamp,type:'response_item',payload:{type:'function_call_output',output:'只在输出里的苍鹭'}}]);
  codex([item('user','子任务里的鹈鹕')],{subagent:{thread_spawn:{parent_thread_id:randomUUID(),depth:1}}});
  const b=claude([['user','导出进度到 100% 就停'],['assistant',[{type:'text',text:'**原因**在 `Export_Queue`，鹈鹕也受影响。'}]],
    ['user',[{type:'tool_result',tool_use_id:'x',content:'只在输出里的苍鹭'}]]]);
  fs.mkdirSync(homes[2].home,{recursive:true});
  const agy=new DatabaseSync(path.join(homes[2].home,'conversation_summaries.db'));
  agy.exec('CREATE TABLE conversations_fts(conversation_id,user_body,agent_body,archived)');
  agy.prepare('INSERT INTO conversations_fts VALUES(?,?,?,0),(?,?,?,1)').run('agy-1','<USER_REQUEST>换掉鹈鹕</USER_REQUEST>','换好了，密钥是 sk-0123456789abcdefTAILPART',
    'agy-2','收起来的鹈鹕','好');
  // 一段长对话占很多行，不能把别的对话挤掉。
  for(let i=0;i<80;i++)agy.prepare('INSERT INTO conversations_fts VALUES(?,?,?,0)').run('agy-long','第 '+i+' 段 白鹳','好');
  agy.prepare("UPDATE conversations_fts SET agent_body='也看到了白鹳' WHERE conversation_id='agy-2'").run();
  agy.prepare("UPDATE conversations_fts SET agent_body=agent_body||'，白鹳也在' WHERE conversation_id='agy-1'").run();
  agy.close();

  assert.deepEqual((await find('鹈鹕')).map(hit=>[hit.provider,hit.thread,hit.role]).sort(),
    [['agy','agy-1','user'],['claude',b.id,'assistant'],['codex',a.id,'user']]);
  assert.deepEqual(await find('苍鹭'),[]);
  // 每个词都要有，% 和 _ 只是普通字符，英文不分大小写。
  assert.deepEqual((await find('自行车','鹈鹕')).map(hit=>hit.thread),[a.id]);
  assert.deepEqual(await find('自行车','导出'),[]);
  assert.deepEqual((await find('100%')).map(hit=>hit.thread),[b.id]);
  assert.deepEqual(await find('1%0'),[]);
  assert.deepEqual(await find('exportXqueue'),[]);
  const [hit]=await find('export_queue');
  assert.equal(hit.text,'原因在 Export_Queue，鹈鹕也受影响。');
  assert.deepEqual((await find('白鹳')).map(hit=>hit.thread),['agy-long','agy-1']);
  // 密钥先整段藏掉再截取，也不能反过来拿密钥的一截去搜。
  assert.deepEqual(await find('TAILPART'),[]);
  assert.equal((await find('密钥'))[0].text,'换好了，密钥是 [已隐藏]，白鹳也在');
  assert.equal(fs.statSync(index).mode&0o777,0o600);
});

test('新说的话接着读，写到一半的行等它写完，删掉的对话不再出现',async()=>{
  const kept=codex([item('user','第一句 白鹭')]),gone=claude([['user','临时的白鹭']]);
  await later();
  assert.equal((await find('白鹭')).length,2);
  const next=JSON.stringify(item('user','第二句 夜鹭'));
  fs.appendFileSync(kept.file,next.slice(0,40));
  fs.rmSync(gone.file);
  await later();
  assert.deepEqual(await find('夜鹭'),[]);
  assert.deepEqual((await find('白鹭')).map(hit=>hit.thread),[kept.id]);
  fs.appendFileSync(kept.file,next.slice(40)+'\n');
  await later();
  assert.deepEqual((await find('夜鹭')).map(hit=>hit.thread),[kept.id]);
  // 原记录整份换过，旧的话不能留着。
  const fresh=kept.file+'.new';
  fs.writeFileSync(fresh,lines([item('user','重写过的 朱鹮')]));
  fs.renameSync(fresh,kept.file);
  await later();
  assert.deepEqual(await find('白鹭'),[]);
  assert.equal((await find('朱鹮')).length,1);
});

test('两个登录各有一份同名对话时，只算说过那句话的那一份；列表里没有的不返回',async()=>{
  const other={provider:'claude',home:path.join(w.home,'second'),login:'work'};
  homes.push(other);
  const {id}=claude([['user','画一只琵鹭']]);
  claude([['user','画一只琵鹭'],['user','只在这边说过 朱鹂']],other,id);
  await later();
  assert.deepEqual((await find('琵鹭')).map(hit=>hit.thread).sort(),[id,'work:'+id].sort());
  assert.deepEqual((await find('朱鹂')).map(hit=>hit.thread),['work:'+id]);
  among.splice(among.indexOf('claude:work:'+id),1);
  assert.deepEqual(await find('朱鹂'),[]);
});

test('和对话里看到的一样：旧格式算，内部推理和别的会话留下的行不算',async()=>{
  const event=(type,message)=>({timestamp:stamp,type:'event_msg',payload:{type,message}});
  const a=codex([event('user_message','<div> 里的戴胜'),event('agent_message','戴胜改好了'),
    {timestamp:stamp,type:'response_item',payload:{type:'message',role:'assistant',channel:'analysis',content:[{type:'output_text',text:'心里想的翠鸟'}]}}]);
  const b=claude([['user','分支里的戴胜，日志里写着 tool_result']]);
  fs.appendFileSync(b.file,lines([{type:'user',sessionId:randomUUID(),cwd:w.cwd,uuid:randomUUID(),timestamp:stamp,message:{role:'user',content:'父会话的翠鸟'}}]));
  await later();
  assert.deepEqual((await find('戴胜')).map(hit=>hit.thread).sort(),[a.id,b.id].sort());
  assert.deepEqual((await find('div')).map(hit=>hit.thread),[a.id]);
  assert.deepEqual(await find('翠鸟'),[]);
  assert.deepEqual((await find('tool_result')).map(hit=>hit.thread),[b.id]);
});

test('原地改写的记录重新读，删掉的话不留在索引文件里',async()=>{
  const a=claude([['user','改写之前 秋沙鸭']]);
  await later();
  assert.equal((await find('秋沙鸭')).length,1);
  const {ino,size}=fs.statSync(a.file);
  fs.writeFileSync(a.file,fs.readFileSync(a.file,'utf8').replace('秋沙鸭','绿头鸭'));
  assert.deepEqual([fs.statSync(a.file).ino,fs.statSync(a.file).size],[ino,size]);
  await later();
  assert.deepEqual(await find('秋沙鸭'),[]);
  assert.equal((await find('绿头鸭')).length,1);
  // 末尾没变、只改了前面，也要看得出来。
  const b=claude([['user','开头的 针尾鸭'],['assistant',[{type:'text',text:'末尾一直没有变过 '.repeat(20)}]]]);
  await later();
  assert.equal((await find('针尾鸭')).length,1);
  fs.writeFileSync(b.file,fs.readFileSync(b.file,'utf8').replace('针尾鸭','赤颈鸭'));
  await later();
  assert.deepEqual([(await find('针尾鸭')).length,(await find('赤颈鸭')).length],[0,1]);
  assert.equal(fs.readFileSync(index).includes('秋沙鸭'),false);
});
