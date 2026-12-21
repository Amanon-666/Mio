// Personal sign-ins belong to the stock CLI on this Mac. The workbench only
// records the profile reference for new terminals in the selected directory.
window.MioProfiles=function({api,node,button,openPanel,panel,say,enabled,choose,launch,settings,location}){
  const key='mio.codex.profiles.byProject';
  const saved=JSON.parse(localStorage.getItem(key)||'{}');
  const remember=()=>localStorage.setItem(key,JSON.stringify(saved));
  let profiles=[],loaded=false;
  const ref=id=>'@login/'+id;
  const id=value=>value?.startsWith('@login/')?value.slice(7):'';
  const label=value=>profiles.find(p=>p.id===id(value))?.name;
  const path=()=>location().cwd||'';
  const selected=({host,cwd}=location())=>enabled()&&host==='mac'&&saved[cwd]?ref(saved[cwd]):'';
  function set(value){
    if(!enabled()||location().host!=='mac')return;
    if(id(value))saved[path()]=id(value);
    else if(!saved[path()])return;
    else delete saved[path()];
    remember();
  }
  async function load(brief=false){
    if(brief&&loaded)return;
    const data=await api('codex-profiles'+(brief?'?brief=1':''));
    if(!brief||!loaded)profiles=data.profiles;
    loaded=true;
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
        profiles=r.profiles;
        if(fresh)await launch(ref(r.id));
        else await manage();
      }finally{apply.disabled=false}
    });
    apply.classList.add('mb-primary');
    input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)apply.click()};
    if(!fresh){
      const remove=button('移除名称','trash-2',async()=>{
        if(!confirm('从 Mio 移除「'+profile.name+'」？本机登录文件和历史不会删除。'))return;
        profiles=(await api('codex-profiles',{op:'remove',id:profile.id})).profiles;
        for(const dir in saved)if(saved[dir]===profile.id)delete saved[dir];
        remember();choose();await manage();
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
  return {load,selected,options,label,id,manage,set};
};
