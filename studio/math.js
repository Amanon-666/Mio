// markdown-it owns the delimiters. Only enrich its sanitized, plain-text tokens.
window.MioMath = (() => {
  let loading;
  function load(){
    const css = document.createElement('link');
    css.rel = 'stylesheet';
    css.href = '/vendor/katex/katex.min.css';
    const ready = new Promise((resolve, reject) => {
      css.onload = resolve;
      css.onerror = reject;
    });
    document.head.append(css);
    return Promise.all([ready, import('/vendor/katex/katex.min.js')]);
  }
  function typeset(nodes) {
    for (const node of nodes) {
      if (node.childElementCount || node.closest('code,pre,kbd,samp')) continue;
      const raw = node.textContent.trim();
      const displayMode = node.dataset.mioMath === 'block';
      const pairs = displayMode ? [['$$','$$'],['\\[','\\]']] : [['$','$'],['\\(','\\)']];
      const pair = pairs.find(([left,right]) => raw.startsWith(left) && raw.endsWith(right));
      if (!pair) continue;
      const tex = raw.slice(pair[0].length, -pair[1].length).trim();
      if (!tex || tex.length > 16384) continue;
      node.classList.add(displayMode ? 'markdown-math-block' : 'markdown-math-inline');
      try {
        window.katex.render(tex, node, {
          displayMode, trust:false, maxSize:20, maxExpand:500,
          strict:'ignore', errorColor:'currentColor'
        });
        node.dataset.mioTex = raw;
      } catch {
        // Invalid or incomplete input stays copyable until a later stream frame.
        node.textContent = raw;
      }
    }
  }

  // Preserve the original delimiters, not duplicate MathML and visual glyphs.
  document.addEventListener('copy', event => {
    const sel = document.getSelection();
    if (!event.clipboardData || event.defaultPrevented || !sel?.rangeCount || sel.isCollapsed) return;
    const range = sel.getRangeAt(0).cloneRange();
    const formula = node => (node.nodeType === 1 ? node : node.parentElement)?.closest('[data-mio-tex]');
    const start = formula(range.startContainer), end = formula(range.endContainer);
    if (!start && !end && !range.commonAncestorContainer.querySelector?.('[data-mio-tex]')) return;
    if (start) range.setStartBefore(start);
    if (end) range.setEndAfter(end);
    const copy = range.cloneContents();
    const nodes = copy.querySelectorAll('[data-mio-tex]');
    if (!nodes.length) return;
    for (const node of nodes) node.replaceWith(node.dataset.mioTex);
    for (const line of copy.querySelectorAll('p,li,tr,pre,br')) line.after('\n');
    event.clipboardData.setData('text/plain', copy.textContent.replace(/\n+$/, ''));
    event.preventDefault();
  });

  return container => {
    const nodes = container.querySelectorAll('span[data-mio-math],div[data-mio-math]');
    if (!nodes.length) return;
    loading ||= load();
    loading.then(() => {
      // A newer stream frame may already have replaced these tokens.
      typeset(Array.from(nodes).filter(node => node.isConnected));
    }, () => { /* Leave the source visible if the local assets are unavailable. */ });
  };
})();
