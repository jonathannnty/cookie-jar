// Visit-scoped analytics IDs (story D8, spec 5.5, CJVisits), driven through background.js's
// listeners against the chrome stub and the fake clock: a site's own analytics IDs (_ga)
// stay while a tab of their store is on the site, each set of them for 24 hours at most.
// They go when the last tab leaves the site (a tab that replaces another on the site keeps
// its visit), and in a sweep at a fresh session's start for sites no tab is on. At the
// site's first cookie set or commit 24 hours or more after its window began, the IDs the
// window kept go once, as a sweep, and the visit goes on with a new 24-hour window that
// keeps the IDs set after (task-20 fix round 1). The person's own rules (a chip, a pattern,
// the age rule) still delete them at once (PC16), and every other cookie the rule deletes
// still goes after its grace. The state is session `visits`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBackground } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';

const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
// An expiry (seconds) far beyond the fake clock, as _ga's two years are.
const FAR = 1_800_000_000;

// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => (value === undefined ? undefined : structuredClone(value));
// Lets every queued promise chain finish; the fake clock's timers wait for advance().
const flush = () => new Promise((resolve) => setImmediate(resolve));

// A session the worker has run in already, with no tab on a web page yet.
const RUNNING = { meta: { startedAt: 1, incognitoReset: false }, visits: { regular: {}, incognito: {} } };
const NO_VISITS = { regular: {}, incognito: {} };

// A cookie as chrome.cookies reports it.
const cookie = (name, domain, extra = {}) => ({
  name, value: '1', domain, path: '/', secure: false, httpOnly: false, hostOnly: !domain.startsWith('.'),
  session: false, expirationDate: FAR, sameSite: 'lax', storeId: '0', ...extra,
});

const sameCookie = (a, b) => a.name === b.name && a.domain === b.domain && a.path === b.path && (a.storeId || '0') === (b.storeId || '0')
  && ((a.partitionKey && a.partitionKey.topLevelSite) || null) === ((b.partitionKey && b.partitionKey.topLevelSite) || null);

// tabs: [{id, url, incognito}] open as the worker starts; session: what session storage holds
// then (RUNNING: a worker has run in it already); sync: the settings; cookies: what the cookie
// stores hold. share: a setup whose browser this worker starts in, as after a restart: its
// storage, tabs, windows, frames and cookies, at its time.
function setup({ tabs = [], session = RUNNING, sync = {}, cookies = [], share = null } = {}) {
  const clock = share ? createClock(share.clock.now()) : createClock();
  const chrome = createChrome({ clock });
  if (share) {
    for (const key of ['storage', 'tabs', 'windows', 'frames', 'cookies']) chrome._[key] = share.chrome._[key];
  } else {
    Object.assign(chrome._.storage.sync, plain(sync));
    Object.assign(chrome._.storage.session, plain(session));
    chrome._.addWindow({ id: 1, incognito: false, type: 'normal' });
    if (tabs.some((t) => t.incognito)) chrome._.addWindow({ id: 2, incognito: true, type: 'normal' });
    for (const t of tabs) chrome._.addTab({ id: t.id, windowId: t.incognito ? 2 : 1, active: false, incognito: Boolean(t.incognito), url: t.url });
    chrome._.setCookies(cookies);
  }
  const bg = loadBackground({ chrome, clock });
  bg.get('CJState').now = clock.now;
  // The deletions the breakage rules hear of (CJBreakage.cookieEvent), as name@site:store
  // source: only a 'real-time' one is a loop's evidence (R2(b)).
  const deletions = [];
  const breakage = bg.get('CJBreakage');
  const cookieEvent = breakage.cookieEvent;
  breakage.cookieEvent = (storeId, site, name, change, source) => {
    if (change === 'deleted') deletions.push(`${name}@${site}:${storeId} ${source}`);
    return cookieEvent(storeId, site, name, change, source);
  };
  let documents = 0;
  const calls = (api) => chrome._.calls.filter((c) => c.api === api).map((c) => plain(c.args));
  const h = {
    clock,
    chrome,
    bg,
    ready: () => bg.get('CJState').ready,
    async emit(event, ...args) {
      await chrome._.emit(event, ...args);
      await flush();
    },
    // The tab's top page becomes url: Chrome's tab and frames show it, and its commit comes
    // (a link, unless qualifiers say otherwise).
    async go(tabId, url, { qualifiers = [] } = {}) {
      const documentId = `D${tabId}-${++documents}`;
      chrome._.addTab({ ...chrome._.tabs.get(tabId), url });
      chrome._.setFrames(tabId, [{ frameId: 0, parentFrameId: -1, documentId, url, documentLifecycle: 'active' }]);
      await h.emit('webNavigation.onCommitted', {
        tabId, frameId: 0, parentFrameId: -1, documentId, url, documentLifecycle: 'active', frameType: 'outermost_frame',
        transitionType: 'link', transitionQualifiers: qualifiers, timeStamp: clock.now(),
      });
    },
    // A new tab, in the incognito window when incognito, whose first page is url.
    async open(tabId, url, { incognito = false } = {}) {
      if (incognito && !chrome._.windows.has(2)) chrome._.addWindow({ id: 2, incognito: true, type: 'normal' });
      chrome._.addTab({ id: tabId, windowId: incognito ? 2 : 1, active: true, incognito, url: '' });
      await h.go(tabId, url);
    },
    // The tab closes.
    async close(tabId) {
      const { windowId } = chrome._.tabs.get(tabId);
      chrome._.tabs.delete(tabId);
      await h.emit('tabs.onRemoved', tabId, { windowId, isWindowClosing: false });
    },
    // Chrome swaps in tab tabId, which loaded url out of sight, for tab replacedTabId, in its
    // window. Its own commit came while it was out of sight, where no tabs.get reads it.
    async replace(replacedTabId, tabId, url) {
      const { windowId, incognito } = chrome._.tabs.get(replacedTabId);
      await h.emit('webNavigation.onCommitted', {
        tabId, frameId: 0, parentFrameId: -1, documentId: `D${tabId}-${++documents}`, url, documentLifecycle: 'active',
        frameType: 'outermost_frame', transitionType: 'link', transitionQualifiers: [], timeStamp: clock.now(),
      });
      chrome._.addTab({ id: tabId, windowId, active: true, incognito, url });
      chrome._.tabs.delete(replacedTabId);
      await h.emit('webNavigation.onTabReplaced', { replacedTabId, tabId, timeStamp: clock.now() });
    },
    // A page sets a cookie: the store holds it (in place of the one it replaces), then
    // cookies.onChanged reports it.
    async set(c) {
      const i = chrome._.cookies.findIndex((x) => sameCookie(x, c));
      if (i >= 0) chrome._.cookies.splice(i, 1);
      chrome._.cookies.push(plain(c));
      await h.emit('cookies.onChanged', { removed: false, cookie: plain(c), cause: 'explicit' });
    },
    // The cookies Chrome still has, as name@domain:store, and |partition when partitioned; sorted.
    left: () => chrome._.cookies.map((c) => `${c.name}@${c.domain}:${c.storeId || '0'}${c.partitionKey ? `|${c.partitionKey.topLevelSite}` : ''}`).sort(),
    removals: () => calls('cookies.remove').map(([details]) => details),
    deletions: () => [...deletions],
    visits: () => plain(chrome._.storage.session.visits),
    // The reads of a site's own cookies in a store (cookies.getAll by domain).
    reads: (site) => calls('cookies.getAll').filter(([d]) => d.domain === site && !('url' in d)).map(([d]) => d.storeId),
    // The reads of a whole store (cookies.getAll by store alone).
    storeReads: () => calls('cookies.getAll').filter(([d]) => Object.keys(d).length === 1 && 'storeId' in d).map(([d]) => d.storeId),
    autoPauses: () => plain(chrome._.storage.local.autoPauses),
    policy: async (tabId) => {
      const { mode, reasons } = plain(await bg.get('CJPolicy').forTab(tabId));
      return { mode, reasons: reasons.map((r) => r.reason) };
    },
  };
  return h;
}

test('D8: a first-party _ga written again while a tab is on the site is not deleted', async () => {
  const h = setup();
  await h.open(1, 'https://www.shop.test/');
  const since = h.clock.now();
  await h.set(cookie('_ga', '.shop.test'));
  await h.set(cookie('_ga_ABC123', '.shop.test'));
  await h.clock.advance(10 * SEC);
  // The page writes them again on every page of the visit, a minute apart, on any of the site's hosts.
  for (const path of ['/a', '/b', '/c']) {
    await h.go(1, `https://shop.test${path}`);
    await h.set(cookie('_ga', '.shop.test', { value: path }));
    await h.set(cookie('_ga_ABC123', '.shop.test', { value: path }));
    await h.clock.advance(MIN);
  }
  assert.deepEqual(h.left(), ['_ga@.shop.test:0', '_ga_ABC123@.shop.test:0']);
  assert.deepEqual(h.removals(), []);
  assert.deepEqual(h.visits(), { regular: { 'shop.test': { since, tabs: [1] } }, incognito: {} });
});

test('D8: it is deleted when the last tab leaves the site', async () => {
  const h = setup();
  await h.open(1, 'https://shop.test/');
  const since = h.clock.now();
  await h.open(2, 'https://www.shop.test/cart');
  await h.open(3, 'https://shop.test/', { incognito: true });
  await h.set(cookie('_ga', '.shop.test'));
  await h.set(cookie('_gid', 'www.shop.test'));
  await h.set(cookie('lang', 'shop.test'));
  await h.set(cookie('_ga', '.shop.test', { storeId: '1' }));
  await h.clock.advance(10 * SEC);
  assert.deepEqual(h.visits(), {
    regular: { 'shop.test': { since, tabs: [1, 2] } }, incognito: { 'shop.test': { since, tabs: [3] } },
  });

  // Tab 1 leaves for another site: tab 2 is still on shop.test, and nothing goes.
  await h.go(1, 'https://news.test/');
  const atNews = h.clock.now();
  await h.clock.advance(10 * SEC);
  assert.deepEqual(h.left(), ['_ga@.shop.test:0', '_ga@.shop.test:1', '_gid@www.shop.test:0', 'lang@shop.test:0']);
  assert.deepEqual(h.reads('shop.test'), [], 'no read while a tab is on the site');

  // Tab 2 closes: the last regular tab has left, and the site's analytics IDs in the regular
  // store go after their grace. The functional cookie stays, and so does the incognito
  // store's _ga, whose tab is still on the site.
  await h.close(2);
  assert.deepEqual(h.reads('shop.test'), ['0']);
  await h.clock.advance(5 * SEC - 1);
  assert.equal(h.left().length, 4, 'their grace');
  await h.clock.advance(1);
  assert.deepEqual(h.left(), ['_ga@.shop.test:1', 'lang@shop.test:0']);
  assert.deepEqual(h.visits(), {
    regular: { 'news.test': { since: atNews, tabs: [1] } }, incognito: { 'shop.test': { since, tabs: [3] } },
  });

  // The last tab leaves for a page that is no web page: its visit ends too.
  await h.set(cookie('_ga', '.news.test'));
  await h.go(1, 'chrome://newtab/');
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.left(), ['_ga@.shop.test:1', 'lang@shop.test:0']);

  // A tab Chrome replaced with one on another site leaves its visit as a closed tab does: the
  // incognito store's _ga goes, and the new tab's site has a visit of its own.
  await h.replace(3, 4, 'https://other.test/');
  const atOther = h.clock.now();
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.left(), ['lang@shop.test:0']);
  assert.deepEqual(h.visits(), { regular: {}, incognito: { 'other.test': { since: atOther, tabs: [4] } } });
});

test('D8: a tab that replaces another on the same site keeps its visit, and nothing is released', async () => {
  const h = setup();
  await h.open(3, 'https://shop.test/');
  const since = h.clock.now();
  await h.set(cookie('_ga', '.shop.test'));
  await h.clock.advance(MIN);
  // Tab 3 was the site's last tab; tab 4, which loaded a page of the site out of sight, takes its place.
  await h.replace(3, 4, 'https://www.shop.test/next');
  await h.clock.advance(10 * SEC);
  assert.deepEqual(h.left(), ['_ga@.shop.test:0']);
  assert.deepEqual(h.reads('shop.test'), [], 'nothing is released');
  assert.deepEqual(h.removals(), []);
  assert.deepEqual(h.visits(), { regular: { 'shop.test': { since, tabs: [4] } }, incognito: {} });

  // It is the visit's tab now: when it closes, the visit ends and the site's _ga goes.
  await h.close(4);
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.left(), []);
  assert.deepEqual(h.visits(), NO_VISITS);
});

test("D8: a tab that replaces another on another site joins that site's visit; the old site is released when no tab is left on it", async () => {
  const h = setup();
  await h.open(1, 'https://shop.test/');
  await h.open(2, 'https://news.test/');
  await h.open(3, 'https://shop.test/cart');
  const since = h.clock.now();
  await h.set(cookie('_ga', '.shop.test'));
  await h.set(cookie('_ga', '.news.test'));
  await h.clock.advance(MIN);

  // Tab 3 is replaced by tab 4, on news.test: it joins news.test's visit, and tab 1 is still on shop.test.
  await h.replace(3, 4, 'https://news.test/story');
  await h.clock.advance(10 * SEC);
  assert.deepEqual(h.left(), ['_ga@.news.test:0', '_ga@.shop.test:0']);
  assert.deepEqual(h.visits().regular, { 'shop.test': { since, tabs: [1] }, 'news.test': { since, tabs: [2, 4] } });

  // Tab 1 is replaced by tab 5, on other.test: that site's visit begins, and shop.test, with no
  // tab left on it, is released.
  await h.replace(1, 5, 'https://other.test/');
  const atOther = h.clock.now();
  assert.deepEqual(h.reads('shop.test'), ['0']);
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.left(), ['_ga@.news.test:0']);
  assert.deepEqual(h.visits().regular, { 'news.test': { since, tabs: [2, 4] }, 'other.test': { since: atOther, tabs: [5] } });

  // A replacing tab Chrome cannot read joins nothing: the replaced tab leaves as a closed one does.
  h.chrome._.tabs.delete(5);
  await h.emit('webNavigation.onTabReplaced', { replacedTabId: 5, tabId: 6, timeStamp: h.clock.now() });
  assert.deepEqual(h.visits().regular, { 'news.test': { since, tabs: [2, 4] } });
  assert.deepEqual(h.reads('other.test'), ['0']);
});

test('D8: after 24 hours with a tab always open, the kept IDs go once, as a sweep, and a new 24-hour window keeps the next ones (injected clock)', async () => {
  const h = setup();
  await h.open(1, 'https://shop.test/');
  await h.open(2, 'https://blog.test/');
  const since = h.clock.now();
  await h.set(cookie('_ga', '.shop.test'));
  await h.set(cookie('_ga', '.blog.test'));

  // A day less a millisecond on, the page writes _ga again: it stays.
  await h.clock.advance(DAY - 1);
  await h.set(cookie('_ga', '.shop.test', { value: '2' }));
  await h.clock.advance(1);
  // The 24 hours are checked as events come: with none, nothing goes, however long, and the
  // window keeps its IDs until the site's next event releases it.
  await h.clock.advance(10 * MIN);
  assert.deepEqual(h.left(), ['_ga@.blog.test:0', '_ga@.shop.test:0']);
  assert.deepEqual(h.reads('shop.test'), []);
  assert.equal(h.bg.get('CJVisits').defers(cookie('_ga', '.shop.test'), 'mode', 'analytics', false), true);

  // The site's next cookie events (a functional cookie, which stays, and _ga, set at once)
  // release the window, once: its analytics IDs go after their grace, once, as a sweep, while
  // its tab is still on the site. The visit goes on with a new window from then.
  await Promise.all([h.set(cookie('lang', 'shop.test')), h.set(cookie('_ga', '.shop.test', { value: '3' }))]);
  const renewed = h.clock.now();
  assert.deepEqual(h.reads('shop.test'), ['0']);
  assert.deepEqual(h.visits().regular['shop.test'], { since: renewed, tabs: [1] }, 'a new window');
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.left(), ['_ga@.blog.test:0', 'lang@shop.test:0']);
  assert.deepEqual(h.deletions(), ['_ga@shop.test:0 sweep']);

  // An ID set after the release is kept again, all through the new window, which is released
  // only once: the site is read again only when the new window has passed its 24 hours.
  await h.set(cookie('_ga', '.shop.test', { value: '4' }));
  await h.set(cookie('lang', 'shop.test', { value: 'fr' }));
  await h.clock.advance(renewed + DAY - 1 - h.clock.now());
  await h.go(1, 'https://shop.test/next');
  await h.set(cookie('_ga', '.shop.test', { value: '4' }));
  assert.deepEqual(h.left(), ['_ga@.blog.test:0', '_ga@.shop.test:0', 'lang@shop.test:0']);
  assert.deepEqual(h.reads('shop.test'), ['0']);
  await h.clock.advance(1);
  await h.set(cookie('_ga', '.shop.test', { value: '4' }));
  const renewedAgain = h.clock.now();
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.left(), ['_ga@.blog.test:0', 'lang@shop.test:0']);
  assert.deepEqual(h.reads('shop.test'), ['0', '0']);
  assert.deepEqual(h.deletions(), ['_ga@shop.test:0 sweep', '_ga@shop.test:0 sweep']);

  // The other site's next commit (a page of the same site) releases its window too. The _ga
  // its page sets then is kept until the last tab leaves the site.
  await h.go(2, 'https://blog.test/next');
  const blogRenewed = h.clock.now();
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.left(), ['lang@shop.test:0']);
  assert.deepEqual(h.visits(), {
    regular: { 'shop.test': { since: renewedAgain, tabs: [1] }, 'blog.test': { since: blogRenewed, tabs: [2] } }, incognito: {},
  });
  await h.set(cookie('_ga', '.blog.test', { value: '2' }));
  await h.clock.advance(MIN);
  assert.deepEqual(h.left(), ['_ga@.blog.test:0', 'lang@shop.test:0']);
  await h.go(2, 'chrome://newtab/');
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.left(), ['lang@shop.test:0']);
  assert.deepEqual(h.deletions(), ['_ga@shop.test:0 sweep', '_ga@shop.test:0 sweep', '_ga@blog.test:0 sweep', '_ga@blog.test:0 sweep']);
  assert.equal(h.removals().length, 4);
});

test("D8: the page's own _ga, written again within the release's grace, goes with the release as a sweep; the next one is kept", async () => {
  const h = setup();
  await h.open(1, 'https://shop.test/');
  await h.set(cookie('_ga', '.shop.test', { value: 'GA1.1.111' }));
  await h.clock.advance(DAY);
  // A page of the site, 24 hours on, releases the window. Google Analytics on that page
  // writes the same _ga again 2 s later, within the release's grace.
  await h.go(1, 'https://shop.test/next');
  await h.clock.advance(2 * SEC);
  await h.set(cookie('_ga', '.shop.test', { value: 'GA1.1.111' }));
  await h.clock.advance(3 * SEC - 1);
  assert.deepEqual(h.left(), ['_ga@.shop.test:0'], "the release's grace");
  // The release's deletion still happens, and stays a sweep: the breakage rules never hear of
  // it as a deletion made as the site set the cookie (R2(b)).
  await h.clock.advance(1);
  assert.deepEqual(h.left(), []);
  assert.deepEqual(h.deletions(), ['_ga@shop.test:0 sweep']);

  // Nothing more goes: on the next pages, Google Analytics writes a new _ga, which is kept.
  for (const path of ['/more', '/cart']) {
    await h.go(1, `https://shop.test${path}`);
    await h.set(cookie('_ga', '.shop.test', { value: 'GA1.1.222' }));
    await h.clock.advance(MIN);
  }
  await h.clock.advance(HOUR);
  assert.deepEqual(h.left(), ['_ga@.shop.test:0']);
  assert.equal(h.removals().length, 1);
  assert.deepEqual(h.deletions(), ['_ga@shop.test:0 sweep']);
  assert.equal(h.autoPauses(), undefined, 'no automatic pause');
  assert.deepEqual(await h.policy(1), { mode: 'active', reasons: [] });
});

test('D8: the new window spares nothing the release queued, and keeps what the site sets after the release', async () => {
  const h = setup();
  await h.open(1, 'https://www.shop.test/');
  // The visit's IDs: _ga on the host and on the site's domain (a request to www.shop.test
  // carries both, so the host's removal takes the domain's too), and _gid.
  await h.set(cookie('_ga', 'www.shop.test'));
  await h.set(cookie('_ga', '.shop.test'));
  await h.set(cookie('_gid', '.shop.test'));
  await h.clock.advance(DAY);
  await h.set(cookie('lang', 'shop.test'));
  // A second after the release, the site sets a new ID; the new window defers its IDs.
  await h.clock.advance(SEC);
  await h.set(cookie('_ga_ABC123', '.shop.test'));
  const CJVisits = h.bg.get('CJVisits');
  assert.equal(CJVisits.defers(cookie('_ga', '.shop.test'), 'mode', 'analytics', false), true, 'the new window');
  // When they are due, the IDs the release queued are judged again, and go all the same; the
  // one set after the release stays.
  await h.clock.advance(4 * SEC);
  assert.deepEqual(h.left(), ['_ga_ABC123@.shop.test:0', 'lang@shop.test:0']);
  assert.deepEqual(h.deletions().sort(), ['_ga@shop.test:0 sweep', '_ga@shop.test:0 sweep', '_gid@shop.test:0 sweep']);
  await h.clock.advance(HOUR);
  assert.deepEqual(h.left(), ['_ga_ABC123@.shop.test:0', 'lang@shop.test:0']);
});

test("D8: a visit that ends and begins again within the release's grace spares nothing the release queued", async () => {
  const h = setup();
  await h.open(1, 'https://shop.test/');
  await h.set(cookie('_ga', '.shop.test'));
  await h.clock.advance(DAY);
  await h.set(cookie('lang', 'shop.test'));
  // Within the release's grace, the tab leaves the site, which ends the visit and has its IDs
  // judged again, and comes back: a new visit, whose _gid is kept.
  await h.clock.advance(SEC);
  await h.go(1, 'https://news.test/');
  await h.clock.advance(SEC);
  await h.go(1, 'https://shop.test/');
  await h.set(cookie('_gid', '.shop.test'));
  await h.clock.advance(3 * SEC);
  assert.deepEqual(h.left(), ['_gid@.shop.test:0', 'lang@shop.test:0']);
  assert.deepEqual(h.deletions(), ['_ga@shop.test:0 sweep']);
});

test('D8: a worker restarted while a release waits keeps the IDs until the new window ends, and never deletes them in real time', async () => {
  const h = setup();
  await h.open(1, 'https://shop.test/');
  await h.set(cookie('_ga', '.shop.test', { value: 'GA1.1.111' }));
  await h.clock.advance(DAY);
  await h.set(cookie('lang', 'shop.test'));
  const renewed = h.clock.now();
  // The new window is written before the release queues anything.
  assert.deepEqual(h.visits(), { regular: { 'shop.test': { since: renewed, tabs: [1] } }, incognito: {} });

  // The worker stops within the release's grace: its queue, with the release's exemption from
  // the new window, is lost. The old worker's timers never fire.
  await h.clock.advance(2 * SEC);
  const next = setup({ share: h });
  await next.ready();
  await next.clock.advance(10 * SEC);
  assert.deepEqual(next.left(), ['_ga@.shop.test:0', 'lang@shop.test:0']);

  // All through the new window, the page writes _ga again on each page: it is kept.
  for (const at of [MIN, 12 * HOUR, DAY - 1]) {
    await next.clock.advance(renewed + at - next.clock.now());
    await next.go(1, 'https://shop.test/page');
    await next.set(cookie('_ga', '.shop.test', { value: 'GA1.1.111' }));
    await next.clock.advance(5 * SEC);
    assert.deepEqual(next.left(), ['_ga@.shop.test:0', 'lang@shop.test:0'], `${at} ms into the new window`);
  }
  assert.deepEqual(next.removals(), []);

  // Once the new window has passed its 24 hours, the site's next event releases it: _ga goes, as a sweep.
  await next.set(cookie('lang', 'shop.test', { value: 'fr' }));
  await next.clock.advance(5 * SEC);
  assert.deepEqual(next.left(), ['lang@shop.test:0']);
  assert.deepEqual(next.deletions(), ['_ga@shop.test:0 sweep']);
});

test('D8: the start-up sweep deletes it for sites with no open tab, and runs only on a fresh session', async () => {
  // A fresh session: the browser has just started, with a regular tab on shop.test and an
  // incognito one on private.test (as after the extension's update, which clears the session too).
  const h = setup({
    session: {},
    tabs: [{ id: 1, url: 'https://shop.test/' }, { id: 2, url: 'https://private.test/', incognito: true }, { id: 3, url: 'chrome://newtab/' }],
    cookies: [
      cookie('_ga', '.shop.test'), cookie('_ga', '.old.test'), cookie('_gid', 'www.old.test'), cookie('_fbp', '.old.test'),
      cookie('lang', 'old.test'), cookie('_ga', '.private.test', { storeId: '1' }), cookie('_ga', '.shop.test', { storeId: '1' }),
    ],
  });
  await h.ready();
  const start = h.clock.now();
  assert.deepEqual(h.visits(), {
    regular: { 'shop.test': { since: start, tabs: [1] } }, incognito: { 'private.test': { since: start, tabs: [2] } },
  }, "the open tabs' visits begin");
  await h.clock.advance(5 * SEC);
  // Only the analytics IDs of the sites no tab of their store is on go; the others are judged as they are set.
  assert.deepEqual(h.left(), ['_fbp@.old.test:0', '_ga@.private.test:1', '_ga@.shop.test:0', 'lang@old.test:0']);
  assert.deepEqual(h.storeReads().sort(), ['0', '1']);

  // The worker stops and starts again in the same session: no sweep.
  h.chrome._.cookies.push(cookie('_ga', '.gone.test'));
  const next = setup({ share: h });
  await next.ready();
  await next.clock.advance(10 * SEC);
  assert.deepEqual(next.storeReads(), []);
  assert.ok(next.left().includes('_ga@.gone.test:0'));
  assert.deepEqual(next.visits(), {
    regular: { 'shop.test': { since: start, tabs: [1] } }, incognito: { 'private.test': { since: start, tabs: [2] } },
  }, 'kept as they were');

  // Its visits are the ones the session kept: the last tab leaving shop.test ends that one.
  await next.go(1, 'https://news.test/');
  await next.clock.advance(5 * SEC);
  assert.deepEqual(next.left(), ['_fbp@.old.test:0', '_ga@.gone.test:0', '_ga@.private.test:1', 'lang@old.test:0']);
});

test('D8: a third-party _ga and a first-party _fbp are still deleted within the grace', async () => {
  const h = setup();
  await h.open(1, 'https://shop.test/');
  await h.set(cookie('_ga', '.shop.test'));
  await h.set(cookie('_fbp', '.shop.test'));
  // A widget's frame on the page, with third-party cookies allowed, and with them partitioned.
  await h.set(cookie('_ga', '.widget.test'));
  await h.set(cookie('_ga', 'widget.test', { secure: true, sameSite: 'no_restriction', partitionKey: { topLevelSite: 'https://shop.test', hasCrossSiteAncestor: true } }));
  await h.clock.advance(5 * SEC - 1);
  assert.equal(h.left().length, 4, 'their grace');
  await h.clock.advance(1);
  assert.deepEqual(h.left(), ['_ga@.shop.test:0']);
  // A partitioned _ga is never a first-party ID, even partitioned under its own site.
  const CJVisits = h.bg.get('CJVisits');
  assert.equal(CJVisits.defers(cookie('_ga', '.shop.test'), 'mode', 'analytics', false), true);
  assert.equal(CJVisits.defers(cookie('_ga', 'shop.test', { partitionKey: { topLevelSite: 'https://shop.test', hasCrossSiteAncestor: false } }), 'mode', 'analytics', false), false);
  assert.equal(CJVisits.defers(cookie('_ga', '.shop.test'), 'mode', 'analytics', true), false, 'no incognito tab is on the site');
  assert.equal(CJVisits.defers(cookie('_fbp', '.shop.test'), 'mode', 'tracking', false), false);
});

test("PC16: the person's pattern, chip or age rule still deletes _ga at once", async () => {
  const none = { domains: [], maxAgeDays: null, blockedPatterns: [] };
  for (const [label, rules] of [
    ['pattern', { ...none, blockedPatterns: ['_ga'] }],
    ['chip', { ...none, domains: [{ domain: 'shop.test', overrides: { analytics: false } }] }],
    ['age', { ...none, maxAgeDays: 30 }],
  ]) {
    const h = setup({ sync: { customRules: rules } });
    await h.open(1, 'https://shop.test/');
    await h.set(cookie('_ga', '.shop.test'));
    await h.clock.advance(5 * SEC - 1);
    assert.deepEqual(h.left(), ['_ga@.shop.test:0'], `${label}: its grace`);
    await h.clock.advance(1);
    assert.deepEqual(h.left(), [], label);
  }
});

// Driven through CJVisits' own events (onTopCommit, onTabGone): the listeners' other work for
// 500 tabs (the tab records, the breakage windows) is not what this measures.
test('visits stay bounded: 500 tabs opened and closed leave session.visits empty', async () => {
  const h = setup();
  const CJVisits = h.bg.get('CJVisits');
  await h.ready();
  const entries = () => Object.values(h.visits()).flatMap((half) => Object.values(half));
  // 500 tabs, a tenth of them incognito, on 50 sites; each then goes to a site of its own.
  for (let id = 1; id <= 500; id += 1) await CJVisits.onTopCommit(id, `site${id % 50}.test`, id % 10 === 0, h.clock.now());
  assert.equal(entries().length, 50);
  assert.equal(entries().reduce((n, visit) => n + visit.tabs.length, 0), 500);
  for (let id = 1; id <= 500; id += 1) await CJVisits.onTopCommit(id, `own${id}.test`, id % 10 === 0, h.clock.now());
  assert.equal(entries().length, 500);
  assert.equal(entries().reduce((n, visit) => n + visit.tabs.length, 0), 500);
  for (let id = 1; id <= 500; id += 1) await CJVisits.onTabGone(id);
  assert.deepEqual(h.visits(), NO_VISITS);
  // A tab that leaves for a page that is no web page, or that is gone before its commit is read, keeps nothing either.
  await CJVisits.onTopCommit(501, 'last.test', false, h.clock.now());
  await CJVisits.onTopCommit(501, null, false, h.clock.now());
  await CJVisits.onTopCommit(502, 'gone.test', Promise.resolve(null), h.clock.now());
  assert.deepEqual(h.visits(), NO_VISITS);
});

// task-20-additions item 2: a visit's end is a sweep, never evidence of a loop (R2(b)).
test('a site whose _ga is swept on each of 3 back-and-forth visits within 2 minutes is not paused', async () => {
  const h = setup();
  await h.open(1, 'https://start.test/');
  const bounce = (url) => h.go(1, url, { qualifiers: ['client_redirect'] });
  let deletedAt = null;
  for (let visit = 1; visit <= 3; visit += 1) {
    await bounce('https://a.test/');
    await h.set(cookie('_ga', '.a.test', { value: String(visit) }));
    await bounce('https://b.test/');
    deletedAt = h.clock.now() + 5 * SEC;
    await h.clock.advance(6 * SEC);
    assert.equal(h.left().includes('_ga@.a.test:0'), false, `visit ${visit}: swept after the tab left`);
  }
  await bounce('https://a.test/');
  await h.set(cookie('_ga', '.a.test', { value: '4' }));
  assert.ok(h.clock.now() - deletedAt < 2 * MIN, 'the visits came within 2 minutes of each deletion');
  assert.equal(h.removals().filter((d) => d.name === '_ga').length, 3);
  assert.equal(h.autoPauses(), undefined, 'no automatic pause');
  assert.deepEqual(await h.policy(1), { mode: 'active', reasons: [] });
  // R2(a) still hears of each deletion on the site.
  assert.equal(plain(h.chrome._.storage.session.breakageRecent).regular['a.test'].deletedAt, deletedAt);
});
