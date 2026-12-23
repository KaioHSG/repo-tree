import test from 'node:test';
import assert from 'node:assert/strict';
import { createSandbox } from '../test-support/sandbox.mjs';

const sb = createSandbox();
const plain = value => JSON.parse(JSON.stringify(value));

test('normalizeTreePayload: converts GitHub API tree entries and strips slashes', () => {
  const out = sb.normalizeTreePayload({
    sha: 'abc123',
    truncated: true,
    tree: [
      { path: '/src/', type: 'tree' },
      { path: 'src/a.js', type: 'blob', size: 12 },
      { path: 'submodule', type: 'commit' },
      null,
      { path: '' },
    ],
  }, false);
  assert.deepEqual(plain(out), {
    entries: [
      { path: 'src', type: 'tree' },
      { path: 'src/a.js', type: 'blob', size: 12 },
      { path: 'submodule', type: 'blob' },
    ],
    truncated: true,
    sha: 'abc123',
    fromSnapshot: false,
  });
});

test('normalizeTreePayload: accepts compact snapshot payload', () => {
  const out = sb.normalizeTreePayload({
    entries: [{ path: 'README.md', type: 'blob', size: 0 }],
    truncated: false,
    sha: 'def',
  }, true);
  assert.equal(out.fromSnapshot, true);
  assert.equal(out.truncated, false);
  assert.equal(out.entries.length, 1);
  assert.equal(out.entries[0].size, 0);
});

test('normalizeTreePayload: invalid input returns null', () => {
  assert.equal(sb.normalizeTreePayload(null, false), null);
  assert.equal(sb.normalizeTreePayload('nope', false), null);
});

test('buildFileTree: creates nested folders first, then sorts alphabetically', () => {
  const root = plain(sb.buildFileTree([
    { path: 'README.md', type: 'blob', size: 5 },
    { path: 'src/b.js', type: 'blob', size: 2 },
    { path: 'src/a.js', type: 'blob', size: 1 },
    { path: 'src', type: 'tree' },
    { path: 'docs/guide.md', type: 'blob', size: 3 },
    { path: 'src/b.js', type: 'blob', size: 2 },
    { path: '' },
    null,
  ]));
  assert.deepEqual(root.children.map(n => n.name), ['docs', 'src', 'README.md']);
  assert.deepEqual(root.children[0].children.map(n => n.path), ['docs/guide.md']);
  assert.deepEqual(root.children[1].children.map(n => n.name), ['a.js', 'b.js']);
  assert.equal(root.children[1].children[0].size, 1);
});

test('buildFileTree: folder names sort before files and case-insensitively', () => {
  const root = plain(sb.buildFileTree([
    { path: 'b.txt', type: 'blob' },
    { path: 'A.txt', type: 'blob' },
    { path: 'zeta/one.txt', type: 'blob' },
    { path: 'Alpha/two.txt', type: 'blob' },
  ]));
  assert.deepEqual(root.children.map(n => n.name), ['Alpha', 'zeta', 'A.txt', 'b.txt']);
});

test('buildFileTree: conflicting file path promoted to folder to hold children', () => {
  const root = plain(sb.buildFileTree([
    { path: 'a', type: 'blob', size: 1 },
    { path: 'a/b.txt', type: 'blob', size: 2 },
  ]));
  assert.equal(root.children.length, 1);
  assert.equal(root.children[0].type, 'tree');
  assert.deepEqual(root.children[0].children.map(n => n.path), ['a/b.txt']);
});

test('buildFileTree: duplicate path does not create duplicate nodes', () => {
  const root = plain(sb.buildFileTree([
    { path: 'x', type: 'tree' },
    { path: 'x', type: 'blob', size: 9 },
  ]));
  assert.equal(root.children.length, 1);
  assert.equal(root.children[0].type, 'tree');
  assert.equal(root.children[0].children.length, 0);
});
