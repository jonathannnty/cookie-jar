// The person's own pauses, by site (CookieJarPauses, pure): 1.1.2's hostnames merge
// into sites, a resumed site takes its legacy hostnames with it, and incognito pauses
// count only in incognito.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/load.js';

const { CookieJarPauses: Pa } = loadScripts(
  ['vendor/tldts/tldts.bundle.js', 'utils/site.js', 'utils/pauses.js'], {}, ['CookieJarPauses']);
// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => structuredClone(value);

test('two devices: 1.1.2 legacy hostnames merge idempotently and resume removes both', () => {
  const sites = plain(Pa.mergeLegacy([], ['www.example.com', 'example.com', 'shop.example.co.uk', 'bad host']));
  assert.deepEqual(sites, ['example.co.uk', 'example.com']);
  assert.deepEqual(plain(Pa.mergeLegacy(sites, ['www.example.com'])), sites);
  assert.deepEqual(plain(Pa.legacyAfterResume(['www.example.com', 'example.com', 'other.org'], 'example.com')), ['other.org']);
});

test('add and remove keep a sorted list that holds each site once', () => {
  assert.deepEqual(plain(Pa.add(['b.com'], 'a.com')), ['a.com', 'b.com']);
  assert.deepEqual(plain(Pa.add(['a.com', 'b.com'], 'a.com')), ['a.com', 'b.com']);
  assert.deepEqual(plain(Pa.add(undefined, 'a.com')), ['a.com'], 'nothing stored yet');
  assert.deepEqual(plain(Pa.remove(['a.com', 'b.com'], 'a.com')), ['b.com']);
  assert.deepEqual(plain(Pa.remove(undefined, 'a.com')), []);
  assert.deepEqual([plain(Pa.listOf(undefined)), plain(Pa.listOf('a.com')), plain(Pa.listOf(['a.com']))], [[], [], ['a.com']]);
});

test('effective: synced, legacy and unsynced pauses count everywhere; incognito pauses only in incognito', () => {
  const stored = { pausedSites: ['a.com'], pausedDomains: ['www.b.com'], unsyncedPauses: ['c.com'], incognitoPauses: ['d.com'] };
  assert.deepEqual(plain(Pa.effective(stored, false)), new Set(['a.com', 'b.com', 'c.com']));
  assert.deepEqual(plain(Pa.effective(stored, true)), new Set(['a.com', 'b.com', 'c.com', 'd.com']));
  assert.deepEqual(plain(Pa.effective({}, true)), new Set(), 'nothing stored');
});

test('effective in incognito: regular pauses lifted for the session do not count; outside incognito they do (R14)', () => {
  const stored = {
    pausedSites: ['a.com'], pausedDomains: ['www.b.com'], unsyncedPauses: ['c.com'], incognitoPauses: ['d.com'],
    incognitoResumes: ['a.com', 'b.com', 'd.com', 'e.com'],
  };
  assert.deepEqual(plain(Pa.effective(stored, true)), new Set(['c.com', 'd.com']), '(regular - incognitoResumes) + incognitoPauses');
  assert.deepEqual(plain(Pa.effective(stored, false)), new Set(['a.com', 'b.com', 'c.com']));
});
