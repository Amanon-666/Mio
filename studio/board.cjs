'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {execFile} = require('node:child_process');
const {promisify} = require('node:util');
const providers = require('../../shared/providers.cjs');
const {TerminalSessionService} = require('../host-agent/terminal-session-service.js');
const root = process.env.RELAY_STATE_ROOT;
const storage = path.join(root, 'mio-board.json');
const config = path.dirname(root);
const stages = ['inbox','doing','review','done'];
const clients = new Map(), starts = new Map(), snapshots = new Map();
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
    entry={...entry, stage:data.stage, before:data.before?key(data.before):null, moved:board.rev+1};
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
    '-o','ProxyCommand=/usr/bin/false', action==='resume'?'-tt':'-T',source.host,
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

// A single PTY per original conversation. The bounded replay buffer stays in
// memory so reconnecting or moving between devices cannot start a second run.
const sessions = new TerminalSessionService({
  hostId:'mac',
  publish:async event=>{
    const view=clients.get(event.terminalId);
    if(!view)return;
    const closed=event.type==='host.terminal.closed';
    const data=event.data||'';
    view.buffer=(view.buffer+data).slice(-256*1024);
    for(const res of view.peers) {
      res.write('data: '+JSON.stringify({data,closed})+'\n\n');
      if(closed) res.end();
    }
    if(closed) {
      clients.delete(event.terminalId);
      snapshots.clear();
    }
  }
});
async function start(data) {
  const [provider,host,id,...rest]=key(data.id).split(':');
  if (rest.length)fail('会话标识不正确');
  validate(provider,id);
  if(clients.has(data.id))return {attached:true};
  if(starts.has(data.id))return starts.get(data.id);
  const opening=(async()=>{
    const spec=host==='mac'?await providers.command(provider,id):target(host,'resume',provider,id);
    // TerminalSessionService normally opens a shell. Restrict it to the
    // provider's fixed argv; never interpret a title, note or handoff as code.
    sessions.shellCandidates=()=>[{executable:spec.file,args:spec.args,shell:provider}];
    sessions.create({terminalId:data.id,sessionId:id,cwd:spec.cwd,cols:data.cols,rows:data.rows});
    clients.set(data.id,{buffer:'',peers:new Set()});
    return {attached:false};
  })();
  starts.set(data.id,opening);
  try {return await opening} finally {starts.delete(data.id)}
}
function subscribe(req,res,id) {
  const channel=clients.get(key(id));
  if(!channel) fail('终端已结束',404);
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'});
  res.write('data: '+JSON.stringify({data:channel.buffer,reset:true})+'\n\n');
  channel.peers.add(res);
  res.once('close',()=>channel.peers.delete(res));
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
      if(action==='board')return send({...(get('rev')===String(board.rev)?{rev:board.rev}:board),live:[...clients.keys()],native:providers.codexActivity()});
      if(action==='inventory')return send(await inventory(get('host'),get('refresh')==='1'));
      if(action==='detail')return send(await read(get('host'),'detail',get('provider'),get('id')));
      if(action==='output')return subscribe(req,res,get('id'));
    }
    if(req.method==='POST'){
      const data=await body(req);
      if(action==='board')return send(update(data));
      if(action==='start')return send(await start(data));
      const terminalId=key(data.id);
      if(!clients.has(terminalId))fail('终端已退出',404);
      if(action==='type')sessions.write({terminalId,data:data.input});
      else if(action==='resize')sessions.resize({terminalId,cols:data.cols,rows:data.rows});
      else if(action==='stop')sessions.close({terminalId});
      else fail('未知操作',404);
      return send({ok:true});
    }
    fail('未知入口',404);
  }catch(e){
    if(e.status)send({error:e.message},e.status);
    else if(action==='start'||action==='detail')send({error:e.message},409);
    else send({error:'工作台暂时无法读取或保存任务'},500);
  }
};
