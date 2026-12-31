'use strict';

// One projection for native Claude and Antigravity turns. Store the full
// activity on the message, but stream only the rows changed since the last
// frame. This module owns no process, database, clock timer or view.
const redact=require('./redact.js');
const maxThoughtChars=24000,maxActivities=256,maxOutputChars=48000;

const teamTools={
  mio_state:'查看协作进度',mio_peers:'查看项目成员',mio_find:'查找成员往来',
  mio_files:'查找项目文件',mio_file_label:'更新文件标签',mio_create:'创建协作对话',
  mio_share:'向成员共享资料',mio_ask:'向成员发送任务',mio_wait:'等待成员答复'
};
// Only the verb and the recipients go into history. The permission prompt adds
// the model. Neither shows the message, search, ticket or attachments.
function teamTool(name,input){
  const tool=/^(?:MCP Tool )?(?:mcp__mio_team__|mcp_mio_team_)?(mio_[a-z_]+)$/.exec(name)?.[1];
  if(!tool||!teamTools[tool])return;
  let text=teamTools[tool],target;
  const lines=[name];
  const display=value=>{
    if(typeof value!=='string')return '';
    return /[\p{Cc}\p{Cf}\u2028\u2029=@\\]|(?:^|\s)~?\/|:\/\/|\b(?:sk-|dual-api-|github_pat_|gh[pousr]_|glpat-|AIza|Bearer |Basic |(?:api[_-]?key|token|password|secret)\s*:)/iu.test(value)?
      '[已隐藏]':value.trim().slice(0,140);
  };
  if(tool==='mio_create'){
    const add=(title,{provider='agy',model,effort})=>{
      const agent=({agy:'Antigravity',claude:'Claude Code',codex:'Codex'})[provider];
      lines.push([display(title),agent,display(model),display(effort)].filter(Boolean).join(' · '));
    };
    if(Array.isArray(input?.conversations)){
      for(const item of input.conversations)if(item)add(item.title??item.alias,item);
    }else if(Array.isArray(input?.titles))for(const title of input.titles)add(title,input);
  }else if(tool==='mio_ask'||tool==='mio_share'){
    const to=tool==='mio_share'?input?.to:Array.isArray(input?.requests)?input.requests.map(r=>r?.to??r?.peer):
      Array.isArray(input?.tasks)?input.tasks.map(r=>r?.to??r?.peer):[input?.to??input?.peer];
    const names=Array.isArray(to)?to.map(display).filter(Boolean):[];
    if(names.length){lines.push('收件人 · '+names.join('、'));target={phrase:names.join('、')}}
    if(tool==='mio_share'&&typeof input?.channel==='string'&&input.channel.startsWith('inbox:'))text='送回成员答复';
  }else if(tool==='mio_find'&&typeof input?.id==='string'&&input.id.startsWith('inbox:'))text='读取成员来信';
  return {text,action:'team',target,detail:lines.join('\n')};
}

// Name the cause of a native failure when it is a known one. What the tool
// printed is a separate, redacted excerpt.
function toolFailure(text){
  if(/user denied|rejected by user|用户未允许/i.test(text))return '未获允许';
  if(/no such file|file (?:not found|does not exist)|directory not found/i.test(text))return '未找到文件或目录';
  if(/command not found/i.test(text))return '未找到命令';
  if(/permission denied|operation not permitted/i.test(text))return '没有访问权限';
  if(/timed out|timeout/i.test(text))return '请求超时';
}

function start(provider,thread,at){
  const agent=provider==='agy'?'Antigravity':'Claude Code';
  return {role:'assistant',text:'',state:'running',activities:[],
    activityPhase:{kind:'starting',at,stage:0,text:(thread?'正在接回 ':'正在启动 ')+agent},
    activityVersion:0,thoughtMs:0,operationCount:0};
}

// What a step works on: a command, a file, or the words of a search.
function describe(target,cwd){
  if(!target)return '';
  return redact.command(target.command,cwd)||redact.place(target.path,cwd)||redact.phrase(target.phrase);
}

function track(body,{cwd,clean,accept,phase,schedule}){
  const activityPatches=new Map(),operations=new Map();
  let sentActivityVersion=0,thoughtChars=0,outputChars=0,planIndex;
  const secretive=new Set();
  function activityChanged(){
    body.activityVersion++;
    schedule();
  }
  function takeChanges(){
    if(sentActivityVersion===body.activityVersion)return;
    const delta={from:sentActivityVersion,version:body.activityVersion,phase:body.activityPhase||null,
      thoughtMs:body.thoughtMs,thoughtTokens:body.thoughtTokens,operationCount:body.operationCount,
      omitted:!!body.activityOmitted,patches:[...activityPatches.values()]};
    sentActivityVersion=body.activityVersion;
    activityPatches.clear();
    return delta;
  }
  function patchActivity(index,append='',replace=false){
    const row=body.activities[index];
    const patch=activityPatches.get(index)||{index,kind:row.kind,at:row.at,append:''};
    if(replace)patch.replace=row.text;
    else patch.append+=append;
    patch.length=row.text.length;
    for(const field of ['offset','elapsed','action','status','detail','about','output','cut','entries'])
      if(row[field]!==undefined)patch[field]=row[field];
    if(row.omitted)patch.omitted=true;
    activityPatches.set(index,patch);activityChanged();
  }
  function omitActivity(){
    if(!body.activityOmitted){body.activityOmitted=true;activityChanged()}
  }
  function addActivity(kind,text,at,details){
    if(body.activities.length>=maxActivities){omitActivity();return}
    const index=body.activities.push({kind,text,at,offset:body.text.length,...details})-1;
    patchActivity(index,text);
    return index;
  }
  // Arguments can arrive after the step itself. The last complete ones win.
  function aim(row,e){
    const about=describe(e.target,cwd);
    if(!about)return;
    row.about=about;
    if(redact.sensitive(e.target.command)||redact.sensitive(e.target.path))secretive.add(e.tool);
  }
  // Keep how a command ended, within one budget for the whole turn. Nothing
  // is kept from a step that opens a credential file.
  function excerpt(row,tool,{text,head}){
    if(secretive.has(tool)){
      row.detail=[row.detail,'输出可能含有凭据，未保留'].filter(Boolean).join(' · ');
      return;
    }
    const kept=redact.output(text,{head,...(row.status==='failed'&&{rows:14,max:1200})});
    if(!kept||outputChars+kept.text.length>maxOutputChars)return;
    outputChars+=kept.text.length;
    row.output=kept.text;
    if(kept.cut)row.cut=kept.cut;
  }
  // Parallel tools finish in arbitrary order. Match by the original call,
  // never by the last visible label (several reads may have the same name).
  function toolResult(e){
    const index=operations.get(e.tool);
    const row=body.activities[index];
    if(!row)return;
    if(e.action)row.action=e.action;
    if(e.label)row.text=clean(e.label,200);
    aim(row,e);
    if(e.status){
      row.status=e.status;
      row.elapsed=Math.max(0,Date.now()-row.at);
      operations.delete(e.tool);
    }
    if(e.detail)row.detail=clean(e.detail,180);
    if(e.output)excerpt(row,e.tool,e.output);
    patchActivity(index,'',!!e.label);
  }
  function plan(entries){
    const steps=entries.slice(0,60).map(({content,status})=>({content:clean(content,300),status}));
    if(planIndex===undefined){
      if(steps.length)planIndex=addActivity('plan','工作计划',Date.now(),{entries:steps});
    }else{
      body.activities[planIndex].entries=steps;
      patchActivity(planIndex);
    }
    if(entries.length>steps.length)omitActivity();
  }
  function closeThought(at){
    const phase=body.activityPhase;
    if(phase?.kind!=='thought')return;
    const elapsed=Math.max(0,at-phase.at);
    body.thoughtMs+=elapsed;
    if(phase.index!==undefined){
      body.activities[phase.index].elapsed=elapsed;
      patchActivity(phase.index);
    }
  }
  function setPhase(kind,text,force=false,details){
    const prior=body.activityPhase;
    if(!force&&prior?.kind===kind&&prior.text===text)return false;
    const at=Date.now();
    closeThought(at);
    body.activityPhase=kind?{kind,at,text,...details}:null;
    activityChanged();
    if(kind)phase(kind);
    return true;
  }
  function thought(text){
    setPhase('thought');
    if(typeof text!=='string'||!text)return;
    const index=body.activityPhase.index??=addActivity('thought','',body.activityPhase.at);
    if(index===undefined){omitActivity();return}
    const row=body.activities[index];
    let append=text.slice(0,Math.max(0,maxThoughtChars-thoughtChars));
    if(append.length<text.length&&/[\uD800-\uDBFF]$/.test(append))append=append.slice(0,-1);
    if(append){row.text+=append;thoughtChars+=append.length;patchActivity(index,append)}
    if(append.length<text.length&&!row.omitted){
      row.omitted=true;patchActivity(index);omitActivity();
    }
  }
  function tokens(count){
    if(count>0&&count!==body.thoughtTokens){
      body.thoughtTokens=count;
      activityChanged();
    }
  }
  function receive(e){
    switch(e.type){
      case 'retry':
        return setPhase('retry',e.text,true,e.details);
      case 'stage':
        return setPhase('starting',e.text,false,{stage:e.stage});
      case 'started':
        accept();
        return setPhase('status','等待模型回复');
      case 'thought':
        accept();
        return thought(e.text);
      case 'thought-end':
        if(body.activityPhase?.kind==='thought')setPhase('status','等待模型继续');
        return;
      case 'tool-end':
        if(body.activityPhase?.kind==='tool')setPhase(e.text?'tool':'status',e.text||'等待模型继续');
        return;
      case 'plan':
        accept();
        return plan(e.entries);
      case 'tool-result':
        return toolResult(e);
      case 'tool-phase':
        if(e.tool)toolResult({tool:e.tool,label:e.text,action:e.action,target:e.target});
        accept();
        return setPhase('tool',e.text);
      case 'progress': {
        const text=clean(e.text,200);
        const kind=e.operation?'tool':'status';
        if(e.operation)accept();
        if(!text||!setPhase(kind,text,!!e.operation))return;
        if(e.operation)body.operationCount++;
        const details=e.tool?{action:e.action,status:'running'}:{};
        aim(details,e);
        const index=addActivity(kind,text,body.activityPhase.at,details);
        if(e.tool&&index!==undefined)operations.set(e.tool,index);
      }
    }
  }
  function finish(stopped){
    for(const tool of operations.keys())toolResult({tool,status:stopped?'stopped':'unknown'});
    setPhase(null);
  }
  return {setPhase,tokens,receive,takeChanges,finish};
}

module.exports={start,track,teamTool,toolFailure};
