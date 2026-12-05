// Cookie Jar decides when the engine acts on a banner it found: not once the person
// has started typing on the page, not while the page is prerendering, and not once
// auto-reject is off. A banner left alone stays as the site made it, and the tab
// record says why. Pages log nothing about the extension.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.js';
import { prepareExtension, launch, tabIdOf, readTab, waitForState, waitForSettled } from './harness.js';

let server;
let ctx;

before(async () => {
  server = await startServer();
  ctx = await launch({ extensionDir: await prepareExtension() });
});

after(async () => {
  try {
    await ctx?.close();
  } finally {
    await server?.close();
  }
});

// The Truyo-shaped banner as the site left it: showing, with both buttons, no answer given.
async function assertBannerUntouched(page, label) {
  assert.equal(await page.locator('#truyo-consent-module').isVisible(), true, `${label}: the banner shows`);
  assert.equal(await page.locator('#declineAllCookieButton').count(), 1, `${label}: nothing was clicked`);
  assert.doesNotMatch(await page.evaluate(() => document.cookie), /consent=/, `${label}: no consent answer`);
}

// The tab record as CJTabs reads it in the worker.
const recordOf = (tabId) => ctx.sw.evaluate((id) => CJTabs.getTab(id), tabId);

test('late-cmp-form: a banner that shows after the person started typing is left alone', { timeout: 90000 }, async (t) => {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('forms.test', '/late-form.html'));
  await page.locator('#message').pressSequentially('Hello'); // real key presses; the banner comes at 3 s
  const tabId = await tabIdOf(ctx.sw, page);
  const tab = await waitForSettled(ctx.sw, tabId);
  const top = tab.docs[tab.topDocumentId];
  assert.deepEqual([top.engine.state, top.engine.cmp], ['left-alone', 'truyo']);
  await assertBannerUntouched(page, 'late-form');
  const record = await recordOf(tabId);
  assert.equal(record.docs[record.topDocumentId].leftAlone, 'typing');
});

test('prerender-cmp: a banner in a prerendered page waits until the page is shown', { timeout: 90000 }, async (t) => {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('prerender.test', '/prerender-host.html'));
  const tabId = await tabIdOf(ctx.sw, page);
  const prerendered = (tab) => Object.values(tab.docs).find((doc) => doc.prerender && doc.engine?.state === 'popup-found');
  try {
    await waitForState(ctx.sw, tabId, (tab) => Boolean(prerendered(tab)), { timeout: 10000 });
  } catch (err) {
    if (!String(err?.message).startsWith('Timed out after')) throw err; // only the wait running out means no prerender
    t.skip('prerender not available in this Chromium');
    return;
  }
  await sleep(1000);
  const waiting = prerendered(await readTab(ctx.sw, tabId));
  assert.deepEqual([waiting?.engine.state, waiting?.pendingPopup], ['popup-found', true], 'still waiting, not opting out');
  assert.doesNotMatch(await page.evaluate(() => document.cookie), /consent=/, 'no consent answer while prerendering');

  await page.click('#products');
  await page.waitForURL(/\/truyo\.html\?p=1$/);
  const tab = await waitForSettled(ctx.sw, tabId);
  assert.equal(tab.docs[tab.topDocumentId].engine.state, 'done');
  assert.equal(await page.locator('#truyo-consent-module').count(), 0);
  assert.match(await page.evaluate(() => document.cookie), /consent=rejected/);
});

test('console-clean: pages log nothing about the extension', { timeout: 90000 }, async (t) => {
  const paths = ['/truyo.html', '/unknown-banner.html', '/hackerrank-like.html', '/cmp-iframe.html'];
  const logs = await Promise.all(paths.map(async (urlPath) => {
    const page = await ctx.context.newPage();
    t.after(() => page.close());
    const messages = [];
    page.on('console', (msg) => messages.push(`${msg.type()}: ${msg.text()} (${msg.location().url})`));
    await page.goto(server.url('clean.test', urlPath));
    await waitForSettled(ctx.sw, await tabIdOf(ctx.sw, page));
    return { urlPath, messages };
  }));
  for (const { urlPath, messages } of logs) {
    const aboutExtension = messages.filter((m) => m.includes('chrome-extension://') || m.includes('Could not establish connection'));
    assert.deepEqual(aboutExtension, [], urlPath);
  }
});

// Sets preferences.autoConsent.enabled in sync storage, where the options page keeps it.
// It first waits for the preferences that onInstalled stores, so they cannot replace these.
async function setAutoReject(enabled) {
  await ctx.sw.evaluate(async (on) => {
    for (;;) {
      const { preferences } = await chrome.storage.sync.get('preferences');
      if (preferences) {
        await chrome.storage.sync.set({ preferences: { ...preferences, autoConsent: { ...preferences.autoConsent, enabled: on } } });
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }, enabled);
}

test('auto-reject-off: with auto-reject off, banners stay as the site made them', { timeout: 120000 }, async (t) => {
  t.after(() => setAutoReject(true));
  await setAutoReject(false);
  const pages = await Promise.all(['/truyo.html', '/unknown-banner.html'].map(async (urlPath) => {
    const page = await ctx.context.newPage();
    t.after(() => page.close());
    await page.goto(server.url('off.test', urlPath));
    return { page, loaded: Date.now(), tab: await waitForSettled(ctx.sw, await tabIdOf(ctx.sw, page)) };
  }));
  for (const { tab } of pages) assert.equal(tab.docs[tab.topDocumentId].engine.state, 'disabled', tab.topUrl);
  await sleep(Math.max(0, 10000 - (Date.now() - Math.min(...pages.map((p) => p.loaded)))));
  await assertBannerUntouched(pages[0].page, 'truyo');
  assert.equal(await pages[1].page.locator('.cookie-banner').isVisible(), true, 'unknown-banner: the banner shows');

  // Live: auto-reject goes off after the page's engine has started, before its banner shows at 4 s.
  await setAutoReject(true);
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  const start = Date.now();
  await page.goto(server.url('live.test', '/truyo.html?delay=4000'));
  const tabId = await tabIdOf(ctx.sw, page);
  await waitForState(ctx.sw, tabId, (tab) => tab.docs[tab.topDocumentId]?.engine?.state === 'detecting');
  await sleep(Math.max(0, 1000 - (Date.now() - start)));
  await setAutoReject(false);
  const tab = await waitForSettled(ctx.sw, tabId);
  const top = tab.docs[tab.topDocumentId];
  assert.deepEqual([top.engine.state, top.leftAlone], ['left-alone', 'banners-off-by-you']);
  await assertBannerUntouched(page, 'live');
});
