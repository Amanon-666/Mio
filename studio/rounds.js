// The transcript is the native CLI itself. This strip only routes attention
// and lets the owner stop or resume delivery between existing terminals.
window.MioRounds=function({node,button,avatar,prose,teams,panes,onChange,projectName,labelHost,api,openPanel,panel,layout,dock,
  create,activeKey,terminalInfo,focusPane,launchCli,nativeCodex,reconnect,say,compactLauncher,features}){
  const strip=node('div','mr-strip');
  layout.insertBefore(strip,dock);
  const jobs=new Map();
  const titles={queued:'已排队',sending:'发送中',submitted:'等待接收',inbox:'待领取',connected:'已连接',approval:'待授权',draft:'等草稿',busy:'终端忙碌',preparing:'检查终端',waiting:'等待接收',working:'处理中',attention:'等终端',paused:'已暂停',stopped:'已接管',failed:'未完成',done:'已完成',receipt:'已送达',returning:'正在送回',returned:'已送回',login:'待登录',locked:'等解锁',menu:'待选择'};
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
  const chat=MioTeamChat({node,button,avatar,prose,layout,create,request,receive,peer,show,ended,issue,delivery,settings,task,say,activeKey});
  const canLead=key=>terminalInfo(key)?.teamReady!==false;
  const leader=keys=>keys.includes(activeKey())&&canLead(activeKey())?activeKey():keys.find(canLead)||keys[0];
  const dispatchLabel=label=>'交给 '+(label.length>16?label.slice(0,15)+'…':label);
  let editing;
  function preferences(data){
    const section=node('details','mt-prefs'),summary=node('summary');
    const count=node('span','mb-copy');
    summary.append(DualIcon('sliders-horizontal',15),'任务偏好',count,DualIcon('chevron-down',14));
    const note=node('textarea','mb-field'),limit=node('input','mb-field');
    note.rows=2;note.maxLength=300;note.ariaLabel='任务偏好';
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
      line.append(node('span','mb-copy','对下一次任务生效'),save);
      section.append(line);
    }
    return {section,values,valid,update};
  }
  function unavailable(p){
    if(p.queue)return '原窗口占用';
    if(owner(p.key))return '已在其他组';
    const b=p.term.buffer.active,lines=[];
    const start=/^\s*[›»❯>]\s*/.test(b.getLine(b.baseY+b.cursorY)?.translateToString(true)||'')?b.cursorY+1:0;
    for(let i=start;i<p.term.rows;i++)lines.push(b.getLine(b.baseY+i)?.translateToString(true)||'');
    if(/Do you trust the contents|Yes, I trust this folder|是否信任此文件夹/i.test(lines.join(' ')))return '目录待确认';
    return '';
  }
  const shortcut=()=>node('small','mb-copy mt-shortcut',/Mac/.test(navigator.platform)?'⌘ ↵':'Ctrl ↵');
  function taskPanel(title='交代任务'){
    const view=openPanel(title);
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
    const {content,footer}=taskPanel();
    const ask=node('textarea','mb-field mr-ask');
    ask.ariaLabel='任务内容';ask.maxLength=1800;ask.value=draft.text||'';
    const prefs=preferences(draft);
    const canBroadcast=features().connectBroadcast===true;
    let multi=canBroadcast&&!!draft.multi;
    const snapshot=()=>({selected,multi,text:ask.value,...prefs.values()});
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
    const consent=node('p','mb-copy mr-consent');
    let starting=false;
    const start=button('发送','arrow-up',async()=>{
      if(starting||selected.length<2)return;
      const brief=ask.value.trim();
      if(!prefs.valid())return;
      starting=true;refresh();
      const ids=selected.slice();
      let j;
      try{
        j=await request('connect',{brief,ids,...prefs.values(),...(multi&&brief&&{broadcast:true}),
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
    content.append(ask,consent);
    if(features().teamPreferences)content.append(prefs.section);
    let currentVerb;
    function updateVerb(){
      const hasTask=!!ask.value.trim();
      const verb=starting?'提交中…':!hasTask?'仅连接':multi&&selected.length>1?'发给 '+selected.length+' 个窗口':!multi&&selected.length?dispatchLabel(member(selected[0])):'发送';
      consent.textContent=!hasTask?'留空只连接窗口，不调用模型。':multi?'每个窗口独立处理，分别回复。':
        selected.length<2?'请至少选两位队友。':!canLead(selected[0])?'此窗口暂时只能接收任务，无法主动分工。':member(selected[0])+' 负责分工和汇总。';
      if(currentVerb===verb)return;
      currentVerb=verb;
      start.ariaLabel=start.title=verb;
      start.replaceChildren(DualIcon(hasTask?'arrow-up':'arrow-right',15),verb);
    }
    ask.oninput=()=>{if(!starting)updateVerb()};
    ask.onkeydown=e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing){e.preventDefault();if(!e.repeat)start.click()}};
    footer.append(node('span','mb-fill'),shortcut(),start);
    function refresh(){
      updateVerb();
      ask.readOnly=starting;
      markMode(modes,multi,starting);
      ask.placeholder=multi?'把同一条任务发给所选窗口，各自回复。':'描述任务，负责人会按需分工。';
      help.hidden=selected.length>=2;
      help.textContent=available.length<2?'还需要 '+(2-available.length)+' 个可用终端。':'至少选择两个终端';
      for(const p of available){
        const i=selected.indexOf(p.key);
        const b=options.get(p.key);
        b.disabled=starting;
        b.ariaChecked=String(i!==-1);
        const lead=leaders.get(p.key);
        lead.hidden=i===-1||multi;
        lead.disabled=starting||i===0;
        lead.ariaPressed=String(i===0);
        lead.textContent=i===0?'负责人':'设为负责人';
      }
      start.disabled=starting||selected.length<2;
    }
    const options=new Map(),leaders=new Map();
    for(const p of windows){
      const reason=reasons.get(p.key);
      const label='窗口 '+p.number+' · '+p.title;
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
      context.append(node('b','',member(p.key)),
        node('small','',[!canLead(p.key)?'仅接收':p.alias?teams[p.card.type]:'',labelHost(p.card.host),p.card.cwd?projectName(p.card.cwd):'用户目录'].filter(Boolean).join(' · ')));
      if(!reason){
        const row=node('div','mt-member');
        const check=node('span','mt-check');check.append(DualIcon('check',13));
        b.role='checkbox';
        b.replaceChildren(check,avatar(p.card.type,p.key),context);
        const lead=button('让 '+member(p.key)+' 负责','',()=>{
          selected.splice(selected.indexOf(p.key),1);selected.unshift(p.key);
          refresh();ask.focus();
        });
        lead.classList.add('mt-first');
        row.append(b,lead);list.append(row);leaders.set(p.key,lead);
      }else{
        b.replaceChildren(avatar(p.card.type,p.key),context,node('em','',reason));
        b.classList.add('mr-blocked');b.title='前往窗口 · '+reason;
        list.append(b);
      }
      options.set(p.key,b);
    }
    refresh();
    if(selected.length>=2)ask.focus();else options.get(first?.key)?.focus();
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
    const {content,footer}=openPanel('复核记录',type(j.ids[0]));
    content.append(node('strong','',item.brief));
    for(const t of item.turns){
      const author=button(name(t.key),'',async()=>{panel.close();await show(t.key)});
      author.prepend(avatar(type(t.key),t.key));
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
    return window.MioTalk?.person(key)?.alias||j.aliases?.[key]||p?.alias||(teams[type(key)]+' '+j.labels[key].replace(/^\D+/,''));
  }
  function settings(j,refresh){
    const view=node('div','mb-detail mt-settings');
    const prefs=preferences(j),members=node('div','mt-peers'),commands=node('div','mt-commands');
    view.append(prefs.section,commands,members);
    function update(data){
      const done=ended(data);
      prefs.section.hidden=!features().teamPreferences||done;
      prefs.update(data);
      commands.replaceChildren(button('刷新消息','history',refresh));
      if(prefs.section.hidden)commands.append(node('small','mb-copy','已用 '+data.used+' / '+data.limit+' 次'));
      if(!done){
        if(data.used)commands.append(button('重置次数','rotate-ccw',()=>action(data,'extend')));
        if(!data.paused&&data.ids.length>1&&features().broadcast)
          commands.append(button('同时发送…','share-2',()=>task(data,null,true)));
        const pause=button(data.paused?'继续发送':'暂停发送',data.paused?'play':'pause',()=>action(data,data.paused?'resume':'pause'));
        pause.title='只影响后续消息，不中断当前任务';
        const stop=button('断开连接','circle-stop',()=>action(data,'stop'));
        stop.title='保留所有终端，停止转发消息';
        commands.append(pause,stop);
      }else commands.append(button('收起记录','x',()=>action(data,'dismiss')));
      members.replaceChildren();
      for(const key of [...data.ids,...data.offline]){
        const b=button('前往 '+peer(data,key),'',()=>show(key));
        b.disabled=done||!data.ids.includes(key);
        b.title=[peer(data,key),data.models?.[key],data.labels[key],labelHost(key.split(':')[1])].filter(Boolean).join(' · ');
        b.replaceChildren(avatar(type(key),key),node('span','',peer(data,key)));
        const label=data.offline.includes(key)?(terminalInfo(key)?.disconnected?'连接中断':'已退出'):done?'':titles[stage(data,key)]||(!canLead(key)?'仅接收':'');
        if(label)b.append(node('small','',label));
        members.append(b);
      }
    }
    update(j);
    return {view,update};
  }
  function task(j,draft,broadcast=false){
    const {content,footer}=taskPanel(broadcast?'同时发送':draft?'编辑草稿':undefined);
    let target=draft?(j.ids.includes(draft.to)?draft.to:''):leader(j.ids);
    let multi=false,sending=false,selected;
    const modes=dispatchModes(mode);
    if(!broadcast&&!draft&&features().broadcast===true){
      content.append(modes);
    }
    const recipient=node('div','mt-recipient');
    const list=node('div','mt-choose');
    list.role='group';list.ariaLabel='接收任务的队友';
    const note=node('p','mb-copy mt-dispatch-note');
    note.ariaLive='polite';
    const ask=node('textarea','mb-field');
    ask.ariaLabel='任务内容';ask.maxLength=1800;
    if(draft)ask.value=draft.task;
    for(const k of j.ids){
      const b=button(peer(j,k),'',()=>{
        if(multi){
          if(selected.has(k))selected.delete(k);else selected.add(k);
        }else{target=k;ask.focus()}
        update();
      });
      const check=node('span','mt-check');check.append(DualIcon('check',13));
      b.replaceChildren(check,avatar(type(k),k),node('span','mt-name',peer(j,k)+(canLead(k)?'':' · 仅接收')));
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
      if(multi&&!selected)selected=new Set(broadcast?[]:j.ids.length===2?j.ids:[target]);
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
    mode(broadcast);
    content.append(recipient,list,ask,note);
    footer.append(node('span','mb-fill'),shortcut(),submit);
    ask.focus();
  }
  // Losing contact is not a failure. Name only the last step that was
  // confirmed, and only call a message unsent when it certainly was.
  function outcome(r){
    const sent=r.submittedAt||r.recovery==='verify';
    if(r.wakeFor?.length)return !sent?'未送回':r.acceptedAt?'已送回':'未确认送回';
    if(!sent)return '未送出';
    if(!r.acceptedAt)return '未确认收到';
    return r.recovery==='verify'||/退出|断开|离线|关闭|超时|没有收到|核对/.test(r.reason||'')?'未收到答复':'未完成';
  }
  // Native failure messages can contain tool arguments. Keep them in the terminal.
  function issue(r){
    const why=r.reason||'',gone=/已退出|离线/.test(why)?'对方已离线。':'';
    if(r.state==='failed'){
      const result=outcome(r);
      if(result==='未确认收到')return gone+'还不能确认对方收到这条消息。请先看原对话，不要重发';
      if(result==='未收到答复')return gone+'对方已收到，答复还没有传回。请先看原对话';
      if(result==='未确认送回')return '答复已保存，还不能确认发起人收到';
      if(result==='已送回')return '答复已送回，后续没有完成';
      if(result==='未送出'&&why.includes('未能核对完整草稿'))return '未能核对完整草稿，请先查看原终端，不要重发';
      if(result==='未完成')return /审批未通过|拒绝|驳回|未批准|denied|declined|rejected/i.test(why)?'审批未通过':'对方已收到，但没有完成。原因在原对话里';
      if(gone||/未发送|未送出/.test(why))return result==='未送回'?'答复已保存，还没有送回':gone+'消息没有送出';
    }
    if(gone)return gone;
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
    if(r.state==='submitted'&&r.mail==='inbox')return titles.inbox;
    if(!r.to)return '共享';
    if(r.state==='failed')return issue(r);
    if(r.wakeFor?.length&&['working','done'].includes(r.state))return '已返回';
    if(r.wakeFor?.length&&['sending','submitted'].includes(r.state))return '正在返回';
    if(r.state==='done')return r.returnedAt?'已送回':'已答复';
    if(r.state==='working')return '已送达';
    if(r.state==='submitted')return '等待接收';
    return r.state==='stopped'?'已断开':titles[rowStage(r)];
  }
  function rowStage(r){
    if(r.state==='submitted'&&r.mail==='inbox')return 'inbox';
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
  // Share the existing conversation popover and scoped team history.
  // Until someone opens the avatar, the wall needs only summary data.
  let letter;
  async function showMail(anchor,p,j,r){
    if(letter?.anchor===anchor&&letter.box.matches(':popover-open')){
      letter.box.hidePopover();return;
    }
    const mail=p.mail,box=MioTalk.menu(anchor,'mt-mail');
    // Keep clicks on the trigger inside the popover's light-dismiss
    // boundary. Otherwise pointerup closes it and click opens it again.
    anchor.popoverTargetElement=box;
    const current=letter={box,anchor,key:mail.key};
    box.addEventListener('toggle',()=>{
      if(box.matches(':popover-open'))return;
      if(anchor.popoverTargetElement===box)anchor.popoverTargetElement=null;
      if(letter===current)letter=null;
    });
    const head=node('div','mt-mail-head'),body=node('div','mt-mail-body');
    const status=node('span','',mail.summary);
    head.append(mail.face(),node('strong','',mail.name),status);
    const actions=node('div','mt-mail-actions');
    actions.append(button('查看往来','messages-square',()=>{box.hidePopover();chat.open(jobs.get(j.id))}));
    box.append(head,body,actions);
    const paint=async()=>{
      const version=p.mail.state;
      status.textContent=p.mail.summary;
      if(version==='submitted'&&p.mail.passive&&actions.childElementCount===1){
        const read=button('复制收信提示','copy',async()=>{
          await copyTextToClipboard('请调用 mio_state 查看来信，按 inbox 的 id 用 mio_find 领取并处理。');
          say('已复制收信提示');
        });
        read.title='此终端会在下次使用成员工具时收到来信，也可手动提醒。';
        actions.prepend(read);
      }else if(version!=='submitted'&&actions.childElementCount>1)actions.firstChild.remove();
      try{
        const data=await request('trail',{key:p.key,group:j.id,no:r.no});
        if(letter!==current||version!==p.mail?.state)return;
        const g=data.groups[0],row=g?.rows.find(t=>t.no===r.no);
        body.replaceChildren();
        const show=(title,text)=>{
          if(text)body.append(node('small','',title),node('p','',text));
        };
        if(!row){body.textContent='请在往来中查看这条消息。';return}
        if(row.wakeFor){
          for(const item of g.rows)if(row.wakeFor.includes(item.no))show(peer(g,item.to),item.text||item.reason);
        }else{
          show('任务',row.task);
          show('答复',row.text);
        }
        if(row.state==='failed')show('未完成',row.reason);
        if(row.mail==='inbox'&&row.state==='submitted')body.append(node('small','','下次使用成员工具时会收到这条来信。'));
      }catch(e){if(letter===current)body.textContent=e.message}
    };
    current.repaint=paint;
    await paint();
  }
  function incoming(p,j,r){
    if(p.kind!=='pty'||!r?.mail)return;
    const from=r.from||r.origin;
    const name=from?peer(j,from):'协作任务';
    return {key:j.id+'/'+r.no,name,face:()=>from?avatar(type(from),from):DualIcon('users',18),
      state:r.state,passive:r.mail==='inbox',summary:delivery(r),open:anchor=>showMail(anchor,p,j,r)};
  }
  function renderTeam(j){
    if(ended(j)||!j.paused&&!j.active.length)return;
    // If every active exchange is already in its terminal header there
    // is no reason to reserve a second status strip over the wall.
    if(!j.paused&&j.active.every(r=>r.mail&&panes.get(r.to)?.mail?.key===j.id+'/'+r.no&&
      panes.get(r.to).el.getClientRects().length&&!blocked(stage(j,r.to,r))))return;
    const line=node('div','mr-line mt-line');
    line.dataset.state=j.phase;
    const trail=node('div','mt-trail');
    if(j.paused){
      const names=j.ids.map(k=>peer(j,k)).join('、');
      const link=button(names+' · 已暂停','',()=>chat.open(j));
      link.classList.add('mt-paused');
      trail.append(link);
    }else{
      const priority=r=>blocked(stage(j,r.to,r))?0:r.state==='queued'?2:1;
      const r=j.active.reduce((best,row)=>priority(row)<priority(best)?row:best);
      const phase=stage(j,r.to,r);
      const multi=r.batchSize>1;
      const pending=multi?j.active.filter(t=>t.batch===r.batch):[r];
      const from=r.direct?'你':r.wakeFor?.length?'结果':r.from?peer(j,r.from):'';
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
    }
    const toggle=button(j.paused?'继续':'暂停',j.paused?'play':'pause',()=>action(j,j.paused?'resume':'pause'));
    toggle.title='只影响后续消息，不中断当前任务';
    line.append(trail,toggle);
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
    strip.replaceChildren();
    for(const p of panes.values()){
      const j=owner(p.key),event=team(j)&&j.active.find(t=>t.to===p.key);
      p.stage=team(j)?stage(j,p.key,event):j&&now(j)===p.key?j.phase:'';
      p.teamStatus=titles[p.stage];
      const prior=p.mail;
      p.mail=incoming(p,j,event||j?.latestAssignments?.find(t=>t.to===p.key));
      if(prior&&letter?.key===prior.key){
        if(p.mail?.key!==prior.key)letter.box.hidePopover();
        else if(prior.state!==p.mail.state||prior.summary!==p.mail.summary)letter.repaint();
      }
    }
    onChange();
    for(const j of jobs.values()){
      if(team(j)){renderTeam(j);continue}
      const row=node('div','mr-line');
      row.dataset.state=j.phase;
      const who=button(status(j),'',()=>show(now(j)));
      who.title='定位到对应终端';who.classList.add('mr-who');who.prepend(avatar(type(now(j)),now(j)));
      const note=button(j.phase==='failed'?issue(j):j.reason||j.brief,'',()=>detail(j));note.classList.add('mr-note');
      const index=node('small','mr-progress',j.completed+' / '+j.total);
      index.title='已收到的答复';
      row.append(who,index,note,button('查看复核记录','list-checks',()=>detail(j),true));
      if(ended(j))row.append(button('收起复核记录','x',()=>action(j,'dismiss'),true));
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
  return {primary,preferences,receive,sync,render,updateAction,stateFor,owner,chat,task,peer,issue,outcome,
    groups:()=>[...jobs.values()].filter(j=>team(j)&&!ended(j))};
};
