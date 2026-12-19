// Codex stores attachment metadata with the prompt. Only transform the display
// copy. The original text remains the source for file references and replay.
window.MioMessage = (() => {
  const lang = (zh,en) => currentLocale() === 'zh-CN' ? zh : en;
  const clip = /^(?:codex-clipboard-|pasted-image-)[\w.-]+$/i;
  function visible(raw, speaker) {
    if(speaker !== 'user') return raw;
    let text = raw.replace(/\r\n?/g,'\n');
    const intro = /^\s*# Files mentioned by the user:\s*\n[\s\S]*?^## My request:[ \t]*\n?/m.exec(text);
    const wrapped = intro?.index===0 && (/^## [^\n]+: .+/m.test(intro[0]) || intro[0].includes('Image attachment:'));
    if(wrapped) text = text.slice(intro[0].length);
    // Remove only trailing, generated attachment tags. Literal Markdown/code
    // elsewhere in a message is left intact.
    const suffix = /(?:\s*<image\s+name=\[Image #\d+\]\s+path="[^"\n]*"\s*>\s*<\/image>)+\s*(?:\[(?:图片|images?)\s*[×x]\s*\d+\])?\s*$/i;
    if(wrapped || suffix.test(text)) {
      text = text.replace(suffix,'').replace(/\s*\[(?:图片|images?)\s*[×x]\s*\d+\]\s*$/i,'').trim();
    }
    return text;
  }

  function fileName(file,n) {
    const name=basename(file.name || file.path || '');
    if(clip.test(name))return lang('截图 ','Screenshot ')+n;
    return name || lang('附件 ','Attachment ')+n;
  }

  function link(url, label, icon, download) {
    const a = document.createElement('a');
    a.href=url;
    if(download) a.download=download;
    else {a.target='_blank';a.rel='noopener noreferrer';}
    a.title=label;
    a.setAttribute("aria-label",label);
    a.append(DualIcon(icon,15));
    return a;
  }

  function files(container,session,entry) {
    const refs=getTranscriptFileRefs(session,entry);
    if(!refs.length)return;
    const list=document.createElement('div');
    list.className='message-file-list mio-files';
    list.dataset.fileRenderVersion=hashThinkingEntryVersion(JSON.stringify(transcriptFileRenderSignature(session,entry)));
    let shown=0, count=0;
    for(const f of refs.slice(0,MAX_TRANSCRIPT_FILE_CARDS)){
      const file=getCachedReceivedFileRefForPath(session,f.path)||f;
      const image=isImageFileRef(file);
      const url=inline=>file.cached && file.fileId ? buildReceivedFileUrl(file,inline) : buildHostFileUrl(session,file,inline);
      const name=fileName(file,++count);
      const inline=url(true),download=url(false);
      const wrapper=document.createElement("span");
      wrapper.className='mio-file';
      const open=link(inline,lang("打开","Open")+" "+name,"arrow-up-right");
      const save=link(download,lang("下载","Download")+" "+name,"download",file.name||basename(file.path));
      const preview=()=>{
        openImagePreview({src:inline,title:name,subtitle:file.size?formatBytes(file.size):'',downloadUrl:download});
      };
      if(image && shown++<MAX_INLINE_IMAGE_PREVIEWS){
        wrapper.classList.add("mio-picture");
        const button=document.createElement('button');
        button.type='button';
        button.setAttribute("aria-label",lang('预览','Preview ')+name);
        const img=document.createElement("img");
        img.loading="lazy";
        img.decoding="async";
        img.alt=name;
        img.onerror=()=>{
          wrapper.classList.add("mio-unavailable");
          button.replaceChildren(DualIcon("file-text"),lang("图片暂不可用","Image unavailable"));
          button.disabled=true;
        };
        img.src=inline;
        button.append(img);
        button.onclick=preview;
        wrapper.append(button);
      } else {
        const item=document.createElement(image||isStructureFileRef(file)?'button':'a');
        if(item.tagName==="BUTTON"){
          item.type='button';
          item.onclick=image?preview:()=>openStructurePreviewForFile({session,file}).catch(reportError);
        }else{
          item.href=inline;item.target="_blank";item.rel="noopener noreferrer";
        }
        item.className="mio-filename";
        const label=document.createElement('span');
        label.textContent=name;
        item.append(DualIcon("file-text"),label);
        wrapper.append(item);
        if(item.tagName==="BUTTON")wrapper.append(open);
        wrapper.append(save);
      }
      list.append(wrapper);
    }
    if(refs.length>MAX_TRANSCRIPT_FILE_CARDS){
      const note=document.createElement("small");
      note.textContent=lang("其余文件见正文","See the message for additional files");
      list.append(note);
    }
    container.append(list);
  }
  return {visible,files};
})();
