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
  rail.ariaLabel='筛选对话';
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
  const refresh = button('刷新对话','history',()=>sync(true));
  const layout = node('div','mb-layout');
  const mode = node('div','mb-mode');
  const routePicker=node('div','mw-route');
  let native=new Map(),capabilities={};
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
  header.append(split,mode,scopeTitle,node('span','mb-fill'),startup,more,create,sideButton);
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
  function projectName(cwd) {return MioTrees.name(cwd)||'未指定项目';}
  async function api(path,data,signal) {
    let res,result;
    try{
      res=await fetch('/api/mio-board/'+path,{signal,...data&&{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}});
      result=await res.json();
    }catch(error){
      if(signal?.aborted)throw error;
      // The browser only says "Load failed". It cannot tell whether the request arrived.
      throw Object.assign(Error('Mio 服务没有回应，恢复后再试'),{unreachable:true,unsure:true});
    }
    if(!res.ok)throw Object.assign(Error(result.error||'工作台暂时不可用'),{status:res.status,unsure:!!result.unsure});
    return result;
  }
  // One line for every terminal here. The server side explains why.
  let keys,keysAfter=0;
  function typingLine(){
    if(!keys&&Date.now()>=keysAfter){
      const socket=keys=new WebSocket('ws://'+location.host+'/api/mio-board/keys');
      socket.onmessage=e=>say(JSON.parse(e.data).error);
      socket.onclose=()=>{if(keys===socket){keys=null;keysAfter=Date.now()+2000}};
    }
    return keys?.readyState===1&&keys;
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
      const now=window.MioTalk?.reading(group);
      const wait=now?.phase==='waiting';
      const obs=group.hostId==='mac'&&group.sessions.map(v=>native.get(v.nativeThreadId||v.sessionId)).find(Boolean);
      const busy=!!(obs||now?.live||s.live&&getExternalTerminalActivityForSession(s,runtime).active);
      const raw=short(group.title);
      const name=raw && raw!==s.sessionId && raw!==group.conversationKey ? raw : short(group.latestUserMessage,55);
      for(const row of group.sessions){
        const identity=group.hostId+'|'+(row.nativeThreadId||row.sessionId);
        origins.set(identity,'codex:'+group.hostId+':'+group.conversationKey);
        if(name&&name!=='新对话')threads.set(identity,name);
      }
      add({key:'codex:'+group.hostId+':'+group.conversationKey,host:group.hostId,type:'codex',
        title:name||'新对话',cwd:group.cwd||'',time:Date.parse(group.lastUpdatedAt)||0,
        session:s,group,busy,wait,now,children:obs?.children});
    }
    for(const [id,items] of other)for(const r of items) {
      if(id==='mac'&&window.MioTalk)continue;
      add({key:r.provider+':'+id+':'+r.id,host:id,type:r.provider,title:short(r.title)||r.source,
        cwd:r.cwd||'',time:Date.parse(r.updatedAt)||0,record:r,busy:r.activity?r.activity==='working':r.provider==='agy'&&r.active});
    }
    for(const x of window.MioTalk?.boardDialogs()||[]){
      if(liveIds.has(x.id))continue;
      const now=MioStatus.read(x);
      add({key:x.id,host:x.host,type:x.provider,cwd:x.cwd,time:x.updated,title:x.alias||x.title,
        dialog:x,wait:now.phase==='waiting',busy:now.live});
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
      if(c){connectionLabel(p,chatState(c));previewChat(p,c)}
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
    content.append(execPicker,dir,routePicker);
    if(MioLaunch.workspaceOnly&&!selected)content.append(node('p','mb-copy','在终端运行 mio login 登录'));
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
  // Which original conversations a row stands for. Two logins can each hold
  // a copy of the same one.
  function owners(c,t){
    if(c.host!=='mac')return [];
    const talk=t&&window.MioTalk?.person(t.id),login=t?.profileId||c.dialog?.profileId;
    const threads=t?[t.thread||t.historyThread||talk?.thread]:c.dialog?[c.dialog.thread]:
      (c.group?.sessions||[c.session]).map(s=>s?.nativeThreadId||s?.sessionId);
    return threads.filter(Boolean).map(thread=>[c.type,login,thread].filter(Boolean).join(':'));
  }
  function openCard(c){
    if(c.dialog)return MioTalk.open(c.key);
    if(c.session&&(board.hidden||desk.inWall()))return selectSession(c.session,{trusted:true});
    return inWindows(()=>showCard(c));
  }
  // Every conversation and terminal that has come to rest and wants a look,
  // on this Mac or elsewhere. One place each, however many records it has.
  function stopped(){
    if(!window.MioTalk)return [];
    merge();
    const rows=[],taken=new Set(),here=desk.active()?focusKey:MioTalk.currentId(),entries=MioTalk.entries();
    const holds=(c,id)=>c.key===id||!!c.group?.sessions.some(s=>'codex:'+c.host+':'+s.sessionId===id);
    const cardFor=x=>cards.get(x.origin)||cards.get(x.id)||[...cards.values()].find(c=>holds(c,x.id));
    function add(x,row){
      const c=cardFor(x);
      if(taken.has(c?.key||x.id))return;
      for(const id of [x.id,x.origin,c?.key])if(id)taken.add(id);
      rows.push({id:c?.key||x.id,provider:x.provider,project:projectName(x.cwd),
        current:x.id===here||x.origin===here||!!c&&holds(c,here),...row});
    }
    for(const r of MioTalk.attentionRows())add(r.item,{tone:'waiting',name:r.name,at:r.at,text:r.description,
      run:()=>MioTalk.openNotification(r.item.id,MioTalk.notificationEvent(r))});
    for(const [id,{at,seen}] of MioStops.finished){
      const x=!seen&&entries.get(id);
      if(!x||x.archived)continue;
      const c=cardFor(x);
      add(x,{tone:'unread',name:c?.topic||(!c?.fresh&&c?.title)||x.alias||x.title||teams[x.provider],at,text:'已答完',run:()=>MioTalk.open(id)});
    }
    for(const c of cards.values()){
      const now=c.now||c.dialog&&MioStatus.read(c.dialog);
      if(!now||taken.has(c.key)||liveCounterpart(c))continue;
      const flags=MioTalk.threads.settings({id:c.key});
      if(flags.hidden||flags.trashed||flags.archived)continue;
      const tone=['waiting','failed'].includes(now.tone)?now.tone:now.unread||now.tone==='unread'||flags.unread?'unread':'';
      rows.push({id:c.key,tone,name:c.title,provider:c.type,project:c.project,at:c.time,
        text:tone==='unread'?'新回复':now.prompt||now.text,current:holds(c,here),run:()=>openCard(c)});
    }
    return MioStops.sort(rows);
  }
  async function nextStop(){
    const rows=stopped(),row=MioStops.next(rows);
    if(row)return row.run();
    say(rows.length?'只有这一个在等你':'没有停下来的对话');
  }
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
      rows.push({id:key,kind:'window',name,provider:c.type,owners:owners(c,terminals.find(t=>t.id===key)),
        detail:[place,provider,c.dialog?.profileName,c.project!==name?c.project:'',labelHost(c.host),status].filter(Boolean).join(' · '),
        keywords:[c.cwd,c.route,provider,place,c.type,c.dialog?.thread,c.session?.nativeThreadId],run:()=>placement?openInSplit({id:key},placement):inWindows(()=>pane?focusPane(pane,true):reconnect(key))});
    }
    for(const item of [...panes.values()].sort((a,b)=>b.used-a.used))addWindow(item.key);
    for(const t of terminals)addWindow(t.id);
    const act=(id,name,icon,action,keywords,provider,detail)=>rows.push({id:'action:'+id,kind:'action',name,icon,provider,keywords,detail,run:action});
    if(MioShells.place())act('shell','新建项目终端','panel-bottom',()=>MioShells.create(),['shell','zsh','命令行','terminal'],undefined,projectName(MioShells.place()));
    if(!placement)for(const r of stopped())if(!r.current)rows.push({...r,kind:'stop',detail:[r.text,r.project].filter(Boolean).join(' · ')});
    if(!placement&&projectHere())act('open-file','在项目里找文件','file-text',()=>quick.openFiles(),['文件','打开','代码','file','open'],undefined,'⌘P');
    if(!placement&&MioWeb.available())act('web','网页预览','globe',()=>MioSide.open('web'),['浏览器','预览','localhost','web','browser']);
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
    act('pending','下一个停下来的对话','bell',nextStop,['待授权','需要我','待确认','等你','未读','新回复'],undefined,'⌘⇧U');
    if(desk.inWall()&&desk.view.totalPanels>1)for(const b of layoutControls.querySelectorAll('[data-layout]')){
      act(b.ariaLabel,b.ariaLabel+'布局','columns-2',()=>b.click(),['视图','窗口','排布',b.title]);
    }
    if(window.MioFileActions?.available())act('files','资源池','file-text',()=>MioFiles.show(),['文件','工作文件','结果','关注','files']);
    act('flow','调用图','workflow',()=>restoreRoute('flow'),['调用','分工']);
    act('plan','手动编排','network',()=>restoreRoute('plan'),['连线','流程']);
    if(!remote&&capabilities.archive)act('records','旧版工作记录','history',records,['看板','任务','备注','归档']);
    act('refresh','刷新对话','history',()=>sync(true),['同步']);
    for(const c of [...cards.values()].filter(c=>!known.has(c.key)&&!liveCounterpart(c)).sort((a,b)=>b.time-a.time)){
      rows.push({id:c.key,kind:'history',name:c.title,provider:c.type,at:c.time,owners:owners(c),
        detail:[teams[c.type],c.dialog?.profileName,c.project,labelHost(c.host),ago(c.time)].filter(Boolean).join(' · '),
        keywords:[c.cwd,teams[c.type],c.type,c.dialog?.thread,c.session?.nativeThreadId,c.session?.sessionId],run:()=>{
          if(c.dialog)return MioTalk.open(c.key,undefined,placement);
          if(placement)return openInSplit({id:c.key},placement);
          return openCard(c);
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
  // The local project in front, whose files can be opened by name.
  function projectHere(){
    if(remote)return;
    // A conversation turned into its terminal is a pane too, outside the wall.
    const windows=desk.active()&&!board.hidden,pane=windows&&panes.get(focusKey),target=launchLocation();
    const card=windows&&pane?.kind!=='chat'&&(pane?.card||cards.get(focusKey));
    const session=card?fileSession(card):(pane||!desk.inWall())&&MioFileActions.session()||{hostId:target.host,cwd:target.cwd};
    if(session.hostId!=='mac'||!session.cwd)return;
    const cwd=session.cwd.replace(/\/$/,'');
    const terminal=card&&pane?.term&&!pane.reading&&canReceive(pane)?pane.term:null;
    return {cwd,session,terminal:!!terminal,name:projectName(cwd),receives:()=>!!terminal||MioTalk.canQuoteFile(session),
      // What someone points at on a page or in a shell, put where they write
      // to the assistant. A terminal gets one line of it, and paths of files.
      give({name,location,text='',files=[],paths=[]}){
        if(!terminal){
          if(!MioTalk.quoteFile(session,{name,location,text}))return false;
          if(files.length)MioTalk.attachFiles(session,files);
          return true;
        }
        const words=['「'+name+'」',location,text.slice(0,2000),...paths].filter(Boolean).join(' ');
        terminal.paste(words.replace(/[\s\x00-\x1f\x7f-\x9f]+/g,' ').trim()+' ');terminal.focus();
        return true;
      },open(path,line){
      const item=MioPreview.ref(session,{path:cwd+'/'+path});
      return MioPreview.open({...item,type:item.type||'text',line:line||undefined});
    }};
  }
  window.addEventListener('keydown',e=>{
    if(!e.metaKey||e.shiftKey||e.ctrlKey||e.altKey||e.isComposing||e.key.toLowerCase()!=='p')return;
    // It never prints, whatever is open.
    e.preventDefault();e.stopImmediatePropagation();
    if(!e.repeat&&!document.querySelector('dialog[open]:not(.mq-open)'))quick.openFiles();
  },true);
  window.addEventListener('keydown',e=>{
    if(!e.metaKey||!e.shiftKey||e.ctrlKey||e.altKey||e.isComposing||e.repeat||e.key.toLowerCase()!=='u')return;
    e.preventDefault();e.stopImmediatePropagation();
    if(!document.querySelector('dialog[open]'))run(nextStop);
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
    if(type!=='task')top.append(avatar(type));
    top.append(node('strong','',title),button('关闭','x',()=>panel.close(),true));
    panel.classList.remove('mb-wide','mb-settings','mb-pop');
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
    if(getSessionKey(getSelectedSession())!==key)return say('目标对话已切换，未修改草稿。');
    const input=$('#input-text');
    if (text) {
      const draft=getComposerDraftForSessionKey(key);
      draft.text=[draft.text,text].filter(Boolean).join('\n\n');
      draft.selectionStart=draft.selectionEnd=draft.text.length;
      setComposerDraftForSessionKey(key,draft);
      if(getMountedComposerSessionKey()===key)applyMountedComposerDraft(key,draft);
      input.dispatchEvent(new Event('input',{bubbles:true}));
      say('已放进草稿');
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
    for(const {raw,start,end} of MioWeb.links(text)){
      const a=cells[start],z=cells[end-1];
      if(y<a.y||y>z.y)continue;
      links.push({text:raw,range:{start:{x:a.x,y:a.y},end:{x:z.x+z.width-1,y:z.y}},
        activate:event=>{if(event.button===0&&!term.hasSelection())MioWeb.follow(raw)}});
    }
    return links;
  }
  function terminalMount(box){
    if(!terminalStyle){
      const sheet=$('link[href^="/vendor/xterm/xterm.css"]').sheet;
      terminalStyle=new CSSStyleSheet();
      terminalStyle.replaceSync([...sheet.cssRules].map(rule=>rule.cssText).join('\n')+
        '.mw-inner{overflow:hidden;overscroll-behavior-y:contain}'+
        '.mw-inner,.xterm{height:100%;letter-spacing:normal;font-variant-ligatures:none}.xterm,.xterm .xterm-viewport{background:transparent}');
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
  // xterm 6.0's WebGL renderer paints a rectangle for every cell whose
  // background word is non-zero. Dim, italic and extended underline live in
  // that word, so such a run on the default background gets a rectangle of
  // the theme background at full opacity, whatever its alpha. On the clear
  // canvas this showed as a box behind dim text, in white while the theme
  // was light. The default background belongs to the card, so leave those
  // cells unpainted. Inverse and coloured backgrounds keep their rectangles.
  // Check this against each xterm upgrade and drop it once fixed upstream.
  function clearDefaultBackgrounds(addon){
    const rects=addon._renderer?._rectangleRenderer?.value;
    const proto=rects&&Object.getPrototypeOf(rects);
    if(!proto?._updateRectangle||proto._updateRectangle.mioClear)return;
    const paint=proto._updateRectangle;
    proto._updateRectangle=function(vertices,offset,fg,bg,...rest){
      paint.call(this,vertices,offset,fg,bg,...rest);
      // 67108864 marks inverse in the foreground, 50331648 masks the colour
      // mode. A zero-sized rectangle keeps the slot the caller counted.
      if(!(fg&67108864)&&!(bg&50331648))vertices.attributes.fill(0,offset,offset+8);
    };
    proto._updateRectangle.mioClear=true;
  }
  // The same renderer blends alpha with the colour's factors. On a clear
  // canvas that squares the coverage of every glyph edge, so half-covered
  // pixels keep a quarter of their ink and thin Chinese strokes break up.
  // Kept on the context, since a restored one sets its blending again.
  function solidGlyphEdges(term){
    for(const canvas of term.element.querySelectorAll('.xterm-screen > canvas')){
      const gl=canvas.getContext('webgl2');
      if(!gl)continue;
      gl.blendFunc=(from,to)=>gl.blendFuncSeparate(from,to,gl.ONE,to);
      gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA);
    }
  }
  // WebKit keeps a limited number of live WebGL contexts per page and
  // silently drops the oldest beyond that. A wall can hold more terminals
  // than that, so only terminals on screen draw with WebGL. Without a context
  // xterm draws with the DOM, which costs nothing while hidden. A new context
  // rasterizes every glyph on screen again, and WebKit uploads the whole
  // atlas page for each new one, a visible stall with Chinese text. So a
  // few hidden terminals keep theirs; past that, one hidden for a while
  // gives it up.
  const gpu=(()=>{
    const live=new Map(),limit=8,keep=4,grace=20000;
    function trim(){
      for(const [p,entry] of live){
        if(live.size<=keep)return;
        if(p.painting===false&&entry.idle)drop(p);
      }
    }
    function drop(p){
      const entry=live.get(p);
      if(!entry)return;
      live.delete(p);clearTimeout(entry.timer);
      // xterm 6 restores the DOM renderer and removes the canvas on dispose,
      // but the browser can keep its context alive until garbage collection.
      const canvases=p.term.element.querySelectorAll('.xterm-screen > canvas');
      entry.addon.dispose();
      // DOM and WebGL can round the same font to different cell widths.
      if(p.painting)p.fitTerminal?.();
      for(const canvas of canvases){
        const gl=canvas.getContext('webgl2');
        if(gl&&!gl.isContextLost())gl.getExtension('WEBGL_lose_context')?.loseContext();
      }
    }
    function use(p){
      const entry=live.get(p);
      if(entry){clearTimeout(entry.timer);entry.idle=false;live.delete(p);live.set(p,entry);return}
      if(!window.WebglAddon?.WebglAddon||!p.term)return;
      // Make room from the least recently shown, hidden ones first.
      while(live.size>=limit){
        const victim=[...live.keys()].find(x=>x.painting===false)||live.keys().next().value;
        drop(victim);
      }
      let addon;
      try{
        addon=new WebglAddon.WebglAddon();
        addon.onContextLoss(()=>drop(p));
        p.term.loadAddon(addon);
        clearDefaultBackgrounds(addon);
        solidGlyphEdges(p.term);
      }catch{
        // loadAddon registers the instance before activation can fail.
        addon?.dispose();
        return;
      }
      live.set(p,{addon,timer:0,idle:false});
      p.fitTerminal?.();
      trim();
    }
    function later(p){
      const entry=live.get(p);
      if(!entry)return;
      clearTimeout(entry.timer);
      entry.timer=setTimeout(()=>{entry.idle=true;trim()},grace);
    }
    return {use,later,drop};
  })();
  function terminalAssets() {
    return assets ||= Promise.all([
      MioVendor('/vendor/xterm/xterm.js','终端'),
      MioVendor('/vendor/xterm/addon-fit.js','终端'),
      MioVendor('/vendor/xterm/addon-webgl.js','终端').catch(()=>null)
    ]).catch(error=>{assets=null;throw error});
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
    merge();
    const folders=new Set([place.cwd]);
    for(const x of window.MioTalk?.participants()||[])if(x.host===place.host&&x.cwd)folders.add(x.cwd);
    for(const c of [...cards.values()].sort((a,b)=>b.time-a.time))if(c.host===place.host&&c.cwd)folders.add(c.cwd);
    folders.add('');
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
    for(const type of ['codex','claude','agy']){
      const entry=button(teams[type],'',()=>{panel.close();return launchCli(type,place)});
      entry.prepend(avatar(type));content.append(entry);
    }
    content.append(row);
    // Three choices do not need a sheet. Offer them where the button is.
    const at=$('.mw-terminal-row')?.getBoundingClientRect(),beside=at?.width&&at.right>0;
    panel.classList.add('mb-pop');
    panel.style.setProperty('--pop-x',(beside?at.left:Math.max(10,(innerWidth-280)/2))+'px');
    panel.style.setProperty('--pop-y',(beside?at.bottom+6:Math.min(120,innerHeight*.18))+'px');
    content.querySelector('button').focus({preventScroll:true});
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
  // Words for a window in use elsewhere: being typed, and those that did not go.
  const asides=new Map();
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
    create,activeKey:()=>focusKey,terminalInfo:key=>terminals.find(t=>t.id===key),
    parked:()=>terminals.filter(t=>!panes.get(t.id)?.receive&&!t.disconnected&&cards.has(t.id)).map(t=>({id:t.id,title:terminalTitle(t)})),focusPane,launchCli,nativeCodex,reconnect,say,compactLauncher,features:()=>capabilities});
  const canvasView=()=>flow||=MioFlow({rail,back,newThread,layout,button,prose,node,avatar,teams,roundDesk,desk,run,say,openPanel,panel,
    openSearch,api,launchCli,reconnect,focusPane,labelHost,activeKey:()=>focusKey,
    terminals:()=>terminals,cards:()=>cards});
  const profiles=MioProfiles({api,node,button,openPanel,panel,say,enabled:()=>!remote&&capabilities.codexProfiles,
    choose:chooseSource,settings:launchSettings,location:launchLocation,launch:value=>{localProfileProject();return launchCli('codex',undefined,'',false,value)}});
  const teamStrip=$('.mr-strip',layout);
  const layoutControls=desk.controls;
  const quick=MioQuickOpen({node,button,avatar,options:quickItems,say,project:projectHere,recall:remote?null:(text,among)=>api('search',{text,among})});
  const terminalCount=node('span','mw-terminal-count');
  const terminalButton=button('终端','square-terminal',()=>{
    if(!desk.inWall())return showTerminals();
    uncover();
    return gatherTerminals();
  });
  const addTerminal=button('新建终端','plus',()=>openTerminal.click(),true);
  addTerminal.hidden=true;
  terminalButton.id='mb-trigger';
  terminalButton.append(terminalCount);
  const terminalRow=node('div','mw-terminal-row');
  desk.preset.hidden=true;
  terminalRow.append(terminalButton,desk.attention,addTerminal);
  $('.host-switcher-row').before(terminalRow);
  function countTerminals(){
    const count=window.MioTalk?.terminalCount()??terminals.length;
    terminalCount.textContent=count?String(count):'';
    terminalButton.title='查看全部终端';
    terminalButton.ariaPressed=String(desk.inWall());
    addTerminal.hidden=!desk.inWall();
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
  let wallReturn,wallSource;
  function settle({host,cwd}){
    wallSource={host,cwd};
    localStorage.setItem('mio.wall.place',JSON.stringify(wallSource));
  }
  // On a narrow window the sidebar covers what was just opened.
  function uncover(){
    shell.classList.remove('mw-show-nav');
    if(!compactWorkspaceMedia.matches||state.navigatorCollapsed)return;
    state.navigatorCollapsed=true;
    renderNavigatorLayout();
  }
  async function showTerminals(){
    if(desk.inWall()||terminalButton.disabled)return;
    const previous=document.activeElement;
    terminalButton.disabled=true;
    try{
      await desk.prepare();
      wallReturn=route();wallSource=window.MioTalk?.fileView();
      // Reopened without a conversation, keep to the project used last.
      if(wallSource?.cwd)settle(wallSource);
      else wallSource=JSON.parse(localStorage.getItem('mio.wall.place'));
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
  const empty=node('div','mw-terminal-empty');
  // Say where a new terminal opens and let the three be started from here.
  const beginAt=button('选择项目目录','folder',()=>openTerminal.click());
  const begin=node('div','mw-begin');
  for(const type of ['codex','claude','agy']){
    const b=button('新建 '+teams[type]+' 终端','',()=>launchCli(type));
    b.replaceChildren(MioPeople.portrait({provider:type},40),node('span','',teams[type]));
    begin.append(b);
  }
  const bringBack=button('接回全部终端','panels-top-left',()=>terminalButton.click());
  // With no pane there is no tab bar, and so no other way back to the sidebar.
  const emptyNav=button('切换侧栏','panel-left',()=>desk.toggleNav(),true);
  emptyNav.classList.add('mw-empty-nav');
  empty.append(emptyNav,node('b','','新建终端'),beginAt,begin,bringBack);
  function paintEmpty(){
    const {host,cwd}=launchLocation();
    beginAt.replaceChildren(DualIcon('folder',14),[labelHost(host),cwd?projectName(cwd):'主目录'].filter(Boolean).join(' · '));
    beginAt.title=cwd||'';
    bringBack.hidden=!terminals.length;
    if(!bringBack.hidden)bringBack.replaceChildren(DualIcon('panels-top-left',14),'接回 '+terminals.length+' 个终端');
  }
  layout.append(empty);
  // The terminal is made of the theme's own paper (glass.css). xterm keeps
  // its canvas clear and gets that paper's RGB as its background, so the
  // colour it reports for OSC 11, contrasts against and blends glyph edges
  // on is the colour behind the text. Codex tints its blocks from that
  // answer. Literal RGB meant for a dark screen still reads in a light theme:
  // minimumContrastRatio lifts any glyph too faint against its own cell.
  // The eight colours are tuned per brightness and take the palette's link,
  // green, accent and muted tones, so CLI output speaks the window's colours.
  const ansi={
    light:{black:'#2a2830',red:'#b3283d',green:'#25704b',yellow:'#865600',blue:'#2c5ca3',magenta:'#873f96',cyan:'#00737a',white:'#55525c',
      brightBlack:'#6c6872',brightRed:'#c0354a',brightGreen:'#1b7c52',brightYellow:'#976505',brightBlue:'#1863be',brightMagenta:'#9f3b94',brightCyan:'#08787f',brightWhite:'#1f1d23'},
    dark:{black:'#15171c',red:'#ff858e',green:'#91dba3',yellow:'#ebca80',blue:'#8abaff',magenta:'#dca4f5',cyan:'#78d6da',white:'#dce1ea',
      brightBlack:'#a4adbd',brightRed:'#ffa2aa',brightGreen:'#aff2be',brightYellow:'#ffe09c',brightBlue:'#abcfff',brightMagenta:'#eabeff',brightCyan:'#a2edf0',brightWhite:'#f5f7fb'}
  };
  function terminalTheme(){
    const dark=/dark/.test(root.dataset.theme||'');
    const css=getComputedStyle(root),hex=(name,fallback)=>{
      const value=css.getPropertyValue('--palette-'+name).trim();
      return /^#[\da-f]{6}$/i.test(value)?value:fallback;
    };
    const base=ansi[dark?'dark':'light'];
    const paper=hex('terminal',hex('bg',dark?'#1c1b27':'#fcfcfe'));
    const accent=hex('accent',dark?'#b9b0f5':'#5f4fb3');
    return {
      ...base,
      blue:hex('link',base.blue),green:hex('green',base.green),magenta:hex('accent',base.magenta),brightBlack:hex('muted',base.brightBlack),
      background:paper+'00',foreground:hex('text',dark?'#eae9f2':'#232230'),
      cursor:accent,cursorAccent:paper,
      selectionBackground:accent+(dark?'59':'3d'),selectionInactiveBackground:accent+(dark?'33':'24')
    };
  }
  // xterm measures against the plain paper. A picture showing through takes
  // some of that contrast away, so ask for more of it there.
  const terminalContrast=()=>root.dataset.palette==='photo'?7:4.5;
  window.addEventListener('mio:appearance',()=>{
    const theme=terminalTheme(),key=JSON.stringify(theme),contrast=terminalContrast();
    // A new theme clears xterm's glyph atlas. Only replace one that changed.
    for(const term of screens){
      if(term.options.minimumContrastRatio!==contrast)term.options.minimumContrastRatio=contrast;
      if(JSON.stringify(term.options.theme)!==key)term.options.theme=theme;
    }
  });
  // Told apart by what they are about, or else by their number.
  function terminalTitle(t){
    const c=cards.get(t.id);
    return c.topic||(c.fresh?(c.project||teams[c.type])+' · '+(c.number||terminals.indexOf(t)+1):c.title);
  }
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
      const title=terminalTitle(t);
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
    if(empty)paintEmpty();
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
  // The desk shows tabs only while more than one conversation is open.
  function closeTab(){
    const p=desk.active()&&!board.hidden&&(panes.get(focusKey)||desk.current());
    if(!p)return false;
    run(()=>putAway(p));
    return true;
  }
  function stepTab(by){
    if(!desk.active()||board.hidden)return false;
    const next=desk.step(by);
    if(next)run(()=>focusPane(next,true));
    return !!next;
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
      updateDialog(MioTalk.entry(p.key)||c.dialog);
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
      connectionLabel(p,chatState(c));

      if(!restore)await focusPane(p,true);
      return;
    }
    if(c.active||c.record?.canResume)return terminal(c,'',restore,placement);
    const p=pane(c,'watch',restore,placement),screen=node('div','mw-watch');
    connectionLabel(p,'跟随原会话');
    p.actions.append(button('新建终端','square-terminal',()=>launchCli(c.type,c)));
    p.el.append(screen);
    p.el.append(node('div','mw-hint',MioStatus.access({...c.record,kind:'history'})?.text||'暂时只能查看'));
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
    // An empty path is a choice too: the home folder.
    const cwd=source?.cwd??(project?project.slice(project.indexOf('|')+1):focus?.host===id&&focus.cwd||
      // The wall was opened from a conversation, which already has a project.
      (desk.inWall()&&wallSource?.host===id?wallSource.cwd:''));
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
      if(desk.inWall()&&!thread)settle(c);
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
    if(useNative&&!capabilities.nativeLaunch)throw Error('暂时不能用原生方式启动，先在启动设置里选 Mio 来源');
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
    const active=new Map([...panes,...MioShells.screens()].filter(([,p])=>p.receive));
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
        if(chunk.shells)return MioShells.sync(chunk.shells);
        if(chunk.codex){
          for(const reader of subscribed?.codex?.get(chunk.codex)||[]){
            if(reader.key===chunk.codex)reader.receive(chunk.eventName,chunk.payload);
          }
          return;
        }
        if(chunk.round)return roundDesk.receive(chunk.round);
        if(chunk.person||chunk.dialog||chunk.contacts||chunk.trees)return window.MioTalk?.receive(chunk);
        const p=subscribed?.panes.get(chunk.id);
        p?.receive?.(chunk);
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
  // A pane header shows either a fact about its connection or, for a
  // conversation, the same state the sidebar shows. Work in the original
  // terminal is only known from its record.
  function chatState({now,busy}){
    const info=MioStatus.standing(now);
    return !info.text&&busy?MioStatus.standing(MioStatus.read({state:'busy'})):info;
  }
  function connectionLabel(p,value){
    const info=typeof value==='string'?{tone:'',text:value==='已连接'?'':value}:value;
    if(p.info?.text===info.text&&p.info?.tone===info.tone)return;
    p.info=info;desk.refresh();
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
  // Command-line interfaces are drawn for 80 columns. A narrow tile gets a
  // smaller size before it loses columns, and never one too small to read.
  // The fit addon keeps 14px for the scrollbar.
  const terminalFont=width=>[14,13].find(px=>(width-14)/(px*.602)>=80)||12;
  const screens=new Set();
  // One xterm on one PTY: how it is sized, scrolled, drawn and typed into.
  // The window around it says when it is on screen and what its state means.
  function ptyScreen(p,box,{id,card,shown}){
    const term=new Terminal({fontSize:14,fontFamily:'Menlo, Consolas, monospace',cursorBlink:true,cursorInactiveStyle:'none',
      theme:terminalTheme(),allowTransparency:true,minimumContrastRatio:terminalContrast(),
      linkHandler:{allowNonHttpProtocols:true,activate(event,uri,range){
        if(event.button!==0||term.hasSelection())return;
        if(/^https?:\/\//i.test(uri))return MioWeb.follow(uri);
        const {start,end}=range;
        const label=term.buffer.active.getLine(start.y-1)?.translateToString(true,start.x-1,end.x);
        if(!MioPreview.openPath(fileSession(card),uri,label))say('这个链接暂不支持预览');
      }}});
    term.registerLinkProvider({provideLinks(y,done){done(fileLinks(term,card,y))}});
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
      if(restoring||!shown()||!mount.clientWidth||!mount.clientHeight)return;
      const fontSize=terminalFont(mount.clientWidth);
      if(term.options.fontSize!==fontSize)term.options.fontSize=fontSize;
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
    term.loadAddon(fit);term.open(mount);skipEmptySelectionPaint(term);
    // GPU rendering follows what is on screen (see gpu below).
    p.onPaint=shown=>shown?gpu.use(p):gpu.later(p);
    if(p.painting!==false)gpu.use(p);
    fitVisible();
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
    const dimensions=()=>({cols:term.cols,rows:term.rows,id});
    // Dockview corrects header height on the next frame. Fit after that
    // pass to avoid issuing two conflicting PTY resizes for the same tab.
    p.fitTerminal=()=>{
      cancelAnimationFrame(fitFrame);
      fitFrame=requestAnimationFrame(()=>{fitFrame=requestAnimationFrame(fitVisible)});
    };
    const resize=new ResizeObserver(p.fitTerminal);
    // Preserve every byte and keep control events live for hidden tabs.
    // On screen, output goes straight to xterm: its write buffer already
    // parses in time slices and paints once per frame, so holding a chunk
    // back here would only delay the echo of a keystroke. Hidden panes
    // collect output and hand it over in larger pieces.
    let buffer='',flushTimer;
    function flushOutput(){
      clearTimeout(flushTimer);flushTimer=null;
      if(buffer)term.write(buffer);
      buffer='';
    }
    p.flushOutput=flushOutput;
    function writeOutput(data){
      if(p.painting!==false&&!p.reading){
        if(buffer)flushOutput();
        return term.write(data);
      }
      buffer+=data;
      if(buffer.length>=65536)flushOutput();
      else flushTimer??=setTimeout(flushOutput,200);
    }
    resize.observe(mount);
    // Rapid resizing must not let a slower request overwrite the final size.
    let resizing=false,nextSize;
    async function notifySize(){
      nextSize=dimensions();
      if(resizing)return;
      resizing=true;
      try{
        while(nextSize&&attached&&p.receive){
          const size=nextSize;
          nextSize=null;
          await api('resize',size);
        }
      }finally{resizing=false}
    }
    term.onResize(()=>{if(attached&&!restoring)run(notifySize)});
    // Without the direct line, keep a single write in flight. A live socket
    // also carries pastes, so its earlier keystrokes need no round trip.
    let writing=false,inputs=[],lane;
    typingLine();
    term.onData(async input=>{
      for(let offset=0;offset<input.length;){
        let end=Math.min(input.length,offset+4096);
        if(end<input.length&&/[\uD800-\uDBFF]/.test(input[end-1]))end--;
        inputs.push(input.slice(offset,end));
        offset=end;
      }
      if(writing)return;
      writing=true;
      try{
        while(inputs.length){
          const line=typingLine(),data=inputs.shift();
          if(line&&(!lane||lane.socket===line)){
            lane??={socket:line,line:crypto.randomUUID(),seq:0};
            line.send(JSON.stringify({id,input:data,line:lane.line,seq:++lane.seq}));
          }else{
            const after=lane&&{line:lane.line,seq:lane.seq};
            try{await api('type',{id,input:data,after})}
            catch(error){
              // The relay fenced the old line even if it could not confirm
              // delivery. Keep the fence if the reply itself was lost.
              if(error.status===409)lane=null;
              throw error;
            }
            lane=null;
          }
        }
      }catch(e){inputs=[];say(e.message)}
      finally{writing=false}
    });
    // The relay's copy of the screen, first on attaching and again after a
    // dropped connection. Whoever was reading further up stays there.
    function replay(chunk,ready){
      flushOutput();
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
        ready?.();
      });
    }
    function offline(){flushOutput();attached=false;nextSize=null}
    // The last frame stays readable after the program has ended.
    function end(){
      clearTimeout(flushTimer);buffer='';p.flushOutput=null;
      p.receive=null;resize.disconnect();
      cancelAnimationFrame(fitFrame);cancelAnimationFrame(scrollFrame);p.fitTerminal=null;syncOutputs();
    }
    function dispose(){end();screens.delete(term);gpu.drop(p);term.dispose()}
    screens.add(term);
    return {term,dimensions,replay,write:writeOutput,offline,end,dispose,get resizing(){return resizing}};
  }
  async function terminal(c,text='',restore,placement) {
    const fromWall=desk.inWall(),previous=document.activeElement;
    await terminalAssets();
    if(fromWall&&!desk.inWall())return;
    if(panes.has(c.key)){if(panel.open)panel.close();return focusPane(panes.get(c.key),true)}
    const p=pane(c,'pty',restore,placement),box=node('div','mb-pty');
    p.el.append(box);p.terminalBox=box;
    const id=c.key;
    const view=ptyScreen(p,box,{id,card:c,shown:()=>!board.hidden&&!dock.classList.contains('mw-resizing')&&
      !!desk.view.getPanel(p.key)?.api.isVisible});
    const {term,dimensions}=view;
    p.clean=view.dispose;
    // A CLI can take seconds before its first word. Say who is on the way,
    // then get out of the way as soon as the screen has anything on it.
    const waking=node('div','mw-waking'),face=MioPeople.portrait({provider:c.type},40);
    DualActivity.orbit(face,true);
    waking.append(face,node('span','','正在启动 '+(teams[c.type]||'终端')));
    waking.role='status';
    box.append(waking);
    const spoke=term.onRender(()=>{
      const b=term.buffer.active;
      for(let y=0;y<term.rows;y++)if(b.getLine(b.viewportY+y)?.translateToString(true).trim())return awake();
    });
    function awake(){spoke.dispose();waking.remove()}
    connectionLabel(p,'连接中');
    p.launch=terminals.find(t=>t.id===id);
    try{if(!placement?.attached)await api('start',{...dimensions(),attachOnly:c.fresh})}
    catch(e){detach(p);throw e}
    if(panes.get(id)!==p)return;
    const stop=button('结束终端…','circle-stop',async()=>{
      if(confirm('结束此终端会中断正在执行的任务。确认结束？'))await api('stop',{id});
    });
    p.actions.append(stop);
    p.clean=()=>{p.nativeView?.close();view.dispose()};
    // What was typed for the busy window stays in sight until it is used or
    // let go. It belongs to the terminal, so putting the window away keeps it.
    const aside=asides.get(id)||{typed:'',kept:[]};
    asides.set(id,aside);
    p.showKept=()=>{
      for(const bar of p.el.querySelectorAll('.mw-kept'))bar.remove();
      for(const row of aside.kept){
        const bar=node('div','mw-queue mw-kept'),line=node('div','mw-line');
        const drop=()=>{aside.kept=aside.kept.filter(x=>x!==row);p.showKept()};
        line.append(node('span','',row.words));line.title=row.words;
        bar.append(node('small','',row.unsure?'可能已发出':'没发出去'),line,
          p.ended?button('复制','copy',async()=>{await navigator.clipboard.writeText(row.words);drop()})
            :button('放进终端','square-terminal',()=>{term.paste(row.words);term.focus();drop()}),
          button('丢掉','x',drop,true));
        p.el.append(bar);
      }
      p.savedDraft=!!aside.kept.length;arrange();
    };
    // Words on their way out are only a draft again if they did not go.
    // While the box is open again, they are its own.
    const settle=()=>Promise.resolve(aside.sending).then(()=>{
      if(panes.get(id)?.queue)return;
      if(aside.typed.trim())aside.kept.push({words:aside.typed,unsure:aside.unsure});
      aside.typed='';aside.unsure=false;
      panes.get(id)?.showKept?.();
    });
    if(aside.kept.length)p.showKept();
    p.receive=chunk=>{
      if(chunk.closed)p.flushOutput?.();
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
      if(chunk.disconnected||chunk.closed)awake();
      if(chunk.disconnected){
        view.offline();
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
        view.replay(chunk,()=>{if(!p.queue)connectionLabel(p,'已连接')});
        if(text){say('到终端里粘贴，再按回车发送');text=''}
      }else if(chunk.data){
        // Output is not a state change. In particular, changing the PTY
        // geometry makes TUIs repaint the screen even while sitting idle.
        if(!p.launch?.herdr&&!view.resizing)desk.activity(p);
        view.write(chunk.data);
      }
      if(chunk.locked===false||chunk.reset&&!chunk.locked){
        if(p.queue){
          p.queue.form.remove();p.queue=null;
          connectionLabel(p,'已连接');arrange();
        }
        if(aside.typed)settle();
      }
      if(chunk.locked&&!p.queue){
        const form=node('form','mw-queue');
        const input=p.queue=node('input');
        input.placeholder='发给原窗口，排在这一轮后面';input.ariaLabel='发给原窗口';
        input.maxLength=8000;input.value=aside.typed;
        input.oninput=()=>{aside.typed=input.value;aside.unsure=false};
        const send=button('发给原窗口','arrow-up',async()=>{
          if(!aside.typed.trim()||aside.busy)return;
          send.disabled=input.readOnly=aside.busy=true;aside.unsure=false;
          try{
            // Put away and brought back, the box may hold other words by now.
            const words=aside.typed;
            const going=api('queue',{id,input:words}).then(()=>{
              if(aside.typed!==words)return;
              aside.typed='';
              const field=panes.get(id)?.queue;
              if(field)field.value='';
            });
            aside.sending=going.catch(({unsure})=>{
              if(aside.typed===words){aside.unsure=unsure;return}
              aside.kept.push({words,unsure});
              panes.get(id)?.showKept?.();
            });
            await going;
            say('已排队，回复在原窗口里看');
          }finally{send.disabled=input.readOnly=aside.busy=false}
        },true);
        send.classList.add('mw-send');
        const line=node('div','mw-line');line.append(input,send);
        form.onsubmit=e=>{e.preventDefault();send.click()};
        const retry=button('接过来','history',async()=>{
          await api('retry-lock',{id});term.focus();
        });
        retry.title='关掉原窗口后，点这里接过来';
        const fork=button('分叉','split',async()=>{
          const parent=terminals.find(t=>t.id===id)?.thread;
          if(!parent)return say('还没认出原对话，稍后再试');
          if(!confirm('从这里分叉？原对话不受影响'))return;
          fork.disabled=true;
          try{await launchCli('codex',c,parent,true)}finally{fork.disabled=false}
        });
        form.append(line,retry,fork);p.el.append(form);desk.updateAttention();
      }
      if(p.queue)connectionLabel(p,MioStatus.steps.locked);

      if(chunk.closed){
        terminalDrafts.delete(id);
        p.nativeView?.close();p.reader=p.nativeView=null;
        view.end();stop.remove();
        p.queue?.form.remove();p.queue=null;
        term.options.disableStdin=true;term.options.cursorBlink=false;term.blur();
        p.ended=true;p.el.classList.add('mw-ended');
        p.showKept();
        if(aside.typed)settle();
        connectionLabel(p,'已结束');
        const note=node('div','mw-last-frame');
        note.append(DualIcon('circle-stop',15),node('span','','终端已结束'));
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
      node('p','mb-copy','只粘贴，不会自动发送'));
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
      for(const id of asides.keys())if(!live.includes(id)&&!panes.has(id))asides.delete(id);
      countTerminals();MioShells.sync(tasks.shells||[]);
      if(board.classList.contains('mw-empty-dock'))paintEmpty();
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
      syncOutputs(0);
    }
    uncover();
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
  panel.addEventListener('click',e=>{
    const box=panel.getBoundingClientRect();
    if(e.target===panel&&(e.clientX<box.left||panel.classList.contains('mb-pop')&&(e.clientX>box.right||e.clientY<box.top||e.clientY>box.bottom)))panel.close();
  });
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
  async function mountInSplit(entry,{add=false,target,position='right',index,carry,moveExisting=false,replace=false,attached=false}={}){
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
    // Let go on a tab row, it takes the gap it was dropped into.
    else if(index!=null&&place.position==='center')place.index=index;
    if(next){
      const panel=desk.view.getPanel(c.key);
      if(!panel&&(desk.inWall()||desk.backgroundHas(next.key)))desk.mount(next,undefined,place);
      else if(anchor&&panel){
        const same=panel.group===anchor.group;
        // A centre drop moves one tab, never the other tabs in its group.
        // An explicit edge drop can split the active tab out of its own group.
        const move=place.position==='center'?replace||add&&(!same||place.index!=null):moveExisting||add&&same;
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
  const splitMime='application/x-mio-conversation',dropPreview=node('div','mio-drop-preview'),dragGhost=node('div','mio-drag-ghost');
  dropPreview.hidden=dragGhost.hidden=true;dropPreview.ariaHidden=dragGhost.ariaHidden='true';
  document.body.append(dropPreview,dragGhost);
  let draggedEntry;
  const edges=el=>{const r=el.getBoundingClientRect();return {left:r.left,top:r.top,right:r.right,bottom:r.bottom}};
  // Every drag of a conversation reads the pointer here, on the Mac and in a
  // browser alike, and MioTabDrag.zone names the place: a gap on a tab row,
  // the middle of a window, or one of its edges. Dockview draws the same
  // zones, in the same look, for a tab moved within the windows.
  function dragHit(x,y){
    const into=window.MioTalk?.threads.dropZone(x,y);
    if(into){
      const r=into.rect;
      return {...into,area:{left:r.left,top:r.top,width:r.width,height:r.height}};
    }
    if(desk.active()){
      for(const group of desk.view.groups){
        const head=group.element.querySelector('.dv-tabs-and-actions-container'),body=group.element.querySelector('.dv-content-container');
        if(!head||!body)continue;
        const tabs=[...head.querySelectorAll('.dv-tabs-container .dv-tab')].map(edges);
        const hit=MioTabDrag.zone({x,y,box:body.offsetParent&&edges(body),head:edges(head),tabs});
        if(hit)return {...hit,key:group.activePanel?.id};
      }
      return;
    }
    const panel=window.MioTalk?.ordinary()?$('.shell>.mi-room'):app;
    return panel&&!panel.hidden?MioTabDrag.zone({x,y,box:edges(panel)}):undefined;
  }
  function previewHit(hit){
    if(!hit){dropPreview.hidden=true;delete dropPreview.dataset.zone;return}
    const {area,label,line,position}=hit,zone=[hit.key,position,hit.index].join('|');
    if(dropPreview.dataset.zone===zone)return;
    const inset=line?0:4,appearing=dropPreview.hidden;
    // A new place glides from the last one. The first appears where it is.
    if(appearing)dropPreview.style.transition='none';
    dropPreview.hidden=false;dropPreview.dataset.zone=zone;
    dropPreview.dataset.label=label||'';dropPreview.dataset.position=position;
    dropPreview.toggleAttribute('data-line',!!line);
    Object.assign(dropPreview.style,{left:area.left+inset+'px',top:area.top+inset+'px',
      width:Math.max(0,area.width-inset*2)+'px',height:Math.max(0,area.height-inset*2)+'px'});
    if(appearing){void dropPreview.offsetWidth;dropPreview.style.transition=''}
  }
  // WebKit draws nothing under the pointer for this drag. Carry the face
  // and name of what is in hand, as the native drag image does elsewhere.
  function liftGhost(el){
    const face=el.querySelector('.mio-person')?.cloneNode(true);
    face?.classList.remove('mi-running','mi-marker');face?.style.setProperty('--mio-person-size','18px');
    const name=node('span','',(el.querySelector('.title,.mi-link')||el).textContent.trim().replace(/\s+/g,' ').slice(0,40));
    dragGhost.replaceChildren(...[face,name].filter(Boolean));
    dragGhost.hidden=false;
  }
  function moveGhost(x,y,hit){
    dragGhost.style.translate=Math.round(x+14)+'px '+Math.round(y+12)+'px';
    dragGhost.toggleAttribute('data-landing',!!hit);
  }
  function finishDrag(hit,entry){
    previewHit(null);dragGhost.hidden=true;draggedEntry=null;
    if(hit?.drop&&entry)return run(async()=>hit.drop(entry));
    if(hit&&entry)run(()=>openInSplit(entry,{add:true,target:hit.key,position:hit.position,index:hit.index,moveExisting:true}));
  }
  function bindDrag(el,entry){
    if(!el)return;
    const data={id:entry.id,host:entry.host,sessionId:entry.sessionId};
    // WKWebView's HTML5 drag events are unreliable for external sources.
    // Internal title/tab movement remains entirely Dockview's pointer DnD.
    if(macApp){
      el.onpointerdown=e=>{
        if(e.button!==0||e.target.closest('button,input,textarea,a'))return;
        const start={x:e.clientX,y:e.clientY,id:e.pointerId};let moved=false,lost;
        const move=event=>{
          if(event.pointerId!==start.id)return;
          // As in tab-drag.js: a release can be late, or never arrive.
          if(!(event.buttons&1)){lost||=setTimeout(end,120,new Event('blur'));return}
          clearTimeout(lost);lost=0;
          if(!moved&&Math.hypot(event.clientX-start.x,event.clientY-start.y)<8)return;
          if(!moved){root.classList.add('mio-dragging');liftGhost(el)}
          moved=true;draggedEntry=data;event.preventDefault();
          const hit=dragHit(event.clientX,event.clientY);
          previewHit(hit);moveGhost(event.clientX,event.clientY,hit);
        };
        const cancel=event=>{
          if(event.key!=='Escape'||!moved)return;
          event.preventDefault();event.stopImmediatePropagation();
          end(Object.assign(new Event('blur'),{cancelled:true}));
        };
        const end=event=>{
          if(event.type!=='blur'&&event.pointerId!==start.id)return;
          clearTimeout(lost);
          window.removeEventListener('pointermove',move,true);window.removeEventListener('pointerup',end,true);window.removeEventListener('pointercancel',end,true);
          window.removeEventListener('blur',end);window.removeEventListener('keydown',cancel,true);
          if(moved){
            event.preventDefault?.();
            root.classList.remove('mio-dragging');
            // A click follows only when the pointer comes up over the row it
            // left. Don't let the guard outlive this gesture and eat the next.
            // Escape leaves the button down; the guard waits for its release.
            const guard=click=>{click.preventDefault();click.stopImmediatePropagation()};
            const release=()=>setTimeout(()=>el.removeEventListener('click',guard,true));
            el.addEventListener('click',guard,true);
            if(event.type==='blur'&&event.cancelled)window.addEventListener('pointerup',release,{capture:true,once:true});else release();
            moved=false;
            finishDrag(event.type==='pointerup'?dragHit(event.clientX,event.clientY):null,data);
          }
        };
        window.addEventListener('pointermove',move,{capture:true,passive:false});window.addEventListener('pointerup',end,true);window.addEventListener('pointercancel',end,true);
        window.addEventListener('blur',end);window.addEventListener('keydown',cancel,true);
      };
    }else{
      el.draggable=true;
      el.ondragstart=e=>{draggedEntry=data;e.dataTransfer.setData(splitMime,JSON.stringify(data));e.dataTransfer.effectAllowed='copy'};
      el.ondragend=()=>finishDrag();
    }
  }
  // A sidebar row dragged in a browser lands by the same rule. Stop the
  // event before Dockview, so one set of zones shows, not two.
  for(const type of ['dragenter','dragover'])document.addEventListener(type,e=>{
    if(!e.dataTransfer?.types.includes(splitMime))return;
    e.stopImmediatePropagation();
    const hit=dragHit(e.clientX,e.clientY);
    previewHit(hit);
    if(hit){e.preventDefault();e.dataTransfer.dropEffect='copy'}
  },true);
  document.addEventListener('dragleave',e=>{
    if(e.dataTransfer?.types.includes(splitMime)&&!e.relatedTarget)previewHit(null);
  },true);
  document.addEventListener('drop',e=>{
    if(!e.dataTransfer?.types.includes(splitMime))return;
    e.preventDefault();e.stopImmediatePropagation();
    let entry=draggedEntry;
    try{entry||=JSON.parse(e.dataTransfer.getData(splitMime))}catch{}
    finishDrag(dragHit(e.clientX,e.clientY),entry);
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
      if(type==='codex'&&!historyThread&&!session)return say('对话还没同步好，稍后再试');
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
    return {disabled:!x.native&&(!!x.returning||MioStatus.running(x)),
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
    connectionLabel(p,MioStatus.standing(MioStatus.read(x)));
    desk.updateAttention();
  }
  return {nextStop:()=>run(nextStop),project:projectHere,hide,show,uncover,terminalAssets,ptyScreen,say,route,closeTab,stepTab,terminalAction,showCall,newConversation,countTerminals,restoreRoute,restorePanels,changed,api,syncOutputs,visit,split:openTogether,routeDialog,routeCodex,openInSplit,beside,panelState,focused:()=>desk.active()?focusKey:'',focusedCard:()=>{const p=desk.active()&&panes.get(focusKey);return p?{...p.card,kind:p.kind}:null},startTerminal,manageLogins,terminalDefaults:(type,cwd)=>windowOptions.defaults(type,cwd),bindDrag,updateDialog,identityChanged,
    rememberPage,resumePage,refreshTabs:desk.refreshTabs,
    independent:(key,host,thread)=>terminals.some(t=>t.independent&&(t.id===key||
      thread&&t.id.split(':')[1]===host&&t.thread===thread&&!t.branchOf)),
    assign:roundDesk.primary,brief:roundDesk.brief,exchanges:roundDesk.exchanges,issue:roundDesk.issue,outcome:roundDesk.outcome,prose};
})();
