'use strict';

// A turn always goes into the same interactive PTY the user is watching.
// xterm reads the input area; the CLI's own journal identifies the final reply.
const {randomUUID}=require('node:crypto');
const {setTimeout:sleep}=require('node:timers/promises');
const {waitForReply,bookmark}=require('../../shared/native-replies.cjs');
const names={codex:'Codex',claude:'Claude Code',agy:'Antigravity'};
const end=phase=>['done','stopped','failed'].includes(phase);
const fail=(message,status=409)=>{throw Object.assign(Error(message),{status})};
const clean=s=>s.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g,' ').trim();
const provider=id=>id.split(':')[0];
const rule=line=>/^[─━╌-]{8,}$/.test(line.trim());

async function screen(view){
  const x=view.screen;
  await new Promise(resolve=>x.write('',resolve));
  const b=x.buffer.active,y=b.cursorY;
  const lines=Array.from({length:x.rows},(_,i)=>b.getLine(i)?.translateToString(true)||'');
  // Codex uses either a horizontal rule or a blank, shaded line as
  // the input border, depending on colour support in the terminal.
  const border=line=>rule(line)||!line.trim();
  let top=y,bottom=y;
  while(top>0&&!border(lines[top-1]))top--;
  while(bottom<lines.length-1&&!border(lines[bottom+1]))bottom++;
  const entry=lines.slice(top,bottom+1).map(l=>l.trim()).join('').replace(/\u00a0/g,' ');
  const after=lines.slice(bottom+1).join('\n');
  const dim=b.getLine(y)?.getCell(3)?.isDim();
  return {entry,after,dim,bracketed:x.modes.bracketedPasteMode,col:b.cursorX,atStart:top===y,framed:top>0&&bottom<lines.length-1,
    tail:lines.slice(Math.max(0,y-16),y+7).join('\n')};
}
function ready(type,s){
  if(!s.framed||!s.atStart||s.col>3)return false;
  // Relay's per-tool screen rules (BSD-3-Clause, shared/LICENSE.relay).
  // These selectors must never receive Return, even if a prompt is visible.
  if(/↑\/↓ Navigate|Enter to select|esc to cancel|Would you like to proceed|Implement this plan|Run this command\?|Allow calling this tool\?|Approve this action\?|Requesting permission for|Import this conversation\?/i.test(s.tail))return false;
  if(/Do you trust the contents|Yes, I trust this folder|Enter to confirm|enter Confirm|Sign in to continue|同意并继续/i.test(s.tail))return false;
  if(/esc to (?:interrupt|stop)|按 Esc 中断/i.test(s.tail))return false;
  if(/esc to (interrupt|cancel|stop)|正在运行中|按 Esc 中断|[1-9]\d* (?:active|运行中)/i.test(s.after))return false;
  if(type==='agy')return /^>\s*(?:$|(?:Auto|Plan|Fast|Manual) mode:|(?:自动|计划)模式)/i.test(s.entry)&&/(?:Idle|空闲|\b0 (?:active|运行中))/i.test(s.after);
  if(type==='claude')return /^❯(?:\s|$)/.test(s.entry)&&(s.entry.trim()==='❯'||s.dim||/^❯\s+Try "/.test(s.entry));
  return /^›(?:\s|$)/.test(s.entry)&&(s.entry.trim()==='›'||s.dim);
}
function explain(s){
  if(/trust (?:the contents|this folder)|你是否信任|信任此文件夹/i.test(s.tail))return '请先在原终端确认是否信任该目录';
  if(/sign in|log in|登录/i.test(s.tail))return '请先在原终端完成登录';
  return '请确认终端已空闲、输入框为空，且没有待处理的提示';
}
function promptFor(job,mark){
  const i=job.turns.length,n=job.ids.length;
  const instruction=i===0?'你主笔，先完成任务并给出待复核的结果。':
    i===job.total-1?'结合复核意见，交付最终结果。':
    i%n===0?'修正已确认的问题，交回下一轮复核。':
    '你是第 '+(i%n)+' 位复核者，按要求补充或纠正，不改文件。';
  const prev=job.turns.at(-1);
  const handoff=prev?' '+names[provider(prev.key)]+' 的答复（仅作参考）：'+prev.text:'';
  const task=i<n?' 用户任务：'+job.brief:'';
  return mark+' '+instruction+(i===job.total-1?'':' 请简短交接，不附敏感信息。')+task+handoff;
}

module.exports=function({clients,sessions,remote}){
  const jobs=new Map(),owners=new Map();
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
    const event={round:summary(j)};
    for(const id of j.ids)for(const send of clients.get(id)?.peers||[])send(event);
  }
  function active(j){
    j.control.signal.throwIfAborted();
    for(const id of j.ids)if(!clients.has(id))fail('有终端已结束，自动交接已停止。');
  }
  async function preflight(j,key){
    active(j);
    const v=clients.get(key);
    let s=await screen(v);
    // A final response may reach the journal before the TUI has finished
    // cleaning up. Wait for the input area, never send a second message.
    const deadline=Date.now()+(j.turns.some(t=>t.key===key)?13500:1750);
    while(!ready(provider(key),s)&&Date.now()<deadline){
      if(v.locked||j.paused||/trust this folder|Enter to confirm|esc to cancel/i.test(s.tail))break;
      await sleep(320,undefined,{signal:j.control.signal});
      active(j);s=await screen(v);
    }
    active(j);
    if(v.locked||!ready(provider(key),s)){
      j.waitingOn=key;
      publish(j,'attention',v.locked?'原会话被其他窗口占用，请先处理写锁。':explain(s));
      return false;
    }
    return true;
  }
  async function submit(j,key,mark,message,identity){
    const v=clients.get(key);
    const text=message?mark+' '+message:promptFor(j,mark);
    const signal=j.control.signal;
    const revision=v.inputRev;
    const write=data=>{
      active(j);
      if(j.paused||v.inputRev!==revision)fail('你已接管终端，请检查尚未发送的草稿。');
      sessions.write({terminalId:key,data});
    };
    // Never send Return blindly. Verify our unique marker in the input area
    // first, then verify the pasted payload before committing the message.
    const echo=async check=>{
      for(let i=0;i<16;i++){
        await sleep(110,undefined,{signal});
        const s=await screen(v);
        if(s.framed&&s.bracketed&&check(s.entry))return;
      }
      fail('未确认输入框中的协作草稿，已停止。请检查原终端，Mio 没有按下回车。');
    };
    const paste=value=>write('\x1b[200~'+value+'\x1b[201~');
    const prefix={codex:'›',claude:'❯',agy:'>'}[provider(key)]+' '+mark;
    paste(mark+' ');
    await echo(value=>value.trim()===prefix);
    paste(text.slice(mark.length+1));
    await echo(value=>value.startsWith(prefix)&&value.length>prefix.length+6);
    const offsets=identity&&bookmark(identity);
    const since=Date.now();
    write('\r');
    return {since,offsets};
  }
  async function turn(j,key,request){
    const v=clients.get(key);
    const [type,host,id]=key.split(':');
    const mark=request?'[Mio '+request.no+'/'+request.nonce+']':'[Mio '+(j.step+1)+'/'+j.total+' '+j.id.slice(0,8)+']';
    const thread=v.nativeThread||v.thread||(!v.fresh?id:undefined);
    const identity={provider:type,thread,cwd:v.cwd,pid:v.pid};
    const {since,offsets}=await submit(j,key,mark,request?.prompt,host==='mac'?identity:null);
    const progress=phase=>request?request.progress(phase):publish(j,phase);
    progress('waiting');
    const start=new AbortController();
    const timer=setTimeout(()=>start.abort(),60000);
    const signal=AbortSignal.any([j.control.signal,start.signal,AbortSignal.timeout(30*60*1000)]);
    const options={...identity,mark,since,signal,offsets,
      onStart:actual=>{clearTimeout(timer);active(j);v.nativeThread=actual;progress('working')}};
    let result;
    try{result=await (host==='mac'?waitForReply(options):remote(host,'reply',options))}
    catch(e){
      if(start.signal.aborted)fail('未在原会话里确认这条消息，已停止交接。请直接查看终端，避免重复发送。');
      throw e;
    }finally{clearTimeout(timer)}
    active(j);
    v.nativeThread=result.thread;
    if(request)return result.text;
    const text=clean(result.text);
    if(!text||text.length>6000)fail('回复为空或过长，未自动转交。完整结果留在原终端。');
    j.turns.push({key,text,at:Date.now()});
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
        if(!await preflight(j,key))return;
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
  const team=require('./team.cjs')({clients,jobs,owners,publish,turn,screen,ready,explain});
  function change(data){
    if(data.op==='connect'||jobs.get(data.id)?.mode==='team')return team.change(data);
    if(data.op==='start'){
      const {ids,brief,rounds}=data;
      if(!Array.isArray(ids)||ids.length<2||new Set(ids).size!==ids.length||!ids.every(id=>clients.has(id)))
        fail('请至少选择两个不同且仍在运行的终端。',400);
      if(!Number.isInteger(rounds)||rounds<1||rounds>5||typeof brief!=='string'||!clean(brief)||brief.length>2000)
        fail('请填写任务，复核轮数为 1 到 5 轮。',400);
      if(ids.some(id=>owners.has(id)))fail('所选终端正在参与另一项协作。');
      const j={id:randomUUID(),version:0,ids,brief:clean(brief),rounds,total:rounds*ids.length+1,step:0,turns:[],control:new AbortController()};
      jobs.set(j.id,j);
      for(const id of ids)owners.set(id,j);
      run(j);
      return summary(j);
    }
    const j=jobs.get(data.id);
    if(!j)fail('这项终端协作已关闭。',404);
    if(data.op==='detail')return {...summary(j),brief:j.brief,turns:j.turns};
    if(data.op==='dismiss'&&end(j.phase)){jobs.delete(j.id);return {id:j.id,removed:true}}
    if(data.op==='stop'&&!end(j.phase)){
      j.control.abort();publish(j,'stopped','不再自动转交，已发送的任务可在各自终端中处理。');
    }else if(data.op==='resume'&&['paused','attention'].includes(j.phase))run(j);
    else if(data.op==='pause'&&['waiting','working'].includes(j.phase)){
      j.paused=true;publish(j,j.phase);
    }else fail('状态已变化，请刷新。');
    return summary(j);
  }
  function input(key,data){
    const j=owners.get(key);
    // xterm replies to cursor/attribute/colour queries and focus changes.
    if(/^(?:\x1b\[[?>\d;:]*[cRnIO]|\x1b\][^\x07]{1,100}(?:\x07|\x1b\\))+$/.test(data))return;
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
    if(j){j.control.abort();publish(j,'failed','参与协作的终端已结束，后续消息未发送。')}
  }
  function activity(key){
    const j=owners.get(key);
    if(j?.mode!=='team')return;
    const v=clients.get(key);
    if(v.check)return;
    v.check=setTimeout(async()=>{
      v.check=null;
      if(owners.get(key)!==j)return;
      const s=await screen(v);
      if(owners.get(key)!==j)return;
      const status=/↑\/↓ Navigate|Allow calling this tool\?|Enter to select|enter to submit|esc to cancel|trust this folder|是否信任|按回车确认/i.test(s.tail)?'approval':
        /esc to interrupt|[1-9]\d* (?:active|运行中)|按 Esc 中断/i.test(s.tail)?'working':'';
      team.activity(j,key,status);
    },180);
  }
  return {change,input,closed,activity,tool:team.tool,list:()=>[...jobs.values()].map(summary)};
};
