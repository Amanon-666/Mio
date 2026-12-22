// A local reading view of deliberate exchanges. No terminal scraping, extra
// model call, or implicit sharing of the user's other conversations.
window.MioTeamChat=function({node,button,avatar,prose,layout,create,request,receive,peer,show,ended,issue,delivery,settings,task,say,activeKey}){
  const board=layout.parentElement;
  const aside=node('aside','mt-chat');
  aside.hidden=true;aside.ariaLabel='往来';aside.id='mt-messages';
  let groups=[],controls;
  const inbox=button('往来','messages-square',()=>{
    if(current)return hide();
    const live=groups.filter(j=>!ended(j));
    return open(live.find(j=>j.ids.includes(activeKey()))||live.at(-1)||groups.at(-1));
  });
  inbox.classList.add('mt-toggle');inbox.hidden=true;
  inbox.setAttribute('aria-controls',aside.id);inbox.ariaExpanded='false';
  create.before(inbox);
  layout.after(aside);
  const header=node('div','mt-chat-head'),heading=node('h2');
  const feed=node('div','mt-chat-feed'),latest=button('回到最新','arrow-down',bottom);
  feed.role='log';feed.ariaLabel='往来摘要';feed.tabIndex=0;
  latest.hidden=true;latest.classList.add('mt-latest');
  const drawer=node('div','mt-scroll');
  drawer.append(feed,latest);
  const pickerMenu=node('select','mt-groups');
  pickerMenu.ariaLabel='切换往来';
  pickerMenu.onchange=()=>open(groups.find(j=>j.id===pickerMenu.value));
  const menu=node('details','mb-menu mt-options'),more=node('summary','mb-button mb-icon');
  more.ariaLabel=more.title='成员与设置';more.append(DualIcon('ellipsis',17));
  menu.append(more);
  menu.ontoggle=()=>{
    if(!menu.open){controls=null;return}
    controls=settings(current,refresh);
    menu.replaceChildren(more,controls.view);
  };
  menu.onclick=e=>{if(e.target.closest('.mt-commands button,.mt-peers button'))menu.open=false};
  const close=button('收起往来','x',hide,true);
  header.append(heading,pickerMenu,node('span','mb-fill'),menu,close);
  const composer=node('div','mt-chat-compose'),input=node('textarea'),bar=node('div','mt-reply-bar');
  const to=node('details','mt-reply-to'),target=node('summary'),choices=node('div','mt-targets');
  const send=button('发送','arrow-up',submit,true);
  to.append(target,choices);send.classList.add('mt-send');
  choices.id='mt-recipients';choices.role='listbox';choices.ariaLabel='收件人';
  input.rows=1;input.maxLength=1800;input.ariaLabel='发消息给队友';
  input.setAttribute('aria-controls',choices.id);input.ariaAutoComplete='list';
  bar.append(to,node('span','mb-fill'),send);composer.append(input,bar);
  const status=node('div','mt-chat-status');status.role='status';
  aside.append(header,drawer,status,composer);
  let current,recipient,version,timer,epoch=0,sending=false,first,limit;
  let mention,composing=false,options=[],index=0;
  const drafts=new Map();
  const type=key=>key.split(':')[0];
  const clock=at=>new Date(at).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'});
  function bottom(){feed.scrollTop=feed.scrollHeight;latest.hidden=true}
  function following(){return feed.scrollHeight-feed.scrollTop-feed.clientHeight<45}
  feed.onscroll=()=>{if(following())latest.hidden=true};
  function keep(){
    if(!current)return;
    if(input.value)drafts.set(current.id,{recipient,text:input.value});else drafts.delete(current.id);
  }
  function syncButtons(){
    inbox.ariaExpanded=String(!!current);
    const flow=board.querySelector('.mf-toolbar [aria-label="往来"]');
    if(flow)flow.ariaPressed=String(!!current);
  }
  function hide(){
    keep();clearTimeout(timer);epoch++;
    current=null;aside.hidden=true;to.open=menu.open=false;feed.replaceChildren();
    mention=null;composing=false;
    syncButtons();
  }
  function choose(key){
    if(!current.ids.includes(key)||composer.hidden)return;
    if(mention){
      const tail=input.value.slice(mention.end);
      const space=mention.start===0?tail.match(/^[，,:：、]?\s*/)[0].length:0;
      input.setRangeText('',mention.start,mention.end+space,'preserve');
    }
    recipient=key;to.open=false;input.focus();picker();
  }
  function highlight(i){
    index=i;
    options.forEach((b,n)=>b.ariaSelected=String(n===i));
    if(mention&&options[i]){
      input.setAttribute('aria-activedescendant',options[i].id);
      options[i].scrollIntoView({block:'nearest'});
    }else input.removeAttribute('aria-activedescendant');
  }
  function picker(typing=false){
    // A mention is an address, not part of the prompt. An unmatched address
    // must never silently fall through to the previous recipient.
    const match=/(?:^|[^\w.+-])[@＠]([^\s@＠，。：、；！？,:;!?]*)/u.exec(input.value);
    const prior=mention;
    if(typing&&!match&&!prior)return validate();
    if(match){
      const start=match.index+match[0].length-match[1].length-1;
      let query=match[1];
      const tail=input.value.slice(start+1).toLowerCase();
      for(const k of current.ids){
        const name=peer(current,k).toLowerCase();
        if(name.startsWith(tail)&&tail.length>query.length)query=tail;
        else if(tail.startsWith(name)&&name.length>query.length)query=name;
      }
      mention={start,end:start+1+query.length,query:query.normalize('NFKC').toLowerCase()};
      recipient='';to.open=true;
    }else {
      mention=null;
      if(prior)to.open=false;
    }
    composer.toggleAttribute('data-mention',!!mention);
    const key=recipient,title=key&&peer(current,key);
    target.replaceChildren();
    if(key)target.append(avatar(type(key),key));
    target.append(node('span','',key?'@'+title:'选择收件人'),DualIcon('chevron-down',13));
    target.title=key?'发给 '+title:'选择收件人';
    options=[];
    for(const b of choices.querySelectorAll('button')){
      b.hidden=!!mention&&!b.dataset.search.includes(mention.query);
      b.ariaPressed=String(b.dataset.key===key);
      if(!b.hidden)options.push(b);
    }
    choices.lastChild.hidden=!!options.length;
    if(mention){
      const prefix=options.findIndex(b=>b.dataset.search.startsWith(mention.query));
      highlight(prior?.query===mention.query?Math.min(index,options.length-1):Math.max(0,prefix));
    }else highlight(options.findIndex(b=>b.dataset.key===key));
    input.placeholder=key?'发消息，输入 @ 切换队友':'输入 @ 选择队友';
    validate();
  }
  function validate(){
    input.readOnly=sending;
    send.disabled=!!(sending||composing||mention||!input.value.trim()||!recipient||current.paused||ended(current));
  }
  async function submit(){
    if(send.disabled)return;
    const id=current.id,text=input.value;
    sending=true;validate();
    try{
      const data=await request('ask',{id,to:recipient,brief:text.trim()});
      if(drafts.get(id)?.text===text)drafts.delete(id);
      if(current?.id===id){input.value='';bottom();input.focus()}
      receive(data);
    }finally{
      sending=false;if(current)validate();
    }
  }
  input.oncompositionstart=()=>{composing=true;validate()};
  input.oncompositionend=()=>{composing=false;picker(true)};
  input.oninput=e=>{if(!composing&&!e.isComposing)picker(true)};
  input.onkeydown=e=>{
    if(e.isComposing||composing||e.keyCode===229)return;
    if(mention){
      if(e.key==='ArrowDown'||e.key==='ArrowUp'){
        e.preventDefault();to.open=true;
        if(options.length)highlight((index+(e.key==='ArrowDown'?1:-1)+options.length)%options.length);
      }else if((e.key==='Enter'&&!e.shiftKey||e.key==='Tab'&&!e.shiftKey)&&!e.repeat){
        if(e.key==='Tab'&&(!to.open||!options.length))return;
        e.preventDefault();
        if(!to.open)to.open=true;
        else if(options[index])choose(options[index].dataset.key);
      }
      return;
    }
    if(e.key==='Enter'&&!e.shiftKey&&!e.repeat){e.preventDefault();send.click()}
  };
  aside.onkeydown=e=>{
    if(e.key!=='Escape'||e.isComposing||composing)return;
    e.stopPropagation();
    if(menu.open){menu.open=false;more.focus()}else if(to.open)to.open=false;else hide();
  };
  document.addEventListener('pointerdown',e=>{if(to.open&&!to.contains(e.target)&&!(mention&&e.target===input))to.open=false});
  function setMembers(j){
    heading.textContent='往来';
    pickerMenu.value=j.id;
    controls?.update(j);
    heading.title=j.ids.map(k=>peer(j,k)).join('、')+'。队友只看得到发给它的消息和参与的话题。';
    composer.hidden=ended(j)||j.paused;
    choices.replaceChildren();
    for(const key of j.ids){
      const title=peer(j,key),b=button('发给 '+title,'',()=>choose(key));
      b.dataset.key=key;b.id='mt-target-'+choices.childElementCount;b.role='option';
      const label=j.labels[key].replace(/^codex/,'Codex ').replace(/^claude/,'Claude ').replace(/^agy/,'AGY ');
      b.dataset.search=[title,j.aliases?.[key],j.labels[key],label].join(' ').normalize('NFKC').toLowerCase();
      b.replaceChildren(avatar(type(key),key),node('span','',title),node('small','',label===title?'':label),DualIcon('check',14));
      b.onmousedown=e=>e.preventDefault();
      choices.append(b);
    }
    choices.append(node('span','mt-no-match','没有匹配的队友，请修改 @ 后的名字'));
    if(!j.ids.includes(recipient))recipient='';
    picker();
  }
  // Questions and replies have separate timestamps. Keep a link across
  // interleaved replies, including a shared question sent to several peers.
  function messages(j){
    const entries=[],batches=new Map(),authors=new Map(j.rows.map(r=>[r.no,r.to]));
    const topics=new Map((j.channels||[]).map(c=>[c.id,c]));
    const add=(id,at,from,targets,text,kind,r,topic=topics.get(r.channel))=>{
      const item={id,at,from,targets,text,kind,r,topic};
      entries.push(item);return item;
    };
    for(const topic of j.channels||[]){
      for(const note of topic.posts)add(note.id,note.at,note.from?[note.from]:[],topic.members.filter(k=>k!==note.from),note.text,'共享',note,topic);
    }
    for(const row of j.rows){
      const wake=!!row.wakeFor?.length,done=row.state==='done';
      const at=row.created||row.submittedAt||row.at;
      let question;
      if(!wake){
        const prior=row.batch&&batches.get(row.batch);
        if(prior&&prior.text===row.task&&prior.r.summary===row.summary){
          question=prior;prior.targets.push(row.to);prior.parts.push(row);
        }else{
          const from=row.direct?[]:row.flowId?row.parents:row.from?[row.from]:[];
          question=add('q'+row.no,at,from,[row.to],row.task,row.flowId?'委派':'问',row);
          question.parts=[row];
          // Only a return to this run's original sender is a merge. A
          // regular downstream step can have several parents as well.
          if(row.flowId&&from.length&&j.rows.some(p=>p.flowId===row.flowId&&p.no<row.no&&p.to===row.to&&!p.parents.length))
            question.replies=from.length;
          if(row.batch)batches.set(row.batch,question);
        }
      }else if(!done){
        const from=[...new Set(row.wakeFor.map(n=>authors.get(n)).filter(Boolean))];
        add('w'+row.no,row.at,from,[row.to],'','送回',row);
      }
      if(done&&row.text&&(!wake||row.acceptedAt)){
        const reply=add('r'+row.no,row.at,[row.to],!row.direct&&row.from?[row.from]:[],row.text,wake?'汇总':'答',row);
        reply.question=question;
      }
    }
    return entries.sort((a,b)=>a.at-b.at);
  }
  function member(j,key,prefix=''){
    const title=peer(j,key),label=prefix+title;
    if(!j.ids.includes(key)||composer.hidden)return node('span','mt-member-name',label);
    const b=button(label,'',()=>choose(key));
    b.classList.add('mt-member-name');b.title=b.ariaLabel='发给 '+title;
    return b;
  }
  function names(j,keys,prefix=''){
    const list=node('span',prefix?'mt-post-to':'mt-author');
    list.title=keys.map(k=>prefix+peer(j,k)).join('、');
    for(const key of keys)list.append(member(j,key,prefix));
    return list;
  }
  function bubble(text,gist){
    const more=node('details','mt-bubble'),hint=node('summary');
    hint.append(node('span','mt-excerpt',gist),DualIcon('chevron-down',12));
    hint.title='展开原文';
    more.ontoggle=()=>{
      hint.title=more.open?'收起原文':'展开原文';
      if(more.open&&more.childElementCount===1){
        const full=prose(text);
        full.classList.add('mt-original');
        more.append(full);
      }
    };
    hint.onclick=()=>requestAnimationFrame(()=>{
      if(!more.open||!more.isConnected)return;
      const box=more.getBoundingClientRect(),view=feed.getBoundingClientRect();
      if(box.bottom>view.bottom)feed.scrollTop+=Math.min(box.top-view.top,box.bottom-view.bottom);
    });
    more.append(hint);
    return more;
  }
  function problemLine(j,r,showName){
    const row=node('div','mt-chat-issue');row.dataset.state=r.state;
    const status=r.state==='attention'?issue(r):delivery(r);
    const label=(showName?peer(j,r.to)+' · ':'')+status;
    const live=!ended(j)&&j.ids.includes(r.to);
    const jump=live?button(label,'',()=>show(r.to)):node('span','',label);
    if(live)jump.title='前往 '+peer(j,r.to);
    row.append(jump);
    if(!ended(j)&&!j.paused){
      if(live&&r.retryableReturn){
        const retry=button('重送结果','arrow-right',async()=>{
          if(retry.disabled)return;
          retry.disabled=true;
          try{receive(await request('retryReturn',{id:j.id,no:r.no}))}
          catch(error){retry.disabled=false;throw error}
        });
        row.append(retry);
      }else if(!r.wakeFor?.length&&!r.channel&&r.state==='failed'&&!r.submittedAt&&!r.acceptedAt&&r.task&&/未发送|未送出/.test(r.reason||'')){
        row.append(button('编辑草稿','pencil-line',()=>task(j,r)));
      }
    }
    return row;
  }
  function tile(j,m,previous,firstInPass,expanded,firstInTopic){
    const {id,from,targets,kind,r,question}=m;
    const mine=(kind==='问'||kind==='共享')&&!from.length,paired=question&&question===previous;
    const group=node('article','mt-post'+(mine?' mt-mine':'')+(m.parts?' mt-question':'')+(paired?' mt-paired':''));
    group.dataset.message=id;
    const body=node('div','mt-post-content'),caption=node('div','mt-by');
    const model=(kind==='答'||kind==='汇总')&&r.model;
    if(from.length){
      const key=from[0],title=peer(j,key);
      const portrait=button('定位到 '+title,'',()=>show(key),true);
      portrait.replaceChildren(avatar(type(key),key));
      portrait.disabled=ended(j)||!j.ids.includes(key);
      if(model)portrait.title+=' · '+model;
      group.append(portrait);
      caption.append(names(j,from));
    }else if(mine)caption.append(node('b','','我'));
    else{
      const icon=node('span','mt-origin');icon.append(DualIcon('layers',16));group.append(icon);
      caption.append(node('b','',r.flowId?'流程':'结果'));
    }
    if(kind==='送回')caption.append(node('span','mt-verb','的结果'),DualIcon('arrow-right',13));
    else if(kind==='委派')caption.append(DualIcon('arrow-right',13));
    else caption.append(node('span','mt-verb',kind==='答'&&!targets.length?'答复':kind));
    if(targets.length)caption.append(names(j,targets,'@'));
    if(firstInPass)caption.append(node('span','mt-pass','第 '+r.pass+' 轮'));
    caption.title=clock(m.at)+(model?' · '+model:'');
    if(firstInTopic&&!(kind==='共享'&&m.text.startsWith(m.topic.title))){
      const topic=node('small','mt-topic-name',m.topic.title);
      topic.title=m.topic.members.map(k=>peer(j,k)).join('、');
      body.append(topic);
    }
    body.append(caption);
    if(question&&!paired&&!r.flowId){
      const context=node('div','mt-reply-context',digest(question));
      context.title=context.textContent;body.append(context);
    }
    if(m.text)body.append(expanded||bubble(original(m.text),digest(m)));
    const parts=m.parts||[r],problems=parts.filter(v=>['failed','attention','stopped'].includes(v.state));
    if(m.parts||kind==='送回'){
      for(const v of parts){
        const at=v.acceptedAt||v.submittedAt;
        caption.title+='\n'+peer(j,v.to)+' · '+delivery(v)+(at?' · '+clock(at)+(v.acceptedAt?' 接收':' 提交'):'');
      }
      for(const problem of problems)body.append(problemLine(j,problem,parts.length>1));
    }
    if(!problems.length&&(kind==='送回'||m.parts&&parts.some(v=>v.state!=='done'))){
      const state=parts.length>1?parts.filter(v=>v.state==='done').length+'/'+parts.length+' 已回复':
        r.state==='working'&&!r.acceptedAt?'处理中':delivery(r);
      body.append(node('small','mt-pending',state));
    }else if(kind==='答'&&r.from&&r.returnedAt)caption.title+=' · '+clock(r.returnedAt)+' 已送回';
    group.append(body);
    return group;
  }
  function render(j){
    const data=messages(j),follow=first||following();
    const previous=feed.querySelector('[data-message]:last-child')?.dataset.message;
    const anchor=!follow&&[...feed.querySelectorAll('[data-message]')].find(e=>e.getBoundingClientRect().bottom>feed.getBoundingClientRect().top);
    const top=anchor&&anchor.getBoundingClientRect().top;
    // Keep expanded Markdown in place when only delivery status has changed.
    const open=new Map([...feed.querySelectorAll('details[open]')].map(e=>[e.closest('article').dataset.message,e]));
    const fragment=document.createDocumentFragment();
    function note(text){fragment.append(node('p','mt-chat-note',text))}
    if(!data.length)note(ended(j)?'没有往来消息。':'这里显示发给队友的消息、回复和共享话题。');
    if(data.length>limit){
      fragment.append(button('更早的消息','chevron-up',()=>{limit+=50;render(current)}));
    }
    let lastTime,prior;
    const rounds=new Map(),seenTopics=new Set();
    for(const item of data.slice(-limit)){
      if(!lastTime||item.at-lastTime>300000){
        const when=new Date(item.at);
        const today=when.toDateString()===new Date().toDateString();
        note((today?'':(when.getMonth()+1)+' 月 '+when.getDate()+' 日 ')+clock(item.at));
      }
      lastTime=item.at;
      const {flowId,pass}=item.r;
      const firstInPass=flowId&&rounds.get(flowId)!==pass;
      if(firstInPass)rounds.set(flowId,pass);
      const firstInTopic=item.topic&&!seenTopics.has(item.topic);
      if(item.topic)seenTopics.add(item.topic);
      fragment.append(tile(j,item,prior,firstInPass,open.get(item.id),firstInTopic));
      prior=item;
    }
    status.replaceChildren();
    if(j.draft){
      const label='未发送的草稿 · '+peer(j,j.draft.to);
      if(ended(j)||j.paused)status.append(bubble(j.draft.task,label));
      else status.append(button(label,'pencil-line',()=>task(j,{...j.draft,restored:true})));
    }
    if(j.paused||ended(j))status.append(node('span','',ended(j)?'已断开连接':'已暂停发送'));
    feed.replaceChildren(fragment);
    if(follow)bottom();
    else {
      if(anchor){
        const match=[...feed.querySelectorAll('article')].find(e=>e.dataset.message===anchor.dataset.message);
        if(match)feed.scrollTop+=match.getBoundingClientRect().top-top;
      }
      if(previous!==data.at(-1)?.id)latest.hidden=false;
    }
    first=false;
  }
  async function refresh(){
    const ticket=++epoch;
    try{
      const data=await request('detail',{id:current.id});
      if(ticket!==epoch||!current)return;
      current=data;version=data.version;
      setMembers(data);render(data);
    }catch(error){
      if(ticket!==epoch)return;
      status.replaceChildren(button('重新加载','history',refresh));
      say(error.message);
    }
  }
  function open(j){
    if(current?.id===j.id)return hide();
    hide();current=j;version=j.version;first=true;limit=50;
    const draft=drafts.get(j.id);
    recipient=draft?draft.recipient:j.ids.includes(activeKey())?activeKey():j.ids[0];
    input.value=draft?.text||'';
    setMembers(j);status.textContent='';latest.hidden=true;
    aside.hidden=false;
    syncButtons();
    return refresh();
  }
  function sync(jobs){
    groups=[...jobs.values()].filter(j=>j.mode==='team');
    inbox.hidden=!groups.length;
    inbox.toggleAttribute('data-draft',groups.some(j=>j.draftTo));
    pickerMenu.hidden=groups.length<2;
    if(!pickerMenu.hidden){
      pickerMenu.replaceChildren(...groups.map(j=>{
        const label=j.ids.map(k=>peer(j,k)).join('、')+(ended(j)?' · 已断开':'');
        const option=node('option','',label);option.value=j.id;return option;
      }));
      if(current)pickerMenu.value=current.id;
    }
    if(!current)return;
    const next=jobs.get(current.id);
    if(!next)return hide();
    if(next.version<=version)return;
    version=next.version;
    clearTimeout(timer);
    timer=setTimeout(refresh,100);
  }
  // Flow control markers are instructions to Mio, not part of the reply.
  function original(text){
    if(/^\s*\[MIO:PASS\]\s*$/i.test(text))return '复核通过';
    if(/^\s*\[MIO:REVISE\]\s*$/i.test(text))return '需要修订';
    return text.replace(/\[MIO:(?:PASS|REVISE)\]/gi,'').trim();
  }
  function digest(m){
    if(m.replies)return '汇合 '+m.replies+' 份回复';
    const label=m.parts&&m.r.summary?.trim();
    if(m.r.flowId&&/^第\s*\d+\s*轮$/.test(label))return brief(m.text,false,36);
    if(m.r.flowId&&label&&label.length<=12&&!m.from.length)return label+' · '+brief(m.text,false,34-label.length);
    return brief(label||m.text,m.kind==='答'||m.kind==='汇总',36);
  }
  function brief(text,answer,limit){
    // Keep quoted passages together while looking for a complete sentence.
    const quotes=[];
    const source=original(text);
    const clean=source
      .replace(/```[\s\S]*?(?:```|$)/g,' ')
      .replace(/!?\[([^\]]*)\]\([^)]+\)/g,'$1')
      .replace(/(?:^|\n)\s*(?:[>*#-]+|\d+[.)）、])\s*/g,'\n').replace(/[*\x60]+/g,'')
      .replace(/(?:[（(]\s*)?(?:(?:工单|票据|票号|记录|话题|ticket)(?:\s*ID)?[：: ]*)?\b[\da-f]{8}-[\da-f-]{3,27}\b[）)]?/gi,'')
      .replace(/\b(?:call|toolu|fc)_[\w-]+\b/g,'')
      .replace(/(?:https?:\/\/|\/(?:Users|private|var|home|tmp)\/)[^\s，。；]+/g,'')
      .replace(/(?:^|[，。；\n])[^，。；\n]*(?:\bmio_\w+\b|请勿另行派发|以下上游材料仅供参考|只完成本步骤|请把简短结论放在答复开头|(?:不要|无需|勿)(?:调用|使用|用)(?:任何)?工具)[^，。；\n]*/g,'')
      .replace(/(?:请)?(?:只|仅)?用(?:一|1)(?:句|行)(?:简短|中文|英文)*(?=改|写|说|说明|概括)/g,'请')
      .replace(/[ \t]+/g,' ').trim()
      .replace(/“[^”]*”|‘[^’]*’|「[^」]*」|『[^』]*』|"[^"\n]*"/g,q=>'\u0001'+(quotes.push(q)-1)+'\u0002');
    const restore=s=>s.replace(/\u0001(\d+)\u0002/g,(_,n)=>quotes[n]);
    // Keep a short numbered answer together. A single line can omit
    // the requested measurement or reference on the very next line.
    if(answer&&/^\s*1[.)）、]/.test(source)&&/\n\s*2[.)）、]/.test(source)){
      const list=restore(clean).replace(/\n+/g,' ').trim();
      if(list&&list.length<=limit)return list;
    }
    const parts=clean.split(/(?:\n+|(?<=[。！？；])|(?<=[.!?])\s+)/u)
      .map(s=>s.trim().replace(/^(?:好的|收到|你好|明白了|可以的)[，。！ ]*/,'').replace(/^[：，；。 ]+/,''))
      .filter(s=>s&&!/^(?:请)?(?:(?:无需|不要|不再)(?:回复|转发|派发|调用|重复)|(?:只|仅)(?:回复|输出|返回)|(?:我会|我将|我先|以下|已调用|已回复到话题).*(?:如下|[：:]|请稍候))/.test(s));
    if(!parts.length)return '查看原文';
    const problem=/尚未|仍未|未(?:完成|能|通过|解决|确认|送达|送出|生效)|不能|无法|不一致|不符|失败|阻塞|缺少|\b(?:failed|blocked|cannot|not)\b/i;
    const intent=answer?/结论|已(?:完成|修正|修复|改|核对|确认|统一|通过)|建议|需要|错误|问题|仍需|应(?:该)?(?:改|为|写|用|标|换|补|当)|风险|发现|需改|fixed|recommend/i:
      /请|检查|确认|核对|帮忙|调整|复核|修复|审[查核]|查找|实现|分析|[?？]|check|review|verify/i;
    // A later caveat about process must not displace an explicit verdict.
    const lead=restore(parts[0]);
    const verdict=answer&&/^(?:结论|最终(?:答复|结论)|.{0,10}(?:已(?:经)?(?:完成|收到|通过|确认|解决)|收到了最终答复|走通了))/.test(lead);
    let i=verdict?0:answer?parts.findIndex(s=>problem.test(restore(s))):-1;
    if(i<0)i=Math.max(0,parts.findIndex(s=>intent.test(restore(s))));
    let line=parts[i];
    const prev=parts[i-1],next=parts[i+1];
    if(prev&&restore(prev).length<14&&!answer){
      const quoted=line.replace(/^原文(?:是|为|[：:])(?=\u0001)/,'');
      line=(quoted===line?prev:prev.replace(/^这是/,'').replace(/。$/,'：'))+quoted;
    }
    if(next&&restore(line+next).length<=limit&&(restore(line).length<14||/^(?:但|还|需|建议|其中|请)/.test(next)))line+=next;
    if(restore(line).length<=limit)return restore(line);
    // Preserve a complete recommendation and any outstanding check before
    // spending space on a repeated reference number or supporting detail.
    if(answer){
      line=line.replace(/（(?:校样|稿件|工单|编号|ID)\s*[\w.-]+）(?=[。！？]?$)/i,'');
      if(restore(line).length<=limit)return restore(line);
      if(next&&line.includes('，')&&!problem.test(restore(line))&&/^(?:尚需|仍需|还需|有待)/.test(next)){
        const conclusion=restore(line.split('，')[0]).replace(/^(?:校样|稿件|工单|编号)\s*[\w.-]+\s*(?=建议)/,'');
        const combined=conclusion+'。'+restore(next);
        if(/建议|应改|采用|结论/.test(conclusion)&&combined.length<=limit)return combined;
      }
    }
    const clauses=line.split(/[，；]|,\s+/);
    const first=restore(clauses[0]),last=restore(clauses.at(-1));
    const concern=answer&&clauses.find(s=>problem.test(restore(s)));
    if(clauses.length>2&&first.length+last.length<limit&&/^(?:建议|请|但|仍|需)/.test(last)
      &&(!concern||concern===clauses[0]||concern===clauses.at(-1)))return first+'，'+last;
    let value='';
    for(const clause of clauses){
      const combined=(value?value+'，':'')+restore(clause);
      if(combined.length>=limit)break;
      value=combined;
    }
    if(concern&&!problem.test(value)){
      line=concern;
      if(restore(line).length<=limit)return restore(line);
      value='';
    }
    if(value.length>=12&&value.length<limit)return value+'…';
    // An indivisible long quotation belongs in the original. Never leave
    // a dangling opening mark or truncate the negation of a short result.
    const plain=restore(line),short=OrcaBrief(plain,limit);
    for(const q of quotes){
      const start=plain.indexOf(q);
      if(start>=0&&start<limit-1&&start+q.length>limit-1){
        const context=plain.replace(q,q[0]+'…'+q.at(-1));
        if(!answer&&context.length>5&&context.length<=limit)return context;
        if(q.length<=limit)return q;
        return '展开查看引文';
      }
    }
    if(concern&&!problem.test(short)){
      const pos=plain.search(problem),lead=plain.slice(0,pos).split(/[，。；但且而]/).at(-1);
      const subject=[...lead].slice(-Math.floor(limit/2)).join('');
      return OrcaBrief((lead===subject?'':'…')+subject+plain.slice(pos),limit);
    }
    return short;
  }
  return {open,hide,sync,brief,selected:id=>current?.id===id};
};
