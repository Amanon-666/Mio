'use strict';
// Native conversations, terminals and managed Codex runs share one address book.
// Project members accept requests from the project. A new helper accepts
// requests from its creator in their group. A folder alone grants neither.
const {DatabaseSync}=require('node:sqlite');
const {randomUUID,createHash}=require('node:crypto');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const launch=require('../../shared/team-launch.cjs');
const providers=require('../../shared/providers.cjs');
const changes=require('./turn-changes.cjs');
const fail=(message,status=400)=>{throw Object.assign(Error(message),{status})};
const clean=(s,n)=>typeof s==='string'?s.replace(/[\p{Cc}]/gu,' ').trim().slice(0,n):'';
const modelId=s=>{
  if(s===undefined||s==='')return '';
  if(typeof s!=='string'||s.length>140||!/^[-\p{L}\d.:/()_+ \[\]]+$/u.test(s)||s[0]==='-')fail('模型名称无效。');
  return s;
};
const role=id=>id.split(':')[0];
const adapters={claude:require('./claude-chat.cjs'),agy:require('./agy-chat.cjs')};
const maxThoughtChars=24000,maxActivities=256;
// A long sequence of completed tools must not evict an unresolved helper.
function retainHelpers(rows,limit){
  if(rows.length<=limit)return;
  const old=rows.filter(h=>['done','failed','stopped'].includes(h.state)).sort((a,b)=>a.ended-b.ended);
  while(old.length>limit)rows.splice(rows.indexOf(old.shift()),1);
}
// Command strings may contain prompts and credentials. Only fixed labels or
// known executable names can enter the public phase and the activity list.
function toolLabel(action,source){
  if(action==='运行命令'){
    const [file,verb]=String(source||'').trimStart().split(/\s+/,2);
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
function resultNotice(body,at,seq){
  if(body.state==='done'&&body.text?.trim())return {state:'done',at,seq,answer:answerExcerpt(body.text)};
  if(['failed','interrupted'].includes(body.state))return {state:'failed',at,seq,reason:body.reason};
}
function location(cwd){
  if(!cwd||!path.isAbsolute(cwd)||cwd.includes('\0'))return '';
  const dir=fs.statSync(cwd,{throwIfNoEntry:false});
  return dir?.isDirectory()?fs.realpathSync(cwd):'';
}
function project(v){
  const cwd=location(v.cwd);
  return cwd&&cwd!==os.homedir()&&cwd!==path.parse(cwd).root?cwd:'';
}
const effortLevels=['low','medium','high','xhigh','max'];
const levelsFor=provider=>provider==='agy'?['none',...effortLevels]:effortLevels;
function envForChat(){
  // Do not forward the relay token, transport configuration or another
  // conversation's credential variables into the provider process.
  const env={};
  for(const key of ['HOME','PATH','SHELL','USER','LOGNAME','LANG','LC_ALL','LC_CTYPE','TERM','TMPDIR','TZ','SSH_AUTH_SOCK','NO_PROXY']){
    if(process.env[key]!==undefined)env[key]=process.env[key];
  }
  return env;
}

module.exports=function({root,options,clients,managed,rounds,publish,nativeOwner,ledger}){
  const file=path.join(root,'conversations.sqlite');
  fs.closeSync(fs.openSync(file,'a',0o600));
  const db=new DatabaseSync(file);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;");
  db.exec('CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, data TEXT NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS messages (seq INTEGER PRIMARY KEY, dialog TEXT, request TEXT, at INTEGER, body TEXT, UNIQUE(dialog,request));'+
    'CREATE TABLE IF NOT EXISTS followups (dialog TEXT, request TEXT, body TEXT, PRIMARY KEY(dialog,request));'+
    'CREATE TABLE IF NOT EXISTS turn_changes (seq INTEGER, idx INTEGER, data TEXT NOT NULL, PRIMARY KEY(seq,idx));'+
    'CREATE TABLE IF NOT EXISTS members (id TEXT PRIMARY KEY, project TEXT NOT NULL, data TEXT NOT NULL);');
  const saveThread=db.prepare('INSERT OR REPLACE INTO conversations VALUES (?,?)');
  const savePerson=db.prepare('INSERT OR REPLACE INTO members VALUES (?,?,?)');
  const hasMessage=db.prepare('SELECT seq FROM messages WHERE dialog=? AND request=?');
  const priorFollowup=db.prepare('SELECT 1 FROM followups WHERE dialog=? AND request=?');
  const saveFollowup=db.prepare('INSERT INTO followups VALUES (?,?,?) ON CONFLICT(dialog,request) DO UPDATE SET body=excluded.body');
  const visibleFollowups=db.prepare('SELECT body FROM followups WHERE dialog=? AND body IS NOT NULL ORDER BY rowid');
  const write=db.prepare('INSERT INTO messages(dialog,request,at,body) VALUES (?,?,?,?)');
  const update=db.prepare('UPDATE messages SET body=? WHERE seq=?');
  const changeRow=db.prepare('SELECT data FROM turn_changes WHERE seq=? AND idx=?');
  const saveChange=db.prepare('INSERT OR REPLACE INTO turn_changes VALUES (?,?,?)');
  const messageRow=db.prepare('SELECT body FROM messages WHERE dialog=? AND seq=?');
  const prefix=db.prepare('SELECT at,body FROM messages WHERE dialog=? AND seq<=? ORDER BY seq');
  const page=db.prepare('SELECT seq,at,body FROM messages WHERE dialog=? AND seq<? ORDER BY seq DESC LIMIT 41');
  const members=new Map(db.prepare('SELECT * FROM members').all().map(r=>[r.id,{...JSON.parse(r.data),project:r.project}]));
  const local=new Map();
  // One recent CLI description per login/configuration. Reusing the
  // pending lookup also covers opening the menu while a chat is loading.
  const catalogs=new Map();
  const catalogKey=({provider,profileId,configId})=>JSON.stringify([provider,profileId||'',configId||'']);
  function settings(data,source){
    const model=modelId(data.model),effort=data.effort??'';
    if(effort!==''&&!levelsFor(source.provider).includes(effort))fail('请选择可用的思考强度。');
    const rows=catalogs.get(catalogKey(source))?.models;
    if(effort&&rows){
      const selected=rows.find(row=>row.id===model)||rows.findLast(row=>row.resolvedModel===model);
      if(selected&&!selected.efforts.includes(effort))fail('所选模型不支持此思考强度，请重新选择。');
    }
    return {model,effort};
  }
  const hub=id=>managed.get(id)||clients.get(id);
  const persist=d=>saveThread.run(d.id,JSON.stringify(d));
  const seal=(id,v)=>{
    // Only a real continuation can inherit a membership. In particular a
    // recycled terminal number and a new account never identify a person.
    if(!v)return id;
    if(v.managedIdentity)return v.managedIdentity;
    if(v.dialog)return v.dialog.id;
    if(v.origin)return v.origin;
    const thread=v.nativeThread||v.thread||v.sessionId;
    if(!thread)return id;
    return [role(id),id.split(':')[1],v.profileId||'',thread].join(':');
  };
  function memberKey(id,v){
    const key=seal(id,v);
    if(members.has(key)||v.managedIdentity)return key;
    if(members.has(id))return id;
    // Opening a pinned native thread as a dialog keeps its project contact.
    // Do not inherit from a fork source or an excerpt carried to a new chat.
    const d=v.dialog||local.get(v.origin);
    return d?.thread?seal(d.id,{thread:d.thread,profileId:d.profileId}):key;
  }
  function identity(id,v=hub(id)){
    if(!v)return;
    const person=members.get(memberKey(id,v));
    if(person&&person.project===project(v))return person;
  }
  function fileIdentity(id){
    const v=hub(id);
    if(!v)return;
    const [provider,host]=id.split(':'),person=identity(id,v);
    const name=person?.name||({claude:'Claude Code',agy:'Antigravity',codex:'Codex'})[provider];
    if(name&&host)return {key:seal(id,v),host,cwd:v.cwd,name,avatar:person?.avatar,project:project(v)};
  }
  // Called once when the file panel first opens. Select metadata only;
  // historical changes do not establish the file's current version.
  function seedFiles(){
    const rows=db.prepare(`SELECT c.seq,c.idx,m.dialog,
      json_extract(c.data,'$.path') AS file,json_type(c.data,'$.before')='null' AS created,
      coalesce(json_extract(c.data,'$.receipt.at'),m.at) AS at,
      json_extract(c.data,'$.receipt.source') AS source
      FROM turn_changes c JOIN messages m ON m.seq=c.seq
      WHERE json_extract(c.data,'$.unsafe')=0`).iterate();
    for(const row of rows){
      const d=local.get(row.dialog);
      if(!d)continue;
      ledger.note({actor:d.id,host:'mac',cwd:d.cwd,path:path.resolve(d.cwd,row.file),
        act:row.created?'create':'edit',at:row.at,source:row.source||'chat:'+row.seq+':change:'+row.idx,seed:true});
    }
  }
  function annotate(id,v){
    const person=identity(id,v);
    v.alias=person?.name||'';
    v.position=person?.position||'';
    v.description=person?.description||'';
  }
  function exposed(id,v=hub(id)){
    if(!v||v.returning||v.isLive&&!v.isLive()||v.dialog?.archived||v.dialog?.fork)return false;
    if(id.split(':')[1]!=='mac'||v.locked||owner(v.dialog))return false;
    return true;
  }
  // The inviter is a private link on this membership, not a project-wide
  // contact. Resolve it again on use so a recycled window can't inherit it.
  function inviter(person){
    const ref=person?.invitation;
    if(!ref)return;
    const source=hub(ref.id);
    if(exposed(ref.id,source)&&project(source)===person.project&&seal(ref.id,source)===ref.owner)return ref.id;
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
      if(key===id||!exposed(key,v))continue;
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
      updated:d?.updated||v.started,created:d?.created,profileName:d?.profileName||v.profileName,configName:d?.configName||v.configName,
      preview:d?.preview,count:d?.count,userTurn:d?.userTurn,userResult:d?.userResult,
      state:v.locked?'locked':state,reason:status?.reason||d?.reason||'',pending:active?.ask,
      progress,progressKind,lastActivityAt:active?.body.activityAt,herdr:v.herdr,
      started:active?.at,progressAt:active?.ask?.at||phase?.at,contact:person?.contact,alias:person?.name,
      position:person?.position,description:person?.description,avatar:person?.avatar,
      pinned:!!person,invitedBy:inviter(person),archived:d?.archived,trashed:!!d?.trashed,available:exposed(id,v),native:owner(d),unread:d?.unread,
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
  // A closed member keeps its name and portrait, but no sending address.
  // Do not grant a replacement process access based on a recycled ID.
  function inactive(){
    const online=new Set();
    for(const [key,v] of [...managed,...clients]){
      const row=identity(key,v);
      if(row)online.add(row);
    }
    return [...members.values()].filter(m=>!online.has(m)&&m.contact).map(({image,invitation,...contact})=>contact);
  }
  // A fresh, pinned CLI initially has only Mio's random window ID. Move
  // that contact to the verified native thread once the CLI accepts work.
  function bindMember(id,v){
    if(!v.fresh||!v.nativeThread||!v.sessionId||v.origin||v.conversation)return;
    const key=seal(id,v);
    const temporary=seal(id,{sessionId:v.sessionId,profileId:v.profileId});
    if(!v.filesBound){
      ledger.bind({id,before:temporary,after:key});
      v.filesBound=true;
    }
    if(members.has(key))return;
    const person=members.get(temporary);
    if(!person||person.thread||person.project!==project(v))return;
    const bound={...person,thread:v.nativeThread};
    db.prepare('UPDATE members SET id=?,data=? WHERE id=?').run(key,JSON.stringify(bound),temporary);
    members.delete(temporary);
    members.set(key,bound);
  }
  function display(id){
    const v=hub(id);
    if(v?.dialog)v.revision=Math.max(Date.now(),(v.revision||0)+1);
    if(v?.dialog&&v.current)v.current.measurement=false;
    publish({person:v?info(id,v):{id,removed:true}});
  }
  function changed(id){
    const v=hub(id);
    if(v){bindMember(id,v);annotate(id,v)}
    display(id);
    rounds.activity(id);
  }
  function registerManaged(runtime){
    const {key,window}=runtime;
    if(clients.has(key)||managed.has(key))return null;
    const v={...runtime,conversation:true,teamReady:true,started:Date.now(),proof:launch.proof(root,window)};
    managed.set(key,v);changed(key);
    return ()=>{
      if(managed.get(key)!==v)return;
      clearTimeout(v.check);rounds.closed(key);managed.delete(key);
      changed(key);
    };
  }
  // The UI supplies a cropped PNG, never the user's original image or a
  // path. Its content address doubles as the same-project uniqueness key.
  function portrait(id){
    const match=[...members.values()].find(m=>m.image&&m.avatar===id);
    if(!match)fail('未找到该头像。',404);
    return Buffer.from(match.image,'base64');
  }
  function picture(avatar,image,prior){
    if(image){
      if(typeof image!=='string'||image.length>160000)fail('请选择一张小一些的图片。');
      const png=Buffer.from(image,'base64');
      if(png.length<33||png.toString('hex',0,8)!=='89504e470d0a1a0a'||
        png.toString('ascii',12,16)!=='IHDR'||png.readUInt32BE(16)!==160||png.readUInt32BE(20)!==160)
        fail('请重新选择一张图片。');
      return {avatar:'local-'+createHash('sha256').update(png).digest('hex'),image:png.toString('base64')};
    }
    if(prior?.image&&prior.avatar===avatar)return {avatar,image:prior.image};
    if(avatar&&!/^[a-z]{1,24}$/.test(avatar))fail('该头像已变化，请重新选择。',409);
    return {avatar:avatar||''};
  }
  function membership({id,pinned,name,avatar,position,description,image,invitedBy}){
    const v=hub(id);
    if(!v)fail('这段对话已离线。',409);
    const scope=project(v);
    if(pinned&&(!exposed(id,v)||!scope))fail(v.dialog?.fork?'请先在分支里发送第一条消息，再添加成员。':
      '请先打开一个具体的本机项目。主目录和磁盘根目录不能用作项目。');
    const prior=identity(id,v);
    const strong=prior?memberKey(id,v):seal(id,v);
    let invitation=prior?.invitation;
    if(pinned&&invitedBy!==undefined){
      const source=hub(invitedBy);
      if(!exposed(invitedBy,source)||project(source)!==scope||seal(invitedBy,source)===strong)
        fail('邀请对话已变化，请从同一项目重新选择。');
      invitation={id:invitedBy,owner:seal(invitedBy,source)};
    }
    const person={invitation,name:clean(name,36),position:clean(position??prior?.position,13),
      description:clean(description,120),...picture(avatar,image,prior),project:scope,
      contact:prior?.contact||randomUUID(),provider:role(id),sessionId:v.sessionId,thread:v.nativeThread||v.thread,
      kind:v.conversation?'managed':'terminal'};
    if(pinned){
      if(!person.name||/[@\n]/.test(person.name))fail('请填写方便称呼的成员名。');
      if(person.position.length>12)fail('定位最多 12 个字。');
      for(const [key,m] of members){
        if(key===id||key===strong||m.project!==scope)continue;
        if(m.name.toLowerCase()===person.name.toLowerCase())fail('项目里已有同名成员。');
        if(person.avatar&&person.avatar===m.avatar)fail('项目里已经有人使用这个头像。');
      }
    }
    for(const k of new Set([strong,id])){
      db.prepare('DELETE FROM members WHERE id=?').run(k);members.delete(k);
    }
    if(pinned){
      savePerson.run(strong,scope,JSON.stringify(person));members.set(strong,person);
    }
    annotate(id,v);
    rounds.reconcile(candidates);changed(id);
    if(v.origin)changed(v.origin);
    return info(id,v);
  }
  function specFor(d){
    // Only the persisted object can use a login or file removed from new chats.
    const provider=d.provider,bound=local.get(d.id)===d;
    const spec=d.profileId?options.accounts[provider].savedCommand(d.profileId,bound):
      {file:providers.executable(provider),args:[],env:envForChat()};
    if(!spec.file)fail('本机没有安装对应的 CLI。',409);
    if(d.configId)options.savedSettings(provider,spec,d.configId,bound);
    if(provider==='agy'&&d.configId)fail('当前 Antigravity 图形对话只支持原生设置。自选配置请用终端。');
    spec.env.DUAL_STUDIO_STATE=root;
    return spec;
  }
  function register(d){
    const followups=new Map();
    for(const row of visibleFollowups.all(d.id)){
      const f=JSON.parse(row.body);
      followups.set(f.id,f);
    }
    const v={dialog:d,conversation:true,teamReady:true,cwd:d.cwd,thread:d.thread,title:d.title,
      followups,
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
  for(const row of db.prepare('SELECT data FROM conversations').all()){
    const d=JSON.parse(row.data);
    if(d.userTurn===undefined){
      // Existing conversations stored the user and assistant as adjacent rows.
      // Backfill only the latest identifiable user-facing turn, never a task prompt.
      const recent=page.all(d.id,Number.MAX_SAFE_INTEGER).map(r=>({...JSON.parse(r.body),at:r.at}));
      const input=recent.find(m=>m.role==='user'&&!m.original&&!m.native);
      const prior=input?.wake?recent.find(m=>m.role==='user'&&!m.wake&&!m.original&&!m.native):input;
      d.userTurn=!!(prior&&(prior.userFacing??userFacing(prior)));
      const reply=recent[0];
      if(d.unread&&d.userTurn&&reply?.role==='assistant')d.userResult=resultNotice(reply,d.updated);
      persist(d);
    }
    if(['thinking','working','approval'].includes(d.state)){
      d.state='interrupted';d.reason='服务已重启，请核对上次结果。没有重复发送。';
      if(d.userTurn){
        d.unread=true;d.userResult=resultNotice(d,Date.now());d.updated=d.userResult.at;
      }
      const m=page.get(d.id,Number.MAX_SAFE_INTEGER);
      if(m){
        const body=JSON.parse(m.body);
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
          update.run(JSON.stringify({...body,state:d.state,reason:d.reason}),m.seq);
        }
      }
      persist(d);
    }
    register(d);
  }
  function messageView(row){
    const {forkAt,...body}=JSON.parse(row.body);
    return {seq:row.seq,at:row.at,...body,...(forkAt&&{forkPoint:true})};
  }
  function history(id,before){
    const d=local.get(id);
    if(!d)fail('找不到这段对话。',404);
    const rows=page.all(id,before||Number.MAX_SAFE_INTEGER);
    const more=rows.length>40;
    const v=managed.get(id),active=v.current;
    const messages=rows.slice(0,40).reverse().map(messageView);
    if(active&&messages.at(-1)?.seq===active.seq)messages[messages.length-1]={seq:active.seq,at:active.at,...active.body};
    // Older Mio records have the completed turn's usage only on the reply.
    const last=messages.at(-1);
    if(!before&&!d.metrics&&d.provider==='claude'&&last?.role==='assistant'&&last.state==='done'&&last.usage){
      const {input,output}=last.usage;
      if(Number.isSafeInteger(input)&&Number.isSafeInteger(output)){
        d.metrics={scope:'turn',phase:'done',input,output};
        if(Number.isSafeInteger(last.elapsed))
          Object.assign(d.metrics,{startedAt:last.at,at:last.at+last.elapsed,elapsedMs:last.elapsed});
      }
    }
    return {item:info(id,v),messages,more,before:d.before,notice:d.notice};
  }
  function insert(id,request,at,body){
    return Number(write.run(id,request,at,JSON.stringify(body)).lastInsertRowid);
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
      if(!file.startsWith(base)||!fs.statSync(file).isFile())fail('仅可附上本项目已上传的文件。');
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
    const dir=typeof cwd==='string'&&location(cwd);
    if(!dir)fail('这台电脑找不到项目目录。');
    const d={id:provider+':mac:'+randomUUID(),provider,cwd:dir,title:clean(title,100)||'新对话',
      created:Date.now(),updated:Date.now(),state:'idle',userTurn:false,profileId,configId,thread,source,copyOf,before,notice,fork,historyThread,...settings(params,{provider,profileId,configId})};
    const spec=branchSpec||specFor(d);
    if(nativePage)nativeUsage(d,nativePage);
    d.profileName=spec.profileName;d.configName=spec.configName;
    return d;
  }
  function saveDialogs(dialogs,messages=[]){
    db.exec('BEGIN');
    try{
      // Only a single resume or fork can import a transcript.
      const [d]=dialogs;
      for(const m of messages){
        const {role,text,files,citation,followups,forkAt}=m;
        insert(d.id,null,m.at||d.updated,{role,text,files,citation,original:true,forkAt,
          followups:followups?.map(({text,files,citation,offset})=>({text,files,citation,offset}))});
      }
      for(const dialog of dialogs)persist(dialog);
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e}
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
    const dialogs=[],codex=[];
    // Validate the entire batch before launching any worker. Only AGY can
    // inherit this login. The other providers use their local defaults.
    for(const item of items){
      const {provider,title}=item;
      item.model=modelId(item.model);
      if(provider==='codex'){codex.push(item);continue}
      const same=provider==='agy';
      const model=item.model||(same?source.model:'');
      const effort=item.effort??(same&&model===source.model?source.effort:'');
      const d=newDialog({provider,cwd,title,model,effort,
        ...(same&&{profileId:source.profileId,configId:source.configId})});
      dialogs.push({...d,createdBy:id,createdFor:team});
      item.id=d.id;item.model=d.model;
    }
    const failed=[];
    if(codex.length){
      const mio=require('./models.cjs');
      let catalog;
      try{catalog=await mio.catalog('',process.env.MIO_LOCAL_ONLY==='1')}
      catch{fail(process.env.MIO_LOCAL_ONLY==='1'?'本机 Codex CLI 暂不可用。':'无法读取当前 Mio 模型，请检查本机账号和连接。',409)}
      if(catalog.loginNeeded)fail('请先在终端运行 mio login 登录工作台的 Codex。',409);
      const models=catalog.models.filter(m=>m.visible);
      for(const item of codex){
        const requested=item.model||catalog.defaultModel;
        let match=models.find(m=>m.id===requested);
        if(!match&&requested){
          const alias=requested.toLowerCase();
          const matches=models.filter(m=>m.displayName?.toLowerCase()===alias||m.id.toLowerCase().split('-').at(-1)===alias);
          if(matches.length===1)match=matches[0];
        }
        if(!match)fail('没有唯一可用的 Codex 模型「'+requested+'」。请选择 '+models.map(m=>m.id).join('、')+'。');
        if(item.effort&&match.reasoningLevels&&!match.reasoningLevels.includes(item.effort))
          fail(match.id+' 不支持该思考强度，请选择 '+match.reasoningLevels.join('、')+'。');
        item.model=match.id;
      }
      if(!exposed(id,v)||project(v)!==cwd)fail('当前项目已变化，请重新选择。',409);
      reserve();
      const results=await Promise.allSettled(codex.map(({title,model,effort})=>mio.launchPeer({
        cwd,label:title,model,effort,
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
  async function resume(provider,thread){
    if(!Object.hasOwn(adapters,provider))fail('请在原对话中继续。');
    const prior=[...local.values()].find(d=>d.provider===provider&&!d.profileId&&d.thread===thread);
    if(prior){
      if(prior.trashed)fail('这段对话已移到「最近删除」，请先在那里恢复。',409);
      if(prior.archived){prior.archived=false;persist(prior);changed(prior.id)}
      return info(prior.id,managed.get(prior.id));
    }
    const item=await providers.detail(provider,thread);
    if(!item.canResume)fail(item.resumeReason||'原对话正在使用中。',409);
    if(nativeOwner(provider,thread))fail('请先在原终端中完成当前工作。',409);
    return create({provider,cwd:item.cwd,thread,title:item.title,messages:item.messages,source:item.source,copyOf:item.copyOf,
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
  function* branchMessages(id,through){
    for(const row of prefix.iterate(id,through))yield {at:row.at,...JSON.parse(row.body)};
  }
  async function branch({id,seq,provider,thread}){
    const d=id?dialog(id):[...local.values()].find(x=>x.provider==='claude'&&!x.profileId&&x.thread===thread);
    if(d?.trashed)fail('请先从「最近删除」恢复原对话。',409);
    if(id){
      provider=d.provider;thread=d.thread;
    }
    if(provider!=='claude'||!thread)fail('这段对话暂时无法原生分支。',409);
    const native=d||providers.lookup(provider,thread).item;
    const cwd=location(native.cwd);
    const {profileId,configId,title,model,effort}=native;
    const spec=specFor(native),{profileHome}=spec;
    const src=forkSource({cwd,profileId},thread,profileHome);
    let at,messages,before,source,historyThread,nativePage;
    if(id){
      const row=seq===undefined?page.get(id,Number.MAX_SAFE_INTEGER):
        Number.isSafeInteger(seq)&&messageRow.get(id,seq);
      const reply=row&&JSON.parse(row.body);
      if(reply?.role==='assistant'&&(reply.state==='done'||reply.original)&&reply.forkAt){
        at=reply.forkAt;
        messages=branchMessages(id,seq??row.seq);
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
      if(!profileHome){source=src.item.source;historyThread=thread;before=nativePage.before}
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
    // A null row keeps a cancelled request from coming back on an HTTP retry.
    saveFollowup.run(v.dialog.id,id,value?JSON.stringify(value):null);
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
    if(hasMessage.get(d.id,id))fail('这条消息已接收，不会重复发送。',409);
    const spec=specFor(d);
    if(d.fork){
      if(!options.interactive)fail('请先在分支里发送第一条消息。',409);
      forkSource(d,d.fork.source,spec.profileHome);
    }
    if(d.thread&&providers.active(d.provider,d.thread,spec.profileHome))
      fail('原对话正在其他地方使用。等它空闲后再发，草稿会留在这里。',409);
    const controller=new AbortController();
    const at=Date.now();
    const question=options.wake?'收到新的答复，继续处理':options.question||options.prompt;
    const body={role:'assistant',text:'',state:'running',activities:[],
      activityPhase:{kind:'status',at,text:'等待响应'},activityVersion:0,thoughtMs:0,operationCount:0};
    const personal=userFacing(options);
    const context={from:options.from,group:options.group,no:options.no,wake:options.wake,direct:options.direct,userFacing:personal,citation:options.citation};
    const window='mac:'+randomUUID();
    const proof=launch.proof(root,window);
    if(options.selection){
      if(options.selection.model!==d.model){delete d.modelLabel;delete d.context}
      Object.assign(d,options.selection);
    }
    if(d.title==='新对话')d.title=clean(question,54)||d.title;
    // Delegated results return to the requester. Keep a personal unread
    // reply intact, but don't badge every successful intermediate step.
    const delegated=!personal;
    for(const h of d.helpers||[])if(h.state==='working')h.state='unknown';
    delete d.metrics;
    Object.assign(d,{state:'working',updated:at,reason:'',userTurn:personal,unread:delegated&&!!d.unread});
    if(personal)delete d.userResult;
    // Promote a queued prompt and retire its queue entry in one commit.
    const retired=[...v.followups.values()].filter(f=>f.state==='accepted'||f.id===id&&waiting.has(id));
    let seq;
    db.exec('BEGIN');
    try{
      insert(d.id,id,at,{role:'user',text:question,...context,files:options.attachments});
      seq=insert(d.id,null,at,body);
      for(const f of retired)saveFollowup.run(d.id,f.id,null);
      persist(d);
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error}
    waiting.delete(id);
    for(const f of retired)v.followups.delete(f.id);
    Object.assign(v,{current:{at,seq,body,controller,waiting},title:d.title,window,proof});
    spec.env.MIO_TEAM_WINDOW=window;
    if(d.provider==='agy'&&!d.createdBy)spec.env.MIO_TEAM_CREATE='1';
    changed(d.id);
    options.progress?.('submitted');
    return run(d,v,spec,options,question);
  }
  async function run(d,v,spec,request,question){
    const {current}=v;
    const {body,seq,controller}=current;
    const signal=request.signal?AbortSignal.any([controller.signal,request.signal]):controller.signal;
    let received=false,unsent='',frame,checkpoint,thoughtChars=0,sentActivityVersion=0;
    const activityPatches=new Map(),operations=new Map();
    let planIndex;
    function flush(){
      clearTimeout(frame);frame=null;
      const event={dialog:d.id,seq};
      if(unsent){
        event.delta=unsent;event.length=body.text.length;unsent='';
      }
      if(sentActivityVersion!==body.activityVersion){
        event.activity={from:sentActivityVersion,version:body.activityVersion,phase:body.activityPhase||null,
          thoughtMs:body.thoughtMs,thoughtTokens:body.thoughtTokens,operationCount:body.operationCount,omitted:!!body.activityOmitted,
          patches:[...activityPatches.values()]};
        sentActivityVersion=body.activityVersion;activityPatches.clear();
      }
      if(event.delta||event.activity)publish(event);
      if(current.measurement&&body.state==='running')display(d.id);
    }
    function measurement(){
      current.measurement=true;
      if(!frame)frame=setTimeout(flush,32);
    }
    function savePartial(){
      if(!checkpoint)checkpoint=setTimeout(()=>{
        checkpoint=null;update.run(JSON.stringify(body),seq);
      },1500);
    }
    // Provider input only. Checkpoints, timers and permission responses are local.
    function observed(){body.activityAt=Date.now()}
    function activityChanged(){
      body.activityVersion++;
      if(!frame)frame=setTimeout(flush,32);
      savePartial();
    }
    function patchActivity(index,append='',replace=false){
      const row=body.activities[index];
      const patch=activityPatches.get(index)||{index,kind:row.kind,at:row.at,append:''};
      if(replace)patch.replace=row.text;
      else patch.append+=append;
      patch.length=row.text.length;
      for(const field of ['offset','elapsed','action','status','detail','entries'])
        if(row[field]!==undefined)patch[field]=row[field];
      if(row.omitted)patch.omitted=true;
      activityPatches.set(index,patch);activityChanged();
    }
    function omitActivity(){
      if(!body.activityOmitted){body.activityOmitted=true;activityChanged()}
    }
    function addActivity(kind,text,at,details){
      if(body.activities.length>=maxActivities){omitActivity();return}
      const index=body.activities.push({kind,text,at,offset:body.text.length,...details})-1;
      patchActivity(index,text);
      return index;
    }
    // Parallel tools finish in arbitrary order. Match by the original call,
    // never by the last visible label (several reads may have the same name).
    function toolResult(e){
      const index=operations.get(e.tool);
      const row=body.activities[index];
      if(!row)return;
      if(e.label)row.text=clean(e.label,200);
      if(e.status){
        row.status=e.status;
        row.elapsed=Math.max(0,Date.now()-row.at);
        operations.delete(e.tool);
      }
      if(e.detail)row.detail=clean(e.detail,180);
      patchActivity(index,'',!!e.label);
    }
    function plan(entries){
      const steps=entries.slice(0,60).map(({content,status})=>({content:clean(content,300),status}));
      if(planIndex===undefined){
        if(steps.length)planIndex=addActivity('plan','工作计划',Date.now(),{entries:steps});
      }else{
        body.activities[planIndex].entries=steps;
        patchActivity(planIndex);
      }
      if(entries.length>steps.length)omitActivity();
    }
    function closeThought(at){
      const phase=body.activityPhase;
      if(phase?.kind!=='thought')return;
      const elapsed=Math.max(0,at-phase.at);
      body.thoughtMs+=elapsed;
      if(phase.index!==undefined){
        body.activities[phase.index].elapsed=elapsed;
        patchActivity(phase.index);
      }
    }
    function projectPhase(){
      d.state=current.ask?'approval':body.activityPhase.kind==='thought'?'thinking':'working';
      changed(d.id);
    }
    function setPhase(kind,text,force=false,details){
      const prior=body.activityPhase;
      if(!force&&prior?.kind===kind&&prior.text===text)return false;
      const at=Date.now();
      closeThought(at);
      body.activityPhase=kind?{kind,at,text,...details}:null;
      if(kind==='thought')body.activityPhase.index=addActivity('thought','',at);
      activityChanged();
      if(kind&&(!current.ask||kind==='approval'))projectPhase();
      return true;
    }
    function thought(text){
      setPhase('thought');
      if(typeof text!=='string'||!text)return;
      const index=body.activityPhase.index;
      if(index===undefined){omitActivity();return}
      const row=body.activities[index];
      let append=text.slice(0,Math.max(0,maxThoughtChars-thoughtChars));
      if(append.length<text.length&&/[\uD800-\uDBFF]$/.test(append))append=append.slice(0,-1);
      if(append){row.text+=append;thoughtChars+=append.length;patchActivity(index,append)}
      if(append.length<text.length&&!row.omitted){
        row.omitted=true;patchActivity(index);omitActivity();
      }
    }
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
      db.exec('BEGIN');
      try{
        saveChange.run(seq,value.idx,JSON.stringify(value));
        update.run(JSON.stringify(body),seq);
        db.exec('COMMIT');
      }catch(error){db.exec('ROLLBACK');throw error}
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
          db.exec('BEGIN');
          try{
            update.run(JSON.stringify(body),seq);
            saveFollowup.run(d.id,e.id,JSON.stringify(value));
            db.exec('COMMIT');
          }catch(error){db.exec('ROLLBACK');throw error}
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
        if(e.model){
          if(d.context?.model!==e.model)delete d.context;
          v.model=d.modelLabel=e.model;request.onModel?.(e.model);
        }
        persist(d);changed(d.id);
      }
      if(e.type==='retry'){
        setPhase('retry',e.text,true,e.details);
      }
      if(e.type==='started'){
        accept();
        setPhase('status','等待回复');
      }
      if(e.type==='thought'){
        accept();thought(e.text);
      }
      if(e.type==='thought-end'&&body.activityPhase?.kind==='thought')setPhase('status','等待回复');
      if(e.type==='tool-end'&&body.activityPhase?.kind==='tool')
        setPhase(e.text?'tool':'status',e.text||'等待回复');
      if(e.type==='reply'||e.type==='delta'&&e.text){
        accept();
        setPhase('reply');
        if(e.text){
          body.text+=e.text;unsent+=e.text;
          if(!frame)frame=setTimeout(flush,32);
          savePartial();
        }
      }
      if(e.type==='plan'){accept();plan(e.entries)}
      if(e.type==='tool-result')toolResult(e);
      if(e.type==='tool-phase'){
        if(e.tool)toolResult({tool:e.tool,label:e.text});
        accept();
        setPhase('tool',e.text);
      }
      if(e.type==='progress'){
        const text=clean(e.text,200);
        const kind=e.operation?'tool':'status';
        if(e.operation)accept();
        if(!text||!setPhase(kind,text,!!e.operation))return;
        if(e.operation)body.operationCount++;
        const index=addActivity(kind,text,body.activityPhase.at,e.tool?{action:e.action,status:'running'}:undefined);
        if(e.tool&&index!==undefined)operations.set(e.tool,index);
      }
      if(e.type==='change')record(e);
      if(e.type==='read'&&typeof e.path==='string'&&e.path)
        ledger.note({...actor,path:path.resolve(d.cwd,e.path),act:'read',at:Date.now(),source:turn+'read:'+e.tool});
      if(e.type==='usage'){
        const {input,cached,output}=e;
        if(e.thoughtTokens>0&&body.thoughtTokens!==e.thoughtTokens){
          body.thoughtTokens=e.thoughtTokens;activityChanged();
        }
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
      }
    }
    async function ask({label,detail,change,questions}){
      // Parallel ACP calls can request permission together. Do not replace
      // a prompt that is still on screen or answer two with one click.
      while(current.prompt)await current.prompt;
      if(v.current!==current)return false;
      signal.throwIfAborted();accept();
      const {promise,resolve}=Promise.withResolvers();
      const id=randomUUID(),dismiss=()=>resolve(false);
      const prior=body.activityPhase;
      current.ask={id,label,detail,change,questions,at:Date.now()};
      current.answer=resolve;current.prompt=promise;
      setPhase('approval');
      signal.addEventListener('abort',dismiss,{once:true});
      try{return await promise}
      finally{
        signal.removeEventListener('abort',dismiss);
        if(current.ask?.id===id){
          delete current.ask;delete current.answer;delete current.prompt;
          if(v.current===current){
            if(body.activityPhase?.kind!=='approval')projectPhase();
            else if(prior?.kind==='tool')setPhase('tool',prior.text);
            else setPhase('status','等待回复');
          }
        }
      }
    }
    try{
      const result=await adapters[d.provider]({spec,cwd:d.cwd,window:v.window,sessionId:d.thread,fork:d.fork,
        model:d.model,effort:d.effort,fullAccess:launch.fullAccess(),text:request.prompt,
        attachments:request.attachments,priorHelpers:d.helpers,signal,emit,ask,observed,toolLabel});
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
      // Keep the streamed transcript and its offsets. Only the conclusions
      // travel back to the requesting agent.
      if(unsent)flush();
      d.state='idle';body.state='done';
      return result.text;
    }catch(e){
      d.state=signal.aborted?'stopped':'failed';
      d.reason=signal.aborted?'已停止':e.code==='ENOENT'?'找不到命令行程序或项目目录。':clean(e.message,360);
      body.state=d.state;body.reason=d.reason;
      throw Object.assign(Error(d.reason),{status:409});
    }finally{
      current.answer?.(false);
      for(const tool of operations.keys())toolResult({tool,status:signal.aborted?'stopped':'unknown'});
      setPhase(null);flush();clearTimeout(checkpoint);delete body.activityPhase;delete body.activityAt;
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
      if(d.userTurn||body.state!=='done')d.unread=true;
      if(d.userTurn)d.userResult=resultNotice(body,d.updated,seq);
      d.preview=clean(question+' '+body.text,260);d.count=(d.count||0)+2;
      update.run(JSON.stringify(body),seq);persist(d);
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
  async function action(data){
    const {op,id,provider}=data;
    if(op==='new'){
      return create({provider,cwd:data.cwd,title:data.title,profileId:data.profileId,configId:data.configId,
        model:data.model,effort:data.effort});
    }
    if(op==='resume')return resume(provider,data.thread);
    if(op==='fork')return branch(data);
    if(op==='member')return membership(data);
    if(op==='forget'){
      const person=inactive().find(m=>m.contact===data.contact);
      if(!person)fail('此成员已重新连接或已移除。请重新打开成员列表。',409);
      const [key]=[...members].find(([,m])=>m.contact===person.contact);
      db.prepare('DELETE FROM members WHERE id=?').run(key);
      members.delete(key);
      publish({contacts:true});
      return {ok:true};
    }
    if(op==='models'){
      const source=id?dialog(id):data;
      if(provider!==source.provider)fail('助手已切换，请重新选择模型。',409);
      if(provider==='codex'){
        const {models,defaultModel,defaultEffort,loginNeeded}=await require('./models.cjs').catalog('',data.refresh===true,data.mioSourceId);
        return {appliedModel:defaultModel,appliedEffort:defaultEffort,loginNeeded,models:models.filter(m=>m.visible).map(m=>({
          id:m.id,name:m.displayName||m.id,resolvedModel:m.id,efforts:m.reasoningLevels||[],defaultEffort:m.defaultReasoningEffort}))};
      }
      if(!Object.hasOwn(adapters,provider))fail('此助手不支持读取模型。');
      const key=catalogKey(source);
      const model=provider==='claude'?modelId(data.model??source.model):'';
      const cwd=provider==='claude'&&typeof source.cwd==='string'?location(source.cwd):'';
      const spec=specFor(source);
      const cached=catalogs.get(key);
      if(cached&&cached.model===model&&cached.cwd===cwd&&cached.expires>Date.now())return cached.result;
      const entry={model,cwd,expires:Date.now()+60000};
      entry.result=adapters[provider].models(spec,model,cwd).then(result=>{
        const rows=provider==='claude'?result.models:result;
        const levels=levelsFor(provider);
        entry.models=rows.map(row=>({...row,efforts:levels.filter(level=>row.efforts.includes(level))}));
        return {models:entry.models,appliedModel:result.appliedModel,
          appliedEffort:levels.includes(result.appliedEffort)?result.appliedEffort:undefined};
      });
      catalogs.set(key,entry);
      entry.result.catch(()=>{if(catalogs.get(key)===entry)catalogs.delete(key)});
      return entry.result;
    }
    if(op==='direct'&&data.files?.length)fail('直接发给成员时只支持文字，附件可在对方的对话中发送。');
    if(op==='direct'){
      const task=checkMessage(data.text);
      if(!Array.isArray(data.to)||!Array.isArray(data.contacts)||data.contacts.length!==data.to.length||
          data.to.some((k,i)=>!data.contacts[i]||identity(k)?.contact!==data.contacts[i]))
        fail('收件人已变化，请移除后重新选择。',409);
      const result=rounds.direct(id,{to:data.to,task},candidates(id));
      const d=local.get(id);
      if(d){
        if(d.title==='新对话')d.title=clean(task,54);
        d.updated=Date.now();d.preview=clean(task,260);
        managed.get(id).title=d.title;
        persist(d);changed(id);
      }
      return result;
    }
    if(op==='older'){
      const x=id?dialog(id):data;
      if(id&&(!x.source||x.profileId))fail('这条记录没有更早的原会话。');
      if(id&&x.historyThread&&(!x.before||!Number.isSafeInteger(data.before)||data.before>x.before))
        fail('请从当前分支的起点向前查看。');
      const thread=id&&x.historyThread?x.historyThread:x.thread;
      return providers.history(x.provider,thread,{cwd:x.cwd,source:x.source,before:data.before});
    }
    if(op==='archive'||op==='trash'){
      const d=local.get(id),v=managed.get(id);
      if(!d||d.trashed||d.archived&&op==='archive')fail('这段对话当前不可用。',409);
      if(members.has(id)||identity(id,v))fail('请先将这段对话移出项目成员，再归档或删除。',409);
      if(v.current||v.returning||owner(d))fail('请先结束当前回复或退出原生终端。',409);
      if([...v.followups.values()].some(f=>['queued','sending','pending','unknown'].includes(f.state)))
        fail('还有待发送或未确认的补充，请先取回或核对。',409);
      if(rounds.list().some(j=>{
        if(j.active?.some(r=>r.to===id||r.from===id)||j.deliveryIssues?.some(r=>r.owner===id))return true;
        if(j.flow?.phase==='running'&&j.flow.steps?.[id])return true;
        // A finished request may still be waiting for the batched return to its caller.
        return j.phase!=='stopped'&&j.ids.includes(id)&&(j.draftTo===id||
          j.last?.from===id&&!j.last.direct&&j.last.state==='done'&&!j.last.returnedAt);
      }))
        fail('还有任务或答复待送达，请等任务结束或先处理未送达的消息。',409);
      if(!d.archived)rounds.closed(id);
      d.archived=true;d.trashed=op==='trash';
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
    if(op==='changes'){
      const v=hub(id);
      const cwd=id?.split(':')[1]==='mac'&&v&&project(v);
      if(!cwd||v.dialog?.archived)fail('请先打开一个具体的本机项目。');
      return require('./changes.cjs')(cwd,data);
    }
    if(op==='details')return history(id,data.before);
    const d=dialog(id),v=managed.get(id);
    if(['turn-change','undo-change','redo-change'].includes(op)){
      if(!Number.isSafeInteger(data.seq)||!Number.isSafeInteger(data.idx)||data.idx<0)fail('改动记录无效。');
      const message=messageRow.get(id,data.seq);
      const body=message&&JSON.parse(message.body);
      const summary=body?.changes?.find(f=>f.idx===data.idx);
      const stored=summary&&changeRow.get(data.seq,data.idx);
      if(!stored)fail('找不到该文件的改动记录。',404);
      const record=JSON.parse(stored.data);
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
      update.run(JSON.stringify(body),data.seq);
      publish({dialog:id,seq:data.seq,change:summary});
      return {change:summary};
    }
    if(op==='read'){
      if(d.unread||d.userResult){d.unread=false;delete d.userResult;persist(d);changed(id)}
      return {ok:true};
    }
    if(op==='answer'){
      const ask=v.current?.ask;
      if(!ask||ask.id!==data.ask)fail('这项请求已结束。',409);
      if(ask.questions&&data.allow!==false){
        const {answers}=data;
        if(!Array.isArray(answers)||answers.length!==ask.questions.length)fail('请回答所有问题。');
        const reply=ask.questions.map(({options,multiple,other},i)=>{
          const choices=answers[i]?.choices,text=answers[i]?.text;
          if(!Array.isArray(choices)||choices.some(n=>!Number.isInteger(n)||!options[n])||
             new Set(choices).size!==choices.length||typeof text!=='string'||text.length>2000||text&&!other)
            fail('请核对选项和补充内容。');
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
      if(!recover&&!(unconfirmed&&data.dismiss))fail('补充已送出或已取回，无法取消。',409);
      storeFollowup(v,f.id,null);
      v.current?.waiting.delete(f.id);
      display(id);
      return recover?f:{ok:true};
    }
    if(op==='send'){
      const key=data.request;
      checkRequest(key);
      if(d.cwd!==location(d.cwd))fail('项目目录已移动，请检查原路径。',409);
      const now=data.delivery==='now';
      const selection=now||data.model===undefined?undefined:settings(data,d);
      const attachments=files(d.cwd,data.files);
      const question=attachments.length&&data.text===''?'请查看附件。':checkMessage(data.text);
      const citation=data.reference?clean(data.reference,2300):'';
      const prompt=citation?question+'\n\n'+citation:question;
      // Attachment reads can span a turn boundary. Only commit to the same
      // live request after encoding, using the normal provider input format.
      const blocks=now?await adapters[d.provider].content(prompt,attachments,v.current?.controller.signal):null;
      const prior=v.followups.get(key);
      if(prior)return {item:info(id,v),followup:prior};
      if(hasMessage.get(id,key))return history(id);
      if(priorFollowup.get(id,key))fail('这条补充已处理，不会重复发送。',409);
      if(data.delivery&&(!v.current||v.current.seq!==data.seq||v.current.controller.signal.aborted))
        fail('本轮已结束或切换，请核对后再发送。草稿已保留。',409);
      if(now&&steer(v.current)!=='now')fail('本轮暂不接受插话，草稿已保留。',409);
      const options={clientRequestId:key,prompt,question,selection,attachments,citation,interactive:true};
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
      return await open({...spec,cwd:d.cwd,origin:id,returnLog:{record,cursor},title:d.title});
    }finally{delete v.returning;changed(id)}
  }
  async function returnTerminal(view){
    if(!view.origin)return;
    const d=local.get(view.origin),v=managed.get(view.origin);
    const {record,cursor}=view.returnLog;
    v.returning=true;
    changed(d.id);
    let rows;
    try{
      rows=await providers.terminalLog(record,cursor);
    }catch{
      d.notice='未能接回终端文字，完整记录请在原生终端查看。';
    }
    if(rows?.length){
      const now=Date.now();
      db.exec('BEGIN IMMEDIATE');
      try{
        for(const {role,text} of rows)insert(d.id,null,now,{role,text,native:true});
        nativeUsage(d,rows.findLast(row=>row.role==='assistant'));
        d.updated=now;d.preview=clean(rows.at(-1).text,260);d.count=(d.count||0)+rows.length;
        d.unread=true;persist(d);db.exec('COMMIT');
      }catch(e){
        if(db.isTransaction)db.exec('ROLLBACK');
        throw e;
      }
    }else if(!rows)persist(d);
    delete v.returning;
    changed(d.id);
    publish({dialog:d.id,finished:true});
  }
  return {list,inactive,candidates,changed,display,action,createPeers,registerManaged,history,identity,fileIdentity,seedFiles,terminal,returnTerminal,portrait};
};
