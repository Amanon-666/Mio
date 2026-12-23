// A view of a running PTY. Its CLI remains the only writer. The normal
// transcript reader supplies Markdown, file previews and Codex live events.
window.MioTerminalView=function({pane,session,node,api,visibleReply,changed,label}){
  const {started,profileName}=pane.launch;
  const thread=pane.launch.historyThread||pane.launch.thread;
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
  reader.update(session||{hostId:pane.card.host,cwd:pane.launch.cwd,sessionId:pane.key},{},!!session);

  function controls(){
    const sending=input.readOnly;
    MioComposer.actions(send,null,null,{busy:false,disabled:sending||!input.value.trim(),sending});
  }
  controls();
  input.oninput=()=>{
    notice.hidden=true;
    controls();
    if(!CSS.supports('field-sizing','content')){
      input.style.height='auto';input.style.height=input.scrollHeight+'px';
    }
  };
  input.onkeydown=e=>{
    if(e.isComposing||e.keyCode===229||e.key!=='Enter'||e.shiftKey||e.altKey)return;
    e.preventDefault();
    if(!send.disabled)form.requestSubmit();
  };
  form.onsubmit=async e=>{
    e.preventDefault();
    if(send.disabled)return;
    input.readOnly=true;notice.hidden=true;controls();
    try{
      await api('terminal-prompt',{...target,input:input.value.trim()});
      input.value='';input.style.height='';
    }catch(error){
      notice.textContent=error.message;notice.hidden=false;
    }finally{
      input.readOnly=false;controls();
      if(!room.hidden&&pane.el.classList.contains('mw-focus'))input.focus();
    }
  };
  function show(open){
    room.hidden=!open;
    pane.el.classList.toggle('mw-dialog-pane',open);
    if(open)input.focus({preventScroll:true});
  }
  return {thread,started,reader,show,input,focus:()=>input.focus({preventScroll:true}),
    setVisible(visible){
      // Inactive Dockview tabs retain their dimensions. Let the history
      // reader's resize observer pause and catch up once on reveal. Live
      // Codex sessions use their own event subscription instead of polling.
      if(!session&&log.hidden===visible)log.hidden=!visible;
    },
    output(chunk){
      // Cursor/focus escape codes alone do not indicate a new message.
      if(chunk.reset||chunk.herdr?.state==='done'||chunk.data?.includes('\n'))reader.invalidate();
    },
    close(){
      show(false);reader.close();room.remove();
    }};
};
