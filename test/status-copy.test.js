import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/load.js';

const { CookieJarPolicy: P, CookieJarStatus: S } = loadScripts(
  ['vendor/tldts/tldts.bundle.js', 'utils/site.js', 'utils/signin-list.js', 'utils/policy.js', 'utils/status-copy.js'],
  {}, ['CookieJarPolicy', 'CookieJarStatus']);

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
const LABEL = {
  'something-broken': 'Something broken?', 'resume': 'Resume', 'turn-back-on': 'Turn back on',
  'run-on-local-sites': 'Run on local sites', 'reload-tab': 'Reload this tab', 'turn-on': 'Turn on',
};

test('every Phase 1 reason maps to text and its action label', () => {
  assert.equal(Object.keys(TEXT).length, 12);
  for (const [reason, text] of Object.entries(TEXT)) {
    assert.equal(S.text(reason, { site: 'hackerrank.com', incognito: false }), text, reason);
    const action = P.ACTIONS[reason];
    assert.equal(S.actionLabel(action), LABEL[action], reason);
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
