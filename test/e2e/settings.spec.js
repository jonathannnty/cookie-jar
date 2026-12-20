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

// The full page's Customize view, once the page has read the rules.
async function openRules(t) {
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  await page.waitForFunction(() => /^\d+ rules? active$/.test(document.getElementById('custRuleCount').textContent));
  await page.click('#btnCustomize');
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
  await full.click('#btnSettings');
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
  await full.locator('#settingsOverlay .fp-toggle:has(#fp-tog-trackers)').click();
  await until('the trackers row is off', async () => (await prefs()).simple.optional === true);
  assert.equal((await prefs()).autoConsent.enabled, false, "auto-reject keeps the popup's value");

  // 4. A rule save over the sync item quota says so, and the stored rules are unchanged.
  const nearQuota = rulesNearQuota();
  await writeSync({ customRules: nearQuota });
  await full.click('#btnSettingsClose');
  await full.click('#btnCustomize');
  await full.waitForFunction((n) => document.querySelectorAll('.cust-pattern-chip').length === n, nearQuota.blockedPatterns.length);
  // A wildcard: an exact name Cookie Jar keeps would ask first (custom-pattern-preview).
  const crossing = `quota_crossing_${'x'.repeat(60)}*`;
  await full.fill('#custPatternInput', crossing);
  await full.click('#custAddPattern');
  await full.locator('#custPatternPreview').getByRole('button', { name: 'Add pattern' }).click();
  const message = full.locator('#custRulesError');
  await message.waitFor();
  assert.equal(await message.textContent(), NOT_SAVED);
  assert.deepEqual(await readSync('customRules'), nearQuota, 'the stored rules are unchanged');
  assert.equal(await full.locator('.cust-pattern-chip', { hasText: crossing }).count(), 0, 'the page shows the stored rules');
  assert.equal(await full.inputValue('#custPatternInput'), crossing, 'what was typed stays, to try again');
  assert.equal(await full.textContent('#custRuleCount'), `${nearQuota.blockedPatterns.length} rules active`);
});

test('settings-options: Options shows a change made elsewhere at once and keeps the person\'s unsaved one; Save writes only that; a save that cannot be stored says so', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  await resetPrefs();
  const page = await openExtensionPage(t, 'options/options.html');
  await page.waitForFunction(() => document.getElementById('autoConsentEnabled').checked && document.getElementById('simpleFunctional').checked);

  // The person turns Site preferences off, and has not saved.
  await page.locator('#sectionSimple .pref-row:has(#simpleFunctional) .toggle').click();
  assert.equal(await page.textContent('#saveStatus'), 'Unsaved changes');
  // Auto-reject is turned off elsewhere (the popup, or another device by sync).
  const stored = await prefs();
  await writeSync({ preferences: { ...stored, autoConsent: { ...stored.autoConsent, enabled: false } } });
  await page.waitForFunction(() => document.getElementById('autoConsentEnabled').checked === false);
  assert.equal(await page.isChecked('#simpleFunctional'), false, 'the unsaved change stays');

  // Save writes the person's change onto what is stored now: auto-reject stays off.
  await page.click('#btnSave');
  await until('the change is saved', async () => (await prefs()).simple.functional === false);
  assert.equal((await prefs()).autoConsent.enabled, false, 'the change made elsewhere is kept');
  assert.equal(await page.textContent('#saveStatus'), 'Saved ✓');

  // A save that cannot be stored says so, stores nothing, and the change stays to save again.
  await failWrites(page);
  await page.locator('#sectionSimple .pref-row:has(#simpleOptional) .toggle').click();
  await page.click('#btnSave');
  await page.waitForFunction((text) => document.getElementById('saveStatus').textContent === text, NOT_SAVED);
  assert.equal((await prefs()).simple.optional, false, 'nothing stored');
  assert.equal(await page.isChecked('#simpleOptional'), true, 'the change stays on the page');
});

test('settings-rules: the open full page shows a rule that arrives by sync, and its next edit keeps it', { timeout: 60000 }, async (t) => {
  t.after(() => removeSync('customRules'));
  const first = { domain: 'first.example', overrides: {} };
  const second = { domain: 'second.example', overrides: { tracking: false } };
  await writeSync({ customRules: { domains: [first], maxAgeDays: null, blockedPatterns: [] } });
  const page = await openRules(t);
  await page.locator('.cust-domain-name', { hasText: 'first.example' }).waitFor();

  // A rule for second.example arrives by sync (another device, or an import in Options).
  await writeSync({ customRules: { domains: [first, second], maxAgeDays: null, blockedPatterns: [] } });
  await page.locator('.cust-domain-name', { hasText: 'second.example' }).waitFor();
  assert.equal(await page.textContent('#custRuleCount'), '2 rules active');

  // The person adds a pattern and allows analytics on first.example: the rule that arrived stays.
  await page.fill('#custPatternInput', 'my_cookie*');
  await page.click('#custAddPattern');
  await page.locator('#custPatternPreview').getByRole('button', { name: 'Add pattern' }).click();
  await until('the pattern is saved', async () => (await readSync('customRules')).blockedPatterns.includes('my_cookie*'));
  await page.locator('.cust-domain-item', { hasText: 'first.example' }).locator('.cust-cat-chip', { hasText: 'Analytics' }).click();
  await until('analytics is allowed on first.example', async () => (await readSync('customRules')).domains[0].overrides.analytics === true);
  assert.deepEqual(await readSync('customRules'), {
    domains: [{ domain: 'first.example', overrides: { analytics: true } }, second],
    maxAgeDays: null,
    blockedPatterns: ['my_cookie*'],
  });
});
