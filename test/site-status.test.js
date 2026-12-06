// GET_SITE_STATUS, the popup's view of a tab: the policy's decision for the tab's top
// page, passed through as CookieJarPolicy.decide gives it (reasons and actions, top
// first); whether the person paused the site; and the notes under the status line. A
// web tab whose page has not reported is probed first: no access when Chrome refuses
// the probe, else the page is unknown until its re-injected content.js reports. Also
// RELOAD_TAB, which reloads only a tab it names. Driven through background.js's
// listeners against the chrome stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { loadBackground } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';

// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => (value === undefined ? undefined : structuredClone(value));
// Lets every queued promise chain finish: nothing here waits on a timer.
const flush = () => new Promise((resolve) => setImmediate(resolve));
// promise's value, or NO_REPLY when it has not settled within 2 s of real time.
const NO_REPLY = Symbol('no reply');
const within = (promise) => Promise.race([promise, delay(2000, NO_REPLY, { ref: false })]);

const SHOP = 'https://shop.com/';

// A frame as webNavigation.getAllFrames lists it.
const frame = (frameId, parentFrameId, documentId, url) => ({ frameId, parentFrameId, documentId, url, documentLifecycle: 'active' });

// A document of a tab record, as CJTabs keeps it: the top one unless over says otherwise.
const docAt = (url, site, over = {}) => ({
  frameId: 0, top: true, prerender: false, url, site, contentReady: true,
  engine: { state: 'nothing', cmp: null, isCosmetic: false, at: 0 }, leftAlone: null, ...over,
});

// A tab record (CJTabs's shape) whose top page is url, in document D, which has reported.
const recordAt = (url, site, over = {}) => ({
  incognito: false, topDocumentId: 'D', topUrl: url, topSite: site, topCommittedAt: null, frameSites: [], unknown: false,
  needsReload: false, mark: null, inflight: null, seenTopDocs: ['D'], docs: { D: docAt(url, site) }, ...over,
});

// tabs: [{id, url, incognito, frames}]; records: session `tabs`; sync, session: what
// storage holds, in a session the worker has run in already (its start injects nothing).
function setup({ tabs = [{ id: 1, url: SHOP }], records = {}, sync = {}, session = {} } = {}) {
  const clock = createClock();
  const chrome = createChrome({ clock });
  Object.assign(chrome._.storage.sync, plain(sync));
  Object.assign(chrome._.storage.session, { meta: { startedAt: 0, incognitoReset: false } }, plain(session), { tabs: plain(records) });
  for (const t of tabs) {
    chrome._.addTab({ id: t.id, windowId: t.incognito ? 2 : 1, active: true, incognito: Boolean(t.incognito), url: t.url });
    if (t.frames) chrome._.setFrames(t.id, t.frames);
  }
  const bg = loadBackground({ chrome, clock });
  bg.get('CJState').now = clock.now;
  const h = {
    chrome,
    bg,
    clock,
    // A popup message through background.js's listener; resolves with its reply.
    async message(msg) {
      const reply = await chrome._.emit('runtime.onMessage', msg, {});
      await flush();
      return plain(reply);
    },
    status: (tabId = 1) => h.message({ type: 'GET_SITE_STATUS', tabId }),
    // executeScript's calls so far, as given (a func does not clone).
    scripts: () => chrome._.calls.filter((c) => c.api === 'scripting.executeScript').map((c) => c.args[0]),
    record: async (tabId = 1) => plain(await bg.get('CJTabs').getTab(tabId)),
  };
  return h;
}

const names = (status) => status.reasons.map((r) => r.reason);

test('active tab: Active here with Something broken', async () => {
  const h = setup({ records: { 1: recordAt(SHOP, 'shop.com') } });
  assert.deepEqual(await h.status(1), {
    site: 'shop.com', url: SHOP, incognito: false, mode: 'active', reasons: [],
    actions: [{ reason: 'active', action: 'something-broken' }], notes: [], paused: false,
  });
  assert.deepEqual(h.scripts(), [], 'a page that has reported is not probed');
});

test('paused site with a typing note and frame sites', async () => {
  const h = setup({
    tabs: [{ id: 1, url: SHOP, frames: [frame(0, -1, 'D', SHOP), frame(3, 0, 'T', 'https://px.tracker.net/f')] }],
    records: { 1: recordAt(SHOP, 'shop.com', { docs: { D: docAt(SHOP, 'shop.com', { leftAlone: 'typing' }) } }) },
    sync: { pausedSites: ['shop.com'] },
  });
  const status = await h.status(1);
  assert.deepEqual(names(status), ['paused-by-you']);
  assert.deepEqual(status.actions, [{ reason: 'paused-by-you', action: 'resume' }]);
  assert.deepEqual(status.notes, [{ kind: 'left-alone', why: 'typing' }, { kind: 'also-holding', sites: ['tracker.net'] }]);
  assert.deepEqual([status.mode, status.paused, status.site], ['stand-down', true, 'shop.com']);
});

test('notes: banners left alone for typing or a pause, once each; frame sites only while paused, as the tab shows them now', async () => {
  const docs = {
    D: docAt(SHOP, 'shop.com', { leftAlone: 'paused' }),
    E: docAt('https://cmp.net/a', 'cmp.net', { frameId: 4, top: false, leftAlone: 'typing' }),
    F: docAt('https://cmp.net/b', 'cmp.net', { frameId: 5, top: false, leftAlone: 'typing' }),
    G: docAt('https://cmp.net/c', 'cmp.net', { frameId: 6, top: false, leftAlone: 'gone' }),
    H: docAt('https://cmp.net/d', 'cmp.net', { frameId: 7, top: false, leftAlone: 'banners-off-by-you' }),
  };
  // The record knows an old frame site; the tab now shows a tracker.net frame and a shop.com one.
  const frames = [frame(0, -1, 'D', SHOP), frame(4, 0, 'E', 'https://cmp.net/a'), frame(8, 0, 'S', 'https://cdn.shop.com/x'),
    frame(9, 0, 'T', 'https://tracker.net/p')];
  const paused = setup({
    tabs: [{ id: 1, url: SHOP, frames }],
    records: { 1: recordAt(SHOP, 'shop.com', { docs, frameSites: ['shop.com', 'old.net'] }) },
    sync: { pausedSites: ['shop.com'] },
  });
  assert.deepEqual((await paused.status(1)).notes, [
    { kind: 'left-alone', why: 'typing' }, { kind: 'left-alone', why: 'paused' },
    { kind: 'also-holding', sites: ['cmp.net', 'tracker.net'] },
  ]);
  assert.deepEqual((await paused.record(1)).frameSites, ['shop.com', 'old.net'], 'read from getAllFrames, and nothing written');

  // Not paused: no frame sites are held, so none are named.
  const active = setup({ tabs: [{ id: 1, url: SHOP, frames }], records: { 1: recordAt(SHOP, 'shop.com', { docs }) } });
  assert.deepEqual((await active.status(1)).notes, [{ kind: 'left-alone', why: 'typing' }, { kind: 'left-alone', why: 'paused' }]);

  // Paused, with only the top site's frames: nothing else is held.
  const alone = setup({
    tabs: [{ id: 1, url: SHOP, frames: [frame(0, -1, 'D', SHOP), frame(8, 0, 'S', 'https://cdn.shop.com/x')] }],
    records: { 1: recordAt(SHOP, 'shop.com') },
    sync: { pausedSites: ['shop.com'] },
  });
  assert.deepEqual((await alone.status(1)).notes, []);
});

test('no record and executeScript fails: no-access', async () => {
  const h = setup({ tabs: [{ id: 1, url: 'https://x.com/' }] });
  h.chrome._.onExecuteScript(() => { throw new Error('Cannot access contents of the page.'); });
  const status = await h.status(1);
  assert.deepEqual(names(status), ['no-access']);
  assert.deepEqual([status.mode, status.site, status.paused], ['stand-down', 'x.com', false]);
  assert.deepEqual(status.actions, [{ reason: 'no-access', action: 'something-broken' }]);
  const [probe, ...rest] = h.scripts();
  assert.deepEqual(plain(probe.target), { tabId: 1 });
  assert.equal(probe.func(), 1);
  assert.deepEqual(rest, [], 'no second executeScript: nothing is re-injected');

  // A record whose top page never reported (Chrome kept every script out of it) is probed the same way.
  const quiet = setup({
    tabs: [{ id: 1, url: 'https://x.com/' }],
    records: { 1: recordAt('https://x.com/', 'x.com', { docs: {} }) },
  });
  quiet.chrome._.onExecuteScript(() => { throw new Error('Cannot access contents of the page.'); });
  assert.deepEqual(names(await quiet.status(1)), ['no-access']);
  assert.equal(quiet.scripts().length, 1);
});

test('no record and executeScript works: tab-unknown and content.js injected', async () => {
  const h = setup({ tabs: [{ id: 1, url: 'https://x.com/', frames: [frame(0, -1, 'X', 'https://x.com/')] }] });
  h.chrome._.onExecuteScript(() => [{ frameId: 0, documentId: 'X', result: 1 }]);
  const status = await h.status(1);
  assert.deepEqual(names(status), ['tab-unknown']);
  assert.deepEqual(status.actions, [{ reason: 'tab-unknown', action: 'reload-tab' }]);
  assert.equal(status.mode, 'stand-down');
  const scripts = h.scripts();
  assert.deepEqual(plain(scripts[0].target), { tabId: 1 }, 'the probe');
  // Then CJLifecycle.reinjectTab: its own probe of the page, the page scripts, and the cleanup.
  const X = { tabId: 1, documentIds: ['X'] };
  assert.deepEqual(scripts.slice(1).map((s) => [plain(s.target), s.files ? plain(s.files) : typeof s.func]), [
    [X, 'function'],
    [X, ['utils/page-check.js', 'utils/login-signals.js', 'utils/live-detect.js', 'content.js']],
    [X, 'function'],
  ]);
  assert.equal((await h.record(1)).unknown, true);
});

test('a probe the page does not answer within 500 ms: the reply comes, and shows tab-unknown', async () => {
  const h = setup({ tabs: [{ id: 1, url: 'https://x.com/', frames: [frame(0, -1, 'X', 'https://x.com/')] }] });
  h.chrome._.onExecuteScript(() => new Promise(() => {})); // a busy page: no script in it ever finishes
  const reply = within(h.status(1));
  await h.clock.advance(500); // the probe gives up: the page is there, but busy
  await h.clock.advance(500); // and so does CJLifecycle's own, before it flags the tab
  const status = await reply;
  assert.notEqual(status, NO_REPLY, 'a reply came');
  assert.deepEqual(names(status), ['tab-unknown']);
  assert.equal((await h.record(1)).unknown, true);
  assert.ok(h.scripts().some((s) => Array.isArray(s.files) && s.files.includes('content.js')), 'content.js is on its way');
});

test('a message whose handler fails still gets a reply (undefined), and the failure is logged', async () => {
  const h = setup();
  h.bg.get('CJMessages').handle = () => Promise.reject(new Error('handler failed'));
  const warnings = [];
  const warn = console.warn;
  console.warn = (...args) => warnings.push(args);
  let reply;
  try {
    reply = await within(h.message({ type: 'GET_SITE_STATUS', tabId: 1 }));
  } finally {
    console.warn = warn;
  }
  assert.equal(reply, undefined, 'a reply came, with nothing in it');
  assert.equal(warnings.length, 1);
  assert.match(String(warnings[0].at(-1)), /handler failed/);
});

test('chrome:// tab: not-web without probing', async () => {
  const h = setup({ tabs: [{ id: 1, url: 'chrome://version/' }] });
  const status = await h.status(1);
  assert.deepEqual(names(status), ['not-web']);
  assert.deepEqual([status.mode, status.site, status.url, status.paused, status.notes], ['stand-down', null, 'chrome://version/', false, []]);
  assert.deepEqual(status.actions, [{ reason: 'not-web', action: 'something-broken' }]);
  assert.deepEqual(h.scripts(), []);

  // A sign-in provider's page that never reported (Cookie Jar's scripts stay out of it) is not probed either.
  const signin = setup({ tabs: [{ id: 1, url: 'https://accounts.google.com/signin' }] });
  assert.ok(names(await signin.status(1)).includes('signin-page'));
  assert.deepEqual(signin.scripts(), []);

  // Nor is a tab that has gone: there is no page.
  assert.deepEqual(names(await h.status(9)), ['not-web']);
  assert.deepEqual(h.scripts(), []);
});

test('several reasons show together, top first', async () => {
  const sync = { pausedSites: ['shop.com'], preferences: { autoConsent: { enabled: false } } };
  const h = setup({ records: { 1: recordAt(SHOP, 'shop.com') }, sync });
  const status = await h.status(1);
  assert.deepEqual(names(status), ['paused-by-you', 'banners-off-by-you']);
  assert.deepEqual(status.actions, [
    { reason: 'paused-by-you', action: 'resume' }, { reason: 'banners-off-by-you', action: 'something-broken' },
  ]);
  // Exactly what the policy decides for the same input: nothing re-sorted or filtered.
  const decided = h.bg.get('CookieJarPolicy').decide({
    url: SHOP, topUrl: SHOP, incognito: false, now: h.clock.now(),
    prefs: h.bg.get('CookiePrefs').mergePrefs(sync.preferences), pausedSites: ['shop.com'], autoPauses: {},
    tab: { unknown: false, needsReload: false, topCommittedAt: null }, access: 'ok',
  });
  assert.deepEqual({ mode: status.mode, reasons: status.reasons, actions: status.actions }, plain(decided));
  assert.equal(status.paused, true);
});

test("incognito comes from Chrome's tab, and an incognito tab notes that a restart reset its session's pauses", async () => {
  const reset = { meta: { startedAt: 0, incognitoReset: true } };
  const tabs = [{ id: 1, url: SHOP, incognito: true }, { id: 2, url: 'https://news.org/' }];
  // Tab 1's record says regular; Chrome says incognito.
  const records = { 1: recordAt(SHOP, 'shop.com'), 2: recordAt('https://news.org/', 'news.org') };
  const h = setup({ tabs, records, session: reset });
  const incognito = await h.status(1);
  assert.equal(incognito.incognito, true);
  assert.deepEqual(incognito.notes, [{ kind: 'incognito-reset' }]);
  const regular = await h.status(2);
  assert.deepEqual([regular.incognito, regular.notes], [false, []], 'only in incognito');

  const quiet = setup({ tabs, records });
  assert.deepEqual((await quiet.status(1)).notes, [], 'no reset, no note');
});

test('RELOAD_TAB reloads only a tab it names', async () => {
  const h = setup();
  const reloads = () => h.chrome._.calls.filter((c) => c.api === 'tabs.reload').map((c) => plain(c.args));
  for (const msg of [{}, { tabId: undefined }, { tabId: null }, { tabId: '1' }, { tabId: 1.5 }]) {
    assert.deepEqual(await h.message({ type: 'RELOAD_TAB', ...msg }), { ok: false }, JSON.stringify(msg));
  }
  assert.deepEqual(reloads(), [], 'tabs.reload(undefined) would reload the active tab');
  assert.deepEqual(await h.message({ type: 'RELOAD_TAB', tabId: 1 }), { ok: true });
  assert.deepEqual(await h.message({ type: 'RELOAD_TAB', tabId: 7 }), { ok: false }, 'a tab that has gone');
  assert.deepEqual(reloads(), [[1], [7]]);
});
