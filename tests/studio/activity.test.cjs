'use strict';
// What a turn shows of its own work: thoughts, the plan, and for each step
// what it worked on and how it ended. Never a credential or a whole file.
const assert=require('node:assert/strict');
const path=require('node:path');
const {test}=require('node:test');
const {repo,start}=require('./workspace.cjs');
const redact=require(path.join(repo,'studio/redact.js'));
const w=start();
let n=0;
async function turn(steps,extra){
  const {id}=await w.action({op:'new',provider:'agy',cwd:w.cwd,title:'过程 '+(++n)});
  w.setAgy({steps,...extra});
  await w.action({op:'send',id,request:'r'+n,text:'核对数据'});
  await w.idle(id);
  w.setAgy({});
  const {messages}=await w.action({op:'details',id});
  return {id,...messages.at(-1)};
}
const words=text=>[{type:'content',content:{type:'text',text}}];
const thought=text=>({sessionUpdate:'agent_thought_chunk',content:{type:'text',text}});
const call=(toolCallId,extra)=>({sessionUpdate:'tool_call',toolCallId,...extra});
const done=(toolCallId,extra)=>({sessionUpdate:'tool_call_update',toolCallId,status:'completed',...extra});

test('步骤记下命令、路径和输出结尾，读过的文件正文不保留',async()=>{
  const {activities}=await turn([
    call('a',{kind:'execute',status:'in_progress',rawInput:{CommandLine:'cd '+w.cwd+' && python3 '+w.cwd+'/check.py --strict'}}),
    done('a',{rawOutput:{exitCode:0},content:words('Created At: 1\nThe command exited with code 0.\nOutput:\n'+
      Array.from({length:30},(_,i)=>'第 '+(i+1)+' 行').join('\n')+'\n全部通过\n')}),
    call('b',{kind:'read',status:'in_progress',locations:[{path:path.join(w.cwd,'data/result.json')}]}),
    done('b',{content:words('Showing lines 1-3 of 3\n{"正文":1}')}),
    call('c',{kind:'search',name:'grep_search',status:'in_progress',rawInput:{Query:'mio_state'}}),
    done('c',{content:words('a.js:1\nb.js:2')})]);
  const [run,read,search]=activities;
  assert.deepEqual([run.text,run.about,run.detail,run.status],['运行 python3','python3 check.py --strict',undefined,'completed']);
  assert.match(run.output,/第 30 行\n全部通过$/);
  assert.equal(run.cut,21);
  assert.deepEqual([read.about,read.detail,read.output],['data/result.json','3 行',undefined]);
  assert.deepEqual([search.about,search.output],['mio_state','a.js:1\nb.js:2']);
  assert(!JSON.stringify(activities).includes('正文'));
});

test('命令和输出里的凭据被遮住，凭据文件的输出整段不留',async()=>{
  const {activities}=await turn([
    call('a',{kind:'execute',status:'in_progress',rawInput:{CommandLine:'API_KEY=abcd1234 curl -H "Authorization: Bearer qwertyuiop" https://u:pw@host/x'}}),
    done('a',{rawOutput:{exitCode:1},content:words('denied for token: zxcvbnm\nAWS_SECRET_ACCESS_KEY=poiuytre')}),
    call('b',{kind:'execute',status:'in_progress',rawInput:{CommandLine:'cat .env'}}),
    done('b',{rawOutput:{exitCode:0},content:words('PLAIN=lkjhgfds')})]);
  const saved=JSON.stringify(activities);
  for(const secret of ['abcd1234','qwertyuiop','u:pw','zxcvbnm','poiuytre','lkjhgfds'])assert(!saved.includes(secret),secret);
  assert.equal(activities[0].status,'failed');
  assert.match(activities[0].output,/denied for token/);
  assert.equal(activities[1].output,undefined);
  assert.match(activities[1].detail,/未保留/);
});

test('思考文字原样进入记录，工具卡片上的思考也算，但不重复',async()=>{
  const {activities}=await turn([
    thought('**核对口径**\n\n先看'),thought('原始表。'),
    call('t',{kind:'think',status:'in_progress'}),done('t',{content:words('先看原始表。')}),
    call('u',{kind:'think',status:'in_progress',content:words('再算')}),done('u',{content:words('再算一遍合计。')})]);
  assert.deepEqual(activities.filter(a=>a.kind==='thought').map(a=>a.text),['**核对口径**\n\n先看原始表。','再算一遍合计。']);
});

test('计划随进度更新，只占一行记录',async()=>{
  const plan=(...states)=>({sessionUpdate:'plan',entries:states.map((status,i)=>({content:'第 '+(i+1)+' 步',status}))});
  const {activities}=await turn([plan('in_progress','pending'),plan('completed','in_progress')]);
  assert.deepEqual(activities.map(a=>[a.kind,a.entries.map(e=>e.status)]),[['plan',['completed','in_progress']]]);
});

test('成员工具只写收件人，不带任务正文和对方答复',async()=>{
  const {activities}=await turn([
    call('m',{kind:'execute',status:'in_progress',title:'mcp_mio_team_mio_ask',rawInput:{requests:[{to:'审稿人',task:'机密任务'}]}}),
    done('m',{content:words('机密答复')})]);
  assert.deepEqual([activities[0].text,activities[0].about,activities[0].output],['向成员发送任务','审稿人',undefined]);
  assert(!JSON.stringify(activities).includes('机密'));
});

test('启动、连接和等待回复是三个可辨认的阶段',async()=>{
  const from=w.events.length,{id}=await turn([],{delay:200});
  const stages=w.events.slice(from).filter(e=>e.dialog===id&&e.activity?.phase).map(e=>e.activity.phase.stage);
  const seen=[...new Set(stages.filter(n=>n!==undefined))];
  assert.deepEqual(seen,[...seen].sort());
  assert.equal(seen.at(-1),2);
});

test('脱敏规则：项目内用相对路径，长脚本只留开头，普通词不误伤',()=>{
  const cwd='/Users/someone/work';
  assert.equal(redact.place(cwd+'/a/b.md',cwd),'a/b.md');
  assert.equal(redact.place('/Users/someone/other.md',cwd),'~/other.md');
  assert.equal(redact.command('python3 - <<E\n'+'x\n'.repeat(40)+'E',cwd).split('\n').length,5);
  assert.equal(redact.phrase('https://a.test/page?session=1'),'https://a.test/page');
  assert.equal(redact.secrets('共 842 tokens: 正常'),'共 842 tokens: 正常');
  for(const text of ['cat ~/.ssh/id_rsa','printenv','env | sort','cat credentials.json'])assert(redact.sensitive(text),text);
  for(const text of ['cat .env.example','env A=1 node x','set -e; make','ls src'])assert(!redact.sensitive(text),text);
  assert.equal(redact.output('  \n\n'),undefined);
});
