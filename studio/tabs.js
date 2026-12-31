// The tab in use, whichever side of the window it is on. The Mac menu asks
// here first and closes the window only when no tab was left to close.
window.MioTabs=(()=>{
  const root=document.documentElement;
  let place='desk';
  // A click does not focus a button in WebKit. Remember where the last one
  // landed instead, and follow the keyboard once someone types elsewhere.
  const note=el=>{
    if(el?.closest?.('.sh'))place='shell';
    else if(el?.closest?.('.ms-side'))place='side';
    else if(el?.closest?.('.shell'))place='desk';
  };
  addEventListener('pointerdown',e=>note(e.target),true);
  addEventListener('keydown',e=>{
    if(!e.metaKey&&!e.ctrlKey&&!['Meta','Control','Shift','Alt'].includes(e.key))note(e.target);
  },true);
  // A document shown in a frame keeps its own events. Only the focus tells.
  addEventListener('blur',()=>setTimeout(()=>{
    if(document.activeElement?.tagName==='IFRAME')note(document.activeElement);
  }));
  const beside=()=>MioSide.current()==='files'&&(place==='side'||root.classList.contains('mp-wide'));

  // Whatever covers the tabs goes first, the way Escape would take it.
  function uncover(){
    const popup=[...document.querySelectorAll(':popover-open')].at(-1);
    if(popup){popup.hidePopover();return true}
    const dialog=[...document.querySelectorAll('dialog[open]')].at(-1);
    if(dialog){
      if(dialog.dispatchEvent(new Event('cancel',{cancelable:true})))dialog.close();
      return true;
    }
    if(!document.body.classList.contains('modal-open'))return false;
    document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}));
    return true;
  }
  const close=()=>uncover()||place==='shell'&&MioShells.close()||beside()&&MioPreview.closeTab()||MioBoard.closeTab();
  function step(by){
    if(document.querySelector('dialog[open]')||document.body.classList.contains('modal-open'))return false;
    return place==='shell'&&MioShells.step(by)||beside()&&MioPreview.stepTab(by)||MioBoard.stepTab(by);
  }
  addEventListener('keydown',e=>{
    if(e.key!=='Tab'||!e.ctrlKey||e.metaKey||e.altKey||e.isComposing||!step(e.shiftKey?-1:1))return;
    e.preventDefault();e.stopImmediatePropagation();
  },true);
  return {close,step};
})();
