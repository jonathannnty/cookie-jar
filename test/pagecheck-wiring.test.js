// The covered-page, locked-page and blank-page checks after a banner action (CJPageCheck).
// Before optOut, the top document takes a snapshot. 1.5 s after autoconsentDone, while the
// policy is active, the top document is sampled once it has loaded, and again 3 s later.
// Covered by one layer of the snapshot in both samples, or, after a cosmetic action,
// locked in both or blank (PC15): the engine's style leaves, and banner handling is off
// for the site for 7 days, which the tab's '!' shows; the style also leaves the store's
// other tabs whose top page is on the site. A local site gets the style removal only: no
// automatic pause, so no mark. Driven through background.js's listeners against the chrome
// stub and the fake clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBackground } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';

// Cookie Jar's popup page, as a message's sender: only the extension's own pages are answered (CJMessages.handle).
const POPUP = { url: 'chrome-extension://cookiejar-test/popup/popup.html' };

const TOP_URL = 'https://www.shop.example/cart';
const SITE = 'shop.example';
// A consent platform's frame (Sourcepoint's shape), where the engine runs.
const FRAME_URL = 'https://cmp.example/index.html?message_id=1';
const NEXT_URL = 'https://www.shop.example/next';
const WEEK = 7 * 86400000;

// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => (value === undefined ? undefined : structuredClone(value));
// Lets every queued promise chain finish; the fake clock's timers wait for advance().
const flush = () => new Promise((resolve) => setImmediate(resolve));

// The top document's answers to GET_PAGE_STATE 'sample'.
const CLEAR = { readyState: 'complete', cover: { covered: false, layerKey: null }, locked: false };
const COVERED = (layerKey) => ({ ...CLEAR, cover: { covered: true, layerKey } });
const LOCKED = { ...CLEAR, locked: true };
const LOADING = { ...CLEAR, readyState: 'interactive' };
const GONE = () => { throw new Error('Could not establish connection. Receiving end does not exist.'); };
// The style ids the page check's gate and sweep take out, and those R57 takes out when an
// engine report comes from a document whose policy is no longer active (CJEngine).
const STYLE = [['autoconsent-css-rules']];
const R57 = [['autoconsent-css-rules', 'autoconsent-prehide']];

// Tab 1 shows url in document A, with a sub-frame B at FRAME_URL. sync: what sync
// storage holds when the worker starts.
function setup({ url = TOP_URL, incognito = false, sync = {} } = {}) {
  const clock = createClock();
  const chrome = createChrome({ clock });
  Object.assign(chrome._.storage.sync, plain(sync));
  // A worker that has run in this session already: its start re-injects nothing.
  chrome._.storage.session.meta = { startedAt: 0, incognitoReset: false };
  const tab = { id: 1, windowId: 1, active: true, incognito, url };
  chrome._.addTab(tab);
  const A = { tab, frameId: 0, documentId: 'A', url };
  const B = { tab, frameId: 3, documentId: 'B', url: FRAME_URL };
  chrome._.setFrames(1, [
    { frameId: 0, parentFrameId: -1, documentId: 'A', url, documentLifecycle: 'active' },
    { frameId: 3, parentFrameId: 0, documentId: 'B', url: FRAME_URL, documentLifecycle: 'active' },
  ]);
  const sent = [];
  // The samples the page answers with, in order; CLEAR once they run out.
  const samples = [];
  // The pages' answers by message type: (documentId, msg) => the reply. Nobody has
  // typed; every other message gets no reply.
  const answers = {
    GET_INPUT_STATE: () => ({ inputSeen: false }),
    GET_PAGE_STATE: (_documentId, msg) => (msg.op === 'snapshot' ? { ok: true } : (samples.shift() || CLEAR)),
  };
  chrome._.onTabMessage((tabId, msg, options) => {
    sent.push(plain({ tabId, msg, options }));
    return answers[msg.type] ? answers[msg.type](options && options.documentId, msg) : undefined;
  });
  const bg = loadBackground({ chrome, clock });
  bg.get('CJState').now = clock.now;
  const h = {
    bg,
    clock,
    chrome,
    A,
    B,
    samples,
    answers,
    // The tab messages sent so far (with this type, and op).
    sent: (type, op) => sent.filter((s) => (type === undefined || s.msg.type === type) && (op === undefined || s.msg.op === op)),
    // A message through background.js's listener; resolves with its reply, if any.
    async message(msg, from = POPUP) {
      const reply = await chrome._.emit('runtime.onMessage', msg, from);
      await flush();
      return plain(reply);
    },
    // webNavigation.onCommitted for a new top-level document of tab 1, or of tabId.
    async commit(documentId, docUrl, tabId = 1) {
      await chrome._.emit('webNavigation.onCommitted', {
        tabId, frameId: 0, parentFrameId: -1, documentId, url: docUrl, documentLifecycle: 'active',
        frameType: 'outermost_frame', transitionType: 'link', transitionQualifiers: [],
      });
      await flush();
    },
    record: async () => plain(await bg.get('CJTabs').getTab(1)),
    policy: async (tabId = 1) => plain(await bg.get('CJPolicy').forTab(tabId)),
    // executeScript's calls so far: where they ran and with which style ids.
    styleRemovals: () => chrome._.calls.filter((c) => c.api === 'scripting.executeScript')
      .map((c) => plain({ target: c.args[0].target, args: c.args[0].args })),
    badges: () => chrome._.calls.filter((c) => c.api === 'action.setBadgeText' && c.args[0].tabId === 1).map((c) => c.args[0].text),
    autoPauses: () => plain(chrome._.storage.local.autoPauses),
    // Tab 1 shows A, whose engine has started; the engine in `from` finds a banner,
    // Cookie Jar sends optOut, and the engine reports it done.
    async bannerDone(from = A, isCosmetic = true) {
      await h.commit('A', url);
      await h.message({ type: 'init', url }, A);
      await h.actOn(from, isCosmetic);
    },
    // A sub-frame's engine starts first: only its init records it.
    async actOn(from, isCosmetic) {
      if (from.frameId !== 0) await h.message({ type: 'init', url: from.url }, from);
      await h.message({ type: 'popupFound', cmp: 'cwarn', url: from.url }, from);
      await h.message({ type: 'autoconsentDone', cmp: 'cwarn', isCosmetic, url: from.url }, from);
    },
  };
  return h;
}

// The reasons of a policy decision.
const names = (decision) => decision.reasons.map((r) => r.reason);

// No style removal, no automatic pause and no mark, once every chain under way has ended.
// since: the style removals made before, by something else (a pause), to leave out.
async function assertNothingDone(h, message, since = 0) {
  await flush();
  await flush();
  assert.deepEqual(h.styleRemovals().slice(since), [], message);
  assert.equal(h.chrome._.storage.local.autoPauses, undefined, message);
  assert.equal(h.chrome._.storage.session.incognitoAutoPauses, undefined, message);
  const record = await h.record();
  assert.equal(record && record.mark, null, message);
  assert.equal(h.badges().includes('!'), false, message);
}

test("the snapshot is the top document's, taken before optOut", async () => {
  const h = setup();
  await h.bannerDone(h.B, false); // a banner in the sub-frame
  const types = h.sent().map((s) => s.msg.type);
  assert.deepEqual(h.sent('GET_PAGE_STATE').map((s) => [s.msg.op, s.options]), [['snapshot', { documentId: 'A' }]]);
  assert.ok(types.indexOf('GET_PAGE_STATE') < types.indexOf('optOut'), 'before optOut');
});

test('a snapshot that is not answered holds optOut back 500 ms at most', async () => {
  const h = setup();
  h.answers.GET_PAGE_STATE = () => new Promise(() => {});
  await h.commit('A', TOP_URL);
  await h.message({ type: 'init', url: TOP_URL }, h.A);
  await h.message({ type: 'popupFound', cmp: 'cwarn', url: TOP_URL }, h.A);
  await h.clock.advance(499);
  assert.deepEqual(h.sent('optOut'), []);
  await h.clock.advance(1);
  assert.equal(h.sent('optOut').length, 1);
});

test('covered twice by the same layer: styles removed, 7-day banners-off record, ! mark', async () => {
  const h = setup();
  h.samples.push(COVERED(3), COVERED(3));
  await h.bannerDone();
  const doneAt = h.clock.now();
  await h.clock.advance(1499);
  assert.deepEqual(h.sent('GET_PAGE_STATE', 'sample'), [], 'nothing for 1.5 s');
  await h.clock.advance(1);
  assert.deepEqual(h.sent('GET_PAGE_STATE', 'sample').map((s) => s.options), [{ documentId: 'A' }], 'sample A, of the top document');
  await h.clock.advance(2999);
  assert.equal(h.sent('GET_PAGE_STATE', 'sample').length, 1, 'sample B comes 3 s later');
  await assertNothingDone(h, 'nothing before sample B');
  await h.clock.advance(1);
  const since = doneAt + 4500;
  assert.deepEqual(h.styleRemovals(), [{ target: { tabId: 1, documentIds: ['A'] }, args: [['autoconsent-css-rules']] }]);
  assert.deepEqual(h.autoPauses(), { [SITE]: { banners: { reason: 'auto-page-covered', since, until: since + 604800000 } } });
  assert.equal((await h.record()).mark, '!');
  assert.equal(h.badges().at(-1), '!');
  const decision = await h.policy();
  assert.deepEqual([decision.mode, decision.reasons], ['banners-off', [{ reason: 'auto-page-covered', until: since + WEEK }]]);
  assert.deepEqual(decision.actions, [{ reason: 'auto-page-covered', action: 'turn-back-on' }]);
});

test('covered by two different layers, or in one sample only: nothing happens', async () => {
  for (const pair of [[COVERED(3), COVERED(4)], [COVERED(3), CLEAR], [CLEAR, COVERED(3)]]) {
    const h = setup();
    h.samples.push(...pair);
    await h.bannerDone();
    await h.clock.advance(4500);
    assert.equal(h.sent('GET_PAGE_STATE', 'sample').length, 2);
    await assertNothingDone(h, JSON.stringify(pair));
  }
});

test('locked in both samples after a cosmetic action: the same, with auto-page-locked', async () => {
  const h = setup();
  h.samples.push(LOCKED, LOCKED);
  await h.bannerDone(h.A, true);
  const since = h.clock.now() + 4500;
  await h.clock.advance(4500);
  assert.deepEqual(h.styleRemovals(), [{ target: { tabId: 1, documentIds: ['A'] }, args: [['autoconsent-css-rules']] }]);
  assert.deepEqual(h.autoPauses(), { [SITE]: { banners: { reason: 'auto-page-locked', since, until: since + WEEK } } });
  assert.equal((await h.record()).mark, '!');

  // Covered and locked: covered names it.
  const both = setup();
  both.samples.push({ ...COVERED(3), locked: true }, { ...COVERED(3), locked: true });
  await both.bannerDone(both.A, true);
  await both.clock.advance(4500);
  assert.equal(both.autoPauses()[SITE].banners.reason, 'auto-page-covered');
});

test('locked, but the engine clicked (not cosmetic), or locked in one sample only: nothing happens', async () => {
  const clicked = setup();
  clicked.samples.push(LOCKED, LOCKED);
  await clicked.bannerDone(clicked.A, false);
  await clicked.clock.advance(4500);
  assert.equal(clicked.sent('GET_PAGE_STATE', 'sample').length, 2);
  await assertNothingDone(clicked, 'not cosmetic');

  const once = setup();
  once.samples.push(LOCKED, CLEAR);
  await once.bannerDone(once.A, true);
  await once.clock.advance(4500);
  await assertNothingDone(once, 'locked once');
});

test('local sites get the style removal but no record', async () => {
  const url = 'http://localhost:3000/';
  const h = setup({ url, sync: { preferences: { runOnLocalSites: true } } });
  h.samples.push(COVERED(3), COVERED(3));
  await h.bannerDone();
  const badges = h.badges();
  await h.clock.advance(4500);
  assert.deepEqual(h.styleRemovals(), [{ target: { tabId: 1, documentIds: ['A'] }, args: [['autoconsent-css-rules']] }]);
  assert.equal(h.chrome._.storage.local.autoPauses, undefined);
  // The mark comes only with an automatic pause.
  assert.equal((await h.record()).mark, null, 'no mark');
  assert.deepEqual(h.badges(), badges, 'no badge change');
  assert.equal((await h.policy()).mode, 'active');
});

test('the automatic pause takes the engine style off every frame of the other tabs that show the site, in the same store only', async () => {
  const h = setup();
  const PAGE_2 = 'https://shop.example/b';
  const NEWS = 'https://news.example/';
  const frame = (frameId, parentFrameId, documentId, url) => ({ frameId, parentFrameId, documentId, url, documentLifecycle: 'active' });
  // Tab 2 shows the site, with a frame; tab 3 shows another site with the site in a
  // frame; tab 4 shows the site in incognito.
  const tabs = {
    2: { tab: { id: 2, windowId: 1, active: false, incognito: false, url: PAGE_2 }, frames: [frame(0, -1, 'T2', PAGE_2), frame(5, 0, 'T2F', FRAME_URL)] },
    3: { tab: { id: 3, windowId: 1, active: false, incognito: false, url: NEWS }, frames: [frame(0, -1, 'T3', NEWS), frame(6, 0, 'T3F', 'https://www.shop.example/embed')] },
    4: { tab: { id: 4, windowId: 2, active: true, incognito: true, url: PAGE_2 }, frames: [frame(0, -1, 'T4', PAGE_2)] },
  };
  for (const [id, { tab, frames }] of Object.entries(tabs)) {
    h.chrome._.addTab(tab);
    h.chrome._.setFrames(tab.id, frames);
    await h.commit(frames[0].documentId, frames[0].url, Number(id));
  }
  h.samples.push(COVERED(3), COVERED(3));
  await h.bannerDone(); // tab 1, at 0 s
  await h.clock.advance(3500);
  // At 3.5 s the engine acts in tab 2 too, while the policy is still active there.
  const T2 = { tab: tabs[2].tab, frameId: 0, documentId: 'T2', url: PAGE_2 };
  await h.message({ type: 'init', url: PAGE_2 }, T2);
  await h.actOn(T2, true);
  assert.deepEqual(h.sent('optOut').map((s) => s.tabId), [1, 2], 'both tabs were acted on');
  const since = h.clock.now() + 1000;
  await h.clock.advance(1000); // 4.5 s: tab 1 steps back
  await h.clock.advance(20000);
  assert.deepEqual(h.styleRemovals(), [
    { target: { tabId: 1, documentIds: ['A'] }, args: STYLE },
    { target: { tabId: 2, documentIds: ['T2', 'T2F'] }, args: STYLE },
    // Tab 2's own check, at its gate (5 s): the site's banners are off.
    { target: { tabId: 2, documentIds: ['T2'] }, args: STYLE },
  ], 'not tab 3, where the site is only a frame, nor tab 4, in incognito');
  // The record and tab 1's mark are as tab 1's step back left them.
  assert.deepEqual(h.autoPauses(), { [SITE]: { banners: { reason: 'auto-page-covered', since, until: since + WEEK } } });
  assert.equal((await h.record()).mark, '!');
  // Tab 2's own check found the site's banners off, so it sampled nothing. It gets no
  // mark: its popup explains through the policy.
  assert.deepEqual(h.sent('GET_PAGE_STATE', 'sample').filter((s) => s.tabId === 2), []);
  assert.equal(plain(await h.bg.get('CJTabs').getTab(2)).mark, null);
  const decision = await h.policy(2);
  assert.deepEqual([decision.mode, names(decision)], ['banners-off', ['auto-page-covered']]);
});

test("a banner action in another tab that lands after the sweep: R57 takes the style off at its report, and that tab's check at its gate", async () => {
  // The other tab's banner was decided while the policy was still active there, but its
  // engine applies the hide (and reports done) only after tab 1's step back swept the
  // site's tabs. With a stand-down reason beside the automatic pause, the same.
  for (const standDown of [false, true]) {
    const h = setup();
    const PAGE_2 = 'https://shop.example/b';
    const tab2 = { id: 2, windowId: 1, active: false, incognito: false, url: PAGE_2 };
    const T2 = { tab: tab2, frameId: 0, documentId: 'T2', url: PAGE_2 };
    h.chrome._.addTab(tab2);
    h.chrome._.setFrames(2, [{ frameId: 0, parentFrameId: -1, documentId: 'T2', url: PAGE_2, documentLifecycle: 'active' }]);
    await h.commit('T2', PAGE_2, 2);
    h.samples.push(COVERED(3), COVERED(3));
    await h.bannerDone(); // tab 1, at 0 s
    await h.clock.advance(3500);
    await h.message({ type: 'init', url: PAGE_2 }, T2);
    await h.message({ type: 'popupFound', cmp: 'cwarn', url: PAGE_2 }, T2);
    assert.deepEqual(h.sent('optOut').map((s) => s.tabId), [1, 2], 'both tabs were acted on');
    await h.clock.advance(1000); // 4.5 s: tab 1 steps back, and the sweep reaches tab 2
    assert.deepEqual(h.styleRemovals(), [
      { target: { tabId: 1, documentIds: ['A'] }, args: STYLE }, { target: { tabId: 2, documentIds: ['T2'] }, args: STYLE },
    ]);
    const pauses = h.autoPauses();
    if (standDown) await h.bg.get('CJTabs').updateTab(2, (tab) => Object.assign(tab, { needsReload: true }));
    const decision = await h.policy(2);
    assert.deepEqual(names(decision), standDown ? ['needs-reload', 'auto-page-covered'] : ['auto-page-covered']);
    // Only now does tab 2's engine report its banner done: R57 takes its hide off at once.
    await h.message({ type: 'autoconsentDone', cmp: 'cwarn', isCosmetic: true, url: PAGE_2 }, T2);
    assert.deepEqual(h.styleRemovals().slice(2), [{ target: { tabId: 2, documentIds: ['T2'] }, args: R57 }], `R57, stand-down: ${standDown}`);
    await h.clock.advance(1500); // tab 2's check reaches its gate, which takes its own style off
    assert.deepEqual(h.styleRemovals().slice(3), [{ target: { tabId: 2, documentIds: ['T2'] }, args: STYLE }], `gate, stand-down: ${standDown}`);
    // Nothing else: no sample, no record, no mark.
    await h.clock.advance(20000);
    assert.equal(h.styleRemovals().length, 4);
    assert.deepEqual(h.sent('GET_PAGE_STATE', 'sample').filter((s) => s.tabId === 2), []);
    assert.deepEqual(h.autoPauses(), pauses, "tab 1's record, as its step back wrote it");
    assert.equal(plain(await h.bg.get('CJTabs').getTab(2)).mark, null);
  }
});

test('under an automatic pause, a hide reported by an optOutResult alone, which no check follows, is taken off by R57', async () => {
  const h = setup();
  const PAGE_2 = 'https://shop.example/b';
  const tab2 = { id: 2, windowId: 1, active: false, incognito: false, url: PAGE_2 };
  const T2 = { tab: tab2, frameId: 0, documentId: 'T2', url: PAGE_2 };
  h.chrome._.addTab(tab2);
  h.chrome._.setFrames(2, [{ frameId: 0, parentFrameId: -1, documentId: 'T2', url: PAGE_2, documentLifecycle: 'active' }]);
  await h.commit('T2', PAGE_2, 2);
  h.samples.push(COVERED(3), COVERED(3));
  await h.bannerDone(); // tab 1, at 0 s
  await h.clock.advance(3500);
  await h.message({ type: 'init', url: PAGE_2 }, T2);
  await h.message({ type: 'popupFound', cmp: 'cwarn', url: PAGE_2 }, T2);
  assert.deepEqual(h.sent('optOut').map((s) => s.tabId), [1, 2], 'both tabs were acted on');
  await h.clock.advance(1000); // 4.5 s: tab 1 steps back, and the sweep reaches tab 2
  assert.equal(h.styleRemovals().length, 2);
  // Tab 2's engine applies its hide after the sweep and reports only its optOutResult: no
  // autoconsentDone, so no check and no gate.
  await h.message({ type: 'optOutResult', cmp: 'cwarn', result: true, scheduled: false, url: PAGE_2 }, T2);
  assert.deepEqual(h.styleRemovals().slice(2), [{ target: { tabId: 2, documentIds: ['T2'] }, args: R57 }]);
  await h.clock.advance(20000);
  assert.equal(h.styleRemovals().length, 3, 'nothing else');
  assert.deepEqual(h.sent('GET_PAGE_STATE', 'sample').filter((s) => s.tabId === 2), []);
});

test("a document's done that comes while its tab steps back reaches the gate, not the finished check", async () => {
  const h = setup();
  h.samples.push(COVERED(3), COVERED(3));
  await h.bannerDone(); // A's banner, at 0 s
  // The engine finds a banner in sub-frame B too, and Cookie Jar sends optOut there.
  await h.message({ type: 'init', url: FRAME_URL }, h.B);
  await h.message({ type: 'popupFound', cmp: 'cwarn', url: FRAME_URL }, h.B);
  assert.deepEqual(h.sent('optOut').map((s) => s.options), [{ documentId: 'A' }, { documentId: 'B' }]);
  // B's engine reports done while tab 1 steps back: as the step back takes the style off A.
  let late = null;
  h.chrome._.onExecuteScript(() => {
    late = late || h.chrome._.emit('runtime.onMessage', { type: 'autoconsentDone', cmp: 'cwarn', isCosmetic: true, url: FRAME_URL }, h.B);
    return undefined;
  });
  await h.clock.advance(4500);
  assert.ok(late, 'B reported during the step back');
  // The step back takes the style off A; B's report, once the site's banners are off, has R57 take it off B.
  assert.deepEqual(h.styleRemovals(), [
    { target: { tabId: 1, documentIds: ['A'] }, args: STYLE }, { target: { tabId: 1, documentIds: ['B'] }, args: R57 },
  ]);
  await h.clock.advance(1500); // B's own check reaches its gate: the site's banners are off
  assert.deepEqual(h.styleRemovals().slice(2), [{ target: { tabId: 1, documentIds: ['B', 'A'] }, args: STYLE }]);
  await h.clock.advance(20000);
  assert.equal(h.sent('GET_PAGE_STATE', 'sample').length, 2, "A's check sampled twice; B's sampled nothing");
  assert.equal(h.autoPauses()[SITE].banners.reason, 'auto-page-covered');
  assert.equal(h.badges().filter((text) => text === '!').length, 1, 'one mark');
});

test("the automatic pause goes to the store of the tab as Chrome reports it, not the tab record's", async () => {
  // An incognito tab whose record says regular (newTab's default): the record goes to
  // session storage, and Turn back on ends it there.
  const h = setup({ incognito: true });
  h.samples.push(COVERED(3), COVERED(3));
  await h.bannerDone();
  await h.bg.get('CJTabs').updateTab(1, (tab) => Object.assign(tab, { incognito: false }));
  await h.clock.advance(4500);
  assert.equal(h.chrome._.storage.local.autoPauses, undefined, 'nothing on disk');
  assert.equal(plain(h.chrome._.storage.session.incognitoAutoPauses)[SITE].banners.reason, 'auto-page-covered');
  assert.equal((await h.record()).mark, '!');
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason: 'auto-page-covered' }), { ok: true });
  assert.deepEqual(plain(h.chrome._.storage.session.incognitoAutoPauses), {});

  // A tab Chrome cannot read when the record is written: session storage.
  const gone = setup();
  gone.samples.push(COVERED(3), COVERED(3));
  await gone.bannerDone();
  await gone.clock.advance(4000);
  gone.chrome._.tabs.delete(1);
  await gone.clock.advance(500);
  assert.equal(gone.chrome._.storage.local.autoPauses, undefined, 'nothing on disk');
  assert.equal(plain(gone.chrome._.storage.session.incognitoAutoPauses)[SITE].banners.reason, 'auto-page-covered');

  // The same at expiry: a commit after until in a tab Chrome cannot read, whose record
  // says regular, ends the session record.
  const expired = setup({ incognito: true });
  expired.samples.push(COVERED(3), COVERED(3));
  await expired.bannerDone();
  await expired.clock.advance(4500);
  const { until } = plain(expired.chrome._.storage.session.incognitoAutoPauses)[SITE].banners;
  await expired.bg.get('CJTabs').updateTab(1, (tab) => Object.assign(tab, { incognito: false }));
  expired.chrome._.tabs.delete(1);
  await expired.clock.advance(until - expired.clock.now());
  await expired.commit('C', NEXT_URL);
  assert.deepEqual(plain(expired.chrome._.storage.session.incognitoAutoPauses), {});
});

test('a pause that lands before the check cancels it', async () => {
  const h = setup();
  h.samples.push(COVERED(3), COVERED(3));
  await h.bannerDone();
  await h.clock.advance(1000);
  await h.chrome.storage.sync.set({ pausedSites: [SITE] });
  await flush();
  // The pause, synced in, takes the engine's styles out of every frame of the site's page at once.
  assert.deepEqual(h.styleRemovals(), [{ target: { tabId: 1, documentIds: ['A', 'B'] }, args: [['autoconsent-css-rules', 'autoconsent-prehide']] }], 'the pause');
  await h.clock.advance(20000);
  assert.deepEqual(h.sent('GET_PAGE_STATE', 'sample'), [], 'no sample message');
  await assertNothingDone(h, 'the check', 1);
});

test('the record ends only at a top-level commit after until; Turn back on and Resume end it at once', async () => {
  const h = setup();
  h.samples.push(COVERED(3), COVERED(3));
  await h.bannerDone();
  await h.clock.advance(4500);
  const { until } = h.autoPauses()[SITE].banners;
  await h.clock.advance(until - 1 - h.clock.now());
  await h.commit('C', NEXT_URL);
  assert.equal(h.autoPauses()[SITE].banners.until, until, 'a commit at until - 1 keeps it');
  assert.equal((await h.policy()).mode, 'banners-off');
  await h.clock.advance(1);
  await h.commit('D', 'https://www.other.example/');
  assert.equal(h.autoPauses()[SITE].banners.until, until, "another site's commit leaves it");
  await h.commit('E', 'https://shop.example/e');
  assert.deepEqual(h.autoPauses(), {}, 'a commit on the site at until ends it');

  // Turn back on, for an automatic pause only.
  const t = setup();
  t.samples.push(COVERED(3), COVERED(3));
  await t.bannerDone();
  await t.clock.advance(4500);
  assert.deepEqual(await t.message({ type: 'TURN_BACK_ON', tabId: 1, reason: 'paused-by-you' }), { ok: false });
  assert.equal(t.autoPauses()[SITE].banners.reason, 'auto-page-covered');
  assert.deepEqual(await t.message({ type: 'TURN_BACK_ON', tabId: 1, reason: 'auto-page-covered' }), { ok: true });
  assert.deepEqual(t.autoPauses(), {});
  assert.equal((await t.policy()).mode, 'active');

  // Resume.
  const r = setup();
  r.samples.push(LOCKED, LOCKED);
  await r.bannerDone();
  await r.clock.advance(4500);
  assert.equal(r.autoPauses()[SITE].banners.reason, 'auto-page-locked');
  assert.deepEqual(await r.message({ type: 'RESUME_SITE', site: SITE, incognito: false }), { ok: true });
  assert.deepEqual(r.autoPauses(), {});

  // In incognito the record lives in session storage only.
  for (const end of [
    (i) => i.message({ type: 'RESUME_SITE', site: SITE, incognito: true }),
    (i) => i.message({ type: 'TURN_BACK_ON', tabId: 1, reason: 'auto-page-covered' }),
  ]) {
    const i = setup({ incognito: true });
    i.samples.push(COVERED(3), COVERED(3));
    await i.bannerDone();
    const since = i.clock.now() + 4500;
    await i.clock.advance(4500);
    assert.equal(i.chrome._.storage.local.autoPauses, undefined, 'nothing on disk');
    assert.deepEqual(plain(i.chrome._.storage.session.incognitoAutoPauses), {
      [SITE]: { banners: { reason: 'auto-page-covered', since, until: since + WEEK } },
    });
    assert.equal((await i.policy()).mode, 'banners-off');
    await end(i);
    assert.deepEqual(plain(i.chrome._.storage.session.incognitoAutoPauses), {});
    assert.equal(i.chrome._.storage.local.autoPauses, undefined);
    assert.equal((await i.policy()).mode, 'active');
  }
});

test('a tab left open past until, with no commit, still shows the automatic pause', async () => {
  const h = setup();
  h.samples.push(COVERED(3), COVERED(3));
  await h.bannerDone();
  await h.clock.advance(4500);
  const { until } = h.autoPauses()[SITE].banners;
  await h.clock.advance(until + 3600000 - h.clock.now()); // an hour past until
  const decision = await h.policy();
  assert.deepEqual([decision.mode, names(decision)], ['banners-off', ['auto-page-covered']]);
  assert.equal(h.autoPauses()[SITE].banners.until, until, 'the record is still stored');
});

test('a commit at until keeps the record while another tab on the site relies on it; once that tab leaves, the next commit on the site ends it', async () => {
  for (const leave of ['commits on another site', 'closes', 'commits on the site']) {
    const h = setup();
    // Tab 2 shows the site too, committed before until.
    h.chrome._.addTab({ id: 2, windowId: 1, active: false, incognito: false, url: TOP_URL });
    await h.commit('T2', TOP_URL, 2);
    h.samples.push(COVERED(3), COVERED(3));
    await h.bannerDone();
    await h.clock.advance(4500);
    const { until } = h.autoPauses()[SITE].banners;
    await h.clock.advance(until - h.clock.now());
    await h.commit('C', NEXT_URL);
    assert.equal(h.autoPauses()[SITE] && h.autoPauses()[SITE].banners.until, until, `${leave}: tab 2 still relies on it`);
    assert.deepEqual(names(await h.policy(2)), ['auto-page-covered'], `${leave}: tab 2 keeps the automatic pause`);
    assert.equal((await h.policy(1)).mode, 'active', `${leave}: tab 1's new page, committed at until, is past it`);

    if (leave === 'commits on the site') {
      await h.commit('T2-next', 'https://shop.example/t2', 2);
      assert.deepEqual(h.autoPauses(), {}, `${leave}: that commit ends it`);
      continue;
    }
    if (leave === 'closes') await h.chrome._.emit('tabs.onRemoved', 2, { windowId: 1, isWindowClosing: false });
    else await h.commit('T2-next', 'https://www.other.example/', 2);
    await flush();
    assert.equal(h.autoPauses()[SITE].banners.until, until, `${leave}: it stays until a commit on the site`);
    await h.commit('D', 'https://shop.example/d');
    assert.deepEqual(h.autoPauses(), {}, `${leave}: the next commit on the site ends it`);
  }
});

test('a late commit for the page the tab already shows does not end the pause that page relies on', async () => {
  const h = setup();
  h.samples.push(COVERED(3), COVERED(3));
  await h.bannerDone();
  await h.clock.advance(4500);
  const { until } = h.autoPauses()[SITE].banners;
  await h.clock.advance(until + 1000 - h.clock.now());
  await h.commit('A', TOP_URL); // document A again: the tab still shows the page committed before until
  assert.equal(h.autoPauses()[SITE].banners.until, until);
  assert.deepEqual(names(await h.policy()), ['auto-page-covered']);
  await h.commit('C', NEXT_URL);
  assert.deepEqual(h.autoPauses(), {}, 'a new page on the site ends it');
});

test('in incognito the same rules hold in session storage, and only incognito tabs keep the record', async () => {
  const h = setup({ incognito: true });
  // Tab 2 shows the site in a regular window, tab 3 in incognito; both committed before until.
  h.chrome._.addTab({ id: 2, windowId: 2, active: true, incognito: false, url: TOP_URL });
  h.chrome._.addTab({ id: 3, windowId: 1, active: false, incognito: true, url: TOP_URL });
  await h.commit('T2', TOP_URL, 2);
  await h.commit('T3', TOP_URL, 3);
  h.samples.push(COVERED(3), COVERED(3));
  await h.bannerDone();
  await h.clock.advance(4500);
  const session = () => plain(h.chrome._.storage.session.incognitoAutoPauses);
  const { until } = session()[SITE].banners;
  assert.equal(h.chrome._.storage.local.autoPauses, undefined, 'nothing on disk');
  await h.clock.advance(until + 1000 - h.clock.now());
  assert.deepEqual(names(await h.policy()), ['auto-page-covered'], 'tab 1, open past until, keeps it');
  assert.equal((await h.policy(2)).mode, 'active', 'a regular tab does not see an incognito pause');

  await h.commit('C', NEXT_URL);
  assert.equal(session()[SITE].banners.until, until, 'incognito tab 3 still relies on it');
  assert.deepEqual(names(await h.policy(3)), ['auto-page-covered']);
  assert.equal((await h.policy()).mode, 'active', "tab 1's new page is past until");

  await h.chrome._.emit('tabs.onRemoved', 3, { windowId: 1, isWindowClosing: false });
  await flush();
  await h.commit('D', 'https://shop.example/d');
  assert.deepEqual(session(), {}, 'regular tab 2, on the site since before until, does not keep it');
  assert.equal(h.chrome._.storage.local.autoPauses, undefined);
});

test('Turn back on ends the record at once, and the ! mark stays until the next page', async () => {
  const h = setup();
  h.samples.push(COVERED(3), COVERED(3));
  await h.bannerDone();
  await h.clock.advance(4500);
  assert.equal((await h.record()).mark, '!');
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason: 'auto-page-covered' }), { ok: true });
  assert.deepEqual(h.autoPauses(), {});
  assert.equal((await h.record()).mark, '!', 'the mark stays on the page that tripped the check');
  assert.equal(h.badges().at(-1), '!');
  await h.commit('C', NEXT_URL);
  assert.equal((await h.record()).mark, null, 'the next page clears it');
  assert.equal(h.badges().at(-1), '');
});

// Tab 1's page answers each sample as page(ms) gives it, ms after the banner's done; every
// sample asked is kept as {at: ms, ...the answer, measureText}. Resolves with them, as they
// come, and the done's time.
async function checkedPage(h, page) {
  const asks = [];
  let doneAt = null;
  h.answers.GET_PAGE_STATE = (_id, msg) => {
    if (msg.op === 'snapshot') return { ok: true };
    const at = h.clock.now() - doneAt;
    const answer = page(at);
    asks.push({ at, readyState: answer.readyState, measureText: msg.measureText });
    return answer;
  };
  await h.bannerDone();
  doneAt = h.clock.now();
  return { asks, doneAt };
}

// The times sample A is asked while the page loads, ms after the banner's done: every 500 ms
// from 1.5 s for 10 s, then every 2 s, up to 60 s after the first.
const LOAD_ASKS = [
  ...Array.from({ length: 21 }, (_, i) => 1500 + 500 * i),
  ...Array.from({ length: 25 }, (_, i) => 13500 + 2000 * i),
];

test('a page that completes 20 s after the action is checked, with both samples after complete', async () => {
  const h = setup();
  const { asks, doneAt } = await checkedPage(h, (ms) => ({ ...COVERED(3), readyState: ms >= 20000 ? 'complete' : 'interactive' }));
  await h.clock.advance(30000);
  // Asked while it loads, then sample A as it has completed (21.5 s), and sample B 3 s later.
  assert.deepEqual(asks.map((a) => a.at), [...LOAD_ASKS.filter((ms) => ms < 20000), 21500, 24500]);
  assert.deepEqual(asks.filter((a) => a.readyState === 'complete').map((a) => a.at), [21500, 24500], 'both samples after complete');
  const since = doneAt + 24500;
  assert.deepEqual(h.autoPauses(), { [SITE]: { banners: { reason: 'auto-page-covered', since, until: since + WEEK } } });
  assert.equal((await h.record()).mark, '!');
});

test('no sample is taken before complete; a page still loading after 60 s is not checked', async () => {
  // Covered while it loads, clear once complete: the samples are the complete ones, so nothing happens.
  const clear = setup();
  const { asks } = await checkedPage(clear, (ms) => (ms >= 2500 ? CLEAR : { ...COVERED(3), readyState: 'loading' }));
  await clear.clock.advance(30000);
  assert.deepEqual(asks.map((a) => [a.at, a.readyState]), [[1500, 'loading'], [2000, 'loading'], [2500, 'complete'], [5500, 'complete']]);
  await assertNothingDone(clear, 'covered only while loading');

  // A page that completes once, and is loading again 3 s later: no sample B.
  const again = setup();
  await checkedPage(again, (ms) => (ms < 3000 ? COVERED(3) : { ...COVERED(3), readyState: 'loading' }));
  await again.clock.advance(30000);
  assert.equal(again.sent('GET_PAGE_STATE', 'sample').length, 2);
  await assertNothingDone(again, 'loading at sample B');

  // A page that never completes: asked at each time of LOAD_ASKS, the last at 61.5 s, and no more.
  const slow = setup();
  const { asks: slowAsks } = await checkedPage(slow, () => ({ ...COVERED(3), readyState: 'interactive' }));
  await slow.clock.advance(61500);
  assert.deepEqual(slowAsks.map((a) => a.at), LOAD_ASKS);
  await slow.clock.advance(120000);
  assert.equal(slowAsks.length, LOAD_ASKS.length, 'nothing after 60 s');
  await assertNothingDone(slow, 'never complete');
});

test("R56(1): a done from another document during the gate's removal starts its own check, and its style goes", async () => {
  const h = setup();
  await h.bannerDone(); // A's banner, at 0 s: its check starts
  // The engine finds a banner in sub-frame B too, and Cookie Jar sends optOut there.
  await h.message({ type: 'init', url: FRAME_URL }, h.B);
  await h.message({ type: 'popupFound', cmp: 'cwarn', url: FRAME_URL }, h.B);
  assert.deepEqual(h.sent('optOut').map((s) => s.options), [{ documentId: 'A' }, { documentId: 'B' }]);
  // Then another tab's trip turns the site's banners off.
  const since = h.clock.now();
  await h.chrome.storage.local.set({ autoPauses: { [SITE]: { banners: { reason: 'auto-page-covered', since, until: since + WEEK } } } });
  // B's engine reports done while A's check, at its gate, takes the style off: the removal
  // runs in the page for a moment, and B's report is handled meanwhile.
  let late = null;
  h.chrome._.onExecuteScript(() => {
    if (late) return undefined;
    late = h.chrome._.emit('runtime.onMessage', { type: 'autoconsentDone', cmp: 'cwarn', isCosmetic: true, url: FRAME_URL }, h.B);
    return new Promise((resolve) => { setImmediate(() => resolve(undefined)); });
  });
  await h.clock.advance(1500); // A's check reaches its gate
  assert.ok(late, "B reported during the gate's removal");
  await flush();
  await flush();
  // The gate takes the style off A; B's report, under the pause, has R57 take it off B.
  assert.deepEqual(h.styleRemovals(), [
    { target: { tabId: 1, documentIds: ['A'] }, args: STYLE }, { target: { tabId: 1, documentIds: ['B'] }, args: R57 },
  ]);
  // B did not join A's ended check: its own reaches its gate 1.5 s after its done.
  await h.clock.advance(1500);
  assert.deepEqual(h.styleRemovals().slice(2), [{ target: { tabId: 1, documentIds: ['B', 'A'] }, args: STYLE }]);
  await h.clock.advance(20000);
  assert.equal(h.styleRemovals().length, 3);
  assert.deepEqual(h.sent('GET_PAGE_STATE', 'sample'), [], 'neither check sampled');
  assert.equal((await h.record()).mark, null, 'no mark: the policy explains');
});

test('innerText is read at most once per check, and only when 4 of 5 points hit html or body', async () => {
  // While the page loads, each ask may be sample A: each asks for the text, which the page
  // reads only once it is complete (content.js). Sample B never asks.
  const h = setup();
  const blankA = { rootHits: 5, beforeChars: 1500, afterChars: 30 };
  const { asks } = await checkedPage(h, (ms) => (ms < 2500
    ? { ...CLEAR, readyState: 'interactive', blank: { rootHits: 5 } }
    : { ...CLEAR, blank: ms < 4000 ? blankA : { rootHits: 4 } }));
  await h.clock.advance(5500);
  // Sample A is the ask at 2.5 s, once complete; sample B, 3 s later, does not ask.
  assert.deepEqual(asks.map((a) => [a.at, a.measureText]), [[1500, true], [2000, true], [2500, true], [5500, undefined]]);
  // Sample A's text against the snapshot's, and the lower of the two samples' root hits: blank.
  const since = h.clock.now();
  assert.deepEqual(h.autoPauses(), { [SITE]: { banners: { reason: 'auto-page-covered', since, until: since + WEEK } } });
  assert.equal((await h.record()).mark, '!');

  // Not blank: B's root hits are 3 of 5; A kept a tenth of its text; A did not measure (3
  // of its points hit html or body); a measure that is missing or null.
  for (const [a, b] of [
    [blankA, { rootHits: 3 }],
    [{ ...blankA, afterChars: 150 }, { rootHits: 5 }],
    [{ rootHits: 3 }, { rootHits: 5 }],
    [{ rootHits: 5, beforeChars: 1500, afterChars: null }, { rootHits: 5 }],
    [{ rootHits: 5, afterChars: 0 }, { rootHits: 5 }],
    [blankA, {}],
  ]) {
    const c = setup();
    c.samples.push({ ...CLEAR, blank: a }, { ...CLEAR, blank: b });
    await c.bannerDone();
    await c.clock.advance(4500);
    assert.equal(c.sent('GET_PAGE_STATE', 'sample').length, 2);
    await assertNothingDone(c, JSON.stringify([a, b]));
  }
  // Nor is a page whose samples carry no blank part (a content.js that could not answer).
  const none = setup();
  none.samples.push(CLEAR, CLEAR);
  await none.bannerDone();
  await none.clock.advance(4500);
  await assertNothingDone(none, 'no blank part');
});

test('blank after a hide-only action: the style leaves and R4 trips, as auto-page-covered; after an answered banner, the same samples do nothing', async () => {
  const BLANK_A = { ...CLEAR, blank: { rootHits: 5, beforeChars: 1500, afterChars: 30 } };
  const BLANK_B = { ...CLEAR, blank: { rootHits: 5 } };
  const hidden = setup();
  hidden.samples.push(BLANK_A, BLANK_B);
  await hidden.bannerDone(hidden.A, true);
  const since = hidden.clock.now() + 4500;
  await hidden.clock.advance(4500);
  assert.deepEqual(hidden.styleRemovals(), [{ target: { tabId: 1, documentIds: ['A'] }, args: STYLE }]);
  assert.deepEqual(hidden.autoPauses(), { [SITE]: { banners: { reason: 'auto-page-covered', since, until: since + WEEK } } });
  assert.equal((await hidden.record()).mark, '!');

  // The engine answered the banner (it clicked), in the top document or in its frame: its
  // style did not blank the page, and taking it off would not give the page back.
  for (const from of ['A', 'B']) {
    const clicked = setup();
    clicked.samples.push(BLANK_A, BLANK_B);
    await clicked.bannerDone(clicked[from], false);
    await clicked.clock.advance(4500);
    assert.equal(clicked.sent('GET_PAGE_STATE', 'sample').length, 2, from);
    await assertNothingDone(clicked, `answered in ${from}`);
  }
});

test('a new top document, or a sample that fails, ends the check with nothing done', async () => {
  // The tab moves on between the samples.
  const moved = setup();
  moved.samples.push(COVERED(3), COVERED(3));
  await moved.bannerDone();
  await moved.clock.advance(1500);
  await moved.commit('NEXT', NEXT_URL);
  await moved.clock.advance(10000);
  assert.equal(moved.sent('GET_PAGE_STATE', 'sample').length, 1, 'the next page is not sampled');
  await assertNothingDone(moved, 'moved on');

  // The tab moves on while sample B is asked: nothing is done for the page it left.
  const late = setup();
  let asked = 0;
  late.answers.GET_PAGE_STATE = async (_id, msg) => {
    if (msg.op === 'snapshot') return { ok: true };
    if (++asked === 2) await late.commit('NEXT', NEXT_URL);
    return COVERED(3);
  };
  await late.bannerDone();
  await late.clock.advance(4500);
  assert.equal(asked, 2);
  await assertNothingDone(late, 'moved on during sample B');

  // Sample A or sample B cannot reach the page: no retry, nothing done.
  for (const failing of [1, 2]) {
    const gone = setup();
    let n = 0;
    gone.answers.GET_PAGE_STATE = (_id, msg) => {
      if (msg.op === 'snapshot') return { ok: true };
      if (++n === failing) GONE();
      return COVERED(3);
    };
    await gone.bannerDone();
    await gone.clock.advance(20000);
    assert.equal(gone.sent('GET_PAGE_STATE', 'sample').length, failing, `sample ${failing} failed`);
    await assertNothingDone(gone, `sample ${failing} failed`);
  }
});

test("a sub-frame's banner: the top document is checked, and the style leaves both documents, once each", async () => {
  const h = setup();
  h.samples.push(COVERED(3), COVERED(3));
  await h.bannerDone(h.B, false);
  await h.clock.advance(4500);
  assert.deepEqual(h.sent('GET_PAGE_STATE', 'sample').map((s) => s.options), [{ documentId: 'A' }, { documentId: 'A' }]);
  assert.deepEqual(h.styleRemovals(), [{ target: { tabId: 1, documentIds: ['B', 'A'] }, args: [['autoconsent-css-rules']] }]);
  assert.equal(h.autoPauses()[SITE].banners.reason, 'auto-page-covered');
});

test('one check per page: a second autoconsentDone joins the one under way', async () => {
  const h = setup();
  h.samples.push(LOCKED, LOCKED);
  await h.bannerDone(h.B, false); // the sub-frame's engine clicked
  await h.clock.advance(1000);
  await h.actOn(h.A, true); // the top frame's engine hid its banner
  await h.clock.advance(3500);
  assert.equal(h.sent('GET_PAGE_STATE', 'sample').length, 2, 'one check: two samples');
  await h.clock.advance(10000);
  assert.equal(h.sent('GET_PAGE_STATE', 'sample').length, 2);
  // The top frame's cosmetic action counts for the lock, and the style leaves both.
  assert.deepEqual(h.styleRemovals(), [{ target: { tabId: 1, documentIds: ['B', 'A'] }, args: [['autoconsent-css-rules']] }]);
  assert.equal(h.autoPauses()[SITE].banners.reason, 'auto-page-locked');
});

test('frames that come and go while a check runs leave the docs it needs', async () => {
  const h = setup();
  h.samples.push(LOCKED, LOCKED);
  await h.bannerDone(h.B, true); // the sub-frame's engine hid its banner
  // Meanwhile 60 consent frames start in the page, and their engines find nothing.
  for (let i = 0; i < 60; i++) {
    const frame = { tab: h.A.tab, frameId: 100 + i, documentId: `F${i}`, url: `https://cmp.example/index.html?message_id=${100 + i}` };
    await h.message({ type: 'init', url: frame.url }, frame);
    await h.message({ type: 'report', state: { lifecycle: 'nothingDetected' } }, frame);
  }
  const docs = Object.keys((await h.record()).docs);
  assert.equal(docs.length, 32, 'the record stays bounded');
  assert.deepEqual(docs.slice(0, 2), ['A', 'B'], 'the top doc, and the doc the check reads');
  await h.clock.advance(4500);
  // B's cosmetic action counts for the lock.
  assert.deepEqual(h.styleRemovals(), [{ target: { tabId: 1, documentIds: ['B', 'A'] }, args: [['autoconsent-css-rules']] }]);
  assert.equal(h.autoPauses()[SITE].banners.reason, 'auto-page-locked');
});

test('a late autoconsentDone from a page the tab has left starts no check', async () => {
  const h = setup();
  await h.commit('A', TOP_URL);
  await h.message({ type: 'init', url: TOP_URL }, h.A);
  await h.message({ type: 'popupFound', cmp: 'cwarn', url: TOP_URL }, h.A);
  await h.commit('NEXT', NEXT_URL);
  await h.message({ type: 'autoconsentDone', cmp: 'cwarn', isCosmetic: true, url: TOP_URL }, h.A);
  h.samples.push(COVERED(3), COVERED(3));
  await h.clock.advance(20000);
  assert.deepEqual(h.sent('GET_PAGE_STATE', 'sample'), []);
  await assertNothingDone(h);
});
