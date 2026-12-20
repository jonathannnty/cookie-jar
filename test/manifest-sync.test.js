import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { excludeMatches, main, renderModule, syncManifest } from '../scripts/gen-auth-hosts.mjs';
import { ROOT } from './helpers/load.js';

const LIST_FILE = 'data/auth-hosts.generated.json';
const MODULE_FILE = 'utils/auth-hosts.generated.js';
const MANIFEST_FILE = 'manifest.json';
const lf = (text) => text.replace(/\r\n/g, '\n');
const crlf = (text) => lf(text).replace(/\n/g, '\r\n');
const read = (file, root = ROOT) => fs.readFileSync(path.join(root, file), 'utf8');
const LIST = JSON.parse(read(LIST_FILE));
const quiet = { log() {} };
const plain = (value) => JSON.parse(JSON.stringify(value)); // outer-realm copy for deepEqual

// A temporary root holding a copy of the checkout's list and manifest: --render and --check
// run there, so no test rewrites the committed module or manifest.
function tmpRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-sync-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const file of [LIST_FILE, MANIFEST_FILE]) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, file), path.join(root, file));
  }
  return root;
}
const edit = (root, file, change) => fs.writeFileSync(path.join(root, file), change(read(file, root)));

// Checks that syncManifest changes a manifest, given as [outside, array, outside, array, outside],
// only inside its two arrays (which hold no "]"), and that both arrays then hold `patterns`.
function assertOnlyArraysChange(pieces, patterns) {
  const synced = syncManifest(pieces.join(''), patterns);
  const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const outside = pieces.filter((_, i) => i % 2 === 0).map(escape);
  const match = new RegExp(`^${outside.join('(\\[[^\\]]*\\])')}$`).exec(synced);
  assert.ok(match, 'every byte outside the two arrays is as it was');
  assert.deepEqual(match.slice(1).map((array) => JSON.parse(array)), [patterns, patterns]);
  return synced;
}

test("both content scripts' exclude_matches equal excludeMatches(data/auth-hosts.generated.json)", () => {
  const scripts = JSON.parse(read(MANIFEST_FILE)).content_scripts;
  assert.equal(scripts.length, 2);
  for (const script of scripts) assert.deepEqual(script.exclude_matches, excludeMatches(LIST));
  // 1.1.2's 27, then every generated host and suffix; no path rule (PC3).
  const patterns = excludeMatches(LIST);
  assert.equal(patterns.length, 27 + LIST.hosts.length + LIST.suffixes.length);
  assert.ok(patterns.includes('https://accounts.google.com/*') && patterns.includes('*://*.okta.com/*'));
  assert.ok(patterns.includes('https://secure.login.gov/*') && patterns.includes('*://*.b2clogin.com/*'));
  assert.deepEqual(patterns.filter((pattern) => /facebook\.com|github\.com|web\.app|firebaseapp\.com/.test(pattern)), []);
});

test('utils/auth-hosts.generated.js equals renderModule(data/auth-hosts.generated.json)', () => {
  assert.equal(lf(read(MODULE_FILE)), renderModule(LIST));
});

test('--check exits 1 when the manifest or the module is stale, and 0 when both are in step', async (t) => {
  const root = tmpRoot(t);
  const printed = [];
  const check = async () => {
    printed.length = 0;
    return main(['--check'], { root, log: (text) => printed.push(text) });
  };
  const render = () => main(['--render'], { root, ...quiet });

  // No module yet.
  assert.equal(await check(), 1);
  assert.match(printed.join('\n'), /utils\/auth-hosts\.generated\.js/);
  assert.equal(await render(), 0);
  assert.equal(await check(), 0);

  // A manifest that lost an exclusion.
  edit(root, MANIFEST_FILE, (text) => text.replace(/\s*"https:\/\/accounts\.google\.com\/\*",/g, ''));
  assert.equal(await check(), 1);
  assert.match(printed.join('\n'), /manifest\.json/);
  assert.doesNotMatch(printed.join('\n'), /utils\/auth-hosts\.generated\.js/);
  assert.equal(await render(), 0);
  assert.equal(await check(), 0);

  // A module that names another host.
  edit(root, MODULE_FILE, (text) => text.replace('"secure.login.gov"', '"secure.login.gov.evil.test"'));
  assert.equal(await check(), 1);
  assert.match(printed.join('\n'), /utils\/auth-hosts\.generated\.js/);
  assert.doesNotMatch(printed.join('\n'), /manifest\.json/);
  assert.equal(await render(), 0);
  assert.equal(await check(), 0);

  // A list with one more host: both are stale until --render.
  const list = JSON.parse(read(LIST_FILE, root));
  list.hosts.push({ host: 'login.new-idp.test', providers: ['new'] });
  fs.writeFileSync(path.join(root, LIST_FILE), JSON.stringify(list, null, 2));
  assert.equal(await check(), 1);
  assert.match(printed.join('\n'), /utils\/auth-hosts\.generated\.js/);
  assert.match(printed.join('\n'), /manifest\.json/);
  assert.equal(await render(), 0);
  assert.equal(await check(), 0);
  for (const script of JSON.parse(read(MANIFEST_FILE, root)).content_scripts) {
    assert.ok(script.exclude_matches.includes('https://login.new-idp.test/*'));
  }

  // Both stand alone.
  await assert.rejects(main(['--check', '--write'], quiet), /--check takes no other option/);
  await assert.rejects(main(['--render', '--offline', root], quiet), /--render takes no other option/);
});

test('a generated file stored with CRLF line endings passes --check', async (t) => {
  const root = tmpRoot(t);
  assert.equal(await main(['--render'], { root, ...quiet }), 0);
  for (const file of [LIST_FILE, MODULE_FILE, MANIFEST_FILE]) edit(root, file, crlf);
  assert.ok(read(MODULE_FILE, root).includes('\r\n'));
  assert.equal(await main(['--check'], { root, ...quiet }), 0);
});

test('a manifest with CRLF line endings keeps them after a sync', async (t) => {
  const patterns = excludeMatches(LIST);
  const everyLineCrlf = (text) => text.split('\n').length === text.split('\r\n').length;
  const synced = syncManifest(crlf(read(MANIFEST_FILE)), patterns);
  assert.ok(everyLineCrlf(synced));
  assert.equal(lf(synced), syncManifest(lf(read(MANIFEST_FILE)), patterns));
  assert.ok(!syncManifest(lf(read(MANIFEST_FILE)), patterns).includes('\r'), 'an LF manifest stays LF');

  // --render writes it back with its own line endings, and the module with LF.
  const root = tmpRoot(t);
  edit(root, MANIFEST_FILE, (text) => crlf(text).replace(/"https:\/\/accounts\.google\.com\/\*",/g, ''));
  assert.equal(await main(['--render'], { root, ...quiet }), 0);
  assert.ok(everyLineCrlf(read(MANIFEST_FILE, root)));
  assert.equal(lf(read(MANIFEST_FILE, root)), syncManifest(lf(read(MANIFEST_FILE)), patterns));
  assert.ok(!read(MODULE_FILE, root).includes('\r'));
});

test('syncManifest leaves every byte outside the two exclude_matches arrays as it was', () => {
  const patterns = ['https://login.example.test/*', '*://*.idp.example.test/*'];
  for (const manifest of [read(MANIFEST_FILE), lf(read(MANIFEST_FILE)), crlf(read(MANIFEST_FILE))]) {
    const pieces = manifest.split(/(?<="exclude_matches"\s*:\s*)(\[[^\]]*\])/);
    assert.equal(pieces.length, 5);
    const synced = assertOnlyArraysChange(pieces, patterns);
    assert.ok(synced.includes('"16":  "icons/icon16.png"'));
    // In the manifest's own layout: one pattern a line, under the key's indentation.
    assert.ok(lf(synced).includes('      "exclude_matches": [\n        "https://login.example.test/*",\n        "*://*.idp.example.test/*"\n      ],'));
  }

  // Laid out otherwise: a string that names exclude_matches and brackets, a tab, an empty
  // array, and a key named exclude_matches outside content_scripts, which is not touched.
  const tricky = [
    '{"description": "not \\"exclude_matches\\": [here]",\n "content_scripts": [\n  {"js": ["a.js"], "exclude_matches": ',
    '["https://old.test/*"]',
    ',   "matches": ["<all_urls>"]},\n  {\n\t"exclude_matches" :',
    '[ ]',
    ',\n\t"matches": ["https://*/*"]}\n ],\n "web_accessible_resources": [{"exclude_matches": ["x"], "resources": []}]\n}',
  ];
  const synced = assertOnlyArraysChange(tricky, patterns);
  assert.deepEqual(JSON.parse(synced).web_accessible_resources, [{ exclude_matches: ['x'], resources: [] }]);
  assert.equal(syncManifest(synced, patterns), synced, 'a second sync changes nothing');

  // Every content script must already have the array: one without it is refused.
  assert.throws(() => syncManifest('{"content_scripts": [{"js": ["a.js"]}]}', patterns), /exclude_matches/);
});

test('renderModule writes the data only as JSON.stringify output', () => {
  const empty = { format: 1, carried: { hosts: [], suffixes: [] }, hosts: [], suffixes: [], pathRules: [] };
  const emptyData = { carried: { hosts: [], suffixes: [] }, hosts: [], suffixes: [], pathRules: [] };
  const [head, tail, ...more] = renderModule(empty).split(JSON.stringify(emptyData, null, 2));
  assert.equal(more.length, 0);

  // Strings that would be code anywhere but inside JSON.
  const hostile = {
    format: 1,
    carried: { hosts: ["it's.test"], suffixes: ['*/ globalThis.pwned = 1; /*'] },
    hosts: [{ host: '</script>"); globalThis.pwned = 1; ("', providers: ['p'] }],
    suffixes: [{ suffix: '`${globalThis.pwned = 1}`', providers: ['p'] }],
    pathRules: [
      { host: 'h.test', prefixes: ['/a\\"b', '/ '], regex: '^/x\\d"); globalThis.pwned = 1; ("', providers: ['p'] },
      { suffix: 's.test', prefixes: ['/__/auth/'], providers: ['p'] },
    ],
  };
  const data = {
    carried: { hosts: ["it's.test"], suffixes: ['*/ globalThis.pwned = 1; /*'] },
    hosts: ['</script>"); globalThis.pwned = 1; ("'],
    suffixes: ['`${globalThis.pwned = 1}`'],
    pathRules: [
      { host: 'h.test', prefixes: ['/a\\"b', '/ '], regex: '^/x\\d"); globalThis.pwned = 1; ("' },
      { suffix: 's.test', prefixes: ['/__/auth/'] },
    ],
  };
  const text = renderModule(hostile);
  assert.equal(text, head + JSON.stringify(data, null, 2) + tail);
  assert.ok(!text.includes('providers'));

  // It runs as data: the same values, frozen all the way down, and nothing else happens.
  const ctx = vm.createContext({});
  vm.runInContext(text, ctx);
  const hosts = vm.runInContext('CookieJarAuthHosts', ctx);
  assert.deepEqual(plain(hosts), data);
  assert.equal(vm.runInContext('typeof pwned', ctx), 'undefined');
  for (const part of [hosts, hosts.carried, hosts.carried.hosts, hosts.hosts, hosts.suffixes, hosts.pathRules,
    hosts.pathRules[0], hosts.pathRules[0].prefixes]) {
    assert.ok(Object.isFrozen(part));
  }
});

test('background.js imports utils/auth-hosts.generated.js just before utils/signin-list.js', () => {
  const imports = [...read('background.js').matchAll(/importScripts\(\s*'\.\/([^']+)'\s*\)/g)].map((m) => m[1]);
  const at = imports.indexOf('utils/signin-list.js');
  assert.ok(at > 0);
  assert.equal(imports[at - 1], 'utils/auth-hosts.generated.js');
  assert.equal(imports.filter((file) => file === 'utils/auth-hosts.generated.js').length, 1);
});

test('excludeMatches: carried hosts, carried suffixes, generated hosts, generated suffixes, each sorted by name, no path rule; a name that is not a hostname throws, and --render then writes nothing', async (t) => {
  const list = {
    format: 1,
    carried: { hosts: ['b.carried.test', 'a.carried.test'], suffixes: ['d-idp.test', 'c-idp.test'] },
    hosts: [{ host: 'f.new.test', providers: ['p'] }, { host: 'e.new.test', providers: ['p'] }],
    suffixes: [{ suffix: 'h-idp.test', providers: ['p'] }, { suffix: 'g-idp.test', providers: ['p'] }],
    pathRules: [
      { host: 'www.product.test', prefixes: ['/login'], providers: ['p'] },
      { suffix: 'apps.test', prefixes: ['/__/auth/'], providers: ['p'] },
    ],
  };
  assert.deepEqual(excludeMatches(list), [
    'https://a.carried.test/*', 'https://b.carried.test/*',
    '*://*.c-idp.test/*', '*://*.d-idp.test/*',
    'https://e.new.test/*', 'https://f.new.test/*',
    '*://*.g-idp.test/*', '*://*.h-idp.test/*',
  ]);

  // A hand-edited list cannot write a pattern Chrome refuses when it loads the extension.
  for (const bad of ['evil.test/*', 'Upper.test', '*.wild.test', 'a b.test', '.lead.test', '']) {
    assert.throws(() => excludeMatches({ ...list, hosts: [{ host: bad, providers: ['p'] }] }), /not a hostname/, bad);
    assert.throws(() => excludeMatches({ ...list, suffixes: [{ suffix: bad, providers: ['p'] }] }), /not a hostname/, bad);
    assert.throws(() => excludeMatches({ ...list, carried: { hosts: [bad], suffixes: [] } }), /not a hostname/, bad);
  }
  const root = tmpRoot(t);
  const manifestBefore = read(MANIFEST_FILE, root);
  edit(root, LIST_FILE, (text) => text.replace('"secure.login.gov"', '"secure.login.gov/*"'));
  await assert.rejects(main(['--render'], { root, ...quiet }), /not a hostname/);
  assert.equal(read(MANIFEST_FILE, root), manifestBefore);
  assert.equal(fs.existsSync(path.join(root, MODULE_FILE)), false);
});
