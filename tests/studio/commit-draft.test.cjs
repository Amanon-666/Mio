'use strict';
// The assistant writes a commit message from the chosen files only, once,
// and leaves the repository and its own history alone.
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {test}=require('node:test');
const {assemble}=require('./workspace.cjs');
const {app}=assemble();
const draft=require(path.join(app,'apps/relay/commit-draft.cjs'));

function fixture(t){
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'mio-draft-')));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const cwd=path.join(dir,'repo'),cli=path.join(dir,'cli');fs.mkdirSync(cwd);
  const env={PATH:process.env.PATH,HOME:dir,GIT_CONFIG_NOSYSTEM:'1'};
  const git=(...args)=>execFileSync('git',args,{cwd,env,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  const put=(name,text)=>fs.writeFileSync(path.join(cwd,name),text);
  git('init','-b','main');git('config','user.name','Mio');git('config','user.email','mio@example.invalid');
  put('a.txt','one\n');git('add','.');git('commit','-m','fix: 旧的提交');
  // Keeps what it was given beside itself, then does as the test says.
  const says=body=>fs.writeFileSync(cli,'#!/usr/bin/env node\nconst fs=require("fs"),input=fs.readFileSync(0,"utf8");'+
    'fs.writeFileSync('+JSON.stringify(path.join(dir,'seen.json'))+',JSON.stringify({input,args:process.argv.slice(2)}));'+body,{mode:0o700});
  const run=(paths,options)=>draft(cwd,{paths},{provider:'claude',model:'haiku',command:{file:cli,args:[],env},env,...options});
  const seen=()=>JSON.parse(fs.readFileSync(path.join(dir,'seen.json'),'utf8'));
  return {git,put,says,run,seen};
}

test('只把选中的改动交给助手，写好的说明去掉多余的包装',async t=>{
  const w=fixture(t);
  w.put('a.txt','two\n');w.put('b.txt','not chosen\n');w.put('.env','TOKEN=private\n');
  const before=w.git('status','--porcelain');
  w.says('console.log("```\\nfix: 改成 two\\n```")');
  assert.deepEqual(await w.run(['a.txt','.env']),{ok:true,message:'fix: 改成 two'});
  const {input,args}=w.seen();
  assert.match(input,/fix: 旧的提交/);assert.match(input,/^\+two$/m);
  assert.doesNotMatch(input,/b\.txt|not chosen/);
  assert.match(input,/新增 \.env/);assert.doesNotMatch(input,/TOKEN/);
  assert.equal(args[args.indexOf('--tools')+1],'');assert.ok(args.includes('--no-session-persistence'));
  assert.equal(args[args.indexOf('--model')+1],'haiku');
  assert.equal(w.git('status','--porcelain'),before);
  await w.run(['a.txt'],{provider:'codex'});
  assert.deepEqual(w.seen().args.slice(0,5),['exec','--ephemeral','--skip-git-repo-check','--sandbox','read-only']);
});

test('改动很大时截断，失败和超时说清楚',async t=>{
  const w=fixture(t);
  w.put('a.txt',Array.from({length:2000},(_,i)=>'line '+i).join('\n'));
  w.says('console.log("改很多行")');
  await w.run(['a.txt']);
  assert.ok(w.seen().input.length<4000);assert.match(w.seen().input,/后面省略/);
  await assert.rejects(w.run(['gone.txt']),/已经没有改动/);
  await assert.rejects(w.run([]),/先选/);
  await assert.rejects(w.run(['a.txt'],{provider:'agy'}),/不能起草/);
  w.says('console.log("");');
  await assert.rejects(w.run(['a.txt']),/没有写出来/);
  w.says('console.error("something odd");process.exit(1)');
  await assert.rejects(w.run(['a.txt']),{status:409,message:/something odd/});
  w.says('setTimeout(()=>{},60000)');
  await assert.rejects(w.run(['a.txt'],{timeout:400}),/等了太久/);
});
