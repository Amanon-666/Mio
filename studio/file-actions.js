// The local file view borrows the existing preview and conversation routing.
// Selecting a recipient only inserts an editable reference into that draft.
window.MioFileActions=(()=>{
  const available=()=>new URLSearchParams(location.search).get('mio')!=='remote'&&matchMedia('(min-width:721px)').matches;
  const facing=()=>window.MioTalk?.fileView();
  const active=()=>facing()?.id;
  function session(row){
    const x=facing();
    if(!x||x.host!==row.host||x.kind==='terminal'||x.cwd!==row.cwd)return;
    return {hostId:x.host,cwd:x.cwd,dialogId:x.id,sessionId:x.sessionId};
  }
  async function request(params,signal){
    const response=await fetch('/api/mio-board/files',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify(params),signal});
    const result=await response.json();
    if(!response.ok)throw Object.assign(Error(result.error||'无法打开文件记录。'),{status:response.status});
    return result;
  }
  async function openActor(person){
    try{
      if(await MioTalk.open(person.id)){MioPreview.returnToDesk();return true}
      const original=state.sessions.find(s=>'codex:'+s.hostId+':'+s.sessionId===person.id);
      if(original){await selectSession(original,{trusted:true});MioPreview.returnToDesk();return true}
      MioTalk.notify('这段对话现在无法打开。');
    }catch(e){MioTalk.notify(e)}
    return false;
  }
  const externalLabel=row=>/\.(?:docx?|pdf|pages|xlsx?|numbers|pptx?|key|odt|ods|odp|epub|rtf|txt|md|markdown|csv|tsv|jpe?g|png|gif|heic|bmp|webp|tiff?|avif|wav|mp3|m4a|flac|mp4|mov|m4v|mkv|webm)$/i.test(row.path)
    ?'用系统应用打开':'在访达中显示';
  async function external(row){
    const bridge=window.webkit?.messageHandlers?.mioOpenFile;
    if(!bridge||row.host!=='mac')throw Error('请在 Mac 版 Mio 中打开原件。');
    await bridge.postMessage({hostId:row.host,path:row.path,cwd:row.cwd,reveal:externalLabel(row)==='在访达中显示'});
  }
  function target(row,anchor,recipient){
    const choices=MioTalk.participants().filter(x=>x.host===row.host&&x.available&&!x.trashed&&
      (x.kind==='chat'||x.kind==='managed'));
    const score=x=>Number(x.cwd===row.cwd)*4+Number(!!x.pinned)*2+Number(x.id===row.actors[0]?.id);
    async function prepare(x){
      if(!x)return MioTalk.notify('对方不在可接续的对话中。');
      if(!await openActor(x))return;
      if(active()!==x.id)return MioTalk.notify('当前对话已变更，未插入文件。');
      const dest={hostId:x.host,cwd:x.cwd,sessionId:x.sessionId,dialogId:x.id};
      const comment=recipient?'这份文件已更新，请按最新内容继续。':'';
      MioTalk.quoteFile(dest,{path:row.path,name:row.name,absolute:true,comment});
    }
    if(recipient)return prepare(choices.find(x=>x.id===recipient));
    const menu=MioTalk.menu(anchor,'mi-address mf-recipients');
    const hint=document.createElement('div');
    hint.className='mi-hint';
    hint.textContent=choices.length?'放进对方的草稿，等你发送':'没有可接续的本机对话';
    menu.append(hint);
    for(const x of choices.sort((a,b)=>score(b)-score(a)||b.updated-a.updated)){
      const b=document.createElement('button');
      b.type='button';b.className='mi-button';
      const name=x.alias||x.title||x.provider;
      b.title=name+' · '+x.cwd;
      const label=document.createElement('span');
      label.textContent=name;
      b.append(MioPeople.portrait({provider:x.provider,id:x.contact||x.id,name,avatar:x.avatar,pinned:x.pinned},22),label);
      if(x.cwd!==row.cwd){
        const project=document.createElement('small');
        project.textContent=basename(x.cwd);
        b.append(project);
      }
      b.onclick=()=>{menu.hidePopover();prepare(x).catch(MioTalk.notify)};
      menu.append(b);
    }
  }
  return {available,active,session,request,openActor,externalLabel,external,target};
})();
