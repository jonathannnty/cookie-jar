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

// Cookie Jar's popup page, as a message's sender: only the extension's own pages are answered (CJMessages.handle).
const POPUP = { url: 'chrome-extension://cookiejar-test/popup/popup.html' };

// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => structuredClone(value);
// Lets every queued promise chain finish: nothing here waits on a timer.
const flush = () => new Promise((resolve) => setImmediate(resolve));

// A frame as webNavigation.getAllFrames lists it.
const frame = (frameId, parentFrameId, documentId, url, documentLifecycle = 'active') => ({
  frameId, parentFrameId, documentId, url, documentLifecycle, frameType: parentFrameId === -1 ? 'outermost_frame' : 'sub_frame',
});
const ENGINE_STYLE_IDS = ['autoconsent-css-rules', 'autoconsent-prehide'];

// tabs: [{id, url, incognito, frames}]; sync, local, session: what storage holds at startup,
// in a session the worker has run in already (its start re-injects nothing).
function setup({ tabs = [{ id: 1, url: 'https://www.example.com/' }], sync = {}, local = {}, session = {} } = {}) {
  const clock = createClock();
  const chrome = createChrome({ clock });
  Object.assign(chrome._.storage.sync, structuredClone(sync));
  Object.assign(chrome._.storage.local, structuredClone(local));
  Object.assign(chrome._.storage.session, { meta: { startedAt: 0, incognitoReset: false } }, structuredClone(session));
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
      const reply = await chrome._.emit('runtime.onMessage', msg, POPUP);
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

  // Resuming it in incognito clears the incognito pause. No regular pause held the site,
  // so there is no regular pause to lift for this session either.
  await h.message({ type: 'RESUME_SITE', site: 'example.com', incognito: true });
  assert.deepEqual(h.chrome._.storage.session.incognitoPauses, []);
  assert.equal(h.chrome._.storage.session.incognitoResumes, undefined);
  assert.deepEqual(h.chrome._.storage.sync.pausedSites, ['other.org']);
});

test('in incognito, resuming a regular pause lifts it for this incognito session only (R14)', async () => {
  const h = setup({ tabs: [
    { id: 1, url: 'https://www.example.com/', incognito: true }, { id: 2, url: 'https://example.com/' },
  ], sync: { pausedSites: ['example.com'] } });
  await h.ready();
  const pausedIn = async (incognito) => (await h.message({ type: 'GET_PAUSES', incognito })).sites;
  const diskWrites = () => h.chrome._.calls.filter((c) => /^storage\.(sync|local)\.(set|remove|clear)$/.test(c.api)).length;
  assert.deepEqual(await pausedIn(true), ['example.com'], 'a regular pause counts in incognito');

  const writesBefore = diskWrites();
  const localBefore = structuredClone(h.chrome._.storage.local);
  assert.deepEqual(await h.message({ type: 'RESUME_SITE', site: 'example.com', incognito: true }), { ok: true });
  assert.deepEqual(await pausedIn(true), [], 'resumed in incognito');
  assert.deepEqual(h.chrome._.storage.session.incognitoResumes, ['example.com']);
  assert.deepEqual(h.chrome._.storage.sync.pausedSites, ['example.com'], 'the regular pause stays');
  assert.deepEqual(h.chrome._.storage.local, localBefore, 'local is untouched');
  assert.equal(diskWrites(), writesBefore, 'nothing learned in incognito is written to disk');
  assert.deepEqual(await pausedIn(false), ['example.com'], 'still paused outside incognito');
  assert.equal((await h.CJPauses.heldState('1')).pausedSites.has('example.com'), false);
  assert.equal((await h.CJPauses.heldState('0')).pausedSites.has('example.com'), true);

  // A pause from a regular window applies everywhere again.
  assert.deepEqual(await h.message({ type: 'PAUSE_SITE', tabId: 2 }), { site: 'example.com', synced: true });
  assert.deepEqual(h.chrome._.storage.session.incognitoResumes, []);
  assert.deepEqual(await pausedIn(true), ['example.com'], 'paused in incognito again');

  // So does a pause made in incognito, and an import.
  await h.message({ type: 'RESUME_SITE', site: 'example.com', incognito: true });
  assert.deepEqual(await h.message({ type: 'PAUSE_SITE', tabId: 1 }), { site: 'example.com', synced: true });
  assert.deepEqual(h.chrome._.storage.session.incognitoResumes, []);
  assert.deepEqual(h.chrome._.storage.session.incognitoPauses, ['example.com']);
  await h.message({ type: 'RESUME_SITE', site: 'example.com', incognito: true });
  assert.deepEqual(h.chrome._.storage.session.incognitoPauses, []);
  assert.deepEqual(h.chrome._.storage.session.incognitoResumes, ['example.com']);
  assert.deepEqual(await h.message({ type: 'IMPORT_PAUSES', sites: ['example.com'], mode: 'merge' }), { ok: true });
  assert.deepEqual(h.chrome._.storage.session.incognitoResumes, []);
  assert.deepEqual(await pausedIn(true), ['example.com']);

  // A regular resume tidies the session list too.
  await h.message({ type: 'RESUME_SITE', site: 'example.com', incognito: true });
  await h.message({ type: 'RESUME_SITE', site: 'example.com', incognito: false });
  assert.deepEqual(h.chrome._.storage.session.incognitoResumes, []);
  assert.deepEqual([await pausedIn(false), await pausedIn(true)], [[], []]);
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

test('a document gone since getAllFrames costs only itself its style removal', async () => {
  const h = setup({ tabs: [{ id: 1, url: 'https://paused.com/', frames: [
    frame(0, -1, 'A', 'https://paused.com/'), frame(1, 0, 'AD', 'https://ads.example/rotating'), frame(2, 0, 'C', 'https://other.net/c'),
  ] }] });
  // The ad frame has navigated since: Chrome refuses any call that lists its old document.
  h.chrome._.onExecuteScript(({ target }) => {
    if ((target.documentIds || []).includes('AD')) throw new Error('No document with id AD in tab with id 1');
  });
  assert.deepEqual(await h.message({ type: 'PAUSE_SITE', tabId: 1 }), { site: 'paused.com', synced: true });
  assert.deepEqual(h.scriptRuns().map((injection) => plain(injection.target)), [
    { tabId: 1, documentIds: ['A', 'AD', 'C'] },
    { tabId: 1, documentIds: ['A'] }, { tabId: 1, documentIds: ['AD'] }, { tabId: 1, documentIds: ['C'] },
  ]);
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

test('heldState reads only the tabs of its own cookie store', async () => {
  const h = setup({ tabs: [
    { id: 1, url: 'https://www.paused.com/', incognito: true, frames: [
      frame(0, -1, 'A', 'https://www.paused.com/'), frame(1, 0, 'B', 'https://px.tracker.net/p'),
    ] },
    { id: 2, url: 'https://www.unknown.org/', incognito: true },
  ], sync: { pausedSites: ['paused.com'] } });
  await h.ready();
  await h.CJTabs.updateTab(2, (tab) => Object.assign(tab, { topUrl: 'https://www.unknown.org/', topSite: 'unknown.org', unknown: true }));
  const regular = await h.CJPauses.heldState('0');
  assert.deepEqual(plain(regular.pausedFrameSites), new Set(), 'an incognito tab under a regular pause holds no regular cookies');
  assert.deepEqual(plain(regular.narrowSites), new Set(), 'nor does an unknown incognito tab');
  const incognito = await h.CJPauses.heldState('1');
  assert.equal(incognito.pausedFrameSites.has('tracker.net'), true);
  assert.deepEqual(plain(incognito.narrowSites), new Set(['unknown.org']));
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

test('a replace import without a list of sites is refused and writes nothing', async () => {
  const h = setup({
    sync: { pausedSites: ['kept.com'], pausedDomains: ['www.legacy.com'] }, local: { unsyncedPauses: ['local.com'] },
  });
  await h.ready();
  const writes = () => h.chrome._.calls.filter((c) => /^storage\.\w+\.(set|remove|clear)$/.test(c.api)).length;
  const before = writes();
  for (const sites of [undefined, null, 'kept.com', { 0: 'kept.com' }]) {
    const reply = await h.message({ type: 'IMPORT_PAUSES', sites, mode: 'replace' });
    assert.equal(reply.ok, false, `sites: ${JSON.stringify(sites)}`);
    assert.equal(typeof reply.error, 'string');
  }
  assert.equal(writes(), before, 'nothing written');
  assert.deepEqual(await h.effective(false), ['kept.com', 'legacy.com', 'local.com']);
});

test('an import applies at once: engine styles leave the frames of newly paused sites', async () => {
  const h = setup({ tabs: [
    { id: 1, url: 'https://www.fresh.com/', frames: [frame(0, -1, 'A', 'https://www.fresh.com/')] },
    { id: 2, url: 'https://old.com/', frames: [frame(0, -1, 'B', 'https://old.com/')] },
    { id: 3, url: 'https://news.org/', frames: [frame(0, -1, 'C', 'https://news.org/'), frame(1, 0, 'D', 'https://fresh.com/w')] },
  ], sync: { pausedSites: ['old.com'] } });
  await h.ready();
  assert.deepEqual(await h.message({ type: 'IMPORT_PAUSES', sites: ['fresh.com', 'old.com'], mode: 'merge' }), { ok: true });
  assert.deepEqual(h.scriptTargets(), [{ tabId: 1, documentIds: ['A'] }, { tabId: 3, documentIds: ['D'] }], 'old.com was paused already');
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

test('a pause synced in from another device removes engine styles live and clears that site from incognitoResumes', async () => {
  const h = setup({
    tabs: [
      { id: 1, url: 'https://www.remote.test/', frames: [frame(0, -1, 'A', 'https://www.remote.test/'), frame(1, 0, 'B', 'https://ads.example/ad')] },
      { id: 2, url: 'https://news.example/', frames: [frame(0, -1, 'C', 'https://news.example/'), frame(1, 0, 'D', 'https://remote.test/w')] },
      { id: 3, url: 'https://remote.test/', incognito: true, frames: [frame(0, -1, 'E', 'https://remote.test/')] },
      { id: 4, url: 'https://unrelated.example/', frames: [frame(0, -1, 'F', 'https://unrelated.example/')] },
    ],
    sync: { pausedSites: ['old.example'] },
    session: { incognitoResumes: ['remote.test', 'other.example'] },
  });
  await h.ready();
  // Another device pauses remote.test: sync brings this device the new list (junk entries are no site).
  await h.chrome.storage.sync.set({ pausedSites: ['old.example', 'remote.test', 42, null] });
  await flush();
  assert.deepEqual(h.scriptTargets(), [
    { tabId: 1, documentIds: ['A', 'B'] }, // its top page is on the site: every frame
    { tabId: 2, documentIds: ['D'] }, // a frame of the site elsewhere
    { tabId: 3, documentIds: ['E'] }, // a regular pause covers incognito tabs too
  ]);
  for (const injection of h.scriptRuns()) assert.deepEqual(plain(injection.args), [ENGINE_STYLE_IDS]);
  assert.deepEqual(h.chrome._.storage.session.incognitoResumes, ['other.example'], 'the pause holds in incognito again');
  assert.deepEqual(await h.effective(true), ['old.example', 'remote.test']);

  // A synced change that pauses nothing new (a resume on the other device) runs nothing and writes nothing.
  const runs = h.scriptRuns().length;
  const sessionSets = () => h.chrome._.calls.filter((c) => c.api === 'storage.session.set').length;
  const sets = sessionSets();
  await h.chrome.storage.sync.set({ pausedSites: ['remote.test'] });
  await flush();
  assert.deepEqual([h.scriptRuns().length, sessionSets()], [runs, sets]);

  // A pause made on this device takes its own styles out, once: the change its write causes adds no second run.
  assert.deepEqual(await h.message({ type: 'PAUSE_SITE', tabId: 4 }), { site: 'unrelated.example', synced: true });
  assert.deepEqual(h.scriptRuns().slice(runs).map((injection) => plain(injection.target)), [{ tabId: 4, documentIds: ['F'] }]);
});

test("a synced pause whose incognito write fails is logged, and its engine styles still go", async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const h = setup({
    tabs: [{ id: 1, url: 'https://remote.test/', frames: [frame(0, -1, 'A', 'https://remote.test/')] }],
    session: { incognitoResumes: ['remote.test'] },
  });
  await h.ready();
  h.chrome._.failNextSet('session', new Error('session storage is gone'));
  await h.chrome.storage.sync.set({ pausedSites: ['remote.test'] });
  await flush();
  assert.ok(warn.mock.calls.some((c) => /^Cookie Jar: could not apply a pause synced from another device/.test(c.arguments[0])));
  assert.deepEqual(h.scriptTargets(), [{ tabId: 1, documentIds: ['A'] }]);
});

test('a synced pause of a site paused here already, by 1.1.2 hostnames or while sync was full, changes nothing: the start\'s merge of the hostnames among them', async () => {
  const h = setup({
    tabs: [
      { id: 1, url: 'https://www.legacy.test/', frames: [frame(0, -1, 'A', 'https://www.legacy.test/')] },
      { id: 2, url: 'https://kept.test/', frames: [frame(0, -1, 'B', 'https://kept.test/')] },
    ],
    // 1.1.2's paused hostname, which the start merges into pausedSites; a pause kept here while sync was full.
    sync: { pausedDomains: ['www.legacy.test'] },
    local: { unsyncedPauses: ['kept.test'] },
    session: { incognitoResumes: ['legacy.test', 'kept.test'] }, // both resumed for this incognito session
  });
  await h.ready();
  await flush();
  assert.deepEqual(h.chrome._.storage.sync.pausedSites, ['legacy.test'], 'the start merged the hostname');
  // Another device pauses kept.test too.
  await h.chrome.storage.sync.set({ pausedSites: ['kept.test', 'legacy.test'] });
  await flush();
  assert.deepEqual(h.scriptRuns(), [], 'no engine styles to remove: both were paused here already');
  assert.deepEqual(h.chrome._.storage.session.incognitoResumes, ['legacy.test', 'kept.test'], 'the incognito resumes stay');
});

// Finding F3 (round 1): a pause marks its site as pausing (CJPauses' pausing) only while it is in
// flight, so the storage change of its own write is left to it. The mark goes as the pause ends,
// whatever its end; one left behind would stop that site's synced pauses applying live, silently.
// These are the marks' bound: the most they hold is the pauses in flight.
test('finding F3: after PAUSE_SITE and RESUME_SITE, a pause of the site synced in from another device removes its engine styles live', async () => {
  const h = setup({ tabs: [{ id: 1, url: 'https://remote.test/', frames: [frame(0, -1, 'A', 'https://remote.test/')] }] });
  await h.ready();
  assert.deepEqual(await h.message({ type: 'PAUSE_SITE', tabId: 1 }), { site: 'remote.test', synced: true });
  assert.deepEqual(await h.message({ type: 'RESUME_SITE', site: 'remote.test', incognito: false }), { ok: true });
  assert.deepEqual(h.chrome._.storage.sync.pausedSites, []);
  const runs = h.scriptRuns().length;
  // Another device pauses remote.test.
  await h.chrome.storage.sync.set({ pausedSites: ['remote.test'] });
  await flush();
  assert.deepEqual(h.scriptRuns().slice(runs).map((injection) => plain(injection.target)), [{ tabId: 1, documentIds: ['A'] }]);
});

test('finding F3: after a PAUSE_SITE whose writer task fails, a pause of the site synced in from another device removes its engine styles live', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const h = setup({ tabs: [{ id: 1, url: 'https://remote.test/', frames: [frame(0, -1, 'A', 'https://remote.test/')] }] });
  await h.ready();
  // Not a quota error: the pause's writer task throws, and the pause gets no answer.
  h.chrome._.failNextSet('sync', new Error('test: sync cannot be written'));
  assert.equal(await h.message({ type: 'PAUSE_SITE', tabId: 1 }), undefined);
  assert.ok(warn.mock.calls.some((c) => c.arguments[0] === 'Cookie Jar: could not answer' && c.arguments[1] === 'PAUSE_SITE'));
  assert.equal(h.chrome._.storage.sync.pausedSites, undefined, 'nothing stored');
  assert.deepEqual(h.scriptRuns(), [], 'a pause that failed removes no styles');
  // Another device pauses remote.test.
  await h.chrome.storage.sync.set({ pausedSites: ['remote.test'] });
  await flush();
  assert.deepEqual(h.scriptTargets(), [{ tabId: 1, documentIds: ['A'] }]);
});

test('finding F3: the same after an IMPORT_PAUSES that stores and a RESUME_SITE, and after an IMPORT_PAUSES whose writer task fails', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const h = setup({ tabs: [{ id: 1, url: 'https://remote.test/', frames: [frame(0, -1, 'A', 'https://remote.test/')] }] });
  await h.ready();
  const targetsSince = (runs) => h.scriptRuns().slice(runs).map((injection) => plain(injection.target));
  assert.deepEqual(await h.message({ type: 'IMPORT_PAUSES', sites: ['remote.test'], mode: 'merge' }), { ok: true });
  assert.deepEqual(await h.message({ type: 'RESUME_SITE', site: 'remote.test', incognito: false }), { ok: true });
  let runs = h.scriptRuns().length;
  await h.chrome.storage.sync.set({ pausedSites: ['remote.test'] }); // another device pauses remote.test
  await flush();
  assert.deepEqual(targetsSince(runs), [{ tabId: 1, documentIds: ['A'] }], 'after the import that stored');

  assert.deepEqual(await h.message({ type: 'RESUME_SITE', site: 'remote.test', incognito: false }), { ok: true });
  h.chrome._.failNextSet('sync', new Error('test: sync cannot be written'));
  assert.equal(await h.message({ type: 'IMPORT_PAUSES', sites: ['remote.test'], mode: 'merge' }), undefined);
  assert.ok(warn.mock.calls.some((c) => c.arguments[0] === 'Cookie Jar: could not answer' && c.arguments[1] === 'IMPORT_PAUSES'));
  assert.deepEqual(h.chrome._.storage.sync.pausedSites, [], 'the failed import stored nothing');
  runs = h.scriptRuns().length;
  await h.chrome.storage.sync.set({ pausedSites: ['remote.test'] }); // and pauses it again
  await flush();
  assert.deepEqual(targetsSince(runs), [{ tabId: 1, documentIds: ['A'] }], 'after the failed import');
});
