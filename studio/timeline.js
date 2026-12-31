// Place a user's direct exchange, or a model's delegation tree, in its
// actual turn. Multiple recipients in a batch share one user bubble.
// Native history records belong to the provider and are never rewritten.
window.MioTimeline=function({node,button,read,person,face,names,open,notify,input,citations,followUp,changes,visible,passive=false}){
  const history=new Map();
  let cards=new Map(),owner,session,snapshot,stamp=0,revision=0,timer,before,busy=false,dirty=false,disposed=false;
  let paint=()=>{},observer;
  // A new managed session can reuse an old address after changing logins.
  // Until the server confirms it, keep the original ledger name and no link.
  const instance=x=>x&&[x.id,x.kind,x.kind==='chat'?x.created:x.updated,x.cwd,x.kind==='managed'?x.thread:''].join('|');
  const online=(j,k)=>!j.offline.has(k)&&!!person(k)&&!person(k).disconnected&&j.views.get(k)===instance(person(k));
  const live=(j,k)=>online(j,k)?person(k):null;
  function displayPeer(j,k){
    const x=online(j,k)?window.MioTalk?.identity(k)||person(k):window.MioTalk?.savedPeer(k,j.id);
    return x?.alias?x:{id:k,provider:k.split(':')[0],...x,alias:j.aliases[k]};
  }
  const name=(j,k,x=displayPeer(j,k))=>x.alias||x.title||j.labels[k]||names[x.provider];
  function badge(j,k){
    const x=displayPeer(j,k);
    return [name(j,k,x),online(j,k),x.avatar,x.look,x.mark,x.pinned,x.contact].join('|');
  }
  const portrait=(j,k,size=25)=>face(displayPeer(j,k),size);
  const ask=async(j,k)=>{if(!online(j,k)||!await open(k))notify('原对话暂时不可用，答复仍保留在这里。')};
  const active=r=>['queued','sending','submitted','working','attention'].includes(r.state);
  const describe=MioBoard.issue;
  const stuck=r=>r.state==='failed'||r.state==='attention';
  const progress=(j,roots)=>MioBoard.exchanges.progress(roots.map(x=>x.row),k=>name(j,k));
  const returnRows=MioCallBatches.returns;
  function returnStatus(j,r){
    if(stuck(r))return describe(r);
    if(r.state==='working')return '正在汇总';
    if(r.state==='submitted')return r.mail==='inbox'?'等待领取答复':'等待接收答复';
    return j.paused&&r.state==='queued'?'已暂停':'正在送回答复';
  }
  function status(j,r,children=[]){
    if(stuck(r))return describe(r);
    if(r.state==='working'){
      if(children.some(c=>active(c.row)))return progress(j,children);
      const back=children.findLast(c=>c.wake&&active(c.wake))?.wake;
      if(back)return returnStatus(j,back);
      return r.reason||live(j,r.to)?.progress||MioStatus.steps.working;
    }
    return MioStatus.delivery(r,{paused:j.paused});
  }
  const quote=node('div','mi-quote');
  const savedKey=key=>'mio.citations.'+key;
  // Only a direct question asked in this tab can suggest a reference.
  // Its answers never start a turn or travel to another addressee.
  const followKey=id=>'mio.follow.'+id;
  function expect(id,group){
    sessionStorage.setItem(followKey(id),group.id+'/'+group.sent);
    if(id===owner)refresh();
  }
  function dismissSuggestion(){
    if(!owner)return;
    sessionStorage.removeItem(followKey(owner));
    if(citations.get(session)?.suggested){
      keep(session,null);
      showQuote();
    }
  }
  function keep(key,value){
    if(value?.items.length){
      citations.set(key,value);
      sessionStorage.setItem(savedKey(key),JSON.stringify(value));
    }else{
      citations.delete(key);sessionStorage.removeItem(savedKey(key));
    }
  }
  function showQuote(){
    const citation=citations.get(session);
    if(quote.current===citation)return;
    quote.current=citation;
    quote.replaceChildren();
    if(!citation)return;
    if(citation.suggested){
      const row=node('div','mi-source');
      const remove=button('不带入这次答复','x',()=>{dismissSuggestion();input.focus()});
      const names=citation.items.map(r=>r.name).join('、');
      const label=node('span','',names);
      label.title=names;
      row.append(node('span','','下条消息引用'),label,remove);
      quote.append(row);
      return;
    }
    for(const item of citation.items){
      const row=node('div','mi-source');
      const remove=button('移除引用','x',()=>{
        keep(session,{owner,items:citation.items.filter(t=>t.id!==item.id)});
        showQuote();input.focus();
      });
      remove.title='移除 '+item.name+' 的答复';
      const label=node('span','','引用 '+item.name);
      label.title=item.name;
      row.append(label,node('span','',MioBoard.brief(item.text,true,58)),remove);
      quote.append(row);
    }
  }
  const excerpt=(j,r)=>({id:r.id,name:name(j,r.to),text:r.text.slice(0,2000),long:r.text.length>2000});
  function cite(j,...rows){
    dismissSuggestion();
    const items=[...(citations.get(session)?.items||[])];
    for(const r of rows)if(!items.some(c=>c.id===r.id))items.push(excerpt(j,r));
    keep(session,{owner,items});
    showQuote();input.focus();
  }
  // An answer read here leaves nothing new in the member's own row. Only the
  // result this question brought back counts, never one that came after it.
  // The line under an answer has to be on screen, so one that arrives while
  // earlier messages are being reread stays unread.
  const told=new Set(),ends=new Map(),inView=new Set();
  const sight=!passive&&new IntersectionObserver(entries=>{
    for(const {target,isIntersecting} of entries)inView[isIntersecting&&target.isConnected?'add':'delete'](target);
    seen();
  });
  function watch(j,r,el){
    if(!sight||!r.direct||r.from!==owner||r.state!=='done')return;
    const key=j.id+'/'+r.id,old=ends.get(key);
    if(old){sight.unobserve(old);inView.delete(old)}
    ends.set(key,el);sight.observe(el);
  }
  function seen(){
    if(!owner||passive||disposed||document.hidden||!visible())return;
    for(const j of history.values())for(const r of j.rows.values()){
      if(!inView.has(ends.get(j.id+'/'+r.id)))continue;
      const x=person(r.to),result=x?.kind==='chat'&&x.unread&&x.userResult;
      if(!result||result.group!==j.id||result.no!==r.no)continue;
      const {at}=result,ticket=x.id+at;
      if(told.has(ticket))continue;
      told.add(ticket);
      MioBoard.api('chat',{op:'read',id:x.id,at}).catch(()=>told.delete(ticket));
    }
  }
  function suggest(){
    const expected=sessionStorage.getItem(followKey(owner));
    if(!expected||citations.has(session))return;
    const [group,batch]=expected.split('/');
    const j=history.get(group);
    if(!j)return;
    const replies=[...j.rows.values()].filter(r=>r.direct&&r.from===owner&&r.batch===batch);
    if(replies.length!==replies[0]?.batchSize||replies.some(active))return;
    sessionStorage.removeItem(followKey(owner));
    // A partial set or a draft already underway must remain a manual choice.
    if(input.value.trim()||replies.some(r=>r.state!=='done'||!r.text))return;
    keep(session,{owner,suggested:true,items:replies.map(r=>excerpt(j,r))});
    showQuote();
  }
  function reference(){
    return citations.get(session)?.items;
  }
  function clear(id){
    sessionStorage.removeItem(followKey(id));
    for(const [key,c] of citations)if(c.owner===id)keep(key,null);
    if(id===owner)showQuote();
  }
  async function command(j,op,no){
    MioBoard.exchanges.receive(await MioBoard.api('rounds',{op,id:j.id,no}));
  }
  function action(j,r){
    if(r.retryableTask||r.retryableReturn){
      const repeat=r.retryableTask&&r.recovery!=='unsent';
      const label=repeat?'重新提交':r.retryableTask?'补送原消息':'送回答复';
      const retry=button(label,'rotate-ccw',async()=>{
        retry.disabled=true;
        try{await command(j,r.retryableTask?'retryTask':'retryReturn',r.no)}
        catch(error){retry.disabled=false;throw error}
      },true);
      retry.dataset.delivery=j.id+'/'+r.no;
      if(repeat)retry.title='只重新提交给 '+name(j,r.to)+'，其他成员不受影响';
      return retry;
    }
  }
  function recovery(j,r,tools){
    const retry=action(j,r);
    if(retry)tools.append(retry);
    if(stuck(r)&&r.to!==owner&&online(j,r.to))tools.append(button('查看原对话','arrow-right',()=>ask(j,r.to),true));
  }
  // Opening a conversation can precede its first trail. Reuse that fetch
  // and locate only a button exposed by this conversation's own projection.
  let afterLoad;
  function locateDelivery(id,no,show){
    const serial=stamp;
    const locate=()=>requestAnimationFrame(()=>{
      if(serial!==stamp)return;
      for(const {el} of cards.values()){
        const button=el.querySelector('[data-delivery="'+id+'/'+no+'"]');
        if(button)return show(button);
      }
      show();
    });
    if(busy||timer)afterLoad=locate;
    else locate();
  }
  // Observed in the project, not claimed by the member.
  function evidence(j,r){
    if(!r.files?.count||!changes)return;
    const {list,count,alongside}=r.files;
    const label=count+' 个文件有改动';
    const b=button(label,'file-diff',()=>changes({paths:list.map(f=>f.path),count,title:name(j,r.to)+' 处理期间的改动'},b),true);
    b.title=(r.files.shared?(alongside.map(k=>name(j,k)).join('、')||'其他成员')+' 同时也在处理，改动可能来自其中任何一方\n':'')+
      list.slice(0,12).map(f=>f.path).join('\n')+(count>12?'\n…':'');
    return b;
  }
  function answerTools(j,r,receipt=node('div','mi-receipt')){
    const copy=button('复制答复','copy',async()=>{await copyTextToClipboard(r.text);DualView.copyFeedback(copy)});
    const target=live(j,r.to);
    if(target?.pinned){
      const askAgain=button('追问','',()=>followUp(target),true);
      askAgain.title='在这里继续问 '+name(j,r.to);
      receipt.append(askAgain);
    }
    receipt.append(button('引用','',()=>cite(j,r),true),copy);
    return receipt;
  }
  function response(j,{row:r,children}){
    const el=node('section','mi-feedback'),label=button(name(j,r.to),'',()=>ask(j,r.to),true);
    label.prepend(portrait(j,r.to));
    label.disabled=!online(j,r.to);
    label.title=label.disabled?'原对话暂时不可用':'打开原对话';
    const header=node('div','mi-by');
    header.append(label);
    const text=node('div','markdown-body');
    const receipt=node('div','mi-receipt');
    if(r.state==='done'){
      if(r.text)MioMessage.reply(text,r.text,{hostId:read().host,cwd:read().cwd,dialogId:read().id});
      if(r.text)answerTools(j,r,receipt);
      const proof=evidence(j,r);if(proof)receipt.prepend(proof);
    }else{
      const phase=node('span','mi-phase',status(j,r,children));
      phase.dataset.state=r.state;
      header.append(phase);
      const proof=evidence(j,r);
      if(proof)receipt.append(proof);
      recovery(j,r,receipt);
    }
    if(r.acceptedAt&&r.state==='done')header.append(node('time','',duration(r.at-r.acceptedAt)));
    el.append(header,text,receipt);
    watch(j,r,receipt);
    return el;
  }
  function direct(j,roots,call){
    const entry=node('div','mi-direct');
    const user=node('article','mi-user mi-message'),bubble=node('div','markdown-body mi-sent');
    const to=node('strong','',roots.map(({row})=>'@'+name(j,row.to)).join(' '));
    bubble.append(to,' ',roots[0].row.task);
    user.append(bubble);entry.append(user);
    if(roots.length>1)entry.append(node('small','mi-batch',progress(j,roots)));
    for(const item of roots){
      const {row,branch}=item;
      entry.append(response(j,item));
      if(branch)entry.append(call(row.no,branch));
    }
    return entry;
  }
  const duration=ms=>ms<60000?Math.max(1,Math.round(ms/1000))+' 秒':ms<3600000?Math.round(ms/60000)+' 分钟':
    Math.floor(ms/3600000)+' 小时'+(Math.round(ms%3600000/60000)?' '+Math.round(ms%3600000/60000)+' 分':'');
  // Only the wide layout uses this shared margin. Narrow panes keep their
  // inline replies, including when a wider neighbour has folded its notes.
  function noteRail(){
    const root=document.documentElement,style=root.style;
    const rail=node('div','mi-note-rail'),grip=node('div','mi-note-grip');
    const width=()=>parseInt(style.getPropertyValue('--mi-note-width'),10);
    function resize(px,save=true){
      const value=Math.round(Math.max(232,Math.min(488,px)));
      style.setProperty('--mi-note-width',value+'px');
      if(save)localStorage.setItem('mio.notes.width',value);
    }
    if(!width()){
      resize(Number(localStorage.getItem('mio.notes.width'))||308,false);
      root.classList.toggle('mi-notes-closed',localStorage.getItem('mio.notes.closed')==='1');
    }
    function fold(closed){
      root.classList.toggle('mi-notes-closed',closed);
      localStorage.setItem('mio.notes.closed',closed?'1':'0');
      (closed?show:hide).focus({preventScroll:true});
    }
    const hide=button('收起旁注','chevron-right',()=>fold(true));
    const show=button('显示旁注','chevron-left',()=>fold(false));
    show.append('旁注');
    grip.tabIndex=0;grip.role='separator';grip.ariaOrientation='vertical';
    grip.ariaLabel='调整旁注宽度';grip.title='拖动调整旁注宽度，双击还原';
    let limit,start;
    grip.onpointerdown=e=>{
      if(e.button!==0)return;
      // While the text is at full width the pair stays centred, so each
      // pixel of grip travel adjusts both outer margins. Then only text shrinks.
      limit=parseFloat(getComputedStyle(grip).getPropertyValue('--mi-note-limit'));
      const extra=width()-limit;
      start=e.clientX+(extra<0?extra/2:extra);
      grip.setPointerCapture(e.pointerId);
    };
    grip.onpointermove=e=>{
      if(!grip.hasPointerCapture(e.pointerId))return;
      const delta=start-e.clientX;
      resize(limit+(delta<0?delta*2:delta),false);
    };
    grip.onlostpointercapture=()=>resize(width());
    grip.ondblclick=()=>resize(308);
    grip.onkeydown=e=>{
      if(!['ArrowLeft','ArrowRight'].includes(e.key))return;
      e.preventDefault();resize(width()+(e.key==='ArrowLeft'?24:-24));
    };
    rail.append(hide,grip,show);
    return rail;
  }

  // Members answer beside the text. A slip already carries the conclusion and
  // opens where it is, so reading the full reply never moves the main column.
  function delegation(){
    const entry=node('div','mi-calls mi-beside'),tree=node('div','mi-aside-tree'),foot=node('div','mi-aside-foot');
    entry.role='group';entry.ariaLabel='成员的答复';
    const summary=node('small','mi-batch');
    entry.append(noteRail(),summary,tree,foot);
    const slips=new Map();
    let showAll=false,redraw;
    function create(){
      const box=node('div','mi-aside-item'),el=node('details','mi-aside-row'),summary=node('summary');
      const who=node('strong'),phase=node('small'),head=node('span','mi-aside-head'),text=node('span','mi-aside-text');
      const body=node('div','mi-aside-body'),tools=node('div','mi-receipt'),sub=node('div','mi-aside-sub');
      head.append(who,phase);summary.append(node('span'),head,text);el.append(summary,body);box.append(el,tools,sub);
      const slip={box,el,summary,who,phase,text,body,tools,sub};
      el.ontoggle=()=>{if(el.open)slip.fill()};
      return slip;
    }
    function fill(j,r,slip,shared){
      const key=JSON.stringify([r.task,r.text,r.state,badge(j,r.to),shared?.text]);
      if(slip.filled===key)return;
      slip.filled=key;slip.body.replaceChildren();
      if(r.task){
        const ask=node('details','mi-aside-ask');
        ask.append(node('summary','','问：'+(r.summary||MioBoard.brief(r.task,false,64))),MioBoard.prose(r.task));
        if(shared)ask.append(node('small','','一并说明'),MioBoard.prose(shared.text));
        slip.body.append(ask);
      }
      const tools=node('div','mi-receipt');
      if(r.state==='done'&&r.text){
        const answer=node('div','markdown-body');
        MioMessage.reply(answer,r.text,{hostId:read().host,cwd:read().cwd,dialogId:read().id});
        slip.body.append(answer);
        answerTools(j,r,tools);
      }
      const proof=evidence(j,r);if(proof)tools.prepend(proof);
      if(!stuck(r)&&online(j,r.to)){
        const visit=button('打开对话','arrow-right',()=>ask(j,r.to));
        visit.title='打开 '+name(j,r.to);
        tools.append(visit);
      }
      slip.body.append(tools);
    }
    const urgent=({row,children})=>stuck(row)||row.retryableReturn||children.some(urgent);
    function update(j,batch,shared){
      const actual=batch.requests.map(item=>item.row);
      const back=returnRows(batch);
      const unsettled=actual.concat(back);
      summary.textContent=batch.roots.length>1?progress(j,batch.roots):'';
      const seen=new Set();
      let index=0,hidden=0;
      function draw(item,list){
        const {row:r,children}=item;
        const position=index++;
        seen.add(r.no);
        if(!slips.has(r.no))slips.set(r.no,create());
        const slip=slips.get(r.no),waiting=children.some(c=>active(c.row));
        if(slip.box.parentNode!==list)list.append(slip.box);
        slip.box.hidden=!showAll&&actual.length>6&&position>=5&&!urgent(item);
        if(slip.box.hidden)hidden++;
        const look=badge(j,r.to);
        if(slip.look!==look){
          slip.look=look;
          slip.summary.firstChild.replaceWith(portrait(j,r.to,22));
          slip.who.textContent=name(j,r.to);MioBoard.bindDrag?.(slip.summary,{id:r.to});
        }
        slip.el.dataset.state=r.state;
        const phase=r.state==='done'?r.at-r.acceptedAt>=1e4?duration(r.at-r.acceptedAt):'':r.state==='working'?waiting?'等待答复':MioStatus.steps.working:
          MioStatus.delivery(r,{paused:j.paused,outcome:MioBoard.outcome});
        slip.phase.textContent=[r.repeatOf&&'重新提交',phase].filter(Boolean).join(' · ');
        const task=r.summary||MioBoard.brief(r.task||'',false,60);
        slip.text.textContent=(r.state==='done'?MioBoard.brief(r.text||'',true,110):
          stuck(r)?describe(r):
          children.length&&r.state==='working'?status(j,r,children):
          r.state==='working'&&live(j,r.to)?.progress)||task;
        slip.tools.replaceChildren();
        recovery(j,r,slip.tools);
        slip.fill=()=>fill(j,r,slip,shared);
        if(slip.el.open)slip.fill();
        for(const child of children)draw(child,slip.sub);
      }
      for(const root of batch.roots)draw(root,tree);
      for(const [no,slip] of slips)if(!seen.has(no)){slip.box.remove();slips.delete(no)}
      foot.replaceChildren();
      for(const r of back)if(active(r)||stuck(r)){
        foot.append(node('small',stuck(r)?'mi-aside-issue':'mi-batch',name(j,r.to)+' · '+returnStatus(j,r)));
        recovery(j,r,foot);
      }
      if(hidden)foot.append(button('还有 '+hidden+' 项','',()=>{showAll=true;redraw()},true));
      // Finished exchanges stay with their message, without reserving a column.
      entry.classList.toggle('mi-side',!j.paused&&j.phase!=='stopped'&&!unsettled.some(stuck)&&actual.some(active));
      if((unsettled.some(active)||j.paused)&&j.phase!=='stopped'){
        const hold=button(j.paused?'继续':'暂停','',()=>command(j,j.paused?'resume':'pause'),true);
        if(!j.paused)hold.title='正在做的不受影响';
        foot.append(hold);
      }
      redraw=()=>update(j,batch,shared);
      return entry;
    }
    return update;
  }
  function note(j,c){
    const detail=node('details','mi-calls mi-note');
    const title=node('summary');
    title.append(DualIcon('notebook-text'),node('strong','',c.title),node('span','mi-digest',c.members.map(k=>name(j,k)).join('、')),DualIcon('chevron-down',14));
    detail.append(title);
    for(const p of c.posts){
      detail.append(node('small','',p.from?name(j,p.from):'你'),MioBoard.prose(p.text));
    }
    return detail;
  }
  function display(){
    observer?.();
    if(passive){paint();return}
    const next=new Map();
    for(const j of history.values()){
      function set(id,at,mark,build){
        const key=j.id+'-'+id,prev=cards.get(key);
        if(prev?.mark===mark){next.set(key,prev);return}
        const calls=prev?.calls||new Map();
        function call(no,batch,brief){
          if(!calls.has(no))calls.set(no,delegation());
          return calls.get(no)(j,batch,brief);
        }
        const el=build(call);
        if(prev?.el.open)el.open=true;
        el.dataset.event=key;
        el.classList.add('mi-event');
        next.set(key,{at,mark,el,calls,version:String(++revision)});
      }
      // A shared brief created with a batch is already part of that
      // exchange. Standalone notes and subsequent posts keep their own place.
      const folded=new Set();
      const ordered=[...j.rows.values()].sort((a,b)=>a.no-b.no);
      for(const [id,batch] of MioCallBatches(ordered,owner).batches){
        const {roots,rows}=batch;
        const first=roots[0].row;
        const members=new Set(rows.flatMap(r=>[r.from,r.to,...(r.parents||[])].filter(Boolean)));
        const channel=j.channels.get(first.channel);
        const post=channel?.posts.size===1&&channel.posts.values().next().value;
        const shared=post&&post.from===first.from&&channel.title===post.text.slice(0,40)&&
          roots.every(x=>x.row.channel===first.channel)&&!folded.has(channel.id)?
          {text:post.text,members:channel.members}:null;
        if(shared)folded.add(channel.id);
        const mark=JSON.stringify([j.paused,j.phase==='stopped',shared?.text,[...members].map(k=>badge(j,k)),
          rows.map(r=>[r.id,r.at,r.state,r.reason,r.issueCode,r.repeatOf,r.acceptedAt,r.returnedAt,r.recovery,r.retryableTask,r.retryableReturn,
            r.state==='working'&&live(j,r.to)?.progress])]);
        set(id,first.created,mark,call=>first.direct?direct(j,roots,call):call(first.no,batch,shared));
      }
      for(const c of j.channels.values()){
        if(!c.posts.size||folded.has(c.id))continue;
        const posts=[...c.posts.values()].sort((a,b)=>a.at-b.at||a.id.localeCompare(b.id));
        const mark=JSON.stringify([c.members.map(k=>badge(j,k)),posts.map(p=>p.id)]);
        set(c.id,posts.at(-1).at,mark,()=>note(j,{...c,posts}));
      }
    }
    // An empty history response has no transcript rows to insert or clear.
    if(!next.size&&!cards.size&&!before&&!earlier.isConnected)return;
    if(ends.size){
      const retained=new Set([...next.values()].map(card=>card.el));
      for(const [key,el] of ends)if(!retained.has(el.closest('.mi-event'))){
        sight.unobserve(el);inView.delete(el);ends.delete(key);
      }
    }
    cards=new Map([...next].sort((a,b)=>a[1].at-b[1].at));
    paint();
  }
  function project(data,older){
    // The cursor belongs to the oldest contiguous page. A normal refresh
    // overlaps a loaded page, so don't throw away earlier posts or move it.
    const overlap=data.groups.some(g=>{
      const j=history.get(g.id);
      return j&&(g.rows.some(r=>j.rows.has(r.no))||
        g.channels.some(c=>c.posts.some(p=>j.channels.get(c.id)?.posts.has(p.id))));
    });
    if(!older&&(!overlap||!data.nextBefore))history.clear();
    if(older||!history.size)before=data.nextBefore;
    for(const g of data.groups){
      if(!history.has(g.id))history.set(g.id,{id:g.id,views:new Map(),offline:new Set(),labels:{},aliases:{},rows:new Map(),channels:new Map()});
      const j=history.get(g.id);
      j.phase=g.phase;j.paused=g.paused;
      for(const k of g.ids){
        j.labels[k]=g.labels[k];j.aliases[k]=g.aliases[k];
        j.views.set(k,instance(person(k)));
        if(g.offline.includes(k))j.offline.add(k);else j.offline.delete(k);
      }
      for(const r of g.rows)j.rows.set(r.no,r);
      for(const c of g.channels){
        const posts=j.channels.get(c.id)?.posts||new Map();
        for(const p of c.posts)posts.set(p.id,p);
        j.channels.set(c.id,{...c,posts});
      }
    }
    if(!older&&!passive)suggest();
    display();
    if(!passive)MioMessage.refreshDeliveries?.();
  }
  // A manually opened round already carries its complete ledger. Project it
  // through the very same rows, channels and participant bindings as a trail.
  function group(data){
    reset();owner=null;session=data&&'group:'+data.id;
    if(data)project({groups:[{...data,ids:[...data.ids,...data.offline]}]},false);
  }
  async function fetchPage(older=false){
    if(!owner||disposed||busy||older&&!before)return;
    const serial=stamp;
    busy=earlier.disabled=true;
    if(!older)dirty=false;
    try{
      const data=await MioBoard.api('rounds',{op:'trail',key:owner,before:older?before:undefined,limit:12});
      if(serial===stamp&&data.key===owner)project(data,older);
    }catch(e){
      if(serial===stamp){snapshot=null;if(!passive||older)notify(e)}
    }finally{
      if(serial===stamp){
        busy=earlier.disabled=false;
        afterLoad?.();afterLoad=null;
        if(dirty)refresh();
      }
    }
  }
  function refresh(){
    if(disposed||!owner)return;
    dirty=true;
    if(busy||timer)return;
    timer=setTimeout(()=>{timer=null;fetchPage()},60);
  }
  function reset(){
    stamp++;
    afterLoad=null;
    clearTimeout(timer);timer=null;
    dirty=busy=earlier.disabled=false;
    snapshot=before=null;
    earlier.remove();
    for(const {el} of cards.values())el.remove();
    history.clear();cards.clear();
    if(sight)sight.disconnect();
    ends.clear();inView.clear();
  }
  function sync(groups){
    if(disposed)return;
    const x=read();
    const key=x&&!x.disconnected&&x.kind!=='draft'&&x.kind!=='history'?x.id:null;
    const current=key&&instance(x);
    if(current!==session){
      reset();owner=key;session=current;
      if(session&&!passive&&!citations.has(session)){
        const saved=sessionStorage.getItem(savedKey(session));
        if(saved)citations.set(session,JSON.parse(saved));
      }
    }
    showQuote();
    if(!owner)return;
    const latest=[...groups.values()].filter(j=>j.labels?.[owner]).map(j=>j.id+j.version).join('|');
    let changed=false;
    for(const j of history.values())for(const [k,seen] of j.views){
      const now=instance(person(k));
      if(now===seen)continue;
      j.views.set(k,now);j.offline.add(k);changed=true;
    }
    if(changed){
      // Invalidate an outstanding answer addressed to the old login.
      if(busy){stamp++;busy=earlier.disabled=false}
      display();
    }
    seen();
    if(snapshot===latest&&!changed)return;
    snapshot=latest;refresh();
  }
  const earlier=button('查看更早的往来','history',()=>fetchPage(true),true);
  earlier.classList.add('mi-event','mi-older');
  function blocks(){
    const values=[...cards.entries()];
    if(before)values.unshift(['earlier',{el:earlier,at:(values[0]?.[1].at||0)-1,version:'earlier'}]);
    return values;
  }
  // Resolve a receipt only from the recipient's authorized history. A batched
  // wake has no sender of its own. Its sources are the members who replied.
  function delivery(group,no){
    const j=history.get(group),r=j?.rows.get(Number(no));
    if(!r||r.to!==owner)return null;
    const answers=r.wakeFor?.map(n=>j.rows.get(n)).filter(Boolean);
    const receipts=answers?.map(x=>({name:name(j,x.to),text:x.text,reason:stuck(x)?describe(x):x.reason}));
    const peers=answers?[...new Set(answers.map(x=>x.to))]:[r.from].filter(Boolean);
    const names=peers.map(k=>name(j,k));
    const responder={name:name(j,r.to),face:size=>portrait(j,r.to,size)};
    return {from:r.from,direct:!!r.direct,wake:!!r.wakeFor,task:r.task,state:r.state,names,receipts,responder,
      name:names.join('、'),face:peers.length?size=>portrait(j,peers[0],size||20):undefined};
  }
  function insert(id,descriptors){
    if(id!==owner||disposed)return;
    for(let i=descriptors.length-1;i>=0;i--){
      const key=descriptors[i].key;
      if(key.startsWith('mio|')||cards.size&&key==='empty|transcript')descriptors.splice(i,1);
    }
    for(const [key,row] of blocks()){
      const descriptor={key:'mio|'+key,time:row.at,version:row.version,build:()=>row.el};
      const pos=descriptors.findIndex(d=>d.time>row.at);
      descriptors.splice(pos<0?descriptors.length:pos,0,descriptor);
    }
  }
  function place(list){
    const values=blocks(),wanted=new Set(values.map(([,r])=>r.el));
    const native=[];
    for(const el of [...list.children]){
      if(!el.classList.contains('mi-event'))native.push(el);
      else if(!wanted.has(el))el.remove();
    }
    // Work backwards so consecutive events share a stable insertion point.
    let next=null,i=native.length-1;
    for(const [,r] of values.reverse()){
      while(i>=0&&Number(native[i].dataset.at)>r.at)next=native[i--];
      // Notes sit beside the reply that called for them, not after it.
      if(r.el.classList.contains('mi-beside')&&i>=0&&!native[i].classList.contains('mi-user'))next=native[i--];
      if(r.el.parentElement!==list||r.el.nextElementSibling!==next)list.insertBefore(r.el,next);
      next=r.el;
    }
    return values.length;
  }
  const facts=()=>({owner,groups:[...history.values()],more:!!before,older:()=>fetchPage(true),
    name,portrait,live,online,badge,status,returnRows,returnStatus,action,evidence,command});
  function dispose(){
    disposed=true;observer=null;reset();quote.replaceChildren();paint=()=>{};
  }
  return {observe(fn){observer=fn},group,quote,reference,clear,expect,seen,dismissSuggestion,sync,insert,place,dispose,facts,delivery,locateDelivery,listen(fn){paint=fn}};
};
