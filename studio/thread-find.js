// Find in the focused transcript. The sidebar's search query, the editor
// selection and the Markdown nodes all belong to their existing owners.
window.MioFind=(()=>{
  const root=document.documentElement;
  const bodies='.mi-message>.markdown-body,.mi-message .mi-said,.mi-feedback>.markdown-body,.message>.bubble,.message .mi-said,.mw-watch>.markdown-body';
  // Detached rows have already lost the ancestor used by the search selector.
  const content='.markdown-body,.mi-said,.bubble,.mi-history-note,[data-load-older-transcript]';
  const node=tag=>document.createElement(tag);
  const bar=node('div'),field=node('input'),status=node('span');
  bar.className='mio-find';bar.role='search';bar.dataset.i18nSkip='';
  field.placeholder=field.ariaLabel='在对话里查找';
  field.autocomplete='off';field.spellcheck=false;
  field.setAttribute('autocorrect','off');
  status.role='status';
  function control(icon,label,fn){
    const b=node('button');b.type='button';b.ariaLabel=b.title=label;
    b.append(DualIcon(icon,16));b.onclick=fn;
    b.onmousedown=e=>e.preventDefault();
    return b;
  }
  const prev=control('chevron-up','上一个 (Shift + Enter)',()=>move(-1));
  const next=control('chevron-down','下一个 (Enter)',()=>move(1));
  bar.append(DualIcon('search',16),field,status,prev,next,control('x','关闭 (Esc)',()=>close()));
  let view,timer,rows=[],index=-1,query='',cache;

  function context(){
    if(root.classList.contains('mb-open'))return;
    const split=root.classList.contains('mio-split');
    const pane=split?document.querySelector('.mw-pane.mw-focus'):null;
    if(split&&!pane)return;
    const key=split?MioBoard.focused():window.MioTalk?.selected()||getSessionKey(getSelectedSession());
    if(!key)return;
    const log=pane?pane.querySelector('.mi-log,#session-log,.mw-watch:not([hidden])'):
      document.querySelector(window.MioTalk?.selected()?'.shell>.mi-room:not([hidden]) .mi-log':'#session-log');
    if(!log||log.closest('.mi-fresh'))return;
    if(log.id==='session-log'&&log.dataset.sessionKey!==getSessionKey(getSelectedSession()))return;
    return {log,key,pane,layout:pane?.closest('.mb-layout')};
  }
  function current(){
    const target=context();
    return target?.key===view.key&&target.log===view.log;
  }
  function canOpen(){
    return !!(CSS.highlights&&!document.querySelector('dialog[open]')&&context()?.log.clientHeight);
  }

  // Inline emphasis, syntax spans and links may split one word over many
  // text nodes. Keep UTF-16 offsets for Range, with breaks between blocks.
  function locate(body,pattern){
    const spans=[],matches=[];
    let text='';
    function visit(el){
      if(el.nodeType===Node.TEXT_NODE){
        if(el.length){spans.push({el,start:text.length});text+=el.data}
        return;
      }
      if(el.nodeType!==Node.ELEMENT_NODE||el.matches('button,svg,style,script,[hidden],.markdown-code-header,.mi-files,.katex-mathml'))return;
      const block=el.matches('p,div,br,li,pre,blockquote,th,td,h1,h2,h3,h4,h5,h6');
      if(block)text+='\n';
      for(const child of el.childNodes)visit(child);
      if(block)text+='\n';
    }
    visit(body);
    let i=0;
    for(const hit of text.matchAll(pattern)){
      const from=hit.index,to=from+hit[0].length;
      while(spans[i].start+spans[i].el.length<=from)i++;
      const range=new Range();
      range.setStart(spans[i].el,from-spans[i].start);
      while(spans[i].start+spans[i].el.length<to)i++;
      range.setEnd(spans[i].el,to-spans[i].start);
      matches.push({body,from,range});
    }
    return matches;
  }

  function position(){
    if(!current())return close(false);
    const r=view.log.getBoundingClientRect();
    const left=Math.max(0,r.left),right=Math.min(innerWidth,r.right);
    bar.style.maxWidth=Math.max(0,right-left-16)+'px';
    bar.style.right=Math.max(0,innerWidth-right+8)+'px';
    bar.style.top=Math.max(4,r.top-bar.offsetHeight-2)+'px';
  }
  function reveal(range){
    const quote=range.startContainer.parentElement.closest('details.mt-sent');
    if(quote)quote.open=true;
    const work=range.startContainer.parentElement.closest('details.mi-work');
    if(work&&!work.open)work.mioOpen(true);
    const {log}=view;
    const codex=log.id==='session-log';
    const owner=codex?getTranscriptScrollOwner():log;
    const moveToHit=()=>{
      const hit=range.getClientRects()[0];
      if(!hit)return;
      const viewport=codex?getScrollOwnerViewportRect(owner):log.getBoundingClientRect();
      owner.scrollTop+=(hit.top+hit.bottom-viewport.top-viewport.bottom)/2;
      const box=range.startContainer.parentElement.closest('pre,.markdown-table-wrap');
      if(box&&box.scrollWidth>box.clientWidth){
        const r=box.getBoundingClientRect();
        if(hit.left<r.left||hit.right>r.right)box.scrollLeft+=(hit.left+hit.right-r.left-r.right)/2;
      }
    };
    if(!codex){
      moveToHit();
      // A just-prepended page can resize before the browser fires scroll.
      // Update ConversationView's follow flag before it snaps to the end.
      if(log.mioHistory)log.onscroll();
      return;
    }
    // Use the same detach/restore fence as the upstream search navigator.
    const machine=getTranscriptScrollMachine(owner);
    machine.beginTrustedInteraction();
    noteMessageReadProgrammaticScroll();
    machine.withProgrammaticScroll(moveToHit);
    machine.settleTrustedInteraction();
    setTranscriptUserDetached(log.dataset.sessionKey,machine.state().mode==='detached');
  }
  function paint(jump){
    const hit=rows[index],{log,loading,error}=view;
    const head=hit?.body.parentElement.querySelector(':scope > .mio-delivery-head');
    if(view.disclosed!==head){
      if(view.disclosed)view.disclosed.ariaExpanded='false';
      view.disclosed=head?.ariaExpanded==='false'?head:null;
      if(view.disclosed)head.ariaExpanded='true';
    }
    const partial=log.id==='session-log'?!state.fullTranscriptLoaded.has(log.dataset.sessionKey):
      !log.mioHistory?.older.hidden||log.querySelector('.mi-history-note')?.textContent;
    const scope=loading?'查找中':error||partial?'仅已加载':'';
    status.title=error||scope;
    status.textContent=!query?'':[scope,hit?(index+1)+' / '+rows.length:loading?'':'无结果'].filter(Boolean).join(' · ');
    prev.disabled=next.disabled=!hit;
    if(!hit){CSS.highlights.delete('mio-find-active');return}
    CSS.highlights.set('mio-find-active',new Highlight(hit.range));
    if(jump)reveal(hit.range);
  }
  function scan(){
    clearTimeout(timer);timer=null;
    if(!current())return close(false);
    const changed=query!==field.value;
    // Words said along the way are part of the conversation, folded or not.
    for(const work of view.log.querySelectorAll('.mi-work'))work.mioWords(!!field.value);
    // Expanding Codex history calls scan before the mutation callback runs.
    const pending=observer.takeRecords();
    if(changed){query=field.value;cache=new WeakMap()}
    else invalidate(pending);
    const before=changed?null:rows[index];
    rows=[];
    if(query){
      const pattern=new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'giu');
      const all=new Highlight();
      for(const body of view.log.querySelectorAll(bodies)){
        if(!cache.has(body))cache.set(body,locate(body,pattern));
        for(const match of cache.get(body)){rows.push(match);all.add(match.range)}
      }
      CSS.highlights.set('mio-find-match',all);
    }else CSS.highlights.delete('mio-find-match');
    const selected=view.selection;
    const keep=before?rows.findIndex(m=>m.body===before.body&&m.from===before.from):
      selected?.toString()===query?rows.findIndex(m=>m.range.compareBoundaryPoints(Range.START_TO_START,selected)===0):-1;
    index=keep>=0?keep:Math.min(before?index:0,rows.length-1);
    paint(!before);
  }
  function move(by){
    if(!view)return;
    if(query!==field.value){search();return}
    if(timer)scan();
    if(!rows.length)return;
    index=(index+by+rows.length)%rows.length;
    paint(true);
  }

  // ConversationView owns both the local pages and any original CLI history.
  // Read one page at a time while the same search remains open.
  async function expand(target){
    const {log}=target,history=log.mioHistory;
    if(target.loading||target.error||!query)return;
    if(log.id==='session-log'){
      if(log.querySelector('[data-load-older-transcript]')){
        const session=getSelectedSession();
        state.transcriptVisibleLimits.set(log.dataset.sessionKey,getTranscriptForSession(session).length);
        renderTranscript(session,{preserveScroll:true});
        scan();
      }
      return;
    }
    if(!history||history.older.hidden)return;
    target.loading=true;target.error='';paint(false);
    try{
      while(view===target&&field.value&&!history.older.hidden){
        await history.earlier();
        await new Promise(requestAnimationFrame);
      }
    }catch(e){target.error=e.message}
    finally{
      target.loading=false;
      if(view===target)scan();
    }
  }
  function search(){
    scan();
    if(view)expand(view);
  }
  function invalidate(records){
    let changed=false;
    function touch(body){cache?.delete(body);changed=true}
    for(const {target,type,addedNodes,removedNodes} of records){
      if(target===root||target===view.pane)continue;
      const el=target.nodeType===Node.TEXT_NODE?target.parentElement:target;
      const body=el?.closest(bodies);
      if(body){touch(body);continue}
      if(el===view.log.mioHistory?.older){
        changed||=!view.loading&&!el.disabled;
        continue;
      }
      if(el?.closest('.mi-history-note'))changed=true;
      if(type!=='childList')continue;
      // Moving a row collapses its DOM ranges even when its text is unchanged.
      for(const child of [...addedNodes,...removedNodes]){
        if(child.nodeType!==Node.ELEMENT_NODE)continue;
        if(child.matches(content))touch(child);
        child.querySelectorAll(content).forEach(touch);
      }
    }
    return changed;
  }
  const observer=new MutationObserver(records=>{
    if(!current())return close(false);
    if(!query)return;
    const changed=invalidate(records);
    if(timer||!field.value)return;
    if(changed)timer=setTimeout(search,100);
    else if(records.some(r=>r.attributeName==='data-session-key'))paint(false);
  });
  const resize=new ResizeObserver(()=>{if(view)position()});
  function open(term){
    if(!canOpen())return false;
    if(view&&!current())close(false);
    if(!view){
      view=context();view.previous=document.activeElement;
      const selected=getSelection();
      if(!selected.isCollapsed&&view.log.contains(selected.anchorNode)&&view.log.contains(selected.focusNode)){
        view.selection=selected.getRangeAt(0).cloneRange();
        if(!selected.toString().includes('\n'))field.value=selected.toString();
      }
      document.body.append(bar);position();
      observer.observe(view.log,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['data-session-key','hidden']});
      const older=view.log.mioHistory?.older;
      if(older)observer.observe(older,{attributes:true,attributeFilter:['disabled']});
      observer.observe(root,{attributes:true,attributeFilter:['class']});
      if(view.pane)observer.observe(view.pane,{attributes:true,attributeFilter:['class'],childList:true});
      resize.observe(view.log);
      view.layout?.addEventListener('scroll',position);
      window.addEventListener('resize',position);
    }
    if(term)field.value=term;
    search();
    field.focus({preventScroll:true});field.select();
    return true;
  }
  function close(restore=true){
    if(!view)return;
    if(view.disclosed)view.disclosed.ariaExpanded='false';
    const {previous,selection,layout,log}=view;
    const focus=restore&&bar.contains(document.activeElement);
    observer.disconnect();resize.disconnect();clearTimeout(timer);timer=null;
    window.removeEventListener('resize',position);
    layout?.removeEventListener('scroll',position);
    CSS.highlights.delete('mio-find-match');CSS.highlights.delete('mio-find-active');
    for(const work of log.querySelectorAll('.mi-work'))work.mioWords(false);
    bar.remove();field.value=query='';view=cache=null;rows=[];index=-1;
    if(focus){
      previous?.focus({preventScroll:true});
      if(selection&&log.contains(selection.commonAncestorContainer)){
        const s=getSelection();s.removeAllRanges();s.addRange(selection);
      }
    }
  }
  field.oninput=field.oncompositionend=e=>{
    clearTimeout(timer);
    timer=e.isComposing?null:setTimeout(search,110);
  };
  window.addEventListener('keydown',e=>{
    if(e.isComposing||e.defaultPrevented)return;
    if((e.metaKey||e.ctrlKey)&&!e.shiftKey&&!e.altKey&&e.key.toLowerCase()==='f'){
      if(!open())return;
    }else if(view&&e.key==='Escape'&&!document.querySelector('dialog[open]'))close();
    else if(view&&e.target===field&&e.key==='Enter')move(e.shiftKey?-1:1);
    else return;
    e.preventDefault();e.stopImmediatePropagation();
  },true);
  return {open,close,canOpen,where:()=>context()?.key};
})();
