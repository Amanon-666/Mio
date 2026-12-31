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
  const seen = new Map();
  const sourceExtensions=('c cc cpp h hpp cs go java kt mjs cjs mts cts rs rb php pl lua dart swift scala sql tex r tsv htm '+
    'vue svelte scss sass less graphql proto conf cfg gradle cmake zsh fish').split(' ');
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
    const checkOriginal = session.hostId === 'mac' && path.startsWith('/');
    const url = inline => !checkOriginal && cached.cached && cached.fileId
      ? buildReceivedFileUrl(cached, inline) : buildHostFileUrl(session, {path}, inline);
    const name = basename(file.path) || file.name;
    const {hostId, sessionId, dialogId, cwd} = session;
    const item = {
      session:{hostId, sessionId, dialogId, cwd}, path, name, label: label || name, type: kind(cached),
      key: JSON.stringify([hostId, sessionId, dialogId, cwd, path]),
      url: url(true), download: url(false)
    };
    // The open menu offers what the conversation has already mentioned.
    if (item.type) {
      seen.delete(item.key);
      seen.set(item.key, item);
      if (seen.size > 240) seen.delete(seen.keys().next().value);
    }
    return item;
  }
  // One spelling per file, whatever wrote the link.
  function place(cwd, path) {
    return hostPath({cwd},path).replace(/\\/g,'/').replace(/\/(?:\.\/)+/g,'/');
  }
  // One icon per sort of file, for the tabs, the open menu and the file list.
  const looks = [
    ['image', /^(?:heic|tiff?|bmp|svg|psd|ai|ico)$/], ['pdf', /^pdf$/], ['word', /^(?:docx?|odt|rtf|pages)$/],
    ['table', /^(?:csv|tsv|xlsx?|numbers|ods)$/], ['slides', /^(?:pptx?|key|odp)$/], ['html', /^html?$/],
    ['', /^(?:txt|log|tex)$/]
  ];
  const drawn = {
    image:'<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/>',
    table:'<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18M3 15h18M12 9v12"/>'
  };
  function glyph(path, size = 16) {
    const ext = fileExtension(path), type = kind({path});
    const look = type === 'image' ? type : looks.find(([, match]) => match.test(ext))?.[0] ?? (type === 'text' ? 'code' : '');
    const svg = DualIcon({html:'globe', code:'code-xml', slides:'panels-top-left'}[look] || 'file-text', size);
    if (drawn[look]) svg.innerHTML = drawn[look];
    if (look) svg.dataset.look = look;
    return svg;
  }
  // A name too long for its place loses its middle: numbered drafts and
  // chapters share a beginning, and differ at the end.
  function nameParts(name) {
    const text = [...name], box = node('span','mp-name');
    const tail = (name.match(/\.[a-z0-9]{1,6}$/i)?.[0].length || 2) + 2;
    if (text.length > 9) box.append(node('span','',text.slice(0,-tail).join('')), node('span','',text.slice(-tail).join('')));
    else box.textContent = name;
    return box;
  }
  // Use the same distinguishing folders in the pool and the open tabs.
  function distinctPath(path, peers) {
    const parts = path.split('/');
    let name = parts.pop();
    while (parts.length && peers.some(other => other !== path && other.endsWith('/' + name)))
      name = parts.pop() + '/' + name;
    return name;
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
    path = normalizeRemoteFilePath(path).replace(/:\d+(?:[:-]\d+)?$/, '');
    if (/^[a-z][a-z0-9+.-]*:/i.test(path) && !/^[a-z]:[\\/]/i.test(path)) return '';
    if (!path || /^(?:~[\\/]|[\\/]|[A-Za-z]:[\\/])/.test(path)) return path;
    return parent.slice(0, Math.max(parent.lastIndexOf('/'), parent.lastIndexOf('\\')) + 1) + path;
  }
  // "board.js:443", "board.js:443:8", "board.js#L443-L450".
  const lineOf = raw => Number(/(?::|#L)(\d+)(?:[:-]L?\d+)?$/.exec(String(raw).trim())?.[1]) || undefined;
  // Match the same extensions the reader can actually open. Offsets refer
  // to the original text, before URL decoding or resolving a relative path.
  // A stack trace puts the place in brackets, which are not part of it.
  let pathPattern;
  function* paths(text) {
    if (!pathPattern) {
      const ext=[...IMAGE_FILE_EXTENSIONS,...TEXT_FILE_EXTENSIONS,...sourceExtensions,'mdx','pdf','docx','doc'].join('|');
      const prefix=/(?:^|[\s（【「《(<\[=:："'“‘\x60，、。；])/;
      const rooted=/(?:(?:file:\/\/(?:localhost)?|remote-codex-file:|~|\.\.?|[a-z]:)?[\\/]|[^\s"'“”‘’<>|\\/:：\x60，、；]+[\\/]|(?<=["'“‘\x60]))[^"'\x60<>|“”‘’\r\n，、；]*?/;
      const bare=/[^\s"'\x60<>|“”‘’():：\[\]，、。；]+?/;
      pathPattern=new RegExp(prefix.source+'((?![(（\\[【「《<])(?:'+rooted.source+'|'+bare.source+')\\.(?:'+ext+')(?![\\w\\\\/]|\\.\\w)(?::\\d+(?:[:-]\\d+)?)?)','gi');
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
    open({...ref(session, {path}, label), line:lineOf(raw)});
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
    // A file handoff starts with its own paragraph of quoted paths.
    // Only change the presentation; copying still uses the original message.
    const first = body.firstElementChild;
    const intro = first?.tagName==='BLOCKQUOTE' ? first.nextElementSibling : first;
    if (!parent && intro?.tagName==='P' && intro.firstChild?.nodeValue?.startsWith('「/')) {
      const paths=[...intro.textContent.matchAll(/「(\/[^」\n]+)」/g)].map(m=>m[1]);
      if(paths.length && paths.every(path=>kind({path})) &&
         paths.map(path=>'「'+path+'」').join('')===intro.textContent.replace(/\n/g,'')) {
        intro.replaceChildren(...paths.flatMap((path,i)=>{
          const link=node('a','',basename(path));
          link.dataset.mioLink=encodeURIComponent(path);
          return i?[' · ',link]:[link];
        }));
      }
    }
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
          await open({...item, line:lineOf(raw)});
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
  let panel, strip, more, list, finder, choices, wide, tools, area, slot, active, controller, pressedOpen = false;
  function mount() {
    panel = node('aside', 'mp-panel');
    panel.dataset.i18nSkip = '';
    panel.setAttribute('aria-label', t('文件预览','File preview'));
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
    more = control(t('打开或切换文件','Open or switch file'),'plus', showList);
    more.ariaHasPopup = 'dialog';
    more.ariaExpanded = 'false';
    more.classList.add('mp-more');
    // An outside press closes the list before the click arrives here.
    more.onpointerdown = () => { pressedOpen = list.matches(':popover-open'); };
    list = node('div','mp-list');
    list.popover = 'auto';
    list.role = 'dialog';
    list.ariaLabel = more.title;
    list.onkeydown = listKeys;
    list.ontoggle = () => {
      const shown = list.matches(':popover-open');
      more.ariaExpanded = String(shown);
      if (!shown) choices.replaceChildren();
    };
    finder = node('input','mp-find');
    finder.type = 'text';
    finder.autocomplete = 'off';
    finder.spellcheck = false;
    finder.placeholder = finder.ariaLabel = t('文件名，或粘贴路径','File name, or paste a path');
    finder.oninput = fillList;
    choices = node('div','mp-choices');
    list.append(finder, choices);
    picker.append(more, list);
    wide = control('', 'maximize-2', () => widen(!root.classList.contains('mp-wide')));
    widen(false);
    tools = node('div','mp-tools');
    area = node('div','mp-view');
    area.tabIndex = 0;
    slot = node('div','mp-content');
    area.append(slot);
    header.append(strip, picker, wide);
    panel.append(header, tools, area);
    if (MioFileActions.available()) MioFiles.attach({panel,header,tools,area});
    area.addEventListener('click', async e => {
      const button = e.target.closest('[data-copy-text]');
      if (!button) return;
      try { await copyTextToClipboard(button.dataset.copyText); flashCopyButton(button); }
      catch (err) { reportError(err); }
    });
  }
  function showFiles() {
    if (!panel) mount();
    if (!active) renderTabs();
    MioSide.present('files',panel);
  }
  // Once the column is hidden even the height of a PDF sheet reads as zero.
  // Capture the visible document before switching files or leaving the column.
  function bookmark() {
    if (!active || !area.clientHeight || area.querySelector('.mp-status')) return;
    active.scroll = area.scrollTop;
    active.left = area.scrollLeft;
    const word = area.querySelector('.mp-word')?.contentWindow;
    if (word) {
      active.wordScroll = word.scrollY;
      active.wordLeft = word.scrollX;
    }
    const page = tools.querySelector('.mp-page')?.valueAsNumber;
    const anchor = page && area.querySelector('.mp-sheet[data-page="'+page+'"]');
    if (anchor?.offsetHeight) {
      active.page = page;
      active.pageOffset = (area.scrollTop - anchor.offsetTop) / anchor.offsetHeight;
    }
  }
  // Changing side tabs preserves the document. Closing releases the reader.
  function release() {
    if (!panel) return;
    list.hidePopover();
    controller?.abort();
    window.MioFiles?.dismiss();
    releasePreview();
    controller = null;
    active = null;
    slot.replaceChildren();
    tools.replaceChildren();
    strip.replaceChildren();
    widen(false);
  }
  // Reading takes the whole window and leaves the layout beneath untouched,
  // so coming back moves nothing in the conversation.
  function widen(on) {
    root.classList.toggle('mp-wide', on);
    window.MioFiles?.layout();
    wide.title = wide.ariaLabel = on ? t('收回侧边','Back to the side') : t('展开阅读','Read full width');
    wide.replaceChildren(DualIcon(on ? 'minimize-2' : 'maximize-2', 15));
  }
  function back() {
    if (root.classList.contains('mp-wide')) widen(false);
    else MioSide.close();
  }
  function closeTab(item) {
    const index = [...tabs.keys()].indexOf(item.tabKey);
    tabs.delete(item.tabKey);
    releasePreview(item);
    if (!tabs.size) {
      if (!MioFileActions.available()) return MioSide.close();
      release();
      return MioFiles.show();
    }
    if (item === active) open([...tabs.values()][Math.max(0,index-1)],false,true);
    else renderTabs(true);
  }
  function tabKeys(e) {
    const buttons = [...strip.querySelectorAll('.mp-pick')];
    const i = buttons.indexOf(e.target);
    if (i < 0 || e.altKey || e.metaKey || e.ctrlKey) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      return closeTab([...tabs.values()][i]);
    }
    const n = buttons.length;
    const index = {Home:0, End:n-1, ArrowLeft:(i+n-1)%n, ArrowRight:(i+1)%n}[e.key];
    if (index == null) return;
    e.preventDefault();
    buttons[index].click();
  }
  function listKeys(e) {
    if (e.isComposing || e.keyCode === 229) return;
    const rows = [...choices.querySelectorAll('.mp-choice')];
    if (e.key === 'Enter' && e.target === finder) {
      e.preventDefault();
      if (finder.value.trim()) rows[0]?.click();
      return;
    }
    const step = {ArrowDown:1, ArrowUp:-1}[e.key];
    if (!step || !rows.length) return;
    e.preventDefault();
    const next = rows.indexOf(e.target) + step;
    (next < 0 ? finder : rows[Math.min(rows.length-1, next)]).focus();
  }
  function showList() {
    const close = pressedOpen || list.matches(':popover-open');
    pressedOpen = false;
    if (close) return list.hidePopover();
    finder.value = '';
    fillList();
    list.showPopover({source:more});
    const rect = more.getBoundingClientRect();
    list.style.top = rect.bottom + 6 + 'px';
    list.style.left = Math.max(12, Math.min(rect.left - 6, innerWidth - list.offsetWidth - 12)) + 'px';
    finder.focus();
  }
  function fillList() {
    const query = finder.value.trim();
    const words = query.toLowerCase().split(/\s+/);
    const match = item => {
      const path = item.path.toLowerCase();
      const location = (item.location || place(item.session.cwd,item.path)).toLowerCase();
      return words.every(word => path.includes(word) || location.includes(word));
    };
    const session = active?.session || MioFileActions.session() || {hostId:'mac'};
    // A Codex transcript carries the session ID. Opening the same file
    // through the project list also supplies its conversation ID.
    const belongs = other => {
      if (session.hostId !== other.hostId) return false;
      if (session.sessionId || other.sessionId) return session.sessionId === other.sessionId;
      if (session.dialogId || other.dialogId) return session.dialogId === other.dialogId;
      return session.cwd === other.cwd;
    };
    const current = [...tabs.values()];
    const shown = new Set(current.filter(item => item.session.hostId === session.hostId).map(item => item.location));
    const mentioned = [];
    for (const item of [...seen.values()].reverse()) {
      const {session} = item;
      if (!belongs(session) || !match(item)) continue;
      const location = place(session.cwd, item.path);
      if (shown.has(location)) continue;
      shown.add(location);
      mentioned.push({item, name:item.name, location});
      if (mentioned.length === (query ? 30 : 8)) break;
    }
    const opened = current.filter(match).map(item => ({item, name:item.caption, location:item.location, tab:true}));
    choices.replaceChildren();
    function section(title, rows) {
      if (!rows.length) return;
      choices.append(node('div','mp-label',title));
      for (const {item, name, location, tab} of rows) {
        const choice = row(name, folder(location, item.session.cwd), glyph(item.path), () => open(item,false,!!tab));
        choice.title = location;
        if (tab) choice.setAttribute('aria-pressed', String(active === item));
      }
    }
    function row(name, note, icon, run) {
      const choice = control(name, null, () => { list.hidePopover(); run(); });
      choice.className = 'mp-choice';
      choice.append(icon, node('span','',name));
      if (note) choice.append(node('small','',note));
      choices.append(choice);
      return choice;
    }
    const picker = window.webkit?.messageHandlers?.mioChooseFiles;
    if (!query && picker) row(t('选择本机文件…','Choose local files…'), '⌘O', DualIcon('folder',16), () => picker.postMessage({}));
    section(t('这段对话里的文件','Files in this conversation'), mentioned);
    if (!active || opened.length > 1 || query) section(t('已打开','Open files'), opened);
    // Typing a path opens it on the same host as the file being read.
    const path = query && localPath(query);
    if (path && kind({path}) && !shown.has(place(session.cwd, path)))
      row(t('打开 ','Open ') + query, '', glyph(path), () => openPath(session, query));
    if (!choices.childElementCount) choices.append(node('p','mp-hint', query
      ? t('没有匹配的文件，可以粘贴完整路径','No matching file. Paste its full path to open it.')
      : t('还没有提到过文件','Files mentioned in the conversation appear here.')));
  }
  function folder(location, cwd) {
    const base = cwd?.replace(/\\/g,'/').replace(/\/+$/,'');
    const inside = base && location.startsWith(base + '/');
    const parts = (inside ? base.split('/').at(-1) + location.slice(base.length) : location).split('/').slice(0,-1).filter(part => part && part !== '.');
    return (parts.length > 3 ? ['…', ...parts.slice(-2)] : parts).join(' / ');
  }
  function pathButton(item) {
    const dir = folder(item.location, item.session.cwd);
    const button = control(t('复制路径','Copy path'), null, async () => {
      try {
        await copyTextToClipboard(item.location);
        button.dataset.copied = t('已复制路径','Path copied');
        setTimeout(() => delete button.dataset.copied, 1300);
      } catch (err) { reportError(err); }
    });
    // Page, zoom and quote controls are placed around this flexible slot.
    button.className = 'mp-space mp-path';
    button.title = item.title + '\n' + t('点按复制路径','Click to copy the path');
    if (dir) button.append(node('span','mp-dir',dir), node('i','','/'));
    button.append(node('span','mp-file',item.name));
    return button;
  }
  function markDraft(item, dirty) {
    if (item.dirty === dirty) return;
    item.dirty = dirty;
    const index = [...tabs.keys()].indexOf(item.tabKey);
    const tab = strip.children[index];
    if (tab) tab.classList.toggle('mp-dirty', dirty);
  }
  function renderTabs(focus) {
    list.hidePopover();
    strip.replaceChildren();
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
        caption = distinctPath(item.location, local.map(other => other.location));
        if (local.length !== peers.length) caption = item.session.hostId+' · '+caption;
      }
      item.caption = caption;
      const tab = node('div', item.dirty ? 'mp-tab mp-dirty' : 'mp-tab');
      const pick = control(caption, null, () => open(item,false,true));
      pick.title = item.title;
      pick.className = 'mp-pick';
      pick.append(glyph(item.path, 15), nameParts(caption));
      tab.onauxclick = e => { if (e.button === 1) { e.preventDefault(); closeTab(item); } };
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
    if (!current) return;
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
  const lines = () => area.querySelector('.mio-lines:not([hidden])');
  function unreadable(item) {
    const status = node('div','mp-status');
    status.append(glyph(item.path,24),node('span','',item.missing
      ? t('文件不在原处。','File no longer at this location.')
      : t('这种格式不能预览，可以下载','Preview unavailable. Download the original to view it.')));
    slot.replaceChildren(status);
  }
  function failure(item) {
    const status = node('div', 'mp-status');
    const retry = control(t('重新读取','Try again'), null, () => open(item, true));
    retry.textContent = retry.title;
    const message = item.type === 'docx'
      ? t('无法预览这份 Word 文档，请下载后查看。','Unable to preview this Word document. Download it to view.')
      : t('打不开，文件可能移动了，或主机不在线','Check the file location and host connection.');
    status.append(DualIcon('file-text',24), node('span','',message),retry);
    slot.replaceChildren(status);
  }
  // Read one field at the cursor, including quoted line breaks. A damaged
  // record or a large grid stays in the existing plain-text reader.
  function csvTable(text) {
    if (!text || text.length > 512 * 1024 || text.includes('\0')) return;
    const field = /(?:"([^"]*(?:""[^"]*)*)"|([^",\r\n]*))(,|\r\n?|\n|$)/y;
    const rows = [];
    let row = [], cells = 0;
    for (;;) {
      const match = field.exec(text);
      if (!match || ++cells > 10000 || row.length >= 128 || rows.length > 2000) return;
      row.push(match[1] === undefined ? match[2] : match[1].replaceAll('""','"'));
      if (match[3] === ',') continue;
      if (rows.length && row.length !== rows[0].length) return;
      rows.push(row);
      if (field.lastIndex === text.length) break;
      row = [];
    }
    const table = node('table','mp-csv');
    const head = table.createTHead(), body = table.createTBody();
    rows.forEach((values,i) => {
      const line = (i ? body : head).insertRow();
      for (const value of values) {
        const cell = node(i ? 'td' : 'th','',value);
        if (!i) cell.scope = 'col';
        line.append(cell);
      }
    });
    return table;
  }
  function syncQuote() {
    window.MioFiles?.changed();
    const button = panel?.querySelector('.mp-quote');
    if (!button || !active) return;
    const session = MioFileActions.destination({host:active.session.hostId}) || active.session;
    const target = window.MioTalk?.quoteTarget(session);
    button.hidden = !target;
    if (!target) return;
    button.session = session;
    const to = target.name ? '「'+target.name+'」' : '当前对话';
    button.title = t('引用到'+(target.side||'')+to+'，未选中文字时引用整份文件',
      'Quote the selection or the whole file in '+(target.name||'this conversation'));
  }
  function addQuote(item, wordFrame) {
    const button = control(t('引用','Quote'), null, () => {
      const selection = (wordFrame || window).getSelection();
      const range = selection.rangeCount && selection.getRangeAt(0);
      const text = !['image','doc'].includes(item.type) && range && !range.collapsed && (wordFrame || area.contains(range.commonAncestorContainer))
        ? selection.toString().trim() : '';
      let page, endPage;
      if (item.type === 'pdf' && text) {
        const layers = [...area.querySelectorAll('.mp-text-layer')].filter(el => range.intersectsNode(el));
        page = layers.length ? +layers[0].parentElement.dataset.page : tools.querySelector('.mp-page').valueAsNumber;
        if (layers.length > 1) endPage = +layers.at(-1).parentElement.dataset.page;
      }
      MioFileActions.quote(button.session,item.location,{name:item.name,text,page,endPage});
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
  function htmlFrame(item, text) {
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
    return frame;
  }
  function htmlPreview(item, signal, saved) {
    // An opaque sandbox cannot expose its scroll position to the app.
    // Keep the frame connected while its tab is cached, without granting
    // scripts or same-origin access to the document.
    const {frame,text} = saved;
    if (!frame.isConnected) {
      area.append(frame);
      if (text.length <= 1024 * 1024) retain(item,saved);
    }
    signal.addEventListener('abort', () => {
      if (views.has(item)) frame.hidden = true;
      else frame.remove();
    }, {once:true});
    const source = node('pre','mp-document');
    let paint;
    function select(code) {
      if (item.source && !code) item.sourceScroll = area.scrollTop;
      item.source = code;
      // Leaving the source stops its colouring, coming back starts it again.
      if (!code && paint) {paint.stopped = true;paint = null;source.replaceChildren()}
      if (code && !paint) {
        const mine = paint = {stopped:false,get aborted() {return signal.aborted || this.stopped}};
        MioCode.file(source,text,item.path,mine);
      }
      frame.hidden = code;
      source.hidden = !code;
      view.setAttribute('aria-pressed', String(!code));
      raw.setAttribute('aria-pressed', String(code));
      if (code) area.scrollTop = item.sourceScroll || 0;
    }
    const [view,raw] = modes(select);
    slot.replaceChildren(source);
    select(!!item.source);
    tools.prepend(view,raw);
  }
  // What the file looks like, and what is written in it.
  function modes(select, code) {
    return [[t('预览','Preview'),false],[t('源码','Source'),true]].map(([name,value]) => {
      const b = control(name, null, () => select(value));
      b.textContent = name;
      b.classList.add('mp-mode');
      b.setAttribute('aria-pressed', String(value === !!code));
      return b;
    });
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
  // Only open tabs can retain a view. Bound the DOM as well as its text:
  // a small Markdown source may expand into thousands of highlighted spans.
  const views = new Map();
  let loadedPdf;
  function forget(item) {
    views.get(item)?.frame?.remove();
    views.delete(item);
  }
  function releasePreview(item) {
    if (item) forget(item);
    else for (const tab of views.keys()) forget(tab);
    if (loadedPdf && (!item || loadedPdf.item === item)) {
      loadedPdf.task.destroy();
      loadedPdf = null;
    }
  }
  function remember(item, content) {
    // Never pin decoded images, remote resources or nested documents.
    if (content.querySelector('img,svg image,iframe,[data-mio-math]:not([data-mio-tex])')) return;
    if (content.getElementsByTagName('*').length > 3000 || content.innerHTML.length > 1024 * 1024) return;
    // Keep DOM nodes inside a record. A table has its own string-valued
    // 'frame' property, unrelated to the iframe retained for an HTML page.
    retain(item, {content, source:item.source});
  }
  function retain(item, view) {
    views.delete(item);
    if (views.size === 3) forget(views.keys().next().value);
    views.set(item, view);
  }
  function reuse(item) {
    const view = views.get(item);
    if (view) retain(item, view);
    return view;
  }
  async function wordPreview(item, url, signal) {
    const opener = wordOpener(item, signal);
    if (item.type === 'doc') {
      const status = node('div','mp-status');
      status.append(DualIcon('file-text',24), node('span','',opener
        ? t('旧版 Word 文档，请在本机打开。','Open this legacy Word document on your computer.')
        : t('旧版 Word 文档，请下载后查看。','Download this legacy Word document to view it.')));
      if (opener) status.append(opener);
      slot.replaceChildren(status);
      return;
    }
    if (opener) tools.querySelector('.mp-space').after(opener);
    const saved = reuse(item)?.content;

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
      slot.append(frame);
    });
    if (signal.aborted) return;
    const view = frame.contentWindow;
    const book = saved || view.document.querySelector('main');
    if (saved) view.document.body.replaceChildren(book);
    else {
      const [response, {wordReader}] = await Promise.all([fetch(url,{signal}), import('/vendor/docx-preview.js')]);
      if (!response.ok) throw Error('File unavailable');
      const data = await response.arrayBuffer();
      if (signal.aborted) return;
      await wordReader(view).renderAsync(data, book, null, {
        ignoreLastRenderedPageBreak:false, ignoreFonts:true, useBase64URL:true, renderAltChunks:false
      });
      if (signal.aborted) return;
      for (const link of book.querySelectorAll('a')) {
        link.removeAttribute('href');
        link.removeAttribute('xlink:href');
      }
      if (data.byteLength <= 2 * 1024 * 1024) remember(item,book);
    }
    area.querySelector('.mp-status').remove();
    frame.hidden = false;
    const width = Math.max(...Array.from(book.querySelectorAll('section.docx'), page => page.offsetWidth));
    const resize = () => { book.style.zoom = Math.min(1, (view.document.documentElement.clientWidth - 24) / width) * item.zoom; };
    tools.prepend(...zoom(item, resize));
    const observer = new ResizeObserver(resize);
    observer.observe(frame);
    view.scrollTo(item.wordLeft || 0,item.wordScroll || 0);
    view.addEventListener('keydown', e => { if (e.key === 'Escape') back(); });
    signal.addEventListener('abort', () => {
      observer.disconnect();
      // Move the sanitized tree to an inert document, never the app DOM.
      // Drop the frame and its Window rather than keeping hidden viewers.
      if (views.has(item)) document.implementation.createHTMLDocument().adoptNode(book);
    }, {once:true});
    return view;
  }
  function pdfSource(lib, item, url) {
    if (loadedPdf?.item === item) return loadedPdf;
    if (loadedPdf) releasePreview(loadedPdf.item);
    lib.GlobalWorkerOptions.workerSrc = '/vendor/pdfjs/pdf.worker.js';
    const task = lib.getDocument({
      url, disableRange:true, useWasm:false, cMapPacked:true,
      cMapUrl:'/vendor/pdfjs/cmaps/', standardFontDataUrl:'/vendor/pdfjs/standard_fonts/',
      wasmUrl:'/vendor/pdfjs/wasm/'
    });
    const source = {item, task};
    task.onProgress = ({loaded,total}) => {
      source.complete = loaded > 0 && loaded === total && loaded <= 64 * 1024 * 1024;
    };
    loadedPdf = source;
    return source;
  }
  async function pdf(item, url, signal) {
    const lib = await import('/vendor/pdfjs/pdf.js');
    if (signal.aborted) return;
    const source = pdfSource(lib,item,url);
    signal.addEventListener('abort', () => {
      if (loadedPdf === source && !(source.ready && source.complete)) releasePreview(item);
    }, {once:true});
    const doc = await source.task.promise;
    const first = await doc.getPage(1);
    if (signal.aborted) return;
    source.ready = true;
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
    const textLayers = new Map();
    function textLayer(page, pdfPage, base, scale) {
      page.style.setProperty('--total-scale-factor', scale * base.userUnit);
      if (page.querySelector('.mp-text-layer')) return;
      const container = node('div','mp-text-layer');
      page.append(container);
      const layer = new lib.TextLayer({
        container, viewport:pdfPage.getViewport({scale}), textContentSource:pdfPage.streamTextContent()
      });
      textLayers.set(page,layer);
      layer.render().then(() => {
        if (textLayers.get(page) === layer) textLayers.delete(page);
      }, () => {
        if (textLayers.get(page) !== layer) return;
        textLayers.delete(page);
        if (!signal.aborted && container.isConnected) {
          container.remove();
          page.title = t('本页无法选字，可以引用整份文件。','Text unavailable. You can still reference the entire file.');
        }
      });
    }
    function clearText(page) {
      const layer = textLayers.get(page);
      textLayers.delete(page);
      layer?.cancel();
      page.replaceChildren();
    }
    const renders = new Map();
    function unpaint(page) {
      const work = renders.get(page);
      if (work) {
        work.render?.cancel();
        work.pdfPage.cleanup();
        renders.delete(page);
      }
      const canvas = page.querySelector('canvas');
      if (canvas) {
        canvas.remove();
        canvas.width = canvas.height = 0;
      }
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
      const work = {pdfPage, render:pdfPage.render({canvasContext:canvas.getContext('2d'),viewport})};
      renders.set(page,work);
      await work.render.promise;
      work.render = null;
      if (canvas.isConnected && !signal.aborted) textLayer(page,pdfPage,base,cssScale);
    };
    function draw(page) {
      const canvas = node('canvas','');
      canvas.ariaLabel = t('第 ','Page ') + page.dataset.page;
      // Redrawing a canvas on zoom must not destroy selected text.
      unpaint(page);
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
          clearText(page);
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
          unpaint(page);
          // Keep only the text touched by a drag across page boundaries.
          if (page.childElementCount && inSelection(page)) selected.add(page);
          else clearText(page);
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
    slot.replaceChildren(book);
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
      observer.disconnect();
      resize.disconnect();
      clearTimeout(timer);
      for (const page of visible) unpaint(page);
      for (const page of textLayers.keys()) clearText(page);
    }, {once:true});
  }

  // Finder selections are preview references. They never enter the composer
  // or a remote host. Only the visible file needs a read.
  function openLocal(paths) {
    const files = paths.filter(path => kind({path})).map(path =>
      ref({hostId:'mac',cwd:path.slice(0,path.lastIndexOf('/')) || '/'}, {path}));
    if (files.length) open(files[0], false, false, files.slice(1));
    if (files.length !== paths.length)
      reportError(new Error(t('跳过了不能预览的文件','Unsupported files were skipped.')));
  }
  function register(ref, fresh) {
    // The same file can arrive via a transcript, Markdown or a terminal.
    // Share its tab, but rebind all reads and quotes to the latest opener.
    const {hostId, cwd, sessionId, dialogId} = ref.session;
    const path = place(cwd, ref.path);
    const tabKey = /^(?:\/|~\/|[A-Za-z]:\/)/.test(path) ? JSON.stringify([hostId,path]) : ref.key;
    const previous = tabs.get(tabKey);
    if (previous?.mustReload) fresh = true;
    if (previous && (fresh || previous.key !== ref.key || previous.url !== ref.url || previous.type !== ref.type)) {
      releasePreview(previous);
    }
    const item = Object.assign(previous || {},ref,{
      session:{hostId,cwd,sessionId,dialogId}, tabKey, location:path, title:hostId+' · '+path
    });
    tabs.set(tabKey,item);
    if (fresh) {
      delete item.diskStamp;
      // Reloading a received file can replace its old file ID on the relay.
      item.url = buildHostFileUrl(item.session, {path:item.path}, true);
      item.download = buildHostFileUrl(item.session, {path:item.path}, false);
    }
    return item;
  }
  async function open(ref, fresh = false, fromTab = false, additional = []) {
    if (!panel) mount();
    MioSide.present('files',panel);
    // A line is a place in the source, also of a page that is shown rendered.
    if (ref.line && ['markdown','html'].includes(ref.type)) ref = {...ref, source:true};
    if (!additional.length && active && !active.mustReload && !fresh &&
        active.key === ref.key && active.url === ref.url && active.type === ref.type &&
        (active.type !== 'record' || active.missing === ref.missing) && (!ref.line || lines())) {
      window.MioFiles?.read();
      if (ref.line) MioCode.reveal(lines(), ref.line);
      (fromTab ? strip.querySelector('[aria-pressed=true]') : area).focus();
      return;
    }
    bookmark();
    controller?.abort();
    controller = new AbortController();
    const {signal} = controller;
    const item = active = register(ref, fresh);
    if (item.mustReload) { fresh = true; delete item.mustReload; }
    // The view kept for this tab may be the other one, or a table.
    if (views.has(item) && item.type !== 'html' && (item.line || !!views.get(item).source !== !!item.source)) releasePreview(item);
    for (const file of additional) register(file, false);
    window.MioFiles?.read(item,signal);
    renderTabs(fromTab);
    area.className = 'mp-view mp-' + item.type;
    slot.replaceChildren(node('div','mp-status', t('正在读取…','Loading…')));
    const download = node('a','mp-icon');
    download.title = t('下载','Download');
    download.ariaLabel = download.title;
    download.href = item.download;
    download.download = item.name;
    download.append(DualIcon('download'));
    if (!fromTab) area.focus({preventScroll:true});
    if (item.type === 'record') {
      tools.replaceChildren(pathButton(item));
      if (!item.missing) {
        tools.append(download);
        addQuote(item);
      }
      unreadable(item);
      return MioFiles.preview(item,signal);
    }
    const reload = control(t('重新读取','Reload'),'rotate-ccw', async () => {
      await open(item,true);
      if (item===active && !area.querySelector('.mp-status')) {
        const done=tools.querySelector('.mp-reload');
        if (!done) return;
        done.replaceChildren(DualIcon('check',15));
        setTimeout(()=>done.replaceChildren(DualIcon('rotate-ccw',15)),1200);
      }
    });
    reload.classList.add('mp-reload');
    tools.replaceChildren(pathButton(item), reload, download);
    const url = fresh ? item.url + '&refresh=1' : item.url;
    try {
      let wordFrame;
      if (item.type === 'image') {
        const image = node('img','mp-original');
        image.alt = item.label;
        image.src = url;
        await image.decode();
        if (signal.aborted) return;
        slot.replaceChildren(image);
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
      } else if (views.has(item)) {
        if (item.type === 'html') htmlPreview(item,signal,reuse(item));
        else slot.replaceChildren(reuse(item).content);
      } else {
        const result = await fetch(url, {signal});
        if (!result.ok) throw Error('File unavailable');
        const text = await result.text();
        if (signal.aborted) return;
        if (item.type === 'html') htmlPreview(item,signal,{frame:htmlFrame(item,text),text});
        else {
          if (item.type === 'text' && text.includes('\0')) return unreadable(item);
          const table = !item.line && fileExtension(item.path) === 'csv' && csvTable(text);
          const rendered = item.type === 'markdown' && !item.source;
          const content = table || node(rendered ? 'article' : 'pre','mp-document');
          if (rendered) {
            content.classList.add('markdown-body');
            const before = window.DOMPurify?.removed;
            renderMarkdown(content,text,item.session,item.path);
            // The per-render diagnostic list can pin the entire detached
            // input tree after sanitization, even for an uncached document.
            if (window.DOMPurify?.removed !== before) DOMPurify.removed.length = 0;
          } else if (!table) MioCode.file(content,text,item.path,signal);
          slot.replaceChildren(content);
          // Count expanded math and highlighted code when we leave the tab.
          if (text.length <= 128 * 1024) signal.addEventListener('abort', () => {
            if (tabs.has(item.tabKey)) remember(item,content);
          }, {once:true});
        }
      }
      if (!signal.aborted) {
        if (item.type !== 'pdf') {
          area.scrollTop = item.readFraction==null ? item.scroll||0 : item.readFraction*(area.scrollHeight-area.clientHeight);
          delete item.readFraction;
        }
        area.scrollLeft = item.left || 0;
        if (item.type === 'markdown') tools.prepend(...modes(code => {
          if (code === !!item.source) return;
          item.source = code;
          item.readFraction = area.scrollTop/Math.max(1, area.scrollHeight-area.clientHeight);
          open(item, true);
        }, item.source));
        if (item.line && lines()) MioCode.reveal(lines(), item.line);
        delete item.line;
        addQuote(item, wordFrame);
        window.MioFiles?.preview(item,signal);
      }
    } catch {
      if (!signal.aborted) failure(item);
    }
  }
  MioSide.register('files', {
    enabled: () => MioFileActions.available() || !!active,
    open(from) {
      if (!panel || !active) return MioFiles.show();
      MioSide.present('files',panel,from);
      MioFiles.layout();
      syncQuote();
    },
    suspend() {
      bookmark();
      window.MioFiles?.suspend();
      widen(false);
    },
    follow: syncQuote, release
  });
  return {kind, glyph, nameParts, distinctPath, ref, picture, bind, open, openLocal, openPath, paths, syncQuote, installNoteLinks, showFiles,
    markDraft,
    // The open document counts as a tab only while its column shows it.
    closeTab:()=>{
      if (!panel || !active) return false;
      closeTab(active);
      return true;
    },
    stepTab:by=>{
      if (!active || tabs.size < 2) return false;
      const all = [...tabs.values()];
      open(all[(all.indexOf(active)+by+all.length)%all.length],false,true);
      return true;
    },
    returnToDesk:()=>{if (panel) widen(false)}};
})();
