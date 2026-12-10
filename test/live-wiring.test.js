// Live-session and presenting holds in the worker (spec 5.7, stories A4, A5, A7, A8; CJLive),
// driven through background.js's listeners against the chrome stub and the fake clock.
// content.js's LIVE_STATE from any frame of a tab (about:blank and srcdoc ones too) makes the
// tab live-session while a frame reports active, and 60 s more; a report lapses 30 s after its
// last message. While it holds, Cookie Jar keeps the cookies of the tab's top site and those
// partitioned under it, and stands the engine down, and changes nothing on the page. A window
// in fullscreen, or a display capture a frame reports, makes every tab presenting until 60 s
// after it ends, and holds no cookie. Their state is session `live`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBackground } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';

// Cookie Jar's popup page, as a message's sender: only the extension's own pages are answered (CJMessages.handle).
const POPUP = { url: 'chrome-extension://cookiejar-test/popup/popup.html' };

const SEC = 1000;
const MIN = 60 * SEC;

// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => (value === undefined ? undefined : structuredClone(value));
// Lets every queued promise chain finish; the fake clock's timers wait for advance().
const flush = () => new Promise((resolve) => setImmediate(resolve));

const CALL = 'https://www.call.test/room/42';
const LOBBY = 'https://call.test/lobby';
const NEWS = 'https://news.test/today';
const OTHER = 'https://other.test/meet';
const WIDGET = 'https://widget.test/sdk';
const ENGINE_STYLE_IDS = ['autoconsent-css-rules', 'autoconsent-prehide'];

// LIVE_STATE's states, as content.js sends them.
const MEDIA = { active: true, kinds: ['media'], display: false };
const SHARE = { active: true, kinds: ['media'], display: true };
const PIP = { active: true, kinds: ['pip'], display: false };
// A page with a frame it granted camera and microphone, once the person has interacted with it.
const ALLOW = { active: true, kinds: ['frame-allow'], display: false };
const FULLSCREEN = { active: true, kinds: ['fullscreen'], display: false };
const ENDED = { active: false, kinds: [], display: false };

// The top document's answers to GET_PAGE_STATE 'sample' (CJPageCheck).
const CLEAR = { readyState: 'complete', cover: { covered: false, layerKey: null }, locked: false };
const COVERED = (layerKey) => ({ ...CLEAR, cover: { covered: true, layerKey } });

// A frame as webNavigation.getAllFrames lists it.
const frame = (frameId, parentFrameId, documentId, url) => ({ frameId, parentFrameId, documentId, url, documentLifecycle: 'active' });
const names = (decision) => decision.reasons.map((r) => r.reason);

// tabs: [{id, url, incognito}] open in a session the worker has run in already (its start
// re-injects nothing, and finds session visits, so it sweeps no analytics ID; as with its
// other records of a tab, a tab's visit (CJVisits) starts at its next commit), in window 1,
// or window 2 for incognito ones. share: a setup whose browser this worker starts in, as
// after a restart: its storage, tabs, windows, frames and cookies, at its time; the worker's
// memory and timers start again. wrap: the chrome the worker gets, made from the stub
// (framesFailWhile).
function setup({ tabs = [{ id: 1, url: CALL }], share = null, wrap = null } = {}) {
  const clock = createClock(share ? share.now() : undefined);
  const chrome = createChrome({ clock });
  if (share) {
    for (const key of ['storage', 'tabs', 'windows', 'frames', 'cookies']) chrome._[key] = share.chrome._[key];
  } else {
    chrome._.storage.session.meta = { startedAt: 0, incognitoReset: false };
    chrome._.storage.session.visits = { regular: {}, incognito: {} };
    chrome._.addWindow({ id: 1, incognito: false, type: 'normal', state: 'normal' });
    if (tabs.some((t) => t.incognito)) chrome._.addWindow({ id: 2, incognito: true, type: 'normal', state: 'normal' });
    for (const t of tabs) {
      chrome._.addTab({ id: t.id, windowId: t.incognito ? 2 : 1, active: false, incognito: Boolean(t.incognito), url: t.url });
      chrome._.setFrames(t.id, [frame(0, -1, `T${t.id}`, t.url)]);
    }
  }
  const sent = [];
  const samples = [];
  // The pages' answers: nobody types, a snapshot is kept, and a sample is CLEAR unless the
  // test queued another.
  const answers = {
    GET_INPUT_STATE: () => ({ inputSeen: false }),
    GET_PAGE_STATE: (_documentId, msg) => (msg.op === 'snapshot' ? { ok: true } : (samples.shift() || CLEAR)),
  };
  chrome._.onTabMessage((tabId, msg, options) => {
    sent.push(plain({ tabId, msg, options }));
    return answers[msg.type] ? answers[msg.type](options && options.documentId, msg) : undefined;
  });
  const bg = loadBackground({ chrome: wrap ? wrap(chrome) : chrome, clock });
  // The worker's clock: the fake clock's, moved on by jump() without running a timer.
  let shift = 0;
  const now = () => clock.now() + shift;
  bg.get('CJState').now = now;
  const tops = new Map(share ? share.tops : []);
  let documents = 0;
  const h = {
    clock,
    chrome,
    bg,
    samples,
    tops,
    now,
    // The worker's clock passes ms on, and no timer runs: what has ended is seen at the next read.
    jump(ms) { shift += ms; },
    async emit(event, ...args) {
      await chrome._.emit(event, ...args);
      await flush();
    },
    // A message through background.js's listener; resolves with its reply.
    async message(msg, sender = POPUP) {
      const reply = await chrome._.emit('runtime.onMessage', msg, sender);
      await flush();
      return plain(reply);
    },
    // The tab's page becomes url, with extra sub-frames: Chrome's tab and frames show it, its
    // top-level commit comes, and content.js reports from it. Resolves with its documentId.
    async navigate(tabId, url, { frames = [] } = {}) {
      const documentId = `D${tabId}-${++documents}`;
      chrome._.addTab({ ...chrome._.tabs.get(tabId), url });
      chrome._.setFrames(tabId, [frame(0, -1, documentId, url), ...frames]);
      tops.set(tabId, documentId);
      await h.emit('webNavigation.onCommitted', {
        tabId, frameId: 0, parentFrameId: -1, documentId, url, documentLifecycle: 'active', frameType: 'outermost_frame',
        transitionType: 'link', transitionQualifiers: [],
      });
      await h.message({ type: 'CONTENT_READY', legacyTraces: false }, h.sender(tabId));
      return documentId;
    },
    // A frame of the tab as a message's sender: its top document unless from says otherwise.
    sender(tabId, from = {}) {
      const tab = plain(chrome._.tabs.get(tabId));
      return { tab, frameId: 0, documentId: tops.get(tabId) || `T${tabId}`, url: tab.url, documentLifecycle: 'active', ...from };
    },
    // LIVE_STATE from a frame of the tab (its top document by default): content.js's report
    // of a change, or its heartbeat.
    live: (tabId, state, from = {}) => h.message({ type: 'LIVE_STATE', ...state }, h.sender(tabId, from)),
    // The window's state becomes state, and Chrome says its bounds changed.
    async windowState(windowId, state) {
      const win = { ...chrome._.windows.get(windowId), state };
      chrome._.addWindow(win);
      await h.emit('windows.onBoundsChanged', plain(win));
    },
    // The engine in the tab's top document finds a banner; Cookie Jar lets it act (optOut),
    // and the engine reports it done: its style is in the page.
    async engineDone(tabId) {
      const s = h.sender(tabId);
      await h.message({ type: 'init', url: s.url }, s);
      await h.message({ type: 'popupFound', cmp: 'cwarn', url: s.url }, s);
      await h.message({ type: 'autoconsentDone', cmp: 'cwarn', isCosmetic: true, url: s.url }, s);
    },
    // The tab messages sent so far with this type.
    sent: (type) => sent.filter((s) => s.msg.type === type),
    forTab: async (tabId = 1) => plain(await bg.get('CJPolicy').forTab(tabId)),
    liveOf: async (tabId = 1) => plain(await bg.get('CJLive').forTab(tabId)),
    // The sites a store's cookies are held for narrowly (heldState's narrowSites).
    held: async (storeId = '0') => [...(await bg.get('CJPauses').heldState(storeId)).narrowSites].sort(),
    stored: () => plain(chrome._.storage.session.live),
    // How many times session `live` has been written.
    liveWrites: () => chrome._.calls.filter((c) => c.api === 'storage.session.set' && 'live' in c.args[0]).length,
    // A cookie set: Chrome's store has it, and cookies.onChanged tells the worker.
    async setCookie(cookie) {
      const c = { path: '/', storeId: '0', secure: false, value: 'v', ...cookie };
      chrome._.cookies.push(plain(c));
      await h.emit('cookies.onChanged', { removed: false, cookie: plain(c), cause: 'explicit' });
    },
    // The cookies Chrome still has, as store|domain|name, and |partition when partitioned.
    cookies: () => chrome._.cookies.map((c) => [c.storeId || '0', c.domain, c.name, ...(c.partitionKey ? [c.partitionKey.topLevelSite] : [])].join('|')).sort(),
    // How many times the worker has asked Chrome for a tab's frames, and for the windows.
    frameReads: () => chrome._.calls.filter((c) => c.api === 'webNavigation.getAllFrames').length,
    windowReads: () => chrome._.calls.filter((c) => c.api === 'windows.getAll').length,
    // The URLs whose cookies were read to apply the preferences (CJCookies.applyPreferences), in order.
    applied: () => chrome._.calls.filter((c) => c.api === 'cookies.getAll' && 'url' in c.args[0] && !('name' in c.args[0]))
      .map((c) => c.args[0].url),
    // A site's cookies read to be judged again (CJCookies.applyToSite), as store|domain, and
    // store|topLevelSite for those partitioned under it; sorted. applyToSite reads the site's
    // own cookies and, in the same breath, those partitioned under https://site; the end of a
    // visit (CJVisits) reads a site's own only, and is not counted.
    siteReads: () => {
      const reads = chrome._.calls.filter((c) => c.api === 'cookies.getAll' && !('url' in c.args[0])).map((c) => c.args[0]);
      const next = (i) => (reads[i + 1] && reads[i + 1].partitionKey ? reads[i + 1].partitionKey.topLevelSite : null);
      return reads.filter((r, i) => r.partitionKey || (r.domain && next(i) === `https://${r.domain}`))
        .map((r) => `${r.storeId}|${r.domain || r.partitionKey.topLevelSite}`).sort();
    },
    // Where the engine's styles were taken out (CJPauses.removeEngineStyles), in order.
    styleRemovals: () => chrome._.calls.filter((c) => c.api === 'scripting.executeScript' && c.args[0].func.name === 'removeStyleElements')
      .map((c) => ({ ...plain(c.args[0].target), ids: plain(c.args[0].args[0]) })),
  };
  return h;
}

// A site's cookies read when its hold ends (siteReads): its own, and those partitioned under it.
const reads = (site, store = '0') => [`${store}|${site}`, `${store}|http://${site}`, `${store}|https://${site}`].sort();

// A wrap for setup: the worker's chrome, whose api ('webNavigation.getAllFrames' or
// 'windows.getAll') answers each call as how() says then: 'reject' (Chrome cannot say),
// 'hang' (no answer ever comes), a function, which is given the stub's answer as of the
// call and returns the one the worker gets (a slow one, say), or else as the stub does.
const answering = (api, how) => (chrome) => {
  const [area, method] = api.split('.');
  const space = new Proxy(chrome[area], {
    get: (target, name) => (name !== method ? target[name] : (...args) => {
      const mode = how();
      if (mode === 'reject') return Promise.reject(new Error(`${api}: no tab with id ${args[0] && args[0].tabId}.`));
      if (mode === 'hang') return new Promise(() => {});
      if (typeof mode === 'function') return mode(target[name](...args));
      return target[name](...args);
    }),
  });
  return new Proxy(chrome, { get: (target, prop) => (prop === area ? space : target[prop]) });
};
// The worker's chrome, whose webNavigation.getAllFrames rejects while failing() says so.
const framesFailWhile = (failing) => answering('webNavigation.getAllFrames', () => (failing() ? 'reject' : null));

test('an active frame makes the tab live-session; the hold ends 60 s after the last active report, or 60 s after a lapsed heartbeat', async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }, { id: 2, url: NEWS }] });
  await h.navigate(1, CALL, { frames: [frame(3, 0, 'BLANK', 'about:blank'), frame(4, 0, 'SDK', WIDGET)] });
  await h.navigate(2, NEWS);
  assert.deepEqual(names(await h.forTab(1)), []);
  assert.deepEqual(await h.liveOf(1), { live: null, presenting: null });

  // The call plays in an about:blank frame the page filled; content.js reports from it too.
  const blank = { documentId: 'BLANK', frameId: 3, url: 'about:blank' };
  await h.live(1, MEDIA, blank);
  const live = await h.forTab(1);
  assert.equal(live.mode, 'stand-down');
  assert.deepEqual(live.reasons, [{ reason: 'live-session', until: null }]);
  assert.deepEqual(live.actions, [{ reason: 'live-session', action: 'not-in-call' }]);
  assert.deepEqual(await h.liveOf(1), { live: { until: null }, presenting: null });
  assert.deepEqual(names(await h.forTab(2)), [], 'only its own tab');

  // The top document goes fullscreen as well. The tab is live while either reports active.
  await h.live(1, FULLSCREEN);
  for (let i = 0; i < 6; i += 1) {
    await h.clock.advance(10 * SEC);
    await h.live(1, MEDIA, blank);
    await h.live(1, FULLSCREEN);
  }
  await h.clock.advance(4 * SEC);
  await h.live(1, ENDED, blank);
  assert.deepEqual((await h.forTab(1)).reasons, [{ reason: 'live-session', until: null }], 'the top frame is still live');

  // The last active frame says it has ended: the hold lasts 60 s more.
  await h.clock.advance(SEC);
  const endedAt = h.now();
  await h.live(1, ENDED);
  assert.deepEqual((await h.forTab(1)).reasons, [{ reason: 'live-session', until: endedAt + MIN }]);
  await h.clock.advance(MIN - 1);
  assert.deepEqual(names(await h.forTab(1)), ['live-session']);
  await h.clock.advance(1);
  assert.deepEqual(names(await h.forTab(1)), []);
  assert.deepEqual(await h.liveOf(1), { live: null, presenting: null });

  // A heartbeat that stops coming from a frame still in the page (its renderer hung, say): the
  // frames checks its silence brings find it there, so the report lapses 30 s after it, and
  // the hold ends 60 s after that.
  await h.live(1, MEDIA, { documentId: 'SDK', frameId: 4, url: WIDGET });
  const last = h.now();
  await h.clock.advance(30 * SEC - 1);
  assert.deepEqual((await h.forTab(1)).reasons, [{ reason: 'live-session', until: null }]);
  await h.clock.advance(1);
  assert.deepEqual((await h.forTab(1)).reasons, [{ reason: 'live-session', until: last + 30 * SEC + MIN }]);
  await h.clock.advance(MIN - 1);
  assert.deepEqual(names(await h.forTab(1)), ['live-session']);
  await h.clock.advance(1);
  assert.deepEqual(names(await h.forTab(1)), []);
});

// Chrome's intensive throttling can hold a hidden tab's timers back to about once a minute
// (task-12-additions item 6).
test('active reports 60 s apart keep the tab held throughout; its end, and its site judged again, come only after no report for 30 s + 60 s', async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }, { id: 2, url: NEWS }] });
  await h.navigate(1, CALL);
  await h.navigate(2, NEWS);
  await h.live(1, PIP);
  await h.setCookie({ name: '_fbp', domain: '.call.test' });
  for (let report = 0; report < 4; report += 1) {
    for (let step = 0; step < 12; step += 1) {
      await h.clock.advance(5 * SEC);
      assert.deepEqual(names(await h.forTab(1)), ['live-session'], `report ${report}, ${(step + 1) * 5} s on`);
      assert.deepEqual(await h.held('0'), ['call.test']);
    }
    await h.live(1, PIP);
  }
  const last = h.now();
  assert.deepEqual(h.siteReads(), [], 'no release in the gaps');
  assert.deepEqual(h.cookies(), ['0|.call.test|_fbp']);

  await h.clock.advance(30 * SEC + MIN - 1);
  assert.deepEqual(names(await h.forTab(1)), ['live-session']);
  assert.deepEqual(h.siteReads(), []);
  await h.clock.advance(1);
  assert.equal(h.now(), last + 30 * SEC + MIN);
  assert.deepEqual(names(await h.forTab(1)), []);
  assert.deepEqual(h.siteReads(), reads('call.test'));
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.cookies(), []);
});

test("cookies of the live tab's top site and its partitions are held; a third-party frame's cookies are not (A8)", async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }, { id: 2, url: NEWS }, { id: 3, url: CALL, incognito: true }] });
  await h.navigate(1, CALL, { frames: [frame(3, 0, 'SDK', WIDGET)] });
  await h.navigate(2, NEWS);
  // A call SDK in a cross-site frame reports the call: the tab's top site is held, not the frame's.
  await h.live(1, MEDIA, { documentId: 'SDK', frameId: 3, url: WIDGET });
  assert.deepEqual(await h.held('0'), ['call.test']);
  assert.deepEqual(await h.held('1'), [], "the incognito store's call.test is not held");
  await h.setCookie({ name: '_fbp', domain: '.call.test' });
  await h.setCookie({ name: '_ga', domain: 'www.call.test' });
  await h.setCookie({ name: '_fbp', domain: '.widget.test', partitionKey: { topLevelSite: 'https://call.test' } });
  await h.setCookie({ name: '_fbp', domain: '.widget.test' });
  await h.setCookie({ name: '_fbp', domain: '.news.test' });
  await h.setCookie({ name: '_fbp', domain: '.call.test', storeId: '1' });
  await h.clock.advance(6 * SEC);
  assert.deepEqual(h.cookies(), ['0|.call.test|_fbp', '0|.widget.test|_fbp|https://call.test', '0|www.call.test|_ga']);
});

test('a fullscreen window, or a display-capture report, makes every tab presenting until 60 s after it ends; no cookie is held for it', async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }, { id: 2, url: NEWS }, { id: 3, url: NEWS, incognito: true }] });
  for (const [tabId, url] of [[1, CALL], [2, NEWS], [3, NEWS]]) await h.navigate(tabId, url);
  const presenting = async (until) => {
    for (const tabId of [1, 2, 3]) {
      const decision = await h.forTab(tabId);
      assert.equal(decision.mode, 'banners-off', `tab ${tabId}`);
      assert.deepEqual(decision.reasons, [{ reason: 'presenting', until }], `tab ${tabId}`);
      assert.deepEqual(decision.actions, [{ reason: 'presenting', action: 'turn-back-on-now' }], `tab ${tabId}`);
    }
  };
  const none = async () => {
    for (const tabId of [1, 2, 3]) assert.deepEqual(names(await h.forTab(tabId)), [], `tab ${tabId}`);
  };

  // Chrome's own fullscreen (F11): every tab, incognito ones too.
  await h.windowState(1, 'fullscreen');
  await presenting(null);
  assert.deepEqual(await h.liveOf(2), { live: null, presenting: { until: null } });
  // No cookie is held for it: a tracker set now goes on time.
  assert.deepEqual(await h.held('0'), []);
  await h.setCookie({ name: '_fbp', domain: '.news.test' });
  await h.clock.advance(6 * SEC);
  assert.deepEqual(h.cookies(), []);
  // The window leaves fullscreen: 60 s more.
  const left = h.now();
  await h.windowState(1, 'normal');
  await presenting(left + MIN);
  await h.clock.advance(MIN);
  await none();

  // A window that opens locked fullscreen, until it closes.
  h.chrome._.addWindow({ id: 7, incognito: false, type: 'normal', state: 'locked-fullscreen' });
  await h.emit('windows.onCreated', plain(h.chrome._.windows.get(7)));
  await presenting(null);
  const closed = h.now();
  h.chrome._.removeWindow(7);
  await h.emit('windows.onRemoved', 7);
  await presenting(closed + MIN);
  await h.clock.advance(MIN);
  await none();

  // A display capture in tab 1: every tab presenting, and tab 1 live-session as for any call.
  // Only tab 1's site is held, for the call.
  await h.live(1, SHARE);
  assert.deepEqual(names(await h.forTab(1)), ['live-session', 'presenting']);
  assert.deepEqual(names(await h.forTab(2)), ['presenting']);
  assert.deepEqual(await h.held('0'), ['call.test']);
  await h.setCookie({ name: '_fbp', domain: '.news.test' });
  await h.clock.advance(6 * SEC);
  assert.deepEqual(h.cookies(), []);
  // The capture stops (the frame says so): 60 s more.
  const stopped = h.now();
  await h.live(1, ENDED);
  assert.deepEqual((await h.forTab(2)).reasons, [{ reason: 'presenting', until: stopped + MIN }]);
  await h.clock.advance(MIN);
  await none();

  // A capture whose reports stop (its tab discarded): it lapses 30 s after the last, and
  // presenting ends 60 s after that.
  await h.live(1, SHARE);
  const last = h.now();
  await h.clock.advance(30 * SEC);
  assert.deepEqual((await h.forTab(2)).reasons, [{ reason: 'presenting', until: last + 30 * SEC + MIN }]);
  await h.clock.advance(MIN);
  await none();
});

test('Turn back on now ignores the signal until it changes', async () => {
  const first = setup({ tabs: [{ id: 1, url: CALL }, { id: 2, url: NEWS }] });
  await first.navigate(1, CALL);
  await first.navigate(2, NEWS);
  await first.windowState(1, 'fullscreen');
  assert.deepEqual((await first.forTab(2)).reasons, [{ reason: 'presenting', until: null }]);
  assert.deepEqual(await first.message({ type: 'TURN_BACK_ON', tabId: 2, reason: 'presenting' }), { ok: true });
  assert.deepEqual(names(await first.forTab(1)), []);
  assert.deepEqual(names(await first.forTab(2)), []);
  // What leaves the signal as it is changes nothing: the window's bounds again, a worker restart.
  await first.windowState(1, 'fullscreen');
  assert.deepEqual(names(await first.forTab(2)), []);
  const h = setup({ share: first });
  assert.deepEqual(names(await h.forTab(2)), []);
  const turnBackOnNow = () => h.message({ type: 'TURN_BACK_ON', tabId: 2, reason: 'presenting' });
  const presentingIn = async (tabId) => (await h.forTab(tabId)).reasons.filter((r) => r.reason === 'presenting');

  // The signal changes: a capture starts in tab 1 as well. Presenting is back.
  await h.live(1, SHARE);
  assert.deepEqual(await presentingIn(2), [{ reason: 'presenting', until: null }]);
  assert.deepEqual(await turnBackOnNow(), { ok: true });
  assert.deepEqual(await presentingIn(2), []);
  // It changes again: the capture stops, and the window alone is a signal the person has not
  // turned back on since it changed.
  await h.live(1, ENDED);
  assert.deepEqual(await presentingIn(2), [{ reason: 'presenting', until: null }]);
  assert.deepEqual(await turnBackOnNow(), { ok: true });
  assert.deepEqual(await presentingIn(2), []);
  // The signal the person turned back on ends: no 60 s after it.
  await h.windowState(1, 'normal');
  assert.deepEqual(await presentingIn(2), []);
  // The next fullscreen is a new signal; "Turn back on now" in the 60 s after it ends them at once.
  await h.windowState(1, 'fullscreen');
  assert.deepEqual(await presentingIn(2), [{ reason: 'presenting', until: null }]);
  const left = h.now();
  await h.windowState(1, 'normal');
  assert.deepEqual(await presentingIn(2), [{ reason: 'presenting', until: left + MIN }]);
  assert.deepEqual(await turnBackOnNow(), { ok: true });
  assert.deepEqual(await presentingIn(2), []);
});

// task-12 round 1, C: presenting stops Cookie Jar in every tab, so its end does not rest on one
// window event: while a window in fullscreen holds it, Chrome's windows are asked for again.
test('a fullscreen window that leaves fullscreen with no event: a read of presenting 10 s later asks Chrome again, and presenting ends at that check + 60 s', async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }, { id: 2, url: NEWS }] });
  await h.navigate(1, CALL);
  await h.navigate(2, NEWS);
  await h.windowState(1, 'fullscreen');
  assert.deepEqual((await h.forTab(2)).reasons, [{ reason: 'presenting', until: null }]);
  // The window leaves fullscreen, and no event comes.
  h.chrome._.addWindow({ ...h.chrome._.windows.get(1), state: 'normal' });
  await h.clock.advance(10 * SEC - 1);
  assert.deepEqual((await h.forTab(2)).reasons, [{ reason: 'presenting', until: null }], "within 10 s of the event's look at the windows");
  // 10 s on, a read asks Chrome again: the window has left, and presenting ends then.
  await h.clock.advance(1);
  const checkedAt = h.now();
  await h.forTab(2);
  await flush();
  for (const tabId of [1, 2]) assert.deepEqual((await h.forTab(tabId)).reasons, [{ reason: 'presenting', until: checkedAt + MIN }], `tab ${tabId}`);
  assert.deepEqual(h.stored().presenting, { signature: '', endedAt: checkedAt, ignoredSignature: null });
  await h.clock.advance(MIN - 1);
  assert.deepEqual(names(await h.forTab(2)), ['presenting']);
  await h.clock.advance(1);
  assert.deepEqual(names(await h.forTab(1)), []);
  assert.deepEqual(names(await h.forTab(2)), []);
});

test("reads within 10 s of a windows check do not ask Chrome again; a report that changes a frame's asks at once, a heartbeat does not", async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }, { id: 2, url: NEWS }] });
  await h.navigate(1, CALL);
  await h.navigate(2, NEWS);
  await h.windowState(1, 'fullscreen');
  // A read of presenting each second: Chrome is asked 10 s after the event's look at the
  // windows, and 10 s after that check.
  const asked = [];
  for (let s = 1; s <= 25; s += 1) {
    await h.clock.advance(SEC);
    const before = h.windowReads();
    assert.deepEqual((await h.liveOf(2)).presenting, { until: null }, `${s} s on`);
    await flush();
    if (h.windowReads() > before) asked.push(s);
  }
  assert.deepEqual(asked, [10, 20]);
  // A report that changes a frame's asks at once, 5 s after the last check; a heartbeat that
  // changes nothing does not.
  let before = h.windowReads();
  await h.live(1, MEDIA);
  assert.equal(h.windowReads(), before + 1, 'a report that changes a frame');
  await h.clock.advance(SEC);
  before = h.windowReads();
  await h.live(1, MEDIA);
  assert.equal(h.windowReads(), before, 'a heartbeat');
  // The window leaves fullscreen with no event: the next report that changes a frame's finds
  // it, and presenting ends then.
  h.chrome._.addWindow({ ...h.chrome._.windows.get(1), state: 'normal' });
  await h.clock.advance(SEC);
  const changedAt = h.now();
  await h.live(1, ENDED);
  assert.deepEqual((await h.liveOf(2)).presenting, { until: changedAt + MIN });
});

test('a windows check dates the end it finds at the moment it asked Chrome; a list asked for before one already taken changes nothing', async () => {
  // While slow is set, Chrome's list of the windows, as of the call, comes when release() says.
  let slow = false;
  let release = null;
  const later = (answer) => new Promise((resolve) => { release = () => resolve(answer); });
  const h = setup({ tabs: [{ id: 1, url: CALL }, { id: 2, url: NEWS }], wrap: answering('windows.getAll', () => (slow ? later : null)) });
  await h.navigate(1, CALL);
  await h.navigate(2, NEWS);
  await h.windowState(1, 'fullscreen');
  // The window leaves fullscreen with no event. The read 10 s on asks Chrome again, and the
  // list takes a second to come: the window had left when it was asked for.
  h.chrome._.addWindow({ ...h.chrome._.windows.get(1), state: 'normal' });
  await h.clock.advance(10 * SEC);
  const askedAt = h.now();
  slow = true;
  await h.liveOf(2);
  slow = false;
  assert.equal(typeof release, 'function', 'the read 10 s on asks Chrome for the windows');
  await h.clock.advance(SEC);
  release();
  await flush();
  assert.deepEqual((await h.liveOf(2)).presenting, { until: askedAt + MIN });

  // Fullscreen again. The read 10 s on asks again, and the list, with the window still in
  // fullscreen, is slow; the window leaves meanwhile, and its event's list comes at once.
  await h.windowState(1, 'fullscreen');
  await h.clock.advance(10 * SEC);
  slow = true;
  release = null;
  await h.liveOf(2);
  slow = false;
  assert.equal(typeof release, 'function', 'the read 10 s on asks Chrome again');
  await h.clock.advance(SEC);
  const left = h.now();
  await h.windowState(1, 'normal');
  assert.deepEqual((await h.liveOf(2)).presenting, { until: left + MIN });
  release();
  await flush();
  assert.deepEqual((await h.liveOf(2)).presenting, { until: left + MIN }, 'the list asked for first changes nothing');
});

test('Not in a call? clears the live hold and stops it re-forming on that site for 1 hour', async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }, { id: 2, url: LOBBY }, { id: 3, url: OTHER }] });
  await h.navigate(1, CALL, { frames: [frame(3, 0, 'SDK', WIDGET)] });
  await h.navigate(2, LOBBY);
  await h.navigate(3, OTHER);
  await h.live(1, MEDIA);
  await h.live(1, MEDIA, { documentId: 'SDK', frameId: 3, url: WIDGET });
  // Trackers the page and its call SDK set while it was held: nothing queued them.
  await h.setCookie({ name: '_fbp', domain: '.call.test' });
  await h.setCookie({ name: '_fbp', domain: '.widget.test', partitionKey: { topLevelSite: 'https://call.test' } });
  await h.clock.advance(6 * SEC);
  assert.equal(h.cookies().length, 2);
  assert.deepEqual(names(await h.forTab(1)), ['live-session']);

  const at = h.now();
  const applied = h.applied().length;
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason: 'live-session' }), { ok: true });
  assert.deepEqual(names(await h.forTab(1)), []);
  assert.deepEqual(await h.held('0'), []);
  assert.equal(h.stored().tabs['1'], undefined, "the tab's frame reports are dropped");
  assert.deepEqual(plain(h.chrome._.storage.session.holdSuppress), { regular: { 'call.test': { live: at + 60 * MIN } } });
  // Its end has the site's cookies judged again, and the tab's: the trackers go.
  assert.deepEqual(h.siteReads(), reads('call.test'));
  assert.deepEqual(h.applied().slice(applied), [CALL]);
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.cookies(), []);

  // The call goes on: for an hour its heartbeats hold call.test in no tab.
  await h.live(1, MEDIA);
  await h.live(2, MEDIA);
  assert.deepEqual(names(await h.forTab(1)), []);
  assert.deepEqual(names(await h.forTab(2)), []);
  assert.deepEqual(await h.held('0'), []);
  // Another site's call is held.
  await h.live(3, MEDIA);
  assert.deepEqual(names(await h.forTab(3)), ['live-session']);
  assert.deepEqual(await h.held('0'), ['other.test']);
  // An hour after "Not in a call?", the next report holds call.test again.
  await h.clock.advance(60 * MIN - 5 * SEC);
  assert.equal(h.now(), at + 60 * MIN);
  await h.live(1, MEDIA);
  assert.deepEqual(names(await h.forTab(1)), ['live-session']);
  assert.deepEqual(await h.held('0'), ['call.test']);
  // On a tab that is gone, or not on a web page, it is refused.
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 99, reason: 'live-session' }), { ok: false });
});

// task-12-additions item 5 (B13's principle): when a live-session hold ends, the site's
// cookies follow the normal rules again. The end is seen at the first read after it, or by
// the timer at it, whichever comes first.
test("a live hold's end has the site's cookies judged again, its own and those partitioned under it: at the first read after it with no timer, or by its timer", async () => {
  for (const by of ['forTab', 'heldState', 'LIVE_STATE', 'timer']) {
    const h = setup({ tabs: [{ id: 1, url: CALL }, { id: 2, url: NEWS }] });
    await h.navigate(1, CALL);
    await h.navigate(2, NEWS);
    await h.live(1, MEDIA);
    await h.setCookie({ name: '_fbp', domain: '.call.test' });
    await h.setCookie({ name: '_fbp', domain: '.widget.test', partitionKey: { topLevelSite: 'https://call.test' } });
    await h.setCookie({ name: 'sessionid', domain: 'call.test' });
    await h.clock.advance(6 * SEC);
    const all = ['0|.call.test|_fbp', '0|.widget.test|_fbp|https://call.test', '0|call.test|sessionid'];
    assert.deepEqual(h.cookies(), all, by);
    await h.live(1, ENDED);
    const applied = h.applied().length;
    if (by === 'timer') {
      await h.clock.advance(MIN - 1);
      assert.deepEqual(h.siteReads(), [], 'not before its end');
      await h.clock.advance(1);
    } else {
      h.jump(MIN);
      await flush();
      assert.deepEqual(h.siteReads(), [], `${by}: nothing before the read`);
      if (by === 'forTab') await h.forTab(2);
      if (by === 'heldState') await h.held('0');
      if (by === 'LIVE_STATE') await h.live(2, FULLSCREEN);
      await flush();
    }
    assert.deepEqual(h.siteReads(), reads('call.test'), by);
    assert.deepEqual(h.applied().slice(applied), [CALL], `${by}: the live tab's cookies too`);
    await h.clock.advance(5 * SEC);
    assert.deepEqual(h.cookies(), ['0|call.test|sessionid'], `${by}: the trackers go; the floor keeps the session cookie`);
    // Once only: the reads after it release nothing again.
    await h.forTab(1);
    await h.held('0');
    await flush();
    assert.deepEqual(h.siteReads(), reads('call.test'), by);
  }
});

test('a worker restart keeps the live hold until heartbeats resume or it expires', async () => {
  // A call 25 s old whose worker stops: its last report stored is 5 s old (at is refreshed
  // at most every 20 s), and a tracker the page set is held.
  const call = async () => {
    const h = setup();
    await h.navigate(1, CALL);
    await h.live(1, MEDIA);
    await h.clock.advance(10 * SEC);
    await h.live(1, MEDIA);
    await h.clock.advance(10 * SEC);
    await h.live(1, MEDIA);
    const stored = h.now();
    await h.clock.advance(5 * SEC);
    await h.setCookie({ name: '_fbp', domain: '.call.test' });
    assert.equal(h.stored().tabs['1'].frames[h.tops.get(1)].at, stored);
    return { h, stored };
  };

  // A new worker, while the call goes on: its heartbeats keep the hold, and the tracker.
  const going = await call();
  const next = setup({ share: going.h });
  assert.deepEqual((await next.forTab(1)).reasons, [{ reason: 'live-session', until: null }]);
  assert.deepEqual(await next.held('0'), ['call.test']);
  for (let i = 0; i < 12; i += 1) {
    await next.clock.advance(10 * SEC);
    await next.live(1, MEDIA);
    assert.deepEqual((await next.forTab(1)).reasons, [{ reason: 'live-session', until: null }]);
  }
  assert.deepEqual(next.siteReads(), []);
  assert.deepEqual(next.cookies(), ['0|.call.test|_fbp']);

  // A new worker after the call has gone quiet: the stored report lapses 30 s after it, and
  // the hold ends 60 s after that, by the new worker's timer; the site is judged again.
  const { h, stored } = await call();
  const quiet = setup({ share: h });
  await quiet.clock.advance(stored + 30 * SEC - 1 - quiet.now());
  assert.deepEqual((await quiet.forTab(1)).reasons, [{ reason: 'live-session', until: null }]);
  await quiet.clock.advance(1);
  assert.deepEqual((await quiet.forTab(1)).reasons, [{ reason: 'live-session', until: stored + 30 * SEC + MIN }]);
  await quiet.clock.advance(MIN);
  assert.deepEqual(names(await quiet.forTab(1)), []);
  assert.deepEqual(quiet.siteReads(), reads('call.test'));
  await quiet.clock.advance(5 * SEC);
  assert.deepEqual(quiet.cookies(), []);
});

test('live state stays bounded: at most 16 frames per tab; a closed tab leaves nothing', async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }, { id: 2, url: OTHER }, { id: 3, url: NEWS }] });
  await h.navigate(1, CALL, { frames: Array.from({ length: 21 }, (_, i) => frame(10 + i, 0, `F${i}`, 'about:blank')) });
  for (const [tabId, url] of [[2, OTHER], [3, NEWS]]) await h.navigate(tabId, url);
  const blank = (i) => ({ documentId: `F${i}`, frameId: 10 + i, url: 'about:blank' });
  for (let i = 0; i < 20; i += 1) {
    await h.live(1, MEDIA, blank(i));
    await h.clock.advance(SEC);
  }
  const framesOf = () => Object.keys(h.stored().tabs['1'].frames).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  assert.deepEqual(framesOf(), Array.from({ length: 16 }, (_, i) => `F${i + 4}`), 'the 16 last heard from');
  // The oldest is the one heard from longest ago: F4's heartbeat keeps it, and F5 goes.
  await h.live(1, MEDIA, blank(4));
  await h.live(1, MEDIA, blank(20));
  assert.deepEqual(framesOf(), ['F4', ...Array.from({ length: 15 }, (_, i) => `F${i + 6}`)]);
  assert.deepEqual(names(await h.forTab(1)), ['live-session']);

  // A closed tab leaves nothing: its record goes, its hold with it, and its site is judged again.
  await h.live(2, SHARE);
  assert.deepEqual(names(await h.forTab(3)), ['presenting']);
  const closedAt = h.now();
  h.chrome._.tabs.delete(2);
  await h.emit('tabs.onRemoved', 2, { windowId: 1, isWindowClosing: false });
  assert.equal(h.stored().tabs['2'], undefined);
  assert.deepEqual(Object.keys(h.stored().tabs), ['1']);
  assert.deepEqual(await h.held('0'), ['call.test']);
  assert.deepEqual(h.siteReads(), reads('other.test'));
  // Its capture ended with it: presenting lasts its 60 s, then nothing is left of it.
  assert.deepEqual((await h.forTab(3)).reasons, [{ reason: 'presenting', until: closedAt + MIN }]);
  await h.clock.advance(MIN);
  assert.deepEqual(names(await h.forTab(3)), []);
});

test('a replaced tab counts as a closed one: its live record goes', async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }] });
  await h.navigate(1, CALL);
  await h.live(1, MEDIA);
  assert.deepEqual(Object.keys(h.stored().tabs), ['1']);
  // Chrome swaps in tab 9, which it loaded out of sight, for tab 1.
  h.chrome._.addTab({ ...h.chrome._.tabs.get(1), id: 9 });
  h.chrome._.tabs.delete(1);
  await h.emit('webNavigation.onTabReplaced', { replacedTabId: 1, tabId: 9, timeStamp: h.now() });
  assert.deepEqual(h.stored().tabs, {});
  assert.deepEqual(await h.held('0'), []);
  assert.deepEqual(await h.liveOf(9), { live: null, presenting: null });
});

// task-12-concern-rulings A: a document that has gone reports nothing again, so the old
// page's reports end with it, at the commit of the tab's next top document.
test("a new top document ends the old page's reports: on another site its hold ends at once and its site is judged again; on the same site at the commit, then 60 s more", async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }] });
  const SDK = { documentId: 'SDK', frameId: 3, url: WIDGET };
  await h.navigate(1, CALL, { frames: [frame(3, 0, 'SDK', WIDGET)] });
  await h.live(1, MEDIA);
  await h.live(1, MEDIA, SDK);
  // Trackers the page and its call SDK set during the call: held.
  await h.setCookie({ name: '_fbp', domain: '.call.test' });
  await h.setCookie({ name: '_fbp', domain: '.widget.test', partitionKey: { topLevelSite: 'https://call.test' } });
  await h.clock.advance(6 * SEC);
  assert.equal(h.cookies().length, 2);

  // The tab goes to another site: the call's hold ends at once, the new page is not held, and
  // the call's site is judged again, with the tab's cookies at its new page.
  const applied = h.applied().length;
  await h.navigate(1, NEWS);
  assert.deepEqual(await h.liveOf(1), { live: null, presenting: null });
  assert.deepEqual(names(await h.forTab(1)), []);
  assert.deepEqual(await h.held('0'), []);
  assert.deepEqual(h.stored().tabs, {});
  assert.deepEqual(h.siteReads(), reads('call.test'));
  assert.deepEqual(h.applied().slice(applied), [NEWS]);
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.cookies(), []);

  // A call on the site again, then a page of the same site: the hold ends at the commit, and
  // the tab's new page and the site's cookies are held 60 s more.
  await h.navigate(1, CALL, { frames: [frame(3, 0, 'SDK', WIDGET)] });
  await h.live(1, MEDIA);
  await h.live(1, MEDIA, SDK);
  await h.clock.advance(4 * SEC);
  const committedAt = h.now();
  await h.navigate(1, LOBBY);
  assert.deepEqual(await h.liveOf(1), { live: { until: committedAt + MIN }, presenting: null });
  assert.deepEqual(h.stored().tabs['1'], { incognito: false, site: 'call.test', endedAt: committedAt, frames: {} }, "the old page's reports are gone");
  assert.deepEqual(await h.held('0'), ['call.test']);
  await h.clock.advance(MIN - 1);
  assert.deepEqual(names(await h.forTab(1)), ['live-session']);
  assert.deepEqual(h.siteReads(), reads('call.test'), 'not judged again before its end');
  await h.clock.advance(1);
  assert.deepEqual(names(await h.forTab(1)), []);
  assert.deepEqual(h.siteReads(), [...reads('call.test'), ...reads('call.test')].sort());
});

test("the old page's hold is gone at once for every read, even while the writer is still busy with another write", async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }] });
  await h.navigate(1, CALL);
  await h.live(1, MEDIA);
  // Another module's write is in flight when the tab goes to another site's page.
  let free;
  const busy = h.bg.get('CJState').writer.run(() => new Promise((resolve) => { free = resolve; }));
  h.chrome._.addTab({ ...h.chrome._.tabs.get(1), url: NEWS });
  h.chrome._.setFrames(1, [frame(0, -1, 'NEW', NEWS)]);
  const committed = h.chrome._.emit('webNavigation.onCommitted', {
    tabId: 1, frameId: 0, parentFrameId: -1, documentId: 'NEW', url: NEWS, documentLifecycle: 'active', frameType: 'outermost_frame',
    transitionType: 'link', transitionQualifiers: [],
  });
  await flush();
  // Reads that do not wait for the writer (CJLive's own, and the holds a cookie is judged
  // against) see the new page before the writer is free. The policy's reads wait for it.
  assert.deepEqual(await h.liveOf(1), { live: null, presenting: null });
  assert.deepEqual(await h.held('0'), []);
  free();
  await busy;
  await committed;
  await flush();
  assert.deepEqual(names(await h.forTab(1)), []);
  assert.deepEqual(h.stored().tabs, {});
  assert.deepEqual(h.siteReads(), reads('call.test'));
});

test("a sub-frame's commit, a prerendering page's or another tab's ends no report; the prerendered page, once shown, ends them", async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }, { id: 2, url: NEWS }] });
  await h.navigate(1, CALL, { frames: [frame(3, 0, 'SDK', WIDGET)] });
  await h.navigate(2, NEWS);
  await h.live(1, MEDIA);
  await h.live(1, MEDIA, { documentId: 'SDK', frameId: 3, url: WIDGET });
  const stored = h.stored();
  const commit = (details) => h.emit('webNavigation.onCommitted', { documentLifecycle: 'active', transitionType: 'link', transitionQualifiers: [], ...details });
  // A frame of the page loads another document.
  await commit({ tabId: 1, frameId: 5, parentFrameId: 0, documentId: 'AD', url: 'https://ads.test/slot', frameType: 'sub_frame', transitionType: 'auto_subframe' });
  // A page Chrome prerenders in the tab commits, unseen.
  await commit({ tabId: 1, frameId: 9, parentFrameId: -1, documentId: 'PRE', url: NEWS, documentLifecycle: 'prerender', frameType: 'outermost_frame' });
  // Another tab goes to another page.
  await h.navigate(2, OTHER);
  assert.deepEqual(h.stored(), stored);
  assert.deepEqual((await h.forTab(1)).reasons, [{ reason: 'live-session', until: null }]);
  assert.deepEqual(await h.held('0'), ['call.test']);

  // The prerendered page is shown in the tab: it commits again, as the tab's page now, and
  // the call's hold ends as at any other site's page.
  await commit({ tabId: 1, frameId: 0, parentFrameId: -1, documentId: 'PRE', url: NEWS, frameType: 'outermost_frame' });
  assert.deepEqual(await h.liveOf(1), { live: null, presenting: null });
  assert.deepEqual(await h.held('0'), []);
  assert.deepEqual(h.siteReads(), reads('call.test'));
});

// task-12-concern-rulings B: a frame taken out of the page reports nothing again; the page's
// next report has it found gone, at most a heartbeat after.
test("a frame taken out of the page ends its report when the tab is next heard from: the hold ends 60 s after the page's report, not 60 s after the frame's lapse", async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }] });
  const SDK = { documentId: 'SDK', frameId: 3, url: WIDGET };
  const top = await h.navigate(1, CALL, { frames: [frame(3, 0, 'SDK', WIDGET)] });
  // The page reports the frame it granted camera and microphone, and the frame its call.
  await h.live(1, ALLOW);
  await h.live(1, MEDIA, SDK);
  await h.clock.advance(10 * SEC);
  await h.live(1, ALLOW);
  await h.live(1, MEDIA, SDK);
  const frameLast = h.now();
  // The page takes the frame out: Chrome lists it no more, and it says nothing again.
  await h.clock.advance(3 * SEC);
  h.chrome._.setFrames(1, [frame(0, -1, top, CALL)]);
  // The page's next heartbeat finds no frame granted a call's features.
  await h.clock.advance(7 * SEC);
  const endedAt = h.now();
  await h.live(1, ENDED);
  assert.deepEqual((await h.forTab(1)).reasons, [{ reason: 'live-session', until: endedAt + MIN }],
    `not ${frameLast + 30 * SEC + MIN}, 60 s after the frame's lapse`);
  assert.deepEqual(Object.keys(h.stored().tabs['1'].frames), [top], "the frame's report is gone");
  await h.clock.advance(MIN - 1);
  assert.deepEqual(names(await h.forTab(1)), ['live-session']);
  assert.deepEqual(h.siteReads(), []);
  await h.clock.advance(1);
  assert.deepEqual(names(await h.forTab(1)), []);
  assert.deepEqual(h.siteReads(), reads('call.test'));
});

test("heartbeats have the tab's frames checked at most once per 10 s, and a check that finds every frame costs the writer nothing", async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }] });
  const SDK = { documentId: 'SDK', frameId: 3, url: WIDGET };
  await h.navigate(1, CALL, { frames: [frame(3, 0, 'SDK', WIDGET)] });
  const writer = h.bg.get('CJState').writer;
  const run = writer.run;
  let tasks = 0;
  writer.run = (task) => { tasks += 1; return run(task); };
  // Reports from the tab: what they cost in frame reads and writer tasks.
  const reports = async (...sent) => {
    const before = { reads: h.frameReads(), tasks };
    for (const [state, from] of sent) await h.live(1, state, from);
    return { reads: h.frameReads() - before.reads, tasks: tasks - before.tasks };
  };
  // A frame's first report has its document looked for, in the same writer task (task-12
  // round 1, E); a second frame's first report has the first checked by that same list.
  assert.deepEqual(await reports([MEDIA]), { reads: 1, tasks: 1 });
  assert.deepEqual(await reports([MEDIA, SDK]), { reads: 1, tasks: 1 });
  // Both frames' heartbeats, 10 s apart: one check a round. Every 20 s each frame's at is
  // refreshed, a writer task each; the checks in between cost the writer nothing.
  const seen = [];
  for (let i = 0; i < 6; i += 1) {
    await h.clock.advance(10 * SEC);
    seen.push(await reports([MEDIA], [MEDIA, SDK]));
  }
  const quiet = { reads: 1, tasks: 0 };
  const refresh = { reads: 1, tasks: 2 };
  assert.deepEqual(seen, [quiet, refresh, quiet, refresh, quiet, refresh]);
  // The frames' ticks out of step, 5 s apart: still one check in 10 s.
  const reads = h.frameReads();
  for (let i = 0; i < 4; i += 1) {
    await h.clock.advance(5 * SEC);
    await h.live(1, MEDIA, i % 2 ? undefined : SDK);
  }
  assert.equal(h.frameReads() - reads, 2);
  writer.run = run;
  assert.deepEqual((await h.forTab(1)).reasons, [{ reason: 'live-session', until: null }]);
});

test('when Chrome cannot list the frames (getAllFrames rejects, or the tab has gone), a report taken out of the page lapses as before', async (t) => {
  const warn = t.mock.method(console, 'warn');
  for (const how of ['rejected', 'no answer']) {
    let failing = false;
    const h = setup({ tabs: [{ id: 1, url: CALL }], wrap: framesFailWhile(() => failing) });
    const SDK = { documentId: 'SDK', frameId: 3, url: WIDGET };
    await h.navigate(1, CALL, { frames: [frame(3, 0, 'SDK', WIDGET)] });
    await h.live(1, ALLOW);
    await h.live(1, MEDIA, SDK);
    const frameLast = h.now();
    // The frame is taken out, and from then on Chrome cannot say which frames the tab has:
    // not at the page's report, nor at the checks the frame's silence brings.
    await h.clock.advance(7 * SEC);
    if (how === 'rejected') failing = true;
    else h.chrome._.frames.delete(1);
    await h.live(1, ENDED);
    assert.deepEqual((await h.forTab(1)).reasons, [{ reason: 'live-session', until: null }], `${how}: the frame's report stands`);
    assert.equal(h.stored().tabs['1'].frames.SDK.active, true, how);
    // It lapses 30 s after its last message, and the hold ends 60 s after that.
    await h.clock.advance(23 * SEC - 1);
    assert.deepEqual((await h.forTab(1)).reasons, [{ reason: 'live-session', until: null }], how);
    await h.clock.advance(1);
    assert.deepEqual((await h.forTab(1)).reasons, [{ reason: 'live-session', until: frameLast + 30 * SEC + MIN }], how);
    await h.clock.advance(MIN);
    assert.deepEqual(names(await h.forTab(1)), [], how);
  }
  assert.equal(warn.mock.callCount(), 0);
});

// task-12 round 1, D: a call frame whose own [Join] started the call is the only frame of its
// tab that reports; taken out, it says nothing again, and nothing else is heard from the tab.
test('a lone frame report, with no other frame reporting: taken out of the page, it ends at the frames check 12 s after its last message, and the hold ends 60 s after that check', async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }] });
  const SDK = { documentId: 'SDK', frameId: 3, url: WIDGET };
  const top = await h.navigate(1, CALL, { frames: [frame(3, 0, 'SDK', WIDGET)] });
  await h.live(1, MEDIA, SDK);
  await h.clock.advance(10 * SEC);
  await h.live(1, MEDIA, SDK);
  const last = h.now();
  // The page takes the frame out 3 s later: Chrome lists it no more.
  await h.clock.advance(3 * SEC);
  h.chrome._.setFrames(1, [frame(0, -1, top, CALL)]);
  await h.clock.advance(9 * SEC - 1);
  assert.deepEqual((await h.forTab(1)).reasons, [{ reason: 'live-session', until: null }]);
  // 12 s after its last message, the worker's timer has the tab's frames checked.
  await h.clock.advance(1);
  const checkedAt = last + 12 * SEC;
  assert.equal(h.now(), checkedAt);
  assert.deepEqual((await h.forTab(1)).reasons, [{ reason: 'live-session', until: checkedAt + MIN }],
    `not ${last + 30 * SEC + MIN}, 60 s after the frame's lapse`);
  assert.deepEqual(h.stored().tabs['1'], { incognito: false, site: 'call.test', endedAt: checkedAt, frames: {} });
  await h.clock.advance(MIN - 1);
  assert.deepEqual(names(await h.forTab(1)), ['live-session']);
  assert.deepEqual(h.siteReads(), []);
  await h.clock.advance(1);
  assert.deepEqual(names(await h.forTab(1)), []);
  assert.deepEqual(h.siteReads(), reads('call.test'));
});

test('a read finds a lone report gone silent as the timer does: the frames check it makes ends a report taken out of the page', async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }] });
  const SDK = { documentId: 'SDK', frameId: 3, url: WIDGET };
  const top = await h.navigate(1, CALL, { frames: [frame(3, 0, 'SDK', WIDGET)] });
  await h.live(1, MEDIA, SDK);
  const last = h.now();
  h.chrome._.setFrames(1, [frame(0, -1, top, CALL)]);
  // The worker's clock passes 15 s on with no timer run (the worker was asleep, say): the
  // first read has the frames checked, and the report ends then.
  h.jump(15 * SEC);
  const checkedAt = h.now();
  await h.liveOf(1);
  await flush();
  assert.deepEqual(await h.liveOf(1), { live: { until: checkedAt + MIN }, presenting: null });
  assert.equal(h.stored().tabs['1'].endedAt, checkedAt, `not ${last + 30 * SEC}, the frame's lapse`);
});

// Chrome's intensive throttling can hold a hidden tab's timers back to about once a minute
// (task-12-additions item 6): the checks a frame's silence brings find its document there.
test('a throttled frame whose document is still in the tab keeps the hold through reports 60 s apart: the checks find it, and its report lapses as before', async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }] });
  const SDK = { documentId: 'SDK', frameId: 3, url: WIDGET };
  await h.navigate(1, CALL, { frames: [frame(3, 0, 'SDK', WIDGET)] });
  await h.live(1, MEDIA, SDK);
  for (let report = 0; report < 3; report += 1) {
    const asked = h.frameReads();
    for (let step = 0; step < 12; step += 1) {
      await h.clock.advance(5 * SEC);
      assert.deepEqual(names(await h.forTab(1)), ['live-session'], `report ${report}, ${(step + 1) * 5} s on`);
    }
    assert.equal(h.frameReads() - asked, 2, `report ${report}: checked 12 s and 22 s after it, then not once it has lapsed`);
    // (Read after the count: the held state reads the tab's frames for the paused sites.)
    assert.deepEqual(await h.held('0'), ['call.test']);
    await h.live(1, MEDIA, SDK);
  }
  const last = h.now();
  assert.deepEqual(h.siteReads(), [], 'no release in the gaps');
  await h.clock.advance(30 * SEC + MIN - 1);
  assert.deepEqual(names(await h.forTab(1)), ['live-session']);
  await h.clock.advance(1);
  assert.equal(h.now(), last + 30 * SEC + MIN);
  assert.deepEqual(names(await h.forTab(1)), []);
  assert.deepEqual(h.siteReads(), reads('call.test'));
});

// task-12 round 1, E: a report counts under the tab's page as Chrome has it when the report is
// handled; one from a document the tab no longer shows must not hold the page it went to.
test('a late report from a document no longer in its tab starts no record, and adds no frame to one', async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }] });
  const call = await h.navigate(1, CALL);
  await h.live(1, MEDIA);
  // The tab goes to another site's page, and the call page's last heartbeat comes after the
  // commit: Chrome no longer lists its document.
  await h.navigate(1, NEWS);
  assert.deepEqual(h.stored().tabs, {});
  await h.live(1, MEDIA, { documentId: call });
  assert.deepEqual(await h.liveOf(1), { live: null, presenting: null });
  assert.deepEqual(names(await h.forTab(1)), []);
  assert.deepEqual(await h.held('0'), []);
  assert.deepEqual(h.stored().tabs, {});

  // A call on the next page; a report from a frame it has already taken out comes late.
  const top = await h.navigate(1, OTHER);
  await h.live(1, MEDIA);
  await h.live(1, MEDIA, { documentId: 'GONE', frameId: 4, url: WIDGET });
  assert.deepEqual(Object.keys(h.stored().tabs['1'].frames), [top]);
  assert.deepEqual(await h.held('0'), ['other.test']);
});

test("a report handled while changes are queued has its document checked: the old page's last heartbeat, applied after its tab's commit, holds nothing again", async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }, { id: 2, url: OTHER }] });
  const call = await h.navigate(1, CALL);
  await h.navigate(2, OTHER);
  await h.live(1, MEDIA);
  // Another module's write is in flight. A call starts in tab 2, and its change waits.
  let free;
  const busy = h.bg.get('CJState').writer.run(() => new Promise((resolve) => { free = resolve; }));
  await h.live(2, MEDIA);
  // Tab 1 goes to another page of the call's site: its commit's change waits behind tab 2's.
  const committedAt = h.now();
  h.chrome._.addTab({ ...h.chrome._.tabs.get(1), url: LOBBY });
  h.chrome._.setFrames(1, [frame(0, -1, 'LOBBY', LOBBY)]);
  const committed = h.chrome._.emit('webNavigation.onCommitted', {
    tabId: 1, frameId: 0, parentFrameId: -1, documentId: 'LOBBY', url: LOBBY, documentLifecycle: 'active', frameType: 'outermost_frame',
    transitionType: 'link', transitionQualifiers: [],
  });
  await flush();
  // The call page's last heartbeat comes after the commit; the mirror still knows its frame.
  await h.live(1, MEDIA, { documentId: call, url: CALL });
  free();
  await busy;
  await committed;
  await flush();
  assert.deepEqual(h.stored().tabs['1'], { incognito: false, site: 'call.test', endedAt: committedAt, frames: {} });
  assert.deepEqual(await h.liveOf(1), { live: { until: committedAt + MIN }, presenting: null });
});

test('a getAllFrames or windows.getAll that never settles does not stall the next change: after 2 s it counts as no answer, and changes nothing', { timeout: 20 * SEC }, async (t) => {
  const warn = t.mock.method(console, 'warn');
  // A report's document check never answers. The tab closed next waits behind it 2 s at most;
  // the report counts, as when Chrome cannot say.
  let hanging = false;
  const h = setup({ tabs: [{ id: 1, url: CALL }, { id: 2, url: OTHER }], wrap: answering('webNavigation.getAllFrames', () => (hanging ? 'hang' : null)) });
  await h.navigate(1, CALL);
  await h.navigate(2, OTHER);
  await h.live(2, MEDIA);
  hanging = true;
  await h.live(1, MEDIA);
  hanging = false;
  h.chrome._.tabs.delete(2);
  const removed = h.emit('tabs.onRemoved', 2, { windowId: 1, isWindowClosing: false });
  await flush();
  assert.deepEqual(Object.keys(h.stored().tabs), ['2'], 'both wait for the check');
  await h.clock.advance(2 * SEC);
  await removed;
  assert.deepEqual(Object.keys(h.stored().tabs), ['1']);
  assert.deepEqual(h.siteReads(), reads('other.test'));
  assert.deepEqual(await h.liveOf(1), { live: { until: null }, presenting: null });

  // A new worker's first look at the windows never answers. Its first change waits 2 s at most;
  // the windows the stored signal has stay in fullscreen.
  const first = setup({ tabs: [{ id: 1, url: CALL }, { id: 2, url: NEWS }] });
  await first.navigate(1, CALL);
  await first.navigate(2, NEWS);
  await first.windowState(1, 'fullscreen');
  let silent = false;
  const next = setup({ share: first, wrap: answering('windows.getAll', () => (silent ? 'hang' : null)) });
  await next.bg.get('CJState').ready;
  silent = true;
  await next.live(1, MEDIA);
  silent = false;
  assert.equal(next.stored().tabs['1'], undefined, 'the report waits for the windows');
  await next.clock.advance(2 * SEC);
  await flush();
  assert.equal(next.stored().tabs['1'].frames[next.tops.get(1)].active, true);
  assert.deepEqual(next.stored().presenting, { signature: 'w1', endedAt: null, ignoredSignature: null });
  assert.deepEqual(await next.liveOf(2), { live: null, presenting: { until: null } });
  assert.equal(warn.mock.callCount(), 0);
});

test('a live hold starting removes no style', async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }, { id: 2, url: LOBBY }] });
  const SDK = { documentId: 'SDK', frameId: 3, url: WIDGET };
  await h.navigate(1, CALL, { frames: [frame(3, 0, 'SDK', WIDGET)] });
  await h.navigate(2, LOBBY);
  await h.engineDone(1);
  assert.equal(h.sent('optOut').length, 1, "the engine acted in tab 1: its style is in the page");
  // The engine in the site's other tab starts looking for a banner before the call.
  const lobby = h.sender(2);
  await h.message({ type: 'init', url: LOBBY }, lobby);

  // The call starts in a sub-frame, then the top document goes fullscreen; a call starts in
  // the other tab too.
  await h.live(1, MEDIA, SDK);
  await h.live(1, { active: true, kinds: ['fullscreen', 'media'], display: false });
  await h.live(2, MEDIA);
  assert.deepEqual(names(await h.forTab(1)), ['live-session']);
  assert.deepEqual(names(await h.forTab(2)), ['live-session']);
  // The banner the engine finds now is left alone: no optOut.
  await h.message({ type: 'popupFound', cmp: 'cwarn', url: LOBBY }, lobby);
  assert.equal(h.sent('optOut').length, 1);
  assert.equal((await h.bg.get('CJTabs').getTab(2)).docs[lobby.documentId].leftAlone, 'holding');
  // The calls go on, then end.
  for (let i = 0; i < 3; i += 1) {
    await h.clock.advance(10 * SEC);
    await h.live(1, MEDIA, SDK);
    await h.live(1, { active: true, kinds: ['fullscreen', 'media'], display: false });
    await h.live(2, MEDIA);
  }
  await h.live(1, ENDED, SDK);
  await h.live(1, ENDED);
  await h.live(2, ENDED);
  await h.clock.advance(2 * MIN);
  assert.deepEqual(names(await h.forTab(1)), []);
  assert.deepEqual(h.styleRemovals(), []);
});

test('presenting removes no style', async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }, { id: 2, url: NEWS }] });
  await h.navigate(1, CALL);
  await h.navigate(2, NEWS);
  await h.engineDone(1);
  assert.equal(h.sent('optOut').length, 1, "the engine acted in tab 1: its style is in the page");
  // The engine in another tab starts looking for a banner before the presentation.
  const news = h.sender(2);
  await h.message({ type: 'init', url: NEWS }, news);

  // The window goes fullscreen, and tab 1 shares a screen.
  await h.windowState(1, 'fullscreen');
  await h.live(1, SHARE);
  assert.deepEqual(names(await h.forTab(1)), ['live-session', 'presenting']);
  assert.deepEqual(names(await h.forTab(2)), ['presenting']);
  // The banner the engine finds now is left alone: no optOut.
  await h.message({ type: 'popupFound', cmp: 'cwarn', url: NEWS }, news);
  assert.equal(h.sent('optOut').length, 1);
  assert.equal((await h.bg.get('CJTabs').getTab(2)).docs[news.documentId].leftAlone, 'holding');
  await h.live(1, ENDED);
  await h.windowState(1, 'normal');
  await h.clock.advance(2 * MIN);
  assert.deepEqual(names(await h.forTab(2)), []);
  assert.deepEqual(h.styleRemovals(), []);
});

test('heartbeats that change nothing write nothing; at is refreshed at most every 20 s', async () => {
  const h = setup();
  await h.navigate(1, CALL);
  const writer = h.bg.get('CJState').writer;
  const run = writer.run;
  let tasks = 0;
  writer.run = (task) => { tasks += 1; return run(task); };
  const heartbeat = async () => {
    const before = { tasks, writes: h.liveWrites() };
    await h.live(1, MEDIA);
    return { tasks: tasks - before.tasks, writes: h.liveWrites() - before.writes };
  };

  const start = h.now();
  assert.deepEqual(await heartbeat(), { tasks: 1, writes: 1 }, 'the first report is a change');
  const top = h.tops.get(1);
  // 10 s apart: the 10 s one costs nothing, the 20 s one refreshes at, and so on.
  const seen = [];
  for (let i = 1; i <= 5; i += 1) {
    await h.clock.advance(10 * SEC);
    seen.push(await heartbeat());
  }
  const none = { tasks: 0, writes: 0 };
  const refresh = { tasks: 1, writes: 1 };
  assert.deepEqual(seen, [none, refresh, none, refresh, none]);
  assert.equal(h.stored().tabs['1'].frames[top].at, start + 40 * SEC);
  // A change writes at once.
  await h.clock.advance(SEC);
  const before = h.liveWrites();
  await h.live(1, { active: true, kinds: ['fullscreen', 'media'], display: false });
  assert.equal(h.liveWrites(), before + 1);
  assert.deepEqual(h.stored().tabs['1'].frames[top], { active: true, kinds: ['fullscreen', 'media'], display: false, at: start + 51 * SEC });
  writer.run = run;
});

// task-12-additions item 1: one rule, written once in worker/policy.js.
test('only live holds: every reason that sets the mode is live-session or presenting; cookies-off-by-you sets none, banners-off-by-you does', () => {
  const h = setup();
  const only = (...reasons) => h.bg.get('CJPolicy').onlyLiveHolds(reasons.map((reason) => ({ reason, until: null })));
  assert.equal(only(), false, 'no reason');
  assert.equal(only('cookies-off-by-you'), false, 'no reason that sets the mode');
  assert.equal(only('live-session'), true);
  assert.equal(only('presenting'), true);
  assert.equal(only('live-session', 'presenting'), true);
  assert.equal(only('live-session', 'cookies-off-by-you'), true);
  assert.equal(only('presenting', 'cookies-off-by-you'), true);
  assert.equal(only('live-session', 'banners-off-by-you'), false);
  for (const other of ['needs-reload', 'snoozed', 'paused-by-you', 'auto-page-covered', 'auto-reloads', 'tab-unknown', 'local-site',
    'signin-page', 'signin-hold', 'site-banners-off-by-you']) {
    assert.equal(only('live-session', other), false, other);
    assert.equal(only('presenting', other), false, other);
  }
});

test('a bfcache restore under a call, or while presenting, keeps the engine style; the frames of a paused site still lose theirs', async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }] });
  await h.navigate(1, CALL, { frames: [frame(3, 0, 'SDK', WIDGET)] });
  await h.engineDone(1);
  const restored = () => h.message({ type: 'PAGE_EVENT', kind: 'pageshow-persisted' }, h.sender(1));

  await h.live(1, MEDIA);
  await restored();
  assert.deepEqual(h.styleRemovals(), [], 'under the call');
  await h.live(1, ENDED);
  await h.clock.advance(MIN);
  await h.windowState(1, 'fullscreen');
  assert.deepEqual(names(await h.forTab(1)), ['presenting']);
  await restored();
  assert.deepEqual(h.styleRemovals(), [], 'while presenting');

  // A site the person paused (synced in, it takes the style out at once): its frames lose
  // the style again at the restore, as at any restore.
  await h.live(1, MEDIA);
  await h.chrome.storage.sync.set({ pausedSites: ['widget.test'] });
  await flush();
  assert.deepEqual(h.styleRemovals(), [{ tabId: 1, documentIds: ['SDK'], ids: ENGINE_STYLE_IDS }], 'the pause');
  await restored();
  assert.deepEqual(h.styleRemovals().slice(1), [{ tabId: 1, documentIds: ['SDK'], ids: ENGINE_STYLE_IDS }], 'the restore');
});

test('a covered page during a call still trips R4, which removes the style', async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }] });
  const top = await h.navigate(1, CALL);
  const s = h.sender(1);
  await h.message({ type: 'init', url: CALL }, s);
  await h.message({ type: 'popupFound', cmp: 'cwarn', url: CALL }, s);
  assert.equal(h.sent('optOut').length, 1, 'the engine was let act before the call');
  // The call starts as the engine finishes; the page is covered in both samples.
  await h.live(1, MEDIA);
  h.samples.push(COVERED(3), COVERED(3));
  await h.message({ type: 'autoconsentDone', cmp: 'cwarn', isCosmetic: true, url: CALL }, s);
  assert.deepEqual(h.styleRemovals(), [], 'the report alone takes nothing off under the call');
  await h.clock.advance(4500);
  assert.deepEqual(h.styleRemovals(), [{ tabId: 1, documentIds: [top], ids: ['autoconsent-css-rules'] }]);
  assert.deepEqual(names(await h.forTab(1)), ['auto-page-covered', 'live-session']);
});

// Step 3(d): headless Chromium 149 never opens a Document Picture-in-Picture window, so A5's
// Picture-in-Picture variant is checked here, from content.js's report.
test('A5: the video moved into a Picture-in-Picture window holds the tab while it stays open: no deletion for 2 minutes', async () => {
  const h = setup();
  await h.navigate(1, CALL);
  await h.live(1, PIP);
  await h.setCookie({ name: '_fbp', domain: '.call.test' });
  for (let i = 0; i < 12; i += 1) {
    await h.clock.advance(10 * SEC);
    await h.live(1, PIP);
  }
  assert.deepEqual(names(await h.forTab(1)), ['live-session']);
  assert.deepEqual(h.cookies(), ['0|.call.test|_fbp']);
  // The window closes (its pagehide): 60 s more, then the tracker goes.
  await h.live(1, ENDED);
  await h.clock.advance(MIN + 5 * SEC);
  assert.deepEqual(h.cookies(), []);
});

test('a report from a page not shown, from no tab or document, or from a tab with no web page records nothing, and warns nothing', async (t) => {
  const warn = t.mock.method(console, 'warn');
  const h = setup({ tabs: [{ id: 1, url: CALL }, { id: 2, url: 'about:blank' }] });
  await h.navigate(1, CALL);
  await h.live(1, MEDIA, { documentLifecycle: 'prerender' });
  await h.live(1, MEDIA, { documentLifecycle: 'cached' });
  await h.message({ type: 'LIVE_STATE', ...MEDIA }, {});
  await h.message({ type: 'LIVE_STATE', ...MEDIA }, { tab: h.sender(1).tab, frameId: 0, url: CALL });
  await h.live(2, MEDIA);
  // A report the worker has no record of, that says nothing is live.
  await h.live(1, ENDED);
  assert.equal(h.chrome._.storage.session.live, undefined);
  assert.deepEqual(names(await h.forTab(1)), []);
  assert.deepEqual(await h.held('0'), []);
  assert.equal(warn.mock.callCount(), 0);
});
