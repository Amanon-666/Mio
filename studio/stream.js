// Wire offsets count UTF-16 units, independently of what has been painted.
// Spread a burst over roughly one observed packet interval. A slow frame,
// returning to the tab or replaying a large prefix catches up immediately.
window.MioReplyText = (() => {
  const graphemes = new Intl.Segmenter(undefined, {granularity:"grapheme"});
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  return function(write) {
    let text = "", shown = 0, last = 0, painted = 0, until = 0, cadence = 80;
    function set(next, snapshot = false) {
      const now = performance.now();
      if (last && now - last < 350) cadence = cadence * .4 + (now - last) * .6;
      if (shown === text.length) painted = now - 8;
      if (snapshot) shown = 0;
      text = next;
      until = snapshot || document.hidden || reduced.matches || next.length - shown > 512
        ? 0 : now + Math.min(132, Math.max(26, cadence * .91));
      last = now;
    }
    function draw() {
      if (shown === text.length) return false;
      const now = performance.now();
      let end = text.length;
      if (now < until && !reduced.matches && now - painted < 100) {
        const tail = text.slice(shown);
        const n = Math.max(0, Math.ceil(tail.length * (now - painted) / (until - painted)) - 1);
        const {index,segment} = graphemes.segment(tail).containing(n);
        end = shown + index + segment.length;
      }
      write(text.slice(shown,end), text, end);
      shown = end;
      painted = now;
      return shown < text.length;
    }
    return {set,draw,get text(){return text},get pending(){return shown!==text.length}};
  };
})();

// Preserve settled paragraphs and their interactive code blocks. Reuse the
// regular sanitized renderer for rich text, and append plain prose in place.
// Final transcript rendering always uses the complete, authoritative source.
window.MioLiveMarkdown = function(container, session) {
  const closes=(line,fence)=>{
    const mark=line.match(/^ {0,3}(`{3,}|~{3,})[ \t]*$/m)?.[1];
    return !!mark&&mark[0]===fence[0]&&mark.length>=fence.length;
  };
  // Code still being written is the one block that gets long while it is on
  // screen. Once drawn, new text is added to it instead of drawing it again.
  let code;
  function writing(source){
    let fence='',from=0;
    for(const line of source.matchAll(/.*(?:\n|$)/g)){
      if(!line[0])break;
      const mark=line[0].match(/^ {0,3}(`{3,}|~{3,})/)?.[1];
      if(!mark)continue;
      if(!fence){fence=mark;from=line[0].startsWith(mark)&&line[0].endsWith('\n')?line.index+line[0].length:0}
      else if(closes(line[0],fence))fence='';
    }
    // An open formula may yet turn out to hold what looks like code.
    if((source.slice(0,from).match(/\$\$/g)?.length||0)%2)return;
    const card=fence&&from&&block.lastElementChild,el=card&&card.matches('.markdown-code-card')&&card.querySelector(':scope>pre>code');
    // The renderer has the last word on what is code.
    if(el&&el.textContent===source.slice(from))return {el,from,length:source.length,copy:card.querySelector('.markdown-copy-code')};
  }
  const leaves=source=>/^ {0,3}(?:`{3,}|~{3,})/m.test(source.slice(source.lastIndexOf('\n',code.length-1)+1));
  function extend(source){
    // The renderer rewrites these, so the page would no longer match the source.
    if(/[\r\0]/.test(source.slice(code.length)))return false;
    if(leaves(source))return false;
    const text=source.slice(code.from);
    MioCode.grow(code.el,text);
    code.copy.dataset.copyText=text;
    code.length=source.length;
    return true;
  }
  // "[doc][r]" may be explained by "[r]: address" anywhere in the reply, so
  // from the first such line on, the text is always drawn as a whole. The
  // parser decides, as soon as the colon is there and before the address is.
  function defines(text,from){
    const first=text.indexOf(']:',from),last=text.lastIndexOf(']:');
    if(first<0||!/^[ \t]*(?:(?:>|[-+*]|\d+[.)])[ \t]*)*\[/m.test(text.slice(text.lastIndexOf('\n\n',first)+1,last+2)))return false;
    return [...new Set([first,last])].some(at=>{
      const env={};
      (grammar??=globalThis.markdownit()).parse(text.slice(start,at+2)+' x',env);
      return Object.keys(env.references||{}).length>0;
    });
  }
  let grammar;
  function settledLength(text){
    let end=0,fence='',edge=false,math=false;
    for(const line of text.matchAll(/.*(?:\n|$)/g)){
      if(!line[0])break;
      const mark=line[0].match(/^ {0,3}(`{3,}|~{3,})/)?.[1],next=line.index+line[0].length;
      if(mark){
        if(!fence){fence=mark;edge=!math&&line[0].startsWith(mark)}
        else if(closes(line[0],fence)){
          fence='';
          // Code at the margin belongs to no list or quote, so it ends here.
          if(edge&&line[0].endsWith('\n'))end=next;
        }
      }
      if(!fence&&(line[0].match(/\$\$/g)?.length||0)%2)math=!math;
      // A blank line can still sit inside a list, quote or indented block.
      if(!fence&&!math&&!line[0].trim()&&/^(?:#{1,6} |[^\s>*+\-\d|`~$\\])/.test(text.slice(next)))end=next;
    }
    return end;
  }
  let start = 0, whole = false, block, plain;
  function render(source, done) {
    if (code && !done && extend(source)) return;
    code = null;
    if (!block) {
      block = document.createElement("div");
      block.className = "mio-live-tail";
      container.append(block);
    }
    if (!done && !source.includes(':codex-file-citation{') && !/[\n\x60*~_[\]<>|#$\\]|^(?:[-+>]|\d+[.)])(?:\s|$)/.test(source)) {
      if (!plain) {
        plain = document.createTextNode("");
        const p = document.createElement("p");
        p.append(plain);
        block.replaceChildren(p);
      }
      plain.appendData(source.slice(plain.length));
    } else {
      plain = null;
      renderMarkdown(block, source, session);
      if (!done) code = writing(source);
    }
    if (done) {
      block.replaceWith(...block.childNodes);
      block = null;
    }
  }
  return MioReplyText((delta,text,end) => {
    if (end === delta.length) {
      container.replaceChildren();
      block = plain = code = null;
      start = 0;
      whole = false;
    }
    if (!whole && !(code && !leaves(text.slice(start,end))) && defines(text.slice(0,end),Math.max(start,end-delta.length-2))) {
      container.replaceChildren();
      block = plain = code = null;
      start = 0;
      whole = true;
    }
    // Wait for the next line before splitting: a blank can be followed
    // by the rest of the same list, quote or fenced code block.
    if (!whole && text.slice(Math.max(start,end-delta.length-2),end).includes("\n\n")) {
      const done = settledLength(text.slice(start,end));
      if (done) {
        render(text.slice(start,start+done),true);
        start += done;
        code = null;
      }
    }
    if (start < end) render(text.slice(start,end),false);
  });
};

// Partial text is visual only. The relay's final transcript is always authoritative.
window.MioStream = (() => {
  const id = key => document.getElementById(key);
  const label = (zh,en) => currentLocale() === "zh-CN" ? zh : en;
  let activeKey = "", draft = null, completed = "", settling = false, observing = false, frame = 0;
  let mountedPreview, step, logVisible = true;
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
    const flow=MioLiveMarkdown(bubble,session);
    return {node,flow,get text(){return flow.text},turnId,itemId,runId:session.runId,previous};
  }

  function prefixOf({turnId,itemId,runId,text}) {
    return {turnId,itemId,runId,offset:0,delta:text};
  }

  // The editor can be covered by another conversation or by a stacked tab
  // that keeps its full layout size. Keep receiving deltas in either case.
  function updatePainting(visible = logVisible) {
    logVisible = visible;
    if (!visible || mountedPreview?.painting === false) {
      if (frame) cancelAnimationFrame(frame);
      frame = 0;
    } else if (!frame && draft?.flow.pending) frame = requestAnimationFrame(paint);
  }

  function paint() {
    frame = 0;
    if (!draft || getSessionKey(getSelectedSession()) !== activeKey) return;
    const follow = !isTranscriptUserDetached(activeKey) && isTranscriptPinnedAcrossScrollTargets();
    if (draft.flow.draw()) frame = requestAnimationFrame(paint);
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
    const prior = draft?.text.length;
    const next = extendDraft(selected, event, draft, completed);
    if (!next) return;
    if (next === draft && !paused && event.offset === prior) window.MioComposer?.codexOutput?.(event.delta);
    if (next !== draft || paused) {
      settling = false;
      draft = next;
      renderRuntimePanel();
    }
    updatePainting();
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
    const correction = event.offset < current.text.length && !event.delta.startsWith(current.text.slice(event.offset));
    current.flow.set(current.text.slice(0,event.offset) + event.delta, correction);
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
  function preview(log, visibleReply, changed, terminal) {
    let session, group, subscribed, visible = false, key = "", streamKey = "", watch;
    let rows = [], activities = [], incoming, partial, done = "", pending = 0, dirty = false, pinned = true;
    let shown = "", issue = "", current = false, resumeAt;
    const handoff = {painting:true};
    let lastUsage;
    function usage(runtime) {
      if (!streamKey || !terminal?.usage || terminal.history || !runtime) return;
      if (runtime.runId && session.runId && runtime.runId !== session.runId) return;
      const {tokenUsage, mioMetrics} = runtime;
      if (!tokenUsage && !mioMetrics) return;
      if (lastUsage?.at !== undefined && !(mioMetrics?.at >= lastUsage.at)) return;
      lastUsage = mioMetrics || tokenUsage;
      terminal.usage({tokenUsage, mioMetrics});
    }

    function draw() {
      pending = 0;
      if (!key) return;
      if (dirty) {
        dirty = false;
        const messages = rows.filter(row => visibleReply(row) || (!row.text && row.files?.length && row.speaker === "user"));
        // A reader can be several pages above the default window after
        // explicitly loading earlier replies in the shared editor.
        const limit = !terminal && state.transcriptVisibleLimits.get(key);
        const {renderedTranscript, hiddenTranscriptCount} = selectTranscriptRenderWindow(
          messages, limit || TRANSCRIPT_RENDER_WINDOW, {enforceBudget:true, preserveRequestedLimit:!!limit}
        );
        const descriptors = [];
        const segments = !terminal?.history && new Map(buildThinkingEntriesForSession(session, {
          transcriptEntries:renderedTranscript, diagnostics:activities,
        }).map(segment=>[segment.anchor,segment]));
        for (const [i,entry] of renderedTranscript.entries()) {
          descriptors.push(transcriptMessageDescriptor(session,entry,{fullEntryIndex:hiddenTranscriptCount+i}));
          const segment = segments && segments.get(entry);
          if (segment) descriptors.push(thinkingMessageDescriptor(session,segment,{},{}));
        }
        if (partial) descriptors.push(draftDescriptor(partial));
        if (issue) descriptors.push({key:"preview-error", version:issue, build() {
          const note = document.createElement("small");
          note.textContent = label("部分消息暂时无法加载", "Some messages could not be loaded");
          note.title = issue;
          return note;
        }});
        reconcileTranscriptChildren(log, descriptors);
      }
      if (partial?.flow.draw()) schedule(false);
      if (pinned) log.scrollTop = log.scrollHeight;
      else if (resumeAt && rows.length) {
        if (!restoreViewportAnchor(log, resumeAt.anchor)) log.scrollTop = resumeAt.offset;
        resumeAt = null;
      }
    }

    function schedule(reconcile = true) {
      dirty ||= reconcile;
      if (handoff.painting && !pending) pending = requestAnimationFrame(draw);
    }

    function append(entries, name, payload) {
      if (name === "session.transcript_removed") {
        return entries.filter(row => row.speaker !== "user" || row.clientRequestId !== payload.clientRequestId);
      }
      return dedupeTranscript([...entries, payload]);
    }

    async function refresh() {
      if (terminal && current) return;
      current = true;
      // Subscribe first. Replay only events that arrived during this snapshot,
      // so a late detail response can neither lose a reply nor revive a removal.
      const previousUsage = lastUsage;
      const queue = incoming = [];
      try {
        const params = new URLSearchParams({hostId:session.hostId});
        if (!session.live && !state.fullTranscriptLoaded.has(key)) params.set("full","1");
        const detail = await (terminal?.history ? terminal.history() : fetchSharedSessionDetail(session, params));
        if (queue !== incoming) return;
        issue = "";
        if (previousUsage === lastUsage) usage(detail.runtime);
        rows = terminal?.history ? detail.transcript : dedupeTranscript(detail.transcript);
        activities = terminal?.history ? [] : prepareDiagnostics(
          (detail.diagnostics||[]).filter(isThinkingActivityDiagnostic),
          (state.diagnostics.get(key)||[]).filter(isThinkingActivityDiagnostic),
        ).entries;
        for (const [name, payload] of queue) rows = append(rows, name, payload);
        if (partial && isFinal(partial, rows.at(-1))) {
          done = partial.turnId;
          partial = null;
        }
        schedule();
      } catch (error) {
        if (queue !== incoming) return;
        current = false;
        issue = error.message;
        schedule();
      } finally {
        if (queue === incoming) incoming = null;
      }
    }

    function receive(name, event) {
      if (!key || document.hidden) return;
      if (name === "stream.reset") {
        // A new subscriber gets its snapshot when the subscription is ready.
        // Only invalidate an idle terminal if an existing stream lost events.
        if (event?.reason === "cursor_missing") return;
        current = false;
        return refresh();
      }
      if (name === "session.reply_preview") {
        const next = extendDraft(session, event, partial, done);
        if (!next) return;
        schedule(next !== partial);
        partial = next;
        return;
      }
      if (name === "session.runtime_updated") {
        if (event.runId && session.runId && event.runId !== session.runId) return;
        if (event.usage) {
          usage(event.usage);
          if (event.busy !== false) return;
        }
        if (!partial) return;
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
      if (incoming || document.hidden) current = false;
      key = next;
      lastUsage = null;
      partial?.node.remove();
      incoming = partial = null;
      done = "";
      cancelAnimationFrame(pending);
      pending = 0;
      if (!key) return;
      if (resumeAt?.key && resumeAt.key !== key) {
        resumeAt = null;
        pinned = true;
      }
      if (shown !== key || handoff.key === key) {
        activities = terminal?.history ? [] : (state.diagnostics.get(key)||[]).filter(isThinkingActivityDiagnostic);
        const cached = terminal?.history ? [] : getTranscriptForSession(session);
        if (shown !== key || cached.length) rows = cached;
        shown = key;
        issue = "";
        if (!rows.length) rows = [
          {speaker:"user",text:group.latestUserMessage},
          {speaker:"assistant",text:group.latestAgentMessage}
        ].filter(visibleReply);
        if (handoff.key === key && handoff.prefix) {
          const next = extendDraft(session, handoff.prefix, null, done);
          if (next && !isFinal(next, rows.at(-1))) {
            partial = next;
            partial.flow.set(partial.text, true);
          }
        }
        handoff.key = handoff.prefix = null;
      }
      schedule();
      if (!stream) refresh();
    }

    // Only visible terminal conversations need a snapshot. Coalesce a burst
    // of PTY writes and keep the trailing update if one arrives during a read.
    let nextRead;
    function invalidate() {
      // When hidden, just remember that output changed. An idle round-trip
      // between the same terminal and chat must not reread a large log.
      current = false;
      if (!key || !terminal?.history || nextRead) return;
      nextRead = setTimeout(() => {
        nextRead = 0;
        if (!key) return;
        if (incoming) invalidate();
        else refresh();
      }, 400);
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
      // Carry the editor's reading point across a hidden tab until its
      // transcript actually paints. A following editor stays at the tail.
      get resumeAt() { return resumeAt; },
      set resumeAt(position) {
        resumeAt = position;
        pinned = !position;
      },
      setPainting(value) {
        handoff.painting = value;
        if (mountedPreview === handoff) updatePainting();
        if (!value) {
          cancelAnimationFrame(pending);
          pending = 0;
        } else if (key && (dirty || partial)) schedule(false);
      },
      update(next, context, subscribe) {
        const changedSummary = !subscribe && key && (group?.latestUserMessage !== context?.latestUserMessage ||
          group?.latestAgentMessage !== context?.latestAgentMessage);
        const previous = key;
        if (!next) {
          if (partial && !draft && !isFinal(partial, lastMessage(session))) {
            MioStream.receive("session.reply_preview", session, prefixOf(partial));
          }
          handoff.key = getSessionKey(session);
        }
        if (!next || mountedPreview === handoff) {
          mountedPreview = next ? null : handoff;
          updatePainting();
        }
        session = next;
        group = context;
        subscribed = subscribe;
        sync();
        if (changedSummary && key === previous) refresh();
      },
      receive, invalidate,
      hydrate() { if (key && !incoming) refresh(); },
      renew() { if (streamKey && watch) watch.renewIfDue(session); },
      close() {
        clearTimeout(nextRead);
        resize.disconnect();
        if (mountedPreview === handoff) {
          mountedPreview = null;
          updatePainting();
        }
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
    const users=liveThinkingUsers(session,getLatestUserTranscriptEntry(session));
    if (users[0]?.timestamp && users.some(user=>matchesTurn(user,runtime))) return users[0].timestamp;
    if (runtime.pendingClientRequestId && runtime.clientRequestId
        && runtime.pendingClientRequestId!==runtime.clientRequestId) return null;
    return runtime.queuedInputAt || null;
  }

  function activity(session,segment,runtime={},detail) {
    if (getSessionKey(session)!==getSessionKey(getSelectedSession())) return;
    select(session);
    step=null;
    if (!running(session,runtime)) return;
    const entry=segment.entries?.findLast(row=>matchesTurn(row,runtime));
    if (!entry) return;
    const kind=DualActivity.category(entry);
    step={turnId:entry.turnId,clientRequestId:entry.clientRequestId,runId:entry.runId,kind,detail};
    if (DualActivity.statusOf(entry,kind,true)!=="running") return;
    let title=kind==="reasoning"?label("正在思考","Thinking")
      :kind==="plan"?label("正在规划","Planning"):DualActivity.itemLabel({kind,entry});
    if (!title) return;
    if (kind==="file" && entry.fileChanges?.length===1) {
      const name=entry.fileChanges[0].path?.split(/[\\/]/).pop();
      if (name && /^[\p{L}\p{N} ._()+-]{1,72}$/u.test(name)) title+=" · "+DualActivity.mask(name);
    }
    step.title=title;
  }

  function action(runtime) {
    if (draft && !draft.node.dataset.paused) return label("正在回复","Writing");
    if (step?.title && matchesTurn(step,runtime)) return step.title;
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
    const show=(status,icon,startedAt,tone)=>{
      const current=icon==="codex"&&matchesTurn(step,runtime)?step:null;
      current?.detail?.tick?.();
      const tool=!!current?.title&&!draft&&current.kind!=="reasoning"&&current.kind!=="plan";
      DualView.updateProgress(session,{status,icon,startedAt,tone,tool,activity:current?.detail});
    };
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
        : label("正在连接","Connecting"),"network",null,"offline");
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
      return show(label("对话未连接 · 重新检查","Session not connected · Recheck"),"circle-alert");
    if (waiting(runtime) || requests.length)
      return show(runtime.waitingOnUserInput || runtime.phase==="waiting-user-input"
        ?label(MioStatus.prompt("question"),"Waiting for your answer"):label(MioStatus.prompt("approval"),"Waiting for approval"),"circle-alert",null,"approval");
    if (launchBusy) {
      const host=getHost(launchBusy.hostId)?.label || launchBusy.hostId;
      return show(launchBusy.stage==="checking-host" ? label("正在连接 ","Connecting to ")+host
        : launchBusy.stage==="startup-reconnecting" ? label("正在重新连接 ","Reconnecting to ")+host
        : launchBusy.stage==="startup-rechecking" ? label("正在检查对话","Checking session")
        : launchBusy.launchMode==="resume" ? label("正在恢复对话","Resuming conversation")
        : label("正在启动对话","Starting conversation"),"history",launchBusy.startedAt);
    }
    if (pending?.stage==="confirming") return show(label("正在发送","Sending"));
    if (pending?.stage==="preparing" || pending?.stage==="submitting") return show(label("正在发送","Sending"));
    if (runtimeIssue && session.live) return show(label("查看异常","Review issue"),"circle-alert");
    if (settling) return show("");
    if (running(session,runtime)) {
      return show(action(runtime),"codex",turnStartedAt(session,runtime));
    }
    if (observing || (session.live && (info.displayActive && !active || runtime.externalActivity?.active && !runtime.activeTurnId)))
      return show(label("正在跟进原会话","Following native chat"));
    if (session.live && active) {
      if (runtime.phase==="queued-turn") return show(label("已排队","Queued"),"history",null,"waiting");
      if (runtime.phase==="retrying") return show(label("正在重试","Retrying"),"history",null,"retry");
      if (["stopping","interrupting"].includes(runtime.phase)) return show(label("正在停止","Stopping"));
      if (["terminal-settling","settling","ending"].includes(runtime.phase)) return show(label("正在收尾","Finishing"));
      return show(label("正在连接","Connecting"));
    }
    if (pending || (accepted && session.live)) return show(label("等待回复","Waiting for reply"));
    show("");
  }


  return {receive,confirm,progress,activity,running,turnStartedAt,appendDescriptor,preview,updatePainting};
})();
