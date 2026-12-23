// repo list

async function loadRepoList() {
  try {
    const repos = await getRepoListData();
    const grid = document.getElementById('repo-grid');
    const searchInput = document.getElementById('repo-search');
    const langSelect = document.getElementById('filter-lang');
    const sortSelect = document.getElementById('filter-sort');
    const countEl = document.getElementById('repo-count');

    // Save grid template children
    var gridTmpl = [];
    for (var c = grid.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 1) gridTmpl.push(c);
    }
    grid.innerHTML = '';

    let shown = [];
    let langs = new Set();
    for (const repo of repos) {
      if (!isRepoShown(repo.name)) continue;
      const card = document.createElement('div');
      card.className = 'repo-card';
      card.dataset.name = repo.name.toLowerCase();
      card.dataset.desc = (repo.description || '').toLowerCase();
      card.dataset.lang = (repo.language || '').toLowerCase();
      card.dataset.stars = repo.stargazers_count || 0;
      card.dataset.forks = repo.forks_count || 0;
      // GitHub's "Updated" date is the last push (pushed_at), not updated_at:
      // updated_at also moves when metadata (description, topics, ...) changes.
      var repoUpdatedAt = repo.pushed_at || repo.updated_at || '';
      card.dataset.updated = repoUpdatedAt;
      if (repo.language) langs.add(repo.language);

      // Clone template and fill
      for (var i = 0; i < gridTmpl.length; i++) {
        var clone = gridTmpl[i].cloneNode(true);
        if (clone.classList.contains('repo-name')) {
          var a = clone;
          a.href = './?' + encodeURIComponent(repo.name);
          a.textContent = repo.name;
        } else if (clone.classList.contains('repo-desc')) {
          clone.innerHTML = repo.description ? escapeHtml(repo.description) : UI.noDescription;
        } else if (clone.classList.contains('repo-meta')) {
          var langSpan = clone.querySelector('.repo-lang');
          if (langSpan) langSpan.textContent = repo.language || '';
          var starsSpan = clone.querySelector('.repo-stars');
          if (starsSpan) starsSpan.innerHTML = repo.stargazers_count > 0 ? UI.repoStarsIcon + repo.stargazers_count : '';
          var forksSpan = clone.querySelector('.repo-forks');
          if (forksSpan) forksSpan.innerHTML = repo.forks_count > 0 ? UI.repoForksIcon + repo.forks_count : '';
          var dateSpan = clone.querySelector('.repo-update');
          if (dateSpan) dateSpan.textContent = repoUpdatedAt
            ? new Date(repoUpdatedAt).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
            : '';
        }
        card.appendChild(clone);
      }
      card.dataset.all = card.textContent.toLowerCase();
      grid.appendChild(card);
      shown.push({ card, repo });
    }

    langSelect.innerHTML = '<option value="">' + UI.allLanguages + '</option>';
    [...langs].sort().forEach(l => {
      const opt = document.createElement('option');
      opt.value = l.toLowerCase();
      opt.textContent = l;
      langSelect.appendChild(opt);
    });

    sortSelect.innerHTML = '';
    SORT_OPTIONS.forEach(o => {
      const opt = document.createElement('option');
      opt.value = o.value;
      opt.textContent = o.label;
      sortSelect.appendChild(opt);
    });

    function doFilter() {
      const q = searchInput.value.toLowerCase().trim();
      const langVal = langSelect.value;
      const sortVal = sortSelect.value;

      const params = new URLSearchParams();
      if (q) params.set('q', q);
      if (langVal) params.set('lang', langVal);
      if (sortVal && sortVal !== 'updated') params.set('sort', sortVal);
      const newUrl = window.location.pathname + (params.toString() ? '?' + params : '');
      history.replaceState(null, '', newUrl);

      let filtered = shown.filter(({ card, repo }) => {
        if (!isRepoShown(repo.name)) return false;
        if (q && !card.dataset.all.includes(q)) return false;
        if (langVal && card.dataset.lang !== langVal) return false;
        return true;
      });

      filtered.sort((a, b) => {
        if (sortVal === 'stars') return b.card.dataset.stars - a.card.dataset.stars;
        if (sortVal === 'forks') return b.card.dataset.forks - a.card.dataset.forks;
        if (sortVal === 'name') return a.card.dataset.name.localeCompare(b.card.dataset.name);
        return b.card.dataset.updated.localeCompare(a.card.dataset.updated);
      });

      for (const { card } of shown) card.classList.add('filtered-out');
      for (const { card } of filtered) {
        card.classList.remove('filtered-out');
        grid.appendChild(card);
      }

      countEl.textContent = UI.repoCount(filtered.length, shown.length);
      countEl.classList.remove('hidden');
    }

    const params = getParams();
    if (params.q) searchInput.value = params.q;
    if (params.lang) { const opt = [...langSelect.options].find(o => o.value === params.lang); if (opt) langSelect.value = params.lang; }
    if (params.sort) { const opt = [...sortSelect.options].find(o => o.value === params.sort); if (opt) sortSelect.value = params.sort; }

    var filterTimer = null;
    function scheduleFilter() {
      if (filterTimer) clearTimeout(filterTimer);
      filterTimer = setTimeout(doFilter, 150);
    }

    searchInput.oninput = scheduleFilter;
    langSelect.onchange = doFilter;
    sortSelect.onchange = doFilter;
    doFilter();

    if (shown.length === 0) {
      grid.innerHTML = p('empty-state', UI.noReposFound);
      countEl.classList.add('hidden');
    }

    show('repo-list');
  } catch (e) {
    showError(UI.errorLoad);
  }
}

// repo view

// per-repo helpers

async function fetchRepoConfigJS(repoName) {
  try {
    var resp = await fetch(CONFIG.base + 'js/' + encodeURIComponent(repoName) + '.cfg.js');
    if (!resp.ok) return '';
    return await resp.text();
  } catch (_) { return ''; }
}

function applyRepoConfigJS(code) {
  if (!code || !code.trim()) return;
  try {
    var _ui = {}, _config = {};
    new Function('_ui', '_config', code)(_ui, _config);
    Object.assign(UI, _ui);
    Object.assign(CONFIG, _config);
  } catch (_) {}
}

async function loadRepoConfigJS(repoName) {
  applyRepoConfigJS(await fetchRepoConfigJS(repoName));
}

async function loadRepoHTML(repoName) {
  try {
    var resp = await fetch(CONFIG.base + 'html/' + encodeURIComponent(repoName) + '.html');
    if (!resp.ok) return null;
    var html = await resp.text();
    return html.trim() || null;
  } catch (_) { return null; }
}

async function fetchRepoCustomJS(repoName) {
  try {
    var resp = await fetch(CONFIG.base + 'js/' + encodeURIComponent(repoName) + '.js');
    if (!resp.ok) return '';
    return await resp.text();
  } catch (_) { return ''; }
}

function runRepoCustomJS(code, repoName, repoUrl) {
  if (!code || !code.trim()) return;
  try {
    new Function('UI', 'CONFIG', 'repoName', 'repoUrl', code)(UI, CONFIG, repoName, repoUrl);
  } catch (_) {}
}

async function loadRepoCustomJS(repoName, repoUrl) {
  runRepoCustomJS(await fetchRepoCustomJS(repoName), repoName, repoUrl);
}

function loadHighlightTheme() {
  var theme = CONFIG.highlightTheme || 'default';
  var href = stylesBaseDir() + encodeURIComponent(theme) + '.min.css';
  var id = 'hljs-theme';
  var existing = document.getElementById(id);
  if (existing) {
    existing.href = href;
    return;
  }
  var link = document.createElement('link');
  link.id = id;
  link.rel = 'stylesheet';
  link.href = href;
  document.head.appendChild(link);
}

// content helpers

async function fetchContent(repoName, fileName) {
  var content = null;
  var actualFile = fileName;
  var repoBase = RAW_BASE + '/' + encodeURIComponent(repoName) + '/' + currentBranch + '/';
  if (actualFile && isImageFile(actualFile)) {
    return {
      content: null,
      file: actualFile,
      imageUrl: repoBase + encodePathSegments(actualFile)
    };
  }
  if (!actualFile) {
    var candidates = CONFIG.allowedExtensions.length > 0 ? CONFIG.allowedExtensions : ['.md', '.txt', '.markdown'];
    // Try the usual README.md first; only if it is missing probe the other
    // allowed extensions in parallel so multiple 404s do not stack up.
    if (candidates.length > 0) {
      try {
        content = await rawFetch(repoBase + 'README' + candidates[0]);
        actualFile = 'README' + candidates[0];
      } catch (_) {}
      if (!content && candidates.length > 1) {
        var rest = candidates.slice(1);
        var results = await Promise.all(rest.map(function(ext) {
          return rawFetch(repoBase + 'README' + ext).then(
            function(text) { return text; },
            function() { return null; }
          );
        }));
        for (var i = 0; i < results.length; i++) {
          if (results[i]) {
            content = results[i];
            actualFile = 'README' + rest[i];
            break;
          }
        }
      }
    }
  } else {
    try {
      var path = encodePathSegments(actualFile);
      content = await rawFetch(repoBase + path);
    } catch (_) { content = null; }
  }
  if (!content) return null;
  return { content: content, file: actualFile };
}

function renderContent(el, content, file, repoName, branch, imageUrl) {
  var dot = file.lastIndexOf('.');
  var ext = dot !== -1 ? file.substring(dot).toLowerCase() : '';
  var isMd = ext === '.md';

  if (imageUrl) {
    el.innerHTML = h('img', {
      class: 'repo-image',
      src: imageUrl,
      alt: file,
      loading: 'lazy',
      decoding: 'async'
    });
    return;
  }

  if (isMd) {
    var rendered = marked.parse(content, { renderer: createRenderer(repoName, branch, file) });
    // Sanitize the rendered HTML before injecting it. Repo content is fetched
    // from raw.githubusercontent and skips GitHub's own sanitizer, so this is
    // the only thing standing between a README and the host origin.
    el.innerHTML = CONFIG.sanitize === false ? rendered : sanitizeHtml(rendered);
  } else {
    var lang = getLangForExtension(file);
    el.innerHTML = h('pre', null, h('code', 'language-' + lang, escapeHtml(content)));
  }
  highlightCodeBlocks(el);

  var U = UI;
  el.querySelectorAll('pre').forEach(function(pre) {
    if (pre.parentElement?.classList.contains('code-block')) return;
    var wrapper = document.createElement('div');
    wrapper.className = 'code-block';
    var btn = document.createElement('button');
    btn.className = 'copy-btn';
    btn.textContent = U.copyIcon;
    btn.onclick = async function() {
      try {
        await navigator.clipboard.writeText(pre.querySelector('code')?.textContent || pre.textContent);
        btn.textContent = U.copyOk;
        setTimeout(function() { btn.textContent = U.copyIcon; }, 2000);
      } catch (_) {
        btn.textContent = U.copyFail;
        setTimeout(function() { btn.textContent = U.copyIcon; }, 2000);
      }
    };
    pre.parentElement.insertBefore(wrapper, pre);
    wrapper.appendChild(btn);
    wrapper.appendChild(pre);
  });

  el.querySelectorAll('.heading-anchor').forEach(function(a) {
    a.onclick = function(e) {
      e.preventDefault();
      scrollToHeading(a.dataset.slug, a.dataset.url);
    };
  });
}

function renderContentNotFound(el, fileName, repoUrl) {
  var displayName = fileName || 'README';
  el.innerHTML = p('not-found-message', UI.fileNotFound, h('br'),
    anchor(repoUrl, 'not-found-link', UI.openOnGitHub));
}

function showFilepath(el, file) {
  if (!el || !file) return;
  el.textContent = '/' + file;
  el.classList.remove('hidden');
}

// file tree

function treeFileHref(repoName, filePath) {
  return './?' + encodeURIComponent(repoName) + '/' + encodePathSegments(filePath);
}

var _fileTreeDismissBound = false;
var FILE_TREE_OPEN_KEY = 'repo_tree_file_tree_open';

function readTreeOpenPref() {
  try {
    var value = localStorage.getItem(FILE_TREE_OPEN_KEY);
    if (value === '1') return true;
    if (value === '0') return false;
  } catch (_) {}
  // Collapsed until the Files button is pressed, so the tree is only loaded
  // (or read from cache) on demand.
  return false;
}

function writeTreeOpenPref(open) {
  try { localStorage.setItem(FILE_TREE_OPEN_KEY, open ? '1' : '0'); } catch (_) {}
}

function findFileTreeLayout(aside) {
  var layout = aside && aside.closest ? aside.closest('.repo-tree-layout') : null;
  if (!layout && typeof document.querySelector === 'function') {
    layout = document.querySelector('.repo-tree-layout');
  }
  return layout;
}

function setFileTreeOpen(aside, open, persist) {
  var layout = findFileTreeLayout(aside);
  if (!layout) return;
  layout.classList.toggle('tree-open', !!open);
  if (persist) writeTreeOpenPref(!!open);
}

function bindFileTreeDismiss() {
  if (_fileTreeDismissBound) return;
  _fileTreeDismissBound = true;
  document.addEventListener('click', function(e) {
    var layout = document.querySelector('.repo-tree-layout.tree-open');
    if (!layout) return;
    var aside = layout.querySelector('#file-tree');
    var toggle = document.getElementById('file-tree-toggle');
    if (aside && aside.contains(e.target)) return;
    if (toggle && toggle.contains(e.target)) return;
    setFileTreeOpen(aside, false, true);
  });
  document.addEventListener('keydown', function(e) {
    if (e.key !== 'Escape') return;
    var layout = document.querySelector('.repo-tree-layout.tree-open');
    if (!layout) return;
    var aside = layout.querySelector('#file-tree');
    setFileTreeOpen(aside, false, true);
    var toggle = document.getElementById('file-tree-toggle');
    if (toggle) toggle.focus();
  });
}

function hideFileTree() {
  var aside = document.getElementById('file-tree');
  var layout = findFileTreeLayout(aside);
  if (layout) {
    layout.classList.remove('tree-open');
    layout.classList.add('no-file-tree');
  }
  if (aside) aside.classList.add('hidden');
  var toggle = document.getElementById('file-tree-toggle');
  if (toggle) toggle.classList.add('hidden');
}

function ensureFileTreeMount(contentEl, onOpen) {
  var aside = document.getElementById('file-tree');
  var layout = contentEl && contentEl.closest ? contentEl.closest('.repo-tree-layout') : null;
  if (!layout && aside && aside.closest) layout = aside.closest('.repo-tree-layout');
  if (!contentEl || !contentEl.parentNode) return aside || null;

  if (!layout) {
    layout = document.createElement('div');
    layout.className = 'repo-tree-layout';
    contentEl.parentNode.insertBefore(layout, contentEl);
    layout.appendChild(contentEl);
  }
  layout.classList.remove('no-file-tree');

  if (!aside) {
    aside = document.createElement('aside');
    aside.id = 'file-tree';
  }
  if (aside.parentNode !== layout) {
    layout.insertBefore(aside, layout.firstChild);
  }
  aside.classList.remove('hidden');

  var toolbar = document.querySelector('.repo-tree-toolbar');
  var filepath = document.getElementById('repo-filepath');
  if (!toolbar) {
    toolbar = document.createElement('div');
    toolbar.className = 'repo-tree-toolbar';
    if (filepath && filepath.parentNode) {
      filepath.parentNode.insertBefore(toolbar, filepath);
      toolbar.appendChild(filepath);
    } else if (layout.parentNode) {
      layout.parentNode.insertBefore(toolbar, layout);
    }
  } else if (filepath && filepath.parentNode !== toolbar) {
    toolbar.appendChild(filepath);
  }

  var toggle = document.getElementById('file-tree-toggle');
  if (!toggle) {
    toggle = document.createElement('button');
    toggle.id = 'file-tree-toggle';
    toggle.textContent = '☰ ' + (UI.fileTreeToggle || 'Files');
  }
  if (toolbar) {
    if (toggle.parentNode !== toolbar) toolbar.insertBefore(toggle, toolbar.firstChild);
  } else if (layout.parentNode) {
    layout.parentNode.insertBefore(toggle, layout);
  }
  toggle.classList.remove('hidden');
  toggle.onclick = function() {
    var willOpen = !layout.classList.contains('tree-open');
    setFileTreeOpen(aside, willOpen, true);
    if (willOpen && typeof onOpen === 'function') onOpen();
  };
  bindFileTreeDismiss();
  setFileTreeOpen(aside, layout.classList.contains('tree-open'), false);
  return aside;
}

function renderFileTreeHeader(aside) {
  var header = document.createElement('div');
  header.className = 'file-tree-header';
  var title = document.createElement('span');
  title.className = 'file-tree-title';
  title.textContent = UI.fileTreeTitle || 'Files';
  header.appendChild(title);
  var close = document.createElement('button');
  close.className = 'file-tree-close';
  close.textContent = '×';
  close.onclick = function() {
    setFileTreeOpen(aside, false, true);
    var toggle = document.getElementById('file-tree-toggle');
    if (toggle) toggle.focus();
  };
  header.appendChild(close);
  return header;
}

function renderFileTreeMessage(aside, message) {
  aside.innerHTML = '';
  aside.appendChild(renderFileTreeHeader(aside));
  var note = document.createElement('p');
  note.className = 'file-tree-note';
  note.textContent = message;
  aside.appendChild(note);
}

function renderFileTree(aside, root, repoName, currentPath, truncated) {
  aside.innerHTML = '';
  aside.appendChild(renderFileTreeHeader(aside));

  if (truncated) {
    var trunc = document.createElement('p');
    trunc.className = 'file-tree-note';
    trunc.textContent = UI.fileTreeTruncated || 'Tree truncated by GitHub; showing a partial listing.';
    aside.appendChild(trunc);
  }

  if (!root || !root.children || root.children.length === 0) {
    var empty = document.createElement('p');
    empty.className = 'file-tree-note';
    empty.textContent = UI.fileTreeEmpty || 'No files found.';
    aside.appendChild(empty);
    return;
  }

  var expanded = {};
  var parts = String(currentPath || '').split('/');
  var cur = '';
  for (var i = 0; i < parts.length - 1; i++) {
    cur = cur ? cur + '/' + parts[i] : parts[i];
    expanded[cur] = true;
  }
  var targetPath = String(currentPath || '').replace(/^\/+/, '').toLowerCase();

  function makeList(nodes) {
    var ul = document.createElement('ul');
    ul.className = 'file-tree-list';
    for (var j = 0; j < nodes.length; j++) {
      var node = nodes[j];
      var li = document.createElement('li');
      if (node.type === 'tree') {
        li.className = 'file-tree-item is-dir';
        var open = !!expanded[node.path];
        var btn = document.createElement('button');
        btn.className = 'file-tree-dir';
        var caret = document.createElement('span');
        caret.className = 'file-tree-caret';
        caret.textContent = open ? '▾' : '▸';
        var name = document.createElement('span');
        name.className = 'file-tree-name';
        name.textContent = node.name + '/';
        btn.appendChild(caret);
        btn.appendChild(name);
        var sub = makeList(node.children);
        sub.className += ' file-tree-children' + (open ? '' : ' collapsed');
        btn.onclick = function(subList, caretEl) {
          return function() {
            var collapsed = subList.classList.toggle('collapsed');
            caretEl.textContent = collapsed ? '▸' : '▾';
          };
        }(sub, caret);
        li.appendChild(btn);
        li.appendChild(sub);
      } else {
        li.className = 'file-tree-item is-file';
        var a = document.createElement('a');
        var blocked = !isFileAllowed(node.path) || isFileExcluded(node.path);
        a.className = 'file-tree-file' +
          (node.path.toLowerCase() === targetPath ? ' current' : '') +
          (blocked ? ' blocked' : '');
        a.href = treeFileHref(repoName, node.path);
        a.textContent = node.name;
        a.title = node.path;
        a.addEventListener('click', function() {
          setFileTreeOpen(aside, false, true);
        });
        li.appendChild(a);
      }
      ul.appendChild(li);
    }
    return ul;
  }

  aside.appendChild(makeList(root.children));
}

function renderFileTreeError(aside, message, onRetry) {
  aside.innerHTML = '';
  aside.appendChild(renderFileTreeHeader(aside));
  var err = document.createElement('p');
  err.className = 'file-tree-note file-tree-error';
  err.textContent = message;
  aside.appendChild(err);
  var btn = document.createElement('button');
  btn.className = 'file-tree-load';
  btn.textContent = UI.fileTreeRetry || 'Try again';
  btn.onclick = function() {
    btn.disabled = true;
    btn.textContent = UI.fileTreeLoading || 'Loading...';
    if (typeof onRetry === 'function') onRetry();
  };
  aside.appendChild(btn);
}

function sameTreeContent(a, b) {
  if (!a || !b) return false;
  if (!!a.truncated !== !!b.truncated) return false;
  if (a.sha && b.sha && a.sha === b.sha) return true;
  return JSON.stringify(a.entries) === JSON.stringify(b.entries);
}

async function setupFileTree(repoName, branch, fileName, contentEl, isFilePage) {
  if (CONFIG.showFileTree === false) {
    hideFileTree();
    return;
  }
  var aside = null;
  var currentPath = String(fileName || '').replace(/^\/+/, '');
  var loaded = false;
  var loading = false;

  function isStaleView() {
    return currentRepo !== repoName || document.getElementById('file-tree') !== aside;
  }

  function loadTree() {
    if (loading || loaded) return;
    loaded = true;
    loading = true;

    // Cache first: opening the panel with a cached tree never touches the API.
    var cached = getCachedTreeData(repoName, branch);
    if (cached) {
      loading = false;
      renderFileTree(aside, buildFileTree(cached.entries), repoName, currentPath, cached.truncated);
      if (cached.stale) {
        // Stale-while-revalidate: keep showing the cached tree and make a
        // conditional request (snapshot first, 304 does not consume quota).
        getRepoTreeData(repoName, branch).then(function(tree) {
          if (!tree || isStaleView()) return;
          if (sameTreeContent(cached, tree)) return;
          renderFileTree(aside, buildFileTree(tree.entries), repoName, currentPath, tree.truncated);
        }).catch(function() {});
      }
      return;
    }

    renderFileTreeMessage(aside, UI.fileTreeLoading || 'Loading files...');
    getRepoTreeData(repoName, branch).then(function(tree) {
      if (isStaleView()) return;
      if (!tree) throw new Error('EMPTY_TREE');
      renderFileTree(aside, buildFileTree(tree.entries), repoName, currentPath, tree.truncated);
    }).catch(function(e) {
      if (isStaleView()) return;
      var msg = e && e.message === 'RATE_LIMITED'
        ? UI.errorRateLimited
        : (UI.fileTreeError || 'Could not load the file tree.');
      renderFileTreeError(aside, msg, function() {
        loaded = false;
        loading = false;
        loadTree();
      });
    }).then(function() {
      loading = false;
    });
  }

  aside = ensureFileTreeMount(contentEl, loadTree);
  if (!aside) return;
  // Entering a file page always starts with the tree closed, even if it was
  // open on the previous page. Remember the closed state so reloads/back
  // navigation do not reopen it.
  var wantOpen = !isFilePage && readTreeOpenPref();
  if (isFilePage) writeTreeOpenPref(false);
  setFileTreeOpen(aside, wantOpen, false);
  if (wantOpen) loadTree();
}

async function loadReleases(repoName, repoUrl, currentFile, releaseSection, releaseList) {
  var releases;
  try {
    releases = await getRepoReleasesData(repoName);
  } catch (_) { return false; }
  if (!releases || releases.length === 0) return false;

  releaseSection.classList.remove('hidden');
  const releasesHref = './?' + encodeURIComponent(repoName) + (currentFile ? '/' + encodePathSegments(currentFile) : '') + '#releases';
  var relBtn = releaseSection.querySelector('#release-heading');
  if (relBtn) {
    relBtn.onclick = (e) => {
      e.preventDefault();
      if (releaseSection) releaseSection.scrollIntoView({ behavior: 'smooth' });
      history.replaceState(null, '', releasesHref);
    };
  }

  var tmpl = releaseList.querySelector('.release-item');
  if (tmpl) {
    releaseList.innerHTML = '';
    for (const rel of releases) {
      var item = tmpl.cloneNode(true);
      item.removeAttribute('id');
      var tag = item.querySelector('.release-tag');
      if (tag) { tag.href = rel.html_url || '#'; tag.textContent = rel.tag_name || ''; }
      var nameEl = item.querySelector('.release-name');
      if (nameEl) nameEl.textContent = rel.name || rel.tag_name || UI.untaggedRelease;
      var dateEl = item.querySelector('.release-date');
      if (dateEl) dateEl.textContent = rel.published_at
        ? new Date(rel.published_at).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
        : '';
      var assetsEl = item.querySelector('.release-assets');
      if (assetsEl) {
        assetsEl.innerHTML = '';
        if (rel.assets && rel.assets.length > 0) {
          assetsEl.innerHTML = rel.assets.map(function(asset) {
            return h('a', { href: asset.browser_download_url, class: 'release-asset-link', download: '' }, escapeHtml(asset.name));
          }).join('');
        }
      }
      releaseList.appendChild(item);
    }
  }

  var rh = releaseSection.querySelector('#release-heading');
  if (rh) { rh.href = repoUrl + '/releases'; rh.target = '_blank'; rh.rel = 'noopener'; }
  return true;
}

function setupLazyReleases(repoName, repoUrl, currentFile, releaseSection, releaseList) {
  if (!releaseSection || !releaseList) return;

  var actionLink = document.querySelector('#repo-actions a[href="#releases"]');
  var releasesHref = './?' + encodeURIComponent(repoName) + (currentFile ? '/' + encodePathSegments(currentFile) : '') + '#releases';
  var loaded = false;
  var available = false;
  var loading = null;

  function ensureReleases() {
    if (loading) return loading;
    if (loaded) return Promise.resolve(available);
    loading = loadReleases(repoName, repoUrl, currentFile, releaseSection, releaseList)
      .then(function(ok) {
        available = ok;
        loaded = true;
        if (!ok && actionLink) actionLink.classList.add('hidden');
        return ok;
      })
      .catch(function() {
        loaded = true;
        if (actionLink) actionLink.classList.add('hidden');
        return false;
      });
    return loading;
  }

  if (actionLink) {
    actionLink.addEventListener('click', function(e) {
      if (loaded) return;
      e.preventDefault();
      ensureReleases().then(function(ok) {
        if (!ok) return;
        history.replaceState(null, '', releasesHref);
        releaseSection.scrollIntoView({ behavior: 'smooth' });
      });
    });
  }

  if (window.location.hash === '#releases') {
    ensureReleases().then(function(ok) {
      if (ok) setTimeout(function() { releaseSection.scrollIntoView({ behavior: 'smooth' }); }, 100);
    });
    return;
  }

  // Load releases when the section gets near the viewport (or when the user
  // clicks the Releases action). Observing immediately also covers short pages
  // that fit in the viewport and never fire a scroll event.
  var observeReleases = function() {
    if (loaded || loading) return;
    if (!releaseSection.parentNode) return;
    if (typeof IntersectionObserver === 'undefined') {
      ensureReleases();
      return;
    }
    var sentinel = document.createElement('div');
    sentinel.setAttribute('aria-hidden', 'true');
    sentinel.style.height = '1px';
    releaseSection.parentNode.insertBefore(sentinel, releaseSection);
    var io = new IntersectionObserver(function(entries) {
      if (entries.some(function(en) { return en.isIntersecting; })) {
        io.disconnect();
        if (sentinel.parentNode) sentinel.parentNode.removeChild(sentinel);
        ensureReleases();
      }
    }, { rootMargin: '200px 0px' });
    io.observe(sentinel);
  };
  observeReleases();
}

async function loadRepoView(repoName, fileName) {
  if (!isRepoShown(repoName)) {
    showError(UI.errorRepoNotFound(repoName));
    return;
  }

  currentRepo = repoName;
  currentFile = fileName;

  show('loading');

  var header = document.getElementById('repo-header');
  var titleEl = document.getElementById('repo-title');
  var actionsEl = document.getElementById('repo-actions');
  var releaseSection = document.getElementById('releases');
  var releaseList = document.getElementById('release-list');
  var contentEl = document.getElementById('markdown-content');
  var fpEl = document.getElementById('repo-filepath');
  var releaseTmpl = releaseList ? releaseList.querySelector('.release-item') : null;
  var releaseTmplHTML = releaseTmpl ? releaseTmpl.outerHTML : '';

  if (titleEl) titleEl.textContent = repoName;
  if (releaseList) releaseList.innerHTML = '';
  if (contentEl) contentEl.innerHTML = '';
  if (fpEl) fpEl.classList.add('hidden');
  if (releaseSection) releaseSection.classList.add('hidden');

  if (fileName && (!isFileAllowed(fileName) || isFileExcluded(fileName))) {
    let reason = '';
    if (!isFileAllowed(fileName) && CONFIG.allowedExtensions.length > 0) {
      reason = UI.blockedAllowed(CONFIG.allowedExtensions);
    }
    if (isFileExcluded(fileName)) {
      reason = UI.blockedExcluded(fileName.substring(fileName.lastIndexOf('.')).toLowerCase());
    }
    if (contentEl) contentEl.innerHTML = p('blocked-message', reason, h('br'), anchor('./?' + encodeURIComponent(repoName), '', UI.showReadme));
    if (titleEl) titleEl.textContent = UI.blockedTitle(repoName);
    // Keep the file tree available on blocked files so visitors can navigate
    // away. Metadata usually comes from the snapshot/list cache; it may only
    // hit the API if neither has the repo yet.
    var blockedBranch = currentBranch || 'main';
    try {
      var blockedRepo = await getRepoInfoData(repoName);
      blockedBranch = blockedRepo.default_branch || 'main';
      currentBranch = blockedBranch;
    } catch (_) {}
    show('repo-view');
    setupFileTree(repoName, blockedBranch, fileName, contentEl, true).catch(function() {});
    return;
  }

  // Per-repo assets are independent from each other and from GitHub metadata:
  // start every request immediately instead of chaining them with awaits.
  var cssPromise = loadRepoCSS(repoName).catch(function() {});
  var cfgPromise = fetchRepoConfigJS(repoName);
  var htmlPromise = loadRepoHTML(repoName);
  var customPromise = fetchRepoCustomJS(repoName);
  var repoUrl = '';

  try {
    const repo = await getRepoInfoData(repoName);
    currentBranch = repo.default_branch || 'main';
    document.title = repoName + ' - ' + UI.siteName;

    applyRepoConfigJS(await cfgPromise);
    loadHighlightTheme();

    repoUrl = repo.html_url || 'https://github.com/' + USER + '/' + repoName;
    const cloneUrl = repo.clone_url || repoUrl + '.git';

    // The README only needs the branch; fetch it while HTML/CSS finish loading.
    var contentPromise = fetchContent(repoName, fileName);

    // Load custom HTML first, then re-query elements
    var customHTML = await htmlPromise;
    if (customHTML) {
      document.getElementById('container').innerHTML = customHTML;
    }

    titleEl = document.getElementById('repo-title');
    actionsEl = document.getElementById('repo-actions');
    contentEl = document.getElementById('markdown-content');
    releaseSection = document.getElementById('releases');
    releaseList = document.getElementById('release-list');
    header = document.getElementById('repo-header');
    fpEl = document.getElementById('repo-filepath');
    if (releaseList && !releaseList.querySelector('.release-item') && releaseTmplHTML) {
      releaseList.innerHTML = releaseTmplHTML;
    }

    if (titleEl) titleEl.innerHTML = anchor('./?' + encodeURIComponent(repoName), 'repo-title-link', escapeHtml(repoName));

    if (actionsEl) {
      var ghLink = actionsEl.querySelector('#view-github');
      if (ghLink) ghLink.href = repoUrl;
      var zipLink = actionsEl.querySelector('#download-zip');
      if (zipLink) zipLink.href = repoUrl + '/archive/refs/heads/' + currentBranch + '.zip';
      var cloneBtn = actionsEl.querySelector('#clone-url');
      if (cloneBtn) {
        // Capture the label so a custom per-repo button text is restored,
        // instead of hardcoding the default from the standard template.
        var cloneLabel = cloneBtn.textContent;
        cloneBtn.onclick = async () => {
          try {
            await navigator.clipboard.writeText(cloneUrl);
            cloneBtn.textContent = UI.copiedClone;
            setTimeout(() => { cloneBtn.textContent = cloneLabel; }, 2000);
          } catch (_) {
            cloneBtn.textContent = UI.errorClone;
            setTimeout(() => { cloneBtn.textContent = cloneLabel; }, 2000);
          }
        };
      }
    }

    if (header && repo.description) {
      var existingDesc = header.querySelector('.repo-desc');
      if (existingDesc) existingDesc.remove();
      var d = document.createElement('p');
      d.className = 'repo-desc';
      d.textContent = repo.description;
      header.appendChild(d);
    }

    // content rendering
    var displayFile = fileName || '';
    if (contentEl) {
      var content = await contentPromise;
      if (content) {
        renderContent(contentEl, content.content, content.file, repoName, currentBranch, content.imageUrl);
        showFilepath(fpEl, content.file);
        displayFile = content.file;
      } else {
        renderContentNotFound(contentEl, fileName, repoUrl);
      }
    }

    await cssPromise;
    show('repo-view');

    // Custom JS runs after the DOM is rendered, but no longer blocks the view
    // if its request is slow.
    customPromise.then(function(code) {
      runRepoCustomJS(code, repoName, repoUrl);
    }).catch(function() {});

    setupLazyReleases(repoName, repoUrl, currentFile, releaseSection, releaseList);
    setupFileTree(repoName, currentBranch, displayFile, contentEl, !!fileName).catch(function() {});
  } catch (e) {
    if (e.message === 'RATE_LIMITED') showError(UI.errorRateLimited);
    else if (e.message === 'NOT_FOUND') showError(UI.errorRepoNotFound(repoName));
    else showError(UI.errorLoading(repoName, e.message));
  }
}

// entry point

async function loadContent() {
  const params = getParams();
  if (params.repo) {
    await loadRepoView(params.repo, params.file);
  } else {
    await loadRepoList();
  }
}

loadContent();
window.addEventListener('popstate', loadContent);

// Marker used by the HTML bootstrap fallback: if repo-tree.min.js is missing
// (local or remote), the page shows a 503 Service Unavailable screen instead
// of staying stuck on loading.
if (typeof window !== 'undefined') window.__repoTreeLoaded = true;