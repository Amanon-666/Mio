'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');

const source=file=>fs.readFileSync(path.join(__dirname,'../../studio',file),'utf8');
function part(file,from,to){
  const text=source(file),start=text.indexOf(from);
  assert.notEqual(start,-1,from);
  const end=text.indexOf(to,start+from.length);
  assert.notEqual(end,-1,to);
  return text.slice(start,end);
}
const run=(text,globals={})=>vm.runInNewContext(text,globals);

test('等待成员领取沿用明细状态',()=>{
  const state=run(part('members.js','    const latest=sections.at(-1);','    ui.hold.hidden')+'\nui.state.textContent',{
    sections:[{batch:{roots:[{row:{state:'submitted',mail:'inbox'},children:[]}]},j:{rows:new Map()}}],
    source:()=>null,busy:[],ui:{state:{}},host:{person:()=>({teamSize:2}),rounds:new Map()},owner:'a',manual:null,shown:null,
    feed:{facts:()=>({status:()=> '等待成员领取'})},MioStatus:{delivery:()=> '等待成员领取'}
  });
  assert.equal(state,'等待成员领取');
});

function fileList(request){
  return run(`
    let rows=Array.from({length:240},(_,i)=>({id:i})), next=240, listRequest, timer, actor, place='all';
    let shown='', pick='', hidden=false, modified=false;
    const ui={panel:{},library:{},input:{value:''},only:{value:'all'},results:{replaceChildren(){}}},uses=new Set();
    const markFilters=()=>{},renderRows=onRender,pooled=()=>false,window={};
    ${part('files.js','  function where()','  function attach(parts)')}
    returnValue={load,filter,size:()=>rows.length,ui};`,{
    request,AbortController,clearTimeout,setTimeout,onRender(){},returnValue:null
  });
}
test('刷新文件列表保住已加载的三页',async()=>{
  const offsets=[];
  const list=fileList(({offset,limit})=>{
    offsets.push(offset);
    return {items:Array.from({length:limit},()=>({})),nextOffset:offset+limit};
  });
  await list.load();
  assert.equal(list.size(),240);
  assert.deepEqual(offsets,[0,160]);
});

test('文件列表分批刷新遇到切换或关闭就作废',async()=>{
  for(const changeFilter of [true,false]){
    let calls=0,reply;
    const list=fileList(({limit})=>++calls===1?{items:Array.from({length:limit},()=>({})),nextOffset:limit}:
      new Promise(resolve=>{reply=resolve}));
    const pending=list.load();
    await Promise.resolve();
    assert.equal(calls,2);
    if(changeFilter){
      list.ui.input.value='另一个筛选';
      list.filter(1);
    }else list.ui.panel.hidden=true;
    reply({items:[],nextOffset:undefined});
    await pending;
    assert.equal(list.size(),240);
  }
});

test('保存文本保留没改过的行尾，文末换行听用户的',()=>{
  const save=run(part('files.js','  function lineEndings(','  async function edit(entry)')+'\nlineEndings');
  assert.equal(save('a\r\nb\nc\r\nd\ne','A\nb\nc\nD\ne'),'A\r\nb\nc\r\nD\ne');
  assert.equal(save('head\r\na\nb\r\ntail\n','head\nnew1\nnew2\nnew3\ntail\n'),'head\r\nnew1\nnew2\r\nnew3\r\ntail\n');
  assert.equal(save('a\r\nb','a\nb\nc\n'),'a\r\nb\r\nc\r\n');
  assert.equal(save('a\rb\nc\r\n','A\nb\nc'),'A\rb\nc');
  const same='a\r\n\r\nb\n\nc\r\n';
  assert.equal(save(same,same.replaceAll('\r\n','\n')),same);
  assert.equal(save('','x\ny'),'x\ny');
});

test('差异读取失败后在同一文件内重试',async()=>{
  const element=()=>({children:[],dataset:{},isConnected:true,get childElementCount(){return this.children.length},
    append(...all){this.children.push(...all)},replaceChildren(...all){this.children=all}});
  const fileRow=run(part('changes.js','  function fileRow(','  function comments(')+'\nfileRow',{
    node:element,DualIcon:element,button:(label,icon,onclick)=>({label,onclick}),labels:{},MioPreview:{kind(){}},note(){}
  });
  let calls=0;
  const row=fileRow({path:'a.txt'},{signal:new AbortController().signal,request(){
    if(++calls===1)throw Error('暂时读不到');
    return {kind:'metadata'};
  }});
  row.open=true;
  await row.ontoggle();
  await row.children[1].children.find(el=>el.label==='重试').onclick();
  assert.equal(calls,2);
});

test('文件往来翻页失败后原按钮可重试',async()=>{
  const detail=run(part('files.js','  async function detail(','  function updateBar(')+'\ndetail',{
    request:()=>Promise.reject(Error('断线')),fail(){}
  });
  const button={disabled:true,isConnected:true};
  await detail({offset:80,item:{ledgerId:'test'},signal:new AbortController().signal},true,button);
  assert.equal(button.disabled,false);
});

test('离开往来卡片时解除已移除答复的观察',()=>{
  const removed={},el={closest:()=>removed};
  const result=run(`
    const history=new Map(),inView=new Set([el]);
    const ends=new Map([['group/reply',el]]);
    let cards=new Map([['group-reply',{el:removed}]]),observer=null,passive=false,earlier={},before=null;
    ${part('timeline.js','  function display()','  function project(')}
    display(); ends.size;`,{el,removed,paint(){},sight:{unobserve(target){assert.equal(target,el)}}});
  assert.equal(result,0);
});

test('异步移除旧成员后保住后来选择的成员',async()=>{
  let done;
  const pick=[];
  const box={
    selected:'first', owner:'owner', context:()=>({id:'owner'}),manual:null,visible:()=>true,
    host:{forget:()=>new Promise(resolve=>{done=resolve})},pick:id=>pick.push(id)
  };
  const forget=run(part('members.js','  async function forget(','  function paintFocus(')+'\nforget',box);
  const pending=forget({id:'first'},'first');
  box.selected='other';
  done();
  await pending;
  assert.deepEqual(pick,[]);
});

test('PDF 翻离后取消文字层，再翻回可重建',async()=>{
  const layers=[];
  const page={style:{setProperty(){}},append(el){this.child=el},replaceChildren(){this.child=null},querySelector(){return this.child}};
  const {textLayer,clearText}=run(part('file-preview.js','    // PDF.js positions glyphs','    const renders = new Map()')+'\n({textLayer,clearText})',{
    node:()=>({}),signal:{},lib:{TextLayer:class {
      constructor(){layers.push(this)}
      render(){return new Promise((_,reject)=>{this.reject=reject})}
      cancel(){this.cancelled=true;this.reject(Error('cancelled'))}
    }}
  });
  const pdfPage={getViewport(){},streamTextContent(){}};
  textLayer(page,pdfPage,{userUnit:1},1);
  clearText(page);
  assert.equal(layers[0].cancelled,true);
  textLayer(page,pdfPage,{userUnit:1},1);
  await Promise.resolve();
  assert.equal(layers.length,2);
  assert.ok(page.child);
});

test('同一阅读行上滚动时不重画关系图或扫描全表',()=>{
  const section={key:'s',batch:{requests:[{}]}};
  const row={at:5,section,getBoundingClientRect:()=>({top:18,bottom:80})};
  const draws=[];
  const list={scrollHeight:50000,clientHeight:100,scrollTop:24000,getBoundingClientRect:()=>({top:0,bottom:100}),querySelectorAll(){throw Error('扫描了全表')}};
  const settle=run(part('members.js','  function settle(','  function paint(){')+'\nsettle',{
    frame:0,sections:[section],ui:{list},visible:()=>true,viewport:new Set([row]),pinned:null,shown:section,moment:5,
    reading:row,drawPending:false,draw:()=>draws.push(1),requestAnimationFrame:fn=>{fn();return 1},
    captureList:()=>({}),visibleRows:()=>[{row,rect:row.getBoundingClientRect()}]
  });
  settle();
  assert.deepEqual(draws,[]);
});

test('网页预览认得随手写的地址，自己的端口和外面的网站不算本机页面',()=>{
  const {MioWeb}=run(fs.readFileSync(path.join(__dirname,'../../studio/web.js'),'utf8')+'\nwindow',{
    window:{},localStorage:{getItem:()=>null},location:{port:'19421'},URL});
  assert.deepEqual(['5173','localhost:5173/a','127.0.0.1:8000','0.0.0.0:3000','example.com/x','https://a.cn','ftp://a','file:///etc/hosts',''].map(MioWeb.address),
    ['http://localhost:5173/','http://localhost:5173/a','http://127.0.0.1:8000/','http://localhost:3000/','https://example.com/x','https://a.cn/','','','']);
  assert.deepEqual(['http://localhost:5173','http://app.localhost:3000/x','http://[::1]:80/','http://127.0.0.1:19421/','http://127.0.0.1:19420/#pool','https://example.com','http://localhost.evil.com/','不是地址'].map(MioWeb.local),
    [true,true,true,false,false,false,false,false]);
  assert.deepEqual([...MioWeb.links('➜ Local: http://localhost:5173/ 见（https://vite.dev/guide/）。 (http://a.cn/b_(c)). [http://x.cn:80/?q=1], http://')].map(x=>x.raw),
    ['http://localhost:5173/','https://vite.dev/guide/','http://a.cn/b_(c)','http://x.cn:80/?q=1']);
});
