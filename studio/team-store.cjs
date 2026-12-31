'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {unclaimed}=require('./team-rules.cjs');

// Only the handoff ledger and an explicitly restored upgrade draft belong
// here. PTY buffers, MCP proofs, generated prompts and editor input stay out.
module.exports=function(root,redact,publicRow){
  const file=path.join(root,'mio-teams.sqlite');
  fs.closeSync(fs.openSync(file,'a',0o600));
  const db=new DatabaseSync(file);
  // A failed save stops the whole group. Outlast a brief outside reader.
  db.exec(`PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS ledger(
      team TEXT NOT NULL, kind TEXT NOT NULL, item TEXT NOT NULL, data TEXT NOT NULL,
      PRIMARY KEY(team,kind,item)
    ) WITHOUT ROWID`);
  const put=db.prepare('INSERT OR REPLACE INTO ledger VALUES (?,?,?,?)');
  const drop=db.prepare('DELETE FROM ledger WHERE team=?');
  const read=db.prepare('SELECT team,kind,data FROM ledger ORDER BY team,kind,item');
  const written=new WeakMap();
  // Rows replace their fields on a transition. Reuse their immutable
  // values, especially the full answer, without redacting and serializing
  // every old reply when the next task changes state.
  function save(j){
    const changes=[];
    function record(obj,kind,key,value){
      const previous=written.get(obj);
      if(kind==='row'&&previous&&Object.keys(value).every(k=>value[k]===previous[k]))return;
      const data=JSON.stringify(value,(_,v)=>typeof v==='string'?redact(v):v);
      if(previous!==data)changes.push({obj,kind,key:String(key),data,snapshot:kind==='row'?value:data});
    }
    const {id,ids,originalIds,conversations,bindings,labels,aliases,models,auto,seq,version,updated,
      paused,limit,used,preference,plan,flow,reason}=j;
    const draft=j.draft&&{to:j.draft.to,task:j.draft.task};
    record(j,'group','',{id,ids:j.connecting?.length?[...ids,...j.connecting]:ids,originalIds,conversations,bindings,labels,aliases,models,auto,seq,version,
      updated,paused,limit,used,preference,plan,flow,reason,draft,managedPeers:j.managedPeers,closed:j.control.signal.aborted});
    for(const r of j.rows){
      const {id,task,text,summary,repeatOf,retryKey,retrySeq,wakeNo,returned,sourceIds,recovery,attachments,replyFiles,charged}=r;
      record(r,'row',r.no,{...publicRow(r),id,task:r.wakeFor?'队友任务完成':task,
        text,summary,repeatOf,retryKey,retrySeq,wakeNo,returned,sourceIds,recovery,attachments,replyFiles,charged});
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
    for(const {obj,snapshot} of changes)written.set(obj,snapshot);
  }
  function load(){
    const groups=new Map();
    for(const {team,kind,data} of read.iterate()){
      const value=JSON.parse(data);
      written.set(value,kind==='row'?{...value}:data);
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
  // Resolve only the exact accepted turn. The ledger records what happened,
  // without starting new work, sending prompts or waking a caller on restart.
  function recover(j,{completedTurn,rejectedTurn}={}){
    // A foreground child can finish in the original turn. A background
    // child requires a later summary turn, never the initial "waiting" text.
    const outstanding=new Set(),resumed=new Map();
    for(const r of j.rows)if(r.parentNo){
      if(r.wakeFor)resumed.set(r.parentNo,r);
      else if(!r.returned)outstanding.add(r.parentNo);
    }
    let changed=false;
    for(const r of j.rows){
      const turn=resumed.get(r.no)||r;
      if(!(r.wakeFor&&r.parentNo)&&turn.acceptedAt&&turn.to===r.to&&j.conversations.includes(r.to)){
        const cut=r.text?.endsWith('…（其余内容在原终端）');
        if((cut||r.state==='working')&&!outstanding.has(r.no)){
          const answer=completedTurn?.(r.to,j.id,turn);
          if(answer){
            const text=redact(answer);
            if(!cut||text.startsWith(r.text.slice(0,6000))){
              if(turn!==r)Object.assign(turn,{state:'done',reason:'',text:''});
              Object.assign(r,{state:'done',reason:'',text});
              delete r.recovery;delete turn.recovery;
              changed=true;
            }
          }
        }
        if((!r.issueCode||r.issueCode==='provider')&&!['done','stopped'].includes(r.state)){
          const issue=rejectedTurn?.(r.to,j.id+'.'+turn.no);
          if(issue){
            Object.assign(turn,{state:'failed',text:'',reason:issue.message,issueCode:issue.code,at:issue.at});
            if(turn!==r)Object.assign(r,{state:'failed',text:'',reason:'队友未能完成汇总。'+issue.message,issueCode:'summary',at:issue.at});
            delete r.recovery;delete turn.recovery;
            changed=true;
          }
        }
      }
      // A crash between the PTY write and the receipt is ambiguous.
      if(['done','failed','stopped'].includes(r.state))continue;
      // An unopened letter lived in the relay that just stopped.
      if(unclaimed(r))delete r.submittedAt;
      const unsent=!r.submittedAt&&!r.acceptedAt&&(unclaimed(r)||['queued','attention'].includes(r.state));
      r.recovery=unsent?'unsent':'verify';
      r.reason=unsent?'重启前未发送。':r.acceptedAt?'对方已接收，答复要去原对话核对。':'送达情况待核对，请勿重复发送。';
      r.state='failed';
      changed=true;
    }
    return changed;
  }
  return {load,save,recover,remove:id=>drop.run(id)};
};
