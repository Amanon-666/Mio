// One command list for a conversation, whether reached from a title or a
// project row. Sidebar preferences must never grant agent membership.
window.MioThreadActions=function({node,button,api,menu,notify,dialog,names,face,open,nav,active,items,
    originals,remember,rename,pin,pinReason,edit,transfer,resolve,runtimeMenu,selected,byId,attentionRows}){
  const storeKey='mio.threadPrefs.v1';
  const read=()=>new Map(Object.entries(JSON.parse(localStorage.getItem(storeKey)||'{}')));
  let prefs=read();
  const saved=node('div','mt-saved');
  const bySession=s=>'codex:'+s.hostId+':'+getSessionConversationKey(s);
  const key=x=>x.session?bySession(x.session):x.id;
  const groupKey=g=>g.dialog?g.person.id:'codex:'+g.hostId+':'+g.conversationKey;
  const settings=x=>prefs.get(key(x))||{};
  const label=x=>x.alias||settings(x).title||x.title||names[x.provider];
  let indexed=new Map(),menuBox;
  function write(id,patch){
    const next={...prefs.get(id),...patch};
    for(const k of Object.keys(next))if(!next[k])delete next[k];
    if(Object.keys(next).length)prefs.set(id,next);else prefs.delete(id);
    localStorage.setItem(storeKey,JSON.stringify(Object.fromEntries(prefs)));
    nav();
  }
  addEventListener('storage',e=>{
    if(e.key!==storeKey)return;
    prefs=read();nav();
  });
  function readHere(id){
    if(id&&prefs.get(id)?.unread)write(id,{unread:false});
  }
  function move(from,to){
    if(from!==to&&prefs.has(from)){
      const options=prefs.get(from);
      prefs.delete(from);write(to,{...options,...prefs.get(to)});
    }
  }
  function fromGroup(g){
    if(g.dialog)return items.get(g.person.id)||originals.get(g.person.id)||g.person;
    return resolve(groupKey(g),g.preferredSession);
  }
  function views(groups){
    indexed=new Map();
    const visible=[];
    for(const g of groups){
      const id=groupKey(g),flags=prefs.get(id);
      indexed.set(id,g);
      if(!flags){visible.push(g);continue}
      if(flags.hidden||flags.trashed)continue;
      const title=flags.title||g.title;
      visible.push({...g,title,threadPrefs:flags});
    }
    shelf();
    return visible;
  }
  const lists={later:['稍后处理','bookmark'],hidden:['已归档','archive'],trashed:['最近删除','trash-2']};
  function listed(kind){
    const rows=new Map();
    if(kind!=='later')for(const x of items.values()){
      if(x.archived&&(kind==='trashed')===!!x.trashed)rows.set(key(x),x);
    }
    for(const [id,flags] of prefs){
      if(!flags[kind])continue;
      const g=indexed.get(id),x=g?fromGroup(g):resolve(id);
      if(!x||kind==='later'&&(x.archived||flags.hidden||flags.trashed))continue;
      rows.set(id,x);
    }
    return [...rows.values()];
  }
  function shelf(){
    if(!saved.isConnected)byId('session-search-summary')?.after(saved);
    const counts=Object.keys(lists).map(k=>[k,listed(k).length]);
    const tag=JSON.stringify(counts);
    if(tag===saved.tag)return;
    saved.tag=tag;saved.replaceChildren();
    for(const [kind,n] of counts){
      if(!n)continue;
      const [title,icon]=lists[kind],b=button(title,icon,()=>library(kind),true);
      b.append(node('small','',n));saved.append(b);
    }
  }
  async function show(x){
    if(!x.session)return open(x.id);
    await selectSession(x.session,{trusted:true});
    return getSessionKey(getSelectedSession())===getSessionKey(x.session);
  }
  function library(kind){
    const recover=kind!=='later';
    const panel=dialog(lists[kind][0]);
    panel.modal.classList.add('mt-library');
    const rows=listed(kind),list=node('div','mt-library-rows');
    const query=node('input','mi-search');
    query.type='search';query.placeholder='搜索对话或项目';query.ariaLabel=query.placeholder;
    function draw(){
      list.replaceChildren();
      for(const x of rows){
        if(![label(x),x.cwd,names[x.provider],x.profileName,x.host,x.thread,key(x)].join(' ').toLocaleLowerCase().includes(query.value.trim().toLocaleLowerCase()))continue;
        const line=node('div','mi-contact');
        const b=button(label(x),'',()=>panel.run(()=>recover?restore(x):show(x)));
        const text=node('span','mi-name',label(x));
        text.append(node('small','',[x.cwd?.split('/').pop(),names[x.provider],x.profileName,x.host!=='mac'&&x.host,
          x.thread?.slice(-6),recover?'点按恢复':''].filter(Boolean).join(' · ')));
        b.append(face(x,23),text);line.append(b);
        if(recover)line.append(button('恢复','undo-2',()=>b.click()));
        else line.append(button('移出稍后处理','check',()=>{
          write(key(x),{later:false});rows.splice(rows.indexOf(x),1);
          if(rows.length)draw();else panel.modal.close();
        }));
        list.append(line);
      }
      if(!list.childElementCount)list.append(node('p','mi-hint','没有匹配的对话'));
    }
    if(rows.length>6)panel.error.before(query);
    panel.error.before(list);query.oninput=draw;draw();
    panel.save.textContent='关闭';panel.show(()=>{});
  }
  async function restore(x,visit=true){
    if(x.archived){x=await api(x.trashed?'restore':'unarchive',{id:x.id});remember(x)}
    if(settings(x).hidden||settings(x).trashed)write(key(x),{hidden:false,trashed:false});
    const toast=document.querySelector('.mt-undo');
    if(toast?.undoKey===key(x))toast.remove();
    if(visit)await show(x);
  }
  function undo(text,action,undoKey){
    const toast=node('div','mi-notice mt-undo',text);
    toast.role='status';toast.undoKey=undoKey;
    toast.append(button('撤销','undo-2',()=>{
      toast.remove();return action();
    },true));
    document.querySelector('.mt-undo')?.remove();
    document.body.append(toast);
    setTimeout(()=>toast.remove(),5500);
  }
  async function putAway(x,trash=false){
    if(x.kind==='chat'){
      if(trash)x=await api('trash',{id:x.id});
      else{await api('archive',{id:x.id});x={...x,archived:true}}
      remember(x);
    }else write(key(x),{hidden:!trash,trashed:trash});
    undo(trash?'已移到「最近删除」':x.kind==='chat'?'对话已归档':'已在本机归档',()=>restore(x,false),key(x));
  }
  function remove(x){
    const box=dialog('删除这段对话？');
    box.error.before(node('p','mt-summary','「'+label(x)+'」将移到「最近删除」，可以恢复。原始会话文件和项目文件都会保留。'));
    box.save.textContent='删除';
    box.save.classList.add('mt-destructive');
    box.show(()=>putAway(x,true));
  }
  function renameHere(x){
    if(x.pinned)return edit(x.id);
    if(x.kind==='chat')return rename(x);
    const id=key(x),box=dialog(x.session?'重命名对话':'在本机重命名');
    const name=box.field('对话标题',label(x),96);
    box.show(async()=>{
      const next=name.value.trim();
      if(!next)throw Error('请输入对话标题。');
      if(next===label(x))return;
      if(x.session)return renameConversation(x.session,next);
      write(id,{title:next});if(selected()===x.id)await open(x.id);
    });
    name.select();
  }
  async function useSession(x,action){
    if(!await show(x))throw Error('当前对话已切换，请重新选择。');
    return action(x.session);
  }
  async function fork(x,seq){
    if(x.session)return useSession(x,s=>forkNewBranch({session:s}));
    let branch;
    try{branch=await api('fork',x.kind==='history'?{provider:'claude',thread:x.thread,profileId:x.profileId,cwd:x.cwd}:{id:x.id,seq})}
    catch(e){
      if(e.status!==409)throw e;
      const box=dialog('无法从这里新建分支');
      box.error.before(node('p','mi-hint',e.message+' 也可以先查看并编辑要带到新对话的内容。'));
      box.save.textContent='带到新对话…';
      box.show(()=>{box.modal.close();return transfer.prepare(x,seq)});
      return;
    }
    remember(branch);
    await open(branch.id);
  }
  // Carry over Orca's Copy Title / Copy Path and Mark Read / Mark Unread
  // thread actions. Keep the local pin separate from the agent directory.
  // stablyai/orca b1245c52, activity-thread-context-menu.tsx (MIT, runtime/LICENSE.orca).
  function copied(text){
    return Promise.resolve(copyTextToClipboard(text)).then(()=>notify('已复制'));
  }
  async function transcript(x,action){
    const result=await MioThreadText(x,action);
    if(result.notice)notify(result.notice);
    else if(action==='copy')notify('已复制 '+result.count+' 条消息');
  }
  const chatURL=x=>location.origin+'/#chat/'+encodeURIComponent(key(x));
  function openWindow(x){
    const bridge=window.webkit?.messageHandlers.mioOpenWindow;
    if(bridge)return bridge.postMessage({id:key(x)});
    window.open(chatURL(x),'_blank','noopener');
  }
  async function share(x,point){
    const {text}=await MioThreadText(x,'share');
    const bridge=window.webkit?.messageHandlers.mioShare;
    if(bridge)return bridge.postMessage({text,...point});
    if(navigator.share){
      try{await navigator.share({title:label(x),text})}
      catch(e){if(e.name!=='AbortError')throw e}
      return;
    }
    const box=dialog('分享对话');
    const preview=node('pre','mt-share',text);
    box.error.before(preview);
    box.save.textContent='复制内容';box.show(()=>copied(text));
  }

  // A sidebar group is a way to find the conversation, not permission
  // to change cwd, transfer a CLI session or grant another project access.
  function destinations(x,section){
    const id=key(x),f=settings(x);
    const options=new Map();
    const current=f.project||x.cwd;
    const folders=new Set([x.cwd,current]);
    for(const g of indexed.values()){
      if(g.hostId!==x.host)continue;
      if(g.cwd)folders.add(g.cwd);
      const other=prefs.get(groupKey(g));
      if(other?.project)folders.add(other.project);
      if(other?.section)options.set(other.section,other.section);
    }
    function moveTo(project,name){
      if(project===current&&name===(f.section||null))return;
      const previous={project:f.project,section:f.section,pin:f.pin};
      write(id,{project:project===x.cwd?null:project,section:name,pin:false});
      const title=name||project?.split('/').filter(Boolean).pop()||project;
      undo('已移至「'+title+'」'+(project===x.cwd?'':' · 工作目录不变'),()=>write(id,previous));
    }
    if(!section){
      const leaf=p=>p.split('/').filter(Boolean).pop()||p;
      const names=[...folders].filter(Boolean).map(leaf);
      return [...folders].filter(Boolean).map(path=>{
        const base=leaf(path);
        const title=(names.indexOf(base)!==names.lastIndexOf(base)?path:base)+(path===x.cwd?' · 工作目录':'');
        return cmd(title,'folder',()=>moveTo(path,null),{checked:!f.section&&current===path});
      });
    }
    function create(){
      const box=dialog('新建分区');
      let suggestion='新分区',n=1;
      while(options.has(suggestion))suggestion='新分区 '+(++n);
      const field=box.field('名称',suggestion,48);
      box.save.textContent='创建并移入';
      box.show(()=>moveTo(current,field.value.trim()||suggestion));field.select();
    }
    return [cmd('按项目显示','folder-open',()=>moveTo(current,null),{checked:!f.section}),
      ...[...options.keys()].map(name=>cmd(name,'list-filter',()=>moveTo(current,name),{checked:f.section===name})),
      null,cmd('新建分区…','plus',create)];
  }
  const symbols={pin:'pin',unpin:'pin.slash','pencil-line':'pencil','share-2':'square.and.arrow.up',copy:'square.on.square',
    eye:'eye',check:'checkmark',folder:'folder.badge.plus','folder-open':'folder',archive:'archivebox',history:'clock.arrow.circlepath',
    'list-filter':'list.bullet','git-fork':'arrow.triangle.branch','panels-top-left':'macwindow.badge.plus','trash-2':'trash',
    'square-terminal':'terminal',search:'magnifyingglass','messages-square':'text.bubble','columns-2':'rectangle.split.2x1',
    bookmark:'bookmark','file-text':'doc.text',download:'arrow.down.to.line',globe:'globe',bell:'bell',users:'person.2',
    'notebook-text':'doc.plaintext','settings-2':'slider.horizontal.3','circle-stop':'stop.circle',ellipsis:'ellipsis.circle',
    link:'link',plus:'plus',undo:'arrow.uturn.backward',play:'play',lightbulb:'lightbulb',layers:'square.stack.3d.up'};
  const cmd=(title,icon,run,extra)=>({title,icon,run,...extra});
  const branchList=(title,icon,children)=>({title,icon,children});
  function groups(...chunks){
    return chunks.map(rows=>rows.filter(Boolean)).filter(rows=>rows.length)
      .flatMap((rows,i)=>i?[null,...rows]:rows);
  }
  function menuFor(x,{group,controls,point,anchor}){
    const s=x.session,id=key(x),flags=settings(x),terminal=x.kind==='terminal',readable=!terminal;
    const local=x.host==='mac',inPane=!!anchor.closest('.mw-pane');
    const current=s?getSessionKey(getSelectedSession())===getSessionKey(s)&&!selected():x.id===selected();
    const lock=active(x)||x.returning||x.native||s&&MioStream.running(s)?'等本轮结束后再操作':null;
    const blocked=lock||(x.pinned?'请先在「编辑成员」中取消成员身份':null);
    const context=!!x.cwd&&local&&readable;
    const beside=MioBoard.focused();
    const unread=flags.unread||x.unread||group&&!group.dialog&&getUnreadTargetForGroup(group);
    async function toggleRead(){
      if(unread&&s)await markSessionMessagesRead(unread.session||s,null,{clearAllUnread:true});
      if(unread&&x.kind==='chat')await api('read',{id:x.id});
      write(id,{unread:!unread});
    }
    function native(id,title,icon){
      const button=byId(id);
      return button&&!button.hidden&&!button.classList.contains('hidden')&&cmd(title||button.textContent.trim(),icon,
        ()=>useSession(x,()=>button.click()),{reason:button.disabled&&(button.title||'当前不可用')});
    }
    const libraryItems=Object.entries(lists).filter(([kind])=>listed(kind).length)
      .map(([kind,[title,icon]])=>cmd(title,icon,()=>library(kind)));
    if(x.kind==='draft')return groups([x.cwd&&cmd('复制项目路径','folder-open',()=>copied(x.cwd))],
      libraryItems.length?libraryItems:[cmd('已归档','archive',()=>library('hidden'))]);
    const copy=groups([
      cmd('复制标题','pencil-line',()=>copied(label(x))),
      x.cwd&&cmd('复制项目路径','folder-open',()=>copied(x.cwd)),
      x.thread&&cmd('复制会话 ID','layers',()=>copied(x.thread)),
      readable&&cmd('复制对话链接','link',()=>copied(chatURL(x)))
    ],[
      readable&&cmd('复制为 Markdown','copy',()=>transcript(x,'copy')),
      readable&&cmd('导出 Markdown…','download',()=>transcript(x,'export')),
      s&&cmd('更多导出选项…','settings-2',()=>useSession(x,()=>byId('export-session-button').click()))
    ]);
    const collection=controls?.querySelector('.collection-move-select');
    const nativeItems=s?[
      cmd('会话信息','notebook-text',()=>useSession(x,()=>byId('session-details-button').click())),
      cmd('打开项目终端','square-terminal',()=>openTerminalForSession(s),{reason:
        !(s.cwd&&getHost(s.hostId)?.online&&getHost(s.hostId)?.capabilities?.openTerminalV1)&&'该主机不能打开系统终端'}),
      ...(current?[native('resume-session-button','','play'),native('open-skills-manager-button','技能','lightbulb'),
        native('toggle-alerts-button','提醒','bell'),native('toggle-language-button','','globe'),
        native('end-all-sessions-button','','circle-stop')]:[]),
      collection&&!collection.disabled&&branchList('添加到收藏夹','bookmark',[...collection.options].filter(o=>o.value).map(o=>
        cmd(o.textContent,'bookmark',()=>{collection.value=o.value;collection.dispatchEvent(new Event('change'))}))),
      ...[['collection-restore-button','从回收站恢复','undo'],['collection-remove-button','移出收藏夹','minus'],
        ['collection-trash-button','移到原生回收站…','trash-2']].map(([name,title,icon])=>{
          const b=controls?.querySelector('.'+name);
          return b&&cmd(title,icon,()=>b.click(),{reason:b.disabled&&'该对话不支持此操作'});
        })]:[];
    const switchTo=MioBoard.terminalAction(x);
    const more=groups([
      cmd(flags.later?'移出稍后处理':'稍后处理','bookmark',()=>write(id,{later:!flags.later})),
      cmd('运行情况','history',()=>runtimeMenu(x,anchor)),
      !x.pinned&&(x.kind==='chat'||terminal)&&cmd('设为项目成员…','users',()=>pin(x),{reason:pinReason(x)}),
      terminal&&cmd('打开终端','square-terminal',()=>MioBoard.visit(x.id)),
      switchTo&&cmd(x.native?'前往原生终端':'在原生终端继续','square-terminal',switchTo.run,
        {reason:switchTo.disabled?switchTo.reason||'等本轮结束后再操作':null})
    ],nativeItems,libraryItems);
    const forkReason=s?(!canForkSession(s)||getSessionLaunchBusyForSession(s))&&'需要可接续的原生会话':
      lock||(!(x.kind==='history'?x.canResume:x.canFork)&&'没有可定位的完整回复，可用「带到新对话」');
    const find=cmd('在对话中查找','search',async()=>{
      if((!current||MioBoard.route()&&!inPane)&&!await show(x))return;
      if(!MioFind.open())notify('请在对话加载后再查找。');
    },{hint:'⌘ F'});
    return groups([
      cmd(flags.pin?'取消置顶':'置顶',flags.pin?'unpin':'pin',()=>write(id,{pin:!flags.pin}),{shortcut:'P'}),
      (!terminal||x.pinned)&&cmd(x.pinned?'编辑成员…':'重命名','pencil-line',()=>renameHere(x),{shortcut:'R'}),
      readable&&cmd('分享','share-2',()=>share(x,point)),branchList('复制','copy',copy)
    ],[
      cmd(unread?'标记为已读':'标记为未读',unread?'check':'eye',toggleRead,{shortcut:'U'}),
      x.cwd&&branchList('移至项目','folder',destinations(x,false)),
      branchList('移至分区','list-filter',destinations(x,true))
    ],[
      (s||x.provider==='claude'&&readable)&&cmd('分叉','git-fork',()=>fork(x),{reason:forkReason}),
      readable&&cmd('带到新对话…','messages-square',()=>transfer.prepare(x),{reason:!context&&'请在原主机的项目里使用'}),
      readable&&find
    ],[
      readable&&cmd('在新窗口中打开','panels-top-left',()=>openWindow(x),{shortcut:'W'}),
      !inPane&&cmd('作为标签打开','panels-top-left',()=>MioBoard.beside(x,beside,'center')),
      !inPane&&cmd('在旁边打开','columns-2',()=>MioBoard.beside(x,beside)),
      branchList('更多操作','ellipsis',more)
    ],[
      !terminal&&cmd('归档','archive',()=>putAway(x),{shortcut:'A',reason:blocked}),
      !terminal&&cmd('删除','trash-2',()=>remove(x),{reason:blocked})
    ]);
  }
  function browserMenu(anchor,rows,at,keyboard,parent){
    const box=menuBox=menu(anchor,'mt-menu',at);
    box.role='menu';
    function back(){
      box.hidePopover();parent();
    }
    if(parent)rows=[cmd('返回','chevron-left',back),null,...rows];
    let enabled=[];
    for(const action of rows){
      if(!action){box.append(node('hr'));continue}
      const {title,icon,reason,run,children,checked,shortcut,hint}=action;
      const b=button(title,icon,()=>{
        box.hidePopover();
        if(children)return browserMenu(anchor,children,at,true,()=>browserMenu(anchor,rows,at,true));
        return run();
      },true);
      if(children){b.ariaHasPopup='menu';b.append(DualIcon('chevron-right',13))}
      else if(checked)b.append(DualIcon('check',14));
      else if(shortcut||hint)b.append(node('kbd','',shortcut||hint));
      if(reason){b.disabled=true;b.title=reason;b.setAttribute('aria-description',reason)}
      else enabled.push(b);
      b.role='menuitem';box.append(b);
    }
    box.onkeydown=e=>{
      if(e.isComposing||e.ctrlKey||e.metaKey||e.altKey)return;
      const hit=enabled.find(b=>b.querySelector('kbd')?.textContent===e.key.toUpperCase());
      if(hit){e.preventDefault();hit.click();return}
      if(parent&&e.key==='ArrowLeft'){e.preventDefault();back();return}
      if(e.key==='ArrowRight'&&document.activeElement.ariaHasPopup==='menu'){document.activeElement.click();return}
      if(e.key==='Escape'){e.preventDefault();box.hidePopover();anchor.focus({preventScroll:true});return}
      if(!['ArrowUp','ArrowDown','Home','End'].includes(e.key))return;
      const i=enabled.indexOf(document.activeElement);
      const next=e.key==='Home'?0:e.key==='End'?enabled.length-1:(i+(e.key==='ArrowDown'?1:-1)+enabled.length)%enabled.length;
      e.preventDefault();enabled[next]?.focus();
    };
    box.tabIndex=-1;
    (keyboard?enabled[0]:box)?.focus({preventScroll:true});
  }
  async function actions(x,anchor,options={}){
    if(!x)return;
    if(menuBox?.matches(':popover-open'))menuBox.hidePopover();
    const {group,at,keyboard}=options,rect=anchor.getBoundingClientRect();
    const controls=options.controls||group&&[...document.querySelectorAll('#session-list .conversation-card')]
      .find(row=>row.dualKey===group.hostId+'|'+group.conversationKey)?.querySelector('.conversation-card-actions');
    const point=at||{x:rect.left,y:rect.bottom+3};
    const rows=menuFor(x,{group,controls,point,anchor});
    const bridge=window.webkit?.messageHandlers.mioContextMenu;
    if(!bridge)return browserMenu(anchor,rows,at,keyboard);
    const commands=[];
    function native(row){
      if(!row)return {separator:true};
      const {title,icon,shortcut,reason,checked,children,run}=row;
      const item={title,icon:symbols[icon],disabled:!!reason,checked:!!checked};
      if(reason)item.reason=reason;
      if(shortcut)item.shortcut=shortcut;
      if(children)item.children=children.map(native);
      else item.id=String(commands.push(reason?null:run));
      return item;
    }
    anchor.ariaExpanded='true';
    try{
      const id=await bridge.postMessage({...point,items:rows.map(native)});
      if(id)await commands[Number(id)-1]?.();
    }finally{anchor.ariaExpanded='false'}
  }
  function row(g,el){
    const control=el.querySelector('.dual-chat-more'),anchor=control?.querySelector('summary');
    if(!anchor)return;
    const flags=prefs.get(groupKey(g)),main=el.querySelector('.conversation-card-top');
    if(g.person?.profileName){
      main.ariaLabel+=' · '+g.person.profileName;
      el.title+='\n'+g.person.profileName;
    }
    if(flags?.later){
      const icon=DualIcon('bookmark',12);icon.classList.add('mt-tag');
      main.querySelector('.title')?.after(icon);
      main.ariaLabel+=' · 稍后处理';
    }
    if(flags?.unread)el.classList.add('mt-unread');
    const trigger=e=>{
      e.preventDefault();e.stopPropagation();
      const pointer=e.type==='contextmenu'&&!!e.clientX;
      actions(fromGroup(g),anchor,{group:g,controls:control.querySelector('.conversation-card-actions'),
        at:pointer?{x:e.clientX,y:e.clientY}:null,keyboard:!pointer&&!e.detail}).catch(notify);
    };
    anchor.onclick=trigger;anchor.ariaHasPopup='menu';
    anchor.onkeydown=e=>{e.stopPropagation();if(e.key==='Enter'||e.key===' ')trigger(e)};
    el.addEventListener('contextmenu',trigger);
    el.addEventListener('keydown',e=>{
      if(e.key==='ContextMenu'||e.key==='F10'&&e.shiftKey)trigger(e);
    });
    const quick=node('div','mt-quick');
    quick.onpointerdown=e=>e.stopPropagation();
    quick.onclick=e=>e.stopPropagation();
    const id=groupKey(g);
    quick.append(button(flags?.pin?'取消置顶':'置顶',flags?.pin?'unpin':'pin',()=>write(id,{pin:!flags?.pin})));
    const x=fromGroup(g);
    if(x&&x.kind!=='terminal'&&!x.pinned&&!active(x)&&!x.native&&!x.returning&&!(x.session&&MioStream.running(x.session)))
      quick.append(button('归档','archive',()=>putAway(fromGroup(g))));
    el.append(quick);
  }
  function header(){
    const control=byId('dual-menu'),anchor=control.querySelector('summary');
    anchor.addEventListener('click',e=>{
      const s=getSelectedSession();
      if(!s)return;
      e.preventDefault();e.stopPropagation();
      const x=resolve(bySession(s),s);
      actions(x,anchor,{group:indexed.get(key(x)),keyboard:!e.detail}).catch(notify);
    });
  }
  function decorateProjects(sidebarKey){
    const waiting=new Map();
    for(const {item} of attentionRows()){
      const project=sidebarKey(item);
      waiting.set(project,(waiting.get(project)||0)+1);
    }
    return waiting;
  }
  function link(){
    if(!location.hash.startsWith('#chat/'))return;
    let id;
    try{id=decodeURIComponent(location.hash.slice(6))}catch{return notify('对话链接格式不正确。')}
    const x=resolve(id);
    history.replaceState(null,'',location.pathname+location.search);
    if(!x){
      notify('找不到这段对话，请确认原主机和登录后刷新列表。');
      return true;
    }
    const flags=settings(x);
    if(x.archived||flags.hidden||flags.trashed){
      const box=dialog(x.trashed||flags.trashed?'从「最近删除」恢复？':'恢复已归档的对话？');
      box.error.before(node('p','mt-summary',[label(x),x.profileName,x.cwd].filter(Boolean).join(' · ')));
      box.save.textContent='恢复并打开';
      box.show(()=>restore(x));
      return true;
    }
    show(x).then(ok=>{if(!ok)notify('对话暂时无法打开，请确认原主机已连接。')}).catch(notify);
    return true;
  }
  return {bySession,views,settings,decorateProjects,row,actions,readHere,move,header,link,fork};
};
