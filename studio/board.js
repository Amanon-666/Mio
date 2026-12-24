// One task per native conversation. Cards store organization, not copies of transcripts.
window.MioBoard = (() => {
  const $ = (selector, parent=document) => parent.querySelector(selector);
  const root = document.documentElement;
  const remote = new URLSearchParams(location.search).get('mio') === 'remote';
  const macApp=!remote&&!!window.webkit?.messageHandlers?.mioNavigation;
  const mainWindow=macApp&&!root.hasAttribute('data-mio-child');
  const savedView='mio.workspace.view';
  if(mainWindow&&!location.hash){
    const last=localStorage.getItem(savedView);
    if(last==='windows'||last==='terminals')history.replaceState(null,'',location.pathname+location.search+'#'+last);
  }
  const teams = {codex:'Codex',claude:'Claude Code',agy:'Antigravity',task:'待分配'};
  const stages = {inbox:'收件箱',doing:'进行中',review:'待确认',done:'已完成'};
  const shell = $('.shell');
  const board = node('section','mb');
  board.dataset.i18nSkip = '';
  board.setAttribute('aria-label','工作区');
  board.hidden = true;
  shell.append(board);
  const rail=node('nav','mb-rail');
  rail.ariaLabel='筛选会话';
  rail.dataset.i18nSkip='';
  $('.sidebar .brand').after(rail);
  let scope='all', showProjects=false;
  const header = node('header','mb-head');
  const scopeTitle=node('span','mb-scope');
  const filters=node('div','mb-view-filter');
  const execPicker=node('div','mw-route');
  const split = button('导航','panel-left',()=>$('#toggle-navigator-button').click(),true);
  function backToChat(){
    if(flow.callRoute()){
      const source=panes.get(callPane);
      return source?focusPane(source,true):hide();
    }
    const p=panes.get(focusKey);
    if(p?.returnKey||p?.card?.origin)return returnToConversation(p);
    if(p?.kind==='chat')return expandChat(p);
    return p?.kind==='dialog'?MioTalk.open(p.key):hide();
  }
  const back = button('回到对话','arrow-left',backToChat);
  function newConversation(){
    const focus=panes.get(focusKey)?.card;
    hide();
    if(focus?.host==='mac'&&state.selectedHostId==='mac'&&window.MioTalk?.start(focus.cwd))return;
    // Anchor the same form after the project sidebar is visible again.
    requestAnimationFrame(()=>{
      const start=$('#toggle-new-session-button');
      if(board.hidden&&start.ariaExpanded!=='true')start.click();
    });
  }
  const newThread=button('新对话','square-pen',newConversation);
  const create = button('交代任务','share-2',()=>roundDesk.primary());
  create.classList.add('mb-primary');
  const refresh = button('刷新会话','history',()=>sync(true));
  const layout = node('div','mb-layout');
  const mode = node('div','mb-mode');
  const lanes = node('div','mb-lanes');
  const routePicker=node('div','mw-route');
  const flight=node('section','mb-flight');
  let native=new Map(),routes=[],capabilities={};
  const openSession=button('快速打开','search',openSearch,true);
  openSession.classList.add('mw-search');
  openSession.title='搜索窗口、历史会话和操作（'+(/Mac/.test(navigator.platform)?'⌘K':'Ctrl+K')+'）';
  openSession.setAttribute('aria-keyshortcuts','Meta+K Control+K');
  openSession.setAttribute('aria-haspopup','dialog');
  const startup=button('启动设置','laptop',launchSettings);
  startup.classList.add('mw-startup');
  const more=node('details','mb-menu mb-more');
  const menuTitle=node('summary','mb-button mb-icon');
  menuTitle.title=menuTitle.ariaLabel='更多操作';
  menuTitle.append(DualIcon('ellipsis',18));
  const menuBody=node('div','mb-menu-items');
  const pinHistory=button('固定会话到看板','bookmark',()=>pick());
  const results=button('后台任务记录','history',()=>{
    const {content}=openPanel('后台任务记录');
    for(const j of jobs){
      const b=button(j.brief,'',()=>jobPanel(j.id));
      b.replaceChildren(avatar(j.first),node('strong','',j.brief),node('small','',phases[j.phase]));
      b.classList.add('mw-job');content.append(b);
    }
  });
  const background=button('后台文字任务','file-text',chooseInputs);
  menuBody.append(pinHistory,background,results,refresh);
  menuBody.onclick=e=>{if(e.target.closest('button'))more.open=false};
  more.append(menuTitle,menuBody);
  more.ontoggle=()=>{
    if(!more.open)return;
    merge();
    results.hidden=!jobs.length;
  };
  more.onkeydown=e=>{if(e.key==='Escape'){more.open=false;menuTitle.focus()}};
  const notice = node('div','mb-notice');
  const toast = node('div','mb-toast');
  toast.role='status';
  const panel = node('dialog','mb-dialog');
  panel.dataset.i18nSkip='';
  panel.ariaLabel='任务详情';
  document.body.append(panel,toast);
  let modeKey='flow';
  let host='', project='', stamp='', dragging=false, cut=6, syncing=false;
  let store={cards:{},rev:-1}, live=[], timer=0;
  const other=new Map(), faults=new Map();
  let cards=new Map(), sortables=[], refreshPicker;
  const byFlow=button('调用图','workflow',()=>switchMode('flow'));
  const manualPlan=button('手动编排','network',()=>switchMode('plan'));
  const byTeam=button('按助手浏览','layout-dashboard',()=>switchMode('team'));
  const byStage=button('进度','panels-top-left',()=>switchMode('stage'));
  mode.append(byFlow);
  menuBody.prepend(manualPlan,byTeam,byStage);
  header.append(split,mode,filters,scopeTitle,node('span','mb-fill'),openSession,startup,more,create);
  rail.append(back);
  const boardHint=node('p','mb-board-hint');
  const dropLabel=node('span','mb-drop-label');
  dropLabel.hidden=true;
  document.body.append(dropLabel);
  layout.append(notice,boardHint,lanes,flight);
  board.append(header,layout);
  function node(tag,cls='',text) {
    const el=document.createElement(tag);
    el.className=cls;
    if(text!=null)el.textContent=text;
    return el;
  }
  function run(fn) {
    return Promise.resolve().then(fn).catch(e=>say(e.message||'操作未完成'));
  }
  function button(text,icon,action,only=false) {
    const b=node('button','mb-button'+(only?' mb-icon':''));
    b.type='button';
    b.ariaLabel=text;
    b.title=text;
    if(icon)b.append(DualIcon(icon,16));
    if(!only)b.append(document.createTextNode(text));
    b.onclick=()=>run(action);
    return b;
  }
  let toastVersion=0;
  function clearToast(target=toast){
    if(target===toast)toastVersion++;
    clearTimeout(target.delay);
    target.replaceChildren();
  }
  function say(msg,label,action) {
    const target=panel.open?$('.mb-feedback',panel):toast;
    clearToast(target);
    target.textContent=msg;
    if(label){
      const act=button(label,'',async()=>{
        clearToast(target);
        await action();
      });
      target.append(act);
    }
    target.delay=setTimeout(()=>clearToast(target),label?6500:4000);
  }
  function avatar(type,key) {
    if(window.MioPeople&&teams[type]&&type!=='task'){
      const item=window.MioTalk?.person(key);
      const icon=MioPeople.portrait({provider:type,id:item?.contact||key,pinned:item?.pinned,name:item?.alias,avatar:item?.avatar},24);
      icon.classList.add('mb-avatar');
      if(key)icon.dataset.person=key;
      icon.ariaHidden='true';
      return icon;
    }
    const icon=node('span','mb-avatar mb-'+type,type==='task'?'+':'');
    icon.ariaHidden='true';
    return icon;
  }
  function short(s,limit=100) {
    const value=String(s||'').replace(/(?:sk-|dual-api-|Bearer\s+)[\w.+/=-]{10,}/ig,'[已隐藏]').replace(/\s+/g,' ').trim();
    return value.length>limit ? value.slice(0,limit)+'…' : value;
  }
  function ago(value) {
    if (!value) return '';
    const d=new Date(value), m=(Date.now()-d)/60000;
    if(!Number.isFinite(m))return '';
    if(m<1)return '刚刚';
    if(m<60)return Math.floor(m)+' 分钟前';
    if(m<1440)return Math.floor(m/60)+' 小时前';
    return (d.getMonth()+1)+' 月 '+d.getDate()+' 日';
  }
  function labelHost(id) {return id==='mac-legacy'?'Mac 旧工作台':getHost(id)?.label?.split(' · ')[0]||id;}
  function projectName(cwd) {return cwd?.split(/[/\\]/).filter(Boolean).at(-1)||'未指定项目';}
  async function api(path,data) {
    const res=await fetch('/api/mio-board/'+path,data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{});
    const result=await res.json();
    if(!res.ok)throw Object.assign(Error(result.error||'工作台暂时不可用'),{status:res.status});
    return result;
  }
  async function update(op,params) {
    const result=await api('board',{op,...params});
    if (result.rev>=store.rev) store=result;
    draw(true);
    return op==='move'?result.cards[params.id].moved:result.id;
  }
  function merge() {
    routes=store.routes||[];
    const out=new Map(),threads=new Map();
    function add(item) {
      const meta=store.cards[item.key]||{};
      const active=live.includes(item.key);
      const stage=meta.stage||(item.wait?'review':item.busy?'doing':'inbox');
      const name=projectName(item.cwd);
      out.set(item.key,{...item,stage,active,meta,project:name,location:item.host+'|'+item.cwd});
    }
    for (const group of getAllConversationGroups()) {
      const s=group.preferredSession;
      if(!s || s.subagent===true || s.parentThreadId)continue;
      const runtime=getRuntimeForSession(s)||s.runtime||{};
      const wait=!!getRequestsForSession(s).length||['waiting-approval','waiting-user-input'].includes(runtime.phase);
      const obs=group.hostId==='mac'&&group.sessions.map(v=>native.get(v.nativeThreadId||v.sessionId)).find(Boolean);
      const busy=!!(obs||(s.live&&(runtimeIsActive(runtime)||getExternalTerminalActivityForSession(s,runtime).active)));
      const raw=short(group.title);
      const name=raw && raw!==s.sessionId && raw!==group.conversationKey ? raw : short(group.latestUserMessage,55);
      if(name&&name!=='新对话')for(const row of group.sessions){
        threads.set(group.hostId+'|'+(row.nativeThreadId||row.sessionId),name);
      }
      add({key:'codex:'+group.hostId+':'+group.conversationKey,host:group.hostId,type:'codex',
        title:name||'新对话',cwd:group.cwd||'',time:Date.parse(group.lastUpdatedAt)||0,
        session:s,group,busy,wait,children:obs?.children,unread:hasUnreadMessagesForGroup(group)});
    }
    for(const [id,items] of other)for(const r of items) {
      add({key:r.provider+':'+id+':'+r.id,host:id,type:r.provider,title:short(r.title)||r.source,
        cwd:r.cwd||'',time:Date.parse(r.updatedAt)||0,record:r,busy:r.provider==='agy'&&r.active,inUse:r.provider==='claude'&&r.active});
    }
    for(const x of window.MioTalk?.participants()||[]){
      if(x.kind!=='chat')continue;
      if(x.thread)out.delete(x.provider+':mac:'+x.thread);
      add({key:x.id,host:x.host,type:x.provider,cwd:x.cwd,time:x.updated,title:x.alias||x.title,
        dialog:x,wait:!!x.pending,busy:['thinking','working'].includes(x.state),unread:x.unread});
    }
    for(const [key,item] of Object.entries(store.cards))if(key.startsWith('task:')&&item.title) {
      add({key,host:'',type:'task',title:item.title,time:item.created});
    }
    for(const [i,t] of terminals.entries()){
      const [type,host]=t.id.split(':');
      const existing=!t.fresh&&out.get(t.id);
      const topic=existing?.title||(t.thread&&!t.profileId?threads.get(host+'|'+t.thread):'');
      const state=roundDesk.stateFor(t.id);
      const wait=['approval','attention','draft'].includes(state);
      const busy=['working','sending','submitted','queued'].includes(state);
      // Terminal output (including a blinking prompt) is not a new session.
      const route=t.profileName||(type==='codex'?cliLabel(t.profileId?'@login/'+t.profileId:t.native?'@cli':t.apiRef||t.source):'');
      const title=teams[type]+(t.branchOf?' 分支':'')+' · '+labelHost(host)+(route?' · '+route:'');
      const original=type==='codex'&&t.thread&&!t.branchOf&&[...out.values()].find(c=>c.host===host&&c.group?.sessions.some(s=>(s.nativeThreadId||s.sessionId)===t.thread));
      const origin=window.MioTalk?.person(t.id)?.origin||original?.key;
      add({key:t.id,type,host,cwd:t.cwd,title,fresh:true,time:t.started,...existing,wait,busy,route,topic,origin,
        started:t.started,number:panes.get(t.id)?.number||desk.parked.get(t.id)?.number||i+1});
    }
    cards=out;
    for(const t of terminals){
      const p=panes.get(t.id),c=cards.get(t.id);
      if(p?.kind!=='pty')continue;
      if(c.origin)p.card.origin=c.origin;
      if(c.topic===p.card.topic&&c.route===p.card.route)continue;
      p.card.topic=c.topic;p.card.route=c.route;desk.name(p);
    }
    for(const [key,p] of panes)if(p.kind==='chat'){
      const c=cards.get(key);
      if(c){connectionLabel(p,c.wait?'待确认':c.busy?'运行中':'');previewChat(p,c)}
    }
  }
  function menu(label,icon,items,value,change) {
    const details=node('details','mb-menu');
    const summary=node('summary','mb-button');
    if(icon)summary.append(DualIcon(icon,15));summary.append(node('span','',items.get(value)||label),DualIcon('chevron-down',13));
    const list=node('div','mb-menu-items');
    for(const [key,name] of items) {
      const option=button(name,key===value?'check':'',()=>{details.open=false;change(key)});
      if(!key)option.title=label;
      else option.title=key.includes('|')?key.split('|').slice(1).join('|'):name;
      list.append(option);
    }
    details.append(summary,list);
    details.onkeydown=e=>{
      if(e.key==='Escape'&&details.open){
        e.preventDefault();e.stopPropagation();details.open=false;summary.focus();
      }
    };
    details.ontoggle=()=>{if(details.open)for(const n of document.querySelectorAll('.mb-menu[open]'))if(n!==details)n.open=false};
    return details;
  }
  document.addEventListener('pointerdown',e=>{
    for(const n of document.querySelectorAll('.mb-menu[open]'))if(!n.contains(e.target))n.open=false;
  });
  function switchMode(value) {
    clearToast();
    modeKey=value;
    more.open=false;
    lanes.scrollLeft=0;
    if(desk.active())desk.leave();else draw(true);
    MioNavigation.changed();
  }
  function liveCounterpart(c){
    if(!c.session&&!c.record)return;
    const native=c.session?(c.group?.sessions||[c.session]).map(s=>s.nativeThreadId||s.sessionId):[c.record.id];
    return terminals.find(t=>!t.profileId&&t.id!==c.key&&t.thread&&t.id.startsWith(c.type+':'+c.host+':')&&native.includes(t.thread));
  }
  function status(c) {
    if(panes.get(c.key)?.queue)return '原窗口占用';
    if(c.wait)return '待确认';
    if(c.busy)return '运行中';
    if(c.active||liveCounterpart(c))return desk.parked.has(c.key)?'已收起':'已连接';
    if(c.inUse)return '原终端已打开';
    if(c.record && !c.record.canResume)return '只读';
    if(c.unread)return '未读';
    return '';
  }
  const scopes={
    all: ['全部项目','folder',present],
    live: ['运行中','circle-play',c=>c.busy&&!c.wait],
    review: ['待确认','bell',c=>c.wait||c.stage==='review'||routes.some(r=>r.to===c.key&&r.state==='draft')],
    links: ['已关联','share-2',c=>!!c.meta.links?.length],
    tasks: ['我的任务','list-checks',c=>c.type==='task'||!!c.meta.stage||c.meta.pinned]
  };
  function chooseScope(name,cwd='',machine='') {
    clearToast();
    scope=name;project=cwd;host=machine;
    const device=cwd.split('|')[0]||machine;
    if(device)execution=device==='mac-legacy'?'mac':device;
    cut=6;
    lanes.scrollLeft=0;
    for(const stack of lanes.querySelectorAll('.mb-stack'))stack.scrollTop=0;
    draw(true);
  }
  function renderRail(rows,hosts,projects) {
    const offset=rail.scrollTop;
    rail.replaceChildren(newThread,back);
    back.classList.add('mb-back');
    function line(label,ico,count,active,action) {
      const b=button(label,ico,action);
      b.classList.add('mb-nav');
      b.replaceChildren(DualIcon(ico),node('span','',label));
      if(count!==null)b.append(node('small','',count));
      if(active)b.setAttribute('aria-current','page');
      rail.append(b);return b;
    }
    const index=new Map();
    for(const c of rows)if(c.cwd&&present(c)){
      if(!index.has(c.location))index.set(c.location,[]);
      index.get(c.location).push(c);
    }
    if(!desk.active()){
      const options=new Map([['','筛选']]);
      for(const [id,[label,,test]] of Object.entries(scopes)){
        if(id==='all')continue;
        const count=rows.filter(test).length;
        if(count||scope===id)options.set(id,label+' · '+count);
      }
      for(const [id,label] of hosts)if(id)options.set('host:'+id,label);
      const value=host?'host:'+host:scope==='all'?'':scope;
      const control=menu('筛选','list-filter',options,value,k=>k.startsWith('host:')?
        chooseScope('all','',k.slice(5)):chooseScope(k||'all'));
      control.querySelector('summary').ariaLabel='筛选会话';
      control.classList.toggle('mb-filtered',!!value);
      filters.replaceChildren(control);
    }
    if(index.size||project){
      rail.append(node('h3','','项目'));
      line('全部项目','layers',null,!project&&scope==='all'&&!host,()=>chooseScope('all'));
    }
    let n=0;
    for(const [id,name] of projects) {
      if(!id||(!showProjects && n>=8 && id!==project))continue;
      const inProject=index.get(id);
      if(!inProject)continue;
      const first=inProject[0];
      const duplicate=[...index.values()].some(list=>list!==inProject&&list[0].project===first.project);
      const b=line(duplicate?name:first.project,'folder',inProject.length,id===project,()=>chooseScope('all',id));
      b.title=labelHost(first.host)+' · '+first.cwd;
      if(inProject.some(c=>c.wait))b.classList.add('mb-needs-user');
      b.classList.add('mb-dir');n++;
    }
    if(index.size>8)rail.append(button(showProjects?'收起':'显示更多',showProjects?'chevron-up':'chevron-down',()=>{
      showProjects=!showProjects;renderRail(rows,hosts,projects)
    }));
    rail.scrollTop=offset;
  }
  function cover(column,id,name,items) {
    const count=items.length;
    if(id==='task'){column.append(avatar(id),node('h2','',name));return}
    const open=node('div','mw-platform');
    open.append(avatar(id),node('h2','',name),node('span','mb-count',String(count)));
    const start=button('新建终端 · '+name,'plus',()=>launchCli(id),true);
    const location=launchLocation();
    start.title=labelHost(location.host)+' · '+(location.cwd||'用户目录');
    start.ariaLabel='在 '+labelHost(location.host)+' 打开 '+name+' 终端';
    column.append(open,start);
  }
  function cardTitle(c) {
    const alias=panes.get(c.key)?.alias||window.MioTalk?.person(c.key)?.alias||desk.parked.get(c.key)?.alias;
    if(alias||c.topic||!c.fresh)return alias||c.topic||c.title;
    return teams[c.type]+' '+c.number+' · '+short(c.route||'原生',16);
  }
  function card(c) {
    const wrap=node('article','mb-card');
    wrap.dataset.id=c.key;
    const grip=DualIcon('grip-vertical',14);
    grip.classList.add('mb-grip');
    wrap.append(grip);
    const group=roundDesk.owner(c.key);
    if(group)wrap.dataset.team=group.id;
    if(panes.has(c.key))wrap.classList.add('mw-selected');
    const primary=node('button','mb-main');
    primary.type='button';
    primary.onclick=()=>run(()=>showCard(c));
    const headline=node('span','mb-headline');
    if(modeKey==='stage')headline.append(avatar(c.type,c.key));
    headline.append(node('span','mb-title',cardTitle(c)));
    const metaLine=node('span','mb-meta');
    if(c.host) {
      const name=node('span','mb-project',c.fresh&&!c.cwd?'用户目录':c.project);
      name.title=c.cwd;
      metaLine.append(DualIcon('folder',13),name,node('span','mb-host',labelHost(c.host)));
    }else metaLine.append(node('span','','独立任务'));
    const bottom=node('span','mb-bottom');
    const state=status(c);
    if(c.type==='agy'&&c.busy)primary.title='Antigravity 上报的运行状态';
    if(state==='未读'){wrap.classList.add('mb-unread');primary.title='有未读消息'}
    else if(state==='只读' && modeKey==='team'){wrap.classList.add('mb-locked');primary.title=c.record.resumeReason}
    else if(state&&state!=='已连接')bottom.append(node('span','mb-flag'+(c.wait||c.unread?' mb-attention':c.busy?' mb-alive':''),state));
    if(group){
      const peers=group.ids.filter(k=>k!==c.key);
      const people=peers.map(k=>group.aliases?.[k]||panes.get(k)?.alias||teams[k.split(':')[0]]+(panes.get(k)?.number?' '+panes.get(k).number:''));
      const badge=node('span','mb-peers');
      badge.title='已连接 '+people.join('、');
      badge.append(DualIcon('share-2',12),people.length===1?people[0]:'已连接 · '+group.ids.length+' 人');
      bottom.append(badge);
    }else if(state==='已连接'&&modeKey==='team'&&!c.meta.stage)bottom.append(node('span','mb-flag','终端已打开'));
    if(modeKey==='team' && c.meta.stage && c.meta.stage!=='inbox')bottom.append(node('span','mb-tag mb-'+c.stage,stages[c.stage]));
    const count=routes.filter(r=>r.state!=='done'&&(r.id===c.key||r.to===c.key)).length;
    if(count)bottom.append(node('span','mb-links','关联 '+count));
    const time=node('time','',ago(c.time));
    if(modeKey==='team')metaLine.append(time);else bottom.append(time);
    primary.append(headline,metaLine);
    if(bottom.childNodes.length)primary.append(bottom);
    const arrow=button('会话选项','ellipsis',()=>detail(c),true);
    arrow.tabIndex=-1;
    wrap.append(primary,arrow);
    return wrap;
  }
  function localProfileProject(){
    if(execution==='mac')return;
    execution='mac';host='';project='';scope='all';
  }
  // Host names may be reused. Pin a local choice to the registration,
  // keeping short workstation IDs only on the remote command protocol.
  function routeFor(key,host){
    if(!key||key.startsWith('@'))return key;
    const entry=sources.find(s=>s.id===key||s.apiRef===key);
    if(!entry)return key; // The launch service will reject a removed source.
    return host==='mac'&&!remote&&entry.apiRef||entry.id;
  }
  function gatewayRoutes(host){
    return sources.map(s=>[routeFor(s.id,host),'Mio · '+s.name]);
  }
  function codexDefault(){
    const {host,cwd}=launchLocation();
    const local=host==='mac'&&!remote&&capabilities.cliOptions;
    return routeFor((local?windowOptions.defaults('codex',cwd).route:undefined)??(profiles.selected()||sourceId),host);
  }
  function chooseSource(value,place){
    if(profiles.id(value))localProfileProject();
    if(value!==undefined){
      value=routeFor(value,'mac');
      if(execution==='mac'&&!remote&&capabilities.cliOptions)windowOptions.updateRoute(value,place?.cwd);
      profiles.set(value,place);
      if(!profiles.id(value)){
        sourceId=value;
        localStorage.setItem('mio.cli.source',value);
      }
    }
    draw(true);
  }
  async function launchSettings(){
    if(!remote&&capabilities.codexProfiles&&execution==='mac')await profiles.load(true);
    merge();
    const {content,footer}=openPanel('新终端设置');
    panel.classList.add('mb-settings');
    const projects=new Map([['','跟随当前窗口']]);
    for(const c of cards.values())if(c.cwd&&c.host===execution)projects.set(c.location,c.project);
    if(project&&!projects.has(project))projects.set(project,projectName(project));
    const devices=new Map(sources.filter(x=>x.id==='mac'||x.agent).map(x=>[x.id,x.id==='mac'?'Mac':x.name]));
    const choices=new Map([['','Mio · 账号池自动选择'],...gatewayRoutes(execution),
      ...(capabilities.nativeLaunch?[['@cli','运行设备的 Codex 配置']]:[]),...profiles.options()]);
    const dir=node('div','mw-route');
    function setting(row,label,items,value,change){
      row.replaceChildren(node('span','',label),menu(label,'',items,value,change));
    }
    setting(execPicker,'运行设备',devices,execution,v=>{
      execution=v;host='';project='';scope='all';draw(true);run(launchSettings);
    });
    setting(dir,'项目目录',projects,project,v=>{project=v;host='';scope='all';draw(true);run(launchSettings)});
    const selected=codexDefault();
    if(selected&&!choices.has(selected))choices.set(selected,cliLabel(selected));
    setting(routePicker,'Codex 登录与额度',choices,selected,v=>{
      if(v==='@profiles')return run(profiles.manage);
      chooseSource(v);run(launchSettings);
    });
    const note=profiles.id(selected)?'这个项目的新终端使用独立登录，额度不会进入网关。':
      selected==='@cli'?'新窗口沿用运行设备上 Codex 自己的登录和配置。':'文件留在运行设备上，由 Mio 提供模型。';
    content.append(execPicker,dir,routePicker,node('p','mb-copy',note+' 已打开的窗口保持不变。恢复旧对话时沿用原服务商。'));
    if(!remote&&capabilities.cliOptions&&execution==='mac'){
      footer.append(button('账号与启动配置','sliders-horizontal',()=>windowOptions.open()));
    }
    footer.append(node('span','mb-fill'),button('完成','check',()=>panel.close()));
  }
  function startupLabel(){
    const source=cliLabel(codexDefault());
    // Keep the next launch destination next to the launchers. It does not
    // describe the route or identity of a running terminal.
    configureWindow.hidden=remote||!capabilities.cliOptions||execution!=='mac';
    emptyOptions.hidden=remote||!capabilities.cliOptions||execution!=='mac'||!!panes.size;
    const label=labelHost(execution).replace('本机 Mac','Mac')+' · '+source;
    if(startup.querySelector("span")?.textContent!==label){
      startup.replaceChildren(DualIcon(execution==='mac'?'laptop':'server',15),node('span','',label),DualIcon('chevron-down',13));
      startup.title='新终端运行在 '+labelHost(execution)+'，Codex 使用'+source;
    }
  }
  function draw(force=false) {
    if(board.hidden||dragging)return;
    const active=desk.active();
    const canvas=!active&&(modeKey==='flow'||modeKey==='plan');
    byFlow.ariaPressed=String(canvas&&modeKey==='flow');
    manualPlan.ariaPressed=String(canvas&&modeKey==='plan');
    board.classList.toggle('mf-open',canvas);
    compactLauncher();
    startupLabel();
    if(canvas){
      merge();
      if(panel.open)refreshPicker?.();
      flow.show(modeKey==='flow');
      return;
    }
    flow.hide();
    // The terminal view has no lanes. Don't scan all native histories,
    // rebuild the sidebar, or initialize Sortable behind a live pane.
    if(active&&panes.size&&!force&&!(panel.open&&refreshPicker)&&![...panes.values()].some(p=>p.kind==='chat'))return;
    merge();
    if(active){
      scopeTitle.textContent=project?projectName(project):'';
      if(!panes.size){
        const rows=terminals.map(t=>cards.get(t.id)).filter(Boolean);
        const projects=new Map(rows.filter(c=>c.cwd).map(c=>[c.location,c.project+' · '+labelHost(c.host)]));
        renderRail(rows,null,projects);
        renderLive();
      }
      if(panel.open)refreshPicker?.();
      return;
    }
    const rows=[...cards.values()].filter(c=>!liveCounterpart(c)||scope==='links'||scope==='tasks').sort((a,b)=>(b.active||b.busy||false)-(a.active||a.busy||false)||b.time-a.time);
    const next=JSON.stringify([store.rev,live,sources,jobs.map(j=>[j.id,j.updated]),rows.map(c=>[c.key,cardTitle(c),c.location,Math.floor(c.time/60000),status(c),c.stage,c.children,roundDesk.owner(c.key)?.ids]),[...faults],state.hosts.map(h=>h.online)]);
    if(!force && next===stamp)return;
    stamp=next;
    if(panel.open)refreshPicker?.();
    const teamMode=modeKey==='team';
    byTeam.ariaPressed=String(!desk.active()&&teamMode);
    byStage.ariaPressed=String(!desk.active()&&modeKey==='stage');
    const hosts=new Map([['','全部设备']]),projects=new Map([['','全部项目']]);
    for(const c of rows) {
      if(!c.host)continue;
      hosts.set(c.host,labelHost(c.host));
      if(c.cwd&&present(c))projects.set(c.location,c.project+' · '+labelHost(c.host));
    }
    renderRail(rows,hosts,projects);
    scopeTitle.textContent=project?projects.get(project)||'':'';
    board.classList.toggle('mb-team',teamMode);
    const visible=rows.filter(c=>(scopes[scope][2](c)||(!teamMode&&scope==='all'&&c.meta.stage==='done'))&&
      (!host||host===c.host)&&(!project||project===c.location));
    boardHint.hidden=scope==='links';
    boardHint.textContent=teamMode?
      (visible.length?'拖到另一条会话上，连接终端或并排查看。':'点助手旁的加号打开终端，或从搜索中选择已有会话。'):
      '拖动会话调整进度。移动不会启动或停止终端。';
    drawRoutes(visible);
    const scroll=new Map([...lanes.children].map(l=>[l.dataset.lane,$('.mb-stack',l).scrollTop]));
    sortables.forEach(s=>s.destroy());sortables=[];
    const columns=teamMode?teams:stages;
    const fragment=document.createDocumentFragment();
    for(const [id,name] of Object.entries(columns)) {
      const items=visible.filter(c=>(teamMode?c.type:c.stage)===id);
      if(teamMode && id==='task'&&!items.length)continue;
      if(!teamMode) {
        for(const item of items.filter(c=>c.meta.moved).sort((a,b)=>a.meta.moved-b.meta.moved)){
          items.splice(items.indexOf(item),1);
          const index=items.findIndex(c=>c.key===item.meta.before);
          items.splice(index===-1?items.length:index,0,item);
        }
      }
      const col=node('section','mb-lane mb-'+id);
      col.dataset.lane=id;
      const heading=node('div','mb-heading');
      if(teamMode)cover(heading,id,name,items);
      else heading.append(node('i','mb-dot'),node('h2','',name),node('span','mb-count',String(items.length)));
      const stack=node('div','mb-stack');
      if(!items.length)stack.append(node('div','mb-empty',teamMode?'暂无会话':'拖到这里'));
      for(const item of items.slice(0,cut))stack.append(card(item));
      stack.dataset.size=items.length;
      if(items.length>cut)stack.dataset.next=items[cut].key;
      if(items.length>cut)stack.append(button('再显示 '+Math.min(24,items.length-cut)+' 条','chevron-down',()=>{cut+=24;draw(true)}));
      col.append(heading,stack);fragment.append(col);
      sortables.push(Sortable.create(stack,{
        group:'mio-board',sort:!teamMode,draggable:'.mb-card',ghostClass:'mb-ghost',
        filter:'.mb-icon',preventOnFilter:false,forceFallback:true,fallbackTolerance:5,
        fallbackOnBody:true,fallbackClass:teamMode?'mb-peer-lift':'mb-lifted',animation:matchMedia('(prefers-reduced-motion:reduce)').matches?0:150,
        easing:'cubic-bezier(.18,.75,.32,1)',swapThreshold:.6,scrollSensitivity:48,
        onMove:()=>!teamMode,onStart:beginDrag,onEnd:endDrag
      }));
    }
    delete lanes.dataset.highlight;
    lanes.replaceChildren(fragment);
    lanes.style.setProperty('--mb-cols',lanes.childElementCount);
    for(const col of lanes.children)$('.mb-stack',col).scrollTop=scroll.get(col.dataset.lane)||0;
  }
  // A team drop names a particular conversation. Sortable only changes list
  // order on the progress board; it must not guess a nearby recipient.
  function landingAt(x,y){
    const hit=document.elementFromPoint(x,y);
    const col=hit?.closest('.mb-lane');
    if(!col||!lanes.contains(col))return;
    if(!dragging.team)return {el:col,label:'移至「'+stages[col.dataset.lane]+'」'};
    const el=hit.closest('.mb-card');
    if(!el||el===dragging.item)return;
    const dest=cards.get(el.dataset.id),source=dragging.source;
    if(!dest||dest.type==='task'||dest.key===source.key)return;
    if(source.type==='task')return {el,dest,label:'松手交接'};
    if(!source.active||!dest.active)return {el,dest,label:'松手并排打开'};
    const a=roundDesk.owner(source.key),b=roundDesk.owner(dest.key);
    if(a||b){
      if(a?.id===b?.id)return {el,dest,label:'松手打开本组'};
      return {el,blocked:true,label:'已连接其他对话'};
    }
    return {el,dest,label:el.clientWidth<330?'松手组队':'松手组队，不发送任务'};
  }
  function beginDrag(e){
    clearToast();
    delete lanes.dataset.highlight;
    for(const card of lanes.querySelectorAll('.mb-related'))card.classList.remove('mb-related');
    const source=cards.get(e.item.dataset.id);
    const team=modeKey==='team';
    const events=new AbortController(),signal=events.signal;
    const originalNext=e.item.nextElementSibling?.dataset.id||e.from.dataset.next||null;
    dragging={source,item:e.item,team,events,originalNext};
    lanes.classList.add('mb-dragging');
    const sourceLabel=team?short($('.mb-title',e.item).textContent,23):'';
    let active=null;
    const move=ev=>{
      const hit=landingAt(ev.clientX,ev.clientY);
      if(active!==hit?.el){
        active?.classList.remove('mb-drop','mb-blocked');
        active=hit?.el;
        active?.classList.add(hit.blocked?'mb-blocked':'mb-drop');
        dropLabel.hidden=!hit&&!team;
        dropLabel.textContent=hit?.label||sourceLabel;
      }
      if(hit||team){
        // Keep the cue outside the target's outline, including its title.
        const box=team&&active?.getBoundingClientRect();
        const width=dropLabel.offsetWidth;
        const dx=Math.max(8,Math.min(innerWidth-width-8,box?box.right-width-(box.width<330?4:32):ev.clientX+15));
        const dy=box?(box.top>48?box.top-38:box.bottom+5):ev.clientY>65?ev.clientY-46:ev.clientY+23;
        dropLabel.style.transform='translate3d('+dx+'px,'+dy+'px,0)';
      }
    };
    const cancel=()=>{
      dragging.cancelled=true;
      // Sortable's fallback releases its own clone and capture on cancellation.
      document.dispatchEvent(new Event(window.PointerEvent?'pointercancel':'touchcancel'));
    };
    events.signal.onabort=()=>{
      active?.classList.remove('mb-drop','mb-blocked');
      lanes.classList.remove('mb-dragging');dropLabel.hidden=true;
    };
    document.addEventListener('pointermove',move,{capture:true,passive:true,signal});
    document.addEventListener('keydown',ev=>{
      if(ev.key==='Escape'){ev.preventDefault();ev.stopImmediatePropagation();cancel()}
    },{capture:true,signal});
    window.addEventListener('blur',cancel,{signal});
    if(e.originalEvent)move(e.originalEvent);
  }
  function endDrag(e){
    const {source,team,events,cancelled,originalNext}=dragging;
    const pt=e.originalEvent;
    const hit=!cancelled&&pt&&!pt.type.endsWith('cancel')&&landingAt(pt.clientX,pt.clientY);
    events.abort();dragging=false;
    if(!hit||hit.blocked){draw(true);return}
    if(team){
      draw(true);
      run(()=>source.type==='task'?handoff(source,hit.dest.type,hit.dest):joinCards(source,hit.dest));
      return;
    }
    const lane=hit.el.dataset.lane;
    // Sortable throttles its own fallback hit test. At mouse-up the pointer
    // can already be over another column, or its header, ahead of that frame.
    const stack=$('.mb-stack',hit.el);
    const after=[...stack.querySelectorAll('.mb-card')].find(card=>{
      if(card===e.item)return false;
      const box=card.getBoundingClientRect();
      return pt.clientY<box.y+box.height/2;
    });
    const before=after?.dataset.id||stack.dataset.next||null;
    if(source.stage===lane&&before===originalNext){draw(true);return}
    if(lane!==source.stage&&Number(stack.dataset.size)>=cut)cut++;
    const feedback=toastVersion;
    run(async()=>{
      let moved;
      try{
        moved=await update('move',{id:source.key,stage:lane,before});
      }catch(err){draw(true);throw err}
      if(feedback!==toastVersion)return;
      const movedCard=lanes.querySelector('[data-id="'+CSS.escape(source.key)+'"]');
      movedCard?.scrollIntoView({block:'nearest',inline:'nearest'});
      const title=short($('.mb-title',e.item).textContent,24);
      say('「'+title+'」'+(source.stage===lane?'已调整顺序':'已移至'+stages[lane]),'撤销',()=>
        update('undoMove',{id:source.key,moved}));
    });
  }
  async function joinCards(a,b){
    if(!a.active||!b.active){
      await showCard(a);await showCard(b);
      return;
    }
    // Attach only to the two live PTYs under the pointer. No launch, text
    // injection or model invocation is needed to get them talking.
    const ids=[a.key,b.key];
    for(const key of ids)await reconnect(key);
    const views=ids.map(key=>panes.get(key));
    const existing=roundDesk.owner(a.key);
    if(existing?.ids.includes(b.key))return;
    const {undoToken,...j}=await api('rounds',{op:'connect',fromDrop:true,ids,numbers:views.map(p=>p.number),aliases:views.map(p=>p.alias||'')});
    roundDesk.receive(j);
    await focusPane(views[0],true);
    say('已组队',undoToken&&'撤销',async()=>{
      const result=await api('rounds',{op:'undoConnect',id:j.id,undoToken});
      roundDesk.receive(result);
      await sync();say('已撤销组队');
    });
  }
  window.addEventListener('keydown',e=>{
    if(board.hidden||desk.active()||e.shiftKey||e.altKey||e.repeat||e.isComposing||
       !(e.metaKey||e.ctrlKey)||e.key.toLowerCase()!=='z'||document.querySelector('dialog[open]')||
       e.target.closest('input,textarea,[contenteditable]'))return;
    const undo=toast.querySelector('button[aria-label="撤销"]');
    if(undo){e.preventDefault();undo.click()}
  });
  function highlightTeam(e){
    if(dragging)return;
    const group=e.target.closest('.mb-card')?.dataset.team;
    if(group===lanes.dataset.highlight)return;
    if(group)lanes.dataset.highlight=group;else delete lanes.dataset.highlight;
    for(const card of lanes.querySelectorAll('[data-team]'))card.classList.toggle('mb-related',card.dataset.team===group);
  }
  lanes.addEventListener('pointerover',highlightTeam);
  lanes.addEventListener('pointerleave',highlightTeam);
  lanes.addEventListener('focusin',highlightTeam);
  lanes.addEventListener('focusout',()=>highlightTeam({target:lanes}));
  const routeNames={linked:'已关联',draft:'待发送',submitted:'已提交',accepted:'已接手',done:'已完成'};
  const draftLinks=new Map();
  function submitted(session,text) {
    const dest='codex:'+session.hostId+':'+getSessionConversationKey(session);
    const draft=draftLinks.get(dest);
    if(!draft||!text.includes(draft.text))return;
    draftLinks.delete(dest);
    run(()=>transition(draft.route,'submitted'));
  }
  function transition(route,state) {
    return update('transition',{id:route.id,to:route.to,version:route.version,state});
  }
  function present(c) {
    return !!(c.busy||c.active||c.wait||c.inUse||c.meta.pinned||
      (c.meta.stage&&c.meta.stage!=='done')||c.children?.length||
      routes.some(r=>r.state!=='done'&&(c.key===r.id||c.key===r.to)));
  }
  function openSearch(){
    more.open=false;
    loadHistory();
    quick.open();
  }
  async function inWindows(fn){if(!desk.active())await restoreRoute('windows/');return fn()}
  function quickItems(placement){
    merge();
    const rows=[];
    const known=new Set();
    function addWindow(key){
      if(known.has(key))return;
      const pane=panes.get(key),saved=desk.parked.get(key),c=cards.get(key)||pane?.card;
      if(!c)return;
      known.add(key);
      if(key===placement?.target)return;
      const provider=teams[c.type],name=pane?.alias||window.MioTalk?.person(key)?.alias||saved?.alias||c.topic||(!c.fresh&&c.title)||c.project||provider;
      const place=pane?.number||saved?.number;
      const status=saved?'已收起':key===focusKey?'当前':'';
      rows.push({id:key,kind:'window',name,provider:c.type,
        detail:[place,provider,c.project!==name?c.project:'',labelHost(c.host),status].filter(Boolean).join(' · '),
        keywords:[c.cwd,c.route,provider,place,c.type],run:()=>placement?openInSplit({id:key},placement):inWindows(()=>pane?focusPane(pane,true):reconnect(key))});
    }
    for(const item of [...panes.values()].sort((a,b)=>b.used-a.used))addWindow(item.key);
    for(const t of terminals)addWindow(t.id);
    const act=(id,name,icon,action,keywords,provider,detail)=>rows.push({id:'action:'+id,kind:'action',name,icon,provider,keywords,detail,run:action});
    act('terminals','查看全部终端','square-terminal',showTerminals,['分屏','窗口','工作区','terminal']);
    const target=launchLocation();
    for(const type of ['codex','claude','agy']){
      act(type,'新建 '+teams[type]+' 终端','square-terminal',()=>inWindows(()=>launchCli(type)),[type,teams[type],'terminal'],type,
        [labelHost(target.host),target.cwd&&projectName(target.cwd)].filter(Boolean).join(' · '));
    }
    if(!create.hidden)act('group',create.ariaLabel,'share-2',()=>roundDesk.primary(),['组队','消息','分工']);
    if(!remote&&capabilities.cliOptions&&execution==='mac')act('configure','账号与启动配置','sliders-horizontal',()=>windowOptions.open(),['设置','claude','agy','codex']);
    act('start','新终端设置','settings-2',launchSettings,['运行设备','项目目录','登录','额度','API']);
    if(!remote&&capabilities.codexProfiles)act('profiles','管理个人登录','laptop',profiles.manage,['Codex','Plus','账号','额度']);
    if(!desk.attention.hidden)act('pending','跳到等我处理的窗口','bell',desk.jumpAttention,['待授权','需要我','待确认']);
    if(desk.inWall()&&desk.view.totalPanels>1)for(const b of layoutControls.children){
      act(b.ariaLabel,b.ariaLabel+'布局','columns-2',()=>b.click(),['视图','窗口','排布',b.title]);
    }
    if(window.MioFileActions?.available())act('files','工作文件','file-text',()=>MioFiles.show(),['资源','类型','用途','files']);
    act('flow','调用图','workflow',()=>restoreRoute('flow'),['调用','分工']);
    act('plan','手动编排','network',()=>restoreRoute('plan'),['连线','流程']);
    act('board','按助手浏览','layout-dashboard',()=>restoreRoute('team'),['看板','工作区']);
    act('stage','查看进度','panels-top-left',()=>restoreRoute('stage'),['任务']);
    act('refresh','刷新会话','history',()=>sync(true),['同步']);
    for(const c of [...cards.values()].filter(c=>c.type!=='task'&&!known.has(c.key)&&!liveCounterpart(c)).sort((a,b)=>b.time-a.time)){
      rows.push({id:c.key,kind:'history',name:c.title,provider:c.type,
        detail:[teams[c.type],c.project,labelHost(c.host),ago(c.time)].filter(Boolean).join(' · '),
        keywords:[c.cwd,teams[c.type],c.type],run:()=>{
          if(placement)return openInSplit({id:c.key},placement);
          // A title chosen in a normal chat should open like its sidebar row.
          if(board.hidden||desk.inWall()){
            if(c.session)return selectSession(c.session,{trusted:true});
            if(window.MioTalk?.entry(c.key))return MioTalk.open(c.key);
          }
          return inWindows(()=>showCard(c));
        }});
    }
    return rows;
  }
  window.addEventListener('keydown',e=>{
    if(e.isComposing||e.repeat||!(e.metaKey||e.ctrlKey)||e.key.toLowerCase()!=='k'||e.altKey||e.shiftKey)return;
    if(e.ctrlKey&&!e.metaKey&&e.target.closest('.mw-mount'))return;
    e.preventDefault();e.stopImmediatePropagation();
    if(!document.querySelector('dialog[open]'))openSearch();
  },true);
  function pick(type='',open=false) {
    loadHistory();
    merge();
    const {content,footer}=openPanel(open?'打开会话':'固定会话到看板',type||'task');
    const input=node('input','mb-field');
    input.type='search';input.placeholder='搜索设备、项目或标题';
    const tabs=node('div','mb-mode');
    const list=node('div','mb-results mb-pick');
    content.append(tabs,input,list);
    let size=6;
    function render() {
      const q=input.value.trim().toLowerCase();
      list.replaceChildren();
      const items=[...cards.values()].filter(c=>c.type!=='task'&&(!type||type===c.type)&&
        (!q||[c.title,c.cwd,labelHost(c.host),teams[c.type]].join(' ').toLowerCase().includes(q)))
        .sort((a,b)=>b.time-a.time);
      for(const c of items.slice(0,size)){
        const b=button(c.title,'',async()=>{
          if(open)return showCard(c);
          await update('pin',{id:c.key,value:true});
          chooseScope('all');panel.close();say('会话已加入');
        });
        const label=node('span','');
        label.append(node('strong','',c.title),node('small','',labelHost(c.host)+' · '+c.project+' · '+ago(c.time)));
        b.replaceChildren(avatar(c.type,c.key),label,DualIcon(open?(panes.has(c.key)?'check':'arrow-right'):(c.meta.pinned?'check':'plus')));
        list.append(b);
      }
      if(!items.length)list.append(node('p','mb-copy','没有匹配的会话'));
      if(items.length>size)list.append(button('查看更多','chevron-down',()=>{size+=12;render()}));
      for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.dataset.provider===type));
    }
    for(const [key,name] of Object.entries({'':'全部',codex:'Codex',claude:'Claude',agy:'AGY'})){
      const b=button(name,'',()=>{type=key;size=6;render()});
      b.dataset.provider=key;tabs.append(b);
    }
    refreshPicker=render;input.oninput=()=>{size=6;render()};render();input.focus();
    footer.append(node('span','mb-copy',open?'已打开的会话会直接切换到原窗口。':'只在工作区显示，不启动模型。'));
  }
  function bird(){
    const el=node('span','mb-bird');
    el.ariaHidden='true';
    const image=node('img');
    image.src='/arts/dove.svg';image.alt='';
    el.append(image);
    return el;
  }
  function endpoint(c) {
    const el=button(c.title,'',()=>showCard(c));
    el.classList.add('mb-end','mb-'+c.type);
    const words=node('span','');
    words.append(node('small','',[teams[c.type],labelHost(c.host),status(c)].filter(Boolean).join(' · ')),node('strong','',c.title));
    el.replaceChildren(avatar(c.type,c.key),words);
    el.dataset.id=c.key;
    return el;
  }
  function routeDetail(r,a,b) {
    const {content,footer}=openPanel('会话连线');
    const steps=node('div','mb-steps');
    for(const [key,name] of Object.entries(routeNames)){
      if(steps.children.length)steps.append(DualIcon('chevron-right',12));
      steps.append(node(key===r.state?'b':'span','',name));
    }
    content.append(endpoint(a),steps,endpoint(b));
    const detailText={
      linked:'仅连接了两段对话，未传递消息。',draft:'交接草稿尚未确认发送。外部终端发送后，可在这里标记接手。',
      submitted:'Mio 已接收提交或排队请求。确认接手后可更新状态。',
      accepted:'已手动确认接手。需要对方回传时，可以发起反向交接。',
      done:'这次交接已完成，原对话仍可继续。'
    };
    content.append(node('p','mb-copy',detailText[r.state]));
    if(a.type!=='task'){
      content.append(button('并排打开','columns-2',()=>pair(a,b)),button('对照两份回复','share-2',()=>taskPanel([a,b])));
    }
    if(a.type!=='task')content.append(button('从 '+teams[b.type]+' 交回','arrow-left',()=>handoff(b,a.type,a)));
    if(r.state==='linked'||r.state==='draft')content.append(button('准备交接草稿','square-pen',()=>handoff(a,b.type,b)));
    footer.append(button('解除关联','x',async()=>{await update('unlink',{id:r.id,to:r.to});panel.close()}),node('span','mb-fill'));
    if(r.state!=='done'){
      const state=r.state==='accepted'?'done':'accepted';
      const b=button(state==='done'?'标记完成':'确认接手','check',async()=>{await transition(r,state);panel.close()});
      b.classList.add('mb-primary');footer.append(b);
    }
  }
  const seen=new Set();
  function drawRoutes(visible) {
    const keys=new Set(visible.map(c=>c.key));
    flight.replaceChildren();
    if(modeKey!=='team'||scope!=='links')return;
    const edges=routes.filter(r=>(r.state!=='done'||scope==='links')&&(keys.has(r.id)||keys.has(r.to)))
      .sort((a,b)=>b.time-a.time);
    const parents=visible.filter(c=>c.children?.length);
    const section=node('div','mb-flight-head');
    section.append(node('h2','','交接动态'),node('small','',edges.length+parents.length));
    flight.append(section);
    function line(a,b,label,action,animate=false) {
      const row=node('div','mb-flight-row');
      const path=button(label,'',action);
      path.classList.add('mb-path');
      path.replaceChildren(node('span','mb-wire'),node('span','mb-stamp',label),DualIcon('chevron-right',15));
      if(animate&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
        const messenger=bird();
        messenger.addEventListener('animationend',()=>messenger.remove());
        path.append(messenger);
      }
      row.append(endpoint(a),path,b);
      function highlight(on) {
        for(const card of lanes.querySelectorAll('.mb-card')) {
          if(card.dataset.id===a.key||card.dataset.id===b.dataset.id)card.classList.toggle('mb-related',on);
        }
      }
      row.onpointerenter=()=>highlight(true);
      row.onpointerleave=()=>highlight(false);
      row.onfocusin=()=>highlight(true);
      row.onfocusout=()=>highlight(false);
      flight.append(row);
    }
    for(const r of edges) {
      const a=cards.get(r.id),b=cards.get(r.to);
      if(!a||!b){
        flight.append(node('p','mb-copy','关联的会话暂未接入 · '+routeNames[r.state]));continue;
      }
      const label=r.state==='submitted'&&b.wait?'等待确认':r.state==='submitted'&&b.busy?'目标运行中':routeNames[r.state];
      line(a,endpoint(b),label,()=>routeDetail(r,a,b),
        ['submitted','accepted'].includes(r.state)&&!seen.has(r.version)&&Date.now()-r.time<30000);
      seen.add(r.version);
    }
    for(const c of parents) {
      const people=node('div','mb-assist');
      people.append(avatar(c.type,c.key),node('span','',c.children.slice(0,3).map(x=>x.name||'助手').join('、')+(c.children.length>3?' 等 '+c.children.length+' 位':'')));
      line(c,people,'并行处理中',()=>detail(c));
    }
    if(!edges.length&&!parents.length)flight.replaceChildren();
  }

  function openPanel(title,type='task') {
    clearToast();
    openedJob='';panel.ariaLabel=title;
    const top=node('div','mb-panel-head');
    const content=node('div','mb-detail');
    const footer=node('div','mb-actions');
    top.append(avatar(type),node('strong','',title),button('关闭','x',()=>panel.close(),true));
    refreshPicker=null;
    panel.classList.remove('mb-wide','mb-settings');
    panel.replaceChildren(top,content,node('div','mb-feedback'),footer);
    if(!panel.open)panel.showModal();
    content.scrollTop=0;
    return {content,footer};
  }
  function visibleReply(r){
    return ['user','agent','assistant'].includes(r.speaker)&&r.text&&!isInternalTranscriptText(r.text);
  }
  async function recent(c) {
    if(c.type==='task'||c.fresh)return [];
    if(c.dialog)return (await api('chat',{op:'details',id:c.key})).messages.slice(-4);
    if(c.type==='codex') {
      const s=c.session;
      let conversation=getTranscriptForSession(s).filter(visibleReply);
      if(!conversation.some(r=>r.speaker!=='user')&&!c.group.latestAgentMessage){
        const detail=await fetchSharedSessionDetail(s,new URLSearchParams({hostId:s.hostId,full:'1'}));
        conversation=(detail.transcript||[]).filter(visibleReply);
      }
      if(conversation.length)return conversation.slice(-4).map(r=>({role:r.speaker,text:MioMessage.visible(String(r.text),r.speaker)}));
      return [{role:'user',text:MioMessage.visible(c.group.latestUserMessage||'','user')},{role:'assistant',text:c.group.latestAgentMessage}].filter(m=>m.text);
    }
    const result=await api('detail?'+new URLSearchParams({provider:c.type,id:c.record.id,host:c.host}));
    return result.messages?.length?result.messages:[{role:'assistant',text:result.summary}];
  }
  function newNote(c) {
    const input=node('textarea','mb-field');
    input.maxLength=2000;
    input.placeholder='写下进度、下一步或要交接的内容';
    input.value=c.meta.notes||'';
    const save=button('保存备注','check',async()=>{
      await update('note',{id:c.key,notes:input.value,previous:c.meta.notes||''});
      c.meta=store.cards[c.key];save.disabled=true;say('备注已同步');
    });
    save.disabled=true;
    input.oninput=()=>save.disabled=input.value===(c.meta.notes||'');
    const wrap=node('section','mb-note');
    const row=node('div','mb-row');
    row.append(node('b','','共享备注'),save);
    wrap.append(row,input);return wrap;
  }
  async function detail(c) {
    const {content,footer}=openPanel(teams[c.type],c.type);
    const statusRow=node('div','mb-row');
    statusRow.append(node('span','mb-copy',[labelHost(c.host),short(c.cwd,110),status(c)].filter(Boolean).join(' · ')),
      menu('进度','',new Map(Object.entries(stages)),c.stage,async value=>{
        await update('move',{id:c.key,stage:value});await detail(cards.get(c.key));
      }));
    content.append(node('h2','',c.title),statusRow);
    if(c.record?.resumeReason&&!c.active)content.append(node('div','mb-reason',c.record.resumeReason));
    const native=nativeCodex(c);
    if(native && !remote) {
      const row=node('div','mb-origin');
      const open=node('a','','在原生 Codex 打开');
      open.href='codex://threads/'+native.sessionId;
      row.append(open,node('small','','在这里继续会使用 Mio 网关，原生登录不变。'));
      content.append(row);
    }
    const history=node('div','mb-recent');
    if(c.type!=='task')history.textContent='读取最近消息…';
    if(!c.fresh)content.append(history);
    if(c.meta.notes||c.type==='task'){
      const older=node('details','mw-source');older.append(node('summary','','备注'),newNote(c));content.append(older);
    }
    if(!c.fresh&&c.host&&c.cwd)content.append(button('新建终端','square-terminal',()=>launchCli(c.type,c)));
    if(native)content.append(continueCodex(c,native));
    if(!c.fresh&&c.type!=='task')content.append(button('处理这段回复','file-text',()=>taskPanel([c])));
    const links=(c.meta.links||[]).map(key=>cards.get(key)).filter(Boolean);
    if(links.length)content.append(node('b','','关联会话'));
    for(const target of links) {
      const row=node('div','mb-row');
      row.append(button(teams[target.type]+' · '+short(target.title,34),'arrow-right',()=>detail(target)),button('取消关联','x',async()=>{
        await update('unlink',{id:c.key,to:target.key});await detail(cards.get(c.key));
      },true));
      content.append(row);
    }
    if(c.children?.length)content.append(node('div','mb-copy','处理中 · '+c.children.map(x=>x.name).join('、')));
    if(c.type==='task')footer.append(button('删除任务','trash-2',async()=>{
      if(confirm('删除这条任务和备注？关联的原对话会保留。')){await update('delete',{id:c.key});panel.close()}
    }));
    if(c.dialog||c.session||c.record) {
      const pin=button(c.meta.pinned?'取消固定':'固定到工作区','bookmark',async()=>{
        await update('pin',{id:c.key,value:!c.meta.pinned});
        panel.close();chooseScope('all');
      });
      content.insertBefore(pin,history);
    }
    footer.append(node('span','mb-fill'));
    const transfer=button('交接给…','share-2',()=>handoff(cards.get(c.key)));
    if(!c.fresh)footer.append(transfer);
    if(c.dialog||c.session||c.active||c.record?.canResume) {
      const resume=button(c.active?'返回终端':c.session||c.dialog?'图形对话':'继续原会话',c.session||c.dialog?'message-square':'square-terminal',()=>showCard(c));
      resume.classList.add('mb-primary');footer.append(resume);
    }else transfer.classList.add('mb-primary');
    const rows=await recent(c);
    history.replaceChildren();
    for(const row of rows.slice(-3)) {
      const line=node('div','mb-snippet');
      const message=String(row.text||'').replace(/(?:sk-|dual-api-|Bearer\s+)[\w.+/=-]{10,}/ig,'[已隐藏]');
      const body=prose(message.slice(0,800)+(message.length>800?'…':''),c);
      line.append(node('strong','',row.role==='user'?'我':teams[c.type]),body);
      history.append(line);
    }
    if(!rows.length&&c.session)history.textContent='进入原对话查看完整记录。';
    history.querySelector('.mb-snippet:last-child')?.scrollIntoView({block:'nearest'});
  }
  async function handoff(c,toType,preferred) {
    const {content,footer}=openPanel('交接任务',c.type);
    content.append(node('h2','',c.title));
    const choices=()=>[...cards.values()].filter(item=>item!==c && item.key!==c.key && item.type!=='task');

    const provider=node('div','mb-mode');
    const match=node('input','mb-field');
    match.type='search';match.placeholder='选择已有对话 · 可搜索项目或标题';
    const results=node('div','mb-results');
    const draft=node('textarea','mb-field mb-draft');
    draft.maxLength=2400;
    draft.placeholder='写给接手助手的任务和要点';
    const note=node('p','mb-copy','只准备草稿，不自动发送。请检查内容和目标设备上的项目路径。');
    content.append(provider,match,results,node('b','','交接草稿'),draft,note);
    let selected;
    const link=button('仅关联','share-2',async()=>{
      if(routes.some(r=>[r.id,r.to].includes(c.key)&&[r.id,r.to].includes(selected.key)&&r.state!=='done'))return say('这两段对话已关联。');
      await update('link',{id:c.key,to:selected.key});
      panel.close();chooseScope('all');switchMode('team');
    });
    const next=button('选择对话','arrow-right',async()=>{
      const dest=selected;
      if(!dest||!draft.value.trim())return;
      next.disabled=true;
      try {
        if(!dest.session)await copyTextToClipboard(draft.value);
        await update('link',{id:c.key,to:dest.key,draft:true});
        const route=store.routes.find(r=>r.id===c.key&&r.to===dest.key);
        if(dest.session)draftLinks.set(dest.key,{route,text:draft.value});
        await resumeCard(dest,draft.value);
      }finally{next.disabled=false}
    });
    next.classList.add('mb-primary');
    footer.append(button('返回','arrow-left',()=>detail(c)),node('span','mb-fill'),
      button('复制草稿','copy',async()=>{await copyTextToClipboard(draft.value);say('已复制')}),link,next);
    const ok=()=>{
      link.disabled=!selected;
      next.disabled=!selected||!draft.value.trim()||!(selected.session||selected.active||selected.record?.canResume);
    };
    function render() {
      selected=null;ok();
      next.ariaLabel=next.title=next.textContent='选择对话';
      results.replaceChildren();
      const q=match.value.toLowerCase();
      const sorted=choices().sort((a,b)=>Number(b.key===preferred?.key)-Number(a.key===preferred?.key)||Number(present(b))-Number(present(a))||Number(b.location===c.location)-Number(a.location===c.location)||b.time-a.time);
      for(const row of sorted) {
        if(results.childElementCount>=8)break;
        if((toType&&row.type!==toType)||![row.title,row.cwd,teams[row.type]].join(' ').toLowerCase().includes(q))continue;
        const b=button(row.title,'',()=>{
          selected=row;
          for(const el of results.children)el.setAttribute('aria-pressed',String(el===b));
          next.ariaLabel=next.title=next.textContent=selected.session?'带入原对话':'复制并打开终端';
          note.textContent=!selected.session&&!selected.active&&!selected.record?.canResume?'这段对话可关联，需在原应用中粘贴草稿。':selected.session?'草稿将追加到输入框，确认后再发送。':'草稿会复制到剪贴板，由你在目标终端粘贴发送。';
          ok();
        });
        const label=node('span','');
        label.append(node('strong','',row.title),node('small','',labelHost(row.host)+' · '+row.project));
        b.replaceChildren(avatar(row.type),label);
        results.append(b);
        if(preferred?.key===row.key)b.click();
      }
      if(!results.children.length)results.append(node('span','mb-copy','没有可续作的会话。可复制草稿，到目标应用中继续。'));
      for(const b of provider.children)b.setAttribute('aria-pressed',String(b.dataset.provider===toType));
    }
    toType=toType||'';
    for(const [k,name] of Object.entries({'':'全部',codex:'Codex',claude:'Claude',agy:'AGY'})) {
      const b=button(name,'',()=>{toType=k;render()});
      b.dataset.provider=k;provider.append(b);
    }
    refreshPicker=()=>{if(!selected)render()};
    match.oninput=render;draft.oninput=ok;
    render();preferred=null;
    const recentMessages=await recent(c);
    const excerpt=recentMessages.findLast(r=>r.role!=='user')?.text;
    if(!draft.value)draft.value=['任务 · '+c.title,c.cwd?'原项目 · '+c.cwd:'',
      c.meta.notes?'备注 · '+c.meta.notes.slice(0,1300):'',
      excerpt?'上次进展（仅供参考）\n'+short(excerpt,560):''].filter(Boolean).join('\n\n').slice(0,2200);
    ok();
  }
  async function resumeCard(c,text='') {
    if(!c.session)return terminal(c,text);
    const key=getSessionKey(c.session);
    await selectSession(c.session,{trusted:true});
    if (getSessionKey(getSelectedSession())!==key) return;
    panel.close();hide();
    putDraft(c,text);
  }
  function putDraft(c,text){
    const key=getSessionKey(c.session);
    if(getSessionKey(getSelectedSession())!==key)return say('目标会话已切换，未修改草稿。');
    const input=$('#input-text');
    if (text) {
      const draft=getComposerDraftForSessionKey(key);
      draft.text=[draft.text,text].filter(Boolean).join('\n\n');
      draft.selectionStart=draft.selectionEnd=draft.text.length;
      setComposerDraftForSessionKey(key,draft);
      if(getMountedComposerSessionKey()===key)applyMountedComposerDraft(key,draft);
      input.dispatchEvent(new Event('input',{bubbles:true}));
      say('交接内容已放入草稿，尚未发送');
    }
    input.focus({preventScroll:true});
  }

  // One copy of the existing xterm styles for every terminal. Keep xterm's
  // character measurements and row mutations out of the workbench CSS tree.
  let assets,terminalStyle;
  function fileSession(c){
    return c.session||{hostId:c.host,cwd:c.cwd||terminals.find(t=>t.id===c.key)?.cwd,sessionId:''};
  }
  // Read only the logical line under the pointer. Buffer coordinates count
  // terminal cells, not UTF-16 offsets (wide characters, emoji, soft wraps).
  function fileLinks(term,c,y){
    const b=term.buffer.active,cols=term.cols;
    let first=y-1;
    while(first>0&&b.getLine(first)?.isWrapped)first--;
    let text='';
    const cells=[];
    for(let n=first;n<b.length;n++){
      const line=b.getLine(n);
      if(n>first&&!line.isWrapped)break;
      for(let i=0;i<cols;i++){
        const cell=line.getCell(i),width=cell.getWidth();
        if(!width)continue;
        const s=cell.getChars();
        if(!s&&i===cols-1&&b.getLine(n+1)?.isWrapped&&b.getLine(n+1).getCell(0).getWidth()===2)continue;
        const point={x:i+1,y:n+1,width};
        text+=s||' ';
        for(let k=0;k<(s||' ').length;k++)cells.push(point);
      }
    }
    const links=[];
    for(const {start,end,raw} of MioPreview.paths(text)){
      const a=cells[start],z=cells[end-1];
      if(y<a.y||y>z.y)continue;
      links.push({text:raw,range:{start:{x:a.x,y:a.y},end:{x:z.x+z.width-1,y:z.y}},
        activate:event=>{
          if(event.button===0&&!term.hasSelection())MioPreview.openPath(fileSession(c),raw);
        }});
    }
    return links;
  }
  function terminalMount(box){
    if(!terminalStyle){
      const sheet=$('link[href^="/vendor/xterm/xterm.css"]').sheet;
      terminalStyle=new CSSStyleSheet();
      terminalStyle.replaceSync([...sheet.cssRules].map(rule=>rule.cssText).join('\n')+
        '.mw-inner,.xterm{height:100%;letter-spacing:normal;font-variant-ligatures:none}.xterm .xterm-viewport{background:var(--terminal-bg)}');
    }
    const host=node('div','mw-mount');
    const shadow=host.attachShadow({mode:'open'});
    shadow.adoptedStyleSheets=[terminalStyle];
    const mount=node('div','mw-inner');
    shadow.append(mount);box.append(host);
    return mount;
  }
  // xterm 6.0.0 requests a selection repaint on every scroll, even when
  // no text is selected. Its DOM renderer then rebuilds every row, bypassing
  // the normal pause for hidden panes. Skip only consecutive empty paints.
  function skipEmptySelectionPaint(term){
    const renderer=term._core?._renderService;
    if(!renderer?.handleSelectionChanged)return;
    const paint=renderer.handleSelectionChanged.bind(renderer);
    let selected=false;
    renderer.handleSelectionChanged=(start,end,column)=>{
      if(!selected&&!start&&!end)return;
      selected=!!(start||end);
      paint(start,end,column);
    };
  }
  function terminalAssets() {
    assets ||= Promise.all(['xterm','addon-fit'].map(file=>new Promise((resolve,reject)=>{
      const script=node('script');
      script.src='/vendor/xterm/'+file+'.js';
      script.onload=resolve;script.onerror=()=>reject(Error('终端组件未加载'));
      document.head.append(script);
    })));
    return assets;
  }
  // Keep native PTYs on the relay. Panels here only subscribe and detach.
  const app=$('.shell>.main');
  const dock=node('div','mw-dock'), feed=node('section','mw-feed');
  const strip=node('div','mw-strip');
  const newLabel=node('span','mw-new-label','新建终端');
  newLabel.prepend(DualIcon('plus',14));
  strip.append(newLabel);
  const launchers=[];
  for(const type of ['codex','claude','agy']){
    const b=button('新建终端 · '+teams[type],'',()=>launchCli(type));
    b.classList.add('mw-provider');
    b.replaceChildren(avatar(type),node('span','',teams[type]));
    launchers.push(b);
    strip.append(b);
  }
  const configureWindow=button('账号与启动配置','sliders-horizontal',()=>windowOptions.open());
  const openTerminal=button('打开终端','square-terminal',()=>{
    const {content}=openPanel('打开终端');
    content.classList.add('mw-launch-list');
    const place=launchLocation();
    if(!place.cwd&&desk.inWall()&&wallSource?.host===place.host)place.cwd=wallSource.cwd||'';
    const folders=new Set([place.cwd,'']);
    for(const x of window.MioTalk?.participants()||[])if(x.host===place.host&&x.cwd)folders.add(x.cwd);
    for(const c of cards.values())if(c.host===place.host&&c.cwd)folders.add(c.cwd);
    const names=new Map();
    for(const path of folders)if(path)names.set(projectName(path),(names.get(projectName(path))||0)+1);
    const choices=new Map([...folders].map(path=>[path,!path?'主目录':names.get(projectName(path))>1?path:projectName(path)]));
    const row=node('div','mw-route');
    function pick(cwd){
      place.cwd=cwd;
      const select=menu('项目目录','folder',choices,cwd,pick);
      select.title=cwd||'主目录';
      row.replaceChildren(node('span','',labelHost(place.host)),select);
    }
    pick(place.cwd);
    content.append(row);
    for(const type of ['codex','claude','agy']){
      const entry=button(teams[type],'',()=>{panel.close();return launchCli(type,place)});
      entry.prepend(avatar(type));content.append(entry);
    }
  });
  menuBody.prepend(openTerminal,startup,configureWindow);
  function compactLauncher(){
    const compact=!!panes.size||board.classList.contains('mf-open');
    openTerminal.hidden=!compact&&desk.active();
    if(compact===!newLabel.parentElement)return;
    if(compact){
      newLabel.remove();
      for(const b of launchers)b.remove();
    }else{
      strip.prepend(newLabel,...launchers);
    }
  }
  const emptyOptions=button('账号与启动配置','sliders-horizontal',()=>windowOptions.open());
  emptyOptions.classList.add('mw-configure');
  emptyOptions.hidden=true;
  strip.append(emptyOptions,node('span','mb-fill'));
  const landing=node('section','mw-landing');
  const running=node('div','mw-running');
  landing.append(node('p','mb-copy','没有打开的窗口'),running);
  layout.append(strip,landing,dock);
  layout.insertBefore(feed,flight);
  const panes=new Map();
  let execution='mac',sources=[],sourceId=localStorage.getItem('mio.cli.source')||'',terminals=[],jobs=[],inside=false,openedJob='',jobVersion='',focusKey='',editorPosition;
  const inFlight=j=>['writing','checking'].includes(j.phase);
  const phases={writing:'正在处理',checking:'正在复核',ready:'查看结果',failed:'需要处理',cancelled:'已停止'};
  let collapsing;
  const desk=MioWindows({board,dock,panes,node,button,avatar,teams,short,labelHost,projectName,
    activate:focusPane,change:windowMode,reopen:key=>reconnect(key,{key}),openWall:showTerminals,
    close:putAway,collapse(p){collapsing=collapse(p)},shareSelection,sideOpen:(p,position)=>{
      loadHistory();
      quick.open('',{add:true,target:p.key,position});
    },
    drop:(entry,key,position,moveExisting=false)=>openInSplit(entry,{add:true,target:key,position,moveExisting}),
    describe:p=>{
      const link=window.MioTalk?.relation(p.card.dialog?.id||p.key);
      if(!p.mail||link?.outgoing)return link;
    },
    switchKind:displaySwitch,action:async(p,kind,anchor)=>{
      if(kind==='runtime')return window.MioTalk?.runtimeMenu(p.kind==='pty'?{...p.card,terminalId:p.key,thread:p.launch?.thread,profileName:p.launch?.profileName}:p.card.dialog||{...p.card,...p.card.session,session:p.card.session},anchor);
      if(kind==='members'&&p.kind==='pty'){
        await focusPane(p);
        return MioMembers.toggle(anchor);
      }
      if(p.kind==='chat'){
        await focusPane(p,true);
        if(kind==='rename')return $('#rename-session-button')?.click();
        return window.MioTalk?.paneAction(null,kind,anchor);
      }
      return window.MioTalk?.paneAction(p.card.dialog?.id||p.key,kind,anchor);
    }});
  let flow;
  const roundDesk=MioRounds({node,button,avatar,prose,teams,panes,projectName,labelHost,api,openPanel,panel,layout,dock,onChange:()=>{desk.updateAttention();flow?.changed()},
    create,activeKey:()=>focusKey,terminalInfo:key=>terminals.find(t=>t.id===key),focusPane,launchCli,nativeCodex,reconnect,say,compactLauncher,features:()=>capabilities});
  flow=MioFlow({rail,back,newThread,layout,button,prose,node,avatar,teams,panes,roundDesk,desk,run,say,openPanel,panel,
    openSearch,api,launchCli,reconnect,focusPane,labelHost,activeKey:()=>focusKey,
    terminals:()=>terminals,cards:()=>cards});
  const profiles=MioProfiles({api,node,button,openPanel,panel,say,enabled:()=>!remote&&capabilities.codexProfiles,
    choose:chooseSource,settings:launchSettings,location:launchLocation,launch:value=>{localProfileProject();return launchCli('codex',undefined,'',false,value)}});
  mode.prepend(mode.lastElementChild);
  const teamStrip=$('.mr-strip',layout);
  const layoutControls=desk.controls;
  const quick=MioQuickOpen({node,button,avatar,options:quickItems,say});
  const terminalCount=node('span','mw-terminal-count');
  const terminalButton=button('终端','square-terminal',()=>desk.inWall()?gatherTerminals():showTerminals());
  const leaveTerminals=button('返回工作区','arrow-left',returnFromTerminals,true);
  const addTerminal=button('新建终端','plus',()=>openTerminal.click(),true);
  addTerminal.hidden=leaveTerminals.hidden=true;
  terminalButton.id='mb-trigger';
  terminalButton.append(terminalCount);
  const terminalRow=node('div','mw-terminal-row');
  desk.preset.hidden=true;
  terminalRow.append(terminalButton,desk.attention,addTerminal,leaveTerminals);
  $('.host-switcher-row').before(terminalRow);
  if(window.MioFileActions?.available()){
    const files=button('文件','file-text',()=>MioFiles.show());
    files.id='mf-trigger';
    terminalRow.after(files);
  }
  function countTerminals(){
    const count=window.MioTalk?.terminalCount()??terminals.length;
    terminalCount.textContent=count?String(count):'';
    terminalButton.title='查看全部终端';
    terminalButton.ariaPressed=String(desk.inWall());
    addTerminal.hidden=leaveTerminals.hidden=!desk.inWall();
    desk.updateAttention();
  }
  // Already on the terminals: keep the layout and return only the windows
  // that were put away since.
  async function gatherTerminals(){
    if(terminalButton.disabled)return;
    terminalButton.disabled=true;
    try{
      const away=terminals.map(t=>t.id).filter(id=>!desk.view.getPanel(id)&&!panes.get(id)?.ended);
      if(away.length)clearToast(toast);
      for(const id of away)await run(()=>panes.has(id)?focusPane(panes.get(id),true):reconnect(id));
      const p=desk.current();
      if(!away.length&&p)await focusPane(p,true);
    }finally{terminalButton.disabled=false}
  }
  let wallReturn,wallChat,wallSource;
  async function showTerminals(){
    if(desk.inWall()||terminalButton.disabled)return;
    terminalButton.disabled=true;
    wallReturn=route();wallChat=window.MioTalk?.currentId();wallSource=window.MioTalk?.fileView();
    // The terminal wall detaches the entire normal grid. Keep the shared
    // Codex editor (including its live status controls) in the document.
    releaseEditor();
    const remembered=desk.startWall();
    try{
      root.classList.add('mio-terminal-wall');
      countTerminals();
      await restoreRoute('windows/');
      if(wallReturn)await sync();
      if(!desk.inWall())return;
      // The first read can race another refresh. Attach only IDs actually
      // reported by this relay. An ended process is never relaunched.
      const keys=terminals.map(t=>t.id);
      await Promise.all(keys.filter(k=>!panes.has(k)).map(k=>run(()=>reconnect(k,remembered.get(k)||{key:k}))));
      if(!desk.inWall())return;
      const next=desk.finishWall(keys.filter(k=>panes.get(k)?.receive&&!panes.get(k).ended));
      focusKey='';
      if(next)await focusPane(next,true);
      else renderConversationNav();
      arrange();syncOutputs(0);
      if(root.classList.contains('mp-open'))MioPreview.syncQuote();
      if(mainWindow)localStorage.setItem(savedView,'terminals');
      history.replaceState(null,'',location.pathname+location.search+'#terminals');
      MioNavigation.changed();
    }finally{terminalButton.disabled=false}
  }
  function leaveWall({hiding=false}={}){
    if(!desk.inWall())return;
    root.classList.remove('mio-terminal-wall');
    const prior=desk.endWall();
    focusKey=prior?.key||'';
    // All extra panes have detached. Refresh once for the destination view.
    countTerminals();arrange();
    if(hiding)return;
    syncOutputs(0);renderConversationNav();
    if(mainWindow)localStorage.setItem(savedView,'windows');
    history.replaceState(null,'',location.pathname+location.search+'#windows');
  }
  async function returnFromTerminals(){
    const prior=wallReturn,chat=wallChat;
    if(prior){leaveWall();return restoreRoute(prior)}
    hide();
    // Opening that conversation beside a terminal moved it out of its page.
    if(chat&&MioTalk.currentId()!==chat)await MioTalk.open(chat);
  }
  const empty=node('div','mw-terminal-empty');
  const begin=button('在原生终端中开始','square-terminal',()=>openTerminal.click());
  const bringBack=button('接回全部终端','panels-top-left',()=>terminalButton.click());
  empty.append(begin,bringBack);
  layout.append(empty);
  function terminalTheme(){
    const dark=root.dataset.theme==='dark-tech';
    const css=getComputedStyle(root),get=name=>css.getPropertyValue('--palette-'+name).trim();
    const family=root.dataset.palette||'mio';
    const fg=get('text')||(dark?'#ececf2':'#252833');
    const accent=get('accent')||(dark?'#c1a6ff':'#6746a7');
    // xterm uses the RGB channels for contrast even when alpha is zero.
    const theme={background:family==='photo'?get('bg')+'00':get('terminal')||(dark?'#191a20':'#fdfdfd'),foreground:fg,cursor:accent,
      cursorAccent:get('bg'),selectionBackground:accent+(dark?'4d':'36')};
    if(!dark)Object.assign(theme,{
      black:'#22242b',brightBlack:'#62687b',red:'#b2273c',brightRed:'#bc3045',green:'#26704a',brightGreen:'#198458',
      yellow:'#885601',brightYellow:'#976505',blue:'#2c5ca3',brightBlue:'#1863be',magenta:'#873f96',brightMagenta:'#9f3b94',
      cyan:'#007578',brightCyan:'#0d8086',white:'#424656',brightWhite:'#1d2029'});
    if(family!=='mio')Object.assign(theme,{blue:get('link'),green:get('green'),brightBlue:get('link'),white:fg,
      brightBlack:get('muted'),cyan:dark?'#8fc9bf':'#196c72',yellow:dark?'#e5bb78':'#845c1d',
      red:dark?'#ec9291':'#ad3846',magenta:dark?'#d3a6d5':'#924473'});
    return theme;
  }
  window.addEventListener('mio:appearance',()=>{
    const style=terminalTheme();
    for(const p of panes.values())if(p.term)p.term.options.theme=style;
  });
  function renderLive(){
    running.replaceChildren();
    const available=terminals.filter(t=>cards.has(t.id)&&!desk.parked.has(t.id)&&(!project||cards.get(t.id).location===project));
    if(!available.length)return;
    const label=node('div','mw-live-label');
    label.append(node('span','','接回窗口 · '+available.length));
    if(available.length>1)label.append(button('全部接回','columns-2',async()=>{
      for(const t of available)await run(()=>reconnect(t.id));
    }));
    running.append(label);
    for(const t of available){
      const c=cards.get(t.id);
      const title=c.topic||(c.fresh?(c.project||teams[c.type])+' · '+(c.number||terminals.indexOf(t)+1):c.title);
      const b=button('接回 '+title,'',()=>reconnect(t.id));
      const subtitle=[teams[c.type],labelHost(c.host),c.route].filter(Boolean).join(' · ');
      b.title=title+' · '+subtitle;
      const meta=node('span','mw-live-name');
      meta.append(node('b','',title),node('small','',subtitle));
      const when=node('time','',new Date(t.started).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}));
      when.title='启动时间';
      b.replaceChildren(avatar(c.type,c.key),meta,when);
      running.append(b);
    }
  }
  function windowMode(open){
    clearToast();
    if(!open&&modeKey!=='flow'&&modeKey!=='plan')loadHistory();
    if(!board.hidden){
      root.classList.toggle('mb-open',!open);
      root.classList.toggle('mio-split',open);
      if(!desk.inWall()){
        if(mainWindow)localStorage.setItem(savedView,open?'windows':'board');
        window.history.replaceState(null,'',location.pathname+location.search+(open?'#windows':'#board'));
      }
    }
    MioNavigation.changed();window.MioMembers?.follow();
    board.classList.toggle('mw-empty-dock',!panes.size);
    roundDesk.updateAction();
    byTeam.ariaPressed=String(!open&&modeKey==='team');
    byStage.ariaPressed=String(!open&&modeKey==='stage');
    if(open)scopeTitle.textContent=project?projectName(project):'';
    draw(true);
    if(!desk.inWall())renderConversationNav();
  }
  const canReceive=p=>p.kind==='chat'||!!p.receive||
    !!p.room&&!p.room.input.form.hidden&&!p.room.input.readOnly;
  function expandChat(p){
    if(p.el.contains(app))return hide();
    return resumeCard(cards.get(p.key)||p.card);
  }
  function syncResume(p,c){
    const draft=getComposerDraftForSessionKey(getSessionKey(c.session));
    const preview=draft.text.trim()||draft.attachments.length&&draft.attachments[0].name||'';
    if(p.resumeText===preview)return;
    p.resumeText=preview;
    p.resume.classList.toggle('has-draft',!!preview);
    p.resume.replaceChildren();
    if(preview)p.resume.append(node('small','','草稿'));
    p.resume.append(node('span','',preview||'继续对话…'),DualIcon('square-pen',15));
  }

  // The regular Codex view has one editor. Keep inactive conversations visible
  // as previews, then bind the existing editor to the selected conversation.
  function previewChat(p,c){
    if(!p.preview||p.el.contains(app))return;
    syncResume(p,c);
    p.reader.update(c.session,c.group,!remote&&capabilities.codexProfiles);
  }
  function releaseEditor(){
    if(app.parentElement===shell)return;
    const owner=[...panes.values()].find(p=>p.el.contains(app));
    shell.insertBefore(app,board);
    if(owner){
      owner.preview.hidden=false;owner.resume.hidden=false;
      previewChat(owner,cards.get(owner.key)||owner.card);
    }
  }
  async function mountEditor(p){
    if(inside)await inside;
    if(p.el.contains(app)||!desk.active()||panes.get(focusKey)!==p)return;
    const session=p.card.session,key=getSessionKey(session);
    if(getSessionKey(getSelectedSession())!==key||state.shownSessionKey!==key){
      inside=selectSession(session,{trusted:true,intoPane:true});
      try{await inside}finally{inside=null}
    }
    if(getSessionKey(getSelectedSession())!==key)return;
    releaseEditor();
    if(!desk.active()||panes.get(focusKey)!==p)return;
    p.reader.update(null);
    p.preview.hidden=true;p.resume.hidden=true;p.el.append(app);
    window.dispatchEvent(new Event('resize'));
    if(editorPosition?.key===key){
      const {offset}=editorPosition;editorPosition=null;
      requestAnimationFrame(()=>{if(p.el.contains(app))$('#session-log').scrollTop=offset});
    }
  }
  async function focusPane(p,activate=false){
    if(panes.get(p.key)!==p)return;
    if(!desk.inWall()&&desk.backgroundHas(p.key)&&!desk.view.getPanel(p.key)){
      releaseEditor();desk.restoreBackground();
    }
    const changed=focusKey!==p.key;
    if(changed||activate||!desk.active()){
      focusKey=p.key;desk.focus(p,activate);window.MioMembers?.follow();
      MioNavigation.changed();
      if(changed){roundDesk.updateAction();startupLabel()}
    }
    if(p.kind==='chat'&&!p.el.contains(app)&&activate)await mountEditor(p);
    if(changed||activate){
      renderConversationNav();
      if(root.classList.contains('mp-open'))requestAnimationFrame(()=>MioPreview.syncQuote());
    }
    if(!activate||panel.open||panes.get(focusKey)!==p)return;
    // Dockview reveals a newly activated tab on the next frame. Respect
    // a later click in a different input while the renderer was hidden.
    const previous=document.activeElement;
    requestAnimationFrame(()=>{
      if(!desk.active()||panes.get(focusKey)!==p||panel.open)return;
      const active=document.activeElement;
      if(active!==previous&&!active.matches('body,.dv-tab,.conversation-card-top'))return;
      if(p.kind==='pty'){
        if(p.reading)p.nativeView.focus();
        else if(p.queue)p.queue.focus();else if(!p.ended)p.term?.focus();
        return;
      }
      if(p.room)p.room.focus();
      else if(p.el.contains(app))$('#input-text').focus({preventScroll:true});
      if(!p.el.contains(document.activeElement)){
        const log=$('.mi-log,#session-log,.mw-watch:not([hidden])',p.el);
        if(log){log.tabIndex=-1;log.focus({preventScroll:true})}
      }
    });
  }
  function arrange(){
    const empty=desk.inWall()?!desk.view.totalPanels:!panes.size;
    const first=!empty&&board.classList.contains('mw-empty-dock');
    board.classList.toggle('mw-empty-dock',empty);
    if(first&&!desk.inWall())desk.firstLayout();
    bringBack.hidden=!terminals.length;
    if(panes.size&&teamStrip.parentElement!==strip)strip.append(teamStrip);
    else if(!panes.size&&teamStrip.parentElement===strip)dock.before(teamStrip);
    roundDesk.render();
  }
  // Closing a window only puts a terminal away. Say so, and offer it back.
  async function putAway(p,options){
    const {key,title}=p,running=p.kind==='pty'&&!!p.receive&&!p.ended;
    detach(p,options);
    if(options||!running)return;
    await collapsing;
    say('「'+title+'」已收起，仍在运行','接回',()=>visit(key));
  }
  function detach(p,options={}){
    if(panes.get(p.key)!==p)return;
    if(desk.shared(p)&&!options.keepSplit){
      desk.remove(p,false);focusKey=desk.current()?.key||'';arrange();return;
    }
    // A failed attach can leave the PTY live before its output handler exists.
    const park=!!p.receive||(p.kind==='pty'&&p.card.fresh&&!p.ended&&live.includes(p.key));
    p.clean?.();
    if(p.el.contains(app))shell.insertBefore(app,board);
    p.el.remove();panes.delete(p.key);
    if(focusKey===p.key)focusKey='';
    desk.remove(p,park,options);
    if(options.batch)return;
    arrange();syncOutputs(0);renderConversationNav();
  }
  async function collapse(p){
    if(!p){hide();return}
    if(p.kind==='dialog'){
      if(p.room&&MioTalk.promote(p.card.dialog?.id||p.key)){
        p.clean=null;detach(p,{keepSplit:true});hide();p.room.focus();
      }
    }else if(p.kind==='chat'){
      focusKey=p.key;
      await mountEditor(p);
      if(panes.get(focusKey)!==p||desk.view.totalPanels!==1||!p.el.contains(app))return;
      const log=$('#session-log'),offset=log.scrollTop;
      releaseEditor();detach(p,{keepSplit:true});hide();
      $('#input-text').focus({preventScroll:true});
      requestAnimationFrame(()=>{log.scrollTop=offset});
    }
  }
  function pane(c,kind,restore,placement){
    if(panel.open&&!restore)panel.close();
    const el=node('section','mw-pane'),actions=node('div','mw-controls');
    const used=new Set([...panes.values()].map(p=>p.number));
    for(const item of desk.parked.values())if(item.key!==c.key)used.add(item.number);
    let number=restore?.number||desk.parked.get(c.key)?.number||1;
    while(used.has(number))number++;
    const p={el,actions,key:c.key,kind,card:c,number,info:'',unread:false,
      returnKey:placement?.attached?c.origin:undefined};
    el.onpointerdown=event=>{if(!event.target.closest('button'))focusPane(p)};
    el.onfocusin=event=>{if(!event.target.closest('button'))focusPane(p)};
    // Record the clicked pane before the timeline opens its graph. Focus
    // alone does not mount the shared editor or invoke the button again.
    el.addEventListener('click',event=>{
      if(event.target.closest('[data-show-call]'))focusPane(p);
    },true);
    panes.set(c.key,p);
    if(!restore)focusKey=c.key;
    desk.add(p,restore,placement);arrange();
    return p;
  }
  function nativeCodex(c){
    return c.host==='mac'&&c.group?.sessions.find(s=>['vscode','rollout','cli'].includes(s.source)&&/^[a-f0-9-]{36}$/i.test(s.sessionId));
  }
  function continueCodex(c,native){
    const resume=button('继续原会话','square-terminal',()=>{
      const current=window.MioTalk?.writer(native.sessionId);
      return current?MioTalk.open(current.id):launchCli('codex',c,native.sessionId);
    });
    resume.title='在 Codex 原生终端恢复，特定来源的旧会话沿用原登录';
    return resume;
  }
  async function showCard(c,restore,placement) {
    if(c.type==='task')return detail(c);
    if(panel.open)panel.close();
    const peer=liveCounterpart(c);
    if(peer&&!c.dialog&&!c.session)return reconnect(peer.id);
    const existing=panes.get(c.key);
    if(existing)return focusPane(existing,true);
    if(c.dialog){
      const p=pane(c,'dialog',restore,placement);
      p.el.classList.add('mw-dialog-pane');
      p.room=MioTalk.mount(c.dialog.id||c.key,p,c.carry);
      p.clean=()=>p.room.dispose();
      syncOutputs(0);
      if(!restore)await focusPane(p,true);
      return;
    }
    if(c.session){
      const p=pane(c,'chat',restore,placement);
      p.preview=node('div','mw-watch mw-transcript');
      p.reader=MioStream.preview(p.preview,visibleReply,()=>syncOutputs(0));
      p.clean=p.reader.close;
      p.resume=button('在这里继续对话','',()=>focusPane(p,true));
      p.resume.classList.add('mw-chat-resume');
      p.el.append(p.preview,p.resume);
      previewChat(p,c);
      connectionLabel(p,c.busy?'运行中':'');

      if(!restore)await focusPane(p,true);
      return;
    }
    if(c.active||c.record?.canResume)return terminal(c,'',restore,placement);
    const p=pane(c,'watch',restore,placement),screen=node('div','mw-watch');
    connectionLabel(p,'跟随原会话');
    p.actions.append(button('新建终端','square-terminal',()=>launchCli(c.type,c)));
    p.el.append(screen);
    p.el.append(node('div','mw-hint',c.record?.resumeReason||'原窗口只读'));
    let previous='';
    async function follow(){
      const data=await recent(c),stamp=JSON.stringify(data);
      if(previous===stamp)return;
      const end=!previous||screen.scrollHeight-screen.scrollTop<screen.clientHeight+42;
      previous=stamp;screen.replaceChildren();
      for(const row of data){
        screen.append(node('strong','',row.role==='user'?'我':teams[c.type]),prose(row.text,c));
      }
      if(end)screen.scrollTop=screen.scrollHeight;
    }
    const watch=setInterval(()=>{if(!document.hidden&&!board.hidden&&desk.active()&&!p.el.hidden)run(follow)},10000);
    p.clean=()=>clearInterval(watch);
    await follow();
  }
  const windowOptions=MioWindowOptions({api,node,button,menu,avatar,profiles,teams,openPanel,panel,
    location:launchLocation,features:()=>capabilities,run,defaultSource:()=>sourceId,
    routes:()=>new Map([['','Mio · 账号池自动选择'],...gatewayRoutes('mac'),['@cli','本机默认登录']]),
    routeFor:key=>routeFor(key,'mac'),
    launch:(type,choice,place)=>startTerminal({...place,provider:type},choice)});
  async function manageLogins(item){
    await sync();
    return windowOptions.open(item.provider,MioLaunch.terminalChoice(item),{host:item.host,cwd:item.cwd});
  }
  const launchPending=new Set();
  function launchLocation(source){
    const focus=panes.get(focusKey)?.card||cards.get(focusKey);
    const id=source?.host||execution;
    const cwd=source?.cwd||(project?project.slice(project.indexOf('|')+1):focus?.host===id?focus.cwd:'');
    return {host:id==='mac-legacy'?'mac':id,cwd:cwd||''};
  }
  function cliLabel(key){
    if(profiles.id(key))return profiles.label(key)||'检查个人登录';
    if(!key)return 'Mio 自动';
    if(key==='@cli')return '本机默认登录';
    const source=sources.find(s=>s.id===key||s.apiRef===key);
    return source?'Mio · '+source.name:'来源已移除，请重选';
  }
  async function launchCli(type,source,thread='',branch=false,explicit='',choice) {
    if(launchPending.has(type))return;
    const existing=thread&&terminals.find(t=>t.id.startsWith(type+':'+source.host+':')&&(branch?t.branchOf===thread:t.thread===thread));
    if(existing&&panes.get(existing.id)?.receive){
      if(panel.open)panel.close();
      const p=panes.get(existing.id);
      showTerminal(p);await focusPane(p,true);
      return existing.id;
    }
    const {host,cwd}=launchLocation(source);
    launchPending.add(type);
    try {
      await terminalAssets();
      const {id,label}=await createCli(type,host,cwd,thread,branch,explicit,choice);
      const c={key:id,type,host,active:true,fresh:true,title:teams[type]+(branch?' 分支 · ':' · ')+labelHost(host)+(label?' · '+label:''),route:label,cwd,meta:{}};
      await showCard(c);
      await sync();
      return id;
    }finally{launchPending.delete(type)}
  }
  async function createCli(type,host,cwd,thread,branch=false,explicit='',choice){
    const overrides=choice||(!explicit&&!thread&&host==='mac'&&capabilities.cliOptions&&!remote?windowOptions.defaults(type,cwd):{});
    const route=overrides.route??(type==='codex'?explicit||(!thread&&profiles.selected({host,cwd}))||sourceId:'');
    const profileId=profiles.id(route)||undefined;
    const useNative=type==='codex'&&(route==='@cli'||!!profileId)&&!thread;
    if(useNative&&!capabilities.nativeLaunch)throw Error('当前服务尚未载入原生启动。请先在启动设置选择 Mio 来源。');
    const sourceKey=route==='@cli'||profileId?'':routeFor(route,host);
    const {id,native}=await api('launch',{provider:type,cwd,host,source:sourceKey,native:useNative,profileId,configId:overrides.configId,thread,branch,cols:100,rows:28});
    if(explicit)chooseSource(explicit,{host,cwd});
    return {id,label:type==='codex'?cliLabel(profileId?route:native?'@cli':sourceKey):''};
  }
  async function startTerminal(item,choice){
    const wasOpen=desk.active();
    try{await inWindows(()=>launchCli(item.provider,{host:item.host,cwd:item.cwd},'',false,'',choice))}
    catch(error){if(!wasOpen&&!panes.size)hide();throw error}
  }
  let output,subscribed,subscribeTimer;
  function syncOutputs(delay=30){
    clearTimeout(subscribeTimer);
    subscribeTimer=setTimeout(updateOutputs,delay);
  }
  async function updateOutputs(){
    const active=new Map([...panes].filter(([,p])=>p.receive));
    const watch=window.MioTalk?.watch();
    if(!active.size&&board.hidden&&!window.MioTalk){
      output?.close();output=subscribed=null;
      return;
    }
    if(!output){
      const stream=output=new EventSource('/api/mio-board/outputs');
      stream.addEventListener('ready',e=>{
        if(stream!==output)return;
        subscribed={stream:e.data,panes:new Map()};
        root.classList.remove('mio-reconnecting');
        syncOutputs(0);
      });
      stream.onmessage=e=>{
        if(stream!==output)return;
        const chunk=JSON.parse(e.data);
        if(chunk.files)return window.MioFiles?.changed(chunk.files);
        if(chunk.codex){
          for(const reader of subscribed?.codex?.get(chunk.codex)||[]){
            if(reader.key===chunk.codex)reader.receive(chunk.eventName,chunk.payload);
          }
          return;
        }
        if(chunk.round||chunk.person||chunk.dialog||chunk.contacts){
          window.MioTalk?.receive(chunk);
          if(chunk.round&&!board.hidden)roundDesk.receive(chunk.round);
          return;
        }
        const p=subscribed?.panes.get(chunk.id);
        if(p&&p===panes.get(chunk.id))p.receive?.(chunk);
      };
      stream.onerror=()=>{
        if(stream!==output)return;
        subscribed=null;
        root.classList.add('mio-reconnecting');desk.updateAttention();
        for(const p of panes.values())if(p.receive)connectionLabel(p,'重连中');
        if(stream.readyState===EventSource.CLOSED){output=null;syncOutputs(1500)}
      };
      return;
    }
    // Serialize deltas. Reopening the same ID in a new pane needs one fresh replay.
    const link=subscribed;
    if(!link||link.pending)return;
    const add=[],remove=[];
    for(const [id,p] of active)if(link.panes.get(id)!==p)add.push(id);
    for(const [id,p] of link.panes)if(active.get(id)!==p)remove.push(id);
    // One subscription per session, including a side-by-side terminal and
    // conversation. Each newly visible reader needs its own initial snapshot.
    const codex=new Map(),added=[];
    for(const {reader} of panes.values())if(reader?.key){
      const id=reader.key;
      if(!codex.has(id))codex.set(id,new Set());
      codex.get(id).add(reader);
      if(!link.codex?.get(id)?.has(reader))added.push([id,reader]);
    }
    const changed=codex.size!==(link.codex?.size||0)||[...codex.keys()].some(id=>!link.codex?.has(id));
    link.codex=codex;
    const hydrate=()=>{for(const [id,reader] of added)if(reader.key===id)reader.hydrate()};
    if(!add.length&&!remove.length&&!changed&&link.watch===watch)return hydrate();
    link.panes=active;link.pending=true;
    try{
      await api('outputs',{stream:link.stream,add,remove,codex:changed?[...codex.keys()]:undefined,
        watch:watch?.length?watch.split('\n'):watch===undefined?undefined:[]});
      const first=link.watch===undefined;
      link.watch=watch;
      if(subscribed===link){hydrate();window.MioTalk?.synced(first,watch)}
      link.pending=false;
      if(subscribed===link)syncOutputs(0);
    }catch{
      if(subscribed!==link)return;
      output.close();output=subscribed=null;
      root.classList.add('mio-reconnecting');
      for(const p of panes.values())if(p.receive)connectionLabel(p,'重连中');
      syncOutputs(1500);
    }
  }
  function connectionLabel(p,value){
    const label=value==='已连接'?'':value;
    if(p.info===label)return;
    p.info=label;desk.refresh();
  }
  function reconnect(key,restore){
    const c=cards.get(key);
    const [type,host]=key.split(':');
    if(window.MioTalk?.isChat(key)){
      const x=MioTalk.person(key);
      const card=cards.get(key)||[...cards.values()].find(c=>c.session?.sessionId===x.sessionId);
      return card?showCard(card,restore):MioTalk.open(key);
    }
    const owner=window.MioTalk?.person(key);
    return terminal({key,type,host,title:teams[type]+' CLI',meta:{},cwd:owner?.cwd||terminals.find(t=>t.id===key)?.cwd,...c,origin:owner?.origin||c?.origin,fresh:true},'',restore);
  }
  // Dockview keeps stacked tabs mounted. Their boxes can finish resizing
  // while hidden, so selecting a tab need not fire another ResizeObserver.
  desk.view.onDidActivePanelChange(({panel})=>panes.get(panel?.id)?.fitTerminal?.());
  async function terminal(c,text='',restore,placement) {
    await terminalAssets();
    if(panes.has(c.key)){if(panel.open)panel.close();return focusPane(panes.get(c.key),true)}
    const p=pane(c,'pty',restore,placement),box=node('div','mb-pty');
    p.el.append(box);p.terminalBox=box;
    const term=new Terminal({fontSize:14,fontFamily:'Menlo, Consolas, monospace',cursorBlink:true,cursorInactiveStyle:'none',
      theme:terminalTheme(),allowTransparency:true,minimumContrastRatio:4.5,
      linkHandler:{allowNonHttpProtocols:true,activate(event,uri,range){
        if(event.button!==0||term.hasSelection())return;
        if(/^https?:\/\//i.test(uri))return window.open(uri,'_blank','noopener,noreferrer');
        const {start,end}=range;
        const label=term.buffer.active.getLine(start.y-1)?.translateToString(true,start.x-1,end.x);
        if(!MioPreview.openPath(fileSession(c),uri,label))say('这个链接暂不支持预览');
      }}});
    term.registerLinkProvider({provideLinks(y,done){done(fileLinks(term,c,y))}});
    p.term=term;
    const fit=new FitAddon.FitAddon();
    const mount=terminalMount(box);
    let attached=false,restoring=0,fitFrame,scrollFrame;
    function keepReading(line){
      // xterm 6 updates its scrollbar on the frame after a resize. Its
      // relative scrollToLine otherwise starts at the old pixel offset.
      cancelAnimationFrame(scrollFrame);
      scrollFrame=requestAnimationFrame(()=>{
        const b=term.buffer.active;
        if(restoring||line>=b.baseY)return;
        term.scrollLines(-b.length);
        term.scrollToLine(line);
      });
    }
    const fitVisible=()=>{
      if(restoring||board.hidden||dock.classList.contains('mw-resizing')||
        !desk.view.getPanel(p.key)?.api.isVisible||!mount.clientWidth||!mount.clientHeight)return;
      const size=fit.proposeDimensions();
      // A collapsed panel has no usable grid. Preserve the last PTY
      // geometry until it fits TerminalSessionService's bounds again.
      if(!size||size.cols<20||size.rows<5)return;
      const cols=Math.min(500,size.cols),rows=Math.min(300,size.rows);
      if(cols===term.cols&&rows===term.rows)return;
      const b=term.buffer.active;
      if(b.viewportY===b.baseY)return term.resize(cols,rows);
      // The beginning of a wrapped line survives reflow. A marker on its
      // continuation may be disposed when the panel grows wider.
      let start=b.viewportY;
      while(start&&b.getLine(start).isWrapped)start--;
      const mark=term.registerMarker(start-b.baseY-b.cursorY);
      const offset=Math.floor((b.viewportY-start)*term.cols/cols);
      term.resize(cols,rows);
      if(mark.line>=0)keepReading(mark.line+offset);
      mark.dispose();
    };
    term.loadAddon(fit);term.open(mount);skipEmptySelectionPaint(term);fitVisible();
    // A CLI may enable mouse reporting on the normal screen. xterm then
    // sends wheel input to the PTY and jumps to the prompt. Keep history
    // navigation local; full-screen applications retain their own wheel.
    let wheelLines=0;
    const screen=term.element.querySelector('.xterm-screen');
    mount.addEventListener('wheel',e=>{
      const b=term.buffer.active;
      if(!e.deltaY||e.metaKey||e.ctrlKey||b.type!=='normal'||!b.baseY||
        term.modes.mouseTrackingMode==='none')return;
      e.preventDefault();e.stopPropagation();
      wheelLines+=e.deltaY*(e.deltaMode===1?1:e.deltaMode===2?term.rows:term.rows/screen.clientHeight);
      const lines=Math.trunc(wheelLines);
      if(lines)term.scrollLines(lines);
      wheelLines-=lines;
    },{capture:true,passive:false});
    connectionLabel(p,'连接中');
    const id=c.key;
    p.launch=terminals.find(t=>t.id===id);
    const dimensions=()=>({cols:term.cols,rows:term.rows,id});
    p.clean=()=>term.dispose();
    try{if(!placement?.attached)await api('start',{...dimensions(),attachOnly:c.fresh})}
    catch(e){detach(p);throw e}
    if(!box.isConnected)return;
    const stop=button('结束终端…','circle-stop',async()=>{
      if(confirm('结束此终端会中断正在执行的任务。确认结束？'))await api('stop',{id});
    });
    p.actions.append(stop);
    // Dockview corrects header height on the next frame. Fit after that
    // pass to avoid issuing two conflicting PTY resizes for the same tab.
    p.fitTerminal=()=>{
      cancelAnimationFrame(fitFrame);
      fitFrame=requestAnimationFrame(()=>{fitFrame=requestAnimationFrame(fitVisible)});
    };
    const resize=new ResizeObserver(p.fitTerminal);
    // Preserve every byte and keep control events live for hidden tabs.
    // A visible split is interactive even when another pane has focus.
    let idle,buffer='',flushTimer;
    function flushOutput(){
      clearTimeout(flushTimer);flushTimer=null;
      if(buffer)term.write(buffer);
      buffer='';
    }
    p.flushOutput=flushOutput;
    function writeOutput(data){
      buffer+=data;
      if(buffer.length>=65536||(p.painting!==false&&!p.reading))flushOutput();
      else flushTimer??=setTimeout(flushOutput,200);
    }
    function unsubscribe(){
      clearTimeout(flushTimer);buffer='';p.flushOutput=null;
      p.receive=null;clearTimeout(idle);resize.disconnect();window.removeEventListener('resize',p.fitTerminal);
      cancelAnimationFrame(fitFrame);cancelAnimationFrame(scrollFrame);p.fitTerminal=null;syncOutputs();
    }
    p.clean=()=>{unsubscribe();p.nativeView?.close();term.dispose()};
    resize.observe(mount);window.addEventListener('resize',p.fitTerminal);
    // Rapid resizing must not let a slower request overwrite the final size.
    let resizing=false,nextSize;
    async function notifySize(){
      nextSize=dimensions();
      if(resizing)return;
      resizing=true;
      try{
        while(nextSize&&attached&&p.receive&&panes.get(id)===p){
          const size=nextSize;
          nextSize=null;
          await api('resize',size);
        }
      }finally{resizing=false}
    }
    term.onResize(()=>{if(attached&&!restoring)run(notifySize)});
    // Keep a single write in flight. Keystrokes arriving during that
    // round trip share the next request without delaying the first key.
    let writing=false,inputs=[];
    term.onData(async input=>{
      inputs.push(input);
      if(writing)return;
      writing=true;
      try{
        while(inputs.length){
          const data=inputs.join('');
          inputs=[];
          await api('type',{id,input:data});
        }
      }catch(e){inputs=[];say(e.message)}
      finally{writing=false}
    });
    p.receive=chunk=>{
      if(chunk.reset||chunk.closed||chunk.disconnected)flushOutput();
      if(chunk.closed||chunk.locked||chunk.disconnected){
        if(p.reading)showTerminal(p);
      }else p.nativeView?.output(chunk);
      if('herdr' in chunk){
        if(p.launch){
          if(chunk.herdr?.state==='done'&&p.launch.herdr?.state==='working')desk.activity(p);
          p.launch.herdr=chunk.herdr;
        }
        desk.refresh();
      }
      if(chunk.disconnected){
        attached=false;nextSize=null;
        if(p.launch){p.launch.disconnected=true;p.launch.herdr=null}
        clearTimeout(idle);idle=null;
        const held=terminals.find(t=>t.id===id)?.independent;
        connectionLabel(p,held?(p.card.busy?'断线前正在处理':'正在重连'):'连接中断');
        if(!p.reconnect){
          p.reconnect=button('重新连接','rotate-ccw',()=>api('start',{id,attachOnly:true}));
          p.actions.prepend(p.reconnect);
        }
        return;
      }
      if(chunk.reset) {
        if(p.launch)p.launch.disconnected=false;
        p.reconnect?.remove();p.reconnect=null;
        clearTimeout(idle);idle=null;
        attached=true;restoring++;
        // Resize in the write queue, after any old output. An in-band RIS
        // resets xterm before the snapshot and before the following deltas.
        let reading;
        term.write('',()=>{
          const b=term.buffer.active;
          if(b.viewportY<b.baseY)reading=b.viewportY;
          term.resize(chunk.cols,chunk.rows);
        });
        term.write('\x1bc'+chunk.data,()=>{
          if(--restoring||!attached||!p.receive)return;
          fitVisible();
          if(reading!=null)keepReading(reading);
          if(!idle&&!p.queue)connectionLabel(p,'已连接');
        });
        if(text){say('请在终端粘贴草稿，确认后发送');text=''}
      }else if(chunk.data){
        if(!p.launch?.herdr)desk.activity(p);
        if(!p.queue&&!p.launch?.herdr){
          if(!idle)connectionLabel(p,'有输出');
          clearTimeout(idle);
          idle=setTimeout(()=>{idle=null;connectionLabel(p,'已连接')},2200);
        }
      }
      if(!chunk.reset&&chunk.data)writeOutput(chunk.data);
      if(chunk.locked===false&&p.queue){
        if(p.queue.value){
          p.savedDraft=p.queue.value;
          const restore=button('取回草稿','message-square',()=>{
            term.paste(p.savedDraft);term.focus();p.savedDraft='';restore.remove();
          });
          p.actions.append(restore);
        }
        p.queue.parentElement.remove();p.queue=null;
        connectionLabel(p,'已连接');arrange();
      }
      if(chunk.locked&&!p.queue){
        const form=node('form','mw-queue');
        const input=p.queue=node('input');
        input.placeholder='桌面端占用中，消息发到原窗口';
        input.maxLength=8000;
        const send=button('发到原会话','arrow-up',async()=>{
          if(!input.value.trim()||send.disabled)return;
          send.disabled=true;input.readOnly=true;
          try{
            await api('queue',{id,input:input.value});
            input.value='';say('已排队，回复请看桌面原对话');
          }finally{send.disabled=false;input.readOnly=false}
        });
        form.onsubmit=e=>{e.preventDefault();send.click()};
        const retry=button('重试','history',async()=>{
          await api('retry-lock',{id});term.focus();
        });
        retry.title='在其他应用关闭此对话后，使用 Codex 原生 R 键重试';
        const fork=button('新建分支','share-2',async()=>{
          const parent=terminals.find(t=>t.id===id)?.thread;
          if(!parent)return say('请先刷新原会话。');
          if(!confirm('用 Codex 原生分支接续？会继承这里的历史。原对话保持不变，之后的消息单独保存。'))return;
          fork.disabled=true;
          try{await launchCli('codex',c,parent,true)}finally{fork.disabled=false}
        });
        fork.title='保留原会话，在独立的 Codex 分支中继续';
        form.append(input,send,retry,fork);p.el.append(form);desk.updateAttention();
      }
      if(p.queue&&p.info!=='原窗口占用'){clearTimeout(idle);idle=null;connectionLabel(p,'原窗口占用')}

      if(chunk.closed){
        unsubscribe();stop.remove();p.queue?.parentElement?.remove();p.queue=null;
        term.options.disableStdin=true;term.options.cursorBlink=false;term.blur();
        p.ended=true;p.el.classList.add('mw-ended');
        connectionLabel(p,'已结束');
        const note=node('div','mw-last-frame');
        note.append(DualIcon('circle-stop',15),node('span','','终端已结束。上方是最后画面。'));
        const saved=p.launch;
        const original=(saved?.fresh===false||c.record)?c.key.split(':')[2]:saved?.thread;
        const bound=chunk.canReopen&&capabilities.cliOptions&&!remote;
        const resumable=original&&!saved?.profileId&&!saved?.configId&&(c.type!=='codex'||c.host==='mac');
        if(c.origin||p.returnKey){
          note.append(button('回到对话','message-square',()=>returnToConversation(p)));
        }else if(bound||resumable){
          const resume=button('继续原会话','history',async()=>{
            resume.disabled=true;
            try{
              if(!bound&&c.type==='codex'){
                const key=await launchCli('codex',c,original,false,'',{route:saved.native?'@cli':saved.apiRef||saved.source||''});
                if(panes.get(key)?.receive)detach(p);
              }else{
                const key=bound?(await api('reopen',dimensions())).id:c.type+':'+c.host+':'+original;
                if(!bound)await api('start',{...dimensions(),id:key});
                const restore={number:p.number,alias:p.alias,locked:p.locked};
                detach(p);
                await terminal({...c,key,fresh:true},'',restore);
                const next=panes.get(key);
                if(next)await focusPane(next,true);
              }
            }finally{resume.disabled=false}
          });
          note.append(resume);
        }
        p.el.append(note);
        desk.save();arrange();sync(true);
      }
    };
    syncOutputs();arrange();desk.refresh();
    if(!restore&&focusKey===p.key)focusPane(p,true);
    if(!restore)sync();
  }
  function prose(text,c){
    const body=node('div','markdown-body');
    if(c){
      renderMarkdown(body,text,fileSession(c));
      body.addEventListener('click',event=>{
        if(panel.open&&event.target.closest('[data-mio-path]'))panel.close();
      });
      return body;
    }
    // Some CLIs place CJK prose immediately after a bold sentence.
    const markdown=text.replace(/^(\*\*[^*\n]+[。！？]\*\*)(?=\p{Script=Han})/u,'$1 ');
    RemoteCodexMarkdownRenderer.render(body,markdown);
    for(const img of body.querySelectorAll('img'))img.replaceWith(img.alt||'图片');
    for(const link of body.querySelectorAll('a'))if(!/^https?:/i.test(link.getAttribute('href')||''))link.replaceWith(link.textContent);
    return body;
  }
  function selectedText(p){
    if(p.term&&!p.reading)return p.term.getSelection();
    const sel=window.getSelection();
    return sel?.anchorNode&&p.el.contains(sel.anchorNode)?sel.toString():'';
  }
  async function excerpt(c){
    const p=panes.get(c.key);
    const selected=p&&selectedText(p);
    if(selected)return selected.slice(0,4000);
    if(c.fresh)return '';
    const messages=await recent(c);
    const last=messages.findLast(m=>m.role!=='user'&&m.text);
    return String(last?.text||c.meta.notes||'').slice(0,4000);
  }
  function paneOption(p,note,action){
    const c=p.card;
    const name='窗口 '+p.number+' · '+(p.alias||short(c.title,60));
    const option=button(name,'',action);
    const label=node('span','');
    label.append(node('strong','',name),node('small','',[labelHost(c.host),projectName(c.cwd),note].join(' · ')));
    option.replaceChildren(avatar(c.type,c.key),label,DualIcon('check'));
    option.setAttribute('aria-pressed','false');
    return option;
  }
  function shareSelection(source){
    const text=selectedText(source).slice(0,4000);
    if(text&&[...panes.values()].some(p=>p!==source&&canReceive(p)))return ()=>bridge(source,text);
  }
  function bridge(source,text){
    const c=cards.get(source.key)||source.card;
    const options=[...panes.values()].filter(p=>p!==source&&canReceive(p));
    if(!options.length)return say('请先打开另一个可输入的窗口。');
    const {content,footer}=openPanel('传递草稿',c.type);
    const input=node('textarea','mb-field mb-draft');
    input.value=text;
    const list=node('div','mb-results mb-pick mw-options');
    let dest;
    const submit=button('粘贴草稿','arrow-right',async()=>{
      if(!dest?.el.isConnected||!canReceive(dest))return say('目标窗口已关闭，请重新选择。');
      const field=dest.queue||(dest.reading?dest.nativeView.input:dest.room?.input);
      const value=dest.term&&!dest.reading?input.value.replace(/[\x00-\x1f\x7f-\x9f]+/g,' ').trim():input.value.trim();
      if(!value)return input.focus();
      if(field){
        if(field.readOnly)return say('正在发送，请稍后传递。');
        const added=(field.value?(dest.queue?' ':'\n\n'):'')+value;
        if(field.maxLength>=0&&field.value.length+added.length>field.maxLength)return say('草稿过长，请缩短选区。');
        field.setRangeText(added,field.value.length,field.value.length,'end');
        field.dispatchEvent(new Event('input',{bubbles:true}));
      }else if(dest.term)dest.term.paste(value);
      else putDraft(dest.card,value);
      panel.close();await focusPane(dest,true);
    });
    submit.disabled=true;
    submit.classList.add('mb-primary');
    for(const p of options){
      const option=paneOption(p,p.term?'终端':'图形对话',()=>{
        dest=p;
        submit.disabled=false;
        for(const b of list.children)b.setAttribute('aria-pressed',String(b===option));
      });
      list.append(option);
    }
    content.append(node('p','mb-copy','从窗口 '+source.number+' 传递到哪个窗口？'),list,input,
      node('p','mb-copy','请确认目标窗口正在等待输入。只粘贴草稿，不自动发送。'));
    footer.append(button('取消','x',()=>panel.close()),node('span','mb-fill'),submit);
  }
  async function pair(a,b){
    if(!b)return;
    if(!a.meta.links?.includes(b.key)&&!a.fresh&&!b.fresh)await update('link',{id:a.key,to:b.key});
    await showCard(a);await showCard(b);
  }
  function chooseInputs(){
    if(!panes.size)return taskPanel();
    const selected=new Map(),inputs=new Set(),options=[];
    const {content,footer}=openPanel('选择参考内容');
    const list=node('div','mb-results mb-pick mw-options');
    content.append(node('p','mb-copy','可选最多两个窗口，使用选区或最近回复。也可以不选，直接写任务。'),list);
    const next=button('下一步','arrow-right',()=>taskPanel([...inputs],selected));
    next.classList.add('mb-primary');
    function refresh(){
      for(const [option,c] of options){
        option.disabled=!inputs.has(c)&&(inputs.size===2||c.fresh&&!selected.get(c.key));
        option.setAttribute('aria-pressed',String(inputs.has(c)));
      }
    }
    for(const p of panes.values()){
      const c=cards.get(p.key)||p.card;
      const value=selectedText(p).slice(0,4000);
      selected.set(c.key,value);
      if(value&&inputs.size<2)inputs.add(c);
      const option=paneOption(p,value?'选中文字':c.fresh?'请先选中终端文字':'最近回复',()=>{
        if(inputs.has(c))inputs.delete(c);else inputs.add(c);
        refresh();
      });
      options.push([option,c]);list.append(option);
    }
    refresh();
    footer.append(button('取消','x',()=>panel.close()),node('span','mb-fill'),next);
  }
  function taskPanel(inputs=[],snapshot){
    const selected=inputs.map(c=>snapshot?snapshot.get(c.key):panes.has(c.key)?selectedText(panes.get(c.key)).slice(0,4000):null);
    const {content,footer}=openPanel('后台文字任务');
    panel.classList.add('mb-settings');
    panel.querySelector('.mb-panel-head .mb-avatar').replaceWith(DualIcon('file-text',17));
    const ask=node('textarea','mb-field');
    ask.placeholder='要怎么处理这些文字？';ask.ariaLabel='任务要求';ask.maxLength=3000;
    const material=node('textarea','mb-field mb-draft');
    material.maxLength=12000;material.ariaLabel='参考文字';
    const fold=node('details','mw-source');
    fold.append(node('summary','',inputs.length?'查看参考文字':'添加参考文字'),material);
    function picker(label,placeholder){
      const row=node('label','mf-field'),select=node('select','mb-field');
      select.ariaLabel=label;
      select.add(new Option(placeholder,''));
      for(const [type,name] of Object.entries(teams))if(type!=='task')select.add(new Option(name,type));
      row.append(node('span','mb-copy',label),select,DualIcon('chevron-down',15));
      content.append(row);
      return select;
    }
    const first=picker('处理','选择助手'),second=picker('复核','无需复核');
    const note=node('p','mb-copy');
    content.append(ask,fold,note);
    let loading=!!inputs.length,sending=false,incomplete=false;
    const submit=button('开始处理','arrow-up',async()=>{
      sending=true;refresh();
      try{
        const response=await api('job',{op:'start',first:first.value,second:second.value,brief:ask.value.trim(),
          material:material.value,refs:inputs.map(c=>c.key)});
        panel.close();
        await refreshJobs();
        if(response.reused)say('相同任务已存在，已复用。');
        await jobPanel(response.id);
      }finally{sending=false;refresh()}
    });
    function refresh(){
      if(first.value===second.value)second.value='';
      for(const o of second.options)o.disabled=!!o.value&&o.value===first.value;
      first.disabled=sending;second.disabled=sending||!first.value;
      ask.readOnly=sending;material.readOnly=sending||loading;
      const missing=incomplete||inputs.length&&!material.value.trim();
      submit.disabled=loading||sending||!first.value||!ask.value.trim()||!!missing;
      note.textContent=loading?'读取最近回复…':missing?'有窗口缺少回复，请在参考文字里补充内容。':
        '后台调用 '+(second.value?2:1)+' 次，只发送这里的文字，不占用已打开的终端。';
    }
    first.onchange=second.onchange=ask.oninput=refresh;
    material.oninput=()=>{incomplete=false;refresh()};
    submit.classList.add('mb-primary');
    footer.append(button('取消','x',()=>panel.close()),node('span','mb-fill'),submit);
    refresh();first.focus();
    if(!inputs.length)return;
    return Promise.all(inputs.map((c,i)=>selected[i]||excerpt(c))).then(values=>{
      if(!ask.isConnected)return;
      material.value=values.map((s,i)=>s?teams[inputs[i].type]+' · '+inputs[i].title+'\n'+s:'').filter(Boolean).join('\n\n');
      incomplete=values.some(s=>!s);
      if(incomplete)fold.open=true;
    }).finally(()=>{loading=false;refresh()});
  }
  async function refreshJobs(){
    const value=await api('board?rev='+store.rev);
    jobs=value.jobs;paintJobs();draw(true);
  }
  async function jobPanel(id){
    const j=await api('job?'+new URLSearchParams({id}));
    const {content,footer}=openPanel(phases[j.phase],j.second||j.first);
    openedJob=id;jobVersion=j.updated;
    content.append(node('h2','',j.brief));
    if(j.error)content.append(node('p','mb-reason',j.error));
    const results=j.exchange?[[j.first,j.draft,'提问'],[j.second,j.answer,'答复与回执']]:
      j.second?[[j.second,j.answer,'复核稿'],[j.first,j.draft,'初稿']]:[[j.first,j.answer,'答复']];
    for(const [type,value,label] of results){
      if(!value)continue;
      content.append(node('strong','',teams[type]+' · '+label),prose(value));
    }
    if(inFlight(j))content.prepend(node('p','mb-copy',teams[j.phase==='writing'?j.first:j.second]+' 正在处理，收起后仍会继续。'));
    function op(name,label,icon){
      return button(label,icon,async()=>{
        await api('job',{id,op:name});panel.close();await refreshJobs();if(name!=='remove')await jobPanel(id);
      });
    }
    if(inFlight(j))footer.append(op('cancel','停止','x'));
    else {
      footer.append(op('remove','移除结果','trash-2'));
      if(!j.exchange&&!j.answer)footer.append(op('retry',j.draft?'只重试复核':'重试','history'));
      const value=j.answer||j.draft;
      if(value){
        footer.append(button('复制','copy',async()=>{await copyTextToClipboard(value);say('已复制')}));
        const original=j.refs.map(key=>cards.get(key)).find(c=>c?.session);
        if(!j.exchange&&original)footer.append(button('带回 Codex 草稿','arrow-right',async()=>{
          await showCard(original);putDraft(original,value);
        }));
      }
    }
  }
  function paintJobs(){
    feed.replaceChildren();
    if(openedJob&&panel.open&&jobs.some(j=>j.id===openedJob&&j.updated!==jobVersion)){
      const id=openedJob;openedJob='';run(()=>jobPanel(id));
    }
    for(const job of jobs.filter(inFlight)){
      const b=button(job.brief,'',()=>jobPanel(job.id));
      b.classList.add('mw-job');
      b.replaceChildren(avatar(job.first),...(job.second?[DualIcon('arrow-right'),avatar(job.second)]:[]),
        node('strong','',job.brief),node('span','',job.error||job.preview||''),node('b','',phases[job.phase]));
      feed.append(b);
    }
  }

  // Loading a slow workstation's session list must not hold up the live
  // terminal list, and an idle grid of terminals needs no history scans.
  const last=new Map(),loading=new Set();
  function loadHistory(force=false){
    const ids=new Set(['mac',...state.hosts.filter(h=>h.hostId!=='mac-legacy'&&h.online).map(h=>h.hostId)]);
    for(const id of ids){
      if(loading.has(id)||(!force&&Date.now()-(last.get(id)||0)<60000))continue;
      loading.add(id);
      run(async()=>{
        try {
          const items=await api('inventory?'+new URLSearchParams({host:id,refresh:force?'1':'0'}));
          other.set(id,items);faults.delete(id);
        }catch(e){faults.set(id,labelHost(id)+' · '+e.message)}
        finally{last.set(id,Date.now());loading.delete(id)}
        notice.textContent=[...faults.values()].join('　');
        quick.refresh();
        draw(!!panes.size);
      });
    }
  }
  let restoreWindows=true,boardLoaded=false,profilesPending=true,showProfiles=!remote&&location.hash==='#profiles';
  function sync(force=false) {
    if(board.hidden)return;
    return syncing||=refreshBoard(force);
  }
  // Board, project contacts and the host session list arrive independently.
  // Resolving an incomplete roster would save an empty layout over the real one.
  async function restorePanels() {
    if(!restoreWindows||!boardLoaded||desk.inWall()||!desk.active())return;
    const ready=window.MioTalk ? MioTalk.rosterReady() : document.readyState!=='loading'&&live.length;
    if(!ready)return;
    merge();
    restoreWindows=false;
    await desk.restore(live,item=>run(async()=>{
      let card=cards.get(item.key);
      // Native Claude and AGY history arrives separately from the live
      // roster. Restore these as conversation views, never as PTY launches.
      if(item.kind==='dialog'&&!card?.dialog){
        const history=await window.MioTalk?.historyEntry(item.key);
        if(history)card=entryCard(history);
      }
      if(item.offline&&!card?.dialog&&!card?.session){
        const [type,keyHost]=item.key.split(':');
        const host=card?.host||keyHost;
        if(getHost(host)?.online!==false)return;
        const p=pane({key:item.key,type,host,title:labelHost(host)+' 未连接',meta:{}},'offline',item);
        const retry=button('重试','rotate-ccw',async()=>{
          await sync(true);
          const card=cards.get(item.key);
          if(!card||!getHost(host)?.online)return say(labelHost(host)+' 尚未连接');
          const layout=desk.view.toJSON();
          detach(p,{keepSplit:true});
          await showCard(card);
          if(desk.view.getPanel(item.key))desk.view.fromJSON(layout,{reuseExistingPanels:true});
        });
        p.el.append(node('p','mw-offline',labelHost(host)+' 未连接'),retry);return;
      }
      return item.kind!=='pty'&&card&&(card.dialog||card.session)?showCard(card,item):reconnect(item.key,item);
    }),terminals);
  }
  async function refreshBoard(force) {
    try {
      const tasks=await api('board?rev='+store.rev);
      if(tasks.rev>store.rev)store=tasks;
      const changed=live.length!==tasks.live.length||live.some((v,i)=>v!==tasks.live[i]||
        terminals[i]?.thread!==tasks.terminals[i].thread||terminals[i]?.historyThread!==tasks.terminals[i].historyThread);
      const newJobs=jobs.length!==tasks.jobs.length||jobs.some((j,i)=>j.id!==tasks.jobs[i].id||j.updated!==tasks.jobs[i].updated);
      capabilities=tasks.capabilities||{};
      if(capabilities.codexProfiles&&!remote&&profilesPending){
        profilesPending=false;
        if(!showProfiles)await profiles.load(true);
      }
      live=tasks.live;sources=tasks.sources;terminals=tasks.terminals;jobs=tasks.jobs;
      countTerminals();bringBack.hidden=!terminals.length;
      // Keep only the terminal identity and source after the relay removes it.
      for(const t of terminals){
        const pane=panes.get(t.id);
        if(!pane?.receive)continue;
        pane.launch=t;
        const view=pane.nativeView;
        if(view&&(view.started!==t.started||view.thread!==(t.historyThread||t.thread))){
          showTerminal(pane);
          view.close();pane.reader=pane.nativeView=null;
        }else if(pane.reading)view.reader.renew();
      }
      if(changed)desk.refresh();
      if(newJobs)paintJobs();
      const note=[...faults.values()].join('　');
      if(notice.textContent!==note)notice.textContent=note;
      native=new Map(tasks.native.map(row=>[row.id,row]));
      roundDesk.sync(tasks.rounds);
      draw(force||changed);
      if(force||changed)quick.refresh();
      boardLoaded=true;
      if(restoreWindows)await restorePanels();
      desk.reconcile(live,terminals);
      if(showProfiles){showProfiles=false;run(profiles.manage)}
      if(force||(!desk.active()&&modeKey!=='flow'&&modeKey!=='plan')||panel.open&&refreshPicker||!last.size)loadHistory(force);
    }catch(e){say(e.message)}finally{syncing=false}
  }
  function hide() {
    if(board.hidden||inside)return;
    leaveWall({hiding:true});
    flow.hide();clearToast();
    releaseEditor();
    desk.restoreBackground();focusKey=desk.current()?.key||'';
    board.hidden=true;desk.suspend();syncOutputs();
    window.MioTalk?.didExit();
    root.classList.remove('mb-open','mio-split');window.MioMembers?.follow();
    renderConversationNav();
    // An explicit selection invokes showSession in this same turn.
    // Only the Back action needs to open the deferred chat itself.
    if(!state.shownSessionKey)queueMicrotask(()=>{
      const session=getSelectedSession();
      if(board.hidden&&session&&!state.shownSessionKey&&!window.MioTalk?.selected())showSession(session).catch(reportError);
    });
    if(mainWindow)localStorage.setItem(savedView,'chat');
    if(onBoard())window.history.replaceState(null,'',location.pathname+location.search);
    MioNavigation.changed();
    clearInterval(timer);
    if(panel.open)panel.close();
    quick.close();
    window.dispatchEvent(new Event('resize'));
  }
  const onBoard=()=>showProfiles||['#board','#windows','#terminals'].includes(location.hash);
  function route() {
    if(board.hidden)return null;
    return desk.inWall()?'terminals':desk.active()?'windows/'+focusKey:flow.callRoute()||modeKey;
  }
  let callPane,callRequest=0;
  async function showCall(id,no){
    if(!id||!Number.isSafeInteger(no)||no<1)return false;
    const ticket=++callRequest;
    const source=()=>route()||window.MioTalk?.currentId();
    const origin=source();
    let data;
    try{data=await api('rounds',{op:'detail',id})}
    catch(error){if(error.status===404)return false;throw error}
    if(ticket!==callRequest||origin!==source()||data.id!==id||!flow.selectCall(data,no))return false;
    callPane=!board.hidden&&desk.active()?focusKey:null;
    window.MioChanges?.close();
    return restoreRoute('flow');
  }
  // Revisit mounted panes only. A closed pane never becomes a launch request.
  async function restoreRoute(key) {
    if(key==='terminals'){await showTerminals();return true}
    if(desk.inWall()&&key!=='windows/')leaveWall();
    if(key.startsWith('call/')){
      const [,id,no]=key.split('/');
      return showCall(id,Number(no));
    }
    const windowView=key.startsWith('windows/');
    const paneKey=windowView&&key.slice(8), p=panes.get(paneKey);
    if(paneKey&&!p){
      const cli=terminalFor(paneKey);
      return cli?returnToConversation(cli):false;
    }
    const opening=board.hidden;
    if(opening){
      if(windowView){
        window.MioTalk?.beforeSplit();
        if(!window.MioTalk?.ordinary()&&getSelectedSession())editorPosition={key:getSessionKey(getSelectedSession()),offset:$('#session-log').scrollTop};
      }
      if(root.classList.contains('mp-open'))$('.mp-head > button')?.click();
      board.hidden=false;root.classList.toggle('mb-open',!windowView);root.classList.toggle('mio-split',windowView);
      timer=setInterval(()=>{if(!document.hidden)sync()},4500);
      if(!windowView&&matchMedia('(max-width:980px)').matches){
        state.navigatorCollapsed=true;
        renderNavigatorLayout();
      }
      syncOutputs(0);
    }
    if(!windowView){if(desk.active())desk.leave();root.classList.add('mb-open');root.classList.remove('mio-split');switchMode(key)}
    else if(p)await focusPane(p,true);
    else await desk.enter();
    if(opening){
      // Entering a split or the terminal wall records its own final route.
      if(!windowView){
        if(mainWindow)localStorage.setItem(savedView,'board');
        window.history.replaceState(null,'',location.pathname+location.search+'#board');
      }
      await sync();
    }
    MioNavigation.changed();
    return true;
  }
  function show() {
    if(location.hash==='#terminals')return showTerminals();
    if(!board.hidden)return desk.active()?restoreRoute(modeKey):undefined;
    return restoreRoute(location.hash==='#windows'?'windows/':modeKey);
  }
  window.addEventListener('hashchange',event=>{
    if(!remote&&location.hash==='#profiles'){
      if(!board.hidden){
        // The login sheet is a one-shot action over the current view.
        window.history.replaceState(null,'',event.oldURL);
        return run(profiles.manage);
      }
      showProfiles=true;
    }
    if(!onBoard())return hide();
    if(board.hidden||location.hash==='#terminals')return show();
    if(desk.inWall())leaveWall();
    if(location.hash==='#windows')run(()=>desk.enter());else desk.leave();
  });
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)sync()});
  $('#toggle-new-session-button').addEventListener('click',hide,true);

  $('#dual-search-toggle').addEventListener('click',e=>{
    if(board.hidden)return;
    e.stopImmediatePropagation();
    openSearch();
  },true);
  if(remote) {
    root.classList.add('mb-remote');
    document.addEventListener('click',e=>{
      if(e.target.closest('a[href^="http://127.0.0.1:19420/"]')){e.preventDefault();e.stopImmediatePropagation();show()}
    },true);
  }
  if(onBoard())show();
  panel.addEventListener('click',e=>{if(e.target===panel && e.clientX<panel.getBoundingClientRect().left)panel.close()});
  let frame;
  function changed() {
    if(board.hidden||frame||document.hidden)return;
    if(desk.active()&&!(panel.open&&refreshPicker)&&![...panes.values()].some(p=>p.kind==='chat'))return;
    frame=requestAnimationFrame(()=>{frame=0;draw()});
  }
  function identityChanged(key){
    for(const icon of document.querySelectorAll('.mb-avatar[data-person]')){
      if(icon.dataset.person===key)icon.replaceWith(avatar(key.split(':')[0],key));
    }
    const p=panes.get(key);
    if(p)desk.name(p);
    if(!board.hidden)flow.changed();
  }
  async function visit(key){
    if(!board.hidden&&panes.has(key))return focusPane(panes.get(key),true);
    await restoreRoute('windows/');
    if(panes.has(key))return focusPane(panes.get(key),true);
    return reconnect(key);
  }
  function entryCard(entry){
    merge();
    const known=window.MioTalk?.entry(entry.id);
    const x=entry.kind?entry:known;
    if(x?.kind==='chat'||x?.kind==='history'&&x.provider!=='codex')return {...cards.get(x.id),key:x.id,type:x.provider,host:x.host,cwd:x.cwd,title:x.alias||x.title,dialog:x,meta:{}};
    if(x?.kind==='terminal')return {...cards.get(x.id),key:x.id,type:x.provider,host:x.host,cwd:x.cwd,title:x.alias||x.title||teams[x.provider],origin:x.origin||cards.get(x.id)?.origin,active:true,fresh:true,meta:{}};
    const session=entry.session||state.sessions.find(s=>s.hostId===(entry.host||known?.host)&&s.sessionId===(entry.sessionId||known?.sessionId));
    if(session){
      const card=[...cards.values()].find(c=>c.session&&getSessionKey(c.session)===getSessionKey(session));
      if(card)return card;
      return {key:'codex:'+session.hostId+':'+getSessionConversationKey(session),type:'codex',host:session.hostId,
        cwd:session.cwd,title:session.title||'Codex',session,meta:{}};
    }
    return cards.get(entry.id)||panes.get(entry.id)?.card||cards.get(entry.key);
  }
  function currentEntry(){
    const x=window.MioTalk?.ordinary?.();
    if(x)return x.kind==='draft'?null:x;
    const session=getSelectedSession();
    return session&&{id:'codex:'+session.hostId+':'+getSessionConversationKey(session),session,host:session.hostId,sessionId:session.sessionId};
  }
  function beside(entry,target,position='right'){
    return openInSplit(entry,{add:true,target,position});
  }
  let enteringSplit;
  async function openInSplit(entry,options){
    // The first open can restore a saved layout and select a session.
    // Subsequent opens must use the panes and focus left by that operation.
    if(enteringSplit)await enteringSplit;
    if(desk.active())return mountInSplit(entry,options);
    enteringSplit=mountInSplit(entry,options);
    try{return await enteringSplit}finally{enteringSplit=null}
  }
  async function mountInSplit(entry,{add=false,target,position='right',carry,moveExisting=false,replace=false,attached=false}={}){
    const c=entryCard(entry);
    if(!c)return false;
    const wasActive=desk.active();
    const base=!wasActive&&add&&currentEntry();
    if(!wasActive)await restoreRoute('windows/');
    if(restoreWindows&&!desk.inWall())await sync();
    if(!desk.active())return false;
    if(base){
      const prior=entryCard(base);
      if(prior&&prior.key!==c.key){
        target=prior.key;
        if(!panes.has(target)){
          const place=desk.view.getPanel(c.key)?{key:c.key,position:'left'}:undefined;
          await showCard(prior,undefined,place);
        }
      }
    }
    const focused=panes.get(target||focusKey)||desk.current();
    const anchor=desk.view.getPanel(focused?.key);
    if(target&&!desk.view.getPanel(target)&&target!==c.key)return false;
    if(add&&desk.view.hasMaximizedGroup())desk.view.exitMaximizedGroup();
    if(add&&anchor&&anchor.id!==c.key&&!anchor.api.isVisible)await focusPane(focused,true);
    const next=panes.get(c.key);
    const replacing=focused&&focused!==next&&(replace||wasActive&&!add&&!next&&!focused.locked);
    const place={key:focused?.key,position:replacing?'center':position,attached};
    if(replacing&&anchor)place.index=anchor.group.panels.indexOf(anchor);
    if(next){
      const panel=desk.view.getPanel(c.key);
      if(!panel&&(desk.inWall()||desk.backgroundHas(next.key)))desk.mount(next,undefined,place);
      else if(anchor&&panel){
        const same=panel.group===anchor.group;
        // A centre drop moves one tab, never the other tabs in its group.
        // An explicit edge drop can split the active tab out of its own group.
        const move=place.position==='center'?replace||add&&!same:moveExisting||add&&same;
        if(move)desk.move(c.key,anchor.id,place.position,place.index);
      }
      await focusPane(next,true);
    }else{
      if(carry)c.carry=carry;
      await showCard(c,undefined,place);
    }
    if(replacing&&panes.get(focused.key)===focused){
      if(replace&&panes.get(c.key))panes.get(c.key).locked=focused.locked;
      detach(focused,{keepSplit:true});
    }
    saveSplit();return true;
  }
  function saveSplit(){desk.save();renderConversationNav()}
  async function routeDialog(entry,options={}){
    const key=entryCard(entry)?.key||entry.id;
    if(!options.add&&desk.backgroundHas(key))hide();
    if(desk.inWall()&&!options.add){
      if(entry.kind==='terminal'&&desk.view.getPanel(key)){await focusPane(panes.get(key),true);return true}
      const returned=wallReturn;
      if(returned)leaveWall();else hide();
      if(!returned&&!options.add&&!desk.hasSaved(key))return false;
    }
    if(!options.add&&!options.replace&&!desk.inWall()){
      const cli=terminalFor(key);
      if(cli&&!desk.view.getPanel(key))return returnToConversation(cli);
    }
    if(!options.add&&!desk.active()&&!desk.hasSaved(key))return false;
    return openInSplit(entry,options);
  }
  async function routeCodex(session,options={}){
    if(options.intoPane)return false;
    return routeDialog({id:'codex:'+session.hostId+':'+getSessionConversationKey(session),host:session.hostId,sessionId:session.sessionId,session},options);
  }
  async function openTogether(entries){
    if(!entries.length)return;
    if(entries.length===1){await openInSplit(entries[0],{add:true});return}
    for(const entry of entries)await openInSplit(entry,{add:true});
  }
  function panelState(entry){
    const key=typeof entry==='string'?entry:entry?.dialog?entry.person?.id:entry?.preferredSession?'codex:'+entry.hostId+':'+entry.conversationKey:entry?.id;
    if(!desk.active()||!key)return null;
    // A chat handed to its native terminal keeps the same sidebar row.
    const native=(entry?.dialog&&entry.person?.native)||terminalFor(key)?.key;
    const panel=(native&&focusKey===native&&desk.view.getPanel(native))||desk.view.getPanel(key)
      ||(native&&desk.view.getPanel(native));
    return panel?{key:panel.id,focused:panel.id===focusKey,visible:panel.api.isVisible}:null;
  }
  const splitMime='application/x-mio-conversation',dropPreview=node('div','mio-drop-preview');
  dropPreview.hidden=true;document.body.append(dropPreview);
  let draggedEntry;
  function dragHit(x,y){
    let rect,key;
    if(desk.active()){
      const group=desk.view.groups.find(g=>{
        const r=g.element.getBoundingClientRect();
        return x>=r.left&&x<=r.right&&y>=r.top&&y<=r.bottom;
      });
      if(group){rect=group.element.getBoundingClientRect();key=group.activePanel?.id}
    }else{
      const panel=window.MioTalk?.ordinary()?$('.shell>.mi-room'):app;
      rect=panel?.getBoundingClientRect();
    }
    if(!rect||x<rect.left||x>rect.right||y<rect.top||y>rect.bottom)return;
    const px=(x-rect.left)/Math.max(1,rect.width),py=(y-rect.top)/Math.max(1,rect.height);
    const edges=[['left',px],['right',1-px],['top',py],['bottom',1-py]].sort((a,b)=>a[1]-b[1]);
    const position=edges[0][1]<.26?edges[0][0]:'center';
    return {key,position,rect};
  }
  function previewHit(hit){
    dropPreview.hidden=!hit;
    if(!hit)return;
    const {rect,position}=hit;
    const horizontal=position==='left'||position==='right',vertical=position==='top'||position==='bottom';
    const width=rect.width*(horizontal?0.5:1),height=rect.height*(vertical?0.5:1);
    Object.assign(dropPreview.style,{left:rect.left+(position==='right'?width:0)+4+'px',
      top:rect.top+(position==='bottom'?height:0)+4+'px',width:Math.max(0,width-8)+'px',height:Math.max(0,height-8)+'px'});
  }
  function finishDrag(hit,entry){
    previewHit(null);draggedEntry=null;
    if(hit&&entry)run(()=>openInSplit(entry,{add:true,target:hit.key,position:hit.position,moveExisting:true}));
  }
  function bindDrag(el,entry){
    if(!el)return;
    const data={id:entry.id,host:entry.host,sessionId:entry.sessionId};
    // WKWebView's HTML5 drag events are unreliable for external sources.
    // Internal title/tab movement remains entirely Dockview's pointer DnD.
    if(macApp){
      el.onpointerdown=e=>{
        if(e.button!==0||e.target.closest('button,input,textarea,a'))return;
        const start={x:e.clientX,y:e.clientY,id:e.pointerId};let moved=false;
        const move=event=>{
          if(event.pointerId!==start.id)return;
          if(!moved&&Math.hypot(event.clientX-start.x,event.clientY-start.y)<8)return;
          if(!moved)root.classList.add('mio-dragging');
          moved=true;draggedEntry=data;event.preventDefault();previewHit(dragHit(event.clientX,event.clientY));
        };
        const end=event=>{
          if(event.pointerId!==start.id)return;
          window.removeEventListener('pointermove',move,true);window.removeEventListener('pointerup',end,true);window.removeEventListener('pointercancel',end,true);
          if(moved){
            event.preventDefault();
            root.classList.remove('mio-dragging');
            // A click follows only when the pointer comes up over the row it
            // left. Don't let the guard outlive this gesture and eat the next.
            const guard=click=>{click.preventDefault();click.stopImmediatePropagation()};
            el.addEventListener('click',guard,true);
            setTimeout(()=>el.removeEventListener('click',guard,true));
            finishDrag(event.type==='pointercancel'?null:dragHit(event.clientX,event.clientY),data);
          }
        };
        window.addEventListener('pointermove',move,{capture:true,passive:false});window.addEventListener('pointerup',end,true);window.addEventListener('pointercancel',end,true);
      };
    }else{
      el.draggable=true;
      el.ondragstart=e=>{draggedEntry=data;e.dataTransfer.setData(splitMime,JSON.stringify(data));e.dataTransfer.effectAllowed='copy'};
      el.ondragend=()=>finishDrag();
    }
  }
  document.addEventListener('dragover',e=>{
    if(desk.active()||!e.dataTransfer?.types.includes(splitMime))return;
    const hit=dragHit(e.clientX,e.clientY);previewHit(hit);
    if(hit){e.preventDefault();e.dataTransfer.dropEffect='copy'}
  },true);
  document.addEventListener('drop',e=>{
    if(desk.active()||!e.dataTransfer?.types.includes(splitMime))return;
    const hit=dragHit(e.clientX,e.clientY);
    if(hit){e.preventDefault();e.stopImmediatePropagation();finishDrag(hit,draggedEntry)}
  },true);
  function showTerminal(p){
    if(!p.reading)return;
    p.reading=false;p.nativeView.show(false);p.terminalBox.hidden=false;p.flushOutput?.();
    desk.refresh();
    if(focusKey===p.key&&!p.ended)p.term.focus();
  }
  function readTerminal(p){
    if(!p.nativeView){
      const {host,type}=p.card,{thread,cwd,historyThread}=p.launch;
      const session=type==='codex'&&!historyThread&&state.sessions.find(s=>s.hostId===host&&s.cwd===cwd&&
        (s.nativeThreadId||s.sessionId)===thread&&!s.subagent);
      if(type==='codex'&&!historyThread&&!session)return say('原对话还没有同步，请稍后重试');
      p.nativeView=MioTerminalView({pane:p,session,node,api,visibleReply,label:teams[type],changed:()=>syncOutputs(0)});
      p.reader=p.nativeView.reader;
    }
    p.terminalBox.hidden=true;p.reading=true;p.nativeView.show(true);desk.refresh();
  }
  const switchingTerminals=new Set();
  function terminalFor(key){
    for(const p of panes.values())if(p.returnKey===key&&desk.view.getPanel(p.key))return p;
  }
  async function switchToTerminal(x,key,resolve){
    if(switchingTerminals.has(key))return;
    const source=panes.get(key),ordinary=board.hidden;
    switchingTerminals.add(key);
    try{
      if(!desk.active())await restoreRoute('windows/');
      const before=focusKey;
      await terminalAssets();
      const {id,origin}=await resolve();
      // Verify the existing process before changing any panel. An attach
      // failure leaves the original conversation and its siblings intact.
      if(!panes.has(id))await api('start',{id,attachOnly:true});
      if(!desk.active()||source&&panes.get(key)!==source||before!==focusKey&&focusKey!==key)return;
      if(desk.view.getPanel(id)){
        const p=panes.get(id);
        if(!desk.inWall())p.returnKey=origin;
        showTerminal(p);await focusPane(p,true);return;
      }
      if(!desk.inWall()&&!desk.view.getPanel(key)&&desk.view.totalPanels){
        releaseEditor();desk.restoreBackground();
        if(!desk.view.getPanel(key))desk.isolate();
        focusKey=desk.current()?.key||'';
      }
      const prior=desk.view.getPanel(key);
      const entry={id,origin,kind:'terminal',provider:x.provider,host:x.host,cwd:x.cwd,title:x.alias||x.title};
      const options=prior?{target:key,replace:true}:{add:true,position:'center'};
      if(!await openInSplit(entry,{...options,attached:true}))return;
      const p=panes.get(id);
      p.card.topic=entry.title;
      desk.name(p);showTerminal(p);
    }catch(error){
      if(ordinary)hide();
      throw error;
    }finally{switchingTerminals.delete(key)}
  }
  async function returnToConversation(p){
    const key=p.returnKey||p.card.origin;
    const entry=window.MioTalk?.entry(key)||{id:key};
    const card=entryCard(entry);
    if(!card?.session&&!card?.dialog){say('原对话暂时无法打开');return false}
    if(desk.inWall())leaveWall();
    if(desk.view.getPanel(card.key)){
      await focusPane(panes.get(card.key),true);return true;
    }
    if(!desk.view.getPanel(p.key)){
      hide();
      if(card.session)await selectSession(card.session,{trusted:true});
      else await MioTalk.open(card.key);
      return true;
    }
    if(!await openInSplit(entry,{target:p.key,replace:true}))return false;
    if(!desk.inWall()&&desk.view.totalPanels===1)await collapse(panes.get(card.key));
    return true;
  }
  function terminalAction(x){
    if(!x||x.host!=='mac'||x.kind==='draft'||x.kind==='terminal')return;
    if(x.provider==='codex'){
      const session=x.session||state.sessions.find(s=>s.hostId===x.host&&s.sessionId===x.sessionId);
      if(!session)return;
      const key='codex:'+session.hostId+':'+getSessionConversationKey(session);
      const thread=session.nativeThreadId||session.sessionId;
      const existing=()=>terminals.find(t=>t.id.startsWith('codex:'+x.host+':')&&!t.profileId&&!t.branchOf&&t.thread===thread);
      const variants=x.group?.sessions||[session];
      const native=nativeCodex({host:x.host,group:{sessions:variants.filter(s=>s.sessionId===thread)}});
      const current=existing();
      if(!current&&(!native||window.MioTalk?.writer(thread)))return;
      return {disabled:!current&&!!MioStream.running(session),run:()=>switchToTerminal(x,key,async()=>{
        const cli=current||existing()||await createCli('codex',x.host,x.cwd,native.sessionId);
        return {id:cli.id,origin:key};
      })};
    }
    if(!x.native&&(!x.thread||x.kind==='history'&&!x.canResume))return;
    return {disabled:!x.native&&(!!x.returning||['thinking','working','approval'].includes(x.state)),
      run:()=>switchToTerminal(x,x.id,()=>MioTalk.terminalTarget(x))};
  }
  function displaySwitch(p){
    if(p.kind==='pty'){
      if(!desk.inWall()&&!remote&&p.returnKey&&!p.ended)
        return {label:'对话',icon:'message-square',run:()=>returnToConversation(p)};
      if(!p.receive||p.queue||!(p.launch?.historyThread||p.launch?.thread)||p.launch.disconnected||remote||!capabilities.codexProfiles)return;
      if(p.reading)return {label:'终端',icon:'square-terminal',run:()=>showTerminal(p)};
      return {label:'对话',icon:'message-square',run:()=>readTerminal(p)};
    }
    const x=p.kind==='dialog'?MioTalk.entry(p.card.dialog.id)||p.card.dialog:
      p.kind==='chat'?{...p.card,provider:'codex'}:null;
    const action=terminalAction(x);
    if(action)return {label:'终端',icon:'square-terminal',...action};
  }
  function updateDialog(x){
    const p=panes.get(x.id);
    if(!p||p.kind!=='dialog')return;
    if(x.archived||x.removed)return detach(p);
    p.card.title=x.alias||x.title;
    desk.name(p);
    connectionLabel(p,x.pending?'等你':x.state==='working'||x.state==='thinking'?'处理中':'');
    desk.updateAttention();
  }
  return {hide,show,route,terminalAction,showCall,newConversation,countTerminals,restoreRoute,restorePanels,changed,submitted,api,syncOutputs,visit,split:openTogether,routeDialog,routeCodex,openInSplit,beside,panelState,focused:()=>desk.active()?focusKey:'',focusedCard:()=>{const p=desk.active()&&panes.get(focusKey);return p?{...p.card,kind:p.kind}:null},startTerminal,manageLogins,terminalDefaults:(type,cwd)=>windowOptions.defaults(type,cwd),bindDrag,updateDialog,identityChanged,
    independent:(key,host,thread)=>terminals.some(t=>t.independent&&(t.id===key||
      thread&&t.id.split(':')[1]===host&&t.thread===thread&&!t.branchOf)),
    assign:roundDesk.primary,brief:roundDesk.chat.brief,issue:roundDesk.issue,outcome:roundDesk.outcome,prose};
})();
