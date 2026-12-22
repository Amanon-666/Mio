'use strict';
// Invoked over the existing paired SSH master. No prompt or shell command
// comes from the browser. Only fixed commands are launched.
const providers = require('./providers.cjs');
const {spawn} = require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const home=require('node:os').homedir();
const state=path.join(home,'.local/state/dual-next/studio');
function bindingFor(host){
  if(!/^[a-z][a-z0-9_-]{0,62}$/.test(host))throw Error('无效的工作站');
  const pairing=fs.readFileSync(path.join(state,'agents',host+'.binding'));
  return require('node:crypto').createHash('sha256').update(pairing).digest('hex');
}

// Resolve the native CLI, project and launch policy on the execution host.
// No shell command, login environment or executable is supplied by the Mac.
async function herdr(host,payload){
  const file=path.resolve(__dirname,'../herdr/herdr-core');
  if(process.platform!=='linux'||!fs.existsSync(file)){
    process.stdout.write('{"supported":false}\n');
    return;
  }
  const binding=bindingFor(host);
  const info={host,binding};
  if(payload){
    const {action,provider,id,window}=JSON.parse(Buffer.from(payload,'base64url'));
    if(!window.startsWith(host+':')||!/^\w[\w-]*:[a-f0-9-]{36}$/.test(window))throw Error('窗口不属于此工作站');
    let cmd;
    if(action==='resume'&&['claude','agy'].includes(provider)&&/^[\da-f-]{36}$/i.test(id)){
      cmd=await providers.command(provider,id);
    }else if((action==='launch-native'&&provider==='codex')||(action==='launch'&&['claude','agy'].includes(provider))){
      const {cwd}=JSON.parse(Buffer.from(id,'base64url'));
      cmd={file:providers.executable(provider),args:[],cwd:cwd||home};
    }else throw Error('此终端不支持托管');
    if(!cmd.file)throw Error('工作站未安装对应 CLI');
    const args=require('./team-launch.cjs').prepare(provider,cmd.args,window);
    info.argv=['/usr/bin/env','-u','XDG_CONFIG_HOME','-u','XDG_STATE_HOME',cmd.file,...args];
    info.cwd=path.resolve(home,cmd.cwd);
  }
  fs.writeSync(1,JSON.stringify(info)+'\n');
  // Keep the Linux user's runtime and bus so Core can use user systemd.
  const {USER,LOGNAME,LANG,PATH,SHELL,XDG_RUNTIME_DIR,DBUS_SESSION_BUS_ADDRESS}=process.env;
  child(file,['connect'],home,{HOME:home,USER,LOGNAME,LANG,PATH,SHELL,XDG_RUNTIME_DIR,DBUS_SESSION_BUS_ADDRESS,
    HC_SESSION:'mio-'+binding.slice(0,12),XDG_CONFIG_HOME:state,XDG_STATE_HOME:state});
}
async function run() {
  const [action,provider,id] = process.argv.slice(2);
  if (action === 'herdr') return herdr(provider,id);
  if (action === 'list') return providers.list();
  if(['check','reply'].includes(action)&&['codex','claude','agy'].includes(provider)){
    const {waitForReply}=require('./native-replies.cjs');
    if(action==='check')return {ready:true};
    const {cwd,thread,mark,since,peer,pid,resume}=JSON.parse(Buffer.from(id,'base64url').toString());
    if(peer&&bindingFor(peer.host)!==peer.binding)throw Error('工作站配对身份不匹配');
    if(!/^\[Mio \d+\/(?:\d+ [a-f0-9-]+|[a-f0-9]{12})\]$/.test(mark))throw Error('缺少本轮标识');
    const control=new AbortController();
    const stop=()=>control.abort();
    const timer=setTimeout(stop,60000);
    // execFile keeps this pipe open. EOF means its SSH client went away.
    process.stdin.once('end',stop).resume();
    try{
      // An older controller sends no timestamp on the original read.
      const start=since===undefined&&!peer&&!resume?Date.now()-15000:since;
      return await waitForReply({provider,cwd:cwd||home,thread,mark,since:start,pid,resume,signal:control.signal,
        onStart:(actual,cursor)=>{
          clearTimeout(timer);
          const position=peer?' '+cursor.size+' '+cursor.ino:'';
          process.stderr.write('mio-start '+actual+position+'\n');
        }});
    }finally{
      clearTimeout(timer);
      process.stdin.off('end',stop).pause();
    }
  }
  if(action==='launch-native'&&provider==='codex'){
    const {cwd}=JSON.parse(Buffer.from(id,'base64url').toString());
    const cli=providers.executable(provider);
    if(!cli)throw Error('工作站未安装 Codex CLI。');
    return start(cli,[],cwd||require('node:os').homedir(),process.env);
  }
  if(action==='launch'&&['codex','agy','claude'].includes(provider)){
    const {port,cwd,host,source}=JSON.parse(Buffer.from(id,'base64url').toString());
    const base=require('node:os').homedir();
    const state=base+'/.local/state/dual-next/studio';
    const key=state+'/agents/'+host+'.key';
    const env={...process.env,DUAL_SOURCE:source,DUAL_GATEWAY_PORT:String(port),
      DUAL_CLIENT_KEY_FILE:require('node:fs').existsSync(key)?key:state+'-access.key'};
    const file=provider==='codex'?base+'/.local/share/dual-next/bin/dual-codex':providers.executable(provider);
    if(!file)throw Error('工作站未安装 '+provider);
    return start(file,[],cwd||base,env);
  }
  if (!['claude','agy'].includes(provider) || !/^[\da-f-]{36}$/i.test(id)) throw Error('无效的会话');
  if (action === 'detail') return providers.detail(provider,id);
  if (action !== 'resume') throw Error('无效的操作');
  const {file,args,cwd} = await providers.command(provider,id);
  return start(file,args,cwd,process.env);
}
function start(file,args,cwd,env){
  const window=process.argv[5];
  if(window){
    args=require('./team-launch.cjs').prepare(process.argv[3],args,window);
    env={...env,MIO_TEAM_WINDOW:window};
  }
  child(file,args,cwd,env);
}
function child(file,args,cwd,env){
  const proc = spawn(file,args,{cwd,env,stdio:'inherit'});
  proc.on('error', () => {process.exitCode=1; console.error('无法打开原会话');});
  proc.on('exit', code => {process.exitCode=code ?? 1;});
}
run().then(value => {if(value) process.stdout.write(JSON.stringify(value));})
  .catch(e => {console.error(e.message);process.exitCode=1;});
