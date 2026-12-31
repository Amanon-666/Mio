'use strict';
// What a conversation changed in a folder without Git, read from its own log.
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs');
const path=require('node:path');
const {test}=require('node:test');
const w=require('./workspace.cjs').start();
const {structuredPatch,formatPatch}=w.load('node_modules/diff');
// The real trash of this Mac stays out of it.
const bin=path.join(w.home,'.local/bin/trash'),bag=path.join(w.root,'trash');
fs.mkdirSync(bag);fs.writeFileSync(bin,'#!/bin/sh\nexec /bin/mv "$1" "'+bag+'/"\n',{mode:0o700});
const lines=(...rows)=>rows.map(row=>JSON.stringify(row)).join('\n')+'\n';
const put=(name,text)=>{const file=path.join(w.cwd,name);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text);return file};
const hunks=(a,b)=>structuredPatch('a','a',a,b,undefined,undefined,{context:3}).hunks;

function claude(cwd,edits,helper=[]){
  const thread=randomUUID(),folder=path.join(w.home,'.claude/projects/fixture'),file=path.join(folder,thread+'.jsonl');
  const row=toolUseResult=>({type:'user',sessionId:thread,cwd,message:{role:'user',content:[{type:'tool_result'}]},toolUseResult});
  fs.mkdirSync(folder,{recursive:true});
  fs.writeFileSync(file,lines({type:'user',sessionId:thread,cwd,message:{role:'user',content:'改一下'}},...edits.map(row)));
  if(helper.length){
    fs.mkdirSync(path.join(folder,thread,'subagents'),{recursive:true});
    fs.writeFileSync(path.join(folder,thread,'subagents/agent-a.jsonl'),lines(...helper.map(row)));
  }
  const at={host:'mac',provider:'claude',thread,cwd};
  const undo=(name,version,trash=bin)=>w.load('apps/relay/session-changes.cjs')({cwd,logs:[{provider:'claude',file}],path:name,version,discard:true,trash});
  return {undo,add:edit=>fs.appendFileSync(file,lines(row(edit))),list:()=>w.action({op:'changes',...at}),
    show:name=>w.action({op:'changes',path:name,...at}),press:(name,version)=>w.action({op:'discard',path:name,version,...at})};
}
const edit=(file,before,after,original=null)=>({filePath:file,originalFile:original,structuredPatch:hunks(before,after)});
const create=(file,content)=>({type:'create',filePath:file,content,originalFile:null,structuredPatch:[]});
const brief=rows=>rows.map(({path,status,added,removed})=>[path,status,added,removed].join(' ')).sort();

test('列出这段对话从头到尾改了什么，改回原样的不算',async()=>{
  const a=put('a.md','一\n二改\n三\n四改\n'),b=put('新/b.py','x=2\n'),c=put('c.txt','同\n');
  const chat=claude(w.cwd,[
    edit(a,'一\n二\n三\n四\n','一\n二改\n三\n四\n'),create(b,'x=1\n'),
    edit(c,'同\n','不同\n'),edit(c,'不同\n','同\n'),
    edit(a,'一\n二改\n三\n四\n','一\n二改\n三\n四改\n'),edit(b,'x=1\n','x=2\n'),
    create('/etc/elsewhere','no\n'),create(path.join(w.cwd,'去掉.txt'),'没了\n'),'Error: 没改成'
  ],[create(put('助手.txt','帮手写的\n'),'帮手写的\n')]);
  const {git,files}=await chat.list();
  assert.equal(git,false);
  assert.deepEqual(brief(files),['a.md M 2 2','助手.txt A 1 0','新/b.py A 1 0']);
  const shown=await chat.show('a.md');
  assert.equal(shown.kind,'text');
  assert.deepEqual(shown.diff.split('\n').filter(l=>/^[-+]/.test(l)),['-二','+二改','-四','+四改']);
  await assert.rejects(chat.show('c.txt'),/刷新/);
  await assert.rejects(chat.show('../state/x'),/不在改动列表中/);
  // Later edits are read from where the log was left.
  fs.writeFileSync(c,'又改\n');chat.add(edit(c,'同\n','又改\n'));
  assert.ok(brief((await chat.list()).files).includes('c.txt M 1 1'));
});

test('恢复原样：写回开始时的内容，自己新建的放进废纸篓，刚变过的不动',async()=>{
  const file=put('r.txt','甲\r\n乙改\r\n');fs.chmodSync(file,0o755);
  const chat=claude(w.cwd,[edit(file,'甲\n乙\n','甲\n乙改\n')]);
  let [row]=(await chat.list()).files;
  assert.deepEqual([row.added,row.removed],[1,1]);
  fs.appendFileSync(file,'丙\r\n');
  await assert.rejects(chat.undo('r.txt',row.version),/刚刚又变了/);
  [row]=(await chat.list()).files;
  await assert.rejects(chat.press('r.txt','旧'),/刚刚又变了/);
  await assert.rejects(chat.undo('r.txt',row.version,'/usr/bin/false'),/文件没变/);
  assert.equal(fs.readFileSync(file,'utf8'),'甲\r\n乙改\r\n丙\r\n');
  assert.deepEqual(await chat.undo('r.txt',row.version),{ok:true});
  assert.equal(fs.readFileSync(path.join(bag,'r.txt'),'utf8'),'甲\r\n乙改\r\n丙\r\n');
  // Only the conversation's own edit is taken back.
  assert.equal(fs.readFileSync(file,'utf8'),'甲\r\n乙\r\n丙\r\n');
  assert.equal(fs.statSync(file).mode&0o777,0o755);
  const made=put('新建.txt','x\n');chat.add(create(made,'x\n'));
  [row]=(await chat.list()).files;
  assert.deepEqual(await chat.undo('新建.txt',row.version),{ok:true});
  assert.equal(fs.existsSync(made),false);
  assert.deepEqual((await chat.list()).files,[]);
  assert.deepEqual(fs.readdirSync(w.cwd).filter(name=>name.startsWith('.mio-')),[]);
});

test('同一处后来被别人改过时给出最后一次修改，不提供恢复',async()=>{
  const file=put('p.txt','完全\n不一样\n');
  const chat=claude(w.cwd,[edit(file,'1\n2\n3\n','1\n二\n3\n')]),[row]=(await chat.list()).files;
  assert.equal(row.partial,true);
  const shown=await chat.show('p.txt');
  assert.match(shown.diff,/^@@ -1,3 \+1,3 @@\n 1\n-2\n\+二\n 3\n/);
  assert.equal(shown.partial,'last');
  await assert.rejects(chat.undo('p.txt',row.version),/没法恢复/);
  // Of two edits far apart one is still there, and only that one is shown.
  const text=(a,b)=>[a,...Array.from({length:12},(_,i)=>'行'+i),b,''].join('\n');
  const two=put('q.txt',text('头改','后来的'));
  chat.add(edit(two,text('头','尾'),text('头改','尾改')));
  const {files}=await chat.list(),q=files.find(f=>f.path==='q.txt');
  assert.deepEqual([q.partial,q.added,q.removed],[true,1,1]);
  const part=await chat.show('q.txt');
  assert.equal(part.partial,'some');
  assert.deepEqual(part.diff.split('\n').filter(l=>/^[-+]/.test(l)),['-头','+头改']);
  await assert.rejects(chat.undo('q.txt',q.version),/没法恢复/);
});

test('Codex 的记录和主目录里的对话同样能看',async()=>{
  const file=path.join(w.home,'笔记.md');fs.writeFileSync(file,'a\nb2\n');
  const patch=(a,b)=>formatPatch(structuredPatch('a','a',a,b)).replace(/^[\s\S]*?(?=@@)/,'');
  const thread=randomUUID(),folder=path.join(w.home,'.codex/sessions/2026/12/28'),row=(type,payload)=>({timestamp:'2026-12-28T00:00:00.000Z',type,payload});
  const change=(changes,status='completed')=>row('event_msg',{type:'item_completed',item:{type:'FileChange',id:randomUUID(),status,changes}});
  fs.mkdirSync(folder,{recursive:true});
  fs.writeFileSync(path.join(folder,'rollout-2026-12-28T00-00-00-'+thread+'.jsonl'),lines(
    row('session_meta',{id:thread,timestamp:'2026-12-28T00:00:00.000Z',cwd:w.home,source:'cli'}),
    change({[file]:{type:'update',unified_diff:patch('a\nb\n','a\nb2\n'),move_path:null}}),
    change({[path.join(w.home,'旧.txt')]:{type:'delete',content:'旧\n'}}),
    change({[path.join(w.home,'没成.txt')]:{type:'add',content:'x\n'}},'failed')));
  const {files}=await w.action({op:'changes',host:'mac',provider:'codex',thread,cwd:w.home});
  assert.deepEqual(brief(files),['旧.txt D 0 1','笔记.md M 1 1']);
});
