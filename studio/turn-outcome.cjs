'use strict';

// Only adapter-written descriptions may cross a team boundary.
function providerError(issueCode,message){
  return Object.assign(Error(message),{issueCode,status:409});
}

// Native diagnostics can include prompts, private paths and tool arguments.
function failure(message,code){
  const text=String(message||'');
  if(/responses[- ]lite[^\n]{0,120}parallel_tool_calls|parallel_tool_calls[^\n]{0,120}responses[- ]lite/i.test(text))
    return {code:'lite_parallel',message:'模型服务拒绝了这次请求（400）。当前通道不支持并行工具调用。请检查中转设置后再试。'};
  if(code==='contextWindowExceeded'||/context_length_exceeded|context (?:window|length).{0,28}(?:exceed|full)|maximum context length/i.test(text))
    return {code:'context',message:'上下文已满。请压缩对话，或只带上任务和结果文件开新对话。'};
  if(code==='usageLimitExceeded'||/rate_limit_exceeded|insufficient_quota|usage limit|too many requests/i.test(text))
    return {code:'quota',message:'模型服务限流或额度已用完。请查看账号池中的额度，稍后再试。'};
  if(/unauthorized|invalid_api_key|authentication_error|token_expired|not logged in/i.test(text))
    return {code:'auth',message:'当前登录已失效。请检查这段会话使用的账号。'};
  if(/model_not_found|model .*not supported/i.test(text))
    return {code:'model',message:'当前账号无法使用所选模型。请在原对话切换模型。'};
  if(/invalid_request_error|unsupported_value/i.test(text))
    return {code:'request',message:'模型服务拒绝了请求参数。请在原对话查看报错并调整模型或配置。'};
  if(/network|stream disconnected|timed out|connection (?:reset|closed)|ECONNRESET/i.test(text))
    return {code:'network',message:'连接中断。请先查看原对话和已生成的文件，避免重复执行。'};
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

module.exports={failure,providerError,recordedFailure};
