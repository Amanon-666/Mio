'use strict';
// A CLI that leaves a background job holding its stdout has still finished.
const assert=require('node:assert/strict');
const {test}=require('node:test');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {LiveAgent}=require(path.join(__dirname,'../../studio/live-agents.cjs'));

test('CLI 退出后，后台子进程占着输出也不再卡住这一轮',async t=>{
  const child=spawn('sh',['-c','sleep 20 & echo done'],{stdio:['pipe','pipe','pipe']});
  t.after(()=>{try{process.kill(-child.pid)}catch{}});
  const agent=new LiveAgent(child);
  const started=Date.now(),seen=[];
  for await(const line of agent.lines())seen.push(line);
  assert.deepEqual(seen,['done']);
  await agent.closed;
  assert(Date.now()-started<3000,'等了 '+(Date.now()-started)+' ms');
});
