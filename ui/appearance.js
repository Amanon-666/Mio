// Runs before CSS on both Mio pages. The ports have separate localStorage,
// so only the color choice is shared in a host-only cookie on loopback.
(() => {
  const studio = document.currentScript.hasAttribute("data-studio");
  const key = "mio.appearance.v1";
  const system = matchMedia("(prefers-color-scheme: dark)");
  const root = document.documentElement;
  const color = document.querySelector('meta[name="theme-color"]');
  const scheme = document.querySelector('meta[name="color-scheme"]');

  function stored() {
    try {
      const pref = localStorage.getItem(key);
      if (pref === "dark" || pref === "light") return pref;
      const legacy = studio
        ? JSON.parse(localStorage.getItem("mobile-codex-remote.ui-settings.v1"))?.theme
        : localStorage.getItem("dual-theme");
      if (legacy === "dark-tech" || legacy === "dark") return "dark";
      if (legacy === "minimal-light" || legacy === "light") return "light";
    } catch { /* An unavailable or damaged old preference leaves the system default. */ }
  }
  function shared() {
    return document.cookie.match(/(?:^|;\s*)mio_theme=(dark|light)(?:;|$)/)?.[1];
  }
  function render(value) {
    const dark = value ? value === "dark" : system.matches;
    const mode = dark ? "dark" : "light";
    const theme = studio ? (dark ? "dark-tech" : "minimal-light") : mode;
    scheme.content = mode;
    color.content = dark ? "#1e201f" : "#ffffff";
    if (root.dataset.theme === theme) return;
    root.dataset.theme = theme;
    window.dispatchEvent(new Event("mio:appearance"));
  }
  function remember(value) {
    try { localStorage.setItem(key, value); }
    catch { /* Storage may be blocked; the in-page theme still works. */ }
  }
  function choose(dark) {
    const mode = dark ? "dark" : "light";
    render(mode);
    remember(mode);
    document.cookie = "mio_theme=" + mode + "; Path=/; Max-Age=31536000; SameSite=Strict";
  }
  function sync() {
    const choice = shared();
    if (choice) remember(choice);
    render(choice || stored());
  }

  window.MioAppearance = {choose};
  const previous = shared() || stored();
  if (previous) choose(previous === "dark");
  else render();
  window.addEventListener("storage", e => { if (e.key === key) sync(); });
  window.addEventListener("focus", sync);
  window.addEventListener("pageshow", sync);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });
  system.addEventListener("change", sync);
  window.cookieStore?.addEventListener("change", event => {
    if (event.changed.some(cookie => cookie.name === "mio_theme")) sync();
  });
})();
