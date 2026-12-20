// One task per native conversation. Cards store organization, not copies of transcripts.
window.MioBoard = (() => {
  const $ = (selector, parent=document) => parent.querySelector(selector);
  const root = document.documentElement;
  const remote = new URLSearchParams(location.search).get('mio') === 'remote';
  const teams = {codex:'Codex',claude:'Claude Code',agy:'Antigravity',task:'待分配'};
  const stages = {inbox:'收件箱',doing:'进行中',review:'待确认',done:'已完成'};
  const portraits = {codex:'C',claude:'✳',agy:'A',task:'+'};
  const shell = $('.shell');
  const board = node('section','mb');
  board.dataset.i18nSkip = '';
  board.setAttribute('aria-label','协作看板');
  board.hidden = true;
  shell.append(board);
  const rail=node('nav','mb-rail');
  rail.ariaLabel='筛选会话';
  rail.dataset.i18nSkip='';
  $('.sidebar .brand').after(rail);
  let scope='all', showProjects=false;
  const trigger = button('协作看板','panels-top-left',()=>show());
  trigger.id='mb-trigger';
  $('.host-switcher-row').before(trigger);
  const header = node('header','mb-head');
  const title = node('h1','','协作看板');
  const scopeTitle=node('span','mb-scope');
  const summary=node('div','mb-summary');
  const split = button('导航','panel-left',()=>$('#toggle-navigator-button').click(),true);
  const back = button('回到对话','arrow-left',hide);
  const create = button('新任务','plus',newTask);
  create.classList.add('mb-primary');
  const refresh = button('刷新会话','history',()=>sync(true),true);
  const bar = node('div','mb-bar');
  const layout = node('div','mb-layout');
  const mode = node('div','mb-mode');
  const search = node('input','mb-search');
  search.type='search';
  search.placeholder='搜索历史对话';
  search.ariaLabel=search.placeholder;
  const filter = node('div','mb-filter');
  const lanes = node('div','mb-lanes');
  const flight=node('section','mb-flight');
  let native=new Map(),routes=[];
  const add=button('加入会话','plus',()=>pick());
  add.classList.add('mb-add');
  const notice = node('div','mb-notice');
  const toast = node('div','mb-toast');
  toast.role='status';
  const panel = node('dialog','mb-dialog');
  panel.dataset.i18nSkip='';
  panel.ariaLabel='任务详情';
  document.body.append(panel,toast);
  let modeKey=localStorage.getItem('mio.board.layout') || 'team';
  let host='', project='', stamp='', dragging=false, cut=6, activeTerminal=null, syncing=false;
  let store={cards:{},rev:-1}, live=[], timer=0;
  const other=new Map(), faults=new Map();
  let cards=new Map(), sortables=[], refreshPicker;
  const byTeam=button('会话连线','share-2',()=>switchMode('team'));
  const byStage=button('按进度','panels-top-left',()=>switchMode('stage'));
  mode.append(byTeam,byStage);
  const find=node('label','mb-find');
  find.append(DualIcon('search',15),search);
  header.append(split,title,scopeTitle,node('span','mb-fill'),find,refresh,add,create);
  rail.append(back);
  bar.append(mode,filter,node('span','mb-fill'),summary);
  layout.append(bar,notice,lanes,flight);
  board.append(header,layout);
  search.oninput=()=>draw(true);
  function node(tag,cls='',text) {
    const el=document.createElement(tag);
    el.className=cls;
    if(text!=null)el.textContent=text;
    return el;
  }
  function run(fn) {
    return Promise.resolve().then(fn).catch(e=>say(e.message||'操作未完成'));
  }
  function button(text,icon,action,only=false) {
    const b=node('button','mb-button'+(only?' mb-icon':''));
    b.type='button';
    b.ariaLabel=text;
    b.title=text;
    if(icon)b.append(DualIcon(icon,16));
    if(!only)b.append(document.createTextNode(text));
    b.onclick=()=>run(action);
    return b;
  }
  function say(msg) {
    const target=panel.open?$('.mb-feedback',panel):toast;
    target.textContent=msg;
    clearTimeout(target.delay);
    target.delay=setTimeout(()=>target.textContent='',4500);
  }
  function avatar(type) {
    return node('span','mb-avatar mb-'+type,portraits[type]);
  }
  function short(s,limit=100) {
    const value=String(s||'').replace(/(?:sk-|dual-api-|Bearer\s+)[\w.+/=-]{10,}/ig,'[已隐藏]').replace(/\s+/g,' ').trim();
    return value.length>limit ? value.slice(0,limit)+'…' : value;
  }
  function ago(value) {
    if (!value) return '';
    const d=new Date(value), m=(Date.now()-d)/60000;
    if(!Number.isFinite(m))return '';
    if(m<1)return '刚刚';
    if(m<60)return Math.floor(m)+' 分钟前';
    if(m<1440)return Math.floor(m/60)+' 小时前';
    return (d.getMonth()+1)+' 月 '+d.getDate()+' 日';
  }
  function labelHost(id) {return id==='mac-legacy'?'Mac 旧工作台':getHost(id)?.label?.split(' · ')[0]||id;}
  function projectName(cwd) {return cwd?.split(/[/\\]/).filter(Boolean).at(-1)||'未指定项目';}
  async function api(path,data) {
    const res=await fetch('/api/mio-board/'+path,data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{});
    const result=await res.json();
    if(!res.ok)throw Error(result.error||'工作台暂时不可用');
    return result;
  }
  async function update(op,params) {
    const result=await api('board',{op,...params});
    if (result.rev>=store.rev) store=result;
    draw(true);
    return result.id;
  }
  function merge() {
    routes=store.routes||[];
    const out=new Map();
    function add(item) {
      const meta=store.cards[item.key]||{};
      const active=live.includes(item.key);
      const stage=meta.stage||(item.wait?'review':item.busy?'doing':'inbox');
      const name=projectName(item.cwd);
      out.set(item.key,{...item,stage,active,meta,project:name,location:item.host+'|'+item.cwd});
    }
    for (const group of getAllConversationGroups()) {
      const s=group.preferredSession;
      if(!s || s.subagent===true || s.parentThreadId)continue;
      const runtime=getRuntimeForSession(s)||s.runtime||{};
      const wait=!!getRequestsForSession(s).length||['waiting-approval','waiting-user-input'].includes(runtime.phase);
      const obs=group.hostId==='mac'&&group.sessions.map(v=>native.get(v.nativeThreadId||v.sessionId)).find(Boolean);
      const busy=!!(obs||(s.live&&(runtimeIsActive(runtime)||getExternalTerminalActivityForSession(s,runtime).active)));
      const raw=short(group.title);
      const name=raw && raw!==s.sessionId && raw!==group.conversationKey ? raw : short(group.latestUserMessage,55);
      add({key:'codex:'+group.hostId+':'+group.conversationKey,host:group.hostId,type:'codex',
        title:name||'新对话',cwd:group.cwd||'',time:Date.parse(group.lastUpdatedAt)||0,
        session:s,group,busy,wait,children:obs?.children,unread:hasUnreadMessagesForGroup(group)});
    }
    for(const [id,items] of other)for(const r of items) {
      add({key:r.provider+':'+id+':'+r.id,host:id,type:r.provider,title:short(r.title)||r.source,
        cwd:r.cwd||'',time:Date.parse(r.updatedAt)||0,record:r,busy:r.provider==='agy'&&r.active,inUse:r.provider==='claude'&&r.active});
    }
    for(const [key,item] of Object.entries(store.cards))if(key.startsWith('task:')&&item.title) {
      add({key,host:'',type:'task',title:item.title,time:item.created});
    }
    cards=out;
  }
  function menu(label,icon,items,value,change) {
    const details=node('details','mb-menu');
    const summary=node('summary','mb-button');
    if(icon)summary.append(DualIcon(icon,15));summary.append(node('span','',items.get(value)||label),DualIcon('chevron-down',13));
    const list=node('div','mb-menu-items');
    for(const [key,name] of items) {
      const option=button(name,key===value?'check':'',()=>{details.open=false;change(key)});
      if(!key)option.title=label;
      else option.title=key.includes('|')?key.split('|').slice(1).join('|'):name;
      list.append(option);
    }
    details.append(summary,list);
    details.ontoggle=()=>{if(details.open)for(const n of document.querySelectorAll('.mb-menu[open]'))if(n!==details)n.open=false};
    return details;
  }
  document.addEventListener('pointerdown',e=>{
    for(const n of document.querySelectorAll('.mb-menu[open]'))if(!n.contains(e.target))n.open=false;
  });
  function switchMode(value) {
    modeKey=value;
    localStorage.setItem('mio.board.layout',value);
    lanes.scrollLeft=0;
    draw(true);
  }
  function status(c) {
    if(c.active)return '终端已连接';
    if(c.inUse)return '原终端已打开';
    if(c.wait)return '等待确认';
    if(c.busy)return '运行中';
    if(c.record && !c.record.canResume)return '只读';
    if(c.unread)return '未读';
    return '';
  }
  const scopes={
    all: ['协作中','messages-square',present],
    live: ['运行中','circle-play',c=>c.busy&&!c.wait],
    review: ['待确认','bell',c=>c.wait||c.stage==='review'||routes.some(r=>r.to===c.key&&r.state==='draft')],
    links: ['已关联','share-2',c=>!!c.meta.links?.length],
    tasks: ['我的任务','list-checks',c=>c.type==='task'||!!c.meta.stage||c.meta.pinned]
  };
  function chooseScope(name,cwd='',machine='') {
    scope=name;project=cwd;host=machine;search.value='';cut=6;
    lanes.scrollLeft=0;
    for(const stack of lanes.querySelectorAll('.mb-stack'))stack.scrollTop=0;
    draw(true);
  }
  function renderRail(rows,hosts,projects) {
    const offset=rail.scrollTop;
    rail.replaceChildren(back);
    back.classList.add('mb-back');
    function line(label,ico,count,active,action) {
      const b=button(label,ico,action);
      b.classList.add('mb-nav');
      b.replaceChildren(DualIcon(ico),node('span','',label));
      if(count!==null)b.append(node('small','',count));
      if(active)b.setAttribute('aria-current','page');
      rail.append(b);return b;
    }
    rail.append(node('h3','','工作区'));
    for(const [id,[label,ico,test]] of Object.entries(scopes)){
      const b=line(label,ico,rows.filter(test).length,scope===id&&!project&&!host,()=>chooseScope(id));
      b.dataset.scope=id;
    }
    rail.append(node('h3','','设备'));
    for(const [id,label] of hosts)if(id) {
      const b=line(label,id==='mac'||id==='mac-legacy'?'laptop':'server',null,host===id&&!project,()=>chooseScope('all','',id));
      const online=getHost(id)?.online;
      b.append(node('i',online?'mb-online':'mb-offline'));b.title=online?'在线':'离线';
    }
    if(projects.size>1)rail.append(node('h3','','协作项目'));
    let n=0;
    for(const [id,name] of projects) {
      if(!id||(!showProjects && n>=8 && id!==project))continue;
      const inProject=rows.filter(c=>c.location===id&&present(c));
      const b=line(inProject[0].project,'folder',inProject.length,id===project,()=>chooseScope('all',id));
      b.title=id.split('|').slice(1).join('|');
      b.classList.add('mb-dir');n++;
    }
    if(projects.size>9)rail.append(button(showProjects?'收起':'全部项目',showProjects?'chevron-up':'chevron-down',()=>{
      showProjects=!showProjects;renderRail(rows,hosts,projects)
    }));
    rail.scrollTop=offset;
  }
  function cover(column,id,name,items) {
    const count=items.length;
    column.append(avatar(id),node('h2','',name),node('span','mb-count',String(count)));
    if(id!=='task'){
      const join=button('加入 '+name+' 会话','plus',()=>pick(id),true);
      column.append(join);
    }
  }
  function card(c) {
    const wrap=node('article','mb-card');
    wrap.dataset.id=c.key;
    const primary=node('button','mb-main');
    primary.type='button';
    primary.onclick=()=>run(()=>detail(c));
    const headline=node('span','mb-headline');
    if(modeKey==='stage')headline.append(avatar(c.type));
    headline.append(node('span','mb-title',c.title));
    const group=node('span','mb-meta');
    if(c.host) {
      const name=node('span','mb-project',c.project);
      name.title=c.cwd;
      group.append(DualIcon('folder',13),name,node('span','mb-host',labelHost(c.host)));
    }else group.append(node('span','','独立任务'));
    const bottom=node('span','mb-bottom');
    const state=status(c);
    if(c.type==='agy'&&c.busy)primary.title='Antigravity 上报的运行状态';
    if(state==='未读'){wrap.classList.add('mb-unread');primary.title='有未读消息'}
    else if(state==='只读' && modeKey==='team'){wrap.classList.add('mb-locked');primary.title=c.record.resumeReason}
    else if(state)bottom.append(node('span','mb-flag'+(c.active||c.busy?' mb-alive':c.wait||c.unread?' mb-attention':''),state));
    if(modeKey==='team' && c.meta.stage && c.meta.stage!=='inbox')bottom.append(node('span','mb-tag mb-'+c.stage,stages[c.stage]));
    const count=routes.filter(r=>r.state!=='done'&&(r.id===c.key||r.to===c.key)).length;
    if(count)bottom.append(node('span','mb-links','关联 '+count));
    const time=node('time','',ago(c.time));
    if(modeKey==='team')group.append(time);else bottom.append(time);
    primary.append(headline,group);
    if(bottom.childNodes.length)primary.append(bottom);
    const arrow=button('打开任务详情','chevron-right',()=>detail(c),true);
    arrow.tabIndex=-1;
    wrap.append(primary,arrow);
    return wrap;
  }
  function draw(force=false) {
    if(board.hidden||dragging)return;
    merge();
    const rows=[...cards.values()].sort((a,b)=>(b.active||b.busy||false)-(a.active||a.busy||false)||b.time-a.time);
    const next=JSON.stringify([store.rev,live,rows.map(c=>[c.key,c.title,Math.floor(c.time/60000),status(c),c.stage,c.children]),[...faults],state.hosts.map(h=>h.online)]);
    if(!force && next===stamp)return;
    stamp=next;
    if(panel.open)refreshPicker?.();
    const teamMode=modeKey==='team';
    byTeam.setAttribute('aria-pressed',String(teamMode));
    byStage.setAttribute('aria-pressed',String(!teamMode));
    const hosts=new Map([['','全部设备']]),projects=new Map([['','全部项目']]);
    for(const c of rows) {
      if(!c.host)continue;
      hosts.set(c.host,labelHost(c.host));
      if(c.cwd&&present(c))projects.set(c.location,c.project+' · '+labelHost(c.host));
    }
    renderRail(rows,hosts,projects);
    const focused=projects.get(project)&&project?projects.get(project):host?hosts.get(host):scope!=='all'?scopes[scope][0]:'';
    scopeTitle.textContent=focused || '';
    board.classList.toggle('mb-team',teamMode);
    filter.replaceChildren(menu('全部设备','laptop',hosts,host,v=>{host=v;project='';draw(true)}),
      menu('全部项目','folder',projects,project,v=>{project=v;draw(true)}));
    notice.textContent=[...faults.values()].join('　');
    const query=search.value.trim().toLowerCase();
    const visible=rows.filter(c=>(query||scopes[scope][2](c)||(!teamMode&&scope==='all'&&c.meta.stage==='done'))&&(!host||host===c.host)&&(!project||project===c.location)&&
      (!query||[teams[c.type],c.title,c.cwd,c.meta.notes].join(' ').toLowerCase().includes(query)));
    summary.replaceChildren();
    const inProgress=visible.filter(scopes.live[2]).length;
    const pending=visible.filter(scopes.review[2]).length;
    if(query||scope!=='all'||project||host) {
      summary.append(button('清除筛选','x',()=>chooseScope('all')));
    } else {
      const busy=button('运行中 '+inProgress,'',()=>chooseScope('live'));
      busy.prepend(node('i','mb-online'));
      const review=button('待确认 '+pending,'',()=>chooseScope('review'));
      review.prepend(node('i','mb-idle'));
      summary.append(busy,review);
    }
    drawRoutes(visible);
    const scroll=new Map([...lanes.children].map(l=>[l.dataset.lane,$('.mb-stack',l).scrollTop]));
    sortables.forEach(s=>s.destroy());sortables=[];
    const columns=teamMode?teams:stages;
    const fragment=document.createDocumentFragment();
    for(const [id,name] of Object.entries(columns)) {
      const items=visible.filter(c=>(teamMode?c.type:c.stage)===id);
      if(teamMode && id==='task'&&!items.length)continue;
      if(!teamMode) {
        for(const item of items.filter(c=>c.meta.moved).sort((a,b)=>a.meta.moved-b.meta.moved)){
          items.splice(items.indexOf(item),1);
          const index=items.findIndex(c=>c.key===item.meta.before);
          items.splice(index===-1?items.length:index,0,item);
        }
      }
      const col=node('section','mb-lane mb-'+id);
      col.dataset.lane=id;
      const heading=node('div','mb-heading');
      if(teamMode)cover(heading,id,name,items);
      else heading.append(node('i','mb-dot'),node('h2','',name),node('span','mb-count',String(items.length)));
      const stack=node('div','mb-stack');
      if(!items.length){
        if(teamMode&&!query) {
          const target=button('加入会话','plus',()=>pick(id));
          target.classList.add('mb-target');stack.append(target);
        }else stack.append(node('div','mb-empty',query||host||project?'没有匹配的会话':'拖入任务'));
      }
      for(const item of items.slice(0,cut))stack.append(card(item));
      if(items.length>cut)stack.append(button('再显示 '+Math.min(24,items.length-cut)+' 条','chevron-down',()=>{cut+=24;draw(true)}));
      col.append(heading,stack);fragment.append(col);
      sortables.push(Sortable.create(stack,{
        group:'mio-board',animation:140,draggable:'.mb-card',sort:!teamMode,ghostClass:'mb-ghost',
        filter:'.mb-icon',preventOnFilter:false,forceFallback:true,fallbackTolerance:5,
        onMove:e=>!teamMode||e.to.closest('.mb-lane').dataset.lane!=='task',
        onStart(){dragging=true},
        onEnd(e) {
          dragging=false;
          const c=cards.get(e.item.dataset.id);
          const point=e.originalEvent;
          const hit=point&&document.elementFromPoint(point.clientX,point.clientY);
          const lane=(hit?.closest('.mb-lane')||e.to.closest('.mb-lane')).dataset.lane;
          const dest=cards.get(hit?.closest('.mb-card')?.dataset.id);
          if(teamMode) {
            draw(true);
            if(lane!==c.type&&lane!=='task')run(()=>handoff(c,lane,dest?.type===lane?dest:null));
            return;
          }
          const before=e.item.nextElementSibling?.dataset.id||null;
          if(e.from===e.to&&e.oldIndex===e.newIndex)return;
          update('move',{id:c.key,stage:lane,before}).catch(err=>{draw(true);say(err.message)});
        }
      }));
    }
    lanes.replaceChildren(fragment);
    lanes.style.setProperty('--mb-cols',lanes.childElementCount);
    for(const col of lanes.children)$('.mb-stack',col).scrollTop=scroll.get(col.dataset.lane)||0;
  }
    const routeNames={linked:'已关联',draft:'待发送',submitted:'已提交',accepted:'已接手',done:'已完成'};
  const draftLinks=new Map();
  function submitted(session,text) {
    const dest='codex:'+session.hostId+':'+getSessionConversationKey(session);
    const draft=draftLinks.get(dest);
    if(!draft||!text.includes(draft.text))return;
    draftLinks.delete(dest);
    run(()=>transition(draft.route,'submitted'));
  }
  function transition(route,state) {
    return update('transition',{id:route.id,to:route.to,version:route.version,state});
  }
  function present(c) {
    return !!(c.busy||c.active||c.wait||c.inUse||c.meta.pinned||
      (c.meta.stage&&c.meta.stage!=='done')||c.children?.length||
      routes.some(r=>r.state!=='done'&&(c.key===r.id||c.key===r.to)));
  }
  function pick(type='') {
    const {content,footer}=openPanel('加入会话',type||'task');
    const input=node('input','mb-field');
    input.type='search';input.placeholder='搜索设备、项目或标题';
    const tabs=node('div','mb-mode');
    const list=node('div','mb-results mb-pick');
    content.append(tabs,input,list);
    let size=6;
    function render() {
      const q=input.value.trim().toLowerCase();
      list.replaceChildren();
      const items=[...cards.values()].filter(c=>c.type!=='task'&&(!type||type===c.type)&&
        (!q||[c.title,c.cwd,labelHost(c.host),teams[c.type]].join(' ').toLowerCase().includes(q)))
        .sort((a,b)=>b.time-a.time);
      for(const c of items.slice(0,size)){
        const b=button(c.title,'',async()=>{
          await update('pin',{id:c.key,value:true});
          chooseScope('all');panel.close();say('会话已加入');
        });
        const label=node('span','');
        label.append(node('strong','',c.title),node('small','',labelHost(c.host)+' · '+c.project+' · '+ago(c.time)));
        b.replaceChildren(avatar(c.type),label,DualIcon(c.meta.pinned?'check':'plus'));
        list.append(b);
      }
      if(!items.length)list.append(node('p','mb-copy','没有匹配的会话'));
      if(items.length>size)list.append(button('查看更多','chevron-down',()=>{size+=12;render()}));
      for(const b of tabs.children)b.setAttribute('aria-pressed',String(b.dataset.provider===type));
    }
    for(const [key,name] of Object.entries({'':'全部',codex:'Codex',claude:'Claude',agy:'AGY'})){
      const b=button(name,'',()=>{type=key;size=6;render()});
      b.dataset.provider=key;tabs.append(b);
    }
    refreshPicker=render;input.oninput=()=>{size=6;render()};render();input.focus();
    footer.append(node('span','mb-copy','只在协作台显示，不启动模型。'));
  }
  function bird(){
    const el=node('span','mb-bird');
    el.ariaHidden='true';
    const image=node('img');
    image.src='/arts/dove.svg';image.alt='';
    el.append(image);
    return el;
  }
  function endpoint(c) {
    const el=button(c.title,'',()=>detail(c));
    el.classList.add('mb-end','mb-'+c.type);
    const words=node('span','');
    words.append(node('small','',[teams[c.type],labelHost(c.host),status(c)].filter(Boolean).join(' · ')),node('strong','',c.title));
    el.replaceChildren(avatar(c.type),words);
    el.dataset.id=c.key;
    return el;
  }
  function routeDetail(r,a,b) {
    const {content,footer}=openPanel('会话连线');
    const steps=node('div','mb-steps');
    for(const [key,name] of Object.entries(routeNames)){
      if(steps.children.length)steps.append(DualIcon('chevron-right',12));
      steps.append(node(key===r.state?'b':'span','',name));
    }
    content.append(endpoint(a),steps,endpoint(b));
    const detailText={
      linked:'仅连接了两段对话，未传递消息。',draft:'交接草稿尚未确认发送。外部终端发送后，可在这里标记接手。',
      submitted:'Mio 已接收提交或排队请求。确认接手后可更新状态。',
      accepted:'已手动确认接手。需要对方回传时，可以发起反向交接。',
      done:'这次交接已完成，原对话仍可继续。'
    };
    content.append(node('p','mb-copy',detailText[r.state]));
    if(a.type!=='task')content.append(button('从 '+teams[b.type]+' 交回','arrow-left',()=>handoff(b,a.type,a)));
    if(r.state==='linked'||r.state==='draft')content.append(button('准备交接草稿','square-pen',()=>handoff(a,b.type,b)));
    footer.append(button('解除关联','x',async()=>{await update('unlink',{id:r.id,to:r.to});panel.close()}),node('span','mb-fill'));
    if(r.state!=='done'){
      const state=r.state==='accepted'?'done':'accepted';
      const b=button(state==='done'?'标记完成':'确认接手','check',async()=>{await transition(r,state);panel.close()});
      b.classList.add('mb-primary');footer.append(b);
    }
  }
  const seen=new Set();
  function drawRoutes(visible) {
    const keys=new Set(visible.map(c=>c.key));
    flight.replaceChildren();
    if(modeKey!=='team'||search.value.trim())return;
    const edges=routes.filter(r=>(r.state!=='done'||scope==='links')&&(keys.has(r.id)||keys.has(r.to)))
      .sort((a,b)=>b.time-a.time);
    const parents=visible.filter(c=>c.children?.length);
    const section=node('div','mb-flight-head');
    section.append(node('h2','','交接动态'),node('small','',edges.length+parents.length));
    flight.append(section);
    function line(a,b,label,action,animate=false) {
      const row=node('div','mb-flight-row');
      const path=button(label,'',action);
      path.classList.add('mb-path');
      path.replaceChildren(node('span','mb-wire'),node('span','mb-stamp',label),DualIcon('chevron-right',15));
      if(animate&&!matchMedia('(prefers-reduced-motion: reduce)').matches){
        const messenger=bird();
        messenger.addEventListener('animationend',()=>messenger.remove());
        path.append(messenger);
      }
      row.append(endpoint(a),path,b);
      function highlight(on) {
        for(const card of lanes.querySelectorAll('.mb-card')) {
          if(card.dataset.id===a.key||card.dataset.id===b.dataset.id)card.classList.toggle('mb-related',on);
        }
      }
      row.onpointerenter=()=>highlight(true);
      row.onpointerleave=()=>highlight(false);
      row.onfocusin=()=>highlight(true);
      row.onfocusout=()=>highlight(false);
      flight.append(row);
    }
    for(const r of edges) {
      const a=cards.get(r.id),b=cards.get(r.to);
      if(!a||!b){
        flight.append(node('p','mb-copy','关联的会话暂未接入 · '+routeNames[r.state]));continue;
      }
      const label=r.state==='submitted'&&b.wait?'等待确认':r.state==='submitted'&&b.busy?'目标运行中':routeNames[r.state];
      line(a,endpoint(b),label,()=>routeDetail(r,a,b),
        ['submitted','accepted'].includes(r.state)&&!seen.has(r.version)&&Date.now()-r.time<30000);
      seen.add(r.version);
    }
    for(const c of parents) {
      const people=node('div','mb-assist');
      people.append(avatar(c.type),node('span','',c.children.slice(0,3).map(x=>x.name||'协作助手').join('、')+(c.children.length>3?' 等 '+c.children.length+' 位':'')));
      line(c,people,'并行处理中',()=>detail(c));
    }
    if(!edges.length&&!parents.length){
      const empty=node('div','mb-no-route');
      empty.append(bird(),node('strong','','拖动一段对话，交给另一位助手'),node('span','','选好接手的会话后，可以先关联，或检查草稿再发送。'));
      flight.replaceChildren(empty);
    }
  }

  function openPanel(title,type='task') {
    closeTerminalView();
    const top=node('div','mb-panel-head');
    const content=node('div','mb-detail');
    const footer=node('div','mb-actions');
    top.append(avatar(type),node('strong','',title),button('关闭','x',()=>panel.close(),true));
    refreshPicker=null;
    panel.classList.remove('mb-wide');
    panel.replaceChildren(top,content,node('div','mb-feedback'),footer);
    if(!panel.open)panel.showModal();
    content.scrollTop=0;
    return {content,footer};
  }
  function newTask() {
    const {content,footer}=openPanel('新任务');
    const title=node('input','mb-field');
    title.placeholder='要完成什么？';title.maxLength=120;
    const notes=node('textarea','mb-field');
    notes.placeholder='备注或验收要求（可选）';notes.maxLength=2000;
    content.append(title,notes,node('p','mb-copy','先放入收件箱。创建任务不启动模型。'));
    const save=button('创建任务','plus',async()=>{
      if(!title.value.trim())return title.focus();
      save.disabled=true;
      try {
        const id=await update('create',{title:title.value,notes:notes.value});
        project=host=search.value='';scope='all';
        switchMode('stage');
        await detail(cards.get(id));
      }finally{save.disabled=false}
    });
    save.classList.add('mb-primary');
    footer.append(save);title.focus();
    title.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)save.click()};
  }
  async function recent(c) {
    if(c.type==='task')return [];
    if(c.type==='codex') {
      const s=c.session;
      const conversation=getTranscriptForSession(s).filter(r=>['user','agent','assistant'].includes(r.speaker)&&r.text);
      if(conversation.length)return conversation.slice(-4).map(r=>({role:r.speaker,text:MioMessage.visible(String(r.text),r.speaker)}));
      return [{role:'user',text:MioMessage.visible(c.group.latestUserMessage||'','user')},{role:'assistant',text:c.group.latestAgentMessage}].filter(m=>m.text);
    }
    const result=await api('detail?'+new URLSearchParams({provider:c.type,id:c.record.id,host:c.host}));
    return result.messages?.length?result.messages:[{role:'assistant',text:result.summary}];
  }
  function newNote(c) {
    const input=node('textarea','mb-field');
    input.maxLength=2000;
    input.placeholder='写下进度、下一步或要交接的内容';
    input.value=c.meta.notes||'';
    const save=button('保存备注','check',async()=>{
      await update('note',{id:c.key,notes:input.value,previous:c.meta.notes||''});
      c.meta=store.cards[c.key];save.disabled=true;say('备注已同步');
    });
    save.disabled=true;
    input.oninput=()=>save.disabled=input.value===(c.meta.notes||'');
    const wrap=node('section','mb-note');
    const row=node('div','mb-row');
    row.append(node('b','','共享备注'),save);
    wrap.append(row,input);return wrap;
  }
  async function detail(c) {
    const {content,footer}=openPanel(teams[c.type],c.type);
    const statusRow=node('div','mb-row');
    statusRow.append(node('span','mb-copy',[labelHost(c.host),short(c.cwd,110),status(c)].filter(Boolean).join(' · ')),
      menu('进度','',new Map(Object.entries(stages)),c.stage,async value=>{
        await update('move',{id:c.key,stage:value});await detail(cards.get(c.key));
      }));
    content.append(node('h2','',c.title),statusRow);
    if(c.record?.resumeReason&&!c.active)content.append(node('div','mb-reason',c.record.resumeReason));
    const native=c.session && c.host==='mac' && c.group.sessions.find(s=>['vscode','rollout','cli'].includes(s.source) && /^[\da-f-]{36}$/i.test(s.sessionId));
    if(native && !remote) {
      const row=node('div','mb-origin');
      const open=node('a','','在原生 Codex 打开');
      open.href='codex://threads/'+native.sessionId;
      row.append(open,node('small','','在这里继续会使用 Mio 网关，原生登录不变。'));
      content.append(row);
    }
    const history=node('div','mb-recent');
    if(c.type!=='task')history.textContent='读取最近消息…';
    content.append(history,newNote(c));
    const links=(c.meta.links||[]).map(key=>cards.get(key)).filter(Boolean);
    if(links.length)content.append(node('b','','关联会话'));
    for(const target of links) {
      const row=node('div','mb-row');
      row.append(button(teams[target.type]+' · '+short(target.title,34),'arrow-right',()=>detail(target)),button('取消关联','x',async()=>{
        await update('unlink',{id:c.key,to:target.key});await detail(cards.get(c.key));
      },true));
      content.append(row);
    }
    if(c.children?.length)content.append(node('div','mb-copy','正在协作 · '+c.children.map(x=>x.name).join('、')));
    if(c.type==='task')footer.append(button('删除任务','trash-2',async()=>{
      if(confirm('删除这条任务和备注？关联的原对话会保留。')){await update('delete',{id:c.key});panel.close()}
    }));
    if(c.session||c.record) {
      const pin=button(c.meta.pinned?'取消固定':'固定到协作台','bookmark',async()=>{
        await update('pin',{id:c.key,value:!c.meta.pinned});
        panel.close();chooseScope('all');
      });
      content.insertBefore(pin,history);
    }
    footer.append(node('span','mb-fill'));
    const transfer=button('交接给…','share-2',()=>handoff(cards.get(c.key)));
    footer.append(transfer);
    if(c.session||c.active||c.record?.canResume) {
      const resume=button(c.active?'返回终端':c.session?'继续对话':'原终端续作',c.session?'message-square':'square-terminal',()=>resumeCard(c));
      resume.classList.add('mb-primary');footer.append(resume);
    }else transfer.classList.add('mb-primary');
    const rows=await recent(c);
    history.replaceChildren();
    for(const row of rows.slice(-3)) {
      const line=node('div','mb-snippet');
      const body=node('div','markdown-body');
      const message=String(row.text||'').replace(/(?:sk-|dual-api-|Bearer\s+)[\w.+/=-]{10,}/ig,'[已隐藏]');
      RemoteCodexMarkdownRenderer.render(body,message.slice(0,800)+(message.length>800?'…':''));
      for(const img of body.querySelectorAll('img'))img.replaceWith(img.alt||'图片');
      for(const a of body.querySelectorAll('a'))if(!/^https?:/i.test(a.getAttribute('href')||''))a.replaceWith(a.textContent);
      line.append(node('strong','',row.role==='user'?'我':teams[c.type]),body);
      history.append(line);
    }
    if(!rows.length&&c.session)history.textContent='进入原对话查看完整记录。';
    history.querySelector('.mb-snippet:last-child')?.scrollIntoView({block:'nearest'});
  }
  async function handoff(c,toType,preferred) {
    const {content,footer}=openPanel('交接任务',c.type);
    content.append(node('h2','',c.title));
    const choices=()=>[...cards.values()].filter(item=>item!==c && item.key!==c.key && item.type!=='task');

    const provider=node('div','mb-mode');
    const match=node('input','mb-field');
    match.type='search';match.placeholder='选择已有对话 · 可搜索项目或标题';
    const results=node('div','mb-results');
    const draft=node('textarea','mb-field mb-draft');
    draft.maxLength=2400;
    draft.placeholder='写给接手助手的任务和要点';
    const note=node('p','mb-copy','只准备草稿，不自动发送。请检查内容和目标设备上的项目路径。');
    content.append(provider,match,results,node('b','','交接草稿'),draft,note);
    let selected;
    const link=button('仅关联','share-2',async()=>{
      if(routes.some(r=>[r.id,r.to].includes(c.key)&&[r.id,r.to].includes(selected.key)&&r.state!=='done'))return say('这两段对话已关联。');
      await update('link',{id:c.key,to:selected.key});
      panel.close();chooseScope('all');switchMode('team');
    });
    const next=button('选择对话','arrow-right',async()=>{
      const dest=selected;
      if(!dest||!draft.value.trim())return;
      next.disabled=true;
      try {
        if(!dest.session)await copyTextToClipboard(draft.value);
        await update('link',{id:c.key,to:dest.key,draft:true});
        const route=store.routes.find(r=>r.id===c.key&&r.to===dest.key);
        if(dest.session)draftLinks.set(dest.key,{route,text:draft.value});
        await resumeCard(dest,draft.value);
      }finally{next.disabled=false}
    });
    next.classList.add('mb-primary');
    footer.append(button('返回','arrow-left',()=>detail(c)),node('span','mb-fill'),
      button('复制草稿','copy',async()=>{await copyTextToClipboard(draft.value);say('已复制')}),link,next);
    const ok=()=>{
      link.disabled=!selected;
      next.disabled=!selected||!draft.value.trim()||!(selected.session||selected.active||selected.record?.canResume);
    };
    function render() {
      selected=null;ok();
      next.ariaLabel=next.title=next.textContent='选择对话';
      results.replaceChildren();
      const q=match.value.toLowerCase();
      const sorted=choices().sort((a,b)=>Number(b.key===preferred?.key)-Number(a.key===preferred?.key)||Number(present(b))-Number(present(a))||Number(b.location===c.location)-Number(a.location===c.location)||b.time-a.time);
      for(const row of sorted) {
        if(results.childElementCount>=8)break;
        if((toType&&row.type!==toType)||![row.title,row.cwd,teams[row.type]].join(' ').toLowerCase().includes(q))continue;
        const b=button(row.title,'',()=>{
          selected=row;
          for(const el of results.children)el.setAttribute('aria-pressed',String(el===b));
          next.ariaLabel=next.title=next.textContent=selected.session?'带入原对话':'复制并打开终端';
          note.textContent=!selected.session&&!selected.active&&!selected.record?.canResume?'这段对话可关联，需在原应用中粘贴草稿。':selected.session?'草稿将追加到输入框，确认后再发送。':'草稿会复制到剪贴板，由你在目标终端粘贴发送。';
          ok();
        });
        const label=node('span','');
        label.append(node('strong','',row.title),node('small','',labelHost(row.host)+' · '+row.project));
        b.replaceChildren(avatar(row.type),label);
        results.append(b);
        if(preferred?.key===row.key)b.click();
      }
      if(!results.children.length)results.append(node('span','mb-copy','没有可续作的会话。可复制草稿，到目标应用中继续。'));
      for(const b of provider.children)b.setAttribute('aria-pressed',String(b.dataset.provider===toType));
    }
    toType=toType||'';
    for(const [k,name] of Object.entries({'':'全部',codex:'Codex',claude:'Claude',agy:'AGY'})) {
      const b=button(name,'',()=>{toType=k;render()});
      b.dataset.provider=k;provider.append(b);
    }
    refreshPicker=()=>{if(!selected)render()};
    match.oninput=render;draft.oninput=ok;
    render();preferred=null;
    const recentMessages=await recent(c);
    const excerpt=recentMessages.findLast(r=>r.role!=='user')?.text;
    if(!draft.value)draft.value=['任务 · '+c.title,c.cwd?'原项目 · '+c.cwd:'',
      c.meta.notes?'备注 · '+c.meta.notes.slice(0,1300):'',
      excerpt?'上次进展（仅供参考）\n'+short(excerpt,560):''].filter(Boolean).join('\n\n').slice(0,2200);
    ok();
  }
  async function resumeCard(c,text='') {
    if(!c.session)return terminal(c,text);
    const key=getSessionKey(c.session);
    await selectSession(c.session,{trusted:true});
    if (getSessionKey(getSelectedSession())!==key) return;
    panel.close();hide();
    const input=$('#input-text');
    if (text) {
      const draft=getComposerDraftForSessionKey(key);
      draft.text=[draft.text,text].filter(Boolean).join('\n\n');
      draft.selectionStart=draft.selectionEnd=draft.text.length;
      setComposerDraftForSessionKey(key,draft);
      if(getMountedComposerSessionKey()===key)applyMountedComposerDraft(key,draft);
      input.dispatchEvent(new Event('input',{bubbles:true}));
      say('交接内容已放入草稿，尚未发送');
    }
    input.focus({preventScroll:true});
  }

  let assets;
  function terminalAssets() {
    assets ||= Promise.all(['xterm','addon-fit'].map(file=>new Promise((resolve,reject)=>{
      const script=node('script');
      script.src='/vendor/xterm/'+file+'.js';
      script.onload=resolve;script.onerror=()=>reject(Error('终端组件未加载'));
      document.head.append(script);
    })));
    return assets;
  }
  function closeTerminalView() {
    if(!activeTerminal)return;
    const {stream,resize,term}=activeTerminal;
    stream.close();resize.disconnect();term.dispose();
    activeTerminal=null;
  }
  panel.addEventListener('close',closeTerminalView);
  async function terminal(c,text) {
    await terminalAssets();
    const {content,footer}=openPanel(c.title,c.type);
    panel.classList.add('mb-wide');
    const box=node('div','mb-pty');
    content.append(box);
    const term=new Terminal({fontSize:14,fontFamily:'Menlo, Consolas, monospace',cursorBlink:true,
      theme:{background:'#18191e',foreground:'#f5f3fd',cursor:'#c1a6ff'}});
    const fit=new FitAddon.FitAddon();
    term.loadAddon(fit);term.open(box);fit.fit();
    const info=node('span','mb-copy','正在连接原会话…');
    footer.append(info,node('span','mb-fill'),button('收起','chevron-down',()=>panel.close()));
    const id=c.key;
    const dimensions=()=>({cols:term.cols,rows:term.rows,id});
    try {await api('start',dimensions())}
    catch(e){term.dispose();box.remove();info.textContent=e.message;return}
    if(!box.isConnected||!panel.open){term.dispose();return}
    const stop=button('结束终端','square-terminal',async()=>{
      if(confirm('结束此终端会中断正在执行的任务。确认结束？'))await api('stop',{id});
    });
    footer.prepend(stop);
    const stream=new EventSource('/api/mio-board/output?'+new URLSearchParams({id}));
    const resize=new ResizeObserver(()=>fit.fit());
    activeTerminal={stream,resize,term};
    resize.observe(box);
    term.onResize(()=>run(()=>api('resize',dimensions())));
    let writing=Promise.resolve();
    term.onData(input=>{
      writing=writing.then(()=>api('type',{id,input})).catch(e=>say(e.message));
    });
    stream.onmessage=e=>{
      const chunk=JSON.parse(e.data);
      if(chunk.reset) {
        term.reset();
        info.textContent=text?'请粘贴交接草稿，检查后发送':'收起窗口后，原终端仍保持连接';
        run(()=>api('resize',dimensions()));
      }
      if(chunk.data)term.write(chunk.data);
      if(chunk.closed){stream.close();info.textContent='终端已结束';stop.remove();term.options.disableStdin=true;sync(true)}
    };
    stream.onerror=()=>{info.textContent='连接中断，请收起后重新连接';stream.close()};
    term.focus();sync();
  }

  async function sync(force=false) {
    if(syncing||board.hidden)return;
    syncing=true;
    try {
      const tasks=await api('board?rev='+store.rev);
      if(tasks.rev>store.rev)store=tasks;
      live=tasks.live;
      native=new Map(tasks.native.map(row=>[row.id,row]));
      draw(force);
      const now=Date.now();
      const ids=state.hosts.filter(h=>h.hostId!=='mac-legacy'&&h.online).map(h=>h.hostId);
      if(!ids.includes('mac'))ids.unshift('mac');
      await Promise.all(ids.map(async id=>{
        if(!force && now-(last.get(id)||0)<60000)return;
        last.set(id,now);
        try {
          const items=await api('inventory?'+new URLSearchParams({host:id,refresh:force?'1':'0'}));
          other.set(id,items);faults.delete(id);
        }catch(e){faults.set(id,labelHost(id)+' · '+e.message)}
        draw();
      }));
    }catch(e){say(e.message)}finally{syncing=false}
  }
  const last=new Map();
  function hide() {
    if(board.hidden)return;
    board.hidden=true;
    root.classList.remove('mb-open');
    trigger.removeAttribute('aria-current');
    if(location.hash==='#board')window.history.replaceState(null,'',location.pathname+location.search);
    clearInterval(timer);
    if(panel.open)panel.close();
    window.dispatchEvent(new Event('resize'));
  }
  function show() {
    if(!board.hidden)return;
    if(root.classList.contains('mp-open'))$('.mp-head > button')?.click();
    board.hidden=false;root.classList.add('mb-open');
    trigger.setAttribute('aria-current','page');
    if(location.hash!=='#board')window.history.replaceState(null,'',location.pathname+location.search+'#board');
    draw(true);sync();
    timer=setInterval(()=>{if(!document.hidden)sync()},4500);
  }
  window.addEventListener('hashchange',()=>location.hash==='#board'?show():hide());
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)sync()});
  $('#toggle-new-session-button').addEventListener('click',hide,true);

  const inline=button('协作看板','panels-top-left',show,true);
  inline.id='mb-shortcut';
  $('.main .detail-actions').prepend(inline);
  $('#dual-search-toggle').addEventListener('click',e=>{
    if(board.hidden)return;
    e.stopImmediatePropagation();search.focus();
  },true);
  if(remote) {
    root.classList.add('mb-remote');
    document.addEventListener('click',e=>{
      if(e.target.closest('a[href^="http://127.0.0.1:19420/"]')){e.preventDefault();e.stopImmediatePropagation();show()}
    },true);
  }
  if(location.hash==='#board')show();
  panel.addEventListener('click',e=>{if(e.target===panel && e.clientX<panel.getBoundingClientRect().left)panel.close()});
  let frame;
  function changed() {
    if(board.hidden||frame)return;
    frame=requestAnimationFrame(()=>{frame=0;draw()});
  }
  return {hide,show,changed,submitted};
})();
