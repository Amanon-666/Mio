// A handoff starts as an ordinary, editable draft. A link records where it
// went, never an inferred relationship between two assistants' latest turns.
window.MioTransfer=function({node,button,dialog,open,start,drafts,originalInput,notify,face,names,resolve,addresses,pin,pinReason}){
  const storage='mio.transfers';
  // Keep navigation across restarts. The link stores conversation addresses,
  // never the excerpt, a prompt, credentials or a copy of the answer.
  function savedLinks(){return JSON.parse(localStorage.getItem(storage)||'[]')}
  let links=savedLinks();
  function refreshLinks(){
    for(const bar of document.querySelectorAll('.mt-path')){
      bar.signature=null;
      bar.refreshPath();
    }
  }
  addEventListener('storage',event=>{
    if(event.key!==storage)return;
    links=savedLinks();
    refreshLinks();
  });
  const pending=new Map();
  function ref(x){
    const session=x.session||(x.hostId&&x.sessionId?x:null);
    const host=session?.hostId||x.host,provider=session?'codex':x.provider;
    const key=session?'codex:'+host+':'+getSessionConversationKey(session):x.id;
    const id=session?'codex:'+host+':'+session.sessionId:x.id;
    return {key,id,host,provider,cwd:x.cwd,contact:x.contact,title:x.alias||x.title||names[provider]};
  }
  function same(a,b){
    if(a.provider!==b.provider||a.host!==b.host||a.cwd!==b.cwd||a.contact&&a.contact!==b.contact)return false;
    if(a.key===b.key&&a.id===b.id)return true;
    // A native history link survives its first managed send. Only the
    // registered dialog for this exact host, login and thread can inherit it.
    return a.provider!=='codex'&&a.key===a.id&&resolve(a.key)?.id===b.id;
  }
  function checked(address){
    const x=resolve(address.key);
    if(!x||address.host!=='mac'||!same(address,ref(x)))
      throw Error('原对话、成员或项目已变化，请重新核对。');
    if(x.archived)throw Error('请先从「'+(x.trashed?'最近删除':'已归档')+'」恢复原对话。');
    return x;
  }
  const incoming=to=>links.find(link=>same(link.to,to))?.from;

  // Like the text draft, the unsent context belongs to this tab. Keep it out
  // of the ordinary textarea, the address book, and persistent link metadata.
  const held='mio.transferDraft.',storageKey=id=>held+id;
  for(let i=0;i<sessionStorage.length;i++){
    const key=sessionStorage.key(i);
    if(key.startsWith(held))pending.set(key.slice(held.length),JSON.parse(sessionStorage.getItem(key)));
  }
  function hold(id,draft){
    sessionStorage.setItem(storageKey(id),JSON.stringify(draft));
    pending.set(id,draft);
  }
  function context(x){
    return x&&pending.get(ref(x).id);
  }
  function drop(id){
    pending.delete(id);sessionStorage.removeItem(storageKey(id));
  }
  function valid(x){
    const d=context(x),current=ref(x);
    return !!d&&current.host==='mac'&&d.from.cwd===current.cwd&&(!d.to||same(d.to,current));
  }

  // An unsent handoff waits where it began. The new-conversation page of the
  // same project lists it too, in case the original has since been archived.
  const origin=item=>item.source||item.transfer;
  const draftText=id=>drafts.get(id)?.text??sessionStorage.getItem('mio.draft.'+id)??'';
  function unsent(x){
    if(x.independent)return [];
    const current=ref(x),fresh=x.kind==='draft';
    const here=from=>!!from&&(fresh?from.cwd===current.cwd:same(from,current));
    const rows=[...start.stored.values()].filter(d=>d.independent&&(here(origin(d))||fresh&&d.cwd===x.cwd))
      .sort((a,b)=>(b.created||0)-(a.created||0))
      .map(item=>({item,id:item.id,provider:item.provider,from:origin(item)}));
    // After a failed first send, a real conversation holds the draft instead.
    for(const [id,d] of pending)if(d.to&&id!==current.id&&here(d.from)){
      const live=resolve(d.to.key);
      if(live&&!live.archived&&same(d.to,ref(live)))rows.push({to:d.to,id,provider:d.to.provider,from:d.from});
    }
    return rows;
  }
  function resumeButton(row,fresh){
    const live=row.from&&resolve(row.from.key),title=live?.alias||live?.title||row.from?.title;
    const route=[title,names[row.provider]].filter(Boolean).join(' → '),text=draftText(row.id).replace(/\s+/g,' ').trim();
    // Every handoff opens with the same sentence. Show what was added to it.
    const prompt=row.item?.prompt,own=prompt&&text.startsWith(prompt)&&text.slice(prompt.length).trim()||text;
    const caption=['草稿',fresh?route:names[row.provider],!fresh&&own.slice(0,60)].filter(Boolean).join(' · ');
    const b=button('继续草稿 · '+route+(text?'\n'+text:''),'',async()=>{
      if(row.to)return go(row.to);
      if(!await open(row.id))throw Error('暂时无法打开这份草稿。');
    });
    b.append(face({provider:row.provider},16),node('span','',caption));
    return b;
  }
  async function discardDraft(item){
    const {id}=item,draft=drafts.get(id),excerpt=pending.get(id),text=draftText(id);
    if(draft?.pending)return;
    const opened=start.visible()?.id===id;
    if(opened){
      // Leaving the page saves it once more, so clear it only afterwards.
      const from=origin(item),back=from&&resolve(from.key);
      if(back&&!back.archived&&same(from,ref(back)))await go(from);
      else await open(start.draft(item.cwd).id);
      if(start.visible()?.id===id)return;
    }
    drop(id);drafts.delete(id);start.forget(id);refreshLinks();
    document.querySelector('.mt-undo')?.remove();
    const toast=node('div','mi-notice mt-undo','草稿已丢弃');
    toast.role='status';
    toast.append(button('撤销','undo-2',async()=>{
      toast.remove();
      if(excerpt)hold(id,excerpt);
      if(draft)drafts.set(id,draft);
      start.keep(item,text);refreshLinks();
      if(opened)await open(id);
    },true));
    document.body.append(toast);
    setTimeout(()=>toast.remove(),5500);
  }

  function prepare(x,through){
    const from=ref(x);
    if(from.host!=='mac'||!from.cwd||!['chat','managed','history'].includes(x.kind))
      throw Error('请从有项目目录的本机对话发起交接。');
    const box=dialog('带到新对话');
    const {modal,error,actions}=box;
    modal.classList.add('mt-pick');
    const choices=node('div','mt-choices');
    const note=node('small','mi-hint','选好助手就能预览和修改，点发送前不会调用模型。');
    actions.hidden=true;
    error.before(choices,note);
    for(const row of unsent(x)){
      const again=resumeButton(row),run=again.onclick;
      again.onclick=e=>{modal.close();return run(e)};
      again.firstChild.replaceWith(face({provider:row.provider},23));
      choices.append(again);
    }
    for(const [provider,name] of Object.entries(names)){
      const pick=button(name,'',()=>box.run(async()=>{
        note.textContent='正在准备草稿…';
        const data=await MioThreadText(x,'handoff',{through});
        if(!modal.open)return;
        checked(from);
        const id='draft:'+crypto.randomUUID();
        const title=Array.from(data.title);
        const task=title.length>28?title.slice(0,27).join('')+'…':data.title;
        const prompt=task==='新对话'?'请从上次停下的地方继续。':'请接着处理「'+task+'」。';
        hold(id,{from,text:data.text,notice:data.notice,count:data.count,
          through:from.provider==='codex'?through?.assistantMessageId||through?.viewportKey:through});
        // A closing dialog returns focus to the old row. Close it first, so
        // the next keystroke lands in the draft.
        modal.close();
        try{await start.prepare(id,from,provider,prompt)}
        catch(e){drop(id);notify(e)}
      }).finally(()=>{note.textContent='选择助手后打开草稿。'}));
      pick.dataset.provider=provider;
      pick.append(face({provider},23),node('span','',name));
      if(provider===from.provider)pick.append(node('small','','当前助手'));
      pick.append(DualIcon('arrow-right',15));
      choices.append(pick);
    }
    box.show(()=>{});
  }

  // Move the context when a real conversation replaces the temporary draft.
  // Only a confirmed send consumes it. Rejections leave the same short draft.
  function stage(previous,recipient){
    const d=context(previous);
    if(!d)return;
    const to=ref(recipient);
    if(to.host!=='mac'||to.cwd!==d.from.cwd)throw Error('项目已变化，请核对交接目录。');
    hold(to.id,{...d,to});
    drop(previous.id);refreshLinks();
  }
  const submitting=new Map();
  const separator=provider=>'\n\n下面是来自 '+names[provider]+' 的对话记录，供参考。\n\n';
  const normalize=text=>text.replace(/\r\n?/g,'\n').trimEnd();
  function wrap(x,text,request){
    const d=context(x);
    if(!d)return text;
    const {id}=ref(x);
    if(!valid(x)||addresses(id).length)throw Error('请核对交接项目，并移除其他收件人。');
    const prompt=text+separator(d.from.provider)+d.text;
    if(prompt.length>64000)throw Error('消息和带入的内容合计超过 64000 个字，请缩短后重试。');
    // A request can appear in the transcript before the POST returns. Keep
    // only the same display fingerprint the native transcript uses, not a
    // second copy of either message. The boundary is recorded, never guessed.
    const shown=normalize(prompt);
    submitting.set(id,{request,cut:text.replace(/\r\n?/g,'\n').length,size:shown.length,
      hash:hashThinkingEntryVersion(shown),count:d.edited||d.notice?null:d.count});
    return prompt;
  }
  function discard(x){submitting.delete(ref(x).id)}
  function sent(x,seq){
    const to=ref(x),receipt=submitting.get(to.id);
    if(!receipt||!valid(x))return;
    submitting.delete(to.id);
    links=savedLinks();
    links.push({from:context(x).from,to,receipt:{...receipt,seq}});
    drop(to.id);
    localStorage.setItem(storage,JSON.stringify(links,(k,v)=>k==='title'?undefined:v));
    refreshLinks();
  }
  function parts(text,x,id){
    if(!text.includes('\n下面是来自 '))return;
    const target=ref(x);
    const match=links.find(link=>same(link.to,target));
    const receipt=match?.receipt||submitting.get(target.id);
    if(!receipt)return;
    const expected=receipt.seq??receipt.request;
    if(expected!=null&&id!=null&&expected!==id)return;
    const shown=normalize(text);
    if(shown.length!==receipt.size||hashThinkingEntryVersion(shown)!==receipt.hash)return;
    const from=match?.from||context(x)?.from;
    if(!from)return;
    const line=separator(from.provider);
    if(!shown.startsWith(line,receipt.cut))return;
    return {prompt:shown.slice(0,receipt.cut),body:shown.slice(receipt.cut+line.length),from,count:receipt.count};
  }
  function render(container,text,x,session,id){
    const data=parts(text,x,id);
    if(!data)return false;
    renderMarkdown(container,data.prompt,session);
    const fold=node('details','mt-sent'),summary=node('summary');
    const title='来自 '+names[data.from.provider]+(data.count?' · '+data.count+' 条消息':' 的对话记录');
    summary.append(DualIcon('chevron-right',13),node('span','',title));
    fold.append(summary,node('div','mt-sent-text',data.body));
    container.append(fold);
    return true;
  }
  const short=(text,x,id)=>parts(text,x,id)?.prompt??text;
  async function go(address){
    const x=checked(address);
    if(x.session)await selectSession(x.session,{trusted:true});
    else if(!await open(x.id))throw Error('暂时无法打开这段对话。');
  }
  function preview(x,input,d){
    const box=dialog('带入的内容');
    box.modal.classList.add('mt-preview');
    const summary=node('div','mt-label');
    summary.append(face(d.from,20),node('span','',d.from.title));
    const body=node('pre','mt-excerpt',d.text);
    body.tabIndex=0;
    box.error.before(summary,body);
    if(d.notice)box.error.before(node('small','mi-hint',d.notice));
    const field=node('textarea');
    field.ariaLabel='编辑带入的内容';field.maxLength=64000;
    const edit=button('编辑','pencil-line',()=>{
      field.value=d.text;body.replaceWith(field);edit.remove();
      box.save.textContent='保存修改';field.focus();field.setSelectionRange(0,0);
    },true);
    box.actions.prepend(edit);
    box.save.textContent='完成';
    box.show(()=>{
      if(!field.isConnected)return;
      if(!field.value.trim())throw Error('请保留需要的内容，或在输入框上方移除引用。');
      if(context(x)!==d)throw Error('这段对话已切换，修改未保存。');
      hold(ref(x).id,{...d,text:field.value,edited:true});
      input.dispatchEvent(new Event('input',{bubbles:true}));
      sync(input,x);
    });
  }

  function sync(input,x){
    const before=input.closest('.composer-main-row')||input;
    let bar=before.parentElement.querySelector(':scope > .mt-path');
    if(!bar){
      bar=node('div','mt-path');
      before.before(bar);
    }
    const current=x&&ref(x),d=context(x);
    bar.refreshPath=()=>sync(input,x);
    const busy=!!d&&(x.hostId?isComposerSubmitting(x):!!drafts.get(x.id)?.pending);
    const waiting=current&&!d?unsent(x):[];
    const signature=JSON.stringify([current?.id,current?.key,current?.cwd,current?.contact,d?.from.key,d?.edited,busy,links.length,current?.title,
      waiting.map(row=>[row.id,row.provider,draftText(row.id)])]);
    if(bar.signature===signature)return;
    bar.signature=signature;
    bar.replaceChildren();
    const room=input.closest('.mi-room')||document.getElementById('session-log');
    const source=current&&incoming(current);
    room.classList.toggle('mt-return',!!source);
    function add(address,back){
      const row=resolve(address.key);
      const live=row&&same(address,ref(row))?row:null;
      const title=live?.alias||live?.title||address.title;
      const caption=[(back?'回到 ':'已带到 ')+names[address.provider],title].filter(Boolean).join(' · ');
      const jump=button(caption,'',()=>go(address));
      jump.append(face(live||address,16),node('span','',caption),DualIcon(back?'arrow-left':'arrow-up-right',13));
      bar.append(jump);
      // A handoff copied a prompt. Let the user make the recipient
      // reachable without confusing a jump or a tab with permission.
      if(live?.kind==='chat'&&live.host==='mac'&&live.cwd===current.cwd&&live.available&&!live.pinned&&!pinReason(live)){
        const invite=button('添加为成员','',()=>pin(checked(address),checked(current)),true);
        invite.classList.add('mt-invite');
        invite.title='允许本项目的对话向「'+title+'」派发任务';
        bar.append(invite);
      }
    }
    if(d){
      const detail=d.edited?'已编辑':d.notice?.includes('省略较早')?'部分消息':d.count+' 条消息';
      const caption='来自 '+names[d.from.provider]+' · '+detail+(d.through!=null?' · 截至所选回复':'');
      const show=button('预览带入的内容 · '+d.from.title,'',()=>preview(x,input,context(x)));
      show.append(face(d.from,17),node('span','',caption),DualIcon('chevron-down',13));
      const close=button('移除带入的内容','x',()=>{
        drop(current.id);
        if(x.transfer)delete x.transfer;
        input.dispatchEvent(new Event('input',{bubbles:true}));
        sync(input,x);input.focus();
      });
      close.disabled=show.disabled=busy;
      close.classList.add('mt-cancel');bar.append(show,close);
    }else if(current){
      if(source)add(source,true);
      for(const row of waiting){
        const entry=node('span','mt-unsent');
        entry.append(resumeButton(row,x.kind==='draft'));
        if(row.item)entry.append(button('丢弃草稿','x',()=>discardDraft(row.item)));
        bar.append(entry);
      }
      for(const link of links)if(same(link.from,current))add(link.to,false);
    }
    if(x?.independent){
      const discard=button('丢弃草稿','',()=>discardDraft(x),true);
      discard.classList.add('mt-discard');discard.disabled=!!drafts.get(x.id)?.pending;
      bar.append(discard);
    }
    bar.hidden=!bar.childElementCount;
  }

  async function bring(x,text){
    const to=ref(x),from=incoming(to);
    if(!from||!text?.trim())return;
    checked(to);
    const original=checked(from);
    const addressed=()=>addresses(original.id).length;
    if(addressed())throw Error('原对话已选中收件人，请先移除收件人再带回。');
    await go(from);
    if(checked(from).id!==original.id)throw Error('原对话已切换，未修改草稿。');
    const input=originalInput({hostId:from.host,cwd:from.cwd,dialogId:original.id});
    if(!input||!input.getClientRects().length||input.disabled||input.readOnly)
      throw Error('原对话暂时不能输入，未修改草稿。');
    if(addressed()||input.form.querySelector('.mi-recipients:not(:empty)'))
      throw Error('原对话已选中收件人，未修改草稿。');
    const quote='来自 '+names[to.provider]+' 的答复，供参考\n'+text.trim().replace(/^/gm,'> ');
    const added=(input.value?'\n\n':'')+quote+'\n\n';
    if(input.maxLength>0&&input.value.length+added.length>input.maxLength)
      throw Error('答复和原草稿超过输入框长度，未修改草稿。');
    input.setRangeText(added,input.value.length,input.value.length,'end');
    input.dispatchEvent(new Event('input',{bubbles:true}));
    input.focus();
    notify('答复已放入原对话的草稿，尚未发送。');
  }
  function backButton(run){
    const b=button('带回','arrow-left',async()=>{
      b.disabled=true;
      try{await run()}finally{b.disabled=false}
    },true);
    b.classList.add('mt-back');b.title=b.ariaLabel='带回原对话的草稿';
    return b;
  }
  function action(actions,x,text){
    actions.append(backButton(()=>bring(x,text())));
  }
  function codex(toolbar,copy){
    toolbar.append(backButton(()=>{
      const log=toolbar.closest('#session-log'),session=getSelectedSession();
      if(!session||log?.dataset.sessionKey!==getSessionKey(session)||!toolbar.closest('.message.agent'))return;
      return bring(session,copy.dataset.copyText);
    }));
  }
  return {prepare,sync,refreshLinks,stage,sent,discard,action,codex,active:x=>!!context(x),valid,wrap,render,short};
};
