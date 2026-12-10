// CookieJarSettings (utils/settings.js), the settings pages' one writer (D-26): each write
// reads the stored value again and writes its key alone, a page's writes run in call order,
// Options saves only what the person changed (finding M8) and the full page edits the rules
// stored now (finding M3). Preferences and customRules are read as the worker reads them,
// sync's else an older install's local copy (finding F2, R58). The pages call it as these
// tests do; test/e2e/settings.spec.js, test/e2e/fullpage.spec.js and test/e2e/popup.spec.js
// drive the pages themselves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';

// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => (value === undefined ? undefined : structuredClone(value));

const NO_RULES = { domains: [], maxAgeDays: null, blockedPatterns: [] };
const RULES = { domains: [{ domain: 'a.com', overrides: {} }], maxAgeDays: null, blockedPatterns: ['_ga*'] };

// A settings page: utils/prefs.js and utils/settings.js as the page loads them, with sync
// holding `sync` and local `local`.
function setup({ sync = {}, local = {} } = {}) {
  const chrome = createChrome();
  Object.assign(chrome._.storage.sync, structuredClone(sync));
  Object.assign(chrome._.storage.local, structuredClone(local));
  const loaded = loadScripts(['utils/prefs.js', 'utils/settings.js'], { chrome, structuredClone }, ['CookiePrefs', 'CookieJarSettings']);
  return {
    chrome,
    CookiePrefs: loaded.CookiePrefs,
    S: loaded.CookieJarSettings,
    stored: (key) => plain(chrome._.storage.sync[key]),
    // The items of each chrome.storage.sync.set call so far.
    sets: () => chrome._.calls.filter((c) => c.api === 'storage.sync.set').map((c) => plain(c.args[0])),
  };
}

test('write re-reads before writing: a change made elsewhere in between survives', async () => {
  const h = setup({ sync: { preferences: { mode: 'simple' }, customRules: RULES } });
  // The page calls write; before it runs, the popup (or sync) stores another change.
  const written = h.S.write('sync', 'preferences', (fresh) => ({ ...fresh, runOnLocalSites: true }));
  h.chrome._.storage.sync.preferences = { mode: 'simple', autoConsent: { enabled: false } };
  const value = plain(await written);
  // preferences are read through mergePrefs: the change gets every field, the defaults filled in.
  const expected = { ...plain(h.CookiePrefs.mergePrefs({ mode: 'simple', autoConsent: { enabled: false } })), runOnLocalSites: true };
  assert.deepEqual(h.stored('preferences'), expected, 'the change made elsewhere survives, with the page\'s own');
  assert.deepEqual(value, expected, 'write resolves with what it stored');

  // Any other key is read as stored, with no defaults: undefined when absent.
  const rules = h.S.write('sync', 'customRules', (fresh) => ({ ...fresh, maxAgeDays: 7 }));
  h.chrome._.storage.sync.customRules = { ...RULES, domains: [...RULES.domains, { domain: 'b.com', overrides: {} }] };
  await rules;
  assert.deepEqual(h.stored('customRules').domains.map((d) => d.domain), ['a.com', 'b.com']);
  assert.equal(h.stored('customRules').maxAgeDays, 7);
  let seen = 'not called';
  await h.S.write('sync', 'bannersOffSites', (fresh) => { seen = fresh; return ['c.com']; });
  assert.equal(seen, undefined);
});

test('write writes only its key, in call order; a quota failure rejects', async () => {
  const h = setup({ sync: { preferences: { mode: 'advanced' }, customRules: RULES, pausedSites: ['a.com'] } });
  const add = (pattern) => (fresh) => ({ ...fresh, blockedPatterns: [...fresh.blockedPatterns, pattern] });
  // Called together, without waiting: each runs on the result of the one before.
  await Promise.all([h.S.write('sync', 'customRules', add('one')), h.S.write('sync', 'customRules', add('two')),
    h.S.write('sync', 'customRules', add('three'))]);
  assert.deepEqual(h.stored('customRules').blockedPatterns, ['_ga*', 'one', 'two', 'three']);
  assert.deepEqual(h.sets().map((items) => Object.keys(items)), [['customRules'], ['customRules'], ['customRules']], 'only its key');
  assert.deepEqual([h.stored('preferences'), h.stored('pausedSites')], [{ mode: 'advanced' }, ['a.com']], 'the other keys as they were');

  // Over the 8,192-byte sync item quota: the write rejects and stores nothing; the page's
  // next write still runs.
  const huge = (fresh) => ({ ...fresh, blockedPatterns: Array.from({ length: 1000 }, (_, i) => `pattern_${i}`) });
  const failed = h.S.write('sync', 'customRules', huge);
  const next = h.S.write('sync', 'customRules', add('four'));
  await assert.rejects(failed, /quota/i);
  await next;
  assert.deepEqual(h.stored('customRules').blockedPatterns, ['_ga*', 'one', 'two', 'three', 'four']);

  // A change that throws, or a read that fails, rejects too, and writes nothing.
  const sets = h.sets().length;
  await assert.rejects(h.S.write('sync', 'customRules', () => { throw new Error('test: a broken change'); }), /a broken change/);
  h.chrome._.storage.sync = null;
  await assert.rejects(h.S.write('sync', 'customRules', add('five')));
  assert.equal(h.sets().length, sets, 'no set');
});

test('finding M8: Options Save writes only what the person changed; a synced change to another field survives', async () => {
  const h = setup({ sync: { preferences: { mode: 'simple', autoConsent: { enabled: true } } } });
  const { diff, applyDiff } = h.S;
  // Options loads: loaded is what is stored, edited what its controls show. It follows
  // the preferences: a change elsewhere moves loaded, and the unsaved edits stay on top.
  let loaded = plain(h.CookiePrefs.mergePrefs(h.stored('preferences')));
  let edited = structuredClone(loaded);
  h.S.follow(['preferences'], (changes) => {
    const edits = diff(loaded, edited);
    loaded = plain(h.CookiePrefs.mergePrefs(changes.preferences.newValue));
    edited = plain(applyDiff(loaded, edits));
  });
  // The person changes the mode and a category, and has not saved yet.
  edited.mode = 'advanced';
  edited.categories.analytics = true;
  const stale = structuredClone(edited);

  // Auto-reject is turned off elsewhere (the popup, or another device by sync).
  await h.chrome.storage.sync.set({ preferences: { ...h.stored('preferences'), autoConsent: { enabled: false } } });
  assert.deepEqual([edited.autoConsent.enabled, edited.mode, edited.categories.analytics], [false, 'advanced', true],
    'the page shows the synced change, and keeps the unsaved ones');

  // Save: the person's changes, on the preferences stored now.
  const changed = plain(diff(loaded, edited));
  assert.deepEqual(changed, [{ path: ['mode'], value: 'advanced' }, { path: ['categories', 'analytics'], value: true }]);
  await h.S.write('sync', 'preferences', (fresh) => applyDiff(fresh, changed));
  assert.deepEqual(h.stored('preferences'), { ...stale, autoConsent: { enabled: false } }, 'the synced change survives');
  // 1.1.2's Save wrote what a stale page showed, which turned auto-reject back on.
  assert.equal(stale.autoConsent.enabled, true);
});

test('finding M3: a full-page rule edit keeps rules that arrived by sync after the page loaded', async () => {
  const h = setup({ sync: { customRules: RULES } });
  // The full page's edit: a change to the rules stored when it runs (none stored: no rules).
  const edit = (change) => h.S.write('sync', 'customRules', (fresh) => {
    const rules = structuredClone(fresh ?? NO_RULES);
    change(rules);
    return rules;
  });
  // The page loaded RULES; then a rule for b.com arrives by sync.
  const synced = { ...RULES, domains: [...RULES.domains, { domain: 'b.com', overrides: { tracking: false } }] };
  await h.chrome.storage.sync.set({ customRules: synced });
  // The person adds a pattern, and allows analytics on a.com.
  await edit((rules) => rules.blockedPatterns.push('__utm*'));
  await edit((rules) => { rules.domains.find((d) => d.domain === 'a.com').overrides.analytics = true; });
  assert.deepEqual(h.stored('customRules'), {
    domains: [{ domain: 'a.com', overrides: { analytics: true } }, { domain: 'b.com', overrides: { tracking: false } }],
    maxAgeDays: null,
    blockedPatterns: ['_ga*', '__utm*'],
  });

  // With no rules stored, an edit starts from none.
  delete h.chrome._.storage.sync.customRules;
  await edit((rules) => { rules.maxAgeDays = 30; });
  assert.deepEqual(h.stored('customRules'), { ...NO_RULES, maxAgeDays: 30 });
});

// Finding F2 (round 1): an older install kept preferences and customRules in local, and the
// worker's start copies them to sync (CJLifecycle.copyLegacyLocal). Until that copy lands
// (sync full, say), the worker acts on the local copy (R58, CJPolicy.readSetting), so a page
// shows it and a write builds on it. Before, a page showed the defaults, and its first save
// stored the defaults with the one change, in sync, over the person's other settings.
const LEGACY_PREFS = { mode: 'advanced', categories: { analytics: true }, autoConsent: { enabled: false } };
const syncUnreadable = () => new Error('test: sync cannot be read');

test('finding F2: while sync holds no preferences, a write stores the local copy with its change in sync, and a page shows the local copy', async () => {
  for (const sync of [{}, { preferences: null }]) {
    const h = setup({ sync, local: { preferences: LEGACY_PREFS } });
    const legacy = plain(h.CookiePrefs.mergePrefs(LEGACY_PREFS));
    // A page saves one change: a popup row, Options' Save, a full-page switch.
    const value = plain(await h.S.write('sync', 'preferences', (fresh) => ({ ...fresh, runOnLocalSites: true })));
    assert.deepEqual(h.stored('preferences'), { ...legacy, runOnLocalSites: true },
      `the local settings and the change, in sync (sync held ${JSON.stringify(sync.preferences)})`);
    assert.deepEqual(value, h.stored('preferences'), 'write resolves with what it stored');
    assert.deepEqual(plain(h.chrome._.storage.local.preferences), LEGACY_PREFS, 'the local copy as it was');

    const page = setup({ sync, local: { preferences: LEGACY_PREFS } });
    assert.deepEqual(plain(await page.S.read('sync', 'preferences')), legacy, 'what a page shows: the settings in force');
  }
});

test('finding F2: the same for customRules', async () => {
  const h = setup({ local: { customRules: RULES } });
  // The full page's edit (editRules): no rules stored is no rules.
  await h.S.write('sync', 'customRules', (fresh) => {
    const rules = structuredClone(fresh ?? NO_RULES);
    rules.blockedPatterns.push('__utm*');
    return rules;
  });
  assert.deepEqual(h.stored('customRules'), { ...RULES, blockedPatterns: ['_ga*', '__utm*'] }, 'the local rules and the change, in sync');
  assert.deepEqual(plain(h.chrome._.storage.local.customRules), RULES, 'the local copy as it was');
  assert.deepEqual(plain(await setup({ local: { customRules: RULES } }).S.read('sync', 'customRules')), RULES, 'what a page shows');
});

test('finding F2: with both stored, sync wins and local is not read; a key with no local copy reads sync alone', async () => {
  const synced = { mode: 'simple', autoApply: false };
  const h = setup({
    sync: { preferences: synced, customRules: NO_RULES },
    local: { preferences: LEGACY_PREFS, customRules: RULES, bannersOffSites: ['a.com'] },
  });
  assert.deepEqual(plain(await h.S.read('sync', 'preferences')), plain(h.CookiePrefs.mergePrefs(synced)));
  assert.deepEqual(plain(await h.S.read('sync', 'customRules')), NO_RULES);
  assert.equal(await h.S.read('sync', 'bannersOffSites'), undefined, 'only preferences and customRules have a local copy');
  assert.deepEqual(plain(await h.S.read('local', 'preferences')), plain(h.CookiePrefs.mergePrefs(LEGACY_PREFS)), 'local read as local');
  await h.S.write('sync', 'customRules', (fresh) => ({ ...fresh, maxAgeDays: 7 }));
  assert.deepEqual(h.stored('customRules'), { ...NO_RULES, maxAgeDays: 7 }, 'the write builds on sync\'s rules');
  // With sync holding them, local is never read: it can even be unreadable.
  h.chrome._.storage.local = null;
  assert.deepEqual(plain(await h.S.read('sync', 'preferences')), plain(h.CookiePrefs.mergePrefs(synced)));
  await h.S.write('sync', 'preferences', (fresh) => ({ ...fresh, runOnLocalSites: true }));
  assert.deepEqual(h.stored('preferences'), { ...plain(h.CookiePrefs.mergePrefs(synced)), runOnLocalSites: true });
});

test('finding F2, corrected: with sync unreadable a page shows the local copy, but a write rejects and leaves sync as it was; with nothing readable to build on, a write writes nothing', async () => {
  const synced = { mode: 'simple', autoApply: false };
  const h = setup({ sync: { preferences: synced }, local: { preferences: LEGACY_PREFS, customRules: RULES } });
  const legacy = plain(h.CookiePrefs.mergePrefs(LEGACY_PREFS));
  // What a page shows is read-only, as the worker's getters are (R58): the local copy.
  h.chrome._.failNextGet('sync', syncUnreadable());
  assert.deepEqual(plain(await h.S.read('sync', 'preferences')), legacy, 'the local copy, as the worker reads it (R58)');
  h.chrome._.failNextGet('sync', syncUnreadable());
  assert.deepEqual(plain(await h.S.read('sync', 'customRules')), RULES);

  // A write is never built on a guess of what sync holds (the F2 correction): with sync
  // unreadable it rejects and stores nothing, and the person's synced settings stay. The page
  // says the change was not saved.
  const sets = h.sets().length;
  h.chrome._.failNextGet('sync', syncUnreadable());
  await assert.rejects(h.S.write('sync', 'preferences', (fresh) => ({ ...fresh, runOnLocalSites: true })), /sync cannot be read/);
  h.chrome._.failNextGet('sync', syncUnreadable());
  await assert.rejects(h.S.write('sync', 'customRules', (fresh) => ({ ...(fresh ?? NO_RULES), maxAgeDays: 7 })), /sync cannot be read/);
  assert.equal(h.sets().length, sets, 'no set');
  assert.deepEqual([h.stored('preferences'), h.stored('customRules')], [synced, undefined], 'sync as it was');
  // Display, in the same state, still shows the local values.
  h.chrome._.failNextGet('sync', syncUnreadable());
  assert.deepEqual(plain(await h.S.read('sync', 'preferences')), legacy, 'what the page shows, still');
  // With sync readable again, the page's next write builds on sync's preferences.
  await h.S.write('sync', 'preferences', (fresh) => ({ ...fresh, runOnLocalSites: true }));
  assert.deepEqual(h.stored('preferences'), { ...plain(h.CookiePrefs.mergePrefs(synced)), runOnLocalSites: true });

  // Sync holds nothing and local cannot be read, or neither can be read: the read rejects,
  // and a write writes nothing.
  for (const unreadable of [['local'], ['sync', 'local']]) {
    const g = setup({ local: { preferences: LEGACY_PREFS } });
    for (const area of unreadable) g.chrome._.storage[area] = null;
    await assert.rejects(g.S.read('sync', 'preferences'));
    await assert.rejects(g.S.write('sync', 'preferences', (fresh) => ({ ...fresh, runOnLocalSites: true })));
    assert.deepEqual(g.sets(), [], `no set (${unreadable.join(' and ')} unreadable)`);
  }
});

test('diff and applyDiff round-trip nested preferences', () => {
  const { S, CookiePrefs } = setup();
  const before = plain(CookiePrefs.mergePrefs(null));
  const after = structuredClone(before);
  after.mode = 'advanced';
  after.categories.analytics = true;
  after.simple.optional = true;
  after.autoConsent.enabled = false;
  delete after.runOnLocalSites; // a key removed
  after.extra = { list: ['a', 'b'] }; // a key added, whole
  const changes = plain(S.diff(before, after));
  assert.deepEqual(changes, [
    { path: ['mode'], value: 'advanced' },
    { path: ['runOnLocalSites'], value: undefined },
    { path: ['categories', 'analytics'], value: true },
    { path: ['simple', 'optional'], value: true },
    { path: ['autoConsent', 'enabled'], value: false },
    { path: ['extra'], value: { list: ['a', 'b'] } },
  ]);
  assert.deepEqual(plain(S.applyDiff(before, changes)), after, 'round trip');
  assert.equal('runOnLocalSites' in plain(S.applyDiff(before, changes)), false, 'a removed key is gone');
  assert.deepEqual(before, plain(CookiePrefs.mergePrefs(null)), 'applyDiff returns a copy; its argument is unchanged');
  assert.deepEqual(plain(S.diff(after, structuredClone(after))), [], 'no change, no leaves');
  // An array is one leaf: a change inside it is the whole new array.
  assert.deepEqual(plain(S.diff({ list: [1, 2] }, { list: [1, 3] })), [{ path: ['list'], value: [1, 3] }]);
  // Applied to another value, only the changed leaves move.
  const other = { ...structuredClone(before), autoApply: false, categories: { ...before.categories, tracking: true } };
  const moved = plain(S.applyDiff(other, changes));
  assert.deepEqual([moved.autoApply, moved.categories.tracking, moved.categories.analytics, moved.mode], [false, true, true, 'advanced']);
  // A path through a value that is not an object makes the objects it needs.
  assert.deepEqual(plain(S.applyDiff({ a: 1 }, [{ path: ['a', 'b'], value: 2 }])), { a: { b: 2 } });
});

test('applyDiff writes own keys only: a path through __proto__ changes no prototype', () => {
  const { S } = setup();
  const result = S.applyDiff({}, [{ path: ['__proto__', 'polluted'], value: true }]);
  assert.equal({}.polluted, undefined, "this realm's Object.prototype");
  assert.equal(S.polluted, undefined, "the page's Object.prototype");
  assert.equal(Object.getOwnPropertyDescriptor(result, '__proto__').value.polluted, true, 'an own key, like any other');
});

test('follow calls onChange with only the keys it follows, from any area', async () => {
  const h = setup();
  const seen = [];
  h.S.follow(['preferences', 'customRules', 'pausedSites', 'bannersOffSites'], (changes, area) => seen.push([plain(changes), area]));
  await h.chrome.storage.sync.set({ pausedSites: ['a.com'], other: 1 });
  await h.chrome.storage.local.set({ notices: { firstOpen: 'shown' } });
  await h.chrome.storage.local.set({ preferences: { mode: 'advanced' } });
  await h.chrome.storage.sync.remove('pausedSites');
  assert.deepEqual(seen, [
    [{ pausedSites: { newValue: ['a.com'] } }, 'sync'],
    [{ preferences: { newValue: { mode: 'advanced' } } }, 'local'],
    [{ pausedSites: { oldValue: ['a.com'] } }, 'sync'],
  ]);
});

// Task 23, item 1: an import stores its settings in one storage call. writeKeys is write for
// several keys of one area: each is read again, changed, and all are stored in one set, so a
// failure stores none of them.
test('writeKeys reads each key again, after the page\'s earlier writes, and stores them all in one set; a set that fails stores none', async () => {
  const h = setup({ sync: { preferences: { mode: 'simple' }, customRules: RULES, pausedSites: ['a.com'] } });
  // Called together with a write, without waiting: it runs on that write's result.
  const first = h.S.write('sync', 'customRules', (fresh) => ({ ...fresh, maxAgeDays: 7 }));
  const both = h.S.writeKeys('sync', {
    preferences: (fresh) => ({ ...fresh, runOnLocalSites: true }),
    customRules: (fresh) => ({ ...fresh, blockedPatterns: [...fresh.blockedPatterns, 'one'] }),
  });
  // Before it runs, sync gets another change: it is read, not overwritten.
  h.chrome._.storage.sync.preferences = { mode: 'advanced' };
  await first;
  const written = plain(await both);
  const prefs = { ...plain(h.CookiePrefs.mergePrefs({ mode: 'advanced' })), runOnLocalSites: true };
  const rules = { ...RULES, maxAgeDays: 7, blockedPatterns: ['_ga*', 'one'] };
  assert.deepEqual(written, { preferences: prefs, customRules: rules }, 'resolves with what it stored');
  assert.deepEqual([h.stored('preferences'), h.stored('customRules'), h.stored('pausedSites')], [prefs, rules, ['a.com']]);
  assert.deepEqual(h.sets().map((items) => Object.keys(items)), [['customRules'], ['preferences', 'customRules']], 'one set, with only its keys');

  // Over the sync item quota (customRules), or a set that fails: neither key is stored.
  const huge = (fresh) => ({ ...fresh, blockedPatterns: Array.from({ length: 1000 }, (_, i) => `pattern_${i}`) });
  const toSimple = (fresh) => ({ ...fresh, mode: 'simple' });
  await assert.rejects(h.S.writeKeys('sync', { preferences: toSimple, customRules: huge }), /quota/i);
  h.chrome._.failNextSet('sync', new Error('test: the set failed'));
  await assert.rejects(h.S.writeKeys('sync', { preferences: toSimple, customRules: (fresh) => fresh }), /the set failed/);
  // A change that throws, or sync that cannot be read: no set at all.
  const sets = h.sets().length;
  await assert.rejects(h.S.writeKeys('sync', { preferences: toSimple, customRules: () => { throw new Error('test: a broken change'); } }), /a broken change/);
  h.chrome._.failNextGet('sync', syncUnreadable());
  await assert.rejects(h.S.writeKeys('sync', { preferences: toSimple, customRules: (fresh) => fresh }), /sync cannot be read/);
  assert.equal(h.sets().length, sets, 'no set');
  assert.deepEqual([h.stored('preferences'), h.stored('customRules')], [prefs, rules], 'both as they were');
  // The page's next write still runs.
  await h.S.write('sync', 'preferences', toSimple);
  assert.equal(h.stored('preferences').mode, 'simple');
});

test('item 1: an import stores its settings in one set and then imports its pauses; a set that fails stores neither key, and imports no pauses', async () => {
  const synced = { preferences: { mode: 'simple' }, customRules: RULES, pausedSites: ['mine.example'] };
  const chrome = createChrome();
  Object.assign(chrome._.storage.sync, structuredClone(synced));
  // The worker's answer to IMPORT_PAUSES, and what sync held when it was asked.
  let answer = () => ({ ok: true });
  const asked = [];
  const page = {
    storage: chrome.storage,
    runtime: { sendMessage: async (msg) => { asked.push({ msg: plain(msg), customRules: plain(chrome._.storage.sync.customRules) }); return answer(); } },
  };
  const S = loadScripts(['utils/prefs.js', 'utils/settings.js'], { chrome: page, structuredClone }, ['CookieJarSettings']).CookieJarSettings;
  const sets = () => chrome._.calls.filter((c) => c.api === 'storage.sync.set').map((c) => Object.keys(c.args[0]));
  const preferences = plain(setup().CookiePrefs.mergePrefs({ mode: 'advanced' }));
  const customRules = { domains: [{ domain: 'b.example', overrides: {} }], maxAgeDays: null, blockedPatterns: ['__utm*'] };

  assert.deepEqual(plain(await S.importFile({ preferences, customRules, sites: ['b.example'] }, 'replace')), { pauses: true });
  assert.deepEqual(sets(), [['preferences', 'customRules']], 'one set');
  assert.deepEqual(asked, [{ msg: { type: 'IMPORT_PAUSES', sites: ['b.example'], mode: 'replace' }, customRules }], 'the pauses after the set');
  assert.deepEqual([plain(chrome._.storage.sync.preferences), plain(chrome._.storage.sync.customRules)], [preferences, customRules]);

  // The worker refuses the pauses, or does not answer: the settings are stored, and the page
  // is told the pauses were not imported.
  for (const refuse of [() => ({ ok: false, error: 'test: refused' }), () => { throw new Error('test: no answer'); }, () => undefined]) {
    answer = refuse;
    assert.deepEqual(plain(await S.importFile({ preferences, customRules, sites: ['c.example'] }, 'merge')), { pauses: false });
  }
  answer = () => ({ ok: true });

  // A file with no pauses sends none; an empty list is sent only to replace.
  asked.length = 0;
  await S.importFile({ preferences, customRules: null, sites: null }, 'replace');
  await S.importFile({ preferences, customRules: null, sites: [] }, 'merge');
  assert.deepEqual(asked, []);
  await S.importFile({ preferences: null, customRules: null, sites: [] }, 'replace');
  assert.deepEqual(asked.map((a) => a.msg), [{ type: 'IMPORT_PAUSES', sites: [], mode: 'replace' }]);

  // A set that fails (over the sync item quota, say) stores neither key, and no pause is sent.
  asked.length = 0;
  const before = [plain(chrome._.storage.sync.preferences), plain(chrome._.storage.sync.customRules)];
  const huge = { ...customRules, blockedPatterns: Array.from({ length: 1000 }, (_, i) => `pattern_${i}`) };
  await assert.rejects(S.importFile({ preferences: { ...preferences, mode: 'simple' }, customRules: huge, sites: ['d.example'] }, 'merge'), /quota/i);
  chrome._.failNextSet('sync', new Error('test: the set failed'));
  await assert.rejects(S.importFile({ preferences: { ...preferences, mode: 'simple' }, customRules, sites: ['d.example'] }, 'merge'), /the set failed/);
  assert.deepEqual([plain(chrome._.storage.sync.preferences), plain(chrome._.storage.sync.customRules)], before, 'both keys as they were');
  assert.deepEqual(asked, [], 'no pauses imported');
});

// task-23-round-1-findings F2: the one read of the stored cookies a preview lists (B11): every
// partition of the regular store, each cookie's value dropped as it is read.
test('storedCookies reads every partition and keeps only each cookie\'s name and domain; none when it cannot read them', async () => {
  const h = setup();
  h.chrome._.setCookies([
    { name: 'a', domain: '.x.example', value: 'SECRET-1', path: '/', expirationDate: 2e9 },
    { name: 'b', domain: 'y.example', value: 'SECRET-2', path: '/', partitionKey: { topLevelSite: 'https://top.example' } },
  ]);
  const cookies = plain(await h.S.storedCookies());
  assert.deepEqual(cookies, [{ name: 'a', domain: '.x.example' }, { name: 'b', domain: 'y.example' }]);
  assert.ok(!JSON.stringify(cookies).includes('SECRET'), 'no value');
  assert.deepEqual(h.chrome._.calls.filter((c) => c.api === 'cookies.getAll').map((c) => plain(c.args[0])), [{ partitionKey: {} }]);

  const failing = loadScripts(['utils/prefs.js', 'utils/settings.js'], {
    chrome: { cookies: { getAll: () => Promise.reject(new Error('test: no access')) } }, structuredClone,
  }, ['CookieJarSettings']).CookieJarSettings;
  assert.deepEqual(plain(await failing.storedCookies()), []);
});
