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
// Only the requested question and final reply ever leave a window.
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
const publicRow=({no,from,to,state,at,reason})=>({no,from,to,state,at,reason});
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
      const others=j.ids.filter(k=>k!==key&&k!==from).map(k=>j.labels[k]).join('、');
      const hint=others?' 需要协助时用 mio_ask 请教 '+others+'，可以并行。':'';
      const prompt=sender+'：'+row.task+hint;
      const answer=await turn(j,key,{no:row.no,nonce:randomBytes(6).toString('hex'),prompt,progress});
      const text=redact(answer);
      finish(row,'done',text.length>6000?text.slice(0,6000)+'…（其余内容在原终端）':text);
    }catch(e){
      if(signal.aborted)return;
      const message=e.status||/^(原会话|工作站)/.test(e.message)?e.message:'无法确认原生终端的最终答复，请查看该窗口。';
      finish(row,'failed','',message);
    }finally{update(j)}
  }
  function send(j,from,to,task){
    const {promise,resolve}=Promise.withResolvers();
    const row={no:++j.seq,from,to,task,created:Date.now(),at:Date.now(),state:'queued',promise,resolve};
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
  async function tool(key,name,args){
    const j=owners.get(key);
    if(j?.mode!=='team')fail('当前窗口尚未组队，请用户从「一起处理」选择队友。');
    if(name==='mio_peers'){
      return {you:j.labels[key],askExample:{requests:[{to:j.labels[j.ids.find(k=>k!==key)],task:'...'}]},paused:j.paused,availableCalls:limit-j.used,
        peers:j.ids.filter(k=>k!==key).map(k=>{
          const v=clients.get(k);
          return {name:j.labels[k],alias:j.aliases[k],agent:names[type(k)],host:k.split(':')[1],
            project:basename(v.cwd||''),source:type(k)==='codex'?v.source||'auto':undefined,
            state:v.locked?'locked':j.presence[k]||pending(j).find(r=>r.to===k)?.state||'connected',
            waitingForYou:createsCycle(j,key,k)};
        })};
    }
    if(name==='mio_wait'){
      const ticket=args?.ticket;
      if(j.tickets.get(ticket)?.key!==key)fail('本窗口没有这张回执。');
      return collect(j,ticket,false);
    }
    if(name!=='mio_ask')fail('不支持该工具。',400);
    if(j.paused)fail('协作已暂停，请等用户继续。');
    const list=args?.requests;
    if(!Array.isArray(list)||!list.length||list.length>=j.ids.length)fail('请使用 {"requests":[{"to":"codex1","task":"..."}]}，每位队友限一项任务。',400);
    const seen=new Set();
    const requests=list.map(item=>{
      const to=j.ids.find(k=>j.labels[k]===item?.to);
      const task=question(item?.task);
      if(!to||to===key||seen.has(to))fail('收件人无效或重复，请用 mio_peers 核对。');
      if(createsCycle(j,key,to))fail('对方正在等待你的结果，请直接作答，避免相互等待。');
      seen.add(to);
      return {to,task};
    });
    // A repeated tool call must not re-run an expensive or mutating task.
    const fingerprint=JSON.stringify(requests);
    for(const [ticket,t] of j.tickets){
      if(t.key===key&&t.fingerprint===fingerprint&&(t.rows.some(r=>!r.finished)||Date.now()-t.created<60000))
        return collect(j,ticket,!!args.background);
    }
    if(j.used+requests.length>limit)fail('已达到协作额度保护线，请等用户追加次数。不要自行开新会话。');
    j.used+=requests.length;
    const ticket=randomUUID().slice(0,12);
    const rows=requests.map(({to,task})=>send(j,key,to,task));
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
      const j={mode:'team',id:randomUUID(),ids,labels:{},aliases:{},presence:{},used:0,version:0,seq:0,rows:[],tickets:new Map(),queues:new Map(),control:new AbortController()};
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
    if(data.op==='detail')return {...summary(j),rows:j.rows.map(r=>({...publicRow(r),task:r.task,text:r.text}))};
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
