// Files is a view of the current work, not a second file store.
window.MioFiles = (() => {
  const actions = () => window.MioFileActions;
  const request = (params, signal) => actions().request(params, signal);
  const kinds = {document:'文档',image:'图片',table:'表格',slides:'演示文稿',media:'音视频',archive:'压缩包',code:'代码',data:'数据',other:'其他'};
  // Each verb closes a sentence: who, when, what.
  const verbs = {create:'新建',edit:'修改',save:'修改',remove:'删除',attach:'附上',link:'在答复里给出',read:'读过',handoff:'交给',delivered:'交给',return:'交回给',preview:'打开过',quote:'引用过',receive:'在 Mio 中接收'};
  const icons = {archive:'archive',media:'circle-play',data:'layers'};
  const drafts = new Map();
  let ui, view, browsing, version, actor, listRequest, timer;
  const roomy=matchMedia('(min-width:761px)');
  const split=()=>roomy.matches&&document.documentElement.classList.contains('mp-wide');
  let listBeside=true;
  // The pool holds what you follow and what the work produced. The other view
  // is every file the work touched, and a search always looks through that.
  let pool = true, pick = '', scope = 'project', hidden = false, modified = false;
  let rows = [], next, place, shown = '';
  const uses = new Set(), expanded = new Set(), scrolls = new Map();
  const pooled = () => pool && !hidden && !ui.input.value.trim();
  function el(tag,cls='',text) {
    const n=document.createElement(tag);
    n.className=cls;
    if(text!==undefined)n.textContent=text;
    return n;
  }
  function button(title,icon,run,show=!icon) {
    const b=el('button','mf-btn');
    b.type='button';
    b.title=b.ariaLabel=title;
    if(icon)b.append(DualIcon(icon,15));
    if(show)b.append(title);
    b.onclick=()=>run(b);
    return b;
  }
  function message(text) {
    if(!ui||ui.panel.hidden){if(text)reportError(new Error(text));return}
    ui.notice.textContent=text;
    ui.notice.hidden=!text;
  }
  function fail(error) {
    if(error.name!=='AbortError')message(error.message||String(error));
  }
  // Use conversation titles only in the owner's UI, never in the file data
  // returned to another agent. Keep the recorded identity for past sessions.
  function participant(person) {
    const x=MioTalk.entry(person.id)||MioTalk.savedPeer(person.id);
    return x&&(x.kind==='chat'||x.kind==='managed'||x.pinned)?x:{...person,alias:person.name,pinned:!!person.avatar};
  }
  function face(person,size=18) {
    const x=participant(person),p=MioTalk.face(x,size);
    p.title=MioTalk.callName(x);
    return p;
  }
  const who = p => p ? MioTalk.callName(participant(p)) : '你';
  const transfer = e => e && ['handoff','delivered','return'].includes(e.act);
  const quoteTo = e => e.act==='quote'&&e.target;
  function summary(e) {
    if(!e)return '';
    return who(e.actor)+' '+ago(e.at)+(quoteTo(e)?'引用到'+who(e.target):verbs[e.act]+(transfer(e)?who(e.target):''));
  }
  // In a list, whom it went to repeats on every line. The open file tells that.
  const brief = e => e ? who(e.actor)+' '+ago(e.at)+(transfer(e)?'交出':verbs[e.act]) : '';
  function bytes(n) {
    if(!Number.isFinite(n))return '';
    if(n<1024)return n+' B';
    const kb=n/1024, mb=kb/1024;
    return kb<1000?Math.round(kb)+' KB':mb.toFixed(mb<10?1:0)+' MB';
  }
  // The ledger keeps every step. Read back, a handover is one line that says
  // how far it got, a run of edits is one line, and merely opening is none.
  function story(events) {
    const steps=[], same=(a,b)=>a?.id===b?.id;
    for(let i=events.length-1;i>=0;i--) {
      const e=events[i];
      if(e.act==='preview')continue;
      const last=steps.at(-1);
      // The worker and the caller can each cite the file around one return.
      // Keep the transfer and its timestamps together, never cross a revision.
      if(last&&e.stamp&&last.stamp===e.stamp&&e.at-last.at<60000) {
        if(e.act==='return'&&last.act==='link'&&last.times===1&&same(last.actor,e.actor)) {
          steps.pop();
          steps.push({...e,times:1,quoted:last.at});continue;
        }
        if(e.act==='link'&&last.act==='return'&&!last.reported&&same(last.target,e.actor)) {
          last.reported=e.at;continue;
        }
      }
      if(e.act==='read') {
        // A later handoff can still be queued when an earlier delivery is read.
        const pass=steps.findLast(s=>(s.arrived||s.act==='delivered'||s.act==='return')&&same(s.target,e.actor));
        if(pass){pass.read=e.at;pass.outdated=e.stale;continue}
      }
      if(e.act==='delivered') {
        const pass=steps.findLast(s=>s.act==='handoff'&&!s.arrived&&same(s.actor,e.actor)&&same(s.target,e.target));
        if(pass){pass.arrived=e.at;continue}
      }
      if(last&&!transfer(e)&&verbs[last.act]===verbs[e.act]&&same(last.actor,e.actor)&&same(last.target,e.target)) {
        last.times++;last.at=e.at;continue;
      }
      steps.push({...e,times:1});
    }
    return steps.reverse();
  }
  function ago(at) {
    if(!at)return '';
    const minutes=Math.floor((Date.now()-at)/60000);
    if(minutes<1)return '刚刚';
    if(minutes<60)return minutes+' 分钟前';
    if(minutes<1440)return Math.floor(minutes/60)+' 小时前';
    return day(at);
  }
  function day(at) {
    const time=new Date(at), now=new Date();
    if(now.toDateString()===time.toDateString())return '今天';
    now.setDate(now.getDate()-1);
    if(now.toDateString()===time.toDateString())return '昨天';
    return time.toLocaleDateString('zh-CN',{month:'short',day:'numeric',year:time.getFullYear()===new Date().getFullYear()?undefined:'numeric'});
  }
  function popup(anchor) {
    const box=el('div','mf-menu');
    box.popover='auto';
    ui.panel.append(box);
    box.ontoggle=()=>{if(!box.matches(':popover-open'))box.remove()};
    box.showPopover({source:anchor});
    const rect=anchor.getBoundingClientRect();
    box.style.right=Math.max(8,innerWidth-rect.right)+'px';
    if(rect.bottom>innerHeight/2)box.style.bottom=innerHeight-rect.top+5+'px';
    else box.style.top=rect.bottom+5+'px';
    return box;
  }
  function settings(anchor) {
    const menu=popup(anchor);
    function option(label,selected,run) {
      menu.append(button(label,selected?'check':'circle',()=>{
        menu.hidePopover();run();filter();
      },true));
    }
    // The pool keeps one order, so opening a file never moves it.
    if(!pooled()) {
      option('最近使用',!modified,()=>modified=false);
      option('按修改时间',modified,()=>modified=true);
      menu.append(el('hr'));
    }
    option('已隐藏的文件',hidden,()=>hidden=!hidden);
  }
  function turn(on) {
    pool=on;
    hidden=false;
    if(on)ui.input.value='';
    filter();
  }
  // Following is yours alone. It never shares the file with the project.
  function follow(row) {
    const b=button(row.pinned?'取消关注':'关注','bookmark',async()=>{
      if(b.ariaBusy)return;
      b.ariaBusy='true';
      const inBar=ui.flow.contains(b);
      try {
        const {item}=await request({op:'pin',id:row.id,value:!row.pinned});
        if(view?.row?.id===item.id) {
          updateBar(view,item);
          if(inBar)ui.flow.querySelector('.mf-follow')?.focus();
        }
        if(!ui.library.hidden)load();
      }catch(e){fail(e)}
      finally{b.ariaBusy=null}
    });
    b.classList.add('mf-follow');
    b.ariaLabel='关注 '+row.name;
    b.ariaPressed=String(row.pinned);
    return b;
  }
  function editLabel(row,box) {
    const form=el('form','mf-label'), title=el('input'), use=el('input');
    for(const [input,name,value,max,placeholder] of [[title,'标题',row.label,48,row.name],[use,'用途',row.use,24,'如：复习资料']]) {
      input.value=value;input.maxLength=max;input.placeholder=placeholder;
      const label=el('label','',name);
      label.append(input);form.append(label);
    }
    const buttons=el('div','mf-buttons'), save=el('button','mf-btn mf-accent','保存');
    buttons.append(button('取消',null,()=>box.hidePopover()),save);
    form.append(buttons);box.replaceChildren(form);title.focus();
    form.onsubmit=event=>{
      event.preventDefault();
      mutate(row,{op:'label',label:title.value.trim(),use:use.value.trim()},box,save);
    };
  }
  async function mutate(row,op,box,b) {
    b.disabled=true;
    try {
      const {item}=await request({...op,id:row.id});
      if(box.isConnected)box.hidePopover();
      if(view?.row?.id===item.id)updateBar(view,item);
      if(!ui.library.hidden)load();
    } catch(e) {
      b.disabled=false;
      const hint=box.querySelector('.mf-error')||el('p','mf-error');
      hint.textContent=e.message;box.append(hint);
    }
  }
  function options(row,anchor) {
    const menu=popup(anchor);
    function toggle(text,icon,op,value,extra={}) {
      const b=button(text,icon,b=>mutate(row,{op,value,...extra},menu,b),true);
      menu.append(b);
      return b;
    }
    if(!anchor.closest('.mf-filebar')&&actions().destination(row))menu.append(button('引用','text-quote',()=>{
      menu.hidePopover();actions().place(row);
    },true));
    menu.append(button('标题与用途','pencil-line',()=>editLabel(row,menu),true));
    if(row.host==='mac') {
      if(view?.row?.id===row.id&&view.item.type==='image'){
        const image=ui.area.querySelector('.mp-original');
        if(image)menu.append(button('设为背景','sun',()=>{
          menu.hidePopover();
          MioAppearance.importBackground(image).catch(fail);
        },true));
      }
      const same=actions().session(row);
      const share=toggle(row.shared?'取消项目共享':'与本项目共享记录','users','share',!row.shared,{actor:actions().active()});
      share.disabled=!same;
      share.title=same?'':'请先打开这个项目的对话';
      menu.append(button(actions().externalLabel(row),'folder-open',()=>{
        menu.hidePopover();external(row);
      },true));
    }
    menu.append(el('hr'));
    toggle(row.hidden?'取消隐藏':'从列表隐藏',row.hidden?'eye':'archive','hide',!row.hidden);
  }
  async function external(row) {
    try { await actions().external(row); } catch(e) {fail(e)}
  }
  function fileLine(row,peers) {
    const line=el('div','mf-line');
    line.dataset.id=row.id;
    if(row.id===view?.item.ledgerId)line.setAttribute('aria-current','true');
    const caption=peers.length>1?MioPreview.distinctPath(row.path,peers):row.name;
    const pick=button(row.label||caption,null,()=>open(row),false);
    pick.classList.add('mf-pick');
    pick.title=row.path;
    if(row.host==='mac'&&!row.missing){
      pick.draggable=true;
      pick.ondragstart=e=>actions().drag(e,row);
    }
    const text=el('span','mf-text'),name=el('span','mf-filename');
    name.append(MioPreview.nameParts(row.label||row.name));
    if(row.label)name.append(el('small','',row.name));
    if(drafts.has(row.id))name.append(el('small','mf-unsaved','未保存'));
    const last=path=>path?.split('/').filter(Boolean).pop();
    const facts=row.missing?['文件不在原处']:pooled()?[ago(row.mtime||row.last),bytes(row.size)]:
      [modified&&row.mtime?ago(row.mtime)+'修改':brief(row.work||row.latest)];
    if(ui.only.value==='all')facts.push(...(row.host==='mac'?[]:[row.host]),last(row.cwd));
    if(caption!==row.name)facts.unshift(caption.slice(0,caption.lastIndexOf('/'))||'/');
    text.append(name,el('span','mf-meta',facts.filter(Boolean).join(' · ')));
    pick.append(icons[row.kind]?DualIcon(icons[row.kind],17):MioPreview.glyph(row.path,17),text);
    line.append(pick,follow(row),button('更多操作 · '+row.name,'ellipsis',anchor=>options(row,anchor)));
    return line;
  }
  function blank() {
    const box=el('div','mf-file-empty');
    if(!pooled()) {
      box.append(el('p','',hidden&&!ui.input.value.trim()&&!pick?'没有隐藏的文件':ui.input.value.trim()||pick||ui.only.value!=='all'?
        '没有符合条件的文件':'还没有文件'));
      return box;
    }
    const here={project:'这个项目',actor:'这段对话',all:'这里'}[ui.only.value];
    box.append(el('p','',pick?'没有这类文件':here+'还没有结果文件'));
    box.append(button('查看全部记录',null,()=>turn(false)));
    return box;
  }
  function renderRows(reset) {
    const results=ui.results, scroll=results.scrollTop, clean=pooled();
    const fresh=reset||!results.childElementCount;
    // A refresh replaces the lines. Leave the keyboard where it was.
    const focused=document.activeElement, held=results.contains(focused)&&focused.closest('.mf-line');
    const slot=held?[...held.children].indexOf(focused):-1;
    const chosen=results.querySelector('.mf-line[aria-current]')?.dataset.id;
    const fold=focused?.parentElement?.classList.contains('mf-fold')&&focused.parentElement.dataset.key;
    const more=focused?.classList.contains('mf-more')&&results.contains(focused);
    const names=new Map();
    for(const row of rows) {
      if(!names.has(row.name))names.set(row.name,[]);
      names.get(row.name).push(row.path);
    }
    const line=row=>fileLine(row,names.get(row.name));
    const groups=new Map();
    function add(title,row) {
      if(!groups.has(title))groups.set(title,[]);
      groups.get(title).push(row);
    }
    for(const row of rows) {
      const date=modified?row.mtime:row.last;
      // The list arrives with followed files first.
      add(hidden?'已隐藏':row.pinned?'关注':clean?'结果文件':date?day(date):'其他',row);
    }
    const body=document.createDocumentFragment();
    // Nothing collected leaves nothing to search or narrow down.
    ui.top.hidden=clean&&!pick&&!rows.length;
    if(!rows.length)body.append(blank());
    for(const [title,items] of groups) {
      const bundles=new Map();
      body.append(el('h3','',title));
      for(const row of items) {
        if(clean||pick||ui.input.value.trim()||row.pinned||row.kind!=='code'||!['edit','create','remove'].includes((row.work||row.latest)?.act)) {
          body.append(line(row));continue;
        }
        const key=[title,row.host,row.cwd].join('/');
        if(!bundles.has(key)) {
          const group=el('details','mf-fold');
          group.dataset.key=key;
          group.open=expanded.has(key);
          group.append(el('summary'));
          bundles.set(key,{group,items:[]});body.append(group);
        }
        bundles.get(key).items.push(row);
      }
      for(const [key,{group,items}] of bundles) {
        if(items.length===1){group.replaceWith(line(items[0]));continue}
        const project=items[0].cwd;
        if(items.some(row=>row.id===held?.dataset.id||row.id===chosen))group.open=true;
        group.firstChild.append(DualIcon('chevron-right',14),'改了 '+items.length+' 个代码文件',el('small','',project.split('/').filter(Boolean).pop()));
        group.title=project;
        group.ontoggle=()=>{
          if(group.open)expanded.add(key);else expanded.delete(key);
          if(group.open&&group.children.length===1)group.append(...items.map(line));
        };
        if(group.open)group.ontoggle();
      }
    }
    const extra=next!=null&&button('显示更多',null,()=>load(true));
    if(extra){extra.classList.add('mf-more');body.append(extra)}
    results.replaceChildren(body);
    shown=ui.input.value.trim()?'':[place,clean,pick,hidden,modified].join('\n');
    results.scrollTop=fresh?scrolls.get(shown)||0:scroll;
    if(slot>=0)[...results.querySelectorAll('.mf-line')].find(n=>n.dataset.id===held.dataset.id)?.children[slot]?.focus({preventScroll:true});
    else if(fold)[...results.querySelectorAll('.mf-fold')].find(n=>n.dataset.key===fold)?.firstChild.focus({preventScroll:true});
    else if(more)(extra||ui.input).focus({preventScroll:true});
  }
  // What the chosen scope points at. Another conversation in the same project
  // keeps the same list.
  function where() {
    const x=window.MioTalk?.fileView(), by=ui.only.value;
    return by==='all'?by:by==='actor'?x.id:x.host+' '+x.cwd;
  }
  async function load(append=false,reset=false) {
    if(!ui||ui.panel.hidden||ui.library.hidden||append&&next==null)return;
    listRequest?.abort();
    const {signal}=listRequest=new AbortController();
    markFilters();
    const target=window.MioTalk?.fileView();
    // The project can change while this panel is closed.
    const location=where();
    if(location!==place){
      place=location;
      rows=[];next=undefined;shown='';
      uses.clear();
      if(actor!==target?.id){
        pick='';hidden=false;ui.input.value='';
      }else if(pick.startsWith('use:'))pick='';
      ui.results.replaceChildren();
      markFilters();
    }
    actor=target?.id;
    const selected=ui.only.value, clean=pooled(), [by,value]=pick?pick.split(/:(.*)/s):[];
    const project=selected==='project'?{host:target.host,cwd:target.cwd}:undefined;
    const query={op:'list',query:ui.input.value.trim(),hidden,sort:clean||modified?'modified':'recent',
      outputs:clean||undefined,...(by&&{[by]:value}),project,actor:selected==='actor'?target.id:undefined};
    const limit=append||reset?80:Math.max(80,rows.length);
    const items=[];
    const obsolete=()=>signal.aborted||ui.panel.hidden||ui.library.hidden||where()!==location;
    try {
      let offset=append?next:0, result;
      do {
        result=await request({...query,offset,limit:Math.min(160,limit-items.length)},signal);
        if(obsolete())return;
        items.push(...result.items);offset=result.nextOffset;
      }while(offset!=null&&items.length<limit);
      rows=append?rows.concat(items):items;
      next=offset;
      for(const row of rows)if(row.use)uses.add(row.use);
      markFilters();
      renderRows(reset);
      if(target?.kind!=='draft')return !!(rows.length||result.hasRecords);
    } catch(e) {
      if(!obsolete()){
        if(rows.length&&!reset)fail(e);
        else ui.results.replaceChildren(el('p','mf-file-empty',e.message),button('重试',null,()=>load()));
      }
    }
  }
  function filter(delay=0) {
    clearTimeout(timer);
    listRequest?.abort();
    next=undefined;
    markFilters();
    if(delay)timer=setTimeout(()=>load(false,true),delay);
    else load(false,true);
  }
  function attach(parts) {
    const {panel,header,tools,area}=parts;
    const key=el('div','mf-trigger');
    const toggle=button('文件列表','folder',()=>{
      if(!view)return ui.input.focus();
      if(!split())return browsing?read():show();
      listBeside=!listBeside;
      layout();
      if(listBeside)ui.input.focus();
    });
    key.append(toggle);header.prepend(key);
    const deck=el('div','mp-deck'),library=el('section','mf-library'),reader=el('div','mp-reader');
    tools.before(deck);deck.append(library,reader);
    const flow=el('div','mf-flow'),notice=el('div','mf-notice');
    notice.role='status';notice.hidden=true;
    reader.append(tools,flow,area);
    deck.before(notice);
    library.ariaLabel='资源池';
    const top=el('div','mf-top'), search=el('label','mf-find'),input=el('input');
    input.type='search';
    input.ariaLabel='搜索文件或用途';input.maxLength=120;
    input.oninput=e=>{if(!e.isComposing)filter(140)};
    input.oncompositionend=()=>filter(140);
    input.onkeydown=e=>{
      if(e.isComposing)return;
      if(e.key==='Escape'&&input.value){
        e.preventDefault();input.value='';filter();
      }else if(e.key==='ArrowDown') {
        e.preventDefault();ui.results.querySelector('.mf-pick, summary')?.focus();
      }
    };
    search.append(DualIcon('search',16),input);
    const groups=el('div','mf-groups'),modes=el('div','mf-modes');
    modes.append(button('结果与关注',null,()=>turn(true)),button('全部记录',null,()=>turn(false)));
    const types=el('select','mf-scope');
    types.ariaLabel='类型或用途';
    types.onchange=()=>{pick=types.value;filter()};
    const only=el('select','mf-scope');
    only.ariaLabel='文件范围';
    for(const [key,label] of [['project','当前项目'],['actor','当前对话'],['all','所有项目']])
      only.append(new Option(label,key));
    only.onchange=()=>{scope=only.value;filter()};
    const menu=button('排序与隐藏的文件','list-filter',settings);
    const results=el('div','mf-results');
    results.onscroll=()=>{if(shown)scrolls.set(shown,results.scrollTop)};
    results.onkeydown=e=>{
      if(e.defaultPrevented||e.isComposing||e.altKey||e.metaKey||e.ctrlKey)return;
      if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key))return;
      const rows=[...results.querySelectorAll('summary,.mf-pick')].filter(b=>b.offsetWidth);
      const index=rows.indexOf(e.target);
      if(index<0)return;
      e.preventDefault();
      const next=e.key==='Home'?0:e.key==='End'?rows.length-1:index+(e.key==='ArrowDown'?1:-1);
      if(next<0)input.focus();else rows[next]?.focus();
    };
    groups.append(modes,types,only,menu);top.append(search,groups);library.append(top,results);
    library.hidden=true;
    ui={...parts,top,toggle,reader,flow,library,notice,input,results,modes,types,only,filter:menu};
    roomy.addEventListener('change',layout);
    markFilters();
  }
  function markFilters() {
    const clean=pooled();
    ui.filter.setAttribute('aria-pressed',String(modified&&!clean||hidden));
    // Purposes are whatever has been written on the files seen so far.
    const known=[...uses].sort().join('\n');
    if(ui.types.known!==known) {
      ui.types.known=known;
      const group=(label,options)=>{
        const box=el('optgroup');
        box.label=label;box.append(...options);
        return box;
      };
      ui.types.replaceChildren(new Option('全部类型',''),group('类型',Object.entries(kinds).map(([key,name])=>new Option(name,'kind:'+key))));
      if(known)ui.types.append(group('用途',known.split('\n').map(use=>new Option(use,'use:'+use))));
    }
    ui.types.value=pick;
    ui.types.classList.toggle('mf-on',!!pick);
    const x=window.MioTalk?.fileView();
    ui.only.options[0].disabled=!x?.cwd;
    ui.only.options[1].disabled=!x||x.kind==='draft';
    ui.only.value=ui.only.querySelector('[value='+scope+']').disabled?(x?.cwd?'project':'all'):scope;
    ui.only.title=ui.only.value==='project'?x.cwd:ui.only.selectedOptions[0].textContent;
    ui.input.placeholder=hidden?'搜索已隐藏的文件':'搜索全部记录';
    const [results,records]=ui.modes.children;
    results.ariaPressed=String(clean);records.ariaPressed=String(!clean&&!hidden);
  }
  function layout() {
    if(!ui||ui.panel.hidden)return;
    const wide=split();
    const visible=!view||(wide?listBeside:browsing);
    const refresh=visible&&(ui.library.hidden||listRequest?.signal.aborted);
    ui.library.hidden=!visible;
    ui.toggle.setAttribute('aria-pressed',String(visible));
    ui.reader.hidden=!view;
    ui.reader.inert=visible&&!wide;
    if(!visible)listRequest?.abort();
    if(refresh)return load();
  }
  function show() {
    if(!actions().available())return;
    MioPreview.showFiles();
    browsing=listBeside=true;
    message('');
    const loading=layout();
    ui.input.focus();
    return loading;
  }
  function suspend() {
    view?.saveSpot?.();
    clearTimeout(timer);listRequest?.abort();
  }
  function dismiss() {
    if(!ui)return;
    clearTimeout(timer);listRequest?.abort();
    ui.library.hidden=true;
    shown='';
    ui.results.replaceChildren();
    ui.flow.replaceChildren();
    ui.panel.querySelectorAll('.mf-menu:popover-open').forEach(m=>m.hidePopover());
    rows=[];view=null;message('');
  }
  function changed(v) {
    if(!ui||ui.panel.hidden)return;
    const id=actions().active();
    if(id===actor&&(v===undefined||v===version))return;
    markFilters();
    if(!ui.library.hidden&&where()!==place)return filter();
    if(v!==undefined)version=v;
    clearTimeout(timer);
    timer=setTimeout(()=>{
      if(!ui.library.hidden)load();
      if(view?.row&&!ui.reader.inert)detail(view);
    },140);
  }
  async function search(query) {
    if(!actions().available())return [];
    return (await request({op:'list',query,limit:12})).items;
  }
  async function open(row) {
    const session=actions().session(row)||{hostId:row.host,cwd:row.cwd};
    const item=MioPreview.ref(session,{path:row.path});
    if(!item.type&&row.editable)item.type='text';
    if(!item.type||row.missing) {
      item.type='record';
      item.missing=row.missing;
    }
    item.ledgerId=row.id;
    await MioPreview.open(item);
  }
  function selectRow(id) {
    if(ui.library.hidden)return;
    for(const line of ui.results.querySelectorAll('.mf-line')) {
      if(line.dataset.id===id)line.setAttribute('aria-current','true');
      else line.removeAttribute('aria-current');
    }
  }
  function read(item,signal) {
    if(!ui)return;
    browsing=false;
    if(item) {
      view={item,signal,expanded:false,events:[]};
      selectRow(item.ledgerId);
      ui.flow.replaceChildren();
      message('');
    }
    layout();
  }
  function usage(item,act) {
    const {cwd, hostId:host, dialogId, sessionId}=item.session;
    const owner=dialogId||(sessionId&&'codex:'+host+':'+sessionId);
    return {op:'open',act,path:item.location,cwd,host,actor:owner};
  }
  function quoted(item) {
    if(ui&&item.session.hostId==='mac')request(usage(item,'quote')).catch(fail);
  }
  async function preview(item,signal) {
    if(!ui||signal.aborted)return;
    const entry=view;
    // A missing or non-previewable file still has a history. Reading that
    // history does not count as opening or receiving the original.
    if(item.type==='record'){
      entry.expanded=true;
      return detail(entry);
    }
    if(item.session.hostId!=='mac'){
      if(item.location.startsWith('/')&&!item.ledgerId)request(usage(item,'preview'),signal).then(({item:record})=>{
        item.ledgerId=record?.id;
      }).catch(fail);
      const b=button('交给…','share-2',null,true);
      b.disabled=true;b.title='文件在另一台电脑上';ui.flow.append(b);
      return;
    }
    if(!item.location.startsWith('/'))return;
    try {
      if(item.ledgerSource!==item.key) {
        const result=await request(usage(item,'preview'),signal);
        if(signal.aborted||!result.item)return;
        item.ledgerSource=item.key;item.ledgerId=result.item.id;
        updateBar(entry,result.item);
      }else await detail(entry);
      if(!signal.aborted&&drafts.has(item.ledgerId))edit(entry);
    }catch(e){if(!signal.aborted)fail(e)}
  }
  function eventRow(step) {
    const pass=transfer(step),quoted=quoteTo(step), row=el('div','mf-event'+(pass?' mf-pass':'')), node=el('span','mf-node');
    const exact=at=>new Date(at).toLocaleString('zh-CN');
    const part=(person,portrait)=>{
      if(!person)return el('span','mf-you','你');
      const pick=button('回到 '+who(person)+' 的对话',null,()=>actions().openActor(person),false);
      if(portrait)pick.append(face(person));
      pick.append(el('span','',who(person)));return pick;
    };
    if(step.actor)node.append(face(step.actor,20));
    const date=day(step.at),clock=new Date(step.at).toTimeString().slice(0,8);
    const when=el('time','',date==='今天'?clock:date+' '+clock.slice(0,5));
    when.dateTime=new Date(step.at).toISOString();
    when.title=[step.quoted&&exact(step.quoted)+' 发件人给出文件',exact(step.at)+' '+verbs[step.act],
      step.reported&&exact(step.reported)+' 收件人在答复里给出文件'].filter(Boolean).join('\n');
    const verb=el('span','mf-verb',(quoted?'引用到':verbs[step.act])+(step.times>1?'，共 '+step.times+' 次':''));
    row.append(node,part(step.actor),verb);
    if(!pass&&!quoted){row.append(when);return row}
    row.append(part(step.target,true));
    const arrived=step.arrived||step.act==='delivered'&&step.at;
    const state=step.read?'已读':arrived?'已送达':step.act==='handoff'?'尚未送达':'';
    if(state) {
      const mark=el('small',step.read?'mf-read':'',state);
      if(step.read)mark.prepend(DualIcon('check',12));
      if(step.read||arrived)mark.title=exact(step.read||arrived)+(step.read&&step.outdated?' 读过，之后文件又有改动':' '+state);
      row.append(mark);
    }
    row.append(when);
    return row;
  }
  async function detail(entry,more=false,button) {
    const page=more?entry.offset:0, serial=entry.serial=(entry.serial||0)+1;
    try {
      const result=await request({op:'detail',id:entry.item.ledgerId,offset:page},entry.signal);
      if(entry.signal.aborted||entry.serial!==serial)return;
      entry.events=more?entry.events.concat(result.events):result.events;
      entry.offset=result.nextOffset;
      updateBar(entry,result.item);
    }catch(e){if(!entry.signal.aborted)fail(e)}
    finally{if(button?.isConnected)button.disabled=false}
  }
  function updateBar(entry,row) {
    if(entry.signal.aborted)return;
    entry.row=row;
    const {tools,flow}=ui, quote=ui.reader.querySelector('.mp-quote');
    const bar=el('div','mf-filebar'), trace=button('查看文件经过',null,()=>{
      entry.expanded=!entry.expanded;
      updateBar(entry,entry.row);
      if(entry.expanded)detail(entry);
    },false);
    trace.classList.add('mf-trace');
    trace.ariaExpanded=String(entry.expanded);
    // A tab can retain a rendered PDF or DOM while another member edits the file.
    // Keep the reader in place; reload on request or the next visit.
    const stamp=row.mtime==null?'':row.mtime+'|'+row.size;
    const stale=stamp&&entry.item.diskStamp&&stamp!==entry.item.diskStamp;
    if(stale&&!row.missing)entry.item.mustReload=true;
    else entry.item.diskStamp=stamp;
    // One line says what happened last. What needs you leads that same line,
    // with its action beside it, instead of adding a second bar.
    const recent=row.work, past=summary(recent), change=row.changed;
    let alert='', act;
    if(stale&&!row.missing) {
      alert='原件已更新';
      act=button('重新读取',null,()=>MioPreview.open(entry.item,true));
    }else if(change&&!stale) {
      const person=change.target||(change.act==='read'?change.actor:null);
      alert=change.count>1?who(person)+' 等 '+change.count+' 位收到的是旧版':
        person?who(person)+(change.act==='read'?'读的是旧版':'收到的是旧版'):'送达后又改过';
      if(person)act=button('告诉'+who(person),null,b=>actions().target(row,b,person.id));
    }
    if(alert) {
      const sign=DualIcon('circle-alert',15);
      sign.classList.add('mf-alert');trace.append(sign);
    }else if(!entry.expanded&&(recent?.actor||transfer(recent)&&recent.target)) {
      if(recent.actor)trace.append(face(recent.actor));
      if(transfer(recent)&&recent.target)trace.append(DualIcon('arrow-right',12),face(recent.target));
    }else trace.append(DualIcon('history',14));
    const line=alert?el('span','mf-lead'):el('span','',entry.expanded?'文件经过':past);
    if(alert)line.append(el('span','',alert),past?el('span','','，'+past):'');
    if(recent)line.title=line.textContent;
    trace.append(line,DualIcon(entry.expanded?'chevron-up':'chevron-down',13));
    const update=el('div','mf-update');
    if(alert||recent||entry.offset||entry.events.some(e=>e.act!=='preview'))update.append(trace);
    else entry.expanded=false;
    if(act){act.classList.add('mf-act');update.append(act)}
    bar.append(update);
    if(quote)bar.append(quote);
    // Keep the popover anchored while another member updates the file.
    const send=entry.send??=button('交给…','share-2',b=>actions().target(entry.row,b),true);
    send.disabled=row.missing||row.host!=='mac';
    bar.append(send);
    if(!row.missing&&row.host==='mac') {
      const label=actions().externalLabel(row)==='在访达中显示'?'访达':'打开';
      const editButton=row.editable?button(drafts.has(row.id)?'继续编辑':'编辑','pencil-line',()=>edit(entry),true):button(label,'folder-open',()=>external(row),true);
      bar.append(editButton);
    }
    bar.append(follow(row),button('文件操作','ellipsis',anchor=>options(row,anchor)));
    tools.querySelector('[aria-label="系统打开"],[aria-label="在系统中打开"]')?.remove();
    const scroll=flow.querySelector('.mf-events')?.scrollTop||0;
    flow.replaceChildren(bar);
    if(entry.expanded){
      const events=el('div','mf-events'), steps=story(entry.events);
      events.append(...steps.map(eventRow));
      if(entry.events.length&&!steps.length)events.append(el('p','mf-quiet','还没有改动或交接'));
      if(entry.offset!=null)events.append(button('更早的记录',null,b=>{b.disabled=true;detail(entry,true,b)}));
      flow.append(events);events.scrollTop=scroll;
    }
    selectRow(row.id);
  }
  // A text field keeps only \n. Give every line that was not touched the
  // ending it has on disk, and a new line that of its neighbour.
  function lineEndings(original,text) {
    const parts=original.split(/(\r\n|\r|\n)/);
    const before=parts.filter((_,i)=>i%2===0), after=text.split('\n');
    const ends=after.map(()=>'');
    const positions=lines=>{
      const map=new Map();
      for(const [i,line] of lines.entries()){
        if(!map.has(line))map.set(line,[]);
        map.get(line).push(i);
      }
      return map;
    };
    const oldPositions=positions(before), newPositions=positions(after);
    function atOrAfter(list,start){
      if(!list)return Infinity;
      let lo=0,hi=list.length;
      while(lo<hi){const mid=(lo+hi)>>>1;if(list[mid]<start)lo=mid+1;else hi=mid}
      return list[lo]??Infinity;
    }
    let i=0,j=0;
    while(j<after.length&&i<before.length){
      if(before[i]===after[j]){
        ends[j]=parts[2*i+1]||'';i++;j++;
        continue;
      }
      // Anchor edits on the nearest matching lines without a quadratic diff.
      let old=before.length, next=after.length, best=Infinity;
      for(let d=0;d<best&&(i+d<before.length||j+d<after.length);d++){
        const pairs=[[i+d,atOrAfter(newPositions.get(before[i+d]),j)],
          [atOrAfter(oldPositions.get(after[j+d]),i),j+d]];
        for(const [a,b] of pairs){
          const distance=Math.max(a-i,b-j);
          if(distance<best){old=a;next=b;best=distance}
        }
      }
      while(i<old&&j<next){ends[j]=parts[2*i+1]||'';i++;j++}
      i=old;j=next;
    }
    let ending=ends.find(Boolean)||parts[1]||'\n';
    return after.map((line,i)=>{
      ending=ends[i]||ending;
      return i<after.length-1?line+ending:line;
    }).join('');
  }
  // Keep unsaved text only in this page. A tab switch, close or rejected
  // version check must not replace the draft with a newer disk snapshot.
  async function edit(entry) {
    const {item,row,signal}=entry,id=row.id;
    if(entry.editing)return;
    entry.editing=true;
    const panel=el('section','mf-editor'), head=el('div','mf-edit-head'), field=el('textarea'), note=el('div','mf-tip');
    const name=el('strong','',row.name);
    note.role='status';
    const back=button('返回', 'arrow-left',()=>{
      if(item.mustReload&&!drafts.has(id))item.readFraction=fraction(field);
      close();
      if(item.mustReload&&!drafts.has(id))MioPreview.open(item,true);
      else updateBar(entry,entry.row);
    });
    const save=button('保存',null,write);
    save.classList.add('mf-accent');save.title='保存 ⌘S';
    const discard=button('放弃草稿',null,()=>confirmReload());
    head.append(back,name,discard,save);
    panel.append(head,note,field);
    ui.reader.append(panel);
    for(const n of [ui.area,ui.flow,ui.tools])n.inert=true;
    field.ariaLabel='编辑 '+row.name;field.spellcheck=false;
    field.disabled=save.disabled=true;
    discard.hidden=true;
    const fraction=box=>box.scrollTop/Math.max(1,box.scrollHeight-box.clientHeight);
    let draft,viewer,comparison,reloading=false;
    function endDiff() {
      viewer?.cleanUp();viewer=null;
      comparison?.remove();comparison=null;
      field.hidden=false;
    }
    entry.saveSpot=()=>{
      if(draft&&drafts.has(id)&&field.clientHeight)Object.assign(draft,{top:field.scrollTop,start:field.selectionStart,end:field.selectionEnd});
    };
    function close() {
      endDiff();
      signal.removeEventListener('abort',close);
      for(const n of [ui.area,ui.flow,ui.tools])n.inert=false;
      entry.saveSpot();
      delete entry.saveSpot;
      panel.remove();entry.editing=false;
    }
    signal.addEventListener('abort',close,{once:true});
    const loadText=()=>request({op:'read',id},signal);
    function sync() {
      const dirty=field.value!==draft.original;
      if(dirty)drafts.set(id,draft);
      else drafts.delete(id);
      if(!!item.dirty!==dirty) {
        MioPreview.markDraft(item,dirty);
        if(!ui.library.hidden)renderRows();
      }
      name.textContent=row.name+(dirty?' · 未保存':draft.saved?' · 已保存':'');
      const pending=reloading||!!draft.saving;
      save.disabled=!dirty||pending||draft.conflict;
      discard.hidden=!dirty;
      back.disabled=discard.disabled=field.readOnly=pending;
    }
    function install(data) {
      const original=data.text.replace(/\r\n?/g,'\n');
      return {original,text:original,disk:data.text,version:data.version};
    }
    function conflict() {
      const latest=entry.row.latest;
      const person=['edit','create'].includes(latest?.act)&&latest.actor;
      const hint=person?who(person)+' 修改了这份文件。':'磁盘上的文件已更改。';
      note.replaceChildren(el('span','',hint+'你的草稿已保留。'),
        button('查看差异',null,compare),button('重新载入',null,confirmReload));
    }
    function confirmReload() {
      endDiff();
      note.replaceChildren(el('span','','放弃草稿，重新载入磁盘内容？'),
        button('取消',null,()=>draft.conflict?conflict():note.replaceChildren()),
        button('放弃并载入',null,async()=>{
          reloading=true;sync();note.textContent='正在重新载入…';
          try {
            const disk=await loadText();
            if(!panel.isConnected)return;
            draft=install(disk);field.value=draft.text;
            note.replaceChildren();field.focus();
            item.mustReload=true;
          }catch(error){
            if(panel.isConnected)note.textContent=error.message;
          }finally{
            reloading=false;
            if(panel.isConnected)sync();
          }
        }));
    }
    async function compare(b) {
      b.disabled=true;
      try {
        const [{FileDiff},disk]=await Promise.all([import('/vendor/diffs/index.js'),loadText()]);
        if(!b.isConnected)return;
        comparison=el('div','mf-compare');
        panel.append(comparison);field.hidden=true;
        const dark=document.documentElement.dataset.theme==='dark-tech';
        viewer=new FileDiff({diffStyle:panel.clientWidth>720?'split':'unified',themeType:dark?'dark':'light',
          preferredHighlighter:'shiki-js',lineDiffType:'word',overflow:'wrap',disableFileHeader:true,diffIndicators:'classic'});
        const file=contents=>({name:row.name,lang:'text',contents});
        viewer.render({oldFile:file(install(disk).text),newFile:file(field.value),containerWrapper:comparison});
        note.replaceChildren(el('span','','− 磁盘内容　+ 你的草稿'),
          button('返回编辑',null,()=>{endDiff();conflict();field.focus()}),
          button('用我的草稿',null,()=>{
            endDiff();draft={...install(disk),text:field.value};sync();
            note.textContent='保存后会覆盖现在的文件';field.focus();
          }));
      }catch(error){endDiff();if(!signal.aborted)note.textContent=error.message}
    }
    function write() {
      if(save.disabled)return;
      draft.failure='';
      draft.saving=saveText();
      sync();note.textContent='正在保存…';
    }
    // Saving belongs to the draft. It can finish after its tab has gone.
    async function saveText() {
      const text=lineEndings(draft.disk,field.value);
      try {
        const result=await request({op:'save',id,version:draft.version,text});
        draft.version=result.version;
        draft.disk=text;
        draft.original=draft.text=text.replace(/\r\n?/g,'\n');
        draft.saved=true;
        drafts.delete(id);
        item.mustReload=true;
        MioPreview.markDraft(item,false);
        if(!ui.library.hidden)load();
        if(!signal.aborted){
          if(field.value!==draft.text){
            const {selectionStart,selectionEnd}=field;
            field.value=draft.text;field.setSelectionRange(selectionStart,selectionEnd);
          }
          note.replaceChildren();
          field.focus({preventScroll:true});
        }
      } catch(error) {
        draft.conflict=error.status===409;
        draft.failure=error.message;
        if(signal.aborted)MioTalk.notify(row.name+(draft.conflict?' 未保存。':' 未保存，草稿已保留。')+error.message);
        else if(draft.conflict)conflict();
        else note.textContent=error.message;
      }finally{
        draft.saving=null;
        if(!signal.aborted)sync();
      }
    }
    try {
      note.textContent='读取中…';
      draft=drafts.get(id)||install(await loadText());
      if(!panel.isConnected)return;
      if(draft.saving){
        await draft.saving;
        if(!panel.isConnected)return;
        if(!draft.failure)return MioPreview.open(item,true);
      }
      field.value=draft.text;
      field.disabled=false;
      field.oninput=()=>{draft.text=field.value;sync()};
      field.onkeydown=e=>{
        if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='s'){
          e.preventDefault();write();
        }else if(!e.isComposing&&e.key==='Escape'){
          e.preventDefault();back.click();
        }
      };
      sync();
      if(draft.conflict)conflict();else note.textContent=draft.failure||"";
      // Setting textarea.value leaves the caret at the very end in WebKit.
      // Return to the edited range or to the same part of the rendered file.
      field.setSelectionRange(draft.start||0,draft.end||0);
      field.focus({preventScroll:true});
      field.scrollTop=draft.top??fraction(ui.area)*Math.max(0,field.scrollHeight-field.clientHeight);
    } catch(e) {
      if(panel.isConnected){close();fail(e)}
    }
  }
  return {show,changed,open,search,attach,suspend,dismiss,layout,read,preview,quoted};
})();
