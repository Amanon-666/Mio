// The transcript is the native CLI itself. This strip only routes attention
// and lets the owner stop or resume delivery between existing terminals.
window.MioRounds=function({node,button,avatar,teams,panes,projectName,labelHost,api,openPanel,panel,layout,dock,
  create,activeKey,terminalInfo,focusPane,launchCli,nativeCodex,reconnect,chooseInputs,say,compactLauncher,features}){
  const strip=node('div','mr-strip');
  layout.insertBefore(strip,dock);
  const jobs=new Map();
  const titles={queued:'排队中',sending:'正在发送',submitted:'已提交，待确认',connected:'已连接',approval:'待审批',draft:'有草稿',busy:'终端忙碌',preparing:'检查终端',waiting:'等待接收',working:'正在处理',attention:'需要确认',paused:'已暂停',stopped:'已接管',failed:'已停止',done:'已完成'};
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
  let editing,openLog;
  function preferences(data){
    const section=node('details','mt-prefs'),summary=node('summary');
    const count=node('span','mb-copy');
    summary.append(DualIcon('sliders-horizontal',15),'协作偏好',count,DualIcon('chevron-down',14));
    const note=node('textarea','mb-field'),limit=node('input','mb-field');
    note.rows=2;note.maxLength=300;note.ariaLabel='协作偏好';
    note.placeholder='例如，先用已有结果，只在有分歧时请队友复核。';
    note.value=data.preference||'';
    limit.type='number';limit.min=1;limit.max=60;limit.required=true;
    limit.ariaLabel='本组调用上限';limit.value=data.limit??12;
    const row=node('label','mt-budget');
    row.append('队友调用上限',limit,'次',node('small','mb-copy','1–60'));
    section.append(summary,note,row);
    const values=()=>({preference:note.value.trim(),limit:limit.valueAsNumber});
    function valid(){
      if(limit.validity.valid)return true;
      section.open=true;
      limit.focus();
      say('调用上限请填 1 到 60 之间的整数');
      return false;
    }
    function update(j){
      count.textContent='剩余 '+Math.max(0,j.limit-j.used)+' / '+j.limit+' 次';
      if(!section.open){note.value=j.preference||'';limit.value=j.limit}
    }
    if(data.id){
      update(data);
      const save=button('保存偏好','check',async()=>{
        if(!valid())return;
        save.disabled=true;
        try{
          const j=await request('preferences',{id:data.id,...values()});
          receive(j);section.open=false;update(j);
          say('已保存，仅对本组接下来的任务生效');
        }finally{save.disabled=false}
      });
      const line=node('div','mb-row');
      line.append(node('span','mb-copy','仅对本组之后发起的任务生效。'),save);
      section.append(line);
    }
    return {section,values,valid,update};
  }
  function unavailable(p){
    if(p.queue)return '原窗口占用';
    if(owner(p.key))return '协作中';
    const b=p.term.buffer.active,lines=[];
    const start=/^\s*[›»❯>]\s*/.test(b.getLine(b.baseY+b.cursorY)?.translateToString(true)||'')?b.cursorY+1:0;
    for(let i=start;i<p.term.rows;i++)lines.push(b.getLine(b.baseY+i)?.translateToString(true)||'');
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
    ask.placeholder='要一起完成什么？';ask.ariaLabel='协作任务';ask.maxLength=free?1800:2000;ask.value=draft.text||'';
    const prefs=free&&preferences(draft);
    const snapshot=()=>({selected,rounds,free,text:ask.value,...(free&&prefs.values())});
    const target=node('details','mb-menu mt-target');
    const address=node('summary','mb-button');
    const members=node('div','mb-menu-items');
    target.append(address,members);
    const member=key=>panes.get(key).alias||teams[type(key)]+' '+panes.get(key).number;
    function assign(){
      target.hidden=!selected.length;
      if(!selected.length){ask.placeholder='留空只连接窗口';return}
      address.replaceChildren('先交给',node('span','',member(selected[0])),DualIcon('chevron-down',13));
      members.replaceChildren();
      for(const key of selected)members.append(button(member(key),key===selected[0]?'check':'',()=>{
        selected.splice(selected.indexOf(key),1);selected.unshift(key);
        target.open=false;assign();ask.focus();
      }));
      ask.placeholder=selected.length>1?'例如，请 '+member(selected[1])+' 核对日期，再汇总结果。':'留空只连接窗口';
    }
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
          if(key&&panes.get(key)?.kind==='pty')compose({...snapshot(),selected:[...new Set([...selected,key])]});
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
    const consent=node('p','mb-copy mr-consent','任务和上一位的答复会发到所选终端。需要确认时请在对应 CLI 处理。');
    let starting=false;
    const start=button('开始协作','arrow-right',async()=>{
      if(!free&&!ask.value.trim())return ask.focus();
      if(free&&!prefs.valid())return;
      starting=start.disabled=true;
      const ids=selected.slice();
      try{
        const j=await request(free?'connect':'start',{brief:ask.value.trim(),ids,rounds,...(free&&prefs.values()),
          numbers:ids.map(key=>panes.get(key).number),aliases:ids.map(key=>panes.get(key)?.alias||'')});
        panel.close();receive(j);
        await show(ids[0]);
      }finally{starting=false;start.disabled=selected.length<2}
    });
    start.classList.add('mb-primary');
    content.append(help,list);
    if(available.length<2)content.append(choices,add);
    if(free){
      const line=node('div','mb-row mt-brief');
      line.append(node('span','','协作任务'),node('small','mb-copy','选填'),node('span','mb-fill'),target);
      content.append(line,ask,consent);
      if(features().teamPreferences)content.append(prefs.section);
    }else content.append(ask,cycles,route,consent);
    let currentVerb;
    function updateVerb(){
      const hasTask=!!ask.value.trim();
      const verb=free?(hasTask?'开始协作':'连接窗口'):'开始复核';
      if(currentVerb===verb)return;
      currentVerb=verb;
      start.ariaLabel=start.title=verb;start.lastChild.textContent=verb;
      if(free)consent.textContent=hasTask?'可在任务里点名让队友协助。':'留空只连接，之后可以在终端里点名分工。';
    }
    ask.oninput=updateVerb;
    ask.onkeydown=e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing){e.preventDefault();start.click()}};
    const simple=button('后台文字复核','file-text',chooseInputs);
    simple.title='使用后台文字任务，不向终端发送';
    footer.append(simple,node('span','mb-fill'),start);
    function refresh(){
      updateVerb();
      if(free)assign();
      cycles.hidden=free;
      simple.hidden=free;
      help.textContent=free?(available.length<2?'还需要 '+(2-available.length)+' 个可用终端。':selected.length<2?'至少选择两个终端':'已选 '+selected.length+' 个终端'):available.length<2?(windows.length>available.length?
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
      start.disabled=starting||selected.length<2;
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
          editing=snapshot();
          panel.close();return show(p.key);
        }
        const i=selected.indexOf(p.key);
        if(i===-1)selected.push(p.key);else selected.splice(i,1);
        refresh();
      });
      const context=node('span');
      context.append(node('b','',free?member(p.key):label),
        node('small','',[p.alias?teams[p.card.type]:'',labelHost(p.card.host),p.card.cwd?projectName(p.card.cwd):'用户目录'].filter(Boolean).join(' · ')));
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
    content.append(node('p','mb-copy',item.phase==='failed'?issue(item):item.reason||status(item)));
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
    b.title=peer(j,key)+' · '+labelHost(key.split(':')[1]);
    return b;
  }
  function task(j,draft){
    const {content,footer}=openPanel('交代任务');
    let target=draft?.to||(j.ids.includes(activeKey())?activeKey():j.ids[0]);
    const list=node('div','mt-choose');
    const ask=node('textarea','mb-field');
    ask.placeholder='比如，请队友分别检查代码和说明，汇总有分歧的地方。';
    ask.ariaLabel='协作任务';ask.maxLength=1800;
    if(draft)ask.value=draft.task;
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
        const updated=await request('ask',{id:j.id,to:target,brief:ask.value.trim(),fromDraft:!!draft?.restored});
        panel.close();receive(updated);await show(target);
      }finally{submit.disabled=false}
    });
    submit.classList.add('mb-primary');
    ask.onkeydown=e=>{if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)&&!e.isComposing)submit.click()};
    content.append(node('span','mb-copy','交给谁先处理？'),list,ask,node('p','mb-copy',draft?'确认后将由你发起新任务，原记录保持不变。':'只发给所选窗口。它可以自己完成，也可以请队友协助。'));
    footer.append(node('span','mb-fill'),submit);ask.focus();
  }
  // Native failure messages can contain tool arguments. Keep them in the terminal.
  function issue(r){
    const why=r.reason||'';
    if(/审批未通过|拒绝|驳回|未批准|denied|declined|rejected/i.test(why))return '审批未通过';
    if(/超时|timeout/i.test(why))return '等待超时，请查看原终端';
    if(/草稿/.test(why))return '请先在原终端发送或清空草稿';
    if(/信任/.test(why))return '请先在原终端确认目录权限';
    if(/登录/.test(why))return '请先在原终端登录';
    if(/占用|另一个窗口/.test(why))return '原会话正在其他窗口使用';
    if(/正在输入/.test(why))return '等待输入结束';
    if(/安全粘贴/.test(why))return '终端尚未开启安全粘贴';
    if(/提示符/.test(why))return '请确认原终端已经可以输入';
    if(/正在投递/.test(why))return '正在发送上一条消息';
    if(r.state==='queued')return '正在等待终端空闲';
    if(r.state==='attention')return '请先处理原终端里的提示';
    if(r.submittedAt&&!r.acceptedAt)return '请先核对原终端，避免重复发送';
    return '任务未完成，请查看原终端';
  }
  function delivery(r){
    if(!r.to)return '共享';
    if(r.state==='done')return '已答复';
    if(r.state==='working')return '终端已接收 · 处理中';
    if(r.state==='submitted')return '已提交 · 待终端确认';
    const stage=r.state==='stopped'?'已断开':r.state==='failed'?'未完成':titles[r.state];
    if(!features().deliveryTimes&&!/未发送|未送出/.test(r.reason||''))return stage;
    if(r.acceptedAt)return '终端已接收 · '+stage;
    if(r.submittedAt)return stage+' · 已提交，接收未确认';
    return stage+' · 未送出';
  }
  function renderEntries(feedBox,j){
    const expanded=new Set([...feedBox.querySelectorAll('details[open]')].map(e=>e.dataset.topic));
    const content=document.createDocumentFragment();
    function entry(r){
      const row=node('div','mr-answer mt-entry');
      const line=node('div','mt-head');
      line.append(r.from?teamButton(j,r.from):node('span','','我'));
      if(r.to)line.append(DualIcon('arrow-right',14),teamButton(j,r.to));
      const state=node('small','',delivery(r));
      if(r.to)state.dataset.stage=r.state;
      if(r.acceptedAt||r.submittedAt)state.title=(r.acceptedAt?'终端接收于 ':'提交于 ')+new Date(r.acceptedAt||r.submittedAt).toLocaleTimeString('zh-CN');
      line.append(node('span','mb-fill'),state);
      row.append(line);
      if(r.task)row.append(node('p','mb-copy',r.task));
      if(['attention','failed','queued'].includes(r.state))row.append(node('p','mt-reason',issue(r)));
      if(r.text&&r.state!=='failed')row.append(node('p','',r.text));
      if(!ended(j)&&!j.paused&&r.state==='failed'&&r.task&&!r.submittedAt&&!r.channel&&/未发送|未送出/.test(r.reason||'')){
        row.append(button('重新编辑','pencil-line',()=>task(j,r)));
      }
      return row;
    }
    if(j.draft){
      const draft=node('div','mr-answer mt-entry');
      draft.append(node('strong','','未发送的草稿 · '+peer(j,j.draft.to)),node('p','mb-copy',j.draft.task));
      if(!ended(j)&&!j.paused)draft.append(button('重新编辑','pencil-line',()=>task(j,{...j.draft,restored:true})));
      content.append(draft);
    }
    const topics=new Map((j.channels||[]).map(c=>[c.id,{...c,items:c.posts.slice()}]));
    const feed=[...topics.values()];
    for(const r of j.rows){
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
      group.dataset.topic=r.id;group.open=expanded.has(r.id);
      const title=node('summary');
      title.append(DualIcon('chevron-right',14),node('b','',r.title),node('span','mb-copy',r.members.map(k=>peer(j,k)).join('、')+' · '+r.items.length+' 条'));
      group.append(title,...r.items.map(entry));
      content.append(group);
    }
    for(const b of content.querySelectorAll('.mt-peer'))b.addEventListener('click',()=>panel.close());
    if(!j.draft&&!feed.length)content.append(node('p','','还没有协作记录。'));
    feedBox.replaceChildren(content);
  }
  function log(j){
    const {content,footer}=openPanel('协作记录',type(j.ids[0]));
    const prefs=preferences(j),feed=node('div','mt-feed');
    content.append(prefs.section,feed);
    const reset=button('重置次数','history',()=>action(j,'extend'));
    const send=button('交代任务','arrow-right',()=>task(j));
    footer.append(button('刷新','history',refresh),node('span','mb-fill'),reset,send);
    function controls(data){
      reset.hidden=ended(data)||!data.used;
      send.hidden=ended(data)||data.paused;
      prefs.section.hidden=!features().teamPreferences||ended(data);prefs.update(data);
    }
    let epoch=0;
    async function refresh(){
      const ticket=++epoch;
      const data=await request('detail',{id:j.id});
      if(ticket!==epoch||!feed.isConnected||!panel.open)return;
      controls(data);
      renderEntries(feed,data);
    }
    controls(j);
    openLog={id:j.id,version:j.version,feed,refresh};
    panel.addEventListener('close',()=>{if(openLog?.feed===feed)openLog=null},{once:true});
    return refresh();
  }
  function stage(j,key,r){
    const state=j.presence?.[key];
    if(state==='approval')return state;
    if(r&&!r.submittedAt&&(state==='draft'||r.state==='attention'&&r.reason?.includes('草稿')))return 'draft';
    return r?.state||(state==='draft'?'':state);
  }
  function renderTeam(j){
    const line=node('div','mr-line mt-line');
    line.dataset.state=j.phase;
    const state=node('span','mt-state',j.paused&&!ended(j)?'已暂停':ended(j)?'已断开':'协作');
    line.append(state);
    const trail=node('div','mt-trail');
    if(!ended(j)&&j.active.length){
      const priority=r=>['attention','approval','draft'].includes(stage(j,r.to,r))?0:r.state==='queued'?2:1;
      const r=j.active.reduce((best,row)=>priority(row)<priority(best)?row:best);
      const phase=stage(j,r.to,r);
      const from=r.from?peer(j,r.from):'我',to=peer(j,r.to);
      const route=button(from+' → '+to+' '+titles[phase],'',()=>show(r.to));
      route.replaceChildren(node('span','',from),DualIcon('arrow-right',13),node('span','',to));
      const badge=node('span','mt-action',titles[phase]);
      badge.dataset.stage=phase;
      route.append(badge);route.classList.add('mt-link');
      route.title=delivery(r)+(r.reason?' · '+issue(r):'');
      trail.append(route);
      if(j.active.length>1)trail.append(node('small','mt-note','另有 '+(j.active.length-1)+' 项'));
    }else if(j.last?.state==='failed'&&!ended(j)){
      const alert=button(peer(j,j.last.to)+' · '+issue(j.last),'',()=>show(j.last.to));
      alert.classList.add('mt-failed');alert.dataset.stage='failed';trail.append(alert);
    }else{
      const names=node('div','mt-list');
      for(const key of j.ids){
        const b=teamButton(j,key),phase=stage(j,key);
        if(terminalInfo(key)?.teamReady===false&&!ended(j)){
          b.append(node('small','','仅接收'));
          b.title+=' · 可接收任务和回传结果，暂时无法主动调用队友';
        }
        if(phase&&!ended(j)){b.dataset.stage=phase;b.append(node('small','',titles[phase]))}
        if(ended(j))b.disabled=true;
        names.append(b);
      }
      line.append(names);
    }
    line.append(trail);
    if(!ended(j)){
      if(j.used>=j.limit){
        const more=button('追加协作次数','plus',()=>action(j,'extend'));
        more.title='本组已发 '+j.used+' 次，重置为可发 '+j.limit+' 次';line.append(more);
      }
      const toggle=button(j.paused?'继续':'暂停','',()=>action(j,j.paused?'resume':'pause'));
      toggle.title='只控制协作投递，不中断终端';line.append(toggle);
    }
    const history=button('查看协作记录','list-checks',()=>log(j));
    history.lastChild.textContent=j.draftTo?'记录 · 1 份草稿':'记录';
    history.title='协作记录 · 剩余 '+Math.max(0,j.limit-j.used)+' / '+j.limit+' 次';
    line.append(history);
    if(ended(j))line.append(button('收起协作记录','x',()=>action(j,'dismiss'),true));
    else{
      const cut=button('断开协作','x',()=>action(j,'stop'),true);
      cut.title='断开协作，保留终端';line.append(cut);
    }
    strip.append(line);
  }
  function selectedTeam(){
    const j=layout.closest('.mw-open')&&owner(activeKey());
    return team(j)&&!j.paused?j:null;
  }
  function primary(){
    const j=selectedTeam();
    return j?task(j):compose();
  }
  function updateAction(){
    const selected=selectedTeam();
    const label=selected?'交代任务':'一起处理';
    if(create.ariaLabel!==label){
      create.replaceChildren(DualIcon(selected?'arrow-up':'share-2',16),label);
      create.ariaLabel=create.title=label;
    }
    const running=[...jobs.values()].some(j=>!ended(j));
    const spare=running&&!selected&&[...panes.values()].filter(p=>p.receive&&!p.queue&&!owner(p.key)).length<2;
    create.hidden=Boolean((layout.closest('.mw-open')&&!panes.size)||spare);
  }
  function render(){
    updateAction();
    if(openLog&&(!panel.open||!openLog.feed.isConnected))openLog=null;
    if(openLog){
      const current=jobs.get(openLog.id);
      if(current&&current.version>openLog.version){
        openLog.version=current.version;
        const view=openLog;
        clearTimeout(view.timer);
        view.timer=setTimeout(()=>{
          if(panel.open&&view.feed.isConnected)view.refresh().catch(e=>say(e.message));
        },90);
      }
    }
    strip.replaceChildren();
    for(const p of panes.values()){
      const j=owner(p.key),event=team(j)&&j.active.find(t=>t.to===p.key);
      const phase=team(j)?stage(j,p.key,event):j&&now(j)===p.key?j.phase:'';
      const highlight=!!phase;
      p.row.classList.toggle('mr-current',!!highlight);
      const details=p.row.querySelector('.mw-details');
      if(highlight){
        details.dataset.round=titles[phase];
        if(!p.teamStatus){p.teamStatus=node('small','mt-pane-state');p.info.before(p.teamStatus)}
        p.teamStatus.textContent=titles[phase];p.teamStatus.title=event?.reason?issue(event):titles[phase];
        p.row.dataset.stage=p.teamStatus.dataset.stage=phase;
      }else{
        delete details.dataset.round;delete p.row.dataset.stage;
        p.teamStatus?.remove();p.teamStatus=null;
      }
    }
    for(const j of jobs.values()){
      if(team(j)){renderTeam(j);continue}
      const row=node('div','mr-line');
      row.dataset.state=j.phase;
      const who=button(status(j),'',()=>show(now(j)));
      who.title='定位到对应终端';who.classList.add('mr-who');who.prepend(avatar(type(now(j))));
      const note=button(j.phase==='failed'?issue(j):j.reason||j.brief,'',()=>detail(j));note.classList.add('mr-note');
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
    compactLauncher(!!panes.size&&!!jobs.size);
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
  function stateFor(key){
    const j=owner(key);
    return team(j)?stage(j,key,j.active.find(r=>r.to===key)):j&&now(j)===key?j.phase:'';
  }
  return {compose,primary,receive,sync,render,updateAction,stateFor};
};
