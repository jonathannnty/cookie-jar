import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts, loadBackground } from './load.js';
import { createClock } from './clock.js';
import { createChrome } from './chrome-stub.js';
import { createDom } from './fake-dom.js';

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

test('failNextSet: the next set of that area rejects with the error and writes nothing; the one after it writes', async () => {
  const chrome = createChrome({ clock: createClock() });
  const changes = [];
  chrome.storage.onChanged.addListener((change, area) => changes.push([area, Object.keys(change)]));
  const quota = new Error('Resource::kQuotaBytes quota exceeded');
  chrome._.failNextSet('session', quota);
  await chrome.storage.local.set({ a: 1 });
  await assert.rejects(chrome.storage.session.set({ a: 1, b: 2 }), (e) => e === quota);
  assert.deepEqual(chrome._.storage.session, {}, 'nothing of the failed set is written');
  await chrome.storage.session.set({ a: 1 });
  assert.deepEqual(chrome._.storage.session, { a: 1 }, 'only the next set fails');
  assert.deepEqual(chrome._.storage.local, { a: 1 }, 'another area is not affected');
  assert.deepEqual(changes, [['local', ['a']], ['session', ['a']]]);
});

test('failNextGet: the next get of that area rejects with the error; the one after it reads', async () => {
  const chrome = createChrome({ clock: createClock() });
  await chrome.storage.sync.set({ a: 1 });
  const unreadable = new Error('test: sync cannot be read');
  chrome._.failNextGet('sync', unreadable);
  assert.deepEqual(await chrome.storage.local.get('a'), {}, 'another area is not affected');
  await assert.rejects(chrome.storage.sync.get('a'), (e) => e === unreadable);
  assert.deepEqual(await chrome.storage.sync.get('a'), { a: 1 }, 'only the next get fails');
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

test('the stub: windows.get returns a stored window and rejects an unknown id', async () => {
  const chrome = createChrome({ clock: createClock() });
  chrome._.addWindow({ id: 1, incognito: false, type: 'normal' });
  chrome._.addWindow({ id: 2, incognito: false, type: 'popup' });
  assert.deepEqual(await chrome.windows.get(2), { id: 2, incognito: false, type: 'popup' });
  const win = await chrome.windows.get(1);
  win.type = 'popup';
  assert.equal((await chrome.windows.get(1)).type, 'normal', 'a copy');
  await assert.rejects(chrome.windows.get(3), { message: 'No window with id: 3.' });
  chrome._.removeWindow(2);
  await assert.rejects(chrome.windows.get(2), { message: 'No window with id: 2.' });
  assert.deepEqual(chrome._.calls.filter((c) => c.api === 'windows.get').map((c) => c.args), [[2], [1], [1], [3], [2]]);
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
  // Chrome answers with the details even when nothing was removed.
  assert.deepEqual(await chrome.cookies.remove({ url: 'https://www.example.com/', name: 'a', storeId: '0' }), res);
  assert.equal((await chrome.cookies.getAll({ domain: 'example.com' })).length, 1);
});

test('cookies: hosts, paths, schemes and partitions as Chromium answers them', async () => {
  const chrome = createChrome({ clock: createClock() });
  const P = { topLevelSite: 'https://top.test' };
  chrome._.setCookies([
    { name: 'p', value: 'part', domain: 'tracker.test', path: '/', secure: true, storeId: '0', partitionKey: P },
    { name: 'p', value: 'unpart', domain: 'tracker.test', path: '/', secure: true, storeId: '0' },
    { name: 'h', value: 'host', domain: 'www.sib.test', path: '/', storeId: '0' },
    { name: 'h', value: 'dom', domain: '.sib.test', path: '/', storeId: '0' },
    { name: 'q', value: 'root', domain: 'path.test', path: '/', storeId: '0' },
    { name: 'q', value: 'app', domain: 'path.test', path: '/app', storeId: '0' },
  ]);
  const values = (list) => list.map((c) => c.value).sort();
  const url = 'https://tracker.test/';
  assert.deepEqual(values(await chrome.cookies.getAll({ url })), ['unpart'], 'no partitionKey: unpartitioned only');
  assert.deepEqual(values(await chrome.cookies.getAll({ url, partitionKey: {} })), ['part', 'unpart'], '{}: every partition');
  assert.deepEqual(values(await chrome.cookies.getAll({ url, partitionKey: P })), ['part']);
  assert.equal((await chrome.cookies.get({ url, name: 'p' })).value, 'unpart');
  assert.equal((await chrome.cookies.get({ url, name: 'p', partitionKey: P })).value, 'part');
  assert.equal(await chrome.cookies.get({ url, name: 'p', partitionKey: { topLevelSite: 'https://wrong.test' } }), null);
  assert.equal(await chrome.cookies.get({ url: 'http://tracker.test/', name: 'p' }), null, 'a secure cookie needs https');
  assert.equal(await chrome.cookies.get({ url: 'https://sib.test/', name: 'h' }).then((c) => c.value), 'dom', 'host-only: www.sib.test only');
  assert.equal((await chrome.cookies.get({ url: 'https://path.test/app/x', name: 'q' })).value, 'app', 'the longest path first');
  assert.equal((await chrome.cookies.get({ url: 'https://path.test/apple', name: 'q' })).value, 'root');

  // remove with a partitionKey also takes the unpartitioned cookie of that name; without, only it.
  assert.deepEqual(await chrome.cookies.remove({ url, name: 'p', partitionKey: { topLevelSite: 'https://wrong.test' } }),
    { url, name: 'p', storeId: '0', partitionKey: { topLevelSite: 'https://wrong.test' } });
  assert.deepEqual(values(await chrome.cookies.getAll({ url, partitionKey: {} })), ['part']);
  await chrome.cookies.remove({ url: 'http://tracker.test/', name: 'p', partitionKey: P });
  assert.deepEqual(values(await chrome.cookies.getAll({ url, partitionKey: {} })), ['part'], 'the wrong scheme removes nothing');
  await chrome.cookies.remove({ url, name: 'p', partitionKey: P });
  assert.deepEqual(values(await chrome.cookies.getAll({ url, partitionKey: {} })), []);
  // Every cookie of that name the URL carries goes: host-only and parent domain, shorter paths.
  await chrome.cookies.remove({ url: 'https://www.sib.test/', name: 'h' });
  await chrome.cookies.remove({ url: 'https://path.test/app', name: 'q' });
  assert.deepEqual(chrome._.cookies, []);

  chrome._.setCookies([{ name: 'k', domain: 'a.test', path: '/', storeId: '0' }]);
  chrome._.onCookieRemove((details) => ({ ...details, answered: true }));
  assert.deepEqual(await chrome.cookies.remove({ url: 'https://a.test/', name: 'k', storeId: '0' }),
    { url: 'https://a.test/', name: 'k', storeId: '0', answered: true });
  assert.equal(chrome._.cookies.length, 1, 'onCookieRemove answers in place of the removal');
});

test('cookies.getAllCookieStores: the regular store, and the incognito one while an incognito tab is open', async () => {
  const chrome = createChrome({ clock: createClock() });
  chrome._.addTab({ id: 1, incognito: false, url: 'https://a.test/' });
  assert.deepEqual(await chrome.cookies.getAllCookieStores(), [{ id: '0', tabIds: [1] }]);
  chrome._.addTab({ id: 2, incognito: true, url: 'https://a.test/' });
  chrome._.addTab({ id: 3, url: 'https://b.test/' });
  assert.deepEqual(await chrome.cookies.getAllCookieStores(), [{ id: '0', tabIds: [1, 3] }, { id: '1', tabIds: [2] }]);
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

test('fake DOM: an event leaves an open shadow root for the window only when it is composed, as submit and formdata are not', () => {
  const dom = createDom();
  const button = dom.el('button');
  const shadowForm = dom.el('form', { children: [button] });
  const host = dom.el('login-box', { shadow: [shadowForm] });
  const lightForm = dom.el('form');
  const view = dom.page(dom.el('html', { children: [dom.el('body', { children: [host, lightForm] })] }));
  const seen = [];
  for (const type of ['click', 'keydown', 'pointerdown', 'input', 'submit', 'formdata']) {
    view.window.addEventListener(type, (event) => seen.push(`${type} at ${event.target.tag}`), true);
  }

  // UI events are composed: they reach the window, retargeted to the shadow host.
  for (const type of ['click', 'keydown', 'pointerdown', 'input']) view.fire(type, button);
  assert.deepEqual(seen.splice(0), ['click at login-box', 'keydown at login-box', 'pointerdown at login-box', 'input at login-box']);
  // submit and formdata stay in the shadow tree they are fired in: its root ends their path.
  for (const type of ['submit', 'formdata']) {
    const event = view.fire(type, shadowForm);
    assert.equal(event.composed, false);
    const path = event.composedPath();
    assert.ok(path.length === 2 && path[0] === shadowForm && path[1] === host.shadowRoot, `${type}: the form, then the shadow root`);
  }
  assert.deepEqual(seen, [], 'the window listener does not see them');
  // In the document's own tree, they reach the window.
  for (const type of ['submit', 'formdata']) view.fire(type, lightForm);
  assert.deepEqual(seen, ['submit at form', 'formdata at form']);
});
