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

  // This complete, fixed wire format carries no user-written text. Keep
  // literal examples inside normal messages and code blocks intact.
  function mailNotice(text){
    return /^\[Mio \d+\/([0-9a-f-]{12})\] 请调用 mio_find 读取来信 inbox:\1 并处理。$/.test(text)||
      /^Mio 来信，请用 mio_find 领取 inbox:[0-9a-f-]{12}。$/.test(text);
  }
  // Only standalone Mio results in an assistant response are presentation
  // data. Leave prompts, code fences, documents and stored transcripts alone.
  function reply(box,text,session){
    if(text.trimStart().startsWith('{')&&teamResult(box,text))return;
    renderMarkdown(box,text,session);
  }
  const providers={agy:'Antigravity',codex:'Codex',claude:'Claude Code'};
  const statuses={ready:'就绪',busy:'忙碌',working:'处理中',queued:'排队中',sending:'发送中',waiting:'等待中',
    unavailable:'不可用',locked:'占用中',approval:'待确认',done:'已完成',failed:'失败',stopped:'已停止'};
  function teamResult(box,source){
    let data;
    try {data=JSON.parse(source)} catch {return false}
    const peerName=id=>typeof id==='string'&&/^(agy|codex|claude)\d+$/.test(id);
    const state=peerName(data.you)&&Array.isArray(data.members)&&data.members.every(peerName)&&Array.isArray(data.edges);
    const replies=typeof data.ticket==='string'&&Array.isArray(data.replies)&&data.replies.every(p=>peerName(p?.from));
    const peers=Array.isArray(data.peers)&&data.peers.every(p=>peerName(p?.name))&&
      (Number.isInteger(data.availableCalls)||typeof data.budgetHint==='string');
    if(!state&&!replies&&!peers)return false;
    const created=peers&&!data.you;
    const rows=state?data.members.map(name=>({name,alias:data.aliases?.[name],role:data.roles?.[name]})):
      replies?data.replies:data.peers;
    const el=(tag,cls='',value='')=>{
      const e=document.createElement(tag);
      if(cls)e.className=cls;
      e.textContent=value;
      return e;
    };
    const card=el('section','mi-team-result'),head=el('header');
    const caption=state?'协作状态':replies?'协作回执':created?'新建协作对话':'协作成员';
    const count=replies?rows.filter(p=>p.state==='done').length+' / '+rows.length+' 已完成':
      created?'已创建 '+rows.length+' 个':rows.length+' 位成员';
    head.append(DualIcon('users',16),el('strong','',caption),el('span','',count));
    card.append(head);
    for(const p of rows){
      const name=replies?p.from:p.name,provider=name.replace(/\d+$/,'');
      const row=el('div','mi-peer'),icon=el('span','mi-peer-icon'),who=el('span','mi-peer-name');
      icon.append(MioPeople.portrait({provider},22));
      const role=[name===data.you&&'当前对话',name===data.createdBy&&'创建者',name===data.invitedBy&&'邀请人',
        name===data.assignedBy&&'派单人',p.role||p.position].filter(Boolean);
      who.append(el('b','',p.alias||name),el('small','',[providers[provider],p.model,...role].filter(Boolean).join(' · ')));
      who.title=[p.alias||name,p.model,...role].filter(Boolean).join(' · ');
      const label=p.waitingForYou?'等待回复':p.canDelegate===false?'仅可查看':created?'已创建':statuses[p.state]||p.state;
      row.append(icon,who);
      if(label){
        const mark=el('span','mi-peer-state',label);
        mark.dataset.state=p.canDelegate===false?'readonly':created?'ready':p.state||'';
        if(p.delegationReason)mark.title=p.delegationReason;
        row.append(mark);
      }
      if(p.answer||p.reason)row.append(el('div','mi-peer-answer',p.answer||p.reason));
      card.append(row);
    }
    const notes=[];
    if(data.paused)notes.push('协作已暂停');
    if(Array.isArray(data.failed))for(const p of data.failed)if(p?.reason)notes.push([p.title,p.reason].filter(Boolean).join(' · '));
    if(Number.isInteger(data.availableCalls))notes.push('剩余 '+data.availableCalls+' 次调用');
    if(data.unlisted)notes.push('其他对话可从「项目成员」中添加');
    else if(data.membershipHint)notes.push(data.membershipHint);
    if(notes.length)card.append(el('footer','',notes.join(' · ')));
    const details=el('details');
    details.append(el('summary','',lang('原始数据','Original data')));
    details.ontoggle=()=>{
      if(details.open&&details.childElementCount===1)details.append(el('pre','',JSON.stringify(data,null,2)));
    };
    card.append(details);box.replaceChildren(card);
    return true;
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
    if(mailNotice(text))return lang('收到一条成员来信','Team message received');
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

  // A request ID identifies a team turn, not its author. Until the recipient's
  // history arrives, keep the text readable and don't offer to resend it.
  function teamRequest(id) {
    const match=/^mio:([\w-]+)\.([1-9]\d*)$/.exec(id);
    if(match)return {group:match[1],no:Number(match[2])};
  }
  function codexDelivery(row,entry) {
    const source=teamRequest(entry.clientRequestId);
    if(!source){
      if(entry.speaker==='user'&&mailNotice(entry.text)){
        row.querySelector('.message-toolbar')?.remove();
        row.classList.add('mio-mail-notice');
      }
      return;
    }
    const answer=entry.speaker!=='user';
    if(answer&&(!['assistant','agent'].includes(entry.speaker)||entry.finalized===false||entry.reason||entry.error))return;
    delivery(row,source,answer);
  }

  // The stored wake is just a transport notice. Only show replies that the
  // recipient's own timeline supplied, as text rather than executable links.
  function showReceipts(row,body,receipts) {
    const parts=receipts.filter(r=>r.text||r.reason);
    if(!parts.length)return;
    body.replaceChildren(...parts.map(({name,text,reason})=>{
      const p=document.createElement('p'),who=document.createElement('strong');
      who.textContent=name;
      p.append(who,'\n'+[text,reason].filter(Boolean).join('\n'));
      if(reason)p.className='mio-delivery-issue';
      return p;
    }));
    row.mioReceiptText=Array.from(body.children,p=>p.textContent).join('\n\n');
    const copy=row.querySelector('.message-copy-button');
    if(copy)copy.dataset.copyText=row.mioReceiptText;
    return parts.find(r=>r.reason);
  }

  function delivery(row,{group,no,from,wake,name,face},answer=false) {
    if(!answer)row.querySelector('.message-toolbar .mi-message-extra')?.remove();
    const body=row.querySelector(':scope > .markdown-body');
    const head=document.createElement('button');
    head.type='button';
    head.className='mio-delivery-head';
    head.onclick=()=>{head.ariaExpanded=String(head.ariaExpanded!=='true');head.dataset.manual=''};
    const update=info=>{
      const receipt=info?.wake??wake;
      const delegated=receipt||(!info?.direct&&(info?.from||from));
      // Only a completed delegated answer goes back to another agent. A wake
      // can produce the actual final answer to the user.
      if(answer&&(!delegated||receipt||info&&info.state!=='done'))return;
      if(!answer&&info&&!delegated){
        head.remove();row.classList.remove('mio-delivery');
        if(info.direct&&!row.querySelector('.mi-origin')){
          const origin=document.createElement('div');
          origin.className='mi-origin';origin.textContent=lang('你 · 直接消息','You · Direct message');
          row.prepend(origin);
        }
        return;
      }
      const caller=info?.name||name;
      const author=answer?[info?.responder?.name||lang('当前成员','This member'),caller].filter(Boolean).join(' → '):
        caller||lang('团队','Team');
      const portrait=answer?info?.responder?.face:info?.face||face;
      const kind=answer?lang('协作回复','Reply'):receipt?lang('回执','Receipt'):delegated?lang('委派','Task'):lang('消息','Message');
      if(!answer&&delegated)row.mioSender=author;
      head.title=author+' · '+kind;
      const sender=document.createElement('strong'),tag=document.createElement('span'),brief=document.createElement('span');
      sender.textContent=author;
      tag.textContent=kind;
      brief.className='mio-delivery-brief';
      if(receipt&&info?.receipts){
        const issue=showReceipts(row,body,info.receipts);
        if(issue){
          brief.classList.add('mio-delivery-issue');
          // One member's receipt already carries that name in front.
          brief.textContent=(issue.name===author?'':issue.name+' · ')+issue.reason;
        }
      }else if(!receipt)brief.textContent=(answer?body.textContent:info?.task||body.textContent).slice(0,160).replace(/\s+/g,' ');
      head.replaceChildren(portrait?.(19)||DualIcon('users',16),sender,tag,brief,DualIcon('chevron-right',14));
      if(!head.hasAttribute('data-manual'))head.ariaExpanded=String(!delegated||row.classList.contains('search-focused-message'));
      row.classList.add('mio-delivery');
      if(!head.parentElement)row.prepend(head);
    };
    if(!group)return update();
    row.dataset.mioDelivery=group+'.'+no;
    row.mioRefreshDelivery=()=>{
      const info=window.MioTalk?.delivery(group,no);
      if(!info||answer&&!info.direct&&!info.wake&&info.from&&!['done','failed'].includes(info.state))return;
      update(info);
      delete row.mioRefreshDelivery;
      delete row.dataset.mioPending;
    };
    row.dataset.mioPending='';
    row.mioRefreshDelivery();
    if(row.mioRefreshDelivery)update();
  }
  function refreshDeliveries(){
    for(const row of document.querySelectorAll('[data-mio-pending]'))row.mioRefreshDelivery();
  }
  function replaceDelivery(existing,next){
    if(existing.dataset.mioDelivery===next.dataset.mioDelivery){
      const before=existing.querySelector('.mio-delivery-head[data-manual]');
      const after=next.querySelector('.mio-delivery-head');
      if(before&&after&&!next.classList.contains('search-focused-message')){
        after.dataset.manual='';
        after.ariaExpanded=before.ariaExpanded;
      }
    }
    return next;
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
  return {visible,reply,mailNotice,files,fileList,reference,teamRequest,delivery,codexDelivery,refreshDeliveries,replaceDelivery};
})();
