// The popup (stories F1, G1, G2, G4, G5, G7). Its status line names every reason Cookie
// Jar acts or stands down on the tab, each with an action that does what it says;
// "Something broken?" pauses the site live; the three rows act on all sites, and turning
// one off asks first whether to pause the site instead. The popup is opened as a page in
// an inactive tab of the window, so its active tab is the scenario's page.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.js';
import fs from 'node:fs';
import { prepareExtension, launch, tabIdOf, waitForState, waitForSettled } from './harness.js';

const MANIFEST_VERSION = JSON.parse(fs.readFileSync(new URL('../../manifest.json', import.meta.url), 'utf8')).version;

const WIDTH = 374;
const HEIGHT = 353;
const SEC = 1000;
const HOUR = 60 * 60 * SEC;
const ROW_LABELS = ['Auto-reject banners', 'Block trackers & ads', 'Keep site preferences'];

let server;
let ctx;

// Every request for GitHub or Formspree that a tab makes, as it was made: {url, method,
// body}. Each is answered 200 with an empty page, so nothing leaves the machine, and the
// report scenarios check what is sent, and when. The browser's own interception does it (CDP
// Fetch on the browser target), not context.route: a route misses the first request of a tab
// the extension opens in the background, and can miss one it opens in front. It does not see
// the service worker's own fetch (privacy.spec.js's context.route does); the host rules fail
// that one in the browser.
const OUTSIDE = ['https://github.com/*', 'https://formspree.io/*'];
const outside = [];
const bodyOf = (request) => request.postData
  ?? (request.postDataEntries || []).map((entry) => Buffer.from(entry.bytes || '', 'base64').toString('utf8')).join('');
async function recordOutside() {
  const cdp = await ctx.context.browser().newBrowserCDPSession();
  cdp.on('Fetch.requestPaused', ({ requestId, request }) => {
    outside.push({ url: request.url, method: request.method, body: bodyOf(request) });
    cdp.send('Fetch.fulfillRequest', {
      requestId, responseCode: 200, responseHeaders: [{ name: 'Content-Type', value: 'text/html' }], body: '',
    }).catch(() => {}); // the tab may be gone
  });
  await cdp.send('Fetch.enable', { patterns: OUTSIDE.map((urlPattern) => ({ urlPattern })) });
}

before(async () => {
  server = await startServer();
  ctx = await launch({
    extensionDir: await prepareExtension(),
    // GitHub and Formspree are never found, before the harness's own rules (which find no
    // host outside the fixtures either): a request the interception missed fails in the
    // browser.
    hostRules: ['MAP github.com ~NOTFOUND', 'MAP formspree.io ~NOTFOUND'],
  });
  // The first-open view (popup-first-open shows it) and the full page's welcome have been answered.
  await setNotices({ firstOpen: 'shown', welcome: 'shown' });
  await recordOutside();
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
const resume = (site) => ctx.sw.evaluate((s) => CJMessages.handle({ type: 'RESUME_SITE', site: s, incognito: false }, { url: chrome.runtime.getURL('popup/popup.html') }), site);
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

// path on host in a new tab, once the engine is done with it; or, for a page with no
// banner, where the engine goes on looking (settled: false), once content.js has
// reported its top document.
async function openPage(t, host, path, { settled = true } = {}) {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url(host, path));
  const tabId = await tabIdOf(ctx.sw, page);
  if (settled) await waitForSettled(ctx.sw, tabId);
  else await waitForState(ctx.sw, tabId, (tab) => tab.docs[tab.topDocumentId]?.contentReady === true);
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
// The focused control's name: its aria-label, else its text.
const focusedText = (popup) => popup.evaluate(() => {
  const el = document.activeElement;
  return el && el !== document.body ? (el.getAttribute('aria-label') || el.textContent.trim()) : null;
});

// The status line's action buttons, by label, top first.
const actionsOf = (popup) => popup.locator('#statusRows .status-action').allTextContents();
// The status line's buttons that show as the main button, by label: those with the colours
// of the popup's main button (.btn-save, as the sheet's "Pause on this site" has them).
const mainActionsOf = (popup) => popup.evaluate(() => {
  const main = getComputedStyle(document.getElementById('btnSheetPause'));
  return [...document.querySelectorAll('#statusRows .status-action')].filter((el) => {
    const style = getComputedStyle(el);
    return style.backgroundColor === main.backgroundColor && style.color === main.color;
  }).map((el) => el.textContent);
});
// Resolves once the status line's action buttons are exactly labels, top first.
async function waitForActions(popup, labels) {
  try {
    await popup.waitForFunction((expected) => JSON.stringify([...document.querySelectorAll('#statusRows .status-action')]
      .map((el) => el.textContent)) === JSON.stringify(expected), labels, { timeout: 10000 });
  } catch (err) {
    throw new Error(`The status line offers ${JSON.stringify(await actionsOf(popup))}, not ${JSON.stringify(labels)}: ${err.message}`);
  }
}

// The popup's question (popup/ask.js), once it shows: its text, then its answers in order.
async function askOf(popup) {
  await popup.locator('#askSheet[open]').waitFor();
  return [await popup.locator('#askText').textContent(), ...await popup.locator('#askButtons button').allTextContents()];
}

// Answers the popup's question with the button labelled label; resolves once it has closed.
async function answer(popup, label) {
  await popup.locator('#askButtons button', { hasText: label }).click();
  await popup.locator('#askSheet[open]').waitFor({ state: 'hidden' });
}

// The report sheet as it shows: its preview's text, the site box (shown, its label, ticked)
// and the names box (ticked).
const reportOf = (popup) => popup.evaluate(() => ({
  preview: document.getElementById('reportPreview').textContent,
  siteShown: !document.getElementById('reportSiteRow').classList.contains('hidden'),
  siteLabel: document.getElementById('reportSiteLabel').textContent,
  site: document.getElementById('reportSite').checked,
  names: document.getElementById('reportNames').checked,
}));

// Resolves once the report's preview matches pattern (a line of it, with ^ and $).
const waitForPreview = (popup, pattern) => popup.waitForFunction(
  (source) => new RegExp(source, 'm').test(document.getElementById('reportPreview').textContent), pattern.source, { polling: 50 },
);

// "Report this site" from the state the popup shows: Something broken?, its Pause on this
// site when it asks that first, then Report this site; resolves once the report sheet shows
// its preview.
async function openReport(popup) {
  await popup.click('#btnBroken');
  if (await popup.locator('#btnSheetPause').isVisible()) await popup.click('#btnSheetPause');
  await popup.click('#btnSheetReport');
  await popup.locator('#reportSheet[open]').waitFor();
  await waitForPreview(popup, /^Version: /);
}

// The person's pause of site ends, and nothing else: no automatic pause, as RESUME_SITE's
// would.
const unpause = (site) => ctx.sw.evaluate((s) => CJPauses.resume(s, false), site);

// Report reached from the state the popup shows (G1): resolves with the report as it showed
// (reportOf) once Back and Done have closed the sheets, and a pause the sheet made is undone,
// so that the state shows again. With reason, the report's policy names it.
async function reachReport(popup, site, reason) {
  const pausedBefore = (await pausedSites()).includes(site);
  try {
    await openReport(popup);
    const shown = await reportOf(popup);
    assert.match(shown.preview, /^Version: \d+\.\d+\.\d+$/m);
    if (reason) assert.match(shown.preview, new RegExp(`^\\+\\S+ mode \\w+, auto-reject (?:on|off), policy .*\\b${reason}\\b`, 'm'));
    await popup.click('#btnReportBack');
    await popup.click('#btnSheetDone');
    return shown;
  } finally {
    if (!pausedBefore) await unpause(site);
  }
}

// A row's switch, as the person clicks it.
const toggleOf = (popup, id) => popup.locator(`#rows .cookie-toggle:has(#tog-${id})`);

// The regular store's automatic pauses, by site and kind, as the worker reads them.
const autoPausesOf = () => ctx.sw.evaluate(() => CJBreakage.autoPauses(false));

// An automatic pause of site for reason, from a second ago for a week, stored as
// CJBreakage stores one; resolves once the worker reads it. RESUME_SITE ends it.
async function autoPause(site, reason) {
  const kind = ['auto-reloads', 'auto-redirect-loop'].includes(reason) ? 'standDown' : 'banners';
  await ctx.sw.evaluate(async ([s, r, k]) => {
    const now = CJState.now();
    const { autoPauses = {} } = await chrome.storage.local.get('autoPauses');
    await chrome.storage.local.set({ autoPauses: { ...autoPauses, [s]: { ...autoPauses[s], [k]: { reason: r, since: now - 1000, until: now + 7 * 86400000 } } } });
  }, [site, reason, kind]);
  await until(`${site}'s automatic pause is read`, async () => Boolean((await autoPausesOf())[site]?.[kind]));
}

// The policy's reasons for the tab now, by name.
const reasonsFor = (tabId) => ctx.sw.evaluate(async (id) => (await CJPolicy.forTab(id)).reasons.map((r) => r.reason), tabId);

// The sites held for a sign-in in the regular store now.
const signinHeld = () => ctx.sw.evaluate(async () => [...await CJHolds.heldSites(false)]);

// Resolves once the status line's first text matches pattern.
const waitForFirst = (popup, pattern) => popup.waitForFunction(
  (source) => new RegExp(source).test(document.querySelector('#statusRows .status-text')?.textContent || ''), pattern.source,
);

// From now on the popup counts its renders: each sends one GET_SITE_STATUS (render), and
// nothing else sends it. rendersOf gives the count.
const countRenders = (popup) => popup.evaluate(() => {
  const send = chrome.runtime.sendMessage.bind(chrome.runtime);
  window.renderCount = 0;
  chrome.runtime.sendMessage = (msg, ...rest) => {
    if (msg && msg.type === 'GET_SITE_STATUS') window.renderCount += 1;
    return send(msg, ...rest);
  };
});
const rendersOf = (popup) => popup.evaluate(() => window.renderCount);

// sync.pausedSites with site added, or taken out (paused: false), as sync brings another
// device's pause or resume: written in the worker, past CJPauses.
const syncPause = (site, paused = true) => ctx.sw.evaluate(async ({ s, p }) => {
  const { pausedSites = [] } = await chrome.storage.sync.get('pausedSites');
  await chrome.storage.sync.set({ pausedSites: p ? [...pausedSites.filter((x) => x !== s), s] : pausedSites.filter((x) => x !== s) });
}, { s: site, p: paused });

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
  // Report, from the paused state: the sheet opens at its second step.
  await reachReport(popup, 'cwarn.test', 'paused-by-you');

  await action(popup, 'Resume').click();
  await waitForStatus(popup, ['Active here']);
  await waitForToast(popup, 'Done.');
  assert.deepEqual(await pausedSites(), []);
  assert.equal(await pauseShown(popup), false);
  // Report, from Active here (G1); the pause the sheet asks for first is undone after.
  await reachReport(popup, 'cwarn.test', 'active');
  await waitForStatus(popup, ['Active here']);
  assert.deepEqual(await pausedSites(), []);
});

test('popup-states: a local site stands down, and [Run on local sites] turns the switch on', { timeout: 90000 }, async (t) => {
  t.after(() => setPrefs({ runOnLocalSites: false }));
  const { page } = await openPage(t, 'localhost', '/cwarn.html');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Local site: Cookie Jar stays out of the way']);
  // Report, from this state (G1). A local site is not public: its box starts unticked, and
  // the report leaves it out (F7).
  const report = await reachReport(popup, 'localhost', 'local-site');
  assert.deepEqual([report.siteShown, report.siteLabel, report.site], [true, 'Include the site (localhost)', false]);
  assert.match(report.preview, /^Site: \(not included\)$/m);
  assert.doesNotMatch(report.preview, /localhost/);
  await waitForStatus(popup, ['Local site: Cookie Jar stays out of the way']);
  assert.equal((await prefs()).runOnLocalSites, false);
  await action(popup, 'Run on local sites').click();
  await popup.waitForFunction(() => document.getElementById('toast').textContent === 'On for local sites. Reload the tab to apply.');
  assert.equal((await prefs()).runOnLocalSites, true);
});

test("popup-states: a chrome:// page shows Cookie Jar doesn't run there, and its sheet offers only Report this site", { timeout: 90000 }, async (t) => {
  const tab = await ctx.sw.evaluate(() => chrome.tabs.create({ url: 'chrome://version', active: true }));
  t.after(() => ctx.sw.evaluate((id) => chrome.tabs.remove(id), tab.id));
  const popup = await openPopup(t);
  await waitForStatus(popup, ["Cookie Jar doesn't run on this page"]);
  assert.equal(await popup.locator('#btnPause').isVisible(), false, 'nothing to pause');
  assert.equal(await popup.locator('#siteLabel').textContent(), '');

  await popup.click('#btnBroken');
  assert.equal(await popup.locator('#brokenText').textContent(), 'Cookie Jar is not acting on this page.');
  assert.deepEqual(await visibleSheetButtons(popup), ['Report this site', 'Done']);
  // The report has no site to include: its box does not show.
  await popup.click('#btnSheetReport');
  await popup.locator('#reportSheet[open]').waitFor();
  await waitForPreview(popup, /^Version: /);
  const report = await reportOf(popup);
  assert.equal(report.siteShown, false, 'no site box');
  assert.match(report.preview, /^Site: \(not included\)$/m);
  await popup.click('#btnReportBack');
  assert.equal(await focusedId(popup), 'btnSheetReport');
  await popup.click('#btnSheetDone');
  assert.equal(await popup.locator('#brokenSheet').isVisible(), false);

  // With no site to pause instead, a row turned off applies at once (G7).
  t.after(() => setPrefs({ autoConsent: { enabled: true } }));
  await toggleOf(popup, 'banners').click();
  await until('auto-reject is off', async () => (await prefs()).autoConsent.enabled === false);
  assert.equal(await popup.locator('#askSheet').isVisible(), false, 'nothing asked');
  await toggleOf(popup, 'banners').click();
  await until('auto-reject is on', async () => (await prefs()).autoConsent.enabled === true);
});

test('popup-states: a tab waiting after an update, and [Reload this tab] reloads it', { timeout: 90000 }, async (t) => {
  const { page, tabId } = await openPage(t, 'waiting.test', '/cwarn.html');
  // As the worker's start after an update flags a page it found open (CJLifecycle).
  await ctx.sw.evaluate((id) => CJTabs.flagPages([{ tabId: id, page: null, flags: { unknown: true } }]), tabId);
  await page.evaluate(() => { window.__loaded = 'before'; });
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Cookie Jar just updated: waiting for this tab']);
  assert.deepEqual(await dotsOf(popup), ['status-dot--stand-down']);
  await reachReport(popup, 'waiting.test', 'tab-unknown');
  await waitForStatus(popup, ['Cookie Jar just updated: waiting for this tab']);
  const reloaded = page.waitForEvent('load');
  await action(popup, 'Reload this tab').click();
  await reloaded;
  assert.equal(await page.evaluate(() => window.__loaded), undefined, 'the page reloaded');
  await waitForStatus(popup, ['Active here']);
});

test('popup-states: with auto-reject off, the status never names the setting: "Active here" with the amber dot, then "Paused on cwarn.test" alone, with no More', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([resume('cwarn.test'), setPrefs({ autoConsent: { enabled: true } })]));
  const { page } = await openPage(t, 'cwarn.test', '/cwarn.html');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  await toggleOf(popup, 'banners').click();
  await answer(popup, 'Off on all sites');
  // "Active here" reads the same before and after the change: wait for the new dot.
  await popup.waitForSelector('#statusRows .status-dot--banners-off');
  await waitForStatus(popup, ['Active here']);
  assert.deepEqual(await dotsOf(popup), ['status-dot--banners-off']);
  await popup.click('#btnPause');
  await waitForStatus(popup, ['Paused on cwarn.test']);
  assert.equal(await popup.locator('#btnMore').isVisible(), false, 'the setting is not a reason for More');
  await assertFits(popup, 'paused, auto-reject off');
  const report = await reachReport(popup, 'cwarn.test', 'paused-by-you');
  assert.match(report.preview, /^\+\S+ mode \w+, auto-reject off, /m);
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

// Finding F1 (task 17, round 1; spec 5.9): the open popup follows the stored values that
// change what it shows: the preferences, in sync or an older install's local copy (the
// rows and the status), snoozeUntil and the pause lists (the status). A burst of changes
// renders once; a change to any other key renders nothing.

// Resolves once check() holds in the popup, checked every 50 ms; an error after a second.
// waitForFunction's default polls on animation frames, which the popup, in a tab opened
// inactive, gets about once a second: too few to see a change within a second.
const withinASecond = (popup, check) => popup.waitForFunction(check, null, { timeout: SEC, polling: 50 });

test('popup-follows: preferences stored elsewhere show in the open popup within a second, rows and status; so does an older install\'s local copy while sync holds none, and a change to it', { timeout: 90000 }, async (t) => {
  // What sync and local hold of the preferences now, put back after.
  const kept = await ctx.sw.evaluate(async () => ({
    synced: (await chrome.storage.sync.get('preferences')).preferences ?? null,
    local: (await chrome.storage.local.get('preferences')).preferences ?? null,
  }));
  t.after(() => ctx.sw.evaluate(async ({ synced, local }) => {
    await (synced === null ? chrome.storage.sync.remove('preferences') : chrome.storage.sync.set({ preferences: synced }));
    await (local === null ? chrome.storage.local.remove('preferences') : chrome.storage.local.set({ preferences: local }));
  }, kept));
  const { page } = await openPage(t, 'follow.test', '/cwarn.html');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  assert.deepEqual([await popup.isChecked('#tog-banners'), await popup.isChecked('#tog-trackers')], [true, true]);

  // Another device turns auto-reject off: sync brings the preferences.
  await setPrefs({ autoConsent: { enabled: false } });
  await withinASecond(popup, () => !document.getElementById('tog-banners').checked);
  await waitForStatus(popup, ['Active here']);

  // An older install's preferences in local, and none in sync (its start's copy to sync
  // failed): the local copy is in force (R58), and the popup shows it. Its trackers row is
  // off, unlike sync's preferences or the defaults.
  await ctx.sw.evaluate(async (simple) => {
    await chrome.storage.local.set({ preferences: { autoConsent: { enabled: false }, simple } });
    await chrome.storage.sync.remove('preferences');
  }, { ...SIMPLE_DEFAULTS, optional: true });
  await withinASecond(popup, () => !document.getElementById('tog-trackers').checked);
  assert.equal(await popup.isChecked('#tog-banners'), false);
  // A change to the local copy alone shows too.
  await ctx.sw.evaluate(() => chrome.storage.local.set({ preferences: { autoConsent: { enabled: true } } }));
  await withinASecond(popup, () => document.getElementById('tog-banners').checked && document.getElementById('tog-trackers').checked);
  await waitForStatus(popup, ['Active here']);
});

test('popup-follows: a pause or resume synced in from another device, and a snooze, show in the open popup\'s status', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([resume('follow.test'), ctx.sw.evaluate(() => CJMessages.handle({ type: 'UNSNOOZE' }, { url: chrome.runtime.getURL('popup/popup.html') }))]));
  const { page } = await openPage(t, 'follow.test', '/cwarn.html');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);

  await syncPause('follow.test');
  await waitForStatus(popup, ['Paused on follow.test']);
  assert.equal(await pauseShown(popup), true);
  await syncPause('follow.test', false);
  await waitForStatus(popup, ['Active here']);
  assert.equal(await pauseShown(popup), false);

  // A snooze from another popup, or another window: its end, in local storage.
  assert.equal((await ctx.sw.evaluate((end) => CJMessages.handle({ type: 'SNOOZE', until: end }, { url: chrome.runtime.getURL('popup/popup.html') }), Date.now() + HOUR)).ok, true);
  await waitForFirst(popup, /^Snoozed everywhere until \S+/);
  await popup.waitForFunction(() => /^Snoozed until \S+/.test(document.getElementById('btnSnooze').textContent));
});

test('popup-follows: a burst of changes renders the open popup once, and a change to a key it does not follow renders nothing', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([resume('burst.test'), setPrefs({ autoConsent: { enabled: true } }),
    ctx.sw.evaluate(() => chrome.storage.local.remove('notFollowedByThePopup'))]));
  const { page } = await openPage(t, 'burst.test', '/cwarn.html');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  await countRenders(popup);

  // Auto-reject off and a pause of the site, as sync brings them together.
  await ctx.sw.evaluate(async () => {
    const [{ preferences }, { pausedSites = [] }] = await Promise.all([chrome.storage.sync.get('preferences'), chrome.storage.sync.get('pausedSites')]);
    await Promise.all([
      chrome.storage.sync.set({ preferences: { ...CookiePrefs.mergePrefs(preferences), autoConsent: { enabled: false } } }),
      chrome.storage.sync.set({ pausedSites: [...pausedSites, 'burst.test'] }),
    ]);
  });
  await waitForStatus(popup, ['Paused on burst.test']);
  assert.equal(await popup.isChecked('#tog-banners'), false);
  await sleep(600);
  assert.equal(await rendersOf(popup), 1, 'one render for the burst');

  await ctx.sw.evaluate(() => chrome.storage.local.set({ notFollowedByThePopup: Date.now() }));
  await sleep(600);
  assert.equal(await rendersOf(popup), 1, 'no render for a key the popup does not follow');
});

test('popup-states: a page left covered shows its automatic pause, and [Turn back on] ends it', { timeout: 90000 }, async (t) => {
  const { page, tabId } = await openPage(t, 'overlay.test', '/cmp-leftover-overlay.html');
  const autoPause = () => ctx.sw.evaluate(async () => ((await chrome.storage.local.get('autoPauses')).autoPauses || {})['overlay.test'] || null);
  await waitForState(ctx.sw, tabId, async () => Boolean(await autoPause()), { timeout: 20000 });
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Banner handling off here: page looked blocked']);
  assert.deepEqual(await dotsOf(popup), ['status-dot--banners-off']);
  // Report, from this state: the report has the automatic pause among its events.
  const report = await reachReport(popup, 'overlay.test', 'auto-page-covered');
  assert.match(report.preview, /^\+\S+ auto-pause auto-page-covered$/m);
  await waitForStatus(popup, ['Banner handling off here: page looked blocked']);
  await action(popup, 'Turn back on').click();
  await waitForStatus(popup, ['Active here']);
  assert.equal(await autoPause(), null, 'the automatic pause is gone');
});

// sync.bannersOffSites, and site added to it as sync brings the person's choice from another
// device: written in the worker, past CJBannersOff.
const bannersOffSites = () => ctx.sw.evaluate(async () => (await chrome.storage.sync.get('bannersOffSites')).bannersOffSites || []);
const syncBannersOff = (site) => ctx.sw.evaluate(async (s) => {
  const { bannersOffSites: list = [] } = await chrome.storage.sync.get('bannersOffSites');
  await chrome.storage.sync.set({ bannersOffSites: [...list.filter((x) => x !== s), s] });
}, site);

test("popup-states: the person's banners off on a site, synced in while the popup is open, and [Turn back on] ends it", { timeout: 90000 }, async (t) => {
  t.after(() => ctx.sw.evaluate(() => CJBannersOff.turnBackOn('boff.test', false)));
  const { page, tabId } = await openPage(t, 'boff.test', '/cwarn.html');
  assert.equal(await hasEngineStyle(page), true, 'the engine hid the banner');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);

  await syncBannersOff('boff.test');
  await waitForStatus(popup, ['Banners left to you on this site']);
  assert.deepEqual(await dotsOf(popup), ['status-dot--banners-off']);
  assert.deepEqual(await actionsOf(popup), ['Turn back on']);
  assert.deepEqual(await popup.locator('#statusNotes .status-note').allTextContents(),
    ["No banner came back? Use the site's own cookie settings link, often in its footer."]);
  assert.deepEqual(await reasonsFor(tabId), ['site-banners-off-by-you']);
  // The engine's style leaves the page at once, and its banner shows.
  await page.waitForFunction(() => !document.querySelector('style#autoconsent-css-rules'), null, { timeout: 5000 });
  assert.equal(await page.locator('#cwarn-box').isVisible(), true, 'the banner shows again');
  await assertFits(popup, 'site-banners-off-by-you');
  await reachReport(popup, 'boff.test', 'site-banners-off-by-you');
  await waitForStatus(popup, ['Banners left to you on this site']);

  await action(popup, 'Turn back on').click();
  await waitForStatus(popup, ['Active here']);
  await waitForToast(popup, 'Done.');
  assert.deepEqual(await bannersOffSites(), []);
  assert.deepEqual(await reasonsFor(tabId), []);
  assert.deepEqual(await popup.locator('#statusNotes .status-note').allTextContents(), []);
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
  // Report, from this state: it counts the same two deletions, and names no cookie.
  const report = await reachReport(popup, 'count.test', 'active');
  assert.match(report.preview, /^Deleted cookies in the last 10 minutes: 2$/m);
  assert.doesNotMatch(report.preview, /_fbp|_gcl_au/);
});

test('popup-rows: each row writes its setting for all sites; the trackers row reaches the open page, and the status never names a setting', { timeout: 90000 }, async (t) => {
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
  await waitForStatus(popup, ['Active here']);
  assert.deepEqual(await checked(), [true, false, true]);
  assert.equal(await popup.locator('#btnMore').count(), 0, 'no More for a setting');

  // The trackers row on deletes trackers again, on the open page too (APPLY_PREFS for this tab).
  await toggle('trackers').click();
  await waitForStatus(popup, ['Active here']);
  assert.equal((await prefs()).simple.optional, false);
  assert.deepEqual(await checked(), [true, true, true]);
  await until('the page\'s trackers are gone', async () => JSON.stringify(await cookieNames(page)) === '["lang","sessionid"]');

  // The trackers row: off, then on, which reaches the page's cookies set meanwhile. Off
  // asks first whether to pause the site instead (G7); on asks nothing.
  await toggle('trackers').click();
  await answer(popup, 'Off on all sites');
  await until('trackers are kept', async () => (await prefs()).simple.optional === true);
  await waitForStatus(popup, ['Active here']);
  await page.evaluate(() => { document.cookie = `_fbp=2; path=/; max-age=${365 * 86400}`; });
  await sleep(6000);
  assert.ok((await cookieNames(page)).includes('_fbp'), 'kept while the row is off');
  await toggle('trackers').click();
  await waitForStatus(popup, ['Active here']);
  await until('the page\'s _fbp is gone', async () => !(await cookieNames(page)).includes('_fbp'));

  // The banners row.
  await toggle('banners').click();
  await answer(popup, 'Off on all sites');
  await waitForStatus(popup, ['Active here']);
  assert.equal((await prefs()).autoConsent.enabled, false);
  await toggle('banners').click();
  await waitForStatus(popup, ['Active here']);
  assert.equal((await prefs()).autoConsent.enabled, true);

  // Keep site preferences: off deletes more, so it applies at once, with no question
  // (task-16-round-1-findings I2).
  await toggle('functional').click();
  await until('simple.functional is off', async () => (await prefs()).simple.functional === false);
  assert.equal(await popup.locator('#askSheet').isVisible(), false, 'nothing asked');
  await toggle('functional').click();
  await until('simple.functional is on', async () => (await prefs()).simple.functional === true);
  // The switch shows it once the popup has read it back.
  await until('the switches show what is stored', async () => JSON.stringify(await checked()) === JSON.stringify([true, true, true]));
});

test('popup-rows: two quick row changes are both stored', { timeout: 90000 }, async (t) => {
  t.after(() => setPrefs({ autoConsent: { enabled: true }, simple: SIMPLE_DEFAULTS }));
  await setPrefs({ autoConsent: { enabled: true }, simple: SIMPLE_DEFAULTS });
  const { page } = await openPage(t, 'quick.test', '/cwarn.html');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  // Each read takes a while, so the second change comes before the first is stored.
  await slowReads(popup, 500);
  await toggleOf(popup, 'banners').click();
  await answer(popup, 'Off on all sites');
  await toggleOf(popup, 'functional').click();
  await until('both changes are stored', async () => {
    const stored = await prefs();
    return stored.autoConsent.enabled === false && stored.simple.functional === false;
  }, 6000);
});

test('popup-rows: a read of the rows that a row change overtook is dropped: the switch shows what is stored', { timeout: 90000 }, async (t) => {
  t.after(() => setPrefs({ simple: SIMPLE_DEFAULTS }));
  await setPrefs({ simple: SIMPLE_DEFAULTS });
  const { page } = await openPage(t, 'overtaken.test', '/cwarn.html');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  await popup.waitForFunction(() => document.getElementById('tog-functional').checked === true);
  // A render begins whose read of the preferences answers 1.5 s late, with what was stored
  // when it began (only that read is slow).
  await popup.evaluate(() => {
    const area = chrome.storage.sync;
    const get = area.get.bind(area);
    area.get = (...args) => {
      area.get = get;
      return get(...args).then((items) => new Promise((resolve) => setTimeout(() => resolve(items), 1500)));
    };
    render();
  });
  // Meanwhile Keep site preferences goes off (at once, with no question), and is stored.
  await toggleOf(popup, 'functional').click();
  await until('simple.functional is off', async () => (await prefs()).simple.functional === false);
  await popup.waitForFunction(() => document.getElementById('tog-functional').checked === false);
  // Then the late read arrives: the switch still shows what is stored.
  await sleep(2000);
  assert.equal(await popup.evaluate(() => document.getElementById('tog-functional').checked), false, 'the overtaken read is dropped');
});

test('popup-status: when the status rows change by themselves, "Something broken?" stays in place beside Snooze and keeps focus, and a row\'s button keeps it while its row stays', { timeout: 90000 }, async (t) => {
  const asPopup = { url: 'chrome-extension://' + ctx.extensionId + '/popup/popup.html' };
  const handle = (msg) => ctx.sw.evaluate(({ m, sender }) => CJMessages.handle(m, sender), { m: msg, sender: asPopup });
  const { page, tabId } = await openPage(t, 'keepfocus.test', '/cwarn.html');
  t.after(() => Promise.all([handle({ type: 'UNSNOOZE' }), resume('keepfocus.test')]));
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  // How often "Something broken?" left its place (beside Snooze, on the jar's last line),
  // and where focus is.
  await popup.evaluate(() => {
    window.__brokenRemoved = 0;
    window.__brokenParent = document.getElementById('btnBroken').parentElement;
    new MutationObserver((records) => {
      for (const record of records) for (const node of record.removedNodes) if (node.id === 'btnBroken' || node.contains?.(document.getElementById('btnBroken'))) window.__brokenRemoved++;
    }).observe(document.getElementById('widgetBody'), { childList: true, subtree: true });
  });
  const focusIn = () => popup.evaluate(() => {
    const el = document.activeElement;
    if (el?.classList.contains('status-action')) return [el.closest('.status-row')?.dataset.reason, el.textContent];
    return el?.id || el?.tagName;
  });
  const reasonsShown = (expected) => popup.waitForFunction((want) => JSON.stringify([...document.querySelectorAll('#statusRows .status-row')]
    .map((row) => row.dataset.reason)) === JSON.stringify(want), expected);

  // The site is paused from elsewhere while focus is on "Something broken?".
  await popup.focus('#btnBroken');
  await handle({ type: 'PAUSE_SITE', tabId });
  await waitForStatus(popup, ['Paused on keepfocus.test']);
  assert.equal(await focusIn(), 'btnBroken');

  // Cookie Jar is snoozed from elsewhere while focus is on the paused reason's Resume: the
  // snooze comes first and the pause goes behind More, so Resume goes with its reason, and
  // focus goes to "Something broken?".
  await action(popup, 'Resume').focus();
  await handle({ type: 'SNOOZE', until: Date.now() + 60 * 60 * 1000 });
  await reasonsShown(['snoozed']);
  assert.match((await statusOf(popup))[0], /^Snoozed everywhere until /);
  assert.equal(await popup.locator('#btnMore').isVisible(), true, 'the pause is behind More');
  assert.equal(await focusIn(), 'btnBroken');

  // Focus is on Resume now while the pause ends from elsewhere: More goes, and focus stays on
  // Resume now, which is drawn again.
  await action(popup, 'Resume now').focus();
  await resume('keepfocus.test');
  await popup.waitForFunction(() => document.getElementById('btnMore') === null);
  assert.equal(await popup.locator('#btnMore').count(), 0, 'More is gone');
  assert.deepEqual(await focusIn(), ['snoozed', 'Resume now']);
  assert.equal(await popup.evaluate(() => window.__brokenRemoved), 0, '"Something broken?" never left its place');
  assert.equal(await popup.evaluate(() => document.getElementById('btnBroken').parentElement === window.__brokenParent), true);
});

test('popup-rows: a row change that cannot be stored says so, and the switch shows what is stored', { timeout: 90000 }, async (t) => {
  t.after(() => setPrefs({ simple: SIMPLE_DEFAULTS }));
  await setPrefs({ simple: SIMPLE_DEFAULTS });
  const { page } = await openPage(t, 'nosave.test', '/cwarn.html');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  await failWrites(popup);
  await toggleOf(popup, 'functional').click();
  await waitForToast(popup, 'The change was not saved. Try again.');
  await popup.waitForFunction(() => document.getElementById('tog-functional').checked === true);
  assert.equal((await prefs()).simple.functional, true, 'nothing stored');
});

test('popup-states: [Run on local sites] that cannot be stored says so, and the popup shows what is stored', { timeout: 90000 }, async (t) => {
  t.after(() => setPrefs({ runOnLocalSites: false, simple: SIMPLE_DEFAULTS }));
  const cases = [
    { host: 'localhost', label: 'Run on local sites', status: 'Local site: Cookie Jar stays out of the way', simple: SIMPLE_DEFAULTS },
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

test('popup-broken-flow: Something broken? pauses the site live, then offers Reload page, Report this site and Done', { timeout: 90000 }, async (t) => {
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
  assert.deepEqual(await visibleSheetButtons(popup), ['Reload page', 'Report this site', 'Done']);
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

// ── Reporting (F3, F7; spec 5.10) ───────────────────────────────────────

// The tabs Chrome has open now: {url, active} each, the URL a tab is loading if it has none yet.
const tabsNow = () => ctx.sw.evaluate(async () => (await chrome.tabs.query({}))
  .map((tab) => ({ url: tab.url || tab.pendingUrl || '', active: tab.active })));
const FULL_PAGE_REPORT = /\/fullpage\/fullpage\.html\?panel=contact&report=1&from=\d+$/;
const ISSUE_FORM = 'https://github.com/jonathannnty/cookie-jar/issues/new?';
// The recorded requests whose URL starts with prefix.
const outsideTo = (prefix) => outside.filter((request) => request.url.startsWith(prefix));

// The next page that opens with a URL matching pattern.
const nextPage = (pattern) => ctx.context.waitForEvent('page', { predicate: (p) => pattern.test(p.url()), timeout: 10000 });

// Whether each of the report's routes is disabled now: Open on GitHub, Send privately, Copy.
const routesDisabled = (popup) => popup.evaluate(() => ['btnReportGithub', 'btnReportPrivate', 'btnReportCopy']
  .map((id) => document.getElementById(id).disabled));

// From now on the worker holds back its answers to BUILD_REPORT: each is built as it comes,
// and answered once releaseBuilds() is called, which holds back no more.
const holdBuilds = () => ctx.sw.evaluate(() => {
  self.__realHandle = self.__realHandle || CJMessages.handle;
  const real = self.__realHandle;
  const held = new Promise((resolve) => { self.__releaseBuilds = resolve; });
  CJMessages.handle = (msg, sender) => (msg && msg.type === 'BUILD_REPORT'
    ? Promise.resolve(real(msg, sender)).then((reply) => held.then(() => reply)) : real(msg, sender));
});
const releaseBuilds = () => ctx.sw.evaluate(() => {
  self.__releaseBuilds();
  if (self.__realHandle) CJMessages.handle = self.__realHandle;
  delete self.__realHandle;
});

// From now on the worker's BUILD_REPORT says the tab is incognito, as it says for a tab there:
// this browser cannot run Cookie Jar in incognito. failNothing() undoes it.
const asIncognito = () => ctx.sw.evaluate(() => {
  self.__realHandle = self.__realHandle || CJMessages.handle;
  const real = self.__realHandle;
  CJMessages.handle = async (msg, sender) => {
    const reply = await real(msg, sender);
    return msg && msg.type === 'BUILD_REPORT' && reply ? { ...reply, incognito: true } : reply;
  };
});

test('popup-broken-flow (F3, F7): Report this site shows the exact text and sends nothing; GitHub opens only after [Continue to GitHub], the contact form sends only when submitted, and Copy copies the text', { timeout: 120000 }, async (t) => {
  t.after(() => resume('reported.test'));
  // The page's _gcl_au and _fbp go after their grace: the report counts them.
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('reported.test', '/trackers.html?q=secret'));
  const tabId = await tabIdOf(ctx.sw, page);
  await waitForState(ctx.sw, tabId, () => ctx.sw.evaluate((id) => CJTabs.blockedCount(id) === 2, tabId), { timeout: 20000 });
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  // What the popup asks of the network, outside the extension, from now on.
  const asked = [];
  popup.on('request', (request) => { if (!request.url().startsWith('chrome-extension://')) asked.push(request.url()); });
  outside.length = 0;
  const tabsBefore = await tabsNow();

  // Something broken?, Pause on this site, then Report this site: the report as it would be
  // sent. The site is public, so its box starts ticked; the names box does not.
  await popup.click('#btnBroken');
  await popup.click('#btnSheetPause');
  await popup.click('#btnSheetReport');
  await popup.locator('#reportSheet[open]').waitFor();
  await waitForPreview(popup, /^Version: /);
  let report = await reportOf(popup);
  assert.deepEqual([report.siteShown, report.siteLabel, report.site, report.names], [true, 'Include the site (reported.test)', true, false]);
  assert.deepEqual([await popup.locator('#btnReportPrivate').isVisible(), await popup.locator('#reportPrivateNote').isVisible()],
    [true, false], 'a regular tab is offered Send privately');
  assert.match(report.preview, /^Site: reported\.test\nVersion: \d+\.\d+\.\d+\n\nWhat happened:\n\(not given\)\n\nDiagnostics:\n```text\nEvents \(time since the first\):\n/);
  assert.ok(report.preview.includes(`\nVersion: ${MANIFEST_VERSION}\n`), report.preview);
  assert.match(report.preview, /^\+0s mode simple, auto-reject on, policy active$/m);
  assert.match(report.preview, /^\+\S+ mode simple, auto-reject on, policy paused-by-you$/m);
  assert.match(report.preview, /^Deleted cookies in the last 10 minutes: 2$/m);
  assert.doesNotMatch(report.preview, /_fbp|_gcl_au|trackers\.html|secret/, 'no cookie name, path or query');
  assert.equal(await focusedId(popup), 'reportPreview');
  assert.deepEqual([asked, outside, await tabsNow()], [[], [], tabsBefore], 'nothing asked of the network, nothing opened');

  // Each box and the text change the preview: the names, then the site left out, then put back.
  await popup.check('#reportNames');
  await waitForPreview(popup, /^Cookie names \(2\):\n_fbp\n_gcl_au\n```$/);
  await popup.uncheck('#reportSite');
  await waitForPreview(popup, /^Site: \(not included\)$/);
  assert.doesNotMatch((await reportOf(popup)).preview, /reported\.test/);
  await popup.check('#reportSite');
  await waitForPreview(popup, /^Site: reported\.test$/);
  await popup.fill('#reportWhat', 'The basket stays empty.');
  await waitForPreview(popup, /^What happened:\nThe basket stays empty\.$/);
  report = await reportOf(popup);

  // Copy: the clipboard takes the text as the preview shows it, with no clipboardWrite
  // permission (the real writeText, watched). Where it refuses, the text is selected for
  // Ctrl+C instead.
  await popup.evaluate(() => {
    const write = navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText = (text) => { window.copied = text; return write(text); };
  });
  await popup.click('#btnReportCopy');
  await waitForToast(popup, 'Copied.');
  assert.equal(await popup.evaluate(() => window.copied), report.preview);

  // A route takes only the text built for the boxes and text as they show now (F5). With the
  // site left out and its build still on its way, all three wait, disabled, while the older
  // text, with the site in it, still shows; once the build lands, Copy copies the text without.
  await holdBuilds();
  await popup.uncheck('#reportSite');
  await sleep(300);
  assert.deepEqual(await routesDisabled(popup), [true, true, true], 'the routes wait for the build');
  assert.match((await reportOf(popup)).preview, /^Site: reported\.test$/m, 'the older text still shows');
  await releaseBuilds();
  await waitForPreview(popup, /^Site: \(not included\)$/);
  assert.deepEqual(await routesDisabled(popup), [false, false, false]);
  await popup.click('#btnReportCopy');
  await until('the text is copied', async () => (await popup.evaluate(() => window.copied)) !== report.preview);
  const copied = await popup.evaluate(() => window.copied);
  assert.match(copied, /^Site: \(not included\)$/m);
  assert.equal(copied.includes('reported.test'), false, copied);
  // A build that gets no answer leaves the preview saying so, and nothing to send until a
  // build lands again.
  await failMessages(['BUILD_REPORT']);
  await popup.check('#reportSite');
  await waitForPreview(popup, /^The preview could not be updated\. Change a box or the text to try again\.$/);
  assert.deepEqual(await routesDisabled(popup), [true, true, true], 'nothing to send after a failed build');
  await failNothing();
  await popup.uncheck('#reportNames');
  await waitForPreview(popup, /^by (?:category|rule): [^\n]*\n```$/);
  await popup.check('#reportNames');
  await waitForPreview(popup, /^Cookie names \(2\):\n_fbp\n_gcl_au\n```$/);
  // The same text again, but for the times: its last event is the state now, as of each build.
  const untimed = (text) => text.replace(/^\+\S+ /gm, '');
  const before = report.preview;
  report = await reportOf(popup);
  assert.equal(untimed(report.preview), untimed(before), 'the same text again');
  assert.deepEqual(await routesDisabled(popup), [false, false, false]);

  await popup.evaluate(() => {
    navigator.clipboard.writeText = () => Promise.reject(new DOMException('Write permission denied.', 'NotAllowedError'));
  });
  await popup.click('#btnReportCopy');
  await waitForToast(popup, 'Select the text and press Ctrl+C to copy.');
  assert.equal(await popup.evaluate(() => getSelection().toString()), report.preview, 'the whole text is selected');
  assert.equal(await focusedId(popup), 'reportPreview');
  assert.deepEqual([asked, outside, await tabsNow()], [[], [], tabsBefore], 'still nothing asked or opened');

  // Open on GitHub asks first; Back leaves the report as it is, and nothing reaches GitHub.
  await popup.click('#btnReportGithub');
  assert.deepEqual(await askOf(popup), ['This becomes a public issue under your GitHub account.', 'Continue to GitHub', 'Back']);
  assert.deepEqual([outside, await tabsNow()], [[], tabsBefore], 'nothing reaches GitHub while it asks');
  await answer(popup, 'Back');
  assert.equal(await popup.locator('#reportSheet').isVisible(), true, 'the report stays');
  assert.equal(await focusedId(popup), 'btnReportGithub');
  assert.deepEqual([outside, await tabsNow()], [[], tabsBefore], 'nothing reaches GitHub after Back');

  // Continue to GitHub: one request, for the issue form with the text the preview shows, in a
  // tab in front (the reported tab is neither live nor fullscreen).
  await popup.click('#btnReportGithub');
  const issueOpened = nextPage(/^https:\/\/github\.com\//);
  await answer(popup, 'Continue to GitHub');
  const issue = await issueOpened;
  t.after(() => issue.close());
  await until('the issue form is asked for', async () => outsideTo(ISSUE_FORM).length > 0);
  await waitForToast(popup, 'Opened in a new tab.');
  assert.equal(outsideTo(ISSUE_FORM).length, 1, JSON.stringify(outside));
  assert.deepEqual(outsideTo('https://formspree.io/'), []);
  const { url, method } = outsideTo(ISSUE_FORM)[0];
  assert.equal(method, 'GET');
  assert.ok(url.length <= 6000, `the URL is ${url.length} characters`);
  const link = new URL(url);
  assert.equal(link.origin + link.pathname, 'https://github.com/jonathannnty/cookie-jar/issues/new');
  const params = Object.fromEntries(link.searchParams);
  assert.deepEqual(Object.keys(params), ['template', 'title', 'site', 'version', 'what-happened', 'diagnostics']);
  assert.deepEqual([params.template, params.title, params.site, params.version, params['what-happened']],
    ['broken-site.yml', 'Broken site: reported.test', 'reported.test', MANIFEST_VERSION, 'The basket stays empty.']);
  assert.ok(report.preview.includes(`\`\`\`text\n${params.diagnostics}\n\`\`\``), 'the diagnostics are the ones previewed');
  assert.match(params.diagnostics, /^Cookie names \(2\):\n_fbp\n_gcl_au$/m);
  assert.ok((await tabsNow()).some((tab) => /^https:\/\/github\.com\//.test(tab.url) && tab.active), 'the issue form is in front');

  // Send privately: the full page's contact form, with the previewed text in it. Nothing is
  // sent until the form is.
  outside.length = 0;
  const fullOpened = nextPage(FULL_PAGE_REPORT);
  await popup.click('#btnReportPrivate');
  const full = await fullOpened;
  t.after(() => full.close());
  assert.ok(full.url().endsWith(`&from=${tabId}`), full.url());
  await full.waitForFunction(() => document.getElementById('cfMessage').value !== '', null, { polling: 50 });
  await full.waitForFunction(() => document.getElementById('contactDialog').open && document.getElementById('contactDialog').matches(':modal'));
  assert.equal(await full.inputValue('#cfSubject'), 'Broken site report');
  assert.equal(await full.inputValue('#cfMessage'), report.preview);
  assert.equal(await ctx.sw.evaluate(async () => (await chrome.storage.session.get('reportDraft')).reportDraft), undefined,
    'the draft is taken once');
  await sleep(500);
  assert.deepEqual(outsideTo('https://formspree.io/'), [], 'nothing sent before the form is');
  await full.fill('#cfName', 'Sam');
  await full.fill('#cfEmail', 'sam@example.com');
  await full.click('#recaptchaCheck');
  await full.click('#contactSubmit');
  await until('the form is sent', async () => outsideTo('https://formspree.io/').length > 0);
  const sent = outsideTo('https://formspree.io/');
  assert.equal(sent.length, 1, JSON.stringify(sent));
  assert.equal(sent[0].method, 'POST');
  assert.ok(sent[0].body.includes('Broken site report') && sent[0].body.includes('Site: reported.test'), 'the form sends the report');
  assert.deepEqual(asked, [], 'the popup itself asked nothing of the network');

  // A long report with apostrophes (F2): the issue form's URL, as Chrome asks for it, is 6,000
  // characters at most. Chrome writes ' in a query as %27, and the link carries it so already.
  assert.equal(await popup.evaluate(() => new URL("https://github.com/?a='").href), 'https://github.com/?a=%27');
  const long = `${'é'.repeat(9)}'`.repeat(100);
  await popup.fill('#reportWhat', long);
  await waitForPreview(popup, /^What happened:\né{9}'/);
  outside.length = 0;
  await popup.click('#btnReportGithub');
  const longOpened = nextPage(/^https:\/\/github\.com\//);
  await answer(popup, 'Continue to GitHub');
  const longIssue = await longOpened;
  t.after(() => longIssue.close());
  await until('the long issue form is asked for', async () => outsideTo(ISSUE_FORM).length > 0);
  const longUrl = outsideTo(ISSUE_FORM)[0].url;
  t.diagnostic(`F2: the issue form's URL, as Chrome asked for it, is ${longUrl.length} characters`);
  assert.ok(longUrl.length <= 6000, `the URL is ${longUrl.length} characters`);
  assert.equal(longUrl.includes("'"), false);
  const longParams = Object.fromEntries(new URL(longUrl).searchParams);
  assert.equal(longParams['what-happened'], long, 'what happened is whole');
  assert.ok(longParams.diagnostics.endsWith('[truncated]'), longParams.diagnostics.slice(-40));
});

test('popup-broken-flow (F3): while the reported tab is fullscreen, GitHub and the contact form each open in the background, and the tab stays fullscreen', { timeout: 90000 }, async (t) => {
  t.after(() => resume('exam.test'));
  const { page, tabId } = await openPage(t, 'exam.test', '/live/exam.html', { settled: false });
  await page.click('#start');
  await page.waitForFunction(() => Boolean(document.fullscreenElement));
  await until('the tab is live-session', async () => (await reasonsFor(tabId)).includes('live-session'));
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Call or fullscreen: holding still']);
  await openReport(popup);
  outside.length = 0;

  await popup.click('#btnReportGithub');
  const issueOpened = nextPage(/^https:\/\/github\.com\//);
  await answer(popup, 'Continue to GitHub');
  const issue = await issueOpened;
  t.after(() => issue.close());
  const fullOpened = nextPage(FULL_PAGE_REPORT);
  await popup.click('#btnReportPrivate');
  const full = await fullOpened;
  t.after(() => full.close());
  await full.waitForFunction(() => document.getElementById('cfMessage').value !== '', null, { polling: 50 });

  const opened = (await tabsNow()).filter((tab) => /^https:\/\/github\.com\//.test(tab.url) || FULL_PAGE_REPORT.test(tab.url));
  assert.deepEqual(opened.map((tab) => tab.active), [false, false], JSON.stringify(opened));
  // The issue form's request, from a tab in the background, is seen too.
  await until('the issue form is asked for', async () => outsideTo(ISSUE_FORM).length > 0);
  assert.equal(outsideTo(ISSUE_FORM).length, 1, JSON.stringify(outside));
  assert.equal(await ctx.sw.evaluate(async (id) => (await chrome.tabs.get(id)).active, tabId), true, 'the reported tab stays in front');
  assert.equal(await page.evaluate(() => Boolean(document.fullscreenElement)), true, 'the tab stays fullscreen');
  assert.ok((await reasonsFor(tabId)).includes('live-session'), 'the hold stays');
});

const FULL_PAGE_FROM = /\/fullpage\/fullpage\.html\?from=(\d+)$/;

test('popup-full-page (A4, A7): ⤢ opens the full page in front, and behind the tab during a call, saying so; the exam tab stays in front and full screen', { timeout: 90000 }, async (t) => {
  t.after(() => resume('exam.test'));
  const { page, tabId } = await openPage(t, 'exam.test', '/live/exam.html', { settled: false });
  const popup = await openPopup(t, page);
  const fullPages = async () => (await tabsNow()).filter((tab) => FULL_PAGE_FROM.test(tab.url));

  // Before the call: in front, at ?from=<this tab>.
  const first = nextPage(FULL_PAGE_FROM);
  await popup.click('#btnFullPage');
  const front = await first;
  t.after(() => front.close().catch(() => {}));
  assert.equal(FULL_PAGE_FROM.exec(front.url())[1], String(tabId));
  assert.deepEqual((await fullPages()).map((tab) => tab.active), [true]);
  await front.close();

  // During the call: behind, with the toast; the exam tab stays in front and full screen.
  await page.bringToFront();
  await page.click('#start');
  await page.waitForFunction(() => Boolean(document.fullscreenElement));
  await until('the tab is live-session', async () => (await reasonsFor(tabId)).includes('live-session'));
  const popup2 = await openPopup(t, page);
  await waitForStatus(popup2, ['Call or fullscreen: holding still']);
  const second = nextPage(FULL_PAGE_FROM);
  await popup2.click('#btnFullPage');
  const behind = await second;
  t.after(() => behind.close().catch(() => {}));
  await waitForToast(popup2, 'The full page opened in a new tab.');
  assert.deepEqual((await fullPages()).map((tab) => tab.active), [false]);
  assert.equal(await ctx.sw.evaluate(async (id) => (await chrome.tabs.get(id)).active, tabId), true, 'the exam tab stays in front');
  assert.equal(await page.evaluate(() => Boolean(document.fullscreenElement)), true, 'the tab stays full screen');
});

test('popup-full-page: in a full-screen window ⤢ opens the full page behind the tab', { timeout: 90000 }, async (t) => {
  const { page, tabId } = await openPage(t, 'present.test', '/cwarn.html');
  const windowId = await ctx.sw.evaluate(async (id) => (await chrome.tabs.get(id)).windowId, tabId);
  t.after(async () => {
    await ctx.sw.evaluate((id) => chrome.windows.update(id, { state: 'normal' }), windowId);
    await until('the window is normal again', async () => (await ctx.sw.evaluate((id) => chrome.windows.get(id), windowId)).state === 'normal');
    await ctx.sw.evaluate(() => CJLive.turnBackOn(null, 'presenting'));
  });
  // The popup opens first: opening it brings the tab forward, which leaves full screen.
  const popup = await openPopup(t, page);
  await ctx.sw.evaluate((id) => chrome.windows.update(id, { state: 'fullscreen' }), windowId);
  await until('the tab is presenting', async () => (await reasonsFor(tabId)).includes('presenting'));
  const opened = nextPage(FULL_PAGE_FROM);
  await popup.click('#btnFullPage');
  const full = await opened;
  t.after(() => full.close().catch(() => {}));
  await waitForToast(popup, 'The full page opened in a new tab.');
  const made = (await tabsNow()).filter((tab) => FULL_PAGE_FROM.test(tab.url));
  assert.deepEqual(made.map((tab) => tab.active), [false], JSON.stringify(made));
});

// A message as the popup sends it, answered by the worker's handler.
const asPopup = (msg) => ctx.sw.evaluate((m) => CJMessages.handle(m, { url: chrome.runtime.getURL('popup/popup.html') }), msg);
const FULL_PAGE_SITE = /\/fullpage\/fullpage\.html\?from=(\d+)&panel=site$/;

test('popup-more: an automatic pause for a redirect loop shows [Turn back on] and More; More opens the full page at This site', { timeout: 90000 }, async (t) => {
  t.after(() => resume('more.test'));
  const { page, tabId } = await openPage(t, 'more.test', '/plain.html', { settled: false });
  await autoPause('more.test', 'auto-redirect-loop');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Paused here: site kept redirecting']);
  assert.deepEqual(await actionsOf(popup), ['Turn back on']);
  const more = popup.locator('#btnMore');
  assert.equal(await more.isVisible(), true);
  assert.equal(await more.getAttribute('aria-label'), 'More about this site');
  assert.equal(await more.textContent(), 'More');

  const opened = nextPage(FULL_PAGE_SITE);
  await more.click();
  const full = await opened;
  t.after(() => full.close().catch(() => {}));
  assert.equal(FULL_PAGE_SITE.exec(full.url())[1], String(tabId));
  const made = (await tabsNow()).filter((tab) => FULL_PAGE_SITE.test(tab.url));
  assert.deepEqual(made.map((tab) => tab.active), [true], JSON.stringify(made));
});

test('popup-more (A4, A7): during a call, and in a full-screen window, More opens the full page behind the tab, and the popup says so', { timeout: 120000 }, async (t) => {
  t.after(() => Promise.all([resume('exam.test'), resume('present-more.test')]));
  const fullPages = async () => (await tabsNow()).filter((tab) => FULL_PAGE_SITE.test(tab.url));

  // During a call: the pause shows, and the call's own reason is behind More.
  const exam = await openPage(t, 'exam.test', '/live/exam.html', { settled: false });
  await exam.page.click('#start');
  await exam.page.waitForFunction(() => Boolean(document.fullscreenElement));
  await until('the tab is live-session', async () => (await reasonsFor(exam.tabId)).includes('live-session'));
  await asPopup({ type: 'PAUSE_SITE', tabId: exam.tabId });
  const popup = await openPopup(t, exam.page);
  await waitForStatus(popup, ['Paused on exam.test']);
  assert.equal(await popup.locator('#btnMore').isVisible(), true);
  const first = nextPage(FULL_PAGE_SITE);
  await popup.click('#btnMore');
  const behind = await first;
  t.after(() => behind.close().catch(() => {}));
  await waitForToast(popup, 'The full page opened in a new tab.');
  assert.deepEqual((await fullPages()).map((tab) => tab.active), [false]);
  assert.equal(await ctx.sw.evaluate(async (id) => (await chrome.tabs.get(id)).active, exam.tabId), true, 'the exam tab stays in front');
  assert.equal(await exam.page.evaluate(() => Boolean(document.fullscreenElement)), true, 'the tab stays full screen');
  await behind.close();
  await exam.page.evaluate(() => document.exitFullscreen());

  // In a full-screen window: a paused site with an automatic pause too.
  const { page, tabId } = await openPage(t, 'present-more.test', '/cwarn.html');
  const windowId = await ctx.sw.evaluate(async (id) => (await chrome.tabs.get(id)).windowId, tabId);
  t.after(async () => {
    await ctx.sw.evaluate((id) => chrome.windows.update(id, { state: 'normal' }), windowId);
    await until('the window is normal again', async () => (await ctx.sw.evaluate((id) => chrome.windows.get(id), windowId)).state === 'normal');
    await ctx.sw.evaluate(() => CJLive.turnBackOn(null, 'presenting'));
  });
  const popup2 = await openPopup(t, page);
  await ctx.sw.evaluate((id) => chrome.windows.update(id, { state: 'fullscreen' }), windowId);
  await until('the tab is presenting', async () => (await reasonsFor(tabId)).includes('presenting'));
  await asPopup({ type: 'PAUSE_SITE', tabId });
  await autoPause('present-more.test', 'auto-reloads');
  await popup2.locator('#btnMore').waitFor({ state: 'visible' });
  const second = nextPage(FULL_PAGE_SITE);
  await popup2.click('#btnMore');
  const full = await second;
  t.after(() => full.close().catch(() => {}));
  await waitForToast(popup2, 'The full page opened in a new tab.');
  assert.deepEqual((await fullPages()).map((tab) => tab.active), [false]);
});

test('popup-status (5.5): the settings lines never show, in the status line or its toasts', { timeout: 90000 }, async (t) => {
  t.after(async () => {
    await resume('settings.test');
    await setPrefs({ autoApply: true, autoConsent: { enabled: true } });
  });
  await setPrefs({ autoApply: false, autoConsent: { enabled: false } });
  const { page } = await openPage(t, 'settings.test', '/cwarn.html');
  const popup = await openPopup(t, page);
  // Nothing paused: the settings are not reasons, and the dot shows the banners left to the person.
  await waitForStatus(popup, ['Active here']);
  assert.deepEqual(await dotsOf(popup), ['status-dot--banners-off']);
  assert.equal(await popup.locator('#btnMore').count(), 0, 'no More for a setting');

  await popup.click('#btnPause');
  await waitForStatus(popup, ['Paused on settings.test']);
  assert.equal(await popup.locator('#btnMore').count(), 0, 'no More for a setting');
  await action(popup, 'Resume').click();
  await waitForToast(popup, 'Done.');
  await waitForStatus(popup, ['Active here']);
  assert.deepEqual(await dotsOf(popup), ['status-dot--banners-off']);
});

test('popup-status (5.1): a site of 63 characters is shortened in the middle in the status line, its full name stays for screen readers and in the site bar\'s title, and the buttons are described by it', { timeout: 90000 }, async (t) => {
  const site = `${'s'.repeat(63 - '.test'.length)}.test`;
  t.after(() => resume(site));
  const { page, tabId } = await openPage(t, site, '/cwarn.html');
  await asPopup({ type: 'PAUSE_SITE', tabId });
  const popup = await openPopup(t, page);
  const short = `${site.slice(0, 11)}…${site.slice(-18)}`;
  await waitForStatus(popup, [`Paused on ${short}`]);
  const row = await popup.evaluate(() => ({
    hidden: document.getElementById('status-text-0').getAttribute('aria-hidden'),
    full: document.getElementById('status-full-0')?.textContent,
    described: document.querySelector('#statusRows .status-action').getAttribute('aria-describedby'),
    title: document.getElementById('siteLabel').title,
    label: document.getElementById('siteLabel').textContent,
  }));
  assert.equal(row.hidden, 'true');
  assert.equal(row.full, `Paused on ${site}`);
  assert.equal(row.described, 'status-full-0');
  assert.ok(row.title.includes(site), row.title);
  assert.ok(row.label.startsWith(short), row.label);
  assert.ok(!row.label.includes(site), 'the bar shows it short');
});

test('popup-status (5.1): a second click while a status button\'s action runs does nothing: its message goes once, focus stays, and one toast says what it did', { timeout: 90000 }, async (t) => {
  t.after(() => resume('busy.test'));
  const { page, tabId } = await openPage(t, 'busy.test', '/plain.html', { settled: false });
  await asPopup({ type: 'PAUSE_SITE', tabId });
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Paused on busy.test']);
  // The worker counts the Resume messages, and answers each 500 ms late, so that a second
  // click comes while the first one's action runs.
  await ctx.sw.evaluate(() => {
    self.__slowHandle = self.__slowHandle || CJMessages.handle;
    const real = self.__slowHandle;
    self.__slowCount = 0;
    CJMessages.handle = async (msg, sender) => {
      if (msg && msg.type === 'RESUME_SITE') {
        self.__slowCount += 1;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      return real(msg, sender);
    };
  });
  t.after(() => ctx.sw.evaluate(() => {
    if (self.__slowHandle) CJMessages.handle = self.__slowHandle;
    delete self.__slowHandle;
    delete self.__slowCount;
  }));
  // Every text the toast shows.
  await popup.evaluate(() => {
    window.__toasts = [];
    new MutationObserver(() => window.__toasts.push(document.getElementById('toast').textContent))
      .observe(document.getElementById('toast'), { childList: true, characterData: true, subtree: true });
  });

  await action(popup, 'Resume').dblclick();
  assert.equal(await popup.evaluate(() => document.activeElement.textContent), 'Resume', 'focus stays on the button');
  await waitForToast(popup, 'Done.');
  await waitForStatus(popup, ['Active here']);
  await sleep(1000);
  assert.equal(await ctx.sw.evaluate(() => self.__slowCount), 1, 'one Resume message');
  assert.deepEqual(await popup.evaluate(() => window.__toasts), ['Done.'], 'one toast');
});

test('popup-ask (5.6): a split question with two 63-character sites that differ only at the end shows two one-line labels that differ visibly, with full accessible names', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([failNothing(), resume('left.test'), resume('right.test')]));
  const left = await openPage(t, 'left.test', '/plain.html', { settled: false });
  const right = await openPage(t, 'right.test', '/plain.html', { settled: false });
  const pad = 's'.repeat(63 - '.one.test'.length);
  const sites = [`${pad}.one.test`, `${pad}.two.test`];
  await ctx.sw.evaluate((panes) => {
    self.__realHandle = self.__realHandle || CJMessages.handle;
    const real = self.__realHandle;
    CJMessages.handle = async (msg, sender) => (msg && msg.type === 'GET_SITE_STATUS'
      ? { ...await real(msg, sender), split: { tabs: panes } }
      : real(msg, sender));
  }, [{ tabId: left.tabId, site: sites[0] }, { tabId: right.tabId, site: sites[1] }]);
  const popup = await openPopup(t, left.page);
  await popup.click('#btnPause');
  const [, ...labels] = await askOf(popup);
  const short = (site) => `${site.slice(0, 11)}…${site.slice(-18)}`;
  assert.deepEqual(labels, [`Pause on ${short(sites[0])}`, `Pause on ${short(sites[1])}`, 'Cancel']);
  assert.notEqual(labels[0], labels[1]);
  const buttons = await popup.evaluate(() => [...document.querySelectorAll('#askButtons button')].map((b) => ({
    name: b.getAttribute('aria-label'), title: b.title, height: b.getBoundingClientRect().height, overflow: b.scrollWidth - b.clientWidth,
  })));
  assert.deepEqual(buttons.slice(0, 2).map((b) => [b.name, b.title]), sites.map((site) => [`Pause on ${site}`, `Pause on ${site}`]));
  for (const b of buttons) assert.equal(b.height, buttons[2].height, 'one line, as Cancel is');
  assert.deepEqual(buttons.map((b) => b.overflow), [0, 0, 0]);
  await answer(popup, 'Cancel');
});

// D-19: an incognito tab's report is shown only in incognito contexts, and Cookie Jar's own
// form would open in a regular window. This browser cannot run Cookie Jar in incognito, so the
// worker's BUILD_REPORT says the tab is incognito, as it does for a tab there (the worker's own
// refusal: report-wiring and incognito-state).
test('popup-broken-flow (D-19): for an incognito tab the report offers Open on GitHub and Copy, and says why it does not offer Send privately', { timeout: 90000 }, async (t) => {
  const site = 'quiet.test';
  t.after(() => resume(site));
  t.after(() => failNothing());
  const { page } = await openPage(t, site, '/plain.html', { settled: false });
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  await asIncognito();
  await openReport(popup);
  assert.deepEqual([await popup.locator('#btnReportPrivate').isVisible(), await popup.locator('#reportPrivateNote').isVisible()],
    [false, true]);
  assert.equal(await popup.locator('#reportPrivateNote').textContent(),
    "Send privately isn't available in incognito, because Cookie Jar's form opens in a regular window.");
  const controls = await controlsOf(popup);
  for (const control of ['button: Open on GitHub', 'button: Copy']) assert.ok(controls.includes(control), `${control} in ${JSON.stringify(controls)}`);
  assert.equal(controls.includes('button: Send privately'), false, JSON.stringify(controls));
  // At 400×300 the line wraps: nothing in the sheet reaches past the popup's width.
  await popup.setViewportSize({ width: 400, height: 300 });
  const past = await popup.evaluate(() => [...document.querySelectorAll('#reportSheet *')]
    .filter((el) => el.getClientRects().length && el.getBoundingClientRect().right > document.scrollingElement.clientWidth + 0.5)
    .map((el) => el.id || el.className || el.tagName));
  assert.deepEqual(past, []);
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
  t.after(() => setNotices({ firstOpen: 'shown', welcome: 'shown' }));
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
  // The sheet opens once GET_TAB answers: wait for its question.
  await popup.waitForFunction(() => document.getElementById('brokenText').textContent !== '');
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

test('popup-no-reply: a pause by the ‖ button that gets no reply says so, and nothing is paused', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([failNothing(), resume('noreply3.test')]));
  const { page } = await openPage(t, 'noreply3.test', '/cwarn.html');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  await failMessages(['PAUSE_SITE']);
  await popup.click('#btnPause');
  await waitForToast(popup, 'Cookie Jar did not respond. Try again.');
  await waitForStatus(popup, ['Active here']);
  assert.deepEqual(await pausedSites(), []);
});

test('popup-no-reply: a resume by the ‖ button that gets no reply says so, and the site stays paused', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([failNothing(), resume('noreply2.test')]));
  const { page } = await openPage(t, 'noreply2.test', '/cwarn.html');
  const popup = await openPopup(t, page);
  await popup.click('#btnPause');
  await waitForStatus(popup, ['Paused on noreply2.test']);
  await failMessages(['RESUME_SITE']);
  const rendered = await popup.evaluate(() => renders);
  await popup.click('#btnPause');
  await popup.waitForFunction((n) => renders > n, rendered); // the click has had its answer
  await waitForToast(popup, 'Cookie Jar did not respond. Try again.');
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
  await toggleOf(popup, 'functional').click();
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
    // A face loads when text uses it; load() asks for the two the popup and the full page use.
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

// ── Phase 2's reasons, each with its actions (G1, G6) ─────────────────────

test('popup-states: an action says what still applies after it: [Resume now] with the site paused too', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([asPopup({ type: 'UNSNOOZE' }), resume('stillapplies.test')]));
  const { page, tabId } = await openPage(t, 'stillapplies.test', '/cwarn.html');
  await asPopup({ type: 'PAUSE_SITE', tabId });
  await asPopup({ type: 'SNOOZE', until: Date.now() + HOUR });
  const popup = await openPopup(t, page);
  await waitForFirst(popup, /^Snoozed everywhere until \S+/);
  await action(popup, 'Resume now').click();
  await waitForToast(popup, 'Done. Still applies: Paused on stillapplies.test');
  await waitForStatus(popup, ['Paused on stillapplies.test']);
});

test('popup-states: snoozed, [Resume now] ends the snooze in every tab and says so', { timeout: 90000 }, async (t) => {
  t.after(() => ctx.sw.evaluate(() => CJMessages.handle({ type: 'UNSNOOZE' }, { url: chrome.runtime.getURL('popup/popup.html') })));
  const { page } = await openPage(t, 'snoozed.test', '/cwarn.html');
  const end = Date.now() + HOUR;
  assert.deepEqual(await ctx.sw.evaluate((e) => CJMessages.handle({ type: 'SNOOZE', until: e }, { url: chrome.runtime.getURL('popup/popup.html') }), end), { ok: true, until: end });
  const popup = await openPopup(t, page);
  await waitForFirst(popup, /^Snoozed everywhere until \S+/);
  assert.deepEqual(await actionsOf(popup), ['Resume now']);
  await reachReport(popup, 'snoozed.test', 'snoozed');
  await waitForFirst(popup, /^Snoozed everywhere until \S+/);
  await action(popup, 'Resume now').click();
  await waitForStatus(popup, ['Active here']);
  await waitForToast(popup, 'Done.');
  assert.equal(await ctx.sw.evaluate(async () => (await chrome.storage.local.get('snoozeUntil')).snoozeUntil), undefined);
  assert.equal(await popup.locator('#btnSnooze').textContent(), 'Snooze…');
});

// 2026-12-22, the owner's request: an automatic pause shows one button, Turn back on. The
// worker still offers Keep paused, and still stamps the pause shown, but the popup draws no
// button for it: the site stays paused with no click. "Something broken?" is on the jar's
// last line, level with Snooze, at the right (x = 330).
test('popup-states: an automatic pause for reloads shows [Turn back on] alone, as text, in this popup session and in later ones, with "Something broken?" beside Snooze; Turn back on ends it', { timeout: 90000 }, async (t) => {
  t.after(() => resume('reloads.test'));
  const { page } = await openPage(t, 'reloads.test', '/plain.html', { settled: false });
  await autoPause('reloads.test', 'auto-reloads');
  // The popup's own wording: shorter than the full page's.
  const text = 'Paused here: page kept reloading';
  const stored = async () => (await autoPausesOf())['reloads.test']?.standDown ?? null;
  const popup = await openPopup(t, page);
  await waitForStatus(popup, [text]);
  assert.deepEqual(await dotsOf(popup), ['status-dot--stand-down']);
  assert.deepEqual(await actionsOf(popup), ['Turn back on']);
  assert.equal(await popup.locator('#btnMore').count(), 0, 'nothing is left out, so no More');
  assert.deepEqual(await mainActionsOf(popup), [], 'no button shows as the main button');
  await until('the status that showed it stamped it shown', async () => typeof (await stored())?.shownAt === 'number');

  // "Something broken?" is not on the status line: it is on Snooze's line, their middles
  // level, after Snooze and ending at x = 330.
  const at = await popup.evaluate(() => {
    const box = (id) => document.getElementById(id).getBoundingClientRect();
    const [broken, snooze] = [box('btnBroken'), box('btnSnooze')];
    return {
      inStatus: document.getElementById('statusLine').contains(document.getElementById('btnBroken')),
      visible: !document.getElementById('btnBroken').classList.contains('hidden'),
      middles: [(broken.top + broken.bottom) / 2, (snooze.top + snooze.bottom) / 2],
      right: broken.right,
      after: broken.left - snooze.right,
    };
  });
  assert.equal(at.inStatus, false, '"Something broken?" left the status line');
  assert.equal(at.visible, true);
  assert.ok(Math.abs(at.middles[0] - at.middles[1]) <= 1, `"Something broken?" and Snooze have their middles at ${at.middles}`);
  assert.ok(Math.abs(at.right - 330) <= 1, `"Something broken?" ends at ${at.right}`);
  assert.ok(at.after > 0, `"Something broken?" is right of Snooze (${at.after} px between)`);

  // The same popup session asks again, with no act of the person's: the tab finishes a load
  // (tabs.onUpdated complete), and a render runs. Turn back on is still the one button.
  await page.reload();
  await popup.evaluate(() => render());
  await waitForStatus(popup, [text]);
  assert.deepEqual(await actionsOf(popup), ['Turn back on'], 'one button in this session');
  assert.equal(typeof (await stored())?.shownAt, 'number', 'the pause stays, with no click');

  // A popup opened later shows the same. Turn back on ends the pause.
  const later = await openPopup(t, page);
  await waitForStatus(later, [text]);
  assert.deepEqual(await actionsOf(later), ['Turn back on']);
  await reachReport(later, 'reloads.test', 'auto-reloads');
  await waitForStatus(later, [text]);
  await action(later, 'Turn back on').click();
  await waitForStatus(later, ['Active here']);
  await waitForToast(later, 'Done.');
  assert.equal(await stored(), null, 'the automatic pause is gone');

  // The first popup, still open, sees the pause gone; a new pause for the same reason shows
  // Turn back on alone again.
  await popup.evaluate(() => render());
  await waitForStatus(popup, ['Active here']);
  await autoPause('reloads.test', 'auto-reloads');
  await popup.evaluate(() => render());
  await waitForStatus(popup, [text]);
  await waitForActions(popup, ['Turn back on']);
});

test('popup-states: an automatic pause for a redirect loop shows [Turn back on] and More, as text; this popup session asks again after a reload, and the pause stays', { timeout: 90000 }, async (t) => {
  t.after(() => resume('loop.test'));
  const { page, tabId } = await openPage(t, 'loop.test', '/plain.html', { settled: false });
  await page.evaluate(() => { window.__loaded = 'before'; });
  await autoPause('loop.test', 'auto-redirect-loop');
  const text = 'Paused here: site kept redirecting';
  const popup = await openPopup(t, page);
  await waitForStatus(popup, [text]);
  assert.deepEqual(await actionsOf(popup), ['Turn back on']);
  assert.equal(await popup.locator('#btnMore').isVisible(), true, 'the Clear action is behind More');
  assert.deepEqual(await mainActionsOf(popup), [], 'no button shows as the main button');

  // The tab reloads, through the worker (the popup's Clear button has moved to the full page).
  const reloaded = page.waitForEvent('load');
  await ctx.sw.evaluate((id) => CJMessages.handle({ type: 'RELOAD_TAB', tabId: id }, { url: chrome.runtime.getURL('popup/popup.html') }), tabId);
  await reloaded;
  assert.equal(await page.evaluate(() => window.__loaded), undefined, 'the tab reloaded');
  assert.ok((await autoPausesOf())['loop.test']?.standDown, 'the automatic pause stays');
  // This popup session asks again after the reload: Turn back on is still the one button.
  await popup.evaluate(() => render());
  await waitForActions(popup, ['Turn back on']);
  await reachReport(popup, 'loop.test', 'auto-redirect-loop');
  await waitForStatus(popup, [text]);
});

test('popup-states: a sign-in hold, and the real [Not signing in? Turn back on] ends it; the tracker the page sets afterwards goes', { timeout: 120000 }, async (t) => {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('pwpop.test', '/signin/login.html'));
  await page.fill('#password', 'correct horse');
  await page.click('#signin');
  await page.waitForURL(/\/\/pwpop\.test:\d+\/signin\/login\.html\?view=home$/);
  await until('pwpop.test is held for the sign-in', async () => (await signinHeld()).includes('pwpop.test'));

  const popup = await openPopup(t, page);
  await waitForFirst(popup, /^Signing in: standing down until \S+/);
  assert.deepEqual(await actionsOf(popup), ['Not signing in? Turn back on']);
  await reachReport(popup, 'pwpop.test', 'signin-hold');
  await waitForFirst(popup, /^Signing in: standing down until \S+/);
  await action(popup, 'Not signing in? Turn back on').click();
  await waitForStatus(popup, ['Active here']);
  await waitForToast(popup, 'Done.');
  assert.equal((await signinHeld()).includes('pwpop.test'), false, 'the hold is gone');
  // The page writes _fbp every 2 s; with the hold gone it is deleted within 10 s.
  await page.waitForFunction(() => !document.cookie.split('; ').some((c) => c.startsWith('_fbp=')), null, { polling: 100, timeout: 10 * SEC });
});

test('popup-states: an exam in fullscreen holds its tab still, and [Not in a call? Turn back on here] turns Cookie Jar back on there', { timeout: 90000 }, async (t) => {
  const { page, tabId } = await openPage(t, 'exam.test', '/live/exam.html', { settled: false });
  await page.click('#start');
  await page.waitForFunction(() => Boolean(document.fullscreenElement));
  await until('the tab is live-session', async () => (await reasonsFor(tabId)).includes('live-session'));
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Call or fullscreen: holding still']);
  assert.deepEqual(await actionsOf(popup), ['Not in a call? Turn back on here']);
  await reachReport(popup, 'exam.test', 'live-session');
  await waitForStatus(popup, ['Call or fullscreen: holding still']);
  await action(popup, 'Not in a call? Turn back on here').click();
  await waitForStatus(popup, ['Active here']);
  await waitForToast(popup, 'Done.');
  assert.equal((await reasonsFor(tabId)).includes('live-session'), false);
  assert.equal(await page.evaluate(() => Boolean(document.fullscreenElement)), true, 'the page is left as it is');
});

test('popup-states: presenting (a fullscreen window) holds every tab still, and [Turn back on now] ends it', { timeout: 90000 }, async (t) => {
  const { page, tabId } = await openPage(t, 'present.test', '/cwarn.html');
  const windowId = await ctx.sw.evaluate(async (id) => (await chrome.tabs.get(id)).windowId, tabId);
  t.after(async () => {
    await ctx.sw.evaluate((id) => chrome.windows.update(id, { state: 'normal' }), windowId);
    await until('the window is normal again', async () => (await ctx.sw.evaluate((id) => chrome.windows.get(id), windowId)).state === 'normal');
    // No presenting hold is left for the scenarios after this one, whatever happened here.
    await ctx.sw.evaluate(() => CJLive.turnBackOn(null, 'presenting'));
  });
  await ctx.sw.evaluate((id) => chrome.windows.update(id, { state: 'fullscreen' }), windowId);
  await until('the tab is presenting', async () => (await reasonsFor(tabId)).includes('presenting'));
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Presenting or full screen: holding still in every tab']);
  assert.deepEqual(await actionsOf(popup), ['Turn back on now']);
  await reachReport(popup, 'present.test', 'presenting');
  await waitForStatus(popup, ['Presenting or full screen: holding still in every tab']);
  await action(popup, 'Turn back on now').click();
  await waitForStatus(popup, ['Active here']);
  await waitForToast(popup, 'Done.');
  assert.equal((await reasonsFor(tabId)).includes('presenting'), false);
});

test('popup-states: with Apply automatically off, the tracker and site-preference rows are inactive and nothing says trackers are deleted, the status line included', { timeout: 90000 }, async (t) => {
  t.after(() => setPrefs({ autoApply: true, simple: SIMPLE_DEFAULTS }));
  await setPrefs({ autoApply: false, simple: SIMPLE_DEFAULTS });
  const { page } = await openPage(t, 'applyoff.test', '/cwarn.html');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  // Each row: [aria-disabled, its "Apply automatically is off" note shows].
  const rowsShown = () => popup.evaluate(() => ['banners', 'trackers', 'functional'].map((id) => [
    document.getElementById(`tog-${id}`).getAttribute('aria-disabled'),
    !document.getElementById(`note-${id}`).classList.contains('hidden'),
  ]));
  assert.deepEqual(await rowsShown(), [[null, false], ['true', true], ['true', true]]);
  assert.equal(await popup.locator('#note-trackers').textContent(), 'Apply automatically is off in Settings');
  // An inactive row's note takes the place of "all sites": each row keeps its two lines (spec 5.2).
  const OFF = 'Apply automatically is off in Settings';
  assert.deepEqual(await popup.evaluate(() => [...document.querySelectorAll('#rows .toggle-text')]
    .map((el) => [...el.querySelectorAll('.toggle-scope, .toggle-note')].filter((s) => s.getClientRects().length).map((s) => s.textContent).join('|'))),
  ['all sites', OFF, OFF]);
  assert.deepEqual(await popup.evaluate(() => ['banners', 'trackers', 'functional']
    .map((id) => document.getElementById(`tog-${id}`).getAttribute('aria-describedby'))), ['scope-banners', 'scope-trackers note-trackers', 'scope-functional note-functional']);

  // A click on an inactive row changes nothing, and asks nothing. (Playwright clicks a
  // control marked aria-disabled only when forced; a person's click reaches it.)
  const before = await prefs();
  await toggleOf(popup, 'trackers').click({ force: true });
  await toggleOf(popup, 'functional').click({ force: true });
  await sleep(500);
  assert.equal(await popup.locator('#askSheet').isVisible(), false, 'nothing asked');
  assert.deepEqual(await prefs(), before, 'nothing written');
  assert.deepEqual(await popup.evaluate(() => ['trackers', 'functional'].map((id) => document.getElementById(`tog-${id}`).checked)), [true, true]);

  // Nothing the popup shows, its ⓘ texts included, says Cookie Jar deletes cookies.
  const texts = [await popup.evaluate(() => document.body.innerText)];
  for (const id of ['info-banners', 'info-trackers', 'info-functional']) {
    await popup.focus(`#${id}`);
    await popup.waitForFunction(() => document.getElementById('infoPopover').classList.contains('visible'));
    texts.push(await popup.locator('#infoBody').textContent());
  }
  assert.match(texts[2], /^Apply automatically is off in Settings/, "the trackers row's ⓘ says why it is inactive");
  for (const text of texts) assert.doesNotMatch(text, /(?<!not )\bdelet(?:es|ing)\b/i);
  await reachReport(popup, 'applyoff.test', 'cookies-off-by-you');
  await waitForStatus(popup, ['Active here']);
  assert.equal(await popup.locator('#btnMore').count(), 0, 'no More for a setting');

  // The note is a link to Settings > Automation.
  const opened = nextPage(/\/fullpage\/fullpage\.html\?from=\d+#settings\/automation$/);
  await popup.click('#note-trackers');
  const full = await opened;
  t.after(() => full.close());
  await full.waitForFunction(() => !document.getElementById('section-settings').hidden);
  assert.equal(await full.locator('#settingsParts a[aria-current="location"]').getAttribute('data-part'), 'automation');
});

test('popup-states: a page Cookie Jar has no access to says so, with nothing to pause; its sheet offers only Report this site', { timeout: 90000 }, async (t) => {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  // Chrome refuses an unsafe port itself, with no request made: its error page is a web
  // URL where no extension script ever runs.
  await page.goto('http://noaccess.test:9/').catch(() => {});
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Cookie Jar has no access to this page']);
  assert.equal(await popup.locator('#btnPause').isVisible(), false, 'nothing to pause');
  assert.deepEqual(await actionsOf(popup), []);
  assert.equal(await popup.locator('#btnBroken').isVisible(), true);
  await popup.click('#btnBroken');
  assert.deepEqual(await visibleSheetButtons(popup), ['Report this site', 'Done']);
  await popup.click('#btnSheetDone');
  await reachReport(popup, 'noaccess.test');
  assert.deepEqual(await pausedSites(), [], 'nothing paused');
});

// ── The rows' questions (G2, G7) and split view ───────────────────────────

test('popup-g7: turning a protection off asks first; [Pause on {site}] pauses the site and changes no setting, Escape changes nothing, [Off on all sites] turns it off everywhere; "Keep site preferences" off applies at once', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([resume('g7.test'), setPrefs({ autoConsent: { enabled: true }, simple: SIMPLE_DEFAULTS })]));
  await setPrefs({ simple: SIMPLE_DEFAULTS });
  const { page } = await openPage(t, 'g7.test', '/cwarn.html');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  const checked = () => popup.evaluate(() => document.getElementById('tog-trackers').checked);

  // Pause on g7.test: the site is paused, and no setting changes.
  await toggleOf(popup, 'trackers').click();
  assert.deepEqual(await askOf(popup), ['Only this site? Pause here instead.', 'Pause on g7.test', 'Off on all sites']);
  assert.equal(await focusedText(popup), 'Pause on g7.test', 'the first answer has focus');
  await answer(popup, 'Pause on g7.test');
  await waitForStatus(popup, ['Paused on g7.test']);
  await waitForToast(popup, 'Protection paused on g7.test');
  assert.deepEqual(await pausedSites(), ['g7.test']);
  assert.equal((await prefs()).simple.optional, false, 'trackers are still deleted on all sites');
  await popup.waitForFunction(() => document.getElementById('tog-trackers').checked === true);
  await action(popup, 'Resume').click();
  await waitForStatus(popup, ['Active here']);

  // Escape leaves the question: nothing is written, and the switch shows what is stored.
  await toggleOf(popup, 'trackers').click();
  await askOf(popup);
  await popup.keyboard.press('Escape');
  await popup.locator('#askSheet[open]').waitFor({ state: 'hidden' });
  await popup.waitForFunction(() => document.getElementById('tog-trackers').checked === true);
  assert.equal((await prefs()).simple.optional, false);
  assert.deepEqual(await pausedSites(), []);

  // Off on all sites: written for every site.
  await toggleOf(popup, 'trackers').click();
  await askOf(popup);
  await answer(popup, 'Off on all sites');
  await until('trackers are kept on all sites', async () => (await prefs()).simple.optional === true);
  await waitForStatus(popup, ['Active here']);
  assert.equal(await checked(), false);

  // Turning it on asks nothing.
  await toggleOf(popup, 'trackers').click();
  await waitForStatus(popup, ['Active here']);
  assert.equal(await popup.locator('#askSheet').isVisible(), false, 'nothing asked');
  assert.equal((await prefs()).simple.optional, false);

  // Auto-reject banners is a protection too: off asks the same question.
  await toggleOf(popup, 'banners').click();
  assert.deepEqual(await askOf(popup), ['Only this site? Pause here instead.', 'Pause on g7.test', 'Off on all sites']);
  await popup.keyboard.press('Escape');
  await popup.locator('#askSheet[open]').waitFor({ state: 'hidden' });
  await popup.waitForFunction(() => document.getElementById('tog-banners').checked === true);
  assert.equal((await prefs()).autoConsent.enabled, true, 'nothing written');

  // Keep site preferences off makes Cookie Jar delete more, the opposite of a pause: it is
  // written at once, with no question (task-16-round-1-findings I2).
  await toggleOf(popup, 'functional').click();
  await until('functional cookies are deleted on all sites', async () => (await prefs()).simple.functional === false);
  assert.equal(await popup.locator('#askSheet').isVisible(), false, 'nothing asked');
  await popup.waitForFunction(() => document.getElementById('tog-functional').checked === false);
  assert.deepEqual(await pausedSites(), [], 'no site paused');
});

// task-16-rulings-1, 2: where the person's own pause covers the site, "Pause on {site}" would
// change nothing, so turning a row off applies at once. A pause that ends by itself (an
// automatic one, a hold, a snooze) still gets the question.
test('popup-g7: on a site the person paused, turning a row off applies at once, with no question; on a site paused only automatically, it still asks', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([resume('g7-paused.test'), resume('g7-auto.test'), setPrefs({ simple: SIMPLE_DEFAULTS })]));
  await setPrefs({ simple: SIMPLE_DEFAULTS });

  // Paused by the person (the ‖ button): the change is written with no question.
  const { page } = await openPage(t, 'g7-paused.test', '/cwarn.html');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  await popup.click('#btnPause');
  await waitForStatus(popup, ['Paused on g7-paused.test']);
  await toggleOf(popup, 'trackers').click();
  await until('trackers are kept on all sites', async () => (await prefs()).simple.optional === true);
  assert.equal(await popup.locator('#askSheet').isVisible(), false, 'nothing asked');
  await popup.waitForFunction(() => document.getElementById('tog-trackers').checked === false);
  assert.deepEqual(await pausedSites(), ['g7-paused.test'], 'the pause is as it was');
  await setPrefs({ simple: SIMPLE_DEFAULTS });

  // Paused only automatically: the question still comes, and Escape writes nothing.
  const auto = await openPage(t, 'g7-auto.test', '/plain.html', { settled: false });
  await autoPause('g7-auto.test', 'auto-reloads');
  const later = await openPopup(t, auto.page);
  await waitForStatus(later, ['Paused here: page kept reloading']);
  await toggleOf(later, 'trackers').click();
  assert.deepEqual(await askOf(later), ['Only this site? Pause here instead.', 'Pause on g7-auto.test', 'Off on all sites']);
  await later.keyboard.press('Escape');
  await later.locator('#askSheet[open]').waitFor({ state: 'hidden' });
  assert.equal((await prefs()).simple.optional, false, 'nothing written');
});

test('popup-g2: a row whose categories disagree shows mixed, and asks before it sets every category under it; nothing is written before [Change all]', { timeout: 90000 }, async (t) => {
  const stored = await prefs();
  t.after(() => setPrefs(stored));
  // Advanced: tracking and advertising are deleted, analytics kept.
  await setPrefs({ mode: 'advanced', categories: { ...stored.categories, tracking: false, advertising: false, analytics: true } });
  const mixed = await prefs();
  const { page } = await openPage(t, 'mixed.test', '/cwarn.html');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  const shown = () => popup.evaluate(() => {
    const input = document.getElementById('tog-trackers');
    return { checked: input.checked, mixed: input.indeterminate };
  });
  await popup.waitForFunction(() => document.getElementById('tog-trackers').indeterminate);
  assert.deepEqual(await shown(), { checked: false, mixed: true });

  await toggleOf(popup, 'trackers').click();
  assert.deepEqual(await askOf(popup), ['Set every category under Block trackers & ads to on?', 'Change all', 'Cancel']);
  assert.deepEqual(await prefs(), mixed, 'nothing written while it asks');
  await answer(popup, 'Cancel');
  await popup.waitForFunction(() => document.getElementById('tog-trackers').indeterminate);
  assert.deepEqual(await prefs(), mixed, 'nothing written after Cancel');

  await toggleOf(popup, 'trackers').click();
  await askOf(popup);
  await answer(popup, 'Change all');
  await until('every tracker category is deleted', async () => {
    const { categories } = await prefs();
    return [categories.tracking, categories.advertising, categories.analytics].every((kept) => kept === false);
  });
  await popup.waitForFunction(() => document.getElementById('tog-trackers').checked && !document.getElementById('tog-trackers').indeterminate);
});

test('popup-split: in split view the ‖ button asks which pane\'s site to pause, and pauses the one chosen', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([failNothing(), resume('left.test'), resume('right.test')]));
  const left = await openPage(t, 'left.test', '/plain.html', { settled: false });
  const right = await openPage(t, 'right.test', '/plain.html', { settled: false });
  // No extension can make a split view (task-16-report, Step 4), so GET_SITE_STATUS answers
  // as it does for a tab beside another in one: with the two panes, left to right.
  await ctx.sw.evaluate((panes) => {
    self.__realHandle = self.__realHandle || CJMessages.handle;
    const real = self.__realHandle;
    CJMessages.handle = async (msg, sender) => (msg && msg.type === 'GET_SITE_STATUS'
      ? { ...await real(msg, sender), split: { tabs: panes } }
      : real(msg, sender));
  }, [{ tabId: left.tabId, site: 'left.test' }, { tabId: right.tabId, site: 'right.test' }]);
  const popup = await openPopup(t, left.page);
  await waitForStatus(popup, ['Active here']);
  assert.equal(await popup.locator('#btnPause').getAttribute('aria-label'), 'Pause protection: choose a site');

  await popup.click('#btnPause');
  assert.deepEqual(await askOf(popup), ['Two sites are side by side here. Pause which one?', 'Pause on left.test', 'Pause on right.test', 'Cancel']);
  await answer(popup, 'Cancel');
  assert.deepEqual(await pausedSites(), []);

  await popup.click('#btnPause');
  await askOf(popup);
  await answer(popup, 'Pause on right.test');
  await waitForToast(popup, 'Protection paused on right.test');
  assert.deepEqual(await pausedSites(), ['right.test']);
  await waitForStatus(popup, ['Active here']);
});

// ── G5 ───────────────────────────────────────────────────────────────────

// The popup's controls as Chrome's accessibility tree has them: "role: name" for each
// button, switch and link that shows, in the order the tree lists them.
async function controlsOf(popup) {
  const cdp = await popup.context().newCDPSession(popup);
  try {
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    const roles = new Set(['button', 'PopUpButton', 'checkbox', 'switch', 'link', 'menuitem']);
    return nodes.filter((node) => !node.ignored && roles.has(node.role?.value))
      .map((node) => `${node.role.value}: ${node.name?.value ?? ''}`);
  } finally {
    await cdp.detach();
  }
}

// The controls Tab reaches from the top of a popup nothing in has had focus, in order:
// each one's name (its aria-label, its label's text, or its own) and its box on screen
// with the popup scrolled to the top (a switch's box is its drawn toggle's).
async function tabStops(popup) {
  await popup.evaluate(() => { window.__stops = []; });
  for (let i = 0; i < 40; i++) {
    await popup.keyboard.press('Tab');
    const done = await popup.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body || window.__stops.includes(el)) return true;
      window.__stops.push(el);
      return false;
    });
    if (done) break;
  }
  return popup.evaluate(() => {
    document.getElementById('widgetBody').scrollTop = 0;
    document.scrollingElement.scrollTop = 0;
    return window.__stops.map((el) => {
      const drawn = el.matches('input[type="checkbox"]') ? el.closest('.cookie-toggle') : el;
      const { top, bottom, left, right } = drawn.getBoundingClientRect();
      const labelledBy = el.getAttribute('aria-labelledby');
      const name = el.getAttribute('aria-label') || (labelledBy && document.getElementById(labelledBy).textContent) || el.textContent.trim();
      return { name, box: { top, bottom, left, right } };
    });
  });
}

test('popup-states (G5): every switch and button has a name, focus follows the order on screen (with "Something broken?" after Snooze, on its line at x = 330), each ⓘ opens on focus and on click, at 400×300 nothing scrolls sideways, and the report sheet keeps focus in it', { timeout: 90000 }, async (t) => {
  const site = 'a-rather-long-site-name.test';
  t.after(() => resume(site));
  const { page } = await openPage(t, site, '/plain.html', { settled: false });
  // Turn back on and More on the row; "Something broken?" beside Snooze, on the jar's last line.
  await autoPause(site, 'auto-redirect-loop');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Paused here: site kept redirecting']);
  const names = [
    'Open full page', `Pause protection on ${site}`, 'Turn back on', 'More about this site',
    'Auto-reject banners', 'About Auto-reject banners', 'Block trackers & ads', 'About Block trackers & ads',
    'Keep site preferences', 'About Keep site preferences', 'Snooze…', 'Something broken?',
  ];

  // Focus order: Tab reaches each control once, as they show on screen: down the popup, and
  // left to right along a line, "Something broken?" last, right of Snooze on its line.
  const stops = await tabStops(popup);
  assert.deepEqual(stops.map((stop) => stop.name), names);
  for (let i = 1; i < stops.length; i++) {
    const [a, b] = [stops[i - 1].box, stops[i].box];
    const sameLine = b.top < a.bottom && a.top < b.bottom;
    const after = sameLine ? b.left >= a.left : b.top >= a.bottom - 1 || b.left >= a.right;
    assert.ok(after, `${stops[i].name} (${JSON.stringify(b)}) shows after ${stops[i - 1].name} (${JSON.stringify(a)})`);
  }

  // "Something broken?" follows Snooze in focus order, and shows on its line, their middles
  // level, ending at x = 330.
  const brokenAt = stops.findIndex((stop) => stop.name === 'Something broken?');
  assert.equal(stops[brokenAt - 1].name, 'Snooze…');
  const middle = ({ top, bottom }) => (top + bottom) / 2;
  const [brokenBox, snoozeBox] = [stops[brokenAt].box, stops[brokenAt - 1].box];
  assert.ok(Math.abs(middle(brokenBox) - middle(snoozeBox)) <= 1, `"Something broken?" has its middle at ${middle(brokenBox)}, Snooze at ${middle(snoozeBox)}`);
  assert.ok(Math.abs(brokenBox.right - 330) <= 1, `"Something broken?" ends at ${brokenBox.right}`);

  // Names: every control has one, the switches their row's label. (The tree lists its
  // nodes in an order of its own, so the names are compared sorted.)
  const controls = await controlsOf(popup);
  assert.deepEqual(controls.filter((control) => /: $/.test(control)), [], 'no control without a name');
  assert.deepEqual(controls.map((control) => control.replace(/^[^:]+: /, '')).sort(), [...names].sort());
  assert.ok(controls.includes('checkbox: Block trackers & ads'), JSON.stringify(controls));

  // Each ⓘ opens on focus and on click (Enter, with focus on it already), and Escape closes it.
  const info = {
    'info-banners': /^On all sites: Cookie Jar rejects the cookie banners/,
    'info-trackers': /^On all sites: Cookie Jar deletes tracking/,
    'info-functional': /^On all sites: functional cookies/,
  };
  const popoverText = () => popup.evaluate(() => (document.getElementById('infoPopover').classList.contains('visible')
    ? document.getElementById('infoBody').textContent : null));
  for (const [id, text] of Object.entries(info)) {
    await popup.focus(`#${id}`);
    await popup.waitForFunction((source) => document.getElementById('infoPopover').classList.contains('visible')
      && new RegExp(source).test(document.getElementById('infoBody').textContent), text.source);
    await popup.keyboard.press('Escape');
    await popup.waitForFunction(() => !document.getElementById('infoPopover').classList.contains('visible'));
    assert.equal(await focusedId(popup), id, `${id} keeps focus`);
    await popup.keyboard.press('Enter');
    await popup.waitForFunction(() => document.getElementById('infoPopover').classList.contains('visible'));
    assert.match(await popoverText(), text, `${id}: a click opens it`);
  }
  await popup.focus('#btnFullPage');
  await popup.waitForFunction(() => !document.getElementById('infoPopover').classList.contains('visible'));

  // 200% zoom: Chrome's 800×600 popup is 400×300 CSS px. Nothing reaches past its width, and
  // the last control is reached by scrolling down.
  await popup.setViewportSize({ width: 400, height: 300 });
  const wide = await popup.evaluate(() => {
    const view = document.scrollingElement;
    const body = document.getElementById('widgetBody');
    const width = view.clientWidth;
    const past = [...document.querySelectorAll('.widget *')]
      .filter((el) => el.getClientRects().length && el.getBoundingClientRect().right > width + 0.5)
      .map((el) => el.id || el.className || el.tagName);
    return { page: view.scrollWidth - view.clientWidth, body: body.scrollWidth - body.clientWidth, past };
  });
  assert.deepEqual(wide, { page: 0, body: 0, past: [] });
  await popup.locator('#btnSnooze').scrollIntoViewIfNeeded();
  assert.equal(await popup.evaluate(() => {
    const box = document.getElementById('btnSnooze').getBoundingClientRect();
    return document.getElementById('btnSnooze').contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2));
  }), true, 'the snooze row is reached');

  // The report sheet, at the same size and over this state (G1): nothing in it reaches past
  // the popup's width, the preview's lines included, and each of its controls has a name.
  await openReport(popup);
  const sheet = await popup.evaluate(() => {
    const view = document.scrollingElement;
    const preview = document.getElementById('reportPreview');
    const past = [...document.querySelectorAll('#reportSheet *')]
      .filter((el) => el.getClientRects().length && el.getBoundingClientRect().right > view.clientWidth + 0.5)
      .map((el) => el.id || el.className || el.tagName);
    return { page: view.scrollWidth - view.clientWidth, preview: preview.scrollWidth - preview.clientWidth, past };
  });
  assert.deepEqual(sheet, { page: 0, preview: 0, past: [] });
  const sheetControls = await controlsOf(popup);
  assert.deepEqual(sheetControls.filter((control) => /: $/.test(control)), [], 'no control without a name');
  for (const control of [`checkbox: Include the site (${site})`, 'checkbox: Include cookie names', 'button: Back',
    'button: Open on GitHub', 'button: Send privately', 'button: Copy']) {
    assert.ok(sheetControls.includes(control), `${control} in ${JSON.stringify(sheetControls)}`);
  }

  // Focus stays in the sheet: what it covers is inert, out of reach of Tab and of a screen
  // reader. Tab past Copy, and Shift+Tab past Back, go round the sheet's own controls, by way
  // of the browser's own (the page's body), never to a control behind it.
  for (const hidden of ['button: Open full page', 'button: Something broken?', 'button: Done']) {
    assert.equal(sheetControls.includes(hidden), false, `${hidden} is behind the sheet: ${JSON.stringify(sheetControls)}`);
  }
  const focusIn = () => popup.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return 'body';
    return `${document.getElementById('reportSheet').contains(el) ? 'sheet' : 'behind'}:${el.id || el.className || el.tagName}`;
  });
  for (const [from, key] of [['btnReportCopy', 'Tab'], ['btnReportBack', 'Shift+Tab']]) {
    await popup.focus(`#${from}`);
    const stops = [];
    for (let i = 0; i < 12; i++) {
      await popup.keyboard.press(key);
      stops.push(await focusIn());
    }
    assert.deepEqual(stops.filter((stop) => stop.startsWith('behind:')), [], `${key} from ${from}: ${stops.join(', ')}`);
    assert.ok(stops.includes(`sheet:${from}`), `${key} goes round to ${from} again: ${stops.join(', ')}`);
  }
  // Back: focus goes back to Report this site, nothing stays inert, and the sheet behind works
  // again: Tab reaches its Done, which closes it.
  await popup.click('#btnReportBack');
  assert.equal(await focusedId(popup), 'btnSheetReport');
  assert.equal(await popup.evaluate(() => document.querySelectorAll('[inert]').length), 0);
  await popup.keyboard.press('Tab');
  assert.equal(await focusedId(popup), 'btnSheetDone');
  await popup.keyboard.press('Enter');
  await popup.locator('#brokenSheet').waitFor({ state: 'hidden' });
  assert.equal(await focusedId(popup), 'btnBroken');
});

// ── G4 ───────────────────────────────────────────────────────────────────

test("pause-frame-spread: a paused tab holds the cookies of the sites its frames show, and the popup names them; once the frames go, those sites' trackers go again", { timeout: 90000 }, async (t) => {
  t.after(() => resume('spread.test'));
  const { page, tabId } = await openPage(t, 'spread.test', '/spread.html', { settled: false });
  const frameHosts = async () => (await ctx.sw.evaluate((id) => chrome.webNavigation.getAllFrames({ tabId: id }), tabId))
    .map((frame) => new URL(frame.url).hostname).filter((host) => host !== 'spread.test').sort();
  await until('both frames show', async () => JSON.stringify(await frameHosts()) === '["ads.test","tracker.test"]');

  // Paused by the ‖ button: the popup names the framed sites the pause holds too.
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  await popup.click('#btnPause');
  await waitForStatus(popup, ['Paused on spread.test']);
  const notes = await popup.locator('#statusNotes .status-note').allTextContents();
  assert.equal(notes.length, 1, JSON.stringify(notes));
  assert.deepEqual(notes[0].replace(/^Also holding: /, '').split(', ').sort(), ['ads.test', 'tracker.test'], notes[0]);

  // The frames' sites set a tracking and an advertising cookie, as their tags would (an
  // http frame cannot set one of its own: SameSite=Lax by default). Both are kept past
  // the 5 s grace.
  const setFrameCookies = () => ctx.sw.evaluate(async () => {
    const expirationDate = Math.floor(Date.now() / 1000) + 365 * 86400;
    await chrome.cookies.set({ url: 'http://tracker.test/', name: '_fbp', value: 'fb.1.spread', expirationDate });
    await chrome.cookies.set({ url: 'http://ads.test/', name: 'IDE', value: 'ide.spread', expirationDate });
  });
  const frameCookies = () => ctx.sw.evaluate(async () => {
    const lists = await Promise.all(['tracker.test', 'ads.test'].map((domain) => chrome.cookies.getAll({ domain })));
    return lists.flat().map((cookie) => `${cookie.domain}:${cookie.name}`).sort();
  });
  await setFrameCookies();
  await sleep(7 * SEC);
  assert.deepEqual(await frameCookies(), ['ads.test:IDE', 'tracker.test:_fbp'], 'kept while the frames show');

  // The frames go: the popup names no other site, and the trackers' next cookies are
  // deleted within 10 s.
  await page.click('#remove');
  await until('the frames are gone', async () => (await frameHosts()).length === 0);
  const again = await openPopup(t, page);
  await waitForStatus(again, ['Paused on spread.test']);
  assert.deepEqual(await again.locator('#statusNotes .status-note').allTextContents(), []);
  await setFrameCookies();
  await until("the frame sites' cookies are deleted", async () => (await frameCookies()).length === 0, 10 * SEC);
});

// ── The sheets and questions in the hand-drawn look (spec 5.6) ─────────────

// Each visible match of selector: its label, its corners, fill, text colour and shadow, and
// its ::after outline and filter (the hand-drawn border).
const looks = (popup, selector) => popup.evaluate((sel) => [...document.querySelectorAll(sel)]
  .filter((el) => el.getClientRects().length).map((el) => {
    const s = getComputedStyle(el);
    const a = getComputedStyle(el, '::after');
    return { label: el.textContent, radius: s.borderTopLeftRadius, bg: s.backgroundColor, color: s.color, shadow: s.boxShadow,
      outline: `${a.borderTopWidth} ${a.borderTopStyle} ${a.borderTopColor}`, filter: a.filter };
  }), selector);
const PILL = { radius: '999px', shadow: 'none', outline: '1px solid rgb(102, 87, 71)', filter: 'url("#hd")' };
const MAIN = { ...PILL, bg: 'rgb(139, 90, 43)', color: 'rgb(255, 255, 255)' };
const OTHER = { ...PILL, bg: 'rgb(237, 224, 200)', color: 'rgb(74, 48, 24)' };
const styleOf = (popup, selector, pseudo = null) => popup.evaluate(([sel, ps]) => {
  const s = getComputedStyle(document.querySelector(sel), ps);
  return { radius: s.borderTopLeftRadius, borderTopStyle: s.borderTopStyle, outline: `${s.borderTopWidth} ${s.borderTopStyle} ${s.borderTopColor}`,
    filter: s.filter, fontFamily: s.fontFamily, color: s.color, opacity: s.opacity, bg: s.backgroundColor };
}, [selector, pseudo]);

test("popup-look (5.6): the sheets' and questions' buttons are the popup's pills, the main one brown and the others cream, with the hand-drawn outline; the sheets are cards titled in the notices' font", { timeout: 120000 }, async (t) => {
  t.after(() => Promise.all([resume('look.test'), setNotices({ firstOpen: 'shown', welcome: 'shown' })]));
  const { page } = await openPage(t, 'look.test', '/cwarn.html');
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);

  // Something broken?
  await popup.click('#btnBroken');
  assert.deepEqual(await looks(popup, '#brokenSheet .settings-footer .btn'), [
    { label: 'Pause on this site', ...MAIN }, { label: 'Cancel', ...OTHER }]);
  const sheet = await styleOf(popup, '#brokenSheet');
  assert.equal(sheet.radius, '16px');
  const sheetEdge = await styleOf(popup, '#brokenSheet', '::after');
  // The browser snaps a 1.5px border to 1px at a device pixel ratio of 1, so the declared width
  // is read from the stylesheet.
  assert.equal(sheetEdge.outline, '1px solid rgb(102, 87, 71)');
  assert.equal(await popup.evaluate(() => [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules])
    .find((rule) => rule.selectorText === '.settings-overlay::after').style.borderTopWidth), '1.5px');
  assert.equal(sheetEdge.filter, 'url("#hd")');
  assert.equal((await styleOf(popup, '#brokenSheet .settings-footer')).borderTopStyle, 'none');
  const title = await styleOf(popup, '#brokenTitle');
  assert.match(title.fontFamily, /Fredoka One/);
  assert.equal(title.color, 'rgb(122, 99, 80)');

  // After Pause on this site.
  await popup.click('#btnSheetPause');
  await popup.waitForFunction(() => document.querySelector('#btnSheetReload:not(.hidden)'));
  await popup.mouse.move(0, 0); // the pointer is off every button, so none shows its hover colour
  assert.deepEqual(await looks(popup, '#brokenSheet .settings-footer .btn'), [
    { label: 'Reload page', ...MAIN }, { label: 'Report this site', ...OTHER }, { label: 'Done', ...OTHER }]);
  // Each label sits on one line, and the three buttons share one line and one top.
  const lines = await popup.evaluate(() => [...document.querySelectorAll('#brokenSheet .settings-footer .btn')]
    .filter((el) => el.getClientRects().length).map((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return { lines: range.getClientRects().length, top: el.getBoundingClientRect().top, height: el.getBoundingClientRect().height };
    }));
  assert.deepEqual(lines.map((l) => l.lines), [1, 1, 1]);
  assert.ok(Math.max(...lines.map((l) => l.top)) - Math.min(...lines.map((l) => l.top)) <= 1, JSON.stringify(lines));
  assert.ok(Math.max(...lines.map((l) => l.height)) - Math.min(...lines.map((l) => l.height)) <= 1, JSON.stringify(lines));

  // Hover: the pills darken, and do not fade.
  await popup.hover('#btnSheetReload');
  assert.deepEqual([(await styleOf(popup, '#btnSheetReload')).bg, (await styleOf(popup, '#btnSheetReload')).opacity], ['rgb(123, 75, 31)', '1']);
  await popup.hover('#btnSheetReport');
  assert.deepEqual([(await styleOf(popup, '#btnSheetReport')).bg, (await styleOf(popup, '#btnSheetReport')).opacity], ['rgb(228, 211, 180)', '1']);

  // Report this site.
  await popup.click('#btnSheetReport');
  await popup.locator('#reportSheet[open]').waitFor();
  assert.deepEqual(await looks(popup, '#reportSheet .settings-footer .btn'), [
    { label: 'Open on GitHub', ...MAIN }, { label: 'Send privately', ...OTHER }, { label: 'Copy', ...OTHER }]);
  assert.match((await styleOf(popup, '#reportTitle')).fontFamily, /Fredoka One/);
  assert.equal((await styleOf(popup, '#reportTitle')).color, 'rgb(122, 99, 80)');
  assert.equal((await styleOf(popup, '#reportSheet')).radius, '16px');
  await popup.click('#btnReportBack');
  await popup.click('#btnSheetDone');
  await resume('look.test');
  await waitForStatus(popup, ['Active here']);

  // The G7 question.
  await popup.locator('#rows .cookie-toggle:has(#tog-banners)').click();
  await popup.locator('#askSheet[open]').waitFor();
  assert.deepEqual(await looks(popup, '#askButtons .btn'), [
    { label: 'Pause on look.test', ...MAIN }, { label: 'Off on all sites', ...OTHER }]);
  await popup.keyboard.press('Escape');
  await popup.locator('#askSheet[open]').waitFor({ state: 'hidden' });

  // The welcome notice's Got it.
  await setNotices({});
  const first = await openPopup(t, page, { ready: '#firstOpen:not(.hidden)' });
  assert.deepEqual(await looks(first, '#btnGotIt'), [{ label: 'Got it', ...MAIN }]);
});

// ── The incognito This site sheet (spec 5.4; stories H3, H8) ─────────────

// From now on the worker's GET_SITE_STATUS says the tab is an incognito one on site, with the
// reasons, the policy's actions for them, and the notes. The popup of a window of this browser
// cannot be an incognito one. Restored by the caller (t.after).
async function stubIncognitoStatus(t, site) {
  await ctx.sw.evaluate((host) => {
    self.__realHandle = self.__realHandle || CJMessages.handle;
    const real = self.__realHandle;
    const reasons = ['paused-by-you', 'auto-redirect-loop', 'banners-off-by-you', 'cookies-off-by-you'].map((reason) => ({ reason }));
    const actions = reasons.flatMap((r) => (CookieJarPolicy.ACTIONS[r.reason] || []).map((action) => ({ reason: r.reason, action })));
    const notes = [
      { kind: 'answered', at: Date.UTC(2026, 11, 12, 12), platform: 'x', action: 'choose-again' },
      { kind: 'also-holding', sites: ['a.test', 'b.test', 'c.test'] },
    ];
    self.__sheetStatus = { site: host, incognito: true, mode: 'stand-down', reasons, actions, notes, paused: true, split: null };
    CJMessages.handle = async (msg, sender) => (msg && msg.type === 'GET_SITE_STATUS'
      ? { ...await real(msg, sender), ...self.__sheetStatus }
      : real(msg, sender));
  }, site);
  t.after(() => ctx.sw.evaluate(() => {
    if (self.__realHandle) CJMessages.handle = self.__realHandle;
    delete self.__realHandle;
    delete self.__sheetStatus;
  }));
}

// What the sheet shows: its title, and its three lists as [{text, buttons}].
const sheetOf = (popup) => popup.evaluate(() => {
  const lines = (selector) => [...document.querySelectorAll(`#siteSheetView ${selector} > li`)].map((li) => ({
    text: li.querySelector('.site-text').textContent, buttons: [...li.querySelectorAll('button')].map((b) => b.textContent),
  }));
  return {
    title: document.getElementById('siteSheetTitle').textContent,
    reasons: lines('ul.site-lines:not(.site-settings):not(.site-notes)'),
    settings: lines('ul.site-settings'),
    notes: lines('ul.site-notes'),
  };
});

test('popup-site-sheet (H3, H8): on an incognito tab More opens This site as a sheet in the popup, with every reason, button and note; Escape closes it and focus goes back to More; no tab opens', { timeout: 90000 }, async (t) => {
  const { page } = await openPage(t, 'sheet.test', '/plain.html', { settled: false });
  await stubIncognitoStatus(t, 'zara.com');
  const popup = await openPopup(t, page);
  await popup.locator('#btnMore').waitFor();
  const tabCount = () => ctx.sw.evaluate(async () => (await chrome.tabs.query({})).length);
  const before = await tabCount();

  await popup.click('#btnMore');
  await popup.locator('#siteSheet[open]').waitFor();
  const answered = await popup.evaluate(() => CookieJarStatus.noteText({ kind: 'answered', at: Date.UTC(2026, 11, 12, 12), platform: 'x', action: 'choose-again' }));
  assert.deepEqual(await sheetOf(popup), {
    title: 'This site: zara.com',
    reasons: [
      { text: 'Paused on zara.com (this incognito session)', buttons: ['Resume'] },
      { text: 'This site broke while Cookie Jar was on: site kept redirecting (this incognito session)',
        buttons: ['Turn back on', "Clear this site's cookies and reload (signs you out)"] },
    ],
    settings: [
      { text: 'Banners left to you on all sites', buttons: ['Turn on'] },
      { text: 'Trackers are not deleted on any site (your settings)', buttons: ['Turn on'] },
    ],
    notes: [
      { text: answered, buttons: ['Choose again on this site'] },
      { text: 'Also holding: a.test, b.test, c.test', buttons: [] },
    ],
  });
  assert.equal(await popup.evaluate(() => document.activeElement.id), 'siteSheetTitle');
  await sleep(500);
  assert.equal(await tabCount(), before, 'no tab opened');

  // The sheet's look: the Close button is a cream pill, the lines' buttons the status pills.
  await popup.mouse.move(0, 0); // the pointer is off every button, so none shows its hover colour
  assert.deepEqual(await looks(popup, '#siteSheet .settings-footer .btn'), [{ label: 'Close', ...OTHER }]);
  for (const button of await looks(popup, '#siteSheetView button')) assert.deepEqual({ ...button, label: '' }, { label: '', ...OTHER });
  assert.equal((await styleOf(popup, '#siteSheet')).radius, '16px');
  // The body does not scroll for the sheet.
  assert.equal(await popup.evaluate(() => document.scrollingElement.scrollHeight <= document.scrollingElement.clientHeight), true);

  await popup.keyboard.press('Escape');
  await popup.locator('#siteSheet[open]').waitFor({ state: 'hidden' });
  assert.equal(await popup.evaluate(() => document.activeElement.getAttribute('aria-label')), 'More about this site');
  assert.equal(await tabCount(), before, 'still no tab');

  // Close does the same, and the sheet opens again.
  await popup.click('#btnMore');
  await popup.locator('#siteSheet[open]').waitFor();
  assert.equal((await sheetOf(popup)).reasons.length, 2, 'drawn again');
  await popup.click('#btnSiteSheetClose');
  await popup.locator('#siteSheet[open]').waitFor({ state: 'hidden' });
  assert.equal(await popup.evaluate(() => document.activeElement.getAttribute('aria-label')), 'More about this site');

  // The question sheet has the same card look (Task 1's): 16px, opaque, hand-drawn outline.
  await popup.evaluate(() => { CookieJarAsk.ask('A question?', [{ label: 'OK', value: 1 }]); });
  await popup.locator('#askSheet[open]').waitFor();
  const [card] = await looks(popup, '#askSheet');
  assert.equal(card.radius, '16px');
  assert.equal(card.bg, 'rgb(250, 240, 220)');
  const edge = await styleOf(popup, '#askSheet', '::after');
  assert.deepEqual([edge.outline, edge.filter], ['1px solid rgb(102, 87, 71)', 'url("#hd")']);
  await popup.keyboard.press('Escape');
  await popup.locator('#askSheet[open]').waitFor({ state: 'hidden' });
});

test('popup-site-sheet: with a 63-character site the sheet wraps, and nothing in it reaches past the popup\'s width', { timeout: 90000 }, async (t) => {
  const site = `${'s'.repeat(63 - '.test'.length)}.test`;
  const { page } = await openPage(t, 'sheet.test', '/plain.html', { settled: false });
  await stubIncognitoStatus(t, site);
  const popup = await openPopup(t, page);
  await popup.locator('#btnMore').waitFor();
  await popup.click('#btnMore');
  await popup.locator('#siteSheet[open]').waitFor();
  assert.equal((await sheetOf(popup)).title, `This site: ${site}`);
  const fit = await popup.evaluate(() => {
    const width = document.scrollingElement.clientWidth;
    return {
      past: [...document.querySelectorAll('#siteSheet *')]
        .filter((el) => el.getClientRects().length && el.getBoundingClientRect().right > width + 0.5)
        .map((el) => el.id || el.className || el.tagName),
      title: document.getElementById('siteSheetTitle').getBoundingClientRect().height,
      sideways: document.getElementById('siteSheet').scrollWidth - document.getElementById('siteSheet').clientWidth,
      bodyScroll: document.scrollingElement.scrollHeight - document.scrollingElement.clientHeight,
    };
  });
  assert.deepEqual(fit.past, []);
  assert.ok(fit.title > 30, `the title wraps (${fit.title}px)`);
  assert.equal(fit.sideways, 0);
  assert.ok(fit.bodyScroll <= 0, 'the popup\'s body does not scroll');
});

test('popup-site-sheet: a button in the sheet says what happened in the sheet, not in a toast; the sheet stays open with focus in it', { timeout: 90000 }, async (t) => {
  const { page } = await openPage(t, 'sheet.test', '/plain.html', { settled: false });
  await stubIncognitoStatus(t, 'zara.com');
  const popup = await openPopup(t, page);
  await popup.locator('#btnMore').waitFor();
  await popup.click('#btnMore');
  await popup.locator('#siteSheet[open]').waitFor();
  await popup.locator('#siteSheetView li[data-reason="paused-by-you"] button', { hasText: 'Resume' }).click();
  await popup.waitForFunction(() => document.getElementById('siteSheetResult').textContent !== '');
  const result = await popup.evaluate(() => ({
    text: document.getElementById('siteSheetResult').textContent,
    toast: document.getElementById('toast').textContent,
    open: document.getElementById('siteSheet').open,
    inSheet: document.getElementById('siteSheet').contains(document.activeElement),
  }));
  assert.equal(result.text, 'Done.');
  assert.deepEqual([result.toast, result.open, result.inSheet], ['', true, true]);
  t.after(() => ctx.sw.evaluate(() => chrome.storage.session.remove(['incognitoPauses', 'incognitoResumes'])));
});

test('popup-site-sheet: a result stays while the sheet draws what its action left, and goes once the sheet draws anything else', { timeout: 90000 }, async (t) => {
  const { page } = await openPage(t, 'sheet.test', '/plain.html', { settled: false });
  await stubIncognitoStatus(t, 'zara.com');
  t.after(() => ctx.sw.evaluate(() => chrome.storage.session.remove(['incognitoPauses', 'incognitoResumes'])));
  const popup = await openPopup(t, page);
  await popup.locator('#btnMore').waitFor();
  await popup.click('#btnMore');
  await popup.locator('#siteSheet[open]').waitFor();
  const resultOf = () => popup.evaluate(() => document.getElementById('siteSheetResult').textContent);

  await popup.locator('#siteSheetView li[data-reason="paused-by-you"] button', { hasText: 'Resume' }).click();
  await popup.waitForFunction(() => document.getElementById('siteSheetResult').textContent === 'Done.');
  // Drawn again with what the action left (the stub's status), the result stays.
  await popup.evaluate(() => render());
  assert.equal(await resultOf(), 'Done.');

  // The status changes, and the sheet draws it: the result goes.
  await ctx.sw.evaluate(() => {
    const s = self.__sheetStatus;
    self.__sheetStatus = { ...s, reasons: s.reasons.filter((r) => r.reason !== 'auto-redirect-loop'), actions: s.actions.filter((a) => a.reason !== 'auto-redirect-loop') };
  });
  await popup.evaluate(() => render());
  assert.deepEqual((await sheetOf(popup)).reasons.map((r) => r.text), ['Paused on zara.com (this incognito session)']);
  assert.equal(await resultOf(), '', 'the result went with the change');
});

test('popup-site-sheet: a failed save is told in the sheet at once, in view with Close, while only the sheet\'s own part scrolls', { timeout: 90000 }, async (t) => {
  const { page } = await openPage(t, 'sheet.test', '/plain.html', { settled: false });
  await stubIncognitoStatus(t, 'zara.com');
  const popup = await openPopup(t, page);
  await popup.locator('#btnMore').waitFor();
  await popup.click('#btnMore');
  await popup.locator('#siteSheet[open]').waitFor();
  const scroll = () => popup.evaluate(() => ({
    body: document.scrollingElement.scrollTop, bodyOver: document.scrollingElement.scrollHeight - document.scrollingElement.clientHeight,
    inner: document.querySelector('#siteSheet .settings-inner').scrollHeight - document.querySelector('#siteSheet .settings-inner').clientHeight,
  }));
  const before = await scroll();
  assert.ok(before.inner > 0, `the sheet's own part scrolls (${before.inner}px over)`);
  await failWrites(popup);
  await popup.locator('#siteSheetView ul.site-settings button').first().click();
  await popup.waitForFunction(() => document.getElementById('siteSheetResult').textContent !== '');
  const after = await popup.evaluate(() => {
    const box = (id) => document.getElementById(id).getBoundingClientRect();
    return { text: document.getElementById('siteSheetResult').textContent, height: document.scrollingElement.clientHeight,
      result: { top: box('siteSheetResult').top, bottom: box('siteSheetResult').bottom },
      close: { top: box('btnSiteSheetClose').top, bottom: box('btnSiteSheetClose').bottom },
      inner: document.querySelector('#siteSheet .settings-inner').contains(document.getElementById('siteSheetResult')) };
  });
  assert.equal(after.text, 'The change was not saved. Try again.');
  for (const box of [after.result, after.close]) assert.ok(box.top >= 0 && box.bottom <= after.height, JSON.stringify(after));
  assert.equal(after.inner, false, 'the result is outside the scrolling part');
  const end = await scroll();
  assert.deepEqual([end.body, end.bodyOver], [before.body, before.bodyOver], 'the popup\'s body does not scroll');
  assert.ok(end.inner > 0);
});
