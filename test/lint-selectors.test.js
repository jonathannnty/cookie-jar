// Cookie Jar acts only on consent platforms the engine recognises. No shipped
// file may guess at banners with a generic substring selector on class or id;
// the vendored engine's own rules are its business.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { listShipped } from '../scripts/ship-list.mjs';
import { ROOT } from './helpers/load.js';

const GENERIC = ['[class*=', '[id*='];

test('no shipped file outside vendor/autoconsent/ contains [class*= or [id*=', () => {
  const checked = listShipped().filter((file) => !file.startsWith('vendor/autoconsent/'));
  assert.ok(checked.includes('content.js') && checked.includes('background.js'), 'the runtime scripts are checked');
  const hits = [];
  for (const file of checked) {
    const text = fs.readFileSync(path.join(ROOT, file), 'latin1');
    for (const needle of GENERIC) {
      const count = text.split(needle).length - 1;
      if (count) hits.push(`${file}: ${count} x ${needle}`);
    }
  }
  assert.deepEqual(hits, []);
});
