// Reads code into coloured parts away from the page. The first use of a
// grammar compiles for most of a second, which no scrolling should wait for.
const grammars=import('/vendor/diffs/highlight.js');
// A text may arrive in pieces. Each job keeps the grammar's place after its
// last whole line, so a piece only costs what is new.
const jobs=new Map();
async function read({job,name,path,add,first}){
  const {resolve,forFile,load,tokens}=await grammars;
  let at=jobs.get(job);
  if(!at){
    if(!first)return; // Let go of long ago. The page starts over.
    const lang=path===undefined?resolve(name):forFile(path);
    if(!lang)return null;
    try{await load(lang)}catch{return null}
    jobs.set(job,at={lang,rest:'',length:0});
    if(jobs.size>60)jobs.delete(jobs.keys().next().value);
  }
  at.rest+=add;at.length+=add.length;
  const end=at.rest.lastIndexOf('\n')+1;
  let lines=[];
  if(end){
    const next=tokens(at.rest.slice(0,end-1),at.lang,at.state);
    lines=next.lines;at.state=next.state;at.rest=at.rest.slice(end);
  }
  return {lines,last:at.rest?tokens(at.rest,at.lang,at.state).lines[0]:[],length:at.length};
}
let turn=Promise.resolve();
onmessage=({data})=>{
  turn=turn.then(()=>read(data)).catch(()=>null).then(result=>{
    if(data.only)jobs.delete(data.job);
    postMessage({id:data.id,result});
  });
};
