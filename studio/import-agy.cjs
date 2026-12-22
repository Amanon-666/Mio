'use strict';
// Only the official /resume → Other picker can copy an App conversation.
// ACP can resume the resulting CLI ID, never the App ID.
const {Terminal}=require('@xterm/headless');
const {randomUUID}=require('node:crypto');
const pty=require('node-pty');
const providers=require('../../shared/providers.cjs');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const quote=value=>"'"+value.replaceAll("'","'\\''")+"'";
let busy=false;

function launchSettings(marker){
  // The CLI invokes statusLine via sh. Only the current Node executable and
  // our fixed program go into the command. No title, directory or user input.
  const script='const {conversation_id,agent_state}=JSON.parse(require("node:fs").readFileSync(0,"utf8"));'+
    'if(agent_state==="idle")console.log("'+marker+'"+(conversation_id||"-"));';
  return JSON.stringify({pickerGrouping:'none',statusLine:{
    type:'command',enabled:true,command:quote(process.execPath)+' -e '+quote(script)
  }});
}

function environment(){
  const env={TERM:'xterm-256color'};
  for(const key of ['HOME','PATH','SHELL','USER','LOGNAME','LANG','LC_ALL','LC_CTYPE','TMPDIR','TZ']){
    if(process.env[key]!==undefined)env[key]=process.env[key];
  }
  return env;
}

async function importCopy({item,cli,existing},env){
  const marker='mio-'+randomUUID()+':';
  const identity=new RegExp(marker+'([a-f0-9-]{36}|-)(?:\\s|$)','i');
  const term=new Terminal({cols:220,rows:42,scrollback:0,allowProposedApi:true});
  let child,exited=false,confirmed=false;
  async function until(test){
    for(let i=0;i<80&&!exited;i++){
      await wait(180);
      const b=term.buffer.active;
      const page=Array.from({length:term.rows},(_,i)=>b.getLine(b.viewportY+i)?.translateToString(true)||'').join('\n');
      const result=test(page);
      if(result)return result;
    }
    throw Error(confirmed?'无法核实新副本编号，请查看 Antigravity CLI 记录。消息未发送。':
      '未能确认官方导入界面。请在 agy 的 /resume → Other 中检查目标对话。');
  }
  try{
    child=pty.spawn(cli,['--no-server','--settings',launchSettings(marker)],
      {cwd:item.cwd,cols:term.cols,rows:term.rows,name:env.TERM,env});
    child.onData(data=>term.write(data));
    child.onExit(()=>{exited=true});
    const initial=await until(s=>/^\s*>\s*$/m.test(s)&&s.match(identity)?.[1]);
    child.write('/resume');await wait(350);child.write('\r');
    await until(s=>s.includes('Switch Tab')&&s.includes('CLI'));
    child.write('\t');
    await until(s=>s.includes('filter by title')&&s.includes('Other'));
    child.write(item.id);
    // The search also matches titles and first prompts. Confirm both the
    // complete UUID filter and the target label before selecting the row.
    const selected=s=>{
      const lines=s.split('\n').map(l=>l.trim());
      const labels=lines.filter(l=>l.replace(/^> /,'').startsWith(item.title+' '));
      return s.includes('Other')&&labels.length===1&&labels[0].startsWith('> ')&&
        lines.some(l=>l!==labels[0]&&l.includes(item.id));
    };
    const question='Import this conversation? (y/n)';
    await until(s=>selected(s)&&!s.includes(question));
    child.write('\r');
    await until(s=>s.includes(question)&&s.includes(item.title));
    const current=providers.lookup('agy',item.id).item;
    if(current.source!==item.source||current.active||current.cwd!==item.cwd||current.updatedAt!==item.updatedAt)
      throw Error('桌面对话已变化，请刷新后重新选择。');
    confirmed=true;
    child.write('y');
    return await until(s=>{
      const id=s.match(identity)?.[1];
      if(!id||id==='-'||id===initial||id===item.id||existing.has(id)||s.includes(question))return;
      // The search index may lag behind the active CLI ID.
      if(providers.agyCopyReady(item,id))return id;
    });
  }finally{
    if(child&&!exited){
      child.kill();
      for(let i=0;i<20&&!exited;i++)await wait(50);
      if(!exited)child.kill('SIGKILL');
    }
    term.dispose();
  }
}

module.exports=async function importThread(id){
  if(busy)throw Error('请等待当前导入结束。');
  busy=true;
  try{
    const source=providers.agyImport(id);
    if(!source.copy&&source.item.active)throw Error('请先等桌面任务结束，再导入副本。');
    if(source.copy&&!providers.agyCopyReady(source.item,source.copy))
      throw Error('找不到已导入的 CLI 副本，请先核对 Antigravity 记录。');
    const env=environment();
    const copy=source.copy||await importCopy(source,env);
    if(!source.copy)providers.remember(copy,source.item);
    // Check the official CLI's idle status after the picker has exited.
    try{await providers.command('agy',copy,env)}
    catch{throw Error('副本已存在，但无法确认会话空闲。请检查 Antigravity CLI 后再继续。')}
    return copy;
  }finally{busy=false}
};
