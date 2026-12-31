'use strict';
// Native conversations, terminals and managed Codex runs share one address book.
// Project members accept requests from the project. A new helper accepts
// requests from its creator in their group. A folder alone grants neither.
const {randomUUID,createHash}=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const launch=require('../../shared/team-launch.cjs');
const providers=require('../../shared/providers.cjs');
const {heading}=require('../../shared/history.cjs');
const {providerError,providerFailure}=require('../../shared/turn-outcome.cjs');
const changes=require('./turn-changes.cjs');
const activity=require('./turn-activity.cjs');
const fail=(message,status=400)=>{throw Object.assign(Error(message),{status})};
const clean=(s,n)=>typeof s==='string'?s.replace(/[\p{Cc}]/gu,' ').trim().slice(0,n):'';
const role=id=>id.split(':')[0];
const adapters={claude:require('./claude-chat.cjs'),agy:require('./agy-chat.cjs')};
const chatModels=require('./chat-models.cjs');
const liveAgents=require('./live-agents.cjs');
const {modelId}=chatModels;
const chatStore=require('./chat-store.cjs');
const projectMembers=require('./project-members.cjs');
// A long sequence of completed tools must not evict an unresolved helper.
function retainHelpers(rows,limit){
  if(rows.length<=limit)return;
  const old=rows.filter(h=>['done','failed','stopped'].includes(h.state)).sort((a,b)=>a.ended-b.ended);
  while(old.length>limit)rows.splice(rows.indexOf(old.shift()),1);
}
// Command strings may contain prompts and credentials. Only fixed labels or
// known executable names can enter the public phase, which other members see.
// The activity list also keeps a redacted copy of the command itself.
function toolLabel(action,source){
  if(action==='运行命令'){
    // The folder and variables set first are not what is being run.
    const [file,verb]=String(source||'').replace(/^\s*cd\s+(?:"[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:&&|;)/,'')
      .replace(/^\s*(?:\w+=(?:"[^"]*"|'[^']*'|\S*)\s+)+/,'').trimStart().split(/\s+/,2);
    const name=path.basename(file);
    if(name==='git'){
      if(verb==='status')return '查看 Git 状态';
      if(verb==='diff')return '查看 Git 改动';
      if(verb==='log'||verb==='show')return '查看 Git 提交记录';
      return '运行 Git 命令';
    }
    if(['pytest','vitest','jest'].includes(name))return '运行测试 · '+name;
    if(['npm','pnpm','yarn','bun','cargo','go'].includes(name)&&verb==='test')return '运行测试 · '+name;
    if(['rg','grep','find','fd'].includes(name))return '搜索文件 · '+name;
    if(['cat','head','tail','less'].includes(name))return '读取文件 · '+name;
    if(['pwd','ls','tree'].includes(name))return '查看目录 · '+name;
    if(['python','python3','node','npm','pnpm','yarn','bun','cargo','go','curl','make','swift','xcodebuild'].includes(name))
      return '运行 '+name;
    return action;
  }
  const file=typeof source==='string'&&path.basename(source);
  return file&&file!=='.'&&file!=='..'&&!/[\p{Cc}\p{Cf}?#]/u.test(file)?action+' '+file.slice(0,80):action;
}
// Keep enough of the actual final answer for the existing UI brief extractor.
// An explicit conclusion can be in the middle of a long response.
function answerExcerpt(text){
  const plain=text.replace(/```[\s\S]*?(?:```|$)/g,' ').trim()||text.trim();
  if(plain.length<=1200)return plain;
  const lines=plain.split(/\n+/);
  const index=lines.findIndex(line=>/^\s*(?:[#>*-]+\s*|\*\*)*(?:结论|最终结论|总结|结果|Conclusion|Summary|Result)(?:[：:\s*]|$)/i.test(line));
  const conclusion=index<0?'':lines.slice(index,index+3).join('\n').slice(0,300);
  return [conclusion,plain.slice(0,700),plain.slice(-200)].filter(Boolean).join('\n');
}
function userFacing(options){
  return !options.delegated&&(!options.from||!!options.direct);
}
function resultNotice(body,at,seq,request){
  // A direct question is known by its place in the group's ledger.
  if(body.state==='done'&&body.text?.trim())return {state:'done',at,seq,answer:answerExcerpt(body.text),
    ...(request?.direct&&{group:request.group,no:request.no})};
  if(['failed','interrupted'].includes(body.state))return {state:'failed',at,seq,reason:body.reason};
}
function location(cwd){
  if(!cwd||!path.isAbsolute(cwd)||cwd.includes('\0'))return '';
  // Every member lookup visits every project. An unreadable one is absent,
  // never an error for the others.
  try{return fs.statSync(cwd).isDirectory()?fs.realpathSync(cwd):''}
  catch{return ''}
}
function project(v){
  const cwd=location(v.cwd);
  return cwd&&cwd!==os.homedir()&&cwd!==path.parse(cwd).root?cwd:'';
}
function chatDirectory(cwd){
  const dir=typeof cwd==='string'&&location(cwd);
  if(!dir)fail('这台电脑找不到项目目录。');
  return dir;
}
function envForChat(){
  // Do not forward the relay token, transport configuration or another
  // conversation's credential variables into the provider process.
  const env={};
  for(const key of ['HOME','PATH','SHELL','USER','LOGNAME','LANG','LC_ALL','LC_CTYPE','TERM','TMPDIR','TZ','SSH_AUTH_SOCK','NO_PROXY']){
    if(process.env[key]!==undefined)env[key]=process.env[key];
  }
  return env;
}

module.exports=function({root,options,clients,managed,prior,rounds,publish,nativeOwner,ledger,shells=()=>[],codexCommand}){
  const store=chatStore(root);
  const worktrees=require('./worktrees.cjs')({root,busy(dir,{terminals=true}={}){
    const inside=cwd=>{
      const actual=typeof cwd==='string'&&location(cwd);
      if(!actual)return false;
      const relative=path.relative(dir,actual);
      return relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative);
    };
    for(const [id,v] of [...managed,...clients]){
      if(id.split(':')[1]!=='mac'||!inside(v.cwd))continue;
      if(v.current||v.managedIdentity&&['busy','approval'].includes(v.ready().state)||['working','blocked'].includes(v.herdr?.state))
        return '这里还有助手在处理';
    }
    if(terminals&&shells().some(shell=>inside(shell.cwd)))return '先关掉这里的终端';
    return '';
  }});
  // Each managed turn inserts its request and answer in a single transaction.
  // Reconcile a legacy handoff by exact id, sender and adjacent response, never
  // by title, latest reply or approximate time.
  function completedTurn(dialog,group,{no,from}){
    const seq=store.find(dialog,group+'.'+no);
    if(!seq)return;
    const user=store.message(dialog,seq);
    if(user.role!=='user'||user.group!==group||user.no!==no||user.from!==from)return;
    const body=store.message(dialog,seq+1);
    if(body?.role==='assistant'&&body.state==='done')return body.text;
  }
  const local=new Map(),taking=new Map();
  const catalogs=chatModels({adapters,specFor});
  const hub=id=>managed.get(id)||clients.get(id);
  const persist=store.saveDialog;
  const people=projectMembers({store,hub,views:()=>[...managed,...clients],chat:id=>local.get(id),
    address,exposed,project,clean,prior,rebindFiles:value=>ledger.bind(value)});
  const {identity,fileIdentity,annotate,inviter,inactive,portrait}=people;
  // Called once when the file panel first opens. Select metadata only;
  // historical changes do not establish the file's current version.
  function seedFiles(){
    for(const row of store.changedFiles()){
      const d=local.get(row.dialog);
      if(!d)continue;
      ledger.note({actor:d.id,host:'mac',cwd:d.cwd,path:path.resolve(d.cwd,row.file),
        act:row.created?'create':'edit',at:row.at,source:row.source||'chat:'+row.seq+':change:'+row.idx,seed:true});
    }
  }
  // Only a handoff created by terminal() can speak for a saved dialog.
  // An independently opened CLI, even on the same thread, keeps its own id.
  function address(id){
    const v=clients.get(id),d=v?.origin&&local.get(v.origin);
    return d&&v.cwd===d.cwd&&v.thread===d.thread&&(v.configId||'')===(d.configId||'')&&owner(d)===id?d.id:id;
  }
  function exposed(id,v=hub(id)){
    if(!v||v.returning||v.isLive&&!v.isLive()||v.dialog?.archived||v.dialog?.fork)return false;
    if(id.split(':')[1]!=='mac'||v.locked)return false;
    if(v.origin)return address(id)===v.origin;
    const native=owner(v.dialog);
    return !native||address(native)===id&&!clients.get(native).locked;
  }
  function directCandidates(id,targetIds){
    const base=candidates(id);
    const view=hub(id);
    if(!exposed(id,view))return base;
    const set=new Set(base);
    set.add(id);
    const thread=view.nativeThread||view.thread;
    for(const raw of targetIds){
      if(typeof raw!=='string')continue;
      const key=address(raw),v=hub(key);
      if(key===id||!exposed(key,v))continue;
      if(thread&&role(key)===role(id)&&thread===(v.nativeThread||v.thread))continue;
      set.add(key);
    }
    return [...set];
  }
  function candidates(id,discovery){
    const view=hub(id);
    if(!exposed(id,view))return [];
    const scope=project(view);
    if(!scope)return [];
    const ids=[id];
    const thread=view.nativeThread||view.thread;
    if(discovery){
      discovery.invitedBy=inviter(identity(id,view));
      discovery.createdBy=rounds.createdPeer(id);
    }
    for(const [key,v] of [...managed,...clients]){
      if(key===id||v.origin||!exposed(key,v))continue;
      if(thread&&role(key)===role(id)&&thread===(v.nativeThread||v.thread))continue;
      const person=identity(key,v);
      if(person?.project===scope||rounds.createdPeer(key)===id&&project(v)===scope)
        ids.push(key);
      // Discovery may explain why a project chat is missing, never identify
      // it or give it a send address before the user adds it.
      else if(discovery&&!person&&project(v)===scope)(discovery.unlisted??=[]).push(key);
    }
    return ids;
  }
  function steer(current){
    return current?.send&&!current.controller.signal.aborted?'now':'next';
  }
  function info(id,v){
    const d=v.dialog,person=identity(id,v);
    const status=v.conversation?v.ready():null;
    const state=d?.state||status?.state||'ready';
    const active=v.current,phase=active?.body.activityPhase;
    const progressKind=active?.ask?'approval':phase?.kind;
    const progress=({thought:'正在思考',reply:'正在回复',approval:active?.ask?.questions?'等你回答':'等你允许'})[progressKind]||phase?.text;
    return {id,provider:role(id),host:id.split(':')[1],cwd:v.cwd,thread:d?.thread||v.nativeThread||v.thread,
      title:d?.title||v.title,model:d?.model??v.model,effort:d?.effort,modelLabel:d?.modelLabel,
      kind:d?'chat':v.conversation?'managed':'terminal',sessionId:v.sessionId,copyOf:d?.copyOf,
      ...(d&&{forkPending:!!d.fork,canFork:d.provider==='claude'&&!!d.thread&&!d.fork&&status.state==='ready'&&d.state==='idle',
        steer:steer(active),turnSeq:active?.seq,revision:v.revision,followups:[...v.followups.values()].map(f=>{
        // An old queue survives stop or restart only as a recoverable draft.
        if(f.state==='queued'&&!active?.waiting.has(f.id))return {...f,state:'held'};
        if((f.state==='sending'||f.state==='pending')&&f.seq!==active?.seq)return {...f,state:'unknown'};
        return f;
      }),
        context:!d.context?.model||d.context.model===d.modelLabel?d.context:undefined,metrics:d.metrics,
        helpers:(d.helpers||[]).map(h=>h.state==='working'&&!active?{...h,state:'unknown'}:h)}),
      updated:d?.updated||v.started,created:d?.created,profileId:d?.profileId||v.profileId,
      profileName:d?.profileName||v.profileName,configName:d?.configName||v.configName,
      preview:d?.preview,count:d?.count,userTurn:d?.userTurn,userResult:d?.userResult,
      state:v.locked?'locked':state,reason:status?.reason||d?.reason||'',later:d?.later&&{at:d.later.at,seq:d.later.seq},
      pending:active?.ask&&{...active.ask,turnScope:active.canGrantEdit?.()||undefined},
      progress,progressKind,lastActivityAt:active?.body.activityAt,herdr:v.herdr,
      started:active?.at,progressAt:active?.ask?.at||phase?.at,contact:person?.contact,alias:person?.name,
      position:person?.position,description:person?.description,avatar:person?.avatar,
      pinned:!!person,invitedBy:inviter(person),archived:d?.archived,trashed:!!d?.trashed,available:exposed(id,v),native:owner(d),unread:d&&!!d.unread,
      disconnected:v.mioPeer?!v.isLive():undefined,origin:v.origin,returning:v.returning};
  }
  function owner(d){
    if(!d?.thread)return;
    return nativeOwner(d.provider,d.thread,d.profileId);
  }
  function list(){
    const result=[];
    for(const [id,v] of [...managed,...clients])result.push(info(id,v));
    return result;
  }
  function display(id){
    const v=hub(id);
    if(v?.dialog)v.revision=Math.max(Date.now(),(v.revision||0)+1);
    if(v?.dialog&&v.current)v.current.measurement=false;
    publish({person:v?info(id,v):{id,removed:true}});
  }
  function changed(id){
    const v=hub(id);
    if(v){people.bind(id,v);annotate(id,v)}
    display(id);
    rounds.activity(id);
  }
  function registerManaged(runtime){
    const {key,window}=runtime;
    if(clients.has(key)||managed.has(key))return null;
    const v={...runtime,conversation:true,teamReady:true,started:Date.now(),proof:launch.proof(root,window)};
    managed.set(key,v);
    rounds.registered(key);
    changed(key);
    return ()=>{
      if(managed.get(key)!==v)return;
      clearTimeout(v.check);rounds.closed(key,true);managed.delete(key);
      changed(key);
    };
  }
  function membership(data){
    const {id}=data;
    people.update(data);
    rounds.reconcile(candidates);changed(id);
    const v=hub(id);
    if(v.origin)changed(v.origin);
    return info(id,v);
  }
  function specFor(d){
    // Only the persisted object can use a login or file removed from new chats.
    const provider=d.provider,bound=local.get(d.id)===d;
    const spec=d.profileId?options.accounts[provider].savedCommand(d.profileId,bound):
      {file:providers.executable(provider),args:[],env:envForChat()};
    if(!spec.file)fail('本机没有安装对应的 CLI。',409);
    if(provider==='claude'&&!d.profileId&&process.env.CLAUDE_CONFIG_DIR)
      spec.env.CLAUDE_CONFIG_DIR=process.env.CLAUDE_CONFIG_DIR;
    if(d.configId)options.savedSettings(provider,spec,d.configId,bound);
    if(provider==='agy'&&d.configId)fail('当前 Antigravity 图形对话只支持原生设置。自选配置请用终端。');
    spec.env.DUAL_STUDIO_STATE=root;
    return spec;
  }
  // CLI processes kept between turns, and those being readied while a message
  // is still being written. A reused process keeps the window it was started
  // for, which has no rights while no turn is running.
  const agents=liveAgents.pool(),preparing=new Map();
  const seat=(d,spec)=>JSON.stringify([d.provider,d.cwd,spec.file,spec.args,spec.env,!!d.createdBy,
    providers.account(d.provider,spec.env),
    // Claude takes these as arguments. AGY can change them, but not undo them.
    ...(d.provider==='claude'?[d.model||'',d.effort||'',launch.fullAccess()]:[!!d.model,!!d.effort])]);
  // `key` is what the CLI was started with. Access or a login that changed
  // since then needs another one.
  function retain(owner,d,agent,key,before){
    const {provider,thread}=d,spec=specFor(d);
    if(seat(d,spec)!==key)return void agent.close();
    learn(d,agent);
    let same;
    if(thread){
      const tail=()=>providers.tail(provider,thread,spec.profileHome);
      if(provider==='claude'){
        // Every message this process wrote or was shown has a name.
        const seen=agent.seen??=new Set();
        if(before)seen.add(before);
        same=()=>seen.has(tail());
      }else{
        // AGY counts steps without names, and may finish writing them just
        // after the answer. No other program can start and reply that fast.
        let at;
        const settle=()=>{try{at=tail()}catch{at=null}};
        if(before)settle();else setTimeout(settle,1000).unref();
        same=()=>at===undefined||tail()===at;
      }
    }
    agents.keep(owner,key,agent,same);
  }
  // What the CLI of a project accepts after "/". It reports that itself.
  const spoken=new Map(),menuKey=d=>JSON.stringify([d.provider,d.cwd,d.profileId||'',d.configId||'']);
  function learn(d,agent){
    const key=menuKey(d);
    spoken.delete(key);spoken.set(key,agent);
    if(spoken.size>20)spoken.delete(spoken.keys().next().value);
  }
  function seated(d,spec,window){
    Object.assign(spec.env,{MIO_TEAM_WINDOW:window,...(d.provider==='agy'&&!d.createdBy&&{MIO_TEAM_CREATE:'1'})});
    return spec;
  }
  // Nothing is sent and no thread is created. A failure here is not news: the
  // message itself starts a CLI as before and reports what is wrong.
  const draftSeat='draft';
  function prepare(owner,d){
    if(d.fork||d.provider==='agy'&&!d.thread)return;
    const key=seat(d,specFor(d)),prior=preparing.get(owner);
    if(prior?.key===key||agents.has(owner,key))return;
    const home=specFor(d).profileHome;
    // Open in a terminal: that program owns the thread.
    if(d.thread&&providers.lookup(d.provider,d.thread,home).item.active)return;
    prior?.control.abort();
    const window='mac:'+randomUUID(),control=new AbortController();
    const timer=setTimeout(()=>control.abort(),60000);
    const row={key,control};
    preparing.set(owner,row);
    row.work=(async()=>{
      // A thread has one writer. The last one leaves before the next starts.
      await prior?.work;
      await agents.drop(owner);
      control.signal.throwIfAborted();
      const spec=specFor(d);
      if(seat(d,spec)!==key)return;
      const before=d.thread&&providers.tail(d.provider,d.thread,home);
      await adapters[d.provider].prepare({spec:seated(d,spec,window),cwd:d.cwd,window,sessionId:d.thread,
        model:d.model,effort:d.effort,fullAccess:launch.fullAccess(),signal:control.signal,
        keep:agent=>preparing.get(owner)===row?retain(owner,d,agent,key,before):void agent.close()});
    })().catch(()=>{}).finally(()=>{
      clearTimeout(timer);
      if(preparing.get(owner)===row)preparing.delete(owner);
    });
  }
  // Only a hint that someone is typing. It never reports a problem.
  function readyFor({id,model,effort,...data}){
    if(!id)return prepare(draftSeat,newDialog({model,effort,...data}));
    const d=dialog(id);
    if(Object.hasOwn(adapters,d.provider)&&managed.get(id).ready().state==='ready')
      prepare(id,{...d,...(model!==undefined&&catalogs.settings({model,effort},d))});
  }
  async function commands(data){
    readyFor(data);
    await preparing.get(data.id||draftSeat)?.work;
    const agent=spoken.get(menuKey(data.id?dialog(data.id):newDialog(data)));
    // AGY lists them in a notice of its own, right after it has connected.
    for(let i=0;agent?.alive&&!agent.commands&&i<10;i++)await new Promise(done=>setTimeout(done,50));
    return {commands:agent?.commands||[]};
  }
  async function release(id){
    const row=preparing.get(id);
    row?.control.abort();preparing.delete(id);
    await row?.work;
    await agents.drop(id);
  }
  // A message sent while its CLI is still starting waits for that one, rather
  // than opening the thread a second time.
  async function seatFor(d,key,signal){
    for(const owner of d.thread?[d.id]:[d.id,draftSeat]){
      const ready=preparing.get(owner);
      if(ready?.key===key){
        const stop=()=>ready.control.abort();
        signal.addEventListener('abort',stop,{once:true});
        await ready.work;
        signal.removeEventListener('abort',stop);
      }else if(ready&&owner===d.id){ready.control.abort();await ready.work}
      const agent=await agents.take(owner,key);
      if(agent)return agent;
    }
  }
  function register(d){
    const followups=new Map();
    for(const f of store.followups(d.id))followups.set(f.id,f);
    const v={dialog:d,conversation:true,teamReady:true,cwd:d.cwd,thread:d.thread,title:d.title,
      followups,
      get terminal(){
        const key=owner(d);
        if(key&&address(key)===d.id)return clients.get(key);
      },
      profileId:d.profileId,model:d.model,ready(){
        if(d.archived)return {state:'unavailable',reason:'这段对话已归档。'};
        if(owner(d))return {state:'locked',reason:'原对话已在终端中打开。'};
        if(v.returning)return {state:'busy',reason:'正在接回终端记录。'};
        if(v.current?.ask)return {state:'approval',reason:'请先处理对话中的授权。'};
        if(v.current)return {state:'busy',reason:'正在处理上一条消息。'};
        return {state:'ready'};
      },turn:params=>queue(d,params)};
    managed.set(d.id,v);local.set(d.id,d);annotate(d.id,v);
    return v;
  }
  // A process restart does not imply that a previously submitted action
  // failed to reach its provider. Display partial work, never replay the input.
  for(const d of store.dialogs()){
    if(d.userTurn===undefined){
      // Existing conversations stored the user and assistant as adjacent rows.
      // Backfill only the latest identifiable user-facing turn, never a task prompt.
      const recent=[...store.page(d.id)].map(r=>({...JSON.parse(r.body),at:r.at}));
      const input=recent.find(m=>m.role==='user'&&!m.original&&!m.native);
      const prior=input?.wake?recent.find(m=>m.role==='user'&&!m.wake&&!m.original&&!m.native):input;
      d.userTurn=!!(prior&&(prior.userFacing??userFacing(prior)));
      const reply=recent[0];
      if(d.unread&&d.userTurn&&reply?.role==='assistant')d.userResult=resultNotice(reply,d.updated);
      persist(d);
    }
    if(['thinking','working','approval'].includes(d.state)){
      d.state='interrupted';d.reason='服务重启过，上一轮断开了，没有重发';
      if(d.userTurn){
        d.userResult=resultNotice(d,Date.now());d.unread=d.updated=d.userResult.at;
      }
      const m=store.latest(d.id);
      if(m){
        const {body}=m;
        if(body.state==='running'){
          if(body.usage?.scope==='turn'&&(!d.metrics||body.usage.at>=d.metrics.at))d.metrics=body.usage;
          if(d.metrics)d.metrics.phase=d.state;
          const phase=body.activityPhase;
          if(phase?.kind==='thought'){
            const elapsed=Math.max(0,(body.activityAt||phase.at)-phase.at);
            body.thoughtMs=(body.thoughtMs||0)+elapsed;
            if(body.activities[phase.index])body.activities[phase.index].elapsed=elapsed;
          }
          for(const step of body.activities||[])if(step.status==='running')step.status='unknown';
          delete body.activityPhase;delete body.activityAt;
          store.update(m.seq,{...body,state:d.state,reason:d.reason});
        }
      }
      persist(d);
    }
    register(d);
  }
  function messageView(row){
    const {forkAt,mayHaveRun,retryOf,directPrompt,...body}=JSON.parse(row.body);
    return {seq:row.seq,at:row.at,...body,...(forkAt&&{forkPoint:true})};
  }
  function retryInput(v,seq,last){
    const id=v.dialog.id;
    if(last?.seq!==seq||last.role!=='assistant'||last.original||last.native||!['failed','stopped'].includes(last.state))
      return {reason:'只能重试最新一条失败或停止的回复'};
    const ready=v.ready();
    if(ready.state!=='ready')return {reason:ready.reason};
    if([...v.followups.values()].some(f=>f.state==='queued')||rounds.hasPending(id))
      return {reason:'还有消息在排队，先处理队列再重试'};
    const user=store.message(id,seq-1);
    if(user?.role!=='user'||user.original||user.native||user.wake)
      return {reason:'找不到能重发的原消息'};
    if(user.group){
      if(!user.direct||!user.from||!Object.hasOwn(user,'directPrompt')||
          !directCandidates(user.from,[id]).includes(id)||!rounds.canRetryDirect(id,user))
        return {reason:'原协作任务不能从这里重试'};
    }else if(user.from||user.userFacing===false)return {reason:'这条消息要从原发起处重试'};
    return {user};
  }
  // A limit says when it ends. Someone may ask, for this one reply, to have it
  // go on then. Anything else that happens in the conversation calls it off.
  const alarms=new Map();
  function canWait(id,last){
    return last.failure==='limit'&&last.resetAt>Date.now()&&!store.message(id,last.seq-1)?.group;
  }
  function setLater(d,value){
    d.later=value;persist(d);watchLater(d);changed(d.id);
  }
  function watchLater(d,soonest=0){
    clearTimeout(alarms.get(d.id));alarms.delete(d.id);
    if(!d.later)return;
    // Timers stand still while the Mac sleeps, so look at the clock again.
    const timer=setTimeout(()=>goOn(d),Math.min(Math.max(soonest,d.later.at-Date.now()),30000));
    timer.unref();alarms.set(d.id,timer);
  }
  async function goOn(d){
    const {later}=d,v=managed.get(d.id);
    if(!later||local.get(d.id)!==d)return;
    if(Date.now()<later.at)return watchLater(d);
    const row=store.latest(d.id);
    if(row?.seq!==later.seq||v.ready().state!=='ready')return setLater(d);
    try{
      // Where nothing had been handed over the message itself is still due.
      // Otherwise the assistant has it, and the part already done.
      await action(row.body.mayHaveRun===false||!d.thread?{op:'retry',id:d.id,seq:row.seq,request:later.request}:
        {op:'send',id:d.id,request:later.request,text:'继续'});
    }catch(error){
      if(d.later!==later)return;
      store.update(row.seq,{...row.body,reason:'到点了没能继续：'+(error.status?error.message:'再试一次')});
      setLater(d);
    }
  }
  function history(id,before){
    const d=local.get(id);
    if(!d)fail('找不到这段对话。',404);
    // Keep the first paint small when a handful of turns contain long
    // reports or tool output. Older pages still step through 40 whole rows.
    const v=managed.get(id),active=v.current,messages=[];
    let previous,chars=0;
    for(const row of store.page(id,before||undefined)){
      if(messages.length===40||(!before&&messages.length>=12&&chars>=48000)){
        previous=row.seq;
        break;
      }
      messages.push(messageView(row));
      chars+=row.body.length;
    }
    messages.reverse();
    if(active&&messages.at(-1)?.seq===active.seq)messages[messages.length-1]={seq:active.seq,at:active.at,...active.body};
    // Older Mio records have the completed turn's usage only on the reply.
    const last=messages.at(-1);
    if(!before&&last&&retryInput(v,last.seq,last).user)
      last.retry=store.message(id,last.seq)?.mayHaveRun===false?'safe':'unsure';
    if(last?.retry&&canWait(id,last))last.wait=true;
    if(!before&&!d.metrics&&d.provider==='claude'&&last?.role==='assistant'&&last.state==='done'&&last.usage){
      const {input,output}=last.usage;
      if(Number.isSafeInteger(input)&&Number.isSafeInteger(output)){
        d.metrics={scope:'turn',phase:'done',input,output};
        if(Number.isSafeInteger(last.elapsed))
          Object.assign(d.metrics,{startedAt:last.at,at:last.at+last.elapsed,elapsedMs:last.elapsed});
      }
    }
    return {item:info(id,v),messages,more:previous!=null,previous,before:d.before,notice:d.notice};
  }
  function checkMessage(text){
    if(typeof text!=='string'||text.length>64000||!text.trim())fail('请输入消息，最长 64000 个字。');
    return text.trim();
  }

  function files(cwd,input=[]){
    if(!Array.isArray(input))fail('附件格式有误。');
    const base=path.join(cwd,'.codex-remote-files','uploads')+path.sep;
    return input.map(item=>{
      const file=typeof item?.path==='string'&&path.isAbsolute(item.path)?fs.realpathSync(item.path):'';
      if(!file.startsWith(base)||!fs.statSync(file).isFile())fail('只能附上传到这个项目的文件');
      return {path:file,mime:clean(item.mime,100),name:path.basename(file)};
    });
  }
  function dialog(id){
    const d=local.get(id);
    if(!d||d.archived)fail('这段对话当前不可用。',409);
    return d;
  }
  function nativeUsage(d,item){
    d.metrics=item?.metrics;
    d.context=item?.context;
    if(d.context?.model)d.modelLabel=d.context.model;
  }
  function newDialog({provider,cwd,title,profileId,configId,thread,source,copyOf,before,notice,fork,historyThread,nativePage,...params},branchSpec){
    if(!Object.hasOwn(adapters,provider))fail('请选择可用的助手。');
    const dir=chatDirectory(cwd);
    const d={id:provider+':mac:'+randomUUID(),provider,cwd:dir,title:clean(title,100)||'新对话',
      created:Date.now(),updated:Date.now(),state:'idle',userTurn:false,profileId,configId,thread,source,copyOf,before,notice,fork,historyThread,...catalogs.settings(params,{provider,profileId,configId})};
    const spec=branchSpec||specFor(d);
    if(nativePage)nativeUsage(d,nativePage);
    d.profileName=spec.profileName;d.configName=spec.configName;
    return d;
  }
  function saveDialogs(dialogs,messages=[]){
    store.transaction(()=>{
      // Only a single resume or fork can import a transcript.
      const [d]=dialogs;
      for(const m of messages){
        const {role,text,files,citation,followups,forkAt,sentAt}=m;
        store.insert(d.id,null,m.at||d.updated,{role,text,files,citation,original:true,forkAt,sentAt,
          followups:followups?.map(({text,files,citation,offset})=>({text,files,citation,offset}))});
      }
      for(const dialog of dialogs)persist(dialog);
    });
    return dialogs.map(d=>{
      const v=register(d);
      changed(d.id);
      return info(d.id,v);
    });
  }
  function create(data,branchSpec){
    return saveDialogs([newDialog(data,branchSpec)],data.messages)[0];
  }
  async function createPeers(id,items,team,reserve){
    const v=hub(id),source=v.dialog||local.get(v.origin)||v;
    const cwd=project(v);
    if(!id.startsWith('agy:mac:')||!exposed(id,v)||!cwd||source.createdBy)
      fail('请从本机项目中的原 AGY 对话发起创建。',403);
    const {profileId,configId}=source,own={model:source.model||'',effort:source.effort||''};
    const codex=items.filter(item=>item.provider==='codex');
    const chats=items.filter(item=>item.provider!=='codex');
    // Validate the entire batch before launching any worker. Only AGY can
    // inherit this login. The other providers use their local defaults.
    for(const item of codex)item.model=modelId(item.model);
    const selected=await Promise.all(chats.map(async item=>{
      const {provider,title}=item,same=provider==='agy';
      const login=same?{provider,profileId,configId}:{provider};
      // An effort alone still applies to the model this chat will inherit.
      const model=item.model||(same&&item.effort?own.model:'');
      const choice=await catalogs.select({model,effort:item.effort},login,cwd);
      if(same&&!choice.model)choice.model=own.model;
      if(same&&choice.model===own.model)choice.effort??=own.effort;
      return {...login,...choice,cwd,title};
    }));
    // Reading a catalog yields. The caller may have closed or moved since.
    if(!exposed(id,v)||project(v)!==cwd)fail('当前项目已变化，请重新选择。',409);
    const dialogs=selected.map((data,i)=>{
      const d={...newDialog(data),createdBy:id,createdFor:team};
      Object.assign(chats[i],{id:d.id,model:d.model});
      return d;
    });
    const failed=[];
    if(codex.length){
      const mio=require('./models.cjs');
      try{await mio.peerSelections(codex)}
      catch(error){
        if(error.status===409)throw error;
        fail(process.env.MIO_LOCAL_ONLY==='1'?'本机 Codex CLI 暂不可用。':'无法读取当前 Mio 模型，请检查本机账号和连接。',409);
      }
      if(!exposed(id,v)||project(v)!==cwd)fail('当前项目已变化，请重新选择。',409);
      reserve();
      const results=await Promise.allSettled(codex.map(({title,model,effort,mioSourceId})=>mio.launchPeer({
        cwd,label:title,model,effort,mioSourceId,
        clientRequestId:'mio-peer-'+createHash('sha256').update(JSON.stringify([team,id,title])).digest('hex')
      })));
      results.forEach((result,i)=>{
        const item=codex[i],key=result.value,peer=managed.get(key);
        if(result.status==='fulfilled'&&peer?.managedIdentity&&exposed(key,peer)&&project(peer)===cwd){
          item.id=key;
        }else failed.push({title:item.title,reason:result.reason?.status===409?result.reason.message:
          '未能确认 Codex 对话，请检查工作台中的启动状态、账号及模型。'});
      });
    }
    if(dialogs.length){
      reserve();
      saveDialogs(dialogs);
    }
    return {peers:items.filter(item=>item.id),failed};
  }
  function nativeDialog(provider,thread,profileId){
    return [...local.values()].find(d=>d.provider===provider&&(d.profileId||'')===(profileId||'')&&d.thread===thread);
  }
  async function resume({provider,thread,profileId,cwd,source}){
    if(!Object.hasOwn(adapters,provider))fail('请在原对话中继续。');
    const home=profileId?options.accounts[provider].historyHome(profileId):undefined;
    const item=await providers.detail(provider,thread,home);
    if(source&&source!==item.source||cwd!==undefined&&cwd!==item.cwd)
      fail('原会话的来源或项目已变化，请重新打开。',409);
    // The transcript read yields. A second tab may already have imported it.
    const prior=nativeDialog(provider,thread,profileId);
    if(prior){
      if(prior.trashed)fail('这段对话已移到「最近删除」，请先在那里恢复。',409);
      if(prior.archived)fail('这段对话已归档，请先在「已归档」中恢复。',409);
      if(location(item.cwd)!==prior.cwd)fail('原对话的项目目录已变化，请重新打开。',409);
      return info(prior.id,managed.get(prior.id));
    }
    if(!item.canResume)fail(item.resumeReason||'原对话正在使用中。',409);
    if(nativeOwner(provider,thread,profileId))fail('请在原终端中继续，或退出后重新打开。',409);
    return create({provider,profileId,cwd:item.cwd,thread,title:item.title,messages:item.messages,source:item.source,copyOf:item.copyOf,
      before:item.before,notice:item.notice,nativePage:item});
  }
  function forkSource(d,thread,profileHome){
    const src=providers.lookup('claude',thread,profileHome);
    const busy=[...local.values()].some(x=>!x.archived&&x.provider==='claude'&&x.thread===thread&&
      x.profileId===d.profileId&&managed.get(x.id)?.ready().state!=='ready');
    if(busy||nativeOwner('claude',thread,d.profileId)||!src.item.canResume)
      fail(src.item.resumeReason||'原对话正在使用中，请等它空闲后再分支。',409);
    if(location(src.item.cwd)!==d.cwd)fail('原对话的项目目录已变化，请重新打开。',409);
    return src;
  }
  async function branch({id,seq,provider,thread,profileId:login,cwd:expected}){
    const d=id?dialog(id):nativeDialog('claude',thread,login);
    if(d?.trashed)fail('请先从「最近删除」恢复原对话。',409);
    if(id){
      provider=d.provider;thread=d.thread;
    }
    if(provider!=='claude'||!thread)fail('这段对话不能分支',409);
    const home=!id&&login?options.accounts[provider].historyHome(login):undefined;
    const native=d||{...providers.lookup(provider,thread,home).item,profileId:login};
    const cwd=location(native.cwd);
    if(!id&&expected!==undefined&&location(expected)!==cwd)fail('原项目目录已变化，请重新打开。',409);
    const {profileId,configId,title,model,effort}=native;
    const spec=specFor(native),{profileHome}=spec;
    const src=forkSource({cwd,profileId},thread,profileHome);
    let at,messages,before,source,historyThread,nativePage;
    if(id){
      const last=seq===undefined?store.latest(id):undefined;
      const reply=last?last.body:Number.isSafeInteger(seq)?store.message(id,seq):undefined;
      if(reply?.role==='assistant'&&(reply.state==='done'||reply.original)&&reply.forkAt){
        at=reply.forkAt;
        messages=store.through(id,seq??last.seq);
        before=d.before;source=d.source;historyThread=d.historyThread||thread;
      }else if(seq!==undefined)fail('这条回复没有可验证的原生分支位置。',409);
    }else if(seq!==undefined)fail('请在原对话中选择回复。');
    if(!at){
      // An older Mio record has no UUID. Only the native log's verified
      // last completed assistant message is eligible, never a text match.
      const record={provider,id:thread,cwd,profileHome};
      at=await adapters.claude.latestReply(src.file,thread);
      if(!at||at!==await providers.terminalLog(record))fail('原记录末尾没有可验证的完整回复。',409);
      nativePage=await providers.history(provider,thread,{cwd,source:src.item.source},profileHome);
      messages=nativePage.messages;
      source=src.item.source;historyThread=thread;before=nativePage.before;
      const latest=forkSource({cwd,profileId},thread,profileHome);
      if(src.item.updatedAt!==latest.item.updatedAt||src.file!==latest.file||messages.at(-1)?.role!=='assistant')
        fail('原会话记录已变化，请刷新后重试。',409);
      messages.at(-1).forkAt=at;
    }
    // A branch has no live thread until Claude confirms the new session.
    return create({provider,cwd,profileId,configId,model,effort,title:'分支 · '+title,
      fork:{source:thread,id:randomUUID(),at},messages,source,historyThread,before,nativePage},spec);
  }
  function checkRequest(id){
    if(typeof id!=='string'||!/^[A-Za-z0-9._:-]{1,120}$/.test(id))fail('消息标识有误。');
  }
  function storeFollowup(v,id,value){
    store.saveFollowup(v.dialog.id,id,value);
    if(value)v.followups.set(id,value);
    else v.followups.delete(id);
  }
  function submit(d,options,waiting){
    // The turn continues independently of the HTTP connection.
    queue(d,options,waiting).catch(e=>{if(!e.status)console.error('Mio chat:',e.message)});
  }
  function queue(d,options,waiting=new Map()){
    const v=managed.get(d.id);
    if(v.ready().state!=='ready')fail(v.ready().reason,409);
    const id=options.clientRequestId;
    checkRequest(id);
    if(store.find(d.id,id))fail('这条消息已接收，不会重复发送。',409);
    const spec=specFor(d);
    if(d.fork){
      if(!options.interactive)fail('请先在分支里发送第一条消息。',409);
      forkSource(d,d.fork.source,spec.profileHome);
    }
    if(d.thread){
      const {item}=providers.lookup(d.provider,d.thread,spec.profileHome);
      if(!item.canResume)fail(item.resumeReason+' 草稿已保留。',409);
      if(location(item.cwd)!==d.cwd)fail('这段对话的项目目录变了，草稿还在',409);
    }
    const controller=new AbortController();
    const at=Date.now();
    const question=options.wake?'收到新的答复，继续处理':options.question||options.prompt;
    const body=activity.start(d.provider,d.thread,at);
    const personal=userFacing(options);
    const context={from:options.from,group:options.group,no:options.no,wake:options.wake,direct:options.direct,
      userFacing:personal,citation:options.citation,retryOf:options.retryOf,
      ...(options.direct&&options.from&&{directPrompt:options.prompt===question?null:options.prompt})};
    // Delegated results return to the requester. Keep a personal unread
    // reply intact, but don't badge every successful intermediate step.
    const next={...d,...options.selection,state:'working',updated:at,reason:'',later:undefined,userTurn:personal,
      unread:!personal&&d.unread,userResult:personal?undefined:d.userResult,metrics:undefined,
      helpers:d.helpers?.map(h=>h.state==='working'?{...h,state:'unknown'}:h)};
    if(next.model!==d.model){next.modelLabel=undefined;next.context=undefined}
    if(d.title==='新对话')next.title=heading(question)||clean(question,54)||d.title;
    // Promote a queued prompt and retire its queue entry in one commit.
    const retired=[...v.followups.values()].filter(f=>f.state==='accepted'||f.id===id&&waiting.has(id));
    const seq=store.transaction(()=>{
      store.insert(d.id,id,at,{role:'user',text:question,...context,files:options.attachments});
      const reply=store.insert(d.id,null,at,body);
      for(const f of retired)store.saveFollowup(d.id,f.id,null);
      persist(next);
      return reply;
    });
    Object.assign(d,next);
    waiting.delete(id);
    for(const f of retired)v.followups.delete(f.id);
    Object.assign(v,{current:{at,seq,body,controller,waiting},title:d.title});
    changed(d.id);
    return run(d,v,spec,options,question);
  }
  async function run(d,v,spec,request,question){
    const {current}=v;
    const {body,seq,controller}=current;
    const signal=request.signal?AbortSignal.any([controller.signal,request.signal]):controller.signal;
    let received=false,handed=false,buffered='',frame,checkpoint;
    function projectPhase(){
      d.state=current.ask?'approval':body.activityPhase.kind==='thought'?'thinking':'working';
      changed(d.id);
    }
    function queueFrame(){if(!frame)frame=setTimeout(flush,32)}
    const work=activity.track(body,{cwd:d.cwd,clean,accept,schedule:()=>{queueFrame();savePartial()},
      phase(kind){if(!current.ask||kind==='approval')projectPhase()}});
    const {setPhase}=work;
    function flush(){
      clearTimeout(frame);frame=null;
      const event={dialog:d.id,seq};
      if(buffered){
        event.delta=buffered;event.length=body.text.length;buffered='';
      }
      event.activity=work.takeChanges();
      if(event.delta||event.activity)publish(event);
      if(current.measurement&&body.state==='running')display(d.id);
    }
    function measurement(){
      current.measurement=true;
      queueFrame();
    }
    // Losing a record must not lose the answer or leave the chat busy.
    function save(write){
      try{store.transaction(write)}
      catch(error){console.error('Mio chat: 回复没有保存。',error.message)}
    }
    function savePartial(){
      if(!checkpoint)checkpoint=setTimeout(()=>{
        checkpoint=null;save(()=>store.update(seq,body));
      },1500);
    }
    // Provider input only. Checkpoints, timers and permission responses are local.
    function observed(){body.activityAt=Date.now()}
    const actor={actor:d.id,cwd:d.cwd,host:'mac'},turn='chat:'+seq+':';
    function submitted(text,attachments,part){
      const at=Date.now(),source=turn+part;
      ledger.references({...actor,text,at,source:source+':reference'});
      attachments?.forEach((file,i)=>ledger.note({...actor,path:file.path,act:'attach',at,source:source+':attach:'+i}));
    }
    function accept(){
      if(received)return;
      received=true;request.progress?.('working');
      if(request.interactive)submitted(question,request.attachments,'user');
    }
    const records=new Map();
    function record(e){
      const prior=records.get(e.path);
      const value={path:e.path,before:prior?prior.before:e.before,after:e.after,
        unsafe:!!(e.unsafe||prior?.unsafe||prior&&prior.after!==e.before),idx:prior?prior.idx:records.size};
      const receipt=!e.unsafe&&e.before!==e.after&&{at:Date.now(),source:turn+'change:'+value.idx+':'+e.tool};
      value.receipt=prior?.receipt||receipt;
      records.set(e.path,value);
      const summary=changes.diff(value.before,value.after);
      const row={path:value.path,idx:value.idx,status:value.before===null?'A':'M',added:summary.added,removed:summary.removed,
        unsafe:value.unsafe};
      body.changes??=[];
      body.changes[value.idx]=row;
      store.transaction(()=>{
        store.saveChange(seq,value.idx,value);
        store.update(seq,body);
      });
      if(receipt)ledger.note({...actor,...receipt,path:path.resolve(d.cwd,e.path),act:e.before===null?'create':'edit'});
    }
    function emit(e){
      if(v.current!==current||signal.aborted&&e.type!=='followup')return;
      if(e.type==='steer'&&request.interactive){
        current.send=e.send;
        display(d.id);
      }
      if(e.type==='context'){
        const {type,reset,...change}=e,prior=d.context;
        const changedModel=e.model&&e.model!==d.modelLabel;
        if(e.model)v.model=d.modelLabel=e.model;
        const next=reset?undefined:prior?.model===e.model?{...prior,...change}:change;
        if(!changedModel&&next?.model===prior?.model&&next?.used===prior?.used&&next?.window===prior?.window)return;
        d.context=next;
        measurement();
      }
      if(e.type==='helper'){
        const {type,...change}=e,rows=d.helpers??=[],turn=body.helpers??=[];
        let row=rows.find(h=>h.id===e.id);
        if(!row){row={at:Date.now()};rows.push(row)}
        Object.assign(row,change);
        if(!turn.includes(row))turn.push(row);
        if(['done','failed','stopped'].includes(row.state)){
          row.ended=Date.now();
          retainHelpers(rows,12);
          retainHelpers(turn,40);
        }
        savePartial();display(d.id);
      }
      if(e.type==='followup'){
        const f=v.followups.get(e.id);
        const value={...f,state:e.state,...(e.reason&&{reason:e.reason})};
        if(e.state==='accepted'){
          // Acceptance moves a supplement into the transcript. The queue
          // receipt cannot outlive a missing message after a restart.
          (body.followups??=[]).push(value);
          store.transaction(()=>{
            store.update(seq,body);
            store.saveFollowup(d.id,e.id,value);
          });
          v.followups.set(e.id,value);
          submitted(value.text,value.files,'followup:'+e.id);
        }else storeFollowup(v,e.id,value);
        display(d.id);
      }
      if(e.type==='session'){
        // An initialized CLI is not delivery. Only mark the turn accepted
        // when we see its first event or the provider's final answer.
        v.thread=d.thread=e.sessionId;
        delete d.fork;
        // A chat saved with a short name keeps the exact ID from now on.
        if(e.selected)d.model=e.selected;
        if(e.model){
          if(d.context?.model!==e.model)delete d.context;
          v.model=d.modelLabel=e.model;request.onModel?.(e.model);
        }
        persist(d);
        if(body.activityPhase?.kind==='starting')setPhase('status','等待模型回复',false,{stage:2});
        else changed(d.id);
      }
      if(e.type==='reply'||e.type==='delta'&&e.text){
        accept();
        setPhase('reply');
        if(e.text){
          body.text+=e.text;buffered+=e.text;
          queueFrame();savePartial();
        }
      }
      if(e.type==='change')record(e);
      if(e.type==='read'&&typeof e.path==='string'&&e.path)
        ledger.note({...actor,path:path.resolve(d.cwd,e.path),act:'read',at:Date.now(),source:turn+'read:'+e.tool});
      if(e.type==='usage'){
        const {input,cached,output}=e;
        work.tokens(e.thoughtTokens);
        if(e.raw){
          if(Number.isSafeInteger(input)&&input>=0&&Number.isSafeInteger(output)&&output>=0)body.usage={input,output};
          return;
        }
        const prior=d.metrics;
        if(input===prior?.input&&cached===prior?.cached&&output===prior?.output)return;
        const startedAt=current.at,at=Date.now();
        d.metrics={scope:'turn',phase:'running',input,cached,output,startedAt,at,elapsedMs:at-startedAt};
        if(input!==undefined&&output!==undefined)body.usage=d.metrics;
        else delete body.usage;
        measurement();savePartial();
      }else work.receive(e);
    }
    async function ask({label,detail,change,questions,editPath}){
      // Parallel ACP calls can request permission together. Do not replace
      // a prompt that is still on screen or answer two with one click.
      while(current.prompt)await current.prompt;
      if(v.current!==current)return false;
      signal.throwIfAborted();accept();
      const canGrantEdit=editPath&&(()=>!signal.aborted&&changes.projectEdit(d.cwd,editPath));
      if(current.allowProjectEdits&&canGrantEdit?.())return true;
      const {promise,resolve}=Promise.withResolvers();
      const id=randomUUID(),dismiss=()=>resolve(false);
      const prior=body.activityPhase;
      current.ask={id,label,detail,change,questions,at:Date.now()};
      current.answer=resolve;current.prompt=promise;
      current.canGrantEdit=canGrantEdit||undefined;
      setPhase('approval');
      signal.addEventListener('abort',dismiss,{once:true});
      try{return await promise}
      finally{
        signal.removeEventListener('abort',dismiss);
        if(current.ask?.id===id){
          delete current.ask;delete current.answer;delete current.prompt;delete current.canGrantEdit;
          if(v.current===current){
            if(body.activityPhase?.kind!=='approval')projectPhase();
            else if(prior?.kind==='tool')setPhase('tool',prior.text);
            else setPhase('status','等待模型继续');
          }
        }
      }
    }
    let agent,key,next;
    try{
      // Access or the login may change while an earlier CLI is leaving.
      for(;;){
        spec=specFor(d);key=seat(d,spec);
        agent=await seatFor(d,key,signal);
        if(!signal.aborted&&seat(d,specFor(d))===key)break;
        await agent?.close();
        signal.throwIfAborted();
      }
      const window=v.window=agent?.window||'mac:'+randomUUID();
      v.proof=launch.proof(root,window);
      seated(d,spec,window);
      const result=await adapters[d.provider]({spec,cwd:d.cwd,window,agent,keep:idle=>{next=idle},sessionId:d.thread,fork:d.fork,
        model:d.model,effort:d.effort,fullAccess:launch.fullAccess(),text:request.prompt,
        attachments:request.attachments,priorHelpers:d.helpers,signal,emit,ask,observed,
        dispatched(){handed=true;request.progress?.('submitted')},toolLabel});
      signal.throwIfAborted();
      if(!result.text?.trim()){
        const failed=body.activities.findLast(row=>row.status==='failed');
        if(failed)fail(failed.text+'未成功'+(failed.detail?'（'+failed.detail+'）':'')+'，本轮没有返回答复。',409);
        fail('没有收到最终答复，请检查原对话。',409);
      }
      accept();
      d.thread=v.thread=result.sessionId;
      delete d.fork;
      if(result.forkAt)body.forkAt=result.forkAt;
      if(result.model)d.modelLabel=v.model=result.model;
      if(next)retain(d.id,d,next,key);
      next=undefined;
      // Keep the streamed transcript and its offsets. Only the conclusions
      // travel back to the requesting agent.
      if(buffered)flush();
      d.state='idle';body.state='done';
      return result.text;
    }catch(e){
      d.state=signal.aborted?'stopped':'failed';
      const error=e.code==='ENOENT'?providerError('launch','找不到命令行程序或项目目录'):providerFailure(d.provider,e);
      d.reason=signal.aborted?'已停止':error.message;
      body.state=d.state;body.reason=d.reason;
      body.mayHaveRun=handed||received;
      if(!signal.aborted){
        body.failure=error.failure;
        if(error.resetAt)body.resetAt=error.resetAt;
      }
      // Preserve native diagnostics for the owner, but only pass adapter
      // descriptions back into another conversation.
      if(!request.interactive&&signal.aborted)
        throw Object.assign(Error('用户已停止这次任务。'),{status:409,issueCode:'stopped'});
      if(!request.interactive&&error.privateDetail)
        throw Object.assign(Error(handed?'成员未能完成这次任务，请在原对话查看具体错误。':'任务没有发出，请在原对话查看具体错误。'),
          {status:409,issueCode:error.issueCode,failure:error.failure});
      throw Object.assign(Error(d.reason),{status:409,issueCode:error.issueCode,failure:error.failure});
    }finally{
      // Handed back, but the turn did not hold up.
      next?.close();
      current.answer?.(false);
      work.finish(signal.aborted);
      flush();clearTimeout(checkpoint);delete body.activityPhase;delete body.activityAt;
      for(const h of body.helpers||[])if(h.state==='working')h.state='unknown';
      if(body.changes){
        body.changes=body.changes.filter(f=>{
          const r=records.get(f.path);
          return r.unsafe||r.before!==r.after;
        });
        if(!body.changes.length)delete body.changes;
      }
      body.elapsed=Date.now()-current.at;
      if(d.metrics)d.metrics.phase=body.state;
      d.updated=Date.now();
      if(d.userTurn||body.state!=='done')d.unread=d.updated;
      if(d.userTurn)d.userResult=resultNotice(body,d.updated,seq,request);
      d.preview=clean(question+' '+body.text,260);d.count=(d.count||0)+2;
      save(()=>{store.update(seq,body);persist(d)});
      if(body.state==='done')ledger.links({...actor,text:body.text,at:d.updated,source:turn+'answer'});
      delete v.current;delete v.window;delete v.proof;
      changed(d.id);
      publish({dialog:d.id,seq,finished:true});
      // Only this successful chain owns these sends. Recovery restores the
      // visible rows, never the automatic dispatch list.
      if(body.state==='done'&&current.waiting.size){
        const [id,next]=current.waiting.entries().next().value;
        try{submit(d,next,current.waiting)}
        catch(error){
          const reason=error.status?error.message:'补充未能发送。';
          storeFollowup(v,id,{...v.followups.get(id),state:'failed',reason});
          display(d.id);
        }
      }
    }
  }
  // A folder without Git still has what the conversation itself wrote down.
  function sessionChanges(cwd,{id,provider,thread,profileId},{path,version,discard}){
    const own=local.get(id),held=own||hub(id);
    if(held){
      provider=id.split(':')[0];profileId=held.profileId;
      thread=own?own.thread:held.nativeThread||held.thread;
    }
    const logs=[];
    // Antigravity keeps no patches, but Mio noted the turns it ran itself.
    if(provider!=='agy')for(const one of new Set([own?.historyThread,thread])){
      if(!one)continue;
      const home=profileId?options.accounts[provider].historyHome(profileId,!!id):undefined;
      try{
        const file=(provider==='codex'&&!home?providers.localCodexProject(one,root):providers.lookup(provider,one,home))?.file;
        if(file)logs.push({provider,file});
      }catch(error){if(!error.status)throw error}
    }
    const records=provider==='agy'&&own?store.changesOf(id).map(({path,before})=>({path,before})):[];
    return require('./session-changes.cjs')({cwd,logs,records,path,version,discard});
  }
  // Under the login the conversation itself uses, never another one.
  function draftMessage(cwd,data,id){
    const v=hub(id),owner=id===undefined?data:local.get(id)||v,provider=id===undefined?data.provider:id.split(':')[0];
    const {profileId,configId,apiRef}=owner;
    let command;
    if(provider==='codex'){
      command=profileId?options.accounts.codex.savedCommand(profileId,!!v):codexCommand(apiRef);
      if(!command.env){
        const env=command.env=envForChat();
        for(const key of ['DUAL_STATE','DUAL_GATEWAY_PORT','DUAL_NATIVE_BIN','DUAL_CLIENT_KEY_FILE'])
          if(process.env[key]!==undefined)env[key]=process.env[key];
      }
    }else command=specFor(local.get(id)||{provider,profileId,configId});
    // A chosen configuration may serve other models under its own names.
    const model=provider!=='claude'?'':configId?owner.model||'':'haiku';
    return require('./commit-draft.cjs')(cwd,data,{provider,command,model});
  }
  async function action(data,retryOf){
    const {op,id,provider}=data;
    if(op==='new'){
      return create({provider,cwd:data.cwd,title:data.title,profileId:data.profileId,configId:data.configId,
        model:data.model,effort:data.effort});
    }
    if(op==='tree-look')return worktrees.look(chatDirectory(data.cwd));
    if(op==='tree-new'){
      const created=await worktrees.create({cwd:chatDirectory(data.cwd),text:data.text});
      publish({trees:worktrees.list()});
      return created;
    }
    if(op==='resume')return resume(data);
    if(op==='fork')return branch(data);
    if(op==='prepare'){readyFor(data);return {ok:true}}
    if(op==='commands')return commands(data);
    if(op==='paths'||op==='grep'){
      const cwd=typeof data.cwd==='string'&&project(data),files=require('./project-files.cjs');
      if(!cwd)fail('这个项目目录打不开');
      return op==='paths'?files.list(cwd):files.find(cwd,data.text);
    }
    if(op==='member')return membership(data);
    if(op==='forget'){
      people.forget(data.contact);
      publish({contacts:true});
      return {ok:true};
    }
    if(op==='models'){
      const source=id?dialog(id):data;
      if(provider!==source.provider)fail('助手已切换，请重新选择模型。',409);
      if(provider==='codex'){
        const {models,defaultModel,defaultEffort,loginNeeded,stale,error}=await require('./models.cjs').catalog('',data.refresh,data.mioSourceId);
        return {appliedModel:defaultModel,appliedEffort:defaultEffort,loginNeeded,stale,error,models:models.filter(m=>m.visible).map(m=>({
          id:m.id,name:m.displayName||m.id,resolvedModel:m.id,efforts:m.reasoningLevels||[],defaultEffort:m.defaultReasoningEffort}))};
      }
      if(!Object.hasOwn(adapters,provider))fail('这个助手读不到模型列表');
      // Only Claude reports the effective choice for a pinned model and project.
      const scope=provider==='claude'&&{model:modelId(data.model??source.model),
        cwd:typeof source.cwd==='string'?location(source.cwd):''};
      return catalogs.list(source,{...scope,refresh:data.refresh});
    }
    if(op==='direct'&&data.files?.length)fail('直接发给成员时只支持文字，附件可在对方的对话中发送。');
    if(op==='direct'){
      const task=checkMessage(data.text);
      if(data.request!==undefined)checkRequest(data.request);
      if(!Array.isArray(data.to)||!data.to.length||data.to.length>20||
          !Array.isArray(data.contacts)||data.contacts.length!==data.to.length||
          data.to.some((k,i)=>{
            if(typeof k!=='string')return true;
            const known=identity(k)?.contact||'';
            const given=typeof data.contacts[i]==='string'?data.contacts[i]:'';
            return known?known!==given:given!=='';
          }))
        fail('收件人已变化，请移除后重新选择。',409);
      const from=address(id);
      const targets=data.to.map(address);
      const result=rounds.direct(from,{to:targets,task,request:data.request},directCandidates(from,targets));
      const d=local.get(id);
      if(d){
        if(d.title==='新对话')d.title=heading(task)||clean(task,54);
        d.updated=Date.now();d.preview=clean(task,260);
        managed.get(id).title=d.title;
        persist(d);changed(id);
      }
      return result;
    }
    if(op==='older'){
      const x=id?dialog(id):data;
      const personal=!id&&x.provider==='codex'&&x.profileId;
      if(!personal&&!Object.hasOwn(adapters,x.provider)||id&&!x.source)fail('这条记录没有更早的原会话。');
      if(id&&x.historyThread&&(!x.before||!Number.isSafeInteger(data.before)||data.before>x.before))
        fail('请从当前分支的起点向前查看。');
      const thread=id&&x.historyThread?x.historyThread:x.thread;
      const home=x.profileId?options.accounts[x.provider].historyHome(x.profileId,!!id):undefined;
      return providers.history(x.provider,thread,{cwd:x.cwd,source:x.source,before:data.before},home);
    }
    if(op==='archive'||op==='trash'){
      const d=local.get(id),v=managed.get(id);
      if(!d||d.trashed||d.archived&&op==='archive')fail('这段对话当前不可用。',409);
      if(people.has(id,v))fail('请先将这段对话移出项目成员，再归档或删除。',409);
      if(v.current||v.returning||owner(d))fail('请先结束当前回复或退出原生终端。',409);
      if([...v.followups.values()].some(f=>['queued','sending','pending','unknown'].includes(f.state)))
        fail('还有补充没发出去，先取回或等它送达',409);
      if(rounds.list().some(j=>{
        if(j.active?.some(r=>r.to===id||r.from===id)||j.deliveryIssues?.some(r=>r.owner===id))return true;
        if(j.flow?.phase==='running'&&j.flow.steps?.[id])return true;
        // A finished request may still be waiting for the batched return to its caller.
        return j.phase!=='stopped'&&j.ids.includes(id)&&(j.draftTo===id||
          j.last?.from===id&&!j.last.direct&&j.last.state==='done'&&!j.last.returnedAt);
      }))
        fail('还有任务或答复待送达，请等任务结束或先处理未送达的消息。',409);
      if(!d.archived)rounds.closed(id);
      release(id);
      d.archived=true;d.trashed=op==='trash';
      d.later=undefined;watchLater(d);
      persist(d);changed(id);
      return d.trashed?info(id,v):{ok:true};
    }
    if(op==='unarchive'||op==='restore'){
      const d=local.get(id);
      if(op==='restore'){
        if(!d?.trashed)fail('这段对话不在「最近删除」中。',409);
      }else if(!d?.archived||d.trashed)fail('这段对话不在归档中。',409);
      d.archived=false;d.trashed=false;
      persist(d);changed(id);
      return info(id,managed.get(id));
    }
    if(['changes','commit','push','pull','discard','draft-message','tree-merge','tree-remove'].includes(op)){
      let cwd,target;
      // What a conversation wrote can be shown wherever it ran, the home
      // folder too. Everything of Git needs a project.
      const written=op==='changes'||op==='discard'&&typeof data.version==='string',place=written?x=>location(x.cwd):project;
      if(id===undefined){
        const {host,provider,thread,profileId,cwd:expected}=data;
        if(host!=='mac'||!['claude','codex'].includes(provider)||typeof thread!=='string'||
            typeof expected!=='string'||(profileId!==undefined&&typeof profileId!=='string'))
          fail('请选择本机历史对话');
        const account=profileId?options.accounts[provider].historyHome(profileId):undefined;
        const item=provider==='codex'&&!account
          ?providers.localCodexProject(thread,root):providers.lookup(provider,thread,account).item;
        cwd=item?.cwd&&place(item);
        if(!cwd||location(expected)!==cwd)fail('原对话或项目目录变了，重新打开再试',409);
        target={host,provider,thread,profileId,cwd};
      }else{
        const v=hub(id);
        cwd=id?.split(':')[1]==='mac'&&v&&place(v);
        if(!cwd||v.dialog?.archived)fail('请先打开一个具体的本机项目。');
        target={id,cwd};
      }
      if(op!=='changes'){
        if(data.cwd!==cwd)fail('项目目录变了，重新打开再试',409);
        if(written)return sessionChanges(cwd,target,{path:data.path,version:data.version,discard:true});
        if(op==='draft-message')return draftMessage(cwd,data,id);
        if(op==='tree-merge')return worktrees.merge(cwd);
        if(op==='tree-remove'){
          const result=await worktrees.remove(cwd);
          if(result.ok)publish({trees:worktrees.list()});
          return result;
        }
        return require('./commit.cjs')(cwd,data);
      }
      const versioned=!!project({cwd}),{tip,...tree}=versioned&&(data.path===undefined||data.done)&&await worktrees.state(cwd)||{};
      const result=versioned?await require('./changes.cjs')(cwd,data,{tip}):{git:false};
      if(result.git===false){
        const written=await sessionChanges(cwd,target,{path:data.path});
        return data.path===undefined?{git:false,target,...written}:written;
      }
      if(data.path!==undefined)return result;
      return {...result,target,...tree.branch&&{tree}};
    }
    if(op==='details')return history(id,data.before);
    const d=dialog(id),v=managed.get(id);
    if(['turn-change','undo-change','redo-change'].includes(op)){
      if(!Number.isSafeInteger(data.seq)||!Number.isSafeInteger(data.idx)||data.idx<0)fail('改动记录无效。');
      const body=store.message(id,data.seq);
      const summary=body?.changes?.find(f=>f.idx===data.idx);
      const record=summary&&store.change(data.seq,data.idx);
      if(!record)fail('找不到该文件的改动记录。',404);
      if(op==='turn-change'){
        const snapshot=changes.snapshot(d.cwd,record.path);
        const diskState=!snapshot?'unknown':snapshot.text===record.after?'same':'changed';
        return {...changes.diff(record.before,record.after),diskState};
      }
      if(v.current||v.returning||owner(d))fail('请先结束当前回复或退出原生终端。',409);
      if(record.unsafe)fail('这个文件同时有其他改动，无法撤回。',409);
      const undo=op==='undo-change';
      if(!!summary.undone===undo)fail('改动状态已变化，请刷新。',409);
      if(!changes.restore(d.cwd,record,undo))fail(undo?'这个文件后来又改过，未撤回':'这个文件后来又改过，未恢复',409);
      summary.undone=undo;
      store.update(data.seq,body);
      publish({dialog:id,seq:data.seq,change:summary});
      return {change:summary};
    }
    if(op==='read'){
      // Unread holds the time it was set. Someone who read one answer
      // elsewhere has not read whatever came after it.
      if(data.at!==undefined&&(d.userResult?.at!==data.at||d.unread>data.at))return {ok:false};
      if(d.unread||d.userResult){d.unread=false;delete d.userResult;persist(d);changed(id)}
      return {ok:true};
    }
    if(op==='answer'){
      const current=v.current,ask=current?.ask;
      if(!ask||ask.id!==data.ask)fail('这项请求已结束。',409);
      if(data.scope!==undefined){
        if(data.scope!=='turn')fail('授权范围有误');
        if(data.allow!==true||!current.canGrantEdit?.())fail('这个操作只能单独授权',409);
        current.allowProjectEdits=true;
      }
      if(ask.questions&&data.allow!==false){
        const {answers}=data;
        if(!Array.isArray(answers)||answers.length!==ask.questions.length)fail('请回答所有问题。');
        const reply=ask.questions.map(({options,multiple,other},i)=>{
          const choices=answers[i]?.choices,text=answers[i]?.text;
          if(!Array.isArray(choices)||choices.some(n=>!Number.isInteger(n)||!options[n])||
             new Set(choices).size!==choices.length||typeof text!=='string'||text.length>2000||text&&!other)
            fail('还有问题没答完');
          const count=choices.length+Number(!!text.trim());
          if(!count||!multiple&&count>1)fail('请按题目要求选择后再提交。');
          return {choices,text:text.trim()};
        });
        v.current.answer(reply);
      }else{
        if(typeof data.allow!=='boolean')fail('请选择是否允许。');
        v.current.answer(data.allow);
      }
      return {ok:true};
    }
    if(op==='stop'){
      if(v.current&&v.current.seq===data.seq)v.current.controller.abort();
      return {ok:true};
    }
    if(op==='cancel-followup'){
      const f=v.followups.get(data.followup);
      const recover=f?.state==='queued'||f?.state==='failed';
      const unconfirmed=f?.state==='unknown'||(f?.state==='pending'||f?.state==='sending')&&f.seq!==v.current?.seq;
      if(!recover&&!(unconfirmed&&data.dismiss))fail('这条已送出或已取回',409);
      // One window takes a row at a time. A window that closed halfway
      // through does not hold it for long, but only the last to take it may
      // have it dropped.
      if(recover){
        const holder=taking.get(f.id);
        if(holder&&holder.by!==data.by){
          if(data.dismiss)fail('另一个窗口也取回了这条，只在一边发',409);
          if(Date.now()-holder.at<60000)fail('另一个窗口正在取回这条',409);
        }
        taking.set(f.id,{by:data.by,at:Date.now()});
      }
      v.current?.waiting.delete(f.id);
      // Hand the words back first. They are dropped once the input box has
      // them, so a lost answer leaves them here to be taken again.
      if(data.dismiss){storeFollowup(v,f.id,null);taking.delete(f.id)}
      display(id);
      return data.dismiss?{ok:true}:f;
    }
    if(op==='later'){
      if(data.on===false){if(d.later)setLater(d)}
      else{
        const row=store.latest(id),last=row&&{...row.body,seq:row.seq};
        const {reason}=retryInput(v,data.seq,last);
        if(reason)fail(reason,409);
        if(!canWait(id,last))fail('额度已经恢复，直接重试就行',409);
        // The provider rounds to the minute.
        setLater(d,{at:last.resetAt+60000,seq:last.seq,request:'later-'+randomUUID()});
      }
      return history(id);
    }
    if(op==='retry'){
      const {seq,request}=data;
      checkRequest(request);
      if(!Number.isSafeInteger(seq)||seq<=0)fail('这条回复找不到了',409);
      const prior=store.find(id,request);
      if(prior){
        if(store.message(id,prior)?.retryOf!==seq)fail('这个发送编号已经用过',409);
        return history(id);
      }
      if(rounds.hasDirectRetry(id,request,seq))return history(id);
      const row=store.latest(id);
      const {user,reason}=retryInput(v,seq,row&&{...row.body,seq:row.seq});
      if(!user)fail(reason,409);
      if(user.group){
        rounds.retryDirect(id,user,request,seq);
        return history(id);
      }
      // The words stay as they were. Only the model may be a new choice.
      const {model,effort}=data;
      return action({op:'send',id,request,text:user.text,files:user.files,reference:user.citation,
        ...(model!==undefined&&{model,effort})},seq);
    }
    if(op==='send'){
      const key=data.request;
      checkRequest(key);
      if(d.cwd!==location(d.cwd))fail('项目目录已移动，请检查原路径。',409);
      const now=data.delivery==='now';
      const selection=now||data.model===undefined?undefined:catalogs.settings(data,d);
      const attachments=files(d.cwd,data.files);
      const question=attachments.length&&data.text===''?'请查看附件。':checkMessage(data.text);
      const citation=data.reference?clean(data.reference,2300):'';
      const prompt=citation?question+'\n\n'+citation:question;
      // Attachment reads can span a turn boundary. Only commit to the same
      // live request after encoding, using the normal provider input format.
      const blocks=now?await adapters[d.provider].content(prompt,attachments,v.current?.controller.signal):null;
      const prior=v.followups.get(key);
      if(prior)return {item:info(id,v),followup:prior};
      if(store.find(id,key))return history(id);
      if(store.hasFollowup(id,key))fail('这条补充已处理，不会重复发送。',409);
      // Queued for the next turn just as this one finished: the next turn is
      // now. A turn that failed or was stopped still leaves the choice open.
      const last=data.delivery==='next'&&!v.current&&store.latest(id);
      const due=last&&last.seq===data.seq&&last.body.state==='done';
      if(data.delivery&&!due&&(!v.current||v.current.seq!==data.seq||v.current.controller.signal.aborted))
        fail('这一轮已经结束，草稿还在',409);
      if(now&&steer(v.current)!=='now')fail('本轮暂不接受插话，草稿已保留。',409);
      const options={clientRequestId:key,prompt,question,selection,attachments,citation,interactive:true,retryOf};
      if(v.current){
        if(data.delivery!=='next'&&!now)fail('新一轮已经开始，请选择插话或排队。',409);
        const current=v.current;
        // Persist before writing. Neither a pipe write nor a queued command
        // means the provider has included the message in an actual request.
        const followup={id:key,text:question,at:Date.now(),seq:current.seq,mode:now?'now':'next',
          state:now?'sending':'queued',offset:current.body.text.length,selection,files:attachments,citation};
        storeFollowup(v,key,followup);
        if(!now)current.waiting.set(key,options);
        else if(!current.send(key,blocks)){
          storeFollowup(v,key,null);
          fail('本轮已停止接收补充，草稿已保留。',409);
        }
        display(id);
        return {item:info(id,v),followup};
      }
      submit(d,options);
      return history(id);
    }
    if(op==='rename'){
      const title=clean(data.title,96);
      if(!title)fail('请输入对话标题。');
      v.title=d.title=title;persist(d);changed(id);return info(id,v);
    }
    fail('不支持这项操作。');
  }
  function canMove(d){
    const v=managed.get(d.id);
    if(d.archived||v.current||v.returning||owner(d)||rounds.list().some(j=>
      j.active?.some(r=>r.to===d.id||r.from===d.id)))
      fail('请等这段对话的消息处理完再切换。',409);
  }
  // Transfer the single writer only when the user opens this exact CLI.
  // Never accept a command, cwd, login or model from the terminal button.
  async function terminal(id,open){
    const d=dialog(id);
    const current=owner(d);
    if(current)return {id:current};
    if(!d.thread)fail('请先发送一条消息，建立原生会话。',409);
    canMove(d);
    const spec=specFor(d);
    const record={provider:d.provider,id:d.thread,cwd:d.cwd,profileHome:spec.profileHome};
    const command=await providers.command(d.provider,d.thread,spec.env,spec.profileHome);
    const cursor=await providers.terminalLog(record);
    canMove(d);
    if(d.thread!==record.id||location(command.cwd)!==d.cwd)fail('原对话或项目已变化，请重新打开。',409);
    spec.args.push(...command.args);
    if(d.model)spec.args.push('--model',d.model);
    if(d.effort)spec.args.push('--effort',d.effort);
    const v=managed.get(id);
    v.returning=true;
    try{
      await release(id);
      return await open({...spec,cwd:d.cwd,origin:id,returnLog:{record,cursor},title:d.title});
    }finally{delete v.returning;changed(id)}
  }
  async function returnTerminal(view){
    if(!view.origin)return;
    const d=local.get(view.origin),v=managed.get(view.origin);
    const {record,cursor}=view.returnLog;
    v.returning=true;
    changed(d.id);
    try{
      let rows;
      try{
        const home=d.profileId?options.accounts[d.provider].historyHome(d.profileId,true):undefined;
        if(record.provider!==d.provider||record.id!==d.thread||record.cwd!==d.cwd||record.profileHome!==home||
            (view.profileId||'')!==(d.profileId||'')||view.nativeThread&&view.nativeThread!==d.thread)
          throw Error('这段对话的登录或项目变了，去原终端看看');
        rows=await providers.terminalLog(record,cursor,notice=>{d.notice=notice});
      }catch(e){
        d.notice='未能接回终端文字。'+(e.code?'请检查原登录和项目目录中的会话文件。':e.message);
        persist(d);
        return;
      }
      if(!rows.length)return;
      const now=Date.now();
      store.transaction(()=>{
        for(const {role,text} of rows)store.insert(d.id,null,now,{role,text,native:true});
        nativeUsage(d,rows.findLast(row=>row.role==='assistant'));
        d.updated=now;d.preview=clean(rows.at(-1).text,260);d.count=(d.count||0)+rows.length;
        d.unread=now;persist(d);
      });
    }finally{
      delete v.returning;
      changed(d.id);
      publish({dialog:d.id,finished:true});
    }
  }
  // Terminals say who they are within seconds of a start.
  for(const d of local.values())if(d.later)watchLater(d,15000);
  return {list,trees:worktrees.list,inactive,address,candidates,changed,display,action,createPeers,registerManaged,history,completedTurn,identity,fileIdentity,seedFiles,terminal,returnTerminal,portrait,close(){for(const timer of alarms.values())clearTimeout(timer);for(const id of [...preparing.keys()])release(id);agents.close()}};
};
