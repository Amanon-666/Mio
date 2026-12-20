// The transcript is the native CLI itself. This strip only routes attention
// and lets the owner stop or resume delivery between existing terminals.
window.MioRounds=function({node,button,avatar,teams,panes,projectName,labelHost,api,openPanel,panel,layout,dock,
  create,activeKey,terminalInfo,focusPane,launchCli,nativeCodex,reconnect,chooseInputs,say}){
  const strip=node('div','mr-strip');
  layout.insertBefore(strip,dock);
  const jobs=new Map();
  const titles={queued:'排队中',sending:'正在发送',connected:'已连接',approval:'待确认',preparing:'检查终端',waiting:'等待接收',working:'正在处理',attention:'需要确认',paused:'已暂停',stopped:'已接管',failed:'已停止',done:'已完成'};
  const ended=j=>['stopped','failed','done'].includes(j.phase);
  const team=j=>j?.mode==='team';
  const now=j=>team(j)?(j.active[0]?.to||j.last?.to||j.ids[0]):j.waitingOn||j.ids[j.step%j.ids.length];
  const type=key=>key.split(':')[0];
  const name=key=>{
    const p=panes.get(key);
    const machine=key.split(':')[1];
    return p?.alias||(p?p.number+' · ':'')+teams[type(key)]+(machine==='mac'?'':' · '+labelHost(machine));
  };
  const request=(op,data)=>api('rounds',{op,...data});
  const owner=key=>[...jobs.values()].find(j=>!ended(j)&&j.ids.includes(key));
  const show=key=>panes.has(key)?focusPane(panes.get(key),true):reconnect(key);
  let editing;
  function unavailable(p){
    if(p.queue)return '原窗口占用';
    if(owner(p.key))return '协作中';
    const b=p.term.buffer.active,lines=[];
    for(let i=0;i<p.term.rows;i++)lines.push(b.getLine(b.baseY+i)?.translateToString(true)||'');
    if(/Do you trust the contents|Yes, I trust this folder|是否信任此文件夹/i.test(lines.join(' ')))return '目录待确认';
    return '';
  }
  function compose(draft=editing||{}){
    editing=null;
    const windows=[...panes.values()].filter(p=>p.kind==='pty'&&p.receive);
    const reasons=new Map(windows.map(p=>[p.key,unavailable(p)]));
    const available=windows.filter(p=>!reasons.get(p.key));
    const first=available.find(p=>p.key===activeKey())||available[0];
    const selected=draft.selected?.filter(key=>available.some(p=>p.key===key))||
      (available.length===2?[first.key,available.find(p=>p!==first).key]:first?[first.key]:[]);
    let rounds=draft.rounds||1,free=draft.free!==false;
    const {content,footer}=openPanel(free?'一起处理':'按轮复核',first?.card.type);
    const ask=node('textarea','mb-field mr-ask');
    ask.placeholder='要一起完成什么？';ask.ariaLabel='协作任务';ask.maxLength=2000;ask.value=draft.text||'';
    const help=node('p','mb-copy');
    const list=node('div','mr-members');
    const add=node('div','mr-more');
    add.append(node('span','','新开终端'));
    function openMember(label,type,source,thread){
      const b=button(label,'',async()=>{
        b.disabled=true;
        try{
          await launchCli(type,source,thread);
          const key=activeKey();
          if(key&&panes.get(key)?.kind==='pty')compose({selected:[...new Set([...selected,key])],rounds,free,text:ask.value});
        }finally{b.disabled=false}
      });
      b.replaceChildren(avatar(type),node('span','',label));return b;
    }
    const choices=node('div','mr-continue');
    for(const p of panes.values()){
      if(p.kind!=='chat')continue;
      const thread=nativeCodex(p.card);
      if(thread)choices.append(openMember('用原生 Codex 接续「'+p.card.title+'」','codex',p.card,thread.sessionId));
    }
    for(const type of ['codex','claude','agy'])add.append(openMember(teams[type],type));
    const cycles=node('div','mr-cycles');
    const cost=node('span','mb-copy');
    cycles.append(node('span','','复核轮数'));
    const route=node('div','mr-route');
    const consent=node('p','mb-copy mr-consent','任务和上一位的答复会发到所选终端。各自沿用原权限，需要确认时请在对应 CLI 处理。');
    const start=button('开始协作','arrow-right',async()=>{
      if(!free&&!ask.value.trim())return ask.focus();
      start.disabled=true;
      try{
        const j=await request(free?'connect':'start',{brief:ask.value.trim(),ids:selected,rounds,
          numbers:selected.map(key=>panes.get(key).number),aliases:selected.map(key=>panes.get(key)?.alias||'')});
        panel.close();receive(j);
        await show(selected[0]);
      }finally{start.disabled=selected.length<2}
    });
    start.classList.add('mb-primary');
    content.append(help,list);
    if(available.length<2)content.append(choices,add);
    if(!free)content.append(ask,cycles,route);
    content.append(consent);
    ask.oninput=refresh;
    ask.onkeydown=e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing){e.preventDefault();start.click()}};
    const simple=button('后台文字复核','file-text',chooseInputs);
    simple.title='使用后台文字任务，不向终端发送';
    footer.append(simple,node('span','mb-fill'),start);
    function refresh(){
      const verb=free?'连接窗口':'开始复核';
      start.ariaLabel=start.title=verb;start.lastChild.textContent=verb;
      consent.textContent=free?'在任一终端说「用 Mio 自主分工，最后汇总」。助手可以单独提问，也可以只和选中的队友共享资料。':'任务和上一位的答复会发到所选终端。需要确认时请在对应 CLI 处理。';
      cycles.hidden=free;
      simple.hidden=free;
      help.textContent=free?(available.length<2?'还需要 '+(2-available.length)+' 个可用终端。':'选择一起工作的终端，已选 '+selected.length+' 个。'):available.length<2?(windows.length>available.length?
        '需要两个可输入的终端。点击待处理的窗口，可回到原生 CLI 处理。':'打开至少两个终端，第一个主笔，其余依次复核。'):
        '按顺序选择窗口。第一个负责主笔，复核后再交回它。';
      for(const p of available){
        const i=selected.indexOf(p.key);
        const b=options.get(p.key);
        b.ariaPressed=String(i!==-1);
        if(free)b.lastChild.replaceChildren(DualIcon(i===-1?'plus':'check',17));
        else b.lastChild.textContent=i===0?'主笔':i>0?'复核 '+i:'选择';
      }
      for(const b of cycles.querySelectorAll('button'))b.ariaPressed=String(Number(b.value)===rounds);
      start.disabled=selected.length<2;
      cost.textContent=start.disabled?'选两个以上窗口':'共发 '+(rounds*selected.length+1)+' 次';
      route.hidden=free||start.disabled;
      route.replaceChildren();
      if(!route.hidden){
        for(const key of [...selected,selected[0]]){
          if(route.childElementCount)route.append(DualIcon('arrow-right',14));
          const part=node('span');part.append(avatar(type(key)),node('b','',name(key)));route.append(part);
        }
      }
    }
    const options=new Map();
    for(const p of windows){
      const reason=reasons.get(p.key);
      const label='窗口 '+p.number+' · '+(p.alias||p.title.textContent);
      const b=button(label+(reason?'，'+reason:''),'',()=>{
        if(reason){
          editing={selected,rounds,free,text:ask.value};
          panel.close();return show(p.key);
        }
        const i=selected.indexOf(p.key);
        if(i===-1)selected.push(p.key);else selected.splice(i,1);
        refresh();
      });
      const context=node('span');
      context.append(node('b','',label),
        node('small','',[p.card.fresh&&!p.alias?'':labelHost(p.card.host),p.card.cwd?projectName(p.card.cwd):'用户目录'].filter(Boolean).join(' · ')));
      b.replaceChildren(avatar(p.card.type),context,node('em','',reason));
      if(reason){b.classList.add('mr-blocked');b.lastChild.append(DualIcon('arrow-up-right',13))}
      list.append(b);options.set(p.key,b);
    }
    for(let n=1;n<=5;n++){
      const b=button(n+' 轮','',()=>{rounds=n;refresh()});b.textContent=String(n);b.value=n;cycles.append(b);
    }
    cycles.append(cost);refresh();
    if(!free)ask.focus();else options.get(first?.key)?.focus();
  }
  async function action(j,op){
    const result=await request(op,{id:j.id});
    if(op==='dismiss'){jobs.delete(j.id);render()}
    else receive(result);
  }
  function status(j){
    if(j.paused&&!ended(j)&&j.phase!=='paused')return '本次回复后暂停';
    if(ended(j)||j.phase==='paused')return titles[j.phase];
    return name(now(j))+' '+titles[j.phase];
  }
  async function detail(j){
    const item=await request('detail',{id:j.id});
    const {content,footer}=openPanel('终端协作记录',type(j.ids[0]));
    content.append(node('strong','',item.brief));
    for(const t of item.turns){
      const author=button(name(t.key),'',async()=>{panel.close();await show(t.key)});
      author.prepend(avatar(type(t.key)));
      author.append(DualIcon('arrow-up-right',14));
      const entry=node('div','mr-answer');
      entry.append(author,node('p','',t.text));
      content.append(entry);
    }
    content.append(node('p','mb-copy',item.reason||status(item)));
    if(item.turns.length)footer.append(button('复制最新答复','copy',async()=>{
      await navigator.clipboard.writeText(item.turns.at(-1).text);say('已复制');
    }));
    footer.append(node('span','mb-fill'),button('回到终端','square-terminal',async()=>{panel.close();await show(now(item))}));
  }
  function peer(j,key){
    const p=panes.get(key);
    return p?.alias||j.aliases?.[key]||(teams[type(key)]+' '+(p?.number||j.labels[key].replace(/^\D+/,'')));
  }
  function teamButton(j,key){
    const b=button('切换到 '+peer(j,key),'',()=>show(key));
    b.classList.add('mt-peer');
    b.replaceChildren(avatar(type(key)),node('span','',peer(j,key)));
    b.title=j.labels[key]+' · '+labelHost(key.split(':')[1]);
    return b;
  }
  function task(j){
    const {content,footer}=openPanel('交代任务');
    let target=j.ids.includes(activeKey())?activeKey():j.ids[0];
    const list=node('div','mt-choose');
    const ask=node('textarea','mb-field');
    ask.placeholder='比如，请队友分别检查代码和说明，汇总有分歧的地方。';
    ask.ariaLabel='协作任务';ask.maxLength=1800;
    for(const k of j.ids){
      const b=button(peer(j,k),'',()=>{
        target=k;
        for(const child of list.children)child.ariaPressed=String(child===b);
        ask.focus();
      });
      b.prepend(avatar(type(k)));b.ariaPressed=String(k===target);list.append(b);
    }
    const submit=button('发送','arrow-up',async()=>{
      if(!ask.value.trim())return ask.focus();
      submit.disabled=true;
      try{
        const updated=await request('ask',{id:j.id,to:target,brief:ask.value.trim()});
        panel.close();receive(updated);await show(target);
      }finally{submit.disabled=false}
    });
    submit.classList.add('mb-primary');
    ask.onkeydown=e=>{if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)&&!e.isComposing)submit.click()};
    content.append(node('span','mb-copy','交给谁先处理？'),list,ask,node('p','mb-copy','只发给所选窗口。它可以自己完成，也可以请队友协助。'));
    footer.append(node('span','mb-fill'),submit);ask.focus();
  }
  async function log(j){
    const data=await request('detail',{id:j.id});
    const {content,footer}=openPanel('协作记录',type(j.ids[0]));
    content.append(node('p','mb-copy','直连消息只在双方之间传递。展开话题可看参与成员、分工和结果。'));
    function entry(r){
      const row=node('div','mr-answer mt-entry');
      const line=node('div','mt-head');
      line.append(r.from?teamButton(j,r.from):node('span','','我'));
      if(r.to)line.append(DualIcon('arrow-right',14),teamButton(j,r.to));
      line.append(node('span','mb-fill'),node('small','',r.to?titles[r.state]:'共享'));
      row.append(line);
      if(r.task)row.append(node('p','mb-copy',r.task));
      if(r.text||r.reason)row.append(node('p','',r.text||r.reason));
      return row;
    }
    const topics=new Map((data.channels||[]).map(c=>[c.id,{...c,items:c.posts.slice()}]));
    const feed=[...topics.values()];
    for(const r of data.rows){
      if(r.channel)topics.get(r.channel).items.push(r);
      else feed.push(r);
    }
    for(const c of topics.values()){
      c.items.sort((a,b)=>a.at-b.at);
      c.at=c.items.at(-1).at;
    }
    for(const r of feed.sort((a,b)=>b.at-a.at)){
      if(!r.items){content.append(entry(r));continue}
      const group=node('details','mt-topic');
      const title=node('summary','',r.title);
      title.append(node('span','mb-copy',r.members.map(k=>peer(j,k)).join('、')+' · '+r.items.length+' 条'));
      group.append(title,...r.items.map(entry));
      content.append(group);
    }
    for(const b of content.querySelectorAll('.mt-peer'))b.addEventListener('click',()=>panel.close());
    if(!feed.length)content.append(node('p','','还没有协作记录。'));
    footer.append(button('刷新','history',()=>log(j)),node('span','mb-fill'));
    if(!ended(data)&&data.used)footer.append(button('重置次数','history',async()=>{
      await action(j,'extend');panel.close();
    }));
    if(!ended(data)&&!data.paused)footer.append(button('交代任务','arrow-right',()=>task(data)));
  }
  function renderTeam(j){
    const line=node('div','mr-line mt-line');
    line.dataset.state=j.phase;
    const names=node('div','mt-list');
    const state=node('span','mt-state',j.paused&&!ended(j)?'已暂停':ended(j)?'已断开':'自由协作');
    line.append(state,names);
    for(const key of j.ids){
      const b=teamButton(j,key);
      const event=j.active.find(r=>r.to===key);
      const phase=j.presence?.[key]||event?.state;
      if(terminalInfo(key)?.teamReady===false&&!ended(j)){
        b.append(node('small','','仅接收'));
        b.title+=' · 还未检测到 Mio 工具，可接收任务和回传结果';
      }
      if(phase&&!ended(j)){
        b.dataset.stage=phase;
        if(phase==='approval')b.append(node('small','','待确认'));
      }
      if(ended(j))b.disabled=true;
      names.append(b);
    }
    const trail=node('div','mt-trail');
    const edges=j.active.filter(r=>r.from);
    const active=new Set(j.active.map(r=>r.to));
    const other=j.ids.filter(k=>!active.has(k)&&j.presence?.[k]).map(to=>({to,state:j.presence[to]}));
    const current=edges.length?edges:[...j.active];
    if(!current.length&&other.length)current.push(...other);
    if(!ended(j)&&!j.paused&&current.length){
      for(const r of current){
        const route=button((r.from?peer(j,r.from):'我')+' → '+peer(j,r.to),'',()=>show(r.to));
        route.replaceChildren(r.from?avatar(type(r.from)):node('small','','我'),DualIcon('arrow-right',14),avatar(type(r.to)),
          node('span','',peer(j,r.to)+' '+titles[j.presence?.[r.to]||r.state]));
        route.classList.add('mt-link');route.dataset.stage=r.state;
        if(r.reason)route.title=r.reason;
        trail.append(route);
      }
    }else{
      const msg=ended(j)?j.reason:j.paused?'暂停投递，正在处理的任务会继续':
        j.last?.state==='failed'?j.last.reason:j.last?peer(j,j.last.to)+' 已答复':'在终端说「用 Mio 自主分工，最后汇总」';
      const note=node('span','mt-note',msg);note.title=msg;trail.append(note);
    }
    line.append(trail);
    if(!ended(j)){
      if(j.used>=j.limit-1){
        const more=button('追加协作次数','plus',()=>action(j,'extend'));
        more.title='本组已发 '+j.used+' 次，重置为可发 '+j.limit+' 次';line.append(more);
      }
      const toggle=button(j.paused?'继续':'暂停','',()=>action(j,j.paused?'resume':'pause'));
      toggle.title='只控制协作投递，不中断终端';line.append(toggle);
    }
    const history=button('查看协作记录','list-checks',()=>log(j));
    history.lastChild.textContent='记录';
    history.title='协作记录 · 队友调用 '+j.used+' / '+j.limit;
    line.append(history);
    if(ended(j))line.append(button('收起协作记录','x',()=>action(j,'dismiss'),true));
    else{
      const cut=button('断开协作','x',()=>action(j,'stop'),true);
      cut.title='断开协作，保留终端';line.append(cut);
    }
    strip.append(line);
  }
  function updateAction(){
    const running=[...jobs.values()].some(j=>!ended(j));
    const free=[...panes.values()].filter(p=>p.receive&&!p.queue&&!owner(p.key)).length;
    create.hidden=(layout.closest('.mw-open')&&!panes.size)||(running&&free<2);
  }
  function render(){
    updateAction();
    strip.replaceChildren();
    for(const p of panes.values()){
      const j=owner(p.key),event=team(j)&&j.active.find(t=>t.to===p.key);
      const presence=j?.presence?.[p.key];
      const highlight=team(j)?!!(event||presence):j&&now(j)===p.key;
      p.row.classList.toggle('mr-current',!!highlight);
      const details=p.row.querySelector('.mw-details');
      if(highlight)details.dataset.round=titles[presence||event?.state||j.phase];else delete details.dataset.round;
    }
    for(const j of jobs.values()){
      if(team(j)){renderTeam(j);continue}
      const row=node('div','mr-line');
      row.dataset.state=j.phase;
      const who=button(status(j),'',()=>show(now(j)));
      who.title='定位到对应终端';who.classList.add('mr-who');who.prepend(avatar(type(now(j))));
      const note=button(j.reason||j.brief,'',()=>detail(j));note.classList.add('mr-note');
      const index=node('small','mr-progress',j.completed+' / '+j.total);
      index.title='已收到的答复';
      row.append(who,index,note,button('查看协作记录','list-checks',()=>detail(j),true));
      if(ended(j))row.append(button('收起协作记录','x',()=>action(j,'dismiss'),true));
      else{
        if(['attention','paused'].includes(j.phase)){
          row.append(button('继续轮转','circle-play',()=>action(j,'resume')));
        }else if(['waiting','working'].includes(j.phase)&&!j.paused){
          row.append(button('本次回复后暂停','',()=>action(j,'pause')));
        }
        const stop=button('接管','',()=>action(j,'stop'));
        stop.title='停止自动转发，保留各终端当前工作';row.append(stop);
      }
      strip.append(row);
    }
  }
  function receive(j){
    if(jobs.get(j.id)?.version>=j.version)return;
    jobs.set(j.id,j);render();
  }
  function sync(values){
    if(values.length===jobs.size&&values.every(j=>jobs.get(j.id)?.version>=j.version))return;
    const ids=new Set(values.map(j=>j.id));
    for(const id of jobs.keys())if(!ids.has(id))jobs.delete(id);
    for(const j of values)if(!jobs.has(j.id)||jobs.get(j.id).version<j.version)jobs.set(j.id,j);
    render();
  }
  return {compose,receive,sync,render,updateAction};
};
