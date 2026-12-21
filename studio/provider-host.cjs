'use strict';
// Invoked over the existing paired SSH master. No prompt or shell command
// comes from the browser. Only fixed commands are launched.
const providers = require('./providers.cjs');
const {spawn} = require('node:child_process');
async function run() {
  const [action,provider,id] = process.argv.slice(2);
  if (action === 'list') return providers.list();
  if(['check','reply'].includes(action)&&['codex','claude','agy'].includes(provider)){
    const {waitForReply}=require('./native-replies.cjs');
    if(action==='check')return {ready:true};
    const {cwd,thread,mark}=JSON.parse(Buffer.from(id,'base64url').toString());
    if(!/^\[Mio \d+\/(?:\d+ [a-f0-9-]+|[a-f0-9]{12})\]$/.test(mark))throw Error('缺少本轮标识');
    return waitForReply({provider,cwd:cwd||require('node:os').homedir(),thread,mark,since:Date.now()-15000,
      signal:AbortSignal.timeout(30*60*1000),onStart:id=>process.stderr.write('mio-start '+id+'\n')});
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
  const child = spawn(file,args,{cwd,env,stdio:'inherit'});
  child.on('error', () => {process.exitCode=1; console.error('无法打开原会话');});
  child.on('exit', code => {process.exitCode=code ?? 1;});
}
run().then(value => {if(value) process.stdout.write(JSON.stringify(value));})
  .catch(e => {console.error(e.message);process.exitCode=1;});
