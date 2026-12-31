// Dockview owns the layout. A pane owns its content and connection; moving a
// panel, stacking it or maximizing its group never creates another terminal.
// Load the native workbench extensions only when a view first needs them.
window.MioVendor=(url,feature)=>new Promise((resolve,reject)=>{
  const script=document.createElement('script');
  script.src=url;
  script.onload=resolve;script.onerror=()=>reject(Error(feature+'组件未加载'));
  document.head.append(script);
});
const dockSrc=document.currentScript.dataset.dockSrc;
window.MioWindows=function({board,dock,panes,node,button,avatar,member,unread,teams,short,labelHost,projectName,
  activate,change,reopen,openWall,close,collapse,shareSelection,sideOpen,drop,describe,switchKind,action}){
  const root=document.documentElement;
  const storage='mio.board.windows.v2',legacy='mio.board.windows.v1';
  const layoutStore=window.webkit?.messageHandlers?.mioNavigation&&!document.documentElement.hasAttribute('data-mio-child')?localStorage:sessionStorage;
  function read(key,store=layoutStore){try{return JSON.parse(store.getItem(key)||'null')}catch{return null}}
  const saved=read(storage),old=saved?null:read(legacy)||(layoutStore!==sessionStorage&&read(legacy,sessionStorage));
  const parked=new Map((saved?.parked||old?.parked||[]).map(p=>[p.key,p]));
  const layouts=[
    ['auto','自动','layout-dashboard'],
    ['vertical','竖排','rows-2'],
    ['horizontal','横排','columns-2'],
    ['tile','平铺','layout-grid'],
    ['accordion','堆叠','layers'],
    ['stack','标签页','panels-top-left']
  ];
  const controls=node('div','mw-layouts mi-popup');
  controls.popover='auto';controls.role='group';controls.ariaLabel='终端布局';
  const preset=button('排列方式','layout-grid',null,true),presetName=node('span');
  preset.onclick=null;preset.popoverTargetElement=controls;preset.classList.add('mw-preset');
  document.body.append(controls);
  const attention=button('需要我','bell',jumpAttention,true);
  attention.hidden=true;attention.classList.add('mw-attention');
  const pending=node('small');attention.append(pending);
  for(const [key,name,icon] of layouts){
    const b=button(name,icon,()=>{
      if(controls.matches(':popover-open'))controls.hidePopover();
      tile(key);
    });
    b.dataset.layout=key;b.classList.add('mi-button');
    b.append(DualIcon('check',14));controls.append(b);
  }
  const balance=button('均分','layout-grid',()=>{
    controls.hidePopover();
    equalize();
  });
  balance.classList.add('mi-button');
  controls.append(balance);
  controls.ontoggle=()=>{
    const open=controls.matches(':popover-open');
    preset.ariaExpanded=String(open);
    if(open){
      const r=preset.getBoundingClientRect();
      controls.style.top=Math.round(r.bottom+5)+'px';
      controls.style.left=Math.max(8,Math.min(innerWidth-controls.offsetWidth-8,Math.round(r.left)))+'px';
      balance.hidden=wall?.mode==='accordion'||view.groups.length<2;
      for(const b of controls.querySelectorAll('[data-layout]'))b.ariaPressed=String(wall?.mode===b.dataset.layout);
    }
  };
  function paintPreset(){
    const [key,name,icon]=layouts.find(([k])=>k===wall?.mode)||layouts[0];
    if(preset.dataset.layout===key)return;
    preset.dataset.layout=key;presetName.textContent=name;
    preset.title=preset.ariaLabel='排列方式：'+name;
    preset.replaceChildren(DualIcon(icon,15),presetName,DualIcon('chevron-down',12));
  }
  let library,view,preparing;
  let current,wall,background,serial=0,restoring=false,mutating=0,refreshFrame,travel,travelParent,travelNext;
  const tabs=new Set(),headers=new Set(),prefixes=new Set();
  const active=()=>board.classList.contains('mw-open')&&!board.hidden;
  const overlay={size:{value:50,type:'percentage'},activationSize:{value:25,type:'percentage'},smallWidthBoundary:0,smallHeightBoundary:0};
  function prepare(){
    return preparing||=MioVendor(dockSrc,'分屏').then(()=>{
      library=window['dockview-core'];
      setup();
    }).catch(error=>{preparing=null;throw error});
  }
  function setup(){
    view=library.createDockview(dock,{
      className:'mio-dockview',singleTabMode:'fullwidth',defaultRenderer:'always',defaultTabComponent:'mio-tab',
      disableFloatingGroups:true,dndStrategy:window.webkit?.messageHandlers?.mioNavigation?'pointer':'auto',
      dndEdges:overlay,dropOverlayModel:()=>overlay,getTabContextMenuItems:()=>[],
      messages:{
        panelOpened:t=>'已打开 '+t,panelClosed:t=>'已收起 '+t,groupMaximized:t=>'已放大 '+t,
        groupRestored:t=>'已还原 '+t,closeTab:t=>'关闭 '+t,closeTabPlain:()=>'关闭标签',
        moveCommitted:(s,t)=>'已移动 '+s+' 到 '+t,moveCancelled:()=>'已取消移动'
      },
      createComponent:({id})=>({get element(){return panes.get(id).el},init(){}}),
      createTabComponent:({id})=>tab(id),
      createPrefixHeaderActionComponent:group=>prefix(group),
      createRightHeaderActionComponent:group=>header(group)
    });
    view.onDidActivePanelChange(({panel})=>{
      // A hidden tab can finish resizing before it is selected.
      panes.get(panel?.id)?.fitTerminal?.();
      if(mutating||!active()||!panel)return;
      const p=panes.get(panel.id);
      if(p&&p!==current)activate(p,true);
      refresh();
    });
    view.onDidLayoutChange(({reasons})=>{
      if(wall&&!wall.building&&!mutating&&!wall.automatic&&!view.hasMaximizedGroup()&&reasons.has('structure'))measureWall();
      fit();refresh();save();
    });
    view.onDidMaximizedGroupChange(()=>{fit();refresh();save()});
    view.onDidRemovePanel(panel=>{
      // A panel can be removed and added synchronously by Dockview while moving.
      // Only our explicit close control changes the application's pane lifetime.
      if(!mutating)queueMicrotask(()=>{if(!mutating&&panes.has(panel.id)&&!view.getPanel(panel.id))close(panes.get(panel.id))});
    });
    // Internal moves do not fire onDidDrop (reserved for external data).
    view.onDidMovePanel(({panel})=>{
      if(!mutating&&active()&&panel===view.activePanel)activate(panes.get(panel.id),true);
    });
    const drag=MioTabDrag(dock,()=>view);
    view.onWillShowOverlay(e=>{
      if((e.kind==='content'||e.kind==='edge')&&drag.sorting(e.nativeEvent))e.preventDefault();
    });
    view.onWillDrop(()=>{if(wall)wall.automatic=false});
    // A conversation dragged from the sidebar never reaches Dockview. board.js
    // places it by the same zones, see MioTabDrag.zone.
  }
  dock.setAttribute('aria-label','分屏对话');
  const shell=board.parentElement,nav=shell.querySelector('.sidebar');
  const layout=dock.parentElement;
  const toolbar=board.querySelector('.mb-head');
  // Dockview includes the header in a panel's minimum height. Leave the
  // composer and transcript the same space in a split and on the wall.
  const paneHeight=260,layerHeader=38,rowHeight=paneHeight+layerHeader,splitHeight=paneHeight+52;
  // What a scrolling wall is, on the one bar that stays in place above it.
  const caption=node('span','mw-caption');
  toolbar.querySelector('.mb-fill').before(caption);
  const wideScreen=matchMedia('(min-width:981px)');
  // Keep one wheel gesture on the desk when a focused TUI slides under the
  // pointer. Capture before xterm turns the tail of that gesture into input.
  let deskWheelUntil=0;
  dock.addEventListener('pointerdown',()=>{deskWheelUntil=0},true);
  // Route a gesture once, before xterm consumes it inside the shadow root.
  // In a single row every terminal gets its own vertical wheel input.
  dock.addEventListener('wheel',e=>{
    if(!wall||view.hasMaximizedGroup()||e.ctrlKey||e.metaKey)return;
    const header=e.target===dock||e.target.closest('.dv-tabs-and-actions-container,.dv-sash');
    const across=Math.abs(e.deltaX)>Math.abs(e.deltaY);
    const horizontal=layout.scrollWidth>layout.clientWidth&&(across||e.shiftKey||header&&wall.mode==='horizontal');
    if(!horizontal){
      if(!e.deltaY||layout.scrollHeight<=layout.clientHeight)return;
      // Scrolling a neighbouring terminal does not require focusing it.
      // Only continue a gesture that began on the desk itself.
      if(!header&&(e.timeStamp>=deskWheelUntil||!e.target.closest('.mw-mount')))return;
      deskWheelUntil=e.timeStamp+200;
    }
    e.stopPropagation();
    if(!e.cancelable)return;
    e.preventDefault();
    const page=horizontal?layout.clientWidth:layout.clientHeight;
    const amount=(horizontal&&across?e.deltaX:e.deltaY)*(e.deltaMode===1?18:e.deltaMode===2?page:1);
    if(horizontal)layout.scrollLeft+=amount;else layout.scrollTop+=amount;
  },{capture:true,passive:false});

  // Keep each split large enough for its editor. Borrow the navigator's
  // space without changing its saved setting, then scroll if still needed.
  // The window has one first row. Normally the first pane's own title bar is
  // that row and carries the navigation. Only a wall that scrolls or folds
  // needs a bar that stays put, and its panes then keep compact titles.
  function deck(){
    const on=!!(wall&&active()&&!view.hasMaximizedGroup()&&
      (wall.width||wall.height||wall.mode==='accordion'&&view.groups.length>1));
    if(board.classList.contains('mw-scroll-tools')===on)return on;
    board.classList.toggle('mw-scroll-tools',on);
    // Titles change height here. Place the terminals beneath them at once.
    if(!wall?.building)view.layout(dock.clientWidth,dock.clientHeight,true);
    return on;
  }
  function fit(){
    if(!active()||board.hidden||wall?.building)return;
    deck();
    const custom=!wall||view.hasMaximizedGroup();
    const width=custom?view.minimumWidth:Math.max(view.minimumWidth,wall.width||0);
    const height=custom?view.minimumHeight:Math.max(view.minimumHeight,wall.height||0);
    // Let the right rail give space back to the actual number of columns.
    // A three-column window and a group of three tabs need different widths.
    // Horizontal terminal rows scroll by design; reserve at most two.
    const reserve=wall?Math.min(view.minimumWidth,640):width;
    const min=reserve+'px';
    if(root.style.getPropertyValue('--mw-min')!==min)root.style.setProperty('--mw-min',min);
    const tight=(!wall||!!MioSide.current())&&wideScreen.matches&&
      !shell.classList.contains('navigator-collapsed')&&reserve>shell.clientWidth-nav.offsetWidth;
    if(!tight)shell.classList.remove('mw-show-nav');
    shell.classList.toggle('mw-narrow',tight);
    dock.style.minWidth=width+'px';dock.style.minHeight=height+'px';
  }
  // WebKit can postpone the first frame even for a window it reports as
  // visible. Place only new, unpositioned panes once at startup. Dockview
  // owns all later frames and preserves the mounted terminals between tabs.
  function firstLayout(){
    if(restoring||!active()||!view.totalPanels)return;
    fit();
    view.layout(dock.clientWidth,dock.clientHeight);
    const origin=dock.getBoundingClientRect(),initial=[];
    for(const group of view.groups){
      const surface=panes.get(group.activePanel?.id)?.el.parentElement;
      if(!surface?.classList.contains('dv-render-overlay')||surface.style.left)continue;
      const box=group.element.querySelector('.dv-content-container').getBoundingClientRect();
      if(box.width&&box.height)initial.push({surface,box});
    }
    for(const {surface,box} of initial)Object.assign(surface.style,{
      left:box.left-origin.left+'px',top:box.top-origin.top+'px',
      width:box.width+'px',height:box.height+'px',visibility:''
    });
  }
  function toggleNav(){
    if(shell.classList.contains('mw-narrow'))shell.classList.toggle('mw-show-nav');
    else document.getElementById('toggle-navigator-button').click();
  }
  // If even the narrowest sidebar cannot fit, borrow the space only while choosing.
  document.addEventListener('pointerdown',e=>{
    if(shell.classList.contains('mw-show-nav')&&!nav.contains(e.target))shell.classList.remove('mw-show-nav');
  },true);
  nav.addEventListener('click',e=>{
    if(e.target.closest('.conversation-card-top'))shell.classList.remove('mw-show-nav');
  });
  shell.addEventListener('keydown',e=>{
    if(e.key==='Escape')shell.classList.remove('mw-show-nav');
  });
  function revealActive(){
    if(!active())return;
    const group=view.activePanel?.group.element;
    if(!group)return;
    if(layout.scrollWidth>layout.clientWidth||layout.scrollHeight>layout.clientHeight)
      group.scrollIntoView({block:'nearest',inline:'nearest'});
    const tabs=group.querySelector('.dv-tabs-container');
    if(tabs.scrollWidth>tabs.clientWidth)tabs.querySelector('.dv-active-tab')?.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  const fitObserver=new ResizeObserver(fit);
  fitObserver.observe(shell);fitObserver.observe(nav);
  let resizeTimer;
  new ResizeObserver(()=>{
    if(!active()||wall?.building)return;
    const currentWall=wall;
    clearTimeout(resizeTimer);
    resizeTimer=setTimeout(()=>{
      if(!active()||wall!==currentWall)return;
      // Dockview updates the group widths after this observer fires.
      // A fixed tab group still needs to move its tools and reveal its tab.
      refresh();requestAnimationFrame(revealActive);
      if(!wall||view.hasMaximizedGroup())return;
      if(!wall.automatic||wall.mode==='horizontal'||wall.mode==='vertical'){
        // A manual grid or a single row/column only changes its overflow.
        // Keep tabs, divider positions and keyboard focus where they are.
        wall.viewport=viewport();
        measureWall();
        fit();save();
      }else if(wall.mode!=='accordion'&&(wall.mode!=='stack'||view.groups.length>1)&&viewport()!==wall.viewport)tile(wall.mode);
    },125);
  }).observe(layout);
  function viewport(){
    if(wall.mode==='horizontal'||wall.mode==='vertical')return layout.clientWidth+'x'+layout.clientHeight;
    return Math.floor(layout.clientWidth/420)+'x'+Math.floor(board.clientHeight/rowHeight);
  }
  function transaction(fn){
    mutating++;
    try{return fn()}finally{mutating--}
  }
  function tab(id){
    const el=node('div','mio-dock-tab'),face=node('span','mio-dock-face'),title=node('span','mio-dock-title'),
      status=node('span','mio-dock-status'),number=node('span','mio-dock-number'),context=node('small','mio-dock-context'),unread=node('span','mio-dock-unread');
    const dismiss=button('关闭标签页','x',()=>{const p=panes.get(id);if(p)close(p)},true);
    dismiss.classList.add('mio-dock-x');dismiss.tabIndex=-1;
    // Pressing the cross must not select, drag or enlarge the tab beneath it.
    for(const type of ['pointerdown','dblclick'])dismiss.addEventListener(type,e=>e.stopPropagation());
    el.append(face,title,number,status,context,unread,dismiss);
    const widget={id,el,face,title,number,status,context,unread,dismiss};
    tabs.add(widget);
    el.onmousedown=e=>{if(e.button===1)e.preventDefault()};
    el.onauxclick=e=>{
      const p=e.button===1&&panes.get(id);
      if(p){e.preventDefault();e.stopPropagation();close(p)}
    };
    el.onclick=e=>{
      if(e.target.closest('button,input'))return;
      const p=panes.get(id);
      if(p){window.MioTalk?.threads.readHere(p.key);activate(p,true)}
    };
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
    // Keep the transcript selection until the menu has captured it.
    trigger.onmousedown=e=>{if(!getSelection().isCollapsed)e.preventDefault()};
    const body=node('div','mio-dock-menu-body');body.popover='auto';
    menu.append(trigger,body);
    const dismiss=button('收起窗口','x',()=>{const p=panes.get(group.activePanel?.id);if(p)close(p)},true);
    dismiss.classList.add('mio-dock-close');
    const side=MioSide.trigger(button('工作区侧栏','panel-right',null,true));
    el.append(toggle,MioShells.trigger(button('项目终端','panel-bottom',null,true)),side,menu,dismiss);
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
    // A narrow title bar keeps the name. What gave way to it is offered here.
    if(!widget.toggle.offsetParent&&view.groups.length>1)
      add(widget.toggle.ariaLabel,widget.toggle.ariaLabel==='还原'?'minimize-2':'maximize-2',()=>maximize(p));
    if(travel&&!travel.offsetParent&&group.element.contains(travel))for(const b of travel.querySelectorAll('button:enabled'))
      add(b.ariaLabel,b===travel.firstElementChild?'arrow-left':'arrow-right',()=>b.click());
    // Same words as the zones drawn while dragging: a tab joins this window,
    // a split goes beside it. Arranging all windows offers only what changes.
    const gap=()=>{if(body.lastChild&&!body.lastChild.classList?.contains('mio-dock-menu-sep'))body.append(node('div','mio-dock-menu-sep'))};
    add('添加为标签页…','panels-top-left',()=>sideOpen(p,'center'));
    add('在右侧分屏…','columns-2',()=>sideOpen(p,'right'));
    if(!wall&&view.totalPanels>1){
      gap();
      if(view.groups.length>1)add('全部叠成标签页','layers',()=>stack(p));
      if(view.groups.some(g=>g.panels.length>1))add('全部并排','columns-2',()=>parallel(p));
      if(view.groups.length>1)add('均分','layout-grid',equalize);
    }
    gap();
    if(MioShells.place())add('项目终端','panel-bottom',()=>MioShells.toggle());
    add(p.locked?'取消固定':'固定','pin',()=>{
      p.locked=!p.locked;
      if(wall&&(wall.mode==='stack'||wall.mode==='accordion'||wall.mode==='auto'&&wall.automatic))tile(wall.mode);
      else{save();refresh()}
    });
    add('运行情况','history',()=>action(p,'runtime',widget.menu));
    if(p.kind==='pty'?p.receive:p.card.host==='mac')
      add(p.card.host==='mac'?'项目成员':'成员往来','users',()=>action(p,'members',widget.menu));
    if(p.kind!=='pty'){
      add('改动','file-diff',()=>action(p,'changes',widget.menu));
      add('重命名','pencil-line',()=>action(p,'rename',widget.menu));
    }else add('重命名','pencil-line',()=>rename(p));
    if(p.actions?.childNodes.length){
      const extras=node('div','mio-dock-extra');
      extras.append(p.actions);body.append(extras);
    }
    const send=shareSelection(p);
    if(send)add('传递草稿到其他窗口','arrow-right',send);
  }
  function paneTitle(p,person=member(p.key)){
    const c=p.card;
    const topic=c.topic||(!c.fresh&&c.title)||person?.title;
    const title=topic&&topic!=='新对话'&&(window.MioTalk?.taskTitle(topic)||topic);
    const fallback=wall&&c.cwd?projectName(c.cwd):teams[c.type];
    return short(p.alias||person?.alias||title||fallback,60);
  }
  function setHidden(el,hidden){
    if(el.hidden!==hidden)el.hidden=hidden;
  }
  // Read receipts can update the navigator without changing the layout.
  // Refresh just the dots, including tabs whose content is hidden.
  function refreshTabs(){
    if(!active())return;
    for(const w of tabs){
      const p=panes.get(w.id);
      if(p)setHidden(w.unread,!unread(p));
    }
  }
  function paintTab(w,labels){
    const p=panes.get(w.id);if(!p)return;
    const c=p.card,person=member(p.key);
    const heading=labels?.get(p.key)||paneTitle(p,person);
    const number=labels?.numbers.get(p.key)||'';
    const topic=short(c.group?.title||person?.title||c.dialog?.title||c.topic||(!c.fresh&&c.title)||'');
    const title=[[heading,number].filter(Boolean).join(' '),topic!==heading&&topic,c.host!=='mac'&&labelHost(c.host)].filter(Boolean).join(' · ');
    const dismiss=p.kind==='pty'?'收起，保留进程':'关闭标签页';
    if(w.dismiss.title!==dismiss)w.dismiss.title=w.dismiss.ariaLabel=dismiss;
    if(w.number.textContent!==String(number))w.number.textContent=number;
    p.title=heading;
    const faceKey=[c.type,person?.id,person?.contact,person?.pinned,person?.avatar,person?.look,person?.alias].join('|');
    if(w.face.key!==faceKey){
      w.face.key=faceKey;
      w.face.replaceChildren(avatar(c.type,c.key,person));
    }
    if(w.title.textContent!==heading)w.title.textContent=heading;
    if(w.el.title!==title)w.el.title=title;
    w.el.classList.toggle('mio-dock-fixed',!!p.locked);
    const related=describe?.(p),now=reading(p),waiting=now.tone==='waiting';
    w.status.classList.toggle('mw-prompt',waiting);
    w.status.classList.toggle('mw-live',now.tone==='live');
    const tone=['waiting','failed','live'].includes(now.tone)?now.tone:'';
    if((w.el.dataset.tone||'')!==tone){if(tone)w.el.dataset.tone=tone;else delete w.el.dataset.tone}
    if(!waiting&&related?.text){
      const {id,text}=related;
      if(w.relation?.id!==id||w.relation?.text!==text){
        const link=button(text,'',()=>drop({id},p.key,'right'));
        link.classList.add('mio-dock-relation');w.status.replaceChildren(link);
        w.relation={id,text};
      }
    }else{
      const text=now.text||p.teamStatus||'';
      if(w.relation||w.status.textContent!==text)w.status.textContent=text;
      w.relation=null;
    }
    const project=projectName(c.cwd);
    const context=[(labels?.mixed||view.totalPanels===1)&&heading!==project?project:'',c.host==='mac'?'':labelHost(c.host)].filter(Boolean).join(' · ');
    if(w.context.textContent!==context)w.context.textContent=context;
    setHidden(w.unread,!unread(p));
  }
  function paintMail(w,p){
    const mail=p?.kind==='pty'&&p.mail;
    if(w.mail&&(!mail||w.mail.dataset.key!==mail.key)){
      w.mail.remove();w.mail=null;
    }
    if(!mail)return;
    if(!w.mail){
      const b=button('成员来信','',()=>{
        const next=panes.get(w.group.activePanel?.id)?.mail;
        if(next?.key===b.dataset.key)return next.open(b);
      },true);
      b.classList.add('mio-dock-mail');b.dataset.key=mail.key;b.ariaExpanded='false';
      // Reading a folded pane's mail must not activate or drag that pane,
      // or take keyboard focus away from the terminal being edited.
      for(const type of ['pointerdown','dblclick'])b.addEventListener(type,e=>e.stopPropagation());
      b.addEventListener('click',e=>{e.preventDefault();e.stopPropagation()});
      b.onmousedown=e=>{e.stopPropagation();e.preventDefault()};
      b.append(mail.face());
      (w.switcher||w.dismiss).before(b);w.mail=b;
    }
    if(w.mail.dataset.state!==mail.state)w.mail.dataset.state=mail.state;
    const title=[mail.name+'的来信',mail.summary].filter(Boolean).join(' · ');
    if(w.mail.title!==title)w.mail.title=w.mail.ariaLabel=title;
  }
  function paintHeader(w){
    const p=panes.get(w.group.activePanel?.id);
    paintMail(w,p);
    w.dismiss.disabled=!p;w.toggle.disabled=!p;
    const zoomed=p&&view.hasMaximizedGroup()&&view.getPanel(p.key)?.api.isMaximized();
    const label=zoomed?'还原':'放大';
    const dismiss=p?.kind==='pty'?'收起，保留进程':'收起窗口';
    if(w.dismiss.title!==dismiss)w.dismiss.title=w.dismiss.ariaLabel=dismiss;
    if(w.toggle.title!==label){w.toggle.title=w.toggle.ariaLabel=label;w.toggle.replaceChildren(DualIcon(zoomed?'minimize-2':'maximize-2',15))}
    const kind=p&&switchKind?.(p);
    if(w.switcher?.key!==kind?.label){w.switcher?.remove();w.switcher=null}
    if(!kind)return;
    if(!w.switcher){
      // A group reuses its header when the active tab changes.
      const b=button(kind.label,kind.icon,()=>{
        const active=panes.get(w.group.activePanel?.id),now=active&&switchKind(active);
        if(now?.label===b.key&&!now.disabled)return now.run();
      });
      b.classList.add('mio-dock-switch');b.ariaLabel=kind.label;
      b.key=kind.label;b.dataset.to=kind.icon==='square-terminal'?'terminal':'chat';
      w.dismiss.before(b);w.switcher=b;
    }
    const hint=kind.disabled?kind.reason||'这一轮结束后可以切换':'切换到'+kind.label;
    if(w.switcher.disabled!==!!kind.disabled)w.switcher.disabled=!!kind.disabled;
    if(w.switcher.title!==hint)w.switcher.title=hint;
  }
  function returnTravel(){
    if(travel&&travelParent){travelParent.insertBefore(travel,travelNext?.parentNode===travelParent?travelNext:null);travel=null;travelParent=null}
  }
  function refresh(){
    if(!view||refreshFrame)return;
    refreshFrame=requestAnimationFrame(()=>{
      refreshFrame=0;
      const shown=view.panels.map(panel=>panes.get(panel.id)).filter(Boolean);
      if(shown.length&&wall&&!wall.building&&!view.hasMaximizedGroup()){
        if(wall.mode==='accordion'&&(!wall.automatic||view.groups.length!==shown.length))return tile(wall.mode);
        if(wall.automatic&&(wall.order.length!==shown.length||wall.mode==='auto'&&wall.empty!==emptyKeys(shown)))return tile(wall.mode);
      }
      const separate=deck();
      let first,box;
      if(active()&&!separate)for(const w of prefixes){
        const r=w.group.element.getBoundingClientRect();
        if(r.width&&(!box||(Math.abs(r.top-box.top)>4?r.top<box.top:r.left<box.left))){
          first=w;box=r;
        }
      }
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
      setHidden(preset,!wall||shown.length<2);
      if(wall)paintPreset();
      const n=waitingKeys().size;
      setHidden(attention,!n);
      if(n&&pending.textContent!==String(n)){
        pending.textContent=n;attention.ariaLabel=attention.title='需要我 · '+n+' 个窗口，跳到'+(n>1?'下一个':'')+'原窗口';
      }
      for(const p of panes.values())syncPainting(p);
      for(const w of tabs)paintTab(w,labels);
      for(const w of headers)paintHeader(w);
      for(const w of prefixes)setHidden(w.el,w!==first);
      dock.toggleAttribute('data-solo',view.groups.length<2);
      if(separate){
        const text='终端 '+shown.length;
        if(caption.textContent!==text)caption.textContent=text;
        returnTravel();
        if(preset.parentElement!==toolbar)toolbar.querySelector('.mb-fill').before(preset);
      }else if(first){
        if(!travel){
          travel=board.querySelector('.mb-head .mio-travel');
          if(travel){travelParent=travel.parentNode;travelNext=travel.nextSibling}
        }
        if(travel&&travel.parentNode!==first.el)first.el.append(travel);
        if(preset.parentNode!==first.el||preset.nextSibling)first.el.append(preset);
      }else returnTravel();
    });
  }
  function direction(position){return library.positionToDirection(position||'right')}
  function positionFor(key,position,index){
    const reference=view.getPanel(key)||view.activePanel;
    if(reference)return {referencePanel:reference,direction:direction(position),index};
  }
  // Only launchCli supplies a fresh route without a previous start time.
  // A reattached PTY may have an unsent draft even at Herdr turn zero.
  function watchInput(p){
    if(!p.term||p.launch)return;
    p.untouched=true;
    const listener=p.term.onData(data=>{
      // As in live-rounds.input, replies and pointer reports aren't edits.
      if(/^(?:\x1b\[(?:[?>\d;:]*[cRnIO]|\??\d+;\d+\$y|<\d+;\d+;\d+[Mm])|\x1bP[01]\$r[^\x1b]*\x1b\\|\x1b\][^\x07\x1b]{1,100}(?:\x07|\x1b\\))+$/.test(data))return;
      p.untouched=false;listener.dispose();refresh();
    });
  }
  function emptyTerminal(p){
    const t=p.launch;
    if(!p.untouched||!p.receive||p.ended||!t)return false;
    if(t.disconnected||t.thread||t.branchOf||t.previous||p.queue||p.savedDraft||p.card.topic||p.card.origin||
       p.alias||window.MioTalk?.person(p.key)?.pinned||p.stage||
       t.herdr?.turn>0||t.herdr?.state==='working'||describe?.(p))p.untouched=false;
    return p.untouched&&!p.locked&&t.fresh===true&&t.herdr?.state==='idle'&&t.herdr.turn===0&&!needsAttention(p);
  }
  const emptyKeys=all=>all.filter(emptyTerminal).map(p=>p.key).sort().join('\n');
  function add(p,restore,placement){
    if(p.kind==='pty'&&!restore&&p.card.fresh&&p.card.route!=null&&!p.card.started)
      queueMicrotask(()=>watchInput(p));
    const history=restore&&restore.number?restore:parked.get(p.key)||restore;
    parked.delete(p.key);
    p.returnKey||=history?.returnKey;
    Object.assign(p,{used:history?.used||0,locked:!!(history?.locked??history?.fixed),alias:history?.alias||''});
    serial=Math.max(serial,p.used);
    p.el.classList.add('mio-dock-content');
    watched.set(p.el,p);visibility.observe(p.el);
    // Attaching every PTY to a temporary split would resize the old grid
    // once per terminal. finishWall mounts them together in their final cells.
    if(wall?.building&&restore){p.title=paneTitle(p);return}
    const slot=history?.slot;
    const seat=slot&&view.getPanel(slot.key)?slot:p.returnKey&&{position:'center'};
    mount(p,restore,placement||(!wall&&seat));
    name(p);
    if(!restoring&&!restore)focus(p,false);
    refresh();save();
  }
  function mount(p,restore,desired){
    if(wall&&!wall.building&&desired&&wall.mode!=='accordion')wall.automatic=false;
    transaction(()=>view.addPanel({id:p.key,component:'mio-content',tabComponent:'mio-tab',
      title:p.card.title||teams[p.card.type],renderer:'always',minimumWidth:200,minimumHeight:wall?rowHeight:splitHeight,
      position:positionFor(desired?.key||current?.key,desired?.position||'right',desired?.index),inactive:!!restore}));
  }
  function name(p){
    p.title=paneTitle(p);
    view.getPanel(p.key)?.api.setTitle(p.title);refresh();
  }
  function focus(p,scroll){
    if(!panes.has(p.key))return;
    if(wall&&!view.getPanel(p.key))mount(p);
    if(!view.getPanel(p.key))return;
    current=p;p.used=++serial;
    if(!active())visible(true);
    if(view.activePanel?.id!==p.key)transaction(()=>view.getPanel(p.key).api.setActive());
    if(wall?.mode==='accordion'&&!wall.building)expandLayer();
    for(const q of panes.values())q.el.classList.toggle('mw-focus',q===p);
    markRead(p);refresh();save();
    if(scroll)requestAnimationFrame(revealActive);
  }
  function visible(open){
    if(!open)root.style.removeProperty('--mw-min');
    board.classList.toggle('mw-open',open);
    if(!open){preset.hidden=true;returnTravel();refresh()}
    change(open);
    if(open)requestAnimationFrame(()=>{fit();view.layout(dock.clientWidth,dock.clientHeight);revealActive();refresh()});
  }
  function enter(){visible(true)}
  function leave(){visible(false);save()}
  function suspend(){
    root.style.removeProperty('--mw-min');
    preset.hidden=true;refresh();
    board.classList.remove('mw-open');returnTravel();save();
  }
  // Through the tabs of this group, or from pane to pane when each stands alone.
  function step(by){
    const here=view?.activePanel;
    if(!here)return;
    const list=here.group.panels.length>1?here.group.panels:view.groups.flatMap(g=>g.panels);
    if(list.length>1)return panes.get(list[(list.indexOf(here)+by+list.length)%list.length].id);
  }
  function maximize(p){
    const panel=view.getPanel(p.key);if(!panel)return;
    if(wall?.mode==='accordion'&&current!==p)activate(p,true);
    if(view.hasMaximizedGroup())view.exitMaximizedGroup();else view.maximizeGroup(panel);
    refresh();
  }
  function rename(p){
    // The Mac app has no text prompt. Edit the title where it is.
    const w=[...tabs].find(t=>t.id===p.key);
    if(!w||w.el.querySelector('input'))return;
    const field=node('input','mio-dock-rename');
    field.value=p.title;field.ariaLabel='名称';field.maxLength=60;
    let settled=false;
    const finish=keep=>{
      if(settled)return;
      settled=true;
      const value=field.value.trim();
      field.remove();w.title.hidden=false;
      if(keep&&value&&value!==p.title){p.alias=short(value,60);name(p);save()}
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
    const target=view.getPanel(p.key);if(!target)return;
    if(view.hasMaximizedGroup())view.exitMaximizedGroup();
    transaction(()=>{for(const panel of [...view.panels])if(panel!==target&&panel.group!==target.group)panel.api.moveTo({group:target.group,position:'center',skipSetActive:true})});
    activate(p,true);
  }
  function parallel(p){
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
    equalize();activate(p,true);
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
  function shared(p){return !!(wall?.normal.panels[p.key]||background?.panels[p.key])}
  function remove(p,park,{keepSplit=false}={}){
    const panel=view.getPanel(p.key);
    if(park){
      const sibling=p.returnKey&&!wall&&panel?.group.panels.find(tab=>tab!==panel);
      const slot=sibling?{key:sibling.id,position:'center',index:panel.group.panels.indexOf(panel)}:undefined;
      parked.set(p.key,{key:p.key,number:p.number,alias:p.alias,locked:p.locked,returnKey:p.returnKey,slot});
    }
    if(!shared(p)){
      visibility.unobserve(p.el);watched.delete(p.el);
    }
    transaction(()=>{if(panel)view.removePanel(panel)});
    if(current===p){
      current=panes.get(view.activePanel?.id);
      if(current&&wall&&!wall.building&&!keepSplit&&active())activate(current,true);
    }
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
  // Dockview lists panels by group, interleaving the original sequence
  // after an automatic layout has put overflow into tabs.
  function ordered(keys,order){
    const live=new Set(keys);
    return [...order.filter(k=>live.delete(k)),...live];
  }
  function wallKeys(){
    const keys=view.panels.map(p=>p.id);
    return wall.automatic?ordered(keys,wall.order):keys;
  }
  function saveLayout(key,value){
    const data=JSON.stringify(value);
    if(layoutStore.getItem(key)!==data)layoutStore.setItem(key,data);
  }
  function save(){
    if(!view||restoring||mutating||dock.classList.contains('mw-resizing'))return;
    if(wall){
      if(!wall.building){
        const {mode,width,height,automatic,viewport,empty}=wall;
        const items=wallKeys().map(id=>panes.get(id)).filter(p=>p?.kind==='pty')
          .map(({key,number,alias,locked})=>({key,number,alias,locked}));
        saveLayout(wallKey,{mode,width,height,automatic,viewport,empty,items,layout:view.toJSON()});
      }
      return;
    }
    if(background||!restoredOnce&&!panes.size&&wanted.length)return;
    const items=[...panes.values()].filter(p=>!p.ended&&view.getPanel(p.key)).map(p=>({key:p.key,kind:p.kind,fixed:p.locked,alias:p.alias,number:p.number,returnKey:p.returnKey}));
    saveLayout(storage,{items,parked:[...parked.values()],layout:view.toJSON(),key:current?.key});
  }
  function sizeWall(columns,count){
    // This toolbar only exists for overflowing grids. Measure against
    // the board to avoid making its height part of the overflow decision.
    const width=layout.clientWidth,height=board.clientHeight;
    const available=width-Math.min(160,width*.2);
    const columnWidth=available/Math.max(1,Math.floor(available/320));
    wall.width=wall.mode==='horizontal'&&columns*320>width?Math.round(columns*Math.max(320,columnWidth)):0;
    wall.height=wall.mode!=='accordion'&&count>1&&count*rowHeight>height?count*rowHeight:0;
  }
  // After a manual move use the actual rows and columns, including nested
  // splits. Keep the user's divider positions and tab groups intact.
  function measureWall(){
    const {grid}=view.toJSON();
    function span(n,vertical){
      if(n.type==='leaf')return [1,1];
      let across=0,along=0;
      for(const child of n.data){
        const [w,h]=span(child,!vertical);
        across=Math.max(across,vertical?w:h);along+=vertical?h:w;
      }
      return vertical?[across,along]:[along,across];
    }
    sizeWall(...span(grid.root,grid.orientation==='VERTICAL'));
  }
  function expandLayer(){
    if(view.hasMaximizedGroup())return;
    const groups=view.groups;
    if(current&&!current.locked)wall.expanded=current.key;
    if(!view.getPanel(wall.expanded)||panes.get(wall.expanded)?.locked)
      wall.expanded=groups.find(g=>!panes.get(g.activePanel?.id)?.locked)?.activePanel?.id;
    for(const group of groups){
      const id=group.activePanel?.id;
      const p=panes.get(id);if(!p)continue;
      const open=id===wall.expanded||p.locked;
      if(group.element.dataset.expanded===String(open))continue;
      group.element.dataset.expanded=String(open);
      p.el.parentElement.inert=!open;
      group.api.setConstraints(open?{minimumHeight:rowHeight,maximumHeight:Number.MAX_SAFE_INTEGER}:
        {minimumHeight:layerHeader,maximumHeight:layerHeader});
    }
    fit();
    current?.fitTerminal?.();
  }
  function tiled(keys){
    const mode=wall.mode,vertical=mode==='vertical'||mode==='accordion',horizontal=mode==='horizontal';
    wall.automatic=true;wall.viewport=viewport();wall.order=keys;
    const width=layout.clientWidth,height=board.clientHeight;
    const maxCols=vertical?1:horizontal?keys.length:Math.max(1,Math.floor(width/420));
    const rows=Math.max(1,Math.floor(height/rowHeight));
    const all=keys.map(k=>panes.get(k));
    const empty=mode==='auto'?all.filter(emptyTerminal):[];
    wall.empty=empty.map(p=>p.key).sort().join('\n');
    const fixed=all.filter(p=>p.locked),free=all.filter(p=>!p.locked&&!empty.includes(p));
    const budget=mode==='stack'?1:mode==='auto'?maxCols*rows-fixed.length:free.length;
    const slots=Math.min(free.length,Math.max(1,budget));
    const stacks=Array.from({length:slots},()=>[]);
    free.forEach((p,i)=>stacks[i%slots].push(p));
    const groups=mode==='accordion'?all.map(p=>[p]):[...fixed.map(p=>[p]),...stacks];
    if(empty.length){
      // Never cover a pinned pane. Keep the focused prompt visible beside
      // useful work when the grid has space for it.
      if(!stacks.length||empty.includes(current)&&slots<budget)groups.push([]);
      groups.at(-1).push(...empty);
    }
    const columns=Math.ceil(groups.length/Math.ceil(groups.length/maxCols));
    const count=Math.ceil(groups.length/columns);
    sizeWall(columns,count);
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
          title:p.title,minimumWidth:200,minimumHeight:rowHeight};
        return {type:'leaf',size:Math.round(w/row.length),data:{id,views:members.map(p=>p.key),activeView:top.key}};
      });
      // Dockview keeps an empty branch when its only leaf is closed or
      // moved. A single cell is itself a row, and a single row is the root.
      if(count===1)lines.push(...cells);
      else{
        const line=row.length===1?cells[0]:{type:'branch',data:cells};
        line.size=Math.round(h/count);lines.push(line);
      }
    }
    return {panels,grid:{height:h,width:w,orientation:count===1?'HORIZONTAL':'VERTICAL',
      root:{type:'branch',size:count===1?h:w,data:lines}},activeGroup};
  }
  function swapLayout(data){
    // Mutating guards group disposal, which otherwise means the user
    // closed the panel. Components are owned by their pane, not this grid.
    transaction(()=>{
      for(const surface of dock.querySelectorAll('.dv-render-overlay[inert]'))surface.inert=false;
      if(data&&Object.keys(data.panels).length)view.fromJSON(data,{reuseExistingPanels:true});
      else view.clear();
    });
    current=panes.get(view.activePanel?.id);
    if(!dock.classList.contains('mw-resizing')){fit();view.layout(dock.clientWidth,dock.clientHeight)}
    refresh();
  }
  function tile(mode){
    if(!wall||!view.totalPanels)return;
    const keys=wallKeys();
    wall.mode=mode;
    const focused=current,previous=document.activeElement;
    dock.classList.add('mw-resizing');
    try{swapLayout(tiled(keys))}finally{settleLayout()}
    // Automatic tiling may run while the user is typing in the sidebar.
    // Reclaim the keyboard only for a pane that already owned it.
    if(focused&&(focused.el.contains(previous)||previous===preset||controls.contains(previous)))activate(focused,true);
    else requestAnimationFrame(revealActive);
    save();
  }
  function settleLayout(){
    if(wall?.mode==='accordion')expandLayer();
    fit();view.layout(dock.clientWidth,dock.clientHeight);
    finishResize();
  }
  function finishResize(){
    dock.classList.remove('mw-resizing');
    for(const group of view.groups)if(group.element.dataset.expanded!=='false')
      panes.get(group.activePanel?.id)?.fitTerminal?.();
    window.dispatchEvent(new Event('resize'));
  }
  // A conversation outside the current split borrows the grid without
  // adding a terminal tab to an unrelated group.
  function isolate(){
    background=view.toJSON();
    swapLayout(null);
  }
  function restoreBackground(){
    if(!background)return;
    swapLayout(background);
    for(const p of [...panes.values()])if(!background.panels[p.key])close(p,{keepSplit:true,batch:true});
    background=null;
  }
  function startWall(){
    const offsets=new Map(),positions=new Map();
    for(const {el,reader} of panes.values()){
      // A newly released editor has not painted its preview yet.
      if(reader?.resumeAt)positions.set(reader,reader.resumeAt);
      for(const scroller of el.querySelectorAll('.mi-log,.mw-watch'))offsets.set(scroller,scroller.scrollTop);
    }
    const last=read(wallKey);
    wall={normal:view.toJSON(),current,offsets,positions,building:true,last,automatic:true,order:[],
      mode:last?.mode||old?.layout||'tile',scroll:[layout.scrollLeft,layout.scrollTop]};
    dock.classList.add('mw-resizing');
    layout.scrollTo(0,0);
    return new Map((last?.items||old?.items||[]).map(x=>[x.key,x]));
  }
  function finishWall(keys){
    const last=wall.last,prior=last?.layout;
    wall.order=ordered(keys,(last?.items||[]).map(p=>p.key));
    keys=wall.order;
    // Keep the dividers and tab order of a hand-arranged wall when its
    // terminal list changes. New attachments share the last surviving cell.
    if(prior&&!last.automatic&&keys.some(k=>prior.panels[k])){
      let tail,activeGroup;
      function keep(n){
        if(n.type==='branch'){
          n.data=n.data.filter(keep);
          if(!n.data.length)return false;
          if(n!==prior.grid.root&&n.data.length===1&&n.data[0].type==='leaf')
            Object.assign(n,{type:'leaf',data:n.data[0].data});
          return true;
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
      for(const k of keys)if(last.mode==='auto'&&!prior.panels[k]){
        prior.panels[k]={id:k,contentComponent:'mio-content',renderer:'always',title:panes.get(k).title};
        tail.views.push(k);
      }
    }
    const reuse=prior&&(!last.automatic||last.viewport===viewport()&&
      !prior.grid.root.data.some(n=>n.type==='branch'&&n.data.length<2)&&
      (last.mode!=='auto'||last.empty===emptyKeys(keys.map(k=>panes.get(k)))))&&
      Object.keys(prior.panels).length===keys.length&&keys.every(k=>prior.panels[k]);
    if(reuse){
      // Saved grids also contain the old panel minimum, even after a
      // divider was moved. Keep the divider sizes wherever they still fit.
      for(const panel of Object.values(prior.panels))panel.minimumHeight=rowHeight;
      Object.assign(wall,{width:last.width,height:last.height,automatic:last.automatic,viewport:last.viewport,empty:last.empty});
    }
    swapLayout(keys.length?(reuse?prior:tiled(keys)):null);
    wall.building=false;
    if(reuse&&!wall.automatic)measureWall();
    settleLayout();save();
    return current;
  }
  function endWall(){
    const {normal,current:previous,offsets,positions,scroll}=wall;
    save();wall.building=true;dock.classList.add('mw-resizing');
    const extra=[...panes.values()].filter(p=>!shared(p));
    for(const p of extra)if(p.reading)p.nativeView.setVisible(false);
    swapLayout(normal);
    // Only the wall's extra attachments are released. The relay keeps
    // their PTYs, including work that was submitted while the wall was open.
    for(const p of extra)close(p,{keepSplit:true,batch:true});
    wall=null;current=previous;
    preset.hidden=true;attention.hidden=true;
    settleLayout();layout.scrollTo(...scroll);
    for(const [el,top] of offsets)el.scrollTop=top;
    for(const [reader,position] of positions)reader.resumeAt=position;
    return previous;
  }
  const wanted=saved?.items||old?.items||[];
  function hasSaved(key){return !!view?.getPanel(key)||!restoredOnce&&wanted.some(p=>p.key===key)}
  function savedTerminal(key){
    if(!restoredOnce){
      const item=wanted.find(p=>p.returnKey===key);
      if(item)return item.key;
    }
    for(const item of parked.values())if(item.returnKey===key)return item.key;
  }
  let restoredOnce=false;
  async function restore(live,attach,terminals){
    if(restoredOnce||panes.size)return;
    restoredOnce=true;restoring=true;
    const before=new Map(terminals.filter(t=>t.previous).map(t=>[t.previous,t.id]));
    const mapped=new Map();
    try{
      for(const item of wanted){
        const key=live.includes(item.key)?item.key:before.get(item.key)||item.key;
        // A missing PTY is retained only if its host really is disconnected.
        await attach({...item,key,offline:!live.includes(key)});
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
    }finally{restoring=false;firstLayout();refresh();save()}
  }
  // A tiled pane can be mounted yet entirely below the fold. Track visibility
  // once per layout change, without measuring the DOM on every output chunk.
  const watched=new WeakMap();
  // Dockview keeps inactive tabs mounted with their original dimensions.
  // An intersection alone cannot tell a hidden tab from a visible split.
  function syncPainting(p){
    const panel=view.getPanel(p.key);
    if(p.terminalMount)setHidden(p.terminalMount,!panel?.api.isVisible);
    const shown=active()&&!document.hidden&&p.intersecting!==false&&!!panel?.api.isVisible&&panel.group.element.dataset.expanded!=='false';
    if(p.painting===shown)return;
    p.painting=shown;
    p.onPaint?.(shown);
    if(p.reading)p.nativeView.setVisible(shown);
    if(p.kind==='chat')p.reader?.setPainting(shown);
    if(shown){
      p.flushOutput?.();
      p.room?.resumePaint();
    }
  }
  const visibleFraction=0.5;
  const visibility=new IntersectionObserver(entries=>{
    for(const entry of entries){
      const p=watched.get(entry.target);
      if(!p)continue;
      p.intersecting=entry.isIntersecting;
      syncPainting(p);
      p.inView=entry.intersectionRatio>=visibleFraction;
      markRead(p);
    }
  },{root:layout,threshold:[0,visibleFraction]});
  function readable(p){
    const panel=view.getPanel(p.key);
    return p.inView&&panel?.api.isVisible&&panel.group.element.dataset.expanded!=='false'&&active()&&!document.hidden;
  }
  MioWindows.readable=key=>panes.has(key)&&readable(panes.get(key));
  function markRead(p){
    if(!readable(p))return;
    MioStops.look(p.key);
    if(!p.unread)return;
    p.unread=false;refresh();
  }
  document.addEventListener('visibilitychange',()=>{
    for(const p of panes.values()){syncPainting(p);markRead(p)}
  });
  function activity(p){
    if(p.unread||readable(p))return;
    p.unread=true;refresh();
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
  // The tab, the bell and the flow chart all ask here.
  function reading(p){
    if(p?.kind!=='pty')return p?.info||{tone:'',text:''};
    return MioStatus.terminal({info:p.info,herdr:p.launch?.herdr,stage:p.stage,
      reachable:p.receive&&!p.ended&&!p.queue&&!p.launch?.disconnected&&!root.classList.contains('mio-reconnecting')});
  }
  const needsAttention=p=>reading(p).tone==='waiting';
  function reconcile(live,terminals){for(const key of parked.keys())if(!live.includes(key))parked.delete(key);refresh()}
  function move(key,target,position,index){
    const panel=view.getPanel(key),other=view.getPanel(target)||view.activePanel;
    if(!panel||!other||panel===other&&index==null&&(position==='center'||panel.group.panels.length===1))return false;
    // A gap on its own tab row is counted with the tab still in it.
    if(index!=null&&position==='center'&&panel.group===other.group){
      const from=panel.group.panels.indexOf(panel);
      if(from<index)index--;
      if(from===index)return false;
    }
    if(wall)wall.automatic=false;
    transaction(()=>panel.api.moveTo({group:other.group,position,index}));
    return true;
  }
  // The native sash drives sizing. PTY resize observers defer all fits until
  // the pointer is released, so terminal output is never repeatedly reflowed.
  dock.addEventListener('pointerdown',e=>{
    if(e.button!==0||!e.target.closest('.dv-sash')||wall?.mode==='accordion')return;
    if(wall)wall.automatic=false;
    window.getSelection?.()?.removeAllRanges?.();
    dock.classList.add('mw-resizing');
    root.classList.add('mio-sash-resizing');
    const blockSelect=ev=>ev.preventDefault();
    document.addEventListener('selectstart',blockSelect,true);
    const events=['pointerup','pointercancel','blur'];
    const end=()=>{
      for(const type of events)window.removeEventListener(type,end,type!=='blur');
      document.removeEventListener('selectstart',blockSelect,true);
      root.classList.remove('mio-sash-resizing');
      finishResize();save();
    };
    for(const type of events)window.addEventListener(type,end,type!=='blur');
  },true);
  return {active,step,enter,add,remove,mount,focus,leave,suspend,restore,firstLayout,startWall,finishWall,endWall,
    isolate,restoreBackground,backgroundHas:key=>!!background?.panels[key],
    inWall:()=>!!wall,get building(){return !!wall?.building},shared,activity,save,reconcile,parked,name,reading,needsAttention,
    controls,preset,attention,jumpAttention,toggleNav,updateAttention:refresh,hasSaved,savedTerminal,move,prepare,get view(){return view},current:()=>current,refresh,refreshTabs};
};
