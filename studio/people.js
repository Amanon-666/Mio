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
  const nicknames={
    amber:['小橘','秋禾'],lilac:['紫苏','小堇'],azure:['海音','晴川'],ink:['墨岚','玄月'],
    sunny:['小满','朝阳'],rose:['小棠','绯月'],plum:['藤音','紫苑'],jade:['青竹','小翠'],
    hazel:['栗子','榛子'],mint:['小葵','初夏'],peach:['桃桃','小樱'],cocoa:['摩卡','小棕']
  };
  function memberships(items,rounds,shortName){
    const result=new Map(),sizes=new Map();
    function add(id,team,leader,fields){
      const order=sizes.get(team)||0;
      sizes.set(team,order+1);
      result.set(id,{team,leader,order,...fields});
    }
    for(const j of rounds.values()){
      if(MioBoard.exchanges.ended(j))continue;
      const active=new Set(j.ids),counts=new Map(),keys=Object.keys(j.labels);
      const leader=keys.find(k=>active.has(k)&&!j.createdBy?.[k]);
      for(const id of keys){
        const provider=id.split(':')[0],n=(counts.get(provider)||0)+1;
        counts.set(provider,n);
        if(active.has(id))add(id,j.id,id===leader,{slot:shortName(provider,n),handle:j.labels[id],helper:!!j.createdBy?.[id]});
      }
    }
    // An invitation establishes a pair before its first message. Use only
    // confirmed identities, and never merge two already distinct groups.
    for(const x of items.values()){
      const lead=items.get(x.invitedBy);
      if(!lead||result.has(x.id)||lead.host!==x.host||lead.cwd!==x.cwd)continue;
      if(rounds.has(result.get(lead.id)?.team))continue;
      if(!result.has(lead.id))add(lead.id,lead.id,true);
      add(x.id,result.get(lead.id).team,false);
    }
    for(const seat of result.values())seat.teamSize=sizes.get(seat.team);
    return result;
  }
  const namesFor=id=>{
    const face=faces.find(row=>row[0]===id);
    return face?[face[1],...nicknames[id]]:[];
  };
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
  return {portrait,style,photo,namesFor,memberships,choices:()=>faces.map(([id,name])=>({id,name}))};
})();
