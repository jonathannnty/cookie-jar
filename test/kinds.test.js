import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/load.js';

const { CookieJarKinds: K, CookiePrefs: P, CookieJarRows: R } = loadScripts(
  ['utils/prefs.js', 'utils/pref-rows.js', 'utils/kinds.js'], {}, ['CookieJarKinds', 'CookiePrefs', 'CookieJarRows']);
const plain = (v) => JSON.parse(JSON.stringify(v));
const defaults = () => P.mergePrefs(null);
const advanced = (categories) => P.mergePrefs({ mode: 'advanced', categories });

test("KINDS: Options' Advanced list, in its order, the first three locked", () => {
  assert.deepEqual(plain(K.KINDS.map((k) => [k.id, k.label, k.locked])), [['necessary', 'Necessary', true], ['session', 'Session', true],
    ['authentication', 'Authentication', true], ['functional', 'Functional', false], ['analytics', 'Analytics', false],
    ['tracking', 'Tracking', false], ['advertising', 'Advertising', false]]);
  assert.equal(K.KINDS[4].description, 'Measure site traffic and user behaviour.');
});

test('keptNow: simple mode gives what its switches imply; advanced reads each kind', () => {
  assert.deepEqual(plain(K.keptNow(defaults())),
    { necessary: true, session: true, authentication: true, functional: true, analytics: false, tracking: false, advertising: false });
  const simple = P.mergePrefs({ simple: { optional: true, functional: false } });
  assert.deepEqual(plain(K.keptNow(simple)),
    { necessary: true, session: true, authentication: true, functional: false, analytics: true, tracking: true, advertising: true });
  assert.equal(K.keptNow(advanced({ analytics: true })).analytics, true);
});

test('withKind: the first change writes advanced with every kind as it applied, then the change; a locked kind does not change', () => {
  const next = plain(K.withKind(defaults(), 'analytics', true));
  assert.equal(next.mode, 'advanced');
  assert.deepEqual(next.categories, { ...defaults().categories, necessary: true, session: true, authentication: true, functional: true, analytics: true, tracking: false, advertising: false });
  assert.deepEqual([next.simple, next.autoConsent, next.autoApply], plain([defaults().simple, defaults().autoConsent, true]));
  assert.deepEqual(plain(K.withKind(defaults(), 'necessary', false)), plain(defaults()));
});

test('isMixed: advanced with the tracker kinds disagreeing, as the trackers row says', () => {
  for (const prefs of [defaults(), advanced({ analytics: true }), advanced({ analytics: true, tracking: true, advertising: true }), advanced({})]) {
    assert.equal(K.isMixed(prefs), R.stateOf('trackers', prefs) === 'mixed');
  }
  assert.equal(K.isMixed(advanced({ analytics: true })), true);
});

test('toSimple: mode simple and nothing else; changes are the kinds whose keep changes', () => {
  const { prefs, changes } = K.toSimple(advanced({ analytics: true }));
  assert.equal(prefs.mode, 'simple');
  assert.deepEqual(plain(prefs.categories), plain(advanced({ analytics: true }).categories));
  assert.deepEqual(plain(changes), [{ id: 'analytics', keep: false }]);
  assert.equal(K.askText(changes), 'Use the simple switches again? This changes: Analytics will be deleted.');
  assert.equal(K.askText([{ id: 'analytics', keep: false }, { id: 'functional', keep: true }]),
    'Use the simple switches again? This changes: Analytics will be deleted; Functional will be kept.');
});

test('byDefault: always kept, kept or deleted, for every classifier category', () => {
  assert.deepEqual(['necessary', 'session', 'authentication', 'tracking', 'advertising', 'analytics', 'functional', 'third-party', 'unknown'].map(K.byDefault),
    ['always', 'always', 'always', 'deleted', 'deleted', 'deleted', 'kept', 'kept', 'kept']);
});
