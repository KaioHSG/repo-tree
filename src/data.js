// data source layer: optional static snapshot first, GitHub API fallback

const REPO_LIST_PATH = '/users/' + USER + '/repos?per_page=100&sort=updated&type=owner';
const TREE_CACHE_TTL = 24 * 60 * 60 * 1000;

var _snapshotManifestPromise = null;
var _snapshotReposPromise = null;

function snapshotBaseDir() {
  if (typeof CONFIG === 'undefined' || !CONFIG || !CONFIG.snapshot) return null;
  if (typeof CONFIG.snapshot === 'string') {
    var url = CONFIG.snapshot.trim();
    if (!url) return null;
    return url.replace(/\/?$/, '/');
  }
  return String(CONFIG.base || 'repo-tree/').replace(/\/?$/, '/') + 'snapshot/';
}

function snapshotEnabled() {
  return snapshotBaseDir() !== null;
}

async function fetchSnapshotJson(relativePath) {
  var base = snapshotBaseDir();
  if (!base) return null;
  try {
    var resp = await fetch(base + relativePath);
    if (!resp.ok) return null;
    return await resp.json();
  } catch (_) {
    return null;
  }
}

function getSnapshotManifest() {
  if (!snapshotEnabled()) return Promise.resolve(null);
  if (!_snapshotManifestPromise) {
    _snapshotManifestPromise = fetchSnapshotJson('manifest.json').then(function(manifest) {
      return manifest && typeof manifest === 'object' ? manifest : null;
    });
  }
  return _snapshotManifestPromise;
}

function snapshotHasSection(manifest, section) {
  if (!manifest) return false;
  if (!manifest.sections || typeof manifest.sections !== 'object') return true;
  return !!manifest.sections[section];
}

function getSnapshotRepos() {
  if (!snapshotEnabled()) return Promise.resolve(null);
  if (!_snapshotReposPromise) {
    _snapshotReposPromise = getSnapshotManifest().then(function(manifest) {
      if (!snapshotHasSection(manifest, 'repos')) return null;
      return fetchSnapshotJson('repos.json').then(function(repos) {
        return Array.isArray(repos) ? repos : null;
      });
    });
  }
  return _snapshotReposPromise;
}

function findRepoInList(list, repoName) {
  if (!Array.isArray(list)) return null;
  var target = String(repoName || '').toLowerCase();
  for (var i = 0; i < list.length; i++) {
    if (String(list[i] && list[i].name || '').toLowerCase() === target) return list[i];
  }
  return null;
}

async function getRepoListData() {
  var snap = await getSnapshotRepos();
  if (Array.isArray(snap)) return snap;
  return cachedApiGet(REPO_LIST_PATH);
}

async function getRepoInfoData(repoName) {
  var snap = await getSnapshotRepos();
  var found = findRepoInList(snap, repoName);
  if (found) return found;

  var list = cachePeek(REPO_LIST_PATH);
  found = findRepoInList(list, repoName);
  if (found) return found;

  return cachedApiGet('/repos/' + USER + '/' + encodeURIComponent(repoName));
}

async function getRepoReleasesData(repoName) {
  var manifest = await getSnapshotManifest();
  if (snapshotHasSection(manifest, 'releases')) {
    var data = await fetchSnapshotJson('releases/' + encodeURIComponent(repoName) + '.json');
    if (Array.isArray(data)) return data;
  }
  return cachedApiGet('/repos/' + USER + '/' + encodeURIComponent(repoName) + '/releases?per_page=5');
}

function repoTreeApiPath(repoName, branch) {
  return '/repos/' + USER + '/' + encodeURIComponent(repoName) +
    '/git/trees/' + encodeURIComponent(branch || 'main') + '?recursive=1';
}

function getCachedTreeData(repoName, branch) {
  var path = repoTreeApiPath(repoName, branch);
  var raw = cachePeek(path);
  if (!raw) return null;
  var tree = normalizeTreePayload(raw, false);
  if (!tree) return null;
  var entry = readCacheEntry(path);
  tree.stale = !entry || Date.now() - entry.ts > TREE_CACHE_TTL;
  return tree;
}

async function getSnapshotTreeData(repoName) {
  var manifest = await getSnapshotManifest();
  if (!snapshotHasSection(manifest, 'trees')) return null;
  var data = await fetchSnapshotJson('trees/' + encodeURIComponent(repoName) + '.json');
  return normalizeTreePayload(data, true);
}

async function getRepoTreeData(repoName, branch) {
  var snap = await getSnapshotTreeData(repoName);
  if (snap) return snap;
  var path = repoTreeApiPath(repoName, branch);
  return cachedApiGet(path, TREE_CACHE_TTL, function(data) {
    return normalizeTreePayload(data, false);
  });
}
