import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/load.js';

const { CookieJarPolicy: P, CookieJarStatus: S } = loadScripts(
  ['vendor/tldts/tldts.bundle.js', 'utils/site.js', 'utils/auth-hosts.generated.js', 'utils/signin-list.js', 'utils/policy.js', 'utils/status-copy.js'],
  { URL }, ['CookieJarPolicy', 'CookieJarStatus']);

const TEXT = {
  'active': 'Active here',
  'paused-by-you': 'Paused on hackerrank.com',
  'auto-page-covered': 'Banner handling off here: page looked blocked',
  'auto-page-locked': 'Banner handling off here: page could not scroll',
  'signin-page': 'Sign-in page: Cookie Jar stays out of the way',
  'local-site': 'Local site: Cookie Jar stays out of the way',
  'tab-unknown': 'Cookie Jar just updated: waiting for this tab',
  'needs-reload': 'Reload this tab to finish updating Cookie Jar',
  'banners-off-by-you': 'Active here (banners left to you on all sites)',
  'cookies-off-by-you': 'Trackers are not deleted on any site (your settings)',
  'not-web': "Cookie Jar doesn't run on this page",
  'no-access': 'Cookie Jar has no access to this page',
};
// Expected action label per reason, written by hand (independent of the module's ACTIONS).
const LABEL_FOR_REASON = {
  'active': 'Something broken?', 'paused-by-you': 'Resume', 'auto-page-covered': 'Turn back on',
  'auto-page-locked': 'Turn back on', 'signin-page': 'Something broken?', 'local-site': 'Run on local sites',
  'tab-unknown': 'Reload this tab', 'needs-reload': 'Reload this tab', 'banners-off-by-you': 'Something broken?',
  'cookies-off-by-you': 'Turn on', 'not-web': 'Something broken?', 'no-access': 'Something broken?',
};

test('every Phase 1 reason maps to text and its action label', () => {
  assert.equal(Object.keys(TEXT).length, 12);
  for (const [reason, text] of Object.entries(TEXT)) {
    assert.equal(S.text(reason, { site: 'hackerrank.com', incognito: false }), text, reason);
    assert.deepEqual(Array.from(P.ACTIONS[reason], S.actionLabel), [LABEL_FOR_REASON[reason]], reason);
  }
});

test('incognito suffix only on record-based reasons', () => {
  const suffixed = ['paused-by-you', 'auto-page-covered', 'auto-page-locked'];
  for (const [reason, text] of Object.entries(TEXT)) {
    const got = S.text(reason, { site: 'hackerrank.com', incognito: true });
    assert.equal(got, suffixed.includes(reason) ? text + ' (this incognito session)' : text, reason);
  }
});

test('noteText rows', () => {
  assert.equal(S.noteText({ kind: 'left-alone', why: 'typing' }), 'Banner left alone: you were typing');
  assert.equal(S.noteText({ kind: 'left-alone', why: 'paused' }), 'Banner left alone: you paused this site');
  assert.equal(S.noteText({ kind: 'also-holding', sites: ['a.com', 'b.org'] }), 'Also holding: a.com, b.org');
  assert.equal(S.noteText({ kind: 'incognito-reset' }), 'Pauses made in this incognito session were reset when Cookie Jar restarted');
});

test('banners left to you: the long form alone, the short form beside any other reason', () => {
  const url = 'https://hackerrank.com/';
  // The status line's texts for a decision, as the popup asks for them: each says
  // whether other reasons show beside it.
  const lines = ({ pausedSites = [], optional = false }) => {
    const { reasons } = P.decide({
      url, topUrl: url, now: 0, tab: null, access: 'ok', autoPauses: {}, pausedSites,
      prefs: { mode: 'simple', autoApply: true, simple: { optional }, autoConsent: { enabled: false } },
    });
    return Array.from(reasons, (r) => S.text(r.reason, { site: 'hackerrank.com', others: reasons.length > 1 }));
  };
  assert.deepEqual(lines({}), ['Active here (banners left to you on all sites)']);
  assert.deepEqual(lines({ pausedSites: ['hackerrank.com'] }), ['Paused on hackerrank.com', 'Banners left to you on all sites']);
  assert.deepEqual(lines({ optional: true }), ['Banners left to you on all sites', 'Trackers are not deleted on any site (your settings)']);
  // A caller that says nothing about other reasons gets the text for a reason shown alone.
  assert.equal(S.text('banners-off-by-you'), 'Active here (banners left to you on all sites)');
});

// ---- Phase 2 ----

const SITE = 'hackerrank.com';
const at = (day, hour, minute) => new Date(2026, 11, day, hour, minute).getTime(); // local time, December 2026
const NOW = at(7, 13, 5);         // Monday 7 December 2026, 13:05
const UNTIL = at(7, 14, 32);
// Spec 5.9's texts for the reasons Phase 2 adds, written out by hand.
const TEXT2 = {
  'snoozed': 'Snoozed everywhere until 14:32',
  'auto-reloads': 'This site broke while Cookie Jar was on: page reloaded repeatedly',
  'auto-redirect-loop': 'This site broke while Cookie Jar was on: site kept redirecting',
  'auto-banner-loop': 'Banner handling off here: banner kept returning',
  'signin-hold': 'Signing in: standing down until 14:32',
  'live-session': 'Call or fullscreen: holding still',
  'presenting': 'Presenting or full screen: holding still in every tab',
  'site-banners-off-by-you': 'Banners left to you on this site',
};
// Spec 5.9's action labels per reason, in its order.
const LABELS_FOR_REASON2 = {
  'snoozed': ['Resume now'],
  'auto-reloads': ['Keep paused', 'Turn back on'],
  'auto-redirect-loop': ['Keep paused', 'Turn back on', "Clear this site's cookies and reload (signs you out)"],
  'auto-banner-loop': ['Turn back on'],
  'signin-hold': ['Not signing in? Turn back on here'],
  'live-session': ['Not in a call? Turn back on here'],
  'presenting': ['Turn back on now'],
  'site-banners-off-by-you': ['Turn back on'],
};

test('every Phase 2 reason has its 5.9 text; snoozed and signin-hold show the end time', () => {
  assert.equal(Object.keys(TEXT2).length, 8);
  for (const [reason, text] of Object.entries(TEXT2)) {
    assert.equal(S.text(reason, { site: SITE, incognito: false, until: UNTIL, now: NOW }), text, reason);
    assert.deepEqual(Array.from(P.ACTIONS[reason], S.actionLabel), LABELS_FOR_REASON2[reason], reason);
  }
  assert.equal(S.text('snoozed', { until: at(8, 6, 0), now: NOW }), 'Snoozed everywhere until Tue 06:00');
  assert.equal(S.text('signin-hold', { site: SITE, until: at(8, 0, 4), now: at(7, 23, 50) }), 'Signing in: standing down until Tue 00:04');
  // Only those two show a time.
  for (const reason of ['live-session', 'presenting', 'auto-reloads', 'auto-page-covered']) {
    assert.equal(S.text(reason, { site: SITE, until: UNTIL, now: NOW }).includes('14:32'), false, reason);
  }
});

test('clock: HH:MM today; "Tue 06:00" when the end is another day', () => {
  assert.equal(S.clock(UNTIL, NOW), '14:32');
  assert.equal(S.clock(at(7, 9, 5), at(7, 9, 0)), '09:05');
  assert.equal(S.clock(at(7, 0, 0), at(7, 23, 59)), '00:00');     // the same local day, 24-hour
  assert.equal(S.clock(at(7, 23, 59), at(7, 0, 0)), '23:59');
  assert.equal(S.clock(at(8, 6, 0), NOW), 'Tue 06:00');
  assert.equal(S.clock(at(8, 0, 0), at(7, 23, 59)), 'Tue 00:00'); // a minute later, but tomorrow
  assert.equal(S.clock(at(12, 18, 30), NOW), 'Sat 18:30');
  assert.equal(S.clock(at(14, 14, 32), NOW), 'Mon 14:32');        // the same weekday a week on is still another day
});

test('incognito suffix on pauses, automatic pauses and site banners off; not on snooze, holds or live', () => {
  const all = { ...TEXT, ...TEXT2 };
  const suffixed = ['paused-by-you', 'auto-reloads', 'auto-redirect-loop', 'auto-banner-loop', 'auto-page-covered',
    'auto-page-locked', 'site-banners-off-by-you'];
  assert.equal(Object.keys(all).length, 20);
  for (const [reason, text] of Object.entries(all)) {
    const got = S.text(reason, { site: SITE, incognito: true, until: UNTIL, now: NOW });
    assert.equal(got, suffixed.includes(reason) ? text + ' (this incognito session)' : text, reason);
  }
});

test("labels: Resume now, Keep paused, Clear this site's cookies and reload (signs you out), Not signing in? Turn back on here, Not in a call? Turn back on here, Turn back on now", () => {
  const labels = {
    'resume-now': 'Resume now',
    'keep-paused': 'Keep paused',
    'clear-and-reload': "Clear this site's cookies and reload (signs you out)",
    'not-signing-in': 'Not signing in? Turn back on here',
    'not-in-call': 'Not in a call? Turn back on here',
    'turn-back-on-now': 'Turn back on now',
    'choose-again': 'Choose again on this site',
  };
  for (const [action, label] of Object.entries(labels)) assert.equal(S.actionLabel(action), label, action);
  // Every action the policy can offer has a label.
  for (const [reason, actions] of Object.entries(P.ACTIONS)) {
    for (const action of actions) assert.notEqual(S.actionLabel(action), '', `${reason}: ${action}`);
  }
  assert.equal(S.actionLabel('no-such-action'), '');
});

test('notes: left alone for snoozed and for holding; answered with its date; the no-banner-back hint', () => {
  assert.equal(S.noteText({ kind: 'left-alone', why: 'snoozed' }), 'Banner left alone: you snoozed Cookie Jar');
  assert.equal(S.noteText({ kind: 'left-alone', why: 'holding' }), 'Banner left alone: Cookie Jar is holding still here');
  assert.equal(S.noteText({ kind: 'answered', at: at(3, 9, 0) }), 'Cookie Jar answered the banner here (rejected, 3 Dec)');
  assert.equal(S.noteText({ kind: 'answered', at: at(25, 23, 59) }), 'Cookie Jar answered the banner here (rejected, 25 Dec)');
  assert.equal(S.noteText({ kind: 'no-banner-back' }), "No banner came back? Use the site's own cookie settings link, often in its footer.");
});

const entries = (...reasons) => reasons.map((reason) => ({ reason, until: null }));
const left = (clicked, reasons) => Array.from(S.remainingAfter(clicked, entries(...reasons)), (r) => r.reason);

test('G6: a pause plus a hold shows both; Resume leaves the hold, and afterText names it', () => {
  const url = 'https://www.hackerrank.com/';
  const { reasons, actions } = P.decide({
    url, topUrl: url, now: NOW, tab: null, access: 'ok', pausedSites: [SITE], holds: { [SITE]: { until: UNTIL } },
    prefs: { mode: 'simple', autoApply: true, simple: { optional: false }, autoConsent: { enabled: true } },
  });
  const ctx = { site: SITE, incognito: false, now: NOW };
  assert.deepEqual(Array.from(reasons, (r) => S.text(r.reason, { ...ctx, until: r.until, others: true })),
    ['Paused on hackerrank.com', 'Signing in: standing down until 14:32']);
  assert.deepEqual(Array.from(actions, (a) => S.actionLabel(a.action)), ['Resume', 'Not signing in? Turn back on here']);

  const afterResume = S.remainingAfter(actions[0], reasons);
  assert.deepEqual(Array.from(afterResume, (r) => ({ ...r })), [{ reason: 'signin-hold', until: UNTIL }]);
  assert.equal(S.afterText(afterResume, ctx), 'Done. Still applies: Signing in: standing down until 14:32');
  const afterHold = S.remainingAfter(actions[1], reasons);
  assert.equal(S.afterText(afterHold, ctx), 'Done. Still applies: Paused on hackerrank.com');
  assert.equal(S.afterText(afterHold, { ...ctx, incognito: true }), 'Done. Still applies: Paused on hackerrank.com (this incognito session)');
  assert.equal(S.afterText([], ctx), 'Done.');
  assert.equal(S.afterText(S.remainingAfter(actions[0], entries('paused-by-you')), ctx), 'Done.');
  // Several: joined by "; ", and banners-off-by-you in the form it has beside other reasons.
  assert.equal(S.afterText(entries('live-session', 'banners-off-by-you', 'cookies-off-by-you'), ctx),
    'Done. Still applies: Call or fullscreen: holding still; Banners left to you on all sites; Trackers are not deleted on any site (your settings)');
  assert.equal(S.afterText(entries('banners-off-by-you'), ctx), 'Done. Still applies: Banners left to you on all sites');
});

test('remainingAfter: each action clears what its row says, and nothing else', () => {
  const AUTO = ['auto-reloads', 'auto-redirect-loop', 'auto-banner-loop', 'auto-page-covered', 'auto-page-locked'];
  const ALL = ['needs-reload', 'snoozed', 'paused-by-you', ...AUTO, 'tab-unknown', 'local-site', 'signin-page', 'signin-hold',
    'live-session', 'presenting', 'site-banners-off-by-you', 'banners-off-by-you', 'cookies-off-by-you'];
  const without = (...cleared) => ALL.filter((r) => !cleared.includes(r));

  assert.deepEqual(left({ reason: 'paused-by-you', action: 'resume' }, ALL), without('paused-by-you', ...AUTO));
  assert.deepEqual(left({ reason: 'snoozed', action: 'resume-now' }, ALL), without('snoozed'));
  for (const reason of [...AUTO, 'site-banners-off-by-you']) {
    assert.deepEqual(left({ reason, action: 'turn-back-on' }, ALL), without(reason), reason);
  }
  assert.deepEqual(left({ reason: 'live-session', action: 'not-in-call' }, ALL), without('live-session'));
  assert.deepEqual(left({ reason: 'presenting', action: 'turn-back-on-now' }, ALL), without('presenting'));
  assert.deepEqual(left({ reason: 'local-site', action: 'run-on-local-sites' }, ALL), without('local-site'));
  for (const reason of ['tab-unknown', 'needs-reload']) {
    assert.deepEqual(left({ reason, action: 'reload-tab' }, ALL), without('tab-unknown', 'needs-reload'), reason);
  }
  assert.deepEqual(left({ reason: 'cookies-off-by-you', action: 'turn-on' }, ALL), without('cookies-off-by-you'));
  for (const clicked of [
    { reason: 'auto-reloads', action: 'keep-paused' },
    { reason: 'auto-redirect-loop', action: 'clear-and-reload' },
    { action: 'choose-again' },                                  // adds site-banners-off-by-you, removes nothing
    { reason: 'active', action: 'something-broken' },
  ]) {
    assert.deepEqual(left(clicked, ALL), ALL, clicked.action);
  }
  assert.deepEqual(left({ action: 'choose-again' }, ['site-banners-off-by-you', 'paused-by-you']), ['site-banners-off-by-you', 'paused-by-you']);
});

test('not-signing-in clears the hold and a structural sign-in page, never a listed one', () => {
  const url = 'https://www.hackerrank.com/login';
  const input = { url, topUrl: url, now: NOW, tab: null, access: 'ok', holds: { [SITE]: { until: UNTIL } },
    prefs: { mode: 'simple', autoApply: true, simple: { optional: false }, autoConsent: { enabled: true } } };
  const names = (list) => Array.from(list, (r) => r.reason);

  const structural = P.decide({ ...input, structuralSignin: true });
  assert.deepEqual(names(structural.reasons), ['signin-page', 'signin-hold']);
  // Either row's button clears both.
  for (const clicked of structural.actions) {
    assert.equal(clicked.action, 'not-signing-in');
    assert.deepEqual(names(S.remainingAfter(clicked, structural.reasons)), [], clicked.reason);
  }
  const listed = P.decide({ ...input, url: 'https://accounts.google.com/o/oauth2/auth' });
  assert.deepEqual(names(listed.reasons), ['signin-page', 'signin-hold']);
  const holdAction = Array.from(listed.actions).find((a) => a.action === 'not-signing-in');
  assert.equal(holdAction.reason, 'signin-hold');
  const remaining = S.remainingAfter(holdAction, listed.reasons);
  assert.deepEqual(names(remaining), ['signin-page']);
  assert.equal(S.afterText(remaining, { site: SITE, now: NOW }), 'Done. Still applies: Sign-in page: Cookie Jar stays out of the way');
});

test('text with a null context, or with no site, says "this site" and never throws', () => {
  for (const ctx of [null, undefined, {}, { site: undefined }, { site: null }, { site: '' }]) {
    assert.equal(S.text('paused-by-you', ctx), 'Paused on this site', JSON.stringify(ctx));
    for (const reason of [...Object.keys(TEXT), ...Object.keys(TEXT2), 'no-such-reason']) {
      assert.doesNotThrow(() => S.text(reason, ctx), reason);
    }
  }
  assert.equal(S.text('active', null), 'Active here');
  assert.equal(S.text('no-such-reason', null), '');
  assert.equal(S.text('paused-by-you', { incognito: true }), 'Paused on this site (this incognito session)');
  // An end time that is not known is left out, not printed as "NaN:NaN".
  assert.equal(S.text('snoozed', null), 'Snoozed everywhere');
  assert.equal(S.text('signin-hold', { until: null }), 'Signing in: standing down');
  // With no "now" to compare with, the end's weekday is shown.
  assert.equal(S.text('snoozed', { until: at(8, 6, 0) }), 'Snoozed everywhere until Tue 06:00');
  assert.equal(S.afterText(entries('paused-by-you'), null), 'Done. Still applies: Paused on this site');
});

test('popupText: the two automatic pauses read "Paused here: …", the sign-in page is shorter; every other reason reads as text() does', () => {
  const ctx = { site: SITE, incognito: false, until: UNTIL, now: NOW };
  assert.equal(S.popupText('auto-reloads', ctx), 'Paused here: page kept reloading');
  assert.equal(S.popupText('auto-redirect-loop', ctx), 'Paused here: site kept redirecting');
  assert.equal(S.popupText('signin-page', ctx), 'Sign-in page: staying out of the way');
  const others = Object.keys({ ...TEXT, ...TEXT2 }).filter((k) => !['auto-reloads', 'auto-redirect-loop', 'signin-page'].includes(k));
  assert.equal(others.length, 17);
  for (const key of others) assert.equal(S.popupText(key, ctx), S.text(key, ctx), key);
});

test('popupText: in incognito the automatic reasons say it in fewer words (the fit test, spec 5.2)', () => {
  const ctx = { site: SITE, incognito: true };
  assert.equal(S.popupText('auto-reloads', ctx), 'Paused here: kept reloading (incognito)');
  assert.equal(S.popupText('auto-redirect-loop', ctx), 'Paused here: kept redirecting (incognito)');
  assert.equal(S.popupText('auto-banner-loop', ctx), 'Banner handling off: banner kept returning (incognito)');
  assert.equal(S.popupText('auto-page-covered', ctx), 'Banner handling off here: page looked blocked (incognito)');
  assert.equal(S.popupText('auto-page-locked', ctx), 'Banner handling off here: page could not scroll (incognito)');
  assert.equal(S.text('auto-reloads', ctx), 'This site broke while Cookie Jar was on: page reloaded repeatedly (this incognito session)');
});

test('popupText: in incognito the suffix is " (incognito)", and text() keeps " (this incognito session)"', () => {
  const ctx = { site: 'zara.com', incognito: true };
  assert.equal(S.popupText('paused-by-you', ctx), 'Paused on zara.com (incognito)');
  assert.equal(S.text('paused-by-you', ctx), 'Paused on zara.com (this incognito session)');
  assert.equal(S.popupText('auto-reloads', ctx), 'Paused here: kept reloading (incognito)');
  assert.equal(S.popupText('snoozed', { ...ctx, until: null }), 'Snoozed everywhere');
});

test('shortSite: up to 30 characters a site stays; a longer one keeps its first 11 and last 18 around "…"', () => {
  const long = 'a'.repeat(30) + 'b'.repeat(28) + '.test';
  assert.equal(long.length, 63);
  assert.equal(S.shortSite(long), 'aaaaaaaaaaa…bbbbbbbbbbbbb.test');
  assert.equal(S.shortSite(long).length, 30);
  assert.equal(S.shortSite('x'.repeat(30)), 'x'.repeat(30));
  assert.equal(S.shortSite(null), null);
});

// A width in the test's units: 1 a character, 2 for "m" and "w", 1 for "…".
const unitWidth = (text) => [...text].reduce((sum, c) => sum + ('mw'.includes(c) ? 2 : 1), 0);

test('fitSite: shortSite\'s form when it fits the cap; a whole name wider than the cap is shortened in the middle, about 11 of its start to 18 of its end', () => {
  assert.equal(S.fitSite('zara.com', unitWidth, 9), 'zara.com', 'a name exactly as wide as the cap fits');
  assert.equal(S.fitSite('x'.repeat(30), unitWidth, 30), 'x'.repeat(30));
  const site = 'abcdefghijklmnopqrstuvwxyz.test'.slice(1); // 30 characters
  assert.equal(site.length, 30);
  const fitted = S.fitSite(site, unitWidth, 20);
  assert.ok(unitWidth(fitted) <= 20, fitted);
  assert.equal(fitted, 'bcdefgh…uvwxyz.test');
  assert.ok(site.endsWith(fitted.split('…')[1]), 'the end stays');
  assert.equal(S.fitSite(null, unitWidth, 20), null);
});

test('fitSite: a site over 30 characters keeps shortSite\'s 11 and 18 when they fit, and fewer of each, the end kept, when they do not', () => {
  const long = 'a'.repeat(30) + 'b'.repeat(28) + '.test';
  assert.equal(S.fitSite(long, unitWidth, 30), S.shortSite(long));
  const fitted = S.fitSite(long, unitWidth, 19);
  assert.equal(fitted, 'aaaaaaa…bbbbbb.test');
  assert.equal(unitWidth(fitted), 19);
  // Wide characters take more room, so fewer of them stay.
  const wide = 'm'.repeat(58) + '.test';
  const drawn = S.fitSite(wide, unitWidth, 30);
  assert.equal(drawn, 'mmmmmm…mmmmmm.test');
  assert.ok(unitWidth(drawn) <= 30 && unitWidth(`m${drawn}`) > 30, drawn);
  assert.ok(drawn.endsWith('.test'));
});

test('fitSite: the narrowest form it makes is one character at each end of "…"', () => {
  assert.equal(S.fitSite('example.test', unitWidth, 1), 'e…t');
});

test('popupNoteText: Also holding names at most two sites, then "and N more"; every other note reads as noteText does', () => {
  assert.equal(S.popupNoteText({ kind: 'also-holding', sites: ['a.test', 'b.test', 'c.test', 'd.test'] }), 'Also holding: a.test, b.test and 2 more');
  assert.equal(S.popupNoteText({ kind: 'also-holding', sites: ['a.test', 'b.test'] }), 'Also holding: a.test, b.test');
  const long = 'a'.repeat(30) + 'b'.repeat(28) + '.test';
  assert.equal(S.popupNoteText({ kind: 'also-holding', sites: [long, 'b.test'] }), `Also holding: ${S.shortSite(long)}, b.test`);
  // The popup's own form of each site, when it gives one.
  assert.equal(S.popupNoteText({ kind: 'also-holding', sites: [long, 'b.test', 'c.test'] }, (site) => `<${site.length}>`),
    'Also holding: <63>, <6> and 1 more');
  for (const note of [{ kind: 'left-alone', why: 'typing' }, { kind: 'answered', at: at(12, 9, 0), platform: 'x', action: 'choose-again' },
    { kind: 'no-banner-back' }, { kind: 'incognito-reset' }]) {
    assert.equal(S.popupNoteText(note), S.noteText(note), note.kind);
  }
});

test('doneText: the settings reasons are left out; Run on local sites says what it turned on', () => {
  const ctx = { site: SITE, incognito: false, now: NOW };
  assert.deepEqual(Array.from(S.SETTINGS_REASONS).sort(), ['banners-off-by-you', 'cookies-off-by-you']);
  assert.equal(S.doneText('resume', [{ reason: 'snoozed', until: null }, { reason: 'cookies-off-by-you' }], ctx), 'Done. Still applies: Snoozed everywhere');
  assert.equal(S.doneText('turn-back-on', [{ reason: 'banners-off-by-you' }], ctx), 'Done.');
  assert.equal(S.doneText('run-on-local-sites', [], ctx), 'On for local sites. Reload the tab to apply.');
  assert.equal(S.doneText('run-on-local-sites', [{ reason: 'snoozed', until: null }], ctx), 'On for local sites. Reload the tab to apply. Still applies: Snoozed everywhere');
});

test('banners-on: its label is Turn on, and it clears banners-off-by-you', () => {
  assert.equal(S.actionLabel('banners-on'), 'Turn on');
  const clicked = { reason: 'banners-off-by-you', action: 'banners-on' };
  assert.deepEqual(left(clicked, ['banners-off-by-you', 'local-site']), ['local-site']);
  assert.deepEqual(left(clicked, ['local-site']), ['local-site']);
});

test('popupActionLabel: the status row says "Not signing in? Turn back on" (the row is about this site); every other label is actionLabel\'s', () => {
  assert.equal(S.popupActionLabel('not-signing-in'), 'Not signing in? Turn back on');
  assert.equal(S.actionLabel('not-signing-in'), 'Not signing in? Turn back on here');
  for (const action of ['resume', 'keep-paused', 'turn-back-on', 'not-in-call', 'reload-tab', 'turn-on']) assert.equal(S.popupActionLabel(action), S.actionLabel(action), action);
});
