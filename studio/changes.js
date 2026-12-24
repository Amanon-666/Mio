// Read the selected project's working tree. Comments gather in the panel and
// reach the originating draft together, when the reader asks. No staging or file writes.
window.MioChanges=(()=>{
  const root=document.documentElement;
  const labels={A:'新增',M:'修改',D:'删除',R:'重命名',T:'类型变化',U:'冲突'};
  let current;
  const drafts=new Map();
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
    const {FileDiff,processFile}=await import('/vendor/diffs/index.js');
    if(signal.aborted)return;
    // The host supplies a single file's hunks. Never parse a user-controlled
    // path as a patch header (Git permits tabs, spaces and embedded newlines).
    const data=processFile('--- file\n+++ file\n'+diff,{throwOnError:true});
    data.name=file.path;
    data.lang='text';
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
      if(session&&type!=='additions')row.append(button(annotate?'批注这段改动':'引用这段改动',annotate?'message-square':'messages-square',()=>quoteHunk(h)));
      const old='原文 '+h.deletionStart, next='改后 '+h.additionStart;
      row.append(node('span','',type==='deletions'?old:type==='additions'?next:
        !h.deletionCount?next:!h.additionCount?old:old+' · '+next));
      if(!type)return row;
      // Pierre slots separators into the line-number gutter. The label
      // spans the column but must not increase the gutter's intrinsic width.
      const gap=node('div','mch-gap');
      gap.append(row);
      return gap;
    }
    // Line numbers in partial patches refer to the file, not the compact
    // arrays. Only offer a range contained in one visible side and hunk.
    const selected=button(annotate?'批注所选行':'引用所选行',annotate?'message-square':'messages-square',null,true);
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
    const style=()=>panel.clientWidth>=600&&file.status!=='A'&&file.status!=='D'?'split':'unified';
    const theme=()=>root.dataset.theme==='dark-tech'?'dark':'light';
    const options={diffStyle:style(),themeType:theme(),preferredHighlighter:'shiki-js',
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
    if(data.kind==='special')return '链接或特殊文件，仅显示文件信息';
    if(data.kind==='binary')return '二进制文件';
    if(data.kind==='large')return '文件或差异较大，仅显示文件信息';
    if(data.mode)return data.mode==='100755'?'已添加执行权限':'已移除执行权限';
    if(file.untracked&&file.status==='M')return data.kind==='metadata'?'文件仍在工作区，内容与 HEAD 一致':'文件仍在工作区';
    if(data.kind==='metadata')return file.status==='R'?'仅路径变化':'文件内容为空';
    return file.untracked?'未跟踪的新文件':'';
  }
  function fileRow(file,{request,session,signal,annotate}){
    const item=node('details','mch-file'),summary=node('summary'),body=node('div','mch-body');
    item.dataset.status=file.status;
    const path=node('span','mch-path');
    path.append(node('bdi','',file.path));
    path.title=file.path;
    summary.append(DualIcon('chevron-right',14),path);
    if(file.added)summary.append(node('span','mch-plus','+'+file.added));
    if(file.removed)summary.append(node('span','mch-minus','−'+file.removed));
    summary.append(node('small','mch-kind',file.untracked&&file.status==='M'?'取消跟踪':labels[file.status]));
    item.append(summary,body);
    item.ontoggle=async()=>{
      if(!item.open||body.childElementCount)return;
      body.append(node('p','mch-note','正在读取…'));
      try{
        const data=await request(file.path);
        if(!item.isConnected)return;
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
      }catch(e){body.replaceChildren(node('p','mch-note',e.message))}
    };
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
    current.controller.abort();
    current.panel.remove();
    current=null;
  }
  async function open({session,request,anchor,only}){
    if(current?.id===session.dialogId&&current.cwd===session.cwd&&!only&&!current.only){
      MioSide.present('changes',current.panel,anchor);
      return;
    }
    release();
    const panel=node('section','mch-panel');
    current={panel,id:session.dialogId,cwd:session.cwd,only};
    panel.dataset.i18nSkip='';panel.ariaLabel='改动';panel.id='mio-changes';
    const header=node('header','mch-head'),count=node('span','mch-count');
    const title=node('strong','',session.cwd.split('/').filter(Boolean).at(-1));
    title.title=session.cwd;
    const refresh=button('刷新改动','rotate-ccw',load);
    header.append(title,count,refresh);
    const scope=node('div','mch-scope'),list=node('div','mch-list');
    list.tabIndex=0;list.ariaLabel='改动文件';count.role=scope.role='status';
    const review=comments(session);
    panel.append(header,scope,list,review.el);
    MioSide.present('changes',panel,anchor);
    async function load(){
      current.controller?.abort();
      const {signal}=current.controller=new AbortController();
      if(panel.contains(document.activeElement))list.focus({preventScroll:true});
      refresh.disabled=true;
      count.textContent='正在读取…';scope.textContent='';
      list.replaceChildren();
      try{
        const result=await request();
        if(!panel.isConnected)return;
        count.textContent='';
        if(!result.git){
          list.append(node('p','mch-empty','这个项目没有使用 Git。'));
          return;
        }
        if(only){
          // These files changed while a member worked. Show how they stand now.
          const wanted=new Set(only.paths);
          result.files=result.files.filter(f=>wanted.has(f.path));
        }
        // The whole project needs one line. Only a member's own files get a second.
        if(only){
          const settled=only.paths.length-result.files.length;
          scope.textContent=only.title+(only.count>only.paths.length?'，仅展示前 '+only.paths.length+' 个':'')+
            (settled?'，'+settled+' 个当前没有差异':'');
        }else if(result.files.length)count.textContent=result.files.length+(result.head?' 个未提交的改动':' 个改动，尚无提交');
        count.title=result.head?'整个项目，对比上次提交 '+result.head:'';
        if(!result.files.length)list.append(node('p','mch-empty',only?'这些文件现在没有未提交的改动。':'工作区没有未提交的改动。'));
        // Only materialise another page when the reader nears its edge.
        const options={request,session,signal,annotate:review.start};
        const add=()=>{
          list.append(...result.files.splice(0,40).map(file=>fileRow(file,options)));
          if(!result.files.length)return;
          const more=button('载入更多改动','chevron-down',next,true);
          const observer=new IntersectionObserver(entries=>{
            if(entries.some(e=>e.isIntersecting))next();
          },{root:list,rootMargin:'400px'});
          const stop=()=>observer.disconnect();
          function next(){
            if(!more.isConnected||signal.aborted)return;
            stop();signal.removeEventListener('abort',stop);
            more.remove();add();
          }
          signal.addEventListener('abort',stop,{once:true});
          list.append(more);observer.observe(more);
        };
        add();
      }catch(e){
        count.textContent='';
        list.append(node('p','mch-empty',e.message));
      }finally{refresh.disabled=false}
    }
    return load();
  }
  return {open,release,patch,owner:()=>current?.id};
})();
