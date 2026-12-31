// What has been written but not sent. Text stays with its tab in
// sessionStorage, attached files in IndexedDB. Quitting the Mac app ends the
// tab, so its windows also leave a copy for the next launch to pick up.
window.MioDrafts=(()=>{
  const app=!!window.webkit?.messageHandlers?.mioNavigation;
  const child=document.documentElement.hasAttribute('data-mio-child');
  const copy='mio.unsent.',codex='mio.codex.reload-drafts',receipts='mio.input-receipts.v1',held='mio.files.',month=30*864e5;
  const ours=/^mio\.(?:draft|fresh|request|direct|taken|next|files|reply|paths|recipients|citations|transferDraft)\.([^|]+)/;
  const sources=[],saved=new Map();
  let tab=sessionStorage.getItem('mio.tab'),last={},written='',resumed=false,stale=[];

  // One entry per conversation. Its text, files, recipients and request
  // number only make sense together, so they are kept and picked up as one.
  // A message Codex has not confirmed is an entry of its own, with its files.
  function gather(){
    const all={};
    const put=(id,key,value)=>((all[id]??={at:0,values:{}}).values[key]=value);
    for(const key of Object.keys(sessionStorage).sort()){
      const value=sessionStorage.getItem(key);
      if(key===codex)for(const [id,draft] of JSON.parse(value))put(id,codex,JSON.stringify(draft));
      else if(key===receipts)for(const item of JSON.parse(value).items)
        put(item.sessionKey+'|'+(item.inputRequest?.clientRequestId||item.id),receipts,JSON.stringify(item));
      else{const id=key.startsWith(held)?key.slice(held.length):ours.exec(key)?.[1];if(id)put(id,key,value)}
    }
    // Sent or cleared is news too. While another window's copy still has the
    // conversation, note what went, or the same words would come back from it.
    const past=Object.entries(last).filter(([id,entry])=>!all[id]||entry.gone);
    const others=past.length?Object.keys(localStorage).filter(key=>key.startsWith(copy)&&key!==copy+tab).map(read):[];
    for(const [id,{values,gone=[]}] of past)if(others.some(rows=>rows[id])){
      const left=!all[id]&&Object.keys(values).length?[[words(id,values),Date.now()]]:[];
      (all[id]??={at:0,values:{}}).gone=[...gone,...left];
    }
    for(const [id,entry] of Object.entries(all)){
      const before=last[id];
      entry.at=before&&JSON.stringify(before.values)===JSON.stringify(entry.values)?before.at:Date.now();
    }
    return all;
  }
  // What makes two drafts the same one: the words, whom they are for and
  // the files with them.
  const readers=json=>json&&JSON.parse(json).map(({id,contact})=>[id,contact].join()).sort().join('|');
  const words=(id,values)=>JSON.stringify([values['mio.draft.'+id],values[codex]&&JSON.parse(values[codex]).text,
    readers(values['mio.recipients.'+id]),values['mio.citations.'+id],values['mio.reply.'+id],values[held+id]?.split('~')[1]]);
  function read(key){
    try{
      const found=Object.entries(JSON.parse(localStorage.getItem(key))||{});
      return Object.fromEntries(found.filter(([,entry])=>entry?.at&&entry.values&&typeof entry.values==='object'));
    }catch{return {}}
  }
  function note(){
    if(!app)return true;
    last=gather();
    const now=JSON.stringify(last);
    if(now!==written){
      try{
        if(now==='{}')localStorage.removeItem(copy+tab);
        else localStorage.setItem(copy+tab,now);
      }catch(error){console.warn('草稿没有留底：',error);return false}
      written=now;
    }
    // Older copies go only once everything in them is written again.
    for(const key of stale.splice(0))localStorage.removeItem(key);
    return true;
  }
  function keep(){
    for(const collect of sources)collect();
    note();
  }
  function resume(){
    stale=Object.keys(localStorage).filter(key=>key.startsWith(copy));
    const found=Map.groupBy(stale.flatMap(key=>Object.entries(read(key))),([id])=>id);
    for(const [id,rows] of found){
      const entries=rows.map(([,entry])=>entry).sort((a,b)=>b.at-a.at),gone=entries.flatMap(e=>e.gone||[]);
      const kept=entries.find(({at,values})=>Object.keys(values).length&&
        !gone.some(([left,when])=>when>=at&&left===words(id,values)));
      if(kept)last[id]={at:kept.at,values:kept.values};
    }
    const drafts=[],posted=[];
    for(const [id,{values}] of Object.entries(last))for(const [key,value] of Object.entries(values)){
      if(key===codex)drafts.push([id,JSON.parse(value)]);
      else if(key===receipts)posted.push(JSON.parse(value));
      else sessionStorage.setItem(key,value);
    }
    if(drafts.length)sessionStorage.setItem(codex,JSON.stringify(drafts));
    if(posted.length)sessionStorage.setItem(receipts,JSON.stringify({version:1,items:posted}));
    resumed=!!stale.length;
    keep();
  }

  let shelf;
  const open=()=>shelf??=new Promise((resolve,reject)=>{
    const request=indexedDB.open('mio-drafts',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('files');
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>{shelf=null;reject(request.error)};
  });
  async function files(mode,act){
    const work=(await open()).transaction('files',mode),request=act(work.objectStore('files'));
    return new Promise((resolve,reject)=>{
      work.oncomplete=()=>resolve(request?.result);
      work.onerror=work.onabort=()=>reject(work.error);
    });
  }
  // WebKit can refuse to store a File, never its bytes.
  const pack=list=>Promise.all(list.map(async({fileObject:file,...rest})=>
    file?{...rest,bytes:await file.arrayBuffer(),format:file.type}:rest));
  const unpack=list=>list.map(({bytes,format,...rest})=>
    bytes?{...rest,fileObject:new File([bytes],rest.name,{type:format})}:rest);
  const mark=list=>list.map(f=>f.fileId||f.path||f.name).join('|');
  // One at a time, so files removed while being read do not come back.
  let queue=Promise.resolve();
  function store(work){
    const job=queue.then(work);
    queue=job.catch(error=>console.warn('附件草稿没有存下来：',error));
    return job;
  }
  // An address is the date, which files these are, and which copy of them.
  const address=(content=crypto.randomUUID())=>[Date.now(),content,crypto.randomUUID()].join('~');
  const slot=id=>sessionStorage.getItem(held+id);
  const drop=at=>files('readwrite',shelf=>shelf.delete(at));
  // The files are stored before anything points at them, and the old ones
  // stay until nothing does.
  async function place(id,list,to,valid){
    await files('readwrite',shelf=>shelf.put(list,to));
    if(!valid())return drop(to);
    const from=slot(id());
    sessionStorage.setItem(held+id(),to);
    if(note()&&from)await drop(from);
  }
  // A duplicated browser tab starts with the same addresses. Give it copies.
  function separate(){
    for(const key of Object.keys(sessionStorage))if(key.startsWith(held)){
      const id=key.slice(held.length),from=slot(id),to=address(from.split('~')[1]);
      store(async()=>{
        const list=await files('readonly',shelf=>shelf.get(from));
        if(!list)return;
        await files('readwrite',shelf=>shelf.put(list,to));
        if(slot(id)===from)sessionStorage.setItem(key,to);
        else await drop(to);
      }).catch(()=>{});
    }
  }
  // Tabs closed with files in them leave those behind. Names start with a
  // date. No tab can see what another still holds, so each renews its own.
  async function renew(id){
    const from=slot(id);
    if(!from||Date.now()-parseInt(from)<month/2)return;
    const list=await files('readonly',shelf=>shelf.get(from));
    if(list)await place(()=>id,list,address(from.split('~')[1]),()=>slot(id)===from);
  }
  async function sweep(){
    const old=await files('readonly',shelf=>shelf.getAllKeys(IDBKeyRange.upperBound(String(Date.now()-month))));
    const used=[...Object.values(sessionStorage),...Object.values(localStorage)].join();
    await files('readwrite',shelf=>{for(const at of old)if(!used.includes(at))shelf.delete(at)});
  }
  // Settles once the files are stored. The same files share one answer.
  function saveFiles(id,list){
    const now=mark(list),before=saved.get(id);
    if((before?.mark||'')===now)return before?.done;
    if(!now)return forget(id);
    const job={id,mark:now},current=()=>saved.get(job.id)===job;
    saved.set(id,job);
    job.done=store(async()=>{
      if(!current())return;
      await place(()=>job.id,await pack(list),address(),current);
      job.stored=true;
    });
    // Whoever needs to be sure waits for it. Everyone else tries again next time.
    job.done.catch(()=>{if(current())saved.delete(job.id)});
    return job.done;
  }
  // What could not be read this time goes to `spare`, before anything newer
  // is stored in its place.
  function loadFiles(id,spare){
    const before=saved.get(id);
    return store(async()=>{
      const at=slot(id);
      let found;
      try{found=at&&await files('readonly',shelf=>shelf.get(at))}
      catch(error){
        if(spare&&slot(id)===at){sessionStorage.removeItem(held+id);sessionStorage.setItem(held+spare,at)}
        throw error;
      }
      if(at&&!found){
        if(slot(id)===at)sessionStorage.removeItem(held+id);
        throw Error('files are gone');
      }
      const list=unpack(found||[]);
      if(at&&saved.get(id)===before)saved.set(id,{id,mark:mark(list),done:Promise.resolve(),stored:true});
      return list;
    });
  }
  // A posted message takes its files along. The next draft starts without.
  // Given the files it should have, older ones are not passed off as them.
  function moveFiles(from,to,list){
    const job=saved.get(from),at=slot(from);
    if(list&&job?.mark!==mark(list))return forget(from);
    if(job){saved.delete(from);job.id=to;saved.set(to,job)}
    if(!at)return;
    sessionStorage.removeItem(held+from);
    if(!job||job.stored)sessionStorage.setItem(held+to,at);
    else store(()=>drop(at)).catch(()=>{});
  }
  function forget(id){
    const at=slot(id);
    saved.delete(id);
    if(!at)return;
    sessionStorage.removeItem(held+id);
    store(()=>drop(at)).catch(()=>{});
  }

  const copied=tab&&performance.getEntriesByType('navigation')[0]?.type==='navigate';
  if(!tab||copied){
    const before=tab;
    sessionStorage.setItem('mio.tab',tab=crypto.randomUUID());
    if(!before){if(app&&!child)resume()}
    // The Mac app opened its address again. That is the same window.
    else if(app&&!child){last=read(copy+before);stale=[copy+before]}
    else separate();
  }else if(app)last=read(copy+tab);
  addEventListener('pagehide',keep);
  setInterval(keep,2000);
  function tidy(){
    for(const key of Object.keys(sessionStorage))if(key.startsWith(held))store(()=>renew(key.slice(held.length))).catch(()=>{});
    store(sweep).catch(()=>{});
  }
  setTimeout(tidy,15000);setInterval(tidy,864e5);
  return {tab,keep,forget,saveFiles,loadFiles,moveFiles,hasFiles:id=>saved.has(id)||!!slot(id),
    collect:source=>sources.push(source),get resumed(){return resumed}};
})();
