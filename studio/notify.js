// Consume the same rows as the inbox, even when the inbox is off screen.
window.MioNotify=(()=>{
  const channel=window.webkit?.messageHandlers?.mioNotify;
  if(!channel)return;
  const key='mio.notifications',root=document.documentElement;
  const seen=new Set();
  let since=0,loaded=false,target,approvals=new Map();
  const enabled=()=>localStorage.getItem(key)!=='off';
  document.addEventListener('DOMContentLoaded',()=>{
    const form=document.getElementById('settings-form');
    const row=document.createElement('label'),toggle=document.createElement('input');
    row.className='settings-section performance-settings-section';
    row.dataset.i18nSkip='';
    toggle.id='mio-notifications';
    toggle.type='checkbox';toggle.setAttribute('switch','');toggle.checked=enabled();
    row.append('系统通知',toggle);
    form.querySelector('.performance-settings-section').before(row);
    // The workspace's submit handler closes the dialog only after validation.
    form.addEventListener('submit',()=>{
      if(state.settingsOpen||toggle.checked===enabled())return;
      localStorage.setItem(key,toggle.checked?'on':'off');
      since=toggle.checked?Date.now():0;
    });
    new MutationObserver(()=>{if(!state.settingsOpen)toggle.checked=enabled()})
      .observe(document.getElementById('settings-dialog'),{attributeFilter:['aria-hidden']});
  });

  // Titles can also be generated from the first prompt. Never forward raw
  // errors, permission details, tool arguments or arbitrary answer excerpts.
  function title(name){
    return name&&!/[^\p{L}\p{N} ·.，。！？、：（）()【】_-]|[\w-]{20}|sk-|api[ _-]?key|token|password|secret|密钥|密码|令牌|\b(?:git|sudo|curl|bash|npm|python3?|rm|cat|ssh)\s/iu.test(name)
      ?name.slice(0,64):'Mio';
  }
  function body(kind,line){
    if(kind==='failed')return '本轮未完成，请查看对话。';
    if(kind==='pending'){
      if(/回答|提问|问题/.test(line))return '有问题等你回答。';
      if(/文件|新建|修改|编辑|Write|Edit/.test(line))return '请确认是否允许修改文件。';
      if(/命令|Bash|Shell/.test(line))return '请确认是否允许执行命令。';
      return '有操作等你确认。';
    }
    const sentence=line.split(/(?<=[。！？])/)[0];
    if(/^(?:结论[：:] *)?[\p{Script=Han}，、 ]{0,48}(?:已完成|已修复|已解决|通过|未通过|失败|无误|正常|没有发现问题)[。！]?$/u.test(sentence)
       &&!/(?:密钥|口令|密码|令牌|内容|原文)/.test(sentence))return sentence;
    return '本轮已完成。';
  }
  function viewing(x){
    if(state.settingsOpen)return false;
    if(!MioBoard.route())return MioTalk.currentId()===x.id;
    const session=x.kind==='managed'&&state.sessions.find(s=>s.hostId===x.host&&s.sessionId===x.sessionId);
    const id=session?'codex:'+x.host+':'+getSessionConversationKey(session):x.id;
    return !!(MioWindows.readable(id)||x.native&&MioWindows.readable(x.native));
  }
  function reset(){since=0}
  function update(overview,snapshot=false){
    if(!enabled())return;
    if(root.classList.contains('mio-reconnecting')||getHost('mac')?.online===false||navigator.onLine===false){
      reset();return;
    }
    const baseline=snapshot||!since;
    if(baseline)since=Date.now();
    const previous=approvals;
    approvals=new Map();
    for(const group of overview()){
      if(group.key==='working')continue;
      for(const row of group.rows){
        const {item:x,at,turn,personal}=row;
        if(!personal||x.disconnected)continue;
        const kind=row.pending?'pending':group.key==='returned'?'done':'failed';
        // A Codex reply can outlive its run or appear under another session
        // in the same conversation. Its message ID survives both changes.
        const token=kind==='done'&&row.receiptId
          ?[x.host,kind,row.receiptId].join('\n')
          :[x.id,kind,kind==='done'?at:row.requestId||turn||at].join('\n');
        if(row.pending){
          // Codex may publish the waiting state before its request details.
          // Learning the ID is not another approval in the same turn.
          const prior=previous.get(x.id);
          const same=prior&&prior.turn===turn;
          approvals.set(x.id,{turn,id:row.requestId||(same&&prior.id)});
          if(same&&(!row.requestId||!prior.id)){seen.add(token);continue}
        }
        if(seen.has(token))continue;
        seen.add(token);
        if(baseline||!(at>since))continue;
        const visible=viewing(x);
        if(visible&&!document.hidden&&document.hasFocus())continue;
        channel.postMessage({id:x.id,title:title(row.name),body:body(kind,row.description),viewing:visible});
      }
    }
  }
  return {reset,update,
    viewing(id){
      const item=MioTalk.entry(id);
      return item?viewing(item):!state.settingsOpen&&MioTalk.currentId()===id;
    },
    open(id){
      if(loaded)return MioTalk.openNotification(id);
      target=id;
    },
    ready(){
      loaded=true;
      const id=target;
      target=undefined;
      if(id)return MioTalk.openNotification(id);
    }
  };
})();
