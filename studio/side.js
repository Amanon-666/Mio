// A single column, independent of the layout of the workspace on its left.
// Views own their contents. A tab change suspends them, closing releases them.
window.MioSide=(()=>{
  const root=document.documentElement,views=new Map();
  const el=(tag,name)=>{const e=document.createElement(tag);e.className=name;return e};
  const side=el('aside','ms-side'),head=el('div','ms-head'),tabs=el('div','ms-tabs');
  side.id='mio-side';side.ariaLabel='工作区侧栏';side.dataset.i18nSkip='';
  tabs.role='tablist';tabs.ariaLabel='工作区';
  const current=()=>root.dataset.side;
  let last,origin,frame;
  function button(title,icon,action){
    const b=el('button','');
    b.type='button';b.title=b.ariaLabel=title;b.append(DualIcon(icon,16));b.onclick=action;
    return b;
  }
  for(const [key,name] of [['members','成员'],['files','资源池'],['changes','改动'],
    // Only the Mac app can draw it.
    ...(window.webkit?.messageHandlers?.mioWeb?[['web','网页']]:[])]){
    const tab=el('button','');
    tab.type='button';tab.textContent=name;tab.onclick=()=>open(key);
    tab.id='ms-'+key;tab.dataset.tab=key;tab.role='tab';tabs.append(tab);
    views.set(key,{tab});
  }
  function register(key,options){Object.assign(views.get(key),options)}
  const allowed=key=>views.get(key).enabled?.();
  function trigger(b){
    b.dataset.msToggle='';b.setAttribute('aria-controls',side.id);b.ariaExpanded=String(!!current());
    b.onclick=async()=>{
      if(current())return close();
      if(last&&allowed(last))return open(last,b);
      if(!allowed('members'))return open('files',b);
      if(!allowed('files')||!views.get('members').preferFiles?.())return open('members',b);
      // Use the visible list's first read. Any explicit choice made while
      // waiting wins, including leaving the list and coming back to it.
      const loading=open('files',b),focus=document.activeElement;
      last=undefined;
      const hasFiles=await loading;
      if(hasFiles===undefined||last||current()!=='files')return;
      if(!hasFiles&&focus===document.activeElement)open('members',b);
      else last='files';
    };
    return b;
  }
  function opened(on){
    for(const b of document.querySelectorAll('[data-ms-toggle]'))b.ariaExpanded=String(on);
    window.dispatchEvent(new Event('resize'));
  }
  function sync(){
    for(const [key,v] of views){
      const selected=current()===key;
      v.tab.disabled=!selected&&!allowed(key);
      v.tab.ariaSelected=String(selected);v.tab.tabIndex=selected?0:-1;
      if(v.panel)v.panel.hidden=!selected;
    }
  }
  function present(key,panel,from){
    const view=views.get(key),before=current();
    if(!before)origin=from||document.activeElement;
    else if(from&&!side.contains(from))origin=from;
    if(before&&key!==before)views.get(before).suspend?.();
    if(view.panel!==panel){
      view.panel=panel;
      panel.id||='ms-view-'+key;panel.role='tabpanel';
      panel.setAttribute('aria-labelledby',view.tab.id);view.tab.setAttribute('aria-controls',panel.id);
      side.append(panel);
    }
    root.dataset.side=last=key;
    sync();
    if(!before)opened(true);
  }
  function open(key,from){
    if(!allowed(key))return;
    if(current()===key){last=key;return}
    const retain=tabs.contains(document.activeElement);
    const result=views.get(key).open(from);
    if(retain)views.get(key).tab.focus({preventScroll:true});
    return result;
  }
  function close(){
    if(!current())return;
    const back=side.contains(document.activeElement);
    views.get(current()).suspend?.();
    delete root.dataset.side;
    for(const v of views.values()){
      if(v.panel)v.panel.hidden=true;
      v.release?.();
      if(!v.panel?.isConnected)v.panel=null;
    }
    opened(false);
    if(back&&origin?.isConnected)origin.focus({preventScroll:true});
    origin=null;
  }
  // Returning from a participant, a file or a review should expose the
  // destination. Keep the side view beside it where both fit.
  function revealConversation(){
    if(!current())return;
    if(matchMedia('(max-width:760px)').matches)close();
    else if(root.classList.contains('mp-wide'))MioPreview.returnToDesk();
  }
  // Coalesce focus and selection changes during a split, swap or restore.
  function follow(){
    MioShells.follow();
    if(!current()||frame)return;
    frame=requestAnimationFrame(()=>{
      frame=0;
      const key=current();
      if(!key)return;
      if(!allowed(key)){
        const next=['files','members'].find(allowed);
        return next?open(next):close();
      }
      sync();views.get(key).follow?.();
    });
  }
  tabs.onkeydown=e=>{
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
    e.preventDefault();
    const all=[...tabs.children].filter(t=>!t.disabled);
    const i=all.indexOf(e.target),n=all.length;
    const next=e.key==='Home'?0:e.key==='End'?n-1:(i+(e.key==='ArrowLeft'?-1:1)+n)%n;
    open(all[next].dataset.tab);
  };
  document.addEventListener('keydown',e=>{
    if(e.key!=='Escape'||!current()||e.isComposing||e.defaultPrevented||document.body.classList.contains('modal-open')||
      document.querySelector('dialog[open],:popover-open')||e.target.closest?.('textarea,input,[contenteditable=true],.mw-mount'))return;
    e.preventDefault();e.stopImmediatePropagation();
    if(root.classList.contains('mp-wide'))MioPreview.returnToDesk();
    else close();
  },true);
  const grip=el('div','ms-grip');
  grip.tabIndex=0;grip.role='separator';grip.ariaOrientation='vertical';grip.ariaLabel='调整侧栏宽度';
  const width='mio.side.width';
  const size=w=>root.style.setProperty('--mio-side-width',Math.round(w)+'px');
  const saved=Number(localStorage.getItem(width));
  if(saved)size(saved);
  const save=()=>{localStorage.setItem(width,String(side.offsetWidth));size(side.offsetWidth)};
  grip.onpointerdown=e=>{if(e.button===0)grip.setPointerCapture(e.pointerId)};
  grip.onpointermove=e=>{if(grip.hasPointerCapture(e.pointerId))size(innerWidth-e.clientX)};
  grip.onlostpointercapture=save;
  grip.ondblclick=()=>{localStorage.removeItem(width);root.style.removeProperty('--mio-side-width')};
  grip.onkeydown=e=>{
    if(!['ArrowLeft','ArrowRight'].includes(e.key))return;
    e.preventDefault();size(side.offsetWidth+(e.key==='ArrowLeft'?32:-32));save();
  };
  const hide=button('收起侧栏','x',close);hide.className='ms-close';
  head.append(tabs,hide);side.append(grip,head);document.body.append(side);
  return {register,trigger,open,present,current,close,revealConversation,follow};
})();
