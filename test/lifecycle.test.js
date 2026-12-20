// The worker's start, and what an update or reload of the extension leaves in open
// tabs: content.js re-injected, each tab unknown until its content.js reports, a reload
// asked for (needsReload and the ! badge) where 1.1.2's hiding remains, and the
// incognito session's reset note. Driven through background.js's listeners against
// the chrome stub and the fake clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { loadBackground, ROOT } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';

// Cookie Jar's popup page, as a message's sender: only the extension's own pages are answered (CJMessages.handle).
const POPUP = { url: 'chrome-extension://cookiejar-test/popup/popup.html' };

// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => structuredClone(value);
// Lets every queued promise chain finish: nothing here waits on a timer.
const flush = () => new Promise((resolve) => setImmediate(resolve));

const A_URL = 'https://a.test/';
const TAB_A = { id: 1, windowId: 1, incognito: false, url: A_URL };
// A message sender: a document in tab 1.
const sender = (frameId, documentId, url, over = {}) => ({ tab: TAB_A, frameId, documentId, url, documentLifecycle: 'active', ...over });
const TOP = sender(0, 'TOP', A_URL);
const SUB = sender(4, 'SUB', 'https://ads.test/frame');
// webNavigation's view of a sender's frame.
const frameOf = (s, parentFrameId, documentLifecycle = 'active') => ({
  frameId: s.frameId, parentFrameId, documentId: s.documentId, url: s.url, documentLifecycle,
});
const A_FRAMES = [frameOf(TOP, -1), frameOf(SUB, 0)];
// A frame as webNavigation.getAllFrames lists it.
const frame = (frameId, parentFrameId, documentId, url) => ({ frameId, parentFrameId, documentId, url, documentLifecycle: 'active' });
// The page scripts, in the manifest's order.
const CONTENT_FILES = ['utils/page-check.js', 'utils/login-signals.js', 'utils/live-detect.js', 'content.js'];
const READY = (legacyTraces) => ({ type: 'CONTENT_READY', legacyTraces });
// The engine's init, as the vendored engine sends it from a document.
const INIT = (url) => ({ type: 'init', url });
// Whether an executeScript call is the probe: a func at one document, run at once. The
// injections (the page scripts, then the cleanup) name documents too.
const isProbe = (injection) => injection.injectImmediately === true;
// executeScript's answers: the probe finds this instance's content.js there, or not; the
// injections answer nothing.
const probeFinds = (present) => (injection) => (isProbe(injection)
  ? [{ frameId: 0, documentId: injection.target.documentIds[0], result: present }] : undefined);
// webNavigation.onCommitted's details for a top-level document of tab 1.
const commitOf = (documentId, url) => ({
  tabId: 1, frameId: 0, parentFrameId: -1, documentId, url, documentLifecycle: 'active',
  frameType: 'outermost_frame', transitionType: 'link', transitionQualifiers: [],
});
// A page on a hostname paused in 1.1.2: tab 1's top document there.
const PAUSED_URL = 'https://www.paused.test/page';
const P_TOP = { ...sender(0, 'P-TOP', PAUSED_URL), tab: { ...TAB_A, url: PAUSED_URL } };
const UPDATE = { reason: 'update', previousVersion: '1.1.2' };
const AUTO_REJECT_OFF = { preferences: { autoConsent: { enabled: false } } };
// The session of a worker that has run already (it was stopped while idle).
const RUNNING = { meta: { startedAt: 1, incognitoReset: false } };
// The block in the <style> elements 1.1.2 added to pages.
const HIDE_BLOCK = '{display:none !important;visibility:hidden !important;opacity:0 !important;pointer-events:none !important;}';

// tabs: [{id, url, incognito, discarded, frames}]; windows: [{id, incognito}]; sync,
// local, session: what storage holds when the worker starts; prepare(chrome) runs just
// before; wrap(chrome) gives the chrome the worker sees (by default the stub itself).
function setup({
  tabs = [{ id: 1, url: A_URL, frames: A_FRAMES }], windows = [{ id: 1, incognito: false }],
  sync = {}, local = {}, session = {}, prepare = () => {}, wrap = (c) => c,
} = {}) {
  const clock = createClock();
  const chrome = createChrome({ clock });
  Object.assign(chrome._.storage.sync, plain(sync));
  Object.assign(chrome._.storage.local, plain(local));
  Object.assign(chrome._.storage.session, plain(session));
  for (const w of windows) chrome._.addWindow(w);
  for (const t of tabs) {
    chrome._.addTab({ id: t.id, windowId: 1, active: false, incognito: Boolean(t.incognito), discarded: Boolean(t.discarded), url: t.url });
    if (t.frames) chrome._.setFrames(t.id, t.frames);
  }
  const sent = [];
  chrome._.onTabMessage((tabId, msg, options) => { sent.push(plain({ tabId, msg, options })); });
  prepare(chrome);
  const bg = loadBackground({ chrome: wrap(chrome), clock });
  bg.get('CJState').now = clock.now;
  return {
    clock,
    chrome,
    CJState: bg.get('CJState'),
    CJTabs: bg.get('CJTabs'),
    CJPolicy: bg.get('CJPolicy'),
    CJCookies: bg.get('CJCookies'),
    CJLifecycle: bg.get('CJLifecycle'),
    CookiePrefs: bg.get('CookiePrefs'),
    // The startup work every listener waits for (CJLifecycle.start).
    ready: bg.get('CJState').ready,
    // The messages sent to tab documents so far with this type (the engine's replies).
    sent: (type) => sent.filter((s) => s.msg.type === type),
    // The startup work every listener waits for, and what it set going.
    async start() {
      await bg.get('CJState').ready;
      await flush();
    },
    // A message through background.js's listener; resolves with its reply, if any.
    async message(msg, from = POPUP) {
      const reply = await chrome._.emit('runtime.onMessage', msg, from);
      await flush();
      return plain(reply);
    },
    async emit(event, ...args) {
      await chrome._.emit(event, ...args);
      await flush();
    },
    record: async (tabId = 1) => plain(await bg.get('CJTabs').getTab(tabId)),
    // executeScript's calls so far (the probe, then the injections), as given (a func does not clone).
    injections: () => chrome._.calls.filter((c) => c.api === 'scripting.executeScript').map((c) => c.args[0]),
    // The writes of session `tabs` so far.
    tabsWrites: () => chrome._.calls.filter((c) => c.api === 'storage.session.set' && 'tabs' in c.args[0]).length,
    // The badge texts set for a tab so far, in order.
    badges: (tabId = 1) => chrome._.calls.filter((c) => c.api === 'action.setBadgeText' && c.args[0].tabId === tabId)
      .map((c) => c.args[0].text),
  };
}

const flagsOf = (record) => record && [record.unknown, record.needsReload, record.mark];
// The policy's reasons for an engine message from tab 1's main frame, in the document
// documentId at url: the hint is the one CJEngine builds for such a sender.
const reasonsAt = async (h, url, documentId) => plain(await h.CJPolicy.forFrame(1, url, {
  topUrl: url, incognito: false, topDocumentId: documentId, prerender: false,
})).reasons.map((r) => r.reason);

test('a worker start without session state marks open web tabs unknown and re-injects content.js', async () => {
  const h = setup({
    tabs: [
      { id: 1, url: A_URL, frames: A_FRAMES },
      { id: 2, url: 'chrome://newtab/' },
      { id: 3, url: 'https://accounts.google.com/signin' },
    ],
    sync: { pausedDomains: ['www.b.test'] },
    local: { _originTabUrl: 'https://b.test/' },
  });
  await h.start();
  // First the probe (ruling R17): does this instance's content.js run in the main frame's
  // document already? It asks in content.js's isolated world (the default); no answer here.
  const [probe, ...injections] = h.injections();
  assert.deepEqual([plain(probe.target), probe.world], [{ tabId: 1, documentIds: ['TOP'] }, undefined]);
  const probeIn = (globals) => vm.runInNewContext(`(${probe.func})()`, globals);
  assert.deepEqual([probeIn({}), probeIn({ __cookieJarContentV2: true })], [false, true]);
  const target = { tabId: 1, documentIds: ['TOP', 'SUB'] };
  assert.deepEqual(injections.map((i) => plain(i.target)), [target, target], "the tab's frames the manifest reaches");
  assert.deepEqual(plain(injections[0].files), CONTENT_FILES, 'the page checks, the sign-in signals, then content.js, first');
  assert.equal(typeof injections[1].func, 'function', 'then the cleanup');
  const record = await h.record(1);
  assert.deepEqual(flagsOf(record), [true, false, null]);
  assert.deepEqual([record.topDocumentId, record.topUrl, record.topSite, record.seenTopDocs], ['TOP', A_URL, 'a.test', ['TOP']],
    "the flag is about the main frame's document then");
  assert.equal(await h.record(2), null, 'not a web page');
  assert.equal(await h.record(3), null, "a sign-in provider's page");
  assert.deepEqual(h.chrome._.storage.session.meta, { startedAt: h.clock.now(), incognitoReset: false });
  assert.deepEqual(h.chrome._.storage.sync.pausedSites, ['b.test'], "1.1.2's paused hostnames merged first");
  assert.equal('_originTabUrl' in h.chrome._.storage.local, false);
});

test('a worker start in a running session re-injects nothing', async () => {
  const h = setup({ session: RUNNING });
  await h.start();
  assert.deepEqual(h.injections(), []);
  assert.equal(await h.record(), null);
  assert.deepEqual(h.chrome._.storage.session.meta, RUNNING.meta);
});

test('a tab that cannot be scripted is not left unknown (no CONTENT_READY can come), and nothing is logged', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  // Chrome forbids scripting the page (the Chrome Web Store, an https error page).
  const h = setup({ prepare: (chrome) => chrome._.onExecuteScript(() => { throw new Error('Cannot access contents of the page.'); }) });
  await h.start();
  const [probe, ...injections] = h.injections();
  assert.ok(isProbe(probe));
  assert.deepEqual(injections.map((i) => plain(i.files)), [CONTENT_FILES, CONTENT_FILES],
    'the page scripts, tried once more with the frames read again, and no cleanup where they could not go');
  const record = await h.record();
  assert.deepEqual([record.topDocumentId, ...flagsOf(record)], ['TOP', false, false, null]);
  assert.equal(warn.mock.callCount(), 0);

  // An injection that succeeds keeps the tab unknown until its content.js reports.
  const injected = setup();
  await injected.start();
  assert.deepEqual(flagsOf(await injected.record()), [true, false, null]);
  await injected.message(READY(false), TOP);
  assert.deepEqual(flagsOf(await injected.record()), [false, false, null]);
});

test('a failed injection leaves alone a tab whose record shows another page by then', async () => {
  const NEXT_URL = 'https://a.test/next';
  // The page scripts fail when fail() is called: the first try, and the try again.
  let fail;
  const failed = new Promise((_resolve, reject) => { fail = reject; });
  const h = setup({
    prepare: (chrome) => chrome._.onExecuteScript((injection) => {
      if (isProbe(injection)) return [{ frameId: 0, documentId: injection.target.documentIds[0], result: false }];
      if (injection.files) return failed;
      return undefined;
    }),
  });
  await h.start();
  // While content.js is injected, the tab moves to a page whose record is unknown again
  // (a test of the condition only: the record names NEXT as its top).
  await h.emit('webNavigation.onCommitted', commitOf('NEXT', NEXT_URL));
  await h.CJTabs.updateTab(1, (tab) => Object.assign(tab, { unknown: true }));
  fail(new Error('Frame with ID 0 was removed.'));
  await flush();
  assert.equal(h.injections().filter((i) => i.files).length, 2, 'tried once more before the tab is dropped');
  const record = await h.record();
  assert.deepEqual([record.topDocumentId, record.unknown], ['NEXT', true]);
});

test('CONTENT_READY from the top frame clears unknown; legacy traces set needsReload and the ! mark', async () => {
  const h = setup();
  await h.start();
  await h.message(READY(false), TOP);
  let record = await h.record();
  assert.deepEqual([record.topDocumentId, ...flagsOf(record)], ['TOP', false, false, null]);
  assert.deepEqual(record.docs.TOP, { frameId: 0, top: true, prerender: false, url: A_URL, site: 'a.test', contentReady: true });
  assert.deepEqual(h.badges(), [], 'no mark, so the badge is left as it is');

  await h.message(READY(true), SUB); // traces in a frame
  record = await h.record();
  assert.deepEqual(flagsOf(record), [false, true, '!']);
  assert.deepEqual(Object.keys(record.docs), ['TOP'], "a sub-frame's report adds no doc");
  assert.deepEqual(h.badges(), ['!']);

  // Traces in the top frame do the same.
  const other = setup({ tabs: [{ id: 1, url: A_URL, frames: A_FRAMES }] });
  await other.start();
  await other.message(READY(true), TOP);
  assert.deepEqual(flagsOf(await other.record()), [false, true, '!']);
  assert.deepEqual(other.badges(), ['!']);
});

test("traces a frame reports before its page's top frame does are kept", async () => {
  // The tab's frames cannot be read at the start: the record knows no top document.
  const h = setup({ tabs: [{ id: 1, url: A_URL }] });
  await h.start();
  assert.equal((await h.record()).topDocumentId, null);
  await h.message(READY(true), SUB);
  await h.message(READY(false), TOP);
  const record = await h.record();
  assert.deepEqual([record.topDocumentId, ...flagsOf(record)], ['TOP', false, true, '!']);
  assert.deepEqual(h.badges(), ['!']);
});

test('the next top-level commit clears needsReload and the mark', async () => {
  const h = setup();
  await h.start();
  await h.message(READY(true), TOP);
  await h.emit('tabs.onUpdated', 1, { status: 'loading' }, { ...TAB_A, status: 'loading' });
  assert.equal((await h.record()).mark, '!', 'a tab update without a new document keeps the mark');
  assert.deepEqual(h.badges(), ['!'], 'and leaves the badge showing it');
  await h.CJTabs.addBlocked(1, 3);
  assert.deepEqual(h.badges(), ['!', '!'], 'the mark shows over the count');

  await h.emit('webNavigation.onCommitted', commitOf('NEXT', 'https://a.test/next'));
  const record = await h.record();
  assert.deepEqual([record.topDocumentId, ...flagsOf(record)], ['NEXT', false, false, null]);
  assert.equal(h.badges().at(-1), '3', 'the badge shows the count again');
  await h.CJTabs.addBlocked(1, 997);
  assert.equal(h.badges().at(-1), '999+');
});

// A wrap for setup: the worker's chrome, whose storage[area].set rejects a write of key
// (a full area) while failing() says so, and makes every other.
const failWritesOf = (area, key, failing = () => true) => (chrome) => new Proxy(chrome, {
  get(target, prop) {
    if (prop !== 'storage') return target[prop];
    return new Proxy(target.storage, {
      get(storage, name) {
        if (name !== area) return storage[name];
        return new Proxy(storage[name], {
          get: (store, method) => (method !== 'set' ? store[method]
            : (items) => (failing() && key in items ? Promise.reject(new Error('QUOTA_BYTES quota exceeded')) : store.set(items))),
        });
      },
    });
  },
});
const noticesWrites = (h) => h.chrome._.calls.filter((c) => c.api === 'storage.local.set' && 'notices' in c.args[0]).length;
const warned = (warn, pattern) => warn.mock.calls.some((c) => pattern.test(String(c.arguments[0])));

// An update's two steps, marking the tabs that hold 1.1.2's sheet and writing the
// notices: each is done when the other fails, and the failure is logged.
test("an update whose notices cannot be written still marks the tabs that hold 1.1.2's sheet", async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const h = setup({
    tabs: [{ id: 1, url: A_URL, frames: [frameOf(TOP, -1)] }], sync: AUTO_REJECT_OFF, session: RUNNING,
    wrap: failWritesOf('local', 'notices'),
  });
  await h.start();
  await h.emit('runtime.onInstalled', UPDATE);
  assert.deepEqual(flagsOf(await h.record()), [false, true, '!']);
  assert.deepEqual(h.badges(), ['!']);
  assert.equal(h.chrome._.storage.local.notices, undefined);
  assert.ok(warned(warn, /^Cookie Jar: could not store the update's notices/));
});

test("an update whose marks cannot be written still writes its notices", async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  let failing = false;
  const h = setup({
    tabs: [{ id: 1, url: A_URL, frames: [frameOf(TOP, -1)] }], sync: AUTO_REJECT_OFF, session: RUNNING,
    wrap: failWritesOf('session', 'tabs', () => failing),
  });
  await h.start();
  failing = true; // the session area is full from now on
  await h.emit('runtime.onInstalled', UPDATE);
  assert.deepEqual(h.chrome._.storage.local.notices, { firstOpen: 'shown', bannersVisible: 'pending' });
  assert.deepEqual(flagsOf(await h.record()), null, 'no mark was stored');
  assert.ok(warned(warn, /^Cookie Jar: could not mark the tabs that hold 1\.1\.2's stylesheet/));
});

test('update with auto-reject off queues the banners-visible notice once', async () => {
  const h = setup({ tabs: [], sync: AUTO_REJECT_OFF, local: { notices: { firstOpen: 'shown' } } });
  await h.start();
  await h.emit('runtime.onInstalled', UPDATE);
  assert.deepEqual(h.chrome._.storage.local.notices, { firstOpen: 'shown', bannersVisible: 'pending' });
  // A first update (no notices yet) writes both keys at once.
  const first = setup({ tabs: [], sync: AUTO_REJECT_OFF });
  await first.start();
  await first.emit('runtime.onInstalled', UPDATE);
  assert.deepEqual(first.chrome._.storage.local.notices, { firstOpen: 'shown', bannersVisible: 'pending' });
  assert.equal(noticesWrites(first), 1, 'one write');
  await h.chrome.storage.local.set({ notices: { firstOpen: 'shown', bannersVisible: 'shown' } }); // the popup showed it
  await h.emit('runtime.onInstalled', UPDATE);
  assert.deepEqual(h.chrome._.storage.local.notices, { firstOpen: 'shown', bannersVisible: 'shown' });

  const on = setup({ tabs: [] });
  await on.start();
  await on.emit('runtime.onInstalled', UPDATE);
  assert.deepEqual(on.chrome._.storage.local.notices, { firstOpen: 'shown' }, 'auto-reject on: no banners notice');
});

test('policy reasons: tab-unknown, then needs-reload, each with reload-tab', async () => {
  const h = setup();
  await h.start();
  let decision = plain(await h.CJPolicy.forTab(1));
  assert.deepEqual(decision.reasons.map((r) => r.reason), ['tab-unknown']);
  assert.deepEqual(decision.actions, [{ reason: 'tab-unknown', action: 'reload-tab' }]);
  assert.equal(decision.mode, 'stand-down');

  await h.message(READY(true), SUB); // the top frame has not reported yet
  decision = plain(await h.CJPolicy.forTab(1));
  assert.deepEqual(decision.actions, [
    { reason: 'needs-reload', action: 'reload-tab' }, { reason: 'tab-unknown', action: 'reload-tab' },
  ]);
  assert.equal(decision.mode, 'stand-down');

  await h.message(READY(false), TOP);
  decision = plain(await h.CJPolicy.forTab(1));
  assert.deepEqual(decision.actions, [{ reason: 'needs-reload', action: 'reload-tab' }]);
  assert.equal(decision.mode, 'stand-down');
});

test('incognito reset note while an incognito window stays open', async () => {
  const h = setup({
    tabs: [],
    windows: [{ id: 1, incognito: false }, { id: 2, incognito: true }, { id: 3, incognito: true }],
  });
  await h.start();
  const startedAt = h.clock.now();
  assert.deepEqual(h.chrome._.storage.session.meta, { startedAt, incognitoReset: true });
  // Pauses, resumes and automatic pauses made in incognito since the reload.
  const auto = { 'd.test': { kind: 'banner', reason: 'auto-page-covered', since: startedAt, until: startedAt + 604800000 } };
  await h.chrome.storage.session.set({ incognitoPauses: ['b.test'], incognitoResumes: ['c.test'], incognitoAutoPauses: auto });

  h.chrome._.removeWindow(2);
  await h.emit('windows.onRemoved', 2);
  assert.deepEqual(h.chrome._.storage.session.meta, { startedAt, incognitoReset: true }, 'an incognito window is still open');
  assert.deepEqual([h.chrome._.storage.session.incognitoPauses, h.chrome._.storage.session.incognitoResumes], [['b.test'], ['c.test']]);
  assert.deepEqual(h.chrome._.storage.session.incognitoAutoPauses, auto);

  h.chrome._.removeWindow(3);
  await h.emit('windows.onRemoved', 3);
  assert.deepEqual(h.chrome._.storage.session.meta, { startedAt, incognitoReset: false });
  assert.equal(h.chrome._.storage.session.incognitoPauses, undefined);
  assert.equal(h.chrome._.storage.session.incognitoResumes, undefined);
  assert.equal(h.chrome._.storage.session.incognitoAutoPauses, undefined);
});

// Task 8's record rules hold for CONTENT_READY (ruling R16).

test("CONTENT_READY from the tab's earlier top document changes nothing", async () => {
  const OLD = sender(0, 'OLD', A_URL);
  const h = setup({ tabs: [{ id: 1, url: A_URL, frames: [frameOf(TOP, -1)] }], session: RUNNING });
  await h.start();
  await h.emit('webNavigation.onCommitted', commitOf('OLD', A_URL));
  await h.emit('webNavigation.onCommitted', commitOf('TOP', A_URL));
  const before = await h.record();
  const badges = h.badges().length;
  await h.message(READY(true), OLD);
  assert.deepEqual(await h.record(), before);
  assert.equal(before.needsReload, false);
  assert.equal(h.badges().length, badges, 'the badge is not touched');
});

test("CONTENT_READY from a prerendering page marks only its own doc; shown, the page clears the tab's mark", async () => {
  const NEXT_URL = 'https://a.test/next';
  const PRE = sender(7, 'PRE', NEXT_URL, { documentLifecycle: 'prerender' });
  const h = setup({ tabs: [{ id: 1, url: A_URL, frames: [...A_FRAMES, frameOf(PRE, -1, 'prerender')] }] });
  await h.start();
  await h.message(READY(true), PRE);
  let record = await h.record();
  assert.deepEqual([record.topDocumentId, ...flagsOf(record)], ['TOP', true, false, null], 'the shown page stays unknown');
  assert.deepEqual([record.docs.PRE.prerender, record.docs.PRE.contentReady], [true, true]);
  assert.deepEqual(h.badges(), []);

  await h.message(READY(true), SUB); // the shown page has traces
  assert.deepEqual(h.badges(), ['!']);
  const shown = sender(0, 'PRE', NEXT_URL, { tab: { ...TAB_A, url: NEXT_URL } });
  h.chrome._.setFrames(1, [frameOf(shown, -1)]);
  await h.message({ type: 'PAGE_EVENT', kind: 'prerender-activated' }, shown);
  record = await h.record();
  assert.deepEqual([record.topDocumentId, ...flagsOf(record)], ['PRE', false, false, null]);
  assert.deepEqual(h.badges(), ['!', '']);
});

test('CONTENT_READY from a closed tab leaves no record', async () => {
  const h = setup();
  await h.start();
  await h.emit('tabs.onRemoved', 1, { windowId: 1, isWindowClosing: false });
  await h.message(READY(true), TOP);
  assert.equal(await h.record(), null);
  assert.deepEqual(h.badges(), []);
});

// 1.1.2's stylesheet (insertCSS, origin USER) outlives an update; content.js cannot see it.

test('an update marks the tabs that hold 1.1.2 stylesheet: a paused hostname', async () => {
  const h = setup({
    tabs: [
      { id: 1, url: PAUSED_URL, frames: [frameOf(P_TOP, -1)] },
      { id: 2, url: 'https://paused.test/', frames: [frame(0, -1, 'B-TOP', 'https://paused.test/')] }, // 1.1.2 matched hostnames exactly
      { id: 3, url: 'https://accounts.google.com/' },
      { id: 4, url: 'chrome://extensions/' },
    ],
    sync: { pausedDomains: ['www.paused.test', 'accounts.google.com'] },
  });
  await h.start();
  await h.emit('runtime.onInstalled', UPDATE);
  assert.deepEqual(flagsOf(await h.record(1)), [true, true, '!']);
  assert.deepEqual(flagsOf(await h.record(2)), [true, false, null]);
  assert.equal(await h.record(3), null);
  assert.equal(await h.record(4), null);
  assert.deepEqual([h.badges(1), h.badges(2)], [['!'], []]);

  await h.message(READY(false), P_TOP);
  assert.deepEqual(flagsOf(await h.record(1)), [false, true, '!'], "its top frame's report keeps the mark");
});

test('an update with auto-reject off marks every open web tab; an install marks none', async () => {
  const tabs = [
    { id: 1, url: A_URL, frames: A_FRAMES },
    { id: 2, url: 'http://b.test/', frames: [frame(0, -1, 'B-TOP', 'http://b.test/')] },
    { id: 3, url: 'https://login.microsoftonline.com/' },
  ];
  const h = setup({ tabs, sync: AUTO_REJECT_OFF });
  await h.start();
  await h.emit('runtime.onInstalled', UPDATE);
  assert.deepEqual([flagsOf(await h.record(1)), flagsOf(await h.record(2)), await h.record(3)], [[true, true, '!'], [true, true, '!'], null]);

  const installed = setup({ tabs, sync: AUTO_REJECT_OFF });
  await installed.start();
  await installed.emit('runtime.onInstalled', { reason: 'install' });
  assert.deepEqual([flagsOf(await installed.record(1)), flagsOf(await installed.record(2))], [[true, false, null], [true, false, null]]);
  assert.equal(installed.chrome._.storage.local.notices, undefined);
});

test("the cleanup takes out the engine's prehide style and 1.1.2's styles, as content.js finds them", async () => {
  const h = setup();
  await h.start();
  const cleanup = h.injections().at(-1);

  // One frame: content.js is injected, then the cleanup runs in the same isolated world.
  const styles = [
    { id: '', textContent: `.cookie-banner${HIDE_BLOCK}` }, // 1.1.2's
    { id: 'autoconsent-prehide', textContent: '.x{opacity:0}' }, // the engine's prehide
    { id: 'site-theme', textContent: `.menu${HIDE_BLOCK}` }, // the site's own, with an id
    { id: '', textContent: 'body{margin:0}' }, // the site's own
  ].map((s) => ({ ...s, remove() { styles.splice(styles.indexOf(this), 1); } }));
  const select = {
    'style:not([id])': () => styles.filter((s) => !s.id),
    'style#autoconsent-prehide': () => styles.filter((s) => s.id === 'autoconsent-prehide'),
    '[style]': () => [],
  };
  const document = {
    readyState: 'complete',
    addEventListener() {},
    querySelectorAll(selector) {
      if (!select[selector]) throw new Error(`unexpected selector ${selector}`);
      return select[selector]();
    },
  };
  const pageChrome = createChrome({ clock: createClock() });
  const world = vm.createContext({ chrome: pageChrome, document, window: { addEventListener() {} } });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'content.js'), 'utf8'), world);
  vm.runInContext(`(${cleanup.func})()`, world);

  assert.deepEqual(styles.map((s) => s.id || s.textContent), ['site-theme', 'body{margin:0}']);
  const sent = pageChrome._.calls.filter((c) => c.api === 'runtime.sendMessage').map((c) => plain(c.args[0]));
  assert.deepEqual(sent, [{ type: 'CONTENT_READY', legacyTraces: true }], 'content.js saw the 1.1.2 style first');
});

test('a startup step that fails is logged, and the listeners still run', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const h = setup({ prepare: (chrome) => { chrome._.storage.session = null; } }); // session storage fails
  await h.start();
  assert.ok(warn.mock.calls.some((c) => /^Cookie Jar: /.test(String(c.arguments[0]))), 'logged');
  h.chrome._.storage.session = {};
  assert.deepEqual(await h.message({ type: 'GET_PAUSES', incognito: false }), { sites: [], unsynced: [] });
});

test('RELOAD_TAB reloads the tab and says whether it could', async () => {
  const h = setup({ session: RUNNING });
  await h.start();
  assert.deepEqual(await h.message({ type: 'RELOAD_TAB', tabId: 1 }), { ok: true });
  assert.deepEqual(h.chrome._.calls.filter((c) => c.api === 'tabs.reload').map((c) => c.args[0]), [1]);
  assert.deepEqual(await h.message({ type: 'RELOAD_TAB', tabId: 99 }), { ok: false });
});

// Worker-start flags never hold a page this extension instance's scripts already run
// in (ruling R17), and only an update from 1.1.2 or before marks tabs for 1.1.2's
// stylesheet (R18, compared as numbers since the final review's M1).

test("an engine init queued behind the start comes from this instance's page: enabled, and the tab is known", async () => {
  const h = setup({ prepare: (chrome) => chrome._.onExecuteScript(probeFinds(false)) });
  // The page's engine started before the worker did: its init waits for the start,
  // which marks the tab unknown (the probe did not find content.js there).
  await h.message(INIT(A_URL), TOP);
  await h.start();
  assert.deepEqual(h.sent('initResp').map((s) => [s.options.documentId, s.msg.config.enabled]), [['TOP', true]]);
  const record = await h.record();
  assert.deepEqual([record.topDocumentId, ...flagsOf(record)], ['TOP', false, false, null]);
  assert.equal(h.injections().length, 3, 'the tab was probed, then marked and re-injected');
});

test("a start leaves alone a page that already runs this instance's content.js", async () => {
  const h = setup({ prepare: (chrome) => chrome._.onExecuteScript(probeFinds(true)) });
  await h.start();
  assert.deepEqual(h.injections().map((i) => plain(i.target)), [{ tabId: 1, documentIds: ['TOP'] }], 'the probe only: nothing injected');
  assert.equal(await h.record(), null, 'not marked unknown');
});

test('an init from a page whose commit the worker missed is not held by the flag of the page before', async () => {
  const NEXT_URL = 'https://a.test/next';
  const NEXT = sender(0, 'NEXT', NEXT_URL, { tab: { ...TAB_A, url: NEXT_URL } });
  const h = setup({ prepare: (chrome) => chrome._.onExecuteScript(probeFinds(false)) });
  await h.start(); // unknown, about TOP
  h.chrome._.setFrames(1, [frameOf(NEXT, -1)]); // the tab shows NEXT now; its commit never reached the worker
  await h.message(INIT(NEXT_URL), NEXT);
  assert.deepEqual(h.sent('initResp').map((s) => [s.options.documentId, s.msg.config.enabled]), [['NEXT', true]]);
});

test("the update's sheet marking is about the page shown then: a later page is not held by it", async () => {
  const h = setup({
    tabs: [{ id: 1, url: PAUSED_URL, frames: [frameOf(P_TOP, -1)] }],
    sync: { pausedDomains: ['www.paused.test'] },
    session: RUNNING, // no re-injection: only the update flags the tab
  });
  await h.start();
  await h.emit('runtime.onInstalled', UPDATE);
  const record = await h.record();
  assert.deepEqual([record.topDocumentId, record.seenTopDocs, ...flagsOf(record)], ['P-TOP', ['P-TOP'], false, true, '!']);
  assert.equal((await reasonsAt(h, PAUSED_URL, 'P-TOP'))[0], 'needs-reload', 'the page shown at the update');
  assert.equal((await reasonsAt(h, PAUSED_URL, 'NEXT')).includes('needs-reload'), false, 'a later page, whose commit the worker missed');
});

test("the page's own init clears unknown, and its needsReload still holds", async () => {
  const h = setup({
    tabs: [{ id: 1, url: PAUSED_URL, frames: [frameOf(P_TOP, -1)] }],
    sync: { pausedDomains: ['www.paused.test'] },
    prepare: (chrome) => chrome._.onExecuteScript(probeFinds(false)),
  });
  await h.start();
  await h.emit('runtime.onInstalled', UPDATE); // unknown and needsReload, both about P-TOP
  const reasons = await reasonsAt(h, PAUSED_URL, 'P-TOP');
  assert.deepEqual([reasons[0], reasons.includes('tab-unknown')], ['needs-reload', false], "this instance's engine runs in P-TOP");
  await h.message(INIT(PAUSED_URL), P_TOP);
  assert.deepEqual(flagsOf(await h.record()), [false, true, '!']);
  assert.deepEqual(h.badges(), ['!']);
});

test("a sub-frame's init proves nothing about its page: the tab stays unknown", async () => {
  const h = setup({ prepare: (chrome) => chrome._.onExecuteScript(probeFinds(false)) });
  await h.start();
  await h.message(INIT(SUB.url), SUB);
  assert.equal((await h.record()).unknown, true);
  // The policy as the engine asks it for a sub-frame: no top document in the hint.
  const decision = plain(await h.CJPolicy.forFrame(1, SUB.url, { topUrl: A_URL, incognito: false, prerender: false }));
  assert.deepEqual(decision.reasons.map((r) => r.reason), ['tab-unknown']);
});

test("a prerendering page's init does not vouch for the tab's page", async () => {
  const PRE_URL = 'https://a.test/next';
  const PRE = sender(7, 'PRE', PRE_URL, { documentLifecycle: 'prerender' });
  // The tab's main frame cannot be read at the start: the record knows no top document.
  const h = setup({ tabs: [{ id: 1, url: A_URL, frames: [frameOf(PRE, -1, 'prerender')] }] });
  await h.start();
  await h.message(INIT(PRE_URL), PRE);
  assert.deepEqual(h.sent('initResp').map((s) => [s.options.documentId, s.msg.config.enabled]), [['PRE', false]]);
  assert.equal((await h.record()).unknown, true);
});

test('an init that takes the top over from a page with the ! mark takes the mark off the badge', async () => {
  const NEXT_URL = 'https://a.test/next';
  const NEXT = sender(0, 'NEXT', NEXT_URL, { tab: { ...TAB_A, url: NEXT_URL } });
  const h = setup();
  await h.start();
  await h.message(READY(true), TOP);
  h.chrome._.setFrames(1, [frameOf(NEXT, -1)]); // the reloaded page: its init comes before its commit
  await h.message(INIT(NEXT_URL), NEXT);
  const record = await h.record();
  assert.deepEqual([record.topDocumentId, ...flagsOf(record)], ['NEXT', false, false, null]);
  assert.deepEqual(h.badges(), ['!', '']);
  await h.emit('webNavigation.onCommitted', commitOf('NEXT', NEXT_URL));
  assert.equal(h.badges().at(-1), '');
});

test('a page that does not answer the probe in time is marked, as when the probe fails', async () => {
  // A busy page: the probe waits for its main thread.
  const h = setup({ prepare: (chrome) => chrome._.onExecuteScript((injection) => (isProbe(injection) ? new Promise(() => {}) : undefined)) });
  await flush();
  assert.equal(await h.record(), null, 'the start waits for the answer');
  await h.clock.advance(500);
  assert.deepEqual(flagsOf(await h.record()), [true, false, null]);
  await h.start();
  assert.equal(h.injections().length, 3, 'the probe, then content.js and the cleanup');
});

test('only an update from 1.1.2 or before marks tabs for its stylesheet', async () => {
  const MARKED = [false, true, '!'];
  // 1.1.2 -> 1.1.3 and 1.0.9 -> 1.2.0 mark; 1.2.0 -> 1.2.1 and 1.1.3 -> 1.2.0 do not (no
  // version after 1.1.2 adds the sheet). A version that cannot be read counts as 1.1.2's.
  for (const [previousVersion, flags] of [
    ['1.1.2', MARKED], ['1.0.9', MARKED], ['1.1', MARKED], ['1.2.0', null], ['1.1.3', null], ['1.10.0', null], ['2.0.0', null],
    [undefined, MARKED], ['', MARKED], ['1.x', MARKED],
  ]) {
    const h = setup({ tabs: [{ id: 1, url: A_URL, frames: [frameOf(TOP, -1)] }], sync: AUTO_REJECT_OFF, session: RUNNING });
    await h.start();
    await h.emit('runtime.onInstalled', { reason: 'update', previousVersion });
    assert.deepEqual(flagsOf(await h.record()), flags, `previousVersion ${JSON.stringify(previousVersion)}`);
  }
});

// R54: removeCSS takes 1.1.2's USER-origin sheet out of an open tab when its text matches
// 1.1.2's byte for byte (test/e2e/update.spec.js, legacy-sheet-removal, shows it in a
// browser). 1.1.2 inserted the sheet at each page load and each navigation in place, and each copy
// needs its own call: the worker makes up to a ceiling of them, one after another.
const removals = (h) => h.chrome._.calls.filter((c) => c.api === 'scripting.removeCSS').map((c) => plain(c.args[0]));
const removalsOf = (h, tabId) => removals(h).filter((r) => r.target.tabId === tabId);
// The chrome whose removeCSS rejects for that tab, counting the calls made to it in `asked`.
const removeFailsIn = (tabId, asked) => (chrome) => new Proxy(chrome, {
  get(target, prop) {
    if (prop !== 'scripting') return target[prop];
    return new Proxy(target.scripting, {
      get: (scripting, method) => (method !== 'removeCSS' ? scripting[method]
        : (details) => {
        if (details.target.tabId !== tabId) return scripting.removeCSS(details);
        asked.push(details.target.tabId);
        return Promise.reject(new Error('Cannot access contents of the page'));
      }),
    });
  },
});

test('an update from 1.1.2 or before calls removeCSS with LEGACY_SHEET_CSS, origin USER, on each tab it marks; an update from 1.2.0 or 1.10.0 never calls it', async () => {
  const tabs = [
    { id: 1, url: PAUSED_URL, frames: [frameOf(P_TOP, -1)] },
    { id: 2, url: 'https://b.test/', frames: [frame(0, -1, 'B-TOP', 'https://b.test/')] },
    { id: 3, url: 'https://c.test/', frames: [frame(0, -1, 'C-TOP', 'https://c.test/')], discarded: true },
    { id: 4, url: 'chrome://extensions/' },
  ];
  // Auto-reject on, paused on one hostname: only that tab holds 1.1.2's sheet.
  const paused = setup({ tabs, sync: { pausedDomains: ['www.paused.test'] }, session: RUNNING });
  await paused.start();
  await paused.emit('runtime.onInstalled', UPDATE);
  const sheet = paused.CJLifecycle.LEGACY_SHEET_CSS;
  assert.equal(sheet.length, 6271, "1.1.2's text is 6271 characters long");
  assert.ok(sheet.startsWith('#cookie-consent-banner,\n#cookie-consent,\n') && sheet.endsWith(HIDE_BLOCK), 'the selectors, then its four hides');
  assert.ok(sheet.includes(HIDE_BLOCK + '\n:root #cookie-consent-banner,'), 'the second rule repeats each selector under :root');
  const call = (tabId) => ({ target: { tabId, allFrames: true }, css: sheet, origin: 'USER' });
  const ceiling = paused.CJLifecycle.LEGACY_SHEET_REMOVALS;
  assert.ok(ceiling >= 32, 'a tab that navigated in place holds many copies: the number is a ceiling');
  assert.deepEqual(removals(paused), Array.from({ length: ceiling }, () => call(1)), 'the tab marked is asked up to the ceiling, none of the others');

  // Auto-reject off: every open web tab that is not discarded.
  const off = setup({ tabs, sync: AUTO_REJECT_OFF, session: RUNNING });
  await off.start();
  await off.emit('runtime.onInstalled', UPDATE);
  assert.deepEqual([removalsOf(off, 1).length, removalsOf(off, 2).length, removalsOf(off, 3).length, removalsOf(off, 4).length], [ceiling, ceiling, 0, 0]);
  assert.ok(removals(off).every((r) => r.css === sheet && r.origin === 'USER' && r.target.allFrames === true));

  // A page whose content.js has already reported is marked, so it is cleaned too.
  const reported = setup({ sync: AUTO_REJECT_OFF });
  await reported.start();
  await reported.message(READY(false), TOP);
  await reported.emit('runtime.onInstalled', UPDATE);
  assert.equal(removalsOf(reported, 1).length, ceiling);

  // 1.2.0 and later added no sheet: nothing to take out, and nothing marked.
  for (const previousVersion of ['1.2.0', '1.10.0', '1.1.3', '2.0.0']) {
    const later = setup({ tabs, sync: AUTO_REJECT_OFF, session: RUNNING });
    await later.start();
    await later.emit('runtime.onInstalled', { reason: 'update', previousVersion });
    assert.deepEqual(removals(later), [], `from ${previousVersion}`);
  }
  const installed = setup({ tabs, sync: AUTO_REJECT_OFF, session: RUNNING });
  await installed.start();
  await installed.emit('runtime.onInstalled', { reason: 'install' });
  assert.deepEqual(removals(installed), []);
});

test('a tab where removeCSS throws is skipped; no tab record changes (PC31)', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const tabs = [
    { id: 1, url: A_URL, frames: [frameOf(TOP, -1)] },
    { id: 2, url: 'https://b.test/', frames: [frame(0, -1, 'B-TOP', 'https://b.test/')] },
  ];
  const asked = [];
  const h = setup({ tabs, sync: AUTO_REJECT_OFF, session: RUNNING, wrap: removeFailsIn(1, asked) });
  await h.start();
  await h.emit('runtime.onInstalled', UPDATE);
  assert.deepEqual(asked, [1], 'a tab that refuses is not asked again');
  assert.equal(removalsOf(h, 2).length, h.CJLifecycle.LEGACY_SHEET_REMOVALS, 'the others are cleaned');
  assert.ok(warned(warn, /^Cookie Jar: could not take 1\.1\.2's stylesheet out of a tab/));
  // The marks stay, taken out or not: the person reloads (PC31).
  assert.deepEqual([flagsOf(await h.record(1)), flagsOf(await h.record(2))], [[false, true, '!'], [false, true, '!']]);
  assert.deepEqual([h.badges(1), h.badges(2)], [['!'], ['!']]);
  assert.equal(h.chrome._.storage.local.notices.bannersVisible, 'pending', "the update's notices are still written");
});

test('an update writes its notices while a page never answers removeCSS; the other tabs still get their calls', async () => {
  const tabs = [
    { id: 1, url: A_URL, frames: [frameOf(TOP, -1)] },
    { id: 2, url: 'https://b.test/', frames: [frame(0, -1, 'B-TOP', 'https://b.test/')] },
  ];
  const hungCalls = [];
  const hangsIn = (tabId) => (chrome) => new Proxy(chrome, {
    get(target, prop) {
      if (prop !== 'scripting') return target[prop];
      return new Proxy(target.scripting, {
        get: (scripting, method) => (method !== 'removeCSS' ? scripting[method]
          : (details) => {
            if (details.target.tabId !== tabId) return scripting.removeCSS(details);
            hungCalls.push(tabId);
            return new Promise(() => {});
          }),
      });
    },
  });
  const h = setup({ tabs, sync: AUTO_REJECT_OFF, session: RUNNING, wrap: hangsIn(1) });
  await h.start();
  h.chrome._.emit('runtime.onInstalled', UPDATE); // never settles: tab 1's removal does not
  for (let i = 0; i < 50; i++) await flush();
  assert.deepEqual(h.chrome._.storage.local.notices, { firstOpen: 'shown', bannersVisible: 'pending' }, 'the notices are written');
  assert.deepEqual(hungCalls, [1], 'the hung tab is asked once, and waited for');
  assert.equal(removalsOf(h, 2).length, h.CJLifecycle.LEGACY_SHEET_REMOVALS, 'the other tab still gets its calls');
  assert.deepEqual([flagsOf(await h.record(1)), flagsOf(await h.record(2))], [[false, true, '!'], [false, true, '!']]);
});

// A start stays fast with many tabs, and a doc without the engine's entry is no error
// (ruling R19).

test('a start probes every tab at once and flags them in one write: done after one probe timeout', async () => {
  const tabs = Array.from({ length: 50 }, (_, i) => {
    const url = `https://t${i + 1}.test/`;
    return { id: i + 1, url, frames: [{ frameId: 0, parentFrameId: -1, documentId: `D${i + 1}`, url, documentLifecycle: 'active' }] };
  });
  // Busy pages: no probe is answered, so each takes the whole 500 ms.
  const h = setup({ tabs, prepare: (chrome) => chrome._.onExecuteScript((injection) => (isProbe(injection) ? new Promise(() => {}) : undefined)) });
  let started = false;
  h.ready.then(() => { started = true; });
  await flush();
  assert.equal(started, false, 'the probes are waiting');
  await h.clock.advance(500);
  await flush();
  assert.equal(started, true, 'one probe timeout, not 50');
  assert.equal(h.tabsWrites(), 1, 'every flag in one write');
  for (const t of tabs) {
    const record = await h.record(t.id);
    assert.deepEqual([record.topDocumentId, ...flagsOf(record)], [`D${t.id}`, true, false, null], `tab ${t.id}`);
  }
  assert.equal(h.injections().length, 50 * 3, 'each tab: the probe, content.js and the cleanup');
});

test('discarded tabs are left as they are, at a start and at an update; the update marks the others in one write', async () => {
  const tabs = [
    { id: 1, url: A_URL, frames: A_FRAMES, discarded: true },
    { id: 2, url: 'https://b.test/', frames: [frame(0, -1, 'B-TOP', 'https://b.test/')] },
    { id: 3, url: 'https://c.test/', frames: [frame(0, -1, 'C-TOP', 'https://c.test/')] },
  ];
  const h = setup({ tabs, sync: AUTO_REJECT_OFF });
  await h.start();
  assert.equal(h.injections().some((i) => i.target.tabId === 1), false, 'nothing runs in a discarded tab');
  assert.equal(await h.record(1), null);
  assert.deepEqual([flagsOf(await h.record(2)), flagsOf(await h.record(3))], [[true, false, null], [true, false, null]]);
  const writes = h.tabsWrites();
  await h.emit('runtime.onInstalled', UPDATE);
  assert.equal(await h.record(1), null, 'its next load holds no 1.1.2 sheet');
  assert.deepEqual([flagsOf(await h.record(2)), flagsOf(await h.record(3))], [[true, true, '!'], [true, true, '!']]);
  assert.equal(h.tabsWrites() - writes, 1, 'the update marks in one write');
  assert.deepEqual([h.badges(1), h.badges(2), h.badges(3)], [[], ['!'], ['!']]);
});

test("a decision for a doc without the engine's entry changes nothing, and nothing is logged", async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const h = setup({ session: RUNNING });
  await h.start();
  await h.message(READY(false), TOP); // content.js's doc: no engine entry
  const before = await h.record();
  assert.equal(await h.CJTabs.recordDecision(1, 'TOP', 'left-alone', 'typing'), false);
  assert.deepEqual(await h.record(), before);
  assert.equal(warn.mock.callCount(), 0);
});

// Re-injection reaches the frames the manifest reaches, never a sign-in provider's, and
// never flags unknown a page whose content.js has reported (Phase 1's review).

test("re-injection skips sign-in provider frames: content.js reaches the tab's other frames, and about:blank frames only under a frame it runs in", async () => {
  const frames = [
    frame(0, -1, 'TOP', A_URL),
    frame(1, 0, 'AD', 'https://ads.test/frame'),
    frame(2, 0, 'GOOGLE', 'https://accounts.google.com/gsi/iframe'), // a sign-in provider's frame
    frame(3, 0, 'OKTA', 'https://acme.okta.com/login/frame'), // one under a provider's suffix
    frame(4, 0, 'EDITOR', 'about:blank'), // under the page
    frame(5, 1, 'AD-DOC', 'about:srcdoc'), // under the ad's frame
    frame(6, 4, 'NESTED', 'about:blank'), // under about:blank, under the page
    frame(7, 2, 'G-BLANK', 'about:blank'), // under the sign-in frame
    frame(8, 7, 'G-NESTED', 'about:srcdoc'), // under about:blank, under the sign-in frame
    frame(9, 0, 'EXTENSION', 'chrome-extension://abcdefghijklmnop/panel.html'), // no web page
    frame(10, 0, 'DATA', 'data:text/html,<p>hi</p>'), // match_about_blank does not reach data: frames
    { frameId: 11, parentFrameId: 0, url: 'https://ads.test/old' }, // no document to name
  ];
  const h = setup({ tabs: [{ id: 1, url: A_URL, frames }] });
  await h.start();
  const [probe, ...injections] = h.injections();
  assert.deepEqual(plain(probe.target), { tabId: 1, documentIds: ['TOP'] });
  const target = { tabId: 1, documentIds: ['TOP', 'AD', 'EDITOR', 'AD-DOC', 'NESTED'] };
  assert.deepEqual(injections.map((i) => plain(i.target)), [target, target], 'the page scripts, then the cleanup, in the same frames');
  assert.deepEqual(plain(injections[0].files), CONTENT_FILES);
  assert.deepEqual(flagsOf(await h.record()), [true, false, null], 'unknown until its content.js reports');
});

// A wrap for setup: the worker's chrome, whose webNavigation.getAllFrames rejects after
// its first n answers (the tab has gone, say).
const framesUnreadableAfter = (n) => (chrome) => {
  let reads = 0;
  const webNavigation = new Proxy(chrome.webNavigation, {
    get: (nav, name) => (name !== 'getAllFrames' ? nav[name]
      : (details) => (reads++ < n ? nav.getAllFrames(details) : Promise.reject(new Error('No tab with id: 1.')))),
  });
  return new Proxy(chrome, { get: (target, prop) => (prop === 'webNavigation' ? webNavigation : target[prop]) });
};

test('a tab whose frames cannot be read gets no injection and is not left unknown', async () => {
  // No frames to read at all: no probe, no page scripts, no cleanup.
  const none = setup({ tabs: [{ id: 1, url: A_URL }] });
  await none.start();
  assert.deepEqual(none.injections(), []);
  assert.deepEqual(flagsOf(await none.record()), [false, false, null]);

  // Frames read for the probe, but no longer for the injection.
  const gone = setup({ wrap: framesUnreadableAfter(1) });
  await gone.start();
  assert.deepEqual(gone.injections().map((i) => plain(i.target)), [{ tabId: 1, documentIds: ['TOP'] }], 'the probe only');
  const record = await gone.record();
  assert.deepEqual([record.topDocumentId, ...flagsOf(record)], ['TOP', false, false, null]);

  // Frames of which none is one Cookie Jar runs in: the tab has moved to a sign-in provider's page.
  const moved = setup({ tabs: [{ id: 1, url: A_URL, frames: [frame(0, -1, 'IDP', 'https://login.microsoftonline.com/common')] }] });
  await moved.start();
  assert.deepEqual(moved.injections().map((i) => plain(i.target)), [{ tabId: 1, documentIds: ['IDP'] }], 'the probe only');
  assert.deepEqual(flagsOf(await moved.record()), [false, false, null]);
});

test('an injection that fails is tried once more with the frames read again, and the cleanup goes where the page scripts went; a second failure drops the tab', async () => {
  // Chrome refuses the whole call when one of its documents has gone: here the ad frame
  // navigates between the read of the frames and the injection.
  const STALE = { tabId: 1, documentIds: ['TOP', 'SUB'] };
  const FRESH = { tabId: 1, documentIds: ['TOP', 'SUB-2'] };
  const adNavigatesOnce = (chrome) => chrome._.onExecuteScript((injection) => {
    if (isProbe(injection)) return [{ frameId: 0, documentId: 'TOP', result: false }];
    if (!injection.target.documentIds.includes('SUB')) return undefined;
    chrome._.setFrames(1, [frameOf(TOP, -1), frame(4, 0, 'SUB-2', 'https://ads.test/next')]);
    throw new Error('No document with id SUB in tab with id 1');
  });
  const what = (injection) => [plain(injection.target), injection.files ? plain(injection.files) : typeof injection.func];

  const h = setup({ prepare: adNavigatesOnce });
  await h.start();
  assert.deepEqual(h.injections().slice(1).map(what), [[STALE, CONTENT_FILES], [FRESH, CONTENT_FILES], [FRESH, 'function']]);
  assert.deepEqual(flagsOf(await h.record()), [true, false, null], 'not dropped: unknown until its content.js reports');

  // Both tries refused: the tab is handled as refused, as Chrome's refusal of the whole tab is.
  const refused = setup({
    prepare: (chrome) => chrome._.onExecuteScript((injection) => {
      if (isProbe(injection)) return [{ frameId: 0, documentId: 'TOP', result: false }];
      throw new Error('No document with id SUB in tab with id 1');
    }),
  });
  await refused.start();
  assert.deepEqual(refused.injections().slice(1).map(what), [[STALE, CONTENT_FILES], [STALE, CONTENT_FILES]]);
  assert.deepEqual(flagsOf(await refused.record()), [false, false, null]);

  // Frames that cannot be read again: no try again, and the tab is dropped.
  const unread = setup({ prepare: adNavigatesOnce, wrap: framesUnreadableAfter(2) });
  await unread.start();
  assert.deepEqual(unread.injections().slice(1).map(what), [[STALE, CONTENT_FILES]]);
  assert.deepEqual(flagsOf(await unread.record()), [false, false, null]);
});

test('a re-injection leaves alone a page whose content.js has reported: it is not flagged unknown, and nothing is injected', async () => {
  const h = setup();
  await h.start();
  await h.message(READY(false), TOP);
  const before = h.injections().length;
  // The probe does not find this instance's content.js (the page is busy, say), though it has reported.
  await h.CJLifecycle.reinjectTab(1);
  await flush();
  assert.deepEqual(flagsOf(await h.record()), [false, false, null], 'not unknown: its content.js would not report again');
  assert.equal(h.injections().length - before, 1, 'the probe only: nothing injected');
});

test("a page whose content.js has reported still gets 1.1.2's sheet mark at an update", async () => {
  // At an update, the start re-injects first: the page reports before onInstalled marks it.
  const h = setup({ sync: AUTO_REJECT_OFF });
  await h.start();
  await h.message(READY(false), TOP);
  assert.deepEqual(flagsOf(await h.record()), [false, false, null]);
  await h.emit('runtime.onInstalled', UPDATE);
  assert.deepEqual(flagsOf(await h.record()), [false, true, '!'], 'a reload is asked for: the sheet holds the page');
  assert.deepEqual(h.badges(), ['!'], 'its tab counts as marked');
});

// An older install kept the preferences and the per-site rules in local storage. The start
// copies them to sync once, through the writer (finding M5); the readers only read, and a
// copy that fails leaves them reading the local values (R58).
const LEGACY_PREFS = { mode: 'advanced', autoConsent: { enabled: false }, categories: { analytics: true } };
const LEGACY_RULES = { domains: [{ domain: 'shop.test', overrides: { tracking: true } }], maxAgeDays: 30, blockedPatterns: ['_ga*'] };
const DEFAULT_RULES = { domains: [], maxAgeDays: null, blockedPatterns: [] };
// The calls so far that write storage (set, remove, clear), in any area.
const storageWrites = (h) => h.chrome._.calls.filter((c) => /^storage\.\w+\.(set|remove|clear)$/.test(c.api));
const syncSetsOf = (h, key) => h.chrome._.calls.filter((c) => c.api === 'storage.sync.set' && key in c.args[0]).length;

test('finding M5: the legacy local-to-sync copy runs once, through the writer; getPrefs and getCustomRules never write', async () => {
  const h = setup({ tabs: [], local: { preferences: LEGACY_PREFS, customRules: LEGACY_RULES }, session: RUNNING });
  await h.start();
  assert.deepEqual([h.chrome._.storage.sync.preferences, h.chrome._.storage.sync.customRules], [LEGACY_PREFS, LEGACY_RULES],
    'copied to sync at the start');
  assert.deepEqual([syncSetsOf(h, 'preferences'), syncSetsOf(h, 'customRules')], [1, 1], 'once each');
  await h.CJLifecycle.start(); // the worker starts again: sync holds them now
  assert.deepEqual([syncSetsOf(h, 'preferences'), syncSetsOf(h, 'customRules')], [1, 1], 'a later start copies nothing');

  // The readers only read: with sync holding neither, they give the local values and write nothing.
  delete h.chrome._.storage.sync.preferences;
  delete h.chrome._.storage.sync.customRules;
  const writes = storageWrites(h).length;
  const [prefs, rules] = await Promise.all([h.CJPolicy.getPrefs(), h.CJCookies.getCustomRules()]);
  await Promise.all([h.CJPolicy.getPrefs(), h.CJCookies.getCustomRules()]);
  await flush();
  assert.deepEqual([plain(prefs), plain(rules)], [plain(h.CookiePrefs.mergePrefs(LEGACY_PREFS)), LEGACY_RULES]);
  assert.equal(storageWrites(h).length, writes, 'no reader wrote');

  // The copy waits for the writer: nothing is written while a task holds it, and it reads
  // sync again when its turn comes, so a value stored meanwhile stays.
  let release;
  const held = h.CJState.writer.run(() => new Promise((resolve) => { release = resolve; }));
  const copied = h.CJLifecycle.copyLegacyLocal();
  await flush();
  assert.equal(storageWrites(h).length, writes, 'nothing written while the writer is busy');
  const NEWER = { mode: 'simple', autoConsent: { enabled: true } };
  h.chrome._.storage.sync.preferences = NEWER; // stored meanwhile, by another device say
  release();
  await held;
  await copied;
  assert.deepEqual([h.chrome._.storage.sync.preferences, h.chrome._.storage.sync.customRules], [NEWER, LEGACY_RULES],
    "the value stored meanwhile stays; the rules sync lacked are copied");
});

test('R58: a failed copy into sync leaves getPrefs and getCustomRules returning the local values, not the defaults', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const h = setup({
    tabs: [], local: { preferences: LEGACY_PREFS, customRules: LEGACY_RULES, _originTabUrl: 'https://b.test/' }, session: RUNNING,
    prepare: (chrome) => { chrome._.syncItemQuota = 20; }, // sync is full
  });
  await h.start();
  assert.ok(warned(warn, /^Cookie Jar: could not copy the settings to sync/), 'the failed copy is logged');
  assert.deepEqual([h.chrome._.storage.sync.preferences, h.chrome._.storage.sync.customRules], [undefined, undefined]);
  assert.equal('_originTabUrl' in h.chrome._.storage.local, false, 'the start went on');
  const local = plain(h.CookiePrefs.mergePrefs(LEGACY_PREFS));
  assert.deepEqual([plain(await h.CJPolicy.getPrefs()), plain(await h.CJCookies.getCustomRules())], [local, LEGACY_RULES]);

  // A sync read that fails falls back to the local values.
  h.chrome._.storage.sync = null;
  assert.deepEqual([plain(await h.CJPolicy.getPrefs()), plain(await h.CJCookies.getCustomRules())], [local, LEGACY_RULES]);
  // Only when neither can be read: the defaults.
  h.chrome._.storage.local = null;
  assert.deepEqual([plain(await h.CJPolicy.getPrefs()), plain(await h.CJCookies.getCustomRules())],
    [plain(h.CookiePrefs.mergePrefs(null)), DEFAULT_RULES]);
});
