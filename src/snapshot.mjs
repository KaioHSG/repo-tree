#!/usr/bin/env node
// Repo Tree snapshot generator
//
// Generates a small static JSON snapshot of the GitHub data used by Repo Tree:
// repository listing, releases and recursive file trees. Serve the output from
// any static host (GitHub Pages, Cloudflare Pages, Nginx, S3/R2/CDN...) and
// point CONFIG.snapshot to that directory or URL.
//
// Usage:
//   node snapshot.min.mjs
//   node snapshot.min.mjs --config repo-tree/config.js --out repo-tree/snapshot
//   node snapshot.min.mjs --sections repos,releases   (skip trees)
//
// Token (optional, strongly recommended for larger accounts):
//   GITHUB_TOKEN or GH_TOKEN environment variable, read-only public access.

import { readFileSync, writeFileSync, mkdirSync, rmSync, renameSync, existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { hostname } from 'node:os';
import { createHash } from 'node:crypto';

const DEFAULT_API = 'https://api.github.com';
const KNOWN_SECTIONS = ['repos', 'releases', 'trees'];
const STATE_VERSION = 1;
const DEFAULT_MAX_WAIT_MS = 300 * 1000;
const DEFAULT_LOCK_TTL_MS = 120 * 1000;
const RATE_LIMIT_FALLBACK_MS = 60 * 1000;
const WAIT_BUFFER_MS = 500;

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function formatDuration(ms) {
  const total = Math.max(0, Math.round(ms / 1000));
  if (total < 60) return total + 's';
  const min = Math.floor(total / 60);
  const sec = total % 60;
  if (min < 60) return min + 'm' + (sec ? ' ' + sec + 's' : '');
  const hours = Math.floor(min / 60);
  const rem = min % 60;
  return hours + 'h' + (rem ? ' ' + rem + 'm' : '');
}

function parseDuration(value, fallbackMs) {
  if (value === undefined || value === null || value === '' || value === true) return fallbackMs;
  if (typeof value === 'number') {
    return Number.isFinite(value) && value >= 0 ? value * 1000 : fallbackMs;
  }
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)?$/i.exec(String(value).trim());
  if (!match) return fallbackMs;
  const n = Number(match[1]);
  if (!Number.isFinite(n)) return fallbackMs;
  const unit = (match[2] || 's').toLowerCase();
  const mult = unit === 'ms' ? 1 : unit === 'm' ? 60000 : unit === 'h' ? 3600000 : 1000;
  return Math.max(0, n * mult);
}

function parseArgs(argv) {
  const args = {
    config: 'repo-tree/config.js',
    out: '',
    user: '',
    sections: 'repos,releases,trees',
    api: process.env.GITHUB_API_URL || DEFAULT_API,
    state: '',
    maxWait: '300',
    interval: '0',
    lockTtl: '120',
    force: false,
    help: false,
  };
  const aliases = { 'max-wait': 'maxWait', 'lock-ttl': 'lockTtl' };
  for (let i = 2; i < argv.length; i++) {
    const raw = argv[i];
    if (!raw.startsWith('--')) continue;
    const eq = raw.indexOf('=');
    const key = eq === -1 ? raw.slice(2) : raw.slice(2, eq);
    if (eq === -1 && (key === 'help' || key === 'h')) {
      args.help = true;
      continue;
    }
    if (eq === -1 && key === 'force') {
      args.force = true;
      continue;
    }
    let value = eq === -1 ? undefined : raw.slice(eq + 1);
    if (value === undefined) {
      if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) value = argv[++i];
      else value = true;
    }
    const target = aliases[key] || key;
    if (target === 'help' || target === 'h') args.help = true;
    else if (target === 'force') args.force = value !== 'false' && value !== false;
    else args[target] = value;
  }
  return args;
}

function readSiteConfig(configPath) {
  const code = readFileSync(configPath, 'utf8');
  const context = vm.createContext({
    console: { log() {}, warn() {}, error() {} },
    window: {},
  });
  const result = vm.runInContext(
    code + '\n;({ USER: typeof USER !== "undefined" ? USER : "", CONFIG: typeof CONFIG !== "undefined" ? CONFIG : {} })',
    context,
    { filename: configPath, timeout: 2000 }
  ) || {};
  return {
    user: String(result.USER || '').trim(),
    config: result.CONFIG && typeof result.CONFIG === 'object' ? result.CONFIG : {},
  };
}

function isRepoShown(config, name) {
  const allowed = Array.isArray(config && config.allowedRepos) ? config.allowedRepos : [];
  const excluded = Array.isArray(config && config.excludeRepos) ? config.excludeRepos : [];
  if (allowed.length > 0) return allowed.includes(name);
  return !excluded.includes(name);
}

function pickRepo(repo) {
  return {
    name: String(repo.name || ''),
    description: repo.description || '',
    language: repo.language || '',
    stargazers_count: Number(repo.stargazers_count) || 0,
    forks_count: Number(repo.forks_count) || 0,
    updated_at: repo.updated_at || '',
    pushed_at: repo.pushed_at || '',
    default_branch: repo.default_branch || 'main',
    html_url: repo.html_url || '',
    clone_url: repo.clone_url || '',
  };
}

function pickRelease(rel) {
  return {
    tag_name: rel.tag_name || '',
    name: rel.name || '',
    published_at: rel.published_at || '',
    html_url: rel.html_url || '',
    assets: (Array.isArray(rel.assets) ? rel.assets : []).map(asset => ({
      name: asset.name || '',
      browser_download_url: asset.browser_download_url || '',
    })),
  };
}

function pickTree(data) {
  const source = Array.isArray(data && data.tree)
    ? data.tree
    : (Array.isArray(data && data.entries) ? data.entries : []);
  const entries = [];
  for (const item of source) {
    if (!item || !item.path) continue;
    const p = String(item.path).replace(/^\/+|\/+$/g, '');
    if (!p) continue;
    if (item.type === 'tree') entries.push({ path: p, type: 'tree' });
    else entries.push({ path: p, type: 'blob', size: Number(item.size) || 0 });
  }
  return {
    sha: (data && data.sha) || '',
    truncated: !!(data && data.truncated),
    entries,
  };
}

class RateLimitError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'RateLimitError';
    this.isRateLimit = true;
    this.status = details.status || 0;
    this.kind = details.kind || 'rate-limit';
    this.resumeAt = details.resumeAt || 0;
    this.apiPath = details.apiPath || '';
  }
}

function isRateLimitError(err) {
  return !!(err && (err.isRateLimit === true || err instanceof RateLimitError));
}

function parseRetryAfterMs(value, nowMs) {
  if (!value) return 0;
  const n = Number(value);
  if (Number.isFinite(n) && n >= 0) return n * 1000;
  const date = Date.parse(String(value));
  if (Number.isFinite(date) && date > 0) return Math.max(0, date - nowMs);
  return 0;
}

async function readResponseMessage(res) {
  try {
    if (typeof res.text === 'function') {
      const text = await res.text();
      if (!text) return '';
      try {
        const parsed = JSON.parse(text);
        return String((parsed && parsed.message) || text).slice(0, 300);
      } catch (_) {
        return String(text).slice(0, 300);
      }
    }
    if (typeof res.json === 'function') {
      const parsed = await res.json();
      return String((parsed && parsed.message) || '').slice(0, 300);
    }
  } catch (_) {}
  return '';
}

function createClient({ token, apiBase, userAgent, fetchImpl, now }) {
  const doFetch = fetchImpl || globalThis.fetch;
  const nowFn = typeof now === 'function' ? now : Date.now;
  const base = String(apiBase || DEFAULT_API).replace(/\/$/, '');
  const hint = token
    ? ''
    : ' Set GITHUB_TOKEN/GH_TOKEN to raise the limit from 60/h to 5,000/h.';
  let calls = 0;
  let lastRemaining = null;
  let lastLimit = null;
  let lastReset = 0;

  async function request(apiPath) {
    const preNow = nowFn();
    if (lastRemaining === 0 && lastReset > preNow) {
      throw new RateLimitError(
        'GitHub API rate limit already exhausted for ' + apiPath +
        '. Resets at ' + new Date(lastReset).toISOString() + '.' + hint,
        { status: 403, kind: 'primary', resumeAt: lastReset, apiPath }
      );
    }

    const url = base + apiPath;
    for (let attempt = 0; attempt < 4; attempt++) {
      const headers = {
        Accept: 'application/vnd.github.v3+json',
        'User-Agent': userAgent || 'repo-tree-snapshot',
      };
      if (token) headers.Authorization = 'Bearer ' + token;

      calls++;
      let res;
      try {
        res = await doFetch(url, { headers });
      } catch (err) {
        if (attempt < 3) {
          await sleep(400 * (attempt + 1));
          continue;
        }
        throw new Error('Network error requesting ' + url + ': ' + err.message);
      }

      const remainingHeader = res.headers.get('x-ratelimit-remaining');
      if (remainingHeader !== null) lastRemaining = Number(remainingHeader);
      const limitHeader = res.headers.get('x-ratelimit-limit');
      if (limitHeader !== null) lastLimit = Number(limitHeader);
      const resetHeader = res.headers.get('x-ratelimit-reset');
      const resetSeconds = resetHeader !== null ? Number(resetHeader) : 0;
      const resetAt = Number.isFinite(resetSeconds) && resetSeconds > 0 ? resetSeconds * 1000 : 0;
      if (resetAt) lastReset = resetAt;

      if (res.status === 200) {
        return { data: await res.json(), notFound: false };
      }
      if (res.status === 404 || res.status === 409) {
        return { data: null, notFound: true };
      }
      if (res.status === 403 || res.status === 429) {
        const reqNow = nowFn();
        const remainingZero = remainingHeader !== null && Number(remainingHeader) <= 0;
        const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'), reqNow);
        let kind = '';
        let bodyMessage = '';
        if (remainingZero) kind = 'primary';
        else if (res.status === 429 || retryAfterMs > 0) kind = 'secondary';
        if (!kind) {
          bodyMessage = await readResponseMessage(res);
          if (/rate\s*limit|abuse/i.test(bodyMessage)) kind = 'secondary';
        }
        if (kind) {
          let resumeAt;
          if (kind === 'primary') {
            resumeAt = resetAt > reqNow ? resetAt : reqNow + 1000;
          } else if (retryAfterMs > 0) {
            resumeAt = reqNow + retryAfterMs;
          } else if (resetAt > reqNow && /rate\s*limit/i.test(bodyMessage)) {
            resumeAt = resetAt;
          } else {
            resumeAt = reqNow + RATE_LIMIT_FALLBACK_MS;
          }
          throw new RateLimitError(
            'GitHub API rate limit (' + kind + ', HTTP ' + res.status + ') for ' + apiPath +
            '. Resets at ' + new Date(resumeAt).toISOString() + '.' + hint,
            { status: res.status, kind, resumeAt, apiPath }
          );
        }
        throw new Error(
          'GitHub API forbidden (HTTP ' + res.status + ') for ' + apiPath +
          (bodyMessage ? ': ' + bodyMessage : '')
        );
      }
      if (res.status >= 500 && attempt < 3) {
        await sleep(500 * (attempt + 1));
        continue;
      }
      throw new Error('GitHub API HTTP ' + res.status + ' for ' + apiPath);
    }
    throw new Error('GitHub API request failed for ' + apiPath);
  }

  return {
    request,
    get calls() { return calls; },
    get remaining() { return lastRemaining; },
    get limit() { return lastLimit; },
    get reset() { return lastReset; },
  };
}

async function fetchRepoPage(client, user, page) {
  const res = await client.request(
    '/users/' + encodeURIComponent(user) +
    '/repos?per_page=100&sort=updated&type=owner&page=' + page
  );
  if (res.notFound) throw new Error('GitHub user not found: ' + user);
  return Array.isArray(res.data) ? res.data : [];
}

async function fetchRepos(client, user) {
  const repos = [];
  for (let page = 1; page <= 100; page++) {
    const batch = await fetchRepoPage(client, user, page);
    for (const repo of batch) repos.push(pickRepo(repo));
    if (batch.length < 100) break;
  }
  return repos;
}

async function fetchReleases(client, user, repo) {
  const res = await client.request(
    '/repos/' + encodeURIComponent(user) + '/' + encodeURIComponent(repo.name) + '/releases?per_page=5'
  );
  if (res.notFound) return [];
  return (Array.isArray(res.data) ? res.data : []).map(pickRelease);
}

async function fetchTree(client, user, repo) {
  const branch = repo.default_branch || 'main';
  const res = await client.request(
    '/repos/' + encodeURIComponent(user) + '/' + encodeURIComponent(repo.name) +
    '/git/trees/' + encodeURIComponent(branch) + '?recursive=1'
  );
  if (res.notFound) return { sha: '', truncated: false, entries: [] };
  return pickTree(res.data);
}

function writeJson(filePath, data, pretty) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, JSON.stringify(data, null, pretty ? 2 : 0) + '\n');
}

function writeJsonAtomic(filePath, data, pretty) {
  mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = filePath + '.tmp-' + process.pid;
  writeFileSync(tmp, JSON.stringify(data, null, pretty ? 2 : 0) + '\n');
  renameSync(tmp, filePath);
}

function listRelativeFiles(dir, prefix = '') {
  const files = [];
  if (!existsSync(dir)) return files;
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const rel = prefix ? prefix + '/' + entry.name : entry.name;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...listRelativeFiles(full, rel));
    else files.push(rel);
  }
  return files.sort();
}

function snapshotsEquivalent(tmpDir, outDir) {
  if (!existsSync(outDir)) return false;
  try {
    const nextFiles = listRelativeFiles(tmpDir);
    const oldFiles = listRelativeFiles(outDir);
    if (JSON.stringify(nextFiles) !== JSON.stringify(oldFiles)) return false;
    for (const rel of nextFiles) {
      if (rel === 'manifest.json') continue;
      const a = readFileSync(path.join(tmpDir, rel));
      const b = readFileSync(path.join(outDir, rel));
      if (!a.equals(b)) return false;
    }
    const nextManifest = JSON.parse(readFileSync(path.join(tmpDir, 'manifest.json'), 'utf8'));
    const oldManifest = JSON.parse(readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
    delete nextManifest.generatedAt;
    delete oldManifest.generatedAt;
    return JSON.stringify(nextManifest) === JSON.stringify(oldManifest);
  } catch (_) {
    return false;
  }
}

function replaceDir(tmpDir, outDir) {
  const backup = outDir + '.bak-' + process.pid;
  rmSync(backup, { recursive: true, force: true });
  let hadOld = false;
  try {
    if (existsSync(outDir)) {
      renameSync(outDir, backup);
      hadOld = true;
    }
    renameSync(tmpDir, outDir);
    if (hadOld) rmSync(backup, { recursive: true, force: true });
  } catch (err) {
    if (hadOld && !existsSync(outDir) && existsSync(backup)) {
      try { renameSync(backup, outDir); } catch (_) {}
    }
    try { rmSync(tmpDir, { recursive: true, force: true }); } catch (_) {}
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Locking (cross-process guard on the same filesystem)
// ---------------------------------------------------------------------------

function isProcessAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return !!(err && err.code === 'EPERM');
  }
}

function lockIsStale(lock, nowMs, ttlMs, host) {
  if (!lock || typeof lock !== 'object') return true;
  const updated = Number(lock.updatedAt) || 0;
  if (!updated || nowMs - updated > ttlMs) return true;
  if (host && lock.hostname === host && lock.pid && !isProcessAlive(Number(lock.pid))) return true;
  return false;
}

function acquireLock(stateDir, opts = {}) {
  const ttlMs = Number.isFinite(opts.ttlMs) && opts.ttlMs > 0 ? opts.ttlMs : DEFAULT_LOCK_TTL_MS;
  const heartbeatMs = Number.isFinite(opts.heartbeatMs) && opts.heartbeatMs > 0
    ? opts.heartbeatMs
    : Math.min(30000, Math.max(1000, Math.floor(ttlMs / 4)));
  const nowFn = typeof opts.now === 'function' ? opts.now : Date.now;
  const pid = Number.isInteger(opts.pid) ? opts.pid : process.pid;
  const host = opts.hostname || hostname();
  const lockPath = path.join(stateDir, 'lock.json');
  mkdirSync(stateDir, { recursive: true });

  const token = pid + '-' + nowFn() + '-' + Math.random().toString(36).slice(2);
  const payload = {
    pid,
    hostname: host,
    token,
    startedAt: new Date(nowFn()).toISOString(),
    updatedAt: nowFn(),
  };

  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      writeFileSync(lockPath, JSON.stringify(payload), { flag: 'wx' });
      let timer = setInterval(() => {
        try {
          const current = JSON.parse(readFileSync(lockPath, 'utf8'));
          if (!current || current.token !== token) {
            clearInterval(timer);
            timer = null;
            return;
          }
          payload.updatedAt = nowFn();
          writeFileSync(lockPath, JSON.stringify(payload));
        } catch (_) {
          if (timer) {
            clearInterval(timer);
            timer = null;
          }
        }
      }, heartbeatMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
      return {
        acquired: true,
        token,
        path: lockPath,
        release() {
          if (timer) {
            clearInterval(timer);
            timer = null;
          }
          try {
            const current = JSON.parse(readFileSync(lockPath, 'utf8'));
            if (current && current.token === token) rmSync(lockPath, { force: true });
          } catch (_) {}
        },
      };
    } catch (err) {
      if (!err || err.code !== 'EEXIST') throw err;
    }
    let existing = null;
    try {
      existing = JSON.parse(readFileSync(lockPath, 'utf8'));
    } catch (_) {}
    if (existing && !lockIsStale(existing, nowFn(), ttlMs, host)) {
      return { acquired: false, holder: existing };
    }
    try { rmSync(lockPath, { force: true }); } catch (_) {}
  }
  return { acquired: false, holder: null };
}

// ---------------------------------------------------------------------------
// Checkpoint / resume
// ---------------------------------------------------------------------------

function stateFilePath(stateDir) {
  return path.join(stateDir, 'state.json');
}

function readState(stateDir) {
  try {
    const file = stateFilePath(stateDir);
    if (!existsSync(file)) return null;
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (!data || data.version !== STATE_VERSION) return null;
    if (!data.phase) return null;
    return data;
  } catch (_) {
    return null;
  }
}

function writeState(stateDir, state) {
  state.updatedAt = Date.now();
  writeJsonAtomic(stateFilePath(stateDir), state, true);
}

function snapshotFingerprint({ user, sections, config, outDir, apiBase }) {
  const payload = {
    user: String(user || ''),
    sections: [...sections].sort(),
    allowedRepos: Array.isArray(config && config.allowedRepos) ? config.allowedRepos : [],
    excludeRepos: Array.isArray(config && config.excludeRepos) ? config.excludeRepos : [],
    outDir: path.resolve(outDir),
    apiBase: String(apiBase || DEFAULT_API).replace(/\/$/, ''),
  };
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

class PausedSignal extends Error {
  constructor(result) {
    super('Snapshot paused');
    this.name = 'PausedSignal';
    this.pausedResult = result;
  }
}

function usage() {
  return [
    'Repo Tree snapshot generator',
    '',
    'Usage: node snapshot.min.mjs [options]',
    '',
    'Options:',
    '  --config <path>     Site config.js (default: repo-tree/config.js)',
    '  --out <dir>         Output directory (default: <config dir>/snapshot)',
    '  --user <name>       GitHub user (default: USER from config.js)',
    '  --sections <list>   Comma list: repos,releases,trees (default: all)',
    '  --api <url>         GitHub API base (default: https://api.github.com)',
    '  --state <dir>       Checkpoint/lock dir (default: <out>.state)',
    '  --max-wait <time>   Max rate-limit wait in-process (default: 300s)',
    '  --interval <time>   Min interval between fresh runs (default: 0)',
    '  --lock-ttl <time>   Stale lock timeout (default: 120s)',
    '  --force             Ignore --interval',
    '  --help              Show this help',
    '',
    'Time values accept seconds or suffixes: 300, 5m, 1h.',
    '',
    'Environment:',
    '  GITHUB_TOKEN / GH_TOKEN   Optional read-only token (recommended)',
  ].join('\n');
}

async function main(argv = process.argv) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(usage());
    return { status: 'help' };
  }

  const configPath = path.resolve(args.config);
  if (!existsSync(configPath)) {
    throw new Error('Config file not found: ' + configPath + ' (use --config <path>)');
  }
  const site = readSiteConfig(configPath);
  const user = String(args.user || site.user || '').trim();
  if (!user) {
    throw new Error('No GitHub USER found. Set USER in config.js or pass --user <name>.');
  }

  const sections = new Set(
    String(args.sections || 'repos,releases,trees')
      .split(',')
      .map(s => s.trim().toLowerCase())
      .filter(Boolean)
  );
  for (const section of sections) {
    if (!KNOWN_SECTIONS.includes(section)) {
      throw new Error('Unknown section "' + section + '". Valid: ' + KNOWN_SECTIONS.join(', '));
    }
  }
  if (!sections.has('repos')) {
    throw new Error('The "repos" section is required.');
  }

  const outDir = path.resolve(args.out || path.join(path.dirname(configPath), 'snapshot'));
  const stateDir = path.resolve(args.state || outDir + '.state');
  const workDir = path.join(stateDir, 'work');
  const maxWaitMs = parseDuration(args.maxWait, DEFAULT_MAX_WAIT_MS);
  const intervalMs = parseDuration(args.interval, 0);
  const lockTtlMs = parseDuration(args.lockTtl, DEFAULT_LOCK_TTL_MS);
  const force = args.force === true || args.force === 'true';
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  const apiBase = args.api;
  const fingerprint = snapshotFingerprint({ user, sections, config: site.config, outDir, apiBase });

  const lock = acquireLock(stateDir, {
    ttlMs: lockTtlMs,
    heartbeatMs: Math.min(30000, Math.max(1000, Math.floor(lockTtlMs / 4))),
  });
  if (!lock.acquired) {
    const holder = lock.holder || {};
    console.log(
      'Snapshot skipped: another snapshot process is running' +
      (holder.pid ? ' (PID ' + holder.pid + ')' : '') + '.'
    );
    return { status: 'skipped', reason: 'locked' };
  }

  const onSigint = () => {
    try { lock.release(); } catch (_) {}
    console.error('Snapshot interrupted (SIGINT); progress saved in ' + stateDir + '.');
    process.exit(130);
  };
  const onSigterm = () => {
    try { lock.release(); } catch (_) {}
    console.error('Snapshot interrupted (SIGTERM); progress saved in ' + stateDir + '.');
    process.exit(143);
  };
  process.once('SIGINT', onSigint);
  process.once('SIGTERM', onSigterm);

  try {
    let state = readState(stateDir);
    if (state && state.fingerprint !== fingerprint) {
      console.log('Snapshot checkpoint invalidated: config/options changed.');
      rmSync(workDir, { recursive: true, force: true });
      rmSync(stateFilePath(stateDir), { force: true });
      state = null;
    }

    const now = Date.now();
    if (state && state.phase === 'paused' && Number(state.resumeAfter) > now) {
      const resumeAt = Number(state.resumeAfter);
      console.log(
        'Snapshot paused until ' + new Date(resumeAt).toISOString() +
        ' (' + formatDuration(resumeAt - now) + '); run again later to resume.'
      );
      return { status: 'paused', resumeAfter: resumeAt };
    }

    if (state && state.phase === 'done') {
      const last = Number(state.lastCompletedAt) || 0;
      if (!force && intervalMs > 0 && last && now < last + intervalMs) {
        console.log(
          'Snapshot skipped: last completed at ' + new Date(last).toISOString() +
          ' (use --force to override --interval).'
        );
        return { status: 'skipped', reason: 'interval', lastCompletedAt: last };
      }
      state = null;
    }

    if (state && (state.phase === 'running' || state.phase === 'paused')) {
      const checkpointOk = existsSync(workDir) && existsSync(path.join(workDir, 'repos.json'));
      if (!checkpointOk) {
        console.log('Snapshot checkpoint is incomplete; starting fresh.');
        rmSync(workDir, { recursive: true, force: true });
        rmSync(stateFilePath(stateDir), { force: true });
        state = null;
      } else if (state.phase === 'paused') {
        state.phase = 'running';
        state.resumeAfter = 0;
        state.reason = '';
        writeState(stateDir, state);
        console.log('Snapshot resuming checkpoint...');
      } else {
        console.log('Snapshot resuming checkpoint...');
      }
    }

    if (!state) {
      rmSync(workDir, { recursive: true, force: true });
      mkdirSync(workDir, { recursive: true });
      writeJson(path.join(workDir, 'repos.json'), [], false);
      state = {
        version: STATE_VERSION,
        fingerprint,
        user,
        outDir,
        phase: 'running',
        startedAt: new Date(now).toISOString(),
        updatedAt: now,
        reposNextPage: 1,
        reposDone: false,
        workIndex: 0,
        resumeAfter: 0,
        reason: '',
        lastCompletedAt: 0,
      };
      writeState(stateDir, state);
    }

    const client = createClient({ token, apiBase, userAgent: 'repo-tree-snapshot' });
    if (!token) {
      console.warn('Warning: GITHUB_TOKEN/GH_TOKEN is not set; using unauthenticated limit (60 requests/hour).');
    }

    const runStep = async fn => {
      for (;;) {
        try {
          return await fn();
        } catch (err) {
          if (!isRateLimitError(err)) throw err;
          const waitMs = Math.max(0, Number(err.resumeAt || 0) - Date.now());
          if (waitMs <= maxWaitMs) {
            console.warn(
              'GitHub rate limit (' + (err.kind || 'rate-limit') + '); waiting ' +
              formatDuration(waitMs) + ' until ' + new Date(Date.now() + waitMs).toISOString() + '...'
            );
            await sleep(waitMs + WAIT_BUFFER_MS);
            continue;
          }
          const resumeAt = Number(err.resumeAt || 0) || (Date.now() + maxWaitMs);
          state.phase = 'paused';
          state.resumeAfter = resumeAt;
          state.reason = err.kind || 'rate-limit';
          writeState(stateDir, state);
          console.warn(
            'GitHub rate limit (' + state.reason + '); pausing snapshot until ' +
            new Date(resumeAt).toISOString() + ' (' + formatDuration(resumeAt - Date.now()) +
            '). Checkpoint saved; run again later to resume.'
          );
          throw new PausedSignal({ status: 'paused', resumeAfter: resumeAt });
        }
      }
    };

    let repos = [];
    try {
      const saved = JSON.parse(readFileSync(path.join(workDir, 'repos.json'), 'utf8'));
      if (Array.isArray(saved)) repos = saved;
    } catch (_) {
      repos = [];
    }

    if (!state.reposDone) {
      console.log('Fetching repositories for ' + user + '...');
      for (let page = state.reposNextPage || 1; page <= 100; page++) {
        const batch = await runStep(() => fetchRepoPage(client, user, page));
        for (const repo of batch) repos.push(pickRepo(repo));
        writeJson(path.join(workDir, 'repos.json'), repos, false);
        state.reposNextPage = page + 1;
        state.reposDone = batch.length < 100;
        writeState(stateDir, state);
        if (state.reposDone) break;
      }
      if (!state.reposDone) {
        state.reposDone = true;
        writeState(stateDir, state);
      }
    }

    const visibleRepos = repos.filter(repo => isRepoShown(site.config, repo.name));
    console.log('Repos: ' + repos.length + ' total, ' + visibleRepos.length + ' snapshot sections.');

    const workItems = [];
    for (const repo of visibleRepos) {
      if (sections.has('releases')) workItems.push({ repo, section: 'releases' });
      if (sections.has('trees')) workItems.push({ repo, section: 'trees' });
    }

    const releasesDir = path.join(workDir, 'releases');
    const treesDir = path.join(workDir, 'trees');
    if (sections.has('releases')) mkdirSync(releasesDir, { recursive: true });
    if (sections.has('trees')) mkdirSync(treesDir, { recursive: true });

    for (let i = Number(state.workIndex) || 0; i < workItems.length; i++) {
      const item = workItems[i];
      const repo = item.repo;
      if (item.section === 'releases') {
        const releases = await runStep(() => fetchReleases(client, user, repo));
        writeJson(path.join(releasesDir, encodeURIComponent(repo.name) + '.json'), releases, false);
        console.log('  releases ' + repo.name + ': ' + releases.length);
      } else {
        const tree = await runStep(() => fetchTree(client, user, repo));
        writeJson(path.join(treesDir, encodeURIComponent(repo.name) + '.json'), tree, false);
        console.log('  tree ' + repo.name + ': ' + tree.entries.length + (tree.truncated ? ' (truncated)' : ''));
      }
      state.workIndex = i + 1;
      writeState(stateDir, state);
    }

    const releaseCount = sections.has('releases') ? visibleRepos.length : 0;
    const treeCount = sections.has('trees') ? visibleRepos.length : 0;
    const manifest = {
      version: 1,
      generatedAt: new Date().toISOString(),
      user,
      sections: {
        repos: true,
        releases: sections.has('releases'),
        trees: sections.has('trees'),
      },
      counts: {
        repos: repos.length,
        visibleRepos: visibleRepos.length,
        releases: releaseCount,
        trees: treeCount,
      },
    };
    writeJson(path.join(workDir, 'manifest.json'), manifest, true);

    const rate = client.remaining !== null
      ? ' | rate limit remaining: ' + client.remaining + (client.limit ? '/' + client.limit : '')
      : '';

    if (snapshotsEquivalent(workDir, outDir)) {
      rmSync(workDir, { recursive: true, force: true });
      state.phase = 'done';
      state.resumeAfter = 0;
      state.reason = '';
      state.reposNextPage = 1;
      state.reposDone = false;
      state.workIndex = 0;
      state.lastCompletedAt = Date.now();
      writeState(stateDir, state);
      console.log('Snapshot unchanged: ' + outDir + ' (API calls: ' + client.calls + rate + ')');
      return { status: 'unchanged', outDir };
    }

    replaceDir(workDir, outDir);
    state.phase = 'done';
    state.resumeAfter = 0;
    state.reason = '';
    state.reposNextPage = 1;
    state.reposDone = false;
    state.workIndex = 0;
    state.lastCompletedAt = Date.now();
    writeState(stateDir, state);
    console.log('Snapshot OK: ' + outDir + ' (API calls: ' + client.calls + rate + ')');
    return { status: 'ok', outDir };
  } catch (err) {
    if (err && err.pausedResult) return err.pausedResult;
    try { rmSync(workDir, { recursive: true, force: true }); } catch (_) {}
    try { rmSync(stateFilePath(stateDir), { force: true }); } catch (_) {}
    throw err;
  } finally {
    process.removeListener('SIGINT', onSigint);
    process.removeListener('SIGTERM', onSigterm);
    lock.release();
  }
}

function isMainModule() {
  // Direct execution (`node snapshot.min.mjs`) or ESM stdin
  // (`curl ... | node --input-type=module -`).
  if (!process.argv[1] || process.argv[1] === '-') return true;
  return path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
}

if (isMainModule()) {
  main().catch(err => {
    console.error('Snapshot failed: ' + err.message);
    process.exitCode = 1;
  });
}

export {
  RateLimitError,
  isRateLimitError,
  parseArgs,
  readSiteConfig,
  isRepoShown,
  pickRepo,
  pickRelease,
  pickTree,
  createClient,
  fetchRepoPage,
  fetchRepos,
  fetchReleases,
  fetchTree,
  acquireLock,
  readState,
  snapshotFingerprint,
  replaceDir,
  snapshotsEquivalent,
  main,
};
