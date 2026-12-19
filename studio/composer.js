// Keep the upstream controls, their draft, paste, confirmation and submit handlers.
document.addEventListener("DOMContentLoaded", () => {
  if (matchMedia("(max-width:720px)").matches) return;
  const el = id => document.getElementById(id);
  const form = el("input-form");
  const send = el("codex-send-button");
  const stop = el("codex-interrupt-button");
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
  modelPanel.prepend(status);
  bar.append(tools, permissions, model, send, stop);
  form.querySelector(".composer-session-toolbar").remove();
  form.querySelector(".composer-action-stack").remove();
  form.append(bar);
  form.classList.add("dual-compose");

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
  function displayModel(id) {
    return id.replace(/^gpt-/i, "GPT-").replace(/-(astra|sol|codex|mini)(?=-|$)/gi,
      (_, part) => " " + part[0].toUpperCase() + part.slice(1));
  }
  function selection() {
    const session = getSelectedSession();
    const options = getComposerOptionsForSession(session);
    const modelId = options.model || el("codex-model-input").value;
    label(modelName, modelId ? displayModel(modelId) : lang("默认模型", "Default model"));
    label(effortName, options.effort ? reasoningEffortLabel(options.effort).split(" / ")[0] : lang("自动", "Auto"));
    const tag = lang("下次发送", "Next message");
    name(modelTrigger, tag + " · " + modelName.textContent + " · " + effortName.textContent);
    modelTrigger.classList.toggle("dual-attention", status.matches(".warning,.error"));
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
    name(tools.firstChild, lang("添加附件或使用工具", "Add files or use tools"));
    label(el("codex-file-picker-button"), lang("添加图片或文件", "Attach files or images"));
    label(el("codex-clear-attachments-button"), lang("清空附件", "Clear attachments"));
    name(stop, lang("停止当前任务", "Stop current task"));
    modelPanel.querySelector(".composer-api-control > span").textContent = lang("连接方式", "Connection");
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
  }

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
  watch(status, selection, {childList:true, attributes:true, attributeFilter:["class"]});
  watch(el("codex-attachment-chips"), attachments);
  watch(send, sendLabel);
  watch(stop, sendLabel, {attributes:true, attributeFilter:["class"]});
  bar.addEventListener("change", selection);
  labels();
  sendLabel();
  attachments();
});
