'use strict';
// Keep the upstream terminal service (batching, size bounds and input
// handling). Each native program lives in hc on its execution host.
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const herdr=require('./herdr.cjs');
const {TerminalSessionService,resolveTerminalCwd,sanitizedTerminalEnvironment}=require('../host-agent/terminal-session-service.js');
const file=path.resolve(__dirname,'../../../herdr/Herdr Core.app/Contents/MacOS/herdr-core');
const error=message=>Object.assign(Error(message),{status:409});
const local=id=>id.split(':')[1]==='mac';

function core(root){
  const home=path.join(root,'herdr-core');
  fs.mkdirSync(home,{mode:0o700,recursive:true});
  // Avoid login profile credentials and keep both the socket and terminal
  // history separate from the user's other Herdr clients.
  const {USER,LOGNAME,LANG,TMPDIR}=process.env;
  const env={USER,LOGNAME,LANG,TMPDIR,HOME:home,PATH:'/usr/bin:/bin:/usr/sbin:/sbin',SHELL:'/bin/sh',
    HC_SESSION:'mio',XDG_CONFIG_HOME:home,XDG_STATE_HOME:root,XDG_RUNTIME_DIR:root};
  return herdr({file,env});
}

class TerminalHost extends TerminalSessionService{
  constructor(root,options){
    // One display frame. Upstream's 20 ms gives 50 updates a second, which
    // beats against a 60 or 120 Hz screen and holds back every echo.
    super({outputFlushMs:8,...options});
    this.root=root;
    this.target=options.target;
    this.waiting=new Map();
    this.registry=path.join(root,'mio-terminals.json');
    const entries=fs.existsSync(this.registry)?JSON.parse(fs.readFileSync(this.registry,'utf8')):[];
    this.saved=new Map(entries.filter(([id,{meta,peer}])=>meta.id===id&&
      (local(id)?!peer:peer&&peer.host===id.split(':')[1]&&meta.window.split(':')[0]===peer.host)));
    if(process.platform==='darwin'&&fs.existsSync(file))this.core=core(root);
    this.reset=options.reset;
  }
  binding(host){
    const key=path.join(this.root,'agents',host+'.binding');
    if(fs.existsSync(key))return createHash('sha256').update(fs.readFileSync(key)).digest('hex');
  }
  remote(peer){
    return herdr({ssh:launch=>{
      if(this.binding(peer.host)!==peer.binding)throw error('工作站配对身份已变化。');
      const payload=launch?Buffer.from(JSON.stringify(launch)).toString('base64url'):'';
      const {file,args}=this.target(peer.host,'herdr',peer.host,payload);
      return {...peer,file,args,env:{PATH:'/usr/bin:/bin'}};
    }});
  }
  waitForControl(id,peer){
    this.waiting.set(id,'ssh-'+peer.host+'.ctl');
    if(this.watcher)return;
    // The gateway atomically publishes the new master after its health
    // check. Reattach when that socket appears, without polling SSH.
    const dir=path.dirname(this.root);
    this.watcher=fs.watch(dir,{persistent:false},(_,file)=>{
      if(!file?.endsWith('.ctl')||!fs.statSync(path.join(dir,file),{throwIfNoEntry:false})?.isSocket())return;
      for(const [key,socket] of this.waiting){
        if(socket!==file)continue;
        const session=this.get(key);
        if(!session)continue;
        const wake=()=>{if(this.waiting.has(key))this.reconnect(key,session.pty)};
        if(session.connecting)session.connecting.then(wake);else wake();
      }
    });
  }
  stopWaiting(id){
    if(this.waiting.delete(id)&&!this.waiting.size){
      this.watcher.close();
      this.watcher=null;
    }
  }
  save(){
    fs.writeFileSync(this.registry+'.new',JSON.stringify([...this.saved]),{mode:0o600});
    fs.renameSync(this.registry+'.new',this.registry);
  }
  forget(id){
    this.stopWaiting(id);
    if(this.saved.delete(id))this.save();
  }
  checkpoint(id,view){
    const entry=this.saved.get(id);
    if(!entry)return;
    const {nativeThread,teamReady}=view;
    if(entry.meta.nativeThread===nativeThread&&entry.meta.teamReady===teamReady)return;
    Object.assign(entry.meta,{nativeThread,teamReady});
    this.save();
  }
  // Upstream holds every chunk for the whole window. The echo of a keystroke
  // is a burst of one, so output after a quiet window leaves on the next
  // tick, and a busy program is still sent at most once per window.
  queueOutput(record,value){
    if(!record||record.closing||!this.sessions.has(record.terminalId))return;
    const data=String(value??'');
    if(!data)return;
    record.outputChunks.push(data);
    record.outputBytes+=Buffer.byteLength(data,'utf8');
    if(record.outputBytes>=this.outputFlushBytes){void this.flushOutput(record);return}
    if(record.outputTimer)return;
    const wait=(record.flushedAt??-Infinity)+this.outputFlushMs-performance.now();
    record.outputTimer=setTimeout(()=>{
      record.outputTimer=null;
      void this.flushOutput(record);
    },Math.max(0,wait));
    record.outputTimer.unref?.();
  }
  flushOutput(record){
    if(record?.outputChunks.length)record.flushedAt=performance.now();
    return super.flushOutput(record);
  }
  spawnPty(candidate,options){
    return candidate.hosted||super.spawnPty(candidate,options);
  }
  watch(id,pty){
    pty.onDisconnect(()=>this.reconnect(id,pty));
    pty.onStatus(herdr=>{
      if(this.get(id)?.pty===pty)this.publish({type:'host.terminal.status',terminalId:id,herdr});
    });
  }
  mount(meta,spec,hosted){
    const [provider,,sessionId]=meta.id.split(':');
    const {cols,rows}=hosted?.record||spec;
    this.env=spec.env;
    this.shellCandidates=()=>[{executable:spec.file,args:spec.args,shell:provider,hosted}];
    const created=super.create({terminalId:meta.id,sessionId,cwd:spec.cwd,cols,rows});
    if(hosted)this.watch(meta.id,hosted);
    if(hosted&&!local(meta.id))created.cwd=meta.cwd;
    return created;
  }
  async open(meta,spec){
    if(this.saved.has(meta.id))throw error('原终端已存在，请接回原窗口。');
    const size=(n,min,max,defaultValue)=>Math.max(min,Math.min(max,Math.trunc(n)||defaultValue));
    const options={instance:randomUUID(),cols:size(spec.cols,20,500,100),rows:size(spec.rows,5,300,30)};
    let pty,peer;
    if(local(meta.id)){
      if(!this.core)return this.mount(meta,spec);
      const env=sanitizedTerminalEnvironment(spec.env);
      // The isolated XDG paths belong to the host process, not the CLI.
      const argv=['/usr/bin/env','-u','XDG_CONFIG_HOME','-u','XDG_STATE_HOME','-u','XDG_RUNTIME_DIR',spec.file,...spec.args];
      pty=await this.core.start({...options,argv,cwd:resolveTerminalCwd(spec.cwd),env});
    }else{
      const [provider,host]=meta.id.split(':');
      // A Codex using the Mac gateway depends on this SSH master's -R port.
      if(!spec.remote||(provider==='codex'&&spec.remote.action!=='launch-native'))return this.mount(meta,spec);
      const binding=this.binding(host);
      if(!binding)return this.mount(meta,spec);
      peer={host,binding};
      try{
        pty=await this.remote(peer).start({...options,launch:{...spec.remote,window:meta.window}});
      }catch(e){
        // Explicit capability response only, before any terminal.run.
        if(e.code==='HERDR_UNSUPPORTED')return this.mount(meta,spec);
        throw e;
      }
      meta.cwd=pty.cwd;
    }
    // Only addressing metadata is stored here. Never persist a command,
    // environment, screen, unsubmitted input, or authentication material.
    this.saved.set(meta.id,{meta,peer,record:{...pty.record}});
    try{
      this.save();
      return {...this.mount(meta,spec,pty),mioInstance:pty.record.instance,...(peer&&{disconnected:!pty.connected})};
    }catch(e){
      // No window took ownership of this new process.
      try{await pty.kill()}finally{pty.detach()}
      this.forget(meta.id);
      throw e;
    }
  }
  resize(input){
    const size=super.resize(input);
    const entry=this.saved.get(input.terminalId);
    if(entry&&(entry.record.cols!==size.cols||entry.record.rows!==size.rows)){
      entry.record.cols=size.cols;entry.record.rows=size.rows;
      clearTimeout(this.sizeTimer);
      this.sizeTimer=setTimeout(()=>this.save(),150);
    }
    return size;
  }
  async recover(record,live,client=this.core){
    if(!client)throw error('找不到 Herdr Core，请修复本机安装后再接回终端。');
    if(live&&!live.some(t=>t.address===record.address&&t.labels.mio===record.instance))return null;
    // attach also verifies the pid and creation time. Only a confirmed
    // stale identity retires the old window. A connection error must not.
    try{return await client.attach(record)}
    catch(e){if(e.code==='HERDR_STALE')return null;throw e}
  }
  async restore(mount,finished){
    if(!this.saved.size)return;
    // One terminal that cannot be reached must not keep the workspace shut.
    // It keeps its window and saved identity, and reconnects like any other
    // dropped connection. Only a confirmed exit retires it.
    let live,unreachable;
    if([...this.saved].some(([id,{peer}])=>!peer&&!this.get(id))){
      try{
        if(!this.core)throw error('找不到 Herdr Core，请修复本机安装后再接回终端。');
        live=await this.core.list();
      }catch(e){unreachable=e}
    }
    for(const [id,{meta,record,peer}] of this.saved){
      if(this.get(id))continue;
      if(peer){
        // Recover asynchronously via the normal disconnect handler. An
        // offline workstation must never delay a local terminal or start a CLI.
        if(this.binding(peer.host)!==peer.binding||!fs.existsSync(path.join(this.root,'agents',peer.host+'.token')))continue;
        const pty=this.remote(peer).offline(record);
        const created=this.mount(meta,{file:'/usr/bin/ssh',cwd:this.root},pty);
        await mount({...meta,...created,mioInstance:record.instance,disconnected:true},'');
        continue;
      }
      // The upstream service requires a readable directory for mounting.
      // The attached PTY already has its own cwd, which stays in meta.
      const cwd=this.root;
      let pty,lost=unreachable;
      if(!lost)try{pty=await this.recover(record,live)}catch(e){lost=e}
      if(lost){
        console.error('Mio: could not restore terminal '+id+':',lost.message);
        const away=herdr({}).offline(record);
        const created=this.mount(meta,{file,cwd},away);
        await mount({...meta,...created,cwd:meta.cwd,mioInstance:record.instance,disconnected:true},'');
        continue;
      }
      if(!pty){
        await finished(meta);
        this.forget(id);
        continue;
      }
      const created=this.mount(meta,{file,cwd},pty);
      await mount({...meta,...created,cwd:meta.cwd,mioInstance:record.instance},pty.replay);
    }
  }
  async reconnect(id,previous){
    const session=this.get(id);
    if(!session||session.pty!==previous)return;
    if(session.connecting)return session.connecting;
    const peer=this.saved.get(id)?.peer;
    if(peer){
      // Revoke contact while attach is still checking the old identity.
      this.reset(id,null);
      this.waitForControl(id,peer);
    }
    session.connecting=this.rebind(session).catch(e=>{
      console.error('Mio: Herdr connection lost:',e.message);
      if(!peer&&this.get(id)===session)this.reset(id,null);
    }).finally(()=>{delete session.connecting});
    return session.connecting;
  }
  async rebind(session){
    const id=session.terminalId,{record,peer}=this.saved.get(id);
    const next=await this.recover(record,null,peer?this.remote(peer):this.core);
    if(this.get(id)!==session){next?.detach();return}
    this.stopWaiting(id);
    if(!next){
      this.handleExit(session,{});
      return;
    }
    session.dataDisposable.dispose();
    session.exitDisposable.dispose();
    session.pty.detach();
    session.pty=next;
    session.outputChunks=[];session.outputBytes=0;
    this.reset(id,next.replay);
    session.dataDisposable=next.onData(data=>this.queueOutput(session,data));
    session.exitDisposable=next.onExit(event=>this.handleExit(session,event));
    this.watch(id,next);
  }
  async check(id){
    const record=this.get(id);
    if(!record||!this.saved.has(id))return;
    if(!record.pty.connected)await this.reconnect(id,record.pty);
    if(!record.pty.connected)throw error('无法接回原终端，未发送输入。请重新连接。');
  }
  async stop(id){
    const session=this.get(id);
    if(this.saved.has(id)&&session)await session.pty.kill();
    this.close({terminalId:id});
  }
}
// Whether another window has this Codex conversation, as its screen says.
// True, false, or undefined while neither shows.
TerminalHost.writeLock=screen=>{
  // Scrollback can keep an old warning for hours. Follow the live
  // viewport so Codex's native R retry can clear the write lock.
  const b=screen.buffer.active;
  const line=y=>b.getLine(b.baseY+y)?.translateToString(true)||'';
  // With the cursor in the input box, the same words above are only talk.
  if(/^\s*[›»]/.test(line(b.cursorY)))return false;
  // A tall window can end in blank rows, so count up from the last line drawn.
  let last=screen.rows-1;
  while(last>0&&!line(last).trim())last--;
  const first=Math.max(0,last-11);
  const bottom=Array.from({length:last-first+1},(_,i)=>line(first+i)).join(' ');
  return /conversation is (?:read-only or unavailable|open in another app)/i.test(bottom)||undefined;
};
module.exports=TerminalHost;
