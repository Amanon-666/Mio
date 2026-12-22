// Dockview owns the layout. A pane owns its content and connection; moving a
// panel, stacking it or maximizing its group never creates another terminal.
window.MioWindows=function({board,rail,bar,mode,dock,panes,node,button,avatar,teams,short,labelHost,projectName,
  activate,change,reopen,openWall,openSearch,close,collapse,sideOpen,drop,describe,switchKind,action}){
  const root=document.documentElement;
  const storage='mio.board.windows.v2',legacy='mio.board.windows.v1';
  const layoutStore=window.webkit?.messageHandlers?.mioNavigation?localStorage:sessionStorage;
  function read(key,store=layoutStore){try{return JSON.parse(store.getItem(key)||'null')}catch{return null}}
  const saved=read(storage),old=saved?null:read(legacy)||(layoutStore!==sessionStorage&&read(legacy,sessionStorage));
  const parked=new Map((saved?.parked||old?.parked||[]).map(p=>[p.key,p]));
  const shelf=node('details','mw-shelf');shelf.hidden=true;
  const layouts=[
    ['auto','自动','layout-dashboard','按可用空间平铺，放不下的窗口叠成标签'],
    ['vertical','竖排','rows-2','单列显示全部窗口，沿窗口边缘或标题栏上下滚动'],
    ['horizontal','横排','columns-2','左右滑动、Shift + 滚轮，或在标题栏滚动浏览所有窗口'],
    ['tile','平铺','layout-grid','展开全部窗口，向下滚动查看更多'],
    ['stack','堆叠','layers','用标签轮换窗口，锁定的窗口单独保留']
  ];
  const controls=node('div','mw-layouts mi-popup');
  controls.popover='auto';controls.role='group';controls.ariaLabel='终端布局';
  const preset=button('排列方式','layout-grid',null,true),presetName=node('span');
  preset.onclick=null;preset.popoverTargetElement=controls;preset.classList.add('mw-preset');
  document.body.append(controls);
  const attention=button('需要我','bell',jumpAttention,true);
  attention.hidden=true;attention.classList.add('mw-attention');
  const pending=node('small');attention.append(pending);
  for(const [key,name,icon,help] of layouts){
    const b=button(name,icon,()=>{
      if(controls.matches(':popover-open'))controls.hidePopover();
      tile(key);
    });
    b.title=help;b.dataset.layout=key;b.classList.add('mi-button');
    b.append(DualIcon('check',14));controls.append(b);
  }
  controls.ontoggle=()=>{
    const open=controls.matches(':popover-open');
    preset.ariaExpanded=String(open);
    if(open){
      const r=preset.getBoundingClientRect();
      controls.style.top=Math.round(r.bottom+5)+'px';
      controls.style.left=Math.max(8,Math.min(innerWidth-controls.offsetWidth-8,Math.round(r.left)))+'px';
      for(const b of controls.children)b.ariaPressed=String(wall?.mode===b.dataset.layout);
    }
  };
  function paintPreset(){
    const [key,name,icon,help]=layouts.find(([k])=>k===wall?.mode)||layouts[0];
    if(preset.dataset.layout===key)return;
    preset.dataset.layout=key;presetName.textContent=name;
    preset.title='排列方式：'+name+'。'+help;preset.ariaLabel='排列方式：'+name;
    preset.replaceChildren(DualIcon(icon,15),presetName,DualIcon('chevron-down',12));
  }
  const library=window['dockview-core'];
  let current,wall,serial=0,restoring=false,mutating=0,placement,refreshFrame,travel,travelParent,travelNext;
  const tabs=new Set(),headers=new Set(),prefixes=new Set();
  const active=()=>board.classList.contains('mw-open')&&!board.hidden;
  const mime='application/x-mio-conversation';
  const overlay={size:{value:50,type:'percentage'},activationSize:{value:25,type:'percentage'},smallWidthBoundary:0,smallHeightBoundary:0};
  const view=library.createDockview(dock,{
    className:'mio-dockview',singleTabMode:'fullwidth',defaultRenderer:'always',defaultTabComponent:'mio-tab',
    disableFloatingGroups:true,dndStrategy:window.webkit?.messageHandlers?.mioNavigation?'pointer':'auto',
    dndEdges:overlay,dropOverlayModel:()=>overlay,getTabContextMenuItems:()=>[],
    messages:{
      panelOpened:t=>'已打开 '+t,panelClosed:t=>'已关闭 '+t,groupMaximized:t=>'已放大 '+t,
      groupRestored:t=>'已还原 '+t,closeTab:t=>'关闭 '+t,closeTabPlain:()=>'关闭标签',
      moveCommitted:(s,t)=>'已移动 '+s+' 到 '+t,moveCancelled:()=>'已取消移动'
    },
    createComponent:({id})=>({get element(){return panes.get(id).el},init(){}}),
    createTabComponent:({id})=>tab(id),
    createPrefixHeaderActionComponent:group=>prefix(group),
    createRightHeaderActionComponent:group=>header(group)
  });
  dock.setAttribute('aria-label','分屏对话');
  const shell=board.parentElement,nav=shell.querySelector('.sidebar');
  const layout=dock.parentElement;
  // Keep one wheel gesture on the desk when a focused TUI slides under the
  // pointer. Capture before xterm turns the tail of that gesture into input.
  let deskWheelUntil=0;
  dock.addEventListener('pointerdown',()=>{deskWheelUntil=0},true);
  // xterm consumes wheel events inside the shadow root. Let horizontal
  // trackpad gestures scroll the dock, leaving vertical input to the CLI.
  dock.addEventListener('wheel',e=>{
    if(!wall||view.hasMaximizedGroup()||e.ctrlKey||e.metaKey||layout.scrollWidth<=layout.clientWidth)return;
    if(Math.abs(e.deltaX)>Math.abs(e.deltaY)){
      e.stopPropagation();
      return;
    }
    if(!e.deltaY||(!e.shiftKey&&!e.target.closest('.dv-tabs-and-actions-container,.dv-sash')&&e.target!==dock))return;
    e.stopPropagation();
    if(!e.cancelable)return;
    e.preventDefault();
    layout.scrollLeft+=e.deltaY*(e.deltaMode===1?18:e.deltaMode===2?layout.clientWidth:1);
  },{capture:true,passive:false});
  dock.addEventListener('wheel',e=>{
    if(!wall||view.hasMaximizedGroup()||layout.scrollHeight<=layout.clientHeight||panes.size<2)return;
    const terminal=e.target.matches('.mw-mount');
    // A non-cancelable wheel can already have scrolled a header out from
    // under the pointer before the browser delivers it to the new target.
    if(terminal&&e.cancelable&&!e.ctrlKey&&!e.metaKey&&
       e.timeStamp>=deskWheelUntil&&e.target.matches(':focus-within'))return;
    if(e.deltaY)deskWheelUntil=e.timeStamp+200;
    if(terminal)e.stopPropagation();
  },{capture:true,passive:true});

  // Keep each split large enough for its editor. Borrow the navigator's
  // space without changing its saved setting, then scroll if still needed.
  function fit(){
    if(!active()||board.hidden||wall?.building)return;
    const custom=!wall||view.hasMaximizedGroup();
    const width=custom?view.minimumWidth:Math.max(view.minimumWidth,wall.width||0);
    const height=custom?view.minimumHeight:Math.max(view.minimumHeight,wall.height||0);
    const tight=!wall&&matchMedia('(min-width:981px)').matches&&!shell.classList.contains('navigator-collapsed')&&width>shell.clientWidth-nav.offsetWidth;
    if(!tight)shell.classList.remove('mw-show-nav');
    shell.classList.toggle('mw-narrow',tight);
    dock.style.minWidth=width+'px';dock.style.minHeight=height+'px';
  }
  function toggleNav(){
    if(shell.classList.contains('mw-narrow'))shell.classList.toggle('mw-show-nav');
    else document.getElementById('toggle-navigator-button').click();
  }
  function revealActive(){
    if(active()&&(layout.scrollWidth>layout.clientWidth||layout.scrollHeight>layout.clientHeight))
      view.activePanel?.group.element.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  const fitObserver=new ResizeObserver(fit);
  fitObserver.observe(shell);fitObserver.observe(nav);
  let resizeTimer;
  new ResizeObserver(()=>{
    revealActive();
    if(!wall||wall.building||!wall.automatic||view.hasMaximizedGroup())return;
    const currentWall=wall;
    clearTimeout(resizeTimer);
    resizeTimer=setTimeout(()=>{
      if(wall===currentWall&&wall.automatic&&!view.hasMaximizedGroup()&&viewport()!==wall.viewport)tile(wall.mode);
    },125);
  }).observe(layout);
  function viewport(){
    return Math.floor(layout.clientWidth/420)+'x'+Math.floor(layout.clientHeight/260);
  }
  function transaction(fn){
    mutating++;
    try{return fn()}finally{mutating--}
  }
  function tab(id){
    const el=node('div','mio-dock-tab'),face=node('span','mio-dock-face'),title=node('span','mio-dock-title'),
      status=node('span','mio-dock-status'),number=node('span','mio-dock-number'),context=node('small','mio-dock-context'),unread=node('span','mio-dock-unread');
    el.append(face,title,number,status,context,unread);
    const widget={id,el,face,title,number,status,context,unread};
    tabs.add(widget);
    el.ondblclick=e=>{e.stopPropagation();const p=panes.get(id);if(p)maximize(p)};
    return {element:el,init(){paintTab(widget)},dispose(){tabs.delete(widget)}};
  }
  function prefix(group){
    const el=node('div','mio-dock-prefix');
    const toggle=button('切换侧栏','panel-left',toggleNav,true);
    el.append(toggle);
    const widget={group,el};prefixes.add(widget);
    return {element:el,init(){refresh()},dispose(){prefixes.delete(widget);returnTravel()}};
  }
  function header(group){
    const el=node('div','mio-dock-controls');
    const toggle=button('放大','maximize-2',()=>{const p=panes.get(group.activePanel?.id);if(p)maximize(p)},true);
    const menu=node('details','mio-dock-menu'),trigger=node('summary','');
    trigger.title=trigger.ariaLabel='更多操作';trigger.append(DualIcon('ellipsis',16));
    const body=node('div','mio-dock-menu-body');body.popover='auto';
    menu.append(trigger,body);
    const dismiss=button('收起窗口','x',()=>{const p=panes.get(group.activePanel?.id);if(p)close(p)},true);
    dismiss.classList.add('mio-dock-close');
    el.append(toggle,menu,dismiss);
    const widget={group,el,toggle,menu,body,dismiss};headers.add(widget);
    menu.ontoggle=()=>{
      if(menu.open){
        paintMenu(widget);
        const r=trigger.getBoundingClientRect();
        Object.assign(body.style,{margin:'0',inset:'auto',top:Math.round(r.bottom+3)+'px',left:Math.max(4,Math.min(innerWidth-175,r.right-170))+'px'});
        if(!body.matches(':popover-open'))body.showPopover();
      }else if(body.matches(':popover-open'))body.hidePopover();
    };
    body.ontoggle=()=>{if(!body.matches(':popover-open'))menu.open=false};
    return {element:el,init(){refresh()},dispose(){headers.delete(widget)}};
  }
  function paintMenu(widget){
    const {group,menu,body}=widget,p=panes.get(group.activePanel?.id);
    if(!p)return;
    const add=(text,icon,fn)=>{
      const b=button(text,icon,()=>{menu.open=false;return fn()});
      body.append(b);
    };
    body.replaceChildren();
    add('在旁边打开','columns-2',()=>sideOpen(p));
    add(p.locked?'取消固定':'固定','pin',()=>{p.locked=!p.locked;save();refresh()});
    if(wall)add('平铺终端','layout-grid',()=>tile('tile'));
    add('均分','layout-grid',equalize);
    add('叠成标签','layers',()=>stack(p));
    add('全部并排','columns-2',()=>parallel(p));
    add('运行情况','history',()=>action(p,'runtime',widget.menu));
    if(p.kind==='pty'?p.receive:p.card.host==='mac')
      add(p.card.host==='mac'?'项目成员':'成员往来','users',()=>action(p,'members',widget.menu));
    if(p.kind!=='pty'){
      add('改动','code-xml',()=>action(p,'changes',widget.menu));
      add('重命名','pencil-line',()=>action(p,'rename',widget.menu));
    }else add('重命名','pencil-line',()=>rename(p));
    if(p.actions?.childNodes.length){
      const extras=node('div','mio-dock-extra');
      extras.append(p.actions);body.append(extras);
    }
    if(p.send&&!p.send.hidden)body.append(p.send);
  }
  function paneTitle(p){
    const c=p.card,person=window.MioTalk?.person(c.dialog?.id||p.key);
    const topic=c.topic||(!c.fresh&&c.title)||person?.title;
    const title=topic&&topic!=='新对话'&&(window.MioTalk?.taskTitle(topic)||topic);
    const fallback=wall&&c.cwd?projectName(c.cwd):teams[c.type];
    return short(p.alias||person?.alias||title||fallback,60);
  }
  function paintTab(w,labels){
    const p=panes.get(w.id);if(!p)return;
    const c=p.card,person=window.MioTalk?.person(c.dialog?.id||p.key);
    const heading=labels?.get(p.key)||paneTitle(p);
    const number=labels?.numbers.get(p.key)||'';
    const title=[[heading,number].filter(Boolean).join(' '),teams[c.type],c.cwd,labelHost(c.host)].filter(Boolean).join(' · ');
    if(w.number.textContent!==String(number))w.number.textContent=number;
    p.title.textContent=heading;p.label.textContent=heading;
    if(p.title.title!==title)p.title.title=title;
    if(w.face.key!==[c.type,c.key,person?.avatar,person?.alias].join('|')){
      w.face.key=[c.type,c.key,person?.avatar,person?.alias].join('|');
      w.face.replaceChildren(avatar(c.type,c.key));
    }
    if(w.title.textContent!==heading)w.title.textContent=heading;
    w.el.title=title;w.el.classList.toggle('mio-dock-fixed',!!p.locked);
    const related=describe?.(p),waiting=needsAttention(p);
    w.status.classList.toggle('mw-prompt',waiting);
    w.status.classList.toggle('mw-live',!waiting&&p.launch?.herdr?.state==='working');
    w.status.replaceChildren();
    const herdr=p.launch?.herdr;
    const signal=({working:'运行中',done:'完成',error:'未完成'})[herdr?.state];
    if(waiting)w.status.textContent=({approval:'待授权',login:'待登录',menu:'待选择'})[p.row.dataset.stage]||
      ({permission:'待授权',auth:'待登录',question:'等你回答'})[herdr?.kind]||'等你';
    else if(related?.text){
      const link=button(related.text,'',()=>drop({id:related.id},p.key,'right'));
      link.classList.add('mio-dock-relation');w.status.append(link);
    }else{
      const state=p.info.hasAttribute('data-connected')?'':p.info.textContent;
      w.status.textContent=(state&&state!=='有输出'?state:signal||p.teamStatus?.textContent||(!herdr&&state))||'';
    }
    const project=projectName(c.cwd);
    w.context.textContent=[labels?.mixed&&heading!==project?project:'',c.host==='mac'?'':labelHost(c.host)].filter(Boolean).join(' · ');
    w.unread.hidden=!(person?.unread||c.unread||p.row.classList.contains('mw-unread'));
  }
  function paintHeader(w){
    const p=panes.get(w.group.activePanel?.id);
    w.dismiss.disabled=!p;w.toggle.disabled=!p;
    const zoomed=p&&view.hasMaximizedGroup()&&view.getPanel(p.key)?.api.isMaximized();
    const label=zoomed?'还原':'放大';
    w.dismiss.title=w.dismiss.ariaLabel=p?.kind==='pty'?'收起，保留进程':'收起窗口';
    if(w.toggle.title!==label){w.toggle.title=w.toggle.ariaLabel=label;w.toggle.replaceChildren(DualIcon(zoomed?'minimize-2':'maximize-2',15))}
    const kind=p&&!wall&&switchKind?.(p);
    if(w.switcher?.key===kind?.label){if(w.switcher){w.switcher.disabled=!!kind.disabled;w.switcher.title=kind.disabled?'这一轮结束后可以切换':'切换到'+kind.label}return}
    w.switcher?.remove();w.switcher=null;
    if(kind){
      const b=button(kind.label,kind.icon,kind.run);
      b.classList.add('mio-dock-switch');b.ariaLabel=kind.label;
      b.title=kind.disabled?'这一轮结束后可以切换':'切换到'+kind.label;b.key=kind.label;b.disabled=!!kind.disabled;
      w.dismiss.before(b);w.switcher=b;
    }
  }
  function returnTravel(){
    if(travel&&travelParent){travelParent.insertBefore(travel,travelNext?.parentNode===travelParent?travelNext:null);travel=null;travelParent=null}
  }
  function refresh(){
    if(refreshFrame)return;
    refreshFrame=requestAnimationFrame(()=>{
      refreshFrame=0;
      const shown=view.panels.map(panel=>panes.get(panel.id)).filter(Boolean);
      if(shown.length&&wall?.automatic&&wall.mode==='auto'&&!wall.building&&!view.hasMaximizedGroup()&&
         wall.empty!==emptyKeys(shown))return tile('auto');
      const labels=new Map(),counts=new Map();
      for(const p of shown){
        const text=paneTitle(p);
        labels.set(p.key,text);counts.set(text,(counts.get(text)||0)+1);
      }
      // Keep the number apart from the name. It is what tells two alike
      // windows apart, so it must survive when the name is cut short.
      labels.numbers=new Map();
      for(const p of shown)if(counts.get(labels.get(p.key))>1)labels.numbers.set(p.key,p.number);
      labels.mixed=new Set(shown.map(q=>projectName(q.card.cwd))).size>1;
      preset.hidden=!wall||shown.length<2;
      if(wall)paintPreset();
      const n=waitingKeys().size;
      attention.hidden=!n;
      if(n){
        pending.textContent=n;attention.ariaLabel=attention.title='需要我 · '+n+' 个窗口，跳到'+(n>1?'下一个':'')+'原窗口';
      }
      for(const w of tabs)paintTab(w,labels);
      for(const w of headers)paintHeader(w);
      const groups=[...prefixes].filter(w=>w.group.element.getBoundingClientRect().width>0);
      groups.sort((a,b)=>{const x=a.group.element.getBoundingClientRect(),y=b.group.element.getBoundingClientRect();return Math.abs(x.top-y.top)>4?x.top-y.top:x.left-y.left});
      for(const w of prefixes)w.el.hidden=w!==groups[0];
      if(active()&&groups[0]){
        if(!travel){
          travel=board.querySelector('.mb-head .mio-travel');
          if(travel){travelParent=travel.parentNode;travelNext=travel.nextSibling}
        }
        if(travel&&travel.parentNode!==groups[0].el)groups[0].el.append(travel);
        if(preset.parentNode!==groups[0].el||preset.nextSibling)groups[0].el.append(preset);
      }else returnTravel();
    });
  }
  function direction(position){return library.positionToDirection(position||'right')}
  function positionFor(key,position){
    const reference=view.getPanel(key)||view.activePanel;
    if(reference)return {referencePanel:reference,direction:direction(position)};
  }
  function setPlacement(key,position){placement={key,position}}
  // Only launchCli supplies a fresh route without a previous start time.
  // A reattached PTY may have an unsent draft even at Herdr turn zero.
  function watchInput(p){
    if(!p.term||p.launch)return;
    p.untouched=true;
    const listener=p.term.onData(data=>{
      // As in live-rounds.input, ignore xterm's own terminal replies.
      if(/^(?:\x1b\[(?:[?>\d;:]*[cRnIO]|\??\d+;\d+\$y)|\x1bP[01]\$r[^\x1b]*\x1b\\|\x1b\][^\x07\x1b]{1,100}(?:\x07|\x1b\\))+$/.test(data))return;
      p.untouched=false;listener.dispose();refresh();
    });
  }
  function emptyTerminal(p){
    const t=p.launch;
    if(!p.untouched||!p.receive||p.ended||!t)return false;
    if(t.disconnected||t.thread||t.branchOf||t.previous||p.queue||p.savedDraft||p.card.topic||p.card.origin||
       p.alias||window.MioTalk?.person(p.key)?.pinned||p.row.dataset.stage||
       t.herdr?.turn>0||t.herdr?.state==='working'||describe?.(p))p.untouched=false;
    return p.untouched&&!p.locked&&t.fresh===true&&t.herdr?.state==='idle'&&t.herdr.turn===0&&!needsAttention(p);
  }
  const emptyKeys=all=>all.filter(emptyTerminal).map(p=>p.key).sort().join('\n');
  function add(p,head,title,restore){
    if(p.kind==='pty'&&!restore&&p.card.fresh&&p.card.route!=null&&!p.card.started)
      queueMicrotask(()=>watchInput(p));
    const history=restore&&restore.number?restore:parked.get(p.key)||restore;
    parked.delete(p.key);
    Object.assign(p,{title,used:history?.used||0,locked:!!(history?.locked??history?.fixed),alias:history?.alias||''});
    serial=Math.max(serial,p.used);
    // Legacy callers expect these row references for team badges, but the
    // normal conversation sidebar is the only visible navigator.
    p.row=node('div','mw-entry');p.row.dataset.key=p.key;
    const details=node('span','mw-details');p.label=node('b');p.context=node('small');
    details.append(p.label,p.context);p.row.append(details);
    p.head=head;head.remove();
    p.el.classList.add('mio-dock-content');
    const observer=new MutationObserver(refresh);observer.observe(p.info,{childList:true,subtree:true,characterData:true});
    p.dockObserver=observer;
    watched.set(p.el,p);visibility.observe(p.el);
    mount(p,restore);
    name(p);
    if(!restoring&&!restore)focus(p,false);
    refresh();save();
  }
  function mount(p,restore){
    const desired=placement;placement=null;
    transaction(()=>view.addPanel({id:p.key,component:'mio-content',tabComponent:'mio-tab',
      title:p.card.title||teams[p.card.type],renderer:'always',minimumWidth:300,minimumHeight:150,
      position:positionFor(desired?.key||current?.key,desired?.position||'right'),inactive:!!restore}));
  }
  function name(p){
    if(!p?.title)return;
    const text=paneTitle(p);
    p.title.textContent=text;p.label.textContent=text;
    view.getPanel(p.key)?.api.setTitle(text);refresh();
  }
  function focus(p,scroll){
    if(!panes.has(p.key))return;
    if(wall&&!view.getPanel(p.key))mount(p);
    if(!view.getPanel(p.key))return;
    current=p;p.used=++serial;
    if(!active())visible(true);
    transaction(()=>view.getPanel(p.key).api.setActive());
    for(const q of panes.values())q.el.classList.toggle('mw-focus',q===p);
    p.row.classList.remove('mw-unread');refresh();save();
    requestAnimationFrame(revealActive);
  }
  function visible(open){
    board.classList.toggle('mw-open',open);
    root.classList.toggle('mw-working',open&&panes.size>0);
    if(!open){preset.hidden=true;returnTravel();refresh()}
    change(open);
    if(open)requestAnimationFrame(()=>{fit();view.layout(dock.clientWidth,dock.clientHeight);revealActive();refresh()});
  }
  function enter(){visible(true)}
  function leave(){visible(false);save()}
  function suspend(){
    preset.hidden=true;refresh();
    board.classList.remove('mw-open');root.classList.remove('mw-working');returnTravel();save();
  }
  view.onDidActivePanelChange(({panel})=>{
    if(mutating||!active()||!panel)return;
    const p=panes.get(panel.id);
    if(p&&p!==current)activate(p,true);
    refresh();
  });
  view.onDidLayoutChange(()=>{fit();refresh();save()});
  view.onDidMaximizedGroupChange(()=>{fit();refresh();save()});
  view.onDidRemovePanel(panel=>{
    // A panel can be removed and added synchronously by Dockview while moving.
    // Only our explicit close control changes the application's pane lifetime.
    if(!mutating)queueMicrotask(()=>{if(!mutating&&panes.has(panel.id)&&!view.getPanel(panel.id))close(panes.get(panel.id))});
  });
  function maximize(p){
    const panel=view.getPanel(p.key);if(!panel)return;
    if(view.hasMaximizedGroup())view.exitMaximizedGroup();else view.maximizeGroup(panel);
    refresh();
  }
  function rename(p){
    // The Mac app has no text prompt. Edit the title where it is.
    const w=[...tabs].find(t=>t.id===p.key);
    if(!w||w.el.querySelector('input'))return;
    const field=node('input','mio-dock-rename');
    field.value=p.alias||p.title.textContent;field.ariaLabel='名称';field.maxLength=60;
    let settled=false;
    const finish=keep=>{
      if(settled)return;
      settled=true;
      const value=field.value.trim();
      field.remove();w.title.hidden=false;
      if(keep&&value&&value!==p.title.textContent){p.alias=short(value,60);name(p);save()}
    };
    field.onkeydown=e=>{
      e.stopPropagation();
      if(e.isComposing)return;
      if(e.key==='Enter'){e.preventDefault();finish(true)}
      if(e.key==='Escape'){e.preventDefault();finish(false)}
    };
    field.onblur=()=>finish(true);
    for(const type of ['pointerdown','mousedown','dblclick'])field.addEventListener(type,e=>e.stopPropagation());
    w.title.hidden=true;w.title.after(field);
    requestAnimationFrame(()=>{field.focus();field.select()});
  }
  function stack(p){
    if(wall){wall.mode='stack';wall.width=wall.height=0;wall.automatic=false}
    const target=view.getPanel(p.key);if(!target)return;
    if(view.hasMaximizedGroup())view.exitMaximizedGroup();
    transaction(()=>{for(const panel of [...view.panels])if(panel!==target&&panel.group!==target.group)panel.api.moveTo({group:target.group,position:'center',skipSetActive:true})});
    focus(p,true);
  }
  function parallel(p){
    if(wall)return tile('horizontal');
    if(view.hasMaximizedGroup())view.exitMaximizedGroup();
    const panels=[...view.panels];if(panels.length<2)return;
    transaction(()=>{
      // Collect into one group, then split the existing panels out. No
      // renderer is replaced, including the terminal in an inactive tab.
      const first=panels[0];
      for(const panel of panels.slice(1))if(panel.group!==first.group)panel.api.moveTo({group:first.group,position:'center',skipSetActive:true});
      let last=first;
      for(const panel of panels.slice(1)){panel.api.moveTo({group:last.group,position:'right',skipSetActive:true});last=panel}
    });
    equalize();focus(p,true);
  }
  function equalize(){
    const groups=view.groups;
    if(groups.length<2)return;
    const rects=groups.map(g=>({g,rect:g.element.getBoundingClientRect()}));
    for(const {g,rect} of rects){
      const peers=rects.filter(r=>Math.abs(r.rect.top-rect.top)<4&&Math.abs(r.rect.bottom-rect.bottom)<4);
      if(peers.length>1)g.api.setSize({width:Math.floor(peers.reduce((n,r)=>n+r.rect.width,0)/peers.length)});
      const vertical=rects.filter(r=>Math.abs(r.rect.left-rect.left)<4&&Math.abs(r.rect.right-rect.right)<4);
      if(vertical.length>1)g.api.setSize({height:Math.floor(vertical.reduce((n,r)=>n+r.rect.height,0)/vertical.length)});
    }
    save();
  }
  function remove(p,park,{keepSplit=false}={}){
    if(park)parked.set(p.key,{key:p.key,number:p.number,alias:p.alias,locked:p.locked,label:p.title?.textContent});
    const panel=view.getPanel(p.key);
    if(wall?.normal.panels[p.key]&&panel){
      transaction(()=>view.removePanel(panel));
      current=panes.get(view.activePanel?.id);
      refresh();save();return;
    }
    p.dockObserver?.disconnect();visibility.unobserve(p.el);watched.delete(p.el);
    transaction(()=>{if(panel)view.removePanel(panel)});
    if(current===p)current=panes.get(view.activePanel?.id);
    if(current&&!keepSplit&&active()&&!wall){
      if(view.totalPanels===1&&['dialog','chat'].includes(current.kind)){
        collapse(current);return;
      }
      activate(current,true);
    }else if(!view.totalPanels&&!keepSplit&&active()&&!wall)collapse(null);
    refresh();save();
  }
  // Both layouts borrow the live panels. Switching never launches a CLI
  // or replaces a pane's xterm, draft, transcript or process.
  const wallKey='mio.terminals.v1';
  function save(){
    if(restoring||mutating||dock.classList.contains('mw-resizing'))return;
    if(wall){
      if(!wall.building){
        const {mode,width,height,automatic,viewport,empty}=wall;
        const items=view.panels.map(({id})=>panes.get(id)).filter(p=>p?.kind==='pty')
          .map(({key,number,alias,locked})=>({key,number,alias,locked}));
        layoutStore.setItem(wallKey,JSON.stringify({mode,width,height,automatic,viewport,empty,items,layout:view.toJSON()}));
      }
      return;
    }
    if(!restoredOnce&&!panes.size&&wanted.length)return;
    const items=[...panes.values()].filter(p=>!p.ended&&view.getPanel(p.key)).map(p=>({key:p.key,kind:p.kind,fixed:p.locked,alias:p.alias,number:p.number}));
    layoutStore.setItem(storage,JSON.stringify({items,parked:[...parked.values()],layout:view.toJSON(),key:current?.key}));
  }
  // The original window presets only choose an initial arrangement.
  // Dockview owns the resulting panes, dividers, tabs and free dragging.
  function tiled(keys){
    const mode=wall.mode,vertical=mode==='vertical',horizontal=mode==='horizontal';
    wall.automatic=mode==='auto'||mode==='tile';wall.viewport=viewport();
    const width=layout.clientWidth,height=layout.clientHeight;
    const maxCols=vertical?1:horizontal?keys.length:Math.max(1,Math.floor(width/420));
    const rows=Math.max(1,Math.floor(height/260));
    const all=keys.map(k=>panes.get(k));
    const empty=mode==='auto'?all.filter(emptyTerminal):[];
    wall.empty=empty.map(p=>p.key).sort().join('\n');
    const fixed=all.filter(p=>p.locked),free=all.filter(p=>!p.locked&&!empty.includes(p));
    const budget=mode==='stack'?1:mode==='auto'?maxCols*rows-fixed.length:free.length;
    const slots=Math.min(free.length,Math.max(1,budget));
    const stacks=Array.from({length:slots},()=>[]);
    free.forEach((p,i)=>stacks[i%slots].push(p));
    const groups=[...fixed.map(p=>[p]),...stacks];
    if(empty.length){
      // Never cover a pinned pane. Keep the focused prompt visible beside
      // useful work when the grid has space for it.
      if(!stacks.length||empty.includes(current)&&slots<budget)groups.push([]);
      groups.at(-1).push(...empty);
    }
    const columns=Math.ceil(groups.length/Math.ceil(groups.length/maxCols));
    const count=Math.ceil(groups.length/columns);
    const rowHeight=vertical?Math.max(280,Math.round(height*(width<600?.69:.65))):260;
    const preview=Math.min(160,width*.2);
    const horizontalSize=(width-preview)/Math.max(1,Math.floor((width-preview)/380));
    wall.width=horizontal&&columns*380>width?Math.round(columns*Math.max(320,horizontalSize)):0;
    wall.height=count>1&&count*rowHeight>height?count*rowHeight:0;
    const w=wall.width||width,h=wall.height||height;
    const panels={},lines=[];
    let activeGroup;
    for(let i=0;i<groups.length;i+=columns){
      const row=groups.slice(i,i+columns);
      const cells=row.map(members=>{
        const id='terminal-'+members[0].number;
        const top=members.includes(current)?current:members.reduce((a,b)=>empty.includes(b)||a.used>=b.used?a:b);
        if(!activeGroup||top===current)activeGroup=id;
        for(const p of members)panels[p.key]={id:p.key,contentComponent:'mio-content',renderer:'always',
          title:p.title.textContent,minimumWidth:320,minimumHeight:180};
        return {type:'leaf',size:Math.round(w/row.length),data:{id,views:members.map(p=>p.key),activeView:top.key}};
      });
      lines.push({type:'branch',size:Math.round(h/count),data:cells});
    }
    return {panels,grid:{height:h,width:w,orientation:'VERTICAL',root:{type:'branch',size:w,data:lines}},activeGroup};
  }
  function swapLayout(data){
    // Mutating guards group disposal, which otherwise means the user
    // closed the panel. Components are owned by their pane, not this grid.
    transaction(()=>{
      if(data&&Object.keys(data.panels).length)view.fromJSON(data);
      else view.clear();
    });
    current=panes.get(view.activePanel?.id);
    fit();view.layout(dock.clientWidth,dock.clientHeight);refresh();
  }
  function tile(mode){
    const keys=view.panels.map(p=>p.id);
    if(!wall||!keys.length)return;
    wall.mode=mode;
    const focused=current;
    dock.classList.add('mw-resizing');
    try{swapLayout(tiled(keys))}finally{settleLayout()}
    if(focused)activate(focused,true);
    save();
  }
  function settleLayout(){
    dock.classList.remove('mw-resizing');
    fit();view.layout(dock.clientWidth,dock.clientHeight);
    window.dispatchEvent(new Event('resize'));
  }
  function startWall(){
    const offsets=new Map();
    for(const {el} of panes.values())for(const scroller of el.querySelectorAll('.mi-log,.mw-chat-log,#session-log'))
      offsets.set(scroller,scroller.scrollTop);
    const last=read(wallKey);
    wall={normal:view.toJSON(),current,offsets,building:true,last,
      mode:last?.mode||old?.layout||'tile',scroll:[layout.scrollLeft,layout.scrollTop]};
    dock.classList.add('mw-resizing');
    layout.scrollTo(0,0);
    return new Map((last?.items||old?.items||[]).map(x=>[x.key,x]));
  }
  function finishWall(keys){
    const last=wall.last,prior=last?.layout;
    // Keep the dividers and tab order of a hand-arranged wall when its
    // terminal list changes. New attachments share the last surviving cell.
    if(prior&&!last.automatic&&last.mode==='auto'&&keys.some(k=>prior.panels[k])){
      let tail,activeGroup;
      function keep(n){
        if(n.type==='branch'){
          n.data=n.data.filter(keep);
          return n.data.length>0;
        }
        const group=n.data;
        group.views=group.views.filter(k=>keys.includes(k));
        if(!group.views.length)return false;
        if(!group.views.includes(group.activeView))group.activeView=group.views[0];
        if(group.id===prior.activeGroup)activeGroup=group.id;
        tail=group;
        return true;
      }
      keep(prior.grid.root);
      prior.activeGroup=activeGroup||tail.id;
      for(const k of Object.keys(prior.panels))if(!keys.includes(k))delete prior.panels[k];
      for(const k of keys)if(!prior.panels[k]){
        prior.panels[k]={id:k,contentComponent:'mio-content',renderer:'always',title:panes.get(k).title.textContent};
        tail.views.push(k);
      }
    }
    const reuse=prior&&(!last.automatic||last.viewport===viewport()&&
      (last.mode!=='auto'||last.empty===emptyKeys(keys.map(k=>panes.get(k)))))&&
      Object.keys(prior.panels).length===keys.length&&keys.every(k=>prior.panels[k]);
    if(reuse)Object.assign(wall,{width:last.width,height:last.height,automatic:last.automatic,viewport:last.viewport,empty:last.empty});
    swapLayout(keys.length?(reuse?prior:tiled(keys)):null);
    wall.building=false;
    settleLayout();save();
    return current;
  }
  function endWall(){
    const {normal,current:previous,offsets,scroll}=wall;
    save();wall.building=true;dock.classList.add('mw-resizing');
    swapLayout(normal);
    // Only the wall's extra attachments are released. The relay keeps
    // their PTYs, including work that was submitted while the wall was open.
    for(const p of [...panes.values()])if(!normal.panels[p.key])close(p,{keepSplit:true});
    wall=null;current=previous;
    preset.hidden=true;attention.hidden=true;
    settleLayout();layout.scrollTo(...scroll);
    for(const [el,top] of offsets)el.scrollTop=top;
    return previous;
  }
  const wanted=saved?.items||old?.items||[];
  function hasSaved(key){return !!view.getPanel(key)||!restoredOnce&&wanted.some(p=>p.key===key)}
  let restoredOnce=false;
  async function restore(live,attach,terminals,group,hasDialog){
    if(restoredOnce||panes.size)return;
    restoredOnce=true;restoring=true;
    const before=new Map(terminals.filter(t=>t.previous).map(t=>[t.previous,t.id]));
    const mapped=new Map();
    try{
      for(const item of wanted){
        const key=live.includes(item.key)?item.key:before.get(item.key)||item.key;
        // A missing PTY is retained only if its host really is disconnected.
        await attach({...item,key,offline:!live.includes(key)&&!hasDialog(key)});
        if(view.getPanel(key))mapped.set(item.key,key);
      }
      if(saved?.layout&&mapped.size){
        const data=JSON.parse(JSON.stringify(saved.layout));
        const panels={};
        for(const [from,to] of mapped){
          if(!data.panels[from])continue;
          panels[to]={...data.panels[from],id:to,renderer:'always',params:undefined};
        }
        function prune(n){
          if(n.type==='branch'){n.data=n.data.map(prune).filter(Boolean);return n.data.length?n:null}
          const views=n.data.views.map(k=>mapped.get(k)).filter(k=>panels[k]);
          if(!views.length)return null;
          n.data.views=views;n.data.activeView=mapped.get(n.data.activeView)||views[0];return n;
        }
        const tree=prune(data.grid.root);
        if(tree&&Object.keys(panels).length===view.totalPanels){
          data.grid.root=tree;data.panels=panels;
          delete data.floatingGroups;delete data.popoutGroups;delete data.edgeGroups;
          try{transaction(()=>view.fromJSON(data,{reuseExistingPanels:true}))}catch{
            transaction(()=>{view.clear();for(const p of panes.values())view.addPanel({id:p.key,component:'mio-content',tabComponent:'mio-tab',renderer:'always',position:positionFor(view.activePanel?.id,'right')})});
          }
        }
      }
      const p=panes.get(mapped.get(saved?.key||old?.key))||panes.get(view.activePanel?.id)||panes.values().next().value;
      if(p)await activate(p,true);
    }finally{restoring=false;refresh();save()}
  }
  // A tiled pane can be mounted yet entirely below the fold. Track visibility
  // once per layout change, without measuring the DOM on every output chunk.
  const watched=new WeakMap();
  const visibleFraction=0.5;
  const visibility=new IntersectionObserver(entries=>{
    for(const entry of entries){
      const p=watched.get(entry.target);
      if(!p)continue;
      p.inView=entry.intersectionRatio>=visibleFraction;
      markRead(p);
    }
  },{root:layout,threshold:[0,visibleFraction]});
  function readable(p){
    return p.inView&&view.getPanel(p.key)?.api.isVisible&&active()&&!document.hidden;
  }
  MioWindows.readable=key=>panes.has(key)&&readable(panes.get(key));
  function markRead(p){
    if(!readable(p)||!p.row.classList.contains('mw-unread'))return;
    p.row.classList.remove('mw-unread');refresh();
  }
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden||!active()||board.hidden)return;
    for(const p of panes.values())if(!p.el.hidden)markRead(p);
  });
  function activity(p){
    if(readable(p)||p.row.classList.contains('mw-unread'))return;
    p.row.classList.add('mw-unread');refresh();
  }
  function waitingKeys(){
    const keys=new Set();
    if(active())for(const panel of view.panels)if(needsAttention(panes.get(panel.id)))keys.add(panel.id);
    if(!root.classList.contains('mio-reconnecting'))
      for(const key of window.MioTalk?.waitingTerminals()||[])keys.add(key);
    return keys;
  }
  async function jumpAttention(){
    const waiting=[...waitingKeys()];
    if(!waiting.length)return;
    const key=waiting[(waiting.indexOf(current?.key)+1)%waiting.length];
    if(!active()||!view.getPanel(key))await openWall();
    if(!panes.has(key)&&waitingKeys().has(key))await reopen(key);
    const p=panes.get(key);
    if(p){await activate(p,true);p.term?.scrollToBottom()}
  }
  function needsAttention(p){
    if(p?.kind==='dialog')return !!p.room?.selected()?.pending;
    return p?.kind==='pty'&&!!p.receive&&!p.ended&&!p.queue&&!p.launch?.disconnected&&
      !root.classList.contains('mio-reconnecting')&&(p.launch?.herdr?.state==='blocked'||
        ['approval','login','menu'].includes(p.row.dataset.stage));
  }
  function reconcile(live,terminals){for(const key of parked.keys())if(!live.includes(key))parked.delete(key);refresh()}
  function move(key,target,position){
    if(wall)wall.automatic=false;
    const panel=view.getPanel(key),other=view.getPanel(target)||view.activePanel;
    if(!panel||!other||panel===other)return false;
    transaction(()=>panel.api.moveTo({group:other.group,position}));
    focus(panes.get(key),true);return true;
  }
  view.onUnhandledDragOver(e=>{
    if(e.nativeEvent.dataTransfer?.types.includes(mime))e.accept();
  });
  view.onDidDrop(e=>{
    if(wall)wall.automatic=false;
    const raw=e.nativeEvent.dataTransfer?.getData(mime);
    if(!raw)return;
    try{drop(JSON.parse(raw),e.group?.activePanel?.id,e.position,true)}catch{}
  });
  // The native sash drives sizing. PTY resize observers defer all fits until
  // the pointer is released, so terminal output is never repeatedly reflowed.
  dock.addEventListener('pointerdown',e=>{
    if(!e.target.closest('.dv-sash'))return;
    if(wall)wall.automatic=false;
    dock.classList.add('mw-resizing');
    const end=()=>{window.removeEventListener('pointerup',end,true);window.removeEventListener('pointercancel',end,true);dock.classList.remove('mw-resizing');window.dispatchEvent(new Event('resize'));save()};
    window.addEventListener('pointerup',end,{once:true,capture:true});
    window.addEventListener('pointercancel',end,{once:true,capture:true});
  },true);
  return {active,enter,add,remove,mount,focus,leave,suspend,restore,startWall,finishWall,endWall,
    inWall:()=>!!wall,shared:p=>!!wall?.normal.panels[p.key],activity,save,reveal:refresh,shelf,reconcile,parked,name,needsAttention,
    controls,preset,attention,jumpAttention,updateAttention:refresh,find:openSearch,hasSaved,setPlacement,move,view,current:()=>current,refresh};
};
