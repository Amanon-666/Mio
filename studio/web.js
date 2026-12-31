// The page being built, beside the conversation about it. The Mac app draws it
// as a view of its own (clients/WebPreview.swift) and this panel says where it
// goes, so in an ordinary browser there is no such panel.
window.MioWeb=(()=>{
  const bridge=window.webkit?.messageHandlers?.mioWeb;
  const send=(op,data)=>bridge.postMessage({op,...data});
  const pagesKey='mio.web.pages',narrowKey='mio.web.narrow';
  let pages={};
  try{pages=JSON.parse(localStorage.getItem(pagesKey))||{}}catch{}
  let ui,owner,loaded=false,now={},placed='',picking=false,idle;
  const el=(tag,cls='',text)=>{const x=document.createElement(tag);x.className=cls;if(text)x.textContent=text;return x};
  function button(label,icon,run,show){
    const b=el('button','wp-button');
    b.type='button';b.title=b.ariaLabel=label;b.onclick=run;
    b.append(DualIcon(icon,15));if(show)b.append(label);
    return b;
  }
  const project=()=>window.MioBoard?.project();
  const wanted=()=>pages[owner];
  const visible=()=>MioSide.current()==='web';

  // What a server prints is not always what a browser can open.
  function address(text){
    text=text.trim();
    if(/^\d{2,5}(?=\/|$)/.test(text))text='localhost:'+text;
    if(!/^[a-z][a-z0-9+.-]*:\/\//i.test(text))text=(/^(localhost|[\d.]+|\[[\d:a-f]+\]|[\w-]+\.localhost)(?=[:/]|$)/i.test(text)?'http://':'https://')+text;
    try{
      const url=new URL(text);
      if(url.hostname==='0.0.0.0')url.hostname='localhost';
      return /^https?:$/.test(url.protocol)?url.href:'';
    }catch{return ''}
  }
  // Mio itself and its account page, one port below, are not such a page.
  function local(link){
    let url;
    try{url=new URL(link)}catch{return false}
    const mine=['127.0.0.1','localhost'].includes(url.hostname)&&[0,1].includes(Number(location.port)-Number(url.port));
    return /^https?:$/.test(url.protocol)&&!mine&&/^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|.+\.localhost)$/.test(url.hostname);
  }
  // Programs print addresses as plain words. A closing bracket or full stop
  // after one belongs to the sentence.
  function* links(text){
    for(const match of text.matchAll(/https?:\/\/[^\s"'<>`，。；、：！？（）【】「」『』《》│]+/gi)){
      const raw=match[0].replace(/(?:[.,;:!?*]|\)(?<!\([^()]*\))|\](?<!\[[^[\]]*\]))+$/,'');
      if(raw.length>9)yield {raw,start:match.index,end:match.index+raw.length};
    }
  }
  // Every web address someone clicks: their own server opens here, the rest
  // of the web stays in their browser.
  function follow(link){
    if(bridge&&local(link)&&project())return open(link);
    window.open(link,'_blank','noopener,noreferrer');
  }
  function remember(url){
    delete pages[owner];
    if(url)pages[owner]=url;
    pages=Object.fromEntries(Object.entries(pages).slice(-60));
    localStorage.setItem(pagesKey,JSON.stringify(pages));
  }

  function build(){
    if(ui)return;
    const panel=el('section','wp-panel'),head=el('form','wp-head'),bar=el('div','wp-bar');
    panel.dataset.i18nSkip='';panel.ariaLabel='网页';
    const back=button('后退','arrow-left',()=>send('back')),forward=button('前进','arrow-right',()=>send('forward'));
    const reload=button('重新载入 ⌘R','rotate-ccw',()=>now.loading?send('stop'):now.failure||!loaded?go(wanted()):send('reload'));
    const input=el('input');
    input.type='text';input.inputMode='url';input.spellcheck=false;input.autocomplete='off';
    input.placeholder='localhost:5173';input.ariaLabel='网址';
    const phone=button('手机宽度','smartphone',()=>{
      const on=frame.toggleAttribute('data-narrow');
      phone.ariaPressed=String(on);localStorage.setItem(narrowKey,on?'1':'');
    });
    const outside=button('在浏览器里打开','external-link',()=>window.open(now.url||wanted(),'_blank','noopener'));
    const errors=button('报错','circle-alert',report,true);
    errors.classList.add('wp-errors');errors.hidden=true;
    const choose=button('圈选','crop',pick,true);
    choose.classList.add('wp-pick');choose.title='圈出网页的一块，放进输入框';
    head.onsubmit=e=>{
      e.preventDefault();
      const url=address(input.value);
      if(!url)return MioTalk.notify('这个网址不对');
      input.blur();go(url);
    };
    input.onfocus=()=>input.select();
    input.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();input.value=now.url||wanted()||'';input.blur()}};
    bar.append(back,forward,reload,input,phone,outside,errors,choose);
    const hint=el('div','wp-hint'),cancel=button('取消','x',()=>send('cancel'),true);
    hint.role='status';hint.append(el('span','','点一个元素，或拖出一块。回车截整页'),cancel);
    head.append(bar,hint);
    const stage=el('div','wp-stage'),frame=el('div','wp-frame'),blank=el('div','wp-blank');
    if(localStorage.getItem(narrowKey)){frame.dataset.narrow='';phone.ariaPressed='true'}
    stage.append(frame,blank);panel.append(head,stage);
    ui={panel,bar,hint,back,forward,reload,input,phone,outside,errors,choose,frame,blank};
    new ResizeObserver(look).observe(frame);
    addEventListener('resize',look);
    document.addEventListener('visibilitychange',look);
    // Menus and dialogs are drawn by this page, below the other view.
    for(const type of ['beforetoggle','toggle'])document.addEventListener(type,look,true);
    new MutationObserver(look).observe(document.body,{childList:true,attributes:true,subtree:false,attributeFilter:['class']});
    new MutationObserver(look).observe(document.body,{attributes:true,subtree:true,attributeFilter:['open']});
    // A server may have started since.
    panel.onpointerenter=()=>{if(!wanted())paint()};
  }
  function covered(){
    const r=ui.frame.getBoundingClientRect();
    for(const x of [.04,.35,.65,.96])for(const y of [.03,.3,.6,.97]){
      const top=document.elementFromPoint(r.x+r.width*x,r.y+r.height*y);
      if(top&&!ui.panel.contains(top))return true;
    }
    return false;
  }
  // One change at a time, each from what is true when its turn comes.
  let queue=Promise.resolve(),waiting=false;
  function look(){
    if(waiting||!ui)return;
    waiting=true;
    requestAnimationFrame(()=>{waiting=false;queue=queue.then(settle).catch(()=>{})});
  }
  async function settle(){
    const r=ui.frame.getBoundingClientRect();
    const on=visible()&&!document.hidden&&loaded&&wanted()&&!now.failure&&r.width>0;
    if(on&&!covered()){
      const at=[r.x,r.y,r.width,r.height].join();
      if(at===placed)return;
      placed=at;
      return send('place',{x:r.x,y:r.y,width:r.width,height:r.height});
    }
    if(!placed)return;
    // Leave a picture in its place while something lies over it.
    if(on){
      const still=await send('still');
      if(typeof still==='string')ui.frame.style.backgroundImage='url("'+still+'")';
    }
    placed='';
    return send('hide');
  }

  function paint(){
    if(!ui)return;
    const url=wanted();
    if(document.activeElement!==ui.input)ui.input.value=now.url||url||'';
    ui.back.disabled=!now.back;ui.forward.disabled=!now.forward;
    ui.reload.disabled=ui.outside.disabled=!url;
    ui.choose.disabled=!url||!!now.failure||!!now.loading&&!now.title;
    ui.reload.replaceChildren(DualIcon(now.loading?'x':'rotate-ccw',15));
    ui.reload.title=ui.reload.ariaLabel=now.loading?'停止':'重新载入 ⌘R';
    const wrong=now.failure?0:now.errors?.length||0;
    ui.errors.hidden=!wrong;ui.errors.lastChild.textContent=wrong;
    ui.errors.title=ui.errors.ariaLabel=wrong+' 个报错，放进输入框';
    ui.panel.toggleAttribute('data-loading',!!now.loading);
    ui.bar.hidden=picking;ui.hint.hidden=!picking;
    ui.blank.hidden=!!url&&!now.failure;
    if(ui.blank.hidden)return;
    const found=window.MioShells.addresses(owner).filter(x=>x.url!==url),rows=el('div','wp-found');
    for(const {url,name} of found){
      const b=button(url,'globe',()=>go(address(url)));
      b.append(el('span','',url.replace(/^https?:\/\//,'').replace(/\/$/,'')),el('small','',name));
      rows.append(b);
    }
    ui.blank.replaceChildren(el('p','',now.failure||(found.length?'正在运行':'输入地址，或点终端里的链接')));
    if(now.failure)ui.blank.append(button('重试','rotate-ccw',()=>go(wanted()),true));
    ui.blank.append(rows);
  }
  async function go(url){
    if(!url)return;
    remember(url);
    now={url,loading:true};loaded=true;ui.frame.style.backgroundImage='';
    paint();
    try{await send('go',{url})}catch(error){now={url,failure:error.message||String(error)};paint()}
    look();
  }
  // Told by the app whenever the page or its state changes.
  function update(state){
    if(!ui||!loaded)return;
    const failed=!!now.failure;
    now=state.failure?{...state,url:wanted()}:state;
    if(!state.failure&&/^https?:/.test(state.url))remember(state.url);
    paint();
    if(failed!==!!now.failure)look();
  }
  // Each project keeps the address it was last left at.
  function turn(){
    clearTimeout(idle);
    const cwd=project()?.cwd;
    if(cwd!==owner){owner=cwd;loaded=false;now={}}
    if(wanted()&&!loaded)go(wanted());
    else{paint();look()}
  }
  function show(from){
    build();
    MioSide.present('web',ui.panel,from);
    turn();
  }
  function open(link){
    build();
    MioSide.present('web',ui.panel);
    owner=project()?.cwd;
    return go(address(link));
  }

  function picture(data,name){
    const bytes=Uint8Array.from(atob(data.slice(data.indexOf(',')+1)),c=>c.charCodeAt(0));
    return new File([bytes],name,{type:'image/png'});
  }
  // Only what was pointed at goes into the draft, for the person to add to.
  async function pick(){
    const at=project();
    if(picking||!at)return;
    if(!at.receives())return MioTalk.notify('先打开这个项目里的对话');
    picking=true;paint();
    let found;
    try{found=await send('pick',{file:at.terminal})}catch(error){MioTalk.notify(error)}
    finally{picking=false;paint()}
    if(!found||typeof found!=='object')return;
    const url=new URL(found.url),{selector,html,source,image,path}=found;
    let file=source?.file?.replace(/[?#].*$/,'');
    if(file?.startsWith(at.cwd+'/'))file=file.slice(at.cwd.length+1);
    const name=url.host+url.pathname.replace(/\/$/,'');
    const location=[selector&&'`'+selector+'`',file&&file.replace(/^\/(?=src\/|app\/)/,'')+(source.line?':'+source.line:'')].filter(Boolean).join('，');
    at.give({name,location,text:html||'',paths:path?[path]:[],files:image?[picture(image,'网页 '+name.replace(/[/:]/g,'-')+'.png')]:[]});
  }
  // What the page has complained about since it was loaded.
  function report(){
    const at=project();
    if(!at||!now.errors?.length)return;
    if(!at.receives())return MioTalk.notify('先打开这个项目里的对话');
    const url=new URL(now.url);
    at.give({name:url.host+url.pathname.replace(/\/$/,''),location:'控制台报错',
      text:now.errors.slice(-8).map(({text,count})=>text.slice(0,700)+(count>1?'（'+count+' 次）':'')).join('\n')});
  }

  if(bridge){
    MioSide.register('web',{enabled:()=>!!project(),open:show,follow:turn,suspend(){
      look();
      clearTimeout(idle);
      // A page nobody looks at for a while should not keep running.
      idle=setTimeout(()=>{if(!visible()){loaded=false;send('close')}},600000);
    }});
    // Links in replies and documents.
    document.addEventListener('click',e=>{
      const link=e.target.closest?.('a[href]');
      if(!link||e.defaultPrevented||e.button||e.metaKey||e.ctrlKey||e.shiftKey||!local(link.href)||!project())return;
      e.preventDefault();open(link.href);
    });
  }
  return {available:()=>!!bridge&&!!project(),show,open,follow,update,address,local,links};
})();
