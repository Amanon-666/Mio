'use strict';
const {spawn}=require('node:child_process');
const fs=require('node:fs/promises');
const path=require('node:path');
const changes=require('./changes.cjs');
const {reader,exact,refName}=changes;

const queues=new Map();
const labels={commit:'提交没成功',push:'推送没成功',pull:'没能快进拉取',discard:'没能丢弃改动'};
const fail=(message,status=409)=>{throw Object.assign(Error(message),{status})};

function command(file,args,{cwd,env,timeout,input,acceptOne=false,withCode=false}){
  return new Promise((resolve,reject)=>{
    const child=spawn(file,args,{cwd,env,detached:true,stdio:[input===undefined?'ignore':'pipe','pipe','pipe']});
    let output=Buffer.alloc(0),stdout=Buffer.alloc(0),timedOut=false,kill;
    const tail=(before,chunk,max)=>Buffer.concat([before,chunk]).subarray(-max);
    child.stdout.on('data',chunk=>{stdout=tail(stdout,chunk,256*1024);output=tail(output,chunk,4096)});
    child.stderr.on('data',chunk=>{output=tail(output,chunk,4096)});
    if(child.stdin){
      child.stdin.on('error',()=>{});
      child.stdin.end(input);
    }
    function stop(signal){
      try{if(child.pid)process.kill(-child.pid,signal)}catch(e){if(e.code!=='ESRCH')throw e}
    }
    const timer=setTimeout(()=>{timedOut=true;stop('SIGTERM');kill=setTimeout(()=>stop('SIGKILL'),750)},timeout);
    child.on('error',e=>reject(Object.assign(e,{command:true,output:output.toString()})));
    child.on('close',code=>{
      clearTimeout(timer);clearTimeout(kill);
      if(!timedOut&&(code===0||acceptOne&&code===1))resolve(withCode?{code,stdout}:stdout);
      else reject(Object.assign(Error('Git 操作失败'),{command:true,output:output.toString(),timedOut}));
    });
  });
}

function gitOptions(cwd,env){
  const options={cwd,env:{...env,GIT_TERMINAL_PROMPT:'0',GIT_ASKPASS:'/usr/bin/false',SSH_ASKPASS_REQUIRE:'never',
    GIT_EDITOR:'/usr/bin/false',GIT_SEQUENCE_EDITOR:'/usr/bin/false',GCM_INTERACTIVE:'Never'},timeout:120000};
  for(const name of ['GIT_DIR','GIT_COMMON_DIR','GIT_WORK_TREE','GIT_INDEX_FILE','GIT_PREFIX','GIT_LITERAL_PATHSPECS',
    'GIT_GLOB_PATHSPECS','GIT_NOGLOB_PATHSPECS','GIT_ICASE_PATHSPECS'])delete options.env[name];
  return options;
}

async function serialize(key,task){
  const prior=queues.get(key)||Promise.resolve();
  const next=prior.catch(()=>{}).then(task);
  queues.set(key,next);
  try{return await next}
  finally{if(queues.get(key)===next)queues.delete(key)}
}

async function safeFile(cwd,name){
  const parts=name.split('/');
  let target=cwd;
  for(const [i,part] of parts.entries()){
    target=path.join(target,part);
    try{
      const stat=await fs.lstat(target);
      if(i===parts.length-1?stat.isFile():stat.isDirectory())continue;
      fail('链接、目录和特殊文件不能操作');
    }catch(e){if(e.code==='ENOENT')return null;throw e}
  }
  return target;
}

async function write(cwd,data,{env=process.env,trash='/usr/bin/trash'}={}){
  const {op}=data;
  if(!Object.hasOwn(labels,op))fail('不支持这个 Git 操作',400);
  if(typeof cwd!=='string'||!path.isAbsolute(cwd)||cwd.split('/').includes('.codex-remote-files'))fail('请选择本机项目',400);
  cwd=await fs.realpath(cwd);
  const {git:read}=reader(cwd,undefined,env);
  const repo=await read(['rev-parse','--path-format=absolute','--git-common-dir']);
  if(!repo)fail('这个项目没有使用 Git');
  const key=await fs.realpath(refName(repo));
  return serialize(key,async()=>{
    if(await fs.realpath(cwd)!==cwd)fail('项目目录变了，重新打开再试');
    const result=await changes(cwd,{op:'changes'},{env});
    if(!result.git)fail('这个项目没有使用 Git');
    if(result.operation)fail('Git 正在处理 '+result.operation+'，到终端继续');
    const options=gitOptions(cwd,env);
    const git=(args,extra)=>command('git',args,{...options,...extra});
    const config=async(...args)=>refName(await git(['config',...args],{acceptOne:true}));
    function select(name){
      const file=result.files.find(row=>row.path===name);
      if(!file||name.includes('\0')||name.split('/').some(s=>!s||s==='.'||s==='..'||s==='.git'||s==='.codex-remote-files'))
        fail('文件不在最新的改动列表中，刷新再试',400);
      if(file.special)fail('链接、目录和特殊文件不能操作');
      return file;
    }
    try{
      if(op==='commit'){
        if(!Array.isArray(data.paths)||!data.paths.length||typeof data.message!=='string'||!data.message.trim())
          fail('勾选文件并填写提交说明',400);
        const files=[...new Set(data.paths)].map(select),names=new Set();
        for(const file of files){
          await safeFile(cwd,file.path);
          if(file.from){
            if(await safeFile(cwd,file.from))fail('重命名的原路径又有文件，先到终端处理');
            names.add(file.from);
          }
          names.add(file.path);
        }
        const added=files.filter(file=>file.untracked).flatMap(file=>exact(file.path));
        if(added.length)await git(['add','--',...added]);
        try{
          await git(['commit','--only','-F','-','--',...[...names].flatMap(exact)],{input:data.message});
        }catch(error){
          const head=refName(await read(['rev-parse','--verify','--quiet','HEAD'],true));
          if(head.slice(0,8)!==result.head)return {ok:false,error:'提交状态变了，先核对 Git 记录',output:error.output};
          if(added.length)try{await git(['rm','--cached','-f','--ignore-unmatch','--',...added])}
          catch(rollback){return {ok:false,error:'提交没成功，暂存未能恢复',output:error.output+rollback.output}}
          throw error;
        }
      }else if(op==='discard'){
        const file=select(data.path);
        const current=await safeFile(cwd,file.path);
        if(file.from&&await safeFile(cwd,file.from))fail('重命名的原路径又有文件，先到终端处理');
        if(current){
          await command(trash,[current],options);
          if(await safeFile(cwd,file.path))fail('原路径还有文件，没有恢复原版');
        }
        if(file.status!=='A'||file.staged)try{
          if(result.head)await git(['restore','--source=HEAD','--staged','--worktree','--',
            ...exact(file.path),...(file.from?exact(file.from):[])]);
          else await git(['rm','--cached','-f','--ignore-unmatch','--',...exact(file.path)]);
        }catch(error){
          if(current)return {ok:false,error:'文件已放进废纸篓，Git 没能恢复原版',output:error.output};
          throw error;
        }
      }else{
        if(result.detached||!result.head)fail('先切到有提交的分支');
        if(op==='push'&&!result.upstream&&!result.remote)fail('没有可选的推送远端，到终端选择');
        if(op==='pull'&&!result.upstream)fail('当前分支没有上游');
        const ssh=env.GIT_SSH_COMMAND||await config('--get','core.sshCommand')||env.GIT_SSH||'ssh';
        options.env.GIT_SSH_COMMAND=ssh+' -o BatchMode=yes';
        if(op==='push'){
          const remote=result.upstream?await config('--get','branch.'+result.branch+'.pushRemote')||
            await config('--get','remote.pushDefault')||await config('--get','branch.'+result.branch+'.remote')||'origin':result.remote;
          const mirror=await config('--bool','--get','remote.'+remote+'.mirror');
          const refs=result.upstream?await config('--null','--get-all','remote.'+remote+'.push'):'';
          if(mirror==='true'||refs.split('\0').some(ref=>ref.startsWith('+')))fail('远端配置会强制推送，到终端核对');
          await git(result.upstream?['push','--no-force']:['push','--no-force','-u','--',remote,'HEAD']);
        }else await git(['pull','--ff-only']);
      }
      return {ok:true};
    }catch(e){
      if(!e.command)throw e;
      return {ok:false,error:e.timedOut?'Git 操作超时，先核对当前状态':labels[op],output:e.output};
    }
  });
}

module.exports=Object.assign(write,{serialize,command,gitOptions});
