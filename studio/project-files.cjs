// The files of a project, by name and by what is written in them: the ones
// Git would show, or a short look through a folder that has no repository.
const {spawn}=require('node:child_process');
const fs=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {reader,scope,flags,quiet}=require('./changes.cjs');
const most=50000;
const skipped=new Set(['node_modules','Library','__pycache__','venv','env','target','dist','build']);

async function walk(cwd){
  const files=[],queue=[''],until=Date.now()+1500;
  for(let seen=0;queue.length&&seen<2000&&files.length<5000&&Date.now()<until;seen++){
    const dir=queue.shift();
    let rows;
    try{rows=await fs.readdir(path.join(cwd,dir),{withFileTypes:true})}catch{continue}
    for(const row of rows){
      if(row.name.startsWith('.'))continue;
      const name=dir+row.name;
      if(row.isFile())files.push(name);
      else if(row.isDirectory()&&!skipped.has(row.name))queue.push(name+'/');
    }
  }
  return files;
}
// The ones being worked on, latest first. A few hundred is a generated tree.
async function latest(cwd,names){
  const rows=await Promise.all(names.slice(0,300).map(async name=>
    [name,await fs.stat(path.join(cwd,name)).then(s=>s.mtimeMs,()=>0)]));
  return rows.filter(([,at])=>at).sort((a,b)=>b[1]-a[1]).slice(0,20).map(([name])=>name);
}
// A home folder is not a project, and reading it asks for permissions.
async function personal(cwd){
  const home=await fs.realpath(os.homedir());
  return home===cwd||home.startsWith(cwd.replace(/\/$/,'')+'/');
}
const repository=async git=>(await git(['rev-parse','--is-inside-work-tree']))?.toString().trim()==='true';
async function list(cwd){
  if(await personal(cwd))return {files:[],changed:[]};
  const {git}=reader(cwd);
  if(!await repository(git))return {files:await walk(cwd),changed:[]};
  const names=async(...kinds)=>(await git(['ls-files','-z',...kinds,'--exclude-standard',...scope]))
    .toString().split('\0').filter(name=>name&&!name.endsWith('/'));
  const [all,gone,edited]=await Promise.all([names('-c','-o'),names('-d'),names('-m','-o')]);
  const missing=new Set(gone),files=[...new Set(all)].filter(name=>!missing.has(name));
  return {files:files.slice(0,most),changed:await latest(cwd,[...new Set(edited)].filter(name=>!missing.has(name)))};
}

// A long line shows the part that matched.
function excerpt(line,text){
  const at=line.toLowerCase().indexOf(text.toLowerCase()),from=at>60?at-30:0;
  return (from?'…':'')+line.slice(from,from+200).trim();
}
// Lines that hold these words, in the order of the files. Enough to pick
// from is enough: a common word does not read the whole project.
async function find(cwd,text,most=60){
  if(typeof text!=='string'||text.length<2||text.length>200||/[\0\r\n]/.test(text))return {hits:[],more:false};
  if(await personal(cwd))return {hits:[],more:false};
  const loose=!await repository(reader(cwd).git);
  const left=loose?['.*',...skipped].flatMap(name=>[':(exclude,glob)**/'+name,':(exclude,glob)**/'+name+'/**']):[];
  const child=spawn('git',[...flags,'grep','--no-color',loose?'--no-index':'--untracked','-n','-I','-i','-F','-z','-m','5','-e',text,...scope,...left],
    {cwd,env:quiet(),stdio:['ignore','pipe','ignore'],timeout:5000});
  const hits=[];
  let rest='',more=false;
  child.stdout.setEncoding('utf8');
  await new Promise((done,failed)=>{
    child.on('error',failed);child.on('close',done);
    child.stdout.on('data',chunk=>{
      const rows=(rest+chunk).split('\n');
      rest=rows.pop();
      for(const row of rows){
        const at=/^([^\0]+)\0(\d+)\0/.exec(row);
        if(!at||more)continue;
        if(hits.length===most){more=true;child.kill();break}
        hits.push({path:at[1],line:Number(at[2]),text:excerpt(row.slice(at[0].length),text)});
      }
      // A generated file can be one endless line.
      if(rest.length>1048576)rest=rest.slice(0,4096);
    });
  });
  return {hits,more};
}
module.exports={list,find};
