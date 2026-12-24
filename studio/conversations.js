// Project conversations share navigation and a live contact list with the
// native windows. Only a user action ever resolves an old thread for writing.
window.MioTalk=(()=>{
  if(new URLSearchParams(location.search).get('mio')==='remote'||matchMedia('(max-width:720px)').matches)return;
  const root=document.documentElement;
  const byId=id=>document.getElementById(id);
  const names={codex:'Codex',claude:'Claude',agy:'Antigravity'};
  const items=new Map(),originals=new Map(),rounds=new Map(),managed=new Map();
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
  const urgent=node('div','mi-urgent');
  const context=x=>({hostId:x.host||'mac',cwd:x.cwd,dialogId:x.id});
  const active=x=>['busy','working','approval','thinking'].includes(x?.state);
  let current,managedTools,managedComposer;
  let refreshFrame,noticeTimer,syncVersion=0,fullAccess=false;
  let restoreKey=sessionStorage.getItem('mio.open'),restorePending=true,initial,initialInventory,overviewFrame;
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
  function face(x,size=23){
    return MioPeople.portrait({provider:x.provider,id:x.contact||x.id,name:x.alias||'',avatar:x.avatar,pinned:x.pinned},size);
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
  function connectionLine(hostId,busy,key,thread){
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
    trackHosts(clock.now);
    if(ready)window.MioNotify?.update(overviewRows);
    if(!document.hidden){
      for(const tick of clock.active)tick();
      document.querySelectorAll('#session-list .dual-time[data-started]').forEach(showTime);
    }
    room.updateConnection();
    for(const view of panes.values())view.updateConnection();
    const line=byId('mi-codex-connection'),session=getSelectedSession();
    if(line){
      const text=session?connectionLine(session.hostId,codexBusy(session),getSessionKey(session),session.nativeThreadId||session.sessionId):'';
      if(line.textContent!==text)line.textContent=text;
      line.hidden=!text;
    }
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
  function scheduleOverview(){
    if(overviewFrame||absorbing)return;
    overviewFrame=requestAnimationFrame(()=>{
      overviewFrame=0;room.refreshOverview();
    });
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
      rows.set(x.id,{item:x,name:display.alias||display.title||names[x.provider],project:pathLeaf(x.cwd||''),
        description:label||'请在原对话处理待确认事项',at:at||x.updated||x.started,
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
        add(x,label||'请处理原终端里的提示','pty/'+at,at,turn);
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
          add(x,r.reason||'请处理原终端里的提示',j.id+'/'+r.no,r.at,r.created);
      }
      for(const r of j.deliveryIssues||[]){
        if(!j.ids.includes(r.owner))continue;
        const label=r.kind==='return'?'答复未送回，请查看往来':r.kind==='task'?'消息未送出，请查看往来':
          r.acceptedAt?'已接收，请核对原对话的答复':'送达情况待核对，请勿重复发送';
        const key=j.id+'/'+r.no;
        add(items.get(r.owner),label,key,r.at,key,{id:j.id,no:r.no,kind:r.kind});
      }
    }
    return [...rows.values()].sort((a,b)=>b.at-a.at||a.item.id.localeCompare(b.item.id));
  }
  function overviewRows({notifications=false}={}){
    const waiting=new Map(),assigned=new Map(),latest=new Map();
    for(const j of rounds.values()){
      for(const row of j.latestAssignments||[]){
        if(!latest.has(row.to)||latest.get(row.to).at<row.at)latest.set(row.to,row);
      }
      if(j.phase==='stopped')continue;
      const activeRows=new Set((j.active||[]).map(r=>r.no));
      for(const row of j.active||[]){
        const rootId=row.root||(row.direct||!row.from?row.to:row.from);
        if(!assigned.has(rootId)||assigned.get(rootId).created>row.created)assigned.set(rootId,row);
        if(row.from&&!row.direct&&rootId!==row.to&&(row.from===rootId||!activeRows.has(row.parentNo))){
          const member=items.get(row.to);
          const label=member?.alias||j.aliases?.[row.to]||member?.title||j.labels?.[row.to]||names[row.to.split(':')[0]];
          const entry=waiting.get(rootId)||{names:new Set(),at:row.created};
          entry.names.add(label);entry.at=Math.min(entry.at,row.created);waiting.set(rootId,entry);
        }
      }
    }
    const attention=attentionRows(),blocked=new Set(attention.map(row=>row.item.id));
    const groups=[{key:'attention',title:'等你定',rows:attention},{key:'returned',title:'刚交回',rows:[]},{key:'working',title:'正在做',rows:[]}];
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
    for(const x of items.values()){
      if(x.archived||x.host!=='mac'||x.origin||blocked.has(x.id))continue;
      const assignment=assigned.get(x.id),wait=waiting.get(x.id);
      let result=x.userResult,started=x.userTurn&&active(x)?x.started:0,progress=x.progress,progressAt=x.progressAt;
      let running=false,turn=x.started,personal=x.userTurn;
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
        if(runtime&&runtime.activeTurnId&&runtimeIsActive(runtime)&&(!assignment||assignment.direct||assignment.root===x.id)){
          const turnStart=stamp(MioStream.turnStartedAt(session,runtime));
          const delegated=turnStart&&prior&&!personalAssignment(prior)&&turnStart<=prior.at||
            [...rounds.values()].some(j=>(j.active||[]).some(r=>r.to===x.id&&r.root!==x.id));
          if(delegated)personal=false;
          if(!delegated){
            running=true;started=turnStart;
            if(!notifications){
              const action=getProjectedThinkingActivities(session).findLast(a=>a.turnId===runtime.activeTurnId&&!a.final);
              progress=({command:'执行命令',file:'修改文件',tool:'使用工具',search:'检索网页',agent:'调用子任务',
                reasoning:'正在思考',plan:'制定计划'})[action?.category||action?.kind]||progress||'正在处理';
              progressAt=stamp(action?.timestamp||runtime.updatedAt);
            }
          }
        }
      }
      if(assignment)started=started||assignment.acceptedAt||assignment.submittedAt||assignment.created;
      const displayName=x.alias||x.title||names[x.provider];
      const base={item:x,name:displayName,project:pathLeaf(x.cwd||''),turn,personal};
      if(result?.state==='failed'){
        groups[0].rows.push({...base,description:result.reason||'本轮未完成，请查看对话',at:result.at,seq:result.seq});
      }else if(wait||started||running){
        if(notifications)continue;
        const action=wait?'在等 '+[...wait.names].join('、'):progress||assignment?.reason||'正在思考';
        groups[2].rows.push({...base,description:action,started:started||wait?.at,at:progressAt||assignment?.at||wait?.at||x.updated||started});
      }else if(result?.state==='done'){
        const conclusion=notifications?'':MioBoard.brief(result.answer||'',true,120);
        groups[1].rows.push({...base,description:conclusion==='查看原文'?'答复已完成，查看原文':conclusion,at:result.at,receiptId:result.receiptId,seq:result.seq});
      }
    }
    if(!notifications)for(const group of groups)group.rows.sort((a,b)=>b.at-a.at||a.item.id.localeCompare(b.item.id));
    return groups.filter(g=>g.rows.length);
  }
  function overviewPriority(){
    return overviewRows().some(g=>g.key!=='working');
  }
  function since(at,short=false){
    const seconds=Math.max(0,Math.floor((Date.now()-at)/1000));
    if(seconds<60)return short?'':'刚刚';
    if(seconds<3600)return Math.floor(seconds/60)+' 分钟'+(short?'':'前');
    if(seconds<86400)return Math.floor(seconds/3600)+' 小时'+(short?'':'前');
    return Math.floor(seconds/86400)+' 天'+(short?'':'前');
  }
  // Only addresses cross the desktop bridge. A retry can reuse the same
  // group/number, so a delivery also carries its original event time.
  function notificationEvent(row){
    if(row.receiptId)return {receiptId:String(row.receiptId)};
    if(row.seq)return {seq:String(row.seq)};
    if(row.requestId!=null)return {kind:row.delivery?.kind||'pending',requestId:String(row.requestId),at:String(row.at)};
    return {};
  }
  function openOverviewRow(row){
    return openNotification(row.item.id,notificationEvent(row));
  }
  function renderOverview(target,expanded){
    const groups=overviewRows().map(group=>({...group,rows:group.rows.map(row=>({...row,
      line:row.description,time:group.key==='working'?row.started?since(row.started,true):'':row.at?since(row.at):''}))}));
    const signature=JSON.stringify(groups.map(g=>[g.key,expanded.has(g.key),g.rows.map(r=>[
      r.item.id,r.item.contact,r.item.avatar,r.item.pinned,r.requestId,r.name,r.project,r.line,r.time
    ])]));
    if(target.signature===signature)return groups.length>0;
    target.signature=signature;
    const scroll=target.scrollTop,focused=target.contains(document.activeElement)?document.activeElement.dataset.overviewKey:'';
    target.replaceChildren();
    for(const group of groups){
      const section=node('section','mi-task-group');section.dataset.kind=group.key;
      section.append(node('h3','',group.title));
      const rows=expanded.has(group.key)?group.rows:group.rows.slice(0,5);
      for(const row of rows){
        const b=node('button','mi-task-row');b.type='button';b.dataset.overviewKey=row.item.id;
        const avatar=face(row.item,26),content=node('span','mi-task-content'),label=node('span','mi-task-name',row.name);
        const desc=node('span','mi-task-description',row.line);desc.title=row.line;
        content.append(label,desc);
        const project=node('span','mi-task-project',row.project);project.title=row.item.cwd||'';
        b.append(avatar,content,project,node('time','mi-task-time',row.time));
        b.onclick=()=>openOverviewRow(row).catch(notify);
        section.append(b);
      }
      if(group.rows.length>5){
        const more=button(expanded.has(group.key)?'收起':'还有 '+(group.rows.length-5)+' 项','',()=>{
          if(expanded.has(group.key))expanded.delete(group.key);else expanded.add(group.key);
          renderOverview(target,expanded);
        },true);
        more.classList.add('mi-task-more');more.dataset.overviewKey=group.key;
        more.setAttribute('aria-expanded',String(expanded.has(group.key)));
        section.append(more);
      }
      target.append(section);
    }
    target.scrollTop=scroll;
    if(focused)[...target.querySelectorAll('[data-overview-key]')].find(b=>b.dataset.overviewKey===focused)?.focus({preventScroll:true});
    return groups.length>0;
  }
  function nav(){
    if(refreshFrame||dragging)return;
    refreshFrame=requestAnimationFrame(()=>{
      refreshFrame=0;
      updateUrgent();
      if(!root.classList.contains('mb-open'))renderConversationNav();
      MioMembers.follow();
    });
  }
  const core=x=>[x.id,x.title,x.alias,x.avatar,x.position,x.pinned,x.archived,x.trashed,x.updated,x.state,x.progressKind,x.started,x.disconnected,x.herdr?.state,x.herdr?.kind,x.herdr?.turn,x.pending?.id,x.native,x.unread,x.available,
    (x.helpers||[]).map(h=>h.id+h.state).join()].join('\x00');
  function refreshContacts(){
    if(current&&managedTools)bind(current);
    room.syncContacts();
    for(const v of panes.values())v.syncContacts();
  }
  function remember(x){
    const old=items.get(x.id);
    if(x.removed){
      items.delete(x.id);
      if(old?.kind==='managed')managed.delete(old.sessionId);
    }else{
      items.set(x.id,x);
      if(x.kind==='managed')managed.set(x.sessionId,x);
    }
    const renamed=old?.alias!==x.alias||old?.avatar!==x.avatar;
    if(renamed)MioBoard.identityChanged(x.id);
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
    scheduleOverview();MioMembers.follow();
  }
  function receive(event){
    if(event.person){
      const x=event.person,previous=items.get(x.id);
      remember(x);
      if(x.kind==='terminal'||previous?.kind==='terminal')MioBoard.countTerminals();
      if(x.removed&&previous?.pinned)reload().catch(notify);
      if(x.contact)inactive=inactive.filter(m=>m.contact!==x.contact);
      if(x.started&&x.started!==previous?.started){
        if(x.id===selected())room.fetchLatest();
        panes.get(x.id)?.fetchLatest();
      }
    }else if(event.contacts)reload().catch(notify);
    else if(event.dialog){
      room.receive(event);
      panes.get(event.dialog)?.receive(event);
    }
    else if(event.round){
      const j=event.round;
      if(j.mode!=='team'||rounds.get(j.id)?.version>=j.version)return;
      rounds.set(j.id,j);exchanges=null;scheduleOverview();nav();MioMembers.follow();
      room.tick();for(const v of panes.values())v.tick();
      room.target.sync();managedComposer?.sync();
      for(const v of panes.values())v.target.sync();
    }
    if(event.person?.pending||event.person?.userResult||event.round)window.MioNotify?.update(overviewRows);
  }
  function absorb(data){
    const first=!ready;
    fullAccess=data.fullAccess;inactive=data.inactive;ready=true;
    absorbing=true;
    const online=new Set(data.items.map(x=>x.id));
    for(const id of items.keys())if(!online.has(id))remember({id,removed:true});
    for(const x of data.items)remember(x);
    rounds.clear();exchanges=null;MioBoard.countTerminals();
    for(const j of data.groups)if(j.mode==='team')rounds.set(j.id,j);
    absorbing=false;
    if(first)nav();
    window.MioNotify?.update(overviewRows,first);
    transfer.refreshLinks();refreshContacts();scheduleOverview();MioMembers.follow();
  }
  async function reload(){
    const stamp=++syncVersion;
    const data=await MioBoard.api('dialogs');
    if(stamp===syncVersion)absorb(data);
  }
  function synced(first,id){
    if(first)window.MioNotify?.reset();
    if(first&&ready)reload().catch(notify);
    if(id&&id===watch()){
      // Contact and activity transitions arrive even without a transcript
      // subscription. Only a running turn can have streamed across this gap.
      for(const view of [room,...panes.values()]){
        const current=view.selected();
        if(current?.kind==='chat'&&(first||active(current)))view.fetchLatest();
      }
    }
  }
  function source(row){
    return {...row,id:row.provider+':mac:'+row.id,thread:row.id,kind:'history',host:'mac',
      updated:Date.parse(row.updatedAt),state:row.active?'busy':'idle'};
  }
  async function inventory(refresh=false){
    const rows=await MioBoard.api('inventory?host=mac'+(refresh?'&refresh=1':''));
    originals.clear();
    for(const row of rows){const item=source(row);originals.set(item.id,item)}
    nav();
  }
  async function historyEntry(id){
    await (initialInventory||=inventory());
    return originals.get(id);
  }
  async function details(item){
    const result=source(await MioBoard.api('detail?host=mac&provider='+item.provider+'&id='+encodeURIComponent(item.thread)));
    originals.set(item.id,result);
    return result;
  }
  function currentGroup(group){
    if(group.hostId!=='mac')return;
    const target=group.preferredSession;
    return managed.get(target?.sessionId)||group.sessions?.map(s=>managed.get(s.sessionId)).find(Boolean);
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
  function merge(groups){
    scheduleOverview();
    const linked=new Set(),pinned=new Map(),out=[];
    function add(x){
      const date=new Date(x.updated).toISOString();
      out.push({conversationKey:x.id,hostId:x.host,cwd:x.cwd,title:x.title,person:x,dialog:true,
        latestAgentMessage:[x.preview,x.alias,x.position,x.description,names[x.provider]].filter(Boolean).join(' '),
        lastUpdatedAt:date,createdAt:x.created?new Date(x.created).toISOString():date,
        messageCount:x.count,liveCount:Number(active(x)),totalCount:1});
    }
    for(const x of items.values()){
      if(x.kind==='chat'){
        if(x.thread)linked.add(x.provider+':mac:'+x.thread);
        if(!x.archived)add(x);
      }else if(x.kind==='terminal'&&x.pinned&&!x.origin){
        if(x.thread){
          const key=x.provider+':'+x.host+':'+x.thread;
          linked.add(key);pinned.set(key,x);
        }
        linked.add(x.id);add({...x,title:x.title||x.alias});
      }
    }
    // A live member may also be indexed as a native CLI transcript.
    // Keep every other host, project, managed or active variant accessible.
    for(const g of groups){
      const entry=currentGroup(g);
      const owner=pinned.get('codex:'+g.hostId+':'+g.conversationKey);
      if(owner&&!entry&&!g.liveCount&&owner.cwd===g.cwd&&g.sessions.every(x=>
        ['rollout','cli'].includes(x.source)&&(x.nativeThreadId||x.sessionId)===owner.thread))continue;
      out.push(entry?{...g,person:entry,latestAgentMessage:[g.latestAgentMessage,entry.alias,entry.position,entry.description].filter(Boolean).join(' ')}:g);
    }
    for(const x of originals.values())if(!linked.has(x.id))add(x);
    return threads.views(out);
  }
  function updateUrgent(){
    if(!ready)return;
    const pending=attentionRows();
    const key=JSON.stringify(pending.map(r=>[r.item.id,notificationEvent(r),r.name,r.description]));
    if(urgent.key===key)return;
    urgent.key=key;urgent.replaceChildren();
    if(!root.hasAttribute('data-mio-child'))window.webkit?.messageHandlers?.mioInbox?.postMessage(MioNotify.pending(pending));
    if(!pending.length)return;
    const b=button('等你处理','bell',()=>{
      if(pending.length===1)return openOverviewRow(pending[0]);
      const box=menu(b,'mi-address');
      for(const row of pending){
        const act=button(row.name,'',()=>{box.hidePopover();return openOverviewRow(row)});
        const label=node('span','mi-name',row.name);
        label.append(node('small','',row.description));
        act.append(face(row.item,23),label);
        box.append(act);
      }
    },true);
    b.append(node('small','',pending.length));urgent.append(b);
  }
  // Sidebar and member notes use the same Dockview external drag payload.
  function dragSource(group,el){
    const session=group.preferredSession;
    const entry=group.dialog?group.person:session&&{id:'codex:'+session.hostId+':'+session.sessionId,sessionId:session.sessionId,host:session.hostId};
    if(entry)MioBoard.bindDrag(el.querySelector('.conversation-card-top')||el,entry);
  }
  function working(x){
    return (active(x)||x.herdr?.state==='working')&&!x.pending&&x.state!=='approval'&&x.herdr?.state!=='blocked'&&
      x.progressKind!=='retry'&&!x.native&&!x.disconnected;
  }
  // Index active exchanges once per round update. Sidebar refreshes and
  // terminal headers read the same directed edges, even in a large history.
  let exchanges;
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
  function decorate(group,el){
    dragSource(group,el);
    threads.row(group,el);
    const x=group.person||{provider:'codex'};
    const unread=el.querySelector('.conversation-unread-button');
    const label=el.querySelector('.title');
    if(x.pinned){
      label.textContent=x.alias;
      el.classList.add('mi-member');
      el.title=[x.alias,x.position,x.description,x.title,names[x.provider],x.cwd].filter(Boolean).join('\n');
    }
    const mark=face(x,x.pinned?22:15);
    if(unread){
      // The button targets the specific unread variant, which may differ
      // from the session opened by clicking the rest of this row.
      unread.append(mark);
    }else{
      mark.classList.add('mi-marker');
      el.prepend(mark);
    }
    const waiting=x.pending||x.state==='approval'||x.herdr?.state==='blocked';
    const failed=x.state==='failed'||x.state==='interrupted'||x.herdr?.state==='error';
    const retry=x.progressKind==='retry';
    const live=working(x);
    mark.classList.toggle('mi-running',live);
    const flag=waiting?'等你':failed?'未完成':x.native?'终端':x.disconnected?'重连中':retry?'重试中':live?'处理中':unread||x.unread?'新回复':'';
    const split=MioBoard.panelState(group);
    const route=MioBoard.route();
    if(route==='terminals')el.classList.remove('active');
    else if(route?.startsWith('windows/'))el.classList.toggle('active',!!split?.focused);
    el.classList.toggle('mio-split-member',route==='terminals'?!!split?.focused:!!split&&!split.focused);
    if(flag){
      const badge=el.querySelector('.dual-time');
      badge.textContent=flag;
      badge.dataset.flag=waiting||failed||retry?'attention':flag==='新回复'?'unread':'active';
      if(live&&x.started){
        badge.dataset.started=x.started;
        badge.dataset.host=group.hostId;
        showTime(badge);
      }
    }else if(split&&!split.focused)el.querySelector('.dual-time')?.replaceChildren(DualIcon('columns-2',13));
  }
  function showTime(el){
    const offline=root.classList.contains('mio-reconnecting')||getHost(el.dataset.host)?.online===false;
    const secs=Math.max(0,Math.floor((clock.now-Number(el.dataset.started))/1000));
    const label=offline?'重连中':Math.floor(secs/60)+':'+String(secs%60).padStart(2,'0');
    if(el.textContent!==label)el.textContent=label;
    el.toggleAttribute('data-reconnecting',offline);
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
    const route=MioBoard.route();
    const people=groups.map(g=>{
      const x=g.person,s=g.sessions?.find(s=>s.sessionId===x.sessionId);
      const runtime=s&&(getRuntimeForSession(s)||s.runtime||{});
      const waiting=x.pending||x.state==='approval'||x.herdr?.state==='blocked'||runtime&&(
        runtime.waitingOnApproval||runtime.waitingOnUserInput||['waiting-approval','waiting-user-input'].includes(runtime.phase)||
        getRequestsForSession(s).some(r=>r.status==='pending'&&(!r.payload?.turnId||r.payload.turnId===runtime.activeTurnId)));
      const live=!waiting&&(s?MioStream.running(s):working(x));
      const started=live&&stamp(s?MioStream.turnStartedAt(s,runtime):x.started);
      const unread=x.unread||g.threadPrefs?.unread||s&&getUnreadTargetForGroup(g);
      const selected=route==='terminals'||route?.startsWith('windows/')?MioBoard.panelState(g)?.focused:chosen(g);
      const prompt=waiting&&(x.herdr?.kind==='auth'?'等你登录':x.herdr?.kind==='question'||runtime?.waitingOnUserInput?'等你回答':'等你允许');
      return {g,x,prompt,live,started,unread,selected,open:e=>open(x.id,undefined,{add:e.metaKey})};
    });
    const waiting=people.filter(p=>p.prompt);
    row.classList.toggle('active',people.some(p=>p.selected));
    // Reserve endpoints for live calls. The order of visible faces stays
    // stable when output timestamps, unread receipts or timers change.
    const visible=new Set(people.filter(p=>calling(p.g)));
    // Three portraits alone are narrower than two portraits plus "+1".
    const slots=people.length>3?limit:3;
    const selected=people.find(p=>p.selected);
    if(selected&&visible.size<slots)visible.add(selected);
    for(const p of people)if(visible.size<slots)visible.add(p);
    const faces=node('span','mi-position-people');
    row.append(faces);
    for(const p of people.filter(p=>visible.has(p))){
      const {g,x,prompt,live,unread,selected}=p;
      const b=button([x.alias,prompt||live&&'处理中',unread&&'未读'].filter(Boolean).join(' · '),'',p.open);
      b.className='mi-position-face';
      if(selected)b.setAttribute('aria-current','page');
      if(unread)b.dataset.unread='';
      if(prompt)b.dataset.waiting='';
      const mark=face(x,22);
      mark.classList.toggle('mi-running',live);
      b.append(mark);faces.append(b);
      DualView.restoreEntry(g,b);
    }
    if(people.length>visible.size){
      const rest=people.filter(p=>!visible.has(p));
      const more=button('展开 '+rest.map(p=>p.x.alias).join('、'),'',toggle);
      more.className='mi-position-more';more.textContent='+'+rest.length;
      if(rest.some(p=>p.unread))more.dataset.unread='';
      if(rest.some(p=>p.live))more.classList.add('mi-running');
      if(rest.some(p=>p.selected))more.setAttribute('aria-current','page');
      row.append(more);
    }
    const one=waiting.length===1&&waiting[0];
    const title=one?one.x.alias+one.prompt:waiting.length?waiting.length+' 人等你确认':position;
    const label=button(title,'',one?one.open:toggle,true);
    label.title=title===position?'展开'+position+'的成员':position+' · '+title;
    label.className='mi-position-title';
    if(!one)label.ariaExpanded='false';
    if(waiting.length)label.dataset.waiting='';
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
    if(key?.startsWith('draft:')){
      const item=JSON.parse(sessionStorage.getItem('mio.fresh.'+key)||'null');
      if(item)start.stored.set(key,item);
    }
    // An explicit refresh belongs to the open conversation. A fresh
    // launch may start on the inbox when another member needs attention.
    if(MioBoard.route())return;
    if(performance.getEntriesByType('navigation')[0]?.type!=='reload'&&overviewPriority()){
      if(state.selectedHostId!=='mac'&&!await setSelectedHost('mac'))return;
      const fresh=start.stored.get(key)||start.draft(items.get(key)?.cwd);
      if(fresh)await open(fresh.id);
      return;
    }
    if(items.get(key)?.kind==='chat'||start.stored.has(key))await open(key);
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
    const x=items.get(id)||start.stored.get(id)||originals.get(id);
    if(!x||x.archived)return false;
    threads.readHere(x.id);
    if(x.kind!=='draft'&&await MioBoard.routeDialog(x,{...options,carry}))return true;
    if(x.kind==='terminal'){await MioBoard.visit(id);return true}
    if(x.kind==='managed'){
      const session=state.sessions.find(s=>s.hostId==='mac'&&s.sessionId===x.sessionId);
      if(!session)return false;
      await selectSession(session,{trusted:true});return true;
    }
    if(state.selectedHostId!=='mac'&&!await setSelectedHost('mac'))return false;
    if(!getHost('mac'))return false;
    if(selected()!==id)MioChanges.close();
    MioBoard.hide();
    const showing=room.show(x,carry);
    MioBoard.syncOutputs(0);
    nav();MioNavigation.changed();
    if(x.kind==='chat'||x.kind==='draft')sessionStorage.setItem('mio.open',id);else sessionStorage.removeItem('mio.open');
    await showing;
    MioPreview.syncQuote();
    return true;
  }
  function close(){
    if(!selected())return;
    room.close();MioChanges.close();sessionStorage.removeItem('mio.open');
    nav();MioBoard.syncOutputs();MioNavigation.changed();
  }
  async function materialize(x){
    if(x.kind==='chat'||x.kind==='terminal'||x.kind==='managed')return x;
    if(x.kind==='draft'){
      const {provider,cwd,profileId,configId,model,effort}=x;
      const result=await api('new',{provider,cwd,profileId,configId,model,effort,title:x.transfer?x.title:undefined});
      remember(result);start.stored.delete(x.id);
      return result;
    }
    if(x.provider==='codex'){
      const session=x.session;
      if(!session||session.hostId!=='mac')throw Error('请在本机对话里选择成员。');
      const live=session.live?session:await resumeFromHistory({session,selectAfterStart:false});
      if(!live)throw Error('原对话尚未连接。');
      if(!managed.has(live.sessionId))await reload();
      const actual=managed.get(live.sessionId);
      if(!actual?.available)throw Error(actual?.reason||'原连接没有成员工具。请用可写的本机对话。');
      return actual;
    }
    const result=await api('resume',{provider:x.provider,thread:x.thread});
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
  // Project membership lets peers send work. Always confirm before opening
  // a historical session or changing its permissions.
  const pin=edit;
  function pinReason(x){
    if(x.forkPending)return '在分支中发送第一条消息后可添加成员';
    if(x.kind==='history'&&!x.canResume)return x.resumeReason||'这段记录只支持预览';
  }
  function memberName(x,others){
    const text=MioBoard.brief(x.title||'',false,20).replace(/[@/\\\s]+/g,' ').trim()
      .replace(/^(?:请帮我|帮我|麻烦你)\s*/,'').split(/[，。！？；,!?;…]/)[0].trim();
    const base=!text||['新对话','查看原文','展开查看引文',names[x.provider]].includes(text)?'项目对话':text;
    const used=new Set(others.map(p=>p.alias.toLowerCase()));
    let name=base;
    for(let i=2;used.has(name.toLowerCase());i++)name=base+' '+i;
    return name;
  }
  function edit(key,source){
    const x=typeof key==='object'?key:person(key);
    if(!x)return notify('这段对话已关闭。');
    if(x.native&&person(x.native)?.origin===x.id)return edit(x.native,source);
    // A project pin made in the sidebar has no inviter. Only a specific
    // conversation's invitation can establish this relationship.
    const from=source?.host==='mac'&&source.cwd===x.cwd&&source.id!==x.id&&
      (source.kind==='draft'?source.provider!=='codex':source.kind!=='history')?source:null;
    const {field,actions,error,save,run,show}=dialog(x.pinned?'编辑成员':'添加项目成员');
    const others=[...peers(x),...offline(x)];
    const busy=new Set(others.map(p=>p.avatar));
    const faces=MioPeople.choices();
    let choice=x.pinned?x.avatar:faces.find(c=>!busy.has(c.id))?.id;
    const suggested=x.alias||memberName(x,others);
    const name=field('称呼',suggested,36,suggested);
    const position=field('定位（选填）',x.position,12,'同定位的头像会叠放');
    const profile=node('div','mi-member-labels');
    name.parentElement.before(profile);
    profile.append(name.parentElement,position.parentElement);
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
    const note=node('p','mi-hint','允许「'+pathLeaf(x.cwd)+'」里的对话向它派发任务。只共享指定消息和答复。');
    if(from)note.textContent='项目里的对话可以向它派任务。它会看到 '+names[from.provider]+' 是邀请人，结果会送回实际派单的对话。';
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
      const fields=[profile,description.parentElement,caption,gallery];
      for(const el of fields)el.hidden=true;
      const customize=button('修改称呼、定位或头像','pencil-line',()=>{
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
    if(x.pinned)name.select();
  }
  function offline(x){
    return inactive.filter(m=>m.project===x.cwd).map(m=>({...m,alias:m.name,pinned:true}));
  }
  function invites(x,box){
    const registered=[...items.values()].filter(p=>p.cwd===x.cwd&&p.host===x.host&&!p.archived&&p.id!==x.id);
    const represented=new Set(registered.map(p=>p.provider+':'+p.thread));
    const entries=registered.filter(p=>p.available&&!p.pinned);
    for(const y of originals.values()){
      if(y.cwd!==x.cwd||y.id===x.id||!y.canResume||represented.has(y.provider+':'+y.thread))continue;
      entries.push(y);
    }
    for(const group of getAllConversationGroups()){
      const s=group.preferredSession;
      if(!s||s.hostId!=='mac'||s.cwd!==x.cwd||s.live||managed.has(s.sessionId)||s.subagent||s.parentThreadId||DualView.indexedOnly(s)||isEmptyManagedSessionShell(s))continue;
      const id='codex:mac:'+s.sessionId;
      if(id!==x.id)entries.push({provider:'codex',host:s.hostId,id,kind:'history',session:s,cwd:s.cwd,title:group.title,updated:Date.parse(group.lastUpdatedAt)});
    }
    const list=node('div','mi-invite-list'),query=node('input','mi-search');
    query.type='search';query.placeholder='查找项目里的对话';query.ariaLabel=query.placeholder;
    box.replaceChildren(query,list);
    for(const y of entries.sort((a,b)=>b.updated-a.updated)){
      const label=y.title||names[y.provider];
      const add=button(label,'',async()=>{
        box.hidePopover();return pin(y,x);
      });
      add.append(face(y,22),node('span','mi-name',label),DualIcon('plus',15));
      list.append(add);
    }
    if(!entries.length)list.append(node('p','mi-hint','这个项目里还没有其他可用对话。'));
    query.oninput=()=>{for(const row of list.querySelectorAll('button'))row.hidden=!row.title.toLowerCase().includes(query.value.trim().toLowerCase())};
    query.focus();
  }
  function directory(x,anchor){

    const box=menu(anchor,'mi-address');
    const other=peers(x);
    const editItem=button(x.pinned?'编辑成员…':'设为项目成员…',x.pinned?'pencil-line':'users',()=>{
      box.hidePopover();return x.pinned?edit(x):pin(x);
    },true);
    const reason=pinReason(x);
    if(reason){editItem.disabled=true;editItem.title=reason}
    box.append(node('strong','mi-hint','项目成员'));
    if(x.kind!=='draft')box.append(editItem);
    if(!other.length)box.append(node('p','mi-hint','把常用的对话设为成员，之后在同项目里说一声，就能请它帮忙。'));
    for(const y of other){
      const row=button(y.alias,'',async()=>{
        box.hidePopover();
        if(!await open(y.id))notify('这段对话已关闭。');
      });
      const meta=node('span','mi-name',y.alias);
      meta.append(node('small','',y.description||(y.title!==y.alias&&y.title)||names[y.provider]));
      const change=button('编辑 '+y.alias,'pencil-line',()=>{box.hidePopover();edit(y.id)});
      row.append(face(y,29),meta);
      const split=button('与'+y.alias+'并排打开','columns-2',()=>{
        box.hidePopover();
        return MioBoard.split(x.kind==='draft'?[y]:[x,y]);
      });
      const line=node('div','mi-contact');
      line.append(row,split,change);box.append(line);
    }
    for(const y of offline(x)){
      const line=node('div','mi-contact mi-offline');
      const meta=node('span','mi-name',y.alias);
      meta.append(node('small','','未连接 · '+names[y.provider]));
      const forget=button('不再保留 '+y.alias,'x',async()=>{
        await api('forget',{contact:y.contact});line.remove();
      });
      line.append(face(y,26),meta);
      const session=y.kind==='managed'&&state.sessions.find(s=>s.hostId==='mac'&&s.sessionId===y.sessionId&&!s.live&&s.cwd===x.cwd);
      if(session)line.append(button('回到原对话','arrow-right',async()=>{
        box.hidePopover();await selectSession(session,{trusted:true});
      }));
      line.append(forget);box.append(line);
    }
    box.append(button('从项目里添加','plus',()=>invites(x,box),true));
  }
  async function terminalId(x){
    if(x.native)return x.native;
    const entry=await materialize(x);
    const view=await api('terminal',{id:entry.id});
    if(x.kind==='history'&&selected()===x.id)await open(entry.id);
    return view.id;
  }
  function resolve(id,variant){
    if(!id.startsWith('codex:'))return items.get(id)||originals.get(id);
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
      notify('内容超过输入框长度，请缩短选区。');
      return false;
    }
    if(root.classList.contains('mp-wide'))MioPreview.returnToDesk();
    if(reference)field.mioAddPath(path.replace(/[\r\n]/g,' '));
    if(!block)return true;
    const caret=field.selectionEnd+block.length;
    field.setRangeText(block,0,0,'preserve');
    field.setSelectionRange(caret,caret);
    field.dispatchEvent(new Event('input',{bubbles:true}));
    field.focus();
    return true;
  }
  function showChanges(x,anchor,only){
    return MioChanges.open({session:context(x),request:path=>api('changes',{id:x.id,path}),anchor,only});
  }
  function tools(read){
    const bar=node('div','mi-tools');
    const group=button('项目成员','users',()=>MioMembers.toggle(group)||directory(read(),group));
    const diff=button('查看项目改动','code-xml',()=>showChanges(read(),diff));
    const terminal=button('在原生终端继续','square-terminal',()=>MioBoard.terminalAction(read())?.run());
    terminal.classList.add('mi-terminal');
    bar.append(group,terminal,diff);return bar;
  }
  tools.update=(el,x)=>{
    el.hidden=!x||x.host!=='mac'||!x.cwd;
    if(el.hidden)return;
    const [group,terminal,diff]=el.children;
    const action=MioBoard.terminalAction(x);
    terminal.hidden=!action;
    terminal.disabled=!!action?.disabled;
    terminal.title=terminal.disabled?'这一轮结束后可以切换':'在原生终端继续';
    const available=peers(x);
    const mark=[x.id,x.alias,x.avatar,...available.map(p=>p.id+p.alias+p.avatar)].join('|');
    if(group.key!==mark){
      group.key=mark;
      group.classList.toggle('mi-stack',!!available.length);
      group.replaceChildren(DualIcon('users',17));
      if(available.length){
        group.replaceChildren(...available.slice(0,3).map(p=>face(p,22)));
        if(available.length>3)group.append(node('small','','+'+(available.length-3)));
      }
      group.title='项目成员'+(available.length?' · '+available.map(p=>p.alias).join('、'):'');
    }
    diff.hidden=x.kind==='history'||!items.has(x.id);
  };
  function codexActions(toolbar,copy,session,speaker){
    const key=getSessionKey(session);
    const user=speaker==='user';
    if(!user&&(session.hostId!=='mac'||!session.cwd))return;
    const action=button(user?'放回输入框':'带到新对话…',user?'pencil-line':'messages-square',()=>{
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
    if(!selected()&&managedTools&&(current?.cwd!==session?.cwd||getSessionKey(current)!==getSessionKey(session)))MioChanges.close();
    if(session&&(!current||getSessionKey(current)!==getSessionKey(session)))threads.readHere(threads.bySession(session));
    current=session;MioReply.bind(session);transfer.sync(byId('input-text'),session);MioMembers.follow();
    if(!managedTools)return;
    const x=codexItem();
    tools.update(managedTools,x);
    const mark=byId('mi-codex-identity');
    if(mark){
      const key=[x?.id,x?.alias,x?.avatar,session?.sessionId].join('|');
      if(key!==mark.key){
        mark.key=key;
        mark.replaceChildren(...(session?[face(x||{provider:'codex'},22)]:[]));
      }
    }
    managedComposer.sync();
    MioPreview.syncQuote();
  }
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
  function composer(read,input,refresh){
    const chips=node('div','mi-recipients');
    const direct=button('直接发给项目成员','',()=>pick());
    direct.textContent='@';direct.classList.add('mi-at');
    const timeline=MioTimeline({node,button,read,person,face,names,open,notify,input,citations,followUp,changes:(only,anchor)=>showChanges(read(),anchor,only)});
    let picker,mark=-1,focused=0,rows=[],forId;
    const pending=new Set();
    const list=()=>read()?addresses(read().id):[];
    function sync(){
      const x=read();
      direct.hidden=!x||!x.cwd;
      if(picker&&forId!==x?.id)picker.hidePopover();
      chips.replaceChildren();
      const selected=list();
      if(selected.length){
        timeline.dismissSuggestion();
        chips.append(node('small','','直接发给'));
        for(const {id,contact,alias} of selected){
          const y=person(id)?.contact===contact&&peers(x).find(t=>t.id===id);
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
      const match=peers(x).find(y=>y.id===target.id&&y.contact===target.contact&&y.available);
      if(!match)return notify('原成员已离线或身份有变，未添加收件人。');
      timeline.dismissSuggestion();
      if(list().some(y=>y.contact!==match.contact)||timeline.reference()?.length)
        return notify('已有其他收件人或引用，请先处理当前草稿。');
      const {id,alias,contact}=match;
      address(x.id,[{id,alias,contact}]);
      sync();input.focus();
    }
    function pick(at=-1){
      const x=read();
      const choices=peers(x);
      if(!choices.length){
        if(at===-1)directory(x,direct);
        return;
      }
      if(picker?.isConnected)picker.hidePopover();
      const box=picker=menu(direct,'mi-address');
      forId=x.id;mark=at;focused=0;
      box.addEventListener('toggle',()=>{
        if(!box.matches(':popover-open')&&box===picker){picker=null;mark=-1}
      });
      box.append(node('strong','mi-hint','直接发给…'));
      rows=[];
      for(const y of choices){
        const b=button(y.alias,'',()=>{
          if(x.id!==read()?.id)return;
          const current=list();
          const kept=current.filter(k=>k.id!==y.id);
          if(kept.length===current.length)kept.push({id:y.id,contact:y.contact,alias:y.alias});
          address(x.id,kept);
          const pos=mark;mark=-1;box.hidePopover();
          if(pos>=0&&/[@＠]/.test(input.value[pos])){
            input.setRangeText('',pos,input.selectionStart,'end');
            input.dispatchEvent(new Event('input',{bubbles:true}));
          }
          sync();input.focus();
        });
        const meta=node('span','mi-name',y.alias);
        meta.append(node('small','',y.description||(y.title!==y.alias&&y.title)||names[y.provider]));
        b.append(face(y,28),meta);
        if(!y.available){b.disabled=true;b.append('暂不可用')}
        else if(list().some(k=>k.id===y.id))b.append(DualIcon('check',15));
        b.onpointerdown=e=>e.preventDefault();
        box.append(b);rows.push(b);
      }
      highlight(0);
    }
    function highlight(next){
      const eligible=rows.filter(r=>!r.hidden&&!r.disabled);
      for(const r of rows)r.removeAttribute('data-focused');
      focused=(next+eligible.length)%eligible.length||0;
      const row=eligible[focused];
      if(row){row.dataset.focused='';row.scrollIntoView({block:'nearest'})}
      return row;
    }
    function matchName(e){
      if(e.isComposing)return;
      const value=input.value.slice(0,input.selectionStart);
      const mention=value.match(/(?:^|\s)([@＠][^\s@＠]{0,36})$/u);
      if(mention&&!direct.hidden){
        const index=value.length-mention[1].length;
        if(index!==mark||!picker?.matches(':popover-open'))pick(index);
      }
      if(mark<0||!picker?.matches(':popover-open'))return;
      if(!mention)return picker.hidePopover();
      const text=mention[1].slice(1).toLowerCase();
      // A name has priority over another member's description. Never move
      // Enter to someone else just because the named person is unavailable.
      const rank=row=>{
        const alias=row.ariaLabel.toLowerCase();
        if(alias===text)return 0;
        if(alias.startsWith(text))return 1;
        if(alias.includes(text))return 2;
        return row.textContent.toLowerCase().includes(text)?3:4;
      };
      const best=Math.min(...rows.map(rank));
      if(best===4)return picker.hidePopover();
      for(const row of rows)row.hidden=rank(row)!==best;
      highlight(0);
    }
    input.addEventListener('input',matchName);
    input.addEventListener('compositionend',matchName);
    input.addEventListener('keydown',e=>{
      if(!picker?.matches(":popover-open")||e.keyCode===229||e.isComposing||e.shiftKey||!['ArrowUp','ArrowDown','Enter','Tab','Escape'].includes(e.key))return;
      e.preventDefault();e.stopImmediatePropagation();
      if(e.key==='Escape')picker.hidePopover();
      else if(e.key==='Enter'||e.key==='Tab')highlight(focused)?.click();
      else highlight(focused+(e.key==='ArrowUp'?-1:1));
    },true);
    async function send(x,to,text){
      if(pending.has(x.id))throw Error('上条消息正在发送。');
      if(!text.trim())throw Error('请输入要发给成员的消息。');
      const current=peers(x);
      if(to.some(k=>!current.some(y=>y.id===k.id&&y.contact===k.contact&&y.available)))
        throw Error('项目成员已变更，消息未发送。请移除不可用的收件人。');
      pending.add(x.id);
      try{
        const reply=await api('direct',{id:x.id,to:to.map(y=>y.id),contacts:to.map(y=>y.contact),text});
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
    if(MioReply.active(session)||transfer.active(session)||managedComposer.reference())throw Error('请先移除引用，再直接发给其他成员。');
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
    details,materialize,member:person,menu,threads,transfer,drafts,renderOverview};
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
    if(kind==='members')return MioMembers.toggle(anchor)||directory(x,anchor);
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
    MioMembers.setup({node,button,person,face,names,open,notify,rounds,edit,pin,pinReason,
      changes:(only,anchor)=>showChanges(facing().x,anchor,only),
      source(){const {x}=facing();return x?.host==='mac'||x?.kind==='terminal'?x:null},
      // A remote terminal can show a manual exchange. It cannot join a
      // local project by folder name or grant access to a local contact.
      roster(x){
        if(x.host!=='mac')return [];
        const list=peers(x),source=person(x.invitedBy);
        if(source?.available&&source.cwd===x.cwd&&source.host===x.host){
          const index=list.findIndex(y=>y.id===source.id);
          if(index>=0)list[index]={...source,inviter:true};
          else list.push({...source,inviter:true});
        }
        return [...list,...offline(x).map(y=>({...y,id:'offline:'+y.contact,available:false}))];
      },
      canMention:()=>!!facing().target,
      mention(x){
        const {target}=facing();
        return target?target.followUp(x):notify('请先打开一段对话。');
      },
      invite:(x,anchor)=>invites(x,menu(anchor,'mi-address')),
      forget:y=>api('forget',{contact:y.contact}),
      drag:(el,entry)=>MioBoard.bindDrag(el,entry)});
    if(MioMembers.remembered())MioMembers.open();
  }
  function relation(id){
    const links=exchangeFor(id);
    if(!links)return;
    const outgoing=links.out[0];
    const {j,r}=outgoing||links.incoming;
    const target=outgoing?r.to:r.from;
    return {id:target,outgoing:!!outgoing,at:r.created||r.at,text:(outgoing?'在等 ':'正在答复 ')+(items.get(target)?.alias||j.aliases?.[target]||items.get(target)?.title||j.labels?.[target])};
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
    document.querySelector('.host-switcher-row').before(urgent);
    threads.header();
    addEventListener('hashchange',()=>threads.link());
    managedTools=tools(codexItem);
    byId('dual-menu').before(managedTools);
    const connection=node('div','mi-connection');connection.id='mi-codex-connection';connection.role='status';connection.hidden=true;
    byId('input-form').before(connection);
    updateContinuity();setInterval(updateContinuity,1000);
    const mark=node('span','mi-avatar');mark.id='mi-codex-identity';byId('dual-caption').before(mark);
    managedComposer=composer(codexItem,byId('input-text'));
    document.querySelector('.dual-tools')?.after(managedComposer.button);
    byId('input-form').prepend(managedComposer.timeline.quote,managedComposer.chips);
    managedComposer.timeline.listen(()=>{
      if(!selected()&&getSelectedSession())renderTranscript();
    });
    setupMembers();
    bind(getSelectedSession());
    MioBoard.syncOutputs(0);
    (initialInventory||=inventory()).catch(notify);
    (initial||=reload()).catch(notify);
  });
  return {person,terminalId,threads,transfer,codexActions,attentionRows,notificationEvent,open,openNotification,restore,isChat,terminalCount,waitingTerminals,taskTitle,writer,edit,receive,watch,selected,synced,bind,merge,row,positionRow,decorate,calls,callName,callFaces,
    fileView,notify,currentId,mount,promote,paneAction,relation,runtimeMenu,menu,beforeSplit:()=>room.capturePosition(),entry:id=>items.get(id)||originals.get(id),historyEntry,ordinary:()=>room.selected(),participants,didExit,canQuoteFile,quoteTarget,quoteFile,rosterReady:()=>ready&&!restorePending,
    close,start:start.start,directCodex,delivery,projectEvents,applyReference,sent,cwd:()=>room.selected()?.cwd};
})();
