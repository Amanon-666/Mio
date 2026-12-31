// Project conversations share navigation and a live contact list with the
// native windows. Only a user action ever resolves an old thread for writing.
window.MioTalk=(()=>{
  if(new URLSearchParams(location.search).get('mio')==='remote')return;
  const root=document.documentElement;
  const byId=id=>document.getElementById(id);
  const names={codex:'Codex',claude:'Claude',agy:'Antigravity'};
  const items=new Map(),originals=new Map(),rounds=MioBoard.exchanges.jobs,managed=new Map();
  const api=(op,data)=>MioBoard.api('chat',{op,...data});
  const person=id=>items.get(id);
  const selected=()=>room.selected()?.id;
  const isChat=id=>['chat','managed'].includes(items.get(id)?.kind);
  const writer=thread=>[...managed.values()].find(x=>x.thread===thread&&x.available);
  const panes=new Map(),drafts=new Map();
  const watch=()=>[...new Set([...panes.keys(),...(room.selected()?.kind==='chat'?[selected()]:[])])].sort().join('\n');
  const terminalCount=()=>[...items.values()].filter(x=>x.kind==='terminal').length;
  const waitingTerminals=()=>[...items.values()].filter(x=>x.herdr?.state==='blocked'&&!x.disconnected&&x.state!=='locked').map(x=>x.id);
  const participants=()=>[...items.values()].filter(x=>!x.archived&&(x.kind==='chat'||x.available));
  const currentId=()=>selected()||codexItem()?.id;
  let ready=false,inactive=[],dragging,absorbing=false;
  let dockKey;
  const context=x=>({hostId:x.host||'mac',cwd:x.cwd,dialogId:x.id});
  const active=MioStatus.running;
  let current,managedTools,managedComposer;
  let refreshFrame,contactFrame,noticeTimer,syncVersion=0,fullAccess=false;
  let restoreKey=sessionStorage.getItem('mio.open'),restorePending=true,initial,initialInventory;
  const notice=node('div','mi-notice');
  notice.role='status';
  document.body.append(notice);
  function node(tag,cls='',text){
    const el=document.createElement(tag);
    el.className=cls;
    if(text!=null)el.textContent=text;
    return el;
  }
  function notify(error){
    notice.textContent=error?.message||error;
    clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>notice.textContent='',5500);
  }
  function button(label,icon,action,show=false){
    const el=node('button','mi-button');
    el.type='button';el.title=el.ariaLabel=label;
    if(icon)el.append(DualIcon(icon,17));
    if(show)el.append(label);
    if(action)el.onclick=async e=>{try{await action(e)}catch(err){notify(err)}};
    return el;
  }
  // A human-readable seat belongs to one group. Keep the protocol address
  // separate: old receipts must still identify their original speaker.
  let seats,marks,looks;
  const shortName=(provider,n)=>(provider==='agy'?'AGY':names[provider])+' '+n;
  function identity(id,group){
    const x=group?group.hostId==='mac'&&managed.get(group.preferredSession?.sessionId):person(id);
    if(!x)return;
    const owner=person(x.origin),link=owner||person(x.native);
    const source=link?.pinned&&!x.pinned?link:x;
    if(!seats){seats=MioPeople.memberships(items,rounds,shortName);marks=null}
    const seat=seats.get(x.id)||seats.get(link?.id);
    if(!seat&&source===x)return x;
    const name=seatName(x,source,owner,seat);
    if(!marks){
      marks=new Map();looks=new Map();
      const teams=new Map();
      for(const [id,seat] of seats){
        const x=person(id);
        if(!x)continue;
        if(!teams.has(seat.team))teams.set(seat.team,{names:new Map(),people:[]});
        const owner=person(x.origin),link=owner||person(x.native),source=link?.pinned&&!x.pinned?link:x;
        const team=teams.get(seat.team);
        team.people.push({key:id,id:source.contact||x.id,avatar:source.avatar});
        if(!source.avatar)team.names.set(id,seatName(x,source,owner,seat)||'');
      }
      for(const {names,people} of teams.values()){
        for(const [id,mark] of MioPeople.marks(names))marks.set(id,mark);
        for(const [id,look] of MioPeople.looks(people))looks.set(id,look);
      }
    }
    return {...x,...seat,alias:name,avatar:source.avatar,contact:source.contact,mark:marks.get(x.id)||marks.get(link?.id),look:looks.get(x.id)||looks.get(link?.id)};
  }
  function seatName(x,source,owner,seat){
    const title=owner?.title||x.title;
    // Older versions proposed the first sentence as a member's nickname.
    // Keep it as the title alongside the short seat name.
    const alias=source.alias;
    const caption=alias?.length>=13&&title?.startsWith(alias.replace(/…$/,''));
    const role=seat?.helper&&title?.length<=12?title:undefined;
    return (!caption&&alias)||role||seat?.slot||alias;
  }
  function face(x,size=23){
    return MioPeople.portrait({provider:x.provider,id:x.contact||x.id,name:x.alias||'',avatar:x.avatar,look:x.look,mark:x.mark,pinned:x.pinned||!!x.alias},size);
  }
  function menu(anchor,kind,at){
    const box=node('div','mi-popup '+kind);
    box.popover='auto';
    box.dataset.i18nSkip='';
    document.body.append(box);
    function place(){
      const rect=anchor.getBoundingClientRect();
      if(!rect.width){box.hidePopover();return}
      const below=innerHeight-rect.bottom,above=rect.top;
      const top=at?at.y:below>box.offsetHeight+10||below>above?rect.bottom+6:rect.top-box.offsetHeight-6;
      const left=at?at.x:rect.x>innerWidth/2?rect.right-box.offsetWidth:rect.left;
      box.style.top=Math.max(8,Math.min(innerHeight-box.offsetHeight-8,top))+'px';
      box.style.left=Math.max(8,Math.min(innerWidth-box.offsetWidth-8,left))+'px';
    }
    const observer=new ResizeObserver(place);
    observer.observe(box);
    observer.observe(anchor);
    box.ontoggle=()=>{
      if(box.matches(':popover-open'))return;
      observer.disconnect();box.remove();anchor.ariaExpanded='false';
      window.removeEventListener('resize',place);
    };
    box.showPopover({source:anchor});
    anchor.ariaExpanded='true';
    window.addEventListener('resize',place);
    place();
    return box;
  }
  // Host status comes from the existing registry. A stale terminal list
  // cannot establish that work survived a disconnected machine.
  const offlineSince=new Map(),lastBusy=new Set();
  function trackHosts(now=Date.now()){
    for(const host of state.hosts){
      if(host.online===true)offlineSince.delete(host.hostId);
      else if(host.online===false&&!offlineSince.has(host.hostId))offlineSince.set(host.hostId,now);
    }
  }
  // The page itself can lose Mio, on a restart or an upgrade. A brief gap says nothing.
  let cutSince=0;
  function trackService(now){
    if(!root.classList.contains('mio-reconnecting'))cutSince=0;
    else cutSince||=now;
  }
  function connectionLine(hostId,busy,key,thread){
    if(cutSince&&clock.now-cutSince>=2000)return 'Mio 服务断开了，'+(busy?'重连后更新这一轮':'正在重连');
    const host=getHost(hostId),since=offlineSince.get(hostId);
    if(host?.online===true){
      if(key){if(busy)lastBusy.add(key);else lastBusy.delete(key)}
      return '';
    }
    if(host?.online!==false||since==null||Date.now()-since<=10000)return '';
    const label=host.label?.split(' · ')[0]||hostId;
    // A retained PTY keeps working without this Mac. Otherwise only the host
    // can say how it ended, so don't guess that it stopped.
    const held=MioBoard.independent(person(key)?.native||key,hostId,thread);
    return label+' 未连接，'+(busy||lastBusy.has(key)?held?'断线前正在处理，重连后更新':'重连后才知道是否完成':'正在重连');
  }
  function codexBusy(session){
    return !!session&&(runtimeIsActive(getRuntimeForSession(session)||session.runtime||{})||getExternalTerminalActivityForSession(session,getRuntimeForSession(session)||session.runtime||{}).active);
  }
  // One sample of the clock for all running panes and their sidebar rows.
  const clock={now:Date.now(),active:new Set()};
  function updateContinuity(){
    clock.now=Date.now();
    trackHosts(clock.now);trackService(clock.now);
    if(ready)window.MioNotify?.update(notificationRows);
    if(!document.hidden){
      for(const tick of clock.active)tick();
      document.querySelectorAll('#session-list .dual-time[data-started]').forEach(showTime);
    }
    room.updateNotice();
    for(const view of panes.values())view.updateNotice();
    const session=getSelectedSession();
    MioComposer.codexNotice?.set('offline',session&&{text:connectionLine(session.hostId,codexBusy(session),getSessionKey(session),session.nativeThreadId||session.sessionId)});
  }
  function runtimeTime(at){
    const d=new Date(at*1000),time=d.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
    return d.toDateString()===new Date().toDateString()?time:(d.getMonth()+1)+'月'+d.getDate()+'日 '+time;
  }
  function runtimeRows(x,info,terminal,now=Date.now()){
    const history=[...(info.history||[])].sort((a,b)=>a.at-b.at);
    const last=history.at(-1),hostId=x.hostId||x.host;
    const machine=getHost(hostId)?.label?.split(' · ')[0]||hostId;
    const source=info.served?.sourceLabel||last?.sourceLabel||x.mioSourceName||x.profileName||(info.fixed?info.sourceLabel:'');
    const model=info.served?.model||last?.model||info.lastModel||x.modelLabel||x.modelName||x.model;
    const rows=[];
    const current=[machine,source,model].filter(Boolean).join(' · ');
    const silence=terminal&&!terminal.disconnected&&getHost(hostId)?.online&&Number.isFinite(terminal.output)&&now-terminal.output>600000
      ?'仍在运行，'+Math.floor((now-terminal.output)/60000)+' 分钟没有新内容':'';
    // With nothing available there is no current account, only the last one used.
    rows.push([info.reason?'上一轮':'现在',current]);
    if(x.copyOf)rows.push(['来源','已导入 Antigravity CLI，后续消息与桌面独立保存']);
    if(silence)rows.push(['',silence]);
    const reasons={source_removed:'固定来源已移除',offline:info.fixed?'固定来源不在线':'没有在线来源',no_available_account:'暂无可用账号',catalog_unavailable:'无法读取模型来源'};
    if(reasons[info.reason]){
      const retry=Number.isFinite(info.retryAt)&&info.retryAt*1000>now?'，预计 '+runtimeTime(info.retryAt)+' 恢复':'';
      rows.push(['',reasons[info.reason]+retry]);
    }
    const changes=[];
    for(let i=1;i<history.length;i++){
      const before=history[i-1],after=history[i],change=[];
      if(before.sourceLabel&&after.sourceLabel&&before.sourceLabel!==after.sourceLabel)change.push('改用 '+after.sourceLabel);
      if(before.model&&after.model&&before.model!==after.model)change.push('模型改为 '+after.model);
      if(change.length)changes.push([runtimeTime(after.at),change.join(' · ')]);
    }
    return rows.concat(changes.reverse());
  }
  async function runtimeMenu(x,anchor){
    if(!x)return;
    const box=menu(anchor,'mi-runtime');
    const list=node('div','mi-runtime-list');
    box.append(node('strong','mi-runtime-heading','运行情况'),list);
    const hostId=x.hostId||x.host;
    const session=x.session||((x.sessionId||x.thread)&&state.sessions.find(s=>s.hostId===hostId&&(s.sessionId===(x.sessionId||x.thread)||s.nativeThreadId===x.thread)));
    const sessionId=session?.sessionId||x.sessionId||x.thread;
    let info=session&&getActiveModelCatalog(session)?.mio||{};
    let terminal;
    const paint=()=>{
      if(!box.isConnected||!box.matches(':popover-open'))return;
      list.replaceChildren(...runtimeRows(x,info,terminal).map(([time,value])=>{
        const row=node('div','mi-runtime-row');row.append(node('small','',time),node('span','',value));return row;
      }));
    };
    paint();
    await Promise.allSettled([
      sessionId&&hostId?fetchJson('/api/mio/models?'+new URLSearchParams({hostId,sessionId}),{timeoutMs:10000})
        .catch(error=>{if(error.status===503&&error.body?.reason)return error.body;throw error})
        .then(result=>{info=result;paint()}):null,
      MioBoard.api('board').then(data=>{
        terminal=data.terminals.find(t=>data.live.includes(t.id)&&(t.id===x.terminalId||t.id===x.native||
          (t.id.split(':')[1]===hostId&&t.thread&&(t.thread===x.thread||t.thread===session?.nativeThreadId||t.thread===session?.sessionId))));
        paint();
      })
    ]);
  }
  const personalAssignment=r=>r.direct||!r.from&&(!r.wake||!r.parentNo);
  const stamp=value=>typeof value==='number'?value:Date.parse(value)||0;
  const terminalPrompts=new Map();
  // Reading a reply clears its unread receipt. Only a settled request or
  // delivery clears an action. Show the live prompt first in each conversation.
  function attentionRows(){
    const rows=new Map();
    const sessions=new Map((state.sessions||[]).filter(s=>s.hostId==='mac').map(s=>[s.sessionId,s]));
    for(const id of terminalPrompts.keys())if(items.get(id)?.herdr?.state!=='blocked')terminalPrompts.delete(id);
    function add(x,label,requestId,at,turn,delivery){
      if(!x||rows.has(x.id)||x.archived||x.disconnected||x.state==='locked')return;
      if(x.host!=='mac'&&(x.kind!=='terminal'||!getHost(x.host)?.online))return;
      const origin=x.origin&&items.get(x.origin);
      const display=origin?.native===x.id?origin:x;
      rows.set(x.id,{item:x,name:display.alias||display.title||names[x.provider],project:MioTrees.name(x.cwd),
        description:label||'有操作等你确认',at:at||x.updated||x.started,
        pending:true,personal:true,turn,requestId,delivery});
    }
    for(const x of items.values()){
      if(x.kind==='managed'){
        const s=sessions.get(x.sessionId);
        if(!s)continue;
        const run=getRuntimeForSession(s)||s.runtime||{};
        const requests=getRequestsForSession(s);
        const request=requests.find(r=>r.status==='pending'&&(!run.activeTurnId||!r.payload?.turnId||r.payload.turnId===run.activeTurnId));
        const question=run.waitingOnUserInput||run.phase==='waiting-user-input';
        if(!request&&!question&&!run.waitingOnApproval&&run.phase!=='waiting-approval')continue;
        if(!request&&run.activeTurnId&&requests.some(r=>r.payload?.turnId===run.activeTurnId))continue;
        const label=({'item/fileChange/requestApproval':'请求修改文件','item/commandExecution/requestApproval':'请求执行命令',
          'item/tool/requestUserInput':'需要回答问题'})[request?.method];
        add(x,label||(question?'需要回答问题':x.reason),request?.requestId,stamp(request?.createdAt||run.updatedAt),run.clientRequestId||run.activeTurnId);
      }else if(x.kind==='terminal'&&x.herdr?.state==='blocked'){
        const label=({auth:'请在终端登录',question:'请在终端回答问题',permission:'请在终端确认授权'})[x.herdr.kind];
        // A PTY's updated time is its launch time. Date each new blocked
        // period on first observation so an old window can still alert.
        const turn=x.herdr.turn??x.started;
        if(!terminalPrompts.has(x.id)||terminalPrompts.get(x.id).turn!==turn)terminalPrompts.set(x.id,{at:Date.now(),turn});
        const {at}=terminalPrompts.get(x.id);
        add(x,label||'终端里有提示等你处理','pty/'+at,at,turn);
      }else if(x.pending||x.state==='approval'){
        const label=(x.pending?.label||x.reason||'').replace(/^(?:Claude(?: Code)?|Antigravity|Codex)\s*(?:[·：:]\s*)?/,'');
        add(x,label,x.pending?.id,x.pending?.at,x.started);
      }
    }
    for(const j of rounds.values()){
      if(j.phase==='stopped')continue;
      for(const r of j.active||[]){
        const x=items.get(r.to);
        if(x?.kind==='terminal'&&j.presence?.[r.to]==='approval'&&j.ids.includes(r.to))
          add(x,r.reason||'终端里有提示等你处理',j.id+'/'+r.no,r.at,r.created);
      }
      for(const r of j.deliveryIssues||[]){
        if(!j.ids.includes(r.owner))continue;
        const member=r.owner!==r.to&&exchangeName(j,r.to);
        const reason=r.issueCode?r.reason:r.kind==='return'?'答复未送回，请查看往来':r.kind==='task'?'消息未送出，请查看往来':
          r.acceptedAt?'对方已收到，答复在原对话里':'不确定是否送到，先别重发';
        const label=member?member+' · '+reason:reason;
        const key=j.id+'/'+r.no;
        add(items.get(r.owner),label,key,r.at,key,{id:j.id,no:r.no,kind:r.kind,issueCode:r.issueCode});
      }
    }
    return [...rows.values()].sort((a,b)=>b.at-a.at||a.item.id.localeCompare(b.item.id));
  }
  function notificationRows(){
    const busy=new Set(),latest=new Map();
    for(const j of rounds.values()){
      for(const row of j.latestAssignments||[]){
        if(!latest.has(row.to)||latest.get(row.to).at<row.at)latest.set(row.to,row);
      }
      if(j.phase==='stopped')continue;
      for(const row of j.active||[]){
        busy.add(row.to);
        if(row.from&&!row.direct)busy.add(row.root||row.from);
      }
    }
    const attention=attentionRows(),blocked=new Set(attention.map(row=>row.item.id));
    const returned=[];
    const sessions=new Map((state.sessions||[]).filter(s=>s.hostId==='mac').map(s=>[s.sessionId,s]));
    // Match the web inbox's lineage preference when multiple managed
    // sessions expose the same unread Codex conversation.
    const variants=new Map(),unread=new Map();
    for(const id of managed.keys()){
      const session=sessions.get(id);
      if(!session)continue;
      const key=getAssistantProjectionForSession(session)?.canonicalConversationKey||getSessionKey(session);
      if(!variants.has(key))variants.set(key,[]);
      variants.get(key).push(session);
    }
    for(const sessions of variants.values()){
      const receipt=getUnreadTargetForGroup({sessions});
      if(receipt)unread.set(receipt.session.sessionId,receipt);
    }
    // A CLI in a terminal reports that it is done, and nothing about what it said.
    for(const [id,{at,since,turn}] of MioStops.finished){
      const x=items.get(id),prior=latest.get(id),origin=x?.origin&&items.get(x.origin);
      // What a teammate asked for goes back to them, not to the person here.
      if(!x||x.archived||busy.has(id)||blocked.has(id)||prior&&!personalAssignment(prior)&&prior.at>=since-60000)continue;
      returned.push({item:x,name:origin?.alias||origin?.title||x.alias||x.title||names[x.provider],turn,personal:true,at});
    }
    for(const x of items.values()){
      if(x.archived||x.host!=='mac'||x.origin||blocked.has(x.id))continue;
      let result=x.userResult,turn=x.started,personal=x.userTurn;
      let running=x.userTurn&&active(x);
      // Managed Codex already carries its own runtime and unread receipt.
      // Reuse that projection; do not fetch transcripts from the inbox.
      if(x.kind==='managed'){
        const session=sessions.get(x.sessionId),runtime=session&&(getRuntimeForSession(session)||session.runtime||{});
        const receipt=unread.get(x.sessionId);
        const prior=latest.get(x.id);
        turn=runtime?.clientRequestId||runtime?.activeTurnId;
        personal=turn?.startsWith('mio:')?prior&&personalAssignment(prior):!!runtime;
        if(receipt?.message?.finalized&&receipt.message.previewText){
          const at=stamp(receipt.message.firstObservedAt||receipt.timestamp);
          const direct=prior&&personalAssignment(prior)&&at>=(prior.submittedAt||prior.acceptedAt);
          if(!prior||at>prior.at||direct){
            result=direct&&prior.state==='failed'&&at<=prior.at?
              {state:'failed',at:prior.at,reason:prior.reason}:
              {state:'done',at:stamp(receipt.timestamp)||at,answer:receipt.message.previewText,
                receiptId:receipt.message.assistantMessageId};
          }
        }
        if(runtime){
          if(personal&&turn&&runtime.currentTurnStatus==='failed'&&!runtimeIsActive(runtime))
            result={state:'failed',at:stamp(runtime.updatedAt)};
        }
        running=runtime?.activeTurnId&&runtimeIsActive(runtime);
      }
      if(!result||!personal)continue;
      const row={item:x,name:x.alias||x.title||names[x.provider],turn,personal,at:result.at,seq:result.seq};
      if(result.state==='failed')attention.push({...row,description:result.reason||'本轮未完成，请查看对话'});
      else if(result.state==='done'&&!busy.has(x.id)&&!running)returned.push({...row,receiptId:result.receiptId});
    }
    return [{key:'attention',rows:attention},{key:'returned',rows:returned}];
  }
  // Only addresses cross the desktop bridge. A retry can reuse the same
  // group/number, so a delivery also carries its original event time.
  function notificationEvent(row){
    if(row.receiptId)return {receiptId:String(row.receiptId)};
    if(row.seq)return {seq:String(row.seq)};
    if(row.requestId!=null)return {kind:row.delivery?.kind||'pending',requestId:String(row.requestId),at:String(row.at)};
    return {};
  }
  let navDirty=false;
  function nav(){
    navDirty=true;
    if(refreshFrame||dragging)return;
    refreshFrame=requestAnimationFrame(()=>{
      refreshFrame=0;
      updateDock();
      if(navDirty&&!root.classList.contains('mb-open'))renderConversationNav();
      MioSide.follow();
    });
  }
  const core=x=>[x.id,x.invitedBy,x.title,x.alias,x.avatar,x.position,x.pinned,x.archived,x.trashed,x.updated,x.state,x.progressKind,x.started,x.disconnected,x.herdr?.state,x.herdr?.kind,x.herdr?.turn,x.pending?.id,x.native,x.unread,x.available,
    (x.helpers||[]).map(h=>h.id+h.state).join()].join('\x00');
  function refreshContacts(){
    if(current&&managedTools)bind(current);
    room.syncContacts();
    for(const v of panes.values())v.syncContacts();
  }
  function remember(x){
    const old=items.get(x.id);
    MioStops.observe(old,x,!!window.MioWindows?.readable?.(x.id));
    if(!old||x.removed||old.invitedBy!==x.invitedBy||old.alias!==x.alias||old.title!==x.title&&!x.alias)seats=null;
    if(x.removed){
      items.delete(x.id);
      if(old?.kind==='managed')managed.delete(old.sessionId);
    }else{
      items.set(x.id,x);
      if(x.kind==='managed')managed.set(x.sessionId,x);
    }
    const renamed=old?.alias!==x.alias||old?.avatar!==x.avatar||old?.invitedBy!==x.invitedBy;
    if(renamed||old?.title!==x.title)marks=null;
    if(renamed){
      MioBoard.identityChanged(x.id);
      if(old?.invitedBy!==x.invitedBy)MioBoard.identityChanged(x.invitedBy||old.invitedBy);
    }
    if(!absorbing&&(x.removed||old?.pinned!==x.pinned||old?.available!==x.available))transfer.refreshLinks();
    if(!old||core(old)!==core(x)||old.description!==x.description){
      if(x.kind!=='terminal'||renamed||old?.pinned||old?.pending?.id!==x.pending?.id||
         old?.herdr?.state!==x.herdr?.state||old?.herdr?.turn!==x.herdr?.turn)nav();
      if(!absorbing&&(renamed||old?.pinned!==x.pinned||old?.contact!==x.contact||
         old?.available!==x.available||old?.description!==x.description||old?.position!==x.position||old?.title!==x.title))
        refreshContacts();
    }
    if(panes.has(x.id)){
      if(!x.archived&&!x.removed)panes.get(x.id).identity(x);
      MioBoard.updateDialog(x);
    }
    if(x.id===selected()){
      if(x.removed||x.archived)close();else room.identity(x);
    }
    MioSide.follow();
  }
  // A CLI created through MCP bypasses the browser launch receipt. Import
  // its canonical session on confirmation, even before the first message.
  async function importPeers(group,previous){
    const missing=id=>!state.sessions.some(s=>s.hostId==='mac'&&s.sessionId===id&&s.live);
    const ids=new Set(Object.keys(group.createdBy).filter(k=>!previous?.createdBy?.[k])
      .map(k=>person(k)?.sessionId).filter(id=>id&&missing(id)));
    if(!ids.size)return;
    const {sessions}=await fetchJson('/api/hosts/mac/sessions?'+sessionListQuery());
    for(const s of sessions)if(ids.has(s.sessionId)&&s.live&&managed.has(s.sessionId)&&missing(s.sessionId))
      mergeSession(s);
    nav();MioSide.follow();
  }
  function reloadContacts(){
    if(!contactFrame)contactFrame=requestAnimationFrame(()=>{
      contactFrame=null;
      reload().catch(notify);
    });
  }
  function receive(event){
    if(event.person){
      const x=event.person,previous=items.get(x.id);
      remember(x);
      if(x.kind==='terminal'||previous?.kind==='terminal')MioBoard.countTerminals();
      if(x.removed&&previous?.kind==='terminal'&&previous.profileId)inventory(true).catch(notify);
      if(x.removed&&(previous?.pinned||previous?.kind==='managed'))reloadContacts();
      if(x.contact)inactive=inactive.filter(m=>m.contact!==x.contact);
      if(x.started&&x.started!==previous?.started){
        if(x.id===selected())room.fetchLatest();
        panes.get(x.id)?.fetchLatest();
      }
    }else if(event.trees){
      if(MioTrees.sync(event.trees))placed();
    }else if(event.contacts)reloadContacts();
    else if(event.dialog){
      room.receive(event);
      panes.get(event.dialog)?.receive(event);
    }
    else if(event.round)return MioBoard.exchanges.receive(event.round);
    if(event.person?.pending||event.person?.userResult)window.MioNotify?.update(notificationRows);
  }
  MioBoard.exchanges.listen((j,previous)=>{
    exchanges=seats=null;
    if(absorbing)return;
    if(j?.createdBy)importPeers(j,previous).catch(notify);
    nav();
    if(!j||j.ids.join()!==previous?.ids.join()||j.phase==='stopped'||JSON.stringify(previous?.createdBy)!==JSON.stringify(j.createdBy)){
      for(const key of new Set([...(previous?.ids||[]),...(j?.ids||[])]))MioBoard.identityChanged(key);
      refreshContacts();
    }
    room.tick();for(const v of panes.values())v.tick();
    room.target.sync();managedComposer?.sync();
    for(const v of panes.values())v.target.sync();
    window.MioNotify?.update(notificationRows);
  });
  // Where conversations are listed changed, not the conversations themselves.
  function placed(){
    if(current&&managedTools)bind(current);
    const seen=room.selected();if(seen)room.identity(seen);
    for(const v of panes.values()){const x=v.selected();if(x)v.identity(x)}
    nav();
  }
  function absorb(data){
    const first=!ready;
    MioTrees.sync(data.trees);
    fullAccess=data.fullAccess;inactive=data.inactive;ready=true;
    absorbing=true;exchanges=seats=null;
    const online=new Set(data.items.map(x=>x.id));
    for(const id of items.keys())if(!online.has(id))remember({id,removed:true});
    for(const x of data.items)remember(x);
    MioBoard.exchanges.sync(data.groups);MioBoard.countTerminals();
    absorbing=false;
    if(first)nav();
    window.MioNotify?.update(notificationRows,first);
    transfer.refreshLinks();refreshContacts();MioSide.follow();
  }
  async function reload(){
    const stamp=++syncVersion;
    const data=await MioBoard.api('dialogs');
    if(stamp===syncVersion)absorb(data);
  }
  function synced(previous,watching){
    const first=previous===undefined;
    if(first)window.MioNotify?.reset();
    if(first&&ready)reload().catch(notify);
    if(!watching)return;
    // A second pane may open during this acknowledgement. Catch up each
    // newly subscribed dialog still mounted, even if the next set differs.
    const prior=new Set(previous?.split('\n'));
    for(const id of watching.split('\n')){
      if(prior.has(id))continue;
      const view=panes.get(id)||(selected()===id?room:null);
      view?.syncSubscription(first);
    }
  }
  const nativeKey=x=>x.provider+':'+x.host+':'+(x.profileId?x.profileId+':':'')+x.thread;
  function source(row){
    const item={...row,thread:row.id,kind:'history',host:'mac',
      // Held by its original CLI is not the same as producing a reply.
      updated:Date.parse(row.updatedAt),state:row.activity==='working'?'busy':'idle',progress:'原终端正在处理'};
    item.id=nativeKey(item);
    return item;
  }
  // Old links still carry the native address after the first managed send.
  function nativeEntry(id){
    const exact=items.get(id);
    if(exact)return exact;
    const original=originals.get(id);
    for(const x of items.values()){
      if(x.kind==='chat'&&x.thread&&nativeKey(x)===id&&(!original||x.cwd===original.cwd))return x;
    }
    return original;
  }
  let inventoryAt=0;
  function inventory(refresh=false){
    // Quick open can be used long after the sidebar's first scan.
    if(initialInventory&&(!inventoryAt||!refresh&&Date.now()-inventoryAt<60000))return initialInventory;
    inventoryAt=0;
    return initialInventory=loadInventory(refresh).finally(()=>{inventoryAt=Date.now()});
  }
  async function loadInventory(refresh){
    const {rows,errors}=await MioBoard.api('inventory?host=mac&profiles=1'+(refresh?'&refresh=1':''));
    originals.clear();
    for(const row of rows){const item=source(row);originals.set(item.id,item)}
    if(errors.length)notify(errors.join('　'));
    nav();
  }
  // A native CLI does not announce its turns to Mio. Ask only for the few
  // sessions being held, and rescan the list when that differs from it.
  let watching=false;
  const strangers=new Set();
  async function watchNative(){
    if(watching||document.hidden||!inventoryAt)return;
    watching=true;
    try{
      const {rows,unknown}=await MioBoard.api('activity');
      const held=new Map(rows.map(row=>[nativeKey({...row,host:'mac',thread:row.id}),row.activity]));
      const unread=new Set(unknown.map(x=>x.provider+'|'+(x.profileId||'')));
      let stale=false;
      for(const [id,x] of originals)
        if(!unread.has(x.provider+'|'+(x.profileId||''))&&held.get(id)!==x.activity)stale=true;
      // A session without a transcript yet stays unknown after one scan.
      for(const id of held.keys())if(!originals.has(id)&&!strangers.has(id)){strangers.add(id);stale=true}
      if(!stale)return;
      const before=new Map(Array.from(originals,([id,x])=>[id,x.activity]));
      await inventory(true);
      for(const view of new Set([room,...panes.values()])){
        const x=view.selected();
        if(x?.kind==='history'&&originals.has(x.id)&&before.get(x.id)!==originals.get(x.id).activity)view.renew();
      }
    }catch{ /* The next check retries. The list keeps its last known state. */ }
    finally{watching=false}
  }
  async function historyEntry(id){
    await inventory();
    const x=nativeEntry(id);
    if(!x?.archived&&['chat','history'].includes(x?.kind))return x;
  }
  async function details(item){
    const params=new URLSearchParams({host:'mac',provider:item.provider,id:item.thread});
    if(item.profileId)params.set('profileId',item.profileId);
    const result=source(await MioBoard.api('detail?'+params));
    if(item.id!==result.id||item.cwd!==result.cwd||item.source!==result.source)
      throw Error('这段对话的登录或项目变了，刷新列表后再打开');
    result.profileName=item.profileName;
    const known=originals.get(item.id);
    originals.set(item.id,result);
    if(known?.activity!==result.activity)nav();
    return result;
  }
  // Pick one visible variant for the avatar, row, menu and drag payload.
  // Never retarget a live session just because a sibling joined a team.
  function conversationGroup(group){
    if(group.sessions.length<2)return group;
    const selected=group.hostId===state.selectedHostId&&group.conversationKey===state.selectedConversationKey
      &&group.sessions.find(s=>s.sessionId===state.selectedSessionId);
    const preferred=group.preferredSession;
    const target=selected||(!preferred.live&&group.hostId==='mac'&&group.sessions.find(s=>managed.has(s.sessionId)));
    if(!target||target===preferred)return group;
    return {...group,preferredSession:target,title:target.title||group.title,cwd:target.cwd||group.cwd,apiProfile:target.apiProfile};
  }
  // Relay markers are useful on the wire, but are not conversation titles.
  function taskTitle(value){
    if(MioMessage.mailNotice(value))return '收到的协作任务';
    const exchange=/\[Mio [a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\]/i;
    value=value.replace(exchange,(mark,i)=>i===0||i+mark.length===value.length?'':mark).trim();
    const prefix=/^\[Mio \d+\/(?:\d+ [a-f0-9-]+|[a-f0-9]{12})\]\s*/i;
    if(!prefix.test(value))return value;
    const text=value.replace(prefix,'');
    const peer=text.match(/^(.+?) 请你(?:在授权范围内处理|协助)/);
    if(peer){
      const task=text.slice(peer[0].length).match(/[：:]\s*(.+)/);
      return task?.[1]||peer[1]+' 交来的任务';
    }
    return text.replace(/^用户任务[：:]\s*/,'').replace(/^用户同时发给多个窗口的任务。请各自独立回答，不要互相转发。\s*/,'')||'收到的任务';
  }
  // The sidebar and quick open share the same native addresses. A pinned
  // terminal has a separate window entry in quick open.
  function collectDialogs(add,pinned){
    const linked=new Set();
    for(const x of items.values()){
      if(x.kind==='chat'){
        if(x.thread)linked.add(nativeKey(x));
        if(!x.archived)add(x);
      }else if(x.kind==='terminal'&&x.pinned&&!x.origin){
        if(x.thread){
          const key=nativeKey(x);
          linked.add(key);pinned?.set(key,x);
        }
        linked.add(x.id);
        if(pinned)add({...x,title:x.title||x.alias});
      }
    }
    for(const x of originals.values())if(!linked.has(x.id))add(x);
  }
  function boardDialogs(){
    const rows=[];
    collectDialogs(x=>{
      const flags=threads.settings(x);
      if(!flags.hidden&&!flags.trashed)rows.push(flags.title?{...x,title:flags.title}:x);
    });
    return rows;
  }
  function merge(groups){
    // A Codex selection can already have rendered the entire navigator
    // synchronously after close(). Keep the Dock update, skip the second draw.
    navDirty=false;
    MioBoard.refreshTabs();
    const pinned=new Map(),out=[];
    collectDialogs(raw=>{
      const x=identity(raw.id)||raw;
      const date=new Date(x.updated).toISOString();
      out.push({conversationKey:x.id,hostId:x.host,cwd:x.cwd,title:x.title,person:x,dialog:true,
        latestAgentMessage:[x.preview,x.alias,x.position,x.description,names[x.provider],x.profileName,x.thread].filter(Boolean).join(' '),
        lastUpdatedAt:date,createdAt:x.created?new Date(x.created).toISOString():date,
        messageCount:x.count,liveCount:Number(active(x)),totalCount:1});
    },pinned);
    // A live member may also be indexed as a native CLI transcript.
    // Keep every other host, project, managed or active variant accessible.
    for(const raw of groups){
      const g=conversationGroup(raw);
      const entry=identity(null,g);
      const owner=pinned.get('codex:'+g.hostId+':'+g.conversationKey);
      if(owner&&!entry&&!g.liveCount&&owner.cwd===g.cwd&&g.sessions.every(x=>
        ['rollout','cli'].includes(x.source)&&(x.nativeThreadId||x.sessionId)===owner.thread))continue;
      out.push(entry?{...g,person:entry,latestAgentMessage:[g.latestAgentMessage,entry.alias,entry.position,entry.description].filter(Boolean).join(' ')}:g);
    }
    return threads.views(out);
  }
  // The Dock menu is available on demand. Do not build an inbox in the
  // navigator or redirect a user who is returning to their last chat.
  function updateDock(){
    if(!ready)return;
    const waiting=attentionRows(),inbox=window.webkit?.messageHandlers?.mioInbox;
    // Shown on the button that brings a hidden sidebar back.
    root.toggleAttribute('data-mio-waiting',!!waiting.length);
    if(!inbox||root.hasAttribute('data-mio-child'))return;
    const rows=MioNotify.pending(waiting),key=JSON.stringify(rows);
    if(key!==dockKey){dockKey=key;inbox.postMessage(rows)}
  }
  // Sidebar and member notes use the same Dockview external drag payload.
  function dragSource(group,el){
    const session=group.preferredSession;
    const entry=group.dialog?group.person:session&&{id:'codex:'+session.hostId+':'+session.sessionId,sessionId:session.sessionId,host:session.hostId};
    if(entry)MioBoard.bindDrag(el.querySelector('.conversation-card-top')||el,entry);
  }
  // Index active exchanges once per round update. Sidebar refreshes and
  // terminal headers read the same directed edges, even in a large history.
  let exchanges;
  const exchangeName=(j,k)=>identity(k)?.alias||j.aliases?.[k]||items.get(k)?.title||j.labels[k];
  function exchangeFor(id){
    if(!exchanges){
      exchanges=new Map();
      const node=key=>{
        if(!exchanges.has(key))exchanges.set(key,{out:[],incoming:null});
        return exchanges.get(key);
      };
      for(const j of rounds.values())if(j.phase!=='stopped'){
        for(const r of j.active||[])if(!r.direct&&r.from){
          const edge={j,r};
          node(r.from).out.push(edge);node(r.to).incoming??=edge;
        }
      }
    }
    return exchanges.get(id);
  }
  // The sidebar's only evidence of who is calling whom. A request may name
  // the terminal behind a row, so `has` picks the id that row is known by.
  function calls(has){
    exchangeFor();
    const seat=id=>{
      const x=items.get(id),own=items.get(x?.origin)?.id||id;
      const saved=x?.thread&&x.provider+':'+x.host+':'+x.thread;
      return !has(own)&&saved&&has(saved)?saved:own;
    };
    const out=[];
    for(const [id,{out:sent}] of exchanges)for(const {j,r} of sent){
      const to=seat(r.to);
      out.push({from:seat(id),to,waiting:!r.acceptedAt,person:items.get(to)||
        {id:to,provider:r.to.split(':')[0],alias:j.aliases?.[r.to],title:j.labels?.[r.to]}});
    }
    return out;
  }
  const callName=x=>x.alias||x.title||names[x.provider];
  function callFaces(people){
    const link=node('span','mi-link');
    link.title='在等 '+people.map(callName).join('、')+' 答复';
    link.append(DualIcon('chevron-right',12),...people.slice(0,2).map(x=>face(x,16)));
    if(people.length>2)link.append('+'+(people.length-2));
    return link;
  }
  // What went wrong in a Codex session, and when it last changed.
  function codexIssue(group){
    const found=group.sessions&&RemoteCodexSessionRuntimeState.conversationIssue(group,getRuntimeForSession);
    if(!found)return;
    const {session,issue}=found,runtime=getRuntimeForSession(session)||session.runtime||{};
    // The runner may report an object, which the upstream page prints as one.
    const reason=[runtime.userFacingError,runtime.lastError,runtime.lastCodexError,session.resumeError]
      .map(e=>e?.message||e?.error||e).find(e=>typeof e==='string'&&e)||(/^\[object/.test(issue.message)?'未完成':issue.message);
    return {issue:MioStatus.explain(reason),updated:Date.parse(group.lastUpdatedAt||session.lastUpdatedAt)};
  }
  // The one reading of a row, whether it is drawn as a line, as a face in a
  // folded group or as a count. Of several variants of a Codex conversation,
  // the one that asks for something speaks first, then the one at work.
  function reading(g){
    const x=g.person||{id:'codex:'+g.hostId+':'+g.conversationKey,provider:'codex',title:g.title};
    const sessions=!g.dialog&&g.sessions||[];
    const runtimeOf=s=>getRuntimeForSession(s)||s.runtime||{};
    const asking=s=>s.live!==false&&getRequestsForSession(s).some(r=>r.status==='pending'&&
      (!r.payload?.turnId||r.payload.turnId===runtimeOf(s).activeTurnId));
    const working=s=>MioStream.running(s);
    const s=sessions.find(asking)||sessions.find(working)||sessions.find(s=>s.sessionId===x.sessionId)||
      (!g.dialog&&!g.person?g.preferredSession:undefined);
    const runtime=s&&runtimeOf(s),issue=codexIssue(g),unread=!!(x.unread||!g.dialog&&getUnreadTargetForGroup(g));
    const now=MioStatus.read(x,{unread,runtime,...issue,running:s&&working(s),request:!!s&&asking(s)});
    const started=now.live&&(s&&stamp(MioStream.turnStartedAt(s,runtime))||stamp(x.started));
    return {...now,x,unread,started,issue:issue?.issue};
  }
  function decorate(group,el){
    dragSource(group,el);
    threads.row(group,el);
    const x=group.person||{provider:'codex'};
    const unread=el.querySelector('.conversation-unread-button');
    const label=el.querySelector('.title');
    if(x.pinned||x.team){
      label.textContent=x.alias||x.title;
      const topic=x.slot&&x.alias!==x.slot?x.slot:(x.alias&&x.alias!==x.title?x.title:'');
      if(topic){
        const detail=node('span','mi-seat-topic',topic);
        detail.ariaHidden='true';
        label.append(detail);
      }
      el.classList.add('mi-member');
      const top=el.querySelector('.conversation-card-top');
      top.ariaLabel=[x.alias,x.title!==x.alias&&x.title,x.slot!==x.alias&&x.slot,x.leader&&x.teamSize>1&&'本组 '+x.teamSize+' 人'].filter(Boolean).join(' · ');
      label.title=[...new Set([x.alias,topic].filter(Boolean))].join(' · ');
    }else if(!group.threadPrefs?.title){
      const whole=label.textContent,brief=MioGroups.headline(whole);
      if(brief!==whole){label.textContent=brief;label.title=whole}
    }
    const mark=face(x,x.pinned||x.team?22:15);
    if(unread){
      // The button targets the specific unread variant, which may differ
      // from the session opened by clicking the rest of this row.
      unread.append(mark);
    }else{
      mark.classList.add('mi-marker');
      el.prepend(mark);
    }
    const branch=MioTrees.branch(group.cwd||group.preferredSession?.cwd);
    if(branch){
      const own=node('span','mi-own');
      own.title='独立分支 '+branch;own.append(DualIcon('git-fork',12));label.after(own);
    }
    const {text,tone,live,started,issue}=reading(group);
    el.querySelector('.conversation-error-badge')?.remove();
    // On the name, which stays put when the pointer arrives.
    if(issue){
      label.title=(label.title||label.textContent).split('\n')[0]+'\n'+issue;
      el.querySelector('.conversation-card-top').setAttribute('aria-description',issue);
    }
    DualActivity.orbit(mark,live);
    if(text){
      const badge=el.querySelector('.dual-time');
      badge.textContent=text;
      badge.dataset.flag=['waiting','failed','paused'].includes(tone)?'attention':tone==='unread'?tone:'active';
      if(tone!=='unread')badge.dataset.tone=tone;
      if(started){
        badge.dataset.started=started;
        badge.dataset.host=group.hostId;
        showTime(badge);
      }
    }
  }
  function showTime(el){
    const offline=root.classList.contains('mio-reconnecting')||getHost(el.dataset.host)?.online===false;
    const secs=Math.max(0,Math.floor((clock.now-Number(el.dataset.started))/1000));
    const label=offline?'重连中':Math.floor(secs/60)+':'+String(secs%60).padStart(2,'0');
    if(el.textContent!==label)el.textContent=label;
    el.toggleAttribute('data-reconnecting',offline);
  }
  // The same for everything that summarizes several. Here a row someone
  // marked as unread counts along with those that have a new reply.
  function standing(g,chosen){
    const now=reading(g),{x,prompt,live,started}=now;
    const unread=now.unread||g.threadPrefs?.unread,issue=['failed','paused'].includes(now.tone)&&now.text;
    const route=MioBoard.route();
    const selected=route==='terminals'||route?.startsWith('windows/')?MioBoard.panelState(g)?.focused:chosen(g);
    const settled=['','native'].includes(now.tone),tone=settled?unread?'unread':'':now.tone;
    return {g,x,prompt,issue,live,started,unread,selected,tone,
      open:e=>g.person?open(x.id,undefined,{add:e.metaKey}):selectConversation(g,{trusted:true,add:e.metaKey})};
  }
  function portraits(people,size){
    const faces=node('span','mi-position-people');
    for(const p of people){
      const {g,x,prompt,live,unread,selected}=p;
      const b=button([x.alias||x.title,prompt||p.issue||live&&MioStatus.steps.working,unread&&'未读'].filter(Boolean).join(' · '),'',p.open);
      b.className='mi-position-face';b.dataset.tone=p.tone;
      if(selected)b.setAttribute('aria-current','page');
      if(unread)b.dataset.unread='';
      if(prompt||p.issue)b.dataset.waiting='';
      const mark=face(x,size);
      DualActivity.orbit(mark,live);
      b.append(mark);faces.append(b);
      DualView.restoreEntry(g,b);
    }
    return faces;
  }
  // The line under whoever started a collaboration, or under the name of a
  // folded group: who is in it, and what still needs a look.
  function groupStrip(group,{toggle,chosen,calling}){
    const row=node('div','mi-position mg-strip');
    const members=group.lead?group.members.filter(g=>g!==group.lead):group.members;
    const people=members.map(g=>standing(g,chosen));
    const states=MioGroups.digest(people.map(p=>p.tone));
    if(!group.lead&&!states.length&&!people.some(p=>p.x.alias))return;
    row.role='group';row.ariaLabel=group.name||'成员';
    row.dataset.open=String(group.open);
    if(group.lead){
      const disclosure=button(group.open?'折叠成员':'展开成员',group.open?'chevron-down':'chevron-right',toggle);
      disclosure.className='mi-position-toggle mg-toggle';disclosure.ariaExpanded=String(group.open);
      row.append(disclosure);
    }
    if(!group.open){
      // Lasting members first: theirs are the faces people look for.
      const rank=p=>[p.selected,calling(p.g),p.tone==='waiting',p.x.avatar,p.tone&&p.tone!=='unread'].findIndex(Boolean);
      const order=new Map(people.map(p=>[p,(rank(p)+6)%6]));
      const shown=new Set([...people].sort((a,b)=>order.get(a)-order.get(b)).slice(0,3));
      row.append(portraits(people.filter(p=>shown.has(p)),20));
    }
    const label=node('button','mg-digest');label.type='button';label.onclick=e=>{e.preventDefault();e.stopPropagation();toggle()};
    if(group.lead)label.append(node('span','mg-count',group.members.length+' 人'));
    for(const {tone,count,word} of states){
      const mark=node('span','mg-state',count);mark.dataset.tone=tone;
      mark.append(node('span','mg-word',word));label.append(mark);
    }
    label.ariaLabel=[group.open?'折叠':'展开',group.lead&&group.members.length+' 人',...states.map(s=>s.text)].filter(Boolean).join('，');
    if(!label.childElementCount)label.append(node('span','mg-count',''));
    row.append(label);
    row.addEventListener('click',e=>{if(!e.target.closest('button')){e.preventDefault();e.stopPropagation();toggle()}});
    threads.groupHeader(group,row);
    return row;
  }
  // A compact group still addresses the original member by ID, including
  // the exact managed Codex session when a conversation has variants.
  function positionRow(groups,{expanded,toggle,chosen,calling,limit}){
    const position=groups[0].person.position;
    const row=node('div','mi-position');
    row.role='group';row.ariaLabel=position;
    const disclosure=button((expanded?'收起':'展开')+position+'的成员',expanded?'chevron-down':'chevron-right',toggle);
    disclosure.className='mi-position-toggle';
    disclosure.ariaExpanded=String(expanded);
    if(expanded){
      const name=button(position,'',toggle,true);
      name.className='mi-position-title';name.ariaExpanded='true';
      row.append(disclosure,name);
      return row;
    }
    const people=groups.map(g=>standing(g,chosen));
    const waiting=people.filter(p=>p.prompt);
    const flagged=waiting.length?waiting:people.filter(p=>p.issue);
    row.classList.toggle('active',people.some(p=>p.selected));
    // Reserve endpoints for live calls. The order of visible faces stays
    // stable when output timestamps, unread receipts or timers change.
    const visible=new Set(people.filter(p=>calling(p.g)));
    // Three portraits alone are narrower than two portraits plus "+1".
    const slots=people.length>3?limit:3;
    const selected=people.find(p=>p.selected);
    if(selected&&visible.size<slots)visible.add(selected);
    for(const p of [...flagged,...people])if(visible.size<slots)visible.add(p);
    row.append(portraits(people.filter(p=>visible.has(p)),22));
    if(people.length>visible.size){
      const rest=people.filter(p=>!visible.has(p));
      const more=button('展开 '+rest.map(p=>p.x.alias).join('、'),'',toggle);
      more.className='mi-position-more';more.textContent='+'+rest.length;
      if(rest.some(p=>p.unread))more.dataset.unread='';
      if(rest.some(p=>p.prompt||p.issue))more.dataset.waiting='';
      DualActivity.orbit(more,rest.some(p=>p.live));
      if(rest.some(p=>p.selected))more.setAttribute('aria-current','page');
      row.append(more);
    }
    const one=flagged.length===1&&flagged[0];
    const title=one?one.x.alias+' · '+(one.prompt||one.issue):flagged.length?
      flagged.length+(waiting.length?' 人等你':' 人未就绪'):position;
    const label=button(title,'',one?one.open:toggle,true);
    label.title=title===position?'展开'+position+'的成员':position+' · '+title;
    label.className='mi-position-title';
    if(one)label.replaceChildren(node('span','',one.x.alias),node('span','',one.prompt||one.issue));
    else label.ariaExpanded='false';
    if(flagged.length)label.dataset.waiting='';
    row.append(label);
    const starts=people.map(p=>p.started).filter(Boolean);
    if(starts.length){
      const timer=node('span','dual-time');
      timer.dataset.flag='active';timer.dataset.started=Math.min(...starts);
      timer.dataset.host=groups[0].hostId;showTime(timer);row.append(timer);
    }
    row.append(disclosure);
    return row;
  }
  function row(group,target,chosen){
    const item=node('div','conversation-card mi-row'+(chosen?' active':''));
    const top=node('div','conversation-card-top'),actions=node('div','conversation-card-actions');
    const x=group.person;
    top.append(node('div','title'));item.append(top);
    DualView.entry(group,item,actions,chosen);
    decorate(group,item);
    item.onclick=e=>open(x.id,undefined,{add:e.metaKey}).catch(notify);
    target.append(item);DualView.restoreEntry(group,item);
  }
  // The app loads its host registry independently of the local roster.
  // Restore a saved chat only after both are available, once per page.
  async function restore(){
    if(!restorePending||!getHost('mac'))return;
    restorePending=false;
    const key=restoreKey;
    if(!ready)await (initial||=reload());
    await MioBoard.restorePanels();
    restoreKey=null;
    const target=window.MioNotify?.ready();
    if(target)return target;
    if(location.hash.startsWith('#chat/')){
      await inventory();
      if(threads.link())return;
    }
    if(selected()||sessionStorage.getItem('mio.open')!==key)return;
    if(MioBoard.route())return;
    if(key&&!items.has(key)&&!start.stored.has(key)){
      // An original thread that was only being read. Its list takes longer,
      // and someone may have picked another conversation meanwhile.
      const before=state.selectedConversationKey;
      await inventory();
      if(selected()||MioBoard.route()||state.selectedConversationKey!==before||!nativeEntry(key))return;
    }else if(!start.stored.has(key)&&items.get(key)?.kind!=='chat')return;
    await open(key);
  }
  let noticeTarget;
  function revealNotice(el){
    if(!el?.offsetWidth)return;
    const move=()=>el.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'});
    const log=el.closest('#session-log');
    if(!log){
      move();
      el.closest('.mi-log')?.onscroll?.();
      return;
    }
    // Invalidate a pending restore-to-bottom just as transcript search does.
    const machine=getTranscriptScrollMachine(getTranscriptScrollOwner());
    machine.beginTrustedInteraction();
    noteMessageReadProgrammaticScroll();
    machine.withProgrammaticScroll(move);
    machine.settleTrustedInteraction();
    setTranscriptUserDetached(log.dataset.sessionKey,machine.state().mode==='detached');
  }
  function locateNotice(ticket){
    if(ticket!==noticeTarget)return;
    const {id,event}=ticket;
    const {x,target}=facing();
    if(x?.id!==id)return;
    const codex=x.kind==='managed'||x.kind==='history'&&x.provider==='codex';
    // selectSession can return while Codex is still rendering a cached
    // preview. Its normal projection below resumes this jump after loading.
    const key=codex&&getSessionKey(current);
    if(codex&&!state.messageReadRenderReady.has(key)){ticket.waiting=true;return}
    const view=target?.button.closest('.mi-room');
    if(event.receiptId&&codex){
      const log=byId('session-log');
      if(log.dataset.sessionKey===key)
        revealNotice(log.querySelector('[data-assistant-message-id="'+CSS.escape(event.receiptId)+'"]'));
      return;
    }
    if(event.seq&&x.kind==='chat'&&view?.dataset.thread===id){
      revealNotice(view.querySelector('.mi-message[data-seq="'+CSS.escape(event.seq)+'"]'));
      return;
    }
    if(!event.requestId)return;
    const original=()=>attentionRows().find(r=>r.item.id===id&&String(r.requestId)===event.requestId&&
      (r.delivery?.kind||'pending')===event.kind&&String(r.at)===event.at);
    const row=original();
    if(!row)return;
    if(row.delivery){
      if(row.delivery.kind==='verify')return;
      target?.timeline.locateDelivery(row.delivery.id,row.delivery.no,button=>{
        if(ticket===noticeTarget&&facing().x?.id===id&&original())revealNotice(button);
      });
    }else if(codex){
      const request=getRequestsForSession(current).find(r=>r.status==='pending');
      if(String(request?.requestId)===event.requestId)revealNotice(byId('approval-popup-title'));
    }else if(x.kind==='chat'&&String(x.pending?.id)===event.requestId){
      revealNotice(view?.querySelector('.mi-approval-title'));
    }
  }
  async function openNotification(id,event={}){
    const ticket=noticeTarget={id,event};
    if(state.settingsOpen)closeSettingsDialog();
    try{
      const item=items.get(id);
      // A stopped Codex run can still have an exact native history entry.
      const session=(!item||item.kind==='managed')&&state.sessions.find(s=>s.hostId==='mac'&&'codex:mac:'+s.sessionId===id);
      if(session)await selectSession(session,{trusted:true});
      else if(!item||!await open(id)){
        notify('这条通知对应的对话已关闭或归档。');
        return false;
      }
      requestAnimationFrame(()=>locateNotice(ticket));
      return true;
    }catch(error){notify(error)}
    return false;
  }
  async function open(id,carry,options={}){
    const x=start.stored.get(id)||nativeEntry(id);
    if(x)id=x.id;
    if(id&&!options.add&&(!x||x.kind==='terminal')){
      const origin=x?.origin?items.get(x.origin):[...items.values()].find(row=>row.native===id);
      if(origin&&!origin.archived){
        await MioBoard.terminalAction({...origin,native:id}).run();
        return true;
      }
    }
    if(!x||x.archived)return false;
    MioBoard.uncover();
    threads.readHere(x.id);MioStops.look(x.id);
    if(x.kind!=='draft'&&await MioBoard.routeDialog(x,{...options,carry}))return true;
    if(x.kind==='terminal'){await MioBoard.visit(id);return true}
    if(x.kind==='managed'){
      const session=state.sessions.find(s=>s.hostId==='mac'&&s.sessionId===x.sessionId);
      if(!session)return false;
      await selectSession(session,{trusted:true});return true;
    }
    if(state.selectedHostId!=='mac'&&!await setSelectedHost('mac'))return false;
    if(!getHost('mac'))return false;
    MioBoard.hide();
    const showing=room.show(x,carry);
    MioSide.follow();
    MioBoard.syncOutputs(0);
    nav();MioNavigation.changed();
    sessionStorage.setItem('mio.open',id);
    await showing;
    MioPreview.syncQuote();
    return true;
  }
  function close(){
    if(!selected())return;
    room.close();MioSide.follow();sessionStorage.removeItem('mio.open');
    nav();MioBoard.syncOutputs();MioNavigation.changed();
    managedComposer?.timeline.seen();
  }
  async function materialize(x){
    if(x.kind==='chat'||x.kind==='terminal'||x.kind==='managed')return x;
    if(x.kind==='draft'){
      const {provider,cwd,profileId,configId,model,effort}=x;
      const result=await api('new',{provider,cwd,profileId,configId,model,effort,title:x.transfer?x.title:undefined});
      remember(result);
      return result;
    }
    if(x.provider==='codex'){
      const session=x.session;
      if(!session||session.hostId!=='mac')throw Error('请在本机对话里选择成员。');
      const live=session.live?session:await resumeFromHistory({session,selectAfterStart:false});
      if(!live)throw Error('原对话没连上');
      if(!managed.has(live.sessionId))await reload();
      const actual=managed.get(live.sessionId);
      if(!actual?.available)throw Error(actual?.reason||'这段对话用不了成员工具，换一段本机对话');
      return actual;
    }
    const {provider,thread,profileId,cwd,source}=x;
    const result=await api('resume',{provider,thread,profileId,cwd,source});
    threads.move(x.id,result.id);
    remember(result);return result;
  }
  function dialog(title){
    const modal=node('dialog','mi-dialog');
    modal.ariaLabel=title;modal.dataset.i18nSkip='';
    const form=node('form'),header=node('header'),actions=node('div','mi-actions'),error=node('div','mi-error');
    error.role='alert';
    const save=button('保存','',null,true);
    save.classList.add('mi-primary');save.type='submit';
    actions.append(save);
    header.append(node('h2','',title),button('关闭','x',()=>modal.close()));
    modal.append(header,form);
    form.append(error,actions);
    const field=(title,value,limit,example)=>{
      const label=node('label','',title);
      const input=node('input');
      input.value=value||'';input.maxLength=limit;input.placeholder=example||'';
      label.append(input);error.before(label);
      return input;
    };
    const run=async fn=>{
      if(save.disabled)return;
      save.disabled=true;error.textContent='';
      try{await fn();modal.close()}
      catch(e){error.textContent=e.message}
      finally{save.disabled=false}
    };
    modal.onclose=()=>modal.remove();
    modal.onclick=e=>{if(e.target===modal&&e.clientX<modal.getBoundingClientRect().left)modal.close()};
    document.body.append(modal);
    return {modal,field,actions,error,save,run,show(fn){
      form.onsubmit=e=>{e.preventDefault();run(fn)};
      save.title=save.ariaLabel=save.textContent;
      modal.showModal();form.querySelector('input')?.focus();
    }};
  }
  async function rename(item){
    const {field,show}=dialog('重命名对话');
    const input=field('标题',item.title,96);
    show(async()=>remember(await api('rename',{id:item.id,title:input.value})));
    input.select();
  }
  function peers(x){
    if(!x)return [];
    return [...items.values()].filter(y=>y.id!==x.id&&y.pinned&&!y.archived&&y.host===x.host&&y.cwd===x.cwd&&
      !(y.native&&person(y.native)?.origin===y.id)&&
      !(y.provider===x.provider&&y.thread&&x.thread===y.thread));
  }
  function groupSectionOf(x){
    if(!x)return '';
    const own=threads.settings(x);
    if(!own.pin&&own.section)return own.section;
    const seat=identity(x.id);
    if(seat?.team){
      const j=rounds.get(seat.team);
      const leadId=j?.ids.find(k=>!j.createdBy?.[k]);
      if(leadId&&leadId!==x.id&&!own.loose){
        const lead=person(leadId),leadFlags=lead&&threads.settings(lead);
        if(leadFlags&&!leadFlags.pin&&leadFlags.section)return leadFlags.section;
      }
    }
    return '';
  }
  // Mention candidates: members of the same named group (even across projects),
  // members of the same active collaboration team, and pinned project peers.
  function mentionPeers(x){
    if(!x||x.host!=='mac')return [];
    const seen=new Map();
    const sameThread=y=>y.provider===x.provider&&y.thread&&x.thread===y.thread;
    const shadow=y=>y.native&&person(y.native)?.origin===y.id;
    const shortProject=cwd=>cwd?.split(/[/\\]/).filter(Boolean).at(-1)||'';
    const add=(raw,tag)=>{
      if(!raw||raw.id===x.id||raw.archived||raw.host!=='mac'||shadow(raw)||sameThread(raw))return;
      const y=identity(raw.id)||raw;
      if(seen.has(y.id))return;
      const alias=y.alias||y.title||names[y.provider];
      const base=y.description||(y.title&&y.title!==alias?y.title:'')||names[y.provider];
      const note=tag?(base&&base!==tag?tag+' · '+base:tag):base;
      seen.set(y.id,{...y,alias,contact:y.contact||'',mentionNote:note});
    };
    const section=groupSectionOf(x);
    if(section){
      for(const y of items.values()){
        if(y.id===x.id||y.archived||y.host!=='mac')continue;
        if(groupSectionOf(y)!==section)continue;
        const proj=y.cwd&&y.cwd!==x.cwd?shortProject(y.cwd):'';
        add(y,proj?'群组 · '+proj:'群组');
      }
    }
    const me=identity(x.id);
    const activeTeam=me?.team&&rounds.get(me.team);
    if(activeTeam?.ids.includes(x.id)){
      for(const id of activeTeam.ids){
        if(id===x.id)continue;
        add(person(id),'本组');
      }
    }
    for(const y of peers(x))add(y,'');
    return [...seen.values()];
  }
  // Project membership lets peers send work. Always confirm before opening
  // a historical session or changing its permissions.
  const pin=edit;
  function pinReason(x){
    if(x.forkPending)return '在分支中发送第一条消息后可添加成员';
    const access=x.kind==='history'&&MioStatus.access(x);
    if(access?.kind==='blocked')return access.text;
  }
  function edit(key,source){
    const x=typeof key==='object'?key:person(key);
    if(!x)return notify('这段对话已关闭。');
    if(x.native&&person(x.native)?.origin===x.id)return edit(x.native,source);
    // A project pin made in the sidebar has no inviter. Only a specific
    // conversation's invitation can establish this relationship.
    const from=source?.host==='mac'&&source.cwd===x.cwd&&source.id!==x.id&&
      (source.kind==='draft'?source.provider!=='codex':source.kind!=='history')?source:null;
    const {field,actions,error,save,run,show}=dialog(x.pinned?'编辑成员':'添加成员');
    const others=[...peers(x),...offline(x)];
    const busy=new Set(others.map(p=>p.avatar));
    const faces=MioPeople.choices();
    let choice=x.pinned?x.avatar:faces.find(c=>!busy.has(c.id))?.id;
    const used=new Set(others.map(p=>p.alias.toLowerCase()));
    const available=value=>!used.has(value.toLowerCase());
    let n=1;
    const slot=identity(x.id)?.slot;
    while(!available(shortName(x.provider,n)))n++;
    const suggested=slot&&available(slot)?slot:shortName(x.provider,n);
    const name=field('称呼',x.alias||suggested,36,suggested);
    const position=field('定位（选填）',x.position,12,'如 后端、复核');
    const profile=node('div','mi-member-labels');
    name.parentElement.before(profile);
    const suggestions=node('div','mi-position-choices mi-nicknames');
    profile.append(name.parentElement,position.parentElement,suggestions);
    const positions=new Set(others.map(y=>y.position).filter(Boolean));
    if(positions.size){
      const choices=node('div','mi-position-choices');
      choices.append(node('span','','沿用项目定位'));
      for(const value of positions)choices.append(button(value,'',()=>{
        position.value=value;position.focus();position.select();
      },true));
      profile.append(choices);
    }
    const description=field('分工（选填）',x.description,120,'什么时候找它帮忙？');
    const gallery=node('div','mi-faces');
    const intro=node('div','mi-profile mbr-profile');
    const title=x.title?.replace(/\s+/g,' ').trim();
    const note=node('p','mi-hint','「'+pathLeaf(x.cwd)+'」里的对话都能找它帮忙');
    note.title=x.cwd;
    const upload=node('input');
    upload.hidden=true;upload.type='file';upload.accept='image/png,image/webp,image/jpeg,image/gif,image/avif';
    const photo=button('选取图片','plus',()=>upload.click(),true);
    photo.classList.add('mi-photo');
    let image;
    upload.onchange=async()=>{
      const file=upload.files[0];
      if(!file)return;
      upload.value='';error.textContent='';
      save.disabled=photo.disabled=true;
      try{
        image=await MioPeople.photo(file);
        choice='upload';fill();
      }catch(e){error.textContent=e.name==='InvalidStateError'?'无法读取这张图片。':e.message}
      finally{save.disabled=photo.disabled=false}
    };
    gallery.dataset.mioPeople='portrait';
    function fill(){
      gallery.replaceChildren();
      const alias=name.value.trim()||suggested;
      const options=[suggested,...MioPeople.namesFor(choice)].filter(value=>available(value)&&value!==alias);
      suggestions.hidden=!options.length;
      suggestions.replaceChildren(node('span','','推荐称呼'),...options.map(value=>button(value,'',()=>{
        name.value=value;fill();name.focus();name.select();
      },true)));
      const label=node('span','mi-name',alias);
      if(title&&title!==alias)label.append(node('small','',title));
      const choices=[...faces,{id:'',name:'用名字'}];
      if(x.avatar?.startsWith('local-'))choices.unshift({id:x.avatar,name:'当前图片'});
      if(image)choices.unshift({id:'upload',name:'新图片'});
      for(const option of choices){
        const selected=option.id===(choice||'');
        const b=button(option.name,'',()=>{choice=option.id;fill()});
        b.disabled=!!(option.id&&busy.has(option.id)&&!selected);
        b.ariaPressed=String(selected);
        if(b.disabled)b.title=others.find(x=>x.avatar===option.id)?.alias+' 正在使用';
        if(option.id==='upload'){
          const preview=node('img');preview.alt='新头像';preview.src=image;b.append(preview);
        }else b.append(face({...x,pinned:true,avatar:option.id,alias},34));
        if(selected)intro.replaceChildren(b.firstElementChild.cloneNode(true),label);
        gallery.append(b);
      }
    }
    const caption=node('div','mi-photo-caption','头像');
    if(MioPeople.style()==='initial')caption.append(node('small','','外观已设为名字头像'));
    caption.append(photo);
    profile.before(intro);
    error.before(upload,caption,gallery,note);
    name.oninput=fill;fill();
    if(x.pinned){
      const remove=button('取消成员身份','',()=>run(async()=>{
        remember(await api('member',{id:x.id,pinned:false}));
      }),true);
      remove.classList.add('mi-remove');
      actions.prepend(remove);
    }else{
      const fields=[description.parentElement,caption,gallery];
      for(const el of fields)el.hidden=true;
      const customize=button('设置头像与分工','pencil-line',()=>{
        customize.remove();
        for(const el of fields)el.hidden=false;
        name.focus();name.select();
      },true);
      actions.prepend(customize);
    }
    save.textContent=x.pinned?'保存':'添加成员';
    show(async()=>{
      const actual=await materialize(x);
      let inviter=from;
      if(from?.kind==='draft'){
        if(room.selected()!==from)throw Error('邀请对话已切换，请重新选择。');
        inviter=await room.openDraft();
        if(!inviter)throw Error('邀请对话已切换，请重新选择。');
      }
      const data=await api('member',{id:actual.id,pinned:true,invitedBy:inviter?.id,name:name.value.trim()||suggested,position:position.value.trim(),description:description.value,avatar:choice||'',
        image:choice==='upload'?image.split(',')[1]:undefined});
      remember(data);
      if(x.kind==='history'&&selected()===x.id)await open(data.id);
    });
    name.select();
  }
  function offline(x){
    return inactive.filter(m=>m.project===x.cwd).map(m=>({...m,alias:m.name,pinned:true}));
  }
  // A saved seat can be reconnected but is never a delivery address.
  // Both the native binding and the contact are checked again at registration.
  function savedPeer(id,groupId){
    if(groupId&&!rounds.get(groupId)?.reconnect?.includes(id))return;
    const seat=inactive.find(m=>m.resumeId===id);
    if(!seat&&!groupId)return;
    const j=rounds.get(groupId);
    return {id,provider:'codex',alias:seat?.name||j?.aliases[id]||j?.labels[id],avatar:seat?.avatar,
      contact:seat?.contact,pinned:!!seat,available:false,groupId};
  }
  async function reconnectPeer(id,groupId){
    const seat=savedPeer(id,groupId);
    const session=state.sessions.find(s=>s.hostId==='mac'&&'codex:mac:'+s.sessionId===id);
    if(!seat||!session||session.readOnly||sessionApiControlValue(session)==='__unknown_binding__')
      throw Error('这段对话或它的登录变了，从侧栏重新打开');
    if(!getHost('mac')?.online)throw Error('请先连接本机工作台，再接回成员。');
    const live=await materialize({provider:'codex',kind:'history',session});
    await reload();
    if(live.id!==id||seat.contact&&seat.contact!==live.contact||groupId&&!rounds.get(groupId)?.ids.includes(id))
      throw Error('这位成员的身份变了，没有接回');
    notify((live.alias||live.title)+' 已接回');
  }
  function invites(x,box){
    const registered=[...items.values()].filter(p=>p.cwd===x.cwd&&p.host===x.host&&!p.archived&&p.id!==x.id);
    const represented=new Set(registered.map(nativeKey));
    const entries=registered.filter(p=>p.available&&!p.pinned);
    for(const y of originals.values()){
      if(y.cwd!==x.cwd||y.id===x.id||y.nativeOnly||!y.canResume||represented.has(y.id))continue;
      entries.push(y);
    }
    for(const group of getAllConversationGroups()){
      const s=group.preferredSession;
      if(!s||s.hostId!=='mac'||s.cwd!==x.cwd||s.live||managed.has(s.sessionId)||s.subagent||s.parentThreadId||DualView.indexedOnly(s)||isEmptyManagedSessionShell(s))continue;
      const id='codex:mac:'+s.sessionId;
      if(id!==x.id&&!savedPeer(id))entries.push({provider:'codex',host:s.hostId,id,kind:'history',session:s,cwd:s.cwd,title:MioGroups.title(group.title,group.conversationKey),updated:Date.parse(group.lastUpdatedAt)});
    }
    const list=node('div','mi-invite-list'),query=node('input','mi-search');
    query.type='search';query.placeholder='查找项目里的对话';query.ariaLabel=query.placeholder;
    const row=(y,label)=>{
      const add=button(label,'',async()=>{
        box.hidePopover();return pin(y,x);
      });
      add.append(face(y,22),node('span','mi-name',label),DualIcon('plus',15));
      return add;
    };
    // A fresh partner is the usual wish. The conversation is only created
    // once the member's name has been confirmed.
    const fresh=node('div','mi-invite-new');
    fresh.append(node('small','','新开一位'),...['claude','agy'].map(provider=>
      row({id:'draft:member:'+provider,kind:'draft',provider,host:x.host,cwd:x.cwd,title:''},names[provider])));
    box.replaceChildren(fresh);
    if(entries.length)box.append(node('small','mi-invite-from','或请已有的对话帮忙'));
    if(entries.length>5)box.append(query);
    box.append(list);
    for(const y of entries.sort((a,b)=>b.updated-a.updated))list.append(row(y,y.title||names[y.provider]));
    query.oninput=()=>{for(const row of list.querySelectorAll('button'))row.hidden=!row.title.toLowerCase().includes(query.value.trim().toLowerCase())};
    if(entries.length>5)query.focus();else fresh.querySelector('button').focus();
  }
  // Display membership is broader than permission to delegate. Composer
  // suggestions and send validation deliberately continue to use peers().
  function memberDialog(x){
    const origin=x?.origin&&person(x.origin);
    return origin&&origin.native===x.id?origin:x;
  }
  function visiblePeers(x){
    const list=peers(x).map(memberDialog);
    let source=person(x.invitedBy);
    for(const j of rounds.values())if(j.createdBy&&j.ids.includes(x.id)){
      source??=person(j.createdBy[x.id]);
      for(const id of j.ids){
        if(j.createdBy[id]!==x.id||list.some(y=>y.id===id))continue;
        const helper=person(id);
        if(helper&&!helper.archived)list.push({...helper,description:'本次协作'});
      }
    }
    if(source?.available&&source.cwd===x.cwd&&source.host===x.host){
      const index=list.findIndex(y=>y.id===source.id);
      if(index>=0)list.splice(index,1);
      list.unshift({...source,inviter:true});
    }
    return list;
  }
  async function terminalTarget(x){
    if(x.native)return {id:x.native,origin:x.id};
    const entry=await materialize(x);
    const {id}=await api('terminal',{id:entry.id});
    // The roster event can arrive after the user has already switched back.
    const current=items.get(entry.id);
    if(current&&!current.native)remember({...current,native:id});
    // Resuming a history entry gives the same conversation a managed id.
    // Its draft stays in the GUI, never in the CLI's input stream.
    if(entry.id!==x.id&&drafts.has(x.id)&&!drafts.has(entry.id)){
      const draft=drafts.get(x.id);
      drafts.set(entry.id,draft);
      start.saveText(entry.id,draft.text);MioDrafts.saveFiles(entry.id,draft.files);
    }
    return {id,origin:entry.id};
  }
  function resolve(id,variant){
    if(!id.startsWith('codex:')||originals.has(id))return nativeEntry(id);
    const current=getSelectedSession();
    const matches=s=>s&&'codex:'+s.hostId+':'+getSessionConversationKey(s)===id;
    const s=variant||(matches(current)?current:state.sessions.find(matches));
    if(!s)return;
    const local=s.hostId==='mac'&&managed.get(s.sessionId);
    return {...local,id:'codex:'+s.hostId+':'+s.sessionId,kind:local?'managed':'history',
      session:s,sessionId:s.sessionId,provider:'codex',host:s.hostId,cwd:s.cwd,
      thread:s.nativeThreadId||s.sessionId,title:s.title||local?.title||'Codex'};
  }
  // A preview can stay open when switching between panes in the same
  // directory. Only the original visible composer may receive its excerpt.
  function fileView(form){
    if(!form)return facing().x;
    if(form.id==='input-form')return codexItem();
    const id=form.closest('.mi-room')?.dataset.thread;
    return (panes.get(id)||room).selected();
  }
  function originalInput(session){
    const {hostId,cwd,dialogId,sessionId}=session;
    const id=dialogId||(sessionId&&'codex:'+hostId+':'+sessionId);
    const view=root.classList.contains('mio-split')?panes.get(id):room;
    const source=view?.selected();
    if(id&&source?.id===id&&source.cwd===cwd)return view.input;
    const x=getSelectedSession();
    if(!x||hostId!==x.hostId||x.cwd!==cwd||id!=='codex:'+hostId+':'+x.sessionId)return;
    const editor=byId('input-text');
    if(!root.classList.contains('mio-split')||editor.closest('.mw-pane'))return editor;
  }
  function canQuoteFile(session){
    const field=originalInput(session);
    return !!field&&!field.disabled&&!field.readOnly&&!!field.getClientRects().length;
  }
  function quoteTarget(session){
    const field=originalInput(session);
    if(!field||!canQuoteFile(session))return;
    const pane=field.closest('.mw-pane');
    if(!pane)return {};
    const name=person(session.dialogId)?.title||getSelectedSession()?.title;
    const visible=[...document.querySelectorAll('.mw-pane')].filter(el=>el.getClientRects().length);
    if(visible.length!==2)return {name};
    const [a,b]=visible.map(el=>el.getBoundingClientRect());
    const first=visible[0]===pane;
    const side=a.x===b.x?(first===(a.y<b.y)?'上栏':'下栏'):(first===(a.x<b.x)?'左栏':'右栏');
    return {name,side};
  }
  // Words offered for the person to look over and send, never sent for them.
  function suggest(session,text){
    if(!canQuoteFile(session))return notify('先打开这份目录里的对话');
    const field=originalInput(session);
    MioSide.revealConversation();
    field.setRangeText((field.value.trim()?'\n\n':'')+text,field.value.length,field.value.length,'end');
    field.dispatchEvent(new Event('input',{bubbles:true}));field.focus();
  }
  function quoteFile(session,{path,name,text='',page,endPage,location,comment,reference}){
    if(!canQuoteFile(session)){
      notify('请先打开这份文件所属的对话。');
      return false;
    }
    const field=originalInput(session);
    const base=session.cwd?.replace(/\/$/,'')+'/';
    const file=(path?.startsWith(base)?path.slice(base.length):path)||name;
    const place=page?'第 '+page+(endPage&&endPage!==page?'–'+endPage:'')+' 页':location;
    const title='「'+file.replace(/[\r\n]/g,' ')+'」'+(place?' · '+place:'');
    const excerpt=text.trim()?'\n'+text.trimEnd().replace(/^/gm,'> '):'';
    const block=(reference?'':title+excerpt+'\n\n')+(comment?comment+'\n\n':'');
    if(field.maxLength>0&&field.value.length+block.length>field.maxLength){
      notify('选的内容太长，少选一些');
      return false;
    }
    MioSide.revealConversation();
    if(reference)field.mioAddPath(path.replace(/[\r\n]/g,' '));
    if(!block)return true;
    const caret=field.selectionEnd+block.length;
    field.setRangeText(block,0,0,'preserve');
    field.setSelectionRange(caret,caret);
    field.dispatchEvent(new Event('input',{bubbles:true}));
    field.focus();
    return true;
  }
  // Dropped into the box as if pasted there, by its own rules for files.
  function attachFiles(session,files){
    const field=canQuoteFile(session)&&originalInput(session);
    if(!field)return;
    const data=new DataTransfer();
    for(const file of files)data.items.add(file);
    field.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
  }
  // A conversation Mio has not taken over yet is named by where it was held.
  const inspectable=x=>['claude','codex'].includes(x.provider)&&!!x.thread;
  function showChanges(x,anchor,only){
    const {host,provider,thread,profileId,cwd}=x;
    const where=x.kind==='history'?{host,provider,thread,profileId:profileId||undefined,cwd}:{id:x.id};
    return MioChanges.open({session:context(x),drafts:x.provider!=='agy',request:(path,done)=>api('changes',{...where,path,done}),anchor,only});
  }
  function tools(){
    const bar=node('div','mi-tools');
    bar.append(MioShells.trigger(button('项目终端','panel-bottom')),MioSide.trigger(button('工作区侧栏','panel-right')));
    return bar;
  }
  tools.update=(el,x)=>{
    el.hidden=!x||x.host!=='mac'||!x.cwd;
    if(el.hidden)return;
    const group=el.lastElementChild;
    // These faces read as who is in this conversation. Others in the project
    // are one click away, in the side panel.
    const team=identity(x.id)?.team;
    const available=team?[...items.values()].filter(y=>y.id!==x.id&&y.id!==x.origin&&!items.has(y.origin)).map(y=>identity(y.id)).filter(y=>y?.team===team&&!y.archived).sort((a,b)=>a.order-b.order):[];
    const mark=[x.id,x.alias,x.avatar,...available.map(p=>p.id+callName(p)+p.avatar+p.look)].join('|');
    if(group.key!==mark){
      group.key=mark;
      group.classList.toggle('mi-stack',!!available.length);
      group.replaceChildren(DualIcon('panel-right',17));
      if(available.length){
        group.replaceChildren(...available.slice(0,3).map(p=>face(p,22)));
        if(available.length>3)group.append(node('small','','+'+(available.length-3)));
        group.append(DualIcon('panel-right',17));
      }
      group.title='工作区侧栏'+(available.length?' · '+available.map(callName).join('、'):'');
    }
  };
  function codexActions(toolbar,copy,session,speaker){
    const key=getSessionKey(session);
    const user=speaker==='user';
    if(!user&&(session.hostId!=='mac'||!session.cwd))return;
    const action=button(user?'放回输入框':'带到新对话…',user?'pencil-line':'forward',()=>{
      const source=getSelectedSession();
      if(toolbar.closest('#session-log')?.dataset.sessionKey!==key||getSessionKey(source)!==key)return;
      const text=copy.dataset.copyText;
      if(user){
        const input=byId('input-text');
        input.value=[input.value,transfer.short(text,source)].filter(Boolean).join('\n');
        input.dispatchEvent(new Event('input'));input.focus();
        return;
      }
      const x=resolve('codex:'+source.hostId+':'+getSessionConversationKey(source),source);
      // The transcript can reconcile this row in place while it is visible.
      const {assistantMessageId,viewportKey}=toolbar.parentElement.dataset;
      transfer.prepare(x,{assistantMessageId,viewportKey,text});
    });
    action.classList.add('mi-message-extra');
    toolbar.append(action);
    if(!user)transfer.codex(toolbar,copy);
  }
  function codexItem(){
    if(!current||current.hostId!=='mac')return;
    return managed.get(current.sessionId)||{id:'codex:mac:'+current.sessionId,sessionId:current.sessionId,kind:'history',provider:'codex',
      cwd:current.cwd,host:current.hostId,thread:current.nativeThreadId||current.sessionId,canResume:!current.readOnly||!current.live,
      session:current,title:current.title};
  }
  function bind(session){
    if(session&&(!current||getSessionKey(current)!==getSessionKey(session)))threads.readHere(threads.bySession(session));
    current=session;MioReply.bind(session);transfer.sync(byId('input-text'),session);MioSide.follow();
    if(!managedTools)return;
    const x=codexItem();
    tools.update(managedTools,x);
    const mark=byId('mi-codex-identity'),folder=byId('mi-codex-folder');
    if(folder){
      MioTrees.label(folder,session?.cwd);
      folder.title=session?.cwd||'';folder.hidden=!session?.cwd;
    }
    if(mark){
      const key=[x?.id,x?.alias,x?.avatar,x?.look,session?.sessionId].join('|');
      if(key!==mark.key){
        mark.key=key;
        mark.replaceChildren(...(session?[face(x||{provider:'codex'},22)]:[]));
      }
    }
    managedComposer.sync();
    MioPreview.syncQuote();
  }
  // Every box in a project shares one list of its files. It is read again
  // while someone types, and the last one stays until the new one is here.
  const paths=(()=>{
    const known=new Map();
    // `ready` is told when a newer list has come in.
    function read(cwd,ready){
      const now=known.get(cwd)||{entries:[],until:0};
      known.set(cwd,now);
      if(Date.now()>now.until){
        now.until=Infinity;
        now.reading=api('paths',{cwd}).then(result=>{
          now.entries=MioCommands.pathsOf(result);now.until=Date.now()+15000;
        },()=>{now.until=Date.now()+5000}).finally(()=>{now.reading=null});
      }
      if(ready)now.reading?.then(ready);
      return now;
    }
    return {read,find({host,cwd},typed,query){
      if(host!=='mac'||!cwd)return [];
      const now=typed?read(cwd,MioCommands.refresh):known.get(cwd);
      return MioCommands.findPaths(now?.entries||[],query);
    }};
  })();
  // A draft can move between a split pane and the full conversation. Keep
  // the addressees with it, including while the tab is being reloaded.
  const targets=new Map(),citations=new Map();
  const addressKey=id=>'mio.recipients.'+id;
  function addresses(id){
    if(!targets.has(id))targets.set(id,JSON.parse(sessionStorage.getItem(addressKey(id))||'[]'));
    return targets.get(id);
  }
  function address(id,values){
    if(!values.length){targets.delete(id);sessionStorage.removeItem(addressKey(id));return}
    targets.set(id,values);
    sessionStorage.setItem(addressKey(id),JSON.stringify(values));
  }
  function composer(read,input,refresh,visible){
    const chips=node('div','mi-recipients');
    const direct=button('引用文件或发给成员','',()=>{
      const {value,selectionStart:at}=input;
      if(MioCommands.token(input,MioCommands.at)?.query!=='')
        input.setRangeText((/[\w.@＠/-]$/.test(value.slice(0,at))?' ':'')+'@',at,input.selectionEnd,'end');
      input.focus();
      input.dispatchEvent(new Event('input',{bubbles:true}));
      mentions.open();
    });
    direct.textContent='@';direct.classList.add('mi-at');
    const timeline=MioTimeline({visible,node,button,read,person,face,names,open,notify,input,citations,followUp,changes:(only,anchor)=>showChanges(read(),anchor,only)});
    let forId;
    const pending=new Set();
    const list=()=>read()?addresses(read().id):[];
    function sync(){
      const x=read();
      const eligible=mentionPeers(x);
      direct.hidden=!x||(!x.cwd&&!eligible.length);
      if(forId!==x?.id){forId=x?.id;mentions.hide()}
      chips.replaceChildren();
      const selected=list();
      if(selected.length){
        timeline.dismissSuggestion();
        chips.append(node('small','','直接发给'));
        for(const {id,contact,alias} of selected){
          const y=eligible.find(t=>t.id===id&&(t.contact||'')===(contact||''));
          const b=button('移除收件人','',()=>{
            address(x.id,list().filter(k=>k.id!==id));sync();input.focus();
          });
          if(y)b.append(face(y,18));
          b.append(y?.alias||alias+' · 不可用',DualIcon('x',12));chips.append(b);
        }
      }
      timeline.sync(rounds);
      refresh?.();
    }
    function followUp(target){
      const x=read();
      const match=mentionPeers(x).find(y=>y.id===target.id&&(y.contact||'')===(target.contact||'')&&y.available);
      if(!match)return notify('这位成员不在线，没有加入收件人');
      timeline.dismissSuggestion();
      if(list().some(y=>y.id!==match.id)||timeline.reference()?.length)
        return notify('草稿里已有收件人或引用，先发出或清空');
      const {id,alias,contact}=match;
      address(x.id,[{id,alias,contact:contact||''}]);
      sync();input.focus();
    }
    function choose(y){
      const x=read(),kept=list().filter(k=>k.id!==y.id);
      if(kept.length===list().length)kept.push({id:y.id,contact:y.contact||'',alias:y.alias});
      address(x.id,kept);sync();input.focus();
    }
    // Picking a member decides who receives the message, so only a name that
    // matches may stand before the files.
    const mentions=MioCommands.attach(input,{anchor:()=>input.closest('form'),read:MioCommands.at,ranked:true,rows(typed,query){
      const x=read();
      if(!x)return [];
      const people=mentionPeers(x).map(y=>({id:y.id,name:y.alias,group:'发给成员',disabled:!y.available,
        chosen:list().some(k=>k.id===y.id),lead:()=>face(y,20),run:()=>choose(y),
        label:y.available?y.mentionNote||y.description||(y.title!==y.alias&&y.title)||names[y.provider]:'暂不可用'}));
      const named=MioCommands.rank(people,query),told=query?named.filter(y=>MioCommands.score(y,query)===3):[];
      const files=paths.find(x,typed,query).map(({path,folder})=>{
        const parts=path.replace(/\/$/,'').split('/'),name=parts.pop();
        return {id:path,name,group:'引用文件',label:parts.join('/'),title:path,insert:'`'+path+'` ',
          lead:()=>DualIcon(folder?'folder':'file-text',16)};
      });
      return [...named.filter(y=>!told.includes(y)),...files,...told,
        ...!query&&x.cwd?[{name:'添加项目成员',group:'更多',lead:()=>DualIcon('plus',16),run:()=>MioSide.open('members',direct)}]:[]];
    }});
    async function send(x,to,text){
      if(pending.has(x.id))throw Error('上条消息正在发送。');
      if(!text.trim())throw Error('请输入要发给成员的消息。');
      const current=mentionPeers(x);
      if(to.some(k=>!current.some(y=>y.id===k.id&&(y.contact||'')===(k.contact||'')&&y.available)))
        throw Error('有收件人不在线，消息没发。移除后再试');
      pending.add(x.id);
      try{
        // Until Mio answers, the same words to the same people are one send.
        const slot='mio.direct.'+x.id,mark=JSON.stringify([to.map(y=>y.id),text]);
        const last=JSON.parse(sessionStorage.getItem(slot)||'null');
        const request=last?.mark===mark?last.request:crypto.randomUUID();
        sessionStorage.setItem(slot,JSON.stringify({mark,request}));
        let reply;
        try{reply=await api('direct',{id:x.id,to:to.map(y=>y.id),contacts:to.map(y=>y.contact||''),text,request})}
        catch(error){
          // Only a clear refusal ends it. A 5xx may come after the task was taken.
          if(error.status<500)sessionStorage.removeItem(slot);
          throw error;
        }
        sessionStorage.removeItem(slot);
        receive({round:reply});
        // Resolving a read-only history entry gives it a new managed ID.
        for(const [key,value] of targets)if(value===to)address(key,[]);
        timeline.expect(x.id,reply);
        sync();
      }finally{pending.delete(x.id)}
    }
    function reference(){
      return MioMessage.reference(timeline.reference());
    }
    function move(from,to){
      if(!targets.get(from)?.length)return;
      address(to,addresses(from));address(from,[]);
    }
    return {button:direct,chips,timeline,reference,sync,send,list,move,followUp,active:()=>!!list().length};
  }
  async function directCodex(session,draft){
    if(!managedComposer?.active())return false;
    const to=managedComposer.list(),x=codexItem();
    if(MioReply.active(session)||transfer.active(session)||managedComposer.reference())throw Error('先移除引用，再发给其他成员');
    if(x?.sessionId&&x.sessionId!==session.sessionId)throw Error('原对话已切换，未发送。');
    if(draft.attachments.length||draft.localImagePath)throw Error('直接发给成员时只支持文字，附件可在对方的对话中发送。');
    const sender=await materialize(x);
    if(sender.id!==x.id)managedComposer.move(x.id,sender.id);
    await managedComposer.send(sender,to,draft.text);
    clearComposerDraftIfMatching(getSessionKey(session),draft);
    return true;
  }
  function delivery(group,no){
    const found=managedComposer?.timeline.delivery(group,no)||room.target.timeline.delivery(group,no);
    if(found)return found;
    for(const view of panes.values()){
      const row=view.target.timeline.delivery(group,no);
      if(row)return row;
    }
    return null;
  }
  function projectEvents(session,descriptors){
    if(session.hostId!=='mac'||!managedComposer)return;
    if(noticeTarget?.waiting&&noticeTarget.id==='codex:mac:'+session.sessionId&&state.messageReadRenderReady.has(getSessionKey(session))){
      const ticket=noticeTarget;
      ticket.waiting=false;
      requestAnimationFrame(()=>locateNotice(ticket));
    }
    managedComposer.timeline.insert('codex:mac:'+session.sessionId,descriptors);
    managedComposer.timeline.seen();
    // Place the note before the answer it belongs to, including a partial
    // reply. Keep reconciliation and scroll restoration in the upstream log.
    for(let i=1;i<descriptors.length;i++){
      const note=descriptors[i],answer=descriptors[i-1];
      if(answer.isReply&&note.key.startsWith('mio|')&&note.build().classList.contains('mi-beside')){
        descriptors[i-1]=note;
        descriptors[i]=answer;
      }
    }
  }
  function applyReference(session,payload){
    MioReply.apply(session,payload);
    payload.text=transfer.wrap(session,payload.text,payload.clientRequestId);
    if(codexItem()?.id!=='codex:mac:'+session.sessionId)return;
    const note=managedComposer?.reference();
    if(note)payload.text+='\n\n'+note;
  }
  function sent(session){
    MioReply.sent(session);transfer.sent(session);
    managedComposer?.timeline.clear('codex:mac:'+session.sessionId);
  }
  const start=MioStart({api,node,button,names,menu,face,open,notify,items,originals,visible:()=>room.selected()});
  const transfer=MioTransfer({node,button,dialog,open,start,drafts,originalInput,notify,face,names,resolve,addresses,pin,pinReason});
  const threads=MioThreadActions({node,button,api,menu,notify,dialog,names,face,open,nav,active,items,
    originals,remember,rename,pin,pinReason,edit,transfer,resolve,runtimeMenu,selected,byId,attentionRows});
  function settleDraft(id,draft,result){
    if(drafts.get(id)!==draft)return;
    const view=panes.get(id)||(selected()===id?room:null);
    view?.syncDraft(result);
  }
  const shared={node,button,api,face,names,tools,composer,context,open,notify,remember,start,connectionLine,clock,settleDraft,
    details,materialize,member:person,menu,threads,transfer,drafts};
  let room=MioConversationView(shared);
  const release=id=>{panes.delete(id);MioBoard.syncOutputs(0)};
  function moveNavigation(from,to){
    const travel=from.header.querySelector('.mio-travel');
    if(travel)to.header.firstChild.after(travel);
  }
  function mount(key,pane,carry){
    if(room.selected()?.id===key){
      const view=room;
      room=MioConversationView(shared);moveNavigation(view,room);
      panes.set(key,view);view.attachPane(pane,release);return view;
    }
    const view=MioConversationView({...shared,pane,unmount:release});
    panes.set(key,view);
    view.show(items.get(key)||originals.get(key),carry).catch(notify);
    return view;
  }
  function promote(key){
    const view=panes.get(key);if(!view)return false;
    moveNavigation(room,view);room.dispose();room=view;panes.delete(key);
    view.attachPane(null);sessionStorage.setItem('mio.open',key);nav();MioBoard.syncOutputs(0);
    return true;
  }
  function paneAction(id,kind,anchor){
    const x=id?items.get(id)||originals.get(id):codexItem();
    if(!x)return;
    if(kind==='runtime')return runtimeMenu(x,anchor);
    if(kind==='members')return MioSide.open('members',anchor);
    if(kind==='rename'&&x.kind==='chat')return rename(x);
    if(kind==='changes')return showChanges(x,anchor);
  }
  // The members panel belongs to whichever conversation has the focus.
  function facing(){
    if(root.classList.contains('mb-open'))return {};
    const key=root.classList.contains('mio-split')&&MioBoard.focused();
    if(!key)return selected()?{x:room.selected(),target:room.target}:{x:codexItem(),target:managedComposer};
    const view=panes.get(key);
    if(view)return {x:view.selected(),target:view.target};
    const card=MioBoard.focusedCard();
    if(card?.kind==='chat'){
      const x=codexItem();
      return x&&getSessionKey(card.session)===getSessionKey(current)?{x,target:managedComposer}:{};
    }
    return {x:items.get(key)||card&&{id:key,kind:'terminal',provider:card.type,host:card.host,cwd:card.cwd,title:card.title}};
  }
  function setupMembers(){
    MioMembers.setup({node,button,person:identity,face,names,open,notify,rounds,edit,pin,pinReason,savedPeer,reconnectPeer,
      changes:(only,anchor)=>showChanges(facing().x,anchor,only),
      timeline:()=>facing().target?.timeline,
      source(){const {x}=facing();return x?.host==='mac'||x?.kind==='terminal'?memberDialog(x):null},
      // A remote terminal can show a manual exchange. It cannot join a
      // local project by folder name or grant access to a local contact.
      roster(x){
        if(x.host!=='mac')return [];
        const roster=new Map();
        for(const y of visiblePeers(x))roster.set(y.id,{...y,...identity(y.id)});
        for(const y of offline(x)){
          const id=y.resumeId||'offline:'+y.contact;
          roster.set(id,{...y,id,available:false});
        }
        // Showing a teammate here is not permission to send to them.
        const me=identity(x.id);
        const j=rounds.get(me?.team);
        if(j?.ids.includes(x.id)){
          for(const id of j.ids){
            const y=identity(id);
            if(y&&id!==x.id&&id!==x.native&&y.cwd===x.cwd&&!roster.has(id))roster.set(id,y);
          }
          for(const id of j.reconnect||[])if(!roster.has(id))roster.set(id,savedPeer(id,j.id));
        }
        const related=p=>p.team===me?.team||p.groupId===me?.team;
        return me?.team?[...roster.values()].sort((a,b)=>Number(related(b))-Number(related(a))):[...roster.values()];
      },
      canMention:()=>!!facing().target,
      mention(x){
        const {target}=facing();
        return target?target.followUp(x):notify('请先打开一段对话。');
      },
      invite:(x,anchor)=>invites(x,menu(anchor,'mi-address')),
      forget:y=>api('forget',{contact:y.contact}),
      drag:(el,entry)=>MioBoard.bindDrag(el,entry)});
    let working=new Set();
    MioSide.register('changes',{
      enabled:()=>{
        const {x}=facing();
        return x?.host==='mac'&&!!x.cwd&&(x.kind==='history'?inspectable(x):items.has(x.id));
      },
      open:from=>showChanges(facing().x,from),
      follow(){
        const {x}=facing();
        // Whoever just stopped working in this folder may have left new changes.
        const before=working;
        working=new Set([...items.values()].filter(y=>y.cwd===x.cwd&&MioStatus.read(y).live).map(y=>y.id));
        if(MioChanges.owner()!==x.id)showChanges(x);
        else if([...before].some(id=>!working.has(id)))MioChanges.refresh();
      },
      release:MioChanges.release
    });
  }
  function relation(id){
    const links=exchangeFor(id);
    if(!links)return;
    const outgoing=links.out.find(e=>e.r.state==='attention')||links.out[0];
    const {j,r}=outgoing||links.incoming;
    const target=outgoing?r.to:r.from;
    const name=k=>exchangeName(j,k);
    let text=r.acceptedAt?'正在答复 '+name(target):'来自 '+name(target)+' 的任务';
    if(outgoing){
      const same=links.out.every(e=>e.j===j&&e.r.batch===r.batch);
      const rows=links.out.map(e=>e.r);
      if(same&&(rows.length===1||r.batchDone!=null))text=MioBoard.exchanges.progress(rows,name);
      else text='等 '+[...new Set(links.out.map(e=>exchangeName(e.j,e.r.to)))].join('、')+' 答复';
    }
    return {id:target,outgoing:!!outgoing,at:r.created||r.at,text};
  }
  function didExit(){
    room.syncDraft();
    MioPreview.syncQuote();
    if(selected()&&room.selected().unread)room.fetchLatest();
  }
  document.addEventListener('DOMContentLoaded',async()=>{
    byId('toggle-new-session-button').addEventListener('click',e=>{
      if(state.selectedHostId!=='mac')return;
      e.stopImmediatePropagation();e.preventDefault();
      start.start();
    },true);
    threads.header();
    addEventListener('hashchange',()=>threads.link());
    managedTools=tools();
    byId('dual-menu').before(managedTools);
    updateContinuity();setInterval(updateContinuity,1000);
    const mark=node('span','mi-avatar');mark.id='mi-codex-identity';byId('dual-caption').before(mark);
    // The same line as the other two: a face, the title, its project.
    const folder=node('span','mi-folder');folder.id='mi-codex-folder';byId('dual-caption').after(folder);
    managedComposer=composer(codexItem,byId('input-text'),undefined,
      ()=>!selected()&&!document.documentElement.classList.contains('mb-open'));
    document.querySelector('.dual-tools')?.after(managedComposer.button);
    byId('input-form').prepend(managedComposer.timeline.quote,managedComposer.chips);
    managedComposer.timeline.listen(()=>{
      if(!selected()&&getSelectedSession())renderTranscript();
    });
    setupMembers();
    bind(getSelectedSession());
    MioBoard.syncOutputs(0);
    inventory().catch(notify);
    setInterval(watchNative,5000);
    document.addEventListener('visibilitychange',()=>{watchNative();managedComposer.timeline.seen()});
    (initial||=reload()).catch(notify);
  });
  return {person,identity,memberId:key=>memberDialog(person(key))?.id,conversationGroup,face,savedPeer,terminalTarget,threads,transfer,codexActions,attentionRows,notificationEvent,entries:()=>items,open,openNotification,restore,isChat,terminalCount,waitingTerminals,taskTitle,writer,edit,receive,watch,selected,synced,bind,merge,boardDialogs,inventory,row,positionRow,groupStrip,decorate,reading,calls,callName,callFaces,
    fileView,projectFiles:paths.read,searchFiles:(cwd,text)=>api('grep',{cwd,text}),notify,currentId,mount,promote,paneAction,relation,runtimeMenu,menu,beforeSplit:()=>room.capturePosition(),entry:id=>items.get(id)||originals.get(id),historyEntry,ordinary:()=>room.selected(),participants,didExit,canQuoteFile,quoteTarget,quoteFile,attachFiles,suggest,rosterReady:()=>ready&&!restorePending,
    close,start:start.start,directCodex,delivery,projectEvents,applyReference,sent,cwd:()=>room.selected()?.cwd};
})();
