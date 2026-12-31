'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {assemble,repo}=require('./workspace.cjs');

const studio=name=>fs.readFileSync(path.join(repo,'studio',name),'utf8');
const {app}=assemble();
const appJs=fs.readFileSync(path.join(app,'apps/mobile-web/public/app.js'),'utf8');
function section(source,start,end){
  const from=source.indexOf(start),to=source.indexOf(end,from+start.length);
  assert.ok(from>=0&&to>from,start);
  return source.slice(from,to);
}

test('Codex 回执未到时另加的附件，和旧消息分别留底',()=>{
  const key='mac::sample',draftA={text:'',attachments:[{fileId:'a'}]},draftB={text:'',attachments:[{fileId:'b'}]};
  const posted={id:'post-a',draft:draftA},saves=new Map();
  const env={
    state:{codexControls:{steerQueue:[{sessionKey:key,payload:{composerDraft:draftA},
      inputRequest:{direct:true,hasFiles:true,clientRequestId:posted.id}}],
      composerDraftsBySession:new Map([[key,draftB]])}},
    MioDrafts:{collect:save=>save(),hasFiles:()=>false,moveFiles(){},forget(){},
      saveFiles:(id,files)=>saves.set(id,files.map(f=>f.fileId))},
    waiting:new Map(),withFiles:new Set(),rememberMountedComposerDraft(){},
    resolveComposerSessionKey:id=>id,getComposerSubmission:()=>posted,inputReceiptItem:()=>true,
    stored:files=>files,reloadKey:'reload',
    sessionStorage:{getItem:k=>k==='mio.input-receipts.v1'?posted.id:null,setItem(){},removeItem(){}},
  };
  vm.runInNewContext(section(appJs,'function composerDraftContentIdentity(', 'function clearComposerDraftIfMatching(')+
    section(appJs,'function composerAttachmentKey(', '\n}\n')+'\n}\n'+
    section(studio('composer.js'),'  MioDrafts.collect(() => {','  window.addEventListener("pageshow"'),env);
  assert.deepEqual(saves.get(key+'|'+posted.id),['a']);
  assert.deepEqual(saves.get(key),['b']);
});

test('终端短键、长粘贴和回车按原顺序写入，切换通道有写入边界',async()=>{
  const lineWrites=[],requests=[];
  const socket={send:frame=>lineWrites.push(JSON.parse(frame))};
  let line=socket,enter;
  const env={id:'t',crypto:require('node:crypto'),term:{onData:fn=>{enter=fn}},typingLine:()=>line,
    api:(_,data)=>new Promise(resolve=>requests.push({data,resolve})),say:error=>assert.fail(error)};
  vm.runInNewContext(section(studio('board.js'),'    // Without the direct line',"    // The relay's copy of the screen"),env);
  const paste='x'.repeat(4095)+'😀'+'字'.repeat(4500);
  void enter('a');
  assert.equal(lineWrites[0]?.input,'a','短键立即直发');
  void enter(paste);
  void enter('\r');
  assert.equal(requests.length,0,'之前的短键还在长连接上，长粘贴不能走 POST 抢先');
  assert.equal(lineWrites.map(row=>row.input).join(''),'a'+paste+'\r');
  assert.ok(lineWrites.every(row=>!/[\uD800-\uDBFF]$/.test(row.input)),'分片保留代理对');
  line=null;
  const fallback=enter('z');
  assert.equal(requests.length,1);
  assert.ok(requests[0].data.after,'切到 POST 时先核对旧连接的写入');
  line=socket;
  void enter('q');
  assert.notEqual(lineWrites.at(-1).input,'q','等 POST 确认后才回到长连接');
  requests.shift().resolve();
  await fallback;
  assert.equal(lineWrites.at(-1).input,'q');
});

test('删除未发送的 Codex 排队项会接回前序，送达不明仍保留阻断',()=>{
  const sessionKey='mac::one',queued=(id,previousRequestId,extra={})=>({
    id,sessionKey,status:'queued',payload:{clientRequestId:id,previousRequestId,expectedRunId:'run'},...extra,
  });
  const a=queued('a','last'),b=queued('b','a'),c=queued('c','b'),d=queued('d','c'),
    other={...queued('other','b'),sessionKey:'mac::other'};
  const codexControls={steerQueue:[a,b,c,d,other]};
  const memories=[];
  const env={state:{codexControls},window:{clearTimeout(){}},
    findSteerQueueItem:id=>codexControls.steerQueue.find(item=>item.id===id),
    persistSteerQueue:()=>memories.push(JSON.parse(JSON.stringify(codexControls.steerQueue))),
    resolveComposerSessionKey:key=>key,saveTabInputs(){}};
  vm.runInNewContext(section(appJs,'function removeSteerQueueItem(', 'function clearSteerQueueForSession('),env);
  env.removeSteerQueueItem('b');
  assert.equal(c.payload.previousRequestId,'a');
  assert.equal(other.payload.previousRequestId,'b');
  assert.equal(c.payload.expectedRunId,'run');
  assert.equal(memories.at(-1).find(item=>item.id==='c').payload.previousRequestId,'a');
  a.status='input_unknown';
  a.inputRequest={clientRequestId:'a'};
  env.removeSteerQueueItem('a');
  assert.equal(c.payload.previousRequestId,'a');
  assert.equal(d.payload.previousRequestId,'c');
});

test('Codex 新对话使用仍可用的旧目录，目录缺失或明确掉登录时才拦',async()=>{
  const launches=[],sent=[];
  const env={window:{},sessionStorage:{length:0},MioLaunch:{workspaceOnly:true,loginCommand:'mio login'},
    state:{sessions:[],codexControls:{modelCatalogByKey:new Map()}},MioComposer:{missingModel:()=>''},startManagedSession:async data=>{launches.push(data);return {sessionId:'live',live:true}},
    getComposerOptionsForSession:()=>({}),MioReply:{move(){}},getSessionKey:()=>'mac::live',
    composerSubmissionSignature:()=>'signature',getOrCreateComposerSubmissionId:()=>'request',
    submitSessionDraft:async (session,draft)=>sent.push(draft.text),supportedEffortValues:()=>['high'],
    reasoningCapabilityForModel:()=>({}),usesMioCatalog:()=>true,mioThreadKey:()=>'mac::live',activeModelCatalogKey:()=>'live-catalog',
    getActiveModelCatalog:()=>null,
    mioThreadModels:new Map(),notify:error=>assert.fail(error)};
  vm.runInNewContext(studio('start-chat.js'),env);
  const {submitCodex}=env.window.MioStart({visible:()=>null,notify:env.notify});
  const item={id:'draft:sample',host:'mac',cwd:'/project'},row={id:'sample-codex',efforts:['high']};
  const draft={text:'继续',files:[],catalog:{error:'目录刷新超时',value:{models:[row],appliedModel:row.id,
    appliedEffort:'high',stale:true}}};
  await submitCodex(item,draft,[]);
  assert.deepEqual(sent,['继续']);
  assert.equal(launches[0].selection.model,row.id);
  assert.equal(env.mioThreadModels.get('mac::live').models[0].reasoningLevels[0],'high');
  assert.equal(env.state.codexControls.modelCatalogByKey.get('live-catalog').mio.stale,true);
  await assert.rejects(submitCodex(item,{...draft,catalog:{error:'目录刷新超时'}},[]),/目录刷新超时/);
  await assert.rejects(submitCodex(item,{...draft,catalog:{value:{...draft.catalog.value,loginNeeded:true}}},[]),/还没登录/);
  assert.equal(launches.length,1);
});
