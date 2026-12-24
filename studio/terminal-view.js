// A view of a running PTY. Its CLI remains the only writer. The normal
// transcript reader supplies Markdown, file previews and Codex live events.
window.MioTerminalView=function({pane,draft,session,node,api,visibleReply,changed,label}){
  const {profileName}=pane.launch;
  const {started,thread}=draft;
  const target={id:pane.key,thread,started};
  const room=node('section','mi-room mw-native'),log=node('div','mw-watch mw-transcript');
  const historyNote=node('small','mi-history-note');
  const bottom=node('div','mi-bottom'),form=node('form','mi-write');
  const input=node('textarea','mi-input'),bar=node('div','mi-bar');
  const source=node('span','mi-account',profileName?label+' · '+profileName:label),send=node('button','mi-button mi-send');
  const notice=node('small','mi-history-note');
  notice.hidden=true;notice.role='status';
  room.ariaLabel='终端对话';
  input.ariaLabel='发到当前终端';input.rows=1;input.maxLength=8000;
  input.placeholder=MioComposer.placeholder(false,false,null,true);
  source.prepend(DualIcon('square-terminal',14));
  send.append(DualIcon('arrow-up',17));
  const gauge=MioComposer.gauge();
  bar.append(source,send);form.append(input,bar,gauge);bottom.append(historyNote,notice,form);
  room.append(log,bottom);pane.el.append(room);
  async function history(){
    const {messages,notice,more,context,metrics}=await api('terminal-history',target);
    MioComposer.context(gauge,context?.used,context?.window,metrics);
    historyNote.textContent=notice||(more?'显示最近 '+messages.length+' 条消息':!messages.length?'还没有可读记录，请查看终端。':'');
    return {transcript:messages.map(({role,text})=>({speaker:role,text}))};
  }
  const reader=MioStream.preview(log,visibleReply,changed,{
    history:session?null:history,usage:runtime=>MioComposer.codexContext(gauge,session,runtime)
  });
  reader.resumeAt=draft.position;
  reader.update(session||{hostId:pane.card.host,cwd:pane.launch.cwd,sessionId:pane.key},{},!!session);

  function syncDraft(){
    const sending=!!draft.pending;
    input.readOnly=sending;
    if(input.value!==draft.text)input.value=draft.text;
    notice.textContent=draft.error||'';notice.hidden=!draft.error;
    MioComposer.actions(send,null,null,{busy:false,disabled:sending||!input.value.trim(),sending});
    if(!CSS.supports('field-sizing','content')){
      input.style.height='auto';input.style.height=input.scrollHeight+'px';
    }
  }
  draft.sync=syncDraft;
  syncDraft();
  input.oninput=()=>{
    draft.text=input.value;draft.error='';
    syncDraft();
  };
  input.onkeydown=e=>{
    if(e.isComposing||e.keyCode===229||e.key!=='Enter'||e.shiftKey||e.altKey)return;
    e.preventDefault();
    if(!send.disabled)form.requestSubmit();
  };
  form.onsubmit=async e=>{
    e.preventDefault();
    if(send.disabled||draft.pending)return;
    const submitted=input.value;
    draft.pending=true;draft.error='';syncDraft();
    try{
      await api('terminal-prompt',{...target,input:submitted.trim()});
      if(draft.text===submitted)draft.text='';
    }catch(error){
      draft.error=error.message;
    }finally{
      // The wall may have been closed and reopened during delivery.
      draft.pending=false;draft.sync?.();
      if(document.activeElement===send)input.focus();
    }
  };
  function show(open){
    setVisible(open&&pane.painting!==false);
    room.hidden=!open;
    pane.el.classList.toggle('mw-dialog-pane',open);
    if(open)input.focus({preventScroll:true});
  }
  function setVisible(visible){
    // Keep the Codex subscription alive in a background tab. Pause only
    // drawing. A local history reader also stops polling while hidden.
    if(!visible&&log.clientHeight)draft.position=isTranscriptPinnedToBottom(log)?null:
      {anchor:captureViewportAnchor(log),offset:log.scrollTop};
    reader.setPainting(visible);
    if(!session)log.hidden=!visible;
  }
  return {draft,reader,show,input,setVisible,focus:()=>input.focus({preventScroll:true}),
    output(chunk){
      // Cursor/focus escape codes alone do not indicate a new message.
      if(chunk.reset||chunk.herdr?.state==='done'||chunk.data?.includes('\n'))reader.invalidate();
    },
    close(){
      delete draft.sync;
      show(false);reader.close();room.remove();
    }};
};
