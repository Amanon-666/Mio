'use strict';
// A conversation in a checkout of its own is listed with the project it was
// started from, also after that checkout has been removed.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');
const studio=path.resolve(__dirname,'../../studio');
function load(...files){
  const sandbox={localStorage:{getItem:()=>null,setItem(){}},console};
  sandbox.window=sandbox;vm.createContext(sandbox);
  for(const file of files)vm.runInContext(fs.readFileSync(path.join(studio,file),'utf8'),sandbox,{filename:file});
  return sandbox;
}
const tree={cwd:'/home/.mio/worktrees/app/fix/web',project:'/code/app/web',branch:'mio/fix'};

test('独立目录里的对话归原项目，相似的路径不算',()=>{
  const {MioTrees:T}=load('trees.js');
  assert.equal(T.sync([tree]),true);
  assert.equal(T.sync([{...tree}]),false,'没有变化就不重画');
  assert.equal(T.home(tree.cwd),'/code/app/web');
  assert.equal(T.home(tree.cwd+'/src'),'/code/app/web');
  assert.equal(T.home(tree.cwd+'-2'),tree.cwd+'-2');
  assert.equal(T.home('/code/app/web'),'/code/app/web');
  assert.equal(T.home(''),'');
  assert.equal(T.name(tree.cwd),'web');
  assert.equal(T.branch(tree.cwd),'mio/fix');
  assert.deepEqual(Array.from(T.of('/code/app/web'),x=>x.branch),['mio/fix']);
});

test('目录删掉以后仍归原项目，但不再当作可用的分支',()=>{
  const {MioTrees:T}=load('trees.js');
  T.sync([{...tree,gone:true}]);
  assert.equal(T.home(tree.cwd),'/code/app/web');
  assert.equal(T.branch(tree.cwd),'');
  assert.equal(T.gone(tree.cwd),true);
  assert.equal(T.of('/code/app/web').length,0);
});

test('命名群组和成员也按原项目归位',()=>{
  const {MioTrees,MioGroups}=load('status.js','trees.js','groups.js');
  MioTrees.sync([tree]);
  const row=(id,cwd,order)=>({hostId:'mac',conversationKey:id,cwd,person:{team:'t',order,leader:!order},threadPrefs:{}});
  const rows=[row('lead','/code/app/web',0),row('b',tree.cwd,1)],places=MioGroups.places(rows);
  assert.deepEqual(rows.map(g=>places.get(g).project),['/code/app/web','/code/app/web']);
});
