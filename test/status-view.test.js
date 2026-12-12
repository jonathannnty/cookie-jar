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
const view = (s, o = {}) => V.forPopup(s, { keptPaused: new Set(), handles: () => true, now: NOW, ...o });
const answered = { kind: 'answered', at: new Date(2026, 11, 12, 9, 0).getTime(), platform: 'x', action: 'choose-again' };

test('forPopup: the first reason that is not a setting shows, with at most two buttons, main first, and More for the one left out', () => {
  const v = view(status(['auto-redirect-loop']));
  assert.equal(v.reason, 'auto-redirect-loop');
  assert.deepEqual(Array.from(v.actions), ['keep-paused', 'turn-back-on']);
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

test('forPopup: Keep paused, once clicked, goes and does not count toward More', () => {
  const v = view(status(['auto-reloads']), { keptPaused: new Set(['auto-reloads']) });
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
  assert.deepEqual(Array.from(some.actions), ['keep-paused']);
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
      const all = Array.from(P.ACTIONS[expected]).filter((x) => x !== 'something-broken');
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
