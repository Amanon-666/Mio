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
    "Agent role": "分工", "Parent thread": "父对话", "Agent activity": "动作",
    Prompt: "任务", Model: "模型", Thinking: "推理强度", "Agent states": "助手状态",
    Query: "搜索词", Action: "操作", "Action data": "操作内容", Progress: "进度",
    Output: "输出", Stderr: "标准错误", Result: "结果", Error: "错误", "File changes retention": "文件改动"
  };

  // Keep provider credentials out of previews and explicitly opened task logs.
  // Mask a display copy, never the original event used by the session.
  const mask=text=>MioRedact.secrets(text);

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

  // The label is a fixed description. The command itself follows it redacted.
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

  const unwrap=command=>(command||"").replace(/^(?:\S+\/)?(?:sh|bash|zsh)\s+-l?c\s+(['"]?)([\s\S]*)\1$/,"$2");
  // A search says "nothing found" with exit code 1. That is an answer.
  // Only of a search that ran alone, whatever its pattern contains.
  const emptySearch=e=>category(e)==="command" && Number(e.exitCode)===1 && !e.error && !e.stderr && !(e.output||e.stdout)?.trim()
    && /^(?!.*\$\()(?:\S+\/)?(?:rg|grep|egrep|fgrep)\s[^|;&`\n]*$/.test(unwrap(e.command).trim().replace(/'[^'\n]*'|"(?:\\.|[^"\\$`\n])*"/g,"_"));

  const folder=e=>{
    if (!e.cwd?.startsWith("file:")) return e.cwd;
    try {return decodeURIComponent(new URL(e.cwd).pathname)} catch {return ""}
  };

  // What the step worked on, beside the label that says what it did.
  function subject({kind, entry: e}, cwd) {
    if (kind==="command") {
      return MioRedact.command(unwrap(e.command),folder(e)||cwd);
    }
    if (kind==="file") return (e.fileChanges||[]).slice(0,6).map(f=>MioRedact.place(f.path||f.filePath||"",cwd).split("/").pop()).filter(Boolean).join("、");
    if (kind==="search") return MioRedact.phrase(e.query||e.url||"");
    if (kind==="image" && e.text && e.text!==e.itemType) return MioRedact.place(e.text,cwd).split("/").pop();
    return "";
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

  function summary(detail,{parts,agents}) {
    const head=detail.firstElementChild,key=[...parts.map(([icon,text])=>icon+(text.nodeType?text.className:text)),...(agents||[]).map(a=>a.id+a.name)].join("|");
    if (head.summaryKey===key) return;
    head.summaryKey=key;
    // A part can be a control of its own. Moving it must not drop its focus.
    const held=document.activeElement;
    head.replaceChildren(...parts.map(([icon,text])=>{
      const part=document.createElement("span");
      part.className="mi-activity-part";
      if (icon==="users" && agents?.length) {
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
    const sign=document.createElement("i");
    sign.className="mi-sign";sign.hidden=true;sign.ariaHidden="true";
    avatar.after(sign);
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
        const steps=target.querySelector(":scope>.mi-activity-steps");
        const last=steps&&Array.from(steps.children).findLast(el=>!el.hidden);
        (last||target).scrollIntoView({block:"nearest",inline:"nearest"});
      });
    };
    function update({person,status="",icon,active=false,tone="active",startedAt,now=Date.now(),silence="",mark="",tool,activity}={}) {
      if (detail!==activity) {
        detail?.removeEventListener("toggle",sync);
        detail=activity;
        detail?.addEventListener("toggle",sync);
        button.disabled=!detail&&!fallback;
      }
      if (bar.hidden!==!status) bar.hidden=!status;
      bar.classList.toggle("mio-working",active);
      orbit(avatar,active);
      if (!status) return;
      sync();
      const key=icon||[person.id,person.contact,person.avatar,person.look,person.alias,person.pinned].join("|");
      if (avatar.key!==key) {
        avatar.key=key;
        avatar.replaceChildren(icon?DualIcon(icon):MioPeople.portrait({provider:person.provider,id:person.contact||person.id,
          name:person.alias||"",avatar:person.avatar,look:person.look,pinned:person.pinned},20));
      }
      if (bar.dataset.tone!==tone) bar.dataset.tone=tone;
      if (sign.mark!==mark) {
        sign.mark=mark;
        sign.hidden=!mark;
        sign.replaceChildren(...mark?[DualIcon(mark,15)]:[]);
        bar.toggleAttribute("data-mark",!!mark);
      }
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

  // Codex reports its plan as lines of "[status] step", its history as the
  // arguments of the tool that wrote it. Prose from plan mode is not a list.
  const planned={completed:"completed",inProgress:"in_progress",in_progress:"in_progress",pending:"pending"};
  function planOf(e) {
    let steps;
    if (e.tool==="update_plan" || e.name==="update_plan") {
      try {
        const {plan}=JSON.parse(e.argumentsText);
        steps=plan.map(({step,status})=>({content:step,status:planned[status]}));
      } catch {return}
    } else if (category(e)==="plan") {
      const lines=structuredThinkingText(e.text).split("\n").filter(line=>line.trim());
      steps=lines.map(line=>{
        const [,status,content]=/^\[(\w+)\] (.+)$/.exec(line.trim())||[];
        return {content,status:planned[status]};
      });
    }
    if (steps?.length && steps.every(row=>typeof row.content==="string"&&row.status))
      return steps.map(row=>({...row,content:mask(row.content)}));
  }

  // The one file a command only read. Anything less certain stays a command.
  function fileRead(e,cwd) {
    if (category(e)!=="command" || !/"read"/.test(e.commandActionsText||"")) return "";
    try {
      const [action,...more]=JSON.parse(e.commandActionsText);
      return action.type==="read"&&!more.length ? MioRedact.place(action.path||action.name||"",folder(e)||cwd) : "";
    } catch {return ""}
  }

  const actions={command:"execute",file:"edit",search:"fetch",image:"image",agent:"agent",input:"input",approval:"input",context:"context"};
  // What is known of the files a step names arrives after the step itself.
  const versionOf=(entry,index,session)=>thinkingEntryRenderVersion(entry,index)+
    (session?JSON.stringify(transcriptFileRenderSignature(session,entry)):"");
  const details=["command","argumentsText","output","stdout","stderr","resultText","error","query","prompt","progress","resourceUri","fileChanges","server","agentPath"];
  // One observation of Codex as a row of MioWork.list.
  function rowOf(row,entry,index,live,context) {
    const kind=category(entry),none=emptySearch(entry),state=none?"done":statusOf(entry,kind,live),cwd=context.session?.cwd;
    row.item={kind,entry,index,state};
    const version=currentLocale()+state+live+versionOf(entry,index,context.session);
    if (row.version===version) return row;
    row.version=version;row.stale=true;
    const words=structuredThinkingText(entry.text);
    if (kind==="reasoning" && !entry.fileChanges?.length)
      return Object.assign(row,{kind:"thought",words,omitted:!!entry.textTruncated,
        elapsed:state==="running"?undefined:entry.durationMs||0});
    if (kind==="commentary" || state!=="failed" && !isThinkingOperationEntry(entry))
      return Object.assign(row,{kind:"said",build:el=>renderNarrative(el,row.item,context)});
    const title=itemLabel(row.item),file=fileRead(entry,cwd),note=state==="failed"?errorHint(entry):
      state==="attention"?(kind==="input"?label("等待回复","Needs reply"):label("等待确认","Needs approval")):
      state==="record"&&(kind==="input"||kind==="approval")?label("未记录结果","Outcome unavailable"):"";
    const [change,...others]=entry.fileChanges||[],lines=change&&!others.length&&(change.additions||change.deletions);
    return Object.assign(row,{kind:"tool",words:title,detail:none?label("没有匹配","No matches"):lines?"+"+(change.additions||0)+" −"+(change.deletions||0):"",about:file||subject(row.item,cwd),word:note,
      action:file?"read":actions[kind]||"tool",icon:stepIcon(title,kind),
      status:{failed:"failed",running:"running",attention:"attention",done:"completed"}[state]||"",
      elapsed:state==="running"?undefined:entry.durationMs||0,at:Date.parse(entry.startedAt||entry.timestamp)||undefined,
      // A record that kept only the tool's name has nothing more to open.
      body:details.some(field=>entry[field]?.length)||words&&words!==entry.itemType&&words!==entry.name?box=>renderStep(box,row.item,context):null});
  }

  // Rows keep their identity across streamed revisions, so what the reader
  // opened, selected or scrolled stays. An agent is one row however often it
  // reports, and what it did opens below it.
  function rowsOf(entries,live,view,context) {
    const old=view.known||new Map(),known=view.known=new Map(),seen=new Map(),agents=new Map(),rows=[];
    const claim=key=>{
      const row=old.get(key)||{key};
      known.set(key,row);
      return row;
    };
    let plan=null;
    for (const [index,entry] of entries.entries()) {
      const list=planOf(entry);
      if (list) {plan=list;continue}
      const kind=category(entry),identity=kind+"|"+thinkingEntryKey(entry,index),nth=seen.get(identity)||0;
      seen.set(identity,nth+1);
      const row=rowOf(claim(identity+"|"+nth),entry,index,live,context),id=kind==="agent"&&entry.agentThreadId;
      if (!id) {rows.push(row);continue}
      let person=agents.get(id);
      if (!person) {
        person=Object.assign(claim("agent|"+id),{kind:"tool",action:"agent",rows:[],stale:true});
        agents.set(id,person);
        rows.push(person);
      }
      const name=agentName(entry);
      person.rows.push(row);
      Object.assign(person,{id,name,words:name,status:row.status,word:row.word||(row.status==="completed"?label("已完成","Completed"):""),
        face:{key:id+name,draw:()=>MioPeople.portrait({name,id,pinned:true},18)}});
    }
    return {rows,plan,people:[...agents.values()].map(({id,name})=>({id,name,pinned:true}))};
  }

  function renderStep(box, row, {session, stateKey}) {
    const version = currentLocale() + versionOf(row.entry, row.index, session);
    if (box.version === version) return;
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
    // Directory, elapsed time and result already have their own places in the UI.
    next.querySelector(".thinking-operation-meta")?.remove();
    if (!e.cwd || folder(e)===session?.cwd) next.querySelector('[data-thinking-field-key="Directory"]')?.remove();
    if (row.kind==="command") {
      // The line above already names a short command.
      const field=next.querySelector('[data-thinking-field-key="Command"]'),command=unwrap(e.command),code=field?.querySelector("pre");
      next.querySelector('[data-thinking-field-key="Actions"]')?.remove();
      if (command.length<=56 && !command.includes("\n") && next.querySelector('[data-thinking-field-key="Output"],[data-thinking-field-key="Stderr"],[data-thinking-field-key="Error"]')) field?.remove();
      else if (code) code.textContent=command;
    }
    // One changed file is the step itself. Its difference needs no second click.
    const files=next.querySelectorAll(".thinking-file-change-card");
    if (files.length===1) {files[0].open=true;files[0].classList.add("mi-only")}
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
    const previous = box.firstElementChild;
    if (previous) {
      const snapshot = captureThinkingEntryInnerState(previous);
      patchThinkingOperationBody(previous, next);
      restoreThinkingDisclosureStates(previous, stateKey);
      restoreThinkingEntryInnerState(previous, snapshot);
    } else box.append(next);
    box.version = version;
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
    toggle.mioForget=()=>{
      translated.remove();notice?.remove();toggle.remove();
      source.hidden=false;source.mioTranslation=null;
    };
    toggle.mioTranslate=async()=>{
      if (toggle.disabled || !toggle.classList.contains("mi-translate")) return true;
      toggle.disabled=true;
      notice?.remove();
      toggle.textContent="正在本机翻译…";
      try {
        // Read paragraph boundaries only on demand, after the summary opens.
        const text=source.innerText.trim();
        const result=await bridge.postMessage({text});
        // The words changed while they were being translated.
        if (source.mioTranslation!==toggle) return true;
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
      const together=toggle.closest(".mi-work-reading");
      for (const each of together?[...together.querySelectorAll(".mi-translate")]:[toggle])
        if (!await each.mioTranslate()) break;
    };
  }

  function renderNarrative(previous, {entry,index,state}, {session, stateKey}) {
    const version = state + versionOf(entry, index, session);
    if (previous?.version === version) return previous;
    const next = createThinkingNarrativeEntry(displayCopy(entry), index, stateKey, session);
    const result = previous ? patchThinkingHistoryEntry(previous, next, stateKey) : next;
    result.classList.add("mi-said");
    result.version = version;
    return result;
  }

  function workView(stateKey) {
    const message=document.createElement("div");
    message.className="message thinking";
    message.dataset.viewportKey=stateKey;
    const view=message.mioWork=MioWork.list({preference:"mio.work."+stateKey,
      // Steps stay open when the conversation is drawn again.
      made:(row,el)=>{if (row.kind==="tool") bindThinkingDisclosure(el,stateKey,"activity|"+row.key)}});
    view.detail.classList.add("thinking-card","dual-work");
    view.detail.dataset.thinkingStateKey=stateKey;
    view.took=document.createElement("span");
    message.append(view.detail);
    return message;
  }

  function render(existing, session, segment, runtime, isPlaceholder) {
    const stateKey=thinkingSegmentStateKey(session,segment);
    const entries=segment.entries?.length ? segment.entries : !segment.live ? [] : [
      {kind:"reasoning", category:"reasoning", text:structuredThinkingText(runtime?.reasoningSummary), status:"running"},
      {kind:"plan", category:"plan", text:structuredThinkingText(runtime?.planSummary)}
    ].filter(e=>e.text);
    const {startedAt,duration,ended,aborted,failed}=segment.timing||{};
    const live=!!segment.live&&!ended;
    const message=existing||workView(stateKey),view=message.mioWork,{detail,took}=view;
    const {rows,plan,people}=rowsOf(entries,live,view,{session,stateKey});
    if (isPlaceholder) message.dataset.thinkingLive="placeholder";
    else delete message.dataset.thinkingLive;
    const ongoing=live && duration==null && Number.isFinite(startedAt);
    const waiting=live&&!entries.length;
    function clock() {
      const ms=ongoing?Math.max(0,Date.now()-startedAt):duration;
      const text=waiting?label("处理中","Working"):(ongoing?label("已用时 ","Working for "):label("用时 ","Worked for "))+elapsed(ms||0,true);
      if (took.textContent!==text) took.textContent=text;
      view.tick();
    }
    const asked=rows.find(row=>row.status==="attention");
    const ending=failed?label("本轮失败","Turn failed"):aborted?label("已中止","Interrupted"):
      asked?.word||"";
    // A moment's work needs no line to say that it took a moment.
    const timed=waiting||ongoing||duration>=1000;
    if (timed) clock();
    detail.classList.toggle("dual-activity-wait",waiting);
    view.rows=rows;
    view.draw({live,lost:!!(failed||aborted),people,entries:plan||[],
      thinking:rows.at(-1)?.kind==="thought"&&rows.at(-1).elapsed===undefined,
      thoughtMs:rows.reduce((n,row)=>row.kind==="thought"?n+(row.elapsed||0):n,0),
      lead:timed?[["",took]]:[],trail:ending?[["circle-alert",ending]]:[]});
    detail.tick=ongoing&&!waiting?clock:null;
    if (segment.live) MioStream.activity(session,segment,runtime,waiting?null:detail);
    return message;
  }

  const copy = {
    "Approve Once": "仅允许这次", "Allow This Session": "本次对话允许",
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
      title = label("需要你确认", "Choose how to continue");
    } else {
      if (command) {
        title = label("允许运行这条命令吗？", "Allow this command?");
        review = label("查看命令与执行范围", "Review command and scope");
        fallback = "";
        add(label("命令", "Command"), p.command || request.summary);
        add(label("工作目录", "Working directory"), p.cwd || session.cwd);
      } else if (file) {
        title = label("允许修改文件吗？", "Allow file changes?");
        review = label("查看改动与授权范围", "Review changes and scope");
        fallback = "";
        add(label("访问目录", "Folder"), p.grantRoot || p.cwd || session.cwd);
        add(label("改动", "Changes"), p.fileChanges || p.changes || request.summary);
      } else {
        title = label("需要额外权限", "Additional permissions requested");
        review = label("查看申请的权限", "Review permissions");
        fallback = "";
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

  // The sidebar draws its rows anew on every update. A fresh ring would
  // start its turn over each time: it looked stuck, or jumped back to the
  // top. Every ring keeps one shared clock instead, so a new one appears
  // exactly where the old one was. The period spans each orbit keyframe.
  const orbitPeriod = 3200;
  function orbit(el, on, now = performance.now()) {
    if (!el) return;
    const was = el.classList.contains("mi-running");
    el.classList.toggle("mi-running", !!on);
    if (on && !was) el.style.setProperty("--mio-orbit-at", -Math.round(now % orbitPeriod) + "ms");
  }

  return {render, approval, translateSummary, text, mask, category, statusOf, itemLabel, stepIcon, elapsed, summary, pulse, observations, timing, orbit, orbitPeriod};
})();
