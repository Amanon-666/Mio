'use strict';
// Only a user-selected local file can become a launch option. Browser requests
// carry opaque references, never command fragments, file contents or credentials.
const path=require('node:path');
const fs=require('node:fs');
const os=require('node:os');
const {randomUUID}=require('node:crypto');
const execFile=require('node:util').promisify(require('node:child_process').execFile);
const fail=(message,status=400)=>{throw Object.assign(Error(message),{status})};

// Claude applies --settings.env after the launch environment. A different
// credential, config directory or provider would override the chosen login.
function checkClaudeLogin(file,home){
  let cfg;
  try{cfg=JSON.parse(fs.readFileSync(file,'utf8'))}
  catch{fail('无法读取 Claude 启动配置，请选择有效的 JSON 文件。')}
  const env=cfg?.env||{};
  const override=['ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','CLAUDE_CODE_OAUTH_TOKEN','ANTHROPIC_BASE_URL']
    .some(k=>Object.hasOwn(env,k)&&env[k]!=='');
  const provider=['BEDROCK','VERTEX','FOUNDRY','ANTHROPIC_AWS']
    .some(k=>/^(1|true|yes|on)$/i.test(String(env['CLAUDE_CODE_USE_'+k]).trim()));
  if(cfg?.apiKeyHelper||override||provider||(Object.hasOwn(env,'CLAUDE_CONFIG_DIR')&&env.CLAUDE_CONFIG_DIR!==home))
    fail('此配置会覆盖 Claude 独立登录或服务地址。请更换配置，或选择「沿用原生配置」。');
}

module.exports=function(root,clients,profiles,providers){
  const accounts={codex:profiles};
  for(const type of ['claude','agy']){
    accounts[type]=require('./codex-profiles.cjs')(root,clients,()=>providers.executable(type),type);
  }
  const registry=path.join(root,'cli-files.json');
  const read=()=>fs.existsSync(registry)?JSON.parse(fs.readFileSync(registry,'utf8')):[];
  function requireLocal(req,type){
    if(!profiles.enabled(req))fail('请在本机管理启动配置。',403);
    if(!Object.hasOwn(accounts,type))fail('请选择助手。');
  }
  async function options(req,data){
    const {provider:type,op}=data;
    requireLocal(req,type);
    let id;
    if(op==='pick'){
      const ext=type==='codex'?'toml':'json';
      const script='POSIX path of (choose file with prompt "选择受信任的 '+type+' 启动配置（.'+ext+'）")';
      let selection;
      try{selection=(await execFile('/usr/bin/osascript',['-e',script])).stdout.trimEnd()}
      catch(e){if(e.stderr?.includes('-128'))return {cancelled:true};fail('无法打开文件选择器。')}
      if(!selection.endsWith('.'+ext)||!fs.statSync(selection).isFile())fail('请选择 .'+ext+' 配置文件。');
      const files=read();
      let item=files.find(f=>f.provider===type&&f.file===selection);
      if(!item||item.hidden){
        if(item)delete item.hidden;
        else{
          item={provider:type,id:randomUUID(),file:selection};
          files.push(item);
        }
        fs.writeFileSync(registry,JSON.stringify(files),{mode:0o600});
      }
      id=item.id;
    }else if(op==='forget'){
      const files=read();
      const item=files.find(f=>f.provider===type&&f.id===data.id&&!f.hidden);
      if(!item)fail('此配置已不在列表中，请重新选择。',404);
      const state=clients.binding(type,'configId',item.id);
      if(state==='active')fail('此配置正在使用中，请等待回复结束或退出对应的终端。',409);
      if(state==='saved')item.hidden=true;
      else files.splice(files.indexOf(item),1);
      fs.writeFileSync(registry,JSON.stringify(files),{mode:0o600});
    }else if(op!=='list'){
      id=(await accounts[type].change(req,data)).id;
      if(type==='agy'&&op==='create'){
        // Register only inside this new profile. Explicit sign-in stays in AGY.
        const spec=accounts[type].command(req,id);
        const bridge=path.resolve(__dirname,'../../shared/team-mcp.cjs');
        try{
          await execFile(spec.file,[...spec.args,'mcp','add','mio_team',process.execPath,bridge],
                         {env:spec.env,cwd:spec.profileHome,timeout:6000});
        }catch{
          fail('登录目录已建立，但此 AGY 未能注册 Mio 消息工具。');
        }
      }
    }
    const result=await accounts[type].list(req,true);
    return {...result,id,files:read().filter(f=>f.provider===type&&!f.hidden).map(f=>({id:f.id,name:path.basename(f.file)}))};
  }
  function settings(req,type,spec,id){
    requireLocal(req,type);
    return savedSettings(type,spec,id);
  }
  function savedSettings(type,spec,id,bound=false){
    const entry=read().find(f=>f.provider===type&&f.id===id);
    if(!entry||entry.hidden&&!bound)fail('此配置已不在列表中，请重新选择。',404);
    if(!fs.statSync(entry.file,{throwIfNoEntry:false})?.isFile())fail('启动文件已移动，请重新选择。');
    if(type==='claude'&&spec.profileId)checkClaudeLogin(entry.file,spec.profileHome);
    let flags=['--settings',entry.file];
    if(type==='codex'){
      // Codex -p only accepts a name in the selected CODEX_HOME.
      const dir=spec.codexHome||process.env.CODEX_HOME||path.join(os.homedir(),'.codex');
      const name='mio-'+entry.id;
      fs.mkdirSync(dir,{recursive:true,mode:0o700});
      const alias=path.join(dir,name+'.config.toml');
      const info=fs.lstatSync(alias,{throwIfNoEntry:false});
      if(!info)fs.symlinkSync(entry.file,alias);
      else if(!info.isSymbolicLink()||fs.readlinkSync(alias)!==entry.file)fail('配置名冲突，请重新添加启动文件。');
      flags=['--profile',name];
    }
    const pos=spec.file==='/usr/bin/env'?2:0;
    spec.args=[...spec.args.slice(0,pos),...flags,...spec.args.slice(pos)];
    spec.configId=entry.id;
    spec.configName=path.basename(entry.file);
  }
  return {options,settings,savedSettings,accounts};
};
