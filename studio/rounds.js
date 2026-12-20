// The transcript is the native CLI itself. This strip only routes attention
// and lets the owner stop or resume delivery between existing terminals.
window.MioRounds=function({node,button,avatar,teams,panes,projectName,labelHost,api,openPanel,panel,layout,dock,
  activeKey,focusPane,launchCli,nativeCodex,reconnect,chooseInputs,say}){
  const strip=node('div','mr-strip');
  layout.insertBefore(strip,dock);
  const jobs=new Map();
  const titles={preparing:'检查终端',waiting:'等待接收',working:'正在处理',attention:'需要确认',paused:'已暂停',stopped:'已接管',failed:'已停止',done:'已完成'};
  const ended=j=>['stopped','failed','done'].includes(j.phase);
  const now=j=>j.waitingOn||j.ids[j.step%j.ids.length];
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
    let rounds=draft.rounds||1;
    const {content,footer}=openPanel('在终端里一起处理',first?.card.type);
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
          if(key&&panes.get(key)?.kind==='pty')compose({selected:[...new Set([...selected,key])],rounds,text:ask.value});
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
      if(!ask.value.trim())return ask.focus();
      start.disabled=true;
      try{
        const j=await request('start',{brief:ask.value.trim(),ids:selected,rounds});
        panel.close();receive(j);
        await show(selected[0]);
      }finally{start.disabled=selected.length<2}
    });
    start.classList.add('mb-primary');
    content.append(ask,help,list,choices,add,cycles,route,consent);
    const simple=button('后台文字复核','file-text',chooseInputs);
    simple.title='使用后台文字任务，不向终端发送';
    footer.append(simple,node('span','mb-fill'),start);
    function refresh(){
      help.textContent=available.length<2?(windows.length>available.length?
        '需要两个可输入的终端。点击待处理的窗口，可回到原生 CLI 处理。':'打开至少两个终端，第一个主笔，其余依次复核。'):
        '按顺序选择窗口。第一个负责主笔，复核后再交回它。';
      for(const p of available){
        const i=selected.indexOf(p.key);
        const b=options.get(p.key);
        b.ariaPressed=String(i!==-1);
        b.lastChild.textContent=i===0?'主笔':i>0?'复核 '+i:'选择';
      }
      for(const b of cycles.querySelectorAll('button'))b.ariaPressed=String(Number(b.value)===rounds);
      start.disabled=selected.length<2;
      cost.textContent=start.disabled?'选两个以上窗口':'共发 '+(rounds*selected.length+1)+' 次';
      route.hidden=start.disabled;
      route.replaceChildren();
      if(!start.disabled){
        for(const key of [...selected,selected[0]]){
          if(route.childElementCount)route.append(DualIcon('arrow-right',14));
          const part=node('span');part.append(avatar(type(key)),node('b','',name(key)));route.append(part);
        }
      }
    }
    const options=new Map();
    for(const p of windows){
      const reason=reasons.get(p.key);
      const label='窗口 '+p.number+' · '+(p.alias||p.card.title);
      const b=button(label+(reason?'，'+reason:''),'',()=>{
        if(reason){
          editing={selected,rounds,text:ask.value};
          panel.close();return show(p.key);
        }
        const i=selected.indexOf(p.key);
        if(i===-1)selected.push(p.key);else selected.splice(i,1);
        refresh();
      });
      const context=node('span');
      context.append(node('b','',label),
        node('small','',[labelHost(p.card.host),p.card.cwd?projectName(p.card.cwd):'用户目录'].join(' · ')));
      b.replaceChildren(avatar(p.card.type),context,node('em','',reason));
      if(reason){b.classList.add('mr-blocked');b.lastChild.append(DualIcon('arrow-up-right',13))}
      list.append(b);options.set(p.key,b);
    }
    for(let n=1;n<=5;n++){
      const b=button(n+' 轮','',()=>{rounds=n;refresh()});b.textContent=String(n);b.value=n;cycles.append(b);
    }
    cycles.append(cost);refresh();ask.focus();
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
  function render(){
    strip.replaceChildren();
    for(const p of panes.values()){
      const j=owner(p.key),highlight=j&&now(j)===p.key;
      p.row.classList.toggle('mr-current',!!highlight);
      const details=p.row.querySelector('.mw-details');
      if(highlight)details.dataset.round=titles[j.phase];else delete details.dataset.round;
    }
    for(const j of jobs.values()){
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
  return {compose,receive,sync,render};
};
