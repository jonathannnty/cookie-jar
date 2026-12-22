import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/load.js';

const { CookieJarPolicy: P, CookieJarStatus: S, CookieJarStatusView: V } = loadScripts(
  ['utils/policy.js', 'utils/status-copy.js', 'utils/status-view.js'],
  { URL }, ['CookieJarPolicy', 'CookieJarStatus', 'CookieJarStatusView']);

const NOW = new Date(2026, 11, 12, 10, 0).getTime();
// The policy's order, written by hand (spec 5.1).
const ORDER = ['needs-reload', 'snoozed', 'paused-by-you', 'auto-reloads', 'auto-redirect-loop', 'auto-banner-loop',
  'auto-page-covered', 'auto-page-locked', 'tab-unknown', 'local-site', 'signin-page', 'signin-hold', 'live-session',
  'presenting', 'site-banners-off-by-you', 'banners-off-by-you', 'cookies-off-by-you'];
const SETTINGS = ['banners-off-by-you', 'cookies-off-by-you'];

const status = (reasons, extra = {}) => ({
  site: 'zara.com', url: 'https://zara.com/', incognito: false, mode: 'paused', paused: true, split: false, notes: [],
  reasons: reasons.map((reason) => ({ reason, until: null })),
  actions: reasons.flatMap((reason) => P.ACTIONS[reason].map((action) => ({ reason, action }))),
  ...extra,
});
const view = (s, o = {}) => V.forPopup(s, { handles: () => true, now: NOW, ...o });
const answered = { kind: 'answered', at: new Date(2026, 11, 12, 9, 0).getTime(), platform: 'x', action: 'choose-again' };

test('forPopup: the first reason that is not a setting shows, with at most two buttons, and More for the one left out', () => {
  const v = view(status(['auto-redirect-loop']));
  assert.equal(v.reason, 'auto-redirect-loop');
  // Turn back on alone: Keep paused is never offered, and Clear and reload waits for More.
  assert.deepEqual(Array.from(v.actions), ['turn-back-on']);
  assert.equal(v.text, 'Paused here: site kept redirecting');
  assert.equal(v.more, true);
  assert.equal(v.mode, 'paused');
});

test("forPopup: in the owner's state a paused site shows alone with its note, and no More", () => {
  const v = view(status(['paused-by-you', 'banners-off-by-you', 'cookies-off-by-you'], { notes: [answered] }));
  assert.equal(v.text, 'Paused on zara.com');
  assert.deepEqual(Array.from(v.actions), ['resume']);
  assert.equal(v.note.text, 'Cookie Jar answered the banner here (rejected, 12 Dec)');
  assert.equal(v.note.fullText, v.note.text);
  assert.equal(v.note.note, answered);
  assert.equal(v.more, false);
});

test('forPopup: the settings reasons alone give "Active here" with the decision\'s mode, no buttons, no More', () => {
  const s = status(['banners-off-by-you', 'cookies-off-by-you'], { mode: 'banners-off', paused: false });
  const v = view(s);
  assert.equal(v.reason, 'active');
  assert.equal(v.text, 'Active here');
  assert.equal(v.mode, 'banners-off');
  assert.deepEqual(Array.from(v.actions), []);
  assert.equal(v.note, null);
  assert.equal(v.more, false);
  assert.equal(view(status([])).text, 'Active here');
});

test('forPopup: another reason, a second note, or an action left out shows More', () => {
  assert.equal(view(status(['paused-by-you', 'live-session'])).more, true);
  assert.equal(view(status(['paused-by-you'], { notes: [answered, { kind: 'no-banner-back' }] })).more, true);
  assert.equal(view(status(['auto-redirect-loop'])).more, true);
  // A note with no words is not a note.
  const v = view(status(['paused-by-you'], { notes: [{ kind: 'left-alone', why: 'nope' }, answered, { kind: 'left-alone', why: 'nope' }] }));
  assert.equal(v.note.note, answered);
  assert.equal(v.more, false);
});

// 2026-12-22, the owner's request: an automatic pause shows one button. Keep paused, which
// the worker still offers, is never a button and never counts toward More.
test('forPopup: an automatic pause for reloads offers Turn back on alone, and no More', () => {
  const s = status(['auto-reloads']);
  assert.deepEqual(s.actions.map((a) => a.action), ['keep-paused', 'turn-back-on'], 'the worker offers Keep paused');
  const v = view(s);
  assert.deepEqual(Array.from(v.actions), ['turn-back-on']);
  assert.equal(v.more, false);
});

test('forPopup: Something broken? and an action the page cannot run are never buttons and never show More', () => {
  const quiet = view(status(['active']));
  assert.deepEqual(Array.from(quiet.actions), []);
  assert.equal(quiet.more, false);
  const noReload = view(status(['tab-unknown']), { handles: (a) => a !== 'reload-tab' });
  assert.deepEqual(Array.from(noReload.actions), []);
  assert.equal(noReload.more, false);
  // Turn back on cannot run: it is no button and no More. Clear and reload is never a button, but it counts.
  const some = view(status(['auto-redirect-loop']), { handles: (a) => a !== 'turn-back-on' });
  assert.deepEqual(Array.from(some.actions), []);
  assert.equal(some.more, true);
});

test('forPopup: for every pair of reasons, the first that is not a setting shows, with More', () => {
  let pairs = 0;
  for (let i = 0; i < ORDER.length; i++) {
    for (let j = i + 1; j < ORDER.length; j++) {
      const [a, b] = [ORDER[i], ORDER[j]];
      const v = view(status([a, b]));
      const first = SETTINGS.includes(a) ? b : a;
      const expected = SETTINGS.includes(first) ? 'active' : first;
      assert.equal(v.reason, expected, `${a} + ${b}`);
      const all = Array.from(P.ACTIONS[expected]).filter((x) => x !== 'something-broken' && x !== 'keep-paused');
      const want = all.filter((x) => x !== 'clear-and-reload');
      assert.deepEqual(Array.from(v.actions), want.slice(0, 2), `${a} + ${b}`);
      const otherNonSetting = !SETTINGS.includes(a) && !SETTINGS.includes(b);
      assert.equal(v.more, otherNonSetting || all.length > want.slice(0, 2).length, `${a} + ${b}`);
      pairs++;
    }
  }
  assert.equal(pairs, 136);
});

test('forPopup: in incognito the text ends " (incognito)"', () => {
  const v = view(status(['paused-by-you'], { incognito: true }));
  assert.equal(v.text, 'Paused on zara.com (incognito)');
  assert.equal(v.fullText, v.text);
});

test('forPopup: a 63-character site is shortened in text, and fullText keeps it', () => {
  const site = 'a'.repeat(30) + 'b'.repeat(28) + '.test';
  const v = view(status(['paused-by-you'], { site }));
  assert.equal(v.text, `Paused on ${S.shortSite(site)}`);
  assert.equal(v.fullText, `Paused on ${site}`);
});

test('forPopup: shorten gives the form of the site the text and the Also holding note draw; fullText keeps every name whole', () => {
  const shorten = (site) => `${site.slice(0, 2)}…`;
  const v = view(status(['paused-by-you'], { notes: [{ kind: 'also-holding', sites: ['alpha.test', 'beta.test', 'gamma.test'] }] }), { shorten });
  assert.equal(v.text, 'Paused on za…');
  assert.equal(v.fullText, 'Paused on zara.com');
  assert.equal(v.note.text, 'Also holding: al…, be… and 1 more');
  assert.equal(v.note.fullText, 'Also holding: alpha.test, beta.test, gamma.test');
});

test('forPopup: Also holding with five sites shows two and "and 3 more", and fullText names all five', () => {
  const sites = ['a.test', 'b.test', 'c.test', 'd.test', 'e.test'];
  const v = view(status(['paused-by-you'], { notes: [{ kind: 'also-holding', sites }] }));
  assert.equal(v.note.text, 'Also holding: a.test, b.test and 3 more');
  assert.equal(v.note.fullText, 'Also holding: a.test, b.test, c.test, d.test, e.test');
});

test('forPopup: the end time of a snooze uses now', () => {
  const s = status(['snoozed']);
  s.reasons[0].until = new Date(2026, 11, 12, 14, 32).getTime();
  assert.equal(view(s).text, 'Snoozed everywhere until 14:32');
});

const site = (s, settings = [], o = {}) => V.forSite(s, settings, { handles: () => true, now: NOW, ...o });
const labels = (r) => r.actions.map((a) => a.label);

test('forSite: every reason, top first, in its full words, with all its buttons but Keep paused and Something broken?', () => {
  const s = status(['paused-by-you', 'auto-redirect-loop', 'banners-off-by-you', 'cookies-off-by-you']);
  const v = site(s, SETTINGS);
  assert.equal(v.site, 'zara.com');
  assert.deepEqual(v.reasons.map((r) => r.reason), ['paused-by-you', 'auto-redirect-loop']);
  assert.equal(v.reasons[0].text, 'Paused on zara.com');
  assert.deepEqual(labels(v.reasons[0]), ['Resume']);
  assert.equal(v.reasons[1].text, 'This site broke while Cookie Jar was on: site kept redirecting');
  assert.deepEqual(labels(v.reasons[1]), ['Turn back on', "Clear this site's cookies and reload (signs you out)"]);
});

test('forSite: a button that would do what one above it does shows only there', () => {
  const s = status(['signin-page', 'signin-hold']);
  s.reasons[0].structural = true;
  s.actions = [{ reason: 'signin-page', action: 'not-signing-in' }, { reason: 'signin-hold', action: 'not-signing-in' }];
  const v = site(s);
  assert.deepEqual(labels(v.reasons[0]), ['Not signing in? Turn back on here']);
  assert.deepEqual(labels(v.reasons[1]), []);
});

test('forSite: Your settings lists each settings line with Turn on', () => {
  const v = site(status(['banners-off-by-you', 'cookies-off-by-you']), SETTINGS);
  assert.deepEqual(JSON.parse(JSON.stringify(v.settings)), [
    { reason: 'banners-off-by-you', text: 'Banners left to you on all sites', action: { action: 'banners-on', label: 'Turn on' } },
    { reason: 'cookies-off-by-you', text: 'Trackers are not deleted on any site (your settings)', action: { action: 'turn-on', label: 'Turn on' } },
  ]);
});

test('forSite: every note in full, with Choose again on the answered note', () => {
  const four = { kind: 'also-holding', sites: ['a.com', 'b.com', 'c.com', 'd.com'] };
  const v = site(status(['paused-by-you'], { notes: [answered, four, { kind: 'no-banner-back' }, { kind: 'nonsense' }] }));
  assert.equal(v.notes.length, 3);
  assert.equal(v.notes[0].text, 'Cookie Jar answered the banner here (rejected, 12 Dec)');
  assert.deepEqual(JSON.parse(JSON.stringify(v.notes[0].action)), { action: 'choose-again', label: S.actionLabel('choose-again') });
  assert.equal(v.notes[1].text, 'Also holding: a.com, b.com, c.com, d.com');
  assert.equal(v.notes[1].action, null);
  // An action the page cannot handle is left out.
  const none = site(status(['paused-by-you'], { notes: [answered] }), [], { handles: () => false });
  assert.equal(none.notes[0].action, null);
});

// task-8-additions item 3: a reply missing actions or notes is read as having none.
test('forSite: a reply without actions or notes draws its reasons, and Keep paused and Something broken? never show', () => {
  const s = status(['auto-redirect-loop']);
  s.actions.push({ reason: 'auto-redirect-loop', action: 'something-broken' });
  assert.deepEqual(s.actions.map((a) => a.action), ['keep-paused', 'turn-back-on', 'clear-and-reload', 'something-broken']);
  const v = site(s);
  assert.deepEqual(labels(v.reasons[0]), ['Turn back on', "Clear this site's cookies and reload (signs you out)"]);

  const bare = status(['paused-by-you', 'auto-redirect-loop']);
  delete bare.actions;
  delete bare.notes;
  const b = site(bare, SETTINGS);
  assert.deepEqual(JSON.parse(JSON.stringify(b.reasons)), [
    { reason: 'paused-by-you', text: 'Paused on zara.com', actions: [] },
    { reason: 'auto-redirect-loop', text: 'This site broke while Cookie Jar was on: site kept redirecting', actions: [] },
  ]);
  assert.deepEqual(Array.from(b.notes), []);
  assert.equal(b.settings.length, 2);
});

test('forSite: with no status, only Your settings', () => {
  const v = site(null, SETTINGS);
  assert.equal(v.site, null);
  assert.deepEqual(Array.from(v.reasons), []);
  assert.deepEqual(Array.from(v.notes), []);
  assert.equal(v.settings.length, 2);
});

test('forSite: with no reason that applies, "Active here" with no button', () => {
  for (const s of [status([]), status(['banners-off-by-you'])]) {
    const v = site(s);
    assert.deepEqual(JSON.parse(JSON.stringify(v.reasons)), [{ reason: 'active', text: 'Active here', actions: [] }]);
  }
});

test('forSite: in incognito the full words keep " (this incognito session)"', () => {
  const v = site(status(['paused-by-you'], { incognito: true }));
  assert.equal(v.reasons[0].text, 'Paused on zara.com (this incognito session)');
});

test('SITE_KEYS: the This site card and the paused list follow the popup\'s keys, the breakage records, the sign-in holds and their suppressions, and the live states, each once', () => {
  const keys = Array.from(V.SITE_KEYS);
  for (const key of [...V.FOLLOWED_KEYS, 'breakage', 'holds', 'holdSuppress', 'live']) assert.ok(keys.includes(key), key);
  assert.equal(new Set(keys).size, keys.length);
  // What the paused list followed before the card shared its keys.
  for (const key of ['pausedDomains', 'unsyncedPauses', 'unsyncedBannersOff', 'autoPauses']) assert.ok(keys.includes(key), key);
});

test('recordChanged: a change to the session tab record of that tab, and nothing else', () => {
  const tabs = (oldValue, newValue) => ({ tabs: { oldValue, newValue } });
  const waiting = { docs: {}, topDocumentId: null };
  const ready = { docs: { d1: { contentReady: true } }, topDocumentId: 'd1' };
  assert.equal(V.recordChanged(tabs({ 7: waiting }, { 7: ready }), 'session', 7), true);
  assert.equal(V.recordChanged(tabs(undefined, { 7: ready }), 'session', 7), true, 'a record that appears');
  assert.equal(V.recordChanged(tabs({ 7: ready }, {}), 'session', 7), true, 'a record that goes');
  assert.equal(V.recordChanged(tabs({ 7: ready, 8: waiting }, { 7: ready, 8: ready }), 'session', 7), false, 'another tab\'s');
  assert.equal(V.recordChanged(tabs({ 7: ready }, { 7: { ...ready } }), 'session', 7), false, 'the same record');
  assert.equal(V.recordChanged(tabs({ 7: waiting }, { 7: ready }), 'local', 7), false, 'another area');
  assert.equal(V.recordChanged({ live: { newValue: {} } }, 'session', 7), false, 'another key');
});
