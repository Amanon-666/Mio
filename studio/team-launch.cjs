'use strict';
// Launch-only Codex and Claude adapters, adapted from Relay at ec7416f
// (thesahibnanda-max/relay, BSD-3-Clause, see LICENSE.relay). Leave the
// user's own system prompt and other MCPs untouched.
const {createHmac}=require('node:crypto');
const path=require('node:path');
const fs=require('node:fs');

function proof(state,window){
  const host=window.split(':')[0];
  const key=fs.readFileSync(path.join(state,'agents',host+'.token'),'utf8').trim();
  return createHmac('sha256',key).update('mio-team/v1/'+window).digest('base64url');
}
function fullAccess(){
  const root=process.env.DUAL_STUDIO_STATE||path.join(require('node:os').homedir(),'.local/state/dual-next/studio');
  const file=path.join(root,'cli-access.json');
  return fs.existsSync(file)&&JSON.parse(fs.readFileSync(file,'utf8')).fullAccess===true;
}
function prepare(provider,args,window){
  // An owner setting on the execution host; never set by an API request.
  if(fullAccess())args=[...(provider==='codex'?['--sandbox','danger-full-access','--ask-for-approval','never']:['--dangerously-skip-permissions']),...args];
  return prepareMcp(provider,args,window);
}
// Managed sessions retain their own permission policies. Only the native
// terminal launcher above inherits the user's terminal preference.
function prepareMcp(provider,args,window){
  const server={command:process.execPath,args:[path.join(__dirname,'team-mcp.cjs')]};
  if(provider==='codex'){
    const flags={...server,env_vars:['MIO_TEAM_WINDOW','DUAL_STUDIO_STATE'],tool_timeout_sec:120};
    return [...Object.entries(flags).flatMap(([k,v])=>['-c','mcp_servers.mio_team.'+k+'='+JSON.stringify(v)]),...args];
  }
  if(provider==='claude'){
    const cfg={mcpServers:{mio_team:{type:'stdio',...server,env:{MIO_TEAM_WINDOW:window}}}};
    return ['--mcp-config',JSON.stringify(cfg),...args];
  }
  // AGY registers the same stdio server once with 'agy mcp add'.
  return args;
}
module.exports={prepare,prepareMcp,proof,fullAccess};
