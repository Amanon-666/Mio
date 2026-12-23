'use strict';

// Observe the interactive CLI's own transcript. Terminal output includes
// redraws, tool previews and reasoning, so it is never a source of replies.
const fs = require('node:fs');
const path = require('node:path');
const {homedir} = require('node:os');
const {pathToFileURL} = require('node:url');
const {setTimeout: sleep} = require('node:timers/promises');
const execFile = require('node:util').promisify(require('node:child_process').execFile);
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const stat = file => fs.statSync(file,{throwIfNoEntry:false});
const names = dir => stat(dir)?.isDirectory() ? fs.readdirSync(dir) : [];

function query(file,sql,...args){
  if(!stat(file)?.size)return [];
  const url=pathToFileURL(file);
  url.searchParams.set('mode','ro');
  if(!stat(file+'-wal')?.size)url.searchParams.set('immutable','1');
  const {DatabaseSync}=require('node:sqlite');
  const db=new DatabaseSync(url.href,{readOnly:true});
  try{return db.prepare(sql).all(...args)}
  catch(err){
    if(err.errcode===5||err.errcode===6)return []; // CLI is committing a change.
    throw err;
  }finally{db.close()}
}

function agyTurnIdle(thread,profileHome){
  const db=path.join(profileHome||homedir(),'.gemini','antigravity-cli','conversation_summaries.db');
  const row=query(db,'SELECT status,not_fully_idle,killed FROM conversation_summaries WHERE conversation_id=?',thread)[0];
  return row?.status==='CASCADE_RUN_STATUS_IDLE'&&row.not_fully_idle===0&&!row.killed;
}
function candidates({provider,cwd,thread,pid,codexHome,profileHome}){
  const home=homedir();
  if(provider==='codex'){
    // dual-codex inherits the PTY environment. The relay normally uses
    // ~/.codex, whereas the separate Studio host agent has its own home.
    const roots=codexHome?[codexHome]:new Set([process.env.CODEX_HOME||path.join(home,'.codex'),process.env.DUAL_HISTORY_HOME]);
    const rows=[];
    for(const root of roots)if(root){
      const base='SELECT id,cwd,rollout_path AS file FROM threads WHERE archived=0 AND ';
      rows.push(...query(path.join(root,'state_5.sqlite'),base+(thread?'id=?':
        "cwd=? AND (thread_source IS NULL OR thread_source='user') ORDER BY updated_at DESC LIMIT 24"),thread||cwd));
    }
    return rows;
  }
  if(provider==='agy'){
    const dir=path.join(profileHome||home,'.gemini','antigravity-cli');
    const db=path.join(dir,'conversation_summaries.db');
    const ids=thread?[thread]:stat(db)?.size?query(db,
      "SELECT conversation_id FROM conversation_summaries WHERE nesting_depth=0 AND parent_conversation_id='' "+
      "AND app_data_dir IN ('','antigravity-cli') ORDER BY last_modified_time DESC LIMIT 24"
    ).map(row=>row.conversation_id):names(path.join(dir,'brain'));
    return ids.filter(id=>uuid.test(id)).map(id=>({id,file:path.join(dir,'brain',id,'.system_generated','logs','transcript.jsonl')}));
  }
  const root=profileHome||process.env.CLAUDE_CONFIG_DIR||path.join(home,'.claude');
  if(!thread&&Number.isInteger(pid)){
    const registration=path.join(root,'sessions',pid+'.json');
    if(stat(registration)?.size){
      const {sessionId}=JSON.parse(fs.readFileSync(registration,'utf8'));
      if(uuid.test(sessionId))thread=sessionId;
    }
  }
  const projects=path.join(root,'projects');
  if(thread)return names(projects).map(dir=>({id:thread,file:path.join(projects,dir,thread+'.jsonl')}));
  const folder=path.join(projects,cwd.replace(/[^a-zA-Z0-9]/g,'-'));
  return names(folder).filter(name=>name.endsWith('.jsonl')&&uuid.test(name.slice(0,-6)))
    .map(name=>({id:name.slice(0,-6),file:path.join(folder,name)}));
}

const changed=()=>{throw Error('原会话收到其他输入，已停止转发。')};
const failed=()=>{throw Error('原会话出错或已中断，请检查对应终端。')};
function textBlocks(parts,type){
  if(typeof parts==='string')return parts;
  return parts?.filter(part=>part.type===type).map(part=>part.text).join('\n')||'';
}
function input(cursor,kind,text,time,{mark,since}){
  if(!cursor.started&&Date.parse(time)<since-1000)return;
  const value=text.trimStart();
  if(!value.startsWith(mark)||!/^(?:\s|$)/.test(value.slice(mark.length))){
    if(cursor.started)changed();
    return;
  }
  // A single Codex prompt can appear in several different journal formats.
  if(cursor.started&&cursor.inputs.has(kind))changed();
  cursor.inputs.add(kind);
  cursor.started=true;
}

function codex(row,c,options){
  const p=row.payload;
  // Codex can journal the context on either side of the marked user item.
  if(row.type==='turn_context'){
    if(c.turn&&(!p.turn_id||p.turn_id===c.turn))c.model=p.model;
    return;
  }
  if(row.type==='response_item'&&p.role==='user'){
    return input(c,'item',textBlocks(p.content,'input_text'),row.timestamp,options);
  }
  if(row.type!=='event_msg')return;
  if(p.type==='task_started'){
    if(c.started)changed();
    c.turn=p.turn_id;
    c.turnStart=c.lineStart;
    c.model=undefined;
  }
  if(p.type==='user_message')return input(c,'event',p.message,row.timestamp,options);
  if(p.type==='item_completed'&&p.item?.type==='UserMessage'){
    if((p.thread_id&&p.thread_id!==c.id)||(p.turn_id&&c.turn&&p.turn_id!==c.turn))changed();
    return input(c,'completed',textBlocks(p.item.content,'text'),row.timestamp,options);
  }
  if(!c.started)return;
  if(['turn_aborted','turn_failed','error'].includes(p.type))failed();
  if(p.type==='task_complete'){
    if(!c.turn||p.turn_id!==c.turn)changed();
    return p.last_agent_message||failed();
  }
}
function claude(row,c,options){
  if(row.isSidechain||row.sessionId!==c.id||row.isMeta||row.isCompactSummary)return;
  if(row.type==='user'){
    const text=textBlocks(row.message.content,'text');
    if(!text&&row.message.content.some(part=>part.type==='tool_result'))return;
    if(text.startsWith('[Request interrupted by user')&&c.started)failed();
    return input(c,'user',text,row.timestamp,options);
  }
  if(!c.started)return;
  if(row.isApiErrorMessage||row.subtype==='api_error')failed();
  if(row.type!=='assistant')return;
  const {stop_reason,content}=row.message;
  if(stop_reason==='end_turn'){
    // Thinking blocks can have the same stop_reason as the final text.
    const text=textBlocks(content,'text');
    if(text.trim()){
      c.model=row.message.model;
      return text;
    }
  }else if(stop_reason&&stop_reason!=='tool_use')failed();
}
function agy(row,c,options){
  if(row.type==='USER_INPUT'){
    const text=row.content.match(/^<USER_REQUEST>\s*([\s\S]*?)<\/USER_REQUEST>/)?.[1]??row.content;
    input(c,'user',text,row.created_at,options);
    c.step=row.step_index;
    return;
  }
  if(!c.started)return;
  // An MCP tool error can be handled by the agent in this same turn.
  // Only the final planner answer is a result.
  if(row.type==='GENERIC'&&row.status==='ERROR')return;
  if(row.type==='ERROR_MESSAGE'||['ERROR','FAILED','CANCELED','CANCELLED','ABORTED'].includes(row.status))failed();
  if(row.type==='PLANNER_RESPONSE'&&row.status==='DONE'&&row.step_index>c.step&&!row.tool_calls?.length){
    if(row.truncated_fields?.includes('content'))failed();
    if(row.content?.trim())return row.content;
  }
}

// Start at a bounded tail to include a prompt flushed just before the watcher
// started. Preserve incomplete UTF-8 lines as bytes between incremental reads.
const block=256*1024;
// The first Claude turn can flush a large request-shape record immediately
// after the user line. Remember the boundary before committing the prompt.
function bookmark(options){
  const offsets=new Map();
  for(const {file} of candidates(options)){
    const info=stat(file);
    if(info?.isFile())offsets.set(file,{size:info.size,ino:info.ino});
  }
  return offsets;
}

// Only the writer in this PTY identifies a Codex thread. A blank TUI already
// owns a lock but cannot accept queue messages until it has a rollout.
async function codexWriter(pid,signal,tty){
  const probe=async(file,args)=>(await execFile(file,args,{timeout:2500,signal})).stdout;
  let exe,device,paths;
  if(process.platform==='darwin'){
    const out=await probe('/usr/sbin/lsof',['-nP','-a','-p',String(pid),'-F0fn']);
    const files=out.split('\0\n').map(row=>row.split('\0n'));
    exe=files.find(([fd])=>fd==='ftxt')?.[1];
    device=files.find(([fd])=>fd==='f0')?.[1];
    paths=files.filter(([fd])=>/^f\d+$/.test(fd)).map(([,name])=>name);
  }else if(process.platform==='linux'){
    const proc='/proc/'+pid;
    exe=fs.readlinkSync(proc+'/exe');
    device=fs.readlinkSync(proc+'/fd/0');
    paths=names(proc+'/fd').map(fd=>fs.readlinkSync(proc+'/fd/'+fd));
  }else return;
  if(!exe||!path.isAbsolute(exe)||!/^\/dev\/(?:ttys|pts\/)\d+$/.test(device)||tty&&tty!==device)return;
  const name=path.basename(exe);
  // The npm launcher can remain the PTY leader. Never search through
  // arbitrary descendants (tool invocations can themselves launch Codex).
  if(['node','nodejs','sh','bash','zsh'].includes(name)){
    const child=(await probe('/usr/bin/pgrep',['-P',String(pid)])).trim();
    if(/^\d+$/.test(child))return codexWriter(Number(child),signal,device);
    return;
  }
  if(!/^codex(?:-(?:aarch64|x86_64)-[\w-]+)?$/.test(name))return;
  const locks=paths.filter(file=>file?.includes('/thread-writer-locks/')&&file.endsWith('.lock'));
  if(locks.length!==1)return;
  const thread=path.basename(locks[0],'.lock');
  if(uuid.test(thread))return {exe,thread,lock:locks[0]};
}

async function queueCodex(options,notice,signal){
  const {provider,pid,cwd}=options;
  if(provider!=='codex'||!Number.isSafeInteger(pid)||pid<=0)return null;
  signal?.throwIfAborted();
  const home=options.codexHome||process.env.CODEX_HOME||path.join(homedir(),'.codex');
  let writer,offsets;
  try{
    writer=await codexWriter(pid,signal);
    if(!writer||options.thread&&writer.thread!==options.thread)return null;
    const root=fs.realpathSync(home);
    if(writer.lock!==path.join(root,'thread-writer-locks',writer.thread+'.lock'))return null;
    offsets=bookmark({provider,thread:writer.thread,codexHome:home});
    const [file,info]=offsets.entries().next().value||[];
    if(!info?.size||!file.endsWith('-'+writer.thread+'.jsonl')||
        !fs.realpathSync(file).startsWith(path.join(root,'sessions')+path.sep))return null;
  }catch(e){
    signal?.throwIfAborted();
    if([1,'ENOENT','EACCES','EPERM','ESRCH'].includes(e.code)||e.killed)return null;
    throw e;
  }
  signal?.throwIfAborted();
  const {exe,thread}=writer;
  const {HOME,PATH,USER,LOGNAME,LANG,TMPDIR,XDG_RUNTIME_DIR}=process.env;
  const env={HOME,PATH,USER,LOGNAME,LANG,TMPDIR,XDG_RUNTIME_DIR,CODEX_HOME:home};
  const since=Date.now();
  try{
    // No launch flags or --resume. The running TUI consumes its own queue.
    const {stdout,stderr}=await execFile(exe,['queue','--thread',thread,'--message',notice],
      {cwd,env,signal,timeout:10000});
    const ack=/^Queued message ([\da-f-]+) for thread ([\da-f-]+)\b/im.exec(stdout+'\n'+stderr);
    if(ack&&uuid.test(ack[1])&&ack[2]===thread)return {thread,since,offsets};
  }catch(e){
    if(['ENOENT','EACCES','ENOEXEC'].includes(e.code)||
       e.code===2&&/unrecognized subcommand|unexpected argument|does not support/i.test(e.stderr)||
       e.code===1&&/no rollout found for thread id/i.test(e.stderr))return null;
  }
  throw Object.assign(Error('无法确认 Codex 是否已排队。请核对原终端，避免重复发送。'),{status:409});
}

// A registered path alone can be stale. Before connecting, check the PTY
// owner. After connecting, also match our socket's peer to its accepted FD.
async function claudePeer(pid,address,signal,fd){
  const pids=fd===undefined?String(pid):pid+','+process.pid;
  const {stdout}=await execFile('/usr/sbin/lsof',['-nP','-a','-p',pids,'-F0pufntd'],{signal});
  let owner,tty,output,peer,exe;
  const endpoints=new Set();
  for(const line of stdout.split('\0\n')){
    const file=Object.fromEntries(line.split('\0').map(s=>[s[0],s.slice(1)]));
    if(file.p){owner=Number(file.u)===process.getuid()?Number(file.p):null;continue}
    if(owner===process.pid&&file.f===String(fd)&&file.t==='unix')peer=file.n;
    if(owner!==pid)continue;
    if(file.f==='txt')exe??=file.n;
    if(file.f==='0')tty=file.n;
    if(file.f==='1')output=file.n;
    if(file.t==='unix'&&file.n===address&&/^0x[\da-f]+$/i.test(file.d))endpoints.add('->'+file.d);
  }
  return /^\/dev\/ttys\d+$/.test(tty)&&output===tty&&
    /\/(?:claude|claude\/versions\/\d+\.\d+\.\d+)$/.test(exe)&&
    (fd===undefined?endpoints.size>0:endpoints.has(peer));
}

function claudeSeat({pid,cwd,thread,profileHome}){
  const root=profileHome||process.env.CLAUDE_CONFIG_DIR||path.join(homedir(),'.claude');
  const file=path.join(root,'sessions',pid+'.json');
  const info=fs.lstatSync(file);
  if(!info.isFile()||info.uid!==process.getuid())return;
  const r=JSON.parse(fs.readFileSync(file,'utf8'));
  if(r.pid===pid&&r.cwd===cwd&&r.kind==='interactive'&&r.entrypoint==='cli'&&r.peerProtocol===1&&
    uuid.test(r.sessionId)&&(!thread||r.sessionId===thread))return r;
}

// Identify a live writer without sending anything. Its log may not exist
// until after the first prompt, so the close handler checks that separately.
async function runningThread(provider,view){
  const {pid,codexHome}=view;
  if(!Number.isSafeInteger(pid)||pid<=0)return;
  const signal=AbortSignal.timeout(2500);
  if(provider==='claude'){
    const r=claudeSeat(view);
    if(r?.messagingSocketPath&&await claudePeer(pid,r.messagingSocketPath,signal))return r.sessionId;
  }else if(provider==='codex'){
    const writer=await codexWriter(pid,signal);
    const root=fs.realpathSync(codexHome||process.env.CODEX_HOME||path.join(homedir(),'.codex'));
    if(writer&&writer.lock===path.join(root,'thread-writer-locks',writer.thread+'.lock'))return writer.thread;
  }
}

function codexRollout(thread,codexHome){
  if(!uuid.test(thread))return;
  const root=fs.realpathSync(codexHome||process.env.CODEX_HOME||path.join(homedir(),'.codex'));
  const [row]=candidates({provider:'codex',thread,codexHome:root});
  if(row?.file?.endsWith('-'+thread+'.jsonl')&&
      fs.realpathSync(row.file).startsWith(path.join(root,'sessions')+path.sep))return row;
}

// A personal login has no entry in the default host's session index. Feed
// only the tail of its verified rollout to the normal transcript and meter.
async function codexHistory({file,stamp},thread){
  const {usageMeter,nativeTurn}=require('./history.cjs');
  const {extractSessionTranscript}=require('./codex-discovery');
  const {parseJsonLineIntoEntries}=require('./jsonl');
  const log=await fs.promises.open(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  let bytes,start;
  try{
    const stat=await log.stat();
    if(stamp!==stat.dev+':'+stat.ino)throw Error('原会话已更换。');
    start=Math.max(0,stat.size-4*block);
    bytes=Buffer.alloc(stat.size-start);
    const {bytesRead}=await log.read(bytes,0,bytes.length,start);
    if(bytesRead!==bytes.length)throw Error('原会话记录已变化。');
  }finally{await log.close()}
  const rows=[],meter=usageMeter();
  let turn;
  for(const line of bytes.toString('utf8').split('\n').slice(start?1:0)){
    if(!line)continue;
    const index=rows.length;
    parseJsonLineIntoEntries(line,rows);
    const row=rows[index],p=row?.payload;
    if(!p)continue;
    if(p.thread_id&&p.thread_id!==thread||row.type==='session_meta'&&(p.id??p.session_id)!==thread)
      throw Error('原会话标识已变化。');
    turn=nativeTurn(row,turn);
    meter.observe(row);
    // The generic formatter also understands structured tool results. A
    // chat pane may project only public message text and image counts.
    if(row.type==='response_item'&&p.type==='message'){
      const content=(Array.isArray(p.content)?p.content:[]).filter(part=>
        ['input_text','output_text','text'].includes(part?.type)&&typeof part.text==='string'||
        p.role==='user'&&['input_image','image','local_image'].includes(part?.type));
      if(content.length)p.content=content;
      else rows[index]={};
    }else if(row.type==='event_msg'&&typeof p.message!=='string')rows[index]={};
    if(turn&&(p.role==='user'||p.type==='user_message'))p.turn_id??=turn;
  }
  const transcript=extractSessionTranscript(file,{rows,maxChars:64000});
  const result={messages:transcript.slice(-40).map(({speaker,text})=>({role:speaker,text})),
    more:start>0||transcript.length>40};
  if(meter.latest){
    const {tokenUsage,mioMetrics}=meter.latest;
    const {input,cached,output,scope,at,elapsedMs}=mioMetrics;
    result.metrics={input,cached,output,scope,at,elapsedMs};
    const used=tokenUsage.last?.totalTokens??tokenUsage.last?.inputTokens;
    if(used!==undefined)result.context={used,window:tokenUsage.modelContextWindow};
  }
  return result;
}

// Claude Code cross-session messaging, peer protocol 1. No auth line:
// the session's own inbound policy decides whether to accept this notice.
// A successful write is NOT a delivery receipt. Only mio_find claims it.
async function notifyClaude({provider,pid,cwd,thread,profileHome},notice,signal){
  if(process.platform!=='darwin'||provider!=='claude'||!Number.isSafeInteger(pid)||pid<=0)return false;
  const id=notice.match(/\binbox:[a-f\d-]{12}\b/)?.[0];
  if(!id||signal?.aborted)return false;
  const deadline=AbortSignal.timeout(2500);
  const stop=signal?AbortSignal.any([signal,deadline]):deadline;
  let socket;
  try{
    const read=()=>claudeSeat({pid,cwd,thread,profileHome});
    const seat=read(),address=seat?.messagingSocketPath;
    if(!address||!path.isAbsolute(address)||path.basename(address)!==pid+'.sock')return false;
    const endpoint=fs.lstatSync(address);
    if(!endpoint.isSocket()||endpoint.uid!==process.getuid()||!await claudePeer(pid,address,stop))return false;
    return await new Promise((resolve,reject)=>{
      socket=require('node:net').createConnection({path:address,signal:stop});
      socket.on('error',reject).once('close',()=>resolve(false));
      socket.once('connect',()=>{
        const fd=socket._handle?.fd;
        if(!Number.isInteger(fd)||fd<0)return resolve(false);
        claudePeer(pid,address,stop,fd).then(verified=>{
          const current=read();
          if(!verified||current?.sessionId!==seat.sessionId||current.messagingSocketPath!==address||
             socket.destroyed||stop.aborted)return resolve(false);
          const message={role:'user',content:'Mio 来信，请用 mio_find 领取 '+id+'。'};
          socket.end(JSON.stringify({type:'user',message})+'\n',error=>resolve(!error));
        }).catch(reject);
      });
    });
  }catch{
    // Notification is optional. The authenticated MCP inbox remains pending.
    return false;
  }finally{socket?.destroy()}
}

function* readLines(c,info,prior,since){
  if(c.offset===undefined){
    if(prior&&prior.ino===info.ino&&prior.size<=info.size)c.offset=prior.size;
    else if(info.birthtimeMs>=since-1000)c.offset=0;
    else {
      c.offset=Math.max(0,info.size-(c.provider==='claude'?8:1)*block);
      c.skip=c.offset>0;
    }
    c.tail=Buffer.alloc(0);
    c.ino=info.ino;
  }
  if(c.ino!==info.ino||info.size<c.offset)throw Error('原会话记录已更换，已停止转发。');
  if(c.offset===info.size)return;
  const chunk=Buffer.allocUnsafe(Math.min(block,info.size-c.offset));
  const fd=fs.openSync(c.file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  let n;
  try{n=fs.readSync(fd,chunk,0,chunk.length,c.offset)}finally{fs.closeSync(fd)}
  c.offset+=n;
  const data=Buffer.concat([c.tail,chunk.subarray(0,n)]);
  let start=0,end;
  while((end=data.indexOf(10,start))>=0){
    if(!c.skip&&end>start){
      c.lineStart=c.offset-data.length+start;
      yield data.toString('utf8',start,end);
    }
    c.skip=false;
    start=end+1;
  }
  // Do not accumulate multi-megabyte screenshots or tool traces.
  if(data.length-start>block)c.skip=true;
  c.tail=c.skip?Buffer.alloc(0):data.subarray(start);
}

async function waitForReply(options){
  const {provider,thread,mark,since,signal,onStart,resume}=options;
  const parse={codex,claude,agy}[provider];
  if(!parse||!mark||!Number.isFinite(since)||(thread&&!uuid.test(thread)))throw Error('缺少有效的会话或轮次标识。');
  if(resume&&(!thread||!Number.isSafeInteger(resume.size)||resume.size<0||
      !Number.isSafeInteger(resume.ino)||resume.ino<=0))throw Error('原会话记录位置无效。');
  const cursors=new Map();
  let matched;
  for(;;){
    signal?.throwIfAborted();
    let more=false;
    for(const {id,file} of matched?[matched]:candidates(options)){
      const info=stat(file);
      if(!info?.isFile()){
        if(matched)failed();
        continue;
      }
      if(resume&&(resume.ino!==info.ino||resume.size>info.size))throw Error('原会话记录已更换，已停止转发。');
      if(info.mtimeMs<since-1000)continue;
      const c=cursors.get(file)||{id,file,provider,inputs:new Set()};
      cursors.set(file,c);
      for(const line of readLines(c,info,resume||options.offsets?.get(file),since)){
        if(!c.started&&!line.includes(mark)&&!(provider==='codex'&&
          (line.includes('"task_started"')||c.turn&&line.includes('"turn_context"'))))continue;
        let row;
        try{row=JSON.parse(line)}catch{throw Error('原会话记录不完整，已停止转发。')}
        const text=parse(row,c,options);
        if(c.started&&!matched){
          matched=c;
          // Re-read the marked input and Codex turn id after an SSH loss,
          // even when a large tool trace has pushed them out of the tail.
          await onStart?.(id,{size:c.turnStart??c.lineStart,ino:c.ino});
        }
        if(text!==undefined){
          signal?.throwIfAborted();
          if(typeof text!=='string'||!text.trim())failed();
          const reply={thread:id,text:text.trim()};
          if(typeof c.model==='string'&&/^[a-z0-9][\w.-]{0,95}$/i.test(c.model))reply.model=c.model;
          return reply;
        }
      }
      // Long tool calls can have no output. Once matched, the owning
      // session's exit or explicit cancellation ends observation.
      if(c.offset<info.size)more=true;
      if(matched)break;
    }
    await sleep(more?0:450,undefined,{signal});
  }
}
module.exports={waitForReply,bookmark,agyTurnIdle,queueCodex,notifyClaude,runningThread,codexRollout,codexHistory};
