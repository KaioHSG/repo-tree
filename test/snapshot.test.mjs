import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { hostname } from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import * as snapshot from '../src/snapshot.mjs';
import { ROOT } from '../test-support/sandbox.mjs';

function fakeResponse(status, data = {}, values = {}) {
  const lower = {};
  for (const [k, v] of Object.entries(values)) lower[k.toLowerCase()] = v;
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: k => lower[k.toLowerCase()] ?? null },
    json: async () => data,
  };
}

function captureLogs(t) {
  const logs = [];
  const original = { log: console.log, warn: console.warn, error: console.error };
  console.log = (...args) => logs.push(args.join(' '));
  console.warn = (...args) => logs.push(args.join(' '));
  console.error = (...args) => logs.push(args.join(' '));
  t.after(() => {
    console.log = original.log;
    console.warn = original.warn;
    console.error = original.error;
  });
  return logs;
}

function createTempSite(t) {
  const temp = mkdtempSync(path.join(os.tmpdir(), 'repo-tree-snapshot-'));
  const configDir = path.join(temp, 'site', 'repo-tree');
  mkdirSync(configDir, { recursive: true });
  const configPath = path.join(configDir, 'config.js');
  writeFileSync(configPath, [
    "const USER = 'octo';",
    "const CONFIG = { allowedRepos: ['alpha'], excludeRepos: [] };",
  ].join('\n'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const outDir = path.join(configDir, 'snapshot');
  return { temp, configDir, configPath, outDir, stateDir: outDir + '.state' };
}

async function startServer(t, handler) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push(req.url);
    const send = (status, body, headers = {}) => {
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'x-ratelimit-remaining': '4999',
        'x-ratelimit-limit': '5000',
        ...headers,
      });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    handler(req, res, send);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return { baseUrl: 'http://127.0.0.1:' + server.address().port, requests };
}

function alphaHandler({ treeStatus } = {}) {
  return (req, res, send) => {
    if (req.url.startsWith('/users/octo/repos')) {
      return send(200, [
        { name: 'alpha', default_branch: 'main', description: 'Alpha repo' },
      ]);
    }
    if (req.url === '/repos/octo/alpha/releases?per_page=5') {
      return send(200, [{ tag_name: 'v1', name: 'One', assets: [] }]);
    }
    if (req.url === '/repos/octo/alpha/git/trees/main?recursive=1') {
      const status = typeof treeStatus === 'function' ? treeStatus() : treeStatus;
      if (status && status.status) {
        return send(status.status, status.body || {}, status.headers || {});
      }
      return send(200, {
        sha: 'sha-alpha',
        truncated: false,
        tree: [{ path: 'src/index.js', type: 'blob', size: 12 }],
      });
    }
    return send(404, { message: 'Not Found' });
  };
}

test('built snapshot.min.mjs runs as CLI and through stdin (remote/CDN usage)', () => {
  const script = path.join(ROOT, 'snapshot.min.mjs');
  const direct = execFileSync(process.execPath, [script, '--help'], { encoding: 'utf8' });
  assert.match(direct, /Repo Tree snapshot generator/);

  const piped = spawnSync(process.execPath, ['--input-type=module', '-', '--help'], {
    input: readFileSync(script, 'utf8'),
    encoding: 'utf8',
  });
  assert.equal(piped.status, 0, piped.stderr);
  assert.match(piped.stdout, /Repo Tree snapshot generator/);
});

test('parseArgs: reads options and defaults', () => {
  const defaults = snapshot.parseArgs(['node', 'snapshot.mjs']);
  assert.equal(defaults.config, 'repo-tree/config.js');
  assert.equal(defaults.out, '');
  assert.equal(defaults.sections, 'repos,releases,trees');
  assert.equal(defaults.help, false);

  const parsed = snapshot.parseArgs([
    'node', 'snapshot.mjs',
    '--config=site/config.js',
    '--out', 'dist/snapshot',
    '--user', 'octo',
    '--sections', 'repos,trees',
  ]);
  assert.equal(parsed.config, 'site/config.js');
  assert.equal(parsed.out, 'dist/snapshot');
  assert.equal(parsed.user, 'octo');
  assert.equal(parsed.sections, 'repos,trees');
});

test('readSiteConfig: evaluates the real template config without a browser', () => {
  const configPath = path.join(ROOT, 'template/repo-tree/config.js');
  const site = snapshot.readSiteConfig(configPath);
  assert.equal(site.user, 'GitHub');
  assert.equal(site.config.showFileTree, true);
  assert.equal(site.config.snapshot, false);
  assert.ok(Array.isArray(site.config.allowedRepos));
});

test('isRepoShown: allowlist takes precedence over exclude list', () => {
  assert.equal(snapshot.isRepoShown({ allowedRepos: ['a'], excludeRepos: ['a'] }, 'a'), true);
  assert.equal(snapshot.isRepoShown({ allowedRepos: ['a'], excludeRepos: [] }, 'b'), false);
  assert.equal(snapshot.isRepoShown({ allowedRepos: [], excludeRepos: ['x'] }, 'x'), false);
  assert.equal(snapshot.isRepoShown({ allowedRepos: [], excludeRepos: ['x'] }, 'y'), true);
});

test('pickRepo / pickRelease / pickTree: keep only public compact fields', () => {
  const repo = snapshot.pickRepo({
    name: 'demo',
    description: 'Demo',
    language: 'JS',
    stargazers_count: 3,
    forks_count: 1,
    updated_at: '2026-01-01T00:00:00Z',
    pushed_at: '2025-12-31T00:00:00Z',
    default_branch: 'dev',
    html_url: 'https://github.com/octo/demo',
    clone_url: 'https://github.com/octo/demo.git',
    private: false,
    token: 'secret',
  });
  assert.deepEqual(repo, {
    name: 'demo',
    description: 'Demo',
    language: 'JS',
    stargazers_count: 3,
    forks_count: 1,
    updated_at: '2026-01-01T00:00:00Z',
    pushed_at: '2025-12-31T00:00:00Z',
    default_branch: 'dev',
    html_url: 'https://github.com/octo/demo',
    clone_url: 'https://github.com/octo/demo.git',
  });

  const release = snapshot.pickRelease({
    tag_name: 'v1.0.0',
    name: 'First',
    published_at: '2026-01-02T00:00:00Z',
    html_url: 'https://github.com/octo/demo/releases/tag/v1.0.0',
    assets: [{ name: 'app.zip', browser_download_url: 'https://x/app.zip', size: 99 }],
    author: { login: 'x' },
  });
  assert.deepEqual(release.assets, [
    { name: 'app.zip', browser_download_url: 'https://x/app.zip' },
  ]);
  assert.equal(release.tag_name, 'v1.0.0');
  assert.equal('author' in release, false);

  const tree = snapshot.pickTree({
    sha: 'abc',
    truncated: true,
    tree: [
      { path: '/src', type: 'tree', sha: 'x' },
      { path: 'src/index.js', type: 'blob', size: 12, url: 'x' },
      { path: 'sub', type: 'commit' },
    ],
  });
  assert.deepEqual(tree, {
    sha: 'abc',
    truncated: true,
    entries: [
      { path: 'src', type: 'tree' },
      { path: 'src/index.js', type: 'blob', size: 12 },
      { path: 'sub', type: 'blob', size: 0 },
    ],
  });
});

test('createClient: sends token headers, reads rate limit and handles 404/403', async () => {
  const seen = [];
  const client = snapshot.createClient({
    token: 'tok',
    apiBase: 'https://api.test/',
    userAgent: 'repo-tree-test',
    fetchImpl: async (url, opts) => {
      seen.push({ url, headers: opts.headers });
      if (url.endsWith('/ok')) {
        return fakeResponse(200, { ok: true }, {
          'x-ratelimit-remaining': '41',
          'x-ratelimit-limit': '5000',
        });
      }
      if (url.endsWith('/missing')) return fakeResponse(404);
      return fakeResponse(403);
    },
  });

  const ok = await client.request('/ok');
  assert.deepEqual(ok, { data: { ok: true }, notFound: false });
  assert.equal(seen[0].url, 'https://api.test/ok');
  assert.equal(seen[0].headers.Authorization, 'Bearer tok');
  assert.equal(seen[0].headers['User-Agent'], 'repo-tree-test');
  assert.equal(client.calls, 1);
  assert.equal(client.remaining, 41);
  assert.equal(client.limit, 5000);

  const missing = await client.request('/missing');
  assert.equal(missing.notFound, true);
  assert.equal(missing.data, null);

  await assert.rejects(() => client.request('/blocked'), /forbidden/i);
});

test('createClient: classifies 403/429 rate limits and permission errors', async () => {
  const now = Date.parse('2026-01-06T12:00:00Z');
  const resetSeconds = Math.floor((now + 3600 * 1000) / 1000);

  let fetches = 0;
  let nextResponse = null;
  const client = snapshot.createClient({
    apiBase: 'https://api.test',
    now: () => now,
    fetchImpl: async () => {
      fetches++;
      return nextResponse;
    },
  });

  nextResponse = fakeResponse(403, { message: 'API rate limit exceeded' }, {
    'x-ratelimit-remaining': '0',
    'x-ratelimit-reset': String(resetSeconds),
    'x-ratelimit-limit': '60',
  });
  await assert.rejects(() => client.request('/primary'), err => {
    assert.ok(err instanceof snapshot.RateLimitError);
    assert.equal(err.kind, 'primary');
    assert.equal(err.status, 403);
    assert.equal(err.resumeAt, resetSeconds * 1000);
    assert.match(err.message, /rate limit/i);
    return true;
  });
  assert.equal(fetches, 1);
  assert.equal(client.remaining, 0);
  assert.equal(client.limit, 60);

  // Preemptive: knows the quota is exhausted and does not burn another fetch.
  await assert.rejects(() => client.request('/after-primary'), err => {
    assert.ok(err instanceof snapshot.RateLimitError);
    assert.equal(err.kind, 'primary');
    return true;
  });
  assert.equal(fetches, 1);

  const other = snapshot.createClient({
    apiBase: 'https://api.test',
    now: () => now,
    fetchImpl: async url => {
      if (url.endsWith('/retry')) {
        return fakeResponse(429, {}, { 'retry-after': '30', 'x-ratelimit-remaining': '42' });
      }
      if (url.endsWith('/abuse')) {
        return fakeResponse(403, { message: 'You have exceeded a secondary rate limit.' }, {
          'x-ratelimit-remaining': '42',
        });
      }
      return fakeResponse(403, { message: 'Resource not accessible by integration' }, {
        'x-ratelimit-remaining': '42',
      });
    },
  });

  await assert.rejects(() => other.request('/retry'), err => {
    assert.ok(err instanceof snapshot.RateLimitError);
    assert.equal(err.kind, 'secondary');
    assert.equal(err.resumeAt, now + 30 * 1000);
    return true;
  });

  await assert.rejects(() => other.request('/abuse'), err => {
    assert.ok(err instanceof snapshot.RateLimitError);
    assert.equal(err.kind, 'secondary');
    assert.equal(err.resumeAt, now + 60 * 1000);
    return true;
  });

  await assert.rejects(() => other.request('/permission'), err => {
    assert.equal(err instanceof snapshot.RateLimitError, false);
    assert.match(err.message, /forbidden/i);
    assert.match(err.message, /Resource not accessible/);
    return true;
  });
});

test('fetchRepos / fetchReleases / fetchTree: paginate and map GitHub payloads', async () => {
  const requests = [];
  const client = {
    async request(apiPath) {
      requests.push(apiPath);
      if (apiPath.includes('/users/octo/repos')) {
        const page = Number(/[?&]page=(\d+)/.exec(apiPath)[1]);
        if (page === 1) {
          return {
            notFound: false,
            data: Array.from({ length: 100 }, (_, i) => ({ name: 'r' + i, default_branch: 'main' })),
          };
        }
        return { notFound: false, data: [{ name: 'last', default_branch: 'dev' }] };
      }
      if (apiPath.includes('/releases')) {
        return { notFound: false, data: [{ tag_name: 'v1' }] };
      }
      if (apiPath.includes('/git/trees/')) {
        return { notFound: false, data: { sha: 'sha', tree: [{ path: 'a.txt', type: 'blob', size: 1 }] } };
      }
      return { notFound: true, data: null };
    },
  };

  const repos = await snapshot.fetchRepos(client, 'octo');
  assert.equal(repos.length, 101);
  assert.equal(repos[100].name, 'last');
  assert.ok(requests[0].includes('per_page=100'));
  assert.ok(requests[0].includes('type=owner'));
  assert.ok(requests[1].includes('page=2'));

  const releases = await snapshot.fetchReleases(client, 'octo', repos[0]);
  assert.equal(releases[0].tag_name, 'v1');

  const tree = await snapshot.fetchTree(client, 'octo', repos[100]);
  assert.equal(tree.sha, 'sha');
  assert.equal(tree.entries[0].path, 'a.txt');
  assert.ok(requests[requests.length - 1].includes('/git/trees/dev?recursive=1'));
});

test('main: writes compact filtered snapshot and leaves it untouched when unchanged', async t => {
  const temp = mkdtempSync(path.join(os.tmpdir(), 'repo-tree-snapshot-'));
  const configDir = path.join(temp, 'site', 'repo-tree');
  mkdirSync(configDir, { recursive: true });
  const configPath = path.join(configDir, 'config.js');
  writeFileSync(configPath, [
    "const USER = 'octo';",
    "const CONFIG = { allowedRepos: ['alpha'], excludeRepos: [] };",
  ].join('\n'));
  const outDir = path.join(configDir, 'snapshot');
  const serverRequests = [];

  const server = http.createServer((req, res) => {
    serverRequests.push(req.url);
    const send = (status, body) => {
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'x-ratelimit-remaining': '4999',
        'x-ratelimit-limit': '5000',
      });
      res.end(JSON.stringify(body));
    };
    if (req.url.startsWith('/users/octo/repos')) {
      return send(200, [
        {
          name: 'alpha',
          description: 'Alpha repo',
          language: 'JavaScript',
          stargazers_count: 7,
          forks_count: 2,
          updated_at: '2026-01-01T00:00:00Z',
          pushed_at: '2025-12-31T00:00:00Z',
          default_branch: 'main',
          html_url: 'https://github.com/octo/alpha',
          clone_url: 'https://github.com/octo/alpha.git',
          extra: 'drop me',
        },
        { name: 'beta', default_branch: 'main' },
      ]);
    }
    if (req.url === '/repos/octo/alpha/releases?per_page=5') {
      return send(200, [
        {
          tag_name: 'v1',
          name: 'One',
          published_at: '2026-01-02T00:00:00Z',
          html_url: 'https://github.com/octo/alpha/releases/tag/v1',
          assets: [{ name: 'app.zip', browser_download_url: 'https://x/app.zip', size: 99 }],
        },
      ]);
    }
    if (req.url === '/repos/octo/alpha/git/trees/main?recursive=1') {
      return send(200, {
        sha: 'sha-alpha',
        truncated: false,
        tree: [
          { path: 'src', type: 'tree' },
          { path: 'src/index.js', type: 'blob', size: 12 },
        ],
      });
    }
    return send(404, { message: 'Not Found' });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  t.after(() => rmSync(temp, { recursive: true, force: true }));
  const baseUrl = 'http://127.0.0.1:' + server.address().port;

  const logs = [];
  const originalLog = console.log;
  const originalWarn = console.warn;
  const originalError = console.error;
  console.log = (...args) => logs.push(args.join(' '));
  console.warn = (...args) => logs.push(args.join(' '));
  console.error = (...args) => logs.push(args.join(' '));
  t.after(() => {
    console.log = originalLog;
    console.warn = originalWarn;
    console.error = originalError;
  });

  await snapshot.main([
    'node', 'snapshot.mjs',
    '--config', configPath,
    '--out', outDir,
    '--api', baseUrl,
  ]);

  assert.ok(existsSync(path.join(outDir, 'manifest.json')));
  const manifest = JSON.parse(readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
  assert.equal(manifest.user, 'octo');
  assert.deepEqual(manifest.sections, { repos: true, releases: true, trees: true });
  assert.equal(manifest.counts.visibleRepos, 1);
  assert.deepEqual(manifest.counts.releases, 1);
  assert.deepEqual(manifest.counts.trees, 1);

  const repos = JSON.parse(readFileSync(path.join(outDir, 'repos.json'), 'utf8'));
  assert.equal(repos.length, 2);
  assert.equal('extra' in repos[0], false);
  assert.equal(repos[0].pushed_at, '2025-12-31T00:00:00Z');

  const releases = JSON.parse(readFileSync(path.join(outDir, 'releases', 'alpha.json'), 'utf8'));
  assert.deepEqual(releases[0].assets, [{ name: 'app.zip', browser_download_url: 'https://x/app.zip' }]);
  assert.equal(existsSync(path.join(outDir, 'releases', 'beta.json')), false);

  const tree = JSON.parse(readFileSync(path.join(outDir, 'trees', 'alpha.json'), 'utf8'));
  assert.equal(tree.sha, 'sha-alpha');
  assert.deepEqual(tree.entries[1], { path: 'src/index.js', type: 'blob', size: 12 });
  assert.equal(existsSync(path.join(outDir, 'trees', 'beta.json')), false);
  assert.equal(serverRequests.some(url => url.includes('/beta/')), false);
  assert.ok(logs.some(line => line.includes('Snapshot OK')));

  await snapshot.main([
    'node', 'snapshot.mjs',
    '--config', configPath,
    '--out', outDir,
    '--api', baseUrl,
  ]);
  const manifestAfter = JSON.parse(readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifestAfter, manifest);
  assert.ok(logs.some(line => line.includes('Snapshot unchanged')));
});

test('main: pauses on long rate limit, resumes from checkpoint, and does not refetch completed work', async t => {
  const site = createTempSite(t);
  captureLogs(t);
  let limited = true;
  const resetSeconds = Math.floor((Date.now() + 3600 * 1000) / 1000);
  const server = await startServer(t, alphaHandler({
    treeStatus: () => limited
      ? {
          status: 403,
          body: { message: 'API rate limit exceeded' },
          headers: {
            'x-ratelimit-remaining': '0',
            'x-ratelimit-reset': String(resetSeconds),
            'x-ratelimit-limit': '60',
          },
        }
      : null,
  }));

  const args = [
    'node', 'snapshot.mjs',
    '--config', site.configPath,
    '--out', site.outDir,
    '--api', server.baseUrl,
    '--max-wait', '0',
  ];

  const paused = await snapshot.main(args);
  assert.equal(paused.status, 'paused');
  assert.ok(paused.resumeAfter > Date.now());
  assert.equal(existsSync(path.join(site.outDir, 'manifest.json')), false);

  const stateAfterPause = snapshot.readState(site.stateDir);
  assert.equal(stateAfterPause.phase, 'paused');
  assert.equal(stateAfterPause.workIndex, 1);
  assert.equal(existsSync(path.join(site.stateDir, 'work', 'releases', 'alpha.json')), true);
  assert.equal(existsSync(path.join(site.stateDir, 'work', 'trees', 'alpha.json')), false);
  const requestsAtPause = server.requests.length;
  assert.equal(requestsAtPause, 3);

  // A run before the reset time exits without touching the API or checkpoint.
  const stillPaused = await snapshot.main(args);
  assert.equal(stillPaused.status, 'paused');
  assert.equal(server.requests.length, requestsAtPause);

  // Simulate time passing: clear resumeAfter in the checkpoint.
  const stateFile = path.join(site.stateDir, 'state.json');
  const edited = JSON.parse(readFileSync(stateFile, 'utf8'));
  edited.resumeAfter = Date.now() - 1000;
  writeFileSync(stateFile, JSON.stringify(edited, null, 2) + '\n');
  limited = false;

  const resumed = await snapshot.main(args);
  assert.equal(resumed.status, 'ok');
  assert.equal(existsSync(path.join(site.outDir, 'manifest.json')), true);
  assert.equal(existsSync(path.join(site.outDir, 'trees', 'alpha.json')), true);
  assert.equal(existsSync(path.join(site.stateDir, 'work')), false);

  const requestsAfterResume = server.requests.slice(requestsAtPause);
  assert.equal(requestsAfterResume.length, 1);
  assert.match(requestsAfterResume[0], /\/git\/trees\/main\?recursive=1$/);
  assert.equal(
    server.requests.filter(url => url.includes('/releases?per_page=5')).length,
    1
  );

  const done = snapshot.readState(site.stateDir);
  assert.equal(done.phase, 'done');
  assert.equal(done.resumeAfter, 0);
  assert.ok(done.lastCompletedAt > 0);
});

test('main: sleeps through a short rate-limit wait and retries in-process', async t => {
  const site = createTempSite(t);
  const logs = captureLogs(t);
  let treeCalls = 0;
  const server = await startServer(t, alphaHandler({
    treeStatus: () => {
      treeCalls++;
      if (treeCalls === 1) {
        return {
          status: 429,
          body: { message: 'secondary rate limit' },
          headers: { 'retry-after': '0.1', 'x-ratelimit-remaining': '42' },
        };
      }
      return null;
    },
  }));

  const result = await snapshot.main([
    'node', 'snapshot.mjs',
    '--config', site.configPath,
    '--out', site.outDir,
    '--api', server.baseUrl,
    '--max-wait', '2',
  ]);
  assert.equal(result.status, 'ok');
  assert.equal(treeCalls, 2);
  assert.ok(logs.some(line => /waiting/i.test(line)));
});

test('main: skips concurrent runs, recovers stale locks, and honors --interval', async t => {
  const site = createTempSite(t);
  captureLogs(t);
  const server = await startServer(t, (req, res, send) => {
    if (req.url.startsWith('/users/octo/repos')) return send(200, []);
    return send(404, { message: 'Not Found' });
  });

  mkdirSync(site.stateDir, { recursive: true });
  const lockFile = path.join(site.stateDir, 'lock.json');
  writeFileSync(lockFile, JSON.stringify({
    pid: process.pid,
    hostname: hostname(),
    token: 'other-process',
    startedAt: new Date().toISOString(),
    updatedAt: Date.now(),
  }));

  const args = [
    'node', 'snapshot.mjs',
    '--config', site.configPath,
    '--out', site.outDir,
    '--api', server.baseUrl,
  ];

  const skipped = await snapshot.main(args);
  assert.equal(skipped.status, 'skipped');
  assert.equal(skipped.reason, 'locked');
  assert.equal(server.requests.length, 0);
  assert.equal(existsSync(lockFile), true);

  // Stale lock (old heartbeat) is recovered.
  writeFileSync(lockFile, JSON.stringify({
    pid: 999999,
    hostname: hostname(),
    token: 'stale-process',
    startedAt: new Date(Date.now() - 3600 * 1000).toISOString(),
    updatedAt: Date.now() - 3600 * 1000,
  }));
  const first = await snapshot.main([...args, '--lock-ttl', '1']);
  assert.equal(first.status, 'ok');
  assert.equal(existsSync(lockFile), false);
  assert.equal(server.requests.length, 1);

  const throttled = await snapshot.main([...args, '--interval', '3600']);
  assert.equal(throttled.status, 'skipped');
  assert.equal(throttled.reason, 'interval');
  assert.equal(server.requests.length, 1);

  const forced = await snapshot.main([...args, '--interval', '3600', '--force']);
  assert.equal(forced.status, 'unchanged');
  assert.equal(server.requests.length, 2);
});
