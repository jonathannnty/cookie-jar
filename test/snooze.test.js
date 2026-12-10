// Snooze (story A6): from the popup, Cookie Jar stands down in every tab of this
// profile for 1 hour, 3 hours or until tomorrow, and holds every cookie meanwhile. It
// is one global record, local `snoozeUntil`, set from any window, incognito included
// (spec 5.3). It is read through CookieJarSnooze.activeUntil, so a junk or skewed value
// never snoozes for good (PC7), and nothing is written when it ends. Driven through
// background.js's listeners against the chrome stub and the fake clock.
// "Until tomorrow" ends at a local 06:00: the zone is set before any Date is used.
process.env.TZ = 'America/New_York';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBackground, loadScripts } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';

// Cookie Jar's popup page, as a message's sender: only the extension's own pages are answered (CJMessages.handle).
const POPUP = { url: 'chrome-extension://cookiejar-test/popup/popup.html' };

const HOUR = 3600000;
const ENGINE_STYLE_IDS = ['autoconsent-css-rules', 'autoconsent-prehide'];
const SHOP = 'https://www.shop.com/cart';

// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => (value === undefined ? undefined : structuredClone(value));
// Lets every queued promise chain finish; the fake clock's timers wait for advance().
const flush = () => new Promise((resolve) => setImmediate(resolve));
// The epoch ms of a local wall-clock time, in America/New_York.
const at = (year, month, day, hour, minute = 0) => new Date(year, month - 1, day, hour, minute).getTime();

const S = loadScripts(['utils/snooze.js'], {}, ['CookieJarSnooze']).CookieJarSnooze;

// A frame as webNavigation.getAllFrames lists it.
const frame = (frameId, parentFrameId, documentId, url) => ({
  frameId, parentFrameId, documentId, url, documentLifecycle: 'active', frameType: parentFrameId === -1 ? 'outermost_frame' : 'sub_frame',
});
// A cookie as chrome.cookies reports it.
const cookie = (name, domain, extra = {}) => ({
  name, value: '1', domain, path: '/', secure: false, httpOnly: false, hostOnly: !domain.startsWith('.'),
  session: false, expirationDate: 1_800_000_000, sameSite: 'lax', storeId: '0', ...extra,
});
const sameCookie = (a, b) => a.name === b.name && a.domain === b.domain && a.path === b.path && a.storeId === b.storeId;

// tabs: [{id, url, incognito, frames}]; sync and session: what storage holds, in a
// session the worker has run in already (its start re-injects nothing). The clock reads
// Saturday 5 December 2026, 14:32 local. Nobody has typed in any page.
function setup({ tabs = [{ id: 1, url: SHOP }], sync = {}, session = {} } = {}) {
  const clock = createClock(at(2026, 12, 5, 14, 32));
  const chrome = createChrome({ clock });
  Object.assign(chrome._.storage.sync, plain(sync));
  Object.assign(chrome._.storage.session, { meta: { startedAt: 0, incognitoReset: false } }, plain(session));
  for (const t of tabs) {
    chrome._.addTab({ id: t.id, windowId: t.incognito ? 2 : 1, active: true, incognito: Boolean(t.incognito), url: t.url });
    if (t.frames) chrome._.setFrames(t.id, t.frames);
  }
  const sent = [];
  chrome._.onTabMessage((tabId, msg, options) => {
    sent.push(plain({ tabId, msg, options }));
    return msg.type === 'GET_INPUT_STATE' ? { inputSeen: false } : undefined;
  });
  const bg = loadBackground({ chrome, clock });
  bg.get('CJState').now = clock.now;
  const calls = (api) => chrome._.calls.filter((c) => c.api === api).map((c) => c.args);
  return {
    clock,
    chrome,
    bg,
    ready: () => bg.get('CJState').ready,
    get CJPauses() { return bg.get('CJPauses'); },
    get CJPolicy() { return bg.get('CJPolicy'); },
    // A message through background.js's listener, from the popup or with an engine
    // message's sender; resolves with its reply (an engine message gets none).
    async message(msg, sender = POPUP) {
      const reply = await chrome._.emit('runtime.onMessage', msg, sender);
      await flush();
      return plain(reply);
    },
    // The tab messages sent so far with this type.
    sent: (type) => sent.filter((s) => s.msg.type === type),
    // webNavigation.onCommitted for a top-level document of tab 1.
    async commit(documentId, url) {
      await chrome._.emit('webNavigation.onCommitted', {
        tabId: 1, frameId: 0, parentFrameId: -1, documentId, url, documentLifecycle: 'active',
        frameType: 'outermost_frame', transitionType: 'link', transitionQualifiers: [],
      });
      await flush();
    },
    record: async (tabId = 1) => plain(await bg.get('CJTabs').getTab(tabId)),
    // A page sets a cookie: the store holds it, in place of the one it replaces, then
    // cookies.onChanged reports it.
    async set(c) {
      const i = chrome._.cookies.findIndex((x) => sameCookie(x, c));
      if (i >= 0) chrome._.cookies.splice(i, 1);
      chrome._.cookies.push(plain(c));
      await chrome._.emit('cookies.onChanged', { removed: false, cookie: plain(c), cause: 'explicit' });
      await flush();
    },
    removals: () => calls('cookies.remove').map(([details]) => plain(details)),
    scriptRuns: () => calls('scripting.executeScript').map(([injection]) => injection),
    // Writes and removals of local `snoozeUntil`, so far.
    snoozeWrites: () => chrome._.calls.filter((c) => (c.api === 'storage.local.set' && 'snoozeUntil' in c.args[0])
      || (c.api === 'storage.local.remove' && [].concat(c.args[0]).includes('snoozeUntil'))).length,
  };
}

// msg from the popup: its reply, with local `snoozeUntil` as it stood when the reply came;
// or 'no reply' if none has come within 1 s.
function replyWithin(h, msg) {
  const replied = h.chrome._.emit('runtime.onMessage', msg, POPUP)
    .then((reply) => ({ reply: plain(reply), stored: h.chrome._.storage.local.snoozeUntil }));
  const none = new Promise((resolve) => { setTimeout(resolve, 1000, 'no reply').unref(); });
  return Promise.race([replied, none]);
}

test('untilFor: 1 h and 3 h ahead; tomorrow is the next local 06:00 at least 1 h away', () => {
  const now = at(2026, 12, 5, 14, 32);
  assert.equal(S.untilFor('1h', now), now + HOUR);
  assert.equal(S.untilFor('3h', now), now + 3 * HOUR);
  // 2026-12-05 00:30 -> 2026-12-05 06:00; 05:30 -> 2026-12-06 06:00; 23:00 -> 2026-12-06 06:00
  assert.equal(S.untilFor('tomorrow', at(2026, 12, 5, 0, 30)), at(2026, 12, 5, 6));
  assert.equal(S.untilFor('tomorrow', at(2026, 12, 5, 5, 30)), at(2026, 12, 6, 6));
  assert.equal(S.untilFor('tomorrow', at(2026, 12, 5, 23)), at(2026, 12, 6, 6));
  assert.equal(S.untilFor('tomorrow', at(2026, 12, 5, 5)), at(2026, 12, 5, 6), 'exactly 1 h away is far enough');
  assert.equal(S.untilFor('tomorrow', at(2026, 12, 31, 23)), at(2027, 1, 1, 6), 'into the new year');
  assert.equal(S.untilFor('forever', now), null, 'no other length');
});

test('until tomorrow across a DST change ends at 06:00 local', () => {
  // 2026-03-07 23:00 EST -> 2026-03-08 06:00 EDT, 6 hours later
  const spring = at(2026, 3, 7, 23);
  assert.equal(S.untilFor('tomorrow', spring), at(2026, 3, 8, 6));
  assert.equal(S.untilFor('tomorrow', spring) - spring, 6 * HOUR);
  // 2026-10-31 23:00 EDT -> 2026-11-01 06:00 EST, 8 hours later
  const autumn = at(2026, 10, 31, 23);
  assert.equal(S.untilFor('tomorrow', autumn), at(2026, 11, 1, 6));
  assert.equal(S.untilFor('tomorrow', autumn) - autumn, 8 * HOUR);
});

test('activeUntil ignores junk: null, "x", NaN, the past, and more than 30 h ahead', () => {
  const now = at(2026, 12, 5, 14, 32);
  assert.equal(S.MAX_MS, 30 * HOUR);
  for (const junk of [null, undefined, 'x', String(now + HOUR), NaN, Infinity, {}, now - HOUR, now, now + 30 * HOUR + 1]) {
    assert.equal(S.activeUntil(junk, now), null, String(junk));
  }
  assert.equal(S.activeUntil(now + 1, now), now + 1);
  assert.equal(S.activeUntil(now + 30 * HOUR, now), now + 30 * HOUR);
});

test('SNOOZE stores local.snoozeUntil and removes engine styles from every frame of every open tab, regular and incognito', async () => {
  const h = setup({ tabs: [
    { id: 1, url: SHOP }, { id: 2, url: 'http://news.example/a', incognito: true }, { id: 3, url: 'chrome://settings/' },
  ] });
  await h.ready();
  // Each removal runs once the record is stored. Chrome scripts no chrome:// page.
  const storedAtRemoval = [];
  h.chrome._.onExecuteScript(({ target }) => {
    storedAtRemoval.push(h.chrome._.storage.local.snoozeUntil);
    if (target.tabId === 3) throw new Error('Cannot access a chrome:// URL');
  });
  const until = h.clock.now() + HOUR;
  assert.deepEqual(await h.message({ type: 'SNOOZE', until }), { ok: true, until });
  assert.equal(h.chrome._.storage.local.snoozeUntil, until);
  assert.equal(h.snoozeWrites(), 1);
  assert.deepEqual(h.scriptRuns().map((injection) => plain(injection.target)),
    [{ tabId: 1, allFrames: true }, { tabId: 2, allFrames: true }, { tabId: 3, allFrames: true }]);
  for (const injection of h.scriptRuns()) {
    assert.equal(typeof injection.func, 'function');
    assert.deepEqual(plain(injection.args), [ENGINE_STYLE_IDS]);
  }
  assert.deepEqual(storedAtRemoval, [until, until, until], 'stored first');

  // A second snooze sets a new end, and takes the styles off again.
  const later = h.clock.now() + 3 * HOUR;
  assert.deepEqual(await h.message({ type: 'SNOOZE', until: later }), { ok: true, until: later });
  assert.equal(h.chrome._.storage.local.snoozeUntil, later);
  assert.equal(h.scriptRuns().length, 6);
});

test('SNOOZE refuses an until in the past or more than 30 h ahead', async () => {
  const h = setup();
  await h.ready();
  const now = h.clock.now();
  for (const until of [now - 1, now, now + 30 * HOUR + 1, 'x', String(now + HOUR), null, undefined]) {
    assert.deepEqual(await h.message({ type: 'SNOOZE', until }), { ok: false }, String(until));
  }
  assert.equal('snoozeUntil' in h.chrome._.storage.local, false, 'nothing stored');
  assert.deepEqual(h.scriptRuns(), [], 'no page touched');

  // 30 h is the longest; a refused snooze leaves the one that runs as it is.
  assert.deepEqual(await h.message({ type: 'SNOOZE', until: now + 30 * HOUR }), { ok: true, until: now + 30 * HOUR });
  assert.deepEqual(await h.message({ type: 'SNOOZE', until: now - 1 }), { ok: false });
  assert.equal(h.chrome._.storage.local.snoozeUntil, now + 30 * HOUR);
});

test('SNOOZE replies once the record is stored, while a tab still loading holds its style removal', async () => {
  const h = setup({ tabs: [{ id: 1, url: SHOP }, { id: 2, url: 'https://loading.example/' }] });
  await h.ready();
  // Chrome runs an executeScript once its tab's document is idle: tab 2's never settles.
  h.chrome._.onExecuteScript(({ target }) => (target.tabId === 2 ? new Promise(() => {}) : undefined));
  // The writer is busy as SNOOZE comes, so its write waits: no reply comes before it lands.
  let release;
  h.bg.get('CJState').writer.run(() => new Promise((resolve) => { release = resolve; }));
  const until = h.clock.now() + HOUR;
  let replied = false;
  const reply = replyWithin(h, { type: 'SNOOZE', until });
  reply.then(() => { replied = true; });
  await flush();
  assert.equal(replied, false, 'no reply while the write waits');
  release();
  assert.deepEqual(await reply, { reply: { ok: true, until }, stored: until });
  await flush();
  assert.deepEqual(h.scriptRuns().map((injection) => injection.target.tabId), [1, 2], 'each tab\'s removal has started');
});

test('a style removal that fails after a snooze is caught and warned of once; the snooze stands', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));
  const h = setup();
  await h.ready();
  // Each tab's refusal is caught inside the removal, so its failure is made here.
  h.CJPauses.removeEngineStylesEverywhere = () => Promise.reject(new Error('the removal failed'));
  const until = h.clock.now() + HOUR;
  assert.deepEqual(await replyWithin(h, { type: 'SNOOZE', until }), { reply: { ok: true, until }, stored: until });
  await flush();
  assert.deepEqual(unhandled, []);
  assert.equal(warn.mock.callCount(), 1);
  assert.match(String(warn.mock.calls[0].arguments[0]), /^Cookie Jar: could not remove the engine styles for a snooze$/);
  assert.equal((await h.CJPolicy.forTab(1)).mode, 'stand-down', 'snoozed');
});

test('while snoozed every cookie is held; after until, deletion resumes with no write', async () => {
  const h = setup({ tabs: [{ id: 1, url: SHOP }, { id: 2, url: 'https://inco.example/', incognito: true }] });
  await h.ready();
  // Queued just before the snooze, due during it: dropped at its re-check.
  await h.set(cookie('_fbp', '.shop.com'));
  const until = h.clock.now() + HOUR;
  await h.message({ type: 'SNOOZE', until });
  await h.set(cookie('_gcl_au', '.shop.com'));
  await h.set(cookie('_ga', '.other.net'));
  await h.set(cookie('_fbp', '.inco.example', { storeId: '1' }));
  await h.clock.advance(10000);
  assert.deepEqual(h.removals(), [], 'nothing is deleted while snoozed');
  for (const storeId of ['0', '1']) assert.equal((await h.CJPauses.heldState(storeId)).snoozed, true, `store ${storeId}`);

  // At until the snooze is over by itself: nothing is written, and cookies set from then on go.
  await h.clock.advance(until - h.clock.now());
  assert.equal((await h.CJPauses.heldState('0')).snoozed, false);
  await h.set(cookie('_fbp', '.shop.com', { value: '2' }));
  await h.clock.advance(5000);
  assert.deepEqual(h.removals(), [{ url: 'http://shop.com/', name: '_fbp', storeId: '0' }]);
  assert.equal(h.snoozeWrites(), 1, 'only the snooze itself was written');
  assert.equal(h.chrome._.storage.local.snoozeUntil, until, 'the record stays as it was');
});

test('UNSNOOZE ends it at once', async () => {
  const h = setup();
  await h.ready();
  await h.message({ type: 'SNOOZE', until: h.clock.now() + 3 * HOUR });
  assert.equal((await h.CJPolicy.forTab(1)).mode, 'stand-down');
  assert.deepEqual(await h.message({ type: 'UNSNOOZE' }), { ok: true });
  assert.equal('snoozeUntil' in h.chrome._.storage.local, false);
  assert.deepEqual(plain(await h.CJPolicy.forTab(1)).reasons, [], 'active again');
  assert.equal((await h.CJPauses.heldState('0')).snoozed, false);
  await h.set(cookie('_fbp', '.shop.com'));
  await h.clock.advance(5000);
  assert.equal(h.removals().length, 1, 'trackers go again');

  // Sent together, unawaited, they apply in the order they came: one writer.
  const until = h.clock.now() + HOUR;
  const replies = await Promise.all([h.message({ type: 'SNOOZE', until }), h.message({ type: 'UNSNOOZE' })]);
  assert.deepEqual(replies, [{ ok: true, until }, { ok: true }]);
  assert.equal('snoozeUntil' in h.chrome._.storage.local, false);
  assert.deepEqual(await h.message({ type: 'UNSNOOZE' }), { ok: true }, 'with nothing to end');
});

test('a banner found while snoozed is left alone, recorded why snoozed', async () => {
  const A = { tab: { id: 1, incognito: false, url: SHOP }, frameId: 0, documentId: 'A', url: SHOP };
  const h = setup({ tabs: [{ id: 1, url: SHOP, frames: [frame(0, -1, 'A', SHOP)] }] });
  await h.commit('A', SHOP);
  await h.message({ type: 'init', url: SHOP }, A);
  assert.equal(h.sent('initResp')[0].msg.config.enabled, true, 'the engine started before the snooze');
  // The person pauses the site and snoozes; the note names the snooze.
  await h.message({ type: 'PAUSE_SITE', tabId: 1 });
  await h.message({ type: 'SNOOZE', until: h.clock.now() + HOUR });

  await h.message({ type: 'popupFound', cmp: 'truyo', url: SHOP }, A);
  assert.deepEqual(h.sent('optOut'), []);
  assert.deepEqual(h.sent('GET_INPUT_STATE'), [], 'left alone before any frame is asked');
  const doc = (await h.record()).docs.A;
  assert.deepEqual([doc.engine.state, doc.engine.cmp, doc.leftAlone], ['left-alone', 'truyo', 'snoozed']);

  // The engine's eval requests get false, and nothing runs in the page.
  const runs = h.scriptRuns().length;
  await h.message({ type: 'eval', id: 'E1', code: '', snippetId: 'EVAL_0' }, A);
  assert.deepEqual(h.sent('evalResp').map((s) => s.msg), [{ id: 'E1', type: 'evalResp', result: false }]);
  assert.equal(h.scriptRuns().length, runs);
});

test('GET_SITE_STATUS while snoozed: snoozed first, with its until and resume-now; the note names the snooze', async () => {
  // A document of a tab record, as CJTabs keeps it, whose banner was left alone.
  const doc = (frameId, url, site, leftAlone) => ({
    frameId, top: frameId === 0, prerender: false, url, site, contentReady: true,
    engine: { state: 'left-alone', cmp: 'truyo', isCosmetic: false, at: 0 }, leftAlone,
  });
  // The top document's banner was left alone for the snooze; frames' banners for other reasons.
  const record = {
    incognito: false, topDocumentId: 'D', topUrl: SHOP, topSite: 'shop.com', topCommittedAt: null, frameSites: [],
    unknown: false, needsReload: false, mark: null, inflight: null, seenTopDocs: ['D'],
    docs: {
      D: doc(0, SHOP, 'shop.com', 'snoozed'),
      E: doc(4, 'https://cmp.net/a', 'cmp.net', 'holding'),
      F: doc(5, 'https://cmp.net/b', 'cmp.net', 'typing'),
    },
  };
  const h = setup({ sync: { pausedSites: ['shop.com'] }, session: { tabs: { 1: record } } });
  await h.ready();
  const until = h.clock.now() + 3 * HOUR;
  await h.message({ type: 'SNOOZE', until });
  const status = await h.message({ type: 'GET_SITE_STATUS', tabId: 1 });
  assert.equal(status.mode, 'stand-down');
  assert.deepEqual(status.reasons, [{ reason: 'snoozed', until }, { reason: 'paused-by-you', until: null }]);
  assert.deepEqual(status.actions, [{ reason: 'snoozed', action: 'resume-now' }, { reason: 'paused-by-you', action: 'resume' }]);
  assert.deepEqual(status.notes, [
    { kind: 'left-alone', why: 'typing' }, { kind: 'left-alone', why: 'snoozed' }, { kind: 'left-alone', why: 'holding' },
  ]);
});

test('one global snooze: from any window it stands incognito tabs down too, and outlives the incognito session', async () => {
  const h = setup({
    tabs: [{ id: 1, url: SHOP }, { id: 2, url: 'https://inco.example/', incognito: true }],
    session: { incognitoPauses: ['inco.example'] },
  });
  h.chrome._.addWindow({ id: 1, incognito: false });
  await h.ready();
  const until = h.clock.now() + HOUR;
  await h.message({ type: 'SNOOZE', until });
  assert.deepEqual(plain(await h.CJPolicy.forTab(1)).reasons, [{ reason: 'snoozed', until }], 'regular tab');
  assert.deepEqual(plain(await h.CJPolicy.forTab(2)).reasons.map((r) => r.reason), ['snoozed', 'paused-by-you'], 'incognito tab');
  assert.deepEqual(Object.keys(h.chrome._.storage.session).filter((key) => /snooze/i.test(key)), [], 'no session copy');

  // The last incognito window has closed (only window 1 is left): that session's pauses
  // go, and the snooze stays.
  await h.chrome._.emit('windows.onRemoved', 2);
  await flush();
  assert.equal('incognitoPauses' in h.chrome._.storage.session, false, 'the incognito session has ended');
  assert.equal(h.chrome._.storage.local.snoozeUntil, until);
});
