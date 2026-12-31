'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const window={};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../studio/commands.js'),'utf8'),{window,document:{},setTimeout});
const {token,rank}=window.MioCommands;
const at=(value,anywhere)=>{const m=token({value,selectionStart:value.length},anywhere);return m?m.query:null};
test('开头的斜杠或顿号打开命令，路径和正文里的斜杠不算',()=>{
  assert.equal(at('/'),'');
  assert.equal(at('、comp'),'comp');
  assert.equal(at('/ponytail:Rev'),'ponytail:rev');
  for(const value of ['/usr/bin','看一下 /tmp','/compact 保留接口','a/b',''])assert.equal(at(value),null,value);
  assert.equal(at('把 @ma',false),null);
  // Codex 的技能可以加在正文里
  assert.equal(at('按这个来 /pdf',true),'pdf');
  assert.equal(at('and/or',true),null);
});
test('完整名字排最前，再是开头相同，最后才看说明',()=>{
  const rows=[{name:'a',label:'review 的说明'},{name:'pre-review'},{name:'reviewer'},{name:'review'}];
  assert.deepEqual([...rank(rows,'review')].map(r=>r.name),['review','reviewer','pre-review','a']);
  assert.equal(rank(rows,'zzz').length,0);
});
const {at:mention,pathsOf,findPaths}=window.MioCommands;
test('中文后面直接打 @ 也认，邮箱和包版本不认',()=>{
  assert.equal(mention('@'),'');
  assert.equal(mention('看看@stu'),'stu');
  assert.equal(mention('把 ＠studio/a'),'studio/a');
  for(const value of ['a@b.com','react@18','@后端 你看','没有'])assert.equal(mention(value),undefined,value);
});
test('文件先按名字找，再按路径和缩写，正在改的排前面',()=>{
  const entries=pathsOf({files:['README.md','studio/board.js','studio/board.cjs','studio/conversation-view.js','tests/studio/board.test.cjs','docs/on-board/a.md'],changed:['studio/board.cjs']});
  const find=q=>[...findPaths(entries,q)].map(x=>x.path);
  assert.deepEqual(find(''),['studio/board.cjs']);
  assert.deepEqual(find('board'),['studio/board.cjs','studio/board.js','tests/studio/board.test.cjs','docs/on-board/','docs/on-board/a.md']);
  assert.deepEqual(find('studio/b'),['studio/board.cjs','studio/board.js','tests/studio/board.test.cjs']);
  assert.deepEqual(find('cvw'),['studio/conversation-view.js']);
  assert.equal(find('studio')[0],'studio/');
  assert.deepEqual(find('没有'),[]);
  assert.deepEqual([...findPaths(pathsOf({files:['a/b.js','z.md'],changed:[]}),'')].map(x=>x.path),['z.md']);
});
test('项目文件不含忽略和已删除的，也不去翻个人目录',async t=>{
  const {execFileSync}=require('node:child_process'),os=require('node:os');
  const {list,find}=require('../../studio/project-files.cjs');
  const dir=fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),'mio-paths-')));
  t.after(()=>fs.rmSync(dir,{recursive:true}));
  const write=(name,text='x')=>{fs.mkdirSync(path.dirname(path.join(dir,name)),{recursive:true});fs.writeFileSync(path.join(dir,name),text)};
  write('src/a.js');write('src/旧.js');write('node_modules/x/i.js');write('.env');
  assert.deepEqual((await list(dir)).files.sort(),['src/a.js','src/旧.js']);
  const git=(...args)=>execFileSync('git',['-c','user.name=t','-c','user.email=t@t','-c','commit.gpgsign=false',...args],{cwd:dir,stdio:'pipe'});
  write('.gitignore','node_modules\n.env\n');
  git('init','-q');git('add','.');git('commit','-qm','x');
  fs.rmSync(path.join(dir,'src/旧.js'));write('src/新 文件.js');write('src/a.js','改过');
  fs.utimesSync(path.join(dir,'src/a.js'),1,1);
  const now=await list(dir);now.files.sort();
  assert.deepEqual(now,{files:['.gitignore','src/a.js','src/新 文件.js'],changed:['src/新 文件.js','src/a.js']});
  assert.deepEqual((await list(path.join(dir,'src'))).files.sort(),['a.js','新 文件.js']);
  assert.deepEqual(await list(fs.realpathSync(os.homedir())),{files:[],changed:[]});

  // 内容搜索和文件名用同一个范围，常见的词够挑就停。
  write('src/b.ts','第一行\n  const Total = 1;\r\n'+'x'.repeat(300)+'total'+'y'.repeat(300));
  write('.env','total=1');write('node_modules/x/i.js','total');write('图.png','total\0');
  const found=[{path:'src/b.ts',line:2,text:'const Total = 1;'},{path:'src/b.ts',line:3,text:'…'+'x'.repeat(30)+'total'+'y'.repeat(165)}];
  assert.deepEqual(await find(dir,'total'),{hits:found,more:false});
  assert.deepEqual((await find(path.join(dir,'src'),'total')).hits.map(h=>h.path),['b.ts','b.ts']);
  assert.deepEqual((await find(dir,'-n (')).hits,[]);
  assert.deepEqual((await find(dir,'t')).hits,[]);
  assert.deepEqual((await find(dir,'total',1)),{hits:found.slice(0,1),more:true});
  fs.rmSync(path.join(dir,'.git'),{recursive:true});
  assert.deepEqual((await find(dir,'total')).hits,found);
});

test('回复和终端里的路径连行号一起认，括号和句号不算',()=>{
  const page={},ext=path=>/\.([^./\\]+)$/.exec(path||'')?.[1].toLowerCase()||'';
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../studio/file-preview.js'),'utf8'),{window:page,
    document:{documentElement:{},addEventListener(){}},addEventListener(){},MutationObserver:class{observe(){}},matchMedia:()=>({addEventListener(){}}),
    MioSide:{register(){}},currentLocale:()=>'zh-CN',fileExtension:ext,isImageFileRef:f=>ext(f.path)==='png',
    normalizeRemoteFilePath:x=>x,TEXT_FILE_EXTENSIONS:new Set(['js','ts','tsx','md']),IMAGE_FILE_EXTENSIONS:new Set(['png'])});
  const found=text=>[...page.MioPreview.paths(text)].map(x=>x.raw);
  assert.deepEqual(found('见 studio/board.js:443，「src/x.ts:3-9」。'),['studio/board.js:443','src/x.ts:3-9']);
  assert.deepEqual(found('  at foo (/Users/a/b c.js:12:3)\n  at bar (src/y.cjs:7:2)'),['/Users/a/b c.js:12:3','src/y.cjs:7:2']);
  assert.deepEqual(found('app/(auth)/page.tsx:4 说明.md：好 process.env https://a.com/x.js:80'),['app/(auth)/page.tsx:4','说明.md']);
});

test('输入框空着时按上取回说过的话，改过或移过光标就不再翻',()=>{
  const on={},page={};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../studio/commands.js'),'utf8'),{window:page,document:{},setTimeout,
    ResizeObserver:class{observe(){}disconnect(){}},Event:class{constructor(type){this.type=type}}});
  const input={value:'',selectionStart:0,addEventListener(type,run){(on[type]||=[]).push(run)},removeAttribute(){},
    dispatchEvent(e){for(const run of on[e.type]||[])run(e)},setSelectionRange(at){this.selectionStart=at}};
  const said=['第一句','改样式\n再截图','改样式\n再截图','  ','/compact 保留接口'];
  page.MioCommands.attach(input,{anchor:()=>input,rows:()=>[]}).recall(()=>said);
  const press=(key,more={})=>{let stopped=false;for(const run of on.keydown)run({key,preventDefault(){stopped=true},...more});return stopped};
  assert.equal(press('ArrowDown'),false);
  assert.equal(press('ArrowUp',{shiftKey:true}),false);
  assert.equal(press('ArrowUp',{isComposing:true}),false);
  press('ArrowUp');assert.equal(input.value,'/compact 保留接口');
  press('ArrowUp');assert.equal(input.value,'改样式\n再截图');
  press('ArrowUp');assert.equal(input.value,'第一句','一样的话只算一次');
  assert.equal(press('ArrowUp'),true);assert.equal(input.value,'第一句');
  press('ArrowDown');press('ArrowDown');press('ArrowDown');
  assert.equal(input.value,'','往回翻到头是空的');
  press('ArrowUp');press('ArrowUp');
  input.selectionStart=2;
  assert.equal(press('ArrowUp'),false,'光标在文字中间，上键留给文字');
  input.value='新的草稿';input.selectionStart=4;
  assert.equal(press('ArrowUp'),false);
  assert.equal(input.value,'新的草稿');
});
