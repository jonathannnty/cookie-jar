// The full page (stories G8, H8, H11). Its Back returns to the tab it was opened from
// (?from=<tabId>) and never navigates. Its settings are the popup's three rows. Per-site
// rules are keyed by site, and stored strings show as text. It exports the settings file,
// pauses included, from the settings in force, and imports through the normalisers typed
// input goes through, writing nothing before Import (import.spec.js has the preview): a
// malformed file writes nothing; an import stores its settings in one write, or none (the
// page says it was not saved), and only then its pauses; and one whose pauses the worker
// refuses or does not answer never shows success. A typed pattern is written at Add
// pattern, after its preview. The full page lists the paused sites with their reason,
// source and expiry, and Resume ends each (F4); "Forget Cookie Jar's history" asks first
// and keeps only the person's own choices (H10). Opened from a tab, Home's first card is
// This site (spec 5.4): every reason there with all its buttons, Your settings and every
// note, following the tab; of an incognito tab it shows and asks nothing (H3, H8). Pages
// open as tabs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.js';
import { prepareExtension, launch, tabIdOf, waitForState } from './harness.js';

const ROW_IDS = ['fp-tog-banners', 'fp-tog-trackers', 'fp-tog-functional'];
const ROW_LABELS = ['Auto-reject banners', 'Block trackers & ads', 'Keep site preferences'];

let server;
let ctx;

before(async () => {
  server = await startServer();
  ctx = await launch({ extensionDir: await prepareExtension() });
  // The popup's first-open view and the full page's welcome have been answered.
  await ctx.sw.evaluate(() => chrome.storage.local.set({ notices: { firstOpen: 'shown', welcome: 'shown' } }));
});

after(async () => {
  try {
    await ctx?.close();
  } finally {
    await server?.close();
  }
});

// chrome.storage.sync, read and written in the worker.
const readSync = (key) => ctx.sw.evaluate(async (k) => (await chrome.storage.sync.get(k))[k], key);
const readAllSync = () => ctx.sw.evaluate(() => chrome.storage.sync.get(null));
const writeSync = (items) => ctx.sw.evaluate((i) => chrome.storage.sync.set(i), items);
const removeSync = (keys) => ctx.sw.evaluate((k) => chrome.storage.sync.remove(k), keys);
const defaultPrefs = () => ctx.sw.evaluate(() => CookiePrefs.DEFAULT_PREFS);
const resetPrefs = () => ctx.sw.evaluate(() => chrome.storage.sync.set({ preferences: CookiePrefs.DEFAULT_PREFS }));

// The sites paused outside incognito, as the worker lists them; a resume of each. The synced
// list loses them in one write first, so that a resume of many sites (forty, say) stays
// within sync's writes a minute: each RESUME_SITE then finds its site gone from it and writes
// it no more, and ends the rest of its pauses.
const pausedSites = () => ctx.sw.evaluate(async () => (await CJMessages.handle({ type: 'GET_PAUSES', incognito: false }, { url: chrome.runtime.getURL('popup/popup.html') })).sites);
const resume = (sites) => ctx.sw.evaluate(async (list) => {
  const { pausedSites: synced } = await chrome.storage.sync.get('pausedSites');
  if (Array.isArray(synced) && synced.some((site) => list.includes(site))) {
    await chrome.storage.sync.set({ pausedSites: synced.filter((site) => !list.includes(site)) });
  }
  return Promise.all(list.map((site) => CJMessages.handle({ type: 'RESUME_SITE', site, incognito: false }, { url: chrome.runtime.getURL('popup/popup.html') })));
}, sites);
// The person pauses the sites, as an import does.
const pause = (sites) => ctx.sw.evaluate((list) => CJMessages.handle({ type: 'IMPORT_PAUSES', sites: list, mode: 'merge' }, { url: chrome.runtime.getURL('popup/popup.html') }), sites);
// A message from the popup, handled in the worker.
const asPopup = (msg) => ctx.sw.evaluate((m) => CJMessages.handle(m, { url: chrome.runtime.getURL('popup/popup.html') }), msg);

// From now on the worker answers IMPORT_PAUSES as told: 'refuse' replies {ok: false,
// error}, as a refused import does; 'fail' rejects, so the page gets undefined, as from
// a handler that fails. answerImportsAsUsual() undoes it.
const answerImports = (answer) => ctx.sw.evaluate((how) => {
  self.__realHandle = self.__realHandle || CJMessages.handle;
  const real = self.__realHandle;
  CJMessages.handle = (msg, sender) => {
    if (!msg || msg.type !== 'IMPORT_PAUSES') return real(msg, sender);
    return how === 'refuse' ? Promise.resolve({ ok: false, error: 'test: refused' }) : Promise.reject(new Error('test: no answer'));
  };
}, answer);
const answerImportsAsUsual = () => ctx.sw.evaluate(() => {
  if (self.__realHandle) CJMessages.handle = self.__realHandle;
  delete self.__realHandle;
});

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

// Every tab's id and URL, and the one tab with this id ({id, url, active}), or null once it is gone.
const allTabs = () => ctx.sw.evaluate(async () => (await chrome.tabs.query({})).map(({ id, url }) => ({ id, url })).sort((a, b) => a.id - b.id));
const tabOf = (id) => ctx.sw.evaluate(
  (tabId) => chrome.tabs.get(tabId).then(({ id: i, url, active, windowId }) => ({ id: i, url, active, windowId }), () => null),
  id,
);

// Resolves once check() resolves true; an error naming what if it has not after timeout ms.
async function until(what, check, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (!await check()) {
    if (Date.now() >= deadline) throw new Error(`Timed out after ${timeout} ms waiting until ${what}`);
    await sleep(200);
  }
}

// An extension page (path from the extension's root) in a new tab, once it has loaded.
async function openExtensionPage(t, path) {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(10000);
  await page.goto(`chrome-extension://${ctx.extensionId}/${path}`);
  return page;
}

// The full page as the popup opens it from a tab (?from=<tabId>): a new active tab in
// that tab's window. query: the rest of the URL's query (&panel=site, as More opens it).
async function openFullPageFrom(t, fromTabId, query = '') {
  const url = `chrome-extension://${ctx.extensionId}/fullpage/fullpage.html?from=${fromTabId}${query}`;
  const opened = ctx.context.waitForEvent('page', { predicate: (p) => p.url() === url });
  const { windowId } = await tabOf(fromTabId);
  await ctx.sw.evaluate(({ u, w }) => chrome.tabs.create({ url: u, windowId: w, active: true }), { u: url, w: windowId });
  const page = await opened;
  t.after(() => page.close());
  page.setDefaultTimeout(10000);
  await page.waitForLoadState();
  return page;
}

// path on host in a new tab, once content.js has reported its top document.
async function openWebPage(t, host, path = '/plain.html') {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url(host, path));
  const tabId = await tabIdOf(ctx.sw, page);
  await waitForState(ctx.sw, tabId, (tab) => tab.docs[tab.topDocumentId]?.contentReady === true);
  return { page, tabId };
}

// Clicks Back on the full page; resolves once the full page has closed, with the URLs
// its main frame navigated to meanwhile.
async function clickBack(fullPage) {
  const navigations = [];
  fullPage.on('framenavigated', (frame) => {
    if (frame === fullPage.mainFrame()) navigations.push(frame.url());
  });
  const closed = fullPage.waitForEvent('close');
  await fullPage.click('#btnBack');
  await closed;
  return navigations;
}

// The full page's Sites, once it has drawn the stored sites (the All tab's count) with the
// stored per-site rules: the count can be drawn before those are read, so it waits too until
// the rules the page holds (FullPageRules) are the ones stored. Each read of them draws the
// list again while Sites shows, so the list drawn then holds them.
async function openSites(t) {
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#sites');
  await page.waitForFunction(() => /^\d+$/.test(document.querySelector('#sitesTabs [data-tab="all"] .n')?.textContent ?? ''));
  await until('the stored per-site rules are read', () => page.evaluate(async () => {
    const stored = await CookieJarSettings.read('sync', 'customRules');
    return JSON.stringify(FullPageRules.current().domains) === JSON.stringify(stored?.domains ?? []);
  }));
  return page;
}

// Each page's import: its file input, where it says how the import went, and what it says.
// ok: imported; failed: a file it cannot read; notSaved: storage refused the write;
// pausesNot: the settings were stored, but the worker did not import the pauses.
const NOT_SAVED = 'The change was not saved. Try again.';
const PAUSES_NOT = 'Imported, but not the paused sites. Try again.';
const IMPORTS = {
  fullpage: {
    path: 'fullpage/fullpage.html', settings: '#section-settings', input: '#fpImportFile', preview: '#fpImportPreview', changes: '#fpImportChanges', confirm: '#fpImportConfirm',
    status: ['#fpImportSettings', '#fpImportError', '#fpImportNotSaved'], ok: '✓ Imported', failed: '✗ Invalid file', notSaved: NOT_SAVED, pausesNot: PAUSES_NOT,
  },
};

// Imports file (an object, as JSON, or text as it is) on the page, as the person does:
// chooses it (the full page's import is in its settings), and once the preview shows,
// confirms with Import. Resolves with every text its status places showed, once one says
// how the import went (or that the file cannot be read).
async function importOn(page, which, file) {
  const { settings, input, preview, changes, confirm, status, ok, failed, notSaved, pausesNot } = IMPORTS[which];
  if (settings && !(await page.locator(settings).isVisible())) await page.click('#nav-settings');
  await page.evaluate(({ selectors, list }) => {
    window.__statusTexts = [];
    for (const observer of window.__statusObservers || []) observer.disconnect();
    window.__statusObservers = selectors.map((selector) => {
      const el = document.querySelector(selector);
      const observer = new MutationObserver(() => window.__statusTexts.push(el.textContent));
      observer.observe(el, { childList: true, characterData: true, subtree: true });
      return observer;
    });
    // A preview shown before is not this file's.
    document.querySelector(list).replaceChildren();
  }, { selectors: status, list: changes });
  const text = typeof file === 'string' ? file : JSON.stringify(file);
  await page.setInputFiles(input, { name: 'cookie-jar-settings.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await page.waitForFunction(({ box, list, outcome }) => window.__statusTexts.includes(outcome) ||
    (((el) => (el.tagName === 'DIALOG' ? el.open : !el.hidden))(document.querySelector(box)) && document.querySelector(list).childElementCount > 0),
  { box: preview, list: changes, outcome: failed });
  if (await page.locator(preview).isVisible()) {
    await page.click(confirm);
    await page.waitForFunction((outcomes) => outcomes.some((o) => window.__statusTexts.includes(o)), [ok, notSaved, pausesNot]);
  }
  return page.evaluate(() => window.__statusTexts);
}

async function exported(page, button) {
  const download = page.waitForEvent('download');
  await page.click(button);
  const chunks = [];
  for await (const chunk of await (await download).createReadStream()) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

test('fullpage-back: Back makes the tab the full page came from active and closes the full page; nothing navigates', { timeout: 60000 }, async (t) => {
  const origin = await ctx.context.newPage();
  t.after(() => origin.close());
  const url = server.url('cwarn.test', '/plain.html');
  await origin.goto(url);
  const from = await tabIdOf(ctx.sw, origin);
  // Any navigation or reload of the tab it came from, from now on: its request, or its commit.
  const originNavigations = [];
  origin.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === origin.mainFrame()) originNavigations.push(`request ${request.url()}`);
  });
  origin.on('framenavigated', (frame) => {
    if (frame === origin.mainFrame()) originNavigations.push(`commit ${frame.url()}`);
  });
  // Another tab was used since: Back goes to the tab by its id, not to the last one used.
  const other = await ctx.context.newPage();
  t.after(() => other.close());
  await other.goto(server.url('other.test', '/plain.html'));
  await other.bringToFront();
  const fullPage = await openFullPageFrom(t, from);
  const fullPageId = await tabIdOf(ctx.sw, fullPage);
  const tabsBefore = (await allTabs()).filter((tab) => tab.id !== fullPageId);
  await fullPage.waitForFunction(() => document.querySelector('#btnBack .back-text').textContent === 'Back to cwarn.test');

  const navigations = await clickBack(fullPage);
  // A navigation Back had started would show by now.
  await sleep(500);
  assert.equal(await tabOf(fullPageId), null, 'the full page closed');
  const originTab = await tabOf(from);
  assert.equal(originTab.active, true, 'the tab it came from is active');
  assert.equal(originTab.url, url, "that tab's URL is unchanged");
  assert.deepEqual(originNavigations, [], 'the tab it came from did not navigate or reload');
  assert.deepEqual(navigations, [], 'the full page did not navigate');
  assert.deepEqual(await allTabs(), tabsBefore, 'no other tab opened, closed or navigated');
  // Nothing of the tab reached the disk (H8).
  const local = await ctx.sw.evaluate(() => chrome.storage.local.get(null));
  assert.equal('_originTabUrl' in local, false, 'no _originTabUrl');
  assert.equal(JSON.stringify(local).includes(url), false, "no stored value holds the tab's URL");
});

test('fullpage-back: with the tab it came from gone, Back only closes the full page', { timeout: 60000 }, async (t) => {
  const origin = await ctx.context.newPage();
  await origin.goto(server.url('gone.test', '/plain.html'));
  const from = await tabIdOf(ctx.sw, origin);
  const fullPage = await openFullPageFrom(t, from);
  const fullPageId = await tabIdOf(ctx.sw, fullPage);
  await origin.close();
  await until('the tab it came from is gone', async () => (await tabOf(from)) === null);
  await fullPage.waitForFunction(() => document.querySelector('#btnBack .back-text').textContent === 'Back to your tab');
  const tabsBefore = (await allTabs()).filter((tab) => tab.id !== fullPageId);

  const navigations = await clickBack(fullPage);
  assert.equal(await tabOf(fullPageId), null, 'the full page closed');
  assert.deepEqual(navigations, [], 'the full page did not navigate');
  assert.deepEqual(await allTabs(), tabsBefore, 'no tab opened or navigated');
});

test('fullpage-settings: the settings show the popup\'s three rows, each named by its label, and no category switches', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  await resetPrefs();
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  await page.click('#nav-settings');
  const rows = page.locator('#part-on-every-site .set');
  assert.equal(await rows.count(), 3, 'exactly three rows');
  for (let i = 0; i < 3; i++) assert.equal(await rows.nth(i).isVisible(), true, `row ${i} shows`);
  const inputs = page.locator('#part-on-every-site .set input');
  assert.deepEqual(await inputs.evaluateAll((els) => els.map((el) => el.id)), ROW_IDS);
  assert.deepEqual(await page.locator('#part-on-every-site .set .t').allTextContents(), ROW_LABELS);
  for (const label of ROW_LABELS) {
    assert.equal(await page.getByRole('checkbox', { name: label, exact: true }).count(), 1, `"${label}" names its switch`);
  }
  assert.equal(await page.locator('#part-on-every-site [data-cat]').count(), 0, 'no category switch');
  // The defaults: auto-reject on, trackers deleted, site preferences kept.
  await page.waitForFunction(() => document.getElementById('fp-tog-functional').checked);
  assert.deepEqual(await inputs.evaluateAll((els) => els.map((el) => el.checked)), [true, true, true]);
  assert.equal(await page.locator('#fpAdvBtn, #fpAdvSection, #section-settings [data-cat], #fpToast').count(), 0, 'no Advanced section, category switch or toast');
});

test('fullpage-settings: in Simple mode, turning Keep site preferences off writes simple.functional false and changes no categories key', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  const defaults = await defaultPrefs();
  // Categories unlike the defaults, so a write of any of them would show.
  const categories = { ...defaults.categories, tracking: true, functional: false };
  await writeSync({ preferences: { ...defaults, mode: 'simple', categories } });
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  await page.click('#nav-settings');
  await page.waitForFunction(() => document.getElementById('fp-tog-functional')?.checked === true);
  await page.click('#fp-tog-functional');
  await until('simple.functional is false', async () => (await readSync('preferences')).simple.functional === false);
  const stored = await readSync('preferences');
  assert.deepEqual(stored.categories, categories, 'no categories key changed');
  assert.equal(stored.mode, 'simple');
  await page.waitForFunction(() => document.getElementById('fp-tog-functional').checked === false);
});

test('fullpage-settings: two quick row changes are both stored', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  await resetPrefs();
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  await page.click('#nav-settings');
  await page.waitForFunction(() => document.getElementById('fp-tog-banners').checked && document.getElementById('fp-tog-trackers').checked);
  // Each read takes a while, so the second change comes before the first is stored.
  await slowReads(page, 500);
  await page.click('#fp-tog-banners');
  await page.click('#fp-tog-trackers');
  await until('both changes are stored', async () => {
    const { autoConsent, simple } = await readSync('preferences');
    return autoConsent.enabled === false && simple.optional === true;
  }, 6000);
});

test('fullpage-settings: a row change that cannot be stored says so, and the switch shows what is stored', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  await resetPrefs();
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  await page.click('#nav-settings');
  await page.waitForFunction(() => document.getElementById('fp-tog-functional').checked);
  await failWrites(page);
  await page.click('#fp-tog-functional');
  const message = page.locator('#fp-saved-functional');
  await page.waitForFunction((text) => document.getElementById('fp-saved-functional').textContent === text, NOT_SAVED);
  assert.equal(await message.textContent(), NOT_SAVED);
  await page.waitForFunction(() => document.getElementById('fp-tog-functional').checked === true);
  assert.equal((await readSync('preferences')).simple.functional, true, 'nothing stored');
});

test('fullpage-settings: a row whose categories disagree shows mixed; a click on it asks nothing, writes nothing and opens Cookie kinds', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  const defaults = await defaultPrefs();
  // Advanced: tracking and advertising are deleted, analytics kept.
  await writeSync({ preferences: { ...defaults, mode: 'advanced', categories: { ...defaults.categories, tracking: false, advertising: false, analytics: true } } });
  const mixed = await readSync('preferences');
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  await page.click('#nav-settings');
  const shown = () => page.evaluate(() => {
    const input = document.getElementById('fp-tog-trackers');
    return { checked: input.checked, mixed: input.indeterminate };
  });
  await page.waitForFunction(() => document.getElementById('fp-tog-trackers').indeterminate);
  assert.deepEqual(await shown(), { checked: false, mixed: true });

  await page.click('#fp-tog-trackers');
  await page.waitForFunction(() => {
    const scroller = document.querySelector('#card-settings .card-scroll');
    const atTop = Math.abs(document.getElementById('part-cookie-kinds').getBoundingClientRect().top - scroller.getBoundingClientRect().top) < 4;
    const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
    return document.querySelector('#settingsParts a[aria-current="location"]')?.dataset.part === 'cookie-kinds' && location.hash === '#settings/cookie-kinds' && (atTop || atEnd);
  });
  await page.waitForFunction(() => document.getElementById('kindsOpen').getAttribute('aria-expanded') === 'true' && !document.getElementById('kindsList').hidden);
  await sleep(500);
  assert.equal(await page.locator('#askSheet').evaluate((d) => d.open), false, 'no question');
  assert.deepEqual(await readSync('preferences'), mixed, 'nothing written');
  assert.equal(await page.evaluate(() => document.getElementById('fp-tog-trackers').indeterminate), true, 'still mixed');
});

test('fullpage-settings: with Apply automatically off, the tracker and site-preference rows are inactive, say why, and a click on one changes nothing', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  const defaults = await defaultPrefs();
  await writeSync({ preferences: { ...defaults, autoApply: false } });
  const stored = await readSync('preferences');
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  await page.click('#nav-settings');
  // Each row: [aria-disabled, its note shows, the ids that describe its switch].
  const rowsShown = () => page.evaluate(() => ['banners', 'trackers', 'functional'].map((id) => [
    document.getElementById(`fp-tog-${id}`).getAttribute('aria-disabled'),
    !document.getElementById(`fp-note-${id}`).hidden,
    document.getElementById(`fp-tog-${id}`).getAttribute('aria-describedby'),
  ]));
  await page.waitForFunction(() => document.getElementById('fp-tog-trackers').getAttribute('aria-disabled') === 'true');
  assert.deepEqual(await rowsShown(), [[null, false, 'fp-desc-banners'], ['true', true, 'fp-desc-trackers fp-note-trackers'], ['true', true, 'fp-desc-functional fp-note-functional']]);
  assert.equal(await page.locator('#fp-note-trackers').textContent(), 'Apply automatically is off in Settings', "the popup's note");
  assert.equal(await page.locator('#fp-note-trackers').isVisible(), true);

  // A click on an inactive row changes nothing. (Playwright clicks a control marked
  // aria-disabled only when forced; a person's click reaches it.)
  await page.click('#fp-tog-trackers', { force: true });
  await page.click('#fp-tog-functional', { force: true });
  await sleep(500);
  assert.deepEqual(await readSync('preferences'), stored, 'nothing written');
  assert.deepEqual(await page.evaluate(() => ['trackers', 'functional'].map((id) => document.getElementById(`fp-tog-${id}`).checked)), [true, true]);

  // Once Apply automatically is on again, the rows act.
  await writeSync({ preferences: { ...stored, autoApply: true } });
  await page.waitForFunction(() => document.getElementById('fp-tog-trackers').getAttribute('aria-disabled') === null);
  assert.deepEqual(await rowsShown(), [[null, false, 'fp-desc-banners'], [null, false, 'fp-desc-trackers'], [null, false, 'fp-desc-functional']]);
});

test('fullpage-settings: opening the settings shows the rows as stored, changed since the page loaded', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  await resetPrefs();
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  await page.waitForFunction(() => document.getElementById('fp-tog-banners').checked);
  // Auto-reject is turned off elsewhere (the popup) while the page is open.
  const defaults = await defaultPrefs();
  await writeSync({ preferences: { ...defaults, autoConsent: { ...defaults.autoConsent, enabled: false } } });
  await page.click('#nav-settings');
  await page.waitForFunction(() => document.getElementById('fp-tog-banners').checked === false);
});

test('fullpage-rules: co.uk shows "Enter a site like example.com" and saves nothing; a typed URL is saved as its site', { timeout: 60000 }, async (t) => {
  await removeSync('customRules');
  t.after(() => removeSync('customRules'));
  const page = await openSites(t);
  const message = page.locator('#sitesAddError');
  await page.click('#sitesAdd');
  await page.fill('#sitesAddInput', 'co.uk');
  await page.click('#sitesAddConfirm');
  await message.waitFor();
  assert.equal(await message.textContent(), 'Enter a site like example.com');
  assert.equal(await readSync('customRules'), undefined, 'nothing saved');
  assert.equal(await page.locator('#sitesList > li').count(), 0, 'no rule shows');

  await page.fill('#sitesAddInput', 'https://www.Example.com/path?q=1');
  await page.press('#sitesAddInput', 'Enter');
  await until('the rule is saved', async () => (await readSync('customRules'))?.domains?.length === 1);
  assert.deepEqual((await readSync('customRules')).domains, [{ domain: 'example.com', overrides: {} }]);
  assert.equal(await message.isVisible(), false, 'the message is gone');
  await page.locator('#sitesList > li[data-site="example.com"]').waitFor();
  assert.deepEqual(await page.locator('#sitesList > li').evaluateAll((els) => els.map((el) => el.dataset.site)), ['example.com']);
});

test('fullpage-rules: a stored rule and pattern show as text, and Edit rules decides tracking, advertising, analytics and functional only', { timeout: 60000 }, async (t) => {
  t.after(() => removeSync('customRules'));
  // Written as stored data: an import would key the rule by site, which drops it.
  await writeSync({
    customRules: {
      domains: [{ domain: '<b>x</b>.com', overrides: { session: false, 'third-party': false, tracking: false, functional: true } }],
      maxAgeDays: null,
      blockedPatterns: ['<i>p</i>*'],
    },
  });
  const page = await openSites(t);
  const row = page.locator('#sitesList > li[data-site="<b>x</b>.com"]');
  assert.equal(await row.locator('.site').textContent(), '<b>x</b>.com');
  assert.equal(await row.locator('.tag.block').textContent(), 'Tracking deleted');
  assert.equal(await row.locator('b').count(), 0, 'no b element in the rule\'s row');
  await row.getByRole('button', { name: 'Edit rules' }).click();
  assert.deepEqual(await row.locator('.kind-choice').evaluateAll((els) => els.map((el) => [el.dataset.kind, el.querySelector('.kind').textContent])),
    [['tracking', 'Tracking'], ['advertising', 'Ads'], ['analytics', 'Analytics'], ['functional', 'Functional']]);

  // Edit rules and the pattern's × still act on the stored rules.
  await row.locator('button[data-action="advertising:allow"]').click();
  await until('advertising is allowed on the rule', async () => (await readSync('customRules')).domains[0].overrides.advertising === true);
  assert.deepEqual((await readSync('customRules')).domains[0].overrides,
    { session: false, 'third-party': false, tracking: false, functional: true, advertising: true });
  // The pattern's chip is in Settings > Extra rules.
  await page.click('#nav-settings');
  assert.equal(await page.locator('.cust-pattern-chip i').count(), 0, 'no i element in the pattern');
  assert.equal(await page.locator('.cust-pattern-chip').evaluate((el) => el.firstChild.textContent), '<i>p</i>* ');
  await page.locator('.cust-pattern-chip-remove').click();
  await until('the pattern is gone', async () => (await readSync('customRules')).blockedPatterns.length === 0);
  assert.equal(await page.locator('.cust-pattern-chip').count(), 0);
});

test('fullpage-rules: a pattern that would match everything shows "Use a full cookie name, or a pattern with at least 3 letters or digits, like _ga or __utm*" and saves nothing', { timeout: 60000 }, async (t) => {
  await removeSync('customRules');
  t.after(() => removeSync('customRules'));
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/extra-rules');
  const message = page.locator('#custPatternError');
  // The form starts hidden: + Add a name shows it, a refused pattern leaves it open, and the
  // add at the end closes it.
  await page.click('#extraAddName');
  for (const typed of ['*', '.*', 'ab*']) {
    await page.fill('#custPatternInput', typed);
    await page.click('#custAddPattern');
    await message.waitFor();
    assert.equal(await message.textContent(), 'Use a full cookie name, or a pattern with at least 3 letters or digits, like _ga or __utm*', typed);
    assert.equal(await readSync('customRules'), undefined, `${typed}: nothing saved`);
    assert.equal(await page.locator('.cust-pattern-chip').count(), 0, `${typed}: no pattern shows`);
  }
  await page.fill('#custPatternInput', 'my_cookie*');
  await page.press('#custPatternInput', 'Enter');
  // Enter shows what it would delete; nothing is written before Add pattern.
  const add = page.locator('#custPatternPreview').getByRole('button', { name: 'Add pattern' });
  await add.waitFor();
  assert.equal(await readSync('customRules'), undefined, 'nothing saved before Add pattern');
  await add.click();
  await until('the pattern is saved', async () => (await readSync('customRules'))?.blockedPatterns?.length === 1);
  assert.deepEqual((await readSync('customRules')).blockedPatterns, ['my_cookie*']);
  assert.equal(await message.isVisible(), false, 'the message is gone');
});

test('fullpage-rules: the age rule stores at least 1 day, whatever the days field holds when it is turned on; a failed save says so and shows the stored rule', { timeout: 60000 }, async (t) => {
  await removeSync('customRules');
  t.after(() => removeSync('customRules'));
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/extra-rules');
  const maxAgeDays = async () => (await readSync('customRules'))?.maxAgeDays;
  // Turned on: the field's 30 days.
  await page.click('#custPersistToggle');
  await until('the age rule is 30 days', async () => await maxAgeDays() === 30);
  // -5 typed, then the field left: 1 day.
  await page.fill('#custMaxDays', '-5');
  await page.locator('#custMaxDays').blur();
  await until('the age rule is 1 day', async () => await maxAgeDays() === 1);
  // Turned off, then on again while the field still says -5: 1 day, never -5.
  await page.click('#custPersistToggle');
  await until('the age rule is off', async () => await maxAgeDays() === null);
  await page.click('#custPersistToggle');
  await until('the age rule is on again', async () => typeof await maxAgeDays() === 'number');
  assert.equal(await maxAgeDays(), 1);
  await failWrites(page);
  await page.click('#custPersistToggle');
  await page.waitForFunction((text) => document.getElementById('extraAgeStatus').textContent === text, NOT_SAVED);
  assert.deepEqual([await page.isChecked('#custPersistToggle'), await maxAgeDays()], [true, 1], 'the switch shows the stored rule, which is unchanged');
});

test('extra-age-once: a held ArrowUp in the days field stores the rules once it stops, with the last number, and says Saved', { timeout: 60000 }, async (t) => {
  t.after(() => removeSync('customRules'));
  await writeSync({ customRules: { domains: [], maxAgeDays: 30, blockedPatterns: [] } });
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/extra-rules');
  await page.waitForFunction(() => document.getElementById('custPersistToggle').checked && document.getElementById('custMaxDays').value === '30');
  // The page's writes of the rules, counted.
  await page.evaluate(() => {
    window.rulesWrites = 0;
    const set = chrome.storage.sync.set.bind(chrome.storage.sync);
    chrome.storage.sync.set = (items) => {
      if (items && Object.hasOwn(items, 'customRules')) window.rulesWrites += 1;
      return set(items);
    };
  });
  await page.focus('#custMaxDays');
  for (let i = 0; i < 20; i++) await page.keyboard.press('ArrowUp');
  await until('50 days are stored', async () => (await readSync('customRules'))?.maxAgeDays === 50);
  await sleep(1000);
  // One write after the last press (two at most, should a press come after a pause).
  assert.ok(await page.evaluate(() => window.rulesWrites) <= 2, `${await page.evaluate(() => window.rulesWrites)} writes for 20 presses`);
  assert.equal(await page.textContent('#extraAgeStatus'), 'Saved');
});

test('extra-age-not-saved: a days number that cannot be stored goes back to the stored one, though the field has focus', { timeout: 60000 }, async (t) => {
  t.after(() => removeSync('customRules'));
  await writeSync({ customRules: { domains: [], maxAgeDays: 30, blockedPatterns: [] } });
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/extra-rules');
  await page.waitForFunction(() => document.getElementById('custPersistToggle').checked && document.getElementById('custMaxDays').value === '30');
  await failWrites(page);
  await page.fill('#custMaxDays', '45');
  await page.press('#custMaxDays', 'Enter');
  await page.waitForFunction((text) => document.getElementById('extraAgeStatus').textContent === text, NOT_SAVED);
  assert.deepEqual(await page.evaluate(() => [document.activeElement.id, document.getElementById('custMaxDays').value]), ['custMaxDays', '30']);
  assert.equal((await readSync('customRules')).maxAgeDays, 30);
});

test('fullpage-rules-at-address: opened at #settings/extra-rules, the stored age rule and name pattern show', { timeout: 60000 }, async (t) => {
  t.after(() => removeSync('customRules'));
  await writeSync({ customRules: { domains: [], maxAgeDays: 45, blockedPatterns: ['my_cookie*'] } });
  // Extra rules shows at load, before the stored rules are read: once the switch and a chip
  // show they are read, the days show them too. Opened, then reloaded twice.
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/extra-rules');
  for (let load = 1; load <= 3; load += 1) {
    if (load > 1) await page.reload();
    await page.waitForFunction(() => document.getElementById('custPersistToggle').checked
      && document.querySelectorAll('#custCustomPatterns .cust-pattern-chip').length > 0);
    assert.deepEqual(await page.evaluate(() => ({
      settings: !document.getElementById('section-settings').hidden,
      ageRule: document.getElementById('custPersistToggle').checked,
      days: document.getElementById('custMaxDays').value,
      daysOff: document.getElementById('custMaxDays').disabled,
      patterns: [...document.querySelectorAll('#custCustomPatterns .cust-pattern-chip')].map((el) => el.firstChild.textContent),
    })), { settings: true, ageRule: true, days: '45', daysOff: false, patterns: ['my_cookie* '] }, `load ${load}`);
  }
});

test('extra-rules-presets: a named preset shows its reason, previews before it is added, and a second click removes it', { timeout: 60000 }, async (t) => {
  t.after(() => removeSync('customRules'));
  await removeSync('customRules');
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/extra-rules');
  const ga = page.locator('#custPresets .preset[data-pattern="_ga*"]');
  assert.deepEqual([await ga.locator('.preset-label').textContent(), await ga.locator('code').textContent(), await ga.locator('.preset-why').textContent(), await ga.getAttribute('aria-pressed')],
    ['Google Analytics', '_ga*', 'Tracks sessions, page views, and events on sites using GA4', 'false']);
  await ga.click();
  await page.locator('#custPatternPreview').getByRole('button', { name: 'Add pattern' }).click();
  await until('_ga* is stored', async () => (await readSync('customRules'))?.blockedPatterns?.includes('_ga*'));
  await page.waitForFunction(() => document.querySelector('#custPresets .preset[data-pattern="_ga*"]').getAttribute('aria-pressed') === 'true');
  assert.equal(await page.textContent('#extraNamesStatus'), 'Saved');
  await ga.click();
  await until('_ga* is removed', async () => !(await readSync('customRules')).blockedPatterns.includes('_ga*'));
});

test('fullpage-export: the full page exports the settings file, the user\'s pauses included', { timeout: 60000 }, async (t) => {
  await ctx.sw.evaluate(() => CJMessages.handle({ type: 'IMPORT_PAUSES', sites: ['exported.example'], mode: 'merge' }, { url: chrome.runtime.getURL('popup/popup.html') }));
  t.after(() => resume(['exported.example']));
  const fullPage = await openExtensionPage(t, 'fullpage/fullpage.html#settings/backup');
  const fromFullPage = await exported(fullPage, '#fpExportSettings');
  assert.deepEqual(Object.keys(fromFullPage), ['version', 'exportedAt', 'preferences', 'customRules', 'pausedSites', 'pausedDomains']);
  assert.ok(fromFullPage.pausedSites.includes('exported.example'), JSON.stringify(fromFullPage.pausedSites));
});

// Addition 2: with nothing in sync, an older install's local copy is in force, and is exported.
test('fullpage-export: with sync empty and an older install\'s settings in local storage, the full page exports the local ones', { timeout: 60000 }, async (t) => {
  const local = {
    preferences: { mode: 'advanced', categories: { analytics: true } },
    customRules: { domains: [{ domain: 'local.example', overrides: { tracking: false } }], maxAgeDays: 7, blockedPatterns: ['_ga*'] },
  };
  t.after(() => Promise.all([resetPrefs(), ctx.sw.evaluate(() => chrome.storage.local.remove(['preferences', 'customRules']))]));
  await removeSync(['preferences', 'customRules']);
  await ctx.sw.evaluate((items) => chrome.storage.local.set(items), local);
  const expected = await ctx.sw.evaluate((saved) => CookiePrefs.mergePrefs(saved), local.preferences);
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/backup');
  const file = await exported(page, '#fpExportSettings');
  assert.deepEqual(file.preferences, expected, 'the local preferences');
  assert.deepEqual(file.customRules, local.customRules, 'the local per-site rules');
});

for (const which of ['fullpage']) {
  test(`${which}-import: rules are keyed by site, and pauses of either format go through the worker`, { timeout: 60000 }, async (t) => {
    t.after(() => Promise.all([resetPrefs(), removeSync('customRules'), resume(['imp.example', 'old.example'])]));
    await resetPrefs();
    const page = await openExtensionPage(t, IMPORTS[which].path);
    const texts = await importOn(page, which, {
      version: 1,
      preferences: { mode: 'advanced', categories: { analytics: true } },
      customRules: {
        domains: [
          { domain: 'https://www.Example.com/path', overrides: { tracking: false, session: false } },
          { domain: 'co.uk', overrides: { tracking: true } },
          { domain: 'example.com', overrides: { functional: true } },
        ],
        maxAgeDays: 30,
        blockedPatterns: ['_ga*'],
      },
      pausedSites: ['https://www.Imp.example/x'],
      pausedDomains: ['www.old.example'],
    });
    assert.ok(texts.includes(IMPORTS[which].ok), `success shows: ${JSON.stringify(texts)}`);
    assert.deepEqual(await readSync('customRules'), {
      domains: [{ domain: 'example.com', overrides: { tracking: false, functional: true } }],
      maxAgeDays: 30,
      blockedPatterns: ['_ga*'],
    });
    const prefs = await readSync('preferences');
    assert.equal(prefs.mode, 'advanced');
    assert.equal(prefs.categories.analytics, true);
    const paused = await pausedSites();
    assert.ok(paused.includes('imp.example') && paused.includes('old.example'), JSON.stringify(paused));
    // The page shows what it imported.
    await page.waitForFunction(() => document.getElementById('fp-tog-trackers').checked === false);
  });

  test(`${which}-import: patterns that would match everything or are not text are dropped, exact names are kept, and the age rule is kept only as a whole number of days`, { timeout: 60000 }, async (t) => {
    t.after(() => removeSync('customRules'));
    const page = await openExtensionPage(t, IMPORTS[which].path);
    for (const maxAgeDays of ['30', -5, undefined]) {
      // fr is the full page's Facebook Advertising preset: an exact name, kept however short.
      const customRules = { domains: [], blockedPatterns: ['*', '.*', 'ab*', '*a*', 42, 'fr', '_ga', '__utm*'] };
      if (maxAgeDays !== undefined) customRules.maxAgeDays = maxAgeDays;
      const texts = await importOn(page, which, { version: 1, customRules });
      assert.ok(texts.includes(IMPORTS[which].ok), `success shows: ${JSON.stringify(texts)}`);
      assert.deepEqual(await readSync('customRules'), { domains: [], maxAgeDays: null, blockedPatterns: ['fr', '_ga', '__utm*'] },
        `maxAgeDays ${JSON.stringify(maxAgeDays)}`);
    }
  });

  test(`${which}-import: a refused or unanswered IMPORT_PAUSES never shows success: the settings are stored, and the page says the paused sites were not imported`, { timeout: 60000 }, async (t) => {
    t.after(() => Promise.all([answerImportsAsUsual(), resetPrefs(), removeSync('customRules'), resume(['refused.example'])]));
    const page = await openExtensionPage(t, IMPORTS[which].path);
    const customRules = { domains: [{ domain: 'rules.example', overrides: {} }], maxAgeDays: null, blockedPatterns: [] };
    const file = { version: 1, preferences: { mode: 'advanced' }, customRules, pausedSites: ['refused.example'] };
    for (const answer of ['refuse', 'fail']) {
      await Promise.all([resetPrefs(), removeSync('customRules')]);
      await answerImports(answer);
      const texts = await importOn(page, which, file);
      assert.ok(texts.includes(IMPORTS[which].pausesNot), `${answer}: the pauses were not imported: ${JSON.stringify(texts)}`);
      assert.ok(!texts.includes(IMPORTS[which].ok), `${answer}: no success shows: ${JSON.stringify(texts)}`);
      assert.deepEqual(await readSync('customRules'), customRules, `${answer}: the rules are stored`);
      assert.equal((await readSync('preferences')).mode, 'advanced', `${answer}: the preferences are stored`);
      assert.ok(!(await pausedSites()).includes('refused.example'), `${answer}: no pause`);
    }
  });

  // Addition 1: a write storage refuses (over the sync item quota, say) stores neither key.
  test(`${which}-import: a write storage refuses stores no setting and imports no pause, and the page says the import was not saved`, { timeout: 60000 }, async (t) => {
    t.after(() => Promise.all([resetPrefs(), removeSync('customRules'), resume(['unsaved.example'])]));
    await resetPrefs();
    const page = await openExtensionPage(t, IMPORTS[which].path);
    const before = await readAllSync();
    await failWrites(page);
    const texts = await importOn(page, which, {
      version: 1,
      preferences: { mode: 'advanced' },
      customRules: { domains: [{ domain: 'rules.example', overrides: {} }], maxAgeDays: null, blockedPatterns: ['_ga*'] },
      pausedSites: ['unsaved.example'],
    });
    assert.ok(texts.includes(IMPORTS[which].notSaved), `the import was not saved: ${JSON.stringify(texts)}`);
    assert.ok(!texts.includes(IMPORTS[which].ok) && !texts.includes(IMPORTS[which].failed), `neither success nor "invalid file": ${JSON.stringify(texts)}`);
    assert.deepEqual(await readAllSync(), before, 'nothing written');
    assert.ok(!(await pausedSites()).includes('unsaved.example'), 'no pause');
    assert.equal(await page.locator(IMPORTS[which].preview).isVisible(), true, 'the preview stays, to try again');
    // The preview is a modal: the page behind it is inert, so the preview itself says so.
    assert.equal(await page.evaluate(() => document.querySelector('#fpImportPreview [role="alert"]:not([hidden])')?.textContent ?? null), NOT_SAVED,
      'the preview says the import was not saved');
    assert.equal(await page.locator('#fpImportError').isVisible(), false, 'not the page behind it');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.getElementById('fpImportPreview').open);
    // The dialog's close event comes a moment after it closes.
    await page.waitForFunction(() => [...document.querySelectorAll('#fpImportPreview [role="alert"]')].every((el) => el.hidden && el.textContent === ''),
      null, { timeout: 5000 });
  });

  test('fullpage-import-back: going Back with the import preview open closes it and the page still responds', { timeout: 60000 }, async (t) => {
    const page = await openExtensionPage(t, 'fullpage/fullpage.html#home');
    await page.evaluate(() => { location.hash = '#settings/backup'; });
    await page.waitForFunction(() => !document.getElementById('section-settings').hidden);
    await page.setInputFiles('#fpImportFile', {
      name: 'cookie-jar-settings.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ version: 1, preferences: { mode: 'advanced' } })),
    });
    await page.waitForFunction(() => document.getElementById('fpImportPreview').open && document.getElementById('fpImportChanges').childElementCount > 0);
    await page.goBack();
    await page.waitForFunction(() => !document.getElementById('section-home').hidden);
    assert.equal(await page.evaluate(() => document.getElementById('fpImportPreview').open), false, 'the preview is closed');
    await page.click('#nav-statistics');
    await page.waitForFunction(() => !document.getElementById('section-statistics').hidden, null, { timeout: 5000 });
  });

  test('ask-closes-on-section-change: a question left open when Back changes section closes, as Escape does, and changes nothing', { timeout: 60000 }, async (t) => {
    t.after(resetPrefs);
    await setPrefs({ autoApply: false });
    const page = await openExtensionPage(t, 'fullpage/fullpage.html#home');
    await page.evaluate(() => { location.hash = '#settings/backup'; });
    await page.waitForFunction(() => !document.getElementById('section-settings').hidden);
    await page.click('#fpReset');
    await page.waitForFunction(() => document.getElementById('askSheet').open);
    await page.goBack();
    await page.waitForFunction(() => !document.getElementById('section-home').hidden);
    await page.waitForFunction(() => !document.getElementById('askSheet').open, null, { timeout: 5000 });
    await sleep(300);
    assert.equal((await readSync('preferences')).autoApply, false, 'nothing was reset');
    assert.equal(await page.textContent('#fpResetSaved'), '');
    await page.click('#nav-statistics');
    await page.waitForFunction(() => !document.getElementById('section-statistics').hidden, null, { timeout: 5000 });
  });

  test('fullpage-import-invalid: a file that is no settings file says so in the Import row\'s alert, until the next file is chosen', { timeout: 60000 }, async (t) => {
    const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/backup');
    const file = (text) => page.setInputFiles('#fpImportFile', { name: 'cookie-jar-settings.json', mimeType: 'application/json', buffer: Buffer.from(text) });
    await file('{not json');
    await page.waitForFunction(() => document.getElementById('fpImportError').textContent === 'Import failed: this is not a Cookie Jar settings file.' && !document.getElementById('fpImportError').hidden);
    assert.equal(await page.getAttribute('#fpImportError', 'role'), 'alert');
    await file(JSON.stringify({ version: 1, preferences: { mode: 'advanced' } }));
    await page.waitForFunction(() => document.getElementById('fpImportPreview').open);
    assert.equal(await page.locator('#fpImportError').isHidden(), true);
    await page.click('#fpImportCancel');
  });

  test(`${which}-import: a malformed file shows the import failed and writes nothing`, { timeout: 60000 }, async (t) => {
    t.after(() => Promise.all([resetPrefs(), removeSync('customRules')]));
    await resetPrefs();
    const page = await openExtensionPage(t, IMPORTS[which].path);
    const before = await readAllSync();
    const MALFORMED = [
      '{not json',
      '[]',
      // No settings part at all: the wrong .json file.
      '{}',
      { name: 'some-app', version: '1.0.0' },
      { preferences: { mode: 'advanced' }, customRules: 'junk' },
      { preferences: { mode: 'advanced', simple: 'abc' } },
      { preferences: { mode: 'advanced' }, customRules: { domains: 'example.com', maxAgeDays: null, blockedPatterns: [] } },
      { preferences: { mode: 'advanced' }, pausedSites: 'malformed.example' },
    ];
    for (const file of MALFORMED) {
      const label = typeof file === 'string' ? file : JSON.stringify(file);
      const texts = await importOn(page, which, file);
      assert.ok(texts.includes(IMPORTS[which].failed) && !texts.includes(IMPORTS[which].ok), `${label}: failed, no success: ${JSON.stringify(texts)}`);
      assert.deepEqual(await readAllSync(), before, `${label}: nothing written`);
    }
  });
}

test('fullpage-import: an open Sites list shows the imported rules, and Remove takes away the rule it is on', { timeout: 60000 }, async (t) => {
  t.after(() => removeSync('customRules'));
  await writeSync({ customRules: { domains: [{ domain: 'old.example', overrides: {} }], maxAgeDays: null, blockedPatterns: [] } });
  const page = await openSites(t);
  const sitesShown = () => page.locator('#sitesList > li').evaluateAll((els) => els.map((el) => el.dataset.site));
  await page.locator('#sitesList > li[data-site="old.example"]').waitFor();
  assert.deepEqual(await sitesShown(), ['old.example']);
  // The import, in Settings, replaces the rules Sites shows.
  await page.click('#nav-settings');
  const texts = await importOn(page, 'fullpage', {
    version: 1,
    customRules: { domains: [{ domain: 'a.example', overrides: {} }, { domain: 'b.example', overrides: {} }], maxAgeDays: null, blockedPatterns: [] },
  });
  assert.ok(texts.includes(IMPORTS.fullpage.ok), `success shows: ${JSON.stringify(texts)}`);
  await page.click('#nav-sites');
  await page.locator('#sitesList > li[data-site="b.example"]').waitFor();
  assert.deepEqual(await sitesShown(), ['a.example', 'b.example']);
  await page.locator('#sitesList > li[data-site="b.example"]').getByRole('button', { name: 'Remove' }).click();
  await until('a rule is removed', async () => (await readSync('customRules')).domains.length === 1);
  assert.deepEqual((await readSync('customRules')).domains, [{ domain: 'a.example', overrides: {} }]);
});

test('settings-reset: Reset asks in a dialog what it keeps, and keeps it', { timeout: 60000 }, async (t) => {
  t.after(() => Promise.all([resetPrefs(), removeSync('customRules'), resume(['kept.example'])]));
  const defaults = await defaultPrefs();
  const customRules = { domains: [{ domain: 'kept.example', overrides: { tracking: true } }], maxAgeDays: 30, blockedPatterns: ['_ga*'] };
  await writeSync({ preferences: { ...defaults, mode: 'advanced', simple: { ...defaults.simple, functional: false } }, customRules });
  await pause(['kept.example']);
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/backup');
  await page.click('#fpReset');
  assert.equal(await page.textContent('#askText'), 'Reset preferences to their defaults? Paused sites, per-site rules, blocked patterns and the age rule are kept.');
  assert.deepEqual(await page.locator('#askButtons button').allTextContents(), ['Reset', 'Cancel']);
  await page.keyboard.press('Escape');
  await sleep(300);
  assert.equal((await readSync('preferences')).mode, 'advanced', 'Escape resets nothing');
  await page.click('#fpReset');
  await page.click('#askButtons button:has-text("Reset")');
  await until('the preferences are reset', async () => (await readSync('preferences')).mode === 'simple');
  assert.deepEqual(await readSync('preferences'), await ctx.sw.evaluate(() => CookiePrefs.mergePrefs(CookiePrefs.DEFAULT_PREFS)));
  assert.deepEqual(await readSync('customRules'), customRules);
  assert.ok((await pausedSites()).includes('kept.example'));
  assert.equal(await page.textContent('#fpResetSaved'), 'Saved');
});

// ── Sites: paused sites and per-site rules (story F4), and "Forget Cookie Jar's history" (story H10) ──

const WEEK = 7 * 24 * 60 * 60 * 1000;
// chrome.storage.local and session, read and written in the worker.
const readLocal = (key) => ctx.sw.evaluate(async (k) => (await chrome.storage.local.get(k))[k], key);
const writeLocal = (items) => ctx.sw.evaluate((i) => chrome.storage.local.set(i), items);
const readSession = (key) => ctx.sw.evaluate(async (k) => (await chrome.storage.session.get(k))[k], key);
// A site's record as the breakage rules keep it, with the cookie names kept for a report.
const recordWith = (at, names) => ({
  at, standDown: { lastEnd: null, cool: { R1: null, R2: null } }, banners: { lastEnd: at - WEEK, cool: { R3: null, R4: null } }, names,
});

// The site's row in Sites.
const pausedRow = (page, site) => page.locator(`#sitesList > li[data-site="${site}"]`);

// A page of the site sets the tracker _fbp, as its own scripts would; resolves once Cookie
// Jar has deleted it, failing after 10 s.
async function trackerGoes(t, site) {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url(site, '/plain.html'));
  await page.evaluate(() => { document.cookie = '_fbp=fb.1.1.1; path=/; max-age=31536000'; });
  await page.waitForFunction(() => !document.cookie.split('; ').some((c) => c.startsWith('_fbp=')), null, { polling: 100, timeout: 10000 });
}

test('sites-list: a site paused by the person and one paused automatically show why, with their end and buttons, in one row each with their rules; Resume on each ends its pause, and a tracker set there afterwards goes within 10 s', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([resume(['mine.test', 'auto.test', 'again.test']), removeSync('customRules')]));
  const now = Date.now();
  const until = now + WEEK;
  await pause(['mine.test']);
  await writeLocal({
    autoPauses: {
      'auto.test': { standDown: { reason: 'auto-reloads', since: now, until } },
      'again.test': { banners: { reason: 'auto-banner-loop', since: now, until: null, repeat: true } },
    },
    breakage: { 'again.test': recordWith(now, ['<b>x</b>', '_fbp']) },
  });
  await writeSync({ customRules: { domains: [{ domain: 'mine.test', overrides: {} }], maxAgeDays: null, blockedPatterns: [] } });
  const page = await openSites(t);
  const mine = pausedRow(page, 'mine.test');
  const auto = pausedRow(page, 'auto.test');
  const again = pausedRow(page, 'again.test');
  await Promise.all([mine.waitFor(), auto.waitFor(), again.waitFor()]);

  // Why, with the end of the automatic pause and "breaks repeatedly" for a repeat, the names
  // kept for a report, and the per-site rule of the paused site waiting while it is paused (G8).
  const why = (row) => row.locator('.why .text').allTextContents();
  const end = await page.evaluate((u) => CookieJarSitesModel.until(u, Date.now()), until);
  assert.deepEqual(await why(mine), ['Paused by you. Cookie Jar does nothing here until you resume.', 'Every kind: as on every site.', 'The rules wait while the site is paused.']);
  assert.deepEqual(await why(auto), [`Paused automatically until ${end}: it kept reloading right after Cookie Jar acted.`]);
  assert.deepEqual(await why(again), ['Banner handling off automatically: its banner kept coming back.', 'Cookie names kept for a report: <b>x</b>, _fbp']);
  assert.equal(await again.locator('.mark').textContent(), 'breaks repeatedly');
  assert.equal(await again.locator('.why[data-key="names"] .text').evaluate((el) => el.childElementCount), 0, 'a stored name shows as text');
  assert.equal(await mine.locator('.why[data-key="you"] .lead').textContent(), 'Paused by you');
  assert.deepEqual(await mine.locator('.site-buttons button').allTextContents(), ['Resume', 'Edit rules', 'Remove']);
  assert.deepEqual(await again.locator('.site-buttons button').allTextContents(), ['Resume', 'Copy report']);
  assert.deepEqual(await page.locator('#sitesTabs button').allTextContents(), ['All 3', 'Paused 3', 'With rules 1', 'Banners left to you 0']);
  await mine.getByRole('button', { name: 'Resume' }).click();
  await page.waitForFunction(() => document.querySelectorAll('#sitesList > li[data-site="mine.test"] .why').length === 1, 'the rules stay; the pause and the wait go');
  await auto.getByRole('button', { name: 'Resume' }).click();
  await auto.waitFor({ state: 'detached' });
  assert.equal((await pausedSites()).includes('mine.test'), false, 'the person\'s pause is gone');
  assert.equal((await readLocal('autoPauses'))['auto.test'], undefined, 'the automatic pause is gone');
  await trackerGoes(t, 'mine.test');
  await trackerGoes(t, 'auto.test');
});

test('sites-focus: a read that changes nothing redraws nothing; a redraw keeps keyboard focus on the same site\'s same button, or puts it on the list\'s heading', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([resume(['focus-a.test', 'focus-b.test', 'focus-c.test']), removeSync('customRules')]));
  await pause(['focus-b.test']);
  await writeSync({ customRules: { domains: [{ domain: 'focus-c.test', overrides: {} }], maxAgeDays: null, blockedPatterns: [] } });
  const page = await openSites(t);
  const b = pausedRow(page, 'focus-b.test');
  await b.waitFor();
  const rule = pausedRow(page, 'focus-c.test');
  await rule.waitFor();
  // Where focus is: a button's site and label, or an element's id.
  const focused = () => page.evaluate(() => {
    const el = document.activeElement;
    if (el?.tagName !== 'BUTTON') return el?.id || el?.tagName;
    return [el.closest('.site-row')?.querySelector('.site')?.textContent, el.textContent];
  });

  // Reads that change nothing, as a call's writes to session storage bring every 20 s
  // (FullPageSites.render is what the page runs for each): the button keeps focus, and stays
  // the same element.
  const resumeB = b.getByRole('button', { name: 'Resume' });
  await resumeB.focus();
  const element = await resumeB.elementHandle();
  for (let i = 0; i < 3; i++) await page.evaluate(() => FullPageSites.render());
  assert.equal(await page.evaluate((el) => el.isConnected && document.activeElement === el, element), true, 'nothing redrawn, focus kept');

  // The list changes (a site paused elsewhere): focus is on the same site's same button.
  await pause(['focus-a.test']);
  await pausedRow(page, 'focus-a.test').waitFor();
  await page.waitForFunction((el) => !el.isConnected, element);
  assert.deepEqual(await focused(), ['focus-b.test', 'Resume']);

  // A per-site rule's Remove, while its site is paused and the row redrawn.
  await rule.getByRole('button', { name: 'Remove' }).focus();
  await pause(['focus-c.test']);
  await rule.locator('.why[data-key="waits"]').waitFor();
  assert.deepEqual(await focused(), ['focus-c.test', 'Remove']);

  // The button's site leaves the list: focus goes to the list's heading.
  await resumeB.focus();
  await page.keyboard.press('Enter');
  await b.waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.activeElement?.id === 'heading-sites');
});

test('sites-add-and-edit: + Add a site stores it and opens its rules; each choice saves at once; Done closes; Remove takes the rule away', { timeout: 60000 }, async (t) => {
  t.after(() => removeSync('customRules'));
  await removeSync('customRules');
  const page = await openSites(t);
  await page.click('#sitesAdd');
  await page.fill('#sitesAddInput', 'https://www.Example.com/path');
  await page.click('#sitesAddConfirm');
  await until('the site is stored', async () => (await readSync('customRules'))?.domains?.length === 1);
  assert.deepEqual((await readSync('customRules')).domains, [{ domain: 'example.com', overrides: {} }]);
  const row = page.locator('#sitesList > li[data-site="example.com"]');
  const choice = (kind, c) => row.locator(`.kind-choice[data-kind="${kind}"] button[data-action="${kind}:${c}"]`);
  assert.equal(await choice('analytics', 'inherit').getAttribute('aria-pressed'), 'true');
  await choice('analytics', 'allow').click();
  await until('analytics is allowed', async () => (await readSync('customRules')).domains[0].overrides.analytics === true);
  assert.equal(await row.locator('.kind-choice[data-kind="analytics"] .saved').textContent(), 'Saved');
  await choice('functional', 'delete').click();
  await choice('analytics', 'inherit').click();
  await until('only functional is set', async () => JSON.stringify((await readSync('customRules')).domains[0].overrides) === '{"functional":false}');
  assert.deepEqual(await row.locator('.tag.block').allTextContents(), ['Functional deleted']);
  await row.getByRole('button', { name: 'Done' }).click();
  assert.equal(await row.locator('.site-edit').count(), 0);
  await row.getByRole('button', { name: 'Remove' }).click();
  await until('the rule is gone', async () => (await readSync('customRules')).domains.length === 0);
});

test('sites-edit-not-saved: a choice that cannot be stored says so beside it and goes back', { timeout: 60000 }, async (t) => {
  t.after(() => removeSync('customRules'));
  await writeSync({ customRules: { domains: [{ domain: 'nosave.example', overrides: {} }], maxAgeDays: null, blockedPatterns: [] } });
  const page = await openSites(t);
  const row = page.locator('#sitesList > li[data-site="nosave.example"]');
  await row.getByRole('button', { name: 'Edit rules' }).click();
  await failWrites(page);
  await row.locator('button[data-action="analytics:allow"]').click();
  await page.waitForFunction((text) => document.querySelector('#sitesList > li[data-site="nosave.example"] .kind-choice[data-kind="analytics"] .saved').textContent === text, NOT_SAVED);
  assert.deepEqual(await row.locator('.kind-choice[data-kind="analytics"] button[aria-pressed="true"]').allTextContents(), ['As everywhere']);
});

test('sites-find-and-tabs: with 40 paused sites and one with rules, the list scrolls inside the card while Find and the tabs stay put, a tab narrows the list, Find filters, and the tab counts narrow', { timeout: 90000 }, async (t) => {
  const sites = Array.from({ length: 40 }, (_, i) => `site-${i}.test`);
  t.after(() => Promise.all([resume(sites), removeSync('customRules')]));
  await pause(sites);
  await writeSync({ customRules: { domains: [{ domain: 'rules-only.test', overrides: {} }], maxAgeDays: null, blockedPatterns: [] } });
  const page = await openSites(t);
  await page.setViewportSize({ width: 1280, height: 650 });
  await page.waitForFunction(() => document.querySelectorAll('#sitesList > li').length === 41);
  const tops = () => page.evaluate(() => ['sitesFind', 'sitesTabs'].map((id) => document.getElementById(id).getBoundingClientRect().top));
  const before = await tops();
  assert.equal(await page.locator('#card-sites .card-scroll').evaluate((el) => el.scrollHeight > el.clientHeight), true);
  await page.locator('#card-sites .card-scroll').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  assert.deepEqual(await tops(), before, 'Find and the tabs stay put');
  await page.click('#sitesTabs [data-tab="rules"]');
  await page.waitForFunction(() => document.querySelectorAll('#sitesList > li').length === 1);
  assert.deepEqual([await page.getAttribute('#sitesList > li', 'data-site'), await page.getAttribute('#sitesTabs [data-tab="rules"]', 'aria-pressed')], ['rules-only.test', 'true']);
  await page.click('#sitesTabs [data-tab="paused"]');
  await page.waitForFunction(() => document.querySelectorAll('#sitesList > li').length === 40);
  assert.equal(await page.locator('#sitesList > li[data-site="rules-only.test"]').count(), 0);
  await page.click('#sitesTabs [data-tab="all"]');
  await page.fill('#sitesFind', 'site-1');
  await page.waitForFunction(() => document.querySelectorAll('#sitesList > li').length === 11);
  assert.deepEqual(await page.locator('#sitesTabs button').allTextContents(), ['All 11', 'Paused 11', 'With rules 0', 'Banners left to you 0']);
  await page.fill('#sitesFind', 'nothing-here');
  assert.equal(await page.textContent('#sitesNoMatch'), 'No sites match.');
  assert.equal(await page.locator('#sitesEmpty').isVisible(), false);
});

test('sites-here: opened from a tab whose site is in the list, its row comes first, outlined, with "the tab you came from"', { timeout: 90000 }, async (t) => {
  t.after(() => resume(['zz-here.test', 'aa-other.test']));
  await pause(['aa-other.test']);
  const { tabId } = await openWebPage(t, 'zz-here.test');
  await asPopup({ type: 'PAUSE_SITE', tabId });
  const page = await openFullPageFrom(t, tabId, '');
  await page.click('#nav-sites');
  await page.waitForFunction(() => document.querySelector('#sitesList > li')?.dataset.site === 'zz-here.test');
  const first = page.locator('#sitesList > li').first();
  assert.deepEqual([await first.evaluate((li) => li.classList.contains('here')), await first.locator('small').textContent()], [true, 'the tab you came from']);
});

test('sites-empty: with no site, "No sites yet" and what shows here', { timeout: 60000 }, async (t) => {
  const page = await openSites(t);
  await page.waitForFunction(() => !document.getElementById('sitesEmpty').hidden);
  assert.match((await page.textContent('#sitesEmpty')).trim(), /^No sites yet/);
});

test('sites-unread: with no answer to the paused sites, Sites says so and still shows the per-site rules, which can be edited, and Add opens the new row', { timeout: 60000 }, async (t) => {
  t.after(() => Promise.all([handleAsUsual(), removeSync('customRules')]));
  await writeSync({ customRules: { domains: [{ domain: 'unread.example', overrides: {} }], maxAgeDays: null, blockedPatterns: [] } });
  await ctx.sw.evaluate(() => {
    self.__realHandle = self.__realHandle || CJMessages.handle;
    const real = self.__realHandle;
    CJMessages.handle = (msg, sender) => (msg?.type === 'GET_PAUSES' ? Promise.resolve(undefined) : real(msg, sender));
  });
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#sites');
  const row = page.locator('#sitesList > li[data-site="unread.example"]');
  await row.waitFor();
  assert.equal(await page.textContent('#sitesError'), 'The paused sites could not be read. Try again.');
  await row.getByRole('button', { name: 'Edit rules' }).click();
  await row.locator('button[data-action="analytics:allow"]').click();
  await until('analytics is allowed', async () => (await readSync('customRules')).domains[0].overrides.analytics === true);
  await page.click('#sitesAdd');
  await page.fill('#sitesAddInput', 'added.example');
  await page.click('#sitesAddConfirm');
  await page.locator('#sitesList > li[data-site="added.example"] .site-edit').waitFor();
  // A Remove that fails says so; one that then works brings the unread message back.
  const remove = (site) => page.locator(`#sitesList > li[data-site="${site}"]`).getByRole('button', { name: 'Remove' }).click();
  const saysError = (text) => page.waitForFunction((want) => document.getElementById('sitesError').textContent === want, text);
  await page.evaluate(() => { window.__set = chrome.storage.sync.set; chrome.storage.sync.set = () => Promise.reject(new Error('test: quota')); });
  await remove('added.example');
  await saysError(NOT_SAVED);
  await page.evaluate(() => { chrome.storage.sync.set = window.__set; });
  await remove('added.example');
  await saysError('The paused sites could not be read. Try again.');
  // With no rules left either, "No sites yet" would claim what is not known: the message stands alone.
  await remove('unread.example');
  await page.waitForFunction(() => document.querySelectorAll('#sitesList > li').length === 0);
  assert.deepEqual([await page.locator('#sitesEmpty').isVisible(), await page.locator('#sitesError').isVisible()], [false, true]);
  // Once a read works, the message goes and "No sites yet" shows.
  await handleAsUsual();
  await page.click('#nav-home');
  await page.click('#nav-sites');
  await page.locator('#sitesEmpty').waitFor();
  assert.equal(await page.textContent('#sitesError'), '');
});

test('help-fits: on a laptop (1280×650) Get in touch shows whole without a scroll; at any width no word reaches past its kind card', { timeout: 60000 }, async (t) => {
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#help');
  await page.setViewportSize({ width: 1280, height: 650 });
  await page.evaluate(() => document.fonts.ready);
  const at = await page.evaluate(() => {
    const scroller = document.querySelector('#card-help .card-scroll');
    return { contact: document.getElementById('part-contact').getBoundingClientRect().bottom, card: scroller.getBoundingClientRect().bottom };
  });
  assert.ok(at.contact <= at.card + 0.5, `Get in touch ends at ${at.contact}, the card at ${at.card}`);
  // Each card's text against the inside of its padding; and the cards in the first row.
  const cards = () => page.evaluate(() => {
    const all = [...document.querySelectorAll('#part-kinds .kind-card')];
    const past = all.filter((card) => {
      const range = document.createRange();
      range.selectNodeContents(card);
      const inside = card.getBoundingClientRect().right - parseFloat(getComputedStyle(card).paddingRight);
      return [...range.getClientRects()].some((r) => r.right > inside + 0.5);
    }).map((card) => card.querySelector('h3').textContent);
    return { past, row: all.filter((card) => card.offsetTop === all[0].offsetTop).length };
  });
  for (const [width, row] of [[1920, 3], [1280, 3], [1024, 2], [961, 2], [960, 3], [500, 3]]) {
    await page.setViewportSize({ width, height: 650 });
    assert.deepEqual(await cards(), { past: [], row }, `${width} px wide`);
  }
});

test('help: in two columns, the questions open one at a time and say what leaves the browser; one card per kind says what it is and whether it is kept; Contact us opens the form in a dialog; GitHub and the legal pages are linked', { timeout: 60000 }, async (t) => {
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#help');
  // The mockup's two columns: Questions on the left; Kinds of cookie, then Get in touch, on the right.
  assert.equal(await page.evaluate(() => {
    const [q, k, c] = ['part-questions', 'part-kinds', 'part-contact'].map((id) => document.getElementById(id).getBoundingClientRect());
    return k.left >= q.right && Math.abs(c.left - k.left) < 1 && c.top >= k.bottom;
  }), true, 'two columns');
  assert.deepEqual(await page.locator('#part-questions summary').allTextContents(), ['A site looks broken. What do I do?', 'Why are some cookies kept?',
    'Why did Cookie Jar pause a site by itself?', 'Does anything leave my browser?', 'What happens during a call or full screen?']);
  const open = () => page.locator('#part-questions details').evaluateAll((els) => els.map((el) => el.open));
  await page.click('#part-questions details:nth-of-type(1) summary');
  await page.click('#part-questions details:nth-of-type(2) summary');
  assert.deepEqual(await open(), [false, true, false, false, false]);
  await page.click('#part-questions details:nth-of-type(4) summary');
  assert.equal(await page.textContent('#part-questions details:nth-of-type(4) p'),
    "Cookie Jar sends nothing on its own. Your settings, rules and paused sites, and the sites where you answer banners yourself, are kept in Chrome's sync storage: with Chrome sync on, Chrome copies them to your Google account and your other devices. Everything else, statistics and history included, stays in this browser. Beyond that, only a message you send with Contact us, or a report you open on GitHub, leaves it.");
  assert.deepEqual(await page.locator('#part-kinds .kind-card').evaluateAll((els) => els.map((el) => [el.querySelector('h3').textContent, el.querySelector('p').textContent, el.querySelector('.kind-default').textContent])),
    [['Necessary', 'Sign-in and security.', 'Always kept'], ['Session', 'Gone when you close the browser.', 'Always kept'], ['Authentication', 'Keeps you signed in.', 'Always kept'],
      ['Tracking', 'Follows you across sites.', 'Deleted by default'], ['Advertising', 'Picks and measures ads.', 'Deleted by default'], ['Analytics', 'How people use a site.', 'Deleted by default'],
      ['Functional', 'Your choices on a site.', 'Kept by default'], ['Third-party', 'Set by a site other than the one you are on.', 'Kept by default'], ['Unknown', 'Purpose not recognised.', 'Kept by default']]);
  await page.click('#helpContact');
  await page.waitForFunction(() => document.getElementById('contactDialog').matches(':modal'));
  assert.equal(await page.locator('#contactDialog #recaptchaCheck').count(), 1);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('contactDialog').open && document.activeElement?.id === 'helpContact');
  assert.match(await page.getAttribute('#helpGitHub', 'href'), /^https:\/\/github\.com\/[^/]+\/cookie-jar$/);
  // Help's own links to the legal pages (the list's foot is hidden in a narrow window).
  await page.click('#part-contact a[href="#terms"]');
  await page.waitForFunction(() => !document.getElementById('section-terms').hidden);
  await page.click('#nav-help');
  await page.click('#part-contact a[href="#privacy"]');
  await page.waitForFunction(() => !document.getElementById('section-privacy').hidden);
  await page.click('#card-privacy a.legal-link');
  await page.waitForFunction(() => document.getElementById('contactDialog').open);
  // #help/kinds scrolls Kinds as near the top of the card as it can go: to the top, or to the
  // card's end when the card cannot scroll that far (in two columns Kinds starts at the grid's
  // top, beside Questions).
  const kinds = await openExtensionPage(t, 'fullpage/fullpage.html#help/kinds');
  await kinds.waitForFunction(() => {
    const scroller = document.querySelector('#card-help .card-scroll');
    return Math.abs(document.getElementById('part-kinds').getBoundingClientRect().top - scroller.getBoundingClientRect().top) < 4
      || scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
  });
});

test('help-report-no-draft: "Send privately" with no draft kept opens the contact form empty on Help, but not once Help has been left', { timeout: 60000 }, async (t) => {
  t.after(handleAsUsual);
  // No draft: the worker has none (none was kept, or it was taken before a reload).
  await ctx.sw.evaluate(() => CJReport.takeDraft());
  const page = await openExtensionPage(t, 'fullpage/fullpage.html?panel=contact&report=1');
  await page.waitForFunction(() => document.getElementById('contactDialog').open);
  assert.deepEqual(await page.evaluate(() => [document.getElementById('cfSubject').value, document.getElementById('cfMessage').value]), ['', '']);
  assert.equal(await page.evaluate(() => !document.getElementById('section-help').hidden), true);
  // The worker answers late; the person has gone to Home by then.
  await ctx.sw.evaluate(() => {
    self.__realHandle = self.__realHandle || CJMessages.handle;
    const real = self.__realHandle;
    CJMessages.handle = (msg, sender) => (msg?.type === 'TAKE_REPORT_DRAFT' ? new Promise((resolve) => setTimeout(() => resolve(real(msg, sender)), 1500)) : real(msg, sender));
  });
  const late = await openExtensionPage(t, 'fullpage/fullpage.html?panel=contact&report=1');
  await late.click('#nav-home');
  await sleep(2500);
  assert.equal(await late.evaluate(() => document.getElementById('contactDialog').open), false, 'not opened over Home');
});

test('help-contact-missing: Send with a field empty or the robot box unticked says what is missing beside Send and focuses the first of it; the next Send clears it', { timeout: 60000 }, async (t) => {
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#help');
  // Nothing goes out in this test: the form's send is answered in the page.
  await page.route('https://formspree.io/**', (route) => route.fulfill({ status: 200, body: '{}', contentType: 'application/json' }));
  await page.evaluate(() => { window.fetch = async () => new Response('{}', { status: 200 }); });
  await page.click('#helpContact');
  await page.waitForFunction(() => document.getElementById('contactDialog').open);
  const MISSING = 'Fill in every field and tick "I\'m not a robot" first.';
  await page.click('#contactSubmit');
  assert.deepEqual(await page.evaluate(() => [document.getElementById('contactMissing').textContent, document.getElementById('contactMissing').hidden,
    document.getElementById('contactMissing').getAttribute('role'), document.activeElement.id]), [MISSING, false, 'alert', 'cfName']);
  await page.fill('#cfName', 'A');
  await page.fill('#cfEmail', 'a@example.com');
  await page.fill('#cfSubject', 'Hello');
  await page.fill('#cfMessage', 'Hi');
  await page.click('#contactSubmit');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'recaptchaCheck', 'the robot box, the first missing');
  await page.click('#recaptchaCheck');
  await page.click('#contactSubmit');
  assert.equal(await page.locator('#contactMissing').isHidden(), true);
});

test('help-kept-answer: "Why are some cookies kept?" names the kinds Settings lets you choose, and the ones kept unless an extra rule deletes them', { timeout: 60000 }, async (t) => {
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#help');
  assert.equal(await page.textContent('#part-questions details:nth-of-type(2) p'),
    'Cookies that keep you signed in, keep a site secure or remember your choices are kept, so sites keep working. Necessary, session and sign-in cookies are always kept. Settings > Cookie kinds lets you choose tracking, advertising, analytics and functional cookies; third-party and unknown cookies are kept unless an extra rule deletes them.');
});

test('forget-history: Forget asks first and says what it cleared and kept; all stats, diagnostics and automatic pauses are gone, and the person\'s own pause remains', { timeout: 90000 }, async (t) => {
  t.after(() => resume(['kept.test', 'forgot.test']));
  // Cookie Jar deletes the trackers of a page: its stats, category counts included, and the
  // tab's diagnostics are stored. The tab stays open, so its diagnostics are kept.
  const trackers = await ctx.context.newPage();
  t.after(() => trackers.close());
  await trackers.goto(server.url('forgot.test', '/trackers.html'));
  const tabId = await tabIdOf(ctx.sw, trackers);
  await until('the stats and the tab\'s diagnostics of forgot.test are stored', async () => {
    const [stats, diagnostics] = await Promise.all([readLocal('stats'), readSession('diagnostics')]);
    return Boolean(stats?.today?.bySite?.['forgot.test']) && Boolean(diagnostics?.[tabId]?.names?.length);
  }, 20000);
  assert.ok(Object.values((await readLocal('stats')).days).some((day) => Object.keys(day.byCategory).length > 0), 'the stats count by category');
  // An automatic pause, and the person's own.
  const now = Date.now();
  await writeLocal({ autoPauses: { 'forgot.test': { standDown: { reason: 'auto-reloads', since: now, until: now + WEEK } } } });
  await pause(['kept.test']);
  const page = await openSites(t);
  await Promise.all([pausedRow(page, 'forgot.test').waitFor(), pausedRow(page, 'kept.test').waitFor()]);
  await page.click('#nav-settings');
  // The result's live region is rendered while empty, so that what it then says is announced.
  assert.deepEqual(await page.evaluate(() => {
    const el = document.getElementById('fpForgetStatus');
    return [el.textContent, el.getAttribute('role'), getComputedStyle(el).display];
  }), ['', 'status', 'block'], 'the empty status is rendered');

  await page.click('#fpForget');
  assert.equal(await page.textContent('#askText'), "Forget Cookie Jar's history? Its statistics, diagnostics, automatic pauses and answered-banner records are cleared. Your paused sites, your rules and the sites where you answer banners yourself are kept.");
  assert.deepEqual(await page.locator('#askButtons button').allTextContents(), ['Forget', 'Cancel']);
  // Escape first: it forgets nothing.
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('askSheet').open);
  await sleep(300);
  assert.ok((await readLocal('stats')).today.bySite['forgot.test'], 'Escape forgets nothing: the stats stay');
  assert.ok((await readLocal('autoPauses'))['forgot.test'], 'Escape forgets nothing: the automatic pause stays');
  assert.equal(await page.textContent('#fpForgetStatus'), '', 'Escape forgets nothing');

  await page.click('#fpForget');
  await page.click('#askButtons button:has-text("Forget")');
  const status = page.locator('#fpForgetStatus');
  await page.waitForFunction(() => document.getElementById('fpForgetStatus').textContent !== '');
  assert.equal(await status.textContent(),
    'Cleared statistics, diagnostics, automatic pauses and answered-banner records. Kept your paused sites, your rules and the sites where you answer banners yourself.');
  await page.click('#nav-sites');
  await pausedRow(page, 'forgot.test').waitFor({ state: 'detached' });
  assert.equal(await pausedRow(page, 'kept.test').count(), 1, 'the person\'s pause still shows');

  // Gone, and still gone once every write that was waiting would have come.
  for (const wait of [0, 10000]) {
    await sleep(wait);
    assert.deepEqual({
      stats: await readLocal('stats'),
      incognitoStats: await readSession('incognitoStats'),
      diagnostics: await readSession('diagnostics'),
      autoPauses: await readLocal('autoPauses'),
      breakage: await readLocal('breakage'),
    }, { stats: undefined, incognitoStats: undefined, diagnostics: undefined, autoPauses: undefined, breakage: undefined }, `after ${wait} ms`);
  }
  assert.ok((await pausedSites()).includes('kept.test'), 'the person\'s own pause remains');
});

// ── This site (spec 5.4; stories H3, H8) ──────────────

const BANNERS_OFF = 'Banners left to you on all sites';
const TRACKERS_OFF = 'Trackers are not deleted on any site (your settings)';
const CLOSED = 'The tab you came from is closed.';
const INCOGNITO = "The tab you came from is in an incognito window. What Cookie Jar does there shows only in that window's popup.";
const UNREAD = 'This site could not be read. Try again.';
const CLEAR = "Clear this site's cookies and reload (signs you out)";
// A site of 63 characters.
const LONG = `${'s'.repeat(63 - '.test'.length)}.test`;

// The full page as More opens it: from the tab, at This site.
const openSiteView = (t, fromTabId) => openFullPageFrom(t, fromTabId, '&panel=site');
// The preferences in force, with over in place of their own fields.
const setPrefs = (over) => ctx.sw.evaluate(async (o) => {
  const { preferences } = await chrome.storage.sync.get('preferences');
  await chrome.storage.sync.set({ preferences: { ...CookiePrefs.mergePrefs(preferences), ...o } });
}, over);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// The regular store's automatic pauses, by site and kind, as the worker reads them.
const autoPausesOf = () => ctx.sw.evaluate(() => CJBreakage.autoPauses(false));
// An automatic pause of site for reason, from a second ago for a week, stored as CJBreakage
// stores one (as popup.spec.js's autoPause does); resolves once the worker reads it.
// RESUME_SITE ends it.
async function autoPause(site, reason) {
  const kind = ['auto-reloads', 'auto-redirect-loop'].includes(reason) ? 'standDown' : 'banners';
  await ctx.sw.evaluate(async ([s, r, k]) => {
    const now = CJState.now();
    const { autoPauses = {} } = await chrome.storage.local.get('autoPauses');
    await chrome.storage.local.set({ autoPauses: { ...autoPauses, [s]: { ...autoPauses[s], [k]: { reason: r, since: now - 1000, until: now + 7 * 86400000 } } } });
  }, [site, reason, kind]);
  await until(`${site}'s automatic pause is read`, async () => Boolean((await autoPausesOf())[site]?.[kind]));
}

// The sites the tab's frames show, other than its own host, sorted.
const frameSites = (tabId, host) => ctx.sw.evaluate(async ([id, h]) => (await chrome.webNavigation.getAllFrames({ tabId: id }))
  .map((frame) => new URL(frame.url).hostname).filter((name) => name !== h).sort(), [tabId, host]);

// From now on the worker notes the tab of each GET_SITE_STATUS it gets (statusAsks), and,
// with answer false, gives it no answer, as a handler that fails does. handleAsUsual()
// undoes it.
const watchSiteStatus = ({ answer = true } = {}) => ctx.sw.evaluate((ans) => {
  self.__realHandle = self.__realHandle || CJMessages.handle;
  const real = self.__realHandle;
  self.__statusAsks = [];
  CJMessages.handle = (msg, sender) => {
    if (!msg || msg.type !== 'GET_SITE_STATUS') return real(msg, sender);
    self.__statusAsks.push(msg.tabId);
    return ans ? real(msg, sender) : Promise.resolve(undefined);
  };
}, answer);
const statusAsks = () => ctx.sw.evaluate(() => self.__statusAsks || []);
const handleAsUsual = () => ctx.sw.evaluate(() => {
  if (self.__realHandle) CJMessages.handle = self.__realHandle;
  delete self.__realHandle;
  delete self.__statusAsks;
});

// The This site card as it shows: its heading; its message ('' while hidden); its lists of
// lines (the reasons, Your settings' lines and the notes), each line as its text and its
// buttons' labels; and Your settings' heading, null when it does not show.
const siteCardOf = (page) => page.evaluate(() => {
  const view = document.getElementById('siteView');
  const lines = (list) => [...(list ? list.querySelectorAll(':scope > li.site-line') : [])]
    .map((li) => [li.querySelector('.site-text').textContent, [...li.querySelectorAll('button.site-action')].map((b) => b.textContent)]);
  const message = document.getElementById('siteMessage');
  return {
    heading: document.getElementById('siteHeading').textContent,
    message: message.hidden ? '' : message.textContent,
    reasons: lines(view.querySelector(':scope > ul.site-lines:not(.site-settings, .site-notes)')),
    yourSettings: view.querySelector(':scope > h3.site-subheading')?.textContent ?? null,
    settings: lines(view.querySelector(':scope > ul.site-settings')),
    notes: lines(view.querySelector(':scope > ul.site-notes')),
  };
});

// Resolves with the card (siteCardOf) once check(card) is true; after timeout ms, an error
// naming what, with the card as it showed.
async function untilCard(page, what, check, timeout = 10000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const card = await siteCardOf(page);
    if (check(card)) return card;
    if (Date.now() >= deadline) throw new Error(`Timed out after ${timeout} ms waiting until ${what}; the card shows ${JSON.stringify(card)}`);
    await sleep(50);
  }
}

// The card's buttons, each by its key and its label, and those not described by their
// line's text.
const buttonsOf = (page) => page.evaluate(() => {
  const buttons = [...document.querySelectorAll('#siteView button.site-action')];
  return {
    keys: buttons.map((b) => [b.dataset.key, b.textContent]),
    undescribed: buttons.filter((b) => !b.getAttribute('aria-describedby')
      || document.getElementById(b.getAttribute('aria-describedby')) !== b.closest('li.site-line').querySelector('.site-text')).map((b) => b.textContent),
  };
});

// The result line's text, once it is text.
const waitForResult = (page, text) => page.waitForFunction((expected) => document.getElementById('siteResult').textContent === expected, text);

test('fullpage-site-shows: opened from a tab, This site is Home\'s first card, with every reason and all its buttons, Your settings, and every note; panel=site focuses its heading', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([resume(['loop.test', LONG]), resetPrefs()]));
  await setPrefs({ autoApply: false, autoConsent: { enabled: false } });
  // Paused by the person, and automatically for a redirect loop; its frames show two other sites.
  const { tabId } = await openWebPage(t, 'loop.test', '/spread.html');
  await until('both frames show', async () => same(await frameSites(tabId, 'loop.test'), ['ads.test', 'tracker.test']));
  await asPopup({ type: 'PAUSE_SITE', tabId });
  await autoPause('loop.test', 'auto-redirect-loop');

  const page = await openSiteView(t, tabId);
  const card = await untilCard(page, 'the card shows loop.test', (c) => c.heading === 'This site: loop.test' && c.notes.length === 1);
  const note = card.notes[0][0];
  assert.deepEqual(note.replace(/^Also holding: /, '').split(', ').sort(), ['ads.test', 'tracker.test'], note);
  assert.deepEqual(card, {
    heading: 'This site: loop.test',
    message: '',
    reasons: [
      ['Paused on loop.test', ['Resume']],
      ['This site broke while Cookie Jar was on: site kept redirecting', ['Turn back on', CLEAR]],
    ],
    yourSettings: 'Your settings',
    settings: [[BANNERS_OFF, ['Turn on']], [TRACKERS_OFF, ['Turn on']]],
    notes: [[note, []]],
  });
  assert.deepEqual(await buttonsOf(page), {
    keys: [['paused-by-you:resume', 'Resume'], ['auto-redirect-loop:turn-back-on', 'Turn back on'], ['auto-redirect-loop:clear-and-reload', CLEAR],
      ['banners-off-by-you:banners-on', 'Turn on'], ['cookies-off-by-you:turn-on', 'Turn on']],
    undescribed: [],
  });
  // Home's first card, shown, with focus on its heading.
  assert.deepEqual(await page.evaluate(() => ({
    first: document.querySelector('#card-home .home-grid').firstElementChild.id,
    home: !document.getElementById('section-home').hidden,
    shown: document.getElementById('siteCard').getClientRects().length > 0,
    focused: document.activeElement.id,
  })), { first: 'siteCard', home: true, shown: true, focused: 'siteHeading' });

  // As tall as what it says: beside the taller boxes, not stretched to them; full width when stacked.
  const heights = await page.evaluate(() => ['#siteCard', '.home-side'].map((s) => document.querySelector(s).getBoundingClientRect().height));
  const content = await page.evaluate(() => {
    const card = document.getElementById('siteCard');
    const shown = [...card.children].filter((el) => el.getClientRects().length);
    return shown.at(-1).getBoundingClientRect().bottom - card.getBoundingClientRect().top;
  });
  assert.ok(heights[0] - content < 40, `the card is ${heights[0]} high for ${content} of content, beside ${heights[1]}`);

  // A site of 63 characters, at 400 px wide: the heading wraps, and nothing in the card
  // reaches past its right edge.
  const { tabId: longTab } = await openWebPage(t, LONG, '/spread.html');
  await until('both frames show', async () => same(await frameSites(longTab, LONG), ['ads.test', 'tracker.test']));
  await asPopup({ type: 'PAUSE_SITE', tabId: longTab });
  await autoPause(LONG, 'auto-redirect-loop');
  const long = await openSiteView(t, longTab);
  await long.setViewportSize({ width: 400, height: 900 });
  await untilCard(long, `the card shows ${LONG}`, (c) => c.heading === `This site: ${LONG}` && c.reasons.length === 2 && c.notes.length === 1);
  const fit = await long.evaluate(() => {
    const card = document.getElementById('siteCard');
    const right = card.getBoundingClientRect().right;
    const range = document.createRange();
    range.selectNodeContents(document.getElementById('siteHeading'));
    const headingLines = new Set([...range.getClientRects()].map((box) => Math.round(box.top))).size;
    const past = [...card.querySelectorAll('*')].filter((el) => el.getBoundingClientRect().right > right + 0.5).map((el) => el.id || el.className);
    const texts = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
    for (let node = texts.nextNode(); node; node = texts.nextNode()) {
      range.selectNodeContents(node);
      if ([...range.getClientRects()].some((box) => box.right > right + 0.5)) past.push(`"${node.textContent.slice(0, 30)}"`);
    }
    return { headingLines, past };
  });
  assert.ok(fit.headingLines > 1, `the heading is on ${fit.headingLines} line`);
  assert.deepEqual(fit.past, [], 'nothing reaches past the card');
});

test("fullpage-site-actions: Clear this site's cookies signs the site out and reloads its tab, and Resume ends the pauses; the card says what still applies", { timeout: 90000 }, async (t) => {
  t.after(() => resume(['loop.test']));
  const { page: site, tabId } = await openWebPage(t, 'loop.test');
  await asPopup({ type: 'PAUSE_SITE', tabId });
  await autoPause('loop.test', 'auto-redirect-loop');
  // The site's sign-in, as its own page sets it; Cookie Jar keeps it while the site is paused.
  await site.evaluate(() => {
    document.cookie = 'session=signed-in; path=/; max-age=3600';
    window.__loaded = 'before';
  });
  const page = await openSiteView(t, tabId);
  await untilCard(page, 'both reasons show', (c) => c.reasons.length === 2);

  const reloaded = site.waitForEvent('load');
  await page.locator('#siteCard').getByRole('button', { name: CLEAR }).click();
  await reloaded;
  assert.equal(await site.evaluate(() => window.__loaded), undefined, 'the tab reloaded');
  assert.equal(await site.evaluate(() => document.cookie), '', 'the site is signed out');
  await waitForResult(page, 'Done. Still applies: Paused on loop.test; This site broke while Cookie Jar was on: site kept redirecting');
  assert.ok((await autoPausesOf())['loop.test']?.standDown, 'the automatic pause stays');

  await page.locator('#siteCard').getByRole('button', { name: 'Resume' }).click();
  await waitForResult(page, 'Done.');
  await untilCard(page, 'Active here shows', (c) => same(c.reasons, [['Active here', []]]));
  assert.equal((await pausedSites()).includes('loop.test'), false, 'the person\'s pause is gone');
  assert.equal((await autoPausesOf())['loop.test'], undefined, 'the automatic pause is gone');
});

const resultOf = (page) => page.evaluate(() => document.getElementById('siteResult').textContent);

test('fullpage-site-result: a result stays while the card draws what its action left, and goes once the card draws anything else', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([resume(['result.test']), resetPrefs()]));
  await setPrefs({ autoConsent: { enabled: false } });
  const { tabId } = await openWebPage(t, 'result.test');
  await asPopup({ type: 'PAUSE_SITE', tabId });
  const page = await openSiteView(t, tabId);
  await untilCard(page, 'the pause shows', (c) => same(c.reasons, [['Paused on result.test', ['Resume']]]));

  await page.locator('#siteCard').getByRole('button', { name: 'Resume' }).click();
  await waitForResult(page, 'Done.');
  await untilCard(page, 'Active here shows', (c) => same(c.reasons, [['Active here', []]]));
  // The card draws again for the action's own change (the stored pause it follows, after
  // 200 ms): what it draws is the same, so the result stays.
  await sleep(1000);
  assert.equal(await resultOf(page), 'Done.');

  // A later change the card shows (Apply automatically off, from elsewhere): the result goes.
  await setPrefs({ autoApply: false });
  await untilCard(page, 'the trackers line shows', (c) => same(c.settings.map(([text]) => text), [BANNERS_OFF, TRACKERS_OFF]));
  assert.equal(await resultOf(page), '', 'the result went with the change');

  // So does an action's result once the card is about another page of another site.
  await page.locator('#siteView .site-settings .site-line', { hasText: TRACKERS_OFF }).getByRole('button', { name: 'Turn on' }).click();
  await waitForResult(page, 'Done.');
  await ctx.sw.evaluate(async ([id, url]) => { await chrome.tabs.update(id, { url }); }, [tabId, server.url('other.test', '/plain.html')]);
  await untilCard(page, 'the card shows other.test', (c) => c.heading === 'This site: other.test');
  assert.equal(await resultOf(page), '');
});

// From now on the worker counts the messages of type it is sent, and answers each 500 ms
// late, so that a second click comes while the first one's action runs. Undone when the
// test ends. Gives a read of the count.
async function countSlowly(t, type) {
  await ctx.sw.evaluate((kind) => {
    self.__slowHandle = self.__slowHandle || CJMessages.handle;
    const real = self.__slowHandle;
    self.__slowCount = 0;
    CJMessages.handle = async (msg, sender) => {
      if (msg && msg.type === kind) {
        self.__slowCount += 1;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      return real(msg, sender);
    };
  }, type);
  t.after(() => ctx.sw.evaluate(() => {
    if (self.__slowHandle) CJMessages.handle = self.__slowHandle;
    delete self.__slowHandle;
    delete self.__slowCount;
  }));
  return () => ctx.sw.evaluate(() => self.__slowCount);
}

test('fullpage-site-busy: a second click while a button\'s action runs does nothing: its message goes once, and the result says what that action did', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([resume(['busy.test']), resetPrefs()]));
  await setPrefs({ autoConsent: { enabled: false } });
  const { tabId } = await openWebPage(t, 'busy.test');
  await asPopup({ type: 'PAUSE_SITE', tabId });
  const page = await openSiteView(t, tabId);
  await untilCard(page, 'the pause shows', (c) => same(c.reasons, [['Paused on busy.test', ['Resume']]]));
  const resumes = await countSlowly(t, 'RESUME_SITE');

  const button = page.locator('#siteCard').getByRole('button', { name: 'Resume' });
  await button.dblclick();
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Resume', 'focus stays on the button');
  await waitForResult(page, 'Done.');
  await untilCard(page, 'Active here shows', (c) => same(c.reasons, [['Active here', []]]));
  assert.equal(await resumes(), 1, 'one Resume message');
  await sleep(1000);
  assert.equal(await resumes(), 1, 'still one');
  assert.equal(await resultOf(page), 'Done.');
});

test("fullpage-site-settings: each Turn on writes what the popup's switch, or its Turn on, writes", { timeout: 90000 }, async (t) => {
  t.after(resetPrefs);
  await setPrefs({ autoApply: false, autoConsent: { enabled: false } });
  const { tabId } = await openWebPage(t, 'settings.test');
  const page = await openSiteView(t, tabId);
  await untilCard(page, 'both settings lines show', (c) => same(c.settings, [[BANNERS_OFF, ['Turn on']], [TRACKERS_OFF, ['Turn on']]]));
  const turnOn = (text) => page.locator('#siteView .site-settings .site-line', { hasText: text }).getByRole('button', { name: 'Turn on' });

  // The banners line's: what the banners switch writes.
  await turnOn(BANNERS_OFF).click();
  await until('auto-reject is on', async () => (await readSync('preferences')).autoConsent.enabled === true);
  await waitForResult(page, 'Done.');
  await untilCard(page, 'the banners line goes', (c) => same(c.settings, [[TRACKERS_OFF, ['Turn on']]]));

  // The trackers line's, with Apply automatically off: it turns that on, as the popup's Turn on does.
  await turnOn(TRACKERS_OFF).click();
  await until('Apply automatically is on', async () => (await readSync('preferences')).autoApply === true);
  await untilCard(page, 'Your settings goes', (c) => c.yourSettings === null && c.settings.length === 0);

  // With Apply automatically on and the trackers row off: what the trackers switch writes.
  await page.evaluate(() => CookieJarSettings.write('sync', 'preferences', (prefs) => CookieJarRows.withChange('trackers', false, prefs)));
  await untilCard(page, 'the trackers line shows again', (c) => same(c.settings, [[TRACKERS_OFF, ['Turn on']]]));
  await turnOn(TRACKERS_OFF).click();
  await until('the trackers row is on', () => page.evaluate(async () => CookieJarRows.stateOf('trackers', await CookieJarSettings.read('sync', 'preferences')) === 'on'));
  assert.equal((await readSync('preferences')).autoApply, true);

  // A write that fails says so, and writes nothing.
  await setPrefs({ autoConsent: { enabled: false } });
  await untilCard(page, 'the banners line shows again', (c) => same(c.settings, [[BANNERS_OFF, ['Turn on']]]));
  await failWrites(page);
  await turnOn(BANNERS_OFF).click();
  await waitForResult(page, NOT_SAVED);
  assert.equal((await readSync('preferences')).autoConsent.enabled, false, 'nothing was written');
});

test('fullpage-site-states: a closed tab, an incognito tab and a page off the web show what they can, and Your settings still shows', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([handleAsUsual(), resetPrefs()]));
  await setPrefs({ autoConsent: { enabled: false } });
  const onlyBanners = { yourSettings: 'Your settings', settings: [[BANNERS_OFF, ['Turn on']]], notes: [] };

  // Closed: the tab is gone before the full page opens.
  const { page: gone, tabId: goneTab } = await openWebPage(t, 'closed.test');
  await gone.close();
  await until('the tab is gone', async () => (await tabOf(goneTab)) === null);
  const closed = await openExtensionPage(t, `fullpage/fullpage.html?from=${goneTab}&panel=site`);
  assert.deepEqual(await untilCard(closed, 'the card says the tab is closed', (c) => c.message === CLOSED),
    { heading: 'This site', message: CLOSED, reasons: [], ...onlyBanners });

  // Off the web: Cookie Jar does not run on the page, which names no site.
  const tab = await ctx.sw.evaluate(() => chrome.tabs.create({ url: 'chrome://version', active: true }));
  t.after(() => ctx.sw.evaluate((id) => chrome.tabs.remove(id).catch(() => {}), tab.id));
  const offWeb = await openSiteView(t, tab.id);
  assert.deepEqual(await untilCard(offWeb, 'the card shows the tab', (c) => c.heading === 'This tab'),
    { heading: 'This tab', message: '', reasons: [["Cookie Jar doesn't run on this page", []]], ...onlyBanners });

  // Incognito (Chrome reports the tab so to the full page): of the tab, only that is read;
  // the worker is asked nothing about it, and nothing in the card names its site, a change
  // the card follows included.
  const { tabId: incognitoTab } = await openWebPage(t, 'incog.test');
  await watchSiteStatus();
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(10000);
  await page.addInitScript((id) => {
    const get = chrome.tabs.get.bind(chrome.tabs);
    window.__tabReads = [];
    chrome.tabs.get = async (tabId, ...rest) => {
      const real = await get(tabId, ...rest);
      if (tabId !== id) return real;
      return new Proxy({ ...real, incognito: true }, {
        get(target, key) {
          window.__tabReads.push(String(key));
          return Reflect.get(target, key);
        },
      });
    };
  }, incognitoTab);
  await page.goto(`chrome-extension://${ctx.extensionId}/fullpage/fullpage.html?from=${incognitoTab}&panel=site`);
  assert.deepEqual(await untilCard(page, 'the card says the tab is incognito', (c) => c.message === INCOGNITO),
    { heading: 'This site', message: INCOGNITO, reasons: [], ...onlyBanners });
  await setPrefs({ autoApply: false });
  await untilCard(page, 'Your settings shows both lines', (c) => c.settings.length === 2);
  assert.equal((await page.locator('#siteCard').evaluate((el) => el.outerHTML)).includes('incog.test'), false, 'nothing names the site');
  assert.deepEqual((await statusAsks()).filter((id) => id === incognitoTab), [], 'no GET_SITE_STATUS for the tab');
  assert.deepEqual([...new Set((await page.evaluate(() => window.__tabReads)).filter((key) => key !== 'then'))], ['incognito'],
    'of the tab, only incognito is read');
});

test('home-no-tab: opened with no tab, Home has no This site box and no Back; Today and On every site take its space; the old cookie lessons are gone', { timeout: 60000 }, async (t) => {
  t.after(handleAsUsual);
  await watchSiteStatus();
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  await sleep(500);
  assert.deepEqual([await page.locator('#siteCard').isVisible(), await page.locator('#btnBack').isVisible()], [false, false]);
  assert.deepEqual(await statusAsks(), [], 'it asks about no tab');
  assert.deepEqual([await page.locator('#homeToday').isVisible(), await page.locator('#homeEvery').isVisible()], [true, true]);
  const text = await page.textContent('#card-home');
  assert.ok(!text.includes('Tailor your cookies!') && !text.includes('Safe vs. Unsafe Cookies'));
});

test('home-welcome: the welcome shows on the first visit only: it is stored as shown when it appears and stays until Got it, which hides it; a reload without Got it does not show it again', { timeout: 60000 }, async (t) => {
  t.after(() => ctx.sw.evaluate(() => chrome.storage.local.set({ notices: { firstOpen: 'shown', welcome: 'shown' } })));
  await ctx.sw.evaluate(() => chrome.storage.local.set({ notices: { firstOpen: 'shown' } }));
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  await page.locator('#welcome').waitFor();
  assert.equal(await page.textContent('#welcome b'), 'Welcome to Cookie Jar.');
  await until('the welcome is stored as shown', async () => (await readLocal('notices'))?.welcome === 'shown');
  assert.equal((await readLocal('notices')).firstOpen, 'shown', "the popup's notice is kept");
  assert.equal(await page.locator('#welcome').isVisible(), true, 'it stays on this page until Got it');
  await page.reload();
  await sleep(500);
  assert.equal(await page.locator('#welcome').isVisible(), false, 'a later visit does not show it, though Got it was not pressed');
  // A first visit again: Got it hides it and puts focus on the heading.
  await ctx.sw.evaluate(() => chrome.storage.local.set({ notices: { firstOpen: 'shown' } }));
  await page.reload();
  await page.locator('#welcome').waitFor();
  await page.click('#welcomeDone');
  await page.locator('#welcome').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.activeElement.id), 'heading-home');
});

test('home-welcome-elsewhere: a first visit that starts in Settings stores no welcome; the welcome shows once Home does, and only then is stored as shown', { timeout: 60000 }, async (t) => {
  t.after(() => ctx.sw.evaluate(() => chrome.storage.local.set({ notices: { firstOpen: 'shown', welcome: 'shown' } })));
  await ctx.sw.evaluate(() => chrome.storage.local.set({ notices: { firstOpen: 'shown' } }));
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings');
  await page.waitForFunction(() => !document.getElementById('section-settings').hidden);
  await sleep(800);
  assert.equal((await readLocal('notices')).welcome, undefined, 'not seen in Settings');
  await page.click('#nav-home');
  await page.locator('#welcome').waitFor();
  await until('the welcome is stored as shown', async () => (await readLocal('notices'))?.welcome === 'shown');
  assert.equal((await readLocal('notices')).firstOpen, 'shown');
});

test("home-boxes: Today's counts, read again when the page is shown again; the three switches' states; how many sites are treated differently; the links to Sites and Statistics", { timeout: 60000 }, async (t) => {
  t.after(() => Promise.all([resetPrefs(), removeSync('customRules'), resume(['treated.test'])]));
  await resetPrefs();
  await ctx.sw.evaluate(() => {
    const now = Date.now();
    const d = new Date(now);
    let s = CookieJarStats.addAll(CookieJarStats.empty(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 3, 12).getTime()),
      Array.from({ length: 347 }, () => ({ category: 'tracking' })), new Date(d.getFullYear(), d.getMonth(), d.getDate() - 3, 12).getTime());
    for (const [site, n] of [['a.example', 40], ['b.example', 20], ['c.example', 5]]) s = CookieJarStats.addAll(s, Array.from({ length: n }, () => ({ category: 'tracking', site })), now);
    return chrome.storage.local.set({ stats: s });
  });
  await pause(['treated.test']);
  await writeSync({ customRules: { domains: [{ domain: 'rules.test', overrides: {} }], maxAgeDays: null, blockedPatterns: [] } });
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  await page.waitForFunction(() => document.getElementById('homeTreated').textContent === '2 sites treated differently');
  assert.deepEqual([await page.textContent('#homeBlocked'), await page.textContent('#homeSitesToday'), await page.textContent('#homeWeek')],
    ['65 cookies blocked', '3 sites today', '412 in the last 7 days']);
  // Review Focus 1: coming back to the page shows what is stored now.
  await ctx.sw.evaluate(async () => {
    const { stats } = await chrome.storage.local.get('stats');
    await chrome.storage.local.set({ stats: CookieJarStats.addAll(stats, Array.from({ length: 5 }, () => ({ category: 'tracking', site: 'd.example' })), Date.now()) });
  });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForFunction(() => ['homeBlocked', 'homeSitesToday', 'homeWeek'].map((id) => document.getElementById(id).textContent).join('|') === '70 cookies blocked|4 sites today|417 in the last 7 days');
  assert.deepEqual(await page.locator('#homeEvery .sw-row .st').allTextContents(), ['On', 'On', 'On']);
  await setPrefs({ autoApply: false });
  await page.waitForFunction(() => document.querySelectorAll('#homeEvery .sw-row .note:not([hidden])').length === 2);
  await page.click('#homeTreated');
  assert.equal(new URL(page.url()).hash, '#sites');
  await page.click('#nav-home');
  await page.getByRole('link', { name: 'See Statistics' }).click();
  await page.waitForFunction(() => !document.getElementById('section-statistics').hidden);
  assert.match(new URL(page.url()).hash, /^#statistics/);
});

test("home-mixed: a switch whose kinds disagree says Mixed in a neutral chip, neither On's green nor Off's", { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  const defaults = await defaultPrefs();
  await writeSync({ preferences: { ...defaults, mode: 'advanced', categories: { ...defaults.categories, analytics: true } } });
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  const chip = page.locator('#homeEvery .sw-row[data-row="trackers"] .st');
  await page.waitForFunction(() => document.querySelector('#homeEvery .sw-row[data-row="trackers"] .st').textContent === 'Mixed');
  const look = (el) => { const s = getComputedStyle(el); return [s.backgroundColor, s.color]; };
  const on = await page.locator('#homeEvery .sw-row[data-row="banners"] .st').evaluate(look);
  const [mixed, classes] = await Promise.all([chip.evaluate(look), chip.evaluate((el) => [...el.classList])]);
  assert.deepEqual(classes, ['st', 'mixed']);
  assert.notDeepEqual(mixed, on, 'not the On green');
  assert.notEqual(mixed[0], 'rgb(236, 201, 189)', "not Off's red");
});

// The tab's top frame reports a call, as content.js's LIVE_STATE does; it lasts 30 s with no
// heartbeat (CJLive).
const startCall = (tabId) => ctx.sw.evaluate(async (id) => {
  const tab = await chrome.tabs.get(id);
  const top = (await chrome.webNavigation.getAllFrames({ tabId: id })).find((frame) => frame.frameId === 0);
  await CJLive.onLiveState({ tab, documentId: top.documentId, documentLifecycle: 'active' }, { active: true, kinds: ['media'], display: false });
}, tabId);
// The tab waits for content.js, as after an update; then its top document reports, which
// changes only the tab's record, with no load event (as popup.spec.js's tab-unknown test does).
const markWaiting = (tabId) => ctx.sw.evaluate((id) => CJTabs.flagPages([{ tabId: id, page: null, flags: { unknown: true } }]), tabId);
const reportReady = (tabId) => ctx.sw.evaluate(async (id) => {
  const main = (await chrome.webNavigation.getAllFrames({ tabId: id })).find((f) => f.frameId === 0);
  await CJTabs.recordContentReady(
    { tab: { id, incognito: false }, frameId: 0, documentId: main.documentId, documentLifecycle: 'active' },
    { top: true, url: main.url, legacyTraces: false },
  );
}, tabId);

test('fullpage-site-follows: the card follows its tab: a call that starts and ends, its record while it waits for content.js, a pause from elsewhere, a snooze that ends, the tab going to another site, and the tab closing', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([resume(['follow.test', 'other.test']), asPopup({ type: 'UNSNOOZE' }), resetPrefs()]));
  await setPrefs({ autoConsent: { enabled: false } });
  const { page: site, tabId } = await openWebPage(t, 'follow.test');
  const page = await openSiteView(t, tabId);
  await untilCard(page, 'the card shows follow.test', (c) => c.heading === 'This site: follow.test' && same(c.reasons, [['Active here', []]]));
  await page.evaluate((id) => {
    window.__notReloaded = true;
    // The tab events the card draws on (it loaded, or went to another page).
    window.__loads = [];
    chrome.tabs.onUpdated.addListener((tab, info) => {
      if (tab === id && (info.status === 'complete' || 'url' in info)) window.__loads.push(info);
    });
  }, tabId);

  // A call in the tab, and its end from elsewhere (the popup's "Not in a call?"): each shows
  // within a second, from what the worker stores (the live states and the holds'
  // suppressions, which the paused list follows too), with no tab event.
  await startCall(tabId);
  await untilCard(page, 'the call shows', (c) => same(c.reasons, [['Call or fullscreen: holding still', ['Not in a call? Turn back on here']]]), 1000);
  assert.equal((await asPopup({ type: 'TURN_BACK_ON', tabId, reason: 'live-session' })).ok, true);
  await untilCard(page, 'the call has gone', (c) => same(c.reasons, [['Active here', []]]), 1000);
  assert.deepEqual(await page.evaluate(() => window.__loads), [], 'no tab event');

  // The tab waits for content.js: a card that shows it so follows the tab's own record, and
  // content.js's report, which loads nothing, takes the wait away.
  await markWaiting(tabId);
  const waiting = await openSiteView(t, tabId);
  await untilCard(waiting, 'the card shows the tab waiting', (c) => same(c.reasons, [['Cookie Jar just updated: waiting for this tab', ['Reload this tab']]]));
  await reportReady(tabId);
  await untilCard(waiting, 'the wait has gone', (c) => same(c.reasons, [['Active here', []]]), 2000);

  // A pause from elsewhere (the popup's ‖ button) shows within a second.
  await asPopup({ type: 'PAUSE_SITE', tabId });
  await untilCard(page, 'the pause shows', (c) => same(c.reasons, [['Paused on follow.test', ['Resume']]]), 1000);

  // A snooze shows, and goes at its end, 3 s on, with no reload.
  assert.equal((await asPopup({ type: 'SNOOZE', until: Date.now() + 3000 })).ok, true);
  await untilCard(page, 'the snooze shows', (c) => /^Snoozed everywhere until \d\d:\d\d$/.test(c.reasons[0]?.[0] ?? ''), 2000);
  await untilCard(page, 'the snooze has gone', (c) => same(c.reasons, [['Paused on follow.test', ['Resume']]]), 8000);
  assert.equal(await page.evaluate(() => window.__notReloaded), true, 'the full page did not reload');

  // The tab goes to another site: the card shows that one, and nothing of the first.
  await site.goto(server.url('other.test', '/plain.html'));
  await untilCard(page, 'the card shows other.test', (c) => c.heading === 'This site: other.test' && same(c.reasons, [['Active here', []]]));
  assert.equal((await page.locator('#siteCard').evaluate((el) => el.outerHTML)).includes('follow.test'), false, 'nothing names follow.test');

  // The tab closes: the card says so, and only Your settings' buttons stay.
  await site.close();
  assert.deepEqual(await untilCard(page, 'the card says the tab is closed', (c) => c.message === CLOSED),
    { heading: 'This site', message: CLOSED, reasons: [], yourSettings: 'Your settings', settings: [[BANNERS_OFF, ['Turn on']]], notes: [] });
  assert.deepEqual(await page.locator('#siteCard .site-action').allTextContents(), ['Turn on']);
});

test('fullpage-site-no-reply: with no answer from Cookie Jar, the card says the site could not be read and keeps Your settings', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([handleAsUsual(), resume(['noreply.test']), resetPrefs()]));
  await setPrefs({ autoConsent: { enabled: false } });
  const { tabId } = await openWebPage(t, 'noreply.test');
  await asPopup({ type: 'PAUSE_SITE', tabId });
  const page = await openSiteView(t, tabId);
  await untilCard(page, 'the pause shows', (c) => same(c.reasons, [['Paused on noreply.test', ['Resume']]]));

  // The worker stops answering: the next draw, for a change the card follows, says the
  // site could not be read, and no button acts on the status it showed before.
  await watchSiteStatus({ answer: false });
  await setPrefs({ autoApply: false });
  const unread = { heading: 'This site', message: UNREAD, reasons: [], yourSettings: 'Your settings', settings: [[BANNERS_OFF, ['Turn on']], [TRACKERS_OFF, ['Turn on']]], notes: [] };
  assert.deepEqual(await untilCard(page, 'the card says the site could not be read', (c) => c.message === UNREAD), unread);
  assert.deepEqual(await page.locator('#siteCard .site-action').allTextContents(), ['Turn on', 'Turn on']);

  // A full page opened while it does not answer says the same.
  const fresh = await openSiteView(t, tabId);
  assert.deepEqual(await untilCard(fresh, 'the card says the site could not be read', (c) => c.message === UNREAD), unread);
});
