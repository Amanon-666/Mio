'use strict';
// Drive the unmodified CLI's /resume picker. Only confirm one exact match.
const {Terminal}=require('@xterm/headless');
const pty=require('node-pty');
const providers=require('../../shared/providers.cjs');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
let busy=false;
module.exports=async function importThread(id){
  if(busy)throw Error('请等待当前导入结束。');
  busy=true;
  let child,term;
  try{
    const {item,cli}=providers.lookup('agy',id);
    const all=(await providers.list()).filter(r=>r.provider==='agy');
    if(!cli||item.active||item.source!=='Antigravity'||!item.cwd)throw Error('请先等桌面任务结束并确认本机已安装 agy。');
    if(all.filter(r=>r.source===item.source&&r.title===item.title).length!==1||/[\x00-\x1f]/.test(item.title))throw Error('存在重名或无法辨认的记录，请在 AGY 中先改名。');
    term=new Terminal({cols:170,rows:42});
    child=pty.spawn(cli,[],{cwd:item.cwd,cols:170,rows:42,name:'xterm-256color'});
    child.onData(data=>term.write(data));
    async function until(test){
      for(let i=0;i<75;i++){
        await wait(180);
        const b=term.buffer.active;
        const page=Array.from({length:term.rows},(_,i)=>b.getLine(b.viewportY+i)?.translateToString(true)||'').join('\n');
        if(test(page))return;
      }
      throw Error('无法确认官方导入界面，已停止。请检查 AGY 首次登录与版本。');
    }
    await until(s=>s.includes('for shortcuts')&&/^\s*>\s*$/m.test(s));
    child.write('/resume');await wait(350);child.write('\r');
    await until(s=>s.includes('Switch Tab')&&s.includes('CLI'));
    child.write('\t');
    await until(s=>s.includes('filter by title')&&s.includes('Other'));
    child.write(item.title);
    await until(s=>s.includes('Other')&&s.split('\n').some(l=>l.trim().startsWith('> '+item.title+' ')));
    child.write('\r');
    await until(s=>s.includes('Import this conversation? (y/n)')&&s.includes(item.title));
    child.write('y');
    for(let i=0;i<45;i++){
      await wait(500);
      const rows=(await providers.list()).filter(r=>r.provider==='agy');
      const imported=rows.filter(r=>r.source==='Antigravity CLI'&&r.cwd===item.cwd&&!all.some(old=>old.id===r.id));
      if(imported.length===1&&!rows.some(r=>r.id===id&&r.source===item.source)){
        providers.remember(imported[0].id,item);
        return imported[0].id;
      }
    }
    throw Error('无法确认导入后的编号，请刷新会话列表。');
  }finally{busy=false;child?.kill();term?.dispose()}
};
