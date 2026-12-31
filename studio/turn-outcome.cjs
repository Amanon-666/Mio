'use strict';

const {redactSecretText}=require('./secret-redaction.js');
const names={claude:'Claude',agy:'Antigravity',codex:'Codex'};
const kinds={busy:'busy',quota:'limit',auth:'login',network:'network',context:'context',model:'model'};

// Only adapter-written descriptions may cross a team boundary.
function providerError(issueCode,message){
  return Object.assign(Error(message),{issueCode,status:409,failure:kinds[issueCode]||'other'});
}

// When a limit ends, from whatever the provider said about it: a timestamp, a
// wait ("resets after 3h12m"), or a clock time with or without a day and zone.
function resetTime(text,value,now=Date.now()){
  const stamp=/\breset(?:s| time)?\s*(?:at\s+|[:=]\s*)?(\d{4}-\d\d-\d\d[T ]\d\d:\d\d(?::\d\d)?(?:Z|[+-]\d\d:\d\d))/i.exec(text)?.[1];
  const given=typeof value==='number'?value*(value<1e12?1000:1):Date.parse(stamp||value);
  if(Number.isFinite(given)&&given>0&&given<1e14)return given;
  const wait=/\b(?:resets?|try again)\s+(?:in|after)\s+((?:\d+(?:\.\d+)?\s*[dhms][a-z]*[\s,]*(?:and\s+)?)+)/i.exec(text)?.[1];
  if(wait){
    let ms=0;
    for(const [,n,unit] of wait.matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/gi))ms+=n*{d:86400000,h:3600000,m:60000,s:1000}[unit.toLowerCase()];
    if(ms)return now+ms;
  }
  const clock=/\b(?:resets?|reset time|try again)\s*(?:at\s+|on\s+|[:=]\s*)?(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(?:(\d{4}),?\s+)?(?:at\s+)?)?(\d{1,2})(?::(\d\d))?\s*(am|pm)?(?:\s*\(([a-z][\w/+\-]{1,60})\))?(?=\s|[,.!]|$)/i.exec(text);
  if(!clock||!clock[5]&&!clock[6])return;
  const [,month,day,year,hour,minute,half,zone]=clock;
  let parts;
  try{parts=time=>Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:zone,hourCycle:'h23',year:'numeric',month:'numeric',
    day:'numeric',hour:'numeric',minute:'numeric',second:'numeric'}).formatToParts(time).map(x=>[x.type,Number(x.value)]))}
  catch{return}
  let today;
  try{today=parts(now)}catch{return}
  const h=half?Number(hour)%12+(/pm/i.test(half)?12:0):Number(hour);
  const m=month?['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'].indexOf(month.toLowerCase()):today.month-1;
  if(m<0||h>23||Number(minute)>59)return;
  const at=(y,d)=>{
    const wall=Date.UTC(y,m,d,h,Number(minute)||0);
    let time=wall;
    // Twice, for a change of the clocks in between.
    for(let i=0;i<2;i++){const p=parts(time);time+=wall-Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second)}
    return time;
  };
  if(!month){const time=at(today.year,today.day);return time>now?time:at(today.year,today.day+1)}
  const time=at(Number(year)||today.year,Number(day));
  return year||time>now-86400000?time:at(today.year+1,Number(day));
}
// Kept with the message, so it names the day.
function onDay(time){
  const d=new Date(time);
  return d.getMonth()+1+'月'+d.getDate()+'日 '+d.getHours()+':'+String(d.getMinutes()).padStart(2,'0');
}

// A bare number is not a status. "line 429", "req-401-abc" or port 14290
// say nothing about limits or logins, so a code counts only where the text
// presents it as an HTTP or API status.
const statusIn=(text,code)=>new RegExp('(?:\\b(?:status(?:\\s*code)?|http(?:\\s*status)?|error(?:\\s*code)?|code)\\b["\'\\s:=#]*|API Error:\\s*|^\\s*)'+
  code+'(?![\\w.-])|(?<![\\w.-])'+code+'\\s+(?:too many|unauthorized|overloaded|rate)','im').test(text);

// Codex's event projection also uses this function. An undefined result
// leaves non-provider diagnostics on their existing path.
function failure(message,code,provider,reset){
  const text=String(message||'');
  const name=names[provider]||'模型服务';
  const tag=typeof code==='string'?code:Object.keys(code||{})[0];
  const status=typeof code==='number'?code:code?.httpStatusCode??
    (tag&&code?.[tag]?.httpStatusCode);
  if(/responses[- ]lite[^\n]{0,120}parallel_tool_calls|parallel_tool_calls[^\n]{0,120}responses[- ]lite/i.test(text))
    return {code:'lite_parallel',message:'模型服务拒绝了这次请求（400）。当前通道不支持并行工具调用。请检查中转设置后再试。'};
  const evidence=tag?text+' '+tag:text;
  if(status===529||statusIn(evidence,529)||/overloaded[_ -]error|(?:service|server|model) (?:is )?(?:currently )?(?:overloaded|busy)|server_overloaded|high demand/i.test(evidence))
    return {code:'busy',message:(provider?name+' 服务':name)+'繁忙，稍后重试'};
  if(tag==='contextWindowExceeded'||/context[_ ](?:length[_ ]exceeded|window.{0,36}(?:exceed|full))|maximum context length|prompt is too long|input token count.*exceeds/i.test(evidence))
    return {code:'context',message:name+' 上下文已满，压缩一下或带上结果开新对话'};
  if(status===429||statusIn(evidence,429)||/rate[-_ ]limit|insufficient_quota|usage limit|too many requests|quota (?:exceeded|exhausted)|resource[_ .]exhausted|hit your .*limit|out of extra usage/i.test(evidence)||tag==='usageLimitExceeded'){
    const resetAt=resetTime(text,reset);
    return {code:'quota',message:name+' 限流或额度已用完，'+(resetAt?onDay(resetAt)+' 恢复':'看一下额度，稍后重试'),...(resetAt&&{resetAt})};
  }
  if(/model[_ -]not[_ -](?:found|allowed|available|supported)|(?:unsupported|unknown|invalid)[_ -]model|model .{0,100}(?:not supported|not available|not found|does not exist|access denied)|unsupported (?:reasoning )?effort/i.test(evidence))
    return {code:'model',message:name+' 用不了这个模型，换一个再试'};
  if(status===401||statusIn(evidence,401)||/unauthorized|invalid_api_key|authentication[_ ](?:error|required|failed)|token_expired|(?:access |session )?token (?:has )?expired|not logged in|login required|please sign in/i.test(evidence))
    return {code:'auth',message:name+' 登录失效，重新登录后再试'};
  if(/network|stream (?:disconnected|incomplete)|timed out|connection (?:reset|closed|refused|lost)|ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|fetch failed|socket hang up|ENOTFOUND/i.test(evidence))
    return {code:'network',message:name+' 连接断了，先看上一轮和已生成的文件再试'};
  if(!provider&&/invalid_request_error|unsupported_value/i.test(text))
    return {code:'request',message:'模型服务拒绝了请求参数，打开原对话看报错，再调整模型或配置'};
}

function providerFailure(provider,error,code,reset){
  if(error?.failure)return error;
  const text=typeof error==='string'?error:error?.message||'';
  const issue=failure(text,code??error?.code,provider,reset);
  if(issue)return Object.assign(providerError(issue.code,issue.message),issue.resetAt&&{resetAt:issue.resetAt});
  const name=names[provider]||'模型服务';
  // Redact before choosing and truncating the line. Never retain a stack,
  // or publish the raw diagnostic to another member's conversation.
  const first=redactSecretText(text)
    .replace(/\b(?:set-cookie|cookie)\s*:[^\r\n]*/gi,'[已隐藏]')
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*$/i,'[已隐藏]')
    .replace(/\b(?:Mio\s+[A-Za-z0-9_-]{43}|dual-(?:api|local|studio)-[\w-]{8,}|gh[pousr]_[\w-]{8,}|github_pat_[\w-]{8,}|xox[abprs]-[\w-]{8,})\b/gi,'[已隐藏]')
    .replace(/(^|[\s"'=:(])\/(?:Users|home)\/[^/\s"']+(?=\/|\s|$)/g,'$1~')
    .split(/\r?\n/).find(line=>line.trim())?.replace(/[\p{Cc}\p{Cf}]/gu,' ').trim();
  const clue=first?.length>160?first.slice(0,159).toWellFormed()+'…':first;
  return Object.assign(providerError('provider',clue?name+' 未完成：'+clue+'。可在原对话查看详情':name+' 没有返回结果，可在原对话查看详情'),
    {privateDetail:true});
}

// A saved request id, an accepted native run, and that run's exact turn
// establish ownership. Never infer failure from silence or a later session.
function recordedFailure(history,requestId){
  const {logs,diagnostics}=history;
  const receipt=logs?.findLast(x=>x.clientRequestId===requestId&&x.deliveryStatus==='accepted');
  if(!receipt?.inputRunId||!diagnostics)return;
  const start=diagnostics.findLast(x=>x.method==='turn/start'&&x.runId===receipt.inputRunId&&x.clientRequestId===requestId);
  if(!start?.turnId)return;
  const outcome=diagnostics.findLast(x=>x.turnId===start.turnId&&x.runId===start.runId&&(
    x.kind==='error'&&x.severity==='error'||x.method==='turn/completed'&&x.data?.activeRuntimeChanged));
  if(!outcome||outcome.clientRequestId&&outcome.clientRequestId!==requestId)return;
  // A failed turn can carry its own final TurnError without a separate
  // diagnostic. A successful or interrupted turn supersedes earlier errors.
  const status=outcome.data?.status?.type||outcome.data?.status;
  const error=outcome.kind==='error'?outcome.data||outcome:status==='failed'&&outcome.data.error;
  if(!error)return;
  const issue=failure(error.message||outcome.message,error.codexErrorInfo);
  // Only reconcile a definitive rejection. A stream error can be retried
  // by the CLI, so it cannot prove the result of an interrupted session.
  if(issue?.code==='lite_parallel')return {...issue,at:Date.parse(outcome.timestamp)};
}

module.exports={failure,providerError,providerFailure,recordedFailure};
