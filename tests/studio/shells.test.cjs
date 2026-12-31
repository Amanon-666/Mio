'use strict';
// A plain shell in a project: the reader's own, with nothing of Mio's in it,
// seen by the terminal page and by nobody's conversation.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {test,after}=require('node:test');
const {app,dir}=require('./workspace.cjs').assemble();
const relay=path.join(app,'apps/relay');
const TerminalHost=require(path.join(relay,'terminal-host.cjs'));
const {Terminal}=require(require.resolve('@xterm/headless',{paths:[relay]}));
const {SerializeAddon}=require(require.resolve('@xterm/addon-serialize',{paths:[relay]}));

const home=path.join(dir,'home'),project=path.join(dir,'项目 one'),root=path.join(dir,'state');
for(const folder of [home,project,root])fs.mkdirSync(folder,{recursive:true});
Object.assign(process.env,{HOME:home,MIO_TEAM_WINDOW:'leak',DUAL_SOURCE:'leak',CODEX_HOME:'leak',SSH_AUTH_SOCK:'/tmp/agent.sock'});

let changes=0;
const shells=require(path.join(relay,'shells.cjs'))({sessions:()=>sessions,changed:()=>changes++,
  screen(cols,rows){
    const screen=new Terminal({cols,rows,allowProposedApi:true}),snapshot=new SerializeAddon();
    screen.loadAddon(snapshot);return {screen,snapshot};
  }});
const sessions=new TerminalHost(root,{hostId:'mac',maxSessions:Infinity,
  reset:(id,replay)=>shells.reset(id,replay),publish:async event=>shells.publish(event)});
// Always the bundled PTY here, never a Herdr Core of this Mac.
sessions.core=undefined;
after(async()=>{for(const {id} of shells.list())await sessions.stop(id)});

async function until(check,what){
  for(let i=0;i<500;i++){const value=check();if(value)return value;await new Promise(done=>setTimeout(done,20))}
  throw Error('等待超时：'+what);
}
const write=(id,data)=>sessions.write({terminalId:id,data});
const text=id=>shells.get(id).snapshot.serialize();

test('在项目目录里打开用户自己的 shell，不带 Mio 的变量',async()=>{
  const {id}=await shells.create({cwd:project,cols:120,rows:20});
  assert.match(id,/^shell:mac:/);
  write(id,'pwd > here; env > vars; echo do""ne\r');
  await until(()=>/done/.test(text(id)),'命令执行');
  assert.equal(fs.readFileSync(path.join(project,'here'),'utf8').trim(),fs.realpathSync(project));
  const vars=fs.readFileSync(path.join(project,'vars'),'utf8');
  assert.doesNotMatch(vars,/leak|RELAY_|MIO_/);
  assert.match(vars,/^SSH_AUTH_SOCK=\/tmp\/agent\.sock$/m);
  assert.match(vars,/^TERM=xterm-256color$/m);
});

// ps is setuid. A sandbox may refuse to start it, and the name stays empty.
const ps=(()=>{try{return require('node:child_process').spawnSync('/bin/ps',['-o','pid=','-p',String(process.pid)]).status===0}catch{return false}})();
test('标签跟着正在运行的程序变，退出后终端从列表消失',{skip:!ps&&'这里不能运行 ps'},async()=>{
  const {id}=await shells.create({cwd:project,cols:80,rows:20});
  const seen=[];
  shells.get(id).peers.add(event=>seen.push(event));
  const row=()=>shells.list().find(r=>r.id===id);
  await until(()=>row().program,'认出 shell');
  assert.equal(row().busy,false);
  write(id,'cat\r');
  await until(()=>row().program==='cat'&&row().busy,'认出 cat');
  assert.ok(seen.some(e=>e.program==='cat'&&e.busy));
  write(id,'\x04');
  await until(()=>!row().busy,'回到提示符');
  const before=changes;
  write(id,'exit\r');
  await until(()=>!row(),'退出');
  assert.ok(seen.some(e=>e.closed));
  assert.equal(changes,before+1);
});

test('目录不存在或不是绝对路径时不启动',async()=>{
  const n=shells.list().length;
  for(const cwd of [undefined,'here',path.join(project,'none'),path.join(project,'here')])
    await assert.rejects(shells.create({cwd}),/找不到这个项目目录/);
  assert.equal(shells.list().length,n);
});

// The page's own reading of a terminal, on the same screen without a window.
const source=fs.readFileSync(path.join(__dirname,'../../studio/shells.js'),'utf8');
const output=require('node:vm').runInThisContext('(()=>{'+source.slice(source.indexOf('  function printed('),source.indexOf('  function handOver('))+'return output})()');
async function screen(cols,...steps){
  const term=new Terminal({cols,rows:12,scrollback:200,allowProposedApi:true}),marks=[];
  for(const step of steps)if(step===true)marks.push(term.registerMarker(0));else await new Promise(done=>term.write(step,done));
  return {term:{buffer:term.buffer,rows:term.rows,getSelection:()=>''},marks};
}
test('交给对话的是最近一条有输出的命令，不带提示符',async()=>{
  const p=await screen(40,'me@mac app % ls',true,'\r\na.js\r\nme@mac app % npm test',true,'\r\n\r\nFAIL a.js\r\n  expected 1\r\nme@mac app % cd .',true,'\r\nme@mac app % ');
  assert.deepEqual(output(p,false),{command:'npm test',lines:['','FAIL a.js','  expected 1']});
  // Lines picked by hand come first.
  p.term.getSelection=()=>'  expected 1\n';
  assert.deepEqual(output(p,false),{lines:['  expected 1']});
});
test('程序还在运行时带上它的最后一行，折行的内容接回一行',async()=>{
  const long='x'.repeat(50),p=await screen(20,'% npm run dev',true,'\r\n'+long+'\r\nready');
  assert.deepEqual(output(p,true),{command:'npm run dev',lines:[long,'ready']});
});
test('没见到命令开头的终端交最后一段',async()=>{
  const p=await screen(40,'old\r\nerror: no\r\n% ');
  assert.deepEqual(output(p,false),{lines:['old','error: no']});
});
