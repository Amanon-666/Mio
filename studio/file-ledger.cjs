'use strict';

const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {DatabaseSync}=require('node:sqlite');
const {randomUUID,createHash}=require('node:crypto');
const {snapshot,restore}=require('./turn-changes.cjs');

const fail=(message,status=400)=>{throw Object.assign(Error(message),{status})};
const hash=content=>createHash('sha256').update(content).digest('hex');
const categories={
  document:'md mdx markdown doc docx odt rtf pdf txt html htm epub pages tex',
  image:'png jpg jpeg gif webp bmp avif tiff tif heic svg psd ai ico',
  table:'csv tsv xls xlsx numbers ods',slides:'ppt pptx key odp',
  media:'mp4 mov mkv webm avi m4v mp3 wav m4a ogg flac aac',
  archive:'zip rar tar tgz gz bz2 xz 7z',
  code:'c h cpp cc hpp cs m mm sh zsh py rb js mts mjs cjs ts tsx jsx vue css scss less swift go java rs kt lua r php pl sql ipynb dart svelte',
  data:'xml json jsonl yaml yml toml ini parquet feather sqlite db log',
};
const kinds=new Map(Object.entries(categories).flatMap(([kind,list])=>list.split(' ').map(x=>[x,kind])));
const ext=f=>path.extname(f).slice(1).toLowerCase();
const editable=new Set((categories.code+' md mdx markdown txt tex html htm csv tsv xml json jsonl yaml yml toml ini log svg').split(' '));
const clean=(s,max)=>{
  if(typeof s!=='string'||s.length>max||/[\x00-\x1f\x7f]/.test(s))fail('名称或用途的格式不正确。');
  return s.trim();
};
const limitBytes=512*1024;
const excluded=/^(?:\.|node_modules$|credentials?(?:\.|$)|secrets?(?:\.|$)|(?:auth|tokens?|id_rsa|id_ed25519|id_ecdsa|keychain)(?:\.|$)|.*\.(?:key|pem|der|crt|cer|p12|pfx|mobileprovision|kdbx|keychain-db)$)/i;
const within=(dir,file)=>!!dir&&file.startsWith(dir+path.sep);
function localFile(raw,cwd,upload=false){
  if(typeof raw!=='string'||!raw||raw.length>4096||/[\x00-\x1f\x7f]|^[a-z][\w+.-]*:|^\/\//i.test(raw))return;
  if(raw.startsWith('~/'))raw=path.join(os.homedir(),raw.slice(2));
  if(!path.isAbsolute(raw)&&(!cwd||!path.isAbsolute(cwd)))return;
  const file=path.resolve(cwd||'/',raw);
  if(/^\/(?:dev|System|Library|bin|sbin|usr|etc|Volumes|net|Network)(\/|$)/i.test(file))return;
  if(within(path.join(os.homedir(),'Library'),file))return;
  const parts=file.split('/').slice(1);
  if(parts.some(part=>excluded.test(part)&&!(upload&&part==='.codex-remote-files')))return;
  return file;
}
function statFile(file){
  try{
    const s=fs.lstatSync(file,{throwIfNoEntry:false});
    if(!s?.isFile()||s.nlink!==1)return;
    // Accept the system /tmp and /var aliases, not a symlink into a private directory.
    const actual=fs.realpathSync.native(file).normalize();
    if(actual!==file.normalize()&&!(actual==='/private'+file.normalize()&&/^\/(?:tmp|var)\//.test(file)))return;
    return s;
  }catch(err){
    if(!['ENOENT','EACCES','EPERM','ENOTDIR','ELOOP'].includes(err.code))throw err;
  }
}
function* givenLinks(text){
  // Only explicit local links in the reply, never bare paths in code examples.
  text=text.replace(/^(?: {0,3})(\x60{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\s*\1.*$|(?![\s\S]))/gm,'').replace(/\x60[^\x60\n]*\x60/g,'');
  for(const m of text.matchAll(/\[[^\]\n]*\]\((<[^>\n]+>|(?:[^()\n]|\([^()\n]*\))+)\)|:{1,2}codex-file-citation\{([^}\n]*)\}/g)){
    if(m[2]!==undefined){
      const raw=/\bpath="([^"]+)"/.exec(m[2])?.[1];
      if(raw)yield {raw,output:/\bpurpose="output"/.test(m[2])};
      continue;
    }
    let f=m[1].replace(/\s+["'][^"']*["']$/,'').replace(/^<(.*)>$/,'$1').split(/[?#]/)[0];
    f=f.replace(/^(?:file:\/\/(?:localhost)?(?=\/)|remote-codex-file:)/i,'');
    if(!f)continue;
    try{yield {raw:decodeURIComponent(f)}}catch{ /* malformed URI in generated prose */ }
  }
}

module.exports=function({root,identity,seed,notify}){
  let db,sql,scheduled=false,revision=0;
  function changed(){
    if(scheduled)return;
    scheduled=true;
    setImmediate(()=>{scheduled=false;notify(++revision)});
  }
  function start(){
    if(db)return;
    const file=path.join(root,'mio-files.sqlite');
    fs.closeSync(fs.openSync(file,'a',0o600));
    const store=new DatabaseSync(file);
    store.exec('PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;'+
      'CREATE TABLE IF NOT EXISTS files(id TEXT PRIMARY KEY,host TEXT,path TEXT,cwd TEXT,kind TEXT,'+
        "label TEXT DEFAULT '',purpose TEXT DEFAULT '',custom INTEGER DEFAULT 0,pinned INTEGER DEFAULT 0,"+
        'hidden INTEGER DEFAULT 0,share TEXT,last INTEGER,mtime REAL,size INTEGER,UNIQUE(host,path));'+
      'CREATE TABLE IF NOT EXISTS people(key TEXT PRIMARY KEY,client TEXT,name TEXT,avatar TEXT,provider TEXT);'+
      'CREATE TABLE IF NOT EXISTS events(n INTEGER PRIMARY KEY,file TEXT,at INTEGER,act TEXT,actor TEXT,target TEXT,'+
        'source TEXT,mtime REAL,size INTEGER,UNIQUE(file,source,act,actor,target));'+
      'CREATE INDEX IF NOT EXISTS file_time ON events(file,at DESC,n DESC);'+
      'CREATE INDEX IF NOT EXISTS recent_files ON files(hidden,pinned DESC,last DESC);'+
      'CREATE INDEX IF NOT EXISTS modified_files ON files(hidden,pinned DESC,mtime DESC);');
    if(!store.prepare("SELECT 1 FROM pragma_table_info('files') WHERE name='output'").get())
      store.exec('ALTER TABLE files ADD COLUMN output INTEGER NOT NULL DEFAULT 0');
    db=store;
    const statements=new Map();
    sql=query=>{
      if(!statements.has(query))statements.set(query,db.prepare(query));
      return statements.get(query);
    };
  }
  function person(id){
    if(!id)return '';
    const v=identity(id);
    const key=v?.key||id;
    const provider=id.split(':')[0];
    const name=v?.name||({codex:'Codex',claude:'Claude',agy:'Antigravity'}[provider]||provider);
    sql('INSERT INTO people VALUES(?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET client=excluded.client,'+
      'name=excluded.name,avatar=excluded.avatar WHERE client<>excluded.client OR name<>excluded.name OR avatar<>excluded.avatar')
      .run(key,id,name,v?.avatar||'',provider);
    return key;
  }
  function current(id){
    const v=identity(id);
    if(!v||v.host!=='mac'||!v.project)fail('请先打开本机项目。',403);
    return v;
  }
  function byPath(file,host='mac'){
    return sql('SELECT * FROM files WHERE host=? AND path=?').get(host,file);
  }
  function get(id){
    if(typeof id!=='string')fail('请选择一份文件。');
    const f=sql('SELECT * FROM files WHERE id=?').get(id);
    if(!f)fail('未找到文件。',404);
    return f;
  }
  function record({actor,target,cwd,host,path:raw,act,at=Date.now(),source,seed:old=false},known){
    const local=host==='mac';
    if(!local&&(!/^[a-z][a-z0-9_-]{0,62}$/.test(host)||!['preview','receive','quote'].includes(act)))return;
    const file=known?.path||localFile(raw,cwd,act==='attach'||act==='read');
    if(!file)return;
    let f=known||byPath(file,host);
    if(act==='receive'&&f?.last>=at)return f;
    const from=person(actor),to=person(target);
    if(act==='read'&&(!f||!sql("SELECT 1 FROM events WHERE file=? AND target=? AND act IN ('delivered','return') LIMIT 1").get(f.id,from)))return;
    const stat=!local||old||act==='remove'?null:statFile(file);
    if(local&&!stat&&!old&&act!=='remove')return;
    if(!f){
      f={id:randomUUID(),path:file,cwd:cwd||'',host,kind:kinds.get(ext(file))||'other'};
      sql('INSERT INTO files(id,host,path,cwd,kind,last) VALUES(?,?,?,?,?,0)').run(f.id,host,file,f.cwd,f.kind);
    }
    if(act==='preview'||act==='quote'){
      const last=sql('SELECT act,actor,target,mtime FROM events WHERE file=? ORDER BY at DESC,n DESC LIMIT 1').get(f.id);
      if(last?.act===act&&last.actor===from&&last.target===to&&last.mtime===(stat?.mtimeMs??null))return f;
    }
    const stamp=Number.isFinite(at)?Math.trunc(at):Date.now();
    const mtime=stat?.mtimeMs??null,size=stat?.size??null;
    const result=sql('INSERT OR IGNORE INTO events(file,at,act,actor,target,source,mtime,size) VALUES(?,?,?,?,?,?,?,?)')
      .run(f.id,stamp,act,from,to,source?hash(String(source)):randomUUID(),mtime,size);
    if(!result.changes)return f;
    sql('UPDATE files SET last=?,mtime=?,size=? WHERE id=? AND last<=?').run(stamp,mtime,size,f.id,stamp);
    changed();
    return get(f.id);
  }
  // The history of work is a local index. Losing it must not fail the
  // message or the tool whose completion we have already acknowledged.
  function observe(write){
    return event=>{
      try{return write(event)}
      catch(err){console.warn('Mio file event was not indexed:',err.code||err.status||err.name)}
    };
  }
  const note=observe(event=>{start();return record(event)});
  // A new CLI obtains a verified native thread only after its first turn.
  // Move its provisional, random session identity exactly once.
  const bind=observe(({id,before,after})=>{
    if(before===after)return;
    start();
    if(!sql('SELECT 1 FROM people WHERE key=? AND client=?').get(before,id))return;
    db.exec('BEGIN');
    try{
      sql('UPDATE OR REPLACE events SET actor=? WHERE actor=?').run(after,before);
      sql('UPDATE OR REPLACE events SET target=? WHERE target=?').run(after,before);
      sql('UPDATE OR REPLACE people SET key=? WHERE key=?').run(after,before);
      db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e}
    changed();
  });
  const handoff=observe(({actor,target,files,at,act,source})=>{
    if(!files?.length)return;
    const from=current(actor),to=current(target);
    if(from.project!==to.project)return;
    start();
    for(const item of files)record({actor,target,act,source,at,path:item.path,host:from.host,cwd:from.cwd},byPath(item.path));
  });
  const links=observe(event=>{
    if(!event.text?.includes('](')&&!event.text?.includes('codex-file-citation{'))return;
    const {actor,target}=event;
    const owner=identity(actor);
    const host=owner?.host||event.host,cwd=owner?.cwd||event.cwd;
    if(host!=='mac')return;
    if(target&&(!owner?.project||owner.project!==identity(target)?.project))return;
    start();
    const links=new Map();
    for(const {raw,output} of givenLinks(event.text)){
      if(links.size>=64)break;
      const file=localFile(raw,cwd);
      // An explicit purpose takes precedence over an ordinary Markdown link.
      if(file&&links.get(file)!==true)links.set(file,output??links.get(file));
    }
    for(const [file,output] of links){
      // A reply can point outside a project. That alone never gives
      // another agent access to a new path outside their shared scope.
      if(target&&!within(owner.project,file)&&!canSend(owner,byPath(file)))continue;
      // Citing an input is useful history, but does not make it an output.
      const act=output===false?(target?'delivered':'quote'):(target?'return':'link');
      const f=record({...event,host,cwd,path:file,act});
      if(f&&output&&!f.output){
        sql('UPDATE files SET output=1 WHERE id=?').run(f.id);
        changed();
      }
    }
  });
  const references=observe(({actor,cwd,host,text,source,at})=>{
    if(host!=='mac'||!text?.includes('「/'))return;
    start();
    for(const m of text.matchAll(/「(\/[^」\n]{1,4096})」/g)){
      const f=byPath(m[1]);
      if(f&&!f.hidden)record({host,cwd,target:actor,act:'delivered',at,source},f);
    }
  });

  const involved='EXISTS (SELECT 1 FROM events e WHERE e.file=f.id AND (e.actor=? OR e.target=?))';
  const visible="f.host='mac' AND f.hidden=0 AND (f.share=? OR EXISTS (SELECT 1 FROM events e WHERE e.file=f.id AND "+
    "((e.actor=? AND (e.act IN ('create','edit','attach') OR (e.act IN ('link','quote') AND instr(f.path,?)=1))) OR "+
    "(e.target=? AND e.act IN ('return','delivered')))))";
  const scope=v=>[v.member?v.project:null,v.key,v.project+path.sep,v.key];
  function allowed(v,id){
    return sql('SELECT * FROM files f WHERE f.id=? AND '+visible).get(id,...scope(v));
  }
  function canSend(v,f){
    return f&&allowed(v,f.id);
  }
  function resolve(actor,files){
    if(!Array.isArray(files)||files.length>8)fail('一次最多交给对方 8 份文件。');
    start();
    const owner=current(actor),seen=new Set(),items=[];
    for(const value of files){
      if(typeof value!=='string')fail('请选择文件编号或项目内路径。');
      const byId=/^[a-f\d]{8}-[a-f\d-]{27}$/i.test(value);
      let file,f;
      if(byId){
        f=allowed(owner,value);
        file=f?.path;
      }else{
        file=localFile(value,owner.cwd,true);
        const upload=file?.split(path.sep).includes('.codex-remote-files');
        f=file&&canSend(owner,byPath(file));
        if(file&&!f&&(upload||!within(owner.project,file)))file=null;
      }
      if(!file||!statFile(file))fail('请选择自己可见且仍存在的文件。',403);
      if(!seen.has(file))items.push({path:file,id:f?.id});
      seen.add(file);
    }
    return items;
  }

  const endOfPage=(rows,limit,offset)=>rows.length>limit?offset+limit:undefined;
  const page=x=>Number.isSafeInteger(x)&&x>=0?x:0;
  // Classify before paging. Reading a file or quoting a source location is
  // not a delivery. Explicit outputs and the user's own bookmarks can be
  // any type. A bookmark never changes the conversation access predicate.
  const resultFile=`(f.output=1 OR (
    f.kind IN ('document','slides','table','archive','media','image')
    AND lower(f.path) NOT GLOB '*/readme.*' AND lower(f.path) NOT GLOB '*/changelog.*'
    AND lower(f.path) NOT GLOB '*/license.*' AND lower(f.path) NOT GLOB '*/agents.md'
    AND (EXISTS (SELECT 1 FROM events WHERE file=f.id AND act IN ('create','edit','save'))
      OR (NOT EXISTS (SELECT 1 FROM events WHERE file=f.id AND act='attach')
        AND EXISTS (SELECT 1 FROM events WHERE file=f.id AND
          (act IN ('link','return') OR (act='receive' AND f.kind<>'image')))))
  ))`;
  function list(args,viewer){
    const filters=[],values=[];
    if(viewer){
      filters.push(visible);
      values.push(...scope(viewer));
    }else{
      filters.push('f.hidden=?');values.push(+!!args.hidden);
      if(args.project){
        const {host,cwd}=args.project;
        if(typeof host!=='string'||typeof cwd!=='string'||!path.isAbsolute(cwd))fail('无法识别当前项目。',400);
        filters.push('f.host=? AND (f.cwd=? OR f.share=?)');
        values.push(host,cwd,cwd);
      }
      if(args.actor){
        const key=identity(args.actor)?.key||args.actor;
        filters.push(involved);values.push(key,key);
      }
    }
    const query=clean(args.query??'',120).toLowerCase();
    if(query){
      filters.push("instr(lower(f.path||' '||f.label||' '||f.purpose),?)>0");values.push(query);
    }
    if(args.kind){filters.push('f.kind=?');values.push(clean(args.kind,24))}
    if(args.use){filters.push('f.purpose=?');values.push(clean(args.use,24))}
    const matching=filters.join(' AND ');
    const output=args.outputs?' AND '+(viewer?resultFile:'(f.pinned=1 OR '+resultFile+')'):'';
    const offset=page(args.offset),limit=viewer?24:Math.min(page(args.limit)||80,160);
    const order=args.sort==='modified'?'mtime':'last';
    const priority=(viewer?'':'pinned DESC,')+(args.outputs?'output DESC,':'');
    const rows=sql('SELECT * FROM files f WHERE '+matching+output+' ORDER BY '+priority+order+' DESC,id LIMIT ? OFFSET ?')
      .all(...values,limit+1,offset);
    // A project with only inputs still has a useful All Records view.
    if(!viewer&&args.outputs&&!offset&&!rows.length){
      const found=sql('SELECT 1 FROM files f WHERE '+matching+' LIMIT 1').get(...values);
      return {items:[],hasRecords:!!found};
    }
    const items=rows.slice(0,limit).map(row=>describe(row,viewer));
    return {items,nextOffset:endOfPage(rows,limit,offset)};
  }
  function who(key){
    if(!key)return;
    return sql('SELECT client id,name,avatar,provider FROM people WHERE key=?').get(key);
  }
  function history(id,offset,stat){
    const rows=sql('SELECT * FROM events WHERE file=? ORDER BY at DESC,n DESC LIMIT 81 OFFSET ?').all(id,offset);
    return {events:rows.slice(0,80).map(e=>event(e,stat)),nextOffset:endOfPage(rows,80,offset)};
  }
  const staleVersion=(e,stat)=>!!(stat&&e.mtime!=null&&(e.mtime!==stat.mtimeMs||e.size!==stat.size));
  function event(e,stat){
    if(!e)return;
    return {act:e.act,at:e.at,actor:who(e.actor),target:who(e.target),
      stamp:e.mtime==null?undefined:e.mtime+'|'+e.size,stale:staleVersion(e,stat)};
  }
  function describe(f,viewer){
    const stat=f.host==='mac'&&statFile(f.path);
    const mtime=stat?.mtimeMs,size=stat?.size;
    if(stat&&(mtime!==f.mtime||size!==f.size))sql('UPDATE files SET mtime=?,size=? WHERE id=?').run(mtime,size,f.id);
    const row={id:f.id,host:f.host,path:f.path,name:path.basename(f.path),kind:f.kind,label:f.label,use:f.purpose,
      last:f.last,mtime:mtime??f.mtime,size:size??f.size,missing:f.host==='mac'&&!stat};
    if(viewer){
      // Other participants' timelines and identities are not implicitly shared.
      const steps=sql('SELECT * FROM events WHERE file=? AND (actor=? OR target=?) ORDER BY at DESC,n DESC LIMIT 8')
        .all(f.id,viewer.key,viewer.key);
      return {...row,events:steps.map(e=>({act:e.act,at:e.at,stale:staleVersion(e,stat),
        from:who(e.actor)?.name,to:who(e.target)?.name}))};
    }
    const latest=sql('SELECT * FROM events WHERE file=? ORDER BY at DESC,n DESC LIMIT 1').get(f.id);
    const work=latest?.act==='preview'?sql("SELECT * FROM events WHERE file=? AND act<>'preview' ORDER BY at DESC,n DESC LIMIT 1").get(f.id):latest;
    const people=sql('SELECT actor who,max(at) t FROM events WHERE file=? AND actor<>? GROUP BY actor UNION ALL '+
      'SELECT target,max(at) t FROM events WHERE file=? AND target<>? GROUP BY target ORDER BY t DESC').all(f.id,'',f.id,'');
    const actors=[...new Set(people.map(p=>p.who))].slice(0,8).map(who);
    // Compare each recipient's last delivery or read with the disk version.
    const stale=stat&&sql(`SELECT * FROM (
      SELECT *,row_number() OVER (PARTITION BY CASE WHEN act='read' THEN actor ELSE target END
        ORDER BY at DESC,n DESC) AS position
      FROM events WHERE file=? AND act IN ('delivered','return','read')
    ) WHERE position=1 AND (mtime<>? OR size<>?) ORDER BY at DESC,n DESC`).all(f.id,mtime,size);
    return {...row,cwd:f.cwd,shared:!!f.share,hidden:!!f.hidden,pinned:!!f.pinned,actors,latest:event(latest,stat),work:event(work,stat),
      editable:!!(stat&&size<=limitBytes&&editable.has(ext(f.path))&&localFile(f.path)),
      changed:stale?.length?{...event(stale[0],stat),count:stale.length}:undefined};
  }
  function label(f,args,viewer){
    const byUser=!viewer;
    if(!byUser&&f.custom)fail('用户已归类，保留现有标题和用途。',409);
    const label=clean(args.label??f.label,48),use=clean(args.use??f.purpose,24);
    if(args.label===undefined&&args.use===undefined)fail('请指定标题或用途。');
    if(!byUser&&use&&use!==f.purpose){
      const known=sql("SELECT DISTINCT purpose FROM files f WHERE f.cwd=? AND purpose<>'' AND "+
        visible+' ORDER BY purpose LIMIT 12').all(f.cwd,...scope(viewer));
      if(known.length===12&&!known.some(x=>x.purpose===use))fail('请沿用现有用途，避免分类过多。');
    }
    sql('UPDATE files SET label=?,purpose=?,custom=? WHERE id=?').run(label,use,+(byUser&&!!(label||use)),f.id);
    changed();
  }
  function tool(id,name,args){
    start();
    const v=current(id);
    if(name==='mio_files'&&!args.id)return list(args,v);
    const f=typeof args.id==='string'&&allowed(v,args.id);
    if(!f)fail('没有可用的文件。',404);
    if(name==='mio_file_label')label(f,args,v);
    return {item:describe(get(f.id),v)};
  }
  function edit(f,args){
    // statFile vouches for the path, including the system /tmp and /var aliases.
    const file=statFile(f.path)?fs.realpathSync.native(f.path):f.path;
    const dir=path.dirname(file),name=path.basename(file);
    const base=localFile(f.path)&&editable.has(ext(name))&&snapshot(dir,name);
    if(typeof base?.text!=='string')fail('请在系统应用中编辑这份文件。',415);
    const version=hash(base.text);
    if(args.op==='read')return {text:base.text,version};
    const text=args.text;
    if(typeof text!=='string'||!text.isWellFormed()||text.includes('\0')||Buffer.byteLength(text)>limitBytes)
      fail('只支持不超过 512 KB 的 UTF-8 文本。');
    if(args.version!==version||!restore(dir,{path:name,before:base.text,after:text},false))
      fail('原文件已经更改。当前草稿已保留，请对照最新内容后保存。',409);
    const item=record({host:'mac',act:'save'},f);
    return {item:describe(item||f),version:hash(text)};
  }
  function request(args){
    start();
    const {id,op,actor,value}=args;
    if(op==='list'){
      if(!sql('PRAGMA user_version').get().user_version){
        db.exec('BEGIN');
        try{
          for(const prior of seed()||[]){
            if(prior.path?.startsWith('/')&&Number.isFinite(prior.at))
              record({...prior,cwd:prior.cwd||path.dirname(prior.path)});
          }
          db.exec('PRAGMA user_version=1; COMMIT');
        }
        catch(error){db.exec('ROLLBACK');throw error}
      }
      return list(args);
    }
    if(op==='open'){
      const {host,path:file,cwd,act}=args;
      if(typeof host!=='string'||typeof file!=='string'||!path.isAbsolute(file)||!['preview','quote'].includes(act))return {};
      // The user opened this from a conversation. Include it in that
      // conversation's filter without treating a preview as a delivery.
      const target=actor&&identity(actor)?.cwd===cwd?actor:undefined;
      const f=record({host,act,target,cwd:typeof cwd==='string'?cwd:'',path:file},byPath(file,host));
      return {item:f&&describe(f)};
    }
    const f=get(id);
    if(f.host!=='mac'&&['read','save','share'].includes(op))fail('远端文件只能预览。',403);
    switch(op){
      case 'detail':return {item:describe(f),...history(f.id,page(args.offset),f.host==='mac'&&statFile(f.path))};
      case 'label':label(f,args);break;
      case 'share':{
        const project=value?current(actor).project:null;
        if(value&&(f.cwd!==project||!statFile(f.path)))fail('请从文件所属项目的对话里共享。');
        sql('UPDATE files SET share=? WHERE id=?').run(project,id);
        break;
      }
      case 'pin':case 'hide':{
        if(typeof value!=='boolean')fail('请选择操作。');
        sql(op==='pin'?'UPDATE files SET pinned=? WHERE id=?':'UPDATE files SET hidden=? WHERE id=?').run(+value,id);
        break;
      }
      case 'read':case 'save':return edit(f,args);
      default:fail('未知的文件操作。');
    }
    changed();
    return {item:describe(get(id))};
  }
  return {request,tool,resolve,handoff,note,links,references,bind};
};
