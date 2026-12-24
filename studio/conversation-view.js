// Claude Code and Antigravity use the same conversation surface. The relay
// owns the turn even while its view is hidden or the page is reloading.
window.MioConversationView=function({node,button,api,face,names,tools,composer,start,context,open,notify,remember,details,materialize,member,menu,threads,transfer,pane,drafts,settleDraft,unmount,renderOverview,connectionLine,clock}){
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
  const options=button('更多操作','ellipsis',e=>threads.actions(item,options,{keyboard:!e.detail}));
  options.ariaHasPopup='menu';
  title.oncontextmenu=e=>{
    e.preventDefault();threads.actions(item,options,{at:{x:e.clientX,y:e.clientY}});
  };
  header.append(sidebar,symbol,title,project,buttons,options);
  if(pane)pane.actions.prepend(options);
  const log=node('div','mi-log'),body=node('div','mi-thread'),list=node('div','mi-messages');
  const older=button('查看之前的消息','history',earlier,true);
  log.mioHistory={older,earlier};
  const welcome=node('div','mi-welcome');
  const note=node('small','mi-history-note');
  const pulse=DualActivity.pulse({collapse:()=>toBottom(true)}),status=pulse.bar;
  const footer=node('div','mi-bottom');
  const overview=node('section','mi-fresh-tasks');overview.hidden=true;overview.ariaLabel='对话进度';
  const expandedTasks=new Set();
  const bottom=button('回到最新消息','arrow-down',()=>toBottom(true));
  bottom.classList.add('mi-bottom-link');
  bottom.hidden=true;
  const preview=node('div','mi-original'),error=node('div','mi-error'),approval=node('div','mi-approval');
  error.role='alert';
  const connection=node('div','mi-connection');connection.role='status';connection.hidden=true;
  const form=node('form','mi-write'),followups=node('div','mi-followups');
  followups.ariaLabel='补充要求';followups.ariaLive='polite';followups.hidden=true;
  const input=node('textarea','mi-input');
  input.rows=1;input.spellcheck=false;input.ariaLabel='消息';input.maxLength=64000;
  const filelist=node('div','mi-files'),bar=node('div','mi-bar'),account=node('span','mi-account'),gauge=MioComposer.gauge();
  const choose=button('选择助手与登录','',()=>start.assistants(item,choose,updateDraft));
  const folder=button('选择项目','',()=>start.folder(item,folder,updateDraft));
  choose.classList.add('mi-choose-agent');folder.classList.add('mi-project');
  function updateDraft(reset=false){
    if(reset){
      draft.model='';draft.effort='';draft.changed=false;draft.catalog=null;draft.models=null;item.modelName='';
    }
    // A default needs no words. Anything else is named beside the assistant.
    const login=item.mioSourceName||item.profileName,picked=login||item.configName;
    choose.replaceChildren(face(item,18),node('span','mi-agent-name',names[item.provider]));
    if(picked)choose.append(node('span','mi-agent-login',picked));
    choose.append(DualIcon('chevron-down',13));
    choose.title=choose.ariaLabel=[names[item.provider],login||(item.provider==='codex'?'网关默认':'本机默认登录'),item.configName].filter(Boolean).join(' · ')+'，选择助手与登录';
    folder.replaceChildren(DualIcon('folder',19),node('span','',pathLeaf(item.cwd)||'选择项目'),DualIcon('chevron-down',15));
    folder.title=item.cwd||'选择项目';
    identity(item);
    stash();
    // The login menu stays open between choices and keeps its own focus.
    if(!document.querySelector('.mi-providers:popover-open'))input.focus();
  }
  const add=button('添加文件','plus',()=>picker.click());
  const picker=node('input');picker.hidden=true;picker.type='file';picker.multiple=true;
  const model=button('模型与思考强度','',chooseModel);
  model.classList.add('mi-model');
  const insert=button('插话','',null,true);
  insert.type='submit';insert.classList.add('mi-insert');insert.hidden=true;
  insert.setAttribute('aria-keyshortcuts','Meta+Enter Control+Enter');
  insert.title='补充给当前任务 · '+(/Mac/.test(navigator.platform)?'⌘ Enter':'Ctrl+Enter');
  const send=button('发送','arrow-up');
  send.type='submit';send.classList.add('mi-send');
  const stop=button('停止当前任务','',async()=>{
    stop.disabled=true;
    const id=item.id;
    try{await api('stop',{id,seq:item.turnSeq||messages.at(-1)?.seq})}
    catch(e){if(id===item?.id)warn(e)}
    finally{stop.disabled=false}
  });
  stop.classList.add('mi-stop');
  const target=composer(()=>item,input,refresh);
  const reply=MioReply.mount(input,()=>item?.id);
  bar.append(add,target.button,account,choose,model,insert,send,stop);
  form.append(picker,followups,filelist,target.chips,target.timeline.quote,reply.bar,input,bar,gauge);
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
  let entries=new Map();
  const labels=MioComposer.labels;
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
  const size=new ResizeObserver(()=>{if(item&&!main.hidden)toBottom()});
  size.observe(body);
  size.observe(log);
  // Keep the stream offsets current, but don't parse a hidden tab's
  // unfinished Markdown on each frame. Final replies still reconcile normally.
  function resumePaint(){
    const entry=entries.get(messages.at(-1)?.seq);
    if(entry?.deferred)present(entry);
  }
  function present(entry){
    if(entry.frame)return;
    entry.deferred=pane?.painting===false;
    if(entry.deferred)return;
    entry.frame=requestAnimationFrame(()=>{
      entry.frame=0;
      if(entry.state!=='running'||!item)return;
      const more=entry.stream.draw();
      const v=entry.activity;
      const thinking=v?.peekFlow?.draw();
      if(more||thinking)present(entry);
    });
  }
  // Completed turns have stable seq numbers. Keep the last few transcripts
  // off DOM so a return visit preserves disclosure and reading position.
  const recent=new Map();
  const calm=matchMedia('(prefers-reduced-motion: reduce)');
  let entering=false;
  function reveal(){
    if(!entering)return;
    entering=false;
    log.removeAttribute('aria-busy');
    if(!calm.matches)list.animate([{opacity:.72},{opacity:1}],{duration:115,easing:'ease-out'});
  }
  function releaseEntries(rows){
    for(const entry of rows.values()){
      cancelAnimationFrame(entry.frame);
      entry.changeController?.abort();
      entry.activity?.peekSize?.disconnect();
    }
  }
  function dropRecent(id){
    const prior=recent.get(id);
    if(prior)releaseEntries(prior.entries);
    recent.delete(id);
  }
  function leave(keep=true){
    if(keep&&!pane&&loaded&&!older.disabled&&item?.kind==='chat'&&!running()&&!item.native&&!item.returning&&
       !fetching&&entries.size&&(!follow||entries.size<=160)&&messages.at(-1)?.state!=='running'){
      dropRecent(item.id);
      // One expanded history can be large after a full-text search. Retain it
      // while the reader checks a neighbour, never three such histories.
      if(entries.size>160)for(const [id,view] of recent)if(view.entries.size>160)dropRecent(id);
      const rows=[...list.children].filter(node=>node.classList.contains('mi-message'));
      recent.set(item.id,{entries,messages,rows,more,originalBefore,originalLoaded,note:note.textContent,
        follow,offset:log.scrollTop,revision:item.revision,updated:item.updated,count:item.count});
      while(recent.size>3)dropRecent(recent.keys().next().value);
    }else releaseEntries(entries);
    entries=new Map();list.replaceChildren();
    older.disabled=false;
    log.removeAttribute('aria-busy');
  }
  function resume(next){
    const last=recent.get(next.id);
    if(!last)return false;
    if(next.revision!==last.revision||next.updated!==last.updated||next.count!==last.count||
       running()||next.native||next.returning){
      dropRecent(next.id);return false;
    }
    recent.delete(next.id);
    ({entries,messages,more,originalBefore,originalLoaded,follow}=last);
    note.textContent=last.note;
    older.hidden=!more&&originalBefore==null;
    loaded=true;
    list.replaceChildren(...last.rows);
    place();
    if(!follow)log.scrollTop=last.offset;
    bottom.hidden=follow;
    refresh();
    reveal();
    return true;
  }
  // Native textarea sizing avoids a synchronous layout on every keystroke.
  const intrinsic=CSS.supports('field-sizing','content');
  function fit(){
    if(intrinsic)return;
    input.style.height='auto';
    input.style.height=Math.max(38,Math.min(input.scrollHeight,innerHeight*.31))+'px';
  }
  function clearRequest(d,id){
    delete d.request;
    sessionStorage.removeItem('mio.request.'+id);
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
        if(draft.pending)return;
        if(draft.request)clearRequest(draft,item.id);
        draft.files=draft.files.filter(f=>f!==file);redrawFiles();refresh();input.focus();
      });
      chip.append(DualIcon('paperclip',14),node('span','',file.name),DualIcon('x',13));
      filelist.append(chip);
    }
  }
  function attach(files){
    if(!item||draft.pending)return;
    if(target.active())return warn('直接发给成员时只支持文字，附件可在对方的对话中发送。');
    if(draft.request&&files.length)clearRequest(draft,item.id);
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
    if(draft.request)clearRequest(draft,item.id);
    if(error.textContent)warn('');
    stash();fit();canSend();
  };
  input.onkeydown=e=>{
    if(e.isComposing||e.keyCode===229||e.key!=='Enter'||e.shiftKey||e.defaultPrevented)return;
    e.preventDefault();
    if(e.repeat||send.disabled||send.hidden)return;
    if((e.metaKey||e.ctrlKey)&&running()&&!target.active()){
      if(insert.hidden)return warn('当前任务暂不接受插话。按回车可排到下一轮。');
      form.requestSubmit(insert);
    }else form.requestSubmit(send);
  };
  const running=()=>['working','thinking','approval','busy'].includes(item?.state);
  function selectedModel(rows,id){
    if(!id)return;
    return rows?.find(row=>row.id===id)||rows?.find(row=>row.resolvedModel===id);
  }
  function modelName(id,row){
    const version=(row?.resolvedModel||id||'').match(/^claude-([a-z]+)-(\d+)-(\d+)$/);
    if(version)return version[1][0].toUpperCase()+version[1].slice(1)+' '+version[2]+'.'+version[3];
    return row?.name||id||'选择模型';
  }
  // Only explicit choices enter the draft. A resolved CLI default is
  // display information, never a reason to pin a version or change a turn.
  function selectionFor(choice){
    const applied=draft.catalog?.value;
    const id=choice.model||(!draft.catalog?.requested&&applied?.appliedModel);
    const current=id||(!draft.changed&&choice===draft&&item.modelLabel)||'';
    const row=selectedModel(draft.models,current);
    const same=applied&&(current===applied.appliedModel||row?.resolvedModel===applied.appliedModel);
    const level=choice.effort||(same?applied.appliedEffort:'')||row?.defaultEffort;
    return {row,name:modelName(current,row),level};
  }
  function currentModel(){
    const id=item.modelLabel||item.model;
    const live=selectionFor({model:id,effort:item.effort||item.effortLabel});
    return [live.name,labels[live.level]||live.level].filter(Boolean).join(' · ');
  }
  function fetchModels(pin){
    const {id,kind,cwd,provider,profileId,configId,mioSourceId}=item;
    return api('models',{provider,id:kind==='chat'?id:undefined,cwd,profileId,configId,mioSourceId,model:pin});
  }
  function readCatalog(explicit=false){
    const d=draft;
    const requested=item.provider==='claude'?d.model||'':'';
    const key=JSON.stringify([item.id,item.provider,item.profileId,item.configId,item.mioSourceId,item.cwd,requested]);
    if(d.catalog?.key===key&&(!explicit||!d.catalog.error&&Date.now()<d.catalog.expires))return d.catalog.request;
    const catalog=d.catalog={key,requested,expires:Date.now()+60000};
    catalog.request=fetchModels(requested).then(result=>{
      if(d.catalog!==catalog)return;
      catalog.value=result;
      d.models=result.models;
      if(draft===d&&item)refresh();
      return result.models;
    },error=>{catalog.error=error.message});
    return catalog.request;
  }
  async function chooseModel(){
    const d=draft,{id,provider,profileId,configId,mioSourceId}=item;
    const box=menu(model,'mi-models');
    if(!box)return;
    const info=node('div','mi-hint mi-model-info',[names[provider],item.mioSourceName||item.profileName||(provider==='codex'?'网关默认':'当前登录'),item.configName].filter(Boolean).join(' · '));
    const pending=node('div','mi-hint','正在读取可用模型…');
    box.append(info,pending);
    const current=()=>draft===d&&item?.id===id&&item.provider===provider&&item.profileId===profileId&&item.configId===configId&&item.mioSourceId===mioSourceId&&box.matches(':popover-open');
    let rows=await readCatalog(true);
    if(!current())return;
    if(!rows){pending.textContent=d.catalog?.error||'请重新选择模型。';return}
    const scope=node('div','mi-hint mi-model-scope');
    function selected(){
      // Even reselecting the active model is a decision if a different
      // model is already queued. Keep the choice with this unsent draft.
      d.changed=true;
      if(item.kind==='draft')Object.assign(item,{model:d.model,effort:d.effort,modelName:selectedModel(rows,d.model)?.name});
      else sessionStorage.setItem('mio.next.'+id,JSON.stringify({model:d.model,effort:d.effort,changed:true}));
      stash();
      refresh();
    }
    async function select(row){
      const previous=selectionFor(d).row;
      d.model=row.id;
      if(!row.efforts.includes(d.effort))d.effort='';
      selected();
      if(!row.efforts.length){box.hidePopover();input.focus();return}
      fill();
      if(provider==='claude'&&previous!==row&&!d.effort){
        const choices=await readCatalog();
        if(!current()||d.model!==row.id)return;
        if(choices){rows=choices;fill()}
        else box.append(node('small','mi-hint',d.catalog.error));
      }
    }
    function pinVersion(){
      const field=node('input');
      field.placeholder='输入完整模型 ID';field.ariaLabel='模型 ID';field.maxLength=140;field.spellcheck=false;
      const line=node('div','mi-version'),note=node('small','mi-hint');
      const use=button('使用','',async()=>{
        const value=field.value.trim();
        if(!value||use.disabled)return;
        field.readOnly=use.disabled=true;
        note.textContent='正在读取可选强度…';
        try{
          const {models:choices}=await fetchModels(value);
          if(!current())return;
          const match=selectedModel(choices,value);
          if(!match){note.textContent='当前登录没有返回此模型，请检查 ID。';return}
          const row=match.id===value?match:{...match,id:value,name:value};
          if(!rows.some(m=>m.id===row.id)){
            const alias=rows.findIndex(m=>m.id&&m.resolvedModel===value);
            rows.splice(alias<0?rows.length:alias+1,0,row);
          }
          select(row);
        }catch(e){note.textContent=e.message}
        finally{field.readOnly=use.disabled=false}
      },true);
      field.onkeydown=e=>{
        if(e.key!=='Enter'||e.isComposing||e.keyCode===229)return;
        e.preventDefault();use.click();
      };
      line.append(field,use);
      box.replaceChildren(info,line,note,button('返回模型列表','arrow-left',fill,true));field.focus();
    }
    function fill(){
      const list=node('div','mi-model-list');
      const {row:current,level:chosen}=selectionFor(d);
      for(const r of rows){
        const b=button(modelName(r.id,r),'',()=>select(r),true);
        if(provider==='claude'&&r.id&&r.id===r.resolvedModel){
          b.append(node('small','mi-pinned-version','固定版本'));
          b.ariaLabel+='，固定版本';
        }
        if(r.resolvedModel)b.title=r.resolvedModel;
        b.ariaPressed=String(current===r);
        if(current===r)b.append(DualIcon('check',15));
        list.append(b);
      }

      scope.hidden=!running();
      if(!scope.hidden)scope.textContent='本轮使用 '+currentModel()+'，更改将在下一轮生效。';
      box.replaceChildren(info,scope,list);
      const efforts=current?.efforts;
      if(!efforts?.length){
        if(current)box.append(node('small','mi-hint','此模型没有可选的思考强度。'));
        return;
      }
      const choices=node('div','mi-segment');
      for(const level of efforts){
        const b=button(labels[level]||level,'',()=>{
          d.model=d.model||current.id;
          d.effort=level;selected();box.hidePopover();input.focus();
        },true);
        b.ariaPressed=String(chosen===level);choices.append(b);
      }
      box.append(node('small','mi-hint','思考强度'),choices);
    }
    if(provider==='claude')info.append(button('指定模型 ID…','plus',pinVersion));
    fill();
  }
  const elapsed=DualActivity.elapsed;
  function tick(){
    const entry=entries.get(messages.at(-1)?.seq);
    const v=entry?.state==='running'?entry.activity:null;
    const busy=running(),waiting=window.MioTalk?.relation(item.id);
    const peer=waiting?.outgoing?waiting:null;
    const sending=draft.pending===true&&!busy;
    const on=!!(busy||sending||peer);
    if(!on){
      clock.active.delete(tick);
      pulse.update();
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
    else if(sending)text='正在发送';
    else if(retry)text=phase?.text||item.progress;
    else if(peer&&!['reply','thought'].includes(kind))text=peer.text;
    else if(kind==='thought'||!kind&&item.state==='thinking')text='正在思考';
    else if(kind==='reply')text='正在回复';
    const motion=!ask&&!down&&!retry;
    const tone=ask?'approval':down?'offline':retry?'retry':peer&&!busy?'waiting':'active';
    const silence=last&&motion&&busy&&!peer&&now-last>=(kind==='tool'?300000:60000)?Math.floor((now-last)/60000)+' 分钟没有新内容':'';
    pulse.update({person:item,status:text,active:motion,tone,startedAt:ask||down?null:start,now,
      silence,tool:kind==='tool',activity:v&&!v.detail.hidden?v.detail:null});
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
    const heading=node('strong','mi-approval-title',ask.label);
    heading.prepend(DualIcon(DualActivity.stepIcon(ask.label),16));
    approval.append(heading);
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
    MioComposer.actions(send,insert,stop,{
      disabled:!!draft.pending||(!input.value.trim()&&!draft.files.length)||!loaded,
      busy:running()&&!target.active(),steer:item.steer,sending:draft.pending===true
    });
  }
  function showFollowups(){
    const rows=(item.followups||[]).filter(f=>f.state!=='accepted'||item.turnSeq===f.seq);
    const key=JSON.stringify([item.id,!!draft.pending,rows,rows.length?draft.catalog?.value?.appliedModel:null,
      rows.length?draft.catalog?.value?.appliedEffort:null]);
    if(followups.key===key)return;
    followups.key=key;
    followups.hidden=!rows.length;
    followups.replaceChildren(...rows.map(f=>{
      const row=node('div','mi-followup'),text=node('span','mi-followup-text',f.text);
      row.dataset.state=f.state;
      text.title=[f.text,...(f.files||[]).map(file=>file.name)].join('\n');
      const state={queued:'排队中',held:'未发送',sending:'正在送达',pending:'等待接收',accepted:'已收到',
        unknown:'未确认收到',failed:f.reason||'未送出'}[f.state];
      const selection=f.selection;
      const pick=selection&&selectionFor(selection);
      const model=pick&&[pick.name,labels[pick.level]].filter(Boolean).join(' · ');
      const label=node('small','',[model,state].filter(Boolean).join(' · '));
      label.title=label.textContent;
      row.append(DualIcon(f.state==='accepted'?'check':f.files?.length?'paperclip':'message-square',14),text,label);
      if(['queued','held','failed','unknown'].includes(f.state)){
        const dismiss=f.state==='unknown';
        const recover=button(dismiss?'已核对，移除提示':'取回到输入框',dismiss?'x':'undo-2',async()=>{
          const id=item.id,d=draft;
          if(d.pending)return;
          d.pending='recover';refresh();
          try{
            const back=await api('cancel-followup',{id,followup:f.id,dismiss});
            if(!dismiss){
              clearRequest(d,id);
              d.text=[d.text,back.text,back.citation].filter(Boolean).join('\n');
              for(const file of back.files||[])d.files.push({...file,uploaded:file});
              if(!d.changed&&back.selection){
                Object.assign(d,back.selection,{changed:true});
                sessionStorage.setItem('mio.next.'+id,JSON.stringify({...back.selection,changed:true}));
              }
              if(draft!==d)return sessionStorage.setItem('mio.draft.'+id,d.text);
              input.value=d.text;stash();redrawFiles();fit();refresh();input.focus();
            }
            if(item?.id===id)fetchLatest();
          }finally{
            d.pending=false;
            if(draft===d)refresh();
          }
        });
        recover.disabled=!!draft.pending;
        row.append(recover);
      }
      return row;
    }));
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
    canSend();showFollowups();reply.sync();
    const source=!direct&&item.kind!=='draft'&&item;
    MioComposer.context(gauge,source?.context?.used,source?.context?.window,source?.metrics,
      source&&busy&&source.id+'|'+source.turnSeq);
    transfer.sync(input,item);
    choose.disabled=!!draft.pending;
    folder.disabled=choose.disabled||!!item.transfer;
    folder.classList.toggle('mi-same-project',!!item.transfer);
    folder.ariaLabel=item.transfer?'原对话所在项目 · '+folder.title:'选择项目';
    tick();
    model.hidden=direct;model.disabled=!!draft.pending;
    add.disabled=direct||!!draft.pending;
    const {name:chosen,level}=selectionFor(draft);
    const pending=busy&&(draft.changed||item.followups?.some(f=>f.state==='queued'));
    MioComposer.selection(model,chosen,labels[level]||level,pending);
    model.title=(busy?'本轮使用 '+currentModel()+' · 为下一轮':'')+'选择模型与思考强度';
    input.placeholder=MioComposer.placeholder(direct,busy,item.steer,messages.length||hasEvents);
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
    title.textContent=item.alias||threads.settings(item).title||item.title;
    title.title=[item.title,names[item.provider],item.modelLabel].filter(Boolean).join(' · ');
    project.textContent=item.cwd?.split('/').filter(Boolean).at(-1)||'';
    project.title=item.cwd;
    account.textContent=item.profileName||names[item.provider];
    account.title=[names[item.provider],item.mioSourceName||item.profileName||(item.provider==='codex'?'网关默认':'当前登录'),item.configName].filter(Boolean).join(' · ');
    tools.update(buttons,item);
    if(!draft.changed){
      const next=item.followups?.findLast(f=>f.state==='queued')?.selection||item;
      draft.model=next.model||'';
      draft.effort=next.effort||'';
    }
    target.sync();
    preview.replaceChildren();
    const locked=item.native||item.returning||item.kind==='history'&&!item.canResume;
    if(item.forkPending)preview.append(node('span','','分支草稿 · 首次发送时独立接续，项目文件保持现状。'));
    if(item.returning)preview.append(node('span','','正在接回终端记录…'));
    else if(item.native){
      preview.append(node('span','','原对话已在终端中打开'),button('前往终端','square-terminal',()=>open(item.native),true));
    }else if(locked){
      preview.append(node('span','',item.resumeReason||'原对话暂时只读'),button('重新检查','rotate-ccw',()=>open(item.id),true));
    }
    form.hidden=!!locked;
    if(!locked&&item.host==='mac'&&(item.provider==='claude'&&(!draft.model||!draft.effort)||
       item.provider==='codex'&&fresh&&!draft.model))readCatalog();
    showApproval();refresh();
    for(const b of list.querySelectorAll('.mi-change-toggle'))b.disabled=running()||!!item.native||!!item.returning;
    for(const b of list.querySelectorAll('.mi-fork'))b.disabled=!item.canFork;
  }
  function renderChanges(entry,m){
    if(!m.changes?.length)return;
    if(entry.changeKey===JSON.stringify(m.changes))return;
    entry.changeKey=JSON.stringify(m.changes);
    entry.changeController?.abort();
    entry.changes?.remove();
    const controller=entry.changeController=new AbortController();
    const section=entry.changes=node('section','mi-turn-changes');
    const count=node('div','mi-change-count','改了 '+m.changes.length+' 个文件');
    count.prepend(DualIcon('pencil-line',15));
    section.append(count);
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
      const disk=node('p','mch-note mt-disk');
      row.ontoggle=async()=>{
        if(!row.open||requesting)return;
        requesting=true;
        if(!loaded)detail.replaceChildren(node('p','mch-note','正在读取…'));
        try{
          const data=await api('turn-change',params);
          if(controller.signal.aborted)return;
          disk.textContent=file.undone?'已撤回。下方保留当时的改动。':data.diskState==='changed'?'文件后来有改动。下方是本轮记录，预览显示当前文件。':
            data.diskState==='unknown'?'无法核对当前文件。下方是本轮记录。':'';
          disk.hidden=!disk.textContent;
          if(loaded)return;
          const info=node('div','mch-meta');
          const preview=button('预览当前文件','file-text',()=>{
            const ref=MioPreview.ref(session,{path:session.cwd.replace(/\/$/,'')+'/'+file.path});
            MioPreview.open({...ref,type:ref.type||'text'},true);
          },true);
          preview.disabled=!!file.undone&&file.status==='A';
          const quote=button('引用','messages-square',()=>MioTalk.quoteFile(session,{path:file.path,location:disk.hidden?'本轮改动':'本轮改动记录（请核对当前版本）',text:data.diff?.length<=1800?data.diff:''}),true);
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
          detail.replaceChildren(disk,info);
          if(file.unsafe)detail.append(node('p','mch-note','文件同时有其他改动或编辑前内容无法完整核对。'));
          if(data.diff)await MioChanges.patch(data.diff,file,session,info,controller.signal);
          else detail.append(node('p','mch-note',data.kind==='large'?'差异较大，无法展示。':'文件内容没有变化。'));
          loaded=true;
        }catch(e){
          if(loaded){disk.hidden=false;disk.textContent='无法核对当前文件。下方是本轮记录。'}
          else detail.replaceChildren(node('p','mch-note',e.message));
        }finally{requesting=false}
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
      entry.stream=MioLiveMarkdown(entry.content,context(item));
      entry.content.classList.add('mi-stream');
      if(m.text){entry.stream.set(m.text,true);entry.stream.draw()}
      return;
    }
    entry.stream=null;
    entry.activity?.peekSize?.disconnect();
    entry.content.classList.remove('mi-stream');
    if(m.followups?.length){
      // Some CLIs consume an addition at a tool boundary, others produce
      // a second answer. Keep the addition beside the answer that used it.
      let start=0;
      function answer(end){
        if(end>start){
          const block=node('div','mi-answer-part');
          renderMarkdown(block,m.text.slice(start,end),context(item));
          entry.content.append(block);
          start=end;
        }
      }
      for(const f of m.followups){
        answer(f.offset||0);
        const row=node('div','mi-supplement',f.text);
        row.prepend(DualIcon('message-square',14));entry.content.append(row);
        if(f.files?.length)entry.content.append(MioMessage.fileList(context(item),f.files));
      }
      answer(m.text.length);
    }else if(m.text){
      const session=context(item);
      if(m.role!=='user'||!transfer.render(entry.content,m.text,item,session,m.seq))renderMarkdown(entry.content,m.text,session);
    }
    if(m.files?.length){
      const files=MioMessage.fileList(context(item),m.files);
      if(m.role==='user')entry.content.before(files);
      else entry.content.after(files);
    }
    const actions=node('div','mi-message-actions');
    if(m.at&&!m.original){
      const stamp=node('time');
      DualView.messageTime(stamp,m.at);
      if(m.elapsed>=10000)stamp.textContent+=' · '+elapsed(m.elapsed);
      if(m.usage)stamp.title+=' · 输入 '+m.usage.input+' · 输出 '+m.usage.output+' tokens';
      actions.append(stamp);
    }
    if(m.text){
      const text=()=>entry.el.mioReceiptText||m.text;
      const copy=button('复制','copy',async()=>{await copyTextToClipboard(text());DualView.copyFeedback(copy)});
      actions.append(copy,reply.button(entry.content,text,m.role==='user'?'user':'agent',names[item.provider]));
    }
    if(m.role==='assistant'&&m.text&&m.state!=='running'){
      if(item.cwd&&item.host==='mac')actions.append(button('带到新对话…','messages-square',()=>transfer.prepare(item,m.seq)));
      if(m.forkPoint){
        const branch=button('从这条回复新建分支','git-fork',()=>threads.fork(item,m.seq));
        branch.classList.add('mi-fork');branch.disabled=!item.canFork;
        actions.append(branch);
      }
      transfer.action(actions,item,()=>m.text);
    }
    if(m.role==='user'&&!m.from&&!m.wake&&!m.direct&&m.text){
      actions.append(button('放回输入框','pencil-line',()=>{
        input.value=[input.value,transfer.short(m.text,item,m.seq)].filter(Boolean).join('\n');
        input.dispatchEvent(new Event('input'));input.focus();
      }));
    }
    renderChanges(entry,m);
    if(m.reason)entry.el.append(node('div','mi-warning',m.reason));
    if(actions.childNodes.length)entry.el.append(actions);
    if(entry.assignment&&m.state==='done'&&m.text&&!m.reason&&!m.followups?.length)
      MioMessage.delivery(entry.el,entry.assignment,true);
  }
  function assignment(m){
    if(m?.role!=='user'||m.direct||(!m.from&&!m.wake))return;
    const sender=m.from&&member(m.from);
    return {group:m.group,no:m.no,from:m.from,wake:m.wake,
      name:sender?.alias||sender?.title||names[m.from?.split(':')[0]],face:sender?size=>face(sender,size):null};
  }
  function bubble(m,previous){
    const user=m.role==='user';
    const received=assignment(m);
    const el=node('article','mi-message'+(user&&!received?' mi-user':'')+(m.direct?' mi-incoming':''));
    el.dataset.seq=m.seq;
    el.dataset.at=m.at||0;
    if(m.direct)el.append(node('div','mi-origin','你 · 直接消息'));
    if(m.native&&user)el.append(node('small','mi-cited','原生终端'));
    if(m.citation)el.append(node('small','mi-cited','已引用成员的答复'));
    const content=node('div','markdown-body');
    el.append(content);
    const entry={el,content};
    // queue() persists both sides together with one timestamp. Do not infer
    // ownership across a page boundary, a direct @, or an automated wake.
    if(m.role==='assistant'&&m.at&&previous?.at===m.at&&!previous.wake&&previous.userFacing===false)
      entry.assignment=assignment(previous);
    paint(entry,m);
    if(received)MioMessage.delivery(el,received);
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
    const view=entry.activity={detail,peek,peekText,steps,omitted,rows:[],version:-1,manual:choice!==null,
      thoughtMs:0,operationCount:0,phase:null};
    if(choice!==null)detail.open=choice==='open';
    detail.mioOpen=open=>{
      view.manual=true;
      detail.open=open;
      sessionStorage.setItem(preference,open?'open':'closed');
      activityLabel(entry);
    };
    summary.onclick=e=>{e.preventDefault();detail.mioOpen(!detail.open)};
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
      const mark=node('span','mi-step-mark'),body=node('div','mi-step-body');
      if(meta){body.append(meta);mark.append(DualIcon('lightbulb',15))}
      body.append(text);el.append(mark,body);
      row={kind:patch.kind,at:patch.at,el,text,value,meta,mark};
      if(!thought){row.count=node('small','mi-step-count');body.append(row.count)}
      view.rows.push(row);view.omitted.before(el);
      if(thought){
        view.latest=patch.index;view.peekText.data='';view.peek.hidden=true;
        view.peekFlow=MioReplyText((piece,text,end)=>{
          if(piece.length===end)view.peekText.data=piece;
          else view.peekText.appendData(piece);
        });
        if(entry.state==='running'&&!view.peekSize){
          const content=node('div');
          view.peek.append(content);content.append(view.peekText);
          view.peekSize=new ResizeObserver(()=>{if(!view.manual)view.peek.scrollTop=view.peek.scrollHeight});
          view.peekSize.observe(content);
        }
      }
    }
    const previous=row.value.length;
    const offset=patch.length-patch.append.length;
    if(previous<offset)return false;
    if(patch.length>previous){
      const append=patch.append.slice(previous-offset);
      row.value.appendData(append);
      if(row.kind==='thought'&&view.latest===patch.index){
        view.peek.hidden=false;
        if(entry.state==='running'){
          view.peekFlow.set(row.value.data,patch.snapshot);
          if(patch.snapshot)view.peekFlow.draw();
          else present(entry);
        }
      }
    }
    if(row.meta){
      if(patch.elapsed!==undefined)row.elapsed=patch.elapsed;
      if(patch.omitted)row.omitted=true;
      row.text.hidden=!row.value.length;
      thoughtLabel(row);
    }else{
      const icon=DualActivity.stepIcon(row.value.data);
      if(row.icon!==icon){row.icon=icon;row.mark.replaceChildren(DualIcon(icon,15))}
    }
    return true;
  }
  // The same step several times in a row reads as one line with a count.
  function foldSteps(view){
    let first,count=0;
    const close=()=>{
      const text=count>1?'×'+count:'';
      if(first&&first.count.textContent!==text)first.count.textContent=text;
    };
    for(const row of view.rows){
      if(row.kind==='thought'){
        if(!row.el.hidden){close();first=null}
        continue;
      }
      const same=!!first&&!!row.value.length&&first.value.data===row.value.data;
      if(row.el.hidden!==same)row.el.hidden=same;
      if(same)count++;
      else{close();first=row;count=1}
    }
    close();
  }
  function thoughtLabel(row,live){
    const duration=row.elapsed??live;
    row.meta.textContent='思考'+(duration!==undefined?' '+elapsed(duration):'')+(row.omitted?' · 已省略':'');
    // The summary line already counts the time. A step earns its own row by
    // saying something, or by having taken a while without saying it.
    const written=!!row.value.length;
    row.meta.hidden=written&&!row.omitted;
    row.el.hidden=!written&&!row.omitted&&(row.elapsed===undefined||row.elapsed<1000);
  }
  function activityLabel(entry){
    const v=entry.activity;
    if(!v)return;
    const live=entry.state==='running';
    const hasText=v.rows.some(r=>r.kind==='thought'&&r.value.length);
    foldSteps(v);
    v.detail.hidden=live&&!hasText&&!v.operationCount&&!v.thoughtMs&&!v.rows.some(r=>r.value.length);
    DualActivity.summary(v.detail,{thought:live?hasText:v.thoughtMs||v.rows.some(r=>r.kind==='thought'),
      thoughtMs:live?0:v.thoughtMs,operations:v.operationCount,omitted:!v.omitted.hidden});
    const automatic=live&&hasText&&!entry.answerStarted&&!v.manual;
    v.detail.classList.toggle('mi-activity-auto',automatic);
    if(!v.manual&&v.detail.open!==automatic)v.detail.open=automatic;
  }
  function syncActivity(entry,m){
    if(m.role!=='assistant'||!m.activities?.length&&!m.thoughtMs&&!m.operationCount&&m.state!=='running')return;
    const v=activityView(entry),version=m.activityVersion??0;
    if(m.activityAt)entry.lastActivityAt=m.activityAt;
    if(version<v.version)return;
    for(const [index,row] of (m.activities||[]).entries()){
      const text=row.text||'';
      activityRow(entry,{index,snapshot:true,kind:row.kind||'tool',at:row.at,append:text,length:text.length,elapsed:row.elapsed,omitted:row.omitted});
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
    if(m.state==='running'&&entry.stream){
      // A snapshot may predate a delta already received but not yet painted.
      const text=m.text||'';
      if(!entry.stream.text.startsWith(text)){
        entry.stream.set(text,true);
        entry.stream.draw();
      }
    }else showResult(entry,m);
    entry.answerStarted=!!(entry.stream?.text||m.text);
    syncActivity(entry,m);
  }
  function populate(result,prepend=false){
    const {item:fresh}=result;
    if(fresh.id!==item?.id)return;
    const oldHeight=prepend?log.scrollHeight:0;
    for(const [i,m] of result.messages.entries()){
      const entry=entries.get(m.seq);
      if(entry){
        if(entry.state==='running')paint(entry,m);
        else{renderChanges(entry,m);syncActivity(entry,m)}
      }else{
        const added=bubble(m,result.messages[i-1]);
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
    if(!prepend)reveal();
    if(!prepend&&fresh.unread&&!document.hidden&&pane?.painting!==false&&main.offsetWidth&&follow)
      api('read',{id:fresh.id}).catch(warn);
  }
  async function earlier(){
    const id=item.id,stamp=load;
    older.disabled=true;
    try{
      if(more){
        const result=await api('details',{id,before:messages[0].seq});
        if(stamp===load)populate(result,true);
      }else{
        const params=item.kind==='chat'?{id}:{provider:item.provider,thread:item.thread,cwd:item.cwd,source:item.source};
        const result=await api('older',{...params,before:originalBefore});
        if(stamp!==load)return;
        originalLoaded=true;
        originalBefore=result.before;
        note.textContent=result.notice||note.textContent;
        const next=messages[0]?.seq||0;
        const page=result.messages.map((m,i)=>({...m,seq:Math.min(0,next)-result.messages.length+i,original:true}));
        populate({item,messages:page,more:false},true);
      }
    }finally{if(stamp===load)older.disabled=false}
  }
  function applyResponse(result){
    // A slow HTTP response can arrive after newer progress, an accepted
    // supplement or even the start of the next turn on the event stream.
    if(item?.id!==result.item.id)return;
    if(item.revision>result.item.revision){
      if(!result.messages||messages.at(-1)?.seq>result.messages.at(-1)?.seq)return;
      result.item=item;
    }else remember(result.item);
    if(result.messages)populate(result);
  }
  // Subscribe before loading. Share a single details request, then replay
  // only the frames that the snapshot did not include.
  let fetching;
  function fetchLatest(){
    if(!item||item.kind!=='chat')return;
    if(fetching?.stamp===load){
      fetching.refresh=true;
      return fetching.promise;
    }
    const id=item.id,stamp=load;
    const read=fetching={stamp,frames:[],refresh:false};
    return read.promise=api('details',{id}).then(result=>{
      if(stamp!==load||item?.id!==id)return;
      fetching=null;
      applyResponse(result);
      for(const frame of read.frames)receive(frame,true);
      if(read.refresh&&!fetching)return fetchLatest();
    }).catch(e=>{
      if(stamp===load){fetching=null;reveal();warn(e)}
    });
  }
  function receive(frame,replay=false){
    const {dialog,seq,delta,length,finished,change,activity}=frame;
    if(item?.id!==dialog)return;
    const entry=entries.get(seq);
    if(change){
      if(!replay&&fetching?.stamp===load)fetching.frames.push(frame);
      updateChange(entry,change);return;
    }
    if(entry&&entry.state!=='running')return;
    if(finished)return fetchLatest();
    const stream=entry?.stream;
    if(!stream||typeof delta==='string'&&length-delta.length>stream.text.length){
      if(replay)return;
      if(fetching?.stamp!==load)fetchLatest();
      fetching?.frames.push(frame);
      return;
    }
    if(typeof delta==='string'&&length>stream.text.length){
      const offset=length-delta.length;
      const fresh=delta.slice(stream.text.length-offset);
      if(!replay)MioComposer.incoming(gauge,fresh);
      stream.set(stream.text+fresh);
      entry.answerStarted=true;
      present(entry);
    }
    if(activity&&!receiveActivity(entry,activity))return fetchLatest();
    entry.lastActivityAt=Date.now();
    if(activity)tick();
  }
  async function show(next,carry){
    transferPosition=null;
    stash();
    if(next.id===item?.id&&next.kind==='chat'&&loaded&&!carry&&!error.textContent){
      identity(next);focus();return;
    }
    leave();
    fetching=null;
    const stamp=++load;
    item=next;main.dataset.thread=next.id;
    draft=carry||drafts.get(item.id)||{text:sessionStorage.getItem('mio.draft.'+item.id)||'',files:[],
      request:sessionStorage.getItem('mio.request.'+item.id),
      ...JSON.parse(sessionStorage.getItem('mio.next.'+item.id))};
    drafts.set(item.id,draft);
    loaded=false;
    entering=item.kind!=='draft';
    approvalDiff?.abort();displayedAsk=undefined;approval.replaceChildren();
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
    if(resume(item))return;
    log.setAttribute('aria-busy','true');
    if(item.kind==='chat')return fetchLatest();
    try{
      const data=await details(item);
      if(load!==stamp||!item||item.id!==data.id)return;
      populate({item:data,before:data.before,notice:data.notice,messages:data.messages.map((m,i)=>({...m,seq:i+1,original:true}))});
    }catch(e){if(load===stamp){reveal();warn(e)}}
  }
  function close(){
    if(!item)return;
    stash();load++;leave();fetching=null;
    item=null;draft=null;main.hidden=true;refreshOverview();
    if(!pane)root.classList.remove('mi-open');
    clock.active.delete(tick);
    approvalDiff?.abort();displayedAsk=undefined;approval.replaceChildren();filelist.replaceChildren();
    target.sync();
  }
  // Inviting from a new AGY/Claude tab gives that tab a stable identity.
  // Preserve the same unsent draft as on the first send, without dispatching it.
  async function openDraft(){
    const previous=item,d=draft,recipient=await materialize(previous);
    if(item?.id!==previous.id)return;
    target.move(previous.id,recipient.id);
    reply.move(previous.id,recipient.id);
    drafts.delete(previous.id);sessionStorage.removeItem('mio.draft.'+previous.id);
    sessionStorage.removeItem('mio.next.'+previous.id);
    if(d.changed)sessionStorage.setItem('mio.next.'+recipient.id,JSON.stringify({model:d.model,effort:d.effort,changed:true}));
    transfer.stage(previous,recipient);
    await open(recipient.id,d,pane?{target:pane.key,replace:true}:undefined);
    sessionStorage.removeItem('mio.fresh.'+previous.id);
    sessionStorage.removeItem('mio.draft.'+previous.id);
    return recipient;
  }
  form.onsubmit=async e=>{
    e.preventDefault();
    if(!loaded||send.disabled||send.hidden||draft.pending)return;
    const d=draft,previous=item,now=e.submitter===insert;
    if(now&&insert.hidden)return;
    const delivery=now?'now':running()?'next':undefined;
    let recipient=item,result;
    const submitted=input.value,text=reply.wrap(submitted.trim());
    const destinations=target.list();
    if(transfer.active(previous)&&(destinations.length||!transfer.valid(previous)))
      return warn('交接草稿只能发给当前项目的新助手，请先移除收件人并核对目录。');
    let reference;
    try{reference=target.reference()}catch(err){return warn(err)}
    if(destinations.length&&(reference||reply.active()))return warn('引用内容只会发给当前对话，请先移除引用再直接发送。');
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
        recipient=await openDraft();
        if(!recipient)return;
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
        // Preserve the id on a lost HTTP acknowledgement. An unchanged
        // draft can be submitted again without dispatching it twice.
        d.request||=crypto.randomUUID();
        sessionStorage.setItem('mio.request.'+recipient.id,d.request);
        result=await api('send',{id:recipient.id,request:d.request,text:transfer.wrap(recipient,text),delivery,
          seq:delivery?previous.turnSeq:undefined,model:d.model,effort:d.effort,files,reference});
        transfer.sent(result.item||recipient,result.messages?.findLast(m=>m.role==='user')?.seq);
        reply.clear(recipient.id);
        target.timeline.clear(recipient.id);
        if(!now){
          d.changed=false;
          sessionStorage.removeItem('mio.next.'+recipient.id);
        }
        applyResponse(result);
      }
      if(drafts.get(recipient.id)!==d)return;
      clearRequest(d,recipient.id);
      d.files=[];
      if(d.text===submitted){
        d.text='';
        sessionStorage.removeItem('mio.draft.'+recipient.id);
      }
      if(draft===d){
        input.value=d.text;redrawFiles();fit();if(main.contains(document.activeElement))input.focus();toBottom(true);
      }
    }catch(err){
      if(transfer.active(recipient))transfer.discard(recipient);
      if(err.status===409)clearRequest(d,recipient.id);
      if(draft===d)warn(err);else notify(err);
    }finally{
      d.pending=false;
      if(draft===d)refresh();
      // A reopened tab can own this draft while the original view is gone.
      else settleDraft(recipient.id,d,result);
    }
  };
  function syncDraft(result){
    if(!item)return;
    if(result)applyResponse(result);
    if(input.value!==draft.text){input.value=draft.text;fit()}
    redrawFiles();target.sync();
  }
  function focus(){
    syncDraft();
    input.focus({preventScroll:true});
    if(item?.kind==='chat'&&item.unread&&follow)api('read',{id:item.id}).catch(warn);
  }
  function visible(){
    if(!document.hidden&&pane?.painting!==false&&item?.kind==='chat'&&main.offsetWidth)fetchLatest();
  }
  document.addEventListener('visibilitychange',visible);
  function capturePosition(){if(item)transferPosition={offset:log.scrollTop,wasFollowing:follow}}
  function attachPane(next,release){
    const {offset,wasFollowing}=next&&transferPosition||{offset:log.scrollTop,wasFollowing:follow};
    transferPosition=null;
    if(next)for(const id of recent.keys())dropRecent(id);
    pane=next;unmount=release;
    if(!next)resumePaint();
    if(next){next.el.append(main);next.actions.prepend(buttons,options);root.classList.remove('mi-open')}
    else{shell.append(main);header.append(buttons,options);if(item)root.classList.add('mi-open')}
    main.getBoundingClientRect();
    log.scrollTop=offset;follow=wasFollowing;
    requestAnimationFrame(()=>{log.scrollTop=offset;follow=wasFollowing});
  }
  function dispose(){
    const id=item?.id;
    close();size.disconnect();
    for(const id of recent.keys())dropRecent(id);
    document.removeEventListener('visibilitychange',visible);
    target.timeline.dispose?.();main.remove();unmount?.(id);
  }
  function syncContacts(){
    if(!item)return;
    tools.update(buttons,item);
    target.sync();
  }
  return {show,close,dispose,openDraft,attachPane,resumePaint,tick:()=>{if(item)tick()},capturePosition,header,identity,updateConnection,receive,fetchLatest,syncDraft,syncContacts,refreshOverview,target,input,selected:()=>item,focus};
};
