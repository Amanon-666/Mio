'use strict';

const { randomUUID } = require('node:crypto');
const { providerFailure } = require('./turn-outcome.cjs');

// Only Mio host bindings can select a gateway route. A URL supplied by the
// browser is never used to launch a process.
function sourceId(binding) {
  if (binding?.kind !== 'host_environment' || binding.modelProviderHint !== 'dual') return '';
  return /^http:\/\/127\.0\.0\.1:\d+\/n\/(api-[a-f0-9]{32})\/backend-api\/codex$/
    .exec(binding.normalizedBaseUrl)?.[1] || '';
}

// The relay accepts run IDs supplied by clients. Give each spawned process
// its own capability instead, and publish it only on its authenticated start.
function launch(runner) {
  if (process.platform !== 'darwin' || runner.hostId !== 'mac' || !runner.runId
      || process.env.DUAL_HOST_ID !== 'mac' || !process.env.DUAL_STUDIO_STATE) return null;
  const window = 'mac:' + randomUUID();
  return {
    window,
    args: require('./team-launch.cjs').prepareMcp('codex', runner.codexArgs, window),
    env: { MIO_TEAM_WINDOW: window, DUAL_STUDIO_STATE: process.env.DUAL_STUDIO_STATE,
      DUAL_SOURCE: sourceId(runner.apiBinding) },
  };
}

// A Codex tool approval is not a general MCP form. Only expose the
// collaboration calls injected into this local run, never an arbitrary prompt.
function toolApproval({serverName, environmentId, mode, _meta: meta, threadId, turnId}) {
  if (serverName !== 'mio_team' || environmentId != null || mode !== 'form'
      || meta?.codex_approval_kind !== 'mcp_tool_call') return null;
  const args = meta.tool_params || {};
  let reason;
  switch (meta.tool_name) {
    case 'mio_ask': {
      const recipients = Array.isArray(args.requests) ? args.requests.map(r => r?.to).join('、') : '';
      reason = recipients ? '收件人 ' + recipients : '收件人是当前项目的成员';
      if (args.channel || args.shared) reason += '。同一话题的成员也可查看任务和回复。';
      if (Array.isArray(args.requests) && args.requests.some(r => r?.files?.length)) reason += ' 文件仅交给各项任务指定的收件人。';
      break;
    }
    case 'mio_share':
      reason = typeof args.channel === 'string' && args.channel.startsWith('inbox:') ? '回复原任务的发起者。'
        : Array.isArray(args.to) ? '收件人 ' + args.to.join('、') : '这条消息对话题内的成员可见。';
      if (args.files?.length) reason += ' 将一并共享指定文件。';
      break;
    case 'mio_files': reason = '查看此对话可见的文件路径和流转记录'; break;
    case 'mio_file_label': reason = '更新文件的显示名称或用途，不改动文件本身'; break;
    case 'mio_peers': reason = '查看当前项目的成员'; break;
    case 'mio_state': reason = '查看当前任务的进度'; break;
    case 'mio_find': reason = '查询已共享的消息'; break;
    case 'mio_wait': reason = '接收成员的回复'; break;
    default: return null;
  }
  const sends = meta.tool_name === 'mio_ask' || meta.tool_name === 'mio_share';
  const title = sends ? '允许发送消息吗？' : meta.tool_name === 'mio_file_label' ? '允许更新文件标签吗？' : '允许这次访问吗？';
  return {threadId, turnId, serverName, title, reason, permissions: args};
}

const failed = message => Object.assign(new Error(message), { status: 409 });

const managedKey = (host, binding, thread) => ['codex', host, 'managed', binding, thread].join(':');

// Project the last successful run for the member picker. It is deliberately
// not a client. Only an authenticated live registration can accept a task.
function previous({ record, run }) {
  const fingerprint = run?.apiBinding?.bindingFingerprint;
  if (!record?.nativeThreadId || !record.cwd || !fingerprint || run.apiBinding.kind === 'unknown') return;
  return { cwd:record.cwd, managedIdentity:managedKey('mac', fingerprint, record.nativeThreadId) };
}

function create({ register, getSession, bindingFor, hasNativeWriter, available, submit }) {
  const runs = new Map();
  const starting = new Map();

  // The launch receipt names a bridge. Only the authenticated host can
  // register the final session id, which can differ from the bridge id.
  function peer(runId) {
    const run = runs.get(runId);
    if (run) return run.key;
    const wait = Promise.withResolvers();
    starting.set(runId, wait);
    const timer = setTimeout(() => wait.reject(failed('尚未确认 Codex 启动，请核对工作台。')), 45000);
    return wait.promise.finally(() => {
      clearTimeout(timer);
      starting.delete(runId);
    });
  }

  function startFailed(runId) {
    starting.get(runId)?.reject(failed('Codex 对话未能启动，请检查本机登录和模型设置。'));
  }

  function close(runId) {
    const run = runs.get(runId);
    if (!run) return;
    runs.delete(runId);
    run.pending?.reject(failed('原对话已退出或切换，任务未重发。请核对原对话。'));
    run.unregister();
  }

  function start(session, window) {
    const { hostId: host, sessionId, runId, nativeThreadId: thread } = session;
    if (host !== 'mac' || !runId || !thread || !/^mac:[a-f0-9-]{36}$/.test(window)) return;

    if (runs.has(runId)) return;
    const binding = bindingFor(session);
    if (!binding) return;
    // A Studio copy may keep the same thread id as an independent native
    // writer. Never inherit its membership or that of another API binding.
    const managedIdentity = managedKey(host, binding, thread);

    function current() {
      const s = getSession(host, sessionId);
      if (s?.sessionId !== sessionId || s.runId !== runId || s.nativeThreadId !== thread
          || !s.live || s.source !== 'managed' || s.runtime?.adapterId !== 'codex-app-server'
          || s.readOnly || bindingFor(s) !== binding) return null;
      return s;
    }

    if (!current()) return;
    const run = { key: 'codex:mac:' + sessionId, sessionId, thread, pending: null };
    const readOnly = s => s.runtime.sandboxPolicy?.type === 'readOnly'
      || ['readOnly', 'read-only'].includes(s.codexOptions?.sandboxMode);
    const isLive = () => {
      const s = current();
      return runs.get(runId) === run && !!s && !readOnly(s) && !hasNativeWriter(thread);
    };

    function ready(s = current()) {
      if (!s || runs.get(runId) !== run) return { state: 'unavailable', reason: '原对话已断开。' };
      const runtime = s.runtime;
      if (readOnly(s)) {
        return { state: 'unavailable', reason: '原对话设置为只读。' };
      }
      if (hasNativeWriter(thread)) {
        return { state: 'locked', reason: '原对话已在终端中打开，请在该终端继续。' };
      }
      if (runtime.waitingOnApproval || runtime.waitingOnUserInput) {
        return { state: 'approval', reason: '请在原对话处理待确认事项。' };
      }
      if (run.pending || runtime.externalActivity?.active || !available(s)) {
        return { state: 'busy', reason: '等待原对话空闲。' };
      }
      return { state: 'ready' };
    }

    async function turn({ prompt, question, wake, signal, progress, onModel, clientRequestId = randomUUID() }) {
      signal.throwIfAborted();
      const s = current();
      const check = ready(s);
      if (check.state !== 'ready') throw failed('未发送。' + check.reason);
      // No await between the owner check and the relay's durable enqueue.
      // Never take model, permission or API settings from an incoming task.
      const requestId = 'mio:' + clientRequestId;
      let result;
      try {
        result = submit(sessionId, {
          ...s.codexOptions, hostId: host, text: prompt, clientRequestId: requestId,
          displayText: wake ? '收到成员答复，继续处理' : question || prompt,
        });
      } catch (error) {
        // A client error is a refusal. Anything else may have been queued.
        if (!(error.status < 500)) progress('submitted');
        throw error;
      }
      if (result.cached || result.command.runId !== runId || result.clientRequestId !== requestId) {
        progress('submitted');
        if (result.cached) throw failed('这条任务已提交过，请查看原对话。');
        throw failed('无法确认投递目标，请查看原对话，避免重复发送。');
      }
      const wait = Promise.withResolvers();
      run.pending = {
        commandId: result.command.id, requestId, progress, onModel,
        resolve: wait.resolve, reject: wait.reject,
      };
      const abort = () => wait.reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      // Waiting for approval and long tool runs are not delivery failures.
      const idle = setTimeout(() => {
        if (isLive() && !available(current())) idle.refresh();
        else wait.reject(failed('未能确认原对话的结果，请查看原对话，避免重复发送。'));
      }, 30 * 60_000);
      run.pending.idle = idle;
      try {
        progress('submitted');
        return await wait.promise;
      } finally {
        clearTimeout(idle);
        clearTimeout(run.pending.provisional);
        run.pending = null;
        signal.removeEventListener('abort', abort);
      }
    }

    runs.set(runId, run);
    run.unregister = register({
      key: run.key, managedIdentity, window, host, sessionId, thread, runId,
      cwd: session.cwd, title: session.title,
      model: session.codexOptions?.model || session.runtime.model || session.effectiveSelection?.model,
      isLive, ready, turn,
    });
    if (!run.unregister) {
      runs.delete(runId);
      starting.get(runId)?.reject(failed('此 Codex 对话已被占用。'));
      return;
    }
    starting.get(runId)?.resolve(run.key);
  }

  // A fast answer may arrive before the durable session.input receipt. Match
  // every observation to the same command, request, live run and native turn.
  function observe(event) {
    if (event.hostId !== 'mac') return;
    const run = runs.get(event.runId);
    const p = run?.pending;
    if (!p || event.sessionId !== run.sessionId) return;
    if (event.type === 'session.error') {
      // The host emits session.error only when the native retry loop ends.
      // A thread-status failure can precede the provider's specific error.
      if (event.clientRequestId !== p.requestId || (p.turnId && event.turnId && p.turnId !== event.turnId)) return;
      if (event.turnId) p.turnId = event.turnId;
      const reject = () => p.reject(providerFailure('codex', event.rawMessage || event.message, event.codexError));
      if (event.provisionalSystemError) p.provisional ??= setTimeout(reject, 1500);
      else reject();
      return;
    }
    if (event.type === 'session.command_failed' || event.type === 'session.runtime_updated') {
      if (event.commandId !== p.commandId) return;
      if (event.type === 'session.command_failed') {
        if (event.operation === 'input' && event.clientRequestId === p.requestId) {
          p.reject(failed('原对话未接收任务，请在对话中查看原因。'));
        }
        return;
      }
      if (event.commandClientRequestId !== p.requestId || event.clientRequestId !== p.requestId) return;
      if (event.inputOutcome !== 'accepted') {
        p.reject(failed('尚未确认原对话是否收到任务。请核对原对话，避免重复发送。'));
        return;
      }
      const turnId = event.patch?.activeTurnId;
      if (turnId && p.turnId && p.turnId !== turnId) {
        p.reject(failed('回执与对话轮次不一致，请核对原对话。'));
        return;
      }
      if (turnId) p.turnId = turnId;
      p.idle.refresh();
      if (!p.accepted) {
        p.accepted = true;
        p.progress('working');
      }
    } else {
      if (event.clientRequestId !== p.requestId || !event.turnId || (p.turnId && event.turnId !== p.turnId)) return;
      p.idle.refresh();
      if (event.type === 'session.transcript') {
        const observation = event.assistantObservation;
        if (event.source !== 'codex-app-server' || event.speaker !== 'agent' || !event.mioFinal
            || !observation?.finalized || observation.sourceIdentity?.nativeThreadId !== run.thread
            || observation.sourceIdentity.protocolTurnId !== event.turnId) return;
        p.answer = event.text;
      } else if (event.type === 'session.diagnostic' && event.method === 'turn/completed'
          && event.source === 'codex' && event.data?.activeRuntimeChanged === true) {
        const status = event.data.status?.type || event.data.status;
        if (status !== 'completed') {
          const error = status === 'failed' && (event.data.error || event.data.status?.error);
          if (error) {
            p.reject(providerFailure('codex', error, error.codexErrorInfo));
            return;
          }
          if (p.provisional) return;
          p.reject(failed('原对话已中断或失败，请在原对话查看。'));
          return;
        }
        p.completed = true;
      } else return;
      p.turnId = event.turnId;
    }
    if (p.accepted && p.completed) {
      if (!p.answer?.trim()) {
        p.reject(failed('本轮没有可核对的最终回复，请查看原对话。'));
        return;
      }
      const model = getSession('mac', run.sessionId)?.runtime?.model;
      if (model) p.onModel?.(model);
      p.resolve(p.answer);
    }
  }

  return { start, observe, close, peer, startFailed };
}

module.exports = { launch, create, previous, toolApproval, sourceId };
