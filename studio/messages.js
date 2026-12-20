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

  function files(container,session,entry) {
    // The Markdown body already owns its linked files. Retain separate chips
    // for uploads, generated files, and plain paths only.
    const shown = new Set(Array.from(container.querySelectorAll('[data-mio-path]'), el => el.dataset.mioPath));
    const refs = getTranscriptFileRefs(session,entry).filter(file => !shown.has(file.path));
    if (!refs.length) return;
    const list = document.createElement('div');
    list.className = 'message-file-list mio-files';
    list.dataset.fileRenderVersion = hashThinkingEntryVersion(JSON.stringify(transcriptFileRenderSignature(session,entry)));
    let images = 0, count = 0;
    for (const file of refs.slice(0,MAX_TRANSCRIPT_FILE_CARDS)) {
      const name = fileName(file, ++count);
      const item = MioPreview.ref(session,file,name);
      const wrapper = document.createElement('span');
      wrapper.className = 'mio-file';
      if (item.type === 'image' && images++ < MAX_INLINE_IMAGE_PREVIEWS) {
        wrapper.classList.add('mio-picture');
        wrapper.append(MioPreview.picture(item));
      } else {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'mio-filename';
        const label = document.createElement('span');
        label.textContent = name;
        button.append(DualIcon('file-text',15), label);
        const save = document.createElement('a');
        save.href = item.download;
        save.download = item.name;
        save.title = lang('下载 ','Download ') + name;
        save.setAttribute('aria-label',save.title);
        save.append(DualIcon('download',15));
        if (isStructureFileRef(file)) {
          button.onclick = () => openStructurePreviewForFile({session,file}).catch(reportError);
        } else if (item.type) button.onclick = () => MioPreview.open(item);
        else button.onclick = () => save.click();
        wrapper.append(button,save);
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
