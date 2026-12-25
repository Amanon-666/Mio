window.DualActivity = (() => {
  "use strict";
  const icons = {
    command:"square-terminal", file:"pencil-line", search:"globe", reasoning:"lightbulb",
    tool:"blocks", image:"eye", agent:"users", context:"history", extension:"blocks", plan:"list-checks", approval:"circle-alert", input:"message-square"
  };
  // Match only the display verb. Filenames, arguments and tool output cannot
  // pick the icon or supply text for the running line.
  const verbs = [
    [/清单|进度|plan/i,"list-checks"], [/成员|往来|资料|答复|回复|子助手|子任务|Codex/,"users"],
    [/网页|浏览器|网络|web|browser|network/i,"globe"], [/Git|版本记录|repository/i,"git-fork"],
    [/搜索|查找|search/i,"search"], [/目录|directory/i,"folder-open"], [/删除|delete/i,"trash-2"],
    [/写入|编辑|移动|新增文件|修改文件|modify file|add file/i,"pencil-line"],
    [/读取|read file/i,"file-text"], [/切换/,"sliders-horizontal"], [/^运行|命令|^run/i,"square-terminal"]
  ];
  function stepIcon(title,kind) {
    if (kind && kind !== "tool" && kind !== "command" && kind !== "file") return icons[kind];
    const verb = title.split(" · ")[0];
    return verbs.find(([pattern])=>pattern.test(verb))?.[1] || icons[kind] || "blocks";
  }
  const label = (zh, en) => currentLocale() === "en" ? en : zh;
  const fieldNames = {
    Summary: "说明", Command: "命令", Directory: "目录", Arguments: "参数", Actions: "操作",
    Namespace: "命名空间", Resource: "资源", Sender: "发起方", Receivers: "接收方",
    "Agent thread": "子对话", "Agent path": "调用路径", "Agent name": "助手",
    "Agent role": "分工", "Parent thread": "父会话", "Agent activity": "动作",
    Prompt: "任务", Model: "模型", Thinking: "推理强度", "Agent states": "助手状态",
    Query: "搜索词", Action: "操作", "Action data": "操作内容", Progress: "进度",
    Output: "输出", Stderr: "标准错误", Result: "结果", Error: "错误", "File changes retention": "文件改动"
  };

  // Keep provider credentials out of previews and explicitly opened task logs.
  // Mask a display copy, never the original event used by the session.
  function mask(text) {
    return text
      .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "••••")
      .replace(/\b(?:dual-(?:api|local|studio)-|sk-|gh[pousr]_|github_pat_)[\w-]{8,}|\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, "••••")
      .replace(/\b(Bearer|Basic)\s+[\w+/=.-]+/ig, "$1 ••••")
      .replace(/(\b(?:set-cookie|cookie)\s*:\s*)[^\r\n"']+/ig, "$1••••")
      .replace(/((?:^|[^\w-])[\w-]{0,80}(?:api[-_]?key|token|secret|password|passwd|authorization|cookie)["']?\s*[:=]\s*|--[\w-]{0,40}(?:key|token|secret|password|passwd)\s+)(?:"[^"\n]*"|'[^'\n]*'|[^\s,;&"'{}]+)/ig, "$1••••")
      .replace(/(https?:\/\/)[^/\s@]+:[^/\s@]+@/gi, "$1••••@");
  }

  function displayCopy(entry) {
    const view = { ...entry };
    for (const [key, value] of Object.entries(entry)) {
      if (typeof value === "string") view[key] = mask(value);
    }
    if (entry.fileChanges?.length) view.fileChanges = entry.fileChanges.map(displayCopy);
    return view;
  }

  function category(e) {
    if (e.category === "commentary") return "commentary";
    if (e.kind === "context" || e.kind === "extension") return e.kind;
    const name = [e.kind, e.method, e.tool, e.itemType].join(" ");
    if (/user-input|requestUserInput/i.test(name)) return "input";
    if (/approval|permission/i.test(name)) return "approval";
    if (e.agentPath || /subagent|collab|spawn_agent|send_message|wait_agent|followup_task/i.test(name)) return "agent";
    if (/view_image|image_view|open_image|image-generation/i.test(name)) return "image";
    if (e.fileChanges?.length) return "file";
    const kind=e.category||e.kind;
    return Object.hasOwn(icons, kind) ? kind : "tool";
  }

  function agentName(e) {
    const name = e.agentNickname || e.agentPath?.split("/").pop();
    return name && /^[\p{L}\d _.-]{1,32}$/u.test(name) ? mask(name) : label("助手", "Agent");
  }

  function errorHint(e) {
    const what = [e.status, e.error, e.stderr, e.output?.slice(-500)].join(" ");
    if (/denied|reject|declin/i.test(e.status)) return label("已拒绝", "Declined");
    if (/cancel|interrupt|aborted|stopped/i.test(what)) return label("已中止", "Interrupted");
    if (e.status==="notFound" && category(e)==="agent") return label("未找到助手", "Agent not found");
    if (/denied|forbidden|unauthorized|permission|unauthenticated/i.test(what)) return label("权限不足", "Permission denied");
    if (/not found|enoent|no such file/i.test(what)) return label("未找到文件或命令", "File or command not found");
    if (/time.?out|timed out/i.test(what)) return label("连接超时", "Timed out");
    if (/econn|network unreachable|could not resolve/i.test(what)) return label("连接失败", "Connection failed");
    return label("未成功", "Failed");
  }

  function statusOf(e, kind, live) {
    const status = e.status || e.subagentKind || "";
    if (e.success === false || e.error || Number(e.exitCode) ||
        /fail|cancel|reject|interrupt|denied|error|blocked|expired|declin|aborted|stopped/i.test(status)
        || kind==="agent" && status==="notFound") return "failed";
    if (kind === "agent" && e.subagentKind && /^(started|interacted)$/i.test(e.subagentKind)) return live ? "running" : "record";
    if (e.final || e.terminal || e.success || e.exitCode != null ||
        /^(complete[d]?|done|resolved|approved|succeeded|success|finished|applied|accepted|spawned)$/i.test(status)) return "done";
    if (kind === "approval" || kind === "input") return live ? "attention" : "record";
    return live && /^(?:running|(?:in[_ -]?)?progress|start(?:ed|ing)?|working|pending|active)$/i.test(status) ? "running" : "record";
  }

  function compactDuration(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return "";
    if (ms < 1000) return ms + " ms";
    if (ms < 60000) return (ms / 1000).toFixed(ms < 10000 ? 1 : 0) + " s";
    return Math.floor(ms / 60000) + " min " + Math.floor(ms / 1000 % 60) + " s";
  }

  // Only use fixed descriptions for shell activities. Arguments can contain
  // credentials, paths and user content, even in the first few characters.
  function commandLabel(e) {
    const actions = e.commandActionsText || "";
    if (/"type"\s*:\s*"read"/i.test(actions)) return label("读取文件", "Read file");
    if (/"type"\s*:\s*"listFiles"/i.test(actions)) return label("查看目录", "List directory");
    if (/"type"\s*:\s*"search"/i.test(actions)) return label("查找内容", "Search files");
    // Classify the executable, not words in a filename, query or echoed text.
    const command = (e.command || "").slice(0, 1024).trimStart()
      .replace(/^(?:\S+\/)?(?:sh|bash|zsh)\s+-l?c\s+['"]?/, "")
      .replace(/^(?:\S+\/)/, "");
    if (/^(?:pytest|vitest|jest|test|unittest|check|verify|(?:npm|pnpm|yarn)\s+(?:run\s+)?test|python3?\s+-m\s+(?:pytest|unittest)|node\s+--test)(?:\s|$)/.test(command)) return label("运行检查", "Run checks");
    if (/^git\s+(?:status|log|diff|show|branch)(?:\s|$)/.test(command)) return label("查看版本记录", "Inspect repository");
    if (/^(?:rg|grep|find|fd)(?:\s|$)/.test(command)) return label("查找内容", "Search files");
    if (/^(?:cat|sed|head|tail|less|awk)(?:\s|$)/.test(command)) return label("读取文件", "Read file");
    if (/^(?:ls|pwd|du|tree)(?:\s|$)/.test(command)) return label("查看目录", "Inspect directory");
    if (/^(?:curl|wget|ping)(?:\s|$)/.test(command)) return label("访问网络服务", "Access network service");
    if (/^(?:python3?|node|tsx|ruby)(?:\s|$)/.test(command)) return label("运行脚本", "Run script");
    return label("运行命令", "Run command");
  }

  function itemLabel({kind, entry: e}) {
    if (kind === "command") return commandLabel(e);
    if (kind === "tool") {
      const op = e.tool || e.name || e.method || "";
      if (op==="list_agents") return label("查看智能体列表","List agents");
      if (op==="list_agent_models") return label("查看智能体模型","List agent models");
      if (/read_file|open_file/.test(op)) return label("读取文件", "Read file");
      if (/list_dir|list_files/.test(op)) return label("查看目录", "Inspect directory");
      if (/write_stdin|wait/.test(op)) return label("等待执行结果", "Wait for results");
      if (/browser|playwright/.test(op)) return label("操作浏览器", "Use browser");
      if (/fetch|web.run/.test(op)) return label("读取网页", "Read webpage");
      if (/list_mcp_resources/.test(op)) return label("查看可用资源", "List resources");
    }
    if (kind === "file" && e.fileChanges?.length) {
      const changes = e.fileChanges;
      if (changes.length > 1) return label("查看 " + changes.length + " 个文件的改动", "Review " + changes.length + " files");
      const status = changes[0].status;
      if (/add|creat/.test(status)) return label("新增文件", "Add file");
      if (/delet|remov/.test(status)) return label("删除文件", "Delete file");
      return label("修改文件", "Modify file");
    }
    if (kind === "agent") {
      if (e.tool==="wait" || e.tool==="wait_agent") return label("等待智能体","Wait for agents");
      const name = agentName(e);
      const action = [e.subagentKind, e.tool, e.method, e.status].join(" ");
      if (/interacted/i.test(action)) return label("与 "+name+" 交互","Interacted with "+name);
      if (/send|message/i.test(action)) return label("向 " + name + " 发送消息", "Message " + name);
      if (/wait/i.test(action)) return label("等待 " + name, "Wait for " + name);
      if (/spawn|start/i.test(action)) return label(name + " 开始工作", name + " started");
      if (/complete|finish|done/i.test(action)) return label(name + " 已完成", name + " finished");
      return label(name + " 的进度", name + " activity");
    }
    return ({
      context: label("整理上下文","Compact context"), extension: label("调用扩展","Use extension"),
      reasoning: label("思考", "Reasoning"), plan: label("工作计划", "Plan"),
      search: label("检索网页", "Search the web"), image: label("查看图片", "View image"),
      file: label("查看文件改动", "Inspect file changes"), input: label("查看问题", "View question"),
      approval: label("查看授权请求", "Review request"), tool: label("查看工具调用", "Inspect tool call")
    })[kind];
  }

  function elapsed(ms,long=false) {
    if (ms < 1000) return label("< 1 秒","< 1s");
    const hours=Math.floor(ms/3600000),minutes=Math.floor(ms/60000)%60,seconds=Math.floor(ms/1000)%60;
    if(hours)return hours+label(" 小时","h")+(minutes?" "+minutes+label(" 分","m"):"");
    return (minutes?minutes+label(long?" 分钟 ":" 分 ","m "):"")+seconds+label(" 秒","s");
  }

  function summary(detail,{thought,thoughtMs,operations,omitted,plan,parts=[],agents}) {
    if (thought) parts.push(["lightbulb",thoughtMs ? label("思考 ","Thought for ")+elapsed(thoughtMs)
      :label("思考摘要","Reasoning summary")]);
    if (operations) parts.push(["blocks",operations+label(" 项操作",operations===1?" action":" actions")]);
    if (plan) parts.push(["list-checks",label("工作计划","Plan")]);
    if (!parts.length) parts.push(["history",label("活动记录","Activity")]);
    if (omitted) parts.push(["",label("部分已省略","Some details omitted")]);
    const head=detail.firstElementChild,key=parts.join("|")+(agents?agents.map(a=>a.id+a.name).join("|"):"");
    if (head.summaryKey===key) return;
    head.summaryKey=key;
    // A part can be a control of its own. Moving it must not drop its focus.
    const held=document.activeElement;
    head.replaceChildren(...parts.map(([icon,text])=>{
      const part=document.createElement("span");
      part.className="mi-activity-part";
      if (icon==="users" && agents) {
        const stack=document.createElement("span");
        stack.className="mi-stack";
        for (const person of agents.slice(0,4)) stack.append(MioPeople.portrait(person,20));
        part.append(stack);
      } else if (icon) part.append(DualIcon(icon,15));
      part.append(text);
      return part;
    }));
    const arrow=DualIcon("chevron-right",14);
    arrow.classList.add("mi-activity-caret");
    head.lastElementChild.append(arrow);
    if (held!==head && head.contains(held)) held.focus({preventScroll:true});
  }

  // Both runtimes own their clocks. Keep the display, disclosure and the
  // rate of tool-name changes independent of the stream's token frequency.
  function pulse({bar=document.createElement("div"),fallback,collapse}) {
    const button=bar.firstElementChild||document.createElement("button");
    if (!button.parentNode) {
      button.type="button";
      button.append(document.createElement("span"),document.createElement("span"),document.createElement("time"));
      bar.append(button);
    }
    const [avatar,word,timer]=button.children,quiet=document.createElement("span");
    bar.classList.add("mi-live");
    bar.hidden=true;
    button.classList.add("mi-pulse");
    button.disabled=!fallback;
    avatar.classList.add("mi-signal");
    word.classList.add("mi-now");
    timer.classList.add("mi-elapsed");
    quiet.className="mi-quiet";
    word.role="status";
    timer.ariaHidden="true";
    button.append(quiet,DualIcon("chevron-down",14));
    let detail;
    function expanded() {
      return detail.open&&!detail.classList.contains("mi-activity-auto");
    }
    function sync() {
      const value=detail?String(expanded()):null;
      if (button.ariaExpanded!==value) button.ariaExpanded=value;
    }
    button.onclick=()=>{
      if (!detail?.isConnected) return fallback?.();
      const target=detail,open=!expanded();
      if (target.mioOpen) target.mioOpen(open);
      else target.open=open;
      sync();
      if (!open) return collapse();
      requestAnimationFrame(()=>{
        if (target!==detail || !target.isConnected || !expanded()) return;
        const steps=target.querySelector(":scope>.dual-activity,:scope>.mi-activity-steps");
        const last=steps&&Array.from(steps.children).findLast(el=>!el.hidden);
        (last||target).scrollIntoView({block:"nearest",inline:"nearest"});
      });
    };
    function update({person,status="",icon,active=false,tone="active",startedAt,now=Date.now(),silence="",tool,activity}={}) {
      if (detail!==activity) {
        detail?.removeEventListener("toggle",sync);
        detail=activity;
        detail?.addEventListener("toggle",sync);
        button.disabled=!detail&&!fallback;
      }
      if (bar.hidden!==!status) bar.hidden=!status;
      bar.classList.toggle("mio-working",active);
      avatar.classList.toggle("mi-running",active);
      if (!status) return;
      sync();
      const key=icon||[person.id,person.contact,person.avatar,person.alias,person.pinned].join("|");
      if (avatar.key!==key) {
        avatar.key=key;
        avatar.replaceChildren(icon?DualIcon(icon):MioPeople.portrait({provider:person.provider,id:person.contact||person.id,
          name:person.alias||"",avatar:person.avatar,pinned:person.pinned},20));
      }
      if (bar.dataset.tone!==tone) bar.dataset.tone=tone;
      const start=typeof startedAt==="number"?startedAt:Date.parse(startedAt);
      const duration=start?elapsed(Math.max(0,now-start)):"";
      if (timer.textContent!==duration) timer.textContent=duration;
      if (quiet.textContent!==silence) quiet.textContent=silence;
      if (word.textContent!==status && (!tool||word.owner!==key||now-word.since>=600||!active)) {
        word.owner=key;
        word.since=now;
        word.textContent=status;
      }
      const title=word.textContent+(detail?label(" · 查看本轮活动"," · View activity"):"");
      if (button.title!==title) button.title=title;
    }
    return {bar,update};
  }

  // Never infer compute time from a gap between unrelated messages. Prefer
  // the runner's elapsed duration, which excludes pauses on newer versions.
  function timing(entries,user,reply) {
    const belongs=e=>!user?.turnId||!e.turnId||e.turnId===user.turnId;
    const start=entries.find(e=>belongs(e)&&(e.method==="event_msg/task_started"||e.method==="turn/started"));
    const finish=entries.findLast(e=>belongs(e)&&(e.method==="event_msg/task_complete"||e.method==="event_msg/turn_aborted"))
      || entries.findLast(e=>belongs(e)&&e.method==="turn/completed"&&e.data?.activeRuntimeChanged!==false);
    const startedAt=Date.parse(start?.timestamp||user?.timestamp);
    const duration=finish?.data?.durationMs;
    const answer=reply && (!user?.turnId||!reply.turnId||user.turnId===reply.turnId) ? reply.timestamp : null;
    const span=Date.parse(finish?.timestamp||answer)-startedAt;
    const status=finish?.data?.status?.type||finish?.data?.status;
    return {startedAt,duration:Number.isFinite(duration)?duration:span>=0?span:null,
      ended:!!finish,aborted:finish?.method==="event_msg/turn_aborted"||status==="interrupted",failed:status==="failed"};
  }

  // Group only mirrors belonging to this user turn. Native exec wrappers
  // can yield many independent commands or image observations.
  function observations(entries) {
    const completed=new Map();
    const scope=e=>{
      const turn=e.turnId||e.data?.turnId;
      return JSON.stringify([e.runId,turn,turn?null:e.clientRequestId]);
    };
    for (const e of entries) {
      if (e.method!=="event_msg/item_completed") continue;
      const key=scope(e);
      if (!completed.has(key)) completed.set(key,{summaries:new Set(),ids:new Set(),exec:false});
      const seen=completed.get(key);
      if (e.kind==="reasoning"&&e.data?.text) seen.summaries.add(e.data.text);
      if (e.itemId) seen.ids.add(e.itemId);
      if (e.kind==="command"||e.kind==="image") seen.exec=true;
    }
    return entries.filter(e=>{
      if (e.kind==="turn") return false;
      if (!e.method?.startsWith("response_item/")) return true;
      const seen=completed.get(scope(e));
      if (!seen) return true;
      if (e.method==="response_item/reasoning") return !seen.summaries.has(e.data?.text);
      if (e.kind==="commentary") return !seen.ids.has(e.itemId);
      if (e.method==="response_item/custom_tool_call" && e.data?.name==="exec") return !seen.exec;
      return !seen.ids.has(e.callId||e.data?.callId);
    });
  }

  function grouped(entries, live) {
    const groups=[],seen=new Map(),agents=new Map();
    for (const [index,entry] of entries.entries()) {
      const kind=category(entry),identity=kind+"|"+thinkingEntryKey(entry,index);
      const nth=seen.get(identity)||0;
      seen.set(identity,nth+1);
      const item={key:identity+"|"+nth,kind,entry,index,state:statusOf(entry,kind,live)};
      // A progress paragraph is a message boundary. Decisions and failed
      // operations stay visible without opening a successful batch.
      if (kind==="commentary" || kind==="approval" || kind==="input" || item.state==="failed") {
        if (kind==="agent" && agents.has(entry.agentThreadId)) {
          agents.get(entry.agentThreadId).people.get(entry.agentThreadId).state="failed";
        }
        groups.push(item);
        continue;
      }
      const id=kind==="agent" && entry.agentThreadId;
      const type=id?"agents":kind==="plan"||kind==="reasoning"||kind==="context"?kind:"tools";
      let group=(id && agents.get(id)) || groups.at(-1);
      if (group?.type!==type) {
        group={key:"group|"+item.key,items:[],type};
        groups.push(group);
      }
      if (id) {
        agents.set(id,group);
        group.people??=new Map();
        let person=group.people.get(id);
        if (!person) {
          person={key:"agent|"+item.key,kind,actions:[]};
          group.people.set(id,person);
          group.items.push(person);
        }
        person.actions.push(item);
        person.state=item.state;
        person.entry=entry;
      } else group.items.push(item);
    }
    return groups;
  }

  function batchLabel(row) {
    const {items,people,type}=row;
    const omitted=items.some(i=>i.entry.textTruncated);
    if (people) {
      const agents=Array.from(people,([id,item])=>({id,name:agentName(item.entry),pinned:true}));
      const done=Array.from(people.values()).filter(i=>i.state==="done").length;
      const count=agents.length;
      const parts=[["users",count+label(" 个智能体",count===1?" agent":" agents")]];
      if (done===count) parts.push(["",label("已完成","Completed")]);
      else if (done) parts.push(["",label("已完成 "+done+"/"+count,done+"/"+count+" completed")]);
      else if (items.some(i=>i.state==="failed")) parts.push(["",label("未成功","Failed")]);
      else if (items.some(i=>i.state==="running")) parts.push(["",label("进行中","Running")]);
      return {agents,parts,omitted};
    }
    if (type==="plan") return {plan:true,omitted};
    if (type==="reasoning") {
      const timed=items.every(i=>i.entry.durationMs>0&&i.state!=="running");
      return {thought:true,thoughtMs:timed&&items.reduce((n,i)=>n+i.entry.durationMs,0),omitted};
    }
    const counts=new Map();
    for (const {kind,state} of items) {
      if (!counts.has(kind)) counts.set(kind,{n:0,running:false});
      const metric=counts.get(kind);
      metric.n++;
      metric.running||=state==="running";
    }
    const parts=Array.from(counts,([kind,{n,running}])=>{
      const action=(doing,done,units,unit)=>[icons[kind],label((running?doing:done)+n+units,
        n+" "+unit+(n===1?"":unit.endsWith("ch")?"es":"s"))];
      switch(kind) {
        case "command":return action("正在执行 ","执行了 "," 条命令","command");
        case "image":return action("正在查看 ","查看了 "," 张图片","image");
        case "search":return action("正在检索 ","检索了 "," 次网页","web search");
        case "file":return action("正在处理 ","处理了 "," 项文件改动","file change");
        case "context":return [icons.context,running?label("正在整理上下文","Compacting context"):label("已整理上下文","Compacted context")];
        case "extension":return action("正在调用 ","调用了 "," 次扩展","extension call");
        case "agent":return action("正在处理 ","处理了 "," 次智能体协作","agent operation");
        default:return action("正在调用 ","调用了 "," 次工具","tool call");
      }
    });
    return {parts,omitted};
  }

  function disclosure(row,stateKey) {
    const node=document.createElement("details"),head=document.createElement("summary");
    node.className=row.items?"mi-activity dual-activity-group":"dual-activity-step";
    if (!row.items) {
      head.className="mi-activity-step dual-activity-label";
      head.append(document.createElement("span"),document.createElement("small"));
      head.title=label("查看执行详情","Execution details");
    }
    node.append(head);
    bindThinkingDisclosure(node,stateKey,"activity|"+row.key);
    node.addEventListener("toggle",()=>{
      if (node.open && node.isConnected) node.populate();
    });
    return node;
  }

  function updateLabel(node,row) {
    const {kind,items,state,entry}=row;
    if (items) return summary(node,batchLabel(row));
    const head=node.firstElementChild,title=row.actions?agentName(entry):itemLabel(row);
    const icon=row.actions?entry.agentThreadId+title:stepIcon(title,kind);
    if (head.icon!==icon) {
      if (head.icon) head.firstElementChild.remove();
      head.prepend(row.actions?MioPeople.portrait({name:title,id:entry.agentThreadId,pinned:true},18):DualIcon(icon,15));
      head.icon=icon;
    }
    const detail=state==="failed"?errorHint(entry):
      state==="attention"?(kind==="input"?label("等待回复","Needs reply"):label("等待确认","Needs approval")):
      state==="record"&&(kind==="input"||kind==="approval")?label("未记录结果","Outcome unavailable"):
      state==="running"?label("进行中","Running"):
      row.actions&&state==="done"?label("已完成","Completed"):compactDuration(entry.durationMs);
    if (head.children[1].textContent!==title) head.children[1].textContent=title;
    if (head.lastElementChild.textContent!==detail) head.lastElementChild.textContent=detail;
    if (head.dataset.tone!==state) head.dataset.tone=state;
  }

  function renderStep(node, row, {session, stateKey}) {
    const version = currentLocale() + thinkingEntryRenderVersion(row.entry, row.index);
    if (node.version === version) return;
    const e = displayCopy(row.entry);
    if (e.method === "event_msg/item_completed" && e.text === e.itemType) e.text = "";
    const next = createThinkingOperationEntry(e, row.index, stateKey, session).querySelector(".thinking-operation-body");
    // File references are extracted from the original summary. Remove only
    // duplicate display fields after the operation and its files are built.
    const result=e.resultText||e.result, output=e.output||e.stdout;
    if (e.text && [output,e.stderr,result,e.error].includes(e.text))
      next.querySelector('[data-thinking-field-key="Summary"]')?.remove();
    const mirrored=output?output===result:e.text&&[e.stderr,result,e.error].includes(e.text);
    if (mirrored&&!e.outputTruncated)
      next.querySelector('[data-thinking-field-key="Output"]')?.remove();
    // The directory and elapsed time already have their own places in the UI.
    const meta = next.querySelector(".thinking-operation-meta");
    if (e.exitCode != null) {
      meta.textContent = label("退出码 ", "Exit ") + e.exitCode;
      next.appendChild(meta);
    } else meta?.remove();
    if (row.kind === "tool") {
      const name = [e.server, e.tool || e.name || e.method].filter(Boolean).join(" / ");
      const field = appendThinkingOperationField(next, label("工具", "Tool"), name);
      if (field) next.prepend(field);
    }
    if (!next.childElementCount) {
      appendThinkingOperationField(next, label("说明", "Summary"), e.text || label("没有其他记录", "No other details"));
    }
    for (const field of next.querySelectorAll(".thinking-operation-field-label")) {
      field.textContent = label(fieldNames[field.textContent] || field.textContent, field.textContent);
    }
    const previous = node.children[1];
    if (previous) {
      const snapshot = captureThinkingEntryInnerState(previous);
      patchThinkingOperationBody(previous, next);
      restoreThinkingDisclosureStates(previous, stateKey);
      restoreThinkingEntryInnerState(previous, snapshot);
    } else node.appendChild(next);
    node.version = version;
  }

  // Offer to translate a completed, publicly displayed summary. Nothing runs
  // until the reader asks, and the original stays until its translation is in.
  function translateSummary(source) {
    const bridge=window.webkit?.messageHandlers?.mioTranslateSummary;
    if (!bridge || currentLocale()==="en" || !source || source.mioTranslation) return;
    const sample=source.textContent.trim().slice(0,500);
    if (!/[A-Za-z]{3,}/.test(sample) || (sample.match(/\p{Script=Han}/gu)?.length||0)>sample.length*.16) return;
    const toggle=document.createElement("button"), translated=document.createElement("div");
    let notice;
    source.mioTranslation=toggle;
    toggle.type="button";toggle.className="mi-original-summary mi-translate";
    toggle.textContent="翻译成中文";
    source.after(toggle);
    toggle.mioTranslate=async()=>{
      if (toggle.disabled || !toggle.classList.contains("mi-translate")) return true;
      toggle.disabled=true;
      notice?.remove();
      toggle.textContent="正在本机翻译…";
      try {
        // Read paragraph boundaries only on demand, after the summary opens.
        const text=source.innerText.trim();
        const result=await bridge.postMessage({text});
        if (!result || result===text) {toggle.remove();return true}
        translated.className=source.className+" mi-translated";
        translated.classList.remove("thinking-expandable-content","is-expanded");
        translated.lang="zh-Hans";
        translated.textContent=result;
        toggle.before(translated);
        const show=original=>{
          source.hidden=!original;translated.hidden=original;
          toggle.textContent=original?"查看中文译文":"本机翻译 · 查看原文";
        };
        toggle.classList.remove("mi-translate");
        toggle.onclick=()=>show(source.hidden);
        show(false);
        return true;
      } catch(error) {
        notice=document.createElement("small");
        notice.className="mi-translation-note";
        notice.role="status";
        notice.textContent=String(error).includes("语言包")
          ?"请在 Mac 的「系统设置 → 通用 → 语言与地区 → 翻译语言」下载英语和简体中文。"
          :String(error).includes("摘要过长")?"摘要过长，已保留原文。":"本机翻译暂不可用，已保留原文。";
        toggle.before(notice);
        if(String(error).includes("摘要过长"))toggle.remove();
        else toggle.textContent="重试翻译";
        return false;
      } finally {toggle.disabled=false}
    };
    // Summaries read together show one offer, and it covers all of them.
    toggle.onclick=async()=>{
      const together=toggle.closest(".mi-work-reading,.dual-activity");
      for (const each of together?[...together.querySelectorAll(".mi-translate")]:[toggle])
        if (!await each.mioTranslate()) break;
    };
  }

  function renderNarrative(previous, row, {session, stateKey}) {
    const {entry,index} = row;
    const version = row.state + thinkingEntryRenderVersion(entry, index);
    if (previous?.version === version) return previous;
    const next = createThinkingNarrativeEntry(displayCopy(entry), index, stateKey, session);
    // Translations belong to one revision. Replace the row as a unit when
    // it changes so an outstanding translation cannot update the new text.
    const result = previous && !previous.querySelector(".mi-original-summary")
      ? patchThinkingHistoryEntry(previous, next, stateKey) : next;
    if(row.kind==="reasoning" && row.state!=="running") translateSummary(result.querySelector(".thinking-history-text"));
    result.version = version;
    return result;
  }

  // Keep native disclosure nodes, selection and scroll position across streamed
  // revisions. Heavy command bodies are only built on explicit expansion.
  function reconcile(parent, rows, context) {
    const old = new Map(Array.from(parent.children, node => [node.rowKey, node]));
    let cursor = parent.firstChild;
    for (const row of rows) {
      let node = old.get(row.key);
      old.delete(row.key);
      if (row.kind === "commentary" || (!row.items && row.state !== "failed" && !isThinkingOperationEntry(row.entry))) {
        const prior = node;
        node = renderNarrative(prior, row, context);
        if (prior && prior !== node) {
          prior.replaceWith(node);
          if (cursor === prior) cursor = node;
        }
      } else {
        node ||= disclosure(row, context.stateKey);
        updateLabel(node, row);
        node.populate = () => {
          if (row.items || row.actions) {
            let body = node.children[1];
            if (!body) {
              body = document.createElement("div");
              body.className = "mi-activity-steps dual-activity-steps";
              node.appendChild(body);
            }
            reconcile(body, row.items || row.actions, context);
          } else {
            renderStep(node, row, context);
          }
        };
        if (node.open) node.populate();
      }
      node.rowKey = row.key;
      if (cursor === node) cursor = cursor.nextSibling;
      else parent.insertBefore(node, cursor);
    }
    for (const stale of old.values()) stale.remove();
  }

  function workView(stateKey, expanded) {
    const message=document.createElement("div");
    message.className="message thinking";
    message.dataset.viewportKey=stateKey;
    const work=document.createElement("details"),head=document.createElement("summary");
    work.className="thinking-card dual-work";
    work.dataset.thinkingStateKey=stateKey;
    const title=document.createElement("span"),issues=document.createElement("small");
    const flow=document.createElement("div");
    flow.className="dual-activity";
    head.append(title,issues,DualIcon("chevron-down",15));
    work.append(head,flow);
    message.append(work);
    const key="mio.work."+stateKey;
    const preference=sessionStorage.getItem(key);
    bindThinkingDisclosure(work,stateKey,"work",preference===null?expanded:preference==="open");
    let prior=work.open;
    work.addEventListener("toggle",()=>{
      if (!work.isConnected || work.open===prior) return;
      prior=work.open;
      sessionStorage.setItem(key,work.open?"open":"closed");
      if (work.open) work.populate?.();
    });
    return message;
  }

  function render(existing, session, segment, runtime, isPlaceholder) {
    const stateKey=thinkingSegmentStateKey(session,segment);
    const entries=segment.entries?.length ? segment.entries : !segment.live ? [] : [
      {kind:"reasoning", category:"reasoning", text:structuredThinkingText(runtime?.reasoningSummary), status:"running"},
      {kind:"plan", category:"plan", text:structuredThinkingText(runtime?.planSummary)}
    ].filter(e=>e.text);
    const {startedAt,duration,ended,aborted,failed}=segment.timing||{};
    const live=segment.live&&!ended;
    const rows=grouped(entries,live);
    // Match the short-history threshold used by Claude and AGY. Don't fold
    // a live turn while it is being read or hide an actionable request.
    const long=rows.length>7&&!segment.live&&!isPlaceholder&&!rows.some(r=>r.state==="attention");
    const message=existing||workView(stateKey,!long);
    const work=message.firstElementChild,[head,flow]=work.children;
    if (isPlaceholder) message.dataset.thinkingLive="placeholder";
    else delete message.dataset.thinkingLive;
    const [title,issues]=head.children;
    const ongoing=live && duration==null && Number.isFinite(startedAt);
    const waiting=live&&!entries.length;
    head.classList.toggle("dual-activity-wait",waiting);
    function clock() {
      const ms=ongoing?Math.max(0,Date.now()-startedAt):duration;
      const text=waiting?label("处理中","Working"):ms==null?label("工作过程","Activity")
        :(ongoing?label("已用时 ","Working for "):label("用时 ","Worked for "))+elapsed(ms,true);
      const caption=long?text+" · "+rows.length+label(" 条进展"," updates"):text;
      if (title.textContent!==caption) title.textContent=caption;
    }
    clock();
    work.tick=ongoing&&!waiting?clock:null;
    const pending=rows.find(r=>r.state==="attention");
    const warning=failed?label("本轮失败","Turn failed"):aborted?label("已中止","Interrupted"):
      pending?(pending.kind==="input"?label("等待回复","Needs reply"):label("等待确认","Needs approval")):
      rows.some(r=>r.state==="failed")?label("有操作未成功","Some actions failed"):"";
    head.classList.toggle("mi-turn-ended",!!(failed||aborted));
    if (issues.textContent!==warning) issues.textContent=warning;
    work.populate=()=>{
      work.populate=null;
      reconcile(flow,rows,{session,stateKey});
    };
    if (work.open) work.populate();
    if (segment.live) MioStream.activity(session,segment,runtime,waiting?null:work);
    return message;
  }

  const copy = {
    "Approve Once": "仅允许这次", "Allow This Session": "本次会话允许",
    "Approve Suggested Rule": "批准建议规则", "Approve Network Rule": "批准网络规则",
    "Auto Approve Goal": "自动批准当前目标", "Decline": "拒绝", "Cancel Turn": "取消本轮",
    "Decline Permissions": "拒绝授权", "Other": "其他", "Type a custom answer": "填写其他回答",
    "Submit Answer": "提交回答", "Submit Answers": "提交回答", "Submitting...": "正在提交…",
    "Codex requested input, but no questions were included in the payload.": "本次请求中没有可回答的问题。"
  };
  function text(value) {
    if (currentLocale() === "en") return value;
    return Object.hasOwn(copy, value) ? copy[value] : value.replace(/^Question (\d+)$/, "问题 $1").replace(/^Option (\d+)$/, "选项 $1");
  }

  // Only the presentation is adapted. Decision values, choices and submission
  // stay with the host's native approval controller.
  function approval(container, request, session) {
    const p = request.payload || {};
    const inputs = request.method === "item/tool/requestUserInput";
    const file = request.method === "item/fileChange/requestApproval";
    const command = request.method === "item/commandExecution/requestApproval";
    const host = getHost(session.hostId)?.label || session.hostId;
    const scope = [];
    const add = (name, value) => {
      if (value != null && value !== "") scope.push(name + "\n" + formatThinkingStructuredValue(value));
    };
    let title, review, fallback;
    if (inputs) {
      title = label("请确认后继续", "Choose how to continue");
    } else {
      if (command) {
        title = label("允许运行这条命令吗？", "Allow this command?");
        review = label("查看命令与执行范围", "Review command and scope");
        fallback = label("请先核对命令和工作目录。", "Check the command and working directory first.");
        add(label("命令", "Command"), p.command || request.summary);
        add(label("工作目录", "Working directory"), p.cwd || session.cwd);
      } else if (file) {
        title = label("允许修改文件吗？", "Allow file changes?");
        review = label("查看改动与授权范围", "Review changes and scope");
        fallback = label("请先核对要修改的文件。", "Check the affected files first.");
        add(label("访问目录", "Folder"), p.grantRoot || p.cwd || session.cwd);
        add(label("改动", "Changes"), p.fileChanges || p.changes || request.summary);
      } else {
        title = label("需要额外权限", "Additional permissions requested");
        review = label("查看申请的权限", "Review permissions");
        fallback = label("请先核对申请的权限范围。", "Review the requested access first.");
        add(label("申请范围", "Requested access"), p.permissions || p);
      }
      add(label("其他权限", "Additional access"), p.additionalPermissions);
      add(label("网络访问", "Network access"), p.networkApprovalContext);
      add(label("建议规则", "Suggested rule"), p.proposedExecpolicyAmendment);
      add(label("网络规则", "Network rules"), p.proposedNetworkPolicyAmendments);
      const rules = Array.from(approvalDecisionMap(request).values()).filter(d => typeof d === "object" && d);
      if (rules.length) add(label("授权规则", "Approval rules"), rules);
    }

    const reason = String(p.reason || "").trim();
    const message = inputs ? "" : limitText(mask(reason && reason !== p.command ? reason : fallback), 240);
    if (reason.length > 240) add(label("申请原因", "Reason"), reason);
    const id = sessionRequestResponseKey(session, request);
    if (!scope.length || container.requestKey !== id) container.replaceChildren();
    container.requestKey = id;
    if (scope.length) {
      if (!container.firstElementChild) {
        const details = document.createElement("details");
        details.className = "approval-popup-disclosure";
        const code = document.createElement("pre");
        code.className = "approval-popup-code";
        details.append(document.createElement("summary"), code);
        container.appendChild(details);
      }
      const {firstElementChild: summary, lastElementChild: code} = container.firstElementChild;
      const content = mask(scope.join("\n\n"));
      if (summary.textContent !== review) summary.textContent = review;
      if (code.textContent !== content) code.textContent = content;
    }
    container.classList.toggle("hidden", !scope.length);
    return {host: mask(host), title, message};
  }

  return {render, approval, translateSummary, text, mask, category, statusOf, itemLabel, stepIcon, elapsed, summary, pulse, observations, timing};
})();
