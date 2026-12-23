// direct GitHub API call
function apiRequest(path, etag) {
  const headers = { Accept: 'application/vnd.github.v3+json' };
  if (etag) headers['If-None-Match'] = etag;
  return fetch(`${GITHUB_API}${path}`, { headers }).then(r => {
    // A 304 means the cached payload is still current. GitHub does not count
    // conditional requests against the primary rate limit.
    if (r.status === 304) return { notModified: true };
    if (r.status === 403 || r.status === 429) {
      const err = new Error('RATE_LIMITED');
      const reset = Number(r.headers.get('x-ratelimit-reset'));
      const retryAfter = Number(r.headers.get('retry-after'));
      if (reset) err.resetAt = reset * 1000;
      else if (retryAfter) err.resetAt = Date.now() + retryAfter * 1000;
      throw err;
    }
    if (r.status === 404) throw new Error('NOT_FOUND');
    if (!r.ok) throw new Error('HTTP_' + r.status);
    return r.json().then(data => ({ data, etag: r.headers.get('etag') }));
  });
}

function apiGet(path) {
  return apiRequest(path).then(res => res.data);
}

// raw file fetch
function rawFetch(url) {
  return fetch(url).then(r => {
    if (!r.ok) throw new Error('NOT_FOUND');
    return r.text();
  });
}

// localStorage cache (TTL 1h, with ETag revalidation and stale fallback)
const CACHE_TTL = 60 * 60 * 1000;

function readCacheEntry(key) {
  try {
    const raw = localStorage.getItem('ghc_' + key);
    if (!raw) return null;
    const entry = JSON.parse(raw);
    if (!entry || typeof entry !== 'object' || !('data' in entry)) return null;
    return entry;
  } catch (_) { return null; }
}

function writeCacheEntry(key, entry) {
  const fullKey = 'ghc_' + key;
  try {
    localStorage.setItem(fullKey, JSON.stringify(entry));
  } catch (_) {
    // Quota exceeded or storage disabled: drop the oldest cached entries and
    // retry once so the cache keeps working instead of silently failing.
    try {
      const entries = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || k.indexOf('ghc_') !== 0) continue;
        let ts = 0;
        try { ts = JSON.parse(localStorage.getItem(k)).ts || 0; } catch (_) {}
        entries.push({ k, ts });
      }
      entries.sort((a, b) => a.ts - b.ts);
      for (let i = 0; i < entries.length; i++) {
        if (entries[i].k === fullKey) continue;
        localStorage.removeItem(entries[i].k);
        if (entries.length - i <= Math.ceil(entries.length / 4)) break;
      }
      localStorage.setItem(fullKey, JSON.stringify(entry));
    } catch (_) {}
  }
}

function cacheGet(key) {
  const entry = readCacheEntry(key);
  if (!entry) return null;
  if (Date.now() - entry.ts > CACHE_TTL) return null;
  return entry.data;
}

// Read a cached value even when it is past its TTL. Used to borrow metadata
// already present in the repository list without making another API call.
function cachePeek(key) {
  const entry = readCacheEntry(key);
  return entry ? entry.data : null;
}

function cacheSet(key, data, etag) {
  writeCacheEntry(key, { ts: Date.now(), data, etag: etag || undefined });
}

async function cachedApiGet(path, ttl, transform) {
  const maxAge = typeof ttl === 'number' ? ttl : CACHE_TTL;
  const entry = readCacheEntry(path);
  if (entry && Date.now() - entry.ts <= maxAge) return entry.data;

  function prepare(data) {
    if (typeof transform !== 'function') return data;
    const out = transform(data);
    return out === undefined ? data : out;
  }

  try {
    const res = await apiRequest(path, entry && entry.etag);
    if (res.notModified) {
      if (entry) {
        writeCacheEntry(path, { ts: Date.now(), data: entry.data, etag: entry.etag });
        return entry.data;
      }
      const retry = await apiRequest(path);
      const data = prepare(retry.data);
      writeCacheEntry(path, { ts: Date.now(), data, etag: retry.etag });
      return data;
    }
    const data = prepare(res.data);
    writeCacheEntry(path, { ts: Date.now(), data, etag: res.etag });
    return data;
  } catch (e) {
    // Offline, rate-limited or GitHub hiccup: serve a stale entry if we have
    // one rather than failing the whole page. A real 404 still surfaces.
    if (entry && e && e.message !== 'NOT_FOUND') return entry.data;
    throw e;
  }
}
