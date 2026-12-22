// A broken-site report in the worker (CJReport; spec 5.10, stories F3, F7, PC18): what the
// engine did in each tab, its automatic pauses and the deletions there, kept per tab in session
// `diagnostics` (the last 50 events; deletions as counts by category and rule, and names, for 10
// minutes; written at most once per 5 s), only for the site the tab is on, and gone with the
// tab. BUILD_REPORT's preview opens and sends nothing, and with the site left out nothing in it
// names the site; OPEN_REPORT opens the GitHub form or the full page's contact form (not for an
// incognito tab, D-19), in the background while the reported tab is live or its window
// fullscreen; the private route's draft is handed over once, for 10 minutes. Only Cookie Jar's
// own pages may ask. Driven through background.js's listeners against the chrome stub and the
// fake clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadBackground, ROOT } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';

// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => (value === undefined ? undefined : structuredClone(value));
// Lets every queued promise chain finish; the fake clock's timers wait for advance().
const flush = () => new Promise((resolve) => setImmediate(resolve));

const SEC = 1000;
const MIN = 60 * SEC;
// A cookie's expiry (s), far beyond the fake clock.
const FAR = 1_800_000_000;
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8')).version;
const START = 'https://start.test/';
const A_URL = 'https://www.a.test/account';
const ISSUE = 'https://github.com/jonathannnty/cookie-jar/issues/new?template=broken-site.yml&';
const FULL_PAGE = 'chrome-extension://cookiejar-test/fullpage/fullpage.html';
// Cookie Jar's own pages, as a message's sender: the popup, and the full page the private
// route opens.
const POPUP = { url: 'chrome-extension://cookiejar-test/popup/popup.html' };
const FULL = { url: `${FULL_PAGE}?panel=contact&report=1&from=1` };

// A cookie as chrome.cookies reports it.
const cookie = (name, domain, extra = {}) => ({
  name, value: '1', domain, path: '/', secure: false, httpOnly: false, hostOnly: !domain.startsWith('.'),
  session: false, expirationDate: FAR, sameSite: 'lax', storeId: '0', ...extra,
});
const sameCookie = (a, b) => a.name === b.name && a.domain === b.domain && a.path === b.path && a.storeId === b.storeId;

// tabs: [{id, url, windowId}] open in a session the worker has run in already (its start
// re-injects nothing), in window 1 unless said; windows: [{id, state}] besides window 1;
// sync: the settings.
function setup({ tabs = [{ id: 1, url: START }], windows = [], sync = {} } = {}) {
  const clock = createClock();
  const chrome = createChrome({ clock });
  Object.assign(chrome._.storage.sync, plain(sync));
  chrome._.storage.session.meta = { startedAt: 0, incognitoReset: false };
  for (const win of [{ id: 1 }, ...windows]) chrome._.addWindow({ incognito: false, type: 'normal', state: 'normal', ...win });
  for (const t of tabs) chrome._.addTab({ id: t.id, windowId: t.windowId || 1, active: false, incognito: false, url: t.url });
  const sent = [];
  chrome._.onTabMessage((tabId, msg, options) => {
    sent.push(plain({ tabId, msg, options }));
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
  const calls = (api) => chrome._.calls.filter((c) => c.api === api).map((c) => plain(c.args));
  const h = {
    clock,
    chrome,
    bg,
    get CJReport() { return bg.get('CJReport'); },
    get CookieJarReport() { return bg.get('CookieJarReport'); },
    async emit(event, ...args) {
      await chrome._.emit(event, ...args);
      await flush();
    },
    // A message through background.js's listener (from the popup unless said); resolves with its reply.
    async message(msg, sender = POPUP) {
      const reply = await chrome._.emit('runtime.onMessage', msg, sender);
      await flush();
      return plain(reply);
    },
    // A new document commits in the tab's top frame at url, and finishes loading.
    async commit(tabId, url, { transition = 'link' } = {}) {
      const documentId = `D${++documents}`;
      chrome._.addTab({ ...chrome._.tabs.get(tabId), url });
      chrome._.setFrames(tabId, [{ frameId: 0, parentFrameId: -1, documentId, url, documentLifecycle: 'active' }]);
      tops.set(tabId, documentId);
      const frame = { tabId, frameId: 0, parentFrameId: -1, documentId, url, documentLifecycle: 'active', frameType: 'outermost_frame' };
      await h.emit('webNavigation.onCommitted', { ...frame, transitionType: transition, transitionQualifiers: [], timeStamp: 0 });
      await h.emit('webNavigation.onCompleted', { ...frame, timeStamp: 0 });
    },
    // The person reloads the tab's page.
    reload: (tabId) => h.commit(tabId, chrome._.tabs.get(tabId).url, { transition: 'reload' }),
    // The tab's top document, as a message's sender: content.js or the engine there.
    sender(tabId) {
      const tab = plain(chrome._.tabs.get(tabId));
      return { tab, frameId: 0, documentId: tops.get(tabId), url: tab.url, documentLifecycle: 'active' };
    },
    // The engine starts in the tab's top document and finds a banner of platform cmp, and
    // Cookie Jar sends it optOut.
    async optOut(tabId, cmp = 'cwarn') {
      const s = h.sender(tabId);
      await h.message({ type: 'init', url: s.url }, s);
      await h.message({ type: 'popupFound', cmp, url: s.url }, s);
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
    cookieNames: () => chrome._.cookies.map((c) => c.name).sort(),
    // The tab closes.
    async close(tabId) {
      const { windowId } = chrome._.tabs.get(tabId);
      chrome._.tabs.delete(tabId);
      await h.emit('tabs.onRemoved', tabId, { windowId, isWindowClosing: false });
    },
    // Chrome swaps in tab tabId, which loaded url out of sight, for tab replacedTabId.
    async replace(replacedTabId, tabId, url) {
      const { windowId } = chrome._.tabs.get(replacedTabId);
      chrome._.addTab({ id: tabId, windowId, active: true, incognito: false, url });
      chrome._.tabs.delete(replacedTabId);
      await h.emit('webNavigation.onTabReplaced', { replacedTabId, tabId, timeStamp: clock.now() });
    },
    // BUILD_REPORT for the tab, from the popup: the site included, no names, nothing said, unless said.
    build: (tabId, over = {}) => h.message({ type: 'BUILD_REPORT', tabId, includeSite: true, includeNames: false, whatHappened: '', ...over }),
    // What session storage holds.
    stored: () => plain(chrome._.storage.session.diagnostics),
    draft: () => plain(chrome._.storage.session.reportDraft),
    // The writes of session `diagnostics` so far.
    writes: () => calls('storage.session.set').filter(([items]) => Object.hasOwn(items, 'diagnostics')).length,
    // The tabs opened so far (tabs.create's properties), and any other window or tab change.
    created: () => calls('tabs.create').map(([props]) => props),
    moved: () => [...calls('tabs.update'), ...calls('windows.create'), ...calls('windows.update')],
  };
  return h;
}

test('the diagnostics keep the last 50 events per tab, and go with the tab', async () => {
  const h = setup({ tabs: [{ id: 1, url: START }, { id: 2, url: START }] });
  // Tab 1: the engine finds a banner, Cookie Jar opts out, and three reloads pause the site.
  await h.commit(1, A_URL);
  await h.optOut(1);
  for (let i = 0; i < 3; i++) {
    await h.clock.advance(2 * SEC);
    await h.reload(1);
  }
  // Tab 2: another site, another banner.
  await h.commit(2, 'https://b.test/');
  await h.optOut(2, 'onetrust');
  // The events, with the state as the report is made last.
  assert.equal((await h.build(1)).fields.diagnostics, [
    'Events (time since the first):',
    '+0s mode simple, auto-reject on, policy active',
    '+0s engine cwarn popup-found',
    '+0s engine cwarn opt-out',
    '+6s auto-pause auto-reloads',
    '+6s mode simple, auto-reject on, policy auto-reloads',
    'Deleted cookies in the last 10 minutes: none',
  ].join('\n'));
  assert.ok((await h.build(2)).fields.diagnostics.includes('+0s engine onetrust opt-out'));

  // Sixty more in tab 1: the last 50 are kept, and tab 2's are its own.
  for (let i = 0; i < 60; i++) h.CJReport.record(1, { kind: 'engine', platform: 'cwarn', action: `step-${i}` }, 'a.test');
  await h.clock.advance(5 * SEC);
  const tab1 = h.stored()['1'];
  assert.equal(tab1.events.length, 50);
  assert.deepEqual(tab1.events.slice(0, 2).map((e) => e.action), ['step-10', 'step-11']);
  assert.equal(tab1.events.at(-1).action, 'step-59');
  assert.deepEqual(h.stored()['2'].events.map((e) => e.action || e.kind), ['mode', 'popup-found', 'opt-out']);
  // The same state again (the next page's init) adds no event.
  const s = h.sender(2);
  await h.message({ type: 'init', url: s.url }, s);
  await h.clock.advance(5 * SEC);
  assert.equal(h.stored()['2'].events.length, 3);

  // Tab 1 closes: its diagnostics go; tab 2's stay.
  await h.close(1);
  await h.clock.advance(5 * SEC);
  assert.deepEqual(Object.keys(h.stored()), ['2']);
});

test('deletions are counted by category and rule over 10 minutes, apart from the events: 1000 deletions leave the engine events in place', async () => {
  // The site's chip turns functional cookies off, and a pattern names ajs_ cookies.
  const sync = { customRules: { domains: [{ domain: 'a.test', overrides: { functional: false } }], blockedPatterns: ['ajs_*'] } };
  const h = setup({ sync });
  await h.commit(1, A_URL);
  await h.optOut(1);
  // The page sets a tracker and an advertising cookie, which the mode deletes; a tracker the
  // pattern names; and a functional cookie, which the chip deletes. 5 s later each is deleted.
  for (const c of [cookie('_fbp', '.a.test'), cookie('IDE', '.a.test'), cookie('ajs_anonymous_id', '.a.test'), cookie('lang', 'a.test')]) {
    await h.setCookie(c);
  }
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.cookieNames(), []);
  const counted = (await h.build(1, { includeNames: true })).fields.diagnostics;
  assert.ok(counted.endsWith([
    'Deleted cookies in the last 10 minutes: 4',
    'by category: tracking 2, advertising 1, functional 1',
    'by rule: mode 2, chip 1, pattern 1',
    'Cookie names (4):',
    'IDE',
    '_fbp',
    'ajs_anonymous_id',
    'lang',
  ].join('\n')), counted);

  // A burst of 1000 deletions: counted, and the engine's events stay.
  for (let i = 0; i < 1000; i++) h.CJReport.deleted(1, { category: 'tracking', rule: 'mode', name: `ajs_${i}`, site: 'a.test' });
  await h.clock.advance(5 * SEC);
  const events = [
    'Events (time since the first):',
    '+0s mode simple, auto-reject on, policy active',
    '+0s engine cwarn popup-found',
    '+0s engine cwarn opt-out',
  ].join('\n');
  const burst = (await h.build(1)).fields.diagnostics;
  assert.ok(burst.startsWith(`${events}\n`), burst);
  assert.ok(burst.includes('\nDeleted cookies in the last 10 minutes: 1004\nby category: tracking 1002, advertising 1, functional 1\nby rule: mode 1002, chip 1, pattern 1'), burst);
  assert.deepEqual(h.stored()['1'].events.map((e) => e.action || e.kind), ['mode', 'popup-found', 'opt-out']);

  // Ten minutes on, the counts and names have gone; the events have not.
  await h.clock.advance(10 * MIN);
  const later = (await h.build(1, { includeNames: true })).fields.diagnostics;
  assert.ok(later.startsWith(`${events}\n`), later);
  assert.ok(later.endsWith('\nDeleted cookies in the last 10 minutes: none\nCookie names: none'), later);
});

test('names: at most 40 per tab, each kept 10 minutes; deletions are written at most once per 5 s', async () => {
  const h = setup();
  await h.commit(1, A_URL);
  const R = h.CJReport;
  const writtenAt = [];
  h.chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'session' && changes.diagnostics) writtenAt.push(h.clock.now());
  });
  const deleted = (name) => R.deleted(1, { category: 'tracking', rule: 'mode', name, site: 'a.test' });

  // 60 names at once: the newest 40 are kept, in one write 5 s later.
  for (let i = 0; i < 60; i++) deleted(`n ${String(i).padStart(2, '0')}`);
  await h.clock.advance(5 * SEC - 1);
  assert.equal(h.writes(), 0, 'nothing written within 5 s');
  await h.clock.advance(1);
  assert.equal(h.writes(), 1, 'one write for the burst');
  const names = () => h.stored()['1'].names.map((n) => n.name);
  assert.deepEqual(names(), Array.from({ length: 40 }, (_, i) => `n${i + 20}`));

  // Four minutes on, n25 is deleted again (its time is new) and so is a new one: the oldest goes.
  await h.clock.advance(4 * MIN);
  deleted('n25');
  deleted('fresh');
  await h.clock.advance(5 * SEC);
  assert.equal(names().length, 40);
  assert.deepEqual(names().slice(-2), ['n25', 'fresh']);
  assert.equal(names().includes('n20'), false);

  // Ten minutes after the first burst only the two of four minutes in are shown, and the
  // next write keeps only them, with the newer one.
  await h.clock.advance(6 * MIN - 5 * SEC);
  const shown = (await h.build(1, { includeNames: true })).fields.diagnostics;
  assert.ok(shown.endsWith('\nCookie names (2):\nfresh\nn25'), shown);
  deleted('last');
  await h.clock.advance(5 * SEC);
  assert.deepEqual(names(), ['n25', 'fresh', 'last']);

  // A steady stream, one deletion every 100 ms for 20 s: a write every 5 s at most.
  writtenAt.length = 0;
  for (let i = 0; i < 200; i++) {
    deleted(`s${i}`);
    await h.clock.advance(100);
  }
  await h.clock.advance(5 * SEC);
  assert.ok(writtenAt.length >= 4 && writtenAt.length <= 5, `${writtenAt.length} writes`);
  for (let i = 1; i < writtenAt.length; i++) assert.ok(writtenAt[i] - writtenAt[i - 1] >= 5 * SEC, JSON.stringify(writtenAt));
});

test('BUILD_REPORT returns the preview and opens nothing', async () => {
  const h = setup();
  await h.commit(1, 'https://www.shop.test/cart/checkout?session=SECRET#pay');
  await h.optOut(1);
  await h.setCookie(cookie('_fbp', '.shop.test', { value: 'VALUE-42' }));
  await h.clock.advance(5 * SEC);

  const reply = await h.build(1, { includeSite: true, includeNames: true, whatHappened: 'Checkout fails.' });
  assert.deepEqual(Object.keys(reply).sort(), ['fields', 'incognito', 'isPublic', 'site', 'text']);
  assert.deepEqual([reply.site, reply.isPublic, reply.incognito], ['shop.test', true, false]);
  assert.equal(reply.text, h.CookieJarReport.textOf(reply.fields));
  assert.deepEqual({ ...reply.fields, diagnostics: undefined }, {
    title: 'Broken site: shop.test', site: 'shop.test', version: VERSION, whatHappened: 'Checkout fails.', diagnostics: undefined,
  });
  assert.ok(reply.text.startsWith(`Site: shop.test\nVersion: ${VERSION}\n\nWhat happened:\nCheckout fails.\n`), reply.text);
  assert.ok(reply.text.includes('\n+0s engine cwarn opt-out\n'), reply.text);
  assert.ok(reply.text.includes('\n_fbp\n'), reply.text);
  for (const leak of ['/cart', 'checkout', 'session', 'SECRET', '#pay', 'www.', 'VALUE-42']) {
    assert.equal(reply.text.includes(leak), false, leak);
  }

  // Unticked: no site and no names. The reply names the site all the same, for the box's label.
  const bare = await h.build(1, { includeSite: false, includeNames: false, whatHappened: '' });
  assert.deepEqual([bare.fields.title, bare.fields.site, bare.fields.whatHappened], ['Broken site', '(not included)', '(not given)']);
  assert.equal(bare.text.includes('shop.test'), false);
  assert.equal(bare.text.includes('_fbp'), false);
  assert.deepEqual([bare.site, bare.isPublic], ['shop.test', true]);

  // A local site is not public: the popup's box starts unticked for it.
  await h.commit(1, 'http://nas.local/admin');
  const local = await h.build(1, { includeSite: false });
  assert.deepEqual([local.site, local.isPublic], ['nas.local', false]);
  assert.equal(local.text.includes('nas'), false);

  // Nothing was opened, stored or sent.
  assert.deepEqual(h.created(), []);
  assert.deepEqual(h.moved(), []);
  assert.equal(h.draft(), undefined);
});

test('OPEN_FULL_PAGE opens the full page in front, and in the background while the tab is live or its window fullscreen', async () => {
  const h = setup({
    tabs: [{ id: 1, url: START }, { id: 2, url: START }, { id: 3, url: START, windowId: 3 }],
    windows: [{ id: 3 }],
  });
  await h.commit(1, 'https://a.test/');
  await h.commit(2, 'https://b.test/');
  await h.commit(3, 'https://c.test/');
  const open = async (msg) => {
    const before = h.created().length;
    const reply = await h.message({ type: 'OPEN_FULL_PAGE', ...msg });
    const made = h.created().slice(before);
    assert.equal(made.length, 1, 'one tab');
    return { reply, tab: made[0] };
  };
  let r = await open({ tabId: 1 });
  assert.deepEqual(r.reply, { ok: true, active: true });
  assert.equal(r.tab.url, `${FULL_PAGE}?from=1`);
  assert.equal(r.tab.active, true);

  r = await open({ tabId: 2, panel: 'site' });
  assert.equal(r.tab.url, `${FULL_PAGE}?from=2&panel=site`);

  r = await open({ tabId: 1, panel: 'automation' });
  assert.equal(r.tab.url, `${FULL_PAGE}?from=1#settings/automation`);
  r = await open({ panel: 'automation' });
  assert.equal(r.tab.url, `${FULL_PAGE}#settings/automation`);
  r = await open({ tabId: 1, panel: 'stats' });
  assert.equal(r.tab.url, `${FULL_PAGE}?from=1`, 'no other panel');

  await h.live(2);
  r = await open({ tabId: 2 });
  assert.deepEqual(r.reply, { ok: true, active: false });
  assert.equal(r.tab.active, false);

  h.chrome._.addWindow({ id: 3, incognito: false, type: 'normal', state: 'fullscreen' });
  r = await open({ tabId: 3 });
  assert.equal(r.tab.active, false);
  assert.equal(r.reply.active, false);

  r = await open({});
  assert.equal(r.tab.url, FULL_PAGE);
  assert.equal(r.tab.active, true);
});

test('OPEN_REPORT opens in the background while the reported tab is live or its window fullscreen, else in front', async () => {
  const h = setup({
    tabs: [{ id: 1, url: START }, { id: 2, url: START }, { id: 3, url: START, windowId: 3 }],
    windows: [{ id: 3 }],
  });
  await h.commit(1, 'https://a.test/');
  await h.commit(2, 'https://b.test/');
  await h.commit(3, 'https://c.test/');
  // OPEN_REPORT with the fields BUILD_REPORT gave: the one tab it opens.
  const open = async (tabId, route) => {
    const { fields } = await h.build(tabId);
    const before = h.created().length;
    assert.deepEqual(await h.message({ type: 'OPEN_REPORT', tabId, route, fields }), { ok: true });
    const made = h.created().slice(before);
    assert.equal(made.length, 1, `${route}: one tab`);
    if (route === 'github') assert.equal(made[0].url, h.CookieJarReport.buildUrl(fields));
    else assert.equal(made[0].url, `${FULL_PAGE}?panel=contact&report=1&from=${tabId}`);
    return made[0];
  };

  // Nothing holds still: in front.
  const github = await open(1, 'github');
  assert.ok(github.url.startsWith(ISSUE), github.url);
  assert.equal(github.active, true);
  assert.equal((await open(1, 'private')).active, true);

  // Tab 2 is in a call: both routes open in the background. Tab 1 is not: in front.
  await h.live(2);
  assert.equal((await open(2, 'github')).active, false);
  assert.equal((await open(2, 'private')).active, false);
  assert.equal((await open(1, 'github')).active, true);

  // Tab 3's window goes fullscreen: in the background.
  h.chrome._.addWindow({ id: 3, incognito: false, type: 'normal', state: 'fullscreen' });
  assert.equal((await open(3, 'github')).active, false);
  assert.equal((await open(3, 'private')).active, false);

  // A route it does not know opens nothing.
  const { fields } = await h.build(1);
  const before = h.created().length;
  assert.deepEqual(await h.message({ type: 'OPEN_REPORT', tabId: 1, route: 'email', fields }), { ok: false });
  assert.equal(h.created().length, before);
});

test('the private route stores the draft; TAKE_REPORT_DRAFT returns it once, and nothing older than 10 minutes', async () => {
  const h = setup();
  await h.commit(1, 'https://a.test/');
  const { fields, text } = await h.build(1, { whatHappened: 'Blank page.' });
  const sendPrivately = () => h.message({ type: 'OPEN_REPORT', tabId: 1, route: 'private', fields });

  assert.deepEqual(await sendPrivately(), { ok: true });
  assert.deepEqual(h.created(), [{ url: `${FULL_PAGE}?panel=contact&report=1&from=1`, active: true, windowId: 1 }]);
  assert.deepEqual(h.draft(), { text, at: h.clock.now(), incognito: false });
  assert.deepEqual(await h.message({ type: 'TAKE_REPORT_DRAFT' }, FULL), { text });
  assert.equal(h.draft(), undefined, 'taken, it is gone');
  assert.equal(await h.message({ type: 'TAKE_REPORT_DRAFT' }, FULL), null);

  // One draft at a time: the next replaces it.
  await sendPrivately();
  const other = await h.build(1, { whatHappened: 'Still blank.' });
  await h.message({ type: 'OPEN_REPORT', tabId: 1, route: 'private', fields: other.fields });
  assert.equal(h.draft().text, other.text);

  // A draft nobody takes goes 10 minutes after it was made.
  await h.clock.advance(10 * MIN - 1);
  assert.equal(h.draft().text, other.text);
  await h.clock.advance(1);
  assert.equal(h.draft(), undefined);
  assert.equal(await h.message({ type: 'TAKE_REPORT_DRAFT' }, FULL), null);

  // One an earlier worker left, 10 minutes old, is not handed over, and goes.
  h.chrome._.storage.session.reportDraft = { text: 'old', at: h.clock.now() - 10 * MIN, incognito: false };
  assert.equal(await h.message({ type: 'TAKE_REPORT_DRAFT' }, FULL), null);
  assert.equal(h.draft(), undefined);
});

test('diagnostics stay bounded: 200 tabs of 1000 events and 1000 deletions keep 50 events, 10 count buckets and 40 names per tab', async () => {
  const tabs = Array.from({ length: 200 }, (_, i) => ({ id: i + 1, url: `https://site${i}.test/` }));
  const h = setup({ tabs });
  const R = h.CJReport;
  // For 20 minutes, each minute: 50 events and 50 deletions in every tab.
  for (let minute = 0; minute < 20; minute++) {
    for (const { id } of tabs) {
      for (let i = 0; i < 50; i++) {
        R.record(id, { kind: 'engine', platform: 'cwarn', action: `a${minute}-${i}`, why: 'typing' }, `site${id - 1}.test`);
        R.deleted(id, { category: 'tracking', rule: 'mode', name: `ajs_${minute}_${i}`, site: `site${id - 1}.test` });
      }
    }
    await h.clock.advance(MIN);
  }
  const stored = h.stored();
  assert.equal(Object.keys(stored).length, 200);
  for (const [id, entry] of Object.entries(stored)) {
    assert.deepEqual([entry.events.length, entry.counts.length, entry.names.length], [50, 10, 40], `tab ${id}`);
  }
  const size = JSON.stringify(stored).length;
  assert.ok(size < 2_500_000, `${size} characters stored`);

  // The tabs close: nothing is left, and the key goes.
  for (const { id } of tabs) await h.close(id);
  await h.clock.advance(5 * SEC);
  assert.equal(h.stored(), undefined);
});

test('a tab Chrome replaced counts as a closed one: its diagnostics go', async () => {
  const h = setup();
  await h.commit(1, A_URL);
  await h.optOut(1);
  await h.clock.advance(5 * SEC);
  assert.deepEqual(Object.keys(h.stored()), ['1']);

  await h.replace(1, 2, 'https://a.test/next');
  await h.clock.advance(5 * SEC);
  assert.equal(h.stored(), undefined);
  // The tab that took its place starts with nothing of the old one's.
  const next = (await h.build(2)).fields.diagnostics;
  assert.equal(next.includes('engine'), false, next);
});

test('from a content script, BUILD_REPORT, OPEN_REPORT and TAKE_REPORT_DRAFT are refused and reveal nothing', async () => {
  const h = setup({ tabs: [{ id: 1, url: START }, { id: 2, url: START }] });
  await h.commit(1, A_URL);
  await h.optOut(1);
  await h.setCookie(cookie('_fbp', '.a.test'));
  await h.clock.advance(5 * SEC);
  await h.commit(2, 'https://evil.test/');
  const { fields } = await h.build(1, { includeNames: true });
  await h.message({ type: 'OPEN_REPORT', tabId: 1, route: 'private', fields });
  const opened = h.created().length;
  const draft = h.draft();
  assert.ok(draft);

  // content.js in the reported tab, a page in another tab, and a sender with no page at all:
  // no reply (CJMessages.handle).
  for (const sender of [h.sender(1), h.sender(2), {}]) {
    const label = JSON.stringify(sender.url);
    assert.equal(await h.message({ type: 'BUILD_REPORT', tabId: 1, includeSite: true, includeNames: true, whatHappened: '' }, sender), undefined, label);
    assert.equal(await h.message({ type: 'OPEN_REPORT', tabId: 1, route: 'github', fields }, sender), undefined, label);
    assert.equal(await h.message({ type: 'OPEN_REPORT', tabId: 2, route: 'private', fields: { ...fields, diagnostics: 'forged' } }, sender), undefined, label);
    assert.equal(await h.message({ type: 'TAKE_REPORT_DRAFT' }, sender), undefined, label);
  }
  assert.equal(h.created().length, opened, 'nothing opened');
  assert.deepEqual(h.draft(), draft, 'the draft is as it was');
  // The full page still gets it.
  assert.deepEqual(await h.message({ type: 'TAKE_REPORT_DRAFT' }, FULL), { text: draft.text });
});

// F3's Must and spec 5.10's "deleted cookies for the site": a report carries only what was
// recorded while the tab was on the site it reports. A commit to another site starts the tab's
// diagnostics over; one within the site keeps them, so a reload loop stays in view. A page's
// message that comes late, after the tab moved on, stays out; one that comes before its own
// page's commit is in.
test('a report carries only what was recorded while the tab was on its site: a commit to another site starts it over, one within the site keeps it', async () => {
  const h = setup();
  const R = h.CJReport;
  await h.commit(1, A_URL);
  await h.optOut(1, 'shop-rule');
  await h.setCookie(cookie('_fbp', '.a.test'));
  await h.clock.advance(5 * SEC);
  const a = await h.build(1, { includeNames: true });
  assert.ok(a.text.includes('\n+0s engine shop-rule opt-out\n') && a.text.includes('\n_fbp\n'), a.text);

  // A link within the site, then a reload: the same site, so everything stays.
  await h.commit(1, 'https://a.test/next');
  await h.reload(1);
  const same = await h.build(1, { includeNames: true });
  assert.ok(same.text.includes('\n+0s engine shop-rule opt-out\n') && same.text.includes('\n_fbp\n'), same.text);
  assert.ok(same.text.includes('\nDeleted cookies in the last 10 minutes: 1\n'), same.text);

  // The tab moves on to b.test: its report has nothing of a.test's, and neither has storage.
  const last = h.sender(1); // a.test's page, as its messages carry it
  await h.commit(1, 'https://b.test/');
  const b = await h.build(1, { includeNames: true });
  for (const leak of ['shop-rule', '_fbp', 'a.test']) assert.equal(b.text.includes(leak), false, `${leak} in ${b.text}`);
  assert.ok(b.text.includes('\nDeleted cookies in the last 10 minutes: none\nCookie names: none'), b.text);
  await h.clock.advance(5 * SEC);
  assert.equal(/shop-rule|_fbp/.test(JSON.stringify(h.stored() || {})), false, 'nor does storage');

  // A report a.test's page sent as the tab moved on (Chrome gives the tab's new URL with it),
  // and a deletion counted for a.test, come late: they are not b.test's. b.test's own are.
  await h.message({ type: 'optOutResult', cmp: 'late-rule', result: false }, { ...last, tab: { ...last.tab, url: 'https://b.test/' } });
  R.deleted(1, { category: 'tracking', rule: 'mode', name: 'late_name', site: 'a.test' });
  await h.optOut(1, 'onetrust');
  const b2 = await h.build(1, { includeNames: true });
  assert.ok(b2.text.includes('engine onetrust opt-out'), b2.text);
  for (const leak of ['late-rule', 'late_name', 'shop-rule']) assert.equal(b2.text.includes(leak), false, `${leak} in ${b2.text}`);

  // A page's first message can come before its commit: what it says is kept for its site.
  R.record(1, { kind: 'engine', platform: 'early-rule', action: 'detected' }, 'c.test');
  await h.commit(1, 'https://c.test/');
  const c = await h.build(1);
  assert.ok(c.text.includes('engine early-rule detected'), c.text);
  assert.equal(c.text.includes('onetrust'), false, c.text);
});

// F3's Must, "The site appears only while its box stays ticked": left out, nothing names it,
// the engine's rule for the site included. A rule the engine's data limits to certain sites (a
// URL pattern) shows as "site-specific rule", as does one with the site in its name; so does a
// cookie name with the site in it, as "site-specific name". onetrust, a rule for every site,
// shows as it is.
test('with the site left out, rules limited to certain sites, and rules and cookie names with the site in them, show as site-specific', async () => {
  const h = setup();
  const R = h.CJReport;
  // A rule the engine's data limits to certain sites, named after none of this one.
  const rules = JSON.parse(fs.readFileSync(path.join(ROOT, 'vendor/autoconsent/rules/compact-rules.json'), 'utf8'));
  const [, limited] = rules.r.find((rule) => rule[3] && /^[A-Za-z0-9_.-]+$/.test(rule[1]) && !/amazon/i.test(rule[1]));
  await h.commit(1, 'https://www.amazon.com/gp/cart');
  await h.optOut(1, 'amazon.com');
  for (const platform of ['Amazon', limited, 'onetrust']) R.record(1, { kind: 'engine', platform, action: 'detected' }, 'amazon.com');
  for (const name of ['session-id-amazon', '_fbp']) R.deleted(1, { category: 'tracking', rule: 'mode', name, site: 'amazon.com' });

  const left = await h.build(1, { includeSite: false, includeNames: true });
  assert.equal(left.site, 'amazon.com', 'the reply names the site all the same, for the box');
  const link = decodeURIComponent(h.CookieJarReport.buildUrl(left.fields));
  for (const [label, output] of [['text', left.text], ['link', link]]) {
    assert.equal(/amazon/i.test(output), false, `${label}: ${output}`);
    assert.equal(output.includes(limited), false, `${label}: ${limited}`);
    for (const shown of ['engine site-specific rule popup-found', 'engine site-specific rule opt-out', 'engine onetrust detected', '\n_fbp\nsite-specific name']) {
      assert.ok(output.includes(shown), `${label}: ${shown} in ${output}`);
    }
  }
  assert.equal((left.text.match(/engine site-specific rule detected/g) || []).length, 2, left.text);

  // Ticked: the site is in the report, and the rules and names show as they are.
  const ticked = await h.build(1, { includeSite: true, includeNames: true });
  for (const shown of ['Site: amazon.com', 'engine amazon.com opt-out', 'engine Amazon detected', `engine ${limited} detected`, '\nsession-id-amazon\n']) {
    assert.ok(ticked.text.includes(shown), `${shown} in ${ticked.text}`);
  }
});

// D-19: an incognito tab's report is shown only in incognito contexts. Cookie Jar's full page
// would open in a regular window (spanning mode), so the private route is not taken for one:
// no draft is stored, no tab opens. The GitHub form opens as a web page in its own window.
test('from an incognito tab, BUILD_REPORT says so, and OPEN_REPORT refuses the private route: no draft, no tab; GitHub opens in its window', async () => {
  const h = setup({ windows: [{ id: 2, incognito: true }] });
  h.chrome._.addTab({ id: 2, windowId: 2, active: false, incognito: true, url: START });
  await h.commit(1, 'https://a.test/');
  await h.commit(2, 'https://private.test/');
  assert.equal((await h.build(1)).incognito, false);
  const built = await h.build(2);
  assert.equal(built.incognito, true);

  assert.deepEqual(await h.message({ type: 'OPEN_REPORT', tabId: 2, route: 'private', fields: built.fields }), { ok: false });
  assert.equal(h.draft(), undefined, 'no draft');
  assert.deepEqual(h.created(), [], 'no tab');

  assert.deepEqual(await h.message({ type: 'OPEN_REPORT', tabId: 2, route: 'github', fields: built.fields }), { ok: true });
  assert.deepEqual(h.created().map(({ windowId, active }) => ({ windowId, active })), [{ windowId: 2, active: true }]);

  // A tab that can no longer be read may have been incognito: refused too.
  await h.close(2);
  assert.deepEqual(await h.message({ type: 'OPEN_REPORT', tabId: 2, route: 'private', fields: built.fields }), { ok: false });
  assert.equal(h.draft(), undefined);
  assert.equal(h.created().length, 1);
});
