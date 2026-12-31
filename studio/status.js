// One reading of a conversation's state. The relay reports separate facts:
// who holds a session, what its CLI is doing, where a message has got to.
// Every page asks here what they add up to, so one state has one name, one
// colour and one place in the queue wherever it is shown.
window.MioStatus=(()=>{
  const fresh=30*60*1000;
  // Most urgent first. A folded group lists its members in this order.
  const tones=[['waiting','等你'],['failed','未完成'],['live','处理中'],['paused','待恢复'],['unread','新回复']];
  const asks={permission:'等你允许',approval:'等你允许',trust:'等你允许',auth:'等你登录',login:'等你登录',question:'等你回答',menu:'等你选择'};
  const prompt=kind=>asks[kind]||'等你处理';
  const running=x=>['busy','working','approval','thinking'].includes(x?.state);
  // The native CLI has the session open, or its record is still being read
  // back. Nothing else may write, but that says nothing about a reply.
  const held=x=>!!(x?.native||x?.returning);

  // A time today is just the time.
  function when(at,now=Date.now()){
    const day=Math.round((new Date(at).setHours(0,0,0,0)-new Date(now).setHours(0,0,0,0))/86400000);
    const d=new Date(at),time=d.getHours()+':'+String(d.getMinutes()).padStart(2,'0');
    return (day===0?'':day===1?'明天 ':d.getMonth()+1+'月'+d.getDate()+'日 ')+time+' ';
  }
  // What is happening now. `facts` adds what only the page knows about a
  // managed Codex session: its runtime, open requests and unread mark.
  function read(x,facts={}){
    const {runtime,request,now=Date.now()}=facts,unread=facts.unread||x.unread;
    const entry=(phase,tone,text,ask='')=>({phase,tone,text,prompt:ask,live:phase==='working'});
    const question=x.pending?.questions||runtime?.waitingOnUserInput||runtime?.phase==='waiting-user-input';
    const kind=x.herdr?.state==='blocked'?x.herdr.kind||'other':
      x.pending||x.state==='approval'||request||question||runtime?.waitingOnApproval||runtime?.phase==='waiting-approval'?
        question?'question':'permission':x.activity==='waiting'?'other':'';
    if(kind)return entry('waiting','waiting','等你',prompt(kind));
    // A failure stays visible while it is unread or recent. After that it is
    // history and no longer paints the sidebar red.
    const updated=facts.updated??x.updated;
    if(x.later)return entry('later','paused',when(x.later.at,now)+'继续');
    if(x.herdr?.state==='error'||(facts.issue||['failed','interrupted'].includes(x.state))&&
      (unread||Number.isFinite(updated)&&now-updated<fresh))return entry('failed','failed','未完成');
    if(x.disconnected)return entry('offline','paused','重连中');
    if(x.progressKind==='retry')return entry('retry','paused','重试中');
    if(facts.running??(!x.native&&(running(x)||x.herdr?.state==='working')))return entry('working','live','处理中');
    if(unread)return entry('unread','unread','新回复');
    if(x.native||x.activity==='open')return entry('terminal','native','终端');
    return entry('idle','','');
  }

  // What a window says in its tab, for the bell and on the flow chart. The
  // window already shows a new reply, so that is not a state of its own.
  const quiet={tone:'',text:''};
  const standing=now=>!now?.text||now.tone==='unread'?quiet:{tone:now.tone,text:now.prompt||now.text};
  // A terminal has no record to read. What stands in the way of using it comes
  // before what its CLI last reported, and an unreachable one asks nothing.
  function terminal({info,herdr,stage,reachable}){
    const kind=!reachable?'':['approval','login','menu'].includes(stage)?stage:herdr?.state==='blocked'?herdr.kind||'other':'';
    if(kind)return {tone:'waiting',text:prompt(kind)};
    if(info?.text)return info;
    const [tone,text]={working:['live','处理中'],done:['','完成'],error:['failed','未完成']}[herdr?.state]||['',''];
    return {tone,text};
  }

  // Some errors reach the page in the words of the program that failed.
  function explain(message){
    if(/app-server exited early|failed to spawn|spawn-error|no pipe-in provided/i.test(message))
      return 'Codex 没启动起来，先在终端运行 codex 看看报错';
    return message;
  }

  // Whether this page may write, and otherwise where to go instead.
  function access(x){
    if(x.returning)return {kind:'returning',text:'正在接回终端记录…'};
    if(x.native)return {kind:'native',text:'对话已在终端中打开',label:'前往终端',icon:'square-terminal'};
    if(x.nativeOnly&&x.canResume)return {kind:'resume',text:['Codex',x.profileName].filter(Boolean).join(' · '),label:'在终端继续',icon:'square-terminal'};
    if(x.nativeOnly||x.kind==='history'&&!x.canResume)
      return {kind:'blocked',text:x.resumeReason||'暂时只能查看',label:'重新检查',icon:'rotate-ccw'};
  }
  // Why an action that needs a settled conversation has to wait.
  const lock=(x,busy=running(x))=>x.returning?'正在接回终端记录':x.native?'对话已在终端中打开':busy?'等本轮结束后再操作':'';

  // How far a message to a teammate has got.
  const steps={queued:'排队中',sending:'正在发送',submitted:'等待接收',inbox:'等待领取',working:'处理中',
    attention:'等你处理',approval:asks.approval,login:asks.login,menu:asks.menu,draft:'有未发草稿',locked:'原窗口占用',
    returning:'正在送回',returned:'已送回',summary:'正在汇总',done:'已答复',paused:'已暂停',stopped:'已停止',failed:'未完成',
    busy:'终端忙碌',waiting:'等待接收',preparing:'检查终端',connected:'已连接'};
  // `hold` is the relay's own code for what stands in the way. Records from
  // before it existed only have the sentence that was shown.
  const holds=[['sync',/正在同步终端画面/],['draft',/草稿/],['trust',/信任/],['login',/登录/],
    ['approval',/授权|审批|权限/],['menu',/菜单|确认提示/],['locked',/占用|另一个窗口/]];
  function hold(r){
    if(!['queued','attention'].includes(r.state))return '';
    return r.hold||holds.find(([,words])=>words.test(r.reason||''))?.[0]||'';
  }
  const obstacles={sync:'同步终端后自动投递',draft:'原终端里还有没发的草稿',trust:'原终端在等你允许访问目录',login:'原终端还没登录',
    approval:'原终端在等你授权',menu:'原终端在等你选择',locked:'原会话正在其他窗口使用'};
  const obstacle=r=>obstacles[hold(r)]||'';
  function stage(r){
    if(r.state==='submitted'&&r.mail==='inbox')return 'inbox';
    const code=hold(r);
    if(code==='trust')return 'approval';
    if(['draft','login','approval','menu','locked'].includes(code))return code;
    if(r.wakeFor?.length){
      if(['sending','submitted'].includes(r.state))return 'returning';
      if(r.state==='working')return 'summary';
      if(r.state==='done')return 'returned';
    }
    if(r.state==='done'&&r.returnedAt&&!r.direct)return 'returned';
    return r.state;
  }
  const blocked=phase=>['attention','approval','draft','locked','login','menu'].includes(phase);
  function delivery(r,{paused=false,outcome}={}){
    if(r.state==='failed')return outcome?.(r)||steps.failed;
    if(paused&&r.state==='queued')return steps.paused;
    return steps[stage(r)]||'';
  }

  // The single line above an input. Several things can be true at once. The
  // reader gets the one that has to be dealt with first.
  const order=['offline','gone','access','login','model','fork'];
  function slot(el,make){
    const notes=new Map();
    let shown='',current;
    el.className='mi-connection';el.role='status';el.hidden=true;
    function draw(){
      const kind=order.find(kind=>notes.has(kind));
      current=notes.get(kind);
      const key=current?JSON.stringify([kind,current.text,current.label]):'';
      // Redrawing the same words would take the focus off its button.
      if(key===shown)return;
      shown=key;el.hidden=!current;el.replaceChildren();
      if(!current)return delete el.dataset.kind;
      el.dataset.kind=kind;
      const words=document.createElement('span');
      words.textContent=current.text;el.append(words);
      if(current.label&&current.run)el.append(make(current.label,current.icon,()=>current.run()));
    }
    return {el,set(kind,note){if(note?.text)notes.set(kind,note);else notes.delete(kind);draw()}};
  }
  return {explain,when,tones,prompt,running,held,read,standing,terminal,access,lock,steps,stage,blocked,obstacle,delivery,slot};
})();
