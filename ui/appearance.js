// Runs before CSS on both Mio pages. The ports have separate localStorage,
// so mode and palette use host-only cookies shared across both ports.
(() => {
  const studio = document.currentScript.hasAttribute("data-studio");
  const key = "mio.appearance.v1";
  const palettes = {mio:"Mio", forest:"常青", studio:"墨蓝", paper:"和纸", sakura:"花见"};
  const modes = {light:"浅色", dark:"深色", system:"跟随系统"};
  const system = matchMedia("(prefers-color-scheme: dark)");
  const root = document.documentElement;
  const color = document.querySelector('meta[name="theme-color"]');
  const scheme = document.querySelector('meta[name="color-scheme"]');
  let preference;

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
  function render(value, palette) {
    const dark = value === "system" ? system.matches : value === "dark";
    const mode = dark ? "dark" : "light";
    const theme = studio ? (dark ? "dark-tech" : "minimal-light") : mode;
    if (preference === value && root.dataset.theme === theme && root.dataset.palette === palette) return;
    preference = value;
    scheme.content = mode;
    color.content = dark ? "#1e201f" : "#ffffff";
    root.dataset.theme = theme;
    root.dataset.palette = palette;
    window.dispatchEvent(new Event("mio:appearance"));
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
    render(value || "system", Object.hasOwn(palettes, palette) ? palette : "mio");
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
    const series = group(palettes, "palette", "配色", value => {
      share("mio_palette", value);
      // A first palette choice also carries an implicit system preference to
      // other ports, where an older local dark/light setting may still exist.
      setMode(preference, value);
    });
    const mode = group(modes, "mode", "模式", setMode);
    function update() {
      for (const radio of series.querySelectorAll("input")) {
        radio.checked = radio.value === root.dataset.palette;
        radio.nextElementSibling.dataset.theme = root.dataset.theme;
      }
      for (const radio of mode.querySelectorAll("input")) radio.checked = radio.value === preference;
      const bg = getComputedStyle(root).getPropertyValue("--palette-bg").trim();
      if (bg) color.content = bg;
    }
    menu.addEventListener("beforetoggle", e => { trigger.ariaExpanded = String(e.newState === "open"); });
    menu.addEventListener("toggle", e => {
      if (e.newState === "open") series.querySelector(":checked").focus({preventScroll:true});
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
  window.MioAppearance = {choose, mount};
  sync();
  window.addEventListener("storage", e => { if (e.key === key) sync(); });
  window.addEventListener("focus", sync);
  window.addEventListener("pageshow", sync);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });
  system.addEventListener("change", sync);
  window.cookieStore?.addEventListener("change", event => {
    if (event.changed.some(cookie => cookie.name === "mio_theme" || cookie.name === "mio_palette")) sync();
  });
})();
