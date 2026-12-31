// Read the addressed conversation, independent of the mounted pane or draft.
// The history APIs return oldest first within each page, newest page first.
window.MioThreadText=(()=>{
  const labels={claude:'Claude',agy:'Antigravity',codex:'Codex'};
  const limit=10000;
  const chat=params=>MioBoard.api('chat',params);
  const missing=()=>Error('原对话已变化，请重新打开要使用的消息。');
  function time(at){
    if(!at)return '';
    const d=new Date(at);
    if(!Number.isFinite(+d))return '';
    const two=x=>String(x).padStart(2,'0');
    return d.getFullYear()+'-'+two(d.getMonth()+1)+'-'+two(d.getDate())+' '+two(d.getHours())+':'+two(d.getMinutes());
  }

  async function history(item,through,notes){
    const pages=[];
    const {id,provider,thread,profileId,cwd,source}=item;
    let older,origin,title=item.title;
    if(item.kind==='chat'){
      let before=through>0?through+1:undefined;
      for(;;){
        const part=await chat({op:'details',id,before});
        if(part.item.id!==id||part.item.provider!==provider)throw missing();
        if(!pages.length){
          title=part.item.title;
          if(part.notice)notes.add(part.notice);
          older=part.before;
        }
        if(through<0)break;
        pages.push(part.messages);
        if(!part.more)break;
        const next=part.messages[0]?.seq;
        if(!next||next>=before)throw missing();
        before=next;
      }
      origin={id};
    }else{
      // Negative sequence numbers match earlier() in conversation-view.js.
      // The first six native messages have positive, view-local numbers.
      if(!thread||item.host!=='mac')throw missing();
      const params=new URLSearchParams({host:'mac',provider,id:thread});
      if(profileId)params.set('profileId',profileId);
      const part=item.messages?item:await MioBoard.api('detail?'+params);
      if((part.thread||part.id)!==thread||part.provider!==provider||part.profileId!==profileId||part.cwd!==cwd||part.source!==source||
          through!=null&&item.updatedAt&&item.updatedAt!==part.updatedAt)throw missing();
      if(part.notice)notes.add(part.notice);
      if(part.active)notes.add('原对话仍在进行，仅包含当前可读取的记录。');
      pages.push(part.messages.map((m,i)=>({...m,seq:i+1})));
      older=part.before;
      origin={provider,thread,profileId,cwd,source};
    }
    let first=0;
    while(older!=null){
      let page;
      try{page=await chat({op:'older',...origin,before:older})}
      catch{
        notes.add('未能读取更早的原对话，内容不完整。');
        break;
      }
      if(page.notice)notes.add(page.notice);
      if(page.before!=null&&page.before>=older)throw missing();
      first-=page.messages.length;
      pages.push(page.messages.map((m,i)=>({...m,seq:first+i})));
      older=page.before;
    }
    const messages=pages.reverse().flat();
    if(through!=null){
      const index=messages.findIndex(m=>m.seq===through);
      if(index<0)throw missing();
      const last=messages[index];
      if(last.role==='assistant'&&last.state&&last.state!=='done')throw Error('请选择已完成的答复。');
      messages.length=index+1;
    }
    return {title,messages};
  }

  async function codex(item,through,notes){
    const session=item.session||item;
    const hostId=session.hostId||item.host;
    const sessionId=session.sessionId||item.thread;
    if(!hostId||!sessionId)throw missing();
    const url=buildSessionExportUrl({hostId,sessionId},'json',{
      fullTranscript:true,includeThinking:false,includeFiles:false,includeImages:false,includeAllFiles:false
    });
    const data=await fetchJson(url,{timeoutMs:95000});
    const actual=data.session;
    if(actual?.hostId!==hostId||![actual.sessionId,actual.bridgeSessionId,actual.nativeThreadId].includes(sessionId))throw missing();
    if(data.remoteDetail&&(!data.remoteDetail.loaded||!data.remoteDetail.fullTranscript))
      notes.add('远端未提供完整记录，仅包含当前可读取的内容。');
    // Never widen an individual handoff to the whole conversation. Older
    // exports may have only the same turn key that the transcript uses.
    let target;
    if(through!=null){
      const rows=data.transcript.filter(row=>['agent','assistant'].includes(row.speaker)&&typeof row.text==='string'&&
        (through.assistantMessageId?row.assistantMessageId===through.assistantMessageId:transcriptViewportKey(row)===through.viewportKey));
      if(rows.length!==1||!through.text||cleanTranscriptTextForDisplay(rows[0].text,rows[0].speaker)!==through.text)throw missing();
      target=rows[0];
    }
    const runtime=data.runtime||actual.runtime||{};
    const active=runtimeIsActive(runtime);
    if(active)notes.add('未包含正在进行的回复。');
    const messages=[];
    for(const row of data.transcript){
      if(!['user','agent','assistant'].includes(row.speaker)||typeof row.text!=='string')continue;
      if(row.deliveryStatus==='pending'||row.finalized===false){
        if(row===target)throw missing();
        notes.add('已略过未完成的轮次。');
        continue;
      }
      if(active&&(row.turnId&&row.turnId===runtime.activeTurnId||
          row.clientRequestId&&row.clientRequestId===runtime.clientRequestId)){
        if(row===target)throw missing();
        continue;
      }
      const text=cleanTranscriptTextForDisplay(row.text,row.speaker);
      const user=row.speaker==='user';
      messages.push({role:user?'user':'assistant',text,at:row.timestamp,
        ...(user&&MioMessage.teamRequest(row.clientRequestId))});
      if(row===target)break;
    }
    return {title:actual.title||item.title,messages};
  }

  function clean(raw,role){
    if(typeof raw!=='string')return '';
    let text=MioMessage.visible(raw,role)
      .replace(/<(system-reminder|task-notification|teammate-message|thinking|tool_use|tool_result|metadata|environment_context|permissions_instructions)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi,'')
      .replace(/data:[\w.+-]+\/[\w.+-]+;base64,[\w+/=]+/gi,'[已略去附件]')
      .replace(/^附件 [^\n]+\n\/[^\n]*\/\.codex-remote-files\/uploads\/[^\n]+$/gm,'[附件]')
      .replace(/(?:\/[^\s"<>]*?)?\/\.codex-remote-files\/uploads\/[^\s"<>]+/g,'[附件]')
      // Keep in sync with team.cjs (Relay internal/redact, shared/LICENSE.relay).
      .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,'[已隐藏]')
      .replace(/\b(?:Mio\s+[A-Za-z0-9_-]{43}(?![\w-])|Basic\s+[a-z0-9+\/=]{8,})/gi,'[已隐藏]')
      .replace(/\b(?:Cookie|Set-Cookie)\s*:[^\n\r]+/gi,'[已隐藏]')
      .replace(/\b(?:sk-|dual-api-|dual-local-|github_pat_|gh[pousr]_|glpat-|xox[abprs]-|AIza|Bearer\s+)[a-z0-9_.+\/=-]{8,}/gi,'[已隐藏]')
      .replace(/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\beyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,}/g,'[已隐藏]')
      .replace(/(:\/\/[^/\s:@]+:)[^/\s@]{3,}@/g,'$1[已隐藏]@')
      .replace(/(\b[\w.-]*(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)[\w.-]*["']?\s*[:=]\s*)(?:"[^"\n]{4,}"|'[^'\n]{4,}'|[^\s"',;]{6,})/gi,'$1[已隐藏]')
      .replace(/\r\n?/g,'\n').trim();
    if(role==='user'){
      if(/^(?:\[Mio [^\]]+\]\s*)?Mio 已自动唤醒当前对话。/.test(text))return '';
      text=MioTalk.taskTitle(text);
    }
    return text;
  }

  function readable(messages,through,notes){
    const rows=[];
    function add(role,raw,at,sender){
      const text=clean(raw,role);
      if(!text)return;
      if(text.includes('…（内容已截断）'))notes.add('原始记录中有被截断的消息。');
      rows.push({role,text,at,sender});
    }
    for(const m of messages){
      if(!['user','assistant'].includes(m.role)||m.wake)continue;
      if(m.role==='assistant'&&m.state&&m.state!=='done'){
        notes.add('已略过未完成的轮次。');
        while(rows.at(-1)?.role==='user')rows.pop();
        continue;
      }
      if(m.files?.length)notes.add('仅含文字，未包含附件。');
      const at=m.sentAt||(m.original||m.native?undefined:m.at);
      if(m.role==='user'){
        const info=m.group&&MioTalk.delivery(m.group,m.no);
        if(info?.wake)continue;
        const delegated=!m.direct&&!info?.direct&&(m.from||info?.from);
        const sender=delegated?(clean(info?.name,'assistant').replace(/\s+/g,' ')||'队友')+' · 委派':null;
        add('user',m.text,at,sender);
        continue;
      }
      // Claude can accept a supplement at a tool boundary or between answers.
      let start=0;
      for(const f of m.followups||[]){
        // Forks keep the accepted additions without their queue state.
        if(f.state&&f.state!=='accepted')continue;
        if(f.files?.length)notes.add('仅含文字，未包含附件。');
        if(f.offset>start){add('assistant',m.text.slice(start,f.offset),at);start=f.offset}
        add('user',f.text,f.at);
      }
      add('assistant',m.text?.slice(start),at);
    }
    if(through==null&&rows.at(-1)?.role==='user'){
      while(rows.at(-1)?.role==='user')rows.pop();
      notes.add('未包含尚无完整答复的末尾消息。');
    }
    return rows;
  }

  function format(title,provider,rows,notes,handoff){
    const header='# '+title+'\n\n';
    const label=row=>row.sender||(row.role==='user'?'用户':labels[provider]);
    const sections=rows.map(row=>'## '+[label(row),time(row.at)].filter(Boolean).join(' · ')+'\n\n'+row.text);
    const render=()=>header+(notes.size?'> '+[...notes].join(' ')+'\n\n':'')+sections.join('\n\n')+'\n';
    if(handoff&&render().length>limit){
      notes.add('交接长度有限，已省略较早的内容。');
      const room=limit-header.length-[...notes].join(' ').length-5;
      let start=sections.length,used=0;
      for(let i=start-1;i>=0;i--){
        used+=sections[i].length+(used?2:0);
        if(used>room)break;
        if(rows[i].role==='user'||i===0)start=i;
      }
      if(start===sections.length){
        // A single long turn: retain the question and the end of its answer.
        const tail=rows.at(-1),question=tail.role==='assistant'?rows.findLast(r=>r.role==='user'):null;
        const prefix=question?'## '+label(question)+'\n\n'+question.text.slice(0,1800).replace(/[\uD800-\uDBFF]$/,'')+(question.text.length>1800?'…':'')+'\n\n':'';
        const heading=prefix+'## '+label(tail)+'\n\n';
        const excerpt=tail.text.slice(-(room-heading.length-1)).replace(/^[\uDC00-\uDFFF]/,'');
        sections.splice(0,sections.length,heading+(excerpt.length<tail.text.length?'…':'')+excerpt);
      }else sections.splice(0,start);
    }
    return {text:render(),notice:[...notes].join(' ')};
  }

  async function prepare(item,handoff,through){
    const provider=item.provider||(item.session?.sessionId||item.sessionId?'codex':null);
    if(!Object.hasOwn(labels,provider))throw missing();
    const notes=new Set();
    const hostSession=provider==='codex'&&!item.nativeOnly;
    if(through!=null&&!hostSession&&!Number.isSafeInteger(through))throw missing();
    const data=hostSession?await codex(item,through,notes):await history(item,through,notes);
    const rows=readable(data.messages,through,notes);
    if(!rows.length)throw Error([...notes,'这段对话还没有可读取的完整正文。'].join(' '));
    const title=clean(data.title||item.title,'user').replace(/\s+/g,' ').trim()||labels[provider]+' 对话';
    const name=makeSafeAttachmentName(Array.from(title).slice(0,48).join(''));
    const filename=labels[provider]+' - '+name+' - '+time(Date.now()).replace(':','.')+'.md';
    return {title,filename,count:rows.length,...format(title,provider,rows,notes,handoff)};
  }
  return async function threadText(item,action='handoff',{through}={}){
    if(!['copy','export','handoff','share'].includes(action))throw Error('这段对话不能这样操作');
    const ready=prepare(item,action==='handoff',through);
    if(action==='copy'&&navigator.clipboard?.write&&window.ClipboardItem){
      // WebKit requires the clipboard write to begin inside the click gesture.
      const plain=ready.then(({text})=>new Blob([text],{type:'text/plain'}));
      await Promise.all([ready,navigator.clipboard.write([new ClipboardItem({'text/plain':plain})])]);
    }else if(action==='copy')await copyTextToClipboard((await ready).text);
    const result=await ready;
    if(action==='export'){
      const link=document.createElement('a');
      link.download=result.filename;
      link.href=URL.createObjectURL(new Blob([result.text],{type:'text/markdown;charset=utf-8'}));
      document.body.append(link);
      link.click();link.remove();
      setTimeout(()=>URL.revokeObjectURL(link.href),60000);
    }
    return result;
  };
})();
