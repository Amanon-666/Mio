'use strict';
// Keystrokes on a line of their own. A browser opens at most six requests to
// one address, and the two event streams keep theirs, so a few slow reads
// could hold back typing. A WebSocket is outside that limit and needs no
// answer per key. Only short text frames from our own page are read here.
const {createHash}=require('node:crypto');
const lines=new Set(),writes=new Map();
let stopping=false;

// The first POST after a socket loss fences the old line. A missing write
// must not let later input overtake it, and the missing input is never retried.
const unordered=()=>Object.assign(Error('Mio 服务没有回应，恢复后再试'),{status:409});
function writeId({line,seq}){
  if(typeof line!=='string'||!/^[a-f0-9-]{36}$/.test(line)||!Number.isSafeInteger(seq)||seq<1)throw unordered();
  return line;
}
function remember(line,entry){
  writes.delete(line);writes.set(line,entry);
  if(writes.size>2048)writes.delete(writes.keys().next().value);
}
function confirm(id,after){
  if(!after||typeof after!=='object')throw unordered();
  const line=writeId(after),entry=writes.get(line)||{id,seq:0};
  if(entry.id!==id)throw unordered();
  entry.closed=true;
  remember(line,entry);
  if(entry.seq!==after.seq)throw unordered();
}

function frame(op,data=Buffer.alloc(0)){
  const n=data.length;
  const head=n<126?Buffer.from([0x80|op,n]):Buffer.from([0x80|op,126,n>>8,n&255]);
  return Buffer.concat([head,data]);
}
function accept(req,socket,head,write){
  const key=req.headers['sec-websocket-key'];
  if(stopping||!/^[\w+/]{22}==$/.test(key||'')||req.headers['sec-websocket-version']!=='13')return socket.destroy();
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: '+
    createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')+'\r\n\r\n');
  socket.setNoDelay(true);socket.setTimeout(0);
  lines.add(socket);
  socket.on('close',()=>lines.delete(socket));
  socket.on('error',()=>socket.destroy());
  const connection={};
  let rest=Buffer.alloc(0),failed=false;
  function read(chunk){
    if(failed)return;
    rest=rest.length?Buffer.concat([rest,chunk]):chunk;
    while(rest.length>=2){
      const op=rest[0]&15,short=rest[1]&127,wide=short===126?2:0;
      // One unfragmented, masked frame per message, never a long one.
      if(!(rest[0]&0x80)||!(rest[1]&0x80)||short===127)return socket.destroy();
      if(rest.length<2+wide)return;
      const size=wide?rest.readUInt16BE(2):short,start=6+wide;
      if(rest.length<start+size)return;
      const mask=rest.subarray(start-4,start),data=Buffer.from(rest.subarray(start,start+size));
      rest=rest.subarray(start+size);
      for(let i=0;i<size;i++)data[i]^=mask[i&3];
      if(op===8)return socket.end(frame(8));
      if(op===9){socket.write(frame(10,data));continue}
      if(op===10)continue;
      if(op!==1)return socket.destroy();
      let row;
      try{
        row=JSON.parse(data.toString('utf8'));
        if(row.line===undefined)write(row.id,row.input);
        else{
          const line=writeId(row),entry=writes.get(line)||{id:row.id,connection,seq:0};
          if(entry.closed||entry.connection!==connection||entry.id!==row.id||entry.seq+1!==row.seq)throw unordered();
          write(row.id,row.input);
          entry.seq=row.seq;
          remember(line,entry);
        }
      }catch(error){
        socket.write(frame(1,Buffer.from(JSON.stringify({id:row?.id,error:String(error.message).slice(0,300)}))));
        if(row?.line!==undefined){failed=true;return socket.end(frame(8))}
      }
    }
  }
  socket.on('data',read);
  if(head.length)read(head);
}
function close(){
  stopping=true;
  for(const socket of lines)socket.destroy();
}
module.exports={accept,close,confirm};
