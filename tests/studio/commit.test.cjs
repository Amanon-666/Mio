'use strict';
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {test}=require('node:test');

function workspace(t){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'mio-commit-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const cwd=path.join(dir,'project'),home=path.join(dir,'home'),bin=path.join(dir,'bin');
  for(const folder of [cwd,home,bin,path.join(dir,'trash')])fs.mkdirSync(folder);
  const env={PATH:process.env.PATH,HOME:home,XDG_CONFIG_HOME:home,GIT_CONFIG_NOSYSTEM:'1',LC_ALL:'C'};
  const gitAt=(folder,...args)=>execFileSync('git',args,{cwd:folder,env,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  const git=(...args)=>gitAt(cwd,...args);
  const put=(name,text)=>fs.writeFileSync(path.join(cwd,name),text);
  const read=name=>fs.readFileSync(path.join(cwd,name),'utf8');
  const trash=path.join(bin,'trash');
  fs.writeFileSync(trash,'#!/bin/sh\nexec /bin/mv "$1" "'+path.join(dir,'trash')+'/"\n',{mode:0o700});
  git('init','-b','main');git('config','user.name','Mio Test');git('config','user.email','mio@example.invalid');
  const start=()=>{put('a.txt','a');put('b.txt','b');git('add','.');git('commit','-m','base')};
  const action=(op,data={},folder=cwd,trashCommand=trash)=>require('../../studio/commit.cjs')(folder,{op,...data},{env,trash:trashCommand});
  const status=folder=>require('../../studio/changes.cjs')(folder||cwd,{op:'changes'},{env});
  const remote=()=>{
    const bare=path.join(dir,'remote.git');fs.mkdirSync(bare);gitAt(bare,'init','--bare','-b','main');
    git('remote','add','backup',bare);return bare;
  };
  return {dir,cwd,git,gitAt,put,read,start,action,status,remote};
}
const commit=(w,paths,folder)=>w.action('commit',{paths,message:'更新文件\n\n正文'},folder);

test('只提交勾选的内容，保留其他文件原来的暂存',async t=>{
  const w=workspace(t);w.start();
  w.put('a.txt','next a');w.put('b.txt','staged b');w.git('add','b.txt');w.put('b.txt','working b');
  assert.equal((await commit(w,['a.txt'])).ok,true);
  assert.equal(w.git('show','HEAD:a.txt'),'next a');
  assert.equal(w.git('show','HEAD:b.txt'),'b');
  assert.equal(w.git('show',':b.txt'),'staged b');
  assert.equal(w.read('b.txt'),'working b');
  assert.equal(w.git('log','-1','--format=%B'),'更新文件\n\n正文');
});

test('hook 拒绝时撤回 Mio 新增的暂存并保留原输出',async t=>{
  const w=workspace(t);w.start();w.put('b.txt','staged');w.git('add','b.txt');
  w.put('新增 #%.txt','new');
  fs.writeFileSync(path.join(w.cwd,'.git/hooks/pre-commit'),"#!/bin/sh\nprintf '  hook 拒绝  \\n' >&2\nexit 1\n",{mode:0o700});
  const result=await commit(w,['新增 #%.txt']);
  assert.equal(result.ok,false);
  assert.match(result.output,/  hook 拒绝  \n/);
  assert.equal(w.git('diff','--cached','--name-only'),'b.txt');
  assert.equal(w.read('新增 #%.txt'),'new');
});

test('重命名会同时提交原路径和新路径',async t=>{
  const w=workspace(t);w.start();w.git('mv','a.txt','中 文 #%.txt');
  const files=(await w.status()).files;
  assert.equal(files[0].from,'a.txt');
  assert.equal(files[0].staged,true);
  assert.equal((await commit(w,['中 文 #%.txt'])).ok,true);
  assert.equal(w.git('ls-tree','--name-only','HEAD','a.txt'),'');
  assert.equal(w.git('show','HEAD:中 文 #%.txt'),'a');
});

test('新仓库可以只提交勾中的文件',async t=>{
  const w=workspace(t);w.put('a.txt','a');w.put('b.txt','b');w.git('add','b.txt');
  assert.equal((await w.status()).branch,'main');
  assert.equal((await commit(w,['a.txt'])).ok,true);
  assert.equal(w.git('ls-tree','--name-only','HEAD'),'a.txt');
  assert.equal(w.git('diff','--cached','--name-only'),'b.txt');
});

test('子目录仅提交此项目中的字面路径，仓库其他暂存仍留着',async t=>{
  const w=workspace(t);w.start();const sub=path.join(w.cwd,'子 项目');fs.mkdirSync(sub);
  w.put('子 项目/[x]\n文.txt','sub');w.put('a.txt','root');w.git('add','a.txt');
  const result=await w.status(sub);
  assert.equal(result.hasStaged,true);
  assert.deepEqual(result.files.map(f=>f.path),['[x]\n文.txt']);
  await assert.rejects(commit(w,['../a.txt'],sub),/改动列表/);
  assert.equal((await commit(w,['[x]\n文.txt'],sub)).ok,true);
  assert.equal(w.git('show','HEAD:子 项目/[x]\n文.txt'),'sub');
  assert.equal(w.git('show',':a.txt'),'root');
});

test('第一次推送到唯一远端设置上游，之后按上游推送',async t=>{
  const w=workspace(t);w.start();const bare=w.remote();
  let status=await w.status();assert.equal(status.hasRemote,true);assert.equal(status.upstream,'');assert.equal(status.ahead,1);
  assert.equal((await w.action('push')).ok,true);
  status=await w.status();assert.equal(status.upstream,'backup/main');assert.equal(status.ahead,0);
  w.put('a.txt','next');w.git('commit','-am','next');
  assert.equal((await w.status()).ahead,1);
  assert.equal((await w.action('push')).ok,true);
  assert.equal(w.gitAt(bare,'rev-parse','main'),w.git('rev-parse','HEAD'));
});

test('快进才能拉取，分叉后的拉取和推送都失败',async t=>{
  const w=workspace(t);w.start();const bare=w.remote();await w.action('push');
  w.gitAt(w.dir,'clone',bare,'peer');const peer=path.join(w.dir,'peer'),g=(...args)=>w.gitAt(peer,...args);
  g('config','user.name','Peer');g('config','user.email','peer@example.invalid');
  fs.writeFileSync(path.join(peer,'b.txt'),'peer 1');g('commit','-am','peer 1');g('push');
  assert.equal((await w.action('pull')).ok,true);assert.equal(w.read('b.txt'),'peer 1');
  fs.writeFileSync(path.join(peer,'b.txt'),'peer 2');g('commit','-am','peer 2');g('push');
  w.put('a.txt','ours');w.git('commit','-am','ours');const head=w.git('rev-parse','HEAD');
  assert.equal((await w.action('push')).ok,false);
  assert.equal((await w.action('pull')).ok,false);
  const status=await w.status();assert.equal(status.behind,1);assert.equal(status.ahead,1);
  assert.equal(w.git('rev-parse','HEAD'),head);
});

test('远端配置要求强推时拒绝执行',async t=>{
  const w=workspace(t);w.start();w.remote();await w.action('push');
  w.git('config','remote.backup.push','+refs/heads/main:refs/heads/main');
  await assert.rejects(w.action('push'),/强制推送/);
});

test('检测合并中状态并拒绝从侧栏提交',async t=>{
  const w=workspace(t);w.start();w.git('checkout','-b','other');
  w.put('a.txt','other');w.git('commit','-am','other');w.git('checkout','main');
  w.put('a.txt','main');w.git('commit','-am','main');
  assert.throws(()=>w.git('merge','other'));
  assert.equal((await w.status()).operation,'merge');
  await assert.rejects(commit(w,['a.txt']),/到终端/);
});

test('丢弃先保留原名放进临时废纸篓，再恢复已跟踪文件',async t=>{
  const w=workspace(t);w.start();w.put('a.txt','edited');w.git('add','a.txt');w.put('未跟踪 #.txt','new');
  assert.equal((await w.action('discard',{path:'a.txt'})).ok,true);
  assert.equal((await w.action('discard',{path:'未跟踪 #.txt'})).ok,true);
  assert.equal(w.read('a.txt'),'a');assert.equal(w.git('status','--porcelain'),'');
  assert.equal(fs.readFileSync(path.join(w.dir,'trash','a.txt'),'utf8'),'edited');
  assert.equal(fs.readFileSync(path.join(w.dir,'trash','未跟踪 #.txt'),'utf8'),'new');
});

test('新仓库丢弃已暂存的新文件，其他暂存不动',async t=>{
  const w=workspace(t);w.put('a.txt','kept');w.put('b.txt','trashed');w.git('add','.');
  assert.equal((await w.action('discard',{path:'b.txt'})).ok,true);
  assert.equal(w.git('diff','--cached','--name-only'),'a.txt');
  assert.equal(fs.readFileSync(path.join(w.dir,'trash','b.txt'),'utf8'),'trashed');
});

test('丢弃拒绝软链接，废纸篓失败时保留工作区和暂存',async t=>{
  const w=workspace(t);w.start();w.put('a.txt','edited');w.git('add','a.txt');
  fs.symlinkSync('b.txt',path.join(w.cwd,'link.txt'));
  await assert.rejects(w.action('discard',{path:'link.txt'}),/链接|特殊/);
  assert.equal((await w.action('discard',{path:'a.txt'},w.cwd,'/usr/bin/false')).ok,false);
  assert.equal(w.read('a.txt'),'edited');assert.equal(w.git('show',':a.txt'),'edited');
});

test('已提交还没推送的改动单独列出，和未提交的分开看',async t=>{
  const w=workspace(t),changes=require('../../studio/changes.cjs');
  const env={PATH:process.env.PATH,HOME:path.join(w.dir,'home'),GIT_CONFIG_NOSYSTEM:'1'};
  const look=(name,options)=>changes(w.cwd,{op:'changes',path:name,done:true},{env,...options});
  w.start();
  assert.equal((await w.status()).done,undefined,'没有远端就没有可比的起点');
  w.remote();await w.action('push');
  assert.equal((await w.status()).done,undefined,'推送过的不再列出');
  w.put('a.txt','committed');w.git('mv','b.txt','c.txt');w.git('commit','-am','改 a 和 b');
  w.put('d.txt','d');w.git('add','.');w.git('commit','-m','加 d');
  w.put('a.txt','working');
  const {files,done}=await w.status();
  assert.deepEqual(files.map(f=>f.path),['a.txt']);
  assert.deepEqual(done.titles,['加 d','改 a 和 b']);
  assert.deepEqual(done.files.map(f=>[f.path,f.status,f.from]),[['a.txt','M',undefined],['c.txt','R','b.txt'],['d.txt','A',undefined]]);
  const past=await look('a.txt');
  assert.equal(past.kind,'text');assert.match(past.diff,/^\+committed$/m);assert.doesNotMatch(past.diff,/working/);
  assert.equal((await look('c.txt')).kind,'metadata');
  assert.match((await look('d.txt')).diff,/^\+d$/m);
  await assert.rejects(look('b.txt'),{status:404});
  // A branch of its own is compared with the project's branch instead.
  const tip=w.git('rev-parse','HEAD~1');
  assert.deepEqual((await changes(w.cwd,{op:'changes'},{env,tip})).done.files.map(f=>f.path),['d.txt']);
  await assert.rejects(look('a.txt',{tip}),{status:404});
});

test('推送过的分支给出开 PR 的页面，主分支没有',async t=>{
  const {proposal}=require('../../studio/changes.cjs'),page='https://github.com/mio/app/compare/mio/fix%231?expand=1';
  for(const url of ['git@github.com:mio/app.git','https://github.com/mio/app','https://user:secret@github.com/mio/app.git',
    'ssh://git@github.com/mio/app.git','ssh://git@ssh.github.com:443/mio/app.git'])assert.equal(proposal(url,'mio/fix#1'),page);
  for(const url of ['','git@gitlab.com:mio/app.git','https://github.com.example.org/mio/app','/srv/github.com/mio/app'])assert.equal(proposal(url,'x'),'');
  const w=workspace(t);w.start();w.remote();await w.action('push');
  // Point the name at GitHub only after pushing to the local copy.
  w.git('switch','-c','fix/one');w.put('a.txt','one');w.git('commit','-am','one');await w.action('push');
  w.git('remote','set-url','backup','git@github.com:mio/app.git');
  assert.equal((await w.status()).propose,'https://github.com/mio/app/compare/fix/one?expand=1');
  w.git('switch','main');
  assert.equal((await w.status()).propose,'');
});
