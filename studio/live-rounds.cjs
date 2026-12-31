'use strict';

// A turn goes to the open conversation, through its provider or its native PTY.
// xterm reads the input area; the CLI's own journal identifies the final reply.
const {setTimeout:sleep}=require('node:timers/promises');
const {waitForReply,bookmark,agyTurnIdle,queueCodex,notifyClaude}=require('../../shared/native-replies.cjs');
const end=phase=>['done','stopped','failed'].includes(phase);
const fail=(message,status=409)=>{throw Object.assign(Error(message),{status})};
const provider=id=>id.split(':')[0];
const {oneLine}=require('./team-rules.cjs');
// How long a letter may wait to be claimed, how long a claimed one may go
// without activity, and how long a queued Codex notice may wait for its turn.
const UNCLAIMED=10*60_000,CLAIMED=60*60_000,QUEUED=2*60*60_000;
function alive(pid){
  if(!Number.isSafeInteger(pid)||pid<=0)return true;
  try{process.kill(pid,0);return true}catch(e){return e.code==='EPERM'}
}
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
    return {state:'approval',hold:'trust',reason:'请先在原终端处理目录信任提示。'};
  if(/sign in to continue|not signed in|select login method|请先登录|选择登录方式/i.test(controls))
    return {state:'approval',hold:'login',reason:'请先在原终端完成登录。'};
  if(/↑\/↓\s*(?:Navigate|导航|选择)|Enter (?:to )?(?:select|confirm|submit)|esc to cancel|(?:回车|Enter)\s*(?:确认|选择|提交)|Esc\s*取消/i.test(nearby)||
    /Would you like to proceed|Implement this plan|Run this command\?|Allow calling this tool\?|Approve this action\?|Requesting permission for|Import this conversation\?|同意并继续/i.test(controls))
    return {state:'approval',hold:'menu',reason:'请先在原终端处理菜单或确认提示。'};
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
module.exports=function({clients,sessions,remote,publishRound,ledger,createPeers}){
  const jobs=new Map(),owners=new Map();
  // Membership, tickets and permissions use the dialog id. A live handoff
  // changes only where we read the screen and deliver the next request.
  function endpoint(key){
    const v=clients.get(key);
    return v?.terminal||v;
  }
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
  function publish(j,phase,reason=''){
    j.version++;j.phase=phase;j.reason=reason;j.updated=Date.now();
    if(end(phase)){
      for(const id of j.ids)if(owners.get(id)===j)owners.delete(id);
    }
    publishRound(team.summary(j));
  }
  function active(j){
    j.control.signal.throwIfAborted();
    for(const id of j.ids)if(!clients.has(id))fail('有终端已结束，自动交接已停止。');
  }
  async function submit(j,key,mark,message,identity,signal){
    const v=clients.get(key);
    const type=provider(key),prefix=prompts[type]+' '+mark;
    const body=message;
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
    const v=endpoint(key),[type,host]=key.split(':');
    const {signal,progress,prompt,no,nonce}=request;
    const id='inbox:'+nonce,mark='[Mio '+no+'/'+nonce+']';
    const valid=()=>!signal.aborted&&endpoint(key)===v&&owners.get(key)===j&&!v.disconnected&&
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
        // An unclaimed letter expires after 10 minutes. A claimed one is a
        // lease: it lasts while the member's terminal stays connected and is
        // renewed by each of its tool calls, so long work does not expire.
        slot.renew=ms=>{
          clearTimeout(slot.timer);
          slot.timer=setTimeout(()=>reply.reject(Object.assign(Error(slot.received?
            '成员领取后长时间没有交回答复，请查看往来。':'成员未领取来信，原终端草稿未改动。'),
            {status:409,deliveryUnknown:slot.received})),ms);
        };
        slot.renew(UNCLAIMED);
        const lease=setInterval(()=>{
          if(slot.received&&!valid())reply.reject(Object.assign(Error('成员终端已断开，答复未交回。'),{status:409,deliveryUnknown:true}));
        },5000);
        // Claude may hold or refuse peer messages. Only the subsequent
        // tool read counts as receipt, even after a successful notification.
        if(type==='claude'&&host==='mac'&&!v.locked)void notifyClaude(identity,id,signal);
        try{return await reply.promise}
        finally{clearTimeout(slot.timer);clearInterval(lease);signal.removeEventListener('abort',abort)}
      }
      v.nativeThread=queued.thread;v.checkpoint?.();
      if(!slot.received)progress('submitted','已排入成员的队列');
      // A busy Codex consumes its queue only after its current turn. That
      // turn can run for a long time, so being busy is not a failure. Stop
      // waiting only when the terminal that holds the queue has exited.
      const gone=new AbortController();
      let started=false;
      const busy=setTimeout(()=>{if(!started&&!slot.received)progress('submitted','成员正忙，来信已在其队列中等待')},90000);
      const queuedAt=Date.now();
      const watch=setInterval(()=>{
        if(!started&&(!alive(identity.pid)||Date.now()-queuedAt>QUEUED))gone.abort();
      },5000);
      try{
        const result=await waitForReply({...identity,...queued,mark,
          signal:AbortSignal.any([signal,gone.signal]),onStart:()=>{started=true;clearTimeout(busy)}});
        if(!slot.received)throw Object.assign(Error('成员未领取正文，请检查原终端的成员工具。'),{status:409,unopened:true});
        if(result.model)request.onModel?.(result.model);
        return result.text;
      }catch(e){
        if(signal.aborted||e.status)throw e;
        if(gone.signal.aborted&&!started&&!slot.received)
          throw Object.assign(Error(alive(identity.pid)?'成员一直在忙，排队的通知尚未被处理，未转发正文。':
            '成员终端已退出，排队的通知没有被处理，未转发正文。'),{status:409,unopened:true});
        throw Object.assign(Error('通知已排队，但尚未确认成员的最终答复，请核对原对话。'),{status:409,deliveryUnknown:true});
      }finally{clearTimeout(busy);clearInterval(watch)}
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
        slot.renew?.(CLAIMED);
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
    // The member is still working on the letter it collected. Each of its
    // tool calls renews the claim, so a long task does not expire mid-way.
    if(slot?.received&&inbox.get(key)===slot)slot.renew?.(CLAIMED);
    const result=await team.tool(key,name,args,candidates,discovery);
    if(slot?.reply&&inbox.get(key)===slot&&slot.valid()&&!slot.job.paused&&!slot.received){
      result.inbox={id:slot.id,read:'调用 mio_find 按 id 领取成员来信。'};
    }
    return result;
  }

  async function turn(j,key,request){
    const v=endpoint(key);
    if(v.conversation){
      const row=j.rows.find(r=>r.no===request.no);
      return v.turn({...request,clientRequestId:j.id+'.'+request.no,
        from:row.from,question:row.task,group:j.id,wake:!!row.wakeFor,direct:!!row.direct,
        delegated:!!row.wakeFor&&!!row.parentNo});
    }
    if(request.mail)return memberTurn(j,key,request);
    const [type,host,id]=key.split(':');
    const mark='[Mio '+request.no+'/'+request.nonce+']';
    const thread=v.nativeThread||v.thread||(!v.fresh?id:undefined);
    const identity={provider:type,thread,cwd:v.cwd,pid:v.pid,codexHome:v.codexHome,profileHome:v.profileHome};
    const {progress,signal:control}=request;
    let sent;
    // A line break typed into a TUI would submit early. Fold only here.
    try{sent=await submit(j,v.id,mark,oneLine(request.prompt),host==='mac'?identity:null,control)}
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
    if(model)request.onModel?.(model);
    return result.text;
  }

  const team=require('./team.cjs')({clients,endpoint,jobs,owners,publish,turn,screen,inspect,redraw,ledger,createPeers});
  // The last chat member leaving a mixed team does not make its existing
  // conversations, receipts or controls available to remote board clients.
  function isLocalOnly(round){
    if(round?.mode!=='team')return false;
    const j=jobs.get(round.id)||round;
    return !!(j.auto||j.conversations?.length||j.ids.some(id=>clients.get(id)?.conversation));
  }
  const list=(local=true)=>[...jobs.values()].filter(j=>local||!isLocalOnly(j)).map(team.summary);
  // A board that opened before a handoff may still submit physical
  // terminal ids. Resolve the entire action against one set of members.
  function change(data,local){
    const seat=clients.address;
    if(data.op==='trail'){
      if(local!==true)fail('请在本机工作台查看对话往来。',403);
      return team.trail({...data,key:seat(data.key)});
    }
    if(Array.isArray(data.ids))data.ids=data.ids.map(seat);
    if(data.op==='ask')data.to=seat(data.to);
    if(data.draft)data.draft={...data.draft,to:seat(data.draft.to)};
    if(data.op==='plan'||data.op==='runFlow'){
      if(Array.isArray(data.edges))data.edges=data.edges.map(e=>({from:seat(e?.from),to:seat(e?.to)}));
      if(data.returnTo)data.returnTo=seat(data.returnTo);
      for(const field of ['roles','aliases']){
        const values=data[field];
        if(values&&typeof values==='object'&&!Array.isArray(values))
          data[field]=Object.fromEntries(Object.entries(values).map(([key,value])=>[seat(key),value]));
      }
    }
    if(local!==true&&(isLocalOnly(jobs.get(data.id))||
      (data.op==='connect'||data.op==='join')&&Array.isArray(data.ids)&&data.ids.some(id=>clients.get(id)?.conversation)))
      fail('请在本机工作台操作这组对话。',403);
    if(data.op==='connect'){
      const group=team.change(data);
      for(const key of group.ids)activity(key);
      return group;
    }
    if(!jobs.has(data.id))fail('本轮已结束。',404);
    return team.change(data);
  }
  function input(key,data){
    // Terminal replies, focus reports and SGR pointer events are not edits.
    if(/^(?:\x1b\[(?:[?>\d;:]*[cRnIO]|\??\d+;\d+\$y|<\d+;\d+;\d+[Mm])|\x1bP[01]\$r[^\x1b]*\x1b\\|\x1b\][^\x07\x1b]{1,100}(?:\x07|\x1b\\))+$/.test(data))return;
    const view=clients.get(key);
    view.inputRev=(view.inputRev||0)+1;
    view.lastInput=Date.now();
  }
  function closed(key,detached){
    const origin=clients.get(key)?.origin;
    if(origin)inbox.get(origin)?.reply?.reject(Object.assign(Error('原终端已结束，请在对话中核对来信。'),{status:409}));
    const j=owners.get(key);
    if(j)return team.closed(j,key,detached);
  }
  function activity(id){
    const key=clients.address(id),j=owners.get(key);
    if(!j)return;
    const v=endpoint(key);
    if(!v||v.check)return;
    v.check=setTimeout(async()=>{
      v.check=null;
      if(owners.get(key)!==j||endpoint(key)!==v)return;
      const s=await screen(v,provider(key));
      if(owners.get(key)!==j||endpoint(key)!==v)return;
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
  return {change,resize,input,prompt,closed,activity,tool,direct:team.direct,restore:team.restore,registered:team.registered,reconcile:team.reconcile,
    createdPeer:team.createdPeer,list,isLocalOnly,hasPending:team.hasPending,canRetryDirect:team.canRetryDirect,
    hasDirectRetry:team.hasDirectRetry,retryDirect:team.retryDirect};
};
// Reading a screen is worth testing without a terminal behind it.
module.exports.inspect=inspect;
