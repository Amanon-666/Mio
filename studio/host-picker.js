// The same change event still owns host verification, history and project roots.
window.MioHosts = (() => {
  const select = document.getElementById('host-switcher');
  const row = select.closest('.host-switcher-row');
  const button = document.getElementById('host-switcher-button');
  const menu = document.getElementById('host-switcher-menu');
  const remote = new URLSearchParams(location.search).get('mio') === 'remote';
  const make = (name, text = '') => {
    const node = document.createElement('span');
    node.className = 'mio-host-' + name;
    node.textContent = text;
    return node;
  };
  const kind = h => h.hostId === 'mac-legacy' ? 'history' : h.platform === 'linux' ? 'server' :
    h.platform === 'win32' ? 'monitor' : 'laptop';
  const icon = h => {
    const node = make('icon');
    node.dataset.kind = kind(h);
    node.append(DualIcon(kind(h), 17));
    return node;
  };
  let options = [], hosts = [], cursor = -1, signature = '';
  const open = () => menu.matches(':popover-open');
  const close = () => { if (open()) menu.hidePopover(); };
  const selected = () => hosts.findIndex(h => h.hostId === select.value);
  const highlight = index => {
    if (!options.length) return;
    options[cursor]?.classList.remove('pointed');
    cursor = Math.max(0, Math.min(options.length - 1, index));
    const option = options[cursor];
    option.classList.add('pointed');
    button.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({block:'nearest'});
  };
  const position = () => {
    const rect = button.getBoundingClientRect();
    const width = Math.min(innerWidth - 20, Math.max(222, rect.width));
    const above = rect.top > innerHeight - rect.bottom;
    const space = above ? rect.top : innerHeight - rect.bottom;
    Object.assign(menu.style, {
      width: width + 'px', left: Math.max(10, Math.min(rect.left, innerWidth - width - 10)) + 'px',
      maxHeight: Math.min(360, space - 14) + 'px',
      top: above ? 'auto' : (rect.bottom + 5) + 'px',
      bottom: above ? (innerHeight - rect.top + 5) + 'px' : 'auto'
    });
  };
  function choose(index) {
    if (options[index]===addHost) return addHost.click();
    const id = hosts[index]?.hostId;
    close();
    button.focus({preventScroll:true});
    if (id && id !== select.value) {
      select.value = id;
      select.dispatchEvent(new Event('change', {bubbles:true}));
    }
  }

  row.classList.add('mio-picker');
  const addHost = DualView.accountsLink("add-host");
  addHost.className = 'mio-host-add';
  addHost.id='mio-add-host';
  addHost.tabIndex=-1;
  addHost.setAttribute('role','option');
  addHost.setAttribute('aria-selected','false');
  select.tabIndex = -1;
  select.setAttribute('aria-hidden','true');
  button.setAttribute('role','combobox');
  button.setAttribute('aria-haspopup','listbox');
  button.setAttribute('aria-controls',menu.id);
  button.setAttribute('popovertarget',menu.id);
  menu.setAttribute('role','listbox');
  menu.setAttribute('popover','auto');
  menu.classList.remove('hidden');
  menu.addEventListener('beforetoggle', e => {
    const visible = e.newState === 'open';
    button.setAttribute('aria-expanded',String(visible));
    if (visible) position();
    else button.removeAttribute('aria-activedescendant');
  });
  menu.addEventListener('toggle', () => { if (open() && !button.hasAttribute('aria-activedescendant')) highlight(selected()); });
  menu.addEventListener('mousedown', event => event.preventDefault());
  menu.addEventListener('click', event => {
    const option = event.target.closest('[role="option"]');
    if (option === addHost) return close();
    if (option) choose(options.indexOf(option));
  });
  menu.addEventListener('pointermove', event => {
    const option = event.target.closest('[role="option"]');
    if (option && option !== options[cursor]) highlight(options.indexOf(option));
  });
  window.addEventListener('resize', close);
  button.addEventListener('keydown', event => {
    const key = event.key;
    if (key === 'Tab') return close();
    const visible = open();
    if (!visible && !['ArrowDown','ArrowUp','Home','End'].includes(key)) return;
    if (!['ArrowDown','ArrowUp','Home','End','Enter',' ','Escape'].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (key === 'Escape') return close();
    if (visible && !button.hasAttribute('aria-activedescendant')) highlight(selected());
    if (key === 'Enter' || key === ' ') return choose(cursor);
    if (!visible) menu.showPopover();
    highlight(key === 'Home' ? 0 : key === 'End' ? options.length - 1 :
      !visible ? selected() : cursor + (key === 'ArrowDown' ? 1 : -1));
  });

  return function render(available, current, checking, zh) {
    // Starting up takes this Mac a moment. That is not a lost connection yet.
    const starting = performance.now() < 10000 && available.some(h=>h.hostId==='mac' && !h.online && !h.lastSeenAt);
    const next = JSON.stringify([current, checking, zh, starting, available.map(h=>[h.hostId,h.label,h.online,h.platform])]);
    if (signature === next) return;
    signature = next;
    const previous = hosts[cursor]?.hostId;
    hosts = available.slice();
    const canAdd = !remote && !MioLaunch.workspaceOnly;
    row.hidden = !remote && !canAdd && hosts.length === 1 && hosts[0].hostId === 'mac' && hosts[0].online;
    if (row.hidden) close();
    // This Mac, connected, is what everyone assumes. Say it only when it is not so.
    row.toggleAttribute('data-usual', !checking && hosts.some(h=>h.hostId===(current||hosts[0].hostId) && h.hostId==='mac' && (h.online||starting)));
    addHost.replaceChildren(DualIcon('plus',16),zh?'添加 SSH 主机…':'Add SSH host…');
    const title = zh ? '项目主机' : 'Project host';
    const status = h => h.online ? (zh ? '在线' : 'Online') : (zh ? '离线' : 'Offline');
    select.replaceChildren(...hosts.map(h=>new Option(h.label, h.hostId)));
    if (current) select.value = current;
    select.disabled = !!checking || !hosts.length;
    button.disabled = !!checking || (!canAdd && !hosts.length);
    if (button.disabled) close();
    const host = hosts[selected()] || hosts[0];
    const pending = checking && hosts.find(h => h.hostId === checking);
    const text = checking ? (zh ? '正在连接 ' : 'Connecting to ') + (pending?.label || checking) + '…'
      : host?.label || (zh ? '暂无主机' : 'No hosts');
    button.replaceChildren(icon(pending || host || {}), make('name',text));
    if (host && !checking) {
      const dot = make('dot');
      dot.dataset.online = String(!!host.online);
      button.append(dot);
    }
    button.append(DualIcon('chevron-down',15));
    button.title = [title,text,!checking && host && status(host),canAdd && !checking && hosts.length < 2 && addHost.textContent].filter(Boolean).join(' · ');
    button.setAttribute('aria-label',button.title);
    menu.setAttribute('aria-label',title);
    const heading = make('heading', title);
    heading.setAttribute('aria-hidden','true');
    options = hosts.map((h,i)=>{
      const item = document.createElement('div');
      item.id = 'mio-host-' + i;
      item.setAttribute('role','option');
      item.setAttribute('aria-selected',String(h.hostId === host.hostId));
      const dot = make('dot');
      dot.dataset.online = String(!!h.online);
      const name = make('name',h.label);
      name.title = h.label;
      const info = make('state',status(h));
      info.prepend(dot);
      item.append(icon(h),name,info);
      if (h.hostId === host.hostId) item.append(DualIcon('check',16));
      return item;
    });
    if (canAdd) options.push(addHost);
    menu.replaceChildren(heading,...options);
    if (open()) {
      const index = hosts.findIndex(h => h.hostId === previous);
      highlight(index < 0 ? selected() : index);
    }
  };
})();
