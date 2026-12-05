// The person's pauses, driven through background.js's listeners against the chrome
// stub (one shared sync area plays every device): PAUSE_SITE, RESUME_SITE, GET_PAUSES
// and IMPORT_PAUSES go through the one writer; a pause takes the engine's styles off
// its site's frames at once; sync full, the pause stays on this device; made in
// incognito, it stays in session storage; and the stores feed the policy and the
// cookie holds.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBackground } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';

// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => structuredClone(value);
// Lets every queued promise chain finish: nothing here waits on a timer.
const flush = () => new Promise((resolve) => setImmediate(resolve));

// A frame as webNavigation.getAllFrames lists it.
const frame = (frameId, parentFrameId, documentId, url, documentLifecycle = 'active') => ({
  frameId, parentFrameId, documentId, url, documentLifecycle, frameType: parentFrameId === -1 ? 'outermost_frame' : 'sub_frame',
});
const ENGINE_STYLE_IDS = ['autoconsent-css-rules', 'autoconsent-prehide'];

// tabs: [{id, url, incognito, frames}]; sync, local, session: what storage holds at startup.
function setup({ tabs = [{ id: 1, url: 'https://www.example.com/' }], sync = {}, local = {}, session = {} } = {}) {
  const clock = createClock();
  const chrome = createChrome({ clock });
  Object.assign(chrome._.storage.sync, structuredClone(sync));
  Object.assign(chrome._.storage.local, structuredClone(local));
  Object.assign(chrome._.storage.session, structuredClone(session));
  for (const t of tabs) {
    chrome._.addTab({ id: t.id, windowId: t.incognito ? 2 : 1, active: false, incognito: Boolean(t.incognito), url: t.url });
    if (t.frames) chrome._.setFrames(t.id, t.frames);
  }
  const sent = [];
  chrome._.onTabMessage((tabId, msg, options) => { sent.push(plain({ tabId, msg, options })); });
  const bg = loadBackground({ chrome, clock });
  bg.get('CJState').now = clock.now;
  const scriptRuns = () => chrome._.calls.filter((c) => c.api === 'scripting.executeScript').map((c) => c.args[0]);
  return {
    chrome,
    bg,
    get CJPauses() { return bg.get('CJPauses'); },
    CJTabs: bg.get('CJTabs'),
    ready: () => bg.get('CJState').ready,
    // A popup or options message through background.js's listener; resolves with its reply.
    async message(msg) {
      const reply = await chrome._.emit('runtime.onMessage', msg, {});
      await flush();
      return plain(reply);
    },
    // An engine message through background.js's listener; resolves with the tab messages it caused.
    async engine(msg, sender) {
      const before = sent.length;
      await chrome._.emit('runtime.onMessage', msg, sender);
      await flush();
      return sent.slice(before);
    },
    // webNavigation.onCommitted for a top-level document.
    async commit(tabId, documentId, url) {
      await chrome._.emit('webNavigation.onCommitted', {
        tabId, frameId: 0, parentFrameId: -1, documentId, url, documentLifecycle: 'active',
        frameType: 'outermost_frame', transitionType: 'link', transitionQualifiers: [],
      });
      await flush();
    },
    scriptRuns,
    // Where executeScript ran, in tab order.
    scriptTargets: () => scriptRuns().map((injection) => plain(injection.target)).sort((a, b) => a.tabId - b.tabId),
    effective: async (incognito) => [...await bg.get('CJPauses').effective(incognito)].sort(),
  };
}

test('pause then resume without awaiting ends unpaused', async () => {
  const h = setup();
  const a = h.message({ type: 'PAUSE_SITE', tabId: 1 }); const b = h.message({ type: 'RESUME_SITE', site: 'example.com', incognito: false });
  await Promise.all([a, b]);
  assert.deepEqual(h.chrome._.storage.sync.pausedSites, []);
  assert.deepEqual(await a, { site: 'example.com', synced: true });
  assert.deepEqual(await h.effective(false), []);
});

test('a quota failure keeps the pause locally and reports synced:false', async () => {
  const h = setup();
  h.chrome._.syncItemQuota = 20; // smaller than any pausedSites list
  assert.deepEqual(await h.message({ type: 'PAUSE_SITE', tabId: 1 }), { site: 'example.com', synced: false });
  assert.equal(h.chrome._.storage.sync.pausedSites, undefined, 'nothing reached sync');
  assert.deepEqual(h.chrome._.storage.local.unsyncedPauses, ['example.com']);
  assert.deepEqual(await h.effective(false), ['example.com']);
  assert.deepEqual(await h.message({ type: 'GET_PAUSES', incognito: false }), { sites: ['example.com'], unsynced: ['example.com'] });

  assert.deepEqual(await h.message({ type: 'RESUME_SITE', site: 'example.com', incognito: false }), { ok: true });
  assert.deepEqual(h.chrome._.storage.local.unsyncedPauses, []);
  assert.deepEqual(await h.effective(false), []);
});

test('an incognito pause stays in session storage and does not hold regular cookies', async () => {
  const h = setup({ tabs: [{ id: 1, url: 'https://www.example.com/', incognito: true }], sync: { pausedSites: ['other.org'] } });
  assert.deepEqual(await h.message({ type: 'PAUSE_SITE', tabId: 1 }), { site: 'example.com', synced: true });
  assert.deepEqual(h.chrome._.storage.session.incognitoPauses, ['example.com']);
  assert.deepEqual(h.chrome._.storage.sync.pausedSites, ['other.org'], 'sync is unchanged');
  assert.equal(h.chrome._.storage.local.unsyncedPauses, undefined, 'nothing written to disk');

  const regular = await h.CJPauses.heldState('0');
  const incognito = await h.CJPauses.heldState('1');
  assert.equal(regular.pausedSites.has('example.com'), false);
  assert.equal(incognito.pausedSites.has('example.com'), true);
  const P = h.bg.get('CookieJarPolicy');
  const cookie = { domain: '.example.com', name: '_ga', path: '/' };
  assert.equal(P.cookieHeld(cookie, regular), false, 'a regular cookie is not held');
  assert.equal(P.cookieHeld(cookie, incognito), true, 'an incognito cookie is held');
  assert.deepEqual(await h.effective(false), ['other.org']);
  assert.deepEqual(await h.effective(true), ['example.com', 'other.org']);
  assert.deepEqual(await h.message({ type: 'GET_PAUSES', incognito: false }), { sites: ['other.org'], unsynced: [] });
  assert.deepEqual(await h.message({ type: 'GET_PAUSES', incognito: true }), { sites: ['example.com', 'other.org'], unsynced: [] });

  await h.message({ type: 'RESUME_SITE', site: 'example.com', incognito: true });
  assert.deepEqual(h.chrome._.storage.session.incognitoPauses, []);
  assert.deepEqual(h.chrome._.storage.sync.pausedSites, ['other.org']);
});

test('pausing removes engine styles in every frame of tabs on that site, and in frames of that site elsewhere', async () => {
  const h = setup({ tabs: [
    { id: 1, url: 'https://paused.com/', frames: [
      frame(0, -1, 'A', 'https://paused.com/'), frame(1, 0, 'B', 'https://other.net/ad'), frame(2, 0, 'BLANK', 'about:blank'),
      // An error page has no engine styles, and Chrome scripts none: in the list it would fail the whole call.
      { ...frame(3, 0, 'ERR', 'https://paused.com/gone'), errorOccurred: true },
    ] },
    { id: 2, url: 'https://other.com/', frames: [
      frame(0, -1, 'D', 'https://other.com/'), frame(1, 0, 'C', 'https://www.paused.com/embed'),
      frame(9, -1, 'PRE', 'https://paused.com/next', 'prerender'), // a page not showing yet: no engine styles to remove
    ] },
    { id: 3, url: 'https://unrelated.org/', frames: [frame(0, -1, 'E', 'https://unrelated.org/')] },
    { id: 4, url: 'https://www.paused.com/', incognito: true, frames: [frame(0, -1, 'F', 'https://www.paused.com/')] },
  ] });
  assert.deepEqual(await h.message({ type: 'PAUSE_SITE', tabId: 1 }), { site: 'paused.com', synced: true });
  assert.deepEqual(h.scriptTargets(), [
    { tabId: 1, documentIds: ['A', 'B'] },
    { tabId: 2, documentIds: ['C'] },
    { tabId: 4, documentIds: ['F'] }, // a regular pause covers incognito tabs too
  ]);
  for (const injection of h.scriptRuns()) {
    assert.equal(typeof injection.func, 'function');
    assert.deepEqual(plain(injection.args), [ENGINE_STYLE_IDS]);
  }

  // A pause made in incognito covers incognito tabs only.
  const i = setup({ tabs: [
    { id: 5, url: 'https://www.inco.org/', incognito: true, frames: [frame(0, -1, 'G', 'https://www.inco.org/')] },
    { id: 6, url: 'https://inco.org/', frames: [frame(0, -1, 'H', 'https://inco.org/')] },
    { id: 7, url: 'https://news.example/', incognito: true, frames: [
      frame(0, -1, 'J', 'https://news.example/'), frame(2, 0, 'K', 'https://inco.org/w'),
    ] },
  ] });
  assert.deepEqual(await i.message({ type: 'PAUSE_SITE', tabId: 5 }), { site: 'inco.org', synced: true });
  assert.deepEqual(i.scriptTargets(), [{ tabId: 5, documentIds: ['G'] }, { tabId: 7, documentIds: ['K'] }]);
});

test('turning auto-reject off removes engine styles in every open web tab', async () => {
  const h = setup({ tabs: [
    { id: 1, url: 'https://a.test/' }, { id: 2, url: 'http://b.test/x' }, { id: 3, url: 'chrome://settings/' },
  ] });
  const setAutoReject = async (enabled) => {
    const { preferences } = await h.chrome.storage.sync.get('preferences');
    await h.chrome.storage.sync.set({ preferences: { ...preferences, autoConsent: { enabled } } });
    await flush();
  };
  await setAutoReject(false); // from nothing stored (on by default) to off
  assert.deepEqual(h.scriptTargets(), [{ tabId: 1, allFrames: true }, { tabId: 2, allFrames: true }]);
  for (const injection of h.scriptRuns()) assert.deepEqual(plain(injection.args), [ENGINE_STYLE_IDS]);

  await setAutoReject(true);
  assert.equal(h.scriptRuns().length, 2, 'turning it on runs nothing');
  await setAutoReject(false);
  assert.equal(h.scriptRuns().length, 4, 'turning it off again runs again');
  await h.chrome.storage.sync.set({ preferences: { autoConsent: { enabled: false }, mode: 'advanced' } });
  await flush();
  assert.equal(h.scriptRuns().length, 4, 'another change while it is off runs nothing');
});

test('a pause holds cookies of frame sites inside the paused tab (G4)', async () => {
  // tab top paused.com with a tracker.net frame -> heldState('0').pausedFrameSites has tracker.net
  const h = setup({ tabs: [
    { id: 1, url: 'https://www.paused.com/', frames: [
      frame(0, -1, 'A', 'https://www.paused.com/'), frame(1, 0, 'B', 'https://px.tracker.net/p'),
    ] },
    { id: 2, url: 'https://other.com/', frames: [frame(0, -1, 'C', 'https://other.com/'), frame(1, 0, 'D', 'https://ads.example/x')] },
  ] });
  await h.message({ type: 'PAUSE_SITE', tabId: 1 });
  const held = await h.CJPauses.heldState('0');
  assert.deepEqual(plain(held.pausedSites), new Set(['paused.com']));
  assert.equal(held.pausedFrameSites.has('tracker.net'), true);
  assert.equal(held.pausedFrameSites.has('ads.example'), false, 'frames in tabs on other sites are not held');
  const P = h.bg.get('CookieJarPolicy');
  assert.equal(P.cookieHeld({ domain: '.tracker.net', name: '_t', path: '/' }, held), true);
  assert.equal(P.cookieHeld({ domain: '.ads.example', name: '_a', path: '/' }, held), false);
});

test('heldState: unknown tabs hold their top site narrowly; runOnLocalSites follows the pref', async () => {
  const h = setup({ tabs: [
    { id: 1, url: 'https://www.unknown.org/' }, { id: 2, url: 'https://known.org/' }, { id: 3, url: 'https://www.fresh.net/' },
  ] });
  await h.CJTabs.updateTab(1, (tab) => Object.assign(tab, { topUrl: 'https://www.unknown.org/', topSite: 'unknown.org', unknown: true }));
  await h.CJTabs.updateTab(2, (tab) => Object.assign(tab, { topUrl: 'https://known.org/', topSite: 'known.org' }));
  await h.CJTabs.updateTab(3, (tab) => Object.assign(tab, { unknown: true })); // no page recorded yet: the tab's URL tells
  let held = await h.CJPauses.heldState('0');
  assert.deepEqual(plain(held.narrowSites), new Set(['fresh.net', 'unknown.org']));
  assert.equal(held.runOnLocalSites, false, 'absent until Task 10');
  await h.chrome.storage.sync.set({ preferences: { runOnLocalSites: true } });
  held = await h.CJPauses.heldState('0');
  assert.equal(held.runOnLocalSites, true);
});

test('startup merge runs once per change and never deletes pausedDomains', async () => {
  const legacy = ['www.example.com', 'shop.example.co.uk'];
  const h = setup({ sync: { pausedDomains: legacy } });
  await h.ready();
  const syncSets = () => h.chrome._.calls.filter((c) => c.api === 'storage.sync.set').length;
  assert.deepEqual(h.chrome._.storage.sync.pausedSites, ['example.co.uk', 'example.com'], 'merged at startup');
  assert.equal(syncSets(), 1);
  await h.CJPauses.migrate();
  assert.equal(syncSets(), 1, 'a second run writes nothing');

  // A device still on 1.1.2 pauses another hostname: the next start merges it, once.
  await h.chrome.storage.sync.set({ pausedDomains: [...legacy, 'www.other.org'] });
  await h.CJPauses.migrate();
  await h.CJPauses.migrate();
  assert.deepEqual(h.chrome._.storage.sync.pausedSites, ['example.co.uk', 'example.com', 'other.org']);
  assert.equal(syncSets(), 3, 'the test\'s own write, then one merge');
  assert.deepEqual(h.chrome._.storage.sync.pausedDomains, [...legacy, 'www.other.org'], 'pausedDomains is never changed');
  assert.deepEqual(h.chrome._.calls.filter((c) => /^storage\.sync\.(remove|clear)$/.test(c.api)), []);

  const empty = setup();
  await empty.ready();
  assert.deepEqual(empty.chrome._.calls.filter((c) => c.api === 'storage.sync.set'), [], 'nothing to merge, nothing written');
});

test('resuming a site removes its 1.1.2 hostnames, so the merge cannot bring it back', async () => {
  const h = setup({ sync: { pausedDomains: ['www.example.com', 'example.com', 'other.org'] } });
  await h.ready();
  await h.message({ type: 'RESUME_SITE', site: 'example.com', incognito: false });
  assert.deepEqual(h.chrome._.storage.sync.pausedDomains, ['other.org']);
  await h.CJPauses.migrate();
  assert.deepEqual(h.chrome._.storage.sync.pausedSites, ['other.org']);
  assert.deepEqual(await h.effective(false), ['other.org']);
});

test('importing pauses merges or replaces, through the site normaliser', async () => {
  const h = setup({
    sync: { pausedSites: ['kept.com'], pausedDomains: ['www.legacy.com', 'www.kept.com'] },
    local: { unsyncedPauses: ['local.com', 'gone.com'] },
  });
  await h.ready();
  assert.deepEqual(h.chrome._.storage.sync.pausedSites, ['kept.com', 'legacy.com'], 'merged at startup');
  const sites = ['https://www.New.com/x', 'co.uk', '*.wild.com', 42, 'kept.com'];
  assert.deepEqual(await h.message({ type: 'IMPORT_PAUSES', sites, mode: 'merge' }), { ok: true });
  assert.deepEqual(h.chrome._.storage.sync.pausedSites, ['kept.com', 'legacy.com', 'new.com']);

  await h.message({ type: 'IMPORT_PAUSES', sites: ['kept.com', 'local.com'], mode: 'replace' });
  assert.deepEqual(h.chrome._.storage.sync.pausedSites, ['kept.com', 'local.com']);
  assert.deepEqual(h.chrome._.storage.sync.pausedDomains, ['www.kept.com']);
  assert.deepEqual(h.chrome._.storage.local.unsyncedPauses, ['local.com']);
  assert.deepEqual(await h.effective(false), ['kept.com', 'local.com']);
});

test('GET_TAB names the active tab\'s site for the popup', async () => {
  const h = setup({ tabs: [] });
  h.chrome._.addTab({ id: 3, windowId: 1, active: true, currentWindow: true, incognito: false, url: 'https://www.shop.example.co.uk/cart' });
  const { tab, site } = await h.message({ type: 'GET_TAB' });
  assert.deepEqual([tab.id, site], [3, 'example.co.uk']);
});

test('the incognito hint comes from the sender\'s tab, not a stale record (R10)', async () => {
  const PAGE = 'https://a.example/';
  const h = setup({ tabs: [{ id: 1, url: PAGE, incognito: true, frames: [frame(0, -1, 'DOC-A', PAGE)] }] });
  await h.message({ type: 'PAUSE_SITE', tabId: 1 });
  assert.deepEqual(h.chrome._.storage.session.incognitoPauses, ['a.example']);
  await h.CJTabs.updateTab(1, (tab) => Object.assign(tab, { incognito: false, topDocumentId: 'DOC-OLD', topUrl: PAGE, topSite: 'a.example' }));
  const init = (documentId, incognito) => h.engine({ type: 'init', url: PAGE }, { tab: { id: 1, incognito, url: PAGE }, frameId: 0, documentId, url: PAGE });

  const [paused] = await init('DOC-A', true);
  assert.equal(paused.msg.config.enabled, false, 'an incognito tab: the incognito pause applies');
  const [regular] = await init('DOC-B', false);
  assert.equal(regular.msg.config.enabled, true, 'a regular tab: the regular profile has no pause for a.example');
});

test('a page back from the cache loses engine styles in the frames of paused sites (R13)', async () => {
  const SHOP = 'https://www.shop.test/';
  const frames = [frame(0, -1, 'DOC-SHOP', SHOP), frame(3, 0, 'DOC-W', 'https://widget.test/w')];
  const idle = setup({ tabs: [{ id: 1, url: SHOP, frames }] });
  await idle.commit(1, 'DOC-SHOP', SHOP);
  await idle.bg.get('CJEngine').onRestore(1, 'DOC-SHOP');
  assert.deepEqual(idle.scriptRuns(), [], 'nothing paused: nothing runs');

  const h = setup({ tabs: [{ id: 1, url: SHOP, frames }], sync: { pausedSites: ['widget.test'] } });
  await h.commit(1, 'DOC-SHOP', SHOP);
  assert.equal((await h.bg.get('CJPolicy').forTab(1)).mode, 'active', 'the shop itself is active');
  await h.bg.get('CJEngine').onRestore(1, 'DOC-SHOP');
  assert.deepEqual(h.scriptTargets(), [{ tabId: 1, documentIds: ['DOC-W'] }]);
});
