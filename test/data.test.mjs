import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT } from '../test-support/sandbox.mjs';

const SOURCES = [
  'template/repo-tree/config.js',
  'src/tree.js',
  'src/api.js',
  'src/data.js',
];
const EXPORTS = [
  'CONFIG', 'USER', 'TREE_CACHE_TTL',
  'snapshotBaseDir', 'snapshotEnabled', 'snapshotHasSection',
  'getRepoListData', 'getRepoInfoData', 'getRepoReleasesData',
  'getRepoTreeData', 'getCachedTreeData', 'getSnapshotTreeData',
];

function createStorage() {
  const map = new Map();
  return {
    getItem: k => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: k => map.delete(k),
    key: i => [...map.keys()][i] ?? null,
    get length() { return map.size; },
  };
}

function headers(values = {}) {
  const lower = {};
  for (const [k, v] of Object.entries(values)) lower[k.toLowerCase()] = v;
  return { get: k => lower[k.toLowerCase()] ?? null };
}

function jsonResponse(data, status = 200) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: headers(status === 200 ? { etag: '"v1"' } : {}),
    json: async () => data,
  };
}

function createData(handler) {
  const storage = createStorage();
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    return handler(url, opts);
  };
  const code = SOURCES
    .map(f => readFileSync(path.join(ROOT, f), 'utf8'))
    .join('\n;\n') + '\n;globalThis.__exports = { ' + EXPORTS.join(', ') + ' };';
  const context = vm.createContext({
    localStorage: storage,
    fetch: fetchImpl,
    Date,
    console,
    URLSearchParams,
  });
  vm.runInContext(code, context, { filename: 'data-test.js' });
  return { data: context.__exports, calls, storage };
}

test('snapshotBaseDir: false disables, true uses base/snapshot, string uses custom URL', () => {
  const { data } = createData(() => jsonResponse({}));
  assert.equal(data.snapshotEnabled(), false);
  data.CONFIG.snapshot = true;
  assert.equal(data.snapshotBaseDir(), 'repo-tree/snapshot/');
  assert.equal(data.snapshotEnabled(), true);
  data.CONFIG.snapshot = 'https://cdn.example.com/snap/';
  assert.equal(data.snapshotBaseDir(), 'https://cdn.example.com/snap/');
});

test('getRepoTreeData: uses API once, normalizes cache and marks stale entries', async () => {
  const { data, calls, storage } = createData(url => {
    if (url.includes('/git/trees/main?recursive=1')) {
      return jsonResponse({
        sha: 'api-sha',
        truncated: false,
        tree: [{ path: 'src/a.js', type: 'blob', size: 4 }],
      });
    }
    return jsonResponse({}, 404);
  });

  const first = await data.getRepoTreeData('my-repo', 'main');
  assert.equal(first.fromSnapshot, false);
  assert.equal(first.sha, 'api-sha');
  assert.equal(first.entries[0].path, 'src/a.js');

  const cached = data.getCachedTreeData('my-repo', 'main');
  assert.equal(cached.stale, false);
  assert.equal(cached.entries[0].size, 4);

  const second = await data.getRepoTreeData('my-repo', 'main');
  assert.equal(second.entries[0].path, 'src/a.js');
  assert.equal(calls.length, 1);

  const key = 'ghc_/repos/GitHub/my-repo/git/trees/main?recursive=1';
  const raw = JSON.parse(storage.getItem(key));
  raw.ts = Date.now() - data.TREE_CACHE_TTL - 1000;
  storage.setItem(key, JSON.stringify(raw));
  assert.equal(data.getCachedTreeData('my-repo', 'main').stale, true);
});

test('snapshot: raw data, release and tree are served without GitHub API calls', async () => {
  const { data, calls } = createData(url => {
    if (url === 'repo-tree/snapshot/manifest.json') {
      return jsonResponse({ version: 1, sections: { repos: true, releases: true, trees: true } });
    }
    if (url === 'repo-tree/snapshot/repos.json') {
      return jsonResponse([{ name: 'my-repo', default_branch: 'dev' }]);
    }
    if (url === 'repo-tree/snapshot/releases/my-repo.json') {
      return jsonResponse([{ tag_name: 'v1' }]);
    }
    if (url === 'repo-tree/snapshot/trees/my-repo.json') {
      return jsonResponse({
        sha: 'snap-sha',
        truncated: false,
        entries: [{ path: 'README.md', type: 'blob', size: 3 }],
      });
    }
    return jsonResponse({}, 404);
  });
  data.CONFIG.snapshot = true;

  const list = await data.getRepoListData();
  assert.equal(list[0].name, 'my-repo');
  const info = await data.getRepoInfoData('my-repo');
  assert.equal(info.default_branch, 'dev');
  const releases = await data.getRepoReleasesData('my-repo');
  assert.equal(releases[0].tag_name, 'v1');
  const tree = await data.getRepoTreeData('my-repo', 'dev');
  assert.equal(tree.fromSnapshot, true);
  assert.equal(tree.sha, 'snap-sha');
  assert.equal(tree.entries[0].path, 'README.md');
  assert.equal(calls.some(c => c.url.includes('api.github.com')), false);
});

test('snapshot: missing tree file falls back to GitHub API', async () => {
  const { data, calls } = createData(url => {
    if (url === 'repo-tree/snapshot/manifest.json') {
      return jsonResponse({ version: 1, sections: { repos: true, releases: false, trees: true } });
    }
    if (url === 'repo-tree/snapshot/trees/my-repo.json') return jsonResponse({}, 404);
    if (url.includes('/git/trees/main?recursive=1')) {
      return jsonResponse({ sha: 'api', tree: [{ path: 'a.txt', type: 'blob', size: 1 }] });
    }
    return jsonResponse({}, 404);
  });
  data.CONFIG.snapshot = true;

  const tree = await data.getRepoTreeData('my-repo', 'main');
  assert.equal(tree.fromSnapshot, false);
  assert.equal(tree.entries[0].path, 'a.txt');
  assert.ok(calls.some(c => c.url.includes('api.github.com')));
});

test('snapshot: missing manifest falls back to the API for the repo list', async () => {
  const { data, calls } = createData(url => {
    if (url === 'repo-tree/snapshot/manifest.json') return jsonResponse({}, 404);
    if (url.includes('/users/GitHub/repos')) return jsonResponse([{ name: 'api-repo' }]);
    return jsonResponse({}, 404);
  });
  data.CONFIG.snapshot = true;

  const list = await data.getRepoListData();
  assert.equal(list[0].name, 'api-repo');
  assert.ok(calls.some(c => c.url.includes('api.github.com')));
});
