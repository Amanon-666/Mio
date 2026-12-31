'use strict';
// An update replaces the program. Private artwork has to come back with it,
// while the bundled style sheets still receive their own changes.
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {test}=require('node:test');
const studio=path.resolve(__dirname,'../../studio');

function apply(files){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mio-theme-'));
  process.on('exit',()=>fs.rmSync(dir,{recursive:true,force:true}));
  const put=(name,text)=>{
    const file=path.join(dir,name);
    fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text);
  };
  put('public/rail.css','.new-rule{}\n');put('public/arts/mio.svg','bundled');put('public/arts/cat.svg','bundled');
  for(const [name,text] of Object.entries(files))put('theme/'+name,text);
  execFileSync('python3',['-B','-c',`import sys
from pathlib import Path
from theme import apply_theme
d=Path(sys.argv[1]);apply_theme(d/'public/rail.css',d/'public/arts','studio.css',d/'theme')`,dir],{cwd:studio});
  return name=>{try{return fs.readFileSync(path.join(dir,'public',name),'utf8')}catch{return null}};
}

test('更新后本机头像和样式还在，程序自带的样式照常更新',()=>{
  const read=apply({'arts/mio.svg':'private','arts/people/a.webp':'face','arts/.DS_Store':'x','studio.css':'.mine{}'});
  assert.equal(read('arts/mio.svg'),'private');
  assert.equal(read('arts/people/a.webp'),'face');
  assert.equal(read('arts/cat.svg'),'bundled');
  assert.equal(read('arts/.DS_Store'),null);
  assert.match(read('rail.css'),/^\.new-rule\{\}\n[\s\S]*\.mine\{\}$/);
});

test('没有本机外观时不改动程序文件',()=>{
  const read=apply({});
  assert.equal(read('rail.css'),'.new-rule{}\n');
  assert.equal(read('arts/mio.svg'),'bundled');
});
