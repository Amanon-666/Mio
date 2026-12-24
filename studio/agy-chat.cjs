'use strict';
// One official ACP worker per turn. Resume the CLI conversation without
// replaying its transcript or sharing another window's MCP environment.
const {spawn,execFile}=require('node:child_process');
const {createInterface}=require('node:readline');
const {readFile,stat}=require('node:fs/promises');

const {pathToFileURL}=require('node:url');
const {promisify}=require('node:util');
const changes=require('./turn-changes.cjs');

const suffix=/-(none|low|medium|high|xhigh|max)$/;
function prefix(spec){
  if(spec.args.some(arg=>arg==='--settings'||arg.startsWith('--settings=')))
    throw Error('Antigravity 的 ACP 接口不支持自选启动文件。请沿用原生配置，或在终端打开。');
  return spec.args.filter(arg=>arg!=='--no-server');
}

// Explicit refresh only. The CLI lists one slug per effort variant.
async function models(spec){
  const args=[...prefix(spec),'--no-server','models'];
  let stdout;
  try{
    ({stdout}=await promisify(execFile)(spec.file,args,{env:spec.env,cwd:spec.env.HOME,timeout:15000}));
  }catch{
    throw Error('无法获取 Antigravity 模型，请检查所选登录和 agy 版本。');
  }
  const groups=new Map();
  for(const line of stdout.split(/\r?\n/)){
    const row=line.trim().match(/^([\w.-]+)(?:\t+| {2,})(.+)$/);
    if(!row)continue;
    const [,slug,label]=row;
    const effort=slug.match(suffix)?.[1],id=slug.replace(suffix,'');
    if(!groups.has(id))groups.set(id,{id,resolvedModel:id,
      name:effort?label.replace(/\s*\((None|Low|Medium|High|XHigh|Extra|Max)\)$/i,''):label,efforts:[]});
    if(effort)groups.get(id).efforts.push(effort);
  }
  if(!groups.size)throw Error('Antigravity 未列出可用模型，请检查所选登录。');
  return [...groups.values()];
}

async function configure(call,sessionId,options,model,effort){
  const get=id=>options.find(o=>o.id===id);
  const values=id=>get(id)?.options.flatMap(o=>o.options||o).map(o=>o.value)||[];
  async function set(configId,value){
    if(get(configId)?.currentValue===value)return;
    options=(await call('session/set_config_option',{sessionId,configId,value})).configOptions;
    if(get(configId)?.currentValue!==value)throw Error('Antigravity 未应用所选模型或思考强度。');
  }
  const current=get('model')?.currentValue;
  if(!model&&!effort)return current;
  const base=(model||current||'').replace(suffix,'');
  const level=effort||model?.match(suffix)?.[1];
  const available=values('model');
  if(available.includes(base)){
    await set('model',base);
    // The model change can replace the entire thought-level roster.
    if(level){
      const selected=values('thought_level').find(v=>v===level||(level==='xhigh'&&v==='extra'));
      if(!selected)throw Error('当前 Antigravity 模型不支持所选思考强度。');
      await set('thought_level',selected);
    }
  }else{
    const variants=available.filter(v=>v.replace(suffix,'')===base);
    if(!level&&variants.length>1&&!variants.includes(current))
      throw Error('此 Antigravity 模型要求指定思考强度，请选择后重试。');
    const id=level?base+'-'+level:variants.includes(current)?current:variants[0];
    if(!variants.includes(id))throw Error('所选模型或思考强度不可用，请刷新 Antigravity 模型。');
    await set('model',id);
  }
  return get('model').currentValue;
}

async function content(text,attachments,signal){
  const prompt=text?[{type:'text',text}]:[];
  let total=0;
  for(const {path,mime} of attachments){
    const {size}=await stat(path);
    total+=size;
    if(size>20*1024*1024||total>30*1024*1024)
      throw Error('Antigravity 单个附件限 20 MiB，每条消息合计限 30 MiB。');
    const bytes=await readFile(path,{signal});
    const type=mime.split('/')[0];
    if(type==='image'||type==='audio'){
      prompt.push({type,mimeType:mime,data:bytes.toString('base64')});
    }else{
      const resource={uri:pathToFileURL(path).href,mimeType:mime};
      if(type==='text'||mime==='application/json')resource.text=bytes.toString('utf8');
      else resource.blob=bytes.toString('base64');
      prompt.push({type:'resource',resource});
    }
  }
  return prompt;
}

function rpcError({code,message}){
  if(code===-32000)return Error('请先在所选 Antigravity 登录中完成授权。');
  if(code===-32002)return Error('当前登录下找不到这段 Antigravity CLI 对话，请核对账号。');
  if(/quota|rate limit|resource.exhausted/i.test(message))return Error('Antigravity 额度不足或请求过于频繁，请稍后重试。');
  return Error('Antigravity 未完成请求（ACP '+code+'）。请在终端检查登录、模型和项目权限。');
}

const actions={read:'读取文件',edit:'编辑文件',delete:'删除文件',move:'移动文件',
  search:'搜索',execute:'运行命令',fetch:'访问网页',switch_mode:'切换模式'};

function summary({kind,locations,title,rawInput},toolLabel){
  const tool=title?.match(/\bmcp_mio_team_mio_(state|peers|find|files|file_label|share|create|ask|wait)\b/)?.[1];
  if(tool)return {state:'查看进度',peers:'查看项目成员',find:'查找往来',files:'查找文件',file_label:'更新文件标签',
    share:'共享资料',create:'创建协作对话',ask:'联系项目成员',wait:'等待回复'}[tool];
  if(kind==='execute')return toolLabel(actions.execute,rawInput?.CommandLine);
  const file=['read','edit','delete','move','search'].includes(kind)&&locations?.[0]?.path;
  return toolLabel(actions[kind]||'调用 Antigravity 工具',file);
}

async function run({spec,cwd,sessionId,model,effort,fullAccess,text,attachments=[],signal,emit,ask,observed,toolLabel}){
  signal.throwIfAborted();
  const args=[...prefix(spec),'acp','--process-per-session'];
  const prompt=await content(text,attachments,signal);
  signal.throwIfAborted();
  const child=spawn(spec.file,args,{cwd,env:spec.env,stdio:['pipe','pipe','ignore']});
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  const waiting=new Set(),tools=new Map(),followups=new Map();
  let seq=0,pending,active=false,answer='',disconnected=false,drain;
  const send=msg=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...msg})+'\n');
  // A second session/prompt steers the active turn. Its reply must never
  // resolve the original prompt, even if the two arrive out of order.
  function supplement(id,prompt){
    if(!active||signal.aborted||!child.stdin.writable||child.exitCode!=null||child.signalCode)return false;
    followups.set(++seq,id);
    send({id:seq,method:'session/prompt',params:{sessionId,prompt}});
    return true; // A stream write returning false still buffered the request.
  }
  function stopSteering(){
    if(!active)return;
    active=false;
    emit({type:'steer'});
  }
  function call(method,params){
    signal.throwIfAborted();
    return new Promise((resolve,reject)=>{
      pending={id:++seq,resolve,reject};
      send({id:seq,method,params});
    });
  }
  function reply(id,choice){
    const outcome=choice?{outcome:'selected',optionId:choice.optionId}:{outcome:'cancelled'};
    send({id,result:{outcome}});
  }
  function abort(){
    if(active)send({method:'session/cancel',params:{sessionId}});
    stopSteering();
    for(const id of waiting)reply(id);
    waiting.clear();
    pending?.reject(signal.reason);
  }
  async function permission(id,{toolCall,options,sessionId:target}){
    const once=options.find(o=>o.kind==='allow_once');
    if(!active||target!==sessionId||!once||toolCall.toolCallId.startsWith('interaction_'))return reply(id);
    // ACP may refer to a previous tool_call with only its ID.
    const op={...tools.get(toolCall.toolCallId),...toolCall};
    observed();
    const label='Antigravity · '+summary(op,toolLabel);
    const detail=[op.title,op.rawInput?.CommandLine,...(op.locations||[]).map(l=>l.path)].filter(Boolean).join('\n');
    waiting.add(id);
    const allow=fullAccess===true||await ask({label,detail});
    if(waiting.delete(id))reply(id,allow===true?once:options.find(o=>o.kind==='reject_once'));
  }
  function update({sessionId:target,update:u}){
    if(!active||target!==sessionId)return;
    observed();
    if(u.sessionUpdate==='usage_update'){
      const used=Number.isSafeInteger(u.used)&&u.used>=0?u.used:undefined;
      const size=Number.isSafeInteger(u.size)&&u.size>0?u.size:undefined;
      if(used!==undefined||size)emit({type:'context',model,used,window:size});
    }else if(u.sessionUpdate==='compaction_update'){
      emit({type:'context',reset:true});
    }else if(u.sessionUpdate==='config_option_update'){
      const next=u.configOptions.find(o=>o.id==='model')?.currentValue;
      if(next&&next!==model){
        model=next;
        emit({type:'context',model,reset:true});
      }
    }else if(u.sessionUpdate==='agent_message_chunk'&&u.content.type==='text'){
      answer+=u.content.text;
      emit({type:'delta',text:u.content.text});
    }else if(u.sessionUpdate==='agent_thought_chunk'&&u.content.type==='text'){
      emit({type:'thought',text:u.content.text});
    }else if(u.sessionUpdate==='tool_call'||u.sessionUpdate==='tool_call_update'){
      const previous=tools.get(u.toolCallId);
      const call={...previous,...u};
      const done=call.status==='completed'||call.status==='failed';
      if(done)tools.delete(u.toolCallId);
      else tools.set(u.toolCallId,call);
      if(call.kind==='think'){
        if(done)emit({type:'thought-end'});
        else if(call.status!=='pending')emit({type:'thought'});
        return;
      }
      const text=summary(call,toolLabel);
      if(!previous&&(u.sessionUpdate==='tool_call'||!done))emit({type:'progress',text,operation:true});
      else if(!done&&text!==summary(previous,toolLabel))emit({type:'tool-phase',text});
      if(call.status==='completed'){
        if(call.kind==='read'){
          const files=new Set((call.locations||[]).map(l=>l.path));
          let index=0;
          for(const path of files)emit({type:'read',tool:call.toolCallId+':'+index++,path});
        }
        for(const item of call.content||[]){
          if(item.type!=='diff')continue;
          const change=changes.acpCompleted(cwd,item);
          if(change)emit({type:'change',tool:call.toolCallId,...change});
        }
      }
      if(done&&(previous||u.sessionUpdate==='tool_call')){
        const other=[...tools.values()].findLast(t=>t.kind!=='think');
        emit({type:'tool-end',text:other&&summary(other,toolLabel)});
      }
    }
  }
  function fail(error){
    disconnected=true;
    stopSteering();
    pending?.reject(error);
    drain?.();
  }
  child.once('error',fail);
  child.stdin.on('error',fail);
  child.once('close',()=>fail(Error('Antigravity 连接已关闭，本轮未完成。')));
  lines.on('line',line=>{
    let msg;
    try{msg=JSON.parse(line)}catch{return fail(Error('Antigravity 返回了无法解析的 ACP 消息。'))}
    try{
      if(msg.method==='session/update')update(msg.params);
      else if(msg.method==='session/request_permission')permission(msg.id,msg.params).catch(fail);
      else if(msg.method&&msg.id!=null)send({id:msg.id,error:{code:-32601,message:'Method not found'}});
      else if(!msg.method&&followups.has(msg.id)){
        observed();
        const id=followups.get(msg.id);
        followups.delete(msg.id);
        if(msg.error)emit({type:'followup',id,state:'failed',reason:rpcError(msg.error).message});
        else emit({type:'followup',id,state:msg.result?.stopReason==='end_turn'?'accepted':'unknown'});
        if(!followups.size)drain?.();
      }else if(msg.id===pending?.id&&!msg.method){
        observed();
        stopSteering();
        if(msg.error)pending.reject(rpcError(msg.error));
        else pending.resolve(msg.result);
      }
    }catch(e){fail(e)}
  });
  signal.addEventListener('abort',abort,{once:true});
  try{
    const init=await call('initialize',{protocolVersion:1,clientCapabilities:{},clientInfo:{name:'Mio',version:'1'}});
    if(init.protocolVersion!==1)throw Error('Antigravity ACP 协议版本不兼容。');
    if(sessionId&&!init.agentCapabilities.sessionCapabilities?.resume)
      throw Error('此版本的 Antigravity 不支持直接续聊，请更新 agy。');
    const params={cwd,mcpServers:[]};
    const session=sessionId?await call('session/resume',{...params,sessionId}):await call('session/new',params);
    sessionId=sessionId||session.sessionId;
    model=await configure(call,sessionId,session.configOptions||[],model,effort);
    emit({type:'session',sessionId,model});
    active=true;
    const turn=call('session/prompt',{sessionId,prompt});
    emit({type:'steer',send:supplement});
    const result=await turn;
    // ACP v1 defines the context window above, but gives no turn scope to
    // this optional accounting extension. Keep it only on the message.
    if(result.usage)emit({type:'usage',input:result.usage.inputTokens,output:result.usage.outputTokens,raw:true});
    if(result.stopReason==='cancelled')throw new DOMException('已停止','AbortError');
    if(result.stopReason!=='end_turn')throw Error('Antigravity 本轮未完成（'+result.stopReason+'）。');
    return {text:answer,sessionId,model};
  }finally{
    stopSteering();
    signal.removeEventListener('abort',abort);
    waiting.clear();
    // A late receipt can still arrive during the worker's existing EOF grace period.
    const receipts=followups.size&&!disconnected&&!signal.aborted&&new Promise(resolve=>{drain=resolve});
    const timer=setTimeout(()=>{child.kill();drain?.()},2000);
    timer.unref();
    child.once('close',()=>clearTimeout(timer));
    child.stdin.end();
    if(receipts)await receipts;
    lines.close();
    for(const id of followups.values())emit({type:'followup',id,state:'unknown'});
  }
}

run.content=content;
run.models=models;
module.exports=run;
