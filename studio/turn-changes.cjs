'use strict';
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {isUtf8}=require('node:buffer');
const {structuredPatch,applyPatch,formatPatch,reversePatch}=require('diff');
const maxBytes=512*1024;
const valid=text=>typeof text==='string'&&text.isWellFormed()&&!text.includes('\0')&&Buffer.byteLength(text)<=maxBytes;

// A missing leaf is allowed for a new file, but existing ancestors must
// resolve to their own paths, just as in the working-tree changes panel.
function target(cwd,name){
  if(cwd===os.homedir()||cwd===path.parse(cwd).root||cwd.split(path.sep).includes('.codex-remote-files'))return;
  if(typeof name!=='string'||name.includes('\0')||name.split(path.sep).some(s=>['..','.git','.codex-remote-files'].includes(s))||fs.realpathSync(cwd)!==cwd)return;
  const relative=path.relative(cwd,path.resolve(cwd,name));
  if(!relative||relative.split(path.sep).some(s=>!s||['.','..','.git','.codex-remote-files'].includes(s)))return;
  let file=cwd;
  for(const part of relative.split(path.sep)){
    file=path.join(file,part);
    if(fs.lstatSync(file,{throwIfNoEntry:false})&&fs.realpathSync(file)!==file)return;
  }
  return {file,relative};
}
function missing(cwd,name){
  try{
    const resolved=target(cwd,name);
    return !!resolved&&!fs.lstatSync(resolved.file,{throwIfNoEntry:false});
  }catch{return false}
}
function snapshot(cwd,name){
  try{
    const resolved=target(cwd,name);
    if(!resolved)return;
    const stat=fs.lstatSync(resolved.file,{throwIfNoEntry:false});
    if(!stat)return {...resolved,text:null};
    if(!stat.isFile()||stat.size>maxBytes)return;
    const fd=fs.openSync(resolved.file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    try{
      const text=readText(fd);
      if(text!==undefined)return {...resolved,text};
    }finally{fs.closeSync(fd)}
  }catch{return undefined}
}
function readText(fd){
  const stat=fs.fstatSync(fd);
  if(!stat.isFile()||stat.nlink!==1||stat.size>maxBytes)return;
  const bytes=Buffer.alloc(maxBytes+1);
  let n=0;
  while(n<bytes.length){
    const read=fs.readSync(fd,bytes,n,bytes.length-n,n);
    if(!read)break;
    n+=read;
  }
  const content=bytes.subarray(0,n);
  if(n>maxBytes||!isUtf8(content)||content.includes(0))return;
  return content.toString();
}
function diff(before,after){
  const patch=structuredPatch('file','file',before??'',after??'',undefined,undefined,{context:3,timeout:500});
  if(!patch)return {kind:'large',added:undefined,removed:undefined};
  let added=0,removed=0;
  for(const h of patch.hunks)for(const line of h.lines){
    if(line.startsWith('+'))added++;
    if(line.startsWith('-'))removed++;
  }
  const text=formatPatch(patch),start=text.indexOf('\n@@ ');
  return {kind:'text',added,removed,diff:start===-1?'':text.slice(start+1)};
}
// Claude reports LF content even for a CRLF file. Keep the actual bytes
// when saving a before-image. Undo always compares the complete file.
const lf=text=>text.replaceAll('\r\n','\n');
const crlf=text=>lf(text).replaceAll('\n','\r\n');
function proposal(cwd,name,input){
  const current=snapshot(cwd,input.file_path);
  const path=current?.relative||String(input.file_path||'');
  if(!current)return {path,detail:'文件超出可展示范围或无法读取。'};
  const before=current.text===null?null:lf(current.text);
  let after;
  if(name==='Write')after=typeof input.content==='string'?lf(input.content):undefined;
  else if(typeof before==='string'&&typeof input.old_string==='string'&&input.old_string&&before.includes(input.old_string)){
    after=input.replace_all?before.replaceAll(input.old_string,()=>input.new_string):before.replace(input.old_string,()=>input.new_string);
  }
  if(!valid(after))return {path,detail:'无法生成此次编辑的差异。'};
  const result=diff(before,after);
  return {path,status:before===null?'A':'M',...result,detail:result.kind==='large'?'差异较大，无法展示。':result.diff?'':'文件内容没有变化。'};
}
function completed(cwd,name,result,prior){
  if(!result||result.staged||typeof result.filePath!=='string')return;
  const current=snapshot(cwd,result.filePath);
  if(!current||current.text===null)return;
  const created=name==='Write'&&result.type==='create';
  let before=created?null:result.originalFile;
  let inferred=false;
  const hunks=Array.isArray(result.structuredPatch)?result.structuredPatch:undefined;
  if(!created&&before!==null&&before!==undefined&&!valid(before))return;
  if(!created&&!valid(before)){
    // The CLI can omit originalFile. Use the pre-tool observation if the
    // result's own patch can be applied; otherwise reconstruct for display only.
    if(prior?.relative===current.relative&&valid(prior.text)&&hunks?.length&&
       applyPatch(prior.text,{hunks},{autoConvertLineEndings:false})!==false)before=prior.text;
    else if(hunks?.length){
      before=applyPatch(current.text,reversePatch({hunks}),{autoConvertLineEndings:false});
      inferred=true;
    }else if(prior?.relative===current.relative&&valid(prior.text)){
      before=prior.text;
      inferred=true;
    }
    if(!valid(before))return;
  }
  let expected;
  if(name==='Write')expected=result.content;
  else if(hunks?.length)expected=applyPatch(before,{hunks},{autoConvertLineEndings:false});
  else if(typeof result.oldString==='string'&&result.oldString&&typeof result.newString==='string'&&before.includes(result.oldString)){
    expected=result.replaceAll?before.replaceAll(result.oldString,()=>result.newString):before.replace(result.oldString,()=>result.newString);
  }
  if(prior?.relative===current.relative&&typeof prior.text==='string'&&
      prior.text.includes('\r\n')&&lf(prior.text)===before){
    before=prior.text;
    if(valid(expected)&&crlf(expected)===current.text)expected=current.text;
  }
  if(before===current.text&&expected===before)return;
  return {path:current.relative,before,after:current.text,unsafe:inferred||!valid(expected)||expected!==current.text};
}
function acpCompleted(cwd,{path:name,oldText,newText}){
  if(oldText!==null&&!valid(oldText)||!valid(newText))return;
  const current=snapshot(cwd,name);
  if(!current||current.text===null||oldText===current.text&&newText===oldText)return;
  return {path:current.relative,before:oldText,after:current.text,unsafe:newText!==current.text};
}
function restore(cwd,record,undo){
  const expected=undo?record.after:record.before;
  const next=undo?record.before:record.after;
  const current=snapshot(cwd,record.path);
  if(!current||current.text!==expected)return false;
  if(expected===null){
    try{fs.writeFileSync(current.file,next,{flag:'wx'})}
    catch(error){if(['EEXIST','ENOENT','ENOTDIR'].includes(error.code))return false;throw error}
    return true;
  }
  // Open without truncation, compare the very descriptor that will be
  // written, then verify the pathname still identifies the same inode.
  let fd;
  try{
    fd=fs.openSync(current.file,(next===null?fs.constants.O_RDONLY:fs.constants.O_RDWR)|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
    const stat=fs.fstatSync(fd);
    if(readText(fd)!==expected||!target(cwd,record.path))return false;
    const latest=fs.lstatSync(current.file,{throwIfNoEntry:false});
    if(!latest||latest.dev!==stat.dev||latest.ino!==stat.ino)return false;
    if(next===null)fs.unlinkSync(current.file);
    else{
      fs.writeFileSync(fd,next);
      fs.ftruncateSync(fd,Buffer.byteLength(next));
    }
    return true;
  }catch(error){
    if(['ENOENT','ELOOP','ENOTDIR'].includes(error.code))return false;
    throw error;
  }finally{if(fd!==undefined)fs.closeSync(fd)}
}
module.exports={diff,proposal,completed,acpCompleted,restore,snapshot,missing};
