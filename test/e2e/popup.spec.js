// The popup (stories F1, G1, G4). Its status line names every reason Cookie Jar acts or
// stands down on the tab, each with an action that does what it says; "Something
// broken?" pauses the site live; the three rows act on all sites. The popup is opened
// as a page in an inactive tab of the window, so its active tab is the scenario's page.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.js';
import { prepareExtension, launch, tabIdOf, waitForState, waitForSettled } from './harness.js';

const WIDTH = 374;
const HEIGHT = 353;
const ROW_LABELS = ['Auto-reject banners', 'Block trackers & ads', 'Keep site preferences'];

let server;
let ctx;

before(async () => {
  server = await startServer();
  ctx = await launch({ extensionDir: await prepareExtension() });
  // The first-open view has been answered (popup-first-open shows it).
  await setNotices({ firstOpen: 'shown' });
});

after(async () => {
  try {
    await ctx?.close();
  } finally {
    await server?.close();
  }
});

// local.notices, as the worker reads and writes them.
const setNotices = (notices) => ctx.sw.evaluate((n) => chrome.storage.local.set({ notices: n }), notices);
const getNotices = () => ctx.sw.evaluate(async () => (await chrome.storage.local.get('notices')).notices);

const pausedSites = () => ctx.sw.evaluate(async () => (await chrome.storage.sync.get('pausedSites')).pausedSites || []);
const resume = (site) => ctx.sw.evaluate((s) => CJMessages.handle({ type: 'RESUME_SITE', site: s, incognito: false }, {}), site);
const prefs = () => ctx.sw.evaluate(async () => CookiePrefs.mergePrefs((await chrome.storage.sync.get('preferences')).preferences));
const setPrefs = (over) => ctx.sw.evaluate(async (o) => {
  const { preferences } = await chrome.storage.sync.get('preferences');
  await chrome.storage.sync.set({ preferences: { ...CookiePrefs.mergePrefs(preferences), ...o } });
}, over);

const SIMPLE_DEFAULTS = { necessary: true, functional: true, optional: false };

// Resolves once check() resolves true; an error naming what if it has not after timeout ms.
async function until(what, check, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (!await check()) {
    if (Date.now() >= deadline) throw new Error(`Timed out after ${timeout} ms waiting until ${what}`);
    await sleep(200);
  }
}

// From now on the worker's handler fails for these message types, as a handler that
// throws would: the popup gets no answer from it (undefined). failNothing() undoes it.
const failMessages = (types) => ctx.sw.evaluate((list) => {
  self.__realHandle = self.__realHandle || CJMessages.handle;
  const real = self.__realHandle;
  CJMessages.handle = (msg, sender) => (list.includes(msg && msg.type) ? Promise.reject(new Error('test: no answer')) : real(msg, sender));
}, types);
const failNothing = () => ctx.sw.evaluate(() => {
  if (self.__realHandle) CJMessages.handle = self.__realHandle;
  delete self.__realHandle;
});

// The toast's text, once it reads text.
const waitForToast = (popup, text) => popup.waitForFunction((expected) => document.getElementById('toast').textContent === expected, text);

// From now on the page's chrome.storage.sync answers a read ms later, as a busy sync
// area might; the read itself sees what is stored when it is made.
const slowReads = (page, ms) => page.evaluate((delay) => {
  const area = chrome.storage.sync;
  const get = area.get.bind(area);
  area.get = (...args) => get(...args).then((items) => new Promise((resolve) => setTimeout(() => resolve(items), delay)));
}, ms);
// From now on the page's chrome.storage.sync writes fail, as a write over the quota does.
const failWrites = (page) => page.evaluate(() => {
  chrome.storage.sync.set = () => Promise.reject(new Error('test: QUOTA_BYTES_PER_ITEM quota exceeded'));
});

const hasEngineStyle = (page) => page.evaluate(() => Boolean(document.querySelector('style#autoconsent-css-rules')));
const cookieNames = (page) => page.evaluate(() => document.cookie.split('; ').filter(Boolean).map((c) => c.split('=')[0]).sort());

// path on host in a new tab, once the engine is done with it.
async function openPage(t, host, path) {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url(host, path));
  const tabId = await tabIdOf(ctx.sw, page);
  await waitForSettled(ctx.sw, tabId);
  return { page, tabId };
}

// The popup, as a page in an inactive tab of the window whose active tab is page's (or
// whichever is active), at the popup's size, once its status line shows.
async function openPopup(t, page, { ready = '#statusRows .status-row' } = {}) {
  if (page) await page.bringToFront();
  const opened = ctx.context.waitForEvent('page', { predicate: (p) => p.url().endsWith('/popup/popup.html') });
  await ctx.sw.evaluate(() => chrome.tabs.create({ url: chrome.runtime.getURL('popup/popup.html'), active: false }));
  const popup = await opened;
  t.after(() => popup.close());
  await popup.setViewportSize({ width: WIDTH, height: HEIGHT });
  await popup.waitForSelector(ready);
  return popup;
}

// The status line's texts, top first.
const statusOf = (popup) => popup.locator('#statusRows .status-text').allTextContents();

// Resolves once the status line shows exactly texts.
async function waitForStatus(popup, texts) {
  try {
    await popup.waitForFunction((expected) => JSON.stringify([...document.querySelectorAll('#statusRows .status-text')]
      .map((el) => el.textContent)) === JSON.stringify(expected), texts, { timeout: 10000 });
  } catch (err) {
    throw new Error(`The status line shows ${JSON.stringify(await statusOf(popup))}, not ${JSON.stringify(texts)}: ${err.message}`);
  }
}

// The modes the status line's dots show, top first.
const dotsOf = (popup) => popup.evaluate(() => [...document.querySelectorAll('#statusRows .status-dot')]
  .map((dot) => [...dot.classList].find((name) => name.startsWith('status-dot--'))));

// The status line's action button with this label.
const action = (popup, label) => popup.locator('#statusRows .status-action', { hasText: label });

// The status line, the notes and the three rows fit the popup with no scrollbar.
async function assertFits(popup, state) {
  const size = await popup.evaluate(() => {
    const body = document.getElementById('widgetBody');
    return { page: document.scrollingElement.scrollHeight, body: body.scrollHeight, room: body.clientHeight };
  });
  // Ruling 5's check. It cannot fail as the popup is laid out: the widget is a fixed
  // 353 px box that clips what overflows it (popup.css). The jar body's check below is
  // the one that catches content that does not fit.
  assert.ok(size.page <= HEIGHT, `${state}: the page is ${size.page} px high`);
  assert.ok(size.body <= size.room, `${state}: the jar body holds ${size.body} px in ${size.room} px`);
  const rows = popup.locator('#rows .toggle-row');
  assert.deepEqual(await rows.locator('.toggle-label').allTextContents(), ROW_LABELS, `${state}: the three rows`);
  for (let i = 0; i < 3; i++) assert.ok(await rows.nth(i).isVisible(), `${state}: row ${i} shows`);
}

// Whether the ‖ button shows the site as paused.
const pauseShown = (popup) => popup.evaluate(() => document.getElementById('btnPause').classList.contains('paused'));

const visibleSheetButtons = (popup) => popup.locator('#brokenSheet .settings-footer .btn:visible').allTextContents();
const focusedId = (popup) => popup.evaluate(() => document.activeElement && document.activeElement.id);

test('popup-states: active, then paused by the ‖ button, then [Resume] gives Active here again', { timeout: 90000 }, async (t) => {
  t.after(() => resume('cwarn.test'));
  const { page } = await openPage(t, 'cwarn.test', '/cwarn.html');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  assert.deepEqual(await dotsOf(popup), ['status-dot--active']);
  assert.equal(await popup.locator('#btnBroken').textContent(), 'Something broken?');
  assert.equal(await popup.locator('#statusLine').getAttribute('aria-live'), 'polite');
  assert.match(await popup.locator('#siteLabel').textContent(), /^cwarn\.test · /);
  assert.equal(await popup.locator('#btnPause').isVisible(), true);
  assert.equal(await pauseShown(popup), false);
  await assertFits(popup, 'active');
  assert.equal(await hasEngineStyle(page), true, 'the engine hid the banner');

  await popup.click('#btnPause');
  await waitForStatus(popup, ['Paused on cwarn.test']);
  assert.deepEqual(await dotsOf(popup), ['status-dot--stand-down']);
  assert.equal(await popup.locator('#toast').textContent(), 'Protection paused on cwarn.test');
  assert.deepEqual(await pausedSites(), ['cwarn.test']);
  assert.equal(await pauseShown(popup), true);
  await page.waitForFunction(() => !document.querySelector('style#autoconsent-css-rules'), null, { timeout: 5000 });
  await assertFits(popup, 'paused');

  await action(popup, 'Resume').click();
  await waitForStatus(popup, ['Active here']);
  assert.deepEqual(await pausedSites(), []);
  assert.equal(await pauseShown(popup), false);
});

test('popup-states: a local site stands down, and [Run on local sites] turns the switch on', { timeout: 90000 }, async (t) => {
  t.after(() => setPrefs({ runOnLocalSites: false }));
  const { page } = await openPage(t, 'localhost', '/cwarn.html');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Local site: Cookie Jar stays out of the way']);
  assert.equal((await prefs()).runOnLocalSites, false);
  await action(popup, 'Run on local sites').click();
  await popup.waitForFunction(() => document.getElementById('toast').textContent === 'On for local sites. Reload the tab to apply.');
  assert.equal((await prefs()).runOnLocalSites, true);
});

test("popup-states: a chrome:// page shows Cookie Jar doesn't run there, and its sheet offers only Done", { timeout: 90000 }, async (t) => {
  const tab = await ctx.sw.evaluate(() => chrome.tabs.create({ url: 'chrome://version', active: true }));
  t.after(() => ctx.sw.evaluate((id) => chrome.tabs.remove(id), tab.id));
  const popup = await openPopup(t);
  await waitForStatus(popup, ["Cookie Jar doesn't run on this page"]);
  assert.equal(await popup.locator('#btnPause').isVisible(), false, 'nothing to pause');
  assert.equal(await popup.locator('#siteLabel').textContent(), '');

  await popup.click('#btnBroken');
  assert.equal(await popup.locator('#brokenText').textContent(), 'Cookie Jar is not acting on this page.');
  assert.deepEqual(await visibleSheetButtons(popup), ['Done']);
  await popup.click('#btnSheetDone');
  assert.equal(await popup.locator('#brokenSheet').isVisible(), false);
});

test('popup-states: a tab waiting after an update, and [Reload this tab] reloads it', { timeout: 90000 }, async (t) => {
  const { page, tabId } = await openPage(t, 'waiting.test', '/cwarn.html');
  // As the worker's start after an update flags a page it found open (CJLifecycle).
  await ctx.sw.evaluate((id) => CJTabs.flagPages([{ tabId: id, page: null, flags: { unknown: true } }]), tabId);
  await page.evaluate(() => { window.__loaded = 'before'; });
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Cookie Jar just updated: waiting for this tab']);
  assert.deepEqual(await dotsOf(popup), ['status-dot--stand-down']);
  const reloaded = page.waitForEvent('load');
  await action(popup, 'Reload this tab').click();
  await reloaded;
  assert.equal(await page.evaluate(() => window.__loaded), undefined, 'the page reloaded');
  await waitForStatus(popup, ['Active here']);
});

test('popup-states: with auto-reject off, a paused site reads "Paused on cwarn.test" over "Banners left to you on all sites"', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([resume('cwarn.test'), setPrefs({ autoConsent: { enabled: true } })]));
  const { page } = await openPage(t, 'cwarn.test', '/cwarn.html');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  await popup.locator('#rows .cookie-toggle:has(#tog-banners)').click();
  await waitForStatus(popup, ['Active here (banners left to you on all sites)']);
  await popup.click('#btnPause');
  await waitForStatus(popup, ['Paused on cwarn.test', 'Banners left to you on all sites']);
  await assertFits(popup, 'paused, auto-reject off');
});

test('popup-states: while a tab waits for content.js, the status line follows its record', { timeout: 90000 }, async (t) => {
  const { page, tabId } = await openPage(t, 'report.test', '/cwarn.html');
  await ctx.sw.evaluate((id) => CJTabs.flagPages([{ tabId: id, page: null, flags: { unknown: true } }]), tabId);
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Cookie Jar just updated: waiting for this tab']);
  // content.js reports from the page's top document: no reload, and no event for the tab.
  await ctx.sw.evaluate(async (id) => {
    const main = (await chrome.webNavigation.getAllFrames({ tabId: id })).find((f) => f.frameId === 0);
    await CJTabs.recordContentReady(
      { tab: { id, incognito: false }, frameId: 0, documentId: main.documentId, documentLifecycle: 'active' },
      { top: true, url: main.url, legacyTraces: false },
    );
  }, tabId);
  await waitForStatus(popup, ['Active here']);
});

test('popup-states: a page left covered shows its automatic pause, and [Turn back on] ends it', { timeout: 90000 }, async (t) => {
  const { page, tabId } = await openPage(t, 'overlay.test', '/cmp-leftover-overlay.html');
  const autoPause = () => ctx.sw.evaluate(async () => ((await chrome.storage.local.get('autoPauses')).autoPauses || {})['overlay.test'] || null);
  await waitForState(ctx.sw, tabId, async () => Boolean(await autoPause()), { timeout: 20000 });
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Banner handling off here: page looked blocked']);
  assert.deepEqual(await dotsOf(popup), ['status-dot--banners-off']);
  await action(popup, 'Turn back on').click();
  await waitForStatus(popup, ['Active here']);
  assert.equal(await autoPause(), null, 'the automatic pause is gone');
});

test('popup-states: "N blocked" counts the deletions on the tab', { timeout: 90000 }, async (t) => {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('count.test', '/trackers.html'));
  const tabId = await tabIdOf(ctx.sw, page);
  // _gcl_au and _fbp go after their grace; sessionid and lang stay.
  await waitForState(ctx.sw, tabId, () => ctx.sw.evaluate((id) => CJTabs.blockedCount(id) === 2, tabId), { timeout: 20000 });
  const popup = await openPopup(t, page);
  await popup.waitForFunction(() => document.getElementById('siteLabel').textContent !== '');
  assert.equal(await popup.locator('#siteLabel').textContent(), 'count.test · 2 blocked');
});

test('popup-rows: each row writes its setting for all sites; [Turn on] and the trackers row reach the open page', { timeout: 90000 }, async (t) => {
  t.after(() => setPrefs({ autoConsent: { enabled: true }, simple: SIMPLE_DEFAULTS }));
  // Trackers are kept: the page's _fbp and _gcl_au outlast their grace.
  await setPrefs({ simple: { ...SIMPLE_DEFAULTS, optional: true } });
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('rows.test', '/trackers.html'));
  await sleep(6500);
  assert.deepEqual(await cookieNames(page), ['_fbp', '_gcl_au', 'lang', 'sessionid']);
  const popup = await openPopup(t, page);
  const toggle = (id) => popup.locator(`#rows .cookie-toggle:has(#tog-${id})`);
  const checked = () => popup.evaluate(() => ['banners', 'trackers', 'functional'].map((id) => document.getElementById(`tog-${id}`).checked));
  await waitForStatus(popup, ['Trackers are not deleted on any site (your settings)']);
  assert.deepEqual(await checked(), [true, false, true]);

  // [Turn on] deletes trackers again, on the open page too (APPLY_PREFS for this tab).
  await action(popup, 'Turn on').click();
  await waitForStatus(popup, ['Active here']);
  assert.equal((await prefs()).simple.optional, false);
  assert.deepEqual(await checked(), [true, true, true]);
  await until('the page\'s trackers are gone', async () => JSON.stringify(await cookieNames(page)) === '["lang","sessionid"]');

  // The trackers row: off, then on, which reaches the page's cookies set meanwhile.
  await toggle('trackers').click();
  await waitForStatus(popup, ['Trackers are not deleted on any site (your settings)']);
  assert.equal((await prefs()).simple.optional, true);
  await page.evaluate(() => { document.cookie = `_fbp=2; path=/; max-age=${365 * 86400}`; });
  await sleep(6000);
  assert.ok((await cookieNames(page)).includes('_fbp'), 'kept while the row is off');
  await toggle('trackers').click();
  await waitForStatus(popup, ['Active here']);
  await until('the page\'s _fbp is gone', async () => !(await cookieNames(page)).includes('_fbp'));

  // The banners row.
  await toggle('banners').click();
  await waitForStatus(popup, ['Active here (banners left to you on all sites)']);
  assert.equal((await prefs()).autoConsent.enabled, false);
  await toggle('banners').click();
  await waitForStatus(popup, ['Active here']);
  assert.equal((await prefs()).autoConsent.enabled, true);

  // Keep site preferences.
  await toggle('functional').click();
  await until('simple.functional is off', async () => (await prefs()).simple.functional === false);
  await toggle('functional').click();
  await until('simple.functional is on', async () => (await prefs()).simple.functional === true);
  assert.deepEqual(await checked(), [true, true, true]);
});

test('popup-rows: two quick row changes are both stored', { timeout: 90000 }, async (t) => {
  t.after(() => setPrefs({ autoConsent: { enabled: true }, simple: SIMPLE_DEFAULTS }));
  await setPrefs({ autoConsent: { enabled: true }, simple: SIMPLE_DEFAULTS });
  const { page } = await openPage(t, 'quick.test', '/cwarn.html');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  // Each read takes a while, so the second change comes before the first is stored.
  await slowReads(popup, 500);
  await popup.locator('#rows .cookie-toggle:has(#tog-banners)').click();
  await popup.locator('#rows .cookie-toggle:has(#tog-functional)').click();
  await until('both changes are stored', async () => {
    const stored = await prefs();
    return stored.autoConsent.enabled === false && stored.simple.functional === false;
  }, 6000);
});

test('popup-rows: a row change that cannot be stored says so, and the switch shows what is stored', { timeout: 90000 }, async (t) => {
  t.after(() => setPrefs({ simple: SIMPLE_DEFAULTS }));
  await setPrefs({ simple: SIMPLE_DEFAULTS });
  const { page } = await openPage(t, 'nosave.test', '/cwarn.html');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  await failWrites(popup);
  await popup.locator('#rows .cookie-toggle:has(#tog-functional)').click();
  await waitForToast(popup, 'The change was not saved. Try again.');
  await popup.waitForFunction(() => document.getElementById('tog-functional').checked === true);
  assert.equal((await prefs()).simple.functional, true, 'nothing stored');
});

test('popup-states: [Run on local sites] and [Turn on] that cannot be stored say so, and the popup shows what is stored', { timeout: 90000 }, async (t) => {
  t.after(() => setPrefs({ runOnLocalSites: false, simple: SIMPLE_DEFAULTS }));
  const cases = [
    { host: 'localhost', label: 'Run on local sites', status: 'Local site: Cookie Jar stays out of the way', simple: SIMPLE_DEFAULTS },
    { host: 'turnon.test', label: 'Turn on', status: 'Trackers are not deleted on any site (your settings)', simple: { ...SIMPLE_DEFAULTS, optional: true } },
  ];
  for (const { host, label, status, simple } of cases) {
    await setPrefs({ runOnLocalSites: false, simple });
    const { page } = await openPage(t, host, '/cwarn.html');
    const popup = await openPopup(t, page);
    const errors = [];
    popup.on('pageerror', (err) => errors.push(err.message));
    await waitForStatus(popup, [status]);
    await failWrites(popup);
    // The trackers switch is made to show what is not stored: only a render puts it back.
    const shown = await popup.evaluate(() => document.getElementById('tog-trackers').checked);
    await popup.evaluate((checked) => { document.getElementById('tog-trackers').checked = checked; }, !shown);
    await action(popup, label).click();
    await waitForToast(popup, 'The change was not saved. Try again.');
    await popup.waitForFunction((checked) => document.getElementById('tog-trackers').checked === checked, shown);
    await waitForStatus(popup, [status]);
    assert.equal(await action(popup, label).count(), 1, `${label}: still offered`);
    const stored = await prefs();
    assert.deepEqual([stored.runOnLocalSites, stored.simple.optional], [false, simple.optional], `${label}: nothing stored`);
    assert.deepEqual(errors, [], `${label}: no error in the popup`);
  }
});

test('popup-broken-flow: Something broken? pauses the site live, then offers Reload page and Done', { timeout: 90000 }, async (t) => {
  t.after(() => resume('broken.test'));
  const { page, tabId } = await openPage(t, 'broken.test', '/cwarn.html');
  assert.equal(await hasEngineStyle(page), true, 'the engine hid the banner');
  await page.evaluate(() => { window.__loaded = 'before'; });
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);

  // Escape closes the sheet, and focus goes back to the link; so does Cancel. Nothing is paused.
  await popup.click('#btnBroken');
  assert.equal(await popup.locator('#brokenTitle').textContent(), 'Something broken?');
  assert.equal(await popup.locator('#brokenSheet').getAttribute('aria-describedby'), 'brokenText');
  assert.equal(await popup.locator('#brokenText').textContent(), 'Pause Cookie Jar on broken.test? It stops changing this site right away.');
  assert.deepEqual(await visibleSheetButtons(popup), ['Pause on this site', 'Cancel']);
  await popup.keyboard.press('Escape');
  assert.equal(await popup.locator('#brokenSheet').isVisible(), false, 'Escape closes it');
  assert.equal(await focusedId(popup), 'btnBroken');
  await popup.click('#btnBroken');
  await popup.click('#btnSheetCancel');
  assert.equal(await popup.locator('#brokenSheet').isVisible(), false, 'Cancel closes it');
  assert.equal(await focusedId(popup), 'btnBroken');
  assert.deepEqual(await pausedSites(), []);

  // Pause on this site: paused at once, the engine's style leaves the page, and nothing reloads.
  await popup.click('#btnBroken');
  await popup.click('#btnSheetPause');
  await popup.waitForFunction(() => document.querySelector('#btnSheetReload:not(.hidden)'));
  assert.deepEqual(await pausedSites(), ['broken.test']);
  await page.waitForFunction(() => !document.querySelector('style#autoconsent-css-rules'), null, { timeout: 5000 });
  assert.equal(await page.locator('#cwarn-box').isVisible(), true, 'the banner is back');
  assert.equal(await page.evaluate(() => window.__loaded), 'before', 'the page did not reload');
  assert.equal(await popup.locator('#brokenText').textContent(), 'Paused on broken.test');
  assert.deepEqual(await visibleSheetButtons(popup), ['Reload page', 'Done']);
  await waitForStatus(popup, ['Paused on broken.test']);

  // Reload page reloads the scenario's tab.
  const reloaded = page.waitForEvent('load');
  await popup.click('#btnSheetReload');
  await reloaded;
  assert.equal(await page.evaluate(() => window.__loaded), undefined, 'the page reloaded');
  assert.equal(await tabIdOf(ctx.sw, page), tabId);

  await popup.click('#btnSheetDone');
  assert.equal(await popup.locator('#brokenSheet').isVisible(), false, 'Done closes it');
  assert.equal(await focusedId(popup), 'btnBroken');
});

test('popup-typing-note: a banner left alone because the person was typing says so', { timeout: 90000 }, async (t) => {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('typing.test', '/late-form.html'));
  await page.locator('#message').pressSequentially('Hello'); // real key presses; the banner comes at 3 s
  const tabId = await tabIdOf(ctx.sw, page);
  const tab = await waitForSettled(ctx.sw, tabId);
  assert.equal(tab.docs[tab.topDocumentId].leftAlone, 'typing');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  assert.deepEqual(await popup.locator('#statusNotes .status-note').allTextContents(), ['Banner left alone: you were typing']);
});

test('popup-first-open: the welcome view stands in for the rows until Got it, then the banners notice until OK', { timeout: 90000 }, async (t) => {
  t.after(() => setNotices({ firstOpen: 'shown' }));
  const { page } = await openPage(t, 'welcome.test', '/cwarn.html');
  await setNotices({});
  const first = await openPopup(t, page);
  assert.equal(await first.locator('#firstOpen').isVisible(), true);
  assert.equal(await first.locator('#firstOpenTitle').textContent(), 'Welcome to Cookie Jar');
  assert.equal(await first.locator('#rows').isVisible(), false);
  await first.click('#btnGotIt');
  await first.locator('#rows').waitFor();
  assert.equal(await first.locator('#firstOpen').isVisible(), false);
  assert.deepEqual(await getNotices(), { firstOpen: 'shown' });

  await setNotices({ firstOpen: 'shown', bannersVisible: 'pending' });
  const notice = await openPopup(t, page);
  assert.equal(await notice.locator('#noticeBanners').isVisible(), true);
  assert.equal(await notice.locator('#noticeBanners .notice-text').textContent(),
    'Auto-reject is off, so cookie banners now stay visible. Cookie Jar no longer hides them.');
  assert.equal(await notice.locator('#rows').isVisible(), false);
  await notice.click('#btnNoticeOk');
  await notice.locator('#rows').waitFor();
  assert.deepEqual(await getNotices(), { firstOpen: 'shown', bannersVisible: 'shown' });
});


test('popup-no-status: with no status from the worker, Something broken? still pauses the site', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([failNothing(), resume('nostatus.test')]));
  const { page } = await openPage(t, 'nostatus.test', '/cwarn.html');
  await failMessages(['GET_SITE_STATUS']);
  const popup = await openPopup(t, page, { ready: '#btnBroken:not(.hidden)' });
  assert.equal(await popup.locator('#statusRows .status-row').count(), 0, 'no status to show');
  await popup.click('#btnBroken');
  assert.equal(await popup.locator('#brokenText').textContent(), 'Pause Cookie Jar on nostatus.test? It stops changing this site right away.');
  await popup.click('#btnSheetPause');
  await popup.waitForFunction(() => document.querySelector('#btnSheetReload:not(.hidden)'));
  assert.equal(await popup.locator('#brokenText').textContent(), 'Paused on nostatus.test');
  assert.deepEqual(await pausedSites(), ['nostatus.test']);
  await page.waitForFunction(() => !document.querySelector('style#autoconsent-css-rules'), null, { timeout: 5000 });
});

test('popup-no-reply: a pause from the sheet that gets no reply says so, and the sheet keeps its question', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([failNothing(), resume('noreply.test')]));
  const { page } = await openPage(t, 'noreply.test', '/cwarn.html');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  await failMessages(['PAUSE_SITE']);
  await popup.click('#btnBroken');
  await popup.click('#btnSheetPause');
  await waitForToast(popup, 'Cookie Jar did not respond. Try again.');
  assert.deepEqual(await visibleSheetButtons(popup), ['Pause on this site', 'Cancel'], 'still asking');
  assert.equal(await popup.locator('#brokenText').textContent(), 'Pause Cookie Jar on noreply.test? It stops changing this site right away.');
  assert.deepEqual(await pausedSites(), []);
});

test('popup-no-reply: a resume by the ‖ button that gets no reply shows no toast, and the site stays paused', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([failNothing(), resume('noreply2.test')]));
  const { page } = await openPage(t, 'noreply2.test', '/cwarn.html');
  const popup = await openPopup(t, page);
  await popup.click('#btnPause');
  await waitForStatus(popup, ['Paused on noreply2.test']);
  await failMessages(['RESUME_SITE']);
  const rendered = await popup.evaluate(() => renders);
  await popup.click('#btnPause');
  await popup.waitForFunction((n) => renders > n, rendered); // the click has had its answer
  assert.notEqual(await popup.locator('#toast').textContent(), 'Protection resumed on noreply2.test');
  await waitForStatus(popup, ['Paused on noreply2.test']);
  assert.deepEqual(await pausedSites(), ['noreply2.test']);
});

test('popup-live-region: a render that changes nothing leaves the status line as it is', { timeout: 90000 }, async (t) => {
  t.after(() => setPrefs({ simple: SIMPLE_DEFAULTS }));
  const { page } = await openPage(t, 'quiet.test', '/cwarn.html');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  const row = await popup.$('#statusRows .status-row');
  // A row change renders again (popup.js's render); the status it gets is the same.
  await popup.evaluate(() => { window.__shown = status; });
  await popup.locator('#rows .cookie-toggle:has(#tog-functional)').click();
  await popup.waitForFunction(() => status !== window.__shown);
  await waitForStatus(popup, ['Active here']);
  assert.equal(await row.evaluate((el) => el.isConnected), true, 'the same row, not a new one');
});

test('popup-fonts: the popup loads nothing from outside the extension, and its fonts are bundled', { timeout: 90000 }, async (t) => {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  const urls = [];
  page.on('request', (request) => urls.push(request.url())); // from before goto
  await page.goto(new URL('/popup/popup.html', ctx.sw.url()).href);
  await page.waitForSelector('#statusRows .status-row');
  const fonts = await page.evaluate(async () => {
    // A face loads when text uses it; load() asks for the two the popup and Options use.
    await Promise.all([document.fonts.load('16px "Fredoka One"'), document.fonts.load('16px "Inter"')]);
    await document.fonts.ready;
    return {
      fredokaOne: document.fonts.check('16px "Fredoka One"'),
      inter: document.fonts.check('16px "Inter"'),
      loaded: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => f.family.replace(/"/g, '')),
    };
  });
  assert.ok(urls.length > 0, 'requests were recorded');
  assert.deepEqual(urls.filter((u) => !u.startsWith('chrome-extension://')), []);
  assert.equal(fonts.fredokaOne, true);
  assert.equal(fonts.inter, true);
  assert.ok(fonts.loaded.includes('Fredoka') || fonts.loaded.includes('Fredoka One'), `a bundled font loaded: ${fonts.loaded}`);
});
