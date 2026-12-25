// Dual's desktop shell keeps the upstream session/permission and transcript controllers.
window.DualView = (() => {
  const byId = id => document.getElementById(id);
  const chinese = () => document.documentElement.lang !== "en";

  // WebKit can dispatch the IME's Enter after compositionend with only keyCode
  // 229 left. Keep it out of both Mio shortcuts and the upstream submit handler
  // without cancelling native text input or intercepting xterm's shadow DOM.
  let composing;
  window.addEventListener("compositionstart", e => { composing = e.target; }, true);
  window.addEventListener("compositionend", () => { composing = null; }, true);
  window.addEventListener("blur", e => { if (e.target === composing) composing = null; }, true);
  window.addEventListener("keydown", e => {
    if (e.target !== composing && !e.isComposing && e.keyCode !== 229) return;
    if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement)
      e.stopImmediatePropagation();
  }, true);

  const copy = {
    "Show New": "新对话", "Hide New": "新对话", "New In Directory": "创建",
    "Use Selected Path": "恢复当前目录", "Browse": "浏览", "Active host": "项目主机",
    "No host selected": "尚未选择主机", "No session selected": "新会话",
    "Selected Host": "项目主机", "Switch active host": "切换项目主机",
    "Creating Session...": "正在创建会话…", "Optional conversation title": "会话标题（可选）",
    "Tap a folder to enter it, then use the current directory.": "打开项目文件夹，再点「使用此目录」。",
    "Choose a host to browse its directories.": "请先选择项目主机。",
    "No recent workspace paths were discovered for this host yet.": "这台主机还没有最近使用的目录。",
    "No root paths were reported by this host.": "没有可用的根目录。",
    "Loading directories from the selected host...": "正在读取项目目录…",
    "This folder does not have any visible subdirectories.": "这个文件夹下没有可见的子目录。",
    "Choose a host first, then browse directories on that machine.": "请先选择项目主机。",
    "Use This Directory": "使用此目录", "Roots": "常用位置", "Recent": "最近使用", "Folders": "子文件夹",
    "Up": "上一级", "Refresh": "刷新", "Directory Picker": "选择项目目录",
    "Close": "关闭", "Cancel": "取消", "Save": "保存", "Settings": "设置",
    "Resume From History": "继续对话", "Resuming History...": "正在恢复…",
    "Resume": "继续对话", "Rebind & Resume": "重新绑定并继续",
    "Live Session": "会话已连接", "Start Session": "开始会话", "Join Running Session": "进入会话",
    "Type here to resume this history point into a new live branch...": "从此处继续，将保留原会话…",
    "Type here to resume this history session as live...": "输入消息即可继续这段对话，可直接粘贴图片",
    "Send a follow-up prompt to the live managed session...": "输入消息，或直接粘贴图片",
    "Join or start a live session first...": "请新建会话或打开一段历史对话",
    "Skills": "技能", "Alerts": "提醒", "Rename": "重命名", "Export": "导出",
    "Terminal": "终端", "Open terminal": "打开终端", "Open Terminal": "打开终端",
    "Save to collection...": "添加到收藏夹…", "Collection settings": "管理收藏夹",
    "Default collection keeps every visible session.": "所有可见会话", "System": "系统",
    "Delete": "删除", "Empty trash": "清空回收站",
    "Move to trash": "移到回收站", "Restore": "恢复", "Remove": "移除",
    "Plan": "计划", "Goal": "目标", "Review": "审查", "Send": "发送", "Interrupt": "停止",
    "Queue": "排队", "End Session": "结束会话", "Stop All": "全部停止",
    "Stop Session": "停止会话", "Stopping Session...": "正在停止…",
    "Stop every live managed Codex session attached to this relay only.": "停止本工作台中所有正在运行的托管会话。",
    "Recheck Accepted Run": "检查已接收的任务", "Rebinding & Resuming...": "正在恢复…",
    "Update Host Agent": "更新主机服务", "Resume History Again": "再次恢复历史会话",
    "Cannot Resume": "无法恢复", "Fork New Branch": "新建分支",
    "No Running Session": "没有运行中的会话", "Already Joined": "已进入会话",
    "History": "历史", "Live": "进行中", "Current": "引用此对话", "Others": "引用其他对话",
    "Attach the current conversation export": "把当前对话作为附件", "Attach exports from other conversations": "从其他对话中选择要引用的内容",
    "Import Conversation": "引用对话", "Attach history": "附加对话记录",
    "Opening...": "正在打开…", "History only": "历史会话", "Plan Mode": "计划模式",
    "Attach files": "添加文件", "Clear files": "清空附件", "Top": "顶部", "Bottom": "底部", "Bottom *": "底部 · 有新消息",
    "Copied": "已复制", "Copy ID": "复制会话 ID", "Copy Dir": "复制路径", "Mark all read": "全部已读",
    "New Messages": "新消息", "Unread Codex replies": "未读回复", "No unread Codex messages.": "没有未读回复。",
    "Loading...": "正在加载…", "Loading history...": "正在读取历史记录…",
    "Waiting for the managed session transcript...": "在下方输入第一条消息。",
    "No transcript preview was captured for this imported session.": "暂无预览。可以直接输入消息继续这段对话。",
    "New session": "新会话", "Rename conversation": "重命名会话", "Rename Session": "重命名会话",
    "No session": "尚未开始", "Copy": "复制", "Run settings": "运行设置",
    "Path on selected host, e.g. /home/me/project or D:\\work\\repo": "项目目录，或点右侧浏览"
  };
  const zh = value => chinese() && Object.hasOwn(copy, value) ? copy[value] : value;
  const el = (type, cls, value) => {
    const x = document.createElement(type);
    x.className = cls;
    if (value) x.textContent = value;
    return x;
  };
  const projects = new Map();
  let activeKey = "";
  const text = (zh,en) => chinese() ? zh : en;
  function iconButton(button, name, label) {
    button.title=label;
    button.setAttribute("aria-label",label);
    if(button.dataset.dualShape!==name || !button.querySelector("svg")) {
      button.dataset.dualShape=name;
      button.replaceChildren(DualIcon(name));
    }
  }
  let newChat;
  function newButton(button, collapsed) {
    const title=text("新对话","New chat");
    if (button.textContent!==title || !button.firstElementChild) {
      button.replaceChildren(DualIcon("square-pen"),title);
    }
    button.setAttribute("aria-expanded",String(!collapsed));
    newChat?.sync(collapsed);
  }
  // Keep the relay's form, host checks, launch lock and directory browser.
  function installNewChat() {
    const button=byId("toggle-new-session-button"), panel=byId("new-session-body");
    const cwd=byId("new-session-cwd"), label=byId("new-session-label");
    const browse=byId("browse-directory-button"), reset=byId("use-selected-path-button");
    const submit=byId("new-session-submit-button"), actions=submit.parentElement;
    const picker=byId("directory-picker-overlay");
    panel.setAttribute("role","dialog");
    panel.setAttribute("aria-label",text("新对话","New chat"));
    button.setAttribute("aria-haspopup","dialog");
    button.setAttribute("aria-keyshortcuts","Alt+N");
    const title=el("strong",""), location=el("span","");
    const project=el("div","mio-project-location"), names=el("div","");
    names.append(title,location);
    project.append(DualIcon("folder",18),names,browse);
    browse.textContent=text("更换","Browse");
    browse.title=text("浏览项目目录","Browse project folders");
    const fields=cwd.parentElement;
    fields.before(project);
    fields.id="mio-project-fields";
    cwd.placeholder=text("项目目录","Project folder");
    cwd.setAttribute("aria-label",cwd.placeholder);
    label.setAttribute("aria-label",text("对话标题","Chat title"));
    reset.textContent=text("恢复当前目录","Restore folder");
    fields.append(reset,label);
    const edit=el("button","mio-project-edit");
    edit.type="button";
    edit.setAttribute("aria-controls",fields.id);
    edit.append(DualIcon("chevron-down",13),text("标题与路径","Title and path"));
    actions.prepend(edit);
    const expand=open=>{
      fields.hidden=!open;
      edit.setAttribute("aria-expanded",String(open));
    };
    const open=()=>panel.matches(":popover-open");
    let draft, pendingPath, browsing=false;
    const refresh=()=>{
      const path=cwd.value.trim();
      title.textContent=path.split(/[\\/]/).filter(Boolean).pop() || path || text("选择项目目录","Choose a project folder");
      const host=getHost(state.selectedHostId);
      location.textContent=[host?.label,path].filter(Boolean).join(" · ");
      location.title=location.textContent;
      reset.hidden=!draft.base || path===draft.base;
    };
    const position=()=>{
      const anchor=button.getBoundingClientRect();
      const left=anchor.right+10, top=anchor.top-5;
      const side=left+panel.offsetWidth<=innerWidth-10;
      panel.style.left=Math.max(10,Math.min(side?left:anchor.left,innerWidth-panel.offsetWidth-10))+"px";
      panel.style.top=Math.max(10,Math.min(side?top:anchor.bottom+5,innerHeight-panel.offsetHeight-10))+"px";
    };
    const layout=new ResizeObserver(()=>{if(open())position();});
    const present=()=>{
      refresh();
      renderNewSessionLaunchState();
      panel.showPopover();
      position();
      layout.observe(button);
      layout.observe(panel);
      (cwd.value.trim()?submit:cwd).focus({preventScroll:true});
    };
    const dismiss=()=>{
      state.newSessionCollapsed=true;
      renderSidebarSections();
    };
    const sync=collapsed=>{
      if(collapsed) {
        if(open()) {
          layout.disconnect();
          panel.hidePopover();
        }
        return;
      }
      if(browsing || (open() && draft.host===state.selectedHostId && pendingPath===undefined))return;
      const session=getSelectedSession();
      const base=pendingPath || window.MioTalk?.cwd() || (session?.hostId===state.selectedHostId && session.cwd) || "";
      pendingPath=undefined;
      if(!draft || draft.host!==state.selectedHostId || draft.base!==base) {
        draft={host:state.selectedHostId,base};
        cwd.value=base;
        label.value="";
        setNewSessionLaunchError(null);
      }
      expand(!cwd.value || !!label.value || cwd.value!==base);
      present();
    };
    edit.onclick=()=>{
      expand(fields.hidden);
      if(!fields.hidden)(cwd.value?label:cwd).focus();
    };
    cwd.addEventListener("input",()=>{
      refresh();
      if(state.newSessionLaunchError)setNewSessionLaunchError(null);
    });
    cwd.form.addEventListener("submit",event=>{
      if(cwd.value.trim())return;
      event.preventDefault();
      event.stopImmediatePropagation();
      expand(true);
      cwd.focus();
      setNewSessionLaunchError(new Error(text("请选择或输入项目目录。","Choose or enter a project folder.")));
    },true);
    reset.addEventListener("click",event=>{
      event.stopImmediatePropagation();
      cwd.value=draft.base;
      refresh();
      renderNewSessionLaunchState();
      cwd.focus();
    },true);
    // A directory dialog takes the place of this popover. Restore the draft
    // after either Select or Cancel, without deriving a title from the path.
    browse.addEventListener("click",()=>{
      browsing=true;
      const savedTitle=label.value;
      if(state.directoryPicker.hostId!==state.selectedHostId)state.directoryPicker.currentPath="";
      layout.disconnect();
      panel.hidePopover();
      const observer=new MutationObserver(()=>{
        if(!picker.classList.contains("hidden"))return;
        observer.disconnect();
        browsing=false;
        label.value=savedTitle;
        if(cwd.value.trim())setNewSessionLaunchError(null);
        if(!state.newSessionCollapsed)present();
      });
      observer.observe(picker,{attributes:true,attributeFilter:["class"]});
    },true);
    const outside=e=>{
      if(open() && !button.contains(e.target) && !panel.contains(e.target))dismiss();
    };
    document.addEventListener("pointerdown",outside,true);
    document.addEventListener("focusin",outside);
    document.addEventListener("keydown",e=>{
      if(e.key==="Escape" && open() && !e.isComposing) {
        e.preventDefault();
        e.stopPropagation();
        dismiss();
        button.focus({preventScroll:true});
      }
    },true);
    window.addEventListener("resize",()=>{if(open())position();});
    return {sync,show(path){
      if(state.navigatorCollapsed)byId("toggle-navigator-button").click();
      pendingPath=path;
      if(state.newSessionCollapsed)button.click();
      else sync(false);
    }};
  }
  function tidyTitle(value,id) {
    const title=String(value || "").trim();
    if (!title || title===id || /^(?:[a-f0-9]{8}-[a-f\d-]{27}|[a-f0-9]{32,})$/i.test(title)) {
      return text("新对话","New chat");
    }
    return (window.MioTalk?.taskTitle(title)||title).replace(/\s+/g," ");
  }
  // Switching inside the same transcript swaps its rows at once. Only the
  // visible scroller eases in, and the next switch cuts the last one short.
  let turning;
  function turnPage() {
    turning?.cancel();
    turning=calm.matches?null:byId("session-log").animate([{opacity:.5},{opacity:1}],{duration:130,easing:"ease-out"});
  }
  function selectSessionTitle(session) {
    if (!document.documentElement.classList.contains("mb-open")) MioNavigation.changed();
    window.MioTalk?.bind(session);
    const header=byId("session-title");
    const topic=session ? tidyTitle(session.title,session.sessionId) : text("新对话","New chat");
    // A member goes by one name in the sidebar and here. The topic stays on hover.
    const title=session&&window.MioTalk?.person("codex:"+session.hostId+":"+session.sessionId)?.alias||topic;
    if (header.textContent!==title) header.textContent=title;
    header.title=title===topic?"":topic;
    const menu=byId("dual-caption");
    if (!session || menu.dataset.session!==session.sessionId) {
      menu.open=false;
      if(session)turnPage();
    }
    menu.dataset.session=session?.sessionId || "";
    if(session) menu.firstElementChild.removeAttribute("tabindex");
    else menu.firstElementChild.tabIndex=-1;
  }
  const clocks = new Map();
  function messageTime(meta,timestamp) {
    const when = new Date(timestamp);
    const locale = chinese() ? "zh-CN" : "en-GB";
    if(!clocks.has(locale))clocks.set(locale,{
      time:new Intl.DateTimeFormat(locale,{hour:"2-digit",minute:"2-digit",hourCycle:"h23"}),
      full:new Intl.DateTimeFormat(locale,{year:"numeric",month:"numeric",day:"numeric",hour:"numeric",minute:"numeric",second:"numeric"})
    });
    const clock=clocks.get(locale);
    meta.textContent=timestamp && Number.isFinite(when.getTime()) ? clock.time.format(when) : "";
    if(meta.textContent)meta.title=clock.full.format(when);
  }
  function messageActions(toolbar,button,meta,session,entry) {
    messageTime(meta,entry.timestamp);
    iconButton(button,"copy",text("复制","Copy"));
    toolbar.append(MioReply.codexButton(toolbar,button));
    window.MioTalk?.codexActions(toolbar,button,session,entry.speaker);
  }
  function copyFeedback(button) {
    const label=button.title;
    button.disabled=true;
    iconButton(button,"check",text("已复制","Copied"));
    window.setTimeout(()=>{
      iconButton(button,"copy",label);
      button.disabled=false;
    },1200);
  }
  // The upstream runtime panel supplies the one-second clock and stream events.
  let progressLine;
  function updateProgress(session,{icon="history",activity,...progress}={}) {
    const bar=byId("dual-state"),active=icon==="codex";
    progressLine??=DualActivity.pulse({bar,fallback:()=>byId("dual-detail").click(),collapse:()=>scrollTranscriptTo("bottom")});
    const selected=byId("session-list")?.querySelector(".conversation-card[aria-current=page]:not(.mi-row) .mio-person");
    selected?.classList.toggle("mi-running",active);
    if(bar.dataset.icon!==icon)bar.dataset.icon=icon;
    byId("session-log").classList.toggle("mio-working",active);
    const key=active&&"codex:"+session.hostId+":"+session.sessionId;
    const person=active&&(window.MioTalk?.person(key)||{id:key,provider:"codex"});
    progressLine.update({...progress,active,person,icon:active?null:icon,
      activity:activity&&byId("session-log").contains(activity)?activity:null});
  }

  // Restore the columns before the parser paints the sidebar or transcript.
  const navKey = "mobile-codex-remote.navigator-collapsed.v2";
  const widthKey = "mio.sidebar.width";
  const shell = document.querySelector(".shell");
  const narrow = matchMedia("(max-width:980px)");
  shell.classList.toggle("navigator-collapsed",narrow.matches||localStorage.getItem(navKey)==="true");
  // Below 980px the sidebar is a drawer over the work. Crossing that width folds
  // it away, and coming back restores the column as it was.
  function installDrawer() {
    let wide=localStorage.getItem(navKey)==="true";
    const fold=collapsed=>{
      if(state.navigatorCollapsed===collapsed)return;
      state.navigatorCollapsed=collapsed;
      renderNavigatorLayout();
    };
    if(narrow.matches)fold(true);
    narrow.addEventListener("change",()=>{
      if(narrow.matches){wide=state.navigatorCollapsed;fold(true);return}
      fold(wide);
      localStorage.setItem(navKey,String(wide));
    });
    document.addEventListener("pointerdown",e=>{
      if(narrow.matches&&e.target.closest?.(".shell>:not(.sidebar)")&&!e.target.closest("button"))fold(true);
    });
  }
  function sidebarWidth(width) {
    if (width === null) return shell.style.removeProperty("--dual-side");
    const pixels = Math.round(Math.min(520,Math.max(195,width)));
    shell.style.setProperty("--dual-side","min(35vw,"+pixels+"px)");
  }
  function restoreWidth() { sidebarWidth(localStorage.getItem(widthKey)); }
  restoreWidth();

  function installSidebarResize() {
    // Pointer capture routes the drag, but WebKit can still start a text
    // selection on mousedown. Cover the lazily mounted right rails too.
    document.addEventListener("mousedown", e => {
      if (e.button !== 0) return;
      const handle = e.target.closest('[role="separator"][aria-orientation="vertical"]');
      if (!handle) return;
      e.preventDefault();
      handle.focus({preventScroll:true});
    }, true);
    const sidebar = shell.querySelector(".sidebar");
    const grip = el("div", "mio-sidebar-grip");
    grip.role = "separator";
    grip.tabIndex = 0;
    grip.ariaOrientation = "vertical";
    grip.ariaLabel = text("调整侧栏宽度", "Resize sidebar");
    grip.title = text("拖动调整宽度，双击或按 Enter 复位", "Drag to resize. Double-click or press Enter to reset.");
    grip.ariaValueMin = "195";
    grip.ariaValueMax = "520";
    sidebar.after(grip);
    window.addEventListener("storage", e => { if (e.key === widthKey) restoreWidth(); });
    new ResizeObserver(([{contentRect:{width}}]) => {
      if (grip.offsetWidth) grip.ariaValueNow = String(sidebar.offsetWidth);
      const limit=width<=215?2:3;
      if(!width||limit===positionLimit)return;
      positionLimit=limit;
      if(sidebar.querySelector(".mi-position"))requestAnimationFrame(renderConversationNav);
    }).observe(sidebar);
    const finish = start => {
      // A preview can temporarily narrow the rail. Keep the saved width
      // when a click, cancelled drag or key press didn't change the layout.
      if (start !== null && sidebar.offsetWidth !== start) {
        localStorage.setItem(widthKey, String(sidebar.offsetWidth));
      }
      restoreWidth();
      shell.classList.remove("mio-sidebar-sizing");
    };
    const reset = () => { localStorage.removeItem(widthKey); restoreWidth(); };
    grip.ondblclick = reset;
    grip.onkeydown = e => {
      if (e.key === "Enter") return reset();
      if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
      e.preventDefault();
      const start = sidebar.offsetWidth;
      shell.classList.add("mio-sidebar-sizing");
      sidebarWidth(start + (e.key === "ArrowRight" ? 1 : -1) * (e.shiftKey ? 40 : 10));
      finish(start);
    };
    grip.onpointerdown = e => {
      if (!e.isPrimary || e.button !== 0) return;
      const start = sidebar.getBoundingClientRect().width;
      const id = e.pointerId;
      grip.setPointerCapture(id);
      shell.classList.add("mio-sidebar-sizing");
      grip.onpointermove = event => {
        if (event.pointerId === id) sidebarWidth(start + event.clientX - e.clientX);
      };
      grip.onpointerup = grip.onpointercancel = grip.onlostpointercapture = event => {
        if (event.pointerId !== id) return;
        grip.onpointermove = grip.onpointerup = grip.onpointercancel = grip.onlostpointercapture = null;
        finish(event.type === "pointerup" ? Math.round(start) : null);
      };
    };
  }
  function currentRoute() {
    const board = window.MioBoard?.route();
    if (board) return board;
    if (window.MioTalk?.selected()) return "dialog/" + MioTalk.selected();
    const session = getSelectedSession();
    return session && "chat/" + getSessionKey(session);
  }
  async function restoreRoute(key) {
    if (key.startsWith("dialog/")) return MioTalk.open(key.slice(7));
    if (!key.startsWith("chat/")) return MioBoard.restoreRoute(key);
    const id = resolveComposerSessionKey(key.slice(5));
    const session = state.sessions.find(item => getSessionKey(item) === id);
    if (!session || indexedOnly(session) || isConversationHiddenByTrash(session)) return false;
    try {
      await selectSession(session, {trusted:true});
      return getSessionKey(getSelectedSession()) === id;
    } catch (error) {
      reportError(error);
      return false;
    }
  }
  // One way to accounts and the relay, shared by the sidebar and Settings.
  // A browser follows the link. The Mac app keeps this document mounted and
  // shows the other one, so no draft or attachment has to be given up.
  const gatewayHome="http://127.0.0.1:19420/";
  const gatewayApp=window.webkit?.messageHandlers?.mioGateway;
  const askGateway=request=>gatewayApp.postMessage(request).catch(reportError);
  function accountsLink(section="pool") {
    const link=el("a","");
    link.href=gatewayHome+"#"+section;
    link.rel="noopener noreferrer";
    if(!gatewayApp)link.target="_blank";
    return link;
  }
  function installAccounts(settings) {
    if(new URLSearchParams(location.search).get("mio")==="remote")return;
    const local=MioLaunch.workspaceOnly;
    const row=el("div","mio-accounts-row"), entry=local?el("button",""):accountsLink();
    entry.id="mio-accounts";
    entry.append(DualIcon("route"),local?text("账号与登录","Sign-in"):text("账号与中转","Accounts and relay"));
    row.append(entry);
    settings.before(row);
    if(local) {
      // No gateway here. Its counterpart is the sign-in row in Settings.
      entry.type="button";
      entry.onclick=()=>{
        if(byId("settings-dialog").classList.contains("hidden"))settings.click();
        const login=byId("mio-sign-in");
        login?.scrollIntoView({block:"center"});
        if(!matchMedia("(prefers-reduced-motion: reduce)").matches)login?.animate([{backgroundColor:"var(--mio-picked)"},{backgroundColor:"transparent"}],{duration:1200,easing:"ease-in"});
      };
      return;
    }
    if(!gatewayApp)return;
    document.addEventListener("click",e=>{
      const link=e.target.closest?.('a[href^="'+gatewayHome+'#"]');
      if(!link)return;
      e.preventDefault();
      if(navigator.userActivation.isActive)askGateway({url:link.href});
    },true);
    const pages=el("button","mio-accounts-pages");
    pages.type="button";
    pages.setAttribute("aria-haspopup","menu");
    iconButton(pages,"chevron-down",text("选择账号与中转页面","Choose a page"));
    pages.onclick=row.oncontextmenu=e=>{
      e.preventDefault();
      const {left,top}=row.getBoundingClientRect();
      askGateway({x:left,y:top});
    };
    row.append(pages);
  }
  function installShell() {
    installSidebarResize();
    installDrawer();
    MioNavigation.install(currentRoute, restoreRoute, () => DualIcon("chevron-right",20),
      document.querySelectorAll("#toggle-navigator-button, .mb-head > button:first-child, .mi-heading > button:first-child"));
    newChat=installNewChat();
    const search=byId("session-search-form"), button=byId("dual-search-toggle"), input=byId("session-search-input");
    const caption=byId("dual-caption"), more=byId("dual-menu");
    const top=byId("scroll-transcript-top-button"), bottom=byId("scroll-transcript-bottom-button");
    const log=byId("session-log");
    log.classList.add("mi-messages");
    document.querySelectorAll("[data-dual-icon]").forEach(node => node.replaceChildren(DualIcon(node.dataset.dualIcon), ...Array.from(node.childNodes).filter(n=>n.nodeType===3)));
    // The live count is rewritten by search. Keep the disclosure beside it, and
    // the host picker, which says a name only for another or an offline machine.
    const filters=document.querySelector(".selected-host-section .dual-filters");
    const toggle=filters.querySelector("summary"), count=byId("session-search-summary");
    const heading=el("div","mio-history-tools");
    filters.before(heading);
    heading.append(count,byId("host-switcher").closest(".host-switcher-row"),filters);
    // Upstream hides these two for the phone's native select. Its rule is both
    // layered and !important, so no later stylesheet can bring them back.
    byId("host-switcher-button").classList.remove("mobile-select-button");
    byId("host-switcher-menu").classList.remove("mobile-select-menu");
    iconButton(byId("close-sidebar-navigator-button"),"panel-left",text("收起侧栏","Hide sidebar"));
    count.dataset.empty=text("项目与会话","Projects and chats");
    toggle.title=text("收藏与排序","Collections and sorting");
    toggle.setAttribute("aria-label",toggle.title);
    iconButton(byId("collection-menu-button"),"bookmark",text("选择收藏夹","Select collection"));
    iconButton(byId("collection-settings-button"),"settings",text("管理收藏夹","Manage collections"));
    filters.addEventListener("keydown",e=>{
      if(e.key==="Escape"&&filters.open&&!e.defaultPrevented){
        filters.open=false;
        toggle.focus();
      }
    });
    const settings=byId("open-settings-button");
    iconButton(settings,"settings",text("设置","Settings"));
    settings.append(settings.title);
    installAccounts(settings);
    const theme=document.createElement("button");
    theme.id="dual-theme-toggle";
    theme.type="button";
    settings.after(theme);
    const isDark=()=>document.documentElement.dataset.theme==="dark-tech";
    const syncTheme=()=>iconButton(theme,isDark()?"sun":"moon",
      isDark()?text("切换浅色","Switch to light mode"):text("切换深色","Switch to dark mode"));
    theme.onclick=()=>MioAppearance.choose(!isDark());
    MioAppearance.mount(theme,DualIcon('chevron-down',14));
    window.addEventListener("mio:appearance",syncTheme);
    syncTheme();
    more.querySelector("summary").replaceChildren(DualIcon("ellipsis",19));
    // Without a conversation there are no conversation tools to hold this one.
    const side=el("button","mio-home-side");
    side.type="button";
    iconButton(side,"panel-right",text("工作区侧栏","Side panel"));
    more.before(side);
    side.hidden=!window.MioSide?.trigger(side);
    iconButton(top,"arrow-up",text("回到开头","Back to top"));
    iconButton(bottom,"arrow-down",text("跳到最新消息","Jump to latest"));
    let atEnd=false;
    const jump=()=>{
      const above=log.scrollTop;
      const below=log.scrollHeight-log.clientHeight-above;
      top.hidden=above<log.clientHeight;
      bottom.hidden=atEnd=below<55;
    };
    log.addEventListener("scroll",jump,{passive:true});
    // The status row and a growing composer take height from the log. A reader
    // at the end stays there; anyone reading further up is left alone.
    const resize=new ResizeObserver(([{contentRect}])=>{
      MioStream.updatePainting(contentRect.height>0);
      if(!contentRect.height)return;
      if(atEnd&&!isTranscriptUserDetached(log.dataset.sessionKey))log.scrollTop=log.scrollHeight;
      jump();
    });
    resize.observe(log);
    jump();
    const toggleSearch=(open)=>{
      search.hidden=!open;
      button.setAttribute("aria-expanded",String(open));
      if (open) {input.focus();input.select();}
      else if(input.value) {byId("clear-session-search-button").click();}
    };
    if(!input.value)search.hidden=true;
    button.onclick=()=>toggleSearch(search.hidden);
    input.addEventListener("keydown",e=>{
      if (e.key==="Escape") {toggleSearch(false);button.focus();}
    });
    document.addEventListener("keydown",e=>{
      if(e.altKey && !e.metaKey && !e.ctrlKey && e.code==="KeyN" && !e.isComposing) {
        if(document.querySelector(".settings-overlay:not(.hidden),.runtime-details-overlay:not(.hidden),.directory-picker-overlay:not(.hidden)"))return;
        e.preventDefault();
        if(window.MioBoard?.route())MioBoard.newConversation();
        else newProject("").catch(reportError);
      }
      if(e.key==="Escape") {
        if(caption.open)caption.querySelector("summary").focus();
        if(more.open)more.querySelector("summary").focus();
        caption.open=more.open=false;
      }
    });
    const details=()=>{
      caption.open=false;
      byId("session-details-button").click();
    };
    byId("dual-detail").onclick=details;
    document.addEventListener("click",e=>{
      if (!more.contains(e.target) || e.target.closest("button,a")) more.open=false;
      if (!caption.contains(e.target)) caption.open=false;
    });
  }
  // Restore only interaction state belonging to the same host and conversation.
  let expandedMenus=new Set(), focusedRow=null, lastRevealed=null;
  const rowKey=group=>group.hostId+"|"+group.conversationKey;
  function captureHistory(list) {
    expandedMenus=new Set([...list.querySelectorAll(".dual-chat-more[open]")].map(menu=>menu.closest(".conversation-card").dualKey));
    const row=document.activeElement?.closest(".conversation-card,.mi-position-face");
    focusedRow=row && list.contains(row) ? {key:row.dualKey, index:[...row.querySelectorAll("[tabindex],summary,select,button")].indexOf(document.activeElement)}:null;
  }
  function revealRow(row) {
    if(row.getAttribute("aria-current")==="page" && row.dualKey!==lastRevealed){
      requestAnimationFrame(()=>{
        if(!row.isConnected||row.getAttribute("aria-current")!=="page")return;
        const scroller=byId("session-list");
        const view=scroller.getBoundingClientRect(), item=row.getBoundingClientRect();
        if(item.top < view.top || item.bottom > view.bottom)
          scroller.scrollTop += item.top - view.top - (view.height-item.height)/2;
        lastRevealed=row.dualKey;
      });
    }
  }
  function markCurrent(row,active) {
    row.classList.toggle("active",active);
    if(active)row.setAttribute("aria-current","page");
    else row.removeAttribute("aria-current");
    const mark=row.querySelector(".dual-time[data-flag=panel]");
    if(mark){
      mark.hidden=active;
      row.querySelector(".dual-time:not([data-flag])")?.toggleAttribute("hidden",!active);
    }
  }
  const splitView=route=>route==="terminals"||route==="windows";
  function restoreEntry(group,row) {
    row.dualKey=rowKey(group);
    if(!row.matches(".mi-position-face")&&splitView(window.MioBoard?.route()?.split('/')[0])){
      const panel=MioBoard.panelState(group);
      const badge=panel&&row.querySelector(".dual-time:not([data-flag])");
      if(badge){
        const mark=el("span","dual-time");
        mark.dataset.flag="panel";
        mark.title=text("已在工作区打开","Open in workspace");
        mark.append(DualIcon("columns-2",13));
        badge.after(mark);
      }
      markCurrent(row,!!panel?.focused);
    }
    revealRow(row);
    const menu=row.querySelector(".dual-chat-more");
    if (menu && expandedMenus.has(row.dualKey)) menu.open=true;
    if (focusedRow?.key===row.dualKey) {
      const target=row.matches(".mi-position-face")?row:row.querySelectorAll("[tabindex],summary,select,button")[focusedRow.index];
      // Don't pull focus back from a composer opened by this same click.
      if(target)queueMicrotask(()=>{if(target.isConnected&&document.activeElement===document.body)target.focus({preventScroll:true})});
    }
  }
  function indexedOnly(s) {
    // The relay may retain an index entry after the native rollout is removed.
    // Keep index-only records out of navigation without changing the index.
    return s.hostId==="mac" && !s.live && ["vscode","rollout"].includes(s.source) &&
      s.title===s.sessionId && !s.messageCount && !s.latestUserMessage && !s.latestAgentMessage &&
      !s.transcriptPreview?.length && !s.rolloutPath;
  }
  async function newProject(cwd, hostId) {
    if(hostId && !await setSelectedHost(hostId))return;
    if(!window.MioTalk?.start(cwd))newChat.show(cwd);
  }
  const expandedProjects=new Set();
  const expandedPositions=new Set();
  let positionLimit=3;
  function showRecent(g,index,isSelected,callRows){
    return index<6||isSelected(g)||g.threadPrefs?.unread||g.person?.unread||g.person?.pending||callRows.has(rowKey(g));
  }
  const createdAt=g=>g.createdAt||g.preferredSession?.createdAt||g.lastUpdatedAt;
  const memberRow=g=>g.person?.pinned||g.person?.team;
  // Seat related conversations together without changing a project, a
  // collection or a pinned order. No background cards around the group.
  function teammates(rows){
    const sets=new Map(),clusters=[];
    for(const g of rows){
      const id=g.person?.team;
      if(!id){clusters.push([g]);continue}
      if(!sets.has(id)){const set=[];sets.set(id,set);clusters.push(set)}
      sets.get(id).push(g);
    }
    const relation=new Map();
    for(const set of sets.values()){
      if(set.length<2)continue;
      set.sort((a,b)=>Number(b.person.leader)-Number(a.person.leader)||a.person.order-b.person.order);
      for(const [i,g] of set.entries())relation.set(g,i===0?'lead':i===set.length-1?'last':'peer');
    }
    return {rows:clusters.flat(),relation};
  }
  function positionRows(pinned,key,searching,calling){
    if(searching)return pinned;
    // A custom section or the global pin list can contain multiple real
    // projects. Never combine people across their host or project boundary.
    const stacks=new Map(),rows=[];
    for(const g of pinned){
      const x=g.person;
      if(!x?.pinned||!x.position||!x.cwd){rows.push(g);continue}
      const id=JSON.stringify([key,g.hostId,x.cwd,x.team,x.position]);
      if(!stacks.has(id)){
        const stack={id,positionMembers:[],expanded:expandedPositions.has(id)};
        rows.push(stack);stacks.set(id,stack);
      }
      stacks.get(id).positionMembers.push(g);
    }
    const identity=g=>g.person.contact||g.person.id;
    return rows.flatMap(row=>{
      const members=row.positionMembers;
      if(!members)return row;
      members.sort((a,b)=>identity(a).localeCompare(identity(b)));
      // Every live call needs a real endpoint, never the +N button.
      if(members.length===1||members.filter(calling).length>3)return members;
      return row.expanded?[row,...members]:row;
    });
  }
  function duplicateTimes(groups) {
    const names=new Map(),labels=new Map();
    for(const g of groups){
      const name=memberRow(g)&&g.person.alias||tidyTitle(g.title,g.conversationKey);
      if(!names.has(name))names.set(name,[]);
      names.get(name).push(g);
    }
    for(const peers of names.values()){
      if(peers.length<2)continue;
      peers.sort((a,b)=>a.conversationKey.localeCompare(b.conversationKey));
      const logins=peers.map(g=>g.person?.profileName);
      if(logins.every(Boolean)&&new Set(logins).size===peers.length){
        peers.forEach((g,i)=>labels.set(g,logins[i]));
        continue;
      }
      const times=peers.map(g=>new Date(createdAt(g)));
      const days=new Set(times.map(d=>d.toDateString()));
      const years=new Set(times.map(d=>d.getFullYear()));
      const minutes=times.map(d=>Number.isFinite(+d)?
        (years.size>1?d.getFullYear()+"/":"")+(days.size>1?(d.getMonth()+1)+"/"+d.getDate()+" ":"")+d.toTimeString().slice(0,5):"");
      const precise=new Set(minutes).size<peers.length;
      const values=minutes.map((m,i)=>m&&precise?m+times[i].toTimeString().slice(5,8):m);
      const tied=new Set(values).size<peers.length;
      peers.forEach((g,i)=>labels.set(g,[values[i],tied?i+1:null].filter(Boolean).join(" · ")));
    }
    return labels;
  }
  // Live calls between rows. As in Orca, a branch exists only while the work
  // under it does. Here rows are people with a life of their own, so they
  // keep their place and only the line between them comes and goes.
  const traces=new Map(),callFade=360;
  const calm=matchMedia("(prefers-reduced-motion:reduce)");
  // Observing draws after layout and before paint, and again on any resize.
  const sketch=new ResizeObserver(entries=>{for(const e of entries)drawCalls(e.target)});
  function liveCalls(buckets) {
    const out=new Map(),rows=new Set();
    const edges=window.MioTalk?.calls;
    if(!edges)return {out,rows};
    let seats;
    function seat(id){
      if(!seats){
        seats=new Map();
        for(const {key,groups} of buckets)for(const g of groups){
          const ids=g.dialog?[g.person.id]:[g.conversationKey,...g.sessions.flatMap(s=>[s.sessionId,s.nativeThreadId])]
            .filter(Boolean).map(id=>"codex:"+g.hostId+":"+id);
          for(const id of ids)if(!seats.has(id))seats.set(id,{key,row:rowKey(g)});
        }
      }
      return seats.get(id);
    }
    const at=key=>{
      if(!out.has(key))out.set(key,{inner:new Map(),away:new Map()});
      return out.get(key);
    };
    for(const {from,to,waiting,person} of edges(id=>!!seat(id))){
      const a=seat(from),b=seat(to);
      if(a&&a.row===b?.row)continue;
      if(b){at(b.key);rows.add(b.row)}
      if(!a)continue;
      rows.add(a.row);
      const id=a.row+"\n"+(b?.row||to),group=at(a.key)[a.key===b?.key?"inner":"away"];
      group.set(id,{id,from:a.row,to:b?.row,waiting:waiting&&(group.get(id)?.waiting??true),person});
    }
    return {out,rows};
  }
  // Remember when each line arrived and left. A project redrawn halfway
  // through a fade then carries on, instead of starting over.
  function noteCalls(section,calls) {
    // An ordinary project has no call markup to build or clean up.
    if(!calls&&!section.calls&&!traces.has(section.projectKey))return false;
    const inner=[...calls?.inner.values()||[]],away=[...calls?.away.values()||[]];
    const state=JSON.stringify([!!calls,...[...inner,...away].map(({id,waiting,person:x})=>[id,waiting,x.alias,x.title,x.avatar])]);
    if(section.callState===state)return false;
    section.callState=state;section.calls={inner,away};
    section.toggleAttribute("data-calling",!!calls);
    const now=performance.now(),known=traces.get(section.projectKey)||new Map();
    for(const edge of inner){
      const old=known.get(edge.id);
      known.set(edge.id,{...edge,born:old&&!old.gone?old.born:now,gone:0});
    }
    const live=new Set(inner.map(e=>e.id));
    for(const [id,trace] of known){
      if(live.has(id))continue;
      trace.gone||=now;
      if(calm.matches||now-trace.gone>=callFade)known.delete(id);
    }
    if(known.size)traces.set(section.projectKey,known);else traces.delete(section.projectKey);
    return true;
  }
  function showCalls(section) {
    const content=section.lastElementChild;
    if(!section.calls||!section.open||!content.firstChild)return;
    const {inner,away}=section.calls;
    const rows=content.querySelectorAll(".conversation-card,.mi-position-face"),remote=new Map();
    for(const old of content.querySelectorAll('.mi-link'))old.remove();
    for(const row of rows){
      const mine=e=>e.from===row.dualKey,far=away.filter(mine),all=[...inner.filter(mine),...far];
      if(all.length)row.setAttribute("aria-description",text("在等 ","Waiting for ")+all.map(e=>MioTalk.callName(e.person)).join(text("、",", ")));
      else row.removeAttribute("aria-description");
      if(!far.length)continue;
      // The other end sits in another project, so no line can reach it.
      const top=row.closest(".mi-position")||row.querySelector(".conversation-card-top");
      if(!remote.has(top))remote.set(top,[]);
      remote.get(top).push(...far.map(e=>e.person));
    }
    for(const [top,people] of remote){
      const badge=top.querySelector(".dual-time,.mi-position-toggle"),link=MioTalk.callFaces(people);
      if(badge)badge.before(link);else top.append(link);
    }
    sketch.unobserve(content);
    if(traces.has(section.projectKey))sketch.observe(content);
    else content.querySelector(":scope>.mio-calls")?.remove();
  }
  function drawCalls(content) {
    const section=content.parentElement,known=section&&traces.get(section.projectKey);
    let art=content.querySelector(":scope>.mio-calls");
    const now=performance.now();
    if(known){
      // A fade can end unseen, for instance inside a folded project.
      for(const [id,trace] of known)if(trace.gone&&now-trace.gone>=callFade)known.delete(id);
      if(!known.size)traces.delete(section.projectKey);
    }
    if(!content.isConnected||!section.open||!known?.size){
      sketch.unobserve(content);art?.remove();return;
    }
    const box=content.getBoundingClientRect(),ends=new Map(),trunks=new Map();
    const used=new Set([...known.values()].flatMap(t=>[t.from,t.to]));
    for(const row of content.querySelectorAll(".conversation-card,.mi-position-face")){
      if(!used.has(row.dualKey))continue;
      const stack=row.closest(".mi-position");
      const mark=row.querySelector(".mi-marker,.conversation-unread-button>.mio-person,.mi-position-face>.mio-person"),face=(mark||row).getBoundingClientRect();
      // Stand clear of the ring that turns around a working face.
      const size=mark?face.width:16,x=mark?face.left+size/2:face.left+22;
      // A trunk passes outside the first portrait of a stack, whoever it is for.
      const left=(stack?.querySelector(".mio-person").getBoundingClientRect().left??x-size/2)-6;
      ends.set(row.dualKey,{x:x-box.left,y:face.top-box.top+face.height/2,edge:size/2+(stack?2.5:4),left:left-box.left,stack});
    }
    const drawn=[],marks=[];
    // A bead where the call starts, an arrowhead on whoever was asked.
    function stroke(trace,path,x1,y1,x2,y2,turn){
      const kind=trace.gone?"gone":now-trace.born<callFade?"fresh":"";
      drawn.push(trace);
      // Only measured numbers and fixed words enter this markup.
      marks.push(`<g class="${kind}${trace.waiting?" waiting":""}" style="--age:${Math.round(trace.gone?trace.gone-now:trace.born-now)}ms">`+
        `<path class="line"${trace.waiting?"":' pathLength="1"'} d="${path}"/>`+
        `<circle class="root" cx="${x1}" cy="${y1}" r="1.4"/>`+
        `<path class="tip" d="M-4.2 -2.6L0 0L-4.2 2.6Z" transform="translate(${x2} ${y2}) rotate(${turn})"/></g>`);
    }
    // Leave sideways, follow one rail, and arrive sideways. Leaving below the
    // middle and arriving above it keeps a chain of calls apart at each face.
    for(const trace of known.values()){
      const a=ends.get(trace.from),b=ends.get(trace.to);
      if(!a||!b)continue;
      // Within a stack, connect the two people just below their portraits.
      if(a.stack&&a.stack===b.stack){
        const y=a.y+a.edge,depth=Math.min(9,Math.abs(a.x-b.x)*.45);
        stroke(trace,`M${a.x} ${y}C${a.x} ${y+depth} ${b.x} ${y+depth} ${b.x} ${y}`,a.x,y,b.x,y,-90);
        continue;
      }
      const way=Math.sign(b.y-a.y)||1;
      // Next to a stack, one soft bend in the gap between the rows leads from
      // chin to crown. It never goes round, or over, anybody else's face.
      if((a.stack||b.stack)&&Math.abs(b.y-a.y)<50){
        const y1=a.y+way*a.edge,y2=b.y-way*b.edge;
        stroke(trace,`M${a.x} ${y1}C${a.x} ${y2} ${b.x} ${y1} ${b.x} ${y2}`,a.x,y1,b.x,y2,way*90);
        continue;
      }
      const trunk=trunks.get(trace.from)||{lo:Infinity,hi:-Infinity,left:Infinity,lines:[]};
      const y1=a.y+way*5,y2=b.y-way*5;
      trunk.lo=Math.min(trunk.lo,y1,y2);trunk.hi=Math.max(trunk.hi,y1,y2);
      trunk.left=Math.min(trunk.left,a.left,b.left);
      trunk.lines.push({trace,way,a,b,y1,y2});trunks.set(trace.from,trunk);
    }
    // Short trunks stay nearest the faces, longer ones pass outside them.
    const lanes=[];
    for(const trunk of [...trunks.values()].sort((a,b)=>a.hi-a.lo-(b.hi-b.lo))){
      trunk.lane=0;
      while(lanes[trunk.lane]?.some(o=>o.lo<=trunk.hi+2&&trunk.lo<=o.hi+2))trunk.lane++;
      (lanes[trunk.lane]||=[]).push(trunk);
    }
    for(const {lane,left,lines} of trunks.values())for(const {trace,way,a,b,y1,y2} of lines){
      const x=Math.max(2,left-(left<14?3:5)-lane*4);
      // From afar, a trunk meets one face of a stack through the gap between
      // the rows. An ordinary row is met at its side.
      const out=a.y+way*(a.edge+4),into=b.y-way*(b.edge+4);
      const x1=a.stack?a.x:a.x-a.edge+1,start=a.stack?a.y+way*a.edge:y1;
      const x2=b.stack?b.x:b.x-b.edge+1,end=b.stack?b.y-way*b.edge:y2;
      const round=x=>Math.max(0,Math.min(7,x,Math.abs(y2-y1)/2)),r1=round(x1-x),r2=round(x2-x);
      stroke(trace,(a.stack
        ?`M${x1} ${start}Q${x1} ${out} ${x1-4} ${out}H${x+6}Q${x} ${out} ${x} ${out+way*6}`
        :`M${x1} ${y1}H${x+r1}Q${x} ${y1} ${x} ${y1+way*r1}`)+(b.stack
        ?`V${into-way*6}Q${x} ${into} ${x+6} ${into}H${x2-4}Q${x2} ${into} ${x2} ${end}`
        :`V${y2-way*r2}Q${x} ${y2} ${x+r2} ${y2}H${x2}`),x1,start,x2,end,b.stack?way*90:0);
    }
    if(!art){
      art=document.createElementNS("http://www.w3.org/2000/svg","svg");
      art.setAttribute("class","mio-calls");art.setAttribute("aria-hidden","true");
      art.addEventListener("animationend",e=>{
        const g=e.target;
        if(!g.trace?.gone)return;
        const all=traces.get(section.projectKey);
        // The same call may have started again while this one faded.
        if(all?.get(g.trace.id)===g.trace)all.delete(g.trace.id);
        g.remove();
        if(all&&!all.size)traces.delete(section.projectKey);
        if(!art.childElementCount){sketch.unobserve(content);art.remove()}
      });
      content.append(art);
    }
    art.innerHTML=marks.join("");
    [...art.children].forEach((g,i)=>g.trace=drawn[i]);
  }
  function history(list, groups, selected, searching, draw) {
    const buckets=new Map(),sections=new Map(),moved=new Map();
    const pins={key:"pinned",label:text("置顶","Pinned"),groups:[]};
    const directory=g=>g.cwd||g.preferredSession?.cwd||"";
    const isSelected=g=>g.hostId===state.selectedHostId&&g.conversationKey===selected;
    // Only the destination of the row changes. Opening, dragging and member
    // actions still receive the original host, directory and session object.
    for (const group of groups) {
      const {hostId,threadPrefs:prefs}=group;
      let bucket=pins;
      if(!prefs?.pin){
        const label=prefs?.section,cwd=label?"":prefs?.project||directory(group);
        const key=label?"section:"+JSON.stringify([hostId,label]):hostId+"|"+cwd;
        const index=label?sections:buckets;
        if(!index.has(key))index.set(key,{key,label,cwd,host:getHost(hostId),hostId,groups:[]});
        bucket=index.get(key);
      }
      bucket.groups.push(group);
      if(bucket.label||prefs?.project){
        if(group.dialog)moved.set(group.person.id,bucket.key);
        else{
          const prefix="codex:"+hostId+":";
          moved.set(prefix+group.conversationKey,bucket.key);
          for(const s of group.sessions)moved.set(prefix+s.sessionId,bucket.key);
        }
      }
    }
    const waiting=window.MioTalk?.threads.decorateProjects(item=>
      moved.get(item.id)||moved.get(item.origin)||item.host+"|"+item.cwd);
    const custom=[...sections.values()];
    if(pins.groups.length)custom.unshift(pins);
    const selection = state.selectedHostId+"|"+selected;
    const changed = selection !== activeKey;
    activeKey = selection;
    if (!searching){
      const summary=byId("session-search-summary");
      const title=text(buckets.size+" 个项目 · "+groups.length+" 段对话",buckets.size+" projects · "+groups.length+" chats");
      const heading=custom.length?text("对话","Chats"):text("项目","Projects");
      if(summary.title!==title)summary.title=title;
      if(summary.textContent!==heading)summary.textContent=heading;
    }
    // Keep unchanged projects mounted. In particular a token stream in
    // one conversation should not reset focus and menus in another.
    const previous=new Map([...list.children].map(el=>[el.projectKey,el]));
    let next=list.firstChild;
    function place(section){
      if(next===section){next=section.nextSibling;return}
      if(next&&next.projectKey===section.projectKey){
        const stale=next;
        next=stale.nextSibling;
        stale.replaceWith(section);
      }else list.insertBefore(section,next);
    }
    const cacheable=!searching&&state.selectedCollectionId==='default'&&!state.mobileMenus.collectionMoveKey;
    const route=window.MioBoard?.route()?.split('/')[0];
    const split=splitView(route);
    // An untouched draft has no row yet. The entry that opened it holds the place.
    const fresh=!route&&!groups.some(isSelected)&&!!window.MioTalk?.selected()?.startsWith("draft:");
    const entrance=byId("toggle-new-session-button");
    if(fresh)entrance.setAttribute("aria-current","page");else entrance.removeAttribute("aria-current");
    const menuSignature=cacheable&&JSON.stringify([currentLocale(),new Date().toDateString(),
      state.sessionCollections.map(c=>[c.collectionId,c.name])]);
    function rowState(g){
      const x=g.person;
      const person=x&&[x.title,x.alias,x.avatar,x.pinned,x.contact,x.team,x.leader,x.order,x.handle,x.teamSize,x.slot,x.profileName,x.position,x.position&&positionLimit,
        x.available,x.native,x.state,x.progressKind,x.started,x.disconnected,x.herdr?.state,x.herdr?.kind,x.unread,x.pending?.id,x.description,x.canResume,x.thread];
      if(g.dialog)return [g.conversationKey,g.lastUpdatedAt,person];
      // The variant picker follows the selected session, even if the group
      // and its preferred session stay the same.
      const variants=g.sessions.map(s=>[s.sessionId,s.nativeThreadId,s.source,s.state,s.runId,s.live,!!s.readOnly,
        !!s.pendingApproval,g.totalCount>1&&[s.title,s.launchMode,s.sessionId===state.selectedSessionId]]);
      return [g.conversationKey,g.preferredSession.sessionId,g.title,g.lastUpdatedAt,variants,person,g.liveCount,g.sessions.some(session=>MioStream.running(session)),
        getUnreadTargetForGroup(g)?.session.sessionId,deriveConversationRuntimeIndicator(g).tone,
        RemoteCodexSessionRuntimeState.conversationIssue(g,getRuntimeForSession)?.issue.message];
    }
    const names=new Map();
    for(const {cwd,hostId} of buckets.values()){
      const name=hostId+"|"+cwd.split(/[\\/]/).filter(Boolean).at(-1);
      names.set(name,(names.get(name)||0)+1);
    }
    let order=0;
    const calls=liveCalls([...custom,...buckets.values()]);
    for(const key of traces.keys()){
      if(!buckets.has(key)&&!sections.has(key)&&!(key===pins.key&&pins.groups.length))traces.delete(key);
    }
    // Every step of a call touches a timestamp. Hold the current order until
    // it settles, unless the user picks another one. New rows still come first.
    const sorting=state.sessionSortBy+state.sessionSortDir;
    const hold=!searching&&list.sorting===sorting;
    list.sorting=sorting;
    function keepOrder(rows,before,id){
      const seats=new Map(before.map((x,i)=>[id(x),i]));
      return rows.sort((a,b)=>(seats.get(id(a))??-1)-(seats.get(id(b))??-1));
    }
    const folders=[...buckets.values()];
    if(hold&&calls.out.size)keepOrder(folders,[...previous.keys()].map(key=>({key})),x=>x.key);
    for(const {cwd="",key,label,host,hostId,groups:members} of [...custom,...folders]){
      const calling=calls.out.get(key);
      if(hold&&calling&&previous.get(key)?.rows)keepOrder(members,previous.get(key).rows,rowKey);
      if(!label)order++;
      if(!label&&order===1&&custom.length){
        const heading=previous.get("projects")||el("div","mt-project-heading");
        heading.projectKey="projects";
        heading.textContent=text("项目","Projects");
        place(heading);
      }
      const selectedMember=members.find(isSelected);
      const chosen=!!selectedMember;
      const old=previous.get(key);
      const open=searching||chosen&&(changed||!old?.rows.some(isSelected))||
        (projects.get(key)??(chosen||!!label||order<=3));
      const basename = cwd.split(/[\\/]/).filter(Boolean).at(-1) || (chinese() ? "其他会话" : "Other chats");
      const parent=cwd.split(/[\\/]/).filter(Boolean).at(-2);
      const displayName=label||(names.get(hostId+"|"+basename)>1&&parent?parent+"/"+basename:basename);
      const offline=host?.online===false;
      // This Mac is the default. Only name the machine when it is another one.
      const tag=(hostId&&state.hosts.length>1&&hostId!=="mac")||offline
        ? hostId==="mac-legacy" ? text("原工作台","Legacy") : (host?.label||hostId).split(" · ")[0]
        : "";
      const attention=waiting?.get(key)||0;
      // Only visible rows show pane focus. A folded project reads the
      // current layout when it opens, so switching views can keep its header.
      // Selecting an ordinary visible row changes just its highlight. Rebuild
      // when selection reveals an overflow row or changes the faces in a group.
      const rebuild=chosen&&(!open||!split&&selectedMember.person?.position);
      const header=[menuSignature,displayName,host?.label,tag,offline,attention,members.length,rebuild?selection:null,
        open?route:null];
      let recent=0,current=!split&&chosen?selection:null;
      const all=key===pins.key||expandedProjects.has(key);
      const rowStates=cacheable&&open&&members.map(g=>{
        // Hidden rows can affect date labels on namesakes. Their runtime,
        // panel and variant picker matter only once the row is shown.
        if(!all&&!memberRow(g)&&!showRecent(g,recent++,isSelected,calls.rows))
          return [g.conversationKey,g.title,createdAt(g)];
        const panel=split&&MioBoard.panelState(g);
        if(panel?.focused)current=rowKey(g);
        const row=[rowState(g),g.threadPrefs,g.person?.position?panel?.focused:!!panel];
        // Pinned rows always show. Others may surface because of a call.
        if(!memberRow(g)||g.person.position)row.push(calls.rows.has(rowKey(g)));
        if(label||g.threadPrefs?.project){
          const device=getHost(g.hostId);
          row.push(g.hostId,directory(g),device?.label,device?.online);
        }
        return row;
      });
      const stamp=cacheable&&JSON.stringify([header,open,all,rowStates]);
      if(stamp&&old?.stamp===stamp&&open===old.open){
        old.rows=members;old.draw=draw;old.callRows=calls.rows;old.isSelected=isSelected;
        old.toggleAttribute('data-selected',chosen);
        if(old.current!==current){
          old.current=current;
          for(const row of old.querySelectorAll('.conversation-card')){
            const active=row.dualKey===current;
            if(active===row.classList.contains('active'))continue;
            markCurrent(row,active);
            if(active)revealRow(row);
          }
        }
        place(old);
        if(noteCalls(old,calling))showCalls(old);
        continue;
      }
      const section=el("details","dual-project");
      if(label)section.dataset.threadGroup=key===pins.key?"pinned":"section";
      section.projectKey=key;section.stamp=stamp;section.rows=members;section.draw=draw;section.current=current;
      section.callRows=calls.rows;section.isSelected=isSelected;
      section.open=open;
      if(chosen)section.dataset.selected='';
      const summary=el("summary","dual-project-summary");
      const title=el("span","dual-project-name",displayName);
      title.title=label||cwd;
      // A folder called Notes is a name, not a word to translate.
      title.dataset.i18nSkip="";
      const mark=el("i","dual-folder");
      mark.append(DualIcon(label?"chevron-right":"folder",15),DualIcon(label?"chevron-down":"folder-open",15));
      summary.append(mark,title);
      if(offline)section.dataset.offline='';
      if(tag){
        const device=el("span","dual-host-tag");
        device.append(el("span","",tag));
        if(offline)device.append(text(" 未连接"," offline"));
        device.title=host?.label||hostId;
        summary.append(device);
      }
      if(attention){
        const status=el("span","mt-attention",text(attention+" 条待处理",attention+" pending"));
        summary.append(status);
      }
      summary.append(el("span","dual-project-count",String(members.length)));
      if (cwd && !offline) {
        const add = el("button","dual-add-here");
        add.append(DualIcon("plus",15));
        add.type = "button";
        add.title = chinese() ? "在此项目新建对话" : "New chat in this project";
        add.setAttribute("aria-label",add.title+" · "+basename);
        add.onclick = event => {
          event.preventDefault();
          event.stopPropagation();
          newProject(cwd,hostId).catch(reportError);
        };
        summary.append(add);
      }
      const content = el("div","dual-project-list");
      // Do not build selectors, menus and message previews for every closed
      // project on each transcript update. Opening a project materializes it.
      function fill(){
        if(!section.open||content.firstChild)return;
        const pinned=key===pins.key?section.rows:section.rows.filter(memberRow);
        const calling=g=>section.callRows.has(rowKey(g));
        const team=searching||label?{rows:pinned}:teammates(pinned);
        const positions=positionRows(team.rows,key,searching,calling);
        const seated=new Set(positions.flatMap(p=>p.expanded?p.positionMembers:[]));
        const recent=key===pins.key?[]:section.rows.filter(g=>!memberRow(g));
        const all=searching||expandedProjects.has(key);
        const shown=all?recent:recent.filter((g,i)=>showRecent(g,i,section.isSelected,section.callRows));
        const times=duplicateTimes(section.rows);
        for(const group of [...positions,...shown]){
          const seat=team.relation?.get(group.positionMembers?.[0]||group);
          if(group.positionMembers){
            const {id,positionMembers,expanded}=group;
            const toggle=()=>{
              if(expanded)expandedPositions.delete(id);else expandedPositions.add(id);
              content.replaceChildren();fill();
              [...content.children].find(el=>el.positionId===id)?.querySelector('.mi-position-toggle')?.focus({preventScroll:true});
            };
            const row=MioTalk.positionRow(positionMembers,{expanded,toggle,chosen:section.isSelected,calling,limit:positionLimit});
            if(seat)row.dataset.seat=seat;
            row.positionId=id;row.dataset.i18nSkip="";content.append(row);
            continue;
          }
          section.draw(group,content);
          if(seat)content.lastElementChild.dataset.seat=seat;
          if(seated.has(group))content.lastElementChild.classList.add("mi-seated");
          const time=times.get(group),actual=directory(group);
          if(time||label||actual!==cwd){
            const row=content.lastElementChild,top=row.querySelector(".conversation-card-top");
            const badge=top.querySelector(".dual-time");
            const plain=!badge.dataset.flag&&!badge.firstElementChild&&!group.threadPrefs?.unread;
            if(time){
              badge.before(el("time","mio-chat-time",time));
              if(plain)badge.remove();
              top.ariaLabel+=" "+time;
            }
            if(label||actual!==cwd){
              const device=getHost(group.hostId);
              const name=(device?.label||group.hostId).split(" · ")[0]+(device?.online===false?text(" 未连接"," offline"):"");
              top.title=top.ariaDescription=[text("实际位置","Location"),name,actual].filter(Boolean).join(" · ");
              if(plain&&!time){
                badge.classList.add("mt-source");
                badge.textContent=key===pins.key&&group.hostId!=="mac"?name:actual.split(/[\\/]/).filter(Boolean).at(-1)||name;
              }
            }
          }
          if(group.dialog)continue;
          const face=content.lastElementChild.querySelector(".mio-person");
          face?.classList.toggle("mi-running",group.sessions.some(session=>MioStream.running(session)));
        }
        const extra=recent.length-shown.length;
        const moreButton=!searching&&recent.length>6&&(extra||all);
        section.style.setProperty('--mio-project-size',(32+positions.length*35+shown.length*33+(moreButton?26:0))+'px');
        if(moreButton){
          const more=el("button","mi-reveal",extra?text("还有 "+extra+" 段对话","Show "+extra+" more"):text("收起","Show less"));
          more.type="button";
          more.onclick=()=>{
            if(extra)expandedProjects.add(key);else expandedProjects.delete(key);
            renderConversationNav();
          };
          content.append(more);
        }
        showCalls(section);
      }
      section.ontoggle=()=>{
        if(!section.isConnected)return;
        if(!searching)projects.set(key,section.open);
        if(!section.open){
          if(section.calls)sketch.unobserve(content);
          content.replaceChildren();
        }else fill();
      };
      section.append(summary,content);
      place(section);
      noteCalls(section,calling);
      fill();
    }
    while(next){const stale=next;next=next.nextSibling;stale.remove()}
  }
  const dateLabels=new Map();
  function entry(group,item,actions,selected) {
    const title = item.querySelector(".title");
    title.textContent=tidyTitle(group.title,group.conversationKey);
    title.dataset.i18nSkip="";
    const time= new Date(group.lastUpdatedAt || group.createdAt || group.preferredSession?.lastActivityAt || group.preferredSession?.createdAt || NaN);
    const locale=chinese()?"zh-CN":"en";
    const today=time.toDateString()===new Date().toDateString();
    const format=locale+(today?"-time":"-date");
    if(!dateLabels.has(format))dateLabels.set(format,new Intl.DateTimeFormat(locale,today?
      {hour:"2-digit",minute:"2-digit",hour12:false}:{month:"numeric",day:"numeric"}));
    const date=Number.isFinite(+time)?dateLabels.get(format).format(time):"";
    item.tabIndex = -1;
    item.setAttribute("role","group");
    const primary=item.querySelector(".conversation-card-top");
    primary.tabIndex=0;
    primary.setAttribute("role","button");
    primary.setAttribute("aria-label",title.textContent);
    if(selected)item.setAttribute("aria-current","page");
    item.title = [title?.textContent,group.cwd,date].filter(Boolean).join("\n");
    item.onkeydown = e => {
      if ((e.target===item || e.target===primary) && (e.key==="Enter" || e.key===" ")) {
        e.preventDefault();
        item.click();
      }
    };
    item.querySelector(".conversation-card-top")?.append(el("span","dual-time",date));
    if (group.totalCount < 2) item.querySelector(".variant-row")?.remove();
    if (actions.childElementCount || window.MioTalk) {
      const more = el("details","dual-chat-more");
      const summary = el("summary","");
      summary.append(DualIcon("ellipsis",16));
      summary.title = text("会话操作","Chat options");
      summary.setAttribute("aria-label", summary.title);
      summary.onkeydown = e => e.stopPropagation();
      more.addEventListener("click",e=>e.stopPropagation());
      more.append(summary,actions);
      item.append(more);
      actions.querySelectorAll("button,option").forEach(b=>{const v=zh(b.textContent); if(v!==b.textContent)b.textContent=v;});
    }
  }
  function welcome(element) {
    element.className = "dual-welcome";
    const button = el("button","", chinese() ? "新对话" : "New chat");
    button.type="button";
    button.onclick=()=>newProject("").catch(reportError);
    element.append(el("span","dual-portrait"), el("strong","", chinese() ? "从哪个项目开始？" : "Choose a project"),
        el("p","",chinese() ? "点左侧对话就能接着聊。新项目先选文件所在的电脑和目录。" : "Choose a host and folder, or resume a chat from the sidebar."),button);
  }
  function runtime(chip,label,value) {
    chip.dataset.field=label;
    if(!chinese())return;
    const keys = {State:"状态",Bridge:"连接",Phase:"会话",Turn:"任务",Requests:"审批",Processing:"进度",Context:"上下文",Heartbeat:"心跳",Launch:"启动"};
    const vals = {Connected:"已连接",Connecting:"连接中",Reconnecting:"正在重连",Disconnected:"已断开",Imported:"历史会话",History:"历史会话",Running:"执行中",Ready:"就绪",Idle:"空闲",None:"无",Active:"活跃",Live:"在线",Waiting:"等待中",Closed:"已结束",Unknown:"未知","No session selected":"尚未开始"};
    const text=String(value||"").replace(/No context window reported yet\.?/i,"暂无数据")
      .replace(/^(\d+) pending$/,"$1 项待处理").replace(/^Running for /,"已运行 ")
      .replace(/^[^|]+?(?= \| |$)/,v=>vals[v]||v);
    if (keys[label])chip.firstChild.textContent=keys[label];
    if(chip.lastChild.nodeType===3)chip.lastChild.nodeValue=text;
    if ((label==="Context" && text==="暂无数据") || (label==="Requests" && text==="无"))chip.dataset.empty="yes";
  }
  function localize(node) {
    if (!chinese() || node.closest("#session-log,[contenteditable=true]") || (node.closest("[data-i18n-skip]") && !node.closest(".main"))) return;
    for (const child of node.childNodes) if(child.nodeType===3){
      const key=child.data.trim();
      if(Object.hasOwn(copy,key))child.data=child.data.replace(key,copy[key]);
      else if(node.matches(".collection-manager-copy span"))child.data=key
        .replace(/^(\d+) saved conversations?\.$/,"已收藏 $1 个会话")
        .replace(/^(\d+) conversations? waiting for restore or discard\.$/,"回收站中有 $1 个会话");
      else if(node.id==="end-all-sessions-button" && /^Stop All /.test(key))child.data=key.replace("Stop All","全部停止");
    }
    for(const attr of ["placeholder","aria-label","title"]){
      const val=node.getAttribute(attr);
      if(val && Object.hasOwn(copy,val))node.setAttribute(attr,copy[val]);
    }
  }
  function install() {
    const targets="button,button span,textarea,input,#picker-status,.picker-section-label,.empty-state,.section-toggle,.message-notification-heading,.collection-manager-copy span,.collection-manager-badge";
    const translate = node => {
      if(node.nodeType!==1)return;
      if(node.matches(targets))localize(node);
      node.querySelectorAll(targets).forEach(localize);
    };
    // Watch only dynamic controls. Never rewrite transcript content, paths or user titles.
    const observer=new MutationObserver(records=>{
      for(const r of records) {
        if(r.type==="attributes" || r.target.matches?.(targets))localize(r.target);
        for(const added of r.addedNodes)translate(added);
      }
    });
    document.querySelectorAll(".detail-actions,.transcript-scroll-controls,#new-session-body,#input-form,#directory-picker,#toggle-new-session-button,#collection-manager-list").forEach(root=>{
      translate(root);
      observer.observe(root,{childList:true,subtree:true,attributes:true,attributeFilter:["placeholder","aria-label","title"]});
    });
    installShell();
  }
  document.addEventListener("DOMContentLoaded",install);
  return {navKey,copy,zh,accountsLink,history,entry,captureHistory,restoreEntry,indexedOnly,welcome,runtime,iconButton,selectSessionTitle,messageTime,messageActions,copyFeedback,newButton,updateProgress};
})();
