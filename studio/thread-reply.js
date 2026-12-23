// Adapted from stablyai/orca b1245c525c590e5df8108eefd878749a1f8438c4,
// src/renderer/src/components/native-chat/composer/reply/native-chat-reply-quote.ts
// Copyright (c) 2026 Lovecast Inc. MIT, see runtime/LICENSE.orca.
window.MioReply = (() => {
  const lang = (zh,en) => document.documentElement.lang === 'en' ? en : zh;
  const max = 500;
  const agentHead = /^> Replying to the earlier message from (.+):$/;
  const ownHead = '> Replying to my earlier message:';
  const zhAgentHead = /^> 回复 (.+) 的消息$/;
  const zhOwnHead = '> 回复我之前的消息';

  function quoteOf(text) {
    if (!text.startsWith('> 回复') && !text.startsWith('> Replying to ')) return null;
    const lines = text.split(/\r?\n/);
    const agent = agentHead.exec(lines[0]) || zhAgentHead.exec(lines[0]);
    if (!agent && lines[0] !== ownHead && lines[0] !== zhOwnHead) return null;
    let end = 1;
    while (end < lines.length && lines[end].startsWith('>')) end++;
    if (end === 1) return null;
    const excerpt = lines.slice(1,end).map(line=>line.replace(/^>\s?/, '')).join('\n').trim();
    let offset = 0;
    for (let line = 0; line < end; line++) {
      const next = text.indexOf('\n',offset);
      offset = next === -1 ? text.length : next+1;
    }
    return {author:agent?'agent':'user',label:agent?.[1],excerpt,rest:text.slice(offset).replace(/^\r?\n/,'')};
  }

  function excerpt(text) {
    const own = quoteOf(text)?.rest ?? text;
    const trimmed = own.split(/\r?\n/)
      .filter(line=>!/^\s*(```|~~~)/.test(line))
      .map(line=>line.replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+)/,''))
      .join('\n').trim();
    const characters = Array.from(trimmed);
    return characters.length <= max ? trimmed : characters.slice(0,max-1).join('').trimEnd()+'…';
  }

  function withReply(text,target) {
    if (!target) return text;
    const quoted = target.excerpt.split(/\r?\n/).map(line=>line.trim()?'> '+line:'>').join('\n');
    const head = target.author === 'agent'
      ? lang('> 回复 '+target.label+' 的消息','> Replying to the earlier message from '+target.label+':')
      : lang(zhOwnHead,ownHead);
    return head+'\n'+quoted+(text.trim()?'\n\n'+text:'');
  }

  const storageKey = id => 'mio.reply.'+id;
  const read = id => id && JSON.parse(sessionStorage.getItem(storageKey(id)));
  function move(from,to) {
    const target = read(from);
    if (!target || from===to) return;
    sessionStorage.setItem(storageKey(to),JSON.stringify(target));
    sessionStorage.removeItem(storageKey(from));
  }
  function action(title,icon) {
    const button = document.createElement('button');
    button.type='button';
    button.title=button.ariaLabel=title;
    button.className='mi-button mi-reply-action';
    button.append(DualIcon(icon,15));
    return button;
  }

  // Only a selection inside this message counts. Keep the existing selection
  // through pointer down so the button can pick up exactly that passage.
  function passage(content,text) {
    const selection=window.getSelection();
    if (selection.isCollapsed || !content.contains(selection.anchorNode) || !content.contains(selection.focusNode)) return text;
    const quote=quoteOf(text) && content.querySelector('blockquote');
    if (quote && selection.getRangeAt(0).intersectsNode(quote)) return text;
    return selection.toString().trim() || text;
  }

  function mount(input,key) {
    const bar=document.createElement('div'),title=document.createElement('strong'),preview=document.createElement('span');
    const jump=action(lang('回到原消息','Jump to message'),'undo-2');
    const cancel=action(lang('取消回复','Cancel reply'),'x');
    bar.className='mi-reply-bar';
    bar.hidden=true;
    jump.append(title,preview);
    bar.append(jump,cancel);
    let shown;
    function sync() {
      const raw=key() && sessionStorage.getItem(storageKey(key()));
      if (shown===raw) return;
      shown=raw;
      bar.hidden=!raw;
      if (!raw) return;
      const {author,label,excerpt}=JSON.parse(raw);
      title.textContent=author==='user'?lang('回复自己','Replying to yourself'):lang('回复 ','Replying to ')+label;
      preview.textContent=excerpt;
      jump.ariaLabel=title.textContent+' · '+excerpt+' · '+jump.title;
    }
    function clear(id) {
      sessionStorage.removeItem(storageKey(id));
      if (id===key()) sync();
    }
    cancel.onclick=()=>{
      if (input.disabled || input.readOnly) return;
      clear(key());
      input.focus();
    };
    jump.onclick=()=>{
      const target=read(key());
      if (!target) return;
      const room=input.closest('.mi-room');
      const log=room || document.getElementById('session-log');
      const source=log.querySelector(room
        ? '.mi-message[data-seq="'+CSS.escape(target.source)+'"]'
        : '.message[data-viewport-key="'+CSS.escape(target.source)+'"]');
      if (!source) {
        title.textContent=lang('原消息尚未加载','Original message not loaded');
        return;
      }
      source.querySelector(':scope > .mio-delivery-head[aria-expanded=false]')?.click();
      source.scrollIntoView({block:'center',inline:'nearest'});
      if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
        source.animate([{backgroundColor:'var(--mio-tint)'},{backgroundColor:'transparent'}],{duration:950});
    };
    function choose(content,text,author,label) {
      const id=key();
      if (!id || input.disabled || input.readOnly) return;
      const row=content.parentElement;
      if(row.mioSender){author='agent';label=row.mioSender}
      const target={author,label,source:row.dataset.seq||row.dataset.viewportKey,excerpt:excerpt(passage(content,text))};
      if (!target.excerpt) return;
      sessionStorage.setItem(storageKey(id),JSON.stringify(target));
      sync();
      input.focus();
    }
    function button(content,text,author,label) {
      const b=action(lang('引用','Quote'),'undo-2');
      b.onmousedown=e=>e.preventDefault();
      b.onclick=()=>choose(content,text(),author,label);
      return b;
    }
    return {bar,sync,clear,move,choose,button,active:()=>!!read(key()),wrap:text=>withReply(text,read(key()))};
  }

  let native,key;
  function bind(session) {
    key=getSessionKey(session);
    if (!native) {
      const input=document.getElementById('input-text');
      native=mount(input,()=>key);
      input.closest('.composer-main-row').before(native.bar);
    }
    native.sync();
  }
  function codexButton(toolbar,copy) {
    const b=action(lang('引用','Quote'),'undo-2');
    b.onmousedown=e=>e.preventDefault();
    b.onclick=()=>{
      const log=toolbar.closest('#session-log');
      if (!key || log?.dataset.sessionKey!==key || getSessionKey(getSelectedSession())!==key) return;
      const row=toolbar.parentElement;
      native.choose(row.querySelector(':scope > .bubble'),copy.dataset.copyText,
        row.classList.contains('user')?'user':'agent','Codex');
    };
    return b;
  }
  const wrap=(session,text)=>withReply(text,read(getSessionKey(session)));
  function apply(session,payload) {
    const target=read(getSessionKey(session));
    if (!target) return;
    payload.text=withReply(payload.text,target);
    // The native queue rebuilds an edited send from this copy. Keep the
    // original textarea draft untouched for delivery recovery.
    if (session.live && runtimeIsActive(getRuntimeForSession(session)||session.runtime||{})) {
      const draft=payload.composerDraft;
      payload.composerDraft={...draft,text:withReply(draft.text,target)};
    }
  }
  return {mount,move,bind,codexButton,apply,wrap,active:session=>!!read(getSessionKey(session)),
    sent:session=>native.clear(getSessionKey(session))};
})();
