// A conversation can work in a checkout of its own, on its own branch. It
// still belongs to the project it was started from, everywhere it is listed.
window.MioTrees=(()=>{
  let rows=[];
  const inside=(dir,cwd)=>cwd===dir||cwd?.startsWith(dir+'/');
  const find=cwd=>cwd?rows.find(r=>inside(r.cwd,cwd)):undefined;
  // One that was removed keeps its place, so its conversations do not turn
  // up under a folder that no longer exists.
  const branch=cwd=>{const row=find(cwd);return row&&!row.gone?row.branch:''};
  const gone=cwd=>!!find(cwd)?.gone;
  const home=cwd=>find(cwd)?.project||cwd;
  const name=cwd=>home(cwd)?.split(/[\\/]/).filter(Boolean).at(-1)||'';
  function sync(list=[]){
    const changed=JSON.stringify(rows)!==JSON.stringify(list);
    rows=list;return changed;
  }
  function add({cwd,project,branch}){
    if(!rows.some(r=>r.cwd===cwd))rows=[...rows,{cwd,project,branch}];
  }
  // The project, and the branch beside it where that is not the usual one.
  function label(el,cwd){
    const own=branch(cwd),text=name(cwd),key=text+'\n'+own;
    if(el.treeLabel===key)return;
    el.treeLabel=key;
    el.replaceChildren(text);
    if(own){
      const mark=document.createElement('span');
      mark.className='mi-branch';mark.append(DualIcon('git-fork',13),own.replace(/^mio\//,''));
      el.append(mark);
    }
  }
  return {sync,add,find,branch,gone,home,name,label,of:project=>rows.filter(r=>r.project===project&&!r.gone)};
})();
