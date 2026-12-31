// How a turn's work reads, whichever assistant did it. The top half draws one
// thing at a time: the stages before the first word, a thought, the plan, a
// step. MioWork.list keeps the work of one turn: which steps share a line,
// what is folded, and what the reader opened. A caller owns only its rows.
window.MioWork=(()=>{
  const label=(zh,en)=>typeof currentLocale==='function'&&currentLocale()==='en'?en:zh;
  function node(tag,className,text){
    const el=document.createElement(tag);
    if(className)el.className=className;
    if(text!==undefined)el.textContent=text;
    return el;
  }
  const setText=(el,text)=>{if(el.textContent!==text)el.textContent=text};

  // Summaries arrive as short paragraphs under bold headings. Nothing else of
  // Markdown is drawn, so a half-written block never changes its shape.
  const heading=/^(?:#{1,6}\s+(.+?)|\*\*([^*\n]+)\*\*:?)$/;
  function inline(el,text){
    for(const part of text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/)){
      if(!part)continue;
      if(/^`[^`]+`$/.test(part))el.append(node('code','',part.slice(1,-1)));
      else if(/^\*\*[^*]+\*\*$/.test(part))el.append(node('strong','',part.slice(2,-2)));
      else el.append(part);
    }
  }
  function thought(el,source){
    if(el.source===source)return;
    el.source=source;
    // A translation belongs to the words it was made from.
    el.mioTranslation?.mioForget();
    const text=MioRedact.secrets(source).trim(),blocks=[];
    for(const block of text.split(/\n\s*\n/)){
      const lines=block.split('\n'),title=heading.exec(lines[0].trim());
      if(title){blocks.push(node('strong','mi-thought-title',title[1]||title[2]));lines.shift()}
      if(!lines.join('').trim())continue;
      const words=node('p');
      inline(words,lines.join('\n').trim());blocks.push(words);
    }
    el.replaceChildren(...blocks);
  }
  // One line of it: what it is about, then how it begins.
  function opening(source){
    return MioRedact.secrets(source.trimStart().slice(0,240)).replace(/\*\*|`|^#+\s*/gm,'').trim().replace(/\s*\n\s*/g,' · ');
  }

  // The label already names the file or the program. Beside the full path or
  // command only the verb is left to say.
  function verb(label,about){
    if(!about)return label;
    const words=about.trim().split(/\s+/),first=words[0].split('/').pop(),file=about.split('/').pop();
    for(const end of [' · '+first,' '+first,' '+file,' '+words.at(-1)])if(label.endsWith(end))return label.slice(0,-end.length);
    return label;
  }
  // Older records still carry an exit code. The state of the step already says it.
  const result=row=>(row.detail||'').trim().replace(/^退出码 -?\d+(?: · )?/,'');
  const wide=about=>about.length>56||about.includes('\n');
  function step(row,state){
    const {about='',output=''}=row;
    const detail=result(row);
    const brief=detail.length<=60&&!detail.includes('\n');
    return {name:verb(row.words,about),about:about.split('\n',1)[0],peek:brief&&state!=='failed'?detail:'',detail,
      more:!!output||wide(about)||!!detail&&(!brief||state==='failed')};
  }
  // Built only when somebody opens the step.
  function body(el,row){
    const {about='',output='',cut=0,action}=row,detail=result(row);
    const key=JSON.stringify([about,output,cut,detail]);
    if(el.bodyKey===key)return;
    el.bodyKey=key;
    const parts=[];
    if(wide(about)){
      const command=node('pre','mi-step-command',about);
      parts.push(command);
      if(action==='execute')MioCode.code(command,'sh');
    }
    if(output){
      const box=node('pre','mi-step-output');
      const note=cut?(action==='search'?'后面':'前面')+'还有 '+cut+' 行，可在原会话查看':'';
      if(note&&action!=='search')box.append(node('small','',note+'\n'));
      box.append(output);
      if(note&&action==='search')box.append(node('small','','\n'+note));
      parts.push(box);
    }
    if(detail)parts.push(node('p','mi-step-note',detail));
    el.replaceChildren(...parts);
  }

  // A plan is one line with the step in hand. The whole list opens below it.
  const planned={completed:()=>label('已完成','Done'),in_progress:()=>label('进行中','In progress'),pending:()=>label('未开始','To do')};
  function plan(el,entries,title,live){
    const key=JSON.stringify([title,entries,live]);
    if(el.planKey===key)return;
    el.planKey=key;el.hidden=!entries.length;
    let head=el.firstElementChild,list=el.lastElementChild;
    if(!head){
      head=node('button','mi-plan-head');head.type='button';list=node('ol');
      const show=open=>{el.dataset.open=String(open);head.ariaExpanded=String(open)};
      head.onclick=()=>show(el.dataset.open!=='true');
      show(false);el.append(head,list);
    }
    const done=entries.filter(e=>e.status==='completed').length;
    const now=entries.find(e=>e.status==='in_progress')||live&&entries.find(e=>e.status!=='completed');
    const track=node('span','mi-plan-track');
    track.ariaHidden='true';
    track.append(...entries.slice(0,24).map(({status})=>{const mark=node('i');mark.dataset.status=status;return mark}));
    head.replaceChildren(DualIcon('list-checks',15),node('span','mi-plan-title',title||label('计划','Plan')),track,
      node('small','',done+'/'+entries.length),
      node('span','mi-plan-now',done===entries.length?label('全部完成','All done'):now?now.content:''),DualIcon('chevron-right',13));
    list.replaceChildren(...entries.map(({content,status})=>{
      const line=node('li'),mark=node('span','mi-plan-mark');
      line.dataset.status=status;
      mark.role='img';mark.ariaLabel=mark.title=(planned[status]||planned.pending)();
      if(status==='completed')mark.append(DualIcon('check',13));
      line.append(mark,node('span','',content));
      return line;
    }));
  }

  // Before the first word there is nothing to read, so say how far it got.
  // Each stage is reported by the relay. None of them is a guess at progress.
  function stages(el,{phase,agent,model,waited}){
    const at=phase.kind==='starting'?phase.stage??0:2;
    const steps=[at===0&&phase.text||'启动 '+agent,at===1&&phase.text||'连接模型',
      phase.kind==='retry'?phase.text:'等待首个回复'];
    const note=at<2||!waited?'':'可以先去别的对话，这里会继续';
    const key=JSON.stringify([at,steps,model,note]);
    if(el.stageKey===key)return;
    el.stageKey=key;
    const list=node('ol');
    list.append(...steps.map((text,i)=>{
      const line=node('li'),mark=node('span','mi-stage-mark');
      line.dataset.state=i<at?'done':i===at?'now':'next';
      if(i<at)mark.append(DualIcon('check',12));
      line.append(mark,node('span','',text));
      if(i===1&&model&&at>0)line.append(node('small','',model));
      if(i===at)line.ariaCurrent='step';
      return line;
    }));
    el.replaceChildren(list,...note?[node('p','',note)]:[]);
  }
  // Keep the end in view while words arrive. Fade the top once some have left.
  function follow(el){
    const past=el.scrollHeight>el.clientHeight+2;
    if(past)el.scrollTop=el.scrollHeight;
    el.toggleAttribute('data-past',past);
  }

  // What a step did, its mark, and how a summary counts it.
  const kinds={read:['读取','file-text','Read'],edit:['编辑','pencil-line','Edit'],execute:['命令','square-terminal','Command'],
    search:['查找','search','Search'],fetch:['网页','globe','Web'],agent:['子任务','users','Agent'],team:['协作','users','Team'],
    input:['提问','message-square','Question'],image:['图片','eye','Image'],tool:['工具','blocks','Tool'],context:['整理上下文','history','Compaction']};
  const icon=action=>kinds[action]?.[1];

  // Lines, before anything is drawn. The same step several times in a row is
  // one line with a count, and files read one after another are one line with
  // their names. Words said on the way come before the step they led to.
  const blank=row=>!/\S/.test(row.words)&&!row.omitted&&!(row.elapsed>=1000);
  const settled=row=>!row.status||row.status==='completed';
  function joins(first,row){
    // Two helpers without a name of their own are still two helpers.
    if(!first||row.said||row.rows||first.rows||!settled(first)||!settled(row)||!row.words)return false;
    if(row.action==='read'&&first.action==='read'&&row.about&&first.about)return true;
    return !row.output&&!first.output&&!row.detail&&!first.detail&&!row.body&&!first.body&&
      first.words===row.words&&first.about===row.about;
  }
  function fold(rows){
    const lines=[];let run=[];
    function close(){
      const [row]=run;
      if(!row)return;
      const files=run.some(r=>r.about!==row.about||r.words!==row.words||r.detail!==row.detail||r.body);
      if(files&&run.length>1)lines.push({row,group:run});
      else lines.push({row,times:run.length});
      run=[];
    }
    for(const row of rows){
      if(row.kind==='plan')continue;
      if(row.said){close();lines.push({said:row.said})}
      if(row.kind==='tool'){
        if(!joins(run[0],row))close();
        run.push(row);
      }else if(row.kind==='said'){close();lines.push({said:row})}
      else if(!blank(row)){close();lines.push({row})}
    }
    close();
    return lines;
  }

  // The work of one turn. While it runs, the latest few steps and the latest
  // thought show. Afterwards short work stays where it is and long work folds.
  // A row is {kind:'tool'|'thought'|'plan'|'said', words, action, about, status,
  // detail, output, cut, elapsed, at, omitted}. Change one, then set row.stale.
  //   preference  where the reader's own choice is remembered
  //   hold        called before the reader opens something
  //   timed       whether a thought's time was spent thinking
  const few=7,newest=5;
  function list({preference,hold=()=>{},now=Date.now,timed=true,made}){
    const detail=node('details','mi-activity mi-work'),summary=node('summary');
    const bar=node('div','mi-plan'),steps=node('div','mi-activity-steps');
    const earlier=node('button','mi-earlier'),read=node('button','mi-thoughts');
    const omitted=node('p','mi-activity-omitted',label('部分思考或操作已省略。','Some thoughts or steps were left out.'));
    earlier.type=read.type='button';
    bar.hidden=earlier.hidden=omitted.hidden=true;
    steps.append(earlier,omitted);
    detail.append(summary,bar,steps);
    const choice=sessionStorage.getItem(preference);
    // Facts the caller reports with each draw.
    const v={detail,rows:[],entries:[],live:false,lost:false,asked:false,thinking:false,ordered:true,
      thoughtMs:0,thoughtTokens:0,count:undefined,omitted:false,lead:[],notes:[],trail:[],people:null};
    let manual=choice!==null,reading=false,searching=false,wasReading=false,before=false,current=null,writing=null,thoughtsOnly=false,automatic=false;
    if(manual)detail.open=choice==='open';

    function show(open){
      manual=true;reading=false;detail.open=open;
      sessionStorage.setItem(preference,open?'open':'closed');
      draw();
    }
    // Reading shows every thought of the turn in full, in one bounded list.
    // Leaving it puts the steps back the way they were.
    function readThoughts(){
      const on=!reading;
      hold();
      if(!on&&manual&&thoughtsOnly)return show(false);
      reading=on;
      if(on){before=detail.open;detail.open=true}
      else if(manual)detail.open=before;
      draw();
    }
    detail.mioOpen=show;
    // While someone searches, what was said earlier is there to be found,
    // whether the work is folded or only shows its latest steps.
    detail.mioWords=(on=true)=>{
      if(searching!==on){searching=on;if(detail.open)draw()}
      if(!on||detail.open)return;
      seat(steps,fold(v.rows).filter(line=>line.said),omitted);
    };
    earlier.onclick=()=>{hold();show(true)};
    read.onclick=e=>{e.preventDefault();e.stopPropagation();readThoughts()};
    summary.onclick=e=>{
      e.preventDefault();
      if(detail.classList.contains('mi-work-flat'))return;
      if(thoughtsOnly)return readThoughts();
      hold();show(reading||!detail.open);
    };

    // A step is one line. It opens only when there is more to read, and what
    // is folded away is not built until then.
    function dress(row,group){
      const thought=row.kind==='thought';
      const el=node('details','mi-step'+(thought?' mi-step-thought':group?' mi-step-group':'')),head=node('summary');
      const at={el,head,mark:node('span','mi-step-mark'),name:node('span','mi-step-name'),count:node('small','mi-step-count'),
        about:node('code','mi-step-about'),peek:node('span','mi-step-peek'),meta:node('small','mi-step-meta'),text:node('div','mi-step-text')};
      head.append(at.mark,at.name,at.count,at.about,at.peek,at.meta,DualIcon('chevron-right',13));
      el.append(head);
      if(group){
        at.mark.append(DualIcon(icon('read'),15));
        head.onclick=e=>{e.preventDefault();hold();row.unfolded=!row.unfolded;draw()};
        return at;
      }
      if(thought)at.mark.append(DualIcon('lightbulb',15));
      el.append(at.text);
      el.ontoggle=()=>{if(el.open){fill(row);offer(row)}};
      head.onclick=e=>{
        if(row.more){row.touched=true;hold()}else e.preventDefault();
      };
      return at;
    }
    function fill(row){
      const {text}=row.view;
      if(row.kind==='thought')thought(text,row.words);
      else if(row.rows)seat(text,fold(row.rows));
      else if(row.body)row.body(text);
      else body(text,row);
    }
    function offer(row){
      if(row.kind==='thought'&&row.view.el.open&&(row.elapsed!==undefined||!v.live))DualActivity.translateSummary(row.view.text);
    }
    function disclose(row,more){
      const {el,head}=row.view;
      if(row.more===more)return;
      row.more=more;
      el.classList.toggle('mi-step-more',more);
      head.tabIndex=more?0:-1;
      if(!more)el.open=false;
    }
    // A turn that ended without hearing back must not look finished.
    const stateOf=row=>row.status==='running'&&!v.live?'unknown':row.status||'';
    function paint(row,times=1){
      const fresh=!row.view,at=row.view??=dress(row);
      if(row.kind==='thought'){
        const words=/\S/.test(row.words);
        setText(at.name,v.live&&row.elapsed===undefined?label('正在思考','Thinking'):label('思考','Thought'));
        setText(at.meta,[timed&&row.elapsed>=1000&&DualActivity.elapsed(row.elapsed),row.omitted&&label('后文已省略','Shortened')].filter(Boolean).join(' · '));
        setText(at.peek,gist(row));
        at.head.title=label('展开这段思考','Open this thought');
        disclose(row,words);
      }else{
        const state=stateOf(row),{name,about,peek,more}=step(row,state);
        if(at.el.dataset.status!==state)at.el.dataset.status=state;
        const sign=row.face?.key||(state==='failed'?'circle-alert':row.icon||icon(row.action)||DualActivity.stepIcon(row.words));
        if(at.sign!==sign){at.sign=sign;at.mark.replaceChildren(row.face?.draw()||DualIcon(sign,15))}
        const took=row.elapsed??(state==='running'&&row.at?now()-row.at:0);
        // While you are asked, it is waiting for you rather than getting on with it.
        const asked=state==='running'&&v.asked;
        const word=row.word||(asked?'':{running:label('进行中','Running'),failed:label('未成功','Failed'),stopped:label('已停止','Stopped'),
          unknown:label('没有返回结果','No result')}[state]);
        setText(at.meta,[word,!asked&&took>=1000&&DualActivity.elapsed(took)].filter(Boolean).join(' · '));
        setText(at.name,name);setText(at.about,about);setText(at.peek,peek);
        setText(at.count,times>1?'×'+times:'');
        at.about.title=row.about?.includes('\n')?'':about;
        disclose(row,!!(row.body||row.rows)||more);
        // Why it failed is never folded away.
        if(state==='failed'&&row.more&&!row.body&&!row.rows&&!row.touched)at.el.open=true;
      }
      if(at.el.open)fill(row);
      offer(row);
      row.stale=false;row.times=times;
      if(fresh)made?.(row,at.el);
      return at.el;
    }
    function groupLine(row,run){
      const at=row.over??=dress(row,true),names=[...new Set(run.map(r=>step(r,'').about))];
      setText(at.name,label('读取','Read'));
      setText(at.count,names.length>1?label(names.length+' 个文件',names.length+' files'):'×'+run.length);
      setText(at.about,row.unfolded?'':names.map(name=>name.split('/').pop()).join('、'));
      at.about.title=names.join('\n');
      at.el.classList.toggle('mi-step-unfolded',!!row.unfolded);
      at.head.ariaExpanded=String(!!row.unfolded);
      return at.el;
    }
    function* elements(lines){
      for(const {row,said,group,times} of lines){
        if(said){yield said.el=said.build(said.el);continue}
        if(group)yield groupLine(row,group);
        if(group&&!row.unfolded)continue;
        for(const each of group||[row]){
          const el=!each.view||each.stale||each.status==='running'||each.times!==(times||1)||each.kind==='thought'&&each.elapsed===undefined?
            paint(each,times):each.view.el;
          el.classList.toggle('mi-step-in',!!group);
          yield el;
        }
      }
    }
    // Rows stay the same elements for as long as they show, so a selection,
    // an open step and its place survive what arrives after them.
    function seat(box,lines,end=null){
      let cursor=box===steps?earlier.nextSibling:box.firstChild;
      for(const el of elements(lines)){
        if(cursor===el){cursor=cursor.nextSibling;continue}
        box.insertBefore(el,cursor);
      }
      while(cursor!==end){const {nextSibling}=cursor;cursor.remove();cursor=nextSibling}
    }
    // The opening stays put once it is long enough, so a long thought is not
    // read again with each piece of it.
    function gist(row){
      if(!row.opening||!row.settled)row.opening=opening(row.words);
      row.settled=row.words.trimStart().length>=240;
      return row.opening;
    }

    function draw(facts){
      Object.assign(v,facts);
      const {rows,entries,live}=v,lines=fold(rows);
      plan(bar,entries,v.title,live);
      const thoughts=rows.filter(row=>row.kind==='thought'&&/\S/.test(row.words));
      current=thoughts.at(-1);
      // Work the reader has opened something in does not fold under them.
      const busy=rows.some(row=>row.touched&&row.view?.el.open||row.unfolded);
      automatic=!manual&&(live||busy&&detail.open||v.ordered&&lines.length+entries.length<=few);
      if(!manual&&!reading&&detail.open!==automatic)detail.open=automatic;
      thoughtsOnly=!!current&&!entries.length&&lines.every(line=>line.row?.kind==='thought');
      // A finished turn with nothing but thoughts inside opens straight to them.
      if(!live&&thoughtsOnly&&manual&&detail.open)reading=true;
      // The newest thought stays in view when newer steps push it out, and so
      // does a step somebody is reading.
      const latest=live&&automatic&&!reading;
      const shown=reading?lines.filter(line=>line.row?.kind==='thought'):!latest?lines:
        lines.filter(({row,said},i)=>i>=lines.length-newest||said&&searching||row&&(row===current||row.unfolded||row.touched&&row.view?.el.open));
      const next=live&&!reading&&v.thinking&&rows.at(-1)===current?current:null;
      if(detail.open)seat(steps,shown,omitted);
      // Follow a thought while it is being written. Then it folds to its opening.
      if(writing!==next){
        const prior=writing;
        writing=next;
        if(prior?.view){
          if(!prior.touched&&!reading)prior.view.el.open=false;
          prior.view.el.classList.remove('mi-step-writing');prior.view.text.removeAttribute('data-past');
        }
      }
      // It may have begun while the work was folded, and is only drawn now.
      if(next?.view&&!next.view.el.classList.contains('mi-step-writing')){
        if(!next.touched)next.view.el.open=true;
        next.view.el.classList.add('mi-step-writing');
      }
      if(writing?.view?.el.open&&!writing.touched){
        const {text}=writing.view,row=writing;
        fill(row);
        requestAnimationFrame(()=>{if(writing===row)follow(text)});
      }
      if(v.current!==current){
        v.current?.view?.el.classList.remove('mi-step-current');
        v.current=current;
      }
      current?.view?.el.classList.add('mi-step-current');
      if(reading||wasReading)for(const row of thoughts)if(row.view){
        const {el}=row.view;
        if(reading){row.was??=el.open;el.open=true}
        else{el.open=!!row.was||row===writing&&!row.touched;row.was=undefined}
        offer(row);
      }
      wasReading=reading;
      detail.classList.toggle('mi-work-reading',reading);
      detail.classList.toggle('mi-activity-auto',latest);
      omitted.hidden=!v.omitted||reading;
      const folded=latest?lines.length-shown.length:0;
      earlier.hidden=folded<1;
      if(folded>0)setText(earlier,label('前面还有 '+folded+' 步',folded+' earlier'));
      head(lines,thoughts);
    }
    function head(lines,thoughts){
      const {rows,entries,live}=v,parts=[...v.lead];
      const tools=rows.filter(row=>row.kind==='tool'&&!row.rows),counts=new Map(),total=v.count??tools.length;
      for(const {action} of tools)counts.set(action,(counts.get(action)||0)+1);
      const named=tools.length===total&&counts.size<4&&[...counts.keys()].every(action=>kinds[action]);
      if(v.people?.length)parts.push(['users',label(v.people.length+' 个智能体',v.people.length+(v.people.length===1?' agent':' agents'))]);
      if(total)parts.push(['blocks',named?[...counts].map(([action,n])=>label(kinds[action][0]+' '+n+' 次',kinds[action][2]+' '+n)).join(' · '):
        label(total+' 项操作',total+(total===1?' action':' actions'))]);
      if(v.thoughtMs||v.thoughtTokens||current){
        const title=label('思考','Thought')+(timed&&v.thoughtMs>=1000?' '+DualActivity.elapsed(v.thoughtMs):'');
        if(current){
          // Folded work still says something. Open, each thought has its own
          // line below, and only several of them are worth reading in one go.
          setText(read,reading?label('收起思考','Close thoughts'):detail.open?label('连读 '+thoughts.length+' 段思考','Read all '+thoughts.length+' thoughts'):title+' · '+gist(current));
          read.title=reading?'':label('展开本轮全部思考','Open every thought of this turn');
          read.ariaExpanded=String(reading);
          if(reading||!detail.open||thoughts.length>1)parts.push(['lightbulb',read]);
        }else parts.push(['lightbulb',title]);
      }
      if(entries.length&&!detail.open)parts.push(['list-checks',label('计划 ','Plan ')+entries.filter(e=>e.status==='completed').length+'/'+entries.length]);
      parts.push(...v.notes);
      if(v.omitted)parts.push(['',label('部分已省略','Some left out')]);
      const failed=tools.filter(row=>row.status==='failed').length;
      if(failed)parts.push(['circle-alert',label(failed+' 项未成功',failed+' failed')]);
      parts.push(...v.trail);
      // A step the turn recovered from is a detail, not an alarm.
      detail.classList.toggle('mi-work-failed',!live&&v.lost&&!!(failed||v.trail.length));
      detail.classList.toggle('mi-work-flat',!lines.length&&!entries.length);
      detail.hidden=!lines.length&&!parts.length;
      if(!parts.length)parts.push(['',label('工作过程','Activity')]);
      if(!detail.hidden)DualActivity.summary(detail,{parts,agents:v.people});
    }
    // Once a second: how long a step has been running.
    function tick(){
      if(detail.open)for(const row of v.rows)if(row.status==='running'&&row.view?.el.isConnected)paint(row,row.times);
    }
    // For the line above the composer, wherever the reader is.
    function running(){
      const row=v.rows.findLast(row=>row.kind==='tool'&&row.status==='running');
      if(!row)return;
      const {name,about}=step(row,'running');
      return about?{name,about,action:row.action}:undefined;
    }
    return Object.assign(v,{draw,tick,running,opening:()=>v.current?gist(v.current):'',reading:()=>reading});
  }
  return {follow,thought,opening,step,body,plan,stages,setText,kinds,icon,fold,list};
})();
