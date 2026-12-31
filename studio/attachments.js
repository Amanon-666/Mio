// Both composers keep the displayed File alive only for as long as its chip.
window.MioAttachments=(()=>{
  const element=(tag,kind='')=>Object.assign(document.createElement(tag),{className:kind});
  const button=(kind)=>Object.assign(element('button',kind),{type:'button'});
  const icon=name=>DualIcon(name,16);
  const typeIcon=name=>/\.(zip|tar|gz|7z)$/i.test(name)?'archive':/\.(js|ts|py|c|go|rs|json|html|css)$/i.test(name)?'code-xml':'file-text';

  function tile(initial){
    let data,source,owned='',src='',broken=false;
    const row=element('div','mio-attachment');
    const preview=button('mio-attachment-picture'),image=element('img');
    image.alt='';image.draggable=false;
    preview.append(image);
    const file=element('div','mio-attachment-file'),open=button('mio-attachment-open');
    const fileIcon=element('span'),name=element('span','mio-attachment-name');
    open.append(fileIcon,name);file.append(open);
    const progress=element('span','mio-attachment-progress');
    progress.setAttribute('role','status');
    const remove=button('mio-attachment-remove');
    remove.append(icon('x'));
    row.append(preview,file,progress,remove);
    function reset(){
      if(!owned)return;
      if(document.getElementById('image-preview-img')?.getAttribute('src')===owned)window.closeImagePreview?.();
      URL.revokeObjectURL(owned);
      owned='';
    }
    function display(){
      const photo=!!src&&!broken;
      preview.hidden=!photo;file.hidden=photo;
      row.className='mio-attachment'+(photo?' mio-attachment-photo':'');
      const actionable=!photo&&!!data.open;
      open.disabled=!actionable;
    }
    function launch(){
      if(src&&!broken){
        if(data.open)data.open(src);
        else window.openImagePreview?.({src,title:data.name,downloadUrl:src});
      }else data.open?.();
    }
    preview.onclick=open.onclick=launch;
    remove.onclick=()=>data.remove?.();
    image.onerror=()=>{broken=true;display()};
    function update(next){
      data=next;
      const supplied=next.src||next.file;
      if(supplied!==source){
        reset();
        source=supplied;broken=false;
        src=next.src||(next.file?(owned=URL.createObjectURL(next.file)):'');
        if(src)image.src=src;else image.removeAttribute('src');
      }
      const title=next.name||'附件';
      if(name.textContent!==title){
        name.textContent=title;
        fileIcon.replaceChildren(icon(typeIcon(title)));
      }
      name.title=title;
      const label='打开 '+title;
      preview.setAttribute('aria-label',label);
      preview.title=label;
      open.setAttribute('aria-label',label);
      remove.setAttribute('aria-label','移除 '+title);
      remove.title='移除 '+title;
      remove.disabled=!!next.disabled;
      const status=next.error||(Number.isFinite(next.progress)?Math.round(Math.max(0,Math.min(1,next.progress))*100)+'%':'');
      if(progress.textContent!==status)progress.textContent=status;
      progress.hidden=!status;
      progress.title=status;
      display();
    }
    update(initial);
    return {row,update,dispose(){row.remove();reset()}};
  }

  function list(container){
    const tiles=new Map();
    return {
      render(items){
        const wanted=new Set(items.map(item=>item.key));
        for(const [key,tile] of tiles)if(!wanted.has(key)){tile.dispose();tiles.delete(key)}
        items.forEach((item,index)=>{
          let current=tiles.get(item.key);
          if(!current){current=tile(item);tiles.set(item.key,current)}
          else current.update(item);
          const before=container.children[index];
          if(before!==current.row)container.insertBefore(current.row,before||null);
        });
      },
      clear(){for(const tile of tiles.values())tile.dispose();tiles.clear()}
    };
  }
  return {tile,list};
})();
