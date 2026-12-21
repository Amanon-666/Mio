'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const teamLaunch=require('../../shared/team-launch.cjs');
const providers = require('../../shared/providers.cjs');
const {Terminal}=require('@xterm/headless');
const {SerializeAddon}=require('@xterm/addon-serialize');
const {TerminalSessionService} = require('../host-agent/terminal-session-service.js');
const root = process.env.RELAY_STATE_ROOT;
const storage = path.join(root, 'mio-board.json');
const config = path.dirname(root);
const work = require('./collab.cjs');
const stages = ['inbox','doing','review','done'];
const clients = new Map(), starts = new Map(), snapshots = new Map();
const profiles=require('./codex-profiles.cjs')(root,clients,()=>{
  const bundled='/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
  return fs.existsSync(bundled)?bundled:providers.executable('codex');
});
const launchOptions=require('./cli-options.cjs')(root,clients,profiles,providers);
let board = fs.existsSync(storage) ? JSON.parse(fs.readFileSync(storage,'utf8')) : {rev:0,cards:{}};
const fail = (message,status=400) => {throw Object.assign(Error(message),{status})};
const text = (s,max) => typeof s==='string' && s.length<=max ? s.trim() : fail('内容过长或格式不正确');
function key(s) {
  if (typeof s !== 'string' || !/^(codex|agy|claude|task):[\w-]{1,63}:[^\x00-\x1f]{1,540}$/.test(s)) fail('未找到对应的任务');
  return s;
}
async function body(req) {
  if (!req.headers['content-type']?.startsWith('application/json')) fail('需要 JSON');
  let size=0, parts=[];
  for await (const data of req) {
    if ((size+=data.length)>96000) fail('内容过长',413);
    parts.push(data);
  }
  try {return JSON.parse(Buffer.concat(parts).toString())} catch {fail('数据格式无效')}
}
function update(data) {
  const cards={...board.cards};
  const routes=[...(board.routes||[])];
  const id=data.op==='create'?'task:board:'+randomUUID():key(data.id);
  let entry=cards[id] || {};
  if (data.op==='create') {
    const title=text(data.title,120);
    if(!title) fail('请填写任务名');
    entry={title,stage:'inbox',notes:text(data.notes||'',2000),created:Date.now()};
  } else if (data.op==='pin') {
    entry={...entry,pinned:!!data.value};
  } else if (data.op==='move') {
    if(!stages.includes(data.stage))fail('未知进度');
    // Store a stable insertion anchor, independent of the viewer's filters.
    const {stage,before,moved}=entry;
    entry={...entry,previousPosition:{stage,before,moved},stage:data.stage,before:data.before?key(data.before):null,moved:board.rev+1};
  } else if (data.op==='undoMove') {
    if(!entry.previousPosition||entry.moved!==data.moved)fail('进度已在其他窗口更新，不能撤销。',409);
    const {previousPosition,stage,before,moved,...rest}=entry;
    entry={...rest,...previousPosition};
  } else if (data.op==='note') {
    if ((entry.notes||'')!==data.previous) fail('另一台设备修改了备注，请重新打开后编辑。',409);
    entry={...entry,notes:text(data.notes,2000)};
  } else if (data.op==='transition') {
    const route=routes.find(r=>r.id===id&&r.to===data.to&&r.version===data.version);
    if(!route)fail('交接已更新，请重新打开连线。',409);
    const transitions={draft:['submitted','accepted','done'],linked:['accepted','done'],submitted:['accepted','done'],accepted:['done']};
    if(!transitions[route.state]?.includes(data.state))fail('当前状态不能执行此操作',409);
    Object.assign(route,{state:data.state,time:Date.now(),version:board.rev+1});
  } else if (data.op==='link'||data.op==='unlink') {
    const to=key(data.to);
    if (to===id) fail('请选择另一条对话');
    const i=routes.findIndex(r=>(r.id===id&&r.to===to)||(r.id===to&&r.to===id));
    if(i>=0)routes.splice(i,1);
    if(data.op==='link')routes.push({id,to,state:data.draft?'draft':'linked',time:Date.now(),version:board.rev+1});
    const related=(card,other)=>{
      const links=new Set(card?.links);
      if(data.op==='link')links.add(other);else links.delete(other);
      return {...card,links:[...links]};
    };
    cards[to]=related(cards[to],id);
    entry=related(entry,to);
  } else if (data.op==='delete' && id.startsWith('task:')) {
    for (const other of entry.links||[]) {
      if(cards[other]) cards[other]={...cards[other],links:cards[other].links.filter(i=>i!==id)};
    }
    delete cards[id];
    entry=null;
  } else fail('未知操作');
  if (entry) cards[id]={...entry,updated:Date.now()};
  const next={rev:board.rev+1,cards,routes:routes.filter(r=>cards[r.id]&&cards[r.to])};
  fs.writeFileSync(storage+'.tmp',JSON.stringify(next),{mode:0o600});
  fs.renameSync(storage+'.tmp',storage);
  board=next;
  return {...board,id};
}
function target(host,action,provider='',id='') {
  if (!/^[a-z][a-z0-9_-]{0,62}$/.test(host)) fail('无效的主机');
  const source=JSON.parse(fs.readFileSync(path.join(config,'sources.json'),'utf8')).sources
    .find(s=>s.id===host&&s.host&&s.agent);
  if (!source) fail('工作站尚未配对',404);
  return {file:'/usr/bin/ssh',args:['-S',path.join(config,'ssh-'+host+'.ctl'),'-o','BatchMode=yes',
    '-o','ProxyCommand=/usr/bin/false', ['resume','launch','launch-native'].includes(action)?'-tt':'-T',source.host,
    'exec node "$HOME/.local/share/dual-next/studio-agent/shared/provider-host.cjs"',action,provider,id],cwd:os.homedir()};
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
    return rows;
  },e=>{snapshots.delete(host);throw e});
  snapshots.set(host,cache);
  return cache.promise;
}

// A single PTY per original conversation. Each attachment starts with the
// current xterm screen, not a suffix of a possibly incomplete escape sequence.
const sessions = new TerminalSessionService({
  hostId:'mac',
  maxSessions:Infinity,
  publish:async event=>{
    const view=clients.get(event.terminalId);
    if(!view)return;
    const closed=event.type==='host.terminal.closed';
    const data=event.data||'';
    if(data){
      view.output=Date.now();
      rounds.activity(event.terminalId);
      view.screen.write(data,()=>{
        if(!event.terminalId.startsWith('codex:mac:')||!(view.thread||view.nativeThread))return;
        // Scrollback can keep an old warning for hours. Follow the live
        // viewport so Codex's native R retry can clear the write lock.
        const b=view.screen.buffer.active;
        const line=y=>b.getLine(b.baseY+y)?.translateToString(true)||'';
        const count=Math.min(12,view.screen.rows);
        const bottom=Array.from({length:count},(_,i)=>line(view.screen.rows-count+i)).join(' ');
        const occupied=/conversation is (?:read-only or unavailable|open in another app)/i.test(bottom);
        const writable=/^\s*[›»]/.test(line(b.cursorY));
        if((occupied&&!view.locked)||(!occupied&&writable&&view.locked)){
          view.locked=occupied;
          for(const notify of view.peers)notify({locked:occupied});
        }
      });
    }
    for(const notify of view.peers)notify({data,closed,locked:view.locked});
    if(closed) {
      clearTimeout(view.check);
      rounds.closed(event.terminalId);
      view.screen.dispose();
      clients.delete(event.terminalId);
      snapshots.clear();
    }
  }
});
// Use the existing paired SSH control socket, never a browser-supplied command.
// Only correlation metadata crosses this channel. The prompt goes to the PTY.
async function remoteReply(host,action,{provider,cwd,thread,mark,signal,onStart}){
  const payload=Buffer.from(JSON.stringify({cwd,thread,mark})).toString('base64url');
  const {file,args}=target(host,action,provider,payload);
  const pending=promisify(execFile)(file,args,{signal,timeout:action==='check'?9000:0,maxBuffer:256*1024});
  if(onStart)pending.child.stderr.on('data',data=>{
    const id=/^mio-start ([a-f0-9-]{36})$/mi.exec(data.toString())?.[1];
    if(id&&!signal.aborted)onStart(id);
  });
  try{
    const {stdout}=await pending;
    return JSON.parse(stdout);
  }catch{fail(action==='check'?'工作站未接入终端协作，请先更新工作站组件。':'工作站未能确认本轮最终答复，已停止转发。')}
}
const rounds=require('./live-rounds.cjs')({clients,sessions,remote:remoteReply});
function openPty(data,spec,fresh,request) {
  const [provider,host,id]=data.id.split(':');
  const window=host+':'+randomUUID();
  const proof=teamLaunch.proof(root,window);
  // An explicit reopen carries a view hint only. Never reuse the old PTY
  // identifier, input queue or team membership after a server restart.
  const previous=typeof data.previous==='string'&&data.previous.startsWith(provider+':'+host+':')&&
    !clients.has(data.previous)?key(data.previous):undefined;
  if(fresh&&data.configId)launchOptions.settings(request,provider,spec,data.configId);
  let args=spec.args;
  if(host==='mac'){
    sessions.env={...(spec.env||process.env),MIO_TEAM_WINDOW:window};
    const pos=spec.file==='/usr/bin/env'?2:0;
    args=[...args.slice(0,pos),...teamLaunch.prepare(provider,args.slice(pos),window)];
  }else{
    sessions.env=process.env;
    args=[...args,window];
  }
  sessions.shellCandidates=()=>[{executable:spec.file,args,shell:provider}];
  const {pid,cols,rows}=sessions.create({terminalId:data.id,sessionId:id,cwd:spec.cwd,cols:data.cols,rows:data.rows});
  // Match the browser's default scrollback. With zero history, narrowing
  // then widening a wrapped screen can leave xterm one row short on LF.
  const screen=new Terminal({cols,rows,allowProposedApi:true});
  const snapshot=new SerializeAddon();
  screen.loadAddon(snapshot);
  // Native AGY can leave a stale count in the footer on resume. Keep the
  // original identity only until the first user input or a new turn.
  const completedAgy=!fresh&&host==='mac'&&provider==='agy'?{thread:id,revision:undefined}:undefined;
  clients.set(data.id,{pid,screen,proof,previous,completedAgy,snapshot,peers:new Set(),fresh,started:Date.now(),cwd:spec.project??spec.cwd,source:data.source,thread:data.thread,branchOf:data.branchOf,profileId:spec.profileId,codexHome:spec.codexHome,profileHome:spec.profileHome,profileName:spec.profileName,configId:spec.configId,configName:spec.configName});
  return {id:data.id};
}
const sources=()=>JSON.parse(fs.readFileSync(path.join(config,'sources.json'),'utf8')).sources;
async function launch(data,req) {
  if(!['codex','claude','agy'].includes(data.provider))fail('请选择助手');
  const {provider,host='mac',source='',thread='',profileId=''}=data;
  const branch=data.branch===true;
  const native=data.native===true;
  if(profileId!==''&&(host!=='mac'||typeof profileId!=='string'||(provider==='codex'&&!native)))
    fail('独立登录仅适用于本机新开的原生终端。');
  if(data.configId&&(host!=='mac'||thread))fail('启动文件仅用于本机的新终端。');
  const configId=data.configId;
  if(native&&(provider!=='codex'||thread||source))fail('使用原生配置仅适用于新建 Codex 窗口。');
  if(typeof source!=='string'||(source&&!sources().some(s=>s.id===source)))fail('请选择已接入的模型来源');
  if(typeof thread!=='string'||(thread&&(provider!=='codex'||host!=='mac'||!/^[a-f0-9-]{36}$/.test(thread))))fail('无法在该主机恢复此对话');
  if(branch&&!thread)fail('请先选择要接续的原会话。');
  const origin=thread&&providers.original(thread);
  if(thread){
    if(!origin)fail('本机没有该原始会话');
    const existing=[...clients].find(([,v])=>branch?v.branchOf===thread:(v.thread||v.nativeThread)===thread);
    if(existing){
      if(existing[1].source==='native')return {id:existing[0],native:true};if(existing[1].source!==source)fail('请在原终端 /exit 后切换模型来源，避免重复写入。',409);
      return {id:existing[0]};
    }
    if(providers.codexActivity().some(r=>r.id===thread))fail('原对话仍在运行，请先等待此轮完成。',409);
  }
  const id=provider+':'+host+':'+randomUUID();
  if(host!=='mac'){
    if(native){
      const payload=Buffer.from(JSON.stringify({cwd:text(data.cwd||'',2048)})).toString('base64url');
      const spec=target(host,'launch-native',provider,payload);
      return {...openPty({...data,id,source:'native'},{...spec,project:data.cwd},true),native:true};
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
    if(profileId){
      const spec=profiles.command(req,profileId);
      return {...openPty({...launch,source:'native'},{...spec,cwd},true,req),native:true,profileId};
    }
    if(native||(origin&&origin.model_provider!=='dual')){
      const spec={file:providers.executable('codex'),args:continuation,cwd};
      if(!spec.file)fail('当前设备未安装 Codex CLI。');
      return {...openPty({...launch,source:'native'},spec,true,req),native:true};
    }
    const cli=path.resolve(__dirname,'../../../../bin/dual-codex');
    if(!fs.existsSync(cli))fail('请先安装 Mio CLI');
    return openPty(launch,{file:'/usr/bin/env',args:['DUAL_SOURCE='+source,cli,...continuation],cwd},true,req);
  }
  if(profileId){
    const spec=launchOptions.accounts[provider].command(req,profileId);
    return openPty({...data,id},{...spec,cwd},true,req);
  }
  const file=providers.executable(data.provider);
  if(!file)fail('本机没有安装对应 CLI。');
  return openPty({...data,id},{file,args:[],cwd},true,req);
}
async function start(data) {
  const [provider,host,id,...rest]=key(data.id).split(':');
  if (rest.length)fail('会话标识不正确');
  if(clients.has(data.id))return {attached:true};
  if(data.attachOnly)fail('该终端已结束。');
  validate(provider,id);
  if(starts.has(data.id))return starts.get(data.id);
  const opening=(async()=>{
    const spec=host==='mac'?await providers.command(provider,id):target(host,'resume',provider,id);
    openPty(data,spec,false);
    return {attached:false};
  })();
  starts.set(data.id,opening);
  try {return await opening} finally {starts.delete(data.id)}
}
// A subscription belongs to one EventSource, including when several tabs
// watch the same PTY. Only a newly attached pane gets a replay.
const streams=new Map();
function subscribe(res,ids) {
  const stream=randomUUID(), attached=new Map();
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
    const channel=clients.get(id);
    let pending=[];
    const notify=chunk=>{
      if(pending&&!chunk.closed){pending.push(chunk);return}
      res.write('data: '+JSON.stringify({...chunk,id})+'\n\n');
      if(chunk.closed)detach(id);
    };
    if(!channel)return notify({closed:true});
    attached.set(id,{channel,notify});
    channel.peers.add(notify);
    // Flush earlier writes before serializing. Later PTY bytes are already
    // live on the wire, so hold them only until this peer has its snapshot.
    channel.screen.write('',()=>{
      if(attached.get(id)?.notify!==notify)return;
      const queued=pending;
      pending=null;
      const {cols,rows}=channel.screen;
      notify({data:channel.snapshot.serialize(),cols,rows,reset:true,locked:channel.locked});
      queued.forEach(notify);
    });
  }
  res.once('close',()=>{
    clearInterval(heartbeat);
    streams.delete(stream);
    for(const id of attached.keys())detach(id);
  });
  if(ids)return ids.forEach(attach);
  streams.set(stream,{attach,detach});
  res.write('event: ready\ndata: '+stream+'\n\n');
}
module.exports = async (req,res,url)=>{
  const action=url.pathname.slice('/api/mio-board/'.length);
  const get=k=>url.searchParams.get(k);
  const send=(value,status=200)=>{
    res.writeHead(status,{'Content-Type':'application/json;charset=utf-8','Cache-Control':'no-store'});
    res.end(JSON.stringify(value));
  };
  try {
    if(req.method==='GET'){
      if(action==='job')return send(work.find(get('id')));
      if(action==='codex-profiles')return send(await profiles.list(req,get('brief')==='1'));
      if(action==='board')return send({capabilities:{broadcast:true,connectBroadcast:true,nativeLaunch:true,teamPreferences:true,deliveryTimes:true,codexProfiles:profiles.enabled(req),cliOptions:profiles.enabled(req),fullAccess:teamLaunch.fullAccess()},sources:sources().map(({id,name,agent})=>({id,name,agent:!!agent})),jobs:work.list(),rounds:rounds.list(),...(get('rev')===String(board.rev)?{rev:board.rev}:board),terminals:[...clients].map(([id,{fresh,started,cwd,output,source,thread,nativeThread,branchOf,teamReady,previous,profileId,profileName,configId,configName}])=>({id,previous,fresh,started,cwd,output,source,profileId,profileName,configId,configName,teamReady:!!teamReady,thread:thread||nativeThread,branchOf,native:source==='native'})),live:[...clients.keys()],native:providers.codexActivity()});
      if(action==='inventory')return send(await inventory(get('host'),get('refresh')==='1'));
      if(action==='detail')return send(await read(get('host'),'detail',get('provider'),get('id')));
      if(action==='output')return subscribe(res,[key(get('id'))]);
      if(action==='outputs')return subscribe(res,get('ids')?.split(',').map(key));
    }
    if(req.method==='POST'){
      const data=await body(req);
      if(action==='outputs'){
        const stream=streams.get(data.stream);
        if(!stream)fail('输出连接已断开',409);
        if(!Array.isArray(data.add)||!Array.isArray(data.remove))fail('无效的窗口列表');
        const add=data.add.map(key),remove=data.remove.map(key);
        remove.forEach(stream.detach);
        add.forEach(stream.attach);
        return send({ok:true});
      }
      if(action==='import'){
        validate('agy',data.id);
        const id=await require('./import-agy.cjs')(data.id);
        snapshots.delete('mac');
        const from='agy:mac:'+data.id,to='agy:mac:'+id;
        if(board.cards[from]){
          const next=JSON.parse(JSON.stringify(board).replaceAll(from,to));
          next.rev++;
          fs.writeFileSync(storage+'.tmp',JSON.stringify(next),{mode:0o600});
          fs.renameSync(storage+'.tmp',storage);board=next;
        }
        return send({id});
      }
      if(action==='job')return send(work.change(data));
      if(action==='rounds')return send(rounds.change(data));
      if(action==='board')return send(update(data));
      if(action==='cli-options')return send(await launchOptions.options(req,data));
      if(action==='codex-profiles')return send(await profiles.change(req,data));
      if(action==='launch')return send(await launch(data,req));
      if(action==='start')return send(await start(data));
      const terminalId=key(data.id);
      if(!clients.has(terminalId))fail('终端已退出',404);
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
        try{
          const cli=view.profileId?profiles.command(req,view.profileId):{file:providers.executable('codex'),args:[]};
          await promisify(execFile)(cli.file,[...cli.args,'queue','--thread',view.thread||view.nativeThread,'--message',message,'--resume'],{cwd:view.cwd,env:cli.env,timeout:15000});
        }catch{fail('未确认排队，请检查原会话后再操作。',409)}
        return send({ok:true});
      }
      if(action==='type'){
        rounds.input(terminalId,data.input);
        sessions.write({terminalId,data:data.input});
      }else if(action==='resize'){
        rounds.resize(terminalId,data.cols,data.rows);
      }
      else if(action==='stop')sessions.close({terminalId});
      else fail('未知操作',404);
      return send({ok:true});
    }
    fail('未知入口',404);
  }catch(e){
    if(e.status)send({error:e.message},e.status);
    else if(action==='start'||action==='detail'||action==='import')send({error:e.message},409);
    else send({error:'工作台暂时无法读取或保存任务'},500);
  }
};

// This route is served only by the existing loopback/SSH agent listener.
module.exports.teamTool=async(req,res)=>{
  const supplied=Buffer.from(req.headers.authorization.slice(4));
  const entry=[...clients].find(([,v])=>require('node:crypto').timingSafeEqual(Buffer.from(v.proof),supplied));
  res.setHeader('Content-Type','application/json');
  res.setHeader('Cache-Control','no-store');
  try{
    if(!entry)fail('此终端已结束。',403);
    const {name,args}=await body(req);
    const [id,view]=entry;
    if(clients.get(id)!==view)fail('此终端已结束。',403);
    view.teamReady=true;
    const result=name==='hello'?{ok:true}:await rounds.tool(id,name,args);
    res.end(JSON.stringify(result));
  }catch(e){
    res.statusCode=e.status||500;
    res.end(JSON.stringify({error:e.status?e.message:'Mio 未能处理这次请求，请查看协作工作台。'}));
  }
};
