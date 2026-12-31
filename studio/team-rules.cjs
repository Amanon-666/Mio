'use strict';
// The vocabulary the team modules share: what text may cross a team boundary,
// what a request's recorded state proves, and who has been charged for it.
const {randomUUID}=require('node:crypto');
const {AsyncLocalStorage}=require('node:async_hooks');
// Set by a transport that can tell whether its reply reached the caller.
// Answers collected inside it count as returned only once it confirms.
const replyReceipt=new AsyncLocalStorage();
const fail=(message,status=409)=>{throw Object.assign(Error(message),{status})};
const names={codex:'Codex',claude:'Claude Code',agy:'Antigravity'};
const type=k=>k.split(':')[0];
const oneLine=s=>s.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]+/g,' ').trim();
// Ported from Relay internal/redact (ec7416f, BSD-3-Clause, shared/LICENSE.relay).
// Also applied to the short notes an agent deliberately publishes.
function redact(text){
  return text.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,'[已隐藏]')
    .replace(/\b(?:Mio\s+[A-Za-z0-9_-]{43}|Basic\s+[a-z0-9+\/=]{8,})\b/gi,'[已隐藏]')
    .replace(/\b(?:Cookie|Set-Cookie)\s*:[^\n\r]+/gi,'[已隐藏]')
    .replace(/\b(?:sk-|dual-api-|github_pat_|gh[pousr]_|glpat-|xox[abprs]-|AIza|Bearer\s+)[a-z0-9_.+\/=-]{8,}/gi,'[已隐藏]')
    .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g,'[已隐藏]')
    .replace(/(:\/\/[^/\s:@]+:)[^/\s@]{3,}@/g,'$1[已隐藏]@')
    // A secret is a value assigned to a name that ends with a secret word.
    // Code that merely mentions one (maxTokens=128000, tokenCount=count(x),
    // token===undefined) keeps its meaning.
    .replace(/(\b[\w.-]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)["']?\s*[:=](?!=)\s*)(?:"[^"\n]{4,}"|'[^'\n]{4,}'|(?![\d.]+(?![^\s"',;]))[^\s"',;()=]{6,}(?![(\w]))/gi,'$1[已隐藏]');
}
// Task text keeps its line breaks, so code, lists and diffs survive. Only a
// prompt typed into a terminal is folded to one line, where it is typed.
const lines=s=>s.replace(/\r\n?/g,'\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029]+/g,' ')
  .replace(/\n{3,}/g,'\n\n').trim();
function task(text){
  if(typeof text!=='string'||text.length>1800||!oneLine(text))fail('请用 1 到 1800 个字说明任务。',400);
  return redact(lines(text));
}
function question(text){
  if(typeof text!=='string'||text.length>1800||!oneLine(text))fail('请用 1 到 1800 个字说明任务。',400);
  return redact(oneLine(text));
}
function preferences({preference='',limit=12}){
  if(typeof preference!=='string'||preference.length>300)fail('分工偏好最多 300 字。',400);
  if(!Number.isInteger(limit)||limit<1||limit>60)fail('队友调用次数须为 1 到 60 的整数。',400);
  return {preference:redact(oneLine(preference)),limit};
}
const shortId=()=>randomUUID().slice(0,12);
const fileKey=files=>files?.map(f=>f.path).sort().join('\0');
function channelFor(j,key,id){
  const channel=j.channels.get(id);
  if(!channel||key!==null&&!channel.members.includes(key))fail('本窗口没有这个话题。',404);
  return channel;
}
function share(j,key,{to,ids,title,text,channel},requireOnline){
  const body=task(text);
  let room;
  if(channel!==undefined){
    room=channelFor(j,key,channel);
    if(to!==undefined||ids!==undefined||title!==undefined)fail('已有话题的范围固定，请只传 channel、text 和可选的 files。',400);
  }else{
    let members=ids;
    if(key!==null){
      if(!Array.isArray(to)||!to.length||to.length>=j.ids.length)fail('请指定本组内的共享对象。',400);
      members=[key,...to.map(label=>j.ids.find(k=>j.labels[k]===label))];
    }
    if(!Array.isArray(members)||!members.length||members.some(k=>!j.ids.includes(k))||new Set(members).size!==members.length)
      fail('请选择本组不同的在线成员。',400);
    const name=question(title);
    if(name.length>80)fail('请将话题标题缩短至 80 字。',400);
    room={id:shortId(),members,title:name,posts:[]};
  }
  requireOnline(j,room.members);
  if(channel===undefined)j.channels.set(room.id,room);
  const post={id:shortId(),from:key,text:body,at:Date.now()};
  room.posts.push(post);
  return {channel:room.id,id:post.id,members:room.members.map(k=>j.labels[k])};
}

const finished=j=>j.control.signal.aborted;
const pending=j=>j.rows.filter(r=>!r.finished);
const unconfirmed=r=>r.state==='failed'&&!r.issueCode&&(r.recovery==='verify'||r.submittedAt&&!r.acceptedAt);
// submittedAt means the task left Mio. A failure without it, or one the
// provider refused before doing any work, cannot run the same task twice.
const unsent=r=>r.state==='failed'&&!r.submittedAt&&!r.acceptedAt&&r.recovery!=='verify';
// A user's own stop is a decision, not a fault to retry.
const repeatable=r=>unsent(r)&&r.issueCode!=='stopped'||r.state==='failed'&&(r.issueCode==='lite_parallel'||r.issueCode==='model'&&!r.acceptedAt);
const unclaimed=r=>r.mail==='inbox'&&!r.acceptedAt;
// Hold a slot while waiting for a safe prompt. Charge only on submission.
const committed=j=>j.used+pending(j).filter(r=>r.flowId&&!r.submittedAt).length;
const available=j=>Math.max(0,j.limit-committed(j));
// Remember who was charged, so an undelivered task is refunded exactly once.
function charge(j,row){
  if(!row.charged){row.charged=true;j.used++}
}
function refund(j,row){
  if(row.charged){row.charged=false;j.used=Math.max(0,j.used-1)}
}
const pausedReason='已暂停发送。请用户在「往来 → 成员与设置」中选择「继续发送」。';
const limitReason='剩余调用次数不足。请用户在「往来 → 成员与设置」中调整调用上限或重置次数。不要自行开新会话。';
module.exports={replyReceipt,fail,names,type,oneLine,redact,question,task,preferences,shortId,fileKey,channelFor,share,
  finished,pending,unconfirmed,unsent,repeatable,unclaimed,committed,available,charge,refund,pausedReason,limitReason};
