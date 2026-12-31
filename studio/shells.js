// Plain shells, below the conversation and belonging to its project. Turning
// to another conversation of the project leaves them alone. Turning to another
// project brings that project's own. Where there is none, nothing is shown.
window.MioShells=(()=>{
  const root=document.documentElement;
  const remote=new URLSearchParams(location.search).get('mio')==='remote';
  const views=new Map(),chosen=new Map(),fresh=new Map();
  const heightKey='mio.shell.height',foldKey='mio.shell.folded';
  const folded=new Set(JSON.parse(localStorage.getItem(foldKey)||'[]'));
  let rows=[],origin,frame,creating;
  const el=(tag,name='',text)=>{const e=document.createElement(tag);e.className=name;if(text!==undefined)e.textContent=text;return e};
  function button(title,icon,action){
    const b=el('button');
    b.type='button';b.title=b.ariaLabel=title;b.append(DualIcon(icon,15));b.onclick=action;
    return b;
  }
  const dock=el('section','sh'),head=el('header','sh-head'),tabs=el('div','sh-tabs'),stage=el('div','sh-stage'),grip=el('div','sh-grip');
  dock.id='mio-shells';dock.ariaLabel='项目终端';dock.dataset.i18nSkip='';dock.hidden=true;
  tabs.role='tablist';tabs.ariaLabel='项目终端';
  const add=button('新建终端 ⌘T','plus',()=>create());
  const fold=button('收起 ⌘J','chevron-down',()=>hide());
  const hand=button('引用到对话 ⌘L','text-quote',()=>handOver());
  head.append(tabs,add,el('span','sh-fill'),hand,fold);
  dock.append(grip,head,stage);
  document.querySelector('.shell').append(dock);

  // The project of the conversation in front. The wall and the call graph
  // are not about one project.
  function place(){
    if(remote||root.classList.contains('mio-terminal-wall')||
      root.classList.contains('mb-open')&&!root.classList.contains('mio-split'))return;
    const x=window.MioTalk?.fileView();
    return x?.host==='mac'&&x.cwd||undefined;
  }
  const mine=cwd=>cwd?rows.filter(r=>r.cwd===cwd):[];
  const active=(cwd=place())=>{const all=mine(cwd);return all.find(r=>r.id===chosen.get(cwd))||all.at(-1)};
  const shown=()=>!dock.hidden;
  const focused=()=>dock.contains(document.activeElement);
  const saveFolds=()=>localStorage.setItem(foldKey,JSON.stringify([...folded].slice(-100)));

  function show(p,on){
    if(p.painting===on)return;
    p.painting=on;p.box.hidden=!on;
    if(on)p.flushOutput?.();
    p.onPaint?.(on);
    if(on)p.fitTerminal?.();
  }
  function view(row){
    let p=views.get(row.id);
    if(p)return p;
    const box=el('div','mb-pty');
    p={key:row.id,box,painting:true};
    views.set(row.id,p);stage.append(box);
    p.screen=MioBoard.ptyScreen(p,box,{id:row.id,card:{key:row.id,host:'mac',cwd:row.cwd},shown:()=>shown()&&p.painting});
    p.marks=[];
    p.term.onData(input=>{
      if(!input.includes('\r'))return;
      p.entered=true;
      // A command starts here, unless a program is what reads the line.
      const now=rows.find(r=>r.id===row.id),b=p.term.buffer.active;
      if(now?.busy||b.type!=='normal')return;
      let up=0;
      while(b.getLine(b.baseY+b.cursorY-up)?.isWrapped)up++;
      p.marks=[...p.marks,p.term.registerMarker(-up)].filter(Boolean).slice(-6);
    });
    p.receive=chunk=>{
      if(chunk.closed)return ended(row.id);
      if(p.entered)settle(p);
      if('program' in chunk){
        const now=rows.find(r=>r.id===row.id);
        if(now){now.program=chunk.program;now.busy=chunk.busy;paintTabs()}
      }
      box.classList.toggle('sh-away',!!chunk.disconnected);
      if(chunk.disconnected)p.screen.offline();
      else if(chunk.reset)p.screen.replay(chunk);
      else if(chunk.data)p.screen.write(chunk.data);
    };
    MioBoard.syncOutputs(0);
    return p;
  }
  // A command that has finished may have written files, or committed them.
  function settle(p){
    clearTimeout(p.settling);
    p.settling=setTimeout(()=>{
      if(rows.find(r=>r.id===p.key)?.busy)return;
      p.entered=false;MioChanges.refresh();
    },600);
  }
  function drop(id){
    const p=views.get(id);
    if(!p)return;
    clearTimeout(p.settling);views.delete(id);p.screen.dispose();p.box.remove();
  }
  function ended(id){
    const at=focused(),row=rows.find(r=>r.id===id),all=row?mine(row.cwd):[],i=all.indexOf(row);
    rows=rows.filter(r=>r.id!==id);fresh.delete(id);drop(id);
    if(row&&chosen.get(row.cwd)===id){
      const next=all[i+1]||all[i-1];
      if(next)chosen.set(row.cwd,next.id);else chosen.delete(row.cwd);
    }
    paint();
    if(at)shown()?focus():giveBack();
  }

  const name=row=>{
    const word=r=>r.program||'终端',at=mine(row.cwd).filter(r=>word(r)===word(row)).indexOf(row);
    return word(row)+(at>0?' '+(at+1):'');
  };
  // Where the programs still running in a project say they can be reached.
  function addresses(cwd){
    const found=new Map();
    for(const row of mine(cwd)){
      const buffer=views.get(row.id)?.term?.buffer.active;
      if(!buffer||row.program&&!row.busy)continue;
      for(let i=buffer.length-1,end=Math.max(0,i-600);i>=end;i--)
        for(const {raw} of MioWeb.links(buffer.getLine(i)?.translateToString(true)||''))
          // The latest address of each server.
          if(MioWeb.local(raw)&&!found.has(new URL(raw).host))found.set(new URL(raw).host,{url:raw,name:name(row)});
    }
    return [...found.values()].slice(0,5);
  }
  // The lines on show from one place to another, as they were printed.
  function printed(buffer,from,to){
    const out=[];
    for(let i=Math.max(0,from);i<=to;i++){
      const line=buffer.getLine(i);
      if(!line)break;
      const text=line.translateToString(!buffer.getLine(i+1)?.isWrapped);
      if(line.isWrapped&&out.length)out[out.length-1]+=text;else out.push(text);
    }
    while(out.length&&!out.at(-1).trim())out.pop();
    while(out.length&&!out[0].trim())out.shift();
    return out;
  }
  // What was selected, or the last command that printed something.
  function output(p,busy){
    const chosen=p.term.getSelection();
    if(chosen.trim())return {lines:chosen.replace(/\s+$/,'').split(/\r?\n/)};
    const b=p.term.buffer.active;
    if(b.type!=='normal')return {lines:printed(b,b.viewportY,b.viewportY+p.term.rows-1)};
    // The last line is the next prompt once the program is done.
    const end=b.baseY+b.cursorY-(busy?0:1),marks=p.marks.filter(m=>m.line>=0&&m.line<=end);
    for(let i=marks.length-1,to=end;i>=0;to=marks[i--].line-1){
      const lines=printed(b,marks[i].line,to);
      if(lines.length>1)return {command:lines[0].replace(/^.*?[%$#❯➜»]\s+/,''),lines:lines.slice(1)};
    }
    return {lines:printed(b,end-60,end)};
  }
  function handOver(){
    const row=active(),p=row&&views.get(row.id),at=window.MioBoard.project();
    if(!p||!shown())return;
    if(!at?.receives())return MioBoard.say('先打开这个项目里的对话');
    p.flushOutput?.();
    const {command,lines}=output(p,row.busy);
    if(!lines.length)return MioBoard.say('终端里还没有输出');
    // A long run is a file beside the message, not a wall of text in it.
    // An assistant in a terminal takes no files, and gets how it ended.
    const all=lines.join('\n'),long=!at.terminal&&(lines.length>16||all.length>2000),name=command?.trim().slice(0,160);
    at.give({name:'终端',location:name&&'`'+name.replace(/`/g,"'")+'`',text:long?'':all.slice(-2000),
      files:long?[new File([lines.slice(-3000).join('\n')+'\n'],'终端输出.txt',{type:'text/plain'})]:[]});
  }
  function paintTabs(){
    const all=mine(place()),now=active();
    const mark=all.map(r=>[r.id,name(r),r.busy,r===now].join()).join('|');
    if(tabs.mark===mark)return;
    tabs.mark=mark;
    tabs.replaceChildren(...all.map(row=>{
      const tab=el('div','sh-tab'),pick=el('button','',name(row)),close=button('关闭终端 ⌘W','x',()=>stop(row.id));
      pick.type='button';pick.role='tab';pick.ariaSelected=String(row===now);pick.tabIndex=row===now?0:-1;
      tab.classList.toggle('sh-on',row===now);tab.classList.toggle('sh-busy',!!row.busy);
      pick.onclick=()=>choose(row);
      tab.onauxclick=e=>{if(e.button===1)stop(row.id)};
      tab.append(pick,close);
      return tab;
    }));
    tabs.querySelector('.sh-on')?.scrollIntoView({block:'nearest',inline:'nearest'});
  }
  function paint(){
    const cwd=place(),now=active(cwd),on=!!now&&!folded.has(cwd);
    const changed=dock.hidden===on;
    dock.hidden=!on;root.toggleAttribute('data-shell',on);
    for(const b of document.querySelectorAll('[data-sh-toggle]')){
      b.hidden=!now||on;b.classList.toggle('sh-has',mine(cwd).some(r=>r.busy));
    }
    if(on){
      paintTabs();
      const p=views.get(now.id);
      for(const other of views.values())if(other!==p)show(other,false);
      if(p)show(p,true);
      else MioBoard.terminalAssets().then(()=>{
        if(shown()&&active()?.id===now.id)view(now);
      }).catch(e=>MioBoard.say(e.message));
    }else for(const p of views.values())show(p,false);
    // Everything beside it measures itself from the window.
    if(changed)window.dispatchEvent(new Event('resize'));
  }
  function follow(){
    if(frame)return;
    frame=requestAnimationFrame(()=>{frame=0;paint()});
  }
  async function focus(){
    const now=active();
    if(!now||!shown())return;
    await MioBoard.terminalAssets();
    if(shown()&&active()?.id===now.id)view(now).term.focus();
  }
  function giveBack(){
    const to=origin?.isConnected&&origin.offsetWidth?origin:null;
    origin=null;to?.focus({preventScroll:true});
  }
  function remember(){if(!focused())origin=document.activeElement}
  function choose(row){chosen.set(row.cwd,row.id);paint();focus()}
  function step(by){
    const all=mine(place()),i=all.indexOf(active());
    if(!shown()||all.length<2)return false;
    choose(all[(i+by+all.length)%all.length]);
    return true;
  }
  function reveal(){
    const cwd=place();
    if(folded.delete(cwd))saveFolds();
    paint();return focus();
  }
  function hide(){
    const cwd=place(),at=focused();
    if(!cwd||!shown())return;
    folded.add(cwd);saveFolds();paint();
    if(at)giveBack();
  }
  async function create(cwd=place()){
    if(!cwd||creating)return;
    remember();creating=true;
    try{
      await MioBoard.terminalAssets();
      const last=active(cwd),like=last&&views.get(last.id)?.term;
      const {id}=await MioBoard.api('shell',{cwd,cols:like?.cols||100,rows:like?.rows||14});
      const row={id,cwd,started:Date.now()};
      if(!rows.some(r=>r.id===id)){rows=[...rows,row];fresh.set(id,row)}
      chosen.set(cwd,id);
      if(cwd===place())await reveal();
    }catch(e){MioBoard.say(e.message)}finally{creating=false}
  }
  async function stop(id=active()?.id){
    const row=rows.find(r=>r.id===id);
    if(!row||row.busy&&!confirm('「'+name(row)+'」还在运行，关闭会结束它'))return;
    try{await MioBoard.api('stop',{id})}catch(e){MioBoard.say(e.message)}
  }
  // A click asks to open or close it. The key first brings the caret in.
  function toggle(byKey){
    if(!place())return false;
    if(shown()&&(!byKey||focused()))hide();
    else{
      remember();
      if(active())reveal();else create();
    }
    return true;
  }
  // The menu and ⌘J open one. A title bar only shows that some are folded away.
  function trigger(b){
    b.title='展开项目终端 ⌘J';b.onclick=()=>toggle();
    b.dataset.shToggle='';b.setAttribute('aria-controls',dock.id);b.hidden=!active()||shown();
    return b;
  }
  // The relay's list is the truth. One just opened may not be in it yet.
  function sync(list){
    for(const {id} of list)fresh.delete(id);
    rows=[...list,...fresh.values()];
    const now=new Set(rows.map(r=>r.id));
    for(const id of views.keys())if(!now.has(id))drop(id);
    paint();
  }

  addEventListener('keydown',e=>{
    if(e.isComposing||e.repeat||e.altKey||e.shiftKey||document.querySelector('dialog[open]')||document.body.classList.contains('modal-open'))return;
    const key=e.key.toLowerCase();
    const opens=e.metaKey&&!e.ctrlKey&&key==='j'||e.ctrlKey&&!e.metaKey&&e.code==='Backquote';
    const adds=e.metaKey&&!e.ctrlKey&&key==='t'&&focused(),gives=e.metaKey&&!e.ctrlKey&&key==='l'&&focused();
    if(!opens&&!adds&&!gives||!(gives?(handOver(),true):adds?(create(),true):toggle(true)))return;
    e.preventDefault();e.stopImmediatePropagation();
  },true);

  grip.tabIndex=0;grip.role='separator';grip.ariaOrientation='horizontal';grip.ariaLabel='调整终端高度';
  const size=h=>root.style.setProperty('--mio-shell-height',Math.round(h)+'px');
  const saved=Number(localStorage.getItem(heightKey));
  if(saved)size(saved);
  const save=()=>{size(dock.offsetHeight);localStorage.setItem(heightKey,String(dock.offsetHeight))};
  grip.onpointerdown=e=>{if(e.button===0){e.preventDefault();grip.setPointerCapture(e.pointerId)}};
  grip.onpointermove=e=>{if(grip.hasPointerCapture(e.pointerId))size(innerHeight-e.clientY)};
  grip.onlostpointercapture=save;
  grip.ondblclick=()=>{localStorage.removeItem(heightKey);root.style.removeProperty('--mio-shell-height')};
  grip.onkeydown=e=>{
    if(!['ArrowUp','ArrowDown'].includes(e.key))return;
    e.preventDefault();size(dock.offsetHeight+(e.key==='ArrowUp'?32:-32));save();
  };
  return {place,addresses,follow,sync,create,toggle,trigger,step,close:()=>{if(!shown())return false;stop();return true},focused,
    screens:()=>views};
})();
