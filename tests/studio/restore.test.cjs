'use strict';
// Starting the workspace reattaches every saved local terminal. One that
// cannot be reached keeps its place and must not hold back the others.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const {Readable}=require('node:stream');
const {test}=require('node:test');
const {assemble,start}=require('./workspace.cjs');
const {app,dir}=assemble();
const TerminalHost=require(path.join(app,'apps/relay/terminal-host.cjs'));
const project=path.join(dir,'project-live');
fs.mkdirSync(project,{recursive:true});

function setup(t,names,cwd=()=>project){
  t.mock.method(console,'error',()=>{});
  const root=fs.mkdtempSync(path.join(dir,'restore-'));
  const saved=names.map((name,i)=>{
    const id='claude:mac:'+name;
    return [id,{meta:{id,window:'mac:'+randomUUID(),cwd:cwd(name)},
      record:{address:'t'+(i+1),created_ms:i+1,pid:100+i,instance:randomUUID(),cols:100,rows:30}}];
  });
  fs.writeFileSync(path.join(root,'mio-terminals.json'),JSON.stringify(saved));
  const resets=[],mounted=[],finished=[];
  const host=new TerminalHost(root,{publish(){},reset:(id,replay)=>resets.push([id.split(':')[2],replay]),maxSessions:Infinity});
  const pty=record=>({record,pid:record.pid,replay:'屏幕',connected:true,onData:()=>({dispose(){}}),onExit:()=>({dispose(){}}),
    onDisconnect(){},onStatus(){},detach(){},write(){},resize(){}});
  const live=saved.map(([,{record}])=>({address:record.address,labels:{mio:record.instance}}));
  const run=()=>host.restore(async(info,replay)=>mounted.push([info.id.split(':')[2],!!info.disconnected,info.cwd,replay]),
    async meta=>finished.push(meta.id.split(':')[2]));
  const kept=()=>JSON.parse(fs.readFileSync(path.join(root,'mio-terminals.json'),'utf8')).map(([id])=>id.split(':')[2]);
  return {host,saved,live,pty,run,mounted,finished,resets,kept};
}

test('一个终端接不回时留在原位，其他终端照常接回，之后可以重连',async t=>{
  const w=setup(t,['broken','fine','gone']);
  let down=true;
  w.host.core={list:async()=>w.live.slice(0,2),
    attach:async record=>{if(down&&record.address==='t1')throw Error('attach failed');return w.pty(record)}};
  await w.run();
  assert.deepEqual(w.mounted,[['broken',true,project,''],['fine',false,project,'屏幕']]);
  // Only the confirmed exit is retired. The unreachable one stays saved.
  assert.deepEqual(w.finished,['gone']);
  assert.deepEqual(w.kept(),['broken','fine']);
  await assert.rejects(w.host.check('claude:mac:broken'),/重新连接/);
  down=false;
  await w.host.check('claude:mac:broken');
  assert.deepEqual(w.resets.at(-1),['broken','屏幕']);
});

test('Herdr Core 无响应或缺失时工作台仍能打开，保存的终端一个不丢',async t=>{
  for(const core of [{list:async()=>{throw Error('timeout')},attach:async()=>{throw Error('timeout')}},undefined]){
    const w=setup(t,['a','b']);
    w.host.core=core;
    await w.run();
    assert.deepEqual(w.mounted.map(row=>row.slice(0,2)),[['a',true],['b',true]]);
    assert.deepEqual(w.finished,[]);
    assert.deepEqual([...w.host.saved.keys()].length,2);
  }
});

test('项目目录已删除的终端仍能接回，保留原目录名',async t=>{
  const missing=path.join(dir,'removed-project');
  const w=setup(t,['moved','fine'],name=>name==='moved'?missing:project);
  w.host.core={list:async()=>w.live,attach:async record=>w.pty(record)};
  await w.run();
  assert.deepEqual(w.mounted.map(row=>row.slice(0,3)),[['moved',false,missing],['fine',false,project]]);
});

test('一个保存目录读不到时，接回仍保留终端身份并继续接回其他窗口',async t=>{
  const inaccessible=path.join(dir,'loop');
  fs.symlinkSync(inaccessible,inaccessible);
  const w=setup(t,['first','other'],name=>name==='first'?inaccessible:project);
  w.host.core={list:async()=>w.live,attach:async record=>w.pty(record)};
  await w.run();
  assert.deepEqual(w.mounted.map(row=>row.slice(0,3)),[['first',false,inaccessible],['other',false,project]]);
  assert.deepEqual(w.kept(),['first','other']);
  assert.deepEqual(w.finished,[]);
});

test('工作台启动时一个 Herdr 窗口接回失败，对话和终端 API 仍返回 200',async t=>{
  const fixtures=setup(t,['broken','live']);
  const w=start({wire:false});
  fs.writeFileSync(path.join(w.root,'mio-terminals.json'),JSON.stringify(fixtures.saved));
  const Host=w.load('apps/relay/terminal-host.cjs'),restore=Host.prototype.restore;
  t.mock.method(Host.prototype,'restore',function(...args){
    this.core={list:async()=>fixtures.live,attach:async record=>{
      if(record.address==='t1')throw Error('attach failed');
      return fixtures.pty(record);
    }};
    return restore.apply(this,args);
  });
  const board=w.load('apps/relay/board.cjs');
  const read=async route=>{
    const req=Object.assign(Readable.from([]),{method:'GET',headers:{},socket:{localPort:19421}});
    let status,result;
    await board(req,{writeHead(code){status=code},end(body){result=JSON.parse(body)}},
      new URL('http://127.0.0.1/api/mio-board/'+route));
    assert.equal(status,200);
    return result;
  };
  assert.deepEqual((await read('dialogs')).items.filter(item=>item.kind==='chat'),[]);
  assert.deepEqual((await read('board')).terminals.map(({id,disconnected})=>[id,disconnected]),
    [['claude:mac:broken',true],['claude:mac:live',false]]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(w.root,'mio-terminals.json'),'utf8')),fixtures.saved);
});
