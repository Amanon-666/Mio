// The board owns the actions and the shortcut. Keep keyboard focus in the
// search field while navigating both live windows and saved conversations.
window.MioQuickOpen = function({node,button,avatar,options,say}){
  const dialog=node('dialog','mq-open'),head=node('div','mq-search');
  const input=node('input'),list=node('div','mq-results'),foot=node('div','mq-foot');
  const status=node('span','mq-status'),hint=node('span','mq-hint');
  const search=DualIcon('search',19),back=button('返回快速打开','arrow-left',()=>history(false),true);
  const recent=button('历史会话','history',()=>history(true));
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

  const labels={window:'窗口',action:'操作',file:'文件',history:'历史会话'};
  const verbs={window:'切换',action:'执行',file:'打开',history:'打开'};
  const more={kind:'action',name:'查看全部会话',icon:'messages-square'};
  const normalize=text=>text.normalize('NFKC').toLowerCase();
  let pool=[],rows=[],items=[],index=-1,composing=false,canFind=false,historyOnly=false,expanded=false,placement;
  function appendBatch(){
    const end=Math.min(rows.length,items.length+32);
    const block=document.createDocumentFragment();
    for(let i=items.length;i<end;i++){
      const item=rows[i],{kind,name,detail,provider,icon}=item;
      if(kind!==rows[i-1]?.kind&&item!==more){
        const label=node('div','mq-label',kind==='history'&&!input.value&&!expanded&&!placement?'最近对话':labels[kind]);
        label.ariaHidden='true';block.append(label);
      }
      const row=node('div','mq-row'),symbol=provider?avatar(provider,item.id):DualIcon(icon||'message-square',16);
      symbol.setAttribute('aria-hidden','true');
      row.role='option';row.id='mq-option-'+i;row.ariaSelected='false';
      row.setAttribute('aria-posinset',i+1);row.setAttribute('aria-setsize',rows.length);
      row.title=[name,detail,kind==='history'&&item.id].filter(Boolean).join(' · ');
      row.ariaLabel=labels[kind]+'，'+row.title;
      row.append(symbol,node('span','mq-name',name));
      if(detail)row.append(node('span','mq-detail',detail));
      const key=node('span','mq-key',item===more?'查看':placement?'打开':verbs[kind]);
      key.append(node('kbd','','↵'));row.append(key);
      row.onmousemove=e=>{if(e.movementX||e.movementY)select(i,false)};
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
        files=hits.map(file=>({id:'file:'+file.id,kind:'file',name:file.label||file.name,
          detail:[file.use,file.path].filter(Boolean).join(' · '),icon:'file-text',run:()=>MioFiles.open(file)}));
        filter(true);
      }catch(error){if(q===fileQuery)say(error.message)}
    },150);
  }
  function filter(keep=false){
    const previous=rows,last=keep&&rows[index],top=keep?list.scrollTop:0,count=keep?items.length:0;
    const q=normalize(input.value).trim(),commands=!placement&&!historyOnly&&q.startsWith('>');
    const words=(commands?q.slice(1).trim():q).split(/\s+/);
    const groups={window:[],action:[],history:[]};
    for(const {item,text} of pool){
      if(commands?item.kind!=='action':historyOnly&&item.kind!=='history')continue;
      if(words.every(word=>text.includes(word)))groups[item.kind].push(item);
    }
    matchFiles(placement||commands||historyOnly?'':q);
    const sessions=groups.history;
    recent.hidden=!!placement||historyOnly||!!q;
    if(placement)rows=[...groups.window,...sessions];
    else if(!q&&!historyOnly){
      rows=[...sessions.slice(0,4),...groups.window,...groups.action.slice(0,3)];
    }else if(!q&&!expanded&&sessions.length>6){
      rows=[...sessions.slice(0,6),more];
    }else rows=[...groups.window,...groups.action,...files,...sessions];

    const find=q&&canFind&&!commands&&!historyOnly;
    if(find){
      const term=input.value.trim();
      rows.push({kind:'action',id:'find',name:'在当前对话中查找「'+term+'」',icon:'search',run:()=>MioFind.open(term)});
    }

    // A background sync may replace run callbacks without changing the list.
    if(count&&rows.length===previous.length&&items.every((_,i)=>
      ['id','kind','name','provider','detail','icon'].every(k=>previous[i][k]===rows[i][k])))return;
    hint.textContent=placement?'选择对话':commands?'删除 > 退出操作搜索':historyOnly?'清空后按退格返回':'按标题或项目找对话　> 只查操作';
    const hits=rows.length-(find?1:0);
    status.textContent=q?(hits?hits+' 条结果':find?'未匹配标题或文件':''):'';
    list.replaceChildren();items=[];index=-1;
    input.removeAttribute('aria-activedescendant');
    if(!rows.length){
      list.append(node('div','mq-empty',q?'没有匹配的结果':historyOnly?'暂无历史会话':'暂无可打开的项目'));
      return;
    }
    appendBatch();
    while(items.length<Math.min(count,rows.length))appendBatch();
    const next=last?rows.findIndex(item=>item===last||item.id!=null&&item.id===last.id):0;
    // If the selected login or thread disappeared during a refresh, don't
    // let Enter run the first unrelated result now occupying its position.
    if(next>=0)select(next,false);
    list.scrollTop=next<0?0:top;
  }
  function history(on){
    historyOnly=on;expanded=false;
    back.hidden=!on;search.style.display=on?'none':'';
    input.placeholder=input.ariaLabel=placement?(placement.position==='center'?'作为标签打开':'在旁边打开'):on?'搜索对话标题或项目':'搜索对话标题、项目、文件或操作';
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
  input.addEventListener('compositionend',()=>{composing=false;filter()});
  input.oninput=e=>{if(!composing&&!e.isComposing)filter()};
  input.onkeydown=e=>{
    if(composing||e.isComposing||e.keyCode===229)return;
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault();select(index+(e.key==='ArrowDown'?1:-1));
    }else if(e.key==='Enter'){
      e.preventDefault();choose(rows[index]);
    }else if(e.key==='Backspace'&&!input.value&&historyOnly){
      e.preventDefault();history(false);
    }
  };
  dialog.oncancel=e=>{e.preventDefault();if(!composing)close()};
  dialog.onmousedown=e=>{if(e.target.closest('.mq-row,button'))e.preventDefault()};
  dialog.onclick=e=>{if(e.target===dialog)close()};
  function refresh(){
    if(!dialog.open)return;
    const entries=options(placement),counts=new Map();
    const label=item=>item.name+'\n'+item.detail;
    for(const x of entries)if(x.kind==='history')counts.set(label(x),(counts.get(label(x))||0)+1);
    pool=entries.map(item=>{
      const address=item.kind==='action'?'':item.id;
      if(item.kind==='history'&&counts.get(label(item))>1)
        item={...item,detail:address.slice(-6)+' · '+item.detail};
      return {item,text:normalize([item.name,item.detail,item.provider,item.keywords,address].flat().join(' '))};
    });
    if(!composing)filter(true);
  }
  function open(query='',target){
    placement=target;
    if(!dialog.open){
      canFind=!placement&&window.MioFind?.canOpen();
      dialog.showModal();
    }
    history(false);
    if(typeof query==='string')input.value=query;
    refresh();
  }
  function close(){
    if(!dialog.open)return;
    dialog.close();matchFiles('');
    composing=false;pool=[];rows=[];items=[];index=-1;placement=null;
    list.replaceChildren();
  }
  return {open,refresh,close};
};
