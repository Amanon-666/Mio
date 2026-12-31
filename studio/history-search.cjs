'use strict';
// Find a conversation by what was said in it. The original logs run to many
// gigabytes, nearly all of it tool output, so the words of both sides are
// copied once into a small file of their own. Later searches only read what
// was appended since. Everything happens on a thread of its own, and only
// after the first search.
const fs=require('node:fs');
const path=require('node:path');
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');

const idle=10*60000,chunk=1<<20,longest=512*1024;

if(isMainThread){
  let worker,timer,closing,serial=0;
  const asked=new Map();
  function start(root){
    const own=worker=new Worker(__filename,{workerData:{root}});
    own.on('message',({id,error,...reply})=>{
      const ask=asked.get(id);asked.delete(id);
      if(!asked.size)own.unref();
      if(error)ask?.reject(Error(error));else ask?.resolve(reply);
    });
    const over=error=>{
      if(worker===own)worker=null;
      if(error instanceof Error)console.error('mio-history-search',error.code||error.name);
      for(const [id,ask] of asked)if(ask.own===own){asked.delete(id);ask.reject(Error('没查完，再试一次'))}
    };
    own.on('error',over);own.on('exit',over);
  }
  function rest(){
    closing=worker?.terminate();
    worker=null;
  }
  // `among` names the conversations that can be opened, newest first.
  // Returns {hits, progress}. While progress is set, older conversations are
  // still being read and asking again brings more.
  module.exports=async function(root,words,homes,among){
    clearTimeout(timer);
    // One thread at a time has the file.
    await closing;
    if(!worker)start(root);
    clearTimeout(timer);
    timer=setTimeout(rest,idle);timer.unref();
    return new Promise((resolve,reject)=>{
      const id=++serial;
      asked.set(id,{resolve,reject,own:worker});
      worker.ref();worker.postMessage({id,words,homes,among});
    });
  };
}else{
  const {claudeMessage,clean,readDb}=require('../../shared/providers.cjs');
  const {isSubagentSession,makeTranscriptEntry}=require('../../shared/codex-discovery');
  const {DatabaseSync}=require('node:sqlite');
  const uuid='[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
  const file=path.join(workerData.root,'history-search.sqlite');
  const version=3;
  function open(){
    fs.closeSync(fs.openSync(file,'a',0o600));fs.chmodSync(file,0o600);
    const db=new DatabaseSync(file);
    db.exec('PRAGMA busy_timeout=2000;PRAGMA synchronous=OFF;PRAGMA secure_delete=ON');
    if(db.prepare('PRAGMA user_version').get().user_version!==version)
      db.exec(`DROP TABLE IF EXISTS said;DROP TABLE IF EXISTS log;
        CREATE TABLE log(id INTEGER PRIMARY KEY,path TEXT UNIQUE,owner TEXT,ino INTEGER,size INTEGER,mtime REAL,done INTEGER,mark BLOB,skip INTEGER);
        CREATE TABLE said(log INTEGER,at INTEGER,role TEXT,text TEXT);
        CREATE INDEX said_log ON said(log);PRAGMA user_version=${version}`);
    return db;
  }
  let db;
  // Only a copy. One that cannot be read is made again.
  try{db=open()}catch{fs.rmSync(file,{force:true});db=open()}
  const sql={
    known:db.prepare('SELECT * FROM log WHERE path=?'),
    add:db.prepare('INSERT INTO log(path,owner,ino,done) VALUES(?,?,?,0)'),
    done:db.prepare('UPDATE log SET done=?,mark=?,size=?,mtime=?,skip=? WHERE id=?'),
    drop:db.prepare('DELETE FROM log WHERE id=?'),
    clear:db.prepare('DELETE FROM said WHERE log=?'),
    say:db.prepare('INSERT INTO said VALUES(?,?,?,?)')
  };
  // The same conversation can be under two logins, each with its own log.
  const owner=(provider,login,thread)=>[provider,login,thread].filter(Boolean).join(':');
  const entries=dir=>{try{return fs.readdirSync(dir,{withFileTypes:true})}catch{return []}};

  function logs(homes){
    const found=[],named=new RegExp('^('+uuid+')\\.jsonl$','i'),rollout=new RegExp('-('+uuid+')\\.jsonl$','i');
    const add=(provider,login,name,at)=>{
      const thread=(provider==='claude'?named:rollout).exec(name)?.[1],info=thread&&fs.lstatSync(at,{throwIfNoEntry:false});
      if(info?.isFile()&&info.size)found.push({provider,thread,owner:owner(provider,login,thread),path:at,ino:info.ino,size:info.size,mtime:info.mtimeMs});
    };
    const walk=(dir,login)=>{for(const e of entries(dir)){
      const at=path.join(dir,e.name);
      if(e.isDirectory())walk(at,login);else add('codex',login,e.name,at);
    }};
    for(const {provider,home,login} of homes){
      if(provider==='codex')walk(path.join(home,'sessions'),login);
      if(provider==='claude')for(const project of entries(path.join(home,'projects')))if(project.isDirectory()){
        const dir=path.join(home,'projects',project.name);
        for(const e of entries(dir))add('claude',login,e.name,path.join(dir,e.name));
      }
    }
    return found.sort((a,b)=>b.mtime-a.mtime);
  }

  // The same words the conversation itself shows.
  function message({provider,thread},line){
    if(provider==='claude'){
      if(!line.includes('"type":"user"')&&!line.includes('"type":"assistant"')||line.includes('"type":"tool_result"'))return;
      const row=JSON.parse(line),said=row.sessionId===thread&&claudeMessage(row);
      return said&&{role:said.role,text:said.text,at:said.sentAt||0};
    }
    if(!(line.includes('"type":"message"')?!line.includes('"role":"developer"'):
      line.includes('"user_message"')||line.includes('"agent_message"')))return;
    const said=makeTranscriptEntry(JSON.parse(line),{maxChars:Infinity}),text=said&&clean(said.text,64000);
    return text&&{role:said.speaker==='user'?'user':'assistant',text,at:Date.parse(said.timestamp)||0};
  }

  const breathe=()=>new Promise(setImmediate);
  // The bytes just before where reading stopped. A log that no longer has
  // them there was written anew.
  function before(fd,at){
    const mark=Buffer.alloc(Math.min(at,64));
    fs.readSync(fd,mark,0,mark.length,at-mark.length);
    return mark;
  }
  async function read(log,progress){
    let row=sql.known.get(log.path);
    if(row&&row.ino===log.ino&&(row.skip||row.done===log.size&&row.mtime===log.mtime)){progress.done+=log.size;return}
    const fd=fs.openSync(log.path,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW),buffer=Buffer.alloc(chunk);
    let at,done,parts=[],held=0,skip=0;
    // The words and how far they reach are written together or not at all.
    const commit=()=>{sql.done.run(done,before(fd,done),log.size,log.mtime,skip,row.id);db.exec('COMMIT')};
    try{
      if(fs.fstatSync(fd).ino!==log.ino)return;
      db.exec('BEGIN');
      if(row&&(row.ino!==log.ino||row.done>log.size||row.size===log.size&&row.mtime!==log.mtime||row.mark&&!before(fd,row.done).equals(row.mark))){
        sql.clear.run(row.id);sql.drop.run(row.id);row=null;
      }
      if(!row){sql.add.run(log.path,log.owner,log.ino);row=sql.known.get(log.path)}
      at=done=row.done;
      progress.done+=at;
      let first=!at;
      for(let n,i=1;at<log.size&&!skip&&(n=fs.readSync(fd,buffer,0,Math.min(chunk,log.size-at),at));i++){
        const now=buffer.subarray(0,n);
        let from=0;
        for(let end;!skip&&(end=now.indexOf(10,from))!==-1;from=end+1){
          held+=end-from;
          if(held<=longest){
            const line=parts.length?Buffer.concat([...parts,now.subarray(from,end)]):now.subarray(from,end);
            if(first&&log.provider==='codex')try{skip=+isSubagentSession(JSON.parse(line).payload)}catch{}
            let said;try{said=!skip&&message(log,line)}catch{/* cut off by a crash */}
            if(said)sql.say.run(row.id,said.at,said.role,said.text);
          }
          first=false;parts=[];held=0;done=at+end+1;
        }
        // Pictures and tool output make lines far longer than any message.
        held+=n-from;
        if(held>longest)parts=[];else if(from<n)parts.push(Buffer.from(now.subarray(from)));
        at+=n;progress.done+=n;
        if(i%32===0){commit();db.exec('BEGIN')}
        await breathe();
      }
      progress.done+=log.size-at;
      commit();
    }finally{
      if(db.isTransaction)db.exec('ROLLBACK');
      fs.closeSync(fd);
    }
  }

  let reading,progress,checked=0;
  function refresh(homes){
    if(reading||Date.now()-checked<1000)return reading;
    const own=progress={done:0,total:1};
    return reading=(async()=>{
      const found=logs(homes),here=new Set(found.map(log=>log.path));
      own.total=found.reduce((sum,log)=>sum+log.size,1);
      for(const {id,path:at} of db.prepare('SELECT id,path FROM log').all())if(!here.has(at)){sql.clear.run(id);sql.drop.run(id)}
      for(const log of found){
        // One that is being moved or locked is tried again next time.
        try{await read(log,own)}catch(error){if(!error.code)throw error}
      }
    })().finally(()=>{reading=null;checked=Date.now()});
  }

  const fold=text=>text.replace(/[A-Z]/g,c=>c.toLowerCase());
  // The sentence around the match, on one line.
  function excerpt(text,words){
    const at=Math.min(...words.map(word=>fold(text).indexOf(word)));
    const from=Math.max(0,at-14),part=text.slice(from,from+160).replace(/^[\udc00-\udfff]|[\ud800-\udbff]$|```\w*|`|\*\*/g,'');
    return (from?'…':'')+part.replace(/\s+/g,' ').trim();
  }
  function find(words,homes,among){
    const hits=[],open=new Set(among),like=words.map(word=>'%'+word.replace(/[\\%_]/g,'\\$&')+'%');
    const each=body=>words.map(()=>body+" LIKE ? ESCAPE '\\'").join(' AND ');
    for(const {text,...hit} of db.prepare('SELECT owner,role,text,max(at) at FROM said JOIN log ON log.id=said.log WHERE '+
      each('text')+' GROUP BY owner ORDER BY at DESC').iterate(...like)){
      if(!open.has(hit.owner))continue;
      if(hits.push({...hit,text:excerpt(text,words)})===60)break;
    }
    // Antigravity keeps an index like this itself.
    for(const {provider,home,login} of homes)if(provider==='agy'){
      const summaries=path.join(home,'conversation_summaries.db');
      const ids=among.filter(id=>id.startsWith(owner('agy',login,''))).map(id=>id.slice(id.lastIndexOf(':')+1));
      if(!ids.length||!fs.statSync(summaries,{throwIfNoEntry:false})?.size)continue;
      try{
        // One conversation can take up many rows.
        const seen=new Set();
        readDb(summaries,base=>{
          for(const row of base.prepare('SELECT conversation_id thread,CAST(user_body AS TEXT) user,CAST(agent_body AS TEXT) assistant '+
            'FROM conversations_fts WHERE conversation_id IN (SELECT value FROM json_each(?)) AND archived=0 AND '+
            `(${each('CAST(user_body AS TEXT)')} OR ${each('CAST(agent_body AS TEXT)')}) ORDER BY rowid DESC`)
            .iterate(JSON.stringify(ids),...like,...like)){
            const id=owner('agy',login,row.thread);
            if(!open.has(id)||seen.has(id))continue;
            // Secrets go before anything is cut out, or half of one would stay.
            for(const role of ['user','assistant']){
              const text=clean((row[role]||'').replace(/<\/?USER_REQUEST>/g,' '),Infinity);
              if(!words.every(word=>fold(text).includes(word)))continue;
              hits.push({owner:id,role,at:0,text:excerpt(text,words)});
              seen.add(id);
              break;
            }
            if(seen.size===60)break;
          }
        });
      }catch(error){if(error.code!=='ERR_SQLITE_ERROR')throw error}
    }
    return hits;
  }

  // Damaged, which a power cut can do. The next search starts it over.
  function restart(error){
    if([11,26].includes(error.errcode)){db.close();fs.rmSync(file,{force:true});process.exit()}
  }

  parentPort.on('message',async({id,words,homes,among})=>{
    try{
      const work=refresh(homes);
      // Usually only the last few lines are new, and that is worth waiting for.
      work?.catch(restart);
      if(work)await Promise.race([work,new Promise(done=>setTimeout(done,300))]);
      const hits=find(words.map(fold),homes,among);
      parentPort.postMessage({id,hits,progress:reading?Math.min(99,Math.floor(100*progress.done/progress.total)):null});
    }catch(error){
      restart(error);
      parentPort.postMessage({id,error:error.message});
    }
  });
}
