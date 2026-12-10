// Story H11 (unit `import`): a settings file is read through the normalisers typed input goes
// through (CookieJarSettingsFile.read, utils/settings-file.js). Malformed and hostile files are
// rejected or normalised, a version 1 file's paused hostnames become sites (H9), rules are
// keyed by site (G8), and the floor holds for imported patterns (B11). preview lists every
// change an import would make, and patternMatches the stored cookies a pattern would delete,
// never a value. The export carries the settings in force: sync's, else an older install's
// local copy (task 23 item 2). test/e2e/import.spec.js drives the pages.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadScripts, ROOT } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';

const SCRIPTS = [
  'vendor/tldts/tldts.bundle.js', 'utils/site.js', 'utils/prefs.js',
  'utils/cookie-classifier.js', 'utils/cookie-rules.js', 'utils/settings-file.js',
];
const loaded = loadScripts(SCRIPTS, {}, ['CookieJarSettingsFile', 'CookieJarRules', 'CookieClassifier', 'CookiePrefs', 'CookieJarSite']);
const { CookieClassifier, CookiePrefs, CookieJarSite } = loaded;
const F = loaded.CookieJarSettingsFile;
const R = loaded.CookieJarRules;

// Objects built inside the vm context have another realm's prototypes; compare as plain data.
const plain = (value) => JSON.parse(JSON.stringify(value));
const fixture = (name) => fs.readFileSync(path.join(ROOT, 'test/fixtures/import', name), 'utf8');

const NOW = Date.UTC(2026, 11, 9);
const FAR = NOW / 1000 + 400 * 86400;
const defaults = CookiePrefs.mergePrefs(null);
const simpleStrict = CookiePrefs.mergePrefs({ mode: 'simple', simple: { optional: false, functional: false } });
const advancedAllOff = CookiePrefs.mergePrefs({ mode: 'advanced', categories: { tracking: false, advertising: false, analytics: false, functional: false } });

// The rule's decision for a stored cookie, classified by its own host as the worker classifies
// it (CJCookies.judge).
function reason(name, domain, prefs, rules) {
  const host = domain.replace(/^\./, '');
  const classification = CookieClassifier.classifyCookie({ name, domain, expirationDate: FAR }, host);
  return R.deleteReason(classification, prefs, rules, { name, domain, site: CookieJarSite.siteOf(host), expirationDate: FAR, now: NOW });
}

// Every object and array in value, value included.
function objectsIn(value, found = []) {
  if (value && typeof value === 'object') {
    found.push(value);
    for (const child of Object.values(value)) objectsIn(child, found);
  }
  return found;
}

test('malformed and hostile files are rejected or normalised', () => {
  // Rejected, with a note saying why: not JSON, not an object, no settings part, or a part
  // that is not the shape Cookie Jar writes.
  const MALFORMED = [
    '{not json', '', 'null', '[]', '"text"', '42', '{}',
    { name: 'some-app', version: '1.0.0' },
    { preferences: 'junk' },
    { preferences: { mode: 'advanced' }, customRules: 'junk' },
    { preferences: { mode: 'advanced', simple: 'abc' } },
    { customRules: { domains: 'example.com', maxAgeDays: null, blockedPatterns: [] } },
    { customRules: { domains: [], maxAgeDays: null } },
    { customRules: { domains: [], maxAgeDays: null, blockedPatterns: [], floorOverrides: 'SID' } },
    { preferences: { mode: 'advanced' }, pausedSites: 'malformed.example' },
    { pausedDomains: { 0: 'malformed.example' } },
  ];
  for (const file of MALFORMED) {
    const text = typeof file === 'string' ? file : JSON.stringify(file);
    const result = F.read(text);
    assert.equal(result.ok, false, text);
    assert.equal(result.settings, null, text);
    assert.ok(result.errors.length > 0 && result.errors.every((e) => typeof e === 'string' && e.length > 0), text);
  }
  assert.equal(F.read(undefined).ok, false, 'no text');

  // Normalised: hostile.json is well formed, and holds a value of each kind typed input
  // refuses, markup, and __proto__ and constructor keys at every level.
  const { ok, settings, errors } = F.read(fixture('hostile.json'));
  assert.equal(ok, true);
  // Preferences: only what Options can set, each of the type it writes; the floor categories
  // stay kept, and anything else is left out.
  assert.deepEqual(plain(settings.preferences), plain(CookiePrefs.mergePrefs({
    categories: { tracking: false, analytics: true }, simple: { optional: true }, autoConsent: { enabled: false },
  })));
  // Rules: keyed by site, with only the chips Cookie Jar offers (G8); the patterns a person can
  // type; an age rule only as a whole number of days from 1; and a confirmed exact name only
  // with its exact pattern, wildcards never.
  assert.deepEqual(plain(settings.customRules), {
    domains: [{ domain: 'hostile.example', overrides: { tracking: false } }],
    maxAgeDays: null,
    blockedPatterns: ['*session*', '*token*', '*sid*', '*_id', '<img src=x onerror=alert(1)>', 'remember_me'],
    floorOverrides: ['remember_me'],
  });
  assert.deepEqual(plain(settings.sites), ['legacy.example', 'paused.example']);
  // Each value left out is named in a note.
  for (const dropped of ['co.uk', '*.wild.example', '<img src=x onerror=alert(1)>', 'not a rule', '-5', 'ab*', '42', 'PHPSESSID', '7']) {
    assert.ok(errors.some((e) => e.includes(dropped)), `${dropped} is named: ${JSON.stringify(errors)}`);
  }

  // No __proto__ or constructor key reached a prototype or the settings read.
  for (const obj of objectsIn(settings)) {
    const proto = Object.getPrototypeOf(obj);
    assert.equal(Object.getPrototypeOf(Array.isArray(obj) ? Object.getPrototypeOf(proto) : proto), null, 'a plain object or array');
    assert.ok(!Object.keys(obj).some((key) => key === '__proto__' || key === 'constructor'), JSON.stringify(Object.keys(obj)));
    assert.equal(obj.polluted, undefined);
  }
  assert.equal(Object.getPrototypeOf(settings.preferences).polluted, undefined, 'the reading realm\'s Object.prototype');
  assert.equal({}.polluted, undefined, 'this realm\'s Object.prototype');
  const built = F.build(settings);
  for (const word of ['polluted', '__proto__', 'constructor', 'script']) assert.ok(!built.includes(word), word);
});

test('B11: a *session* pattern still leaves floor cookies kept', () => {
  const { ok, settings } = F.read(fixture('session-pattern.json'));
  assert.equal(ok, true);
  assert.deepEqual(plain(settings.customRules), { domains: [], maxAgeDays: null, blockedPatterns: ['*session*'] });
  // hostile.json's patterns too: *session*, *token*, *sid* and *_id. Its confirmed exact name
  // (remember_me) has its own exact pattern; PHPSESSID, confirmed without one, is not taken off
  // the floor.
  for (const file of ['session-pattern.json', 'hostile.json']) {
    const rules = F.read(fixture(file)).settings.customRules;
    for (const prefs of [defaults, simpleStrict, advancedAllOff]) {
      for (const [name, domain] of [['PHPSESSID', 'app.example'], ['sessionid', '.app.example'], ['XSRF-TOKEN', 'app.example'],
        ['SID', '.google.com'], ['session_id', '.app.example'], ['my_session_pref', 'app.example']]) {
        assert.equal(reason(name, domain, prefs, rules), null, `${file}: ${name} is kept`);
      }
    }
  }
  // What is not on the floor, the pattern deletes: a functional cookie Simple keeps.
  const rules = settings.customRules;
  assert.equal(reason('intercom-session-abc', '.app.example', defaults, rules), 'pattern');
  assert.equal(reason('intercom-session-abc', '.app.example', defaults, { domains: [], maxAgeDays: null, blockedPatterns: [] }), null);
});

test('G8: a rule for co.uk is rejected', () => {
  const { ok, settings, errors } = F.read(JSON.stringify({
    customRules: {
      domains: [
        { domain: 'co.uk', overrides: { tracking: false } },
        { domain: 'https://www.Bank.example/login', overrides: { analytics: true } },
        { domain: '*.example.com', overrides: { tracking: false } },
      ],
      maxAgeDays: null,
      blockedPatterns: [],
    },
    pausedSites: ['co.uk', 'www.bank.example'],
  }));
  assert.equal(ok, true);
  assert.deepEqual(plain(settings.customRules.domains), [{ domain: 'bank.example', overrides: { analytics: true } }]);
  assert.deepEqual(plain(settings.sites), ['bank.example']);
  assert.equal(errors.filter((e) => e.includes('co.uk')).length, 2, JSON.stringify(errors));
});

test("H9: a v1 file's paused hostnames become sites", () => {
  // v1.json is 1.1.2's export: paused hostnames in pausedDomains, rules keyed by hostname,
  // with the chips 1.1.2 offered.
  const { ok, settings, errors } = F.read(fixture('v1.json'));
  assert.equal(ok, true);
  assert.deepEqual(plain(settings.sites), ['google.com', 'hackerrank.com']);
  assert.deepEqual(plain(settings.customRules), {
    domains: [
      { domain: 'bank.example', overrides: { functional: true, analytics: false } },
      { domain: 'news.example', overrides: { tracking: false } },
    ],
    maxAgeDays: 30,
    blockedPatterns: ['_ga*', 'fr'],
  });
  assert.deepEqual(plain(settings.preferences), plain(CookiePrefs.mergePrefs({ mode: 'advanced', categories: { analytics: true } })));
  assert.deepEqual(plain(errors), [], 'nothing left out');
  // A file with no pauses leaves them alone (sites null); an empty list is a list.
  assert.equal(F.read(JSON.stringify({ preferences: {} })).settings.sites, null);
  assert.deepEqual(plain(F.read(JSON.stringify({ pausedSites: [], pausedDomains: [] })).settings.sites), []);
});

test('preview lists every change; merge and replace differ only in pauses', () => {
  const current = {
    preferences: CookiePrefs.mergePrefs({ mode: 'simple' }),
    customRules: {
      domains: [{ domain: 'old.example', overrides: {} }, { domain: 'same.example', overrides: { tracking: false } }],
      maxAgeDays: 30,
      blockedPatterns: ['_ga*', 'PHPSESSID', 'gone*'],
      floorOverrides: ['PHPSESSID'],
    },
    sites: ['kept.example', 'mine.example'],
  };
  const incoming = F.read(JSON.stringify({
    preferences: { mode: 'advanced', autoConsent: { enabled: false } },
    customRules: {
      domains: [{ domain: 'same.example', overrides: { tracking: true } }, { domain: 'new.example', overrides: { analytics: false } }],
      maxAgeDays: 7,
      blockedPatterns: ['_ga*', '<i>x</i>*', 'SID'],
      floorOverrides: ['SID'],
    },
    pausedSites: ['kept.example', 'new.example'],
  })).settings;

  const merge = plain(F.preview(current, incoming, 'merge'));
  assert.deepEqual(merge, [
    { area: 'floor', change: 'add', text: 'Delete SID even though Cookie Jar keeps it to protect sign-ins and settings' },
    { area: 'floor', change: 'remove', text: 'Keep PHPSESSID again to protect sign-ins and settings' },
    { area: 'preferences', change: 'change', text: 'Mode: Simple → Advanced' },
    { area: 'preferences', change: 'change', text: 'Automatically reject cookie consent banners: on → off' },
    { area: 'rules', change: 'change', text: 'Change the rule for same.example: Tracking blocked → Tracking allowed' },
    { area: 'rules', change: 'add', text: 'Add a rule for new.example: Analytics blocked' },
    { area: 'rules', change: 'remove', text: 'Remove the rule for old.example' },
    { area: 'rules', change: 'change', text: 'Delete cookies that last longer than 7 days, not 30' },
    { area: 'patterns', change: 'add', text: 'Add the pattern <i>x</i>*', pattern: '<i>x</i>*' },
    { area: 'patterns', change: 'add', text: 'Add the pattern SID', pattern: 'SID' },
    { area: 'patterns', change: 'remove', text: 'Remove the pattern PHPSESSID', pattern: 'PHPSESSID' },
    { area: 'patterns', change: 'remove', text: 'Remove the pattern gone*', pattern: 'gone*' },
    { area: 'pauses', change: 'add', text: 'Pause new.example' },
  ]);
  const replace = plain(F.preview(current, incoming, 'replace'));
  const notPauses = (entries) => entries.filter((e) => e.area !== 'pauses');
  assert.deepEqual(notPauses(replace), notPauses(merge), 'the same, but for the pauses');
  assert.deepEqual(replace.filter((e) => e.area === 'pauses'), [
    { area: 'pauses', change: 'add', text: 'Pause new.example' },
    { area: 'pauses', change: 'remove', text: 'End your pause on mine.example' },
  ]);

  // A part the file does not hold changes nothing, in either mode; the age rule's other
  // changes, and a file that changes nothing, read as they should.
  assert.deepEqual(plain(F.preview(current, { preferences: null, customRules: null, sites: null }, 'replace')), []);
  assert.deepEqual(plain(F.preview(current, { preferences: current.preferences, customRules: current.customRules, sites: current.sites }, 'replace')), []);
  const ageOnly = (from, to) => plain(F.preview({ ...current, customRules: { ...current.customRules, maxAgeDays: from } },
    { preferences: null, customRules: { ...current.customRules, maxAgeDays: to }, sites: null }, 'merge'));
  assert.deepEqual(ageOnly(null, 1), [{ area: 'rules', change: 'add', text: 'Delete cookies that last longer than 1 day' }]);
  assert.deepEqual(ageOnly(30, null), [{ area: 'rules', change: 'remove', text: 'Stop deleting cookies that last longer than 30 days' }]);
  // With nothing stored yet: no rules, no pauses, the default preferences.
  assert.deepEqual(plain(F.preview({ preferences: defaults, customRules: undefined, sites: [] }, F.read(fixture('session-pattern.json')).settings, 'replace')),
    [{ area: 'patterns', change: 'add', text: 'Add the pattern *session*', pattern: '*session*' }]);
});

test('patternMatches lists only cookies the rule would delete after the floor, with no values', () => {
  // As a page reads them, but with their values: patternMatches reads only name and domain.
  const cookies = [
    { name: 'intercom-session-abc', domain: '.app.example', value: 'VALUE-1', path: '/', expirationDate: FAR },
    { name: '_hjSession_123', domain: 'www.shop.example', value: 'VALUE-2' },
    { name: 'PHPSESSID', domain: 'app.example', value: 'VALUE-3' },
    { name: 'sessionid', domain: '.app.example', value: 'VALUE-4' },
    { name: 'my_session_pref', domain: 'app.example', value: 'VALUE-5', expirationDate: FAR },
    { name: 'lang', domain: 'app.example', value: 'VALUE-6' },
    // The same cookie in another partition: listed once.
    { name: '_hjSession_123', domain: 'www.shop.example', value: 'VALUE-7', partitionKey: { topLevelSite: 'https://top.example' } },
    // Its site's rule allows functional cookies, before any pattern (G8's order).
    { name: 'intercom-session-xyz', domain: '.allowed.example', value: 'VALUE-8' },
  ];
  const rules = { domains: [{ domain: 'allowed.example', overrides: { functional: true } }], maxAgeDays: null, blockedPatterns: [] };
  const matches = F.patternMatches('*session*', cookies, defaults, rules);
  assert.deepEqual(plain(matches), [
    { name: 'intercom-session-abc', domain: 'app.example' },
    { name: '_hjSession_123', domain: 'www.shop.example' },
  ]);
  for (const match of matches) assert.deepEqual(Object.keys(match).sort(), ['domain', 'name']);
  assert.ok(!JSON.stringify(plain(matches)).includes('VALUE'), 'no value');

  // With "Apply automatically" off nothing is deleted; a pattern that is not text matches nothing.
  assert.deepEqual(plain(F.patternMatches('*session*', cookies, CookiePrefs.mergePrefs({ autoApply: false }), rules)), []);
  assert.deepEqual(plain(F.patternMatches(42, cookies, defaults, rules)), []);
  // Only this pattern's deletions: a pattern already stored deletes its own cookies.
  assert.deepEqual(plain(F.patternMatches('lang', cookies, defaults, { ...rules, blockedPatterns: ['*session*'] })), [{ name: 'lang', domain: 'app.example' }]);
  // An exact name on the floor is kept, unless the rules confirm it (floorOverrides).
  assert.deepEqual(plain(F.patternMatches('PHPSESSID', cookies, defaults, rules)), []);
  assert.deepEqual(plain(F.patternMatches('PHPSESSID', cookies, defaults, { ...rules, floorOverrides: ['PHPSESSID'] })), [{ name: 'PHPSESSID', domain: 'app.example' }]);
  assert.deepEqual(plain(F.patternMatches('*session*', cookies, defaults, { ...rules, floorOverrides: ['*session*'] })), plain(matches), 'never a wildcard');

  // Importing the same pattern lists them the same way, with the rules the import leaves in
  // force: its file has no rule for allowed.example.
  const imported = F.read(fixture('session-pattern.json')).settings;
  assert.deepEqual(plain(F.preview({ preferences: defaults, customRules: rules, sites: [] }, imported, 'merge', cookies)), [
    { area: 'rules', change: 'remove', text: 'Remove the rule for allowed.example' },
    {
      area: 'patterns', change: 'add', text: 'Add the pattern *session*', pattern: '*session*',
      matches: [
        { name: 'intercom-session-xyz', domain: 'allowed.example' },
        { name: 'intercom-session-abc', domain: 'app.example' },
        { name: '_hjSession_123', domain: 'www.shop.example' },
      ],
    },
  ]);

  // floorKeeps: an exact name Cookie Jar keeps to protect sign-ins and settings, as a site's
  // own cookie (sign-in names, unrecognised ones) or on the keep list for a stored cookie.
  for (const name of ['PHPSESSID', 'sessionid', 'SID', 'my_cookie', 'test_cookie']) assert.equal(F.floorKeeps(name, []), true, name);
  for (const name of ['_ga', 'fr', 'lang', 'MUID', '*session*', 'PHPSESS*', '', 42]) assert.equal(F.floorKeeps(name, []), false, String(name));
  assert.equal(F.floorKeeps('MUID', [{ name: 'MUID', domain: '.bing.com' }]), false);
  assert.equal(F.floorKeeps('MUID', [{ name: 'MUID', domain: '.office.com' }]), true);
});

test('item 2: with sync empty and legacy local values, the export carries the local values', async () => {
  const LEGACY_PREFS = { mode: 'advanced', categories: { analytics: true }, autoConsent: { enabled: false } };
  const RULES = { domains: [{ domain: 'a.example', overrides: { tracking: false } }], maxAgeDays: 7, blockedPatterns: ['_ga*'] };
  const chrome = createChrome();
  Object.assign(chrome._.storage.local, { preferences: structuredClone(LEGACY_PREFS), customRules: structuredClone(RULES) });
  Object.assign(chrome._.storage.sync, { pausedSites: ['paused.example'], pausedDomains: ['www.old.example'] });
  const page = loadScripts([...SCRIPTS, 'utils/settings.js'], { chrome, structuredClone }, ['CookieJarSettings', 'CookieJarSettingsFile', 'CookiePrefs']);

  const text = page.CookieJarSettingsFile.build(await page.CookieJarSettings.forFile(), NOW);
  const file = JSON.parse(text);
  assert.deepEqual(Object.keys(file), ['version', 'exportedAt', 'preferences', 'customRules', 'pausedSites', 'pausedDomains']);
  assert.equal(file.version, 1);
  assert.equal(file.exportedAt, new Date(NOW).toISOString());
  assert.deepEqual(file.preferences, plain(page.CookiePrefs.mergePrefs(LEGACY_PREFS)), 'the local preferences, in force');
  assert.deepEqual(file.customRules, RULES, 'the local rules, in force');
  // The worker does not answer here: the synced list. 1.1.2's hostnames, for 1.1.2 to read.
  assert.deepEqual(file.pausedSites, ['paused.example']);
  assert.deepEqual(file.pausedDomains, ['www.old.example']);
  // And it reads back as it was written.
  const back = page.CookieJarSettingsFile.read(text);
  assert.equal(back.ok, true);
  assert.deepEqual(plain(back.settings), { preferences: file.preferences, customRules: RULES, sites: ['old.example', 'paused.example'] });
});
