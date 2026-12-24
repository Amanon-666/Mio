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
    const folder=cwd||visible()?.cwd||getSelectedSession()?.cwd||'';
    const provider=localStorage.getItem('mio.assistant')||'codex';
    // A startup inbox is still the same draft page. Reuse a saved draft
    // for this folder even if a different conversation was open last.
    const existing=[...stored.values()].find(x=>!x.independent&&x.cwd===folder);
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
    if(text)sessionStorage.setItem('mio.draft.'+item.id,text);
    stored.set(item.id,item);
  }
  function forget(id){
    stored.delete(id);
    sessionStorage.removeItem(fresh+id);sessionStorage.removeItem('mio.draft.'+id);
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
    const paths=new Set([item.cwd]);
    for(const s of state.sessions)if(s.hostId==='mac'&&s.cwd)paths.add(s.cwd);
    for(const source of [items,originals])for(const x of source.values())if(x.host==='mac'&&x.cwd)paths.add(x.cwd);
    const list=node('div','mi-folder-list');
    const select=cwd=>{
      if(!cwd||cwd===item.cwd)return;
      const changed=!!item.cwd;
      item.cwd=cwd;
      if(changed||MioLaunch.has(item)){
        MioLaunch.apply(item,item.provider);
        update(true);
      }else update();
    };
    for(const cwd of paths){
      if(!cwd)continue;
      const b=button(cwd,'folder',()=>{box.hidePopover();select(cwd)});
      const label=node('span','mi-name',pathLeaf(cwd));
      label.append(node('small','',cwd));
      b.append(label);
      if(cwd===item.cwd)b.append(DualIcon('check',14));
      list.append(b);
    }
    function match(){
      const term=query.value.toLowerCase().trim();
      for(const child of list.children)child.hidden=!child.title.toLowerCase().includes(term);
    }
    query.oninput=match;
    query.onkeydown=e=>{
      if(e.key==='Enter'&&!e.isComposing){
        const value=query.value.trim();
        if(value.startsWith('/')){box.hidePopover();select(value)}
        else list.querySelector('button:not([hidden])')?.click();
      }
    };
    const pick=button('浏览文件夹…','folder-open',async()=>{
      box.hidePopover();
      const input=byId('new-session-cwd');
      input.value=item.cwd;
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
        lists.set(key,Promise.all([key==='codex'?soft(api('sources')):native,native]));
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
      if(item.provider!==key||!box.isConnected)return;
      settings.inert=false;settings.removeAttribute('aria-busy');
      draw(data);
    }
    function section(title,link){
      const group=node('div','mi-login-group'),head=node('div','mi-login-head');
      group.role='group';group.ariaLabel=title;
      head.append(node('span','',title),link);group.append(head);settings.append(group);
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
      const lasting=item.host==='mac'&&!!item.cwd&&!item.transfer&&new URLSearchParams(location.search).get('mio')!=='remote';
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

      const manage=button('管理登录…','',()=>{box.hidePopover();return MioBoard.manageLogins(item)},true);
      manage.title='添加或移除登录与启动配置';manage.dataset.part='manage';
      const field=codex?'mioSource':'profile',base=codex?MioLaunch.codexLogin:'本机默认登录';
      const selected=item[field+'Id']||'',selectedName=selected?item[field+'Name']||'已选登录':base;
      const lost=!!selected&&!logins.some(x=>x.id===selected);
      let link=manage;
      if(codex&&MioLaunch.workspaceOnly)link=node('small','','mio login');
      else if(codex){
        link=node('a','','管理服务…');link.href='http://127.0.0.1:19420/#pool';
      }
      const first=section(codex&&MioLaunch.workspaceOnly?'Codex 对话':codex?'模型服务':'登录',link);
      if(main.error)first.append(retry(main.error));
      else if(lost)first.append(alarm('之前的选择已移除，请重新选择。'));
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
      row('',base);
      for(const x of logins)row(x.id,x.name);
      if(lost)row(selected,selectedName+(main.error?' · 暂时无法确认':' · 已移除')).disabled=true;
      first.append(list);

      // Claude reads one file in both places. The other two take it only in
      // their terminals, where it sits beside the button it affects.
      const shared=key==='claude';
      const configId=shared?item.configId||'':item.terminalConfigId??remembered.configId??'';
      let config={known:true};
      if(files.length||configId){
        config=select(shared?'配置':'终端配置',shared?'启动配置':'终端启动配置',
          [['',[['','沿用原生配置'],...files.map(x=>[x.id,x.name])]]],configId,
          (shared&&item.configName||'所选配置')+(native.error?' · 暂时无法确认':' · 已移除，请重选'),id=>{
            if(shared){
              item.configId=id;item.configName=files.find(x=>x.id===id)?.name||'';
              item.model='';item.effort='';
            }else item.terminalConfigId=id;
            changed(shared);
          });
      }
      if(shared&&config.line)first.append(config.line);

      const unclear=main.error||native.error?'暂时无法确认':'需要重选';
      let route='',routed=!lost,routeName=lost?unclear:selectedName;
      const terminal=codex?section('原生终端',manage):node('div','mi-login-group');
      terminal.classList.add('mi-terminal-start');
      if(codex){
        const profiles=native.profiles||[],saved=item.terminalRoute??(remembered.followSource?'':remembered.route)??'';
        // Older terminal choices used a short node name for the same service.
        route=(logins.find(x=>x.id===saved)||logins.find(x=>x.terminalId===saved))?.id??saved;
        if(item.terminalRoute!==undefined)item.terminalRoute=route;
        if(native.error)terminal.append(retry(native.error));
        const groups=[['',[['',MioLaunch.workspaceOnly?'工作台登录':'跟随模型服务'],['@cli','本机默认登录']]],
          ['独立登录',profiles.map(x=>['@login/'+x.id,x.name])],['指定模型服务',logins.map(x=>[x.id,x.name])]];
        const source=select('登录','终端登录',groups,route,
          '所选登录'+(main.error||native.error?' · 暂时无法确认':' · 已移除，请重选'),id=>{item.terminalRoute=id;changed()});
        terminal.append(source.line);
        if(route){
          routed=source.known;
          routeName=groups.flatMap(([,rows])=>rows).find(([id])=>id===route)?.[1]||unclear;
          if(routed&&route!==selected)
            terminal.append(node('div','mi-login-note','只用于新终端，对话仍使用「'+selectedName+'」。'));
        }
      }
      if(!shared&&config.line)terminal.append(config.line);
      const ready=routed&&config.known;
      const launch=button('打开原生终端','square-terminal',async()=>{
        box.hidePopover();
        if(!item.cwd)return folder(item,anchor,update);
        await MioBoard.startTerminal(item,{route:codex?route||selected:selected&&'@login/'+selected,configId});
      },true);
      launch.classList.add('mi-launch');launch.dataset.part='launch';
      launch.append(node('small','',routeName));
      launch.title=launch.ariaLabel='打开原生终端 · '+routeName;
      launch.disabled=!ready;
      terminal.append(launch);settings.append(terminal);

      if(lasting){
        const line=node('label','mi-remember'),check=node('input');
        check.type='checkbox';check.dataset.part='remember';
        check.checked=MioLaunch.has(item);
        check.disabled=!check.checked&&!ready;
        check.onchange=()=>{
          if(check.checked)keep();
          else MioLaunch.remember(item,false);
          update();draw(data);
        };
        line.title='只影响此项目里新开的对话和终端';
        line.append(check,'记住此项目的选择');settings.append(line);
      }
      if(part)[...settings.querySelectorAll('[data-part]')].find(el=>el.dataset.part===part)?.focus({preventScroll:true});
    }
    // Leaving the menu returns to the message, unless something took focus.
    box.addEventListener('toggle',()=>{
      if(!box.matches(':popover-open')&&visible()?.id===item.id&&[document.body,anchor].includes(document.activeElement))update();
    });
    box.append(bar,settings);
    populate().catch(notify);
  }
  async function submitCodex(x,d,targets,composer){
    if(x.transfer&&(targets.length||x.host!=='mac'||x.cwd!==x.transfer.cwd))
      throw Error('请核对交接项目，并移除其他收件人。');
    if(MioLaunch.workspaceOnly){
      const result=await api('models',{provider:'codex',refresh:true});
      if(result.loginNeeded)throw Error('请在终端运行 mio login 登录工作台的 Codex。草稿已保留。');
    }
    const selection={model:d.model,effort:d.effort,effortMode:d.effort?'manual':'auto'};
    const text=d.text.trim();
    const label=x.transfer?x.title.slice(0,56):text.split('\n')[0]?.slice(0,56)||d.files[0]?.name;
    const next=await startManagedSession({session:null,hostId:x.host,cwd:x.cwd,label,launchMode:'fresh',
      forInput:true,selectAfterStart:false,selection,mioSourceId:x.mioSourceId});
    if(!next?.live)throw Error('暂时无法连接，草稿已保留。');
    const same=()=>visible()?.id===x.id;
    if(targets.length){
      const sender='codex:mac:'+next.sessionId;
      await composer.send({...x,id:sender},targets,text);
    }else{
      const draft={text,attachments:d.files.map(f=>({...f,type:'uploadFile',isImage:f.mime.startsWith('image/')})),
        options:getComposerOptionsForSession(next)};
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
  return {start,draft,prepare,keep,forget,visible,folder,assistants,submitCodex,stored};
};
