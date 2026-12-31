'use strict';

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const redact = require('./redact.js');

const gateway = () => 'http://127.0.0.1:' + (process.env.DUAL_GATEWAY_PORT || 19420);
const CACHE_TTL_MS = 20_000;
const CLAUDE_AUTH_TTL_MS = 5 * 60_000;

let snapshotCache = null;
let claudeAuthCache = null;

function maskEmail(email) {
  if (!email || typeof email !== 'string') return '';
  const at = email.indexOf('@');
  if (at <= 0) return '';
  const local = email.slice(0, at), domain = email.slice(at);
  return local.slice(0, Math.min(2, local.length - 1)) + '•••' + domain;
}

function publicText(value) {
  return redact.phrase(value).replace(/[\w.+%~-]+@[\w.-]+/g, maskEmail);
}

function clampPct(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(100, n));
}

function parseTimeMs(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
}

async function readCodexQuotas() {
  if (process.env.MIO_LOCAL_ONLY === '1') return { available: false, reason: 'local-only', accounts: [] };
  try {
    const resp = await fetch(gateway() + '/control/status', {
      headers: { 'X-Dual': '1', 'X-Dual-View': 'pool' },
      redirect: 'error',
      signal: AbortSignal.timeout(3000),
    });
    if (!resp.ok) return { available: false, reason: 'http-' + resp.status, accounts: [] };
    const data = await resp.json();
    const accounts = [];
    for (const src of data.sources || []) {
      const sourceName = publicText(src.name || src.id);
      for (const a of src.accounts || []) {
        accounts.push({
          alias: publicText(a.alias) || maskEmail(a.email) || 'Codex',
          plan: publicText(a.plan),
          source: sourceName,
          online: !!src.online,
          status: a.status || 'unknown',
          primaryPct: clampPct(a.primary),
          weeklyPct: clampPct(a.weekly),
          monthlyPct: clampPct(a.monthly),
          resetPrimary: a.resetPrimary || null,
          resetWeekly: a.resetWeekly || null,
          resetMonthly: a.resetMonthly || null,
        });
      }
    }
    const usable = accounts.filter(a => a.online && a.status === 'active' &&
      [a.primaryPct, a.weeklyPct, a.monthlyPct].every(v => v !== 0));
    const scoreOf = a => {
      const vals = [a.primaryPct, a.weeklyPct, a.monthlyPct].filter(v => v != null);
      return vals.length ? Math.min(...vals) : null;
    };
    let summaryPct = null;
    if (usable.length) {
      const scores = usable.map(scoreOf).filter(v => v != null);
      if (scores.length) summaryPct = Math.max(...scores);
    } else if (accounts.some(a => a.status === 'quota_exceeded')) {
      summaryPct = 0;
    }
    return {
      available: accounts.length > 0,
      summaryPct,
      usableCount: usable.length,
      totalCount: accounts.length,
      accounts,
    };
  } catch {
    return { available: false, reason: 'unreachable', accounts: [] };
  }
}

function candidateAgySnapshotPaths() {
  const home = os.homedir();
  const list = [];
  if (process.env.USAGE_MONITOR_DATA_DIR) {
    list.push(path.join(process.env.USAGE_MONITOR_DATA_DIR, 'cli-status-snapshot.json'));
  }
  const base = path.join(home, '.gemini', 'antigravity', 'sidecar_data', 'usage-monitor', 'panel', 'data');
  list.push(path.join(base, 'cli-status-snapshot.json'));
  list.push(path.join(base, 'cli_quota_fallback_cache.json'));
  return list;
}

async function readAgyQuotas() {
  for (const file of candidateAgySnapshotPaths()) {
    try {
      const raw = await fsp.readFile(file, 'utf8');
      const data = JSON.parse(raw);
      const q = data.quotas || data;
      const rawPools = Array.isArray(q?.pools) ? q.pools : (q?.activePool ? [q.activePool] : []);
      if (!rawPools.length) continue;
      const pools = [];
      for (const p of rawPools) {
        const p5 = clampPct(p.remaining5hPct ?? p.remainingIntPct ?? p.remainingPct);
        const p7 = clampPct(p.remainingWeeklyPct ?? p.weeklyRemainingPct);
        if (p5 == null && p7 == null) continue;
        pools.push({
          key: publicText(p.poolKey || p.family || p.poolLabel) || 'Pool',
          label: publicText(p.poolLabel || p.poolKey || p.family) || 'Pool',
          remaining5hPct: p5,
          remainingWeeklyPct: p7,
          reset5hMs: parseTimeMs(p.reset5hMs ?? p.resetAtMs ?? p.resetTime),
          resetWeeklyMs: parseTimeMs(p.resetWeeklyMs ?? p.weeklyResetAtMs ?? p.weeklyResetTime),
        });
      }
      if (!pools.length) continue;
      const primaryPool = pools.find(p => /gemini/i.test(p.key)) || pools[0];
      const pVals = [primaryPool.remaining5hPct, primaryPool.remainingWeeklyPct].filter(v => v != null);
      const summaryPct = pVals.length ? Math.min(...pVals) : null;
      const updatedAtMs = Number(q?.meta?.fetchedAtMs || q?.updatedAtMs || data.updatedAtMs) || null;
      return {
        available: true,
        summaryPct,
        updatedAtMs,
        stale: !!q?.meta?.isStale || (updatedAtMs ? Date.now() - updatedAtMs > 30 * 60_000 : false),
        pools,
      };
    } catch {}
  }
  return { available: false, pools: [] };
}

function readClaudeAuth(force = false) {
  if (!force && claudeAuthCache && Date.now() - claudeAuthCache.at < CLAUDE_AUTH_TTL_MS) {
    return Promise.resolve(claudeAuthCache.value);
  }
  claudeAuthCache = null;
  return new Promise(resolve => {
    const bin = path.join(os.homedir(), '.local', 'bin', 'claude');
    const cmd = fs.existsSync(bin) ? bin : 'claude';
    execFile(cmd, ['auth', 'status'], { timeout: 2500, maxBuffer: 64 * 1024 }, (err, stdout) => {
      try {
        const info = JSON.parse(stdout.trim());
        // A signed-out CLI can exit nonzero with a valid loggedIn:false.
        if (typeof info.loggedIn !== 'boolean' || (err && info.loggedIn)) return resolve(null);
        const value = {
          cmd, loggedIn: info.loggedIn,
          subscription: info.authMethod === 'claude.ai' && info.apiProvider === 'firstParty',
          owner: info.email && createHash('sha256').update(JSON.stringify([info.email,info.orgId])).digest('hex'),
          plan: publicText(info.planTier || info.subscriptionType),
          email: maskEmail(info.email || ''),
        };
        claudeAuthCache = { at: Date.now(), value };
        resolve(value);
      } catch {
        resolve(null);
      }
    });
  });
}

// Claude Code records a refused turn as its own synthetic assistant entry:
// isApiErrorMessage with error "rate_limit". Only that counts, and only while
// it is the newest reply: a later answer means the limit has passed. Words in
// a prompt or a tool's output are never a limit.
function limitOf(entry) {
  if (entry?.type !== 'assistant' || !entry.message) return null;
  const at = Date.parse(entry.timestamp);
  if (!Number.isFinite(at)) return null;
  if (!entry.isApiErrorMessage) return entry.isSynthetic || entry.error ? null : { at, notice: null };
  if (entry.error !== 'rate_limit') return null;
  const content = entry.message.content;
  const text = Array.isArray(content) ? content.find(part => part?.type === 'text')?.text : content;
  return { at, notice: publicText(text).slice(0, 160) || '已触达限额' };
}

async function scanRecentClaudeActivity() {
  const projectsDir = path.join(os.homedir(), '.claude', 'projects');
  const now = Date.now(), window = 5 * 3600 * 1000;
  let recentFiles = [];
  try {
    const dirs = await fsp.readdir(projectsDir, { withFileTypes: true });
    for (const d of dirs) {
      if (!d.isDirectory()) continue;
      const dirPath = path.join(projectsDir, d.name);
      let entries;
      try { entries = await fsp.readdir(dirPath, { withFileTypes: true }); } catch { continue; }
      for (const e of entries) {
        if (!e.isFile() || !e.name.endsWith('.jsonl')) continue;
        const full = path.join(dirPath, e.name);
        try {
          const st = await fsp.stat(full);
          if (st.mtimeMs >= now - window) recentFiles.push({ full, mtimeMs: st.mtimeMs, size: st.size });
        } catch {}
      }
    }
  } catch {
    return { recentSessions: 0, limitNotice: null };
  }
  recentFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
  let newest = null;
  let totalCostUsd = 0;
  for (const [index, file] of recentFiles.entries()) {
    // User input and bookkeeping also bump mtime. Keep looking until
    // older files cannot contain a later reply. Cost samples stay bounded.
    if (index >= 4 && newest && file.mtimeMs < newest.at) break;
    try {
      const fh = await fsp.open(file.full, 'r');
      try {
        const readLen = Math.min(file.size, 65536);
        const buf = Buffer.alloc(readLen);
        await fh.read(buf, 0, readLen, Math.max(0, file.size - readLen));
        const lines = buf.toString('utf8').split('\n');
        let reply = null, cost = index >= 4;
        for (let i = lines.length - 1; i >= 0 && !(reply && cost); i--) {
          const line = lines[i].trim();
          if (!line.startsWith('{')) continue;
          let entry;
          try { entry = JSON.parse(line); } catch { continue; }
          if (!reply) reply = limitOf(entry);
          if (!cost && entry.type === 'cost-state' && Number.isFinite(entry.totalCostUSD)) {
            totalCostUsd += entry.totalCostUSD;
            cost = true;
          }
        }
        if (reply && (!newest || reply.at > newest.at)) newest = reply;
      } finally {
        await fh.close();
      }
    } catch {}
  }
  return {
    recentSessions: recentFiles.length,
    recentCostUsd: totalCostUsd > 0 ? Math.round(totalCostUsd * 100) / 100 : null,
    limitNotice: newest?.notice && now - newest.at < window ? newest.notice : null,
  };
}

// Use the CLI's subscription windows, never the model mix in behaviors.
// get_usage reports percentages. SDK rate_limit_event reports fractions.
function reading(used, reset, at) {
  // A subscription window starts on first use. An explicit zero can
  // therefore be authoritative even though no reset is scheduled yet.
  if (used === 0 && (reset == null || reset === '')) return {remaining:100, reset:null, at};
  const ms = typeof reset === 'number' ? reset * 1000 : Date.parse(reset);
  if (!Number.isFinite(used) || used < 0 || used > 100 || !Number.isFinite(ms) || ms <= at) return;
  return {remaining: +(100 - used).toFixed(6), reset: ms, at};
}

// cc-work owns the native login and the approved network route. Its local
// controller reports subscription percentages without starting a model turn.
// Never follow an arbitrary URL or send it the CLI's account information.
const panelOrigin = 'http://127.0.0.1:17998';
function hasUsagePanel(auth) {
  if (!auth.subscription || process.env.CLAUDE_CONFIG_DIR) return false;
  const marker = path.join(os.homedir(), '.local/share/claude-work/panel.json');
  return fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').trim() === panelOrigin + '/';
}

async function panelUsage(at) {
  const signal = AbortSignal.timeout(14000);
  async function request(route, method) {
    const response = await fetch(panelOrigin + route, {
      method, signal, redirect:'error', headers:{Origin:panelOrigin}
    });
    if (!response.ok && response.status !== 409) throw Error('Claude usage panel unavailable');
    return response.json();
  }
  let state = await request('/usage','POST');
  while (state.usage_loading) {
    await delay(350, undefined, {signal});
    state = await request('/status','GET');
  }
  // On failure the panel still includes the previous account's last report.
  if (state.display !== 'ready') return {error:'offline'};
  if (!(Date.parse(state.usage?.checked_at) >= at)) {
    const message = state.notice || '';
    if (/401|403|登录凭据|重新登录/.test(message)) return {error:'reauth'};
    return {error:message.includes('429') ? 'throttled' : 'unavailable'};
  }
  const limits = {};
  for (const item of state.usage.items) {
    if (item.key === 'five_hour' || item.key === 'seven_day')
      limits[item.key] = {utilization:item.used_pct, resets_at:item.resets_at};
  }
  return {limits};
}

function usageRequest(cmd) {
  const args = ['--print','--verbose','--input-format','stream-json','--output-format','stream-json',
    '--no-session-persistence','--strict-mcp-config','--tools','','--disable-slash-commands'];
  return new Promise(resolve => {
    const child = execFile(cmd, args, {cwd: os.homedir(), timeout: 6500}, (err, stdout) => {
      if (err) return resolve(null);
      for (const line of stdout.split('\n')) {
        let row;
        try { row = JSON.parse(line); } catch { continue; }
        const r = row.response;
        if (row.type === 'control_response' && r?.request_id === 'get_usage' && r.subtype === 'success')
          return resolve(r.response?.rate_limits_available === false ? null : r.response?.rate_limits);
      }
      resolve(null);
    });
    child.stdin.on('error', () => resolve(null));
    child.stdin.end(['initialize','get_usage'].map(subtype => JSON.stringify({
      type:'control_request', request_id:subtype, request:subtype === 'initialize' ? {subtype} : {subtype,skip_behaviors:true}
    })+'\n').join(''));
  });
}

// Keep only numeric observations, scoped to the active login and organization.
// Synchronous read/merge/rename keeps simultaneous pane events from losing a window.
function windowsFor(auth, updates = {}) {
  const root = process.env.DUAL_STUDIO_STATE || process.env.RELAY_STATE_ROOT;
  const file = root && auth.owner && path.join(root, 'claude-limits-'+auth.owner+'.json');
  let saved = {};
  if (file) {
    try { saved = JSON.parse(fs.readFileSync(file,'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') console.warn('Mio: Claude 额度缓存无法读取');
    }
  }
  const windows = {};
  let changed = false;
  for (const key of ['five_hour','seven_day']) {
    const old = saved?.[key], next = updates[key];
    if ((old?.reset > Date.now() || old?.reset === null && old.remaining === 100) &&
        old.at > Date.now()-30*60000 && Number.isFinite(old.remaining)) windows[key] = old;
    if (next && (!windows[key] || next.at >= windows[key].at)) {
      windows[key] = next;
      changed = true;
    }
  }
  if (file && changed) {
    const tmp = file+'.'+process.pid+'.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(windows), {mode:0o600});
      fs.renameSync(tmp, file);
    } catch { console.warn('Mio: Claude 额度缓存无法保存'); }
  }
  return windows;
}

async function recordClaudeLimit(spec, info) {
  if (spec.profileId || spec.configId || spec.profileHome || spec.env.CLAUDE_CONFIG_DIR !== process.env.CLAUDE_CONFIG_DIR) return;
  const key = info?.rateLimitType ?? info?.rate_limit_type;
  if (!['five_hour','seven_day'].includes(key) || !Number.isFinite(info.utilization)) return;
  const sample = reading(info.utilization * 100, info.resetsAt ?? info.resets_at, Date.now());
  if (!sample) return;
  const auth = await readClaudeAuth();
  if (!auth?.loggedIn || !auth.owner) return;
  windowsFor(auth, {[key]:sample});
  snapshotCache = null;
}

async function claudeWindows(auth, force) {
  const at = Date.now();
  const updates = {};
  if (force || !auth.checkedAt || at - auth.checkedAt >= CLAUDE_AUTH_TTL_MS) {
    auth.checkedAt = at;
    try {
      const {limits, error} = hasUsagePanel(auth) ? await panelUsage(at) : {limits:await usageRequest(auth.cmd)};
      for (const key of ['five_hour','seven_day']) {
        const item = limits?.[key];
        if (item) updates[key] = reading(item.utilization ?? item.used_percentage, item.resets_at, at);
      }
      auth.usageError = Object.values(updates).some(Boolean) ? null : error || 'unavailable';
    } catch {
      auth.usageError = 'unavailable';
    }
  }
  const {five_hour:short,seven_day:week} = windowsFor(auth, updates);
  const values = [short,week].filter(Boolean).map(w => w.remaining);
  return {
    usageError:auth.usageError,
    remaining5hPct:short?.remaining ?? null, reset5hMs:short?.reset ?? null,
    remainingWeeklyPct:week?.remaining ?? null, resetWeeklyMs:week?.reset ?? null,
    summaryPct:values.length ? Math.min(...values) : null
  };
}

async function readClaudeQuotas(force = false) {
  const auth = await readClaudeAuth(force);
  if (!auth) return { available: false, reason: 'auth-unavailable' };
  if (!auth.loggedIn) {
    return { available: false, loggedIn: false };
  }
  const [activity, windows] = await Promise.all([scanRecentClaudeActivity(), claudeWindows(auth, force)]);
  return {
    available: true,
    loggedIn: true,
    plan: auth.plan,
    email: auth.email,
    ...windows,
    limited: windows.summaryPct === 0 || windows.summaryPct == null && !!activity.limitNotice,
    limitNotice: windows.summaryPct > 0 ? null : activity.limitNotice,
    recentSessions: activity.recentSessions,
    recentCostUsd: activity.recentCostUsd,
  };
}

// Several windows poll at once; they share one read instead of each starting
// its own `claude auth status` and directory scan.
let collecting = null;
function collect({ force = false } = {}) {
  if (collecting) return collecting;
  if (!force && snapshotCache && Date.now() - snapshotCache.at < CACHE_TTL_MS) {
    return Promise.resolve(snapshotCache.data);
  }
  collecting = (async () => {
    const [codex, agy, claude] = await Promise.all([
      readCodexQuotas(),
      readAgyQuotas(),
      readClaudeQuotas(force),
    ]);
    const data = { updatedAt: Date.now(), codex, agy, claude };
    snapshotCache = { at: Date.now(), data };
    return data;
  })().finally(() => { collecting = null; });
  return collecting;
}

module.exports = { collect, maskEmail, scanRecentClaudeActivity, recordClaudeLimit };
