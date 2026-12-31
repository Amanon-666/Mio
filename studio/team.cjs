'use strict';

// A team is an allow-list of conversations and PTYs. Creating an empty
// chat does not start a turn. A native queue can signal a recipient, and
// only its authenticated team tools can collect the body of a terminal handoff.
//
// This module owns membership and lifecycle. team-seats verifies identity,
// team-delivery moves requests and results, team-tools serves the agents.
const {randomUUID,createHash}=require('node:crypto');
const history=require('./team-history.cjs');
const {publicRow,publicPost}=history;
const {fail,type,oneLine,redact,question,preferences,shortId,channelFor,share,
  finished,pending,unclaimed,committed,available,charge}=require('./team-rules.cjs');
module.exports=function({clients,endpoint,jobs,owners,publish,turn,screen,inspect,redraw,ledger,createPeers}){
  // Board summaries and group details can reach other machines. Keep paths
  // in the local ledger and project them only in an authorized project view.
  const store=process.env.RELAY_STATE_ROOT?require('./team-store.cjs')(process.env.RELAY_STATE_ROOT,redact,
    row=>({...publicRow(row),files:row.files})):null;
  const seats=require('./team-seats.cjs')({clients,owners,ledger});
  const {remotePty,herdrPty,online,binding,matches,same,offline,requireOnline}=seats;
  let nextName=0,candidatesFor;
  const delivery=require('./team-delivery.cjs')({clients,endpoint,owners,ledger,turn,screen,inspect,redraw,seats,update,
    contactsOf:()=>candidatesFor});
  const {finish,send,enqueue,notifyCaller,queueReturn,unread,canDeliver,retryableTask,retryableReturn,
    deliveryIssues,collectResult}=delivery;
  const flows=require('./flow.cjs')({send,finish,update,available,question,oneLine,fail,shortId});
  const runtime=()=>({mode:'team',presence:{},queues:new Map(),wake:new Map(),control:new AbortController()});
  const fresh=options=>({...runtime(),id:randomUUID(),ids:[],originalIds:[],conversations:[],bindings:{},offline:[],...preferences(options),
    labels:{},aliases:{},models:{},used:0,version:0,seq:0,rows:[],channels:new Map(),tickets:new Map()});
  const namesByClient=new WeakMap();
  // A window keeps its number while it stays open, in any group.
  function windowName(key,v,group){
    if(!namesByClient.has(v))namesByClient.set(v,group?.labels[key]||type(key)+ ++nextName);
    return namesByClient.get(v);
  }
  const records=history.create({
    clients,jobs,binding,same,channelFor,retryableTask,retryableReturn,oneLine,fail
  });
  const {detailRow,trail}=records;
  const {tool,direct:dispatch,helper,createdPeer}=require('./team-tools.cjs')({clients,endpoint,jobs,owners,ledger,screen,createPeers,
    seats,delivery,flows,records,groups:{fresh,include,update,closed,summary,resumable,windowName}});
  function restore(allowed,receipts){
    candidatesFor=allowed;
    for(const j of store?.load()||[]){
      if(jobs.has(j.id))continue;
      Object.assign(j,runtime(),{recovered:true});
      if(!j.bindings){
        // Legacy ledgers can identify an existing Studio dialog, but have
        // no proof of which login owned an arbitrary managed session id.
        j.bindings={};
        for(const k of j.conversations){
          const d=clients.get(k)?.dialog;
          if(d?.id===k&&d.created<=j.updated)j.bindings[k]=binding(k);
        }
      }
      j.version=Math.max(j.version+1,Date.now());
      const repaired=store.recover(j,receipts);
      for(const r of j.rows){
        Object.assign(r,{finished:true,recovered:true,waiters:0,promise:Promise.resolve(),blocked:Promise.withResolvers()});
      }
      if(j.flow?.phase==='running'){
        Object.assign(j.flow,{phase:'stopped',reason:'工作台已重启，未自动继续。'});
        for(const r of j.rows)if(r.flowId===j.flow.id&&r.pass===j.flow.pass)
          j.flow.steps[r.to]=r.state==='done'?'done':r.recovery==='unsent'?'pending':'failed';
      }
      const ids=j.closed?[]:j.ids.filter(k=>{
        const v=clients.get(k);
        return v&&(j.conversations.includes(k)?v.conversation===true:herdrPty(k,v))&&matches(j,k)&&
          !(j.auto&&remotePty(k,v))&&
          !owners.has(k)&&(!j.auto||candidatesFor?.(k)?.includes(k));
      });
      // The host may confirm a managed Codex session after local chats
      // have been restored. Preserve the last *active* set only. Never use
      // originalIds, which also includes members removed by the user.
      if(!j.closed)j.connecting=j.ids.filter(k=>!clients.has(k)&&k.startsWith('codex:mac:')&&
        j.conversations.includes(k)&&j.bindings[k]?.owner);
      j.offline=j.originalIds.filter(k=>!ids.includes(k));
      const reserved=ids.length||j.connecting?.length;
      j.ids=reserved?ids:j.originalIds;
      j.phase=ids.length?j.paused?'paused':'connected':'stopped';
      if(ids.length)j.reason='';
      if(!ids.length){
        if(!reserved)j.control.abort();
        if(!j.closed)j.reason='原窗口不在线，已保留记录。';
      }
      if(j.auto)for(const name of Object.values(j.labels))nextName=Math.max(nextName,Number(name.replace(/^\D+/,'')));
      for(const key of ids){
        owners.set(key,j);
        if(j.auto)namesByClient.set(clients.get(key),j.labels[key]);
      }
      jobs.set(j.id,j);
      if(repaired&&reserved)persist(j);
    }
  }
  function resumable(j){
    return !j.connecting?.length||finished(j)?[]:j.connecting.filter(key=>{
      const saved=clients.prior(key);
      return saved&&(!clients.has(key)||matches(j,key))&&j.bindings[key].owner===binding(key,saved).owner;
    });
  }
  function registered(key){
    if(owners.has(key))return;
    for(const j of jobs.values()){
      if(!j.connecting?.includes(key)||finished(j)||!same(j,key)||j.auto&&!candidatesFor(key)?.includes(key))continue;
      include(j,[key]);
      update(j);
      return;
    }
  }
  function upgradeDraft(j){
    const draft=j.draft;
    if(draft&&owners.get(draft.to)===j&&same(j,draft.to))return draft;
  }
  function summary(j){
    const {id,mode,ids,labels,aliases,phase,version,updated,reason,paused,used,limit,preference}=j;
    const byNo=new Map(j.rows.map(r=>[r.no,r])),latest=new Map(),batches=new Map();
    const rootFor=row=>{
      const root=byNo.get(row.rootNo)||row;
      return root.direct||!root.from?root.to:root.from;
    };
    for(const row of j.rows){
      if(row.submittedAt||row.acceptedAt||row.mail&&row.finished)latest.set(row.to,row);
      if(!row.batch||!(row.batchSize>1)||row.wakeFor)continue;
      if(!batches.has(row.batch))batches.set(row.batch,{batchDone:0,batchFailed:0});
      const batch=batches.get(row.batch);
      if(row.state==='done')batch.batchDone++;
      else if(row.state==='failed'||row.state==='stopped')batch.batchFailed++;
    }
    const waiting=finished(j)?[]:ids.filter(k=>offline(j,k));
    const createdBy={};
    if(!finished(j))for(const key of ids){
      const parent=helper(j,key)?.createdBy;
      if(parent&&ids.includes(parent)&&same(j,parent)&&same(j,key))createdBy[key]=parent;
    }
    return {id,mode,ids:waiting.length?ids.filter(k=>!waiting.includes(k)):ids,offline:[...j.offline,...waiting],
      labels,aliases,models:j.models,phase,version,created:j.rows[0]?.created,updated,reason,paused,used,limit,preference,auto:j.auto,recovered:j.recovered,
      reconnect:j.connecting?.length?resumable(j):undefined,
      createdBy:Object.keys(createdBy).length?createdBy:undefined,
      plan:j.plan,flow:j.flow,presence:j.presence,count:j.rows.length,draftTo:upgradeDraft(j)?.to,
      deliveryIssues:deliveryIssues(j,byNo,rootFor),
      active:pending(j).map(r=>({...publicRow(r),...batches.get(r.batch),root:rootFor(r),
        origin:r.mail&&r.wakeFor?byNo.get(r.wakeFor.at(-1))?.to:undefined})),
      latestAssignments:[...latest.values()].map(r=>({no:r.no,to:r.to,from:r.from,direct:r.direct,wake:!!r.wakeFor,parentNo:r.parentNo,
        mail:r.mail,origin:r.mail&&r.wakeFor?byNo.get(r.wakeFor.at(-1))?.to:undefined,
        submittedAt:r.submittedAt,acceptedAt:r.acceptedAt,at:r.at,state:r.state,issueCode:r.issueCode,reason:r.state==='failed'?r.reason:undefined})),
      last:j.rows.length?publicRow(j.rows.at(-1)):null};
  }
  function persist(j){
    try{store?.save(j)}
    catch(error){
      console.error('Mio team store:',error);
      const reason='消息记录保存失败，已停止后续投递。请检查工作台存储。';
      j.control.abort();
      for(const r of pending(j))finish(j,r,'stopped','',reason);
      publish(j,'stopped',reason);
    }
  }
  function update(j,save=true){
    if(finished(j))return;
    const active=pending(j);
    const blocked=active.find(row=>row.state==='attention');
    const states=Object.values(j.presence);
    if(!j.ids.length)publish(j,'stopped','原窗口不在线，已保留记录。');
    else publish(j,j.paused?'paused':blocked||states.includes('approval')?'attention':active.length||j.flow?.phase==='running'||states.some(s=>s==='busy'||s==='working')?'working':'connected',blocked?.reason||'');
    if(save)persist(j);
  }
  function close(j,reason){
    flows.stop(j,reason);
    j.control.abort();j.presence={};
    for(const timer of j.wake.values())clearTimeout(timer);
    j.wake.clear();
    for(const row of pending(j))finish(j,row,'stopped','',reason);
    publish(j,'stopped',reason);
    persist(j);
  }
  function activity(j,key,status,model){
    const firstHint=model&&!j.models[key];
    if(!firstHint&&(j.presence[key]||'')===status)return;
    if(firstHint)j.models[key]=model;
    if(status)j.presence[key]=status;
    else delete j.presence[key];
    update(j,false);
  }
  function closed(j,key,detached=false){
    // Only a managed runner disconnect can reserve its seat. Leaving
    // a group, revoking access and closing an ordinary PTY cannot.
    if(detached&&clients.get(key)?.managedIdentity&&matches(j,key))
      (j.connecting??=[]).push(key);
    owners.delete(key);
    j.ids=j.ids.filter(k=>k!==key);
    j.offline.push(key);
    delete j.presence[key];
    clearTimeout(j.wake.get(key));j.wake.delete(key);
    // As after a restart, the caller may recover its result explicitly.
    // A later request on the same thread must not wake it for old work.
    for(const r of j.rows)if(r.from===key&&!r.direct&&!r.returned)r.recovered=true;
    const reason=j.labels[key]+' 已退出';
    if(!j.connecting?.length&&(!j.ids.length||j.ids.length<2&&!j.auto))return close(j,reason+'，已停止转发。');
    if(j.flow?.phase==='running'&&j.flow.steps[key]){
      flows.stop(j,reason+'，已停止后续投递。','failed');
      j.flow.steps[key]='failed';
    }
    for(const r of pending(j)){
      // Work already accepted by a surviving peer can finish there. Never
      // send a queued task on behalf of a departed caller or wake it later.
      if(r.to!==key&&(r.from!==key||r.submittedAt&&!unclaimed(r)))continue;
      r.control?.abort();
      finish(j,r,'failed','',reason+(r.submittedAt&&!unclaimed(r)?'，请核对原终端。':'，任务未送出。'));
      notifyCaller(j,r);
    }
    update(j);
  }
  function include(j,ids,scope){
    // Tool addresses already issued during discovery stay valid. A new manual
    // group numbers its members independently of terminal window numbers.
    addMembers(j,{ids,aliases:ids.map(k=>scope?scope.aliases[k]:clients.get(k).title)},
      scope&&ids.map(k=>Number(scope.labels[k].replace(/^\D+/,''))));
    j.ids=[...j.ids,...ids];
    jobs.set(j.id,j);
  }
  function reconcile(allowed,peer){
    candidatesFor=allowed;
    if(peer){
      const j=owners.get(peer);
      if(j?.mode!=='team'||finished(j))return;
      if(!same(j,peer)){
        delete j.presence[peer];
        clearTimeout(j.wake.get(peer));j.wake.delete(peer);
        // A submitted request keeps its original journal observer. Never
        // queue a new delivery or a delayed wake for a disconnected member.
        for(const r of j.rows){
          if(r.from===peer&&!r.returned)r.recovered=true;
          if(r.finished||r.from!==peer&&r.to!==peer)continue;
          // A waiting parent has released its native turn. No journal
          // observer can complete it, or an unclaimed private inbox.
          const waiting=r.to===peer&&r.waiting;
          if(r.submittedAt&&!waiting&&!unclaimed(r))continue;
          r.control?.abort();
          finish(j,r,'failed','','工作站终端已断开，'+(waiting?'未完成汇总。':unclaimed(r)?'来信未领取。':'未继续发送。'));
          notifyCaller(j,r);
        }
      }
      return update(j);
    }
    for(const j of jobs.values()){
      if(j.mode!=='team'||finished(j))continue;
      let scope=allowed;
      if(j.auto){
        const eligible=new Map(j.ids.map(k=>[k,clients.has(k)?allowed(k):[]]));
        scope=k=>eligible.get(k);
        let renamed=false;
        for(const key of j.ids){
          const v=clients.get(key);
          if(!v||!same(j,key))continue;
          const name=redact(oneLine(v.alias||v.title||'')).slice(0,40);
          if(name!==(j.aliases[key]||'')){j.aliases[key]=name;renamed=true}
        }
        if(renamed)update(j);
        for(const key of j.ids)if(!finished(j)&&(!same(j,key)||!scope(key)?.includes(key)))closed(j,key);
      }
      for(const r of pending(j)){
        if(!r.from||r.submittedAt||canDeliver(j,r,scope))continue;
        r.control?.abort();
        finish(j,r,'failed','','联系范围已变化，未发送。');
        notifyCaller(j,r);
        update(j);
      }
    }
  }
  function checkMembers({ids,aliases=[],op}){
    const join=op==='join';
    if(!Array.isArray(ids)||ids.length<(join?1:2)||new Set(ids).size!==ids.length||!ids.every(k=>clients.has(k)))
      fail(join?'请选择要加入的在线终端。':'请至少选择两个不同的在线终端。',400);
    if(!Array.isArray(aliases))fail('成员名单无效。',400);
    if(ids.some(k=>owners.has(k)))fail('有窗口已在其他组中。');
    if(ids.some(k=>!online(k)))fail('请先接回原工作站的终端。');
    if(ids.some(k=>endpoint(k).locked))fail('请先解除原会话的占用。');
  }
  function addMembers(j,{ids,aliases=[]},numbers){
    const taken=new Set(Object.values(j.labels));
    ids.forEach((k,i)=>{
      if(j.offline.includes(k)){
        if(j.connecting)j.connecting=j.connecting.filter(id=>id!==k);
        j.offline=j.offline.filter(id=>id!==k);
        owners.set(k,j);
        if(j.auto)namesByClient.set(clients.get(k),j.labels[k]);
        return;
      }
      let n=numbers?.[i]||1;
      while(taken.has(type(k)+n))n=n===Number.MAX_SAFE_INTEGER?1:n+1;
      j.labels[k]=type(k)+n;
      taken.add(j.labels[k]);
      if(typeof aliases[i]==='string'&&aliases[i])j.aliases[k]=redact(oneLine(aliases[i].slice(0,60)));
      owners.set(k,j);
      j.originalIds.push(k);
      j.bindings[k]=binding(k);
      if(clients.get(k).conversation===true)j.conversations.push(k);
    });
  }
  function change(data){
    if(data.op==='connect'){
      const {ids}=data;
      checkMembers(data);
      const task=data.brief?question(data.brief):'';
      if(data.broadcast&&(!task||data.broadcast!==true))fail('请填写要同时发送的任务。',400);
      const j=fresh(data);
      j.ids=ids;
      // A draft restored after an update belongs to the user only. Never
      // enqueue it, index it in mio_find, or expose its text in board events.
      if(data.draft){
        if(task||!ids.includes(data.draft.to))fail('请确认草稿的接收窗口。',400);
        j.draft={to:data.draft.to,task:question(data.draft.task)};
      }
      // An operator can stage the completed ledger during a local upgrade.
      // Never accept transcripts from the HTTP client or replay work. Only
      // the exact same, restored native sessions can reclaim their records.
      if(data.restoreLedger){
        const fs=require('node:fs');
        const file=require('node:path').join(process.env.RELAY_STATE_ROOT,'team-restart.json');
        const saved=JSON.parse(fs.readFileSync(file,'utf8'));
        if(saved.ids.length!==ids.length||!ids.every((k,i)=>saved.ids[i]===k&&clients.get(k).fresh===false)||
          saved.rows.some(r=>!['done','failed'].includes(r.state)||r.channel))fail('请在原会话中恢复消息。');
        j.rows=saved.rows.map(r=>({...r,id:r.id||shortId(),finished:true,returned:true,waiters:0,promise:Promise.resolve(),blocked:Promise.withResolvers()}));
        j.seq=j.rows.at(-1)?.no||0;
        j.used=saved.used;
        fs.unlinkSync(file);
      }
      addMembers(j,data);
      jobs.set(j.id,j);
      if(data.broadcast)broadcast(j,ids,task);
      else if(task)send(j,null,ids[0],task);else update(j);
      if(data.fromDrop===true&&ids.length===2&&!task&&!data.draft&&!data.restoreLedger){
        // Only the initiating response gets the undo token, never a board
        // snapshot, shared event or detail response.
        j.undo={token:randomUUID(),inputs:ids.map(k=>endpoint(k).inputRev)};
        return {...summary(j),undoToken:j.undo.token};
      }
      return summary(j);
    }
    const j=jobs.get(data.id);
    if(data.op==='detail')return {...summary(j),originalIds:j.originalIds,draft:upgradeDraft(j),
      channels:[...j.channels.values()].map(c=>({...c,posts:c.posts.map(publicPost)})),rows:j.rows.map(r=>detailRow(j,r))};
    if(finished(j)||!j.ids.length){
      if(data.op==='dismiss'){store?.remove(j.id);jobs.delete(j.id);return {id:j.id,removed:true}}
      if(data.op!=='stop'||finished(j))fail('连接已断开。');
    }
    if(data.op==='join'){
      if(j.flow?.phase==='running'||pending(j).length||j.phase!=='connected')fail('请等任务结束后再加入窗口。');
      checkMembers(data);
      if(data.ids.some(k=>j.offline.includes(k)))fail('旧窗口已退出，请重新组队。');
      addMembers(j,data);
      j.ids=[...j.ids,...data.ids];
      update(j);
    }else if(data.op==='share'){
      share(j,null,data,requireOnline);
      update(j);
    }else if(['plan','runFlow','stopFlow'].includes(data.op)){
      if(data.op==='runFlow'&&Array.isArray(data.edges))
        requireOnline(j,j.ids.filter(k=>data.edges.some(edge=>edge?.from===k||edge?.to===k)));
      flows.change(j,data);
    }else if(data.op==='undoConnect'){
      if(!j.undo||data.undoToken!==j.undo.token||j.rows.length||j.channels.size||
        j.ids.some((k,i)=>endpoint(k).inputRev!==j.undo.inputs[i]))
        fail('消息或成员有变化，不能撤销连接。');
      close(j,'已撤销连接。');
      store?.remove(j.id);
      jobs.delete(j.id);
    }else if(data.op==='stop')close(j,'已断开，已发送的工作仍可在原终端中查看。');
    else if(data.op==='pause'||data.op==='resume'){
      j.paused=data.op==='pause';
      if(!j.paused)j.advance?.();
      update(j);
    }
    else if(data.op==='extend'){
      j.used=0;
      for(const row of j.rows)delete row.charged;
      update(j);
    }
    else if(data.op==='preferences'){
      const settings=preferences(data);
      if(j.flow?.phase==='running'&&settings.limit<committed(j))
        fail('请先停止流程，再将限额调到已用和待发送次数以下。');
      Object.assign(j,settings);update(j);
    }
    else if(data.op==='retryTask'){
      const row=j.rows.find(r=>r.no===data.no);
      if(!row||!retryableTask(j,row))fail('这条任务不能补送，去原对话看看');
      if(row.recovery!=='unsent'){
        const {from,to,task,channel,summary,attachments}=row;
        if(!row.returned)collectResult(j,row);
        charge(j,send(j,from,to,task,channel,{repeatOf:row.id,summary,attachments},true));
        update(j);
      }else{
        if(row.charged===false)charge(j,row);
        delete row.recovery;delete row.recovered;delete row.returnedAt;
        Object.assign(row,{finished:false,returned:false,reason:''});
        enqueue(j,row);
        update(j);
      }
    }else if(data.op==='retryReturn'){
      const row=j.rows.find(r=>r.no===data.no);
      if(!row||!retryableReturn(j,row))fail('这条结果无需再次投递，请刷新记录。');
      if(row.wakeFor)queueReturn(j,row.to,unread(j,row));
      else queueReturn(j,row.from,[row]);
    }else if(data.op==='broadcast'&&!j.paused){
      const {ids}=data;
      if(!Array.isArray(ids)||ids.length<2||new Set(ids).size!==ids.length||!ids.every(k=>j.ids.includes(k)))
        fail('请选择本组至少两个不同的窗口。',400);
      if(pending(j).some(r=>ids.includes(r.to)&&!r.from&&!r.wakeFor))fail('有窗口还在接收上一条任务。');
      broadcast(j,ids,question(data.brief));
    }else if(data.op==='ask'&&!j.paused&&j.ids.includes(data.to)){
      requireOnline(j,[data.to]);
      if(pending(j).some(r=>r.to===data.to&&!r.from&&!r.wakeFor))fail('这个窗口还有任务，请稍后再发。');
      const task=question(data.brief);
      if(data.fromDraft){
        if(!upgradeDraft(j))fail('这份草稿已处理或原收件人已离线。');
        delete j.draft;
      }
      send(j,null,data.to,task);
    }else fail('此操作暂不可用。');
    delete j.undo;
    return summary(j);
  }
  function broadcast(j,ids,task){
    requireOnline(j,ids);
    const batch=shortId();
    for(const to of ids)send(j,null,to,task,undefined,{broadcast:true,batch,batchSize:ids.length},true);
    update(j);
  }
  const retryKey=request=>createHash('sha256').update(request).digest('hex');
  // A send whose receipt was lost comes back under the same request.
  function direct(key,{request,...message},candidates){
    if(!request)return dispatch(key,message,candidates);
    const hash=retryKey(request);
    for(const j of jobs.values()){
      const row=j.rows.find(r=>r.from===key&&r.retryKey===hash);
      if(row)return {...summary(j),sent:row.batch};
    }
    return dispatch(key,{...message,retryKey:hash},candidates);
  }
  function hasPending(key){
    return owners.get(key)?.rows.some(r=>!r.finished&&(r.to===key||r.from===key));
  }
  function directRetryRow(key,input){
    const j=jobs.get(input.group);
    if(!j||finished(j)||j.paused||hasPending(key))return;
    const row=j.rows.find(r=>r.no===input.no&&r.from===input.from&&r.to===key&&r.direct);
    if(row?.finished&&['failed','stopped'].includes(row.state)&&canDeliver(j,row))return {j,row};
  }
  function hasDirectRetry(key,request,seq){
    const hash=retryKey(request);
    for(const j of jobs.values()){
      const row=j.rows.find(r=>r.to===key&&r.retryKey===hash);
      if(!row)continue;
      if(row.retrySeq!==seq)fail('这个发送编号已经用过');
      return true;
    }
    return false;
  }
  function retryDirect(key,input,request,seq){
    const original=directRetryRow(key,input);
    if(!original)fail('原收件人或协作组有变化，不能重试');
    const {j,row}=original;
    send(j,row.from,key,row.task,undefined,{direct:true,prompt:input.directPrompt??input.text,
      repeatOf:row.id,retryKey:retryKey(request),retrySeq:seq});
  }
  return {summary,tool,direct,change,trail,closed,activity,restore,registered,reconcile,createdPeer,
    hasPending,canRetryDirect:(key,input)=>!!directRetryRow(key,input),hasDirectRetry,retryDirect};
};
