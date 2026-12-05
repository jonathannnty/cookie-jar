// Installs, updates and reloads (stories H1, H2). A first install opens the welcome page
// in the background and writes nothing to sync; a page open while the worker first
// starts is handled as any page is. Tabs open across an update keep their pages, and
// what the old version did to them; Chrome gives them none of the new content
// scripts. The new worker re-injects content.js, takes out 1.1.2's <style> elements,
// and asks for a reload ('!') where 1.1.2's hiding remains. An update here is what
// Chrome does for one: the extension's files are replaced, then it reloads
// (chrome.runtime.reload()), and the new worker gets onInstalled 'update'.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.js';
import { prepareExtension, launch, tabIdOf, readTab, waitForState, waitForSettled } from './harness.js';
import { listShipped } from '../../scripts/ship-list.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// The block in the <style> elements 1.1.2 added to pages.
const HIDE_BLOCK = '{display:none !important;visibility:hidden !important;opacity:0 !important;pointer-events:none !important;}';
const ROOT_PAGE = '/root-classes.html?cls=show-cookie-banner&on=root';

let server;

before(async () => {
  server = await startServer();
});

after(async () => {
  await server?.close();
});

// Chromium disables an unpacked extension that reloads itself unless developer mode
// is on, as it is for anyone who loads one by hand.
async function developerMode(context) {
  const page = await context.newPage();
  try {
    await page.goto('chrome://extensions/');
    await page.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
  } finally {
    await page.close();
  }
}

// Reloads the extension and resolves with its new worker. The extension's own pages (the
// first-run tab) close first, and the worker calls chrome.runtime.reload() once this
// evaluate has returned: else Chromium can start the new worker in the old one's renderer
// process, and then refuses every extension API call from it ("No SW").
async function reloadExtension(context, sw) {
  for (const page of context.pages()) if (page.url().startsWith('chrome-extension://')) await page.close();
  const next = context.waitForEvent('serviceworker', { timeout: 20000 });
  await sw.evaluate(() => { setTimeout(() => chrome.runtime.reload(), 100); });
  return next;
}

async function open(context, host, pagePath) {
  const page = await context.newPage();
  await page.goto(server.url(host, pagePath));
  return page;
}

// 1.1.2's <style> elements in the page.
const legacyStyles = (page) => page.evaluate((block) => (
  [...document.querySelectorAll('style:not([id])')].filter((s) => s.textContent.includes(block)).length), HIDE_BLOCK);

// Whether 1.1.2's stylesheet (insertCSS, origin USER) still hides a cookie banner: a new
// element with a class it hides, measured at once, before 1.1.2's leftover script can
// hide it with inline styles. Read once no 1.1.2 <style> element is left in the page.
const sheetHides = (page) => page.evaluate(() => {
  const probe = document.createElement('div');
  probe.className = 'cookie-banner';
  document.body.appendChild(probe);
  const hidden = getComputedStyle(probe).display === 'none';
  probe.remove();
  return hidden;
});

const badgeOf = (sw, tabId) => sw.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId);

// Polls the tab's badge text until ok(text); the badge follows a record change a moment later.
async function waitForBadge(sw, tabId, ok, timeout = 5000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const text = await badgeOf(sw, tabId);
    if (ok(text)) return text;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting on the badge of tab ${tabId}; it reads ${JSON.stringify(text)}`);
    await sleep(100);
  }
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
  for (const entry of fs.readdirSync(dir)) {
    fs.rmSync(path.join(dir, entry), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  for (const file of listShipped(REPO)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.copyFileSync(path.join(REPO, file), path.join(dir, file));
  }
  const reloadedAt = Date.now();
  const sw = await reloadExtension(context, ctx.sw);
  assert.equal(await sw.evaluate(() => typeof CJLifecycle), 'object', 'the new version runs');

  // Within 5 s, 1.1.2's <style> elements are gone from every page.
  const pages = [root, shop, paused, quiet];
  for (const page of pages) {
    await page.waitForFunction((block) => ![...document.querySelectorAll('style:not([id])')].some((s) => s.textContent.includes(block)),
      HIDE_BLOCK, { polling: 100, timeout: Math.max(1, 5000 - (Date.now() - reloadedAt)) });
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

  // Ruling 1's finding: the stylesheet outlives the update (no 1.1.2 <style> is left).
  assert.deepEqual(
    await Promise.all([root, paused, quiet].map(sheetHides)), [false, true, true],
    'only the tabs on hosts paused in 1.1.2 still hold its stylesheet',
  );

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

test('reload-reinject: after a reload, an open tab stands down until its re-injected content.js reports', { timeout: 90000 }, async (t) => {
  const ctx = await launch({ extensionDir: await prepareExtension() });
  t.after(() => ctx.close());
  await developerMode(ctx.context);
  const page = await ctx.context.newPage();
  await page.goto(server.url('shop.test', '/truyo.html'));
  const tabId = await tabIdOf(ctx.sw, page);
  const settled = await waitForSettled(ctx.sw, tabId);

  // The page's main thread is kept busy across the reload, so the re-injected content.js
  // can run only once it is free: until then, the tab is unknown.
  const busy = page.evaluate(() => { const end = Date.now() + 2500; while (Date.now() < end); }).catch(() => {});
  await sleep(100);
  const reloadedAt = Date.now();
  const sw = await reloadExtension(ctx.context, ctx.sw);
  await waitForState(sw, tabId, (tab) => tab.unknown === true, { timeout: 2000 });
  const decision = await sw.evaluate((id) => CJPolicy.forTab(id), tabId);
  assert.deepEqual([decision.mode, decision.actions], ['stand-down', [{ reason: 'tab-unknown', action: 'reload-tab' }]]);

  const record = await waitForState(sw, tabId, (tab) => tab.unknown === false, { timeout: Math.max(1, 5000 - (Date.now() - reloadedAt)) });
  assert.equal(record.topDocumentId, settled.topDocumentId, 'the same page, not a new one');
  assert.equal(record.docs[record.topDocumentId].contentReady, true, 'its re-injected content.js reported');
  await busy;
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
