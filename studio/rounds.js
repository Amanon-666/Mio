// The transcript is the native CLI itself. This strip only routes attention
// and lets the owner stop or resume delivery between existing terminals.
window.MioRounds=function({node,button,avatar,prose,teams,panes,onChange,projectName,labelHost,api,openPanel,panel,layout,dock,
  create,activeKey,terminalInfo,focusPane,launchCli,nativeCodex,reconnect,say,compactLauncher,features}){
  const strip=node('div','mr-strip');
  layout.insertBefore(strip,dock);
  const jobs=new Map();
  const titles={queued:'已排队',sending:'发送中',submitted:'等待接收',inbox:'待领取',connected:'已连接',approval:'待授权',draft:'等草稿',busy:'终端忙碌',preparing:'检查终端',waiting:'等待接收',working:'处理中',attention:'等终端',paused:'已暂停',stopped:'已接管',failed:'未完成',done:'已完成',receipt:'已送达',returning:'正在送回',returned:'已送回',login:'待登录',locked:'等解锁',menu:'待选择'};
  const ended=j=>['stopped','failed','done'].includes(j.phase);
  const type=key=>key.split(':')[0];
  const request=(op,data)=>api('rounds',{op,...data});
  const seat=key=>window.MioTalk?.memberId(key)||key;
  function paneKey(key){
    const native=window.MioTalk?.person(key)?.native;
    return native&&seat(native)===key?native:key;
  }
  const paneFor=key=>panes.get(paneKey(key));
  function owner(id){
    const key=seat(id);
    return [...jobs.values()].find(j=>!ended(j)&&j.ids.includes(key));
  }
  function show(key){
    const pane=paneFor(key);
    if(pane)return focusPane(pane,true);
    if(window.MioTalk?.isChat(key))return MioTalk.open(key);
    return reconnect(key);
  }
  // Flow control markers are instructions to Mio, not part of the reply.
  function original(text){
    if(/^\s*\[MIO:PASS\]\s*$/i.test(text))return '复核通过';
    if(/^\s*\[MIO:REVISE\]\s*$/i.test(text))return '需要修订';
    return text.replace(/\[MIO:(?:PASS|REVISE)\]/gi,'').trim();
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
      .replace(/([（(])?(?:https?:\/\/|(?:file:\/\/)?\/(?:Users|private|var|home|tmp)\/)[^\s，。；（）()「」『』“”]+([）)])?/g,
        (_,left,right)=>left&&right?'':left||right||'')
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
  const canLead=key=>terminalInfo(paneKey(key))?.teamReady!==false;
  function leader(keys){
    const focused=seat(activeKey());
    return keys.find(k=>seat(k)===focused&&canLead(k))||keys.find(canLead)||keys[0];
  }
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
    const options=new Map();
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
          aliases:ids.map(key=>options.get(key).alias)});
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
      const lead=options.get(selected[0])?.name.textContent;
      const verb=starting?'提交中…':!hasTask?'仅连接':multi&&selected.length>1?'发给 '+selected.length+' 个窗口':!multi&&lead?dispatchLabel(lead):'发送';
      consent.textContent=!hasTask?'留空只连接窗口，不调用模型。':multi?'每个窗口独立处理，分别回复。':
        selected.length<2?'请至少选两位队友。':!canLead(selected[0])?'此窗口暂时只能接收任务，无法主动分工。':lead+' 负责分工和汇总。';
      if(currentVerb===verb)return;
      currentVerb=verb;
      start.ariaLabel=start.title=verb;
      start.replaceChildren(DualIcon(hasTask?'arrow-up':'arrow-right',15),verb);
    }
    ask.oninput=()=>{if(!starting)updateVerb()};
    ask.onkeydown=e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing){e.preventDefault();if(!e.repeat)start.click()}};
    footer.append(node('span','mb-fill'),shortcut(),start);
    function refresh(){
      ask.readOnly=starting;
      markMode(modes,multi,starting);
      ask.placeholder=multi?'把同一条任务发给所选窗口，各自回复。':'描述任务，负责人会按需分工。';
      help.hidden=selected.length>=2;
      help.textContent=available.length<2?'还需要 '+(2-available.length)+' 个可用终端。':'至少选择两个终端';
      // Preview the server's per-provider order. An alias still takes a
      // place in that order. The window number only identifies the source.
      const counts=new Map(),numbers=new Map();
      for(const key of selected){
        const provider=type(key),n=(counts.get(provider)||0)+1;
        counts.set(provider,n);numbers.set(key,n);
      }
      for(const p of available){
        const {b,name,alias,lead}=options.get(p.key),n=numbers.get(p.key),first=p.key===selected[0];
        name.textContent=alias||teams[type(p.key)]+(n?' '+n:'');
        b.ariaLabel=name.textContent+' · '+b.title;
        b.disabled=starting;
        b.ariaChecked=String(!!n);
        lead.hidden=!n||multi;
        lead.disabled=starting||first;
        lead.ariaPressed=String(first);
        lead.title=lead.ariaLabel='让 '+name.textContent+' 负责';
        lead.textContent=first?'负责人':'设为负责人';
      }
      updateVerb();
      start.disabled=starting||selected.length<2;
    }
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
      const alias=window.MioTalk?.identity(p.key)?.alias||p.alias||'';
      const context=node('span'),name=node('b','',alias||teams[p.card.type]);
      context.append(name,node('small','',['窗口 '+p.number,!canLead(p.key)?'仅接收':alias?teams[p.card.type]:'',
        labelHost(p.card.host),p.card.cwd?projectName(p.card.cwd):'用户目录'].filter(Boolean).join(' · ')));
      if(!reason){
        const row=node('div','mt-member');
        const check=node('span','mt-check');check.append(DualIcon('check',13));
        b.role='checkbox';
        b.replaceChildren(check,avatar(p.card.type,p.key),context);
        const lead=button('设为负责人','',()=>{
          selected.splice(selected.indexOf(p.key),1);selected.unshift(p.key);
          refresh();ask.focus();
        });
        lead.classList.add('mt-first');
        row.append(b,lead);list.append(row);options.set(p.key,{b,name,alias,lead});
      }else{
        b.replaceChildren(avatar(p.card.type,p.key),context,node('em','',reason));
        b.classList.add('mr-blocked');b.title='前往窗口 · '+reason;
        list.append(b);
      }
    }
    refresh();
    if(selected.length>=2)ask.focus();else options.get(first?.key)?.b.focus();
  }
  async function action(j,op){
    const result=await request(op,{id:j.id});
    if(op==='dismiss'){jobs.delete(j.id);drafts.delete(j.id);changed();render()}
    else receive(result);
  }
  function peer(j,key){
    const offline=j.offline.includes(key);
    const x=offline?window.MioTalk?.savedPeer(key,j.id):window.MioTalk?.identity(key);
    return x?.alias||j.aliases?.[key]||!offline&&paneFor(key)?.alias||(teams[type(key)]+' '+j.labels[key].replace(/^\D+/,''));
  }
  function groupNames(groups){
    const same=new Map();
    const labels=groups.map((j,i)=>{
      const available=j.ids.concat(j.reconnect||[]);
      const keys=available.length?available:j.offline;
      const label=keys.slice(0,3).map(k=>peer(j,k)).join('、')+(keys.length>3?' 等 '+keys.length+' 人':'');
      if(!same.has(label))same.set(label,[]);
      same.get(label).push(i);
      return label;
    });
    // Put the distinguishing part first so it survives a narrow sidebar.
    for(const indices of same.values()){
      if(indices.length<2)continue;
      const times=indices.map(i=>groups[i].created&&new Date(groups[i].created).toLocaleString('zh-CN',
        {month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}));
      const distinct=new Set(times).size===times.length;
      indices.forEach((i,n)=>{labels[i]=(distinct&&times[n]||groups[i].id.slice(-4))+' · '+labels[i]});
    }
    return labels;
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
        const label=data.offline.includes(key)?(terminalInfo(paneKey(key))?.disconnected?'连接中断':'已退出'):done?'':titles[stage(data,key)]||(!canLead(key)?'仅接收':'');
        if(label)b.append(node('small','',label));
        members.append(b);
      }
    }
    update(j);
    return {view,update};
  }
  const drafts=new Map();
  function task(j,draft,broadcast=false){
    const saved=!draft&&!broadcast&&drafts.get(j.id);
    const {content,footer}=taskPanel(broadcast?'同时发送':draft?'编辑草稿':undefined);
    const prior=draft||saved;
    let target=prior?(j.ids.includes(prior.to)?prior.to:''):leader(j.ids);
    let multi=false,sending=false,selected=saved?.ids&&new Set(saved.ids.filter(k=>j.ids.includes(k)));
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
    else if(saved)ask.value=saved.text;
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
      if(!draft&&!broadcast)drafts.delete(j.id);
      receive(updated);
      if(!panel.open||!ask.isConnected)return;
      panel.close();
      if(!multi||!ids.includes(activeKey()))await show(ids[0]);
    });
    submit.classList.add('mb-primary');
    function mode(value){
      multi=value;
      if(multi&&!selected)selected=new Set(broadcast||!target?[]:j.ids.length===2?j.ids:[target]);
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
    if(!draft&&!broadcast)panel.addEventListener('close',()=>{
      if(!sending&&ask.value.trim())drafts.set(j.id,{to:target,text:ask.value,ids:multi?[...selected]:undefined});
      else drafts.delete(j.id);
    },{once:true});
    mode(broadcast||!!selected);
    content.append(recipient,list,ask,note);
    footer.append(node('span','mb-fill'),shortcut(),submit);
    ask.focus();
  }
  // Losing contact is not a failure. Name only the last step that was
  // confirmed, and only call a message unsent when it certainly was.
  function outcome(r){
    if(r.issueCode==='summary'||(r.wakeFor||r.wake)&&r.acceptedAt&&r.state==='failed')return '汇总未完成';
    if(r.issueCode)return r.issueCode==='lite_parallel'?'模型拒绝了请求':'未完成';
    const sent=r.submittedAt||r.recovery==='verify';
    if(r.wakeFor||r.wake)return !sent?'未送回':r.acceptedAt?'已送回':'未确认送回';
    if(!sent)return '未送出';
    if(!r.acceptedAt)return '未确认收到';
    return r.recovery==='verify'||/退出|断开|离线|关闭|超时|没有收到|核对/.test(r.reason||'')?'未收到答复':'未完成';
  }
  // Native failure messages can contain tool arguments. Keep them in the terminal.
  function issue(r){
    if(r.issueCode)return (r.wakeFor&&r.state==='failed'&&r.acceptedAt?'汇总未完成 · ':'')+r.reason;
    if(r.recovery==='unsent')return r.reason;
    const text=terminalIssue(r);
    return window.MioTalk?.isChat(r.to)?text.replaceAll('终端','对话'):text;
  }
  function terminalIssue(r){
    const why=r.reason||'',gone=/已退出|离线/.test(why)?'对方已离线。':'';
    if(r.state==='failed'){
      const result=outcome(r);
      if(result==='未确认收到')return gone+'还不能确认对方收到这条消息。请先看原对话，不要重发';
      if(result==='未收到答复')return gone+'对方已收到，答复还没有传回。请先看原对话';
      if(result==='未确认送回')return '答复已保存，还不能确认发起人收到';
      if(result==='汇总未完成')return '答复已送回，汇总没有完成。请查看发起人的原对话';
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
  // Full trails contain the visible requests. The live strip only receives
  // pending rows and the server's counts for their batch. A missing row
  // might have failed or stopped, so never count it as a successful reply.
  function progress(rows,name){
    const first=rows[0];
    if(!first)return '';
    const total=first.batchDone==null?rows.length:first.batchSize;
    const done=first.batchDone??rows.filter(r=>r.state==='done').length;
    const failed=rows.filter(r=>r.state==='failed'||r.state==='stopped');
    const missed=first.batchFailed??failed.length;
    const parts=total>1?['已完成 '+done+'/'+total]:[];
    function who(list){
      const people=[...new Set(list.map(r=>r.to))].map(name);
      return people.slice(0,2).join('、')+(people.length>2?' 等 '+people.length+' 位':'');
    }
    if(missed){
      const verify=failed.length&&failed.every(r=>!r.issueCode&&(r.recovery==='verify'||outcome(r)==='未确认收到'));
      const state=verify?'待核对':failed.length&&failed.every(r=>r.state==='stopped')?'已停止':'未完成';
      parts.push((name&&failed.length?who(failed)+' ':missed+' 项')+state);
    }
    if(name){
      const blocked=rows.filter(r=>r.state==='attention');
      const waiting=rows.filter(r=>['queued','sending','submitted','working'].includes(r.state));
      if(blocked.length)parts.push(who(blocked)+' 等你处理');
      if(waiting.length){
        const peers=who(waiting);
        if(waiting.every(r=>r.state==='queued'))parts.push(peers+' 排队中');
        else if(waiting.every(r=>r.state==='sending'))parts.push('正在发给 '+peers);
        else if(waiting.every(r=>r.state==='submitted'))parts.push('等 '+peers+' 接收');
        else parts.push('等 '+peers+' 答复');
      }
    }
    return parts.join(' · ');
  }
  function delivery(r){
    if(r.state==='submitted'&&r.mail==='inbox')return titles.inbox;
    if(!r.to)return '共享';
    if(r.state==='failed')return outcome(r);
    if(r.wakeFor||r.wake){
      if(r.state==='working')return '正在汇总';
      if(r.state==='done')return '已送回';
      if(['sending','submitted'].includes(r.state))return '正在送回';
    }
    if(r.state==='done')return r.returnedAt?'已送回':'已答复';
    if(r.state==='working')return '正在处理';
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
    actions.append(button('查看往来','messages-square',()=>{box.hidePopover();MioMembers.group(jobs.get(j.id))}));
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
          for(const item of g.rows)if(row.wakeFor.includes(item.no))show(peer(g,item.to),item.state==='failed'?issue(item):item.text||item.reason);
        }else{
          show('任务',row.task);
          show('答复',row.text);
        }
        if(row.state==='failed')show('原因',issue(row));
        if(row.mail==='inbox'&&row.state==='submitted')body.append(node('small','','下次使用成员工具时会收到这条来信。'));
      }catch(e){if(letter===current)body.textContent=e.message}
    };
    current.repaint=paint;
    await paint();
  }
  function incoming(p,j,r){
    if(p.kind!=='pty'||!r?.mail)return;
    const from=r.from||r.origin;
    const name=from?peer(j,from):'成员来信';
    return {key:j.id+'/'+r.no,name,face:()=>from?avatar(type(from),from):DualIcon('users',18),
      state:r.state,passive:r.mail==='inbox',summary:delivery(r),open:anchor=>showMail(anchor,p,j,r)};
  }
  function renderTeam(j){
    if(ended(j)||!j.paused&&!j.active.length)return;
    // If every active exchange is already in its terminal header there
    // is no reason to reserve a second status strip over the wall.
    if(!j.paused&&j.active.every(r=>r.mail&&paneFor(r.to)?.mail?.key===j.id+'/'+r.no&&
      paneFor(r.to).el.getClientRects().length&&!blocked(stage(j,r.to,r))))return;
    const line=node('div','mr-line mt-line');
    line.dataset.state=j.phase;
    const trail=node('div','mt-trail');
    if(j.paused){
      const names=j.ids.map(k=>peer(j,k)).join('、');
      const link=button(names+' · 已暂停','',()=>MioMembers.group(j));
      link.classList.add('mt-paused');
      trail.append(link);
    }else{
      const priority=r=>blocked(stage(j,r.to,r))?0:r.state==='queued'?2:1;
      const r=j.active.reduce((best,row)=>priority(row)<priority(best)?row:best);
      const phase=stage(j,r.to,r);
      const multi=r.batchSize>1;
      const pending=multi?j.active.filter(t=>t.batch===r.batch):[r];
      const from=r.direct?'你':r.wakeFor?.length?'结果':r.from?peer(j,r.from):'';
      const to=blocked(phase)||pending.length===1?peer(j,r.to):pending.map(t=>peer(j,t.to)).join('、');
      const label=multi&&!blocked(phase)&&(r.batchDone||r.batchFailed)?progress(pending):titles[phase];
      const route=button((from?from+' → ':'')+to+' '+label,'',()=>pending.length>1&&!blocked(phase)?MioMembers.group(j):show(r.to));
      if(from)route.replaceChildren(node('span','',from),DualIcon('arrow-right',13));
      else route.replaceChildren();
      route.append(node('span','',to));
      const badge=node('span','mt-action',label);
      badge.dataset.stage=phase;
      route.append(badge);route.classList.add('mt-link');
      route.title=pending.map(t=>(multi?peer(j,t.to)+' · ':'')+delivery(t)+
        (t.reason&&['attention','queued'].includes(t.state)?' · '+issue(t):'')).join('\n');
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
    return j&&!j.paused?j:null;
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
    MioSide.follow();
    strip.replaceChildren();
    for(const p of panes.values()){
      const key=seat(p.key),j=owner(key),event=j&&j.active.find(t=>t.to===key);
      p.stage=j?stage(j,key,event):'';
      p.teamStatus=titles[p.stage];
      const prior=p.mail;
      p.mail=incoming(p,j,event||j?.latestAssignments?.find(t=>t.to===key));
      if(prior&&letter?.key===prior.key){
        if(p.mail?.key!==prior.key)letter.box.hidePopover();
        else if(prior.state!==p.mail.state||prior.summary!==p.mail.summary)letter.repaint();
      }
    }
    onChange();
    for(const j of jobs.values())renderTeam(j);
    compactLauncher(!!panes.size&&!!jobs.size);
  }
  // One versioned collection drives delivery indicators, contacts, conversations
  // and the inspector. Either the live event or the action response may win.
  let changed=()=>{};
  function receive(j){
    const previous=jobs.get(j.id);
    if(previous?.version>=j.version)return;
    jobs.set(j.id,j);changed(j,previous);render();
  }
  function sync(values){
    if(values.length===jobs.size&&values.every(j=>jobs.get(j.id)?.version>=j.version))return;
    const ids=new Set(values.map(j=>j.id));
    for(const id of jobs.keys())if(!ids.has(id)){jobs.delete(id);drafts.delete(id)}
    for(const j of values)if(!jobs.has(j.id)||jobs.get(j.id).version<j.version)jobs.set(j.id,j);
    changed();render();
  }
  function stateFor(id){
    const key=seat(id),j=owner(key);
    if(!j)return '';
    const row=j.active.find(r=>r.to===key);
    const phase=stage(j,key,row);
    if(['login','locked','menu'].includes(phase))return 'attention';
    return ['receipt','returning','returned'].includes(phase)?row.state:phase;
  }
  const exchanges={peer,groupNames,settings,task,ended,show,progress,
    jobs,sync,receive,listen(fn){changed=fn},
    list:()=>[...jobs.values()].filter(j=>!j.auto),
    detail:id=>request('detail',{id}),
    get:id=>jobs.get(id)};
  return {seat,paneKey,paneFor,primary,preferences,receive,sync,render,updateAction,stateFor,owner,brief,exchanges,task,peer,issue,outcome,
    groups:()=>[...jobs.values()].filter(j=>!ended(j))};
};
