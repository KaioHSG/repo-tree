import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT } from '../test-support/sandbox.mjs';

const SOURCES = ['template/repo-tree/config.js', 'src/api.js'];
const EXPORTS = ['apiGet', 'cachedApiGet', 'cachePeek', 'cacheGet', 'cacheSet', 'CACHE_TTL'];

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

function createApi(fetchImpl) {
  const storage = createStorage();
  const code = SOURCES
    .map(f => readFileSync(path.join(ROOT, f), 'utf8'))
    .join('\n;\n') + '\n;globalThis.__exports = { ' + EXPORTS.join(', ') + ' };';
  const context = vm.createContext({ localStorage: storage, fetch: fetchImpl, Date, console, URLSearchParams });
  vm.runInContext(code, context, { filename: 'api-test.js' });
  return { api: context.__exports, storage };
}

function jsonResponse(data, etag = '"v1"') {
  return {
    status: 200,
    ok: true,
    headers: headers({ etag }),
    json: async () => data,
  };
}

test('cachedApiGet: serves repeated calls from localStorage', async () => {
  let calls = 0;
  const { api } = createApi(async () => {
    calls++;
    return jsonResponse({ name: 'repo' });
  });
  assert.deepEqual({ ...(await api.cachedApiGet('/repos/a/b')) }, { name: 'repo' });
  assert.deepEqual({ ...(await api.cachedApiGet('/repos/a/b')) }, { name: 'repo' });
  assert.equal(calls, 1);
});

test('cachedApiGet: expired entry revalidates with If-None-Match and uses 304', async () => {
  const seen = [];
  const { api, storage } = createApi(async (url, opts) => {
    seen.push({ url, opts });
    if (seen.length === 1) return jsonResponse({ name: 'repo' }, '"abc"');
    return { status: 304, ok: false, headers: headers(), json: async () => { throw new Error('no body'); } };
  });

  assert.deepEqual({ ...(await api.cachedApiGet('/repos/a/b')) }, { name: 'repo' });
  const raw = JSON.parse(storage.getItem('ghc_/repos/a/b'));
  raw.ts = Date.now() - api.CACHE_TTL - 1;
  storage.setItem('ghc_/repos/a/b', JSON.stringify(raw));

  assert.deepEqual({ ...(await api.cachedApiGet('/repos/a/b')) }, { name: 'repo' });
  assert.equal(seen.length, 2);
  assert.equal(seen[1].opts.headers['If-None-Match'], '"abc"');
});

test('cachedApiGet: rate-limited revalidation falls back to stale cached data', async () => {
  const { api, storage } = createApi(async () => ({
    status: 403,
    ok: false,
    headers: headers({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1700000000' }),
    json: async () => ({}),
  }));
  storage.setItem('ghc_/x', JSON.stringify({ ts: Date.now() - api.CACHE_TTL - 1, data: [1, 2], etag: '"old"' }));

  assert.deepEqual([...(await api.cachedApiGet('/x'))], [1, 2]);
});

test('cachedApiGet: rate limit with no cached data still throws RATE_LIMITED', async () => {
  const { api } = createApi(async () => ({
    status: 403,
    ok: false,
    headers: headers({ 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1700000000' }),
    json: async () => ({}),
  }));
  await assert.rejects(() => api.cachedApiGet('/x'), /RATE_LIMITED/);
});

test('cachePeek: returns stale data that cacheGet rejects', async () => {
  const { api, storage } = createApi(async () => jsonResponse({}));
  storage.setItem('ghc_/list', JSON.stringify({ ts: Date.now() - api.CACHE_TTL - 1, data: [{ name: 'a' }] }));
  assert.equal(api.cacheGet('/list'), null);
  assert.equal(JSON.stringify(api.cachePeek('/list')), JSON.stringify([{ name: 'a' }]));
});
