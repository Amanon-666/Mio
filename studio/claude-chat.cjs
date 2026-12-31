'use strict';
const {providerError,providerFailure}=require('../../shared/turn-outcome.cjs');
const {spawn,execFile}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const {readFile,open}=require('node:fs/promises');
const {constants}=require('node:fs');
// How many non-JSON lines a turn tolerates before it counts as broken.
const JUNK_LINES=20;
const {basename}=require('node:path');
const {prepareMcp}=require('../../shared/team-launch.cjs');
const {claudeTokens,claudeWindow,started:launched}=require('../../shared/providers.cjs');
const changes=require('./turn-changes.cjs');
const {recordClaudeLimit}=require('./quotas.cjs');
const {LiveAgent}=require('./live-agents.cjs');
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
async function describe(spec,model,cwd,requests){
  const args=[...spec.args,...protocol,'--no-session-persistence','--strict-mcp-config','--tools','','--disable-slash-commands'];
  // initialize otherwise lists aliases only, even when the open thread
  // is pinned to a newer version. No --resume or user input is needed.
  if(model)args.push('--model',model);
  const stdout=await new Promise((resolve,reject)=>{
    const child=execFile(spec.file,args,{env:spec.env,cwd:cwd||spec.env.HOME,timeout:15000},(err,out,stderr)=>{
      if(err)reject(failure(stderr||'无法读取 Claude 模型，检查一下 CLI 版本和登录状态'));
      else resolve(out);
    });
    child.stdin.on('error',e=>{if(e.code!=='EPIPE')reject(e)});
    child.stdin.end(requests.map(subtype=>
      JSON.stringify({type:'control_request',request_id:subtype,request:{subtype}})+'\n').join(''));
  });
  const replies=stdout.split(/\r?\n/).filter(Boolean).map(JSON.parse)
    .filter(row=>row.type==='control_response').map(row=>row.response);
  const list=replies.find(r=>r.request_id==='initialize')?.response?.models;
  if(!list)throw Error('Claude Code 没有返回模型列表，请检查 CLI 版本。');
  const applied=replies.find(r=>r.request_id==='get_settings')?.response?.applied;
  const usage=replies.find(r=>r.request_id==='get_usage')?.response;
  return {list,applied,recent:usage?.behaviors?.week?.models};
}

const versioned=/^claude-([a-z]+)-(\d+)-(\d+)$/;
function modelName(m){
  const version=versioned.exec(m.value);
  if(!version)return m.displayName;
  const [,family,major,minor]=version;
  return family[0].toUpperCase()+family.slice(1)+' '+major+'.'+minor;
}

async function models(spec,model,cwd){
  const {list,applied,recent}=await describe(spec,model,cwd,['initialize','get_settings','get_usage']);
  const current=applied?.model||model||list.find(m=>m.value==='default')?.resolvedModel;
  const choices=list.filter(m=>m.value!=='default');
  const matches=m=>m.value===current||m.resolvedModel===current;
  if(current&&!choices.some(matches)){
    const row=list.find(m=>m.resolvedModel===current);
    if(row)choices.unshift({...row,value:current,displayName:current});
  }
  // Usage is evidence of a version, not its capabilities. Probe that exact
  // version in the same profile and project, without changing the default.
  const candidates=new Set([model,current]);
  if(Array.isArray(recent))for(const item of recent)candidates.add(item.name);
  for(const id of candidates){
    if(!versioned.test(id)||choices.some(m=>m.value===id||m.resolvedModel===id))continue;
    let pinned;
    try{pinned=await describe(spec,id,cwd,['initialize'])}
    catch{continue} // Optional historical versions can disappear.
    const row=pinned.list.find(m=>m.value===id);
    if(row)choices.push(row);
  }
  const models=choices.map(m=>({id:m.value,name:modelName(m),resolvedModel:m.resolvedModel||'',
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
function subject({name,input}){
  if(name==='Bash')return {command:input?.command};
  if(name==='Grep'||name==='Glob')return {phrase:[input?.pattern,input?.path&&basename(input.path)].filter(Boolean).join('  ')};
  if(name==='WebSearch'||name==='WebFetch')return {phrase:input?.query||input?.url};
  if(name==='Agent'||name==='Task')return {phrase:input?.description};
  const path=input?.file_path||input?.notebook_path;
  if(path)return {path};
}
function operation(block,toolLabel){
  return teamTool(block.name,block.input)||{text:toolSummary(block,toolLabel),action:actions[block.name]||'other',target:subject(block)};
}
// What a command or a search returned. A file that was read or written stays
// out of the trace, and so does another agent's reply.
function printed(name,block){
  if(!block.is_error&&!['Bash','Grep','Glob','WebSearch'].includes(name))return;
  if(/^mcp__/.test(name))return;
  const text=typeof block.content==='string'?block.content:(block.content||[]).map(part=>part.text||'').join('\n');
  return {text:text.replace(/<\/?tool_use_error>/g,''),head:name!=='Bash'};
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

function failure(message,reset){
  if(/No message found with message.uuid|resume-session-at|fork-session/i.test(message))
    return providerError('session','Claude 无法从这条回复分支，请检查原记录和 CLI 版本。');
  if(/No conversation found/.test(message))return providerError('session','当前 Claude 登录里没有这段对话，可能换过账号或目录');
  if(/permission-prompt-tool|unknown option/i.test(message))return providerError('version','当前 Claude Code 版本过旧，请更新后再试。');
  if(/cc-work/.test(message))return providerError('launch','本机 Claude 工作模式未放行，请先用 cc-work 启动。');
  return providerFailure('claude',message,undefined,reset);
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
  const allowed=await ask({label,editPath:editing?request.input.file_path:undefined,
    ...(change?{change}:{detail:team?.detail??JSON.stringify(request.input,null,2)})});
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

function launch({spec,cwd,window,sessionId,fork,model,effort,fullAccess}){
  const args=prepareMcp('claude',spec.args,window);
  args.push(...protocol,'--include-partial-messages','--permission-prompt-tool','stdio','--allowedTools','mcp__mio_team');
  // Summaries cost the same as hidden thinking, and let people follow along.
  args.push('--thinking-display','summarized');
  if(fork)args.push('--resume',fork.source,'--fork-session','--session-id',fork.id,'--resume-session-at',fork.at);
  else if(sessionId)args.push('--resume',sessionId);
  if(model)args.push('--model',model);
  if(effort)args.push('--effort',effort);
  if(fullAccess===true)args.push('--dangerously-skip-permissions');
  const child=spawn(spec.file,args,{cwd,env:spec.env});
  launched(child);
  return new LiveAgent(child,window);
}
// These can call the model again after the answer, when no turn is open.
const lasting=new Set(['ScheduleWakeup','CronCreate','Monitor']);
const outlives=({name,input})=>lasting.has(name)||input?.run_in_background===true;
// A request, a tool or a background result between turns is work the user
// would not see. The rest is the CLI reporting on itself.
function harmless(row){
  if(row.type==='system')return row.status!=='requesting'&&!/^task_/.test(row.subtype);
  return !['assistant','user','stream_event','control_request','result'].includes(row.type);
}
const menu=rows=>(rows||[]).filter(c=>typeof c?.name==='string'&&c.name).map(({name,description})=>({name,label:description}));
// Have the CLI signed in and its servers connected while the message is still
// being written. The handshake sends nothing to the model.
async function prepare({keep,signal,...options}){
  const agent=launch(options);
  const stop=()=>agent.close();
  signal.addEventListener('abort',stop,{once:true});
  try{
    agent.send({type:'control_request',request_id:'ready',request:{subtype:'initialize'}});
    for await(const line of agent.lines()){
      let row;
      try{row=JSON.parse(line)}catch{break}
      if(row.type!=='control_response'||row.response?.request_id!=='ready')continue;
      if(row.response.subtype==='error')break;
      agent.commands=menu(row.response.response?.commands);
      agent.rest(harmless);keep(agent);
      return;
    }
    agent.close();
  }finally{signal.removeEventListener('abort',stop)}
}

// One CLI process may fold a follow-up into the next tool result or start
// another turn. Both paths use the same native session and approval channel.
async function run(options){
  const {spec,cwd,keep,fork,text,attachments=[],priorHelpers=[],signal,emit,ask,observed,dispatched,toolLabel}=options;
  let {agent,sessionId,model}=options,blocks;
  try{
    blocks=await content(text,attachments,signal);
    signal.throwIfAborted();
  }catch(e){agent?.close();throw e}
  if(fork){
    if(sessionId||fork.id===fork.source||![fork.id,fork.source,fork.at].every(id=>uuid.test(id)))
      throw Error('分支位置无效，请重新选择已完成的回复。');
    sessionId=fork.id;
  }
  agent??=launch(options);
  const {child,closed}=agent,seen=agent.seen??=new Set();
  let stopTimer;
  const stop=()=>{
    if(stopTimer||child.exitCode!==null||child.signalCode)return;
    child.kill('SIGTERM');
    // A stuck worker can keep stdout open after SIGTERM. Release this turn
    // once our own child has exited, even if it ignores graceful shutdown.
    stopTimer=setTimeout(()=>child.kill('SIGKILL'),2000);
    stopTimer.unref();
  };
  closed.then(()=>clearTimeout(stopTimer));
  const send=row=>agent.send(row);
  let junk=0;
  const primary=randomUUID(),followups=new Map(),results=[];
  let steering=false,drain,resting=false,lasted=false;
  function supplement(id,blocks){
    if(!steering||signal.aborted||!child.stdin.writable||child.exitCode!==null||child.signalCode)return false;
    const uuid=randomUUID();
    seen.add(uuid);followups.set(uuid,{id});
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
    // Leave the CLI up for the next message, unless this turn left something
    // running in it: closing input lets that finish as it always has.
    const busy=lasted||activeTools.size||followups.size||[...helpers.values()].some(h=>h.state==='working');
    if(keep&&!busy&&!error&&result?.subtype==='success'&&!result.is_error)resting=agent.alive;
    else if(child.stdin.writable)child.stdin.end();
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
  let stderr='',error,result,apiError,limitReset,started=false,separate=false,streamed='',compacted=false;
  function beginReply(id){
    replyId=id;hasTextStream=false;separate=started;streamed='';
  }
  function appendReply(text){
    emit({type:'delta',text:(separate?'\n\n':'')+text});
    started=true;streamed+=text;separate=false;
  }
  signal.addEventListener('abort',stop,{once:true});
  const lines=agent.lines({error(e){error=e;stop()},stderr(s){stderr=(stderr+s).slice(-2048)}});
  try{
    if(child.pid)dispatched();
    seen.add(primary);
    // Asked first, answered before the message. Nothing waits for it.
    if(!agent.commands)send({type:'control_request',request_id:'ready',request:{subtype:'initialize'}});
    send({type:'user',uuid:primary,session_id:sessionId||'',parent_tool_use_id:null,message:{role:'user',content:blocks}});
    for await(const line of lines){
      signal.throwIfAborted();
      if(!line.trim())continue;
      let row;
      // A stray warning between stream rows is not the turn failing. Work
      // already done must not be reported as failed and then redone.
      try{row=JSON.parse(line)}catch{
        if(++junk>JUNK_LINES)throw Error('Claude 返回了无法解析的流式消息。');
        continue;
      }
      if(row.type==='control_response'){
        if(row.response?.request_id==='ready'&&row.response.subtype!=='error')agent.commands=menu(row.response.response?.commands);
        continue;
      }
      observed();
      if(row.type==='rate_limit_event'){
        const limit=row.rate_limit_info;
        if(limit?.status==='rejected')limitReset=limit.resetsAt??limit.resets_at;
        await recordClaudeLimit(spec,limit);
        continue;
      }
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
      if(row.uuid&&['user','assistant'].includes(row.type))seen.add(row.uuid);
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
            if(resting)break;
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
        compacted||=row.subtype==='compact_boundary';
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
        if(row.error||row.isApiErrorMessage){
          apiError=row.message.content.find(block=>block.type==='text'&&block.text)?.text||row.error;
          assistantId=undefined;
          continue;
        }
        if(!row.isSynthetic)apiError=undefined;
        assistantId=row.message.content.some(b=>b.type==='text'&&b.text)&&uuid.test(row.uuid)?row.uuid:undefined;
        if(row.message.usage)measure(row.message);
        for(const block of row.message.content){
          // Some responses arrive as complete public text blocks only. Keep
          // them before the corresponding tool, without replaying deltas.
          if(block.type==='text'&&block.text&&!row.isSynthetic){
            if(row.message.id!==replyId)beginReply(row.message.id);
            if(!hasTextStream&&!streamed.endsWith(block.text))appendReply(block.text);
          }
          if(block.type!=='tool_use'||seenTools.has(block.id))continue;
          const {text,action,target}=operation(block,toolLabel);
          seenTools.add(block.id);
          lasted||=outlives(block);
          const plan=block.name==='TodoWrite'&&block.input?.todos;
          activeTools.set(block.id,{text,plan,name:block.name,read:block.name==='Read'?block.input?.file_path:undefined});
          if(!plan)emit({type:'progress',tool:block.id,text,operation:true,action,target});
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
              detail:block.is_error?failure:Number.isInteger(lines)?lines+' 行':undefined,
              output:info.plan?undefined:printed(info.name,block)});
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
          error=failure(row.result||row.errors?.join('\n')||apiError||stderr,limitReset);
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
        // "/compact" ends without a word of its own.
        if(!row.result&&compacted)row.result='上下文已压缩';
        compacted=false;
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
        if(resting)break;
      }
    }
    const exit=resting?0:await closed;
    signal.throwIfAborted();
    if(error)throw error;
    if(exit!==0||result?.subtype!=='success'||result.is_error)
      throw failure(result?.result||result?.errors?.join('\n')||apiError||stderr,limitReset);
    if([...followups.values()].some(item=>item.state==='accepted'))
      throw Error('Claude 收到了补充，但没有收到完整答复');
    return {text:results.join('\n\n'),sessionId:result.session_id,model,forkAt};
  }finally{
    disable();
    for(const item of followups.values())if(item.state!=='accepted')mark(item,'unknown');
    signal.removeEventListener('abort',stop);
    if(resting&&!signal.aborted){
      agent.rest(harmless);keep(agent);
    }else{
      if(child.exitCode===null&&!child.signalCode)stop();
      agent.holder=null;
    }
  }
}

run.content=content;
run.prepare=prepare;
run.latestReply=latestReply;
run.models=models;
module.exports=run;
