// Conversation and terminal previews use the existing host and file cache.
window.MioPreview = (() => {
  const t = (zh, en) => currentLocale() === 'zh-CN' ? zh : en;
  const node = (tag, cls, text) => {
    const item = document.createElement(tag);
    item.className = cls;
    if (text != null) item.textContent = text;
    return item;
  };
  function control(title, icon, action) {
    const b = node('button', 'mp-icon');
    b.type = 'button';
    b.title = title;
    b.setAttribute('aria-label', title);
    if (icon) b.append(DualIcon(icon));
    b.onclick = action;
    return b;
  }
  const sourceExtensions=['c','cpp','h','hpp','go','java','mjs','rs','sql','tex','r','tsv','htm'];
  function kind(file) {
    const ext = fileExtension(file.path || file.name);
    if (isImageFileRef(file)) return 'image';
    if (ext === 'pdf' || file.mime === 'application/pdf') return 'pdf';
    if (ext === 'docx' || file.mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') return 'docx';
    if (ext === 'doc' || file.mime === 'application/msword') return 'doc';
    if (ext === 'html' || ext === 'htm') return 'html';
    if (['md','markdown','mdx'].includes(ext)) return 'markdown';
    if (TEXT_FILE_EXTENSIONS.has(ext) || sourceExtensions.includes(ext)) return 'text';
    return '';
  }
  function hostPath(session, path) {
    // Terminal windows have no relay session ID. The relay cache is keyed by
    // host, session and path, so two projects must not share "README.md".
    const cwd = session.cwd;
    if (!session.sessionId && cwd && !/^(?:~[\\/]|[\\/]|[A-Za-z]:[\\/])/.test(path)) {
      const sep = cwd.includes('\\') ? '\\' : '/';
      return cwd.replace(/[\\/]+$/, '') + sep + path.replace(/^\.[\\/]/, '');
    }
    // The host resolves relative paths against cwd, but rejects bare names.
    return /[\\/]/.test(path) ? path : './' + path;
  }
  function ref(session, file, label) {
    const path = hostPath(session, file.path);
    const cached = session.sessionId && getCachedReceivedFileRefForPath(session, file.path) || file;
    const url = inline => cached.cached && cached.fileId
      ? buildReceivedFileUrl(cached, inline) : buildHostFileUrl(session, {path}, inline);
    const name = basename(file.path) || file.name;
    return {
      session, path, name, label: label || name, type: kind(cached),
      key: JSON.stringify([session.hostId, session.sessionId, session.dialogId, session.cwd, path]),
      url: url(true), download: url(false)
    };
  }
  function picture(item) {
    const button = control(t('预览 ', 'Preview ') + item.label, null, () => open(item));
    button.className = 'mio-thumb';
    const img = node('img', '');
    img.loading = 'lazy';
    img.decoding = 'async';
    img.alt = item.label;
    img.onerror = () => {
      button.classList.add('mp-missing');
      button.replaceChildren(DualIcon('file-text', 14), node('span', '', item.label));
      button.title = t('缩略图未加载，点按重新读取', 'Thumbnail unavailable. Click to retry.');
      button.onclick = () => open(item, true);
    };
    button.append(img);
    img.src = item.url;
    return button;
  }
  function localPath(raw, parent = '') {
    raw = String(raw || '').trim().replace(/^<(.+)>$/, '$1').replace(/^remote-codex-file:/i, '');
    if (!raw || /^(?:#|[\\/]{2})/.test(raw)) return '';
    // Only the local file authority denotes the selected host. Never turn
    // an arbitrary host, custom URL scheme or UNC share into a local file.
    let path = raw.split(/[?#]/)[0].replace(/^file:\/\/(?:localhost)?(?=\/)/i, '');
    try { path = decodeURIComponent(path.replace(/%(?![\da-f]{2})/gi,'%25')); } catch { return ''; }
    if (/^[\\/]{2}|[\x00-\x1f\x7f]/.test(path)) return '';
    path = normalizeRemoteFilePath(path).replace(/:\d+(?::\d+)?$/, '');
    if (/^[a-z][a-z0-9+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path)) return '';
    if (!path || /^(?:~[\\/]|[\\/]|[A-Za-z]:[\\/])/.test(path)) return path;
    return parent.slice(0, Math.max(parent.lastIndexOf('/'), parent.lastIndexOf('\\')) + 1) + path;
  }
  // Match the same extensions the reader can actually open. Offsets refer
  // to the original text, before URL decoding or resolving a relative path.
  let pathPattern;
  function* paths(text) {
    if (!pathPattern) {
      const ext=[...IMAGE_FILE_EXTENSIONS,...TEXT_FILE_EXTENSIONS,...sourceExtensions,'mdx','pdf','docx','doc'].join('|');
      const prefix=/(?:^|[\s（【「《(<\[=:："'“‘\x60，、。；])/;
      const rooted=/(?:(?:file:\/\/(?:localhost)?|remote-codex-file:|~|\.\.?|[a-z]:)?[\\/]|[^\s"'“”‘’<>|\\/:：\x60，、；]+[\\/]|(?<=["'“‘\x60]))[^"'\x60<>|“”‘’\r\n，、；]*?/;
      const bare=/[^\s"'\x60<>|“”‘’():：\[\]，、。；]+?/;
      pathPattern=new RegExp(prefix.source+'((?:'+rooted.source+'|'+bare.source+')\\.(?:'+ext+')(?![\\w\\\\/]|\\.\\w))','gi');
    }
    for (const match of text.matchAll(pathPattern)) {
      const raw=match[1], end=match.index+match[0].length, start=end-raw.length;
      if ((text[start-1]===':' && /[a-z][\w+.-]*:$/i.test(text.slice(0,start))) || !localPath(raw)) continue;
      yield {raw,start,end};
    }
  }
  function openPath(session, raw, label) {
    const path = localPath(raw);
    if (!session?.hostId || !path || !kind({path})) return false;
    open(ref(session, {path}, label));
    return true;
  }
  // Recognize note links before markdown-it can turn e.g. [[intro.md]]
  // into an external URL. Normal Markdown links and code keep precedence.
  function noteTarget(target) {
    const [file, heading] = target.split('#',2);
    let path;
    try { path = decodeURIComponent(file).trim(); } catch { return ''; }
    if (!path) return heading ? '#'+heading : '';
    if (/^[~\\/]|[\x00-\x1f\x7f:?#<>|]|[\\/]$/.test(path) || path.split(/[\\/]/).includes('..')) return '';
    // A numbered section such as "1.01 UNIX" is part of the note title.
    if (!/\.[a-z][a-z0-9]*$/i.test(path)) path += '.md';
    if (!['markdown','pdf'].includes(kind({path}))) return '';
    return encodeURIComponent(path) + (heading ? '#'+heading : '');
  }
  function installNoteLinks(parser) {
    const note = /\[\[([^\[\]\r\n|]+)(?:\|([^\[\]\r\n]*))?\]\]/y;
    parser.inline.ruler.after('link','mio_note',(state,silent) => {
      if (silent || state.linkLevel || state.src[state.pos] !== '[') return false;
      note.lastIndex = state.pos;
      const match = note.exec(state.src);
      if (!match || note.lastIndex > state.posMax) return false;
      const target = match[1].trim();
      const href = state.src[state.pos-1] !== '!' && noteTarget(target);
      if (href) {
        state.push('link_open','a',1).attrSet('data-mio-link',href);
        state.push('text','',0).content = match[2]?.trim() || target;
        state.push('link_close','a',-1);
      } else state.push('text_special','',0).content = match[0];
      state.pos = note.lastIndex;
      return true;
    });
  }
  function goToSection(body,fragment) {
    const target = decodePathCandidate(fragment);
    const page = /^page=(\d+)$/i.exec(target);
    const number = tools.querySelector('.mp-page');
    if (page && number) {
      number.value = page[1];
      number.dispatchEvent(new Event('change'));
      return;
    }
    const slug = text => text.toLowerCase().trim().replace(/[^\p{L}\p{N}\s_-]/gu,'').replace(/\s+/g,'-');
    const headings = [...body.querySelectorAll('h1,h2,h3,h4,h5,h6')];
    const heading = headings.find(h => h.textContent.trim() === target) || headings.find(h => slug(h.textContent) === slug(target));
    heading?.scrollIntoView({block:'start'});
  }
  function bind(body, session, parent = '') {
    if (!session?.hostId) return;
    // Codex often formats a document path as inline code. Never turn
    // examples in a fenced block into clickable paths.
    if (!parent) for (const code of body.querySelectorAll('code:not(pre code, a code)')) {
      const raw = code.textContent.trim();
      const path=localPath(raw);
      if (!path || !kind({path}) || (/\s/.test(raw) && !/^(?:file:\/\/|[~./\\]|[a-z]:[\\/]|[^\s]+[\\/])/i.test(raw))) continue;
      const link = node('a', '');
      link.dataset.mioLink = raw;
      code.replaceWith(link);
      link.append(code);
    }
    for (const el of body.querySelectorAll('img[data-mio-src], a[href], a[data-mio-link]')) {
      const image = el.tagName === 'IMG';
      const raw = image ? el.dataset.mioSrc : el.dataset.mioLink ?? el.getAttribute('href');
      if (parent && !image && raw.startsWith('#')) {
        el.href = raw;
        el.onclick = e => { e.preventDefault(); goToSection(body,raw.slice(1)); };
        continue;
      }
      const path = localPath(raw, parent);
      if (!path) {
        if (image) {
          if (/^data:image\/(png|jpe?g|gif|webp|avif);base64,/i.test(raw)) {
            el.src = raw;
            el.onerror = () => el.replaceWith(el.alt);
          } else {
            const label = node('span', 'mp-external', el.alt || t('外部图片', 'External image'));
            if (/^https?:\/\//i.test(raw) && !el.closest('a')) {
              const link = node('a','');
              link.href = raw;
              link.target = '_blank';
              link.rel = 'noopener noreferrer';
              link.append(label);
              el.replaceWith(link);
            } else el.replaceWith(label);
          }
        }
        continue;
      }
      const item = ref(session, {path}, image ? el.alt : el.textContent);
      if (image) {
        if (item.type !== 'image') {
          el.replaceWith(el.alt || item.name);
          continue;
        }
        const target = el.parentElement.tagName === 'A' && el.parentElement.childNodes.length === 1 ? el.parentElement : el;
        const thumb = picture(item);
        const width = el.getAttribute('width');
        if (parent && /^\d+$/.test(width)) thumb.style.width = width + 'px';
        thumb.dataset.mioPath = path;
        target.replaceWith(thumb);
      } else if (item.type) {
        el.dataset.mioPath = path;
        el.href = item.url;
        el.removeAttribute('target');
        el.title = t('预览 ', 'Preview ') + item.name;
        el.onclick = async event => {
          if (event.metaKey || event.ctrlKey || event.shiftKey) return;
          event.preventDefault();
          await open(item);
          if (parent && active?.key === item.key && raw.includes('#')) goToSection(area,raw.slice(raw.indexOf('#')+1));
        };
      } else if (isDownloadablePath(path)) {
        el.href = item.download;
        el.download = item.name;
        el.dataset.mioPath = path;
      }
    }
  }

  const tabs = new Map();
  const root = document.documentElement;
  let panel, strip, more, list, tools, area, active, controller, lastFocus;
  function mount() {
    panel = node('aside', 'mp-panel');
    panel.dataset.i18nSkip = '';
    panel.setAttribute('aria-label', t('文件预览','File preview'));
    const handle = node('div', 'mp-divider');
    handle.role = 'separator';
    handle.tabIndex = 0;
    handle.ariaOrientation = 'vertical';
    handle.ariaLabel = t('调整预览宽度','Resize preview');
    const resize = width => root.style.setProperty('--mp-width', Math.min(innerWidth - 380, Math.max(340, width)) + 'px');
    handle.onpointerdown = event => handle.setPointerCapture(event.pointerId);
    handle.onpointermove = event => {
      if (handle.hasPointerCapture(event.pointerId)) resize(innerWidth - event.clientX);
    };
    handle.onkeydown = e => {
      if (!['ArrowLeft','ArrowRight'].includes(e.key)) return;
      e.preventDefault();
      resize(panel.clientWidth + (e.key === 'ArrowLeft' ? 32 : -32));
    };
    handle.ondblclick = () => root.style.removeProperty('--mp-width');
    const header = node('div','mp-head');
    strip = node('div','mp-tabs');
    strip.role = 'group';
    strip.ariaLabel = t('打开的文件','Open files');
    strip.onkeydown = tabKeys;
    // A drag can push the open file offscreen. Reveal it on size changes
    // only, so users can still scroll through the other tabs.
    new ResizeObserver(() => { if (active && tabs.size > 1) revealTab(); }).observe(strip);
    strip.onwheel = e => {
      if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return;
      const before = strip.scrollLeft;
      strip.scrollLeft += e.deltaY;
      if (strip.scrollLeft !== before) e.preventDefault();
    };
    const picker = node('div','mp-switch');
    more = control(t('切换文件','Switch file'),'chevron-down', showList);
    more.ariaExpanded = 'false';
    more.classList.add('mp-more');
    more.prepend(node('span',''));
    list = node('div','mp-list');
    list.popover = 'auto';
    list.onkeydown = tabKeys;
    list.ontoggle = () => {
      const shown = list.matches(':popover-open');
      more.ariaExpanded = String(shown);
      if (!shown) list.replaceChildren();
    };
    picker.append(more, list);
    tools = node('div','mp-tools');
    area = node('div','mp-view');
    area.tabIndex = 0;
    header.append(strip, picker, control(t('关闭预览','Close preview'), 'columns-2', hide));
    panel.append(handle, header, tools, area);
    document.body.append(panel);
    document.addEventListener('keydown', e => {
      if (active && e.key === 'Escape' && !e.defaultPrevented && !document.body.classList.contains('modal-open')
          && !list.matches(':popover-open') && !document.querySelector('dialog[open]') && !e.target.closest('textarea,input,[contenteditable=true]')) hide();
    });
    area.addEventListener('click', async e => {
      const button = e.target.closest('[data-copy-text]');
      if (!button) return;
      try { await copyTextToClipboard(button.dataset.copyText); flashCopyButton(button); }
      catch (err) { reportError(err); }
    });
  }
  // Switching between chat and terminals also hides this panel. Keep just
  // the references and reading positions; release the active document.
  function hide() {
    list.hidePopover();
    controller.abort();
    controller = null;
    active = null;
    area.replaceChildren();
    tools.replaceChildren();
    strip.replaceChildren();
    panel.hidden = true;
    root.classList.remove('mp-open');
    if (lastFocus?.isConnected) lastFocus.focus({preventScroll:true});
    lastFocus = null;
  }
  function closeTab(item) {
    const index = [...tabs.keys()].indexOf(item.tabKey);
    tabs.delete(item.tabKey);
    if (!tabs.size) return hide();
    if (item === active) open([...tabs.values()][Math.max(0,index-1)],false,true);
    else renderTabs(true);
  }
  function tabKeys(e) {
    const menu = e.currentTarget === list;
    const buttons = [...e.currentTarget.querySelectorAll(menu ? '.mp-choice' : '.mp-pick')];
    const i = buttons.indexOf(e.target);
    if (i < 0 || e.altKey || e.metaKey || e.ctrlKey) return;
    if (!menu && (e.key === 'Delete' || e.key === 'Backspace')) {
      e.preventDefault();
      return closeTab([...tabs.values()][i]);
    }
    const n = buttons.length;
    const index = {Home:0, End:n-1, [menu?'ArrowUp':'ArrowLeft']:(i+n-1)%n, [menu?'ArrowDown':'ArrowRight']:(i+1)%n}[e.key];
    if (index == null) return;
    e.preventDefault();
    if (menu) buttons[index].focus();
    else buttons[index].click();
  }
  function showList() {
    if (list.matches(':popover-open')) return list.hidePopover();
    list.replaceChildren();
    for (const item of tabs.values()) {
      const choice = control(item.caption,null,() => {
        list.hidePopover();
        open(item,false,true);
      });
      choice.className = 'mp-choice';
      choice.title = item.title;
      choice.setAttribute('aria-pressed', String(active === item));
      choice.append(node('span','',item.caption));
      list.append(choice);
    }
    const rect = more.getBoundingClientRect();
    list.style.top = rect.bottom + 4 + 'px';
    list.style.right = innerWidth - rect.right + 'px';
    list.showPopover({source:more});
    list.querySelector('[aria-pressed=true]').focus();
  }
  function renderTabs(focus) {
    list.hidePopover();
    strip.replaceChildren();
    more.parentElement.hidden = tabs.size < 2;
    more.firstChild.textContent = tabs.size;
    const names = new Map();
    for (const item of tabs.values()) {
      if (!names.has(item.name)) names.set(item.name,[]);
      names.get(item.name).push(item);
    }
    for (const item of tabs.values()) {
      const peers = names.get(item.name);
      let caption = item.name;
      if (peers.length > 1) {
        const local = peers.filter(other => other.session.hostId === item.session.hostId);
        const parts = item.location.split('/');
        let depth = 1;
        while (depth < parts.length && local.some(other => other !== item && other.location.endsWith('/'+caption))) {
          depth++;
          caption = parts.slice(-depth).join('/');
        }
        if (local.length !== peers.length) caption = item.session.hostId+' · '+caption;
      }
      item.caption = caption;
      const tab = node('div', 'mp-tab');
      const pick = control(caption, 'file-text', () => open(item,false,true));
      pick.title = item.title;
      pick.className = 'mp-pick';
      pick.append(node('span', '', caption));
      pick.tabIndex = item === active ? 0 : -1;
      pick.setAttribute('aria-pressed', String(active === item));
      const close = control(t('关闭 ', 'Close ') + caption, 'x', () => closeTab(item));
      close.tabIndex = pick.tabIndex;
      tab.append(pick, close);
      strip.append(tab);
    }
    revealTab(focus);
  }
  function revealTab(focus) {
    const current = strip.querySelector('[aria-pressed=true]');
    current.parentElement.scrollIntoView({block:'nearest',inline:'nearest'});
    if (focus) current.focus({preventScroll:true});
  }
  function zoom(item, update) {
    const fit = control(t('适合窗口','Fit to panel'), null, () => set(1));
    fit.classList.add('mp-scale');
    const less = control(t('缩小','Zoom out'), null, () => set(item.zoom / 1.25));
    const more = control(t('放大','Zoom in'), 'plus', () => set(item.zoom * 1.25));
    less.textContent = '−';
    function set(value) {
      item.zoom = Math.min(5, Math.max(.5, value));
      fit.textContent = Math.round(item.zoom * 100) + '%';
      more.disabled = item.zoom >= 5;
      less.disabled = item.zoom <= .5;
      update(item.zoom);
    }
    set(item.zoom || 1);
    return [less,fit,more];
  }
  function failure(item) {
    const status = node('div', 'mp-status');
    const retry = control(t('重新读取','Try again'), null, () => open(item, true));
    retry.textContent = retry.title;
    const message = item.type === 'docx'
      ? t('无法预览这份 Word 文档，请下载后查看。','Unable to preview this Word document. Download it to view.')
      : t('无法预览，请确认文件仍在原处且主机在线。','Check the file location and host connection.');
    status.append(DualIcon('file-text',24), node('span','',message),retry);
    area.replaceChildren(status);
  }
  function syncQuote() {
    const button = tools?.querySelector('.mp-quote');
    if (button) button.hidden = !window.MioTalk?.canQuoteFile?.(active.session);
  }
  function addQuote(item, wordFrame) {
    const button = control(t('引用','Quote'), null, () => {
      const selection = (wordFrame || window).getSelection();
      const range = selection.rangeCount && selection.getRangeAt(0);
      const text = !['image','doc'].includes(item.type) && range && !range.collapsed && (wordFrame || area.contains(range.commonAncestorContainer))
        ? selection.toString().trim() : '';
      let page, endPage;
      if (item.type === 'pdf') {
        const layers = text ? [...area.querySelectorAll('.mp-text-layer')].filter(el => range.intersectsNode(el)) : [];
        page = layers.length ? +layers[0].parentElement.dataset.page : tools.querySelector('.mp-page').valueAsNumber;
        if (layers.length > 1) endPage = +layers.at(-1).parentElement.dataset.page;
      }
      MioTalk.quoteFile(item.session, {path:item.path, name:item.name, text, page, endPage});
    });
    button.textContent = button.title;
    button.classList.add('mp-quote');
    // Preserve the selection until the click has read it, including on WebKit.
    button.onmousedown = event => {
      const selection = window.getSelection();
      if (wordFrame || (!selection.isCollapsed && area.contains(selection.anchorNode))) event.preventDefault();
    };
    tools.querySelector('.mp-space').after(button);
    syncQuote();
  }
  // Render a static document outside the app's origin. Keep in-page navigation
  // but never follow a link out of the preview or load a remote subresource.
  function htmlPreview(item, text) {
    const doc = document.implementation.createHTMLDocument();
    doc.documentElement.innerHTML = text;
    for (const tag of doc.querySelectorAll('base, meta[http-equiv], link, script, iframe, object, embed')) tag.remove();
    for (const link of doc.querySelectorAll('a, area')) {
      link.removeAttribute('ping');
      link.removeAttribute('target');
      link.removeAttribute('xlink:href');
      if (!link.getAttribute('href')?.startsWith('#')) link.removeAttribute('href');
    }
    const frame = node('iframe','mp-page-html');
    frame.title = item.name;
    frame.setAttribute('sandbox','');
    frame.referrerPolicy = 'no-referrer';
    frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; form-action 'none'"><base href="about:srcdoc">` + doc.documentElement.innerHTML;
    const source = node('pre','mp-document');
    function select(code) {
      if (item.source && !code) item.sourceScroll = area.scrollTop;
      item.source = code;
      if (code && !source.firstChild) source.textContent = text;
      frame.hidden = code;
      source.hidden = !code;
      view.setAttribute('aria-pressed', String(!code));
      raw.setAttribute('aria-pressed', String(code));
      if (code) area.scrollTop = item.sourceScroll || 0;
    }
    const view = control(t('预览','Preview'), null, () => select(false));
    const raw = control(t('源码','Source'), null, () => select(true));
    for (const b of [view,raw]) {
      b.textContent = b.title;
      b.classList.add('mp-mode');
    }
    select(!!item.source);
    tools.prepend(view,raw);
    area.replaceChildren(frame, source);
  }
  function wordOpener(item, signal) {
    const bridge = window.webkit?.messageHandlers?.mioOpenFile;
    if (!['mac','mac-legacy'].includes(item.session.hostId) || !bridge) return;
    const error = node('div','mp-notice',t('系统无法打开，请下载后查看。','Could not open the file. Download it to view.'));
    error.role = 'alert';
    signal.addEventListener('abort', () => error.remove(), {once:true});
    const button = control(t('在系统中打开','Open in default app'), null, async () => {
      error.remove();
      button.disabled = true;
      try {
        await bridge.postMessage({path:item.path, cwd:item.session.cwd, hostId:item.session.hostId});
      } catch {
        if (!signal.aborted) tools.after(error);
      } finally { button.disabled = false; }
    });
    button.textContent = item.type === 'doc' ? button.title : t('系统打开','Open in app');
    button.classList.add('mp-mode');
    return button;
  }
  async function wordPreview(item, url, signal) {
    const opener = wordOpener(item, signal);
    if (item.type === 'doc') {
      const status = node('div','mp-status');
      status.append(DualIcon('file-text',24), node('span','',opener
        ? t('旧版 Word 文档，请在本机打开。','Open this legacy Word document on your computer.')
        : t('旧版 Word 文档，请下载后查看。','Download this legacy Word document to view it.')));
      if (opener) status.append(opener);
      area.replaceChildren(status);
      return;
    }
    if (opener) tools.querySelector('.mp-space').after(opener);
    const [response, {wordReader}] = await Promise.all([fetch(url,{signal}), import('/vendor/docx-preview.js')]);
    if (!response.ok) throw Error('File unavailable');
    const data = await response.arrayBuffer();
    if (signal.aborted) return;

    // Only the parent runs the renderer. The document gets an isolated DOM
    // and selection, no scripts, external resources or navigable links.
    const frame = node('iframe','mp-word');
    frame.title = item.name;
    frame.setAttribute('sandbox','allow-same-origin');
    frame.referrerPolicy = 'no-referrer';
    frame.hidden = true;
    frame.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
      <style>
        body {margin:12px;overscroll-behavior:contain}
        body .docx-wrapper {padding:0;background:none;min-width:max-content}
        body .docx-wrapper>section.docx {width:210mm;box-shadow:0 1px 6px #0002;margin-bottom:12px}
      </style><main></main>`;
    await new Promise(resolve => {
      frame.onload = resolve;
      signal.addEventListener('abort', resolve, {once:true});
      area.append(frame);
    });
    if (signal.aborted) return;
    const view = frame.contentWindow;
    const book = view.document.querySelector('main');
    await wordReader(view).renderAsync(data, book, null, {
      ignoreLastRenderedPageBreak:false, ignoreFonts:true, useBase64URL:true, renderAltChunks:false
    });
    if (signal.aborted) return;
    for (const link of book.querySelectorAll('a')) {
      link.removeAttribute('href');
      link.removeAttribute('xlink:href');
    }
    area.querySelector('.mp-status').remove();
    frame.hidden = false;
    const width = Math.max(...Array.from(book.querySelectorAll('section.docx'), page => page.offsetWidth));
    const resize = () => { book.style.zoom = Math.min(1, (view.document.documentElement.clientWidth - 24) / width) * item.zoom; };
    tools.prepend(...zoom(item, resize));
    const observer = new ResizeObserver(resize);
    observer.observe(frame);
    view.scrollTo(item.wordLeft || 0,item.wordScroll || 0);
    view.addEventListener('keydown', e => { if (e.key === 'Escape') hide(); });
    signal.addEventListener('abort', () => {
      item.wordScroll = view.scrollY;
      item.wordLeft = view.scrollX;
      observer.disconnect();
    }, {once:true});
    return view;
  }
  async function pdf(item, url, signal) {
    const lib = await import('/vendor/pdfjs/pdf.js');
    if (signal.aborted) return;
    lib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.js';
    const task = lib.getDocument({
      url, disableRange:true, useWasm:false, cMapPacked:true,
      cMapUrl:'/vendor/pdfjs/cmaps/', standardFontDataUrl:'/vendor/pdfjs/standard_fonts/',
      wasmUrl:'/vendor/pdfjs/wasm/'
    });
    signal.addEventListener('abort', () => task.destroy(), {once:true});
    const doc = await task.promise;
    const first = await doc.getPage(1);
    if (signal.aborted) return;
    const book = node('div','mp-book');
    const sheet = first.getViewport({scale:1});
    const number = node('input','mp-page');
    number.type = 'number';
    number.min = 1;
    number.max = doc.numPages;
    number.ariaLabel = t('页码','Page');
    let landing;
    function jump(page, keepSelection = false) {
      const i = Math.max(1, Math.min(doc.numPages, Math.round(page)));
      const selection = window.getSelection();
      if (!keepSelection && book.contains(selection.anchorNode)) selection.removeAllRanges();
      number.value = i;
      book.children[i-1].scrollIntoView({block:'start'});
      // A short final page cannot always be aligned with the top edge.
      landing = area.scrollTop;
      locate();
    }
    number.onchange = () => jump(number.valueAsNumber || 1);
    number.onkeydown = e => { if (e.key === 'Enter') number.blur(); };
    const prev = control(t('上一页','Previous page'), 'chevron-up', () => jump(+number.value-1));
    const next = control(t('下一页','Next page'), 'chevron-down', () => jump(+number.value+1));
    const tally = node('span','mp-total','/ '+doc.numPages);
    const visible = new Set(), selected = new Set();
    // PDF.js positions glyphs in page units. Scale that DOM with the sheet,
    // not with the backing canvas's device pixels or its 4096 px limit.
    function textLayer(page, pdfPage, base, scale) {
      page.style.setProperty('--total-scale-factor', scale * base.userUnit);
      if (page.querySelector('.mp-text-layer')) return;
      const container = node('div','mp-text-layer');
      page.append(container);
      const layer = new lib.TextLayer({
        container, viewport:pdfPage.getViewport({scale}), textContentSource:pdfPage.streamTextContent()
      });
      layer.render().catch(() => {
        if (!signal.aborted && container.isConnected) {
          container.remove();
          page.title = t('本页无法选字，仍可引用页码。','Text unavailable. You can still quote the page.');
        }
      });
    }
    const paint = async (page, canvas) => {
      const pdfPage = await doc.getPage(+page.dataset.page);
      if (!canvas.isConnected || signal.aborted) return;
      const base = pdfPage.getViewport({scale:1});
      page.style.aspectRatio = base.width + ' / ' + base.height;
      const cssScale = page.getBoundingClientRect().width / base.width;
      const scale = Math.min(cssScale * devicePixelRatio, 4096 / Math.max(base.height, base.width));
      const viewport = pdfPage.getViewport({scale});
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      await pdfPage.render({canvasContext:canvas.getContext('2d'),viewport}).promise;
      if (canvas.isConnected && !signal.aborted) textLayer(page,pdfPage,base,cssScale);
    };
    function draw(page) {
      const canvas = node('canvas','');
      canvas.ariaLabel = t('第 ','Page ') + page.dataset.page;
      // Redrawing a canvas on zoom must not destroy selected text.
      page.querySelector('canvas')?.remove();
      page.prepend(canvas);
      paint(page,canvas).catch(() => {
        if (!signal.aborted && canvas.isConnected) page.textContent = t('本页无法显示','Cannot display page');
      });
    }
    const inSelection = page => {
      const selection = window.getSelection();
      return !selection.isCollapsed && selection.containsNode(page, true);
    };
    document.addEventListener('selectionchange', () => {
      for (const page of selected) {
        if (!inSelection(page)) {
          selected.delete(page);
          page.replaceChildren();
        }
      }
    }, {signal});
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const page = entry.target;
        if (entry.isIntersecting) {
          selected.delete(page);
          visible.add(page);
          draw(page);
        } else {
          visible.delete(page);
          // Keep only the text touched by a drag across page boundaries.
          if (page.childElementCount && inSelection(page)) {
            selected.add(page);
            page.querySelector('canvas')?.remove();
          } else page.replaceChildren();
        }
      }
      locate();
    }, {root: area, rootMargin:'360px 0px'});
    for (let i = 1; i <= doc.numPages; ++i) {
      const page = node('div','mp-sheet');
      page.dataset.page = i;
      page.style.aspectRatio = sheet.width + ' / ' + sheet.height;
      book.append(page);
      observer.observe(page);
    }
    area.replaceChildren(book);
    const controls = zoom(item, value => {
      book.style.width = value * 100 + '%';
      if (visible.size) jump(+number.value, true);
    });
    tools.prepend(prev,number,tally,next,...controls);
    const locate = () => {
      if (document.activeElement === number) return;
      if (area.scrollTop !== landing) {
        landing = undefined;
        const line = area.getBoundingClientRect().top + Math.min(100, area.clientHeight / 3);
        const page = [...visible].find(el => {
          const r = el.getBoundingClientRect();
          return r.top <= line && r.bottom + 12 > line;
        });
        if (page) number.value = page.dataset.page;
      }
      prev.disabled = +number.value <= 1;
      next.disabled = +number.value >= doc.numPages;
    };
    number.value = Math.min(doc.numPages, item.page || 1);
    if (item.page) {
      const anchor = book.children[+number.value-1];
      area.scrollTop = anchor.offsetTop + item.pageOffset * anchor.offsetHeight;
      landing = area.scrollTop;
    }
    area.addEventListener('scroll', locate, {signal,passive:true});
    let timer;
    let bookWidth = book.clientWidth;
    const resize = new ResizeObserver(() => {
      if (book.clientWidth === bookWidth) return;
      bookWidth = book.clientWidth;
      clearTimeout(timer);
      timer = setTimeout(() => { for (const page of visible.keys()) draw(page); locate(); }, 160);
    });
    resize.observe(book);
    locate();
    signal.addEventListener('abort', () => {
      // Page-relative position survives changes to the panel width.
      const anchor = book.children[+number.value-1];
      if (anchor?.offsetHeight) {
        item.page = +number.value;
        item.pageOffset = (area.scrollTop - anchor.offsetTop) / anchor.offsetHeight;
      }
      observer.disconnect();
      resize.disconnect();
      clearTimeout(timer);
    }, {once:true});
  }

  async function open(ref, fresh = false, fromTab = false) {
    if (!panel) mount();
    root.classList.remove('mbr-front','mch-front');
    if (active && active.key === ref.key && active.url === ref.url && !fresh) {
      (fromTab ? strip.querySelector('[aria-pressed=true]') : area).focus();
      return;
    }
    if (!fromTab && !panel.contains(document.activeElement)) lastFocus = document.activeElement;
    controller?.abort();
    controller = new AbortController();
    const {signal} = controller;
    // The same file can arrive via a transcript, Markdown or a terminal.
    // Share its tab, but rebind all reads and quotes to the latest opener.
    const {hostId, cwd, sessionId, dialogId} = ref.session;
    const path = hostPath({cwd},ref.path).replace(/\\/g,'/').replace(/\/(?:\.\/)+/g,'/');
    const tabKey = /^(?:\/|~\/|[A-Za-z]:\/)/.test(path) ? JSON.stringify([hostId,path]) : ref.key;
    const item = Object.assign(tabs.get(tabKey) || {},ref,{
      session:{hostId,cwd,sessionId,dialogId}, tabKey, location:path, title:hostId+' · '+path
    });
    active = item;
    tabs.set(tabKey,item);
    panel.hidden = false;
    root.classList.add('mp-open');
    renderTabs(fromTab);
    area.className = 'mp-view mp-' + item.type;
    area.replaceChildren(node('div','mp-status', t('正在读取…','Loading…')));
    const download = node('a','mp-icon');
    download.title = t('下载','Download');
    download.ariaLabel = download.title;
    download.href = item.download;
    download.download = item.name;
    download.append(DualIcon('download'));
    const reload = control(t('重新读取','Reload'),'history', () => open(item,true));
    tools.replaceChildren(node('span','mp-space'), reload, download);
    const url = fresh ? buildHostFileUrl(item.session, {path:item.path}, true) + '&refresh=1' : item.url;
    if (!fromTab) area.focus({preventScroll:true});
    try {
      let wordFrame;
      if (item.type === 'image') {
        const image = node('img','mp-original');
        image.alt = item.label;
        image.src = url;
        await image.decode();
        if (signal.aborted) return;
        area.replaceChildren(image);
        const resize = () => {
          const fit = Math.min((area.clientWidth-32) / image.naturalWidth, (area.clientHeight-32) / image.naturalHeight, 1);
          image.style.width = Math.round(image.naturalWidth * fit * item.zoom) + 'px';
        };
        tools.prepend(...zoom(item, resize));
        const observer = new ResizeObserver(resize);
        observer.observe(area);
        signal.addEventListener('abort', () => observer.disconnect(), {once:true});
        image.ondblclick = () => tools.querySelector('.mp-scale').click();
      } else if (item.type === 'pdf') {
        await pdf(item,url,signal);
      } else if (item.type === 'docx' || item.type === 'doc') {
        wordFrame = await wordPreview(item,url,signal);
      } else {
        const result = await fetch(url, {signal});
        if (!result.ok) throw Error('File unavailable');
        const text = await result.text();
        if (signal.aborted) return;
        if (item.type === 'html') htmlPreview(item, text);
        else {
          const content = node(item.type === 'text' ? 'pre' : 'article','mp-document');
          if (item.type === 'markdown') {
            content.classList.add('markdown-body');
            renderMarkdown(content,text,item.session,item.path);
          } else content.textContent = text;
          area.replaceChildren(content);
        }
      }
      if (!signal.aborted) {
        if (item.type !== 'pdf') area.scrollTop = item.scroll || 0;
        area.scrollLeft = item.left || 0;
        // Switching while a file is still loading must not save the zero
        // position of the loading indicator over the last real position.
        signal.addEventListener('abort', () => {
          item.scroll = area.scrollTop;
          item.left = area.scrollLeft;
        }, {once:true});
        addQuote(item, wordFrame);
      }
    } catch {
      if (!signal.aborted) failure(item);
    }
  }
  return {kind, ref, picture, bind, open, openPath, paths, syncQuote, installNoteLinks};
})();
