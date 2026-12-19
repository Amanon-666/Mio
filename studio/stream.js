// Partial text is visual only. The relay's final transcript is always authoritative.
window.MioStream = (() => {
  const id = key => document.getElementById(key);
  const label = (zh,en) => currentLocale() === "zh-CN" ? zh : en;
  let activeKey = "", draft = null, completed = "", settling = false, observing = false, frame = 0;
  id("dual-state-button").addEventListener("click", event => {
    const busy = getSessionLaunchBusyForSession(getSelectedSession());
    if (busy?.launchObservation !== "unresolved" || busy.stage !== "startup-observation-paused") return;
    event.stopImmediatePropagation();
    recheckAcceptedManagedLaunch(busy).catch(reportError);
  }, true);

  function select(session) {
    const key = getSessionKey(session) || "";
    if (key !== activeKey) {
      activeKey = key;
      draft = null;
      completed = "";
      settling = false;
      observing = false;
    }
    return key;
  }

  const lastMessage = session => getTranscriptForSession(session).findLast(
    entry => ["user","agent","assistant"].includes(entry.speaker)
  );

  function createDraft(turnId,itemId,session) {
    const node = document.createElement("div");
    node.className = "message agent mio-reply";
    node.dataset.viewportKey = "mio-preview:" + turnId;
    const bubble = document.createElement("div");
    bubble.className = "bubble markdown-body";
    node.appendChild(bubble);
    const last = lastMessage(session);
    const previous = last && last.speaker !== "user" ? transcriptEntryIdentityKey(last) : "";
    return {node,bubble,text:"",turnId,itemId,previous};
  }

  function paint() {
    frame = 0;
    if (!draft || getSessionKey(getSelectedSession()) !== activeKey) return;
    const follow = !isTranscriptUserDetached(activeKey) && isTranscriptPinnedAcrossScrollTargets();
    renderMarkdown(draft.bubble, draft.text);
    if (!draft.node.isConnected) {
      scheduleTranscriptRender({preserveScroll:true}, 0);
    } else if (follow) {
      restoreTranscriptScrollTargetsToBottom();
    }
  }

  function receive(name, session, event) {
    const selected = getSelectedSession();
    if (!selected || getSessionKey(session) !== getSessionKey(selected)) return;
    select(selected);
    if (name === "session.rollout_progress") {
      if (selected.live) return;
      observing = event.active;
      renderRuntimePanel();
      return;
    }
    if (!selected.live || completed === event.turnId || !event.delta) return;
    if (selected.runId && event.runId && selected.runId !== event.runId) return;
    if (draft?.turnId !== event.turnId || draft?.itemId !== event.itemId) {
      if (event.offset !== 0) return;
      settling = false;
      draft = createDraft(event.turnId,event.itemId,selected);
      renderRuntimePanel();
    }
    // Full prefixes resynchronise a missed event or a new subscription. Never
    // concatenate a fragment onto a gap or append a replayed fragment twice.
    if (event.offset > draft.text.length || event.offset + event.delta.length <= draft.text.length) return;
    draft.text = draft.text.slice(0,event.offset) + event.delta;
    if (!frame) frame = requestAnimationFrame(paint);
  }

  function finish(turnId) {
    completed = turnId;
    settling = true;
    draft = null;
    const box = id("dual-state");
    if (box.classList.contains("mio-working")) box.hidden = true;
  }

  function confirm(key, payload) {
    if (key !== activeKey) return;
    if (payload.speaker === "user") {
      settling = false;
      draft = null;
    } else if (payload.speaker === "agent" || payload.speaker === "assistant") {
      if (draft && payload.turnId && payload.turnId !== draft.turnId) return;
      const turnId = payload.turnId || draft?.turnId;
      if (turnId) finish(turnId);
    }
  }

  function appendDescriptor(session, rows) {
    if (!draft || activeKey !== getSessionKey(session)) return;
    // The assistant projection can deliver the final answer before the
    // transcript SSE. Retire its preview in this same reconciliation pass.
    const last = lastMessage(session);
    if (last && last.speaker !== "user") {
      const prefix = draft.text.trim();
      const same = last.turnId ? last.turnId === draft.turnId :
        prefix && last.text.startsWith(prefix) && transcriptEntryIdentityKey(last) !== draft.previous;
      if (same) return finish(draft.turnId);
    }
    const node = draft.node;
    rows.push({key:"mio-draft|"+draft.turnId, version:draft.itemId, build:()=>node});
  }

  function progress(session, info) {
    select(session);
    const box = id("dual-state");
    const pending = getComposerSubmission(session);
    const accepted = state.codexControls.activeDraftsBySession.has(resolveComposerSessionKey(session));
    const {requests,runtime,displayActive,launchBusy,runtimeIssue} = info;
    const waiting = requests.length || runtime.phase==="waiting-approval" || runtime.phase==="waiting-user-input";
    // The final transcript and the idle runtime acknowledgement travel on
    // separate channels. Never label the just-finished turn as thinking again.
    if (settling && (pending || launchBusy || (runtime.activeTurnId && runtime.activeTurnId !== completed)
        || (!displayActive && !accepted))) settling = false;
    if (settling && !waiting && !runtimeIssue && !["disconnected","reconnecting","closed"].includes(info.runtimeState.connection)) {
      box.hidden = true;
      return;
    }
    DualView.updateProgress(session,info);
    if (launchBusy?.launchObservation === "unresolved" && launchBusy.stage === "startup-observation-paused") {
      box.hidden = false;
      box.classList.remove("mio-working");
      box.dataset.icon = "circle-alert";
      box.querySelector("i").replaceChildren(DualIcon("circle-alert"));
      id("dual-state-time").textContent = "";
      id("dual-state-word").textContent = label("会话未连接 · 重新检查", "Session not connected · Recheck");
      return;
    }
    const interrupted = ["closed","error","interrupted","idle","completed"].includes(runtime.phase);
    if (draft && !displayActive && interrupted) {
      completed = draft.turnId;
      draft = null;
      scheduleTranscriptRender({preserveScroll:true});
    }
    let text = "";
    if (!waiting && !runtimeIssue) {
      if (draft) text = label("正在回复","Writing");
      else if (pending?.stage === "confirming") text = label("等待主机确认","Confirming delivery");
      else if (launchBusy) {
        const host = getHost(launchBusy.hostId)?.label || launchBusy.hostId;
        text = launchBusy.stage === "checking-host" ? label("正在连接 ", "Connecting to ") + host
          : launchBusy.stage === "startup-reconnecting" ? label("正在重新连接 ", "Reconnecting to ") + host
          : launchBusy.stage === "startup-rechecking" ? label("正在检查会话", "Checking session")
          : launchBusy.launchMode === "resume" ? label("正在恢复对话", "Resuming conversation")
          : label("正在启动对话", "Starting conversation");
        const seconds = Math.floor((Date.now() - Date.parse(launchBusy.startedAt)) / 1000);
        id("dual-state-time").textContent = seconds > 1 ? seconds + label(" 秒", "s") : "";
      }
      else if (displayActive && session.live && !["disconnected","reconnecting","closed"].includes(info.runtimeState.connection)) {
        text = runtime.phase === "planning" ? label("正在规划","Planning")
          : runtime.phase === "running-shell-command" ? label("正在执行","Running")
          : runtime.phase === "compacting" ? label("正在整理上下文","Compacting context")
          : runtime.phase === "interrupting" ? label("正在停止","Stopping")
          : label("正在思考","Thinking");
      } else if (pending) text = label("正在发送","Sending");
      else if (accepted && session.live && info.runtimeState.connection === "connected") text = label("等待回复","Waiting for reply");
      else if (!session.live && observing) text = label("正在跟进原会话","Following native chat");
    }
    box.classList.toggle("mio-working",!!text);
    if (text) {
      if (box.hidden) {
        box.hidden=false;
        id("dual-state-time").textContent="";
        box.dataset.icon="infinity";
        box.querySelector("i").replaceChildren(DualIcon("infinity"));
      }
      id("dual-state-word").textContent=text;
    }
  }

  return {receive,confirm,progress,appendDescriptor};
})();
