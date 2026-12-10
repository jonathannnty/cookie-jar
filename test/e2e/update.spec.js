// Installs, updates and reloads (stories H1, H2). A first install opens the welcome page
// in the background and writes nothing to sync; a page open while the worker first
// starts is handled as any page is. Tabs open across an update keep their pages, and
// what the old version did to them; Chrome gives them none of the new content
// scripts. The new worker re-injects content.js, takes out 1.1.2's <style> elements and its
// stylesheet, and asks for a reload ('!') where 1.1.2's hiding remains. An update here is what
// Chrome does for one: the extension's files are replaced, then it reloads
// (chrome.runtime.reload()), and the new worker gets onInstalled 'update'.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { startServer } from './server.js';
import {
  prepareExtension, launch, tabIdOf, readTab, waitForState, waitForSettled, developerMode, reloadExtension, copyWorkingTree,
  HIDE_BLOCK, ROOT_PAGE, legacyStyles, sheetHides, badgeOf, waitForBadge,
} from './harness.js';

let server;

before(async () => {
  server = await startServer();
});

after(async () => {
  await server?.close();
});

async function open(context, host, pagePath) {
  const page = await context.newPage();
  await page.goto(server.url(host, pagePath));
  return page;
}

test('update-cleanup: tabs open on 1.1.2 lose its styles, and ask for a reload where its hiding remains', { timeout: 150000 }, async (t) => {
  const dir = await prepareExtension({ ref: 'e589faf' }); // 1.1.2
  const ctx = await launch({ extensionDir: dir });
  t.after(() => ctx.close());
  const { context } = ctx;
  await developerMode(context);
  assert.equal(await ctx.sw.evaluate(() => typeof CJLifecycle), 'undefined', '1.1.2 runs');
  // Hosts paused in 1.1.2: there it added its stylesheet too.
  await ctx.sw.evaluate(() => chrome.storage.sync.set({ pausedDomains: ['paused.test', 'quiet.test'] }));
  const root = await open(context, 'legacy.test', ROOT_PAGE);
  const shop = await open(context, 'shop.test', '/truyo.html');
  const paused = await open(context, 'paused.test', ROOT_PAGE);
  // A page whose only 1.1.2 trace is the stylesheet: no element of it matches 1.1.2's
  // selectors, and the test takes out the <style> elements 1.1.2 added below.
  const quiet = await open(context, 'quiet.test', '/plain.html');
  await sleep(15000); // 1.1.2's hiding is in place
  for (const page of [root, paused]) {
    assert.ok(await legacyStyles(page) > 0, `${page.url()}: 1.1.2's <style> is there`);
    assert.equal(await page.locator('#root').isVisible(), false, `${page.url()}: 1.1.2 hid the app`);
  }
  assert.ok(await legacyStyles(quiet) > 0);
  await quiet.evaluate((block) => {
    for (const style of document.querySelectorAll('style:not([id])')) if (style.textContent.includes(block)) style.remove();
  }, HIDE_BLOCK);

  // The update: the extension's files become the working tree's, then it reloads.
  copyWorkingTree(dir);
  const reloadedAt = Date.now();
  const sw = await reloadExtension(context, ctx.sw);
  assert.equal(await sw.evaluate(() => typeof CJLifecycle), 'object', 'the new version runs');

  // Within 10 s of the reload, 1.1.2's <style> elements are gone from every page: the new
  // worker's start under load, then the cleanup (no spec sets this time).
  const pages = [root, shop, paused, quiet];
  for (const page of pages) {
    await page.waitForFunction((block) => ![...document.querySelectorAll('style:not([id])')].some((s) => s.textContent.includes(block)),
      HIDE_BLOCK, { polling: 100, timeout: Math.max(1, 10000 - (Date.now() - reloadedAt)) });
  }

  // Each tab has reported (content.js was re-injected). Where 1.1.2's hiding remains, it
  // needs a reload and shows '!': its inline hides (root, paused) or its stylesheet
  // (paused, quiet). The truyo tab, which 1.1.2 left as it was, does not.
  const [rootTab, shopTab, pausedTab, quietTab] = await Promise.all(pages.map((page) => tabIdOf(sw, page)));
  const reported = (tab) => tab.unknown === false && tab.docs[tab.topDocumentId]?.contentReady === true;
  const needsReload = (tab) => reported(tab) && tab.needsReload === true;
  const rootRecord = await waitForState(sw, rootTab, needsReload, { timeout: 10000 });
  for (const tabId of [rootTab, pausedTab, quietTab]) {
    await waitForState(sw, tabId, needsReload, { timeout: 10000 });
    await waitForBadge(sw, tabId, (text) => text === '!');
  }
  const shopRecord = await waitForState(sw, shopTab, reported, { timeout: 10000 });
  assert.equal(shopRecord.needsReload, false);
  assert.notEqual(await badgeOf(sw, shopTab), '!');

  // R54: the update takes 1.1.2's stylesheet out of the tabs that held it (legacy-sheet-removal
  // checks the time from the reload and the byte-for-byte text); the '!' above still asks for a
  // reload.
  const sheetDeadline = Date.now() + 5000;
  for (const page of [root, paused, quiet]) {
    while (await sheetHides(page)) {
      assert.ok(Date.now() < sheetDeadline, `${page.url()}: the update left 1.1.2's stylesheet in`);
      await sleep(100);
    }
  }

  // A reload gives the page back, as the '!' says.
  for (const [page, tabId, before] of [[root, rootTab, rootRecord], [paused, pausedTab, null]]) {
    const old = before ? before.topDocumentId : (await readTab(sw, tabId)).topDocumentId;
    await page.reload();
    const record = await waitForState(sw, tabId, (tab) => tab.topDocumentId !== old, { timeout: 10000 });
    assert.equal(record.needsReload, false, page.url());
    await page.locator('#root').waitFor({ state: 'visible', timeout: 5000 });
    await waitForBadge(sw, tabId, (text) => text !== '!');
  }
  assert.equal(await sheetHides(paused), false, 'the reload took the stylesheet out');
});

// 1.1.2's stylesheet text, built as 1.1.2 built it: its CONSENT_BANNER_SELECTORS, HIDE_PROPS and
// CONSENT_BANNER_CSS statements, evaluated from the background.js the harness extracted.
function legacySheetText(dir) {
  const source = fs.readFileSync(path.join(dir, 'background.js'), 'utf8');
  const statements = [/const CONSENT_BANNER_SELECTORS = \[[\s\S]*?\r?\n\];/, /const HIDE_PROPS = .*;/, /const CONSENT_BANNER_CSS =[\s\S]*?;\r?\n/]
    .map((pattern) => source.match(pattern)?.[0]);
  assert.ok(statements.every(Boolean), "1.1.2's background.js holds the three statements");
  return vm.runInNewContext(`${statements.join('\n')}\nCONSENT_BANNER_CSS`);
}

// R54: at an update, the new worker takes 1.1.2's USER-origin stylesheet out of open tabs
// (CJLifecycle.removeLegacySheets), with no reload. removeCSS removes a sheet only when its
// text matches the one inserted, and 1.1.2 inserted it at each page load (webNavigation.onCommitted
// and tabs.onUpdated) and at each navigation in place, so each copy takes a call. The control, in 1.1.2's
// own worker: a text one byte off removes nothing, and the exact text removes the sheet.
// That makes the final check, that the sheet is gone from a tab nobody reloaded, a proof
// that LEGACY_SHEET_CSS is 1.1.2's text. The '!' mark still shows: the person reloads
// when they like (PC31).
test('legacy-sheet-removal: an update takes 1.1.2\'s stylesheet out of open tabs, and the mark stays', { timeout: 150000 }, async (t) => {
  const dir = await prepareExtension({ ref: 'e589faf' }); // 1.1.2
  const sheet = legacySheetText(dir);
  const ctx = await launch({ extensionDir: dir });
  t.after(() => ctx.close());
  const { context } = ctx;
  await developerMode(context);
  assert.equal(await ctx.sw.evaluate(() => CONSENT_BANNER_CSS), sheet, 'the text built from the history is the text 1.1.2 inserts');
  // Hosts paused in 1.1.2: there it added its stylesheet. Pages differ in URL: a tab is found by it.
  await ctx.sw.evaluate(() => chrome.storage.sync.set({ pausedDomains: ['paused.test'] }));
  const paused = await open(context, 'paused.test', ROOT_PAGE);
  const control = await open(context, 'paused.test', '/plain.html');
  await sleep(10000);
  // Navigations in place (pushState, a fragment link, replaceState): Chrome sends the tab a
  // 'complete' after each, and 1.1.2 inserts its sheet again at every one, so this tab holds
  // many copies. Single-page apps are the long-lived tabs left open across an update.
  await paused.evaluate(() => history.pushState({}, '', '?step=1'));
  await sleep(1500);
  await paused.evaluate(() => { location.hash = '#two'; });
  await sleep(1500);
  await paused.evaluate(() => history.replaceState({}, '', '?step=3#three'));
  await sleep(1500);
  // Whether the sheet alone still hides a banner: 1.1.2's <style> elements go, and the probe
  // runs in the same task, before 1.1.2's leftover script can add them again.
  const sheetAlone = (page) => page.evaluate((block) => {
    for (const style of document.querySelectorAll('style:not([id])')) if (style.textContent.includes(block)) style.remove();
    const probe = document.createElement('div');
    probe.className = 'cookie-banner';
    document.body.append(probe);
    const hidden = getComputedStyle(probe).display === 'none';
    probe.remove();
    return hidden;
  }, HIDE_BLOCK);
  const removeFrom = (worker, tabId, css) => worker.evaluate(
    ({ id, text }) => chrome.scripting.removeCSS({ target: { tabId: id, allFrames: true }, css: text, origin: 'USER' }), { id: tabId, text: css });

  const controlTab = await tabIdOf(ctx.sw, control);
  assert.equal(await sheetAlone(control), true, '1.1.2 inserted its sheet');
  for (let call = 0; call < 3; call++) await removeFrom(ctx.sw, controlTab, sheet + ' ');
  assert.equal(await sheetAlone(control), true, 'a text one byte off removes nothing');
  await removeFrom(ctx.sw, controlTab, sheet);
  assert.equal(await sheetAlone(control), true, 'one call takes out one of the copies');
  await removeFrom(ctx.sw, controlTab, sheet);
  assert.equal(await sheetAlone(control), false, 'the exact text removes it');
  assert.equal(await sheetAlone(paused), true, 'the other tab still holds the sheet');

  // The update: the extension's files become the working tree's, then it reloads.
  copyWorkingTree(dir);
  const reloadedAt = Date.now();
  const sw = await reloadExtension(context, ctx.sw);
  assert.equal(await sw.evaluate(() => CJLifecycle.LEGACY_SHEET_CSS), sheet, 'LEGACY_SHEET_CSS is 1.1.2\'s text, byte for byte');
  const tabId = await tabIdOf(sw, paused);

  // Within 10 s of the reload, with no reload of the tab, no 1.1.2 <style> element and no 1.1.2
  // sheet is left: the new worker's start under load, then the removal (no spec sets this time).
  const deadline = reloadedAt + 10000;
  await paused.waitForFunction((block) => ![...document.querySelectorAll('style:not([id])')].some((s) => s.textContent.includes(block)),
    HIDE_BLOCK, { polling: 100, timeout: Math.max(1, deadline - Date.now()) });
  while (await sheetHides(paused)) {
    assert.ok(Date.now() < deadline, "the update did not take 1.1.2's sheet out within 10 s");
    await sleep(100);
  }
  assert.equal(await sheetAlone(paused), false, 'the sheet is gone from the tab nobody reloaded');

  // The mark stays: only a reload clears it (PC31).
  const record = await waitForState(sw, tabId, (tab) => tab.unknown === false && tab.needsReload === true, { timeout: 10000 });
  await waitForBadge(sw, tabId, (text) => text === '!');
  assert.equal(record.needsReload, true);
  const old = record.topDocumentId;
  await paused.reload();
  const reloaded = await waitForState(sw, tabId, (tab) => tab.topDocumentId !== old, { timeout: 10000 });
  assert.equal(reloaded.needsReload, false, 'a reload clears it');
  await waitForBadge(sw, tabId, (text) => text !== '!');
});

test('reload-reinject: after a reload, an open tab stands down until its re-injected content.js reports', { timeout: 90000 }, async (t) => {
  const ctx = await launch({ extensionDir: await prepareExtension() });
  t.after(() => ctx.close());
  await developerMode(ctx.context);
  const page = await ctx.context.newPage();
  await page.goto(server.url('shop.test', '/truyo.html'));
  const tabId = await tabIdOf(ctx.sw, page);
  const settled = await waitForSettled(ctx.sw, tabId);

  // The page's scripts are held at a debugger pause across the reload, until the decision is
  // read: the re-injected content.js can run only once the page is let go, and until then the
  // tab is unknown. A script the test starts runs into the pause.
  const cdp = await ctx.context.newCDPSession(page);
  t.after(() => cdp.detach().catch(() => {}));
  await cdp.send('Debugger.enable');
  const paused = new Promise((resolve) => cdp.on('Debugger.paused', resolve));
  await cdp.send('Debugger.pause');
  const held = page.evaluate(() => true).catch(() => {});
  await paused;
  const sw = await reloadExtension(ctx.context, ctx.sw);
  // The new worker's start flags the tab before CJState.ready resolves: the decision is
  // read at ready, while the page is still held.
  await sw.evaluate(() => CJState.ready);
  assert.equal((await readTab(sw, tabId))?.unknown, true, 'flagged by the time the start is done');
  const decision = await sw.evaluate((id) => CJPolicy.forTab(id), tabId);
  assert.deepEqual([decision.mode, decision.actions], ['stand-down', [{ reason: 'tab-unknown', action: 'reload-tab' }]]);

  // Let go, the page runs its re-injected content.js, which reports.
  await cdp.send('Debugger.resume');
  await cdp.send('Debugger.disable');
  await held;
  const record = await waitForState(sw, tabId, (tab) => tab.unknown === false, { timeout: 10000 });
  assert.equal(record.topDocumentId, settled.topDocumentId, 'the same page, not a new one');
  assert.equal(record.docs[record.topDocumentId].contentReady, true, 'its re-injected content.js reported');
});

// Ruling R17 in a real browser: after a fresh install, a page that is open when the
// worker first starts, and already runs this instance's content scripts, has its banner
// rejected, since the start's flags never hold such a page. The browser's first tab
// starts loading it before the worker is up (launch's open). The run checks that the
// page had loaded before the start wrote session `meta`, just before it read the open
// tabs.
test('first-start-page: a page open when the worker first starts has its banner rejected', { timeout: 90000 }, async (t) => {
  const ctx = await launch({ extensionDir: await prepareExtension(), open: server.url('shop.test', '/truyo.html') });
  t.after(() => ctx.close());
  const { page } = ctx;
  const loadedAt = await page.evaluate(() => performance.timeOrigin + performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd);
  const { meta } = await ctx.sw.evaluate(() => chrome.storage.session.get('meta'));
  assert.ok(loadedAt < meta.startedAt, `the page loaded ${Math.round(loadedAt - meta.startedAt)} ms after the worker's first start began`);
  const tab = await waitForSettled(ctx.sw, await tabIdOf(ctx.sw, page));
  assert.equal(tab.docs[tab.topDocumentId].engine.state, 'done');
  assert.equal(await page.locator('#truyo-consent-module').count(), 0);
  assert.match(await page.evaluate(() => document.cookie), /consent=rejected/);
});

// A first install as a person has it (launch's firstRun): within 8 s the welcome page
// opens in a background tab, Cookie Jar's sync area is still empty, and the popup's
// first-open view is marked as seen. A write to sync anywhere on the real start path
// would hold the welcome page back.
test('fresh-install-welcome: a first install opens the welcome page in the background and writes nothing to sync', { timeout: 60000 }, async (t) => {
  const ctx = await launch({ extensionDir: await prepareExtension(), firstRun: true });
  t.after(() => ctx.close());
  const welcome = `chrome-extension://${ctx.extensionId}/fullpage/fullpage.html`;
  const read = () => ctx.sw.evaluate(async (url) => ({
    welcomeTabs: (await chrome.tabs.query({})).filter((tab) => [tab.url, tab.pendingUrl].includes(url)).map((tab) => ({ active: tab.active })),
    synced: await chrome.storage.sync.get(null),
    firstOpen: (await chrome.storage.local.get('notices')).notices?.firstOpen ?? null,
  }), welcome);
  const deadline = Date.now() + 8000;
  let seen = await read();
  while (!(seen.welcomeTabs.length && seen.firstOpen) && Date.now() < deadline) {
    await sleep(200);
    seen = await read();
  }
  assert.deepEqual(seen, { welcomeTabs: [{ active: false }], synced: {}, firstOpen: 'shown' });
});
