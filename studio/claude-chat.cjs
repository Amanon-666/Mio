'use strict';
const {spawn,execFile}=require('node:child_process');
const {readFile}=require('node:fs/promises');
const {createInterface}=require('node:readline');
const {basename}=require('node:path');
const {prepareMcp}=require('../../shared/team-launch.cjs');
const changes=require('./turn-changes.cjs');
const protocol=['--print','--verbose','--input-format','stream-json','--output-format','stream-json'];

// The SDK handshake lists model aliases and effort levels for this login.
// Never send a user message, start MCP servers, or keep a discovery session.
async function models(spec){
  const args=[...spec.args,...protocol,'--no-session-persistence','--strict-mcp-config','--tools','','--disable-slash-commands'];
  const stdout=await new Promise((resolve,reject)=>{
    const child=execFile(spec.file,args,{env:spec.env,cwd:spec.env.HOME,timeout:15000},(err,out,stderr)=>{
      if(err)reject(failure(stderr,'无法读取 Claude 模型，请检查所选登录和 Claude Code 版本。'));
      else resolve(out);
    });
    child.stdin.on('error',e=>{if(e.code!=='EPIPE')reject(e)});
    child.stdin.end(JSON.stringify({type:'control_request',request_id:'models',request:{subtype:'initialize'}})+'\n');
  });
  const reply=stdout.split(/\r?\n/).filter(Boolean).map(JSON.parse)
    .find(row=>row.type==='control_response'&&row.response.request_id==='models');
  const list=reply?.response.response?.models;
  if(!list)throw Error('Claude Code 没有返回模型列表，请检查 CLI 版本。');
  return list.filter(m=>m.value!=='default').map(m=>({id:m.value,name:m.displayName,efforts:m.supportedEffortLevels||[]}));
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

function toolSummary({name,input},toolLabel){
  const action={Read:'读取文件',Write:'写入文件',Edit:'编辑文件',NotebookEdit:'编辑笔记本'}[name];
  if(action)return toolLabel(action,input?.file_path||input?.notebook_path);
  if(name==='Bash')return toolLabel('运行命令',input?.command);
  if(name==='Grep'||name==='Glob')return toolLabel(name==='Grep'?'搜索内容':'查找文件',input?.path);
  return ({WebSearch:'搜索网页',WebFetch:'读取网页',Agent:'调用子助手',Task:'启动子任务',TodoWrite:'更新任务清单',
    mcp__mio_team__mio_state:'查看进度',mcp__mio_team__mio_peers:'查看项目成员',mcp__mio_team__mio_find:'查找往来',
    mcp__mio_team__mio_share:'共享资料',mcp__mio_team__mio_ask:'联系项目成员',mcp__mio_team__mio_wait:'等待回复'})[name]||'调用 Claude 工具';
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
  const limit=message.match(/hit your ([\d]+)-hour limit.*?resets ([\d:]+\s*(?:am|pm)?)\s*\(([\w/+-]+)\)/i);
  if(limit)return Error('Claude 已达 '+limit[1]+' 小时用量上限。预计 '+limit[2]+'（'+limit[3]+'）恢复。');
  if(/No conversation found/.test(message))return Error('当前 Claude 登录中找不到原对话，请核对登录和项目目录。');
  if(/permission-prompt-tool|unknown option/i.test(message))return Error('当前 Claude Code 版本过旧，请更新后再试。');
  if(/cc-work/.test(message))return Error('本机 Claude 工作模式未放行，请先用 cc-work 启动。');
  if(/401|403|not logged in|authentication/i.test(message))return Error('Claude 未获授权，请检查登录或模型访问权限。');
  if(/429|rate limit|usage limit|hit your .*limit/i.test(message))return Error('Claude 已达用量或请求限制。');
  if(/model|effort/i.test(message))return Error('Claude 无法使用所选模型或思考强度，请核对选择。');
  if(/400|invalid.request/i.test(message))return Error('Claude 拒绝了请求，请检查消息与附件格式。');
  return Error(otherwise);
}

async function permission({request_id,request},ask,cwd){
  if(request.subtype!=='can_use_tool')
    return {request_id,subtype:'error',error:'Mio 暂不支持此类交互，请直接在对话中提问。'};
  // A yes/no approval cannot answer a multiple-choice question.
  const question=request.tool_name==='AskUserQuestion';
  const editing=['Edit','Write'].includes(request.tool_name);
  const change=editing&&changes.proposal(cwd,request.tool_name,request.input);
  const label=change?'Claude 想'+(change.status==='A'?'新建':'修改')+' '+basename(change.path):'Claude · '+request.tool_name;
  const allowed=!question&&await ask({label,...(change?{change}:{detail:JSON.stringify(request.input,null,2)})});
  const response=allowed===true?{behavior:'allow',updatedInput:request.input}:
    {behavior:'deny',message:question?'请直接在对话中提出问题并等待用户回答。':'用户未允许此次操作。'};
  return {request_id,subtype:'success',response};
}

// One CLI process per turn. Keep stdin open for the SDK's permission channel
// until the final result, so the CLI persists its own resumable conversation.
async function run({spec,cwd,window,sessionId,model,effort,fullAccess,text,attachments=[],signal,emit,ask,observed,toolLabel}){
  const blocks=await content(text,attachments,signal);
  signal.throwIfAborted();
  const args=prepareMcp('claude',spec.args,window);
  args.push(...protocol,'--include-partial-messages','--permission-prompt-tool','stdio','--allowedTools','mcp__mio_team');
  // Summaries cost the same as hidden thinking, and let people follow along.
  args.push('--thinking-display','summarized');
  if(sessionId)args.push('--resume',sessionId);
  if(model)args.push('--model',model);
  if(effort)args.push('--effort',effort);
  if(fullAccess===true)args.push('--dangerously-skip-permissions');
  const child=spawn(spec.file,args,{cwd,env:spec.env});
  const closed=new Promise(resolve=>child.once('close',resolve));
  const stop=()=>child.kill('SIGTERM');
  const send=row=>child.stdin.write(JSON.stringify(row)+'\n');
  const edits=new Map(),activeTools=new Map(),seenTools=new Set();
  let thinkingBlock;
  let stderr='',error,result,started=false,separate=false;
  child.on('error',e=>{error=e});
  child.stdin.on('error',e=>{if(e.code!=='EPIPE'){error=e;stop()}});
  child.stderr.setEncoding('utf8').on('data',s=>{stderr=(stderr+s).slice(-2048)});
  signal.addEventListener('abort',stop,{once:true});
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  try{
    send({type:'user',session_id:sessionId||'',parent_tool_use_id:null,message:{role:'user',content:blocks}});
    for await(const line of lines){
      signal.throwIfAborted();
      if(!line.trim())continue;
      let row;
      try{row=JSON.parse(line)}catch{throw Error('Claude 返回了无法解析的流式消息。')}
      observed();
      if(row.type==='control_request'){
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
      if(row.type==='assistant'){
        for(const block of row.message.content){
          if(block.type==='tool_use'&&['Edit','Write'].includes(block.name)&&!edits.has(block.id)){
            edits.set(block.id,{name:block.name,prior:changes.snapshot(cwd,block.input.file_path)});
          }
        }
      }else if(row.type==='user'&&Array.isArray(row.message.content)){
        const results=row.message.content.filter(block=>block.type==='tool_result');
        for(const block of results){
          const edit=edits.get(block.tool_use_id);
          edits.delete(block.tool_use_id);
          if(!edit||block.is_error||results.length!==1)continue;
          const change=changes.completed(cwd,edit.name,row.tool_use_result,edit.prior);
          if(change)emit({type:'change',...change});
        }
      }
      if(row.parent_tool_use_id)continue;
      if(row.type==='system'&&row.subtype==='init'){
        sessionId=row.session_id;model=row.model;
        emit({type:'session',sessionId,model});
      }else if(row.type==='system'&&row.subtype==='status'&&row.status==='compacting'){
        emit({type:'progress',text:'整理对话上下文'});
      }else if(row.type==='system'&&row.subtype==='api_retry'){
        emit(retry(row));
      }else if(row.type==='stream_event'){
        const e=row.event;
        if(e.type==='message_start'){
          model=e.message.model;separate=started;
          thinkingBlock=undefined;
          if(!activeTools.size)emit({type:'started'});
        }else if(e.type==='content_block_start'&&e.content_block.type==='text'){
          emit({type:'reply'});
        }else if(e.type==='content_block_start'&&e.content_block.type==='tool_use'){
          // The complete assistant row supplies structured input. Never render
          // fragments of tool arguments or log the same operation twice.
          emit({type:'tool-phase',text:toolSummary(e.content_block,toolLabel)});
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
          emit({type:'delta',text:(separate?'\n\n':'')+e.delta.text});
          started=true;separate=false;
        }
      }else if(row.type==='assistant'){
        for(const block of row.message.content){
          if(block.type!=='tool_use'||seenTools.has(block.id))continue;
          const text=toolSummary(block,toolLabel);
          seenTools.add(block.id);activeTools.set(block.id,text);
          emit({type:'progress',text,operation:true});
        }
      }else if(row.type==='user'&&Array.isArray(row.message.content)){
        let returned=false;
        for(const block of row.message.content){
          if(block.type==='tool_result'&&activeTools.delete(block.tool_use_id))returned=true;
        }
        if(returned)emit({type:'tool-end',text:[...activeTools.values()].at(-1)});
      }else if(row.type==='result'){
        result=row;child.stdin.end();
      }
    }
    const exit=await closed;
    signal.throwIfAborted();
    if(error)throw error;
    if(exit!==0||result?.subtype!=='success'||result.is_error)throw failure(result?.result||result?.errors?.join('\n')||stderr);
    const u=result.usage;
    if(u)emit({type:'usage',input:u.input_tokens+(u.cache_creation_input_tokens||0)+(u.cache_read_input_tokens||0),output:u.output_tokens});
    if(!started&&result.result)emit({type:'delta',text:result.result});
    return {text:result.result,sessionId:result.session_id,model};
  }finally{
    signal.removeEventListener('abort',stop);
    if(child.exitCode===null&&!child.signalCode)stop();
  }
}

run.models=models;
module.exports=run;
