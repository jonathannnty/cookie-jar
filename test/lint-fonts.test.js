// The store listing promises "no external API calls", so the extension pages load no
// font (or anything else) from a Google host: the fonts ship in styles/fonts/, and the
// extension pages' CSP allows no https: source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { listShipped } from '../scripts/ship-list.mjs';
import { ROOT } from './helpers/load.js';

const FORBIDDEN = [/fonts\.googleapis\.com/, /fonts\.gstatic\.com/, /@import\s+url\(\s*['"]?http/i];

test('no shipped .css, .html or manifest.json reaches a Google font host or imports over http', () => {
  const checked = listShipped().filter((file) => /\.(css|html)$/.test(file) || file === 'manifest.json');
  assert.ok(checked.some((f) => f.endsWith('.css')), 'a .css file is checked');
  assert.ok(checked.some((f) => f.endsWith('.html')), 'a .html file is checked');
  assert.ok(checked.includes('manifest.json'), 'the manifest is checked');
  const hits = [];
  for (const file of checked) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const pattern of FORBIDDEN) if (pattern.test(text)) hits.push(`${file}: ${pattern}`);
  }
  assert.deepEqual(hits, []);
});

test('the extension pages CSP is exactly the self-only policy', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  const csp = manifest.content_security_policy.extension_pages;
  assert.doesNotMatch(csp, /https?:/);
  assert.equal(csp, "script-src 'self'; object-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self';");
});

test('every font file styles/fonts.css points at ships, with the licences', () => {
  const css = fs.readFileSync(path.join(ROOT, 'styles/fonts.css'), 'utf8');
  const urls = [...css.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)].map((m) => m[1]);
  assert.equal(urls.length, 3);
  const shipped = new Set(listShipped());
  for (const url of urls) assert.ok(shipped.has(path.posix.join('styles', url)), `${url} ships`);
  assert.ok(shipped.has('styles/fonts/OFL.txt'));
  assert.equal((css.match(/font-display:\s*swap/g) || []).length, 3);
});
