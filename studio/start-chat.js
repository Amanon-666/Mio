// A draft belongs to this browser tab. Resolve the actual conversation on
// the first send so that choosing a folder never starts a CLI or leaves a row.
window.MioStart=function({api,node,button,names,menu,face,open,notify,items,originals,visible}){
  const stored=new Map(),fresh='mio.fresh.';
  // Unsent drafts outlive a reload. Nothing outside this page writes them,
  // so read them once and keep every handoff reachable from its source.
  for(let i=0;i<sessionStorage.length;i++){
    const key=sessionStorage.key(i);
    if(!key.startsWith(fresh+'draft:'))continue;
    const item=JSON.parse(sessionStorage.getItem(key)||'null');
    if(item)stored.set(item.id,item);
  }
  const byId=id=>document.getElementById(id);
  function draft(cwd){
    const host=state.selectedHostId;
    if(host!=='mac')return;
    const folder=MioTrees.home(cwd||visible()?.cwd||getSelectedSession()?.cwd||'');
    const provider=localStorage.getItem('mio.assistant')||'codex';
    // A startup inbox is still the same draft page. Reuse a saved draft
    // for this folder even if a different conversation was open last.
    const existing=[...stored.values()].find(x=>!x.independent&&MioTrees.home(x.cwd)===folder);
    const item=existing||{id:'draft:'+crypto.randomUUID(),kind:'draft',host,provider,cwd:folder,state:'idle',title:'新对话'};
    if(!existing)MioLaunch.apply(item,provider);
    stored.set(item.id,item);
    return item;
  }
  // A handoff must never reuse the regular new-conversation draft for a folder.
  async function prepare(id,transfer,provider,text){
    const item={id,kind:'draft',host:'mac',cwd:transfer.cwd,independent:true,
      provider,state:'idle',title:'接续 · '+transfer.title,transfer,source:transfer,prompt:text,created:Date.now()};
    keep(item,text);
    if(!await open(item.id,{text,files:[]})){
      forget(item.id);
      throw Error('未能打开交接草稿。');
    }
  }
  function keep(item,text){
    sessionStorage.setItem(fresh+item.id,JSON.stringify(item));
    if(text!==undefined)saveText(item.id,text);
    stored.set(item.id,item);
  }
  function saveText(id,text){
    if(text)sessionStorage.setItem('mio.draft.'+id,text);
    else sessionStorage.removeItem('mio.draft.'+id);
  }
  function forget(id){
    stored.delete(id);
    sessionStorage.removeItem(fresh+id);saveText(id,'');MioDrafts.forget(id);
  }
  function start(cwd){
    const item=draft(cwd);if(!item)return false;
    open(item.id).catch(notify);
    return true;
  }
  function folder(item,anchor,update){
    const box=menu(anchor,'mi-address mi-folders');
    const query=node('input','mi-search');
    query.type='search';query.placeholder='查找项目';query.ariaLabel='查找项目';
    box.append(query);
    const home=MioTrees.home(item.cwd),paths=new Map([[home,item]]);
    const add=(cwd,saved=null)=>{if(cwd)paths.set(MioTrees.home(cwd),saved)};
    for(const s of state.sessions)if(s.hostId==='mac')add(s.cwd);
    for(const source of [items,originals])for(const x of source.values())if(x.host==='mac')add(x.cwd);
    for(const x of stored.values())if(!x.independent)add(x.cwd,x);
    const list=node('div','mi-folder-list');
    const select=cwd=>{
      if(!cwd||cwd===home)return;
      // Renaming the current draft to an occupied folder would strand one
      // of the two after reload. Switch to that folder's draft instead.
      const saved=paths.get(cwd);
      if(saved){open(saved.id).catch(notify);return}
      const changed=!!item.cwd;
      item.cwd=cwd;item.apart=false;
      if(changed||MioLaunch.has(item)){
        MioLaunch.apply(item,item.provider);
        update(true);
      }else update();
    };
    for(const [cwd,saved] of paths){
      if(!cwd)continue;
      const b=button(cwd,'folder',()=>{box.hidePopover();select(cwd)});
      const label=node('span','mi-name',pathLeaf(cwd));
      label.append(node('small','',cwd!==home&&saved?'草稿 · '+cwd:cwd));
      b.append(label);
      if(cwd===home)b.append(DualIcon('check',14));
      list.append(b);
    }
    function match(){
      const term=query.value.toLowerCase().trim();
      for(const child of list.children)child.hidden=!child.title.toLowerCase().includes(term);
    }
    query.oninput=match;
    query.onkeydown=e=>{
      if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229&&!e.repeat){
        const value=query.value.trim();
        if(value.startsWith('/')){box.hidePopover();select(value)}
        else list.querySelector('button:not([hidden])')?.click();
      }
    };
    const pick=button('浏览文件夹…','folder-open',async()=>{
      box.hidePopover();
      const input=byId('new-session-cwd');
      input.value=home;
      const overlay=byId('directory-picker-overlay');
      const observer=new MutationObserver(()=>{
        if(!overlay.classList.contains('hidden'))return;
        observer.disconnect();
        if(visible()?.id===item.id)select(input.value);
      });
      observer.observe(overlay,{attributes:true,attributeFilter:['class']});
      try{await openDirectoryPicker()}
      catch(e){observer.disconnect();throw e}
    },true);
    box.append(list,pick);query.focus();
  }
  // Where the work happens: the folder in use, or a checkout of its own so
  // that several assistants can change one project without meeting. Nothing
  // is created until the first message is sent.
  function placeName(item){
    return item.apart?'新的独立分支':MioTrees.branch(item.cwd)||'当前目录';
  }
  function checkout(item,anchor,update){
    const box=menu(anchor,'mi-address mi-checkouts'),home=MioTrees.home(item.cwd);
    const own=MioTrees.branch(item.cwd);
    function row(title,note,icon,on,choose){
      const b=button(title,icon,()=>{box.hidePopover();choose();update()});
      const text=node('span','mi-name',title),small=node('small','',note);
      text.append(small);b.append(text);
      if(on)b.append(DualIcon('check',14));
      box.append(b);
      return {b,small};
    }
    const here=row('当前目录','直接改正在用的文件','folder',!item.apart&&!own,()=>{item.cwd=home;item.apart=false});
    const apart=row('新的独立分支','单独一份目录，改完再合回','git-fork',item.apart,()=>{item.cwd=home;item.apart=true});
    const kept=MioTrees.of(home);
    if(kept.length)box.append(node('div','mi-label','已有的独立分支'));
    // The names Mio gives are often only a date. The conversation says more.
    const user=x=>[...items.values(),...originals.values(),...state.sessions].find(c=>c.title&&MioTrees.find(c.cwd)?.cwd===x.cwd)?.title;
    for(const x of kept)row(x.branch.replace(/^mio\//,''),user(x)||'','git-fork',!item.apart&&own===x.branch,()=>{item.cwd=x.cwd;item.apart=false});
    api('tree-look',{cwd:home}).then(({git,head,branch,dirty})=>{
      if(!box.isConnected)return;
      apart.b.disabled=!git||!head;
      if(!git)apart.small.textContent='这个项目没有使用 Git';
      else if(!head)apart.small.textContent='先提交一次才能分出去';
      else{
        here.small.textContent=branch||'直接改正在用的文件';
        apart.small.textContent='从 '+(branch||'当前提交')+' 分出'+(dirty?'，不带 '+dirty+' 个未提交的改动':'，改完再合回');
      }
    }).catch(notify);
  }
  // Asked for again after a failed send, this finds the one already made.
  async function settle(item,text){
    if(!item.apart)return;
    const made=await api('tree-new',{cwd:item.cwd,text:text.slice(0,2000)});
    item.cwd=made.cwd;item.apart=false;
    MioTrees.add(made);keep(item);
  }
  // One place answers both questions: whose login, and a chat or a terminal.
  // Choosing here only edits the draft. A CLI starts from its own button.
  function assistants(item,anchor,update){
    const box=menu(anchor,'mi-providers');
    const bar=node('div','mi-segment'),settings=node('div','mi-setup');
    const lists=new Map();
    for(const [key,label] of Object.entries(names)){
      const choose=button(label,'',()=>{
        if(key===item.provider)return box.hidePopover();
        MioLaunch.apply(item,key);
        localStorage.setItem('mio.assistant',key);
        update(true);
        return populate();
      },true);
      choose.prepend(face({provider:key},17));choose.dataset.provider=key;
      bar.append(choose);
    }
    // Read once per opening. Going back to an assistant asks for nothing new.
    function read(key){
      if(!lists.has(key)){
        const soft=request=>request.catch(error=>({error:error.message}));
        const native=soft(MioBoard.api('cli-options',{op:'list',provider:key}));
        const main=key!=='codex'?native:MioLaunch.workspaceOnly?{sources:[]}:soft(api('sources'));
        lists.set(key,Promise.all([main,native]));
      }
      return lists.get(key);
    }
    async function populate(){
      const key=item.provider;
      for(const b of bar.children)b.ariaPressed=String(b.dataset.provider===key);
      // The previous assistant's choices hold the space until these arrive.
      settings.inert=true;settings.ariaBusy='true';
      if(!settings.firstChild)settings.append(node('div','mi-hint','正在读取登录…'));
      const data=await read(key);
      if(item.provider!==key||visible()!==item||!box.matches(':popover-open'))return;
      settings.inert=false;settings.removeAttribute('aria-busy');
      draw(data);
    }
    function section(title,link){
      const group=node('div','mi-login-group'),head=node('div','mi-login-head');
      group.role='group';group.ariaLabel=title;
      head.append(node('span','',title));if(link)head.append(link);group.append(head);settings.append(group);
      return group;
    }
    // A choice that no longer exists stays visible and selected. Nothing may
    // quietly fall back to another login or service.
    function select(title,label,groups,value,gone,change){
      const line=node('label','',title),input=node('select');
      input.ariaLabel=label;input.dataset.part=label;
      for(const [name,rows] of groups){
        if(!rows.length)continue;
        const parent=name?node('optgroup'):input;
        if(name){parent.label=name;input.append(parent)}
        parent.append(...rows.map(([id,text])=>new Option(text,id)));
      }
      const known=[...input.options].some(o=>o.value===value);
      if(!known){
        const missing=new Option(gone,value);
        missing.disabled=true;input.append(missing);
      }
      input.value=value;
      input.onchange=()=>change(input.value);
      line.append(input);
      return {line,known};
    }
    function alarm(text){
      const line=node('div','mi-login-alert');
      line.role='alert';line.append(DualIcon('circle-alert',14),node('span','',text));
      return line;
    }
    function draw(data){
      const [main,native]=data,key=item.provider,codex=key==='codex';
      const part=settings.contains(document.activeElement)&&document.activeElement.dataset.part;
      const logins=(codex?main.sources:main.profiles)||[],files=native.files||[];
      const remembered=MioBoard.terminalDefaults(key,item.cwd);
      const lasting=MioLaunch.local(item);
      // The terminal row may show an earlier default. Save what is shown.
      function keep(){
        if(codex)item.terminalRoute??=route;
        if(key!=='claude')item.terminalConfigId??=configId;
        MioLaunch.remember(item,true);
      }
      function changed(reset){
        if(lasting&&MioLaunch.has(item))keep();
        update(reset);draw(data);
      }
      function retry(message){
        const line=alarm(message);
        line.append(button('重试','',()=>{lists.delete(key);return populate()},true));
        return line;
      }
      settings.replaceChildren();

      const terminalItem=()=>({...item,terminalRoute:route,terminalConfigId:configId});
      const manage=button('管理登录…','',()=>{box.hidePopover();return MioBoard.manageLogins(terminalItem())},true);
      manage.title='添加或移除登录与启动配置';manage.dataset.part='manage';
      const field=codex?'mioSource':'profile',base=codex?MioLaunch.codexLogin:'本机默认登录';
      const selected=item[field+'Id']||'',login=logins.find(x=>x.id===selected);
      const selectedName=selected?login?.name||item[field+'Name']||'已选登录':base;
      const lost=!!selected&&!login;
      if(login&&login.name!==item[field+'Name']){
        item[field+'Name']=login.name;
        update();
      }
      let link;
      if(codex&&!MioLaunch.workspaceOnly){link=DualView.accountsLink();link.textContent='管理…'}
      // With one login there is nothing to pick, so nothing is listed.
      const choice=!!logins.length||lost||!!main.error;
      const first=choice?section(codex?'来源':'登录',link):node('div','mi-login-group');
      if(main.error)first.append(retry(main.error));
      else if(lost)first.append(alarm('之前选的已经移除，重新选一个'));
      const list=node('div','mi-login-list');
      function row(id,name){
        const b=button(name,'',()=>{
          if(id===selected)return;
          item[field+'Id']=id;item[field+'Name']=id?name:'';
          item.model='';item.effort='';
          changed(true);
        });
        b.dataset.part='login:'+id;b.ariaPressed=String(id===selected);
        b.append(node('span','',name));
        if(id===selected&&!lost)b.append(DualIcon('check',15));
        list.append(b);
        return b;
      }
      if(choice){
        row('',base);
        for(const x of logins)row(x.id,x.name);
        if(lost)row(selected,selectedName+(main.error?' · 读取失败':' · 已移除')).disabled=true;
        first.append(list);
      }

      // Claude reads one file in both places. The other two take it only in
      // their terminals, where it sits beside the button it affects.
      const shared=key==='claude';
      const configId=shared?item.configId||'':item.terminalConfigId??remembered.configId??'';
      let config={known:true};
      if(files.length||configId){
        config=select(shared?'配置':'终端配置',shared?'启动配置':'终端启动配置',
          [['',[['','沿用原生配置'],...files.map(x=>[x.id,x.name])]]],configId,
          (shared&&item.configName||'所选配置')+(native.error?' · 读取失败':' · 已移除，请重选'),id=>{
            if(shared){
              item.configId=id;item.configName=files.find(x=>x.id===id)?.name||'';
              item.model='';item.effort='';
            }else item.terminalConfigId=id;
            changed(shared);
          });
      }
      if(shared&&config.line){first.append(config.line);if(!choice)settings.append(first)}

      const unclear=main.error||native.error?'读取失败':'需要重选';
      let route='',routed=!lost,routeName=lost?unclear:selectedName;
      const terminal=node('div','mi-login-group');
      terminal.classList.add('mi-terminal-start');
      if(codex){
        const profiles=native.profiles||[],saved=item.terminalRoute??MioLaunch.terminalRoute(remembered);
        // Older terminal choices used a short node name for the same service.
        route=(logins.find(x=>x.id===saved)||logins.find(x=>x.terminalId===saved))?.id??saved;
        if(item.terminalRoute!==undefined)item.terminalRoute=route;
        if(native.error)terminal.append(retry(native.error));
        const defaults=[['',MioLaunch.workspaceOnly?'工作台登录':'跟随对话来源']];
        if(!MioLaunch.workspaceOnly&&(selected||route==='@auto'))defaults.push(['@auto',MioLaunch.codexLogin]);
        defaults.push(['@cli','本机默认登录']);
        const groups=[['',defaults],
          ['独立登录',profiles.map(x=>['@login/'+x.id,x.name])],['固定模型来源',logins.map(x=>[x.id,x.name])]];
        const source=select('终端登录','终端登录',groups,route,
          '所选登录'+(main.error||native.error?' · 读取失败':' · 已移除，请重选'),id=>{item.terminalRoute=id;changed()});
        terminal.append(source.line);
        if(route){
          routed=source.known;
          routeName=groups.flatMap(([,rows])=>rows).find(([id])=>id===route)?.[1]||unclear;
        }
      }
      if(!shared&&config.line)terminal.append(config.line);
      const ready=routed&&config.known;
      const launch=button('打开终端','square-terminal',async()=>{
        box.hidePopover();
        if(!item.cwd)return folder(item,anchor,update);
        await settle(item,'');update();
        await MioBoard.startTerminal(item,MioLaunch.terminalChoice(terminalItem()));
      },true);
      launch.classList.add('mi-launch');launch.dataset.part='launch';
      launch.title=launch.ariaLabel='打开终端 · '+routeName;
      launch.disabled=!ready;
      terminal.append(launch);settings.append(terminal);

      const foot=node('div','mi-setup-foot');
      if(lasting){
        const line=node('label','mi-remember'),check=node('input');
        check.type='checkbox';check.dataset.part='remember';
        check.checked=MioLaunch.has(item);
        check.disabled=!check.checked&&(!ready||lost);
        check.onchange=()=>{
          if(check.checked)keep();
          else MioLaunch.remember(item,false);
          update();draw(data);
        };
        line.append(check,'记住此项目的选择');foot.append(line);
      }
      foot.append(manage);settings.append(foot);
      if(part)[...settings.querySelectorAll('[data-part]')].find(el=>el.dataset.part===part)?.focus({preventScroll:true});
    }
    // Read models only for the final login and config. Leave focus alone
    // when another control (such as the model picker) took it.
    box.addEventListener('toggle',()=>{
      if(!box.matches(':popover-open')&&visible()?.id===item.id)
        update(false,[document.body,anchor].includes(document.activeElement));
    });
    box.append(bar,settings);
    populate().catch(notify);
  }
  // Resolve automatic choices from the selected source. The draft keeps
  // only explicit picks so a different source can supply its own defaults.
  function codexSelection(d,listing=d.catalog?.value){
    const model=d.model||listing?.appliedModel||'';
    const row=listing?.models.find(m=>m.id===model);
    const effort=d.effort||(row&&model===listing.appliedModel&&listing.appliedEffort)||row?.defaultEffort||'';
    return {row,model,effort};
  }
  async function submitCodex(x,d,targets,composer){
    if(x.transfer&&(targets.length||x.host!=='mac'||x.cwd!==x.transfer.cwd))
      throw Error('交接草稿只能发给这个项目的新助手，先移除收件人');
    const listing=d.catalog?.value;
    if(listing?.loginNeeded)throw Error('Codex 还没登录，在终端运行 '+MioLaunch.loginCommand+'。草稿还在');
    if(!listing?.models.length)throw Error(d.catalog?.error||'没读到可用模型，稍后再试');
    const usingSaved=listing.stale||!!d.catalog.error;
    const {model,effort}=codexSelection(d,listing);
    const missing=!usingSaved&&MioComposer.missingModel(model,listing.models);
    if(missing)throw Error(missing);
    const selection={model,effort,effortMode:effort?'manual':'auto'};
    const text=d.text.trim();
    const label=x.transfer?x.title.slice(0,56):text.split('\n')[0]?.slice(0,56)||d.files[0]?.name;
    // A direct question that got no answer goes out again from the same sender.
    const prior=targets.length&&x.sender&&state.sessions.find(s=>s.hostId===x.host&&s.sessionId===x.sender);
    const next=prior||await startManagedSession({session:null,hostId:x.host,cwd:x.cwd,label,launchMode:'fresh',
      forInput:true,selectAfterStart:false,selection,mioSourceId:x.mioSourceId});
    if(!prior&&!next?.live)throw Error('没连上，草稿还在');
    const same=()=>visible()?.id===x.id;
    if(targets.length){
      const sender='codex:mac:'+next.sessionId;
      x.sender=next.sessionId;keep(x);
      await composer.send({...x,id:sender},targets,text);
    }else{
      // A newly launched session has no catalog yet. If its model is newer
      // than the built-in list, get the host's levels before input validation.
      if(usingSaved){
        if(usesMioCatalog(next)){
          const models=listing.models.map(row=>({id:row.id,displayName:row.name,
            reasoningLevels:row.efforts,defaultReasoningEffort:row.defaultEffort,
            capabilityKnown:!!row.efforts?.length,isDefault:row.id===listing.appliedModel}));
          const current=getActiveModelCatalog(next);
          if(!current?.models.length||current.mio?.stale){
            const mio={...current?.mio,defaultModel:listing.appliedModel,stale:true,
              error:listing.error||d.catalog.error};
            const saved={models,mio,loadedAt:Date.now()};
            state.codexControls.modelCatalogByKey.set(activeModelCatalogKey(next),saved);
            mioThreadModels.set(mioThreadKey(next),saved);
          }
        }
      }else if(selection.effort&&!supportedEffortValues(reasoningCapabilityForModel(next,selection.model)).includes(selection.effort)){
        await loadModelOptionsForSession(next);
      }
      const draft={text,attachments:d.files.map(f=>({...f,type:'uploadFile',isImage:f.mime.startsWith('image/')})),
        options:{...getComposerOptionsForSession(next),...selection}};
      // The first turn belongs to the live session, including if the POST reply is lost.
      draft.freshDraftId=x.id;
      MioReply.move(x.id,getSessionKey(next));
      if(x.transfer)MioTalk.transfer.stage(x,next);
      if(same())await selectSession(next,{trusted:true});
      stored.delete(x.id);
      const signature=composerSubmissionSignature(next,draft);
      await submitSessionDraft(next,draft,{
        id:getOrCreateComposerSubmissionId(signature),signature,sessionKey:getSessionKey(next),
        draft,stage:'preparing',startedAt:new Date().toISOString(),
      }).catch(notify).finally(()=>{if(x.transfer)MioTalk.transfer.discard(next)});
      return;
    }
    if(same())await selectSession(next,{trusted:true});
    stored.delete(x.id);
  }
  return {start,draft,prepare,keep,saveText,forget,visible,folder,checkout,placeName,settle,assistants,codexSelection,submitCodex,stored};
};
