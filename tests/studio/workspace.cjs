'use strict';
// Runs the relay modules exactly as the installer lays them out, against a
// throwaway HOME, database and CLI. Nothing here touches an installed Mio,
// a login or a model.
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const repo=path.resolve(__dirname,'../..');

// The relay needs the npm packages the installer bundles. Use the locked
// development copy, or the one an installed Mio already carries.
function packages(){
  const found=[path.join(repo,'studio/runtime/node_modules'),
    path.join(os.homedir(),'.local/share/dual-next/studio/agent/node_modules')].find(dir=>fs.existsSync(path.join(dir,'diff')));
  if(!found)throw Error('缺少测试依赖，请先运行 npm ci --prefix studio/runtime --ignore-scripts');
  return found;
}

function assemble(){
  const modules=packages();
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'mio-test-')));
  process.on('exit',()=>fs.rmSync(dir,{recursive:true,force:true}));
  const app=path.join(dir,'app');
  fs.mkdirSync(app);
  execFileSync('python3',['-B','-c',
    'import sys;from pathlib import Path;import install;install.assemble(Path(sys.argv[1]),Path(sys.argv[2]))',
    path.join(repo,'upstream/remote_codex'),app],{cwd:path.join(repo,'studio'),stdio:['ignore','ignore','inherit']});
  fs.symlinkSync(modules,path.join(app,'node_modules'));
  return {dir,app};
}

const models=['low','medium','high','xhigh'].flatMap(level=>[
  ['gemini-4-neon-'+level,'Gemini Neon ('+level+')'],['gemini-helium-'+level,'Gemini Helium ('+level+')']])
  .concat([['gemini-pro-orchestrator-neon','Orchestrator (Neon)'],['claude-opus-5-5-high','Claude Opus 5.5 (High)']]);

// Mirrors the wiring in board.cjs, without its HTTP routes and terminals.
function start({agy={},claude,codex,wire=true}={}){
  const {dir,app}=assemble();
  const home=path.join(dir,'home'),root=path.join(dir,'state'),cwd=path.join(dir,'project');
  for(const folder of [path.join(home,'.local/bin'),path.join(root,'agents'),cwd])fs.mkdirSync(folder,{recursive:true});
  fs.writeFileSync(path.join(root,'agents/mac.token'),'test');
  for(const name of ['agy','claude','codex'])fs.copyFileSync(path.join(repo,'tests/fixtures',name),path.join(home,'.local/bin',name));
  const setAgy=value=>fs.writeFileSync(path.join(home,'agy.json'),JSON.stringify({models,...value}));
  setAgy(agy);
  fs.writeFileSync(path.join(home,'claude.json'),JSON.stringify({models:claude||[
    {value:'default',displayName:'Default',resolvedModel:'claude-sonnet-5-5'},
    {value:'sonnet',displayName:'Sonnet',resolvedModel:'claude-sonnet-5-5',supportedEffortLevels:['low','high']},
    {value:'opus',displayName:'Opus',resolvedModel:'claude-opus-5-5',supportedEffortLevels:['low','high']}]}));
  fs.writeFileSync(path.join(home,'codex.json'),JSON.stringify({models:codex||[
    ['gpt-6-sol','GPT-6 Sol',['medium','high']],['gpt-6-astra','GPT-6 Astra',['medium']]]}));
  Object.assign(process.env,{HOME:home,RELAY_STATE_ROOT:root,DUAL_STUDIO_STATE:root,MIO_LOCAL_ONLY:'1',MIO_STRICT_STATES:'1'});
  for(const name of ['CLAUDE_CONFIG_DIR','DUAL_REAL_CODEX_BIN','DUAL_STUDIO_CODEX_HOME'])delete process.env[name];

  const load=name=>require(path.join(app,name));
  const events=[],handoffs=[];
  const ledger={note(){},references(){},links(){},bind(){},handoff:row=>handoffs.push(row),resolve:()=>undefined};
  let live;
  function open(){
    const managed=new Map(),clients=new Map();
    const publish=event=>events.push(event);
    let dialogs;
    const roster={get:id=>clients.get(id)||managed.get(id),has:id=>clients.has(id)||managed.has(id),
      address:id=>dialogs.address(id),prior(){}};
    const rounds=load('apps/relay/live-rounds.cjs')({clients:roster,sessions:{},remote(){},ledger,
      createPeers:(...args)=>dialogs.createPeers(...args),publishRound:round=>publish({round})});
    dialogs=load('apps/relay/conversations.cjs')({root,options:{accounts:{}},clients,managed,prior(){},rounds,publish,
      ledger,nativeOwner(){}});
    rounds.restore(dialogs.candidates,{completedTurn:dialogs.completedTurn});
    const tool=(id,name,args)=>{
      const discovery={};
      return rounds.tool(id,name,args,dialogs.candidates(id,discovery),discovery);
    };
    return live={dialogs,rounds,managed,tool,action:dialogs.action};
  }
  if(wire)open();
  const sent=method=>fs.existsSync(path.join(home,'agy.log'))?fs.readFileSync(path.join(home,'agy.log'),'utf8')
    .trim().split('\n').map(JSON.parse).filter(row=>row.method===method):[];
  const info=id=>live.dialogs.list().find(row=>row.id===id);
  async function until(check){
    for(let i=0;i<400;i++){
      const value=check();
      if(value)return value;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    throw Error('等待超时：'+check);
  }
  const idle=id=>until(()=>!['working','thinking','approval'].includes(info(id).state)&&info(id));
  return {app,root,home,cwd,events,handoffs,load,open,setAgy,sent,info,idle,until,
    get dialogs(){return live.dialogs},get rounds(){return live.rounds},
    tool:(...args)=>live.tool(...args),action:data=>live.action(data)};
}
module.exports={repo,assemble,start,models};
