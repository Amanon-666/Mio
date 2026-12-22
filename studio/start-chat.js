// A draft belongs to this browser tab. Resolve the actual conversation on
// the first send so that choosing a folder never starts a CLI or leaves a row.
window.MioStart=function({api,node,button,names,menu,face,open,notify,items,originals,visible}){
  const stored=new Map();
  const byId=id=>document.getElementById(id);
  function draft(cwd){
    const host=state.selectedHostId;
    if(host!=='mac')return;
    const folder=cwd||visible()?.cwd||getSelectedSession()?.cwd||'';
    const provider=localStorage.getItem('mio.assistant')||'codex';
    let existing=[...stored.values()].find(x=>!x.independent&&x.cwd===folder);
    if(!existing){
      // A startup inbox is still the same draft page. Reuse a saved draft
      // for this folder even if a different conversation was open last.
      for(let i=0;i<sessionStorage.length;i++){
        const key=sessionStorage.key(i);
        if(!key.startsWith('mio.fresh.draft:'))continue;
        const saved=JSON.parse(sessionStorage.getItem(key)||'null');
        if(saved?.cwd===folder&&!saved.independent){existing=saved;break}
      }
    }
    const item=existing||{id:'draft:'+crypto.randomUUID(),kind:'draft',host,provider,cwd:folder,state:'idle',title:'新对话'};
    stored.set(item.id,item);
    return item;
  }
  // A handoff must never reuse the regular new-conversation draft for a folder.
  async function prepare(id,transfer,provider,text){
    const item={id,kind:'draft',host:'mac',cwd:transfer.cwd,independent:true,
      provider,state:'idle',title:'接续 · '+transfer.title,transfer};
    stored.set(item.id,item);
    if(!await open(item.id,{text,files:[]})){
      stored.delete(item.id);
      throw Error('未能打开交接草稿。');
    }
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
      if(!cwd)return;
      item.cwd=cwd;
      update();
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
  function assistants(item,anchor,update){
    const box=menu(anchor,'mi-providers');
    const bar=node('div','mi-segment');
    const settings=node('div','mi-setup');
    for(const [key,label] of Object.entries(names)){
      const choose=button(label,'',()=>{
        if(key!==item.provider){
          Object.assign(item,{provider:key,model:'',effort:'',configId:'',profileId:'',profileName:'',configName:'',mioSourceId:'',mioSourceName:'',terminalRoute:undefined,terminalConfigId:undefined});
          localStorage.setItem('mio.assistant',key);
          update(true);
          return populate();
        }
        box.hidePopover();
      },true);
      choose.prepend(face({provider:key},17));choose.dataset.provider=key;
      bar.append(choose);
    }
    async function fill(){
      for(const b of bar.children)b.ariaPressed=String(b.dataset.provider===item.provider);
      settings.replaceChildren();
      const key=item.provider;
      const result=key==='codex'?await api('sources'):await MioBoard.api('cli-options',{op:'list',provider:key});
      if(item.provider!==key||!box.isConnected)return;
      const login=(field,title,values,base='默认')=>{
        const selected=item[field+'Id'];
        if(!values.length&&!selected)return;
        const row=node('label','',title);
        const select=node('select');
        select.ariaLabel=title;
        select.append(new Option(base,''));
        for(const x of values)select.append(new Option(x.name,x.id));
        if(selected&&!values.some(v=>v.id===selected)){
          const missing=new Option((item[field+'Name']||title)+' · 已移除',selected);
          missing.disabled=true;select.append(missing);
        }
        select.value=selected||'';
        select.onchange=()=>{
          item[field+'Id']=select.value;
          item[field+'Name']=values.find(x=>x.id===select.value)?.name||'';
          item.model='';item.effort='';update(true);
        };
        row.append(select);settings.append(row);
      };
      if(key==='codex'){
        login('mioSource','模型来源',result.sources,'网关默认');
        const label=node('a','mi-change-login','管理账号与连接');
        label.href='http://127.0.0.1:19420/#pool';settings.append(label);
      }else{
        login('profile','登录',result.profiles);
        if(key==='claude')login('config','配置文件',result.files);
      }
      const terminal=node('div','mi-terminal-start');
      if(key==='codex'){
        const native=await MioBoard.api('cli-options',{op:'list',provider:key}).catch(error=>({profiles:[],files:[],error:error.message}));
        if(item.provider!==key||!box.isConnected)return;
        if(native.error)terminal.append(node('div','mi-error',native.error));
        const remembered=MioBoard.terminalDefaults(key,item.cwd);
        const route=node('select');route.ariaLabel='终端启动来源';
        route.append(new Option('跟随模型来源',''),new Option('本机默认登录','@cli'));
        for(const x of result.sources)route.append(new Option('Mio · '+x.name,x.id));
        for(const x of native.profiles)route.append(new Option(x.name,'@login/'+x.id));
        const choice=item.terminalRoute??remembered.route??'';
        route.value=[...route.options].some(o=>o.value===choice)?choice:'';
        item.terminalRoute=route.value;
        route.onchange=()=>{item.terminalRoute=route.value;update()};
        const row=node('label','','终端启动来源');row.append(route);terminal.append(row);
        if(native.files.length){
          const config=node('select');config.ariaLabel='终端启动配置';config.append(new Option('沿用原生配置',''));
          for(const x of native.files)config.append(new Option(x.name,x.id));
          config.value=item.terminalConfigId??remembered.configId??'';
          item.terminalConfigId=config.value;
          config.onchange=()=>{item.terminalConfigId=config.value;update()};
          const line=node('label','','终端启动配置');line.append(config);terminal.append(line);
        }
      }
      const launch=button('在原生终端中开始','square-terminal',async()=>{
        box.hidePopover();
        if(!item.cwd)return folder(item,anchor,update);
        const choice=key==='codex'?{route:item.terminalRoute||item.mioSourceId||'',configId:item.terminalConfigId||''}:
          {route:item.profileId?'@login/'+item.profileId:'',configId:item.configId||''};
        await MioBoard.startTerminal(item,choice);
      },true);
      terminal.append(launch);settings.append(terminal);

    }
    function populate(){
      const provider=item.provider;
      fill().catch(e=>{if(item.provider===provider)settings.textContent=e.message});
    }
    box.append(bar,settings);
    populate();
  }
  async function submitCodex(x,d,targets,composer){
    if(x.transfer&&(targets.length||x.host!=='mac'||x.cwd!==x.transfer.cwd))
      throw Error('请核对交接项目，并移除其他收件人。');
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
  return {start,draft,prepare,folder,assistants,submitCodex,stored};
};
