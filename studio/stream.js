// Partial text is visual only. The relay's final transcript is always authoritative.
window.MioStream = (() => {
  const id = key => document.getElementById(key);
  const label = (zh,en) => currentLocale() === "zh-CN" ? zh : en;
  let activeKey = "", draft = null, completed = "", settling = false, observing = false, frame = 0;
  let mountedPreview, step;
  id("dual-state-button").addEventListener("click", event => {
    const busy = getSessionLaunchBusyForSession(getSelectedSession());
    if (busy?.launchObservation !== "unresolved" || busy.stage !== "startup-observation-paused") return;
    event.stopImmediatePropagation();
    recheckAcceptedManagedLaunch(busy).catch(reportError);
  }, true);

  function select(session) {
    const key = getSessionKey(session) || "";
    if (key !== activeKey) {
      // Move only the displayed assistant prefix across the editor handoff.
      // Both views still reconcile against their own authoritative transcript.
      if (draft && mountedPreview?.key === activeKey) mountedPreview.prefix = prefixOf(draft);
      activeKey = key;
      draft = step = null;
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
    return {node,bubble,text:"",turnId,itemId,runId:session.runId,previous};
  }

  function prefixOf({turnId,itemId,runId,text}) {
    return {turnId,itemId,runId,offset:0,delta:text};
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
    const paused = draft?.node.dataset.paused;
    const next = extendDraft(selected, event, draft, completed);
    if (!next) return;
    if (next !== draft || paused) {
      settling = false;
      draft = next;
      renderRuntimePanel();
    }
    if (!frame) frame = requestAnimationFrame(paint);
  }

  function extendDraft(session, event, current, done) {
    if (!session.live || done === event.turnId || !event.delta) return;
    if (session.runId && event.runId && session.runId !== event.runId) return;
    if (current?.turnId !== event.turnId || current?.itemId !== event.itemId) {
      if (event.offset !== 0) return;
      current = createDraft(event.turnId, event.itemId, session);
    }
    // Full prefixes resynchronise a missed event or a new subscription. Never
    // concatenate a fragment onto a gap or append a replayed fragment twice.
    if (event.offset > current.text.length || event.offset + event.delta.length <= current.text.length) return;
    delete current.node.dataset.paused;
    current.text = current.text.slice(0,event.offset) + event.delta;
    return current;
  }

  function finish(turnId) {
    completed = turnId;
    settling = true;
    draft = step = null;
    DualView.updateProgress(null);
  }

  function confirm(key, payload) {
    if (key !== activeKey) return;
    if (payload.speaker === "user") {
      settling = false;
      draft = step = null;
    } else if (payload.speaker === "agent" || payload.speaker === "assistant") {
      const current = draft?.turnId || getRuntimeForSession(getSelectedSession())?.activeTurnId;
      if (current && payload.turnId && payload.turnId !== current) return;
      const turnId = payload.turnId || draft?.turnId;
      if (turnId) finish(turnId);
    }
  }

  function appendDescriptor(session, rows) {
    if (!draft || activeKey !== getSessionKey(session)) return;
    // The assistant projection can deliver the final answer before the
    // transcript SSE. Retire its preview in this same reconciliation pass.
    if (isFinal(draft, lastMessage(session))) return finish(draft.turnId);
    rows.push(draftDescriptor(draft));
  }

  function isFinal(partial, last) {
    if (!last || last.speaker === "user") return false;
    const prefix = partial.text.trim();
    return last.turnId ? last.turnId === partial.turnId :
      prefix && last.text.startsWith(prefix) && transcriptEntryIdentityKey(last) !== partial.previous;
  }

  function draftDescriptor(partial) {
    return {key:"mio-draft|"+partial.turnId, isReply:true, version:partial.itemId, build:()=>partial.node};
  }

  // Read-only panes keep their own render window, never the editor's selection,
  // unread cursor, transcript cache or pending user submissions.
  function preview(log, visibleReply, changed) {
    let session, group, subscribed, visible = false, key = "", streamKey = "", watch;
    let rows = [], incoming, partial, done = "", pending = 0, dirty = false, pinned = true;
    let shown = "", issue = "";
    const handoff = {};

    function draw() {
      pending = 0;
      if (!key) return;
      if (dirty) {
        dirty = false;
        const messages = rows.filter(row => visibleReply(row) || (!row.text && row.files?.length && row.speaker === "user"));
        const {renderedTranscript, hiddenTranscriptCount} = selectTranscriptRenderWindow(
          messages, TRANSCRIPT_RENDER_WINDOW, {enforceBudget:true}
        );
        const descriptors = renderedTranscript.map((entry, i) => transcriptMessageDescriptor(
          session, entry, {fullEntryIndex:hiddenTranscriptCount+i}
        ));
        if (partial) descriptors.push(draftDescriptor(partial));
        if (issue) descriptors.push({key:"preview-error", version:issue, build() {
          const note = document.createElement("small");
          note.textContent = label("部分消息暂时无法加载", "Some messages could not be loaded");
          note.title = issue;
          return note;
        }});
        reconcileTranscriptChildren(log, descriptors);
      }
      if (partial) renderMarkdown(partial.bubble, partial.text, session);
      if (pinned) log.scrollTop = log.scrollHeight;
    }

    function schedule(reconcile = true) {
      dirty ||= reconcile;
      if (!pending) pending = requestAnimationFrame(draw);
    }

    function append(entries, name, payload) {
      if (name === "session.transcript_removed") {
        return entries.filter(row => row.speaker !== "user" || row.clientRequestId !== payload.clientRequestId);
      }
      return dedupeTranscript([...entries, payload]);
    }

    async function refresh() {
      // Subscribe first. Replay only events that arrived during this snapshot,
      // so a late detail response can neither lose a reply nor revive a removal.
      const queue = incoming = [];
      try {
        const params = new URLSearchParams({hostId:session.hostId});
        if (!session.live && !state.fullTranscriptLoaded.has(key)) params.set("full","1");
        const detail = await fetchSharedSessionDetail(session, params);
        if (queue !== incoming) return;
        issue = "";
        rows = dedupeTranscript(detail.transcript);
        for (const [name, payload] of queue) rows = append(rows, name, payload);
        if (partial && isFinal(partial, rows.at(-1))) {
          done = partial.turnId;
          partial = null;
        }
        schedule();
      } catch (error) {
        if (queue !== incoming) return;
        issue = error.message;
        schedule();
      } finally {
        if (queue === incoming) incoming = null;
      }
    }

    function receive(name, event) {
      if (!key || document.hidden) return;
      if (name === "stream.reset") return refresh();
      if (name === "session.reply_preview") {
        const next = extendDraft(session, event, partial, done);
        if (!next) return;
        schedule(next !== partial);
        partial = next;
        return;
      }
      if (name === "session.runtime_updated") {
        if (!partial || (event.runId && session.runId && event.runId !== session.runId)) return;
        done = partial.turnId;
        partial = null;
      } else {
        incoming?.push([name, event]);
        rows = append(rows, name, event);
        if (name === "session.transcript") {
          if (event.speaker === "user") partial = null;
          else if (!partial || !event.turnId || event.turnId === partial.turnId) {
            done = event.turnId || partial?.turnId || done;
            partial = null;
          }
        }
      }
      schedule();
    }

    function sync() {
      const next = visible && session && !document.hidden && !log.hidden ? getSessionKey(session) : "";
      const stream = subscribed ? next : "";
      // Native history needs a host-side tail. A distinct view on v2 hosts
      // leaves the primary editor's watch intact. Managed chats already push.
      if (stream && !session.live && getHost(session.hostId)?.capabilities?.sessionWatchV2) {
        watch ||= RemoteCodexSessionWatch.createSelectedSessionWatchController({
          clientId:getWatchClientId(), viewId:"pane-"+crypto.randomUUID(), renewAfterMs:SESSION_WATCH_RENEW_MS,
          sendWatch:sendSelectedSessionWatch, sendUnwatch:sendSelectedSessionUnwatch
        });
        watch.renewIfDue(session);
      } else if (watch?.desiredKey) watch.clear({silent:true});
      if (streamKey !== stream) {
        streamKey = stream;
        changed();
      }
      if (key === next) return;
      key = next;
      partial?.node.remove();
      incoming = partial = null;
      done = "";
      cancelAnimationFrame(pending);
      pending = 0;
      if (!key) return;
      if (shown !== key || handoff.key === key) {
        const cached = getTranscriptForSession(session);
        if (shown !== key || cached.length) rows = cached;
        shown = key;
        issue = "";
        if (!rows.length) rows = [
          {speaker:"user",text:group.latestUserMessage},
          {speaker:"assistant",text:group.latestAgentMessage}
        ].filter(visibleReply);
        if (handoff.key === key && handoff.prefix) {
          const next = extendDraft(session, handoff.prefix, null, done);
          if (next && !isFinal(next, rows.at(-1))) partial = next;
        }
        handoff.key = handoff.prefix = null;
      }
      schedule();
      if (!stream) refresh();
    }

    const resize = new ResizeObserver(([{contentRect}]) => {
      visible = contentRect.width > 0 && contentRect.height > 0;
      sync();
      if (key && pinned) log.scrollTop = log.scrollHeight;
    });
    resize.observe(log);
    document.addEventListener("visibilitychange", sync);
    log.addEventListener("scroll", () => {
      if (key && log.clientHeight) pinned = isTranscriptPinnedToBottom(log);
    });
    log.addEventListener("click", event => {
      const button = event.target.closest("[data-copy-text]");
      if (button) copyTextToClipboard(button.dataset.copyText).then(() => flashCopyButton(button)).catch(reportError);
    });
    return {
      get key() { return streamKey; },
      update(next, context, subscribe) {
        const changedSummary = !subscribe && key && (group?.latestUserMessage !== context?.latestUserMessage ||
          group?.latestAgentMessage !== context?.latestAgentMessage);
        const previous = key;
        if (!next) {
          if (partial && !draft && !isFinal(partial, lastMessage(session))) {
            MioStream.receive("session.reply_preview", session, prefixOf(partial));
          }
          handoff.key = getSessionKey(session);
          mountedPreview = handoff;
        } else if (mountedPreview === handoff) mountedPreview = null;
        session = next;
        group = context;
        subscribed = subscribe;
        sync();
        if (changedSummary && key === previous) refresh();
      },
      receive,
      close() {
        resize.disconnect();
        if (mountedPreview === handoff) mountedPreview = null;
        document.removeEventListener("visibilitychange", sync);
        session = null;
        sync();
      }
    };
  }

  const inactive = new Set(["idle","starting","opening-thread","queued-turn","submitting-turn",
    "terminal-settling","settling","stopping","ending","interrupting","runtime-unknown","retrying","reconnecting"]);
  const lost = connection => ["reconnecting","disconnected","closed"].includes(connection);
  const offline = session => document.documentElement.classList.contains("mio-reconnecting")
    || navigator.onLine === false || getHost(session.hostId)?.online === false;
  const waiting = runtime => runtime.waitingOnApproval || runtime.waitingOnUserInput
    || runtime.phase==="waiting-approval" || runtime.phase==="waiting-user-input";

  function running(session, runtime = getRuntimeForSession(session) || session.runtime || {}) {
    const selected=getSessionKey(session)===activeKey;
    const channel=selected && getStreamStatusForSession(session)?.connection;
    return session.live && runtimeIsActive(runtime) && sessionRuntimeBelongsToLiveRun(session,runtime)
      && !lost(channel) && channel!=="connecting"
      && !(runtime.externalActivity?.active && !runtime.activeTurnId)
      && !inactive.has(runtime.phase) && !offline(session) && !lost(runtime.connection)
      && !waiting(runtime) && !getRequestsForSession(session).some(r=>r.status==="pending")
      && !runtimeIssuePresentation(runtime) && getComposerSubmission(session)?.stage!=="confirming"
      && !(selected && settling && completed===runtime.activeTurnId);
  }

  // Read only the activity segment already reconciled for this turn. Never
  // surface reasoning text, command arguments, tool payloads or full paths.
  function matchesTurn(entry,runtime) {
    if (!entry || (entry.runId && runtime.runId && entry.runId!==runtime.runId)) return false;
    if (entry.clientRequestId && runtime.clientRequestId && entry.clientRequestId!==runtime.clientRequestId) return false;
    if (entry.turnId && runtime.activeTurnId) return entry.turnId===runtime.activeTurnId;
    return !!runtime.clientRequestId && entry.clientRequestId===runtime.clientRequestId;
  }

  function turnStartedAt(session,runtime) {
    // The upstream UI derives turnStartedAt and busyStartedAt from updatedAt
    // on a fresh snapshot. Reconnecting is not a new turn.
    const user=getLatestUserTranscriptEntry(session);
    if (matchesTurn(user,runtime) && user.timestamp) return user.timestamp;
    if (runtime.pendingClientRequestId && runtime.clientRequestId
        && runtime.pendingClientRequestId!==runtime.clientRequestId) return null;
    return runtime.queuedInputAt || null;
  }

  function activity(session,segment,runtime={}) {
    if (getSessionKey(session)!==getSessionKey(getSelectedSession())) return;
    select(session);
    step=null;
    if (!running(session,runtime)) return;
    const entry=segment.entries?.findLast(row=>matchesTurn(row,runtime));
    if (!entry) return;
    const kind=DualActivity.category(entry);
    if (DualActivity.statusOf(entry,kind,true)!=="running") return;
    let title=kind==="reasoning"?label("正在思考","Thinking")
      :kind==="plan"?label("正在规划","Planning"):DualActivity.itemLabel({kind,entry});
    if (!title) return;
    if (kind==="file" && entry.fileChanges?.length===1) {
      const name=entry.fileChanges[0].path?.split(/[\\/]/).pop();
      if (name && /^[\p{L}\p{N} ._()+-]{1,72}$/u.test(name)) title+=" · "+DualActivity.mask(name);
    }
    step={turnId:entry.turnId,clientRequestId:entry.clientRequestId,runId:entry.runId,title};
  }

  function action(runtime) {
    if (draft && !draft.node.dataset.paused) return label("正在回复","Writing");
    if (matchesTurn(step,runtime)) return step.title;
    switch (runtime.phase) {
      case "planning": return label("正在规划","Planning");
      case "running-shell-command": return label("正在执行命令","Running a command");
      case "compacting": return label("正在整理上下文","Compacting context");
      case "reviewing": return label("正在审查","Reviewing");
      case "thinking": return label("正在思考","Thinking");
      default: return label("正在处理","Working");
    }
  }

  function progress(session,info) {
    select(session);
    const pending=getComposerSubmission(session);
    const accepted=state.codexControls.activeDraftsBySession.has(resolveComposerSessionKey(session));
    const {requests,runtime,launchBusy,runtimeIssue,runtimeState}=info;
    const show=(status,icon,startedAt)=>DualView.updateProgress(session,{status,icon,startedAt});
    const active=runtimeIsActive(runtime);
    // The final transcript may arrive before the server's idle event.
    if (settling && (pending || launchBusy || !active
        || (runtime.activeTurnId && runtime.activeTurnId!==completed))) settling=false;
    const terminal=RemoteCodexSessionRuntimeState.terminalState(runtime);
    const down=offline(session) || (session.live && !terminal && (lost(runtimeState.connection)
      || lost(runtime.connection) || runtime.phase==="reconnecting"));
    const connecting=session.live && runtimeState.connection==="connecting";
    if (down || connecting) {
      // Preserve the last prefix for delta reconciliation, but a stale action
      // or cursor must not look live while waiting for the next event.
      if (draft) draft.node.dataset.paused="true";
      step=null;
      observing=false;
      if (down || active) return show(down ? label("正在重新连接","Reconnecting")
        : label("正在连接","Connecting"),"network");
    }
    const ended=!active && (runtime.phase==="idle" || terminal);
    if (draft && (ended || (runtime.activeTurnId && runtime.activeTurnId!==draft.turnId)
        || (draft.runId && session.runId && draft.runId!==session.runId))) {
      completed=draft.turnId;
      draft=null;
      scheduleTranscriptRender({preserveScroll:true});
    }
    if (ended) step=null;
    if (launchBusy?.launchObservation==="unresolved" && launchBusy.stage==="startup-observation-paused")
      return show(label("会话未连接 · 重新检查","Session not connected · Recheck"),"circle-alert");
    if (waiting(runtime) || requests.length)
      return show(runtime.waitingOnUserInput || runtime.phase==="waiting-user-input"
        ?label("等你回答","Waiting for your answer"):label("等你确认","Waiting for approval"),"circle-alert");
    if (launchBusy) {
      const host=getHost(launchBusy.hostId)?.label || launchBusy.hostId;
      return show(launchBusy.stage==="checking-host" ? label("正在连接 ","Connecting to ")+host
        : launchBusy.stage==="startup-reconnecting" ? label("正在重新连接 ","Reconnecting to ")+host
        : launchBusy.stage==="startup-rechecking" ? label("正在检查会话","Checking session")
        : launchBusy.launchMode==="resume" ? label("正在恢复对话","Resuming conversation")
        : label("正在启动对话","Starting conversation"),"history",launchBusy.startedAt);
    }
    if (pending?.stage==="confirming") return show(label("等待主机确认","Confirming delivery"));
    if (pending?.stage==="preparing" || pending?.stage==="submitting") return show(label("正在发送","Sending"));
    if (runtimeIssue && session.live) return show(label("查看异常","Review issue"),"circle-alert");
    if (settling) return show("");
    if (running(session,runtime)) {
      return show(action(runtime),"codex",turnStartedAt(session,runtime));
    }
    if (observing || (session.live && (info.displayActive && !active || runtime.externalActivity?.active && !runtime.activeTurnId)))
      return show(label("正在跟进原会话","Following native chat"));
    if (session.live && active) {
      if (runtime.phase==="queued-turn") return show(label("已排队","Queued"));
      if (runtime.phase==="retrying") return show(label("正在重试","Retrying"));
      if (["stopping","interrupting"].includes(runtime.phase)) return show(label("正在停止","Stopping"));
      if (["terminal-settling","settling","ending"].includes(runtime.phase)) return show(label("正在收尾","Finishing"));
      return show(label("等待主机确认","Waiting for the host"));
    }
    if (pending || (accepted && session.live)) return show(label("等待回复","Waiting for reply"));
    show("");
  }


  return {receive,confirm,progress,activity,running,turnStartedAt,appendDescriptor,preview};
})();
