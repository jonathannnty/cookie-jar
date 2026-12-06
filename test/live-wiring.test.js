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
const FULLSCREEN = { active: true, kinds: ['fullscreen'], display: false };
const ENDED = { active: false, kinds: [], display: false };

// The top document's answers to GET_PAGE_STATE 'sample' (CJPageCheck).
const CLEAR = { readyState: 'complete', cover: { covered: false, layerKey: null }, locked: false };
const COVERED = (layerKey) => ({ ...CLEAR, cover: { covered: true, layerKey } });

// A frame as webNavigation.getAllFrames lists it.
const frame = (frameId, parentFrameId, documentId, url) => ({ frameId, parentFrameId, documentId, url, documentLifecycle: 'active' });
const names = (decision) => decision.reasons.map((r) => r.reason);

// tabs: [{id, url, incognito}] open in a session the worker has run in already (its start
// re-injects nothing), in window 1, or window 2 for incognito ones. share: a setup whose
// browser this worker starts in, as after a restart: its storage, tabs, windows, frames and
// cookies, at its time; the worker's memory and timers start again.
function setup({ tabs = [{ id: 1, url: CALL }], share = null } = {}) {
  const clock = createClock(share ? share.now() : undefined);
  const chrome = createChrome({ clock });
  if (share) {
    for (const key of ['storage', 'tabs', 'windows', 'frames', 'cookies']) chrome._[key] = share.chrome._[key];
  } else {
    chrome._.storage.session.meta = { startedAt: 0, incognitoReset: false };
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
  const bg = loadBackground({ chrome, clock });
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
    async message(msg, sender = {}) {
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
    // The URLs whose cookies were read to apply the preferences (CJCookies.applyPreferences), in order.
    applied: () => chrome._.calls.filter((c) => c.api === 'cookies.getAll' && 'url' in c.args[0] && !('name' in c.args[0]))
      .map((c) => c.args[0].url),
    // A site's cookies read to be judged again (CJCookies.applyToSite), as store|domain, and
    // store|topLevelSite for those partitioned under it; sorted.
    siteReads: () => chrome._.calls.filter((c) => c.api === 'cookies.getAll' && !('url' in c.args[0]))
      .map((c) => `${c.args[0].storeId}|${c.args[0].domain || c.args[0].partitionKey.topLevelSite}`).sort(),
    // Where the engine's styles were taken out (CJPauses.removeEngineStyles), in order.
    styleRemovals: () => chrome._.calls.filter((c) => c.api === 'scripting.executeScript' && c.args[0].func.name === 'removeStyleElements')
      .map((c) => ({ ...plain(c.args[0].target), ids: plain(c.args[0].args[0]) })),
  };
  return h;
}

// A site's cookies read when its hold ends (siteReads): its own, and those partitioned under it.
const reads = (site, store = '0') => [`${store}|${site}`, `${store}|http://${site}`, `${store}|https://${site}`].sort();

test('an active frame makes the tab live-session; the hold ends 60 s after the last active report, or 60 s after a lapsed heartbeat', async () => {
  const h = setup({ tabs: [{ id: 1, url: CALL }, { id: 2, url: NEWS }] });
  await h.navigate(1, CALL);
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

  // A heartbeat that stops coming (its frame taken out, its renderer gone): the report lapses
  // 30 s after it, and the hold ends 60 s after that.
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
  for (const [tabId, url] of [[1, CALL], [2, OTHER], [3, NEWS]]) await h.navigate(tabId, url);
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

  // A site the person paused: its frames lose the style, as at any restore.
  await h.live(1, MEDIA);
  await h.chrome.storage.sync.set({ pausedSites: ['widget.test'] });
  await flush();
  await restored();
  assert.deepEqual(h.styleRemovals(), [{ tabId: 1, documentIds: ['SDK'], ids: ENGINE_STYLE_IDS }]);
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
