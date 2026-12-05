// When a queued deletion is due: 5 s after its cookie was first seen, or, while a
// tab's top-level navigation involves its site, until that navigation ends (at most
// 30 s after it was seen).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/load.js';

const { CookieJarQueue: Q } = loadScripts(['utils/deletion-queue.js'], {}, ['CookieJarQueue']);

// Arrays made inside the vm have another realm's prototype; compare them as plain data.
const plain = (value) => structuredClone(value);

test('due after 5 s', () => { const q = Q.create(); q.add('k', 'a.com', 0); assert.equal(q.takeDue(4999).length, 0); assert.equal(q.takeDue(5000).length, 1); });

test('a navigation involving the site defers up to 30 s, other sites keep 5 s', () => {
  const q = Q.create(); q.add('k1', 'a.com', 0); q.add('k2', 'b.com', 0); q.setNavigation(7, ['a.com', 'idp.com']);
  assert.deepEqual(plain(q.takeDue(5000).map(i => i.key)), ['k2']); assert.equal(q.takeDue(29999).length, 0);
  assert.deepEqual(plain(q.takeDue(30000).map(i => i.key)), ['k1']);
});

test('navigation end releases deferred items at once', () => {
  const q = Q.create();
  q.add('k1', 'a.com', 0);
  q.setNavigation(7, ['a.com']);
  assert.deepEqual(plain(q.takeDue(6000).map((i) => i.key)), []);
  q.setNavigation(7, null);
  assert.deepEqual(plain(q.takeDue(6000).map((i) => i.key)), ['k1']);
});

test('nextDueAt: null when empty, 5 s after the first sighting, 30 s while a navigation involves the site', () => {
  const q = Q.create();
  assert.equal(q.nextDueAt(0), null);
  q.add('k1', 'a.com', 0);
  assert.equal(q.nextDueAt(0), 5000);
  q.setNavigation(7, ['a.com']);
  assert.equal(q.nextDueAt(0), 30000);
  q.setNavigation(7, null);
  assert.equal(q.nextDueAt(6000), 6000, 'an overdue item is due now');
});

test('add keeps the first sighting; takeDue gives {key, site, seenAt} in the order first seen and removes them', () => {
  const q = Q.create();
  q.add('k2', 'b.com', 100);
  q.add('k1', 'a.com', 200);
  q.add('k2', 'b.com', 3000); // seen again: still due 5 s after 100
  assert.deepEqual(plain(q.takeDue(5100)), [{ key: 'k2', site: 'b.com', seenAt: 100 }]);
  assert.deepEqual(plain(q.takeDue(5200)), [{ key: 'k1', site: 'a.com', seenAt: 200 }]);
  assert.equal(q.takeDue(99999).length, 0, 'taken items are gone');
  assert.equal(q.nextDueAt(99999), null);
});

test('each tab has its own navigation; a site stays deferred while any of them involves it', () => {
  const q = Q.create({ graceMs: 10, maxDeferMs: 100 });
  q.add('k', 'a.com', 0);
  q.setNavigation(1, ['a.com']);
  q.setNavigation(2, ['a.com', 'b.com']);
  q.setNavigation(1, null);
  assert.equal(q.takeDue(50).length, 0, 'tab 2 still navigates on a.com');
  q.setNavigation(2, ['b.com']); // tab 2's next navigation no longer involves a.com
  assert.deepEqual(plain(q.takeDue(50).map((i) => i.key)), ['k']);
});
