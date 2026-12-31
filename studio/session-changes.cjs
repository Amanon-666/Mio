'use strict';
// What one conversation did to the files of a folder that has no Git. Claude
// Code and Codex write every edit into their own log, so how a file was before
// the first one can be worked out and held against what is on disk now. Logs
// reach a gigabyte: they are read on a thread of their own, and later only
// what was added.
const fs=require('node:fs');
const path=require('node:path');
const {Worker,isMainThread,parentPort}=require('node:worker_threads');
const idle=10*60000;

if(isMainThread){
  let worker,timer,serial=0;
  const asked=new Map();
  function start(){
    const own=worker=new Worker(__filename);
    own.on('message',({id,error,status,result})=>{
      const ask=asked.get(id);asked.delete(id);
      if(!asked.size)own.unref();
      if(error)ask?.reject(Object.assign(Error(error),{status}));else ask?.resolve(result);
    });
    const over=error=>{
      if(worker===own)worker=null;
      if(error instanceof Error)console.error('mio-session-changes',error.code||error.name);
      for(const [id,ask] of asked)if(ask.own===own){asked.delete(id);ask.reject(Error('没读完，再试一次'))}
    };
    own.on('error',over);own.on('exit',over);
  }
  // `logs` are [{provider,file}], `records` are edits already at hand, oldest
  // first. Without a path this lists the files, with one it shows that file,
  // and with `discard` puts it back.
  module.exports=function(request){
    if(!worker)start();
    clearTimeout(timer);
    timer=setTimeout(()=>{if(!asked.size){worker?.terminate();worker=null}},idle);timer.unref();
    return new Promise((resolve,reject)=>{
      const id=++serial;
      asked.set(id,{resolve,reject,own:worker});
      worker.ref();worker.postMessage({id,...request});
    });
  };
}else{
  const {isUtf8}=require('node:buffer');
  const {execFileSync}=require('node:child_process');
  const {randomUUID}=require('node:crypto');
  const {applyPatch,parsePatch,reversePatch}=require('diff');
  const {diff}=require('./turn-changes.cjs');
  const largest=512*1024,most=300,chunk=1<<20,held=8;
  const fail=(message,status=409)=>{throw Object.assign(Error(message),{status})};
  const lf=text=>text.replaceAll('\r\n','\n');
  const back=(text,hunks)=>applyPatch(text,reversePatch({hunks}),{autoConvertLineEndings:false});

  // One file through a conversation. `before` is how it was at the start, null
  // when it was not there. Until that is known, `steps` lead back to it.
  function put(files,name,{before,hunks}){
    const known=files.get(name);
    if(!known)files.set(name,before!==undefined?{before,last:hunks}:{steps:[hunks],last:hunks});
    else{
      if(hunks?.length)known.last=hunks;
      if(!known.steps)return;
      if(typeof before==='string'){
        let text=lf(before);
        for(const step of known.steps.toReversed())if((text=back(text,step))===false)break;
        if(text!==false){known.before=text;delete known.steps;return}
      }
      if(hunks?.length)known.steps.push(hunks);
    }
  }
  const readers={
    claude:{mark:'"structuredPatch"',edits(row){
      const x=row.toolUseResult;
      if(!x||typeof x.filePath!=='string'||x.staged)return [];
      const hunks=Array.isArray(x.structuredPatch)?x.structuredPatch:[];
      const before=x.type==='create'?null:typeof x.originalFile==='string'?x.originalFile:undefined;
      return before===undefined&&!hunks.length?[]:[[x.filePath,{before,hunks}]];
    }},
    codex:{mark:'"FileChange"',*edits({payload}){
      const item=payload?.type==='item_completed'&&payload.item;
      if(item?.type!=='FileChange'||item.status!=='completed')return;
      for(const [name,x] of Object.entries(item.changes||{})){
        if(x.type==='add')yield [name,{before:null}];
        else if(x.type==='delete')yield [name,{before:typeof x.content==='string'?x.content:undefined,hunks:[]}];
        else if(typeof x.unified_diff==='string'){
          const hunks=parsePatch('--- a\n+++ b\n'+x.unified_diff)[0]?.hunks;
          if(hunks?.length)yield [name,{hunks}];
          if(x.move_path)yield [x.move_path,{before:null}];
        }
      }
    }}
  };

  const logs=new Map();
  function read({provider,file}){
    const {mark,edits}=readers[provider],fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
    try{
      const {ino,size}=fs.fstatSync(fd);
      let log=logs.get(file);
      logs.delete(file);
      if(!log||log.ino!==ino||log.done>size)log={ino,done:0,files:new Map()};
      logs.set(file,log);
      if(logs.size>held)logs.delete(logs.keys().next().value);
      const buffer=Buffer.allocUnsafe(chunk);
      let at=log.done,parts=[];
      while(at<size){
        const n=fs.readSync(fd,buffer,0,Math.min(chunk,size-at),at);
        if(!n)break;
        const end=buffer.subarray(0,n).lastIndexOf(10);
        if(end<0)parts.push(Buffer.from(buffer.subarray(0,n)));
        else{
          const whole=Buffer.concat([...parts,buffer.subarray(0,end)]);
          parts=[Buffer.from(buffer.subarray(end+1,n))];
          for(let hit=whole.indexOf(mark);hit>=0;){
            const from=whole.lastIndexOf(10,hit)+1,next=whole.indexOf(10,hit),to=next<0?whole.length:next;
            try{for(const [name,edit] of edits(JSON.parse(whole.toString('utf8',from,to))))put(log.files,name,edit)}
            catch{ /* a line this reader does not know */ }
            hit=whole.indexOf(mark,to);
          }
          log.done=at+end+1;
        }
        at+=n;
      }
      return log.files;
    }finally{fs.closeSync(fd)}
  }
  // The assistants that worked for this one have logs of their own.
  function helpers({provider,file}){
    if(provider!=='claude')return [];
    const dir=path.join(file.replace(/\.jsonl$/,''),'subagents');
    try{return fs.readdirSync(dir).filter(name=>name.endsWith('.jsonl')).map(name=>({provider,file:path.join(dir,name)}))}
    catch{return []}
  }

  // Only files inside the folder, and never through a link.
  function inside(cwd,name){
    if(name.includes('\0'))return;
    let file=path.resolve(cwd,name);
    if(cwd.startsWith('/private/')&&/^\/(?:tmp|var)\//.test(file))file='/private'+file;
    const relative=path.relative(cwd,file);
    if(relative&&!relative.split(path.sep).some(s=>['..','.git','.codex-remote-files'].includes(s)))return relative;
  }
  function now(cwd,name){
    const file=path.join(cwd,name),stat=fs.lstatSync(file,{throwIfNoEntry:false});
    if(!stat)return {file,text:null,version:'gone'};
    const version=[stat.ino,stat.size,stat.mtimeMs].join(':');
    if(!stat.isFile()||fs.realpathSync(file)!==file)return;
    if(stat.size>largest)return {file,stat,version,kind:'large'};
    const bytes=fs.readFileSync(file);
    return !isUtf8(bytes)||bytes.includes(0)?{file,stat,version,kind:'binary'}:{file,stat,version,text:bytes.toString()};
  }
  // Returns {before, lost}: `lost` edits have been written over since, and
  // are left as they now read.
  function origin({before,steps},text){
    let lost=0;
    if(steps){
      if(typeof text!=='string')return {};
      let kept=0;
      before=lf(text);
      for(const step of steps.toReversed()){
        const whole=back(before,step);
        if(whole!==false){before=whole;kept+=step.length;continue}
        for(const hunk of step.toReversed()){
          const next=back(before,[hunk]);
          if(next===false)lost++;else{before=next;kept++}
        }
      }
      if(lost){
        // Taken back already: the same edits could be made again.
        let again=lf(text);
        for(const step of steps)if((again=applyPatch(again,{hunks:step},{autoConvertLineEndings:false}))===false)break;
        if(again!==false)return {before:text};
        if(!kept)return {lost};
      }
    }
    if(typeof before==='string'&&typeof text==='string'&&text.includes('\r\n'))before=lf(before).replaceAll('\n','\r\n');
    return {before,lost};
  }
  // Nothing is said of a file that is back to how it was.
  function compare(cwd,name,record){
    let disk;
    try{disk=now(cwd,name)}catch{return undefined}
    if(!disk)return;
    const {text,kind,stat,version}=disk,{before,lost}=origin(record,text);
    if(text===null&&before===null||typeof text==='string'&&text===before)return;
    const row={path:name,version,status:text===null?'D':before===null?'A':'M'};
    const shown={current:text!==null,size:stat?.size,previousSize:typeof before==='string'?Buffer.byteLength(before):undefined};
    if(kind)return {row:{...row,partial:!!record.steps},disk,before,shown:{...shown,kind}};
    if(lost)row.partial=true;
    if(before===undefined){
      // None of it is left. The last edit still reads.
      const patch=record.last?.length?record.last.map(h=>`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@\n${h.lines.join('\n')}\n`).join(''):'';
      return {row:{...row,partial:true},disk,shown:{...shown,kind:patch?'text':'metadata',diff:patch,partial:'last'}};
    }
    const {added,removed,...change}=diff(before,text);
    if(!change.diff)change.kind=change.kind==='large'?'large':'metadata';
    else if(change.diff.length>largest||change.diff.split('\n',3001).length>3000)Object.assign(change,{kind:'large',diff:undefined});
    return {row:{...row,added,removed},disk,before:lost?undefined:before,shown:{...shown,...change,partial:lost?'some':undefined}};
  }
  function restore({disk:{file,stat,text},before},trash){
    if(before===undefined)fail('这个文件后来又改过，没法恢复原样');
    let copy;
    try{
      if(before!==null){
        fs.mkdirSync(path.dirname(file),{recursive:true});
        copy=path.join(path.dirname(file),'.mio-'+randomUUID()+'.tmp');
        fs.writeFileSync(copy,before,{flag:'wx',flush:true});
        fs.chmodSync(copy,stat?stat.mode&0o777:0o644);
      }
      if(text!==null)execFileSync(trash,[file],{stdio:'ignore',timeout:20000});
      // A link never replaces a file someone has just put there.
      if(copy)fs.linkSync(copy,file);
    }catch{fail(fs.existsSync(file)?'没能恢复，文件没变':'现在的文件已放进废纸篓，没能写回原来的内容')}
    finally{if(copy)fs.rmSync(copy,{force:true})}
    return {ok:true};
  }
  function answer({cwd,logs:sources=[],records=[],path:wanted,version,discard,trash='/usr/bin/trash'}){
    const files=new Map(),named=new Map();
    const place=name=>{
      if(!named.has(name))named.set(name,inside(cwd,name));
      return named.get(name);
    };
    const add=(name,record)=>{
      const at=place(name);
      if(!at)return;
      // The latest to touch it goes first.
      const known=files.get(at);
      files.delete(at);files.set(at,known&&(!known.steps||record.steps)?known:record);
    };
    for(const source of sources)for(const log of [source,...helpers(source)])
      for(const [name,record] of read(log))add(name,record);
    const own=new Map();
    for(const {path:name,before} of records)put(own,name,{before});
    for(const [name,record] of own)add(name,record);
    if(wanted!==undefined){
      const record=files.get(wanted),found=record&&compare(cwd,wanted,record);
      if(!found)fail('这个文件已经和开始时一样，刷新再看',404);
      if(!discard)return found.shown;
      if(found.row.version!==version)fail('文件刚刚又变了，刷新再试');
      return restore(found,trash);
    }
    const rows=[];
    for(const [name,record] of [...files].reverse()){
      const found=compare(cwd,name,record);
      if(found&&rows.push(found.row)===most)break;
    }
    return {files:rows};
  }
  parentPort.on('message',({id,...request})=>{
    try{parentPort.postMessage({id,result:answer(request)})}
    catch(error){parentPort.postMessage({id,error:error.status?error.message:'读不到这段对话的记录',status:error.status||409})}
  });
}
