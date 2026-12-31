// Keep the workbench's original form fields, validators and runtime actions.
document.addEventListener("DOMContentLoaded", () => {
  const id = key => document.getElementById(key);
  const settings = id("settings-dialog"), overlay = id("session-details-overlay");
  const modal = id("session-details-modal"), panel = id("status-window");
  const lang = (zh, en) => currentLocale() === "zh-CN" ? zh : en;
  const text = (node, value) => { if (node.textContent !== value) node.textContent = value; };
  const section = key => id(key).closest(".status-section,.detail-card");
  const labels = new Map();
  function label(el, zh, en) {
    el.removeAttribute("data-i18n-key");
    el.setAttribute("data-i18n-skip", "");
    labels.set(el,[zh,en]);
  }
  function fold(parent, zh, en, ...children) {
    const details = document.createElement("details");
    details.className = "dual-fold";
    const summary = document.createElement("summary");
    label(summary, zh, en);
    details.append(summary,...children);
    parent.append(details);
    return details;
  }

  const form = id("settings-form"), actions = form.querySelector(".settings-actions");
  // Let Escape dismiss an open native picker before dismissing the dialog.
  if (CSS.supports("selector(select:open)")) form.addEventListener("keydown", event => {
    if (event.key === "Escape" && form.querySelector("select:open")) event.stopPropagation();
  });
  const keyed = key => form.querySelector('[data-i18n-key="settings.' + key + '"]');
  label(id("settings-title"), "设置", "Settings");
  id("settings-subtitle").hidden = true;
  label(keyed("performanceTitle"), "加快长对话加载", "Faster long chats");
  label(keyed("performanceCopy"), "先只载入最近的消息", "Load earlier messages on demand.");
  label(keyed("applyCurrentSessionToLive"), "也用于其他进行中的对话", "Apply to other live sessions");
  const controls = form.querySelector(".settings-compact-controls");
  label(controls.querySelector("label:first-child span"), "界面语言", "Language");
  // The theme menu in the sidebar owns light, dark and every palette. This field
  // knows only two of them. It stays in the form because app.js keeps it in sync.
  id("settings-theme-select").closest("label").hidden = true;
  if (MioLaunch.workspaceOnly) {
    const accounts = document.createElement("div");
    form.append(accounts);
    form.querySelector(".host-settings-section").hidden = true;
    accounts.id = "mio-sign-in";
    accounts.className = "performance-settings-section";
    const words = document.createElement("div"), name = document.createElement("div"), note = document.createElement("div");
    name.className = "settings-section-title";
    note.className = "settings-section-copy";
    label(name, "登录", "Sign-in");
    const command=MioLaunch.loginCommand;
    const guidance=["在终端运行 "+command+" 登录 Codex。","Run "+command+" in a terminal to sign in to Codex."];
    words.append(name, note);
    const copy = document.createElement("button");
    copy.type = "button";
    copy.className = "secondary-button";
    label(copy, "复制命令", "Copy command");
    copy.onclick = async () => {
      try { await copyTextToClipboard(command); text(copy, lang("已复制", "Copied")); }
      catch (error) { reportError(error); }
    };
    accounts.append(words, copy);
    // Query the CLI on open. Its account can change outside this app.
    function showLogin([zh,en]){
      labels.set(note,[zh+"Claude Code 和 Antigravity 使用各自的登录。",en+" Claude Code and Antigravity use their own sign-ins."]);
      text(note,lang(...labels.get(note)));
    }
    let lookup;
    const syncLogin=async()=>{
      if(settings.classList.contains("hidden")){lookup=null;return}
      if(lookup)return;
      copy.hidden=true;
      showLogin(["正在检查 Codex 登录…","Checking Codex sign-in…"]);
      const current=lookup=MioLaunch.workspaceModels(true);
      try{
        const {loginNeeded}=await current;
        if(current!==lookup)return;
        copy.hidden=!loginNeeded;
        showLogin(loginNeeded?guidance:["Codex 已登录。","Codex is signed in."]);
      }catch(error){
        if(current!==lookup)return;
        showLogin([error.message,"Could not check Codex sign-in. Check the local Codex CLI."]);
      }
    };
    new MutationObserver(syncLogin).observe(settings,{attributes:true,attributeFilter:['class']});
  } else {
    if (new URLSearchParams(location.search).get("mio") !== "remote") {
      const link = DualView.accountsLink();
      link.className = "performance-settings-section mio-settings-link";
      label(link, "账号与中转", "Accounts and relay");
      link.addEventListener("click", () => closeSettingsDialog());
      form.append(link);
    }
    fold(form,"项目主机","Project hosts",form.querySelector(".host-settings-section"));
  }
  const advanced = fold(form,"Codex 对话","Codex sessions",form.querySelector(".session-defaults-section"));
  for (const [key, zh, en] of [
    ["summary","推理摘要","Reasoning summary"], ["mode","工作模式","Mode"],
    ["approval-policy","审批时机","Approval"], ["reviewer","审批人","Reviewer"],
    ["sandbox-mode","访问范围","Access"], ["personality","回复风格","Style"]
  ]) {
    const input = id("codex-" + key + "-select");
    if (!input.closest("label")) {
      const field = document.createElement("label");
      input.before(field);
      field.append(document.createElement("span"), input);
    }
    label(input.previousElementSibling, zh, en);
  }
  for (const [key,zh,en] of [
    ["summary","默认","Default"],["approval-policy","按需","On request"],["personality","默认","Default"]
  ]) label(id("codex-"+key+"-select").options[0],zh,en);
  form.append(actions);
  // Upstream saves everything on submit and closes. Here each switch saves
  // itself and the panel stays where it is, so submit runs behind it.
  form.addEventListener("change", ({target}) => {
    if (!["settings-language-select", "settings-optimize-speed-mode", "mio-notifications"].includes(target.id)) return;
    const again = () => {
      openSettingsDialog();
      target.focus({preventScroll:true});
    };
    form.requestSubmit();
    if (!state.settingsOpen) again();
  });

  modal.setAttribute("role","dialog");
  modal.setAttribute("aria-labelledby","session-detail-modal-title");
  modal.setAttribute("aria-modal","true");
  panel.setAttribute("role","group");
  panel.removeAttribute("aria-modal");
  for(const name of ["session-path","latest-user-message","latest-agent-message","session-detail-modal-title"]) id(name).setAttribute("data-i18n-skip","");
  label(modal.querySelector(".runtime-details-header .eyebrow"), "对话详情", "Chat details");
  label(section("session-path").firstElementChild, "项目目录","Project folder");
  label(section("session-runner").firstElementChild,"运行方式","Runner");
  label(section("latest-user-message").firstElementChild,"你的消息","You");
  label(section("latest-agent-message").firstElementChild,"模型回复","Assistant");
  label(section("session-variants").firstElementChild,"对话分支","Branches");
  label(section("session-warning").firstElementChild,"提示","Notice");
  label(section("status-requests").firstElementChild,"对话请求","Requests");
  label(section("status-received-files").firstElementChild,"接收的文件","Received files");
  label(section("status-alerts").firstElementChild,"异常与提醒","Alerts");
  label(section("status-diagnostics").firstElementChild,"事件记录","Events");
  label(section("status-usage").firstElementChild,"用量","Usage");
  label(section("status-rate-limits").firstElementChild,"额度","Limits");
  label(section("steer-input").firstElementChild,"补充当前任务","Steer turn");
  label(section("shell-command-input").firstElementChild,"执行终端命令","Shell command");
  label(section("shell-command-input").querySelector(".status-request-note"),
    "不受沙箱限制","Commands run on the project host outside the sandbox.");
  label(id("shell-command-submit-button"), "运行命令", "Run command");
  label(id("steer-submit-button"), "补充", "Steer");
  for (const [key,zh,en] of [
    ["goal-set","设置目标","Set goal"], ["goal-complete","标记完成","Complete"], ["goal-blocked","标记受阻","Blocked"],
    ["goal-refresh","刷新","Refresh"], ["goal-clear","清除目标","Clear goal"]
  ]) label(id(key+"-button"),zh,en);
  // Requests and alerts stay outside disclosures, including pending form controls.
  fold(panel,"最近的消息","Last exchange",section("latest-user-message"),section("latest-agent-message"));
  const goal = fold(panel,"对话目标","Goal",section("status-goal-summary"));
  const commands = fold(panel,"任务与终端","Task and terminal",panel.querySelector(".status-control-grid"));
  fold(panel,"用量与运行信息","Usage and runtime",section("status-usage"),section("status-rate-limits"),id("status-summary-grid"));
  const logs = fold(panel,"事件记录","Event log",section("status-diagnostics"));
  id("codex-goal-button").addEventListener("click", () => {goal.open=true;});
  const active = root => !root.classList.contains("hidden");
  function settingsText() {
    const zh=currentLocale()==="zh-CN";
    id("settings-optimize-speed-mode").setAttribute("aria-label",lang("加快长对话加载","Faster long chats"));
    const cards = id("host-overview-list").children;
    for (const [i,host] of state.hosts.entries()) {
      const item=cards[i];
      if (!item) continue;
      const status=host.online ? lang("在线","Online") : lang("离线","Offline");
      const name=host.platform==="darwin"?"macOS":host.platform==="linux"?"Linux":host.platform==="win32"?"Windows":host.platform;
      text(item.querySelector(".sub"),[name,status,host.codexRuntime?.version && "Codex "+host.codexRuntime.version].filter(Boolean).join(" · "));
      const [switcher, restart, update, ...other] = item.querySelector(".host-actions").children;
      update.hidden = true; // /codex-update belongs to the gateway, not the browser.
      const selected=host.hostId === state.selectedHostId;
      switcher.hidden=selected;
      item.classList.toggle("dual-current-host",selected);
      text(switcher,switcher.disabled?lang("检查中…","Checking…"):lang("切换","Switch"));
      if (zh) {
        const labels = {Restart:"重启",Reconnect:"重连",Start:"启动","Stop Local":"停止本机服务",Delete:"移除"};
        for(const b of [restart,...other]) if(labels[b.textContent])text(b,labels[b.textContent]);
      }
    }
    // Another assistant's page keeps the last Codex session selected behind it.
    const disabled=!getSelectedSession()||!!window.MioTalk?.selected();
    advanced.hidden=disabled;
    const fallback=id("session-transcript-fallback-button");
    if(!disabled && active(fallback)) {
      advanced.open=true;
      if (zh && fallback.textContent==="Start transcript fallback") text(fallback,"用历史消息继续");
    }
  }
  function statusText() {
    const s=getSelectedSession();
    if (!s) return;
    const host=getHost(s.hostId);
    const runtime=getRuntimeForSession(s) || {};
    const status=!s.live ? lang("历史对话","History")
      : getRequestsForSession(s).some(r=>r.status==="pending") ? lang(MioStatus.prompt(),"Awaiting input")
      : runtimeIsActive(runtime) ? lang(MioStatus.steps.working,"Working") : lang("已启动","Live");
    text(id("session-status"),[host?.label || s.hostId,status].join(" · "));
    const variants=id("session-variants");
    section("session-variants").hidden=variants.children.length<2;
    const canSteer=!id("steer-input").disabled, canRun=!id("shell-command-input").disabled;
    commands.hidden=!canSteer&&!canRun;
    section("steer-input").hidden=!canSteer;
    section("shell-command-input").hidden=!canRun;
    const fallback="This managed session does not expose a runtime command yet.";
    section("session-warning").hidden=id("session-warning").textContent===fallback;
    for (const name of ["status-requests","status-alerts","status-received-files"]) {
      const list=id(name);
      section(name).hidden=!list.children.length || !!list.querySelector(":scope>.empty-state");
    }
    logs.hidden=!!id("status-diagnostics").querySelector(":scope>.empty-state");
    const hasGoal = !id("goal-objective-input").disabled;
    goal.hidden=!hasGoal && !runtime.goal;
    if (!goal.hidden) text(id("status-goal-note"),hasGoal ? lang("","The goal applies to this chat.") : lang("继续本次对话后可修改目标。","Resume this chat to change its goal."));
    for(const node of modal.querySelectorAll(".status-diagnostic-data,.status-diagnostic-detail,.status-diagnostic-message,.status-alert-message")) {
      text(node,DualActivity.mask(node.textContent));
    }
    if (currentLocale()!=="zh-CN") return;
    for (const node of id("status-received-files").querySelectorAll(".status-request-meta")) {
      text(node,node.textContent.replace(/^Received /,"收到于 ").replace(" | Expires "," · 过期于 ").replace(" | No expiry reported",""));
    }
    for (const a of id("status-received-files").querySelectorAll("a")) text(a,a.hasAttribute("download") ? "保存" : "打开");
    for (const node of id("status-alerts").querySelectorAll(".status-alert-top span:first-child")) {
      const title = {WARNING:"提醒",ERROR:"异常",INFO:"消息"}[node.textContent];
      if(title)text(node,title);
    }
    for(const node of id("status-alerts").querySelectorAll(".status-alert-source")) {
      const title={runtime:"会话运行",connection:"连接",agent:"主机",session:"对话",relay:"中继",turn:"当前任务"}[node.textContent];
      if(title)text(node,title);
    }
    const goalSummary=id("status-goal-summary");
    if(runtime.goal) {
      text(goalSummary,goalSummary.textContent
        .replace(/^Status: (.*)$/m,(_,v)=>"状态 "+({active:"进行中",completed:"已完成",complete:"已完成",blocked:"已受阻",paused:"已暂停"}[v] || v))
        .replace(/^Objective: /m,"目标 ").replace(/^Token budget: /m,"用量上限 ").replace(/^Usage: /m,"已用 "));
    }
    const values={
      "Managed Runner":"托管对话","Imported History":"已导入的历史对话","Imported History + Live Tail":"历史对话 · 实时同步",
      "This session is imported from .codex history only. It does not have a live process until you resume or fork it.":"已载入历史消息，继续对话后启动对话。",
      "This session is being tailed from .codex history in real time. Control actions still require a managed Codex app-server session.":"正在同步其他窗口的对话，切回托管对话后可以操作。",
      "This live session had to fall back to history transcript bootstrapping because the original native Codex thread was not available.":"原线程暂不可用，本次对话已根据历史消息恢复。",

      "No token usage reported yet.":"暂无用量数据","No rate limit snapshot yet.":"暂无额度数据",
      "No native goal is active for this thread.":"尚未设置目标",
      "Interrupt Active Turn":"中断任务","End Live Session":"结束对话","Ending Session...":"正在结束…","Compact Context":"压缩上下文",
      "Host":"项目主机","Session ID":"会话编号","Bridge":"连接","Phase":"进度","Thread":"线程","Turn":"当前轮次","Context":"上下文","Runner":"运行方式",
      "Active":"活跃","In progress":"处理中","Working":"处理中","Thinking":"思考中","Running":"运行中","Processing":"处理中",
      "Ready":"就绪","Disconnected":"已断开","Reconnecting":"重连中","Stopped":"已停止","Completed":"已完成","Ended":"已结束",
      "Idle":"空闲","Connected":"已连接","Connecting":"连接中","Live":"已启动","Online":"在线","Offline":"离线","unknown":"未知","Unknown":"未知","none":"无",
      "History only":"历史对话","History Only":"历史对话","No context window reported yet.":"暂无上下文数据","Waiting for token usage or task metadata":"等待用量数据","Latest input / window | current estimate":"最近输入与上下文窗口的估计比例"
    };
    for(const key of ["session-warning","session-runner","status-goal-summary","interrupt-turn-button","end-session-status-button","compact-thread-button"]) {
      const node=id(key);
      if (Object.hasOwn(values,node.textContent)) text(node,values[node.textContent]);
    }
    if(id("latest-user-message").textContent==="No recent user prompt captured.") text(id("latest-user-message"),"暂无消息");
    if(id("latest-agent-message").textContent==="No recent agent reply captured.") text(id("latest-agent-message"),"暂无回复");
    const names={"Last turn total":"上一轮","Input":"输入","Output":"输出","Reasoning":"推理","Session total":"本次对话","Context window":"上下文窗口","Plan":"套餐","Primary":"短期已用","Secondary":"长期已用","Credits":"余额","Reached":"已达限制"};
    for(const key of ["status-usage","status-rate-limits"]) {
      const node=id(key);
      text(node,values[node.textContent] || node.textContent.replace(/([A-Za-z][A-Za-z ]*): /g,(_,k)=>(names[k] || k)+" ").replaceAll(" | "," · ").replace(/ min$/gm," 分钟"));
    }
    for(const node of id("status-summary-grid").querySelectorAll(".status-summary-card > div")) {
      const v=node.textContent;
      text(node,Object.hasOwn(values,v)?values[v]:DualActivity.mask(v)
        .replace(/^For (.+?) \| Last ping (.+?) ago$/,"已连接 $1 · $2 前有响应")
        .replace(/^Last ping (.+) ago$/,"$1 前有响应").replace(/^For /,"已连接 ")
        .replace(/^Updated (.+) ago$/,"$1 前更新").replace(/^Busy for /,"已用时 ")
        .replace(/^Native thread /,"原线程 ").replace(/^In progress \| /,"进行中 · "));
      if(node.hasAttribute("title")) node.title=node.textContent;
    }
    id("steer-input").placeholder="补充要求，继续当前任务";
    id("shell-command-input").placeholder="输入终端命令";
    id("goal-objective-input").placeholder="希望这次对话完成什么？";
    id("goal-token-budget-input").placeholder="用量上限（Token）";
  }
  function updateLabels() {
    for(const [node,[zh,en]] of labels) text(node,lang(zh,en));
  }
  // Observe the two upstream rerender anchors instead of every message and form change.
  function watchDialog(root,content,update) {
    const observer=new MutationObserver(()=>{
      if(!active(root)) {
        if(root===overlay) {
          for(const expanded of modal.querySelectorAll(".dual-fold[open]")) expanded.open=false;
          modal.scrollTop=0;
        }
        return;
      }
      updateLabels();
      update();
    });
    observer.observe(root,{attributes:true,attributeFilter:["class"]});
    observer.observe(content,{childList:true});
  }
  updateLabels();
  watchDialog(settings,id("host-overview-list"),settingsText);
  watchDialog(overlay,id("status-summary-grid"),statusText);
});
