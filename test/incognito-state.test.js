// What an incognito session leaves in the worker goes with its last window (spec 5.3): the
// sign-in holds and "Not signing in?" suppressions made in incognito (session `holds` and
// `holdSuppress`, incognito halves) are purged with the session's pauses
// (CJLifecycle.onWindowRemoved); the regular ones stay. Driven through background.js's
// listeners against the chrome stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBackground } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';

// Cookie Jar's popup page, as a message's sender: only the extension's own pages are answered (CJMessages.handle).
const POPUP = { url: 'chrome-extension://cookiejar-test/popup/popup.html' };

const plain = (value) => (value === undefined ? undefined : structuredClone(value));
const flush = () => new Promise((resolve) => setImmediate(resolve));

// A sign-in URL on each site: a provider's return, with code and state.
const signIn = (site) => `https://${site}/cb?code=z&state=y`;

test('incognito holds and suppressions are purged when the last incognito window closes; regular ones stay', async () => {
  const clock = createClock();
  const chrome = createChrome({ clock });
  chrome._.storage.session.meta = { startedAt: 0, incognitoReset: false };
  for (const win of [{ id: 1, incognito: false }, { id: 2, incognito: true }, { id: 3, incognito: true }]) chrome._.addWindow(win);
  const tabs = [{ id: 1, windowId: 1, incognito: false }, { id: 2, windowId: 2, incognito: true }, { id: 3, windowId: 3, incognito: true }];
  for (const tab of tabs) chrome._.addTab({ ...tab, active: false, url: 'https://start.test/' });
  const bg = loadBackground({ chrome, clock });
  bg.get('CJState').now = clock.now;
  const CJHolds = bg.get('CJHolds');
  const emit = async (event, ...args) => { await chrome._.emit(event, ...args); await flush(); };
  let documents = 0;
  const navigate = (tabId, url) => {
    chrome._.addTab({ ...chrome._.tabs.get(tabId), url });
    return emit('webNavigation.onCommitted', {
      tabId, frameId: 0, parentFrameId: -1, documentId: `D${++documents}`, url, documentLifecycle: 'active',
      frameType: 'outermost_frame', transitionType: 'link', transitionQualifiers: [],
    });
  };
  const turnBackOn = async (tabId) => plain(await chrome._.emit('runtime.onMessage', { type: 'TURN_BACK_ON', tabId, reason: 'signin-hold' }, POPUP));

  // In each store, a site held and a site turned back on.
  for (const [tabId, held, suppressed] of [[1, 'r1.test', 'r2.test'], [2, 'i1.test', 'i2.test'], [3, 'i3.test', 'i4.test']]) {
    await navigate(tabId, signIn(suppressed));
    assert.deepEqual(await turnBackOn(tabId), { ok: true });
    await navigate(tabId, signIn(held));
  }
  const view = async (incognito) => {
    const { holds, suppress } = plain(await CJHolds.current(incognito));
    return { holds: Object.keys(holds).sort(), suppress: Object.keys(suppress).sort() };
  };
  const regular = { holds: ['r1.test'], suppress: ['r2.test'] };
  assert.deepEqual(await view(false), regular);
  assert.deepEqual(await view(true), { holds: ['i1.test', 'i3.test'], suppress: ['i2.test', 'i4.test'] });
  const regularStored = { holds: plain(chrome._.storage.session.holds.regular), suppress: plain(chrome._.storage.session.holdSuppress.regular) };

  // One incognito window closes, and another is still open: nothing goes.
  chrome._.tabs.delete(2);
  chrome._.removeWindow(2);
  await emit('tabs.onRemoved', 2, { windowId: 2, isWindowClosing: true });
  await emit('windows.onRemoved', 2);
  assert.deepEqual(await view(true), { holds: ['i1.test', 'i3.test'], suppress: ['i2.test', 'i4.test'] });

  // The last one closes: the incognito halves go, and the regular ones are as they were.
  chrome._.tabs.delete(3);
  chrome._.removeWindow(3);
  await emit('tabs.onRemoved', 3, { windowId: 3, isWindowClosing: true });
  await emit('windows.onRemoved', 3);
  assert.deepEqual(await view(true), { holds: [], suppress: [] });
  assert.equal(chrome._.storage.session.holds.incognito, undefined);
  assert.equal(chrome._.storage.session.holdSuppress.incognito, undefined);
  assert.deepEqual(await view(false), regular);
  assert.deepEqual({ holds: plain(chrome._.storage.session.holds.regular), suppress: plain(chrome._.storage.session.holdSuppress.regular) }, regularStored);
  // The next incognito session starts with nothing held.
  assert.deepEqual([...(await bg.get('CJPauses').heldState('1')).narrowSites], []);
});

// Live-session records (session `live`, CJLive) are per tab; an incognito tab's record goes
// with the tab, and whatever is left of incognito ones goes with the last incognito window:
// at its windows.onRemoved, or at the next worker's first load when none is open.
test('incognito live records go with the last incognito window', async () => {
  const clock = createClock();
  const chrome = createChrome({ clock });
  chrome._.storage.session.meta = { startedAt: 0, incognitoReset: false };
  for (const win of [{ id: 1, incognito: false }, { id: 2, incognito: true }, { id: 3, incognito: true }]) chrome._.addWindow(win);
  const tabs = [
    { id: 1, windowId: 1, incognito: false, url: 'https://r.test/call' },
    { id: 2, windowId: 2, incognito: true, url: 'https://i2.test/call' },
    { id: 3, windowId: 3, incognito: true, url: 'https://i3.test/call' },
    { id: 4, windowId: 3, incognito: true, url: 'https://i4.test/call' },
  ];
  for (const tab of tabs) chrome._.addTab({ ...tab, active: false });
  const load = () => {
    const bg = loadBackground({ chrome, clock });
    bg.get('CJState').now = clock.now;
    return bg.get('CJLive');
  };
  let CJLive = load();
  const emit = async (event, ...args) => { await chrome._.emit(event, ...args); await flush(); };
  // content.js reports a call in the tab's top document.
  const live = (tabId) => {
    const tab = plain(chrome._.tabs.get(tabId));
    return emit('runtime.onMessage', { type: 'LIVE_STATE', active: true, kinds: ['media'], display: false },
      { tab, frameId: 0, documentId: `D${tabId}`, url: tab.url, documentLifecycle: 'active' });
  };
  const held = async (incognito) => [...await CJLive.heldSites(incognito)].sort();
  const stored = () => Object.keys(chrome._.storage.session.live.tabs).sort();
  for (const tab of tabs) await live(tab.id);
  assert.deepEqual(await held(false), ['r.test']);
  assert.deepEqual(await held(true), ['i2.test', 'i3.test', 'i4.test']);
  assert.deepEqual(stored(), ['1', '2', '3', '4']);

  // One incognito window closes with its tab, and another is still open: only that tab's record goes.
  chrome._.tabs.delete(2);
  chrome._.removeWindow(2);
  await emit('tabs.onRemoved', 2, { windowId: 2, isWindowClosing: true });
  await emit('windows.onRemoved', 2);
  assert.deepEqual(await held(true), ['i3.test', 'i4.test']);
  assert.deepEqual(stored(), ['1', '3', '4']);

  // The last one closes. Tab 3's removal is seen; tab 4's never is. With the window, tab 4's
  // record goes too, from memory and from storage.
  chrome._.tabs.delete(3);
  chrome._.tabs.delete(4);
  chrome._.removeWindow(3);
  await emit('tabs.onRemoved', 3, { windowId: 3, isWindowClosing: true });
  assert.deepEqual(stored(), ['1', '4']);
  await emit('windows.onRemoved', 3);
  assert.deepEqual(await held(true), []);
  assert.deepEqual(plain(await CJLive.forTab(4)), { live: null, presenting: null });
  assert.deepEqual(stored(), ['1']);
  assert.deepEqual(await held(false), ['r.test'], 'the regular record stays');

  // An incognito record a failed purge left in storage goes at the next worker's first load,
  // when no incognito window is open.
  chrome._.storage.session.live.tabs['5'] = { incognito: true, site: 'i5.test', endedAt: null, frames: { D5: { active: true, kinds: ['media'], display: false, at: clock.now() } } };
  CJLive = load();
  assert.deepEqual(await held(true), []);
  await flush();
  assert.deepEqual(stored(), ['1']);
  assert.deepEqual(await held(false), ['r.test']);
});

// Automatic pauses and breakage records (CJBreakage): an incognito tab's trip, its record
// and the cookie names it keeps live in session storage only (session `incognitoAutoPauses`,
// `incognitoBreakage`), and so does all the worker remembers of the incognito store's
// deletions and sign-ins; nothing of them reaches local storage. They go with the last
// incognito window; the regular ones stay.
test('incognito automatic pauses and breakage records, names included, stay in session and go with the last incognito window', async () => {
  const clock = createClock();
  const chrome = createChrome({ clock });
  const DAY = 86400000;
  const REDIRECTS = 'net::ERR_TOO_MANY_REDIRECTS';
  // Each site's last stand-down pause ended yesterday: its next trip is a repeat, which keeps names.
  const repeat = {
    at: clock.now() - DAY, standDown: { lastEnd: clock.now() - DAY, cool: { R1: null, R2: null } }, banners: { lastEnd: null, cool: { R3: null, R4: null } },
  };
  chrome._.storage.session.meta = { startedAt: 0, incognitoReset: false };
  chrome._.storage.local.breakage = { 'r.test': plain(repeat) };
  chrome._.storage.session.incognitoBreakage = { 'i2.test': plain(repeat), 'i3.test': plain(repeat) };
  for (const win of [{ id: 1, incognito: false }, { id: 2, incognito: true }, { id: 3, incognito: true }]) chrome._.addWindow(win);
  const tabs = [
    { id: 1, windowId: 1, incognito: false, site: 'r.test' },
    { id: 2, windowId: 2, incognito: true, site: 'i2.test' },
    { id: 3, windowId: 3, incognito: true, site: 'i3.test' },
  ];
  for (const { site, ...tab } of tabs) chrome._.addTab({ ...tab, active: false, url: 'https://start.test/' });
  const bg = loadBackground({ chrome, clock });
  bg.get('CJState').now = clock.now;
  const emit = async (event, ...args) => { await chrome._.emit(event, ...args); await flush(); };
  let documents = 0;

  // Each tab's site sets a tracker, which Cookie Jar deletes in the tab's store; then the
  // site's next navigation ends at the redirect limit.
  for (const { id, incognito, site } of tabs) {
    const url = `https://${site}/account`;
    chrome._.addTab({ ...chrome._.tabs.get(id), url });
    await emit('webNavigation.onCommitted', {
      tabId: id, frameId: 0, parentFrameId: -1, documentId: `D${++documents}`, url, documentLifecycle: 'active',
      frameType: 'outermost_frame', transitionType: 'link', transitionQualifiers: [],
    });
    const tracker = {
      name: '_fbp', value: '1', domain: `.${site}`, path: '/', secure: false, httpOnly: false, hostOnly: false,
      session: false, expirationDate: 1_800_000_000, sameSite: 'lax', storeId: incognito ? '1' : '0',
    };
    chrome._.cookies.push(plain(tracker));
    await emit('cookies.onChanged', { removed: false, cookie: plain(tracker), cause: 'explicit' });
    await clock.advance(5000);
    await emit('webNavigation.onErrorOccurred', {
      tabId: id, frameId: 0, parentFrameId: -1, url, error: REDIRECTS, documentLifecycle: 'active', frameType: 'outermost_frame', timeStamp: 0,
    });
  }
  assert.deepEqual(chrome._.cookies, [], 'each tracker was deleted');
  const repeated = (pauses, site) => plain(pauses[site]).standDown;
  const local = () => plain(chrome._.storage.local);
  const session = () => plain(chrome._.storage.session);
  assert.deepEqual(Object.keys(local().autoPauses), ['r.test']);
  assert.equal(repeated(local().autoPauses, 'r.test').repeat, true);
  assert.deepEqual(local().breakage['r.test'].names, ['_fbp']);
  assert.deepEqual(Object.keys(session().incognitoAutoPauses).sort(), ['i2.test', 'i3.test']);
  for (const site of ['i2.test', 'i3.test']) {
    assert.equal(repeated(session().incognitoAutoPauses, site).repeat, true, site);
    assert.deepEqual(session().incognitoBreakage[site].names, ['_fbp'], site);
  }
  const regularLocal = local();
  // Nothing learned in incognito is on disk.
  assert.equal(/i[23]\.test/.test(JSON.stringify(regularLocal)), false, 'no incognito site in local storage');

  // One incognito window closes with its tab, and another is still open: nothing goes.
  chrome._.tabs.delete(2);
  chrome._.removeWindow(2);
  await emit('tabs.onRemoved', 2, { windowId: 2, isWindowClosing: true });
  await emit('windows.onRemoved', 2);
  assert.deepEqual(Object.keys(session().incognitoAutoPauses).sort(), ['i2.test', 'i3.test']);
  assert.deepEqual(Object.keys(session().incognitoBreakage).sort(), ['i2.test', 'i3.test']);

  // The last one closes: every incognito record goes from session storage, and nothing of
  // the incognito sites is left there. The regular ones are as they were.
  chrome._.tabs.delete(3);
  chrome._.removeWindow(3);
  await emit('tabs.onRemoved', 3, { windowId: 3, isWindowClosing: true });
  await emit('windows.onRemoved', 3);
  assert.equal(chrome._.storage.session.incognitoAutoPauses, undefined);
  assert.equal(chrome._.storage.session.incognitoBreakage, undefined);
  assert.equal(/i[23]\.test/.test(JSON.stringify(session())), false, 'no incognito site in session storage');
  assert.deepEqual(local(), regularLocal);
  assert.ok(/r\.test/.test(JSON.stringify(session().breakageTabs)), "the regular tab's window stays");
});

// "Answered here" records and the person's banners-off choices (CJBannersOff): those made in
// incognito live in session storage only (session `incognitoAnswered`, `incognitoBannersOff`),
// and so do the regular choices lifted for the incognito session (`incognitoBannersOn`,
// task-18-rulings-1, ruling 3); nothing of them reaches local or sync storage. They go with
// the last incognito window; the regular ones (local `answered`, sync `bannersOffSites`) stay.
test('incognito answered records, banners-off choices and lifts go with the last incognito window', async () => {
  const clock = createClock();
  const chrome = createChrome({ clock });
  chrome._.storage.session.meta = { startedAt: 0, incognitoReset: false };
  for (const win of [{ id: 1, incognito: false }, { id: 2, incognito: true }, { id: 3, incognito: true }]) chrome._.addWindow(win);
  const tabs = [
    { id: 1, windowId: 1, incognito: false, url: 'https://r1.test/' },
    { id: 2, windowId: 1, incognito: false, url: 'https://r2.test/' },
    { id: 3, windowId: 2, incognito: true, url: 'https://i3.test/' },
    { id: 4, windowId: 3, incognito: true, url: 'https://i4.test/' },
    { id: 5, windowId: 3, incognito: true, url: 'https://i5.test/' },
  ];
  for (const tab of tabs) {
    chrome._.addTab({ ...tab, active: false });
    chrome._.setFrames(tab.id, [{ frameId: 0, parentFrameId: -1, documentId: `D${tab.id}`, url: tab.url, documentLifecycle: 'active' }]);
  }
  // No one types; the covered-page check's snapshot is taken (CJPageCheck).
  chrome._.onTabMessage((tabId, msg) => {
    if (msg.type === 'GET_INPUT_STATE') return { inputSeen: false };
    return msg.type === 'GET_PAGE_STATE' ? { ok: true } : undefined;
  });
  const bg = loadBackground({ chrome, clock });
  bg.get('CJState').now = clock.now;
  const CJBannersOff = bg.get('CJBannersOff');
  const emit = async (event, ...args) => { await chrome._.emit(event, ...args); await flush(); };

  // Each tab's page loads, and the engine in it answers a Truyo banner.
  for (const { id, url } of tabs) {
    await emit('webNavigation.onCommitted', {
      tabId: id, frameId: 0, parentFrameId: -1, documentId: `D${id}`, url, documentLifecycle: 'active',
      frameType: 'outermost_frame', transitionType: 'link', transitionQualifiers: [],
    });
    const sender = { tab: plain(chrome._.tabs.get(id)), frameId: 0, documentId: `D${id}`, url, documentLifecycle: 'active' };
    for (const msg of [{ type: 'init', url }, { type: 'popupFound', cmp: 'truyo', url }, { type: 'optOutResult', cmp: 'truyo', result: true, scheduleSelfTest: false, url }]) {
      await emit('runtime.onMessage', msg, sender);
    }
  }
  // Choose again in one regular tab and in one incognito tab: banners go off for their sites.
  for (const [tabId, site] of [[2, 'r2.test'], [5, 'i5.test']]) {
    assert.equal((await chrome._.emit('runtime.onMessage', { type: 'CHOOSE_AGAIN', site, tabId }, POPUP)).ok, true, site);
    await flush();
  }
  const local = () => plain(chrome._.storage.local);
  const sync = () => plain(chrome._.storage.sync);
  const session = () => plain(chrome._.storage.session);
  assert.deepEqual(Object.keys(local().answered), ['r1.test']);
  assert.deepEqual(sync().bannersOffSites, ['r2.test']);
  assert.deepEqual(Object.keys(session().incognitoAnswered).sort(), ['i3.test', 'i4.test']);
  assert.deepEqual(session().incognitoBannersOff, ['i5.test']);
  assert.equal(/i[345]\.test/.test(JSON.stringify([local(), sync()])), false, 'nothing of the incognito sites on disk or in sync');
  assert.deepEqual(plain(await CJBannersOff.sites(true)), ['i5.test', 'r2.test']);
  const regular = { local: local(), sync: sync() };
  // Turn back on for r2.test in incognito (from the full page): the regular window's choice is
  // lifted for this incognito session only, in session storage.
  const back = { type: 'TURN_BACK_ON', site: 'r2.test', incognito: true, reason: 'site-banners-off-by-you' };
  assert.equal((await chrome._.emit('runtime.onMessage', back, POPUP)).ok, true);
  await flush();
  assert.deepEqual(session().incognitoBannersOn, ['r2.test']);
  assert.deepEqual(plain(await CJBannersOff.sites(true)), ['i5.test']);
  assert.deepEqual({ local: local(), sync: sync() }, regular, 'nothing of the lift on disk or in sync');

  // One incognito window closes, and another is still open: nothing goes.
  chrome._.tabs.delete(3);
  chrome._.removeWindow(2);
  await emit('tabs.onRemoved', 3, { windowId: 2, isWindowClosing: true });
  await emit('windows.onRemoved', 2);
  assert.deepEqual(Object.keys(session().incognitoAnswered).sort(), ['i3.test', 'i4.test']);
  assert.deepEqual(session().incognitoBannersOff, ['i5.test']);
  assert.deepEqual(session().incognitoBannersOn, ['r2.test']);

  // The last one closes: the incognito records and choices go; the regular ones stay.
  for (const id of [4, 5]) chrome._.tabs.delete(id);
  chrome._.removeWindow(3);
  await emit('tabs.onRemoved', 4, { windowId: 3, isWindowClosing: true });
  await emit('tabs.onRemoved', 5, { windowId: 3, isWindowClosing: true });
  await emit('windows.onRemoved', 3);
  assert.equal(chrome._.storage.session.incognitoAnswered, undefined);
  assert.equal(chrome._.storage.session.incognitoBannersOff, undefined);
  assert.equal(chrome._.storage.session.incognitoBannersOn, undefined);
  assert.equal(/i[345]\.test/.test(JSON.stringify(session())), false, 'no incognito site in session storage');
  assert.deepEqual({ local: local(), sync: sync() }, regular);
  assert.deepEqual(plain(await CJBannersOff.sites(true)), ['r2.test'], 'the regular choice holds in incognito again');
  assert.equal(await CJBannersOff.answered('i4.test', true), null);
  assert.deepEqual(plain(await CJBannersOff.answered('r1.test', false)), regular.local.answered['r1.test']);
});

// Stats (CJStats): the incognito store's deletions are counted in session `incognitoStats`
// only, its sites with them; nothing of them reaches local storage, where the regular
// store's go (`stats`). They go with the last incognito window, counts not yet written
// included, and are not written again after it; the regular ones stay.
test('incognito stats stay in session and go with the last incognito window', async () => {
  const clock = createClock();
  const chrome = createChrome({ clock });
  chrome._.storage.session.meta = { startedAt: 0, incognitoReset: false };
  for (const win of [{ id: 1, incognito: false }, { id: 2, incognito: true }, { id: 3, incognito: true }]) chrome._.addWindow(win);
  const tabs = [
    { id: 1, windowId: 1, incognito: false, site: 'r.test' },
    { id: 2, windowId: 2, incognito: true, site: 'i2.test' },
    { id: 3, windowId: 3, incognito: true, site: 'i3.test' },
  ];
  for (const { site, ...tab } of tabs) chrome._.addTab({ ...tab, active: false, url: `https://${site}/` });
  const load = () => {
    const bg = loadBackground({ chrome, clock });
    bg.get('CJState').now = clock.now;
    return bg;
  };
  let bg = load();
  const emit = async (event, ...args) => { await chrome._.emit(event, ...args); await flush(); };
  // A tracker on the site, set in the store, which Cookie Jar deletes 5 s later.
  const track = (site, storeId) => {
    const tracker = {
      name: '_fbp', value: '1', domain: `.${site}`, path: '/', secure: false, httpOnly: false, hostOnly: false,
      session: false, expirationDate: 1_800_000_000, sameSite: 'lax', storeId,
    };
    chrome._.cookies.push(plain(tracker));
    return emit('cookies.onChanged', { removed: false, cookie: plain(tracker), cause: 'explicit' });
  };
  for (const { incognito, site } of tabs) await track(site, incognito ? '1' : '0');
  await clock.advance(5000);
  assert.deepEqual(chrome._.cookies, [], 'each tracker was deleted');
  await clock.advance(5000); // the stats written
  const local = () => plain(chrome._.storage.local);
  const session = () => plain(chrome._.storage.session);
  const today = bg.get('CookieJarStats').dateKey(clock.now());
  assert.deepEqual(local().stats.days[today], { total: 1, byCategory: { tracking: 1 } });
  assert.deepEqual(local().stats.today.bySite, { 'r.test': 1 });
  assert.deepEqual(session().incognitoStats.days[today], { total: 2, byCategory: { tracking: 2 } });
  assert.deepEqual(session().incognitoStats.today.bySite, { 'i2.test': 1, 'i3.test': 1 });
  assert.equal(/i[23]\.test/.test(JSON.stringify(local())), false, 'no incognito site in local storage');
  const regularLocal = local();

  // One incognito window closes, and another is still open: nothing goes.
  chrome._.tabs.delete(2);
  chrome._.removeWindow(2);
  await emit('tabs.onRemoved', 2, { windowId: 2, isWindowClosing: true });
  await emit('windows.onRemoved', 2);
  assert.deepEqual(session().incognitoStats.today.bySite, { 'i2.test': 1, 'i3.test': 1 });

  // A deletion in the last one, counted and not yet written when that window closes: the
  // incognito stats go, and the count is not written after them, even into a new incognito
  // session that opens within its 5 s.
  await track('i3.test', '1');
  await clock.advance(5000);
  assert.deepEqual(chrome._.cookies, []);
  chrome._.tabs.delete(3);
  chrome._.removeWindow(3);
  await emit('tabs.onRemoved', 3, { windowId: 3, isWindowClosing: true });
  await emit('windows.onRemoved', 3);
  assert.equal(chrome._.storage.session.incognitoStats, undefined);
  chrome._.addWindow({ id: 4, incognito: true });
  await clock.advance(10000);
  assert.equal(chrome._.storage.session.incognitoStats, undefined, 'not written back');
  assert.equal(/i[23]\.test/.test(JSON.stringify(session())), false, 'no incognito site in session storage');
  assert.deepEqual(local(), regularLocal, 'the regular stats stay');

  // Incognito stats a purge whose removal failed left behind go at the next worker's start,
  // with no incognito window open.
  chrome._.removeWindow(4);
  chrome._.storage.session.incognitoStats = plain(regularLocal.stats);
  bg = load();
  await bg.get('CJState').ready;
  assert.equal(chrome._.storage.session.incognitoStats, undefined);
  assert.deepEqual(local(), regularLocal);
});

// Visits (CJVisits, story D8): the incognito store's visits are the incognito half of session
// `visits`, which keeps the sites incognito tabs are on. A closed incognito tab leaves its
// visit; whatever is left of the half goes with the last incognito window, from memory and
// from storage, or at the next worker's first load when none is open. The regular half stays.
test('incognito visits go with the last incognito window', async () => {
  const clock = createClock();
  const chrome = createChrome({ clock });
  chrome._.storage.session.meta = { startedAt: 0, incognitoReset: false };
  chrome._.storage.session.visits = { regular: {}, incognito: {} };
  for (const win of [{ id: 1, incognito: false }, { id: 2, incognito: true }, { id: 3, incognito: true }]) chrome._.addWindow(win);
  const tabs = [
    { id: 1, windowId: 1, incognito: false, url: 'https://r.test/' },
    { id: 2, windowId: 2, incognito: true, url: 'https://i2.test/' },
    { id: 3, windowId: 3, incognito: true, url: 'https://i3.test/' },
    { id: 4, windowId: 3, incognito: true, url: 'https://i4.test/' },
  ];
  for (const tab of tabs) chrome._.addTab({ ...tab, active: false });
  const load = () => {
    const bg = loadBackground({ chrome, clock });
    bg.get('CJState').now = clock.now;
    return bg;
  };
  let bg = load();
  const emit = async (event, ...args) => { await chrome._.emit(event, ...args); await flush(); };
  // Each site's analytics ID, set in its tab's store, and kept while the tab is on the site.
  const analytics = (site, storeId) => {
    const id = {
      name: '_ga', value: '1', domain: `.${site}`, path: '/', secure: false, httpOnly: false, hostOnly: false,
      session: false, expirationDate: 1_800_000_000, sameSite: 'lax', storeId,
    };
    chrome._.cookies.push(plain(id));
    return emit('cookies.onChanged', { removed: false, cookie: plain(id), cause: 'explicit' });
  };
  const since = clock.now();
  for (const { id, url, incognito } of tabs) {
    await emit('webNavigation.onCommitted', {
      tabId: id, frameId: 0, parentFrameId: -1, documentId: `D${id}`, url, documentLifecycle: 'active',
      frameType: 'outermost_frame', transitionType: 'link', transitionQualifiers: [],
    });
    await analytics(new URL(url).hostname, incognito ? '1' : '0');
  }
  await clock.advance(10000);
  const session = () => plain(chrome._.storage.session);
  const regular = { 'r.test': { since, tabs: [1] } };
  assert.deepEqual(session().visits, {
    regular, incognito: { 'i2.test': { since, tabs: [2] }, 'i3.test': { since, tabs: [3] }, 'i4.test': { since, tabs: [4] } },
  });
  assert.equal(chrome._.cookies.length, 4, 'each kept for its visit');
  assert.equal(/i[234]\.test/.test(JSON.stringify(plain(chrome._.storage.local))), false, 'no incognito site in local storage');

  // One incognito window closes with its tab, and another is still open: only that tab's visit goes.
  chrome._.tabs.delete(2);
  chrome._.removeWindow(2);
  await emit('tabs.onRemoved', 2, { windowId: 2, isWindowClosing: true });
  await emit('windows.onRemoved', 2);
  assert.deepEqual(session().visits, { regular, incognito: { 'i3.test': { since, tabs: [3] }, 'i4.test': { since, tabs: [4] } } });

  // The last one closes. Tab 3's removal is seen; tab 4's never is. With the window, the
  // incognito half goes, from storage and from memory: a later incognito tab's _ga on i4.test
  // is no longer kept for a visit.
  chrome._.tabs.delete(3);
  chrome._.tabs.delete(4);
  chrome._.removeWindow(3);
  await emit('tabs.onRemoved', 3, { windowId: 3, isWindowClosing: true });
  await emit('windows.onRemoved', 3);
  assert.deepEqual(session().visits, { regular, incognito: {} });
  chrome._.addWindow({ id: 5, incognito: true });
  chrome._.addTab({ id: 5, windowId: 5, active: true, incognito: true, url: 'https://other.test/' });
  chrome._.cookies = chrome._.cookies.filter((c) => c.storeId === '0');
  await analytics('i4.test', '1');
  await clock.advance(5000);
  assert.deepEqual(chrome._.cookies.map((c) => `${c.name}@${c.domain}:${c.storeId}`), ['_ga@.r.test:0'], 'the regular visit keeps its _ga');
  chrome._.tabs.delete(5);
  chrome._.removeWindow(5);
  await emit('tabs.onRemoved', 5, { windowId: 5, isWindowClosing: true });
  await emit('windows.onRemoved', 5);

  // An incognito half a failed purge left in storage goes at the next worker's first load,
  // when no incognito window is open.
  chrome._.storage.session.visits = { regular: plain(regular), incognito: { 'i9.test': { since, tabs: [9] } } };
  bg = load();
  await bg.get('CJState').ready;
  await flush();
  assert.deepEqual(session().visits, { regular, incognito: {} });
});

// The broken-site report (CJReport): the diagnostics are per tab and go with the tab, which
// covers incognito tabs. The private route is not taken for an incognito tab (D-19): no draft
// is made. A draft marked incognito all the same (the safeguard of task-21-additions item 1)
// goes with the last incognito window; a regular tab's draft stays.
test('an incognito tab makes no report draft, a draft marked incognito goes with the last incognito window, and a regular one stays', async () => {
  const clock = createClock();
  const chrome = createChrome({ clock });
  chrome._.storage.session.meta = { startedAt: 0, incognitoReset: false };
  for (const win of [{ id: 1, incognito: false }, { id: 2, incognito: true }, { id: 3, incognito: true }]) chrome._.addWindow(win);
  for (const tab of [{ id: 1, windowId: 1, incognito: false }, { id: 2, windowId: 2, incognito: true }, { id: 3, windowId: 3, incognito: true }]) {
    chrome._.addTab({ ...tab, active: false, url: `https://site${tab.id}.test/` });
  }
  const bg = loadBackground({ chrome, clock });
  bg.get('CJState').now = clock.now;
  const emit = async (event, ...args) => { await chrome._.emit(event, ...args); await flush(); };
  const message = async (msg) => {
    const reply = await chrome._.emit('runtime.onMessage', msg, POPUP);
    await flush();
    return plain(reply);
  };
  // The popup's Send privately for the tab: the draft's text.
  const sendPrivately = async (tabId) => {
    const { fields, text } = await message({ type: 'BUILD_REPORT', tabId, includeSite: true, includeNames: false, whatHappened: '' });
    assert.deepEqual(await message({ type: 'OPEN_REPORT', tabId, route: 'private', fields }), { ok: true });
    return text;
  };
  const draft = () => plain(chrome._.storage.session.reportDraft);
  const diagnostics = () => plain(chrome._.storage.session.diagnostics);
  const closeWindow = async (windowId, tabId) => {
    chrome._.tabs.delete(tabId);
    chrome._.removeWindow(windowId);
    await emit('tabs.onRemoved', tabId, { windowId, isWindowClosing: true });
    await emit('windows.onRemoved', windowId);
  };

  // What happened in each tab, kept per tab.
  for (const tabId of [1, 2, 3]) bg.get('CJReport').record(tabId, { kind: 'auto-pause', reason: 'auto-reloads' }, `site${tabId}.test`);
  await clock.advance(5000);
  assert.deepEqual(Object.keys(diagnostics()).sort(), ['1', '2', '3']);

  // From incognito tab 2 the private route is refused, and no draft is stored.
  const built = await message({ type: 'BUILD_REPORT', tabId: 2, includeSite: true, includeNames: false, whatHappened: '' });
  assert.equal(built.incognito, true);
  assert.deepEqual(await message({ type: 'OPEN_REPORT', tabId: 2, route: 'private', fields: built.fields }), { ok: false });
  assert.equal(draft(), undefined);
  // A draft marked incognito all the same, as none is made now: the safeguard.
  const incognitoText = built.text;
  assert.ok(incognitoText.includes('Site: site2.test'));
  chrome._.storage.session.reportDraft = { text: incognitoText, at: clock.now(), incognito: true };

  // One incognito window closes, another is still open: tab 2's diagnostics go with it, the draft stays.
  await closeWindow(2, 2);
  await clock.advance(5000);
  assert.deepEqual(Object.keys(diagnostics()).sort(), ['1', '3']);
  assert.equal(draft().text, incognitoText);

  // The last one closes: its tab's diagnostics go, and so does the draft.
  await closeWindow(3, 3);
  assert.equal(draft(), undefined);
  await clock.advance(5000);
  assert.deepEqual(Object.keys(diagnostics()), ['1']);
  assert.equal(/site[23]\.test/.test(JSON.stringify(plain(chrome._.storage.session))), false, 'nothing of incognito is left');

  // From regular tab 1: the draft stays when the next incognito session ends.
  chrome._.addWindow({ id: 4, incognito: true });
  chrome._.addTab({ id: 4, windowId: 4, active: false, incognito: true, url: 'https://site4.test/' });
  const regularText = await sendPrivately(1);
  assert.deepEqual(draft(), { text: regularText, at: clock.now(), incognito: false });
  await closeWindow(4, 4);
  assert.deepEqual(draft(), { text: regularText, at: clock.now(), incognito: false });
});
