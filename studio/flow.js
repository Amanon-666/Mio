// Rows are ordered by the caller. A conversation starts at its own
// outgoing requests, even if its incoming parent exists in the full graph.
window.MioCallBatches=function(rows,owner){
  const scoped=owner!==undefined;
  const byNo=new Map(),batches=new Map();
  const collection=(roots=[])=>({roots,requests:[],rows:[]});
  function add(group,item){
    group.requests.push(item);
    group.rows.push(item.row);
  }
  for(const row of rows){
    if(row.wakeFor){
      const affected=new Set();
      for(const no of row.wakeFor){
        const item=byNo.get(no);
        if(!item)continue;
        item.wake=row;
        affected.add(item.batch);
        if(item.root.branch)affected.add(item.root.branch);
      }
      // A merged return updates each visible branch once. Only the last
      // branch may offer a retry, even across different direct recipients.
      const last=byNo.get(row.wakeFor.at(-1));
      for(const group of affected){
        const retry=group===last?.batch||group===last?.root.branch;
        group.rows.push(scoped&&row.retryableReturn&&!retry?{...row,retryableReturn:false}:row);
      }
      continue;
    }
    const previous=byNo.get(row.parentNo);
    const parent=scoped||previous?.row.to===row.from?previous:null;
    if(scoped&&!parent&&row.from!==owner)continue;
    const key=parent?.batch.key??row.batch??(scoped?row.id:row.no);
    if(!batches.has(key))batches.set(key,{key,...collection()});
    const batch=batches.get(key);
    const item={row,batch,children:[]};
    item.root=parent?.root||item;
    (parent?parent.children:batch.roots).push(item);
    add(batch,item);
    // Direct answers have their own bubbles. Only their descendants
    // belong to the expandable call tree beneath each answer.
    if(scoped&&parent&&item.root.row.direct){
      const root=item.root;
      root.branch||=collection(root.children);
      add(root.branch,item);
    }
    byNo.set(row.no,item);
  }
  return {byNo,batches};
};
// One return can carry several replies. Show it once, even if the caller
// accepted those replies before failing to finish the summary.
window.MioCallBatches.returns=function(batch){
  return batch.requests.filter(({row,wake,batch:scope})=>{
    if(!wake||wake.wakeFor.at(-1)!==row.no||row.returnedAt&&!wake.acceptedAt)return false;
    // A failed parent already includes the reason if it is in this view.
    return !wake.parentNo||!scope.requests.some(x=>x.row.no===wake.parentNo&&x.row.state==='failed');
  }).map(item=>item.wake);
};
window.MioCallTree=function({node,button,prose,brief,name,portrait,visit,describe,answerTools,compact=false}){
  const view=node('div','mc-tree');
  const cards=new Map();
  let groupId;
  function person(key,no){
    const text=name(key);
    const open=button('打开 '+text,'',()=>visit(key,no));
    open.classList.add('mc-person');open.dataset.member=key;
    open.replaceChildren(portrait(key),node('span','',text));
    return open;
  }
  function paint(id,batch){
    if(groupId!==id||!batch){view.replaceChildren();cards.clear();groupId=id}
    if(!batch)return;
    const live=!compact&&cards.size&&!matchMedia('(prefers-reduced-motion: reduce)').matches;
    const visible=new Set();
    function update({row:r,children,wake},list){
      visible.add(r.no);
      let card=cards.get(r.no);
      // A batch has just one combined answer. Keep it with the last branch.
      const result=wake?.acceptedAt&&wake.state==='done'&&wake.wakeFor.at(-1)===r.no?wake.text:'';
      const arrived=live&&(!card||r.text&&!card.answer||result&&!card.result);
      if(!card){
        const item=node('div','mc-branch'),line=node('div','mc-line');
        const status=node('small'),title=node('span'),summary=node('summary');
        const info=node('details'),copy=node('div','mc-text'),body=node('div','mc-body');
        const route=node('span','mc-route');
        if(compact){
          const at=new Date(r.created||r.at);
          const time=node('time','',at.toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false}));
          time.title=at.toLocaleString('zh-CN');
          summary.append(time,route);
        }else{
          line.append(route,status);body.append(line);
        }
        summary.append(title,DualIcon('chevron-down',13));
        info.append(summary,copy);body.append(info);
        const sub=node('div','mc-children');
        item.append(body,sub);
        if(!compact&&list===view)list.prepend(item);else list.append(item);
        card={item,body,route,status,title,summary,info,copy,sub};
        cards.set(r.no,card);
        info.ontoggle=()=>{if(info.open)card.expand()};
      }
      const {item,body,route,status,title,summary,info,copy,sub}=card;
      if(item.parentNode!==list)list.append(item);
      const waiting=children.filter(c=>!c.row.returnedAt&&c.row.state!=='stopped');
      const senders=compact?[]:r.direct?[null]:r.from&&list===view?[r.from]:r.parents||[];
      const label=senders.map(k=>k?name(k):'你').concat(name(r.to)).join(' → ');
      if(card.label!==label){
        card.label=label;
        route.replaceChildren();
        senders.forEach((key,i)=>{
          if(i)route.append('、');
          route.append(key?person(key,r.no):node('span','','你'));
        });
        if(senders.length)route.append(DualIcon('arrow-right',13));
        route.append(compact?name(r.to):person(r.to,r.no));
      }
      let phase=({queued:'排队中',sending:'正在发送',submitted:'等待接收',working:'处理中',attention:'需要你处理',
        failed:MioBoard.outcome(r),stopped:'已停止',
        done:r.direct?'已答复':r.returnedAt?'已送回':r.from?'已答复':'已完成'})[r.state]||r.state;
      if(r.state==='working'&&waiting.length)phase='等待 '+[...new Set(waiting.map(c=>name(c.row.to)))].join('、');
      else if(r.state==='working'&&children.length)phase='正在汇总';
      else if(r.state==='done'&&wake&&!r.returnedAt)phase=wake.state==='failed'?MioBoard.outcome(wake):wake.state==='attention'?'送回待确认':'正在送回';
      else if(r.state==='done'&&wake?.state==='working')phase=name(wake.to)+' 正在汇总';
      if(card.phase!==phase||card.row!==r||card.wake!==wake){
        Object.assign(card,{phase,row:r,wake});
        const text=r.state==='failed'||r.state==='attention'?describe(r):
          r.text?brief(r.text,true,72):r.summary||brief(r.task,false,72);
        status.textContent=phase;
        body.dataset.state=r.state;
        title.textContent=text;
        summary.title='查看提问与答复';
      }
      if(!card.expand||card.task!==r.task||card.answer!==r.text||card.result!==result){
        Object.assign(card,{task:r.task,answer:r.text,result});
        card.expand=()=>{
          copy.replaceChildren();
          if(r.task)copy.append(node('small','','提问'),prose(r.task));
          if(r.text)copy.append(node('small','','答复'),prose(r.text));
          if(answerTools&&r.text&&r.state==='done')copy.append(answerTools(r));
          if(result)copy.append(node('small','',name(wake.to)+' 的汇总'),prose(result));
        };
        if(info.open)card.expand();
      }
      if(arrived){
        item.animate({color:['var(--mio-iris)','var(--stem)']},1100);
        body.animate({backgroundColor:['var(--mio-tint)','transparent']},1100);
      }
      if(!compact)for(const child of children)update(child,sub);
    }
    for(const entry of compact?batch.requests:batch.roots)update(entry,view);
    for(const [no,c] of cards)if(!visible.has(no)){c.item.remove();cards.delete(no)}
  }
  return {view,paint};
};

// A node is a running PTY. The diagram stores neither login material nor
// private CLI transcripts. Drawflow owns pointer gestures and Dagre ranks.
window.MioFlow=function({rail,back,newThread,layout,button,prose,node,avatar,teams,roundDesk,desk,run,say,
  openPanel,panel,openSearch,api,launchCli,reconnect,focusPane,labelHost,activeKey,terminals,cards}){
  const root=node('section','mf'),scene=node('div','mf-scene'),canvas=node('div','mf-canvas');
  canvas.ariaLabel='手动编排';
  const toolbar=node('div','mf-toolbar'),tools=node('div','mf-tools'),empty=node('div','mf-empty');
  const groupName=node('strong','mf-name'),state=node('span','mf-state');
  const note=node('span','mf-note'),foot=node('div','mf-foot');
  const bar=node('div','mf-bar'),handoff=button('交回起点','rotate-ccw',feedback);
  const recipient=button('选择接收窗口','chevron-down',chooseRecipient);
  const report=button('查看本轮结果','check',()=>MioMembers.group(group));
  const next=button('新任务','plus',()=>{
    composing=group.flow.id;populate();goal.focus();
  });
  const attention=button('需要我','arrow-right',()=>{
    const key=keys.find(k=>nodeStatus(k)[0]==='attention');
    if(key)return observing?visitCall(key):jump(key);
  });
  attention.classList.add('mf-attention');
  next.classList.add('mf-next');
  report.classList.add('mf-report');
  handoff.classList.add('mf-end');
  recipient.classList.add('mf-recipient');
  const goal=node('textarea','mf-goal'),composer=node('div','mf-compose');
  const prompt=node('div','mf-prompt'),hint=node('span','mf-explain');
  let overBudget=false;
  const lane=node('div','mf-actions'),fill=()=>node('span','mb-fill');
  const send=button('运行流程','arrow-up',execute),shared=button('共享话题','notebook-text',sharedPanel);
  const chat=button('往来','messages-square',()=>MioMembers.group(group));
  const log=node('section','mf-log'),blank=node('div','mf-blank'),readError=node('div','mf-read-error');
  readError.role='alert';
  const calls=MioCallTree({node,button,prose,compact:true,brief:roundDesk.brief,name:titleOf,
    portrait:k=>avatar(kind(k),group?.offline.includes(k)?undefined:k),visit:visitCall,
    describe:roundDesk.issue});
  const notes=button('共享话题','notebook-text',sharedPanel);
  log.append(readError,blank,calls.view);
  let observing=true,followKey,linked;
  function titleOf(k,j=group){
    if(j?.offline.includes(k))return roundDesk.peer(j,k);
    const person=window.MioTalk?.identity(k),c=cards().get(k);
    return person?.alias||j?.aliases?.[k]||paneFor(k)?.alias||person?.title||c?.topic||
      (!c?.fresh&&c?.title)||j?.labels?.[k]||pretty(k);
  }
  async function visitCall(key){
    if(window.MioTalk?.isChat(key)){
      if(await MioTalk.open(key))return;
    }else if(lookup(key))return jump(key);
    say('原对话暂时无法打开，消息仍可在这里查看。');
  }
  const pause=button('暂停','pause',()=>operate(group.paused?'resume':'pause'));
  const stop=button('停止后续步骤','circle-stop',()=>operate('stopFlow'),true);
  const history=button('撤销上次编辑','undo-2',undo,true);
  const arrange=button('整理布局','network',()=>arrangeNodes(true),true);
  const fit=button('适合窗口','expand',fitScene,true);
  const minus=button('缩小','minus',()=>zoom(1/1.15),true);
  const plus=button('放大','plus',()=>zoom(1.15),true);
  const presets=button('我的模式','workflow',templates);
  const loop=button('交回起点','rotate-ccw',feedback);
  const percentage=button('100%','',()=>transform(1));percentage.classList.add('mf-scale');
  send.classList.add('mf-submit');loop.classList.add('mf-return');
  goal.rows=1;goal.maxLength=1800;goal.ariaLabel='这次要做什么';
  goal.onkeydown=e=>{
    if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)&&!e.isComposing&&!e.repeat){e.preventDefault();send.click()}
  };
  goal.oninput=validate;
  state.role='status';
  tools.append(minus,percentage,plus,fit);
  toolbar.append(groupName,state,attention,fill(),history,arrange,presets,pause,stop,notes,chat);
  scene.append(canvas,empty,tools);
  lane.append(loop,recipient,hint,fill(),send);
  prompt.append(shared,note);bar.append(prompt,report,fill(),tools,next);
  composer.append(goal,lane);
  foot.append(bar,composer);
  root.append(toolbar,log,scene,foot);
  layout.append(root);
  let ready,editor,open=false,group,detail,current,loading=0,pending=false,firstKey='',savedPlan='',lastLayout='',refreshTimer;
  let keys=[],plan,composing='',manual=false,arranging=false,logKey='',frame,railKey='';
  const templatesKey='mio.flow.modes.v1';
  const undoStack=[],positions=new Map(),drafts=new Map(),seen=new Set(),symbols=new Map(),reverse=new Map();
  const kind=key=>key.split(':')[0];
  const {seat,paneKey,paneFor}=roundDesk;
  const live=()=>terminals().map(t=>seat(t.id));
  const lock=()=>group?.flow?.phase==='running';
  const alias=key=>plan?.aliases?.[key]||group?.aliases?.[key]||paneFor(key)?.alias||desk.parked.get(paneKey(key))?.alias;
  const pretty=key=>alias(key)||(teams[kind(key)]+' '+(paneFor(key)?.number||desk.parked.get(paneKey(key))?.number||
    group?.labels?.[key]?.replace(/^\D+/,'')||live().indexOf(key)+1));
  const machine=key=>labelHost(key.split(':')[1]);
  let limits={limit:12};
  function budgetPanel(){
    const {content,footer}=openPanel('调用上限');panel.classList.add('mb-settings');
    const prefs=roundDesk.preferences(group||limits);
    prefs.section.open=true;
    content.append(prefs.section);
    if(!group)footer.append(fill(),button('完成','check',()=>{
      if(!prefs.valid())return;
      limits=prefs.values();panel.close();populate();
    }));
    else footer.append(fill(),button('完成','',()=>panel.close()));
  }
  const script=name=>MioVendor('/vendor/'+name+'.min.js','画布');
  const label=(b,text)=>{b.title=b.ariaLabel=text};
  const waiting=k=>desk.needsAttention(paneFor(k))||group?.presence?.[k]==='approval';
  const lookup=k=>terminals().find(t=>seat(t.id)===k);
  function chooseRecipient(){
    const {content}=openPanel('先交给谁');
    panel.classList.add('mb-settings');
    for(const k of keys){
      const b=button(pretty(k),'',()=>{firstKey=k;panel.close();populate()});
      b.prepend(avatar(kind(k),k));
      if(firstKey===k)b.append(fill(),DualIcon('check',16));
      content.append(b);
    }
  }

  function graph(){
    const g=new dagre.graphlib.Graph().setGraph({rankdir:'LR',nodesep:38,ranksep:96,marginx:16,marginy:16});
    g.setDefaultEdgeLabel(()=>({}));
    for(const key of keys)g.setNode(key,{width:234,height:102});
    for(const e of plan.edges)g.setEdge(e.from,e.to);
    return g;
  }
  const involved=()=>new Set(plan.edges.flatMap(e=>[e.from,e.to]));
  function sources(){
    const dest=new Set(plan.edges.map(e=>e.to));
    return [...involved()].filter(k=>!dest.has(k));
  }
  function figures(){
    const n=involved().size;
    return plan.returnTo?n*plan.passes+1:n;
  }
  function init(){
    editor=new Drawflow(canvas);
    editor.force_first_input=true;
    editor.zoom_min=.32;editor.zoom_max=1.6;
    // Deleting a diagram node must never mean closing a live terminal.
    canvas.addEventListener('keydown',e=>{
      if(e.key.toLowerCase()==='z'&&(e.metaKey||e.ctrlKey)&&!lock()){
        e.stopImmediatePropagation();e.preventDefault();undo();return;
      }
      if(['Delete','Backspace'].includes(e.key)){
        e.stopImmediatePropagation();e.preventDefault();
        if(editor.connection_selected&&!lock())editor.removeConnection();
      }
    },true);
    canvas.addEventListener('contextmenu',e=>{e.preventDefault();e.stopImmediatePropagation()},true);
    for(const event of ['mousedown','touchstart'])canvas.addEventListener(event,e=>{
      if(e.target.closest('button')||lock()&&e.target.closest('.output'))e.stopImmediatePropagation();
    },true);
    canvas.addEventListener('wheel',e=>{
      if(!e.cancelable)return;
      e.preventDefault();e.stopImmediatePropagation();
      if(e.ctrlKey||e.metaKey)zoom(Math.exp(-e.deltaY*.012),e);
      else{
        editor.canvas_x-=e.deltaX;editor.canvas_y-=e.deltaY;
        editor.precanvas.style.transform=`translate(${editor.canvas_x}px,${editor.canvas_y}px) scale(${editor.zoom})`;
      }
    },{passive:false,capture:true});
    // A drag has no destination card to route around yet. Keep its leading
    // end on the pointer, even when the user doubles back over the source.
    editor.createCurvature=(x,y,tx,ty)=>{
      if(!editor.connection||arranging)return connector(x,y,tx,ty);
      const lead=Math.min(55,Math.hypot(tx-x,ty-y)*.35);
      return 'M'+x+' '+y+'Q'+(x+lead)+' '+y+' '+tx+' '+ty;
    };
    editor.start();
    editor.on('connectionStart',()=>canvas.classList.add('mf-linking'));
    editor.on('connectionCancel',()=>canvas.classList.remove('mf-linking'));
    canvas.addEventListener('mouseup',()=>canvas.classList.remove('mf-linking'));
    canvas.addEventListener('touchend',()=>canvas.classList.remove('mf-linking'));
    editor.on('nodeMoved',id=>{
      const key=reverse.get(String(id));
      const el=symbols.get(key).el;
      manual=true;positions.set(key,{x:el.offsetLeft,y:el.offsetTop});
      trace();
    });
    editor.on('mouseMove',()=>{if(editor.drag)trace()});
    editor.on('connectionCreated',data=>wire(data,true));
    editor.on('connectionRemoved',data=>wire(data,false));
    editor.on('zoom',()=>{percentage.textContent=Math.round(editor.zoom*100)+'%'});
    // Drawflow listens for mouseup inside its viewport. Release outside the
    // editor, too, so a wire cannot stay attached to the pointer.
    window.addEventListener('mouseup',e=>{
      if(!canvas.contains(e.target)&&(editor.drag||editor.editor_selected||editor.connection)){
        canvas.classList.remove('mf-linking');
        editor.dragEnd(e);
      }
    });
    canvas.addEventListener('dblclick',e=>{
      const el=e.target.closest('.drawflow-node');
      if(el&&!e.target.closest('button,.output,.input'))run(()=>jump(reverse.get(el.id.slice(5))));
    });
    canvas.addEventListener('click',e=>{
      const line=e.target.closest('.connection');
      if(!line||editor.connection||lock())return;
      const from=reverse.get(line.classList[2]?.slice(14)),to=reverse.get(line.classList[1]?.slice(13));
      if(from&&to)editLink(from,to);
    });
    new ResizeObserver(()=>{if(open&&!observing&&canvas.clientWidth&&keys.length&&!editor.drag)fitScene()}).observe(canvas);
  }
  function wire(data,add){
    if(arranging)return;
    canvas.classList.remove('mf-linking');
    const from=reverse.get(String(data.output_id)),to=reverse.get(String(data.input_id));
    if(!from||!to||lock())return;
    const edges=plan.edges.filter(e=>!(e.from===from&&e.to===to));
    if(add){
      const g=graph();g.setEdge(from,to);
      if(!dagre.graphlib.alg.isAcyclic(g)){
        if(sources().length===1&&sources()[0]===to&&graph().sinks().includes(from)){
          draw();feedback();
        }else{draw();say('这条线会形成循环。把末端连回唯一的起点可安排返修。')}
        return;
      }
      edges.push({from,to});
    }
    const source=symbols.get(from).el,target=symbols.get(to).el;
    modify({...plan,edges},!manual||add&&source.offsetLeft+source.offsetWidth+36>target.offsetLeft);
  }
  function bounds(){
    const rects=[...symbols.values()].map(s=>s.el);
    if(handoff.isConnected)rects.push(handoff);
    const left=Math.min(...rects.map(e=>e.offsetLeft)),top=Math.min(...rects.map(e=>e.offsetTop));
    const right=Math.max(...rects.map(e=>e.offsetLeft+e.offsetWidth)),bottom=Math.max(...rects.map(e=>e.offsetTop+e.offsetHeight));
    return {width:right-left,height:bottom-top,x:(left+right)/2,y:(top+bottom)/2};
  }
  function transform(scale,x,y){
    if(!symbols.size)return;
    const b=bounds();
    const z=editor.zoom=editor.zoom_last_value=Math.max(editor.zoom_min,Math.min(editor.zoom_max,scale));
    editor.canvas_x=x??(canvas.clientWidth/2-z*b.x);
    editor.canvas_y=y??(canvas.clientHeight/2-z*b.y);
    editor.zoom_refresh();
  }
  function fitScene(){
    if(!symbols.size||!canvas.clientWidth||!canvas.clientHeight)return;
    const b=bounds();
    transform(Math.min(1,(canvas.clientWidth-75)/b.width,(canvas.clientHeight-60)/b.height));
  }
  function zoom(factor,e){
    const rect=canvas.getBoundingClientRect(),x=e?e.clientX-rect.left:rect.width/2,y=e?e.clientY-rect.top:rect.height/2;
    const scale=Math.min(editor.zoom_max,Math.max(editor.zoom_min,editor.zoom*factor));
    transform(scale,x-(x-editor.canvas_x)*scale/editor.zoom,y-(y-editor.canvas_y)*scale/editor.zoom);
  }
  function arrangeNodes(force){
    if(!keys.length)return;
    if(force)manual=false;
    const g=graph();
    if(plan.edges.length)dagre.layout(g);
    const columns=Math.max(1,Math.min(keys.length,Math.floor((canvas.clientWidth-20)/262)));
    keys.forEach((key,i)=>{
      const point=g.node(key);
      const pos=!force&&positions.get(key)||(plan.edges.length?
        {x:point.x-117,y:point.y-51}:{x:(i%columns)*272,y:Math.floor(i/columns)*139});
      positions.set(key,pos);
      const {id,el}=symbols.get(key);
      const item=editor.drawflow.drawflow.Home.data[id];
      item.pos_x=pos.x;item.pos_y=pos.y;
      el.style.left=pos.x+'px';el.style.top=pos.y+'px';
    });
    for(const {id} of symbols.values())editor.updateConnectionNodes('node-'+id);
    placeEnd();fitScene();trace();
  }

  function draw(rearrange=false){
    if(!editor||!open||observing)return;
    arranging=true;symbols.clear();reverse.clear();
    editor.node_selected=editor.connection_selected=null;
    editor.clear();
    for(const key of keys){
      const id=editor.addNode('terminal',1,1,0,0,'mf-agent',{},'');
      const el=canvas.querySelector('#node-'+id);
      const icon=avatar(kind(key),key),name=node('b');
      const title=node('div','mf-title'),identity=node('div','mf-identity'),role=node('span','mf-role');
      const status=node('span','mf-activity'),line=node('div','mf-sub'),light=node('i');
      const access=button('打开终端','square-terminal',()=>jump(key),true);
      const edit=button('设置名称与分工','pencil-line',()=>person(key),true);
      el.tabIndex=0;
      identity.append(name);
      title.append(icon,identity,light,status,access,edit);
      line.append(role);
      el.querySelector('.drawflow_content_node').append(title,line);
      el.querySelector('.output').title='拖到下一位队友，完成后自动交接';
      el.querySelector('.input').title='接收上一步结果';
      el.dataset.key=key;
      el.onkeydown=e=>{if(e.key==='Enter'&&e.target===el)run(()=>jump(key))};
      symbols.set(key,{id,el,name,status,role,edit,access});
      reverse.set(String(id),key);
    }
    for(const e of plan.edges)editor.addConnection(symbols.get(e.from).id,symbols.get(e.to).id,'output_1','input_1');
    for(const edge of canvas.querySelectorAll('.connection'))edge.querySelector('path').setAttribute('pathLength','100');
    arranging=false;populate();arrangeNodes(rearrange);
    if(!keys.length){
      const row=node('div','mf-starters');
      for(const type of ['codex','claude','agy']){
        const b=button('打开 '+teams[type],'',()=>launchCli(type));
        b.replaceChildren(avatar(type),node('span','',teams[type]),DualIcon('plus',14));row.append(b);
      }
      empty.replaceChildren(node('h2','','从一个终端开始'),node('p','','打开两个窗口，就能连线分工。'),row,button('查找已有会话','search',openSearch));
    }
  }
  function nodeStatus(key){
    const active=group?.active.find(row=>row.to===key),step=group?.flow?.steps[key];
    if(observing){
      const p=window.MioTalk?.person(key);
      if(p?.pending||p?.state==='approval'||group?.presence?.[key]==='approval')return ['attention','需要确认'];
      if(!active&&['working','thinking','busy'].includes(p?.state))return ['running','处理中'];
    }
    if(active){
      if(active.state==='attention')return ['attention',roundDesk.issue(active)];
      if(group.paused&&!active.submittedAt)return ['paused','已暂停'];
      return ['running',({queued:'已排队',sending:'正在发送',submitted:'等待接收',working:active.wakeFor?'正在汇总':'处理中'})[active.state]||'处理中'];
    }
    const presence=group?.presence?.[key];
    if(presence==='working')return ['running','工作中'];
    if(presence==='approval'||!observing&&paneFor(key)?.queue)return ['attention','需要确认'];
    if(presence==='draft')return ['idle','有未发草稿'];
    if(step==='failed')return ['attention','未完成'];
    if(step==='pending'&&lock())return ['idle',group.paused?'已暂停':'等待上游'];
    if(step==='done')return ['done','已完成'];
    return cards().get(key)?.busy?['running','工作中']:['idle','已连接'];
  }
  function populate(){
    const flow=group?.flow;
    const conclusions=new Map();
    if(flow&&detail)for(const row of detail.rows){
      if(row.flowId===flow.id&&row.pass===flow.pass&&row.text)conclusions.set(row.to,row.text);
    }
    for(const [key,s] of symbols){
      const c=cards().get(key),model=group?.models?.[key];
      const title=pretty(key);
      s.name.textContent=title;
      s.el.title=[teams[kind(key)],machine(key),model||c?.route,c?.topic].filter(Boolean).join(' · ');
      const done=flow?.steps[key]==='done'&&conclusions.get(key);
      const desc=plan.roles[key]||c?.topic||c?.project||'设置分工';
      const copy=done||desc;
      if(s.source!==copy){
        s.source=copy;
        s.role.textContent=roundDesk.brief(copy,!!done,30);
        s.role.title=done?s.role.textContent:desc;
      }
      const [phase,text]=nodeStatus(key);
      s.el.dataset.state=phase;
      s.status.textContent=phase==='idle'&&text==='已连接'?'':text;
      s.status.title=text;s.el.ariaLabel=title+'，'+text;
      s.el.classList.toggle('mf-wait',waiting(key));
      s.edit.disabled=lock();label(s.access,'打开 '+title+' 的终端');
      label(s.edit,'设置 '+title+' 的名称与分工');
    }
    const n=keys.length,cycle=!!plan.returnTo;
    root.classList.toggle('mf-running',lock());
    root.classList.toggle('mf-alone',n<2);
    const finished=flow?.phase==='done'&&composing!==flow.id&&!goal.value;
    const needs=keys.filter(waiting);
    attention.hidden=!needs.length;
    if(needs.length){
      attention.title='打开待处理的终端 · '+pretty(needs[0]);
      attention.lastChild.textContent='需要我 '+needs.length;
    }
    empty.hidden=!!n;tools.hidden=!n;composer.hidden=n<2||finished;
    next.hidden=!finished;presets.hidden=n<2||lock();
    chat.hidden=prompt.hidden=!group;
    loop.hidden=!plan.edges.length||cycle||sources().length!==1||lock();
    loop.title='所有分支结束后，一起交回起点';
    handoff.disabled=lock();
    if(cycle){
      const info=flow?'第 '+flow.pass+' / '+plan.passes+' 轮':(plan.until?'最多 ':'')+plan.passes+' 轮';
      const end='交回 '+pretty(plan.returnTo)+(plan.passes>1?' · '+info:'');
      handoff.replaceChildren(DualIcon('rotate-ccw',14),node('span','',end));
      label(handoff,end+(plan.until?' · '+plan.until:''));
    }
    recipient.hidden=!!plan.edges.length||!n;
    if(!recipient.hidden)recipient.replaceChildren(node('span','','发给 '+pretty(firstKey)),DualIcon('chevron-down',13));
    groupName.textContent='手动编排';
    const phase=({running:'第 '+flow?.pass+' / '+plan.passes+' 轮',done:'已完成',failed:'未完成',stopped:'已停止'})[flow?.phase];
    state.textContent=group?.paused?'暂停中':phase||(!n?'':n===1?'可添加其他窗口':group?n+' 位队友':n+' 个窗口');
    state.title=flow?.reason||state.textContent;
    state.dataset.state=flow?.phase||'';
    pause.hidden=!group||!lock()&&!group.active.length&&!group.paused;
    stop.hidden=!lock();
    if(group){
      const text=group.paused?'继续':'暂停';
      label(pause,text);
      pause.replaceChildren(DualIcon(group.paused?'play':'pause',15),text);
      chat.ariaPressed=String(MioMembers.showing(group.id));
      const topics=detail?.channels||[];
      const latest=topics.flatMap(c=>c.posts.map(p=>({title:c.title,at:p.at}))).sort((a,b)=>b.at-a.at)[0];
      shared.lastChild.textContent='共享话题'+(topics.length?' · '+topics.length:'');
      note.textContent=latest?OrcaBrief(latest.title,62):'在这里留资料，队友按需查阅';
      note.title=note.textContent;
    }
    goal.placeholder=lock()?'正在按连线交接…':plan.edges.length?'说说这次要完成什么…':'直接交代任务，或拖动卡片边缘连线…';
    const remaining=group?group.limit-group.used:limits.limit;
    hint.textContent=lock()?Object.values(flow.steps).filter(s=>s==='done').length+' / '+Object.keys(flow.steps).length+' 个窗口已完成':
      plan.edges.length?'最多 '+figures()+' 次调用':'';
    report.hidden=true;
    if(flow&&detail&&flow.phase!=='running'){
      const rows=detail.rows.filter(r=>r.flowId===flow.id);
      if(rows.length){
        const auto=rows.filter(r=>r.acceptedAt&&r.parents?.length).length;
        const wait=rows.filter(r=>r.wasBlocked).length;
        const count=rows.filter(r=>r.submittedAt).length;
        report.hidden=false;
        const first=rows.find(r=>r.acceptedAt);
        const spent=first?Math.round((Math.max(...rows.map(r=>r.at))-first.acceptedAt)/1000):0;
        report.replaceChildren(DualIcon('messages-square',14),node('span','','自动交接 '+auto+' 次'+(wait?' · '+wait+' 步曾受阻':'')));
        report.title=count+' 次投递，'+wait+' 步曾等待处理。'+(spent?'从首次接收到结束用时 '+spent+' 秒。':'')+'查看本轮对话';
      }
    }
    overBudget=!lock()&&figures()>remaining;
    if(overBudget)hint.textContent='最多需 '+figures()+' 次，剩余 '+remaining+' 次';
    hint.title=plan.edges.length?'涉及 '+involved().size+' 个窗口，本组剩余 '+remaining+' 次。':'组队和调整连线不会调用模型。';
    if(!group&&n===1)note.textContent='';
    history.hidden=lock()||!undoStack.length;arrange.hidden=n<2;
    root.classList.toggle('mf-has-plan',!!plan.edges.length);
    validate();
  }
  function validate(){
    const typed=!!goal.value.trim();
    const text=lock()?'流程运行中':!typed&&!group?'仅组队':overBudget?'调整上限':plan.edges.length?'运行流程':'交代任务';
    const disabled=pending||lock()||keys.length<2||!typed&&!!group||group?.paused;
    goal.readOnly=pending;send.disabled=!!disabled;send.ariaLabel=text;
    send.title=text+(typed?' · ⌘↵':'');
    send.replaceChildren(DualIcon(typed&&overBudget?'sliders-horizontal':!typed&&!group?'users':'arrow-up',15),node('span','',text));
  }


  // Round the turns with xyflow's getBend geometry (MIT, LICENSE.xyflow).
  function bend(a,b,c){
    const [x,y]=b;
    const r=Math.min(12,Math.hypot(a[0]-x,a[1]-y)/2,Math.hypot(c[0]-x,c[1]-y)/2);
    return 'L'+(x+r*Math.sign(a[0]-x))+' '+(y+r*Math.sign(a[1]-y))+
      'Q'+x+' '+y+' '+(x+r*Math.sign(c[0]-x))+' '+(y+r*Math.sign(c[1]-y));
  }
  function connector(x,y,x2,y2){
    const end=x2-5;
    if(end>x&&Math.abs(y2-y)<1)return 'M'+x+' '+y+'H'+end;
    const stem=(x+end)/2;
    // When a node is moved past another, go around the two cards.
    const mid=Math.abs(y2-y)>124?(y+y2)/2:Math.min(y,y2)-70;
    const points=end-x>24?[[x,y],[stem,y],[stem,y2],[end,y2]]:
      [[x,y],[x+21,y],[x+21,mid],[end-20,mid],[end-20,y2],[end,y2]];
    return 'M'+x+' '+y+points.slice(1,-1).map((p,i)=>bend(points[i],p,points[i+2])).join('')+'L'+end+' '+y2;
  }
  const ns='http://www.w3.org/2000/svg';
  const overlay=document.createElementNS(ns,'svg');overlay.classList.add('mf-traces');
  const marker=document.createElementNS(ns,'marker');
  marker.id='mf-arrow';
  for(const [key,value] of Object.entries({viewBox:'0 0 24 24',markerWidth:12,markerHeight:12,
    refX:15,refY:12,orient:'auto',markerUnits:'userSpaceOnUse'}))marker.setAttribute(key,value);
  marker.append(DualIcon('chevron-right',12).querySelector('path'));
  const traces=new Map(),queued=[];
  function placeEnd(){
    if(!plan.returnTo){handoff.remove();return}
    if(!handoff.isConnected)editor.precanvas.append(handoff);
    const b=[...symbols.values()].map(s=>s.el);
    const bottom=Math.max(...b.map(el=>el.offsetTop+el.offsetHeight)),top=Math.min(...b.map(el=>el.offsetTop));
    handoff.style.left=Math.max(...b.map(el=>el.offsetLeft+el.offsetWidth))+94+'px';
    handoff.style.top=((top+bottom-handoff.offsetHeight)/2)+'px';
  }
  function messagePath(a,b){
    const x=a.offsetLeft,y=a.offsetTop+a.offsetHeight/2,tx=b.offsetLeft,ty=b.offsetTop+b.offsetHeight/2;
    if(x+a.offsetWidth<=tx)return connector(x+a.offsetWidth,y,tx,ty);
    if(tx+b.offsetWidth<=x)return 'M'+x+' '+y+'C'+(x-20)+' '+y+' '+(tx+b.offsetWidth+20)+' '+ty+' '+(tx+b.offsetWidth)+' '+ty;
    const h=Math.sign(ty-y);
    return 'M'+(x+a.offsetWidth/2)+' '+(y+h*a.offsetHeight/2)+'L'+(tx+b.offsetWidth/2)+' '+(ty-h*b.offsetHeight/2);
  }
  function trace(){
    if(frame)return;
    frame=requestAnimationFrame(()=>{
      frame=0;if(!open||editor?.connection)return;
      if(!overlay.isConnected){
        overlay.replaceChildren(marker);editor.precanvas.prepend(overlay);traces.clear();
      }
      placeEnd();
      if(plan.returnTo)for(const from of involved()){
        if(plan.edges.some(e=>e.from===from))continue;
        let path=traces.get(from);
        if(!path){
          path=document.createElementNS(ns,'path');path.classList.add('mf-join');
          path.setAttribute('pathLength','100');overlay.append(path);traces.set(from,path);
        }
        path.setAttribute('d',messagePath(symbols.get(from).el,handoff));
      }
      for(const line of canvas.querySelectorAll('.connection .main-path')){
        let hit=line.nextElementSibling;
        if(!hit){
          hit=document.createElementNS(ns,'path');
          hit.classList.add('mf-hit');line.after(hit);
        }
        hit.setAttribute('d',line.getAttribute('d'));
      }
      // Direct messages briefly appear on delivery. Private chat history is
      // never drawn as wiring, and changing a layout cannot replay a receipt.
      while(queued.length){
        const [from,to,reverse]=queued.shift();
        const a=symbols.get(from),b=symbols.get(to);
        if(!a||!b||matchMedia('(prefers-reduced-motion:reduce)').matches)continue;
        const line=canvas.querySelector('.connection.node_out_node-'+a.id+'.node_in_node-'+b.id+' .main-path')||
          (plan.returnTo===to&&traces.get(from));
        const pulse=document.createElementNS(ns,'path');
        pulse.setAttribute('d',line?line.getAttribute('d'):messagePath(a.el,b.el));
        pulse.setAttribute('class','mf-pulse');pulse.setAttribute('pathLength','100');
        overlay.append(pulse);
        pulse.animate([{strokeDashoffset:reverse?-100:8},{strokeDashoffset:reverse?8:-100}],{duration:840,easing:'ease-in-out'}).onfinish=()=>pulse.remove();
      }
    });
  }
  function mark(row){
    const directions=row.parents?.map(k=>[k,row.to])||(row.from?[[row.from,row.to]]:[]);
    for(const [from,to] of directions){
      for(const [when,reverse] of [[row.acceptedAt,false],[row.returnedAt,true]]){
        if(!when)continue;
        const id=row.no+':'+from+':'+reverse;
        if(seen.has(id))continue;
        seen.add(id);
        if(when>openedAt)queued.push([from,to,reverse]);
      }
    }
  }

  function groups(){
    const all=roundDesk.groups();
    // The optional editor still arranges PTYs only. Graphical sessions
    // participate in the recorded call history without creating a pane.
    if(!observing)return all.filter(g=>g.ids.every(k=>!window.MioTalk?.isChat(k)||lookup(k)));
    return all.sort((a,b)=>!!b.count-!!a.count||(b.last?.created||b.updated)-(a.last?.created||a.updated));
  }
  const idleKeys=()=>live().filter(k=>!roundDesk.owner(k));
  let openedAt=0,binding='';
  const added=new Set(),excluded=new Set();
  function saveDraft(){
    if(!binding)return;
    if(goal.value)drafts.set(binding,goal.value);else drafts.delete(binding);
  }
  function setGroup(id){
    if(id===current||pending)return;
    saveDraft();MioMembers.leaveGroup();followKey=linked=null;
    current=id;binding='';limits={limit:12};added.clear();excluded.clear();refresh();
  }
  function scopedPlan(ids,source){
    const only=map=>Object.fromEntries(Object.entries(map||{}).filter(([k])=>ids.includes(k)));
    const edges=(source?.edges||[]).filter(e=>ids.includes(e.from)&&ids.includes(e.to));
    const start=source?.returnTo;
    const nodes=new Set(edges.flatMap(e=>[e.from,e.to]));
    for(const e of edges)nodes.delete(e.to);
    const cycle=nodes.size===1&&nodes.has(start);
    return {edges,roles:only(source?.roles),aliases:only(source?.aliases),
      returnTo:cycle?start:'',passes:cycle?source.passes:1,until:cycle?source.until||'':''};
  }
  function read(){
    const choices=groups();
    // The first board sync can predate the automatic group of the chat
    // we came from. Follow it until the user picks a different group.
    let own=followKey&&choices.find(g=>g.ids.includes(followKey))||choices.find(g=>g.id===current);
    if(!own&&!linked&&(observing||current!=='loose'))own=choices.find(g=>g.ids.includes(seat(activeKey())))||choices[0];
    if(!linked&&(own||current!=='loose'||observing))current=own?.id;
    group=own;
    const free=idleKeys(),visible=free.filter(k=>paneFor(k));
    const available=visible.length?visible:free;
    const ids=own?own.ids:linked?[]:observing?[...new Set([...(window.MioTalk?.participants()||[]).map(p=>seat(p.id)),...live()])]:
      [...new Set([...available,...added])].filter(k=>free.includes(k)&&!excluded.has(k));
    if(!ids.includes(firstKey))firstKey=ids.includes(seat(activeKey()))?seat(activeKey()):ids.find(k=>lookup(k)?.teamReady)||ids[0];
    const fingerprint=JSON.stringify([current,...ids]);
    const newPlan=JSON.stringify([own?.plan,own?.aliases]);
    if(binding!==fingerprint){
      saveDraft();binding=fingerprint;
      goal.value=drafts.get(binding)||'';
      if(!pending){
        const carry=!own&&keys.some(k=>ids.includes(k))&&plan;
        keys=[...ids];
        plan=scopedPlan(ids,own?{...own.plan,aliases:own.aliases}:carry);
        savedPlan=newPlan;undoStack.length=0;
        if(!observing||detail?.id!==own?.id)detail=null;
        if(!observing)openedAt=Date.now();
        logKey='';seen.clear();queued.length=0;
        lastLayout='';
      }
    }else if(own&&newPlan!==savedPlan&&!pending){
      plan=scopedPlan(ids,{...own.plan,aliases:own.aliases});
      savedPlan=newPlan;lastLayout='';
    }
  }
  function navigation(){
    const rest=observing?[]:idleKeys().filter(k=>!keys.includes(k));
    const tabs=groups();
    const labels=roundDesk.exchanges.groupNames(tabs);
    const stamp=JSON.stringify([observing,binding,keys.map(k=>observing?titleOf(k):pretty(k)),tabs.map(j=>j.id),labels,rest]);
    if(railKey===stamp&&rail.querySelector('.mf-rail'))return;
    railKey=stamp;
    const box=node('div','mf-rail');
    rail.replaceChildren(newThread,back,box);
    if(tabs.length>1||current==='loose'||group&&rest.length>=2){
      const row=node('div','mf-teams');
      for(const [i,g] of tabs.entries()){
        const b=button(labels[i],'',()=>setGroup(g.id));
        b.ariaPressed=String(g.id===current);
        row.append(b);
      }
      if(!observing&&idleKeys().length)row.append(button('未组队的窗口','plus',()=>setGroup('loose')));
      box.append(row);
    }
    const teamHead=node('h3','',observing?'对话':'当前窗口');
    box.append(teamHead);
    for(const k of keys){
      const display=observing?titleOf(k):pretty(k);
      const b=button('打开 '+display,'',()=>observing?visitCall(k):locate(k));
      const name=node('span','',display),dot=node('i');
      b.classList.add('mf-member');b.dataset.key=k;
      const sub=cards().get(k);
      b.replaceChildren(avatar(kind(k),k),name,dot);
      b.title=[display,sub?.topic,sub?.project,machine(k)].filter(Boolean).join(' · ');
      if(!observing)b.ondblclick=()=>run(()=>jump(k));
      if(observing||group||keys.length<=2)box.append(b);
      else{
        const wrap=node('div','mf-option');
        wrap.append(b,button('移出画布，保留终端 · '+pretty(k),'x',()=>{
          const draft=goal.value;
          excluded.add(k);added.delete(k);refresh();goal.value=draft;validate();
        },true));
        box.append(wrap);
      }
    }
    if(!keys.length)teamHead.remove();
    if(rest.length&&(!observing||group)){
      const list=node('details','mf-available'),sum=node('summary','mb-button');
      sum.append(DualIcon('plus',15),'加入已有窗口',node('small','',String(rest.length)));
      list.append(sum);
      for(const key of rest){
        const label=pretty(key);
        const b=button('加入 '+label,'',async()=>{
          if(group)await attach([key],true);
          else{const draft=goal.value;added.add(key);excluded.delete(key);refresh();goal.value=draft;validate()}
        });
        b.replaceChildren(avatar(kind(key),key),node('span','',label),DualIcon('plus',13));
        b.title=[label,cards().get(key)?.topic,cards().get(key)?.project].filter(Boolean).join(' · ');
        list.append(b);
      }
      box.append(list);
    }

  }
  function locate(key){
    const target=symbols.get(key);
    if(!target)return;
    const z=Math.max(.9,editor.zoom);
    transform(z,canvas.clientWidth/2-(target.el.offsetLeft+112)*z,canvas.clientHeight/2-(target.el.offsetTop+58)*z);
    target.el.focus({preventScroll:true});
  }
  async function jump(key){
    if(window.MioTalk?.isChat(key))return MioTalk.open(key);
    const pane=paneFor(key);
    if(pane){await focusPane(pane,true);if(waiting(key))pane.term.scrollToBottom()}
    else await reconnect(key);
  }
  // Compact map details list requests first, then receipts. The timeline
  // instead keeps the chronological order of each conversation.
  function exchanges(rows,requested){
    const requests=[],wakes=[];
    for(const row of rows){
      if(row.wakeFor)wakes.push(row);
      else if(!row.flowId)requests.push(row);
    }
    const {byNo,batches}=MioCallBatches(requests.concat(wakes));
    const selected=byNo.get(requested)?.batch;
    if(requested!==undefined&&!selected)return [];
    const all=[...batches.values()];
    for(const batch of all){
      batch.automatic=batch.requests.some(({row})=>row.from&&!row.direct);
      batch.active=batch.rows.some(r=>!['done','failed','stopped'].includes(r.state));
    }
    const shown=all.filter(b=>b.automatic||b.active||b===selected);
    if(!shown.length&&all.length)shown.push(all.at(-1));
    return shown;
  }
  const map=node('section','mf-map'),caption=node('div','mf-caption'),stamp=node('span');
  const issues=node('div','mf-issues');
  const shift=step=>{selectedBatch=historyPages[page+step].key;displayCalls()};
  const older=button('上一次调用','chevron-left',()=>shift(-1),true);
  const newer=button('下一次调用','chevron-right',()=>shift(1),true);
  const pager=node('div','mf-pages'),count=node('span');
  pager.append(older,count,newer);
  caption.append(stamp,pager);
  const viewport=node('div','mf-viewport'),stage=node('div','mf-paths');
  const makeSvg=(tag,attrs={})=>{
    const el=document.createElementNS(ns,tag);
    for(const [key,value] of Object.entries(attrs))el.setAttribute(key,value);
    return el;
  };
  const lines=makeSvg('svg',{'aria-hidden':true});
  const defs=makeSvg('defs');
  for(const dir of ['ask','reply']){
    const arrow=makeSvg('marker',{id:'mf-'+dir,markerUnits:'userSpaceOnUse',markerWidth:10,markerHeight:10,
      refX:8,refY:5,orient:'auto'});
    arrow.append(makeSvg('path',{d:'M2 1L8 5L2 9',class:dir}));
    defs.append(arrow);
  }
  lines.append(defs);
  stage.append(lines);viewport.append(stage);map.append(caption,issues,viewport);
  log.insertBefore(map,calls.view);
  let historyPages=[],page=0,selectedBatch,sourceRows,component='',routeFrame,rendered,positioned;
  const links=[],delivered=new Set();
  function positionLinks(){
    if(routeFrame)return;
    routeFrame=requestAnimationFrame(()=>{
      routeFrame=0;
      if(!open||!observing||map.hidden)return;
      const location=component+'|'+historyPages[page].key;
      if(location!==positioned){
        positioned=location;viewport.scrollLeft=0;
        viewport.scrollTop=(stage.offsetHeight-viewport.clientHeight)/2;
      }
      const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
      for(const {a,b,line,reverse,animate} of links){
        const s=reverse?b:a,t=reverse?a:b;
        const x=s.offsetLeft+(reverse?-5:s.offsetWidth+5);
        const u=t.offsetLeft+(reverse?t.offsetWidth+5:-5);
        const y=s.offsetTop+s.offsetHeight/2+(reverse?6:-6);
        const v=t.offsetTop+t.offsetHeight/2+(reverse?6:-6);
        const mid=(x+u)/2;
        line.setAttribute('d','M'+x+' '+y+'C'+mid+' '+y+' '+mid+' '+v+' '+u+' '+v);
        if(!animate||delivered.has(animate))continue;
        delivered.add(animate);
        if(reduced)continue;
        const dot=makeSvg('path',{d:line.getAttribute('d'),class:reverse?'reply spark':'ask spark',pathLength:100});
        lines.append(dot);
        dot.animate([{strokeDashoffset:10},{strokeDashoffset:-100}],{duration:850,easing:'ease-in-out'}).onfinish=()=>dot.remove();
      }
    });
  }
  new ResizeObserver(positionLinks).observe(stage);
  function paintMap(batch){
    const row=batch.roots[0].row,user=row.direct||!row.from;
    const title=batch.automatic?'成员调用':row.direct?'最近直发':'任务进度';
    const date=new Date(row.created||row.at);
    stamp.textContent=title+' · '+date.toLocaleString('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
    pager.hidden=historyPages.length<2;
    older.disabled=!page;newer.disabled=page===historyPages.length-1;
    count.textContent=(page+1)+' / '+historyPages.length;
    const signature=JSON.stringify([group.id,group.offline,batch.key,batch.rows.map(r=>
      [r.no,r.state,r.reason,r.issueCode,r.acceptedAt,r.returnedAt,titleOf(r.to),r.from&&titleOf(r.from)])]);
    if(signature===rendered)return;
    rendered=signature;
    issues.replaceChildren();
    for(const back of MioCallBatches.returns(batch)){
      if(back.state==='failed'||back.state==='attention')
        issues.append(node('p','',titleOf(back.to)+' · '+roundDesk.issue(back)));
    }
    links.length=0;
    lines.replaceChildren(defs);
    let depth=1;
    function branch(key,children,item,level){
      depth=Math.max(level,depth);
      const wrap=node('div','mf-fork'),r=item?.row;
      const name=key?titleOf(key):'你';
      const offline=key&&group.offline.includes(key);
      const openKey=key||row.from;
      const box=openKey?button('打开 '+titleOf(openKey),'',()=>visitCall(openKey)):node('div');
      box.classList.add('mf-contact');
      if(openKey){
        box.disabled=group.offline.includes(openKey);
        box.dataset.member=openKey;
        if(box.disabled)box.title='原对话暂时不可用';
      }
      const waiting=children.some(c=>!c.row.returnedAt&&!['done','failed','stopped'].includes(c.row.state));
      const state=offline?'offline':r?.state||'origin';
      const status=({origin:!user?'发起调用':row.from?'在「'+titleOf(row.from)+'」中':'直接发送',offline:'原对话离线',
        working:waiting?'等待答复':children.length?'正在汇总':'处理中',
        submitted:'等待接收',queued:'已排队',sending:'发送中',attention:'需要确认',failed:r&&MioBoard.outcome(r),
        stopped:'已停止',done:r?.returnedAt&&!r.direct?'已送回':'已答复'})[state];
      box.dataset.state=state;
      const words=node('span','mf-contact-text');
      words.append(node('strong','',name),node('small','',status));
      const face=key?avatar(kind(key),offline?undefined:key):node('span','mf-self');
      if(!key)face.append(DualIcon('square-pen',18));
      box.replaceChildren(face,words);
      wrap.append(box);
      if(children.length){
        const stack=node('div','mf-fan');
        for(const child of children){
          const {row:r}=child,part=branch(r.to,child.children,child,level+1);
          stack.append(part);
          const connect=(dir,when)=>{
            const line=makeSvg('path',{class:dir+(when?'':' pending'),'marker-end':'url(#mf-'+dir+')'});
            lines.append(line);
            links.push({a:box,b:part.firstChild,line,reverse:dir==='reply',animate:when>openedAt&&group.id+':'+r.no+dir});
          };
          connect('ask',r.acceptedAt);
          if(r.returnedAt)connect('reply',r.returnedAt);
        }
        wrap.append(stack);
      }
      return wrap;
    }
    const diagram=branch(user?null:row.from,batch.roots,null,1);
    stage.style.setProperty('--steps',depth);
    stage.replaceChildren(lines,diagram);positionLinks();
  }
  // Validate a timeline link against the complete group before leaving the
  // source conversation. A child may belong to an older direct batch.
  function selectCall(data,no){
    if(pending||data.mode!=='team')return false;
    const pages=exchanges(data.rows,no);
    const target=pages.find(b=>b.requests.some(({row})=>row.no===no));
    if(!target)return false;
    const {rows,channels,draft,...summary}=data;
    roundDesk.receive(summary);
    if(!roundDesk.groups().some(g=>g.id===data.id))return false;
    hide();MioMembers.leaveGroup();
    linked={id:data.id,no,key:target.key};
    current=component=data.id;detail=data;
    sourceRows=rows;historyPages=pages;selectedBatch=target.key;
    log.scrollTop=0;positioned=null;delivered.clear();
    return true;
  }
  function displayCalls(){
    const data=detail?.id===group?.id?detail:null;
    const rows=data?.rows||[];
    const waiting=keys.filter(k=>nodeStatus(k)[0]==='attention');
    const active=group?.active.filter(r=>!r.wakeFor).length;
    if(sourceRows!==data?.rows){
      sourceRows=data?.rows;
      historyPages=exchanges(rows,linked?.no);
    }
    const empty=!historyPages.length;
    toolbar.hidden=!group;
    const projects=new Set(keys.map(k=>cards().get(k)?.project).filter(Boolean));
    groupName.textContent=projects.size===1?[...projects][0]:'调用记录';
    state.textContent=group?.paused?'已暂停':active?active+' 项进行中':
      group?.active.some(r=>r.state==='working')?'正在汇总':group?.active.length?'正在送回':'';
    state.dataset.state=active&&!group?.paused?'running':'';
    attention.hidden=!waiting.length;
    attention.lastChild.textContent='需要我 '+waiting.length;
    chat.hidden=!group;
    chat.ariaPressed=String(!!group&&MioMembers.showing(group.id));
    notes.hidden=!group;
    notes.lastChild.textContent='共享话题'+(data?.channels?.length?' · '+data.channels.length:'');
    if(component!==group?.id)readError.replaceChildren();
    blank.hidden=!empty||!!readError.firstChild;
    if(empty){
      const loading=group&&!data;
      blank.replaceChildren(node('strong','',loading?'正在读取…':linked?'这次调用已不可用，请返回原对话查看记录。':
        rows.length?'手动编排的记录已保存在往来中':'还没有调用'));
      if(!loading&&!linked&&!rows.length){
        const key=window.MioTalk?.currentId();
        blank.append(node('span','','在对话中请其他成员帮忙，提问和答复会自动显示在这里。'));
        if(keys.includes(key))blank.append(button('回到 '+titleOf(key),'arrow-left',()=>visitCall(key)));
      }
    }
    if(component!==group?.id){
      component=group?.id;selectedBatch=linked?.key;delivered.clear();log.scrollTop=0;
    }
    page=historyPages.findIndex(b=>b.key===selectedBatch);
    if(page<0)page=historyPages.findLastIndex(b=>b.active);
    if(page<0)page=historyPages.length-1;
    const batch=historyPages[page];
    map.hidden=!batch;
    if(batch)paintMap(batch);
    else if(rendered){
      rendered='';links.length=0;lines.replaceChildren(defs);stage.replaceChildren(lines);
    }
    calls.paint(group?.id,batch);
  }
  function refresh(){
    if(!open||!observing&&!editor||pending)return;
    read();navigation();
    if(observing)displayCalls();
    else{
      const structure=JSON.stringify([binding,plan.edges,plan.returnTo]);
      if(structure!==lastLayout){lastLayout=structure;draw()}
      else populate();
    }
    for(const b of rail.querySelectorAll('.mf-member'))b.dataset.state=nodeStatus(b.dataset.key)[0];
    if(!group){clearTimeout(refreshTimer);return}
    if(!observing){
      for(const row of group.active)mark(row);
      if(group.last)mark(group.last);
      trace();
    }
    const changed=group.id+'|'+group.version;
    if(logKey===changed||observing&&detail?.id===group.id&&detail.version===group.version)return;
    logKey=changed;
    const ticket=++loading,id=group.id;
    readError.replaceChildren();
    if(observing&&!historyPages.length)blank.hidden=false;
    clearTimeout(refreshTimer);
    refreshTimer=setTimeout(()=>run(async()=>{
      let data;
      try{data=await api('rounds',{op:'detail',id})}
      catch(error){
        if(!open||ticket!==loading||id!==current)return;
        if(!observing)throw error;
        blank.hidden=true;
        const message=(detail?'更新调用记录失败':'读取调用记录失败')+' · '+error.message;
        readError.replaceChildren(node('span','',message),button('重新读取','rotate-ccw',()=>{logKey='';refresh()}));
        return;
      }
      if(!open||ticket!==loading||data.id!==current)return;
      detail=data;
      if(observing){displayCalls();return}
      for(const row of detail.rows)mark(row);
      populate();trace();
    }),85);
  }
  async function show(live=true){
    if(open&&observing===live){refresh();return}
    if(open)hide();
    observing=live;
    root.classList.toggle('mf-live',live);
    for(const b of [history,arrange,presets,pause,stop])b.hidden=live;
    log.hidden=notes.hidden=!live;
    toolbar.hidden=false;
    const selected=groups().find(g=>MioMembers.showing(g.id));
    followKey=live&&!linked&&!selected&&window.MioTalk?.currentId();
    if(selected&&selected.id!==current){
      saveDraft();current=selected.id;binding='';added.clear();excluded.clear();
    }
    open=true;railKey='';openedAt=Date.now();logKey='';
    if(observing){refresh();return}
    try{
      ready ||= Promise.all([script('drawflow'),script('dagre')]).then(init);
      await ready;
      if(open)refresh();
    }catch(error){
      ready=null;say(error.message);
    }
  }
  function hide(){
    if(!open)return;
    open=false;linked=null;saveDraft();loading++;clearTimeout(refreshTimer);
    readError.replaceChildren();
  }
  function changed(){
    if(open&&!pending)refresh();
  }
  function aliases(ids){
    return ids.map(k=>alias(k)||'');
  }
  async function post(op,fields={}){
    if(group&&fields.aliases&&!Array.isArray(fields.aliases)){
      fields={...fields,aliases:Object.fromEntries(Object.entries(fields.aliases).filter(([k,v])=>v!==group.aliases[k]))};
    }
    const data=await api('rounds',{op,id:group?.id,...(op==='connect'?limits:{}),...fields});
    if(op==='connect')limits={limit:12};
    group=data;current=data.id;
    roundDesk.receive(data);
    return data;
  }
  async function apply(action){
    if(pending)return;
    pending=true;validate();
    try{return await action()}
    finally{pending=false;if(open)refresh()}
  }
  function participants(ids){
    return {ids,aliases:aliases(ids)};
  }
  async function attach(ids,join=false){
    const draft=goal.value;
    await apply(async()=>post(join?'join':'connect',participants(ids)));
    goal.value=draft;validate();
  }
  function operate(op){
    return apply(()=>post(op));
  }
  function modify(next,reorder=false,remember=true){
    if(pending||lock()){draw();return}
    const prior=plan;
    plan=next;
    if(plan.returnTo&&(sources().length!==1||sources()[0]!==plan.returnTo)){
      plan.returnTo='';plan.passes=1;plan.until='';
    }
    if(remember){
      undoStack.push(prior);
      if(undoStack.length>30)undoStack.shift();
    }
    if(group)run(()=>apply(async()=>{
      try{
        const data=await post('plan',plan);
        savedPlan=JSON.stringify([data.plan,data.aliases]);
      }catch(error){plan=prior;if(remember)undoStack.pop();throw error}
      finally{lastLayout=''}
    }));
    lastLayout=JSON.stringify([binding,plan.edges,plan.returnTo]);railKey='';
    draw(reorder);navigation();
  }
  function undo(){if(undoStack.length)modify(undoStack.pop(),false,false)}
  async function execute(){
    if(send.disabled)return;
    const brief=goal.value.trim(),linked=[...involved()];
    const ids=linked.length?linked:keys.slice();
    const assignment=group?plan:scopedPlan(ids,plan);
    if(brief&&overBudget)return budgetPanel();
    if(!brief&&!group){
      await attach(ids);
      if(linked.length||Object.keys(assignment.roles).length)modify(assignment);
      say('已组队。可以直接在终端里请队友帮忙。');return;
    }
    const started=group?.id;
    await apply(async()=>{
      if(!group)await post('connect',participants(ids));
      try{
        if(linked.length)await post('runFlow',{...assignment,brief});
        else{
          if(!started&&Object.keys(assignment.roles).length)await post('plan',assignment);
          await post('ask',{to:firstKey,brief});
        }
        goal.value='';saveDraft();
      }catch(error){
        if(!started)drafts.set(JSON.stringify([group.id,...group.ids]),brief);
        throw error;
      }
    });
  }
  function editLink(from,to){
    const {content,footer}=openPanel('任务交接',kind(from));
    panel.classList.add('mb-settings');
    content.append(node('b','',pretty(from)+' → '+pretty(to)),node('p','mb-copy','前一步完成后，接手的队友会收到结论。多个上游全部完成后，只发一次。'));
    footer.append(button('删除连线','trash-2',()=>{
      panel.close();modify({...plan,edges:plan.edges.filter(e=>e.from!==from||e.to!==to)});
    }),fill(),button('接手分工','pencil-line',()=>person(to)));
  }
  function field(label,value,max,sample,multi=false){
    const line=node('label','mf-field'),input=node(multi?'textarea':'input','mb-field');
    input.placeholder=sample;input.maxLength=max;input.value=value||'';
    input.ariaLabel=label;
    line.append(node('span','mb-copy',label),input);
    return {line,input};
  }
  function person(key){
    if(lock())return;
    const {content,footer}=openPanel('队友分工',kind(key));panel.classList.add('mb-settings');
    const name=field('称呼',alias(key),40,teams[kind(key)]);
    const role=field('负责什么',plan.roles[key],80,'可选，说明这一步要完成什么',true);
    content.append(node('p','mb-copy',[teams[kind(key)],cards().get(key)?.project,machine(key)].filter(Boolean).join(' · ')),name.line,role.line);
    const save=button('完成','check',()=>{
      const next={...plan,aliases:{...plan.aliases,[key]:name.input.value.trim()},roles:{...plan.roles,[key]:role.input.value.trim()}};
      panel.close();modify(next);
    });
    save.classList.add('mb-primary');
    footer.append(button('打开终端','square-terminal',()=>{panel.close();return jump(key)}),fill(),save);
    name.input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)save.click()};
    role.input.focus();
  }


  // A mode contains the user's instructions and graph only. Assign each
  // position at use time, independently of the CLI, project and account.
  function templates(){
    const {content,footer}=openPanel('我的模式');panel.classList.add('mb-settings');
    panel.querySelector('.mb-panel-head .mb-avatar').replaceWith(DualIcon('workflow',17));
    const saved=JSON.parse(localStorage.getItem(templatesKey)||'[]');
    const store=()=>localStorage.setItem(templatesKey,JSON.stringify(saved));
    const pick=node('div','mf-patterns');
    function list(){
      pick.replaceChildren();
      if(!saved.length)pick.append(node('p','mb-copy','先在画布上安排分工，再保存成模式。下次可以换一组窗口继续用。'));
      for(const recipe of saved){
        const row=node('div','mf-recipe');
        const b=button(recipe.name,'workflow',()=>assign(recipe));
        const text=node('div');
        const n=recipe.roles.length;
        const cycle=recipe.returnTo<0?'':recipe.passes===1?' · 交回起点':' · 最多 '+recipe.passes+' 轮';
        const help=n+' 个位置 · '+recipe.edges.length+' 条连线'+cycle;
        text.append(node('strong','',recipe.name),node('small','',n>keys.length?'还需要 '+(n-keys.length)+' 个窗口':help));
        b.lastChild.replaceWith(text);b.disabled=n>keys.length;
        row.append(b,button('删除 '+recipe.name,'trash-2',()=>{
          saved.splice(saved.indexOf(recipe),1);store();list();
          say('已删除模式','撤销',()=>{saved.push(recipe);store();list()});
        },true));
        pick.append(row);
      }
    }
    list();content.append(pick);
    if(plan.edges.length||Object.values(plan.roles).some(Boolean)){
      const {line,input}=field('保存当前分工和连线','',40,'模式名称');
      content.append(line);
      const save=button('保存','bookmark',()=>{
        const name=input.value.trim();
        const linked=involved();
        const slots=plan.edges.length?keys.filter(k=>linked.has(k)):keys;
        const recipe={name,roles:slots.map(k=>plan.roles[k]||''),
          edges:plan.edges.map(e=>({from:slots.indexOf(e.from),to:slots.indexOf(e.to)})),
          returnTo:slots.indexOf(plan.returnTo),passes:plan.passes,until:plan.until};
        const i=saved.findIndex(s=>s.name===name);
        if(i<0)saved.push(recipe);else saved[i]=recipe;
        store();panel.close();say('已保存「'+name+'」');
      });
      save.disabled=true;save.classList.add('mb-primary');
      input.oninput=()=>{
        save.disabled=!input.value.trim();
        const label=saved.some(s=>s.name===input.value.trim())?'更新模式':'保存';
        save.ariaLabel=save.title=save.lastChild.textContent=label;
      };
      input.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)save.click()};
      footer.append(fill(),save);
    }else footer.append(fill(),button('回到画布','',()=>panel.close()));
    if(plan.edges.length)footer.prepend(button('清空连线','undo-2',()=>{
      panel.close();modify({...plan,edges:[],returnTo:'',passes:1,until:''});
    }));
  }
  function assign(recipe){
    const {content,footer}=openPanel(recipe.name);panel.classList.add('mb-settings');
    panel.querySelector('.mb-panel-head .mb-avatar').replaceWith(DualIcon('workflow',17));
    const applyMode=button('放到画布','check',()=>{
      const map=selects.map(s=>s.value);
      const roles=Object.fromEntries(map.map((k,i)=>[k,recipe.roles[i]]));
      const edges=recipe.edges.map(e=>({from:map[e.from],to:map[e.to]}));
      panel.close();modify({...plan,roles,edges,returnTo:map[recipe.returnTo]||'',passes:recipe.passes,until:recipe.until},true);
    });
    applyMode.classList.add('mb-primary');applyMode.disabled=true;
    const assigned=recipe.roles.map(()=>'');
    const selects=recipe.roles.map((role,i)=>{
      const line=node('label','mf-field'),select=node('select','mb-field');
      const name='位置 '+(i+1);
      select.ariaLabel=name;
      select.add(new Option('选择窗口',''));
      for(const k of keys){
        const title=[pretty(k),cards().get(k)?.topic||machine(k)].filter(Boolean).join(' · ');
        select.add(new Option(title,k));
      }
      select.onchange=()=>{
        const other=select.value?assigned.indexOf(select.value):-1;
        if(other>=0&&other!==i)selects[other].value=assigned[other]=assigned[i];
        assigned[i]=select.value;
        applyMode.disabled=assigned.includes('');
      };
      line.append(node('span','mb-copy',name+(role?' · '+role:'')),select,DualIcon('chevron-down',15));
      content.append(line);
      return select;
    });
    const desc=recipe.edges.map(e=>(e.from+1)+' → '+(e.to+1)).join('，');
    if(desc)content.append(node('p','mb-copy',desc+(recipe.returnTo>=0?'，交回位置 '+(recipe.returnTo+1):'')));
    if(recipe.until)content.append(node('p','mb-copy','提前结束条件 · '+recipe.until));
    footer.append(button('返回','arrow-left',templates),fill(),applyMode);
  }
  function feedback(){
    const start=sources()[0];
    const {content,footer}=openPanel('交回起点',kind(start));panel.classList.add('mb-settings');
    const count=field('最多轮数',String(plan.passes),2,'1');
    count.input.type='number';count.input.min='1';count.input.step='1';
    const until=field('提前结束的条件（可选）',plan.until,140,'留空则按设定的轮数完成',true);
    const cost=node('p','mb-copy');
    const save=button('完成','check',()=>{
      panel.close();
      const n=count.input.valueAsNumber;
      modify({...plan,returnTo:start,passes:n,until:n>1?until.input.value.trim():''});
    });
    save.classList.add('mb-primary');
    const update=()=>{
      const n=count.input.valueAsNumber;
      save.disabled=!Number.isSafeInteger(n)||n<1;
      cost.textContent=save.disabled?'请输入正整数。':'每轮结束后，所有末端的结果会一起交给 '+pretty(start)+'。共需最多 '+(involved().size*n+1)+' 次调用。';
      until.line.hidden=n<=1;
    };
    count.input.oninput=update;
    update();content.append(count.line,until.line,cost);
    if(plan.returnTo)footer.append(button('取消交回','',()=>{
      panel.close();modify({...plan,returnTo:'',passes:1,until:''});
    }));
    footer.append(fill(),save);
  }
  async function sharedPanel(){
    const id=group.id;
    const {content,footer}=openPanel('共享话题');panel.classList.add('mb-settings');
    const data=observing&&detail?.id===id&&detail.version===group.version?detail:await api('rounds',{op:'detail',id});
    if(!content.isConnected||id!==current)return;
    const people=node('div','mf-audience'),box=node('div','mf-shares');
    const {line,input}=field('留给队友的资料','',1800,'写下验收标准、文件位置或结论…',true);
    // The canvas can also show ungrouped windows or historical participants.
    // Only offer current members and keep an existing topic's audience fixed.
    function available(key){
      if(roundDesk.owner(key)?.id!==id)return false;
      const terminal=lookup(key);
      return terminal?!terminal.disconnected:window.MioTalk?.person(key)?.available;
    }
    const audience=data.ids.filter(available),selected=new Set();
    let topic;
    const save=button('添加资料','plus',async()=>{
      const text=input.value.trim();
      if(!text||pending)return;
      const ids=topic?topic.members:[...selected];
      if(group?.id!==id||!ids.every(available))throw Error('话题成员已变化，请重新打开共享话题。');
      const fields=topic?{channel:topic.id,text}:{ids,title:OrcaBrief(text.split('\n')[0],48),text};
      save.disabled=true;
      try{await apply(()=>post('share',fields));panel.close();say('资料已添加到共享话题')}
      finally{validateNote()}
    });
    save.classList.add('mb-primary');
    const validateNote=()=>{save.disabled=!input.value.trim()||!topic&&!selected.size};
    const fresh=button('新话题','plus',()=>edit());
    const edit=room=>{
      topic=room;
      line.hidden=save.hidden=false;
      people.hidden=!!room;fresh.hidden=!room;
      line.firstElementChild.textContent=room?'补充到「'+room.title+'」':'留给队友的资料';
      input.focus();validateNote();
    };
    for(const key of audience){
      const b=button(observing?titleOf(key):pretty(key),'',()=>{
        if(selected.has(key))selected.delete(key);else selected.add(key);
        b.ariaPressed=String(selected.has(key));validateNote();
      });
      b.prepend(avatar(kind(key),key));b.ariaPressed='false';people.append(b);
    }
    for(const room of data.channels.toReversed()){
      const row=node('details','mf-topic'),title=node('summary');
      title.append(node('strong','',room.title),node('small','',room.members.map(k=>roundDesk.peer(data,k)).join(' · ')));
      row.append(title);
      if(observing&&(!box.childElementCount||historyPages[page]?.rows.some(r=>r.channel===room.id)))row.open=true;
      for(const p of room.posts){
        row.append(node('small','',p.from?roundDesk.peer(data,p.from):'我'),node('p','',p.text));
      }
      if(room.members.every(available))row.append(button('补充资料','plus',()=>edit(room)));
      else row.append(node('small','','有成员离线，暂时只能查阅。'));
      box.append(row);
    }
    input.oninput=validateNote;
    content.append(node('p','mb-copy',audience.length?'新话题仅对所选成员可见，添加资料不会唤醒对话。':'暂无可用成员。'),box,line,people);
    footer.append(fresh,fill(),save);
    line.hidden=people.hidden=save.hidden=!audience.length||!!data.channels.length;
    fresh.hidden=!audience.length||!data.channels.length;validateNote();
  }
  return {show,hide,changed,selectCall,callRoute:()=>linked&&'call/'+linked.id+'/'+linked.no};
};
