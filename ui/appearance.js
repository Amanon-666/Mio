// Runs before CSS on both Mio pages. The ports have separate localStorage,
// so mode and palette use host-only cookies shared across both ports.
(() => {
  const studio = document.currentScript.hasAttribute("data-studio");
  const backdrop = document.currentScript.hasAttribute("data-backdrop");
  const workspace = "http://127.0.0.1:19421", accounts = "http://127.0.0.1:19420";
  const key = "mio.appearance.v1";
  const palettes = {mio:"Mio", hoshi:"星见", ramune:"汽水", houkago:"放课后", neon:"夜雨", sakura:"花见",
    forest:"常青", paper:"和纸", studio:"墨蓝"};
  // A picture of your own is a palette too. Its colours travel in a cookie, so
  // the first paint is right on both pages. The picture stays in this browser.
  const inks = ["bg","panel","rail","text","muted","accent","border","terminal","link","green","warn"];
  const modes = {light:"浅色", dark:"深色", system:"跟随系统"};
  const system = matchMedia("(prefers-color-scheme: dark)");
  const root = document.documentElement;
  const color = document.querySelector('meta[name="theme-color"]');
  const scheme = document.querySelector('meta[name="color-scheme"]');
  let preference, painted = "", kit;

  function photo() {
    const found = document.cookie.match(/(?:^|;\s*)mio_photo=([\da-f]{8})\.([\da-f]{66})\.([\da-f]{66})(?:;|$)/);
    return found && {id:found[1], light:found[2], dark:found[3]};
  }
  // Extraction, storage and the controls load only for people who use them.
  function loadKit() {
    return kit ||= new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/arts/backdrop.js";
      script.onload = () => resolve(window.MioBackdrop);
      script.onerror = () => {
        kit = null;
        script.remove();
        reject(Error("背景组件没有加载，请重试。"));
      };
      document.head.append(script);
    });
  }
  function stored() {
    try {
      const pref = localStorage.getItem(key);
      if (Object.hasOwn(modes, pref)) return pref;
      const legacy = studio
        ? JSON.parse(localStorage.getItem("mobile-codex-remote.ui-settings.v1"))?.theme
        : localStorage.getItem("dual-theme");
      if (legacy === "dark-tech" || legacy === "dark") return "dark";
      if (legacy === "minimal-light" || legacy === "light") return "light";
    } catch { /* An unavailable or damaged old preference leaves the system default. */ }
  }
  function share(name, value) {
    document.cookie = name + "=" + value + "; Path=/; Max-Age=31536000; SameSite=Strict";
  }
  // The gateway only embeds the workspace's picture. No pixels, thumbnail or
  // storage keys need to cross into the account page.
  let frame;
  function follow(own) {
    if (!own) {
      frame?.remove();
      frame = null;
      delete root.dataset.backdrop;
      return;
    }
    if (frame) {
      if (frame.dataset.ready) frame.contentWindow.postMessage("mio:sync", workspace);
      return;
    }
    frame = document.createElement("iframe");
    frame.id = "mio-backdrop";
    frame.tabIndex = -1;
    frame.ariaHidden = "true";
    frame.referrerPolicy = "origin";
    frame.onload = function () {
      this.dataset.ready = "1";
      this.contentWindow.postMessage("mio:sync", workspace);
    };
    frame.src = workspace + "/arts/backdrop.html";
    if (document.body) document.body.append(frame);
    else document.addEventListener("DOMContentLoaded", () => { if (frame) document.body.append(frame); }, {once:true});
  }
  function veil(id, wash) {
    if (backdrop) return parent.postMessage({id, wash}, accounts);
    for (const [name, share] of Object.entries(wash)) {
      const property = "--mio-wash-" + name, value = (share * 100).toFixed(1) + "%";
      if (root.style.getPropertyValue(property) !== value) root.style.setProperty(property, value);
    }
  }
  if (backdrop) addEventListener("message", event => {
    if (event.origin !== accounts || event.source !== parent || event.data !== "mio:sync") return;
    sync();
    window.MioBackdrop?.show();
  });
  if (!studio) addEventListener("message", event => {
    if (!frame || event.source !== frame.contentWindow || event.origin !== workspace ||
        !event.data?.wash || event.data.id !== photo()?.id) return;
    veil(event.data.id, event.data.wash);
    root.toggleAttribute("data-backdrop", true);
  });
  function render(value, palette) {
    const dark = value === "system" ? system.matches : value === "dark";
    const mode = dark ? "dark" : "light";
    const theme = studio ? (dark ? "dark-tech" : "minimal-light") : mode;
    const own = palette === "photo" ? photo() : null;
    if (palette === "photo" && !own) palette = "mio";
    if (!studio) follow(own);
    const tones = own ? own[mode] : "", paint = own ? own.id + tones : "";
    if (preference === value && root.dataset.theme === theme && root.dataset.palette === palette && painted === paint) return;
    preference = value;
    scheme.content = mode;
    color.content = own ? "#" + tones.slice(0, 6) : dark ? "#1d1c1f" : "#fdfcfa";
    if (painted !== paint) {
      painted = paint;
      inks.forEach((name, i) => {
        if (own) root.style.setProperty("--palette-" + name, "#" + tones.slice(i * 6, i * 6 + 6));
        else root.style.removeProperty("--palette-" + name);
      });
    }
    root.dataset.theme = theme;
    root.dataset.palette = palette;
    if (studio && own) loadKit().catch(() => { /* The colours still apply without the picture. */ });
    window.dispatchEvent(new Event("mio:appearance"));
  }
  function usePalette(name) {
    share("mio_palette", name);
    // A first palette choice also carries an implicit system preference to
    // other ports, where an older local dark/light setting may still exist.
    setMode(preference, name);
  }
  function setPhoto(id, light, dark) {
    share("mio_photo", id ? [id, light, dark].join(".") : "");
    render(preference, root.dataset.palette);
  }
  function remember(value) {
    try { localStorage.setItem(key, value); }
    catch { /* Storage may be blocked; the in-page theme still works. */ }
  }
  function setMode(value, palette = root.dataset.palette) {
    share("mio_theme", value);
    remember(value);
    render(value, palette);
  }
  function choose(dark) {
    setMode(dark ? "dark" : "light");
  }
  function sync() {
    const cookies = document.cookie;
    const choice = cookies.match(/(?:^|;\s*)mio_theme=(dark|light|system)(?:;|$)/)?.[1];
    const palette = cookies.match(/(?:^|;\s*)mio_palette=(\w+)(?:;|$)/)?.[1];
    const value = choice || stored();
    if (choice) remember(choice);
    else if (value) share("mio_theme", value);
    render(value || "system", palette === "photo" || Object.hasOwn(palettes, palette) ? palette : "mio");
  }

  function mount(button, chevron) {
    const trigger = document.createElement("button");
    const menu = document.createElement("div");
    menu.id = "mio-appearance";
    menu.dataset.i18nSkip = "";
    menu.popover = "auto";
    menu.role = "dialog";
    menu.ariaLabel = "配色与模式";
    trigger.type = "button";
    trigger.className = "mio-theme-more";
    trigger.title = trigger.ariaLabel = "选择主题";
    trigger.ariaHasPopup = "dialog";
    trigger.setAttribute("aria-controls", menu.id);
    trigger.popoverTargetElement = menu;
    trigger.append(chevron);

    function group(values, name, title, change) {
      const row = document.createElement("div");
      row.className = "mio-theme-" + name;
      row.role = "radiogroup";
      row.ariaLabel = title;
      for (const [value, text] of Object.entries(values)) {
        const label = document.createElement("label");
        const radio = document.createElement("input");
        radio.type = "radio";
        radio.name = "mio-" + name;
        radio.value = value;
        radio.onchange = () => change(value);
        label.append(radio);
        if (name === "palette") {
          const swatch = document.createElement("span");
          swatch.className = "mio-theme-swatch";
          swatch.dataset.palette = value;
          const check = document.createElement("span");
          check.className = "mio-theme-check";
          check.ariaHidden = "true";
          check.textContent = "✓";
          label.append(swatch, text, check);
        } else label.append(text);
        row.append(label);
      }
      menu.append(row);
      return row;
    }
    const series = group(palettes, "palette", "配色", usePalette);
    const own = document.createElement("div");
    own.className = "mio-photo";
    menu.append(own);
    // Keep the controls and the original picture in the workspace.
    function ready() {
      if (studio) return loadKit().then(tools => tools.panel(own)).catch(error => {
        own.textContent = error.message;
      });
      own.replaceChildren();
      if (!photo()) return;
      const follow = document.createElement("button");
      follow.type = "button";
      follow.className = "mio-photo-add";
      follow.textContent = "使用工作台背景";
      follow.ariaPressed = String(root.dataset.palette === "photo");
      follow.onclick = () => usePalette("photo");
      own.append(follow);
    }
    if (studio) trigger.addEventListener("pointerenter", ready, {once:true});
    const mode = group(modes, "mode", "模式", setMode);
    if (window.MioPeople && window.MioTalk) {
      const people = group({portrait:"角色头像",initial:"名字头像"}, "people", "成员头像", MioPeople.style);
      people.classList.add("mio-theme-mode");
      const syncPeople = () => {
        for (const input of people.querySelectorAll("input")) input.checked = input.value === MioPeople.style();
      };
      window.addEventListener("mio-people-style", syncPeople);
      syncPeople();
    }
    function update() {
      if (!studio && menu.matches(":popover-open")) ready();
      for (const radio of series.querySelectorAll("input")) {
        radio.checked = radio.value === root.dataset.palette;
        radio.nextElementSibling.dataset.theme = root.dataset.theme;
      }
      for (const radio of mode.querySelectorAll("input")) radio.checked = radio.value === preference;
      const bg = getComputedStyle(root).getPropertyValue("--palette-bg").trim();
      if (bg) color.content = bg;
    }
    menu.addEventListener("beforetoggle", e => {
      trigger.ariaExpanded = String(e.newState === "open");
      if (e.newState === "open") ready();
    });
    menu.addEventListener("toggle", e => {
      if (e.newState === "open") (series.querySelector(":checked") || series.querySelector("input")).focus({preventScroll:true});
    });
    menu.addEventListener("keydown", e => { if (e.key === "Escape") e.stopPropagation(); });
    menu.addEventListener("focusout", e => {
      if (e.relatedTarget && e.relatedTarget !== trigger && !menu.contains(e.relatedTarget)) menu.hidePopover();
    });
    button.after(trigger, menu);
    trigger.ariaExpanded = "false";
    window.addEventListener("mio:appearance", update);
    update();
  }
  window.MioAppearance = {choose, mount, sync, backdrop, veil,
    // Pictures dropped in by the desktop app take the same path as the menu.
    importBackground: (file, options) => loadKit().then(tools => tools.bring(file, options)),
    pickBackground: () => loadKit().then(tools => tools.pick()),
    resetBackground: () => loadKit().then(tools => tools.reset()),
    usePalette, setPhoto, photo, studio, palettes};
  sync();
  window.addEventListener("storage", e => { if (e.key === key || e.key === "mio.backdrop.v1") sync(); });
  window.addEventListener("focus", sync);
  window.addEventListener("pageshow", sync);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });
  system.addEventListener("change", sync);
  window.cookieStore?.addEventListener("change", event => {
    if (event.changed.some(cookie => ["mio_theme", "mio_palette", "mio_photo"].includes(cookie.name))) sync();
  });
})();

// Each document owns its route keys. On macOS the two persistent web views
// share one timeline via opaque, document-local numbers.
window.MioNavigation = (() => {
  const mac = window.webkit?.messageHandlers?.mioNavigation;
  const groups = [], routes = new Map(), trail = [];
  let read, open, queued = false, restoring = false;
  let serial = 0, slot = 0, cursor = -1;

  function update(back, forward) {
    for (const group of groups) {
      group.firstChild.disabled = !back;
      group.lastChild.disabled = !forward;
    }
  }
  function remember() {
    if (restoring) return;
    const key = read();
    if (!key || routes.get(slot) === key) return;
    routes.set(slot = ++serial, key);
    routes.delete(serial - 128);
    if (mac) return mac.postMessage({visit: slot});
    trail.splice(cursor + 1);
    trail.push(slot);
    if (trail.length > 128) trail.shift();
    cursor = trail.length - 1;
    update(cursor > 0, false);
  }
  function changed() {
    if (!read || queued || restoring) return;
    queued = true;
    queueMicrotask(() => { queued = false; remember(); });
  }
  async function restore(id) {
    const key = routes.get(id);
    if (!key) return false;
    restoring = true;
    try {
      if (key !== read() && !await open(key)) return false;
      slot = id;
      return true;
    } finally { restoring = false; }
  }
  async function step(direction) {
    if (mac) return mac.postMessage({step: direction});
    update(false, false);
    try {
      while (trail[cursor + direction]) {
        if (await restore(trail[cursor + direction])) {
          cursor += direction;
          break;
        }
        trail.splice(cursor + direction, 1);
        if (direction < 0) cursor--;
      }
    } finally { update(cursor > 0, cursor + 1 < trail.length); }
  }
  function install(current, navigate, arrow, anchors) {
    read = current;
    open = navigate;
    for (const anchor of anchors) {
      const row = document.createElement("div");
      row.className = "mio-travel";
      row.role = "group";
      row.ariaLabel = "浏览历史";
      for (const [direction, label] of [[-1, "后退"], [1, "前进"]]) {
        const b = document.createElement("button");
        b.type = "button";
        b.title = b.ariaLabel = label;
        b.disabled = true;
        b.append(arrow());
        b.onclick = () => step(direction);
        row.append(b);
      }
      anchor.after(row);
      groups.push(row);
    }
    remember();
  }
  function resume() {
    if (slot) mac.postMessage({visit: slot});
  }
  return {install, changed, restore, resume, update};
})();
