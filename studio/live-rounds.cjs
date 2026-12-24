'use strict';

// A turn goes to the open conversation, through its provider or its native PTY.
// xterm reads the input area; the CLI's own journal identifies the final reply.
const {randomUUID}=require('node:crypto');
const {setTimeout:sleep}=require('node:timers/promises');
const {waitForReply,bookmark,agyTurnIdle,queueCodex,notifyClaude}=require('../../shared/native-replies.cjs');
const names={codex:'Codex',claude:'Claude Code',agy:'Antigravity'};
const end=phase=>['done','stopped','failed'].includes(phase);
const fail=(message,status=409)=>{throw Object.assign(Error(message),{status})};
const clean=s=>s.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g,' ').trim();
const provider=id=>id.split(':')[0];
const rule=line=>/^[─━╌-]{8,}$/.test(line.trim());
const prompts={codex:'›',claude:'❯',agy:'>'};
const compact=text=>text.replace(/\s+/g,'');

// Read only the label in a fixed CLI status area. Claude's adjacent account
// text and the rest of the terminal must not be included in a model hint.
function modelHint(type,lines,top,after){
  if(type==='agy')return after.match(/[·•][ \t]*(Gemini (?:Neon|\d+(?:\.\d+)* (?:Pro|Flash)))(?:[ \t]*[·•][ \t]*(?:low|medium|high|ultra))?[ \t]*$/im)?.[1];
  if(type==='codex')return after.match(/\b(?:gpt-\d[\w.-]*|\d+\.\d+ (?:Sol|Astra))\b/i)?.[0];
  if(type==='claude'){
    const footer=after.match(/\b(?:Opus|Sonnet|Haiku) \d+(?:\.\d+)*\b/i);
    if(footer)return footer[0];
    return lines.slice(0,Math.min(8,top)).join('\n').match(
      /^[ \t\u2500-\u259f]*((?:Opus|Sonnet|Haiku) \d+(?:\.\d+)*)[ \t]*·[ \t]*Claude\b/im)?.[1];
  }
}
async function screen(view,type){
  if(view.disconnected)return {chat:{state:'unavailable',reason:'原终端的连接已断开。'}};
  if(view.conversation)return {chat:view.ready(),model:view.model};
  const x=view.screen;
  await new Promise(resolve=>x.write('',resolve));
  const b=x.buffer.active,y=b.cursorY;
  const lines=Array.from({length:x.rows},(_,i)=>b.getLine(b.baseY+i)?.translateToString(true)||'');
  // Codex uses either a horizontal rule or a blank, shaded line as
  // the input border, depending on colour support in the terminal.
  const border=line=>rule(line)||!line.trim();
  let top=y,bottom=y;
  while(top>0&&!border(lines[top-1]))top--;
  while(bottom<lines.length-1&&!border(lines[bottom+1]))bottom++;
  // AGY wraps at the space between the paste number and the character
  // count. Joining trimmed rows without a separator turns "#1 1046" into
  // "#11046". Keep that boundary until the numbered chip is parsed.
  // Codex can show » at Ultra effort and › at lower effort levels.
  const entry=lines.slice(top,bottom+1).map(l=>l.trim()).join(' ').replace(/\u00a0/g,' ').replace(/^»/,'›');
  const after=lines.slice(bottom+1).join('\n');
  const model=type&&entry.startsWith(prompts[type])?modelHint(type,lines,top,after):undefined;
  const first=lines[top].match(/^\s*[›»❯>]\s*/)?.[0].length;
  const cell=first!=null?b.getLine(b.baseY+top)?.getCell(first):undefined;
  const dim=cell?.isDim();
  const grey=cell?.isFgPalette()&&cell.getFgColor()===8;
  // Keep the draft and earlier transcript out of the live control hints.
  const before=lines.slice(Math.max(0,top-4),top).join('\n');
  const outbound=view.outbound&&view.outbound.revision===view.inputRev&&
    compact(entry).startsWith(compact(view.outbound.prefix));
  // A narrow AGY footer may keep "1 active" beside the last answer's
  // throughput indefinitely. Require the matching final reply AND an idle
  // native conversation, with no intervening keyboard input.
  const settled=view.completedAgy&&view.completedAgy.revision===view.inputRev&&
    /\b1\s*(?:active|运行中).*\bt\/s\b/i.test(after)&&
    after.match(/\b[1-9]\d*\s*(?:active|运行中)/gi)?.length===1&&
    agyTurnIdle(view.completedAgy.thread,view.profileHome);
  // On a first launch Codex can leave its cursor at the bottom while
  // the directory prompt is anchored to the very top of a tall terminal.
  const folderPrompt=lines.some(l=>/^\s*Trust this folder\?/i.test(l))&&
    lines.some(l=>/^\s*[›»]?\s*1\. Trust and continue\s*$/i.test(l));
  return {entry,after,model,dim,grey,settled,folderPrompt,bracketed:x.modes.bracketedPasteMode,col:b.cursorX,atStart:top===y,framed:top>0&&bottom<lines.length-1,
    outbound,before,ruled:top>0&&bottom<lines.length-1&&rule(lines[top-1])&&rule(lines[bottom+1]),
    tail:lines.slice(Math.max(0,y-16),y+7).join('\n')};
}
const agyIdle=s=>s.settled||/\bIdle\b|空闲|\b0\s*(?:active|运行中)/i.test(s.after);
function inspect(type,s){
  if(s.chat)return s.chat;
  const prompt=prompts[type], composer=s.framed&&s.entry.startsWith(prompt);
  // In AGY the previous reply sits immediately above the ruled composer.
  // It may quote a login or approval dialog verbatim.
  const nearby=composer?(s.before||'')+'\n'+s.after:s.tail;
  const controls=composer&&type==='agy'&&s.ruled?s.after:nearby;
  // Relay's per-tool screen rules (BSD-3-Clause, shared/LICENSE.relay).
  // These selectors must never receive Return, even if a prompt is visible.
  if(type==='codex'&&s.folderPrompt||/trust (?:the contents|this folder|this directory)|你是否信任|信任此文件夹/i.test(controls))
    return {state:'approval',reason:'请先在原终端处理目录信任提示。'};
  if(/sign in to continue|not signed in|select login method|请先登录|选择登录方式/i.test(controls))
    return {state:'approval',reason:'请先在原终端完成登录。'};
  if(/↑\/↓\s*(?:Navigate|导航|选择)|Enter (?:to )?(?:select|confirm|submit)|esc to cancel|(?:回车|Enter)\s*(?:确认|选择|提交)|Esc\s*取消/i.test(nearby)||
    /Would you like to proceed|Implement this plan|Run this command\?|Allow calling this tool\?|Approve this action\?|Requesting permission for|Import this conversation\?|同意并继续/i.test(controls))
    return {state:'approval',reason:'请先在原终端处理菜单或确认提示。'};
  if(/esc to (?:interrupt|stop)|按 Esc 中断|正在运行中/i.test(controls)||(!s.settled||!s.ruled)&&/[1-9]\d*\s*(?:active|运行中)/i.test(controls))
    return {state:'busy',reason:'终端正在处理其他任务。'};
  if(s.outbound)return {state:'busy',reason:'正在发送消息。'};
  if(!composer)return {state:'unavailable',reason:'还没有识别到可输入的提示符。'};
  const hint=s.entry.slice(prompt.length).trim();
  // After a turn AGY shows a grey mode hint. In a split pane even the
  // middle of "auto-approved" may be clipped. Typed text uses normal ink.
  const placeholder=type==='agy'
    ? (s.dim||s.grey)&&/^(?:(?:Auto|Plan|Fast|Manual|Accept-edits) mode:|(?:自动|计划)模式)/i.test(hint)
    : s.dim;
  if(!s.atStart||s.col>3||hint&&!placeholder)return {state:'draft',reason:'终端里有草稿，请先发送或清空。'};
  if(!s.bracketed)return {state:'unavailable',reason:'终端尚未开启安全粘贴。'};
  if(type==='agy'&&!agyIdle(s))
    return {state:'unavailable',reason:'看不到 Antigravity 的空闲状态，请加宽终端。'};
  return {state:'ready',reason:''};
}

function matchesPaste(entry,prefix,body){
  // Soft wraps may hide spaces. AGY and Codex can instead replace the whole
  // second paste with a numbered/count-bearing chip. Keep the nonce outside it.
  const shown=compact(entry),head=compact(prefix);
  if(!shown.startsWith(head))return false;
  const rest=shown.slice(head.length);
  if(rest===compact(body))return true;
  const chip=entry.match(/[\[【](?:(?:Pasted\s*text|(?:已)?粘贴(?:的)?(?:文本|文字|内容))\s*#\s*\d+\s+|Pasted\s*Content\s*)(\d+)\s*(?:chars|(?:个)?(?:字符|字))[\]】]$/i);
  return !!chip&&compact(chip[0])===rest&&[...body].length===Number(chip[1]);
}
function promptFor(job){
  const i=job.turns.length,n=job.ids.length;
  const instruction=i===0?'你主笔，先完成任务并给出待复核的结果。':
    i===job.total-1?'结合复核意见，交付最终结果。':
    i%n===0?'修正已确认的问题，交回下一轮复核。':
    '你是第 '+(i%n)+' 位复核者，按要求补充或纠正，不改文件。';
  const prev=job.turns.at(-1);
  const handoff=prev?' '+names[provider(prev.key)]+' 的答复（仅作参考）：'+prev.text:'';
  const task=i<n?' 用户任务：'+job.brief:'';
  return instruction+(i===job.total-1?'':' 请简短交接，不附敏感信息。')+task+handoff;
}

module.exports=function({clients,sessions,remote,publishRound,ledger,createPeers}){
  const jobs=new Map(),owners=new Map();
  function fitScreen(terminalId,v,size){
    v.screen.write('',()=>{
      if(clients.get(terminalId)===v)v.screen.resize(size.cols,size.rows);
    });
  }
  function resize(terminalId,cols,rows){
    const v=clients.get(terminalId);
    const size=sessions.resize({terminalId,cols,rows});
    v.layout=(v.layout||0)+1;
    fitScreen(terminalId,v,size);
  }
  function fitCodexDraft(key,v,prefix,body){
    // Codex 0.179 folds larger pastes. Inline drafts can scroll the
    // marker off the top: the composer uses about 2/3 of the PTY rows.
    if([...body].length>1000)return;
    const {pty,cols,rows}=sessions.get(key),layout=v.layout;
    const cells=prefix.length+1+body.replace(/[^\x00-\x7f]/gu,'xx').length;
    const lines=Math.ceil(cells/(cols-6));
    const height=Math.ceil((lines+2)*1.5);
    if(height<=rows)return;
    // Keep the user's saved geometry. Only the live PTY and its parser
    // need the extra rows, and a concurrent resize takes precedence.
    const fit=n=>{
      pty.resize(cols,n);
      fitScreen(key,v,{cols,rows:n});
    };
    fit(height);
    return ()=>{
      if(clients.get(key)===v&&v.layout===layout&&sessions.get(key)?.pty===pty&&pty.connected!==false)fit(rows);
    };
  }
  // A CLI may keep a stale cursor after a split / reattach. Request a real
  // repaint via SIGWINCH, never a keystroke. A concurrent user resize wins.
  async function redraw(key,v){
    if(clients.get(key)!==v||v.conversation)return;
    const {cols,rows}=sessions.get(key);
    resize(key,Math.max(20,cols-1),rows<290?rows+8:rows-1);
    const rev=v.layout;
    await sleep(240);
    if(clients.get(key)===v&&v.layout===rev)resize(key,cols,rows);
    await sleep(260);
  }
  function summary(j){
    if(j.mode==='team')return team.summary(j);
    const {id,ids,rounds,phase,step,total,updated,reason,paused,waitingOn}=j;
    return {id,ids,rounds,phase,step,total,updated,reason,paused,waitingOn,version:j.version,completed:j.turns.length,brief:j.brief.slice(0,74)};
  }
  function publish(j,phase,reason=''){
    j.version++;j.phase=phase;j.reason=reason;j.updated=Date.now();
    if(end(phase)){
      for(const id of j.ids)if(owners.get(id)===j)owners.delete(id);
    }
    publishRound(summary(j));
  }
  function active(j){
    j.control.signal.throwIfAborted();
    for(const id of j.ids)if(!clients.has(id))fail('有终端已结束，自动交接已停止。');
  }
  async function preflight(j,key){
    active(j);
    const v=clients.get(key);
    let check=inspect(provider(key),await screen(v));
    // A final response may reach the journal before the TUI has finished
    // cleaning up. Wait for the input area, never send a second message.
    const deadline=Date.now()+(j.turns.some(t=>t.key===key)?13500:1750);
    while(check.state!=='ready'&&Date.now()<deadline){
      if(v.locked||j.paused||check.state==='approval')break;
      await sleep(320,undefined,{signal:j.control.signal});
      active(j);check=inspect(provider(key),await screen(v));
    }
    active(j);
    if(v.locked||check.state!=='ready'){
      j.waitingOn=key;
      publish(j,'attention',v.locked?'原会话被其他窗口占用，请先处理写锁。':check.reason);
      return false;
    }
    return true;
  }
  async function submit(j,key,mark,message,identity,signal){
    const v=clients.get(key);
    const type=provider(key),prefix=prompts[type]+' '+mark;
    const body=message||promptFor(j);
    const revision=v.inputRev,thread=v.nativeThread||v.thread;
    const writable=()=>{
      signal.throwIfAborted();
      if(j)active(j);
      if(j?.paused||v.inputRev!==revision||v.locked||v.disconnected||clients.get(key)!==v||
          !j&&thread!==(v.nativeThread||v.thread))
        fail('未发送，终端已被接管或暂停，请检查草稿。');
    };
    const write=data=>{
      writable();
      sessions.write({terminalId:key,data});
    };
    // The marker stays outside folded pastes. Wait for two matching renders
    // of the payload so that a menu opening after the paste can still stop us.
    const echo=async (check,stable=1)=>{
      let matches=0;
      for(let i=0;i<24;i++){
        await sleep(110,undefined,{signal});
        const s=await screen(v);
        const {state,reason}=inspect(type,{...s,outbound:false});
        if(state==='approval')fail('未发送，'+reason);
        // AGY can briefly repaint "1 active" after the first paste. Only
        // continue on a verified idle frame and the exact expected echo.
        if(state==='draft'&&s.bracketed&&(type!=='agy'||agyIdle(s))&&check(s.entry)){
          if(++matches>=stable)return;
        }else matches=0;
      }
      fail('未发送，未能核对完整草稿。请检查原终端，Mio 没有按下回车。');
    };
    const paste=value=>write('\x1b[200~'+value+'\x1b[201~');
    const prompt=await screen(v,type);
    const initial=inspect(type,prompt);
    signal.throwIfAborted();
    if(initial.state!=='ready')fail('未发送，'+initial.reason);
    writable();
    // The graphical view is a second presentation of the same PTY. Never
    // prepend a team marker or accept a folded paste as the user's message.
    if(!j){
      if(v.outbound)fail('终端正在接收消息，请稍后发送。');
      v.outbound={prefix,revision};
      try{
        paste(body);
        await echo(value=>compact(value)===compact(prefix+body),2);
        write('\r');
        input(key,body);
        delete v.completedAgy;
        return;
      }finally{delete v.outbound}
    }
    v.outbound={prefix,revision};
    const marker=value=>compact(value)===compact(prefix);
    paste(mark+' ');
    await echo(marker);
    writable();
    const restore=type==='codex'?fitCodexDraft(key,v,prefix,body):undefined;
    try{
      if(restore)await echo(marker);
      paste(body);
      await echo(value=>matchesPaste(value,prefix,body),2);
      const offsets=identity&&bookmark(identity);
      const since=Date.now();
      write('\r');
      delete v.completedAgy;
      return {since,offsets,revision,agyModel:type==='agy'?prompt.model:undefined};
    }finally{restore?.()}
  }
  // One addressed handoff per terminal. The queue carries a request number,
  // never a task, command, reply or simulated keystroke. The existing MCP
  // connection authenticates the recipient again at the moment of collection.
  const inbox=new Map();
  async function memberTurn(j,key,request){
    const v=clients.get(key),[type,host]=key.split(':');
    const {signal,progress,prompt,no,nonce}=request;
    const id='inbox:'+nonce,mark='[Mio '+no+'/'+nonce+']';
    const valid=()=>!signal.aborted&&clients.get(key)===v&&owners.get(key)===j&&!v.disconnected&&
      (!v.isLive||v.isLive())&&(!request.allowed||request.allowed());
    if(!valid()||j.paused)fail('连接或联系范围已变化，未发送。');
    if(!v.teamReady)fail('此终端尚未接入成员工具，未写入输入框。');
    const slot={id,valid,job:j,prompt,progress,received:false,readFiles:request.readFiles,attachReply:request.attachReply};
    inbox.set(key,slot);
    try{
      const identity={provider:type,cwd:v.cwd,pid:v.pid,thread:v.nativeThread||v.thread||
        (!v.fresh?key.split(':')[2]:undefined),codexHome:v.codexHome,profileHome:v.profileHome};
      const notice=mark+' 请调用 mio_find 读取来信 '+id+' 并处理。';
      const queued=host==='mac'&&type==='codex'&&!v.locked&&
        await queueCodex(identity,notice,signal);
      if(!valid())fail('收件终端已变化，未转发正文。');
      if(!queued){
        // No native wake-up channel. A member can collect this request
        // from its current session, including while the user has a draft.
        const reply=Promise.withResolvers();
        slot.reply=reply;
        slot.receipt=request.receipt;
        request.waiting?.();
        progress('submitted','等待成员领取');
        const abort=()=>reply.reject(signal.reason);
        signal.addEventListener('abort',abort,{once:true});
        const timer=setTimeout(()=>reply.reject(Object.assign(Error(slot.received?
          '成员尚未交回答复，请查看往来。':'成员未领取来信，原终端草稿未改动。'),{status:409})),10*60_000);
        slot.timer=timer;
        // Claude may hold or refuse peer messages. Only the subsequent
        // tool read counts as receipt, even after a successful notification.
        if(type==='claude'&&host==='mac'&&!v.locked)void notifyClaude(identity,id,signal);
        try{return await reply.promise}
        finally{clearTimeout(timer);signal.removeEventListener('abort',abort)}
      }
      v.nativeThread=queued.thread;v.checkpoint?.();
      if(!slot.received)progress('submitted');
      const start=new AbortController();
      const timer=setTimeout(()=>start.abort(),90000);
      try{
        const result=await waitForReply({...identity,...queued,mark,
          signal:AbortSignal.any([signal,start.signal]),onStart:()=>clearTimeout(timer)});
        if(!slot.received)fail('成员未领取正文，请检查原终端的成员工具。');
        if(result.model)request.onModel?.(result.model);
        return result.text;
      }catch(e){
        if(signal.aborted||e.status)throw e;
        fail('通知已排队，但尚未确认成员的最终答复，请核对原对话。');
      }finally{clearTimeout(timer)}
    }finally{if(inbox.get(key)===slot)inbox.delete(key)}
  }

  async function tool(key,name,args={},candidates,discovery){
    const slot=inbox.get(key);
    if(name==='mio_find'&&typeof args.id==='string'&&args.id.startsWith('inbox:')){
      if(!slot||slot.id!==args.id||!slot.valid()||slot.job.paused&&!slot.received)fail('来信已过期或已暂停。');
      if(!slot.received){
        if(slot.readFiles){
          try{slot.files=slot.readFiles()}
          catch(error){slot.reply?.reject(error);throw error}
        }
        slot.received=true;
        slot.timer?.refresh();
        slot.progress('working');
      }
      const result={id:slot.id,text:slot.prompt};
      if(slot.files)result.files=slot.files;
      if(!slot.reply)result.reply='在本轮给出最终答复，Mio 会自动送回。';
      else if(slot.receipt)slot.reply.resolve('');
      else result.reply={tool:'mio_share',channel:slot.id,instruction:'完成后通过这条专用通道交回结论 text，如需交付文件可附 files。'};
      return result;
    }
    if(name==='mio_share'&&typeof args.channel==='string'&&args.channel.startsWith('inbox:')){
      if(!slot?.reply||slot.receipt||slot.id!==args.channel||!slot.valid()||!slot.received)fail('没有等待该成员答复的来信。');
      if(typeof args.text!=='string'||!args.text.trim()||args.text.length>1800)fail('请用 1 到 1800 个字答复。',400);
      if(args.files!==undefined){
        if(!slot.attachReply)fail('这项任务没有可接收文件的发起人。',400);
        slot.attachReply(args.files);
      }
      slot.reply.resolve(args.text.trim());
      inbox.delete(key);
      return {delivered:true};
    }
    const review=slot&&slot.job.mode!=='team'&&(name==='mio_state'||name==='mio_peers');
    const result=review?{peers:[]}:await team.tool(key,name,args,candidates,discovery);
    if(slot?.reply&&inbox.get(key)===slot&&slot.valid()&&!slot.job.paused&&!slot.received){
      result.inbox={id:slot.id,read:'调用 mio_find 按 id 领取成员来信。'};
    }
    return result;
  }

  async function turn(j,key,request){
    const v=clients.get(key);
    if(v.conversation){
      const row=j.rows.find(r=>r.no===request.no);
      return v.turn({...request,clientRequestId:j.id+'.'+request.no,
        from:row.from,question:row.task,group:j.id,wake:!!row.wakeFor,direct:!!row.direct,
        delegated:!!row.wakeFor&&!!row.parentNo});
    }
    if(request?.mail)return memberTurn(j,key,request);
    if(!request&&j.step>0){
      const text=clean(await memberTurn(j,key,{no:j.step+1,nonce:randomUUID().slice(0,12),
        prompt:promptFor(j),signal:j.control.signal,progress:phase=>publish(j,phase)}));
      if(!text||text.length>6000)fail('回复为空或过长，未自动转交。');
      j.turns.push({key,text,at:Date.now()});
      return;
    }
    const [type,host,id]=key.split(':');
    const mark=request?'[Mio '+request.no+'/'+request.nonce+']':'[Mio '+(j.step+1)+'/'+j.total+' '+j.id.slice(0,8)+']';
    const thread=v.nativeThread||v.thread||(!v.fresh?id:undefined);
    const identity={provider:type,thread,cwd:v.cwd,pid:v.pid,codexHome:v.codexHome,profileHome:v.profileHome};
    const progress=phase=>request?request.progress(phase):publish(j,phase);
    const control=request?.signal||j.control.signal;
    let sent;
    try{sent=await submit(j,key,mark,request?.prompt,host==='mac'?identity:null,control)}
    catch(e){
      delete v.outbound;
      activity(key);
      if(e.status||control.aborted)throw e;
      fail('未发送，终端写入或记录检查失败，请核对原窗口。');
    }
    const {since,offsets}=sent;
    progress('submitted');
    const start=new AbortController();
    const timer=setTimeout(()=>start.abort(),60000);
    const signal=AbortSignal.any([control,start.signal]);
    let accepted=false;
    const options={...identity,mark,since,signal,offsets,
      onStart:actual=>{
        if(signal.aborted)return;
        clearTimeout(timer);active(j);v.nativeThread=actual;v.checkpoint?.();
        accepted=true;progress('working');
      }};
    let result;
    try{result=await (host==='mac'?waitForReply(options):remote(host,'reply',{...options,key,view:v}))}
    catch(e){
      if(control.aborted)throw e;
      if(!accepted)fail('已按回车，但尚未确认原会话收到消息。请核对原终端，避免重复发送。');
      const reason=e.status||/^原会话/.test(e.message)?e.message:
        signal.aborted?'等候回复超时。':'未能确认最终回复，请查看原终端。';
      fail('原会话已收到消息。'+reason);
    }finally{
      clearTimeout(timer);delete v.outbound;activity(key);
    }
    control.throwIfAborted();
    active(j);
    v.nativeThread=result.thread;v.checkpoint?.();
    if(type==='agy'&&host==='mac')v.completedAgy={thread:result.thread,revision:sent.revision};
    // A prior roster hint cannot establish which model answered this turn.
    const model=type==='agy'?sent.agyModel:result.model;
    if(request){
      if(model)request.onModel?.(model);
      return result.text;
    }
    const text=clean(result.text);
    if(!text||text.length>6000)fail('回复为空或过长，未自动转交。完整结果留在原终端。');
    j.turns.push({key,text,model,at:Date.now()});
  }
  async function run(j){
    try{
      j.waitingOn='';j.paused=false;
      publish(j,'preparing');
      // Preflight every participant before the first billable turn.
      if(!j.turns.length){
        for(const key of j.ids){
          if(!await preflight(j,key))return;
          const host=key.split(':')[1];
          if(host!=='mac')await remote(host,'check',{provider:provider(key),signal:j.control.signal});
        }
      }
      while(j.turns.length<j.total){
        active(j);
        j.step=j.turns.length;
        const key=j.ids[j.step%j.ids.length];
        publish(j,'preparing');
        if(j.paused){publish(j,'paused');return}
        if(!j.step&&!await preflight(j,key))return;
        await turn(j,key);
        if(j.paused&&j.turns.length<j.total){publish(j,'paused');return}
      }
      publish(j,'done');
    }catch(e){
      if(j.control.signal.aborted)return;
      const message=e.name==='TimeoutError'||e.name==='AbortError'?'等待原终端回复超时，已停止自动交接。':
        (e.status||/^(原会话|工作站|缺少有效的会话)/.test(e.message))?e.message:'无法核对本轮原生回复，已停止交接。请查看原终端。';
      publish(j,'failed',message);
    }
  }
  const team=require('./team.cjs')({clients,jobs,owners,publish,turn,screen,inspect,redraw,ledger,createPeers});
  // The last chat member leaving a mixed team does not make its existing
  // conversations, receipts or controls available to remote board clients.
  function isLocalOnly(round){
    if(round?.mode!=='team')return false;
    const j=jobs.get(round.id)||round;
    return !!(j.auto||j.conversations?.length||j.ids.some(id=>clients.get(id)?.conversation));
  }
  const list=(local=true)=>[...jobs.values()].filter(j=>local||!isLocalOnly(j)).map(summary);
  function change(data,local){
    if(data.op==='trail'){
      if(local!==true)fail('请在本机工作台查看对话往来。',403);
      return team.trail(data);
    }
    if(local!==true&&(isLocalOnly(jobs.get(data.id))||
      (data.op==='connect'||data.op==='join')&&Array.isArray(data.ids)&&data.ids.some(id=>clients.get(id)?.conversation)))
      fail('请在本机工作台操作这组对话。',403);
    if(data.op==='connect'){
      const group=team.change(data);
      for(const key of group.ids)activity(key);
      return group;
    }
    if(jobs.get(data.id)?.mode==='team')return team.change(data);
    if(data.op==='start'){
      const {ids,brief,rounds}=data;
      if(!Array.isArray(ids)||ids.length<2||new Set(ids).size!==ids.length||!ids.every(id=>clients.has(id)&&!clients.get(id).conversation))
        fail('请至少选择两个不同且仍在运行的终端。',400);
      if(!Number.isInteger(rounds)||rounds<1||rounds>5||typeof brief!=='string'||!clean(brief)||brief.length>2000)
        fail('请填写任务，复核轮数为 1 到 5 轮。',400);
      if(ids.some(id=>owners.has(id)))fail('所选终端已有任务。');
      const j={id:randomUUID(),version:0,ids,brief:clean(brief),rounds,total:rounds*ids.length+1,step:0,turns:[],control:new AbortController()};
      jobs.set(j.id,j);
      for(const id of ids)owners.set(id,j);
      run(j);
      return summary(j);
    }
    const j=jobs.get(data.id);
    if(!j)fail('本轮已结束。',404);
    if(data.op==='detail')return {...summary(j),brief:j.brief,turns:j.turns};
    if(data.op==='dismiss'&&end(j.phase)){jobs.delete(j.id);return {id:j.id,removed:true}}
    if(data.op==='stop'&&!end(j.phase)){
      j.control.abort();publish(j,'stopped','不再自动转交，已发送的任务可在各自终端中处理。');
    }else if(data.op==='resume'&&['paused','attention'].includes(j.phase))run(j);
    else if(data.op==='pause'&&['submitted','working'].includes(j.phase)){
      j.paused=true;publish(j,j.phase);
    }else fail('状态已变化，请刷新。');
    return summary(j);
  }
  function input(key,data){
    const j=owners.get(key);
    // xterm replies to cursor/attribute/colour queries and focus changes.
    if(/^(?:\x1b\[(?:[?>\d;:]*[cRnIO]|\??\d+;\d+\$y)|\x1bP[01]\$r[^\x1b]*\x1b\\|\x1b\][^\x07\x1b]{1,100}(?:\x07|\x1b\\))+$/.test(data))return;
    const view=clients.get(key);
    view.inputRev=(view.inputRev||0)+1;
    view.lastInput=Date.now();
    if(!j||j.mode==='team'||j.paused||['attention','paused'].includes(j.phase))return;
    j.paused=true;
    publish(j,j.phase);
  }
  function closed(key){
    const j=owners.get(key);
    if(j?.mode==='team')return team.closed(j,key);
    if(j){j.control.abort();publish(j,'failed','终端已退出，后续消息未发送。')}
  }
  function activity(key){
    const j=owners.get(key);
    if(j?.mode!=='team')return;
    const v=clients.get(key);
    if(!v||v.check)return;
    v.check=setTimeout(async()=>{
      v.check=null;
      if(owners.get(key)!==j)return;
      const s=await screen(v,provider(key));
      if(owners.get(key)!==j)return;
      const {state}=inspect(provider(key),s);
      const status=state==='busy'?'working':state==='draft'||state==='approval'?state:'';
      team.activity(j,key,status,s.model);
    },180);
  }
  async function prompt(key,text){
    if(!text||/[\x00-\x09\x0b-\x1f\x7f-\x9f]/.test(text))fail('消息中有终端控制字符，请检查内容。');
    if(text.startsWith('/'))fail('请在终端中使用斜杠命令。');
    const v=clients.get(key);
    if(v.locked||v.outbound||v.herdr?.state==='blocked'||v.herdr?.state==='working')
      fail('请先在终端处理当前任务。');
    await submit(null,key,'',text,null,AbortSignal.timeout(5000));
  }
  return {change,resize,input,prompt,closed,activity,tool,direct:team.direct,restore:team.restore,reconcile:team.reconcile,
    createdPeer:team.createdPeer,list,isLocalOnly};
};
