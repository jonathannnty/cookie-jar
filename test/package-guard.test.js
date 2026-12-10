// The packaging guard (story M6, unit `package-guard`): the uploaded zip holds every file the
// extension loads, and (finding M9) no web page can load or probe the extension's files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { listShipped } from '../scripts/ship-list.mjs';
import { checkPackage } from '../scripts/package-guard.mjs';
import { ROOT } from './helpers/load.js';

const shipped = listShipped(ROOT);
const readRoot = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
// What the guard says is missing when `file` is left out of the list.
const without = (file) => checkPackage(shipped.filter((p) => p !== file), ROOT).missing;

test('the packaged tree passes the guard', async () => {
  assert.deepEqual(checkPackage(shipped, ROOT), { missing: [] });
});

test('removing any one file named in the manifest, an importScripts call or a page makes the guard fail', async () => {
  const manifest = JSON.parse(readRoot('manifest.json'));
  const named = new Set([
    manifest.background.service_worker,
    ...manifest.content_scripts.flatMap((s) => s.js),
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
    manifest.action.default_popup,
    manifest.options_page,
  ]);
  const imported = [...readRoot('background.js').matchAll(/importScripts\('\.\/([^']+)'\)/g)].map((m) => m[1]);
  assert.ok(imported.length > 30, 'background.js loads its modules with importScripts');
  const referenced = [
    'utils/settings-file.js', 'utils/settings-file-ui.js', // Options and the full page load both
    'popup/ask.js', 'popup/popup.css', 'styles/fonts.css', 'styles/common.css', 'fullpage/fullpage.js',
    'styles/fonts/inter-latin-wght-normal.woff2', 'figma/svg/CookieJar.png', // CSS url(), one @import away
  ];
  for (const file of new Set([...named, ...imported, ...referenced])) {
    assert.ok(shipped.includes(file), `${file} is shipped`);
    const missing = without(file);
    assert.ok(missing.some((line) => line.includes(file)), `leaving out ${file} is reported (got ${JSON.stringify(missing)})`);
  }
});

test('a listed file that is not under root is reported too', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cj-guard-'));
  try {
    for (const file of shipped) {
      if (file === 'utils/prefs.js') continue;
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.copyFileSync(path.join(ROOT, file), path.join(dir, file));
    }
    const { missing } = checkPackage(shipped, dir);
    assert.equal(missing.length > 0 && missing.every((line) => line.includes('utils/prefs.js')), true, JSON.stringify(missing));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('remote, data, mail, tel and fragment references name no file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cj-guard-'));
  try {
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{}');
    fs.writeFileSync(path.join(dir, 'background.js'), '');
    fs.writeFileSync(path.join(dir, 'p.html'), [
      '<a href="https://x.test/a">x</a><a href="mailto:a@b.c">m</a><a href="tel:1">t</a><a href="#top">h</a>',
      '<img src="data:image/png;base64,AA==">',
      '<style>.a{background:url("data:image/svg+xml,x")} .b{filter:url(#hd)}</style>',
      '<script src="gone.js?v=1#x"></script>',
    ].join('\n'));
    const { missing } = checkPackage(['manifest.json', 'background.js', 'p.html'], dir);
    assert.deepEqual(missing, ['p.html  ->  gone.js?v=1#x  (resolves to gone.js)']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('finding M9: manifest.json has no web_accessible_resources', () => {
  assert.equal('web_accessible_resources' in JSON.parse(readRoot('manifest.json')), false);
});
