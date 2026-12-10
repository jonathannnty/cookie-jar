// Breakage in the worker (CJBreakage; spec 5.8, stories B10, E4, E6, F2, F5, F6, G6). Chrome's
// events and Cookie Jar's own actions reach the rules (CookieJarBreakage) tab by tab; a trip
// pauses the site automatically, in the trip's kind (PC12), and takes the engine's styles off
// the site's pages. Turn back on, Resume, Reset, the expiry, the start-up sweep and the bounds.
// Driven through background.js's listeners against the chrome stub and the fake clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBackground } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';

// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => (value === undefined ? undefined : structuredClone(value));
// Lets every queued promise chain finish; the fake clock's timers wait for advance().
const flush = () => new Promise((resolve) => setImmediate(resolve));

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
// The fake clock's start (createClock).
const T0 = 1_700_000_000_000;
// A cookie's expiry (s), far beyond the fake clock.
const FAR = 1_800_000_000;
const REDIRECTS = 'net::ERR_TOO_MANY_REDIRECTS';
const A = 'a.test';
const B = 'b.test';
const START = 'https://start.test/';
const A_URL = 'https://www.a.test/account';
const A_NEXT = 'https://a.test/next';
const B_URL = 'https://b.test/login';
// The style ids a stand-down trip takes off the site's pages, and a banners trip's (R4's).
const ALL_STYLES = ['autoconsent-css-rules', 'autoconsent-prehide'];
const BANNER_STYLE = ['autoconsent-css-rules'];
// The top document's answers to GET_PAGE_STATE 'sample' (CJPageCheck).
const CLEAR = { readyState: 'complete', cover: { covered: false, layerKey: null }, locked: false };
const COVERED = (layerKey) => ({ ...CLEAR, cover: { covered: true, layerKey } });

// The popup page, as a message's sender: an extension page (RESET_SITE answers only those).
const POPUP = { url: 'chrome-extension://cookiejar-test/popup/popup.html' };

// A cookie as chrome.cookies reports it.
const cookie = (name, domain, extra = {}) => ({
  name, value: '1', domain, path: '/', secure: false, httpOnly: false, hostOnly: !domain.startsWith('.'),
  session: false, expirationDate: FAR, sameSite: 'lax', storeId: '0', ...extra,
});
const sameCookie = (a, b) => a.name === b.name && a.domain === b.domain && a.path === b.path && a.storeId === b.storeId
  && ((a.partitionKey && a.partitionKey.topLevelSite) || null) === ((b.partitionKey && b.partitionKey.topLevelSite) || null);
// n trackers of the site (tracking names), each named prefix + i.
const trackers = (domain, prefix, n) => Array.from({ length: n }, (_, i) => cookie(`ajs_${prefix}${i}`, domain));

// A site's record as CookieJarBreakage keeps it in local.breakage.
const record = (at, { standDown = {}, banners = {}, names } = {}) => ({
  at,
  standDown: { lastEnd: null, ...standDown, cool: { R1: null, R2: null, ...(standDown.cool || {}) } },
  banners: { lastEnd: null, ...banners, cool: { R3: null, R4: null, ...(banners.cool || {}) } },
  ...(names ? { names } : {}),
});

// A tab record as CJTabs keeps it (session.tabs), on topSite since topCommittedAt.
const tabRecord = (topSite, topCommittedAt, incognito = false) => ({
  incognito, topDocumentId: 'D', topUrl: `https://${topSite}/`, topSite, topCommittedAt, frameSites: [], unknown: false,
  needsReload: false, mark: null, inflight: null, seenTopDocs: ['D'], docs: {},
});

// tabs: [{id, url, incognito}] open in a session the worker has run in already (its start
// re-injects nothing); sync, local, session and cookies: what the browser holds when the worker
// starts. share: a setup whose browser this worker starts in, as after a restart: its storage,
// tabs, windows, frames and cookies, at its time. The worker's memory starts again, and the
// stopped worker's timers never fire (its clock no longer moves).
function setup({ tabs = [{ id: 1, url: START }], sync = {}, local = {}, session = {}, cookies = [], share = null } = {}) {
  const clock = share ? createClock(share.clock.now()) : createClock();
  const chrome = createChrome({ clock });
  if (share) {
    for (const key of ['storage', 'tabs', 'windows', 'frames', 'cookies']) chrome._[key] = share.chrome._[key];
  } else {
    Object.assign(chrome._.storage.sync, plain(sync));
    Object.assign(chrome._.storage.local, plain(local));
    Object.assign(chrome._.storage.session, { meta: { startedAt: 0, incognitoReset: false } }, plain(session));
    chrome._.addWindow({ id: 1, incognito: false, type: 'normal' });
    if (tabs.some((t) => t.incognito)) chrome._.addWindow({ id: 2, incognito: true, type: 'normal' });
    for (const t of tabs) {
      chrome._.addTab({ id: t.id, windowId: t.incognito ? 2 : 1, active: false, incognito: Boolean(t.incognito), url: t.url });
    }
    chrome._.setCookies(cookies);
  }
  // The answers the pages give to GET_PAGE_STATE 'sample', in order; CLEAR once they run out.
  const samples = [];
  const sent = [];
  chrome._.onTabMessage((tabId, msg, options) => {
    sent.push(plain({ tabId, msg, options }));
    if (msg.type === 'GET_INPUT_STATE') return { inputSeen: false };
    if (msg.type === 'GET_PAGE_STATE') return msg.op === 'snapshot' ? { ok: true } : (samples.shift() || CLEAR);
    return undefined;
  });
  const bg = loadBackground({ chrome, clock });
  bg.get('CJState').now = clock.now;
  let documents = share ? share.documents() : 0;
  const tops = new Map(share ? share.tops : []);
  const h = {
    clock,
    chrome,
    bg,
    samples,
    tops,
    documents: () => documents,
    get CJBreakage() { return bg.get('CJBreakage'); },
    ready: () => bg.get('CJState').ready,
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
    // A new document commits in the tab's top frame at url, with its transition and qualifiers,
    // and then finishes loading unless complete is false. A prerendering page's commit is its
    // own: the tab goes on showing its page.
    async commit(tabId, url, { transition = 'link', qualifiers = [], lifecycle = 'active', documentId = `D${++documents}`, complete = true } = {}) {
      const prerender = lifecycle === 'prerender';
      if (!prerender) {
        chrome._.addTab({ ...chrome._.tabs.get(tabId), url });
        chrome._.setFrames(tabId, [{ frameId: 0, parentFrameId: -1, documentId, url, documentLifecycle: 'active' }]);
        tops.set(tabId, documentId);
      }
      const frame = {
        tabId, frameId: prerender ? 9 : 0, parentFrameId: -1, documentId, url, documentLifecycle: lifecycle, frameType: 'outermost_frame',
      };
      await h.emit('webNavigation.onCommitted', { ...frame, transitionType: transition, transitionQualifiers: qualifiers, timeStamp: 0 });
      if (complete) await h.emit('webNavigation.onCompleted', { ...frame, timeStamp: 0 });
      return documentId;
    },
    // The person reloads the tab's page with Reload (a commit as reload, with no qualifiers).
    reload: (tabId) => h.commit(tabId, chrome._.tabs.get(tabId).url, { transition: 'reload' }),
    // A top-level navigation of the tab fails with error, by Chrome's timeStamp.
    error: (tabId, url, { error = REDIRECTS, lifecycle = 'active', timeStamp = 0 } = {}) => h.emit('webNavigation.onErrorOccurred', {
      tabId, frameId: lifecycle === 'prerender' ? 9 : 0, parentFrameId: -1, url, error, documentLifecycle: lifecycle,
      frameType: 'outermost_frame', timeStamp,
    }),
    // A navigation of the tab starts at url (webNavigation.onBeforeNavigate): in its top frame,
    // in a sub-frame (frame: 'sub'), or in a page Chrome prerenders (frame: 'prerender').
    start: (tabId, url, { frame = 'top' } = {}) => h.emit('webNavigation.onBeforeNavigate', {
      tabId, url, timeStamp: 0,
      ...(frame === 'sub'
        ? { frameId: 3, parentFrameId: 0, frameType: 'sub_frame', documentLifecycle: 'active' }
        : { frameId: frame === 'prerender' ? 9 : 0, parentFrameId: -1, frameType: 'outermost_frame', documentLifecycle: frame === 'prerender' ? 'prerender' : 'active' }),
    }),
    // The tab's top document, as a message's sender.
    sender(tabId) {
      const tab = plain(chrome._.tabs.get(tabId));
      return { tab, frameId: 0, documentId: tops.get(tabId), url: tab.url, documentLifecycle: 'active' };
    },
    // The engine in the tab's top document finds a banner, and Cookie Jar sends it optOut.
    async optOut(tabId) {
      const s = h.sender(tabId);
      const before = h.sent('optOut').length;
      await h.message({ type: 'init', url: s.url }, s);
      await h.message({ type: 'popupFound', cmp: 'cwarn', url: s.url }, s);
      assert.equal(h.sent('optOut').length, before + 1, 'optOut was sent');
    },
    // The engine in the tab's top document reports the banner of platform cmp done: hidden
    // only (isCosmetic, the default), or answered (isCosmetic: false).
    done(tabId, cmp = 'cwarn', isCosmetic = true) {
      const s = h.sender(tabId);
      return h.message({ type: 'autoconsentDone', cmp, isCosmetic, url: s.url }, s);
    },
    // A new page at url whose banner the engine handles: optOut, then done (hidden only, unless
    // isCosmetic is false). Resolves with its documentId.
    async bannerDone(tabId, url, { isCosmetic = true } = {}) {
      await h.commit(tabId, url);
      await h.optOut(tabId);
      await h.done(tabId, 'cwarn', isCosmetic);
      return tops.get(tabId);
    },
    // A page sets a cookie: the store holds it, in place of the one it replaces, and
    // cookies.onChanged tells the worker.
    async setCookie(c) {
      const i = chrome._.cookies.findIndex((x) => sameCookie(x, c));
      if (i >= 0) chrome._.cookies.splice(i, 1);
      chrome._.cookies.push(plain(c));
      await h.emit('cookies.onChanged', { removed: false, cookie: plain(c), cause: 'explicit' });
    },
    // Each cookie is set; 5 s later the rule's deletions among them are done.
    async deleted(list) {
      for (const c of list) await h.setCookie(c);
      await h.clock.advance(5 * SEC);
    },
    sent: (type) => sent.filter((s) => s.msg.type === type),
    samplesSent: () => sent.filter((s) => s.msg.type === 'GET_PAGE_STATE' && s.msg.op === 'sample').length,
    cookieNames: () => chrome._.cookies.map((c) => `${c.name}@${c.domain}:${c.storeId}`).sort(),
    autoPauses: () => plain(chrome._.storage.local.autoPauses),
    records: () => plain(chrome._.storage.local.breakage),
    windows: () => plain(chrome._.storage.session.breakageTabs),
    record: async (tabId) => plain(await bg.get('CJTabs').getTab(tabId)),
    policy: async (tabId) => plain(await bg.get('CJPolicy').forTab(tabId)),
    reasons: async (tabId) => (await h.policy(tabId)).reasons.map((r) => r.reason),
    // executeScript's calls so far: where they ran, and with which style ids.
    styleRemovals: () => chrome._.calls.filter((c) => c.api === 'scripting.executeScript')
      .map((c) => plain({ target: c.args[0].target, args: c.args[0].args })),
    reloads: () => chrome._.calls.filter((c) => c.api === 'tabs.reload').map((c) => c.args[0]),
    // The toolbar badge texts, and the toolbar titles, set for the tab so far, in order.
    badges: (tabId) => chrome._.calls.filter((c) => c.api === 'action.setBadgeText' && c.args[0].tabId === tabId).map((c) => c.args[0].text),
    titles: (tabId) => chrome._.calls.filter((c) => c.api === 'action.setTitle' && c.args[0].tabId === tabId).map((c) => c.args[0].title),
  };
  return h;
}

test('three page reloads after an optOut pause the site: the policy says auto-reloads', async () => {
  const h = setup();
  await h.commit(1, A_URL);
  await h.optOut(1);
  await h.clock.advance(2 * SEC);
  await h.reload(1);
  await h.clock.advance(2 * SEC);
  await h.reload(1);
  assert.equal(h.autoPauses(), undefined, 'two reloads pause nothing');
  await h.clock.advance(2 * SEC);
  const at = h.clock.now();
  const removals = h.styleRemovals().length;
  await h.reload(1);
  assert.deepEqual(h.autoPauses(), { [A]: { standDown: { reason: 'auto-reloads', since: at, until: at + WEEK } } });
  assert.deepEqual(h.records(), { [A]: record(at) });
  const decision = await h.policy(1);
  assert.deepEqual([decision.mode, decision.reasons], ['stand-down', [{ reason: 'auto-reloads', until: at + WEEK }]]);
  // A stand-down takes every engine style off the site's pages: here the tab's own.
  assert.deepEqual(h.styleRemovals().slice(removals), [{ target: { tabId: 1, documentIds: [h.tops.get(1)] }, args: [ALL_STYLES] }]);
});

test('when only analytics and advertising deletions happened, three reloads pause nothing', async () => {
  const h = setup();
  await h.commit(1, A_URL);
  // _ga's deletion is not asserted: a site's own analytics IDs may be kept for the visit.
  await h.deleted([cookie('_ga', '.a.test'), cookie('_gcl_au', '.a.test')]);
  assert.equal(h.cookieNames().includes('_gcl_au@.a.test:0'), false, '_gcl_au was deleted');
  for (let i = 0; i < 3; i += 1) {
    await h.clock.advance(SEC);
    await h.reload(1);
  }
  assert.equal(h.autoPauses(), undefined);

  // A tracker's deletion is an action on the site (F2): three reloads after it pause it.
  await h.clock.advance(30 * SEC);
  await h.deleted([cookie('_fbp', '.a.test')]);
  for (let i = 0; i < 2; i += 1) {
    await h.clock.advance(SEC);
    await h.reload(1);
  }
  assert.equal(h.autoPauses(), undefined, 'two reloads after it');
  await h.clock.advance(SEC);
  await h.reload(1);
  assert.equal(h.autoPauses()[A].standDown.reason, 'auto-reloads');
});

test('ERR_TOO_MANY_REDIRECTS after a deletion on A pauses A only', async () => {
  const h = setup({ tabs: [{ id: 1, url: START }, { id: 2, url: START }] });
  await h.commit(1, A_URL);
  await h.commit(2, B_URL);
  await h.deleted([cookie('_fbp', '.a.test'), cookie('_fbp', '.b.test')]);
  // Tab 1's next navigation on A ends at the redirect limit.
  const at = h.clock.now();
  await h.error(1, A_URL);
  assert.deepEqual(h.autoPauses(), { [A]: { standDown: { reason: 'auto-redirect-loop', since: at, until: at + WEEK } } });
  assert.deepEqual(await h.reasons(1), ['auto-redirect-loop']);
  assert.deepEqual(await h.reasons(2), [], 'B had a deletion too, and no loop');
  // Nor does any other error pause anything: one on a site with no deletion, one other than
  // the redirect limit, and one more than 2 minutes after the site's deletion.
  await h.error(2, 'https://c.test/');
  await h.error(2, B_URL, { error: 'net::ERR_CONNECTION_RESET' });
  await h.clock.advance(2 * MIN + SEC);
  await h.error(2, B_URL);
  assert.deepEqual(Object.keys(h.autoPauses()), [A]);
});

test('two reloads, a worker restart, then a third reload still trips R1', async () => {
  const h = setup();
  await h.commit(1, A_URL);
  await h.optOut(1);
  await h.clock.advance(2 * SEC);
  await h.reload(1);
  await h.clock.advance(2 * SEC);
  await h.reload(1);
  const window = h.windows()['1'];
  assert.ok(window, "the tab's window is stored");

  const next = setup({ share: h });
  await next.ready();
  assert.deepEqual(next.windows()['1'], window);
  await next.clock.advance(2 * SEC);
  await next.reload(1);
  assert.equal(next.autoPauses()[A].standDown.reason, 'auto-reloads');
});

test("Phase 1's banner record still reads and expires", async () => {
  const since = T0 - DAY;
  const until = since + WEEK;
  const phase1 = { [A]: { kind: 'banner', reason: 'auto-page-covered', since, until } };
  const h = setup({ local: { autoPauses: phase1 } });
  await h.ready();
  assert.deepEqual(h.autoPauses(), phase1, 'the start-up sweep leaves it as it is');
  await h.commit(1, A_URL);
  const decision = await h.policy(1);
  assert.deepEqual([decision.mode, decision.reasons], ['banners-off', [{ reason: 'auto-page-covered', until }]]);
  // A page on the site committed before until keeps it; the first one at until ends it, and the
  // banners kind's last pause ended then.
  await h.clock.advance(until - 1 - h.clock.now());
  await h.commit(1, A_NEXT);
  assert.deepEqual(h.autoPauses(), phase1);
  await h.clock.advance(1);
  await h.commit(1, A_URL);
  assert.deepEqual(h.autoPauses(), {});
  assert.deepEqual(h.records(), { [A]: record(until, { banners: { lastEnd: until } }) });
  assert.equal((await h.policy(1)).mode, 'active');
});

test('F5: Turn back on cools only the rule that fired; a covered page still has the engine styles removed', async () => {
  const h = setup();
  h.samples.push(COVERED(3), COVERED(3));
  await h.bannerDone(1, A_URL);
  await h.clock.advance(4500);
  assert.equal(h.autoPauses()[A].banners.reason, 'auto-page-covered');
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason: 'auto-page-covered' }), { ok: true });
  const on = h.clock.now();
  assert.deepEqual(h.autoPauses(), {});
  assert.deepEqual(h.records()[A], record(on, { banners: { lastEnd: on, cool: { R4: on + WEEK } } }));

  // R4 cools down: the next page on the site left covered loses the engine's style, and
  // nothing else happens.
  h.samples.push(COVERED(3), COVERED(3));
  const doc = await h.bannerDone(1, A_NEXT);
  const removals = h.styleRemovals().length;
  await h.clock.advance(4500);
  assert.equal(h.samplesSent(), 4, 'the second page was checked');
  assert.deepEqual(h.styleRemovals().slice(removals), [{ target: { tabId: 1, documentIds: [doc] }, args: [BANNER_STYLE] }]);
  assert.deepEqual(h.autoPauses(), {}, 'no pause');
  assert.equal((await h.record(1)).mark, null, 'no mark');

  // R3 stays armed: the same platform's banner answered 3 times within 60 s turns banners off,
  // a repeat of the kind within 30 days of its last pause, with no expiry.
  await h.clock.advance(MIN);
  for (let i = 0; i < 2; i += 1) {
    await h.bannerDone(1, `https://a.test/p${i}`, { isCosmetic: false });
    await h.clock.advance(SEC);
  }
  assert.deepEqual(h.autoPauses(), {});
  const at = h.clock.now();
  await h.bannerDone(1, 'https://a.test/p2', { isCosmetic: false });
  assert.deepEqual(h.autoPauses(), { [A]: { banners: { reason: 'auto-banner-loop', since: at, until: null, repeat: true } } });
  assert.deepEqual(await h.reasons(1), ['auto-banner-loop']);
});

test('F6: a pause that expires while a tab is open on the site deletes nothing there until a new top-level commit', async () => {
  const h = setup();
  await h.commit(1, A_URL);
  await h.deleted([cookie('_fbp', '.a.test')]);
  await h.error(1, A_URL);
  const { until } = h.autoPauses()[A].standDown;
  // While it lasts, the site's trackers stay.
  await h.deleted([cookie('_fbp', '.a.test')]);
  assert.deepEqual(h.cookieNames(), ['_fbp@.a.test:0']);
  // It runs out while tab 1 still shows the page it paused: still nothing is deleted there.
  await h.clock.advance(until + HOUR - h.clock.now());
  await h.deleted([cookie('_fbp', '.a.test')]);
  assert.deepEqual(h.cookieNames(), ['_fbp@.a.test:0']);
  assert.deepEqual(await h.reasons(1), ['auto-redirect-loop']);
  assert.equal(h.autoPauses()[A].standDown.until, until, 'still stored');
  // The tab's next page on the site ends it, and the tracker goes.
  await h.commit(1, A_NEXT);
  assert.deepEqual(h.autoPauses(), {});
  assert.equal(h.records()[A].standDown.lastEnd, until);
  await h.deleted([cookie('_fbp', '.a.test')]);
  assert.deepEqual(h.cookieNames(), []);
});

test('F6: a tracker the first page after the expiry sets as it commits goes, though the tab record has not taken the commit yet', async () => {
  const h = setup();
  await h.commit(1, A_URL);
  await h.deleted([cookie('_fbp', '.a.test')]);
  await h.error(1, A_URL);
  const { until } = h.autoPauses()[A].standDown;
  await h.clock.advance(until + HOUR - h.clock.now());
  // The next page commits, and sets the tracker at once: both reach the worker together, so the
  // set is judged before the tab record has taken the commit.
  const tracker = cookie('_fbp', '.a.test');
  h.chrome._.addTab({ ...h.chrome._.tabs.get(1), url: A_NEXT });
  h.chrome._.setFrames(1, [{ frameId: 0, parentFrameId: -1, documentId: 'D-next', url: A_NEXT, documentLifecycle: 'active' }]);
  h.chrome._.cookies.push(plain(tracker));
  await Promise.all([
    h.chrome._.emit('webNavigation.onCommitted', {
      tabId: 1, frameId: 0, parentFrameId: -1, documentId: 'D-next', url: A_NEXT, documentLifecycle: 'active',
      frameType: 'outermost_frame', transitionType: 'link', transitionQualifiers: [], timeStamp: 0,
    }),
    h.chrome._.emit('cookies.onChanged', { removed: false, cookie: plain(tracker), cause: 'explicit' }),
  ]);
  await flush();
  assert.deepEqual(h.autoPauses(), {}, 'the commit ended the pause');
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.cookieNames(), [], 'the tracker went');
});

test('names: one trip leaves no names in local; a second trip within 30 days stores at most 10, and they go when the mark goes', async () => {
  const h = setup();
  await h.commit(1, A_URL);
  await h.deleted(trackers('.a.test', 'a', 12));
  await h.error(1, A_URL);
  const first = h.autoPauses()[A].standDown;
  assert.equal(first.until, first.since + WEEK, 'a first pause lasts 7 days');
  assert.equal('names' in h.records()[A], false, 'one trip leaves no names');
  // It runs out, and ends at the tab's next page on the site.
  await h.clock.advance(first.until - h.clock.now());
  await h.commit(1, A_NEXT);
  assert.deepEqual(h.autoPauses(), {});

  // Within 30 days the site breaks again: a repeat, with no expiry, which keeps 10 of the
  // names Cookie Jar deleted there, the last ones.
  await h.clock.advance(DAY);
  await h.deleted(trackers('.a.test', 'b', 12));
  const at = h.clock.now();
  await h.error(1, A_NEXT);
  assert.deepEqual(h.autoPauses()[A].standDown, { reason: 'auto-redirect-loop', since: at, until: null, repeat: true });
  assert.deepEqual(h.records()[A].names, trackers('.a.test', 'b', 12).slice(2).map((c) => c.name));
  // They go with the mark: Turn back on.
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason: 'auto-redirect-loop' }), { ok: true });
  assert.equal('names' in h.records()[A], false);
});

test('a trip whose window held a sign-in stores no names (PC28)', async () => {
  // Each site's last stand-down pause ended yesterday: its next trip is a repeat, which keeps names.
  const repeat = record(T0 - DAY, { standDown: { lastEnd: T0 - DAY } });
  const h = setup({ tabs: [{ id: 1, url: START }, { id: 2, url: START }], local: { breakage: { [A]: repeat, [B]: repeat } } });
  // A: a tracker is deleted; then a sign-in URL of the site commits (a provider's return), and
  // the person says they are not signing in, which ends its hold; then the site loops.
  await h.commit(1, A_URL);
  await h.deleted([cookie('_fbp', '.a.test')]);
  await h.commit(1, 'https://a.test/cb?code=z&state=y', { complete: false });
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason: 'signin-hold' }), { ok: true });
  await h.error(1, A_URL);
  assert.equal(h.autoPauses()[A].standDown.repeat, true);
  assert.equal('names' in h.records()[A], false, 'a sign-in URL in the window');

  // B: a sign-in holds the site for 15 minutes, and a tracker set meanwhile stays. When the hold
  // ends the site's cookies are judged again and the tracker goes; then the site loops.
  await h.commit(2, 'https://b.test/cb?code=z&state=y');
  await h.deleted([cookie('_fbp', '.b.test')]);
  assert.ok(h.cookieNames().includes('_fbp@.b.test:0'), 'held');
  await h.clock.advance(15 * MIN);
  await h.clock.advance(5 * SEC);
  assert.equal(h.cookieNames().includes('_fbp@.b.test:0'), false, 'deleted once the hold ended');
  await h.error(2, B_URL);
  assert.equal(h.autoPauses()[B].standDown.repeat, true);
  assert.equal('names' in h.records()[B], false, 'a sign-in hold in the window');
});

test('the start-up sweep drops expired automatic pauses of sites no tab relies on, and keeps the others', async () => {
  const until = T0 - HOUR;
  const since = until - WEEK;
  const local = {
    autoPauses: {
      'gone.test': { standDown: { reason: 'auto-reloads', since, until } },
      'relied.test': { banners: { reason: 'auto-banner-loop', since, until } },
      'both.test': {
        standDown: { reason: 'auto-redirect-loop', since, until },
        banners: { reason: 'auto-page-covered', since: T0 - DAY, until: T0 + 6 * DAY },
      },
      'repeat.test': { standDown: { reason: 'auto-reloads', since: T0 - 40 * DAY, until: null, repeat: true } },
      'phase1.test': { kind: 'banner', reason: 'auto-page-covered', since, until },
    },
    breakage: {
      'stale.test': record(T0 - 31 * DAY),
      'repeat.test': record(T0 - 40 * DAY, { names: ['sid'] }),
      'recent.test': record(T0 - DAY),
    },
  };
  const session = {
    // Tab 1 shows relied.test, committed before its pause's until.
    tabs: { 1: tabRecord('relied.test', until - MIN) },
    incognitoAutoPauses: { 'private.test': { standDown: { reason: 'auto-reloads', since, until } } },
  };
  const h = setup({ tabs: [{ id: 1, url: 'https://relied.test/' }], local, session });
  await h.ready();
  assert.deepEqual(h.autoPauses(), {
    'relied.test': local.autoPauses['relied.test'],
    'both.test': { banners: local.autoPauses['both.test'].banners },
    'repeat.test': local.autoPauses['repeat.test'],
  });
  assert.deepEqual(h.records(), {
    'gone.test': record(until, { standDown: { lastEnd: until } }),
    'both.test': record(until, { standDown: { lastEnd: until } }),
    'phase1.test': record(until, { banners: { lastEnd: until } }),
    'repeat.test': local.breakage['repeat.test'],
    'recent.test': local.breakage['recent.test'],
  });
  assert.deepEqual(plain(h.chrome._.storage.session.incognitoAutoPauses), {});
  assert.deepEqual(plain(h.chrome._.storage.session.incognitoBreakage), {
    'private.test': record(until, { standDown: { lastEnd: until } }),
  });
  assert.deepEqual(await h.reasons(1), ['auto-banner-loop'], 'the tab that relies on it keeps it');

  // A start with nothing to sweep writes nothing.
  const quiet = setup({ local: { autoPauses: { [A]: { banners: { reason: 'auto-banner-loop', since: T0, until: T0 + WEEK } } } } });
  await quiet.ready();
  const writes = quiet.chrome._.calls.filter((c) => /^storage\.(local|session)\.set$/.test(c.api)
    && ('autoPauses' in c.args[0] || 'breakage' in c.args[0] || 'incognitoAutoPauses' in c.args[0] || 'incognitoBreakage' in c.args[0]));
  assert.deepEqual(writes, []);
});

test('local.breakage keeps at most 500 sites, the least recently changed dropped first', async () => {
  const breakage = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`site${i}.test`, record(T0 - DAY + i * MIN)]));
  const h = setup({ tabs: [{ id: 1, url: START }, { id: 2, url: START }], local: { breakage } });
  await h.ready();
  assert.equal(Object.keys(h.records()).length, 500, 'the start keeps all 500');
  await h.commit(1, A_URL);
  await h.commit(2, B_URL);
  await h.deleted([cookie('_fbp', '.a.test'), cookie('_fbp', '.b.test')]);
  await h.error(1, A_URL);
  let records = h.records();
  assert.equal(Object.keys(records).length, 500);
  assert.equal(records['site0.test'], undefined, 'the least recently changed went');
  assert.ok(records['site1.test'] && records[A]);
  // Each write keeps the cap: Turn back on rewrites A's record, and a trip on B adds one.
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason: 'auto-redirect-loop' }), { ok: true });
  assert.equal(Object.keys(h.records()).length, 500);
  await h.error(2, B_URL);
  records = h.records();
  assert.equal(Object.keys(records).length, 500);
  assert.equal(records['site1.test'], undefined);
  assert.ok(records['site2.test'] && records[A] && records[B]);
});

test('RESET_SITE deletes every cookie of the top site in its store, partitions included, keeps the pause, and reloads the tab', async () => {
  const P_A = { hasCrossSiteAncestor: true, topLevelSite: 'https://a.test' };
  const since = T0 - HOUR;
  const pauses = { [A]: { standDown: { reason: 'auto-redirect-loop', since, until: since + WEEK } } };
  const h = setup({
    tabs: [{ id: 1, url: START }, { id: 2, url: START, incognito: true }],
    local: { autoPauses: pauses },
    cookies: [
      cookie('sid', 'www.a.test', { secure: true, httpOnly: true }),
      cookie('lang', '.a.test', { path: '/en' }),
      cookie('_fbp', '.a.test'),
      cookie('chat', 'widget.example', { secure: true, sameSite: 'no_restriction', partitionKey: P_A }),
      // The incognito store's, another site's, and a widget's own: they stay.
      cookie('sid', 'www.a.test', { storeId: '1' }),
      cookie('sid', 'b.test'),
      cookie('wid', 'widget.example', { secure: true, sameSite: 'no_restriction' }),
      // A partitioned cookie whose removal would take the widget's own of that name too: it stays.
      cookie('both', 'widget.example', { secure: true, sameSite: 'no_restriction', partitionKey: P_A }),
      cookie('both', 'widget.example', { secure: true, sameSite: 'no_restriction' }),
    ],
  });
  await h.ready();
  await h.commit(1, A_URL);
  assert.deepEqual(await h.message({ type: 'RESET_SITE', tabId: 1 }, POPUP), { ok: true });
  assert.deepEqual(h.cookieNames(), [
    'both@widget.example:0', 'both@widget.example:0', 'sid@b.test:0', 'sid@www.a.test:1', 'wid@widget.example:0',
  ]);
  assert.deepEqual(h.autoPauses(), pauses, 'the pause stays');
  assert.deepEqual(h.reloads(), [1]);
  // A tab that is gone: {ok: false}, and nothing is reloaded.
  assert.deepEqual(await h.message({ type: 'RESET_SITE', tabId: 99 }, POPUP), { ok: false });
  assert.deepEqual(h.reloads(), [1]);
});

// task-14-round-1-findings, finding 1.
test("RESET_SITE on Chrome's error page after a redirect loop resets the record's top site, not the site of the tab's URL", async () => {
  const since = T0 - MIN;
  const pauses = { [A]: { standDown: { reason: 'auto-redirect-loop', since, until: since + WEEK } } };
  const h = setup({
    local: { autoPauses: pauses },
    cookies: [cookie('sid', 'www.a.test', { secure: true, httpOnly: true }), cookie('sid', 'b.test')],
  });
  await h.ready();
  await h.commit(1, A_URL);
  // A loop from A fails: the tab shows Chrome's error page, at the URL of the redirect Chrome
  // refused, on B. Nothing commits, so the tab's record still shows A.
  h.chrome._.addTab({ ...h.chrome._.tabs.get(1), url: B_URL });
  assert.equal((await h.record(1)).topSite, A);
  assert.deepEqual(await h.message({ type: 'RESET_SITE', tabId: 1 }, POPUP), { ok: true });
  assert.deepEqual(h.cookieNames(), ['sid@b.test:0'], "A's cookies go, and B's stay");
  assert.deepEqual(h.autoPauses(), pauses, 'the pause stays');
  assert.deepEqual(h.reloads(), [1]);
});

// task-16-additions item 8: RESET_SITE, the one message that signs the person out, answers
// only Cookie Jar's own pages, and acts only where the tab's decision offers Clear and reload.
test("RESET_SITE refuses a content script's message, and a tab whose site has no automatic pause offering clear-and-reload; it deletes nothing", async () => {
  const since = T0 - MIN;
  const h = setup({
    tabs: [{ id: 1, url: START }, { id: 2, url: START }, { id: 3, url: START }],
    local: { autoPauses: { [A]: { standDown: { reason: 'auto-redirect-loop', since, until: since + WEEK } }, [B]: { standDown: { reason: 'auto-reloads', since, until: since + WEEK } } } },
    cookies: [cookie('sid', 'www.a.test'), cookie('sid', 'b.test'), cookie('sid', 'c.test')],
  });
  await h.ready();
  await h.commit(1, A_URL);
  await h.commit(2, B_URL);
  await h.commit(3, 'https://c.test/');
  const all = h.cookieNames();
  // A page's content script (its sender.url is the page's), a sender with no url, and
  // another origin's page: no reply (CJMessages.handle), though tab 1's site offers clear-and-reload.
  for (const sender of [h.sender(1), h.sender(2), {}, { url: 'https://evil.test/chrome-extension://cookiejar-test/' }]) {
    assert.equal(await h.message({ type: 'RESET_SITE', tabId: 1 }, sender), undefined, JSON.stringify(sender.url));
  }
  // From the popup: B's automatic pause offers no clear-and-reload, and C has none.
  assert.deepEqual(await h.message({ type: 'RESET_SITE', tabId: 2 }, POPUP), { ok: false });
  assert.deepEqual(await h.message({ type: 'RESET_SITE', tabId: 3 }, POPUP), { ok: false });
  assert.deepEqual(h.cookieNames(), all, 'nothing is deleted');
  assert.deepEqual(h.reloads(), [], 'nothing is reloaded');
  // And tab 1, from the popup, is reset.
  assert.deepEqual(await h.message({ type: 'RESET_SITE', tabId: 1 }, POPUP), { ok: true });
  assert.deepEqual(h.cookieNames(), ['sid@b.test:0', 'sid@c.test:0']);
});

test('events from a prerendering page are ignored until it activates', async () => {
  const h = setup();
  await h.commit(1, A_URL);
  await h.optOut(1);
  await h.deleted([cookie('_fbp', '.b.test')]);
  const window = h.windows()['1'];
  // A page prerendering in the tab: its commits look like reloads of A, and its navigation to B
  // ends at the redirect limit.
  const prerendered = `D-pre-${h.documents()}`;
  for (let i = 0; i < 3; i += 1) await h.commit(1, A_URL, { transition: 'reload', lifecycle: 'prerender', documentId: prerendered });
  await h.error(1, B_URL, { lifecycle: 'prerender' });
  assert.deepEqual(h.windows()['1'], window, 'the window heard nothing of it');
  assert.equal(h.autoPauses(), undefined);
  // The page is shown: it commits as the tab's page, and from then on its events count.
  await h.commit(1, A_URL, { documentId: prerendered });
  await h.error(1, B_URL);
  assert.deepEqual(Object.keys(h.autoPauses()), [B]);
  for (let i = 0; i < 3; i += 1) {
    await h.clock.advance(SEC);
    await h.reload(1);
  }
  assert.deepEqual(Object.keys(h.autoPauses()).sort(), [A, B]);
  assert.equal(h.autoPauses()[A].standDown.reason, 'auto-reloads');
});

test('breakageTabs stays bounded: 200 tabs of 1000 events each stay capped, and closing them leaves nothing', async () => {
  const TABS = 200;
  const EVENTS = 1000;
  const tabs = Array.from({ length: TABS }, (_, i) => ({ id: i + 1, url: START }));
  const h = setup({ tabs });
  await h.ready();
  const { CJBreakage } = h;
  const long = 'x'.repeat(300);
  // Tab t's n-th event. The tab bounces between three sites of its own by script, 48 events a
  // visit: the commit, 23 cookies of the site deleted and each set again (a new name each time,
  // so none is deleted twice and nothing trips), and the load.
  const send = (tabId, n) => {
    const visit = Math.floor(n / 48);
    const step = n % 48;
    const site = `t${tabId}${'abc'[visit % 3]}.test`;
    const url = `https://${site}/${long}`;
    const frame = {
      tabId, frameId: 0, parentFrameId: -1, documentId: `T${tabId}-${visit}`, url, documentLifecycle: 'active', frameType: 'outermost_frame',
    };
    if (step === 0) return CJBreakage.onCommitted({ ...frame, transitionType: 'link', transitionQualifiers: ['client_redirect'] });
    if (step === 47) return CJBreakage.onCompleted(frame);
    return CJBreakage.cookieEvent('0', site, `c${visit}-${Math.ceil(step / 2)}-${long}`, step % 2 ? 'deleted' : 'set', 'real-time');
  };
  let largest = 0;
  for (let tabId = 1; tabId <= TABS; tabId += 1) {
    for (let n = 0; n < EVENTS; n += 1) send(tabId, n);
    if (tabId % 10 === 0) {
      await flush();
      const stored = h.windows();
      assert.ok(Object.keys(stored).length <= 20, `${Object.keys(stored).length} windows after tab ${tabId}`);
      const size = JSON.stringify(stored).length;
      assert.ok(size < 1_000_000, `${size} characters after tab ${tabId}`);
      largest = Math.max(largest, size);
    }
  }
  assert.equal(Object.keys(h.windows()).length, 20);
  assert.ok(largest > 300_000, `the windows were full: ${largest} characters`);
  assert.equal(h.autoPauses(), undefined, 'nothing tripped');
  // Closing every tab leaves no window.
  for (const { id } of tabs) await h.chrome._.emit('tabs.onRemoved', id, { windowId: 1, isWindowClosing: false });
  await flush();
  assert.deepEqual(h.windows(), {});
});

// task-14-additions item 2.
test('a replaced tab counts as a closed one: its window goes', async () => {
  const h = setup({ tabs: [{ id: 1, url: START }, { id: 2, url: START }] });
  await h.commit(1, A_URL);
  await h.commit(2, B_URL);
  assert.deepEqual(Object.keys(h.windows()).sort(), ['1', '2']);
  h.chrome._.addTab({ id: 9, windowId: 1, active: true, incognito: false, url: A_URL });
  await h.emit('webNavigation.onTabReplaced', { replacedTabId: 1, tabId: 9, timeStamp: 0 });
  assert.deepEqual(Object.keys(h.windows()), ['2']);
});

// task-14-additions item 4.
test('TURN_BACK_ON clears each automatic reason, and cools the rule that made it', async () => {
  const cases = [
    ['auto-reloads', 'standDown', 'R1'], ['auto-redirect-loop', 'standDown', 'R2'], ['auto-banner-loop', 'banners', 'R3'],
    ['auto-page-covered', 'banners', 'R4'], ['auto-page-locked', 'banners', 'R4'],
  ];
  for (const [reason, kind, rule] of cases) {
    const since = T0 - HOUR;
    // The site's pause of the other kind, which stays.
    const other = kind === 'standDown'
      ? { banners: { reason: 'auto-banner-loop', since, until: since + WEEK } }
      : { standDown: { reason: 'auto-reloads', since, until: since + WEEK } };
    const h = setup({ local: { autoPauses: { [A]: { [kind]: { reason, since, until: since + WEEK }, ...other } } } });
    await h.ready();
    await h.commit(1, A_URL);
    assert.ok((await h.reasons(1)).includes(reason), reason);
    assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason }), { ok: true }, reason);
    const at = h.clock.now();
    assert.deepEqual(h.autoPauses(), { [A]: other }, `${reason}: only its kind goes`);
    assert.deepEqual(h.records()[A], record(at, { [kind]: { lastEnd: at, cool: { [rule]: at + WEEK } } }), reason);
    assert.equal((await h.reasons(1)).includes(reason), false, reason);
  }
});

// task-14-additions item 5.
test('a deletion on A in tab 1, then ERR_TOO_MANY_REDIRECTS for A in a new tab 2, pauses A', async () => {
  const h = setup();
  await h.commit(1, A_URL);
  await h.deleted([cookie('_fbp', '.a.test')]);
  // Tab 2 opens, and its first navigation, to A, ends at the redirect limit: nothing commits in it.
  h.chrome._.addTab({ id: 2, windowId: 1, active: true, incognito: false, url: '' });
  await h.error(2, A_URL);
  assert.equal(h.autoPauses()[A].standDown.reason, 'auto-redirect-loop');
});

// task-14-rulings-1, Q1: Chrome reports a redirect loop's error at the redirect it refused, the
// loop's 22nd URL, not at the URL the navigation started at. R2(a) judges the site of each:
// the first URL's (onBeforeNavigate), then the reported URL's.
const C_URL = 'https://c.test/';
const loopPause = (at) => ({ standDown: { reason: 'auto-redirect-loop', since: at, until: at + WEEK } });

test("R2(a) judges the navigation's first URL too: first URL on A, reported URL on B, a deletion on A only: A is paused, B is not", async () => {
  const h = setup();
  await h.commit(1, A_URL);
  await h.deleted([cookie('_fbp', '.a.test')]);
  // The person goes on to A's next page; A redirects to B and B back to A, until Chrome gives
  // up on a redirect to B.
  await h.start(1, A_NEXT);
  const at = h.clock.now();
  await h.error(1, B_URL);
  assert.deepEqual(h.autoPauses(), { [A]: loopPause(at) });
});

test('R2(a): first URL on A, reported URL on B, a deletion on B only: B is paused, A is not', async () => {
  const h = setup();
  await h.commit(1, B_URL);
  await h.deleted([cookie('_fbp', '.b.test')]);
  await h.commit(1, A_URL);
  await h.start(1, A_NEXT);
  const at = h.clock.now();
  await h.error(1, B_URL);
  assert.deepEqual(h.autoPauses(), { [B]: loopPause(at) });
});

test("R2(a): first URL on A, reported URL on B, deletions on both: both are paused, the first URL's site first", async () => {
  const h = setup();
  await h.commit(1, A_URL);
  await h.deleted([cookie('_fbp', '.a.test'), cookie('_fbp', '.b.test')]);
  await h.start(1, A_NEXT);
  const at = h.clock.now();
  await h.error(1, B_URL);
  assert.deepEqual(h.autoPauses(), { [A]: loopPause(at), [B]: loopPause(at) });
  assert.deepEqual(Object.keys(h.autoPauses()), [A, B]);
});

test("R2(a): with no first URL known, only the reported URL's site is judged: once the tab's top frame committed, or after a worker restart", async () => {
  // The tab's navigation to A's next page commits: its first URL goes with the commit.
  const h = setup();
  await h.commit(1, A_URL);
  await h.deleted([cookie('_fbp', '.a.test'), cookie('_fbp', '.b.test')]);
  await h.start(1, A_NEXT);
  await h.commit(1, A_NEXT);
  const at = h.clock.now();
  await h.error(1, B_URL);
  assert.deepEqual(h.autoPauses(), { [B]: loopPause(at) }, 'A is not judged');

  // A navigation starts on A, and the worker stops before the loop fails.
  const r = setup();
  await r.commit(1, A_URL);
  await r.deleted([cookie('_fbp', '.a.test'), cookie('_fbp', '.b.test')]);
  await r.start(1, A_NEXT);
  const next = setup({ share: r });
  await next.ready();
  const then = next.clock.now();
  await next.error(1, B_URL);
  assert.deepEqual(next.autoPauses(), { [B]: loopPause(then) }, 'A is not judged');
});

test("R2(a): a sub-frame's, or a prerendering page's, navigation start never becomes the tab's first URL", async () => {
  const h = setup();
  await h.commit(1, A_URL);
  await h.deleted([cookie('_fbp', '.a.test')]);
  await h.commit(1, C_URL);
  // On C's page a frame loads A, and Chrome prerenders A's next page: neither is the tab's
  // navigation. Then a navigation the worker did not see start fails on B.
  await h.start(1, A_NEXT, { frame: 'sub' });
  await h.start(1, A_NEXT, { frame: 'prerender' });
  await h.error(1, B_URL);
  assert.equal(h.autoPauses(), undefined, 'A is not judged');
  // The same error after a navigation of the top frame that started on A: A is paused.
  await h.start(1, A_NEXT);
  const at = h.clock.now();
  await h.error(1, B_URL);
  assert.deepEqual(h.autoPauses(), { [A]: loopPause(at) });
});

test("a cookie set while the tab is already on the cycle's other site still reaches its window", async () => {
  const h = setup();
  // A script bounce: a link commit with the client_redirect qualifier.
  const visit = (url) => h.commit(1, url, { qualifiers: ['client_redirect'] });
  await h.commit(1, START);
  await visit(A_URL);
  await h.setCookie(cookie('_fbp', '.a.test'));
  await h.clock.advance(SEC);
  await visit(B_URL);
  await h.clock.advance(5 * SEC); // Cookie Jar deletes A's tracker while the tab is on B
  await visit(A_URL);
  await h.clock.advance(SEC);
  await visit(B_URL);
  await h.setCookie(cookie('_fbp', '.a.test')); // A's tracker set again while the tab is on B
  await h.clock.advance(5 * SEC); // and deleted again
  assert.equal(h.autoPauses(), undefined, 'two visits to A so far');
  await visit(A_URL);
  assert.deepEqual(h.autoPauses(), { [A]: { standDown: { reason: 'auto-redirect-loop', since: h.clock.now(), until: h.clock.now() + WEEK } } });
});

test("a third-party tracker's cookie events reach no window", async () => {
  const h = setup();
  await h.commit(1, START);
  await h.commit(1, A_URL, { qualifiers: ['client_redirect'] });
  const window = h.windows()['1'];
  for (let i = 0; i < 3; i += 1) {
    await h.deleted([cookie('_fbp', '.tracker.example', { secure: true, sameSite: 'no_restriction' })]);
  }
  assert.deepEqual(h.windows()['1'], window, 'the tab never went through tracker.example');
  assert.equal(h.autoPauses(), undefined);
});

// task-14-additions item 7.
test('a covered verdict on a site whose banners are already off records no new pause and leaves no engine style on the page', async () => {
  const h = setup();
  h.samples.push(COVERED(3), COVERED(3));
  const doc = await h.bannerDone(1, A_URL);
  await h.clock.advance(2 * SEC); // the check is past its gate (1.5 s)
  // Banner handling goes off for the site meanwhile (another tab's banner loop, say).
  const pauses = { [A]: { banners: { reason: 'auto-banner-loop', since: h.clock.now(), until: h.clock.now() + WEEK } } };
  await h.chrome.storage.local.set({ autoPauses: pauses });
  await h.clock.advance(2500); // 4.5 s: both samples found the page covered
  assert.equal(h.samplesSent(), 2, 'the check ran');
  assert.deepEqual(h.autoPauses(), pauses, 'no new pause');
  assert.deepEqual(h.styleRemovals(), [{ target: { tabId: 1, documentIds: [doc] }, args: [BANNER_STYLE] }], "the engine's style left the page");
  assert.equal((await h.record(1)).mark, null, 'no mark');
});

// task-14-additions item 8.
test('an error handled after a deletion, both stamped by CJState.now(), trips R2(a)', async () => {
  const h = setup({ tabs: [{ id: 1, url: START }, { id: 2, url: START }] });
  await h.commit(1, A_URL);
  await h.commit(2, B_URL);
  await h.deleted([cookie('_fbp', '.a.test'), cookie('_fbp', '.b.test')]);
  await h.clock.advance(SEC);
  // Chrome's timeStamps say one error came an hour before the deletions and the other an hour
  // after: they are not what counts.
  await h.error(1, A_URL, { timeStamp: h.clock.now() - HOUR });
  await h.error(2, B_URL, { timeStamp: h.clock.now() + HOUR });
  assert.deepEqual(Object.keys(h.autoPauses()).sort(), [A, B]);
});

// task-14-additions item 9.
test("the first commit after a tab discard, and a tab's first commit, are restored: R1 does not count them", async () => {
  // Tab 2 shows B, open since before the worker started: its record knows no commit
  // (topCommittedAt null, as CJTabs.flagPages leaves it), and its window has loaded, with
  // the engine's action on B a second ago.
  const loadedOnB = {
    reloads: [], chain: [{ site: B, at: T0 - SEC, signal: false, driven: true }], cookies: [], engine: [], acted: { [B]: T0 - SEC }, loaded: true,
  };
  const h = setup({
    tabs: [{ id: 1, url: START }, { id: 2, url: B_URL }],
    session: { tabs: { 2: tabRecord(B, null) }, breakageTabs: { 2: loadedOnB } },
  });
  await h.commit(1, A_URL);
  await h.optOut(1);
  for (let i = 0; i < 2; i += 1) {
    await h.clock.advance(SEC);
    await h.reload(1);
  }
  // Chrome discards the tab; shown again, its page commits as a reload.
  await h.emit('tabs.onUpdated', 1, { discarded: true }, plain(h.chrome._.tabs.get(1)));
  await h.clock.advance(SEC);
  await h.reload(1);
  assert.equal(h.autoPauses(), undefined, 'the commit after the discard does not count');
  await h.clock.advance(SEC);
  await h.reload(1);
  assert.equal(h.autoPauses()[A].standDown.reason, 'auto-reloads', 'the next reload does');

  // Tab 2's first commit (a session restore's, as a reload) does not count either: of the
  // three reloads after it, the third trips R1.
  await h.reload(2);
  for (let i = 0; i < 2; i += 1) {
    await h.clock.advance(SEC);
    await h.reload(2);
  }
  assert.equal(h.autoPauses()[B], undefined);
  await h.clock.advance(SEC);
  await h.reload(2);
  assert.equal(h.autoPauses()[B].standDown.reason, 'auto-reloads');
});

// task-14-additions item 11. Tab 1 bounces between A and B by script (A, B, A, B, A, B, A)
// while A's cookie is deleted after the first visit, set again on each later visit, and
// deleted again after the third, each deletion reported as the deletion path reports it.
async function loopWithDeletions(h, source) {
  const visit = (url) => h.commit(1, url, { qualifiers: ['client_redirect'] });
  const event = async (change) => {
    await h.CJBreakage.cookieEvent('0', A, 'ajs_uid', change, change === 'deleted' ? source : undefined);
    await flush();
  };
  await h.commit(1, START);
  await visit(A_URL);
  await event('deleted');
  await visit(B_URL);
  await visit(A_URL);
  await event('set');
  await visit(B_URL);
  await visit(A_URL);
  await event('set');
  await event('deleted');
  await visit(B_URL);
  await visit(A_URL);
  await event('set');
}

test("a sweep's deletion, the site setting the cookie again on each of 3 visits, and the sweep deleting it again: R2(b) does not trip", async () => {
  const h = setup();
  await loopWithDeletions(h, 'sweep');
  assert.equal(h.autoPauses(), undefined);
});

test('the same cycle with real-time deletions trips R2(b)', async () => {
  const h = setup();
  await loopWithDeletions(h, 'real-time');
  assert.equal(h.autoPauses()[A].standDown.reason, 'auto-redirect-loop');
});

test("a sweep's deletion reaches no window, but still sets deletedAt: R2(a) trips on it", async () => {
  const h = setup();
  await h.commit(1, START);
  await h.commit(1, A_URL, { qualifiers: ['client_redirect'] });
  // A cookie deleted in reaction to the site setting it reaches the tab's window.
  let window = h.windows()['1'];
  await h.deleted([cookie('_gcl_au', '.a.test')]);
  assert.notDeepEqual(h.windows()['1'], window, 'a real-time deletion');
  // 3 minutes on, a cookie already in the store, judged again (APPLY_PREFS): a sweep's deletion.
  await h.clock.advance(3 * MIN);
  window = h.windows()['1'];
  h.chrome._.cookies.push(cookie('_gcl_au', '.a.test'));
  await h.message({ type: 'APPLY_PREFS', url: A_URL, tabId: 1 });
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.cookieNames(), []);
  assert.deepEqual(h.windows()['1'], window, 'no window hears of it');
  await h.error(1, A_URL);
  assert.equal(h.autoPauses()[A].standDown.reason, 'auto-redirect-loop');
});

// task-14-additions item 12.
test('a trip after 30 trackers of the site were deleted passes 10 names, all of them deleted in the last 2 minutes', async () => {
  // Each site's last stand-down pause ended yesterday: its next trip is a repeat, which keeps the names.
  const repeat = record(T0 - DAY, { standDown: { lastEnd: T0 - DAY } });
  const h = setup({ tabs: [{ id: 1, url: START }, { id: 2, url: START }], local: { breakage: { [A]: repeat, [B]: repeat } } });
  await h.commit(1, A_URL);
  await h.deleted(trackers('.a.test', 'old', 20));
  await h.clock.advance(3 * MIN);
  await h.deleted(trackers('.a.test', 'new', 10));
  await h.error(1, A_URL);
  assert.equal(h.autoPauses()[A].standDown.repeat, true);
  assert.deepEqual(h.records()[A].names, trackers('.a.test', 'new', 10).map((c) => c.name));
  // Names deleted more than 2 minutes before the trip are never passed.
  await h.commit(2, B_URL);
  await h.deleted(trackers('.b.test', 'old', 25));
  await h.clock.advance(3 * MIN);
  await h.deleted(trackers('.b.test', 'new', 5));
  await h.error(2, B_URL);
  assert.deepEqual(h.records()[B].names, trackers('.b.test', 'new', 5).map((c) => c.name));
});

// task-14-additions item 13.
test('a tab whose window was dropped starts again from an empty window, and its next commit is handled normally', async () => {
  const tabs = Array.from({ length: 21 }, (_, i) => ({ id: i + 1, url: START }));
  const h = setup({ tabs });
  for (const { id } of tabs) {
    await h.commit(id, `https://site${id}.test/`);
    await h.clock.advance(SEC);
  }
  assert.equal(Object.keys(h.windows()).length, 20);
  assert.equal(h.windows()['1'], undefined, "tab 1's last event is the oldest: its window went");
  // Tab 1 goes on: a new window, holding its next page only, and R1 works there.
  await h.commit(1, A_URL);
  assert.deepEqual(h.windows()['1'].chain.map((c) => c.site), [A]);
  await h.optOut(1);
  for (let i = 0; i < 3; i += 1) {
    await h.clock.advance(SEC);
    await h.reload(1);
  }
  assert.equal(h.autoPauses()[A].standDown.reason, 'auto-reloads');
  assert.equal(Object.keys(h.windows()).length, 20);
});

// task-14-round-1-findings, finding 2: Resume ends the automatic pauses as Turn back on does,
// lastEnd recorded, but starts no cool-down.
test('Resume after a trip records its end, so a re-trip of the kind within 30 days is a repeat: no expiry, the site marked "breaks repeatedly"', async () => {
  const h = setup();
  await h.commit(1, A_URL);
  await h.deleted([cookie('_fbp', '.a.test')]);
  await h.error(1, A_URL);
  const first = h.autoPauses()[A].standDown;
  assert.equal(first.until, first.since + WEEK, 'a first pause lasts 7 days');
  // The person resumes the site: the pause ends now, and no rule cools down.
  await h.clock.advance(MIN);
  const resumed = h.clock.now();
  assert.deepEqual(await h.message({ type: 'RESUME_SITE', site: A, incognito: false }), { ok: true });
  assert.deepEqual(h.autoPauses(), {});
  assert.deepEqual(h.records()[A], record(resumed, { standDown: { lastEnd: resumed } }));
  // A day later the site breaks the same way again.
  await h.clock.advance(DAY);
  await h.commit(1, A_NEXT);
  await h.deleted([cookie('_fbp', '.a.test')]);
  const at = h.clock.now();
  await h.error(1, A_URL);
  assert.deepEqual(h.autoPauses(), { [A]: { standDown: { reason: 'auto-redirect-loop', since: at, until: null, repeat: true } } });
  assert.deepEqual(h.records()[A].names, ['_fbp'], 'the names a site marked "breaks repeatedly" keeps');
});

test("Resume drops the site's stored names, and records the end of each kind of automatic pause it ends", async () => {
  const since = T0 - DAY;
  const pauses = {
    [A]: {
      standDown: { reason: 'auto-redirect-loop', since, until: null, repeat: true },
      banners: { reason: 'auto-banner-loop', since, until: null, repeat: true },
    },
    [B]: { standDown: { reason: 'auto-reloads', since, until: since + WEEK } },
  };
  const h = setup({ local: { autoPauses: pauses, breakage: { [A]: record(since, { names: ['_fbp', 'ajs_x'] }) } } });
  await h.ready();
  const now = h.clock.now();
  assert.deepEqual(await h.message({ type: 'RESUME_SITE', site: A, incognito: false }), { ok: true });
  assert.deepEqual(h.autoPauses(), { [B]: pauses[B] });
  assert.deepEqual(h.records(), { [A]: record(now, { standDown: { lastEnd: now }, banners: { lastEnd: now } }) });
});

// task-14-round-1-findings, finding 3.
test('session.breakageRecent stays bounded: 250 sites of 12 long names each and 250 discards in one store keep 200 sites, 10 names of 128 characters a site, and 200 discards', async (t) => {
  const h = setup();
  await h.ready();
  for (let n = 0; n < 250; n += 1) {
    const site = `s${n}.test`;
    // Names that differ in their first 128 characters, each longer than that.
    await Promise.all(Array.from({ length: 12 }, (_, i) => h.CJBreakage.cookieEvent('0', site, `${site}-${i}-${'x'.repeat(150)}`, 'deleted', 'real-time')));
    await h.clock.advance(10);
  }
  for (let id = 1000; id < 1250; id += 1) {
    h.chrome._.addTab({ id, windowId: 1, active: false, incognito: false, url: START });
    await h.emit('tabs.onUpdated', id, { discarded: true }, plain(h.chrome._.tabs.get(id)));
  }
  const recent = plain(h.chrome._.storage.session.breakageRecent);
  const sites = Object.keys(recent.regular);
  assert.equal(sites.length, 200);
  assert.deepEqual(sites.sort(), Array.from({ length: 200 }, (_, i) => `s${i + 50}.test`).sort(), 'the latest 200 sites');
  for (const site of sites) {
    const { names } = recent.regular[site];
    assert.equal(names.length, 10, site);
    assert.ok(names.every(([name]) => name.length === 128), site);
  }
  assert.deepEqual(recent.incognito, {});
  assert.deepEqual(recent.discarded, Array.from({ length: 200 }, (_, i) => 1050 + i), 'the latest 200 discards');
  // 200 sites x 10 names x 128 characters is 256,000; with the times, the keys and the tab
  // ids, a store at its caps stays under 320,000 characters, about 0.3 MB of session storage.
  const size = JSON.stringify(recent).length;
  t.diagnostic(`session.breakageRecent: ${size} characters`);
  assert.ok(size < 320_000, `${size} characters`);
});

// task-14-round-1-findings, finding 4: R3 comes from a banner whose answer does not stick (E4).
// A hide stores no answer, so the banner coming back after one is no loop Cookie Jar made.
test('R3 counts only banners the engine answered: three hide-only results of one platform in 60 s pause nothing, three answered ones turn banners off', async () => {
  const h = setup();
  for (let i = 0; i < 3; i += 1) {
    await h.bannerDone(1, `https://a.test/h${i}`);
    await h.clock.advance(SEC);
  }
  assert.equal(h.autoPauses(), undefined, 'hidden three times: nothing');
  for (let i = 0; i < 2; i += 1) {
    await h.bannerDone(1, `https://a.test/p${i}`, { isCosmetic: false });
    await h.clock.advance(SEC);
  }
  assert.equal(h.autoPauses(), undefined, 'answered twice');
  const at = h.clock.now();
  await h.bannerDone(1, 'https://a.test/p2', { isCosmetic: false });
  assert.deepEqual(h.autoPauses(), { [A]: { banners: { reason: 'auto-banner-loop', since: at, until: at + WEEK } } });
});

// PC14.
test('markShown stamps shownAt on the kind named, once', async () => {
  const since = T0 - HOUR;
  const pauses = {
    [A]: {
      standDown: { reason: 'auto-reloads', since, until: since + WEEK },
      banners: { reason: 'auto-banner-loop', since, until: null, repeat: true },
    },
  };
  const phase1 = { [B]: { kind: 'banner', reason: 'auto-page-covered', since, until: since + WEEK } };
  const h = setup({ local: { autoPauses: pauses }, session: { incognitoAutoPauses: phase1 } });
  await h.ready();
  await h.CJBreakage.markShown(A, false, 'standDown');
  const at = h.clock.now();
  assert.deepEqual(h.autoPauses(), { [A]: { ...pauses[A], standDown: { ...pauses[A].standDown, shownAt: at } } });
  await h.clock.advance(MIN);
  await h.CJBreakage.markShown(A, false, 'standDown');
  assert.equal(h.autoPauses()[A].standDown.shownAt, at, 'stamped once');
  // In incognito, in session storage; Phase 1's record is the banners one.
  await h.CJBreakage.markShown(B, true, 'banners');
  assert.deepEqual(plain(h.chrome._.storage.session.incognitoAutoPauses), {
    [B]: { banners: { reason: 'auto-page-covered', since, until: since + WEEK, shownAt: h.clock.now() } },
  });
  // No pause of that kind: nothing changes.
  await h.CJBreakage.markShown(B, true, 'standDown');
  assert.equal('standDown' in plain(h.chrome._.storage.session.incognitoAutoPauses)[B], false);
});

// ── The mark and the toolbar title (spec 5.8 "Mark", G6) ─────────────────────

const RELOADS = 'Cookie Jar: This site broke while Cookie Jar was on: page reloaded repeatedly';
const REDIRECTS_TITLE = 'Cookie Jar: This site broke while Cookie Jar was on: site kept redirecting';
const BANNER_LOOP = 'Cookie Jar: Banner handling off here: banner kept returning';
const PAGE_COVERED = 'Cookie Jar: Banner handling off here: page looked blocked';
const TITLE = 'Cookie Jar';

// Three reloads of the tab's page on A after the engine acted there: R1 trips.
async function tripReloads(h, tabId = 1) {
  await h.commit(tabId, A_URL);
  await h.optOut(tabId);
  for (let i = 0; i < 3; i += 1) {
    await h.clock.advance(2 * SEC);
    await h.reload(tabId);
  }
  assert.deepEqual(await h.reasons(tabId), ['auto-reloads']);
}

// The tab shows the mark, in its record and on its badge, and its title is title.
async function assertMarked(h, tabId, title, message) {
  assert.equal((await h.record(tabId)).mark, '!', message);
  assert.equal(h.badges(tabId).at(-1), '!', message);
  assert.equal(h.titles(tabId).at(-1), title, message);
}

test('a trip sets the mark ! and the title names the reason', async () => {
  // R1, as the third reload commits: the mark lands on that new page, after its commit
  // (which clears any mark of the page before).
  const reloads = setup();
  await tripReloads(reloads);
  await assertMarked(reloads, 1, RELOADS, 'R1');

  // R2(a): the redirect limit after a tracker's deletion on A.
  const redirects = setup();
  await redirects.commit(1, A_URL);
  await redirects.deleted([cookie('_fbp', '.a.test')]);
  await redirects.error(1, A_URL);
  assert.equal(redirects.autoPauses()[A].standDown.reason, 'auto-redirect-loop');
  await assertMarked(redirects, 1, REDIRECTS_TITLE, 'R2(a)');

  // R2(b): loopWithDeletions's loop between A and B, up to its trip, which comes with A's
  // cookie deleted a second time, on A's third page. (Its pages after the trip are new
  // documents: each clears the mark.)
  const loop = setup();
  const visit = (url) => loop.commit(1, url, { qualifiers: ['client_redirect'] });
  const event = async (change) => {
    await loop.CJBreakage.cookieEvent('0', A, 'ajs_uid', change, change === 'deleted' ? 'real-time' : undefined);
    await flush();
  };
  await loop.commit(1, START);
  await visit(A_URL);
  await event('deleted');
  await visit(B_URL);
  await visit(A_URL);
  await event('set');
  await visit(B_URL);
  await visit(A_URL);
  await event('set');
  assert.equal(loop.autoPauses(), undefined);
  await event('deleted');
  assert.equal(loop.autoPauses()[A].standDown.reason, 'auto-redirect-loop');
  await assertMarked(loop, 1, REDIRECTS_TITLE, 'R2(b)');
  await visit(B_URL);
  assert.equal((await loop.record(1)).mark, null, 'the next page clears it');

  // R3: three banners of one platform answered on A within 60 s.
  const banners = setup();
  for (let i = 0; i < 3; i += 1) {
    await banners.bannerDone(1, `https://a.test/p${i}`, { isCosmetic: false });
    await banners.clock.advance(SEC);
  }
  assert.equal(banners.autoPauses()[A].banners.reason, 'auto-banner-loop');
  await assertMarked(banners, 1, BANNER_LOOP, 'R3');

  // In incognito the title says the pause is the session's own.
  const incognito = setup({ tabs: [{ id: 1, url: START, incognito: true }] });
  await tripReloads(incognito);
  await assertMarked(incognito, 1, `${RELOADS} (this incognito session)`, 'R1 in incognito');

  // Another tab of the site, the active tab of its window, gets no mark: its title follows,
  // 500 ms after the pause is written.
  const other = setup({ tabs: [{ id: 1, url: START }, { id: 2, url: START }] });
  other.chrome._.addWindow({ id: 3, incognito: false, type: 'normal' });
  other.chrome._.addTab({ ...plain(other.chrome._.tabs.get(2)), windowId: 3, active: true });
  await other.commit(2, A_NEXT);
  await tripReloads(other);
  assert.equal((await other.record(2)).mark, null);
  assert.equal(other.badges(2).includes('!'), false);
  await other.clock.advance(500);
  assert.equal(other.titles(2).at(-1), RELOADS);
});

test('the mark stays through pushState and tabs.onUpdated loading, and a new document clears it; the title names the reason while it applies', async () => {
  const h = setup();
  await tripReloads(h);
  await assertMarked(h, 1, RELOADS);
  const titles = h.titles(1).length;
  // A route change within the page (pushState): the tab's URL changes, with tabs.onUpdated
  // loading and complete, and nothing commits.
  const tab = () => plain(h.chrome._.tabs.get(1));
  h.chrome._.addTab({ ...tab(), url: `${A_URL}/settings` });
  await h.emit('tabs.onUpdated', 1, { status: 'loading', url: `${A_URL}/settings` }, tab());
  await h.emit('tabs.onUpdated', 1, { status: 'complete' }, tab());
  await h.clock.advance(SEC);
  await assertMarked(h, 1, RELOADS, 'after pushState');
  assert.equal(h.titles(1).length, titles, 'the title is left as it is');

  // A new document on A: the mark goes. The automatic pause still applies there, and the
  // title, which Chrome dropped with the old document, names it again.
  await h.commit(1, A_NEXT);
  assert.equal((await h.record(1)).mark, null);
  assert.notEqual(h.badges(1).at(-1), '!');
  assert.deepEqual(h.titles(1).slice(titles), [RELOADS]);

  // A page on B, where Cookie Jar is active: the title says no more.
  await h.commit(1, B_URL);
  assert.equal(h.titles(1).at(-1), TITLE);
});

test("the next page's tabs.onUpdated loading, which Chrome sends before its commit, does not show the old page's mark on it", async () => {
  const h = setup();
  await tripReloads(h);
  await assertMarked(h, 1, RELOADS);
  // A link to a new page: Chrome drops the badge as it commits, and sends tabs.onUpdated
  // loading just before webNavigation.onCommitted.
  const badges = h.badges(1).length;
  const tab = () => plain(h.chrome._.tabs.get(1));
  h.chrome._.addTab({ ...tab(), url: A_NEXT });
  await h.emit('tabs.onUpdated', 1, { status: 'loading', url: A_NEXT }, tab());
  await h.commit(1, A_NEXT);
  assert.equal((await h.record(1)).mark, null);
  assert.deepEqual(h.badges(1).slice(badges), [''], 'the badge is set once, for the new page, with no mark');
});

test('a storage change retitles only the active tabs whose title changed; tabs.onActivated sets the title of the tab it brings to the front, forced', async () => {
  const h = setup({ tabs: [{ id: 1, url: START }, { id: 2, url: START }, { id: 3, url: START }] });
  // Tab 1 is window 1's active tab, and tab 2 is behind it; tab 3 is window 3's active tab.
  h.chrome._.addWindow({ id: 3, incognito: false, type: 'normal' });
  const place = (tabId, windowId, active) => h.chrome._.addTab({ ...plain(h.chrome._.tabs.get(tabId)), windowId, active });
  place(1, 1, true);
  place(3, 3, true);
  await h.commit(1, A_URL);
  await h.commit(2, A_NEXT);
  await h.commit(3, B_URL);
  await h.clock.advance(SEC);
  assert.deepEqual([1, 2, 3].map((id) => h.titles(id)), [[TITLE], [TITLE], [TITLE]], 'each commit titled its tab, once');
  const counts = () => [1, 2, 3].map((id) => h.titles(id).length);
  const last = () => [1, 2, 3].map((id) => h.titles(id).at(-1));
  const RELOAD = 'Cookie Jar: Reload this tab to finish updating Cookie Jar';
  let before = counts();

  // The person pauses A, and 300 ms later B: one retitle, 500 ms after the first change, of
  // the active tabs. Tab 2, behind tab 1, keeps the title it had.
  await h.chrome.storage.sync.set({ pausedSites: [A] });
  await h.clock.advance(300);
  await h.chrome.storage.sync.set({ pausedSites: [A, B] });
  await h.clock.advance(199);
  assert.deepEqual(counts(), before, 'nothing before 500 ms');
  await h.clock.advance(1);
  assert.deepEqual(counts(), [before[0] + 1, before[1], before[2] + 1]);
  assert.deepEqual(last(), ['Cookie Jar: Paused on a.test', TITLE, 'Cookie Jar: Paused on b.test']);
  await h.clock.advance(SEC);
  assert.deepEqual(counts(), [before[0] + 1, before[1], before[2] + 1], 'once');

  // B is resumed: only tab 3's title changes.
  before = counts();
  await h.chrome.storage.sync.set({ pausedSites: [A] });
  await h.clock.advance(500);
  assert.deepEqual(counts(), [before[0], before[1], before[2] + 1]);
  assert.equal(h.titles(3).at(-1), TITLE);

  // A change to tab 1's record alone: it needs a reload, and only its title changes. The same
  // change to tab 2's record retitles nothing: tab 2 is not shown.
  before = counts();
  await h.bg.get('CJTabs').updateTab(1, (record) => Object.assign(record, { needsReload: true }));
  await h.clock.advance(500);
  assert.deepEqual(counts(), [before[0] + 1, before[1], before[2]]);
  assert.equal(h.titles(1).at(-1), RELOAD);
  await h.bg.get('CJTabs').updateTab(2, (record) => Object.assign(record, { needsReload: true }));
  await h.clock.advance(500);
  assert.deepEqual(counts(), [before[0] + 1, before[1], before[2]], 'a tab that is not shown is not retitled');

  // A snooze: tab 3 is retitled; tab 1's top reason is still its reload.
  before = counts();
  const until = h.clock.now() + HOUR;
  await h.chrome.storage.local.set({ snoozeUntil: until });
  await h.clock.advance(500);
  const snoozed = `Cookie Jar: ${h.bg.get('CookieJarStatus').text('snoozed', { until, now: h.clock.now() })}`;
  assert.deepEqual(counts(), [before[0], before[1], before[2] + 1]);
  assert.deepEqual(last(), [RELOAD, TITLE, snoozed]);

  // The person brings tab 2 to the front: its title, whose reasons changed meanwhile, is set.
  before = counts();
  place(1, 1, false);
  place(2, 1, true);
  await h.emit('tabs.onActivated', { tabId: 2, windowId: 1 });
  assert.deepEqual(counts(), [before[0], before[1] + 1, before[2]]);
  assert.equal(h.titles(2).at(-1), RELOAD);

  // The snooze ends by its time alone, and writes nothing: tab 3 keeps its title until it is
  // retitled. tabs.onActivated does it as the tab is brought to the front.
  await h.clock.advance(HOUR);
  before = counts();
  await h.emit('tabs.onActivated', { tabId: 3, windowId: 3 });
  assert.deepEqual(counts(), [before[0], before[1], before[2] + 1]);
  assert.equal(h.titles(3).at(-1), TITLE);
  // Brought to the front again with nothing changed, it is set again all the same (forced):
  // the title Chrome shows may not be the one set last (an error page drops it).
  await h.emit('tabs.onActivated', { tabId: 3, windowId: 3 });
  assert.deepEqual(counts(), [before[0], before[1], before[2] + 2]);
  assert.equal(h.titles(3).at(-1), TITLE);
});

test('tabs.onActivated sets the title of the tab it brings to the front though its words have not changed (forced)', async () => {
  const PAUSED = 'Cookie Jar: Paused on a.test';
  const h = setup();
  h.chrome._.addTab({ ...plain(h.chrome._.tabs.get(1)), active: true });
  await h.commit(1, A_URL);
  await h.chrome.storage.sync.set({ pausedSites: [A] });
  await h.clock.advance(500);
  assert.equal(h.titles(1).at(-1), PAUSED);
  const titles = h.titles(1).length;
  await h.emit('tabs.onActivated', { tabId: 1, windowId: 1 });
  assert.deepEqual(h.titles(1).slice(titles), [PAUSED]);
});

test("a top-frame error sets the tab's title again, forced: Chrome's error page drops it; a sub-frame's or a prerendering page's error sets nothing, and no error sets the badge", async () => {
  const PAUSED = 'Cookie Jar: Paused on a.test';
  const h = setup();
  h.chrome._.addTab({ ...plain(h.chrome._.tabs.get(1)), active: true });
  await h.commit(1, A_URL);
  // The person pauses A: the tab's title names the pause.
  await h.chrome.storage.sync.set({ pausedSites: [A] });
  await h.clock.advance(500);
  assert.equal(h.titles(1).at(-1), PAUSED);
  const titles = h.titles(1).length;
  const badges = h.badges(1).length;

  // A sub-frame's error, and a prerendering page's, change nothing the tab shows.
  await h.emit('webNavigation.onErrorOccurred', {
    tabId: 1, frameId: 4, parentFrameId: 0, url: 'https://ads.example/frame', error: 'net::ERR_BLOCKED_BY_CLIENT', documentLifecycle: 'active', frameType: 'sub_frame',
  });
  await h.error(1, `${A_URL}/next`, { error: 'net::ERR_ABORTED', lifecycle: 'prerender' });
  assert.equal(h.titles(1).length, titles);

  // A load of a.test fails: Chrome shows its error page, with no commit, and drops the title.
  // It is set again, though its words have not changed: the pause still applies.
  await h.error(1, `${A_URL}/offline`, { error: 'net::ERR_INTERNET_DISCONNECTED' });
  assert.deepEqual(h.titles(1).slice(titles), [PAUSED]);
  assert.equal(h.badges(1).length, badges, 'the badge is left as it is');
});

// task-16-additions item 9: the title names the site its reasons are about.
test("on Chrome's error page after a link from a paused site, the title names the paused site, not the one in the address bar", async () => {
  const h = setup();
  h.chrome._.addTab({ ...plain(h.chrome._.tabs.get(1)), active: true });
  await h.commit(1, A_URL);
  await h.chrome.storage.sync.set({ pausedSites: [A] });
  await h.clock.advance(500);
  assert.equal(h.titles(1).at(-1), 'Cookie Jar: Paused on a.test');
  // A link to B fails: the tab shows Chrome's error page at B's URL, with no commit.
  h.chrome._.addTab({ ...plain(h.chrome._.tabs.get(1)), url: B_URL });
  await h.error(1, B_URL, { error: 'net::ERR_NAME_NOT_RESOLVED' });
  assert.equal(h.titles(1).at(-1), 'Cookie Jar: Paused on a.test');
  assert.deepEqual((await h.policy(1)).page, { url: A_URL, incognito: false });
});

test('a hide that blanks the page trips R4 as auto-page-covered', async () => {
  const h = setup();
  // Sample A: the page shows a fiftieth of the text it showed at the snapshot, and every
  // point hits html or body; sample B: 4 of the 5 points.
  h.samples.push({ ...CLEAR, blank: { rootHits: 5, beforeChars: 1500, afterChars: 30 } }, { ...CLEAR, blank: { rootHits: 4 } });
  const top = await h.bannerDone(1, A_URL); // a hide
  const since = h.clock.now() + 4500;
  await h.clock.advance(4500);
  assert.deepEqual(h.autoPauses(), { [A]: { banners: { reason: 'auto-page-covered', since, until: since + WEEK } } });
  // Cookie Jar steps back: the engine's style leaves the page, and the banner comes back.
  assert.deepEqual(h.styleRemovals(), [{ target: { tabId: 1, documentIds: [top] }, args: [BANNER_STYLE] }]);
  await assertMarked(h, 1, PAGE_COVERED);
  // Sample A asked for the page's text; sample B did not.
  assert.deepEqual(h.sent('GET_PAGE_STATE').filter((s) => s.msg.op === 'sample').map((s) => s.msg.measureText), [true, undefined]);
});

test("the title's storage watch list is every key a decision reads (CJPolicy.INPUT_KEYS)", async () => {
  const h = setup({ tabs: [{ id: 1, url: START }, { id: 2, url: START, incognito: true }] });
  await h.commit(1, A_URL);
  await h.commit(2, B_URL);
  const keys = plain(h.bg.get('CJPolicy.INPUT_KEYS'));
  const listed = Object.entries(keys).flatMap(([area, list]) => list.map((key) => `${area}.${key}`));
  // The storage a decision reads, for a regular tab and an incognito one.
  const from = h.chrome._.calls.length;
  await h.policy(1);
  await h.policy(2);
  const reads = new Set();
  for (const { api, args } of h.chrome._.calls.slice(from)) {
    const area = /^storage\.(\w+)\.get$/.exec(api);
    if (!area) continue;
    const [arg] = args;
    const names = typeof arg === 'string' ? [arg] : Array.isArray(arg) ? arg : Object.keys(arg || {});
    for (const name of names) reads.add(`${area[1]}.${name}`);
  }
  assert.deepEqual([...reads].filter((key) => !listed.includes(key)), [], 'every key read is listed');
  // CJHolds and CJLive read theirs once, and keep them in memory (written back as they change).
  const mirrored = ['session.holds', 'session.holdSuppress', 'session.live'];
  assert.deepEqual(listed.filter((key) => !mirrored.includes(key) && !reads.has(key)), [], 'every key listed is read');
  for (const key of mirrored) assert.ok(listed.includes(key), key);
  // banners-off-by-you and local-site come from the preferences.
  assert.ok(listed.includes('sync.preferences') && listed.includes('local.preferences'));
});

test('the last title set is kept for 500 tabs at most: a tab past them is titled again at its next refresh', async () => {
  const tabs = Array.from({ length: 600 }, (_, i) => ({ id: i + 1, url: A_URL }));
  const h = setup({ tabs });
  await h.ready();
  const CJTabs = h.bg.get('CJTabs');
  const sets = () => h.chrome._.calls.filter((c) => c.api === 'action.setTitle').length;
  for (const { id } of tabs) await CJTabs.refreshTitle(id);
  assert.equal(sets(), 600, 'each tab titled once');
  // Nothing has changed: the 500 tabs titled last get nothing.
  await CJTabs.refreshTitle(600);
  await CJTabs.refreshTitle(101);
  assert.equal(sets(), 600);
  // Tab 1's entry went first: it is titled again.
  await CJTabs.refreshTitle(1);
  assert.equal(sets(), 601);
  // A closed tab's entry goes with it.
  await h.emit('tabs.onRemoved', 600, { windowId: 1, isWindowClosing: false });
  h.chrome._.tabs.delete(600);
  await CJTabs.refreshTitle(600);
  assert.equal(sets(), 601, 'a closed tab is not titled');
});
