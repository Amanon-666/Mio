// Who is helping the open conversation, drawn from calls that really happened.
// Nothing here is arranged by hand. The exchange below is also the timeline:
// scrolling back through it returns the picture above to that moment.
window.MioMembers=(()=>{
  const root=document.documentElement;
  const calm=matchMedia('(prefers-reduced-motion: reduce)');
  const busy=['queued','sending','submitted','working','attention'];
  let host,ui,feed,anchor,owner,sections=[],selected,pinned,moment=Infinity,shown,frame=0,pending=0,first=true;
  const seen=new Set(),opened=new Set(),nodes=new Map(),links=new Map();
  // Only retain the reading position and disclosure keys, never a transcript.
  const bookmarks=new Map();
  let restoring;

  const clock=at=>{
    const d=new Date(at),time=d.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false});
    return d.toDateString()===new Date().toDateString()?time:(d.getMonth()+1)+'月'+d.getDate()+'日 '+time;
  };
  function shape(tag,attrs){
    const el=document.createElementNS('http://www.w3.org/2000/svg',tag);
    for(const [k,v] of Object.entries(attrs))el.setAttribute(k,v);
    return el;
  }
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
    head.append(node('h2','','成员'),state,past,hold,button('收起成员','x',close));
    const scene=node('div','mbr-scene'),lines=shape('svg',{class:'mbr-lines','aria-hidden':'true'}),stage=node('div','mbr-stage');
    scene.append(lines,stage);
    const rest=node('div','mbr-rest'),focus=node('div','mbr-focus'),list=node('div','mbr-list');
    list.tabIndex=0;list.ariaLabel='往来';
    list.onscroll=settle;
    const unpin=()=>{if(pinned){pinned=null;settle()}};
    list.addEventListener('wheel',unpin,{passive:true});
    list.addEventListener('touchstart',unpin,{passive:true});
    list.addEventListener('keydown',e=>{if(['ArrowUp','ArrowDown','PageUp','PageDown','Home','End',' '].includes(e.key)&&e.target===list)unpin()});
    list.addEventListener('pointerdown',e=>{if(e.target===list)unpin()});
    const grip=node('div','mbr-grip');
    grip.tabIndex=0;grip.role='separator';grip.ariaOrientation='vertical';grip.ariaLabel='调整成员栏宽度';
    const size=w=>root.style.setProperty('--mbr-width',Math.round(Math.max(300,Math.min(w,innerWidth*.46)))+'px');
    grip.onpointerdown=e=>{if(e.button===0)grip.setPointerCapture(e.pointerId)};
    grip.onpointermove=e=>{if(grip.hasPointerCapture(e.pointerId))size(innerWidth-e.clientX)};
    grip.ondblclick=()=>root.style.removeProperty('--mbr-width');
    grip.onkeydown=e=>{
      if(!['ArrowLeft','ArrowRight'].includes(e.key))return;
      e.preventDefault();size(panel.offsetWidth+(e.key==='ArrowLeft'?24:-24));
    };
    panel.append(grip,head,scene,aides,rest,focus,list);
    panel.onkeydown=e=>{
      if(e.key!=='Escape'||e.isComposing)return;
      e.preventDefault();e.stopPropagation();
      close();
    };
    document.body.append(panel);
    const watch=new ResizeObserver(()=>{if(visible()){const position=captureList();draw();restoreList(position)}});watch.observe(scene);
    return {panel,state,hold,scene,lines,stage,aides,past,when,rest,focus,list,watch};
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
        own.push({key:j.id+'/'+key,j,batch,at:lead.created||lead.at,events:[],channels:new Set(batch.requests.map(x=>x.row.channel).filter(Boolean)),
          title:lead.summary||MioBoard.brief(lead.task||'',false,46)});
      }
      for(const s of own)for(const item of s.batch.requests){
        const r=item.row,from=r.direct||!r.from?'':r.from;
        s.events.push({key:j.id+r.no+'?',at:r.created||r.at,from,to:r.to,text:r.task||'',gist:r.summary||MioBoard.brief(r.task||'',false,90),r,kind:'ask'});
        if(r.state==='done')s.events.push({key:j.id+r.no+'!',at:r.at,from:r.to,to:from,text:r.text||'',gist:MioBoard.brief(r.text||'',true,130),r,kind:'answer'});
        else s.events.push({key:j.id+r.no+'!',at:busy.includes(r.state)&&r.state!=='attention'?Infinity:r.at,from:r.to,to:from,r,kind:'state',waiting:item.children.filter(c=>busy.includes(c.row.state)).map(c=>c.row.to)});
        if(item.wake&&['failed','attention'].includes(item.wake.state)&&!r.returnedAt)
          s.events.push({key:j.id+item.wake.no+'~',at:item.wake.at,from:r.to,to:from,r:item.wake,kind:'state'});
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
    // First contact decides the level, so a later question back up the tree
    // bends around instead of moving anyone.
    const level=new Map();
    for(const {row:r} of s.batch.requests){
      const from=r.direct||!r.from?'':r.from;
      if(!level.has(from))level.set(from,0);
      if(!level.has(r.to))level.set(r.to,level.get(from)+1);
    }
    return {people,edges:[...edges.values()],level};
  }
  function standing(s,p,key,t){
    const incoming=s.batch.requests.filter(x=>x.row.to===key&&stateAt(x.row,t)!=='future');
    const coming=incoming.findLast(x=>stateAt(x.row,t)==='attention')||incoming.findLast(x=>busy.includes(stateAt(x.row,t)))||incoming.at(-1);
    const asked=p.edges.filter(e=>e.from===key).flatMap(e=>e.rows);
    const pending=asked.filter(r=>busy.includes(stateAt(r,t)));
    if(!key)return {state:'self',text:''};
    if(!coming&&p.edges.some(e=>e.to===key))return {state:'future',text:''};
    const now=coming&&stateAt(coming.row,t);
    if(now==='attention')return {state:now,text:'等你'};
    if(pending.length)return {state:'waiting',text:'在等 '+new Set(pending.map(r=>r.to)).size+' 位'};
    if(now==='failed')return {state:now,text:MioBoard.outcome(coming.row)};
    if(now==='stopped')return {state:now,text:'已停止'};
    // What they are on right now beats a word for being busy.
    if(now==='working')return {state:now,text:t===Infinity&&feed.facts().live(s.j,key)?.progress||'正在做',since:t===Infinity&&coming.row.acceptedAt};
    if(busy.includes(now))return {state:'queued',text:s.j.paused&&t===Infinity?'已暂停':'排队'};
    const merging=t===Infinity&&s.batch.requests.some(x=>x.wake?.to===key&&['submitted','working'].includes(x.wake.state));
    return merging?{state:'working',text:'正在汇总'}:{state:'done',text:''};
  }

  const spent=ms=>ms<60000?'不到 1 分钟':ms<3600000?Math.floor(ms/60000)+' 分钟':Math.floor(ms/3600000)+' 小时 '+Math.floor(ms%3600000/60000)+' 分';
  // Work this conversation handed to its own assistants. They have no lasting
  // seat, so they get a line while they matter rather than a portrait.
  function paintAides(){
    const {node,face}=host,rows=[...(host.source()?.helpers||[])].sort((a,b)=>(b.state==='working')-(a.state==='working')||b.at-a.at);
    ui.aides.hidden=!rows.length||ui.panel.classList.contains('mbr-then');
    const words={working:'正在做',done:'已完成',failed:'没有完成',stopped:'已停止',unknown:'结果没有取回'};
    const mark=JSON.stringify(rows.map(h=>[h.id,h.state,h.title,h.state==='working'&&spent(Date.now()-h.at)]));
    if(ui.aides.mark===mark)return;
    ui.aides.mark=mark;
    ui.aides.replaceChildren(...rows.slice(0,6).map(h=>{
      const el=node('div','mbr-aide');el.dataset.state=h.state;
      const about=node('span');
      about.append(node('b','',h.title||h.name),node('small','',[h.name,words[h.state]||words.unknown,h.state==='working'?spent(Date.now()-h.at):h.ended?'用时 '+spent(h.ended-h.at):''].filter(Boolean).join(' · ')));
      about.title=h.title;
      el.append(face({provider:h.provider},22),about);
      return el;
    }));
    if(rows.length>6)ui.aides.append(node('small','mbr-aide-more','另有 '+(rows.length-6)+' 项'));
  }

  function person(s,key){
    const {node}=host,el=node('div','mbr-node');
    el.role='button';el.tabIndex=key?0:-1;
    const portrait=node('span','mbr-face'),name=node('b'),status=node('small');
    el.append(portrait,name,status);
    if(key){
      el.onclick=()=>pick(selected===key?null:key);
      el.ondblclick=()=>visit(key);
      el.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();pick(selected===key?null:key)}};
      host.drag?.(el,{id:key});
    }
    ui.stage.append(el);
    return {el,portrait,name,status};
  }
  function draw(){
    if(!ui||!shown||ui.panel.hidden)return;
    const s=shown,facts=feed.facts(),p=picture(s),width=ui.scene.clientWidth;
    if(!width)return;
    const rows=[],columns=Math.max(2,Math.floor(width/92)),place=new Map();
    for(let depth=0;depth<=Math.max(...p.level.values());depth++){
      const tier=p.people.filter(k=>p.level.get(k)===depth);
      const above=k=>{const e=p.edges.find(e=>e.to===k&&place.has(e.from));return e?place.get(e.from).x:0};
      tier.sort((a,b)=>above(a)-above(b));
      while(tier.length){
        const part=tier.splice(0,columns),cell=Math.min(116,width/part.length);
        part.forEach((k,i)=>place.set(k,{x:width/2+(i-(part.length-1)/2)*cell,y:rows.length*106,cell,row:rows.length}));
        rows.push(part);
      }
    }
    // One person after another reads as a sentence, in a third of the room.
    const chain=rows.length>1&&rows.length<4&&rows.every(row=>row.length===1);
    if(chain)rows.forEach(([k],i)=>place.set(k,{x:width*(i+.5)/rows.length,y:0,cell:width/rows.length,row:0}));
    // Two people in one row are joined directly only when nobody sits between.
    const apart=(a,b)=>a.row===b.row&&Math.abs(a.x-b.x)>a.cell*1.5;
    const rise=p.edges.some(e=>!place.get(e.from).row&&apart(place.get(e.from),place.get(e.to)))?16:0;
    if(rise)for(const at of place.values())at.y+=rise;
    const height=rise+(chain?88:Math.max(0,rows.length*106-22));
    ui.stage.style.height=height+'px';
    ui.lines.setAttribute('viewBox','0 0 '+width+' '+height);ui.lines.style.height=height+'px';
    const kept=new Set(),inviter=host.source()?.invitedBy;
    for(const key of p.people){
      const id=s.j.id+'|'+key,at=place.get(key);kept.add(id);
      if(!nodes.has(id))nodes.set(id,person(s,key));
      const n=nodes.get(id),now=standing(s,p,key,moment);
      // What someone is doing comes first. At rest the inviter is named as such.
      if(key&&key===inviter&&!now.text&&now.state!=='future')now.text='邀请人';
      const look=key?facts.badge(s.j,key):'me';
      if(n.look!==look){
        n.look=look;n.name.textContent=key?facts.name(s.j,key):'你';
        n.portrait.replaceChildren(key?facts.portrait(s.j,key,36):DualIcon('circle-user-round',24));
      }
      n.el.dataset.state=now.state;n.status.textContent=now.text;
      at.foot=at.y+(now.text?77:62);
      n.el.ariaPressed=String(selected===key&&!!key);
      n.el.ariaLabel=n.name.textContent+(now.text?'，'+now.text:'');
      n.el.classList.toggle('mbr-dim',!!selected&&selected!==key&&!p.edges.some(e=>e.from===key&&e.to===selected||e.to===key&&e.from===selected));
      Object.assign(n.el.style,{left:Math.round(at.x)+'px',top:at.y+'px',width:Math.min(chain?140:104,at.cell-4)+'px'});
      n.el.title=[n.name.textContent,now.text,now.since&&spent(Date.now()-now.since)].filter(Boolean).join(' · ');
    }
    for(const [id,n] of nodes)if(!kept.has(id)){n.el.remove();nodes.delete(id)}
    // Once people wrap, finished calls would run around everyone else's
    // portrait. Keep the live ones, and show the rest for a chosen member.
    ui.lines.classList.toggle('mbr-crowded',p.people.length>6&&!selected);
    const drawn=new Set(),pulses=[];
    for(const e of p.edges){
      const id=s.key+'|'+e.id,a=place.get(e.from),b=place.get(e.to);drawn.add(id);
      if(!links.has(id)){
        const group=shape('g',{}),path=shape('path',{class:'mbr-line'}),tip=shape('path',{class:'mbr-tip'}),count=shape('text',{class:'mbr-count'});
        group.append(path,tip,count);ui.lines.append(group);links.set(id,{group,path,tip,count});
      }
      const l=links.get(id);
      let d,x=b.x,y=b.y-3,turn=0,flat=0;
      const side=b.x>=a.x?1:-1;
      if(a.row!==b.row){
        // Between rows, a line stays in the gap below the names. A question
        // back up runs beside the one that came down, never over it.
        const way=b.row>a.row?1:-1,from=a.x+(way>0?0:side*-9),top=way>0?a.foot:a.y-3;
        if(way<0){x=b.x+side*-9;y=b.foot;turn=180}
        const bend=(y-top)*.55;
        if(b.row===a.row+way)d=`M${from} ${top}C${from} ${top+bend} ${x} ${y-bend} ${x} ${y}`;
        else{
          const inset=way>0?5:11,rail=x<width/2?inset:width-inset;
          d=`M${from} ${top}C${from} ${top+way*14} ${rail} ${top+way*6} ${rail} ${top+way*20}V${y-way*20}C${rail} ${y-way*6} ${x} ${y-way*14} ${x} ${y}`;
        }
      }else if(apart(a,b)){
        // Over the heads of whoever sits between, crown to crown.
        const out=a.x+side*9,lift=side>0?17:11;
        x=b.x-side*3;
        d=`M${out} ${y}C${out} ${y-lift} ${x} ${y-lift} ${x} ${y}`;
      }else{
        // Neighbours: there and back bow apart from each other.
        const out=a.x+side*26,bow=side*-4;
        x=b.x-side*26;y=b.y+(side>0?18:25);flat=side;
        turn=Math.atan2(-bow,(x-out)/2)*180/Math.PI-90;
        d=`M${out} ${y}Q${(out+x)/2} ${y+bow} ${x} ${y}`;
      }
      if(l.d!==d){
        l.d=d;l.path.setAttribute('d',d);
        l.at=`translate(${x} ${y}) rotate(${turn})`;
      }
      const states=e.rows.map(r=>stateAt(r,moment)),known=states.filter(v=>v!=='future').length;
      l.group.dataset.state=!known?'future':states.at(-1)==='failed'?'failed':states.includes('attention')?'attention':
        states.includes('working')?'working':states.some(v=>busy.includes(v))?'queued':'done';
      // A line that never arrived must not end in an arrowhead.
      const broken=l.group.dataset.state==='failed',mid=broken&&l.path.getPointAtLength(l.path.getTotalLength()/2);
      l.tip.setAttribute('d',broken?'M-4 -4L4 4M4 -4L-4 4':'M-3 -5.5L0 0L3 -5.5L0 -4.3Z');
      l.tip.setAttribute('transform',broken?`translate(${mid.x} ${mid.y})`:l.at);
      l.group.classList.toggle('mbr-dim',!!selected&&e.from!==selected&&e.to!==selected);
      l.count.textContent=known>1?'×'+known:'';
      if(known>1){const m=l.path.getPointAtLength(l.path.getTotalLength()/2);l.count.setAttribute('x',m.x+(flat?0:7));l.count.setAttribute('y',m.y+(flat>0?-5:flat?13:4));l.count.setAttribute('text-anchor',flat?'middle':'start')}
      for(const r of e.rows)for(const [mark,ok] of [['>',r.acceptedAt],['<',r.state==='done']]){
        const key=s.j.id+r.no+mark;
        if(!ok||seen.has(key))continue;
        seen.add(key);
        if(!first&&moment===Infinity&&!ui.panel.classList.contains('mbr-then'))pulses.push([l.path,mark==='<']);
      }
    }
    for(const [id,l] of links)if(!drawn.has(id)){l.group.remove();links.delete(id)}
    first=false;
    if(!calm.matches)for(const [path,back] of pulses)travel(path,back);
  }
  // One message, one crossing. Down is a question, up is its answer.
  function travel(path,back){
    const dot=shape('circle',{r:3.5,class:'mbr-dot'}),length=path.getTotalLength(),start=performance.now();
    path.parentNode.append(dot);
    requestAnimationFrame(function step(now){
      const q=Math.max(0,Math.min(1,(now-start)/900)),ease=q<.5?2*q*q:1-(2-2*q)**2/2;
      if(q>=1||!path.isConnected){dot.remove();return}
      const at=path.getPointAtLength(length*(back?1-ease:ease));
      dot.setAttribute('cx',at.x);dot.setAttribute('cy',at.y);
      requestAnimationFrame(step);
    });
  }

  function accessible(key){
    const x=host.person(key),j=shown?.j,known=j&&j.labels[key]!==undefined;
    if(!x||known&&!feed.facts().online(j,key))return;
    // Opening a verified remote pane does not make it a project contact.
    if(x.available!==false||known&&x.kind==='terminal'&&x.host!=='mac'&&x.state!=='locked')return x;
  }
  async function visit(key,beside){
    if(!accessible(key))return host.notify('原对话暂时不可用，往来仍保留在这里。');
    if(!await host.open(key,undefined,beside?{add:true}:undefined))host.notify('这段对话暂时无法打开。');
  }
  function pick(key){
    const position=captureList();
    selected=key;
    paintFocus();paintRest();filter();restoreList(position);draw();settle();
  }
  function paintFocus(){
    const {node,button}=host;
    ui.focus.replaceChildren();ui.focus.hidden=!selected;
    if(!selected)return;
    const facts=feed.facts(),j=shown?.j,known=j&&j.labels[selected]!==undefined;
    const x=accessible(selected);
    const from=host.source(),away=!x&&from&&host.roster(from).find(p=>p.id===selected);
    const name=known?facts.name(j,selected):x?.alias||x?.title||away?.alias||away?.title||'';
    const inviter=from?.invitedBy===selected||away?.inviter;
    const about=node('span','mbr-about');
    about.append(node('b','',name));
    const last=[...sections].reverse().flatMap(s=>[...s.events].reverse()).find(e=>e.kind==='ask'&&e.to===selected);
    const text=x?.description||last?.gist||(x?.title!==name?x?.title:'')||'';
    if(inviter||text)about.append(node('small','',[inviter&&'邀请人',text].filter(Boolean).join(' · ')));
    const act=node('span','mbr-actions');
    if(x){
      if(selected!==owner)act.append(button('打开','',()=>visit(selected),true),button('在旁边打开','columns-2',()=>visit(selected,true),true));
      if(selected!==owner&&x.pinned&&host.canMention())act.append(button('问一句','',()=>host.mention(x),true));
      if(x.pinned)act.append(button('编辑成员','pencil-line',()=>host.edit(x.id)));
    }else{
      about.append(node('small','','原对话暂时不可用'));
      // An inviter who was never kept as a member has nothing to let go of.
      if(away?.contact)act.append(button('不再保留','',async()=>{await host.forget(away);pick(null)},true));
    }
    ui.focus.append(about,act);
  }
  function paintRest(){
    const {node,button,face}=host,x=host.source();
    const taking=new Set(shown?picture(shown).people:[]);
    const others=x?[...(x.pinned?[x]:[]),...host.roster(x)].filter(p=>!taking.has(p.id)):[];
    const index=others.findIndex(p=>p.inviter);
    if(index>0)others.unshift(...others.splice(index,1));
    const empty=!sections.length;
    const canPin=x&&!x.pinned&&x.kind!=='draft'&&!host.pinReason(x);
    const mark=JSON.stringify([owner,!!x,x?.pinned,canPin,x?.title,x?.disconnected,empty,selected,others.map(p=>[p.id,p.alias||p.title,p.avatar,p.available,p.description,p.inviter])]);
    if(ui.rest.mark===mark)return;
    ui.rest.mark=mark;ui.rest.replaceChildren();
    ui.rest.classList.toggle('mbr-roomy',empty);
    if(!x)return;
    for(const p of others){
      const el=node('div','mbr-other');el.role='button';el.tabIndex=0;
      const about=[p.inviter&&'邀请人',p.description].filter(Boolean).join(' · ');
      el.title=el.ariaLabel=[p.alias||p.title,about].filter(Boolean).join(' · ');
      el.ariaPressed=String(selected===p.id);el.classList.toggle('mbr-away',p.available===false);
      el.append(face(p,empty?28:24));
      // Beside a picture of the work, members are portraits only. The inviter
      // keeps a name there, because no line in that picture explains them.
      if(empty||p.inviter){
        const words=node('span',empty?'':'mbr-inviter');words.append(node('b','',p.alias||p.title));
        if(about)words.append(node('small','',empty?about:'邀请人'));
        el.append(words);
      }
      el.onclick=()=>pick(selected===p.id?null:p.id);
      el.ondblclick=()=>visit(p.id);
      el.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();el.click()}};
      host.drag?.(el,{id:p.id});
      ui.rest.append(el);
    }
    if(x.host!=='mac'){
      if(x.disconnected)ui.rest.append(node('span','mbr-state','工作站已断开，接回后显示往来'));
      else if(empty)ui.rest.append(button('交代任务','share-2',()=>MioBoard.assign(),true));
      return;
    }
    if(x.cwd){
      const add=button('添加成员','plus',()=>host.invite(x,add),true);
      add.classList.add('mbr-add');
      if(canPin)ui.rest.append(button('把这段对话设为成员','users',()=>host.pin(x),empty));
      ui.rest.append(add);
    }
  }

  function line(s,e,previous){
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
      const r=e.r,live=facts.live(j,r.to),stuck=['failed','attention'].includes(r.state);
      const text=stuck?facts.describe(r):r.state==='stopped'?'已停止':r.state==='working'?
        e.waiting?.length?'在等 '+[...new Set(e.waiting)].map(name).join('、'):live?.progress||'正在做':
        j.paused&&r.state==='queued'?'已暂停':'等待开始';
      const p=node('p','mbr-doing',text);p.dataset.state=r.state;body.append(p);
      const retry=facts.action(j,r);
      if(retry)body.append(retry);
      const proof=facts.evidence(j,r);if(proof)body.append(proof);
      if(r.state==='attention'&&facts.online(j,r.to))body.append(button('去处理','arrow-right',()=>visit(r.to),true));
      return row;
    }
    const words=node('span');
    if(e.kind==='ask'&&e.to)words.append(node('i','','@'+name(e.to)),' ');
    if(e.kind==='note')words.append(node('i','','共享资料'),' ');
    words.append(e.gist||'（没有文字内容）');
    // The gist is often the whole message. Only offer to open what is longer.
    const proof=e.kind==='answer'&&facts.evidence(j,e.r);
    if(!e.text||e.text.trim()===e.gist){const p=node('p');p.append(words);body.append(p);if(proof)body.append(proof);return row}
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
    body.append(more);
    if(proof)body.append(proof);
    return row;
  }
  function captureList(){
    const list=ui.list,top=list.getBoundingClientRect().top;
    const end=list.scrollHeight-list.scrollTop-list.clientHeight<28;
    const row=[...list.querySelectorAll('.mbr-row:not([hidden])')].find(r=>r.getBoundingClientRect().bottom>top);
    return {end,key:row?.dataset.key,offset:row&&row.getBoundingClientRect().top-top,scroll:list.scrollTop};
  }
  function restoreList(position){
    const list=ui.list;
    if(position.end){list.scrollTop=list.scrollHeight;return}
    const row=[...list.querySelectorAll('.mbr-row:not([hidden])')].find(r=>r.dataset.key===position.key);
    if(row){const delta=row.getBoundingClientRect().top-list.getBoundingClientRect().top-position.offset;if(Math.abs(delta)>=1)list.scrollTop+=delta}
    else list.scrollTop=position.scroll;
  }
  function paintList(){
    const {node,button}=host,facts=feed.facts(),list=ui.list;
    const position=captureList(),old=new Map([...list.children].map(el=>[el.dataset.key,el])),next=[];
    const rowMark=(s,e,previous)=>JSON.stringify([e.key,e.at,e.gist,e.text,e.from,e.to,e.members,e.r?.state,e.r?.files?.count,e.r?.reason,e.r?.recovery,e.r?.retryableTask,e.r?.retryableReturn,
      e.waiting,e.kind==='state'&&facts.live(s.j,e.r.to)?.progress,s.j.paused,previous?.from,previous?.at,facts.badge(s.j,e.from||e.to),e.to&&facts.badge(s.j,e.to)]);
    function keep(key,mark,create){
      let el=old.get(key);
      if(!el||el.mark!==mark){el=create();el.dataset.key=key;el.mark=mark}
      next.push(el);return el;
    }
    if(facts.more)keep('older','older',()=>button('更早的往来','',()=>feed.facts().older(),true));
    for(const s of sections){
      const title=keep('topic:'+s.key,s.title+'|'+s.at,()=>{
        const el=button(s.title||'一次往来','',()=>{
          pinned=pinned?.key===s.key?null:sections.find(t=>t.key===s.key);
          if(!pinned)list.scrollTop=list.scrollHeight;
          settle();
        });
        el.className='mbr-topic';el.replaceChildren(node('span','',s.title||'一次往来'),node('time','',clock(s.at)));
        return el;
      });
      title.section=s;
      let previous;
      for(const e of s.events){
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
    const used=new Set();
    for(const row of ui.list.querySelectorAll('.mbr-row')){
      row.hidden=!!selected&&!row.people.includes(selected);
      if(!row.hidden)used.add(row.section);
    }
    for(const t of ui.list.querySelectorAll('.mbr-topic'))t.hidden=!!selected&&!used.has(t.section);
  }
  // The reading line moves down the list as it scrolls, so its first and
  // last entries can both be reached. That line is the moment on show.
  function settle(){
    if(frame)return;
    frame=requestAnimationFrame(()=>{
      frame=0;
      if(!visible())return;
      const list=ui.list,now=sections.at(-1),position=captureList();
      let next=now,t=Infinity;
      if(pinned){
        next=sections.find(s=>s.key===pinned.key)||now;
      }else if(list.scrollHeight-list.scrollTop-list.clientHeight>=28){
        const read=list.scrollTop/Math.max(1,list.scrollHeight-list.clientHeight);
        const edge=list.getBoundingClientRect().top+list.clientHeight*read;
        let row;
        for(const r of list.querySelectorAll('.mbr-row:not([hidden])')){if(r.getBoundingClientRect().top>edge)break;row=r}
        row||=list.querySelector('.mbr-row:not([hidden])');
        if(row){next=row.section;t=row.at}
      }
      const changed=shown?.key!==next?.key;
      shown=next;moment=t;
      const past=t!==Infinity||next!==now;
      ui.past.hidden=!past;
      if(past)ui.when.textContent=(t===Infinity?clock(next.at):clock(t))+' 时';
      ui.panel.classList.toggle('mbr-then',past);
      ui.scene.hidden=!shown?.batch.requests.length;
      paintAides();
      for(const t of list.querySelectorAll('.mbr-topic'))t.ariaCurrent=String(t.section===shown);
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
    const aides=(host.source()?.helpers||[]).filter(h=>h.state==='working').length;
    const running=aides+new Set(latest?.batch.requests.filter(x=>['sending','submitted','working'].includes(x.row.state)).map(x=>x.row.to)).size;
    const hasPending=latest&&[...latest.j.rows.values()].some(r=>busy.includes(r.state));
    // The replay graph should never play arrivals from an unseen batch
    // when the reader comes back to the current moment.
    const replay=!position.end||moment!==Infinity||pinned&&pinned.key!==latest?.key;
    for(const s of sections)if(replay||s!==latest)for(const {row:r} of s.batch.requests){
      if(r.acceptedAt)seen.add(s.j.id+r.no+'>');
      if(r.state==='done')seen.add(s.j.id+r.no+'<');
    }
    shown=sections.find(s=>s.key===shown?.key)||latest;
    ui.state.textContent=latest?.j.paused?'已暂停':running?running+' 项正在做':'';
    ui.hold.hidden=!latest||latest.j.phase==='stopped'||!hasPending&&!latest.j.paused;
    const label=latest?.j.paused?'继续':'暂停';
    if(ui.hold.title!==label){ui.hold.title=ui.hold.ariaLabel=label;ui.hold.replaceChildren(DualIcon(latest?.j.paused?'play':'pause',16))}
    paintList();paintAides();paintRest();paintFocus();
    if(returning){ui.scene.hidden=!shown.batch.requests.length;draw()}
    restoreList(position);settle();
  }

  // Follow whichever conversation has the focus, including a split pane.
  function follow(){
    if(!visible()||pending)return;
    pending=requestAnimationFrame(()=>{pending=0;refresh()});
  }
  function refresh(){
    if(!visible())return;
    const x=host.source();
    if(x?.id!==owner){
      if(owner&&sections.length){
        bookmarks.set(owner,{selected,opened:[...opened],topic:pinned?.key,position:captureList()});
        if(bookmarks.size>32)bookmarks.delete(bookmarks.keys().next().value);
      }
      owner=x?.id;restoring=bookmarks.get(owner);bookmarks.delete(owner);
      selected=pinned=shown=null;moment=Infinity;first=true;sections=[];
      seen.clear();opened.clear();
      for(const n of nodes.values())n.el.remove();
      for(const l of links.values())l.group.remove();
      nodes.clear();links.clear();ui.list.replaceChildren();ui.rest.mark=null;
    }
    feed.sync(host.rounds);
    paint();
  }
  function setup(options){
    host=options;
    feed=MioTimeline({...options,passive:true,read:()=>host.source(),input:document.createElement('input'),citations:new Map(),followUp(){}});
    feed.listen(paint);
    setInterval(()=>{if(visible()&&!document.hidden){paintAides();draw()}},5000);
    new MutationObserver(()=>{if(visible())follow()}).observe(root,{attributes:true,attributeFilter:['class']});
    document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.isComposing&&visible()&&!document.querySelector('dialog[open],:popover-open')){e.preventDefault();e.stopImmediatePropagation();close()}},true);
  }
  const visible=()=>!!ui&&!ui.panel.hidden&&ui.panel.offsetWidth>0;
  function close(){
    if(!ui||ui.panel.hidden)return;
    const back=ui.panel.contains(document.activeElement);
    ui.panel.hidden=true;root.classList.remove('mbr-open','mbr-front');
    if(anchor){anchor.ariaExpanded='false';if(back&&anchor.isConnected)anchor.focus({preventScroll:true})}
    localStorage.removeItem('mio.members.open');
    window.dispatchEvent(new Event('resize'));
  }
  function open(from){
    if(!host||matchMedia('(max-width:720px)').matches)return false;
    ui||=build();
    const wasHidden=ui.panel.hidden||!root.classList.contains('mbr-open');
    if(wasHidden)first=true;
    if(anchor&&anchor!==from)anchor.ariaExpanded='false';
    anchor=from||anchor;
    MioChanges.close();
    ui.panel.hidden=false;root.classList.add('mbr-open','mbr-front');
    if(anchor){anchor.ariaExpanded='true';anchor.setAttribute('aria-controls','mio-members')}
    localStorage.setItem('mio.members.open','1');
    refresh();
    if(wasHidden){pinned=null;ui.list.scrollTop=ui.list.scrollHeight}settle();
    window.dispatchEvent(new Event('resize'));
    return true;
  }
  function toggle(from){
    if(!visible())return open(from);
    close();return true;
  }
  return {setup,open,close,toggle,follow,visible,remembered:()=>localStorage.getItem('mio.members.open')==='1'};
})();
