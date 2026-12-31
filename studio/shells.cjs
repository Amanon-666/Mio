'use strict';
// Plain shells opened in a project. They run on the same PTY host as the
// assistants' CLIs and outlive the window the same way, but they are nobody's
// conversation: no name to address, no group, no history, no status to report.
const {execFile}=require('node:child_process');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const prefix='shell:mac:',limit=24;
const fail=(message,status=400)=>{throw Object.assign(Error(message),{status})};

// The shell reads the reader's own profile. Nothing of the relay's address,
// tokens or login folders may reach what is started from it.
function command(){
  const {username,shell,homedir}=os.userInfo();
  const {PATH,LANG,TMPDIR,SSH_AUTH_SOCK}=process.env;
  const env={HOME:process.env.HOME||homedir,USER:username,LOGNAME:username,SHELL:shell||'/bin/zsh',PATH,TMPDIR,
    TERM_PROGRAM:'Mio',...LANG?{LANG}:{LC_CTYPE:'UTF-8'}};
  for(const name in env)if(env[name]===undefined)delete env[name];
  // The host drops every variable with AUTH in its name. This one is only
  // the path of the agent's socket, and git over SSH needs it.
  const args=[...SSH_AUTH_SOCK?['SSH_AUTH_SOCK='+SSH_AUTH_SOCK]:[],env.SHELL,'-l'];
  return {file:'/usr/bin/env',args,env};
}
// What holds the terminal right now, the shell itself or a program in it.
function foreground(pid,done){
  // A process that cannot even be started throws instead of calling back.
  const ps=(args,then)=>{
    try{execFile('/bin/ps',args,{timeout:3000},(error,out)=>then(error?'':out.trim()))}
    catch{then('')}
  };
  ps(['-o','tpgid=','-p',String(pid)],group=>{
    if(!(Number(group)>0))return done('',false);
    ps(['-o','comm=','-p',group],name=>done(path.basename(name.replace(/^-/,'')).slice(0,40),Number(group)!==pid));
  });
}
module.exports=function({sessions,screen,changed}){
  const open=new Map();
  const owns=id=>typeof id==='string'&&id.startsWith(prefix);
  const pid=id=>{const pty=sessions().get(id)?.pty;return pty?.record?.pid||pty?.pid};
  function tell(view,event){for(const notify of view.peers)notify(event)}
  function look(id,view){
    clearTimeout(view.looking);
    view.looking=setTimeout(()=>{
      const at=pid(id);
      if(at)foreground(at,(program,busy)=>{
        if(open.get(id)!==view||program===view.program&&busy===view.busy)return;
        Object.assign(view,{program,busy});
        tell(view,{program,busy});
      });
    },250);
    view.looking.unref?.();
  }
  function add({id,cwd,started,cols,rows,disconnected},replay){
    const view={id,cwd,started,disconnected,peers:new Set(),...screen(cols,rows)};
    open.set(id,view);
    if(replay)view.screen.write(replay);
    look(id,view);
  }
  async function create({cwd,cols,rows}){
    if(typeof cwd!=='string'||!path.isAbsolute(cwd)||!fs.statSync(cwd,{throwIfNoEntry:false})?.isDirectory())
      fail('本机找不到这个项目目录');
    if(open.size>=limit)fail('开着的终端太多，先关掉几个',409);
    const id=prefix+randomUUID(),meta={id,window:'mac:'+randomUUID(),cwd,started:Date.now()};
    add({...meta,...await sessions().open(meta,{...command(),cwd,cols,rows}),cwd});
    changed();
    return {id};
  }
  function reset(id,replay){
    const view=open.get(id);
    view.disconnected=replay===null;
    if(view.disconnected)return tell(view,{disconnected:true});
    view.screen.reset();
    view.screen.write(replay,()=>{
      if(open.get(id)!==view)return;
      const {cols,rows}=view.screen;
      tell(view,{cols,rows,data:view.snapshot.serialize(),reset:true});
    });
  }
  function publish({type,terminalId:id,data}){
    const view=open.get(id);
    if(!view)return;
    if(type==='host.terminal.output'){
      view.screen.write(data);
      tell(view,{data});
      return look(id,view);
    }
    if(type!=='host.terminal.closed')return;
    clearTimeout(view.looking);
    open.delete(id);sessions().forget(id);
    tell(view,{closed:true});
    view.screen.dispose();
    changed();
  }
  function resize(id,cols,rows){
    const view=open.get(id),size=sessions().resize({terminalId:id,cols,rows});
    view.screen.write('',()=>{if(open.get(id)===view)view.screen.resize(size.cols,size.rows)});
  }
  const list=()=>Array.from(open.values(),({id,cwd,started,program,busy,disconnected})=>
    ({id,cwd,started,program,busy:!!busy,disconnected:!!disconnected}));
  return {owns,has:id=>open.has(id),get:id=>open.get(id),add,create,reset,publish,resize,list};
};
