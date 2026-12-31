'use strict';
// The reported failure, end to end: the browser route starts AGY, AGY calls
// the real MCP server, and that reaches the relay through its agent listener.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {Readable}=require('node:stream');
const {test,after}=require('node:test');
const w=require('./workspace.cjs').start({wire:false});
const board=w.load('apps/relay/board.cjs');

const listener=http.createServer((req,res)=>board.teamTool(req,res));
const ready=new Promise(resolve=>listener.listen(0,'127.0.0.1',()=>{
  const dir=path.join(w.root,'hosts/mac');
  fs.mkdirSync(dir,{recursive:true});
  fs.writeFileSync(path.join(dir,'relay.port'),String(listener.address().port));
  resolve();
}));
after(()=>{listener.close();listener.closeAllConnections()});

// Only the workbench listener may reach these routes; it is identified by port.
function browser(method,action,data){
  const req=Object.assign(Readable.from(data?[Buffer.from(JSON.stringify(data))]:[]),
    {method,headers:{'content-type':'application/json'},socket:{localPort:19421}});
  return new Promise((resolve,reject)=>{
    let status;
    board(req,{writeHead(code){status=code},end(text){
      const data=JSON.parse(text);
      if(status===200)resolve({data});
      else reject(Error(action+' '+status+' '+data.error));
    }},
      new URL('http://127.0.0.1/api/mio-board/'+action));
  });
}
async function ask(title,team){
  await ready;
  w.setAgy({team});
  const {data:{id}}=await browser('POST','chat',{op:'new',provider:'agy',cwd:w.cwd,title,model:'gemini-helium',effort:'medium'});
  await browser('POST','chat',{op:'send',id,request:'go',text:'多拉几个 agy helium 一起审查'});
  for(let i=0;i<400;i++){
    const {data}=await browser('GET','dialogs');
    const row=data.items.find(d=>d.id===id);
    if(row.state==='idle'||row.state==='failed'){
      const {data:{messages}}=await browser('POST','chat',{op:'details',id});
      return {...data,row,answer:JSON.parse(messages.at(-1).text)};
    }
    await new Promise(resolve=>setTimeout(resolve,25));
  }
  throw Error('主理对话没有结束');
}

test('AGY 用简称拉起五名成员，全部完成并收到答复',async()=>{
  const titles=['结构与课程要求','技术与代码核验','语言与术语规范','图表排版与视觉','答辩与评审视角'];
  const {items,groups,answer}=await ask('完整路径',[
    {name:'mio_create',arguments:{titles,provider:'agy',model:'helium',effort:'medium'}},'mio_ask']);
  assert.deepEqual(answer.replies.map(r=>[r.state,r.answer]),Array(5).fill(['done','审查完成']));
  const members=items.filter(d=>titles.includes(d.title));
  assert.deepEqual(members.map(d=>[d.state,d.model]),Array(5).fill(['idle','gemini-helium']));
  assert.deepEqual(groups[0].deliveryIssues,[]);
});

test('AGY 写错模型名时立刻收到可选项，工作台不多出对话',async()=>{
  const {items,answer}=await ask('写错名称',[{name:'mio_create',arguments:{titles:['不应出现'],provider:'agy',model:'argon'}},'mio_ask']);
  assert.match(answer,/Antigravity 没有名为「argon」的模型，可选 .*gemini-helium/);
  assert(!items.some(d=>d.title==='不应出现'));
});
