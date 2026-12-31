'use strict';
// How a turn's work reads. Claude Code, Antigravity and Codex share one list.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');
const studio=path.resolve(__dirname,'../../studio');

// Just enough of a page: a tree of elements, classes and text.
class Node {
  constructor(tag,text=''){this.tag=tag;this.nodeType=tag?1:3;this.data=text;this.childNodes=[];this.dataset={};this.style={};this.on={};this.hidden=false;this.shut=true;this.names=new Set()}
  get open(){return !this.shut}
  set open(on){if(on===this.open)return;this.shut=!on;this.ontoggle?.()}
  get children(){return this.childNodes.filter(x=>x.nodeType===1)}
  get firstChild(){return this.childNodes[0]||null}
  get firstElementChild(){return this.children[0]||null}
  get lastElementChild(){return this.children.at(-1)||null}
  get nextSibling(){return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this)+1]||null}
  get isConnected(){return true}
  get className(){return [...this.names].join(' ')}
  set className(value){this.names=new Set(value.split(' ').filter(Boolean))}
  get classList(){const {names}=this;return {add:(...x)=>x.forEach(n=>names.add(n)),remove:(...x)=>x.forEach(n=>names.delete(n)),
    contains:n=>names.has(n),toggle(n,on=!names.has(n)){on?names.add(n):names.delete(n);return on}}}
  get textContent(){return this.nodeType===3?this.data:this.childNodes.map(x=>x.textContent).join('')}
  set textContent(value){this.replaceChildren(String(value))}
  insertBefore(el,at){
    el=typeof el==='string'?new Node('',el):el;
    el.remove();const i=at?this.childNodes.indexOf(at):this.childNodes.length;
    assert.ok(i>=0,'insertBefore 的位置不在这个元素里');
    this.childNodes.splice(i,0,el);el.parentNode=this;return el;
  }
  append(...all){for(const el of all)this.insertBefore(el,null)}
  replaceChildren(...all){for(const el of [...this.childNodes])el.remove();this.append(...all)}
  remove(){const kids=this.parentNode?.childNodes;if(kids)kids.splice(kids.indexOf(this),1);this.parentNode=null}
  contains(el){return el===this||this.childNodes.some(x=>x.contains(el))}
  setAttribute(){} removeAttribute(){} toggleAttribute(){} addEventListener(type,fn){this.on[type]=fn}
  querySelector(){return null}
  querySelectorAll(){return []}
}
function page(extra={}){
  const store=new Map();
  const box={document:{createElement:tag=>new Node(tag),documentElement:new Node('html')},DualIcon:name=>{const el=new Node('svg');el.icon=name;return el},
    sessionStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>store.set(k,v)},requestAnimationFrame(){},currentLocale:()=>'zh-CN',
    MioPeople:{portrait:({name})=>{const el=new Node('span');el.portrait=name;return el}},...extra};
  box.window=box;
  vm.createContext(box);
  for(const file of ['redact.js','work-view.js','activity.js'])vm.runInContext(fs.readFileSync(path.join(studio,file),'utf8'),box,{filename:file});
  return Object.assign(box,{store});
}
const find=(el,name)=>el.names.has(name)?el:el.children.map(x=>find(x,name)).find(Boolean);
const said=(el,name)=>find(el,name)?.textContent||'';
const lines=view=>view.detail.children[2].children.filter(el=>!el.hidden&&!el.names.has('mi-earlier'))
  .map(el=>el.names.has('mi-step')?[said(el,'mi-step-name'),said(el,'mi-step-count'),said(el,'mi-step-about')].filter(Boolean).join(' '):el.textContent);
const summary=view=>view.detail.firstElementChild.textContent;
const tool=(words,about='',more={})=>({kind:'tool',words,about,action:'execute',status:'completed',elapsed:0,...more});
const readOf=file=>tool('读取文件 '+file.split('/').pop(),file,{action:'read'});
const thought=(words,elapsed=2000)=>({kind:'thought',words,elapsed});
const list=(box,facts,options)=>{
  const view=box.MioWork.list({preference:'p',...options});
  view.draw(facts);
  return view;
};

test('同一步连着做几次算一行，连续读的文件算一行，中间说过话就分开',()=>{
  const {MioWork}=page(),shape=rows=>Array.from(MioWork.fold(rows),l=>l.said?'话':l.group?l.group.length+'个文件':l.row.kind==='thought'?'想':'×'+l.times);
  assert.deepEqual(shape([tool('运行 make','make'),tool('运行 make','make')]),['×2']);
  assert.deepEqual(shape([readOf('a.js'),readOf('b.js'),readOf('c.js')]),['3个文件']);
  assert.deepEqual(shape([readOf('a.js'),{...readOf('b.js'),said:{}},readOf('c.js')]),['×1','话','2个文件']);
  assert.deepEqual(shape([readOf('a.js'),thought('先看看'),readOf('b.js')]),['×1','想','×1']);
  // Nothing was written in it, so it separates nothing.
  assert.deepEqual(shape([readOf('a.js'),thought('',0),readOf('b.js')]),['2个文件']);
  // A failure, and a step with output of its own, always stand alone.
  assert.deepEqual(shape([readOf('a.js'),{...readOf('b.js'),status:'failed'},readOf('c.js')]),['×1','×1','×1']);
  assert.deepEqual(shape([tool('运行 make','make',{output:'1'}),tool('运行 make','make',{output:'2'})]),['×1','×1']);
});

test('运行中只留最近几步，最新的思考和正在看的那一步不会被挤走',()=>{
  const box=page(),rows=[thought('先想清楚要改哪里'),...Array.from({length:9},(_,i)=>tool('运行 step'+i,'step'+i+' --go',{output:'x'}))];
  const view=list(box,{rows,live:true});
  assert.deepEqual(lines(view),['思考','运行 step4 --go','运行 step5 --go','运行 step6 --go','运行 step7 --go','运行 step8 --go']);
  assert.equal(said(view.detail,'mi-earlier'),'前面还有 4 步');
  // Somebody opens the oldest one on show, then three more arrive.
  const open=rows[5];
  open.view.head.onclick({preventDefault(){}});open.view.el.open=true;
  for(const n of [9,10,11])rows.push(tool('运行 step'+n,'step'+n,{output:'x'}));
  view.draw({rows});
  assert.ok(lines(view).some(x=>x.includes('step4')),'正在看的步骤被挤走了');
  assert.equal(lines(view).length,7);
  // Nor does the whole list fold under them when the turn ends.
  view.draw({live:false});
  assert.equal(view.detail.open,true);
  assert.equal(lines(view).length,rows.length);
});

test('结束后短的摊开、长的收起；展开一组文件不会让整段收起来',()=>{
  const box=page(),short=[...['a','b','c','d'].map(x=>readOf(x+'.js')),...Array.from({length:6},(_,i)=>tool('运行 s'+i,'s'+i))];
  const view=list(box,{rows:short});
  assert.equal(view.detail.open,true);
  assert.equal(lines(view)[0],'读取 4 个文件 a.js、b.js、c.js、d.js');
  const group=short[0].over;
  group.head.onclick({preventDefault(){}});
  assert.equal(view.detail.open,true,'展开一组文件时整段工作过程被收起来了');
  assert.deepEqual(lines(view).slice(0,3),['读取 4 个文件','读取文件 a.js','读取文件 b.js']);
  group.head.onclick({preventDefault(){}});
  assert.equal(lines(view).length,7);
  const long=list(page(),{rows:Array.from({length:8},(_,i)=>tool('运行 s'+i,'s'+i))});
  assert.equal(long.detail.open,false);
  assert.equal(long.detail.children[2].children.filter(el=>el.names.has('mi-step')).length,0,'收起的步骤不该先画出来');
  assert.match(summary(long),/命令 8 次/);
});

test('收起的工作过程里说过的话，查找时才放进页面，原有元素不重建',()=>{
  const box=page();let built=0;
  const words={build:el=>{if(!el){built++;el=new Node('div');el.textContent='改这里'}return el}};
  const rows=Array.from({length:9},(_,i)=>tool('运行 s'+i,'s'+i));rows[4].said=words;
  const view=list(box,{rows});
  assert.equal(built,0);
  view.detail.mioWords();
  assert.deepEqual(lines(view),['改这里']);
  const el=words.el;
  view.detail.mioOpen(true);
  assert.equal(lines(view).length,10);assert.equal(words.el,el);assert.equal(built,1);
  assert.equal(box.store.get('p'),'open');
});

test('连读思考时只剩思考，收起后回到原样；没有返回结果的步骤不算完成',()=>{
  const rows=[thought('**先看**\n\n旧代码'),tool('运行 make','make',{status:'running',elapsed:undefined}),thought('**再改**')];
  const view=list(page(),{rows,live:true}),read=()=>find(view.detail,'mi-thoughts');
  assert.equal(said(rows[1].view.el,'mi-step-meta'),'进行中');
  read().onclick({preventDefault(){},stopPropagation(){}});
  assert.equal(view.reading(),true);
  assert.deepEqual(lines(view),['思考','思考']);
  assert.match(rows[0].view.text.textContent,/先看旧代码/);
  read().onclick({preventDefault(){},stopPropagation(){}});
  assert.equal(lines(view).length,3);
  view.draw({live:false});
  assert.equal(said(rows[1].view.el,'mi-step-meta'),'没有返回结果');
});

// The parts of the upstream page that a Codex turn is drawn with.
const codex=(more={})=>page({THINKING:1,thinkingSegmentStateKey:()=>'k',bindThinkingDisclosure(){},structuredThinkingText:x=>x||'',
  transcriptFileRenderSignature:()=>[],thinkingEntryKey:e=>e.id,thinkingEntryRenderVersion:e=>JSON.stringify(e),MioStream:{activity(){}},
  isThinkingOperationEntry:e=>!['reasoning','plan','commentary'].includes(e.category),
  createThinkingNarrativeEntry:e=>{const el=new Node('div');el.textContent=e.text;return el},patchThinkingHistoryEntry:(_,next)=>next,...more});
const command=(id,cmd,more={})=>({id,kind:'command',category:'command',command:cmd,exitCode:0,durationMs:20,...more});
const reads=(id,file)=>command(id,"/bin/zsh -lc 'cat "+file+"'",{commandActionsText:JSON.stringify([{type:'read',command:'cat '+file,name:file,path:'/w/'+file}])});
const session={cwd:'/w'};

test('Codex 的工作过程和别的助手一样逐步列出，不再套两层',()=>{
  const box=codex();
  const entries=[{id:'r',kind:'reasoning',category:'reasoning',text:'**看结构**',durationMs:3000,status:'completed'},reads('a','a.js'),reads('b','b.js'),
    {id:'c',category:'commentary',kind:'commentary',text:'开始改'},command('d','make test'),command('e','make lint',{exitCode:1}),command('g','rg foo src',{exitCode:1}),command('h','rg foo nowhere',{exitCode:2,stderr:'No such file'})];
  const message=box.DualActivity.render(null,session,{entries,timing:{duration:65000,ended:true}},{},false),view=message.mioWork;
  assert.deepEqual(lines(view),['思考','读取 2 个文件 a.js、b.js','开始改','运行命令 make test','运行命令 make lint','查找内容 rg foo src','查找内容 rg foo nowhere']);
  assert.match(summary(view),/^用时 1 分钟 5 秒/);
  assert.match(summary(view),/读取 2 次 · 命令 4 次/);
  assert.match(summary(view),/2 项未成功/,'没搜到内容不是失败');
  view.detail.mioOpen(true);
  assert.match(view.rows[6].view.el.textContent,/没有匹配/);
  // Drawn again with more, every row is still the same element.
  const before=view.rows.map(row=>row.view?.el);
  entries.push(command('f','ls'));
  box.DualActivity.render(message,session,{entries,timing:{duration:66000,ended:true}},{},false);
  assert.deepEqual(view.rows.slice(0,8).map(row=>row.view?.el),before);
  assert.equal(lines(view).at(-1),'查看目录 ls');
});

test('Codex 步骤里的文件后来才认出来，那一步会重画，别的不动',()=>{
  const known={},box=codex({transcriptFileRenderSignature:(_,e)=>known[e.id]||[]});
  const entries=[command('a','make'),command('b','make test')],turn={entries,timing:{duration:1000,ended:true}};
  const message=box.DualActivity.render(null,session,turn,{},false),{rows}=message.mioWork,before=rows.map(row=>row.version);
  known.b=[{path:'/w/report.pdf',available:true}];
  box.DualActivity.render(message,session,turn,{},false);
  assert.deepEqual(Array.from(rows,(row,i)=>row.version===before[i]),[true,false]);
});

test('Codex 的计划显示进度，实时记录和历史记录都认，说明文字不当成计划',()=>{
  const run=entries=>codex().DualActivity.render(null,session,{entries,live:true,timing:{}},{},false).mioWork;
  const live=run([{id:'p',kind:'plan',category:'plan',text:'[completed] 看代码\n[inProgress] 改样式\n[pending] 验证'},command('a','ls')]);
  assert.deepEqual(Array.from(live.entries,e=>e.content+e.status),['看代码completed','改样式in_progress','验证pending']);
  assert.deepEqual(lines(live),['查看目录 ls']);
  const old=run([{id:'p',kind:'tool',category:'tool',tool:'update_plan',argumentsText:'{"plan":[{"step":"看代码","status":"in_progress"}]}'}]);
  assert.equal(old.entries.length,1);
  const prose=run([{id:'p',kind:'plan',category:'plan',text:'先看代码\n再改'}]);
  assert.equal(prose.entries.length,0);
  assert.equal(lines(prose).length,1);
});

test('一个智能体只占一行，做过的事收在它下面',()=>{
  const agent=(id,kind,status)=>({id,kind:'collaboration',category:'collaboration',agentThreadId:'t1',agentNickname:'Nova',subagentKind:kind,status});
  const box=codex(),view=box.DualActivity.render(null,session,{entries:[agent('1','started'),command('a','ls'),agent('2','','completed')],live:true,timing:{}},{},false).mioWork;
  assert.deepEqual(lines(view),['Nova','查看目录 ls']);
  const row=view.rows[0];
  assert.equal(row.rows.length,2);
  assert.equal(said(row.view.el,'mi-step-meta'),'已完成');
  assert.match(summary(view),/1 个智能体/);
});

test('两个没名字的子助手各占一行，同一文件读不同段落都看得到',()=>{
  const box=page(),{MioWork}=box,agent=id=>({kind:'tool',words:'助手',action:'agent',status:'completed',elapsed:0,id,rows:[tool('回复','x')]});
  const lone=rows=>Array.from(MioWork.fold(rows),l=>l.group?.length||l.times);
  assert.deepEqual(lone([agent('a'),agent('b')]),[1,1]);
  const parts=['1–40 行','41–90 行'].map(detail=>({...readOf('a.js'),detail}));
  assert.deepEqual(lone(parts),[2]);
  const view=list(box,{rows:parts});
  assert.equal(lines(view)[0],'读取 ×2 a.js');
  parts[0].over.head.onclick({preventDefault(){}});
  assert.equal(lines(view).length,3);
});

test('还在运行时，也能找到被新步骤挤走的话，查完恢复原样',()=>{
  const words={build:el=>el||Object.assign(new Node('div'),{textContent:'独有的一句'})};
  const rows=[{...tool('运行 s','s'),said:words},...Array.from({length:7},(_,i)=>tool('运行 t'+i,'t'+i))];
  const view=list(page(),{rows,live:true});
  assert.ok(!lines(view).includes('独有的一句'));
  view.detail.mioWords(true);
  assert.equal(lines(view)[0],'独有的一句');
  view.detail.mioWords(false);
  assert.equal(lines(view).length,5);
});

test('收起时开始的思考，展开后照样跟着写；退出连读，原来打开的那段还开着',()=>{
  const rows=[thought('第一段'),tool('运行 s','s'),{kind:'thought',words:'正在写'}];
  const view=list(page(),{rows:rows.slice(0,2),live:true});
  view.detail.mioOpen(false);
  view.draw({rows,thinking:true});
  view.detail.mioOpen(true);
  assert.equal(rows[2].view.el.open,true);
  rows[0].view.head.onclick({preventDefault(){}});rows[0].view.el.open=true;
  const press=()=>find(view.detail,'mi-thoughts').onclick({preventDefault(){},stopPropagation(){}});
  press();press();
  assert.deepEqual([rows[0].view.el.open,rows[2].view.el.open],[true,true]);
});

test('只有单独一条搜索返回 1 才算没有匹配',()=>{
  const step=cmd=>codex().DualActivity.render(null,session,{entries:[command('a',cmd,{exitCode:1})],timing:{ended:true}},{},false).mioWork.rows[0].detail;
  assert.equal(step('rg -n "a|b" src'),'没有匹配');
  for(const command of ['rg -q foo a\nfalse','rg foo a && false','rg "$(false)" a'])assert.equal(step(command),'',command);
});
