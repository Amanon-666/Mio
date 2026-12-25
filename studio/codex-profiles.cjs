'use strict';

// Only names and opaque IDs belong to Studio. Each Codex CLI manages its own
// login and history inside a private CODEX_HOME, outside the gateway registry.
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {execFile}=require('node:child_process');

const fail=(message,status=400)=>{throw Object.assign(Error(message),{status})};
const options=['-c','cli_auth_credentials_store="file"','-c','forced_login_method="chatgpt"','-c','model_provider="openai"'];

// Only a recent native session can provide a snapshot. Never read auth.json:
// its file timestamp is a conservative boundary after re-login or renewal.
function lastQuota(home){
  const auth=fs.lstatSync(path.join(home,'auth.json'),{throwIfNoEntry:false});
  const file=path.join(home,'state_5.sqlite');
  if(!auth?.isFile()||!fs.lstatSync(file,{throwIfNoEntry:false})?.isFile())return;
  const {DatabaseSync}=require('node:sqlite');
  const db=new DatabaseSync(file,{readOnly:true});
  let row;
  try{
    row=db.prepare(`SELECT rollout_path FROM threads WHERE archived=0 AND model_provider='openai'
      AND (thread_source IS NULL OR thread_source='user') ORDER BY updated_at_ms DESC LIMIT 1`).get();
  }finally{db.close()}
  if(!row?.rollout_path)return;
  const rollout=fs.realpathSync(row.rollout_path);
  if(!rollout.startsWith(path.join(fs.realpathSync(home),'sessions')+path.sep)||!rollout.endsWith('.jsonl'))return;
  const fd=fs.openSync(rollout,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
  try{
    const {size}=fs.fstatSync(fd);
    const tail=Buffer.alloc(Math.min(size,256*1024));
    const n=fs.readSync(fd,tail,0,tail.length,size-tail.length);
    // Skip conversations, tools and partial lines without decoding their text.
    const marker=tail.lastIndexOf('"type":"token_count"',n-1);
    if(marker<0)return;
    const start=tail.lastIndexOf(10,marker)+1,end=tail.indexOf(10,marker);
    if((!start&&size>n)||end<0)return;
    const {type,payload,timestamp}=JSON.parse(tail.toString('utf8',start,end));
    const at=Date.parse(timestamp);
    if(type!=='event_msg'||payload?.type!=='token_count'||!Number.isFinite(at)||at<Math.max(auth.mtimeMs,auth.ctimeMs))return;
    const rates=payload.rate_limits;
    if(rates?.limit_id!=='codex')return;
    const windows=[rates.primary,rates.secondary]
      .filter(w=>Number.isFinite(w?.used_percent)&&w.used_percent>=0&&w.used_percent<=100)
      .map(w=>({usedPercent:w.used_percent,windowMinutes:Number.isInteger(w.window_minutes)?w.window_minutes:null,
        resetsAt:Number.isInteger(w.resets_at)?w.resets_at:null}));
    if(windows.length)return {at:new Date(at).toISOString(),windows};
  }finally{fs.closeSync(fd)}
}

module.exports=function(root,clients,executable,type='codex'){
  const directory=path.join(root,type+'-profiles');
  const registry=path.join(directory,'profiles.json');
  const read=()=>fs.existsSync(registry)?JSON.parse(fs.readFileSync(registry,'utf8')):[];
  const binding=id=>clients.binding(type,'profileId',id);

  // This is the trusted terminal UI, including explicitly trusted SSH views.
  // The agent and public model listeners never receive profile operations.
  function enabled(req){
    return process.platform==='darwin'&&req.socket.localPort===19421&&!req.dualAgent;
  }
  function requireLocal(req){
    if(!enabled(req))fail('独立登录仅供本机工作台使用。',403);
  }
  function find(rows,id,bound=false){
    const entry=rows.find(p=>p.id===id);
    if(!entry||entry.hidden&&!bound)fail('此登录已不在列表中，请重新选择。',404);
    return entry;
  }
  function profileDirectory(id){
    const codexHome=path.join(directory,id);
    const info=fs.lstatSync(codexHome,{throwIfNoEntry:false});
    if(!info?.isDirectory()||info.uid!==process.getuid()||info.mode&0o077)
      fail('此登录的本机目录不可用，请检查目录权限。',409);
    return codexHome;
  }
  function historyHome(id,bound=false){
    return profileDirectory(find(read(),id,bound).id);
  }
  function spec(id){
    const codexHome=profileDirectory(id);
    const file=executable();
    if(!file)fail('本机未安装 '+type+' CLI。',409);
    const env={CODEX_HOME:codexHome};
    for(const k of ['HOME','PATH','SHELL','USER','LOGNAME','LANG','LC_ALL','LC_CTYPE','TERM',
                     'TMPDIR','TZ','SSH_AUTH_SOCK','NO_PROXY','DUAL_STUDIO_STATE']){
      if(process.env[k]!==undefined)env[k]=process.env[k];
    }
    if(type!=='codex'){
      delete env.CODEX_HOME;
      if(type==='claude')env.CLAUDE_CONFIG_DIR=codexHome;
      else env.HOME=codexHome;
      return {file,args:type==='agy'?['--no-server']:[],env,profileId:id,profileHome:codexHome};
    }
    return {file,args:[...options],env,profileId:id,codexHome};
  }
  function command(req,id){
    requireLocal(req);
    return savedCommand(id);
  }
  function savedCommand(id,bound=false){
    const row=find(read(),id,bound);
    return {...spec(row.id),profileName:row.name};
  }
  async function status(id){
    let cli;
    try{cli=spec(id)}
    catch(e){if(e.status===409)return 'unknown';throw e}
    return new Promise(resolve=>{
      execFile(cli.file,[...cli.args,'login','status'],{
        env:cli.env,cwd:cli.codexHome,timeout:5000,maxBuffer:16384
      },(err,out,diagnostic)=>{
        if(!err)return resolve('logged_in');
        resolve(err.code===1&&/\bnot logged in\b/i.test(out+diagnostic)?'signed_out':'unknown');
      });
    });
  }
  async function list(req,brief=false){
    requireLocal(req);
    const profiles=read().filter(p=>!p.hidden).map(({id,name})=>({id,name,inUse:binding(id)==='active'}));
    if(brief||type!=='codex')return {profiles};
    async function inspect(p){
      p.status=await status(p.id);
      if(p.status!=='logged_in')return;
      try{p.quota=lastQuota(path.join(directory,p.id))}
      catch(e){
        // A busy, moved or incompatible local history is not a balance.
        if(e.code!=='ERR_SQLITE_ERROR'&&e.code!=='ENOENT'&&!(e instanceof SyntaxError))throw e;
      }
    }
    // Keep the number of native CLI processes independent of list length.
    let next=0;
    async function worker(){
      while(next<profiles.length)await inspect(profiles[next++]);
    }
    await Promise.all(Array.from({length:Math.min(3,profiles.length)},worker));
    return {profiles};
  }
  async function change(req,data,initialize){
    requireLocal(req);
    const op=data?.op;
    let rows=read();
    if(!['create','rename','remove'].includes(op))fail('无效的登录操作。');
    const item=op==='create'?{id:randomUUID()}:find(rows,data.id);
    if(op==='remove'){
      const state=binding(item.id);
      if(state==='active')fail('此登录正在使用中，请等待回复结束或退出对应的终端。',409);
      if(state==='saved')item.hidden=true;
      else rows.splice(rows.indexOf(item),1);
    }else{
      const name=typeof data.name==='string'?data.name.trim():'';
      if(!name||name.length>40||/[@＠/\\\p{Cc}]/u.test(name))
        fail('请输入 1–40 字的简称，不使用邮箱、路径或控制符。');
      const checkName=()=>{
        if(rows.some(p=>!p.hidden&&p!==item&&p.name.toLowerCase()===name.toLowerCase()))fail('请使用不同的登录名称。',409);
      };
      checkName();
      item.name=name;
      if(op==='create'){
        fs.mkdirSync(directory,{recursive:true,mode:0o700});
        const home=path.join(directory,item.id);
        fs.mkdirSync(home,{mode:0o700});
        if(initialize){
          // Keep this directory private until setup succeeds. Another window
          // may change the list while the native CLI is running.
          try{
            await initialize(spec(item.id));
            rows=read();
            checkName();
          }catch(error){
            fs.rmSync(home,{recursive:true});
            throw error;
          }
        }
        rows.push(item);
      }
    }
    const tmp=registry+'.tmp';
    fs.writeFileSync(tmp,JSON.stringify(rows),{mode:0o600});
    fs.renameSync(tmp,registry);
    return {id:item.id,...await list(req,true)};
  }
  return {enabled,list,change,command,savedCommand,historyHome};
};
