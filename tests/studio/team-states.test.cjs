'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const path=require('node:path');
const states=require(path.join(__dirname,'../../studio/team-states.cjs'));

test('任务状态只能按顺序前进，结束后只有没发出的失败能重新排队',()=>{
  const path=['queued','sending','submitted','working','done'];
  path.reduce((from,to)=>{assert(states.allowed(from,to),from+'>'+to);return to},'');
  for(const end of states.ended)assert(states.allowed('queued',end));
  assert(states.allowed('failed','queued'));
  for(const [from,to] of [['done','working'],['done','queued'],['stopped','queued'],['working','sending'],
    ['submitted','queued'],['failed','done'],['','working']])assert(!states.allowed(from,to),from+'>'+to);
});

test('测试里出现非法状态变化会直接报错',t=>{
  t.after(()=>{delete process.env.MIO_STRICT_STATES});
  process.env.MIO_STRICT_STATES='1';
  assert.throws(()=>states.check({no:7,state:'done'},'working'),/done>working（第 7 项）/);
  assert.equal(states.check({no:8,state:'queued'},'sending'),true);
});
