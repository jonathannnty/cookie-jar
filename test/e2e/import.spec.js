// Import preview and pattern preview (stories H11, B11). Options and the full page show
// what a settings file would change before anything is written: its HTML shows as text,
// its __proto__ and constructor keys reach no prototype, and its pauses merge or replace
// the person's. A pattern, typed or in a file, first lists the stored cookies it would
// delete, by name and site and never by value, and is written only once confirmed; an
// exact name Cookie Jar keeps to protect sign-ins and settings asks first, and leaves the
// floor only after its own Delete {name} (task-23-round-1-findings F1). An import's one set
// stores all of its keys or none, in Chrome itself (F4). Files load from
// test/fixtures/import/. Pages open as tabs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { prepareExtension, launch } from './harness.js';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'import');
const HTML = '<img src=x onerror=alert(1)>';

let ctx;

before(async () => {
  ctx = await launch({ extensionDir: await prepareExtension() });
  // The popup's first-open view and the full page's welcome have been answered.
  await ctx.sw.evaluate(() => chrome.storage.local.set({ notices: { firstOpen: 'shown', welcome: 'shown' } }));
});

after(async () => {
  await ctx?.close();
});

// chrome.storage.sync, read and written in the worker.
const readSync = (key) => ctx.sw.evaluate(async (k) => (await chrome.storage.sync.get(k))[k], key);
const readAllSync = () => ctx.sw.evaluate(() => chrome.storage.sync.get(null));
const writeSync = (items) => ctx.sw.evaluate((i) => chrome.storage.sync.set(i), items);
const removeSync = (keys) => ctx.sw.evaluate((k) => chrome.storage.sync.remove(k), keys);
const resetPrefs = () => ctx.sw.evaluate(() => chrome.storage.sync.set({ preferences: CookiePrefs.DEFAULT_PREFS }));

// The sites paused outside incognito, as the worker lists them; a pause and a resume of each.
const pausedSites = () => ctx.sw.evaluate(async () => (await CJMessages.handle({ type: 'GET_PAUSES', incognito: false }, { url: chrome.runtime.getURL('popup/popup.html') })).sites);
const pause = (sites) => ctx.sw.evaluate((list) => CJMessages.handle({ type: 'IMPORT_PAUSES', sites: list, mode: 'merge' }, { url: chrome.runtime.getURL('popup/popup.html') }), sites);
const resume = (sites) => ctx.sw.evaluate(
  (list) => Promise.all(list.map((site) => CJMessages.handle({ type: 'RESUME_SITE', site, incognito: false }, { url: chrome.runtime.getURL('popup/popup.html') }))),
  sites,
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
// Any dialog it opens (an alert from markup that ran) is recorded in dialogs, and dismissed.
async function openExtensionPage(t, pagePath) {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(10000);
  page.dialogs = [];
  page.on('dialog', (dialog) => {
    page.dialogs.push(dialog.message());
    dialog.dismiss().catch(() => {});
  });
  await page.goto(`chrome-extension://${ctx.extensionId}/${pagePath}`);
  return page;
}

// Each page's import: where it opens, its file input, preview and buttons, and where it
// says the import worked.
const PAGES = {
  options: {
    path: 'options/options.html', open: async () => {},
    input: '#importFile', preview: '#importPreview', changes: '#importChanges', merge: '#importMerge', replace: '#importReplace',
    confirm: '#importConfirm', cancel: '#importCancel', status: '#saveStatus', ok: 'Imported ✓',
  },
  fullpage: {
    path: 'fullpage/fullpage.html', open: (page) => page.click('#nav-settings'),
    input: '#fpImportFile', preview: '#fpImportPreview', changes: '#fpImportChanges', merge: '#fpImportMerge', replace: '#fpImportReplace',
    confirm: '#fpImportConfirm', cancel: '#fpImportCancel', status: '#fpImportSettings', ok: '✓ Imported',
  },
};

// Chooses the fixture on the page, and resolves once its preview shows.
async function choose(page, which, fixture) {
  const { input, preview, changes } = PAGES[which];
  // A preview shown before is not this file's.
  await page.evaluate((list) => document.querySelector(list).replaceChildren(), changes);
  await page.setInputFiles(input, path.join(FIXTURES, fixture));
  await page.waitForFunction(({ box, list }) => ((el) => (el.tagName === 'DIALOG' ? el.open : !el.hidden))(document.querySelector(box))
    && document.querySelector(list).childElementCount > 0, { box: preview, list: changes });
}

// The preview as the page shows it: [{area, text, matches}], each change under its area's
// heading, with the cookies a new pattern would delete (each "name on site").
const previewOf = (page, which) => page.evaluate((list) => {
  const shown = [];
  let area = null;
  for (const el of document.querySelector(list).children) {
    if (/^H\d$/.test(el.tagName)) area = el.textContent;
    else if (el.tagName === 'UL') {
      for (const item of el.children) {
        shown.push({ area, text: item.firstChild.textContent, matches: [...item.querySelectorAll('ul li')].map((li) => li.textContent) });
      }
    }
  }
  return shown;
}, PAGES[which].changes);
const linesOf = async (page, which) => (await previewOf(page, which)).filter((e) => e.area !== 'Not imported').map((e) => [e.area, e.text]);

for (const which of ['options', 'fullpage']) {
  test(`import-preview (${which}): a hostile file shows what it would change, as text, and nothing is written before Import; then it is stored normalised, reaching no prototype`, { timeout: 90000 }, async (t) => {
    t.after(() => Promise.all([resetPrefs(), removeSync('customRules'), resume(['mine.example', 'legacy.example', 'paused.example'])]));
    await resetPrefs();
    await writeSync({ customRules: { domains: [{ domain: 'old.example', overrides: {} }], maxAgeDays: null, blockedPatterns: ['gone*'] } });
    await pause(['mine.example']);
    const page = await openExtensionPage(t, PAGES[which].path);
    const { preview, changes, merge, replace, confirm, cancel, status, ok } = PAGES[which];
    await PAGES[which].open(page);
    const stored = await readAllSync();
    const paused = await pausedSites();
    const nothingWritten = async (when) => {
      assert.deepEqual(await readAllSync(), stored, `${when}: nothing written`);
      assert.deepEqual(await pausedSites(), paused, `${when}: no pause changed`);
    };

    await choose(page, which, 'hostile.json');
    const kept = ['Cookies kept to protect sign-ins and settings', 'remember_me stays kept to protect sign-ins and settings'];
    const merged = [
      kept,
      ['Preferences', 'Automatically reject cookie consent banners: on → off'],
      ['Preferences', 'Optional cookies (Simple): off → on'],
      ['Preferences', 'Analytics (Advanced): off → on'],
      ['Per-site rules', 'Add a rule for hostile.example: Tracking blocked'],
      ['Per-site rules', 'Remove the rule for old.example'],
      ...['*session*', '*token*', '*sid*', '*_id', HTML, 'remember_me'].map((p) => ['Block by cookie name', `Add the pattern ${p}`]),
      ['Block by cookie name', 'Remove the pattern gone*'],
      ['Paused sites', 'Pause legacy.example'],
      ['Paused sites', 'Pause paused.example'],
    ];
    assert.deepEqual(await linesOf(page, which), merged);
    // remember_me, which the file would take off the floor, asks its own question in typed
    // input's words, and starts unconfirmed (F1).
    const deleteName = page.locator(changes).getByRole('button', { name: 'Delete remember_me', exact: true });
    const question = 'Delete remember_me even though Cookie Jar keeps it to protect sign-ins and settings?';
    assert.equal(await page.locator(changes).getByText(question, { exact: true }).count(), 1);
    assert.equal(await deleteName.getAttribute('aria-pressed'), 'false');
    // What the file held that is not imported shows too, as text.
    const notImported = (await previewOf(page, which)).filter((e) => e.area === 'Not imported').map((e) => e.text);
    assert.ok(notImported.includes(`Not imported: the rule for “${HTML}”, which names no site.`), JSON.stringify(notImported));
    assert.ok(notImported.includes('Not imported: the rule for “co.uk”, which names no site.'), 'G8');
    assert.ok(notImported.includes('Not imported: the pattern “*”. Use a full cookie name, or a pattern with at least 3 letters or digits.'));
    // The file's markup is text: no element of it, and no script of it ran.
    assert.equal(await page.locator(`${changes} img, ${changes} b, ${changes} script`).count(), 0, 'no element from the file');
    assert.ok((await page.locator(changes).textContent()).includes(`Add the pattern ${HTML}`));
    await nothingWritten('the preview');

    // Replace: the file's pauses become the person's, so their pause on mine.example would end.
    await page.click(replace);
    assert.deepEqual(await linesOf(page, which), [...merged, ['Paused sites', 'End your pause on mine.example']]);
    assert.equal(await page.getAttribute(replace, 'aria-pressed'), 'true');
    await page.click(merge);
    assert.deepEqual(await linesOf(page, which), merged);
    await nothingWritten('Merge and Replace');

    // Cancel closes it, and writes nothing.
    await page.click(cancel);
    await page.locator(preview).waitFor({ state: 'hidden' });
    await nothingWritten('Cancel');

    // Import stores what the preview showed: with remember_me unconfirmed, its pattern, and
    // the floor keeps the cookie (F1).
    await choose(page, which, 'hostile.json');
    await nothingWritten('the second preview');
    await page.click(confirm);
    await page.waitForFunction(({ sel, text }) => document.querySelector(sel).textContent === text, { sel: status, text: ok });
    const imported = {
      domains: [{ domain: 'hostile.example', overrides: { tracking: false } }],
      maxAgeDays: null,
      blockedPatterns: ['*session*', '*token*', '*sid*', '*_id', HTML, 'remember_me'],
    };
    assert.deepEqual(await readSync('customRules'), imported, 'Import alone takes no name off the floor');
    assert.deepEqual(await readSync('preferences'), await ctx.sw.evaluate(() => CookiePrefs.mergePrefs({
      categories: { tracking: false, analytics: true }, simple: { optional: true }, autoConsent: { enabled: false },
    })));
    const pausedNow = await pausedSites();
    assert.ok(['mine.example', 'legacy.example', 'paused.example'].every((site) => pausedNow.includes(site)), `merged: ${JSON.stringify(pausedNow)}`);
    // No key of the file reached a prototype, on the page or in the worker.
    const polluted = () => ({}).polluted ?? Object.prototype.polluted ?? Object.getPrototypeOf([]).polluted ?? null;
    assert.equal(await page.evaluate(polluted), null, 'the page');
    assert.equal(await ctx.sw.evaluate(polluted), null, 'the worker');

    // The same file again: remember_me asks again, alone. Its Delete confirms it, and a second
    // press withdraws it; pressed once before Import, the name leaves the floor.
    await choose(page, which, 'hostile.json');
    assert.deepEqual(await linesOf(page, which), [kept]);
    await deleteName.click();
    assert.equal(await deleteName.getAttribute('aria-pressed'), 'true');
    assert.deepEqual(await linesOf(page, which), [[kept[0], question.slice(0, -1)]]);
    await deleteName.click();
    assert.deepEqual(await linesOf(page, which), [kept], 'withdrawn');
    await deleteName.click();
    const before = await readAllSync();
    assert.equal(before.customRules.floorOverrides, undefined, 'nothing written at Delete remember_me');
    await page.click(confirm);
    await until('remember_me is off the floor', async () => (await readSync('customRules')).floorOverrides !== undefined);
    assert.deepEqual(await readSync('customRules'), { ...imported, floorOverrides: ['remember_me'] });

    // The full page's Settings > Extra rules, where the import is, shows the imported pattern as text.
    if (which === 'fullpage') {
      const chip = page.locator('.cust-pattern-chip', { hasText: 'onerror' });
      await chip.waitFor();
      assert.equal(await chip.evaluate((el) => el.firstChild.textContent), `${HTML} `);
      assert.equal(await page.locator('.cust-pattern-chip img').count(), 0, 'no img element in the pattern');
    }
    assert.deepEqual(page.dialogs, [], 'no script from the file ran');
  });
}

// task-23-round-1-findings F4: an import stores its preferences and rules in one
// chrome.storage.sync.set (CookieJarSettings.writeKeys), so that a failure stores neither.
// In Chrome itself, nothing stubbed: a set of two keys, one over QUOTA_BYTES_PER_ITEM, in
// either order, stores neither key; and so does writeKeys, called as an import calls it.
for (const which of ['options', 'fullpage']) {
  test(`import-size (${which}): a file over 256 KB is refused before it is read: the page says so, shows no preview and writes nothing`, { timeout: 60000 }, async (t) => {
    const page = await openExtensionPage(t, PAGES[which].path);
    const { input, preview } = PAGES[which];
    await PAGES[which].open(page);
    const stored = await readAllSync();
    const tooBig = 'Import failed: this file is too big to be a Cookie Jar settings file.';
    const message = which === 'options' ? '#saveStatus' : '#fpImportError';
    // A valid settings file, padded past the limit.
    const big = JSON.stringify({ preferences: { mode: 'simple' }, padding: ' '.repeat(256 * 1024) });
    await page.setInputFiles(input, { name: 'big.json', mimeType: 'application/json', buffer: Buffer.from(big) });
    await page.waitForFunction(({ selector, text }) => document.querySelector(selector).textContent === text, { selector: message, text: tooBig });
    assert.equal(await page.locator(message).isVisible(), true, 'the message shows');
    assert.equal(await page.evaluate((box) => !((el) => (el.tagName === 'DIALOG' ? el.open : !el.hidden))(document.querySelector(box)), preview), true, 'no preview');
    assert.deepEqual(await readAllSync(), stored, 'nothing written');
  });
}

test('sync-quota: a two-key set with one key over the item quota stores neither key, in Chrome itself', { timeout: 60000 }, async (t) => {
  t.after(() => Promise.all([resetPrefs(), removeSync(['customRules', 'quotaSmall', 'quotaBig'])]));
  await resetPrefs();
  await removeSync(['customRules', 'quotaSmall', 'quotaBig']);
  const page = await openExtensionPage(t, 'options/options.html');
  const result = await page.evaluate(async () => {
    const quota = chrome.storage.sync.QUOTA_BYTES_PER_ITEM;
    const big = 'x'.repeat(quota);
    const sets = [];
    for (const items of [{ quotaSmall: 'small', quotaBig: big }, { quotaBig: big, quotaSmall: 'small' }]) {
      let error = null;
      try {
        await chrome.storage.sync.set(items);
      } catch (e) {
        error = e.message;
      }
      sets.push({ keys: Object.keys(items), error, stored: await chrome.storage.sync.get(['quotaSmall', 'quotaBig']) });
    }
    const before = await chrome.storage.sync.get(['preferences', 'customRules']);
    let error = null;
    try {
      await CookieJarSettings.writeKeys('sync', {
        preferences: (prefs) => ({ ...prefs, mode: 'advanced' }),
        customRules: () => ({ domains: [], maxAgeDays: null, blockedPatterns: Array.from({ length: 1000 }, (_, i) => `pattern_${i}`) }),
      });
    } catch (e) {
      error = e.message;
    }
    return { quota, sets, writeKeys: { error, before, after: await chrome.storage.sync.get(['preferences', 'customRules']) } };
  });
  t.diagnostic(JSON.stringify({ quota: result.quota, sets: result.sets, writeKeysError: result.writeKeys.error }));
  assert.equal(result.quota, 8192);
  for (const set of result.sets) {
    assert.match(String(set.error), /quota/i, `${set.keys.join(', ')}: the set fails`);
    assert.deepEqual(set.stored, {}, `${set.keys.join(', ')}: neither key is stored`);
  }
  assert.match(String(result.writeKeys.error), /quota/i, 'writeKeys rejects');
  assert.deepEqual(result.writeKeys.after, result.writeKeys.before, 'writeKeys stores neither key');
});

// Cookies of each kind, stored as a site would set them: two a *session* pattern would
// delete (a support chat's, which the defaults keep), five Cookie Jar keeps to protect
// sign-ins and settings, and one the pattern does not match. Their values must never show.
const SECRET = 'cj-secret-value';
const COOKIES = [
  ['intercom-session-abc', 'app.example'], ['intercom-session-xyz', 'chat.example'],
  ['PHPSESSID', 'app.example'], ['sessionid', 'app.example'], ['session_id', 'app.example'], ['XSRF-TOKEN', 'app.example'],
  ['cart_session_v2', 'app.example'], ['lang', 'app.example'],
].map(([name, domain], i) => ({ name, value: `${SECRET}-${i}`, domain, path: '/', expires: Math.floor(Date.now() / 1000) + 86400 }));
const SESSION_MATCHES = ['intercom-session-abc on app.example', 'intercom-session-xyz on chat.example'];

test('custom-pattern-preview: adding *session* lists the cookies it would delete and writes nothing until Add pattern, as importing a file with it does; an exact name Cookie Jar keeps asks first', { timeout: 120000 }, async (t) => {
  t.after(() => Promise.all([resetPrefs(), removeSync('customRules'), ctx.context.clearCookies()]));
  await resetPrefs();
  await removeSync('customRules');
  await ctx.context.addCookies(COOKIES);
  const stored = await readAllSync();

  // 1. Importing a file with the pattern, on either page, lists them under it, before Import.
  for (const which of ['options', 'fullpage']) {
    const page = await openExtensionPage(t, PAGES[which].path);
    await PAGES[which].open(page);
    await choose(page, which, 'session-pattern.json');
    assert.deepEqual(await previewOf(page, which), [
      { area: 'Block by cookie name', text: 'Add the pattern *session*', matches: SESSION_MATCHES },
    ], which);
    assert.ok(!(await page.content()).includes(SECRET), `${which}: no cookie value shows`);
    assert.deepEqual(await readAllSync(), stored, `${which}: nothing written before Import`);
    await page.click(PAGES[which].cancel);
    assert.deepEqual(await readAllSync(), stored, `${which}: nothing written at Cancel`);
  }

  // 2. Typed on the full page: Add shows the same list, and only Add pattern writes it.
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  await page.click('#nav-settings');
  await page.click('#settingsParts a[data-part="extra-rules"]');
  await page.click('#extraAddName');
  const panel = page.locator('#custPatternPreview');
  const button = (name) => panel.getByRole('button', { name, exact: true });
  const listed = () => panel.locator('li').allTextContents();
  await page.fill('#custPatternInput', '*session*');
  await page.click('#custAddPattern');
  await button('Add pattern').waitFor();
  assert.equal(await panel.locator('p').first().textContent(), 'Add the pattern *session*?');
  assert.deepEqual(await listed(), SESSION_MATCHES, 'the floor cookies are not listed');
  assert.ok(!(await page.content()).includes(SECRET), 'no cookie value shows');
  assert.deepEqual(await readAllSync(), stored, 'nothing written before Add pattern');
  await button('Cancel').click();
  await panel.waitFor({ state: 'hidden' });
  assert.deepEqual(await readAllSync(), stored, 'nothing written at Cancel');
  await page.press('#custPatternInput', 'Enter');
  await button('Add pattern').click();
  await until('the pattern is saved', async () => (await readSync('customRules'))?.blockedPatterns?.includes('*session*'));
  assert.deepEqual(await readSync('customRules'), { domains: [], maxAgeDays: null, blockedPatterns: ['*session*'] });
  await panel.waitFor({ state: 'hidden' });
  assert.equal(await page.inputValue('#custPatternInput'), '');

  // 3. An exact name Cookie Jar keeps: the question names it, and only Delete {name} goes on.
  const withPattern = await readAllSync();
  // Part 2's add closed the form.
  await page.click('#extraAddName');
  await page.fill('#custPatternInput', 'PHPSESSID');
  await page.click('#custAddPattern');
  await button('Delete PHPSESSID').waitFor();
  assert.equal(await panel.locator('p').textContent(), 'Delete PHPSESSID even though Cookie Jar keeps it to protect sign-ins and settings?');
  assert.deepEqual(await panel.getByRole('button').allTextContents(), ['Delete PHPSESSID', 'Cancel']);
  assert.deepEqual(await readAllSync(), withPattern, 'nothing written at the question');
  await button('Cancel').click();
  await panel.waitFor({ state: 'hidden' });
  assert.deepEqual(await readAllSync(), withPattern, 'nothing written at Cancel');
  await page.click('#custAddPattern');
  await button('Delete PHPSESSID').click();
  await button('Add pattern').waitFor();
  assert.deepEqual(await listed(), ['PHPSESSID on app.example']);
  assert.deepEqual(await readAllSync(), withPattern, 'nothing written before Add pattern');
  await button('Add pattern').click();
  await until('the name is saved', async () => (await readSync('customRules')).blockedPatterns.includes('PHPSESSID'));
  assert.deepEqual(await readSync('customRules'),
    { domains: [], maxAgeDays: null, blockedPatterns: ['*session*', 'PHPSESSID'], floorOverrides: ['PHPSESSID'] });

  // Its × takes it back onto the floor.
  await page.locator('.cust-pattern-chip', { hasText: 'PHPSESSID' }).locator('.cust-pattern-chip-remove').click();
  await until('the name is removed', async () => !(await readSync('customRules')).blockedPatterns.includes('PHPSESSID'));
  assert.deepEqual(await readSync('customRules'), { domains: [], maxAgeDays: null, blockedPatterns: ['*session*'] });
  assert.deepEqual(page.dialogs, []);
});
