"use strict";

const $ = id => document.getElementById(id);
const make = (tag, css, label) => {
  const node = document.createElement(tag);
  if (css) node.className = css;
  if (label != null) node.textContent = label;
  return node;
};
const paths = {
  bolt: "M14 2 4 14h7l-1 8 10-12h-7l1-8Z",
  users: "M15 20v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M12 7a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Zm5-3a3.5 3.5 0 0 1 0 6.5M18 14a5 5 0 0 1 4 5v1",
  key: "M21 7a5 5 0 0 1-7 4.6L11 15H8v3H5v3H2v-5l9.3-9.3A5 5 0 0 1 21 7ZM17 6h.02",
  close: "M6 6l12 12M18 6 6 18",
  menu: "M3 6h18M3 12h18M3 18h18",
  plus: "M12 5v14M5 12h14",
  layers: "m12 3 10 5-10 5L2 8l10-5Zm-10 9 10 5 10-5M2 16l10 5 10-5",
  right: "m9 5 7 7-7 7",
  check: "m5 12 4.5 4.5L19 7",
  copy: "M10 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM15 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2",
  alert: "M12 8v5m0 3h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z",
  refresh: "M4 11a8 8 0 0 1 13-5l3 3m0-5v5h-5M20 13a8 8 0 0 1-13 5l-3-3m0 5v-5h5",
  plug: "M14 9l3-3m-6 0 3-3m4 10 3-3m-3-5-2-2M3 21l5-5m-2-6 8 8M5 9l-1 1a6.36 6.36 0 0 0 9 9l2-2M10 5l9 9",
  layout: "M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM9 4v16m0-9h12",
  terminal: "M4 5l7 7-7 7M12 19h8",
  pulse: "M3 12h4l3-8 4 16 3-8h4",
  gauge: "M5 19a9 9 0 1 1 14 0M12 14l4-5M13 15a1 1 0 1 1-2 0 1 1 0 0 1 2 0Z",
  devices: "M3 15V6a1 1 0 0 1 1-1h13a1 1 0 0 1 1 1v2M2 19h9M15 11h6a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-6a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1Z",
  chat: "M20 11.5a7.5 7.5 0 0 1-7.5 7.5c-1.3 0-2.5-.3-3.6-.9L4 19.5l1.4-4.4A7.5 7.5 0 1 1 20 11.5Z",
  user: "M20 21a8 8 0 0 0-16 0M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0Z",
  external: "M14 4h6v6m0-6-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5",
  play: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM10 8l6 4-6 4Z",
  download: "M12 3v12m-5-5 5 5 5-5M4 15v4q0 1 1 1h14q1 0 1-1v-4",
  route: "M9 8a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm12 8a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM9 8h8a3 3 0 1 0-3-3M15 16H7a3 3 0 1 0 3 3",
  laptop: "M4 16V6a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v10M2 17h20l-1 2H3Z",
  server: "M4 4h16a1 1 0 0 1 1 1v5H3V5a1 1 0 0 1 1-1Zm-1 10h18v5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1ZM7 7h.02M7 17h.02",
  globe: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM3 12h18M12 3c5 4 5 14 0 18-5-4-5-14 0-18Z",
  moon: "M20 14a9 9 0 0 1-10-11 9 9 0 1 0 10 11Z",
  sun: "M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"
};

function draw(node, name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  for (const [attribute, value] of Object.entries({
    viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 1.8,
    "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true"
  })) svg.setAttribute(attribute, value);
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", paths[name]);
  svg.append(path);
  node.replaceChildren(svg);
  return node;
}
const icon = name => draw(make("i"), name);
document.querySelectorAll("[data-icon]").forEach(node => draw(node, node.dataset.icon));

const output = (id, text) => { $(id).textContent = text; };
const visible = (id, show) => { $(id).hidden = !show; };
// Status arrives every few seconds. Leave unchanged rows alone, so a hover,
// a copied tick or keyboard focus survives the refresh.
const painted = new WeakMap();
const desktopAccounts = matchMedia("(min-width: 920px)");
const accountControls = new WeakMap();
function paint(node, children, extra = "") {
  const next = extra + children.map(child => child.outerHTML).join("");
  if (painted.get(node) === next) return;
  painted.set(node, next);
  const active = node.contains(document.activeElement) ? document.activeElement : null;
  // Pause becomes Resume and aliases can repeat across sources.
  const name = item => (desktopAccounts.matches && accountControls.get(item)) ||
    item.getAttribute("href") || item.getAttribute("aria-label") || item.textContent;
  node.replaceChildren(...children);
  if (active) [...node.querySelectorAll("a[href],button")].find(item => name(item) === name(active))?.focus({preventScroll: true});
}
const label = (node, text) => {
  node.title = text;
  node.setAttribute("aria-label", text);
};
function renderThemeButton() {
  const dark = document.documentElement.dataset.theme === "dark";
  draw($("theme"), dark ? "sun" : "moon");
  label($("theme"), dark ? "切换浅色" : "切换深色");
}
window.addEventListener("mio:appearance", renderThemeButton);
renderThemeButton();
MioAppearance.mount($("theme"),icon("right"));
$("theme").onclick = () => MioAppearance.choose(document.documentElement.dataset.theme !== "dark");

function menu(open) {
  document.body.classList.toggle("menu-open", open);
  $("menu").setAttribute("aria-expanded", String(open));
  document.querySelector("main").inert = open;
  visible("shade", open);
  if (open) $("close-menu").focus();
}
$("menu").onclick = () => menu(true);
$("shade").onclick = $("close-menu").onclick = () => menu(false);
$("sidebar").addEventListener("click", event => {
  if (event.target.closest("a[href]")) menu(false);
});
window.addEventListener("keydown", e => {
  if (e.key === "Escape" && document.body.classList.contains("menu-open")) menu(false);
});
matchMedia("(max-width: 890px)").addEventListener("change", () => menu(false));

const origin = location.origin;
let data, focused, allModels = false;
let toastTimer, sequence = 0, mutating = false;
const guide = $("guide-player");
const chapters = $("guide-chapters");
const guideDialog = $("guide-dialog");
function showGuide() {
  menu(false);
  document.title = "Mio 上手指南";
  if (!guideDialog.open) guideDialog.showModal();
  visible("guide-topics", data.teamGuide && data.guide);
  const team = data.teamGuide && (!data.guide || $("guide-topics").querySelector(":checked").value === "team");
  const video = team ? "/team-guide.mp4" : "/guide.mp4";
  if (guide.getAttribute("src") !== video) {
    guide.ontimeupdate = guide.onseeked = null;
    guide.replaceChildren();
    chapters.replaceChildren();
    $("guide-save").href = video;
    $("guide-save").download = team ? "Mio-工作台快速上手.mp4" : "Mio-上手指南.mp4";
    if (!team && data.guideChapters) {
      const track = make("track");
      track.kind = "chapters";
      track.srclang = "zh";
      track.src = "/guide.vtt";
      track.onload = () => {
        if (!track.isConnected) return;
        const cues = Array.from(track.track.cues);
        chapters.replaceChildren(...cues.map(cue => {
          const button = make("button", "", cue.text);
          button.onclick = () => { guide.currentTime = cue.startTime; guide.play(); };
          return button;
        }));
        // Some browsers retain the previous TextTrack cue after a seek.
        let current;
        const mark = () => {
          const next = cues.findIndex(cue => guide.currentTime >= cue.startTime && guide.currentTime < cue.endTime);
          if (next === current) return;
          chapters.children[current]?.removeAttribute("aria-current");
          chapters.children[next]?.setAttribute("aria-current", "step");
          current = next;
        };
        guide.ontimeupdate = guide.onseeked = mark;
        mark();
      };
      guide.append(track);
      track.track.mode = "hidden";
    }
    guide.src = video;
  }
  if (guide.ended) guide.currentTime = 0;
  guide.play().catch(error => {
    if (error.name === "NotSupportedError") notify("当前浏览器无法播放，可以保存视频后打开。");
  });
}
$("guide-topics").onchange = showGuide;
$("guide-open").onclick = showGuide;
guideDialog.onclose = () => {
  guide.pause();
  if (location.hash === "#guide") history.replaceState(null, "", "#monitor");
  render();
};
function notify(text) {
  clearTimeout(toastTimer);
  output("toast", text);
  visible("toast", true);
  toastTimer = setTimeout(() => visible("toast", false), 3500);
}
function gatewayError(error, fallback) {
  const message = typeof error === "string" ? error : error?.message;
  return typeof message === "string" && message.trim() ? message : fallback;
}
async function request(path, body, preview = false, signal) {
  const options = {
    cache: "no-store", mode: "same-origin", referrerPolicy: "same-origin", redirect: "error", signal, headers: {"X-Dual": "1"}
  };
  if (preview) options.headers["X-Dual-Preview"] = "1";
  // Monitoring has its own endpoint. It needs no more status than the pool.
  if (path === "status") options.headers["X-Dual-View"] = requestedView === "monitor" ? "pool" : requestedView;
  if (body) {
    options.method = "POST";
    if (path === "login-close") options.keepalive = true;
    options.headers["Content-Type"] = "application/json";
    options.body = JSON.stringify(body);
  }
  let res;
  try { res = await fetch("/control/" + path, options); }
  catch { throw new Error(signal?.aborted ? "测试超时" : "连不上本机网关"); }
  if ((path === "device-package" || path === "connection-update") && res.ok) {
    if (!res.headers.get("Content-Type")?.startsWith("application/zip")) throw new Error("接入包不完整，重新下载一次");
    return res.blob();
  }
  let result;
  try { result = await res.json(); }
  catch { throw new Error("网关没有正常返回，刷新试试"); }
  if (!res.ok || result.error) throw new Error(gatewayError(result.error, "请求失败（" + res.status + "）"));
  return result;
}

function localLink(id, value) {
  const a = $(id);
  const enabled = /^http:\/\/127\.0\.0\.1:\d+(?:\/|$)/.test(value);
  if (enabled) {
    a.href = value;
    a.removeAttribute("aria-disabled");
    a.removeAttribute("title");
  } else {
    a.removeAttribute("href");
    a.setAttribute("aria-disabled", "true");
    a.title = "服务未启动";
  }
  return enabled;
}

function health(state, text) {
  $("health").className = state;
  output("health-label", text);
}
const probePending = () => data?.sources.some(s => s.loading || s.refreshing);
const sourceState = s => s.needsAccount ? "待添加账号" : s.loading ? (s.slow ? "连接较慢，仍在检测" : "检测中") :
  s.online ? (s.slow ? (s.refreshing ? "在线 · 刷新较慢" : "在线 · 响应较慢") : "在线") : "离线";
const accountsPaused = s => s.manageable && !s.quotaError && s.accounts.length > 0 &&
  s.accounts.every(a => a.status === "paused");
// Same eligibility as pool.score. A missing window does not disqualify an account.
const hasQuota = a => a.status === "active" && [a.primary, a.weekly, a.monthly].every(v => v == null || v > 0);
const noEligibleAccounts = s => s.manageable && !s.quotaError && !s.accounts.some(hasQuota);
const percent = value => value <= 0 ? "0%" : value < 1 ? "<1%" : Math.round(value) + "%";
let autoTimer, requestedView, statusError = "";
const statusView = () => pages[routeHash()]?.[0] || "pool";
// The monitor reads its own data. Account status only has to arrive once,
// unless the gateway or the workspace was not up yet.
const statusSettled = () => statusView() === "monitor" && !!data?.studio && !statusError;
function failureNotice() {
  output("failure-message", statusError + (data ? " 显示上次获取的状态。" : ""));
  // The monitor's own headline already says when nothing answers.
  visible("failure", !!statusError && !(statusView() === "monitor" && (!monitor.data || monitor.error)));
}
function scheduleRefresh() {
  clearTimeout(autoTimer);
  if (statusSettled()) return;
  if (statusView() === "monitor") {
    autoTimer = setTimeout(autoRefresh, 30000);
    return;
  }
  const retry = data?.pool.pending?.length || data?.sources.some(s => s.host && (!s.manageable || (s.execution && !s.executionOnline)));
  autoTimer = setTimeout(autoRefresh, probePending() ? 2000 : retry ? 6000 : 30000);
}
async function refresh() {
  clearTimeout(autoTimer);
  const serial = ++sequence;
  requestedView = statusView();
  const preview = !data && ["pool", "monitor"].includes(requestedView);
  $("refresh").disabled = true;
  try {
    let status = await request("status", null, preview);
    if (serial !== sequence) return;
    if (preview && requestedView !== "monitor" && status.sources.some(s => s.loading)) {
      data = status;
      visible("loading", false);
      health("online", "本机网关已连接");
      output("updated", "正在同步远端");
      render();
      status = await request("status");
      if (serial !== sequence) return;
    }
    data = status;
    statusError = "";
    health("online", "本机网关已连接");
    $("add").disabled = false;
    const updated = new Date().toLocaleTimeString("zh-CN", {hour12: false});
    output("updated", updated + " 更新");
    $("refresh").title = "刷新状态 · 上次更新 " + updated;
    render();
  } catch (error) {
    if (serial !== sequence) return;
    health("offline", "本机网关未连接");
    statusError = error.message;
    failureNotice();
    $("add").disabled = true;
  } finally {
    if (serial === sequence) {
      visible("loading", false);
      $("refresh").disabled = false;
      scheduleRefresh();
    }
  }
}
$("refresh").onclick = $("retry").onclick = () => {
  refresh();
  if (watching()) loadMonitor();
};

function address(caption, value, secret = false) {
  const row = make("div", "address");
  const button = draw(make("button", "icon-btn"), "copy");
  let restoreIcon;
  button.type = "button";
  label(button, "复制" + caption);
  button.onclick = async () => {
    button.disabled = true;
    try {
      if (secret) await request("copy-key", {});
      else await navigator.clipboard.writeText(value);
      clearTimeout(restoreIcon);
      draw(button, "check").classList.add("copied");
      restoreIcon = setTimeout(() => draw(button, "copy").classList.remove("copied"), 1500);
      (button.closest("dialog") ? issuedFeedback : notify)(caption + "已复制");
    } catch (error) { (button.closest("dialog") ? issuedFeedback : notify)(secret ? error.message : "复制失败，请手动选择地址。"); }
    finally { button.disabled = false; }
  };
  row.append(make("span", "", caption), make("code", secret ? "secret" : "", secret ? "••••••••••••" : value), button);
  return row;
}

const sourceHash = id => "#source/" + encodeURIComponent(id);
const sourceIcon = s => s.local ? "laptop" : s.host ? "server" : "globe";
const currentSource = () => data.pool?.enabled ? data.pool.preferred : data.selected;
function navigation() {
  const hash = routeHash(), page = pages[hash] ? hash : "#pool";
  for (const link of document.querySelectorAll(".nav-top a")) {
    if (link.getAttribute("href") === page) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
}
function renderSources() {
  paint($("sources"), data.sources.map(source => {
    const a = make("a", "source");
    a.href = sourceHash(source.id);
    const weekly = source.accounts.filter(hasQuota).map(a => a.weekly).filter(Number.isFinite);
    const left = weekly.length ? percent(Math.max(...weekly)) : "";
    const current = source.id === currentSource();
    a.title = [source.name, sourceState(source), current && (data.pool.enabled ? "当前优选" : "已固定"), left && "可用账号 7 天额度最多剩 " + left].filter(Boolean).join(" · ");
    a.append(icon(sourceIcon(source)), make("span", "name", source.name));
    if (current) a.append(make("span", "in-use", "默认"));
    const down = !source.loading && !source.online && !source.needsAccount;
    a.append(make("span", "source-note" + (down ? " warning-text" : ""),
      source.online && source.quotaError ? "额度待刷新" : sourceState(source)), icon("right"));
    return a;
  }));
}

const resetTime = value => /(?:Z|[+-]\d\d:?\d\d)$/.test(value) ? Date.parse(value) : NaN;
function resetText(value) {
  const when = new Date(value), day = new Date();
  if (!Number.isFinite(when.getTime())) return "";
  const time = when.toLocaleTimeString("zh-CN", {hour: "2-digit", minute: "2-digit", hour12: false});
  if (when.toDateString() === day.toDateString()) return "今天 " + time;
  day.setDate(day.getDate() + 1);
  if (when.toDateString() === day.toDateString()) return "明天 " + time;
  return when.toLocaleDateString("zh-CN", {month: "numeric", day: "numeric"}) + " " + time;
}
function quota(title, value, reset) {
  const group = make("div", "quota");
  const known = Number.isFinite(value);
  const pct = known ? Math.max(0, value) : 0;
  const head = make("div", "quota-head");
  head.append(make("span", "", title), make("b", "", !known ? "—" : value <= 0 ? "用完" : percent(value)));
  const bar = make("progress");
  bar.max = 100;
  bar.value = pct;
  bar.setAttribute("aria-label", title + "剩余" + (known ? "" : "未知"));
  group.classList.toggle("low", known && value < 15);
  const when = resetTime(reset);
  group.append(head, bar, make("small", "", !Number.isFinite(when) ? "" :
    when > Date.now() ? resetText(when) + " 重置" : "已到重置时间，待刷新"));
  return group;
}

const shareDialog = $("share-dialog");
let pendingShare;
const pauseDialog = $("pause-dialog");
let pauseTarget;
$("pause-form").onsubmit = event => {
  event.preventDefault();
  action("account", pauseTarget, "已暂停账号", pauseDialog);
};
function publicSources() {
  return data.sources.filter(s => !s.privateOnly);
}
function sharedCount() {
  return publicSources().filter(s => s.online && !s.quotaError).flatMap(s => s.accounts).filter(a => a.shared && hasQuota(a)).length;
}
function sharingControl(source, account) {
  if (!account.id) return make("span", "hint", account.shared ? "已允许" : "未允许");
  const toggle = make("button", "share-toggle");
  accountControls.set(toggle, JSON.stringify([source.id, account.id]));
  toggle.setAttribute("role", "switch");
  toggle.setAttribute("aria-checked", String(!!account.shared));
  toggle.append(make("span", "switch-track"));
  toggle.disabled = mutating;
  label(toggle, "允许其他设备使用「" + account.alias + "」");
  toggle.onclick = () => {
    const params = {id: source.id, account: account.id, enabled: !account.shared};
    if (account.shared) return action("share", params, "其他设备不再使用「" + account.alias + "」，登录状态不变");
    pendingShare = params;
    const channel = source.privateOnly ? "本机私网入口" : "公网 API";
    output("share-message", "持有有效密钥的人可通过" + channel + "消耗「" + source.name + "」中「" + account.alias + "」的额度。你可以随时关闭。");
    formError(shareDialog, "");
    shareDialog.showModal();
  };
  return toggle;
}
$("share-form").onsubmit = event => {
  event.preventDefault();
  action("share", pendingShare, "已允许其他设备使用", shareDialog);
};

const accountStates = {
  active: ["", ""], paused: ["muted", "已暂停"], limited: ["caution", "受限"],
  rate_limited: ["caution", "已限流"], quota_exceeded: ["caution", "额度用完"],
  expired: ["caution", "登录已过期"], reauth_required: ["caution", "需要重新登录"],
  disabled: ["muted", "已停用"], deactivated: ["muted", "已停用"],
  offline: ["muted", "未连接"], stale: ["caution", "额度待刷新"]
};
function accountState(source, account) {
  if (source.loading) return ["muted", "检测中"];
  if (source.online && source.quotaError) return accountStates.stale;
  return accountStates[account.status] || ["muted", "状态未知"];
}
// A healthy account says nothing about its status. Only trouble earns a word.
function accountName(source, account, showSource) {
  const block = make("div", "account-name");
  const [tone, text] = accountState(source, account);
  const title = make("b", "", account.alias);
  title.title = account.alias;
  const info = make("small");
  if (text) info.append(make("span", "account-state " + tone, text));
  if (account.plan) info.append(make("span", "", account.plan));
  if (showSource) {
    const link = make("a", "node-link", source.name);
    link.href = sourceHash(source.id);
    info.append(link);
  }
  block.append(title, info);
  return block;
}
// Two sources can display the same aliases and quotas. Keep controls bound
// to their account, even when the visible markup has not changed.
const accountKeys = entries => JSON.stringify(entries.map(({source, account}) => [source.id, account.id]));
const accountPageStep = 50;
const accountViews = {
  pool: {state: "all", source: "", query: "", limit: 30},
  source: {state: "all", source: "", query: "", limit: 30},
  share: {state: "all", source: "", query: "", limit: 30},
};
function accountBucket(source, account) {
  if (source.loading || (source.online && source.quotaError)) return "available";
  if (account.status === "paused") return "paused";
  if (["reauth_required", "expired", "disabled", "deactivated", "offline"].includes(account.status)) return "reauth";
  if (account.status === "active" && hasQuota(account)) return "available";
  return "exhausted";
}
function accountScore(account) {
  const w = Number.isFinite(account.weekly) ? account.weekly :
    Number.isFinite(account.monthly) ? account.monthly :
    Number.isFinite(account.primary) ? account.primary : -1;
  const p = Number.isFinite(account.primary) ? account.primary : -1;
  return w * 1000 + p;
}
function soonestReset(account) {
  const times = [account.resetPrimary, account.resetWeekly, account.resetMonthly]
    .map(resetTime).filter(Number.isFinite);
  return times.length ? Math.min(...times) : Infinity;
}
function sortAccounts(entries) {
  const rank = {available: 0, exhausted: 1, paused: 2, reauth: 3};
  return [...entries].sort((a, b) => {
    const ba = accountBucket(a.source, a.account), bb = accountBucket(b.source, b.account);
    if (rank[ba] !== rank[bb]) return rank[ba] - rank[bb];
    if (ba === "available") return accountScore(b.account) - accountScore(a.account);
    if (ba === "exhausted") return soonestReset(a.account) - soonestReset(b.account);
    return (a.account.alias || "").localeCompare(b.account.alias || "");
  });
}
function filterAccounts(scope, rawEntries, {showSource = false, sharedFirst = false, onUpdate}) {
  const view = accountViews[scope];
  const tools = $(scope === "pool" ? "pool-accounts-tools" : scope === "share" ? "share-accounts-tools" : "accounts-tools");
  const sorted = sortAccounts(rawEntries);
  if (sharedFirst) sorted.sort((a, b) => Number(!!b.account.shared) - Number(!!a.account.shared));
  const counts = {all: sorted.length, available: 0, exhausted: 0, reauth: 0, paused: 0};
  const sourceMap = new Map();
  for (const e of sorted) {
    counts[accountBucket(e.source, e.account)]++;
    sourceMap.set(e.source.id, e.source.name);
  }
  if (view.source && !sourceMap.has(view.source)) view.source = "";
  if (view.state !== "all" && !counts[view.state]) view.state = "all";
  const needTools = sorted.length > 6 || view.state !== "all" || !!view.source || !!view.query;
  tools.hidden = !needTools;
  if (needTools) {
    let pills = tools.querySelector(".tool-pills"), controls = tools.querySelector(".tool-controls");
    if (!pills) {
      pills = make("div", "tool-pills");
      controls = make("div", "tool-controls");
      const srcSelect = make("select");
      srcSelect.setAttribute("aria-label", "按来源筛选");
      srcSelect.onchange = () => { view.source = srcSelect.value; view.limit = 30; onUpdate(); };
      const search = make("input", "tool-search");
      search.type = "search";
      search.placeholder = "搜索邮箱或套餐…";
      search.setAttribute("aria-label", "搜索账号");
      search.oninput = () => { view.query = search.value.trim().toLowerCase(); view.limit = 30; onUpdate(); };
      controls.append(srcSelect, search);
      tools.replaceChildren(pills, controls);
    }
    const defs = [
      ["all", "全部", "", counts.all],
      ["available", "可用", "good", counts.available],
      ["exhausted", "额度用完", "caution", counts.exhausted],
      ["reauth", "需重登", "danger", counts.reauth],
      ["paused", "已暂停", "muted", counts.paused],
    ].filter(([key, , , n]) => key === "all" || key === "available" || n > 0);
    paint(pills, defs.map(([key, text, tone, n]) => {
      const btn = make("button", "tool-pill");
      btn.type = "button";
      btn.setAttribute("aria-pressed", String(view.state === key));
      if (tone) btn.dataset.tone = tone;
      if (tone) btn.append(make("span", "dot"));
      btn.append(text + " " + n);
      btn.onclick = () => { view.state = key; view.limit = 30; onUpdate(); };
      return btn;
    }));
    const srcSelect = controls.querySelector("select");
    srcSelect.hidden = !showSource || sourceMap.size < 2;
    if (!srcSelect.hidden) {
      renderChoices(srcSelect, [choice("全部来源", ""), ...[...sourceMap.entries()].map(([id, name]) => choice(name, id))]);
      srcSelect.value = view.source;
    }
  }
  const filtered = sorted.filter(({source, account}) => {
    if (view.state !== "all" && accountBucket(source, account) !== view.state) return false;
    if (view.source && source.id !== view.source) return false;
    if (view.query) {
      const hay = [account.alias, account.plan, source.name].filter(Boolean).join(" ").toLowerCase();
      if (!hay.includes(view.query)) return false;
    }
    return true;
  });
  return {filtered, total: sorted.length, view};
}
function appendMoreRow(rows, total, shownCount, view, onUpdate) {
  const rest = total - shownCount;
  if (rest <= 0) return;
  const foot = make("div", "list-more");
  foot.append(make("span", "", `已显示 ${shownCount} / ${total} 个账号`));
  if (rest > accountPageStep) {
    const step = make("button", "", `再显示 ${accountPageStep} 个`);
    step.type = "button";
    step.onclick = () => { view.limit += accountPageStep; onUpdate(); };
    foot.append(step);
  }
  const all = make("button", "", "显示全部");
  all.type = "button";
  all.onclick = () => { view.limit = total; onUpdate(); };
  foot.append(all);
  rows.push(foot);
}
function renderShareAccounts() {
  const allEntries = data.sources.flatMap(source => source.accounts.map(account => ({source, account})))
    .filter(({source, account}) => account.shared || (source.manageable && account.id));
  const {filtered, total, view} = filterAccounts("share", allEntries, {showSource: true, sharedFirst: true, onUpdate: renderShareAccounts});
  output("share-count", total ? (filtered.length < total ? `${filtered.length} / ${total}` : String(total)) : "");
  const slice = filtered.slice(0, view.limit);
  const rows = slice.map(({source, account}) => {
    const row = make("div", "share-row");
    row.append(accountName(source, account, true));
    if (source.privateOnly) row.append(make("span", "hint", "仅私网"));
    else if (Number.isFinite(account.weekly)) row.append(make("span", "hint", "7 天剩 " + percent(account.weekly)));
    else if (Number.isFinite(account.monthly)) row.append(make("span", "hint", "本月剩 " + percent(account.monthly)));
    row.append(sharingControl(source, account));
    return row;
  });
  appendMoreRow(rows, filtered.length, slice.length, view, renderShareAccounts);
  paint($("share-accounts"), rows.length ? rows : [make("p", "empty",
    total ? "没有符合当前筛选的账号。" :
    data.sources.some(s => s.loading) ? "正在读取账号…" : "还没有可以共享的账号，先到「账号池」添加。")],
    accountKeys(slice) + "|" + filtered.length);
}
function renderAccounts(s = null) {
  const list = $(s ? "accounts" : "pool-accounts");
  const allEntries = (s ? [s] : data.sources).flatMap(source => source.accounts.map(account => ({source, account})));
  const scope = s ? "source" : "pool";
  const {filtered, total, view} = filterAccounts(scope, allEntries, {showSource: !s, onUpdate: () => renderAccounts(s)});
  output(s ? "account-count" : "pool-count", total ? (filtered.length < total ? `${filtered.length} / ${total}` : String(total)) : "");
  if (!total) {
    const hint = (s ? s.loading : data.sources.some(item => item.loading)) ? "正在读取账号与额度…" :
      !s ? (managedSources().length ? "还没有账号。点「添加账号」登录第一个。" : "先连接一个可以管理账号的来源。") :
      !s.online ? "重新连接后就能看到额度。" : s.quotaError ? "模型服务在线，额度稍后自动更新。" :
      s.admin ? "没有读到账号。可以在「管理授权」里添加或检查。" : "此来源没有提供账号明细。";
    paint(list, [make("p", "empty", hint)]);
    return;
  }
  const slice = filtered.slice(0, view.limit);
  if (!slice.length) {
    paint(list, [make("p", "empty", "没有符合当前筛选的账号。")]);
    return;
  }
  const windows = [
    ["5 小时", "primary", "resetPrimary"], ["7 天", "weekly", "resetWeekly"], ["月度", "monthly", "resetMonthly"]
  ].filter(([, field]) => slice.some(e => Number.isFinite(e.account[field])));
  const rows = slice.map(({source, account}) => {
    const row = make("div", "account");
    row.dataset.windows = windows.length;
    row.dataset.tone = accountState(source, account)[0];
    const name = accountName(source, account, !s);
    if (account.shared) {
      const shared = make("a", "node-link", "共享中");
      shared.href = "#share";
      shared.title = "其他设备可以使用这个账号";
      name.lastChild.append(shared);
    }
    row.append(name, ...windows.map(([title, field, reset]) => quota(title, account[field], account[reset])));
    const control = make("div", "account-action");
    if (source.manageable && account.id) {
      const paused = account.status === "paused";
      const button = make("button", "quiet" + (paused ? " resume" : ""), paused ? "恢复" : "暂停");
      accountControls.set(button, JSON.stringify([source.id, account.id]));
      button.disabled = mutating;
      label(button, button.textContent + "「" + account.alias + "」");
      button.onclick = () => {
        const target = {id: source.id, account: account.id, action: paused ? "resume" : "pause"};
        if (paused) return action("account", target, "已恢复「" + account.alias + "」");
        pauseTarget = target;
        output("pause-message", "即将暂停「" + source.name + "」上的「" + account.alias + "」。");
        formError(pauseDialog, "");
        pauseDialog.showModal();
      };
      control.append(button);
    }
    row.append(control);
    return row;
  });
  appendMoreRow(rows, filtered.length, slice.length, view, () => renderAccounts(s));
  paint(list, rows, accountKeys(slice) + "|" + filtered.length + "|" + windows.length);
}

function renderModels(s) {
  const list = $("models");
  const names = [...s.models].sort((a, b) => Number(b === data.model) - Number(a === data.model));
  output("model-count", names.length || "");
  visible("expand", names.length > 6);
  $("expand").setAttribute("aria-expanded", String(allModels));
  output("expand", allModels ? "收起" : "展开全部");
  if (!names.length) {
    paint(list, [make("p", "hint", s.loading ? "正在获取模型列表…" : s.online ? "还没有模型列表" : "来源离线，读不到模型列表")]);
    return;
  }
  paint(list, names.slice(0, allModels ? names.length : 6).map(name => {
    const item = make("span", "model", name);
    if (name === data.model) {
      item.prepend(icon("check"));
      item.title = "本机配置的默认模型";
    }
    return item;
  }));
}
$("expand").onclick = () => {
  allModels = !allModels;
  renderModels(focused);
};

function renderSource(s) {
  const selected = s.id === currentSource();
  const fixedSource = selected && !data.pool?.enabled;
  output("source-name", s.name);
  $("source-name").title = s.name;
  visible("select", !fixedSource);
  $("select").disabled = !s.online || accountsPaused(s) || mutating;
  visible("default-label", fixedSource);
  visible("manage-routes", !!s.routes?.length);
  visible("pair-host", !!s.host && !s.execution && s.id !== "mac-legacy");
  $("pair-host").disabled = mutating || !s.sshOnline;
  $("manage-routes").disabled = mutating;
  visible("reconnect", !s.needsAccount && !s.loading && (!s.online || !!s.error || (s.host && !s.manageable && !s.quotaError)));
  $("reconnect").disabled = mutating;
  $("pair-host").title = s.sshOnline ? "接入后可以在工作台里浏览这台主机的文件、运行命令" : "SSH 连上后才能接入";
  const state = make("b", s.loading || s.needsAccount ? "caution" : s.online ? "online" : "offline");
  state.append(make("span", "dot"), sourceState(s));
  paint($("source-meta"), [state, ...[
    s.online && s.via, Number.isFinite(s.latency) && "响应 " + s.latency + " ms", selected && !fixedSource && "自动优选中"
  ].filter(Boolean).map(value => make("span", "", value))]);
  visible("source-error", !!(s.error || s.quotaError));
  output("source-message", s.error || (s.quotaError ? "模型服务在线，额度稍后自动更新。" : ""));
  output("scope-hint", accountsPaused(s) ? "这里的账号都已暂停。先恢复账号，或换一个来源。" :
    fixedSource ? "新对话都从这里走。项目在哪台机器上执行，仍由你选择。" :
    "新对话都从这里走。已有对话若因此换来源，可能中断");
  visible("admin", localLink("admin", s.admin));
  renderAccounts(s);
  renderModels(s);
  const rows = [address("专用地址", origin + "/n/" + encodeURIComponent(s.id) + "/v1")];
  if (s.host) rows.push(address("SSH 别名", s.host));
  if (s.publicUrl) rows.push(address("共享地址", s.publicUrl));
  paint($("fixed"), rows);
  visible("remove", !s.local && !(s.id === data.pool?.home && s.publicUrl));
  $("remove").disabled = s.id === data.selected || s.shared || mutating;
  $("remove").title = s.shared ? "请先在「共享与设备」关闭它的账号" : s.id === data.selected ? "请先固定使用其他来源" : "只移除连接，不删除远端数据";
}

const routesDialog = $("routes-dialog");
const routePreference = $("route-preference");
const routeInput = $("route-input");
const routeKind = $("route-kind");
const routeJump = $("route-jump");
const routeKinds = {
  lan:"IP 直连", dns:"域名直连", ipv6:"IPv6 直连", private:"虚拟局域网",
  jump:"SSH 跳板", cloudflare:"Cloudflare Access", mesh:"配对私网", relay:"加密中继", ssh:"SSH 别名"
};
const routeInputs = {
  direct:["示例 192.0.2.20 或 example.org:2222", "填目标主机的地址。端口可省略，IPv6 带端口时写成 [地址]:端口。"],
  private:["私网 IP 或节点域名", "同一私网可填 IP 或节点域名。跨 Tailscale 网络时，先单独共享这台设备，再填接收端看到的完整 .ts.net 域名。"],
  jump:["从跳板能访问的目标 IP 或域名", "选择本机已配置的跳板，再填目标主机的内网地址和可选端口。"],
  cloudflare:["ssh.example.org", "填受 Access 保护的 SSH 域名。先在本机用 cloudflared access login 登录该域名。"]
};
let routeSession;

// Suggestions only fill a field. The user still confirms the destination.
function knownAddresses(id, values, choose) {
  $(id).replaceChildren(...[...new Set(values)].map(value => {
    const button = make("button", "quiet", value);
    button.type = "button";
    button.onclick = () => choose(value);
    return button;
  }));
}
function routeTargets() {
  const jump = routeKind.value === "jump";
  const targets = new Set(), present = new Set();
  // SSH aliases and managed tunnels are not destination addresses. Only
  // reuse a target across direct and jump routes pinned to this one host.
  if (routeKind.value !== "cloudflare" && (!jump || routeJump.value)) {
    for (const {kind, id} of routeSession.routes) {
      if (!["lan", "dns", "ipv6", "private", "jump"].includes(kind)) continue;
      const target = id.split("|").at(-1);
      targets.add(target);
      if (jump ? id.startsWith("@jump|" + routeJump.value + "|") : kind !== "jump") present.add(target);
    }
  }
  knownAddresses("route-addresses", [...targets].filter(value => !present.has(value)), value => {
    routeInput.value = value;
    routeInput.focus();
  });
}
routeJump.onchange = routeTargets;

async function prepareRouteInput() {
  const view = routeSession;
  const kind = routeKind.value;
  const jump = kind === "jump";
  formError(routesDialog, "");
  output("route-feedback", "");
  routeInput.value = "";
  routeInput.placeholder = routeInputs[kind][0];
  output("route-add-hint", routeInputs[kind][1]);
  visible("route-jump-field", jump);
  routeJump.disabled = !jump;
  $("route-add").disabled = jump;
  if (!jump) return routeTargets();
  routeJump.replaceChildren(new Option("读取 SSH 主机…", ""));
  routeTargets();
  try {
    const {hosts} = await request("hosts");
    if (view !== routeSession || routeKind.value !== "jump") return;
    const choices = hosts.filter(name => name.toLowerCase() !== view.host.toLowerCase());
    if (!choices.length) {
      routeJump.replaceChildren(new Option("未找到跳板主机", ""));
      output("route-add-hint", "先在本机 ~/.ssh/config 添加并验证跳板主机，再打开这里。");
      return;
    }
    routeJump.replaceChildren(...choices.map(name => new Option(name, name)));
    routeTargets();
    $("route-add").disabled = mutating;
  } catch (error) {
    if (view === routeSession && routeKind.value === "jump") {
      routeJump.replaceChildren(new Option("无法读取 SSH 配置", ""));
      formError(routesDialog, error.message);
    }
  }
}
routeKind.onchange = prepareRouteInput;

function showRouteResult(row, result) {
  const status = row.querySelector(".route-result");
  status.textContent = result?.text || "";
  status.className = "route-result " + (result?.tone || "");
  const check = row.querySelector(".route-test");
  check.disabled = !!result?.pending;
  check.textContent = result?.pending ? "测试中…" : result ? "重测" : "测试";
}

async function testRoute(view, route) {
  const update = result => {
    if (view !== routeSession || !view.rows.has(route.id)) return;
    view.results.set(route.id, result);
    showRouteResult(view.rows.get(route.id), result);
  };
  update({pending:true});
  try {
    const {latency} = await request("routes", {id:view.id, op:"test", target:route.id}, false, AbortSignal.timeout(42000));
    update({tone:"success", text:"正常 · " + latency + " ms"});
  } catch (error) {
    update({tone:"failure", text:error.message});
  }
}

function drawRoutes(view) {
  const options = view.routes.map(r => new Option(r.label, r.id, false, r.preferred));
  routePreference.replaceChildren(new Option("自动选择", ""), ...options);
  view.rows.clear();
  for (const route of view.routes) {
    const row = make("div", "route-row");
    row.setAttribute("role", "listitem");
    const identity = make("div", "route-identity");
    const title = make("span", "", route.label);
    const kind = routeKinds[route.kind];
    identity.append(title);
    if (kind && kind !== route.label) identity.append(make("small", "", kind));
    if (route.current) {
      const active = make("span", "current", "使用中");
      active.prepend(make("span", "dot"));
      identity.append(active);
    }
    const result = make("span", "route-result");
    result.setAttribute("role", "status");
    const check = make("button", "text-link route-test", "测试");
    label(check, "测试线路 " + route.label);
    check.onclick = () => testRoute(view, route);
    row.append(identity, result, check);
    if (route.removable) {
      const remove = draw(make("button", "icon-btn route-remove"), "close");
      label(remove, "移除线路 " + route.label);
      remove.onclick = () => {
        if (window.confirm("移除「" + route.label + "」？下次连接时将不再尝试此地址。"))
          changeRoute("remove", route.id);
      };
      row.append(remove);
    }
    showRouteResult(row, view.results.get(route.id));
    view.rows.set(route.id, row);
  }
  $("route-list").replaceChildren(...view.rows.values());
}

async function changeRoute(op, target, params = {}) {
  if (mutating) return;
  const view = routeSession;
  const removingCurrent = op === "remove" && view.routes.some(r => r.id === target && r.current);
  const controls = routesDialog.querySelectorAll("button:not(.route-test),input,select");
  mutating = true;
  controls.forEach(button => button.disabled = true);
  output("route-feedback", "");
  formError(routesDialog, "");
  try {
    const {routes} = await request("routes", {id:view.id, op, target, ...params});
    const added = op === "add" && routes.find(route => !view.rows.has(route.id));
    view.routes = routes;
    if (op === "remove") view.results.delete(target);
    if (op === "add") routeInput.value = "";
    drawRoutes(view);
    routeTargets();
    if (added) testRoute(view, added);
    output("route-feedback", op === "add" ? "线路已保存，测试结果显示在上方。" :
      removingCurrent ? "当前连接仍在使用，断开后不再使用这条线路。" :
      op === "remove" ? "已移除线路。" : target ? "已更新首选线路。" : "已恢复自动选择。");
  } catch (error) {
    routePreference.value = view.routes.find(r => r.preferred)?.id || "";
    formError(routesDialog, error.message);
  } finally {
    controls.forEach(button => button.disabled = false);
    mutating = false;
    routeJump.disabled = routeKind.value !== "jump";
    $("route-add").disabled = !routeJump.disabled && !routeJump.value;
    if (op === "add") routeInput.focus();
    else routePreference.focus();
  }
}
$("manage-routes").onclick = () => {
  routeSession = {id:focused.id, host:focused.host, routes:focused.routes, results:new Map(), rows:new Map()};
  output("route-host", focused.name);
  visible("route-public", !!focused.publicUrl);
  $("route-options").open = false;
  routeKind.value = "direct";
  prepareRouteInput();
  drawRoutes(routeSession);
  routesDialog.showModal();
};
routesDialog.onclose = () => { routeSession = null; refresh(); };
routePreference.onchange = () => changeRoute("prefer", routePreference.value);
$("route-form").onsubmit = event => {
  event.preventDefault();
  const target = routeInput.value.trim();
  if (!target) return formError(routesDialog, "请输入地址。");
  const kind = routeKind.value;
  const params = {kind};
  if (kind === "jump") params.jump = routeJump.value;
  changeRoute("add", target, params);
};

const issueForm = $("issue-form");
const deviceName = $("key-name");
const resultDialog = $("issued-dialog");
const revokeDialog = $("revoke-dialog");
let pendingRevoke;
let issued = null;
let showAllKeys = false;

function issuingSource() {
  const choices = data.sources.filter(s => s.issuable);
  return choices.find(s => s.id === data.pool?.home) || choices[0];
}
function quotaPending() {
  return publicSources().some(s => s.online && s.quotaError && s.shared);
}
function modelChoices(select, models, preferred) {
  const ids = new Set(models.filter(id => id !== "gpt-reserve" && id !== "codex-auto-review"));
  if (!ids.size && preferred) ids.add(preferred);
  const ordered = [...ids].sort((a, b) => Number(b === preferred) - Number(a === preferred));
  renderChoices(select, ordered.map(id => {
    const title = id.replace(/^gpt-/i, "GPT-").replace(/-(astra|sol|terra|luna|codex|mini|pro|nano)(?=-|$)/gi,
      (_, part) => " " + part[0].toUpperCase() + part.slice(1));
    const option = choice(title, id);
    option.title = id;
    return option;
  }));
}
function sharedModels() {
  const nodes = publicSources().filter(s => s.online && s.shared && s.models.length);
  // A key can move between nodes, so only offer models every shared node lists.
  return (nodes[0]?.models || []).filter(id => nodes.every(s => s.models.includes(id)));
}
const serviceTier = id => $(id).getAttribute("aria-pressed") === "true" ? "fast" : "default";
function updateFast(id, nodes, model) {
  const button = $(id);
  const supported = nodes.length > 0 && nodes.every(s => s.fastModels?.includes(model));
  if (!supported) button.setAttribute("aria-pressed", "false");
  button.disabled = !supported || mutating;
  label(button, supported ? "Fast 加速，可能消耗更多额度" : "当前模型或来源未提供 Fast 加速");
}
function defaultCandidates() {
  if (!currentSource()) return [];
  return data.sources.filter(s => s.online && !noEligibleAccounts(s) && (data.pool?.enabled ?
    s.manageable || s.shared || s.quotaError : s.id === data.selected));
}
function updateIssueSpeed() {
  updateFast("issue-fast", publicSources().filter(s => s.shared && s.online), $("issue-model").value);
}
function updateCcSpeed() {
  // import-cc validates the inventory of the source that serves this model.
  const model = $("cc-model").value;
  updateFast("cc-fast", defaultCandidates().filter(s => s.models.includes(model)), model);
}
for (const toggle of document.querySelectorAll(".fast")) {
  toggle.onclick = () => {
    const fast = serviceTier(toggle.id) !== "fast";
    toggle.setAttribute("aria-pressed", String(fast));
    if (fast) notify("已开启 Fast，额度会用得更快");
    if (toggle.id === "launch-fast") updateLaunch();
    if (toggle.id === "cc-fast") visible("copy-local-cc", false);
  };
}
$("issue-model").onchange = updateIssueSpeed;
function renderIssuers() {
  const available = sharedCount() > 0;
  const checking = !available && publicSources().some(s => s.loading && s.shared);
  const awaiting = !available && quotaPending();
  const offline = !awaiting && !available && publicSources().some(s => s.accounts.some(a => a.shared && (a.status === "offline" || !s.online)));
  const shared = available || offline || checking || awaiting;
  const ready = shared && !!issuingSource() && !checking && (!data.sources.some(s => s.privateOnly) || sharedModels().length > 0);
  visible("issue-fields", shared);
  deviceName.disabled = mutating;
  modelChoices($("issue-model"), sharedModels(), data.model);
  $("issue-model").disabled = mutating || checking;
  visible("issue-fast", shared);
  updateIssueSpeed();
  $("issue").disabled = mutating || !ready;
  visible("issue", shared);
  if (!mutating) output("issue-label", "添加设备");
  output("issue-help", checking ? "正在检测共享账号…" : shared && !ready ? "共享服务没连上，暂时不能添加设备" :
    awaiting ? "模型在线，共享账号的额度稍后自动更新。" :
    offline ? "共享来源未连接。可以先添加，等它恢复并同步后生效。" :
    available ? "添加后用一次性链接导入 CC Switch。" :
    publicSources().some(s => s.shared) ? "共享的账号暂时用不了，看看下方的剩余额度或状态。" :
    "先在下方「允许使用的账号」打开至少一个。");
}

const shortDate = timestamp => new Date(timestamp).toLocaleString("zh-CN", {
  year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false
});
function renderKeys() {
  const entries = data.sources.flatMap(s => (s.keys || []).map(key => ({s, key})));
  entries.sort((a, b) => Number(b.key.active) - Number(a.key.active) || new Date(b.key.createdAt) - new Date(a.key.createdAt));
  output("key-count", entries.length || "");
  visible("more-keys", entries.length > 5);
  $("more-keys").setAttribute("aria-expanded", String(showAllKeys));
  output("more-keys", showAllKeys ? "收起" : "展开全部");
  const list = $("keys");
  if (!entries.length) {
    paint(list, [make("p", "empty", "还没有设备。添加后在这里单独管理和撤销。")]);
    return;
  }
  paint(list, entries.slice(0, showAllKeys ? entries.length : 5).map(({s, key}) => {
    // The row opens the device. Updating and revoking live there, once.
    const row = make(key.active ? "button" : "div", "issued-row");
    const waiting = key.active && key.ready === false;
    const state = !key.active ? (key.pending ? "撤销待同步" : "已停用") : waiting ? "等待共享账号上线" :
      key.lastUsedAt ? "上次使用 " + clockText(key.lastUsedAt) : "尚未使用";
    row.append(make("b", "", key.name), make("small", waiting ? "warning-text" : "", state));
    if (key.active) {
      row.type = "button";
      row.setAttribute("aria-haspopup", "dialog");
      row.setAttribute("aria-label", "管理「" + key.name + "」，" + state);
      row.onclick = () => showConnection(s, key);
      row.append(icon("right"));
    }
    return row;
  }), JSON.stringify(entries.map(({s, key}) => [s.id, s.publicUrl, key.id, key.serviceTier])));
}
$("more-keys").onclick = () => {
  showAllKeys = !showAllKeys;
  renderKeys();
};
$("revoke-form").onsubmit = event => {
  event.preventDefault();
  action("revoke", pendingRevoke, "已撤销设备密钥", revokeDialog);
};

function downloadZip(blob, name) {
  const url = URL.createObjectURL(blob);
  const download = make("a");
  download.href = url;
  download.download = name;
  download.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

const connectionDialog = $("connection-dialog");
function showConnection(source, key) {
  output("connection-title", key.name);
  output("connection-device", [key.createdAt && "创建于 " + shortDate(key.createdAt),
    key.lastUsedAt ? "上次使用 " + shortDate(key.lastUsedAt) : "尚未使用"].filter(Boolean).join(" · "));
  $("revoke-device").onclick = () => {
    pendingRevoke = {id: source.id, keyId: key.id};
    output("revoke-message", "确认撤销「" + key.name + "」？使用它的设备将无法再发起请求。");
    formError(revokeDialog, "");
    connectionDialog.close();
    revokeDialog.showModal();
  };
  // Without a public address there is nothing to update, but revoking still works.
  visible("connection-update", !!source.publicUrl);
  if (!source.publicUrl) return connectionDialog.showModal();
  const origin = new URL(source.publicUrl).origin;
  const base = origin + (key.serviceTier === "fast" ? "/fast" : "") + "/backend-api/codex";
  const fields = ['base_url = "' + base + '"', 'model_catalog_url = "' + origin + '/backend-api/codex/models"',
    "supports_websockets = true"].join("\n");
  output("connection-fields", fields);
  output("connection-feedback", "");
  connectionDialog.querySelector("details").open = false;
  $("copy-update").onclick = async () => {
    try {
      await navigator.clipboard.writeText(fields);
      output("connection-feedback", "连接设置已复制，不含密钥。");
    } catch { output("connection-feedback", "复制失败，请选中上方设置手动复制。"); }
  };
  $("download-update").onclick = async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      downloadZip(await request("connection-update", {id: key.id}), "Mio-更新连接.zip");
      if (connectionDialog.open) output("connection-feedback", "已请求下载，请在原设备上打开。");
    } catch (error) { output("connection-feedback", error.message); }
    finally { button.disabled = false; }
  };
  connectionDialog.showModal();
}

function importHint(mode) {
  return {
    existing: "此配置已就绪，在 CC Switch 的 Codex 页启用即可。",
    updated: "已更新连接。请在 CC Switch 重新应用原供应商。",
    registered: "已添加 Mio。请在 CC Switch 的 Codex 页启用它。",
    preview: "请在 CC Switch 中确认导入。旧版可复制完整配置。"
  }[mode];
}

function issuedFeedback(message, error = false) {
  $("issued-feedback").classList.toggle("danger", error);
  output("issued-feedback", message);
}
async function copyIssued(value, label, help = "") {
  try {
    await navigator.clipboard.writeText(value);
    if (resultDialog.open) issuedFeedback(label + "已复制" + help);
  } catch {
    if (resultDialog.open) issuedFeedback("复制失败，请允许浏览器使用剪贴板后重试。", true);
  }
}
$("copy-issued").onclick = () => copyIssued(issued.key, "密钥");
function currentCcProfile() {
  const selected = $("issued-model").value;
  return selected === issued.model ? issued : issued.ccLinks.find(link => link.model === selected);
}
$("copy-invite").onclick = async event => {
  const button = event.currentTarget;
  const {id, key} = issued;
  button.disabled = true;
  try {
    await request("copy-invite", {id, key, model: $("issued-model").value});
    if (issued?.id === id) issuedFeedback("已复制。在接收设备上打开，10 分钟内有效。");
  } catch (error) {
    if (issued?.id === id) issuedFeedback(error.message, true);
  } finally { button.disabled = false; }
};
$("copy-cc-link").onclick = () => copyIssued(currentCcProfile().ccLink, "原生链接",
  "，其中含有设备密钥，请勿公开。");
$("copy-cc-config").onclick = () => copyIssued(currentCcProfile().ccConfig, "Codex 配置",
  "。在 CC Switch 中编辑 Mio 的 Codex 配置，粘贴后保存。");
$("import-device-cc").onclick = async event => {
  const button = event.currentTarget;
  const {id, key} = issued;
  button.disabled = true;
  try {
    const {mode} = await request("import-device-cc", {id, key, model: $("issued-model").value});
    if (issued?.id === id) issuedFeedback(importHint(mode));
  } catch (error) {
    if (issued?.id === id) issuedFeedback(error.message, true);
  } finally { button.disabled = false; }
};
$("download-device").onclick = async event => {
  const button = event.currentTarget;
  const {id, key} = issued;
  button.disabled = true;
  issuedFeedback("正在打包…");
  try {
    const blob = await request("device-package", {id, key, model: $("issued-model").value});
    downloadZip(blob, "Mio-专属接入.zip");
    if (issued?.id === id) issuedFeedback("已请求下载。解压后打开对应系统的启动器即可。");
  } catch (error) {
    if (issued?.id === id) issuedFeedback(error.message, true);
  } finally { button.disabled = false; }
};
$("issued-model").onchange = () => {
  visible("copy-cc-config", !!currentCcProfile().ccConfig);
  issuedFeedback("");
};
$("copy-config").onclick = () => copyIssued([
  "OPENAI_BASE_URL=" + issued.baseUrl,
  "OPENAI_API_KEY=" + issued.key,
  "CODEX_BASE_URL=" + issued.codexUrl,
  "MODEL=" + $("issued-model").value,
  ...(issued.serviceTier === "fast" ? ["SERVICE_TIER=fast"] : []),
  "WIRE_API=responses"
].join("\n"), "整套配置");

let syncTimer, syncProbe;
function pauseIssueTracking() {
  clearTimeout(syncTimer);
  syncProbe?.abort();
  syncProbe = null;
}
async function trackIssue() {
  pauseIssueTracking();
  if (document.hidden || !issued?.pending || !resultDialog.open) return;
  syncProbe = new AbortController();
  const {signal} = syncProbe;
  try {
    const state = await request("device-ready?id=" + encodeURIComponent(issued.id), null, false, signal);
    if (signal.aborted) return;
    if (!state.pending) {
      issued.pending = false;
      visible("issued-pending", false);
      if (!$("issued-feedback").textContent) issuedFeedback("已同步共享权限");
      refresh();
      return;
    }
  } catch {
    if (signal.aborted) return;
    issuedFeedback("不确定是否同步成功，先保存配置");
  }
  syncTimer = setTimeout(trackIssue, 2500);
}
function clearIssued() {
  pauseIssueTracking();
  issued = null;
  output("issued-name", "");
  $("issued-urls").replaceChildren();
  issuedFeedback("");
}
resultDialog.onclose = clearIssued;
issueForm.onsubmit = async event => {
  event.preventDefault();
  const source = issuingSource();
  if (!source || $("issue").disabled || mutating || issued) return;
  const params = {id: source.id, model: $("issue-model").value, serviceTier: serviceTier("issue-fast")};
  const name = deviceName.value.trim();
  if (name) params.name = name;
  mutating = true;
  formError(issueForm, "");
  renderIssuers();
  output("issue-label", "添加中…");
  try {
    const result = await request("issue", params);
    if (!result.key || !result.ccLink || !result.baseUrl || !result.codexUrl || !result.model) {
      throw new Error("配置不完整，先看看设备是否已经添加");
    }
    issued = result;
    visible("issued-pending", !!result.pending);
    if (result.pending && !document.hidden) syncTimer = setTimeout(trackIssue, 1200);
    output("issued-name", result.name + (result.serviceTier === "fast" ? " · 已请求 Fast" : " · 标准速度"));
    const models = [result.model, ...(result.ccLinks || []).map(item => item.model)];
    modelChoices($("issued-model"), models, result.model);
    $("issued-model").value = result.model;
    visible("copy-cc-config", !!result.ccConfig);
    $("issued-urls").replaceChildren(
      address("Base URL", result.baseUrl),
      address("Codex 地址", result.serviceTier === "fast" ?
        new URL(result.codexUrl).origin + "/fast/backend-api/codex" : result.codexUrl)
    );
    deviceName.value = "";
    $("issued-more").open = false;
    $("issue-fast").setAttribute("aria-pressed", "false");
    resultDialog.showModal();
  } catch (error) {
    clearIssued();
    formError(issueForm, error.message);
  } finally {
    mutating = false;
    renderIssuers();
    refresh();
  }
};

const projectSelect = $("launch-project");
const sourceSelect = $("launch-source");
const cwdField = $("launch-cwd");
let lastDirectory = "", launching = false;
let lastLaunchSource = "", addedSource = "";
const ADD_SOURCE = "__add_source__";
const directories = new Map();
function choice(title, value, symbol, note) {
  const item = new Option(title, value);
  if (symbol) item.prepend(icon(symbol));
  if (note) item.dataset.note = note;
  return item;
}
function renderChoices(select, options) {
  const old = select.value;
  const signature = options.map(o => o.value + "/" + o.text + "/" + (o.dataset.note || "")).join("|");
  if (signature === select.dataset.signature) return;
  select.dataset.signature = signature;
  select.replaceChildren(...options);
  if (options.some(o => o.value === old)) select.value = old;
}
function launcherFields() {
  return {project: projectSelect.value, source: sourceSelect.value, directory: cwdField.value.trim(),
    serviceTier: serviceTier("launch-fast")};
}
function updateLaunch() {
  const both = projectSelect.value.startsWith("both:");
  const host = data.sources.find(s => s.id === projectSelect.value.replace(/^both:/, ""));
  if (!host) return;
  const local = host.local || both;
  const scope = local ? "mac" : host.id;
  if (lastDirectory && lastDirectory !== scope) {
    directories.set(lastDirectory, cwdField.value);
    cwdField.value = directories.get(scope) || "";
  }
  lastDirectory = scope;
  const {source, directory} = launcherFields();
  lastLaunchSource = source;
  const provider = data.sources.find(s => s.id === (source || currentSource()));
  updateFast("launch-fast", source ? (provider.online && !noEligibleAccounts(provider) ? [provider] : []) : defaultCandidates(), data.model);
  const args = ["mio", "codex"];
  if (!host.local) args.push(both ? "--both" : "--host", host.id);
  if (source) args.push("--source", source);
  if (serviceTier("launch-fast") === "fast") args.push("-c", "'service_tier=\"fast\"'");
  if (directory) args.push("-C", "'" + directory.replaceAll("'", "'\\''") + "'");
  const terminal = address("终端命令", args.join(" "));
  terminal.firstChild.replaceChildren(icon("terminal"));
  paint($("terminal-row"), [terminal]);
  visible("pick-directory", local);
  cwdField.placeholder = local ? "默认用户目录" : "例如 /home/me/projects";
  const run = both ? "Mac 执行，可连接 " + host.name : host.name + " 执行";
  const off = !host.local && host.executionOnline === false;
  const pending = provider?.loading || (!provider && data.sources.some(s => s.loading));
  const paused = provider && accountsPaused(provider);
  const unavailable = provider?.online && noEligibleAccounts(provider);
  const policy = source ? "本次终端固定使用「" + provider.name + "」，不改变默认来源。" :
    data.pool?.enabled ? "当前优选「" + provider?.name + "」，请求时按剩余额度自动选择。" :
    "使用固定来源「" + provider?.name + "」。";
  output("launch-explain", pending ? (provider?.slow ? "连接较慢，仍在检测模型服务。" : "正在检测模型服务…") :
    off ? "项目主机正在重连。连接恢复后即可启动。" :
    paused ? "「" + provider.name + "」的账号已暂停，请切换来源或到「账号池」恢复。" :
    !provider?.online || unavailable ? recovery(provider ? [provider] : data.sources) : run + "。" + policy);
  $("launch-explain").classList.toggle("warning-text", off || !provider?.online || unavailable);
  $("launch-terminal").disabled = launching || off || !provider?.online || paused || unavailable;
}
function renderLauncher() {
  const hosts = data.sources.filter(s => s.execution || s.local);
  renderChoices(projectSelect, [
    ...hosts.map(s => choice(s.name, s.id, sourceIcon(s), s.local ? "在本机改文件、运行命令" :
      s.executionOnline ? "在远程主机改文件、运行命令" : "项目主机正在重连")),
    ...hosts.filter(s => !s.local).map(s => choice("Mac + " + s.name.split(" · ")[0], "both:" + s.id,
      "route", "本机执行，需要时通过 SSH 操作远端"))
  ]);
  const current = data.sources.find(s => s.id === currentSource());
  renderChoices(sourceSelect, [
    choice("跟随默认", "", "users", current ? (data.pool.enabled ? "当前优选 · " : "已固定 · ") + current.name : "暂无可用来源"),
    ...data.sources.map(s => choice(s.name, s.id, sourceIcon(s), accountsPaused(s) ? "账号已暂停" : s.online ?
      "本次固定 · " + (s.local ? "本机账号" : s.host ? "SSH 主机" : "HTTPS 网关") : sourceState(s))),
    choice("添加模型来源", ADD_SOURCE, "plus", "接入 HTTPS 网关或 SSH 主机")
  ]);
  if (addedSource && data.sources.some(s => s.id === addedSource)) {
    sourceSelect.value = addedSource;
    addedSource = "";
  }
  updateLaunch();
}
projectSelect.onchange = sourceSelect.onchange = cwdField.oninput = () => {
  formError($("launch-form"), "");
  if (sourceSelect.value === ADD_SOURCE) {
    sourceSelect.value = lastLaunchSource;
    openAddSource("public", true);
    return;
  }
  updateLaunch();
};
$("pick-directory").onclick = async () => {
  $("pick-directory").disabled = true;
  try {
    const {directory} = await request("pick-directory", {});
    if (directory && lastDirectory === "mac") {
      cwdField.value = directory;
      updateLaunch();
    }
  } catch (error) {formError($("launch-form"), error.message);}
  finally {$("pick-directory").disabled = false;}
};
$("launch-form").onsubmit = async event => {
  event.preventDefault();
  if ($("launch-terminal").disabled) return;
  formError($("launch-form"), "");
  launching = $("launch-terminal").disabled = true;
  try {
    await request("launch-terminal", launcherFields());
    sourceSelect.value = "";
    $("launch-fast").setAttribute("aria-pressed", "false");
    notify("已请求在终端中打开 Codex");
  } catch (error) { formError($("launch-form"), error.message); }
  finally { launching = false; updateLaunch(); }
};
$("open-cc").onclick = async () => {
  try { await request("open-cc", {}); }
  catch (error) { notify(error.message); }
};
let localModelConfig = "", importingCc = false;
$("copy-local-cc").onclick = async () => {
  try {
    await navigator.clipboard.writeText(localModelConfig);
    notify("已复制模型配置。在 CC Switch 中编辑 Mio 的 Codex 配置，粘贴后保存。");
  } catch { notify("复制失败，请允许浏览器使用剪贴板后重试。"); }
};
$("cc-model").onchange = () => {
  visible("copy-local-cc", false);
  updateCcSpeed();
};
$("import-cc").onclick = async event => {
  const button = event.currentTarget;
  importingCc = button.disabled = true;
  try {
    const model = $("cc-model").value, tier = serviceTier("cc-fast");
    const {ccConfig, mode} = await request("import-cc", {model, serviceTier: tier});
    localModelConfig = ccConfig;
    visible("copy-local-cc", mode === "preview" && !!ccConfig && model === $("cc-model").value && tier === serviceTier("cc-fast"));
    notify(importHint(mode));
    refresh();
  } catch (error) { notify(error.message); }
  finally { importingCc = false; button.disabled = !$("cc-model").value; }
};

function renderPublicApi() {
  const addressRow = $("public-address");
  const url = publicSources().find(s => s.id === data.pool?.home)?.publicUrl;
  visible("public-address", !!url);
  if (url) paint(addressRow, [address("共享地址", url)]);
  const count = sharedCount();
  const configured = publicSources().some(s => s.accounts.some(a => a.shared));
  const badge = $("share-availability");
  badge.className = "status " + (count ? "online" : configured || quotaPending() ? "caution" : "");
  badge.replaceChildren(make("span", "dot"), count ? count + " 个账号可供使用" : publicSources().some(s => s.loading && s.shared) ? "同步中" : quotaPending() ? "额度待刷新" : configured ? "共享账号暂不可用" : "未共享");
}

const viewHost = $("view-host"), viewToggle = $("view-toggle");
let changingView = false;
function renderStudioView() {
  const current = data.studioView;
  const hosts = data.sources.filter(s => s.host && s.execution && s.sshOnline && s.executionOnline);
  renderChoices(viewHost, hosts.map(s => choice(s.name, s.id, "server")));
  const ready = !!data.studio && hosts.length > 0;
  const source = data.sources.find(s => s.id === current?.id);
  // An open connection never hides behind a closed summary.
  if (current && !$("view-target").dataset.value) $("view-block").open = true;
  output("view-status", current ? (source?.name || "") + " · 已开启" : "");
  $("view-status").classList.toggle("ready", !!current);
  output("view-guide", current || ready ?
    "任何能登录这个工作站账号的人都能操作本机工作台，包括查看对话、修改文件和运行命令。仅限受信任的个人设备。关闭或 SSH 断开后需手动重开。" :
    "需要一台已接入工作台并在线的 SSH 工作站做中转。只给设备密钥不会开放你的对话。");
  visible("view-controls", !!current || ready);
  visible("view-host", !current);
  viewHost.disabled = changingView;
  viewToggle.disabled = changingView;
  viewToggle.classList.toggle("danger", !!current);
  viewToggle.textContent = changingView ? "处理中…" : current ? "关闭临时连接" : "开启临时连接";
  visible("view-instructions", !!current);
  if (current) output("view-instructions", "在另一台电脑打开接入包里的「连接工作台」，粘贴上方地址。首次连接会显示 SSH 主机指纹，对上了再继续");
  const target = $("view-target");
  if (target.dataset.value !== (current?.target || "")) {
    target.dataset.value = current?.target || "";
    target.replaceChildren(...(current ? [address("SSH 地址", current.target)] : []));
  }
}
viewToggle.onclick = async () => {
  if (changingView) return;
  const enabled = !data.studioView;
  const id = enabled ? viewHost.value : data.studioView.id;
  const source = data.sources.find(s => s.id === id);
  if (enabled && (!source || !window.confirm("允许能登录「" + source.name +
    "」该 SSH 账号的人查看所有对话、改文件和执行命令？只在你独占的工作站账号上开启。"))) return;
  changingView = true;
  formError($("studio-view"), "");
  renderStudioView();
  try {
    const result = await request("studio-view", {id, enabled});
    data.studioView = result.studioView;
    notify(enabled ? "已开启临时连接" : "已切断临时连接");
  } catch (error) {
    formError($("studio-view"), error.message);
  } finally {
    changingView = false;
    renderStudioView();
    refresh();
  }
};

function renderShare() {
  renderPublicApi();
  renderShareAccounts();
  renderIssuers();
  renderKeys();
  renderStudioView();
}

function renderClients() {
  const source = data.sources.find(s => s.id === currentSource());
  const mode = data.pool?.enabled ? "自动优选" : "固定";
  const sourceLabel = mode + " · " + (source ? source.name : data.sources.some(s => s.loading) ? "检测中" : "暂无可用来源");
  paint($("default-source"), [make("span", "", sourceLabel), icon("right")]);
  $("default-source").title = sourceLabel;
  renderLauncher();
  // Automatic routing can reach every listed model, not only the first source's.
  const models = [...new Set(defaultCandidates().flatMap(s => s.models))];
  const picker = $("cc-model");
  const previous = picker.value, tier = serviceTier("cc-fast");
  modelChoices(picker, models, models.includes(data.model) ? data.model : "");
  picker.disabled = !picker.value;
  $("import-cc").disabled = importingCc || !picker.value;
  updateCcSpeed();
  if (picker.value !== previous || serviceTier("cc-fast") !== tier) visible("copy-local-cc", false);
  visible("open-cc", ["ready","active"].includes(data.cc));
  paint($("endpoints"), [
    address("通用 API", origin + "/v1"),
    address("Codex 地址", origin + "/backend-api/codex"),
    address("默认模型", data.model),
    address("本机密钥", null, true)
  ]);
  const [state, hint] = {
    ready: ["已导入", "在 Codex 页启用 Mio。"],
    active: ["已启用", "使用 WebSocket 直连时，请关闭 CC Switch 的 Codex 代理接管。"],
    none: ["", ""]
  }[data.cc] || ["", ""];
  output("import-cc", state ? "重新导入" : "导入 CC Switch");
  $("cc-status").classList.toggle("ready", ["ready", "active"].includes(data.cc));
  output("cc-status", state);
  output("cc-help", !picker.value ? "当前来源没有可导入的模型" :
    hint || "选择默认模型，导入后在 CC Switch 的 Codex 页确认启用。");
}

const routing = $("routing"), localRouting = $("local-routing");
const strategyNames = {
  capacity_weighted: "按容量均衡", usage_weighted: "按用量均衡", relative_availability: "按可用余量",
  round_robin: "轮流使用", sequential_drain: "自定义顺序", reset_drain: "重置较早优先",
  fill_first: "优先用满", single_account: "固定账号"
};
function renderLocalRouting() {
  const mac = data.sources.find(s => s.local);
  const policy = mac?.localRouting;
  $("local-policy").hidden = !policy;
  const note = mac?.localRoutingError || (policy?.mode === "drain" ?
    "本机账号可用时继续使用，受限时改用下一个。绑定原账号的请求仍需等待恢复。" :
    mac?.accounts.length === 1 ? "再加一个本机账号，额度用完时可以自动换过去" : "");
  output("local-policy-hint", note);
  $("local-policy-hint").hidden = !note;
  if (!policy) return;
  renderChoices(localRouting, [
    choice(strategyNames[policy.originalStrategy] || policy.originalStrategy, "original"),
    choice("用尽再换", "drain")
  ]);
  localRouting.value = policy.mode;
  localRouting.disabled = mutating;
  localRouting.onchange = () => {
    const mode = localRouting.value;
    const name = localRouting.selectedOptions[0].text;
    localRouting.value = policy.mode;
    action("local-routing", {mode, version: policy.version}, "本机账号池已切换为「" + name + "」");
  };
}
const managedSources = () => data.sources.filter(s => s.manageable);
// Match pool.availability. Each account needs every exhausted window to reset.
function recovery(sources = data.sources) {
  if (sources.some(s => s.loading)) return "正在读取来源状态。";
  if (!sources.some(s => s.online)) return sources.some(s => s.manageable && !s.accounts.length) ?
    "还没有账号" : "模型来源都不在线";
  const accounts = sources.filter(s => s.online && !s.quotaError).flatMap(s => s.accounts);
  const now = Date.now();
  let earliest = Infinity;
  for (const a of accounts) {
    if (!["active", "rate_limited", "quota_exceeded"].includes(a.status) || (a.monthly != null && a.monthly <= 0)) continue;
    const empty = [["primary", "resetPrimary"], ["weekly", "resetWeekly"]]
      .filter(([field]) => a[field] != null && a[field] <= 0).map(([, reset]) => resetTime(a[reset]));
    if (empty.length && empty.every(time => time > now)) earliest = Math.min(earliest, Math.max(...empty));
  }
  if (Number.isFinite(earliest)) return "暂无可用账号。已知最早的额度重置时间是 " + resetText(earliest) + "。";
  if (accounts.length && accounts.every(a => a.status === "paused")) return "账号都已暂停，恢复账号或换一个来源。";
  return "没有可用账号";
}
function renderPool() {
  const preferred = data.sources.find(s => s.id === currentSource());
  const automatic = data.pool?.enabled;
  const name = $("routing-label");
  name.textContent = name.title = preferred ? preferred.name : data.sources.some(s => s.loading) ? "正在检测…" : "暂无可用来源";
  if (preferred) name.href = sourceHash(preferred.id);
  else name.removeAttribute("href");
  output("routing-help", !preferred?.online || noEligibleAccounts(preferred) ? recovery(preferred ? [preferred] : data.sources) :
    (automatic ? "按模型和剩余额度选择" : "已固定") + "，已有对话不变");
  renderChoices(routing, [
    choice("自动优选", "", "users", "按可用账号的剩余额度选择"),
    ...data.sources.map(s => choice("固定 · " + s.name, s.id, sourceIcon(s),
      accountsPaused(s) ? "账号已暂停" : s.online ? "新对话都使用此来源" : sourceState(s)))
  ]);
  data.sources.forEach((source,i) => { routing.options[i + 1].disabled = !source.online || accountsPaused(source); });
  routing.value = automatic ? "" : data.selected;
  routing.disabled = mutating;
  renderLocalRouting();
  $("add-account").disabled = mutating || !managedSources().length;
  $("add-account").title = managedSources().length ? "" : "暂无可管理账号的节点";
  renderAccounts();
  renderSources();
}
routing.onchange = () => routing.value
  ? action("select", {id: routing.value}, "已固定新对话使用的来源")
  : action("auto", {}, "新对话会按剩余额度自动选择");

// Usage and requests. This page polls its own endpoint, only while it is on
// screen, and patches what changed instead of drawing the page again.
const monitor = {data: null, rows: [], key: "", error: "", fails: 0, at: 0, timer: 0, clock: 0, call: null, extended: false, hasMore: false};
const monitorForm = $("monitor-filters");
const monitorFields = monitorForm.elements;
const pageSize = 40;
const watching = () => !document.hidden && statusView() === "monitor";
const put = (node, text) => { if (node.textContent !== text) node.textContent = text; };
const compact = new Intl.NumberFormat("en", {notation: "compact", maximumFractionDigits: 1});
const count = value => value == null ? "—" : compact.format(value);
const hitRate = (cached, input) => input > 0 && cached != null ? percent(cached / input * 100) : "—";
function duration(ms) {
  if (ms == null) return "—";
  if (ms < 1000) return Math.max(0, Math.round(ms)) + " ms";
  if (ms < 59500) return (ms / 1000).toFixed(ms < 9950 ? 1 : 0) + " 秒";
  const seconds = Math.round(ms / 1000);
  return Math.floor(seconds / 60) + " 分 " + seconds % 60 + " 秒";
}
function clockText(value, seconds = false) {
  const when = new Date(value);
  if (!Number.isFinite(when.getTime())) return "—";
  const today = when.toDateString() === new Date().toDateString();
  return (today ? "" : (when.getMonth() + 1) + "/" + when.getDate() + " ") + when.toLocaleTimeString("zh-CN",
    {hour: "2-digit", minute: "2-digit", ...(today && seconds ? {second: "2-digit"} : {}), hour12: false});
}
// Rows keep their nodes between polls, so nothing flickers or loses a selection.
const rowMaps = new WeakMap();
function reconcile(list, items, keyOf, create, update) {
  const old = rowMaps.get(list) || new Map(), next = new Map();
  const keyed = items.map(item => {
    let key = keyOf(item);
    while (next.has(key)) key += "'";
    next.set(key, old.get(key));
    return [key, item];
  });
  for (const [key, node] of old) if (!next.has(key)) { node.remove(); old.delete(key); }
  let at = old.values().next().value || null;
  for (const [key, item] of keyed) {
    const node = next.get(key) || create();
    next.set(key, node);
    update(node, item);
    if (node === at) at = at.nextElementSibling;
    else list.insertBefore(node, at);
  }
  rowMaps.set(list, next);
}

function renderRelay() {
  const {data: now, error} = monitor;
  let tone = "", text = "正在读取…";
  const facts = [], issues = [];
  const issue = (message, href, link) => {
    const line = make("p", "relay-issue");
    line.append(icon("alert"), make("span", "", message));
    if (href) {
      const a = make("a", "", link);
      a.href = href;
      line.append(a);
    }
    issues.push(line);
    return line;
  };
  // Reaching the entrance and having a model behind it are separate questions.
  const fact = (state, name, value, detail, title) => {
    const card = make("div", "sheet station " + state);
    const top = make("div", "station-top");
    top.append(make("span", "station-label", name));
    const val = make("div", "station-value");
    val.append(make("span", "dot"), make("b", "", value));
    const sub = make("div", "station-sub");
    if (detail) sub.append(make("span", "", detail));
    card.append(top, val, sub);
    if (title) card.title = title;
    facts.push(card);
    return sub;
  };
  let summaryText = "";
  if (now) {
    const {sources, ingress} = now, down = sources.filter(s => !s.online);
    const exposed = ingress.configured, cut = exposed && ingress.online === false;
    const unshared = exposed && !ingress.shared;
    [tone, text] = !sources.length ? ["caution", "还没有模型来源"] :
      down.length === sources.length ? ["down", "中转不可用"] :
      (cut || unshared) ? ["caution", "仅本机可用"] : ["online", down.length ? "可用" : "正常"];
    summaryText = !sources.length ? "添加模型来源后即可转发请求" :
      down.length === sources.length ? "所有模型来源当前离线" :
      down.length ? "其他来源还能用" : "";
    const reached = exposed && ingress.online;
    fact(cut ? "caution" : reached ? "online" : "", "公网入口", !exposed ? "未开启" : cut ? "未连通" : reached ? "在线" : "检查中",
      reached ? [ingress.latencyMs != null && "响应 " + duration(ingress.latencyMs),
        ingress.connections != null && ingress.connections + " 条连接"].filter(Boolean).join(" · ") : (exposed ? (ingress.message || "正在连接") : "仅限本机访问"), ingress.message);
    // While another source still answers, one that is away is a detail, not an
    // alarm. Its reason is in the tooltip and on its own page.
    const covered = down.length > 0 && down.length < sources.length;
    if (sources.length) {
      const sub = fact(down.length && !covered ? "caution" : "online", "模型来源", (sources.length - down.length) + "/" + sources.length + " 在线", "");
      if (covered) {
        const a = make("a", "station-link", down.length > 1 ? down.length + " 个离线" : down[0].name + " 离线");
        a.href = down.length > 1 ? "#pool" : sourceHash(down[0].id);
        a.title = down.map(s => s.name + " · " + (s.error || "离线")).join("\n");
        sub.append(a);
      }
    } else {
      fact("caution", "模型来源", "未添加", "");
      issue("先添加一个来源，才能中转请求。", "#pool", "去添加");
    }
    if (cut) issue(ingress.message || "其他设备暂时连不上，本机不受影响。");
    if (unshared && !cut) issue("没有可供其他设备使用的账号", "#share", "共享与设备");
    const lost = ingress.interruption;
    if (lost) {
      const side = lost.side === "downstream" ? "设备到入口" : lost.side === "upstream" ? "入口到来源" : "";
      const channel = lost.transport === "websocket" ? "WebSocket" : "HTTP";
      issue([clockText(lost.at, true), lost.device, side, channel + " 在请求结束前断开"].filter(Boolean).join(" · ")).classList.add("past");
    }
    for (const source of sources) if (source.online ? source.error : !covered) {
      issue(source.name + " · " + (source.error || "离线"), sourceHash(source.id), "查看");
    }
  }
  if (error) {
    [tone, text] = ["down", "读不到"];
    summaryText = "";
    issues.length = facts.length = 0;
    issue(error + (now ? " 下面是 " + clockText(now.asOf, true) + " 的数据。" : "") + " 会自动重试。");
  }
  $("relay").className = "status " + tone;
  put($("relay-state"), text);
  put($("relay-summary"), summaryText);
  paint($("relay-facts"), facts);
  paint($("relay-issues"), issues);
  put($("monitor-updated"), now ? clockText(now.asOf, true) + " 更新" : "");
}

function renderActive() {
  const list = $("active"), active = monitor.data?.active || [];
  $("active-station").classList.toggle("busy", active.length > 0);
  put($("active-count"), active.length ? active.length + " 条" : "");
  visible("active", active.length > 0);
  // What this Mac is doing does not say that the other one was heard from.
  const unseen = monitor.data?.activeUnseen;
  visible("active-idle", !active.length || !!unseen);
  put($("active-idle"), unseen ? "读不到 " + unseen + " 上的请求" :
    monitor.data ? "空闲" : monitor.error ? "暂无数据" : "正在读取…");
  reconcile(list, active, item => [item.at, item.device, item.source, item.model].join("|"), () => {
    const row = make("li");
    row.append(make("span", "dot"), make("b"), make("span", "active-model"), make("span", "active-source"), make("time"));
    return row;
  }, (row, item) => {
    const [, device, model, source] = row.children;
    put(device, item.device);
    put(model, item.model || "模型待定");
    put(source, item.source);
    device.title = item.device;
    model.title = item.model || "";
    source.title = item.source + " · " + (item.transport === "websocket" ? "WebSocket" : "HTTP");
    row.startedAt = Date.parse(item.at);
  });
  tickActive();
}
function tickActive() {
  for (const row of $("active").children) {
    const seconds = Math.max(0, Math.floor((Date.now() - row.startedAt) / 1000)) || 0;
    put(row.lastChild, seconds < 60 ? seconds + " 秒" : duration(seconds * 1000));
  }
}

function drawSplit(id, segments) {
  const box = $(id);
  if (!box) return;
  const total = segments.reduce((sum, [, v]) => sum + (v > 0 ? v : 0), 0);
  if (!total) { box.replaceChildren(); return; }
  box.replaceChildren(...segments.filter(([, v]) => v > 0).map(([part, v]) => {
    const seg = make("span");
    seg.dataset.part = part;
    seg.style.flex = String(v);
    return seg;
  }));
}
function renderTotals() {
  const {total, success, error, cancelled, input, output: written, cached, avgFirstMs, avgLatencyMs} = monitor.data.summary;
  const note = (id, text) => put($("total-" + id + "-note"), text);
  const ok = success ?? Math.max(0, total - (error || 0) - (cancelled || 0));
  put($("total-requests"), total.toLocaleString());
  note("requests", [error && error + " 失败", cancelled && cancelled + " 取消"].filter(Boolean).join(" · ") || (total ? "全部成功" : "暂无请求"));
  $("total-requests-note").classList.toggle("warning-text", error > 0);
  drawSplit("total-requests-split", [["good", ok], ["error", error || 0], ["muted", cancelled || 0]]);

  const sumTokens = (input || 0) + (written || 0);
  const uncached = Math.max(0, (input || 0) - (cached || 0));
  put($("total-tokens"), count(sumTokens));
  $("total-tokens").title = sumTokens.toLocaleString();
  note("tokens", "输入 " + count(input || 0) + " · 输出 " + count(written || 0));
  drawSplit("total-tokens-split", [["cached", cached || 0], ["rest", uncached], ["output", written || 0]]);

  put($("total-hit"), hitRate(cached, input));
  note("hit", cached ? count(cached) + " 输入来自缓存" : input ? "暂无缓存命中" : "");
  drawSplit("total-hit-split", input > 0 ? [["cached", cached || 0], ["tail", uncached]] : []);

  put($("total-first"), duration(avgFirstMs));
  note("first", avgLatencyMs == null ? "" : "平均总耗时 " + duration(avgLatencyMs));
  drawSplit("total-first-split", avgFirstMs != null && avgLatencyMs > 0
    ? [["first", Math.min(avgFirstMs, avgLatencyMs)], ["tail", Math.max(0, avgLatencyMs - avgFirstMs)]] : []);
}

const trends = {
  tokens: {
    whole: p => (p.input || 0) + (p.output || 0),
    parts: p => [
      ["cached", p.cached || 0],
      ["rest", Math.max(0, (p.input || 0) - (p.cached || 0))],
      ["output", p.output || 0],
    ],
    unit: "",
    read: p => count((p.input || 0) + (p.output || 0)) + "（缓存 " + hitRate(p.cached, p.input) + " · 输出 " + count(p.output || 0) + "）"
  },
  requests: {
    whole: p => p.total || 0,
    parts: p => [
      ["error", p.error || 0],
      ["rest", Math.max(0, (p.total || 0) - (p.error || 0))],
    ],
    unit: " 次",
    read: p => p.total + " 次" + (p.error ? " · 失败 " + p.error : "")
  }
};
const windows = {"1h": 3600000, "24h": 86400000, "7d": 604800000};
let picked = null;
function bucketText(index) {
  const {asOf, range, series} = monitor.data;
  const step = windows[range] / series.length, from = Date.parse(asOf) - (series.length - index) * step;
  const [start, end] = [new Date(from), new Date(from + step)];
  const time = when => when.toLocaleTimeString("zh-CN", {hour: "2-digit", minute: "2-digit", hour12: false});
  if (start.toDateString() === end.toDateString()) return clockText(from) + "–" + time(end);
  return [start, end].map(when => (when.getMonth() + 1) + "/" + when.getDate() + " " + time(when)).join("–");
}
function renderTrends() {
  const {series, range, asOf} = monitor.data;
  if (picked >= series.length) picked = null;
  for (const [name, {whole, parts, unit, read}] of Object.entries(trends)) {
    const host = $("trend-" + name), bars = host.querySelector(".bars");
    const rules = host.querySelector(".rules"), tip = host.querySelector(".tip");
    const peak = Math.max(0, ...series.map(whole));
    if (rules) {
      const topLabel = peak ? count(peak) + unit : "";
      const midLabel = peak >= 2 ? count(Math.round(peak / 2)) + unit : "";
      if (rules.childElementCount !== 3) {
        rules.replaceChildren(make("span"), make("span"), make("span"));
      }
      put(rules.children[0], topLabel);
      put(rules.children[1], midLabel);
      put(rules.children[2], "");
    }
    while (bars.childElementCount > series.length) bars.lastChild.remove();
    while (bars.childElementCount < series.length) {
      const column = make("span");
      column.append(make("b"));
      bars.append(column);
    }
    series.forEach((point, index) => {
      const column = bars.children[index], bar = column.firstChild, value = whole(point);
      column.classList.toggle("picked", index === picked);
      bar.style.height = peak ? value / peak * 100 + "%" : "0";
      bar.classList.toggle("some", value > 0);
      const segs = parts(point);
      while (bar.childElementCount > segs.length) bar.lastChild.remove();
      while (bar.childElementCount < segs.length) bar.append(make("em"));
      segs.forEach(([partName, v], i) => {
        const em = bar.children[i];
        em.dataset.part = partName;
        em.style.height = value ? Math.min(100, v / value * 100) + "%" : "0";
        em.style.minHeight = v > 0 && partName === "error" ? "2px" : "0";
      });
    });
    const axis = host.querySelector(".axis");
    if (axis.childElementCount !== 3) axis.replaceChildren(make("span"), make("span"), make("span"));
    const [from, mid, end] = axis.children;
    put(from, clockText(Date.parse(asOf) - windows[range]));
    put(mid, peak ? "峰值 " + count(peak) + unit : "这段时间没有数据");
    put(end, "现在");
    const readout = host.querySelector(".readout");
    if (picked !== null) {
      const text = read(series[picked]);
      const span = bucketText(picked);
      put(readout, span + " " + text);
      if (tip) {
        tip.hidden = false;
        tip.replaceChildren(make("b", "", span), text);
        const ratio = (picked + 0.5) / Math.max(1, series.length);
        tip.style.left = Math.max(18, Math.min(82, ratio * 100)) + "%";
      }
    } else {
      put(readout, "");
      if (tip) tip.hidden = true;
    }
  }
}
function pick(index) {
  if (!monitor.data || index === picked) return;
  picked = index;
  renderTrends();
}
for (const host of document.querySelectorAll(".trend")) {
  const bars = host.querySelector(".bars");
  bars.onpointermove = bars.onpointerdown = event => {
    const box = bars.getBoundingClientRect(), size = bars.childElementCount;
    if (size) pick(Math.max(0, Math.min(size - 1, Math.floor((event.clientX - box.left) / box.width * size))));
  };
  bars.onpointerleave = host.onblur = () => pick(null);
  host.onkeydown = event => {
    const size = bars.childElementCount, step = {ArrowLeft: -1, ArrowRight: 1}[event.key];
    if (!step || !size) return;
    event.preventDefault();
    pick(picked === null ? size - 1 : Math.max(0, Math.min(size - 1, picked + step)));
  };
}

const requestKey = item => item.id + "|" + item.at;
const requestCells = ["when", "device", "model-name", "from", "num", "num", "num", "num", "num"];
const requestLabels = ["", "", "", "", "输入", "命中", "输出", "首 token", "总耗时"];
function requestRow() {
  const body = make("tbody"), row = make("tr");
  row.append(...requestCells.map((css, index) => {
    const cell = make("td", css);
    if (requestLabels[index]) cell.dataset.label = requestLabels[index];
    return cell;
  }));
  body.append(row);
  return body;
}
function fillRequest(body, item) {
  const wire = {http: "HTTP", websocket: "WebSocket"};
  const cells = body.firstChild.children;
  const texts = [clockText(item.at, true), item.device, item.model || "—", item.source || "—", count(item.input),
    hitRate(item.cached, item.input), count(item.output), duration(item.firstMs), duration(item.latencyMs)];
  texts.forEach((text, index) => {
    put(cells[index], text);
    if (index > 3) cells[index].classList.toggle("none", text === "—");
  });
  cells[0].title = new Date(item.at).toLocaleString("zh-CN", {hour12: false}) + " · 编号 " + item.id;
  cells[1].title = item.device;
  cells[2].title = item.model || "";
  cells[3].title = [item.source, [item.transport, item.upstream].filter(Boolean).map(kind => wire[kind] || kind).join(" → ")].filter(Boolean).join(" · ");
  for (const [index, value] of [[4, item.input], [5, item.cached], [6, item.output]])
    cells[index].title = value == null ? "" : value.toLocaleString() + (index === 5 ? " 来自缓存" : " token");
  body.dataset.status = item.status;
  // A finished request says nothing. Trouble explains itself right below,
  // and keeps the code and number folded until someone needs to look them up.
  if (item.status === "success") {
    body.children[1]?.remove();
    return;
  }
  if (body.childElementCount < 2) {
    const why = make("tr", "why"), cell = make("td"), more = make("details", "disclosure"), summary = make("summary");
    cell.colSpan = requestCells.length;
    summary.append(make("b"), make("span"), icon("right"));
    more.append(summary, make("p"));
    cell.append(more);
    why.append(cell);
    body.append(why);
  }
  const [summary, detail] = body.children[1].querySelector("details").children;
  const outcome = item.status === "cancelled" ? "已取消" : "失败";
  put(summary.children[0], outcome);
  put(summary.children[1], item.reason && item.reason !== outcome ? item.reason : item.status === "error" ? "没有返回原因" : "");
  put(detail, [item.code && "错误代码 " + item.code, "编号 " + item.id].filter(Boolean).join(" · "));
}
function renderRequests() {
  const {rows, hasMore} = monitor;
  const filtered = ["device", "model", "status"].some(name => monitorFields[name].value);
  reconcile($("requests"), rows, requestKey, requestRow, fillRequest);
  visible("requests", rows.length > 0);
  visible("requests-empty", !rows.length);
  $("requests-empty").classList.toggle("scene", !rows.length && !filtered);
  put($("requests-empty"), filtered ? "没有符合筛选的请求" : "这段时间没有请求");
  visible("more-requests", hasMore);
  // Four dashes and two blank plots say nothing that one line does not.
  const quiet = !monitor.data.summary.total;
  for (const id of ["totals", "trends", "request-head"]) visible(id, !quiet);
}

function renderFilters() {
  const {devices, models} = monitor.data;
  const fill = (name, all, options) => {
    const select = monitorFields[name], {value} = select;
    // The chosen device or model may have no requests left in this range.
    if (value && !options.some(([id]) => id === value)) options.push([value, select.selectedOptions[0].text]);
    renderChoices(select, [choice(all, ""), ...options.map(([id, title]) => choice(title, id))]);
  };
  const known = devices.map(device => [device.id, device.name]);
  fill("device", "全部设备", known.some(([id]) => id === "local") ? known : [["local", "本机"], ...known]);
  fill("model", "全部模型", models.map(name => [name, name]));
}
function renderMonitor() {
  renderRelay();
  renderActive();
  failureNotice();
  if (!monitor.data) {
    put($("requests-empty"), monitor.error ? "暂无数据" : "正在读取…");
    return;
  }
  renderFilters();
  renderTotals();
  renderTrends();
  renderRequests();
}

function monitorQuery() {
  const query = new URLSearchParams({range: monitorFields.range.value});
  for (const name of ["device", "model", "status"]) if (monitorFields[name].value) query.set(name, monitorFields[name].value);
  return query;
}
function acceptMonitor(result, key, more) {
  const same = key === monitor.key, known = new Set((more ? monitor.rows : result.requests).map(requestKey));
  if (more) {
    monitor.rows = [...monitor.rows, ...result.requests.filter(item => !known.has(requestKey(item)))];
    monitor.extended = true;
    monitor.hasMore = result.hasMore;
  } else {
    // Keep older pages the reader opened, unless a gap would hide requests.
    const start = Date.parse(result.asOf) - windows[result.range];
    const joined = same && monitor.extended && monitor.rows.some(item => known.has(requestKey(item)));
    monitor.rows = joined ? [...result.requests,
      ...monitor.rows.filter(item => !known.has(requestKey(item)) && Date.parse(item.at) >= start)] : result.requests;
    if (!joined) {
      monitor.extended = false;
      monitor.hasMore = result.hasMore;
    }
  }
  Object.assign(monitor, {data: result, key, error: "", fails: 0});
}
// One request at a time. A new filter replaces whatever is still on its way.
async function loadMonitor(more = false, follow = false) {
  clearTimeout(monitor.timer);
  monitor.timer = 0;
  monitor.call?.abort();
  const call = monitor.call = new AbortController();
  const query = monitorQuery(), key = String(query);
  if (more) query.set("offset", monitor.rows.length);
  else if (follow) query.set("after", monitor.data.revision);
  $("usage").setAttribute("aria-busy", String(key !== monitor.key));
  $("more-requests").disabled = more;
  const expiry = setTimeout(() => call.abort(), follow ? 26000 : 15000);
  try {
    const result = await request("monitor?" + query, null, false, call.signal);
    if (monitor.call !== call) return;
    acceptMonitor(result, key, more);
    $("usage").setAttribute("aria-busy", "false");
  } catch (error) {
    if (monitor.call !== call) return;
    const message = call.signal.aborted ? "读取超时。" : error.message;
    if (more) notify(message);
    else {
      monitor.error = message;
      monitor.fails++;
    }
  } finally {
    clearTimeout(expiry);
    if (monitor.call === call) {
      monitor.call = null;
      monitor.at = Date.now();
      $("more-requests").disabled = false;
      renderMonitor();
      watchMonitor();
    }
  }
}
function watchMonitor() {
  if (!watching()) {
    clearTimeout(monitor.timer);
    clearInterval(monitor.clock);
    monitor.call?.abort();
    monitor.timer = monitor.clock = monitor.at = 0;
    monitor.call = null;
    $("more-requests").disabled = false;
    return;
  }
  const busy = !!monitor.data?.active.length;
  if (busy && !monitor.clock) monitor.clock = setInterval(tickActive, 1000);
  if (!busy) {
    clearInterval(monitor.clock);
    monitor.clock = 0;
  }
  if (monitor.timer || monitor.call) return;
  if (!monitor.at) return void loadMonitor();
  // The server wakes this one pending read on changes. Coalesce bursts.
  const pace = monitor.fails ? Math.min(30000, 2500 * 2 ** monitor.fails) : 500;
  monitor.timer = setTimeout(() => loadMonitor(false, !monitor.fails), pace);
}
monitorForm.onchange = () => loadMonitor();
monitorForm.onsubmit = event => event.preventDefault();
$("more-requests").onclick = () => loadMonitor(true);

const pages = {"#monitor": ["monitor", "监控"], "#pool": ["pool", "账号池"], "#connect": ["connect", "中转设置"], "#share": ["share", "共享与设备"]};
function routeHash() {
  const {hash} = location;
  if (pages[hash]) return hash;
  if (hash.startsWith("#source/")) return !data || data.sources.some(s => sourceHash(s.id) === hash) ? hash : "#pool";
  return hash.startsWith("#add-") ? "#pool" : "#monitor";
}
// The workspace is already mounted in the Mac app. Its back route
// and the current page must not depend on the gateway status request.
const desktopWorkspace = window.webkit?.messageHandlers?.mioNavigation ? "http://127.0.0.1:19421/" : null;
const positions = new Map();
let shown, lastView;
function restoreRoute(hash) {
  if (hash.startsWith("#source/") && data && !data.sources.some(s => sourceHash(s.id) === hash)) return false;
  positions.set(shown, window.scrollY);
  history.replaceState(null, "", hash);
  renderLocation(positions.get(hash));
  return true;
}
MioNavigation.install(routeHash, restoreRoute, () => icon("right"), [$("menu")]);

function render() {
  const monitoring = statusView() === "monitor";
  document.body.dataset.page = statusView();
  navigation();
  MioNavigation.changed();
  localLink("studio", desktopWorkspace || data?.studio);
  failureNotice();
  watchMonitor();
  // The monitor does not wait for accounts and sources.
  if (!data) {
    visible("monitor", monitoring);
    visible("loading", !monitoring && !statusError);
    output("page", pages[routeHash()]?.[1] || "模型来源");
    return;
  }
  const syncing = monitoring ? [] : data.pool.pending || [];
  visible("sync-state", syncing.length > 0);
  if (syncing.length) {
    const waiting = syncing.every(name => data.sources.some(s => s.name === name && s.host && !s.sshOnline));
    output("sync-state", syncing.join("、") + (waiting ? " 离线，重连后同步共享权限。" : " 正在同步共享权限。") +
      "同步前，远端可能仍沿用之前的授权。");
  }
  const explicit = data.sources.find(s => sourceHash(s.id) === location.hash);
  if (explicit?.id !== focused?.id) allModels = false;
  focused = explicit;
  const route = routeHash();
  const [section, title] = explicit ? ["overview", "模型来源"] : pages[route];
  visible("guide-open", data.guide || data.teamGuide);
  visible("local-codex-profiles", localLink("local-codex-profiles", data.studio && data.studio + "#profiles"));
  $("local-codex-profiles").title = "只用于本机新开的 Codex 终端，不加入账号池，也不参与共享";
  output("page", title);
  document.title = guideDialog.open ? "Mio 上手指南" : (explicit ? explicit.name : title) + " · Mio";
  for (const id of ["monitor", "pool", "connect", "share", "overview"]) visible(id, id === section);
  if (explicit) renderSource(explicit);
  else ({monitor() {}, pool: renderPool, connect: renderClients, share: renderShare})[section]();
  if (shown !== route) {
    // The sidebar stays put and only the page settles in. A status refresh never replays this.
    if (shown && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
      $(section).animate([{opacity: .25, transform: "translateY(5px)"}, {opacity: 1, transform: "none"}],
        {duration: 170, easing: "cubic-bezier(.2,.8,.2,1)"});
    }
    shown = route;
  }
  if (location.hash === "#guide" && (data.guide || data.teamGuide) && !guideDialog.open) showGuide();
  followSourceLink();
}
function renderLocation(top = 0) {
  render();
  window.scrollTo(0, top);
  // Request section-specific state on entry, without waiting for a timer.
  // Status rests while the monitor is open, so any page after it catches up.
  const view = statusView(), left = lastView;
  lastView = view;
  if (view !== "monitor" && (left === "monitor" || (view !== "pool" && view !== requestedView))) refresh();
}
window.addEventListener("hashchange", () => {
  positions.set(shown, window.scrollY);
  renderLocation();
});

const loginDialog = $("login-dialog");
const loginSource = $("login-source");
let login;
$("add-account").onclick = () => {
  const choices = managedSources();
  loginSource.replaceChildren(...choices.map(s => new Option(s.name, s.id)));
  const local = choices.find(s => s.local);
  if (local) loginSource.value = local.id;
  formError(loginDialog, "");
  loginDialog.showModal();
};
function closeRemoteLogin(session) {
  request("login-close", session.params).catch(error => notify("清理登录请求失败。" + error.message));
}
function endLogin() {
  if (!login) return;
  clearTimeout(login.poll);
  clearTimeout(login.expiry);
  if (login.params) closeRemoteLogin(login);
  else login.tab?.close();
  login = null;
  loginSource.disabled = false;
  visible("login-options", true);
  visible("login-tip", true);
  visible("login-pending", false);
  visible("open-login", false);
  $("open-login").removeAttribute("href");
  visible("device-code", false);
  for (const id of ["login-message", "login-code", "login-expiry"]) output(id, "");
}
function loginFailed(message) {
  endLogin();
  formError(loginDialog, message);
}
async function checkLogin(session) {
  try {
    const result = await request("login-status", session.params);
    if (login !== session) return;
    if (result.status === "pending") {
      session.poll = setTimeout(() => checkLogin(session), 3000);
    } else if (result.status === "success") {
      endLogin();
      loginDialog.close();
      notify("账号已登录");
      refresh();
    } else loginFailed(gatewayError(result.message, "登录失败，请重新登录。"));
  } catch (error) {
    if (login === session) loginFailed(error.message);
  }
}
async function startLogin(method) {
  if (login) return;
  const id = loginSource.value;
  const session = login = {};
  if (method === "browser") {
    session.tab = window.open("about:blank", "_blank");
    if (session.tab) {
      session.tab.opener = null;
      session.tab.document.title = "Mio · 添加账号";
      if (session.tab.document.body) session.tab.document.body.textContent = "正在打开授权页…";
    }
  }
  formError(loginDialog, "");
  loginSource.disabled = true;
  visible("login-options", false);
  visible("login-tip", false);
  visible("login-pending", true);
  output("login-message", "正在申请登录…");
  try {
    const result = await request("login", {id, method});
    session.params = {id, flow: result.flow};
    if (login !== session) return closeRemoteLogin(session);
    const url = new URL(result.url);
    if (url.protocol !== "https:" || url.username || url.password) throw new Error("授权页地址无效。");
    const opened = session.tab && !session.tab.closed;
    if (opened) session.tab.location.replace(url.href);
    session.tab = null;
    $("open-login").href = url.href;
    visible("open-login", true);
    if (result.code) {
      visible("device-code", true);
      output("login-code", result.code);
      output("login-message", "在授权页输入设备码");
    } else output("login-message", opened ? "在浏览器里登录。没弹出来就点「打开授权页」" : "点「打开授权页」登录");
    const duration = result.expiresIn * 1000;
    const expiry = new Date(Date.now() + duration).toLocaleTimeString("zh-CN", {hour12: false});
    output("login-expiry", expiry + " 前有效");
    session.poll = setTimeout(() => checkLogin(session), 3000);
    session.expiry = setTimeout(() => loginFailed("本次登录已过期，请重新登录。"), duration);
  } catch (error) {
    session.tab?.close();
    if (login === session) loginFailed(error.message);
  }
}
loginDialog.onclose = endLogin;
$("browser-login").onclick = () => startLogin("browser");
$("device-login").onclick = () => startLogin("device");
$("copy-code").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("login-code").textContent);
    output("login-message", "已复制设备码，请在授权页粘贴。");
  } catch {
    output("login-message", "复制失败，请手动选择设备码。");
  }
};

const form = $("add-form");
const fields = form.elements;
const idInput = fields.namedItem("id");
const nameInput = fields.namedItem("name");
const keyInput = fields.namedItem("key");
const urlInput = fields.namedItem("url");
const hostInput = $("host");
const addDialog = $("add-dialog");
const removeDialog = $("remove-dialog");
let pendingRemoval;
let generatedName = "", generatedID = "", gatewayOrigin;
let suggestedHost = "", nextSourceKind;
let hostRequest = 0;
const usingSSH = () => fields.namedItem("kind").value === "ssh";

idInput.pattern = "[a-z][a-z0-9\\-]{0,31}";
output("id-help", "用于固定地址，以小写字母开头，可含数字和短横线，最多 32 个字符。");
idInput.addEventListener("invalid", () => { $("source-id").open = true; });
function gatewayAddress(value) {
  const text = value.trim();
  let url;
  try { url = new URL(text.includes("://") ? text : "https://" + text); }
  catch { return; }
  if (url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash &&
      ["/", "/v1", "/v1/"].includes(url.pathname)) return url;
}
function unusedValue(base, field, max, separator) {
  let value = base.slice(0, max);
  for (let n = 2; data.sources.some(source => source[field] === value); n++) {
    const suffix = separator + n;
    value = base.slice(0, max - suffix.length) + suffix;
  }
  return value;
}
function sourceNaming() {
  const name = nameInput.value.trim();
  output("source-naming", name ? "名称与标识 · " + name : "自定义名称和标识");
}
function autoFill() {
  const ssh = usingSSH();
  const url = ssh ? null : gatewayAddress(urlInput.value);
  // An entered key belongs to one origin. /v1 and / use that same gateway.
  if (gatewayOrigin !== url?.origin) keyInput.value = "";
  gatewayOrigin = url?.origin;
  const name = ssh ? hostInput.value : url?.host || "";
  if (!nameInput.value.trim() || nameInput.value === generatedName) {
    nameInput.value = generatedName = unusedValue(name, "name", nameInput.maxLength, " ");
  }
  if (!idInput.value || idInput.value === generatedID) {
    let id = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    if (name && !id) id = "node";
    if (id && !/^[a-z]/.test(id)) id = "node-" + id;
    idInput.value = generatedID = unusedValue(id, "id", 32, "-");
  }
  sourceNaming();
}
function formError(dialog, message) {
  const node = dialog.querySelector(".form-error");
  node.hidden = !message;
  node.textContent = message;
}
function updateKind() {
  const ssh = usingSSH();
  for (const [id, enabled] of [["ssh-fields", ssh], ["https-fields", !ssh]]) {
    $(id).disabled = !enabled;
    visible(id, enabled);
  }
  if (ssh) {
    keyInput.value = "";
    if (!hostInput.options.length) loadHosts();
    const existing = data.sources.filter(s => s.host && s.host.toLowerCase() === hostInput.value.toLowerCase());
    visible("existing-host", existing.length === 1);
    if (existing.length === 1) $("existing-host").href = sourceHash(existing[0].id);
  }
  form.querySelector("[type=submit]").disabled = mutating || (ssh && !hostInput.value);
  formError(addDialog, "");
  autoFill();
}
form.querySelectorAll("[name=kind]").forEach(input => input.onchange = () => {
  nextSourceKind = null;
  updateKind();
});
hostInput.onchange = updateKind;
nameInput.oninput = sourceNaming;
nameInput.onchange = idInput.onchange = autoFill;
$("existing-host").onclick = event => {
  if (mutating) event.preventDefault();
  else addDialog.close();
};
urlInput.oninput = autoFill;
urlInput.onchange = () => {
  const url = gatewayAddress(urlInput.value);
  if (url) urlInput.value = url.href;
};
$("add").onclick = () => openAddSource("ssh");
function followSourceLink() {
  if (location.hash !== "#add-host" && location.hash !== "#add-api") return;
  const active = document.querySelector("dialog[open]");
  if (active && active !== addDialog) {
    active.addEventListener("close", followSourceLink, {once: true});
    return;
  }
  const kind = location.hash === "#add-host" ? "ssh" : "public";
  history.replaceState(null, "", "#pool");
  // The desktop keeps this document alive while the user visits Studio.
  if (!addDialog.open) return openAddSource(kind);
  nextSourceKind = null;
  if (fields.namedItem("kind").value !== kind) {
    const edited = nameInput.value !== generatedName || idInput.value !== generatedID ||
      (usingSSH() ? hostInput.value !== suggestedHost : urlInput.value.trim() || !keyInput.validity.valueMissing);
    if (edited || mutating) {
      nextSourceKind = kind;
      return;
    }
    fields.namedItem("kind").value = kind;
    updateKind();
    (usingSSH() ? hostInput : urlInput).focus();
  }
}
function openAddSource(kind, forLauncher = false) {
  menu(false);
  form.reset();
  form.dataset.forLauncher = String(forLauncher);
  fields.namedItem("kind").value = kind;
  $("source-id").open = false;
  hostInput.replaceChildren();
  generatedName = generatedID = suggestedHost = "";
  hostRequest++;
  const urls = data.sources.filter(s => s.publicUrl).map(s => gatewayAddress(s.publicUrl)?.href).filter(Boolean);
  knownAddresses("gateway-addresses", urls, value => {
    urlInput.value = value;
    autoFill();
    keyInput.focus();
  });
  updateKind();
  addDialog.showModal();
  if (!usingSSH()) urlInput.focus();
}
async function loadHosts() {
  const serial = hostRequest;
  hostInput.replaceChildren(new Option("读取中…", ""));
  output("ssh-help", "正在读取 SSH 配置…");
  try {
    const {hosts} = await request("hosts");
    if (serial !== hostRequest || !addDialog.open) return;
    const added = new Set(data.sources.map(s => s.host?.toLowerCase()));
    const options = hosts.map(h => new Option(h + (added.has(h.toLowerCase()) ? " · 已添加" : ""), h));
    hostInput.replaceChildren(...(options.length ? options : [new Option("没有可选的主机", "")]));
    hostInput.value = suggestedHost = hosts.find(h => !added.has(h.toLowerCase())) || hosts[0] || "";
    output("ssh-help", hosts.length ? "选择已安装 Mio 节点的主机。要改文件或运行命令，添加后再点「接入工作台」。" :
      "未发现可用别名，请先在 ~/.ssh/config 添加主机。");
    if (usingSSH()) updateKind();
  } catch (error) {
    if (serial !== hostRequest || !addDialog.open) return;
    hostInput.replaceChildren(new Option("无法读取 SSH 配置", ""));
    output("ssh-help", error.message);
  }
}
$("remove").onclick = () => {
  pendingRemoval = focused.id;
  output("remove-message", "将从本机网关移除「" + focused.name + "」的连接。固定地址将失效，远端账号和文件保留。");
  formError(removeDialog, "");
  removeDialog.showModal();
};
document.querySelectorAll("[data-close]").forEach(button => {
  button.onclick = () => button.closest("dialog").close();
});
document.querySelectorAll("dialog").forEach(dialog => {
  dialog.oncancel = event => { if (mutating) event.preventDefault(); };
});
window.addEventListener("pagehide", () => {
  keyInput.value = "";
  if (loginDialog.open) loginDialog.close();
  endLogin();
  if (resultDialog.open) resultDialog.close();
  clearIssued();
});
addDialog.onclose = () => {
  keyInput.value = "";
  form.reset();
  if (nextSourceKind) {
    const kind = nextSourceKind;
    nextSourceKind = null;
    openAddSource(kind);
  }
};

async function action(path, params, message, dialog) {
  if (mutating) return;
  mutating = true;
  const active = document.activeElement;
  const controls = dialog
    ? Array.from(dialog.querySelectorAll("button,input,select"))
    : [$("select"), $("reconnect"), $("remove"), $("add"), routing, localRouting, $("add-account"), ...document.querySelectorAll("#accounts button,#pool-accounts button,#share-accounts button")];
  const enabled = controls.filter(el => !el.disabled);
  enabled.forEach(el => el.disabled = true);
  if (dialog) formError(dialog, "");
  try {
    const changed = await request(path, params);
    if (changed.pending) message = "本机已保存，等待远端同步";
  } catch (error) {
    if (dialog) formError(dialog, error.message);
    else notify(error.message);
    return;
  } finally {
    mutating = false;
    enabled.forEach(el => el.disabled = false);
    if (!dialog) {
      // Disabling a focused switch or Resume button blurs it. Keep a new
      // selection if the user moved on while the request was in flight.
      if (desktopAccounts.matches && accountControls.has(active) && document.activeElement === document.body)
        active.focus({preventScroll: true});
      render();
    }
  }
  if (dialog) dialog.close();
  if (path === "add") {
    if (form.dataset.forLauncher === "true") {
      addedSource = params.id;
      message = "本次启动已选「" + params.name + "」。" +
        (params.host ? "要操作远程项目，请到「账号池」点开新来源，再选「接入工作台」。" : "");
    }
    else history.replaceState(null, "", sourceHash(params.id));
  }
  if (path === "remove") history.replaceState(null, "", "#pool");
  notify(message);
  await refresh();
}

$("select").onclick = () => action("select", {id: focused.id}, "新对话会固定使用「" + focused.name + "」");
$("reconnect").onclick = () => action("reconnect", {id: focused.id}, "已请求重新连接");
$("pair-host").onclick = () => {
  $("pair-form").dataset.host = focused.id;
  output("pair-name", focused.name);
  formError($("pair-dialog"), "");
  $("pair-dialog").showModal();
};
$("pair-form").onsubmit = async event => {
  event.preventDefault();
  output("pair-submit", "正在安装…");
  try {
    await action("pair", {id: event.currentTarget.dataset.host}, "已安装，正在连接工作台", $("pair-dialog"));
  } finally {
    output("pair-submit", "安装并连接");
  }
};
$("remove-form").onsubmit = event => {
  event.preventDefault();
  action("remove", {id: pendingRemoval}, "已移除来源", removeDialog);
};
form.onsubmit = event => {
  event.preventDefault();
  autoFill();
  const params = {id: idInput.value, name: nameInput.value.trim()};
  if (usingSSH()) params.host = hostInput.value;
  else {
    const url = gatewayAddress(urlInput.value);
    if (!url) {
      urlInput.focus();
      return formError(addDialog, "请填写 HTTPS 网关域名或地址，可带 /v1。");
    }
    params.url = url.origin + (url.pathname.startsWith("/v1") ? "/v1" : "");
  }
  if (data.sources.some(s => s.id === params.id)) {
    $("source-id").open = true;
    idInput.focus();
    return formError(addDialog, "标识已被使用，请改用其他标识。");
  }
  if (!usingSSH()) {
    params.key = keyInput.value.trim();
    if (!params.key) return formError(addDialog, "请输入网关密钥。");
    keyInput.value = "";
  }
  action("add", params, usingSSH() ? "已添加模型来源。要操作这台主机，继续点「接入工作台」。" : "已添加 HTTPS 模型来源", addDialog);
};

function autoRefresh() {
  if (document.hidden || statusSettled()) return;
  if (mutating || $("refresh").disabled || (!probePending() && document.querySelector("dialog[open]"))) {
    scheduleRefresh();
    return;
  }
  refresh();
}
document.addEventListener("visibilitychange", () => {
  trackIssue();
  watchMonitor();
  autoRefresh();
});
window.addEventListener("pageshow", event => {
  if (!event.persisted) return;
  watchMonitor();
  autoRefresh();
});
// Hide optional private artwork slots when no local illustration CSS defines them.
for (const slot of document.querySelectorAll(".pool-art, .issue-art")) {
  if (getComputedStyle(slot).backgroundImage === "none") slot.hidden = true;
}
lastView = statusView();
render();
refresh();
