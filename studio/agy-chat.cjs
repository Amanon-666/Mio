'use strict';
const {providerError}=require('../../shared/turn-outcome.cjs');
// One official ACP worker per turn. Resume the CLI conversation without
// replaying its transcript or sharing another window's MCP environment.
const {spawn,execFile}=require('node:child_process');
const {createInterface}=require('node:readline');
const {readFile,stat}=require('node:fs/promises');

const {pathToFileURL}=require('node:url');
const {promisify}=require('node:util');
const changes=require('./turn-changes.cjs');
const {teamTool,toolFailure}=require('./turn-activity.cjs');
const {acpServers}=require('../../shared/team-launch.cjs');

const createdPath=Symbol('createdPath');
const listed=Symbol('listed');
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
  if(code===-32000)return providerError('auth','请先在所选 Antigravity 登录中完成授权。');
  if(code===-32002)return providerError('session','当前登录下找不到这段 Antigravity CLI 对话，请核对账号。');
  if(/context[_ ](?:length[_ ]exceeded|window.*full)|input token count.*exceeds/i.test(message))return providerError('context','Antigravity 上下文已满。请把任务和结果文件带到新对话继续。');
  if(/quota|rate limit|resource.exhausted/i.test(message))return providerError('quota','Antigravity 额度不足或请求过于频繁，请稍后重试。');
  return providerError('provider','Antigravity 未完成请求（ACP '+code+'）。请在终端检查登录、模型和项目权限。');
}

const actions={read:'读取文件',edit:'编辑文件',delete:'删除文件',move:'移动文件',
  search:'搜索',execute:'运行命令',fetch:'访问网页',switch_mode:'切换模式'};

function summary({kind,locations,rawInput,name},toolLabel,command){
  if(name==='ask_question')return '询问你的选择';
  if(name==='update_steps')return '更新工作计划';
  if(name==='write_file')return toolLabel('写入文件',rawInput?.Path||locations?.[0]?.path);
  if(name==='list_dir')return toolLabel('查看目录',rawInput?.DirectoryPath);
  if(name==='grep_search'||name==='find_by_name')return '搜索文件';
  if(name==='run_subagent')return '调用子助手';
  if(kind==='execute')return toolLabel(actions.execute,command);
  const file=['read','edit','delete','move','search'].includes(kind)&&locations?.[0]?.path;
  return toolLabel(actions[kind]||'调用 Antigravity 工具',file||rawInput?.Path);
}
function operation(call,toolLabel){
  const {name,title,rawInput,kind}=call;
  const command=rawInput?.CommandLine??rawInput?.command_line??rawInput?.commandLine??rawInput?.command;
  // ACP also uses execute for MCP. An actual command takes precedence, and
  // a title must identify the entire call, not just mention a tool name.
  if(command==null){
    const tool=name&&name!=='call_mcp_tool'?name:/^(?:MCP Tool |mcp_)/.test(title)?title:'';
    const team=rawInput?.ServerName!==undefined?
      rawInput.ServerName==='mio_team'&&teamTool(rawInput.ToolName,rawInput.Arguments):
      teamTool(tool,rawInput);
    if(team)return team;
  }
  const action=name==='run_subagent'?'agent':name==='ask_question'?'input':kind;
  return {text:summary(call,toolLabel,command),action};
}

// AGY's turnUsage counts cache reads separately from uncached input.
// Keep the provider's reply, command line and file contents out of the trace.
function turnUsage(usage){
  if(!usage)return;
  const {inputTokens,outputTokens,cachedReadTokens,cachedWriteTokens,thoughtTokens}=usage;
  const count=n=>Number.isSafeInteger(n)&&n>=0;
  if(!count(inputTokens)||!count(outputTokens))return;
  const read=count(cachedReadTokens)?cachedReadTokens:undefined;
  return {type:'usage',input:inputTokens+(read||0)+(count(cachedWriteTokens)?cachedWriteTokens:0),
    cached:read,output:outputTokens,thoughtTokens:count(thoughtTokens)?thoughtTokens:undefined};
}
function outcome(call){
  const text=call.content?.find(c=>c.type==='content'&&c.content?.type==='text')?.content.text||'';
  const code=call.rawOutput?.exitCode??call.rawOutput?.exit_code;
  if(Number.isInteger(code))return {status:code===0&&call.status!=='failed'?'completed':'failed',detail:'退出码 '+code};
  if(call.status==='failed')return {status:'failed',detail:toolFailure(text)};
  const lines=call.kind==='read'&&/^Showing lines (\d+)-(\d+) of (\d+)/i.exec(text);
  if(lines)return {status:'completed',detail:lines[1]==='1'&&lines[2]===lines[3]?
    lines[3]+' 行':'第 '+lines[1]+'–'+lines[2]+' 行，共 '+lines[3]+' 行'};
  return {status:'completed'};
}
function plan(entries){
  return entries.map(({title,content,status})=>({content:content||title,
    status:status==='completed'||status==='done'?'completed':status==='in_progress'?'in_progress':'pending'
  })).filter(e=>typeof e.content==='string'&&e.content.trim());
}

async function run({spec,cwd,sessionId,model,effort,fullAccess,text,attachments=[],signal,emit,ask,observed,toolLabel}){
  signal.throwIfAborted();
  const args=[...prefix(spec),'acp','--process-per-session'];
  const prompt=await content(text,attachments,signal);
  signal.throwIfAborted();
  const child=spawn(spec.file,args,{cwd,env:spec.env,stdio:['pipe','pipe','pipe']});
  // The CLI may exit before it can return an ACP error. Recognize startup
  // failures without recording stderr, which can contain private arguments.
  let rejectedFlags=false;
  child.stderr.setEncoding('utf8');
  child.stderr.on('data',chunk=>{
    if(/flags? provided but not defined|unknown (?:option|flag)/i.test(chunk))rejectedFlags=true;
  });
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  const waiting=new Set(),tools=new Map(),finished=new Set(),followups=new Map();
  let seq=0,pending,active=false,answer='',messageId,turnMeter,disconnected=false,drain;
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
  // Helium supplies a schema with stable option values and a separate
  // write-in key. Send those values back, never the localized button text.
  async function question(id,{sessionId:target,mode,requestedSchema}){
    const cancel=()=>send({id,result:{action:'cancel'}});
    const fields=requestedSchema?.properties;
    if(!active||target!==sessionId||mode!=='form'||!fields)return cancel();
    const items=Object.entries(fields).filter(([key])=>!key.endsWith('_other'));
    const questions=items.map(([key,q])=>{
      const multiple=q.type==='array';
      const options=multiple?q.items?.anyOf:q.oneOf;
      const other=fields[key+'_other']?.type==='string';
      return {title:q.title,multiple,other,options:(options||[]).map(o=>({label:o.title,description:o.description}))};
    });
    if(!questions.length||questions.some(q=>!q.title||!q.options.length||q.options.some(o=>!o.label)))return cancel();
    const answers=await ask({label:'Antigravity 想问你',questions});
    if(!active)return;
    if(!answers)return cancel();
    const content={};
    items.forEach(([key,q],i)=>{
      const {choices,text}=answers[i];
      if(choices.length)content[key]=questions[i].multiple?
        choices.map(n=>q.items.anyOf[n].const):q.oneOf[choices[0]].const;
      if(text)content[key+'_other']=text;
    });
    send({id,result:{action:'accept',content}});
  }
  async function permission(id,{toolCall,options,sessionId:target}){
    const once=options.find(o=>o.kind==='allow_once');
    if(!active||target!==sessionId)return reply(id);
    if(toolCall.toolCallId.startsWith('interaction_')){
      const questions=[{title:toolCall.title||'请选择',options:options.map(o=>({label:o.name}))}];
      const answers=await ask({label:'Antigravity 想问你',questions});
      if(active)reply(id,answers&&options[answers[0].choices[0]]);
      return;
    }
    if(!once)return reply(id);
    // ACP may refer to a previous tool_call with only its ID.
    const op={...tools.get(toolCall.toolCallId),...toolCall};
    observed();
    const action=operation(op,toolLabel);
    const label='Antigravity · '+action.text;
    const detail=action.detail??[op.title,op.rawInput?.CommandLine,...(op.locations||[]).map(l=>l.path)].filter(Boolean).join('\n');
    waiting.add(id);
    const allow=fullAccess===true||await ask({label,detail});
    if(waiting.delete(id))reply(id,allow===true?once:options.find(o=>o.kind==='reject_once'));
  }
  function update({sessionId:target,update:u}){
    if(!active||target!==sessionId)return;
    observed();
    if(u.sessionUpdate==='usage_update'){
      const usage=turnUsage(u._meta?.antigravity?.turnUsage);
      if(usage){turnMeter=usage;emit(usage)}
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
      const split=messageId&&u.messageId&&u.messageId!==messageId;
      const text=split&&answer&&!/\n\s*\n$/.test(answer)&&!u.content.text.startsWith('\n')?'\n\n'+u.content.text:u.content.text;
      messageId=u.messageId||messageId;
      answer+=text;
      emit({type:'delta',text});
    }else if(u.sessionUpdate==='plan'){
      emit({type:'plan',entries:plan(u.entries)});
    }else if(u.sessionUpdate==='plan_removed'){
      emit({type:'plan',entries:[]});
    }else if(u.sessionUpdate==='agent_thought_chunk'&&u.content.type==='text'){
      emit({type:'thought',text:u.content.text});
    }else if(u.sessionUpdate==='tool_call'||u.sessionUpdate==='tool_call_update'){
      // A repeated terminal update is not a second operation or file receipt.
      if(finished.has(u.toolCallId))return;
      const previous=tools.get(u.toolCallId);
      const call={...previous,...u};
      const done=call.status==='completed'||call.status==='failed';
      if(done){finished.add(u.toolCallId);tools.delete(u.toolCallId)}
      else tools.set(u.toolCallId,call);
      // Plan arguments can arrive with the last patch. A successful update
      // owns a plan, a rejected update owns one failed tool card.
      if(call.name==='update_steps'){
        if(!done)return;
        if(call.status==='completed'&&Array.isArray(call.rawInput?.steps)){
          emit({type:'plan',entries:plan(call.rawInput.steps)});
          if(!call[listed])return;
        }
      }
      // On new files AGY can omit oldText altogether. Only a verified
      // missing path before the write is evidence of creation.
      if(!previous&&!done&&call.kind==='edit'){
        const file=call.locations?.[0]?.path||call.rawInput?.Path;
        if(file&&changes.missing(cwd,file))call[createdPath]=file;
      }
      if(call.kind==='think'){
        if(done)emit({type:'thought-end'});
        else if(call.status!=='pending')emit({type:'thought'});
        return;
      }
      const {text,action}=operation(call,toolLabel);
      const tool=u.toolCallId;
      if(!call[listed]){
        call[listed]=true;
        emit({type:'progress',tool,text,operation:true,action});
      }else if(!done&&text!==operation(previous,toolLabel).text)emit({type:'tool-phase',tool,text,action});
      if(done)emit({type:'tool-result',tool,label:text,action,...outcome(call)});
      if(call.status==='completed'){
        if(call.kind==='read'){
          const files=new Set((call.locations||[]).map(l=>l.path));
          let index=0;
          for(const path of files)emit({type:'read',tool:call.toolCallId+':'+index++,path});
        }
        for(const item of call.content||[]){
          if(item.type!=='diff')continue;
          const change=changes.acpCompleted(cwd,item.oldText===undefined&&item.path===call[createdPath]?
            {...item,oldText:null}:item);
          if(change)emit({type:'change',tool:call.toolCallId,...change});
        }
      }
      if(done){
        const other=[...tools.values()].findLast(t=>t.kind!=='think'&&t.name!=='update_steps');
        emit({type:'tool-end',text:other&&operation(other,toolLabel).text});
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
  child.once('close',()=>fail(rejectedFlags?
    providerError('launch','Antigravity 不支持当前启动参数。请检查启动配置和 agy 版本。'):
    providerError('network','Antigravity 连接已关闭。请先在原对话核对已完成的操作。')));
  lines.on('line',line=>{
    let msg;
    try{msg=JSON.parse(line)}catch{return fail(Error('Antigravity 返回了无法解析的 ACP 消息。'))}
    try{
      if(msg.method==='session/update')update(msg.params);
      else if(msg.method==='elicitation/create')question(msg.id,msg.params).catch(fail);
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
    const init=await call('initialize',{protocolVersion:1,clientCapabilities:{elicitation:{form:{}}},clientInfo:{name:'Mio',version:'1'}});
    if(init.protocolVersion!==1)throw Error('Antigravity ACP 协议版本不兼容。');
    if(sessionId&&!init.agentCapabilities.sessionCapabilities?.resume)
      throw Error('此版本的 Antigravity 不支持直接续聊，请更新 agy。');
    const params={cwd,mcpServers:acpServers(spec.env)};
    const session=sessionId?await call('session/resume',{...params,sessionId}):await call('session/new',params);
    sessionId=sessionId||session.sessionId;
    model=await configure(call,sessionId,session.configOptions||[],model,effort);
    emit({type:'session',sessionId,model});
    active=true;
    const turn=call('session/prompt',{sessionId,prompt});
    emit({type:'steer',send:supplement});
    const result=await turn;
    // Older clients have only an unscoped final usage report.
    if(!turnMeter&&result.usage)emit({type:'usage',input:result.usage.inputTokens,output:result.usage.outputTokens,raw:true});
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
