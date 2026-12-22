'use strict';

// Herdr Core 0.1.23, protocol generation 1. One hc connect per viewer.
// Dropping the viewer leaves the program and its PTY with the core.
const {spawn}=require('node:child_process');
const {StringDecoder}=require('node:string_decoder');
const {EventEmitter}=require('node:events');

const DATA=0,CREDIT=1,CLOSE=2,RESIZE=3;
const disconnected=()=>Object.assign(Error('终端连接已断开，输入未发送。'),{code:'HERDR_DISCONNECTED'});
const stale=()=>Object.assign(Error('原终端已退出或身份已变化。'),{code:'HERDR_STALE'});
// hc counts in base 30 after the first digit (t19, t1b, ...). Remote IDs contain '/'.
const local=address=>/^t[1-9][0-9bcdfghjkmnpqrstvwxyz]*$/.test(address);
const live=t=>local(t.address)&&t.state==='live'&&t.pid>0&&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(t.labels?.mio);
const same=(t,r)=>t.address===r.address&&t.created_ms===r.created_ms&&t.labels?.mio===r.instance;
function verify(t,r){
  if(!live(t)||!same(t,r)||t.pid!==r.pid)throw stale();
}
function record(t){
  return {address:t.address,created_ms:t.created_ms,pid:t.pid,instance:t.labels.mio,cols:t.cols,rows:t.rows};
}

// Keep only the program's reported status. A named record (e.g. a
// startup trust question) can need attention while the root is idle.
function publicStatus({status,records}){
  const report=status?.state==='blocked'?status:
    Object.values(records||{}).find(row=>row.state==='blocked')||status;
  if(!['idle','working','done','blocked','error'].includes(report?.state))return null;
  const value={state:report.state};
  if(report.state==='blocked'&&['permission','question','auth'].includes(report.kind))value.kind=report.kind;
  return value;
}

function connect({file,env,args=['connect']}){
  const proc=spawn(file,args,{env,stdio:['pipe','pipe','ignore']});
  const output=proc.stdout[Symbol.asyncIterator]();
  let rest=Buffer.alloc(0),seq=0,failed;
  function close(){
    clearTimeout(timer);
    proc.stdin.end();
    if(proc.pid&&proc.exitCode===null&&!proc.killed)proc.kill();
  }
  function abort(error){
    failed=error;
    close();
  }
  proc.on('error',abort);
  proc.stdin.on('error',abort);
  const timer=setTimeout(()=>abort(Object.assign(Error('Herdr Core 连接超时。'),{code:'ETIMEDOUT'})),10000);
  async function more(){
    const {value,done}=await output.next();
    if(done)throw failed||disconnected();
    rest=value;
  }
  async function read(length){
    if(!rest.length)await more();
    if(rest.length>=length){
      const part=rest.subarray(0,length);
      rest=rest.subarray(length);
      return part;
    }
    const part=Buffer.allocUnsafe(length);
    let offset=0;
    while(offset<length){
      if(!rest.length)await more();
      const n=rest.copy(part,offset);
      offset+=n;
      rest=rest.subarray(n);
    }
    return part;
  }
  // The paired helper introduces itself before hc sees any RPC. Each
  // participant waits for us after its one line, even on a slow SSH hop.
  async function line(){
    const decoder=new StringDecoder('utf8');
    let text='';
    do{
      await more();
      text+=decoder.write(rest);
    }while(!text.endsWith('\n'));
    rest=Buffer.alloc(0);
    return JSON.parse(text);
  }
  async function hello(){
    proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++seq,method:'hello',params:{generation:1,framed:true}})+'\n');
    const {result}=await line();
    if(!result?.framed||result.generation!==1)throw Error('Herdr Core 不支持终端流。');
  }
  async function next(){
    const header=await read(9),length=header.readUInt32LE(5);
    if(length>16*1024*1024)throw Error('Herdr Core 终端帧过大。');
    return {channel:header.readUInt32LE(),kind:header[4],body:length?await read(length):Buffer.alloc(0)};
  }
  const open=()=>!failed&&proc.stdin.writable&&proc.exitCode===null&&!proc.killed;
  function send(channel,kind,body){
    if(!open())throw disconnected();
    const packet=Buffer.allocUnsafe(9+body.length);
    packet.writeUInt32LE(channel);
    packet[4]=kind;
    packet.writeUInt32LE(body.length,5);
    body.copy(packet,9);
    proc.stdin.write(packet);
  }
  function request(method,params){
    send(0,DATA,Buffer.from(JSON.stringify({jsonrpc:'2.0',id:++seq,method,params})));
    return seq;
  }
  // Control calls are serialized before attach. No command is retried, including run.
  async function call(method,params){
    request(method,params);
    const msg=await next();
    if(msg.channel!==0||msg.kind!==DATA)throw disconnected();
    const {id,result,error}=JSON.parse(msg.body);
    if(id!==seq)throw disconnected();
    if(error)throw Object.assign(Error('Herdr Core '+method+' 失败。'),{code:error.data?.kind});
    return result;
  }
  return {line,hello,call,request,next,send,close,open,ready:()=>clearTimeout(timer)};
}

function viewer(link,r,channel,terminate){
  const events=new EventEmitter();
  const decoder=new StringDecoder('utf8');
  let state='opening',exit,loss,kill,started=false,delivered=false,first='';
  let subscription,eventChannel,turn,working=false,pending,herdr=null,partial='';
  const notifications=new StringDecoder('utf8');
  function report(){
    const value=pending&&{...pending};
    if(value&&Number.isSafeInteger(turn)&&turn>=0)value.turn=turn;
    if(value?.state===herdr?.state&&value?.kind===herdr?.kind&&value?.turn===herdr?.turn)return;
    herdr=value;
    events.emit('status',value);
  }
  function snapshot(terminals=[]){
    const t=terminals.find(t=>live(t)&&same(t,r)&&t.pid===r.pid);
    turn=t?.turn;
    working=t?.status?.state==='working';
    pending=t?publicStatus(t):null;
    report();
  }
  function facts(body){
    // The framed event stream is newline-delimited JSON, independent of
    // the PTY bytes. A single frame can include several events or a prefix.
    const lines=(partial+notifications.write(body)).split('\n');
    partial=lines.pop();
    for(const line of lines){
      const {method,params}=JSON.parse(line);
      if(method==='missed')snapshot(params.terminals);
      if(method!=='event'||params.terminal!==r.address)continue;
      const {type,data}=params;
      if(type==='status'){
        // In generation 1 a root leaving working emits status then turn.
        // Publish one transition with the real new counter, never predict it.
        const ended=working&&data.status?.state!=='working';
        working=data.status?.state==='working';
        pending=publicStatus(data);
        if(!ended)report();
      }
      if(type==='turn'){turn=data.turn;report()}
      if(['lost','finished','removed'].includes(type)||type==='labels'&&data.labels.mio!==r.instance)
        snapshot();
    }
  }
  function end(reason){
    state='exited';
    exit={exitCode:reason.exit_code??(reason.signal?128+reason.signal:1),signal:reason.signal??0};
    link.close();
  }
  function disconnect(e){
    state='lost';loss=e;
    snapshot();
    link?.close();
    events.emit('disconnect',e);
    return pty;
  }
  async function receive(){
    const {channel:id,kind,body}=await link.next();
    if(state==='detached')return;
    if(id===0&&kind===DATA){
      const reply=JSON.parse(body);
      if(reply.id!==subscription)throw disconnected();
      if(reply.result){
        eventChannel=reply.result.channel;
        snapshot(reply.result.terminals);
      }else snapshot();
      return '';
    }
    if(id===eventChannel&&kind===CLOSE){snapshot();return ''}
    if(id!==channel&&id!==eventChannel)throw disconnected();
    if(kind===CLOSE){
      if(!body.length)throw disconnected();
      const reason=JSON.parse(body);
      if(!reason.finished_ms&&!['exited','killed','server_stop','host_shutdown','holder_lost','stopped_by_restart'].includes(reason.reason))
        throw disconnected();
      end(reason);
      return decoder.end();
    }
    if(kind!==DATA)throw disconnected();
    const size=Buffer.allocUnsafe(4);
    size.writeUInt32LE(body.length);
    link.send(id,CREDIT,size);
    if(id===eventChannel){facts(body);return ''}
    return decoder.write(body);
  }
  async function pump(){
    if(state==='detached')return;
    if(first)events.emit('data',first);
    first='';
    while(state==='live'){
      let text;
      try{text=await receive()}
      catch(e){
        if(state!=='live')return;
        disconnect(e);
        return;
      }
      if(text&&state!=='detached')events.emit('data',text);
    }
    if(exit){
      delivered=true;
      events.emit('exit',exit);
    }
  }
  function subscribe(name,fn){
    events.on(name,fn);
    const past=name==='exit'&&delivered?exit:name==='disconnect'?loss:null;
    if(past)queueMicrotask(()=>{if(events.listeners(name).includes(fn))fn(past)});
    // TerminalSessionService registers its two listeners in create(). Delay
    // the first delivery until the board has also installed its headless screen.
    if(!started){
      started=true;
      setImmediate(pump);
    }
    return {dispose:()=>events.off(name,fn)};
  }
  const pty={
    record:r,pid:r.pid,replay:'',
    get connected(){return state==='live'&&!kill&&link.open()},
    onData:fn=>subscribe('data',fn),onExit:fn=>subscribe('exit',fn),
    get herdr(){return state==='live'?herdr:null},
    onStatus:fn=>subscribe('status',fn),
    onDisconnect:fn=>subscribe('disconnect',fn),
    write(text){
      if(!this.connected)throw disconnected();
      link.send(channel,DATA,Buffer.from(text));
    },
    resize(cols,rows){
      if(!this.connected)throw disconnected();
      const size=Buffer.allocUnsafe(4);
      size.writeUInt16LE(cols);size.writeUInt16LE(rows,2);
      link.send(channel,RESIZE,size);
      r.cols=cols;r.rows=rows;
    },
    async kill(){
      if(state==='exited'||state==='detached')return;
      return kill??=terminate(r);
    },
    detach(){
      if(state==='exited'||state==='detached')return;
      state='detached';
      if(link?.open())link.send(channel,CLOSE,Buffer.alloc(0));
      link?.close();
    },
  };
  return {
    disconnect,
    async attach(terminal,restoring){
      state='live';
      if(restoring){
        // The v0.1.23 paint is the screen, CSI ?9001 h/l, then one OSC
        // 7501 per saved status. A DATA frame can split or join these.
        const mode=/\x1b\[\?9001[hl]/g;
        const append=async()=>{
          first+=await receive();
          if(state!=='live')throw stale();
        };
        do{
          mode.lastIndex=Math.max(0,first.length-7);
          await append();
        }while(!mode.test(first));
        let pos=mode.lastIndex;
        const count=(terminal.status?1:0)+Object.keys(terminal.records||{}).length;
        for(let i=0;i<count;i++){
          let stop;
          while((stop=first.indexOf('\x1b\\',pos))<0)await append();
          pos=stop+2;
        }
        pty.replay=first.slice(0,pos);
        first=first.slice(pos);
      }
      snapshot([terminal]);
      subscription=link.request('events.subscribe',{terminal:r.address,labels:{mio:r.instance}});
      link.ready();
      return pty;
    },
    finished(t,text){first=text;end(t);return pty},
  };
}

module.exports=function herdr(options){
  async function use(fn,stream=false,launch){
    const peer=options.ssh?.(launch);
    const link=connect(peer||options);
    try{
      let info;
      if(peer){
        info=await link.line();
        if(info.supported===false)throw Object.assign(Error('工作站未安装 Herdr Core'),{code:'HERDR_UNSUPPORTED'});
        if(info.host!==peer.host||info.binding!==peer.binding)throw Error('工作站配对身份不匹配');
      }
      await link.hello();
      const value=await fn(link,info);
      if(!stream)link.close();
      return value;
    }catch(e){link.close();throw e}
  }
  function get(link,r){
    if(!local(r.address))throw stale();
    return link.call('terminal.get',{terminal:r.address});
  }
  function terminate(r){
    return use(async link=>{
      const t=await get(link,r);
      if(same(t,r)&&t.state==='finished')return;
      verify(t,r);
      await link.call('terminal.kill',{terminal:r.address});
    });
  }
  async function open(link,t,saved){
    // With no viewers hc may have switched to its headless grid. Claim
    // the last attached dimensions before it serializes the screen.
    const r=record(t);
    const {cols,rows}=saved||t;
    r.cols=cols;r.rows=rows;
    try{
      const reply=await link.call('terminal.attach',{terminal:t.address,cols,rows,history:1000});
      verify(reply.terminal,r);
      return await viewer(link,r,reply.channel,terminate).attach(reply.terminal,saved);
    }catch(e){
      if(!saved&&e.code==='finished'){
        // A short command can exit between run and attach. Preserve its
        // final screen and status without ever starting another copy.
        const done=await get(link,r);
        if(!same(done,r)||done.state!=='finished')throw stale();
        const {text}=await link.call('terminal.read',{terminal:r.address,lines:1000});
        return viewer(link,r,null,terminate).finished(done,text);
      }
      // run already owns a live PTY. Register its identity even when
      // the very first viewer fails, then use the normal reconnect path.
      if(!saved&&live(t))return viewer(link,r,null,terminate).disconnect(e);
      throw e;
    }
  }
  return {
    offline:r=>viewer(null,r,null,terminate).disconnect(disconnected()),
    list:()=>use(async link=>(await link.call('terminal.list',{})).terminals.filter(live)),
    start:({argv,cwd,env,cols,rows,instance,launch})=>use(async (link,info)=>{
      if(info){
        ({argv,cwd}=info);
        env={TERM:'xterm-256color',COLORTERM:'truecolor',MIO_TEAM_WINDOW:launch.window};
      }
      const t=await link.call('terminal.run',{argv,cwd,env,size:{cols,rows},labels:{mio:instance},
        no_parent:true,no_notify:true,wait:false,keep:false});
      if(!local(t.address)||t.labels?.mio!==instance)throw stale();
      const pty=await open(link,t);
      pty.cwd=cwd;
      return pty;
    },true,launch),
    attach:r=>use(async link=>{
      const t=await get(link,r);
      verify(t,r);
      return open(link,t,r);
    },true).catch(e=>{
      // The live list and get are snapshots. A program can exit or be
      // removed before attach or even while the first screen is in flight.
      if(e.code==='finished'||e.code==='not_found')throw stale();
      throw e;
    }),
  };
};
