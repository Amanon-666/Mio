// Who has stopped, and where to go next. With several assistants at work the
// question is never "what is running" but "which one is waiting for me".
window.MioStops=(()=>{
  // A CLI in a terminal keeps no record this page can read, so nothing else
  // remembers that it has finished. `seen` is set once someone looks at it.
  const working=new Map(),finished=new Map();
  function observe(old,x,visible=false,now=Date.now()){
    if(x.removed||x.disconnected){working.delete(x.id);finished.delete(x.id);return}
    if(x.kind!=='terminal')return;
    const state=x.herdr?.state;
    if(state==='working'){
      if(!working.has(x.id))working.set(x.id,now);
      finished.delete(x.id);
    }else if(state==='done'&&old?.herdr?.state==='working'){
      finished.set(x.id,{at:now,since:working.get(x.id)||now,turn:x.herdr.turn,seen:visible});
      working.delete(x.id);
    }else if(state!=='blocked')working.delete(x.id);
  }
  function look(id){const row=finished.get(id);if(row)row.seen=true}

  // Whoever cannot go on without an answer comes first, then what went wrong,
  // then replies nobody has read. The latest leads each of them.
  const order=['waiting','failed','unread'];
  const sort=rows=>rows.filter(r=>order.includes(r.tone))
    .sort((a,b)=>order.indexOf(a.tone)-order.indexOf(b.tone)||(b.at||0)-(a.at||0));
  // Each press goes one further, also past those that are left unanswered.
  function next(rows){
    const i=rows.findIndex(r=>r.current);
    return rows.length>1||i<0?rows[(i+1)%rows.length]:undefined;
  }
  return {observe,look,finished,sort,next};
})();
