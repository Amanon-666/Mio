// The board owns the actions and the shortcut. Keep keyboard focus in the
// search field while navigating both live windows and saved conversations.
window.MioQuickOpen = function({node,button,avatar,options,say,recall,project}){
  const dialog=node('dialog','mq-open'),head=node('div','mq-search');
  const input=node('input'),list=node('div','mq-results'),foot=node('div','mq-foot');
  const status=node('span','mq-status'),hint=node('span','mq-hint');
  const search=DualIcon('search',19),back=button('返回快速打开','arrow-left',()=>enter(''),true);
  const recent=button('全部对话','history',()=>enter('history'));
  recent.classList.add('mq-recent');
  const esc=button('Esc','',close);
  esc.classList.add('mq-close');
  esc.ariaLabel=esc.title='关闭快速打开';
  dialog.dataset.i18nSkip='';dialog.ariaLabel='快速打开';
  list.id='mq-results';list.role='listbox';list.ariaLabel='搜索结果';
  input.autofocus=true;input.autocomplete='off';input.spellcheck=false;
  input.role='combobox';input.ariaAutoComplete='list';input.ariaExpanded='true';
  input.setAttribute('aria-controls',list.id);
  hint.id='mq-hint';input.setAttribute('aria-describedby',hint.id);
  status.role='status';
  head.append(back,search,input,recent,esc);
  foot.append(hint,status,node('span','','↑ ↓ 选择'));
  dialog.append(head,list,foot);document.body.append(dialog);

  const labels={stop:'停下来的',window:'窗口',action:'操作',path:'文件',line:'文件里的内容',file:'往来的文件',history:'对话',said:'聊过的内容'};
  const verbs={stop:'前往',window:'切换',action:'执行',path:'打开',line:'打开',file:'打开',history:'打开',said:'打开'};
  const more={kind:'action',name:'查看全部对话',icon:'messages-square'};
  const normalize=text=>text.normalize('NFKC').toLowerCase();
  let pool=[],rows=[],items=[],index=-1,moved=false,composing=false,canFind=false,mode='',expanded=false,placement;
  function appendBatch(){
    const end=Math.min(rows.length,items.length+32);
    const block=document.createDocumentFragment();
    for(let i=items.length;i<end;i++){
      const item=rows[i],{kind,name,detail,provider,icon,path}=item;
      if(kind!==rows[i-1]?.kind&&item!==more){
        const label=node('div','mq-label',input.value||placement?labels[kind]:kind==='history'&&!expanded?'最近对话':item.recent?'正在改的':labels[kind]);
        label.ariaHidden='true';block.append(label);
      }
      const row=node('div','mq-row'),symbol=provider?avatar(provider,item.id):path?MioPreview.glyph(path):DualIcon(icon||'message-square',16);
      symbol.setAttribute('aria-hidden','true');
      row.role='option';row.id='mq-option-'+i;row.ariaSelected='false';
      row.setAttribute('aria-posinset',i+1);row.setAttribute('aria-setsize',rows.length);
      row.title=[name,detail,kind==='history'&&item.id].filter(Boolean).join(' · ');
      row.ariaLabel=labels[kind]+'，'+row.title;
      row.append(symbol,node('span','mq-name',name));
      const quoted=kind==='said'||kind==='line';
      if(quoted)row.classList.add('mq-said');
      if(kind==='line')row.classList.add('mq-line');
      if(detail)row.append(quoted?marked(detail,kind==='line'?[typed()]:typed().split(/\s+/)):node('span','mq-detail',detail));
      const key=node('span','mq-key',item===more?'查看':placement?'打开':verbs[kind]);
      key.append(node('kbd','','↵'));row.append(key);
      row.onmousemove=e=>{if(e.movementX||e.movementY){moved=true;select(i,false)}};
      row.onclick=()=>{if(items[i]===row)choose(rows[i])};
      items.push(row);block.append(row);
    }
    list.append(block);
  }
  list.onscroll=()=>{
    if(items.length<rows.length&&list.scrollTop+list.clientHeight>=list.scrollHeight-160)appendBatch();
  };
  function select(i,scroll=true){
    if(!rows.length)return;
    i=Math.max(0,Math.min(rows.length-1,i));
    if(i===index)return;
    while(items.length<=i)appendBatch();
    if(index!==-1)items[index].ariaSelected='false';
    index=i;
    const item=items[index];item.ariaSelected='true';
    input.setAttribute('aria-activedescendant',item.id);
    if(scroll)item.scrollIntoView({block:'nearest'});
  }
  function marked(text,words){
    const line=node('span','mq-detail');
    const found=new RegExp('('+words.filter(Boolean).map(word=>word.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('|')+')','i');
    line.append(...text.split(found).map((part,i)=>i%2?node('mark','',part):part));
    return line;
  }
  // What was said, wherever it was said. The first search reads the whole
  // history, newest first, so ask again until nothing is left to read.
  let said=[],saidQuery='',saidAmong='',saidTurn=0,among=[],saidTimer,saidLeft=null,saidWait=false;
  // Compared with the words as they were written, so ，and （ stay as typed.
  const typed=()=>input.value.trim().toLowerCase();
  function matchSaid(q){
    const listed=q&&[...among].sort().join();
    if(q===saidQuery&&listed===saidAmong)return;
    clearTimeout(saidTimer);
    // The same words among more conversations keep what they have found.
    if(q!==saidQuery)said=[];
    saidQuery=q;saidAmong=listed;saidLeft=null;
    const turn=++saidTurn;
    saidWait=q.length>1&&!!recall;
    if(!saidWait)return;
    const ask=async()=>{
      try{
        const {hits,progress}=await recall(q,among);
        if(!dialog.open||turn!==saidTurn)return;
        said=hits;saidLeft=progress;saidWait=false;
        if(progress!=null)saidTimer=setTimeout(ask,1000);
        if(!composing)filter(true);
      }catch(error){
        if(turn!==saidTurn||!dialog.open)return;
        saidWait=false;filter(true);say(error.message);
      }
    };
    saidTimer=setTimeout(ask,200);
  }
  function saidRows(q){
    return said.flatMap(({owner,role,text})=>{
      const {item}=pool.find(({item})=>item.owners?.includes(owner))||{};
      if(!item)return [];
      return [{id:'said:'+item.id,kind:'said',name:item.name,provider:item.provider,detail:(role==='user'?'我：':'')+text,
        run:()=>showSaid(item,text.toLowerCase().includes(q)?q:q.split(/\s+/).sort((a,b)=>b.length-a.length)[0])}];
    });
  }
  // The conversation opens first, then the words in it, unless someone has
  // already gone on to something else.
  async function showSaid(item,term){
    const left=new AbortController(),{signal}=left,was=window.MioFind?.where();
    const leave=e=>{if(!e.repeat)left.abort()};
    for(const type of ['keydown','pointerdown'])addEventListener(type,leave,{capture:true,signal});
    try{
      if(await item.run()===false)return;
      for(let i=0;i<25&&!signal.aborted;i++){
        await new Promise(done=>setTimeout(done,200));
        const now=window.MioFind?.where();
        // Still the previous one, unless that is the one that was asked for.
        if(!signal.aborted&&MioFind.canOpen()&&(now===item.id||now!==was||i>5))return MioFind.open(term);
      }
    }finally{left.abort()}
  }
  // The project in front: its files by name, then the lines that say it.
  let here;
  const again=()=>{if(dialog.open&&!composing)filter(true)};
  function pathRows(q){
    if(!here||mode!=='files'&&(mode||placement||q.length<2))return [];
    const [,name,line]=/^(.*?)(?::(\d*))?$/.exec(q);
    const all=MioTalk.projectFiles(here.cwd,again).entries.filter(x=>!x.folder);
    const found=MioCommands.findPaths(all,name,mode?40:6);
    return (mode?found:found.filter(x=>x.lower.includes(name))).map(({path,recent})=>{
      const cut=path.lastIndexOf('/')+1;
      return {id:'path:'+path,kind:'path',path,recent:recent<Infinity,name:path.slice(cut)+(line?':'+line:''),detail:path.slice(0,Math.max(0,cut-1)),
        run:()=>here.open(path,Number(line))};
    });
  }
  let lineQuery='',lineTimer,lines={hits:[]},lineWait=false;
  function matchLines(q){
    if(q===lineQuery)return;
    clearTimeout(lineTimer);
    lineQuery=q;lines={hits:[]};
    lineWait=q.length>1;
    if(!lineWait)return;
    const {cwd,open}=here;
    lineTimer=setTimeout(async()=>{
      try{
        const found=await MioTalk.searchFiles(cwd,q.slice(0,200));
        if(!dialog.open||q!==lineQuery)return;
        lineWait=false;
        lines={more:found.more,hits:found.hits.map(({path,line,text})=>({id:'line:'+line+':'+path,kind:'line',path,
          name:path.split('/').pop()+':'+line,detail:text,run:()=>open(path,line)}))};
        again();
      }catch(error){if(q===lineQuery){lineWait=false;again();say(error.message)}}
    },180);
  }
  let fileQuery='',fileTimer,files=[];
  function matchFiles(q){
    if(q===fileQuery)return;
    clearTimeout(fileTimer);
    fileQuery=q;files=[];
    if(!q||!window.MioFileActions?.available())return;
    fileTimer=setTimeout(async()=>{
      try{
        const hits=await MioFiles.search(q.slice(0,120));
        if(!dialog.open||q!==fileQuery)return;
        files=hits.map(file=>({id:'file:'+file.id,kind:'file',at:file.path,name:file.label||file.name,
          detail:[file.use,file.path].filter(Boolean).join(' · '),icon:'file-text',run:()=>MioFiles.open(file)}));
        filter(true);
      }catch(error){if(q===fileQuery)say(error.message)}
    },150);
  }
  function tell(q,find){
    const hits=rows.length-(find?1:0);
    status.textContent=!q?'':[saidLeft!=null&&'正在读以前的对话 '+saidLeft+'%',
      hits?hits+(lines.more?'+':'')+' 条结果':saidWait||lineWait?'正在找…':find&&saidLeft==null?'没有匹配的结果':''].filter(Boolean).join(' · ');
  }
  function filter(keep=false){
    const previous=rows,last=keep&&rows[index],top=keep?list.scrollTop:0,count=keep?items.length:0;
    const q=normalize(input.value).trim(),commands=!placement&&!mode&&q.startsWith('>');
    const words=(commands?q.slice(1).trim():q).split(/\s+/);
    const groups={window:[],action:[],history:[]};
    const also={window:[],action:[],history:[]};
    // Those are listed again as a window or a conversation, which is what a
    // search looks through. Unasked, they are what most people came for.
    const stops=q||placement||mode?[]:pool.filter(x=>x.item.kind==='stop').slice(0,5).map(x=>x.item);
    const ahead=new Set(stops.map(item=>item.id)),later=item=>!ahead.has(item.id);
    for(const {item,title,text,address} of mode==='files'?[]:pool){
      if(item.kind==='stop')continue;
      if(commands?item.kind!=='action':mode==='history'&&item.kind!=='history')continue;
      if(words.every(word=>title.includes(word)))groups[item.kind].push(item);
      // Every address holds most short words somewhere, so only part of one counts.
      else if(words.every(word=>text.includes(word)||word.length>3&&address.includes(word)))also[item.kind].push(item);
    }
    matchFiles(placement||commands||mode?'':q);
    matchSaid(commands||placement||mode==='files'?'':typed());
    matchLines(mode==='files'?typed():'');
    const sessions=groups.history;
    recent.hidden=!!placement||!!mode||!!q;
    // A title that matches comes before anything found by project or path.
    const rest=[...also.window,...also.action,...also.history];
    if(mode==='files')rows=[...pathRows(q),...lines.hits];
    else if(placement)rows=[...groups.window,...sessions,...rest];
    else if(!q&&!mode){
      rows=[...stops,...sessions.filter(later).slice(0,4),...groups.window.filter(later),...groups.action.slice(0,3)];
    }else if(!q&&!expanded&&sessions.length>6){
      rows=[...sessions.slice(0,6),more];
    }else{
      const own=commands?[]:pathRows(q),listed=new Set(own.map(x=>here.cwd+'/'+x.path));
      rows=[...groups.window,...groups.action,...own,...files.filter(x=>!listed.has(x.at)),...sessions,...rest];
    }
    if(q&&!commands&&!placement&&mode!=='files')rows.push(...saidRows(typed()));

    const find=q&&canFind&&!commands&&!mode;
    if(find){
      const term=input.value.trim();
      rows.push({kind:'action',id:'find',name:'在当前对话中查找「'+term+'」',icon:'search',run:()=>MioFind.open(term)});
    }

    // A background sync may replace run callbacks without changing the list.
    if(count&&rows.length===previous.length&&items.every((_,i)=>
      ['id','kind','name','provider','detail','icon'].every(k=>previous[i][k]===rows[i][k])))return tell(q,find);
    hint.textContent=placement?'选择对话':commands?'删除 > 退出操作搜索':mode?(mode==='files'?'文件名后加 :行号 直接跳过去':'清空后按退格返回'):'输入 > 只查操作';
    tell(q,find);
    list.replaceChildren();items=[];index=-1;
    input.removeAttribute('aria-activedescendant');
    if(!rows.length){
      list.append(node('div','mq-empty',q?saidWait||lineWait||saidLeft!=null?'正在找…':'没有匹配的结果':mode==='files'?'输入文件名或内容':mode?'暂无对话':'暂无可打开的项目'));
      return;
    }
    appendBatch();
    while(items.length<Math.min(count,rows.length))appendBatch();
    // Looking inside this conversation is only what is left when nothing
    // else matches, so it gives way to what turns up a moment later.
    const next=last&&(moved||last.id!=='find')?rows.findIndex(item=>item===last||item.id!=null&&item.id===last.id):0;
    // If the selected login or thread disappeared during a refresh, don't
    // let Enter run the first unrelated result now occupying its position.
    if(next>=0)select(next,false);
    list.scrollTop=next<0?0:top;
  }
  function enter(next){
    mode=next;expanded=false;
    back.hidden=!mode;search.style.display=mode?'none':'';
    input.placeholder=input.ariaLabel=placement?(placement.position==='center'?'作为标签打开':'在旁边打开'):
      mode==='files'?'在 '+here.name+' 里找文件':mode?'搜索对话':'搜索对话、文件或操作';
    input.value='';filter();input.focus();
  }
  async function choose(item){
    if(composing||!item)return;
    if(item===more){expanded=true;filter();select(6);return}
    close();
    try{await item.run()}
    catch(error){say(error.message)}
  }
  input.addEventListener('compositionstart',()=>{composing=true});
  input.addEventListener('compositionend',()=>{composing=false;moved=false;filter()});
  input.oninput=e=>{moved=false;if(!composing&&!e.isComposing)filter()};
  input.onkeydown=e=>{
    if(composing||e.isComposing||e.keyCode===229)return;
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault();moved=true;select(index+(e.key==='ArrowDown'?1:-1));
    }else if(e.key==='Enter'){
      e.preventDefault();choose(rows[index]);
    }else if(e.key==='Backspace'&&!input.value&&mode){
      e.preventDefault();enter('');
    }
  };
  dialog.oncancel=e=>{e.preventDefault();if(!composing)close()};
  dialog.onmousedown=e=>{if(e.target.closest('.mq-row,button'))e.preventDefault()};
  dialog.onclick=e=>{if(e.target===dialog)close()};
  function refresh(keep=true){
    if(!dialog.open)return;
    const entries=options(placement),same=new Map();
    const label=item=>item.name+'\n'+item.detail;
    for(const x of entries)if(x.kind==='history')same.set(label(x),[...same.get(label(x))||[],x]);
    pool=entries.map(item=>{
      const address=item.kind==='action'?'':normalize(item.id||'');
      const peers=item.kind==='history'?same.get(label(item)):[];
      if(peers.length>1){
        // Told apart by the minute they were last used, then by their order.
        const clock=x=>new Date(x.at).toTimeString().slice(0,5),mine=clock(item);
        const tied=peers.filter(x=>clock(x)===mine).sort((a,b)=>a.at-b.at||a.id.localeCompare(b.id));
        const nth=tied.length>1?' 第 '+(tied.findIndex(x=>x.id===item.id)+1)+' 段':'';
        item={...item,detail:mine+nth+' · '+item.detail};
      }
      return {item,address,title:normalize(item.name),text:normalize([item.name,item.detail,item.provider,item.keywords].flat().join(' '))};
    });
    among=[...new Set(pool.flatMap(({item})=>item.owners||[]))];
    if(!composing)filter(keep);
  }
  function open(query='',target,start=''){
    placement=target;here=project?.();
    if(!dialog.open){
      canFind=!placement&&window.MioFind?.canOpen();
      dialog.showModal();
    }
    enter(start);
    if(typeof query==='string')input.value=query;
    // Start at the top of what is there now, not at last time's first row.
    refresh(false);
  }
  // Over the general search it keeps what was typed.
  function openFiles(){
    if(dialog.open&&(placement||mode==='files'))return;
    if(!project?.())return say('先打开一个本机项目里的对话');
    open(dialog.open?input.value:'',undefined,'files');
  }
  function close(){
    if(!dialog.open)return;
    dialog.close();matchFiles('');matchSaid('');matchLines('');
    composing=false;pool=[];rows=[];items=[];index=-1;placement=null;
    list.replaceChildren();
  }
  return {open,openFiles,refresh,close};
};
