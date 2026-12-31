'use strict';

const fs=require('node:fs');
const io=fs.promises;
const os=require('node:os');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {reader,refName}=require('./changes.cjs');
const {serialize,command,gitOptions}=require('./commit.cjs');

const fail=(message,status=409)=>{throw Object.assign(Error(message),{status})};
const nul=bytes=>bytes.toString().split('\0').filter(Boolean);
const contains=(dir,file)=>{
  const rel=path.relative(dir,file);
  return rel!=='..'&&!rel.startsWith('..'+path.sep)&&!path.isAbsolute(rel);
};
function topOf(dir){
  for(let here=dir;;here=path.dirname(here)){
    if(fs.existsSync(path.join(here,'.git')))return here;
    if(path.dirname(here)===here)return dir;
  }
}
function shortName(text){
  const words=(typeof text==='string'?text.toLowerCase().match(/[a-z]+/g):null)||[];
  const now=new Date();
  return words.slice(0,4).join('-').slice(0,32).replace(/-$/,'')||
    String(now.getMonth()+1).padStart(2,'0')+String(now.getDate()).padStart(2,'0');
}
async function stat(file){
  try{return await io.lstat(file)}catch(e){if(e.code!=='ENOENT')throw e}
}

module.exports=function({root,env=process.env,trash='/usr/bin/trash',busy=()=>''}){
  const registry=path.join(root,'worktrees.json');
  const home=env.MIO_WORKTREES||path.join(env.HOME||os.homedir(),'.mio','worktrees');
  let records;
  function registered(){
    if(records)return records;
    try{
      const saved=JSON.parse(fs.readFileSync(registry,'utf8')),loaded=new Map();
      if(!Array.isArray(saved))throw Error();
      for(const record of saved){
        if(!record||![record.path,record.project].every(dir=>typeof dir==='string'&&path.isAbsolute(dir)&&
          path.normalize(dir)===dir&&!dir.includes('\0'))||!/^mio\/[a-z0-9][a-z0-9-]*$/.test(record.branch)||
          typeof record.base!=='string'||!Number.isFinite(record.created)||loaded.has(record.path))throw Error();
        loaded.set(record.path,{record,prefix:path.relative(topOf(record.project),record.project)});
      }
      return records=loaded;
    }catch(e){
      if(e.code==='ENOENT')return records=new Map();
      fail('独立分支登记读不到，检查 worktrees.json');
    }
  }
  function save(entries){
    const temporary=registry+'.'+randomUUID();
    try{
      fs.writeFileSync(temporary,JSON.stringify([...entries.values()].map(({record})=>record))+'\n',{mode:0o600,flag:'wx'});
      fs.renameSync(temporary,registry);records=entries;
    }finally{fs.rmSync(temporary,{force:true})}
  }
  function match(cwd){
    if(typeof cwd!=='string'||!path.isAbsolute(cwd))return;
    let found;
    for(const entry of registered().values())if(contains(entry.record.path,cwd)&&(!found||entry.record.path.length>found.record.path.length))found=entry;
    return found;
  }
  function find(cwd){const entry=match(cwd);return entry&&{...entry.record}}
  // A removed checkout stays listed. Its conversations are still read, and
  // belong to the project rather than to a folder that is not there.
  const gone=record=>!!record.gone||!fs.existsSync(record.path);
  function list(){return [...registered().values()].map(({record,prefix})=>
    ({cwd:path.join(record.path,prefix),project:record.project,branch:record.branch,...gone(record)&&{gone:true}}))}

  const git=(cwd,args,extra)=>command('git',args,{...gitOptions(cwd,env),...extra});
  const read=cwd=>reader(cwd,undefined,env).git;
  async function repo(cwd){
    const call=read(cwd),top=await call(['rev-parse','--show-toplevel']);
    if(!top)fail('这个目录没有使用 Git');
    const [key,dir,head,branch]=await Promise.all([
      call(['rev-parse','--path-format=absolute','--git-common-dir']),call(['rev-parse','--absolute-git-dir']),
      call(['rev-parse','--verify','--quiet','HEAD'],true),call(['symbolic-ref','--quiet','HEAD'],true)
    ]);
    return {top:refName(top),key:await io.realpath(refName(key)),dir:refName(dir),head:refName(head),
      branch:refName(branch).slice('refs/heads/'.length)};
  }
  const status=top=>read(top)(['status','--porcelain=v1','-z','--untracked-files=all','--no-renames','--ignore-submodules=none']);
  const operating=dir=>['MERGE_HEAD','rebase-merge','rebase-apply','CHERRY_PICK_HEAD','REVERT_HEAD','sequencer']
    .some(name=>fs.existsSync(path.join(dir,name)));

  async function copyIncluded(from,to){
    const include=path.join(from,'.worktreeinclude'),file=await stat(include);
    if(!file)return;
    if(!file.isFile())fail('.worktreeinclude 需要是普通文件');
    const args=['ls-files','--others','--ignored','-z'];
    const call=read(from);
    const [ignored,selected]=await Promise.all([call([...args,'--exclude-standard']),call([...args,'--exclude-from='+include])]);
    const allowed=new Set(nul(ignored));
    for(const name of nul(selected)){
      if(!allowed.has(name)||name.endsWith('/'))continue;
      const parts=name.split('/');
      if(parts.some(p=>!p||p==='.'||p==='..'||p==='.git'))fail('不能复制工作区外的文件');
      let source=from,target=to;
      for(const part of parts.slice(0,-1)){
        source=path.join(source,part);target=path.join(target,part);
        if(!(await stat(source))?.isDirectory())fail('不能跟随目录链接复制文件');
        const directory=await stat(target);
        if(!directory)await io.mkdir(target);
        else if(!directory.isDirectory())fail('不能覆盖独立目录里的文件');
      }
      source=path.join(source,parts.at(-1));target=path.join(target,parts.at(-1));
      const info=await stat(source);
      if(info?.isFile())await io.copyFile(source,target,fs.constants.COPYFILE_FICLONE|fs.constants.COPYFILE_EXCL);
      else if(info?.isSymbolicLink()){
        const link=await io.readlink(source);
        if(path.isAbsolute(link)||!contains(to,path.resolve(path.dirname(target),link)))fail('链接指到工作区外，不能复制');
        await io.symlink(link,target);
      }else fail('不能复制特殊文件');
    }
  }

  async function create({cwd,text}){
    registered();
    if(typeof cwd!=='string'||!path.isAbsolute(cwd)||cwd.includes('\0'))fail('这台电脑找不到项目目录',400);
    try{cwd=await io.realpath(cwd);if(!(await io.stat(cwd)).isDirectory())fail('这台电脑找不到项目目录',400)}
    catch{fail('这台电脑找不到项目目录',400)}
    const initial=await repo(cwd);
    if(!initial.head)fail('这个仓库还没有提交');
    return serialize(initial.key,async()=>{
      const current=await repo(cwd),previous=match(cwd);
      if(current.key!==initial.key)fail('项目目录变了，重新打开再试');
      if(!current.head)fail('这个仓库还没有提交');
      const project=previous?.record.project||cwd,prefix=previous?.prefix??path.relative(current.top,cwd);
      const original=previous?await repo(project):current;
      if(original.key!==current.key)fail('独立分支的原项目变了');
      const dirty=nul(await status(current.top)).length;
      await io.mkdir(home,{recursive:true});
      const repository=path.basename(current.key)==='.git'?path.dirname(current.key):original.top;
      const parent=path.join(await io.realpath(home),path.basename(repository)||'project');
      await io.mkdir(parent,{recursive:true});
      if(await io.realpath(parent)!==parent)fail('独立分支目录不能是链接');
      const name=shortName(text),call=read(cwd);
      let target,branch;
      for(let n=1;;n++){
        const suffix=n===1?'':'-'+n,short=name.slice(0,32-suffix.length)+suffix;
        target=path.join(parent,short);branch='mio/'+short;
        // An old conversation must not wake up in somebody else's checkout.
        if(registered().has(target))continue;
        if(refName(await call(['rev-parse','--verify','--quiet','refs/heads/'+branch],true)))continue;
        try{await io.mkdir(target);break}catch(e){if(e.code!=='EEXIST')throw e}
      }
      try{
        await git(cwd,['worktree','add','-b',branch,'--',target,current.head]);
        await copyIncluded(current.top,target);
        let actual=target;
        for(const part of prefix.split(path.sep).filter(Boolean)){
          actual=path.join(actual,part);
          const directory=await stat(actual);
          if(!directory)await io.mkdir(actual);
          else if(!directory.isDirectory())fail('新分支的项目路径不是普通目录');
        }
        const record={path:target,project,branch,base:current.branch,created:Date.now()};
        const next=new Map(registered()).set(target,{record,prefix});
        save(next);
        return {cwd:actual,project,branch,dirty};
      }catch(error){
        try{
          // This directory was reserved by this create. It never contained a user's checkout.
          await io.rm(target,{recursive:true,force:true});
          await git(cwd,['worktree','prune','--expire','now']);
          if(refName(await call(['rev-parse','--verify','--quiet','refs/heads/'+branch],true)))await git(cwd,['branch','-d','--',branch]);
        }catch{fail('独立分支没有建好，还有 Git 记录需要到终端清理')}
        if(error.status)throw error;
        fail(error.command?'Git 没能建立独立分支，去终端检查':'文件没能带过去，独立分支已清理');
      }
    });
  }

  async function inspect(entry){
    const {record}=entry,{path:dir,project,branch}=record;
    const state={project,branch,into:'',ahead:0,behind:0,dirty:0,ready:false};
    if(!(await stat(project))?.isDirectory())return {state:{...state,reason:'原项目目录已不在原处'}};
    const original=await repo(project);
    state.into=original.branch;
    if(original.head)state.tip=original.head;
    if(!(await stat(dir))?.isDirectory())return {original,state:{...state,reason:'独立目录已不在原处'}};
    const current=await repo(dir);
    if(current.top!==dir||current.key!==original.key||current.branch!==branch)
      return {original,state:{...state,reason:'独立目录或分支已变更，去终端查看'}};
    const dirt=await status(dir);
    state.dirty=nul(dirt).length;
    if(original.head&&current.head)[state.ahead,state.behind]=refName(await read(dir)(
      ['rev-list','--left-right','--count',current.head+'...'+original.head])).split(/\s+/).map(Number);
    const reason=!original.branch?'原项目没有检出分支':!original.head?'原项目还没有提交':
      operating(original.dir)||operating(current.dir)?'Git 还有操作没结束，去终端处理':
      state.dirty?'先提交独立分支里的改动':'';
    return {original,current,dirt,state:{...state,ready:!reason,...reason&&{reason}}};
  }
  // What a new branch would start from. Nothing is written.
  async function look(cwd){
    if(!await read(cwd)(['rev-parse','--show-toplevel'],true))return {git:false};
    const {top,head,branch}=await repo(cwd);
    return {git:true,head:!!head,branch,dirty:head?nul(await status(top)).length:0};
  }
  async function state(cwd){const entry=match(cwd);if(entry&&!entry.record.gone)return (await inspect(entry)).state}
  async function operate(cwd,run){
    const entry=match(cwd);
    if(!entry||entry.record.gone)fail('找不到这条独立分支');
    const original=await repo(entry.record.project);
    return serialize(original.key,async()=>{
      if(registered().get(entry.record.path)!==entry)fail('独立分支已变更，刷新再试');
      const details=await inspect(entry);
      if(details.original?.key!==original.key)fail(details.state.reason||'原项目目录变了');
      return run(entry,details);
    });
  }
  function checkBusy(dir,options){const reason=busy(dir,options);if(reason)fail(reason)}

  async function signature(info,known){
    const call=read(info.top),[head,index,dirt]=await Promise.all([
      call(['rev-parse','--verify','HEAD']),call(['ls-files','--stage','-z']),known||status(info.top)
    ]);
    const sum=createHash('sha256').update(head).update(index).update(dirt);
    for(const row of nul(dirt)){
      const file=path.join(info.top,row.slice(3)),entry=await stat(file);
      if(entry?.isSymbolicLink())sum.update(await io.readlink(file));
      if(entry?.isFile())for await(const bytes of fs.createReadStream(file,{flags:fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW}))sum.update(bytes);
      sum.update('\0');
    }
    return sum.digest('hex');
  }

  function merge(cwd){
    return operate(cwd,async({record},{original,current,state,dirt})=>{
      if(!state.ready)fail(state.reason);
      checkBusy(record.project,{terminals:false});
      const attempt=await git(original.top,['merge-tree','--write-tree','--name-only','--no-messages','-z',original.head,current.head],
        {acceptOne:true,withCode:true}).catch(e=>({error:e}));
      if(attempt.error)return {ok:false,error:'Git 没能预检合并',output:attempt.error.output};
      if(attempt.code===1)return {ok:false,conflict:true,error:'和 '+state.into+' 有冲突，先在这边合入 '+state.into+' 解决',
        files:[...new Set(nul(attempt.stdout).slice(1))]};
      const before=await Promise.all([signature(original),signature(current,dirt)]);
      const latest=await repo(record.project);
      if(latest.head!==original.head||latest.branch!==original.branch||operating(latest.dir)||operating(current.dir)||
          refName(await read(current.top)(['rev-parse','--verify','refs/heads/'+record.branch]))!==current.head)
        fail('分支状态变了，刷新再试');
      if((await status(current.top)).length)fail('先提交独立分支里的改动');
      checkBusy(record.project,{terminals:false});
      try{
        await git(original.top,['merge','--no-edit','--ff','--no-autostash','refs/heads/'+record.branch]);
        return {ok:true};
      }catch(error){
        let output=error.output||'';
        if(fs.existsSync(path.join(original.dir,'MERGE_HEAD'))){
          try{await git(original.top,['merge','--abort'])}
          catch(abort){return {ok:false,error:'Git 没能撤回合并，去原项目终端查看',output:output+(abort.output||'')}}
        }
        const after=await Promise.all([signature(original),signature(current)]).catch(()=>[]);
        return {ok:false,error:before.every((value,i)=>value===after[i])?'没能合回，两个工作区保持原样':'没能合回，去终端核对两个工作区',output};
      }
    });
  }

  function remove(cwd){
    return operate(cwd,async(entry,{original,current,state})=>{
      const {record}=entry;
      const {path:dir,branch}=record;
      checkBusy(dir);
      if(await stat(dir)&&!current)fail(state.reason);
      if(current&&operating(current.dir))fail('Git 还有操作没结束，去终端处理');
      if(current&&fs.existsSync(path.join(current.dir,'locked')))fail('独立目录已被 Git 锁定，去终端解锁');
      checkBusy(dir);
      try{
        if(current&&original.branch&&original.head&&current.head&&!state.ahead&&!state.dirty){
          await git(original.top,['worktree','remove','--',dir]);
          try{await git(original.top,['branch','-d','--',branch])}catch(e){if(!e.command)throw e}
        }else{
          if(current){
            await command(trash,[dir],gitOptions(original.top,env));
            if(await stat(dir))fail('目录还在原处，没有移除');
          }
          await git(original.top,['worktree','prune','--expire','now']);
        }
      }catch(e){if(!e.command)throw e;return {ok:false,error:'没能移除独立目录',output:e.output}}
      const next=new Map(registered()).set(dir,{...entry,record:{...record,gone:true}});save(next);
      const kept=refName(await read(original.top)(['rev-parse','--verify','--quiet','refs/heads/'+branch],true))?branch:'';
      return {ok:true,kept};
    });
  }

  return {list,find,look,create,state,merge,remove};
};
