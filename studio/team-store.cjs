'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');

// Only the handoff ledger and an explicitly restored upgrade draft belong
// here. PTY buffers, MCP proofs, generated prompts and editor input stay out.
module.exports=function(root,redact,publicRow){
  const file=path.join(root,'mio-teams.sqlite');
  fs.closeSync(fs.openSync(file,'a',0o600));
  const db=new DatabaseSync(file);
  db.exec(`PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS ledger(
      team TEXT NOT NULL, kind TEXT NOT NULL, item TEXT NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(team,kind,item)
    ) WITHOUT ROWID`);
  const put=db.prepare('INSERT OR REPLACE INTO ledger VALUES (?,?,?,?)');
  const drop=db.prepare('DELETE FROM ledger WHERE team=?');
  const read=db.prepare('SELECT team,kind,data FROM ledger ORDER BY team,kind,item');
  const written=new WeakMap();
  function save(j){
    const changes=[];
    function record(obj,kind,key,value){
      const data=JSON.stringify(value,(_,v)=>typeof v==='string'?redact(v):v);
      if(written.get(obj)!==data)changes.push({obj,kind,key:String(key),data});
    }
    const {id,ids,originalIds,conversations,bindings,labels,aliases,models,auto,seq,version,updated,
      paused,limit,used,preference,plan,flow,reason}=j;
    const draft=j.draft&&{to:j.draft.to,task:j.draft.task};
    record(j,'group','',{id,ids,originalIds,conversations,bindings,labels,aliases,models,auto,seq,version,
      updated,paused,limit,used,preference,plan,flow,reason,draft,managedPeers:j.managedPeers,closed:j.control.signal.aborted});
    for(const r of j.rows){
      const {id,task,text,summary,repeatOf,wakeNo,returned,sourceIds,recovery,attachments,replyFiles}=r;
      record(r,'row',r.no,{...publicRow(r),id,task:r.wakeFor?'队友任务完成':task,
        text,summary,repeatOf,wakeNo,returned,sourceIds,recovery,attachments,replyFiles});
    }
    for(const [id,t] of j.tickets)record(t,'ticket',id,{id,key:t.key,nos:t.rows.map(r=>r.no)});
    for(const c of j.channels.values())record(c,'topic',c.id,{id:c.id,title:c.title,members:c.members,
      posts:c.posts.map(({id,from,text,at,attachments})=>({id,from,text,at,attachments}))});
    if(!changes.length)return;
    // A wake reservation and its new row must survive or roll back together.
    db.exec('BEGIN IMMEDIATE');
    try{
      for(const {kind,key,data} of changes)put.run(id,kind,key,data);
      db.exec('COMMIT');
    }catch(error){
      if(db.isTransaction)db.exec('ROLLBACK');
      throw error;
    }
    for(const {obj,data} of changes)written.set(obj,data);
  }
  function load(){
    const groups=new Map();
    for(const {team,kind,data} of read.iterate()){
      const value=JSON.parse(data);
      written.set(value,data);
      if(kind==='group'){
        groups.set(team,Object.assign(value,{rows:[],tickets:new Map(),channels:new Map()}));
      }else{
        const j=groups.get(team);
        if(kind==='row')j.rows.push(value);
        if(kind==='topic')j.channels.set(value.id,value);
        if(kind==='ticket')j.tickets.set(value.id,value);
      }
    }
    for(const j of groups.values()){
      j.rows.sort((a,b)=>a.no-b.no);
      const rows=new Map(j.rows.map(r=>[r.no,r]));
      for(const t of j.tickets.values())t.rows=t.nos.map(no=>rows.get(no));
    }
    return [...groups.values()].sort((a,b)=>a.updated-b.updated);
  }
  return {load,save,remove:id=>drop.run(id)};
};
