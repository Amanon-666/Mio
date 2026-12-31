// Developer-only smoke check. Pass the assembled apps/mobile-web/public path.
// Uses Playwright with Chrome. No running Mio, login or model is required.
'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

const root = path.resolve(process.argv[2]);
const cwd = '/example/course', now = Date.now(), host = 'mac';
const chats = ['claude', 'agy'].map((provider, i) => ({
  provider, host, cwd, id:provider+':mac:check-'+i, kind:'chat', title:provider,
  updated:now-i, state:'idle', available:true, revision:1
}));
const sessions = ['Alpha', 'Bravo'].map((title,i) => {
  const sessionId = '01234567-89ab-4def-8012-3456789abc0'+i;
  return { hostId:host, sessionId, nativeThreadId:sessionId, conversationKey:sessionId,
    title, cwd, source:'rollout', lastUpdatedAt:new Date(now-i).toISOString(),
    latestUserMessage:title, messageCount:1, state:'idle', runtime:{phase:'idle'} };
});

// A Claude conversation started in the user's own terminal. The registration
// changes underneath the page, as it does when that terminal is used or closed.
const outside = {provider:'claude',id:'fedcba98-7654-4321-8fed-cba987654321',source:'Claude Code',cwd,title:'Pelican',
  updatedAt:new Date().toISOString()};
let hold = 'open', written = ['画一只鹈鹕','画好了。'];
const held = () => ({...outside,active:!!hold,activity:hold||undefined,canResume:!hold,resumeReason:hold?'原终端占用 '+hold:''});

// What a conversation's running reply reads when its page asks for it again.
const replies = {};
async function offline(route) {
  const req = route.request(), url = new URL(req.url()), name = url.pathname;
  if (url.origin !== 'https://mio.test') return route.abort();
  if (!name.startsWith('/api/')) {
    const file = name === '/model-reasoning.js' ? '../../../shared/model-reasoning.js'
      : name === '/' ? 'index.html' : name.slice(1);
    return route.fulfill({path:path.join(root,file)});
  }
  const body = req.postDataJSON() || {}, session = sessions.find(s => name.includes(s.sessionId));
  let json = {};
  if (name === '/api/hosts') json = {hosts:[{hostId:host,label:'Mac',platform:'darwin',online:true}]};
  if (name === '/api/hosts/mac/sessions') json = {sessions};
  if (name === '/api/mio-board/board') json = {rev:1,cards:{},routes:[],live:[],terminals:[],jobs:[],native:[],rounds:[],sources:[],capabilities:{}};
  if (name === '/api/mio-board/dialogs') json = {items:chats,inactive:[],groups:[]};
  if (name === '/api/mio-board/inventory') json = {rows:[held()],errors:[]};
  if (name === '/api/mio-board/activity') json = {rows:hold?[{provider:'claude',id:outside.id,activity:hold}]:[],unknown:[]};
  if (name === '/api/mio-board/detail') json = {...held(),before:null,more:false,notice:'',
    messages:written.map((text,i)=>({role:i%2?'assistant':'user',text}))};
  if (name === '/api/mio-board/chat' && body.op === 'models')
    json = {models:[{id:'m',name:'M',levels:[]}],appliedModel:'m'};
  if (name === '/api/mio-board/chat' && body.op === 'details') {
    const item = chats.find(x => x.id === body.id);
    json = {item,messages:[{seq:1,role:'assistant',text:replies[item.id]||'',state:'running'}]};
  }
  if (name === '/api/mio-board/chat' && body.op === 'member') {
    const recipient = chats.find(x => x.id === body.id);
    json = Object.assign(recipient,{pinned:true,alias:body.name,invitedBy:body.invitedBy});
  }
  if (session && name.endsWith('/detail')) {
    const transcript = [{speaker:'user',text:session.title,timestamp:session.lastUpdatedAt}];
    json = {session,transcript,runtime:session.runtime,requests:[],activities:[]};
  }
  if (name.endsWith('/activities')) json = {activities:[]};
  return route.fulfill({json});
}

async function check(browser) {
  const page = await browser.newPage({locale:'zh-CN',serviceWorkers:'block',viewport:{width:1450,height:840}});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(4000);
  await page.route('**/*', offline);
  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget { close() {} };
    window.WebSocket = class extends EventTarget { close() {} send() {} };
    window.webkit = {messageHandlers:{mioNavigation:{postMessage(){}}}};
  });
  await page.goto('https://mio.test/');
  const row = title => page.locator('.conversation-card-top').filter({hasText:title});
  const tab = title => page.locator('.mio-dock-tab').filter({hasText:title});
  const open = async (title, action) => {
    await row(title).click({button:'right'});
    await page.locator('.mt-menu').getByText('打开方式',{exact:true}).click();
    await page.locator('.mt-menu').getByText(action,{exact:true}).click();
    await tab(title).waitFor();
  };
  await row('Alpha').click();
  const input = page.locator('#input-text');
  await input.fill('pinyin');
  // The shared Codex textarea can switch conversations before delivery.
  // A reference must follow the original draft and leave editable text alone.
  await page.evaluate(() => {
    const s=getSelectedSession();
    MioTalk.quoteFile({hostId:s.hostId,cwd:s.cwd,sessionId:s.sessionId},{reference:true,path:s.cwd+'/提纲.md'});
  });
  const reference=page.locator('#input-form .mi-paths button');
  await reference.waitFor();
  assert.equal(await input.inputValue(),'pinyin');
  // WebKit can deliver the confirmation key after compositionend.
  const submits = await input.evaluate(el => {
    let n = 0;
    el.form.addEventListener('submit', e => {e.preventDefault();e.stopImmediatePropagation();n++},true);
    el.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',keyCode:229,bubbles:true,cancelable:true}));
    return n;
  });
  assert.equal(submits,0,'IME confirmation submitted a message');
  await open('Bravo','作为标签打开');
  await input.fill('other');
  assert.equal(await reference.count(),0);
  await tab('Alpha').click();
  await page.waitForFunction(() => document.querySelector('#input-text').value === 'pinyin');
  assert.equal(await page.evaluate(()=>MioReply.wrap(getSelectedSession(),'pinyin')),'「/example/course/提纲.md」\n\npinyin');
  await reference.click();
  await open('claude','在旁边打开');
  await open('agy','作为标签打开');
  await page.locator('.mi-stream').first().waitFor({state:'attached'});
  await page.waitForFunction(() => document.querySelectorAll('.mi-stream').length === 2);
  const background = page.locator('.mi-room[data-thread="'+chats[0].id+'"] .mi-stream');
  await background.waitFor({state:'hidden'});
  await page.evaluate(id => {
    for(let i=1;i<=50;i++) MioTalk.receive({dialog:id,seq:1,delta:'x',length:i});
  }, chats[0].id);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await background.textContent(),'','hidden tab rendered a partial reply');
  await tab('claude').click();
  await background.getByText('x'.repeat(50),{exact:true}).waitFor();
  // Parallel tools can settle in reverse order. Progress must stay above
  // the right operation and out of the final reply, even in one stream frame.
  await page.evaluate(id => {
    const update=(version,patches,extra)=>MioTalk.receive({dialog:id,seq:1,...extra,
      activity:{from:version-1,version,operationCount:2,patches}});
    update(1,['读取文件','运行命令'].map((append,index)=>({kind:'tool',index,offset:50,append,status:'running'})),
      {delta:'结论',length:52});
    update(2,[{index:1,status:'failed',detail:'退出码 1'},{index:0,status:'completed',detail:'3 行'}]);
  },chats[0].id);
  await background.getByText('结论',{exact:true}).waitFor();
  const work=page.locator('.mi-work:visible');
  assert.equal((await work.locator('.mi-said').innerText()).trim(),'x'.repeat(50));
  assert.deepEqual(await work.locator('.mi-step').evaluateAll(rows=>rows.map(x=>x.dataset.status)),['completed','failed']);
  await checkLate(page,tab);
  await checkAsking(page,tab);
  // An invitation identifies the originating tab before any task exists.
  await tab('agy').click();
  await page.locator('.dv-active-group .mio-dock-menu summary').click();
  await page.locator('.mio-dock-menu-body:visible').getByText('项目成员',{exact:true}).click();
  await page.locator('.mbr-add').click();
  await page.locator('.mi-invite-list button').filter({hasText:'claude'}).click();
  await page.locator('.mi-dialog').getByRole('button',{name:'添加成员',exact:true}).click();
  await page.locator('.mi-dialog').waitFor({state:'hidden'});
  assert.equal(chats[0].invitedBy,chats[1].id);
  assert(!chats[1].pinned,'invitation granted project-wide access');
  await tab('claude').click();
  await page.locator('.mbr-rest').getByText('邀请人',{exact:true}).waitFor();
  await checkGroups(page,row);
  await checkTabs(page,tab);
  await checkOutside(page,row);
  await checkPanels(page);
  assert.deepEqual(errors,[]);
}

const frames = page => page.evaluate(() => new Promise(done => requestAnimationFrame(()=>requestAnimationFrame(done))));

// After a dropped connection the steps can arrive before the words that led
// to them, and a tab in the background can receive a whole page at once.
async function checkLate(page,tab) {
  const id = chats[0].id, room = page.locator('.mi-room[data-thread="'+id+'"]');
  const said = room.locator('.mi-said'), answer = room.locator('.mi-stream');
  const send = frame => page.evaluate(frame => MioTalk.receive(frame),{dialog:id,seq:1,...frame});
  const lead = '先看一下日志吧。';
  await send({activity:{from:2,version:3,operationCount:3,patches:[{index:2,kind:'tool',offset:60,append:'查看日志',status:'running'}]}});
  await room.locator('.mi-step').nth(2).waitFor();
  assert.equal(await answer.innerText(),'结论');
  assert.equal(await said.count(),1,'words were cut before they arrived');
  await send({delta:lead,length:60});
  await send({delta:'没问题',length:63});
  await answer.getByText('没问题',{exact:true}).waitFor();
  assert.equal((await said.nth(1).innerText()).trim(),'结论'+lead);
  // In the background: nothing is drawn, and nothing is lost on return.
  await tab('agy').click();
  await answer.waitFor({state:'hidden'});
  const more = '\n\n'+'后面还有很多内容。'.repeat(200);
  replies[id] = 'x'.repeat(50)+'结论'+lead+'没问题'+more;
  const asked = page.waitForResponse(res => /mio-board\/chat$/.test(res.url())&&res.request().postDataJSON()?.op==='details');
  await send({delta:'。',length:replies[id].length});
  await asked;
  await frames(page);
  assert.equal(await answer.evaluate(el => el.textContent),'没问题','a hidden tab drew a long snapshot');
  await tab('claude').click();
  await page.waitForFunction(([id,n]) => document.querySelector('.mi-room[data-thread="'+id+'"] .mi-stream').textContent.length>=n,[id,more.trim().length]);
  assert.equal(await said.count(),2);
  delete replies[id];
}

// A Codex conversation that asks for something is counted by the bell and
// named in its tab like any other, and both let go once it is answered.
async function checkAsking(page,tab) {
  const status = tab('Alpha').locator('.mio-dock-status'), bell = page.locator('.mw-attention');
  const runtime = facts => page.evaluate(([id,facts]) => {
    setRuntimeForSession('mac',id,{updatedAt:new Date().toISOString(),...facts},{allowStale:true});
    MioBoard.changed();
  },[sessions[0].sessionId,facts]);
  const tone = value => page.waitForFunction(value => {
    const tab = [...document.querySelectorAll('.mio-dock-tab')].find(el => el.textContent.includes('Alpha'));
    return (tab.dataset.tone||'')===value;
  },value);
  assert.equal(await bell.getAttribute('hidden')!==null,true);
  await runtime({phase:'waiting-user-input',waitingOnUserInput:true,activeTurnId:'t'});
  await tone('waiting');
  assert.equal(await status.evaluate(el => el.textContent),'等你回答');
  assert.equal(await bell.getAttribute('hidden'),null,'the bell missed a Codex question');
  assert.match(await bell.getAttribute('title'),/1 个窗口/);
  await runtime({phase:'idle',waitingOnUserInput:false,activeTurnId:null});
  await tone('');
  assert.equal(await bell.getAttribute('hidden')!==null,true);
  await frames(page);
}

async function checkGroups(page,row) {
  const settle = () => page.evaluate(() => new Promise(done => requestAnimationFrame(()=>requestAnimationFrame(done))));
  const visible = title => row(title).count();
  // The invitation above already seats these two together, folded.
  const strip = page.locator('#session-list .mg-strip');
  await strip.waitFor();
  assert.match(await strip.innerText(),/2 人/);
  const toggle = strip.locator('.mg-toggle');
  assert.equal(await toggle.getAttribute('aria-expanded'),'false');
  await toggle.click();
  await page.locator('#session-list .mg-held').waitFor();
  await strip.locator('.mg-toggle').click();
  assert.equal(await page.locator('#session-list .mg-held').count(),0);
  // Groups have their own shelf and take conversations from any project.
  // Without one there is no shelf, only a way to start it.
  const shelf = page.locator('#session-list>.mt-project-heading:visible');
  assert.deepEqual(await shelf.locator('.mt-zone').allInnerTexts(),[],'one shelf carries no caption');
  await page.locator('.mio-list-menu').click();
  await page.locator('.mt-menu').getByText('新建群组…',{exact:true}).click();
  const box = page.locator('.mg-dialog');
  await box.locator('input:not([type])').first().fill('答辩');
  for(const title of ['Bravo','Pelican'])await box.locator('.mg-choice').filter({hasText:title}).locator('input').check();
  await box.getByRole('button',{name:'创建',exact:true}).click();
  const group = page.locator('#session-list [data-thread-group=section]');
  await group.waitFor();
  assert.deepEqual(await shelf.locator('.mt-zone').allInnerTexts(),['群组','项目']);
  assert.equal(await group.locator('.conversation-card').count(),2);
  assert.equal(await visible('Bravo'),1,'a conversation is listed twice');
  await page.locator('#session-list .mg-away').first().waitFor();
  await group.locator('.dual-project-name').click();
  await settle();
  assert.equal(await visible('Bravo'),0,'a folded group still shows its rows');
  await page.reload();
  await group.waitFor();
  assert.equal(await visible('Bravo'),0,'the fold was forgotten');
  await group.locator('summary').first().click({button:'right'});
  await page.locator('.mt-menu').getByText('解散群组',{exact:true}).click();
  await row('Bravo').waitFor();
  assert.equal(await group.count(),0);
  await page.locator('.mt-undo button').click();
  await group.waitFor();
  assert.equal(await page.locator('#session-list .conversation-card[title]').count(),0,'a row covers its neighbours with a tooltip');
}

// Every dialog on the wall opens with its content, never with an exception.
async function checkPanels(page) {
  const dialog = page.locator('dialog[open]');
  const seen = async (action,text) => {
    await action();
    await dialog.getByText(text,{exact:true}).first().waitFor();
    assert.doesNotMatch(await dialog.innerText(),/null|undefined|not an object/);
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'detached'});
  };
  await page.evaluate(() => MioBoard.show('windows'));
  await seen(() => page.evaluate(() => MioBoard.assign()),'新开终端');
  await page.evaluate(() => MioBoard.restoreRoute('plan'));
  await seen(() => page.locator('.mb button[title="我的模式"]').dispatchEvent('click'),'我的模式');
  await page.evaluate(() => MioBoard.hide());
  // This machine cannot be removed with one click.
  await page.evaluate(() => document.getElementById('open-settings-button').click());
  const hosts = page.locator('.host-settings-section');
  await page.locator('#settings-form summary').filter({hasText:'项目主机'}).click();
  assert.equal(await hosts.getByRole('button',{name:'删除',exact:true}).count(),0);
  await page.keyboard.press('Escape');
}

// Being open in a terminal is not the same as producing a reply, and the
// page must follow when that terminal finishes or goes away.
async function checkOutside(page,row) {
  const badge = row('Pelican').locator('xpath=ancestor::*[contains(@class,"conversation-card")][1]').locator('.dual-time[data-tone]');
  const room = page.locator('.mi-room:visible'), now = room.locator('.mi-now');
  const until = text => badge.filter({hasText:text}).waitFor({timeout:9000});
  if(!await row('Pelican').count())await page.locator('#session-list [data-thread-group=section] .dual-project-name').click();
  await row('Pelican').click();
  await page.mouse.move(900,400); // a hovered row shows its menu instead
  await room.getByText('画好了。',{exact:true}).waitFor();
  await until('终端');
  assert.equal(await now.isVisible(),false,'an idle terminal is shown as working');
  await room.getByText('原终端占用 open').waitFor();
  hold = 'working';
  await until('处理中');
  await now.getByText('原终端正在处理').waitFor();
  hold = 'open';written = [...written,'换成红色','改好了。'];
  await until('终端');
  await room.getByText('改好了。',{exact:true}).waitFor();
  assert.equal(await room.getByText('画好了。',{exact:true}).count(),1,'a refresh repeats earlier messages');
  assert.equal(await now.isVisible(),false);
  hold = '';
  await badge.waitFor({state:'detached',timeout:9000}).catch(()=>{});
  assert.equal(await badge.count(),0,'a closed terminal is still marked');
  await room.locator('.mi-write').waitFor();
}

async function checkTabs(page,tab) {
  const all = page.locator('.mio-dock-tab'), count = n => page.waitForFunction(n => document.querySelectorAll('.mio-dock-tab').length===n,n);
  const close = () => page.evaluate(() => MioTabs.close());
  const ghost = page.locator('.dv-tab-ghost-drag'), groups = () => page.locator('.mw-dock .dv-groupview').count();
  const held = async (dx,dy) => {
    const box = await all.first().boundingBox();
    await page.mouse.move(box.x+30,box.y+10);
    await page.mouse.down();
    await page.mouse.move(box.x+30+dx,box.y+10+dy,{steps:4});
  };
  const panes = await groups();
  await held(6,3);
  assert.equal(await ghost.count(),0,'a loose click does not lift a tab');
  await page.mouse.up();
  await held(20,300);
  assert.equal(await ghost.count(),1);
  // The release never arrives, and the pointer moves on with nothing pressed.
  await page.evaluate(() => window.dispatchEvent(new PointerEvent('pointermove',{pointerId:1,buttons:0,clientX:600,clientY:400})));
  await ghost.waitFor({state:'detached'});
  await page.mouse.move(700,420);
  assert.equal(await ghost.count(),0,'a tab is not picked up again');
  await page.mouse.up();
  assert.equal(await groups(),panes);
  await held(20,300);
  await page.keyboard.press('Escape');
  assert.equal(await ghost.count(),0);
  await page.mouse.up();
  assert.equal(await groups(),panes);
  await tab('claude').waitFor();
  await tab('claude').click();
  const before = await all.count();
  await tab('Alpha').click({button:'middle'});
  await count(before-1);
  const front = () => page.evaluate(() => MioBoard.focused());
  const here = await front();
  for(let left=before-1;left>1;left--){
    assert.equal(await close(),true);
    await page.waitForFunction(n => !document.documentElement.classList.contains('mio-split')||document.querySelectorAll('.mio-dock-tab').length===n,left-1);
  }
  assert.notEqual(await front(),here);
  await page.waitForFunction(() => !document.documentElement.classList.contains('mio-split'));
  assert.equal(await close(),false,'the last conversation is not a tab');
}

// The current source does not offer the conversation's model. The draft stays,
// and the notice switches to a named replacement in one click.
async function checkMissingModel(browser) {
  const page = await browser.newPage({locale:'zh-CN',serviceWorkers:'block',viewport:{width:1280,height:800}});
  page.setDefaultTimeout(4000);
  await page.route('**/*', offline);
  await page.route('**/api/mio/models*', route => route.fulfill({json:{fixed:false,lastModel:'gpt-old',defaultModel:'gpt-b',
    models:['gpt-a','gpt-b'].map(id => ({id,displayName:id.toUpperCase(),visible:true,reasoningLevels:['low','high'],defaultReasoningEffort:'low'}))}}));
  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget { close() {} };
    window.WebSocket = class extends EventTarget { close() {} send() {} };
  });
  await page.goto('https://mio.test/');
  await page.locator('.conversation-card-top').filter({hasText:'Alpha'}).click();
  // An empty box brings back what was said, and gives it up again.
  await page.waitForFunction(() => state.transcripts.get(getSessionKey(getSelectedSession()))?.length);
  await page.locator('#input-text').press('ArrowUp');
  assert.equal(await page.locator('#input-text').inputValue(),'Alpha');
  await page.locator('#input-text').press('ArrowDown');
  assert.equal(await page.locator('#input-text').inputValue(),'');
  await page.locator('#input-text').fill('草稿');
  const send = page.locator('#codex-send-button');
  await page.locator('#mi-codex-connection').getByText('当前来源没有 gpt-old').waitFor();
  assert.equal(await send.isDisabled(),true);
  await page.getByRole('button',{name:'改用 GPT-B',exact:true}).click();
  await page.waitForFunction(() => !document.querySelector('.mi-notice-action'));
  assert.equal(await page.locator('#codex-model-select').inputValue(),'gpt-b');
  assert.equal(await page.locator('#input-text').inputValue(),'草稿');
  assert.equal(await send.isDisabled(),false);
  await page.close();
}

// Quitting the app ends its tabs. Each conversation comes back as its latest
// draft alone, never one window's words with another's files or request.
async function checkDrafts(browser) {
  const context = await browser.newContext({locale:'zh-CN',serviceWorkers:'block'});
  await context.route('**/*',offline);
  await context.route('**/seed', route => route.fulfill({contentType:'text/html',body:''}));
  await context.addInitScript(() => {window.webkit = {messageHandlers:{mioNavigation:{postMessage() {}}}}});
  const id = 'claude:mac:check-0', seed = await context.newPage();
  await seed.goto('https://mio.test/seed');
  await seed.evaluate(id => {
    const entry = (at,values) => ({at,values});
    localStorage.setItem('mio.unsent.a',JSON.stringify({[id]:entry(1,{['mio.draft.'+id]:'旧的',['mio.request.'+id]:'sent-before',['mio.files.'+id]:'gone'}),
      other:entry(1,{'mio.draft.other':'另一段'})}));
    localStorage.setItem('mio.unsent.b',JSON.stringify({[id]:entry(2,{['mio.draft.'+id]:'新的'})}));
  },id);
  await seed.close();
  const page = await context.newPage();
  await page.goto('https://mio.test/');
  const state = await page.evaluate(id => [sessionStorage.getItem('mio.draft.'+id),sessionStorage.getItem('mio.request.'+id),
    MioDrafts.hasFiles(id),sessionStorage.getItem('mio.draft.other'),localStorage.getItem('mio.unsent.a'),
    Object.keys(localStorage).filter(key => key.startsWith('mio.unsent.')).length],id);
  assert.deepEqual(state,['新的',null,false,'另一段',null,1]);
  // Sent words leave the copy too.
  assert.deepEqual(await page.evaluate(id => {
    for (const key of ['mio.draft.'+id,'mio.draft.other']) sessionStorage.removeItem(key);
    MioDrafts.keep();
    return Object.keys(localStorage).filter(key => key.startsWith('mio.unsent.'));
  },id),[]);
  // Another window holds the same words, and words of its own. Sending here
  // takes only the same ones with it. A broken copy stops nothing.
  await page.evaluate(id => {
    const old = (key,text) => ({at:1,values:{['mio.draft.'+key]:text}});
    localStorage.setItem('mio.unsent.c',JSON.stringify({at:1,values:{x:'y'},[id]:old(id,'发出去的话'),other:old('other','没发的话')}));
    localStorage.setItem('mio.unsent.d','{');
    sessionStorage.setItem('mio.draft.'+id,'发出去的话');
    sessionStorage.setItem('mio.draft.other','别的');
    sessionStorage.setItem('mio.input-receipts.v1',JSON.stringify({version:1,items:[{id:'r',sessionKey:'mac::s',hostId:'mac',sessionId:'s',
      text:'等确认',payload:{},status:'input_unknown',inputRequest:{hostId:'mac',sessionId:'s',clientRequestId:'c',direct:true}}]}));
    MioDrafts.keep();
    for (const key of [id,'other']) sessionStorage.removeItem('mio.draft.'+key);
    MioDrafts.keep();
  },id);
  // The page would settle the receipt itself, so quit without another word.
  const copies = await page.evaluate(() => JSON.stringify(localStorage));
  await page.close();
  const next = await context.newPage();
  await next.goto('https://mio.test/seed');
  await next.evaluate(copies => {localStorage.clear();for (const [key,value] of Object.entries(JSON.parse(copies))) localStorage.setItem(key,value)},copies);
  await next.addScriptTag({path:path.join(root,'drafts.js')});
  assert.deepEqual(await next.evaluate(id => [sessionStorage.getItem('mio.draft.'+id),sessionStorage.getItem('mio.draft.other'),
    JSON.parse(sessionStorage.getItem('mio.input-receipts.v1')).items.map(item => item.text)],id),[null,'没发的话',['等确认']]);
  // A file that could not be stored says so, and is tried again.
  assert.deepEqual(await next.evaluate(async () => {
    const put = IDBObjectStore.prototype.put, files = [{fileId:'1',name:'a.txt',fileObject:new File(['x'],'a.txt')}], out = [];
    IDBObjectStore.prototype.put = () => {throw Error('full')};
    await MioDrafts.saveFiles('z',files).catch(() => out.push('failed'));
    IDBObjectStore.prototype.put = put;
    await MioDrafts.saveFiles('z',files);
    out.push((await MioDrafts.loadFiles('z')).map(file => file.name).join());
    return out;
  }),['failed','a.txt']);

  // The next launch, with these copies left behind.
  const launch = async (copies,tab) => {
    const page = await context.newPage();
    await page.goto('https://mio.test/seed');
    await page.evaluate(([copies,tab]) => {
      localStorage.clear();
      for (const [name,rows] of Object.entries(copies)) localStorage.setItem('mio.unsent.'+name,JSON.stringify(rows));
      if (tab) sessionStorage.setItem('mio.tab',tab);
    },[copies,tab]);
    await page.addScriptTag({path:path.join(root,'drafts.js')});
    return page;
  };
  const draft = (id,text,at) => ({[id]:{at,values:{['mio.draft.'+id]:text}}});
  const receipt = (n,at) => ({['mac::s|'+n]:{at,values:{'mio.input-receipts.v1':JSON.stringify({id:n,sessionKey:'mac::s',text:n,
    inputRequest:{clientRequestId:n,direct:true}}),['mio.files.mac::s|'+n]:'1~'+n+'~x'}}});
  const mixed = await launch({a:{...draft('p','发出去',1),...draft('q','第一条',1),...receipt('r1',1)},
    b:{p:{at:2,values:{},gone:[[JSON.stringify(['发出去的话',null,null,null,null,null]),2]]},
      q:{at:3,values:{},gone:[[JSON.stringify(['第一条',null,null,null,null,null]),2],[JSON.stringify(['第二条',null,null,null,null,null]),3]]},
      'mac::s':{at:9,values:{'mio.codex.reload-drafts':'{"text":"新的草稿"}'}},...receipt('r2',2)}});
  // Part of what was sent is another draft. Every message sent stays sent. A
  // newer draft hides neither message still waiting for an answer.
  assert.deepEqual(await mixed.evaluate(() => [sessionStorage.getItem('mio.draft.p'),sessionStorage.getItem('mio.draft.q'),
    JSON.parse(sessionStorage.getItem('mio.input-receipts.v1')).items.map(item => item.text).sort(),
    JSON.parse(sessionStorage.getItem('mio.codex.reload-drafts'))[0][1].text,MioDrafts.hasFiles('mac::s|r1')]),
  ['发出去',null,['r1','r2'],'新的草稿',true]);
  // Whoever asks while a write is under way hears how it ended. A message
  // keeps its files when the next draft has others.
  assert.deepEqual(await mixed.evaluate(async () => {
    const put = IDBObjectStore.prototype.put, out = [];
    const files = name => [{fileId:name,name,fileObject:new File([name],name)}];
    const names = async id => (await MioDrafts.loadFiles(id)).map(file => file.name).join();
    IDBObjectStore.prototype.put = () => {throw Error('full')};
    const work = [1,2].map(() => MioDrafts.saveFiles('k',files('a')).then(() => 'stored',() => 'failed'));
    out.push(...await Promise.all(work));
    IDBObjectStore.prototype.put = put;
    MioDrafts.saveFiles('k',files('a'));
    MioDrafts.moveFiles('k','k|1',files('a'));
    MioDrafts.saveFiles('k',files('b'));
    out.push(await names('k|1'),await names('k'));
    // Files changed just before sending are not replaced by the older ones.
    MioDrafts.moveFiles('k','k|2',files('z'));
    out.push(MioDrafts.hasFiles('k|2'));
    MioDrafts.saveFiles('k',files('c'));
    MioDrafts.forget('k');
    out.push(await names('k'),MioDrafts.hasFiles('k'));
    return out;
  }),['failed','failed','a','b',false,'',false]);
  // A copied tab is another window, not the one it was copied from.
  assert.notEqual(await (await launch({},'same')).evaluate(() => MioDrafts.tab),'same');
  await context.close();
}

// Earlier pages arrive while the reader scrolls up, one at a time and without
// moving the words being read. A page that failed waits for a click.
async function checkReading(browser) {
  const page = await browser.newPage({locale:'zh-CN',serviceWorkers:'block',viewport:{width:1280,height:800}});
  page.setDefaultTimeout(4000);
  const total = 60, size = 6;
  const slice = end => ({messages:Array.from({length:Math.min(size,end)},(_,i) => end-Math.min(size,end)+i)
    .map(n => ({role:n%2?'assistant':'user',text:'第 '+n+' 条\n\n'+'一段正文。'.repeat(60)})),before:Math.max(0,end-size)||null,notice:''});
  let busy = 0, asked = [], broken = 30;
  await page.route('**/*', offline);
  await page.route('**/api/mio-board/detail*', route => route.fulfill({json:{...held(),more:true,...slice(total)}}));
  await page.route('**/api/mio-board/chat', async route => {
    const body = route.request().postDataJSON();
    if (body.op !== 'older') return route.fallback();
    assert.equal(++busy,1,'two pages were requested at once');
    asked.push(body.before);
    await new Promise(done => setTimeout(done,30));
    busy--;
    if (body.before === broken) {broken = 0;return route.fulfill({status:500,json:{error:'读取失败'}})}
    return route.fulfill({json:slice(body.before)});
  });
  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget { close() {} };
    window.WebSocket = class extends EventTarget { close() {} send() {} };
  });
  await page.goto('https://mio.test/');
  await page.locator('.conversation-card-top').filter({hasText:'Pelican'}).click();
  const log = page.locator('.mi-room:visible .mi-log'), older = page.locator('.mi-log button[title=查看之前的消息]');
  await log.getByText('第 59 条',{exact:true}).waitFor();
  // Reading a file in colour leaves every character as it is on disk.
  const files = {'a.ts':'const a = 1;\r\n/* 注\r\n释 */\r\n','b.py':'x = 1\n\n\n','Makefile':'all:\n\techo 1','c.sh':'\n'};
  const changed = await page.evaluate(async files => {
    const bad = [];
    for (const [name,text] of Object.entries(files)) {
      const el = document.createElement('pre');
      document.body.append(el);
      await MioCode.file(el,text,name);
      if (el.textContent !== text || name !== 'c.sh' && !el.querySelector('[data-code]')) bad.push([name,el.textContent]);
      el.remove();
    }
    const {languageOf} = await import('/vendor/diffs/index.js');
    return bad.concat(Object.keys(files).filter(name => languageOf(name) === 'text'));
  },files);
  assert.deepEqual(changed,[],'a coloured file differs from its source');
  // Code being written is added to, not drawn again. At every step it reads,
  // copies and measures the same as the whole reply rendered at once.
  const drift = await page.evaluate(async () => {
    const bad = [], el = document.createElement('div'), whole = document.createElement('div');
    el.className = whole.className = 'markdown-body';
    document.body.append(el,whole);
    const tick = ms => new Promise(done => setTimeout(done,ms));
    const read = box => JSON.stringify([...box.querySelectorAll('pre>code')].map(code => [code.textContent.trimEnd(),
      code.closest('.markdown-code-card').querySelector('.markdown-copy-code').dataset.copyText.trimEnd(),
      Math.round(code.parentElement.getBoundingClientRect().height)]).concat([box.textContent.replace(/\s+/g,''),box.querySelectorAll('a').length]));
    const long = Array.from({length:90},(_,i) => i%9 ? 'const v'+i+' = '+i+'; // 注' : '').join('\n');
    for (const text of ['说明\n\n```ts\n'+long+'\n```\n\n- 一\n- 二\n\n结论','````md\n```ts\nlet x\n```\n完\n````\n接着',
      '- 项\n\n  ```py\n  x = 1\n\n  y = 2\n  ```\n\n收尾','$$\na\n```\nb\n$$\n\n后面','```foolang\nabc\n\ndef\n```\n**粗**',
      '```js\nlet a\nlet b\r\nlet c\n```\n\n尾','见 [文档][r]\n\n```js\nlet a\n\nlet b\n```\n[r]: https://example.test\n\n尾',
      '见 [文档][r]，也见 [r]。\n\n第二段说点别的。\n\n第三段。\n\n[r]: https://example.test\n\n再见 [文档][r]。\n\n尾',
      '见 [文档][r]。\n\n第二段。\n\n第三段。\n\n> [r]: https://example.test\n\n尾',
      '见 [文档][a\\]b]。\n\n第二段。\n\n第三段。\n\n[a\\]b]: https://example.test\n\n尾',
      '```md\n[r]: 不是地址\n```\n\n见 [r]\n\n尾']) {
      const flow = MioLiveMarkdown(el,null), step = text.length > 400 ? 61 : 3;
      let kept, reused = 0;
      for (let at = step; at < text.length+step; at += step) {
        const now = text.slice(0,at);
        flow.set(now);
        while (flow.draw()) await tick(4);
        renderMarkdown(whole,now,null);
        if (read(el) !== read(whole)) {bad.push([now.slice(-40),read(el).slice(-160),read(whole).slice(-160)]);break}
        const first = el.querySelector('pre>code');
        if (first && first === kept) reused++;
        kept = first;
      }
      if (text.length > 400 && reused < 20) bad.push(['the block was drawn again',reused]);
    }
    el.remove();whole.remove();
    return bad;
  });
  assert.deepEqual(drift,[],'a reply being written differs from the finished one');
  // Losing Mio is said in words, not in the browser's own.
  await page.route('**/api/mio-board/nowhere', route => route.abort());
  assert.deepEqual(await page.evaluate(() => MioBoard.api('nowhere').catch(error => [error.message,error.unreachable])),
    ['Mio 服务没有回应，恢复后再试',true]);
  // Unsent files come back after a reload, and leave nothing once sent.
  await page.evaluate(() => MioDrafts.saveFiles('agy:mac:kept',[
    {type:'uploadFile',fileId:'one',name:'日志.txt',mime:'text/plain',fileObject:new File(['你好'],'日志.txt',{type:'text/plain'})},
    {name:'旧图.png',path:'/example/旧图.png',uploaded:{path:'/example/旧图.png'}}]));
  const kept = await page.evaluate(async () => {
    const [text,image] = await MioDrafts.loadFiles('agy:mac:kept');
    const back = [text.type,text.name,text.fileObject.type,await text.fileObject.text(),image.uploaded.path];
    MioDrafts.forget('agy:mac:kept');
    return [back,MioDrafts.hasFiles('agy:mac:kept'),await MioDrafts.loadFiles('agy:mac:kept')];
  });
  assert.deepEqual(kept,[['uploadFile','日志.txt','text/plain','你好','/example/旧图.png'],false,[]]);
  // Too long to colour, a block turns plain as a whole and keeps every character.
  const plain = await page.evaluate(async () => {
    const el = document.createElement('code');
    el.className = 'language-ts';
    const line = 'const value = 1; // 注释\n';
    let text = line.repeat(2000);
    MioCode.grow(el,text);
    // Colours come from the worker a moment after the words.
    for (let i = 0; i < 200 && !el.querySelector('[data-code]'); i++) await new Promise(done => setTimeout(done,50));
    const before = !!el.querySelector('[data-code]');
    text += line.repeat(1000);
    MioCode.grow(el,text);
    MioCode.grow(el,text += '尾');
    await new Promise(done => setTimeout(done,300));
    return [before,!!el.querySelector('[data-code]'),el.textContent === text];
  });
  assert.deepEqual(plain,[true,false,true],'a very long block kept half its colours or lost text');
  // A title that holds every word comes before one matched by its date, and a
  // short word never matches by chance inside an address.
  const found = await page.evaluate(() => {
    const node = (tag,name='',text) => {const el = document.createElement(tag);el.className = name;if (text) el.textContent = text;return el};
    const button = (label,icon,run) => {const el = node('button','',label);el.onclick = run;return el};
    const row = (id,name,detail) => ({id,kind:'history',name,detail,at:0,run() {}});
    const quick = MioQuickOpen({node,button,avatar:() => node('span'),say() {},options:() => [
      row('a','登录跳转 0','12 月 25 日'),row('b','登录跳转 10','8 月 3 日'),row('claude:mac:9f31','登录跳转 7','8 月 2 日'),
      {...row('w','整理说明','pelican'),kind:'window'},row('c','Pelican','')]});
    quick.open('登录跳转 1');
    const read = () => [...document.querySelectorAll('.mq-open[open] .mq-row[aria-label^="对话"] .mq-name')].map(el => el.textContent);
    const short = read();
    quick.open('9f31');
    const address = read();
    quick.open('pelican');
    const first = document.querySelector('.mq-open[open] .mq-row[aria-selected=true] .mq-name').textContent;
    quick.close();
    return {short,address,first};
  });
  assert.deepEqual(found,{short:['登录跳转 10','登录跳转 0'],address:['登录跳转 7'],first:'Pelican'});
  // Words that were said turn up a moment after the titles. They take the
  // selection from the fallback, never from a row someone already moved to.
  const recalled = await page.evaluate(async () => {
    const node = (tag,name='',text) => {const el = document.createElement(tag);el.className = name;if (text) el.textContent = text;return el};
    const button = (label,icon,run) => {const el = node('button','',label);el.onclick = run;return el};
    const wait = ms => new Promise(done => setTimeout(done,ms)), asked = [], opened = [];
    const find = window.MioFind;
    let where = 'before', late = false, shut = false;
    window.MioFind = {canOpen:() => true,where:() => where,open:term => {opened.push(term)}};
    const quick = MioQuickOpen({node,button,avatar:() => node('span'),say() {},
      recall:async (text,among) => {asked.push([text,...among].join(' '));await wait(50);
        return {progress:asked.length === 1 ? 40 : null,hits:[{owner:'claude:9f31',role:'user',text:'先画鹈鹕，再上色'},
          {owner:'claude:unlisted',role:'user',text:'画鹈鹕，'}]}},
      options:() => late ? [] : [{id:'claude:mac:9f31',kind:'history',provider:'claude',name:'周末的画',detail:'',at:0,owners:['claude:9f31'],
        run() {opened.push('claude:mac:9f31');if (shut) return false;setTimeout(() => {where = 'claude:mac:9f31'},300)}}]});
    const dialog = [...document.querySelectorAll('.mq-open')].at(-1), input = dialog.querySelector('input');
    const picked = () => dialog.querySelector('.mq-row[aria-selected=true] .mq-name')?.textContent;
    const status = () => dialog.querySelector('.mq-status').textContent;
    const type = text => {input.value = text;input.dispatchEvent(new InputEvent('input'))};
    const press = key => input.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));
    quick.open();
    type('鹈鹕，');
    const states = [[picked(),status()]];
    await wait(400);
    states.push([picked(),status(),dialog.querySelector('.mq-said mark').textContent,dialog.querySelectorAll('.mq-said').length]);
    await wait(1200);
    states.push([status()]);
    type('上色');press('ArrowDown');
    await wait(400);
    states.push([picked()]);
    press('ArrowUp');press('Enter');
    await wait(300);
    const early = opened.length;
    await wait(500);
    // Gone on to something else before it got there: leave that alone.
    where = 'before';quick.open();type('上色');
    await wait(400);
    press('Enter');await wait(50);
    dispatchEvent(new PointerEvent('pointerdown'));
    await wait(800);
    // The list came after the words did. One that will not open stays shut.
    where = 'before';late = shut = true;quick.open();type('鹈鹕');
    await wait(400);
    const empty = dialog.querySelectorAll('.mq-said').length;
    late = false;quick.refresh();
    await wait(400);
    states.push([empty,dialog.querySelectorAll('.mq-said').length]);
    press('ArrowUp');press('Enter');
    await wait(1800);
    window.MioFind = find;
    return {states,asked,early,opened};
  });
  assert.deepEqual(recalled,{states:[['在当前对话中查找「鹈鹕，」','正在找…'],
    ['周末的画','正在读以前的对话 40% · 1 条结果','鹈鹕，',1],['1 条结果'],['在当前对话中查找「上色」'],[0,1]],
    asked:['鹈鹕， claude:9f31','鹈鹕， claude:9f31','上色 claude:9f31','上色 claude:9f31','鹈鹕','鹈鹕 claude:9f31'],
    early:1,opened:['claude:mac:9f31','上色','claude:mac:9f31','claude:mac:9f31']});
  // A finished turn never flips back to the waiting look when it is drawn again.
  const waits = await page.evaluate(() => {
    const segment = {entries:[{id:'e1',kind:'command',category:'command',text:'ls',status:'completed'}],timing:{duration:300}};
    let el, looks = [];
    for (let i = 0; i < 3; i++) {
      el = DualActivity.render(el,{hostId:'mac',sessionId:'history'},segment,null,false);
      looks.push(!!el.querySelector('.dual-activity-wait'));
    }
    return looks;
  });
  assert.deepEqual(waits,[false,false,false],'a finished turn looked as if it were waiting');
  const climb = async until => {
    for (let i = 0; i < 80 && !await until(); i++) {
      await log.evaluate(el => {el.scrollTop -= 500});
      await page.waitForTimeout(40);
    }
  };
  await climb(async () => asked.includes(30) && !busy);
  await page.waitForTimeout(150);
  assert.equal(asked.filter(n => n === 30).length,1,'a failed page was retried without being asked');
  const place = () => log.getByText('第 30 条',{exact:true}).evaluate(el => Math.round(el.getBoundingClientRect().top));
  await log.evaluate(el => {el.scrollTop = 60});
  const reading = await place();
  await older.evaluate(el => el.click());
  await log.getByText('第 24 条',{exact:true}).waitFor({state:'attached'});
  assert.ok(Math.abs(await place()-reading) <= 2,'the page moved under the reader');
  await climb(() => log.getByText('第 0 条',{exact:true}).count());
  assert.equal(await older.isVisible(),false);
  assert.deepEqual(asked,[54,48,42,36,30,30,24,18,12,6]);
  await page.close();
}

// Plain pages of text, enough of them that most are never on screen.
function pdf(pages) {
  const objects = ['<</Type/Catalog/Pages 2 0 R>>',
    `<</Type/Pages/Count ${pages}/Kids[${Array.from({length:pages},(_,i)=>4+i*2+' 0 R').join(' ')}]>>`,
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  for (let i = 0; i < pages; i++) {
    const text = 'BT /F1 14 Tf 18 TL 60 720 Td ' + Array.from({length:30},(_,n)=>`(Page ${i+1} line ${n+1}) Tj T*`).join(' ') + ' ET';
    objects.push(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents ${5+i*2} 0 R/Resources<</Font<</F1 3 0 R>>>>>>`,
      `<</Length ${text.length}>>stream\n${text}\nendstream`);
  }
  let out = '%PDF-1.4\n';
  const at = objects.map((body,i) => {const start = out.length;out += `${i+1} 0 obj\n${body}\nendobj\n`;return start});
  const table = out.length;
  out += `xref\n0 ${objects.length+1}\n0000000000 65535 f \n` + at.map(n => String(n).padStart(10,'0')+' 00000 n \n').join('');
  return Buffer.from(out + `trailer<</Size ${objects.length+1}/Root 1 0 R>>\nstartxref\n${table}\n%%EOF`);
}

// A long exchange. Scrolling must measure only what is on screen, and the
// picture above the list changes only when another line is being read.
async function checkExchanges(browser) {
  const page = await browser.newPage({locale:'zh-CN',serviceWorkers:'block',viewport:{width:1450,height:840}});
  page.setDefaultTimeout(6000);
  const errors = [], [from,to] = chats.map(x => x.id);
  page.on('pageerror', error => errors.push(error.message));
  const rows = Array.from({length:300},(_,i) => ({no:i+1,id:'r'+i,rootNo:i+1,from,to,task:'第 '+i+' 件事',text:'做好了第 '+i+' 件',
    state:'done',created:now-(300-i)*60000,at:now-(300-i)*60000+5000,acceptedAt:now-(300-i)*60000+1000,returned:true}));
  await page.route('**/*', offline);
  await page.route('**/api/mio-board/rounds', route => route.fulfill({json:{key:route.request().postDataJSON().key,groups:[{id:'g',ids:[from,to],offline:[],
    labels:{[from]:'claude1',[to]:'agy1'},aliases:{},phase:'connected',rows,channels:[]}]}}));
  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget { close() {} };
    window.WebSocket = class extends EventTarget { close() {} send() {} };
  });
  await page.goto('https://mio.test/');
  await page.locator('.conversation-card-top').filter({hasText:'claude'}).click();
  await page.evaluate(() => MioSide.open('members'));
  await page.locator('.mbr-row').filter({hasText:'第 299 件'}).first().waitFor();
  const list = page.locator('.mbr-list');
  const seen = await list.evaluate(async el => {
    const real = Element.prototype.getBoundingClientRect, frame = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    let count = 0, most = 0;
    Element.prototype.getBoundingClientRect = function() {if (this.classList.contains('mbr-row')) count++;return real.call(this)};
    for (let i = 0; i < 40; i++) {
      count = 0;
      el.scrollTop -= 300;
      await frame();
      most = Math.max(most,count);
    }
    Element.prototype.getBoundingClientRect = real;
    const box = el.getBoundingClientRect(), current = el.querySelector('.mbr-topic[aria-current=true]')?.getBoundingClientRect();
    return {total:el.querySelectorAll('.mbr-row').length,most,past:!document.querySelector('.mbr-past')?.hidden,
      near:!!current && current.bottom > box.top-200 && current.top < box.bottom+200};
  });
  assert.ok(seen.total >= 300 && seen.most < 80,JSON.stringify(seen));
  assert.ok(seen.past && seen.near,'the picture lost the line being read: '+JSON.stringify(seen));
  assert.deepEqual(errors,[]);
  await page.close();
}

// The file list, a text file with mixed line endings and a long PDF.
async function checkFiles(browser) {
  const page = await browser.newPage({locale:'zh-CN',serviceWorkers:'block',viewport:{width:1450,height:840}});
  page.setDefaultTimeout(6000);
  const errors = [], lists = [], saved = [];
  page.on('pageerror', error => errors.push(error.message));
  const files = Array.from({length:300},(_,i) => ({id:'f'+i,name:i === 1 ? '讲义.pdf' : `笔记${i}.txt`,path:`${cwd}/${i === 1 ? '讲义.pdf' : `笔记${i}.txt`}`,
    host,cwd,kind:'document',editable:i !== 1,size:40,mtime:now-i,last:now-i,label:'',use:'',latest:{act:'edit',at:now-i,who:'claude'}}));
  let disk = '一\r\n二\n三\r\n四';
  await page.route('**/*', offline);
  await page.route(url => url.pathname.startsWith('/api/hosts/mac/file'), route => route.fulfill(
    /\.pdf/.test(decodeURIComponent(route.request().url())) ? {contentType:'application/pdf',body:pdf(40)} : {contentType:'text/plain',body:disk}));
  await page.route('**/api/mio-board/files', route => {
    const {op,id,path:at,offset = 0,limit = 80,text} = route.request().postDataJSON(), item = files.find(f => f.id === id || f.path === at);
    if (op === 'list') {
      lists.push([offset,limit]);
      return route.fulfill({json:{items:files.slice(offset,offset+limit),hasRecords:true,
        nextOffset:offset+limit < files.length ? offset+limit : undefined}});
    }
    if (op === 'save') saved.push(disk = text);
    if (op === 'read' || op === 'save') return route.fulfill({json:{item,text:disk,version:'v'+saved.length}});
    return route.fulfill({json:{item,items:[],events:[]}});
  });
  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget { close() {} };
    window.WebSocket = class extends EventTarget { close() {} send() {} };
  });
  await page.goto('https://mio.test/');
  await page.locator('.conversation-card-top').filter({hasText:'Alpha'}).click();
  await page.evaluate(() => MioFiles.show());
  const rows = page.locator('.mf-line'), results = page.locator('.mf-results');
  await page.waitForFunction(() => document.querySelectorAll('.mf-line').length === 80);
  for (const n of [160,240]) {
    await page.locator('.mf-more').click();
    await page.waitForFunction(n => document.querySelectorAll('.mf-line').length === n,n);
  }
  await rows.nth(200).locator('.mf-pick').focus();
  await results.evaluate(el => {el.scrollTop = el.scrollHeight*.8});
  const place = await results.evaluate(el => el.scrollTop);
  lists.length = 0;
  await page.evaluate(() => MioFiles.changed(7));
  await page.waitForTimeout(600);
  assert.deepEqual(lists,[[0,160],[160,80]],'a refresh dropped pages already on show');
  assert.equal(await rows.count(),240);
  assert.equal(await results.evaluate(el => el.scrollTop),place);
  assert.equal(await page.evaluate(() => document.activeElement.closest('.mf-line')?.dataset.id),'f200');

  await results.evaluate(el => {el.scrollTop = 0});
  await rows.nth(0).locator('.mf-pick').click();
  await page.locator('.mp-reader').getByRole('button',{name:'编辑'}).first().click();
  const field = page.locator('.mp-reader textarea');
  await page.waitForFunction(() => document.querySelector('.mp-reader textarea')?.value.includes('四'));
  await field.fill('一\n二改\n三\n新\n四\n');
  await page.locator('.mp-reader').getByRole('button',{name:'保存'}).click();
  await page.waitForFunction(() => /已保存/.test(document.querySelector('.mp-reader').parentElement.innerText));
  assert.deepEqual(saved,['一\r\n二改\n三\r\n新\r\n四\r\n']);

  await page.evaluate(() => MioFiles.show());
  await rows.nth(1).locator('.mf-pick').click();
  const layer = n => page.locator(`.mp-sheet[data-page="${n}"] .mp-text-layer`);
  await layer(1).getByText('Page 1 line 1',{exact:true}).waitFor();
  const area = await page.evaluateHandle(() => {
    let el = document.querySelector('.mp-sheet');
    while (!/auto|scroll/.test(getComputedStyle(el).overflowY)) el = el.parentElement;
    return el;
  });
  for (let i = 0; i < 25; i++) {
    await area.evaluate(el => {el.scrollTop += 1500});
    await page.waitForTimeout(16);
  }
  await area.evaluate(el => {el.scrollTop = el.scrollHeight});
  await layer(40).getByText('Page 40 line 1',{exact:true}).waitFor();
  await page.waitForTimeout(300);
  const left = await page.locator('.mp-sheet').evaluateAll(all => all.filter(el => el.childElementCount).length);
  assert.ok(left <= 5,left+' pages kept their contents after leaving the screen');
  await area.evaluate(el => {el.scrollTop = 0});
  await layer(1).getByText('Page 1 line 1',{exact:true}).waitFor();
  assert.equal(await page.locator('.mp-sheet[title]').count(),0,'a cancelled text layer was reported as broken');
  assert.deepEqual(errors,[]);
  await page.close();
}

(async () => {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try { await Promise.all([check(browser),checkMissingModel(browser),checkReading(browser),checkDrafts(browser),checkFiles(browser),checkExchanges(browser)]); }
  finally { await browser.close(); }
})();
