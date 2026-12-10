// The full page's list of pauses and holds (GET_PAUSES {detail}; spec 5.9, stories F4, G1, G8,
// H11) and "Forget Cookie Jar's history" (FORGET_HISTORY; spec 5.9 and 5.11, D-22, story H10).
// The list has one entry per site Cookie Jar treats differently in the caller's context: the
// person's pause, the automatic pauses that hold, the sign-in and live holds, and the sites
// where the person turned banners off, each with its "not synced" mark; the cookie names kept
// for a report only for a site marked "breaks repeatedly"; an incognito context's records
// only for an incognito caller. Forget clears what Cookie Jar recorded, in memory and in
// storage, in one writer task, and keeps the person's own choices (task-22-additions items
// 1-5). Driven through background.js's listeners against the chrome stub and the fake clock.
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
const B_URL = 'https://b.test/news';
// Cookie Jar's own pages, as a message's sender: the full page, and the popup.
const FULL = { url: 'chrome-extension://cookiejar-test/fullpage/fullpage.html' };
const POPUP = { url: 'chrome-extension://cookiejar-test/popup/popup.html' };
// FORGET_HISTORY's reply, and the keys it removes, by area.
const FORGOTTEN_REPLY = { ok: true, kept: ['pauses', 'rules', 'banners-off'] };
const FORGOTTEN = {
  local: ['stats', 'autoPauses', 'breakage', 'answered'],
  session: ['incognitoStats', 'diagnostics', 'reportDraft', 'incognitoAutoPauses', 'incognitoBreakage', 'breakageTabs', 'breakageRecent',
    'incognitoAnswered'],
};
// A GET_PAUSES {detail} entry with nothing on it.
const NOTHING = { you: false, synced: true, bannersOff: false, bannersSynced: true, auto: [], holds: [] };

// A cookie as chrome.cookies reports it.
const cookie = (name, domain, extra = {}) => ({
  name, value: '1', domain, path: '/', secure: false, httpOnly: false, hostOnly: !domain.startsWith('.'),
  session: false, expirationDate: FAR, sameSite: 'lax', storeId: '0', ...extra,
});
const sameCookie = (a, b) => a.name === b.name && a.domain === b.domain && a.path === b.path && a.storeId === b.storeId;
// n trackers of the site (tracking names), each named prefix + i.
const trackers = (domain, prefix, n) => Array.from({ length: n }, (_, i) => cookie(`ajs_${prefix}${i}`, domain));
// A sign-in URL on the site: a provider's return, with code and state.
const signIn = (site) => `https://${site}/cb?code=z&state=y`;

// A site's record as CookieJarBreakage keeps it in local.breakage.
const record = (at, { standDown = {}, banners = {}, names } = {}) => ({
  at,
  standDown: { lastEnd: null, ...standDown, cool: { R1: null, R2: null, ...(standDown.cool || {}) } },
  banners: { lastEnd: null, ...banners, cool: { R3: null, R4: null, ...(banners.cool || {}) } },
  ...(names ? { names } : {}),
});

// tabs: [{id, url, incognito}] open in a session the worker has run in already (its start
// re-injects nothing), regular ones in window 1 and incognito ones in window 2; sync, local
// and session: what storage holds when the worker starts.
function setup({ tabs = [{ id: 1, url: START }], sync = {}, local = {}, session = {} } = {}) {
  const clock = createClock();
  const chrome = createChrome({ clock });
  Object.assign(chrome._.storage.sync, plain(sync));
  Object.assign(chrome._.storage.local, plain(local));
  Object.assign(chrome._.storage.session, { meta: { startedAt: 0, incognitoReset: false } }, plain(session));
  chrome._.addWindow({ id: 1, incognito: false, type: 'normal', state: 'normal' });
  if (tabs.some((t) => t.incognito)) chrome._.addWindow({ id: 2, incognito: true, type: 'normal', state: 'normal' });
  for (const t of tabs) {
    chrome._.addTab({ id: t.id, windowId: t.incognito ? 2 : 1, active: false, incognito: Boolean(t.incognito), url: t.url });
  }
  const sent = [];
  chrome._.onTabMessage((tabId, msg) => {
    sent.push(plain({ tabId, msg }));
    if (msg.type === 'GET_INPUT_STATE') return { inputSeen: false };
    if (msg.type === 'GET_PAGE_STATE') {
      return msg.op === 'snapshot' ? { ok: true } : { readyState: 'complete', cover: { covered: false, layerKey: null }, locked: false };
    }
    return undefined;
  });
  const bg = loadBackground({ chrome, clock });
  bg.get('CJState').now = clock.now;
  let documents = 0;
  const tops = new Map();
  const h = {
    clock,
    chrome,
    bg,
    ready: () => bg.get('CJState').ready,
    async emit(event, ...args) {
      await chrome._.emit(event, ...args);
      await flush();
    },
    // A message through background.js's listener (from the full page unless said); resolves with its reply.
    async message(msg, sender = FULL) {
      const reply = await chrome._.emit('runtime.onMessage', msg, sender);
      await flush();
      return plain(reply);
    },
    // The full page's list, for a regular or an incognito context.
    detail: (incognito) => h.message({ type: 'GET_PAUSES', incognito, detail: true }),
    // The full page's "Forget Cookie Jar's history".
    forget: () => h.message({ type: 'FORGET_HISTORY' }),
    // A new document commits in the tab's top frame at url, and finishes loading unless complete is false.
    async commit(tabId, url, { transition = 'link', complete = true } = {}) {
      const documentId = `D${++documents}`;
      chrome._.addTab({ ...chrome._.tabs.get(tabId), url });
      chrome._.setFrames(tabId, [{ frameId: 0, parentFrameId: -1, documentId, url, documentLifecycle: 'active' }]);
      tops.set(tabId, documentId);
      const frame = { tabId, frameId: 0, parentFrameId: -1, documentId, url, documentLifecycle: 'active', frameType: 'outermost_frame' };
      await h.emit('webNavigation.onCommitted', { ...frame, transitionType: transition, transitionQualifiers: [], timeStamp: 0 });
      if (complete) await h.emit('webNavigation.onCompleted', { ...frame, timeStamp: 0 });
    },
    // The person reloads the tab's page.
    reload: (tabId) => h.commit(tabId, chrome._.tabs.get(tabId).url, { transition: 'reload' }),
    // A top-level navigation of the tab fails with the redirect limit.
    error: (tabId, url) => h.emit('webNavigation.onErrorOccurred', {
      tabId, frameId: 0, parentFrameId: -1, url, error: REDIRECTS, documentLifecycle: 'active', frameType: 'outermost_frame', timeStamp: 0,
    }),
    // The tab's top document, as a message's sender: content.js or the engine there.
    sender(tabId) {
      const tab = plain(chrome._.tabs.get(tabId));
      return { tab, frameId: 0, documentId: tops.get(tabId), url: tab.url, documentLifecycle: 'active' };
    },
    // The engine in the tab's top document finds a banner, and Cookie Jar sends it optOut.
    async optOut(tabId) {
      const s = h.sender(tabId);
      await h.message({ type: 'init', url: s.url }, s);
      await h.message({ type: 'popupFound', cmp: 'cwarn', url: s.url }, s);
      assert.ok(sent.some((m) => m.tabId === tabId && m.msg.type === 'optOut'), 'optOut was sent');
    },
    // content.js reports a call in the tab's top document.
    live: (tabId) => h.message({ type: 'LIVE_STATE', active: true, kinds: ['media'], display: false }, h.sender(tabId)),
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
    cookieNames: () => chrome._.cookies.map((c) => c.name).sort(),
    // BUILD_REPORT for the tab, from the popup: the site and the names included.
    build: (tabId) => h.message({ type: 'BUILD_REPORT', tabId, includeSite: true, includeNames: true, whatHappened: '' }, POPUP),
    autoPauses: () => plain(chrome._.storage.local.autoPauses),
    record: async (tabId) => plain(await bg.get('CJTabs').getTab(tabId)),
    // Everything storage holds now, by area.
    storage: () => plain(chrome._.storage),
    // The toolbar badge texts set for the tab so far, in order.
    badges: (tabId) => chrome._.calls.filter((c) => c.api === 'action.setBadgeText' && c.args[0].tabId === tabId).map((c) => c.args[0].text),
  };
  return h;
}

// What storage holds, less the keys Forget removes.
function withoutForgotten(storage) {
  const areas = plain(storage);
  for (const [area, keys] of Object.entries(FORGOTTEN)) for (const key of keys) delete areas[area][key];
  return areas;
}

// The keys of FORGOTTEN storage holds, by area.
function forgottenHeld(storage) {
  return Object.fromEntries(Object.entries(FORGOTTEN).map(([area, keys]) => [area, keys.filter((key) => Object.hasOwn(storage[area], key))]));
}

// Resolves with the promise's value, or rejects when it has not settled within ms of real time.
function within(promise, ms, what) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what}: no answer within ${ms} ms`)), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

test('GET_PAUSES detail: one entry per site with every reason, expiry, holds, banners-off and the not-synced marks', async () => {
  const since = T0 - DAY;
  const h = setup({
    tabs: [{ id: 1, url: START }, { id: 2, url: START }],
    sync: { pausedSites: ['you.test', 'both.test'], bannersOffSites: ['banners.test', 'both.test'] },
    local: {
      unsyncedPauses: ['unsynced.test'],
      unsyncedBannersOff: ['offline.test'],
      autoPauses: {
        'auto.test': { standDown: { reason: 'auto-reloads', since, until: since + WEEK } },
        'both.test': { banners: { reason: 'auto-banner-loop', since, until: null, repeat: true } },
        'brief.test': { standDown: { reason: 'auto-redirect-loop', since, until: T0 + HOUR } },
      },
      breakage: { 'both.test': record(since, { banners: { lastEnd: since - DAY }, names: ['_fbp', 'ajs_x'] }) },
    },
  });
  await h.ready();
  // A sign-in holds held.test in tab 1; tab 2 is in a call on call.test.
  await h.commit(1, signIn('held.test'));
  await h.commit(2, 'https://call.test/meet');
  await h.live(2);
  const { holds } = plain(await h.bg.get('CJHolds').current(false));
  assert.ok(holds['held.test'], 'the sign-in holds held.test');

  assert.deepEqual(await h.detail(false), {
    sites: [
      { ...NOTHING, site: 'auto.test', auto: [{ kind: 'standDown', reason: 'auto-reloads', until: since + WEEK, repeat: false }] },
      { ...NOTHING, site: 'banners.test', bannersOff: true },
      {
        ...NOTHING, site: 'both.test', you: true, bannersOff: true,
        auto: [{ kind: 'banners', reason: 'auto-banner-loop', until: null, repeat: true }], names: ['_fbp', 'ajs_x'],
      },
      { ...NOTHING, site: 'brief.test', auto: [{ kind: 'standDown', reason: 'auto-redirect-loop', until: T0 + HOUR, repeat: false }] },
      { ...NOTHING, site: 'call.test', holds: [{ kind: 'live', until: null }] },
      { ...NOTHING, site: 'held.test', holds: [{ kind: 'signin', until: holds['held.test'].until }] },
      { ...NOTHING, site: 'offline.test', bannersOff: true, bannersSynced: false },
      { ...NOTHING, site: 'unsynced.test', you: true, synced: false },
      { ...NOTHING, site: 'you.test', you: true },
    ],
  });
  // Without detail, the reply is Phase 1's; a content script gets no reply at all.
  assert.deepEqual(await h.message({ type: 'GET_PAUSES', incognito: false }), { sites: ['both.test', 'unsynced.test', 'you.test'], unsynced: ['unsynced.test'] });
  assert.equal(await h.message({ type: 'GET_PAUSES', incognito: false, detail: true }, h.sender(1)), undefined);
  assert.equal(await h.message({ type: 'GET_PAUSES', incognito: false }, h.sender(1)), undefined);

  // Two hours on: brief.test's pause has run out and no tab relies on it, the sign-in hold has
  // ended, and the call, heard from no more, has ended too. They leave the list.
  await h.clock.advance(2 * HOUR);
  assert.deepEqual((await h.detail(false)).sites.map((entry) => entry.site),
    ['auto.test', 'banners.test', 'both.test', 'offline.test', 'unsynced.test', 'you.test']);
});

test('an incognito caller sees only incognito records; a regular caller sees none of them', async () => {
  const since = T0 - DAY;
  const h = setup({
    tabs: [{ id: 1, url: START }, { id: 2, url: START }, { id: 3, url: START, incognito: true }, { id: 4, url: START, incognito: true }],
    sync: { pausedSites: ['regular.test', 'lifted.test'], bannersOffSites: ['rbanners.test'] },
    local: { autoPauses: { 'rauto.test': { standDown: { reason: 'auto-reloads', since, until: since + WEEK } } } },
    session: {
      incognitoPauses: ['ipaused.test'],
      // A regular pause resumed in this incognito session.
      incognitoResumes: ['lifted.test'],
      incognitoBannersOff: ['ibanners.test'],
      incognitoAutoPauses: { 'iauto.test': { standDown: { reason: 'auto-redirect-loop', since, until: null, repeat: true } } },
      incognitoBreakage: { 'iauto.test': record(since, { standDown: { lastEnd: since - DAY }, names: ['_fbp'] }) },
    },
  });
  await h.ready();
  // A sign-in and a call in each context.
  await h.commit(1, signIn('rheld.test'));
  await h.commit(2, 'https://rcall.test/meet');
  await h.live(2);
  await h.commit(3, signIn('iheld.test'));
  await h.commit(4, 'https://icall.test/meet');
  await h.live(4);

  const regular = await h.detail(false);
  assert.deepEqual(regular.sites.map((entry) => entry.site),
    ['lifted.test', 'rauto.test', 'rbanners.test', 'rcall.test', 'regular.test', 'rheld.test']);
  for (const word of ['iauto', 'ibanners', 'icall', 'iheld', 'ipaused', '_fbp']) {
    assert.equal(JSON.stringify(regular).includes(word), false, `nothing of incognito's ${word} reaches a regular caller`);
  }

  // The incognito store's own records, and the person's regular choices that hold there (as a
  // page in incognito finds them): not the regular store's automatic pause, sign-in or call,
  // nor the pause lifted for this session.
  const incognito = await h.detail(true);
  assert.deepEqual(incognito.sites.map((entry) => entry.site),
    ['iauto.test', 'ibanners.test', 'icall.test', 'iheld.test', 'ipaused.test', 'rbanners.test', 'regular.test']);
  const entry = (site) => incognito.sites.find((e) => e.site === site);
  assert.deepEqual(entry('iauto.test'), {
    ...NOTHING, site: 'iauto.test', auto: [{ kind: 'standDown', reason: 'auto-redirect-loop', until: null, repeat: true }], names: ['_fbp'],
  });
  assert.deepEqual(entry('ipaused.test'), { ...NOTHING, site: 'ipaused.test', you: true });
  assert.deepEqual(entry('ibanners.test'), { ...NOTHING, site: 'ibanners.test', bannersOff: true });
  assert.deepEqual(entry('icall.test').holds, [{ kind: 'live', until: null }]);
  assert.deepEqual(entry('iheld.test').holds.map((hold) => hold.kind), ['signin']);
});

test('FORGET_HISTORY clears stats, diagnostics, automatic pauses, breakage and answered records, and keeps pauses, rules and banners-off sites', async () => {
  const since = T0 - DAY;
  const h = setup({
    tabs: [{ id: 1, url: START }, { id: 2, url: START, incognito: true }],
    sync: {
      preferences: { mode: 'simple' },
      customRules: { domains: [{ domain: 'rule.test', overrides: { tracking: true } }], maxAgeDays: 30, blockedPatterns: ['_ga*'] },
      pausedSites: ['kept.test'],
      pausedDomains: ['www.legacy.test'],
      bannersOffSites: ['off.test'],
    },
    local: {
      unsyncedPauses: ['unsynced.test'],
      unsyncedBannersOff: ['offline.test'],
      notices: { firstOpen: 'shown' },
      autoPauses: { 'auto.test': { standDown: { reason: 'auto-reloads', since, until: since + WEEK } } },
      breakage: { 'auto.test': record(since) },
      answered: { 'answered.test': { platform: 'cwarn', at: since } },
    },
    session: {
      incognitoPauses: ['ikept.test'],
      incognitoBannersOff: ['ioff.test'],
      incognitoAutoPauses: { 'iauto.test': { banners: { reason: 'auto-banner-loop', since, until: since + WEEK } } },
      incognitoBreakage: { 'iauto.test': record(since) },
      incognitoAnswered: { 'ianswered.test': { platform: 'cwarn', at: since } },
      reportDraft: { text: 'Site: a.test', at: T0, incognito: false },
    },
  });
  await h.ready();
  // Tab 1 visits a.test, where Cookie Jar answers a banner and deletes a tracker: the stats,
  // the tab's diagnostics and what breakage keeps of the tabs and the store are written.
  await h.commit(1, A_URL);
  await h.optOut(1);
  await h.deleted([cookie('_fbp', '.a.test')]);
  await h.clock.advance(5 * SEC);
  const S = h.bg.get('CookieJarStats');
  h.chrome._.storage.session.incognitoStats = plain(S.addAll(S.empty(h.clock.now()), [{ category: 'tracking', site: 'i.test' }], h.clock.now()));
  assert.deepEqual(forgottenHeld(h.storage()), FORGOTTEN, 'every key Forget removes is there before it');
  const kept = withoutForgotten(h.storage());

  assert.deepEqual(await h.forget(), FORGOTTEN_REPLY);
  assert.deepEqual(forgottenHeld(h.storage()), { local: [], session: [] });
  assert.deepEqual(withoutForgotten(h.storage()), kept, 'the person\'s choices and the open tabs\' state stay as they were');
  // Nothing comes back once the writes that were waiting would have come.
  await h.clock.advance(10 * SEC);
  assert.deepEqual(forgottenHeld(h.storage()), { local: [], session: [] });

  // Only Cookie Jar's own pages may ask: a content script's Forget gets no reply, and removes nothing.
  h.chrome._.storage.local.stats = plain(S.add(S.empty(h.clock.now()), { category: 'tracking', site: B }, h.clock.now()));
  assert.equal(await h.message({ type: 'FORGET_HISTORY' }, h.sender(1)), undefined);
  assert.ok(h.chrome._.storage.local.stats, 'nothing removed');
});

test('GET_PAUSES lists names only for a site marked breaks repeatedly; FORGET_HISTORY leaves none in local or session storage', async () => {
  const since = T0 - DAY;
  const h = setup({
    tabs: [{ id: 1, url: START }, { id: 2, url: START, incognito: true }],
    local: {
      // A record whose names outlived its mark: its pause is no repeat.
      autoPauses: { 'stale.test': { standDown: { reason: 'auto-reloads', since, until: since + WEEK } } },
      breakage: { 'stale.test': record(since, { names: ['_stale'] }) },
    },
    session: {
      incognitoAutoPauses: { 'iauto.test': { standDown: { reason: 'auto-redirect-loop', since, until: null, repeat: true } } },
      incognitoBreakage: { 'iauto.test': record(since, { standDown: { lastEnd: since - DAY }, names: ['_incognito_name'] }) },
    },
  });
  await h.ready();
  const entryOf = async (site, incognito = false) => (await h.detail(incognito)).sites.find((entry) => entry.site === site);
  // A's first trip keeps no names.
  await h.commit(1, A_URL);
  await h.deleted(trackers('.a.test', 'a', 12));
  await h.error(1, A_URL);
  assert.equal((await entryOf(A)).auto[0].repeat, false);
  assert.equal('names' in await entryOf(A), false, 'a first trip lists no names');
  assert.equal('names' in await entryOf('stale.test'), false, 'a site not marked breaks repeatedly lists none');

  // It runs out; within 30 days A breaks again: a repeat, which keeps the last 10 names.
  const first = h.autoPauses()[A].standDown;
  await h.clock.advance(first.until - h.clock.now());
  await h.commit(1, A_NEXT);
  await h.clock.advance(DAY);
  const names = trackers('.a.test', 'b', 12).map((c) => c.name);
  await h.deleted(trackers('.a.test', 'b', 12));
  await h.error(1, A_NEXT);
  assert.deepEqual((await entryOf(A)).auto, [{ kind: 'standDown', reason: 'auto-redirect-loop', until: null, repeat: true }]);
  assert.deepEqual((await entryOf(A)).names, names.slice(2));
  assert.deepEqual((await entryOf('iauto.test', true)).names, ['_incognito_name']);

  assert.deepEqual(await h.forget(), FORGOTTEN_REPLY);
  await h.clock.advance(10 * SEC);
  const stored = JSON.stringify([h.storage().local, h.storage().session]);
  for (const name of [...trackers('.a.test', 'a', 12).map((c) => c.name), ...names, '_stale', '_incognito_name']) {
    assert.equal(stored.includes(name), false, `no ${name} in local or session storage`);
  }
  assert.deepEqual((await h.detail(false)).sites, []);
  assert.deepEqual((await h.detail(true)).sites, []);
});

test('FORGET_HISTORY takes the trip mark off open tabs once its writer task is done, and their badges follow; a page that needs a reload keeps its mark', async () => {
  const h = setup({ tabs: [{ id: 1, url: START }, { id: 2, url: START }] });
  await h.ready();
  // R1 in tab 1: an optOut, then three reloads within 20 s.
  await h.commit(1, A_URL);
  await h.optOut(1);
  for (let i = 0; i < 3; i += 1) {
    await h.clock.advance(2 * SEC);
    await h.reload(1);
  }
  assert.equal(h.autoPauses()[A].standDown.reason, 'auto-reloads');
  assert.equal((await h.record(1)).mark, '!');
  assert.equal(h.badges(1).at(-1), '!');
  // Tab 2's page still has 1.1.2's traces: it needs a reload, and shows the mark for that.
  await h.commit(2, B_URL);
  await h.message({ type: 'CONTENT_READY', legacyTraces: true }, h.sender(2));
  assert.equal((await h.record(2)).mark, '!');

  assert.deepEqual(await h.forget(), FORGOTTEN_REPLY);
  assert.equal((await h.record(1)).mark, null, 'the trip mark is gone');
  assert.equal(h.badges(1).at(-1), '', 'the badge shows the count again');
  const tab2 = await h.record(2);
  assert.deepEqual([tab2.mark, tab2.needsReload], ['!', true], 'the reload mark stays');
});

// task-22-additions item 1.
test('a deletion buffered just before Forget is not written back after it', async () => {
  const h = setup();
  await h.ready();
  await h.commit(1, A_URL);
  // A tracker is set, and deleted 5 s later: its count and its name in the tab's diagnostics
  // wait 5 s for their writes.
  await h.deleted([cookie('_fbp', '.a.test')]);
  assert.deepEqual(h.cookieNames(), []);
  assert.equal(h.storage().local.stats, undefined, 'the count waits');
  assert.equal(h.storage().session.diagnostics, undefined, 'the name waits');

  assert.deepEqual(await h.forget(), FORGOTTEN_REPLY);
  await h.clock.advance(10 * SEC);
  const { local, session } = h.storage();
  assert.equal(local.stats, undefined, 'no count written back');
  assert.equal(session.diagnostics, undefined, 'no diagnostics written back');
  assert.equal(session.breakageRecent, undefined, 'no deletion written back');
  assert.equal(JSON.stringify([local, session]).includes('_fbp'), false, 'no name anywhere');
});

// task-22-additions item 2.
test('after a trip and Forget, neither breakageTabs nor breakageRecent is in session storage, and a new loop builds its evidence from nothing', async () => {
  const h = setup({ tabs: [{ id: 1, url: START }, { id: 2, url: START }] });
  await h.ready();
  // R2(a) in tab 1: a tracker deleted on A, then the redirect limit.
  await h.commit(1, A_URL);
  await h.deleted([cookie('_fbp', '.a.test')]);
  await h.error(1, A_URL);
  assert.equal(h.autoPauses()[A].standDown.reason, 'auto-redirect-loop');
  // R1 in tab 2, two thirds of the way: an optOut on B, and two reloads.
  await h.commit(2, B_URL);
  await h.optOut(2);
  for (let i = 0; i < 2; i += 1) {
    await h.clock.advance(2 * SEC);
    await h.reload(2);
  }
  // A's tracker is set again: what breakage knows of the deletions is written as it comes.
  await h.deleted([cookie('_fbp', '.a.test')]);
  const { session } = h.storage();
  assert.ok(session.breakageTabs && session.breakageRecent, 'both are stored before Forget');

  assert.deepEqual(await h.forget(), FORGOTTEN_REPLY);
  assert.equal(h.storage().session.breakageTabs, undefined);
  assert.equal(h.storage().session.breakageRecent, undefined);
  // Nothing from before Forget counts: B's third reload, and the redirect limit on A, with no
  // deletion on A since, pause nothing.
  await h.clock.advance(2 * SEC);
  await h.reload(2);
  await h.error(1, A_URL);
  assert.deepEqual(h.autoPauses() || {}, {});
  // A new loop builds its own evidence: a deletion on A now, then the redirect limit. It is a
  // first trip (7 days), as no record of the site is left.
  await h.deleted([cookie('_fbp', '.a.test')]);
  const at = h.clock.now();
  await h.error(1, A_URL);
  assert.deepEqual(h.autoPauses()[A], { standDown: { reason: 'auto-redirect-loop', since: at, until: at + WEEK } });
});

// task-22-additions item 2: CJBreakage.clear() forgets each tab's first URL too (firstUrls).
test('a navigation under way across Forget has its redirect loop judged by the reported URL alone', async () => {
  const h = setup();
  await h.ready();
  const start = (url) => h.emit('webNavigation.onBeforeNavigate', {
    tabId: 1, frameId: 0, parentFrameId: -1, url, frameType: 'outermost_frame', documentLifecycle: 'active', timeStamp: 0,
  });
  await h.commit(1, A_URL);
  // Tab 1 goes on to A's next page, and Forget comes while that navigation is under way.
  await start(A_NEXT);
  assert.deepEqual(await h.forget(), FORGOTTEN_REPLY);
  // A tracker of a.test is set; it goes once the navigation's 30 s hold on A's deletions has
  // lapsed. Then the loop ends at a redirect to b.test: the first URL from before Forget is
  // forgotten, so only b.test is judged, and nothing pauses.
  await h.setCookie(cookie('_fbp', '.a.test'));
  await h.clock.advance(35 * SEC);
  assert.deepEqual(h.cookieNames(), []);
  await h.error(1, B_URL);
  assert.equal(h.autoPauses(), undefined);
  // The same navigation started after Forget has its first URL judged too: A pauses.
  await start(A_NEXT);
  const at = h.clock.now();
  await h.error(1, B_URL);
  assert.deepEqual(h.autoPauses(), { [A]: { standDown: { reason: 'auto-redirect-loop', since: at, until: at + WEEK } } });
});

// task-22-additions item 2, at its edge: a drain that trips just before Forget's writer task.
test('a trip taken in just before Forget carries nothing out after it: no pause, mark or report event', async () => {
  const h = setup();
  await h.ready();
  await h.commit(1, A_URL);
  await h.deleted([cookie('_fbp', '.a.test')]);
  // The redirect limit, and Forget at once: its writer task comes right behind the drain that
  // trips, so it starts before the trip's effects would run.
  const tripped = h.bg.get('CJBreakage').onErrorOccurred({
    tabId: 1, frameId: 0, parentFrameId: -1, url: A_URL, error: REDIRECTS, documentLifecycle: 'active', frameType: 'outermost_frame', timeStamp: 0,
  });
  const forgot = h.forget();
  assert.deepEqual(plain(await tripped), [null], 'the trip is forgotten');
  assert.deepEqual(await forgot, FORGOTTEN_REPLY);
  assert.equal(h.autoPauses(), undefined);
  assert.equal((await h.record(1)).mark, null);
  const diagnostics = (await h.build(1)).fields.diagnostics;
  assert.equal(diagnostics.includes('auto-pause'), false, diagnostics);
  assert.equal(diagnostics.includes('_fbp'), false, diagnostics);
});

// task-22-additions item 3.
test('Forget leaves session visits as they are, and takes session reportDraft', async () => {
  const h = setup();
  await h.ready();
  // Tab 1's visit of a.test begins; the person sends a report about it privately, and the
  // draft waits for the contact form.
  await h.commit(1, A_URL);
  const fields = { title: 'Broken site: a.test', site: A, version: '1', whatHappened: 'It broke', diagnostics: 'Events: none' };
  assert.deepEqual(await h.message({ type: 'OPEN_REPORT', tabId: 1, route: 'private', fields }, POPUP), { ok: true });
  const visits = h.storage().session.visits;
  assert.ok(visits && visits.regular && visits.regular[A], 'the visit is stored');
  assert.ok(h.storage().session.reportDraft, 'the draft is stored');

  assert.deepEqual(await h.forget(), FORGOTTEN_REPLY);
  assert.deepEqual(h.storage().session.visits, visits);
  assert.equal(h.storage().session.reportDraft, undefined);
  assert.equal(await h.message({ type: 'TAKE_REPORT_DRAFT' }), null);
});

// task-22-additions item 4.
test('a stats batch waiting for its 5 s write just before Forget stores nothing after it, and Forget replies', async () => {
  const h = setup();
  await h.ready();
  const CJStats = h.bg.get('CJStats');
  // A batch waits for its 5 s; Forget comes first.
  CJStats.add('0', [{ category: 'tracking', site: A }]);
  assert.deepEqual(await within(h.forget(), 2000, 'FORGET_HISTORY'), FORGOTTEN_REPLY);
  await h.clock.advance(10 * SEC);
  assert.equal(h.storage().local.stats, undefined, 'the waiting batch stores nothing');

  // A batch whose 5 s have come while the writer was busy, its write queued behind Forget's task.
  let release;
  const busy = new Promise((resolve) => { release = resolve; });
  h.bg.get('CJState').writer.run(() => busy);
  CJStats.add('0', [{ category: 'tracking', site: B }]);
  const reply = h.chrome._.emit('runtime.onMessage', { type: 'FORGET_HISTORY' }, FULL);
  await flush();
  await h.clock.advance(5 * SEC);
  release();
  assert.deepEqual(plain(await within(reply, 2000, 'FORGET_HISTORY')), FORGOTTEN_REPLY);
  await h.clock.advance(10 * SEC);
  assert.equal(h.storage().local.stats, undefined, 'the write queued behind Forget stores nothing');

  // Counts after Forget are counted as before.
  CJStats.add('0', [{ category: 'tracking', site: A }]);
  await h.clock.advance(5 * SEC);
  assert.ok(h.storage().local.stats, 'a later count is stored');
});

// task-22-additions item 5.
test('after Forget, a report built for a tab has no event, count or name recorded before it, and no draft can be taken', async () => {
  const h = setup();
  await h.ready();
  // Tab 1 on a.test: the engine answers a banner, and two trackers go.
  await h.commit(1, A_URL);
  await h.optOut(1);
  await h.deleted([cookie('_fbp', '.a.test'), cookie('IDE', '.a.test')]);
  const before = (await h.build(1)).fields.diagnostics;
  for (const text of ['engine cwarn opt-out', 'Deleted cookies in the last 10 minutes: 2', '_fbp', 'IDE']) {
    assert.ok(before.includes(text), `${text} before Forget: ${before}`);
  }
  const fields = { title: 'Broken site: a.test', site: A, version: '1', whatHappened: 'It broke', diagnostics: before };
  assert.deepEqual(await h.message({ type: 'OPEN_REPORT', tabId: 1, route: 'private', fields }, POPUP), { ok: true });

  assert.deepEqual(await h.forget(), FORGOTTEN_REPLY);
  // The tab is still on a.test: its report shows only the state now.
  assert.equal((await h.build(1)).fields.diagnostics, [
    'Events (time since the first):',
    '+0s mode simple, auto-reject on, policy active',
    'Deleted cookies in the last 10 minutes: none',
    'Cookie names: none',
  ].join('\n'));
  assert.equal(await h.message({ type: 'TAKE_REPORT_DRAFT' }), null);
  await h.clock.advance(10 * SEC);
  assert.equal(h.storage().session.diagnostics, undefined, 'nothing from before Forget is written back');
  assert.equal(h.storage().session.reportDraft, undefined);
});
