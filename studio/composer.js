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

  // Three fixed places. Updates replace a few characters, never the nodes.
  function gauge() {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "mi-context";
    button.hidden = true;
    button.ariaHasPopup = "dialog";
    button.ariaExpanded = "false";
    button.mioParts = ["context", "cache", "rate"].map(kind => {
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
    const {input, cached, output, scope, at, elapsedMs} = stats || {};
    const live = !!gauge.sample || stats?.phase === "running";
    const averageRate = scope === "turn" && output > 0 && elapsedMs > 0 ? output * 1000 / elapsedMs : undefined;
    const recent = gauge.sample?.recent;
    const estimate = gauge.sample?.rate;
    const rate = recent ?? estimate ?? averageRate;
    const rateKind = recent !== undefined ? "recent" : estimate !== undefined ? "estimate" : "average";
    const key = JSON.stringify([used, limit, input, cached, output, rate, rateKind, live, scope, at, currentLocale()]);
    if (gauge.mioContext === key) return;
    gauge.mioContext = key;
    const usage = gauge.mioUsage = {
      used: known(used) ? used : undefined, limit: limit > 0 ? limit : undefined,
      input: known(input) ? input : undefined, output: known(output) ? output : undefined,
      cached: known(cached) ? cached : undefined, rate: known(rate) ? rate : undefined,
      rateKind, scope, live: !!live, at: at > 0 ? at : undefined,
    };
    // Cached tokens are part of the input. A pair that disagrees is no ratio.
    usage.cache = usage.input > 0 && usage.cached <= usage.input ? usage.cached / usage.input : undefined;
    usage.context = usage.used !== undefined && usage.limit ? usage.used / usage.limit : undefined;
    const average = rateKind === "average";
    const values = [
      [lang("上下文", "Context"), usage.context !== undefined ? percent(usage.context) : usage.used !== undefined ? short(usage.used) : ""],
      [lang("缓存", "Cache"), usage.cache === undefined ? "" : percent(usage.cache)],
      [average ? lang("均速", "Average") : lang("速度", "Speed"), usage.rate === undefined ? "" :
        (rateKind === "estimate" ? lang("约 ", "about ") : "") + speed(usage.rate)],
    ];
    values.forEach(([label, value], index) => {
      const part = gauge.mioParts[index];
      if (part.hidden !== !value) part.hidden = !value;
      if (!value) return;
      put(part.firstChild, label);
      put(part.lastChild, value);
    });
    gauge.toggleAttribute("data-full", usage.context >= .8);
    gauge.toggleAttribute("data-live", usage.live);
    const hidden = values.every(([, value]) => !value);
    if (gauge.hidden !== hidden) gauge.hidden = hidden;
    if (showing(gauge)) {
      if (hidden) panel.hidePopover();
      else fillUsage();
    }
  }

  function usageRows(usage) {
    const rows = [];
    if (usage.context !== undefined) rows.push([lang("上下文", "Context"), percent(usage.context),
      count(usage.used) + " / " + count(usage.limit) + " tokens"]);
    else if (usage.used !== undefined) rows.push([lang("上下文", "Context"), count(usage.used) + " tokens", lang("上限尚未返回", "Limit not reported")]);
    if (usage.cache !== undefined) rows.push([lang("缓存", "Cache"), percent(usage.cache),
      count(usage.cached) + " / " + count(usage.input) + lang(" 输入 tokens", " input tokens")]);
    if (usage.rate !== undefined) rows.push([usage.rateKind === "average" ? lang("均速", "Average") : lang("速度", "Speed"),
      (usage.rateKind === "estimate" ? lang("约 ", "about ") : "") + speed(usage.rate), {
        recent: lang("近期输出速率，按实际回报计算", "Recent output, from reported usage"),
        average: lang("本轮平均，含工具等待时间", "Average for this turn, including tool waits"),
        estimate: lang("按可见文字估算，不是实际回报", "Estimated from visible text, not reported"),
      }[usage.rateKind] || lang("统计方式未说明", "Method not reported")]);
    if (usage.input !== undefined) rows.push([lang("输入", "Input"), count(usage.input) + " tokens",
      usage.cached <= usage.input ? lang("已包含缓存部分", "Includes cached tokens") : ""]);
    if (usage.output !== undefined) rows.push([lang("输出", "Output"), count(usage.output) + " tokens", ""]);
    const scope = usage.input === undefined && usage.output === undefined ? "" : {
      last: lang("最近一次请求", "Latest request"), turn: lang("这一轮", "This turn"), session: lang("整个会话", "Whole session"),
    }[usage.scope];
    if (scope) rows.push([lang("统计范围", "Scope"), scope, lang("指缓存与输入、输出", "For cache, input and output")]);
    if (usage.at) rows.push([lang("更新", "Updated"), new Date(usage.at).toLocaleTimeString(currentLocale(), {hour12:false}), ""]);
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
    return lang("当前来源不提供「" + id + "」，请更换模型。", "This source has no " + id + ". Choose another model.");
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
  return {gauge, context, incoming, codexContext, selection, actions, placeholder, labels, lang, name, missingModel};
})();

// Keep the upstream controls, their draft, paste, confirmation and submit handlers.
document.addEventListener("DOMContentLoaded", () => {
  if (matchMedia("(max-width:720px)").matches) return;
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
  const modelWarning = hint.cloneNode();
  form.prepend(modelWarning, hint);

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
  if (reloadDrafts) {
    sessionStorage.removeItem(reloadKey);
    if (performance.getEntriesByType("navigation")[0]?.type === "reload") {
      for (const [key, draft] of JSON.parse(reloadDrafts)) setComposerDraftForSessionKey(key, draft);
    }
  }
  window.addEventListener("pagehide", () => {
    rememberMountedComposerDraft();
    const drafts = [];
    for (const [key, {text, selectionStart, selectionEnd}] of state.codexControls.composerDraftsBySession) {
      if (text && getComposerSubmission(key)?.draft?.text !== text)
        drafts.push([key, {text, selectionStart, selectionEnd}]);
    }
    if (drafts.length) sessionStorage.setItem(reloadKey, JSON.stringify(drafts));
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
    }
    const selected = [...list.children].find(b => b.value === active);
    for (const button of list.children) {
      const tabIndex = button === (selected || list.firstChild) ? 0 : -1;
      const checked = String(button === selected);
      if (button.disabled !== disabled) button.disabled = disabled;
      if (button.tabIndex !== tabIndex) button.tabIndex = tabIndex;
      if (button.getAttribute("aria-checked") !== checked) button.setAttribute("aria-checked", checked);
    }
    if (changed && model.open && list === modelList) scrollToChoice();
  }
  model.addEventListener("toggle", () => {
    if (!model.open) return;
    selection();
    scrollToChoice();
    const session = getSelectedSession();
    const catalog = getActiveModelCatalog(session);
    if (catalog?.mio && Date.now() - catalog.loadedAt > 15000) refresh.click();
  });
  function missingModel(session) {
    // Only this run's successful listing can rule out an existing choice.
    // Thread-level capability hints can belong to an earlier source.
    const catalog = getActiveModelCatalog(session);
    if (!catalog?.mio || catalog.mio.error) return "";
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
    route.hidden = !mio || MioLaunch.workspaceOnly;
    label(route, issue || (info.fixed === undefined ? lang("模型来源", "Model source") : MioLaunch.codexSource(info.fixed,source)));
    const executing = host?.label || session.hostId;
    name(route, joined(issue, served && recent + " " + served, source && sourceTitle + " " + source,
      lang("查看账号与额度", "View accounts and usage")));
    if (!model.open) return;
    row(0, lang("项目主机", "Project host"), executing);
    row(1, sourceTitle, expected);
    if (!MioLaunch.workspaceOnly) sourceInfo.querySelector("a").title = lang("查看账号与额度", "View accounts and usage");
    row(2, recent, served);
    const previous = info.lastModel ? joined(displayModel(info.lastModel), displayEffort(info.lastEffort)) : current;
    const previousTitle = info.lastModel ? lang("上次请求", "Last request") : lang("会话设置", "Session settings");
    row(3, running ? lang("本轮请求", "Current request") : previousTitle,
      running ? current || lang("等待主机确认", "Awaiting host confirmation") : previous);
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
      ? lang("此模型没有可选的思考强度。", "No reasoning levels available.")
      : lang("选择具体模型后可查看支持的思考强度。", "Select a model to see its reasoning levels."));
    const signIn = info.loginNeeded && lang("在终端运行 " + MioLaunch.loginCommand + " 登录 Codex。",
      "Run " + MioLaunch.loginCommand + " in a terminal to sign in to Codex.");
    label(notice, signIn || issue || unavailable || (!sessionSupportsTurnSelectionControls(session)
      ? lang("当前连接不支持切换模型和思考强度。", "This connection does not support per-turn model settings.") :
      failed ? lang("模型列表刷新失败，点击右上角重试。", "Could not refresh models. Try again.") :
      loading && !models.length ? lang("正在读取可用模型…", "Loading models…") :
      !models.length ? lang("暂未获取到可选模型。", "No models found.") :
      options.model && !models.some(item => item.model === options.model)
        ? lang("当前模型未列出，请选择其他模型。", "Current model not listed. Choose another.") : ""));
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
    label(panel.querySelector("p"), lang("仅对下次发送生效，不影响当前任务和排队中的消息。",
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
    name(tools.firstChild, lang("添加附件或使用工具", "Add files or use tools"));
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
    if (stop.classList.contains("hidden") || stop.disabled || input.disabled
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
    const disabled = !session || input.disabled || sending || (!hasText && !attached());
    const blocked = member ? "" : missingModel(session);
    label(modelWarning, blocked);
    MioComposer.actions(send, steer, stop, {disabled, busy:canQueue, canStop:active, steer:delivery, plan, sending, blocked});
    bar.classList.toggle("mi-direct", member);
    if (!canQueue || delivery === "now") label(hint, "");
    if (!input.disabled && session && !isManagedSessionStarting(session) && !isEmptyManagedSessionShell(session)) {
      const branch = !member && !session.live && getLiveSessionForConversation(getSelectedConversation());
      const placeholder = blocked ? lang("可以先写草稿，换模型后再发送…", "Draft here, then choose a model…")
        : branch ? lang("从这里新建分支，继续对话…", "Continue in a new branch…")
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
      const message = attached()
        ? lang("带附件的消息请按回车排到下一轮。", "Press Enter to queue attachments for the next turn.")
        : lang("当前任务暂不接受插话。按回车可排到下一轮。", "This turn cannot be steered. Press Enter to queue.");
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
  input.addEventListener("keydown", event => {
    if (event.key !== "Enter" || event.shiftKey || event.altKey
      || event.isComposing || event.keyCode === 229 || state.slashMenu.open
      || document.querySelector(".mi-address:popover-open")) return;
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

  function attachments() {
    for (const chip of el("codex-attachment-chips").children) {
      const text = chip.querySelector("span");
      const remove = chip.querySelector(".attachment-chip-remove");
      if (text) {
        // Keep local paths and transient remote upload locations out of the draft.
        const filename = text.textContent.replace(/^(?:Image|File|Uploaded): /, "").split(" -> ")[0];
        label(text, filename.replace(/^Host image: .*[\\/]/, "").replace(/ uploading (\d+%)/, " · $1"));
        name(remove, lang("移除 ", "Remove ") + text.textContent);
      }
      label(remove, "×");
      const preview = chip.querySelector(".attachment-chip-preview");
      if (chip.classList.contains("image") && preview) preview.title = lang("预览图片", "Preview image");
    }
  }

  // Control labels change on session switches and streamed updates. Observe these
  // small nodes only; transcript traffic and typing never rebuild the toolbar.
  const watch = (node, update, config = {childList:true}) => new MutationObserver(update).observe(node, config);
  const toolIcons = {
    "codex-file-picker-button":"paperclip", "codex-clear-attachments-button":"x",
    "import-current-history-button":"message-square", "import-other-history-button":"messages-square",
    "codex-plan-button":"list-checks", "codex-goal-button":"target", "codex-review-button":"code-xml"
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
  watch(el("codex-attachment-chips"), () => { attachments(); updateDraft(); });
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
  attachments();
});
