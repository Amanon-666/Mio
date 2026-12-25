// Claude Code and Antigravity use the same conversation surface. The relay
// owns the turn even while its view is hidden or the page is reloading.
window.MioConversationView=function({node,button,api,face,names,tools,composer,start,context,open,notify,remember,details,materialize,member,menu,threads,transfer,pane,drafts,settleDraft,unmount,connectionLine,clock}){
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
  function updateDraft(reset=false,focus=true){
    if(reset){
      draft.changed=false;draft.catalog=null;item.modelName='';warn('');
    }
    const login=item.provider==='codex'?MioLaunch.codexSource(item.mioSourceId,item.mioSourceName):item.profileName;
    const picked=item.provider==='codex'&&MioLaunch.workspaceOnly?'':login||item.configName;
    choose.replaceChildren(face(item,18),node('span','mi-agent-name',names[item.provider]));
    if(picked)choose.append(node('span','mi-agent-login',picked));
    choose.append(DualIcon('chevron-down',13));
    choose.title=choose.ariaLabel=[names[item.provider],login||'本机默认登录',item.configName].filter(Boolean).join(' · ')+'，选择助手与登录';
    folder.replaceChildren(DualIcon('folder',19),node('span','',pathLeaf(item.cwd)||'选择项目'),DualIcon('chevron-down',15));
    folder.title=item.cwd||'选择项目';
    identity(item);
    start.keep(item);
    // The login menu stays open between choices and keeps its own focus.
    if(focus&&choose.ariaExpanded!=='true')input.focus();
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
  form.append(picker,followups,filelist,reply.files,target.chips,target.timeline.quote,reply.bar,input,bar,gauge);
  body.append(note,older,welcome,list);
  log.append(body);
  footer.append(bottom,folder,status,approval,error,preview,connection,form);
  function place(){
    const events=target.timeline.place(list);
    if(hasEvents!==!!events){hasEvents=!!events;refresh()}
    welcome.hidden=!!events||!!messages.length;
    if(!welcome.hidden)welcome.textContent=item?.kind==='history'?'没有可预览的正文':'在下方输入第一条消息。';
    toBottom();
  }
  target.timeline.listen(place);
  main.append(header,log,footer);
  let entries=new Map();
  const labels=MioComposer.labels;
  let item,draft,messages=[],more=false,follow=true,load=0,displayedAsk,loaded=false;
  let originalBefore=null,originalLoaded=false,hasEvents=false,approvalDiff,transferPosition;
  function warn(e){
    error.textContent=e?.message||e||'';
  }
  function toBottom(force){
    if(force)follow=true;
    if(follow){log.scrollTop=log.scrollHeight;bottom.hidden=true}
  }
  // Opening words to read them lets go of the newest line. The next frame
  // knows the new height and follows again only if the reader is still there.
  function holdPlace(){
    follow=false;rememberLine();
    requestAnimationFrame(()=>log.onscroll());
  }
  // A pixel offset drifts by many turns when text wraps at a new width.
  // Track one visible block while reading; do no work while following output.
  let anchor;
  function rememberLine(){
    if(!list.childElementCount||!log.clientWidth)return;
    const box=log.getBoundingClientRect(),y=box.top+box.height*.35;
    const hit=document.elementFromPoint(box.left+box.width/2,y)?.closest('p,li,pre,h1,h2,h3,.mi-message');
    let el=hit&&list.contains(hit)?hit:null;
    if(!el){
      const rows=list.children;
      let lo=0,hi=rows.length-1;
      while(lo<hi){
        const mid=(lo+hi)>>1;
        if(rows[mid].getBoundingClientRect().bottom<y)lo=mid+1;else hi=mid;
      }
      el=rows[lo];
    }
    anchor={el,width:box.width,top:el.getBoundingClientRect().top-box.top};
  }
  function restoreLine(){
    if(!anchor||!list.contains(anchor.el)||!log.clientWidth)return;
    const box=log.getBoundingClientRect();
    if(box.width===anchor.width)return;
    anchor.width=box.width;
    log.scrollTop+=anchor.el.getBoundingClientRect().top-box.top-anchor.top;
  }
  // Moving a room back to the shell briefly gives its log zero width.
  // WebKit can dispatch the resulting scroll-to-zero before the next paint.
  function placeRoom(){
    if(!pendingPosition||!log.clientWidth)return false;
    const {offset,wasFollowing}=pendingPosition;
    pendingPosition=null;follow=wasFollowing;
    if(follow)toBottom();
    else{log.scrollTop=offset;restoreLine()}
    return true;
  }
  let pendingPosition;
  log.onscroll=()=>{
    if(!item||!log.clientWidth||placeRoom())return;
    if(!follow&&anchor&&Math.round(anchor.width)!==log.clientWidth)restoreLine();
    follow=log.scrollHeight-log.clientHeight-log.scrollTop<56;
    if(follow)anchor=null;else rememberLine();
    bottom.hidden=follow||!messages.length;
  };
  const size=new ResizeObserver(()=>{
    if(!item||main.hidden||placeRoom())return;
    if(follow)toBottom();else restoreLine();
  });
  size.observe(body);
  size.observe(log);
  // Keep the stream offsets current, but don't parse a hidden tab's
  // unfinished Markdown on each frame. Final replies still reconcile normally.
  function resumePaint(){
    const entry=entries.get(messages.at(-1)?.seq);
    if(entry?.activity?.deferred)activityLabel(entry);
    if(entry?.deferred)present(entry);
    if(item)tick();
  }
  function present(entry){
    if(entry.frame)return;
    entry.deferred=pane?.painting===false;
    if(entry.deferred)return;
    entry.frame=requestAnimationFrame(()=>{
      entry.frame=0;
      if(entry.state!=='running'||!item)return;
      if(pane?.painting===false){entry.deferred=true;return}
      flow(entry);
      if(entry.stream.draw())present(entry);
    });
  }
  // Completed turns have stable seq numbers. Keep the last few transcripts
  // off DOM so a return visit preserves disclosure and reading position.
  const recent=new Map();
  const calm=matchMedia('(prefers-reduced-motion: reduce)');
  let entering=false,turning;
  function reveal(){
    if(!entering)return;
    entering=false;
    log.removeAttribute('aria-busy');
    turning?.cancel();
    turning=calm.matches?null:list.animate([{opacity:.5},{opacity:1}],{duration:130,easing:'ease-out'});
  }
  function releaseEntries(rows){
    for(const entry of rows.values()){
      cancelAnimationFrame(entry.frame);
      entry.changeController?.abort();
    }
  }
  function dropRecent(id){
    const prior=recent.get(id);
    if(prior)releaseEntries(prior.entries);
    recent.delete(id);
  }
  function leave(keep=true){
    if(older.parentElement===list)welcome.before(older);
    if(keep&&!pane&&loaded&&!older.disabled&&item?.kind==='chat'&&!running()&&!item.native&&!item.returning&&
       !fetching&&entries.size&&(!follow||entries.size<=160)&&messages.at(-1)?.state!=='running'){
      dropRecent(item.id);
      // One expanded history can be large after a full-text search. Retain it
      // while the reader checks a neighbour, never three such histories.
      if(entries.size>160)for(const [id,view] of recent)if(view.entries.size>160)dropRecent(id);
      const rows=[...list.children].filter(node=>node.classList.contains('mi-message'));
      recent.set(item.id,{entries,messages,rows,more,originalBefore,originalLoaded,note:note.textContent,
        follow,anchor,offset:log.scrollTop,revision:item.revision,updated:item.updated,count:item.count});
      while(recent.size>3)dropRecent(recent.keys().next().value);
    }else releaseEntries(entries);
    pendingPosition=null;anchor=null;entries=new Map();list.replaceChildren();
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
    loaded=true;
    list.replaceChildren(...last.rows);
    placeOlder();
    place();
    if(!follow){anchor=last.anchor;log.scrollTop=last.offset;restoreLine()}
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
    if(item)start.saveText(item.id,draft.text);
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
    if(item.provider==='codex'&&item.kind==='draft'){
      const {row,model,effort}=start.codexSelection(choice);
      return {row,name:modelName(model,row),level:effort};
    }
    const applied=draft.catalog?.value;
    const id=choice.model||(!draft.catalog?.requested&&applied?.appliedModel);
    const current=id||(!draft.changed&&choice===draft&&item.modelLabel)||'';
    const row=selectedModel(applied?.models,current);
    const same=applied&&(current===applied.appliedModel||row?.resolvedModel===applied.appliedModel);
    const level=choice.effort||(same?applied.appliedEffort:'')||row?.defaultEffort;
    return {row,name:modelName(current,row),level};
  }
  function currentModel(){
    const id=item.modelLabel||item.model;
    const live=selectionFor({model:id,effort:item.effort||item.effortLabel});
    return [live.name,labels[live.level]||live.level].filter(Boolean).join(' · ');
  }
  function fetchModels(pin,refresh=false){
    const {id,kind,cwd,provider,profileId,configId,mioSourceId}=item;
    if(provider==='codex'&&MioLaunch.workspaceOnly)return MioLaunch.workspaceModels(refresh);
    return api('models',{provider,id:kind==='chat'?id:undefined,cwd,profileId,configId,mioSourceId,model:pin,refresh});
  }
  function readCatalog({explicit=false,listing,reload=false}={}){
    const d=draft;
    const requested=item.provider==='claude'?d.model||'':'';
    const key=JSON.stringify([item.id,item.provider,item.profileId,item.configId,item.mioSourceId,item.cwd,requested]);
    if(!listing&&!reload&&d.catalog?.key===key&&(!explicit||!d.catalog.error&&Date.now()<d.catalog.expires))return d.catalog.request;
    const value=d.catalog?.key===key?d.catalog.value:undefined;
    const catalog=d.catalog={key,requested,value,expires:Date.now()+60000};
    catalog.request=(listing?Promise.resolve(listing):fetchModels(requested,reload)).then(result=>{
      if(d.catalog!==catalog)return;
      // The SDK can return only the alias for an explicitly pinned version.
      // Keep both choices visible when the draft is opened again.
      const match=selectedModel(result.models,requested);
      if(match&&match.id!==requested)
        result.models.splice(result.models.indexOf(match)+1,0,{...match,id:requested,name:requested});
      catalog.value=result;
      if(draft===d&&item)refresh();
      return result.models;
    },error=>{catalog.error=error.message});
    return catalog.request;
  }
  function missingModel(){
    return item.kind==='draft'&&item.provider==='codex'?MioComposer.missingModel(draft.model,draft.catalog?.value?.models):'';
  }
  async function chooseModel({reload=false}={}){
    const d=draft,{id,provider,profileId,configId,mioSourceId,cwd}=item;
    const box=menu(model,'mi-models');
    if(!box)return;
    const login=provider==='codex'?MioLaunch.codexSource(mioSourceId,item.mioSourceName):item.profileName||'当前登录';
    const info=node('div','mi-hint mi-model-info',[names[provider],login,item.configName].filter(Boolean).join(' · '));
    const pending=node('div','mi-hint','正在读取可用模型…');
    pending.role='status';
    box.append(info,pending);
    const current=()=>draft===d&&item?.id===id&&item.cwd===cwd&&item.provider===provider&&item.profileId===profileId&&item.configId===configId&&item.mioSourceId===mioSourceId&&box.matches(':popover-open');
    const retry=()=>{box.hidePopover();return chooseModel({reload:true})};
    let rows=await readCatalog({explicit:true,reload});
    if(!current())return;
    if(!rows?.length){
      pending.textContent=d.catalog?.error||'当前登录没有列出可用模型。';
      box.append(button('重试','rotate-ccw',retry,true));
      return;
    }
    const scope=node('div','mi-hint mi-model-scope');
    function selected(){
      // Even reselecting the active model is a decision if a different
      // model is already queued. Keep the choice with this unsent draft.
      d.changed=true;
      if(item.kind==='draft'){
        Object.assign(item,{model:d.model,effort:d.effort,modelName:selectedModel(rows,d.model)?.name});
        start.keep(item);
      }
      else sessionStorage.setItem('mio.next.'+id,JSON.stringify({model:d.model,effort:d.effort,changed:true}));
      refresh();
    }
    async function select(row){
      if(!current())return;
      if(error.textContent&&error.textContent===missingModel())warn('');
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
          const result=await fetchModels(value);
          if(!current()||!field.isConnected)return;
          if(!selectedModel(result.models,value)){note.textContent='当前登录没有返回此模型，请检查 ID。';return}
          d.model=value;
          rows=await readCatalog({listing:result});
          if(rows&&current())await select(selectedModel(rows,value));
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

      scope.textContent=missingModel()||(running()?'本轮使用 '+currentModel()+'，更改将在下一轮生效。':'');
      scope.hidden=!scope.textContent;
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
    if(provider==='codex')info.append(button('刷新模型列表','rotate-ccw',retry));
    fill();
  }
  const elapsed=DualActivity.elapsed;
  function tick(){
    if(pane?.painting===false){clock.active.delete(tick);return}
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
    if(ask)text=item.pending?.questions?'等你回答':'等你确认';
    else if(down)text='正在重新连接';
    else if(sending)text='正在发送';
    else if(retry)text=phase?.text||item.progress;
    else if(peer&&!['reply','thought'].includes(kind))text=peer.text;
    else if(kind==='thought'||!kind&&item.state==='thinking')text='正在思考';
    else if(kind==='reply')text='正在回复';
    const motion=!ask&&!down&&!retry;
    const tone=ask?'approval':down?'offline':retry?'retry':peer&&!busy?'waiting':'active';
    const silence=last&&motion&&busy&&!peer&&now-last>=(kind==='tool'?300000:60000)?Math.floor((now-last)/60000)+' 分钟没有新内容':'';
    if(v)for(const row of v.rows)if(row.status==='running')stepLabel(entry,row);
    // The steps already show the latest summary. Repeat it here only when
    // they are folded or the reader is somewhere else.
    const words=motion&&busy&&kind!=='reply'&&(!follow||!v?.detail.open)&&v?.current?.peek.textContent||'';
    pulse.update({person:item,status:text,active:motion,tone,startedAt:ask||down?null:start,now,
      silence:silence||words,tool:kind==='tool',activity:v&&!v.detail.hidden?v.detail:null});
  }
  function showApproval(){
    const ask=item.pending;
    if(ask?.id===displayedAsk)return;
    displayedAsk=ask?.id;
    approvalDiff?.abort();
    approval.replaceChildren();
    if(!ask)return;
    const id=item.id;
    async function answer(allow,answers){
      const controls=approval.querySelectorAll('button:enabled,fieldset:enabled');
      controls.forEach(b=>b.disabled=true);
      try{await api('answer',{id,allow,answers,ask:ask.id})}
      catch(e){if(item?.id===id&&displayedAsk===ask.id){warn(e);controls.forEach(b=>b.disabled=false)}}
    }
    const heading=node('strong','mi-approval-title',ask.label);
    heading.prepend(DualIcon(ask.questions?'message-square':DualActivity.stepIcon(ask.label),16));
    approval.append(heading);
    const acts=node('div','mi-actions');
    const approve=button(ask.questions?'提交回答':'允许这次','check',()=>answer(true),true);
    approve.classList.add('mi-primary');
    acts.append(button(ask.questions?'跳过':'拒绝','',()=>answer(false),true),approve);
    if(ask.questions){
      const list=node('div','mi-questions');
      const fields=ask.questions.map(({title,options,multiple,other},i)=>{
        const group=node('fieldset');
        const legend=node('legend','',title);
        if(multiple)legend.append(node('small','','可多选'));
        group.append(legend);
        const input=node('input','mi-write-in');
        const checks=options.map(({label,description})=>{
          const control=node('input'),line=node('label'),name=node('span','',label);
          control.type=multiple?'checkbox':'radio';control.name=ask.id+'-'+i;
          if(!multiple)control.onchange=()=>{input.value=''};
          if(description)name.append(node('small','',description));
          line.append(control,name);group.append(line);
          return control;
        });
        if(other){
          input.ariaLabel=input.placeholder='其他回答';input.maxLength=2000;
          if(!multiple)input.oninput=()=>{if(input.value.trim())for(const c of checks)c.checked=false};
          group.append(input);
        }
        list.append(group);
        return ()=>({choices:checks.flatMap((c,n)=>c.checked?[n]:[]),text:input.value.trim()});
      });
      const sync=()=>{approve.disabled=fields.some(read=>{const v=read();return !v.choices.length&&!v.text})};
      list.oninput=list.onchange=sync;sync();
      approve.onclick=()=>answer(undefined,fields.map(read=>read()));
      approval.append(list,acts);
      return;
    }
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
      blocked:target.active()?'':missingModel(),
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
    let text='';
    if(item?.kind==='draft'){
      if(!target.active()&&!error.textContent)text=missingModel();
      if(item.provider==='codex'&&MioLaunch.loginNeeded&&!error.textContent)
        text='请在终端运行 '+MioLaunch.loginCommand+' 登录 Codex。';
    }else if(item)text=connectionLine(item.host||'mac',running(),item.id);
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
    const {name:chosen,level}=selectionFor(draft),blocked=!direct&&missingModel();
    const pending=busy&&(draft.changed||item.followups?.some(f=>f.state==='queued'));
    MioComposer.selection(model,blocked?'更换模型':chosen,blocked?'':labels[level]||level,pending);
    model.title=model.ariaLabel=blocked||(busy?'本轮使用 '+currentModel()+' · 为下一轮':'')+'选择模型与思考强度';
    input.placeholder=MioComposer.placeholder(direct,busy,item.steer,messages.length||hasEvents);
    input.readOnly=!!draft.pending;
  }
  function identity(next){
    if(!item||item.id!==next.id)return;
    item=next;
    const fresh=item.kind==='draft';
    main.classList.toggle('mi-fresh',fresh);
    choose.hidden=folder.hidden=!fresh;
    symbol.hidden=account.hidden=project.hidden=fresh;
    const member=window.MioTalk.identity(item.id)||item;
    symbol.replaceChildren(face(member,22));
    title.textContent=member.alias||threads.settings(item).title||item.title;
    title.title=[item.title,names[item.provider],item.modelLabel].filter(Boolean).join(' · ');
    project.textContent=item.cwd?.split('/').filter(Boolean).at(-1)||'';
    project.title=item.cwd;
    account.textContent=item.profileName||names[item.provider];
    account.title=[names[item.provider],item.mioSourceName||item.profileName||(item.provider==='codex'?MioLaunch.codexLogin:'当前登录'),item.configName].filter(Boolean).join(' · ');
    tools.update(buttons,item);
    if(!draft.changed){
      const next=item.followups?.findLast(f=>f.state==='queued')?.selection||item;
      draft.model=next.model||'';
      draft.effort=next.effort||'';
    }
    preview.replaceChildren();
    const locked=item.native||item.returning||item.nativeOnly||item.kind==='history'&&!item.canResume;
    if(item.forkPending)preview.append(node('span','','分支草稿 · 首次发送时独立接续，项目文件保持现状。'));
    if(item.returning)preview.append(node('span','','正在接回终端记录…'));
    else if(item.native){
      preview.append(node('span','','原对话已在终端中打开'),button('前往终端','square-terminal',()=>open(item.native),true));
    }else if(item.nativeOnly&&item.canResume){
      preview.append(node('span','','Codex · '+item.profileName),
        button('在原生终端继续','square-terminal',()=>MioBoard.terminalAction(item).run(),true));
    }else if(locked){
      preview.append(node('span','',item.resumeReason||'原对话暂时只读'),button('重新检查','rotate-ccw',()=>open(item.id),true));
    }
    form.hidden=!!locked;
    if(!locked&&item.host==='mac'&&choose.ariaExpanded!=='true'&&(item.provider==='claude'&&(!draft.model||!draft.effort)||
       item.provider==='codex'&&fresh))readCatalog();
    showApproval();target.sync();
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
  // Some CLIs consume an addition at a tool boundary, others produce a second
  // answer. Keep the addition beside the words that used it.
  function write(entry,box,start,end=Infinity){
    const session=context(item),{text}=entry;
    const notes=(entry.followups||[]).filter(f=>(f.offset||0)>=start&&(f.offset||0)<end);
    if(!notes.length){
      const words=text.slice(start,end);
      if(words)MioMessage.reply(box,words,session);
      return;
    }
    let from=start;
    function answer(to){
      if(text.slice(from,to).trim()){
        const block=node('div','mi-answer-part');
        MioMessage.reply(block,text.slice(from,to),session);
        box.append(block);
      }
      from=Math.max(from,to);
    }
    for(const f of notes){
      answer(f.offset||0);
      const row=node('div','mi-supplement',f.text);
      row.prepend(DualIcon('message-square',14));box.append(row);
      if(f.files?.length)box.append(MioMessage.fileList(session,f.files));
    }
    answer(Math.min(end,text.length));
  }
  function showResult(entry,m){
    entry.stream=null;
    entry.content.replaceChildren();
    entry.content.classList.remove('mi-stream');
    if(m.role==='user'){
      const session=context(item);
      if(m.text&&!transfer.render(entry.content,m.text,item,session,m.seq))renderMarkdown(entry.content,m.text,session);
    }else write(entry,entry.content,entry.base);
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
      // The answer itself. What was said on the way stays with the work.
      const text=()=>entry.el.mioReceiptText||entry.base&&entry.text.slice(entry.base).trim()||m.text;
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
    if(entry.assignment&&m.state==='done'&&m.text&&!m.reason&&!m.followups?.length){
      MioMessage.delivery(entry.el,entry.assignment,true);
      // A finished task folds, but not under someone reading its summaries.
      const head=entry.activity?.reading&&entry.el.querySelector(':scope>.mio-delivery-head');
      if(head){head.ariaExpanded='true';head.dataset.manual=''}
    }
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
    const entry={el,content,text:'',base:0};
    // queue() persists both sides together with one timestamp. Do not infer
    // ownership across a page boundary, a direct @, or an automated wake.
    if(m.role==='assistant'&&m.at&&previous?.at===m.at&&!previous.wake&&previous.userFacing===false)
      entry.assignment=assignment(previous);
    paint(entry,m);
    if(received)MioMessage.delivery(el,received);
    return entry;
  }
  // The work of a turn in the order it happened: what was said on the way,
  // each step with its outcome, and the plan above them. The answer is the
  // text after the last step, so it always stands on its own below.
  const few=7;
  const verbs={read:['读取','file-text'],edit:['编辑','pencil-line'],execute:['命令','square-terminal'],
    search:['查找','search'],fetch:['网页','globe'],agent:['子任务','users'],team:['协作','users'],input:['提问','message-square']};
  function setText(el,text){
    if(el.textContent!==text)el.textContent=text;
  }
  function activityView(entry){
    if(entry.activity)return entry.activity;
    const detail=node('details','mi-activity mi-work'),summary=node('summary');
    const plan=node('div','mi-plan'),steps=node('div','mi-activity-steps');
    const earlier=node('button','mi-earlier'),omitted=node('p','mi-activity-omitted','部分思考或操作已省略。');
    const read=node('button','mi-thoughts');
    read.type=earlier.type='button';plan.hidden=earlier.hidden=omitted.hidden=true;
    steps.append(earlier,omitted);
    detail.append(summary,plan,steps);entry.content.before(detail);
    const preference='mio.activity.'+item.id+'.'+entry.el.dataset.seq;
    const choice=sessionStorage.getItem(preference);
    const view=entry.activity={detail,plan,steps,read,earlier,omitted,rows:[],runs:[],settled:0,version:-1,manual:choice!==null,
      thoughtMs:0,thoughtTokens:0,operationCount:0,phase:null,reading:false};
    if(choice!==null)detail.open=choice==='open';
    earlier.onclick=()=>{holdPlace();detail.mioOpen(true)};
    detail.mioOpen=open=>{
      view.manual=true;
      view.reading=false;
      detail.open=open;
      sessionStorage.setItem(preference,open?'open':'closed');
      activityLabel(entry);
    };
    read.onclick=e=>{
      e.preventDefault();e.stopPropagation();
      readThoughts(entry);
    };
    summary.onclick=e=>{
      e.preventDefault();
      if(detail.classList.contains('mi-work-flat'))return;
      if(view.thoughtsOnly)return readThoughts(entry);
      holdPlace();detail.mioOpen(view.reading||!detail.open);
    };
    return view;
  }
  // Reading shows every public summary of the turn in full, in one bounded
  // list. Leaving it puts the steps back the way they were.
  function readThoughts(entry){
    const v=entry.activity,on=!v.reading;
    holdPlace();
    if(!on&&v.manual&&v.thoughtsOnly)return v.detail.mioOpen(false);
    v.reading=on;
    if(on){v.before=v.detail.open;v.detail.open=true}
    else if(v.manual)v.detail.open=!!v.before;
    activityLabel(entry);
  }
  function offerTranslation(entry,row){
    if(row.el.open&&(row.elapsed!==undefined||entry.state!=='running'))DualActivity.translateSummary(row.text);
  }
  // A step is one line. It opens only when there is more to read.
  function step(entry,kind){
    const thought=kind==='thought',value=document.createTextNode('');
    const el=node('details','mi-step'+(thought?' mi-step-thought':'')),head=node('summary');
    const mark=node('span','mi-step-mark'),name=node('span','mi-step-name');
    const peek=node('span','mi-step-peek'),count=node('small','mi-step-count'),meta=node('small','mi-step-meta');
    const text=node('div','mi-step-text');
    (thought?text:name).append(value);
    if(thought){
      mark.append(DualIcon('lightbulb',15));
      el.ontoggle=()=>offerTranslation(entry,row);
    }
    head.append(mark,name,count,peek,meta,DualIcon('chevron-right',13));
    el.append(head,text);
    const row={kind,value,el,head,mark,name,peek,count,meta,text};
    head.onclick=e=>{if(row.more){row.touched=true;holdPlace()}else e.preventDefault()};
    disclose(row,false);
    return row;
  }
  function disclose(row,more){
    if(row.more===more)return;
    row.more=more;
    row.el.classList.toggle('mi-step-more',more);
    row.head.tabIndex=more?0:-1;
    if(!more)row.el.open=false;
  }
  function activityRow(entry,patch){
    const view=activityView(entry);
    let row=view.rows[patch.index];
    if(!row){
      if(patch.index!==view.rows.length)return false;
      row=patch.kind==='plan'?{kind:'plan',value:document.createTextNode('')}:step(entry,patch.kind);
      row.at=patch.at;row.offset=patch.offset;
      view.rows.push(row);
      if(row.el)view.omitted.before(row.el);
    }
    // Keep one detached text node per changed step. Apply the same offset
    // checks while hidden without touching the visible text on every frame.
    if(pane?.painting===false&&entry.state==='running'){
      row.pending??=row.value.cloneNode();
      view.deferred=true;
    }
    const value=row.pending||row.value,previous=value.length;
    if(typeof patch.replace==='string'){
      const {replace}=patch;
      if(replace.startsWith(value.data))value.appendData(replace.slice(previous));
      else value.data=replace;
    }else{
      const append=patch.append||'',length=patch.length??previous+append.length;
      const offset=length-append.length;
      if(previous<offset)return false;
      if(length>previous)value.appendData(append.slice(previous-offset));
    }
    for(const field of ['elapsed','omitted','action','status','detail','entries'])
      if(patch[field]!==undefined)row[field]=patch[field];
    if(!row.pending)paintActivityRow(entry,row);
    return true;
  }
  function paintActivityRow(entry,row){
    if(row.kind==='plan')showPlan(entry.activity);
    else if(row.kind==='thought')thoughtLabel(entry,row);
    else stepLabel(entry,row);
  }
  function showPlan(view){
    const row=view.rows.findLast(r=>r.kind==='plan'),entries=row?.entries||[];
    const key=JSON.stringify([row?.value.data,entries]);
    if(view.planKey===key)return;
    view.planKey=key;view.entries=entries;
    view.plan.hidden=!entries.length;
    const words={completed:'已完成',in_progress:'进行中',pending:'未开始'},rows=node('ol');
    rows.append(...entries.map(({content,status})=>{
      const line=node('li'),mark=node('span','mi-plan-mark');
      line.dataset.status=status;
      mark.role='img';mark.ariaLabel=mark.title=words[status]||words.pending;
      if(status==='completed')mark.append(DualIcon('check',13));
      line.append(mark,node('span','',content));
      return line;
    }));
    view.plan.replaceChildren(node('small','',row?.value.data||'计划'),rows);
  }
  function stepLabel(entry,row){
    // A turn that ended without hearing back must not look finished.
    const state=row.status==='running'&&entry.state!=='running'?'unknown':row.status||'';
    if(row.el.dataset.status!==state)row.el.dataset.status=state;
    const icon=state==='failed'?'circle-alert':verbs[row.action]?.[1]||DualActivity.stepIcon(row.value.data);
    if(row.icon!==icon){row.icon=icon;row.mark.replaceChildren(DualIcon(icon,15))}
    const took=row.elapsed??(state==='running'&&row.at?clock.now-row.at:0);
    const word={running:'进行中',failed:'未成功',stopped:'已停止',unknown:'没有返回结果'}[state];
    setText(row.meta,[word,took>=1000&&elapsed(took)].filter(Boolean).join(' · '));
    const detail=(row.detail||'').trim();
    // A short result reads on the same line. A failure is never folded away.
    const brief=state!=='failed'&&detail.length<=60&&!detail.includes('\n');
    setText(row.peek,brief?detail:'');
    setText(row.text,brief?'':detail);
    disclose(row,!!detail&&!brief);
    if(state==='failed'&&row.more&&!row.touched)row.el.open=true;
  }
  function thoughtLabel(entry,row){
    const written=/\S/.test(row.value.data);
    setText(row.name,entry.state==='running'&&row.elapsed===undefined?'正在思考':'思考');
    setText(row.meta,[item.provider!=='agy'&&row.elapsed>=1000&&elapsed(row.elapsed),row.omitted&&'后文已省略'].filter(Boolean).join(' · '));
    // The model's own words, in whatever language they came. Once the opening
    // is long enough it stays put, so a long summary is not read again.
    if(written&&!row.opening){
      const text=row.value.data.trimStart().slice(0,240);
      setText(row.peek,text.replace(/[*#`]/g,'').trim().replace(/\s*\n\s*/g,' · '));
      row.head.title='展开这段摘要';
      row.opening=text.length===240;
    }
    disclose(row,written);
    offerTranslation(entry,row);
    row.el.hidden=!written&&!row.omitted&&!(row.elapsed>=1000);
  }
  // The same step several times in a row reads as one line with a count.
  function foldSteps(view){
    let first,count=0;
    const close=()=>{if(first)setText(first.count,count>1?'×'+count:'')};
    for(const row of view.rows){
      if(row.kind==='plan')continue;
      if(row.kind==='thought'){
        if(!row.el.hidden){close();first=null}
        continue;
      }
      row.plain=!row.detail&&(!row.status||row.status==='completed');
      const same=!!first&&first.plain&&row.plain&&!row.said&&!!row.value.length&&first.value.data===row.value.data;
      if(row.el.hidden!==same)row.el.hidden=same;
      if(same)count++;
      else{close();first=row;count=1}
    }
    close();
  }
  // Text before a step was said on the way to it. Move it above that step and
  // let the answer start after it. A thought in between keeps its place, but
  // alone it ends nothing.
  function arrange(entry){
    const v=entry.activity,before=entry.base;
    if(!v)return false;
    for(let i=v.settled;i<v.rows.length;i++){
      const row=v.rows[i];
      if(row.kind!=='tool'||row.offset===undefined)continue;
      const end=Math.min(row.offset,entry.text.length),run={start:entry.base,els:[]};
      for(;v.settled<=i;v.settled++){
        const next=v.rows[v.settled];
        const to=v.settled===i?end:Math.min(next.offset??0,end);
        if(!next.el||to<=entry.base)continue;
        if(entry.text.slice(entry.base,to).trim()||entry.followups?.some(f=>(f.offset||0)>=entry.base&&(f.offset||0)<to)){
          const box=node('div','markdown-body mi-said');
          write(entry,box,entry.base,to);
          next.el.before(box);next.said=true;run.els.push(box);
        }
        entry.base=to;
      }
      if(run.els.length)v.runs.push(run);
    }
    // Some turns end on a step. Their last words are still the answer.
    if(entry.state!=='running'&&v.runs.length&&!entry.text.slice(entry.base).trim()){
      const run=v.runs.pop();
      for(const el of run.els)el.remove();
      entry.base=run.start;
    }
    if(entry.base===before)return false;
    entry.stream=null;
    return true;
  }
  function rewind(entry){
    const v=entry.activity;
    entry.base=0;entry.stream=null;
    if(!v)return;
    for(const run of v.runs)for(const el of run.els)el.remove();
    for(const row of v.rows)row.said=false;
    v.runs=[];v.settled=0;
  }
  // Paint what has arrived. Settled words leave the live block only here, so a
  // hidden pane does none of this until it is seen again.
  function flow(entry,snapshot=false){
    if(arrange(entry))activityLabel(entry);
    const tail=entry.text.slice(entry.base);
    if(!entry.stream){
      entry.content.replaceChildren();
      entry.stream=MioLiveMarkdown(entry.content,context(item));
      entry.content.classList.add('mi-stream');
      snapshot=true;
    }
    if(entry.stream.text.length!==tail.length)entry.stream.set(tail,snapshot);
    if(snapshot)entry.stream.draw();
  }
  function activityLabel(entry){
    const v=entry.activity;
    if(!v)return;
    const live=entry.state==='running';
    if(live&&pane?.painting===false){v.deferred=true;return}
    // A final snapshot can arrive before the tab is shown again.
    if(v.deferred){
      v.deferred=false;
      for(const row of v.rows)if(row.pending){
        row.value.data=row.pending.data;row.pending=null;
        paintActivityRow(entry,row);
      }
    }
    const planned=v.entries?.length||0;
    foldSteps(v);
    // Summaries end in blank lines. Drop them once no more text can arrive:
    // until then their length is what the next piece is matched against.
    if(!live)for(const row of v.rows){
      // After a restart the last checkpoint can predate the visible frame.
      // Keep its newer text but retire indicators for unfinished work.
      if(row.status==='running'||row.kind==='thought'&&row.elapsed===undefined)paintActivityRow(entry,row);
      if(row.kind!=='thought')continue;
      const {value}=row;
      const end=value.data.trimEnd().length;
      if(end<value.length)value.deleteData(end,value.length-end);
    }
    const current=v.rows.findLast(r=>r.kind==='thought'&&r.more);
    if(v.current!==current){
      v.current?.el.classList.remove('mi-step-current');
      current?.el.classList.add('mi-step-current');
      v.current=current;
    }
    let shown=0,seat=0;
    for(const el of v.steps.children)if(!el.hidden&&el!==v.earlier){
      shown++;
      if(el===current?.el)seat=shown;
    }
    v.thoughtsOnly=!!current&&!planned&&!v.runs.length&&v.rows.every(r=>r.kind==='thought'||!r.el||r.el.hidden);
    // While it runs, only the latest steps and the latest summary show.
    // Afterwards short work stays readable where it is, and long work folds.
    const ordered=v.rows.some(r=>r.kind==='tool'&&r.offset!==undefined);
    const automatic=!v.manual&&(live||ordered&&shown+planned<=few);
    if(!v.manual&&!v.reading&&v.detail.open!==automatic)v.detail.open=automatic;
    // A finished turn with nothing but summaries inside opens straight to them.
    if(!live&&v.thoughtsOnly&&v.manual&&v.detail.open)v.reading=true;
    if(v.reading||v.wasReading)for(const row of v.rows)if(row.kind==='thought'){
      row.el.open=v.reading&&row.more;
      offerTranslation(entry,row);
    }
    v.wasReading=v.reading;
    v.detail.classList.toggle('mi-work-reading',v.reading);
    const tools=v.rows.filter(r=>r.kind==='tool'),counts=new Map(),parts=[];
    for(const {action} of tools)counts.set(action,(counts.get(action)||0)+1);
    const named=tools.length===v.operationCount&&counts.size<4&&[...counts.keys()].every(action=>verbs[action]);
    if(v.operationCount)parts.push(['blocks',named?[...counts].map(([action,n])=>verbs[action][0]+' '+n+' 次').join(' · '):v.operationCount+' 项操作']);
    if(v.thoughtMs||v.thoughtTokens||current){
      // ACP streams a summary after generation, not the time spent thinking.
      const timed=item.provider!=='agy'&&v.thoughtMs>=1000;
      const title=timed?'思考 '+elapsed(v.thoughtMs):current?'思考摘要':'思考';
      if(current){
        // Folded work still says something. Open, the steps say it themselves.
        setText(v.read,v.reading?'收起思考摘要':!v.detail.open?title+' · '+current.peek.textContent:
          timed?title+' · 展开摘要':'展开思考摘要');
        v.read.title=v.reading?'':'展开本轮全部思考摘要';
        v.read.ariaExpanded=String(v.reading);
      }
      parts.push(['lightbulb',current?v.read:title+(v.thoughtTokens?' · '+v.thoughtTokens.toLocaleString()+' tokens':'')]);
    }
    if(planned)parts.push(['list-checks','计划 '+v.entries.filter(e=>e.status==='completed').length+'/'+planned]);
    const notes=entry.followups?.filter(f=>(f.offset||0)<entry.base).length;
    if(notes)parts.push(['message-square','补充 '+notes+' 条']);
    if(!v.omitted.hidden)parts.push(['','部分已省略']);
    const failed=tools.filter(r=>r.status==='failed').length;
    if(failed)parts.push(['circle-alert',failed+' 项未成功']);
    v.detail.classList.toggle('mi-work-failed',!!failed);
    v.detail.classList.toggle('mi-work-flat',!shown&&!planned);
    v.detail.hidden=!shown&&!parts.length;
    DualActivity.summary(v.detail,{parts});
    const latest=live&&automatic&&!v.reading;
    // The latest summary stays in view even when newer steps push it out.
    const folded=latest?shown-few-(current&&shown-seat>=few?1:0):0;
    v.detail.classList.toggle('mi-activity-auto',latest);
    v.earlier.hidden=folded<1;
    if(folded>0)setText(v.earlier,'前面还有 '+folded+' 步');
  }
  function syncActivity(entry,m){
    if(m.role!=='assistant'||!m.activities?.length&&!m.thoughtMs&&!m.thoughtTokens&&!m.operationCount&&m.state!=='running')return;
    const v=activityView(entry),version=m.activityVersion??0;
    if(m.activityAt)entry.lastActivityAt=m.activityAt;
    if(version<=v.version)return;
    for(const [index,row] of (m.activities||[]).entries())
      activityRow(entry,{...row,index,kind:row.kind||'tool',replace:row.text||''});
    v.version=version;
    v.phase=m.activityPhase||null;v.thoughtMs=m.thoughtMs||0;v.thoughtTokens=m.thoughtTokens||0;
    v.operationCount=m.operationCount??(m.activities||[]).filter(r=>!r.kind||r.kind==='tool').length;
    v.omitted.hidden=!m.activityOmitted;
  }
  function receiveActivity(entry,event){
    const v=activityView(entry);
    if(event.version<=v.version)return true;
    if(v.version<event.from)return false;
    for(const patch of event.patches)if(!activityRow(entry,patch))return false;
    v.version=event.version;v.phase=event.phase;v.thoughtMs=event.thoughtMs;
    if(event.thoughtTokens!==undefined)v.thoughtTokens=event.thoughtTokens;
    v.operationCount=event.operationCount;
    if(v.omitted.hidden!==!event.omitted)v.omitted.hidden=!event.omitted;
    activityLabel(entry);
    return true;
  }
  function paint(entry,m){
    const live=m.state==='running',text=m.text||'';
    entry.state=m.state;
    // A snapshot may predate a delta already received but not yet painted.
    if(!live||!entry.text.startsWith(text)){
      const notes=live?[]:m.followups||[];
      if(notes.length||text.slice(0,entry.base)!==entry.text.slice(0,entry.base))rewind(entry);
      else if(!text.startsWith(entry.text))entry.stream=null;
      entry.text=text;entry.followups=notes;
    }
    syncActivity(entry,m);
    arrange(entry);
    activityLabel(entry);
    if(!live)showResult(entry,m);
    else if(entry.stream)present(entry);
    else flow(entry,true);
  }
  // A terminal can append several pages while the reader stays in this tab.
  // Keep the existing rows and offer the same paging button at the gap.
  const nextGap=()=>messages.find(m=>entries.get(m.seq)?.gap);
  function placeOlder(){
    const gap=nextGap();
    if(gap){
      older.dataset.at=gap.at;
      entries.get(gap.seq).el.before(older);
    }
    else if(older.parentElement===list)welcome.before(older);
    older.hidden=!gap&&!more&&originalBefore==null;
  }
  function populate(result,prepend=false,gap){
    const {item:fresh}=result;
    if(fresh.id!==item?.id)return;
    const oldHeight=prepend?log.scrollHeight:0;
    const reading=gap&&anchor?.el;
    const top=reading?.getBoundingClientRect().top;
    const index=gap&&messages.findIndex(m=>m.seq===gap.seq);
    if(gap){
      const left=messages[index-1];
      result.messages=result.messages.filter(m=>m.seq>left.seq);
    }
    const added=document.createDocumentFragment();
    for(const [i,m] of result.messages.entries()){
      const entry=entries.get(m.seq);
      if(entry){
        if(entry.state==='running')paint(entry,m);
        else{
          renderChanges(entry,m);
          if((m.activityVersion??0)>(entry.activity?.version??0)){syncActivity(entry,m);activityLabel(entry)}
        }
      }else{
        const row=bubble(m,result.messages[i-1]);
        entries.set(m.seq,row);
        added.append(row.el);
      }
    }
    const first=result.messages[0]?.seq;
    if(gap){
      const right=entries.get(gap.seq);
      right.gap=false;
      right.el.before(added);
      messages.splice(index,0,...result.messages);
      result.more=more;
    }else if(prepend){
      list.prepend(added);
      messages=result.messages.concat(messages);
    }else{
      list.append(added);
      const before=messages[0]?.seq;
      messages=messages.filter(m=>m.seq<result.messages[0]?.seq).concat(result.messages);
      if(before&&before<result.messages[0]?.seq)result.more=more;
    }
    if(result.previous&&messages[0]?.seq<first&&!entries.has(result.previous))entries.get(first).gap=true;
    more=!!result.more;
    if(!originalLoaded){
      note.textContent=result.notice||'';
      originalBefore=result.before;
    }
    placeOlder();
    loaded=true;
    // The roster can publish the same item before its messages arrive.
    // Re-enable a restored draft when this view actually becomes ready.
    if(!prepend){
      if(fresh!==item)identity(fresh);
      else refresh();
    }
    place();
    if(reading)log.scrollTop+=reading.getBoundingClientRect().top-top;
    else if(prepend)log.scrollTop+=log.scrollHeight-oldHeight;
    if(!prepend)reveal();
    if(!prepend&&fresh.unread&&!document.hidden&&pane?.painting!==false&&main.offsetWidth&&follow)
      api('read',{id:fresh.id}).catch(warn);
  }
  async function earlier(){
    const id=item.id,stamp=load;
    older.disabled=true;
    try{
      const gap=nextGap();
      if(more||gap){
        const result=await api('details',{id,before:(gap||messages[0]).seq});
        if(stamp===load)populate(result,true,gap);
      }else{
        const params=item.kind==='chat'?{id}:{provider:item.provider,thread:item.thread,profileId:item.profileId,cwd:item.cwd,source:item.source};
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
  async function syncSubscription(first){
    if(item?.kind!=='chat')return;
    if(!first&&!running()){
      // The roster can report idle while the final frame fell in the gap
      // before subscription. Check the actual tail of the opening snapshot.
      const stamp=load;
      if(fetching)await fetching.promise;
      if(stamp!==load||entries.get(messages.at(-1)?.seq)?.state!=='running')return;
    }
    return fetchLatest();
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
    if(!entry||typeof delta==='string'&&length-delta.length>entry.text.length){
      if(replay)return;
      if(fetching?.stamp!==load)fetchLatest();
      fetching?.frames.push(frame);
      return;
    }
    if(typeof delta==='string'&&length>entry.text.length){
      const fresh=delta.slice(entry.text.length-(length-delta.length));
      if(!replay&&pane?.painting!==false)MioComposer.incoming(gauge,fresh);
      entry.text+=fresh;
    }
    if(activity&&!receiveActivity(entry,activity))return fetchLatest();
    present(entry);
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
    // A first send replaces a temporary draft with a real dialog. Persist
    // the carried text before the request, even if it fails and we reload.
    if(carry)stash();
    loaded=false;
    entering=item.kind!=='draft';
    approvalDiff?.abort();displayedAsk=undefined;approval.replaceChildren();
    messages=[];more=false;follow=true;originalLoaded=false;hasEvents=false;originalBefore=null;note.textContent=welcome.textContent="";
    older.hidden=true;welcome.hidden=true;
    main.hidden=false;
    if(!pane)root.classList.add('mi-open');
    input.value=draft.text;
    redrawFiles();warn('');
    if(item.kind==='draft'){
      loaded=true;
      updateDraft();
      fit();
      return;
    }
    identity(next);
    fit();
    if(!pane&&!form.hidden)input.focus({preventScroll:true});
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
    item=null;draft=null;main.hidden=true;
    if(!pane)root.classList.remove('mi-open');
    clock.active.delete(tick);
    approvalDiff?.abort();displayedAsk=undefined;approval.replaceChildren();filelist.replaceChildren();
    target.sync();
  }
  // Inviting from a new AGY/Claude tab gives that tab a stable identity.
  // Preserve the same unsent draft as on the first send, without dispatching it.
  async function openDraft(){
    const previous=item,d=draft,stamp=load,recipient=await materialize(previous);
    if(load!==stamp)return;
    target.move(previous.id,recipient.id);
    reply.move(previous.id,recipient.id);
    if(d.changed)sessionStorage.setItem('mio.next.'+recipient.id,JSON.stringify({model:d.model,effort:d.effort,changed:true}));
    transfer.stage(previous,recipient);
    if(!await open(recipient.id,d,pane?{target:pane.key,replace:true}:undefined))
      throw Error('暂时无法打开对话，草稿已保留。');
    drafts.delete(previous.id);start.forget(previous.id);
    sessionStorage.removeItem('mio.next.'+previous.id);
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
        await readCatalog({explicit:true,reload:MioLaunch.workspaceOnly});
        await start.submitCodex(previous,d,destinations,target);
        d.text='';d.files=[];drafts.delete(previous.id);
        start.forget(previous.id);
        return;
      }
      if(item.kind==='history'||item.kind==='draft'){
        const opened=await openDraft();
        if(!opened)return notify('已切换对话，消息未发送，草稿已保留。');
        recipient=opened;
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
    pendingPosition=next&&transferPosition||{offset:log.scrollTop,wasFollowing:follow};
    transferPosition=null;
    if(next)for(const id of recent.keys())dropRecent(id);
    pane=next;unmount=release;
    if(!next)resumePaint();
    if(next){next.el.append(main);next.actions.prepend(buttons,options);root.classList.remove('mi-open')}
    else{shell.append(main);header.append(buttons,options);if(item)root.classList.add('mi-open')}
    if(!placeRoom())requestAnimationFrame(placeRoom);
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
  return {show,close,dispose,openDraft,attachPane,resumePaint,tick:()=>{if(item)tick()},capturePosition,header,identity,updateConnection,receive,fetchLatest,syncSubscription,syncDraft,syncContacts,target,input,selected:()=>item,focus};
};
