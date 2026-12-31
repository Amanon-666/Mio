'use strict';
// Page modules that decide what the sidebar groups and which tab a shortcut
// closes. They run here without a browser, against the smallest stand-ins.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');
const studio=path.resolve(__dirname,'../../studio');

function page(files,globals={}){
  const saved=new Map();
  const sandbox={localStorage:{getItem:k=>saved.get(k)??null,setItem:(k,v)=>saved.set(k,String(v))},console,setTimeout,...globals};
  sandbox.window=sandbox;
  vm.createContext(sandbox);
  for(const file of files)vm.runInContext(fs.readFileSync(path.join(studio,file),'utf8'),sandbox,{filename:file});
  return Object.assign(sandbox,{saved});
}
const plain=value=>JSON.parse(JSON.stringify(value));
const row=(id,{team,order=0,...prefs}={},cwd='/work/a')=>({hostId:'mac',conversationKey:id,cwd,
  person:team?{team,order,leader:order===0}:undefined,threadPrefs:prefs});
const names=entries=>plain(entries.map(e=>e.members?{group:e.name||'auto',members:e.members.map(g=>g.conversationKey)}:e.conversationKey));
const layout=(groups,rows)=>{
  const {MioGroups}=page(['status.js','groups.js']);
  return names(MioGroups.arrange(rows||groups,MioGroups.places(groups)));
};

test('协作产生的对话自动成组，发起人在前',()=>{
  assert.deepEqual(layout([row('b',{team:'t',order:1}),row('x'),row('lead',{team:'t'}),row('c',{team:'t',order:2})]),
    [{group:'auto',members:['lead','b','c']},'x']);
  assert.deepEqual(layout([row('alone',{team:'t'})]),['alone']);
});

test('命名群组自成一区，协作成员跟着发起人进去',()=>{
  const {MioGroups}=page(['status.js','groups.js']);
  const team=[row('lead',{team:'t',section:'答辩'}),row('b',{team:'t',order:1}),row('far',{team:'t',order:2},'/work/b')];
  const rows=[...team,row('x',{section:'答辩'},'/work/c'),row('y')],places=MioGroups.places(rows);
  assert.deepEqual(rows.filter(g=>places.get(g).name==='答辩').map(g=>g.conversationKey),['lead','b','far','x']);
  assert.deepEqual(names(MioGroups.arrange(rows.slice(0,4),places)),[{group:'auto',members:['lead','b','far']},'x']);
  // 成员另有去处时不再跟随。
  const own=[team[0],row('b',{team:'t',order:1,section:'论文'}),row('c',{team:'t',order:2,loose:true})],split=MioGroups.places(own);
  assert.deepEqual(own.map(g=>split.get(g).name),['答辩','论文','']);
});

test('可以单独移出一位成员，也可以解散整组',()=>{
  assert.deepEqual(layout([row('lead',{team:'t'}),row('b',{team:'t',order:1,loose:true}),row('c',{team:'t',order:2})]),
    [{group:'auto',members:['lead','c']},'b']);
  assert.deepEqual(layout([row('lead',{team:'t',loose:true}),row('b',{team:'t',order:1}),row('c',{team:'t',order:2})]),['lead','b','c']);
});

test('置顶发起人时成员一起上移，发起人不在时成员单独可见',()=>{
  const {MioGroups}=page(['status.js','groups.js']);
  const team=[row('lead',{team:'t',pin:true}),row('b',{team:'t',order:1})];
  assert.deepEqual([...MioGroups.places(team).values()].map(p=>p.pin),[true,true]);
  // A member whose leader is shown elsewhere must stay reachable by itself.
  const [,helper]=team;
  assert.deepEqual(names(MioGroups.arrange([helper],MioGroups.places(team))),['b']);
});

test('群组顺序由用户决定，置顶、移动和改名后都能恢复',()=>{
  const sandbox=page(['status.js','groups.js']),{MioGroups}=sandbox,key=MioGroups.named;
  const list=['甲','乙','丙'].map(name=>({key:key(name)})),shown=list.map(g=>g.key);
  const order=(groups=MioGroups)=>plain(groups.sort(list).map(g=>JSON.parse(g.key.slice(8))));
  assert.deepEqual(order(),['甲','乙','丙']);
  MioGroups.shift(key('丙'),-1,shown);
  assert.deepEqual(order(),['甲','丙','乙']);
  MioGroups.pin(key('乙'),true);
  assert.deepEqual(order(),['乙','甲','丙']);
  assert.equal(MioGroups.neighbour(key('甲'),-1,shown),undefined);
  assert.deepEqual(order(page(['status.js','groups.js'],{localStorage:sandbox.localStorage}).MioGroups),['乙','甲','丙']);
  list.find(g=>g.key===key('乙')).key=key('丁');
  MioGroups.rename(key('乙'),key('丁'),false);
  assert.deepEqual(order(),['丁','甲','丙']);
  assert.equal(MioGroups.pinned(key('丁')),true);
  assert.equal(MioGroups.isOpen({id:key('丁'),name:'丁'}),false);
});

test('旧版按主机记下的群组折叠仍然有效',()=>{
  const {MioGroups}=page(['status.js','groups.js'],{localStorage:{getItem:k=>k==='mio.groups.v1'?'{"section:[\\"mac\\",\\"答辩\\"]":0}':null,setItem(){}}});
  assert.equal(MioGroups.isOpen({id:MioGroups.named('答辩'),name:'答辩'}),false);
});

test('折叠状态只记住明确的选择，并能在重新载入后恢复',()=>{
  const first=page(['status.js','groups.js']).MioGroups;
  assert.equal(first.isOpen({id:'team:t',name:''}),false);
  assert.equal(first.isOpen({id:'section:x',name:'答辩'}),true);
  const sandbox=page(['status.js','groups.js']);
  sandbox.MioGroups.fold('team:t',true);
  for(let i=0;i<260;i++)sandbox.MioGroups.fold('team:'+i,true);
  const stored=JSON.parse(sandbox.saved.get('mio.groups.v1'));
  assert.equal(Object.keys(stored).length,200);
  const again=page(['status.js','groups.js'],{localStorage:sandbox.localStorage}).MioGroups;
  assert.equal(again.isOpen({id:'team:259',name:''}),true);
  assert.equal(page(['status.js','groups.js'],{localStorage:{getItem:()=>'{坏',setItem(){}}}).MioGroups.isOpen({id:'a',name:'b'}),true);
});

test('折叠后先说最要紧的状态',()=>{
  const {MioGroups}=page(['status.js','groups.js']);
  assert.deepEqual(plain(MioGroups.digest(['live','failed','','waiting','failed','live']).map(s=>s.text)),['1 等你','2 未完成','2 处理中']);
  assert.deepEqual(plain(MioGroups.digest(['',''])),[]);
});

test('同一批成员的单字头像互相区分',()=>{
  const root={dataset:{}};
  const {MioPeople}=page(['people.js'],{document:{documentElement:root},getComputedStyle:()=>({getPropertyValue:()=>'12'})});
  const marks=list=>[...MioPeople.marks(new Map(list.map((n,i)=>[i,n]))).values()];
  assert.deepEqual(marks(['报告审查-结构与课程要求','报告审查-技术与代码核验','报告审查-语言与术语规范']),['结','技','语']);
  assert.deepEqual(marks(['AGY 1','AGY 2','AGY 12']),['1','2','12']);
  assert.deepEqual(marks(['产品体验审查员','视觉审查员']),[]);
});

function people(count=12){
  const element=()=>{
    const css=new Map();
    return {dataset:{},css,style:{setProperty:(key,value)=>css.set(key,value)}};
  };
  return page(['people.js'],{document:{documentElement:{dataset:{}},createElement:element},
    getComputedStyle:()=>({getPropertyValue:()=>String(count)})}).MioPeople;
}

test('没有选头像的成员从同一套头像里取，改名换助手不变脸',()=>{
  const {portrait,choices}=people(7),pool=choices().map(face=>face.id);
  const helper={id:'agy:mac:1',provider:'agy',name:'AGY 1',pinned:true},shown=x=>portrait(x).dataset.avatar;
  assert.equal(pool.length,7);
  assert.equal(shown(helper),shown({...helper,name:'结构审查',provider:'codex',mark:'结'}));
  assert.equal(portrait({...helper,mark:'结'}).dataset.initial,'结');
  const everyone=new Set(Array.from({length:500},(_,i)=>shown({...helper,id:'x'+i*7919})));
  assert.deepEqual([...everyone].sort(),[...pool].sort());
  // The private edition has fewer faces. A choice it lacks falls back to the set.
  assert.ok(pool.includes(shown({...helper,avatar:'cocoa'})));
});

test('选好的头像、本地图片和“用名字”不被默认头像替换',()=>{
  const {portrait}=people(7),member={id:'a',provider:'agy',name:'小橘',pinned:true,look:'rose'};
  const shown=avatar=>portrait({...member,avatar}).dataset.avatar;
  assert.equal(shown('amber'),'amber');
  assert.equal(shown('local-'+'a'.repeat(64)),'local');
  assert.equal(shown(''),undefined);
  assert.equal(shown(undefined),'rose');
  assert.equal(portrait({provider:'codex'}).dataset.provider,'codex');
});

test('同一批成员的默认头像不重复，后来的人不改变已有的脸',()=>{
  const {looks}=people(7),plain=map=>Object.fromEntries(map);
  const team=Array.from({length:6},(_,i)=>({key:'k'+i,id:'agy:mac:'+i*12}));
  const lead={key:'lead',id:'lead',avatar:'azure'},before=looks([lead,...team]);
  assert.equal(before.size,6);
  assert.equal(new Set(['azure',...before.values()]).size,7);
  const after=looks([lead,...team,{key:'late',id:'late'}]);
  assert.equal(after.size,7);
  for(const [key,face] of before)assert.equal(after.get(key),face);
  assert.deepEqual(plain(looks([{key:'a',id:'a',avatar:''},{key:'b',id:'b',avatar:'local-x'}])),{});
  assert.equal(people(0).looks(team).size,0);
});

test('头像素材只来自现有头像集，不另画',()=>{
  for(const file of ['people.js','members.js','groups.js','work-view.js'])
    assert.doesNotMatch(fs.readFileSync(path.join(studio,file),'utf8'),/<svg|createElementNS|data:image\/svg|mio-sketch/,file);
  assert.doesNotMatch(fs.readFileSync(path.join(studio,'thread-groups.css'),'utf8'),/\.mio-person\[data-(?:sketch|initial)\]/);
});

test('侧栏的壁纸遮罩跟随测得的比例，不设不透明下限',()=>{
  const css=fs.readFileSync(path.join(studio,'glass.css'),'utf8');
  const rails=css.match(/--glass-chrome:color-mix[^;}]+/g);
  assert.ok(rails?.length);
  for(const rule of rails){assert.match(rule,/var\(--mio-wash-rail/);assert.doesNotMatch(rule,/max\(|clamp\(/)}
});

test('框架和卡片用一次模糊好的冰霜板，实时模糊只留给浮层',()=>{
  const css=fs.readFileSync(path.join(studio,'glass.css'),'utf8');
  const live=[...css.matchAll(/([^{}]+)\{[^{}]*?(?<!-)backdrop-filter:(?!none)[^;}]+/g)].map(m=>m[1].trim());
  assert.ok(live.length);
  for(const where of live)assert.doesNotMatch(where,/\.sidebar|\.main|\.mi-room|\.mw-pane|\.transcript-panel|\.ms-side/,where);
  assert.match(fs.readFileSync(path.join(studio,'..','ui','arts','backdrop.js'),'utf8'),/--mio-frost/);
});

function dragging({groups=2,panels=3,focused=true}={}){
  const on={},sent=[],timers=new Map();let serial=0;
  const listen=(type,fn,capture)=>(on[type]||=[]).push({fn,capture});
  const head={getBoundingClientRect:()=>({top:0,bottom:52})};
  const target=(...inside)=>({closest:sel=>sel==='.dv-tabs-and-actions-container'?(inside.includes('sash')?null:head):
    inside.some(name=>sel.split(',').includes(name==='sash'?'.dv-sash':name==='tab'?'.dv-tab':name))?{}:null});
  const document={hidden:false,hasFocus:()=>focused,addEventListener:listen,dispatchEvent:e=>{sent.push(e.type);fire(e.type,e)}};
  const sandbox=page(['tab-drag.js'],{document,addEventListener:listen,
    PointerEvent:class{constructor(type,init){Object.assign(this,{type,...init})}},
    setTimeout:fn=>(timers.set(++serial,fn),serial),clearTimeout:id=>timers.delete(id)});
  const drag=sandbox.MioTabDrag({contains:()=>true},()=>({groups:Array(groups),totalPanels:panels}));
  function fire(type,init={}){
    let through=true;
    const e={type,pointerId:1,button:0,buttons:1,clientX:100,clientY:20,target:target('tab'),preventDefault(){},stopImmediatePropagation(){through=false},...init};
    for(const {fn,capture} of on[type]||[])if(!init.captureOnly||capture)fn(e);
    return through;
  }
  return {fire,sent,target,drag,late:()=>{for(const [id,fn] of [...timers]){timers.delete(id);fn()}}};
}

test('触控板轻微滑动只算点击，明确拖动才移动标签',()=>{
  const t=dragging();
  t.fire('pointerdown');
  assert.equal(t.fire('pointermove',{clientX:108}),false);
  assert.equal(t.fire('pointermove',{clientX:114}),true);
  assert.equal(t.fire('pointermove',{clientX:103}),true);
  t.fire('pointerup',{buttons:0});
  assert.equal(t.fire('pointermove',{buttons:0}),true);
  assert.deepEqual(t.sent,[]);
});

test('松开事件丢失后标签不再跟着指针走，迟到的松开仍算放下',()=>{
  for(const moving of [false,true]){
    const t=dragging();
    t.fire('pointerdown');
    if(moving)t.fire('pointermove',{clientX:150});
    assert.equal(t.fire('pointermove',{clientX:300,buttons:0}),false);
    assert.deepEqual(t.sent,[]);
    t.late();
    assert.deepEqual(t.sent,['pointercancel']);
    assert.equal(t.fire('pointermove',{clientX:400,buttons:0}),true);
  }
  const quick=dragging();
  quick.fire('pointerdown');quick.fire('pointermove',{clientX:150});
  quick.fire('pointermove',{clientX:300,buttons:0});quick.fire('pointerup',{buttons:0});quick.late();
  assert.deepEqual(quick.sent,[]);
});

test('切走窗口、弹出菜单和 Esc 都会取消拖动',()=>{
  for(const [type,init] of [['blur'],['contextmenu'],['keydown',{key:'Escape'}],['pointerdown']]){
    const t=dragging({focused:false});
    t.fire('pointerdown');t.fire('pointermove',{clientX:150});t.fire(type,init);
    assert.deepEqual(t.sent,['pointercancel'],type);
  }
  const inside=dragging();
  inside.fire('pointerdown');inside.fire('pointermove',{clientX:150});inside.fire('blur');
  assert.deepEqual(inside.sent,[]);
  const sash=dragging();
  sash.fire('pointerdown',{target:sash.target('sash')});
  assert.equal(sash.fire('pointermove',{clientX:101}),true);
  sash.fire('pointermove',{buttons:0});sash.late();
  assert.deepEqual(sash.sent,['pointercancel']);
});

test('没有别处可放时不拖动，排序时不误出分屏',()=>{
  const lone=dragging({groups:1,panels:1});
  lone.fire('pointerdown');assert.equal(lone.fire('pointermove',{clientX:400}),false);
  const blank=dragging({groups:1});
  blank.fire('pointerdown',{target:blank.target()});assert.equal(blank.fire('pointermove',{clientX:400}),false);
  const t=dragging({groups:1});
  t.fire('pointerdown');assert.equal(t.fire('pointermove',{clientX:150}),true);
  assert.equal(t.drag.sorting({clientY:70}),true);
  assert.equal(t.drag.sorting({clientY:81}),false);
});

function tabs({files=0,panes=0,side,dialogs=0}={}){
  const listeners={},log=[];
  const area=name=>({closest:sel=>sel==='.'+name?{}:null,tagName:'DIV'});
  const dialog={dispatchEvent:()=>true,close(){dialogs--;log.push('dialog')}};
  const sandbox=page(['tabs.js'],{
    addEventListener:(type,fn)=>(listeners[type]||=[]).push(fn),Event:class{},KeyboardEvent:class{},
    document:{documentElement:{classList:{contains:()=>false}},body:{classList:{contains:()=>false}},
      querySelector:()=>dialogs?dialog:null,querySelectorAll:sel=>sel==='dialog[open]'&&dialogs?[dialog]:[],dispatchEvent(){}},
    MioSide:{current:()=>side},
    MioPreview:{closeTab:()=>files?(files--,log.push('file'),true):false,stepTab:()=>files>1},
    MioBoard:{closeTab:()=>panes?(panes--,log.push('pane'),true):false,stepTab:()=>panes>1&&!!log.push('step')}});
  const click=name=>listeners.pointerdown.forEach(fn=>fn({target:area(name)}));
  return {close:()=>sandbox.MioTabs.close(),step:by=>sandbox.MioTabs.step(by),click,log};
}

test('关闭标签页先看刚用过的一侧，没有标签时交回窗口',()=>{
  const t=tabs({files:1,panes:2,side:'files'});
  t.click('shell');assert.equal(t.close(),true);
  t.click('ms-side');assert.equal(t.close(),true);assert.equal(t.close(),true);
  assert.deepEqual(t.log,['pane','file','pane']);
  assert.equal(t.close(),false);
});

test('成员面板没有可关闭的标签，弹窗先于标签关闭',()=>{
  const t=tabs({files:1,panes:1,side:'members',dialogs:1});
  t.click('ms-side');
  assert.equal(t.step(1),false);
  assert.equal(t.close(),true);assert.equal(t.close(),true);assert.equal(t.close(),false);
  assert.deepEqual(t.log,['dialog','pane']);
});

test('界面文字不拼入内部代号和完整路径',()=>{
  const found=[];
  for(const file of fs.readdirSync(studio).filter(name=>name.endsWith('.js'))){
    fs.readFileSync(path.join(studio,file),'utf8').split('\n').forEach((line,i)=>{
      if(/\b(?:title|ariaLabel|info|about)=.*(?:\.handle\b|\.labels(?:\?\.)?\[)/.test(line))found.push(file+':'+(i+1));
    });
  }
  assert.deepEqual(found,[]);
  const css=fs.readFileSync(path.join(studio,'people.css'),'utf8');
  assert.match(css,/html\[data-mio-people=portrait\].*\[data-avatar\]::before/);
  assert.match(css,/background:var\(--mio-face\)/);
});

test('Mac 顶栏在 Dockview 前接管空白处，保留标签、控件和分隔条',()=>{
  // Run the actual isolated script, with the same event order as the web view.
  const swift=fs.readFileSync(path.join(studio,'../clients/Mio.swift'),'utf8');
  const script=swift.split('let source = """')[1].split('"""')[0].split('\n')
    .filter(line=>!line.includes('primary == nil')).join('\n');
  const on={},sent=[];
  let windowed=true;
  const listen=(type,fn)=>on[type]=fn;
  const window={addEventListener:listen,webkit:{messageHandlers:{moveWindow:{postMessage:p=>sent.push(p)}}}};
  const document={addEventListener:listen,documentElement:{setAttribute(){},hasAttribute:()=>windowed}};
  vm.runInNewContext(script,{window,document,addEventListener:listen});
  function press(names,props={}){
    const matches=selector=>selector.split(',').some(s=>names.includes(s.trim()));
    const target={matches,closest:s=>matches(s)?target:null};
    let stopped=false,prevented=false;
    sent.length=0;
    on.pointerdown({type:'pointerdown',isTrusted:true,button:0,pointerType:'mouse',clientX:240,clientY:24,target,
      preventDefault(){prevented=true},stopPropagation(){stopped=true},...props});
    assert.equal(stopped,prevented);
    assert.equal(sent.length,Number(stopped));
    return stopped;
  }
  const head='.dv-tabs-and-actions-container';
  for(const zone of ['.brand','.sidebar','#sidebar','.detail-header','.ms-head','.mb-head','.mp-wide .mp-head','main > header','main > .content','main'])
    assert.equal(press([zone]),true,zone);
  const single=[head,'.dv-single-tab','.dv-tab','.mio-dock-tab'];
  assert.equal(press(single),true);
  assert.equal(press([head,'.dv-void-container']),true);
  assert.equal(press([head,'.dv-tab']),true);
  for(const area of [[...single,'.mio-dock-title'],[head,'.dv-tab','.mio-dock-tab'],[head,'.dv-tabs-overflow-dropdown-root'],
      [head,'.dv-sash'],['.detail-header','summary'],['.brand','button'],['.ms-head','input'],['.mb-head','[role=separator]'],['.mw-pane']])
    assert.equal(press(area),false,area.join(' '));
  for(const flag of [{clientY:66},{isTrusted:false},{button:2},{ctrlKey:true},{pointerType:'touch'}])
    assert.equal(press(['.brand'],flag),false);
  windowed=false;
  assert.equal(press(single),false);
});

test('抓取窗口时清理上次丢失的标签松开事件，不再启动标签拖动',()=>{
  const t=dragging();
  t.fire('pointerdown');t.fire('pointermove',{clientX:150});
  // The release reached capture, but was stopped before Dockview saw it.
  t.fire('pointerup',{captureOnly:true,buttons:0});
  t.fire('pointerdown',{defaultPrevented:true});
  assert.deepEqual(t.sent,['pointercancel']);
  assert.equal(t.drag.sorting({clientY:20}),false);
  assert.equal(t.fire('pointermove',{clientX:102}),true);
});

// A sidebar row and a tab land by the same rule: a gap on the tab row, the
// middle of a window to join its tabs, or near an edge to split that side.
test('拖到标签栏插入空隙，窗口中间叠成标签，靠边分屏',()=>{
  const {MioTabDrag}=page(['tab-drag.js']);
  const head={left:0,right:600,top:0,bottom:36},box={left:0,right:600,top:36,bottom:436};
  const tabs=[{left:0,right:120},{left:120,right:240},{left:240,right:360}].map(t=>({...t,top:0,bottom:36}));
  const at=(x,y)=>{const hit=MioTabDrag.zone({x,y,box,head,tabs});return hit&&[hit.position,hit.index,hit.label]};
  assert.deepEqual(at(10,18),['center',0,'插入标签']);
  assert.deepEqual(at(170,18),['center',1,'插入标签']);
  assert.deepEqual(at(200,18),['center',2,'插入标签']);
  assert.deepEqual(at(500,18),['center',3,'插入标签']);
  assert.equal(MioTabDrag.zone({x:500,y:18,box,head,tabs}).area.left,359);
  assert.deepEqual(at(300,236),['center',undefined,'叠成标签页']);
  assert.deepEqual(at(560,236),['right',undefined,'分到右侧']);
  assert.deepEqual(at(20,236),['left',undefined,'分到左侧']);
  assert.deepEqual(at(300,420),['bottom',undefined,'分到下方']);
  assert.deepEqual(at(300,50),['top',undefined,'分到上方']);
  assert.equal(at(300,500),null);
  const right=MioTabDrag.zone({x:560,y:236,box,head,tabs}).area;
  assert.deepEqual(plain(right),{left:300,top:36,width:300,height:400});
  // A window without a tab row, as the single conversation view.
  assert.equal(MioTabDrag.zone({x:300,y:236,box}).position,'center');
});

// The sidebar rebuilds its rows on each update. A ring made afresh must pick
// up the turn where the one it replaced was, not start again from the top.
test('侧栏重绘后，处理中的环接着原来的角度转',()=>{
  const {DualActivity}=page(['activity.js']);
  const el=()=>{const names=new Set(),props=new Map();return {props,
    classList:{contains:n=>names.has(n),toggle:(n,on)=>on?names.add(n):names.delete(n)},
    style:{setProperty:(k,v)=>props.set(k,v)}}};
  const period=DualActivity.orbitPeriod;
  const phase=(created,ring,t)=>(((t-created-parseFloat(ring.props.get('--mio-orbit-at')))%period)+period)%period;
  const first=el(),again=el();
  DualActivity.orbit(first,true,1000);
  DualActivity.orbit(again,true,5371);
  assert.equal(phase(1000,first,9000),phase(5371,again,9000));
  // A ring that is already turning keeps its own clock.
  DualActivity.orbit(first,true,2222);
  assert.equal(first.props.get('--mio-orbit-at'),'-1000ms');
  DualActivity.orbit(first,false,3000);
  assert.equal(first.classList.contains('mi-running'),false);
});

test('用首条消息当标题时，侧栏只显示开头那一句',()=>{
  const {headline}=page(['status.js','groups.js']).MioGroups;
  assert.equal(headline('接手 Mio 的下一轮开发，这次由你和 Claude 并'),'接手 Mio 的下一轮开发');
  assert.equal(headline('用户刚试了最新打包的 Mio.app，给了两条非常直接的反馈'),'用户刚试了最新打包的 Mio.app');
  assert.equal(headline('请先用 Read 工具读一遍项目里的说明，再回答'),'用 Read 工具读一遍项目里的说明');
  // 短标题、没有断句的标题和只剩几个字的开头都保持原样。
  assert.equal(headline('你好，帮我看看'),'你好，帮我看看');
  assert.equal(headline('规划本机 Claude Code 环境与常用工具'),'规划本机 Claude Code 环境与常用工具');
  assert.equal(headline('你好，麻烦看一下这个项目的测试为什么失败'),'你好，麻烦看一下这个项目的测试为什么失败');
  assert.equal(headline('请求超时后没有重试的问题需要排查一下'),'请求超时后没有重试的问题需要排查一下');
  assert.equal(headline(undefined),'');
});
