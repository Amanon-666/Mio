'use strict';
// Saved conversations, their messages and project members. This is the only
// module that knows the SQL. It stores what it is given and decides nothing.
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs');
const path=require('node:path');

module.exports=function(root){
  const file=path.join(root,'conversations.sqlite');
  fs.closeSync(fs.openSync(file,'a',0o600));
  const db=new DatabaseSync(file);
  // A backup or an inspector can hold the file for a moment. Wait for it.
  db.exec("PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;");
  db.exec('CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, data TEXT NOT NULL);'+
    'CREATE TABLE IF NOT EXISTS messages (seq INTEGER PRIMARY KEY, dialog TEXT, request TEXT, at INTEGER, body TEXT, UNIQUE(dialog,request));'+
    'CREATE INDEX IF NOT EXISTS messages_dialog_seq ON messages(dialog,seq);'+
    'CREATE TABLE IF NOT EXISTS followups (dialog TEXT, request TEXT, body TEXT, PRIMARY KEY(dialog,request));'+
    'CREATE TABLE IF NOT EXISTS turn_changes (seq INTEGER, idx INTEGER, data TEXT NOT NULL, PRIMARY KEY(seq,idx));'+
    'CREATE TABLE IF NOT EXISTS members (id TEXT PRIMARY KEY, project TEXT NOT NULL, data TEXT NOT NULL);');
  const sql={
    dialogs:db.prepare('SELECT data FROM conversations'),
    saveDialog:db.prepare('INSERT OR REPLACE INTO conversations VALUES (?,?)'),
    insert:db.prepare('INSERT INTO messages(dialog,request,at,body) VALUES (?,?,?,?)'),
    update:db.prepare('UPDATE messages SET body=? WHERE seq=?'),
    find:db.prepare('SELECT seq FROM messages WHERE dialog=? AND request=?'),
    message:db.prepare('SELECT body FROM messages WHERE dialog=? AND seq=?'),
    through:db.prepare('SELECT at,body FROM messages WHERE dialog=? AND seq<=? ORDER BY seq'),
    page:db.prepare('SELECT seq,at,body FROM messages WHERE dialog=? AND seq<? ORDER BY seq DESC LIMIT 41'),
    followup:db.prepare('SELECT 1 FROM followups WHERE dialog=? AND request=?'),
    followups:db.prepare('SELECT body FROM followups WHERE dialog=? AND body IS NOT NULL ORDER BY rowid'),
    saveFollowup:db.prepare('INSERT INTO followups VALUES (?,?,?) ON CONFLICT(dialog,request) DO UPDATE SET body=excluded.body'),
    change:db.prepare('SELECT data FROM turn_changes WHERE seq=? AND idx=?'),
    saveChange:db.prepare('INSERT OR REPLACE INTO turn_changes VALUES (?,?,?)'),
    changesOf:db.prepare('SELECT c.data FROM turn_changes c JOIN messages m ON m.seq=c.seq WHERE m.dialog=? ORDER BY c.seq,c.idx'),
    changedFiles:db.prepare(`SELECT c.seq,c.idx,m.dialog,
      json_extract(c.data,'$.path') AS file,json_type(c.data,'$.before')='null' AS created,
      coalesce(json_extract(c.data,'$.receipt.at'),m.at) AS at,
      json_extract(c.data,'$.receipt.source') AS source
      FROM turn_changes c JOIN messages m ON m.seq=c.seq
      WHERE json_extract(c.data,'$.unsafe')=0`),
    members:db.prepare('SELECT * FROM members'),
    saveMember:db.prepare('INSERT OR REPLACE INTO members VALUES (?,?,?)'),
    renameMember:db.prepare('UPDATE members SET id=?,data=? WHERE id=?'),
    removeMember:db.prepare('DELETE FROM members WHERE id=?')
  };
  const parse=row=>row&&JSON.parse(row.body);
  // Rows that describe one event are committed together or not at all.
  function transaction(work){
    db.exec('BEGIN IMMEDIATE');
    try{
      const result=work();
      db.exec('COMMIT');
      return result;
    }catch(error){
      if(db.isTransaction)db.exec('ROLLBACK');
      throw error;
    }
  }
  return {
    transaction,
    dialogs:()=>sql.dialogs.all().map(row=>JSON.parse(row.data)),
    saveDialog:d=>sql.saveDialog.run(d.id,JSON.stringify(d)),

    insert:(dialog,request,at,body)=>Number(sql.insert.run(dialog,request,at,JSON.stringify(body)).lastInsertRowid),
    update:(seq,body)=>sql.update.run(JSON.stringify(body),seq),
    // The sequence of an already accepted request, to refuse a second send.
    find:(dialog,request)=>sql.find.get(dialog,request)?.seq,
    message:(dialog,seq)=>parse(sql.message.get(dialog,seq)),
    // Newest first, as stored text: callers budget by size before parsing.
    page:(dialog,before=Number.MAX_SAFE_INTEGER)=>sql.page.iterate(dialog,before),
    latest(dialog){
      const row=sql.page.get(dialog,Number.MAX_SAFE_INTEGER);
      return row&&{seq:row.seq,at:row.at,body:parse(row)};
    },
    *through(dialog,seq){
      for(const row of sql.through.iterate(dialog,seq))yield {at:row.at,...parse(row)};
    },

    // A null body remembers a cancelled request, so an HTTP retry can't revive it.
    hasFollowup:(dialog,request)=>!!sql.followup.get(dialog,request),
    followups:dialog=>sql.followups.all(dialog).map(parse),
    saveFollowup:(dialog,request,value)=>sql.saveFollowup.run(dialog,request,value?JSON.stringify(value):null),

    change(seq,idx){
      const row=sql.change.get(seq,idx);
      return row&&JSON.parse(row.data);
    },
    saveChange:(seq,idx,value)=>sql.saveChange.run(seq,idx,JSON.stringify(value)),
    changedFiles:()=>sql.changedFiles.iterate(),
    changesOf:dialog=>sql.changesOf.all(dialog).map(row=>JSON.parse(row.data)),

    members:()=>sql.members.all().map(row=>[row.id,{...JSON.parse(row.data),project:row.project}]),
    saveMember:(id,person)=>sql.saveMember.run(id,person.project,JSON.stringify(person)),
    renameMember:(before,after,person)=>sql.renameMember.run(after,JSON.stringify(person),before),
    removeMember:id=>sql.removeMember.run(id)
  };
};
