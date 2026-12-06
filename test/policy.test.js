import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/load.js';

const { CookieJarPolicy: P, CookiePrefs } = loadScripts(
  ['vendor/tldts/tldts.bundle.js', 'utils/site.js', 'utils/auth-hosts.generated.js', 'utils/signin-list.js', 'utils/prefs.js', 'utils/policy.js'],
  { URL }, ['CookieJarPolicy', 'CookiePrefs']);

// The 12 reasons of the brief's status table (a fixture, not imported).
const ALL_PHASE1_REASONS = ['active', 'paused-by-you', 'auto-page-covered', 'auto-page-locked', 'signin-page',
  'local-site', 'tab-unknown', 'needs-reload', 'banners-off-by-you', 'cookies-off-by-you', 'not-web', 'no-access'];

// Brief's reason -> action table, written out by hand (independent of the module).
const EXPECTED_ACTIONS = {
  'active': 'something-broken',
  'paused-by-you': 'resume',
  'auto-page-covered': 'turn-back-on',
  'auto-page-locked': 'turn-back-on',
  'local-site': 'run-on-local-sites',
  'tab-unknown': 'reload-tab',
  'needs-reload': 'reload-tab',
  'signin-page': 'something-broken',
  'banners-off-by-you': 'something-broken',
  'not-web': 'something-broken',
  'no-access': 'something-broken',
  'cookies-off-by-you': 'turn-on',
};

const now = 1_000_000;
const prefsWith = (over = {}) => {
  const p = CookiePrefs.mergePrefs({});
  return { ...p, ...over, autoConsent: { ...p.autoConsent, ...(over.autoConsent || {}) },
    simple: { ...p.simple, ...(over.simple || {}) }, categories: { ...p.categories, ...(over.categories || {}) } };
};
const base = {
  url: 'https://www.hackerrank.com/', topUrl: 'https://www.hackerrank.com/', incognito: false, now,
  prefs: prefsWith(), pausedSites: [], autoPauses: {}, tab: null, access: 'ok',
};
const plain = (v) => JSON.parse(JSON.stringify(v)); // outer-realm copy for deepEqual
const names = (d) => plain(d.reasons.map((r) => r.reason));

test('active with no reasons offers Something broken', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(P.decide(base))),
    { mode: 'active', reasons: [], actions: [{ reason: 'active', action: 'something-broken' }] });
});

test('a pause on the top site stands down every frame of the tab', () => {
  const d = P.decide({ ...base, url: 'https://cdn.other.com/x', pausedSites: ['hackerrank.com'] });
  assert.equal(d.mode, 'stand-down'); assert.equal(d.reasons[0].reason, 'paused-by-you');
});

test('a pause on the frame site alone also stands down', () => {
  const d = P.decide({ ...base, url: 'https://cdn.other.com/x', pausedSites: ['other.com'] });
  assert.deepEqual(names(d), ['paused-by-you']);
});

test('not-web and no-access replace everything', () => {
  const nw = P.decide({ ...base, topUrl: 'chrome://settings', url: 'chrome://settings', pausedSites: ['settings'] });
  assert.deepEqual(names(nw), ['not-web']); assert.equal(nw.mode, 'stand-down');
  assert.deepEqual(plain(nw.actions.map((a) => a.action)), ['something-broken']);
  const na = P.decide({ ...base, access: 'none', pausedSites: ['hackerrank.com'] });
  assert.deepEqual(names(na), ['no-access']); assert.equal(na.mode, 'stand-down');
});

test('order: needs-reload > paused > auto > unknown > local > sign-in > banners-off > cookies-off', () => {
  const d = P.decide({
    ...base, topUrl: 'http://localhost/', url: 'https://accounts.google.com/o/oauth2/auth',
    tab: { unknown: true, needsReload: true }, pausedSites: ['localhost'],
    autoPauses: { localhost: { reason: 'auto-page-covered', since: now - 1000, until: now + 60000 } },
    prefs: prefsWith({ autoApply: false, autoConsent: { enabled: false } }),
  });
  const expected = ['needs-reload', 'paused-by-you', 'auto-page-covered', 'tab-unknown', 'local-site',
    'signin-page', 'banners-off-by-you', 'cookies-off-by-you'];
  assert.equal(d.mode, 'stand-down');
  assert.deepEqual(names(d), expected);
  assert.deepEqual(plain(d.reasons.map((r) => r.until)), expected.map((r) => (r === 'auto-page-covered' ? now + 60000 : null)));
  assert.deepEqual(plain(d.actions.map((a) => a.reason)), expected);
  assert.deepEqual(plain(d.actions.map((a) => a.action)), expected.map((r) => EXPECTED_ACTIONS[r]));
});

for (const reason of ['auto-page-covered', 'auto-page-locked']) {
  test(`${reason} is banners-off, not stand-down; cookies still handled`, () => {
    const d = P.decide({ ...base, autoPauses: { 'hackerrank.com': { reason, since: now - 5, until: now + 100 } } });
    assert.equal(d.mode, 'banners-off');
    assert.deepEqual(names(d), [reason]);
    assert.deepEqual(plain(d.actions), [{ reason, action: 'turn-back-on' }]);
  });
}

// An automatic pause holds in a tab until the tab's next top-level commit after its until
// (spec 5.8 "Expiry", story F6): until is compared with the time the tab's page was
// committed (tab.topCommittedAt), or with now when that is not known.
const autoRec = (until) => ({ 'hackerrank.com': { reason: 'auto-page-locked', since: 1, until } });

test("an auto record whose until passed after the tab's top commit still applies", () => {
  const tab = { unknown: false, needsReload: false, topCommittedAt: now - 1000 };
  for (const until of [now - 999, now - 1, now]) {
    const d = P.decide({ ...base, tab, autoPauses: autoRec(until) });
    assert.deepEqual([d.mode, ...names(d)], ['banners-off', 'auto-page-locked'], `until ${until}`);
    assert.equal(d.reasons[0].until, until);
  }
});

test("an auto record whose until passed before the tab's top commit does not apply", () => {
  const tab = { unknown: false, needsReload: false, topCommittedAt: now - 1000 };
  for (const until of [now - 1000, now - 1001, 1]) {
    assert.equal(P.decide({ ...base, tab, autoPauses: autoRec(until) }).mode, 'active', `until ${until}`);
  }
});

test('with no commit time, until is compared with now', () => {
  for (const tab of [null, { unknown: false, needsReload: false }, { unknown: false, needsReload: false, topCommittedAt: null }]) {
    const label = JSON.stringify(tab);
    assert.equal(P.decide({ ...base, tab, autoPauses: autoRec(now) }).mode, 'active', label);
    assert.equal(P.decide({ ...base, tab, autoPauses: autoRec(now - 1) }).mode, 'active', label);
    assert.equal(P.decide({ ...base, tab, autoPauses: autoRec(now + 1) }).mode, 'banners-off', label);
  }
});

test('a record without until applies', () => {
  const tab = { unknown: false, needsReload: false, topCommittedAt: now - 1000 };
  for (const input of [{}, { tab }]) {
    for (const until of [null, undefined]) {
      const d = P.decide({ ...base, ...input, autoPauses: autoRec(until) });
      assert.equal(d.mode, 'banners-off'); assert.equal(d.reasons[0].until, null);
    }
  }
});

test('cookies-off-by-you is listed while active, for each of its three causes', () => {
  const causes = [
    prefsWith({ autoApply: false }),
    prefsWith({ mode: 'simple', simple: { necessary: true, optional: true } }),
    prefsWith({ mode: 'advanced', categories: { tracking: true, advertising: true, analytics: true } }),
  ];
  for (const prefs of causes) {
    const d = P.decide({ ...base, prefs });
    assert.equal(d.mode, 'active');
    assert.deepEqual(names(d), ['cookies-off-by-you']);
    assert.deepEqual(plain(d.actions), [{ reason: 'cookies-off-by-you', action: 'turn-on' }]);
  }
  const partial = P.decide({ ...base, prefs: prefsWith({ mode: 'advanced', categories: { tracking: true, advertising: false, analytics: false } }) });
  assert.deepEqual(names(partial), []);
});

test('sign-in, local and unknown-tab reasons on their own', () => {
  assert.deepEqual(names(P.decide({ ...base, url: 'https://login.microsoftonline.com/x' })), ['signin-page']);
  assert.deepEqual(names(P.decide({ ...base, topUrl: 'https://id.atlassian.com/', url: 'https://x.com/' })), ['signin-page']);
  assert.deepEqual(names(P.decide({ ...base, topUrl: 'http://localhost:3000/', url: 'http://localhost:3000/' })), ['local-site']);
  const run = P.decide({ ...base, topUrl: 'http://localhost/', url: 'http://localhost/', prefs: prefsWith({ runOnLocalSites: true }) });
  assert.equal(run.mode, 'active');
  assert.deepEqual(names(P.decide({ ...base, tab: { unknown: true } })), ['tab-unknown']);
  assert.deepEqual(names(P.decide({ ...base, tab: { needsReload: true } })), ['needs-reload']);
});

test('an unparsable url does not throw and gives no site-based reason', () => {
  const d = P.decide({ ...base, url: 'http://', pausedSites: ['hackerrank.com'] });
  assert.deepEqual(names(d), ['paused-by-you']); // via the top site only
  assert.doesNotThrow(() => P.decide({ ...base, url: '', topUrl: 'https://', pausedSites: ['x.com'] }));
});

test('every reason has at least one action', () => {
  for (const r of ALL_PHASE1_REASONS) assert.ok(P.ACTIONS[r], r);
});

test('ACTIONS matches the brief table exactly', () => {
  assert.deepEqual(plain(P.ACTIONS), EXPECTED_ACTIONS);
  assert.deepEqual(ALL_PHASE1_REASONS.slice().sort(), Object.keys(EXPECTED_ACTIONS).sort());
});

test('cookieHeld scopes', () => {
  const held = { pausedSites: new Set(['paused.com']), pausedFrameSites: new Set(['tracker.net']), narrowSites: new Set(['unknown.org']), runOnLocalSites: false };
  assert.equal(P.cookieHeld({ domain: '.www.paused.com' }, held), true);
  assert.equal(P.cookieHeld({ domain: 'x.com', partitionKey: { topLevelSite: 'https://paused.com' } }, held), true);
  assert.equal(P.cookieHeld({ domain: '.tracker.net' }, held), true);
  assert.equal(P.cookieHeld({ domain: 'localhost' }, held), true);
  assert.equal(P.cookieHeld({ domain: '.google.com' }, held), true);   // sign-in list parent reach, unchanged from 1.1.2
  assert.equal(P.cookieHeld({ domain: '.ads.example' }, held), false);
  assert.equal(P.cookieHeld({ domain: 'x.com', partitionKey: { topLevelSite: 'https://unknown.org' } }, held), true);
  assert.equal(P.cookieHeld({ domain: '.unknown.org' }, held), true);
  assert.equal(P.cookieHeld({ domain: 'x.com', partitionKey: { topLevelSite: 'http://localhost' } }, held), true);
  assert.equal(P.cookieHeld({ domain: 'x.com', partitionKey: {} }, held), false);
  assert.equal(P.cookieHeld({ domain: 'localhost' }, { ...held, runOnLocalSites: true }), false);
});
