// Portraits belong to people. Changing the runtime in a conversation must
// not change a member's face, color or initial.
window.MioPeople=(()=>{
  const root=document.documentElement;
  const theme=getComputedStyle(root);
  const palette=[
    ['amber','琥珀','#d7733d'],
    ['lilac','丁香','#9570c0'],
    ['azure','海蓝','#3976bc'],
    ['ink','墨色','#384056'],
    ['sunny','暖阳','#e1a12b'],
    ['rose','蔷薇','#c6537d'],
    ['plum','紫藤','#7654a8'],
    ['jade','翠玉','#318568'],
    ['hazel','榛果','#946442'],
    ['mint','薄荷','#238f8a'],
    ['peach','蜜桃','#e58570'],
    ['cocoa','可可','#704537']
  ];
  const faces=palette.slice(0,Number(theme.getPropertyValue('--mio-face-count')));
  const providers={claude:'Claude Code',codex:'Codex',agy:'Antigravity'};
  const key='mio.people.style';
  // "initial" resets CSS properties, so only the portrait edition sets an override.
  root.dataset.mioPeople=localStorage.getItem(key)||theme.getPropertyValue('--mio-face-default').trim()||'initial';

  function style(value){
    if((value==='portrait'||value==='initial')&&value!==root.dataset.mioPeople){
      localStorage.setItem(key,value);
      root.dataset.mioPeople=value;
      window.dispatchEvent(new CustomEvent('mio-people-style',{detail:value}));
    }
    return root.dataset.mioPeople;
  }
  function tone(id){
    let index=0;
    for(const ch of String(id))index=(index*31+ch.codePointAt(0))>>>0;
    return palette[index%palette.length];
  }
  function portrait({name='',provider,avatar,id,pinned},size=28){
    const el=document.createElement('span');
    el.className='mio-person';
    el.role='img';
    el.style.setProperty('--mio-person-size',size+'px');
    if(!pinned&&!avatar){
      el.dataset.provider=provider;
      el.ariaLabel=[name,providers[provider]].filter(Boolean).join(' · ');
      return el;
    }
    const face=faces.find(([key])=>key===avatar);
    const color=face||tone(id||name);
    const label=name.trim()||color[1];
    el.ariaLabel=label;
    el.style.setProperty('--mio-person-color',color[2]);
    el.dataset.initial=(label.match(/[\p{L}\p{N}]/u)?.[0]||[...label][0]).toUpperCase();
    if(face)el.dataset.avatar=face[0];
    if(/^local-[a-f0-9]{64}$/.test(avatar)){
      el.dataset.avatar='local';
      el.style.setProperty('--mio-face','url("/api/mio-board/portrait?id='+avatar+'") center/cover no-repeat');
    }
    return el;
  }
  async function photo(file){
    if(!['image/png','image/webp','image/jpeg','image/gif','image/avif'].includes(file.type)||file.size>20*1024*1024)
      throw Error('请选择 20 MB 以内的 PNG、JPEG、WebP、GIF 或 AVIF 图片。');
    const image=await createImageBitmap(file);
    const side=Math.min(image.width,image.height);
    const square=document.createElement('canvas');
    square.width=square.height=160;
    const ctx=square.getContext('2d');
    ctx.imageSmoothingQuality='high';
    ctx.drawImage(image,(image.width-side)/2,(image.height-side)/2,side,side,0,0,160,160);
    image.close();
    return square.toDataURL('image/png');
  }
  return {portrait,style,photo,choices:()=>faces.map(([id,name])=>({id,name}))};
})();
