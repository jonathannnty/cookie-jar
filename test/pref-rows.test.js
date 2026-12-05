// The popup's three rows, which act on all sites (CookieJarRows, spec 5.9): their
// flavours and labels, when each shows checked, and what a change of each writes, in
// Simple and in Advanced mode. Pure functions over preferences as CookiePrefs.mergePrefs
// gives them; a change returns new preferences and never touches its input.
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

test('three rows: banners, trackers and site preferences, in the old flavours', () => {
  assert.deepEqual(plain(R.ROWS), [
    { id: 'banners', flavour: 'choc', label: 'Auto-reject banners' },
    { id: 'trackers', flavour: 'mm', label: 'Block trackers & ads' },
    { id: 'functional', flavour: 'matcha', label: 'Keep site preferences' },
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
