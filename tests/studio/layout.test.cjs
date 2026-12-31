'use strict';
// The installed layout differs from the source folder. Catch a module that was
// added to studio/ but not to modules.json before it breaks an installation.
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const path=require('node:path');
const {test}=require('node:test');
const {repo,assemble}=require('./workspace.cjs');
const {app}=assemble();
const studio=path.join(repo,'studio');
const modules=JSON.parse(fs.readFileSync(path.join(studio,'modules.json'),'utf8'));

test('每个后端模块都有安装位置',()=>{
  const listed=new Set([...modules.relay,...modules.shared,'launch.cjs','check-workspace.cjs']);
  assert.deepEqual(fs.readdirSync(studio).filter(name=>name.endsWith('.cjs')&&!listed.has(name)),[]);
});

test('安装后所有相对引用都存在',()=>{
  const missing=[];
  for(const [folder,names] of Object.entries({'apps/relay':modules.relay,shared:modules.shared}))for(const name of names){
    const file=path.join(app,folder,name);
    for(const [,target] of fs.readFileSync(file,'utf8').matchAll(/(?:require|import)\(['"](\.[^'"]+)['"]\)/g)){
      const full=path.resolve(path.dirname(file),target);
      if(!['','.js','.cjs','.json'].some(ext=>fs.existsSync(full+ext)))missing.push(name+' → '+target);
    }
  }
  assert.deepEqual(missing,[]);
});

test('装配后的脚本语法正确',()=>{
  const files=[...modules.relay.map(name=>'apps/relay/'+name),...modules.shared.map(name=>'shared/'+name),'apps/relay/server.js'];
  const web='apps/mobile-web/public';
  for(const name of fs.readdirSync(path.join(app,web)))if(name.endsWith('.js'))files.push(web+'/'+name);
  for(const file of files)execFileSync(process.execPath,['--check',path.join(app,file)],{stdio:'pipe'});
});

test('页面脚本不调用补丁已经移除的上游函数',()=>{
  const web=path.join(app,'apps/mobile-web/public');
  const scripts=fs.readdirSync(web).filter(name=>name.endsWith('.js')).map(name=>[name,fs.readFileSync(path.join(web,name),'utf8')]);
  const patch=fs.readFileSync(path.join(studio,'patches/web.patch'),'utf8');
  const removed=new Set([...patch.matchAll(/^-(?:async )?function (\w+)/gm)].map(m=>m[1]));
  const broken=[];
  for(const name of removed){
    if(scripts.some(([,text])=>RegExp('function '+name+'\\b|(?:const|let) '+name+'\\b').test(text)))continue;
    for(const [file,text] of scripts)if(RegExp('(?<![.\\w])'+name+'\\(').test(text))broken.push(file+' → '+name);
  }
  assert.ok(removed.size>0);
  assert.deepEqual(broken,[]);
});

test('侧栏的层级只由最后加载的 rail.css 决定',()=>{
  const index=fs.readFileSync(path.join(app,'apps/mobile-web/public/index.html'),'utf8');
  const sheets=[...index.matchAll(/href="\/([\w./-]+\.css)/g)].map(m=>m[1]);
  assert.equal(sheets.at(-1),'rail.css');
  assert.equal(sheets.at(-2),'glass.css');
});

test('终端的 WebGL 修补对应锁定的渲染器版本',()=>{
  // board.js clears the opaque default-background rectangles that this
  // release paints behind dim and italic text. Recheck before upgrading.
  const lock=JSON.parse(fs.readFileSync(path.join(studio,'runtime/package-lock.json'),'utf8'));
  assert.equal(lock.packages['node_modules/@xterm/addon-webgl'].version,'0.19.0');
  const board=fs.readFileSync(path.join(studio,'board.js'),'utf8');
  assert.match(board,/allowTransparency:true/);
  assert.match(board,/clearDefaultBackgrounds\(addon\)/);
  assert.match(board,/solidGlyphEdges\(p\.term\)/);
});
