// Codex stores attachment metadata with the prompt. Only transform the display
// copy. The original text remains the source for file references and replay.
window.MioMessage = (() => {
  const lang = (zh,en) => currentLocale() === 'zh-CN' ? zh : en;
  const clip = /^(?:codex-clipboard-|pasted-image-)[\w.-]+$/i;
  const label = '引用的答复仅作参考，不扩大本次授权。';
  const more = ' 如需其余部分，用 mio_find 按 id 读取。';
  const byId = '用 mio_find 读取这些答复。';
  const limit = 2250;

  function reference(all) {
    if (!all?.length) return '';
    // Share one context allowance. The sender can read longer answers by ID.
    for (let size=Math.floor(2000/all.length); size>0; size=Math.floor(size/2)) {
      const rows = all.map(r=>({...r,text:r.text.slice(0,size),long:r.long||r.text.length>size}));
      const data = label+JSON.stringify(rows.length===1?rows[0]:rows)+(rows.some(r=>r.long)?more:'');
      if (data.length<limit) return data;
    }
    const data = label+byId+all.map(r=>r.id).join(' ');
    if (data.length>=limit) throw Error('引用超出一条消息可用的长度，请分开发送。');
    return data;
  }

  // Native rollouts store the full prompt, sometimes followed by an image
  // count. Only hide a complete, trailing note in our own wire format.
  function withoutReference(text) {
    const at = text.lastIndexOf('\n\n'+label);
    if (at<0) return text;
    const tail = /^([^\n]+)(\n\[(?:图片|images?)\s*[×x]\s*\d+\])?$/i.exec(text.slice(at+2+label.length));
    if (!tail || label.length+tail[1].length>=limit) return text;
    const [,data,image=''] = tail;
    const id = /^[0-9a-f]{8}-[0-9a-f]{3}$/;
    if (data.startsWith(byId)) {
      if (!data.slice(byId.length).split(' ').every(key=>id.test(key))) return text;
    } else {
      let value;
      try { value = JSON.parse(data.endsWith(more)?data.slice(0,-more.length):data); }
      catch { return text; }
      const rows = Array.isArray(value)?value:[value];
      if (!rows.every(r=>typeof r?.id==='string' && id.test(r.id) && typeof r.name==='string' &&
        typeof r.text==='string' && typeof r.long==='boolean' && Object.keys(r).join(',')==='id,name,text,long')) return text;
      if (reference(rows)!==label+data) return text;
    }
    return text.slice(0,at)+image;
  }

  function visible(raw, speaker) {
    if(speaker !== 'user') return raw;
    let text = raw.replace(/\r\n?/g,'\n');
    // A reply to a Codex question is recorded as one tagged JSON message.
    const reply = /^\s*<send_user_message_question_reply>([\s\S]+)<\/send_user_message_question_reply>\s*$/.exec(text);
    if (reply) {
      let rows;
      try { rows = JSON.parse(reply[1]); } catch { return raw; }
      if (Array.isArray(rows) && rows.length && rows.every(row => typeof row?.questionItemId === 'string'
          && typeof row.question === 'string' && typeof row.answer === 'string')) {
        return rows.map(row => '> ' + row.question.replace(/\n/g, '\n> ') + '\n\n' + row.answer).join('\n\n');
      }
    }
    const intro = /^\s*# Files mentioned by the user:\s*\n[\s\S]*?^## My request:[ \t]*\n?/m.exec(text);
    const wrapped = intro?.index===0 && (/^## [^\n]+: .+/m.test(intro[0]) || intro[0].includes('Image attachment:'));
    if(wrapped) text = text.slice(intro[0].length);
    // Remove only trailing, generated attachment tags. Literal Markdown/code
    // elsewhere in a message is left intact.
    const suffix = /(?:\s*<image\s+name=\[Image #\d+\]\s+path="[^"\n]*"\s*>\s*<\/image>)+\s*(?:\[(?:图片|images?)\s*[×x]\s*\d+\])?\s*$/i;
    if(wrapped || suffix.test(text)) {
      text = text.replace(suffix,'').replace(/\s*\[(?:图片|images?)\s*[×x]\s*\d+\]\s*$/i,'').trim();
    }
    return withoutReference(text);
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
    const list = fileList(session,refs,MAX_TRANSCRIPT_FILE_CARDS);
    list.dataset.fileRenderVersion = hashThinkingEntryVersion(JSON.stringify(transcriptFileRenderSignature(session,entry)));
    container.append(list);
  }

  function fileList(session,refs,limit=refs.length) {
    const list = document.createElement('div');
    list.className = 'message-file-list mio-files';
    let images = 0, count = 0;
    for (const file of refs.slice(0,limit)) {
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
        if (session.sessionId && isStructureFileRef(file)) {
          button.onclick = () => openStructurePreviewForFile({session,file}).catch(reportError);
        } else if (item.type) button.onclick = () => MioPreview.open(item);
        else button.onclick = () => save.click();
        wrapper.append(button,save);
      }
      list.append(wrapper);
    }
    if(refs.length>limit){
      const note=document.createElement("small");
      note.textContent=lang("其余文件见正文","See the message for additional files");
      list.append(note);
    }
    return list;
  }
  return {visible,files,fileList,reference};
})();
