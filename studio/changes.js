// Review the selected project's working tree and keep comments with the originating draft.
window.MioChanges=(()=>{
  const root=document.documentElement;
  const labels={A:'新增',D:'删除',R:'重命名',T:'类型变化',U:'冲突'};
  let current;
  const drafts=new Map(),messages=new Map();
  function node(tag,cls='',text){
    const el=document.createElement(tag);
    el.className=cls;
    if(text!==undefined)el.textContent=text;
    return el;
  }
  function button(label,icon,run,show=false){
    const b=node('button','mch-button');
    b.type='button';b.title=b.ariaLabel=label;
    b.append(DualIcon(icon,15));
    if(show)b.append(label);
    b.onclick=run;
    return b;
  }
  function size(bytes){
    if(bytes<1024)return bytes+' B';
    return bytes<1048576?(bytes/1024).toFixed(1)+' KB':(bytes/1048576).toFixed(1)+' MB';
  }
  async function patch(diff,file,session,info,signal,annotate){
    const {FileDiff,processFile,languageOf}=await import('/vendor/diffs/index.js');
    if(signal.aborted)return;
    // The host supplies a single file's hunks. Never parse a user-controlled
    // path as a patch header (Git permits tabs, spaces and embedded newlines).
    const data=processFile('--- file\n+++ file\n'+diff,{throwOnError:true});
    data.name=file.path;
    data.lang=languageOf(file.path);
    const prose=/\.(?:md|mdx|markdown|tex|txt)$/i.test(file.path);
    const scroll=node('div','mch-diff'+(prose?' mch-prose':''));
    scroll.tabIndex=0;scroll.ariaLabel='文件差异';
    info.after(scroll);

    function quote(location,text){
      // A long generated section is cheaper to locate than to copy.
      const part={path:file.path,location,text:text.length>1800?'':text};
      if(annotate)annotate(part);else MioTalk.quoteFile(session,part);
    }
    const lines=(old,first,last)=>(old?'原文':'改后')+'第 '+first+(last>first?'–'+last:'')+' 行';
    function quoteHunk(h){
      const changed=[];
      for(const block of h.hunkContent){
        if(block.type!=='change')continue;
        for(const [side,sign] of [['deletion','-'],['addition','+']]){
          const index=block[side+'LineIndex'];
          const touched=data[side+'Lines'].slice(index,index+block[side+'s']);
          for(const line of touched)changed.push(sign+line.replace(/\r?\n$/,''));
        }
      }
      const side=h.additionCount?'addition':'deletion';
      quote(lines(side==='deletion',h[side+'Start'],h[side+'Start']+h[side+'Count']-1),changed.join('\n'));
    }
    function header({hunkIndex,type}){
      const h=data.hunks[hunkIndex];
      const row=node('div','mch-hunk');
      if(session&&type!=='additions')row.append(button(annotate?'批注这段改动':'引用这段改动',annotate?'message-square':'text-quote',()=>quoteHunk(h)));
      row.append(node('span','','第 '+(type==='deletions'||!h.additionCount?h.deletionStart:h.additionStart)+' 行'));
      if(!type)return row;
      // Pierre slots separators into the line-number gutter. The label
      // spans the column but must not increase the gutter's intrinsic width.
      const gap=node('div','mch-gap');
      gap.append(row);
      return gap;
    }
    // Line numbers in partial patches refer to the file, not the compact
    // arrays. Only offer a range contained in one visible side and hunk.
    const selected=button(annotate?'批注所选行':'引用所选行',annotate?'message-square':'text-quote',null,true);
    selected.hidden=true;
    if(session)info.append(selected);
    function onLineSelected(range){
      selected.hidden=true;
      if(!range||(range.endSide&&range.endSide!==range.side))return;
      const old=range.side==='deletions',side=old?'deletion':'addition';
      const first=Math.min(range.start,range.end),last=Math.max(range.start,range.end);
      const h=data.hunks.find(h=>h[side+'Start']<=first&&last<h[side+'Start']+h[side+'Count']);
      if(!h)return;
      const idx=h[side+'LineIndex']+first-h[side+'Start'];
      const place=lines(old,first,last);
      selected.onclick=()=>quote(place,data[side+'Lines'].slice(idx,idx+last-first+1).join('').trimEnd());
      selected.hidden=false;
    }
    const panel=scroll.closest('.mch-panel,.mi-turn-changes,.mi-approval')||scroll;
    // Two columns need room for two lines of code, not just for two columns.
    const style=()=>panel.clientWidth>=900&&file.status!=='A'&&file.status!=='D'?'split':'unified';
    const theme=()=>root.dataset.theme==='dark-tech'?'dark':'light';
    const options={diffStyle:style(),theme:{light:'mio',dark:'mio'},themeType:theme(),preferredHighlighter:'shiki-js',
      lineDiffType:prose?'char':'word',overflow:prose?'wrap':'scroll',disableFileHeader:true,diffIndicators:'classic',
      hunkSeparators:header,enableLineSelection:!!session,onLineSelected,disableErrorHandling:true};
    let layout=options.diffStyle;
    const viewer=new FileDiff(options);
    // Pierre adds separators only where Git omitted unchanged lines.
    if(!data.hunks[0].collapsedBefore)scroll.append(header({hunkIndex:0}));
    viewer.render({fileDiff:data,containerWrapper:scroll});
    const resize=new ResizeObserver(()=>{
      if(!panel.clientWidth||style()===layout)return;
      layout=style();
      viewer.setOptions({...options,diffStyle:layout,themeType:theme()});
      viewer.rerender();
    });
    const colors=new MutationObserver(()=>viewer.setThemeType(theme()));
    resize.observe(panel);
    colors.observe(root,{attributeFilter:['data-theme']});
    signal.addEventListener('abort',()=>{
      resize.disconnect();colors.disconnect();viewer.cleanUp();
    },{once:true});
  }
  function note(file,data){
    if(data.partial==='some')return '有几处后来又改过，没有列出';
    if(data.partial)return data.diff?'后来又改过，这里是最后一次修改':'后来又改过，看不到开始时的内容';
    if(data.kind==='special')return '链接或特殊文件，仅显示文件信息';
    if(data.kind==='binary')return '二进制文件';
    if(data.kind==='large')return '文件或差异较大，仅显示文件信息';
    if(data.mode)return data.mode==='100755'?'已添加执行权限':'已移除执行权限';
    if(file.untracked&&file.status==='M')return data.kind==='metadata'?'文件仍在工作区，内容与 HEAD 一致':'文件仍在工作区';
    if(data.kind==='metadata')return file.status==='R'?'仅路径变化':'文件内容为空';
    return file.untracked?'未跟踪的新文件':'';
  }
  function fileRow(file,{request,session,signal,annotate,choose,discard}){
    const item=node('details','mch-file'),summary=node('summary'),body=node('div','mch-body');
    item.dataset.status=file.status;
    const path=node('span','mch-path');
    const cut=file.path.lastIndexOf('/'),folder=node('span','mch-folder');
    folder.append(node('bdi','',cut<0?'':file.path.slice(0,cut)));
    path.append(node('b','',file.path.slice(cut+1)),folder);
    path.title=file.path;
    if(choose){
      const check=item.mioCheck=node('input','mch-check');
      check.type='checkbox';check.ariaLabel='选择 '+file.path;
      check.onclick=e=>e.stopPropagation();
      check.onchange=()=>choose(file.path,check.checked);
      summary.append(check);
    }
    summary.append(DualIcon('chevron-right',14),path);
    if(file.added)summary.append(node('span','mch-plus','+'+file.added));
    if(file.removed)summary.append(node('span','mch-minus','−'+file.removed));
    // Most files were edited. Only say so when it was something else.
    const kind=file.untracked&&file.status==='M'?'取消跟踪':file.status!=='M'&&labels[file.status];
    if(kind)summary.append(node('small','mch-kind',kind));
    if(discard&&!file.special){
      const drop=item.mioDiscard=button('丢弃改动','trash-2',null,true);
      drop.classList.add('mch-discard');
      function confirm(on){
        drop.toggleAttribute('data-confirm',on);
        drop.title=drop.ariaLabel=on?'确认丢弃':'丢弃改动';
        drop.lastChild.textContent=drop.title;
      }
      drop.onclick=e=>{
        e.preventDefault();e.stopPropagation();
        if(!drop.hasAttribute('data-confirm')){confirm(true);drop.focus({preventScroll:true});return}
        confirm(false);discard(file.path);
      };
      drop.onpointerleave=drop.onblur=()=>confirm(false);
      item.onkeydown=e=>{
        if(e.key==='Escape'&&drop.hasAttribute('data-confirm')){e.preventDefault();e.stopPropagation();confirm(false)}
      };
      summary.append(drop);
    }
    item.append(summary,body);
    async function load(){
      if(signal.aborted||!item.open)return;
      body.replaceChildren(node('p','mch-note','正在读取…'));
      try{
        const data=await request(file.path);
        if(signal.aborted||!item.isConnected)return;
        // Folded again before the answer came. Opening it asks once more.
        if(!item.open)return body.replaceChildren();
        const info=node('div','mch-meta');
        const bytes=data.current?data.size:data.previousSize;
        const length=data.kind==='large'&&data.current&&data.previousSize!=null
          ?size(data.previousSize)+' → '+size(data.size):bytes!==undefined&&size(bytes);
        const meta=[note(file,data),length].filter(Boolean);
        info.append(node('span','',meta.join(' · ')));
        const kind=MioPreview.kind({path:file.path});
        if(data.current&&data.kind!=='large'&&kind&&(data.kind!=='binary'||kind==='pdf'||kind==='image')){
          info.append(button('预览','file-text',()=>{
            // The Changes tab keeps its scroll position while reading the file.
            MioPreview.open(MioPreview.ref(session,{path:session.cwd.replace(/\/$/,'')+'/'+file.path}),true);
          },true));
        }
        body.replaceChildren();
        if(file.from)body.append(node('p','mch-note','原路径 · '+file.from));
        body.append(info);
        if(data.diff)await patch(data.diff,file,session,info,signal,annotate);
      }catch(e){
        if(signal.aborted||!item.isConnected)return;
        body.replaceChildren();
        if(item.open)body.append(node('p','mch-note',e.message),button('重试','rotate-ccw',load,true));
      }
    }
    item.ontoggle=()=>{if(!body.childElementCount)return load()};
    return item;
  }
  function comments(session){
    const key=JSON.stringify([session.hostId,session.dialogId||session.sessionId,session.cwd]);
    const draft=drafts.get(key)||{rows:[],part:null,text:''};

    const el=node('section','mch-review'),rows=node('div','mch-comments'),form=node('form','mch-comment-form');
    const place=node('small'),input=node('textarea'),foot=node('div','mch-review-foot'),count=node('span');
    el.ariaLabel='批注';
    input.rows=2;input.ariaLabel='批注内容';input.placeholder='这里要怎么改？';input.maxLength=4000;
    const add=button('添加','check',null,true),cancel=button('取消','x',()=>{draft.part=null;draft.text='';paint()});
    add.type='submit';
    const top=node('div','mch-comment-place');
    top.append(place,cancel);
    form.append(top,input,add);
    const send=button('放进输入框','arrow-up',()=>{
      // quoteFile writes at the start of the draft, so go backwards to keep order.
      while(draft.rows.length){
        if(!MioTalk.quoteFile(session,draft.rows.at(-1)))break;
        draft.rows.pop();
      }
      paint();
    },true);
    send.classList.add('mch-primary');
    foot.append(count,send);
    el.append(rows,form,foot);
    const where=part=>part.path.split('/').at(-1)+' · '+part.location;
    function paint(){
      if(draft.rows.length||draft.part)drafts.set(key,draft);
      else drafts.delete(key);
      rows.replaceChildren(...draft.rows.map(part=>{
        const row=node('div','mch-comment'),body=node('div');
        const label=node('small','',where(part));label.title=part.path;
        body.append(label,node('p','',part.comment));
        row.append(body,button('删除批注','x',()=>{draft.rows.splice(draft.rows.indexOf(part),1);paint()}));
        return row;
      }));
      rows.hidden=!draft.rows.length;
      foot.hidden=!!draft.part||!draft.rows.length;
      count.textContent=draft.rows.length+' 条批注';
      form.hidden=!draft.part;
      if(draft.part){place.textContent=where(draft.part);place.title=draft.part.path;input.value=draft.text}
      add.disabled=!input.value.trim();
      el.hidden=!draft.part&&!draft.rows.length;
    }
    input.oninput=()=>{draft.text=input.value;add.disabled=!input.value.trim()};
    input.onkeydown=e=>{
      if(e.isComposing||e.keyCode===229)return;
      if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();if(!add.disabled)form.requestSubmit()}
      else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();cancel.click()}
    };
    form.onsubmit=e=>{
      e.preventDefault();
      if(!draft.part||!input.value.trim())return;
      draft.rows.push({...draft.part,comment:input.value.trim()});
      draft.part=null;draft.text='';input.value='';paint();
    };
    paint();
    // Picking other lines keeps what has been typed so far.
    return {el,start(part){draft.part=part;paint();input.focus()}};
  }
  function release(){
    if(!current)return;
    current.release();
    current.panel.remove();
    current=null;
  }
  async function open({session,request,anchor,only,drafts}){
    if(current&&current.id===session.dialogId&&current.cwd===session.cwd&&!only&&!current.only){
      MioSide.present('changes',current.panel,anchor);
      return refresh();
    }
    release();
    const panel=node('section','mch-panel');
    const state=current={panel,id:session.dialogId,cwd:session.cwd,only,load};
    panel.dataset.i18nSkip='';panel.ariaLabel='改动';panel.id='mio-changes';
    const header=node('header','mch-head'),count=node('span','mch-count');
    const title=node('strong','',session.cwd.split('/').filter(Boolean).at(-1));
    title.title=session.cwd;
    const reload=button('刷新改动','rotate-ccw',load);
    // Only for a checkout of its own: the folder in use is never removed here.
    const drop=button('删除这份目录','trash-2',()=>{
      if(!drop.hasAttribute('data-confirm')){arm(true);return}
      arm(false);mutate('tree-remove');
    },true);
    drop.classList.add('mch-drop');drop.hidden=true;drop.onblur=drop.onpointerleave=()=>arm(false);
    function arm(on){
      drop.toggleAttribute('data-confirm',on);
      drop.title=drop.ariaLabel=!on?'删除这份目录':files.length?'确认，目录进废纸篓':result.tree.ahead?'确认，分支保留':'确认删除';
      drop.lastChild.textContent=on?drop.title:'';
    }
    arm(false);
    const all=node('input','mch-check');all.type='checkbox';all.ariaLabel='全选改动';all.hidden=true;
    header.append(all,title,count,drop,reload);
    const scope=node('div','mch-scope'),list=node('div','mch-list');
    list.tabIndex=0;list.ariaLabel='改动文件';count.role=scope.role='status';
    const review=comments(session);
    const form=node('form','mch-git'),message=node('textarea'),failure=node('div','mch-git-error');
    const main=node('button','mch-button mch-primary'),remote=node('button','mch-button');
    main.type='submit';remote.type='button';
    failure.role='status';
    message.rows=2;message.placeholder=message.ariaLabel='提交说明';message.value=messages.get(session.cwd)||'';
    message.oninput=()=>{messages.set(session.cwd,message.value);controls()};
    message.onkeydown=e=>{
      if(e.key==='Enter'&&e.metaKey&&!e.isComposing&&e.keyCode!==229){
        e.preventDefault();if(action==='commit'&&!main.disabled)form.requestSubmit();
      }
    };
    form.onsubmit=e=>{e.preventDefault();if(!main.disabled)mutate(action)};
    remote.onclick=()=>mutate(sync);
    const actions=node('div','mch-actions'),propose=node('a','mch-button','开 PR');
    propose.target='_blank';propose.rel='noopener';propose.title='在 GitHub 上打开';
    // The conversation's own assistant reads the chosen files once and writes
    // the message here. Nothing is committed until the button is pressed.
    const draft=button('让助手写提交说明','pencil-line',async()=>{
      const paths=[...selected],before=message.value;
      drafting=true;issue();controls();
      try{
        const {message:text}=await MioBoard.api('chat',{...result.target,op:'draft-message',paths});
        // Words typed while waiting stay, below the ones that were asked for.
        const typed=messages.get(session.cwd)||'';
        const next=typed===before?text:text+'\n\n'+typed;
        messages.set(session.cwd,next);
        if(current?.cwd===session.cwd)current.fill?.(next);
      }catch(error){if(current===state)issue(error)}
      finally{drafting=false;if(current===state)controls()}
    },true);
    draft.classList.add('mch-draft');
    actions.append(draft,propose,remote,main);
    form.hidden=true;form.append(message,actions);
    panel.append(header,scope,list,review.el,failure);
    if(!only)panel.append(form);
    const rows=new Map(),selected=new Set();
    const freshHead=node('h3','mch-part','未提交'),doneHead=node('h3','mch-part');
    let files=[],past=[],result,action,sync,pending=false,drafting=false,readError=false,issued=0,length=40;
    const more=button('载入更多改动','chevron-down',nextPage,true);
    const empty=node('p','mch-empty');
    const observer=new IntersectionObserver(entries=>{
      if(entries.some(e=>e.isIntersecting))nextPage();
    },{root:list,rootMargin:'400px'});
    observer.observe(more);
    state.release=()=>{
      clearTimeout(state.timer);observer.disconnect();
      for(const row of rows.values())row.controller.abort();
    };
    MioSide.present('changes',panel,anchor);

    function issue(error){
      readError=false;
      failure.replaceChildren();
      if(!error)return;
      failure.append(node('p','',error.error||error.message));
      if(error.conflict){
        const ask='把 '+result.tree.into+' 合并到当前分支，解决冲突后提交。有冲突的文件：\n'+error.files.map(name=>'- '+name).join('\n');
        failure.append(button('让助手解决','',()=>MioTalk.suggest(session,ask),true));
      }
      if(error.output){
        const details=node('details');
        details.append(node('summary','','Git 输出'),node('pre','',error.output));
        failure.append(details);
      }
    }
    function choose(name,on){selected[on?'add':'delete'](name);controls()}
    all.onchange=()=>{
      selected.clear();
      if(all.checked)for(const file of files)if(!file.special)selected.add(file.path);
      controls();
    };
    function controls(){
      if(only||!result)return;
      if(!result.git){
        form.hidden=all.hidden=true;
        for(const {el} of rows.values())if(el.mioDiscard)el.mioDiscard.disabled=pending;
        return;
      }
      const available=files.filter(file=>!file.special).length,blocked=!!result.operation;
      all.hidden=!available;
      all.checked=!!available&&selected.size===available;
      all.indeterminate=!!selected.size&&selected.size<available;
      all.disabled=pending||blocked;
      for(const {el,file,done} of rows.values()){
        if(done)continue;
        el.mioCheck.checked=selected.has(file.path);
        el.mioCheck.disabled=pending||blocked||file.special;
        if(el.mioDiscard)el.mioDiscard.disabled=pending||blocked;
      }
      // Commits already made can go out while other files are still being edited.
      // A branch of its own starts from commits that belong to the project. It
      // has something to push, or to bring back, only once it has its own.
      const tree=result.tree,joins=!!(tree?.ahead&&tree.into);
      sync=!result.head||result.detached||tree&&!tree.ahead?'':result.behind?'pull':
        result.hasRemote&&(result.ahead||!result.upstream&&result.remote)?'push':'';
      action=available?'commit':joins?'tree-merge':sync;
      const syncing=sync==='pull'?'拉取 '+result.behind+' 个提交':result.ahead&&(!tree||result.upstream)?'推送 '+result.ahead+' 个提交':'推送分支';
      drop.hidden=!tree;drop.disabled=pending||blocked;
      remote.hidden=!sync||action===sync;
      remote.disabled=pending||blocked;
      remote.textContent=syncing;
      main.hidden=!action;
      main.disabled=pending||blocked||action==='commit'&&(!selected.size||!message.value.trim());
      main.textContent=pending?'处理中…':action==='commit'?(selected.size?'提交 '+selected.size+' 个文件':'提交'):action==='tree-merge'?'合回 '+tree.into:syncing;
      draft.hidden=!drafts||!available||!!message.value.trim()&&!drafting;
      draft.disabled=pending||blocked||drafting||!selected.size;
      draft.lastChild.textContent=drafting?'正在写…':'写说明';
      // Only once everything is out: a request shows what GitHub already has.
      propose.hidden=!result.propose||!!result.ahead||!!tree&&!tree.ahead||pending;
      if(!propose.hidden)propose.href=result.propose;
      message.disabled=pending;message.hidden=!available;
      form.hidden=!action&&propose.hidden;
    }
    async function mutate(op,path){
      if(only||pending||!op||!result?.target)return;
      const submitted=message.value,paths=[...selected];
      pending=true;issue();controls();
      try{
        const data=op==='commit'?{paths,message:submitted}:op==='discard'?{path,...!result.git&&{version:files.find(file=>file.path===path)?.version}}:{};
        const response=await MioBoard.api('chat',{...result.target,op,...data});
        if(!response.ok){if(current===state)issue(response)}
        else if(op==='tree-merge')MioTalk.notify('已合回 '+result.tree.into);
        else if(op==='tree-remove'){
          MioTalk.notify(response.kept?'目录已删除，分支 '+response.kept+' 还在':'目录和分支都已删除');
          if(current===state){pending=false;MioSide.close()}
        }
        else if(op==='commit'&&messages.get(session.cwd)===submitted){
          messages.delete(session.cwd);
          if(current?.cwd===session.cwd)current.clearMessage?.(submitted);
        }
      }catch(error){if(current===state)issue(error)}
      finally{
        pending=false;
        if(current===state){controls();await load()}
        else if(current?.cwd===session.cwd)refresh();
      }
    }
    state.fill=text=>{message.value=text;controls()};
    state.clearMessage=previous=>{if(message.value===previous){message.value='';controls()}};

    function nextPage(){
      if(current!==state||panel.hidden||!more.isConnected)return;
      length+=40;render();
    }
    function render(){
      const scroll=list.scrollTop,active=document.activeElement;
      // The same file can be in both parts, so a key says which one it is.
      const entries=[...files.map(file=>({key:file.path,file})),...past.map(file=>({key:'\0'+file.path,file,done:true}))];
      const page=entries.slice(0,length),wanted=new Set(page.map(row=>row.key));
      for(const [name,row] of rows)if(!wanted.has(name)){
        row.controller.abort();row.el.remove();rows.delete(name);
      }
      const nodes=[];
      let focus;
      for(const {key,file,done} of page){
        const head=done?doneHead:past.length?freshHead:null;
        if(head&&!nodes.includes(head))nodes.push(head);
        const previous=rows.get(key),mark=JSON.stringify(file);
        let row=previous;
        if(!row||row.mark!==mark){
          const controller=new AbortController();
          const el=fileRow(file,{request:path=>request(path,done),session,signal:controller.signal,annotate:review.start,
            choose:only||done||!result.git?undefined:choose,discard:only||done||file.partial?undefined:name=>mutate('discard',name)});
          if(previous){
            el.open=previous.el.open;
            if(previous.el.contains(active))focus=active===previous.el.mioCheck?el.mioCheck:
              active===previous.el.mioDiscard?el.mioDiscard:el.firstChild;
            previous.controller.abort();previous.el.remove();
          }
          row={el,file,mark,controller,done};rows.set(key,row);
        }
        nodes.push(row.el);
      }
      if(!entries.length)nodes.push(empty);
      else empty.remove();
      if(entries.length>length)nodes.push(more);
      else more.remove();
      for(const head of [freshHead,doneHead])if(!nodes.includes(head))head.remove();
      for(const [i,el] of nodes.entries())if(list.children[i]!==el)list.insertBefore(el,list.children[i]||null);
      controls();
      list.scrollTop=scroll;
      focus?.focus({preventScroll:true});
    }
    async function load(){
      if(current!==state||panel.hidden||pending)return;
      const serial=++issued;
      state.readAt=Date.now();reload.disabled=true;
      if(!result)count.textContent='正在读取…';
      try{
        const next=await request();
        if(current!==state||serial!==issued)return;
        if(readError)issue();
        const previous=new Set(files.map(file=>file.path));
        const allSelected=files.every(file=>file.special||selected.has(file.path));
        const limited=only&&new Set(only.paths);
        files=limited?next.files.filter(f=>limited.has(f.path)):next.files;
        const available=new Set(files.filter(file=>!file.special).map(file=>file.path));
        for(const name of selected)if(!available.has(name))selected.delete(name);
        for(const file of files)if(!file.special&&(result?!previous.has(file.path)&&allSelected:!next.hasStaged||file.staged))
          selected.add(file.path);
        result=next;
        past=!only&&next.done?.files||[];
        if(past.length){
          const {titles}=next.done,into=next.tree?.into;
          doneHead.replaceChildren('已提交，还没'+(into?'合回 '+into:'推送'),node('span','',titles.length+' 个提交'));
          doneHead.title=titles.join('\n');
        }
        count.textContent='';
        scope.textContent='';
        empty.textContent=only?'这些文件现在没有未提交的改动':result.git?'工作区没有未提交的改动':'这段对话还没有改过文件';
        if(result.git)title.textContent=result.branch;
        title.title=[session.cwd,result.upstream,result.ahead?'领先 '+result.ahead:'',result.behind?'落后 '+result.behind:''].filter(Boolean).join('\n');
        if(only){
          const settled=only.paths.length-files.length;
          scope.textContent=only.title+(only.count>only.paths.length?'，仅展示前 '+only.paths.length+' 个':'')+
            (settled?'，'+settled+' 个当前没有差异':'');
        }else{
          if(files.length)count.textContent=result.git?files.length+' 个改动':'这段对话改了 '+files.length+' 个文件';
          if(result.operation)scope.textContent='Git 正在处理 '+result.operation+'，到终端继续';
        }
        render();
      }catch(e){
        if(current===state&&serial===issued){
          count.textContent='';
          if(!failure.firstChild||readError){issue(e);readError=true}
        }
      }finally{if(serial===issued)reload.disabled=false}
    }
    return load();
  }
  function refresh(){
    const state=current;
    if(!state||state.panel.hidden||!state.panel.isConnected||state.timer)return;
    const wait=1000-(Date.now()-(state.readAt||0));
    if(wait<=0)return state.load();
    state.timer=setTimeout(()=>{state.timer=null;if(current===state&&!state.panel.hidden)state.load()},wait);
  }
  window.addEventListener('focus',refresh);
  return {open,release,patch,refresh,owner:()=>current?.id};
})();
