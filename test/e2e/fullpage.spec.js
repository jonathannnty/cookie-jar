// Options and the full page (stories G8, H8, H11). The full page's Back returns to the
// tab it was opened from (?from=<tabId>) and never navigates. Its settings are the
// popup's three rows. Per-site rules are keyed by site, and stored strings show as
// text. Both pages export the same format, pauses included, from the settings in force,
// and import through the normalisers typed input goes through, writing nothing before
// Import (import.spec.js has the preview): a malformed file writes nothing; an import
// stores its settings in one write, or none (the page says it was not saved), and only
// then its pauses; and one whose pauses the worker refuses or does not answer never
// shows success. A typed pattern is written at Add pattern, after its preview. Options shows
// the categories Cookie Jar always keeps as "Always kept". The full page lists the paused
// sites with their reason, source and expiry, and Resume ends each (F4); "Forget Cookie
// Jar's history" asks first and keeps only the person's own choices (H10). Pages open as tabs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.js';
import { prepareExtension, launch, tabIdOf } from './harness.js';

const ROW_IDS = ['fp-tog-banners', 'fp-tog-trackers', 'fp-tog-functional'];
const ROW_LABELS = ['Auto-reject banners', 'Block trackers & ads', 'Keep site preferences'];

let server;
let ctx;

before(async () => {
  server = await startServer();
  ctx = await launch({ extensionDir: await prepareExtension() });
  // The popup's first-open view has been answered.
  await ctx.sw.evaluate(() => chrome.storage.local.set({ notices: { firstOpen: 'shown' } }));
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

// The sites paused outside incognito, as the worker lists them; a resume of each.
const pausedSites = () => ctx.sw.evaluate(async () => (await CJMessages.handle({ type: 'GET_PAUSES', incognito: false }, { url: chrome.runtime.getURL('popup/popup.html') })).sites);
const resume = (sites) => ctx.sw.evaluate(
  (list) => Promise.all(list.map((site) => CJMessages.handle({ type: 'RESUME_SITE', site, incognito: false }, { url: chrome.runtime.getURL('popup/popup.html') }))),
  sites,
);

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
// that tab's window.
async function openFullPageFrom(t, fromTabId) {
  const url = `chrome-extension://${ctx.extensionId}/fullpage/fullpage.html?from=${fromTabId}`;
  const opened = ctx.context.waitForEvent('page', { predicate: (p) => p.url() === url });
  const { windowId } = await tabOf(fromTabId);
  await ctx.sw.evaluate(({ u, w }) => chrome.tabs.create({ url: u, windowId: w, active: true }), { u: url, w: windowId });
  const page = await opened;
  t.after(() => page.close());
  page.setDefaultTimeout(10000);
  await page.waitForLoadState();
  return page;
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

// The full page's per-site rules, once the stored ones have loaded.
async function openRules(t) {
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  await page.waitForFunction(() => /^\d+ rules? active$/.test(document.getElementById('custRuleCount').textContent));
  await page.click('#btnCustomize');
  return page;
}

// Each page's import: its file input, where it says how the import went, and what it says.
// ok: imported; failed: a file it cannot read; notSaved: storage refused the write;
// pausesNot: the settings were stored, but the worker did not import the pauses.
const NOT_SAVED = 'The change was not saved. Try again.';
const PAUSES_NOT = 'Imported, but not the paused sites. Try again.';
const IMPORTS = {
  options: {
    path: 'options/options.html', input: '#importFile', preview: '#importPreview', changes: '#importChanges', confirm: '#importConfirm',
    status: ['#saveStatus'], ok: 'Imported ✓', failed: 'Import failed — invalid file', notSaved: NOT_SAVED, pausesNot: PAUSES_NOT,
  },
  fullpage: {
    path: 'fullpage/fullpage.html', settings: '#settingsOverlay', input: '#fpImportFile', preview: '#fpImportPreview', changes: '#fpImportChanges', confirm: '#fpImportConfirm',
    status: ['#fpImportSettings', '#fpImportError'], ok: '✓ Imported', failed: '✗ Invalid file', notSaved: NOT_SAVED, pausesNot: PAUSES_NOT,
  },
};

// Imports file (an object, as JSON, or text as it is) on the page, as the person does:
// chooses it (the full page's import is in its settings), and once the preview shows,
// confirms with Import. Resolves with every text its status places showed, once one says
// how the import went (or that the file cannot be read).
async function importOn(page, which, file) {
  const { settings, input, preview, changes, confirm, status, ok, failed, notSaved, pausesNot } = IMPORTS[which];
  if (settings && !(await page.locator(settings).isVisible())) await page.click('#btnSettings');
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
    (!document.querySelector(box).hidden && document.querySelector(list).childElementCount > 0), { box: preview, list: changes, outcome: failed });
  if (await page.locator(preview).isVisible()) {
    await page.click(confirm);
    await page.waitForFunction((outcomes) => outcomes.some((o) => window.__statusTexts.includes(o)), [ok, notSaved, pausesNot]);
  }
  return page.evaluate(() => window.__statusTexts);
}

// Adds the typed pattern on the full page's Customize view: Add shows what it would
// delete, and Add pattern writes it.
async function addPattern(page, pattern) {
  await page.fill('#custPatternInput', pattern);
  await page.click('#custAddPattern');
  await page.locator('#custPatternPreview').getByRole('button', { name: 'Add pattern' }).click();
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
  await page.click('#btnSettings');
  const toggles = page.locator('#settingsOverlay .fp-toggle');
  assert.equal(await toggles.count(), 3, 'exactly three switches');
  for (let i = 0; i < 3; i++) assert.equal(await toggles.nth(i).isVisible(), true, `switch ${i} shows`);
  const inputs = page.locator('#settingsOverlay .fp-toggle input');
  assert.deepEqual(await inputs.evaluateAll((els) => els.map((el) => el.id)), ROW_IDS);
  assert.deepEqual(await page.locator('#settingsOverlay .fp-toggle-label').allTextContents(), ROW_LABELS);
  for (const label of ROW_LABELS) {
    assert.equal(await page.getByRole('checkbox', { name: label, exact: true }).count(), 1, `"${label}" names its switch`);
  }
  assert.deepEqual(await page.locator('#settingsOverlay .fp-toggle').evaluateAll((els) => els.map((el) => el.dataset.flavor)), ['choc', 'redvelvet', 'matcha']);
  // The defaults: auto-reject on, trackers deleted, site preferences kept.
  await page.waitForFunction(() => document.getElementById('fp-tog-functional').checked);
  assert.deepEqual(await inputs.evaluateAll((els) => els.map((el) => el.checked)), [true, true, true]);
  assert.equal(await page.locator('#fpAdvBtn, #fpAdvSection, #settingsOverlay [data-cat], #fpToast').count(), 0, 'no Advanced section, category switch or toast');
});

test('fullpage-settings: in Simple mode, turning Keep site preferences off writes simple.functional false and changes no categories key', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  const defaults = await defaultPrefs();
  // Categories unlike the defaults, so a write of any of them would show.
  const categories = { ...defaults.categories, tracking: true, functional: false };
  await writeSync({ preferences: { ...defaults, mode: 'simple', categories } });
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  await page.click('#btnSettings');
  await page.waitForFunction(() => document.getElementById('fp-tog-functional')?.checked === true);
  await page.locator('#settingsOverlay .fp-toggle:has(#fp-tog-functional)').click();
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
  await page.click('#btnSettings');
  await page.waitForFunction(() => document.getElementById('fp-tog-banners').checked && document.getElementById('fp-tog-trackers').checked);
  // Each read takes a while, so the second change comes before the first is stored.
  await slowReads(page, 500);
  await page.locator('#settingsOverlay .fp-toggle:has(#fp-tog-banners)').click();
  await page.locator('#settingsOverlay .fp-toggle:has(#fp-tog-trackers)').click();
  await until('both changes are stored', async () => {
    const { autoConsent, simple } = await readSync('preferences');
    return autoConsent.enabled === false && simple.optional === true;
  }, 6000);
});

test('fullpage-settings: a row change that cannot be stored says so, and the switch shows what is stored', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  await resetPrefs();
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  await page.click('#btnSettings');
  await page.waitForFunction(() => document.getElementById('fp-tog-functional').checked);
  await failWrites(page);
  await page.locator('#settingsOverlay .fp-toggle:has(#fp-tog-functional)').click();
  const message = page.locator('#fpRowsError');
  await message.waitFor();
  assert.equal(await message.textContent(), 'The change was not saved. Try again.');
  await page.waitForFunction(() => document.getElementById('fp-tog-functional').checked === true);
  assert.equal((await readSync('preferences')).simple.functional, true, 'nothing stored');
});

test('fullpage-settings: a row whose categories disagree shows mixed, and asks before it sets every category under it; nothing is written before OK', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  const defaults = await defaultPrefs();
  // Advanced: tracking and advertising are deleted, analytics kept.
  await writeSync({ preferences: { ...defaults, mode: 'advanced', categories: { ...defaults.categories, tracking: false, advertising: false, analytics: true } } });
  const mixed = await readSync('preferences');
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  await page.click('#btnSettings');
  const shown = () => page.evaluate(() => {
    const input = document.getElementById('fp-tog-trackers');
    return { checked: input.checked, mixed: input.indeterminate };
  });
  await page.waitForFunction(() => document.getElementById('fp-tog-trackers').indeterminate);
  assert.deepEqual(await shown(), { checked: false, mixed: true });

  // The question, what is stored while it is open, and the answer given.
  const ask = (accept) => new Promise((resolve) => {
    page.once('dialog', async (dialog) => {
      const whileAsked = await readSync('preferences');
      await (accept ? dialog.accept() : dialog.dismiss());
      resolve({ message: dialog.message(), whileAsked });
    });
  });
  const trackers = page.locator('#settingsOverlay .fp-toggle:has(#fp-tog-trackers)');
  let asked = ask(false);
  await trackers.click();
  const { message, whileAsked } = await asked;
  assert.equal(message, 'Set every category under Block trackers & ads to on?');
  assert.deepEqual(whileAsked, mixed, 'nothing written while it asks');
  await page.waitForFunction(() => document.getElementById('fp-tog-trackers').indeterminate);
  await sleep(500);
  assert.deepEqual(await readSync('preferences'), mixed, 'nothing written after Cancel');

  asked = ask(true);
  await trackers.click();
  await asked;
  await until('every tracker category is deleted', async () => {
    const { categories } = await readSync('preferences');
    return [categories.tracking, categories.advertising, categories.analytics].every((kept) => kept === false);
  });
  await page.waitForFunction(() => document.getElementById('fp-tog-trackers').checked && !document.getElementById('fp-tog-trackers').indeterminate);
});

test('fullpage-settings: with Apply automatically off, the tracker and site-preference rows are inactive, say why, and a click on one changes nothing', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  const defaults = await defaultPrefs();
  await writeSync({ preferences: { ...defaults, autoApply: false } });
  const stored = await readSync('preferences');
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  await page.click('#btnSettings');
  // Each row: [aria-disabled, its note shows, the ids that describe its switch].
  const rowsShown = () => page.evaluate(() => ['banners', 'trackers', 'functional'].map((id) => [
    document.getElementById(`fp-tog-${id}`).getAttribute('aria-disabled'),
    !document.getElementById(`fp-note-${id}`).hidden,
    document.getElementById(`fp-tog-${id}`).getAttribute('aria-describedby'),
  ]));
  await page.waitForFunction(() => document.getElementById('fp-tog-trackers').getAttribute('aria-disabled') === 'true');
  assert.deepEqual(await rowsShown(), [[null, false, null], ['true', true, 'fp-note-trackers'], ['true', true, 'fp-note-functional']]);
  assert.equal(await page.locator('#fp-note-trackers').textContent(), 'Apply automatically is off in Options', "the popup's note");
  assert.equal(await page.locator('#fp-note-trackers').isVisible(), true);

  // A click on an inactive row changes nothing. (Playwright clicks a control marked
  // aria-disabled only when forced; a person's click reaches it.)
  await page.locator('#settingsOverlay .fp-toggle:has(#fp-tog-trackers)').click({ force: true });
  await page.locator('#settingsOverlay .fp-toggle:has(#fp-tog-functional)').click({ force: true });
  await sleep(500);
  assert.deepEqual(await readSync('preferences'), stored, 'nothing written');
  assert.deepEqual(await page.evaluate(() => ['trackers', 'functional'].map((id) => document.getElementById(`fp-tog-${id}`).checked)), [true, true]);

  // Once Apply automatically is on again, the rows act.
  await writeSync({ preferences: { ...stored, autoApply: true } });
  await page.click('#btnSettingsClose');
  await page.click('#btnSettings');
  await page.waitForFunction(() => document.getElementById('fp-tog-trackers').getAttribute('aria-disabled') === null);
  assert.deepEqual(await rowsShown(), [[null, false, null], [null, false, null], [null, false, null]]);
});

test('fullpage-settings: opening the settings shows the rows as stored, changed since the page loaded', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  await resetPrefs();
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  await page.waitForFunction(() => document.getElementById('fp-tog-banners').checked);
  // Auto-reject is turned off elsewhere (the popup) while the page is open.
  const defaults = await defaultPrefs();
  await writeSync({ preferences: { ...defaults, autoConsent: { ...defaults.autoConsent, enabled: false } } });
  await page.click('#btnSettings');
  await page.waitForFunction(() => document.getElementById('fp-tog-banners').checked === false);
});

test('fullpage-rules: co.uk shows "Enter a site like example.com" and saves nothing; a typed URL is saved as its site', { timeout: 60000 }, async (t) => {
  await removeSync('customRules');
  t.after(() => removeSync('customRules'));
  const page = await openRules(t);
  const message = page.locator('#custDomainError');
  await page.fill('#custDomainInput', 'co.uk');
  await page.click('#custAddDomain');
  await message.waitFor();
  assert.equal(await message.textContent(), 'Enter a site like example.com');
  assert.equal(await readSync('customRules'), undefined, 'nothing saved');
  assert.equal(await page.locator('.cust-domain-item').count(), 0, 'no rule shows');

  await page.fill('#custDomainInput', 'https://www.Example.com/path?q=1');
  await page.press('#custDomainInput', 'Enter');
  await until('the rule is saved', async () => (await readSync('customRules'))?.domains?.length === 1);
  assert.deepEqual((await readSync('customRules')).domains, [{ domain: 'example.com', overrides: {} }]);
  assert.equal(await message.isVisible(), false, 'the message is gone');
  assert.equal(await page.locator('.cust-domain-name').textContent(), 'example.com');
});

test('fullpage-rules: a stored rule and pattern show as text, with chips for tracking, advertising, analytics and functional only', { timeout: 60000 }, async (t) => {
  t.after(() => removeSync('customRules'));
  // Written as stored data: an import would key the rule by site, which drops it.
  await writeSync({
    customRules: {
      domains: [{ domain: '<b>x</b>.com', overrides: { session: false, 'third-party': false, tracking: false, functional: true } }],
      maxAgeDays: null,
      blockedPatterns: ['<i>p</i>*'],
    },
  });
  const page = await openRules(t);
  assert.equal(await page.locator('.cust-domain-name').textContent(), '<b>x</b>.com');
  assert.equal(await page.locator('.cust-domain-name b').count(), 0, 'no b element in the rule\'s name');
  const chips = page.locator('.cust-domain-item .cust-cat-chip');
  assert.deepEqual(await chips.allTextContents(), ['Tracking', 'Ads', 'Analytics', 'Functional']);
  assert.deepEqual(await chips.evaluateAll((els) => els.map((el) => el.className)),
    ['cust-cat-chip block', 'cust-cat-chip', 'cust-cat-chip', 'cust-cat-chip allow']);
  assert.equal(await page.locator('.cust-pattern-chip i').count(), 0, 'no i element in the pattern');
  assert.equal(await page.locator('.cust-pattern-chip').evaluate((el) => el.firstChild.textContent), '<i>p</i>* ');

  // The chips and the pattern's × still act on the stored rules.
  await chips.filter({ hasText: 'Ads' }).click();
  await until('advertising is allowed on the rule', async () => (await readSync('customRules')).domains[0].overrides.advertising === true);
  assert.deepEqual((await readSync('customRules')).domains[0].overrides,
    { session: false, 'third-party': false, tracking: false, functional: true, advertising: true });
  await page.locator('.cust-pattern-chip-remove').click();
  await until('the pattern is gone', async () => (await readSync('customRules')).blockedPatterns.length === 0);
  assert.equal(await page.locator('.cust-pattern-chip').count(), 0);
});

test('fullpage-rules: a pattern that would match everything shows "Use a full cookie name, or a pattern with at least 3 letters or digits, like _ga or __utm*" and saves nothing', { timeout: 60000 }, async (t) => {
  await removeSync('customRules');
  t.after(() => removeSync('customRules'));
  const page = await openRules(t);
  const message = page.locator('#custPatternError');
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

test('fullpage-rules: the age rule stores at least 1 day, whatever the days field holds when it is turned on', { timeout: 60000 }, async (t) => {
  await removeSync('customRules');
  t.after(() => removeSync('customRules'));
  const page = await openRules(t);
  const maxAgeDays = async () => (await readSync('customRules'))?.maxAgeDays;
  // Turned on: the field's 30 days.
  await page.click('.cust-persist-toggle');
  await until('the age rule is 30 days', async () => await maxAgeDays() === 30);
  // -5 typed, then the field left: 1 day.
  await page.fill('#custMaxDays', '-5');
  await page.locator('#custMaxDays').blur();
  await until('the age rule is 1 day', async () => await maxAgeDays() === 1);
  // Turned off, then on again while the field still says -5: 1 day, never -5.
  await page.click('.cust-persist-toggle');
  await until('the age rule is off', async () => await maxAgeDays() === null);
  await page.click('.cust-persist-toggle');
  await until('the age rule is on again', async () => typeof await maxAgeDays() === 'number');
  assert.equal(await maxAgeDays(), 1);
});

test('fullpage-stats: the panel reads the counters, websites for today only, and a logged category shows as text in the chart\'s tooltip', { timeout: 60000 }, async (t) => {
  t.after(() => ctx.sw.evaluate(() => CJState.writer.run(() => chrome.storage.local.remove('stats'))));
  // Today's three deletions, and one three days ago (a day's counts, with no site). The
  // markup-like category's slice comes second: the donut's hit test misses a slice that
  // wraps past 0 rad, as the first one does.
  await ctx.sw.evaluate(() => {
    const now = Date.now();
    const before = new Date(now);
    before.setDate(before.getDate() - 3);
    const earlier = CookieJarStats.add(CookieJarStats.empty(before.getTime()), { category: 'advertising' }, before.getTime());
    const today = CookieJarStats.addAll(CookieJarStats.empty(now), [
      { category: 'tracking', site: 'a.example' },
      { category: 'tracking', site: 'a.example' },
      { category: '<img src=x>', site: 'c.example' },
    ], now);
    return CJState.writer.run(() => chrome.storage.local.set({ stats: CookieJarStats.merge(earlier, today, now) }));
  });
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  const headline = () => page.locator('#statsCount').textContent();
  assert.deepEqual(await page.locator('.stats-period-btns .stats-btn').allTextContents(), ['Today', 'Week', 'Month', 'Last 90 days']);
  await page.click('#btnStats');
  // By Website (the default), today: today's sites, largest first.
  await page.waitForFunction(() => chartHitData?.type === 'bar' && chartHitData.regions.length === 2);
  assert.deepEqual(await page.evaluate(() => chartHitData.regions.map((r) => [r.label, r.count])), [['a.example', 2], ['c.example', 1]]);
  assert.equal(await headline(), '3 cookies blocked');
  // The week counts the earlier day too; no website is kept for it.
  await page.click('.stats-period-btns .stats-btn[data-period="week"]');
  await until('the week is counted', async () => await headline() === '4 cookies blocked');
  await page.waitForFunction(() => chartHitData?.type === 'bar' && chartHitData.regions.length === 0);
  assert.equal(await page.locator('#statsEmpty').textContent(), 'Websites are kept for today only. Choose Today to see them.');
  assert.ok(await page.locator('#statsEmpty').isVisible());
  await page.click('.stats-period-btns .stats-btn[data-period="today"]');
  await until('today is counted', async () => await headline() === '3 cookies blocked');
  await page.click('.stats-type-btns .stats-btn[data-type="donut"]');
  await page.waitForFunction(() => chartHitData?.type === 'donut' && chartHitData.slices.length === 2);
  const point = await page.evaluate(() => {
    const box = document.getElementById('statsCanvas').getBoundingClientRect();
    const slice = chartHitData.slices.find((s) => s.label === '<img src=x>');
    const angle = (slice.startAngle + slice.endAngle) / 2;
    const radius = (slice.innerR + slice.outerR) / 2;
    return { x: box.left + slice.cx + Math.cos(angle) * radius, y: box.top + slice.cy + Math.sin(angle) * radius };
  });
  await page.mouse.move(point.x, point.y);
  await page.waitForFunction(() => document.getElementById('chartTooltip').classList.contains('visible'));
  assert.equal(await page.locator('#chartTooltip .tt-label').textContent(), '<img src=x>');
  assert.equal(await page.locator('#chartTooltip img').count(), 0, 'no img element in the tooltip');
});

test('fullpage-export: the full page exports Options\' format, the user\'s pauses included', { timeout: 60000 }, async (t) => {
  await ctx.sw.evaluate(() => CJMessages.handle({ type: 'IMPORT_PAUSES', sites: ['exported.example'], mode: 'merge' }, { url: chrome.runtime.getURL('popup/popup.html') }));
  t.after(() => resume(['exported.example']));
  const fullPage = await openExtensionPage(t, 'fullpage/fullpage.html');
  await fullPage.click('#btnSettings');
  const fromFullPage = await exported(fullPage, '#fpExportSettings');
  const options = await openExtensionPage(t, 'options/options.html');
  const fromOptions = await exported(options, '#btnExport');
  assert.deepEqual(Object.keys(fromFullPage), ['version', 'exportedAt', 'preferences', 'customRules', 'pausedSites', 'pausedDomains']);
  assert.deepEqual(Object.keys(fromFullPage), Object.keys(fromOptions), 'the same fields as Options');
  assert.ok(fromFullPage.pausedSites.includes('exported.example'), JSON.stringify(fromFullPage.pausedSites));
  const { exportedAt: _a, ...fullPageRest } = fromFullPage;
  const { exportedAt: _b, ...optionsRest } = fromOptions;
  assert.deepEqual(fullPageRest, optionsRest, 'the same contents as Options');
});

// Addition 2: with nothing in sync, an older install's local copy is in force, and is exported.
test('fullpage-export: with sync empty and an older install\'s settings in local storage, both pages export the local ones', { timeout: 60000 }, async (t) => {
  const local = {
    preferences: { mode: 'advanced', categories: { analytics: true } },
    customRules: { domains: [{ domain: 'local.example', overrides: { tracking: false } }], maxAgeDays: 7, blockedPatterns: ['_ga*'] },
  };
  t.after(() => Promise.all([resetPrefs(), ctx.sw.evaluate(() => chrome.storage.local.remove(['preferences', 'customRules']))]));
  await removeSync(['preferences', 'customRules']);
  await ctx.sw.evaluate((items) => chrome.storage.local.set(items), local);
  const expected = await ctx.sw.evaluate((saved) => CookiePrefs.mergePrefs(saved), local.preferences);
  for (const [path, button] of [['fullpage/fullpage.html', '#fpExportSettings'], ['options/options.html', '#btnExport']]) {
    const page = await openExtensionPage(t, path);
    if (path.startsWith('fullpage')) await page.click('#btnSettings');
    const file = await exported(page, button);
    assert.deepEqual(file.preferences, expected, `${path}: the local preferences`);
    assert.deepEqual(file.customRules, local.customRules, `${path}: the local per-site rules`);
  }
});

for (const which of ['options', 'fullpage']) {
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
    if (which === 'options') {
      assert.equal(await page.locator('#modeAdvancedCard').evaluate((el) => el.classList.contains('selected')), true);
    } else {
      await page.waitForFunction(() => document.getElementById('fp-tog-trackers').checked === false);
    }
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

test('fullpage-import: an open Customize view shows the imported rules, and × removes the rule it is on', { timeout: 60000 }, async (t) => {
  t.after(() => removeSync('customRules'));
  await writeSync({ customRules: { domains: [{ domain: 'old.example', overrides: {} }], maxAgeDays: null, blockedPatterns: [] } });
  const page = await openRules(t);
  assert.deepEqual(await page.locator('.cust-domain-name').allTextContents(), ['old.example']);
  // The settings open over Customize, and the import replaces the rules under it.
  await page.click('#btnSettings');
  const texts = await importOn(page, 'fullpage', {
    version: 1,
    customRules: { domains: [{ domain: 'a.example', overrides: {} }, { domain: 'b.example', overrides: {} }], maxAgeDays: null, blockedPatterns: [] },
  });
  assert.ok(texts.includes(IMPORTS.fullpage.ok), `success shows: ${JSON.stringify(texts)}`);
  assert.deepEqual(await page.locator('.cust-domain-name').allTextContents(), ['a.example', 'b.example']);
  await page.click('#btnSettingsClose');
  await page.locator('.cust-domain-item', { hasText: 'b.example' }).locator('.cust-remove-btn').click();
  await until('a rule is removed', async () => (await readSync('customRules')).domains.length === 1);
  assert.deepEqual((await readSync('customRules')).domains, [{ domain: 'a.example', overrides: {} }]);
});

test('options-advanced: Necessary, Session and Authentication show "Always kept"; Third-party and Unknown are gone', { timeout: 60000 }, async (t) => {
  const page = await openExtensionPage(t, 'options/options.html');
  await page.locator('#advancedRows .pref-row').first().waitFor({ state: 'attached' });
  await page.click('#modeAdvancedCard');
  const rows = page.locator('#advancedRows .pref-row');
  assert.deepEqual(await rows.locator('.pref-name').allTextContents(),
    ['Necessary', 'Session', 'Authentication', 'Functional', 'Analytics', 'Tracking', 'Advertising']);
  assert.deepEqual(await rows.locator('.tag').allTextContents(),
    ['Always kept', 'Always kept', 'Always kept', 'Optional', 'Optional', 'Optional', 'Optional']);
  assert.deepEqual(await rows.locator('input').evaluateAll((els) => els.map((el) => [el.dataset.cat, el.disabled])), [
    ['necessary', true], ['session', true], ['authentication', true],
    ['functional', false], ['analytics', false], ['tracking', false], ['advertising', false],
  ]);
  assert.deepEqual(await rows.locator('input:disabled').evaluateAll((els) => els.map((el) => el.checked)), [true, true, true]);
});

test('options-simple: Site preferences shows and saves simple.functional', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  const defaults = await defaultPrefs();
  await writeSync({ preferences: { ...defaults, simple: { ...defaults.simple, functional: false } } });
  const page = await openExtensionPage(t, 'options/options.html');
  await page.locator('#advancedRows .pref-row').first().waitFor({ state: 'attached' });
  const row = page.locator('#sectionSimple .pref-row:has(#simpleFunctional)');
  assert.equal(await row.locator('.pref-name').textContent(), 'Site preferences');
  assert.equal(await row.locator('.pref-desc').textContent(), 'Remember settings like language and layout (functional cookies).');
  assert.equal(await page.locator('#simpleFunctional').isChecked(), false, 'shows the stored setting');
  await row.locator('.toggle').click();
  await page.click('#btnSave');
  await until('simple.functional is saved', async () => (await readSync('preferences')).simple.functional === true);
  assert.deepEqual((await readSync('preferences')).categories, defaults.categories, 'no category written');
});

test('options-simple: the Simple card and rows say what they do', { timeout: 60000 }, async (t) => {
  const page = await openExtensionPage(t, 'options/options.html');
  const necessary = page.locator('#sectionSimple .pref-row', { has: page.locator('.pref-name', { hasText: /^Necessary Cookies$/ }) });
  assert.deepEqual({
    card: await page.locator('#modeSimpleCard .mode-card-desc').textContent(),
    necessaryTags: await necessary.locator('.tag').allTextContents(),
    optionalDesc: await page.locator('#sectionSimple .pref-row:has(#simpleOptional) .pref-desc').textContent(),
  }, {
    card: 'Necessary cookies are always kept. One toggle for Optional cookies and one for Site preferences. Great for most users.',
    necessaryTags: ['Always kept'],
    optionalDesc: 'Analytics, tracking and advertising.',
  });
});

test('options-simple: the Site preferences switch is named by its row', { timeout: 60000 }, async (t) => {
  const page = await openExtensionPage(t, 'options/options.html');
  const named = page.getByRole('checkbox', { name: 'Site preferences', exact: true });
  assert.equal(await named.count(), 1, 'one switch named "Site preferences"');
  assert.equal(await named.getAttribute('id'), 'simpleFunctional');
});

test('options-reset: Reset says what it keeps, and keeps it', { timeout: 60000 }, async (t) => {
  t.after(() => Promise.all([resetPrefs(), removeSync('customRules'), resume(['kept.example'])]));
  const defaults = await defaultPrefs();
  const customRules = { domains: [{ domain: 'kept.example', overrides: { tracking: true } }], maxAgeDays: 30, blockedPatterns: ['_ga*'] };
  await writeSync({ preferences: { ...defaults, mode: 'advanced', simple: { ...defaults.simple, functional: false } }, customRules });
  await ctx.sw.evaluate(() => CJMessages.handle({ type: 'IMPORT_PAUSES', sites: ['kept.example'], mode: 'merge' }, { url: chrome.runtime.getURL('popup/popup.html') }));
  const page = await openExtensionPage(t, 'options/options.html');
  await page.locator('#modeAdvancedCard.selected').waitFor();
  const asked = new Promise((resolve) => {
    page.once('dialog', async (dialog) => {
      resolve(dialog.message());
      await dialog.accept();
    });
  });
  await page.click('#btnReset');
  assert.equal(await asked, 'Reset preferences to their defaults? Paused sites, per-site rules, blocked patterns and the age rule are kept.');
  await until('the preferences are reset', async () => (await readSync('preferences')).mode === 'simple');
  assert.deepEqual(await readSync('preferences'), await ctx.sw.evaluate(() => CookiePrefs.mergePrefs(CookiePrefs.DEFAULT_PREFS)));
  assert.deepEqual(await readSync('customRules'), customRules, 'the rules, patterns and age rule are kept');
  assert.ok((await pausedSites()).includes('kept.example'), 'the pause is kept');
});

// ── Paused sites (story F4) and "Forget Cookie Jar's history" (story H10) ──

const WEEK = 7 * 24 * 60 * 60 * 1000;
// chrome.storage.local and session, read and written in the worker.
const readLocal = (key) => ctx.sw.evaluate(async (k) => (await chrome.storage.local.get(k))[k], key);
const writeLocal = (items) => ctx.sw.evaluate((i) => chrome.storage.local.set(i), items);
const readSession = (key) => ctx.sw.evaluate(async (k) => (await chrome.storage.session.get(k))[k], key);
// The person pauses the sites, as an import does.
const pause = (sites) => ctx.sw.evaluate((list) => CJMessages.handle({ type: 'IMPORT_PAUSES', sites: list, mode: 'merge' }, { url: chrome.runtime.getURL('popup/popup.html') }), sites);
// A site's record as the breakage rules keep it, with the cookie names kept for a report.
const recordWith = (at, names) => ({
  at, standDown: { lastEnd: null, cool: { R1: null, R2: null } }, banners: { lastEnd: at - WEEK, cool: { R3: null, R4: null } }, names,
});

// The site's row in the Customize view's Paused sites.
const pausedRow = (page, site) => page.locator('.cust-paused-item', {
  has: page.locator('.cust-domain-name', { hasText: new RegExp(`^${site.replace(/\./g, '\\.')}$`) }),
});

// A page of the site sets the tracker _fbp, as its own scripts would; resolves once Cookie
// Jar has deleted it, failing after 10 s.
async function trackerGoes(t, site) {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url(site, '/plain.html'));
  await page.evaluate(() => { document.cookie = '_fbp=fb.1.1.1; path=/; max-age=31536000'; });
  await page.waitForFunction(() => !document.cookie.split('; ').some((c) => c.startsWith('_fbp=')), null, { polling: 100, timeout: 10000 });
}

test('paused-list: a site paused by the person and one paused automatically show their reason, source and expiry; Resume on each removes it, and a tracker set there afterwards goes within 10 s', { timeout: 90000 }, async (t) => {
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
  const page = await openRules(t);
  const mine = pausedRow(page, 'mine.test');
  const auto = pausedRow(page, 'auto.test');
  const again = pausedRow(page, 'again.test');
  await Promise.all([mine.waitFor(), auto.waitFor(), again.waitFor()]);

  // The reason, who paused it, and its end: none for the person's own, the day and time for
  // the automatic one, and "breaks repeatedly" for a repeat, with the names kept for a report.
  const end = await page.evaluate((u) => CookieJarStatus.clock(u, Date.now()), until);
  assert.deepEqual(await mine.locator('.cust-paused-reason').allTextContents(), ['You Paused on mine.test']);
  assert.deepEqual(await auto.locator('.cust-paused-reason').allTextContents(),
    [`Automatic This site broke while Cookie Jar was on: page reloaded repeatedly · until ${end}`]);
  assert.deepEqual(await again.locator('.cust-paused-reason').allTextContents(),
    ['Automatic Banner handling off here: banner kept returning · breaks repeatedly']);
  assert.equal(await again.locator('.cust-domain-hint').textContent(), 'Cookie names kept for a report: <b>x</b>, _fbp');
  assert.equal(await again.locator('b').count(), 0, 'a stored name shows as text');
  assert.deepEqual(await mine.locator('button').allTextContents(), ['Resume']);
  assert.deepEqual(await again.locator('button').allTextContents(), ['Resume', 'Copy report']);
  // The per-site rule of the paused site is not applied while it is paused (G8).
  const rule = page.locator('.cust-domain-item', { hasText: 'mine.test' });
  assert.equal(await rule.locator('.cust-domain-paused').textContent(), 'not applied while paused');

  await mine.getByRole('button', { name: 'Resume' }).click();
  await mine.waitFor({ state: 'detached' });
  await auto.getByRole('button', { name: 'Resume' }).click();
  await auto.waitFor({ state: 'detached' });
  assert.equal((await pausedSites()).includes('mine.test'), false, 'the person\'s pause is gone');
  assert.equal((await readLocal('autoPauses'))['auto.test'], undefined, 'the automatic pause is gone');
  await rule.locator('.cust-domain-paused').waitFor({ state: 'detached' });
  await trackerGoes(t, 'mine.test');
  await trackerGoes(t, 'auto.test');
});

test('paused-list: a read that changes nothing redraws nothing; a redraw keeps keyboard focus on the same site\'s same button, or puts it on the list\'s heading', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([resume(['focus-a.test', 'focus-b.test', 'focus-c.test']), removeSync('customRules')]));
  await pause(['focus-b.test']);
  await writeSync({ customRules: { domains: [{ domain: 'focus-c.test', overrides: {} }], maxAgeDays: null, blockedPatterns: [] } });
  const page = await openRules(t);
  const b = pausedRow(page, 'focus-b.test');
  await b.waitFor();
  const rule = page.locator('.cust-domain-item', { hasText: 'focus-c.test' });
  await rule.waitFor();
  // Where focus is: a button's site and label, or an element's id.
  const focused = () => page.evaluate(() => {
    const el = document.activeElement;
    if (el?.tagName !== 'BUTTON') return el?.id || el?.tagName;
    return [el.closest('.cust-paused-item, .cust-domain-item')?.querySelector('.cust-domain-name')?.textContent, el.textContent];
  });

  // Reads that change nothing, as a call's writes to session storage bring every 20 s
  // (renderPaused is what the page runs for each): the button keeps focus, and stays the
  // same element.
  const resumeB = b.getByRole('button', { name: 'Resume' });
  await resumeB.focus();
  const element = await resumeB.elementHandle();
  for (let i = 0; i < 3; i++) await page.evaluate(() => renderPaused());
  assert.equal(await page.evaluate((el) => el.isConnected && document.activeElement === el, element), true, 'nothing redrawn, focus kept');

  // The list changes (a site paused elsewhere): focus is on the same site's same button.
  await pause(['focus-a.test']);
  await pausedRow(page, 'focus-a.test').waitFor();
  await page.waitForFunction((el) => !el.isConnected, element);
  assert.deepEqual(await focused(), ['focus-b.test', 'Resume']);

  // A per-site rule's ×, while its site is paused and the rule redrawn.
  await rule.getByRole('button', { name: '×' }).focus();
  await pause(['focus-c.test']);
  await rule.locator('.cust-domain-paused').waitFor();
  await pausedRow(page, 'focus-c.test').waitFor();
  assert.deepEqual(await focused(), ['focus-c.test', '×']);

  // The button's site leaves the list: focus goes to the list's heading.
  await resumeB.focus();
  await page.keyboard.press('Enter');
  await b.waitFor({ state: 'detached' });
  await page.waitForFunction(() => document.activeElement?.id === 'custPausedHeading');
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
  const page = await openRules(t);
  await Promise.all([pausedRow(page, 'forgot.test').waitFor(), pausedRow(page, 'kept.test').waitFor()]);
  // The result's live region is rendered while empty, so that what it then says is announced.
  assert.deepEqual(await page.evaluate(() => {
    const el = document.getElementById('custForgetStatus');
    return [el.textContent, el.getAttribute('role'), getComputedStyle(el).display];
  }), ['', 'status', 'block'], 'the empty status is rendered');

  const asked = new Promise((resolve) => {
    page.once('dialog', async (dialog) => {
      resolve(dialog.message());
      await dialog.accept();
    });
  });
  await page.click('#custForget');
  assert.equal(await asked, "Forget Cookie Jar's history? Its statistics, diagnostics, automatic pauses and answered-banner records are cleared. Your paused sites, your rules and the sites where you answer banners yourself are kept.");
  const status = page.locator('#custForgetStatus');
  await page.waitForFunction(() => document.getElementById('custForgetStatus').textContent !== '');
  assert.equal(await status.textContent(),
    'Cleared statistics, diagnostics, automatic pauses and answered-banner records. Kept your paused sites, your rules and the sites where you answer banners yourself.');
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
