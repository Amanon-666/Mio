'use strict';
// Saving and undoing touch the user's own files. A failure part way must
// leave the original exactly as it was, with nothing left beside it.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {test,beforeEach,after}=require('node:test');
const w=require('./workspace.cjs').start({wire:false});
const {restore,snapshot,projectEdit}=w.load('apps/relay/turn-changes.cjs');
const file=path.join(w.cwd,'笔记.md');
const save=(before,after,undo=false)=>restore(w.cwd,{path:'笔记.md',before,after},undo);
beforeEach(()=>{
  for(const name of fs.readdirSync(w.cwd))fs.rmSync(path.join(w.cwd,name));
  fs.writeFileSync(file,'原文\n');
});

test('磁盘写满时原文件不变，也不留下临时文件',t=>{
  const real=fs.writeFileSync;
  const full=t.mock.method(fs,'writeFileSync',(target,data,options)=>{
    real(target,String(data).slice(0,3),options);
    throw Object.assign(Error('no space left on device'),{code:'ENOSPC'});
  });
  assert.throws(()=>save('原文\n','改过的新内容，比原来更长\n'),{status:500,message:/没有写入/});
  assert.throws(()=>restore(w.cwd,{path:'新.md',before:null,after:'内容'},false),{status:500,message:/没有写入/});
  full.mock.restore();
  assert.equal(fs.readFileSync(file,'utf8'),'原文\n');
  assert.deepEqual(fs.readdirSync(w.cwd),['笔记.md']);
});

test('保存保留权限和访达标记，别处改过就不覆盖',()=>{
  fs.chmodSync(file,0o750);
  const mac=process.platform==='darwin';
  if(mac)execFileSync('xattr',['-w','mio.test','标记',file]);
  assert.equal(save('原文\n','新内容\n'),true);
  assert.equal(fs.readFileSync(file,'utf8'),'新内容\n');
  assert.equal(fs.statSync(file).mode&0o777,0o750);
  if(mac)assert.equal(execFileSync('xattr',['-p','mio.test',file],{encoding:'utf8'}).trim(),'标记');
  assert.equal(save('原文\n','覆盖\n'),false);
  assert.equal(save('原文\n','新内容\n',true),true);
  assert.equal(fs.readFileSync(file,'utf8'),'原文\n');
  assert.deepEqual(fs.readdirSync(w.cwd),['笔记.md']);
});

test('只读文件仍然不能保存',{skip:process.getuid?.()===0},()=>{
  fs.chmodSync(file,0o440);
  assert.throws(()=>save('原文\n','新内容\n'),{status:500});
  assert.equal(fs.readFileSync(file,'utf8'),'原文\n');
  fs.chmodSync(file,0o640);fs.chmodSync(w.cwd,0o550);
  try{assert.throws(()=>save('原文\n','新内容\n'),{status:500})}
  finally{fs.chmodSync(w.cwd,0o750)}
  assert.deepEqual(fs.readdirSync(w.cwd),['笔记.md']);
});

test('/tmp 里的文件可以编辑，普通符号链接不行',{skip:process.platform!=='darwin'},()=>{
  const dir=fs.mkdtempSync('/tmp/mio-ledger-');
  after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const root=path.join(w.root,'ledger');
  fs.mkdirSync(root);
  const ledger=w.load('apps/relay/file-ledger.cjs')({root,identity(){},seed:()=>[],notify(){}});
  const real=path.join(dir,'a.md'),link=path.join(dir,'b.md');
  fs.writeFileSync(real,'一\n');fs.symlinkSync(real,link);
  const {item}=ledger.request({op:'open',host:'mac',path:real,cwd:dir,act:'preview'});
  assert.equal(item.editable,true);
  const {text,version}=ledger.request({op:'read',id:item.id});
  assert.equal(text,'一\n');
  ledger.request({op:'save',id:item.id,text:'二\n',version});
  assert.equal(fs.readFileSync(real,'utf8'),'二\n');
  assert.throws(()=>ledger.request({op:'save',id:item.id,text:'三\n',version}),/已经更改/);
  assert.equal(ledger.request({op:'open',host:'mac',path:link,cwd:dir,act:'preview'}).item?.editable||false,false);
  // Agents report whichever spelling the model used.
  assert.equal(projectEdit(fs.realpathSync(dir),real),true);
  assert.equal(snapshot(fs.realpathSync(dir),real).relative,'a.md');
  assert.equal(projectEdit(fs.realpathSync(dir),link),false);
});
