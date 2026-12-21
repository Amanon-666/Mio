// The transcript is the native CLI itself. This strip only routes attention
// and lets the owner stop or resume delivery between existing terminals.
window.MioRounds=function({node,button,avatar,teams,panes,projectName,labelHost,api,openPanel,panel,layout,dock,
  create,activeKey,terminalInfo,focusPane,launchCli,nativeCodex,reconnect,chooseInputs,say,compactLauncher,features}){
  const strip=node('div','mr-strip');
  layout.insertBefore(strip,dock);
  const jobs=new Map();
  const titles={queued:'排队',sending:'正在投递',submitted:'已提交',connected:'已连接',approval:'待授权',draft:'等草稿',busy:'终端忙碌',preparing:'检查终端',waiting:'等待接收',working:'处理中',attention:'等终端',paused:'已暂停',stopped:'已接管',failed:'未完成',done:'已完成',receipt:'已送达',returning:'正在返回',returned:'已返回',login:'待登录',locked:'等解锁',menu:'待选择'};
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
    return p?.alias||j.aliases?.[key]||(teams[type(key)]+' '+j.labels[key].replace(/^\D+/,''));
  }
  function teamButton(j,key){
    const b=button('切换到 '+peer(j,key),'',()=>{
      if(panel.contains(b))panel.close();
      return show(key);
    });
    b.classList.add('mt-peer');
    b.replaceChildren(avatar(type(key)),node('span','',peer(j,key)));
    b.title=peer(j,key)+' · '+j.labels[key]+' · '+labelHost(key.split(':')[1]);
    return b;
  }
  function task(j,draft){
    const {content,footer}=openPanel('交代任务');
    let target=draft?.to||(j.ids.includes(activeKey())?activeKey():j.ids[0]);
    let multi=false,sending=false,selected;
    const modes=node('div','mt-dispatch');
    if(!draft&&features().broadcast===true){
      modes.role='group';modes.ariaLabel='分工方式';
      modes.append(button('自主分工','',()=>mode(false)),button('同时发给…','',()=>mode(true)));
      content.append(modes);
    }else content.append(node('span','mb-copy','先交给'));
    const list=node('div','mt-choose');
    list.role='group';list.ariaLabel='接收任务的队友';
    const note=node('p','mb-copy mt-dispatch-note');
    note.ariaLive='polite';
    const ask=node('textarea','mb-field');
    ask.ariaLabel='协作任务';ask.maxLength=1800;
    if(draft)ask.value=draft.task;
    for(const k of j.ids){
      const b=button(peer(j,k),'',()=>{
        if(multi){
          if(selected.has(k))selected.delete(k);else selected.add(k);
        }else{target=k;ask.focus()}
        update();
      });
      const check=node('span','mt-check');check.append(DualIcon('check',13));
      b.replaceChildren(check,avatar(type(k)),node('span','mt-name',peer(j,k)));
      b.title=peer(j,k)+' · '+j.labels[k]+' · '+labelHost(k.split(':')[1]);
      list.append(b);
    }
    const submit=button('发送','arrow-up',async()=>{
      const brief=ask.value.trim();
      if(sending||!brief||multi&&selected.size<2)return;
      const ids=multi?j.ids.filter(k=>selected.has(k)):[target];
      sending=true;update();
      let updated;
      try{
        updated=multi?await request('broadcast',{id:j.id,ids,brief}):
          await request('ask',{id:j.id,to:target,brief,fromDraft:!!draft?.restored});
      }catch(err){sending=false;update();throw err}
      receive(updated);
      if(!panel.open||!ask.isConnected)return;
      panel.close();
      if(!multi||!ids.includes(activeKey()))await show(ids[0]);
    });
    submit.classList.add('mb-primary');
    function mode(value){
      multi=value;
      if(multi&&!selected)selected=new Set(j.ids.length===2?j.ids:[target]);
      ask.placeholder=multi?'写一条任务，让选中的队友各自处理。':'比如，检查代码和说明，请队友复核有分歧的地方。';
      update();
    }
    function validate(){submit.disabled=sending||!ask.value.trim()||multi&&selected.size<2}
    function update(){
      ask.readOnly=sending;
      for(const [i,b] of [...modes.children].entries()){
        b.ariaPressed=String(multi===(i===1));b.disabled=sending;
      }
      for(const [i,b] of [...list.children].entries()){
        b.role=multi?'checkbox':null;
        b.ariaChecked=multi?String(selected.has(j.ids[i])):null;
        b.ariaPressed=multi?null:String(target===j.ids[i]);
        b.disabled=sending;
      }
      note.textContent=multi?(selected.size<2?'请至少勾选两位队友。':'已选 '+selected.size+' 人，任务将分别送到各自的终端。'):
        draft?'以你的名义重新发起，原记录保留。':'先交给一位队友，由它按需分工。';
      submit.lastChild.textContent=submit.title=submit.ariaLabel=sending?'提交中…':multi&&selected.size>=2?'发送给 '+selected.size+' 人':'发送';
      validate();
    }
    ask.oninput=validate;
    content.onkeydown=e=>{
      if(e.key!=='Enter'||!(e.metaKey||e.ctrlKey)||e.isComposing)return;
      e.preventDefault();e.stopPropagation();
      if(!e.repeat)submit.click();
    };
    mode(false);
    content.append(list,note,ask);
    footer.append(node('span','mb-fill'),node('small','mb-copy mt-shortcut',/Mac/.test(navigator.platform)?'⌘ ↵':'Ctrl ↵'),submit);
    ask.focus();
  }
  // Native failure messages can contain tool arguments. Keep them in the terminal.
  function issue(r){
    const why=r.reason||'';
    if(/审批未通过|拒绝|驳回|未批准|denied|declined|rejected/i.test(why))return '审批未通过';
    if(/正在同步终端画面/.test(why))return '同步终端后自动投递';
    if(/超时|timeout/i.test(why))return '等待超时，请查看原终端';
    if(/草稿/.test(why))return '请先在原终端发送或清空草稿';
    if(/信任/.test(why))return '请先在原终端确认目录权限';
    if(/登录/.test(why))return '请先在原终端登录';
    if(/授权|审批|权限/.test(why))return '请在原终端处理授权请求';
    if(/菜单|确认提示/.test(why))return '请在原终端完成选择';
    if(/加宽/.test(why))return '请加宽原终端窗口';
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
    if(r.wakeFor?.length&&['working','done'].includes(r.state))return '已返回';
    if(r.wakeFor?.length&&['sending','submitted'].includes(r.state))return '正在返回';
    if(r.state==='done')return '已答复';
    if(r.state==='working')return '已送达 · 处理中';
    if(r.state==='submitted')return '已提交 · 等终端接收';
    const label=r.state==='stopped'?'已断开':titles[rowStage(r)];
    if(!features().deliveryTimes&&!/未发送|未送出/.test(r.reason||''))return label;
    if(r.acceptedAt)return '已送达 · '+label;
    if(r.submittedAt)return label+' · 已提交，接收未核实';
    return label+' · 未送出';
  }
  function renderEntries(feedBox,j){
    const expanded=new Map([...feedBox.querySelectorAll('details')].map(e=>[e.dataset.topic,e.open]));
    const original=new Map(j.rows.map(r=>[r.no,r]));
    const content=document.createDocumentFragment();
    function entry(r,recipient=false,sharedTask=false){
      const row=node('div','mr-answer mt-entry');
      const line=node('div','mt-head');
      const wake=r.wakeFor?.length;
      if(wake){
        const sources=[...new Set(r.wakeFor.map(n=>original.get(n)?.to).filter(Boolean))];
        const names=sources.map(k=>peer(j,k)).join('、');
        const sender=node('span','mt-return',names?names+'的结果':wake+' 条结果');
        sender.title=sender.textContent;
        line.append(sender);
      }else if(!recipient)line.append(r.from?teamButton(j,r.from):node('span','',r.broadcast?'我 · 群发':'我'));
      if(r.to&&!recipient)line.append(DualIcon('arrow-right',14));
      if(r.to)line.append(teamButton(j,r.to));
      const state=node('small','',delivery(r));
      if(r.to)state.dataset.stage=rowStage(r);
      if(r.acceptedAt||r.submittedAt)state.title=(r.acceptedAt?'终端接收于 ':'提交于 ')+new Date(r.acceptedAt||r.submittedAt).toLocaleTimeString('zh-CN');
      line.append(node('span','mb-fill'),state);
      row.append(line);
      if(r.task&&!wake&&!sharedTask)row.append(node('p','mb-copy',r.task));
      if(['attention','failed','queued'].includes(r.state))row.append(node('p','mt-reason',issue(r)));
      if(r.text&&r.state!=='failed')row.append(node('p','',r.text));
      if(!wake&&!ended(j)&&!j.paused&&r.state==='failed'&&r.task&&!r.submittedAt&&!r.channel&&/未发送|未送出/.test(r.reason||'')){
        row.append(button('重新编辑','pencil-line',()=>task(j,r)));
      }
      return row;
    }
    function item(r){
      if(!r.requests)return entry(r);
      const {requests,returns}=r,first=requests[0];
      const names=requests.map(t=>peer(j,t.to)).join('、');
      const sender=first.from?peer(j,first.from):'我';
      const done=requests.filter(t=>t.state==='done').length;
      const problem=[...requests,...returns].find(t=>t.state==='failed'||blocked(rowStage(t)));
      const group=node('details','mt-batch');
      group.dataset.topic='round-'+first.no;
      group.open=expanded.get(group.dataset.topic)??(!!problem||done<requests.length&&!ended(j));
      const title=node('summary'),progress=node('small','','已答复 '+done+'/'+requests.length);
      if(problem){
        progress.dataset.stage=rowStage(problem);
        progress.prepend(titles[progress.dataset.stage]+' · ');
      }
      const tasks=[...new Set(requests.map(t=>t.task))];
      title.append(DualIcon('chevron-right',14),node('b','',sender+' → '+names),progress,
        node('span','mb-copy mt-preview',tasks.join(' · ')));
      group.append(title);
      const common=tasks.length===1;
      if(common)group.append(node('p','mb-copy mt-common',first.task));
      for(const t of requests)group.append(entry(t,true,common));
      for(const t of returns)group.append(entry(t));
      return group;
    }
    if(j.draft){
      const draft=node('div','mr-answer mt-entry');
      draft.append(node('strong','','未发送的草稿 · '+peer(j,j.draft.to)),node('p','mb-copy',j.draft.task));
      if(!ended(j)&&!j.paused)draft.append(button('重新编辑','pencil-line',()=>task(j,{...j.draft,restored:true})));
      content.append(draft);
    }
    const topics=new Map((j.channels||[]).map(c=>[c.id,{...c,items:c.posts.slice()}]));
    const feed=[...topics.values()],rounds=new Map();
    for(const r of j.rows){
      const list=r.channel?topics.get(r.channel).items:feed;
      if(r.batch&&r.batchSize!==1){
        if(!rounds.has(r.batch)){
          const group={at:r.at,requests:[],returns:[]};
          rounds.set(r.batch,group);list.push(group);
        }
        const group=rounds.get(r.batch);
        group.requests.push(r);group.at=Math.max(group.at,r.at);
      }else if(r.wakeFor?.length){
        // A combined return can cover several rounds. Show it once, with
        // the original recipients, rather than duplicating their answers.
        const batch=original.get(r.wakeFor[0])?.batch,group=rounds.get(batch);
        if(group&&r.wakeFor.every(n=>original.get(n)?.batch===batch)){
          group.returns.push(r);group.at=Math.max(group.at,r.at);
        }else list.push(r);
      }else list.push(r);
    }
    for(const c of topics.values()){
      c.items.sort((a,b)=>a.at-b.at);
      c.at=c.items.at(-1).at;
    }
    for(const r of feed.sort((a,b)=>b.at-a.at)){
      if(!r.items){content.append(item(r));continue}
      const group=node('details','mt-topic');
      group.dataset.topic=r.id;group.open=expanded.get(r.id)??false;
      const title=node('summary');
      title.append(DualIcon('chevron-right',14),node('b','',r.title),node('span','mb-copy',r.members.map(k=>peer(j,k)).join('、')+' · '+r.items.length+' 条'));
      group.append(title,...r.items.map(item));
      content.append(group);
    }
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
  function rowStage(r){
    if(r.state==='attention'||r.state==='queued'){
      const why=r.reason||'';
      if(/正在同步终端画面/.test(why))return 'queued';
      if(/草稿/.test(why))return 'draft';
      if(/登录/.test(why))return 'login';
      if(/占用|另一个窗口/.test(why))return 'locked';
      if(/信任|授权|权限|审批/.test(why))return 'approval';
      if(/菜单|确认提示/.test(why))return 'menu';
    }
    if(r.wakeFor?.length){
      if(['sending','submitted'].includes(r.state))return 'returning';
      if(['working','done'].includes(r.state))return 'returned';
    }
    return r.state==='working'?'receipt':r.state;
  }
  function stage(j,key,r){
    const state=j.presence?.[key];
    if(!r)return state==='draft'?'':state;
    const phase=rowStage(r);
    if(['login','menu','locked'].includes(phase)||r.reason==='正在同步终端画面')return phase;
    if(state==='approval')return state;
    if(state==='draft'&&['queued','attention'].includes(phase))return 'draft';
    return phase;
  }
  const blocked=phase=>['attention','approval','draft','locked','login','menu'].includes(phase);
  function renderTeam(j){
    const line=node('div','mr-line mt-line');
    line.dataset.state=j.phase;
    const state=node('span','mt-state',j.paused&&!ended(j)?'已暂停':ended(j)?'已断开':'协作');
    line.append(state);
    const trail=node('div','mt-trail');
    if(!ended(j)&&j.active.length){
      const priority=r=>blocked(stage(j,r.to,r))?0:r.state==='queued'?2:1;
      const r=j.active.reduce((best,row)=>priority(row)<priority(best)?row:best);
      const phase=stage(j,r.to,r);
      const multi=r.batchSize>1;
      const pending=multi?j.active.filter(t=>t.batch===r.batch):[r];
      const from=r.wakeFor?.length?'队友结果':r.from?peer(j,r.from):r.broadcast?'我 · 群发':'我';
      const to=blocked(phase)?peer(j,r.to):pending.map(t=>peer(j,t.to)).join('、');
      const waiting=multi?'待答复 '+pending.length+'/'+r.batchSize:'';
      const label=multi?(blocked(phase)?titles[phase]+' · ':'')+waiting:titles[phase];
      const route=button(from+' → '+to+' '+label,'',()=>pending.length>1&&!blocked(phase)?log(j):show(r.to));
      route.replaceChildren(node('span','',from),DualIcon('arrow-right',13),node('span','',to));
      const badge=node('span','mt-action',label);
      badge.dataset.stage=phase;
      route.append(badge);route.classList.add('mt-link');
      route.title=pending.map(t=>(multi?peer(j,t.to)+' · ':'')+delivery(t)+(t.reason?' · '+issue(t):'')).join('\n');
      trail.append(route);
      const count=new Set(j.active.map(t=>t.batch||t)).size;
      if(count>1)trail.append(node('small','mt-note','另有 '+(count-1)+' 项'));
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
      if(!ended(j)&&j.last?.wakeFor?.length&&j.last.state==='done'){
        const returned=node('small','mt-note','结果已返回');
        returned.title='已返回给 '+peer(j,j.last.to);
        trail.append(returned);
      }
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
    if(!team(j))return j&&now(j)===key?j.phase:'';
    const row=j.active.find(r=>r.to===key);
    const phase=stage(j,key,row);
    if(['login','locked','menu'].includes(phase))return 'attention';
    return ['receipt','returning','returned'].includes(phase)?row.state:phase;
  }
  return {compose,primary,receive,sync,render,updateAction,stateFor};
};
