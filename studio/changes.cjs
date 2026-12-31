// The caller resolves the local conversation's directory. A requested path
// must also occur in a fresh Git change set scoped to that directory.
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {pipeline}=require('node:stream/promises');
const {isUtf8}=require('node:buffer');
const fs=require('node:fs/promises');
const path=require('node:path');
const run=promisify(execFile);
const maxBytes=512*1024;
const scope=['--','.',':(exclude,glob)**/.codex-remote-files/**',':(exclude,glob)**/.codex-remote-files'];
const diff=['diff','--relative','--no-ext-diff','--no-textconv','--no-color','--find-renames','--ignore-submodules=all'];
function fail(message,status=409){throw Object.assign(new Error(message),{status})}

// Even a literal Git pathspec includes descendants if a file became a
// directory (or vice versa). Exclude children from a single-file request.
function exact(name){return [':(literal)'+name,':(exclude,literal)'+name+'/']}

function tracked(bytes){
  const fields=bytes.toString().split('\0'),files=new Map();
  let i=0;
  // --raw -z puts the source before the destination on a rename.
  while(fields[i]?.startsWith(':')){
    const [before,after,blob,next,code]=fields[i++].slice(1).split(' ');
    const status=code[0],from=status==='R'?fields[i++]:undefined;
    const name=fields[i++];
    const special=[before,after].some(m=>m!=='000000'&&!m.startsWith('100'));
    files.set(name,{path:name,status,from,before,after,blob,next,special});
  }
  // --numstat -z uses an empty name and two extra fields on a rename.
  while(fields[i]){
    const field=fields[i++],match=/^(\d+|-)\t(\d+|-)\t/.exec(field);
    let name=field.slice(match[0].length);
    if(!name){i++;name=fields[i++]}
    const row=files.get(name);
    if(match[1]==='-')row.binary=true;
    else {row.added=Number(match[1]);row.removed=Number(match[2])}
  }
  return files;
}

// Read-only Git access. No locks, hooks, filters or network.
const flags=['--no-optional-locks','-c','core.fsmonitor=false','-c','core.bigFileThreshold=512k'];
const quiet=(env=process.env)=>({PATH:env.PATH,HOME:env.HOME,XDG_CONFIG_HOME:env.XDG_CONFIG_HOME,GIT_CONFIG_NOSYSTEM:env.GIT_CONFIG_NOSYSTEM,
  LC_ALL:'C',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'});
function reader(cwd,signal,env){
  const options={cwd,encoding:'buffer',signal,timeout:12000,maxBuffer:signal?256*1024:8*1024*1024,env:quiet(env)};
  async function git(args,acceptOne=false,input){
    try{
      const cmd=run('git',[...flags,...args],options);
      if(input)await Promise.all([cmd,pipeline([input],cmd.child.stdin)]);
      return (await cmd).stdout;
    }catch(e){
      if(acceptOne&&e.code===1)return e.stdout;
      if(args[0]==='rev-parse'&&e.code===128&&e.stderr.toString().includes('not a git repository'))return null;
      fail('无法读取项目改动，请检查本机目录和 Git 状态。');
    }
  }
  async function plain(){
    // --no-textconv alone still runs configured clean filters on worktree files.
    const filters=await git(['config','--null','--name-only','--get-regexp','^filter\\..*\\.(clean|process)$'],true);
    for(const key of filters.toString().split('\0').filter(Boolean)){
      flags.push('-c',key+'=','-c',key.slice(0,key.lastIndexOf('.'))+'.required=false');
    }
  }
  return {git,plain};
}

const refName=bytes=>bytes.toString().replace(/\n$/,'');
const pushRemote=remotes=>remotes.length===1?remotes[0]:remotes.includes('origin')?'origin':'';
// The page that opens a pull request, or shows the one there already is.
function proposal(url,branch){
  const match=/^(?:https?:\/\/(?:[^@/]+@)?|ssh:\/\/git@|git@)(?:ssh\.)?github\.com(?::443)?[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(url);
  return match?'https://github.com/'+match[1]+'/compare/'+branch.split('/').map(encodeURIComponent).join('/')+'?expand=1':'';
}
async function branchState(git,head){
  const [symbolic,remotes,gitDir]=await Promise.all([
    git(['symbolic-ref','--quiet','HEAD'],true),git(['remote']),git(['rev-parse','--absolute-git-dir'])
  ]);
  const branch=refName(symbolic).slice('refs/heads/'.length),dir=refName(gitDir);
  const flags=[['MERGE_HEAD','merge'],['rebase-merge','rebase'],['rebase-apply','rebase'],
    ['CHERRY_PICK_HEAD','cherry-pick'],['REVERT_HEAD','revert']];
  const underway=await Promise.all(flags.map(async ([file,op])=>{
    try{await fs.access(path.join(dir,file));return op}catch(e){if(e.code!=='ENOENT')throw e}
  }));
  let operation=underway.find(Boolean)||'';
  if(!operation){
    try{
      const todo=await fs.readFile(path.join(dir,'sequencer/todo'),'utf8');
      operation=/^revert\s/m.test(todo)?'revert':'cherry-pick';
    }catch(e){if(e.code!=='ENOENT')throw e}
  }
  const names=refName(remotes).split('\n').filter(Boolean),remote=pushRemote(names);
  let upstream='',ahead=0,behind=0,against='',propose='';
  if(branch){
    const [ref,short]=refName(await git(['for-each-ref','--format=%(upstream)%00%(upstream:short)','refs/heads/'+branch])).split('\0');
    upstream=short||'';
    if(head&&ref&&refName(await git(['rev-parse','--verify','--quiet',ref],true))){
      against=ref;
      // The branch pull requests go to does not get one of its own.
      const [,,at,...rest]=ref.split('/'),name=rest.join('/');
      const main=refName(await git(['symbolic-ref','--quiet','refs/remotes/'+at+'/HEAD'],true)).split('/').slice(3).join('/');
      if(ref.startsWith('refs/remotes/')&&(main?name!==main:!['main','master'].includes(name)))
        propose=proposal(refName(await git(['config','--get','remote.'+at+'.url'],true)),name);
      [ahead,behind]=refName(await git(['rev-list','--left-right','--count','HEAD...'+ref])).split(/\s+/).map(Number);
    }else if(head&&remote){
      for(const name of ['HEAD','main','master']){
        const guess='refs/remotes/'+remote+'/'+name;
        if(refName(await git(['rev-parse','--verify','--quiet',guess],true))){against=guess;break}
      }
      ahead=Number(refName(await git(['rev-list','--count','HEAD','--not','--remotes='+remote])));
    }
  }
  return {branch:branch||head.slice(0,8),detached:!branch,upstream,ahead,behind,hasRemote:!!names.length,remote,operation,against,propose};
}
// Commits that nobody else has yet: on a branch of its own, since it left the
// project's branch, otherwise since the last push.
async function committed(git,against){
  const point=refName(await git(['merge-base','HEAD',against],true));
  if(!point)return;
  const titles=refName(await git(['log','--format=%s','--max-count=200',point+'..HEAD'])).split('\n').filter(Boolean);
  if(!titles.length)return;
  const files=tracked(await git([...diff,'--raw','--numstat','--no-abbrev','-z',point,'HEAD',...scope]));
  return {point,titles,files};
}

async function changes(cwd,{op,path:requested,done},{env,tip}={}){
  if(op!=='changes'||!path.isAbsolute(cwd)||cwd.split('/').includes('.codex-remote-files'))fail('请选择本机项目。',400);
  if(requested!==undefined&&(typeof requested!=='string'||requested.split('/').some(s=>!s||s==='.'||s==='..'||s==='.git'||s==='.codex-remote-files')))
    fail('文件不在改动列表中。',400);
  const {git,plain}=reader(cwd,undefined,env);
  const rev=await git(['rev-parse','--verify','--quiet','HEAD'],true);
  if(rev===null)return {git:false,files:[]};
  const head=rev.toString().trim();
  // An unborn branch compares against an empty tree. hash-object without -w
  // computes its ID without installing the object in the repository.
  if(done){
    const against=tip||head&&(await branchState(git,head)).against;
    const past=against&&await committed(git,against),file=past?.files.get(requested);
    if(!file)fail('这个文件已不在改动列表里，刷新再看',404);
    return settled(git,past.point,file);
  }
  const base=head||(await git(['hash-object','-t','tree','/dev/null'])).toString().trim();
  await plain();
  const [raw,others]=await Promise.all([
    git([...diff,'--raw','--numstat','--no-abbrev','-z',base,...scope]),
    git(['ls-files','--others','--exclude-standard','-z',...scope])
  ]);
  const files=tracked(raw);
  for(const name of others.toString().split('\0')){
    if(!name||name.endsWith('/'))continue;
    const previous=files.get(name);
    // A staged removal may have a new untracked file at the same path.
    if(previous?.status==='D')files.set(name,{...previous,status:'M',untracked:true,added:undefined,removed:undefined});
    else if(!previous)files.set(name,{path:name,status:'A',untracked:true});
  }
  if(requested===undefined){
    const [branch,staged,prefix]=await Promise.all([branchState(git,head),
      git(['diff','--cached','--name-only','--no-renames','-z',base,'--']),git(['rev-parse','--show-prefix'])]);
    const indexed=new Set(staged.toString().split('\0').filter(Boolean)),basePath=refName(prefix);
    const rows=[...files.values()],result=[];
    for(let start=0;start<rows.length;start+=64){
      result.push(...await Promise.all(rows.slice(start,start+64).map(async row=>{
        const {path:name,status,from,added,removed,binary,untracked,blob}=row;
        const stat=status==='D'?null:await fs.lstat(path.join(cwd,name)).catch(e=>{
          if(!['ENOENT','ENOTDIR'].includes(e.code))throw e;
        });
        return {path:name,status,from,added,removed,binary,untracked,special:!!(row.special||stat&&!stat.isFile()),
          staged:indexed.has(basePath+name)||!!from&&indexed.has(basePath+from),
          version:[blob,stat?.ino,stat?.size,stat?.mtimeMs,stat?.ctimeMs].join(':')};
      })));
    }
    const {against,...shown}=branch,past=head&&(tip||against)&&await committed(git,tip||against);
    return {git:true,head:head.slice(0,8),...shown,hasStaged:!!indexed.size,files:result,
      ...past&&{done:{titles:past.titles,files:[...past.files.values()].map(({path,status,from,added,removed,binary,special,blob,next})=>
        ({path,status,from,added,removed,binary,special,version:blob+':'+next}))}}};
  }
  const file=files.get(requested);
  if(!file)fail('该文件已不在改动列表中，请刷新。',404);
  if(file.special)return {kind:'special'};
  const current=file.status!=='D';
  const result={current};
  if(current){
    try{
      const root=await fs.realpath(cwd),target=path.join(root,requested);
      const stat=await fs.lstat(target);
      if(!stat.isFile()||await fs.realpath(target)!==target)return {kind:'special'};
      result.size=stat.size;
    }catch{fail('文件已变动或无法读取，请刷新。')}
  }
  if(file.status!=='A'&&file.before!=='000000'){
    result.previousSize=Number((await git(['cat-file','-s',file.blob])).toString());
  }
  if(result.size>maxBytes||result.previousSize>maxBytes)return {...result,kind:'large'};
  if(file.binary)return {...result,kind:'binary'};
  let patch;
  if(file.untracked||file.from){
    // Feed the exact HEAD blob to Git when the old path is no longer in
    // the index. No temporary copies or index changes are needed.
    const old=file.status==='A'?null:await git(['cat-file','blob',file.blob]);
    patch=await git(['diff','--no-index','--no-color','--no-ext-diff','--no-textconv','--',old?'-':'/dev/null','./'+requested],true,old);
  }else patch=await git([...diff,'--unified=3',base,'--',...exact(requested)]);
  return shape(patch,file,result);
}
// One file between two commits. Neither the index nor the folder is read.
async function settled(git,point,file){
  if(file.special)return {kind:'special'};
  const current=file.status!=='D',result={current};
  const length=async blob=>Number((await git(['cat-file','-s',blob])).toString());
  if(current)result.size=await length(file.next);
  if(file.status!=='A')result.previousSize=await length(file.blob);
  if(result.size>maxBytes||result.previousSize>maxBytes)return {...result,kind:'large'};
  if(file.binary)return {...result,kind:'binary'};
  const names=[file.path,file.from].filter(Boolean).flatMap(exact);
  return shape(await git([...diff,'--unified=3',point,'HEAD','--',...names]),file,result);
}
function shape(patch,file,result){
  if(!isUtf8(patch)||patch.includes(0))return {...result,kind:'binary'};
  const text=patch.toString();
  const start=text.search(/^@@ /m);
  if(start===-1){
    if(/^Binary files /m.test(text))return {...result,kind:'binary'};
    return {...result,kind:'metadata',mode:file.status==='M'&&!file.untracked&&file.before!==file.after?file.after:undefined};
  }
  const hunks=text.slice(start);
  if(hunks.length>maxBytes||hunks.split('\n',3001).length>3000)return {...result,kind:'large'};
  return {...result,kind:'text',diff:hunks};
}

// One budget for the entire automatic observation. A large checkout can
// skip evidence without making its answer wait on every Git command.
const maxObserved=4000;
async function stamp(cwd,name){
  try{
    const s=await fs.lstat(path.join(cwd,name));
    return [s.mtimeMs,s.size,s.ino].join();
  }catch(e){
    if(e.code==='ENOENT'||e.code==='ENOTDIR')return '';
    throw e;
  }
}
async function mark(cwd,signal=AbortSignal.timeout(1000)){
  if(!cwd||!path.isAbsolute(cwd)||cwd===process.env.HOME)return;
  try{
    cwd=await fs.realpath(cwd);
    if(cwd===process.env.HOME||cwd===path.parse(cwd).root||cwd.split('/').includes('.codex-remote-files'))return;
    const {git,plain}=reader(cwd,signal);
    const rev=await git(['rev-parse','--verify','--quiet','HEAD'],true);
    if(rev===null)return;
    await plain();
    const prefix=(await git(['rev-parse','--show-prefix'])).toString().replace(/\n$/,'');
    const rows=(await git(['status','--porcelain=v1','-z','--no-renames','--untracked-files=all','--ignore-submodules=all',...scope])).toString().split('\0').filter(Boolean);
    if(rows.length>maxObserved)return;
    const files=new Map();
    for(let start=0;start<rows.length;start+=64){
      signal.throwIfAborted();
      await Promise.all(rows.slice(start,start+64).map(async row=>{
        const name=row.slice(3+prefix.length),code=row.slice(0,2);
        files.set(name,{code,stamp:await stamp(cwd,name)});
      }));
    }
    return {cwd,head:rev.toString().trim(),files};
  }catch{return undefined}
}
async function since(before){
  const signal=AbortSignal.timeout(1000);
  const after=before&&await mark(before.cwd,signal);
  if(!after)return;
  const changed=new Map();
  if(before.head!==after.head){
    if(!before.head)return;
    try{
      const fields=(await reader(before.cwd,signal).git([...diff,'--no-renames','--name-status','-z',before.head,after.head,...scope])).toString().split('\0');
      if(fields.length>2*maxObserved+1)return;
      for(let i=0;fields[i];i+=2)changed.set(fields[i+1],fields[i][0]);
    }catch{return undefined}
  }
  for(const [name,now] of after.files){
    const old=before.files.get(name);
    if(old?.stamp===now.stamp)continue;
    changed.set(name,!now.stamp?'D':!old&&(now.code==='??'||now.code.includes('A'))?'A':'M');
  }
  // Work present before may since have been undone, or been committed as is.
  for(const name of before.files.keys())
    if(!after.files.has(name)&&!changed.has(name))changed.set(name,'M');
  // A commit of unchanged earlier work is not a new edit.
  if(before.head!==after.head)for(const [name,old] of before.files){
    if(after.files.has(name)||!changed.has(name))continue;
    if(signal.aborted)return;
    try{if(await stamp(before.cwd,name)===old.stamp)changed.delete(name)}
    catch{return undefined}
  }
  return [...changed].sort(([a],[b])=>a<b?-1:1).map(([path,status])=>({path,status}));
}
module.exports=Object.assign(changes,{mark,since,reader,flags,quiet,scope,exact,refName,proposal});
