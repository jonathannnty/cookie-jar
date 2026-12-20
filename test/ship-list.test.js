import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { listShipped } from '../scripts/ship-list.mjs';
import { ROOT } from './helpers/load.js';

const shipped = listShipped(ROOT);

test('listShipped includes the runtime files', () => {
  for (const file of [
    'manifest.json', 'background.js', 'content.js',
    'worker/state.js', 'worker/tabs.js',
    'utils/store.js', 'utils/engine-state.js',
    'vendor/autoconsent/content.bundle.js', 'vendor/tldts/tldts.bundle.js',
    'utils/site.js',
  ]) {
    assert.ok(shipped.includes(file), file);
  }
  assert.ok(shipped.some((p) => /^icons\/[^/]+\.png$/.test(p)), 'at least one icons/*.png');
});

test('listShipped ships nothing from test/, docs/, node_modules/ or scripts/', () => {
  assert.deepEqual(shipped.filter((p) => /^(test|docs|node_modules|scripts)\//.test(p)), []);
});

test('listShipped paths are posix, repo-relative and unique', () => {
  for (const p of shipped) {
    assert.ok(!p.includes('\\'), `backslash in ${p}`);
    assert.ok(!path.isAbsolute(p) && !/^[A-Za-z]:/.test(p), `absolute path ${p}`);
    assert.ok(!p.split('/').some((part) => part === '..' || part === '.' || part === ''), `not normalised: ${p}`);
    assert.ok(fs.statSync(path.join(ROOT, p)).isFile(), `not a repo file: ${p}`);
  }
  assert.equal(new Set(shipped).size, shipped.length);
});

test('listShipped defaults to the repo root', () => {
  assert.deepEqual(listShipped(), shipped);
});
