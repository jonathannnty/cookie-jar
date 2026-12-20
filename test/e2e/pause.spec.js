// A pause covers a whole site (eTLD+1) and applies at once: the engine's own styles
// leave every page of the site, a banner found after the pause is left alone, and a
// page that sat in the back/forward cache while its site was paused loses them as it
// comes back. Pauses are made in the worker, as the popup's pause button makes them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.js';
import { prepareExtension, launch, tabIdOf, waitForState, waitForSettled } from './harness.js';

let server;
let ctx;

before(async () => {
  server = await startServer();
  // Back/forward cache on, for bfcache-pause.
  ctx = await launch({ extensionDir: await prepareExtension(), bfcache: true });
});

after(async () => {
  try {
    await ctx?.close();
  } finally {
    await server?.close();
  }
});

// PAUSE_SITE and RESUME_SITE, sent from inside the worker.
const pause = (tabId) => ctx.sw.evaluate((id) => CJMessages.handle({ type: 'PAUSE_SITE', tabId: id }, { url: chrome.runtime.getURL('popup/popup.html') }), tabId);
const resume = (site) => ctx.sw.evaluate((s) => CJMessages.handle({ type: 'RESUME_SITE', site: s, incognito: false }, { url: chrome.runtime.getURL('popup/popup.html') }), site);

// The tab record as CJTabs reads it in the worker.
const recordOf = (tabId) => ctx.sw.evaluate((id) => CJTabs.getTab(id), tabId);

const hasEngineStyle = (page) => page.evaluate(() => Boolean(document.querySelector('style#autoconsent-css-rules')));

// The page's Date.now() once the engine's style has left it; Playwright's TimeoutError
// if it is still there after timeout ms.
async function styleGoneAt(page, timeout) {
  const gone = await page.waitForFunction(
    () => !document.querySelector('style#autoconsent-css-rules') && Date.now(), null, { polling: 50, timeout },
  );
  return gone.jsonValue();
}

// Opens the cwarn page on host and waits until the engine has hidden its banner.
async function openHiddenBanner(t, host) {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url(host, '/cwarn.html'));
  const tabId = await tabIdOf(ctx.sw, page);
  const tab = await waitForSettled(ctx.sw, tabId);
  const { state, cmp, isCosmetic } = tab.docs[tab.topDocumentId].engine;
  assert.deepEqual([state, cmp, isCosmetic], ['done', 'cwarn', true], host);
  assert.equal(await hasEngineStyle(page), true, `${host}: the engine's style is on the page`);
  assert.equal(await page.locator('#cwarn-box').isVisible(), false, `${host}: the banner is hidden`);
  return { page, tabId };
}

test('pause-whole-site: a pause takes the engine styles off every page of the site at once', { timeout: 90000 }, async (t) => {
  t.after(() => resume('cwarn.test'));
  const hosts = ['www.cwarn.test', 'cwarn.test'];
  const pages = await Promise.all(hosts.map((host) => openHiddenBanner(t, host)));

  const start = Date.now();
  assert.deepEqual(await pause(pages[0].tabId), { site: 'cwarn.test', synced: true });
  for (const [i, { page }] of pages.entries()) {
    const goneAt = await styleGoneAt(page, 5000);
    assert.ok(goneAt - start <= 2000, `${hosts[i]}: the style left ${goneAt - start} ms after the pause`);
    assert.equal(await page.locator('#cwarn-box').isVisible(), true, `${hosts[i]}: the banner shows again`);
  }
});

test('pause-mid-detection: a banner found after its site was paused is left alone', { timeout: 90000 }, async (t) => {
  t.after(() => resume('midway.test'));
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  const start = Date.now();
  await page.goto(server.url('midway.test', '/truyo.html?delay=4000'));
  const tabId = await tabIdOf(ctx.sw, page);
  await waitForState(ctx.sw, tabId, (tab) => tab.docs[tab.topDocumentId]?.engine?.state === 'detecting');
  await sleep(Math.max(0, 1000 - (Date.now() - start)));
  assert.deepEqual(await pause(tabId), { site: 'midway.test', synced: true });

  const tab = await waitForSettled(ctx.sw, tabId);
  const top = tab.docs[tab.topDocumentId];
  assert.deepEqual([top.engine.state, top.engine.cmp], ['left-alone', 'truyo']);
  const record = await recordOf(tabId);
  assert.equal(record.docs[record.topDocumentId].leftAlone, 'paused');
  assert.equal(await page.locator('#truyo-consent-module').isVisible(), true, 'the banner shows');
  assert.equal(await page.locator('#declineAllCookieButton').count(), 1, 'nothing was clicked');
  assert.doesNotMatch(await page.evaluate(() => document.cookie), /consent=/, 'no consent answer');
});

test('bfcache-pause: a page back from the cache loses the styles of a site paused while it was away', { timeout: 90000 }, async (t) => {
  t.after(() => resume('cwarn.test'));
  const { page } = await openHiddenBanner(t, 'cwarn.test');
  await page.goto(server.url('other.test', '/plain.html'));
  const second = await ctx.context.newPage();
  t.after(() => second.close());
  await second.goto(server.url('cwarn.test', '/plain.html'));
  assert.deepEqual(await pause(await tabIdOf(ctx.sw, second)), { site: 'cwarn.test', synced: true });

  const backStart = Date.now();
  await page.goBack({ waitUntil: 'commit' }); // a page restored from the cache fires no load
  await page.waitForFunction((since) => (window.__pageshows || []).some((p) => p.at >= since), backStart, { polling: 50, timeout: 10000 });
  // Only a restore from the cache tests anything here: pageshow.persisted says so. The
  // rest goes in the skip message. (The navigation entry is the document's first load,
  // so a restored page still reads 'navigate' there; navigation.activation says
  // 'traverse'. notRestoredReasons says why a page was loaded anew instead.)
  const back = await page.evaluate((since) => {
    const entry = performance.getEntriesByType('navigation')[0];
    return {
      shown: window.__pageshows.find((p) => p.at >= since),
      entryType: entry.type,
      activationType: globalThis.navigation?.activation?.navigationType ?? null,
      notRestoredReasons: entry.notRestoredReasons ? JSON.parse(JSON.stringify(entry.notRestoredReasons)) : null,
    };
  }, backStart);
  if (back.shown.persisted !== true) {
    t.skip(`the page was not restored from the back/forward cache (pageshow.persisted: ${back.shown.persisted}, `
      + `navigation entry: ${back.entryType}, activation: ${back.activationType}, `
      + `notRestoredReasons: ${JSON.stringify(back.notRestoredReasons)})`);
    return;
  }

  const goneAt = await styleGoneAt(page, 5000);
  assert.ok(goneAt - back.shown.at <= 2000, `the style left ${goneAt - back.shown.at} ms after pageshow`);
  assert.equal(await page.locator('#cwarn-box').isVisible(), true, 'the banner shows');
});
