// Cookie deletion, driven through background.js's listeners against the chrome stub
// and the fake clock: a cookie the rule would delete waits in the queue, is read
// again and re-checked when it is due, is removed by its exact URL, store and
// partition, and counts only once Chrome no longer has it. Pauses, local sites,
// unknown tabs and the sign-in list hold cookies back, at queueing and at the re-check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadBackground, loadScripts, ROOT } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';

// Cookie Jar's popup page, as a message's sender: only the extension's own pages are answered (CJMessages.handle).
const POPUP = { url: 'chrome-extension://cookiejar-test/popup/popup.html' };

// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => structuredClone(value);
// Lets every queued promise chain finish.
const flush = () => new Promise((resolve) => setImmediate(resolve));
// The session of a worker that has run already: its start re-injects nothing, and finds
// session visits, so it sweeps no analytics ID. As with its other records of a tab, a tab's
// visit (CJVisits, which visits.test.js tests) starts at its next commit: until then a site's
// analytics IDs go as any tracker does.
const RUNNING = { meta: { startedAt: 1, incognitoReset: false }, visits: { regular: {}, incognito: {} } };
// An expiry (seconds) far beyond the fake clock.
const FAR = 1_800_000_000;
const P_TOP = { hasCrossSiteAncestor: true, topLevelSite: 'https://top.com' };

// A cookie as chrome.cookies reports it.
const cookie = (name, domain, extra = {}) => ({
  name, value: '1', domain, path: '/', secure: false, httpOnly: false, hostOnly: !domain.startsWith('.'),
  session: false, expirationDate: FAR, sameSite: 'lax', storeId: '0', ...extra,
});

const sameCookie = (a, b) => a.name === b.name && a.domain === b.domain && a.path === b.path && a.storeId === b.storeId
  && ((a.partitionKey && a.partitionKey.topLevelSite) || null) === ((b.partitionKey && b.partitionKey.topLevelSite) || null);

// tabs: [{id, url, incognito, frames}]; sync, local, session: what storage holds at the
// start; cookies: what the cookie stores hold; prepare(chrome) runs just before the worker loads.
function setup({
  tabs = [{ id: 1, url: 'https://shop.com/' }], sync = {}, local = {}, session = {}, cookies = [], prepare = () => {},
} = {}) {
  const clock = createClock();
  // The timers pending on the fake clock.
  const pending = new Set();
  const { setTimeout: set, clearTimeout: clear } = clock;
  clock.setTimeout = (fn, ms, ...args) => {
    const id = set(() => { pending.delete(id); fn(...args); }, ms);
    pending.add(id);
    return id;
  };
  clock.clearTimeout = (id) => { pending.delete(id); clear(id); };

  const chrome = createChrome({ clock });
  Object.assign(chrome._.storage.sync, plain(sync));
  Object.assign(chrome._.storage.local, plain(local));
  Object.assign(chrome._.storage.session, plain(RUNNING), plain(session));
  chrome._.addWindow({ id: 1, incognito: false });
  if (tabs.some((t) => t.incognito)) chrome._.addWindow({ id: 2, incognito: true });
  for (const t of tabs) {
    chrome._.addTab({ id: t.id, windowId: t.incognito ? 2 : 1, active: false, incognito: Boolean(t.incognito), url: t.url });
    if (t.frames) chrome._.setFrames(t.id, t.frames);
  }
  chrome._.setCookies(cookies);
  prepare(chrome);
  const bg = loadBackground({ chrome, clock });
  bg.get('CJState').now = clock.now;
  const calls = (api) => chrome._.calls.filter((c) => c.api === api).map((c) => plain(c.args));
  return {
    clock,
    chrome,
    bg,
    calls,
    get CJCookies() { return bg.get('CJCookies'); },
    ready: () => bg.get('CJState').ready,
    timers: () => pending.size,
    // A page sets a cookie: the store holds it (in place of the one it replaces), then
    // cookies.onChanged reports it.
    async set(c) {
      const i = chrome._.cookies.findIndex((x) => sameCookie(x, c));
      if (i >= 0) chrome._.cookies.splice(i, 1);
      chrome._.cookies.push(plain(c));
      await chrome._.emit('cookies.onChanged', { removed: false, cookie: plain(c), cause: 'explicit' });
      await flush();
    },
    async emit(event, ...args) {
      await chrome._.emit(event, ...args);
      await flush();
    },
    // A popup message through background.js's listener; resolves with its reply.
    async message(msg) {
      const reply = await chrome._.emit('runtime.onMessage', msg, POPUP);
      await flush();
      return plain(reply);
    },
    removals: () => calls('cookies.remove').map(([details]) => details),
    left: () => chrome._.cookies.map((c) => `${c.name}@${c.domain}:${c.storeId}`).sort(),
    badges: (tabId) => chrome._.calls.filter((c) => c.api === 'action.setBadgeText' && c.args[0].tabId === tabId)
      .map((c) => c.args[0].text),
    // The local stats as stored (CJStats writes them 5 s after a count): today's day,
    // {total, byCategory}, with today's sites (bySite); null when none are stored.
    counted() {
      const stats = plain(chrome._.storage.local.stats);
      return stats ? { ...stats.days[bg.get('CookieJarStats').dateKey(clock.now())], bySite: stats.today.bySite } : null;
    },
  };
}

// webNavigation details for tab tabId's outermost frame.
const navigation = (tabId, url, extra = {}) => ({
  tabId, frameId: 0, parentFrameId: -1, url, documentLifecycle: 'active', frameType: 'outermost_frame', timeStamp: 0, ...extra,
});

test('removal targets the cookie exactly', async () => {
  // __Host-sid {secure:true, path:'/', domain:'shop.com'} -> remove url 'https://shop.com/'
  // partitioned {partitionKey:{topLevelSite:'https://top.com'}} -> remove called with that partitionKey and storeId '1' for incognito
  // __Host-sid itself is in the floor (necessary), so no rule deletes it; a tracker of the
  // same shape shows the URL its removal takes.
  const h = setup({ tabs: [{ id: 1, url: 'https://shop.com/' }, { id: 2, url: 'https://top.com/', incognito: true }] });
  await h.set(cookie('__Host-sid', 'shop.com', { secure: true }));
  await h.set(cookie('_fbp', 'shop.com', { secure: true }));
  await h.set(cookie('_ga', '.shop.com', { path: '/app' }));
  await h.set(cookie('_fbp', 'widget.net', { secure: true, sameSite: 'no_restriction', storeId: '1', partitionKey: P_TOP }));
  await h.clock.advance(4999);
  assert.deepEqual(h.removals(), [], 'nothing before the 5 s grace');
  await h.clock.advance(1);
  const exact = [
    { url: 'https://shop.com/', name: '_fbp', storeId: '0' },
    { url: 'http://shop.com/app', name: '_ga', storeId: '0' },
    { url: 'https://widget.net/', name: '_fbp', storeId: '1', partitionKey: P_TOP },
  ];
  assert.deepEqual(h.removals(), exact);
  // Each is read again before its removal, with the same details. Then the cookies of
  // that name its URL carries are read from every partition, before the removal (what it
  // takes) and once more after it (what is gone).
  assert.deepEqual(h.calls('cookies.get').map(([details]) => details), exact);
  const reach = exact.map(({ url, name, storeId }) => ({ url, name, storeId, partitionKey: {} }));
  assert.deepEqual(h.calls('cookies.getAll').map(([details]) => details), reach.flatMap((d) => [d, d]));
  assert.deepEqual(h.left(), ['__Host-sid@shop.com:0']);
});

test('counts only a confirmed deletion', async () => {
  // stub remove resolves details but cookie stays -> nothing counted, in the stats or on the badge
  const h = setup();
  h.chrome._.onCookieRemove((details) => details); // Chrome's answer, but the cookie stays
  await h.set(cookie('_fbp', '.shop.com'));
  await h.clock.advance(5000);
  assert.equal(h.removals().length, 1, 'the removal was asked for');
  assert.deepEqual(h.badges(1), [], 'nothing counted');
  assert.equal(h.bg.get('CJTabs').blockedCount(1), 0);
  await h.clock.advance(5000);
  assert.equal(h.chrome._.storage.local.stats, undefined, 'nothing in the stats');

  // Chrome removes it this time: counted, in today's stats.
  h.chrome._.onCookieRemove(null);
  await h.set(cookie('_fbp', '.shop.com', { value: '2' }));
  await h.clock.advance(5000);
  assert.deepEqual(h.badges(1), ['1']);
  await h.clock.advance(5000); // the stats write
  assert.deepEqual(h.counted(), { total: 1, byCategory: { tracking: 1 }, bySite: { 'shop.com': 1 } });
});

test('a held cookie is not deleted at its re-check (paused site, unknown tab, sign-in list)', async () => {
  // Each: _fbp on shop.com is queued while nothing holds it, then held before its 5 s are up.
  const holds = {
    'paused site': (h) => h.chrome.storage.sync.set({ pausedSites: ['shop.com'] }),
    'unknown tab': (h) => h.bg.get('CJTabs').updateTab(1, (tab) => Object.assign(tab, {
      topUrl: 'https://shop.com/', topSite: 'shop.com', unknown: true,
    })),
    // The sign-in list is fixed, so here shop.com joins it while its cookie waits. It is
    // asked with the cookie's domain, the leading dot stripped (CookieJarPolicy.cookieHeld).
    'sign-in list': (h) => h.signin.add('shop.com'),
  };
  for (const [label, hold] of Object.entries(holds)) {
    const h = setup();
    const list = h.bg.get('CookieJarSigninList');
    const protects = list.protectsCookieDomain;
    h.signin = new Set();
    h.asked = [];
    list.protectsCookieDomain = (domain) => { h.asked.push(domain); return h.signin.has(domain) || protects(domain); };
    await h.set(cookie('_fbp', '.shop.com'));
    await h.clock.advance(2000);
    await hold(h);
    await h.clock.advance(3000);
    assert.equal(h.calls('cookies.get').length, 1, `${label}: it was read again`);
    assert.deepEqual(h.removals(), [], label);
    assert.deepEqual(h.left(), ['_fbp@.shop.com:0'], label);
    assert.deepEqual(h.asked, ['shop.com', 'shop.com'], `${label}: at queueing and at the re-check, without the dot`);
  }

  // The real list: a cookie on a sign-in provider's domain, or on its parent domain, is
  // held from the start. A leading dot does not lose the hold.
  const h = setup({ tabs: [{ id: 1, url: 'https://accounts.google.com/' }] });
  await h.set(cookie('_fbp', '.accounts.google.com'));
  await h.set(cookie('_gcl_au', '.google.com'));
  await h.set(cookie('_fbp', '.login.microsoftonline.com'));
  await h.clock.advance(60000);
  assert.deepEqual(h.removals(), []);
  assert.equal(h.left().length, 3);
});

// Each: _fbp on shop.com is queued under the defaults, then allowed before its 5 s are up.
const ALLOW = {
  // The popup's toggle, then APPLY_PREFS: optional cookies allowed.
  'by the preferences': (h) => h.chrome.storage.sync.set({ preferences: { mode: 'simple', simple: { optional: true } } }),
  // The site's chip: tracking allowed on shop.com.
  'by the site\'s chip': (h) => h.chrome.storage.sync.set({
    customRules: { domains: [{ domain: 'shop.com', overrides: { tracking: true } }], maxAgeDays: null, blockedPatterns: [] },
  }),
};
for (const [label, allowIt] of Object.entries(ALLOW)) {
  test(`a cookie allowed during its grace is not deleted: ${label}`, async () => {
    const h = setup();
    await h.set(cookie('_fbp', '.shop.com'));
    await h.clock.advance(2000);
    await allowIt(h);
    await h.clock.advance(3000);
    assert.deepEqual(h.removals(), [], 'not removed');
    assert.equal(h.calls('cookies.get').length, 1, 'it was read again');
    assert.deepEqual(h.left(), ['_fbp@.shop.com:0']);
    assert.deepEqual(h.badges(1), [], 'nothing counted');
    await h.clock.advance(5000);
    assert.equal(h.chrome._.storage.local.stats, undefined, 'nothing in the stats');
  });
}

test('a cookie gone before its time is neither removed nor counted', async () => {
  const h = setup();
  await h.set(cookie('_fbp', '.shop.com'));
  await h.clock.advance(2000);
  h.chrome._.cookies.splice(0); // the site removed it itself
  await h.clock.advance(3000);
  assert.equal(h.calls('cookies.get').length, 1, 'it was read again');
  assert.deepEqual(h.removals(), []);
  assert.deepEqual(h.badges(1), [], 'nothing counted');
  assert.equal(h.bg.get('CJTabs').blockedCount(1), 0);
  await h.clock.advance(5000);
  assert.equal(h.chrome._.storage.local.stats, undefined, 'nothing in the stats');
});

// cookies.remove takes every cookie of that name the URL carries (Chromium 149), so a
// removal goes ahead only when each of them may go.
test('a removal that would take a held sibling is skipped, whichever of the two is read first', async () => {
  const h0 = setup();
  const list = h0.bg.get('CookieJarSigninList');
  assert.equal(list.protectsCookieDomain('google.com'), true, 'accounts.google.com is on the sign-in list');
  assert.equal(list.protectsCookieDomain('www.google.com'), false);
  // Only www.google.com's _ga is queued; the sign-in list holds .google.com's. A request
  // to www.google.com carries both; of two in one partition, the one set first is read first.
  const pairs = {
    'www.google.com then .google.com': [cookie('_ga', 'www.google.com'), cookie('_ga', '.google.com')],
    '.google.com then www.google.com': [cookie('_ga', '.google.com'), cookie('_ga', 'www.google.com')],
    // A partitioned removal takes the unpartitioned cookie of that name too.
    'partitioned www.google.com, then .google.com': [
      cookie('_ga', 'www.google.com', { secure: true, sameSite: 'no_restriction', partitionKey: P_TOP }),
      cookie('_ga', '.google.com'),
    ],
  };
  for (const [label, pair] of Object.entries(pairs)) {
    const h = setup({ tabs: [{ id: 1, url: 'https://www.google.com/' }] });
    for (const c of pair) await h.set(c);
    await h.clock.advance(60000);
    assert.deepEqual(h.removals(), [], label);
    assert.deepEqual(h.left(), ['_ga@.google.com:0', '_ga@www.google.com:0'], label);
    assert.deepEqual(h.badges(1), [], `${label}: nothing counted`);
    assert.equal(h.chrome._.storage.local.stats, undefined, `${label}: nothing in the stats`);
  }
});

test('one removal that takes deletable siblings counts each of them once', async () => {
  const h = setup({ tabs: [{ id: 1, url: 'https://www.shop.com/' }, { id: 2, url: 'https://shop.com/' }] });
  // Queued first, so removed first: a request to http://www.shop.com/ carries both.
  await h.set(cookie('_fbp', 'www.shop.com'));
  await h.set(cookie('_fbp', '.shop.com', { value: '2' }));
  await h.clock.advance(5000);
  assert.deepEqual(h.removals(), [{ url: 'http://www.shop.com/', name: '_fbp', storeId: '0' }]);
  assert.deepEqual(h.left(), []);
  const CJTabs = h.bg.get('CJTabs');
  assert.deepEqual([CJTabs.blockedCount(1), CJTabs.blockedCount(2)], [2, 2], "both are shop.com's: each of its tabs shows both");
  await h.clock.advance(5000); // the stats write
  assert.deepEqual(h.counted(), { total: 2, byCategory: { tracking: 2 }, bySite: { 'shop.com': 2 } }, 'each in the stats, under its own site');
  // .shop.com's own item came due in the same batch and found nothing: no second count.
  await h.clock.advance(60000);
  assert.equal(h.removals().length, 1);
  assert.equal(h.counted().total, 2);
});

// One way to delete a site's cookies (task-18-rulings-1, ruling 1): Reset calls
// clearSiteCookies(site, storeId); Choose again adds {only}, which limits what it deletes.
test("clearSiteCookies with only deletes just the site's cookies only names, partitions included, as Reset's deletions; without it, every cookie of the site", async () => {
  const P_SHOP = { hasCrossSiteAncestor: true, topLevelSite: 'https://shop.com' };
  const P_OTHER = { hasCrossSiteAncestor: true, topLevelSite: 'https://other.com' };
  const cross = { secure: true, sameSite: 'no_restriction' };
  const h = setup({
    tabs: [{ id: 1, url: 'https://www.shop.com/' }],
    cookies: [
      cookie('OptanonConsent', '.shop.com'),
      cookie('cc_cookie', 'www.shop.com', { path: '/app' }),
      cookie('euconsent-v2', 'cmp.net', { ...cross, partitionKey: P_SHOP }),
      cookie('sid', 'shop.com'),
      cookie('_fbp', '.shop.com'),
      // A request to http://www.shop.com/ carries both.
      cookie('_ga', 'www.shop.com'),
      cookie('_ga', '.shop.com'),
      // Named, but its removal would take the widget's own of that name too.
      cookie('CONSENT', 'video.net', { ...cross, partitionKey: P_SHOP }),
      cookie('CONSENT', 'video.net', cross),
      // Named, but in the other store, another site's, and partitioned under another site.
      cookie('OptanonConsent', '.shop.com', { storeId: '1' }),
      cookie('OptanonConsent', '.other.com'),
      cookie('euconsent-v2', 'cmp.net', { ...cross, partitionKey: P_OTHER }),
    ],
  });
  await h.ready();
  const breakage = h.bg.get('CJBreakage');
  const cookieEvent = breakage.cookieEvent;
  const events = [];
  breakage.cookieEvent = (...args) => { events.push(plain(args)); return cookieEvent(...args); };
  const named = new Set(['OptanonConsent', 'cc_cookie', 'euconsent-v2', 'CONSENT']);
  const elsewhere = ['CONSENT@video.net:0', 'CONSENT@video.net:0', 'OptanonConsent@.other.com:0', 'OptanonConsent@.shop.com:1', 'euconsent-v2@cmp.net:0'];

  assert.equal(await h.CJCookies.clearSiteCookies('shop.com', '0', { only: (c) => named.has(c.name) }), 3);
  assert.deepEqual(h.left(), [...elsewhere, '_fbp@.shop.com:0', '_ga@.shop.com:0', '_ga@www.shop.com:0', 'sid@shop.com:0'].sort());
  // Each deletion reaches the breakage rules as a Reset's does; nothing is counted on a badge or in the stats.
  assert.deepEqual(events, [
    ['0', 'shop.com', 'OptanonConsent', 'deleted', 'reset'], ['0', 'shop.com', 'cc_cookie', 'deleted', 'reset'],
    ['0', 'cmp.net', 'euconsent-v2', 'deleted', 'reset'],
  ]);
  assert.deepEqual(h.badges(1), []);
  await h.clock.advance(5000);
  assert.equal(h.chrome._.storage.local.stats, undefined);

  // A removal that would take a cookie only leaves out is skipped: www.shop.com's _ga is
  // named, and its removal would take .shop.com's too.
  assert.equal(await h.CJCookies.clearSiteCookies('shop.com', '0', { only: (c) => c.domain === 'www.shop.com' }), 0);
  assert.equal(h.left().length, 9);

  // Without only, every cookie of the site goes, as for Reset, but for the one whose removal
  // would take another site's.
  events.length = 0;
  assert.equal(await h.CJCookies.clearSiteCookies('shop.com', '0'), 4);
  assert.deepEqual(h.left(), elsewhere);
  assert.deepEqual(events.map(([, site, name]) => `${name}@${site}`), ['sid@shop.com', '_fbp@shop.com', '_ga@shop.com', '_ga@shop.com']);
});

test('a pause queued before a batch starts holds the site\'s cookies, even behind a slow write', async () => {
  const h = setup();
  await h.set(cookie('_fbp', '.shop.com'));
  await h.clock.advance(4000);
  let release;
  h.bg.get('CJState').writer.run(() => new Promise((resolve) => { release = resolve; })); // a slow write
  const paused = h.bg.get('CJMessages').handle({ type: 'PAUSE_SITE', tabId: 1 }, POPUP); // queued behind it
  await h.clock.advance(1000); // the batch starts while the pause waits
  release();
  assert.deepEqual(plain(await paused), { site: 'shop.com', synced: true });
  await flush();
  assert.equal(h.calls('cookies.get').length, 1, 'it was read again, after the pause');
  assert.deepEqual(h.removals(), []);
  assert.deepEqual(h.left(), ['_fbp@.shop.com:0']);
});

test('incognito deletions are not written to local storage', async () => {
  const h = setup({ tabs: [{ id: 1, url: 'https://shop.com/' }, { id: 2, url: 'https://shop.com/', incognito: true }] });
  await h.ready();
  const diskWrites = () => h.chrome._.calls.filter((c) => /^storage\.(local|sync)\.(set|remove|clear)$/.test(c.api)).length;
  const before = diskWrites();
  await h.set(cookie('_fbp', '.shop.com', { storeId: '1' }));
  await h.clock.advance(5000);
  assert.deepEqual(h.removals(), [{ url: 'http://shop.com/', name: '_fbp', storeId: '1' }]);
  assert.deepEqual([h.badges(2), h.badges(1)], [['1'], []], 'counted on the incognito tab');
  await h.clock.advance(5000); // the stats write
  assert.equal(h.chrome._.storage.local.stats, undefined);
  assert.equal(diskWrites(), before, 'nothing written to disk');
  assert.deepEqual(plain(h.chrome._.storage.session.incognitoStats.today.bySite), { 'shop.com': 1 }, 'counted in session storage only');

  // A regular deletion counts the same way, on the regular tab, and in the local stats.
  await h.set(cookie('_fbp', '.shop.com'));
  await h.clock.advance(5000);
  assert.deepEqual([h.badges(1), h.badges(2)], [['1'], ['1']]);
  await h.clock.advance(5000);
  assert.deepEqual(h.counted(), { total: 1, byCategory: { tracking: 1 }, bySite: { 'shop.com': 1 } });
});

test('GET_COOKIES carries no values', async () => {
  const h = setup({
    tabs: [{ id: 2, url: 'https://shop.com/cart', incognito: true }],
    cookies: [
      cookie('sid', 'shop.com', { value: 'secret', storeId: '1' }),
      cookie('_fbp', '.shop.com', { value: 'secret', storeId: '1' }),
      cookie('w', 'shop.com', { value: 'secret', storeId: '1', secure: true, partitionKey: P_TOP }),
      cookie('regular', 'shop.com', { value: 'secret', storeId: '0' }),
    ],
  });
  const { cookies } = await h.message({ type: 'GET_COOKIES', url: 'https://shop.com/cart', tabId: 2 });
  assert.deepEqual(cookies.map((c) => c.name).sort(), ['_fbp', 'sid', 'w'], "the tab's store, every partition");
  for (const c of cookies) assert.equal('value' in c, false, c.name);
  assert.equal(cookies.find((c) => c.name === '_fbp').classification.category, 'tracking');
  assert.deepEqual(h.calls('cookies.getAll'), [[{ url: 'https://shop.com/cart', storeId: '1', partitionKey: {} }]]);

  // A message without a tab reads the regular store.
  const regular = await h.message({ type: 'GET_COOKIES', url: 'https://shop.com/cart' });
  assert.deepEqual(regular.cookies.map((c) => c.name), ['regular']);
  assert.equal('value' in regular.cookies[0], false);
});

test('DELETE_COOKIE and DELETE_CATEGORY no longer exist', async () => {
  const h = setup({ cookies: [cookie('_fbp', '.shop.com')] });
  await h.ready();
  const M = h.bg.get('CJMessages');
  const unknown = await M.handle({ type: 'NOT_A_MESSAGE' }, {});
  assert.equal(await M.handle({ type: 'DELETE_COOKIE', cookie: cookie('_fbp', '.shop.com') }, {}), unknown);
  assert.equal(await M.handle({ type: 'DELETE_CATEGORY', url: 'https://shop.com/', category: 'tracking' }, {}), unknown);
  assert.equal(M.TYPES.has('DELETE_COOKIE') || M.TYPES.has('DELETE_CATEGORY'), false);
  assert.equal(await h.message({ type: 'DELETE_CATEGORY', url: 'https://shop.com/', category: 'tracking' }), undefined, 'no reply');
  await h.clock.advance(60000);
  assert.deepEqual(h.removals(), []);
  assert.deepEqual(h.left(), ['_fbp@.shop.com:0']);
});

test("APPLY_PREFS and a page load queue the tab's cookies, from its own store and every partition", async () => {
  const P_SELF = { hasCrossSiteAncestor: false, topLevelSite: 'https://shop.com' };
  const h = setup({
    tabs: [{ id: 2, url: 'https://shop.com/', incognito: true }],
    cookies: [
      cookie('_fbp', '.shop.com', { storeId: '1' }),
      cookie('_ga', 'shop.com', { storeId: '1', secure: true, partitionKey: P_SELF }),
      cookie('lang', '.shop.com', { storeId: '1' }),
      cookie('_fbp', '.shop.com', { storeId: '0' }),
    ],
  });
  assert.deepEqual(await h.message({ type: 'APPLY_PREFS', url: 'https://shop.com/', tabId: 2 }), { ok: true });
  assert.deepEqual(h.calls('cookies.getAll'), [[{ url: 'https://shop.com/', storeId: '1', partitionKey: {} }]]);
  await h.clock.advance(4999);
  assert.deepEqual(h.removals(), [], 'they wait 5 s too');
  await h.clock.advance(1);
  assert.deepEqual(h.removals(), [
    { url: 'http://shop.com/', name: '_fbp', storeId: '1' },
    { url: 'https://shop.com/', name: '_ga', storeId: '1', partitionKey: P_SELF },
  ]);
  assert.deepEqual(h.left(), ['_fbp@.shop.com:0', 'lang@.shop.com:1']);
  assert.equal(h.bg.get('CJTabs').blockedCount(2), 2, 'both counted, the partitioned one too');

  // A page that finishes loading applies them the same way.
  await h.emit('tabs.onUpdated', 2, { status: 'complete' }, { id: 2, incognito: true, url: 'https://shop.com/next' });
  assert.deepEqual(h.calls('cookies.getAll').at(-1), [{ url: 'https://shop.com/next', storeId: '1', partitionKey: {} }]);

  // A sign-in page's cookies are never read, whichever way they would be applied.
  const reads = h.calls('cookies.getAll').length;
  await h.emit('tabs.onUpdated', 2, { status: 'complete' }, { id: 2, incognito: true, url: 'https://accounts.google.com/' });
  assert.deepEqual(await h.message({ type: 'APPLY_PREFS', url: 'https://accounts.google.com/', tabId: 2 }), { ok: true });
  assert.equal(h.calls('cookies.getAll').length, reads);
});

test('a top-level navigation holds back deletions for its sites until it commits, 30 s at most', async () => {
  const h = setup({ tabs: [{ id: 1, url: 'https://shop.com/' }, { id: 2, url: 'https://news.org/' }] });
  await h.emit('webNavigation.onBeforeNavigate', navigation(1, 'https://idp.com/login'));
  await h.set(cookie('_fbp', '.shop.com')); // the tab's site
  await h.set(cookie('_fbp', '.idp.com')); // the site it is going to
  await h.set(cookie('_fbp', '.news.org')); // another site: not held back
  await h.clock.advance(5000);
  assert.deepEqual(h.removals().map((d) => d.url), ['http://news.org/']);
  await h.clock.advance(5000);
  assert.equal(h.removals().length, 1, 'still navigating at 10 s');
  await h.emit('webNavigation.onCommitted', navigation(1, 'https://idp.com/login', {
    documentId: 'IDP', transitionType: 'link', transitionQualifiers: [],
  }));
  await h.clock.advance(0);
  assert.deepEqual(h.removals().map((d) => d.url), ['http://news.org/', 'http://shop.com/', 'http://idp.com/'], 'released at once');

  // A navigation that never ends holds them 30 s at most.
  await h.emit('webNavigation.onBeforeNavigate', navigation(1, 'https://idp.com/next'));
  await h.set(cookie('_gcl_au', '.idp.com'));
  await h.clock.advance(29999);
  assert.equal(h.removals().length, 3);
  await h.clock.advance(1);
  assert.equal(h.removals().length, 4);
});

test('a failed navigation ends it too; sub-frames and prerenders are not the person\'s navigation', async () => {
  const h = setup();
  await h.emit('webNavigation.onBeforeNavigate', navigation(1, 'https://shop.com/ad', { frameId: 3, parentFrameId: 0, frameType: 'sub_frame' }));
  await h.emit('webNavigation.onBeforeNavigate', navigation(1, 'https://shop.com/next', { frameId: 9, documentLifecycle: 'prerender' }));
  await h.set(cookie('_fbp', '.shop.com'));
  await h.clock.advance(5000);
  assert.equal(h.removals().length, 1, 'neither held it back');

  await h.emit('webNavigation.onBeforeNavigate', navigation(1, 'https://shop.com/next'));
  await h.set(cookie('_fbp', '.shop.com'));
  // A prerender's commit, or a sub-frame's error, does not end the tab's navigation.
  await h.emit('webNavigation.onCommitted', navigation(1, 'https://shop.com/pre', {
    frameId: 9, documentId: 'PRE', documentLifecycle: 'prerender', transitionType: 'link', transitionQualifiers: [],
  }));
  await h.emit('webNavigation.onErrorOccurred', navigation(1, 'https://shop.com/ad', { frameId: 3, parentFrameId: 0, error: 'net::ERR_ABORTED' }));
  await h.clock.advance(6000);
  assert.equal(h.removals().length, 1, 'still held back');
  await h.emit('webNavigation.onErrorOccurred', navigation(1, 'https://shop.com/next', { error: 'net::ERR_ABORTED' }));
  await h.clock.advance(0);
  assert.equal(h.removals().length, 2);
});

test('a navigation that ends before its tab is read holds nothing back', async () => {
  const h = setup();
  await h.ready();
  // The commit arrives while the start of the navigation still reads the tab.
  const begin = h.chrome._.emit('webNavigation.onBeforeNavigate', navigation(1, 'https://idp.com/login'));
  const end = h.chrome._.emit('webNavigation.onCommitted', navigation(1, 'https://idp.com/login', {
    documentId: 'IDP', transitionType: 'link', transitionQualifiers: [],
  }));
  await Promise.all([begin, end]);
  await h.set(cookie('_fbp', '.idp.com'));
  await h.clock.advance(5000);
  assert.equal(h.removals().length, 1);
});

test('a late error for a navigation another has replaced ends nothing', async () => {
  const h = setup({ tabs: [{ id: 7, url: 'https://home.org/' }] });
  await h.emit('webNavigation.onBeforeNavigate', navigation(7, 'https://a.com/'));
  await h.emit('webNavigation.onBeforeNavigate', navigation(7, 'https://b.com/'));
  await h.emit('webNavigation.onErrorOccurred', navigation(7, 'https://a.com/', { error: 'net::ERR_ABORTED' }));
  await h.set(cookie('_fbp', '.b.com'));
  await h.clock.advance(6000);
  assert.deepEqual(h.removals(), [], 'b.com is still held back');
  await h.emit('webNavigation.onErrorOccurred', navigation(7, 'https://b.com/', { error: 'net::ERR_FAILED' }));
  await h.clock.advance(0);
  assert.deepEqual(h.removals().map((d) => d.url), ['http://b.com/'], 'released once b.com\'s own navigation fails');
});

test('a tab that closes, or that another replaces, holds nothing back', async () => {
  const h = setup({ tabs: [{ id: 7, url: 'https://home.org/' }, { id: 8, url: 'https://home.net/' }] });
  await h.emit('webNavigation.onBeforeNavigate', navigation(7, 'https://a.com/'));
  await h.emit('webNavigation.onBeforeNavigate', navigation(8, 'https://b.com/'));
  await h.set(cookie('_fbp', '.a.com'));
  await h.set(cookie('_fbp', '.b.com'));
  await h.emit('tabs.onRemoved', 7, { windowId: 1, isWindowClosing: false });
  await h.emit('webNavigation.onTabReplaced', { replacedTabId: 8, tabId: 9, timeStamp: 0 });
  await h.clock.advance(5000);
  assert.deepEqual(h.removals().map((d) => d.url), ['http://a.com/', 'http://b.com/']);
});

// The stats write (CJStats) has a timer of its own, 5 s after the first deletion it counts,
// and so does the write of the tab's report diagnostics (CJReport).
test('one timer: set for the next item due, none while nothing waits', async () => {
  const h = setup();
  await h.ready();
  assert.equal(h.timers(), 0);
  await h.set(cookie('_fbp', '.shop.com'));
  await h.clock.advance(1000);
  await h.set(cookie('_gcl_au', '.shop.com'));
  await h.set(cookie('lang', '.shop.com')); // kept: never queued
  assert.equal(h.timers(), 1);
  await h.clock.advance(4000);
  assert.deepEqual(h.removals().map((d) => d.name), ['_fbp']);
  assert.equal(h.timers(), 3, "for _gcl_au, and the stats and diagnostics writes _fbp's deletion waits for");
  await h.clock.advance(1000);
  assert.deepEqual(h.removals().map((d) => d.name), ['_fbp', '_gcl_au']);
  assert.equal(h.timers(), 2, 'the stats and diagnostics writes alone');
  await h.clock.advance(4000);
  assert.equal(h.counted().total, 2);
  assert.equal(h.timers(), 0);
});

// A tab record (CJTabs) whose top page is on topSite, with the sites of its frames.
const recordOn = (topSite, frameSites = [topSite]) => ({
  incognito: false, topDocumentId: 'D', topUrl: `https://${topSite}/`, topSite, topCommittedAt: 0, frameSites,
  unknown: false, needsReload: false, mark: null, inflight: null, seenTopDocs: ['D'], docs: {},
});

test("a deletion counts on each tab of its store whose top site, or one of whose frame sites, is the cookie's site", async () => {
  const h = setup({
    tabs: [
      { id: 1, url: 'https://www.shop.com/' }, { id: 2, url: 'https://shop.com/cart' },
      { id: 3, url: 'https://othershop.com/' }, { id: 4, url: 'https://shop.com/', incognito: true },
      { id: 5, url: 'https://news.org/' }, { id: 6, url: 'https://blog.org/' },
      // Chrome shows a shop.com URL the tab has not committed yet: it still shows elsewhere.net.
      { id: 7, url: 'https://shop.com/' },
    ],
    session: {
      tabs: {
        1: recordOn('shop.com'), 3: recordOn('othershop.com'), 5: recordOn('news.org', ['news.org', 'tracker.net']),
        6: recordOn('blog.org'), 7: recordOn('elsewhere.net'),
      }, // tabs 2 and 4 have no record: their URL's site is their top site
    },
  });
  const ids = [1, 2, 3, 4, 5, 6, 7];
  const counts = () => ids.map((id) => h.bg.get('CJTabs').blockedCount(id));
  await h.set(cookie('_fbp', '.shop.com'));
  await h.clock.advance(5000);
  assert.deepEqual(counts(), [1, 1, 0, 0, 0, 0, 0], "on the site's tabs, in its own store");
  await h.set(cookie('_gcl_au', 'cdn.shop.com')); // host-only, on a host no tab shows
  await h.clock.advance(5000);
  assert.deepEqual(counts(), [2, 2, 0, 0, 0, 0, 0], "a host-only cookie: its site's tabs too");
  await h.set(cookie('_fbp', '.tracker.net'));
  await h.clock.advance(5000);
  assert.deepEqual(counts(), [2, 2, 0, 0, 1, 0, 0], 'a frame site: the tab whose frame shows it, and no other');
  await h.set(cookie('_fbp', '.shop.com', { storeId: '1' }));
  await h.clock.advance(5000);
  assert.deepEqual(counts(), [2, 2, 0, 1, 1, 0, 0], 'an incognito cookie: incognito tabs only');
  assert.deepEqual(ids.map((id) => h.badges(id)), [['1', '2'], ['1', '2'], [], ['1'], ['1'], [], []]);
  // The popup's "N blocked" shows the same counts.
  const shown = [];
  for (const tabId of ids) shown.push((await h.message({ type: 'GET_TAB_BLOCKED_COUNT', tabId })).count);
  assert.deepEqual(shown, [2, 2, 0, 1, 1, 0, 0]);
});

test("a sub-frame's commit makes its site's deletions count on that tab, and on no other", async () => {
  const h = setup({ tabs: [{ id: 1, url: 'https://shop.com/' }, { id: 2, url: 'https://news.org/' }] });
  const committed = { transitionType: 'link', transitionQualifiers: [] };
  await h.emit('webNavigation.onCommitted', navigation(1, 'https://shop.com/', { documentId: 'SHOP', ...committed }));
  await h.emit('webNavigation.onCommitted', navigation(2, 'https://news.org/', { documentId: 'NEWS', ...committed }));
  await h.emit('webNavigation.onCommitted', navigation(1, 'https://ads.tracker.net/f', {
    frameId: 3, parentFrameId: 0, documentId: 'AD', frameType: 'sub_frame', transitionType: 'auto_subframe', transitionQualifiers: [],
  }));
  await h.set(cookie('_fbp', '.tracker.net'));
  await h.clock.advance(5000);
  assert.deepEqual(h.removals().map((d) => d.url), ['http://tracker.net/']);
  const CJTabs = h.bg.get('CJTabs');
  assert.deepEqual([CJTabs.blockedCount(1), CJTabs.blockedCount(2)], [1, 0]);
  assert.deepEqual([h.badges(1), h.badges(2)], [['1'], []]);
});

test('20 deletions for one tab in the same tick make one badge refresh, with the final count', async () => {
  const h = setup({ tabs: [{ id: 1, url: 'https://shop.com/' }, { id: 2, url: 'https://www.shop.com/' }] });
  for (let i = 0; i < 20; i++) await h.set(cookie(`_ga_${i}`, '.shop.com'));
  await h.clock.advance(5000);
  assert.equal(h.removals().length, 20);
  assert.deepEqual([h.badges(1), h.badges(2)], [['20'], ['20']], 'one refresh on each tab it counts on');
  assert.equal(h.bg.get('CJTabs').blockedCount(1), 20);
});

test('a badge refresh asked for while one is pending joins it', async () => {
  const h = setup({ tabs: [{ id: 1, url: 'https://shop.com/' }, { id: 2, url: 'https://www.shop.com/' }] });
  await h.ready();
  const writer = h.bg.get('CJState').writer;
  // Each refresh asked for (CJTabs.addBlocked queues a badge refresh on the writer).
  const CJTabs = h.bg.get('CJTabs');
  const addBlocked = CJTabs.addBlocked;
  const asked = [];
  CJTabs.addBlocked = (tabId, n) => { asked.push([tabId, n]); return addBlocked(tabId, n); };
  let busy = null;
  let release;
  // Chrome removes the cookie; the first removal also leaves the writer busy, so the
  // refresh the batch's first deletion asks for on a tab stays pending, and every later
  // deletion on that tab joins it.
  h.chrome._.onCookieRemove((details) => {
    busy = busy || writer.run(() => new Promise((resolve) => { release = resolve; }));
    h.chrome._.setCookies(h.chrome._.cookies.filter((c) => c.name !== details.name));
    return details;
  });
  await h.set(cookie('_ga_1', '.shop.com'));
  await h.set(cookie('_ga_2', '.shop.com'));
  await h.set(cookie('_gcl_au', 'shop.com')); // host-only, and still shop.com's: both tabs
  await h.clock.advance(5000); // one batch
  assert.equal(h.removals().length, 3);
  assert.deepEqual([h.badges(1), h.badges(2)], [[], []], 'pending behind the busy writer');
  release();
  await flush();
  assert.deepEqual(asked, [[1, 3], [2, 3]], 'one refresh asked for per tab');
  assert.deepEqual([h.badges(1), h.badges(2)], [['3'], ['3']], 'one refresh per tab, with the final count');
});

test('siblings that come due 1 ms apart while the writer is busy are counted once each', async () => {
  const h = setup({ tabs: [{ id: 1, url: 'https://www.shop.com/' }] });
  await h.set(cookie('_fbp', 'www.shop.com'));
  await h.clock.advance(1);
  await h.set(cookie('_fbp', '.shop.com', { value: '2' }));
  let release;
  h.bg.get('CJState').writer.run(() => new Promise((resolve) => { release = resolve; })); // e.g. a page load's writes
  await h.clock.advance(5000); // each comes due, a timer each, while the writer is busy
  release();
  await h.clock.advance(0);
  // www.shop.com's removal takes both; .shop.com's own item then finds nothing.
  assert.equal(h.bg.get('CJTabs').blockedCount(1), 2, "both are shop.com's");
  assert.deepEqual(h.removals().map((d) => d.url), ['http://www.shop.com/']);
  assert.equal(h.calls('cookies.get').length, 2, 'the .shop.com item was read again too');
  assert.deepEqual(h.left(), []);
  await h.clock.advance(60000);
  assert.deepEqual(h.counted(), { total: 2, byCategory: { tracking: 2 }, bySite: { 'shop.com': 2 } }, 'no third count');
  assert.equal(h.bg.get('CJTabs').blockedCount(1), 2);
});

// The site removes the cookie on domain while the batch reads the holds: after the batch
// has read its cookie again, before it reads what the removal would take.
function removedDuringHoldRead(h, domain) {
  const P = h.bg.get('CJPauses');
  const heldState = P.heldState;
  P.heldState = async (storeId) => {
    const held = await heldState(storeId);
    h.chrome._.setCookies(h.chrome._.cookies.filter((c) => c.domain !== domain));
    return held;
  };
}

test('a queued cookie gone between its re-check and its removal is not removed, nor is its sibling', async () => {
  // .shop.com's _fbp is deletable but not queued (it was there before the worker ran, or
  // came without an event). Of the two, cookies.get reads the one set first.
  for (const siblingFirst of [true, false]) {
    const label = siblingFirst ? 'the sibling is read first' : 'the queued cookie is read first';
    const sibling = cookie('_fbp', '.shop.com', { value: '2' });
    const h = setup({ tabs: [{ id: 1, url: 'https://www.shop.com/' }], cookies: siblingFirst ? [sibling] : [] });
    await h.set(cookie('_fbp', 'www.shop.com'));
    if (!siblingFirst) h.chrome._.cookies.push(plain(sibling));
    removedDuringHoldRead(h, 'www.shop.com');
    await h.clock.advance(5000);
    assert.equal(h.calls('cookies.get').length, 1, `${label}: read again`);
    assert.deepEqual(h.removals(), [], label);
    assert.deepEqual(h.left(), ['_fbp@.shop.com:0'], label);
    assert.deepEqual(h.badges(1), [], `${label}: nothing counted`);
    await h.clock.advance(5000);
    assert.equal(h.chrome._.storage.local.stats, undefined, `${label}: nothing in the stats`);
  }
});

test('a queued cookie still there is removed when the older sibling read first is gone', async () => {
  const h = setup({ tabs: [{ id: 1, url: 'https://www.shop.com/' }], cookies: [cookie('_fbp', '.shop.com', { value: '2' })] });
  await h.set(cookie('_fbp', 'www.shop.com'));
  removedDuringHoldRead(h, '.shop.com'); // the sibling
  await h.clock.advance(5000);
  assert.deepEqual(h.removals(), [{ url: 'http://www.shop.com/', name: '_fbp', storeId: '0' }]);
  assert.deepEqual(h.left(), []);
  await h.clock.advance(5000);
  assert.deepEqual(h.counted(), { total: 1, byCategory: { tracking: 1 }, bySite: { 'shop.com': 1 } }, 'only the queued one counts');
});

test('a cookie queued before the next one fails to queue still comes due', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const h = setup({ cookies: [cookie('_fbp', '.shop.com'), cookie('_gcl_au', '.shop.com')] });
  await h.ready();
  const policy = h.bg.get('CookieJarPolicy');
  const cookieHeld = policy.cookieHeld;
  let n = 0;
  policy.cookieHeld = (...args) => {
    if (++n === 2) throw new Error('the hold check failed');
    return cookieHeld(...args);
  };
  await h.message({ type: 'APPLY_PREFS', url: 'https://shop.com/', tabId: 1 });
  policy.cookieHeld = cookieHeld;
  assert.ok(warn.mock.calls.some((c) => /^Cookie Jar: could not apply the preferences/.test(String(c.arguments[0]))));
  assert.equal(h.timers(), 1, 'the timer is set for _fbp');
  await h.clock.advance(5000);
  assert.deepEqual(h.removals().map((d) => d.name), ['_fbp']);
});

test('a batch that fails before its own error handling does not stop the batches after it', async (t) => {
  t.mock.method(console, 'warn', () => {});
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));
  const h = setup();
  await h.ready();
  // The worker's clock fails once, as the first batch starts (process(CJState.now())):
  // a rejection outside process's own try.
  const state = h.bg.get('CJState');
  let failNext = false;
  state.now = () => {
    if (failNext) {
      failNext = false;
      throw new Error('the clock failed');
    }
    return h.clock.now();
  };
  await h.set(cookie('_fbp', '.shop.com'));
  failNext = true;
  await h.clock.advance(5000);
  assert.equal(failNext, false, 'the batch failed');
  assert.deepEqual(h.removals(), []);
  // The next cookie set schedules again: the batches after the failed one run.
  await h.set(cookie('_ga', '.shop.com'));
  await h.clock.advance(5000);
  assert.deepEqual(h.removals().map((d) => d.name), ['_fbp', '_ga']);
  assert.deepEqual(h.left(), []);
  assert.deepEqual(unhandled, [], 'no unhandled rejection');
});

test('a batch reads heldState once per store and compiles the patterns once', async () => {
  const h = setup({
    tabs: [{ id: 1, url: 'https://shop.com/' }, { id: 2, url: 'https://shop.com/', incognito: true }],
    sync: { customRules: { domains: [], maxAgeDays: null, blockedPatterns: ['lan?', 'x_*'] } },
  });
  await h.ready();
  const P = h.bg.get('CJPauses');
  const R = h.bg.get('CookieJarRules');
  const heldState = P.heldState;
  const deleteReason = R.deleteReason;
  const held = [];
  const compiled = [];
  P.heldState = (storeId) => { held.push(storeId); return heldState(storeId); };
  R.deleteReason = (c, prefs, rules, ctx) => { compiled.push(ctx.compiledPatterns); return deleteReason(c, prefs, rules, ctx); };
  for (const name of ['_fbp', '_gcl_au', '_ga', '_gid', 'lang']) await h.set(cookie(name, '.shop.com'));
  for (const name of ['_fbp', 'lang']) await h.set(cookie(name, '.shop.com', { storeId: '1' }));
  held.length = 0;
  compiled.length = 0;
  await h.clock.advance(5000);
  assert.equal(h.removals().length, 7);
  assert.deepEqual(held.sort(), ['0', '1'], 'once per store');
  assert.equal(compiled.length, 7);
  assert.ok(compiled.every((list) => list === compiled[0]) && compiled[0].length === 2, 'one compiled list for the batch');
});

test('stats count batches due together without losing one', async () => {
  // Counted earlier today, by a write before this worker's.
  const S = loadScripts(['utils/stats.js'], {}, ['CookieJarStats']).CookieJarStats;
  const start = createClock().now();
  const earlier = plain(S.addAll(S.empty(start), [{ category: 'tracking', site: 'old.com' }, { category: 'analytics', site: 'shop.com' }], start));
  const h = setup({ local: { stats: earlier } });
  await h.ready();
  await h.set(cookie('_fbp', '.shop.com'));
  await h.clock.advance(1);
  await h.set(cookie('_gcl_au', 'www.shop.com'));
  let release;
  const writer = h.bg.get('CJState').writer;
  writer.run(() => new Promise((resolve) => { release = resolve; })); // the writer is busy
  await h.clock.advance(5100); // both come due, at t + 4999 and t + 5000, a timer each
  release();
  await h.clock.advance(0); // one batch at a time: the second starts once the first is done
  assert.deepEqual(h.removals().map((d) => d.name), ['_fbp', '_gcl_au']);
  // Their stats write waits behind a busy writer too.
  writer.run(() => new Promise((resolve) => { release = resolve; }));
  await h.clock.advance(5000);
  assert.deepEqual(h.counted(), { ...earlier.days[S.dateKey(start)], bySite: earlier.today.bySite }, 'not yet written');
  release();
  await h.clock.advance(0);
  assert.deepEqual(h.counted(), {
    total: 4, byCategory: { tracking: 2, analytics: 1, advertising: 1 }, bySite: { 'old.com': 1, 'shop.com': 3 },
  }, 'each batch counted once, with what was stored');
});

test('the per-site rules are keyed by site at start, written only when that changes them', async () => {
  const legacy = {
    domains: [{ domain: 'www.shop.com', overrides: { tracking: true } }, { domain: 'co.uk', overrides: {} }],
    maxAgeDays: null, blockedPatterns: ['x_*'],
  };
  const migrated = { domains: [{ domain: 'shop.com', overrides: { tracking: true } }], maxAgeDays: null, blockedPatterns: ['x_*'] };
  const h = setup({ sync: { customRules: legacy } });
  await h.ready();
  assert.deepEqual(h.chrome._.storage.sync.customRules, migrated);
  assert.equal(h.calls('storage.sync.set').length, 1);
  // The migrated chip applies to the site's cookies: tracking is allowed on shop.com.
  await h.set(cookie('_fbp', '.shop.com'));
  await h.set(cookie('_gcl_au', '.shop.com'));
  await h.clock.advance(5000);
  assert.deepEqual(h.removals().map((d) => d.name), ['_gcl_au']);

  const clean = setup({ sync: { customRules: migrated } });
  await clean.ready();
  assert.deepEqual(clean.calls('storage.sync.set'), [], 'nothing to change, nothing written');
  const none = setup();
  await none.ready();
  assert.deepEqual(none.calls('storage.sync.set'), [], 'no rules, nothing written');
  // 1.1.2 kept them in local: the start copies them to sync (CJLifecycle.copyLegacyLocal), then keys them by site.
  const local = setup({ local: { customRules: legacy } });
  await local.ready();
  assert.deepEqual(local.chrome._.storage.sync.customRules, migrated);
});

test('a failed write of the migrated rules is logged, and the start goes on', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const legacy = { domains: [{ domain: 'www.shop.com', overrides: { tracking: true } }], maxAgeDays: null, blockedPatterns: [] };
  const h = setup({
    sync: { customRules: legacy }, local: { _originTabUrl: 'https://shop.com/' },
    prepare: (chrome) => { chrome._.syncItemQuota = 20; }, // sync is full
  });
  await h.ready();
  assert.ok(warn.mock.calls.some((c) => /^Cookie Jar: could not migrate the per-site rules/.test(String(c.arguments[0]))));
  assert.deepEqual(h.chrome._.storage.sync.customRules, legacy, 'left as it was');
  assert.equal('_originTabUrl' in h.chrome._.storage.local, false, 'the start went on');
});

test('background.js loads the cookie rule after the scripts it needs (ruling 13)', () => {
  const source = fs.readFileSync(path.join(ROOT, 'background.js'), 'utf8');
  const order = [...source.matchAll(/importScripts\('\.\/([^']+)'\)/g)].map((m) => m[1]);
  const at = (file) => {
    assert.ok(order.includes(file), file);
    return order.indexOf(file);
  };
  for (const needed of ['vendor/tldts/tldts.bundle.js', 'utils/site.js', 'utils/prefs.js', 'utils/cookie-classifier.js']) {
    assert.ok(at(needed) < at('utils/cookie-rules.js'), needed);
  }
  assert.ok(at('utils/deletion-queue.js') < at('worker/cookies.js'));
  assert.ok(at('worker/cookies.js') < at('worker/messages.js') && at('worker/cookies.js') < at('worker/lifecycle.js'));
});
