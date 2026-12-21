// Each pane owns its terminal for its entire lifetime. Layout changes only
// toggle visibility and grid placement; an inactive tab still receives output.
window.MioWindows = function({board,rail,bar,mode,dock,panes,node,button,avatar,teams,short,labelHost,projectName,activate,back,change,reopen,openSearch}) {
  const root=document.documentElement;
  const storage='mio.board.windows.v1';
  const saved=JSON.parse(sessionStorage.getItem(storage)||'null');
  const splits=saved?.splits||{};
  const parked=new Map((saved?.parked||[]).map(item=>[item.key,item]));
  const layouts=[
    ['auto','自动','layout-dashboard','按可用空间平铺，放不下的窗口叠成标签'],
    ['vertical','竖排','columns-2','单列显示全部窗口，沿窗口边缘或标题栏上下滚动'],
    ['horizontal','横排','columns-2','左右滑动、Shift + 滚轮，或在标题栏滚动浏览所有窗口'],
    ['tile','平铺','layout-grid','展开全部窗口，向下滚动查看更多'],
    ['stack','堆叠','layers','用标签轮换窗口，锁定的窗口单独保留']
  ];
  const byWindow=button('窗口','columns-2',enter);
  const count=node('small','mw-total');
  byWindow.append(count);mode.append(byWindow);
  const attention=button('需要我','bell',jumpAttention),pending=node('span');
  attention.classList.add('mw-attention');
  attention.hidden=true;attention.append(pending);mode.after(attention);
  const side=node('nav','mw-rail');
  side.ariaLabel='窗口列表';side.dataset.i18nSkip='';
  rail.after(side);
  const list=node('div','mw-list'),pinned=node('div','mw-pins'),regular=node('div','mw-others');
  const fixedLabel=node('h3'),allLabel=node('h3');
  const shelf=node('details','mw-shelf');
  const restoreList=node('div','mw-restore-list'),summary=node('summary');
  const parkedCount=node('span');
  summary.append(DualIcon('history'),parkedCount,DualIcon('chevron-down',14));
  shelf.append(summary,restoreList);
  list.append(fixedLabel,pinned,allLabel,regular);
  const returnToChat=button('回到对话','arrow-left',back);
  returnToChat.classList.add('mb-back');
  side.append(returnToChat,shelf,list);
  function renderParked(){
    shelf.hidden=!parked.size;
    parkedCount.textContent='已收起 · '+parked.size;
    restoreList.replaceChildren();
    for(const item of [...parked.values()].reverse()){
      const b=button('恢复窗口 '+item.number,'',async()=>{
        await reopen(item.key);
        shelf.open=false;
      });
      b.title='接回原终端 · '+item.label;
      b.replaceChildren(avatar(item.key.split(':')[0]),node('span','',item.label),node('small','',item.number));
      restoreList.append(b);
    }
  }
  function reconcile(live,terminals){
    let changed=false;
    for(const key of parked.keys())if(!live.includes(key)){parked.delete(key);changed=true}
    // A workstation may return in stages. Make the remaining live PTYs
    // reachable without attaching every one of them to this view.
    if(panes.size){
      const taken=new Set([...panes.values(),...parked.values()].map(item=>item.number));
      let number=1;
      for(const {id:key,cwd} of terminals){
        if(panes.has(key)||parked.has(key))continue;
        while(taken.has(number))number++;
        const label=teams[key.split(':')[0]]+' · '+projectName(cwd);
        parked.set(key,{key,label,number:number++});
        changed=true;
      }
    }
    if(changed){renderParked();save()}
  }
  renderParked();
  const controls=node('div','mw-layouts');controls.hidden=true;
  controls.role='group';controls.ariaLabel='窗口布局';
  const choices=new Map();
  for(const [key,name,icon,help] of layouts){
    const b=button(name,icon,()=>{
      layout=key;zoom=false;zoomAnchor=null;draw();reveal(current);save();
    });
    b.title=name+' · '+help;b.ariaLabel=name;b.classList.add('mw-layout');
    choices.set(key,b);controls.append(b);
  }
  bar.append(controls);
  let current,zoomAnchor,serial=0,zoom=false,layout=saved?.layout||'auto',restoring=false;
  dock.role='region';dock.ariaLabel='工作台窗口';
  // Keep one wheel gesture on the desk when a focused TUI slides under the
  // pointer. Capture before xterm turns the tail of that gesture into input.
  let deskWheelUntil=0;
  dock.addEventListener('pointerdown',()=>{deskWheelUntil=0},true);
  // xterm consumes wheel events inside the shadow root. Let horizontal
  // trackpad gestures scroll the dock, leaving vertical input to the CLI.
  dock.addEventListener('wheel',e=>{
    if(layout!=='horizontal'||zoom||e.ctrlKey||e.metaKey||dock.scrollWidth<=dock.clientWidth)return;
    if(Math.abs(e.deltaX)>Math.abs(e.deltaY)){
      e.stopPropagation();
      return;
    }
    if(!e.deltaY||(!e.shiftKey&&!e.target.closest('.mw-head,.mw-divider,.mw-pane[data-peek]')&&e.target!==dock))return;
    e.stopPropagation();
    if(!e.cancelable)return;
    e.preventDefault();
    dock.scrollLeft+=e.deltaY*(e.deltaMode===1?18:e.deltaMode===2?dock.clientWidth:1);
  },{capture:true,passive:false});
  dock.addEventListener('wheel',e=>{
    if(layout!=='vertical'||zoom||panes.size<2)return;
    const terminal=e.target.matches('.mw-mount');
    // A non-cancelable wheel can already have scrolled a header out from
    // under the pointer before the browser delivers it to the new target.
    if(terminal&&e.cancelable&&!e.ctrlKey&&!e.metaKey&&
       e.timeStamp>=deskWheelUntil&&e.target.matches(':focus-within'))return;
    if(e.deltaY)deskWheelUntil=e.timeStamp+200;
    if(terminal)e.stopPropagation();
  },{capture:true,passive:true});
  const active=()=>board.classList.contains('mw-open');
  function enter(){
    if(current)return activate(current,true);
    visible(true);
  }
  function visible(open){
    if(!open)drag?.cancel();
    board.classList.toggle('mw-open',open);
    root.classList.toggle('mw-working',open&&panes.size>0);
    byWindow.ariaPressed=String(open);
    change(open);
    if(open&&panes.size){
      if(shelf.nextElementSibling!==list)list.before(shelf);
      draw();
    }
  }
  function save(){
    if(restoring)return;
    // Only remember terminal references in this tab. No transcripts or launch
    // commands are stored, and restoring never starts a new agent.
    const items=ordered().filter(p=>p.kind==='pty'&&!p.ended)
      .map(({key,number,locked,alias,used})=>({key,number,locked,alias,used}));
    if(!items.length&&!parked.size){sessionStorage.removeItem(storage);return}
    sessionStorage.setItem(storage,JSON.stringify({items,parked:[...parked.values()],layout,zoom,splits,key:current?.key}));
  }
  async function restore(live,attach,terminals,group){
    if(panes.size)return;
    const prior=new Map(terminals.filter(t=>t.previous).map(t=>[t.previous,t.id]));
    const restored=key=>live.includes(key)?key:prior.get(key)||key;
    for(const [key,item] of parked)if(restored(key)!==key){
      parked.delete(key);item.key=restored(key);parked.set(item.key,item);
    }
    renderParked();
    const items=(saved?.items||[]).map(item=>({...item,key:restored(item.key)})).filter(item=>live.includes(item.key));
    const open=active();
    // Closing a relay can leave just one teammate in the saved view. Only
    // fill missing references in that team. Respect deliberately parked panes.
    if(open&&group&&(!items.length||items.some(item=>group.ids.includes(item.key)))){
      const missing=group.ids.filter(key=>!parked.has(key)&&!items.some(item=>item.key===key));
      items.push(...missing.map(key=>({key,number:Number(group.labels[key].replace(/^\D+/,'')),alias:group.aliases[key]}))
        .sort((a,b)=>a.number-b.number));
    }
    if(!items.length){save();return}
    restoring=true;
    try{
      await Promise.all(items.map(attach));
      zoom=!!saved?.zoom&&panes.size>1;
      const target=panes.get(restored(saved?.key||items[0].key))||latest([...panes.values()]);
      if(target){
        await activate(target,true);
        if(!open)visible(false);
      }
    }finally{restoring=false;save()}
  }
  function ordered(){
    return [...pinned.children,...regular.children].map(row=>panes.get(row.dataset.key));
  }
  // Only explicit CLI prompts require a visit. Drafts, queues and generic
  // delivery delays can all be marked "attention" by the collaboration strip.
  function needsAttention(p){
    return p?.kind==='pty'&&!!p.receive&&!p.ended&&!p.queue&&['approval','login','menu'].includes(p.row.dataset.stage);
  }
  function updateAttention(){
    const n=[...panes.values()].filter(needsAttention).length;
    if(pending.textContent===String(n))return;
    attention.hidden=!n;
    pending.textContent=n;
    attention.ariaLabel=attention.title='需要我 · '+n+' 个窗口，跳到'+(n>1?'下一个':'')+'原终端';
  }
  async function jumpAttention(){
    const waiting=ordered().filter(needsAttention);
    if(!waiting.length)return;
    const p=waiting[(waiting.indexOf(current)+1)%waiting.length];
    await activate(p,true);
    p.term.scrollToBottom();
  }
  function latest(group){
    return group.reduce((best,p)=>!best||p.used>best.used?p:best,null);
  }
  function updateCounts(){
    const n=pinned.childElementCount,m=regular.childElementCount;
    fixedLabel.hidden=!n;allLabel.hidden=!m;
    fixedLabel.textContent='已锁定  '+n;
    allLabel.textContent=(n?'其他窗口  ':'窗口  ')+m;
  }
  for(const part of [pinned,regular])Sortable.create(part,{
    draggable:'.mw-entry',animation:130,filter:'.mw-pin,input',preventOnFilter:false,
    fallbackTolerance:5,forceFallback:true,
    onEnd(){reflow();save()}
  });
  function place(p){
    (p.locked?pinned:regular).append(p.row);
    const label=p.locked?'解除锁定':'锁定窗口';
    p.pin.ariaLabel=label;p.pin.title=p.locked?label:'锁定窗口，始终单独显示';
    p.pin.ariaPressed=String(p.locked);
    p.row.classList.toggle('mw-locked',p.locked);
    p.el.classList.toggle('mw-locked',p.locked);
    updateCounts();
  }
  function pin(p){
    p.locked=!p.locked;place(p);reflow();save();
    p.row.scrollIntoView({block:'nearest'});
  }
  function name(p){
    const c=p.card,agent=teams[c.type];
    const subject=p.alias||c.topic||(!c.fresh&&c.title)||'';
    const project=c.cwd?projectName(c.cwd):'用户目录';
    const heading=short(subject||agent,60);
    const context=[subject?agent:project,c.host==='mac'?'':labelHost(c.host)].filter(Boolean);
    const hint=[heading,agent,c.route,labelHost(c.host),c.cwd].filter(Boolean).join(' · ');
    p.title.textContent=heading;
    p.label.textContent=heading;
    p.context.textContent=context.join(' · ');
    p.tabLabel.textContent=heading;
    p.subtitle.textContent=[subject?project:'',c.route==='Mio 自动'?'':c.route].filter(Boolean).join(' · ');
    p.subtitle.title=hint;
    p.title.title=hint+'　双击放大或还原';
    p.jump.title=hint+'　双击改名';
    p.jump.ariaLabel='窗口 '+p.number+' · '+heading;
    p.tab.ariaLabel=p.jump.ariaLabel;p.tab.title='窗口 '+p.number+' · '+hint;
    p.match=[p.number,hint,c.title].join(' ').toLowerCase();
  }
  function rename(p){
    if(p.label.hidden)return;
    const input=node('input','mw-rename');
    input.ariaLabel='窗口名称';input.maxLength=60;input.value=p.alias||p.label.textContent;
    p.label.hidden=true;p.label.after(input);input.focus();input.select();
    input.onblur=()=>{
      p.alias=short(input.value.trim(),60);
      input.remove();p.label.hidden=false;name(p);updateCounts();save();
    };
    input.onkeydown=e=>{
      e.stopPropagation();
      if(e.isComposing)return;
      if(e.key==='Escape'){input.value=p.alias;input.blur()}
      if(e.key==='Enter')input.blur();
    };
  }
  function add(p,head,title,restore){
    const c=p.card;
    const history=restore||parked.get(p.key);
    if(parked.delete(p.key))renderParked();
    Object.assign(p,{title,used:history?.used||0,locked:!!history?.locked,alias:history?.alias||''});
    serial=Math.max(serial,p.used);
    const row=p.row=node('div','mw-entry');
    row.dataset.key=p.key;
    const jump=p.jump=button('切换窗口','',()=>activate(p,true));
    jump.classList.add('mw-jump');
    const details=node('span','mw-details'),label=p.label=node('b');
    p.context=node('small');
    details.append(label,p.context);
    p.subtitle=node('span','mw-subtitle');
    title.after(p.subtitle);
    jump.replaceChildren(avatar(c.type),details,node('span','mw-index',p.number));
    jump.ondblclick=()=>rename(p);
    jump.onkeydown=e=>{if(e.key==='F2'){e.preventDefault();rename(p)}};
    p.pin=button('锁定窗口','pin',()=>pin(p),true);p.pin.classList.add('mw-pin');
    row.append(jump,p.pin);
    const tabs=p.tabs=node('div','mw-tabs');
    tabs.role='group';tabs.ariaLabel='切换堆叠窗口';
    p.tab=button('切换窗口','',()=>activate(p,true));
    p.tab.ondblclick=()=>maximize(p);
    p.tabLabel=node('span');
    p.tab.replaceChildren(avatar(c.type),node('small','',p.number),p.tabLabel);
    tabs.onwheel=e=>{
      if(!e.deltaX&&e.deltaY&&tabs.scrollWidth>tabs.clientWidth){
        tabs.scrollLeft+=e.deltaY;e.preventDefault();
      }
    };
    p.zoom=button('放大窗口','maximize-2',()=>maximize(p),true);
    p.zoom.classList.add('mw-zoom');
    head.lastChild.before(p.zoom);
    head.ondblclick=e=>{if(!e.target.closest('button'))maximize(p)};
    p.el.addEventListener('click',e=>{
      if(layout==='horizontal'&&!zoom&&p.el.dataset.peek&&!e.target.closest('button'))activate(p,true);
    });
    head.prepend(tabs);
    watched.set(p.el,p);visibility.observe(p.el);
    name(p);
    if(!restoring)zoom=false;
    place(p);
    count.textContent=panes.size;
    if(!restoring)focus(p,false);
  }
  function maximize(p){
    if(!panes.has(p.key))return;
    if(!zoom&&layout==='horizontal')zoomAnchor={key:p.key,left:p.el.offsetLeft-dock.scrollLeft,width:dock.clientWidth};
    if(!zoom&&layout==='vertical')zoomAnchor={key:p.key,offset:(p.el.offsetTop-dock.scrollTop)/dock.clientHeight};
    zoom=!zoom;activate(p,true);
  }
  function remove(p,park){
    visibility.unobserve(p.el);watched.delete(p.el);
    if(park){
      const {key,number,locked,alias}=p;
      parked.set(key,{key,number,locked,alias,label:p.label.textContent});renderParked();
    }
    p.row.remove();p.tab.remove();
    if(panes.size<=1)zoom=false;
    count.textContent=panes.size||'';
    updateCounts();
    if(!panes.size){clearDividers();current=null;controls.hidden=true;visible(active())}
    else if(current===p){
      const next=latest(p.group?.filter(v=>panes.has(v.key))||[])||latest([...panes.values()]);
      activate(next,true);
    }else reflow();
    save();
  }
  let revealFrame=0;
  function reveal(p){
    if(!p||!active()||p.el.hidden)return;
    // Reconnecting a group can focus several panes before the next paint.
    // Don't synchronously lay out their terminal buffers for intermediate scrolls.
    cancelAnimationFrame(revealFrame);
    revealFrame=requestAnimationFrame(()=>{
      revealFrame=0;
      if(current!==p||!active()||board.hidden||p.el.hidden)return;
      if(p.group?.length>1)showTab(p);
      const restore=!zoom&&zoomAnchor?.key===p.key;
      if(restore&&layout==='vertical')dock.scrollTop=p.el.offsetTop-zoomAnchor.offset*dock.clientHeight;
      // Opening the chat while zoomed can leave the old column off screen.
      else if(restore&&zoomAnchor.width===dock.clientWidth)dock.scrollLeft=p.el.offsetLeft-zoomAnchor.left;
      else if(!zoom&&layout==='horizontal'){
        const left=p.el.offsetLeft;
        if(left<dock.scrollLeft||left+p.el.offsetWidth>dock.scrollLeft+dock.clientWidth)dock.scrollLeft=left-1;
      }else p.el.scrollIntoView({block:'nearest',inline:'nearest'});
      if(!zoom)zoomAnchor=null;
      if(!p.row.hidden)p.row.scrollIntoView({block:'nearest',inline:'nearest'});
    });
  }
  function select(p,on){
    p.el.classList.toggle('mw-focus',on);
    p.row.classList.toggle('mw-current',on);
    p.jump.setAttribute('aria-current',String(on));
  }
  function showTab(p){
    const offset=p.tab.offsetLeft,left=p.tabs.scrollLeft,width=p.tabs.clientWidth,size=p.tab.offsetWidth;
    if(offset<left||offset+size>left+width)p.tabs.scrollLeft=offset-(width-size)/2;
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
      if(entry.isIntersecting&&!p.inView)p.el.dataset.peek=entry.boundingClientRect.left<entry.rootBounds.left?'left':'right';
      else delete p.el.dataset.peek;
      markRead(p);
    }
  },{root:dock,threshold:[0,visibleFraction]});
  function readable(p){
    return p.inView&&!p.el.hidden&&active()&&!board.hidden&&!document.hidden;
  }
  function markRead(p){
    if(!readable(p)||!p.row.classList.contains('mw-unread'))return;
    p.row.classList.remove('mw-unread');p.tab.classList.remove('mw-unread');
  }
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden||!active()||board.hidden)return;
    for(const p of panes.values())if(!p.el.hidden)markRead(p);
  });
  // The stack owns one tab strip. Keep its scroll position and buttons intact
  // when the active terminal changes. Neither terminal leaves the dock.
  function switchTab(p){
    const stack=p.stack,old=stack.shown;
    const oldHead=old.tabs.parentElement;
    p.tabs.replaceWith(old.tabs);
    oldHead.prepend(p.tabs);
    [p.tabs,old.tabs]=[old.tabs,p.tabs];
    old.group=null;old.tab.ariaPressed='false';old.el.hidden=true;
    p.group=stack.members;p.tab.ariaPressed='true';
    p.el.style.order=old.el.style.order;
    p.el.style.gridColumn=old.el.style.gridColumn;
    p.el.style.gridRow=old.el.style.gridRow;
    if(stack.cell){
      const panels=stack.cell.panels;
      panels[panels.indexOf(old.el)]=p.el;
    }
    placeColumn(p.el,stack.cell);
    syncZoom(p);
    p.el.hidden=false;stack.shown=p;
  }
  function syncZoom(p){
    if(p.zoom.hidden!==(panes.size===1))p.zoom.hidden=panes.size===1;
    if(p.zoomed===zoom)return;
    p.zoomed=zoom;p.zoom.ariaLabel=p.zoom.title=zoom?'还原窗口':'放大窗口';
    p.zoom.replaceChildren(DualIcon(zoom?'minimize-2':'maximize-2'));
  }
  function focus(p,scroll){
    if(!panes.has(p.key))return;
    if(scroll)deskWheelUntil=0;
    const open=active()&&root.classList.contains('mw-working');
    // Switching focus between already visible stacks cannot change their
    // membership. Leave the other terminals, tabs and sidebar rows alone.
    const sameLayout=open&&current&&panes.has(current.key)&&current.zoomed===zoom;
    if(sameLayout&&p.stack&&p.el.hidden)switchTab(p);
    const stable=sameLayout&&p.group&&!p.el.hidden;
    const previous=current;
    if(stable){
      markRead(p);
      if(previous!==p){select(previous,false);select(p,true)}
    }
    if(!stable||previous!==p){
      current=p;p.used=++serial;
      if(!open)visible(true);
      else if(!stable)draw();
      save();
    }
    if(scroll)reveal(p);
  }
  function leave(){visible(false);save()}
  function activity(p){
    if(readable(p))return;
    if(!p.row.classList.contains('mw-unread')){p.row.classList.add('mw-unread');p.tab.classList.add('mw-unread')}
  }
  // Grid-aligned handles are out of flow. Dragging changes the tracks without
  // moving any terminal, its focusable descendants or its stream subscription.
  let gridShape='',drag=null;
  const columnsByRow=[];
  function placeColumn(panel,cell){
    panel.style.marginLeft=cell?.left||'';
    panel.style.marginRight=cell?.right||'';
  }
  function clearDividers(){
    drag?.cancel();
    dock.querySelectorAll(':scope > .mw-divider').forEach(el=>el.remove());
    columnsByRow.length=0;
    dock.style.gridTemplateColumns='';
    dock.style.gridTemplateRows='';
    gridShape='';
  }
  function tracks(axis,n,total,minimum,{row=0,tall=false,overflow=false,gap,ceiling=Infinity}){
    const x=axis==='x',strip=x&&layout==='horizontal';
    const key=(strip?'h':layout==='vertical'?'v':axis)+n+(x&&row?'-'+row:'');
    // When the viewport shrinks, distribute the space left above each minimum
    // without overwriting the preferred proportions for a larger viewport.
    const floor=Math.min(total/n,minimum);
    const parts=(splits[key]||Array(n).fill(1/n)).map(r=>Math.max(0,r*total-floor));
    const sum=parts.reduce((a,b)=>a+b,0);
    const sizes=parts.map(v=>sum?floor+v/sum*(total-floor*n):total/n);
    // A narrower dock may no longer fit the widest saved pane.
    if(strip){
      const peak=Math.max(...sizes),mean=total/n;
      if(peak>ceiling&&peak>mean)sizes.forEach((v,i)=>sizes[i]=mean+(v-mean)*(ceiling-mean)/(peak-mean));
    }
    const bars=[];
    const cells=x&&!strip?Array.from({length:n},()=>({panels:[]})):null;
    if(cells)columnsByRow[row]=cells;
    function apply(){
      if(strip)dock.style.gridTemplateColumns=sizes.map(v=>v+'px').join(' ');
      else if(x){
        // Inherited CSS variables on the dock would invalidate the style of
        // every xterm cell on every drag frame. Move only the affected panels.
        let left=0;
        cells.forEach((cell,i)=>{
          const right=left+sizes[i];
          cell.left=i?left+'px':'';
          cell.right=i<n-1?'calc(100% - '+right+'px)':'';
          if(i)bars[i-1].style.marginLeft=cell.left;
          if(cell.cross)cell.cross.style.marginLeft=cell.left;
          for(const panel of cell.panels)placeColumn(panel,cell);
          left=right+gap;
        });
      }else dock.style.gridTemplateRows=sizes.map(v=>overflow?v+'px':'minmax(0,'+v+'fr)').join(' ');
      bars.forEach((bar,i)=>{
        const pair=sizes[i]+sizes[i+1],pct=px=>Math.round(px/pair*100);
        const a=pct(sizes[i]);
        const min=String(pct(Math.max(floor,pair-ceiling))),max=String(pct(Math.min(pair-floor,ceiling)));
        if(bar.ariaValueMin!==min)bar.ariaValueMin=min;
        if(bar.ariaValueMax!==max)bar.ariaValueMax=max;
        if(bar.ariaValueNow===String(a))return;
        bar.ariaValueNow=String(a);
        bar.ariaValueText=bar.dataset.ratio=a+'% · '+(100-a)+'%';
      });
    }
    function commit(){
      splits[key]=sizes.map(v=>v/total);
      save();
    }
    for(let i=0;i<n-1;i++){
      const bar=node('div','mw-divider mw-'+axis);
      bars.push(bar);
      bar.tabIndex=0;bar.role='separator';
      bar.ariaOrientation=x?'vertical':'horizontal';
      bar.ariaLabel=(x&&!tall?'第 '+(row+1)+' 行，':'')+'调整第 '+(i+1)+'、'+(i+2)+(x?' 列宽度':' 行高度');
      bar.title='拖动调整比例，双击或按 Enter 均分';
      bar.style.gridColumn=strip?(i+2)+' / span 1':'1 / -1';
      if(x){
        bar.style.gridRow=tall?'1 / -1':(row+1)+' / span 1';
      }else{
        bar.style.gridRow=(i+2)+' / span 1';
        if(tall){
          const cell=columnsByRow[0][1];
          cell.cross=bar;bar.style.marginLeft=cell.left;
        }
      }
      function move(value){
        const pair=sizes[i]+sizes[i+1];
        sizes[i]=Math.min(ceiling,pair-floor,Math.max(floor,pair-ceiling,value));
        sizes[i+1]=pair-sizes[i];
        apply();
      }
      const reset=()=>{move((sizes[i]+sizes[i+1])/2);commit()};
      bar.ondblclick=reset;
      bar.onkeydown=e=>{
        if(drag||e.altKey||e.metaKey||e.ctrlKey)return;
        const step=e.shiftKey?40:10;
        if(e.key==='Enter')return reset();
        if(e.key===(x?'ArrowLeft':'ArrowUp'))move(sizes[i]-step);
        else if(e.key===(x?'ArrowRight':'ArrowDown'))move(sizes[i]+step);
        else if(e.key==='Home')move(0);
        else if(e.key==='End')move(total);
        else return;
        e.preventDefault();commit();
      };
      bar.onpointerdown=e=>{
        if(drag||e.button!==0||!e.isPrimary)return;
        const id=e.pointerId,coord=x?'clientX':'clientY',start=e[coord],base=sizes[i];
        let frame=0,offset=0;
        bar.setPointerCapture(id);
        bar.focus({preventScroll:true});
        dock.classList.add('mw-resizing');
        bar.classList.add('mw-moving');
        bar.style.setProperty('--mw-position',(x?e.offsetY:e.offsetX)+'px');
        function end(cancel){
          cancelAnimationFrame(frame);
          bar.onpointermove=bar.onpointerup=bar.onpointercancel=bar.onlostpointercapture=null;
          if(bar.hasPointerCapture(id))bar.releasePointerCapture(id);
          dock.classList.remove('mw-resizing');
          bar.classList.remove('mw-moving');
          drag=null;
          move(cancel?base:base+offset);
          if(!cancel&&offset)commit();
        }
        drag={cancel:()=>end(true)};
        bar.onpointermove=event=>{
          if(event.pointerId!==id)return;
          offset=event[coord]-start;
          if(!frame)frame=requestAnimationFrame(()=>{frame=0;move(base+offset)});
        };
        bar.onpointerup=event=>{
          if(event.pointerId!==id)return;
          offset=event[coord]-start;end(false);
        };
        bar.onpointercancel=bar.onlostpointercapture=event=>{
          if(event.pointerId===id)end(true);
        };
      };
      dock.append(bar);
    }
    apply();
  }
  function grid(columns,groups,tall,w,h,gap){
    const vertical=layout==='vertical',horizontal=layout==='horizontal'&&groups>1;
    const shape=[vertical,horizontal,columns,groups,tall,w,h].join(':');
    if(shape===gridShape)return;
    clearDividers();gridShape=shape;
    const rows=Math.ceil(groups/columns),height=h-13-gap*(rows-1);
    const rowHeight=vertical?Math.max(280,Math.round(h*(w<600?0.69:0.65))):280;
    const overflow=rows>1&&height<rowHeight*rows;
    dock.classList.toggle('mw-vertical',vertical);
    dock.classList.toggle('mw-horizontal',horizontal);
    if(horizontal){
      // Fit every terminal when possible. Otherwise show the next pane's
      // number and title even when macOS hides the horizontal scrollbar.
      const width=w-2,minimum=380,equal=(width-gap*(groups-1))/groups;
      const partial=equal<minimum,preview=Math.min(160,width*.2);
      const fit=Math.max(1,Math.floor((width-preview)/(minimum+gap)));
      const size=partial?(width-preview)/fit-gap:equal;
      dock.tabIndex=partial?0:-1;
      dock.style.gridTemplateRows='minmax(0,1fr)';
      tracks('x',groups,size*groups,320,{gap,ceiling:width});
      return;
    }
    dock.tabIndex=overflow?0:-1;
    // Keep the vertical grid shared. Each row gets independent horizontal
    // boundaries except the three-pane layout with its full-height left pane.
    for(let row=0;row<(tall?1:rows);row++){
      const n=Math.min(columns,groups-row*columns);
      if(n>1)tracks('x',n,w-2-gap*(n-1),320,{row,tall,gap});
    }
    tracks('y',rows,overflow?rowHeight*rows:Math.max(1,height),205,{tall,overflow});
  }
  function draw(){
    if(!active()||!current||!panes.size||board.hidden)return;
    const w=dock.clientWidth,h=dock.clientHeight;
    if(!w||!h)return;
    const horizontal=layout==='horizontal'&&!zoom;
    const gap=6,maxCols=layout==='vertical'?1:horizontal?panes.size:Math.max(1,Math.floor((w+gap-2)/(440+gap)));
    const rows=Math.max(1,Math.floor((h+gap-13)/(280+gap)));
    const all=ordered(),fixed=all.filter(p=>p.locked),free=all.filter(p=>!p.locked);
    const budget=layout==='stack'?1:layout==='auto'?maxCols*rows-fixed.length:free.length;
    const slots=Math.min(free.length,Math.max(1,budget));
    const stacks=Array.from({length:slots},()=>[]);
    free.forEach((p,i)=>stacks[i%slots].push(p));
    const groups=zoom?[[current]]:[...fixed.map(p=>[p]),...stacks];
    // Use the fewest rows that still give every terminal a readable width.
    const columns=Math.min(maxCols,Math.ceil(groups.length/Math.ceil(groups.length/maxCols)));
    const shown=groups.map(latest),visiblePanes=new Set(shown);
    const tall=groups.length===3&&columns===2&&rows>=2;
    grid(columns,groups.length,tall,w,h,gap);
    board.classList.toggle('mw-zoomed',zoom);
    controls.hidden=panes.size<2;
    for(const [key,b] of choices){
      const pressed=String(!zoom&&key===layout);
      if(b.ariaPressed!==pressed)b.ariaPressed=pressed;
    }
    for(const p of all){
      const hidden=!visiblePanes.has(p);
      if(p.el.hidden!==hidden)p.el.hidden=hidden;
      p.stack=null;
      if(hidden)p.group=null;
      if((p.jump.getAttribute('aria-current')==='true')!==(current===p))select(p,current===p);
      if(p.tab.ariaPressed!==String(!hidden))p.tab.ariaPressed=String(!hidden);
    }
    for(const cells of columnsByRow)for(const cell of cells)cell.panels.length=0;
    groups.forEach((group,index)=>{
      const p=shown[index];
      p.group=group;
      p.el.style.order=index;
      const row=tall?0:Math.floor(index/columns),col=tall?Math.min(index,1):index%columns;
      const cell=columnsByRow[row]?.[col];
      cell?.panels.push(p.el);
      p.el.style.gridColumn=horizontal?String(index+1):'';
      p.el.style.gridRow=tall?(index===0?'1 / 3':String(index)):String(row+1);
      placeColumn(p.el,cell);
      syncZoom(p);
      if(p.tabs.hidden!==(group.length<2))p.tabs.hidden=group.length<2;
      if(group.length>1){
        const stack={members:group,shown:p,cell};
        for(const member of group)member.stack=stack;
        if(p.tabs.childElementCount!==group.length||group.some((v,i)=>p.tabs.children[i]!==v.tab))
          p.tabs.replaceChildren(...group.map(v=>v.tab));
      }
    });
    // Read tab geometry once the entire grid has been updated.
    for(const p of shown)if(p.group.length>1&&(p===current||!p.tabs.scrollLeft))showTab(p);
  }
  function reflow(){
    // Preserve a visible selection without pulling a manually scrolled view
    // back to a terminal the user already left off screen.
    const follow=current?.inView;
    draw();
    if(follow)reveal(current);
  }
  new ResizeObserver(reflow).observe(dock);
  window.addEventListener('keydown',e=>{
    if(!active()||board.hidden||document.querySelector('dialog[open]')||e.isComposing)return;
    if(e.key==='Escape'&&drag){e.preventDefault();drag.cancel();return}
    if(e.key==='Escape'&&zoom&&!e.target.closest('.mw-mount,input,textarea,[contenteditable]')){
      e.preventDefault();maximize(current);
    }
  });
  return {active,enter,add,remove,focus,leave,restore,activity,save,reveal,shelf,reconcile,parked,name,needsAttention,updateAttention,find:openSearch};
};
