import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts, loadBackground } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';

// Cookie Jar's popup page, as a message's sender: only the extension's own pages are answered (CJMessages.handle).
const POPUP = { url: 'chrome-extension://cookiejar-test/popup/popup.html' };

const { CookieJarStore } = loadScripts(['utils/store.js'], {}, ['CookieJarStore']);

test('200 interleaved read-modify-write tasks end at 200', async () => {
  const w = CookieJarStore.createWriter(); let v = 0;
  const get = async () => { await new Promise(r => setImmediate(r)); return v; };
  await Promise.all(Array.from({ length: 200 }, () => w.run(async () => { const x = await get(); v = x + 1; })));
  assert.equal(v, 200);
});

test('a failing task does not stop the next one', async () => {
  const w = CookieJarStore.createWriter();
  await assert.rejects(w.run(async () => { throw new Error('quota'); }));
  assert.equal(await w.run(async () => 7), 7);
});

// H4: the worker's writes all go through the one writer, so events of different kinds,
// interleaved, lose no update: sign-in holds (session `holds`, CJHolds), pauses (sync
// `pausedSites`, CJPauses) and stats (local `stats`, CJStats, written 5 s after a count).
test('200 interleaved hold, pause and stats events lose no update', async () => {
  const plain = (value) => structuredClone(value);
  const clock = createClock();
  const chrome = createChrome({ clock });
  chrome._.storage.session.meta = { startedAt: 1, incognitoReset: false };
  chrome._.addWindow({ id: 1, incognito: false, type: 'normal' });
  const site = (i) => `site${i}.test`;
  for (let i = 0; i < 200; i++) chrome._.addTab({ id: i + 1, windowId: 1, active: false, incognito: false, url: `https://${site(i)}/` });
  const bg = loadBackground({ chrome, clock });
  bg.get('CJState').now = clock.now;
  await bg.get('CJState').ready;
  const CJStats = bg.get('CJStats');
  const KINDS = ['hold', 'pause', 'stats'];
  const kindOf = (i) => KINDS[i % 3];
  const pending = [];
  // Each event as it comes, none waiting for the one before; a second passes every 20, so the
  // stats writes fall between the other events' writes.
  for (let i = 0; i < 200; i++) {
    if (kindOf(i) === 'hold') {
      // The tab comes back from a sign-in: its site is held.
      const url = `https://${site(i)}/cb?code=z&state=y`;
      chrome._.addTab({ ...chrome._.tabs.get(i + 1), url });
      pending.push(chrome._.emit('webNavigation.onCommitted', {
        tabId: i + 1, frameId: 0, parentFrameId: -1, documentId: `D${i}`, url, documentLifecycle: 'active',
        frameType: 'outermost_frame', transitionType: 'link', transitionQualifiers: [],
      }));
    } else if (kindOf(i) === 'pause') {
      pending.push(chrome._.emit('runtime.onMessage', { type: 'PAUSE_SITE', tabId: i + 1 }, POPUP));
    } else {
      CJStats.add('0', [{ category: 'tracking', site: site(i) }]);
    }
    if (i % 20 === 19) await clock.advance(1000);
  }
  await Promise.all(pending);
  await clock.advance(10000);
  const sitesOf = (kind) => Array.from({ length: 200 }, (_, i) => i).filter((i) => kindOf(i) === kind).map(site).sort();
  assert.deepEqual(Object.keys(plain(chrome._.storage.session.holds.regular.holds)).sort(), sitesOf('hold'), 'every hold');
  assert.deepEqual([...plain(chrome._.storage.sync.pausedSites)].sort(), sitesOf('pause'), 'every pause');
  const stats = plain(chrome._.storage.local.stats);
  const today = bg.get('CookieJarStats').dateKey(clock.now());
  assert.deepEqual(stats.days[today], { total: sitesOf('stats').length, byCategory: { tracking: sitesOf('stats').length } }, 'every count');
  assert.deepEqual(Object.keys(stats.today.bySite).sort(), sitesOf('stats'));
});
