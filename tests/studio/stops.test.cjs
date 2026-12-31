'use strict';
// Who has stopped: what a terminal's CLI leaves behind when it is done, and
// the order in which one key visits everyone.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');
function load(){
  const sandbox={};
  sandbox.window=sandbox;
  vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../../studio/stops.js'),'utf8'),sandbox);
  return sandbox.MioStops;
}
const at=(state,turn)=>({id:'claude:mac:1',kind:'terminal',herdr:{state,turn}});

test('终端里的助手答完才算停下来，看过或又开始就清掉',()=>{
  const S=load();
  S.observe(undefined,at('done',3),false,1);
  assert.equal(S.finished.size,0,'刚打开页面时早已答完的不提醒');
  S.observe(at('done',3),at('working',3),false,10);
  S.observe(at('working',3),at('blocked',3),false,20);
  assert.equal(S.finished.size,0,'等授权不是答完');
  S.observe(at('blocked',3),at('working',3),false,30);
  S.observe(at('working',3),at('done',4),false,40);
  assert.deepEqual({...S.finished.get('claude:mac:1')},{at:40,since:10,turn:4,seen:false});
  S.look('claude:mac:1');
  assert.equal(S.finished.get('claude:mac:1').seen,true);
  S.observe(at('done',4),at('working',4),false,50);
  assert.equal(S.finished.size,0);
  S.observe(at('working',4),at('done',5),true,60);
  assert.equal(S.finished.get('claude:mac:1').seen,true,'正看着的那个不算没看过');
  S.observe(at('done',5),{id:'claude:mac:1',removed:true});
  assert.equal(S.finished.size,0);
});

test('先去等你的，再去没完成的，最后是新回复，没处理的也能越过去',()=>{
  const S=load();
  const rows=S.sort([{id:'读',tone:'unread',at:9},{id:'忙',tone:'live',at:9},{id:'败',tone:'failed',at:1},
    {id:'等旧',tone:'waiting',at:1},{id:'等新',tone:'waiting',at:5},{id:'闲',tone:'',at:9}]);
  assert.deepEqual(Array.from(rows,r=>r.id),['等新','等旧','败','读']);
  const visited=[];
  for(let i=0;i<5;i++){
    const to=S.next(rows);
    visited.push(to.id);
    for(const r of rows)r.current=r===to;
  }
  assert.deepEqual(visited,['等新','等旧','败','读','等新']);
  assert.equal(S.next([{id:'x',current:true}]),undefined,'只剩眼前这一个');
  assert.equal(S.next([]),undefined);
});
