// One list opens above the box while a word is being typed. "/" offers what
// the assistant can do, "@" who to write to and which file is meant.
window.MioCommands=(()=>{
  // Chinese input methods turn the same key into "、".
  const slash=anywhere=>before=>{
    const match=before.match(/^[/、]([^\s/、]*)$/)||anywhere&&before.match(/(?:^|\s)\/([\w.-]*)$/);
    return match&&match[1];
  };
  // Chinese puts no space before it. After a letter it is an address or a
  // package version.
  const at=before=>before.match(/(?:^|[^\w.@＠/-])[@＠]([^\s@＠]{0,120})$/u)?.[1];
  function token(input,read){
    const before=input.value.slice(0,input.selectionStart??input.value.length);
    const word=(typeof read==='function'?read:slash(read))(before);
    return typeof word!=='string'?null:{start:before.length-word.length-1,end:before.length,query:word.toLowerCase()};
  }
  function score({name,label='',keys=''},query){
    const id=name.toLowerCase();
    if(id===query)return 0;
    if(id.startsWith(query))return 1;
    if(id.includes(query))return 2;
    return (label+' '+keys).toLowerCase().includes(query)?3:4;
  }
  function rank(rows,query){
    if(!query)return rows;
    return rows.map(row=>[score(row,query),row]).filter(([n])=>n<4).sort((a,b)=>a[0]-b[0]).map(([,row])=>row);
  }

  // Files by what people remember of them: the name, then a part of the path,
  // then its letters in order.
  function pathsOf({files,changed}){
    const folders=new Set();
    for(const file of files)
      for(let i=file.lastIndexOf('/');i>0;i=file.lastIndexOf('/',i-1)){
        const folder=file.slice(0,i+1);
        if(folders.has(folder))break;
        folders.add(folder);
      }
    const latest=new Map(changed.map((path,i)=>[path,i]));
    return [...files,...folders].map(path=>{
      const lower=path.toLowerCase(),end=lower.endsWith('/')?-1:undefined;
      return {path,lower,name:lower.slice(lower.lastIndexOf('/',end===-1?lower.length-2:undefined)+1,end),
        folder:end===-1,depth:path.split('/').length,recent:latest.get(path)??Infinity};
    });
  }
  function ordered(name,query){
    let i=0;
    for(const c of name)if(c===query[i])i++;
    return i===query.length;
  }
  function findPaths(entries,query,limit=20){
    const by=(a,b)=>a.recent-b.recent||a.depth-b.depth||a.path.length-b.path.length||(a.path<b.path?-1:1);
    if(!query){
      const now=entries.filter(x=>x.recent<Infinity);
      return (now.length?now:entries.filter(x=>!x.folder&&!x.path.includes('/'))).sort(by).slice(0,8);
    }
    const tiers=[[],[],[],[],[]],nested=query.includes('/');
    for(const x of entries){
      const {name,lower}=x;
      const n=nested?lower===query?0:lower.startsWith(query)?1:lower.includes(query)?2:-1:
        name===query||name.startsWith(query+'.')?0:name.startsWith(query)?1:name.includes(query)?2:
        lower.includes(query)?3:query.length>1&&ordered(name,query)?4:-1;
      if(n>=0)tiers[n].push(x);
    }
    const found=[];
    for(const tier of tiers){
      // A folder stands behind the files that match as well as it does.
      found.push(...tier.sort((a,b)=>a.folder-b.folder||by(a,b)).slice(0,limit-found.length));
      if(found.length>=limit)break;
    }
    return found;
  }

  // `rows` returns what is known now. Only typing may make it read more, and
  // that ends in `refresh`, so a failed read cannot ask again by itself.
  const inputs=new Map();
  const refresh=()=>setTimeout(()=>inputs.get(document.activeElement)?.update(false));
  function create(input,anchor){
    const sources=[];
    let box,shown=[],lines=[],current=0,moved=false,mark,closed=-1;
    const el=(tag,cls,text)=>{
      const node=document.createElement(tag);
      node.className=cls;if(text)node.textContent=text;
      return node;
    };
    const hide=()=>{if(!box)return;observer.disconnect();box.remove();box=null;input.removeAttribute('aria-activedescendant')};
    function place(){
      const rect=anchor().getBoundingClientRect();
      if(!rect.width)return hide();
      box.style.width=Math.min(560,rect.width)+'px';
      box.style.left=rect.left+'px';
      box.style.bottom=innerHeight-rect.top+6+'px';
      box.style.maxHeight=Math.min(328,rect.top-14)+'px';
    }
    const observer=new ResizeObserver(place);
    function select(n){
      current=n;
      for(const [i,line] of lines.entries())line.ariaSelected=String(i===n);
      // The heading above the first row belongs in view with it.
      if(n===0)box.scrollTop=0;else lines[n].scrollIntoView({block:'nearest'});
      input.setAttribute('aria-activedescendant',lines[n].id);
    }
    function use(row){
      if(row.disabled)return;
      const {start,end}=mark;
      hide();
      input.setRangeText(row.run?'':row.insert??'/'+row.name+' ',start,end,'end');
      input.dispatchEvent(new Event('input',{bubbles:true}));
      input.focus();
      row.run?.();
    }
    const same=(a,b)=>a&&a.name===b.name&&a.id===b.id&&a.group===b.group;
    function find(typed){
      if(input.disabled||input.readOnly)return null;
      for(const {read,rows,ranked} of sources){
        const found=token(input,read);
        if(!found)continue;
        const list=found.start===closed?[]:rows(typed,found.query)||[];
        return {...found,rows:ranked?list:rank(list,found.query)};
      }
      return null;
    }
    function update(typed=true){
      if(typed||!box)moved=false;
      const before=moved&&shown[current];
      mark=find(typed);
      if(mark?.start!==closed)closed=-1;
      if(!mark?.rows.length)return hide();
      shown=mark.rows;
      if(!box){
        box=el('div','mi-popup mio-commands');
        box.popover='manual';box.role='listbox';box.dataset.i18nSkip='';
        document.body.append(box);
        box.showPopover();
        observer.observe(anchor());
      }
      box.ariaLabel=shown[0].group||'命令';
      box.replaceChildren();
      lines=shown.map((row,i)=>{
        if(row.group&&row.group!==shown[i-1]?.group){
          const heading=el('div','mio-command-group',row.group);
          heading.ariaHidden='true';box.append(heading);
        }
        const line=el('div','mio-command');
        line.role='option';line.id='mio-command-'+i;line.title=row.title||row.label||'';
        if(row.disabled)line.ariaDisabled='true';
        if(row.lead)line.append(row.lead());
        line.append(el('b','',row.group?row.name:'/'+row.name),el('span','',row.label));
        if(row.chosen)line.append(DualIcon('check',15));
        // A press must leave the caret where it is.
        line.onmousedown=e=>e.preventDefault();
        line.onmousemove=()=>{moved=true;if(i!==current)select(i)};
        line.onclick=()=>use(row);
        box.append(line);
        return line;
      });
      place();
      // What arrives a moment later must not take away a choice already made.
      if(box)select(!moved?0:Math.max(0,shown.findIndex(row=>same(before,row))));
    }
    input.addEventListener('input',e=>{if(!e.isComposing)update()});
    input.addEventListener('compositionend',()=>update());
    input.addEventListener('blur',hide);
    input.addEventListener('keydown',e=>{
      if(!box||e.isComposing||e.keyCode===229||e.metaKey||e.ctrlKey||e.altKey)return;
      if(e.key==='ArrowDown'||e.key==='ArrowUp'){
        moved=true;
        select((current+(e.key==='ArrowDown'?1:-1)+shown.length)%shown.length);
      }else if(e.key==='Escape'){closed=mark.start;hide()}
      else if(e.key==='Tab'&&!e.shiftKey||e.key==='Enter'&&!e.shiftKey){
        const row=shown[current];
        // The whole name is already there. Enter sends it as it stands.
        if(e.key==='Enter'&&!row.run&&!row.group&&row.name.toLowerCase()===mark.query&&input.value[mark.start]==='/')return hide();
        if(!e.repeat)use(row);
      }else return;
      e.preventDefault();e.stopImmediatePropagation();
    },true);
    // In an empty box the up arrow brings back what was said before, as a
    // shell does. It goes on only while the words stand as they came back:
    // a change or a moved caret gives the arrows back to the text.
    function recall(said){
      let list=[],back=-1;
      const held=()=>back>=0&&input.value===list[back]&&input.selectionStart===input.value.length;
      input.addEventListener('keydown',e=>{
        const step={ArrowUp:1,ArrowDown:-1}[e.key];
        if(!step||e.defaultPrevented||e.isComposing||e.keyCode===229||e.metaKey||e.ctrlKey||e.altKey||e.shiftKey||input.readOnly||input.disabled)return;
        if(!held()){
          back=-1;
          if(input.value||step<0)return;
          list=said().map(text=>text.trim()).filter((text,i,all)=>text&&text!==all[i-1]).reverse();
        }
        if(!list.length)return;
        e.preventDefault();
        if(back+step>=list.length)return;
        back+=step;
        input.value=list[back]??'';
        input.dispatchEvent(new Event('input',{bubbles:true}));
        input.setSelectionRange(input.value.length,input.value.length);
        // An old command is there to be sent or changed, not looked up again.
        if(mark){closed=mark.start;hide()}
      });
    }
    // Asked for with a button, so an earlier Escape no longer counts.
    return {update,hide,sources,recall,open(){closed=-1;update()}};
  }
  // Several lists can share a box, each with the word that opens it. Rows in
  // a `group` are drawn under its name, and `ranked` ones are already sorted.
  function attach(input,{anchor,rows,anywhere=false,read=slash(anywhere),ranked}){
    if(!inputs.has(input))inputs.set(input,create(input,anchor));
    const menu=inputs.get(input);
    menu.sources.push({read,rows,ranked});
    return menu;
  }
  return {attach,refresh,rank,score,token,at,pathsOf,findPaths};
})();
