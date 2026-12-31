'use strict';
// What a conversation may do in its team: find members, create helpers,
// assign work and collect replies. Every call re-checks who is asking.
const {basename}=require('node:path');
const {setTimeout:sleep}=require('node:timers/promises');
const {excerpt}=require('./team-history.cjs');
const {fail,names,type,oneLine,redact,question,shortId,fileKey,channelFor,share,finished,pending,unconfirmed,repeatable,
  available,charge,pausedReason,limitReason,task:taskText,replyReceipt}=require('./team-rules.cjs');
module.exports=function({clients,endpoint,jobs,owners,ledger,screen,createPeers,seats,delivery,flows,records,groups}){
  const {remotePty,binding,same,offline,localPair,resolveFiles,requireOnline}=seats;
  const {send,availability,canDeliver,returning,collectResult,touched,createsCycle,parentOf,notifyCaller}=delivery;
  const {directHistory,find}=records;
  const {fresh,include,update,closed,summary,resumable,windowName}=groups;
  async function collect(j,ticket,immediate){
    const {rows,key}=j.tickets.get(ticket);
    if(!immediate){
      for(const r of rows)r.waiters++;
      const timeout=new AbortController();
      // Codex gives this tool 120 s. Keep normal slow turns inside one
      // invocation, leaving room for the transport and the caller's UI.
      const waitMs=type(key)==='codex'?98000:43000;
      try{
        await Promise.race([Promise.all(rows.map(r=>r.promise)),...rows.map(r=>r.blocked.promise),sleep(waitMs,null,{signal:timeout.signal})]);
      }finally{
        timeout.abort();
        for(const r of rows)r.waiters--;
      }
    }
    // Return each completed answer once. Repeated waits for a slow sibling
    // still include a scoped reference the caller can read via mio_find.
    if(owners.get(key)!==j||!same(j,key))fail('连接已断开。');
    let collected=false;
    // Over HTTP an answer is returned only once the response was written.
    // If the caller has gone, its answers wait for the next wake instead.
    const receipt=replyReceipt.getStore(),taken=[];
    const limit=Math.min(6000,Math.floor(12000/rows.length));
    const replies=rows.map(r=>{
      const reply={id:r.id,from:j.labels[r.to],state:r.state,reason:r.reason||undefined,issueCode:r.issueCode,
        received:!!r.acceptedAt,submitted:!!r.submittedAt};
      // Do not duplicate a reply already in flight via the native queue.
      if(returning(j,r)){reply.returning=true;return reply}
      if(r.finished&&!r.returned){
        if(r.text){
          reply.answer=excerpt(r.text,0,limit);
          if(reply.answer.length<r.text.length){
            reply.totalChars=r.text.length;
            reply.truncated=true;
            reply.read={tool:'mio_find',arguments:{id:r.id,offset:reply.answer.length}};
          }
        }
        Object.assign(reply,touched(j,r,1800));
        if(receipt)taken.push(r);
        else collectResult(j,r);
        if(r.replyFiles&&r.state==='done'&&canDeliver(j,r))reply.files=r.replyFiles;
        collected=true;
      }else if(r.text)reply.read={tool:'mio_find',arguments:{id:r.id}};
      return reply;
    });
    if(collected)update(j);
    if(taken.length)receipt.taken.push({
      ack(){for(const r of taken)if(!r.returned)collectResult(j,r);update(j)},
      lost(){for(const r of taken)if(!r.returned)notifyCaller(j,r);update(j)}});
    const waiting=rows.some(r=>!r.finished)||replies.some(r=>r.returning);
    return {ticket,channel:rows[0]?.channel,pending:waiting,replies,followUp:waiting?
      'Do not re-send or poll. Continue other work. For terminals without a native queue, look for inbox on the next tool call. Use mio_wait with this ticket or mio_find by id to collect results.':undefined};
  }
  // A helper stays reachable only by its creator in this exact live group.
  // Closing the group or replacing either endpoint ends that permission.
  function helper(j,target){
    const d=clients.get(target)?.dialog||j.managedPeers?.[target];
    if(d?.createdFor===j.id)return d;
  }
  function createdPeer(target){
    const j=owners.get(target);
    if(!j?.auto)return;
    const key=helper(j,target)?.createdBy;
    if(key&&owners.get(key)===j&&same(j,key)&&same(j,target))return key;
  }
  // Discovery must not grant access. Only the host's per-caller allow-list
  // can extend an automatic group. Manual groups keep their original scope.
  function contacts(key,candidates,sources=[]){
    const own=owners.get(key);
    if(own?.mode==='team'&&!same(own,key))fail('原对话已切换，请重新连接。');
    if(own&&!own.auto){
      if(own.mode!=='team')fail('此对话正在处理其他任务。');
      return own;
    }
    if(!candidates?.includes(key)||!clients.has(key)||remotePty(key))fail('此对话没有获准的联系人。');
    const ids=[...new Set([key,...candidates,...sources])].filter(k=>{
      const group=owners.get(k);
      return clients.has(k)&&!remotePty(k)&&(!group||group.auto&&same(group,k));
    });
    const labels={},aliases={};
    for(const k of ids){
      const v=clients.get(k),group=owners.get(k);
      labels[k]=windowName(k,v,group);
      // A caller's title can contain their prompt. Identify a return-only
      // source by provider and stable label unless it has an explicit alias.
      const alias=v.alias||(candidates.includes(k)?group?.aliases[k]||v.title:names[type(k)]);
      if(alias)aliases[k]=redact(oneLine(alias)).replace(/(?:[A-Za-z]:\\|(?:^|\s)~?\/)[^\s，。；]+/g,'[路径]').slice(0,40);
    }
    return {...(own||fresh({})),auto:true,ids,labels,aliases};
  }
  // Preview and dispatch use the same group. Without a caller's group,
  // adding or reordering recipients must not bypass a stricter limit.
  function selection(key,targets){
    const members=[key,...targets],groups=[...new Set(members.map(k=>owners.get(k)).filter(Boolean))];
    if(!groups.length)return {ids:members};
    if(groups.some(g=>g.paused))return {blocked:pausedReason};
    const j=owners.get(key)||groups.sort((a,b)=>available(a)-available(b)||a.id.localeCompare(b.id))[0];
    const ids=members.filter(k=>owners.get(k)!==j);
    if(ids.some(k=>j.originalIds.includes(k)&&!same(j,k)))return {blocked:'原先的对话已切换，请重新选择。'};
    // Only move addressed contacts, never another team's rows, permissions
    // or topics. Check every group before changing even one membership.
    if(groups.length>1)for(const group of groups){
      if(group.flow?.phase==='running'||pending(group).length||
        group.rows.some(r=>r.from&&!r.direct&&!r.parentNo&&!r.returned&&owners.get(r.from)===group&&
          (!r.recovered||r.state==='done'||r.recovery==='unsent')))
        return {blocked:'仍有任务或回执未完成，请等本轮结束再跨组联系。'};
      if(group!==j&&group.plan?.edges.some(({from,to})=>ids.includes(from)||ids.includes(to)))
        return {blocked:'收件人仍在原组编排中，请先调整连线。'};
    }
    return {j,ids};
  }
  function prepare(scope,key,targets){
    if(!targets.length||new Set(targets).size!==targets.length||targets.some(k=>k===key||!scope.ids.includes(k)))
      fail('收件人无效或重复，请用 mio_peers 核对。',400);
    if(!scope.auto){
      requireOnline(scope,targets);
      return {j:scope,commit(){}};
    }
    const selected=selection(key,targets);
    if(selected.blocked)fail(selected.blocked);
    const {j=Object.assign(fresh({}),{auto:true}),ids}=selected;
    return {j,commit(){
      if(!ids.length)return;
      for(const k of ids)if(owners.has(k))closed(owners.get(k),k);
      include(j,ids,scope);
    }};
  }
  const creating=new Set();
  async function create(key,args,current){
    const j=current||Object.assign(fresh({}),{auto:true});
    const actor=endpoint(key),proof=actor.proof;
    if(creating.has(actor)||creating.has(j))fail('正在创建协作对话，请等待这次结果。');
    const fields=['provider','model','effort'];
    const mixed=Array.isArray(args?.conversations);
    const entries=mixed?args.conversations:args?.titles;
    if(!Array.isArray(entries)||!entries.length||Object.keys(args).some(k=>!(mixed?['conversations']:['titles',...fields]).includes(k)))
      fail('请使用 titles 和统一模型，或用 conversations 逐项指定助手及模型。',400);
    if(entries.length>available(j))fail(limitReason);
    const items=entries.map(entry=>{
      const selection=mixed?entry:args;
      const title=mixed?entry?.title:entry;
      if(typeof title!=='string'||title.length>40||!oneLine(title))fail(mixed?'每个 conversations 项都需要 title 字段，标题限 1 到 40 个字。':'titles 中的标题限 1 到 40 个字。',400);
      if(mixed&&Object.keys(entry).some(k=>k!=='title'&&!fields.includes(k)))fail('只支持指定标题、助手、模型和思考强度。',400);
      const {provider='agy',model,effort}=selection;
      if(typeof provider!=='string'||!Object.hasOwn(names,provider)||effort!==undefined&&(typeof effort!=='string'||effort.length>20))
        fail('请选择可用的助手和思考强度。',400);
      return {title:redact(oneLine(title)),provider,model,effort};
    });
    const titles=items.map(item=>item.title);
    const created=j.originalIds.map(k=>helper(j,k)).filter(Boolean);
    if(new Set(titles).size!==titles.length||created.some(d=>d.createdBy===key&&titles.includes(d.title)))
      fail('已有同名协作对话，请用 mio_peers 查看或选择不同标题。',400);
    // A host start crosses an async boundary. Recheck the caller, group
    // and budget before launch and again before granting contact access.
    function check(){
      if(endpoint(key)!==actor||actor.proof!==proof||owners.get(key)!==current||finished(j)||current&&!same(j,key))
        fail('发起对话或协作组已变化，请先核对工作台。');
      if(j.paused)fail(pausedReason);
      if(j.flow?.phase==='running')fail('请等当前流程结束后再创建协作对话。');
      if(j.ids.some(k=>!localPair(key,k)))fail('只能在同一本机项目内创建协作对话。',403);
      if(items.length>available(j))fail(limitReason);
      if(created.length+items.length>j.limit)fail('本组累计创建的协作对话不能超过本组调用上限，请复用已有对话。');
    }
    check();
    creating.add(actor);creating.add(j);
    try{
      const {peers,failed}=await createPeers(key,items,j.id,()=>{
        check();
        // Keep a stable group for the relay's idempotent launch receipts.
        if(!current){
          include(j,[key],contacts(key,[key]));
          current=j;update(j);
          if(finished(j))fail('协作记录保存失败，请检查工作台存储。');
        }
      });
      check();
      if(!peers.length)fail(failed[0].reason);
      const ids=peers.map(p=>p.id);
      if(ids.some(id=>owners.has(id)))fail('新对话已加入其他协作组，未更改原来的连接。');
      for(const {id,provider,title} of peers)if(provider==='codex')
        (j.managedPeers??={})[id]={createdBy:key,createdFor:j.id,title};
      include(j,ids,j.auto?contacts(key,[key,...ids]):undefined);
      delete j.undo;
      update(j);
      if(finished(j))fail('对话已创建，但协作记录保存失败，请检查工作台存储。');
      return {peers:peers.map(({id,provider,model})=>({name:j.labels[id],alias:j.aliases[id],provider,model})),
        failed:failed.length?failed:undefined,availableCalls:available(j)};
    }finally{creating.delete(actor);creating.delete(j)}
  }
  function direct(key,{to,task,retryKey},candidates){
    const targets=Array.isArray(to)?to:[to];
    if(!candidates?.includes(key)||targets.some(k=>!candidates.includes(k)))fail('没有向该对话发送消息的权限。');
    const {j,commit}=prepare(contacts(key,candidates),key,targets);
    if(j.paused)fail(pausedReason);
    if(targets.some(k=>!endpoint(k).conversation))question(task);
    else if(typeof task!=='string'||!task.trim()||task.length>64000)fail('请输入消息，最长 64000 个字。',400);
    commit();
    const batch=shortId();
    for(const target of targets)send(j,key,target,redact(task),undefined,
      {direct:true,prompt:task,batch,batchSize:targets.length,retryKey},true);
    update(j);
    return {...summary(j),sent:batch};
  }
  async function tool(key,name,args={},candidates,discovery){
    const current=owners.get(key);
    // Only the two read tools see the reverse relationship. Sending and
    // sharing always use the original allow-list, including during a call.
    const reading=name==='mio_state'||name==='mio_peers';
    const incoming=reading&&current?.mode==='team'&&current.rows.findLast(r=>r.to===key&&r.from&&!r.direct&&!r.wakeFor&&
      (r.submittedAt||r.acceptedAt)&&!r.finished);
    const assignedBy=incoming&&owners.get(incoming.from)===current&&same(current,incoming.from)?incoming.from:undefined;
    const sources=reading?[discovery?.invitedBy,discovery?.createdBy,assignedBy].filter(Boolean):[];
    const scope=contacts(key,candidates,sources);
    let j=current||scope;
    // A new caller has no single budget when its contacts already belong
    // to groups. Expose eligibility, never another group's usage or limit.
    function budget(){
      return !current&&scope.ids.some(k=>candidates.includes(k)&&owners.has(k))?
        {availableCalls:undefined,budgetHint:'委派额度取决于收件人。请用 mio_peers 查看各成员的 canDelegate。'}:
        {availableCalls:available(j)};
    }
    function membership(){
      const label=id=>scope.ids.includes(id)?scope.labels[id]:undefined;
      const relationship={invitedBy:label(discovery?.invitedBy),createdBy:label(discovery?.createdBy),assignedBy:label(assignedBy)};
      if(!scope.auto)return {...relationship,membershipHint:'已加入手动组，只能联系本组成员。'};
      const hints=[],unlisted={};
      if(current&&resumable(current).some(k=>current.managedPeers?.[k]?.createdBy===key||
        current.rows.some(row=>row.from===key&&row.to===k)))
        hints.push('之前协作的 Codex 已断开。用户可在「成员」里点原成员，再点「接回」。无需新建对话。');
      for(const id of discovery?.unlisted||[]){
        if(!sources.includes(id))unlisted[type(id)]=(unlisted[type(id)]||0)+1;
      }
      if(Object.keys(unlisted).length)
        hints.push('同项目还有未授权的对话。请用户打开「项目成员」→「添加成员」，选择目标对话并确认，再查 mio_peers。');
      if(candidates.some(k=>!scope.ids.includes(k)))
        hints.push('部分项目成员正在其他组中，暂时无法联系。');
      if(Object.keys(unlisted).length)relationship.unlisted=unlisted;
      if(hints.length)relationship.membershipHint=hints.join('');
      return relationship;
    }
    if(name==='mio_state'){
      const ids=scope.ids.filter(k=>!offline(scope,k));
      return {...flows.state({...scope,ids},key),...budget(),...membership()};
    }
    if(name==='mio_peers'){
      const position=id=>{
        const value=clients.get(id)?.position;
        return value?redact(oneLine(value)):undefined;
      };
      // A CLI has started coordinating. Passive PTY redraws do not count.
      delete j.undo;
      const replies=directHistory(key).filter(({row:r})=>r.finished&&r.text);
      const recentDirect=replies.slice(0,4).map(({j:source,row:r})=>({
        id:r.id,to:source.labels[r.to],task:r.task.slice(0,72),preview:r.text.slice(0,96),at:r.at}));
      const peers=await Promise.all(scope.ids.filter(k=>k!==key&&!offline(scope,k)).map(async k=>{
        const v=clients.get(k);
        const waitingForYou=createsCycle(j,key,k);
        if(scope.auto&&!candidates.includes(k)){
          return {name:scope.labels[k],alias:scope.aliases[k],agent:names[type(k)],waitingForYou,
            canDelegate:false,delegationReason:waitingForYou?'直接作答即可，结果会自动送回。':'可识别协作来源，未获准反向派单。'};
        }
        const selected=selection(key,[k]);
        const delegationReason=selected.blocked||(waitingForYou?'对方正在等待你的结果，请直接作答。':
          available(selected.j||j)?undefined:limitReason);
        const writer=endpoint(k),s=await screen(writer,type(k));
        const ready=availability(k,writer,s);
        const owner=binding(k,v).owner;
        const direct=replies.find(({j:source,row:r})=>source.bindings[r.to].owner===owner)?.row;
        const known=j.bindings[k]?.owner===owner;
        let last=known&&j.rows.findLast(r=>r.to===k&&!r.direct&&r.finished&&r.text&&(r.from===key||j.channels.get(r.channel)?.members.includes(key)));
        if(direct&&(!last||direct.at>=last.at))last=direct;
        const exchange=known&&j.rows.findLast(r=>(r.from===key&&r.to===k)||(r.from===k&&r.to===key));
        return {name:scope.labels[k],alias:scope.aliases[k],position:position(k),
          role:j.plan?.roles[k]||(v.description?redact(oneLine(v.description)):undefined),
          agent:names[type(k)],model:j.models[k]||s.model,canInitiate:!!writer.teamReady,
          ...(!j.auto&&{host:k.split(':')[1],project:basename(v.cwd||''),source:type(k)==='codex'?v.source||'auto':undefined}),
          state:pending(j).find(r=>r.to===k)?.state||ready.state,reason:ready.reason||undefined,
          lastResult:last?{id:last.id,task:last.task.slice(0,72),...(last.direct&&{direct:true,preview:last.text.slice(0,96)})}:undefined,
          lastExchange:exchange?{id:exchange.id,direction:exchange.from===key?'outgoing':'incoming',state:exchange.state}:undefined,
          waitingForYou,canDelegate:!delegationReason,delegationReason};
      }));
      if(owners.get(key)!==current||offline(scope,key))fail('连接已变化，请重新查看联系人。');
      return {you:scope.labels[key],alias:scope.aliases[key],position:position(key),role:j.plan?.roles[key],preference:j.preference||undefined,
        recentDirect:recentDirect.length?recentDirect:undefined,
        peers:peers.filter(p=>scope.ids.some(k=>scope.labels[k]===p.name&&clients.has(k))),paused:j.paused,...budget(),...membership()};
    }
    if(name==='mio_wait'){
      const ticket=args?.ticket;
      if(j.tickets.get(ticket)?.key!==key)fail('本窗口没有这张回执。');
      return collect(j,ticket,false);
    }
    if(name==='mio_find'){
      const item=find(j,key,args);
      if(args.id){
        const row=j.rows.find(r=>r.id===args.id&&!r.direct&&r.from===key&&r.finished);
        // Reading by id also acknowledges a failure. Give its requester the
        // same receipt as mio_wait before retiring an automatic follow-up.
        if(row?.state==='failed')Object.assign(item,{reason:row.reason,issueCode:row.issueCode,
          received:!!row.acceptedAt,submitted:!!row.submittedAt});
        if(row&&!row.returned&&!(row.parentNo&&returning(j,row))){collectResult(j,row);update(j)}
        if(row?.returned&&row.state==='done'&&row.replyFiles&&canDeliver(j,row))item.files=row.replyFiles;
      }
      return item;
    }
    if(j.paused)fail(pausedReason);
    if(name==='mio_create')return create(key,args,current);
    const resolve=label=>scope.ids.find(k=>scope.labels[k]===label);
    if(name==='mio_share'){
      let attachments;
      if(args.channel===undefined){
        const targets=Array.isArray(args.to)?args.to.map(resolve):[];
        const prepared=prepare(scope,key,targets);
        question(args.text);
        if(question(args.title).length>80)fail('请将话题标题缩短至 80 字。',400);
        j=prepared.j;
        attachments=resolveFiles(j,key,targets,args.files);
        prepared.commit();
        args={...args,to:targets.map(k=>j.labels[k])};
      }else{
        const {members}=channelFor(j,key,args.channel);
        if(j.auto&&members.some(k=>!scope.ids.includes(k)))fail('话题成员已超出联系范围。');
        attachments=resolveFiles(j,key,members,args.files);
      }
      const result=share(j,key,args,requireOnline);
      if(attachments){
        // A topic post is already delivered to its fixed audience. This is
        // not evidence that anyone opened or read a file.
        const room=j.channels.get(result.channel),post=room.posts.at(-1);
        post.attachments=attachments;
        for(const target of room.members)if(target!==key)
          ledger.handoff({actor:key,target,files:attachments,act:'delivered',at:post.at,
            source:'team:'+j.id+':post:'+post.id+':'+j.labels[target]});
      }
      update(j);
      return result;
    }
    if(name!=='mio_ask')fail('不支持该工具。',400);
    if(args.files!==undefined)fail('请把 files 放在对应收件人的 requests 项内。',400);
    if(args.channel!==undefined&&args.shared!==undefined)fail('已有话题请直接传 channel。',400);
    const list=args.requests;
    if(!Array.isArray(list)||!list.length||list.length>=scope.ids.length)fail('请为每位接收者提供 mio_peers 中的名称和一项任务，每人限一项。',400);
    const targets=list.map(item=>resolve(item?.to));
    const prepared=prepare(scope,key,targets);
    j=prepared.j;
    let room=args.channel===undefined?null:channelFor(j,key,args.channel);
    if(room)requireOnline(j,room.members);
    if(j.auto&&room?.members.some(k=>!scope.ids.includes(k)))fail('话题成员已超出联系范围。');
    const shared=args.shared===undefined?'':question(args.shared);
    if(shared){
      // Reuse the scoped note on a retry. Only the explicitly addressed
      // peers may read this round's common context and answers.
      const peers=new Set(list.map(item=>item?.to));
      room=[...j.channels.values()].find(c=>c.posts[0].from===key&&c.members.length===peers.size+1&&
        c.members.slice(1).every(k=>peers.has(j.labels[k]))&&c.posts[0].text===shared);
    }
    // A pending private inbox is not the task being processed by this
    // terminal. Only its authenticated read can make it a parent.
    const active=j.rows.findLast(r=>r.to===key&&r.control&&(r.acceptedAt||!r.mail&&r.submittedAt)&&!r.finished);
    const parent=active?.wakeFor&&active.parentNo?parentOf(j,active):active;
    const requests=list.map((item,i)=>{
      const to=targets[i];
      const task=taskText(item?.task);
      if(room&&!room.members.includes(to))fail('只能向该话题的成员发送任务。');
      const attachments=resolveFiles(j,key,[to],item.files);
      const fileSet=fileKey(attachments);
      // A caller can retry only the slow half of a parallel request. Match
      // the individual delivery, within this sender and this topic only.
      // A top-level wake continues the caller's unfinished batch. Its
      // generated turn number must not make a duplicate look like new work.
      const prior=(!shared||room)&&j.rows.findLast(r=>!r.direct&&r.from===key&&r.to===to&&
        (r.parentNo===parent?.no||parent?.wakeFor&&!parent.parentNo&&!r.parentNo)&&
        r.channel===room?.id&&r.task===task&&fileKey(r.attachments)===fileSet);
      let repeat=item.repeatOf;
      if(repeat!==undefined&&(!prior||repeat!==prior.id&&repeat!==prior.repeatOf))
        fail('请用 mio_find 核对上次同一任务的记录 ID。',400);
      if(repeat!==undefined&&unconfirmed(prior))fail('上次消息的送达情况待核对，请勿重复发送。');
      // Nothing was delivered, so asking again is a new attempt. A second
      // failure in a row is returned instead, or a loop could retry for free.
      const again=prior&&repeatable(prior)&&!(prior.repeatOf&&Date.now()-prior.at<60000);
      if(again)repeat=prior.id;
      else if(prior&&(!prior.finished||repeat===prior.repeatOf&&repeat!==undefined||
        repeat===undefined&&(unconfirmed(prior)||prior.recovery||prior.recovered&&!prior.returned||Date.now()-prior.at<60000)))return {prior};
      if(createsCycle(j,key,to))fail('对方正在等待你的结果，请直接作答，避免相互等待。');
      const summary=typeof item.summary==='string'?redact(oneLine(item.summary)).slice(0,64):undefined;
      return {to,task,repeat,summary,attachments,replaced:again&&prior};
    });
    const count=requests.filter(r=>!r.prior).length;
    if(!count){
      for(const [ticket,t] of j.tickets){
        if(t.key===key&&t.rows.length===requests.length&&requests.every(r=>t.rows.includes(r.prior)))
          return collect(j,ticket,!!args.background);
      }
    }
    if(count>available(j))fail(limitReason);
    prepared.commit();
    if(shared&&!room){
      const note=share(j,key,{to:targets.map(k=>j.labels[k]),title:shared.slice(0,40),text:shared},requireOnline);
      room=j.channels.get(note.channel);
    }
    const ticket=shortId();
    const rows=requests.map(({prior,to,task,repeat,summary,attachments,replaced})=>{
      if(prior)return prior;
      // The new attempt owns the outcome. Never wake the caller for the old one.
      if(replaced)collectResult(j,replaced);
      const row=send(j,key,to,task,room?.id,{repeatOf:repeat,batch:ticket,batchSize:count,summary,attachments,
        parentNo:parent?.no,rootNo:parent?.rootNo},true);
      charge(j,row);
      return row;
    });
    j.tickets.set(ticket,{key,rows});
    update(j);
    return collect(j,ticket,!!args.background);
  }
  return {tool,direct,helper,createdPeer};
};
