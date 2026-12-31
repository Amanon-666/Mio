'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, timingSafeEqual } = require('node:crypto');
const UI = '127.0.0.1:19421';
const importer = '{"imports":{"three":"/vendor/three/three.module.js"}}';
const importHash = createHash('sha256').update(importer).digest('base64');
const policy = [
  "default-src 'self'", "connect-src 'self'", "frame-ancestors 'none'",
  "script-src 'self' 'sha256-" + importHash + "'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:", "media-src 'self' blob:", "worker-src 'self' blob:",
  "object-src 'none'", "base-uri 'none'", "form-action 'self'",
].join('; ');

function deny(res) {
  res.writeHead(403, {'Content-Type': 'application/json'});
  res.end('{"error":"Forbidden on this Dual Studio listener"}');
}

function urlFor(req) {
  if (req.socket.remoteAddress !== '127.0.0.1' || !/^\/(?![\\/])/.test(req.url)) return null;
  return URL.parse(req.url, 'http://127.0.0.1');
}

function browser(handle) {
  return (req, res) => {
    const url = urlFor(req);
    const h = req.headers;
    if (!url || h.host !== UI || req.method === 'OPTIONS' ||
        (h.origin && h.origin !== 'http://' + UI)) return deny(res);
    const route = url.pathname;
    const root = req.method === 'GET' && ['/', '/index.html', '/health'].includes(route);
    // Only the image layer can be embedded, and only by our account page.
    const backdrop = req.method === 'GET' && req.url === '/arts/backdrop.html' &&
      h['sec-fetch-dest'] === 'iframe' && h.referer === 'http://127.0.0.1:19420/';
    if (!root && !backdrop && h['sec-fetch-site'] !== 'same-origin') return deny(res);
    if (!['GET', 'HEAD'].includes(req.method) && h.origin !== 'http://' + UI) return deny(res);
    res.setHeader('Content-Security-Policy', backdrop
      ? "default-src 'none'; script-src 'self'; style-src 'self'; img-src blob: data:; frame-ancestors http://127.0.0.1:19420; base-uri 'none'"
      : policy);
    res.setHeader('Cross-Origin-Resource-Policy', backdrop ? 'same-site' : 'same-origin');
    if (!backdrop) res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    if (route === '/health') res.setHeader('X-Dual-Pid', process.pid);
    if (route === '/api/auth/config' && req.method === 'GET') {
      res.writeHead(200, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
      return res.end('{"authRequired":false,"authenticated":true,"hasAccount":false,"setupRequired":false}');
    }
    if (/^\/api\/(?:agent|auth|control|update)(?:\/|$)/.test(route) ||
        (/^\/api\/(?:connectors|skills)(?:\/|$)/.test(route) && req.method !== 'GET') ||
        /^\/api\/hosts\/[^/]+\/(?:api-test|local-agent|codex-update)$/.test(route)) return deny(res);
    if (route.startsWith('/api/mio-board/')) return require('./board.cjs')(req,res,url);
    req.dualBrowser = true;
    handle(req, res);
  };
}

// The upgrade never reaches the handler above, so it checks the page itself.
function typing(server) {
  server.on('upgrade', (req, socket, head) => {
    const url = urlFor(req), h = req.headers;
    if (url?.pathname !== '/api/mio-board/keys' || h.host !== UI || h.origin !== 'http://' + UI) return socket.destroy();
    require('./typing.cjs').accept(req, socket, head, require('./board.cjs').type);
  });
}

function agent(handle) {
  return (req, res) => {
    const url = urlFor(req);
    const h = req.headers;
    if (!url || h.origin || h['sec-fetch-site'] || !/^127\.0\.0\.1:[0-9]+$/.test(h.host)) return deny(res);
    // Dedicated, window-scoped proof. Never forward this to the agent APIs.
    if(req.method==='POST'&&url.pathname==='/api/agent/mio-team'&&/^Mio [A-Za-z0-9_-]{43}$/.test(h.authorization||'')){
      return require('./board.cjs').teamTool(req,res);
    }
    const match = /^Bearer (([a-zA-Z0-9][a-zA-Z0-9_-]{0,62})\.[A-Za-z0-9_-]{43})$/.exec(h.authorization || '');
    if (!match) return deny(res);
    const [, supplied, id] = match;
    const polling = req.method === 'GET' && url.pathname === '/api/agent/commands'
      && url.searchParams.get('hostId') === id;
    const posting = req.method === 'POST' && /^\/api\/agent\/(register|heartbeat|release|events)$/.test(url.pathname);
    if (!polling && !posting) return deny(res);
    let expected;
    try {
      expected = fs.readFileSync(path.join(process.env.RELAY_STATE_ROOT, 'agents', id + '.token'), 'ascii').trim();
    } catch (e) {
      if (e.code === 'ENOENT') return deny(res);
      throw e;
    }
    if (expected.length !== supplied.length ||
        !timingSafeEqual(Buffer.from(supplied), Buffer.from(expected))) return deny(res);
    req.dualAgent = id;
    req.dualEvents = url.pathname === '/api/agent/events';
    handle(req, res);
  };
}

function validateBody(req, data) {
  if (req.dualAgent) {
    const records = req.dualEvents ? (data?.events || [data?.event]) : [data];
    if (!Array.isArray(records) || !records.every(record => record?.hostId === req.dualAgent)) {
      throw Object.assign(Error('Agent host id mismatch'), {statusCode: 403});
    }
  } else if (data?.apiConfig?.apiKey || data?.apiKey) {
    throw Object.assign(Error('请在本机 Dual 设置模型服务，工作台不接收 API 密钥。'), {statusCode: 403});
  }
  return data;
}

// A received file is a snapshot. On this Mac we can avoid both a stale
// preview and another transfer by checking the original's metadata.
function isLatestLocalCopy({hostId,remotePath,size,receivedAt}) {
  if (hostId !== 'mac' || !path.isAbsolute(remotePath)) return true;
  try {
    const info = fs.lstatSync(remotePath, {throwIfNoEntry:false});
    return !!info?.isFile() && info.size === size && Math.max(info.ctimeMs,info.mtimeMs) <= Date.parse(receivedAt);
  } catch (error) {
    if (['EACCES','EPERM','ENOTDIR','ELOOP'].includes(error.code)) return false;
    throw error;
  }
}

module.exports = {browser, agent, typing, validateBody, isLatestLocalCopy};

// Wake both command lanes immediately, without constant polling over SSH.
const waiting = new Map();
module.exports.waitForCommand = (id, res) => new Promise(resolve => {
  if (!waiting.has(id)) waiting.set(id, new Set());
  const group = waiting.get(id);
  const finish = () => {
    clearTimeout(timer);
    res.off('close', finish);
    group.delete(finish);
    if (!group.size) waiting.delete(id);
    resolve();
  };
  const timer = setTimeout(finish, 8000);
  res.once('close', finish);
  group.add(finish);
});
module.exports.notify = id => waiting.get(id)?.forEach(finish => finish());
module.exports.notifyAll = () => {
  waiting.forEach(group => group.forEach(finish => finish()));
  require('./typing.cjs').close();
};
