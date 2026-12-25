'use strict';
const {providerError}=require('../../shared/turn-outcome.cjs');
const {spawn,execFile}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {readFile,open}=require('node:fs/promises');
const {constants}=require('node:fs');
const {createInterface}=require('node:readline');
const {basename}=require('node:path');
const {prepareMcp}=require('../../shared/team-launch.cjs');
const {claudeTokens,claudeWindow}=require('../../shared/providers.cjs');
const changes=require('./turn-changes.cjs');
const {teamTool,toolFailure}=require('./turn-activity.cjs');
const protocol=['--print','--verbose','--input-format','stream-json','--output-format','stream-json'];
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

// Native history previews omit tool calls, errors and interrupted prompts.
// A preview's last text is not by itself a safe --resume-session-at cursor.
async function latestReply(file,thread){
  const log=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const {size}=await log.stat();
    const buf=Buffer.alloc(Math.min(size,512*1024));
    await log.read(buf,0,buf.length,size-buf.length);
    const lines=buf.toString().trimEnd().split('\n');
    if(size>buf.length)lines.shift();
    for(const line of lines.reverse()){
      let row;
      try{row=JSON.parse(line)}catch{return}
      if(row.sessionId!==thread||row.isSidechain||!['user','assistant'].includes(row.type))continue;
      if(row.type==='assistant'&&!row.isApiErrorMessage&&row.message?.stop_reason==='end_turn'&&uuid.test(row.uuid))
        return row.uuid;
      return;
    }
  }finally{await log.close()}
}

// The SDK handshake lists model aliases and effort levels for this login.
// Never send a user message, start MCP servers, or keep a discovery session.
async function models(spec,model,cwd){
  const args=[...spec.args,...protocol,'--no-session-persistence','--strict-mcp-config','--tools','','--disable-slash-commands'];
  // initialize otherwise lists aliases only, even when the open thread
  // is pinned to a newer version. No --resume or user input is needed.
  if(model)args.push('--model',model);
  const stdout=await new Promise((resolve,reject)=>{
    const child=execFile(spec.file,args,{env:spec.env,cwd:cwd||spec.env.HOME,timeout:15000},(err,out,stderr)=>{
      if(err)reject(failure(stderr,'无法读取 Claude 模型，请检查所选登录和 Claude Code 版本。'));
      else resolve(out);
    });
    child.stdin.on('error',e=>{if(e.code!=='EPIPE')reject(e)});
    // The same login can use different effort levels per project or model.
    // Read only the applied model and effort. Settings and credentials never
    // leave this process or enter the model cache.
    child.stdin.end(['initialize','get_settings'].map(subtype=>
      JSON.stringify({type:'control_request',request_id:subtype,request:{subtype}})+'\n').join(''));
  });
  const replies=stdout.split(/\r?\n/).filter(Boolean).map(JSON.parse)
    .filter(row=>row.type==='control_response').map(row=>row.response);
  const list=replies.find(r=>r.request_id==='initialize')?.response?.models;
  if(!list)throw Error('Claude Code 没有返回模型列表，请检查 CLI 版本。');
  const applied=replies.find(r=>r.request_id==='get_settings')?.response?.applied;
  const current=applied?.model||model||list.find(m=>m.value==='default')?.resolvedModel;
  const choices=list.filter(m=>m.value!=='default');
  const matches=m=>m.value===current||m.resolvedModel===current;
  if(current&&!choices.some(matches)){
    const row=list.find(m=>m.resolvedModel===current);
    if(row)choices.unshift({...row,value:current,displayName:current});
  }
  const models=choices.map(m=>({id:m.value,name:m.displayName,resolvedModel:m.resolvedModel||'',
    efforts:m.supportsEffort===false?[]:m.supportedEffortLevels||[]}));
  return {models,appliedModel:current,appliedEffort:applied?.effort};
}

async function content(text,attachments,signal){
  const blocks=text?[{type:'text',text}]:[];
  for(const {path,mime,name} of attachments){
    if(/^image\/(png|jpeg|gif|webp)$/.test(mime)||mime==='application/pdf'){
      const data=await readFile(path,{encoding:'base64',signal});
      blocks.push({type:mime==='application/pdf'?'document':'image',source:{type:'base64',media_type:mime,data}});
    }else{
      // Leave local files to Claude's Read tool and its normal access rules.
      blocks.push({type:'text',text:'附件 '+name+'\n'+path});
    }
  }
  return blocks;
}

const actions={Read:'read',Write:'edit',Edit:'edit',NotebookEdit:'edit',Bash:'execute',Grep:'search',Glob:'search',
  WebSearch:'search',WebFetch:'fetch',Agent:'agent',Task:'agent',AskUserQuestion:'input'};
function toolSummary({name,input},toolLabel){
  const action={Read:'读取文件',Write:'写入文件',Edit:'编辑文件',NotebookEdit:'编辑笔记本'}[name];
  if(action)return toolLabel(action,input?.file_path||input?.notebook_path);
  if(name==='Bash')return toolLabel('运行命令',input?.command);
  if(name==='Grep'||name==='Glob')return toolLabel(name==='Grep'?'搜索内容':'查找文件',input?.path);
  return ({AskUserQuestion:'询问你的选择',TaskCreate:'创建任务',TaskUpdate:'更新任务',TaskList:'查看任务清单',WebSearch:'搜索网页',WebFetch:'读取网页',Agent:'调用子助手',Task:'启动子任务',TodoWrite:'更新任务清单',
    mcp__codex__codex:'调用 Codex',mcp__codex__codex_reply:'继续调用 Codex',mcp__codex__codex_job:'查看 Codex 进度'})[name]||'调用 Claude 工具';
}
function operation(block,toolLabel){
  return teamTool(block.name,block.input)||{text:toolSummary(block,toolLabel),action:actions[block.name]||'other'};
}

// Work handed on inside this turn, outside Mio's own member calls.
function helper({id,name,input}){
  const title=text=>typeof text==='string'&&text.split('\n').find(line=>line.trim())?.trim().slice(0,90);
  if(name==='Agent'||name==='Task')return {id,provider:'claude',name:'子助手',title:title(input?.description)||'子助手'};
  if(name==='mcp__codex__codex'||name==='mcp__codex__codex_reply')return {id,provider:'codex',name:'Codex',title:'Codex'};
}

// codex_mcp returns a text receipt or an MCP task. A successful job
// lookup alone says nothing about whether the underlying request succeeded.
function codexReceipt(block,row,checking){
  const text=(typeof block.content==='string'?block.content:
    (block.content||[]).map(part=>part.text||'').join('\n')).trim();
  let data=row.mcp_meta?.structuredContent||row.tool_use_result?.structuredContent;
  if(!data&&text.startsWith('{')){
    try{data=JSON.parse(text)}catch{return {state:'unknown'}}
  }
  data??=row.tool_use_result;
  const status=data?.status;
  if(status==='cancelled'||/^Codex 任务已停止/.test(text))return {state:'stopped'};
  if(status==='failed'||data?.result?.isError||/^Codex (?:错误|桥接异常)[:：]/.test(text))return {state:'failed'};
  if(block.is_error||data?.isError)return {state:checking?'unknown':'failed'};
  if(status==='completed'||/^\[thread_id:\s*[^\]]+\]\s*\(cwd:/.test(text))return {state:'done'};
  const job=data?.job_id||data?.taskId||text.match(/(?:^|。|\s)job_id\s*[:：]\s*([\w-]+)/)?.[1];
  if(status==='working'||status==='running'||status==='queued'||(!status&&job)||
      /^(?:Codex 任务仍在运行|已请求停止该任务)/.test(text))return {state:'working',job};
  return {state:'unknown'};
}

function retry({attempt,max_retries,retry_delay_ms,error_status}){
  const details={};
  if(Number.isSafeInteger(attempt)&&attempt>0)details.attempt=attempt;
  if(Number.isSafeInteger(max_retries)&&max_retries>0)details.maxRetries=max_retries;
  if(Number.isFinite(retry_delay_ms)&&retry_delay_ms>=0)details.retryDelayMs=retry_delay_ms;
  if(Number.isInteger(error_status)&&error_status>=100&&error_status<600)details.errorStatus=error_status;
  let text='正在重试';
  if(details.attempt)text+=details.maxRetries?' · '+attempt+'/'+max_retries:' · 第 '+attempt+' 次';
  return {type:'retry',text,details};
}

function failure(message,otherwise='Claude 没有完成回复，请检查服务连接和 CLI 登录。'){
  if(/No message found with message.uuid|resume-session-at|fork-session/i.test(message))
    return providerError('session','Claude 无法从这条回复分支，请检查原记录和 CLI 版本。');
  const limit=message.match(/hit your ([\d]+)-hour limit.*?resets ([\d:]+\s*(?:am|pm)?)\s*\(([\w/+-]+)\)/i);
  if(limit)return providerError('quota','Claude 已达 '+limit[1]+' 小时用量上限。预计 '+limit[2]+'（'+limit[3]+'）恢复。');
  if(/No conversation found/.test(message))return providerError('session','当前 Claude 登录中找不到原对话，请核对登录和项目目录。');
  if(/permission-prompt-tool|unknown option/i.test(message))return providerError('version','当前 Claude Code 版本过旧，请更新后再试。');
  if(/cc-work/.test(message))return providerError('launch','本机 Claude 工作模式未放行，请先用 cc-work 启动。');
  if(/OAuth access token has expired|token_expired/i.test(message))
    return providerError('auth','Claude 登录已过期。请在对应的 Claude 终端里用 /login 重新登录，再回到这段对话。');
  if(/401|403|not logged in|authentication/i.test(message))return providerError('auth','Claude 未获授权，请检查登录或模型访问权限。');
  if(/429|rate limit|usage limit|hit your .*limit/i.test(message))return providerError('quota','Claude 已达用量或请求限制。');
  if(/context[_ ](?:length[_ ]exceeded|window.*full)|prompt is too long/i.test(message))return providerError('context','Claude 上下文已满。请压缩对话，或把结果文件带到新对话继续。');
  if(/model|effort/i.test(message))return providerError('model','Claude 无法使用所选模型或思考强度，请核对选择。');
  if(/400|invalid.request/i.test(message))return providerError('request','Claude 拒绝了请求，请检查消息与附件格式。');
  return providerError('provider',otherwise);
}

async function permission({request_id,request},ask,cwd){
  if(request.subtype!=='can_use_tool')
    return {request_id,subtype:'error',error:'Mio 暂不支持此类交互，请直接在对话中提问。'};
  if(request.tool_name==='AskUserQuestion'){
    const questions=request.input.questions.map(q=>({title:q.question,options:q.options,multiple:q.multiSelect,other:true}));
    const selected=await ask({label:'Claude 想问你',questions});
    if(!selected)return {request_id,subtype:'success',response:{behavior:'deny',message:'用户跳过了这次提问。'}};
    const answers=Object.fromEntries(questions.map(({title,options},i)=>{
      const {choices,text}=selected[i];
      return [title,[...choices.map(n=>options[n].label),text].filter(Boolean).join(', ')];
    }));
    return {request_id,subtype:'success',response:{behavior:'allow',updatedInput:{...request.input,answers}}};
  }
  const editing=['Edit','Write'].includes(request.tool_name);
  const change=editing&&changes.proposal(cwd,request.tool_name,request.input);
  const team=teamTool(request.tool_name,request.input);
  const label=change?'Claude 想'+(change.status==='A'?'新建':'修改')+' '+basename(change.path):'Claude · '+(team?.text||request.tool_name);
  const allowed=await ask({label,...(change?{change}:{detail:team?.detail??JSON.stringify(request.input,null,2)})});
  const response=allowed===true?{behavior:'allow',updatedInput:request.input}:
    {behavior:'deny',message:'用户未允许此次操作。'};
  return {request_id,subtype:'success',response};
}

function sum(a,b){
  if(!a||!b)return a||b;
  const result={};
  for(const key of ['input','cached','output']){
    if(a[key]!==undefined&&b[key]!==undefined)result[key]=a[key]+b[key];
  }
  return result;
}

// One CLI process may fold a follow-up into the next tool result or start
// another turn. Both paths use the same native session and approval channel.
async function run({spec,cwd,window,sessionId,fork,model,effort,fullAccess,text,attachments=[],priorHelpers=[],signal,emit,ask,observed,toolLabel}){
  const blocks=await content(text,attachments,signal);
  signal.throwIfAborted();
  const args=prepareMcp('claude',spec.args,window);
  args.push(...protocol,'--include-partial-messages','--permission-prompt-tool','stdio','--allowedTools','mcp__mio_team');
  // Summaries cost the same as hidden thinking, and let people follow along.
  args.push('--thinking-display','summarized');
  if(fork){
    if(sessionId||fork.id===fork.source||![fork.id,fork.source,fork.at].every(id=>uuid.test(id)))
      throw Error('分支位置无效，请重新选择已完成的回复。');
    sessionId=fork.id;
    args.push('--resume',fork.source,'--fork-session','--session-id',fork.id,'--resume-session-at',fork.at);
  }else if(sessionId)args.push('--resume',sessionId);
  if(model)args.push('--model',model);
  if(effort)args.push('--effort',effort);
  if(fullAccess===true)args.push('--dangerously-skip-permissions');
  const child=spawn(spec.file,args,{cwd,env:spec.env});
  const closed=new Promise(resolve=>child.once('close',resolve));
  const stop=()=>child.kill('SIGTERM');
  const send=row=>child.stdin.write(JSON.stringify(row)+'\n');
  const primary=randomUUID(),followups=new Map(),results=[];
  let steering=false,drain;
  function supplement(id,blocks){
    if(!steering||signal.aborted||!child.stdin.writable||child.exitCode!==null||child.signalCode)return false;
    const uuid=randomUUID();
    followups.set(uuid,{id});
    send({type:'user',uuid,session_id:sessionId,parent_tool_use_id:null,message:{role:'user',content:blocks}});
    return true;
  }
  function mark(item,state){
    if(item.state===state)return;
    item.state=state;
    emit({type:'followup',id:item.id,state});
  }
  function disable(){
    clearTimeout(drain);
    if(steering){
      steering=false;
      emit({type:'steer'});
    }
  }
  function finishInput(){
    disable();
    if(child.stdin.writable)child.stdin.end();
  }
  const edits=new Map(),activeTools=new Map(),seenTools=new Set();
  // Background work outlives its tool call. Its own receipt closes it.
  const helpers=new Map(),jobs=new Map(),checks=new Map();
  for(const h of priorHelpers)if(h.provider==='claude'&&h.state==='unknown')helpers.set(h.id,{...h});
  function settle(id,state){
    const h=helpers.get(id);
    if(!h||h.state===state)return;
    h.state=state;
    if(state!=='working'&&state!=='unknown')helpers.delete(id);
    emit({type:'helper',id,state});
  }
  function helped(block,row){
    const check=checks.get(block.tool_use_id);
    checks.delete(block.tool_use_id);
    const id=check?jobs.get(check):block.tool_use_id;
    const h=helpers.get(id);
    if(!h)return;
    if(h.provider==='codex'){
      const {state,job}=codexReceipt(block,row,!!check);
      if(job&&!check)jobs.set(job,id);
      return settle(id,state);
    }
    if(block.is_error)return settle(id,'failed');
    if(row.tool_use_result?.status==='async_launched'||row.tool_use_result?.isAsync)return;
    settle(id,'done');
  }
  // A stream event and several assistant blocks can describe the same API
  // request. Its counters are cumulative. Only result.usage closes a turn.
  const seenSteps=new Set();
  let stepId,step,priorSteps,settled;
  function measure({id,model:served,usage}){
    if(id&&id!==stepId){
      if(seenSteps.has(id))return;
      seenSteps.add(id);
      priorSteps=sum(priorSteps,step);
      step=undefined;stepId=id;
    }
    if(served&&served!==model){
      model=served;
      emit({type:'context',model,reset:true});
    }
    const next=claudeTokens(usage);
    if(!next)return;
    if(!id){
      if(model&&next.input!==undefined)emit({type:'context',model,used:next.input});
      return;
    }
    if(!step)step=next;
    else for(const key of ['input','cached','output']){
      if(next[key]!==undefined)step[key]=Math.max(step[key]??0,next[key]);
    }
    if(model&&step.input!==undefined)emit({type:'context',model,used:step.input});
    emit({type:'usage',...sum(settled,sum(priorSteps,step))});
  }
  let thinkingBlock,assistantId,forkAt,replyId,hasTextStream;
  let stderr='',error,result,started=false,separate=false,streamed='';
  function beginReply(id){
    replyId=id;hasTextStream=false;separate=started;streamed='';
  }
  function appendReply(text){
    emit({type:'delta',text:(separate?'\n\n':'')+text});
    started=true;streamed+=text;separate=false;
  }
  child.on('error',e=>{error=e});
  child.stdin.on('error',e=>{if(e.code!=='EPIPE'){error=e;stop()}});
  child.stderr.setEncoding('utf8').on('data',s=>{stderr=(stderr+s).slice(-2048)});
  signal.addEventListener('abort',stop,{once:true});
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  try{
    send({type:'user',uuid:primary,session_id:sessionId||'',parent_tool_use_id:null,message:{role:'user',content:blocks}});
    for await(const line of lines){
      signal.throwIfAborted();
      if(!line.trim())continue;
      let row;
      try{row=JSON.parse(line)}catch{throw Error('Claude 返回了无法解析的流式消息。')}
      observed();
      if(row.type==='control_request'){
        clearTimeout(drain);
        if(row.request.subtype==='can_use_tool'&&['Edit','Write'].includes(row.request.tool_name)&&row.request.tool_use_id){
          edits.set(row.request.tool_use_id,{name:row.request.tool_name,prior:changes.snapshot(cwd,row.request.input.file_path)});
        }
        const response=await Promise.race([permission(row,ask,cwd),closed]);
        signal.throwIfAborted();
        if(child.exitCode!==null||child.signalCode)break;
        if(response?.response?.behavior==='deny')edits.delete(row.request.tool_use_id);
        send({type:'control_response',response});
        continue;
      }
      const toolResults=row.type==='user'&&Array.isArray(row.message.content)&&
        row.message.content.filter(block=>block.type==='tool_result');
      if(row.type==='assistant'){
        for(const block of row.message.content){
          if(block.type==='tool_use'&&['Edit','Write'].includes(block.name)&&!edits.has(block.id)){
            edits.set(block.id,{name:block.name,prior:changes.snapshot(cwd,block.input.file_path)});
          }
        }
      }else if(toolResults){
        for(const block of toolResults){
          const edit=edits.get(block.tool_use_id);
          edits.delete(block.tool_use_id);
          if(!edit||block.is_error||toolResults.length!==1)continue;
          const change=changes.completed(cwd,edit.name,row.tool_use_result,edit.prior);
          if(change)emit({type:'change',tool:block.tool_use_id,...change});
        }
      }
      if(row.parent_tool_use_id)continue;
      if(fork&&(row.type==='result'||row.type==='system'&&row.subtype==='init')&&row.session_id!==fork.id)
        throw Error('Claude 未确认独立分支，已停止连接。');
      if(row.type==='command_lifecycle'){
        const item=followups.get(row.command_uuid);
        if(item&&row.state==='queued'&&!item.state)mark(item,'pending');
        if(row.state==='cancelled'||row.state==='failed'){
          if(item){
            followups.delete(row.command_uuid);
            // A request already included in the model input cannot be
            // recalled even if its generation subsequently fails.
            if(item.state==='accepted')error||=Error('Claude 已收到补充，但回复中断。');
            else mark(item,'failed');
            if(result&&!followups.size)finishInput();
          }else if(row.command_uuid===primary){
            error||=Error('Claude 已停止当前任务。');
            finishInput();
          }
        }
        continue;
      }
      if(row.type==='system'&&row.subtype==='status'&&row.status==='requesting'){
        clearTimeout(drain);
        // Older CLIs cannot correlate follow-ups. Leave those on Mio's queue.
        if(!steering&&!result&&row.user_message_uuids?.includes(primary)){
          steering=true;
          emit({type:'steer',send:supplement});
        }
        for(const uuid of row.user_message_uuids||[]){
          const item=followups.get(uuid);
          if(item)mark(item,'accepted');
        }
      }
      if(row.type==='system'&&row.subtype==='init'){
        sessionId=row.session_id;model=row.model;
        emit({type:'session',sessionId,model});
      }else if(row.type==='system'&&row.subtype==='task_notification'){
        settle(row.tool_use_id,({completed:'done',failed:'failed',stopped:'stopped',cancelled:'stopped'})[row.status]||'unknown');
      }else if(row.type==='system'&&(row.subtype==='compact_boundary'||row.subtype==='status'&&row.status==='compacting')){
        emit({type:'context',reset:true});
        if(row.subtype==='status')emit({type:'progress',text:'整理对话上下文'});
      }else if(row.type==='system'&&row.subtype==='api_retry'){
        emit(retry(row));
      }else if(row.type==='stream_event'){
        clearTimeout(drain);
        const e=row.event;
        if(e.type==='message_start'){
          measure(e.message);beginReply(e.message.id);
          thinkingBlock=undefined;
          if(!activeTools.size)emit({type:'started'});
        }else if(e.type==='message_delta'&&e.usage){
          measure({id:stepId,usage:e.usage});
        }else if(e.type==='content_block_start'&&e.content_block.type==='text'){
          emit({type:'reply'});
          if(e.content_block.text){hasTextStream=true;appendReply(e.content_block.text)}
        }else if(e.type==='content_block_start'&&e.content_block.type==='tool_use'){
          // The complete assistant row supplies structured input. Never render
          // fragments of tool arguments or log the same operation twice.
          emit({type:'tool-phase',text:operation(e.content_block,toolLabel).text});
        }else if(e.type==='content_block_start'&&['thinking','redacted_thinking'].includes(e.content_block.type)){
          thinkingBlock=e.index;
          emit({type:'thought',text:e.content_block.type==='thinking'?e.content_block.thinking:undefined});
        }else if(e.type==='content_block_delta'&&e.delta.type==='thinking_delta'){
          thinkingBlock=e.index;
          emit({type:'thought',text:e.delta.thinking});
        }else if(e.type==='content_block_stop'&&e.index===thinkingBlock){
          thinkingBlock=undefined;
          emit({type:'thought-end'});
        }else if(e.type==='content_block_delta'&&e.delta.type==='text_delta'&&e.delta.text){
          hasTextStream=true;appendReply(e.delta.text);
        }
      }else if(row.type==='assistant'){
        assistantId=!row.error&&row.message.content.some(b=>b.type==='text'&&b.text)&&uuid.test(row.uuid)?row.uuid:undefined;
        if(row.message.usage&&!row.error)measure(row.message);
        for(const block of row.message.content){
          // Some responses arrive as complete public text blocks only. Keep
          // them before the corresponding tool, without replaying deltas.
          if(block.type==='text'&&block.text&&!row.error&&!row.isApiErrorMessage&&!row.isSynthetic){
            if(row.message.id!==replyId)beginReply(row.message.id);
            if(!hasTextStream&&!streamed.endsWith(block.text))appendReply(block.text);
          }
          if(block.type!=='tool_use'||seenTools.has(block.id))continue;
          const {text,action}=operation(block,toolLabel);
          seenTools.add(block.id);
          const plan=block.name==='TodoWrite'&&block.input?.todos;
          activeTools.set(block.id,{text,plan,read:block.name==='Read'?block.input?.file_path:undefined});
          if(!plan)emit({type:'progress',tool:block.id,text,operation:true,action});
          const next=helper(block);
          if(next){helpers.set(block.id,{provider:next.provider,state:'working'});emit({type:'helper',...next,state:'working'})}
          if(['mcp__codex__codex_job','mcp__codex__codex_cancel'].includes(block.name)&&jobs.has(block.input?.job_id))
            checks.set(block.id,block.input.job_id);
        }
      }else if(toolResults){
        let returned=false;
        // Row-level metadata has no tool ID in a multi-result envelope.
        const receipt=toolResults.length===1?row:{};
        for(const block of toolResults){
          const tool=block.tool_use_id,info=activeTools.get(tool);
          if(!info)continue;
          // A repeated launch receipt cannot complete a background task.
          helped(block,receipt);
          if(info.read&&!block.is_error)emit({type:'read',tool,path:info.read});
          if(info.plan&&!block.is_error)emit({type:'plan',entries:info.plan});
          else{
            if(info.plan)emit({type:'progress',tool,text:info.text,operation:true});
            const lines=info.read&&receipt.tool_use_result?.file?.numLines;
            const failure=block.is_error&&toolFailure(typeof block.content==='string'?block.content:
              block.content?.find(part=>part.type==='text')?.text);
            emit({type:'tool-result',tool,status:block.is_error?'failed':'completed',
              detail:block.is_error?failure:Number.isInteger(lines)?lines+' 行':undefined});
          }
          activeTools.delete(tool);returned=true;
        }
        if(returned)emit({type:'tool-end',text:[...activeTools.values()].at(-1)?.text});
      }else if(row.type==='result'){
        result=row;
        clearTimeout(drain);
        // modelUsage may include a resumed session and its subagents.
        // usage covers this result's main loop, including all its steps.
        settled=sum(settled,claudeTokens(row.usage)||sum(priorSteps,step));
        priorSteps=step=stepId=undefined;
        if(settled)emit({type:'usage',...settled});
        if(row.subtype!=='success'||row.is_error){
          error=failure(row.result||row.errors?.join('\n')||stderr);
          for(const uuid of row.user_message_uuids||[]){
            const item=followups.get(uuid);
            if(item&&item.state!=='accepted'){
              mark(item,'failed');
              followups.delete(uuid);
            }
          }
          finishInput();
          continue;
        }
        for(const [uuid,item] of followups){
          const included=row.user_message_uuids?.includes(uuid)??(item.state==='accepted');
          if(!included)continue;
          mark(item,'accepted');
          followups.delete(uuid);
        }
        results.push(row.result);
        forkAt=row.stop_reason==='end_turn'?assistantId:undefined;
        assistantId=undefined;
        // The result describes the last assistant message, not progress
        // sent before a tool or an accepted follow-up. Fill only missing text.
        if(row.result&&!streamed.trimEnd().endsWith(row.result.trimEnd())){
          const text=streamed&&row.result.startsWith(streamed)?row.result.slice(streamed.length):
            (started?'\n\n':'')+row.result;
          emit({type:'delta',text});
          started=true;
        }
        streamed='';
        // queued_turn_count can be zero even with a queued user message.
        // Bound only the idle gap after a result, never an active model call.
        if(!followups.size)finishInput();
        else drain=setTimeout(finishInput,5000);
        const window=claudeWindow(row,model);
        if(window)emit({type:'context',model,window});
      }
    }
    const exit=await closed;
    signal.throwIfAborted();
    if(error)throw error;
    if(exit!==0||result?.subtype!=='success'||result.is_error)throw failure(result?.result||result?.errors?.join('\n')||stderr);
    if([...followups.values()].some(item=>item.state==='accepted'))
      throw Error('Claude 已收到补充，但没有返回完整答复。请在原对话中核对。');
    return {text:results.join('\n\n'),sessionId:result.session_id,model,forkAt};
  }finally{
    disable();
    for(const item of followups.values())if(item.state!=='accepted')mark(item,'unknown');
    signal.removeEventListener('abort',stop);
    if(child.exitCode===null&&!child.signalCode)stop();
  }
}

run.content=content;
run.latestReply=latestReply;
run.models=models;
module.exports=run;
