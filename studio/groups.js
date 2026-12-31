// Conversations kept together in the navigator, in two ways that never mix.
// A group has a name, is made by the user, may hold conversations from any
// project and has a place of its own above the projects. Helpers are kept
// under whoever called them, wherever that conversation is shown. Either way
// a conversation has one row, and only rows are arranged: never a directory,
// a project member or what an agent may read.
window.MioGroups=(()=>{
  const storeKey='mio.groups.v1',orderKey='mio.groupOrder.v1',limit=200;
  const directory=g=>{const cwd=g.cwd||g.preferredSession?.cwd||'';return window.MioTrees?.home(cwd)??cwd};
  const named=name=>'section:'+JSON.stringify(name);

  // A raw identifier is not a name. Every list says the same words instead.
  function title(value,id){
    const own=String(value||'').trim();
    if(!own||own===id||/^(?:[a-f0-9]{8}-[a-f\d-]{27}|[a-f0-9]{32,})$/i.test(own))
      return document.documentElement.lang==='en'?'New chat':'新对话';
    return (window.MioTalk?.taskTitle(own)||own).replace(/\s+/g,' ');
  }

  // An untitled conversation is named after its first message. In a narrow
  // list the opening clause says more than the same text cut mid-word. The
  // full title stays in the tooltip, the header and search.
  function headline(title){
    const whole=String(title||'').trim();
    if(whole.length<=16)return whole;
    const text=whole.replace(/^(?:(?:请(?!求|假|柬|客|教|示|愿)你?|麻烦你?|帮我|帮忙)(?:先|再)?)+/,'');
    const clause=text.split(/[，。；！？\n]|[,;!?](?=\s)|\.\s|：(?=.)/)[0].trim();
    return clause.length>=6?clause:text.length>=6?text:whole;
  }

  // The sidebar's own record of a row decides where it sits. A helper without
  // one goes wherever the conversation that called it goes, so newcomers join
  // a pinned, moved or named group without being filed one at a time.
  function places(groups){
    const teams=new Map(),out=new Map();
    for(const g of groups){
      const id=g.person?.team;
      if(!id)continue;
      if(!teams.has(id))teams.set(id,[]);
      teams.get(id).push(g);
    }
    for(const set of teams.values())
      set.sort((a,b)=>Number(!!b.person.leader)-Number(!!a.person.leader)||a.person.order-b.person.order);
    const nameOf=prefs=>!prefs.pin&&prefs.section||'';
    for(const g of groups){
      const head=teams.get(g.person?.team)?.[0],own=g.threadPrefs||{},lead=head?.threadPrefs||{};
      const near=head&&head.hostId===g.hostId&&directory(head)===directory(g);
      // Being filed in a group carries over to another project. A pin or a
      // move to a project only makes sense for helpers of the same project.
      const set=!head||head===g||own.pin||own.section||own.loose||own.project?own:near?lead:nameOf(lead)?{section:lead.section}:own;
      const name=nameOf(set);
      out.set(g,{pin:!!set.pin,name,project:set.project||directory(g),
        team:head?.person.leader&&!own.loose&&!lead.loose&&name===nameOf(lead)?g.person.team:undefined,
        order:head?teams.get(g.person.team).indexOf(g):undefined});
    }
    return out;
  }

  // Rows of one project or group in display order. Helpers take the place of
  // the first of them. Anything alone stays an ordinary row.
  function arrange(rows,places){
    const found=new Map(),out=[];
    for(const g of rows){
      const {team}=places.get(g)||{};
      if(!team){out.push(g);continue}
      if(!found.has(team)){
        const set={id:'team:'+team,name:'',members:[]};
        found.set(team,set);out.push(set);
      }
      found.get(team).members.push(g);
    }
    return out.flatMap(entry=>{
      if(!entry.members)return entry;
      entry.members.sort((a,b)=>places.get(a).order-places.get(b).order);
      const [lead]=entry.members;
      // A helper whose caller sits elsewhere has nobody to fold under.
      if(entry.members.length<2||places.get(lead).order!==0)return entry.members;
      return {...entry,lead};
    });
  }

  // What a folded group still has to say, most urgent first.
  function digest(states){
    const counts={};
    for(const tone of states)if(tone)counts[tone]=(counts[tone]||0)+1;
    return MioStatus.tones.filter(([tone])=>counts[tone]).map(([tone,word])=>({tone,count:counts[tone],word,text:counts[tone]+' '+word}));
  }

  // Only an explicit choice is stored. A collaboration starts folded and a
  // named group starts open.
  let folds;
  function load(){
    try{
      // A group used to belong to one machine. Read its old key by name.
      folds=new Map(Object.entries(JSON.parse(localStorage.getItem(storeKey)||'{}')).map(([id,open])=>
        [id.startsWith('section:[')?named(JSON.parse(id.slice(8))[1]):id,open]));
    }catch{folds=new Map()}
  }
  const isOpen=group=>{
    if(!folds)load();
    return !!(folds.get(group.id)??group.name);
  };
  function fold(id,open){
    if(!folds)load();
    folds.delete(id);folds.set(id,open?1:0);
    while(folds.size>limit)folds.delete(folds.keys().next().value);
    localStorage.setItem(storeKey,JSON.stringify(Object.fromEntries(folds)));
  }
  function forget(id){
    if(!folds)load();
    if(folds.delete(id))localStorage.setItem(storeKey,JSON.stringify(Object.fromEntries(folds)));
  }
  // Groups keep the order they were given. Activity never moves them, and a
  // new one starts at the top.
  let seats;
  function seating(){
    if(seats)return seats;
    let saved;
    try{saved=JSON.parse(localStorage.getItem(orderKey))}catch{}
    return seats={order:Array.isArray(saved?.order)?saved.order:[],pinned:Array.isArray(saved?.pinned)?saved.pinned:[]};
  }
  const keep=()=>localStorage.setItem(orderKey,JSON.stringify(seats));
  function sort(list){
    const {order,pinned}=seating(),fresh=list.map(g=>g.key).filter(key=>!order.includes(key));
    if(fresh.length){order.unshift(...fresh);order.length=Math.min(order.length,limit);keep()}
    const rank=({key})=>(pinned.includes(key)?0:limit)+order.indexOf(key);
    return [...list].sort((a,b)=>rank(a)-rank(b));
  }
  const pinned=id=>seating().pinned.includes(id);
  function pin(id,on){
    const s=seating();
    s.pinned=s.pinned.filter(key=>key!==id);
    if(on)s.pinned.unshift(id);
    keep();
  }
  // Move past the next group that is actually shown, within its own half.
  function neighbour(id,step,shown){
    const row=sort(shown.map(key=>({key}))).map(g=>g.key).filter(key=>pinned(key)===pinned(id));
    return row[row.indexOf(id)+step];
  }
  function shift(id,step,shown){
    const other=neighbour(id,step,shown),{order}=seating();
    if(!other)return;
    order.splice(order.indexOf(id),1);
    order.splice(order.indexOf(other)+(step>0?1:0),0,id);
    keep();
  }
  function rename(from,to,open){
    forget(from);fold(to,open);
    const s=seating();
    s.order=s.order.filter(key=>key!==to).map(key=>key===from?to:key);
    s.pinned=s.pinned.filter(key=>key!==to).map(key=>key===from?to:key);
    keep();
  }
  window.addEventListener?.('storage',e=>{
    if(![storeKey,orderKey].includes(e.key))return;
    folds=seats=null;
    window.renderConversationNav?.();
  });
  return {title,headline,places,arrange,digest,named,isOpen,fold,forget,directory,sort,pin,pinned,neighbour,shift,rename};
})();
