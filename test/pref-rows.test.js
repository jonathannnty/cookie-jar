// The popup's three rows, which act on all sites (CookieJarRows, spec 5.9): their
// flavours and labels, when each shows checked, on, off or mixed (G2), whether each acts
// (PC21), and what a change of each writes, in Simple and in Advanced mode; and story G2's
// check, that each switch maps to the pref the deletion rule reads. Pure functions over
// preferences as CookiePrefs.mergePrefs gives them; a change returns new preferences and
// never touches its input.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/load.js';

const { CookiePrefs, CookieJarRows: R } = loadScripts(['utils/prefs.js', 'utils/pref-rows.js'], {}, ['CookiePrefs', 'CookieJarRows']);

// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => JSON.parse(JSON.stringify(value));

// Merged preferences in mode, with the given parts over the defaults.
const prefs = (mode, { autoConsent = {}, simple = {}, categories = {} } = {}) => plain(CookiePrefs.mergePrefs({
  mode, autoConsent, simple, categories,
}));

const TRACKERS = ['tracking', 'advertising', 'analytics'];
const trackers = (value) => Object.fromEntries(TRACKERS.map((c) => [c, value]));

// The input, frozen all the way down: a change that wrote to it would throw.
function deepFreeze(value) {
  for (const v of Object.values(value)) if (v && typeof v === 'object') deepFreeze(v);
  return Object.freeze(value);
}

// withChange on a frozen copy of input: the new preferences, after checking that the
// input is as it was and that a new object came back.
function change(id, checked, input) {
  const before = JSON.stringify(input);
  const frozen = deepFreeze(plain(input));
  const out = R.withChange(id, checked, frozen);
  assert.notEqual(out, frozen, 'a new object');
  assert.equal(JSON.stringify(frozen), before, 'the input is unchanged');
  return plain(out);
}

test('three rows: banners, trackers and site preferences, each with its cookie; the first two are protections', () => {
  assert.deepEqual(plain(R.ROWS), [
    { id: 'banners', flavour: 'choc', thumb: 'cookie-choc.svg', label: 'Auto-reject banners', protection: true },
    { id: 'trackers', flavour: 'redvelvet', thumb: 'cookie-redvelvet.png', label: 'Block trackers & ads', protection: true },
    { id: 'functional', flavour: 'matcha', thumb: 'cookie-matcha.svg', label: 'Keep site preferences', protection: false },
  ]);
});

test('banners: checked while auto-reject is on, in both modes', () => {
  for (const mode of ['simple', 'advanced']) {
    assert.equal(R.isChecked('banners', prefs(mode)), true, mode);
    assert.equal(R.isChecked('banners', prefs(mode, { autoConsent: { enabled: false } })), false, mode);
  }
});

test('banners: a change writes autoConsent.enabled and nothing else, in both modes', () => {
  for (const mode of ['simple', 'advanced']) {
    const on = prefs(mode);
    assert.deepEqual(change('banners', false, on), { ...on, autoConsent: { enabled: false } }, mode);
    const off = prefs(mode, { autoConsent: { enabled: false } });
    assert.deepEqual(change('banners', true, off), { ...off, autoConsent: { enabled: true } }, mode);
  }
});

test('trackers, Simple: checked while optional cookies are not kept; categories play no part', () => {
  assert.equal(R.isChecked('trackers', prefs('simple')), true);
  assert.equal(R.isChecked('trackers', prefs('simple', { simple: { optional: true } })), false);
  assert.equal(R.isChecked('trackers', prefs('simple', { categories: trackers(true) })), true);
  assert.equal(R.isChecked('trackers', prefs('simple', { simple: { optional: true }, categories: trackers(false) })), false);
});

test('trackers, Advanced: checked only when tracking, advertising and analytics are all deleted', () => {
  assert.equal(R.isChecked('trackers', prefs('advanced')), true, 'all three false (the defaults)');
  assert.equal(R.isChecked('trackers', prefs('advanced', { categories: trackers(true) })), false, 'all three kept');
  for (const kept of TRACKERS) {
    assert.equal(R.isChecked('trackers', prefs('advanced', { categories: { [kept]: true } })), false, `${kept} kept`);
  }
  assert.equal(R.isChecked('trackers', prefs('advanced', { simple: { optional: true } })), true, 'simple.optional plays no part');
});

test('trackers: a change writes simple.optional in Simple, and all three categories in Advanced', () => {
  const simple = prefs('simple');
  assert.deepEqual(change('trackers', false, simple), { ...simple, simple: { ...simple.simple, optional: true } });
  const simpleOff = prefs('simple', { simple: { optional: true } });
  assert.deepEqual(change('trackers', true, simpleOff), { ...simpleOff, simple: { ...simpleOff.simple, optional: false } });

  const advanced = prefs('advanced');
  assert.deepEqual(change('trackers', false, advanced), { ...advanced, categories: { ...advanced.categories, ...trackers(true) } });
  // From a mix (only analytics kept), checking it deletes all three.
  const mixed = prefs('advanced', { categories: { analytics: true } });
  assert.deepEqual(change('trackers', true, mixed), { ...mixed, categories: { ...mixed.categories, ...trackers(false) } });
});

test('functional: checked unless functional cookies are deleted, read from the mode in use', () => {
  assert.equal(R.isChecked('functional', prefs('simple')), true);
  assert.equal(R.isChecked('functional', prefs('simple', { simple: { functional: false } })), false);
  assert.equal(R.isChecked('functional', prefs('simple', { categories: { functional: false } })), true, 'Simple reads simple');
  assert.equal(R.isChecked('functional', prefs('advanced')), true);
  assert.equal(R.isChecked('functional', prefs('advanced', { categories: { functional: false } })), false);
  assert.equal(R.isChecked('functional', prefs('advanced', { simple: { functional: false } })), true, 'Advanced reads categories');
});

test('functional: a change writes simple.functional in Simple, and categories.functional in Advanced', () => {
  const simple = prefs('simple');
  assert.deepEqual(change('functional', false, simple), { ...simple, simple: { ...simple.simple, functional: false } });
  const simpleOff = prefs('simple', { simple: { functional: false } });
  assert.deepEqual(change('functional', true, simpleOff), { ...simpleOff, simple: { ...simpleOff.simple, functional: true } });

  const advanced = prefs('advanced');
  assert.deepEqual(change('functional', false, advanced), { ...advanced, categories: { ...advanced.categories, functional: false } });
  const advancedOff = prefs('advanced', { categories: { functional: false } });
  assert.deepEqual(change('functional', true, advancedOff), { ...advancedOff, categories: { ...advancedOff.categories, functional: true } });
});

test('every row shows the state a change of it wrote, in both modes', () => {
  for (const mode of ['simple', 'advanced']) {
    for (const { id } of plain(R.ROWS)) {
      for (const checked of [true, false]) {
        assert.equal(R.isChecked(id, change(id, checked, prefs(mode))), checked, `${mode} ${id} ${checked}`);
      }
    }
  }
});

test('stateOf: a row whose Advanced categories disagree is mixed', () => {
  assert.equal(R.stateOf('trackers', prefs('advanced')), 'on', 'all three deleted');
  assert.equal(R.stateOf('trackers', prefs('advanced', { categories: trackers(true) })), 'off', 'all three kept');
  for (const category of TRACKERS) {
    assert.equal(R.stateOf('trackers', prefs('advanced', { categories: { [category]: true } })), 'mixed', `only ${category} kept`);
    assert.equal(R.stateOf('trackers', prefs('advanced', { categories: { ...trackers(true), [category]: false } })), 'mixed', `only ${category} deleted`);
  }
  // Simple has one field behind each row, and so has every row but trackers in Advanced: never mixed.
  assert.equal(R.stateOf('trackers', prefs('simple', { categories: { analytics: true } })), 'on', 'Simple reads simple.optional');
  assert.equal(R.stateOf('trackers', prefs('simple', { simple: { optional: true } })), 'off');
  for (const mode of ['simple', 'advanced']) {
    assert.equal(R.stateOf('banners', prefs(mode)), 'on', mode);
    assert.equal(R.stateOf('banners', prefs(mode, { autoConsent: { enabled: false } })), 'off', mode);
    assert.equal(R.stateOf('functional', prefs(mode)), 'on', mode);
  }
  assert.equal(R.stateOf('functional', prefs('simple', { simple: { functional: false } })), 'off');
  assert.equal(R.stateOf('functional', prefs('advanced', { categories: { functional: false } })), 'off');
  // A change of a mixed row sets every category behind it (G2's Change all).
  const mixed = prefs('advanced', { categories: { analytics: true } });
  assert.equal(R.stateOf('trackers', change('trackers', true, mixed)), 'on');
  assert.equal(R.stateOf('trackers', change('trackers', false, mixed)), 'off');
  // A row shows checked exactly when it is on.
  for (const p of [prefs('simple'), prefs('advanced'), mixed, prefs('advanced', { categories: trackers(true) })]) {
    for (const { id } of plain(R.ROWS)) assert.equal(R.isChecked(id, p), R.stateOf(id, p) === 'on', `${p.mode} ${id}`);
  }
});

// Story G2's check (task-16-additions item 1): what each switch shows is what the deletion
// rule (CookieJarRules.shouldDelete) and the policy read. Options loads no pref-rows.js.
test('each switch maps to the pref the deletion rule reads', () => {
  const loaded = loadScripts([
    'vendor/tldts/tldts.bundle.js', 'utils/site.js', 'utils/auth-hosts.generated.js', 'utils/signin-list.js', 'utils/prefs.js',
    'utils/cookie-rules.js', 'utils/policy.js', 'utils/pref-rows.js',
  ], { URL }, ['CookieJarRules', 'CookieJarPolicy', 'CookieJarRows', 'CookiePrefs']);
  const Rows = loaded.CookieJarRows;
  // Whether the deletion rule deletes a cookie of category, a third party's, with nothing
  // but the preferences to go by.
  const deletes = (category, p) => loaded.CookieJarRules.shouldDelete({ category }, p, {}, {
    name: `c_${category}`, domain: '.cdn.example', site: 'shop.com', expirationDate: null, now: 0,
  });
  const decided = (p) => loaded.CookieJarPolicy.decide({
    url: 'https://shop.com/', topUrl: 'https://shop.com/', incognito: false, now: 0, prefs: loaded.CookiePrefs.mergePrefs(p),
    pausedSites: [], autoPauses: {}, tab: null, access: 'ok',
  }).reasons.map((r) => r.reason);

  const states = [];
  for (const mode of ['simple', 'advanced']) {
    states.push(prefs(mode), prefs(mode, { categories: { analytics: true } }), prefs(mode, { categories: trackers(true) }),
      prefs(mode, { categories: { functional: false } }), prefs(mode, { simple: { optional: true, functional: false } }),
      prefs(mode, { autoConsent: { enabled: false } }));
    for (const { id } of plain(Rows.ROWS)) for (const on of [true, false]) states.push(change(id, on, prefs(mode)));
  }
  for (const p of states) {
    const label = JSON.stringify(p);
    // Block trackers & ads: on deletes every category behind it, off none, mixed some.
    const tracked = TRACKERS.map((category) => deletes(category, p));
    const state = Rows.stateOf('trackers', p);
    if (state === 'mixed') assert.ok(tracked.includes(true) && tracked.includes(false), label);
    else assert.deepEqual(tracked, TRACKERS.map(() => state === 'on'), label);
    // Keep site preferences: on keeps functional cookies, off deletes them.
    assert.equal(deletes('functional', p), Rows.stateOf('functional', p) === 'off', label);
    // Auto-reject banners: off is the policy's banners-off-by-you.
    assert.equal(decided(p).includes('banners-off-by-you'), Rows.stateOf('banners', p) === 'off', label);
  }
  assert.ok(states.some((p) => Rows.stateOf('trackers', p) === 'mixed'), 'a mixed state is among them');
});

// Story G7 (task-16-round-1-findings I2): the popup asks "Only this site? Pause here instead."
// before a row is turned off only when that turns a protection off, so Cookie Jar does less,
// as a pause of the site would, there alone. Turning "Keep site preferences" off makes it
// delete more, the opposite of a pause, so it applies at once.
test('protection: a row is one when turning it off makes Cookie Jar do less and nothing more: banners and trackers, not site preferences', () => {
  const loaded = loadScripts([
    'vendor/tldts/tldts.bundle.js', 'utils/site.js', 'utils/auth-hosts.generated.js', 'utils/signin-list.js', 'utils/prefs.js',
    'utils/cookie-rules.js', 'utils/policy.js', 'utils/pref-rows.js',
  ], { URL }, ['CookieJarRules', 'CookieJarPolicy', 'CookieJarRows', 'CookiePrefs']);
  const Rows = loaded.CookieJarRows;
  const deletes = (category, p) => loaded.CookieJarRules.shouldDelete({ category }, p, {}, {
    name: `c_${category}`, domain: '.cdn.example', site: 'shop.com', expirationDate: null, now: 0,
  });
  const bannersLeft = (p) => loaded.CookieJarPolicy.decide({
    url: 'https://shop.com/', topUrl: 'https://shop.com/', incognito: false, now: 0, prefs: loaded.CookiePrefs.mergePrefs(p),
    pausedSites: [], autoPauses: {}, tab: null, access: 'ok',
  }).reasons.some((r) => r.reason === 'banners-off-by-you');
  const categories = ['functional', ...TRACKERS];
  for (const mode of ['simple', 'advanced']) {
    const on = prefs(mode);
    assert.deepEqual(plain(Rows.ROWS).map(({ id }) => Rows.stateOf(id, on)), ['on', 'on', 'on'], `every row on by default, ${mode}`);
    for (const { id, protection } of plain(Rows.ROWS)) {
      const off = change(id, false, on);
      const less = categories.some((c) => deletes(c, on) && !deletes(c, off)) || (!bannersLeft(on) && bannersLeft(off));
      const more = categories.some((c) => !deletes(c, on) && deletes(c, off));
      assert.equal(protection, less && !more, `${id}, ${mode}`);
    }
  }
});

test('rowsActive: the tracker and site-preference rows are inactive while autoApply is off', () => {
  for (const mode of ['simple', 'advanced']) {
    assert.deepEqual(plain(R.rowsActive(prefs(mode))), { trackers: true, functional: true }, mode);
    const off = plain(CookiePrefs.mergePrefs({ mode, autoApply: false }));
    assert.deepEqual(plain(R.rowsActive(off)), { trackers: false, functional: false }, mode);
  }
});
