'use strict';

// Local paths and text are available only in a scoped record. Keep the
// board's shared projection explicit, including for restored data.
const fields=[
  'no','parentNo','rootNo','from','to','direct','model',
  'state','created','at','reason','hold','issueCode','failure','channel','submittedAt',
  'acceptedAt','returnedAt','wakeFor','broadcast','batch','batchSize','flowId',
  'pass','parents','wasBlocked','recovery','mail'
];
function publicRow(row){
  const view={};
  for(const name of fields)view[name]=row[name];
  return view;
}
const publicPost=({id,from,text,at})=>({id,from,text,at});

// Keep the complete redacted reply in the ledger. The amount included
// automatically in a tool response is a separate context budget.
function excerpt(text,start,limit){
  const end=start+limit;
  return text.slice(start,/[\uD800-\uDBFF]/.test(text[end-1])?end-1:end);
}

// The same identity and scope rules apply when an agent searches a
// handoff and when its owner browses the timeline. Reads never dispatch.
function create({clients,jobs,binding,same,channelFor,retryableTask,retryableReturn,oneLine,fail}){
  function ledgers(key){
    const v=clients.get(key);
    if(!v||v.isLive&&!v.isLive())fail('这段对话当前不可用。',404);
    const {project,owner}=binding(key,v),result=[];
    for(const j of jobs.values()){
      if(j.mode!=='team'||j.bindings[key]&&j.bindings[key].owner!==owner)continue;
      // A verified native thread can reappear under a different runtime key,
      // including in a group it has since rejoined.
      const self=new Set(j.originalIds.filter(k=>j.bindings[k]?.owner===owner));
      if(self.size)result.push({j,self,project});
    }
    return result;
  }
  function directHistory(key){
    const result=[];
    for(const {j,self,project} of ledgers(key))for(const row of j.rows)
      if(row.direct&&self.has(row.from)&&j.bindings[row.to]?.project===project)result.push({j,row});
    return result.sort((a,b)=>b.row.at-a.row.at||b.row.no-a.row.no);
  }

  // Scope before matching, including when someone supplies a known record ID.
  // Outside the current team only the caller's own direct replies are indexed.
  function find(j,key,{id,query='',channel,offset=0}){
    if(typeof query!=='string'||query.length>120||!Number.isSafeInteger(offset)||offset<0)fail('检索参数无效。',400);
    if(channel!==undefined)channelFor(j,key,channel);
    const matches=[],terms=query.toLowerCase().trim().split(/\s+/).filter(Boolean);
    function add(item,task,text,files){
      if(id!==undefined){
        if(item.id===id)matches.push({...item,task,text,...(files&&{files})});
      }else{
        if(terms.length){
          const contents=[item.title,item.from,item.to,task,text].join(' ').toLowerCase();
          if(!terms.every(t=>contents.includes(t)))return;
        }
        matches.push(files?{...item,fileCount:files.length}:item);
      }
    }
    for(const room of j.channels.values()){
      if(!room.members.includes(key)||channel!==undefined&&room.id!==channel)continue;
      const members=room.members.map(k=>j.labels[k]);
      for(const p of room.posts)add({id:p.id,channel:room.id,members,title:room.title,from:j.labels[p.from]||'用户',
        preview:p.text.slice(0,64),at:p.at},undefined,p.text,p.attachments);
    }
    // A terminal notification contains no task. Only its authenticated
    // inbox read releases the body and any direct upstream flow results.
    const delivered=r=>r.acceptedAt||!r.mail&&(r.submittedAt||r.state==='done');
    const inputs=new Set(j.rows.filter(r=>r.to===key&&r.flowId&&delivered(r)).flatMap(r=>r.sourceIds));
    for(const r of j.rows){
      if(channel!==undefined&&r.channel!==channel)continue;
      if(r.direct&&r.from===key||r.from!==key&&!delivered(r))continue;
      if(inputs.has(r.id)){
        add({id:r.id,from:j.labels[r.to],to:j.labels[key],state:r.state,preview:oneLine(r.text).slice(0,64),at:r.at},undefined,r.text);
        continue;
      }
      const room=j.channels.get(r.channel);
      if(room ? !room.members.includes(key) : r.from!==key&&r.to!==key)continue;
      add({id:r.id,channel:r.channel,title:room?.title,from:j.labels[r.from]||'用户',to:j.labels[r.to],
        members:room?.members.map(k=>j.labels[k]),state:r.state,preview:r.task.slice(0,64),at:r.at},r.task,r.text,
        r.to===key&&r.acceptedAt?r.attachments:undefined);
    }
    if(channel===undefined)for(const {j:source,row:r} of directHistory(key))
      add({id:r.id,direct:true,from:'用户',to:source.labels[r.to],state:r.state,
        preview:(r.text||r.task).slice(0,64),at:r.at},r.task,r.text);
    if(id!==undefined){
      if(!matches.length)fail('本窗口没有这条记录。',404);
      const item=matches[0];
      if(item.text&&(offset||item.text.length>16000)){
        item.totalChars=item.text.length;
        item.text=excerpt(item.text,offset,16000);
        if(offset+item.text.length<item.totalChars)item.nextOffset=offset+item.text.length;
      }
      return item;
    }
    matches.sort((a,b)=>b.at-a.at);
    return {items:matches.slice(offset,offset+8),nextOffset:matches.length>offset+8?offset+8:undefined};
  }

  function detailRow(j,r){
    return {...publicRow(r),id:r.id,repeatOf:r.repeatOf,summary:r.summary,task:r.task,text:r.text,
      clientRequestId:j.id+'.'+r.no,retryableReturn:retryableReturn(j,r),retryableTask:retryableTask(j,r)};
  }
  // Page complete requests, not individual replies. A caller sees the work
  // spawned by its request. A recipient sees just its own branch, never the
  // other recipients of a private batch. Topic membership is independent.
  function trail({key,before,limit=8,group,no}){
    if(typeof key!=='string'||!Number.isInteger(limit)||limit<1||limit>20||
      before!==undefined&&(typeof before!=='string'||!/^\d{16}\.[a-f0-9-]{36}\.[a-f0-9-]{1,16}$/.test(before)))
      fail('往来查询参数无效。',400);
    const events=[];
    for(const {j,self,project} of ledgers(key)){
      if(group&&group!==j.id)continue;
      // A manual group can span machines. Only its recorded members may
      // appear across that boundary, and only in an exchange of our own or
      // a topic we joined. A parent number alone grants no cross-host access.
      const host=key.split(':')[1];
      const peers=new Set(j.auto?[]:j.originalIds.filter(k=>k.split(':')[1]!==host&&j.bindings[k]?.owner));
      // Direct @ mentions initiated by the user can span projects on the same host.
      for(const r of j.rows){
        if(!r.direct)continue;
        const other=self.has(r.from)?r.to:self.has(r.to)?r.from:null;
        if(other&&other.split(':')[1]===host&&j.bindings[other]?.owner)peers.add(other);
      }
      const allowed=k=>j.bindings[k]?.project===project||peers.has(k);
      const rooms=new Map([...j.channels].filter(([,c])=>c.members.some(k=>self.has(k))&&c.members.every(allowed)));
      const branches=new Map(),batches=new Map();
      function event(at,item){
        // Creation order stays stable while a slow reply changes state.
        const cursor=String(at).padStart(16,'0')+'.'+j.id+'.'+item;
        const entry={j,self,project,cursor,rows:[]};
        if(!before||cursor<before)events.push(entry);
        return entry;
      }
      for(const r of j.rows){
        if(!allowed(r.to)||r.from&&!allowed(r.from)||r.channel&&!rooms.has(r.channel))continue;
        const own=self.has(r.from)||self.has(r.to);
        let entry=branches.get(r.parentNo);
        if(!own&&!r.channel&&(!entry||peers.has(r.from)||peers.has(r.to)))continue;
        if(r.wakeFor){
          // One wake may settle multiple roots. Attach it once, and never
          // include an aggregate of private replies outside this view.
          if(!r.wakeFor.every(no=>branches.has(no)))continue;
          entry||=branches.get(r.wakeFor.at(-1));
        }
        const follow=own||!!entry;
        if(!entry){
          entry=batches.get(r.batch)||event(r.created||r.at,String(r.no).padStart(16,'0'));
          if(r.batch)batches.set(r.batch,entry);
        }
        entry.rows.push(r);
        if(follow)branches.set(r.no,entry);
      }
      for(const room of rooms.values())for(const post of room.posts)
        Object.assign(event(post.at,post.id),{room,post});
    }
    events.sort((a,b)=>a.cursor>b.cursor?-1:1);
    const groups=new Map();
    // A header opens one authorized exchange even if newer messages have
    // pushed it off the first page. Filter only after membership projection.
    const page=no?events.filter(e=>e.rows.some(r=>r.no===no&&r.to===key)):events.slice(0,limit);
    for(const {j,self,project,rows,room,post} of page){
      const {id,mode,version,phase,paused,auto,recovered}=j;
      if(!groups.has(id))groups.set(id,{id,mode,version,phase,paused,auto,recovered,ids:[],offline:[],labels:{},aliases:{},models:{},rows:[],channels:[]});
      const g=groups.get(id);
      function member(k){
        if(!k)return k;
        const name=self.has(k)?key:k;
        if(!g.labels[name]){
          g.ids.push(name);g.labels[name]=j.labels[k];
          if(name!==key&&!same(j,k))g.offline.push(name);
          if(j.aliases[k])g.aliases[name]=j.aliases[k];
          if(j.models[k])g.models[name]=j.models[k];
        }
        return name;
      }
      function topic(c){
        let value=g.channels.find(t=>t.id===c.id);
        if(!value){
          value={id:c.id,title:c.title,members:c.members.map(member),posts:[]};
          g.channels.push(value);
        }
        return value;
      }
      member(self.has(key)?key:self.values().next().value);
      if(room)topic(room).posts.unshift({...publicPost(post),from:member(post.from)});
      for(const r of rows){
        if(r.channel)topic(j.channels.get(r.channel));
        const item=detailRow(j,r);
        item.from=member(r.from);item.to=member(r.to);
        if(r.files&&key.split(':')[1]==='mac'&&j.bindings[r.to]?.project===project)item.files=r.files;
        if(r.parents)item.parents=r.parents.filter(k=>j.bindings[k]?.project===project).map(member);
        if(r.wakeFor)item.task='队友任务完成';
        g.rows.push(item);
      }
    }
    for(const g of groups.values()){
      g.rows.sort((a,b)=>a.no-b.no);
      // Someone outside this view stays outside it.
      for(const r of g.rows)if(r.files)r.files={...r.files,shared:r.files.shared||!!r.files.alongside.length,
        alongside:r.files.alongside.filter(k=>g.ids.includes(k))};
    }
    return {key,groups:[...groups.values()],nextBefore:!no&&events.length>limit?events[limit-1].cursor:undefined};
  }
  return {directHistory,find,detailRow,trail};
}

module.exports={create,publicRow,publicPost,excerpt};
