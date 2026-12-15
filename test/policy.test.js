import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/load.js';

const { CookieJarPolicy: P, CookiePrefs } = loadScripts(
  ['vendor/tldts/tldts.bundle.js', 'utils/site.js', 'utils/auth-hosts.generated.js', 'utils/signin-list.js', 'utils/prefs.js', 'utils/policy.js'],
  { URL }, ['CookieJarPolicy', 'CookiePrefs']);

// The 12 reasons of the brief's status table (a fixture, not imported).
const ALL_PHASE1_REASONS = ['active', 'paused-by-you', 'auto-page-covered', 'auto-page-locked', 'signin-page',
  'local-site', 'tab-unknown', 'needs-reload', 'banners-off-by-you', 'cookies-off-by-you', 'not-web', 'no-access'];

// The 8 reasons Phase 2 adds (spec 5.3).
const ALL_PHASE2_REASONS = ['snoozed', 'auto-reloads', 'auto-redirect-loop', 'auto-banner-loop', 'signin-hold',
  'live-session', 'presenting', 'site-banners-off-by-you'];

// Spec 5.9's reason -> actions table, written out by hand (independent of the module).
// signin-page is the listed kind here; a structural one offers not-signing-in instead.
const EXPECTED_ACTIONS = {
  'active': ['something-broken'],
  'snoozed': ['resume-now'],
  'paused-by-you': ['resume'],
  'auto-reloads': ['keep-paused', 'turn-back-on'],
  'auto-redirect-loop': ['keep-paused', 'turn-back-on', 'clear-and-reload'],
  'auto-banner-loop': ['turn-back-on'],
  'auto-page-covered': ['turn-back-on'],
  'auto-page-locked': ['turn-back-on'],
  'signin-page': ['something-broken'],
  'signin-hold': ['not-signing-in'],
  'live-session': ['not-in-call'],
  'presenting': ['turn-back-on-now'],
  'local-site': ['run-on-local-sites'],
  'tab-unknown': ['reload-tab'],
  'needs-reload': ['reload-tab'],
  'banners-off-by-you': ['something-broken'],
  'site-banners-off-by-you': ['turn-back-on'],
  'cookies-off-by-you': ['turn-on'],
  'not-web': ['something-broken'],
  'no-access': ['something-broken'],
};
// The decision's actions for a list of reasons: one entry per action, in the table's order.
const actionsFor = (reasons) => reasons.flatMap((reason) => EXPECTED_ACTIONS[reason].map((action) => ({ reason, action })));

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
const plain = (v) => structuredClone(v); // outer-realm copy for deepEqual; keeps undefined, unlike JSON
const names = (d) => plain(d.reasons.map((r) => r.reason));

test('active with no reasons offers Something broken', () => {
  assert.deepEqual(plain(P.decide(base)),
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
    autoPauses: { localhost: { kind: 'banner', reason: 'auto-page-covered', since: now - 1000, until: now + 60000 } },
    prefs: prefsWith({ autoApply: false, autoConsent: { enabled: false } }),
  });
  const expected = ['needs-reload', 'paused-by-you', 'auto-page-covered', 'tab-unknown', 'local-site',
    'signin-page', 'banners-off-by-you', 'cookies-off-by-you'];
  assert.equal(d.mode, 'stand-down');
  assert.deepEqual(names(d), expected);
  assert.deepEqual(plain(d.reasons.map((r) => r.until)), expected.map((r) => (r === 'auto-page-covered' ? now + 60000 : null)));
  assert.deepEqual(plain(d.actions), actionsFor(expected));
});

for (const reason of ['auto-page-covered', 'auto-page-locked']) {
  test(`${reason} is banners-off, not stand-down; cookies still handled`, () => {
    const d = P.decide({ ...base, autoPauses: { 'hackerrank.com': { kind: 'banner', reason, since: now - 5, until: now + 100 } } });
    assert.equal(d.mode, 'banners-off');
    assert.deepEqual(names(d), [reason]);
    assert.deepEqual(plain(d.actions), [{ reason, action: 'turn-back-on' }]);
  });
}

// An automatic pause holds in a tab until the tab's next top-level commit after its until
// (spec 5.8 "Expiry", story F6): until is compared with the time the tab's page was
// committed (tab.topCommittedAt), or with now when that is not known.
const autoRec = (until) => ({ 'hackerrank.com': { kind: 'banner', reason: 'auto-page-locked', since: 1, until } });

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
  for (const r of [...ALL_PHASE1_REASONS, ...ALL_PHASE2_REASONS]) assert.ok(P.ACTIONS[r].length >= 1, r);
});

test('ACTIONS matches the 5.9 table exactly', () => {
  assert.deepEqual(plain(P.ACTIONS), EXPECTED_ACTIONS);
  assert.deepEqual([...ALL_PHASE1_REASONS, ...ALL_PHASE2_REASONS].sort(), Object.keys(EXPECTED_ACTIONS).sort());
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

// ---- Phase 2 reasons ----

const SITE = 'hackerrank.com';
const standDownRec = (reason, until = now + 100) => ({ [SITE]: { standDown: { reason, since: now - 5, until } } });
const bannersRec = (reason, until = now + 100) => ({ [SITE]: { banners: { reason, since: now - 5, until } } });

test('snoozed stands every frame down until snoozeUntil, right after needs-reload, with resume-now', () => {
  const d = P.decide({ ...base, url: 'https://cdn.other.com/x', snoozeUntil: now + 5000 });
  assert.deepEqual(plain(d), {
    mode: 'stand-down', reasons: [{ reason: 'snoozed', until: now + 5000 }], actions: [{ reason: 'snoozed', action: 'resume-now' }],
  });
  const both = P.decide({ ...base, snoozeUntil: now + 5000, tab: { needsReload: true }, pausedSites: [SITE] });
  assert.deepEqual(names(both), ['needs-reload', 'snoozed', 'paused-by-you']);
  for (const snoozeUntil of [now, now - 1, null, undefined]) {
    assert.deepEqual(plain(P.decide({ ...base, snoozeUntil })), plain(P.decide(base)), `snoozeUntil ${snoozeUntil}`);
  }
});

test('the 5.3 order: needs-reload, snoozed, paused, automatic, unknown, local, sign-in page, sign-in hold, live, presenting, site banners off, banners off, cookies off', () => {
  const ORDER = ['needs-reload', 'snoozed', 'paused-by-you', 'auto-reloads', 'auto-redirect-loop', 'auto-banner-loop',
    'auto-page-covered', 'auto-page-locked', 'tab-unknown', 'local-site', 'signin-page', 'signin-hold', 'live-session',
    'presenting', 'site-banners-off-by-you', 'banners-off-by-you', 'cookies-off-by-you'];
  // A site has one automatic record of each kind, so every pairing of the two kinds is decided.
  for (const standDown of ['auto-reloads', 'auto-redirect-loop']) {
    for (const banners of ['auto-banner-loop', 'auto-page-covered', 'auto-page-locked']) {
      const d = P.decide({
        ...base, topUrl: 'http://localhost/', url: 'https://accounts.google.com/o/oauth2/auth',
        tab: { unknown: true, needsReload: true }, pausedSites: ['localhost'], snoozeUntil: now + 1,
        autoPauses: { localhost: { standDown: { reason: standDown, since: 1, until: now + 2 }, banners: { reason: banners, since: 1, until: now + 3 } } },
        holds: { localhost: { until: now + 4 } }, live: { until: now + 5 }, presenting: { until: now + 6 },
        bannersOffSites: ['localhost'],
        prefs: prefsWith({ autoApply: false, autoConsent: { enabled: false } }),
      });
      const others = ['auto-reloads', 'auto-redirect-loop', 'auto-banner-loop', 'auto-page-covered', 'auto-page-locked']
        .filter((r) => r !== standDown && r !== banners);
      const expected = ORDER.filter((r) => !others.includes(r));
      assert.equal(expected.length, 14);
      assert.equal(d.mode, 'stand-down');
      assert.deepEqual(names(d), expected);
      const untils = { 'snoozed': now + 1, [standDown]: now + 2, [banners]: now + 3, 'signin-hold': now + 4, 'live-session': now + 5, 'presenting': now + 6 };
      assert.deepEqual(plain(d.reasons), expected.map((reason) => ({ reason, until: untils[reason] ?? null })));
      assert.deepEqual(plain(d.actions), actionsFor(expected));
    }
  }
});

test('auto-reloads and auto-redirect-loop stand down; auto-banner-loop, presenting and site-banners-off-by-you are banners-off', () => {
  const modeAndNames = (over) => { const d = P.decide({ ...base, ...over }); return [d.mode, ...names(d)]; };
  assert.deepEqual(modeAndNames({ autoPauses: standDownRec('auto-reloads') }), ['stand-down', 'auto-reloads']);
  assert.deepEqual(modeAndNames({ autoPauses: standDownRec('auto-redirect-loop') }), ['stand-down', 'auto-redirect-loop']);
  assert.deepEqual(modeAndNames({ autoPauses: bannersRec('auto-banner-loop') }), ['banners-off', 'auto-banner-loop']);
  assert.deepEqual(modeAndNames({ presenting: { until: null } }), ['banners-off', 'presenting']);
  assert.deepEqual(modeAndNames({ bannersOffSites: [SITE] }), ['banners-off', 'site-banners-off-by-you']);
  // The frame's own site counts too; another site's does not.
  assert.deepEqual(modeAndNames({ url: 'https://cdn.other.com/x', bannersOffSites: ['other.com'] }), ['banners-off', 'site-banners-off-by-you']);
  assert.deepEqual(modeAndNames({ bannersOffSites: ['other.com'] }), ['active']);
  // A reason filed under the wrong kind is not a reason.
  assert.deepEqual(modeAndNames({ autoPauses: standDownRec('auto-page-covered') }), ['active']);
  assert.deepEqual(modeAndNames({ autoPauses: bannersRec('auto-reloads') }), ['active']);
  // An automatic record is for the top site only.
  assert.deepEqual(modeAndNames({ url: 'https://cdn.other.com/x', autoPauses: { 'other.com': { standDown: { reason: 'auto-reloads', since: 1, until: null } } } }), ['active']);
  // It ends at the tab's first top commit after its until, as in Phase 1.
  const tab = { topCommittedAt: now - 1000 };
  assert.deepEqual(modeAndNames({ tab, autoPauses: standDownRec('auto-reloads', now - 999) }), ['stand-down', 'auto-reloads']);
  assert.deepEqual(modeAndNames({ tab, autoPauses: standDownRec('auto-reloads', now - 1000) }), ['active']);
  assert.deepEqual(modeAndNames({ autoPauses: standDownRec('auto-reloads', now) }), ['active']);
});

test('both automatic kinds at once list both reasons; an open-ended record (until null) applies until turned back on', () => {
  const autoPauses = { [SITE]: {
    standDown: { reason: 'auto-reloads', since: 1, until: null, repeat: true },
    banners: { reason: 'auto-page-covered', since: 2, until: now + 100 },
  } };
  for (const tab of [null, { topCommittedAt: now + 99 }]) {
    const d = P.decide({ ...base, tab, autoPauses });
    assert.equal(d.mode, 'stand-down');
    assert.deepEqual(plain(d.reasons), [{ reason: 'auto-reloads', until: null }, { reason: 'auto-page-covered', until: now + 100 }]);
    assert.deepEqual(plain(d.actions), actionsFor(['auto-reloads', 'auto-page-covered']));
  }
  // Long after the timed record ended, the open-ended one still applies.
  const later = P.decide({ ...base, now: now * 1000, tab: { topCommittedAt: now * 999 }, autoPauses });
  assert.deepEqual(plain(later.reasons), [{ reason: 'auto-reloads', until: null }]);
});

test("Phase 1's { kind: 'banner' } record reads as a banners pause", () => {
  for (const reason of ['auto-page-covered', 'auto-page-locked']) {
    const d = P.decide({ ...base, autoPauses: { [SITE]: { kind: 'banner', reason, since: now - 5, until: now + 100 } } });
    assert.deepEqual(plain(d), { mode: 'banners-off', reasons: [{ reason, until: now + 100 }], actions: [{ reason, action: 'turn-back-on' }] });
  }
});

test('signin-page: a listed provider page offers something-broken, a structural one not-signing-in; suppression hides only the structural kind', () => {
  const listedUrl = 'https://accounts.google.com/o/oauth2/auth';
  const suppressed = { [SITE]: { signin: now + 1 } };
  const listed = P.decide({ ...base, url: listedUrl });
  assert.deepEqual(plain(listed), {
    mode: 'stand-down', reasons: [{ reason: 'signin-page', until: null }], actions: [{ reason: 'signin-page', action: 'something-broken' }],
  });
  const structural = P.decide({ ...base, structuralSignin: true });
  assert.equal(structural.mode, 'stand-down');
  assert.deepEqual(plain(structural.reasons), [{ reason: 'signin-page', until: null, structural: true }]);
  assert.deepEqual(plain(structural.actions), [{ reason: 'signin-page', action: 'not-signing-in' }]);
  // A listed page stays listed whatever the URL's shape, and whatever was suppressed.
  for (const over of [{ structuralSignin: true }, { holdSuppress: suppressed }, { structuralSignin: true, holdSuppress: suppressed }]) {
    assert.deepEqual(plain(P.decide({ ...base, url: listedUrl, ...over })), plain(listed), JSON.stringify(over));
  }
  assert.deepEqual(plain(P.decide({ ...base, topUrl: 'https://id.atlassian.com/', url: 'https://x.com/', structuralSignin: true }).actions),
    [{ reason: 'signin-page', action: 'something-broken' }]);
  // Suppression hides the structural kind, for the top site and until it ends.
  assert.equal(P.decide({ ...base, structuralSignin: true, holdSuppress: suppressed }).mode, 'active');
  assert.deepEqual(names(P.decide({ ...base, structuralSignin: true, holdSuppress: { [SITE]: { signin: now } } })), ['signin-page']);
  assert.deepEqual(names(P.decide({ ...base, structuralSignin: true, holdSuppress: { [SITE]: { live: now + 1 } } })), ['signin-page']);
  assert.deepEqual(names(P.decide({ ...base, structuralSignin: true, holdSuppress: { 'other.com': { signin: now + 1 } } })), ['signin-page']);
  assert.equal(P.decide({ ...base, structuralSignin: false }).mode, 'active');
});

test('signin-hold, live-session and presenting apply until their until; live and presenting with until null are active', () => {
  const one = (over) => plain(P.decide({ ...base, ...over }));
  const standsDown = (reason, until, action) => ({ mode: 'stand-down', reasons: [{ reason, until }], actions: [{ reason, action }] });
  const active = one({});

  assert.deepEqual(one({ holds: { [SITE]: { until: now + 1 } } }), standsDown('signin-hold', now + 1, 'not-signing-in'));
  assert.deepEqual(one({ holds: { [SITE]: { until: now } } }), active);
  assert.deepEqual(one({ holds: { 'other.com': { until: now + 1 } } }), active);
  // A hold is for the top site: the frame's site alone holds nothing.
  assert.deepEqual(one({ url: 'https://cdn.other.com/x', holds: { 'other.com': { until: now + 1 } } }), active);
  assert.deepEqual(one({ url: 'https://cdn.other.com/x', holds: { [SITE]: { until: now + 1 } } }), standsDown('signin-hold', now + 1, 'not-signing-in'));
  assert.deepEqual(one({ holds: { [SITE]: { until: now + 1 } }, holdSuppress: { [SITE]: { signin: now + 1 } } }), active);
  assert.deepEqual(one({ holds: { [SITE]: { until: now + 1 } }, holdSuppress: { [SITE]: { signin: now, live: now + 1 } } }),
    standsDown('signin-hold', now + 1, 'not-signing-in'));

  assert.deepEqual(one({ live: { until: null } }), standsDown('live-session', null, 'not-in-call'));
  assert.deepEqual(one({ live: { until: now + 1 } }), standsDown('live-session', now + 1, 'not-in-call'));
  assert.deepEqual(one({ live: { until: now } }), active);
  assert.deepEqual(one({ live: null }), active);
  assert.deepEqual(one({ live: { until: null }, holdSuppress: { [SITE]: { live: now + 1 } } }), active);
  assert.deepEqual(one({ live: { until: null }, holdSuppress: { [SITE]: { signin: now + 1, live: now } } }), standsDown('live-session', null, 'not-in-call'));

  const presenting = (until) => ({ mode: 'banners-off', reasons: [{ reason: 'presenting', until }], actions: [{ reason: 'presenting', action: 'turn-back-on-now' }] });
  assert.deepEqual(one({ presenting: { until: null } }), presenting(null));
  assert.deepEqual(one({ presenting: { until: now + 1 } }), presenting(now + 1));
  assert.deepEqual(one({ presenting: { until: now } }), active);
  assert.deepEqual(one({ presenting: null }), active);
  // Nothing suppresses presenting: only its own signal ends it.
  assert.deepEqual(one({ presenting: { until: null }, holdSuppress: { [SITE]: { signin: now + 1, live: now + 1 } } }), presenting(null));
});

test('auto-redirect-loop offers keep-paused, turn-back-on and clear-and-reload, in that order', () => {
  const d = P.decide({ ...base, autoPauses: standDownRec('auto-redirect-loop') });
  assert.deepEqual(plain(d.actions), [
    { reason: 'auto-redirect-loop', action: 'keep-paused' },
    { reason: 'auto-redirect-loop', action: 'turn-back-on' },
    { reason: 'auto-redirect-loop', action: 'clear-and-reload' },
  ]);
  assert.deepEqual(plain(P.decide({ ...base, autoPauses: standDownRec('auto-reloads') }).actions), [
    { reason: 'auto-reloads', action: 'keep-paused' },
    { reason: 'auto-reloads', action: 'turn-back-on' },
  ]);
});

test('cookieHeld: a snooze holds every cookie', () => {
  const held = { pausedSites: new Set(), pausedFrameSites: new Set(), narrowSites: new Set(), runOnLocalSites: true };
  const cookies = [{ domain: '.ads.example' }, { domain: 'x.com', partitionKey: { topLevelSite: 'https://y.org' } }, { domain: '' }, {}];
  for (const cookie of cookies) {
    assert.equal(P.cookieHeld(cookie, held), false, JSON.stringify(cookie));
    assert.equal(P.cookieHeld(cookie, { ...held, snoozed: false }), false, JSON.stringify(cookie));
    assert.equal(P.cookieHeld(cookie, { ...held, snoozed: true }), true, JSON.stringify(cookie));
  }
});

test('a missing or NaN now keeps every timed record applying', () => {
  const { now: _dropped, ...noNow } = base;
  for (const input of [noNow, { ...base, now: undefined }, { ...base, now: NaN }, { ...base, now: null }, { ...base, now: Infinity }]) {
    const label = `now ${input.now}`;
    const d = P.decide({
      ...input, snoozeUntil: 5, holds: { [SITE]: { until: 5 } }, live: { until: 5 }, presenting: { until: 5 },
      autoPauses: { [SITE]: { standDown: { reason: 'auto-reloads', since: 1, until: 5 }, banners: { reason: 'auto-banner-loop', since: 1, until: 5 } } },
    });
    assert.deepEqual(plain(d.reasons), ['snoozed', 'auto-reloads', 'auto-banner-loop', 'signin-hold', 'live-session', 'presenting']
      .map((reason) => ({ reason, until: 5 })), label);
    const phase1 = P.decide({ ...input, autoPauses: { [SITE]: { kind: 'banner', reason: 'auto-page-locked', since: 1, until: 5 } } });
    assert.deepEqual(names(phase1), ['auto-page-locked'], label);
    // With no time to compare, a suppression is not known to hold either: the hold stays.
    const suppressed = P.decide({ ...input, holds: { [SITE]: { until: 5 } }, live: { until: null }, structuralSignin: true,
      holdSuppress: { [SITE]: { signin: 5, live: 5 } } });
    assert.deepEqual(names(suppressed), ['signin-page', 'signin-hold', 'live-session'], label);
  }
});

test('ACTIONS and each of its arrays are frozen', () => {
  assert.equal(Object.isFrozen(P.ACTIONS), true);
  for (const [reason, actions] of Object.entries(P.ACTIONS)) {
    assert.equal(Array.isArray(actions), true, reason);
    assert.equal(Object.isFrozen(actions), true, reason);
  }
  assert.throws(() => P.ACTIONS.active.push('resume'), (e) => e.name === 'TypeError'); // the module realm's TypeError
  // A decision's actions are its own: changing them changes no later decision.
  const first = P.decide(base);
  first.actions[0].action = 'resume';
  first.actions.push({ reason: 'active', action: 'turn-on' });
  assert.deepEqual(plain(P.decide(base).actions), [{ reason: 'active', action: 'something-broken' }]);
});

test('pausedSites may be an array or a Set, in decide and in cookieHeld', () => {
  for (const pausedSites of [[SITE], new Set([SITE])]) {
    const d = P.decide({ ...base, pausedSites });
    assert.deepEqual([d.mode, ...names(d)], ['stand-down', 'paused-by-you']);
    const frame = P.decide({ ...base, topUrl: 'https://x.com/', url: 'https://www.hackerrank.com/f', pausedSites });
    assert.deepEqual(names(frame), ['paused-by-you']);
  }
  for (const none of [[], new Set(), undefined]) assert.equal(P.decide({ ...base, pausedSites: none }).mode, 'active');
  assert.deepEqual(names(P.decide({ ...base, bannersOffSites: new Set([SITE]) })), ['site-banners-off-by-you']);

  const sets = { pausedSites: new Set(['paused.com']), pausedFrameSites: new Set(['tracker.net']), narrowSites: new Set(['unknown.org']), runOnLocalSites: true };
  const arrays = { pausedSites: ['paused.com'], pausedFrameSites: ['tracker.net'], narrowSites: ['unknown.org'], runOnLocalSites: true };
  for (const held of [sets, arrays]) {
    assert.equal(P.cookieHeld({ domain: '.www.paused.com' }, held), true);
    assert.equal(P.cookieHeld({ domain: 'x.com', partitionKey: { topLevelSite: 'https://paused.com' } }, held), true);
    assert.equal(P.cookieHeld({ domain: '.tracker.net' }, held), true);
    assert.equal(P.cookieHeld({ domain: '.unknown.org' }, held), true);
    assert.equal(P.cookieHeld({ domain: 'x.com', partitionKey: { topLevelSite: 'https://unknown.org' } }, held), true);
    assert.equal(P.cookieHeld({ domain: '.ads.example' }, held), false);
  }
});

test('settingsReasons: the settings reasons from the preferences alone, as decide gives them for a web page', () => {
  const cases = [
    [prefsWith(), []],
    [prefsWith({ autoConsent: { enabled: false } }), ['banners-off-by-you']],
    [prefsWith({ autoApply: false }), ['cookies-off-by-you']],
    [prefsWith({ autoConsent: { enabled: false }, autoApply: false }), ['banners-off-by-you', 'cookies-off-by-you']],
  ];
  for (const [prefs, expected] of cases) {
    assert.deepEqual(plain(P.settingsReasons(prefs)), expected);
    const fromDecide = names(P.decide({ ...base, prefs })).filter((r) => r === 'banners-off-by-you' || r === 'cookies-off-by-you');
    assert.deepEqual(plain(P.settingsReasons(prefs)), fromDecide);
  }
});
