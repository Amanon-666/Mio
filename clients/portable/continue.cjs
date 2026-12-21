// Ask the installed Codex for its own history. No direct session-file or auth edits.
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {homedir} = require('node:os');
const {basename} = require('node:path');
const {createInterface} = require('node:readline/promises');

const origin = "__MIO_ORIGIN__";
const windows = process.platform === 'win32';
function codex(args, options) {
  // The only variable argument on Windows is a validated thread UUID.
  if (windows) return spawn('cmd.exe', ['/d', '/c', 'codex', ...args], {
    ...options, env: {...process.env, NoDefaultCurrentDirectoryInExePath: '1'}
  });
  return spawn('codex', args, options);
}

function title(text) {
  return String(text || '').replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
}

async function choose() {
  const child = codex(['app-server'], {cwd: homedir(), stdio: ['pipe', 'pipe', 'ignore']});
  await once(child, 'spawn');
  const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]();
  let input;
  const send = data => child.stdin.write(JSON.stringify(data) + '\n');
  let seq = 0;
  async function call(method, params) {
    const id = ++seq;
    send({id, method, params});
    const timer = setTimeout(() => child.kill(), 15000);
    try {
      for (;;) {
        const row = await lines.next();
        if (row.done) throw Error('无法读取本机 Codex，请检查 CLI 版本和配置。');
        const message = JSON.parse(row.value);
        if (message.method && message.id != null) {
          send({id: message.id, error: {code: -32601, message: 'Unavailable in history picker'}});
        } else if (message.id === id) {
          if (message.error) throw Error('Codex 无法读取会话，请更新 CLI 后再试。');
          return message.result;
        }
      }
    } finally {
      clearTimeout(timer);
    }
  }
  try {
    await call('initialize', {clientInfo: {name: 'mio_history', version: '1.0'}});
    send({method: 'initialized'});
    const {config} = await call('config/read', {includeLayers: false});
    const current = config.model_provider;
    const endpoint = config.model_providers?.[current]?.base_url?.replace(/\/$/, '');
    if (current !== 'custom' || !['', '/fast'].some(p => endpoint === origin + p + '/backend-api/codex')) {
      throw Error('请在 CC Switch 先启用此网关的 Mio 配置，并关闭 Codex 本地代理接管。');
    }
    console.log('\nMio · 接续 Codex 对话  ' + origin);
    console.log('同一供应商续接原对话。其他来源会带上历史新建分支，原对话保留。');
    console.log('下一条消息会把所需的对话内容发往当前网关。');
    let searchTerm, cursor;
    for (;;) {
      const {data, nextCursor} = await call('thread/list', {
        modelProviders: [], archived: false, limit: 8, searchTerm, cursor
      });
      console.log('');
      data.forEach((t, i) => {
        const action = t.modelProvider === current ? '续聊' : '分支';
        const date = new Date(t.updatedAt * 1000).toLocaleDateString();
        console.log('  %d  %s  %s  %s  %s', i+1, action, date, title(basename(t.cwd)),
                    title(t.name || t.preview).slice(0, 48) || '未命名对话');
      });
      if (!data.length) console.log('没有匹配的对话。');
      input ??= createInterface({input: process.stdin, output: process.stdout});
      const reply = (await input.question('\n输入序号或搜索词' + (nextCursor ? '，回车翻页' : '，回车回首页') + '，q 退出 › ')).trim();
      if (reply === 'q') return;
      if (/^[1-8]$/.test(reply) && data[+reply-1]) return data[+reply-1];
      cursor = reply ? undefined : nextCursor;
      if (!cursor) searchTerm = reply || undefined;
    }
  } finally {
    input?.close();
    child.stdin.end();
  }
}

async function main() {
  const t = await choose();
  if (!t) return;
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(t.id)) throw Error('Codex 会话标识无效。');
  const verb = t.modelProvider === 'custom' ? 'resume' : 'fork';
  const cli = codex([verb, '--all', t.id], {cwd: t.cwd, stdio: 'inherit'});
  const [code] = await once(cli, 'exit');
  process.exitCode = code ?? 1;
}

main().catch(error => {
  console.error(error.code === 'ENOENT' ? '找不到 Codex CLI 或原项目目录。' : error.message);
  process.exitCode = 1;
});
