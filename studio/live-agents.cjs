'use strict';
// A conversation's CLI stays up between turns. Starting one again signs in,
// reconnects every MCP server and reloads the thread, which took seconds
// before each message even reached the model.
const {createInterface}=require('node:readline');

// One child process and whoever is using it now. Between turns nobody is, and
// the adapter says which lines are harmless. Anything else means the CLI has
// started work Mio is not showing, so the process is closed.
// How long output may still arrive after the CLI process has exited.
const EXIT_DRAIN=300;
class LiveAgent{
  constructor(child,window){
    this.child=child;this.window=window;this.holder=null;
    this.closed=new Promise(resolve=>{
      const end=code=>{
        if(this.ended)return;
        clearTimeout(this.killing);clearTimeout(this.draining);
        this.ended=true;resolve(code);
        this.holder?.close?.(code);
      };
      child.once('close',end);
      // A background process the CLI started can inherit its stdout and keep
      // the pipe open long after the CLI itself has exited. Read what was
      // already written, then let go of the pipe instead of waiting for it.
      child.once('exit',code=>{
        this.draining=setTimeout(()=>{
          child.stdout?.destroy();child.stderr?.destroy();
          end(code);
        },EXIT_DRAIN);
        this.draining.unref?.();
      });
    });
    const failed=error=>{
      // A CLI that exits first closes its input. That is not another failure.
      if(error.code==='EPIPE')return;
      this.error=error;this.holder?.error?.(error);
    };
    child.on('error',failed);
    child.stdin.on('error',failed);
    child.stderr?.setEncoding('utf8').on('data',text=>this.holder?.stderr?.(text));
    createInterface({input:child.stdout,crlfDelay:Infinity}).on('line',line=>this.holder?.line?.(line));
  }
  get alive(){
    const {child}=this;
    return !this.ended&&!this.error&&child.exitCode===null&&!child.signalCode&&child.stdin.writable;
  }
  // An idle CLI must not keep Mio from quitting. It leaves on its own when
  // Mio's end of the pipe closes.
  hold(on){
    const {child}=this;
    for(const part of [child,child.stdin,child.stdout,child.stderr])part?.[on?'ref':'unref']?.();
  }
  send(row){this.child.stdin.write(JSON.stringify(row)+'\n')}
  rest(harmless){
    this.hold(false);
    this.holder={line:line=>{
      let quiet=false;
      try{quiet=!line.trim()||harmless(JSON.parse(line))}catch{}
      if(!quiet)this.close();
    }};
  }
  // Input ending is the normal way out. A CLI still there after the grace
  // period must not hold on to the thread. Resolves once it has let go, or
  // when waiting longer would only keep the user from going on.
  close(grace=2000){
    const {child}=this;
    if(child.stdin.writable)child.stdin.end();
    if(!this.ended&&!this.killing&&child.exitCode===null&&!child.signalCode){
      this.killing=setTimeout(()=>child.kill('SIGKILL'),grace);
      this.killing.unref();
    }
    return this.leaving??=Promise.race([this.closed,new Promise(resolve=>setTimeout(resolve,grace+500))]);
  }
  // Lines in order for a reader that awaits between them. The reader may stop
  // at any line; what follows goes to the next holder.
  async *lines(holder={}){
    const rows=[];
    let wake;
    this.holder={...holder,line(line){rows.push(line);wake?.()},close(code){holder.close?.(code);wake?.()}};
    // An executable that never started still closes, after its error.
    for(;;){
      if(rows.length)yield rows.shift();
      else if(this.ended)return;
      else await new Promise(resolve=>{wake=resolve});
    }
  }
}

// `key` covers everything a running CLI cannot change: its program, login and
// folder. `same` tells whether the thread is still where the CLI left it, so a
// turn taken elsewhere is never answered from this process's older memory.
// One owner has one CLI. Another may start only after `drop` has resolved.
function pool({idle=10*60000,max=2}={}){
  const kept=new Map();
  async function drop(owner){
    const row=kept.get(owner);
    if(!row)return;
    kept.delete(owner);
    clearTimeout(row.expiry);
    await row.agent.close();
  }
  return {
    drop,
    keep(owner,key,agent,same){
      drop(owner);
      if(!agent.alive)return void agent.close();
      while(kept.size>=max)drop(kept.keys().next().value);
      const row={agent,key,same};
      row.expiry=setTimeout(()=>drop(owner),idle);
      row.expiry.unref();
      kept.set(owner,row);
      agent.closed.then(()=>{if(kept.get(owner)===row)drop(owner)});
    },
    async take(owner,key){
      const row=kept.get(owner);
      if(!row)return;
      let usable=row.agent.alive&&row.key===key;
      try{usable&&=row.same?.()??true}catch{usable=false}
      if(!usable)return drop(owner);
      kept.delete(owner);
      clearTimeout(row.expiry);
      row.agent.hold(true);
      return row.agent;
    },
    has:(owner,key)=>{
      const row=kept.get(owner);
      return !!row&&row.agent.alive&&(key===undefined||row.key===key);
    },
    close(){for(const owner of [...kept.keys()])drop(owner)}
  };
}
module.exports={LiveAgent,pool};
