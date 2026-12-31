// Colour for code that has settled into the page, wherever it is read: a
// reply, a step, a file. The text itself never changes, so copying, quoting
// and searching see the same characters. Colours live in code.css.
window.MioCode=(()=>{
  const LIMIT=60000,STRETCH=400;
  // The page shows the text and never waits. Colours come from the worker.
  let worker,broken=false,asked=0,jobs=0;
  const answers=new Map(),unknown=new Set();
  function ask(message){
    if(broken)return Promise.resolve(null);
    if(!worker){
      worker=new Worker('/code-worker.js');
      worker.onmessage=({data})=>{answers.get(data.id)(data.result);answers.delete(data.id)};
      // Without it everything stays readable in one colour.
      worker.onerror=()=>{broken=true;for(const answer of answers.values())answer(null);answers.clear()};
    }
    return new Promise(resolve=>{answers.set(++asked,resolve);worker.postMessage({...message,id:asked})});
  }

  const painted=new Map();
  function remember(key,lines){
    painted.delete(key);painted.set(key,lines);
    if(painted.size>120)painted.delete(painted.keys().next().value);
  }
  function draw(line){
    return line.map(([text,kind])=>{
      if(kind==='text')return text;
      const el=document.createElement('span');
      el.dataset.code=kind;el.textContent=text;
      return el;
    });
  }
  function paint(el,lines,rest=''){
    writing.delete(el);
    const nodes=[];
    lines.forEach((line,i)=>{if(i)nodes.push('\n');nodes.push(...draw(line))});
    el.replaceChildren(...nodes,rest);
  }
  // A block still being written only gains text. Whole lines stay as they were
  // drawn. What the worker has not read yet waits behind them in one colour.
  const writing=new WeakMap();
  let latest;
  function grow(el,code){
    const name=/(?:^|\s)language-(\S+)/.exec(el.className)?.[1]||'';
    const colour=!!name&&!unknown.has(name)&&code.length<=LIMIT;
    let at=writing.get(el);
    if(!at||at.colour!==colour){
      // Past the limit, colours come off as a whole.
      at={name,colour,job:++jobs,code:'',sent:0,read:0,count:0,lines:[],last:[],end:[],part:null};
      writing.set(el,at);
      el.replaceChildren();
      if(colour)el.append(at.tail=document.createTextNode(''));
    }
    if(colour){
      at.tail.appendData(code.slice(at.code.length));
      at.code=code;
      follow(el,at);
      return;
    }
    // Finished lines sit in blocks, so a new line is laid out on its own.
    for(let from=at.code.length;from<code.length;){
      if(at.full||!at.part)el.append(at.part=stretch());
      let end=from,next;
      do{next=code.indexOf('\n',end)+1;if(next){end=next;at.count++}}while(next&&at.count%40);
      at.full=next>0;
      if(!next)end=code.length;
      const text=code.slice(from,end);
      if(at.part.firstChild)at.part.firstChild.appendData(text);else at.part.append(text);
      from=end;
    }
    at.code=code;
  }
  function stretch(){
    const part=document.createElement('span');
    part.className='mio-written';
    return part;
  }
  async function follow(el,at){
    if(at.busy)return;
    at.busy=true;
    while(writing.get(el)===at&&at.sent<at.code.length){
      const add=at.code.slice(at.sent),first=!at.sent;
      at.sent=at.code.length;
      const read=await ask({job:at.job,name:at.name,add,first});
      if(writing.get(el)!==at)break;
      if(read===null)unknown.add(at.name);
      if(!read){writing.delete(el);break}
      for(const node of at.last)node.remove();
      for(let i=0;i<read.lines.length;){
        if(at.count%40===0||!at.part)at.tail.before(at.part=stretch());
        const nodes=[];
        do{nodes.push(...draw(read.lines[i++]),'\n');at.count++}while(i<read.lines.length&&at.count%40);
        at.part.append(...nodes);
      }
      at.last=draw(read.last).map(node=>typeof node==='string'?document.createTextNode(node):node);
      at.tail.before(...at.last);
      at.tail.data=at.code.slice(read.length);
      for(const line of read.lines)at.lines.push(line);
      at.end=read.last;at.read=read.length;
      latest=at;
    }
    at.busy=false;
  }

  // Off-screen code waits until the reader comes near it.
  const near=new IntersectionObserver(entries=>{
    for(const {target,isIntersecting} of entries)if(isIntersecting){near.unobserve(target);wake(target)}
  },{rootMargin:'600px'});
  const waiting=new WeakMap();
  async function wake(el){
    const name=waiting.get(el),text=el.textContent;
    if(!el.isConnected||writing.has(el)||unknown.has(name))return;
    let lines=painted.get(name+'\n'+text);
    if(!lines){
      const read=await ask({job:++jobs,name,add:text,first:true,only:true});
      if(!read)return void unknown.add(name);
      lines=[...read.lines,read.last];
      remember(name+'\n'+text,lines);
    }
    if(el.isConnected&&!writing.has(el)&&waiting.get(el)===name&&el.textContent===text)paint(el,lines);
  }
  function code(el,name){
    const text=el.textContent;
    if(!name||!text.trim()||text.length>LIMIT||text.includes('\r')||unknown.has(name))return;
    const known=painted.get(name+'\n'+text);
    if(known){remember(name+'\n'+text,known);return paint(el,known)}
    // The block that was just being written keeps its colours when the
    // finished reply is drawn again.
    if(latest?.name===name&&text.startsWith(latest.code.slice(0,latest.read)))paint(el,[...latest.lines,latest.end],text.slice(latest.read));
    waiting.set(el,name);near.observe(el);
  }

  // "[x] done" at the start of an item is a checkbox, not prose.
  function tasks(container){
    for(const item of container.querySelectorAll('li')){
      // A loose list wraps each item in a paragraph, after a line break.
      const first=item.firstElementChild,loose=first?.tagName==='P'&&(first===item.firstChild||!item.firstChild.data?.trim());
      const words=(loose?first:item).firstChild;
      const mark=words?.nodeType===Node.TEXT_NODE&&/^\s*\[([ xX])\]\s+/.exec(words.data);
      if(!mark)continue;
      const done=mark[1]!==' ',box=document.createElement('span');
      words.data=words.data.slice(mark[0].length);
      box.className='md-check';box.role='img';box.ariaLabel=done?'已完成':'未完成';
      if(done)box.append(DualIcon('check',11));
      item.dataset.task=done?'done':'open';
      item.parentElement.classList.add('md-tasks');
      words.before(box);
    }
  }
  function enrich(container){
    tasks(container);
    for(const el of container.querySelectorAll('pre>code[class*="language-"]'))
      code(el,/(?:^|\s)language-(\S+)/.exec(el.className)[1]);
    // A label that only says "code" says nothing.
    for(const label of container.querySelectorAll('.markdown-code-header>span:first-child'))if(label.textContent==='code')label.textContent='';
  }

  // A source file gets numbered lines. The first screen shows at once and the
  // colours follow in slices, so a long file never holds up the page. Line
  // ends stay as they are in the file, for whoever copies them.
  async function file(el,text,path,signal){
    const lines=text.replace(/\r?\n$/,'').split('\n'),tail=text.endsWith('\n');
    const ends=lines.map((line,i)=>(line.endsWith('\r')||i===lines.length-1&&text.endsWith('\r\n')?'\r':'')+(i<lines.length-1||tail?'\n':''));
    lines.forEach((line,i)=>{if(line.endsWith('\r'))lines[i]=line.slice(0,-1)});
    if(lines.length>20000||text.length>1048576){el.textContent=text;return}
    el.classList.add('mio-lines');
    el.style.setProperty('--digits',String(lines.length).length);
    const rows=lines.map((line,i)=>{
      const row=document.createElement('span');
      row.textContent=line+ends[i];
      return row;
    });
    // A long file is laid out a stretch at a time, as the reader gets there.
    if(rows.length<=STRETCH*2)el.replaceChildren(...rows);
    else for(let at=0;at<rows.length;at+=STRETCH){
      const part=document.createElement('span'),own=rows.slice(at,at+STRETCH);
      part.className='mio-stretch';
      part.style.setProperty('--from',at);part.style.setProperty('--lines',own.length);
      part.append(...own);el.append(part);
    }
    if(text.length>LIMIT*8)return;
    const job=++jobs;
    for(let at=0;at<rows.length&&!signal?.aborted;at+=150){
      const read=await ask({job,path,add:lines.slice(at,at+150).join('\n')+'\n',first:!at,only:at+150>=rows.length});
      if(!read)return;
      read.lines.forEach((line,i)=>{const row=rows[at+i];if(row)row.replaceChildren(...draw(line),ends[at+i])});
    }
  }
  // Bring one numbered line into view and leave it marked.
  function reveal(el,number){
    const parts=el.children,long=parts[0]?.classList.contains('mio-stretch');
    const at=Math.max(0,number-1),row=long?parts[Math.floor(at/STRETCH)]?.children[at%STRETCH]:parts[at];
    el.querySelector('.mio-here')?.classList.remove('mio-here');
    if(!row)return;
    row.classList.add('mio-here');
    row.scrollIntoView({block:'center',inline:'nearest'});
  }
  return {grow,enrich,code,file,reveal};
})();
