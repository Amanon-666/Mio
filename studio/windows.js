// Each pane owns its terminal for its entire lifetime. Layout changes only
// toggle visibility and grid placement; an inactive tab still receives output.
window.MioWindows = function({board,rail,bar,mode,dock,panes,node,button,avatar,short,labelHost,projectName,activate,back,change,reopen}) {
  const root=document.documentElement;
  const storage='mio.board.windows.v1';
  const saved=JSON.parse(sessionStorage.getItem(storage)||'null');
  const splits=saved?.splits||{};
  const parked=new Map((saved?.parked||[]).map(item=>[item.key,item]));
  const layouts=[
    ['auto','自动','layout-dashboard','按可用空间平铺，放不下的窗口叠成标签'],
    ['tile','平铺','layout-grid','展开全部窗口，向下滚动查看更多'],
    ['stack','堆叠','layers','用标签轮换窗口，锁定的窗口单独保留']
  ];
  const byWindow=button('窗口','columns-2',enter);
  const count=node('small','mw-total');
  byWindow.append(count);mode.append(byWindow);
  const side=node('nav','mw-rail');
  side.ariaLabel='窗口列表';side.dataset.i18nSkip='';
  rail.after(side);
  const filter=node('label','mw-filter'),query=node('input');
  query.type='search';query.ariaLabel=query.placeholder='查找窗口';
  filter.append(DualIcon('search',15),query);
  const list=node('div','mw-list'),pinned=node('div','mw-pins'),regular=node('div','mw-others');
  const fixedLabel=node('h3'),allLabel=node('h3'),empty=node('p','mw-empty','没有找到窗口');
  const shelf=node('details','mw-shelf');
  const restoreList=node('div','mw-restore-list'),summary=node('summary');
  const parkedCount=node('span');
  summary.append(DualIcon('history'),parkedCount,DualIcon('chevron-down',14));
  shelf.append(summary,restoreList);
  list.append(fixedLabel,pinned,allLabel,regular,empty);
  side.append(button('回到对话','arrow-left',back),filter,shelf,list);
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
  function reconcile(live){
    const previous=parked.size;
    for(const key of parked.keys())if(!live.includes(key))parked.delete(key);
    if(parked.size!==previous){renderParked();save()}
  }
  renderParked();
  const controls=node('div','mw-layouts');controls.hidden=true;
  controls.role='group';controls.ariaLabel='窗口布局';
  const choices=new Map();
  for(const [key,name,icon,help] of layouts){
    const b=button(name,icon,()=>{
      layout=key;zoom=false;draw();reveal(current);save();
    });
    b.title=help;b.ariaLabel=name;b.classList.add('mw-layout');
    choices.set(key,b);controls.append(b);
  }
  bar.append(controls);
  let current,serial=0,zoom=false,layout=saved?.layout||'auto',restoring=false;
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
    if(open&&panes.size){list.before(shelf);draw()}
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
  async function restore(live,attach,terminals){
    if(!saved||panes.size)return;
    const prior=new Map(terminals.filter(t=>t.previous).map(t=>[t.previous,t.id]));
    const restored=key=>live.includes(key)?key:prior.get(key)||key;
    for(const [key,item] of parked)if(restored(key)!==key){
      parked.delete(key);item.key=restored(key);parked.set(item.key,item);
    }
    const items=saved.items.map(item=>({...item,key:restored(item.key)})).filter(item=>live.includes(item.key));
    if(!items.length){save();return}
    const open=active();
    restoring=true;
    try{
      await Promise.all(items.map(attach));
      zoom=saved.zoom&&panes.size>1;
      const target=panes.get(restored(saved.key))||latest([...panes.values()]);
      if(target){
        await activate(target,true);
        if(!open)visible(false);
      }
    }finally{restoring=false;save()}
  }
  function ordered(){
    return [...pinned.children,...regular.children].map(row=>panes.get(row.dataset.key));
  }
  function latest(group){
    return group.reduce((best,p)=>!best||p.used>best.used?p:best,null);
  }
  function filterList(){
    const q=query.value.trim().toLowerCase();
    let n=0,m=0;
    for(const p of panes.values()){
      p.row.hidden=q&&!p.match.includes(q);
      if(!p.row.hidden)p.locked?n++:m++;
    }
    fixedLabel.hidden=!n;allLabel.hidden=!m;empty.hidden=!!(n+m);
    fixedLabel.textContent='已锁定 · '+n;
    allLabel.textContent=(n?'其他窗口':'窗口')+' · '+m;
  }
  query.oninput=filterList;
  query.onkeydown=e=>{
    if(e.key==='Enter'){
      const first=ordered().find(p=>!p.row.hidden);
      if(first)activate(first,true);
    }
  };
  for(const part of [pinned,regular])Sortable.create(part,{
    draggable:'.mw-entry',animation:130,filter:'.mw-pin,input',preventOnFilter:false,
    fallbackTolerance:5,forceFallback:true,
    onEnd(){draw();save()}
  });
  function place(p){
    (p.locked?pinned:regular).append(p.row);
    const label=p.locked?'解除锁定':'锁定窗口';
    p.pin.ariaLabel=label;p.pin.title=p.locked?label:'锁定窗口，始终单独显示';
    p.pin.ariaPressed=String(p.locked);
    p.row.classList.toggle('mw-locked',p.locked);
    p.el.classList.toggle('mw-locked',p.locked);
    filterList();
  }
  function pin(p){
    p.locked=!p.locked;place(p);draw();save();
    p.row.scrollIntoView({block:'nearest'});
  }
  function name(p){
    const c=p.card,heading=p.alias||short(c.title,60);
    // Keep launch times in tooltips, not in every pane title.
    p.title.textContent=p.alias||heading.replace(/ · \d{2}:\d{2}:\d{2}$/,'');
    p.label.textContent=p.alias||(c.fresh?heading.split(' · ')[0]:heading);
    p.tabLabel.textContent=p.label.textContent.replace(/ CLI$/,'');
    const hint=heading+' · '+labelHost(c.host)+(c.cwd?' · '+c.cwd:'');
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
      input.remove();p.label.hidden=false;name(p);filterList();save();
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
    const context=[labelHost(c.host),c.cwd?projectName(c.cwd):'用户目录'].join(' · ');
    details.append(label,node('small','',context));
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
    head.prepend(tabs);
    name(p);
    if(!restoring){query.value='';zoom=false}
    place(p);
    count.textContent=panes.size;
    if(!restoring)focus(p,false);
  }
  function maximize(p){
    if(!panes.has(p.key))return;
    zoom=!zoom;activate(p,true);
  }
  function remove(p,park){
    if(park){
      const {key,number,locked,alias}=p;
      parked.set(key,{key,number,locked,alias,label:p.label.textContent});renderParked();
    }
    p.row.remove();p.tab.remove();
    if(panes.size<=1)zoom=false;
    count.textContent=panes.size||'';
    filterList();
    if(!panes.size){clearDividers();current=null;controls.hidden=true;visible(active())}
    else if(current===p){
      const next=latest(p.group?.filter(v=>panes.has(v.key))||[])||latest([...panes.values()]);
      activate(next,true);
    }else draw();
    save();
  }
  function reveal(p){
    if(!p||!active())return;
    if(p.el.hidden)return;
    p.el.scrollIntoView({block:'nearest',inline:'nearest'});
    if(!p.row.hidden)p.row.scrollIntoView({block:'nearest',inline:'nearest'});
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
  function focus(p,scroll){
    if(!panes.has(p.key))return;
    if(p.row.hidden){query.value='';filterList()}
    const open=active()&&root.classList.contains('mw-working');
    // Switching focus between already visible stacks cannot change their
    // membership. Leave the other terminals, tabs and sidebar rows alone.
    const stable=open&&current&&panes.has(current.key)&&p.group&&!p.el.hidden&&p.zoomed===zoom;
    const previous=current;
    if(stable){
      if(p.row.classList.contains('mw-unread')){
        p.row.classList.remove('mw-unread');p.tab.classList.remove('mw-unread');
      }
      if(previous!==p){select(previous,false);select(p,true)}
      if(scroll&&p.group.length>1)showTab(p);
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
    if(!p.el.hidden&&active()&&!board.hidden&&!document.hidden)return;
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
    dock.style.gridTemplateRows='';
    gridShape='';
  }
  function tracks(axis,n,total,minimum,{row=0,tall=false,overflow=false,gap}){
    const x=axis==='x',key=axis+n+(x&&row?'-'+row:'');
    // When the viewport shrinks, distribute the space left above each minimum
    // without overwriting the preferred proportions for a larger viewport.
    const floor=Math.min(total/n,minimum);
    const parts=(splits[key]||Array(n).fill(1/n)).map(r=>Math.max(0,r*total-floor));
    const sum=parts.reduce((a,b)=>a+b,0);
    const sizes=parts.map(v=>sum?floor+v/sum*(total-floor*n):total/n);
    const bars=[];
    const cells=x?Array.from({length:n},()=>({panels:[]})):null;
    if(x)columnsByRow[row]=cells;
    function apply(){
      if(x){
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
        const min=String(pct(floor)),max=String(pct(pair-floor));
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
      bar.style.gridColumn='1 / -1';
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
        sizes[i]=Math.min(pair-floor,Math.max(floor,value));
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
    const shape=[columns,groups,tall,w,h].join(':');
    if(shape===gridShape)return;
    clearDividers();gridShape=shape;
    const rows=Math.ceil(groups/columns),height=h-13-gap*(rows-1);
    const overflow=rows>1&&height<280*rows;
    // Keep the vertical grid shared. Each row gets independent horizontal
    // boundaries except the three-pane layout with its full-height left pane.
    for(let row=0;row<(tall?1:rows);row++){
      const n=Math.min(columns,groups-row*columns);
      if(n>1)tracks('x',n,w-2-gap*(n-1),320,{row,tall,gap});
    }
    tracks('y',rows,overflow?280*rows:Math.max(1,height),205,{tall,overflow});
  }
  function draw(){
    if(!active()||!current||!panes.size||board.hidden)return;
    const w=dock.clientWidth,h=dock.clientHeight;
    if(!w||!h)return;
    const gap=10,maxCols=Math.max(1,Math.floor((w+gap-2)/(440+gap)));
    const rows=Math.max(1,Math.floor((h+gap-13)/(280+gap)));
    const all=ordered(),fixed=all.filter(p=>p.locked),free=all.filter(p=>!p.locked);
    const budget=layout==='stack'?1:layout==='tile'?free.length:maxCols*rows-fixed.length;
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
    for(const [key,b] of choices)b.ariaPressed=String(!zoom&&key===layout);
    for(const p of all){
      const hidden=!visiblePanes.has(p);
      if(p.el.hidden!==hidden)p.el.hidden=hidden;
      if(hidden)p.group=null;
      if((p.jump.getAttribute('aria-current')==='true')!==(current===p))select(p,current===p);
      if(p.tab.ariaPressed!==String(!hidden))p.tab.ariaPressed=String(!hidden);
      if(!hidden&&p.row.classList.contains('mw-unread')){
        p.row.classList.remove('mw-unread');p.tab.classList.remove('mw-unread');
      }
    }
    for(const cells of columnsByRow)for(const cell of cells)cell.panels.length=0;
    groups.forEach((group,index)=>{
      const p=shown[index];
      p.group=group;
      p.el.style.order=index;
      const row=tall?0:Math.floor(index/columns),col=tall?Math.min(index,1):index%columns;
      const cell=columnsByRow[row]?.[col];
      cell?.panels.push(p.el);
      p.el.style.gridRow=tall?(index===0?'1 / 3':String(index)):String(row+1);
      placeColumn(p.el,cell);
      if(p.zoom.hidden!==(panes.size===1))p.zoom.hidden=panes.size===1;
      if(p.zoomed!==zoom){
        p.zoomed=zoom;p.zoom.ariaLabel=p.zoom.title=zoom?'还原窗口':'放大窗口';
        p.zoom.replaceChildren(DualIcon(zoom?'minimize-2':'maximize-2'));
      }
      if(p.tabs.hidden!==(group.length<2))p.tabs.hidden=group.length<2;
      if(group.length>1){
        if(p.tabs.childElementCount!==group.length||group.some((v,i)=>p.tabs.children[i]!==v.tab))
          p.tabs.replaceChildren(...group.map(v=>v.tab));
      }
    });
    // Read tab geometry once the entire grid has been updated.
    for(const p of shown)if(p.group.length>1&&(p===current||!p.tabs.scrollLeft))showTab(p);
  }
  new ResizeObserver(()=>{
    draw();
    if(current&&!current.row.hidden&&active()&&!board.hidden)current.row.scrollIntoView({block:'nearest'});
  }).observe(dock);
  window.addEventListener('keydown',e=>{
    if(!active()||board.hidden||document.querySelector('dialog[open]')||e.isComposing)return;
    if(e.key==='Escape'&&drag){e.preventDefault();drag.cancel();return}
    if(e.key==='Escape'&&zoom&&!e.target.closest('.mw-mount,input,textarea,[contenteditable]')){
      e.preventDefault();maximize(current);
    }
  });
  return {active,enter,add,remove,focus,leave,restore,activity,save,reveal,shelf,reconcile,parked,find:()=>query.focus()};
};
