'use strict';
// A keystroke's echo is the only output of its burst. It must reach the
// window at once, while a busy program is still delivered in a few pieces.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {test}=require('node:test');
const {setTimeout:sleep}=require('node:timers/promises');
const {app,dir}=require('./workspace.cjs').assemble();
const TerminalHost=require(path.join(app,'apps/relay/terminal-host.cjs'));

function host(){
  const root=path.join(dir,'state-'+Math.random().toString(36).slice(2));
  fs.mkdirSync(root,{recursive:true});
  const sent=[];
  const terminals=new TerminalHost(root,{publish:event=>{sent.push({data:event.data,at:performance.now()})}});
  const record={terminalId:'codex:mac:t',outputChunks:[],outputBytes:0,sequence:0};
  terminals.sessions.set(record.terminalId,record);
  return {terminals,record,sent};
}

test('空闲后的第一段输出（按键回显）立刻送出，不等批量窗口',async()=>{
  const {terminals,record,sent}=host();
  const typed=performance.now();
  terminals.queueOutput(record,'a');
  await sleep(4);
  assert.equal(sent.length,1);
  assert.equal(sent[0].data,'a');
  assert.ok(sent[0].at-typed<4,'回显等了 '+(sent[0].at-typed).toFixed(1)+' ms');
});

test('持续输出仍按窗口合并，并按原顺序送达',async()=>{
  const {terminals,record,sent}=host();
  for(let i=0;i<40;i++){
    terminals.queueOutput(record,String(i)+',');
    await sleep(1);
  }
  await sleep(40);
  assert.equal(sent.map(x=>x.data).join(''),Array.from({length:40},(_,i)=>i+',').join(''));
  assert.ok(sent.length<=12,'40 段输出分成了 '+sent.length+' 次');
  // Never more often than about once per display frame.
  for(let i=2;i<sent.length;i++)assert.ok(sent[i].at-sent[i-1].at>=6,'两次送出只隔 '+(sent[i].at-sent[i-1].at).toFixed(1)+' ms');
});

// Both screens are Codex's own, 0.180, with the same words in the transcript.
test('占用看底栏，不看正文里提到的同一句话',async()=>{
  const {Terminal}=require(require.resolve('@xterm/headless',{paths:[path.join(app,'apps/relay')]}));
  const show=async(lines,cursor)=>{
    const screen=new Terminal({cols:100,rows:14,allowProposedApi:true});
    await new Promise(done=>screen.write(lines.join('\r\n')+'\x1b['+cursor+';3H',done));
    return TerminalHost.writeLock(screen);
  };
  const said='• This conversation is open in another app 是一句提示',rule='─'.repeat(100);
  assert.equal(await show(['› 你好','',said,'',rule,'› Ask Codex to do anything',rule,'  x default · ~/w'],6),false);
  assert.equal(await show(['› 你好','',said,'','  🔒─  This conversation is open in another app      r to retry',
    '      Close it there and press R to continue here.','','   r retry   f fork'],8),true);
  assert.equal(await show(['Loading'],1),undefined);
});

test('按键走专用连接：只认本页面，逐条送达，出错才回话',async()=>{
  const http=require('node:http'),net=require('node:net');
  const access=require(path.join(app,'apps/relay/access.cjs')),file=fs.realpathSync(path.join(app,'apps/relay/board.cjs'));
  const {confirm}=require(path.join(app,'apps/relay/typing.cjs'));
  const {randomUUID}=require('node:crypto');
  const got=[],type=(id,input)=>{if(id==='gone')throw Error('终端已退出');got.push([id,input])};
  require.cache[file]={id:file,filename:file,loaded:true,exports:{type}};
  const server=http.createServer();
  access.typing(server);
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const open=async headers=>{
    const socket=net.connect(server.address().port,'127.0.0.1');
    let data=Buffer.alloc(0);
    socket.on('data',chunk=>{data=Buffer.concat([data,chunk])}).on('error',()=>{});
    const h={Host:'127.0.0.1:19421',Origin:'http://127.0.0.1:19421',Upgrade:'websocket',Connection:'Upgrade',
      'Sec-WebSocket-Version':'13','Sec-WebSocket-Key':'dGhlIHNhbXBsZSBub25jZQ==',...headers};
    socket.write('GET /api/mio-board/keys HTTP/1.1\r\n'+Object.entries(h).map(([k,v])=>k+': '+v).join('\r\n')+'\r\n\r\n');
    await sleep(60);
    return {socket,read:()=>data.toString('latin1')};
  };
  const frame=row=>{
    const text=Buffer.from(JSON.stringify(row)),mask=Buffer.from([1,2,3,4]),n=text.length;
    const body=Buffer.from(text.map((b,i)=>b^mask[i&3]));
    return Buffer.concat([Buffer.from(n<126?[0x81,0x80|n]:[0x81,0xfe,n>>8,n&255]),mask,body]);
  };
  try{
    for(const other of [{Origin:'http://evil.example'},{Host:'evil.example'},{Origin:'http://127.0.0.1:19420'}]){
      const {read,socket}=await open(other);
      assert.equal(read(),'');assert.ok(socket.destroyed||socket.readableEnded||socket.closed);
    }
    const {socket,read}=await open({});
    assert.match(read(),/^HTTP\/1\.1 101 .*s3pPLMBiTxaQ9kYGzzhZRbK\+xOo=/s);
    // Two keys in one packet, then a long one split across packets.
    socket.write(Buffer.concat([frame({id:'t',input:'a'}),frame({id:'t',input:'\x1b[A'})]));
    const long=frame({id:'t',input:'中'.repeat(900)});
    socket.write(long.subarray(0,50));await sleep(20);socket.write(long.subarray(50));
    await sleep(60);
    assert.deepEqual(got,[['t','a'],['t','\x1b[A'],['t','中'.repeat(900)]]);
    socket.write(frame({id:'gone',input:'x'}));await sleep(40);
    assert.match(Buffer.from(read(),'latin1').toString('utf8'),/终端已退出/);
    const written=randomUUID(),missing=randomUUID();
    socket.write(frame({id:'t',line:written,seq:1,input:'last key'}));
    await sleep(20);
    const last=got.length;
    assert.equal(got.at(-1)[1],'last key');
    assert.doesNotThrow(()=>confirm('t',{line:written,seq:1}));
    assert.throws(()=>confirm('t',{line:missing,seq:1}),{status:409});
    const delayed=await open({});
    delayed.socket.write(frame({id:'t',line:missing,seq:1,input:'late key'}));
    await sleep(20);
    assert.equal(got.length,last,'a failed fence must still stop a late write');
    // The service can stop while a page still holds its line.
    access.notifyAll();await sleep(20);
    assert.ok(socket.destroyed||socket.closed);
  }finally{delete require.cache[file];server.close()}
});
