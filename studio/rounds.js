// The transcript is the native CLI itself. This strip only routes attention
// and lets the owner stop or resume delivery between existing terminals.
window.MioRounds=function({node,button,avatar,teams,panes,onChange,projectName,labelHost,api,openPanel,panel,layout,dock,
  create,activeKey,terminalInfo,focusPane,launchCli,nativeCodex,reconnect,chooseInputs,say,compactLauncher,features}){
  const strip=node('div','mr-strip');
  layout.insertBefore(strip,dock);
  const jobs=new Map();
  const titles={queued:'已排队',sending:'发送中',submitted:'等待接收',connected:'已连接',approval:'待授权',draft:'等草稿',busy:'终端忙碌',preparing:'检查终端',waiting:'等待接收',working:'处理中',attention:'等终端',paused:'已暂停',stopped:'已接管',failed:'未完成',done:'已完成',receipt:'已送达',returning:'回传中',returned:'已返回',login:'待登录',locked:'等解锁',menu:'待选择'};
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
  const chat=MioTeamChat({node,button,avatar,layout,request,receive,peer,show,ended,issue,delivery,log,say,activeKey});
  const canLead=key=>terminalInfo(key)?.teamReady!==false;
  const leader=keys=>keys.includes(activeKey())&&canLead(activeKey())?activeKey():keys.find(canLead)||keys[0];
  const dispatchLabel=label=>'交给 '+(label.length>16?label.slice(0,15)+'…':label);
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
  const shortcut=()=>node('small','mb-copy mt-shortcut',/Mac/.test(navigator.platform)?'⌘ ↵':'Ctrl ↵');
  function taskPanel(){
    const view=openPanel('交代任务');
    panel.classList.add('mb-settings');
    view.content.classList.add('mt-compose');
    const mark=panel.querySelector('.mb-panel-head .mb-avatar');
    mark.replaceChildren(DualIcon('share-2',16));
    return view;
  }
  function dispatchModes(change){
    const modes=node('div','mt-dispatch');
    modes.role='group';modes.ariaLabel='分工方式';
    modes.append(button('自主分工','',()=>change(false)),button('同时发送','',()=>change(true)));
    return modes;
  }
  function markMode(modes,multi,busy){
    for(const [i,b] of [...modes.children].entries()){
      b.ariaPressed=String(multi===(i===1));b.disabled=busy;
    }
  }
  function compose(draft=editing||{}){
    editing=null;
    const windows=[...panes.values()].filter(p=>p.kind==='pty'&&p.receive);
    const reasons=new Map(windows.map(p=>[p.key,unavailable(p)]));
    const available=windows.filter(p=>!reasons.get(p.key));
    const main=leader(available.map(p=>p.key));
    const first=available.find(p=>p.key===main);
    const selected=draft.selected?.filter(key=>available.some(p=>p.key===key))||
      (available.length===2?[first.key,available.find(p=>p!==first).key]:first?[first.key]:[]);
    let rounds=draft.rounds||1,free=draft.free!==false;
    const {content,footer}=free?taskPanel():openPanel('按轮复核',first?.card.type);
    const ask=node('textarea','mb-field mr-ask');
    ask.placeholder='要一起完成什么？';ask.ariaLabel='协作任务';ask.maxLength=free?1800:2000;ask.value=draft.text||'';
    const prefs=free&&preferences(draft);
    const canBroadcast=free&&features().connectBroadcast===true;
    let multi=canBroadcast&&!!draft.multi;
    const snapshot=()=>({selected,rounds,free,multi,text:ask.value,...(free&&prefs.values())});
    const modes=dispatchModes(value=>{multi=value;refresh();ask.focus()});
    if(canBroadcast)content.append(modes);
    const member=key=>panes.get(key).alias||teams[type(key)]+' '+panes.get(key).number;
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
    const start=button('发送','arrow-up',async()=>{
      if(starting||selected.length<2)return;
      const brief=ask.value.trim();
      if(!free&&!brief)return ask.focus();
      if(free&&!prefs.valid())return;
      starting=true;refresh();
      const ids=selected.slice();
      let j;
      try{
        j=await request(free?'connect':'start',{brief,ids,rounds,...(free&&prefs.values()),...(multi&&brief&&{broadcast:true}),
          numbers:ids.map(key=>panes.get(key).number),aliases:ids.map(key=>panes.get(key)?.alias||'')});
      }catch(error){starting=false;refresh();throw error}
      receive(j);
      if(!panel.open||!ask.isConnected)return;
      panel.close();
      if(!multi||!ids.includes(activeKey()))await show(ids[0]);
    });
    start.classList.add('mb-primary');
    content.append(help,list);
    if(available.length<2)content.append(choices,add);
    if(free){
      content.append(ask,consent);
      if(features().teamPreferences)content.append(prefs.section);
    }else content.append(ask,cycles,route,consent);
    let currentVerb;
    function updateVerb(){
      const hasTask=!!ask.value.trim();
      const verb=starting?'提交中…':!free?'开始复核':!hasTask?'仅连接':multi&&selected.length>1?'发给 '+selected.length+' 个窗口':!multi&&selected.length?dispatchLabel(member(selected[0])):'发送';
      if(free)consent.textContent=!hasTask?'留空只连接窗口，不调用模型。':multi?'每个窗口独立处理，分别回复。':
        selected.length<2?'请至少选两位队友。':!canLead(selected[0])?'此窗口暂时只能接收任务，无法主动分工。':member(selected[0])+' 负责分工和汇总。';
      if(currentVerb===verb)return;
      currentVerb=verb;
      start.ariaLabel=start.title=verb;
      start.replaceChildren(DualIcon(free&&hasTask?'arrow-up':'arrow-right',15),verb);
    }
    ask.oninput=()=>{if(!starting)updateVerb()};
    ask.onkeydown=e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing){e.preventDefault();if(!e.repeat)start.click()}};
    const simple=button('后台文字复核','file-text',chooseInputs);
    simple.title='使用后台文字任务，不向终端发送';
    footer.append(simple,node('span','mb-fill'),shortcut(),start);
    function refresh(){
      updateVerb();
      ask.readOnly=starting;
      if(free){
        markMode(modes,multi,starting);
        ask.placeholder=multi?'把同一条任务发给所选窗口，各自回复。':'描述任务，负责人会按需分工。';
      }
      cycles.hidden=free;
      simple.hidden=free;
      help.hidden=free&&selected.length>=2;
      help.textContent=free?(available.length<2?'还需要 '+(2-available.length)+' 个可用终端。':'至少选择两个终端'):available.length<2?(windows.length>available.length?
        '需要两个可输入的终端。点击待处理的窗口，可回到原生 CLI 处理。':'打开至少两个终端，第一个主笔，其余依次复核。'):
        '按顺序选择窗口。第一个负责主笔，复核后再交回它。';
      for(const p of available){
        const i=selected.indexOf(p.key);
        const b=options.get(p.key);
        b.disabled=starting;
        if(free){
          b.ariaChecked=String(i!==-1);
          const lead=leaders.get(p.key);
          lead.hidden=i===-1||multi;
          lead.disabled=starting||i===0;
          lead.ariaPressed=String(i===0);
          lead.textContent=i===0?'负责人':'设为负责人';
        }else{
          b.ariaPressed=String(i!==-1);
          b.lastChild.textContent=i===0?'主笔':i>0?'复核 '+i:'选择';
        }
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
    const options=new Map(),leaders=new Map();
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
        node('small','',[!canLead(p.key)?'仅接收':p.alias?teams[p.card.type]:'',labelHost(p.card.host),p.card.cwd?projectName(p.card.cwd):'用户目录'].filter(Boolean).join(' · ')));
      if(free&&!reason){
        const row=node('div','mt-member');
        const check=node('span','mt-check');check.append(DualIcon('check',13));
        b.role='checkbox';
        b.replaceChildren(check,avatar(p.card.type),context);
        const lead=button('让 '+member(p.key)+' 负责','',()=>{
          selected.splice(selected.indexOf(p.key),1);selected.unshift(p.key);
          refresh();ask.focus();
        });
        lead.classList.add('mt-first');
        row.append(b,lead);list.append(row);leaders.set(p.key,lead);
      }else{
        b.replaceChildren(avatar(p.card.type),context,node('em','',reason));
        if(reason){b.classList.add('mr-blocked');b.title='前往窗口 · '+reason}
        list.append(b);
      }
      options.set(p.key,b);
    }
    for(let n=1;n<=5;n++){
      const b=button(n+' 轮','',()=>{rounds=n;refresh()});b.textContent=String(n);b.value=n;cycles.append(b);
    }
    cycles.append(cost);refresh();
    if(!free||selected.length>=2)ask.focus();else options.get(first?.key)?.focus();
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
      author.title=author.ariaLabel='前往窗口 · '+name(t.key);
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
    return j.aliases?.[key]||p?.alias||(teams[type(key)]+' '+j.labels[key].replace(/^\D+/,''));
  }
  function teamButton(j,key){
    if(j.offline?.includes(key)){
      const unavailable=node('span','mt-peer mt-offline');
      unavailable.append(avatar(type(key)),node('span','',peer(j,key)+' · 已退出'));
      return unavailable;
    }
    const b=button('切换到 '+peer(j,key),'',()=>{
      if(panel.contains(b))panel.close();
      return show(key);
    });
    b.classList.add('mt-peer');
    b.replaceChildren(avatar(type(key)),node('span','',peer(j,key)));
    b.title=[peer(j,key),j.models?.[key],j.labels[key],labelHost(key.split(':')[1])].filter(Boolean).join(' · ');
    return b;
  }
  function task(j,draft){
    const {content,footer}=taskPanel();
    let target=draft?(j.ids.includes(draft.to)?draft.to:''):leader(j.ids);
    let multi=false,sending=false,selected;
    const modes=dispatchModes(mode);
    if(!draft&&features().broadcast===true){
      content.append(modes);
    }
    const recipient=node('div','mt-recipient');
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
      b.replaceChildren(check,avatar(type(k)),node('span','mt-name',peer(j,k)+(canLead(k)?'':' · 仅接收')));
      b.title=peer(j,k)+' · '+j.labels[k]+' · '+labelHost(k.split(':')[1]);
      list.append(b);
    }
    const submit=button('发送','arrow-up',async()=>{
      const brief=ask.value.trim();
      if(sending||!brief||(multi?selected.size<2:!target))return;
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
      ask.placeholder=multi?'把同一条任务发给所选窗口。':'描述任务和期望的结果。';
      update();
    }
    function validate(){submit.disabled=sending||!ask.value.trim()||(multi?selected.size<2:!target)}
    function update(){
      ask.readOnly=sending;
      markMode(modes,multi,sending);
      recipient.textContent=list.ariaLabel=multi||draft?'收件人':'负责人';
      for(const [i,b] of [...list.children].entries()){
        b.role=multi?'checkbox':null;
        b.ariaChecked=multi?String(selected.has(j.ids[i])):null;
        b.ariaPressed=multi?null:String(target===j.ids[i]);
        b.disabled=sending;
      }
      note.textContent=multi?(selected.size<2?'请至少勾选两位队友。':'每个窗口独立处理，分别回复。'):
        !target?'原窗口已退出，请选择接收人。':draft?'只发送这份草稿，不会再次群发。':!canLead(target)?'此窗口暂时只能接收任务，无法主动分工。':peer(j,target)+' 负责分工和汇总。';
      submit.lastChild.textContent=submit.title=submit.ariaLabel=sending?'提交中…':multi&&selected.size>=2?'发给 '+selected.size+' 个窗口':!multi&&target?dispatchLabel(peer(j,target)):'发送';
      validate();
    }
    ask.oninput=validate;
    content.onkeydown=e=>{
      if(e.key!=='Enter'||!(e.metaKey||e.ctrlKey)||e.isComposing)return;
      e.preventDefault();e.stopPropagation();
      if(!e.repeat)submit.click();
    };
    mode(false);
    content.append(recipient,list,ask,note);
    footer.append(node('span','mb-fill'),shortcut(),submit);
    ask.focus();
  }
  // Native failure messages can contain tool arguments. Keep them in the terminal.
  function issue(r){
    const why=r.reason||'';
    if(/已退出|离线/.test(why))return r.submittedAt?'窗口已退出，请先核对原会话。':'窗口已退出，任务未送出。';
    if(r.state==='failed'&&r.submittedAt)return '已提交，请先核对原终端，避免重复发送。';
    if(/审批未通过|拒绝|驳回|未批准|denied|declined|rejected/i.test(why))return '审批未通过';
    if(/正在同步终端画面/.test(why))return '同步终端后自动投递';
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
    if(/超时|timeout/i.test(why))return '等待超时，请查看原终端';
    if(r.state==='queued')return '正在等待终端空闲';
    if(r.state==='attention')return '请先处理原终端里的提示';
    if(r.submittedAt&&!r.acceptedAt)return '请先核对原终端，避免重复发送';
    return '任务未完成，请查看原终端';
  }
  function delivery(r){
    if(!r.to)return '共享';
    if(r.state==='failed')return r.wakeFor?.length?'回传失败':!r.submittedAt&&/未发送|未送出/.test(r.reason||'')?'未送出':'未完成';
    if(r.wakeFor?.length&&['working','done'].includes(r.state))return '已返回';
    if(r.wakeFor?.length&&['sending','submitted'].includes(r.state))return '正在返回';
    if(r.state==='done')return r.returnedAt?'已送回':'已答复';
    if(r.state==='working')return '已送达';
    if(r.state==='submitted')return '等待接收';
    return r.state==='stopped'?'已断开':titles[rowStage(r)];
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
      }else if(!recipient&&r.from)line.append(teamButton(j,r.from));
      if(r.to&&!recipient&&(wake||r.from))line.append(DualIcon('arrow-right',14));
      if(r.to)line.append(teamButton(j,r.to));
      const state=node('small','',delivery(r));
      if(r.to)state.dataset.stage=rowStage(r);
      if(r.acceptedAt||r.submittedAt)state.title=(r.acceptedAt?'终端接收于 ':'提交于 ')+new Date(r.acceptedAt||r.submittedAt).toLocaleTimeString('zh-CN');
      line.append(node('span','mb-fill'),state);
      row.append(line);
      if(r.task&&!wake&&!sharedTask)row.append(node('p','mb-copy',r.task));
      if(['attention','failed'].includes(r.state)||blocked(rowStage(r)))row.append(node('p','mt-reason',issue(r)));
      if(r.text&&r.state!=='failed')row.append(node('p','',r.text));
      if(!ended(j)&&!j.paused){
        if(wake&&r.retryableReturn&&j.ids.includes(r.to)){
          const retry=button('重送结果','arrow-right',async()=>{
            if(retry.disabled)return;
            retry.disabled=true;
            try{receive(await request('retryReturn',{id:j.id,no:r.no}))}
            catch(error){retry.disabled=false;throw error}
          });
          row.append(retry);
        }else if(!wake&&r.state==='failed'&&r.task&&!r.submittedAt&&!r.channel&&/未发送|未送出/.test(r.reason||'')){
          row.append(button('编辑草稿','pencil-line',()=>task(j,r)));
        }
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
      group.open=expanded.get(group.dataset.topic)??(!!problem||first.batch===j.last?.batch||done<requests.length&&!ended(j));
      const title=node('summary'),progress=node('small','','已答复 '+done+'/'+requests.length);
      if(problem){
        progress.dataset.stage=rowStage(problem);
        progress.prepend(titles[progress.dataset.stage]+' · ');
      }
      const tasks=[...new Set(requests.map(t=>t.task))];
      title.append(DualIcon('chevron-right',14),node('b','',first.from?sender+' → '+names:names),progress,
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
    const {content,footer}=openPanel('协作详情',type(j.ids[0]));
    const prefs=preferences(j),feed=node('div','mt-feed');
    content.append(prefs.section,feed);
    const reset=button('重置次数','history',()=>action(j,'extend'));
    const send=button('交代任务','arrow-right',()=>task(jobs.get(j.id)));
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
      if(why==='请先在原终端完成登录。')return 'login';
      if(/占用|另一个窗口/.test(why))return 'locked';
      if(why==='请先在原终端处理目录信任提示。')return 'approval';
      if(why==='请先在原终端处理菜单或确认提示。')return 'menu';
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
      const from=r.wakeFor?.length?'结果':r.from?peer(j,r.from):'';
      const to=blocked(phase)||pending.length===1?peer(j,r.to):pending.length+' 个窗口';
      const waiting=pending.filter(t=>t.state==='queued').length;
      const label=multi&&!blocked(phase)&&waiting>0?'已排队 '+waiting+'/'+r.batchSize:titles[phase];
      const route=button((from?from+' → ':'')+to+' '+label,'',()=>pending.length>1&&!blocked(phase)?chat.open(j):show(r.to));
      if(from)route.replaceChildren(node('span','',from),DualIcon('arrow-right',13));
      else route.replaceChildren();
      route.append(node('span','',to));
      const badge=node('span','mt-action',label);
      badge.dataset.stage=phase;
      route.append(badge);route.classList.add('mt-link');
      route.title=pending.map(t=>(multi?peer(j,t.to)+' · ':'')+delivery(t)+(t.reason?' · '+issue(t):'')).join('\n');
      trail.append(route);
      const count=new Set(j.active.map(t=>t.batch||t)).size;
      if(count>1)trail.append(node('small','mt-note','另有 '+(count-1)+' 项'));
    }else if(j.last?.state==='failed'&&!ended(j)){
      const alert=button(peer(j,j.last.to)+' · 上次'+delivery(j.last)+'，查看详情','',()=>log(j));
      alert.title=issue(j.last);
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
    const history=button('群聊','messages-square',()=>chat.open(j));
    history.classList.add('mt-toggle');
    history.dataset.team=j.id;history.ariaExpanded=String(chat.selected(j.id));
    history.title='查看组内问答与共享话题'+(j.draftTo?' · 有未发送的草稿':'');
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
    const label='交代任务';
    if(create.ariaLabel!==label){
      create.replaceChildren(DualIcon('share-2',16),label);
      create.ariaLabel=create.title=label;
    }
    const running=[...jobs.values()].some(j=>!ended(j));
    const spare=running&&!selected&&[...panes.values()].filter(p=>p.receive&&!p.queue&&!owner(p.key)).length<2;
    create.hidden=Boolean((layout.closest('.mw-open')&&!panes.size)||spare);
  }
  function render(){
    updateAction();
    chat.sync(jobs);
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
    onChange();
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
  return {compose,primary,preferences,receive,sync,render,updateAction,stateFor,owner,chat,log,task,peer,issue,
    groups:()=>[...jobs.values()].filter(j=>team(j)&&!ended(j))};
};
