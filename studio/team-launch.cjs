'use strict';
// Launch-only Codex and Claude adapters, adapted from Relay at ec7416f
// (thesahibnanda-max/relay, BSD-3-Clause, see LICENSE.relay). Leave the
// user's own system prompt, permission checks and other MCPs untouched.
const {createHmac}=require('node:crypto');
const path=require('node:path');
const fs=require('node:fs');

function proof(state,window){
  const host=window.split(':')[0];
  const key=fs.readFileSync(path.join(state,'agents',host+'.token'),'utf8').trim();
  return createHmac('sha256',key).update('mio-team/v1/'+window).digest('base64url');
}
function prepare(provider,args,window){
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
module.exports={prepare,proof};
