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
  const modelPanel = model.querySelector(".composer-next-turn-settings-panel");
  const status = el("composer-session-selection-status");
  const lang = (zh, en) => document.documentElement.lang === "en" ? en : zh;
  const label = (node, text) => { if (node.textContent !== text) node.textContent = text; };
  const name = (node, text) => {
    if (node.title !== text) node.title = text;
    if (node.getAttribute("aria-label") !== text) node.setAttribute("aria-label", text);
  };

  const bar = document.createElement("div");
  bar.className = "dual-writebar";
  const tools = document.createElement("details");
  tools.className = "dual-tools";
  tools.innerHTML = '<summary></summary><div class="dual-tool-list"></div>';
  tools.firstChild.append(DualIcon("plus", 18));
  tools.lastChild.append(form.querySelector(".composer-attachment-grid"), el("codex-plan-button"),
    el("codex-goal-button"), el("codex-review-button"));
  const modelTrigger = model.querySelector("summary");
  const modelName = document.createElement("span");
  const effortName = document.createElement("span");
  modelTrigger.prepend(modelName, effortName, DualIcon("chevron-down", 13));
  const sourceInfo = document.createElement("section");
  sourceInfo.className = "mio-model-info";
  sourceInfo.innerHTML = '<div><span></span><strong></strong></div><div><span></span><a href="http://127.0.0.1:19420/#pool" rel="noreferrer"></a></div><div><span></span><strong></strong></div><div><span></span><strong></strong></div>';
  const modelSelect = el("codex-model-select");
  const effortSelect = el("codex-effort-select");
  const refresh = el("codex-model-refresh-button");
  const choices = document.createElement("section");
  choices.className = "mio-model-choices";
  choices.innerHTML = '<div class="mio-model-title"><strong></strong></div><div class="mio-model-list"></div><div class="mio-model-notice" role="status"></div><strong></strong><div class="mio-efforts"></div>';
  const [modelTitle, modelList, notice, effortTitle, efforts] = choices.children;
  const addAPI = document.createElement("a");
  addAPI.className = "mio-add-api";
  addAPI.href = "http://127.0.0.1:19420/#add-api";
  modelTitle.append(addAPI, refresh);
  modelPanel.prepend(sourceInfo, status);
  // Preserve the original fields as the single source for persisted settings,
  // keyboard commands, queue snapshots and outgoing requests.
  const fields = modelPanel.querySelector(".composer-session-control-fields");
  fields.before(choices);
  fields.classList.add("hidden");
  const route = document.createElement("a");
  route.className = "mio-route";
  route.href = "http://127.0.0.1:19420/#pool";
  bar.append(tools, permissions, route, model, steer, send, stop);
  form.querySelector(".composer-session-toolbar").remove();
  form.querySelector(".composer-action-stack").remove();
  form.append(bar);
  form.classList.add("dual-compose");

  // The gateway and Studio run on different loopback ports. Keep an unsent
  // text draft tied to this tab and thread for the same-tab return trip.
  const returnDraft = "mio.return-draft";
  const saved = sessionStorage.getItem(returnDraft);
  if (saved) {
    sessionStorage.removeItem(returnDraft);
    const {key, text} = JSON.parse(saved);
    if (getMountedComposerSessionKey() === key) {
      if (!el("input-text").value) applyMountedComposerDraft(key, {text});
    } else setComposerDraftForSessionKey(key, {text});
  }
  window.addEventListener("pageshow", e => {
    if (e.persisted) sessionStorage.removeItem(returnDraft);
  });
  document.addEventListener("click", e => {
    const link = e.target.closest('a[href^="http://127.0.0.1:19420/"]');
    if (!link || link.target === "_blank" || e.metaKey || e.ctrlKey || e.shiftKey || e.defaultPrevented) return;
    const key = getMountedComposerSessionKey();
    if (!key) return;
    if (isComposerSubmitting(getSelectedSession())) {
      e.preventDefault();
      reportError(new Error(lang("正在发送，请稍后再切换。", "Wait for delivery before leaving.")));
      return;
    }
    const {text, attachments} = snapshotComposerDraft(el("input-text").value);
    if (attachments.length && !confirm(lang("离开后需要重新添加附件，仍要继续吗？", "Attachments must be added again after leaving. Continue?"))) {
      e.preventDefault();
      return;
    }
    if (text) sessionStorage.setItem(returnDraft, JSON.stringify({key, text}));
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
    for (const option of modelPanel.querySelectorAll("select option")) {
      if (!option.dataset.original) option.dataset.original = option.textContent;
      const raw = option.dataset.original;
      let text = raw;
      if (option.closest("#session-api-rebind-select")) {
        if (option.value === "__unknown_binding__") text = "尚未绑定";
        if (option.value === "__host_environment__") text = "沿用主机设置";
      } else {
        text = raw.replace(/^Model: auto[/]default$/, "使用默认模型")
          .replace(/^Auto: /, "自动 · ").replace(/^Auto [/] model default/, "自动")
          .replace("Manual effort...", "手动指定").replace(/^Current: /, "")
          .replace(" | unavailable", "（不可用）").replace(" | not in loaded catalog", "（未列出）")
          .replace(" | unverified", "（未验证）").replace(" | unsupported", "（暂不支持）");
      }
      label(option, lang(text, raw));
    }
  }
  function availability(info) {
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
  const displayEffort = effort => effort ? reasoningEffortLabel(effort).split(" / ")[0] : "";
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
      if (button) pick(list, button.value);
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
    const auto = lang("自动", "Auto");
    const displayModel = id => models.find(item => item.model === id)?.displayName || id || "";
    const fallback = info.defaultModel || models.find(item => item.isDefault)?.model;
    // Only host-reported values describe the running turn. The toolbar is a
    // preview of the next composer snapshot, including while another turn runs.
    const currentModel = runtime.model || effective.model;
    const currentEffort = runtime.effort || (currentModel === effective.model && effective.effort);
    const current = joined(displayModel(currentModel), displayEffort(currentEffort));
    const mio = usesMioCatalog(session);
    const nextModel = options.model || (mio ? fallback : "");
    const nextLabel = lang("下一条", "Next");
    if (running) modelName.dataset.next = nextLabel;
    else delete modelName.dataset.next;
    label(modelName, displayModel(nextModel) || (!mio ? auto : loading
      ? lang("读取模型…", "Loading…") : lang("选择模型", "Choose model")));
    label(effortName, displayEffort(options.effort) || auto);
    const source = info.sourceLabel || (info.fixed && sessionApiBinding(session)?.label);
    const sourceTitle = info.fixed ? lang("固定来源", "Fixed source") : lang("下次预计", "Expected next");
    const served = info.served && joined(info.served.sourceLabel, info.served.model);
    const recent = lang("本会话最近服务", "Last served in this chat");
    const issue = !running && !loading && availability(info);
    name(modelTrigger, joined(nextLabel, modelName.textContent, effortName.textContent,
      running && current && lang("本轮 ", "Current ") + current,
      source && sourceTitle + " " + source, issue));
    modelTrigger.classList.toggle("dual-attention", (!!issue && !(info.retryAt * 1000 > Date.now())) || status.matches(".warning,.error"));

    const host = getHost(session.hostId);
    route.hidden = !mio;
    label(route, issue || (info.fixed ? joined(lang("固定", "Fixed"), source)
      : served ? joined(lang("最近", "Last"), info.served.sourceLabel) : "Mio API"));
    const executing = host?.label || session.hostId;
    name(route, joined(issue, served && recent + " " + served, source && sourceTitle + " " + source,
      lang("查看账号与额度", "View accounts and usage")));
    row(0, lang("文件与命令", "Files and commands"), executing);
    row(1, sourceTitle, source);
    sourceInfo.querySelector("a").title = lang("查看账号与额度", "View accounts and usage");
    row(2, recent, served);
    const previous = info.lastModel ? joined(displayModel(info.lastModel), displayEffort(info.lastEffort)) : current;
    const previousTitle = info.lastModel ? lang("上次请求", "Last request") : lang("会话设置", "Session settings");
    row(3, running ? lang("本轮请求", "Current request") : previousTitle,
      running ? current || lang("等待主机确认", "Awaiting host confirmation") : previous);
    modelPanel.querySelector(".composer-api-control").classList.toggle("hidden",
      mio && !state.ui.apiProfiles.some(profile => profile.profileId !== "default" || profile.baseUrl));
    const modelLabel = lang("下次使用的模型", "Next model");
    const effortLabel = lang("思考强度", "Reasoning");
    label(modelTitle.firstChild, modelLabel);
    label(addAPI, lang("接入其他 API", "Add an API"));
    label(effortTitle, effortLabel);
    name(refresh, loading ? lang("正在刷新模型", "Refreshing models") : lang("刷新模型列表", "Refresh models"));
    const entries = models.map(item => [item.model, displayModel(item.model),
      item.model === fallback ? lang("默认", "Default") : ""]);
    if (!mio) entries.unshift(["", auto]);
    const values = [...effortSelect.options].filter(item => !item.disabled).map(item =>
      [item.value, item.value === "__manual__" ? lang("手动", "Manual") : displayEffort(item.value) || auto]);
    renderChoices(modelList, modelLabel, entries, nextModel, modelSelect.disabled);
    renderChoices(efforts, effortLabel, values, effortSelect.value, effortSelect.disabled);
    label(notice, issue || (failed ? lang("模型列表刷新失败，点击右上角重试。", "Could not refresh models. Try again.") :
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
    name(steer, lang("插话，补充当前这轮", "Steer the current turn") +
      (/Mac/.test(navigator.platform) ? " · ⌘ Enter" : " · Ctrl+Enter"));
    name(tools.firstChild, lang("添加附件或使用工具", "Add files or use tools"));
    label(el("codex-file-picker-button"), lang("添加图片或文件", "Attach files or images"));
    label(el("codex-clear-attachments-button"), lang("清空附件", "Clear attachments"));
    name(stop, lang("停止当前任务", "Stop current task"));
    modelPanel.querySelector(".composer-api-control > span").textContent = lang("API 配置", "API profile");
    modelPanel.querySelector(".composer-model-control > span").textContent = lang("模型", "Model");
    modelPanel.querySelector(".composer-effort-control > span").textContent = lang("思考强度", "Reasoning");
    const banner = el("composer-plan-mode-banner");
    label(banner.querySelector("strong"), lang("计划模式", "Plan mode"));
    label(banner.querySelector("span"), lang("仅制定计划，暂不执行。", "Create a plan before making changes."));
    label(el("composer-exit-plan-mode-button"), lang("退出计划", "Exit plan"));
    setOptions();
    selection();
    permissionLabel();
  }
  function sendLabel() {
    const plan = el("codex-plan-button").getAttribute("aria-pressed") === "true";
    const active = !stop.classList.contains("hidden");
    const action = active ? lang(plan ? "计划加入队列" : "加入队列", "Queue") :
      lang(plan ? "发送计划" : "发送", "Send");
    const busy = isComposerSubmitting(getSelectedSession());
    name(send, busy ? lang("正在发送", "Sending") : action);
    send.setAttribute("aria-busy", String(busy));
    send.dataset.short = lang("排队", "Queue");
    if (!send.querySelector("svg")) send.prepend(DualIcon("arrow-up", 18));
    updateSteer();
  }

  // A steer belongs to this exact live turn. Structured drafts and messages
  // addressed to people must stay on the normal composer path.
  function steerTarget() {
    if (stop.classList.contains("hidden") || stop.disabled || input.disabled || !input.value.trim()
      || isComposerPlanMode() || state.codexControls.attachments.length || el("codex-local-image-path").value
      || form.querySelector(":scope > :is(.mi-recipients,.mi-quote):not(:empty)")) return;
    const session = getSelectedSession();
    if (!session?.live || window.MioTalk?.transfer.active(session) || getMountedComposerSessionKey() !== resolveComposerSessionKey(session)
      || getHost(session.hostId)?.capabilities?.turnControls === false) return;
    const runtime = getRuntimeForSession(session) || session.runtime || {};
    if (runtime.activeTurnId && (session.runId || runtime.runId) && MioStream.running(session, runtime)) return session;
  }
  function updateSteer() {
    steer.hidden = !steerTarget();
  }
  function insertText() {
    const session = steerTarget();
    if (!session) return;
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
      updateSteer();
      input.focus();
    }
    request.catch(reportError);
  }
  steer.addEventListener("click", insertText);
  input.addEventListener("input", updateSteer);
  input.addEventListener("keydown", event => {
    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey
      || event.isComposing || event.keyCode === 229 || state.slashMenu.open || stop.classList.contains("hidden")
      || document.querySelector(".mi-address:popover-open")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.repeat) insertText();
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
  for (const select of modelPanel.querySelectorAll("select")) watch(select, setOptions);
  watch(document.documentElement, labels, {attributes:true, attributeFilter:["lang"]});
  watch(permissions, permissionLabel, {childList:true, subtree:true});
  // The native controls may unlock without a new catalog or status string.
  const selectionWatch = new MutationObserver(selection);
  selectionWatch.observe(status, {childList:true, attributes:true, attributeFilter:["class"]});
  for (const select of [modelSelect, effortSelect]) {
    selectionWatch.observe(select, {childList:true, attributes:true, attributeFilter:["disabled"]});
  }
  watch(el("codex-attachment-chips"), () => { attachments(); updateSteer(); });
  el("codex-local-image-path").addEventListener("input", updateSteer);
  watch(el("dual-state"), updateSteer, {attributes:true, attributeFilter:["class"]});
  window.addEventListener("load", () => {
    for (const node of form.querySelectorAll(":scope > :is(.mi-recipients,.mi-quote)")) watch(node, updateSteer);
    updateSteer();
  });
  watch(send, sendLabel);
  watch(stop, sendLabel, {attributes:true, attributeFilter:["class","disabled"]});
  bar.addEventListener("change", selection);
  labels();
  sendLabel();
  attachments();
});
