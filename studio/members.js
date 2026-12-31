// Who is helping the open conversation, drawn from calls that really happened.
// Nothing here is arranged by hand. The exchange below is also the timeline:
// scrolling back through it returns the picture above to that moment.
window.MioMembers=(()=>{
  const busy=['queued','sending','submitted','working','attention'];
  let host,ui,feed,independent,owner,sections=[],selected,pinned,moment=Infinity,shown,frame=0,pending=0;
  const opened=new Set(),nodes=new Map(),connecting=new Set();
  const viewport=new Set();
  let rows=new Map(),rowSight,reading,topic,drawPending=false;
  // Only retain the reading position and disclosure keys, never a transcript.
  const bookmarks=new Map();
  let restoring,manual,context,selectedAt,loading;
  const groups=()=>MioBoard.exchanges.list();
  const showing=id=>visible()&&manual?.id===id;
  const source=()=>manual?null:context();

  const clock=at=>{
    const d=new Date(at),time=d.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
    return d.toDateString()===new Date().toDateString()?time:(d.getMonth()+1)+'月'+d.getDate()+'日 '+time;
  };
  function build(){
    const {node,button}=host;
    const panel=node('aside','mbr');panel.id='mio-members';panel.ariaLabel='成员';panel.dataset.i18nSkip='';
    const head=node('header','mbr-head'),state=node('span','mbr-state');state.role='status';
    const hold=button('暂停','pause',()=>{
      const j=sections.at(-1)?.j;
      return j&&feed.facts().command(j,j.paused?'resume':'pause');
    });
    const aides=node('div','mbr-aides');aides.hidden=true;
    const past=node('div','mbr-past'),when=node('span');
    past.append(when,button('回到现在','',()=>{pinned=null;list.scrollTop=list.scrollHeight;settle()},true));past.hidden=true;
    const picker=node('select','mt-groups');picker.ariaLabel='切换往来';
    picker.onchange=()=>{if(picker.value)group(MioBoard.exchanges.get(picker.value));else leaveGroup()};
    const send=button('交代任务','share-2',()=>{
      const draft=manual.draft;
      MioBoard.exchanges.task(manual,draft&&{...draft,restored:true});
    });
    const menu=node('details','mb-menu mt-options'),more=node('summary','mb-button mb-icon');
    more.ariaLabel=more.title='成员与设置';more.append(DualIcon('ellipsis',17));menu.append(more);
    menu.ontoggle=()=>{
      if(menu.open&&manual){
        const controls=MioBoard.exchanges.settings(manual,()=>load(manual));
        menu.replaceChildren(more,controls.view);menu.controls=controls;
      }else menu.controls=null;
    };
    menu.onclick=e=>{if(e.target.closest('.mt-commands button,.mt-peers button'))menu.open=false};
    head.append(picker,state,past,hold,send,menu);
    const scene=node('div','mbr-scene');
    const rest=node('div','mbr-rest'),focus=node('div','mbr-focus'),list=node('div','mbr-list');
    list.tabIndex=0;list.ariaLabel='往来';
    list.onscroll=settle;
    rowSight=new IntersectionObserver(entries=>{
      for(const {target,isIntersecting} of entries){
        viewport[isIntersecting&&rows.get(target.dataset.key)===target?'add':'delete'](target);
      }
      settle();
    },{root:list});
    const unpin=()=>{if(pinned){pinned=null;settle()}};
    list.addEventListener('wheel',unpin,{passive:true});
    list.addEventListener('touchstart',unpin,{passive:true});
    list.addEventListener('keydown',e=>{if(['ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' '].includes(e.key)&&e.target===list)unpin()});
    list.addEventListener('pointerdown',e=>{if(e.target===list)unpin()});
    panel.append(head,scene,aides,rest,focus,list);
    return {panel,picker,send,menu,state,hold,scene,aides,past,when,rest,focus,list};
  }

  // Sections are complete requests with everything they led to, oldest first.
  function read(){
    const facts=feed.facts(),out=[];
    for(const j of facts.groups){
      const rows=[...j.rows.values()].sort((a,b)=>a.no-b.no);
      const own=[];
      for(const [key,batch] of MioCallBatches(rows).batches){
        if(!batch.requests.length)continue;
        const lead=batch.requests[0].row;
        own.push({key:j.id+'/'+key,j,batch,back:facts.returnRows(batch),at:lead.created||lead.at,events:[],channels:new Set(batch.requests.map(x=>x.row.channel).filter(Boolean)),
          title:lead.summary||MioBoard.brief(lead.task||'',false,46)});
      }
      for(const s of own)for(const item of s.batch.requests){
        const r=item.row,from=r.direct||!r.from?'':r.from;
        s.events.push({key:j.id+r.no+'?',at:r.created||r.at,from,to:r.to,text:r.task||'',gist:r.summary||MioBoard.brief(r.task||'',false,90),r,kind:'ask'});
        if(r.state==='done')s.events.push({key:j.id+r.no+'!',at:r.at,from:r.to,to:from,text:r.text||'',gist:MioBoard.brief(r.text||'',true,130),r,kind:'answer'});
        else s.events.push({key:j.id+r.no+'!',at:busy.includes(r.state)&&r.state!=='attention'?Infinity:r.at,
          from:r.to,to:from,r,kind:'state',gist:facts.status(j,r,item.children)});
      }
      for(const s of own)for(const r of s.back)if(['failed','attention'].includes(r.state)){
        s.events.push({key:j.id+r.no+'~',at:r.at,from:r.to,to:'',r,kind:'state',gist:facts.returnStatus(j,r),
          members:r.wakeFor.map(no=>j.rows.get(no)?.to).filter(Boolean)});
      }
      for(const c of j.channels.values())for(const p of c.posts.values()){
        const place=own.findLast(s=>s.channels.has(c.id)&&s.at<=p.at)||own.find(s=>s.channels.has(c.id));
        const section=place||{key:j.id+'/note/'+p.id,j,batch:{requests:[]},at:p.at,events:[],channels:new Set([c.id]),title:c.title||MioBoard.brief(p.text,false,46)};
        section.events.push({key:p.id,at:p.at,from:p.from||'',to:'',text:p.text,gist:MioBoard.brief(p.text,false,110),members:c.members,kind:'note'});
        if(!place)own.push(section);
      }
      for(const s of own)s.events.sort((a,b)=>a.at===b.at?0:a.at-b.at);
      out.push(...own);
    }
    return out.sort((a,b)=>a.at-b.at);
  }
  function stateAt(r,t){
    if((r.created||r.at)>t)return 'future';
    if(t===Infinity||['done','failed','stopped','attention'].includes(r.state)&&r.at<=t)return r.state;
    return r.acceptedAt&&r.acceptedAt<=t?'working':'queued';
  }
  function picture(s){
    const people=[],edges=new Map(),add=k=>{if(!people.includes(k))people.push(k)};
    for(const {row:r} of s.batch.requests){
      const from=r.direct||!r.from?'':r.from;
      add(from);add(r.to);
      const id=from+'>'+r.to;
      if(!edges.has(id))edges.set(id,{id,from,to:r.to,rows:[]});
      edges.get(id).rows.push(r);
    }
    // First contact decides where someone sits. Later questions, back up or
    // across, are said in words on the row of whoever asked.
    const parent=new Map();
    for(const {from,to} of edges.values()){
      if(!parent.has(from))parent.set(from,null);
      if(!parent.has(to))parent.set(to,from);
    }
    return {people,edges:[...edges.values()],parent};
  }
  function standing(s,p,key,t,facts){
    const incoming=s.batch.requests.filter(x=>x.row.to===key&&stateAt(x.row,t)!=='future');
    const coming=incoming.findLast(x=>stateAt(x.row,t)==='attention')||incoming.findLast(x=>busy.includes(stateAt(x.row,t)))||incoming.at(-1);
    const asked=p.edges.filter(e=>e.from===key).flatMap(e=>e.rows);
    const pending=asked.filter(r=>busy.includes(stateAt(r,t)));
    if(!key)return {state:'self',text:''};
    if(!coming&&p.edges.some(e=>e.to===key))return {state:'future',text:''};
    const now=coming&&stateAt(coming.row,t);
    if(now==='attention')return {state:now,text:MioStatus.delivery(coming.row)};
    if(now==='failed')return {state:now,text:MioBoard.outcome(coming.row)};
    if(now==='stopped')return {state:now,text:'已停止'};
    if(pending.length){
      const names=[...new Set(pending.map(r=>r.to))].map(k=>facts.name(s.j,k));
      return {state:'waiting',text:'等 '+names.join('、')+' 答复'};
    }
    const back=t===Infinity&&s.back.findLast(r=>r.to===key);
    if(back?.state==='failed')return {state:'failed',text:MioBoard.outcome(back)};
    if(back&&busy.includes(back.state))return {state:back.state,text:back.state==='attention'?MioStatus.delivery(back):facts.returnStatus(s.j,back)};
    // What they are on right now beats a word for being busy.
    if(now==='working')return {state:now,text:t===Infinity&&facts.live(s.j,key)?.progress||MioStatus.steps.working,since:t===Infinity&&coming.row.acceptedAt};
    if(busy.includes(now))return {state:'queued',text:t===Infinity?facts.status(s.j,coming.row):MioStatus.steps.queued};
    return {state:'done',text:''};
  }

  const spent=ms=>ms<60000?'不到 1 分钟':ms<3600000?Math.floor(ms/60000)+' 分钟':Math.floor(ms/3600000)+' 小时 '+Math.floor(ms%3600000/60000)+' 分';
  // Work this conversation handed to its own assistants. They have no lasting
  // seat, so they get a line while they matter rather than a portrait.
  function updateTimes(){
    if(!visible()||document.hidden)return;
    for(const el of ui.aides.querySelectorAll('time')){
      const label=spent(Date.now()-Number(el.dataset.start));
      if(el.textContent!==label)el.textContent=label;
    }
  }
  function paintAides(){
    const {node,face}=host,rows=[...(source()?.helpers||[])].sort((a,b)=>(b.state==='working')-(a.state==='working')||b.at-a.at);
    ui.aides.hidden=!rows.length||ui.panel.classList.contains('mbr-then');
    const words={working:MioStatus.steps.working,done:'已完成',failed:'没有完成',stopped:'已停止',unknown:'结果没有取回'};
    const mark=JSON.stringify(rows.map(h=>[h.id,h.name,h.state,h.title,h.at,h.ended]));
    if(ui.aides.mark===mark)return;
    ui.aides.mark=mark;
    ui.aides.replaceChildren(...rows.slice(0,6).map(h=>{
      const el=node('div','mbr-aide');el.dataset.state=h.state;
      const about=node('span');
      const status=node('small','',[h.name,words[h.state]||words.unknown].filter(Boolean).join(' · '));
      if(h.state==='working'){
        const time=node('time','',spent(Date.now()-h.at));
        time.dataset.start=h.at;
        status.append(' · ',time);
      }else if(h.ended)status.append(' · 用时 '+spent(h.ended-h.at));
      about.append(node('b','',h.title||h.name),status);
      about.title=h.title;
      el.append(face({provider:h.provider},22),about);
      return el;
    }));
    if(rows.length>6)ui.aides.append(node('small','mbr-aide-more','另有 '+(rows.length-6)+' 项'));
  }

  function bindMember(el,key){
    el.role='button';el.tabIndex=0;
    el.onclick=e=>{if(e.detail<2)pick(selected===key?null:key)};
    el.ondblclick=()=>visit(key);
    el.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();el.click()}};
    host.drag?.(el,{id:key});
  }
  function person(key){
    const {node}=host,item=node('div','mbr-item'),el=node('div','mbr-node'),kids=node('div','mbr-kids');
    const portrait=node('span','mbr-face'),name=node('b'),status=node('small'),also=node('small','mbr-also');
    el.append(portrait,name,status,also);item.append(el,kids);
    if(key)bindMember(el,key);
    return {item,el,kids,portrait,name,status,also};
  }
  // Whoever asked, then everyone they asked, indented one step below. People
  // are met in the order of first contact, so an asker is always placed first.
  function draw(){
    if(!ui||!shown||ui.panel.hidden)return;
    const s=shown,facts=feed.facts(),p=picture(s),kept=new Set(),filled=new Map(),inviter=source()?.invitedBy;
    const reached=e=>e.rows.map(r=>stateAt(r,moment)).filter(v=>v!=='future');
    const times=n=>n>1?' ×'+n:'';
    for(const key of p.people){
      const id=s.j.id+'|'+key,up=p.parent.get(key);kept.add(id);
      if(!nodes.has(id))nodes.set(id,person(key));
      const n=nodes.get(id),now=standing(s,p,key,moment,facts);
      const home=up===null?ui.scene:nodes.get(s.j.id+'|'+up).kids,at=filled.get(home)||0;
      filled.set(home,at+1);
      if(home.children[at]!==n.item)home.insertBefore(n.item,home.children[at]||null);
      // What someone is doing comes first. At rest the inviter is named as such.
      if(key&&!now.text&&now.state==='done')now.text=key===inviter?'邀请人':up===null?'':'已完成';
      if(key&&moment===Infinity&&host.savedPeer?.(key,s.j.id))now.text=now.state==='failed'?'未完成 · 可接回':'可接回';
      const look=key?facts.badge(s.j,key):'me';
      if(n.look!==look){
        n.look=look;n.name.textContent=key?facts.name(s.j,key):'你';
        n.portrait.replaceChildren(key?facts.portrait(s.j,key,24):DualIcon('circle-user-round',20));
      }
      const asked=up!==null&&p.edges.find(e=>e.from===up&&e.to===key);
      n.name.dataset.times=asked?times(reached(asked).length):'';
      const others=p.edges.filter(e=>e.from===key&&p.parent.get(e.to)!==key).map(e=>[e,reached(e)]).filter(([,states])=>states.length);
      n.also.textContent=others.length?'也问了 '+others.map(([e,states])=>facts.name(s.j,e.to)+times(states.length)+(states.at(-1)==='failed'?'（没有完成）':'')).join('、'):'';
      n.el.dataset.state=now.state;n.status.textContent=now.text;
      if(key)n.el.ariaPressed=String(selected===key);
      n.el.ariaLabel=[n.name.textContent+n.name.dataset.times,now.text,n.also.textContent].filter(Boolean).join('，');
      n.el.classList.toggle('mbr-dim',!!selected&&selected!==key&&!p.edges.some(e=>e.from===key&&e.to===selected||e.to===key&&e.from===selected));
      const tooltip=[n.name.textContent,now.text,n.also.textContent].filter(Boolean).join(' · ');
      n.el.title=tooltip;
      n.el.onmouseenter=now.since?()=>{n.el.title=tooltip+' · '+spent(Date.now()-now.since)}:null;
    }
    for(const [id,n] of nodes)if(!kept.has(id)){n.item.remove();nodes.delete(id)}
  }

  const visibleGroup=()=>shown?.j||(manual&&feed.facts().groups[0]);
  function accessible(key){
    const x=host.person(key),j=visibleGroup(),known=j&&j.labels[key]!==undefined;
    if(!x||known&&!feed.facts().online(j,key))return;
    // Opening a verified remote pane does not make it a project contact.
    if(x.available!==false||x.native&&host.person(x.native)?.origin===key||known&&x.kind==='terminal'&&x.host!=='mac'&&x.state!=='locked')return x;
  }
  async function visit(key,beside){
    if(!accessible(key))return host.notify('原对话暂时不可用，往来仍保留在这里。');
    if(!await host.open(key,undefined,beside?{add:true}:undefined))return host.notify('这段对话暂时无法打开。');
    if(visible())MioSide.revealConversation();
  }
  function pick(key){
    const position=captureList();
    selected=key;
    for(const row of ui.rest.querySelectorAll('.mbr-other'))row.ariaPressed=String(row.memberKey===key);
    paintFocus();filter();restoreList(position);draw();settle();
  }
  async function forget(away,id){
    const at=owner,group=manual?.id,focused=context()?.id;
    await host.forget(away);
    if(visible()&&owner===at&&manual?.id===group&&context()?.id===focused&&selected===id)pick(null);
  }
  function paintFocus(){
    const {node,button}=host;
    ui.focus.replaceChildren();ui.focus.hidden=!selected;
    if(!selected)return;
    const facts=feed.facts(),j=visibleGroup(),known=j&&j.labels[selected]!==undefined;
    const x=accessible(selected);
    const from=source(),away=!x&&from&&host.roster(from).find(p=>p.id===selected);
    const name=known?facts.name(j,selected):x?.alias||x?.title||away?.alias||away?.title||'';
    const inviter=from?.invitedBy===selected||away?.inviter;
    const about=node('span','mbr-about');
    about.append(node('b','',name));
    const last=[...sections].reverse().flatMap(s=>[...s.events].reverse()).find(e=>e.kind==='ask'&&e.to===selected);
    const text=x?.title!==name&&x?.title||x?.description||last?.gist;
    const slot=window.MioTalk?.identity(selected)?.slot;
    const info=[slot!==name&&slot,inviter&&'邀请人',text].filter(Boolean).join(' · ');
    if(info){about.title=info;about.append(node('small','',info))}
    const act=node('span','mbr-actions');
    if(x){
      if(selected!==owner){
        act.append(button('打开','',()=>visit(selected),true));
        if(window.MioTalk)act.append(button('在旁边打开','columns-2',()=>visit(selected,true),true));
      }
      if(selected!==owner&&x.pinned&&host.canMention())act.append(button('问一句','',()=>host.mention(x),true));
      if(x.pinned)act.append(button('编辑成员','pencil-line',()=>host.edit(x.id)));
    }else{
      const id=selected,groupId=known?j.id:away?.groupId;
      if(host.savedPeer?.(id,groupId)){
        about.append(node('small','','原对话已断开，接回后可继续协作。'));
        const resume=button(connecting.has(id)?'接回中…':'接回','',async()=>{
          connecting.add(id);paintFocus();
          try{await host.reconnectPeer(id,groupId)}
          finally{
            connecting.delete(id);
            if(visible()&&selected===id)refresh();
          }
        },true);
        resume.disabled=connecting.has(id);act.append(resume);
      }else about.append(node('small','','原对话暂时不可用'));
      // An inviter who was never kept as a member has nothing to let go of.
      if(away?.contact)act.append(button('不再保留','',()=>forget(away,id),true));
    }
    ui.focus.append(about,act);
  }
  function paintRest(){
    const {node,button,face}=host,x=source();
    const taking=new Set(shown?picture(shown).people:[]);
    const current=x&&host.person(x.id);
    const others=x?[...(current?.team||x.pinned?[current||x]:[]),...host.roster(x)].filter(p=>!taking.has(p.id)):[];
    // Before the first request there is no call tree. Keep the real group
    // members reachable, even when nobody has handed them a task yet.
    if(manual){
      const group=visibleGroup(),facts=feed.facts();
      if(group)for(const id of Object.keys(group.labels)){
        if(taking.has(id))continue;
        const current=facts.live(group,id);
        others.push({id,provider:id.split(':')[0],...(current&&host.person(id)),title:facts.name(group,id),available:!!current});
      }
    }
    if(!current?.team&&others[1]?.inviter)others.unshift(others.splice(1,1)[0]);
    const empty=!sections.length;
    const canPin=x&&!x.pinned&&x.kind!=='draft'&&!host.pinReason(x);
    const mark=JSON.stringify([owner,MioPeople.style(),!!x,x?.pinned,canPin,x?.title,x?.disconnected,empty,current?.team,others.map(p=>[p.id,p.alias,p.title,p.avatar,p.look,p.mark,p.slot,p.team,p.available,p.description,p.inviter])]);
    if(ui.rest.mark===mark)return;
    ui.rest.mark=mark;ui.rest.replaceChildren();
    ui.rest.classList.toggle('mbr-roomy',empty);
    let outside=false;
    for(const p of others){
      if(current?.team&&!outside&&p.team!==current.team&&p.groupId!==current.team){
        outside=true;
        ui.rest.append(node('small','mbr-project-others','其他项目成员'));
      }
      const el=node('div','mbr-other');
      const name=p.alias||p.title;
      const about=[p.slot!==name&&p.slot,p.inviter&&'邀请人',p.description||name!==p.title&&p.title].filter(Boolean).join(' · ');
      el.title=el.ariaLabel=[name,about].filter(Boolean).join(' · ');
      el.ariaPressed=String(selected===p.id);el.classList.toggle('mbr-away',p.available===false);
      const words=node('span',empty?'':'mbr-label');
      words.append(node('b','',name));
      const note=p.available===false&&host.savedPeer?.(p.id,p.groupId)?'可接回':p.inviter?'邀请人':empty?about:'';
      if(note)words.append(node('small','',note));
      el.append(face(p,empty?28:22),words);
      el.memberKey=p.id;bindMember(el,p.id);
      ui.rest.append(el);
    }
    if(!x)return;
    if(x.host!=='mac'){
      if(x.disconnected)ui.rest.append(node('span','mbr-state','工作站已断开，接回后显示往来'));
      else if(empty)ui.rest.append(button('交代任务','share-2',()=>MioBoard.assign(),true));
      return;
    }
    if(x.cwd){
      // Nobody here yet. Say what a member is for before asking for one.
      if(empty&&!others.length){
        const hello=node('div','mbr-hello'),faces=node('div','mbr-hello-faces');
        faces.ariaHidden='true';
        faces.append(...[['lilac','claude'],['azure','codex'],['peach','agy']].map(([avatar,provider])=>
          MioPeople.portrait(MioPeople.style()==='portrait'?{avatar,provider}:{provider},38)));
        hello.append(faces,node('b','','找个搭档'),node('p','','答复会回到这段对话'));
        ui.rest.append(hello);
      }
      const add=button('添加成员','plus',()=>host.invite(x,add),true);
      add.classList.add('mbr-add');
      ui.rest.append(add);
      if(canPin)ui.rest.append(button('把这段对话设为成员','users',()=>host.pin(x),empty));
    }
  }

  // Several members stopped by the same thing are one piece of news. Say the
  // reason once and keep each member's own way on beside their name.
  function gather(events){
    const same=new Map(),out=[];
    for(const e of events){
      const id=e.kind==='state'&&e.r.state==='failed'&&!e.members&&e.gist;
      if(!id){out.push(e);continue}
      const first=same.get(id);
      if(first){first.items.push(e);first.at=Math.max(first.at,e.at);continue}
      const row={...e,items:[e]};
      same.set(id,row);out.push(row);
    }
    return out.map(e=>!e.items?e:e.items.length<2?e.items[0]:
      {...e,key:e.key+'+',kind:'failures',members:e.items.map(x=>x.from)});
  }
  function failures(s,e){
    const {node,button}=host,facts=feed.facts(),j=s.j;
    const row=node('div','mbr-row mbr-failures');row.dataset.key=e.key;row.at=e.at;row.section=s;
    row.people=e.members;row.dataset.kind=e.kind;
    const card=node('div','mbr-card'),head=node('div','mbr-card-head');
    head.append(node('b','',e.items.length+' 位成员未完成'),node('time','',clock(e.at)));
    card.append(head,node('p','',e.gist));
    for(const {from,r} of e.items){
      const line=node('div','mbr-card-line');line.member=from;
      const name=node('span','',facts.name(j,from));name.title=name.textContent;
      line.append(facts.portrait(j,from,22),name);
      const retry=facts.action(j,r);
      if(retry)line.append(retry);
      if(from!==owner&&facts.online(j,from)){
        const go=button('查看原对话','arrow-right',()=>visit(from));go.classList.add('mbr-card-go');
        go.ariaLabel='查看'+name.textContent+'的原对话';line.append(go);
      }
      card.append(line);
    }
    row.append(card);
    return row;
  }
  function line(s,e,previous){
    if(e.kind==='failures')return failures(s,e);
    const {node,button}=host,facts=feed.facts(),j=s.j,name=k=>k?facts.name(j,k):'你';
    const row=node('div','mbr-row');row.dataset.key=e.key;row.at=e.at;row.section=s;
    row.people=[e.from,e.to,...(e.members||[])];row.dataset.kind=e.kind;
    const same=previous&&previous.from===e.from&&(e.at===Infinity||e.at-previous.at<180000);
    const side=node('span','mbr-side'),body=node('div','mbr-body');
    if(!same){
      side.append(e.from?facts.portrait(j,e.from,24):DualIcon('circle-user-round',20));
      const by=node('div','mbr-by');by.append(node('b','',name(e.from)));
      if(e.at!==Infinity)by.append(node('time','',clock(e.at)));
      body.append(by);
    }
    row.append(side,body);
    if(e.kind==='state'){
      const r=e.r;
      const p=node('p','mbr-doing',e.gist);p.dataset.state=r.state;body.append(p);
      const retry=facts.action(j,r);
      if(retry)body.append(retry);
      const proof=facts.evidence(j,r);if(proof)body.append(proof);
      if(['failed','attention'].includes(r.state)&&r.to!==owner&&facts.online(j,r.to))
        body.append(button(r.state==='attention'?'去处理':'查看原对话','arrow-right',()=>visit(r.to),true));
      return row;
    }
    const words=node('span');
    if(e.kind==='ask'&&e.to)words.append(node('i','',(e.r.repeatOf?'重新提交给 ':'@')+name(e.to)),' ');
    if(e.kind==='note')words.append(node('i','','共享资料'),' ');
    words.append(e.gist||'（没有文字内容）');
    // The gist is often the whole message. Only offer to open what is longer.
    const actions=e.kind==='answer'?[facts.evidence(j,e.r),facts.action(j,e.r)].filter(Boolean):[];
    if(!e.text||e.text.trim()===e.gist){const p=node('p');p.append(words);body.append(p,...actions);return row}
    const more=node('details'),summary=node('summary');summary.append(words);
    const full=node('div','mbr-full');more.append(summary,full);
    const fill=()=>{
      if(full.childElementCount)return;
      full.append(MioBoard.prose(e.text));
      const tools=node('div','mbr-tools'),x=facts.live(j,e.from);
      const copy=button('复制','copy',async()=>{await copyTextToClipboard(e.text);DualView.copyFeedback(copy)});
      if(e.kind==='answer'&&x?.pinned&&e.from!==owner&&host.canMention())tools.append(button('追问','',()=>host.mention(x),true));
      tools.append(copy);full.append(tools);
    };
    if(opened.has(e.key)){more.open=true;fill()}
    more.ontoggle=()=>{if(!more.isConnected)return;if(more.open){opened.add(e.key);fill()}else opened.delete(e.key)};
    body.append(more,...actions);
    return row;
  }
  function visibleRows(top){
    const bottom=top+ui.list.clientHeight;
    return [...viewport].map(row=>({row,rect:row.getBoundingClientRect()}))
      .filter(({rect})=>rect.bottom>top&&rect.top<bottom).sort((a,b)=>a.rect.top-b.rect.top);
  }
  function captureList(){
    const list=ui.list,top=list.getBoundingClientRect().top;
    const end=list.scrollHeight-list.scrollTop-list.clientHeight<28;
    const first=visibleRows(top)[0];
    return {end,key:first?.row.dataset.key,offset:first&&first.rect.top-top,scroll:list.scrollTop};
  }
  function restoreList(position){
    const list=ui.list;
    if(position.end){list.scrollTop=list.scrollHeight;return}
    const row=rows.get(position.key);
    if(row){const delta=row.getBoundingClientRect().top-list.getBoundingClientRect().top-position.offset;if(Math.abs(delta)>=1)list.scrollTop+=delta}
    else list.scrollTop=position.scroll;
  }
  function paintList(){
    const {node,button}=host,facts=feed.facts(),list=ui.list;
    const position=captureList(),old=new Map([...list.children].map(el=>[el.dataset.key,el])),next=[];
    const rowMark=(s,e,previous)=>JSON.stringify([e.key,e.at,e.gist,e.text,e.from,e.to,e.members,e.r?.state,e.r?.files?.count,e.r?.issueCode,e.r?.repeatOf,e.r?.retryableTask,e.r?.retryableReturn,
      previous?.from,previous?.at,facts.badge(s.j,e.from||e.to),e.to&&facts.badge(s.j,e.to),
      e.items?.map(x=>[x.key,x.at,x.r.retryableTask,x.r.repeatOf,facts.badge(s.j,x.from)])]);
    function keep(key,mark,create){
      let el=old.get(key);
      if(!el||el.mark!==mark){el=create();el.dataset.key=key;el.mark=mark}
      next.push(el);return el;
    }
    if(facts.more)keep('older','older',()=>button('更早的往来','',()=>feed.facts().older(),true));
    for(const s of sections){
      const first=s.events[0];
      const label=s.title===first?.gist||s.title===first?.text?'':s.title;
      const title=keep('topic:'+s.key,label+'|'+s.at,()=>{
        const el=button(s.title||'一次往来','',()=>{
          pinned=pinned?.key===s.key?null:sections.find(t=>t.key===s.key);
          if(!pinned)list.scrollTop=list.scrollHeight;
          settle();
        });
        el.className='mbr-topic';
        el.replaceChildren(...(label?[node('span','',label)]:[]),node('time','',clock(s.at)));
        return el;
      });
      s.topic=title;
      let previous;
      for(const e of gather(s.events)){
        const row=keep(e.key,rowMark(s,e,previous),()=>line(s,e,previous));
        row.section=s;previous=e;
      }
    }
    const wanted=new Set(next);
    for(const el of [...list.children])if(!wanted.has(el))el.remove();
    for(let i=0;i<next.length;i++)if(list.children[i]!==next[i])list.insertBefore(next[i],list.children[i]||null);
    filter();
    restoreList(position);
  }
  function filter(){
    const used=new Set(),next=new Map();
    for(const row of ui.list.querySelectorAll('.mbr-row')){
      row.hidden=!!selected&&!row.people.includes(selected);
      if(!row.hidden){
        used.add(row.section);next.set(row.dataset.key,row);
        if(rows.get(row.dataset.key)!==row)rowSight.observe(row);
      }
    }
    for(const [key,row] of rows)if(next.get(key)!==row){rowSight.unobserve(row);viewport.delete(row)}
    rows=next;
    for(const s of sections)if(s.topic)s.topic.hidden=!!selected&&!used.has(s);
  }
  // The reading line moves down the list as it scrolls, so its first and
  // last entries can both be reached. That line is the moment on show.
  function settle(){
    if(frame)return;
    frame=requestAnimationFrame(()=>{
      frame=0;
      if(!visible())return;
      const list=ui.list,now=sections.at(-1);
      let next=now,t=Infinity,row;
      if(pinned){
        next=pinned;
      }else if(list.scrollHeight-list.scrollTop-list.clientHeight>=28){
        const read=list.scrollTop/Math.max(1,list.scrollHeight-list.clientHeight);
        const top=list.getBoundingClientRect().top,edge=top+list.clientHeight*read;
        const onScreen=visibleRows(top);
        row=(onScreen.findLast(({rect})=>rect.top<=edge)||onScreen[0])?.row;
        if(!row&&rows.size)return;
        if(row){next=row.section;t=row.at}
      }
      const changed=shown?.key!==next?.key;
      if(!drawPending&&!changed&&reading===row&&moment===t)return;
      const position=captureList();
      drawPending=false;reading=row;
      shown=next;moment=t;
      const past=t!==Infinity||next!==now;
      ui.past.hidden=!past;
      if(past)ui.when.textContent=(t===Infinity?clock(next.at):clock(t))+' 时';
      ui.panel.classList.toggle('mbr-then',past);
      ui.scene.hidden=!shown?.batch.requests.length;
      paintAides();
      if(topic!==shown?.topic){
        if(topic)topic.ariaCurrent='false';
        topic=shown?.topic;
        if(topic)topic.ariaCurrent='true';
      }
      if(changed)paintRest();
      draw();
      // The picture may have grown and taken room from the newest line.
      if(!past&&position.end)list.scrollTop=list.scrollHeight;
      else if(past)restoreList(position);
    });
  }
  function paint(){
    if(!visible())return;
    const position=captureList();
    sections=read();
    // First paint can precede the asynchronous trail for the newly focused pane.
    const returning=restoring&&sections.length;
    if(returning){
      selected=restoring.selected;
      pinned=sections.find(s=>s.key===restoring.topic);
      for(const key of restoring.opened)opened.add(key);
      Object.assign(position,restoring.position);
      restoring=null;
    }else if(pinned)pinned=sections.find(s=>s.key===pinned.key);
    const latest=sections.at(-1);
    const aides=(source()?.helpers||[]).filter(h=>h.state==='working').length;
    const roots=latest?.batch.roots;
    const requests=roots?.length===1&&roots[0].children.length?roots[0].children:roots;
    const progress=requests?.length>1?MioBoard.exchanges.progress(requests.map(item=>item.row)):'';
    const running=aides+(requests?.filter(x=>x.row.state==='working').length||0);
    const waiting=!running&&requests?.length&&requests.every(({row})=>row.state==='submitted'&&row.mail==='inbox')&&
      feed.facts().status(latest.j,requests[0].row);
    const hasPending=latest&&[...latest.j.rows.values()].some(r=>busy.includes(r.state));
    shown=sections.find(s=>s.key===shown?.key)||latest;
    const current=host.person(owner);
    const team=manual||host.rounds.get(current?.team);
    const away=team?.reconnect?.length||0;
    const count=(manual?.ids.length??current?.teamSize??0)+away;
    const size=count>1?'本组 '+count+' 人'+(away?' · '+away+' 人可接回':''):'';
    ui.state.textContent=latest?.j.paused?'已暂停':waiting||progress||(running?running+' 项正在做':size);
    ui.hold.hidden=!!manual||!latest||latest.j.phase==='stopped'||!hasPending&&!latest.j.paused;
    const label=latest?.j.paused?'继续':'暂停';
    if(ui.hold.title!==label){ui.hold.title=ui.hold.ariaLabel=label;ui.hold.replaceChildren(DualIcon(latest?.j.paused?'play':'pause',16))}
    paintList();paintAides();paintRest();paintFocus();
    drawPending=true;
    restoreList(position);settle();
  }

  // Follow whichever conversation has the focus, including a split pane.
  function follow(){
    if(!visible()||pending)return;
    pending=requestAnimationFrame(()=>{pending=0;refresh()});
  }
  function refresh(){
    if(!visible())return;
    if(manual&&(selectedAt!==context()?.id||!MioBoard.exchanges.get(manual.id)))clearGroup();
    const x=source();
    const key=manual?'group:'+manual.id:x?.id;
    if(key!==owner){
      if(owner&&sections.length){
        bookmarks.set(owner,{selected,opened:[...opened],topic:pinned?.key,position:captureList()});
        if(bookmarks.size>32)bookmarks.delete(bookmarks.keys().next().value);
      }
      owner=key;restoring=bookmarks.get(owner);bookmarks.delete(owner);
      selected=pinned=shown=null;moment=Infinity;sections=[];
      opened.clear();nodes.clear();ui.scene.replaceChildren();ui.list.replaceChildren();ui.rest.mark=null;
    }
    const choices=groups().filter(g=>!x||g.ids.includes(x.id)||g.offline.includes(x.id));
    if(manual&&!choices.some(g=>g.id===manual.id))choices.unshift(manual);
    // Only offer explicit group records relevant to the focused conversation.
    const picker=ui.picker,labels=MioBoard.exchanges.groupNames(choices);
    const entries=choices.map((j,i)=>[j.id,labels[i]]);
    if(context())entries.unshift(['','当前对话']);
    const mark=JSON.stringify(entries);
    if(picker.mark!==mark){
      picker.mark=mark;
      picker.replaceChildren(...entries.map(([value,label])=>new Option(label,value)));
    }
    picker.hidden=!manual&&!choices.length;
    picker.value=manual?.id||'';
    ui.menu.hidden=!manual;
    // Conversations already fetched the trail to display their work. Observe
    // that ledger directly. Only a terminal or an explicit group needs its own.
    const timeline=!manual&&host.timeline?.();
    const next=timeline&&timeline.facts().owner===x?.id?timeline:independent;
    if(feed!==next){
      feed?.observe(null);
      feed=next;
      if(timeline===feed)feed.observe(follow);
    }
    if(manual){
      ui.send.hidden=manual.paused||MioBoard.exchanges.ended(manual);
      ui.send.title=ui.send.ariaLabel=manual.draft?'编辑草稿':'交代任务';
      const latest=MioBoard.exchanges.get(manual.id);
      if(!loading&&(independent.facts().groups[0]?.id!==manual.id||latest.version>manual.version))load(latest);
    }else{
      ui.send.hidden=true;
      if(feed===independent)feed.sync(host.rounds);
    }
    paint();
  }
  async function load(j){
    const ticket=loading={};
    try{
      const data=await MioBoard.exchanges.detail(j.id);
      if(ticket!==loading)return;
      manual=data;
      ui.send.title=ui.send.ariaLabel=data.draft?'编辑草稿':'交代任务';
      ui.menu.controls?.update(data);
      independent.group(data);
    }catch(e){if(ticket===loading)host.notify(e)}
    finally{if(ticket===loading)loading=null}
  }
  function clearGroup(){
    if(!manual)return;
    manual=loading=null;
    ui.menu.open=false;
    independent.group(null);
  }
  function leaveGroup(){
    if(!manual)return;
    clearGroup();
    if(visible()){
      if(context())refresh();
      else MioSide.close();
    }
  }
  function group(j){
    clearGroup();
    selectedAt=context()?.id;
    manual=MioBoard.exchanges.get(j.id);
    open();
  }
  function setup(options){
    host=options;context=options.source;
    independent=MioTimeline({...options,passive:true,read:()=>source(),input:document.createElement('input'),citations:new Map(),followUp(){}});
    independent.listen(paint);
    setInterval(updateTimes,15000);
    MioSide.register('members',{
      enabled:()=>!!context()||groups().length>0,
      preferFiles(){
        const x=context();
        if(!x||x.pinned||host.roster(x).length)return false;
        const trail=host.timeline?.()?.facts();
        return !(trail?.owner===x.id&&trail.groups.length)&&
          !groups().some(g=>g.ids.includes(x.id)||g.offline.includes(x.id));
      },
      open:from=>context()||manual?open(from):group(groups().at(-1)),
      follow,release(){
        clearGroup();feed?.observe(null);feed=null;
        rowSight?.disconnect();rows.clear();viewport.clear();reading=topic=undefined;
      }
    });
  }
  const visible=()=>MioSide.current()==='members';
  function open(from){
    const first=!ui;
    ui||=build();
    MioSide.present('members',ui.panel,from);
    refresh();
    if(first)ui.list.scrollTop=ui.list.scrollHeight;
    settle();
  }
  return {setup,group,showing,leaveGroup};
})();
