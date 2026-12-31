'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {test}=require('node:test');
const w=require('./workspace.cjs').start();
const make=provider=>w.action({op:'new',provider,cwd:w.cwd,title:'检查'});
const act=(id,op,params={})=>w.action({id,op,...params});
const details=id=>act(id,'details');
const last=async id=>(await details(id)).messages.at(-1);
const pending=id=>w.until(()=>w.info(id).pending);
const send=(id,request,text,extra)=>act(id,'send',{request,text,...extra});

function claude(program){
  const bin=path.join(w.home,'.local/bin/claude');
  fs.writeFileSync(bin,'#!/usr/bin/env node\n'+program);
}

test('Claude 529 持久化为服务繁忙，重启后仍显示原因',async()=>{
  claude(`
    const emit=value=>console.log(JSON.stringify(value));
    require('readline').createInterface({input:process.stdin}).on('line',()=>{
      emit({type:'result',subtype:'error_during_execution',is_error:true,errors:['API Error: 529 overloaded_error']});
    });
  `);
  const {id}=await make('claude');
  await send(id,'busy','检查报告');
  await w.idle(id);
  const row=await last(id);
  assert.deepEqual([row.state,row.failure,row.reason],['failed','busy','Claude 服务繁忙，稍后重试']);
  w.open();
  assert.equal((await last(id)).failure,'busy');
});

test('Claude 失败结果没带原因时使用前一条 API 错误消息',async()=>{
  claude(`
    const emit=value=>console.log(JSON.stringify(value));
    require('readline').createInterface({input:process.stdin}).on('line',()=>{
      emit({type:'assistant',error:'server_error',isApiErrorMessage:true,
        message:{content:[{type:'text',text:'API Error: 529 overloaded_error'}]}});
      emit({type:'result',subtype:'error_during_execution',is_error:true});
    });
  `);
  const {id}=await make('claude');
  await send(id,'busy-assistant','检查报告');
  await w.idle(id);
  const {state,failure,reason,text}=await last(id);
  assert.deepEqual([state,failure,reason,text],['failed','busy','Claude 服务繁忙，稍后重试','']);
});

test('共用失败判断区分繁忙、额度、登录、断网、上下文、模型和未知错误',()=>{
  const {providerFailure}=w.load('shared/turn-outcome.cjs');
  const fixtures=[
    ['codex','overloaded_error','busy'],
    ['agy','You hit your 5-hour limit · resets 4pm (America/New_York)','limit'],
    ['claude',"You're out of extra usage · resets 4pm (America/New_York)",'limit'],
    ['claude','token_expired','login'],
    ['agy','ECONNRESET','network'],
    ['codex','context_length_exceeded','context'],
    ['claude','model_not_found','model'],
    ['codex','Backend stopped at step 3 · password=sample-password · Cookie: sid=fixture-session','other'],
    // Numbers that only look like a status code.
    ['claude','API Error: 500 Internal server error (request id req-401-abc)','other'],
    ['claude','SyntaxError in parser.py line 429: unexpected indent','other'],
    ['claude','proxy 127.0.0.1:14290: connection refused','network'],
    ['claude','API Error: 429 {"type":"error"}','limit'],
    ['claude','HTTP status 401','login'],
    ['claude','The model is overloaded. Please try again later.','busy'],
  ];
  for(const [provider,error,expected] of fixtures){
    const issue=providerFailure(provider,error);
    assert.equal(issue.failure,expected);
    if(expected==='limit'&&/resets/.test(error))assert.equal(new Date(issue.resetAt).toLocaleString('en-US',
      {timeZone:'America/New_York',hour:'numeric',minute:'numeric'}),'4:00 PM');
    if(expected==='other'&&error.startsWith('Backend')){
      assert.match(issue.message,/Backend stopped at step 3/);
      assert(!issue.message.includes('sample-password'));
      assert(!issue.message.includes('fixture-session'));
      assert(issue.message.length<240);
    }
  }
});

test('各家说恢复时间的写法都换算成同一个时刻',()=>{
  const {providerFailure}=w.load('shared/turn-outcome.cjs');
  const at=(text,reset)=>providerFailure('codex',text,undefined,reset).resetAt;
  const local=time=>{const d=new Date(time);return [d.getMonth()+1,d.getDate(),d.getHours(),d.getMinutes()]};
  const clock=at("You've hit your usage limit. Upgrade to Pro or try again at 7:14 AM.");
  assert.deepEqual(local(clock).slice(2),[7,14]);
  assert(clock>Date.now()&&clock-Date.now()<=25*3600000);
  assert.deepEqual(local(at("You've hit your usage limit. Try again at Jan 3rd, 2099 7:14 PM.")),[1,3,19,14]);
  assert.equal(at("You've hit your limit · resets Jan 3, 2099 at 5pm (Asia/Shanghai)"),Date.UTC(2099,0,3,9));
  const wait=at('RESOURCE_EXHAUSTED: Your quota will reset after 3h12m5s.')-Date.now();
  assert(Math.abs(wait-11525000)<2000);
  assert.equal(at('usage limit',4070908800),4070908800000);
  assert.equal(at('usage limit reached, resets soon'),undefined);
});

test('额度用完后可以约好恢复时继续：重启还在，发别的消息会取消，到点只发一次',async()=>{
  const bin=path.join(w.home,'.local/bin/agy'),original=fs.readFileSync(bin,'utf8');
  fs.writeFileSync(bin,original.replace("if(method==='session/prompt'){",
    "if(method==='session/prompt'){\n    if(config.rpcError)return send({id,error:config.rpcError});"));
  const clock=Date.now,timer=global.setTimeout;
  const limit=()=>w.setAgy({rpcError:{code:-32000,message:'RESOURCE_EXHAUSTED',data:{resetAt:new Date(clock()+3600000).toISOString()}}});
  try{
    limit();
    const {id}=await make('agy');
    await send(id,'limit-first','写一份报告');
    await w.idle(id);
    let row=await last(id);
    assert.deepEqual([row.failure,row.wait],['limit',true]);
    await act(id,'later',{seq:row.seq,on:true});
    assert.equal(w.info(id).later.at,row.resetAt+60000);
    await act(id,'later',{seq:row.seq,on:false});
    assert.equal(w.info(id).later,undefined);
    await act(id,'later',{seq:row.seq,on:true});
    w.open();
    assert.equal(w.info(id).later.seq,row.seq);
    await send(id,'limit-second','换一件事');
    await w.idle(id);
    assert.equal(w.info(id).later,undefined);

    row=await last(id);
    const said=(await details(id)).messages.length;
    global.setTimeout=(run,ms,...rest)=>timer(run,ms===30000?20:ms,...rest);
    await act(id,'later',{seq:row.seq,on:true});
    w.setAgy({});
    Date.now=()=>clock()+3720000;
    await w.until(()=>!w.info(id).later);
    await w.idle(id);
    const {messages}=await details(id);
    assert.equal(messages.length,said+2);
    assert.equal(messages.at(-2).text,'继续');
    assert.equal(messages.at(-1).state,'done');
    await assert.rejects(act(id,'later',{seq:row.seq,on:true}),/只能重试最新/);
  }finally{
    Date.now=clock;global.setTimeout=timer;
    w.setAgy({});fs.writeFileSync(bin,original);
  }
});

test('Codex 只用本轮失败回执里的实际原因',async()=>{
  const {create}=w.load('shared/codex-chat.cjs');
  const session={hostId:'mac',sessionId:'fixture',runId:'run',nativeThreadId:'thread',
    live:true,source:'managed',runtime:{adapterId:'codex-app-server'}};
  let registered;
  const adapter=create({register:view=>{registered=view;return ()=>{}},
    getSession:()=>session,bindingFor:()=> 'binding',hasNativeWriter:()=>false,available:()=>true,
    submit:(_id,{clientRequestId})=>({clientRequestId,command:{id:'cmd',runId:'run'}})});
  adapter.start(session,'mac:11111111-1111-4111-8111-111111111111');
  const work=registered.turn({prompt:'检查接口',signal:new AbortController().signal,progress(){},clientRequestId:'input'});
  const expected=assert.rejects(work,{failure:'busy',message:'Codex 服务繁忙，稍后重试'});
  const event={type:'session.diagnostic',method:'turn/completed',source:'codex',hostId:'mac',
    runId:'run',sessionId:'fixture',turnId:'turn',
    data:{status:{type:'failed'},activeRuntimeChanged:true,error:{message:'API Error: 529 overloaded_error'}}};
  adapter.observe({...event,clientRequestId:'mio:other'});
  adapter.observe({...event,clientRequestId:'mio:input'});
  await expected;
});

test('Antigravity 的通用 ACP 错误码保留具体服务原因及额度重置时间',async()=>{
  const bin=path.join(w.home,'.local/bin/agy'),original=fs.readFileSync(bin,'utf8');
  fs.writeFileSync(bin,original.replace("if(method==='session/prompt'){",
    "if(method==='session/prompt'){\n    if(config.rpcError)return send({id,error:config.rpcError});"));
  try{
    for(const [error,kind,reason] of [
      [{code:-32000,message:'API Error: 529 overloaded_error'},'busy',/服务繁忙/],
      [{code:-32000,message:'RESOURCE_EXHAUSTED',data:{resetAt:'2027-01-01T12:30:00Z'}},'limit',/月\d+日 \d+:30 恢复/],
    ]){
      const {id}=await make('agy');
      w.setAgy({rpcError:error});
      await send(id,'failed','检查报告');
      await w.idle(id);
      const row=await last(id);
      assert.equal(row.failure,kind);
      assert.match(row.reason,reason);
    }
  }finally{
    w.setAgy({});
    fs.writeFileSync(bin,original);
  }
});

test('重试复用原来的文字、引用和附件，同一请求只发一次',async()=>{
  const {id}=await make('agy');
  const uploads=path.join(w.cwd,'.codex-remote-files/uploads');
  fs.mkdirSync(uploads,{recursive:true});
  const file=path.join(uploads,'check.txt');
  fs.writeFileSync(file,'附件内容');
  w.setAgy({exit:'session/new'});
  try{
    await send(id,'first','检查文件',{reference:'原引用',files:[{path:file,mime:'text/plain'}]});
    await w.idle(id);
    const row=await last(id);
    assert.deepEqual([row.state,row.retry],['failed','safe']);
    const before=w.sent('session/prompt').length;
    w.setAgy({});
    const retry=()=>act(id,'retry',{seq:row.seq,request:'retry-first',text:'不能覆盖'});
    await retry();
    await retry();
    await w.idle(id);
    const messages=(await details(id)).messages;
    assert.equal(messages.filter(row=>row.retry).length,0);
    const prompts=w.sent('session/prompt').slice(before);
    assert.equal(prompts.length,1);
    assert.match(JSON.stringify(prompts[0].params.prompt),/检查文件.*原引用.*附件内容/);
    assert.equal(messages.filter(row=>row.role==='user').at(-1).files[0].path,file);
    w.open();
    await retry();
    assert.equal(w.sent('session/prompt').length,before+1);
    await assert.rejects(act(id,'retry',{seq:row.seq,request:'new-request'}),
      {status:409,message:'只能重试最新一条失败或停止的回复'});
  }finally{w.setAgy({})}
});

test('失败后换了模型再重试，用新选的模型发原来的话',async()=>{
  const {id}=await make('agy');
  w.setAgy({exit:'session/new'});
  try{
    await send(id,'switch','检查文件',{model:'gemini-helium',effort:'low'});
    await w.idle(id);
    const {seq}=await last(id);
    w.setAgy({});
    await act(id,'retry',{seq,request:'switch-again',model:'gemini-helium',effort:'medium'});
    await w.idle(id);
    assert.deepEqual([w.info(id).model,w.info(id).effort],['gemini-helium','medium']);
    assert.equal((await details(id)).messages.filter(row=>row.role==='user').at(-1).text,'检查文件');
  }finally{w.setAgy({})}
});

test('已送出的轮次标为待确认，有排队消息时不能重试',async()=>{
  const {id}=await make('agy');
  w.setAgy({hang:'session/prompt'});
  try{
    const before=w.sent('session/prompt').length;
    await send(id,'stopped','检查文件');
    await w.until(()=>w.sent('session/prompt').length>before);
    const seq=w.info(id).turnSeq;
    await send(id,'waiting','下一条',{delivery:'next',seq});
    await assert.rejects(act(id,'retry',{seq,request:'early'}),{status:409});
    await act(id,'stop',{seq});
    await w.idle(id);
    assert.equal((await last(id)).retry,undefined);
    await assert.rejects(act(id,'retry',{seq,request:'queued'}),
      {status:409,message:'还有消息在排队，先处理队列再重试'});
    await act(id,'cancel-followup',{followup:'waiting',dismiss:true});
    assert.equal((await last(id)).retry,'unsure');
    w.setAgy({});
    await act(id,'retry',{seq,request:'allowed'});
    await w.idle(id);
    assert.equal(w.sent('session/prompt').length,before+2);
  }finally{w.setAgy({})}
});

test('重试直发只发给原收件人，答复回到原发起人',async()=>{
  const {id:sender}=await make('agy'),{id:recipient}=await make('agy');
  const member=await act(recipient,'member',{pinned:true,name:'收件人'});
  w.setAgy({exit:'session/new'});
  try{
    const sent=await act(sender,'direct',{to:[recipient],contacts:[member.contact],text:'核对接口'});
    await w.until(()=>w.info(recipient).state==='failed');
    const row=await last(recipient);
    assert.equal(row.retry,'safe');
    w.setAgy({});
    const before=w.sent('session/prompt').length;
    const retry=()=>act(recipient,'retry',{seq:row.seq,request:'direct-retry'});
    await retry();
    await retry();
    await w.until(()=>w.rounds.list().find(group=>group.id===sent.id)?.last.state==='done');
    const {groups:[group]}=w.rounds.change({op:'trail',key:sender},true);
    assert.deepEqual(group.rows.map(item=>[item.to,item.state]),[[recipient,'failed'],[recipient,'done']]);
    assert.equal(w.sent('session/prompt').length,before+1);
    w.open();
    await retry();
    assert.equal(w.sent('session/prompt').length,before+1);
  }finally{w.setAgy({})}
});

test('Claude 本轮只复用目录内的文件授权，命令和外链还要确认',async t=>{
  const outside=path.join(w.root,'other.txt'),link=path.join(w.cwd,'outside-link.txt');
  fs.writeFileSync(outside,'外部文件');
  fs.symlinkSync(outside,link);
  const edits=[
    ['Write',{file_path:path.join(w.cwd,'first.txt'),content:'一'}],
    ['Write',{file_path:path.join(w.cwd,'second.txt'),content:'二'}],
    ['Bash',{command:'pwd'}],
    ['Write',{file_path:link,content:'不改外部文件'}],
  ];
  const log=path.join(w.root,'approvals.jsonl');
  claude(`
    const edits=${JSON.stringify(edits)},log=${JSON.stringify(log)};
    let i=0;
    const next=()=>{
      const [tool_name,input]=edits[i];
      console.log(JSON.stringify({type:'control_request',request_id:String(i),request:{subtype:'can_use_tool',tool_name,input}}));
    };
    require('readline').createInterface({input:process.stdin}).on('line',line=>{
      const row=JSON.parse(line);
      if(row.type==='control_request')return;
      if(row.type==='user'){i=0;return next()}
      require('fs').appendFileSync(log,JSON.stringify(row.response.response.behavior)+'\\n');
      if(++i<edits.length)return next();
      console.log(JSON.stringify({type:'result',subtype:'success',result:'完成'}));
    });
  `);
  const {id}=await make('claude');
  t.after(async()=>{
    const seq=w.info(id).turnSeq;
    if(seq){await act(id,'stop',{seq});await w.idle(id)}
  });
  await send(id,'edit','修改项目文件');
  const first=await pending(id);
  assert.equal((await details(id)).item.pending.turnScope,true);
  await act(id,'answer',{ask:first.id,allow:true,scope:'turn'});
  const command=await w.until(()=>{
    const ask=w.info(id).pending;
    return ask?.id!==first.id&&ask;
  });
  assert.match(command.label,/Bash/);
  assert.equal(command.turnScope,undefined);
  await assert.rejects(act(id,'answer',{ask:command.id,allow:true,scope:'turn'}),{status:409});
  await act(id,'answer',{ask:command.id,allow:false});
  const linked=await w.until(()=>{
    const ask=w.info(id).pending;
    return ask?.id!==command.id&&ask;
  });
  assert.equal(linked.turnScope,undefined);
  await act(id,'answer',{ask:linked.id,allow:false});
  await w.idle(id);
  assert.deepEqual(fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse),['allow','allow','deny','deny']);
  await send(id,'next','新的一轮');
  const next=await pending(id);
  assert.equal(next.turnScope,true);
  fs.symlinkSync(outside,edits[0][1].file_path);
  assert.equal((await details(id)).item.pending.turnScope,undefined);
  await assert.rejects(act(id,'answer',{ask:next.id,allow:true,scope:'turn'}),{status:409});
  await act(id,'stop',{seq:w.info(id).turnSeq});
  assert.equal((await w.idle(id)).state,'stopped');
});
