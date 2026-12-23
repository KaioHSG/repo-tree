// The pages show a 503 error screen if repo-tree.min.js fails to load from
// either local or remote sources. The inline fallback checks a marker set by
// the bundle after it executes.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from '../test-support/sandbox.mjs';

for (const rel of ['template/index.html', 'pages/index.html']) {
  test('503 fallback present in ' + rel, () => {
    const html = readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(html.includes('repoTreeShow503'));
    assert.ok(html.includes('window.__repoTreeLoaded'));
    assert.ok(html.includes('repo-tree-503'));
    assert.ok(html.includes('Service Unavailable'));
  });
}

test('template loading state hides inactive views without page CSS', () => {
  const html = readFileSync(path.join(ROOT, 'template/index.html'), 'utf8');
  assert.ok(html.includes('.hidden { display: none !important; }'));
});

test('demo 503 fallback uses the themed error card', () => {
  const html = readFileSync(path.join(ROOT, 'pages/index.html'), 'utf8');
  const css = readFileSync(path.join(ROOT, 'pages/style.css'), 'utf8');
  assert.ok(html.includes('fallback-card'));
  assert.ok(html.includes('fallback-retry'));
  assert.ok(css.includes('#repo-tree-503'));
});

test('bundle sets the loaded marker used by the 503 fallback', () => {
  const bundle = readFileSync(path.join(ROOT, 'repo-tree.min.js'), 'utf8');
  assert.ok(bundle.includes('__repoTreeLoaded'));
});
