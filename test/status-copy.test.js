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
    assert.equal(S.actionLabel(P.ACTIONS[reason]), LABEL_FOR_REASON[reason], reason);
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
