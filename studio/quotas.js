// Subscription quotas of the three CLIs, above the account row at the foot of
// the navigator. The strip shows what is left at a glance. Hovering or
// clicking opens a card with each account's windows. Everything comes from
// /api/mio-board/quotas (quotas.cjs), which never submits chat messages.
window.MioQuotas = (() => {
  const PROVIDERS = [["codex", "Codex"], ["agy", "AGY"], ["claude", "Claude"]];
  const tone = pct => pct == null ? "mute" : pct <= 10 ? "bad" : pct <= 30 ? "warn" : "good";
  const percent = pct => pct == null ? "—" : pct > 0 && pct < 1 ? "<1%" : Math.round(pct) + "%";

  function install(anchor, {el, text, accountsLink, icon, local}) {
    const bar = el("button", "mio-quotas-bar");
    bar.type = "button";
    bar.id = "mio-quotas-trigger";
    bar.setAttribute("aria-haspopup", "dialog");
    bar.setAttribute("aria-expanded", "false");
    bar.setAttribute("aria-controls", "mio-quotas-card");
    bar.title = text("订阅额度", "Subscription quotas");
    const card = el("div", "mio-quotas-card");
    card.id = "mio-quotas-card";
    card.hidden = true;
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", text("订阅额度", "Subscription quotas"));
    document.body.append(card);
    anchor.before(bar);

    let data = null, loading = false, failed = false, pinned = false, openTimer = 0, closeTimer = 0;
    const reset = at => {
      const ms = typeof at === "number" ? at : Date.parse(at || "");
      if (!Number.isFinite(ms)) return "";
      const left = Math.round((ms - Date.now()) / 60000);
      if (left <= 0) return text("即将重置", "resetting");
      if (left < 60) return text(left + " 分钟后重置", "resets in " + left + "m");
      const hours = Math.floor(left / 60);
      if (hours < 24) return text(hours + " 小时后重置", "resets in " + hours + "h");
      return text(Math.round(hours / 24) + " 天后重置", "resets in " + Math.round(hours / 24) + "d");
    };
    // What the strip says for each provider: a value, a tone and how full its meter is.
    function summary(name) {
      const x = data?.[name];
      if (!data) return {value: "…", tone: "mute"};
      if (name === "claude" && (x?.loggedIn === false || x?.usageError === "reauth"))
        return {value: text("待登录", "Sign in"), tone: "warn"};
      if (!x?.available) return {value: "—", tone: "mute"};
      if (name === "claude") {
        if (x.summaryPct != null) return {value: percent(x.summaryPct), tone: tone(x.summaryPct), pct: x.summaryPct};
        if (x.limited) return {value: text("受限", "Limited"), tone: "bad", pct: 0};
        return {value: text("待更新", "Pending"), tone: "mute"};
      }
      if (name === "codex" && x.totalCount && !x.usableCount) return {value: text("不可用", "Out"), tone: "bad", pct: 0};
      return {value: percent(x.summaryPct), tone: tone(x.summaryPct), pct: x.summaryPct};
    }
    function renderBar() {
      // One without a reading and without anything to do about it is left out.
      const known = PROVIDERS.map(([name, label]) => [label, summary(name)]).filter(([, s]) => s.tone !== "mute" || s.pct != null);
      bar.hidden = !known.length;
      bar.replaceChildren(...known.map(([label, s]) => {
        const chip = el("span", "mio-q-chip");
        chip.dataset.tone = s.tone;
        if (s.pct != null) chip.style.setProperty("--q", s.pct + "%");
        chip.append(el("span", "mio-q-name", label), el("b", "mio-q-val", s.value));
        return chip;
      }));
      bar.setAttribute("aria-label", text("订阅额度：", "Quotas: ") + known.map(([label, s]) => label + " " + s.value).join("，"));
    }
    function meter(label, pct, at) {
      const row = el("div", "mio-q-meter"), head = el("div", "mio-q-meter-head"), track = el("div", "mio-q-track"), fill = el("i", "mio-q-fill");
      head.append(el("span", "", label), el("span", "mio-q-meter-meta", percent(pct) + (at ? " · " + reset(at) : "")));
      fill.dataset.tone = tone(pct);
      fill.style.width = (pct ?? 0) + "%";
      track.append(fill);
      row.append(head, track);
      return row;
    }
    function section(title, extra) {
      const box = el("section", "mio-q-sec"), head = el("div", "mio-q-sec-head");
      head.append(el("span", "mio-q-provider", title));
      if (extra) head.append(extra);
      box.append(head);
      return box;
    }
    const note = (value, cls = "mio-q-empty") => el("p", cls, value);
    function item(title, sub) {
      const box = el("div", "mio-q-item"), top = el("div", "mio-q-item-row");
      top.append(el("span", "mio-q-item-title", title));
      if (sub) top.append(sub instanceof Node ? sub : el("span", "mio-q-sub", sub));
      box.append(top);
      return box;
    }
    function renderCard() {
      const head = el("div", "mio-q-head"), tools = el("div", "mio-q-tools");
      head.append(el("strong", "", text("订阅额度", "Subscription quotas")));
      if (data?.updatedAt) {
        const minutes = Math.floor((Date.now() - data.updatedAt) / 60000);
        tools.append(el("span", "mio-q-age", minutes < 1 ? text("刚刚更新", "Just now") : text(minutes + " 分钟前", minutes + "m ago")));
      }
      const refresh = el("button", "mio-q-refresh");
      refresh.type = "button";
      refresh.disabled = loading;
      refresh.title = refresh.ariaLabel = text("刷新", "Refresh");
      refresh.append(icon("rotate-ccw", 13));
      refresh.onclick = e => { e.stopPropagation(); load(true); };
      tools.append(refresh);
      head.append(tools);
      const parts = [head];
      if (!data) {
        parts.push(note(loading ? text("正在读取…", "Loading…") : text("没读到额度，稍后再试", "Quotas are unavailable. Try again shortly.")));
        return card.replaceChildren(...parts);
      }
      if (failed) parts.push(note(text("刷新失败，显示上次读数。", "Refresh failed. Showing the last reading."), "mio-q-warn"));

      const codex = section("Codex", !local && Object.assign(accountsLink("pool"), {className: "mio-q-link", textContent: text("账号池", "Pool")}));
      const accounts = data.codex?.accounts || [];
      if (data.codex?.available && accounts.length) {
        for (const a of accounts.slice(0, 4)) {
          const row = item(a.alias, [a.plan, a.source].filter(Boolean).join(" · "));
          if (!a.online) row.append(note(text("来源未连接", "Source offline"), "mio-q-warn"));
          else if (a.status === "reauth_required") row.append(note(text("需要重新登录", "Sign in again"), "mio-q-warn"));
          else {
            if (a.status !== "active") row.append(note(a.status === "paused" ? text("已暂停", "Paused") : text("当前不可用", "Unavailable"), "mio-q-warn"));
            if (a.primaryPct != null) row.append(meter(text("5 小时", "5h"), a.primaryPct, a.resetPrimary));
            if (a.weeklyPct != null) row.append(meter(text("本周", "Week"), a.weeklyPct, a.resetWeekly));
            if (a.monthlyPct != null) row.append(meter(text("本月", "Month"), a.monthlyPct, a.resetMonthly));
            if (a.primaryPct == null && a.weeklyPct == null && a.monthlyPct == null) row.append(note(text("额度未上报", "No usage reported")));
          }
          codex.append(row);
        }
        if (accounts.length > 4) codex.append(note(text("另有 " + (accounts.length - 4) + " 个账号在账号池", (accounts.length - 4) + " more in the pool")));
      } else codex.append(note(local ? text("本机模式不读取账号池", "Local mode has no account pool") : text("网关未连接或没有账号", "Gateway offline or no accounts")));
      parts.push(codex);

      const agy = section("Antigravity", data.agy?.stale && el("span", "mio-q-tag", text("缓存", "Cached")));
      if (data.agy?.available && data.agy.pools?.length) {
        for (const pool of data.agy.pools) {
          const row = item(pool.label);
          if (pool.remaining5hPct != null) row.append(meter(text("5 小时", "5h"), pool.remaining5hPct, pool.reset5hMs));
          if (pool.remainingWeeklyPct != null) row.append(meter(text("本周", "Week"), pool.remainingWeeklyPct, pool.resetWeeklyMs));
          agy.append(row);
        }
      } else agy.append(note(text("没有找到 Antigravity 的额度记录", "No Antigravity quota snapshot")));
      parts.push(agy);

      const claude = data.claude || {};
      const plan = claude.plan && el("span", "mio-q-tag", claude.plan.toUpperCase());
      const cc = section("Claude Code", plan);
      if (claude.available) {
        const hasWindows = claude.remaining5hPct != null || claude.remainingWeeklyPct != null;
        const stateText = claude.usageError && hasWindows ? text("上次读数", "Last reading")
          : claude.limited ? text("已触达限额", "Limit reached") : "";
        const state = stateText ? el("span", "mio-q-status", stateText) : null;
        if (state) state.dataset.tone = claude.limited ? "bad" : "mute";
        const row = item(claude.email || "Claude", state);
        if (claude.limitNotice) row.append(note(claude.limitNotice, "mio-q-warn"));
        if (claude.remaining5hPct != null) row.append(meter(text("5 小时", "5h"), claude.remaining5hPct, claude.reset5hMs));
        if (claude.remainingWeeklyPct != null) row.append(meter(text("本周", "Week"), claude.remainingWeeklyPct, claude.resetWeeklyMs));
        if (claude.usageError || !hasWindows && !claude.limitNotice) {
          const reason = {
            reauth: text("Claude 登录已失效，请在 Claude Code 重新登录。", "Sign in to Claude Code again."),
            throttled: text("额度查询过于频繁，稍后会自动更新。", "Usage checks are rate-limited. Retrying later."),
            offline: text("Claude 工作模式未连接，恢复后自动更新。", "Claude is offline. Usage will refresh on reconnect.")
          }[claude.usageError];
          row.append(note(reason || text("没读到额度，会自动重试", "Usage unavailable. Retrying later.")));
        }
        cc.append(row);
      } else cc.append(note(claude.loggedIn === false ? text("本机 Claude Code 未登录", "Claude Code is not signed in")
        : text("暂时读不到 Claude Code 登录状态", "Claude Code sign-in status unavailable")));
      parts.push(cc);
      card.replaceChildren(...parts);
    }

    let waiting = false;
    function place() {
      const r = bar.getBoundingClientRect(), width = card.offsetWidth || 320;
      card.style.left = Math.max(8, Math.min(r.left, innerWidth - width - 8)) + "px";
      const bottom = Math.max(8, innerHeight - r.top + 6);
      card.style.bottom = bottom + "px";
      card.style.setProperty("--q-space", innerHeight - bottom - 8 + "px");
    }
    function show() {
      clearTimeout(closeTimer);
      if (!card.hidden) return;
      renderCard();
      card.hidden = false;
      place();
      bar.setAttribute("aria-expanded", "true");
      if (!data || Date.now() - data.updatedAt > 30000) load(false);
    }
    function hide(now) {
      clearTimeout(openTimer);
      waiting = false;
      if (pinned && !now) return;
      clearTimeout(closeTimer);
      closeTimer = setTimeout(() => {
        card.hidden = true;
        pinned = false;
        bar.setAttribute("aria-expanded", "false");
      }, now ? 0 : 180);
    }
    async function load(force) {
      if (loading) return;
      loading = true;
      if (!card.hidden) renderCard();
      try {
        const response = await fetch("/api/mio-board/quotas" + (force ? "?force=1" : ""), {cache: "no-store"});
        if (response.ok) data = await response.json();
        failed = !response.ok;
      } catch { failed = true; }
      finally {
        loading = false;
        renderBar();
        if (!card.hidden) renderCard();
      }
    }

    // 菜单收起、列表变短也会让额度条跑到鼠标底下；鼠标自己移过来才展开
    let last = "";
    const spot = e => e.clientX + "," + e.clientY;
    for (const type of ["pointermove", "pointerdown"])
      document.addEventListener(type, e => { last = spot(e); }, {capture: true, passive: true});
    const arrive = moved => {
      if (!moved) return;
      clearTimeout(closeTimer);
      if (waiting || !card.hidden) return;
      waiting = true;
      openTimer = setTimeout(() => {
        waiting = false;
        if (!document.querySelector(":popover-open, dialog[open]")) show();
      }, 120);
    };
    let entered = "";
    bar.addEventListener("pointerenter", e => { entered = spot(e); arrive(entered !== last); });
    bar.addEventListener("pointermove", e => arrive(spot(e) !== entered));
    bar.addEventListener("pointerleave", () => hide(false));
    card.addEventListener("pointerenter", () => clearTimeout(closeTimer));
    card.addEventListener("pointerleave", () => hide(false));
    bar.addEventListener("click", e => {
      e.stopPropagation();
      if (pinned) return hide(true);
      pinned = true;
      show();
    });
    document.addEventListener("pointerdown", e => {
      if (!card.hidden && !card.contains(e.target) && !bar.contains(e.target)) hide(true);
    });
    document.addEventListener("keydown", e => {
      if (e.key === "Escape" && !card.hidden) { hide(true); bar.focus({preventScroll: true}); }
    });
    addEventListener("resize", () => { if (!card.hidden) place(); });

    renderBar();
    setTimeout(load, 900, false);
    setInterval(() => { if (!document.hidden) load(false); }, 60000);
  }
  return {install};
})();
