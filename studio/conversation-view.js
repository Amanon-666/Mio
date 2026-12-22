// Claude Code and Antigravity use the same conversation surface. The relay
// owns the turn even while its view is hidden or the page is reloading.
window.MioConversationView=function({node,button,api,face,names,tools,composer,start,context,open,notify,remember,details,materialize,member,menu,moreMenu,pane,drafts,unmount,renderOverview,connectionLine,clock}){
  const root=document.documentElement;
  const shell=document.querySelector('.shell');
  const main=node('section','mi-room');
  main.dataset.i18nSkip='';
  main.ariaLabel='对话';
  main.hidden=true;
  (pane?.el||shell).append(main);
  const header=node('header','mi-heading detail-header');
  const sidebar=button('切换侧栏','panel-left',()=>document.getElementById('toggle-navigator-button').click());
  const title=node('h2'),project=node('span','mi-folder'),symbol=node('span','mi-avatar');
  const buttons=tools(()=>item);
  const options=button('更多操作','ellipsis',()=>moreMenu(item,options));
  header.append(sidebar,symbol,title,project,buttons,options);
  if(pane)pane.actions.prepend(buttons,options);
  const log=node('div','mi-log'),body=node('div','mi-thread'),list=node('div','mi-messages');
  const older=button('查看之前的消息','history',earlier,true);
  const welcome=node('div','mi-welcome');
  const note=node('small','mi-history-note');
  const status=node('div','mi-live');
  const pulse=node('button','mi-pulse'),work=node('span','mi-now'),timer=node('time'),quiet=node('span','mi-quiet');
  const avatar=node('span','mi-signal');
  work.role='status';timer.ariaHidden='true';
  pulse.type='button';
  pulse.append(avatar,work,timer,quiet,DualIcon('chevron-down',14));
  status.append(pulse);status.hidden=true;
  pulse.onclick=()=>{
    const v=entries.get(messages.at(-1)?.seq)?.activity;
    if(!v)return;
    if(!v.detail.open||!v.manual){v.manual=true;v.detail.open=true;v.detail.classList.remove('mi-activity-auto')}
    else v.detail.open=false;
    pulse.ariaExpanded=String(v.detail.open);
    if(v.detail.open)(v.rows.at(-1)?.el||v.detail).scrollIntoView({block:'nearest',inline:'nearest'});
    else toBottom(true);
  };
  const footer=node('div','mi-bottom');
  const overview=node('section','mi-fresh-tasks');overview.hidden=true;overview.ariaLabel='对话进度';
  const expandedTasks=new Set();
  const bottom=button('回到最新消息','arrow-down',()=>toBottom(true));
  bottom.classList.add('mi-bottom-link');
  bottom.hidden=true;
  const preview=node('div','mi-original'),error=node('div','mi-error'),approval=node('div','mi-approval');
  error.role='alert';
  const connection=node('div','mi-connection');connection.role='status';connection.hidden=true;
  const form=node('form','mi-write');
  const input=node('textarea','mi-input');
  input.rows=1;input.spellcheck=false;input.ariaLabel='消息';input.maxLength=64000;
  const filelist=node('div','mi-files'),bar=node('div','mi-bar'),account=node('span','mi-account');
  const choose=button('选择助手与登录','',()=>start.assistants(item,choose,updateDraft));
  const folder=button('选择项目','',()=>start.folder(item,folder,updateDraft));
  choose.classList.add('mi-choose-agent');folder.classList.add('mi-project');
  function updateDraft(reset=false){
    if(reset){
      draft.model='';draft.effort='';draft.changed=false;draft.models=null;item.modelName='';
    }
    choose.replaceChildren(face(item,18),node('span','',[names[item.provider],item.mioSourceName||item.profileName].filter(Boolean).join(' · ')),DualIcon('chevron-down',13));
    folder.replaceChildren(DualIcon('folder',19),node('span','',pathLeaf(item.cwd)||'选择项目'),DualIcon('chevron-down',15));
    folder.title=item.cwd||'选择项目';
    identity(item);
    stash();
    input.focus();
  }
  const add=button('添加文件','plus',()=>picker.click());
  const picker=node('input');picker.hidden=true;picker.type='file';picker.multiple=true;
  const model=button('模型与思考强度','',chooseModel);
  model.classList.add('mi-model');
  const send=button('发送','arrow-up');
  send.type='submit';send.classList.add('mi-send');
  const stop=button('停止当前任务','',async()=>{
    stop.disabled=true;
    const id=item.id;
    try{await api('stop',{id,seq:messages.at(-1)?.seq})}
    catch(e){if(id===item?.id)warn(e)}
    finally{stop.disabled=false}
  });
  stop.classList.add('mi-stop');
  const target=composer(()=>item,input,refresh);
  bar.append(add,target.button,account,choose,model,stop,send);
  form.append(picker,filelist,target.chips,target.timeline.quote,input,bar);
  body.append(note,older,welcome,list);
  log.append(body);
  footer.append(bottom,folder,status,approval,error,preview,connection,form);
  function place(){
    const events=target.timeline.place(list);
    if(hasEvents!==!!events){hasEvents=!!events;refresh()}
    welcome.hidden=!!events||!!messages.length;
    if(!welcome.hidden&&item?.kind==='history')welcome.textContent='没有可预览的正文';
    toBottom();
  }
  target.timeline.listen(place);
  main.append(header,log,footer,overview);
  const entries=new Map();
  const labels={low:'低',medium:'中',high:'高',xhigh:'特高',extra:'特高',max:'最高',minimal:'最低',none:'关闭'};
  let item,draft,messages=[],more=false,follow=true,load=0,displayedAsk,loaded=false;
  let originalBefore=null,originalLoaded=false,hasEvents=false,approvalDiff,overviewClock,transferPosition;
  function refreshOverview(){
    const fresh=item?.kind==='draft'&&!pane&&renderOverview;
    overview.hidden=!fresh||!renderOverview(overview,expandedTasks);
    if(!overview.hidden&&!overviewClock)overviewClock=setInterval(refreshOverview,10000);
    if(overview.hidden&&overviewClock){clearInterval(overviewClock);overviewClock=null}
  }
  function warn(e){
    error.textContent=e?.message||e||'';
  }
  function toBottom(force){
    if(force)follow=true;
    if(follow){log.scrollTop=log.scrollHeight;bottom.hidden=true}
  }
  log.onscroll=()=>{
    follow=log.scrollHeight-log.clientHeight-log.scrollTop<56;
    bottom.hidden=follow||!messages.length;
  };
  const size=new ResizeObserver(()=>{if(item&&main.offsetWidth)toBottom()});
  size.observe(body);
  // Native textarea sizing avoids a synchronous layout on every keystroke.
  const intrinsic=CSS.supports('field-sizing','content');
  function fit(){
    if(intrinsic)return;
    input.style.height='auto';
    input.style.height=Math.max(38,Math.min(input.scrollHeight,innerHeight*.31))+'px';
  }
  function stash(){
    if(!item)return;
    if(item.kind==='draft')sessionStorage.setItem('mio.fresh.'+item.id,JSON.stringify(item));
    if(draft.text)sessionStorage.setItem('mio.draft.'+item.id,draft.text);
    else sessionStorage.removeItem('mio.draft.'+item.id);
  }
  function redrawFiles(){
    filelist.replaceChildren();
    for(const file of draft.files){
      const chip=button('移除 '+file.name,'',()=>{
        draft.files=draft.files.filter(f=>f!==file);redrawFiles();refresh();input.focus();
      });
      chip.append(DualIcon('paperclip',14),node('span','',file.name),DualIcon('x',13));
      filelist.append(chip);
    }
  }
  function attach(files){
    if(!item||draft.pending)return;
    if(target.active())return warn('直接发给成员时只支持文字，附件可在对方的对话中发送。');
    for(const file of files){
      draft.files.push({fileId:crypto.randomUUID(),fileObject:file,name:file.name,size:file.size,mime:file.type||'application/octet-stream'});
    }
    redrawFiles();refresh();input.focus();
  }
  picker.onchange=()=>{attach(picker.files);picker.value=''};
  form.onpaste=e=>{
    if(e.clipboardData?.files.length){e.preventDefault();attach(e.clipboardData.files)}
  };
  main.ondragover=e=>{
    if(!e.dataTransfer.types.includes('Files'))return;
    e.preventDefault();form.classList.add('mi-drop');
  };
  main.ondragleave=e=>{if(!main.contains(e.relatedTarget))form.classList.remove('mi-drop')};
  main.ondrop=e=>{
    form.classList.remove('mi-drop');
    if(e.dataTransfer.files.length){e.preventDefault();attach(e.dataTransfer.files)}
  };
  input.oninput=()=>{
    draft.text=input.value;
    if(error.textContent)warn('');
    stash();fit();canSend();
  };
  input.onkeydown=e=>{
    if(e.isComposing||e.keyCode===229||e.key!=='Enter'||e.shiftKey||e.defaultPrevented)return;
    e.preventDefault();
    if(!e.repeat&&!send.disabled&&!send.hidden)form.requestSubmit();
  };
  const desktop=()=>item?.kind==='history'&&item.source==='Antigravity'&&!item.active&&item.cwd;
  const running=()=>['working','thinking','approval','busy'].includes(item?.state);
  async function chooseModel(){
    const d=draft,{id,provider,profileId,configId,mioSourceId}=item;
    const box=menu(model,'mi-models');
    if(!box)return;
    const info=node('div','mi-hint',[names[item.provider],item.mioSourceName||item.profileName||(item.provider==='codex'?'网关默认':'当前登录'),item.configName].filter(Boolean).join(' · '));
    const pending=node('div','mi-hint','正在读取可用模型…');
    box.append(info,pending);
    let rows;
    try{
      rows=d.models||(await api('models',{provider,id:item.kind==='chat'?id:undefined,profileId,configId,mioSourceId})).models;
    }catch(e){pending.textContent=e.message;return}
    // A draft keeps its id when its assistant or login changes.
    if(item?.id!==id||item.provider!==provider||item.profileId!==profileId||item.configId!==configId||item.mioSourceId!==mioSourceId||!box.matches(':popover-open'))return;
    d.models=rows;
    function selected(){
      d.changed=true;
      if(item.kind==='draft')Object.assign(item,{model:d.model,effort:d.effort,modelName:rows.find(m=>m.id===d.model)?.name});
      stash();
      refresh();
    }
    function fill(){
      const list=node('div','mi-model-list');
      for(const r of [{id:'',name:'沿用原设置'},...rows]){
        const b=button(r.name,'',()=>{
          d.model=r.id;d.effort=r.efforts?.includes(d.effort)?d.effort:'';
          selected();
          if(!r.efforts?.length){box.hidePopover();input.focus()}else fill();
        },true);
        b.ariaPressed=String(d.model===r.id);
        if(d.model===r.id)b.append(DualIcon('check',15));
        list.append(b);
      }
      box.replaceChildren(info,list);
      const efforts=rows.find(m=>m.id===d.model)?.efforts;
      if(!efforts?.length)return;
      const choices=node('div','mi-segment');
      for(const level of ['',...efforts]){
        const b=button(level?labels[level]||level:'默认','',()=>{
          d.effort=level;selected();box.hidePopover();input.focus();
        },true);
        b.ariaPressed=String((d.effort||'')===level);choices.append(b);
      }
      box.append(node('small','mi-hint','思考强度'),choices);
    }
    fill();
  }
  function elapsed(ms){return ms<1000?'< 1 秒':ms<60000?Math.floor(ms/1000)+' 秒':Math.floor(ms/60000)+' 分 '+Math.floor(ms%60000/1000)+' 秒'}
  function tick(){
    const entry=entries.get(messages.at(-1)?.seq);
    const v=entry?.state==='running'?entry.activity:null;
    const busy=running(),waiting=window.MioTalk?.relation(item.id);
    const peer=waiting?.outgoing?waiting:null;
    const sending=draft.pending&&!busy;
    const on=!!(busy||sending||peer);
    status.hidden=!on;
    if(!on){
      clock.active.delete(tick);
      avatar.classList.remove('mi-running');
      return;
    }
    clock.active.add(tick);
    const phase=v?.phase,kind=phase?.kind||item.progressKind;
    const ask=!!item.pending||kind==='approval'||item.state==='approval';
    const down=root.classList.contains('mio-reconnecting')||getHost(item.host||'mac')?.online===false;
    const retry=kind==='retry';
    const now=clock.now,start=item.started||peer?.at;
    const last=Math.max(entry?.lastActivityAt||0,item.lastActivityAt||0,phase?.at||0,start||0);
    let text=phase?.text||item.progress||'正在处理';
    if(ask)text='等你确认';
    else if(down)text='正在重新连接';
    else if(sending)text=desktop()?'正在核对 CLI 副本':'正在发送';
    else if(retry)text=phase?.text||item.progress;
    else if(peer&&!['reply','thought'].includes(kind))text=peer.text;
    else if(kind==='thought'||!kind&&item.state==='thinking')text='正在思考';
    else if(kind==='reply')text='正在回复';
    const key=[item.id,item.avatar,item.alias,item.pinned].join('|');
    if(avatar.key!==key){avatar.key=key;avatar.replaceChildren(face(item,20))}
    const motion=!ask&&!down&&!retry;
    avatar.classList.toggle('mi-running',motion);
    const tone=ask?'approval':down?'offline':retry?'retry':peer&&!busy?'waiting':'active';
    if(status.dataset.tone!==tone)status.dataset.tone=tone;
    const canInspect=!!v&&!!(v.operationCount||v.thoughtMs||v.rows.some(r=>r.value.length));
    pulse.disabled=!canInspect;
    pulse.ariaExpanded=String(canInspect&&v.manual&&v.detail.open);
    const duration=start&&!down&&!ask?elapsed(Math.max(0,now-start)):'';
    const silence=last&&motion&&busy&&!peer&&now-last>=(kind==='tool'?300000:60000)?Math.floor((now-last)/60000)+' 分钟没有新内容':'';
    if(timer.textContent!==duration)timer.textContent=duration;
    if(quiet.textContent!==silence)quiet.textContent=silence;
    if(work.textContent!==text&&(kind!=='tool'||work.owner!==key||now-work.since>=600||!motion)){
      work.owner=key;work.since=now;work.textContent=text;
      pulse.title=canInspect?text+' · 查看本轮活动':text;
    }
  }
  function showApproval(){
    const ask=item.pending;
    if(ask?.id===displayedAsk)return;
    displayedAsk=ask?.id;
    approvalDiff?.abort();
    approval.replaceChildren();
    if(!ask)return;
    const id=item.id;
    async function answer(allow){
      const buttons=approval.querySelectorAll('button');
      buttons.forEach(b=>b.disabled=true);
      try{await api('answer',{id,allow,ask:ask.id})}
      catch(e){if(item?.id===id){warn(e);buttons.forEach(b=>b.disabled=false)}}
    }
    const approve=button('允许这次','check',()=>answer(true),true);
    approve.classList.add('mi-primary');
    const acts=node('div','mi-actions');
    acts.append(button('拒绝','',()=>answer(false),true),approve);
    approval.append(node('strong','',ask.label));
    if(ask.change){
      const file=ask.change;
      const info=node('div','mch-meta');
      info.append(node('span','',file.path));
      approval.append(info,acts);
      if(file.diff){
        approvalDiff=new AbortController();
        MioChanges.patch(file.diff,file,null,info,approvalDiff.signal).catch(e=>{if(info.isConnected)info.append(node('span','',e.message))});
      }else if(file.detail)info.append(node('span','',file.detail));
    }else approval.append(node('pre','',ask.detail),acts);
  }
  function canSend(){
    const disabled=!!draft.pending||(!input.value.trim()&&!draft.files.length)||!loaded;
    if(send.disabled!==disabled)send.disabled=disabled;
  }
  function updateConnection(){
    const text=item&&item.kind!=='draft'?connectionLine(item.host||'mac',running(),item.id):'';
    if(connection.textContent!==text)connection.textContent=text;
    connection.hidden=!text;
  }
  function refresh(){
    if(!item)return;
    updateConnection();
    const direct=target.active(),busy=running();
    send.hidden=busy&&!direct;
    stop.hidden=!send.hidden;
    canSend();
    folder.disabled=choose.disabled=!!draft.pending;
    tick();
    model.hidden=direct;model.disabled=busy||!!draft.pending;
    add.disabled=direct||!!draft.pending;
    const chosen=draft.models?.find(m=>m.id===draft.model)?.name||item.modelName||draft.model||item.modelLabel||'默认模型';
    model.replaceChildren(node('span','',chosen));
    if(draft.effort)model.append(node('em','',labels[draft.effort]||draft.effort));
    model.append(DualIcon('chevron-down',13));
    model.title=(item.modelLabel?'本轮 '+item.modelLabel+' · ':'')+'选择模型与思考强度';
    input.placeholder=direct?'直接发给选中的成员…':busy?'可以先写下一条消息…':messages.length||hasEvents?'继续对话…':'想在这个项目里做什么？';
    input.readOnly=!!draft.pending;
  }
  function identity(next){
    if(!item||item.id!==next.id)return;
    item=next;
    const fresh=item.kind==='draft';
    main.classList.toggle('mi-fresh',fresh);
    refreshOverview();
    choose.hidden=folder.hidden=!fresh;
    symbol.hidden=account.hidden=project.hidden=fresh;
    symbol.replaceChildren(face(item,22));
    title.textContent=item.alias||item.title;
    title.title=[item.title,names[item.provider],item.modelLabel].filter(Boolean).join(' · ');
    project.textContent=item.cwd?.split('/').filter(Boolean).at(-1)||'';
    project.title=item.cwd;
    account.textContent=item.profileName||names[item.provider];
    account.title=[names[item.provider],item.mioSourceName||item.profileName||(item.provider==='codex'?'网关默认':'当前登录'),item.configName].filter(Boolean).join(' · ');
    tools.update(buttons,item);
    if(!draft.changed){
      draft.model=item.model||'';
      draft.effort=item.effort||'';
    }
    target.sync();
    preview.replaceChildren();
    const copy=!!desktop();
    const locked=item.native||item.returning||item.kind==='history'&&!item.canResume&&!copy;
    send.classList.toggle('mi-import',copy);
    send.title=send.ariaLabel=copy?'在 CLI 副本中发送':'发送';
    if(copy){
      send.textContent='在副本发送';
      preview.append(node('span','','发送时会通过 Antigravity CLI 导入或接回副本，桌面原对话保持不变。'));
    }else if(!send.querySelector('svg'))send.replaceChildren(DualIcon('arrow-up',17));
    if(item.returning)preview.append(node('span','','正在接回终端记录…'));
    else if(item.native){
      preview.append(node('span','','原对话已在终端中打开'),button('前往终端','square-terminal',()=>open(item.native),true));
    }else if(locked){
      preview.append(node('span','',item.resumeReason||'原对话暂时只读'),button('重新检查','rotate-ccw',()=>open(item.id),true));
    }
    form.hidden=!!locked;
    showApproval();refresh();
    for(const b of list.querySelectorAll('.mi-change-toggle'))b.disabled=running()||!!item.native||!!item.returning;
  }
  function renderChanges(entry,m){
    if(!m.changes?.length)return;
    if(entry.changeKey===JSON.stringify(m.changes))return;
    entry.changeKey=JSON.stringify(m.changes);
    entry.changeController?.abort();
    entry.changes?.remove();
    const controller=entry.changeController=new AbortController();
    const section=entry.changes=node('section','mi-turn-changes');
    section.append(node('div','mi-change-count','改了 '+m.changes.length+' 个文件'));
    entry.content.after(section);
    const session=context(item),id=item.id;
    for(const file of m.changes){
      const row=node('details','mch-file'),summary=node('summary'),detail=node('div','mch-body');
      const label=node('span','mch-path',file.path.split('/').at(-1));
      label.title=file.path;
      summary.append(DualIcon('chevron-right',14),label);
      if(file.added!==undefined)summary.append(node('span','mch-plus','+'+file.added));
      if(file.removed!==undefined)summary.append(node('span','mch-minus','−'+file.removed));
      const state=node('small','mch-kind',file.undone?'已撤回':file.unsafe?'无法撤回':'');
      summary.append(state);
      row.append(summary,detail);section.append(row);
      const params={id,seq:m.seq,idx:file.idx};
      let loaded=false,requesting=false;
      row.ontoggle=async()=>{
        if(!row.open||loaded||requesting)return;
        requesting=true;
        detail.replaceChildren(node('p','mch-note','正在读取…'));
        try{
          const data=await api('turn-change',params);
          if(controller.signal.aborted)return;
          const info=node('div','mch-meta');
          const preview=button('预览','file-text',()=>{
            const ref=MioPreview.ref(session,{path:session.cwd.replace(/\/$/,'')+'/'+file.path});
            MioPreview.open({...ref,type:ref.type||'text'},true);
          },true);
          preview.disabled=!!file.undone&&file.status==='A';
          const quote=button('引用','messages-square',()=>MioTalk.quoteFile(session,{path:file.path,location:'本轮改动',text:data.diff?.length<=1800?data.diff:''}),true);
          info.append(node('span','',file.path),preview,quote);
          if(!file.unsafe){
            const toggle=button(file.undone?'恢复':'撤回',file.undone?'rotate-ccw':'undo',async()=>{
              toggle.disabled=true;
              try{
                const result=await api(file.undone?'redo-change':'undo-change',params);
                updateChange(entry,result.change);
              }catch(e){warn(e);toggle.disabled=running()}
            },true);
            toggle.classList.add('mi-change-toggle');
            toggle.disabled=running()||!!item.native||!!item.returning;
            info.append(toggle);
          }
          detail.replaceChildren(info);
          if(file.unsafe)detail.append(node('p','mch-note','文件同时有其他改动或编辑前内容无法完整核对。'));
          if(data.diff)await MioChanges.patch(data.diff,file,session,info,controller.signal);
          else detail.append(node('p','mch-note',data.kind==='large'?'差异较大，无法展示。':'文件内容没有变化。'));
          loaded=true;
        }catch(e){detail.replaceChildren(node('p','mch-note',e.message))}
        finally{requesting=false}
      };
    }
    entry.changeMessage=m;
  }
  function updateChange(entry,change){
    if(!entry?.changeMessage)return;
    const openRows=[...entry.changes.querySelectorAll('details')].map(row=>row.open);
    const m=entry.changeMessage;
    renderChanges(entry,{...m,changes:m.changes.map(f=>f.idx===change.idx?change:f)});
    [...entry.changes.querySelectorAll('details')].forEach((row,i)=>row.open=!!openRows[i]);
  }
  function showResult(entry,m){
    entry.state=m.state;
    entry.content.replaceChildren();
    if(m.state==='running'){
      entry.text=document.createTextNode(m.text||'');
      entry.content.append(entry.text);entry.content.classList.add('mi-stream');
      return;
    }
    entry.content.classList.remove('mi-stream');
    if(m.text)renderMarkdown(entry.content,m.text,context(item));
    if(m.files?.length){
      const attachments=node('div','mi-files');
      for(const f of m.files){
        const b=button(f.name,'paperclip',()=>{if(!MioPreview.openPath(context(item),f.path,f.name))warn('暂不支持预览这个文件类型。')},true);
        attachments.append(b);
      }
      entry.content.prepend(attachments);
    }
    const actions=node('div','mi-message-actions');
    if(m.at&&!m.original){
      const stamp=node('time','',new Date(m.at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}));
      if(m.elapsed>=10000)stamp.textContent+=' · '+elapsed(m.elapsed);
      if(m.usage)stamp.title='输入 '+m.usage.input+' · 输出 '+m.usage.output+' tokens';
      actions.append(stamp);
    }
    if(m.text){
      const copy=button('复制','copy',async()=>{await copyTextToClipboard(m.text);DualView.copyFeedback(copy)});
      actions.append(copy);
    }
    if(m.role==='user'&&!m.from&&!m.wake&&m.text){
      actions.append(button('放回输入框','pencil-line',()=>{
        input.value=[input.value,m.text].filter(Boolean).join('\n');
        input.dispatchEvent(new Event('input'));input.focus();
      }));
    }
    renderChanges(entry,m);
    if(m.reason)entry.el.append(node('div','mi-warning',m.reason));
    if(actions.childNodes.length)entry.el.append(actions);
  }
  function bubble(m){
    const user=m.role==='user';
    const el=node('article','mi-message'+(user?' mi-user':'')+(m.from||m.wake?' mi-incoming':''));
    el.dataset.seq=m.seq;
    el.dataset.at=m.at||0;
    if(m.from||m.wake){
      const sender=member(m.from);
      const meta=node('div','mi-origin',m.wake?'答复已返回':m.direct?'你 · 直接消息':sender?.alias||sender?.title||names[m.from?.split(':')[0]]);
      if(!m.wake&&!m.direct&&sender)meta.prepend(face(sender,18));
      el.append(meta);
    }
    if(m.native&&user)el.append(node('small','mi-cited','原生终端'));
    if(m.citation)el.append(node('small','mi-cited','已引用成员的答复'));
    const content=node('div','markdown-body');
    el.append(content);
    const entry={el,content};
    paint(entry,m);
    return entry;
  }
  function activityView(entry){
    if(entry.activity)return entry.activity;
    const detail=node('details','mi-activity'),summary=node('summary');
    const peek=node('div','mi-thought-peek'),peekText=document.createTextNode('');
    peek.append(peekText);peek.hidden=true;
    const steps=node('div','mi-activity-steps'),omitted=node('p','mi-activity-omitted','部分思考或操作已省略。');
    omitted.hidden=true;steps.append(omitted);
    detail.append(summary,peek,steps);entry.content.before(detail);
    const preference='mio.activity.'+item.id+'.'+entry.el.dataset.seq;
    const choice=sessionStorage.getItem(preference);
    const view=entry.activity={detail,summary,peek,peekText,steps,omitted,rows:[],version:-1,manual:choice!==null,
      thoughtMs:0,operationCount:0,phase:null};
    if(choice!==null)detail.open=choice==='open';
    summary.onclick=e=>{
      e.preventDefault();
      view.manual=true;
      detail.open=!detail.open;
      sessionStorage.setItem(preference,detail.open?'open':'closed');
      activityLabel(entry);
    };
    return view;
  }
  function activityRow(entry,patch){
    const view=activityView(entry);
    let row=view.rows[patch.index];
    if(!row){
      if(patch.index!==view.rows.length)return false;
      const thought=patch.kind==='thought';
      const el=node('div','mi-activity-step'+(thought?' mi-thought-step':''));
      const meta=thought?node('div','mi-thought-time'):null;
      const text=node('p',thought?'mi-thought-text':'mi-operation-text'),value=document.createTextNode('');
      text.append(value);
      if(meta)el.append(meta);
      el.append(text);
      row={kind:patch.kind,at:patch.at,el,text,value,meta};
      view.rows.push(row);view.omitted.before(el);
      if(thought){
        view.latest=patch.index;view.peekText.data='';view.peek.hidden=true;
      }
    }
    const previous=row.value.length;
    const offset=patch.length-patch.append.length;
    if(previous<offset)return false;
    if(patch.length>previous){
      const append=patch.append.slice(previous-offset);
      row.value.appendData(append);
      if(row.kind==='thought'&&view.latest===patch.index){
        view.peekText.appendData(append);view.peek.hidden=false;
      }
    }
    if(row.meta){
      if(patch.elapsed!==undefined)row.elapsed=patch.elapsed;
      if(patch.omitted)row.omitted=true;
      row.text.hidden=!row.value.length;
      thoughtLabel(row);
    }
    return true;
  }
  function thoughtLabel(row,live){
    const duration=row.elapsed??live;
    row.meta.textContent='思考'+(duration!==undefined?' '+elapsed(duration):'')+(row.omitted?' · 已省略':'');
    // The summary line already counts the time. A step earns its own row by
    // saying something, or by having taken a while without saying it.
    const written=!!row.value.length;
    row.meta.hidden=written&&!row.omitted;
    row.meta.parentElement.hidden=!written&&!row.omitted&&(row.elapsed===undefined||row.elapsed<1000);
  }
  function activityLabel(entry){
    const v=entry.activity;
    if(!v)return;
    const live=entry.state==='running';
    const hasText=v.rows.some(r=>r.kind==='thought'&&r.value.length);
    let label;
    if(live){
      label=[hasText?'思考摘要':'',v.operationCount?v.operationCount+' 项操作':''].filter(Boolean).join(' · ')||'活动记录';
    }else{
      const parts=[];
      if(v.rows.some(r=>r.kind==='thought')||v.thoughtMs)parts.push('思考 '+elapsed(v.thoughtMs));
      if(v.operationCount)parts.push(v.operationCount+' 项操作');
      label=parts.join(' · ')||'活动记录';
    }
    v.detail.hidden=live&&!hasText&&!v.operationCount&&!v.thoughtMs&&!v.rows.some(r=>r.value.length);
    if(v.omitted.hidden===false)label+=' · 部分已省略';
    if(v.summary.textContent!==label)v.summary.textContent=label;
    const automatic=live&&hasText&&!entry.answerStarted&&!v.manual;
    v.detail.classList.toggle('mi-activity-auto',automatic);
    if(!v.manual&&v.detail.open!==automatic)v.detail.open=automatic;
    if(automatic&&!v.peek.hidden)v.peek.scrollTop=v.peek.scrollHeight;
  }
  function syncActivity(entry,m){
    if(m.role!=='assistant'||!m.activities?.length&&!m.thoughtMs&&!m.operationCount&&m.state!=='running')return;
    const v=activityView(entry),version=m.activityVersion??0;
    if(m.activityAt)entry.lastActivityAt=m.activityAt;
    if(version<v.version)return;
    for(const [index,row] of (m.activities||[]).entries()){
      const text=row.text||'';
      activityRow(entry,{index,kind:row.kind||'tool',at:row.at,append:text,length:text.length,elapsed:row.elapsed,omitted:row.omitted});
    }
    v.version=version;
    v.phase=m.activityPhase||null;v.thoughtMs=m.thoughtMs||0;
    v.operationCount=m.operationCount??(m.activities||[]).filter(r=>!r.kind||r.kind==='tool').length;
    v.omitted.hidden=!m.activityOmitted;
    activityLabel(entry);
  }
  function receiveActivity(entry,event){
    const v=activityView(entry);
    if(event.version<=v.version)return true;
    if(v.version<event.from)return false;
    for(const patch of event.patches)if(!activityRow(entry,patch))return false;
    v.version=event.version;v.phase=event.phase;v.thoughtMs=event.thoughtMs;
    v.operationCount=event.operationCount;v.omitted.hidden=!event.omitted;
    activityLabel(entry);
    return true;
  }
  function paint(entry,m){
    if(m.state==='running'&&entry.text){
      // Reconnect snapshots can overlap a recent streaming frame.
      const text=m.text||'';
      if(text.startsWith(entry.text.data))entry.text.appendData(text.slice(entry.text.length));
      else if(!entry.text.data.startsWith(text))entry.text.data=text;
    }else showResult(entry,m);
    entry.answerStarted=!!(entry.text?.length||m.text);
    syncActivity(entry,m);
  }
  function populate(result,prepend=false){
    const {item:fresh}=result;
    if(fresh.id!==item?.id)return;
    const oldHeight=prepend?log.scrollHeight:0;
    for(const m of result.messages){
      const entry=entries.get(m.seq);
      if(entry){
        if(entry.state==='running')paint(entry,m);
        else{renderChanges(entry,m);syncActivity(entry,m)}
      }else{
        const added=bubble(m);
        entries.set(m.seq,added);
        list.append(added.el);
      }
    }
    if(prepend){
      list.prepend(...result.messages.map(m=>entries.get(m.seq).el));
      messages=result.messages.concat(messages);
    }else{
      const before=messages[0]?.seq;
      messages=messages.filter(m=>m.seq<result.messages[0]?.seq).concat(result.messages);
      if(before&&before<result.messages[0]?.seq)result.more=more;
    }
    more=!!result.more;
    if(!originalLoaded){
      note.textContent=result.notice||'';
      originalBefore=result.before;
    }
    older.hidden=!more&&originalBefore==null;
    loaded=true;
    if(!prepend)identity(fresh);
    place();
    if(prepend)log.scrollTop+=log.scrollHeight-oldHeight;
    else toBottom();
    if(!prepend&&fresh.unread&&!document.hidden&&main.offsetWidth&&follow)
      api('read',{id:fresh.id}).catch(warn);
  }
  async function earlier(){
    const id=item.id;
    older.disabled=true;
    try{
      if(more){
        const result=await api('details',{id,before:messages[0].seq});
        if(item?.id===id)populate(result,true);
      }else{
        const params=item.kind==='chat'?{id}:{provider:item.provider,thread:item.thread,cwd:item.cwd,source:item.source};
        const result=await api('older',{...params,before:originalBefore});
        if(item?.id!==id)return;
        originalLoaded=true;
        originalBefore=result.before;
        note.textContent=result.notice||note.textContent;
        const next=messages[0]?.seq||0;
        const page=result.messages.map((m,i)=>({...m,seq:Math.min(0,next)-result.messages.length+i,original:true}));
        populate({item,messages:page,more:false},true);
      }
    }finally{older.disabled=false}
  }
  async function fetchLatest(){
    if(!item||item.kind!=='chat')return;
    const stamp=++load;
    const id=item.id;
    try{
      const result=await api('details',{id});
      if(stamp!==load||item?.id!==id)return;
      remember(result.item);
      populate(result);
    }catch(e){if(stamp===load)warn(e)}
  }
  function receive({dialog,seq,delta,length,finished,change,activity}){
    if(item?.id!==dialog)return;
    const entry=entries.get(seq);
    if(change){updateChange(entry,change);return}
    if(finished||!entry?.text)return fetchLatest();
    if(typeof delta==='string'&&length>entry.text.length){
      const offset=length-delta.length;
      if(entry.text.length<offset)return fetchLatest();
      entry.text.appendData(delta.slice(entry.text.length-offset));
      entry.answerStarted=true;
    }
    if(activity&&!receiveActivity(entry,activity))return fetchLatest();
    entry.lastActivityAt=Date.now();tick();toBottom();
  }
  async function show(next,carry){
    transferPosition=null;
    stash();
    const stamp=++load;
    item=next;
    draft=carry||drafts.get(item.id)||{text:sessionStorage.getItem('mio.draft.'+item.id)||'',files:[]};
    drafts.set(item.id,draft);
    loaded=false;
    for(const entry of entries.values())entry.changeController?.abort();
    approvalDiff?.abort();displayedAsk=undefined;approval.replaceChildren();
    entries.clear();list.replaceChildren();
    messages=[];more=false;follow=true;originalLoaded=false;hasEvents=false;originalBefore=null;note.textContent=welcome.textContent="";
    older.hidden=true;welcome.hidden=true;
    main.hidden=false;
    if(!pane)root.classList.add('mi-open');
    input.value=draft.text;
    redrawFiles();warn('');
    identity(next);
    fit();
    if(!pane&&!form.hidden)input.focus({preventScroll:true});
    if(item.kind==='draft'){
      loaded=true;
      updateDraft();
      return;
    }
    if(item.kind==='chat')return fetchLatest();
    try{
      const data=await details(item);
      if(load!==stamp||!item||item.id!==data.id)return;
      populate({item:data,before:data.before,notice:data.notice,messages:data.messages.map((m,i)=>({...m,seq:i+1,original:true}))});
    }catch(e){if(load===stamp)warn(e)}
  }
  function close(){
    if(!item)return;
    stash();load++;
    item=null;draft=null;main.hidden=true;refreshOverview();
    if(!pane)root.classList.remove('mi-open');
    clock.active.delete(tick);
    for(const entry of entries.values())entry.changeController?.abort();
    approvalDiff?.abort();displayedAsk=undefined;approval.replaceChildren();
    entries.clear();list.replaceChildren();filelist.replaceChildren();
    target.sync();
  }
  form.onsubmit=async e=>{
    e.preventDefault();
    if(!loaded||send.disabled||send.hidden||draft.pending)return;
    const d=draft,previous=item;
    let recipient=item;
    const text=input.value.trim();
    const destinations=target.list();
    let reference;
    try{reference=target.reference()}catch(err){return warn(err)}
    if(destinations.length&&reference)return warn('引用内容只会发给当前对话，请先移除引用再直接发送。');
    if(destinations.length&&d.files.length)return warn('直接发给成员时只支持文字，附件可在对方的对话中发送。');
    if(!item.cwd&&item.kind==='draft')return start.folder(item,folder,updateDraft);
    d.pending=true;
    warn('');refresh();
    try{
      if(item.kind==='draft'&&item.provider==='codex'){
        d.text=input.value;
        await start.submitCodex(previous,d,destinations,target);
        d.text='';d.files=[];drafts.delete(previous.id);
        sessionStorage.removeItem('mio.fresh.'+previous.id);sessionStorage.removeItem('mio.draft.'+previous.id);
        return;
      }
      if(item.kind==='history'||item.kind==='draft'){
        recipient=await materialize(previous,!!desktop());
        if(item?.id!==previous.id)return;
        if(destinations.length)target.move(previous.id,recipient.id);
        drafts.delete(previous.id);sessionStorage.removeItem('mio.draft.'+previous.id);
        await open(recipient.id,d);
        sessionStorage.removeItem('mio.fresh.'+previous.id);
        sessionStorage.removeItem('mio.draft.'+previous.id);
      }
      if(destinations.length){
        await target.send(recipient,destinations,text);
      }else{
        const files=[];
        for(const f of d.files){
          const value=f.uploaded||await uploadComposerFileInChunks(context(recipient),f);
          if(!value?.path)throw Error('文件没有上传成功。');
          f.uploaded=value;
          files.push({name:f.name,path:value.path,mime:f.mime});
        }
        const result=await api('send',{id:recipient.id,request:crypto.randomUUID(),text,model:d.model,effort:d.effort,files,reference});
        target.timeline.clear(recipient.id);
        d.changed=false;
        remember(result.item);
        if(item?.id===recipient.id){load++;populate(result)}
      }
      d.text='';d.files=[];
      sessionStorage.removeItem('mio.draft.'+recipient.id);
      if(draft===d){
        input.value='';redrawFiles();fit();if(main.contains(document.activeElement))input.focus();toBottom(true);
      }
    }catch(err){
      if(draft===d)warn(err);else notify(err);
    }finally{
      d.pending=false;
      if(draft===d)refresh();
    }
  };
  function syncDraft(){
    if(!item)return;
    if(input.value!==draft.text){input.value=draft.text;fit()}
    redrawFiles();target.sync();
  }
  function focus(){
    syncDraft();
    if(!input.readOnly)input.focus({preventScroll:true});
    if(item?.kind==='chat'&&item.unread&&follow)api('read',{id:item.id}).catch(warn);
  }
  function visible(){
    if(!document.hidden&&item?.kind==='chat'&&main.offsetWidth)fetchLatest();
  }
  document.addEventListener('visibilitychange',visible);
  function capturePosition(){if(item)transferPosition={offset:log.scrollTop,wasFollowing:follow}}
  function attachPane(next,release){
    const {offset,wasFollowing}=next&&transferPosition||{offset:log.scrollTop,wasFollowing:follow};
    transferPosition=null;
    pane=next;unmount=release;
    if(next){next.el.append(main);next.actions.prepend(buttons,options);root.classList.remove('mi-open')}
    else{shell.append(main);header.append(buttons,options);if(item)root.classList.add('mi-open')}
    main.getBoundingClientRect();
    log.scrollTop=offset;follow=wasFollowing;
    requestAnimationFrame(()=>{log.scrollTop=offset;follow=wasFollowing});
  }
  function dispose(){
    const id=item?.id;
    close();size.disconnect();
    document.removeEventListener('visibilitychange',visible);
    target.timeline.dispose?.();main.remove();unmount?.(id);
  }
  function syncContacts(){
    if(!item)return;
    tools.update(buttons,item);
    target.sync();
  }
  return {show,close,dispose,attachPane,tick:()=>{if(item)tick()},capturePosition,header,identity,updateConnection,receive,fetchLatest,syncDraft,syncContacts,refreshOverview,target,input,selected:()=>item,focus};
};
