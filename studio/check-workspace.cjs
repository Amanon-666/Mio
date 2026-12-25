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
  if (name === '/api/mio-board/inventory') json = {rows:[],errors:[]};
  if (name === '/api/mio-board/chat' && body.op === 'details') {
    const item = chats.find(x => x.id === body.id);
    json = {item,messages:[{seq:1,role:'assistant',text:'',state:'running'}]};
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
  assert.deepEqual(errors,[]);
}

(async () => {
  const browser = await chromium.launch({channel:'chrome',headless:true});
  try { await check(browser); }
  finally { await browser.close(); }
})();
