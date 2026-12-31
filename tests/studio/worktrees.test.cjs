'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const {test}=require('node:test');

function fixture(t){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'mio-trees-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const cwd=path.join(dir,'repo'),home=path.join(dir,'home'),root=path.join(dir,'state');
  const env={PATH:process.env.PATH,HOME:home,XDG_CONFIG_HOME:home,GIT_CONFIG_NOSYSTEM:'1',MIO_WORKTREES:path.join(dir,'trees')};
  for(const folder of [cwd,home,root,path.join(dir,'trash')])fs.mkdirSync(folder);
  const trash=path.join(dir,'move-to-trash');
  fs.writeFileSync(trash,'#!/bin/sh\nexec /bin/mv "$1" "'+path.join(dir,'trash')+'/"\n',{mode:0o700});
  const git=(at,...args)=>execFileSync('git',args,{cwd:at,env,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  const put=(at,name,text)=>fs.writeFileSync(path.join(at,name),text);
  const read=(at,name)=>fs.readFileSync(path.join(at,name),'utf8');
  git(cwd,'init','-b','main');git(cwd,'config','user.name','Mio');git(cwd,'config','user.email','mio@example.invalid');
  function start(){
    fs.mkdirSync(path.join(cwd,'sub'));put(cwd,'file','base\n');put(cwd,'sub/inside','base\n');
    git(cwd,'add','.');git(cwd,'commit','-m','base');
  }
  const open=options=>require('../../studio/worktrees.cjs')({root,env,trash,...options});
  const tree=text=>open().create({cwd,text});
  const commit=(at,text)=>{put(at,'file',text);git(at,'commit','-am',text)};
  const snapshot=at=>[git(at,'rev-parse','HEAD'),git(at,'ls-files','--stage'),git(at,'status','--porcelain'),read(at,'file')];
  return {dir,cwd,home,root,env,git,put,read,open,tree,start,commit,snapshot};
}

test('建立只取原 HEAD，子项目和重复名字可以恢复',async t=>{
  const w=fixture(t);w.start();w.put(w.cwd,'file','dirty\n');w.git(w.cwd,'add','file');w.put(w.cwd,'untracked','keep');
  const before=w.snapshot(w.cwd),service=w.open(),project=path.join(w.cwd,'sub');
  const first=await service.create({cwd:project,text:'Fix CSV Export Now extra'});
  const second=await service.create({cwd:first.cwd,text:'Fix CSV Export Now'});
  assert.equal(first.project,project);assert.equal(first.branch,'mio/fix-csv-export-now');assert.equal(first.dirty,2);
  assert.equal(second.project,project);assert.equal(second.branch,'mio/fix-csv-export-now-2');
  assert.equal(path.dirname(path.dirname(second.cwd)),path.dirname(path.dirname(first.cwd)));
  assert.equal(w.read(first.cwd,'inside'),'base\n');assert.equal(w.read(first.cwd,'../file'),'base\n');
  assert.equal(w.open().find(first.cwd).base,'main');
  assert.deepEqual(w.open().list().map(x=>x.cwd),[first.cwd,second.cwd]);
  assert.deepEqual(w.snapshot(w.cwd),before);
});

test('新建前说清从哪条分支分出、有几个改动带不过去',async t=>{
  const w=fixture(t);
  assert.deepEqual(await w.open().look(w.home),{git:false});
  assert.deepEqual(await w.open().look(w.cwd),{git:true,head:false,branch:'main',dirty:0});
  w.start();w.put(w.cwd,'file','dirty\n');
  assert.deepEqual(await w.open().look(w.cwd),{git:true,head:true,branch:'main',dirty:1});
});

test('没有 Git 或没有提交时给出明确错误',async t=>{
  const w=fixture(t);
  await assert.rejects(w.tree('new'),/还没有提交/);
  await assert.rejects(w.open().create({cwd:w.home,text:'new'}),/没有使用 Git/);
});

test('原项目的子目录尚未入库时，新目录也能启动助手',async t=>{
  const w=fixture(t);w.start();const project=path.join(w.cwd,'design');
  fs.mkdirSync(project);w.put(project,'draft','not committed');
  fs.writeFileSync(path.join(w.cwd,'.git/hooks/post-checkout'),
    '#!/bin/sh\nprintf ready > checked-out\n',{mode:0o700});
  const tree=await w.open().create({cwd:project,text:'Design'});
  assert.equal(path.basename(tree.cwd),'design');
  assert.deepEqual(fs.readdirSync(tree.cwd),[]);
  assert.equal(w.read(tree.cwd,'../checked-out'),'ready');
  assert.equal(w.read(project,'draft'),'not committed');
});

test('只复制匹配的忽略文件，忽略项内的链接按原样复制',async t=>{
  const w=fixture(t);w.start();
  w.put(w.cwd,'.gitignore','ignored/\n');w.put(w.cwd,'.worktreeinclude','ignored/*\n!ignored/skip\n/file\n/local\n');
  fs.mkdirSync(path.join(w.cwd,'ignored'));
  for(const file of ['ignored/value','ignored/skip','local'])w.put(w.cwd,file,file);
  fs.symlinkSync('value',path.join(w.cwd,'ignored/link'));
  const tree=await w.tree('Include local');
  assert.equal(w.read(tree.cwd,'ignored/value'),'ignored/value');
  assert.equal(fs.readlinkSync(path.join(tree.cwd,'ignored/link')),'value');
  assert.equal(fs.existsSync(path.join(tree.cwd,'ignored/skip')),false);
  assert.equal(fs.existsSync(path.join(tree.cwd,'local')),false);
});

test('越出工作区的忽略链接使创建失败并清理新目录和分支',async t=>{
  const w=fixture(t);w.start();w.put(w.cwd,'.gitignore','/outside\n');w.put(w.cwd,'.worktreeinclude','/outside\n');
  w.put(w.dir,'secret','outside');fs.symlinkSync('../secret',path.join(w.cwd,'outside'));
  await assert.rejects(w.tree('Unsafe copy'),/链接.*工作区外/);
  assert.equal(w.git(w.cwd,'branch','--list','mio/unsafe-copy'),'');
  assert.equal(fs.existsSync(path.join(w.env.MIO_WORKTREES,'repo','unsafe-copy')),false);
  assert.deepEqual(w.open().list(),[]);
});

test('冲突试算保留两边 HEAD、索引和文件',async t=>{
  const w=fixture(t);w.start();const tree=await w.tree('Conflict');
  w.commit(w.cwd,'main\n');w.commit(tree.cwd,'branch\n');
  const before=[w.snapshot(w.cwd),w.snapshot(tree.cwd)];
  const result=await w.open().merge(tree.cwd);
  assert.deepEqual(result,{ok:false,conflict:true,error:'和 main 有冲突，先在这边合入 main 解决',files:['file']});
  assert.deepEqual([w.snapshot(w.cwd),w.snapshot(tree.cwd)],before);
});

test('原项目的未提交文件重叠时安全拒绝',async t=>{
  const w=fixture(t);w.start();const tree=await w.tree('Overlap');
  w.commit(tree.cwd,'branch\n');w.put(w.cwd,'file','dirty\n');
  const before=[w.snapshot(w.cwd),w.snapshot(tree.cwd)];
  const result=await w.open().merge(tree.cwd);
  assert.equal(result.ok,false);assert.match(result.output,/local changes/);
  assert.deepEqual([w.snapshot(w.cwd),w.snapshot(tree.cwd)],before);
});

test('合并 hook 失败后撤回合并并核对索引和文件',async t=>{
  const w=fixture(t);w.start();const tree=await w.tree('Hook refusal');
  w.commit(tree.cwd,'branch\n');w.put(w.cwd,'sub/inside','main\n');w.git(w.cwd,'commit','-am','main');
  fs.writeFileSync(path.join(w.cwd,'.git/hooks/pre-merge-commit'),'#!/bin/sh\necho hook-refused >&2\nexit 1\n',{mode:0o700});
  const before=[w.snapshot(w.cwd),w.snapshot(tree.cwd)];
  const result=await w.open().merge(tree.cwd);
  assert.equal(result.ok,false);assert.match(result.output,/hook-refused/);
  assert.equal(fs.existsSync(path.join(w.cwd,'.git/MERGE_HEAD')),false);
  assert.deepEqual([w.snapshot(w.cwd),w.snapshot(tree.cwd)],before);
});

test('正常合回，干净且已合并时连分支一起删',async t=>{
  const w=fixture(t);w.start();const tree=await w.tree('Merge');w.commit(tree.cwd,'delivered\n');
  const service=w.open();
  assert.deepEqual(await service.state(tree.cwd),{project:w.cwd,branch:tree.branch,into:'main',ahead:1,behind:0,dirty:0,ready:true,tip:w.git(w.cwd,'rev-parse','HEAD')});
  assert.equal((await service.merge(tree.cwd)).ok,true);assert.equal(w.read(w.cwd,'file'),'delivered\n');
  assert.deepEqual(await service.remove(tree.cwd),{ok:true,kept:''});
  assert.equal(fs.existsSync(tree.cwd),false);assert.equal(w.git(w.cwd,'branch','--list',tree.branch),'');
  assert.deepEqual(service.list(),[{cwd:tree.cwd,project:w.cwd,branch:tree.branch,gone:true}]);
  assert.equal(await service.state(tree.cwd),undefined);
  // The same words get a new folder, so the old conversation stays closed.
  assert.notEqual((await w.tree('Merge')).cwd,tree.cwd);
});

test('没合完的目录进废纸篓并保留分支，废纸篓失败不改状态',async t=>{
  const w=fixture(t);w.start();const tree=await w.tree('Keep');w.commit(tree.cwd,'unmerged\n');w.put(tree.cwd,'file','draft\n');
  const failed=await w.open({trash:'/usr/bin/false'}).remove(tree.cwd);
  assert.equal(failed.ok,false);assert.equal(w.read(tree.cwd,'file'),'draft\n');assert.equal(w.open().list().length,1);
  assert.deepEqual(await w.open().remove(tree.cwd),{ok:true,kept:tree.branch});
  assert.equal(w.git(w.cwd,'show',tree.branch+':file'),'unmerged');
  assert.equal(w.read(path.join(w.dir,'trash','keep'),'file'),'draft\n');
});

test('坏登记保留原样，已被手动删除的目录有明确状态',async t=>{
  const w=fixture(t);w.start();const tree=await w.tree('Removed');
  fs.rmSync(tree.cwd,{recursive:true});
  const state=await w.open().state(tree.cwd);
  assert.equal(state.ready,false);assert.match(state.reason,/目录/);
  w.git(w.cwd,'worktree','prune','--expire','now');w.git(w.cwd,'branch','-d',tree.branch);
  assert.deepEqual(await w.open().remove(tree.cwd),{ok:true,kept:''});
  const registry=path.join(w.root,'worktrees.json');
  fs.writeFileSync(registry,'{oops');
  await assert.rejects(w.tree('No overwrite'),/登记/);
  assert.equal(fs.readFileSync(registry,'utf8'),'{oops');
});

test('忙碌提示原样返回，合回和移除的终端规则不同',async t=>{
  const w=fixture(t);w.start();const tree=await w.tree('Busy');w.commit(tree.cwd,'work\n');
  const service=w.open({busy:(at,{terminals=true}={})=>at===w.cwd&&!terminals?'原项目忙':at===tree.cwd&&terminals?'先关终端':''});
  await assert.rejects(service.merge(tree.cwd),{message:'原项目忙'});
  await assert.rejects(service.remove(tree.cwd),{message:'先关终端'});
});

test('路由按会话核对项目目录，列表和广播带登记信息',async t=>{
  const w=require('./workspace.cjs').start();
  const dir=fs.mkdtempSync(path.join(w.home,'route-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  process.env.MIO_WORKTREES=dir;
  const git=(...args)=>execFileSync('git',args,{cwd:w.cwd,stdio:'ignore'});
  git('init','-b','main');git('-c','user.name=Mio','-c','user.email=mio@example.invalid','commit','--allow-empty','-m','base');
  // Reopen the wiring after setting the isolated worktree directory.
  w.open();
  const tree=await w.action({op:'tree-new',cwd:w.cwd,text:'Route'});
  const chat=await w.action({op:'new',provider:'claude',cwd:tree.cwd});
  const result=await w.action({op:'changes',id:chat.id});
  assert.equal(result.tree.branch,tree.branch);
  for(const op of ['tree-merge','tree-remove'])await assert.rejects(w.action({op,id:chat.id,cwd:w.cwd}),/项目目录变了/);
  assert.deepEqual(w.dialogs.trees(),[{cwd:tree.cwd,project:w.cwd,branch:tree.branch}]);
  assert.ok(w.events.some(event=>event.trees?.some(x=>x.branch===tree.branch)));
});
