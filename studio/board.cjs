'use strict';
const {replyReceipt}=require('./team-rules.cjs');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const {EventEmitter,once}=require('node:events');
const {createInterface}=require('node:readline');
const teamLaunch=require('../../shared/team-launch.cjs');
const providers = require('../../shared/providers.cjs');
const {runningThread,codexRollout,codexHistory}=require('../../shared/native-replies.cjs');
const {Terminal}=require('@xterm/headless');
const {SerializeAddon}=require('@xterm/addon-serialize');
const TerminalHost=require('./terminal-host.cjs');
const searchHistory=require('./history-search.cjs');
const root = process.env.RELAY_STATE_ROOT;
const workspaceOnly=process.env.MIO_LOCAL_ONLY==='1';
// Old task metadata stays on its owner's Mac. No writers or job runner.
const priorBoard=path.join(root,'mio-board.json'),priorJobs=path.join(root,'mio-work.json');
const hasRecords=fs.existsSync(priorBoard)||fs.existsSync(priorJobs);
const config = path.dirname(root);
const clients = new Map(), starts = new Map(), snapshots = new Map();
// Closed panes can request an exact continuation for this relay lifetime.
const reopenable = new Map();
// A managed conversation can take part in message delivery without
// becoming a PTY. Terminal operations below still use clients exclusively.
const managed=new Map();
const roster={
  get:id=>clients.get(id)||managed.get(id),
  address:id=>dialogs.address(id),
  has:id=>clients.has(id)||managed.has(id),
  prior:id=>require('./models.cjs').priorPeer(id.slice('codex:mac:'.length)),
  binding(provider,field,id){
    const prefix=provider+':mac:';
    for(const [key,v] of clients)if(key.startsWith(prefix)&&v[field]===id)return 'active';
    for(const meta of openingThreads.values())if(meta.id.startsWith(prefix)&&meta[field]===id)return 'active';
    // Archived and recently deleted dialogs can both be restored.
    let saved;
    for(const {dialog,current,returning} of managed.values()){
      if(dialog?.provider!==provider||dialog[field]!==id)continue;
      if(current||returning)return 'active';
      saved='saved';
    }
    for(const v of reopenable.values())if(v.provider===provider&&v[field]===id)return 'saved';
    return saved;
  }
};
const profiles=require('./codex-profiles.cjs')(root,roster,()=>providers.executable('codex'));
const launchOptions=require('./cli-options.cjs')(root,roster,profiles,providers);
// Mio's own mistakes. Their English is for the log, not for the reader.
const isBug=e=>[TypeError,ReferenceError,RangeError].some(kind=>e instanceof kind);
const fail = (message,status=400) => {throw Object.assign(Error(message),{status})};
const text = (s,max) => typeof s==='string' && s.length<=max ? s.trim() : fail('内容过长或格式不正确');
function key(s) {
  if (typeof s !== 'string' || !/^(codex|agy|claude|task|shell):[\w-]{1,63}:[^\x00-\x1f]{1,540}$/.test(s)) fail('未找到对应的任务');
  return s;
}
async function body(req,max=300000) {
  if (!req.headers['content-type']?.startsWith('application/json')) fail('需要 JSON');
  let size=0, parts=[];
  for await (const data of req) {
    if ((size+=data.length)>max) fail('内容过长',413);
    parts.push(data);
  }
  try {return JSON.parse(Buffer.concat(parts).toString())} catch {fail('数据格式无效')}
}
function target(host,action,provider='',id='') {
  if (!/^[a-z][a-z0-9_-]{0,62}$/.test(host)) fail('无效的主机');
  const source=sources()
    .find(s=>s.id===host&&s.host&&s.agent);
  if(!source||(action==='herdr'&&!source.paired))fail('工作站尚未配对',404);
  const launch=['resume','launch','launch-native'].includes(action);
  const probe=action==='herdr'
    ? "test -x \"$HOME/.local/share/dual-next/studio-agent/herdr/herdr-core\" || { echo '{\"supported\":false}'; exit 0; }; "
    : '';
  return {file:'/usr/bin/ssh',args:[...(['herdr','reply','check'].includes(action)?['-F','/dev/null']:[]),'-S',path.join(config,'ssh-'+host+'.ctl'),'-o','BatchMode=yes',
    '-o','ProxyCommand=/usr/bin/false', launch?'-tt':'-T',source.host,
    probe+'exec node "$HOME/.local/share/dual-next/studio-agent/shared/provider-host.cjs"',action,provider,id],
    cwd:os.homedir(),remote:launch&&source.paired?{action,provider,id}:undefined};
}
function validate(provider,id) {
  if(!['claude','agy'].includes(provider)||!/^[\da-f-]{36}$/i.test(id)) fail('无效的会话');
}
async function read(host,action,provider,id) {
  if(action==='detail')validate(provider,id);
  if(host==='mac')return action==='list'?providers.list():providers.detail(provider,id);
  const {file,args}=target(host,action,provider,id);
  try {
    const {stdout}=await promisify(execFile)(file,args,{timeout:8500,maxBuffer:4*1024*1024});
    return JSON.parse(stdout);
  } catch { fail('该工作站的其他 Agent 暂不可用',503); }
}
function inventory(host,force) {
  const old=snapshots.get(host);
  if(old && (!old.expires || (!force && old.expires>Date.now())))return old.promise;
  const cache={};
  cache.promise=read(host,'list').then(rows=>{
    cache.expires=Date.now()+60000;
    // Older remote hosts still include the desktop-only index.
    return host==='mac'?rows:rows.filter(row=>row.source!=='Antigravity');
  },e=>{snapshots.delete(host);throw e});
  snapshots.set(host,cache);
  return cache.promise;
}

// Independent logins belong to the trusted conversation view. The shared
// terminal board and remote inventory must never receive these records.
async function eachLogin(req,read){
  if(!profiles.enabled(req))fail('请在本机工作台查看独立登录的历史。',403);
  const failed=[];
  for(const provider of ['claude','agy','codex']){
    const accounts=launchOptions.accounts[provider];
    const {profiles:logins}=await accounts.list(req,true);
    // The default Codex login already arrives through host discovery.
    for(const login of provider==='codex'?logins:[undefined,...logins]){
      try{await read(provider,login,login&&accounts.historyHome(login.id))}
      catch(e){
        if(!e.status&&!['EACCES','EPERM','ERR_SQLITE_ERROR'].includes(e.code)&&!(e instanceof SyntaxError))throw e;
        failed.push({provider,login,e});
      }
    }
  }
  return failed;
}
// Every login on this Mac, with where it keeps its conversations.
async function historyHomes(req){
  const homes=[process.env.DUAL_HISTORY_HOME||process.env.CODEX_HOME||path.join(os.homedir(),'.codex'),
    process.env.DUAL_STUDIO_CODEX_HOME||path.join(root,'hosts/mac/codex')].map(home=>({provider:'codex',home}));
  await eachLogin(req,(provider,login,home)=>{
    homes.push({provider,home:provider==='agy'?providers.agyFolder(home):home||providers.claude,login:login?.id});
  });
  return homes;
}
async function localInventory(req){
  const rows=[],failed=await eachLogin(req,async(provider,login,home)=>{
    for(const item of await providers.list(provider,home))rows.push({...item,profileId:login?.id,profileName:login?.name});
  });
  const label={claude:'Claude Code',agy:'Antigravity',codex:'Codex'};
  return {rows,errors:failed.map(({provider,login,e})=>label[provider]+' · '+(login?.name||'默认登录')+' '+
    (e.status?e.message:'没读到历史，看看目录权限'))};
}
// A login that cannot be read this time is unknown, not idle.
async function localActivity(req){
  const rows=[],failed=await eachLogin(req,(provider,login,home)=>{
    rows.push(...providers.activity(provider,home).map(row=>({...row,profileId:login?.id})));
  });
  return {rows,unknown:failed.map(({provider,login})=>({provider,profileId:login?.id}))};
}

function syncWriteLock(id,view){
  if(clients.get(id)!==view||!id.startsWith('codex:mac:')||!(view.thread||view.nativeThread))return;
  const state=TerminalHost.writeLock(view.screen);
  if(state!==undefined&&state!==!!view.locked){
    view.locked=state;dialogs.changed(id);
    for(const notify of view.peers)notify({locked:state});
  }
}

// A single PTY per original conversation. Each attachment starts with the
// current xterm screen, not a suffix of a possibly incomplete escape sequence.
const restored=new EventEmitter();
const shells=require('./shells.cjs')({sessions:()=>sessions,screen:screenOf,
  changed:()=>publish({shells:shells.list()})});
// Anything with a screen here, a CLI or a plain shell.
const viewOf=id=>shells.get(id)||clients.get(id);
const sessions=new TerminalHost(root,{
  target,
  reset(id,replay){
    if(shells.has(id))return shells.reset(id,replay);
    const view=clients.get(id);
    if(!view)return;
    const wasDisconnected=view.disconnected;
    view.disconnected=replay===null;
    view.herdr=sessions.get(id)?.pty.herdr;
    if(view.mioPeer&&wasDisconnected!==view.disconnected){
      rounds.reconcile(dialogs.candidates,id);
      dialogs.changed(id);
    }
    if(view.disconnected){
      for(const notify of view.peers)notify({disconnected:true});
      return;
    }
    restored.emit(id);
    view.screen.reset();
    view.screen.write(replay,()=>{
      if(clients.get(id)!==view)return;
      syncWriteLock(id,view);
      const {cols,rows}=view.screen;
      const data=view.snapshot.serialize();
      for(const notify of view.peers)notify({cols,rows,data,reset:true,locked:view.locked,herdr:sessions.get(id)?.pty.herdr});
    });
  },
  hostId:'mac',
  maxSessions:Infinity,
  publish:async event=>{
    if(shells.has(event.terminalId))return shells.publish(event);
    const view=clients.get(event.terminalId);
    if(!view)return;
    // Display only. Core reports never drive delivery, approval, or input.
    if(event.type==='host.terminal.status'){
      view.herdr=event.herdr;
      if(view.herdr?.state==='done')identifyWindow(event.terminalId,view);
      // A viewer on the conversation page needs the badge without attaching
      // to the terminal, changing its dimensions or receiving its output.
      dialogs.display(event.terminalId);
      for(const notify of view.peers)notify({herdr:event.herdr});
      return;
    }
    const closed=event.type==='host.terminal.closed';
    const data=event.data||'';
    if(data){
      view.output=Date.now();
      rounds.activity(event.terminalId);
      view.screen.write(data,()=>syncWriteLock(event.terminalId,view));
    }
    const canReopen=closed&&view.peers.size?rememberWindow(event.terminalId,view):undefined;
    for(const notify of view.peers)notify({data,closed,locked:view.locked,canReopen});
    if(closed) {
      clearTimeout(view.check);
      rounds.closed(event.terminalId);
      view.screen.dispose();
      clients.delete(event.terminalId);
      sessions.forget(event.terminalId);
      restored.emit(event.terminalId);
      dialogs.changed(event.terminalId);
      await dialogs.returnTerminal(view);
      snapshots.clear();
    }
  }
});
// Use the existing paired SSH control socket, never a browser-supplied command.
// Only correlation metadata crosses this channel. The prompt goes to the PTY.
async function remoteReply(host,action,{key,view,provider,cwd,thread,mark,since,signal,onStart}){
  const entry=key&&sessions.saved.get(key),peer=entry?.peer,session=key&&sessions.get(key);
  const pid=peer&&entry.record.pid;
  const current=()=>!key||(clients.get(key)===view&&session&&sessions.get(key)===session&&
    (!peer||peer.host===host&&sessions.saved.get(key)===entry&&sessions.binding(host)===peer.binding));
  let accepted=false,resume;
  for(;;){
    signal.throwIfAborted();
    if(!current())fail('原会话窗口或工作站已变化，已停止转发。',409);
    const previous=session?.pty;
    const payload=Buffer.from(JSON.stringify({cwd,thread,mark,since,peer,pid,resume})).toString('base64url');
    const {file,args}=target(host,action,provider,payload);
    const pending=promisify(execFile)(file,args,{signal,timeout:action==='check'?9000:0,maxBuffer:256*1024,
      env:{PATH:'/usr/bin:/bin'}});
    if(onStart)createInterface({input:pending.child.stderr}).on('line',line=>{
      const m=/^mio-start ([a-f0-9-]{36})(?: (\d+) (\d+))?$/i.exec(line);
      if(!m||accepted||signal.aborted||!current()||thread&&thread!==m[1])return;
      thread=m[1];
      const size=Number(m[2]),ino=Number(m[3]);
      if(Number.isSafeInteger(size)&&Number.isSafeInteger(ino)&&ino>0)resume={size,ino};
      accepted=true;
      onStart(thread);
    });
    let output;
    try{output=await pending}
    catch(e){
      signal.throwIfAborted();
      if(action==='check')fail('工作站未接入终端消息，请先更新工作站组件。');
      if(!peer||e.code!==255||accepted&&!resume||!current())fail('工作站未能确认本轮最终答复，已停止转发。');
      // Wait only for a verified reattach of this PTY. Its unique mark,
      // original start and confirmed thread are reused by the read-only helper.
      if(session.pty===previous||!session.pty.connected)
        await once(restored,key,{signal:AbortSignal.any([signal,AbortSignal.timeout(30*60_000)])});
      continue;
    }
    signal.throwIfAborted();
    const result=JSON.parse(output.stdout);
    if(!current()||thread&&result.thread!==thread)fail('原会话已变化，已停止转发。',409);
    return result;
  }
}
// A fresh terminal's own UUID is never a conversation ID. An explicitly
// resumed history entry, however, carries its original thread in its key.
function terminalThread(id,view){
  return view.nativeThread||view.thread||(!view.fresh?id.split(':')[2]:undefined);
}
function terminalSummary([id,view],local){
  const {previous,fresh,started,cwd,output,source,disconnected,profileId,profileName,
    configId,configName,teamReady,branchOf}=view;
  // Keep profile-scoped IDs out of the default account's session matching.
  const bound=privateWindow(id,view);
  return {id,previous,fresh,started,cwd,output,source,apiRef:local?view.apiRef:undefined,independent:sessions.saved.has(id),
    herdr:sessions.get(id)?.pty.herdr,disconnected:!!disconnected,profileId,profileName,
    configId,configName,teamReady:!!teamReady,thread:bound?undefined:terminalThread(id,view),
    historyThread:local&&bound?historyThread(id,view):undefined,branchOf,native:source==='native'&&!view.apiRef};
}
const streams=new Map();
function publish(payload){
  const event='data: '+JSON.stringify(payload)+'\n\n';
  for(const {res,watch,local} of streams.values()){
    if(!local&&(payload.files||payload.shells||payload.trees||payload.person||payload.dialog||payload.contacts||payload.round&&rounds.isLocalOnly(payload.round)))continue;
    if(!payload.dialog||watch?.has(payload.dialog))res.write(event);
  }
}
const ledger=require('./file-ledger.cjs')({root,
  identity:id=>dialogs.fileIdentity(id),notify:files=>publish({files}),
  seed(){
    dialogs.seedFiles();
    return require('./access.cjs').receivedWorkFiles();
  }
});
const rounds=require('./live-rounds.cjs')({clients:roster,sessions,remote:remoteReply,ledger,
  createPeers:(...args)=>dialogs.createPeers(...args),
  publishRound:round=>publish({round})});
function nativeOwner(provider,thread,profileId){
  for(const [id,v] of clients){
    if(!id.startsWith(provider+':mac:')||(profileId||'')!==(v.profileId||''))continue;
    if((terminalThread(id,v)||v.reopenThread)===thread)return id;
  }
}
const dialogs=require('./conversations.cjs')({root,options:launchOptions,clients,managed,prior:roster.prior,rounds,publish,ledger,nativeOwner,shells:shells.list,
  codexCommand:apiRef=>workspaceOnly?workspaceCommand():gatewayCommand({id:'',apiRef})});
// Attach the same live programs before recovering group permissions.
let initialized;
function ready(){
  return initialized??=sessions.restore(registerPty,async meta=>{if(!shells.owns(meta.id))await dialogs.returnTerminal(meta)}).then(()=>{
    rounds.restore(dialogs.candidates,{completedTurn:dialogs.completedTurn,rejectedTurn:require('./access.cjs').rejectedTurn});
  }).catch(e=>{
    initialized=null;
    console.error('Mio: could not restore terminal connections:',e.message);
    fail('无法接回原终端。请检查本机 Herdr Core，未重新执行命令。',503);
  });
}
// addon-serialize 0.13 retains the underline but drops OSC 8 destinations.
// Decorate only its temporary cells; the real screen, wrap calculation and
// cursor positions remain xterm's. NUL cannot occur in a displayed glyph.
class LinkedSnapshot extends SerializeAddon{
  // The addon serializes the mouse tracking protocol but drops its wire
  // format. A reattached full-screen Codex needs both to read wheel events.
  _serializeModes(terminal){
    const encoding=terminal._core.coreMouseService.activeEncoding;
    return super._serializeModes(terminal)+(encoding==='SGR'?'\x1b[?1006h':encoding==='SGR_PIXELS'?'\x1b[?1016h':'');
  }
  _serializeBufferByRange(terminal,buffer,...args){
    const view=Object.create(buffer);
    view.getNullCell=()=>{
      const cell=buffer.getNullCell(),chars=cell.getChars.bind(cell);
      cell.getChars=()=>{
        const text=chars(),id=text&&cell.hasExtendedAttrs()&&cell.extended.urlId;
        return id?'\0'+id+'\0'+text+'\0/'+id+'\0':text;
      };
      return cell;
    };
    // Join adjacent cells of the same link before expanding its URI. A
    // wide glyph occupies two columns but contributes just one string.
    const data=super._serializeBufferByRange(terminal,view,...args);
    return data.replace(/\0\/(\d+)\0\0\1\0/g,'').replace(/\0(\/?)(\d+)\0/g,(_,end,id)=>{
      const uri=terminal._core._oscLinkService.getLinkData(Number(id))?.uri;
      if(!uri||/[\x00-\x1f\x7f-\x9f]/.test(uri))return '';
      return end?'\x1b]8;;\x1b\\':'\x1b]8;id=mio'+id+';'+uri+'\x1b\\';
    });
  }
}
function screenOf(cols,rows){
  const screen=new Terminal({cols,rows,allowProposedApi:true});
  const snapshot=new LinkedSnapshot();
  screen.loadAddon(snapshot);
  return {screen,snapshot};
}
function registerPty(info,replay){
  if(shells.owns(info.id))return shells.add(info,replay);
  const {id,window,cols,rows,...meta}=info;
  const {screen,snapshot}=screenOf(cols,rows);
  const view={id,...meta,screen,snapshot,herdr:sessions.get(id)?.pty.herdr,peers:new Set(),proof:teamLaunch.proof(root,window)};
  const entry=sessions.saved.get(id);
  if(entry?.peer){
    const {peer,record}=entry;
    view.mioPeer={...peer,address:record.address,created:record.created_ms};
    // A restored placeholder reserves its old seat but grants no access.
    // Only a verified Herdr attach can make the underlying PTY live.
    view.isLive=()=>!view.disconnected&&sessions.saved.get(id)===entry&&sessions.get(id)?.pty.connected&&
      sessions.binding(peer.host)===peer.binding&&fs.existsSync(path.join(root,'agents',peer.host+'.token'))&&
      teamLaunch.proof(root,window)===view.proof;
  }
  let knownThread=view.nativeThread;
  view.checkpoint=()=>{
    if(view.mioInstance)sessions.checkpoint(id,view);
    if(knownThread!==view.nativeThread&&clients.get(id)===view){
      knownThread=view.nativeThread;
      dialogs.changed(id);
    }
  };
  if(!meta.fresh&&id.startsWith('agy:mac:'))view.completedAgy={thread:id.split(':')[2],revision:undefined};
  clients.set(id,view);
  if(replay)identifyWindow(id,view);
  if(replay)screen.write(replay,()=>syncWriteLock(id,view));
  dialogs.changed(id);
}
const openingThreads=new Map();
async function openPty(data,spec,fresh,request) {
  const [provider,host,id]=data.id.split(':');
  if(managed.has(data.id))fail('请先关闭原对话的写入连接。',409);
  if(host==='mac'&&!fresh&&[...managed.values()].some(v=>v.current&&v.thread===id))
    fail('原对话正在回复中。',409);
  const window=host+':'+randomUUID();
  // An explicit reopen carries a view hint only. Never reuse the old PTY
  // identifier, input queue or team membership after a server restart.
  const previous=typeof data.previous==='string'&&data.previous.startsWith(provider+':'+host+':')&&
    !clients.has(data.previous)?key(data.previous):undefined;
  if(fresh&&data.configId)launchOptions.settings(request,provider,spec,data.configId);
  const env=host==='mac'?{...(spec.env||process.env),MIO_TEAM_WINDOW:window}:process.env;
  if(host==='mac'&&provider==='agy'&&!spec.configId&&!managed.get(spec.origin)?.dialog?.createdBy)
    env.MIO_TEAM_CREATE='1';
  const pos=spec.file==='/usr/bin/env'?2:0;
  const args=host==='mac'?[...spec.args.slice(0,pos),...teamLaunch.prepare(provider,spec.args.slice(pos),window)]:[...spec.args,window];
  const meta={id:data.id,window,previous,origin:spec.origin,returnLog:spec.returnLog,title:spec.title,
    fresh,started:Date.now(),cwd:spec.project??spec.cwd,source:data.source,apiRef:spec.apiRef,thread:data.thread,branchOf:data.branchOf,
    profileId:spec.profileId,codexHome:spec.codexHome,profileHome:spec.profileHome,profileName:spec.profileName,
    configId:spec.configId,configName:spec.configName};
  const threadKey=[provider,host,spec.profileId,!!data.branchOf,data.branchOf||data.thread||id].join(':');
  if(openingThreads.has(threadKey))fail('原终端正在打开，请稍候。',409);
  openingThreads.set(threadKey,meta);
  try{
    const created=await sessions.open(meta,{file:spec.file,args,env,cwd:spec.cwd,remote:spec.remote,cols:data.cols,rows:data.rows});
    registerPty({...meta,...created});
  }finally{openingThreads.delete(threadKey)}
  return {id:data.id};
}
const sources=()=>workspaceOnly?[{id:'mac',name:'本机'}]:JSON.parse(fs.readFileSync(path.join(config,'sources.json'),'utf8')).sources;
function terminalSource(req,host,provider,source=''){
  if(source==='')return {id:''};
  if(workspaceOnly)fail('本机工作台未启用模型网关。');
  const local=host==='mac'&&provider==='codex'&&profiles.enabled(req);
  const entry=typeof source==='string'&&sources().find(s=>s.id===source||local&&s.apiRef===source);
  if(!entry)fail('该模型来源已不可用，请重新选择。');
  return {id:entry.id,apiRef:local?entry.apiRef:undefined};
}
const {workspaceCommand}=require('./models.cjs');
function gatewayCommand({id,apiRef},args=[]){
  const cli=path.resolve(__dirname,'../../../../bin/dual-codex');
  if(!fs.existsSync(cli))fail('请先安装 Mio CLI。');
  return {file:'/usr/bin/env',args:['DUAL_SOURCE='+(apiRef||id),cli,...args],apiRef};
}
// Codex owns this database and may change it. The other terminals still show.
let codexUnread='';
function codexNow(){
  try{const rows=providers.codexActivity();codexUnread='';return rows}
  catch(e){
    const why=e.code||e.name;
    if(why!==codexUnread)console.error('codex activity unreadable',why);
    codexUnread=why;return [];
  }
}
async function launch(data,req) {
  if(!['codex','claude','agy'].includes(data.provider))fail('请选择助手');
  if(workspaceOnly&&data.host&&data.host!=='mac')fail('本机工作台不提供远程终端。');
  const {provider,host='mac',thread='',profileId=''}=data;
  const branch=data.branch===true;
  const native=data.native===true;
  if(profileId!==''&&(host!=='mac'||typeof profileId!=='string'||(provider==='codex'&&!native)))
    fail('独立登录仅适用于本机新开的原生终端。');
  if(data.configId&&(host!=='mac'||thread))fail('启动文件仅用于本机的新终端。');
  const configId=data.configId;
  if(native&&(provider!=='codex'||thread&&(!profileId||branch)||data.source))fail('请使用原登录继续 Codex 会话。');
  const route=terminalSource(req,host,provider,data.source);
  const {id:source,apiRef}=route;
  if(typeof thread!=='string'||(thread&&(provider!=='codex'||host!=='mac'||!/^[a-f0-9-]{36}$/.test(thread))))fail('无法在该主机恢复此对话');
  if(branch&&!thread)fail('请先选择要接续的原会话。');
  // A profile rollout can have the same UUID as a default or managed
  // thread. Resolve it exclusively in the selected private CODEX_HOME.
  const personal=provider==='codex'&&profileId&&profiles.command(req,profileId);
  const origin=thread&&!profileId&&providers.original(thread);
  if(thread&&personal){
    const {item}=providers.lookup(provider,thread,personal.codexHome);
    if(item.cwd!==data.cwd)fail('原项目目录已变化，请重新打开。',409);
    const existing=nativeOwner(provider,thread,profileId);
    if(existing){
      if(clients.get(existing).cwd!==item.cwd)fail('这段对话已在另一个目录打开',409);
      return {id:existing,native:true,profileId};
    }
    if(!item.canResume)fail(item.resumeReason,409);
  }else if(thread){
    if(!origin)fail('本机没有该原始会话');
    if(!branch){
      const active=[...managed.values()].find(v=>v.managedIdentity&&v.thread===thread&&v.isLive());
      if(active)fail('这段对话已在 Mio 打开。请回到原对话继续，或新建分支。',409);
    }
    const existing=[...clients].find(([key,v])=>!v.profileId&&key.startsWith(provider+':'+host+':')&&
      (branch?v.branchOf===thread:(terminalThread(key,v)||v.reopenThread)===thread));
    if(existing){
      if(existing[1].source==='native'&&!existing[1].apiRef)return {id:existing[0],native:true};
      if(existing[1].source!==source||existing[1].apiRef&&existing[1].apiRef!==apiRef)
        fail('请在原终端 /exit 后切换模型来源，避免重复写入。',409);
      return {id:existing[0]};
    }
    let running;
    try{running=providers.codexActivity()}catch{fail('读不了 Codex 的会话记录，没法确认原对话是否空闲',409)}
    if(running.some(r=>r.id===thread))fail('原对话仍在运行，请先等待此轮完成。',409);
  }
  const id=provider+':'+host+':'+randomUUID();
  if(host!=='mac'){
    if(native){
      const payload=Buffer.from(JSON.stringify({cwd:text(data.cwd||'',2048)})).toString('base64url');
      const spec=target(host,'launch-native',provider,payload);
      return {...await openPty({...data,id,source:'native'},{...spec,project:data.cwd},true),native:true};
    }
    const ready=await fetch('http://127.0.0.1:'+(process.env.DUAL_GATEWAY_PORT||19420)+'/control/ready',{headers:{'X-Dual':'1'},redirect:'error',signal:AbortSignal.timeout(4000)});
    const port=(await ready.json()).agentPorts?.[host];
    if(!port)fail('执行设备未在线');
    const cwd=text(data.cwd||'',2048);
    const payload=Buffer.from(JSON.stringify({cwd,host,port,source})).toString('base64url');
    const spec=target(host,'launch',provider,payload);
    return openPty({...data,id},{...spec,project:cwd},true);
  }
  const cwd=origin?.cwd||data.cwd||os.homedir();
  if(typeof cwd!=='string'||!path.isAbsolute(cwd)||!fs.statSync(cwd,{throwIfNoEntry:false})?.isDirectory())fail('本机找不到这个项目目录');
  if(provider==='codex'){
    const continuation=thread?[branch?'fork':'resume','--all',thread]:[];
    const launch={id,configId,previous:data.previous,source,cols:data.cols,rows:data.rows,thread:branch?'':thread,branchOf:branch?thread:''};
    if(personal){
      personal.args.push(...continuation);
      return {...await openPty({...launch,source:'native'},{...personal,cwd},true,req),native:true,profileId};
    }
    if(workspaceOnly&&!native&&!thread)return openPty(launch,{...workspaceCommand(),cwd},true,req);
    if(native||workspaceOnly||(origin&&origin.model_provider!=='dual')){
      const spec={file:providers.executable('codex')||(workspaceOnly?workspaceCommand().file:undefined),args:continuation,cwd};
      if(!spec.file)fail('当前设备未安装 Codex CLI。');
      return {...await openPty({...launch,source:'native'},spec,true,req),native:true};
    }
    return openPty(launch,{...gatewayCommand(route,continuation),cwd},true,req);
  }
  if(profileId){
    const spec=launchOptions.accounts[provider].command(req,profileId);
    return openPty({...data,id},{...spec,cwd},true,req);
  }
  const file=providers.executable(data.provider);
  if(!file)fail('本机没有安装对应 CLI。');
  return openPty({...data,id},{file,args:[],cwd},true,req);
}
// A fresh window id isn't a CLI session id. Capture the actual writer on
// submission or completion, while its PID still belongs to this PTY.
function privateWindow(id,v){
  return !v.origin&&(v.profileId||v.configId)&&/^(codex|claude|agy):mac:/.test(id);
}
function identifyWindow(id,v){
  if(v.historyLog)v.historyLog.verified=false;
  if(!privateWindow(id,v)||id.startsWith('agy:')||v.thread||v.nativeThread||v.reopenThread||v.identifying)return;
  const [provider]=id.split(':');
  v.identifying=runningThread(provider,v).then(thread=>{v.reopenThread=thread})
    .catch(()=>{v.reopenThread=undefined}).finally(()=>{delete v.identifying});
}
function windowLog({provider,thread,cwd},spec){
  const home=provider==='codex'?spec.codexHome:spec.profileHome;
  if(spec.profileId&&home!==path.join(root,provider+'-profiles',spec.profileId))return;
  const log=provider==='codex'?codexRollout(thread,spec.codexHome):providers.lookup(provider,thread,spec.profileHome);
  if(!log||fs.realpathSync(log.item?.cwd||log.cwd)!==cwd)return;
  const file=provider==='agy'?path.join(path.dirname(log.file),'conversations',thread+'.db'):log.file;
  const info=fs.lstatSync(file);
  if(info.isFile()&&info.size)return {file,stamp:info.dev+':'+info.ino,mtime:info.mtimeMs,size:info.size};
}
// A writer can exist before the first user message. Only check a pending
// log again after new PTY output, never search for a recent thread by cwd.
function historyThread(id,v){
  const thread=terminalThread(id,v)||v.reopenThread;
  if(!thread||v.locked||v.disconnected||!Number.isFinite(v.started)||v.reopenThread&&v.reopenThread!==thread)return;
  if(v.historyLog?.thread===thread)return thread;
  if(v.logCheck?.thread===thread&&v.logCheck.output===v.output)return;
  v.logCheck={thread,output:v.output};
  const [provider]=id.split(':');
  try{
    const log=windowLog({provider,thread,cwd:fs.realpathSync(v.cwd)},v);
    if(!log||!v.thread&&log.mtime<v.started)return;
    v.historyLog={thread,stamp:log.stamp};
    return thread;
  }catch{
    // The CLI may still be creating the log. The PTY remains usable.
    return;
  }
}
async function profileHistory(id,v,thread,writing){
  const [provider]=id.split(':'),binding=v.historyLog;
  const current=()=>clients.get(id)===v&&v.historyLog===binding&&historyThread(id,v)===thread;
  // Recheck the actual writer on opening and on every submission. Output
  // bursts need only refresh the same file, not enumerate processes.
  if(writing||!binding.verified){
    // AGY has no PID lookup. Only an explicit resume or a matching native
    // delivery receipt can establish the thread of this exact PTY.
    const writer=provider==='agy'?v.nativeThread||v.thread:await runningThread(provider,v);
    if(writer!==thread||!current())return;
    binding.verified=true;
  }
  const cwd=fs.realpathSync(v.cwd);
  const log=windowLog({provider,thread,cwd},v);
  if(log?.stamp!==binding.stamp)return;
  if(writing)return true;
  if(binding.mtime===log.mtime&&binding.size===log.size)return binding.page;
  const detail=provider==='codex'?await codexHistory(log,thread):await providers.detail(provider,thread,v.profileHome,40);
  if(!current()||provider!=='codex'&&(detail.id!==thread||fs.realpathSync(detail.cwd)!==cwd))return;
  const {messages,notice,more,context,metrics}=detail;
  binding.mtime=log.mtime;binding.size=log.size;
  return binding.page={messages,notice,more,context:context&&{used:context.used,window:context.window},metrics};
}
function rememberWindow(id,v){
  const [provider,host]=id.split(':');
  const {profileId,configId,source,apiRef}=v;
  const thread=v.nativeThread||v.thread||v.reopenThread;
  if(host!=='mac'||v.origin||v.locked||!(profileId||configId)||!thread)return;
  if(v.reopenThread&&v.reopenThread!==thread)return;
  try{
    const row={provider,profileId,configId,source,apiRef,thread,cwd:fs.realpathSync(v.cwd)};
    row.log=windowLog(row,v)?.stamp;
    if(!row.log||v.historyLog&&row.log!==v.historyLog.stamp)return;
    reopenable.set(id,row);
    if(reopenable.size>64)reopenable.delete(reopenable.keys().next().value);
    return true;
  }catch{
    // A deleted or incomplete log must not interrupt terminal teardown.
    return false;
  }
}
// Only a live terminal or its server-side reopen record can use hidden IDs.
function boundTerminal(req,provider,{profileId,configId,source,apiRef}){
  if((profileId||configId)&&!profiles.enabled(req))fail('请在本机工作台继续原会话。',403);
  let spec;
  if(profileId)spec=launchOptions.accounts[provider].savedCommand(profileId,true);
  else if(workspaceOnly&&provider==='codex'&&!source&&!apiRef)spec=workspaceCommand();
  else if(provider==='codex'&&(apiRef||source!=='native')){
    const route=terminalSource(req,'mac',provider,apiRef||source);
    source=route.id;
    spec=gatewayCommand(route);
  }else spec={file:providers.executable(provider),args:[]};
  if(!spec.file)fail('本机没有安装对应的 CLI。',409);
  if(configId)launchOptions.savedSettings(provider,spec,configId,true);
  return {source,spec};
}
async function reopen({id,cols,rows},req){
  if(!profiles.enabled(req))fail('请在本机工作台继续原会话。',403);
  const row=reopenable.get(id);
  if(!row)fail('原终端的登录和会话绑定已失效。',409);
  const {provider,profileId,thread,cwd}=row;
  const {source,spec}=boundTerminal(req,provider,row);
  let log;
  try{
    if(provider==='codex')spec.args.push('resume','--all',thread);
    else spec.args.push(...(await providers.command(provider,thread,spec.env,spec.profileHome)).args);
    log=windowLog(row,spec)?.stamp;
  }catch{fail('原会话正在使用或记录已不可用。请检查原登录和项目。',409)}
  if(reopenable.get(id)!==row||log!==row.log)fail('原登录、会话或项目已变化。',409);
  for(const [key,v] of [...clients,...managed]){
    if(!key.startsWith(provider+':mac:')||(v.profileId||'')!==(profileId||''))continue;
    if((terminalThread(key,v)||v.reopenThread)===thread&&
        (!v.conversation||v.current||v.returning||v.managedIdentity&&v.isLive()))
      fail('原会话已在使用中，请回到原窗口。',409);
  }
  const next=await openPty({id:provider+':mac:'+randomUUID(),previous:id,thread,source,cols,rows},{...spec,cwd},true);
  reopenable.delete(id);
  return next;
}
async function start(data) {
  const [provider,host,id,...rest]=key(data.id).split(':');
  if (rest.length)fail('会话标识不正确');
  if(viewOf(data.id)){await sessions.check(data.id);return {attached:true}}
  if(data.attachOnly)fail('该终端已结束。');
  validate(provider,id);
  if(managed.has(data.id))fail('请先关闭原对话的写入连接。',409);
  for(const v of managed.values()){
    if(v.current&&v.thread===id)fail('原对话正在回复中。',409);
  }
  if(starts.has(data.id))return starts.get(data.id);
  const opening=(async()=>{
    const spec=host==='mac'?await providers.command(provider,id):target(host,'resume',provider,id);
    await openPty(data,spec,false);
    return {attached:false};
  })();
  starts.set(data.id,opening);
  try {return await opening} finally {starts.delete(data.id)}
}
// Writing out one screen takes about 30 ms. Opening a wall of them must not
// add that up into one pause for whoever is typing.
let replays=Promise.resolve();
const replay=work=>replays=replays.then(()=>new Promise(done=>{
  // A terminal closed at this very moment never reports back.
  const late=setTimeout(done,1000);
  setImmediate(work,()=>{clearTimeout(late);done()});
}));
// A subscription belongs to one EventSource, including when several tabs
// watch the same PTY. Only a newly attached pane gets a replay.
function subscribe(res,ids,local=false) {
  const stream=randomUUID(), attached=new Map(), previews=new Map();
  function watchCodex(ids){
    if(!Array.isArray(ids)||ids.some(id=>typeof id!=='string'||!/^[\w-]{1,63}::[^\x00-\x1f]{1,540}$/.test(id)))
      fail('无效的会话订阅。');
    const wanted=new Set(ids);
    for(const [id,release] of previews)if(!wanted.has(id)){release();previews.delete(id)}
    for(const id of wanted){
      if(previews.has(id))continue;
      const split=id.indexOf('::');
      const release=require('./access.cjs').subscribeCodexPreview(id.slice(0,split),id.slice(split+2),res);
      if(release)previews.set(id,release);
    }
  }
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store','X-Accel-Buffering':'no'});
  const heartbeat=setInterval(()=>res.write(': keepalive\n\n'),20000);
  function detach(id){
    const peer=attached.get(id);
    if(!peer)return;
    peer.channel.peers.delete(peer.notify);
    attached.delete(id);
  }
  function attach(id){
    if(attached.has(id))return;
    const channel=viewOf(id);
    let pending=[];
    const notify=chunk=>{
      if(pending&&!chunk.closed){pending.push(chunk);return}
      res.write('data: '+JSON.stringify({...chunk,id})+'\n\n');
      if(chunk.closed)detach(id);
    };
    if(!channel)return notify({closed:true});
    const herdr=sessions.get(id)?.pty.herdr;
    attached.set(id,{channel,notify});
    replay(done=>{
      if(attached.get(id)?.notify!==notify)return done();
      if(viewOf(id)!==channel){notify({closed:true});return done()}
      channel.peers.add(notify);
      // Flush earlier writes before serializing. Later PTY bytes are already
      // live on the wire, so hold them only until this peer has its snapshot.
      channel.screen.write('',()=>{
        done();
        if(attached.get(id)?.notify!==notify)return;
        const queued=pending;
        pending=null;
        const {cols,rows}=channel.screen;
        notify({data:channel.snapshot.serialize(),cols,rows,reset:true,locked:channel.locked,herdr});
        if(channel.disconnected)notify({disconnected:true});
        queued.forEach(notify);
      });
    });
  }
  res.once('close',()=>{
    clearInterval(heartbeat);
    streams.delete(stream);
    for(const release of previews.values())release();
    for(const id of attached.keys())detach(id);
  });
  if(ids)return ids.forEach(attach);
  streams.set(stream,{attach,detach,res,local,watchCodex});
  res.write('event: ready\ndata: '+stream+'\n\n');
  if(local)res.write('data: '+JSON.stringify({shells:shells.list()})+'\n\n');
}
function type(id,input){
  const view=viewOf(id);
  if(!view)fail('终端已退出',404);
  if(typeof input!=='string'||!input)fail('无效的输入');
  if(shells.has(id))return sessions.write({terminalId:id,data:input});
  if(/[\r\n]/.test(input))identifyWindow(id,view);
  rounds.input(id,input);
  sessions.write({terminalId:id,data:input});
}
module.exports = async (req,res,url)=>{
  const action=url.pathname.slice('/api/mio-board/'.length);
  const get=k=>url.searchParams.get(k);
  const send=(value,status=200)=>{
    res.writeHead(status,{'Content-Type':'application/json;charset=utf-8','Cache-Control':'no-store'});
    res.end(JSON.stringify(value));
  };
  try {
    await ready();
    if(req.method==='GET'){
      if(action==='portrait'){
        if(!profiles.enabled(req))fail('请在本机打开。',403);
        const picture=dialogs.portrait(get('id'));
        res.writeHead(200,{'Content-Type':'image/png','X-Content-Type-Options':'nosniff',
          'Cross-Origin-Resource-Policy':'same-origin','Cache-Control':'private,max-age=3600'});
        return res.end(picture);
      }
      if(action==='dialogs'&&!profiles.enabled(req))fail('请在本机工作台打开对话。',403);
      if(action==='dialogs')return send({items:dialogs.list(),trees:dialogs.trees(),inactive:dialogs.inactive(),groups:rounds.list(),fullAccess:teamLaunch.fullAccess()});
      if(action==='records'){
        if(!profiles.enabled(req))fail('请在本机工作台打开记录。',403);
        const read=file=>fs.promises.readFile(file,'utf8').then(JSON.parse);
        const {cards={},routes=[]}=fs.existsSync(priorBoard)?await read(priorBoard):{};
        const jobs=fs.existsSync(priorJobs)?await read(priorJobs):[];
        return send({cards,routes,jobs});
      }
      if(action==='codex-profiles')return send(await profiles.list(req,get('brief')==='1'));
      if(action==='quotas'){
        if(!profiles.enabled(req))fail('请在本机工作台查看订阅额度。',403);
        return send(await require('./quotas.cjs').collect({force:get('force')==='1'}));
      }
      if(action==='board'){
        const local=profiles.enabled(req);
        return send({
          capabilities:{archive:local&&hasRecords,broadcast:true,connectBroadcast:true,nativeLaunch:true,teamPreferences:true,
            deliveryTimes:true,codexProfiles:local,cliOptions:local,fullAccess:teamLaunch.fullAccess()},
          sources:sources().map(({id,name,agent,apiRef})=>({id,name,agent:!!agent,apiRef:local?apiRef:undefined})),
          rounds:rounds.list(local),
          shells:local?shells.list():[],
          terminals:Array.from(clients,entry=>terminalSummary(entry,local)),live:[...clients.keys()],native:codexNow()
        });
      }
      if(action==='inventory'&&get('host')==='mac'&&get('profiles')==='1')return send(await localInventory(req));
      if(action==='activity')return send(await localActivity(req));
      if(action==='inventory')return send(await inventory(get('host'),get('refresh')==='1'));
      if(action==='detail'&&get('host')==='mac'&&profiles.enabled(req)){
        const provider=get('provider'),id=get('id'),profileId=get('profileId')||undefined;
        if(provider!=='codex'||!profileId)validate(provider,id);
        const home=profileId&&launchOptions.accounts[provider].historyHome(profileId);
        const item=await providers.detail(provider,id,home);
        const native=nativeOwner(provider,id,profileId);
        if(native&&clients.get(native).cwd===item.cwd)Object.assign(item,{native,canResume:false});
        return send({...item,profileId});
      }
      if(action==='detail'&&get('profileId'))fail('请在本机工作台查看独立登录的历史。',403);
      if(action==='detail')return send(await read(get('host'),'detail',get('provider'),get('id')));
      if(action==='output')return subscribe(res,[key(get('id'))]);
      if(action==='outputs')return subscribe(res,get('ids')?.split(',').map(key),profiles.enabled(req));
    }
    if(req.method==='POST'){
      if(action==='files'){
        if(!profiles.enabled(req))fail('请在本机工作台打开文件。',403);
        // The 512 KiB text editor can send escaped JSON, unlike a chat action.
        return send(ledger.request(await body(req,3*1024*1024+2048)));
      }
      // A search names every conversation it may look in.
      const data=await body(req,action==='search'?1<<20:undefined);
      if(action==='outputs'){
        const stream=streams.get(data.stream);
        if(!stream)fail('输出连接已断开',409);
        if(!Array.isArray(data.add)||!Array.isArray(data.remove))fail('无效的窗口列表');
        if(data.codex!==undefined){
          if(!stream.local||!profiles.enabled(req))fail('请在本机工作台订阅对话。',403);
          stream.watchCodex(data.codex);
        }
        if(data.watch!==undefined){
          if(!stream.local||!Array.isArray(data.watch))fail('无效的对话订阅。');
          stream.watch=new Set(data.watch.map(key));
        }
        const add=data.add.map(key),remove=data.remove.map(key);
        remove.forEach(stream.detach);
        add.forEach(stream.attach);
        return send({ok:true});
      }
      if(action==='chat'){
        if(!profiles.enabled(req))fail('请在本机工作台打开对话。',403);
        try{
          if(data.op==='sources')return send({sources:sources().filter(x=>x.apiRef).map(({name,apiRef,id})=>({name,id:apiRef,terminalId:id}))});
          if(data.op==='terminal')return send(await dialogs.terminal(data.id,spec=>{
            const {id:thread,provider}=spec.returnLog.record;
            const id=provider+':mac:'+randomUUID();
            return openPty({id,thread,cols:100,rows:28},spec,true);
          }));
          return send(await dialogs.action(data));
        }
        catch(e){
          if(e.status)throw e;
          if(!e.code&&!isBug(e))return send({error:e.message},409);
          throw e;
        }
      }
      if(action==='search'){
        if(!profiles.enabled(req))fail('请在本机工作台搜索对话。',403);
        const words=text(data.text,120).split(/\s+/).filter(Boolean);
        if(!words.length)fail('写点要找的内容');
        if(!Array.isArray(data.among)||data.among.some(owner=>typeof owner!=='string'))fail('无效的对话列表');
        return send(await searchHistory(root,words,await historyHomes(req),data.among));
      }
      if(action==='rounds')return send(rounds.change(data,profiles.enabled(req)));
      if(action==='cli-options')return send(await launchOptions.options(req,data));
      if(action==='codex-profiles')return send(await profiles.change(req,data));
      if(action==='launch')return send(await launch(data,req));
      if(action==='reopen')return send(await reopen(data,req));
      if(action==='shell'){
        if(!profiles.enabled(req))fail('请在本机工作台打开终端。',403);
        return send(await shells.create(data));
      }
      if(action==='start')return send(await start(data));
      const terminalId=key(data.id);
      if(shells.owns(terminalId)&&!['type','resize','stop'].includes(action))fail('未知操作',404);
      if(!viewOf(terminalId))fail('终端已退出',404);
      if(action==='terminal-history'||action==='terminal-prompt'){
        if(!profiles.enabled(req))fail('请在本机工作台打开终端对话。',403);
        const v=clients.get(terminalId),[provider,host]=terminalId.split(':');
        const bound=privateWindow(terminalId,v);
        const thread=bound?historyThread(terminalId,v):terminalThread(terminalId,v);
        if(!thread||thread!==data.thread||v.started!==data.started||v.disconnected)
          fail('终端或对话已更换，请重新打开。',409);
        if(bound){
          const page=await profileHistory(terminalId,v,thread,action==='terminal-prompt').catch(()=>null);
          if(!page)fail('对不上原来的登录，回到终端继续',409);
          if(action==='terminal-history')return send(page);
        }
        if(action==='terminal-prompt'){
          await rounds.prompt(terminalId,text(data.input,8000));
          return send({ok:true});
        }
        validate(provider,thread);
        const detail=host==='mac'?await providers.detail(provider,thread,v.profileHome,40):await read(host,'detail',provider,thread);
        if(detail.id!==thread||detail.cwd!==v.cwd)fail('原对话的项目已变化，请回到终端。',409);
        return send({messages:detail.messages,notice:detail.notice,more:detail.more,context:detail.context,metrics:detail.metrics});
      }
      if(action==='retry-lock'){
        const view=clients.get(terminalId);
        if(!view.locked)fail('此对话已解除占用。',409);
        sessions.write({terminalId,data:'r'});
        return send({ok:true});
      }
      if(action==='queue'){
        const view=clients.get(terminalId);
        const message=text(data.input,8000);
        if(!(view.thread||view.nativeThread)||!view.locked||!message)fail('此窗口没有可投递的原对话');
        const {spec:cli}=boundTerminal(req,'codex',view);
        try{
          await promisify(execFile)(cli.file,[...cli.args,'queue','--thread',view.thread||view.nativeThread,'--message',message,'--resume'],{cwd:view.cwd,env:cli.env,timeout:15000});
        }catch{throw Object.assign(Error('不确定排上队没有，先看看原对话'),{status:409,unsure:true})}
        return send({ok:true});
      }
      if(action==='type'){
        if(data.after!==undefined)require('./typing.cjs').confirm(terminalId,data.after);
        type(terminalId,data.input);
      }else if(action==='resize'){
        (shells.has(terminalId)?shells:rounds).resize(terminalId,data.cols,data.rows);
      }
      else if(action==='stop')await sessions.stop(terminalId);
      else fail('未知操作',404);
      return send({ok:true});
    }
    fail('未知入口',404);
  }catch(e){
    if(e.code==='HERDR_DISCONNECTED')send({error:'终端连接已断开，本次输入未发送。'},409);
    else if(e.status)send({error:e.message,...e.unsure&&{unsure:true}},e.status);
    else if(!isBug(e)&&(action==='start'||action==='detail'||action==='terminal-history'))send({error:e.message},409);
    else{
      // Where it broke, never the message: a failed command quotes its prompt.
      console.error('mio-board/'+action,e.code||e.name,String(e.stack).split('\n').filter(l=>/^\s+at /.test(l)).slice(0,4).join('\n'));
      send({error:action==='launch'||action==='shell'?'终端没能打开，再试一次':'任务没能读取或保存'},500);
    }
  }
};

// This route is served only by the existing loopback/SSH agent listener.
module.exports.type=type;
module.exports.ledger=ledger;
module.exports.registerManaged=dialogs.registerManaged;
module.exports.hasNativeCodexWriter=thread=>{
  for(const [id,v] of clients){
    if(id.startsWith('codex:mac:')&&!v.profileId&&!v.locked&&(terminalThread(id,v)||v.reopenThread)===thread)return true;
  }
  return false;
};
module.exports.teamTool=async(req,res)=>{
  const supplied=Buffer.from(req.headers.authorization.slice(4));
  res.setHeader('Content-Type','application/json');
  res.setHeader('Cache-Control','no-store');
  try{
    await ready();
    const entry=[...clients,...managed].find(([,v])=>v.proof&&require('node:crypto').timingSafeEqual(Buffer.from(v.proof),supplied));
    if(!entry)fail('此终端已结束。',403);
    const {name,args}=await body(req);
    const [id,view]=entry;
    if(roster.get(id)!==view||view.isLive&&!view.isLive()||view.proof!==supplied.toString())fail('这段对话已经结束。',403);
    if(!view.teamReady){view.teamReady=true;view.checkpoint?.()}
    const actor=dialogs.address(id);
    if(view.origin&&actor!==view.origin)fail('原对话或登录已变化，未连接原协作组。',409);
    const discovery=name==='mio_peers'||name==='mio_state'?{}:undefined;
    const receipt={taken:[]};
    const result=name==='hello'?{ok:true}
      :['mio_files','mio_file_label'].includes(name)?ledger.tool(actor,name,args||{})
      :await replyReceipt.run(receipt,()=>rounds.tool(actor,name,args,dialogs.candidates(actor,discovery),discovery));
    // The caller can give up on a long wait. Count its answers as returned
    // only when the response was written to a connection that is still open.
    const settle=ok=>{for(const t of receipt.taken.splice(0))ok?t.ack():t.lost()};
    if(req.socket.destroyed||res.destroyed){settle(false);return}
    res.once('close',()=>settle(false));
    res.end(JSON.stringify(result),()=>settle(true));
  }catch(e){
    res.statusCode=e.status||500;
    res.end(JSON.stringify({error:e.status?e.message:'Mio 未能处理这次请求，请查看原对话。'}));
  }
};
