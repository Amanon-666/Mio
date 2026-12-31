'use strict';
// Who a conversation is within a project: name, portrait, role and inviter.
// Membership follows the verified native thread or saved chat, never a window
// number, so a recycled terminal cannot inherit someone's contacts.
const {randomUUID,createHash}=require('node:crypto');
const fail=(message,status=400)=>{throw Object.assign(Error(message),{status})};
const role=id=>id.split(':')[0];

// views() lists every open conversation. chat(id) reads a saved one.
module.exports=function({store,hub,views,chat,address,exposed,project,clean,prior,rebindFiles}){
  const members=new Map(store.members());
  const seal=(id,v)=>{
    // Only a real continuation can inherit a membership. In particular a
    // recycled terminal number and a new account never identify a person.
    if(!v)return id;
    if(v.managedIdentity)return v.managedIdentity;
    if(v.dialog)return v.dialog.id;
    if(v.origin)return v.origin;
    const thread=v.nativeThread||v.thread||v.sessionId;
    if(!thread)return id;
    return [role(id),id.split(':')[1],v.profileId||'',thread].join(':');
  };
  function memberKey(id,v){
    const key=seal(id,v);
    if(members.has(key)||v.managedIdentity)return key;
    if(members.has(id))return id;
    // Opening a pinned native thread as a dialog keeps its project contact.
    // Do not inherit from a fork source or an excerpt carried to a new chat.
    const d=v.dialog||chat(v.origin);
    return d?.thread?seal(d.id,{thread:d.thread,profileId:d.profileId}):key;
  }
  function identity(id,v=hub(id)){
    if(!v)return;
    const person=members.get(memberKey(id,v));
    if(person&&person.project===project(v))return person;
  }
  function fileIdentity(id){
    const v=hub(id);
    if(!v)return;
    const [provider,host]=id.split(':'),person=identity(id,v);
    const name=person?.name||({claude:'Claude Code',agy:'Antigravity',codex:'Codex'})[provider];
    if(name&&host)return {key:seal(id,v),host,cwd:v.cwd,name,avatar:person?.avatar,project:project(v),member:!!person};
  }
  function annotate(id,v){
    const person=identity(id,v);
    v.alias=person?.name||'';
    v.position=person?.position||'';
    v.description=person?.description||'';
  }
  // The inviter is a private link on this membership, not a project-wide
  // contact. Resolve it again on use so a recycled window can't inherit it.
  function inviter(person){
    const ref=person?.invitation;
    if(!ref)return;
    const id=address(ref.id),source=hub(id);
    if(exposed(id,source)&&project(source)===person.project&&seal(id,source)===ref.owner)return id;
  }
  // A closed member keeps its name and portrait, but no sending address.
  // Do not grant a replacement process access based on a recycled ID.
  function inactive(){
    const online=new Set();
    for(const [key,v] of views()){
      const row=identity(key,v);
      if(row)online.add(row);
    }
    const away=[];
    for(const [key,m] of members){
      if(online.has(m)||!m.contact)continue;
      const {image,invitation,...contact}=m;
      if(m.provider==='codex'&&m.kind==='managed'&&m.sessionId){
        const id='codex:mac:'+m.sessionId;
        const saved=prior(id);
        if(saved?.managedIdentity===key&&saved.cwd===m.project)contact.resumeId=id;
      }
      away.push(contact);
    }
    return away;
  }
  // A fresh, pinned CLI initially has only Mio's random window ID. Move
  // that contact to the verified native thread once the CLI accepts work.
  function bind(id,v){
    if(!v.fresh||!v.nativeThread||!v.sessionId||v.origin||v.conversation)return;
    const key=seal(id,v);
    const temporary=seal(id,{sessionId:v.sessionId,profileId:v.profileId});
    if(!v.filesBound){
      rebindFiles({id,before:temporary,after:key});
      v.filesBound=true;
    }
    if(members.has(key))return;
    const person=members.get(temporary);
    if(!person||person.thread||person.project!==project(v))return;
    const bound={...person,thread:v.nativeThread};
    store.renameMember(temporary,key,bound);
    members.delete(temporary);
    members.set(key,bound);
  }
  // The UI supplies a cropped PNG, never the user's original image or a
  // path. Its content address doubles as the same-project uniqueness key.
  function portrait(id){
    const match=[...members.values()].find(m=>m.image&&m.avatar===id);
    if(!match)fail('未找到该头像。',404);
    return Buffer.from(match.image,'base64');
  }
  function picture(avatar,image,prior){
    if(image){
      if(typeof image!=='string'||image.length>160000)fail('请选择一张小一些的图片。');
      const png=Buffer.from(image,'base64');
      if(png.length<33||png.toString('hex',0,8)!=='89504e470d0a1a0a'||
        png.toString('ascii',12,16)!=='IHDR'||png.readUInt32BE(16)!==160||png.readUInt32BE(20)!==160)
        fail('请重新选择一张图片。');
      return {avatar:'local-'+createHash('sha256').update(png).digest('hex'),image:png.toString('base64')};
    }
    if(prior?.image&&prior.avatar===avatar)return {avatar,image:prior.image};
    if(avatar&&!/^[a-z]{1,24}$/.test(avatar))fail('该头像已变化，请重新选择。',409);
    return {avatar:avatar||''};
  }
  // Add, edit or remove one member. The caller refreshes contacts and views.
  function update({id,pinned,name,avatar,position,description,image,invitedBy}){
    const v=hub(id);
    if(!v)fail('这段对话已离线。',409);
    const scope=project(v);
    if(pinned&&(!exposed(id,v)||!scope))fail(v.dialog?.fork?'请先在分支里发送第一条消息，再添加成员。':
      '请先打开一个具体的本机项目。主目录和磁盘根目录不能用作项目。');
    const current=identity(id,v);
    const strong=current?memberKey(id,v):seal(id,v);
    let invitation=current?.invitation;
    if(pinned&&invitedBy!==undefined){
      invitedBy=address(invitedBy);
      const source=hub(invitedBy);
      if(!exposed(invitedBy,source)||project(source)!==scope||seal(invitedBy,source)===strong)
        fail('邀请对话已变化，请从同一项目重新选择。');
      invitation={id:invitedBy,owner:seal(invitedBy,source)};
    }
    const person={invitation,name:clean(name,36),position:clean(position??current?.position,13),
      description:clean(description,120),...picture(avatar,image,current),project:scope,
      contact:current?.contact||randomUUID(),provider:role(id),sessionId:v.sessionId,thread:v.nativeThread||v.thread,
      kind:v.conversation?'managed':'terminal'};
    if(pinned){
      if(!person.name||/[@\n]/.test(person.name))fail('请填写方便称呼的成员名。');
      if(person.position.length>12)fail('定位最多 12 个字。');
      for(const [key,m] of members){
        if(key===id||key===strong||m.project!==scope)continue;
        if(m.name.toLowerCase()===person.name.toLowerCase())fail('项目里已有同名成员。');
        if(person.avatar&&person.avatar===m.avatar)fail('项目里已经有人使用这个头像。');
      }
    }
    store.transaction(()=>{
      for(const key of new Set([strong,id]))store.removeMember(key);
      if(pinned)store.saveMember(strong,person);
    });
    members.delete(id);members.delete(strong);
    if(pinned)members.set(strong,person);
    annotate(id,v);
  }
  // Only a member that is offline can be dropped by its card.
  function forget(contact){
    const person=inactive().find(m=>m.contact===contact);
    if(!person)fail('此成员已重新连接或已移除。请重新打开成员列表。',409);
    const [key]=[...members].find(([,m])=>m.contact===person.contact);
    store.removeMember(key);
    members.delete(key);
  }
  const has=(id,v)=>members.has(id)||!!identity(id,v);
  return {identity,fileIdentity,annotate,inviter,inactive,bind,portrait,update,forget,has};
};
