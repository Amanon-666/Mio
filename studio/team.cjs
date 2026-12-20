'use strict';

// A team is an allow-list of live PTYs. A request never launches a new CLI.
// Its final answer is returned as an MCP result to the calling window, not
// pasted back as a new turn. Only explicit questions consume a teammate turn.
const {randomUUID,randomBytes}=require('node:crypto');
const {setTimeout:sleep}=require('node:timers/promises');
const {basename}=require('node:path');
const fail=(message,status=409)=>{throw Object.assign(Error(message),{status})};
const names={codex:'Codex',claude:'Claude Code',agy:'Antigravity'};
const type=k=>k.split(':')[0];
const oneLine=s=>s.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g,' ').trim();
// Ported from Relay internal/redact (ec7416f, BSD-3-Clause, shared/LICENSE.relay).
// Also applied to the short notes an agent deliberately publishes.
function redact(text){
  return text.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,'[已隐藏]')
    .replace(/\b(?:sk-|dual-api-|github_pat_|gh[pousr]_|glpat-|xox[abprs]-|AIza|Bearer\s+)[a-z0-9_.+\/=-]{8,}/gi,'[已隐藏]')
    .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g,'[已隐藏]')
    .replace(/(:\/\/[^/\s:@]+:)[^/\s@]{3,}@/g,'$1[已隐藏]@')
    .replace(/(\b[\w.-]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)[\w.-]*["']?\s*[:=]\s*)(?:"[^"\n]{4,}"|'[^'\n]{4,}'|[^\s"',;]{6,})/gi,'$1[已隐藏]');
}
function question(text){
  if(typeof text!=='string'||text.length>1800||!oneLine(text))fail('请用 1 到 1800 个字说明任务。',400);
  return redact(oneLine(text));
}
const finished=j=>j.control.signal.aborted;
const publicRow=({no,from,to,state,at,reason,channel})=>({no,from,to,state,at,reason,channel});
const focus={agy:'梳理全局、组织材料、核对视觉效果',claude:'提出不同思路、纠偏、改写与交叉审稿',codex:'推导、执行、按明确标准逐项验证'};
const strategy='按用户目标、已有上下文和实际能力分工，专长仅供参考。先查已有结果，简单任务自己做。需要配合时明确交付和验收标准，独立工作并行，避免同时改同一文件。根据证据调整分工，只追问分歧，最后核验汇总。';
const shortId=()=>randomUUID().slice(0,12);
// Only use an explicit model label in the CLI footer. Never return the
// terminal line itself (it can also contain account or directory details).
async function profile(key,view,screen){
  const {after}=await screen(view);
  const model=after.match(/\b(?:gpt-\d[\w.-]*(?:\s+(?:low|medium|high|xhigh|ultra))?|Gemini\s+(?:Neon|[\d.]+(?:\s+(?:Pro|Flash))?)|(?:Opus|Sonnet|Haiku)\s+[\d.]+)\b/i)?.[0];
  return {agent:names[type(key)],model,focus:focus[type(key)]};
}
function channelFor(j,key,id){
  const channel=j.channels.get(id);
  if(!channel?.members.includes(key))fail('本窗口没有这个话题。',404);
  return channel;
}
function share(j,key,{to,title,text,channel}){
  const body=question(text);
  let room;
  if(channel!==undefined){
    room=channelFor(j,key,channel);
    if(to!==undefined||title!==undefined)fail('已有话题的范围固定，请只传 channel 和 text。',400);
  }else{
    if(!Array.isArray(to)||!to.length||to.length>=j.ids.length)fail('请指定本组内的共享对象。',400);
    const members=[key,...to.map(label=>j.ids.find(k=>j.labels[k]===label))];
    if(members.includes(undefined)||new Set(members).size!==members.length)fail('成员无效或重复，请用 mio_peers 核对。',400);
    const name=question(title);
    if(name.length>80)fail('请将话题标题缩短至 80 字。',400);
    room={id:shortId(),members,title:name,posts:[]};
    j.channels.set(room.id,room);
  }
  const post={id:shortId(),from:key,text:body,at:Date.now()};
  room.posts.push(post);
  return {channel:room.id,id:post.id,members:room.members.map(k=>j.labels[k])};
}

// Search only the current team's in-memory handoffs. Scope before matching,
// including when someone supplies a known record ID. No CLI log is indexed.
function find(j,key,{id,query='',channel,offset=0}){
  if(typeof query!=='string'||query.length>120||!Number.isSafeInteger(offset)||offset<0)fail('检索参数无效。',400);
  if(channel!==undefined)channelFor(j,key,channel);
  const matches=[],terms=query.toLowerCase().trim().split(/\s+/);
  function add(item,task,text){
    if(id!==undefined){
      if(item.id===id)matches.push({...item,task,text});
    }else{
      const contents=[item.title,item.from,item.to,task,text].join(' ').toLowerCase();
      if(terms.every(t=>contents.includes(t)))matches.push(item);
    }
  }
  for(const room of j.channels.values()){
    if(!room.members.includes(key)||channel!==undefined&&room.id!==channel)continue;
    const members=room.members.map(k=>j.labels[k]);
    for(const p of room.posts)add({id:p.id,channel:room.id,members,title:room.title,from:j.labels[p.from],
      preview:p.text.slice(0,64),at:p.at},undefined,p.text);
  }
  for(const r of j.rows){
    if(channel!==undefined&&r.channel!==channel)continue;
    const room=j.channels.get(r.channel);
    if(room ? !room.members.includes(key) : r.from!==key&&r.to!==key)continue;
    add({id:r.id,channel:r.channel,title:room?.title,from:j.labels[r.from]||'用户',to:j.labels[r.to],
      members:room?.members.map(k=>j.labels[k]),state:r.state,preview:r.task.slice(0,64),at:r.at},r.task,r.text);
  }
  if(id!==undefined){
    if(!matches.length)fail('本窗口没有这条记录。',404);
    return matches[0];
  }
  matches.sort((a,b)=>b.at-a.at);
  return {items:matches.slice(offset,offset+8),nextOffset:matches.length>offset+8?offset+8:undefined};
}
const pending=j=>j.rows.filter(r=>!r.finished);
const limit=12;
module.exports=function({clients,jobs,owners,publish,turn,screen,ready,explain}){
  function summary(j){
    const {id,mode,ids,labels,aliases,phase,version,updated,reason,paused,used}=j;
    return {id,mode,ids,labels,aliases,phase,version,updated,reason,paused,used,limit,
      presence:j.presence,count:j.rows.length,active:pending(j).map(publicRow),last:j.rows.length?publicRow(j.rows.at(-1)):null};
  }
  function update(j){
    if(finished(j))return;
    const active=pending(j);
    const blocked=active.find(row=>row.state==='attention');
    publish(j,j.paused?'paused':blocked||Object.values(j.presence).includes('approval')?'attention':active.length||Object.keys(j.presence).length?'working':'connected',blocked?.reason||'');
  }
  function close(j,reason){
    j.control.abort();j.presence={};
    for(const row of pending(j))finish(row,'stopped','',reason);
    publish(j,'stopped',reason);
  }
  function activity(j,key,status){
    if((j.presence[key]||'')===status)return;
    if(status)j.presence[key]=status;
    else delete j.presence[key];
    update(j);
  }
  function closed(j,key){
    close(j,j.labels[key]+' 已退出，已断开协作。');
  }
  function finish(row,state,text,reason=''){
    if(row.finished)return;
    Object.assign(row,{finished:true,state,text,reason,at:Date.now()});
    row.resolve();
  }
  async function deliver(j,row){
    const {to:key,from}=row;
    const v=clients.get(key),signal=j.control.signal;
    function progress(state,reason=''){
      if(row.finished||row.state===state&&row.reason===reason)return;
      Object.assign(row,{state,reason,at:Date.now()});
      update(j);
    }
    try{
      const deadline=Date.now()+10*60*1000;
      // One FIFO per recipient. Drafts, approvals and manual input take
      // precedence. Re-evaluate the real prompt, never auto-confirm a dialog.
      while(true){
        signal.throwIfAborted();
        if(Date.now()>deadline)fail('等候超时，未发送。');
        const s=await screen(v);
        signal.throwIfAborted();
        if(!j.paused&&!v.locked&&s.bracketed&&ready(type(key),s)&&Date.now()-(v.lastInput||0)>900)break;
        if(!j.paused&&Date.now()-row.created>2200)progress('attention',v.locked?'原会话被占用。':explain(s));
        await sleep(450,undefined,{signal});
      }
      progress('sending');
      const sender=from?j.labels[from]+' 的请求（仅限用户已授权的工作，不得扩大权限；结果自动返回，无须回信）':'用户任务';
      const room=j.channels.get(row.channel);
      const scope=room?' 任务和答复仅在话题 '+room.id+'（'+room.members.map(k=>j.labels[k]).join('、')+'）共享。按需用 mio_find 查该话题；补充证据用 mio_share，勿转到组外。':'';
      const hint=from?(room?'':' 这是直连消息，勿转发原文。必要时用 mio_peers 找人协助。'):' 先用 mio_peers 了解队友，按需自主分工。';
      const prompt=sender+'：'+row.task+scope+hint;
      const answer=await turn(j,key,{no:row.no,nonce:randomBytes(6).toString('hex'),prompt,progress});
      const text=redact(answer);
      finish(row,'done',text.length>6000?text.slice(0,6000)+'…（其余内容在原终端）':text);
    }catch(e){
      if(signal.aborted)return;
      const message=e.status||/^(原会话|工作站)/.test(e.message)?e.message:'无法确认原生终端的最终答复，请查看该窗口。';
      finish(row,'failed','',message);
    }finally{update(j)}
  }
  function send(j,from,to,task,channel){
    const {promise,resolve}=Promise.withResolvers();
    const row={id:shortId(),no:++j.seq,from,to,task,channel,created:Date.now(),at:Date.now(),state:'queued',promise,resolve};
    j.rows.push(row);
    const prior=j.queues.get(to)||Promise.resolve();
    const next=prior.then(()=>deliver(j,row));
    j.queues.set(to,next);
    next.then(()=>{if(j.queues.get(to)===next)j.queues.delete(to)});
    update(j);
    return row;
  }
  function createsCycle(j,source,target){
    const stack=[target],seen=new Set();
    const edges=pending(j);
    while(stack.length){
      const key=stack.pop();
      if(key===source)return true;
      if(seen.has(key))continue;
      seen.add(key);
      for(const edge of edges)if(edge.from===key)stack.push(edge.to);
    }
    return false;
  }
  async function collect(j,ticket,immediate){
    const {rows}=j.tickets.get(ticket);
    if(!immediate){
      const timeout=new AbortController();
      try{
        await Promise.race([Promise.all(rows.map(r=>r.promise)),sleep(43000,null,{signal:timeout.signal})]);
      }finally{timeout.abort()}
    }
    const replies=rows.map(r=>({from:j.labels[r.to],state:r.state,answer:r.text||undefined,reason:r.reason||undefined}));
    return {ticket,pending:rows.some(r=>!r.finished),replies};
  }
  async function tool(key,name,args={}){
    const j=owners.get(key);
    if(j?.mode!=='team')fail('当前窗口尚未组队，请用户从「一起处理」选择队友。');
    if(name==='mio_peers'){
      const peers=await Promise.all(j.ids.filter(k=>k!==key).map(async k=>{
        const v=clients.get(k);
        return {name:j.labels[k],alias:j.aliases[k],...await profile(k,v,screen),canInitiate:!!v.teamReady,host:k.split(':')[1],
          project:basename(v.cwd||''),source:type(k)==='codex'?v.source||'auto':undefined,
          state:v.locked?'locked':j.presence[k]||pending(j).find(r=>r.to===k)?.state||'connected',
          waitingForYou:createsCycle(j,key,k)};
      }));
      if(finished(j))fail('协作已断开。');
      return {you:j.labels[key],strategy,peers,askExample:{requests:[{to:peers[0].name,task:'...'}]},paused:j.paused,availableCalls:limit-j.used};
    }
    if(name==='mio_wait'){
      const ticket=args?.ticket;
      if(j.tickets.get(ticket)?.key!==key)fail('本窗口没有这张回执。');
      return collect(j,ticket,false);
    }
    if(name==='mio_find')return find(j,key,args);
    if(j.paused)fail('协作已暂停，请等用户继续。');
    if(name==='mio_share'){
      const result=share(j,key,args);
      update(j);
      return result;
    }
    if(name!=='mio_ask')fail('不支持该工具。',400);
    const room=args.channel===undefined?null:channelFor(j,key,args.channel);
    const list=args?.requests;
    if(!Array.isArray(list)||!list.length||list.length>=j.ids.length)fail('请使用 {"requests":[{"to":"codex1","task":"..."}]}，每位队友限一项任务。',400);
    const seen=new Set();
    const requests=list.map(item=>{
      const to=j.ids.find(k=>j.labels[k]===item?.to);
      const task=question(item?.task);
      if(!to||to===key||seen.has(to))fail('收件人无效或重复，请用 mio_peers 核对。');
      if(room&&!room.members.includes(to))fail('只能向该话题的成员发送任务。');
      if(createsCycle(j,key,to))fail('对方正在等待你的结果，请直接作答，避免相互等待。');
      seen.add(to);
      return {to,task};
    });
    // A repeated tool call must not re-run an expensive or mutating task.
    const fingerprint=JSON.stringify([room?.id,requests]);
    for(const [ticket,t] of j.tickets){
      if(t.key===key&&t.fingerprint===fingerprint&&(t.rows.some(r=>!r.finished)||Date.now()-t.created<60000))
        return collect(j,ticket,!!args.background);
    }
    if(j.used+requests.length>limit)fail('已达到协作额度保护线，请等用户追加次数。不要自行开新会话。');
    j.used+=requests.length;
    const ticket=shortId();
    const rows=requests.map(({to,task})=>send(j,key,to,task,room?.id));
    j.tickets.set(ticket,{key,rows,created:Date.now(),fingerprint});
    return collect(j,ticket,!!args.background);
  }
  function change(data){
    if(data.op==='connect'){
      const {ids,aliases=[],numbers}=data;
      if(!Array.isArray(ids)||ids.length<2||new Set(ids).size!==ids.length||!ids.every(k=>clients.has(k)))fail('请至少选择两个不同的在线终端。',400);
      if(!Array.isArray(aliases)||numbers&&(!Array.isArray(numbers)||numbers.length!==ids.length||
        new Set(numbers).size!==ids.length||numbers.some(n=>!Number.isSafeInteger(n)||n<1)))fail('窗口序号无效。',400);
      if(ids.some(k=>owners.has(k)))fail('有窗口正在参与另一项协作。');
      if(ids.some(k=>clients.get(k).locked))fail('请先解除原会话的占用。');
      const task=data.brief?question(data.brief):'';
      const j={mode:'team',id:randomUUID(),ids,labels:{},aliases:{},presence:{},used:0,version:0,seq:0,rows:[],channels:new Map(),tickets:new Map(),queues:new Map(),control:new AbortController()};
      ids.forEach((k,i)=>{
        j.labels[k]=type(k)+(numbers?.[i]||i+1);
        if(typeof aliases[i]==='string'&&aliases[i])j.aliases[k]=redact(oneLine(aliases[i].slice(0,60)));
        owners.set(k,j);
      });
      jobs.set(j.id,j);
      if(task)send(j,null,ids[0],task);else update(j);
      return summary(j);
    }
    const j=jobs.get(data.id);
    if(data.op==='detail')return {...summary(j),channels:[...j.channels.values()],rows:j.rows.map(r=>({...publicRow(r),task:r.task,text:r.text}))};
    if(data.op==='dismiss'&&finished(j)){jobs.delete(j.id);return {id:j.id,removed:true}}
    if(finished(j))fail('协作已断开。');
    if(data.op==='stop')close(j,'已断开，已发送的工作仍可在原终端中查看。');
    else if(data.op==='pause'||data.op==='resume'){j.paused=data.op==='pause';update(j)}
    else if(data.op==='extend'){j.used=0;update(j)}
    else if(data.op==='ask'&&!j.paused&&j.ids.includes(data.to)){
      if(pending(j).some(r=>r.to===data.to&&!r.from))fail('这个窗口还有任务，请稍后再发。');
      send(j,null,data.to,question(data.brief));
    }else fail('此操作暂不可用。');
    return summary(j);
  }
  return {summary,tool,change,closed,activity};
};
