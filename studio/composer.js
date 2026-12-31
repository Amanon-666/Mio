// Shared controls describe what the current draft can actually do. The
// individual clients still own delivery, attachments and turn selection.
window.MioComposer = (() => {
  const lang = (zh, en) => document.documentElement.lang === "en" ? en : zh;
  const labels = {low:"低",medium:"中",high:"高",xhigh:"特高",extra:"特高",max:"最高",minimal:"最低",none:"关闭",ultra:"极致"};
  const name = (node, text) => {
    if (node.title !== text) node.title = text;
    if (node.getAttribute("aria-label") !== text) node.setAttribute("aria-label", text);
  };

  /* Usage: one quiet line under the input, the same for every assistant.
     A figure appears only when it was reported. Zero is a figure, unknown is
     not, and an average or an estimate always says that it is one. */
  const put = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const known = value => typeof value === "number" && Number.isFinite(value) && value >= 0;
  const count = value => Math.round(value).toLocaleString(currentLocale());
  const short = value => value < 1000 ? count(value) : (value / 1000).toFixed(value < 9950 ? 1 : 0) + "k";
  const percent = part => part > 0 && part < .01 ? "<1%" : Math.min(100, Math.floor(part * 100 + 1e-9)) + "%";
  const speed = value => (value > 0 && value < 9.95 ? value.toFixed(1) : count(value)) + " tok/s";

  // Two fixed places. Updates replace a few characters, never the nodes.
  function gauge() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "mi-context";
    button.hidden = true;
    button.ariaHasPopup = "dialog";
    button.ariaExpanded = "false";
    button.mioParts = ["context", "rate"].map(kind => {
      const part = document.createElement("span");
      part.className = "mi-use-" + kind;
      part.append(document.createElement("i"), document.createElement("b"));
      button.append(part);
      return part;
    });
    // An outside press closes the panel before its click arrives here.
    let wasOpen = false;
    button.onpointerdown = () => { wasOpen = showing(button); };
    button.onclick = () => {
      const close = wasOpen || showing(button);
      wasOpen = false;
      if (close) panel.hidePopover();
      else showUsage(button);
    };
    // The same facts without a click, written only when someone points here.
    button.onpointerenter = () => {
      button.title = usageRows(button.mioUsage).map(row => row.filter(Boolean).join("  ")).join("\n");
    };
    return button;
  }

  // The token counters belong to a request or a turn. Never divide totals
  // accumulated across earlier turns by this turn's wall time.
  function context(gauge, used, limit, stats, turn, totalOutput) {
    if (gauge.sample?.turn !== turn) {
      clearTimeout(gauge.sample?.expire);
      gauge.sample = turn ? {turn} : null;
    }
    const sample = gauge.sample;
    // Two totals within one active turn give an interval rate even when
    // we joined too late to know the total at the beginning of that turn.
    const counter = totalOutput ?? (stats?.scope === "turn" ? stats.output : undefined);
    if (sample && stats?.at && known(counter)) {
      const dt = stats.at - sample.at;
      if (dt >= 700 && dt <= 4500 && counter > sample.output) {
        sample.recent = (counter - sample.output) * 1000 / dt;
        expire(gauge, sample);
      }
      if (!sample.at || dt >= 700 || counter < sample.output) {
        sample.at = stats.at;
        sample.output = counter;
      }
    }
    gauge.report = {used, limit, stats};
    paintUsage(gauge);
  }

  // Some providers only report at the end of a request. In the meantime
  // sample newly arrived, visible text. Exclude replays and tool payloads.
  function incoming(gauge, chunk) {
    const sample = gauge.sample;
    if (!sample || sample.recent !== undefined || !chunk || document.hidden) return;
    const now = performance.now();
    if (!sample.last || now - sample.last > 1500) {
      sample.start = sample.last = now;
      sample.units = 0;
      return;
    }
    sample.last = now;
    for (const ch of chunk) sample.units += ch.codePointAt(0) < 128 ? .25 : 1;
    if (now - sample.start < 700) return;
    sample.rate = sample.units * 1000 / (now - sample.start);
    sample.start = now;
    sample.units = 0;
    paintUsage(gauge);
    expire(gauge, sample);
  }
  function expire(gauge, sample) {
    clearTimeout(sample.expire);
    sample.expire = setTimeout(() => {
      sample.recent = sample.rate = undefined;
      paintUsage(gauge);
    }, 1800);
  }

  function paintUsage(gauge) {
    const {used, limit, stats} = gauge.report;
    const {input, cached, output, scope, elapsedMs} = stats || {};
    const live = !!gauge.sample || stats?.phase === "running";
    const averageRate = scope === "turn" && output > 0 && elapsedMs > 0 ? output * 1000 / elapsedMs : undefined;
    const recent = gauge.sample?.recent;
    const estimate = gauge.sample?.rate;
    const rate = recent ?? estimate ?? averageRate;
    const rateKind = recent !== undefined ? "recent" : estimate !== undefined ? "estimate" : "average";
    const key = JSON.stringify([used, limit, input, cached, output, rate, rateKind, live, scope, currentLocale()]);
    if (gauge.mioContext === key) return;
    gauge.mioContext = key;
    const usage = gauge.mioUsage = {
      used: known(used) ? used : undefined, limit: limit > 0 ? limit : undefined,
      input: known(input) ? input : undefined, output: known(output) ? output : undefined,
      cached: known(cached) ? cached : undefined, rate: known(rate) ? rate : undefined,
      rateKind, scope, live: !!live,
    };
    // Cached tokens are part of the input. A pair that disagrees is no ratio.
    usage.cache = usage.input > 0 && usage.cached <= usage.input ? usage.cached / usage.input : undefined;
    usage.context = usage.used !== undefined && usage.limit ? usage.used / usage.limit : undefined;
    // At rest the only figure that changes what to do next is how full the
    // conversation is. Speed shows while words arrive; the rest is one click away.
    const values = [
      usage.context !== undefined ? [lang("上下文", "Context"), percent(usage.context)] :
        usage.used !== undefined ? [lang("上下文", "Context"), short(usage.used)] : [usageRows(usage).length ? lang("用量", "Usage") : "", ""],
      ["", !usage.live || usage.rate === undefined || rateKind === "average" ? "" :
        (rateKind === "estimate" ? lang("约 ", "about ") : "") + speed(usage.rate)],
    ];
    gauge.style.setProperty("--used", usage.context === undefined ? 0 : Math.min(1, usage.context));
    gauge.toggleAttribute("data-share", usage.context !== undefined);
    values.forEach(([label, value], index) => {
      const part = gauge.mioParts[index];
      const empty = !label && !value;
      if (part.hidden !== empty) part.hidden = empty;
      if (empty) return;
      put(part.firstChild, label);
      put(part.lastChild, value);
    });
    gauge.toggleAttribute("data-full", usage.context >= .8);
    gauge.toggleAttribute("data-live", usage.live);
    const hidden = gauge.mioParts.every(part => part.hidden);
    if (gauge.hidden !== hidden) gauge.hidden = hidden;
    if (showing(gauge)) {
      if (hidden) panel.hidePopover();
      else fillUsage();
    }
  }

  function usageRows(usage) {
    const rows = [];
    if (usage.context !== undefined) rows.push([lang("上下文", "Context"), percent(usage.context),
      short(usage.used) + " / " + short(usage.limit)]);
    else if (usage.used !== undefined) rows.push([lang("上下文", "Context"), short(usage.used), ""]);
    if (usage.cache !== undefined) rows.push([lang("命中缓存", "Cache hits"), percent(usage.cache),
      short(usage.cached) + " / " + short(usage.input)]);
    if (usage.rate !== undefined) rows.push([lang("速度", "Speed"),
      (usage.rateKind === "estimate" ? lang("约 ", "about ") : "") + speed(usage.rate),
      usage.rateKind === "average" ? lang("本轮平均，含等工具", "Turn average, with tool waits") : ""]);
    // Say once, on the first of the two, what stretch they were counted over.
    const span = {last:lang("最近一次请求", "Latest request"), turn:lang("这一轮", "This turn"), session:lang("整个对话", "Whole session")}[usage.scope] || "";
    if (usage.input !== undefined) rows.push([lang("输入", "Input"), short(usage.input), span]);
    if (usage.output !== undefined) rows.push([lang("输出", "Output"), short(usage.output), usage.input === undefined ? span : ""]);
    return rows;
  }

  // One panel serves every open conversation. It exists after the first use
  // and listens to the window only while it is open.
  let panel, owner;
  const showing = gauge => owner === gauge && !!panel?.matches(":popover-open");
  function fillUsage() {
    const rows = usageRows(owner.mioUsage);
    while (panel.childElementCount > rows.length) panel.lastChild.remove();
    while (panel.childElementCount < rows.length) {
      const row = document.createElement("div");
      row.append(document.createElement("span"), document.createElement("strong"), document.createElement("small"));
      panel.append(row);
    }
    rows.forEach((texts, index) => texts.forEach((text, i) => put(panel.children[index].children[i], text)));
  }
  function showUsage(gauge) {
    if (!panel) {
      panel = document.createElement("div");
      panel.className = "mi-usage";
      panel.popover = "auto";
      panel.role = "dialog";
      const close = () => panel.hidePopover();
      panel.addEventListener("toggle", event => {
        const open = event.newState === "open";
        owner.ariaExpanded = String(open);
        window[open ? "addEventListener" : "removeEventListener"]("resize", close);
      });
      document.body.append(panel);
    }
    if (panel.matches(":popover-open")) panel.hidePopover();
    if (owner) owner.ariaExpanded = "false";
    owner = gauge;
    panel.ariaLabel = lang("用量详情", "Usage details");
    fillUsage();
    panel.showPopover({source:gauge});
    // Anchored by its lower edge, so a new row grows away from the line.
    const box = gauge.getBoundingClientRect();
    panel.style.bottom = innerHeight - box.top + 6 + "px";
    panel.style.maxHeight = Math.max(120, box.top - 16) + "px";
    panel.style.left = Math.max(8, Math.min(box.left, innerWidth - panel.offsetWidth - 8)) + "px";
  }

  function selection(node, model, effort, pending) {
    const next = pending ? lang("下一轮", "Next") : "";
    const key = [next, model, effort].join("\n");
    if (node.mioSelection === key) return;
    node.mioSelection = key;
    const title = document.createElement("span");
    title.textContent = model;
    node.replaceChildren(title);
    if (next) {
      const hint = document.createElement("small");
      hint.className = "mi-next-label";
      hint.textContent = next;
      node.prepend(hint);
    }
    if (effort) {
      const level = document.createElement("em");
      level.textContent = effort;
      node.append(level);
    }
    node.append(DualIcon("chevron-down", 13));
  }

  function missingModel(id, models) {
    if (!id || !models?.length || models.some(row => row.id === id)) return "";
    return lang("当前来源没有 " + id, id + " is not available here");
  }
  // A missing model blocks sending, so the notice carries the way out. The
  // replacement is named and chosen by the user, never switched on its own.
  function modelNotice(text, row, use) {
    return text && {text, label: row && lang("改用 ", "Use ") + (row.name || row.id), run: () => use(row)};
  }
  function noticeButton(text, icon, run) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "mi-notice-action";
    if (icon) button.append(DualIcon(icon, 15));
    button.append(text);
    button.addEventListener("click", run);
    return button;
  }

  function actions(send, insert, stop, {disabled, busy, steer, plan, sending=false, canStop=busy, blocked=""}) {
    const queue = busy && !!steer;
    const locked = disabled || !!blocked;
    if (send.disabled !== locked) send.disabled = locked;
    if (send.ariaBusy !== String(sending)) send.ariaBusy = String(sending);
    if (stop) stop.hidden = !canStop;
    send.hidden = busy && (!queue || disabled && canStop);
    if (insert) insert.hidden = !queue || disabled || steer !== "now";
    send.classList.toggle("mi-queue", queue);
    send.closest(".mi-bar")?.classList.toggle("mi-queueing", queue);
    name(send, sending ? lang("正在发送", "Sending") : blocked || (queue
      ? lang(plan ? "计划排到下一轮 · Enter" : "排到下一轮 · Enter", "Queue for next turn · Enter")
      : lang(plan ? "发送计划" : "发送", plan ? "Send plan" : "Send")));
  }

  function placeholder(direct, busy, steer, existing) {
    if (direct) return lang("直接发给选中的成员…", "Send to selected members…");
    if (!busy) return existing ? lang("继续对话…", "Continue this conversation…") : lang("想在这个项目里做什么？", "What would you like to do in this project?");
    if (steer === "now") return lang("插话，或按回车排到下一轮…", "Steer this turn or press Enter to queue…");
    return steer ? lang("按回车排到下一轮…", "Press Enter to queue for the next turn…") : lang("可以先写下一条消息…", "Draft your next message…");
  }
  function codexContext(gauge, session, runtime) {
    const usage = runtime?.tokenUsage;
    const last = usage?.last;
    const counts = last || usage?.total;
    const previous = runtime?.activeTurnId && runtime.mioMetrics?.turnId !== runtime.activeTurnId;
    const stats = previous ? null : runtime?.mioMetrics || (counts && {
      input: counts.inputTokens, cached: counts.cachedInputTokens, output: counts.outputTokens,
      scope: last ? "last" : "session",
    });
    const used = runtime?.contextUsedTokens ?? last?.totalTokens ?? runtime?.contextInputTokens ?? last?.inputTokens;
    const id = runtime?.activeTurnId || (stats?.phase === "running" && stats.turnId);
    const turn = id && getSessionKey(session) + "|" + id;
    context(gauge, used, getContextWindowStats(runtime || {}).windowSize, stats, turn,
      stats?.scope === "turn" ? undefined : usage?.total?.outputTokens);
  }
  return {gauge, context, incoming, codexContext, selection, actions, placeholder, labels, lang, name, missingModel, modelNotice, noticeButton};
})();

// Keep the upstream controls, their draft, paste, confirmation and submit handlers.
document.addEventListener("DOMContentLoaded", () => {
  const el = id => document.getElementById(id);
  const form = el("input-form");
  const input = el("input-text");
  const send = el("codex-send-button");
  const stop = el("codex-interrupt-button");
  const steer = document.createElement("button");
  steer.type = "button";
  steer.id = "mio-steer-button";
  steer.hidden = true;
  steer.setAttribute("aria-keyshortcuts", "Meta+Enter Control+Enter");
  const permissions = el("composer-permissions");
  const model = el("composer-next-turn-settings");
  model.open = false;
  const modelPanel = model.querySelector(".composer-next-turn-settings-panel");
  const status = el("composer-session-selection-status");
  const {lang, name} = MioComposer;
  const label = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const hint = document.createElement("div");
  hint.className = "mi-error";
  hint.role = "status";
  form.prepend(hint);
  const slot = MioComposer.codexNotice = MioStatus.slot(document.createElement("div"), MioComposer.noticeButton);
  slot.el.id = "mi-codex-connection";
  form.before(slot.el);

  const bar = document.createElement("div");
  bar.className = "mi-bar dual-writebar";
  send.classList.add("mi-send");
  stop.classList.add("mi-stop");
  steer.className = "mi-insert";
  const gauge = MioComposer.gauge();
  const tools = document.createElement("details");
  tools.className = "dual-tools";
  tools.innerHTML = '<summary></summary><div class="dual-tool-list"></div>';
  tools.firstChild.append(DualIcon("plus", 17));
  tools.lastChild.append(form.querySelector(".composer-attachment-grid"), el("codex-plan-button"),
    el("codex-goal-button"), el("codex-review-button"));
  const modelTrigger = model.querySelector("summary");
  const modelChoice = document.createElement("span");
  modelChoice.className = "mi-model";
  modelTrigger.prepend(modelChoice);
  const sourceInfo = document.createElement("section");
  sourceInfo.className = "mio-model-info";
  sourceInfo.innerHTML = '<div><span></span><strong></strong></div><div><span></span><strong></strong></div><div><span></span><strong></strong></div><div><span></span><strong></strong></div>';
  const modelSelect = el("codex-model-select");
  const effortSelect = el("codex-effort-select");
  const manualEffort = el("codex-effort-manual-input");
  // The manual field shares the message form. Enter here edits an option.
  manualEffort.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    event.stopPropagation();
  });
  const refresh = el("codex-model-refresh-button");
  const choices = document.createElement("section");
  choices.className = "mio-model-choices";
  choices.innerHTML = '<div class="mio-model-title"><strong></strong></div><div class="mio-model-list"></div><div class="mio-model-notice" role="status"></div><strong></strong><div class="mio-efforts"></div>';
  const [modelTitle, modelList, notice, effortTitle, efforts] = choices.children;
  efforts.classList.add("mi-segment");
  const addAPI = !MioLaunch.workspaceOnly && DualView.accountsLink("add-api");
  if (addAPI) {
    addAPI.className = "mio-add-api";
    modelTitle.append(addAPI);
  }
  modelTitle.append(refresh);
  modelPanel.prepend(sourceInfo, status);
  // Preserve the original fields as the single source for persisted settings,
  // keyboard commands, queue snapshots and outgoing requests.
  const fields = modelPanel.querySelector(".composer-session-control-fields");
  fields.before(choices);
  fields.classList.add("hidden");
  const route = MioLaunch.workspaceOnly ? document.createElement("span") : DualView.accountsLink();
  route.hidden = true;
  route.className = "mi-account mio-route";
  if (!MioLaunch.workspaceOnly) sourceInfo.children[1].lastChild.replaceWith(DualView.accountsLink());
  bar.append(tools, permissions, route, model, steer, send, stop);
  form.querySelector(".composer-session-toolbar").remove();
  form.querySelector(".composer-action-stack").remove();
  form.append(bar, gauge);
  form.classList.add("dual-compose");

  // Reloading a split restores all its tabs, but Codex normally keeps
  // inactive drafts in memory. Carry just the unsent text and cursor
  // position, keyed by the same host and session as the shared editor.
  const reloadKey = "mio.codex.reload-drafts";
  const reloadDrafts = sessionStorage.getItem(reloadKey);
  // Do not send the words before their files are back.
  const waiting = new Map();
  const hold = id => waiting.set(id, (waiting.get(id) || 0) + 1);
  const release = id => waiting.get(id) > 1 ? waiting.set(id, waiting.get(id) - 1) : waiting.delete(id);
  // Codex conversations are host::session. Files from before a reload count too.
  const withFiles = new Set(Object.keys(sessionStorage).flatMap(key => /^mio\.files\.(.+::.+)/.exec(key)?.[1] ?? []));
  form.addEventListener("submit", e => {
    if (!waiting.has(getMountedComposerSessionKey())) return;
    e.preventDefault(); e.stopImmediatePropagation();
  }, true);
  const attachedTo = key => getMountedComposerSessionKey() === key ? state.codexControls.attachments : getComposerDraftForSessionKey(key).attachments;
  // A preview address dies with the page. The chip makes a new one.
  const stored = files => files.map(({previewUrl, previewObjectUrl, ...file}) => file);
  // Also for a message Codex turned down after the page was reloaded. Its
  // files are the draft's from here on, even if the page goes again first.
  MioComposer.returnFiles = (key, from = key) => {
    if (!MioDrafts.hasFiles(from)) return false;
    if (from !== key && !from.includes("|back|")) {
      const to = key + "|back|" + from.split("|").pop();
      MioDrafts.moveFiles(from, to);
      from = to;
    }
    const spare = from === key ? key + "|back|" + crypto.randomUUID() : from;
    withFiles.add(from);
    hold(key);
    if (from !== key) hold(from);
    MioDrafts.loadFiles(from, from === key && spare)
      .then(files => {
        const same = file => file.fileId || file.path;
        const here = attachedTo(key);
        const missing = files.filter(file => !same(file) || !here.some(other => same(other) === same(file)));
        appendComposerAttachmentsForSessionKey(key, missing);
        return true;
      }).catch(() => {
        // Not read this time. Set aside, they can be on the next launch.
        const later = MioDrafts.hasFiles(spare);
        if (later && from === key) { withFiles.add(spare); hold(spare); }
        reportError(Error(later ? lang("附件这次没读出来，下次打开时再试", "Could not read the attached files. They will be tried again next time.") :
          lang("上次添加的附件没能找回，请重新添加", "Could not restore the attached files. Add them again.")));
      })
      .finally(() => { release(key); updateDraft(); })
      .then(async found => {
        if (!found || from === key) return;
        // They go from the old place once the draft has them stored. If it
        // cannot, they stay there for the next launch.
        await MioDrafts.saveFiles(key, stored(attachedTo(key)));
        release(from);
      }).catch(() => {});
    return true;
  };
  const returning = MioDrafts.resumed || performance.getEntriesByType("navigation")[0]?.type === "reload";
  if (reloadDrafts) {
    sessionStorage.removeItem(reloadKey);
    if (returning) {
      for (const [key, draft] of JSON.parse(reloadDrafts)) {
        setComposerDraftForSessionKey(key, draft);
        MioComposer.returnFiles(key);
      }
    }
  }
  if (returning) for (const id of withFiles) if (id.includes("|back|")) MioComposer.returnFiles(id.split("|")[0], id);
  MioDrafts.collect(() => {
    rememberMountedComposerDraft();
    const drafts = [], kept = new Set(waiting.keys());
    // A posted message still needs its files if Codex turns it down. They are
    // its own, so the next draft can have others.
    for (const {inputRequest, sessionKey, payload} of state.codexControls.steerQueue) {
      if (!inputRequest?.direct || !inputRequest.hasFiles) continue;
      const from = resolveComposerSessionKey(sessionKey), id = sessionKey + "|" + inputRequest.clientRequestId;
      const list = payload?.composerDraft?.attachments || [];
      if (list.length && !MioDrafts.hasFiles(id)) MioDrafts.moveFiles(from, id, stored(list));
      if (list.length) MioDrafts.saveFiles(id, stored(list));
      kept.add(id);
      withFiles.add(id);
    }
    for (const [key, draft] of state.codexControls.composerDraftsBySession) {
      // Still a draft while its files upload. Once posted, the receipt has it.
      const sending = getComposerSubmission(key);
      if (sending?.draft && inputReceiptItem(key, sending.id) &&
          composerDraftContentIdentity(sending.draft) === composerDraftContentIdentity(draft)) continue;
      const {text, attachments, selectionStart, selectionEnd} = draft;
      drafts.push([key, {text, selectionStart, selectionEnd}]);
      if (!attachments.length) continue;
      kept.add(key);
      withFiles.add(key);
      MioDrafts.saveFiles(key, stored(attachments));
    }
    // Receipts are read back only once the page has started.
    const posted = sessionStorage.getItem("mio.input-receipts.v1") || "";
    for (const id of withFiles) {
      const request = id.split("|")[1];
      if (request && request !== "back" && posted.includes(request)) kept.add(id);
    }
    for (const key of withFiles) if (!kept.has(key)) { MioDrafts.forget(key); withFiles.delete(key); }
    if (drafts.length) sessionStorage.setItem(reloadKey, JSON.stringify(drafts));
    else sessionStorage.removeItem(reloadKey);
  });

  window.addEventListener("pageshow", e => {
    if (e.persisted) sessionStorage.removeItem(reloadKey);
  });

  const openMenu = () => bar.querySelector("details[open]");
  function close(menu, focus = false) {
    menu.open = false;
    if (focus) menu.querySelector("summary").focus();
  }
  document.addEventListener("click", event => {
    const menu = openMenu();
    if (menu && !menu.contains(event.target)) close(menu);
  }, true);
  bar.addEventListener("toggle", event => {
    if (!event.target.open) return;
    for (const menu of bar.querySelectorAll("details[open]")) if (menu !== event.target) close(menu);
  }, true);
  bar.addEventListener("keydown", event => {
    const menu = openMenu();
    if (menu && event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close(menu, true);
    }
  }, true);
  tools.addEventListener("click", event => {
    if (event.target.closest("button")) close(tools, tools.contains(document.activeElement));
  });
  bar.addEventListener("focusout", event => {
    const menu = openMenu();
    if (menu && event.relatedTarget && !menu.contains(event.relatedTarget)) close(menu);
  });

  function setOptions() {
    for (const option of el("session-api-rebind-select").options) {
      if (!option.dataset.original) option.dataset.original = option.textContent;
      const raw = option.dataset.original;
      if (option.value === "__unknown_binding__") label(option, lang("尚未绑定", raw));
      if (option.value === "__host_environment__") label(option, lang("沿用主机设置", raw));
    }
  }
  function availability(info) {
    if (info.loginNeeded) return lang("Codex 尚未登录", "Sign in to Codex");
    if (info.reason === "source_removed") return lang("固定来源已移除", "Fixed source removed");
    if (info.reason === "offline") return info.fixed ? lang("固定来源不在线", "Fixed source offline") : lang("没有在线来源", "No sources online");
    if (info.reason !== "no_available_account") return "";
    const unavailable = lang("暂无可用账号", "No available account");
    const retry = new Date(info.retryAt * 1000);
    if (!(retry > new Date())) return unavailable;
    const sameDay = retry.toDateString() === new Date().toDateString();
    const time = retry.toLocaleString(currentLocale(), {
      ...(sameDay ? {} : { month: "numeric", day: "numeric" }), hour: "2-digit", minute: "2-digit", hour12: false,
    });
    return joined(unavailable, lang("预计 " + time + " 恢复", "Expected back " + time));
  }
  function displayEffort(effort) {
    if (!effort) return "";
    const title = reasoningEffortLabel(effort).split(" / ")[0];
    return lang(MioComposer.labels[effort] || title, title);
  }
  const joined = (...parts) => parts.filter(Boolean).join(" · ");
  function row(index, heading, value) {
    const line = sourceInfo.children[index];
    line.hidden = !value;
    label(line.firstChild, heading);
    label(line.lastChild, value || "");
  }

  function choose(select, value) {
    // The host can lock controls or replace the catalog while the menu is open.
    if (select.disabled || ![...select.options].some(option => option.value === value && !option.disabled)) return;
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles:true }));
  }
  function pick(list, value) {
    if (list === modelList) {
      choose(modelSelect, value);
      if (effortSelect.selectedOptions[0]?.disabled) choose(effortSelect, "");
    } else {
      // A specific effort must be validated against the same model that will
      // be sent, including when the model was left on the gateway default.
      const current = modelList.querySelector("[aria-checked=true]")?.value;
      if (value && !modelSelect.value && current) choose(modelSelect, current);
      choose(effortSelect, value);
    }
  }
  function scrollToChoice() {
    const checked = modelList.querySelector("[aria-checked=true]");
    if (checked) modelList.scrollTop = checked.offsetTop - modelList.clientHeight / 2 + checked.clientHeight / 2;
  }
  for (const list of [modelList, efforts]) {
    list.setAttribute("role", "radiogroup");
    list.addEventListener("click", event => {
      const button = event.target.closest("button");
      if (!button) return;
      pick(list, button.value);
      // Arrow-key navigation previews the selected value in place.
      if (event.isTrusted && button.value !== "__manual__" && (list === efforts || efforts.hidden)) {
        close(model);
        input.focus();
      }
    });
    list.addEventListener("keydown", event => {
      if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const enabled = [...list.querySelectorAll("button:enabled")];
      const offset = ["ArrowUp", "ArrowLeft"].includes(event.key) ? -1 : 1;
      const index = event.key === "Home" ? 0 : event.key === "End" ? enabled.length - 1 :
        (enabled.indexOf(event.target) + offset + enabled.length) % enabled.length;
      enabled[index]?.focus();
      enabled[index]?.click();
    });
  }
  function renderChoices(list, heading, items, active, disabled) {
    list.setAttribute("aria-label", heading);
    const signature = JSON.stringify(items);
    const changed = list.dataset.items !== signature;
    if (changed) {
      const focused = list.contains(document.activeElement) && document.activeElement.value;
      const top = list.scrollTop;
      list.dataset.items = signature;
      list.replaceChildren(...items.map(([value, title, note]) => {
        const button = document.createElement("button");
        button.type = "button";
        button.value = value;
        button.setAttribute("role", "radio");
        const text = document.createElement("span");
        text.textContent = title;
        button.append(text);
        if (note) {
          const hint = document.createElement("small");
          hint.textContent = note;
          button.append(hint);
        }
        if (list === modelList) button.append(DualIcon("check", 15));
        return button;
      }));
      if (focused !== false) {
        const next = [...list.children].find(button => button.value === focused) || list.firstElementChild || modelTrigger;
        next.focus({preventScroll:true});
      }
      list.scrollTop = top;
    }
    const selected = [...list.children].find(b => b.value === active);
    for (const button of list.children) {
      const tabIndex = button === (selected || list.firstChild) ? 0 : -1;
      const checked = String(button === selected);
      if (button.disabled !== disabled) button.disabled = disabled;
      if (button.tabIndex !== tabIndex) button.tabIndex = tabIndex;
      if (button.getAttribute("aria-checked") !== checked) button.setAttribute("aria-checked", checked);
    }
  }
  model.addEventListener("toggle", () => {
    if (!model.open) return;
    selection();
    scrollToChoice();
    const session = getSelectedSession();
    const catalog = getActiveModelCatalog(session);
    if (session && usesMioCatalog(session) && (!catalog || catalog.mio?.stale || Date.now() - catalog.loadedAt >= 60000))
      loadModelOptionsForSession(session, {force:true}).catch(() => {});
  });
  function missingModel(session) {
    // Only this run's successful listing can rule out an existing choice.
    // Thread-level capability hints can belong to an earlier source.
    const catalog = getActiveModelCatalog(session);
    if (!catalog?.mio || catalog.mio.error || catalog.mio.stale) return "";
    const id = getComposerOptionsForSession(session).model || session.runtimeConfig?.effectiveSelection?.model
      || session.effectiveSelection?.model || catalog.mio.lastModel;
    return MioComposer.missingModel(id, catalog.models);
  }
  function selection() {
    const session = getSelectedSession();
    if (!session) return;
    const options = getComposerOptionsForSession(session);
    const runtime = getRuntimeForSession(session) || session.runtime || {};
    const running = session.live && runtimeIsActive(runtime);
    const effective = session.runtimeConfig?.effectiveSelection || session.effectiveSelection || {};
    const catalog = getSessionControlModelCatalog(session);
    const info = catalog?.mio || {};
    const models = getModelOptions(session).filter(modelIsSelectableCatalogMember);
    const loading = isModelOptionsLoading(session);
    const failed = state.codexControls.modelOptionsErrorsByKey.has(modelCacheKey(session));
    const auto = lang("默认", "Default");
    const displayModel = id => models.find(item => item.model === id)?.displayName || id || "";
    const fallback = info.defaultModel || models.find(item => item.isDefault)?.model;
    // Only host-reported values describe the running turn. The toolbar is a
    // preview of the next composer snapshot, including while another turn runs.
    const currentModel = runtime.model || effective.model;
    const currentEffort = runtime.effort || (currentModel === effective.model && effective.effort);
    const current = joined(displayModel(currentModel), displayEffort(currentEffort));
    const mio = usesMioCatalog(session);
    const nextModel = options.model || (mio ? fallback : "");
    const nextLabel = lang("下一轮", "Next turn");
    const pending = running && (options.model && options.model !== currentModel
      || options.effort && options.effort !== currentEffort
      || getSelectedSteerQueue().some(item => item.status === "queued"));
    const nextName = displayModel(nextModel) || (!mio ? lang("默认模型", "Default model") : loading
      ? lang("读取模型…", "Loading…") : lang("选择模型", "Choose model"));
    const nextEffort = displayEffort(options.effort || models.find(item => item.model === nextModel)?.defaultReasoningEffort);
    const unavailable = missingModel(session);
    const change = lang("更换模型", "Change model");
    MioComposer.selection(modelChoice, unavailable ? change : nextName, unavailable ? "" : nextEffort, pending);
    const source = info.sourceLabel || (info.fixed && sessionApiBinding(session)?.label);
    const sourceTitle = MioLaunch.codexSource(info.fixed);
    const expected = source && (!info.fixed && !MioLaunch.workspaceOnly ? lang("预计 ", "Expected ") : "") + source;
    const served = info.served && joined(info.served.sourceLabel, info.served.model);
    const recent = lang("最近使用", "Last used");
    const issue = !running && !loading && availability(info);
    name(modelTrigger, joined(unavailable || lang("选择模型与思考强度", "Choose model and reasoning"), running && nextLabel, !unavailable && nextName, !unavailable && nextEffort,
      running && current && lang("本轮 ", "Current ") + current,
      source && sourceTitle + " " + source, issue));
    modelTrigger.classList.toggle("dual-attention", !!unavailable || (!!issue && !(info.retryAt * 1000 > Date.now())) || status.matches(".warning,.error"));

    const host = getHost(session.hostId);
    // Where answers come from is in the model panel. It only takes a place
    // on the bar while something is wrong with it.
    route.hidden = !mio || !issue || MioLaunch.workspaceOnly;
    label(route, issue || "");
    const executing = host?.label || session.hostId;
    name(route, joined(issue, served && recent + " " + served, source && sourceTitle + " " + source,
      lang("查看账号与额度", "View accounts and usage")));
    if (!model.open) return;
    row(0, lang("项目主机", "Project host"), executing);
    row(1, sourceTitle, expected);
    if (!MioLaunch.workspaceOnly) sourceInfo.querySelector("a").title = lang("查看账号与额度", "View accounts and usage");
    row(2, recent, served);
    const previous = info.lastModel ? joined(displayModel(info.lastModel), displayEffort(info.lastEffort)) : current;
    const previousTitle = info.lastModel ? lang("上次请求", "Last request") : lang("对话设置", "Session settings");
    row(3, running ? lang("本轮请求", "Current request") : previousTitle,
      running ? current || lang("正在确认", "Confirming") : previous);
    modelPanel.querySelector(".composer-api-control").classList.toggle("hidden",
      mio && !state.ui.apiProfiles.some(profile => profile.profileId !== "default" || profile.baseUrl));
    const modelLabel = running ? lang("下一轮模型", "Next model") : lang("模型", "Model");
    const effortLabel = lang("思考强度", "Reasoning");
    label(modelTitle.firstChild, modelLabel);
    if (addAPI) label(addAPI, lang("接入其他 API", "Add an API"));
    name(refresh, loading ? lang("正在刷新模型", "Refreshing models") : lang("刷新模型列表", "Refresh models"));
    const entries = models.map(item => [item.model, item.displayName || item.model,
      item.model === fallback ? lang("默认", "Default") : ""]);
    if (!mio) entries.unshift(["", auto]);
    const values = [...effortSelect.options].filter(item => !item.disabled).map(item =>
      [item.value, item.value === "__manual__" ? lang("手动", "Manual") : displayEffort(item.value) || auto]);
    renderChoices(modelList, modelLabel, entries, unavailable ? null : nextModel, modelSelect.disabled);
    renderChoices(efforts, effortLabel, values, effortSelect.value, effortSelect.disabled);
    efforts.hidden = !!unavailable || values.length <= 1;
    el("composer-manual-effort-controls").hidden = !!unavailable;
    effortTitle.hidden = efforts.hidden && (!!unavailable || !models.length || loading || failed || modelSelect.disabled);
    label(effortTitle, !efforts.hidden ? effortLabel : nextModel
      ? lang("这个模型不能调思考强度", "No reasoning levels available.")
      : lang("选好模型后可调思考强度", "Select a model to see its reasoning levels."));
    const signIn = info.loginNeeded && lang("在终端运行 " + MioLaunch.loginCommand + " 登录 Codex。",
      "Run " + MioLaunch.loginCommand + " in a terminal to sign in to Codex.");
    label(notice, signIn || info.error || issue || unavailable || (!sessionSupportsTurnSelectionControls(session)
      ? lang("这段对话不能换模型", "This connection does not support per-turn model settings.") :
      failed ? lang("没读到模型列表，可点右上角重试", "Could not refresh models. Try again.") :
      loading && !models.length ? lang("正在读取可用模型…", "Loading models…") :
      !models.length ? lang("暂未获取到可选模型。", "No models found.") :
      options.model && !models.some(item => item.model === options.model)
        ? lang("列表里没有当前模型", "Current model not listed. Choose another.") : ""));
  }

  function permissionLabel() {
    const preset = permissions.querySelector("select");
    if (!preset) return;
    const trigger = permissions.querySelector("summary");
    const value = preset.value === "custom" ? lang("自定义权限", "Custom") :
      preset.selectedOptions[0].textContent;
    label(trigger, value);
    trigger.classList.toggle("dual-full", preset.value === "full");
    name(trigger, lang("下次发送的权限", "Permissions for the next message") + " · " + value);
    const panel = permissions.querySelector(".composer-permissions-panel");
    label(panel.querySelector("p"), lang("从下一条消息开始生效",
      "Applies to the next message. Running and queued tasks stay unchanged."));
    const current = panel.querySelector(".composer-permissions-current");
    if (current.textContent.startsWith("Host 报告: ")) {
      label(current, current.textContent.replace("Host 报告: ", "当前权限 · ").replace(/自定义 \/ 高级 \(.+\)/, "自定义"));
    }
  }

  function labels() {
    label(steer, lang("插话", "Steer"));
    steer.ariaLabel = steer.textContent;
    steer.title = lang("补充给当前任务", "Steer the current turn") +
      (/Mac/.test(navigator.platform) ? " · ⌘ Enter" : " · Ctrl+Enter");
    name(tools.firstChild, lang("添加文件或使用工具", "Add files or use tools"));
    label(el("codex-file-picker-button"), lang("添加图片或文件", "Attach files or images"));
    label(el("codex-clear-attachments-button"), lang("清空附件", "Clear attachments"));
    name(stop, lang("停止当前任务", "Stop current task"));
    modelPanel.querySelector(".composer-api-control > span").textContent = lang("API 配置", "API profile");
    modelPanel.querySelector(".composer-model-control > span").textContent = lang("模型", "Model");
    modelPanel.querySelector(".composer-effort-control > span").textContent = lang("思考强度", "Reasoning");
    manualEffort.placeholder = lang("输入思考强度，例如 high", "Custom effort, e.g. high");
    manualEffort.ariaLabel = lang("手动指定思考强度", "Manual reasoning effort");
    label(el("codex-effort-unverified-row").querySelector("span"), lang("允许使用未验证的强度", "Allow unverified effort"));
    const banner = el("composer-plan-mode-banner");
    label(banner.querySelector("strong"), lang("计划模式", "Plan mode"));
    label(banner.querySelector("span"), lang("仅制定计划，暂不执行。", "Create a plan before making changes."));
    label(el("composer-exit-plan-mode-button"), lang("退出计划", "Exit plan"));
    setOptions();
    selection();
    permissionLabel();
  }
  const direct = () => !!form.querySelector(":scope > .mi-recipients:not(:empty)");
  const attached = () => state.codexControls.attachments.length > 0 || !!el("codex-local-image-path").value.trim();
  function updateContext(session) {
    const runtime = session && (getRuntimeForSession(session) || session.runtime);
    MioComposer.codexContext(gauge, session, runtime);
  }
  MioComposer.updateContext = updateContext;
  MioComposer.codexOutput = delta => MioComposer.incoming(gauge, delta);

  // Check the target again on submission. A turn can change after the
  // buttons were painted, and a structured draft must keep its attachments.
  function steerTarget(session = getSelectedSession()) {
    if (waiting.has(getMountedComposerSessionKey()) || stop.classList.contains("hidden") || stop.disabled || input.disabled
      || isComposerPlanMode() || attached()
      || form.querySelector(":scope > :is(.mi-recipients,.mi-quote):not(:empty)")) return;
    if (!session?.live || window.MioTalk?.transfer.active(session) || getMountedComposerSessionKey() !== resolveComposerSessionKey(session)
      || getHost(session.hostId)?.capabilities?.turnControls === false) return;
    const runtime = getRuntimeForSession(session) || session.runtime || {};
    if (runtime.activeTurnId && (session.runId || runtime.runId) && MioStream.running(session, runtime)) return session;
  }
  let hasText = false;
  function updateDraft() {
    const session = getSelectedSession();
    const member = direct();
    const active = !member && !stop.classList.contains("hidden");
    const sending = isComposerSubmitting(session);
    const plan = !member && isComposerPlanMode();
    const canQueue = !member && !!session?.live && (active || getExternalTerminalActivityForSession(session).active
      || !!state.codexControls.activeDraftsBySession.get(resolveComposerSessionKey(session))?.clientRequestId);
    const delivery = canQueue && (steerTarget(session) ? "now" : "next");
    hasText = /\S/.test(input.value);
    const disabled = !session || input.disabled || sending || waiting.has(getMountedComposerSessionKey()) || (!hasText && !attached());
    const blocked = member ? "" : missingModel(session);
    const known = blocked ? getModelOptions(session).filter(modelIsSelectableCatalogMember) : [];
    const usual = getActiveModelCatalog(session)?.mio?.defaultModel;
    const other = known.find(row => row.model === usual) || known.find(row => row.isDefault) || known[0];
    slot.set("model", MioComposer.modelNotice(blocked, other && {id:other.model, name:other.displayName}, row => {
      pick(modelList, row.id);
      selection();
      updateDraft();
      input.focus();
    }));
    MioComposer.actions(send, steer, stop, {disabled, busy:canQueue, canStop:active, steer:delivery, plan, sending, blocked});
    bar.classList.toggle("mi-direct", member);
    if (!canQueue || delivery === "now") label(hint, "");
    if (!input.disabled && session && !isManagedSessionStarting(session) && !isEmptyManagedSessionShell(session)) {
      const branch = !member && !session.live && getLiveSessionForConversation(getSelectedConversation());
      const placeholder = branch ? lang("从这里新建分支，继续对话…", "Continue in a new branch…")
        : MioComposer.placeholder(member, canQueue, delivery, true);
      if (input.placeholder !== placeholder) input.placeholder = placeholder;
    }
  }
  function sendLabel() {
    if (!send.querySelector("svg")) send.prepend(DualIcon("arrow-up", 17));
    updateDraft();
  }
  function insertText() {
    const session = steerTarget();
    if (!session) {
      const message = attached() || waiting.has(getMountedComposerSessionKey())
        ? lang("带附件的消息只能排到下一轮，按回车发送", "Press Enter to queue attachments for the next turn.")
        : lang("这一轮不能插话，按回车排到下一轮", "This turn cannot be steered. Press Enter to queue.");
      label(hint, message);
      return;
    }
    const draft = snapshotComposerDraft(input.value);
    const text = MioReply.wrap(session, draft.text);
    const request = steerActiveTurn(text, { session });
    // The native client records the operation before its first network await.
    // Clear only after that handoff. Rejected and unconfirmed text stays in
    // the existing queue for editing or checking, never as a second send.
    if (getSelectedSteerQueue().some(item => queuedPromptDeliveryLocked(item)
      && item.steerOperation?.target.text === text.trim())) {
      MioReply.sent(session);
      clearComposerDraftIfMatching(session, draft);
      updateDraft();
      input.focus();
    }
    request.catch(reportError);
  }
  steer.addEventListener("click", insertText);
  input.addEventListener("input", () => {
    label(hint, "");
    if (hasText !== /\S/.test(input.value)) updateDraft();
  });
  MioCommands.attach(input, {anywhere: true, anchor: () => form, rows(typed) {
    const session = getSelectedSession();
    if (!session) return [];
    if (typed) requestSkillOptionsForSession(session, {force:consumeRecentSkillChangeForSession(session)});
    return [
      {name:"plan", label:isComposerPlanMode() ? "退出计划模式" : "计划模式", keys:"plan 计划", run:pressComposerPlanModeButton},
      session.live && {name:"review", label:"审查当前改动", run:() => startReviewForCurrentSession().catch(reportError)},
      session.live && {name:"compact", label:"压缩上下文", run:() => compactCurrentThread().catch(reportError)},
      {name:"model", label:"换模型", keys:"模型", run:() => { model.open = true; }},
      canForkSession(session) && {name:"fork", label:"从这里分叉", keys:"分支", run:() => forkNewBranch().catch(reportError)},
      ...getSessionSkills(session).map(skill => ({name:slashCommandForSkillName(skill.name).slice(1),
        label:skill.description, keys:skill.displayName, run() { addComposerSkillAttachment(skill); input.focus(); }})),
    ].filter(Boolean);
  }}).recall(() => {
    const session = getSelectedSession();
    return session ? (state.transcripts.get(getSessionKey(session)) || [])
      .filter(row => row.speaker === "user" && row.text && !MioMessage.teamRequest(row.clientRequestId) && !MioMessage.mailNotice(row.text))
      .map(row => MioReply.own(MioTalk.transfer.short(cleanTranscriptTextForDisplay(row.text, "user"), session))) : [];
  });
  input.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.shiftKey || event.altKey
      || event.isComposing || event.keyCode === 229) return;
    const now = (event.metaKey || event.ctrlKey) && send.classList.contains("mi-queue");
    if (!now && !event.repeat && !send.disabled) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (now && !event.repeat && (!send.disabled || !steer.hidden)) insertText();
  }, true);
  form.addEventListener("submit", event => {
    if (direct() || !missingModel(getSelectedSession())) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    model.open = true;
  }, true);

  // A file let go over the conversation goes to its box, as in the other
  // chats. Anywhere else it must not replace this page.
  for (const type of ["dragover", "drop", "dragleave"]) window.addEventListener(type, event => {
    if (event.defaultPrevented || !isFileDragEvent(event)) return;
    if (type === "dragleave") return void (event.relatedTarget || setComposerDragActive(false));
    event.preventDefault();
    const over = !!event.target.closest?.(".transcript-panel");
    if (type === "dragover") event.dataTransfer.dropEffect = over ? "copy" : "none";
    setComposerDragActive(over && type === "dragover");
    if (over && type === "drop") handleComposerDrop(event);
  });

  // Control labels change on session switches and streamed updates. Observe these
  // small nodes only; transcript traffic and typing never rebuild the toolbar.
  const watch = (node, update, config = {childList:true}) => new MutationObserver(update).observe(node, config);
  const toolIcons = {
    "codex-file-picker-button":"paperclip", "codex-clear-attachments-button":"x",
    "import-current-history-button":"message-square", "import-other-history-button":"messages-square",
    "codex-plan-button":"list-checks", "codex-goal-button":"target", "codex-review-button":"file-diff"
  };
  for (const [id, icon] of Object.entries(toolIcons)) {
    const button = el(id);
    const decorate = () => {
      if (button.textContent === "Exit Plan") label(button, lang("退出计划", "Exit plan"));
      if (!button.querySelector("svg")) button.prepend(DualIcon(icon, 15));
    };
    decorate();
    watch(button, decorate);
  }
  watch(el("session-api-rebind-select"), setOptions);
  watch(document.documentElement, labels, {attributes:true, attributeFilter:["lang"]});
  watch(permissions, permissionLabel, {childList:true, subtree:true});
  // The native controls may unlock without a new catalog or status string.
  function updateControls() { selection(); updateDraft(); }
  const selectionWatch = new MutationObserver(updateControls);
  selectionWatch.observe(status, {childList:true, attributes:true, attributeFilter:["class"]});
  for (const select of [modelSelect, effortSelect]) {
    selectionWatch.observe(select, {childList:true, attributes:true, attributeFilter:["disabled"]});
  }
  watch(el("codex-attachment-chips"), updateDraft);
  el("codex-local-image-path").addEventListener("input", updateDraft);
  watch(el("dual-state"), updateDraft, {attributes:true, attributeFilter:["class"]});
  window.addEventListener("load", () => {
    for (const node of form.querySelectorAll(":scope > :is(.mi-recipients,.mi-quote)")) watch(node, updateDraft);
    updateDraft();
  });
  watch(send, sendLabel, {childList:true, attributes:true, attributeFilter:["disabled"]});
  watch(stop, sendLabel, {attributes:true, attributeFilter:["class","disabled"]});
  bar.addEventListener("change", updateControls);
  labels();
  updateContext(getSelectedSession());
  sendLabel();
});
