// The settings pages write through one writer that reads the stored value again first, and
// follow storage changes (D-26, story G2): a page left open shows a change made elsewhere,
// never writes its old settings over it (findings M3, M8), and says so when a save cannot
// be stored. Pages open as tabs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.js';
import { prepareExtension, launch, openPopup, tabIdOf, waitForSettled } from './harness.js';

const NOT_SAVED = 'The change was not saved. Try again.';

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
const prefs = () => ctx.sw.evaluate(async () => CookiePrefs.mergePrefs((await chrome.storage.sync.get('preferences')).preferences));
const resetPrefs = () => ctx.sw.evaluate(() => chrome.storage.sync.set({ preferences: CookiePrefs.DEFAULT_PREFS }));

// From now on the page's chrome.storage.sync writes fail, as a write over the quota does.
const failWrites = (page) => page.evaluate(() => {
  chrome.storage.sync.set = () => Promise.reject(new Error('test: QUOTA_BYTES_PER_ITEM quota exceeded'));
});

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

// The full page's Sites, once it has drawn the stored sites (the All tab's count).
async function openSites(t) {
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#sites');
  await page.waitForFunction(() => /^\d+$/.test(document.querySelector('#sitesTabs [data-tab="all"] .n')?.textContent ?? ''));
  return page;
}

// path on host in a new tab, once the engine is done with it.
async function openWebPage(t, host, path) {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url(host, path));
  await waitForSettled(ctx.sw, await tabIdOf(ctx.sw, page));
  return page;
}

// Per-site rules whose sync item (key and JSON) is just under Chrome's 8,192-byte quota.
function rulesNearQuota() {
  const rules = { domains: [], maxAgeDays: null, blockedPatterns: [] };
  const size = () => 'customRules'.length + JSON.stringify(rules).length;
  for (let i = 0; size() < 8192 - 40; i++) rules.blockedPatterns.push(`near_quota_${String(i).padStart(4, '0')}`);
  return rules;
}

test('settings-consistency: the open full page shows auto-reject turned off in the popup, and a row flipped there keeps it; a rule save over the sync item quota says so and stores nothing', { timeout: 90000 }, async (t) => {
  t.after(() => Promise.all([resetPrefs(), removeSync('customRules')]));
  await resetPrefs();
  await removeSync('customRules');

  // 1. The full page, open on its settings.
  const full = await openExtensionPage(t, 'fullpage/fullpage.html');
  await full.click('#nav-settings');
  await full.waitForFunction(() => document.getElementById('fp-tog-banners').checked && document.getElementById('fp-tog-trackers').checked);

  // 2. Auto-reject is turned off in the popup, on all sites.
  const web = await openWebPage(t, 'settings.test', '/cwarn.html');
  const popup = await openPopup(ctx, web);
  t.after(() => popup.close());
  await popup.locator('#rows .cookie-toggle:has(#tog-banners)').click();
  await popup.locator('#askButtons button', { hasText: 'Off on all sites' }).click();
  await until('auto-reject is off', async () => (await prefs()).autoConsent.enabled === false);
  // The full page follows: its switch shows the change, with nothing opened again.
  await full.bringToFront();
  await full.waitForFunction(() => document.getElementById('fp-tog-banners').checked === false);

  // 3. A row flipped on the full page: auto-reject keeps the popup's value.
  await full.click('#fp-tog-trackers');
  await until('the trackers row is off', async () => (await prefs()).simple.optional === true);
  assert.equal((await prefs()).autoConsent.enabled, false, "auto-reject keeps the popup's value");

  // 4. A rule save over the sync item quota says so, and the stored rules are unchanged.
  const nearQuota = rulesNearQuota();
  await writeSync({ customRules: nearQuota });
  await full.click('#nav-settings');
  await full.click('#extraAddName');
  await full.waitForFunction((n) => document.querySelectorAll('.cust-pattern-chip').length === n, nearQuota.blockedPatterns.length);
  // A wildcard: an exact name Cookie Jar keeps would ask first (custom-pattern-preview).
  const crossing = `quota_crossing_${'x'.repeat(60)}*`;
  await full.fill('#custPatternInput', crossing);
  await full.click('#custAddPattern');
  await full.locator('#custPatternPreview').getByRole('button', { name: 'Add pattern' }).click();
  const message = full.locator('#extraNamesStatus');
  await message.waitFor();
  assert.equal(await message.textContent(), NOT_SAVED);
  assert.deepEqual(await readSync('customRules'), nearQuota, 'the stored rules are unchanged');
  assert.equal(await full.locator('.cust-pattern-chip', { hasText: crossing }).count(), 0, 'the page shows the stored rules');
  assert.equal(await full.inputValue('#custPatternInput'), crossing, 'what was typed stays, to try again');
  assert.equal(await full.locator('.cust-pattern-chip').count(), nearQuota.blockedPatterns.length);
});

test('settings-saved: a switch saves at once, "Saved" shows beside it for a few seconds, and the popup shows the same', { timeout: 90000 }, async (t) => {
  t.after(resetPrefs);
  await resetPrefs();
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings');
  await page.waitForFunction(() => document.getElementById('fp-tog-banners').checked);
  await page.click('#fp-tog-banners');
  await until('auto-reject is off', async () => (await prefs()).autoConsent.enabled === false);
  const saved = page.locator('#fp-saved-banners');
  assert.deepEqual([await saved.textContent(), await saved.getAttribute('role')], ['Saved', 'status']);
  await page.waitForFunction(() => document.getElementById('fp-saved-banners').textContent === '', null, { timeout: 5000 });
  const popup = await openPopup(ctx, await openWebPage(t, 'settings.test', '/plain.html'));
  t.after(() => popup.close());
  assert.equal(await popup.isChecked('#tog-banners'), false);
});

test('settings-automation: Apply automatically and Run on local development sites save at once; with Apply automatically off the tracker and site-preference switches go inactive', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  await resetPrefs();
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/automation');
  // Drawn first: a click on the still-unchecked default would turn Apply automatically on.
  await page.waitForFunction(() => document.getElementById('fp-tog-autoApply').checked);
  await page.click('#fp-tog-autoApply');
  await until('autoApply is off', async () => (await prefs()).autoApply === false);
  await page.waitForFunction(() => document.getElementById('fp-tog-trackers').getAttribute('aria-disabled') === 'true' && !document.getElementById('fp-note-trackers').hidden);
  await page.click('#fp-tog-runOnLocalSites');
  await until('runOnLocalSites is on', async () => (await prefs()).runOnLocalSites === true);
  assert.equal(await page.textContent('#fp-saved-runOnLocalSites'), 'Saved');
});

test('settings-kinds-inactive: with Apply automatically off the kinds that can be deleted go inactive too, under one note, and a click changes nothing', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  await resetPrefs();
  await ctx.sw.evaluate(() => chrome.storage.sync.set({ preferences: { ...CookiePrefs.DEFAULT_PREFS, autoApply: false } }));
  const stored = await prefs();
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/cookie-kinds');
  await page.click('#kindsOpen');
  const inactive = () => page.locator('#kindsList input').evaluateAll((els) => els.filter((el) => el.getAttribute('aria-disabled') === 'true').map((el) => el.dataset.kind));
  await page.locator('#fp-note-kinds').waitFor();
  assert.deepEqual(await inactive(), ['functional', 'analytics', 'tracking', 'advertising'], 'the locked kinds are disabled as before');
  assert.equal(await page.textContent('#fp-note-kinds'), 'Apply automatically is off in Settings');
  const analytics = page.locator('#kindsList input[data-kind="analytics"]');
  assert.match(await analytics.getAttribute('aria-describedby'), / fp-note-kinds$/);
  await analytics.click({ force: true });
  await analytics.press('Space');
  await sleep(500);
  assert.deepEqual([await analytics.isChecked(), await prefs()], [false, stored], 'nothing changed');
  // Once it is on again, they act.
  await page.click('#fp-tog-autoApply');
  await page.waitForFunction(() => document.getElementById('fp-note-kinds').hidden);
  assert.deepEqual(await inactive(), []);
  await analytics.click();
  await until('analytics is kept', async () => (await prefs()).categories.analytics === true);
});

const kindsShown = (page) => page.locator('#kindsList .kind-row').evaluateAll((rows) => rows.map((r) => {
  const input = r.querySelector('input');
  return [r.querySelector('.t').textContent, input.checked, input.disabled, r.querySelector('.tag')?.textContent ?? ''];
}));

test('settings-kinds: opening the kinds changes nothing and shows what applies now; the first change stores advanced with every kind', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  await resetPrefs();
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/cookie-kinds');
  const before = await readAllSync();
  await page.click('#kindsOpen');
  assert.equal(await page.textContent('#kindsOpen'), 'Hide the kinds');
  assert.deepEqual(await kindsShown(page), [['Necessary', true, true, 'Always kept'], ['Session', true, true, 'Always kept'], ['Authentication', true, true, 'Always kept'],
    ['Functional', true, false, ''], ['Analytics', false, false, ''], ['Tracking', false, false, ''], ['Advertising', false, false, '']]);
  await sleep(500);
  assert.deepEqual(await readAllSync(), before, 'opening the list wrote nothing');
  assert.equal(await page.locator('#kindsSimple').isVisible(), false);
  await page.click('#kindsList input[data-kind="analytics"]');
  await until('advanced is stored', async () => (await prefs()).mode === 'advanced');
  const { categories } = await prefs();
  assert.deepEqual([categories.necessary, categories.session, categories.authentication, categories.functional, categories.analytics, categories.tracking, categories.advertising],
    [true, true, true, true, true, false, false]);
  assert.equal(await page.textContent('#kindsList .kind-row[data-kind="analytics"] .saved'), 'Saved');
  await page.waitForFunction(() => document.getElementById('fp-tog-trackers').indeterminate && document.getElementById('fp-state-trackers').textContent === 'Mixed');
  assert.equal(await page.locator('#kindsSimple').isVisible(), true);
});

test('settings-kinds-simple: "Back to the simple switches" says which kinds change and stores mode simple only when confirmed', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  const defaults = await ctx.sw.evaluate(() => CookiePrefs.DEFAULT_PREFS);
  await writeSync({ preferences: { ...defaults, mode: 'advanced', categories: { ...defaults.categories, analytics: true } } });
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/cookie-kinds');
  await page.click('#kindsSimple');
  assert.equal(await page.textContent('#askText'), 'Use the simple switches again? This changes: Analytics will be deleted.');
  assert.deepEqual(await page.locator('#askButtons button').allTextContents(), ['Use the simple switches', 'Cancel']);
  await page.click('#askButtons button:has-text("Cancel")');
  await sleep(300);
  assert.equal((await prefs()).mode, 'advanced');
  await page.click('#kindsSimple');
  await page.click('#askButtons button:has-text("Use the simple switches")');
  await until('simple is stored', async () => (await prefs()).mode === 'simple');
  assert.equal((await prefs()).categories.analytics, true, 'the kinds stay stored as they were');
});

test('settings-kinds-not-saved: a kind that cannot be stored says so and goes back', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  await resetPrefs();
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/cookie-kinds');
  await page.click('#kindsOpen');
  await failWrites(page);
  await page.click('#kindsList input[data-kind="analytics"]');
  await page.waitForFunction((text) => document.querySelector('#kindsList .kind-row[data-kind="analytics"] .saved').textContent === text, NOT_SAVED);
  assert.equal(await page.isChecked('#kindsList input[data-kind="analytics"]'), false);
  assert.equal((await prefs()).mode, 'simple');
});

test('settings-kinds-quick: two kinds clicked back to back are both stored, even when the switches are drawn again before the second one is written', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  await resetPrefs();
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/cookie-kinds');
  await page.click('#kindsOpen');
  // The page's writes wait until the test lets them go, so the second click's write waits
  // behind the first, as on a slow store.
  await page.evaluate(() => {
    const set = chrome.storage.sync.set.bind(chrome.storage.sync);
    const held = new Promise((resolve) => { window.testLetWritesGo = resolve; });
    chrome.storage.sync.set = (items) => held.then(() => set(items));
  });
  await page.click('#kindsList input[data-kind="analytics"]');
  await page.click('#kindsList input[data-kind="tracking"]');
  // The switches are drawn from what is stored before the writes land, as the first save's
  // drawing or a change followed from elsewhere draws them.
  await page.evaluate(() => FullPageSettings.render());
  await page.evaluate(() => window.testLetWritesGo());
  await until('both writes are done', async () => (await page.textContent('#kindsList .kind-row[data-kind="tracking"] .saved')) === 'Saved');
  const { mode, categories } = await prefs();
  assert.equal(mode, 'advanced');
  assert.deepEqual([categories.analytics, categories.tracking], [true, true], 'both clicks are stored');
  await page.waitForFunction(() => document.querySelector('#kindsList input[data-kind="analytics"]').checked
    && document.querySelector('#kindsList input[data-kind="tracking"]').checked);
});

test("settings-parts: the six parts are listed under Settings; opening Settings marks the first and leaves the address alone; a chosen part is marked and scrolled as near the top of the card as it can go; the person's scrolling marks the part in view, and the last one at the card's end; reload and Back keep it", { timeout: 60000 }, async (t) => {
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings');
  await page.setViewportSize({ width: 1280, height: 650 });
  const parts = page.locator('#settingsParts a');
  assert.deepEqual(await parts.allTextContents(), ['On every site', 'Cookie kinds', 'Extra rules', 'Automation', 'Backup', 'History']);
  // Resolves once part is marked and the address is hash; placed: and the part's top is at the
  // card's top, or the card is at its end (Backup and History cannot reach the top).
  const markedAt = (part, hash, placed = true) => page.waitForFunction(([p, h, check]) => {
    const scroller = document.querySelector('#card-settings .card-scroll');
    const atTop = Math.abs(document.getElementById(`part-${p}`).getBoundingClientRect().top - scroller.getBoundingClientRect().top) < 4;
    const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
    return document.querySelector('#settingsParts a[aria-current="location"]')?.dataset.part === p && location.hash === h && (!check || atTop || atEnd);
  }, [part, hash, placed]);
  await markedAt('on-every-site', '#settings');
  await sleep(300);
  assert.equal(new URL(page.url()).hash, '#settings', 'opening Settings writes no part into the address');
  await page.click('#settingsParts a[data-part="backup"]');
  await markedAt('backup', '#settings/backup');
  // The person's own scrolling: the topmost part whose heading is in view, and at the end the last part.
  await page.locator('#card-settings .card-scroll').hover();
  await page.mouse.wheel(0, -5000);
  await markedAt('on-every-site', '#settings/on-every-site', false);
  await page.mouse.wheel(0, 5000);
  await markedAt('history', '#settings/history', false);
  await page.reload();
  await markedAt('history', '#settings/history');
  await page.click('#nav-home');
  await page.locator('#settingsParts').waitFor({ state: 'hidden' });
  await page.goBack();
  await page.waitForFunction(() => !document.getElementById('section-settings').hidden);
  await markedAt('history', '#settings/history');
});

// The part marked in the list, and the address.
const markedPart = (page) => page.evaluate(() => [document.querySelector('#settingsParts a[aria-current="location"]')?.dataset.part, location.hash]);
// Whether part's top is at the card's top, or the card is at its end.
const placedAt = (page, part) => page.evaluate((p) => {
  const scroller = document.querySelector('#card-settings .card-scroll');
  return Math.abs(document.getElementById(`part-${p}`).getBoundingClientRect().top - scroller.getBoundingClientRect().top) < 4
    || scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
}, part);

test('settings-part-focus: opened at #settings/automation, focus is on the Automation heading, and the next Tab reaches Apply automatically', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  await resetPrefs();
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/automation');
  await page.waitForFunction(() => document.activeElement === document.querySelector('#part-automation h2'));
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'fp-tog-autoApply');
  // Back to a part from another section: focus on that part's heading too.
  await page.click('#nav-home');
  await page.goBack();
  await page.waitForFunction(() => document.activeElement === document.querySelector('#part-automation h2'));
  // And Statistics' "What these kinds mean" (#help/kinds): on Help's Kinds of cookie.
  await page.evaluate(() => { location.hash = '#help/kinds'; });
  await page.waitForFunction(() => document.activeElement === document.querySelector('#part-kinds h2'));
});

test('settings-hold-exemption: at #settings/automation (1280x650), a click on Apply automatically keeps Automation marked and the address #settings/automation', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  await resetPrefs();
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/automation');
  await page.setViewportSize({ width: 1280, height: 650 });
  await page.waitForFunction(() => document.getElementById('fp-tog-autoApply').checked);
  assert.deepEqual(await markedPart(page), ['automation', '#settings/automation']);
  // Turning it off shows the notes on the rows above, which grows the card above the part.
  await page.click('#fp-tog-autoApply');
  await until('autoApply is off', async () => (await prefs()).autoApply === false);
  await page.waitForFunction(() => !document.getElementById('fp-note-trackers').hidden);
  await sleep(500);
  assert.deepEqual(await markedPart(page), ['automation', '#settings/automation']);
  assert.equal(await placedAt(page, 'automation'), true, 'Automation is still placed at the top');
});

test('settings-hold-focus-in: focus coming into the card from the list ends the hold, so the next scroll marks the part in view', { timeout: 60000 }, async (t) => {
  // At 1280×650 from the start: History is placed at load, the card at its end.
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(10000);
  await page.setViewportSize({ width: 1280, height: 650 });
  await page.goto(`chrome-extension://${ctx.extensionId}/fullpage/fullpage.html#settings/history`);
  await page.waitForFunction(() => document.querySelector('#settingsParts a[aria-current="location"]')?.dataset.part === 'history');
  assert.equal(await placedAt(page, 'history'), true);
  // Tab from the list's last link into the card.
  await page.focus('#nav-privacy');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.querySelector('#card-settings .card-scroll').contains(document.activeElement)), true, 'focus is in the card');
  await page.locator('#card-settings .card-scroll').evaluate((el) => { el.scrollTop = 0; });
  await page.waitForFunction(() => document.querySelector('#settingsParts a[aria-current="location"]')?.dataset.part === 'on-every-site' && location.hash === '#settings/on-every-site');
});

test('settings-kind-described: a kind\'s switch is described by its description and its Keep or Delete', { timeout: 60000 }, async (t) => {
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/cookie-kinds');
  await page.click('#kindsOpen');
  const described = (kind) => page.evaluate((k) => document.querySelector(`#kindsList input[data-kind="${k}"]`).getAttribute('aria-describedby')
    .split(' ').map((id) => document.getElementById(id).textContent), kind);
  await page.waitForFunction(() => document.getElementById('fp-kind-keep-analytics').textContent !== '');
  const analytics = await described('analytics');
  assert.equal(analytics.length, 2);
  assert.match(analytics[1], /^(Keep|Delete)$/);
  assert.deepEqual((await described('necessary')).slice(1), ['Keep', 'Always kept']);
});

test('settings-at-once: a change made elsewhere shows in Settings at once; a change in Settings is stored at once, and one that cannot be stored says so', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  await resetPrefs();
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings');
  await page.waitForFunction(() => document.getElementById('fp-tog-banners').checked && document.getElementById('fp-tog-functional').checked);
  const stored = await prefs();
  await writeSync({ preferences: { ...stored, autoConsent: { ...stored.autoConsent, enabled: false } } });
  await page.waitForFunction(() => document.getElementById('fp-tog-banners').checked === false);
  await page.click('#fp-tog-functional');
  await until('the change is stored', async () => (await prefs()).simple.functional === false);
  assert.equal((await prefs()).autoConsent.enabled, false, 'the change made elsewhere is kept');
  await failWrites(page);
  await page.click('#fp-tog-functional');
  await page.waitForFunction((text) => document.getElementById('fp-saved-functional').textContent === text, NOT_SAVED);
  assert.equal((await prefs()).simple.functional, false, 'nothing stored');
  assert.equal(await page.isChecked('#fp-tog-functional'), false, 'the switch went back');
});

test('settings-rules: the open full page shows a rule that arrives by sync, and its next edit keeps it', { timeout: 60000 }, async (t) => {
  t.after(() => removeSync('customRules'));
  const first = { domain: 'first.example', overrides: {} };
  const second = { domain: 'second.example', overrides: { tracking: false } };
  await writeSync({ customRules: { domains: [first], maxAgeDays: null, blockedPatterns: [] } });
  const page = await openSites(t);
  await page.locator('#sitesList > li[data-site="first.example"]').waitFor();

  // A rule for second.example arrives by sync (another device, or an import in Settings).
  await writeSync({ customRules: { domains: [first, second], maxAgeDays: null, blockedPatterns: [] } });
  await page.locator('#sitesList > li[data-site="second.example"]').waitFor();
  assert.equal(await page.textContent('#sitesTabs [data-tab="rules"]'), 'With rules 2');

  // The person adds a pattern in Settings and allows analytics on first.example in Sites: the
  // rule that arrived stays.
  await page.click('#nav-settings');
  await page.click('#extraAddName');
  await page.fill('#custPatternInput', 'my_cookie*');
  await page.click('#custAddPattern');
  await page.locator('#custPatternPreview').getByRole('button', { name: 'Add pattern' }).click();
  await until('the pattern is saved', async () => (await readSync('customRules')).blockedPatterns.includes('my_cookie*'));
  await page.click('#nav-sites');
  const firstRow = page.locator('#sitesList > li[data-site="first.example"]');
  await firstRow.getByRole('button', { name: 'Edit rules' }).click();
  await firstRow.locator('button[data-action="analytics:allow"]').click();
  await until('analytics is allowed on first.example', async () => (await readSync('customRules')).domains[0].overrides.analytics === true);
  assert.deepEqual(await readSync('customRules'), {
    domains: [{ domain: 'first.example', overrides: { analytics: true } }, second],
    maxAgeDays: null,
    blockedPatterns: ['my_cookie*'],
  });
});
