'use strict';

// All remote traffic goes through the caller's SSH loopback reverse forward.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.umask(0o077);
const env = process.env;
const host = env.DUAL_HOST_ID;
const port = Number(env.DUAL_RELAY_PORT || 19422);
if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(host || '') ||
    !Number.isInteger(port) || port < 1 || port > 65535) {
  throw Error('Set DUAL_HOST_ID and DUAL_RELAY_PORT to a valid host id and SSH loopback port.');
}
const tokenPath = env.DUAL_AGENT_TOKEN_FILE;
const tokenStat = fs.lstatSync(tokenPath);
if (!tokenStat.isFile() || tokenStat.mode & 0o077 || tokenStat.uid !== process.getuid()) {
  throw Error('DUAL_AGENT_TOKEN_FILE must be an owned private file (0600).');
}
const token = fs.readFileSync(tokenPath, 'ascii').trim();
if (!token.startsWith(host + '.') || !/^[A-Za-z0-9_-]{43}$/.test(token.slice(host.length + 1))) {
  throw Error('Agent credential does not match DUAL_HOST_ID.');
}
const home = os.homedir();
const state = path.resolve(env.DUAL_STUDIO_STATE || path.join(home, '.local/state/dual-next/studio'), 'hosts', host);
const history = path.resolve(env.DUAL_HISTORY_HOME || env.CODEX_HOME || path.join(home, '.codex'));
const codexHome = path.resolve(env.DUAL_STUDIO_CODEX_HOME || path.join(state, 'codex'));
if (codexHome === history || codexHome === path.join(home, '.codex')) {
  throw Error('The writable Studio CODEX_HOME must be separate from your native Codex history.');
}
fs.mkdirSync(codexHome, {recursive: true, mode: 0o700});
if (fs.existsSync(history) && fs.realpathSync(history) === fs.realpathSync(codexHome)) {
  throw Error('The writable Studio CODEX_HOME aliases the read-only history directory.');
}
if (env.DUAL_CODEX_BIN) {
  const gateway = Number(env.DUAL_GATEWAY_PORT || 19420);
  if (!Number.isInteger(gateway) || gateway < 1 || gateway > 65535) throw Error('Invalid DUAL_GATEWAY_PORT');
  env.OPENAI_BASE_URL = 'http://127.0.0.1:' + gateway + '/backend-api/codex';
  env.REMOTE_CODEX_API_PROVIDER = 'openai';
  env.REMOTE_CODEX_MODEL_PROVIDER = 'dual';
  env.DUAL_HISTORY_PROVIDER = 'dual';
} else if (env.MIO_LOCAL_ONLY === '1') {
  env.REMOTE_CODEX_API_PROVIDER = 'openai';
  env.REMOTE_CODEX_MODEL_PROVIDER = 'openai';
}
Object.assign(env, {
  HOST_ID: host, HOST_LABEL: env.DUAL_HOST_LABEL || host,
  RELAY_URL: 'http://127.0.0.1:' + port, RELAY_AUTH_TOKEN: token,
  DUAL_HISTORY_HOME: history, CODEX_HOME: codexHome, CODEX_BIN: env.DUAL_CODEX_BIN || env.DUAL_REAL_CODEX_BIN || 'codex',
  AGENTS_HOME: path.join(state, 'agents'), CC_SWITCH_HOME: path.join(state, 'cc-switch'),
  REMOTE_CODEX_STATE_ROOT: state, MANAGED_CWD: home, AUTO_START_SESSION: 'false',
  POLL_INTERVAL_MS: '10', CODEX_DISCOVERY_LIST_PREVIEW: 'false', CODEX_DISCOVERY_LIST_META_LIMIT: '1',
  WORKSPACE_ROOTS: env.DUAL_WORKSPACE_ROOTS || home,
  DO_NOT_TRACK: '1', OTEL_SDK_DISABLED: 'true', NO_PROXY: '127.0.0.1,localhost',
});
// The relay can disappear while a paired TCP proxy keeps sshd alive.
// Observe the agent's existing authenticated replies, not just its parent PID.
function watchRemoteAgent() {
  const { subscribe } = require('node:diagnostics_channel');
  const parent = process.ppid;
  const endpoint = '127.0.0.1:' + port;
  let lastReply = performance.now();
  let workers = 0;
  subscribe('http.client.response.finish', ({ request, response }) => {
    if (request.getHeader('host') === endpoint && request.path.startsWith('/api/agent/')
        && response.statusCode >= 200 && response.statusCode < 300) {
      response.once('end', () => { lastReply = performance.now(); });
    }
  });
  // A running Codex CLI or terminal must outlive a network outage.
  subscribe('child_process', ({ process: child }) => {
    child.once('spawn', () => {
      workers++;
      child.once('close', () => { workers--; });
    });
  });
  const watch = setInterval(() => {
    if (workers) return;
    if (process.ppid === parent && parent !== 1 && performance.now() - lastReply < 180_000) return;
    clearInterval(watch);
    process.kill(process.pid, 'SIGTERM');
  }, 1000);
  watch.unref();
}

// Native CLIs use the existing loopback/SSH return path.
fs.writeFileSync(path.join(state, 'relay.port'), String(port), {mode: 0o600});
if (env.DUAL_WATCH_SSH_PARENT === '1') watchRemoteAgent();
require('./apps/host-agent/agent.js');
delete env.RELAY_AUTH_TOKEN;
delete env.DUAL_AGENT_TOKEN_FILE;
