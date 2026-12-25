// Both login menus use this registry. Dropping a login must not drop the
// project's config file or affect another CLI using the same directory.
window.MioLaunch=(()=>{
  const key='mio.window.defaults.v1',legacy='mio.codex.profiles.byProject';
  const slot=(type,cwd)=>JSON.stringify([type,cwd]);
  let stored=JSON.parse(localStorage.getItem(key)||'{}');
  // Earlier releases saved a second Codex login per directory. Keep an
  // existing terminal choice authoritative, including an explicit default.
  for(const [cwd,id] of Object.entries(JSON.parse(localStorage.getItem(legacy)||'{}'))){
    const record=stored[slot('codex',cwd)]??={};
    record.route??='@login/'+id;
  }
  window.addEventListener('storage',event=>{
    if(event.key===key)stored=JSON.parse(event.newValue||'{}');
  });
  function save(){
    localStorage.setItem(key,JSON.stringify(stored));
    localStorage.removeItem(legacy);
  }
  // Only project preferences cross windows. A draft, a credential and a
  // running process are separate objects and must not follow a menu change.
  const local=item=>item.host==='mac'&&item.cwd&&!item.transfer&&new URLSearchParams(location.search).get('mio')!=='remote';
  const has=item=>!!(local(item)&&stored[slot(item.provider,item.cwd)]?.chat);
  function apply(item,provider){
    const previous=local(item)&&stored[slot(provider,item.cwd)];
    Object.assign(item,{provider,model:'',effort:'',modelName:'',configId:'',profileId:'',profileName:'',
      configName:'',mioSourceId:'',mioSourceName:'',terminalRoute:undefined,terminalConfigId:undefined});
    if(!previous?.chat)return;
    Object.assign(item,previous.chat);
    if(provider==='codex')item.terminalRoute=terminalRoute(previous);
    if(provider!=='claude')item.terminalConfigId=previous.configId;
  }
  // In a draft, an empty route follows the chat. The terminal launcher also
  // accepts an explicit empty route to use the gateway's default policy.
  function terminalRoute(record){
    if(record.followSource)return '';
    if(!workspaceOnly&&record.route==='')return '@auto';
    return record.route??'';
  }
  function terminalChoice(item){
    if(item.provider==='codex')
      return {route:item.terminalRoute==='@auto'?'':item.terminalRoute||item.mioSourceId||'',configId:item.terminalConfigId||''};
    return {route:item.profileId?'@login/'+item.profileId:'',
      configId:(item.provider==='claude'?item.configId:item.terminalConfigId)||''};
  }
  function remember(item,enabled){
    if(!local(item))return;
    const {provider,cwd,mioSourceId,mioSourceName,profileId,profileName,configId,configName}=item;
    const k=slot(provider,cwd);
    if(enabled){
      const chat=provider==='codex'?{mioSourceId,mioSourceName}:{profileId,profileName,configId,configName};
      stored[k]={...terminalChoice(item),chat,followSource:provider==='codex'&&!item.terminalRoute};
    }else if(stored[k]?.chat)delete stored[k];
    save();
  }
  function setTerminal(type,cwd,choice){
    const k=slot(type,cwd);
    const record=stored[k]||={};
    Object.assign(record,choice);
    if(type==='codex')delete record.followSource;
    save();
  }
  const workspaceOnly=document.documentElement.hasAttribute('data-mio-local');
  function codexSource(fixed,name){
    const {lang}=MioComposer;
    if(workspaceOnly)return lang('工作台登录','Workspace sign-in');
    if(!fixed)return lang('默认策略','Default policy');
    return name?lang('固定 · ','Fixed · ')+name:lang('固定来源','Fixed source');
  }
  // In local mode every Codex draft and Settings query the same CLI login.
  // A late reply from before a sign-in cannot replace a fresh check.
  let workspace;
  function workspaceModels(refresh=false){
    if(!refresh&&workspace?.pending)return workspace.pending;
    const query=workspace={};
    query.pending=MioBoard.api('chat',{op:'models',provider:'codex',refresh}).then(result=>{
      query.loginNeeded=result.loginNeeded;
      return result;
    }).finally(()=>{query.pending=null});
    return query.pending;
  }
  return {workspaceOnly,workspaceModels,get loginNeeded(){return workspace?.loginNeeded},
    codexSource,get codexLogin(){return codexSource(false)},loginCommand:'~/.local/bin/mio login',local,has,apply,remember,terminalRoute,terminalChoice,
    defaults:(type,cwd)=>stored[slot(type,cwd)]||{},setTerminal};
})();

// Personal sign-ins belong to the stock CLI on this Mac. The workbench only
// records the profile reference for new terminals in the selected directory.
window.MioProfiles=function({api,node,button,openPanel,panel,say,enabled,choose,launch,settings,location}){
  let profiles=[],loaded=false;
  const ref=id=>'@login/'+id;
  const id=value=>value?.startsWith('@login/')?value.slice(7):'';
  const label=value=>profiles.find(p=>p.id===id(value))?.name||(loaded?'登录已移除，请重选':'正在读取登录…');
  // Keep a missing login selected until the user picks its replacement.
  function selected({host,cwd}=location()){
    const {route}=MioLaunch.defaults('codex',cwd);
    return enabled()&&host==='mac'&&id(route)?route:'';
  }
  function set(value,{host,cwd}=location()){
    if(!enabled()||host!=='mac')return;
    // Unpinned projects still follow the global service from the board.
    if(id(value)||MioLaunch.defaults('codex',cwd).route!==undefined)
      MioLaunch.setTerminal('codex',cwd,{route:value});
  }
  function sync(rows){
    profiles=rows;
    loaded=true;
  }
  async function load(brief=false){
    if(brief&&loaded)return;
    const data=await api('codex-profiles'+(brief?'?brief=1':''));
    if(!brief||!loaded)sync(data.profiles);
  }
  function options(){
    if(!enabled()||location().host!=='mac')return [];
    const current=selected();
    const choices=profiles.length<=4?profiles:profiles.filter(p=>ref(p.id)===current);
    return [...choices.map(p=>[ref(p.id),'个人 · '+p.name]),['@profiles',profiles.length?'选择或管理个人登录…':'添加个人登录…']];
  }
  function edit(profile){
    const fresh=!profile;
    const {content,footer}=openPanel(fresh?'添加个人登录':'管理个人登录','codex');
    const input=node('input','mb-field');
    input.ariaLabel='登录名称';input.placeholder='例如，个人研究';input.maxLength=40;
    input.value=profile?.name||'';
    const help=fresh?'只填简称，随后在原生 Codex 里登录。仅向你信任的设备开放工作台。':
      '如需退出账号，请先在对应的原生终端输入 /logout。移除名称会保留本机的登录文件和对话。';
    content.append(node('label','','登录名称'),input,node('p','mb-copy',help));
    const apply=button(fresh?'打开 Codex 登录':'保存','check',async()=>{
      if(!input.value.trim())return input.focus();
      apply.disabled=true;
      try{
        const r=await api('codex-profiles',{op:fresh?'create':'rename',id:profile?.id,name:input.value.trim()});
        sync(r.profiles);
        if(fresh)await launch(ref(r.id));
        else await manage();
      }finally{apply.disabled=false}
    });
    apply.classList.add('mb-primary');
    input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229&&!e.repeat)apply.click()};
    if(!fresh){
      const remove=button('移除名称','trash-2',async()=>{
        if(!confirm('从新建列表移除「'+profile.name+'」？已有会话仍用这个登录，本机文件和历史会保留。'))return;
        sync((await api('codex-profiles',{op:'remove',id:profile.id})).profiles);
        choose();await manage();
      });
      remove.disabled=profile.inUse;
      if(profile.inUse)remove.title='请先结束使用此登录的终端';
      footer.append(remove);
    }
    footer.append(node('span','mb-fill'),button('取消','',manage),apply);
    input.focus();
  }
  async function manage(){
    if(!enabled())return say('请在本机工作台管理个人登录');
    const {content,footer}=openPanel('本机 Codex 登录','codex');
    const list=node('div','mpf-list');
    const progress=node('p','mb-copy','正在读取本机登录状态…');
    content.append(node('p','mb-copy','个人登录和 API 分开。选择只影响新开的本机 Codex 终端。'),progress,list);
    footer.append(button('启动设置','sliders-horizontal',settings),node('span','mb-fill'),button('添加登录','plus',()=>edit()));
    footer.lastElementChild.classList.add('mb-primary');
    try{await load()}catch(e){
      if(!content.isConnected)return;
      progress.textContent=e.message;
      list.append(button('重试','history',manage));return;
    }
    if(!panel.open||!content.isConnected)return;
    if(!profiles.length)progress.textContent='还没有独立登录，添加后在原生终端里完成授权。';
    else progress.remove();
    if(profiles.length>4){
      const filter=node('input','mb-field');
      filter.type='search';filter.placeholder=filter.ariaLabel='查找登录名称';
      filter.oninput=()=>{
        const term=filter.value.trim().toLowerCase();
        for(const row of list.children)row.hidden=!row.querySelector('strong').textContent.toLowerCase().includes(term);
      };
      list.before(filter);
    }
    for(const p of profiles){
      const item=node('div','mpf-item');
      const info=node('div','mpf-info');
      const current=selected()===ref(p.id);
      const status={signed_out:'待登录',logged_in:'已登录',unknown:'状态待确认'}[p.status];
      info.append(node('strong','',p.name),node('small','',[status,p.inUse?'窗口已打开':'',current?'本项目已选':''].filter(Boolean).join(' · ')));
      if(p.quota){
        const valid=p.quota.windows.filter(w=>w.windowMinutes>0&&w.resetsAt*1000>Date.now());
        const text=valid.map(w=>{
          const m=w.windowMinutes;
          const period=m%1440===0?m/1440+' 天':m%60===0?m/60+' 小时':m+' 分钟';
          return period+'余 '+Math.round(100-w.usedPercent)+'%';
        });
        if(text.length){
          const at=new Date(p.quota.at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
          info.append(node('small','mpf-quota',text.join(' · ')),node('small','','最近会话记录 · '+at));
        }
      }
      const action=p.status==='signed_out'?'打开登录':current?'新建终端':'选用';
      const select=button(action,'',async()=>{
        if(p.status==='signed_out'||current){await launch(ref(p.id));return}
        choose(ref(p.id));await settings();
      });
      select.ariaLabel=action+' · '+p.name;
      const more=button('管理 '+p.name,'ellipsis',()=>edit(p),true);
      item.append(info,select,more);list.append(item);
    }
    if(profiles.length)content.append(node('p','mb-copy','在终端用 /status 查当前额度，用 /resume 继续历史。'));
    if(location().host!=='mac')content.append(node('p','mb-copy','选用个人登录将把新终端的运行设备切到 Mac。'));
  }
  return {load,selected,options,label,id,manage,set,sync,refreshChoice:()=>choose()};
};

// One-shot launch choices. Account and file IDs are local references; nothing
// in this panel changes a process already running in another pane.
window.MioWindowOptions=function({api,node,button,menu,avatar,profiles,teams,openPanel,panel,location,features,launch,run,routes,routeFor,defaultSource}){
  const {defaults}=MioLaunch;
  async function open(type='codex',initial={},project=location(),listing){
    const {host,cwd}=project;
    if(host!=='mac')throw Error('请先在启动设置中选择本机，再管理个人登录。');
    const request=(op,data)=>api('cli-options',{provider:type,op,...data});
    const {content,footer}=openPanel('账号与启动配置',type);
    panel.classList.add('mb-settings');
    const tabs=node('div','mpf-tabs');
    for(const t of ['codex','claude','agy']){
      const tab=button(teams[t],'',()=>open(t,{},project));
      tab.prepend(avatar(t));tab.setAttribute('aria-pressed',String(t===type));tabs.append(tab);
    }
    const active=()=>panel.open&&content.isConnected;
    const pending=node('p','mb-copy','正在读取登录和配置…');
    pending.role='status';content.append(tabs,pending);
    let data;
    try{data=listing||await request('list')}
    catch(error){
      if(!active())return;
      pending.textContent=error.message;
      footer.append(button('重试','history',()=>open(type,initial,project)));return;
    }
    if(!active())return;
    pending.remove();
    if(type==='codex')profiles.sync(data.profiles);
    const choices=type==='codex'?routes():new Map([['','本机默认登录']]);
    for(const item of data.profiles)choices.set('@login/'+item.id,item.name);
    const files=new Map([['','沿用原生配置'],...data.files.map(f=>[f.id,f.name])]);
    const remembered=defaults(type,cwd);
    let route=initial.route??remembered.route??(type==='codex'?defaultSource():'');
    let configId=initial.configId??remembered.configId??'';
    if(type==='codex')route=routeFor(route);

    const login=node('div','mw-route'),file=node('div','mw-route'),hint=node('p','mb-copy');
    const persist=node('label','mpf-default'),check=node('input');
    check.type='checkbox';check.checked=!!initial.persist;
    persist.append(check,document.createTextNode('此目录下次沿用'));
    const name=node('input','mb-field');
    name.placeholder='登录简称，例如「工作」';name.maxLength=40;name.ariaLabel='登录简称';
    const add=node('div','mpf-create');add.hidden=true;
    const create=button('添加','check',async()=>{
      if(!name.value.trim())return name.focus();
      create.disabled=true;
      try{
        const p=await request('create',{name:name.value.trim()});
        if(active())await open(type,{route:'@login/'+p.id,configId,persist:check.checked},project,p);
      }finally{create.disabled=false}
    });
    name.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229&&!e.repeat)create.click()};
    add.append(name,create,button('取消','x',()=>{add.hidden=true;render()},true));
    function render(){
      const selected=data.profiles.find(p=>'@login/'+p.id===route);
      const accountEntries=new Map(choices);
      if(!choices.has(route))accountEntries.set(route,'已移除，请重选');
      start.disabled=!add.hidden||!choices.has(route)||!files.has(configId);
      accountEntries.set('create','＋ 添加独立登录');
      if(selected&&!selected.inUse)accountEntries.set('remove','从新建列表移除登录…');
      login.replaceChildren(node('span','','登录与额度'),menu('登录与额度','',accountEntries,route,value=>run(async()=>{
        if(value==='create'){add.hidden=false;start.disabled=true;return name.focus()}
        if(value==='remove'){
          if(!confirm('从新建列表移除「'+selected.name+'」？已有会话仍用这个登录，本机文件和历史会保留。'))return;
          const result=await request('remove',{id:selected.id});
          if(type==='codex'){
            profiles.sync(result.profiles);
            profiles.refreshChoice();
          }
          if(active())return open(type,{route,configId,persist:check.checked},project,result);
          return;
        }
        route=value;add.hidden=true;render();
      })));
      const fileEntries=new Map(files);
      if(!files.has(configId))fileEntries.set(configId,'已移除，请重选');
      fileEntries.set('pick','选择文件…');
      if(data.files.some(f=>f.id===configId))fileEntries.set('forget','从新建列表移除配置');
      file.replaceChildren(node('span','','启动配置'),menu('启动配置','',fileEntries,configId,value=>run(async()=>{
        if(value==='pick'||value==='forget'){
          if(value==='forget'&&!confirm('从新建列表移除这份配置？已绑定的会话仍会使用它，原文件保留。'))return;
          const r=await request(value,{id:configId});
          if(r.cancelled||!active())return;
          return open(type,{route,configId:r.id||configId,persist:check.checked},project,r);
        }
        configId=value;render();
      })));
      hint.textContent=selected?'首次使用请在原生终端登录。其他窗口可复用这个登录。':
        '只影响新窗口。可选择 '+(type==='codex'?'TOML':'JSON')+' 文件叠加设置，请仅使用可信文件。';
    }
    content.append(login,add,file,hint,persist);
    const start=button('打开终端','square-terminal',async()=>{
      start.disabled=true;
      try{
        const choice={route,configId},persist=check.checked;
        await launch(type,choice,project);
        if(persist){
          MioLaunch.setTerminal(type,cwd,choice);
          if(type==='codex')profiles.refreshChoice();
        }
        if(active())panel.close();
      }finally{start.disabled=false}
    });
    render();
    start.classList.add('mb-primary');
    const access=node('span','mb-copy',features().fullAccess?'完全访问 · 工具免确认':'沿用 CLI 权限');
    access.title=features().fullAccess?'新终端将以完全权限运行，不逐次确认工具请求。':'使用各个 CLI 原有的权限设置。';
    footer.append(access,node('span','mb-fill'),start);
  }
  return {open,defaults};
};
