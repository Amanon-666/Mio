'use strict';
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const {test}=require('node:test');
const w=require('./workspace.cjs').start();
const codexHome=path.join(w.home,'.codex');
const stamp='2026-12-27T12:00:00.000Z';
const row=(type,payload)=>({timestamp:stamp,type,payload});
const input=text=>row('response_item',{type:'message',role:'user',content:[{type:'input_text',text}]});
function rollout(cwd,entries=[],name){
  const thread=randomUUID(),folder=path.join(codexHome,'sessions/2026/12/27');
  fs.mkdirSync(folder,{recursive:true});
  fs.writeFileSync(path.join(folder,'rollout-2026-12-27T12-00-00-'+thread+'.jsonl'),[
    row('session_meta',{id:thread,timestamp:stamp,cwd,source:'cli',thread_name:name}),...entries
  ].map(x=>JSON.stringify(x)).join('\n')+'\n');
  return thread;
}

test('本机历史改动只读同一原会话的项目目录',async()=>{
  execFileSync('git',['init','-q'],{cwd:w.cwd});
  fs.writeFileSync(path.join(w.cwd,'fixture.txt'),'本机项目的改动\n');
  const claude=randomUUID(),folder=path.join(w.home,'.claude/projects/fixture');
  fs.mkdirSync(folder,{recursive:true});
  fs.writeFileSync(path.join(folder,claude+'.jsonl'),JSON.stringify({type:'user',sessionId:claude,
    cwd:w.cwd,message:{role:'user',content:'读取项目改动'}})+'\n');
  const codex=rollout(w.cwd,[input('读取项目改动')]);
  for(const [provider,thread] of [['claude',claude],['codex',codex]]){
    const data={op:'changes',host:'mac',provider,thread,cwd:w.cwd};
    const files=await w.action(data);
    assert.equal(files.git,true);
    assert.deepEqual(files.files.map(({path})=>path),['fixture.txt']);
    assert.match((await w.action({...data,path:'fixture.txt'})).diff,/\+本机项目的改动/);
    await assert.rejects(w.action({...data,thread:randomUUID()}),{status:409});
    const other=path.join(w.root,'other');
    fs.mkdirSync(other,{recursive:true});
    await assert.rejects(w.action({...data,cwd:other}),{status:409});
    await assert.rejects(w.action({...data,host:'remote'}),{status:400});
  }
  assert.deepEqual(w.dialogs.list(),[]);
});

test('Codex 只发现元数据时也用第一条用户消息做标题，保留显式名字',()=>{
  const first='核对文件改动', second='再查一下测试';
  const missing=rollout(w.cwd,[input('<environment_context>内部环境</environment_context>'),
    input(first),input(second)]);
  const named=rollout(w.cwd,[input('用这句会覆盖标题')],'手动命名');
  const indexed=rollout(w.cwd,[input('索引优先')]);
  fs.writeFileSync(path.join(codexHome,'session_index.jsonl'),JSON.stringify({id:indexed,thread_name:'索引标题'})+'\n');
  const {discoverCodexSessions}=w.load('shared/codex-discovery.js');
  const options={codexHome,preview:false,metaReadLimit:1,cache:{files:new Map()}};
  for(let i=0;i<2;i++){
    const byId=new Map(discoverCodexSessions(options).map(s=>[s.sessionId,s]));
    assert.equal(byId.get(missing).title,first);
    assert.deepEqual(byId.get(missing).transcriptPreview,[]);
    assert.equal(byId.get(named).title,'手动命名');
    assert.equal(byId.get(indexed).title,'索引标题');
  }
});

test('翻看以前的 Codex 对话也说清每步做了什么，密钥和文件内容不带出来',()=>{
  const {publicActivity}=w.load('shared/history.cjs');
  const done=item=>publicActivity({type:'event_msg',timestamp:'2026-12-28T00:00:00Z',payload:{type:'item_completed',item:{id:'i',status:'completed',...item}}}).data;
  const run=(cmd,more)=>done({type:'CommandExecution',command:['/bin/zsh','-lc',cmd],cwd:'file:///w/my%20app',exit_code:0,aggregated_output:'整份输出',...more});
  const read=run('cat /w/my app/src/a.js',{parsed_cmd:[{type:'read',cmd:'cat',name:'a.js',path:'src/a.js'}]});
  assert.equal(read.command,'cat src/a.js');
  assert.deepEqual(read.commandActions,[{type:'read',name:'a.js',path:'src/a.js'}]);
  assert.equal(read.output,undefined,'成功的命令不带输出');
  assert.doesNotMatch(run('curl -H "Authorization: Bearer abcdefghijkl" x').command,/abcdefghijkl/);
  assert.equal(run('make',{exit_code:2,aggregated_output:'1 failed'}).output,'1 failed');
  assert.equal(run('cat .env',{exit_code:1,aggregated_output:'KEY=1'}).output,undefined);
  const file=done({type:'FileChange',changes:{'/w/a.js':{type:'update',unified_diff:'--- a\n+++ b\n@@ -1 +1,2 @@\n-机密旧\n+机密新\n+x'}}});
  assert.deepEqual(file.fileChanges,[{path:'/w/a.js',status:'modified',additions:2,deletions:1}]);
  const count=change=>{const [{additions,deletions}]=done({type:'FileChange',changes:{a:change}}).fileChanges;return [additions,deletions]};
  assert.deepEqual(count({type:'update',unified_diff:'@@ -1 +1 @@\n---count;\n+++count;\n'}),[1,1]);
  assert.deepEqual(count({type:'add',content:'一\n二\n'}),[2,0]);
  assert.deepEqual(count({type:'delete',content:'一'}),[0,1]);
  assert.deepEqual(count(null),[undefined,undefined]);
  // 旧版本可能把没有分类写成 null
  assert.equal(run('make',{parsed_cmd:null}).command,'make');
  assert.doesNotMatch(JSON.stringify(run('cat x',{parsed_cmd:[{type:'read',name:'sk-abcdefghijklmnop',path:'x'}]})),/abcdefghijklmnop/);
  const old=publicActivity({type:'response_item',payload:{type:'function_call',name:'exec_command',call_id:'c',arguments:'{"cmd":"rg -n queue src"}'}}).data;
  assert.equal(old.command,'rg -n queue src');
  const plan=publicActivity({type:'response_item',payload:{type:'function_call',name:'update_plan',arguments:'{"plan":[{"step":"看代码","status":"completed"}]}'}}).data;
  assert.deepEqual(plan.arguments,{plan:[{step:'看代码',status:'completed'}]});
  assert.equal(publicActivity({type:'response_item',payload:{type:'function_call',name:'exec',arguments:'{坏的'}}).data.name,'exec');
});

test('标题取真正要做的事，不取开头的交代',()=>{
  const {heading}=w.load('shared/history.cjs');
  const same={
    '这是本地 Mio 项目的仓库（当前工作目录）。请检查安装脚本为什么慢。':'检查安装脚本为什么慢',
    '请你作为资深审稿人，审查这份答辩报告的结构':'审查这份答辩报告的结构',
    '你是一位设计师。\n\n## 任务\n请帮我重画设置页':'重画设置页',
    '我正在做毕设，帮我看下登录接口':'看下登录接口',
    '我在登录时白屏':'我在登录时白屏',
    '你是谁':'你是谁',
    '请你作为审稿人（只读，严禁改文件），对 `/Users/a/docs/x.md` 做**彻底**的审查':'对 x.md 做彻底的审查',
    '看看 /Users/someone/code/app/main.py 哪里错了':'看看 main.py 哪里错了',
    'You are a reviewer. Find bugs in the parser, then list them':'Find bugs in the parser, then list them',
    '# Files mentioned by the user:\n## a.png\n## My request:\n把图换掉':'把图换掉',
    '':''
  };
  for(const [said,title] of Object.entries(same))assert.equal(heading(said),title);
  assert.equal(heading('长'.repeat(80)).length,28);
});
