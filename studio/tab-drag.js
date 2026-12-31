// Dockview moves tabs with pointer events, but starts after five pixels and
// waits for a release that WebKit does not always deliver: a native menu, a
// window drag or another app can take it. The next plain move would then pick
// the tab up again. Watch each press on a header or a divider until it ends.
window.MioTabDrag=(dock,view)=>{
  const reach=12,margin=28,grace=120;
  let press,timer;
  function done(){clearTimeout(timer);timer=0;press=null}
  function cancel(){
    if(!press)return;
    const pointerId=press.id;
    done();
    document.dispatchEvent(new PointerEvent('pointercancel',{pointerId,bubbles:true}));
  }
  window.addEventListener('pointerdown',e=>{
    cancel();
    if(e.defaultPrevented||e.button!==0||e.pointerType==='touch'||!dock.contains(e.target))return;
    const head=e.target.closest('.dv-tabs-and-actions-container');
    if(!head&&!e.target.closest('.dv-sash'))return;
    if(head&&e.target.closest('button,input,summary'))return;
    // A tab or group with nowhere to go stays put.
    const alone=view().groups.length<2&&(!e.target.closest('.dv-tab')||view().totalPanels<2);
    press={id:e.pointerId,x:e.clientX,y:e.clientY,head,alone,moving:!head};
  },true);
  window.addEventListener('pointermove',e=>{
    if(!press||e.pointerId!==press.id)return;
    if(!(e.buttons&1)){
      // WebKit reads the buttons late, so the end of a quick drag can look
      // released already. Give its pointerup a moment before giving up.
      timer||=setTimeout(cancel,grace);
      e.stopImmediatePropagation();
      return;
    }
    clearTimeout(timer);timer=0;
    if(press.moving)return;
    if(press.alone||Math.hypot(e.clientX-press.x,e.clientY-press.y)<reach)e.stopImmediatePropagation();
    else press.moving=true;
  },true);
  // Dockview releases its pending drag on window bubble. If a control eats
  // pointerup, keep the press so the next move or press can cancel it too.
  for(const type of ['pointerup','pointercancel'])window.addEventListener(type,e=>{if(e.pointerId===press?.id)done()});
  window.addEventListener('contextmenu',cancel,true);
  // Focus moving into a frame of this page also blurs the window.
  window.addEventListener('blur',()=>{if(!document.hasFocus())cancel()});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)cancel()});
  window.addEventListener('keydown',e=>{
    if(e.key!=='Escape'||!press?.head||!press.moving)return;
    e.preventDefault();e.stopImmediatePropagation();cancel();
  },true);
  // Sorting tabs drifts a little off the row. Offer a split only once the
  // pointer has clearly left it.
  function sorting({clientY}){
    if(!press?.head)return false;
    const {top,bottom}=press.head.getBoundingClientRect();
    return clientY>top-margin&&clientY<bottom+margin;
  }
  return {sorting};
};
// Where a dragged conversation lands, the same way for a sidebar row and a
// tab. Over a tab row it goes into the gap under the pointer. Inside a window
// it joins those tabs, unless the pointer is near an edge: then it splits off
// to that side. The edge band matches Dockview's activationSize in windows.js.
MioTabDrag.edge=.25;
MioTabDrag.labels={center:'叠成标签页',tab:'插入标签',left:'分到左侧',right:'分到右侧',top:'分到上方',bottom:'分到下方'};
MioTabDrag.zone=({x,y,box,head,tabs=[]})=>{
  const inside=r=>r&&x>=r.left&&x<=r.right&&y>=r.top&&y<=r.bottom;
  if(inside(head)){
    let index=tabs.findIndex(t=>x<t.left+(t.right-t.left)/2);
    if(index<0)index=tabs.length;
    const at=index<tabs.length?tabs[index].left:tabs.length?tabs.at(-1).right:head.left+8;
    const inset=Math.min(7,(head.bottom-head.top)/4);
    return {position:'center',index,label:MioTabDrag.labels.tab,
      area:{left:at-1,top:head.top+inset,width:2,height:head.bottom-head.top-inset*2},line:true};
  }
  if(!inside(box))return null;
  const width=box.right-box.left,height=box.bottom-box.top;
  const px=(x-box.left)/Math.max(1,width),py=(y-box.top)/Math.max(1,height);
  const [[side,near]]=[['left',px],['right',1-px],['top',py],['bottom',1-py]].sort((a,b)=>a[1]-b[1]);
  const position=near<MioTabDrag.edge?side:'center';
  const area={left:box.left,top:box.top,width,height};
  if(position==='right')area.left+=width/2;
  if(position==='bottom')area.top+=height/2;
  if(position==='left'||position==='right')area.width/=2;
  if(position==='top'||position==='bottom')area.height/=2;
  return {position,area,label:MioTabDrag.labels[position]};
};
