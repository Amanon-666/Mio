'use strict';
// Who holds a seat in a team, and whether it is still the same conversation.
// Permission to message or hand over files always starts from these checks.
const {randomUUID,createHash}=require('node:crypto');
const {fail,fileKey}=require('./team-rules.cjs');
const fingerprint=parts=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
module.exports=function({clients,owners,ledger}){
  const instances=new WeakMap();
  // A remote registration can reserve a manual membership while offline.
  // The current SSH attachment and its permission still gate every use.
  const remotePty=(key,v=clients.get(key))=>key.split(':')[1]!=='mac'&&!!(v?.mioInstance||v?.mioPeer);
  const herdrPty=(key,v)=>!v.conversation&&!!v.mioInstance&&(key.split(':')[1]==='mac'||
    v.mioPeer?.host===key.split(':')[1]&&v.mioPeer.binding&&v.proof&&typeof v.isLive==='function');
  const online=(k,v=clients.get(k))=>v&&(!remotePty(k,v)||herdrPty(k,v)&&v.isLive());
  // A managed session id can be chosen by its caller. Its verified account
  // binding and native thread, not that id, identify the conversation.
  // Studio dialogs have their own server-generated persistent identity.
  // A PTY without a durable binding can read only its own instance's trail.
  function binding(key,v=clients.get(key)){
    const project=fingerprint([key.split(':')[1],v.cwd]);
    const d=v.dialog;
    let actor;
    if(d)actor=['dialog',d.id,d.created,v.profileId,d.configId];
    else if(v.managedIdentity)actor=['managed',v.managedIdentity];
    else if(herdrPty(key,v)){
      actor=['herdr',key,v.mioInstance,v.profileId||'',v.configId||''];
      // Preserve existing Mac fingerprints. Only the resulting digest goes
      // into the ledger, never the window proof or the pairing record.
      if(remotePty(key,v))actor.push(v.mioPeer.binding,v.mioPeer.address,v.mioPeer.created,v.pid,v.proof,v.source);
    }
    else{
      if(!instances.has(v))instances.set(v,randomUUID());
      actor=['instance',instances.get(v)];
    }
    return {project,owner:fingerprint([project,...actor])};
  }
  const matches=(j,k)=>j.bindings[k]?.owner===binding(k).owner;
  const same=(j,k)=>online(k)&&matches(j,k);
  const offline=(j,k)=>remotePty(k)&&!same(j,k);
  // A manual team can span machines and projects. Its chat permission
  // alone never grants access to files outside the sender's local project.
  function localPair(actor,target){
    const cwd=clients.get(actor)?.cwd;
    return actor?.split(':')[1]==='mac'&&target?.split(':')[1]==='mac'&&cwd&&cwd===clients.get(target)?.cwd;
  }
  function resolveFiles(j,actor,targets,files){
    if(files===undefined)return;
    if(!Array.isArray(files)||!files.length||files.length>8||files.some(f=>typeof f!=='string'||!f.trim()))
      fail('请指定 1 到 8 个文件编号或项目内路径。',400);
    if(targets.some(k=>!localPair(actor,k)||j.bindings[k]&&!same(j,k)))
      fail('文件只能交给本机同一项目的在线成员。',403);
    return ledger.resolve(actor,files);
  }
  // A task may spend time both in the outbound queue and in an unclaimed
  // terminal inbox. An ID must still refer to the original authorized path.
  function checkedFiles(j,row){
    const current=resolveFiles(j,row.from,[row.to],row.attachments.map(f=>f.id||f.path));
    if(fileKey(current)!==fileKey(row.attachments))fail('任务附件已变化，请重新选择文件。',409);
    return current;
  }
  function requireOnline(j,ids){
    if(ids.some(k=>offline(j,k)))fail('工作站原终端尚未接回，未发送消息。');
    if(ids.some(k=>owners.get(k)!==j||!same(j,k)))fail('成员已离开本组或切换对话，未发送消息。');
  }
  return {remotePty,herdrPty,online,binding,matches,same,offline,localPair,resolveFiles,checkedFiles,requireOnline};
};
