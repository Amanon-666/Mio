// Workspace coordinator for sessions, docked panes and the terminal overview.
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
  const header = node('header','mb-head');
  const scopeTitle=node('span','mb-scope');
  const execPicker=node('div','mw-route');
  const split = button('导航','panel-left',()=>desk.toggleNav(),true);
  function backToChat(){
    if(flow?.callRoute()){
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
  const routePicker=node('div','mw-route');
  let native=new Map(),capabilities={};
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
  menuBody.append(refresh);
  menuBody.onclick=e=>{if(e.target.closest('button'))more.open=false};
  more.append(menuTitle,menuBody);
  more.onkeydown=e=>{if(e.key==='Escape'){more.open=false;menuTitle.focus()}};
  const notice = node('div','mb-notice');
  const toast = node('div','mb-toast');
  toast.role='status';
  const panel = node('dialog','mb-dialog');
  panel.dataset.i18nSkip='';
  panel.ariaLabel='任务详情';
  document.body.append(panel,toast);
  let modeKey='flow';
  let project='',syncing=false,live=[],timer=0;
  const other=new Map(), faults=new Map();
  let cards=new Map();
  const byFlow=button('调用图','workflow',()=>switchMode('flow'));
  const manualPlan=button('手动编排','network',()=>switchMode('plan'));
  mode.append(byFlow);
  menuBody.prepend(manualPlan);
  const sideButton=MioSide.trigger(button('工作区侧栏','panel-right',null,true));
  header.append(split,mode,scopeTitle,node('span','mb-fill'),openSession,startup,more,create,sideButton);
  rail.append(back);
  layout.append(notice);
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
  function clearToast(target=toast){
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
  // A Codex group is keyed by conversation, while a managed member is
  // keyed by session. Its native window can also borrow that same identity.
  function member(key){
    if(!key||!window.MioTalk)return;
    const pane=panes.get(key),c=cards.get(key)||pane?.card;
    const person=MioTalk.identity(c?.dialog?.id||key,c?.group);
    const origin=pane?.returnKey||c?.origin;
    if(!origin||person?.alias)return person;
    return MioTalk.identity(origin,cards.get(origin)?.group)||person;
  }
  function avatar(type,key,item=member(key)) {
    if(window.MioPeople&&teams[type]&&type!=='task'){
      const icon=item?MioTalk.face(item,24):MioPeople.portrait({provider:type,id:key},24);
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
  function merge() {
    const out=new Map(),threads=new Map();
    function add(item) {
      const active=liveIds.has(item.key);
      out.set(item.key,{...item,active,project:projectName(item.cwd),location:item.host+'|'+item.cwd});
    }
    const liveIds=new Set(live),origins=new Map();
    for (const row of getAllConversationGroups()) {
      const group=window.MioTalk?.conversationGroup(row)||row;
      const s=group.preferredSession;
      if(!s || s.subagent===true || s.parentThreadId)continue;
      const runtime=getRuntimeForSession(s)||s.runtime||{};
      const wait=!!getRequestsForSession(s).length||['waiting-approval','waiting-user-input'].includes(runtime.phase);
      const obs=group.hostId==='mac'&&group.sessions.map(v=>native.get(v.nativeThreadId||v.sessionId)).find(Boolean);
      const busy=!!(obs||(s.live&&(runtimeIsActive(runtime)||getExternalTerminalActivityForSession(s,runtime).active)));
      const raw=short(group.title);
      const name=raw && raw!==s.sessionId && raw!==group.conversationKey ? raw : short(group.latestUserMessage,55);
      for(const row of group.sessions){
        const identity=group.hostId+'|'+(row.nativeThreadId||row.sessionId);
        origins.set(identity,'codex:'+group.hostId+':'+group.conversationKey);
        if(name&&name!=='新对话')threads.set(identity,name);
      }
      add({key:'codex:'+group.hostId+':'+group.conversationKey,host:group.hostId,type:'codex',
        title:name||'新对话',cwd:group.cwd||'',time:Date.parse(group.lastUpdatedAt)||0,
        session:s,group,busy,wait,children:obs?.children});
    }
    for(const [id,items] of other)for(const r of items) {
      if(id==='mac'&&window.MioTalk)continue;
      add({key:r.provider+':'+id+':'+r.id,host:id,type:r.provider,title:short(r.title)||r.source,
        cwd:r.cwd||'',time:Date.parse(r.updatedAt)||0,record:r,busy:r.provider==='agy'&&r.active,inUse:r.provider==='claude'&&r.active});
    }
    for(const x of window.MioTalk?.boardDialogs()||[]){
      if(liveIds.has(x.id))continue;
      add({key:x.id,host:x.host,type:x.provider,cwd:x.cwd,time:x.updated,title:x.alias||x.title,
        dialog:x,wait:!!x.pending,busy:['thinking','working','busy'].includes(x.state)});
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
      const original=type==='codex'&&!t.profileId&&t.thread&&!t.branchOf?origins.get(host+'|'+t.thread):undefined;
      const origin=window.MioTalk?.person(t.id)?.origin||original;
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
    if(desk.active())desk.leave();else draw(true);
    MioNavigation.changed();
  }
  function liveCounterpart(c){
    if(!c.session&&!c.record)return;
    const native=c.session?(c.group?.sessions||[c.session]).map(s=>s.nativeThreadId||s.sessionId):[c.record.id];
    return terminals.find(t=>!t.profileId&&t.id!==c.key&&t.thread&&t.id.startsWith(c.type+':'+c.host+':')&&native.includes(t.thread));
  }
  function localProfileProject(){
    if(execution==='mac')return;
    execution='mac';project='';
  }
  // Host names may be reused. Pin a local choice to the registration,
  // keeping short workstation IDs only on the remote command protocol.
  function routeFor(key,host){
    if(!key||key.startsWith('@'))return key;
    const entry=sources.find(s=>s.id===key||s.apiRef===key);
    if(!entry)return key; // The launch service will reject a removed source.
    return host==='mac'&&!remote&&entry.apiRef||entry.id;
  }
  const defaultLogin=MioLaunch.workspaceOnly?'工作台登录':'Mio · 账号池自动选择';
  function gatewayRoutes(host){
    if(MioLaunch.workspaceOnly)return [];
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
    const choices=new Map([['',defaultLogin],...gatewayRoutes(execution),
      ...(capabilities.nativeLaunch?[['@cli','运行设备的 Codex 配置']]:[]),...profiles.options()]);
    const dir=node('div','mw-route');
    function setting(row,label,items,value,change){
      row.replaceChildren(node('span','',label),menu(label,'',items,value,change));
    }
    setting(execPicker,'运行设备',devices,execution,v=>{
      execution=v;project='';draw(true);run(launchSettings);
    });
    setting(dir,'项目目录',projects,project,v=>{project=v;draw(true);run(launchSettings)});
    const selected=codexDefault();
    if(selected&&!choices.has(selected))choices.set(selected,cliLabel(selected));
    setting(routePicker,'Codex 登录与额度',choices,selected,v=>{
      if(v==='@profiles')return run(profiles.manage);
      chooseSource(v);run(launchSettings);
    });
    const note=MioLaunch.workspaceOnly&&!selected?'和工作台的 Codex 对话共用登录。在终端运行 mio login 即可登录。':profiles.id(selected)?'这个项目的新终端使用独立登录，额度不会进入网关。':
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
    if(board.hidden)return;
    const canvas=!desk.active();
    byFlow.ariaPressed=String(canvas&&modeKey==='flow');
    manualPlan.ariaPressed=String(canvas&&modeKey==='plan');
    board.classList.toggle('mf-open',canvas);
    compactLauncher();
    startupLabel();
    if(canvas){
      merge();
      canvasView().show(modeKey==='flow');
      return;
    }
    flow?.hide();
    if(panes.size&&!force&&![...panes.values()].some(p=>p.kind==='chat'))return;
    merge();
    scopeTitle.textContent=project?projectName(project):'';
    if(!panes.size)renderLive();
  }
  function openSearch(){
    more.open=false;
    if(!boardLoaded)ensureBoard();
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
      const provider=teams[c.type],name=pane?.alias||member(key)?.alias||saved?.alias||c.topic||(!c.fresh&&c.title)||c.project||provider;
      const place=pane?.number||saved?.number;
      const status=saved?'已收起':key===focusKey?'当前':'';
      rows.push({id:key,kind:'window',name,provider:c.type,
        detail:[place,provider,c.dialog?.profileName,c.project!==name?c.project:'',labelHost(c.host),status].filter(Boolean).join(' · '),
        keywords:[c.cwd,c.route,provider,place,c.type,c.dialog?.thread,c.session?.nativeThreadId],run:()=>placement?openInSplit({id:key},placement):inWindows(()=>pane?focusPane(pane,true):reconnect(key))});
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
    if(desk.inWall()&&desk.view.totalPanels>1)for(const b of layoutControls.querySelectorAll('[data-layout]')){
      act(b.ariaLabel,b.ariaLabel+'布局','columns-2',()=>b.click(),['视图','窗口','排布',b.title]);
    }
    if(window.MioFileActions?.available())act('files','资源池','file-text',()=>MioFiles.show(),['文件','工作文件','结果','关注','files']);
    act('flow','调用图','workflow',()=>restoreRoute('flow'),['调用','分工']);
    act('plan','手动编排','network',()=>restoreRoute('plan'),['连线','流程']);
    if(!remote&&capabilities.archive)act('records','旧版工作记录','history',records,['看板','任务','备注','归档']);
    act('refresh','刷新会话','history',()=>sync(true),['同步']);
    for(const c of [...cards.values()].filter(c=>!known.has(c.key)&&!liveCounterpart(c)).sort((a,b)=>b.time-a.time)){
      rows.push({id:c.key,kind:'history',name:c.title,provider:c.type,
        detail:[teams[c.type],c.dialog?.profileName,c.project,labelHost(c.host),ago(c.time)].filter(Boolean).join(' · '),
        keywords:[c.cwd,teams[c.type],c.type,c.dialog?.thread,c.session?.nativeThreadId,c.session?.sessionId],run:()=>{
          if(c.dialog)return MioTalk.open(c.key,undefined,placement);
          if(placement)return openInSplit({id:c.key},placement);
          if(c.session&&(board.hidden||desk.inWall()))return selectSession(c.session,{trusted:true});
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
  // The former task board is read-only. Never auto-run or migrate old work.
  async function records(){
    const {jobs,cards:saved,routes}=await api('records');
    const {content}=openPanel('旧版工作记录');
    const name=id=>saved[id]?.title||cards.get(id)?.title||id;
    for(const j of jobs){
      const record=node('details','mb-record');
      record.append(node('summary','',j.brief));
      for(const text of [j.material,j.draft,j.answer,j.error])if(text)record.append(node('p','',text));
      content.append(record);
    }
    const stage={inbox:'收件箱',doing:'进行中',review:'待确认',done:'已完成'};
    for(const [id,c] of Object.entries(saved)){
      content.append(node('strong','',[name(id),stage[c.stage],c.pinned&&'已固定'].filter(Boolean).join(' · ')));
      if(c.notes)content.append(node('p','',c.notes));
    }
    for(const r of routes)content.append(node('p','mb-copy',name(r.id)+' → '+name(r.to)));
    if(!content.childElementCount)content.append(node('p','mb-copy','没有旧版工作记录'));
  }
  function openPanel(title,type='task') {
    clearToast();
    panel.ariaLabel=title;
    const top=node('div','mb-panel-head');
    const content=node('div','mb-detail');
    const footer=node('div','mb-actions');
    top.append(avatar(type),node('strong','',title),button('关闭','x',()=>panel.close(),true));
    panel.classList.remove('mb-wide','mb-settings');
    panel.replaceChildren(top,content,node('div','mb-feedback'),footer);
    if(!panel.open)panel.showModal();
    content.scrollTop=0;
    return {content,footer};
  }
  function visibleReply(r){
    return ['user','agent','assistant'].includes(r.speaker)&&r.text&&!isInternalTranscriptText(r.text);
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
  function lineStart(buffer,row){
    while(row>0&&buffer.getLine(row)?.isWrapped)row--;
    return row;
  }
  // Read only the logical line under the pointer. Buffer coordinates count
  // terminal cells, not UTF-16 offsets (wide characters, emoji, soft wraps).
  function fileLinks(term,c,y){
    const b=term.buffer.active,cols=term.cols;
    const first=lineStart(b,y-1);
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
        '.mw-inner{overflow:hidden;overscroll-behavior-y:contain}'+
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
    return assets ||= Promise.all(['xterm','addon-fit'].map(file=>MioVendor('/vendor/xterm/'+file+'.js','终端')))
      .catch(error=>{assets=null;throw error});
  }
  // Keep native PTYs on the relay. Panels here only subscribe and detach.
  const app=$('.shell>.main');
  const dock=node('div','mw-dock');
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
  const panes=new Map();
  // Only the graphical prompt has a local draft. Raw terminal input is
  // already owned by the running process and must never be replayed.
  const terminalDrafts=new Map();
  let execution='mac',sources=[],sourceId=localStorage.getItem('mio.cli.source')||'',terminals=[],inside=false,focusKey='',editorPosition;
  let collapsing;
  const desk=MioWindows({board,dock,panes,node,button,avatar,member,teams,short,labelHost,projectName,
    unread:p=>p.unread||window.MioTalk?.threads.settings({id:p.key}).unread||
      (p.kind==='chat'?hasUnreadMessagesForGroup((cards.get(p.key)||p.card).group):window.MioTalk?.person(p.card.dialog?.id||p.key)?.unread),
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
        return MioSide.open('members',anchor);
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
  const canvasView=()=>flow||=MioFlow({rail,back,newThread,layout,button,prose,node,avatar,teams,roundDesk,desk,run,say,openPanel,panel,
    openSearch,api,launchCli,reconnect,focusPane,labelHost,activeKey:()=>focusKey,
    terminals:()=>terminals,cards:()=>cards});
  const profiles=MioProfiles({api,node,button,openPanel,panel,say,enabled:()=>!remote&&capabilities.codexProfiles,
    choose:chooseSource,settings:launchSettings,location:launchLocation,launch:value=>{localProfileProject();return launchCli('codex',undefined,'',false,value)}});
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
      for(const id of away){
        if(!desk.inWall())return;
        await run(()=>panes.has(id)?focusPane(panes.get(id),true):reconnect(id));
      }
      const p=desk.current();
      if(!away.length&&p)await focusPane(p,true);
    }finally{terminalButton.disabled=false}
  }
  let wallReturn,wallChat,wallSource;
  async function showTerminals(){
    if(desk.inWall()||terminalButton.disabled)return;
    const previous=document.activeElement;
    terminalButton.disabled=true;
    try{
      await desk.prepare();
      wallReturn=route();wallSource=window.MioTalk?.fileView();
      wallChat=!wallReturn&&(window.MioTalk?.ordinary()||currentEntry());
      if(wallChat?.session)wallChat={...wallChat,position:editorReading()};
      // The terminal wall detaches the entire normal grid. Keep the shared
      // Codex editor (including its live status controls) in the document.
      releaseEditor();
      const remembered=desk.startWall();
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
      if(next)await focusPane(next,true,previous);
      else renderConversationNav();
      arrange();syncOutputs(0);
      if(MioSide.current()==='files')MioPreview.syncQuote();
      if(mainWindow)localStorage.setItem(savedView,'terminals');
      history.replaceState(null,'',location.pathname+location.search+'#terminals');
      MioNavigation.changed();
    }finally{terminalButton.disabled=false}
  }
  function leaveWall({hiding=false}={}){
    if(!desk.inWall())return;
    root.classList.remove('mio-terminal-wall');
    releaseEditor();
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
    // A Codex history row may have no managed MioTalk id. Restore the
    // original host/session, not the last editor borrowed by the wall.
    if(chat?.session){
      const key=getSessionKey(chat.session);
      if(getSessionKey(getSelectedSession())!==key){
        const session=state.sessions.find(s=>getSessionKey(s)===key);
        if(session)await selectSession(session,{trusted:true,intoPane:true});
      }
      if(getSessionKey(getSelectedSession())===key){
        restoreReading(chat.position);
        $('#input-text').focus({preventScroll:true});
      }
    }else if(chat&&MioTalk.currentId()!==chat.id)await MioTalk.open(chat.id);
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
    if(!board.hidden){
      root.classList.toggle('mb-open',!open);
      root.classList.toggle('mio-split',open);
      if(!desk.inWall()){
        if(mainWindow)localStorage.setItem(savedView,open?'windows':'board');
        window.history.replaceState(null,'',location.pathname+location.search+(open?'#windows':'#board'));
      }
    }
    MioNavigation.changed();MioSide.follow();
    board.classList.toggle('mw-empty-dock',!panes.size);
    roundDesk.updateAction();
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
  // The preview has different padding and no editor. Transfer the visible
  // message, not a percentage of two different scroll heights.
  function readingPosition(log,key){
    if(!log.clientHeight||isTranscriptPinnedToBottom(log))return {key,follow:true};
    // Hit-test one visible message, even after loading many earlier pages.
    // A covered split may still need to hand off its hidden preview.
    const box=log.getBoundingClientRect();
    const row=document.elementFromPoint(box.left+box.width/2,box.top+box.height*.35)?.closest('[data-viewport-key]');
    const anchor=log.contains(row)?{key:row.dataset.viewportKey,offset:row.getBoundingClientRect().top-box.top}:
      board.hidden?null:captureViewportAnchor(log);
    return {key,anchor,offset:log.scrollTop};
  }
  function editorReading(){
    const log=$('#session-log'),key=log.dataset.sessionKey;
    return editorPosition?.key===key?editorPosition:readingPosition(log,key);
  }
  function previewReading(p){
    const key=getSessionKey(p.card.session),position=p.reader.resumeAt;
    return position?.key===key?position:readingPosition(p.preview,key);
  }
  function restoreReading(position,afterLayout=true){
    const log=$('#session-log');
    if(!position||position.key!==log.dataset.sessionKey)return;
    // An arriving detail response must respect a pane already reading history.
    setTranscriptUserDetached(position.key,!position.follow);
    if(!position.follow)getTranscriptScrollMachine(log)?.detach();
    editorPosition=position;
    function apply(){
      if(editorPosition!==position)return;
      editorPosition=null;
      if(log.dataset.sessionKey!==position.key)return;
      if(position.follow)restoreTranscriptScrollTargetsToBottom();
      else if(!restoreViewportAnchor(log,position.anchor))log.scrollTop=position.offset;
    }
    if(afterLayout)requestAnimationFrame(apply);else apply();
  }
  // The ordinary page reuses one log. A split already owns a reading
  // position per pane. Only remember pages explicitly scrolled up.
  const pageReadings=new Map();
  function rememberPage(key){
    if(!board.hidden)return;
    pageReadings.delete(key);
    if(!isTranscriptUserDetached(key))return;
    const position=editorReading();
    if(position.follow)return;
    pageReadings.set(key,position);
    if(pageReadings.size>SESSION_CACHE_HISTORY_LIMIT)pageReadings.delete(pageReadings.keys().next().value);
  }
  function resumePage(key,session){
    const position=pageReadings.get(key);
    if(!position||!board.hidden)return false;
    pageReadings.delete(key);
    if(hasUnreadMessagesForSession(session))return false;
    restoreReading(position,false);
    return true;
  }
  function releaseEditor(position){
    if(app.parentElement===shell)return;
    const owner=[...panes.values()].find(p=>p.el.contains(app));
    if(position===undefined)position=editorReading();
    editorPosition=null;
    shell.insertBefore(app,board);
    if(owner){
      owner.reader.resumeAt=position?.key===getSessionKey(owner.card.session)&&!position.follow?position:null;
      owner.preview.hidden=false;owner.resume.hidden=false;
      previewChat(owner,cards.get(owner.key)||owner.card);
    }
  }
  async function mountEditor(p){
    if(inside)await inside;
    if(p.el.contains(app)||!desk.active()||panes.get(focusKey)!==p)return;
    const session=p.card.session,key=getSessionKey(session);
    const previous=app.parentElement===shell?null:editorReading();
    const position=editorPosition?.key===key?editorPosition:previewReading(p);
    if(getSessionKey(getSelectedSession())!==key||state.shownSessionKey!==key){
      inside=selectSession(session,{trusted:!!position.follow,intoPane:true});
      try{await inside}finally{inside=null}
    }
    if(getSessionKey(getSelectedSession())!==key)return;
    releaseEditor(previous);
    if(!desk.active()||panes.get(focusKey)!==p)return;
    p.reader.update(null);
    p.preview.hidden=true;p.resume.hidden=true;p.el.append(app);
    restoreReading(position);
    window.dispatchEvent(new Event('resize'));
  }
  async function focusPane(p,activate=false,previous=document.activeElement){
    if(panes.get(p.key)!==p)return;
    if(!desk.inWall()&&desk.backgroundHas(p.key)&&!desk.view.getPanel(p.key)){
      releaseEditor();desk.restoreBackground();
    }
    const changed=focusKey!==p.key;
    if(changed||activate||!desk.active()){
      focusKey=p.key;desk.focus(p,activate);MioSide.follow();
      MioNavigation.changed();
      if(changed){roundDesk.updateAction();startupLabel()}
    }
    if(p.kind==='chat'&&activate&&(inside||!p.el.contains(app)))await mountEditor(p);
    if(changed||activate){
      renderConversationNav();
      if(MioSide.current()==='files')requestAnimationFrame(()=>MioPreview.syncQuote());
    }
    if(!activate||panel.open||panes.get(focusKey)!==p)return;
    // Dockview reveals a newly activated tab on the next frame. Respect
    // a later click in a different input while the renderer was hidden.
    requestAnimationFrame(()=>{
      if(!desk.active()||panes.get(focusKey)!==p||document.body.classList.contains('modal-open')||document.querySelector('dialog[open]'))return;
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
    if(desk.building)return;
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
    // A terminal or a replacement tab can borrow a pane from another
    // layout. Only unmount it here. The saved grid still owns its content.
    if(desk.shared(p)){
      if(p.el.contains(app))releaseEditor();
      desk.remove(p,false,options);focusKey=desk.current()?.key||'';arrange();return;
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
    if(desk.shared(p)){hide();return restoreRoute('windows/'+p.key)}
    if(p.kind==='dialog'){
      if(p.room&&MioTalk.promote(p.card.dialog?.id||p.key)){
        p.clean=null;detach(p,{keepSplit:true});hide();p.room.focus();
      }
    }else if(p.kind==='chat'){
      focusKey=p.key;
      await mountEditor(p);
      if(panes.get(focusKey)!==p||desk.view.totalPanels!==1||!p.el.contains(app))return;
      const position=editorReading();
      releaseEditor(position);detach(p,{keepSplit:true});hide();
      $('#input-text').focus({preventScroll:true});
      restoreReading(position);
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
  async function showCard(c,restore,placement) {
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
    const path='detail?'+new URLSearchParams({provider:c.type,id:c.record.id,host:c.host});
    let previous='';
    async function follow(){
      const {messages=[],notice}=await api(path),stamp=JSON.stringify([messages,notice]);
      if(previous===stamp)return;
      const end=!previous||screen.scrollHeight-screen.scrollTop<screen.clientHeight+42;
      previous=stamp;screen.replaceChildren();
      // A provider summary can be just the conversation title.
      if(notice||!messages.length)screen.append(node('p','mb-copy',notice||'原会话没有可读取的消息正文。'));
      for(const row of messages){
        screen.append(node('strong','',row.role==='user'?'我':teams[c.type]),prose(row.text,c));
      }
      if(end)screen.scrollTop=screen.scrollHeight;
    }
    const watch=setInterval(()=>{if(p.painting)run(follow)},10000);
    p.clean=()=>clearInterval(watch);
    if(!restore)await focusPane(p,true);
    await follow();
  }
  const windowOptions=MioWindowOptions({api,node,button,menu,avatar,profiles,teams,openPanel,panel,
    location:launchLocation,features:()=>capabilities,run,defaultSource:()=>sourceId,
    routes:()=>new Map([['',defaultLogin],...gatewayRoutes('mac'),['@cli','本机默认登录']]),
    routeFor:key=>routeFor(key,'mac'),
    launch:(type,choice,place)=>startTerminal({...place,provider:type},choice)});
  async function manageLogins(item){
    await ensureBoard();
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
    if(profiles.id(key))return profiles.label(key);
    if(!key)return MioLaunch.workspaceOnly?'工作台登录':'Mio 自动';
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
      const c={key:id,type,host,active:true,fresh:true,title:teams[type]+(branch?' 分支 · ':' · ')+labelHost(host)+(label?' · '+label:''),route:label,cwd};
      await showCard(c);
      await sync();
      return id;
    }finally{launchPending.delete(type)}
  }
  async function createCli(type,host,cwd,thread,branch=false,explicit='',choice){
    const overrides=choice||(!explicit&&!thread&&host==='mac'&&capabilities.cliOptions&&!remote?windowOptions.defaults(type,cwd):{});
    const route=overrides.route??(type==='codex'?explicit||(!thread&&profiles.selected({host,cwd}))||sourceId:'');
    const profileId=profiles.id(route)||undefined;
    const useNative=type==='codex'&&(!!profileId||route==='@cli'&&!thread);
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
        if(chunk.round)return roundDesk.receive(chunk.round);
        if(chunk.person||chunk.dialog||chunk.contacts)return window.MioTalk?.receive(chunk);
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
    const previousWatch=link.watch;
    if(!add.length&&!remove.length&&!changed&&previousWatch===watch)return hydrate();
    link.panes=active;link.pending=true;
    try{
      await api('outputs',{stream:link.stream,add,remove,codex:changed?[...codex.keys()]:undefined,
        watch:previousWatch===watch?undefined:watch?watch.split('\n'):[]});
      link.watch=watch;
      if(subscribed===link){
        hydrate();
        if(previousWatch!==watch)window.MioTalk?.synced(previousWatch,watch);
      }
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
    return terminal({key,type,host,title:teams[type]+' CLI',cwd:owner?.cwd||terminals.find(t=>t.id===key)?.cwd,...c,origin:owner?.origin||c?.origin,fresh:true},'',restore);
  }
  async function terminal(c,text='',restore,placement) {
    const fromWall=desk.inWall(),previous=document.activeElement;
    await terminalAssets();
    if(fromWall&&!desk.inWall())return;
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
    p.terminalMount=mount;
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
      // Reflow can trim the scrollback and move xterm's markers to the
      // wrong row. Count logical lines back from the cursor instead.
      const start=lineStart(b,b.viewportY);
      const offset=Math.floor((b.viewportY-start)*term.cols/cols);
      let distance=0;
      for(let y=b.baseY+b.cursorY;y>start;y--)if(!b.getLine(y).isWrapped)distance++;
      term.resize(cols,rows);
      let line=lineStart(b,b.baseY+b.cursorY);
      while(line&&distance){
        line=lineStart(b,line-1);
        distance--;
      }
      keepReading(distance?0:line+offset);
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
    if(panes.get(id)!==p)return;
    const stop=button('结束终端…','circle-stop',async()=>{
      if(confirm('结束此终端会中断正在执行的任务。确认结束？'))await api('stop',{id});
    });
    p.actions.append(stop);
    // Dockview corrects header height on the next frame. Fit after that
    // pass to avoid issuing two conflicting PTY resizes for the same tab.
    p.fitTerminal=()=>{
      if(dock.classList.contains('mw-resizing'))return;
      cancelAnimationFrame(fitFrame);
      fitFrame=requestAnimationFrame(()=>{fitFrame=requestAnimationFrame(fitVisible)});
    };
    const resize=new ResizeObserver(p.fitTerminal);
    // Preserve every byte and keep control events live for hidden tabs.
    // A visible split is interactive even when another pane has focus.
    let buffer='',flushTimer;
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
      p.receive=null;resize.disconnect();
      cancelAnimationFrame(fitFrame);cancelAnimationFrame(scrollFrame);p.fitTerminal=null;syncOutputs();
    }
    p.clean=()=>{unsubscribe();p.nativeView?.close();term.dispose()};
    resize.observe(mount);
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
          if(!p.queue)connectionLabel(p,'已连接');
        });
        if(text){say('请在终端粘贴草稿，确认后发送');text=''}
      }else if(chunk.data){
        // Output is not a state change. In particular, changing the PTY
        // geometry makes TUIs repaint the screen even while sitting idle.
        if(!p.launch?.herdr&&!resizing)desk.activity(p);
        writeOutput(chunk.data);
      }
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
      if(p.queue)connectionLabel(p,'原窗口占用');

      if(chunk.closed){
        terminalDrafts.delete(id);
        p.nativeView?.close();p.reader=p.nativeView=null;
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
    if(!restore&&focusKey===p.key)focusPane(p,true,previous);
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
          if(id==='mac'&&window.MioTalk)await MioTalk.inventory(force||last.has(id));
          else other.set(id,await api('inventory?'+new URLSearchParams({host:id,refresh:force?'1':'0'})));
          faults.delete(id);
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
    if(!board.hidden)return ensureBoard(force);
  }
  function ensureBoard(force=false){
    return syncing||=refreshBoard(force);
  }
  // Board, project contacts and the host session list arrive independently.
  // Resolving an incomplete roster would save an empty layout over the real one.
  async function restorePanels() {
    if(!restoreWindows||!boardLoaded||desk.inWall()||!desk.active())return;
    const ready=window.MioTalk ? MioTalk.rosterReady() : document.readyState!=='loading'&&state.hostSessionsLoaded;
    if(!ready)return;
    merge();
    restoreWindows=false;
    function attach(item,card){
      if(item.kind!=='pty'&&(card?.dialog||card?.session))return showCard(card,item);
      // Herdr still owns this PTY. Subscribe to its last frame and normal
      // disconnect/reconnect events without attempting to start it again.
      if(terminals.find(t=>t.id===item.key)?.disconnected)return terminal(card,'',item,{attached:true});
      return reconnect(item.key,item);
    }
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
        const p=pane({key:item.key,type,host,title:labelHost(host)+' 未连接'},'offline',item);
        const retry=button('重试','rotate-ccw',async()=>{
          await sync(true);
          if(panes.get(item.key)!==p)return;
          const card=cards.get(item.key);
          if(!getHost(host)?.online)return say(labelHost(host)+' 尚未连接');
          if(!card?.session&&!card?.dialog&&!card?.active)return say('未找到原窗口，请从历史中打开对话。');
          const layout=desk.view.toJSON();
          detach(p,{keepSplit:true});
          await attach(item,card);
          if(desk.view.getPanel(item.key))desk.view.fromJSON(layout,{reuseExistingPanels:true});
        });
        p.el.append(node('p','mw-offline',labelHost(host)+' 未连接'),retry);return;
      }
      return attach(item,card);
    }),terminals);
  }
  async function refreshBoard(force) {
    try {
      const tasks=await api('board');
      const changed=live.length!==tasks.live.length||live.some((v,i)=>v!==tasks.live[i]||
        terminals[i]?.thread!==tasks.terminals[i].thread||terminals[i]?.historyThread!==tasks.terminals[i].historyThread);
      capabilities=tasks.capabilities||{};
      if(capabilities.codexProfiles&&!remote&&profilesPending){
        profilesPending=false;
        if(!showProfiles)await profiles.load(true);
      }
      live=tasks.live;sources=tasks.sources;terminals=tasks.terminals;
      for(const id of terminalDrafts.keys())if(!live.includes(id))terminalDrafts.delete(id);
      countTerminals();bringBack.hidden=!terminals.length;
      // Keep only the terminal identity and source after the relay removes it.
      for(const t of terminals){
        const draft=terminalDrafts.get(t.id);
        if(draft&&(draft.started!==t.started||draft.thread!==(t.historyThread||t.thread)))terminalDrafts.delete(t.id);
        const pane=panes.get(t.id);
        if(!pane?.receive)continue;
        pane.launch=t;
        const view=pane.nativeView;
        if(view&&view.draft!==terminalDrafts.get(t.id)){
          showTerminal(pane);
          view.close();pane.reader=pane.nativeView=null;
        }else if(pane.reading)view.reader.renew();
      }
      if(changed)desk.refresh();
      const note=[...faults.values()].join('　');
      if(notice.textContent!==note)notice.textContent=note;
      native=new Map(tasks.native.map(row=>[row.id,row]));
      roundDesk.sync(tasks.rounds);
      draw(force||changed);
      if(!boardLoaded||force||changed)quick.refresh();
      boardLoaded=true;
      if(restoreWindows)await restorePanels();
      desk.reconcile(live,terminals);
      if(showProfiles){showProfiles=false;run(profiles.manage)}
      if(force||!last.size)loadHistory(force);
    }catch(e){say(e.message)}finally{syncing=false}
  }
  function hide() {
    if(board.hidden||inside)return;
    leaveWall({hiding:true});
    flow?.hide();clearToast();
    releaseEditor();
    editorPosition=null;
    desk.restoreBackground();focusKey=desk.current()?.key||'';
    board.hidden=true;desk.suspend();syncOutputs();
    window.MioTalk?.didExit();
    root.classList.remove('mb-open','mio-split');MioSide.follow();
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
    return desk.inWall()?'terminals':desk.active()?'windows/'+focusKey:flow?.callRoute()||modeKey;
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
    if(ticket!==callRequest||origin!==source()||data.id!==id||!canvasView().selectCall(data,no))return false;
    callPane=!board.hidden&&desk.active()?focusKey:null;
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
    const paneKey=windowView&&key.slice(8), p=paneKey&&(terminalFor(paneKey)||panes.get(paneKey));
    if(paneKey&&!p)return false;
    if(p?.ended&&p.returnKey===paneKey)return returnToConversation(p);
    if(!desk.view)await desk.prepare();
    const opening=board.hidden;
    if(opening){
      if(windowView){
        window.MioTalk?.beforeSplit();
        editorPosition=window.MioTalk?.ordinary()?null:editorReading();
      }
      board.hidden=false;root.classList.toggle('mb-open',!windowView);root.classList.toggle('mio-split',windowView);
      timer=setInterval(()=>{if(!document.hidden)sync()},4500);
      if(!windowView&&matchMedia('(max-width:980px)').matches){
        state.navigatorCollapsed=true;
        renderNavigatorLayout();
      }
      syncOutputs(0);
    }
    if(!windowView){if(desk.active())desk.leave();root.classList.add('mb-open');root.classList.remove('mio-split');switchMode(key==='plan'?'plan':'flow')}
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
  // Narrow and remote clients have no local contact book. Share the same
  // inspector but only resolve terminals returned to this client by the relay.
  document.addEventListener('DOMContentLoaded',()=>{
    // The first host refresh can finish before the last UI scripts load.
    if(state.hostSessionsLoaded)run(window.MioTalk?MioTalk.restore:restorePanels);
    if(window.MioTalk)return;
    const exchanges=roundDesk.exchanges;
    function person(id){
      const t=terminals.find(t=>t.id===id);
      if(!t)return;
      const [provider,host]=id.split(':');
      return {id,provider,host,kind:'terminal',cwd:t.cwd,updated:t.started,disconnected:t.disconnected};
    }
    MioMembers.setup({node,person,names:teams,source:()=>null,rounds:exchanges.jobs,
      face:(x,size)=>MioPeople.portrait(x,size),
      button:(label,icon,action,show=false)=>button(label,icon,action,!show),
      open:async key=>{await exchanges.show(key);return panes.has(key)},
      notify:error=>say(error?.message||error)});
  });
  if(onBoard())show();
  panel.addEventListener('click',e=>{if(e.target===panel && e.clientX<panel.getBoundingClientRect().left)panel.close()});
  let frame;
  function changed() {
    if(board.hidden||frame||document.hidden)return;
    if(desk.active()&&![...panes.values()].some(p=>p.kind==='chat'))return;
    frame=requestAnimationFrame(()=>{frame=0;draw()});
  }
  function identityChanged(key){
    for(const icon of document.querySelectorAll('.mb-avatar[data-person]')){
      if(icon.dataset.person===key)icon.replaceWith(avatar(key.split(':')[0],key));
    }
    for(const p of panes.values())if(p.key===key||member(p.key)?.id===key)desk.name(p);
    if(!board.hidden)flow?.changed();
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
    if(x?.kind==='chat'||x?.kind==='history'&&(x.provider!=='codex'||x.nativeOnly))return {...cards.get(x.id),key:x.id,type:x.provider,host:x.host,cwd:x.cwd,title:x.alias||x.title,dialog:x};
    if(x?.kind==='terminal')return {...cards.get(x.id),key:x.id,type:x.provider,host:x.host,cwd:x.cwd,title:x.alias||x.title||teams[x.provider],origin:x.origin||cards.get(x.id)?.origin,active:true,fresh:true};
    const session=entry.session||state.sessions.find(s=>s.hostId===(entry.host||known?.host)&&s.sessionId===(entry.sessionId||known?.sessionId));
    if(session){
      const card=[...cards.values()].find(c=>c.session&&getSessionKey(c.session)===getSessionKey(session));
      if(card)return card;
      return {key:'codex:'+session.hostId+':'+getSessionConversationKey(session),type:'codex',host:session.hostId,
        cwd:session.cwd,title:session.title||'Codex',session};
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
    return routeDialog(entry,{add:true,target,position});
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
    // Navigating away from a chosen terminal must leave its live renderer
    // and scrollback intact. The next conversation shares the same group.
    const keep=focused?.returnKey&&!focused.ended&&!replace&&!add&&!focused.locked;
    const replacing=focused&&focused!==next&&(replace||wasActive&&!add&&!next&&!focused.locked&&!keep);
    const place={key:focused?.key,position:replacing||keep?'center':position,attached};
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
    let key=entryCard(entry)?.key||entry.id;
    if(!options.replace){
      const cli=terminalFor(key);
      if(cli?.ended)return returnToConversation(cli);
      const saved=!cli&&desk.savedTerminal(key);
      if(saved&&!desk.active())await ensureBoard();
      if(cli||saved&&live.includes(saved)){
        key=cli?.key||saved;
        if(!options.add){clearToast();await visit(key);return true}
        entry={id:key};
      }
    }
    if(!options.add&&desk.backgroundHas(key))hide();
    if(desk.inWall()&&!options.add){
      if(panes.get(key)?.kind==='pty'||live.includes(key)){await visit(key);return true}
      const returned=wallReturn;
      if(returned)leaveWall();else hide();
      if(!returned&&!options.add&&!desk.hasSaved(key))return false;
    }
    if(!options.add&&!desk.active()&&!desk.hasSaved(key)&&!desk.parked.has(key))return false;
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
    return panel?{key:panel.id,focused:panel.id===focusKey,visible:panel.api.isVisible&&panel.group.element.dataset.expanded!=='false'}:null;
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
          if(event.type!=='blur'&&event.pointerId!==start.id)return;
          window.removeEventListener('pointermove',move,true);window.removeEventListener('pointerup',end,true);window.removeEventListener('pointercancel',end,true);
          window.removeEventListener('blur',end);
          if(moved){
            event.preventDefault();
            root.classList.remove('mio-dragging');
            // A click follows only when the pointer comes up over the row it
            // left. Don't let the guard outlive this gesture and eat the next.
            const guard=click=>{click.preventDefault();click.stopImmediatePropagation()};
            el.addEventListener('click',guard,true);
            setTimeout(()=>el.removeEventListener('click',guard,true));
            finishDrag(event.type==='pointerup'?dragHit(event.clientX,event.clientY):null,data);
          }
        };
        window.addEventListener('pointermove',move,{capture:true,passive:false});window.addEventListener('pointerup',end,true);window.addEventListener('pointercancel',end,true);
        window.addEventListener('blur',end);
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
  }
  function readTerminal(p){
    if(!p.nativeView){
      const {host,type}=p.card,{thread,cwd,historyThread}=p.launch;
      const session=type==='codex'&&!historyThread&&state.sessions.find(s=>s.hostId===host&&s.cwd===cwd&&
        (s.nativeThreadId||s.sessionId)===thread&&!s.subagent);
      if(type==='codex'&&!historyThread&&!session)return say('原对话还没有同步，请稍后重试');
      const draft=terminalDrafts.get(p.key)||{started:p.launch.started,thread:historyThread||thread,text:''};
      terminalDrafts.set(p.key,draft);
      p.nativeView=MioTerminalView({pane:p,draft,session,node,api,visibleReply,label:teams[type],changed:()=>syncOutputs(0)});
      p.reader=p.nativeView.reader;
    }
    p.terminalBox.hidden=true;p.reading=true;p.nativeView.show(true);desk.refresh();
  }
  const switchingTerminals=new Set();
  function terminalFor(key){
    for(const p of panes.values())if(p.kind==='pty'&&p.returnKey===key)return p;
  }
  async function switchToTerminal(x,key,resolve){
    if(switchingTerminals.has(key))return;
    const source=panes.get(key),ordinary=board.hidden;
    let position;
    if(x.provider==='codex'&&!x.nativeOnly){
      if(ordinary||source?.el.contains(app))position=editorReading();
      else if(source?.preview)position=previewReading(source);
    }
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
        p.returnKey=origin;p.returnPosition=position;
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
      p.returnPosition=position;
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
    p.returnKey=undefined;
    if(desk.inWall())leaveWall();
    if(desk.view.getPanel(card.key)){
      await focusPane(panes.get(card.key),true);return true;
    }
    if(!desk.view.getPanel(p.key)){
      hide();
      if(card.session){
        await selectSession(card.session,{trusted:true});
        restoreReading(p.returnPosition);
      }
      else await MioTalk.open(card.key);
      return true;
    }
    if(!await openInSplit(entry,{target:p.key,replace:true}))return false;
    if(!desk.inWall()&&desk.view.totalPanels===1)await collapse(panes.get(card.key));
    if(card.session)restoreReading(p.returnPosition);
    return true;
  }
  function terminalAction(x){
    if(!x||x.host!=='mac'||x.kind==='draft'||x.kind==='terminal')return;
    if(x.nativeOnly){
      if(!x.profileId||!x.thread||!x.native&&!x.canResume)return;
      return {run:()=>switchToTerminal(x,x.id,async()=>{
        const cli=x.native?{id:x.native}:await createCli('codex',x.host,x.cwd,x.thread,false,'',{route:'@login/'+x.profileId});
        return {id:cli.id,origin:x.id};
      })};
    }
    if(x.provider==='codex'){
      const session=x.session||state.sessions.find(s=>s.hostId===x.host&&s.sessionId===x.sessionId);
      if(!session)return;
      const key='codex:'+session.hostId+':'+getSessionConversationKey(session);
      const thread=session.nativeThreadId||session.sessionId;
      const existing=()=>terminals.find(t=>t.id.startsWith('codex:'+x.host+':')&&!t.profileId&&!t.branchOf&&t.thread===thread);
      const variants=x.group?.sessions||(session.sessionId===thread?[session]:state.sessions.filter(s=>s.hostId===x.host));
      const native=nativeCodex({host:x.host,group:{sessions:variants.filter(s=>s.sessionId===thread)}});
      const current=existing();
      if(!current&&window.MioTalk?.writer(thread))
        return {disabled:true,reason:'此对话已由 Mio 接管，不能同时在原生终端写入'};
      if(!current&&!native)return;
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
      // A private Codex preview has no host composer. The authenticated
      // terminal view can continue this exact thread without changing logins.
      const personal=p.card.type==='codex'&&p.launch?.profileId&&p.launch.historyThread;
      if(!personal&&!p.reading&&!desk.inWall()&&!remote&&p.returnKey&&!p.ended)
        return {label:'对话',icon:'message-square',run:()=>returnToConversation(p)};
      if(!p.receive||p.queue||!(p.launch?.historyThread||p.launch?.thread)||p.launch.disconnected||remote||!capabilities.codexProfiles)return;
      // A folded row still has a live header. Select its pane so Dockview
      // expands it and restores the keyboard to the newly visible editor.
      const run=()=>{
        if(p.reading){p.returnKey||=p.card.origin;showTerminal(p)}
        else readTerminal(p);
        return focusPane(p,true);
      };
      return p.reading?{label:'终端',icon:'square-terminal',run}:{label:'对话',icon:'message-square',run};
    }
    const x=p.kind==='dialog'?MioTalk.entry(p.card.dialog.id)||p.card.dialog:
      p.kind==='chat'?{...(cards.get(p.key)||p.card),provider:'codex'}:null;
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
  return {hide,show,route,terminalAction,showCall,newConversation,countTerminals,restoreRoute,restorePanels,changed,api,syncOutputs,visit,split:openTogether,routeDialog,routeCodex,openInSplit,beside,panelState,focused:()=>desk.active()?focusKey:'',focusedCard:()=>{const p=desk.active()&&panes.get(focusKey);return p?{...p.card,kind:p.kind}:null},startTerminal,manageLogins,terminalDefaults:(type,cwd)=>windowOptions.defaults(type,cwd),bindDrag,updateDialog,identityChanged,
    rememberPage,resumePage,refreshTabs:desk.refreshTabs,
    independent:(key,host,thread)=>terminals.some(t=>t.independent&&(t.id===key||
      thread&&t.id.split(':')[1]===host&&t.thread===thread&&!t.branchOf)),
    assign:roundDesk.primary,brief:roundDesk.brief,exchanges:roundDesk.exchanges,issue:roundDesk.issue,outcome:roundDesk.outcome,prose};
})();
