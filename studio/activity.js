/* Lucide 0.577.0 — https://lucide.dev/icons
ISC License

Copyright (c) for portions of Lucide are held by Cole Bemis 2013-2026 as part of Feather (MIT). All other copyright (c) for Lucide are held by Lucide Contributors 2026.

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

---

The MIT License (MIT) (for portions derived from Feather)

Copyright (c) 2013-2026 Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
window.DualActivity = (() => {
  "use strict";
  const icons = {
    command: '<path d="m7 11 2-2-2-2" /><path d="M11 13h4" /><rect width="18" height="18" x="3" y="3" rx="2" ry="2" />',
    file: '<path d="M14.364 13.634a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506l4.013-4.009a1 1 0 0 0-3.004-3.004z" /><path d="M14.487 7.858A1 1 0 0 1 14 7V2" /><path d="M20 19.645V20a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l2.516 2.516" /><path d="M8 18h1" />',
    search: '<path d="m21 21-4.34-4.34" /><circle cx="11" cy="11" r="8" />',
    reasoning: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5" /><path d="M9 18h6" /><path d="M10 22h4" />',
    tool: '<path d="M10 22V7a1 1 0 0 0-1-1H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5a1 1 0 0 0-1-1H2" /><rect x="14" y="2" width="8" height="8" rx="1" />',
    image: '<path d="m22 11-1.296-1.296a2.4 2.4 0 0 0-3.408 0L11 16" /><path d="M4 8a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2" /><circle cx="13" cy="7" r="1" fill="currentColor" /><rect x="8" y="2" width="14" height="14" rx="2" />',
    agent: '<rect width="8" height="8" x="3" y="3" rx="2" /><path d="M7 11v4a2 2 0 0 0 2 2h4" /><rect width="8" height="8" x="13" y="13" rx="2" />',
    plan: '<path d="M13 5h8" /><path d="M13 12h8" /><path d="M13 19h8" /><path d="m3 17 2 2 4-4" /><path d="m3 7 2 2 4-4" />',
    approval: '<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z" /><path d="M9.1 9a3 3 0 0 1 5.82 1c0 2-3 3-3 3" /><path d="M12 17h.01" />',
    input: '<path d="M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719" />',
  };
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
    const name = [e.kind, e.method, e.tool, e.itemType].join(" ");
    if (/user-input|requestUserInput/i.test(name)) return "input";
    if (/approval|permission/i.test(name)) return "approval";
    if (e.agentPath || /subagent|collab|spawn_agent|send_message|wait_agent|followup_task/i.test(name)) return "agent";
    if (/view_image|image_view|open_image/i.test(name)) return "image";
    if (e.fileChanges?.length) return "file";
    if (e.category === "commentary") return "commentary";
    return Object.hasOwn(icons, e.category) ? e.category : "tool";
  }

  function agentName(e) {
    const name = e.agentNickname || e.agentPath?.split("/").pop();
    return name && /^[\p{L}\d _.-]{1,32}$/u.test(name) ? mask(name) : label("助手", "Agent");
  }

  function errorHint(e) {
    const what = [e.status, e.error, e.stderr, e.output?.slice(-500)].join(" ");
    if (/denied|reject|declin/i.test(e.status)) return label("已拒绝", "Declined");
    if (/cancel|interrupt|aborted/i.test(what)) return label("已中止", "Interrupted");
    if (/denied|forbidden|unauthorized|permission|unauthenticated/i.test(what)) return label("权限不足", "Permission denied");
    if (/not found|enoent|no such file/i.test(what)) return label("未找到文件或命令", "File or command not found");
    if (/time.?out|timed out/i.test(what)) return label("连接超时", "Timed out");
    if (/econn|network unreachable|could not resolve/i.test(what)) return label("连接失败", "Connection failed");
    return label("未成功", "Failed");
  }

  function statusOf(e, kind, live) {
    const status = e.status || e.subagentKind || "";
    if (e.success === false || e.error || Number(e.exitCode) ||
        /fail|cancel|reject|interrupt|denied|error|blocked|expired|declin/i.test(status)) return "failed";
    if (e.final || e.terminal || e.success || e.exitCode != null ||
        /^(complete[d]?|done|resolved|approved|succeeded|success|finished|applied|accepted|spawned)$/i.test(status)) return "done";
    if (kind === "approval" || kind === "input") return "attention";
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
      const name = agentName(e);
      const action = [e.subagentKind, e.tool, e.method, e.status].join(" ");
      if (/send|message/i.test(action)) return label("向 " + name + " 发送消息", "Message " + name);
      if (/wait/i.test(action)) return label("等待 " + name, "Wait for " + name);
      if (/spawn|start/i.test(action)) return label(name + " 开始工作", name + " started");
      if (/complete|finish|done/i.test(action)) return label(name + " 已完成", name + " finished");
      return label(name + " 的进度", name + " activity");
    }
    return ({
      search: label("检索网页", "Search the web"), image: label("查看图片", "View image"),
      file: label("查看文件改动", "Inspect file changes"), input: label("查看问题", "View question"),
      approval: label("查看授权请求", "Review request"), tool: label("查看工具调用", "Inspect tool call")
    })[kind];
  }

  function groupLabel(items, kind, running) {
    const n = items.length;
    const count = (word, unit) => n + " " + (n === 1 ? word : unit || word + "s");
    switch (kind) {
      case "command": return label((running ? "正在执行 " : "执行了 ") + n + " 条命令", (running ? "Running " : "Ran ") + count("command"));
      case "tool": return label((running ? "正在调用工具" : "调用了 " + n + " 次工具"), count("tool call"));
      case "search": return label((running ? "正在搜索" : "已搜索") + " " + n + " 次", count("web search", "web searches"));
      case "image": return label((running ? "正在查看 " : "查看了 ") + n + " 张图片", count("image"));
      case "plan": return label("工作计划", "Plan");
      case "reasoning": return label(running ? "思考中" : "思考摘要", running ? "Thinking" : "Reasoning summary");
      case "input": return label("问题", "Question");
      case "approval": return label("授权请求", "Permission request");
      case "file": {
        const paths = new Set(items.flatMap(({entry}) => (entry.fileChanges || []).map(f => f.path)).filter(Boolean));
        return paths.size ? label("文件改动 · " + paths.size + " 个文件", paths.size + (paths.size === 1 ? " file changed" : " files changed")) : label("文件改动", "File changes");
      }
      case "agent": {
        const last = items.at(-1);
        const name = agentName(last.entry);
        if (last.state === "done" && /finish|complete|done/.test(last.entry.subagentKind || "")) return label(name + " 已完成", name + " finished");
        return label(name + " · " + n + " 条动态", name + " · " + count("update"));
      }
    }
  }

  function grouped(entries, live) {
    const groups = [];
    const seen = new Map();
    for (const [index, entry] of entries.entries()) {
      const kind = category(entry);
      const identity = kind + "|" + thinkingEntryKey(entry, index);
      const nth = seen.get(identity) || 0;
      seen.set(identity, nth + 1);
      const key = identity + "|" + nth;
      const item = {key, kind, entry, index, state: statusOf(entry, kind, live)};
      const agent = entry.agentThreadId || entry.agentPath || entry.agentNickname;
      const last = groups.at(-1);
      if (last?.kind === kind && !["commentary", "approval", "input"].includes(kind)
          && (kind !== "agent" || last.agent === agent)) {
        last.items.push(item);
      } else {
        groups.push({kind, agent, key: "group|" + key, items: [item]});
      }
    }
    return groups;
  }

  function icon(kind) {
    const shape = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    shape.setAttribute("viewBox", "0 0 24 24");
    shape.setAttribute("aria-hidden", "true");
    shape.innerHTML = icons[kind];
    return shape;
  }

  function disclosure(row, stateKey) {
    const node = document.createElement("details");
    node.className = row.items ? "dual-activity-group" : "dual-activity-step";
    const summary = document.createElement("summary");
    summary.className = "dual-activity-label";
    summary.append(icon(row.kind), document.createElement("span"), document.createElement("small"));
    node.appendChild(summary);
    bindThinkingDisclosure(node, stateKey, "activity|" + row.key);
    node.addEventListener("toggle", () => {
      if (node.open && node.isConnected) node.populate();
    });
    return node;
  }

  function updateLabel(node, row) {
    const {kind, items} = row;
    const list = items || [row];
    const errors = list.filter(i => i.state === "failed");
    const running = list.some(i => i.state === "running");
    const attention = list.some(i => i.state === "attention");
    const summary = node.firstElementChild;
    const title = items ? groupLabel(items, kind, running) : itemLabel(row);
    let detail = "";
    if (errors.length === 1) detail = errorHint(errors[0].entry);
    else if (errors.length) detail = label(errors.length + " 项未成功", errors.length + " failed");
    else if (attention) detail = kind === "input" ? label("等待回复", "Needs reply") : label("等待确认", "Needs approval");
    else if (!items && running) detail = label("进行中", "Running");
    else if (!items) detail = compactDuration(row.entry.durationMs);
    if (summary.children[1].textContent !== title) summary.children[1].textContent = title;
    if (summary.lastElementChild.textContent !== detail) summary.lastElementChild.textContent = detail;
    summary.dataset.tone = errors.length ? "failed" : attention ? "attention" : running ? "running" : "";
    summary.dataset.kind = kind;
    if (!items) summary.title = label("查看执行详情", "Execution details");
  }

  function renderStep(node, row, {session, stateKey}) {
    const version = currentLocale() + thinkingEntryRenderVersion(row.entry, row.index);
    if (node.version === version) return;
    const e = displayCopy(row.entry);
    const next = createThinkingOperationEntry(e, row.index, stateKey, session).querySelector(".thinking-operation-body");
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

  function renderNarrative(previous, row, {session, stateKey}) {
    const entry = row.entry || row.items[0].entry;
    const index = row.index ?? row.items[0].index;
    const version = thinkingEntryRenderVersion(entry, index);
    if (previous?.version === version) return previous;
    const next = createThinkingNarrativeEntry(displayCopy(entry), index, stateKey, session);
    const result = previous ? patchThinkingHistoryEntry(previous, next, stateKey) : next;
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
      if (row.kind === "commentary" || (!row.items && !isThinkingOperationEntry(row.entry))) {
        node = renderNarrative(node, row, context);
      } else {
        node ||= disclosure(row, context.stateKey);
        updateLabel(node, row);
        node.populate = () => {
          if (row.items) {
            let body = node.children[1];
            if (!body) {
              body = document.createElement("div");
              body.className = "dual-activity-steps";
              node.appendChild(body);
            }
            reconcile(body, row.items, context);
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

  function render(existing, session, segment, runtime, isPlaceholder) {
    if (segment.live) MioStream.activity(session, segment, runtime);
    const stateKey = thinkingSegmentStateKey(session, segment);
    const message = existing || document.createElement("div");
    if (!existing) {
      message.className = "message thinking";
      message.dataset.viewportKey = stateKey;
      const flow = document.createElement("div");
      flow.className = "thinking-card dual-activity";
      flow.dataset.thinkingStateKey = stateKey;
      message.appendChild(flow);
    }
    if (isPlaceholder) message.dataset.thinkingLive = "placeholder";
    else delete message.dataset.thinkingLive;
    const flow = message.firstElementChild;
    const entries = segment.entries?.length ? segment.entries : [
      {kind:"reasoning", category:"reasoning", text: structuredThinkingText(runtime?.reasoningSummary), status:"running"},
      {kind:"plan", category:"plan", text: structuredThinkingText(runtime?.planSummary)}
    ].filter(e => e.text);
    if (!entries.length) {
      const loading = flow.firstElementChild?.classList.contains("dual-activity-wait") ? flow.firstElementChild : null;
      if (!loading) {
        const wait = document.createElement("span");
        wait.className = "dual-activity-wait";
        wait.textContent = label("处理中", "Working");
        flow.replaceChildren(wait);
      }
    } else {
      reconcile(flow, grouped(entries, segment.live), {session, stateKey});
    }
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

  return {render, approval, text, mask, category, statusOf, itemLabel};
})();
