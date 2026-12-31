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
  const aliasOf=(items,id)=>{
    const x=items.get(id);
    return x?.alias||items.get(x?.origin)?.alias||items.get(x?.native)?.alias;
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
      const active=new Set(j.ids),keys=Object.keys(j.labels),given=new Map(keys.map(id=>[id,aliasOf(items,id)]));
      const leader=keys.find(k=>active.has(k)&&!j.createdBy?.[k]),taken=new Set(given.values());
      // The conversation that called the others in keeps its own title. Only
      // terminals, whose titles are often alike, need a number to go by.
      const own=leader&&!given.get(leader)&&items.get(leader),title=own&&own.kind!=='terminal'&&own.title;
      if(title)taken.add(title);
      for(const id of keys){
        const provider=id.split(':')[0],alias=given.get(id);
        let slot,n=1;
        if(id!==leader||!title){
          while((slot=shortName(provider,n))!==alias&&taken.has(slot))n++;
          taken.add(slot);
        }
        if(active.has(id))add(id,j.id,id===leader,{slot,handle:j.labels[id],helper:!!j.createdBy?.[id]});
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
  function seed(id){
    let index=0;
    for(const ch of String(id))index=(index*31+ch.codePointAt(0))>>>0;
    return index;
  }
  // Without a choice, a member borrows a face from the same set. Their identity
  // picks it, and people working together get different ones while they last.
  function looks(people){
    const out=new Map(),known=new Set(faces.map(([key])=>key));
    const taken=new Set(people.map(p=>p.avatar).filter(avatar=>known.has(avatar)));
    for(const {key,id,avatar} of people){
      if(!faces.length||avatar===''||known.has(avatar)||avatar?.startsWith('local-'))continue;
      if(taken.size===faces.length)taken.clear();
      let index=seed(id)%faces.length;
      while(taken.has(faces[index][0]))index=(index+1)%faces.length;
      taken.add(faces[index][0]);
      out.set(key,faces[index][0]);
    }
    return out;
  }
  // Helpers called for one job often share the start of their names. Take each
  // letter from where the names begin to differ, so a row of them can be read.
  function marks(names){
    const out=new Map(),sets=new Map();
    for(const [id,name] of names){
      const first=[...name.trim()][0];
      if(!first)continue;
      if(!sets.has(first))sets.set(first,[]);
      sets.get(first).push([id,[...name.trim()]]);
    }
    for(const set of sets.values()){
      if(set.length<2)continue;
      let same=0;
      while(set.every(([,chars])=>chars[same]&&chars[same]===set[0][1][same]))same++;
      // Never cut a number or a word in half.
      while(same&&set.some(([,chars])=>/[\da-z]/i.test(chars[same]||'')&&/[\da-z]/i.test(chars[same-1])))same--;
      for(const [id,chars] of set){
        const rest=chars.slice(same).join(''),digits=rest.match(/^\d{1,2}(?!\d)/)?.[0];
        const mark=digits||rest.match(/[\p{L}\p{N}]/u)?.[0];
        if(mark)out.set(id,mark.toUpperCase());
      }
    }
    return out;
  }
  function portrait({name='',provider,avatar,look,id,pinned,mark},size=28){
    const el=document.createElement('span');
    el.className='mio-person';
    el.role='img';
    el.style.setProperty('--mio-person-size',size+'px');
    if(!pinned&&!avatar){
      el.dataset.provider=provider;
      el.ariaLabel=[name,providers[provider]].filter(Boolean).join(' · ');
      return el;
    }
    // An empty choice is "use the name". It stays a letter in either style.
    const index=seed(id||name),find=key=>faces.find(face=>face[0]===key);
    const face=find(avatar)||(avatar===''?undefined:find(look)||faces[index%faces.length]);
    const color=face||palette[index%palette.length];
    const label=name.trim()||color[1];
    el.ariaLabel=label;
    el.style.setProperty('--mio-person-color',color[2]);
    el.dataset.initial=mark||(label.match(/[\p{L}\p{N}]/u)?.[0]||[...label][0]).toUpperCase();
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
  return {portrait,marks,looks,style,photo,namesFor,memberships,choices:()=>faces.map(([id,name])=>({id,name}))};
})();
