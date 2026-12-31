'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');

const quotas=require('../../studio/quotas.cjs');

function home(){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mio-quotas-'));
  process.on('exit',()=>fs.rmSync(dir,{recursive:true,force:true}));
  const project=path.join(dir,'.claude/projects/-tmp-work');
  fs.mkdirSync(project,{recursive:true});
  process.env.HOME=dir;
  return file=>{
    const full=path.join(project,file+'.jsonl');
    return (...entries)=>fs.appendFileSync(full,entries.map(e=>JSON.stringify(e)+'\n').join(''));
  };
}
const ago=minutes=>new Date(Date.now()-minutes*60000).toISOString();
const said=(type,text,minutes)=>({type,timestamp:ago(minutes),message:{role:type,content:[{type:'text',text}]}});
const refused=minutes=>({type:'assistant',timestamp:ago(minutes),isApiErrorMessage:true,error:'rate_limit',
  message:{model:'<synthetic>',role:'assistant',content:[{type:'text',text:"You've hit your 5-hour limit · resets 4:10pm"}]}});

test('Claude 限额只认它自己记下的限额回复，提示词和工具输出里的同样字样不算',async()=>{
  const session=home()('a');
  session(said('user','why does it say you hit your limit · resets 3pm? rate_limit',30),
    {type:'user',timestamp:ago(29),message:{role:'user',content:[{type:'tool_result',content:'"error":"rate_limit" resets 9'}]}},
    said('assistant','The regex matched “hit your limit”.',28));
  assert.equal((await quotas.scanRecentClaudeActivity()).limitNotice,null);

  session(refused(10));
  assert.match((await quotas.scanRecentClaudeActivity()).limitNotice,/5-hour limit/);
});

test('限额之后又有正常回复，或已过五小时，就不再报限额',async()=>{
  const session=home();
  session('a')(refused(40),said('assistant','Back to work.',5));
  assert.equal((await quotas.scanRecentClaudeActivity()).limitNotice,null);

  const other=session('b');
  other(refused(6*60));
  assert.equal((await quotas.scanRecentClaudeActivity()).limitNotice,null);
  other(refused(2));
  assert.match((await quotas.scanRecentClaudeActivity()).limitNotice,/resets/);
});

test('Claude 的其他错误和没有回复的会话不能把仍有效的限额清掉',async()=>{
  const session=home();
  const denied=session('denied');
  denied(refused(15),{...refused(10),error:'authentication_failed'});
  assert.match((await quotas.scanRecentClaudeActivity()).limitNotice,/5-hour/);
  for(let i=0;i<5;i++)session('pending'+i)(said('user','waiting',1));
  assert.match((await quotas.scanRecentClaudeActivity()).limitNotice,/5-hour/);
  session('pending4')(said('assistant','OK',0));
  assert.equal((await quotas.scanRecentClaudeActivity()).limitNotice,null);
});

test('额度快照去重，保留未知和月度约束，并在返回浏览器前脱敏',async t=>{
  const session=home();
  const error=refused(1);
  error.message.content[0].text+=' for private@example.org Bearer abcdefghijkl';
  session('a')(error);
  const bin=path.join(process.env.HOME,'.local/bin/claude');
  fs.mkdirSync(path.dirname(bin),{recursive:true});
  fs.writeFileSync(bin,`#!/bin/sh
echo '{"loggedIn":true,"email":"me@example.org","subscriptionType":"max"}'
`,{mode:0o755});
  delete process.env.MIO_LOCAL_ONLY;
  delete process.env.USAGE_MONITOR_DATA_DIR;
  const accounts=[{alias:'work account@example.org',status:'active'}];
  const request=t.mock.method(global,'fetch',async()=>Response.json({sources:[{name:'Mac',online:true,accounts}]}));
  const first=quotas.collect({force:true});
  assert.equal(quotas.collect(),first);
  const data=await first;
  assert.equal(request.mock.callCount(),1);
  assert.equal(data.codex.summaryPct,null);
  assert.equal(data.claude.limited,true);
  assert.doesNotMatch(JSON.stringify(data),/private@|account@|me•••@|abcdefghijkl/);
  assert.match(data.claude.limitNotice,/resets/);

  accounts[0].primary=90;
  accounts[0].monthly=0;
  fs.writeFileSync(bin,'#!/bin/sh\nexit 2\n');
  const refresh=quotas.collect({force:true});
  assert.equal(quotas.collect(),refresh);
  const next=await refresh;
  assert.equal(next.codex.usableCount,0);
  assert.equal(next.claude.available,false);
  assert.equal(next.claude.reason,'auth-unavailable');

  accounts[0].monthly=0.2;
  fs.writeFileSync(bin,`#!/bin/sh
echo '{"loggedIn":false}'
exit 1
`);
  const small=await quotas.collect({force:true});
  assert.equal(small.claude.loggedIn,false);
  assert.equal(small.codex.usableCount,1);
  assert.equal(small.codex.summaryPct,0.2);
});

test('Claude 用量按官方窗口换算，空响应保留同账号流事件，切换账号不串用',async()=>{
  home();
  process.env.MIO_LOCAL_ONLY='1';
  const root=process.env.DUAL_STUDIO_STATE=process.env.HOME;
  const bin=path.join(root,'.local/bin/claude');
  fs.mkdirSync(path.dirname(bin),{recursive:true});
  const reset=1000*Math.floor(Date.now()/1000)+3600000;
  function cli(email,limits){
    fs.writeFileSync(bin,`#!/bin/sh
if [ "$1" = auth ]; then echo '{"loggedIn":true,"email":"${email}","subscriptionType":"pro"}'; exit; fi
while read line; do
case "$line" in
*get_usage*) echo '{"type":"control_response","response":{"subtype":"success","request_id":"get_usage","response":{"rate_limits_available":true,"rate_limits":${JSON.stringify(limits)}}}}';;
esac
done
`,{mode:0o755});
  }
  cli('first@example.org',{five_hour:{utilization:1,resets_at:new Date(reset).toISOString()},
    seven_day:{utilization:42.5,resets_at:new Date(reset+86400000).toISOString()}});
  const read=async(force=true)=>(await quotas.collect({force})).claude;
  const first=await read();
  assert.deepEqual([first.remaining5hPct,first.remainingWeeklyPct,first.summaryPct,first.reset5hMs,first.resetWeeklyMs],
    [99,57.5,57.5,reset,reset+86400000]);
  cli('first@example.org',null);
  await quotas.recordClaudeLimit({env:process.env},{rateLimitType:'five_hour',utilization:0.8,resetsAt:reset/1000});
  assert.equal((await read(false)).remaining5hPct,20);
  await quotas.recordClaudeLimit({env:process.env},{rateLimitType:'five_hour',utilization:0,resetsAt:1});
  await quotas.recordClaudeLimit({env:process.env,profileId:'other'},{rateLimitType:'seven_day',utilization:1,resetsAt:reset/1000});
  const again=await read();
  assert.deepEqual([again.remaining5hPct,again.remainingWeeklyPct],[20,57.5]);
  cli('second@example.org',null);
  const other=await read();
  assert.equal(other.summaryPct,null);
  assert.equal(other.remaining5hPct,null);
});

test('Claude Pro 空闲时直接查订阅，未开始的五小时窗口没有重置日期，失败不冒用面板旧值',async t=>{
  home();
  const root=process.env.DUAL_STUDIO_STATE=process.env.HOME;
  process.env.MIO_LOCAL_ONLY='1';
  const bin=path.join(root,'.local/bin/claude');
  const panel=path.join(root,'.local/share/claude-work');
  fs.mkdirSync(path.dirname(bin),{recursive:true});
  fs.mkdirSync(panel,{recursive:true});
  fs.writeFileSync(path.join(panel,'panel.json'),'http://127.0.0.1:17998/');
  const login=email=>fs.writeFileSync(bin,`#!/bin/sh
if [ "$1" = auth ]; then
  echo '{"loggedIn":true,"email":"${email}","subscriptionType":"pro","authMethod":"claude.ai","apiProvider":"firstParty"}'
else
  touch "$HOME/invoked-chat"
fi
`,{mode:0o755});
  login('one@example.org');
  const items=[{key:'five_hour',used_pct:0,resets_at:''},
    {key:'seven_day',used_pct:62,resets_at:new Date(Date.now()+86400000).toISOString()}];
  let notice='';
  const calls=[];
  t.mock.method(global,'fetch',async(url,options)=>{
    calls.push([String(url),options.method]);
    if(options.method==='POST')return Response.json({display:'ready',usage_loading:true},{status:202});
    return Response.json({display:'ready',usage_loading:false,notice,
      usage:{checked_at:notice?ago(15):new Date().toISOString(),items,session_id:'private-path'}});
  });
  const read=async force=>(await quotas.collect({force})).claude;
  const first=await read(true);
  assert.deepEqual([first.remaining5hPct,first.reset5hMs,first.remainingWeeklyPct,first.summaryPct],[100,null,38,38]);
  assert.equal(fs.existsSync(path.join(root,'invoked-chat')),false);
  assert.doesNotMatch(JSON.stringify(first),/private-path/);
  assert.equal((await read(false)).summaryPct,38);
  assert.deepEqual(calls,[['http://127.0.0.1:17998/usage','POST'],['http://127.0.0.1:17998/status','GET']]);
  notice='用量查询过于频繁（HTTP 429）';
  const cached=await read(true);
  assert.equal(cached.remaining5hPct,100);
  assert.equal(cached.usageError,'throttled');
  login('other@example.org');
  notice='登录凭据已失效（HTTP 401）';
  const other=await read(true);
  assert.equal(other.summaryPct,null);
  assert.equal(other.usageError,'reauth');
});
