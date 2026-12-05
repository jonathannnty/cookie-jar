import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts, loadBackground } from './load.js';
import { createClock } from './clock.js';
import { createChrome } from './chrome-stub.js';

test('loadScripts returns top-level consts', () => {
  const { CookiePrefs } = loadScripts(['utils/prefs.js'], {}, ['CookiePrefs']);
  assert.equal(CookiePrefs.DEFAULT_PREFS.mode, 'simple');
});

test('clock runs timers in order on advance', async () => {
  const c = createClock(0); const seen = [];
  c.setTimeout(() => seen.push('b'), 20); c.setTimeout(() => seen.push('a'), 10);
  await c.advance(15); assert.deepEqual(seen, ['a']);
  await c.advance(10); assert.deepEqual(seen, ['a', 'b']); assert.equal(c.now(), 25);
});

test('clock runs timers scheduled during advance and ends at exactly start + ms', async () => {
  const c = createClock(100); const seen = [];
  c.setTimeout(() => { seen.push('first'); c.setTimeout(() => seen.push('nested'), 5); }, 10);
  c.setTimeout(() => seen.push('late'), 50);
  await c.advance(20);
  assert.deepEqual(seen, ['first', 'nested']);
  assert.equal(c.now(), 120);
});

test('clock clearTimeout cancels a pending timer', async () => {
  const c = createClock(0); const seen = [];
  const id = c.setTimeout(() => seen.push('x'), 5);
  c.clearTimeout(id);
  await c.advance(10);
  assert.deepEqual(seen, []);
});

test('sync storage rejects an item over the quota', async () => {
  const chrome = createChrome({ clock: createClock() });
  await assert.rejects(chrome.storage.sync.set({ big: 'x'.repeat(9000) }), /^Error: Resource::kQuotaBytesPerItem quota exceeded$/);
  assert.equal(chrome._.storage.sync.big, undefined);
});

test('storage get accepts string, array, defaults object, null and undefined', async () => {
  const chrome = createChrome({ clock: createClock() });
  await chrome.storage.local.set({ a: 1, b: { c: 2 } });
  assert.deepEqual(await chrome.storage.local.get('a'), { a: 1 });
  assert.deepEqual(await chrome.storage.local.get(['a', 'zz']), { a: 1 });
  assert.deepEqual(await chrome.storage.local.get({ a: 9, d: 4 }), { a: 1, d: 4 });
  assert.deepEqual(await chrome.storage.local.get(null), { a: 1, b: { c: 2 } });
  assert.deepEqual(await chrome.storage.local.get(undefined), { a: 1, b: { c: 2 } });
  const got = await chrome.storage.local.get('b');
  got.b.c = 99;
  assert.equal(chrome._.storage.local.b.c, 2, 'get returns clones');
});

test('runtime.onMessage emit resolves with the async sendResponse value', async () => {
  const chrome = createChrome({ clock: createClock() });
  chrome.runtime.onMessage.addListener((m, s, reply) => { Promise.resolve().then(() => reply(m.n + 1)); return true; });
  assert.equal(await chrome._.emit('runtime.onMessage', { n: 1 }, {}), 2);
});

test('runtime.onMessage emit resolves with a synchronous sendResponse value', async () => {
  const chrome = createChrome({ clock: createClock() });
  chrome.runtime.onMessage.addListener((m, s, reply) => { reply('sync'); });
  assert.equal(await chrome._.emit('runtime.onMessage', {}, {}), 'sync');
});

test('storage.onChanged fires with old and new values', async () => {
  const chrome = createChrome({ clock: createClock() });
  const events = [];
  chrome.storage.onChanged.addListener((changes, area) => events.push({ changes, area }));
  await chrome.storage.local.set({ key: 'one' });
  await chrome.storage.local.set({ key: 'two' });
  assert.equal(events.length, 2);
  assert.deepEqual(events[0].changes, { key: { newValue: 'one' } });
  assert.deepEqual(events[1].changes, { key: { oldValue: 'one', newValue: 'two' } });
  assert.equal(events[1].area, 'local');
  await chrome.storage.local.remove('key');
  assert.deepEqual(events[2].changes, { key: { oldValue: 'two' } });
});

test('runtime basics', () => {
  const chrome = createChrome({ clock: createClock() });
  assert.equal(chrome.runtime.id, 'cookiejar-test');
  assert.equal(chrome.runtime.getURL('/a/b.json'), 'chrome-extension://cookiejar-test/a/b.json');
  assert.equal(chrome.runtime.getURL('a/b.json'), 'chrome-extension://cookiejar-test/a/b.json');
  assert.equal(chrome.runtime.getManifest().manifest_version, 3);
});

test('tabs: get, query, sendMessage through onTabMessage', async () => {
  const chrome = createChrome({ clock: createClock() });
  chrome._.addTab({ id: 1, active: true, windowId: 1, url: 'https://a.test/' });
  chrome._.addTab({ id: 2, active: false, windowId: 1, url: 'https://b.test/' });
  assert.equal((await chrome.tabs.get(2)).url, 'https://b.test/');
  assert.deepEqual((await chrome.tabs.query({ active: true, windowId: 1 })).map((t) => t.id), [1]);
  assert.equal((await chrome.tabs.query({})).length, 2);
  assert.equal(await chrome.tabs.sendMessage(1, { a: 1 }), undefined);
  chrome._.onTabMessage((tabId, msg, options) => ({ tabId, msg, options }));
  assert.deepEqual(await chrome.tabs.sendMessage(1, { a: 1 }, { frameId: 3 }), { tabId: 1, msg: { a: 1 }, options: { frameId: 3 } });
  chrome._.onTabMessage(() => { throw new Error('boom'); });
  await assert.rejects(chrome.tabs.sendMessage(1, {}), /boom/);
});

test('scripting.executeScript answers through onExecuteScript', async () => {
  const chrome = createChrome({ clock: createClock() });
  assert.equal(await chrome.scripting.executeScript({ target: { tabId: 1 }, func: () => 1 }), undefined);
  chrome._.onExecuteScript((injection) => injection.target.documentIds.map((documentId) => ({ documentId, frameId: 0, result: 42 })));
  assert.deepEqual(
    await chrome.scripting.executeScript({ target: { tabId: 1, documentIds: ['D0'] }, func: () => 1 }),
    [{ documentId: 'D0', frameId: 0, result: 42 }],
  );
  chrome._.onExecuteScript(() => { throw new Error('No frame with id 3.'); });
  await assert.rejects(chrome.scripting.executeScript({ target: { tabId: 1, frameIds: [3] }, func: () => 1 }), /No frame/);
  assert.equal(chrome._.calls.filter((c) => c.api === 'scripting.executeScript').length, 3);
});

test('webNavigation frames', async () => {
  const chrome = createChrome({ clock: createClock() });
  const frames = [
    { frameId: 0, parentFrameId: -1, documentId: 'D0', url: 'https://a.test/', documentLifecycle: 'active', frameType: 'outermost_frame' },
    { frameId: 5, parentFrameId: 0, documentId: 'D5', url: 'https://c.test/', documentLifecycle: 'active', frameType: 'sub_frame' },
  ];
  chrome._.setFrames(1, frames);
  assert.deepEqual(await chrome.webNavigation.getAllFrames({ tabId: 1 }), frames);
  assert.equal((await chrome.webNavigation.getFrame({ tabId: 1, frameId: 5 })).documentId, 'D5');
  assert.equal((await chrome.webNavigation.getFrame({ tabId: 1, documentId: 'D0' })).frameId, 0);
  assert.equal(await chrome.webNavigation.getFrame({ tabId: 1, frameId: 9 }), null);
});

test('cookies: getAll filters and remove deletes', async () => {
  const chrome = createChrome({ clock: createClock() });
  chrome._.setCookies([
    { name: 'a', domain: '.example.com', storeId: '0', path: '/' },
    { name: 'b', domain: 'sub.example.com', storeId: '0', path: '/' },
    { name: 'a', domain: 'other.test', storeId: '1', path: '/' },
  ]);
  assert.equal((await chrome.cookies.getAll({ domain: 'example.com' })).length, 2);
  assert.equal((await chrome.cookies.getAll({ name: 'a' })).length, 2);
  assert.equal((await chrome.cookies.getAll({ storeId: '1' })).length, 1);
  const res = await chrome.cookies.remove({ url: 'https://www.example.com/', name: 'a', storeId: '0' });
  assert.deepEqual(res, { url: 'https://www.example.com/', name: 'a', storeId: '0' });
  assert.equal((await chrome.cookies.getAll({ domain: 'example.com' })).length, 1);
  assert.equal(await chrome.cookies.remove({ url: 'https://www.example.com/', name: 'a', storeId: '0' }), null);
});

test('unknown namespaces and methods resolve undefined and are recorded; events work', async () => {
  const chrome = createChrome({ clock: createClock() });
  assert.equal(await chrome.contextMenus.create({ id: 'x' }), undefined);
  assert.equal(await chrome.tabs.update(1, { active: true }), undefined);
  assert.deepEqual(chrome._.calls.map((c) => c.api), ['contextMenus.create', 'tabs.update']);
  assert.deepEqual(chrome._.calls[1].args, [1, { active: true }]);
  const seen = [];
  chrome.contextMenus.onClicked.addListener(async (x) => { await null; seen.push(x); });
  assert.equal(chrome.contextMenus.onClicked.hasListener(() => {}), false);
  await chrome._.emit('contextMenus.onClicked', 7);
  assert.deepEqual(seen, [7]);
});

test('loadBackground loads background.js and registers its message listener', async () => {
  const clock = createClock();
  const chrome = createChrome({ clock });
  const { ctx, get } = loadBackground({ chrome, clock });
  assert.ok(ctx);
  const listeners = chrome._.listeners('runtime.onMessage');
  assert.equal(listeners.length, 1);
  assert.ok(chrome.runtime.onMessage.hasListener(listeners[0]));
  assert.equal(typeof get('CookiePrefs.DEFAULT_PREFS'), 'object');
});
