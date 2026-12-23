// file tree helpers

function normalizeTreePayload(data, fromSnapshot) {
  if (!data || typeof data !== 'object') return null;
  var list = Array.isArray(data.entries) ? data.entries : (Array.isArray(data.tree) ? data.tree : []);
  var entries = [];
  for (var i = 0; i < list.length; i++) {
    var item = list[i];
    if (!item || typeof item !== 'object') continue;
    var p = String(item.path || '').replace(/^\/+|\/+$/g, '');
    if (!p) continue;
    var type = item.type === 'tree' ? 'tree' : 'blob';
    var entry = { path: p, type: type };
    if (type === 'blob' && typeof item.size === 'number') entry.size = item.size;
    entries.push(entry);
  }
  return {
    entries: entries,
    truncated: !!data.truncated,
    sha: data.sha || '',
    fromSnapshot: !!fromSnapshot
  };
}

function buildFileTree(entries) {
  var root = { name: '', path: '', type: 'tree', children: [] };
  var nodes = Object.create(null);
  nodes[''] = root;

  function promoteToDir(node) {
    if (node.type !== 'tree') {
      node.type = 'tree';
      node.children = [];
      delete node.size;
    }
    return node;
  }

  function ensureDir(dirPath) {
    if (!dirPath) return root;
    if (nodes[dirPath]) return promoteToDir(nodes[dirPath]);
    var parts = dirPath.split('/');
    var current = '';
    var parent = root;
    for (var i = 0; i < parts.length; i++) {
      var part = parts[i];
      if (!part) continue;
      current = current ? current + '/' + part : part;
      if (!nodes[current]) {
        var dir = { name: part, path: current, type: 'tree', children: [] };
        nodes[current] = dir;
        parent.children.push(dir);
      } else {
        promoteToDir(nodes[current]);
      }
      parent = nodes[current];
    }
    return parent;
  }

  var list = Array.isArray(entries) ? entries : [];
  for (var j = 0; j < list.length; j++) {
    var entry = list[j];
    if (!entry || typeof entry !== 'object') continue;
    var p = String(entry.path || '').replace(/^\/+|\/+$/g, '');
    if (!p) continue;
    var isDir = entry.type === 'tree' || entry.type === 'dir' || entry.type === 'folder';
    if (isDir) {
      ensureDir(p);
      continue;
    }
    if (nodes[p]) continue;
    var slash = p.lastIndexOf('/');
    var parentPath = slash === -1 ? '' : p.substring(0, slash);
    var name = slash === -1 ? p : p.substring(slash + 1);
    if (!name) continue;
    var parent = ensureDir(parentPath);
    var file = { name: name, path: p, type: 'blob', size: typeof entry.size === 'number' ? entry.size : 0 };
    nodes[p] = file;
    parent.children.push(file);
  }

  function sortChildren(node) {
    node.children.sort(function(a, b) {
      if (a.type !== b.type) return a.type === 'tree' ? -1 : 1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
    for (var i = 0; i < node.children.length; i++) {
      if (node.children[i].type === 'tree') sortChildren(node.children[i]);
    }
  }
  sortChildren(root);
  return root;
}
