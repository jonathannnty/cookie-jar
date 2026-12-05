// Options and the full page (stories G8, H8, H11). The full page's Back returns to the
// tab it was opened from (?from=<tabId>) and never navigates. Its settings are the
// popup's three rows. Per-site rules are keyed by site, and stored strings show as
// text. Both pages export the same format, pauses included, and import through the
// normalisers typed input goes through: a malformed file writes nothing, and an import
// whose pauses the worker refuses or does not answer never shows success. Options shows
// the categories Cookie Jar always keeps as "Always kept". Pages open as tabs.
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
const pausedSites = () => ctx.sw.evaluate(async () => (await CJMessages.handle({ type: 'GET_PAUSES', incognito: false }, {})).sites);
const resume = (sites) => ctx.sw.evaluate(
  (list) => Promise.all(list.map((site) => CJMessages.handle({ type: 'RESUME_SITE', site, incognito: false }, {}))),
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
const IMPORTS = {
  options: { path: 'options/options.html', input: '#importFile', status: '#saveStatus', ok: 'Imported ✓', failed: 'Import failed — invalid file' },
  fullpage: { path: 'fullpage/fullpage.html', input: '#fpImportFile', status: '#fpImportSettings', ok: '✓ Imported', failed: '✗ Invalid file' },
};

// Imports file (an object, as JSON, or text as it is) on the page. Resolves with every
// text its status showed, once one says the import worked or failed.
async function importOn(page, which, file) {
  const { input, status, ok, failed } = IMPORTS[which];
  await page.evaluate((selector) => {
    const el = document.querySelector(selector);
    window.__statusTexts = [];
    window.__statusObserver?.disconnect();
    window.__statusObserver = new MutationObserver(() => window.__statusTexts.push(el.textContent));
    window.__statusObserver.observe(el, { childList: true, characterData: true, subtree: true });
  }, status);
  const text = typeof file === 'string' ? file : JSON.stringify(file);
  await page.setInputFiles(input, { name: 'cookie-jar-settings.json', mimeType: 'application/json', buffer: Buffer.from(text) });
  await page.waitForFunction((outcomes) => outcomes.some((o) => window.__statusTexts.includes(o)), [ok, failed]);
  return page.evaluate(() => window.__statusTexts);
}

// The JSON that a click on the page's export button downloads.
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
  // Another tab was used since: Back goes to the tab by its id, not to the last one used.
  const other = await ctx.context.newPage();
  t.after(() => other.close());
  await other.goto(server.url('other.test', '/plain.html'));
  await other.bringToFront();
  const fullPage = await openFullPageFrom(t, from);
  const fullPageId = await tabIdOf(ctx.sw, fullPage);
  const tabsBefore = (await allTabs()).filter((tab) => tab.id !== fullPageId);

  const navigations = await clickBack(fullPage);
  assert.equal(await tabOf(fullPageId), null, 'the full page closed');
  const originTab = await tabOf(from);
  assert.equal(originTab.active, true, 'the tab it came from is active');
  assert.equal(originTab.url, url, "that tab's URL is unchanged");
  assert.deepEqual(navigations, [], 'the full page did not navigate');
  assert.deepEqual(await allTabs(), tabsBefore, 'no other tab opened, closed or navigated');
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
  assert.deepEqual(await page.locator('#settingsOverlay .fp-toggle').evaluateAll((els) => els.map((el) => el.dataset.flavor)), ['choc', 'mm', 'matcha']);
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

test('fullpage-stats: a logged category shows as text in the chart\'s tooltip', { timeout: 60000 }, async (t) => {
  t.after(() => ctx.sw.evaluate(() => chrome.storage.local.remove('blockedLog')));
  // The markup-like category's slice comes second: the donut's hit test misses a slice
  // that wraps past 0 rad, as the first one does.
  await ctx.sw.evaluate((now) => chrome.storage.local.set({
    blockedLog: [
      { ts: now, domain: 'a.example', category: 'tracking' },
      { ts: now, domain: 'b.example', category: 'tracking' },
      { ts: now, domain: 'c.example', category: '<img src=x>' },
    ],
  }), Date.now());
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  await page.click('#btnStats');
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
  await ctx.sw.evaluate(() => CJMessages.handle({ type: 'IMPORT_PAUSES', sites: ['exported.example'], mode: 'merge' }, {}));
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

  test(`${which}-import: a refused or unanswered IMPORT_PAUSES shows the import failed, never success, and writes nothing`, { timeout: 60000 }, async (t) => {
    t.after(() => Promise.all([answerImportsAsUsual(), resetPrefs(), removeSync('customRules'), resume(['refused.example'])]));
    await resetPrefs();
    const page = await openExtensionPage(t, IMPORTS[which].path);
    const before = await readAllSync();
    const file = {
      version: 1,
      preferences: { mode: 'advanced' },
      customRules: { domains: [{ domain: 'rules.example', overrides: {} }], maxAgeDays: null, blockedPatterns: [] },
      pausedSites: ['refused.example'],
    };
    for (const answer of ['refuse', 'fail']) {
      await answerImports(answer);
      const texts = await importOn(page, which, file);
      assert.ok(texts.includes(IMPORTS[which].failed), `${answer}: the import failed: ${JSON.stringify(texts)}`);
      assert.ok(!texts.includes(IMPORTS[which].ok), `${answer}: no success shows: ${JSON.stringify(texts)}`);
      assert.deepEqual(await readAllSync(), before, `${answer}: nothing written`);
    }
  });

  test(`${which}-import: a malformed file shows the import failed and writes nothing`, { timeout: 60000 }, async (t) => {
    t.after(() => Promise.all([resetPrefs(), removeSync('customRules')]));
    await resetPrefs();
    const page = await openExtensionPage(t, IMPORTS[which].path);
    const before = await readAllSync();
    const MALFORMED = [
      '{not json',
      '[]',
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
