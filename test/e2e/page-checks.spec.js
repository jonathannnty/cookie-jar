// The covered-page and locked-page checks (R4; stories D2 and E6). After the engine
// hides a banner, a page left covered by a layer that came with the banner (even one
// that lay beneath it, or a wrapper whose only content the hide took away), or left
// locked by the hide, gets the banner back (the engine's style leaves), banner handling
// goes off for its site for 7 days, and the tab shows '!'. A web app's own lock and its
// full-screen root are left alone. content.js answers in documents with no body.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.js';
import { prepareExtension, launch, tabIdOf, readTab, waitForState, waitForSettled } from './harness.js';

const WEEK = 7 * 86400000;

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

// The site's automatic pauses in local storage ({standDown?, banners?}), or null.
const autoPauseOf = (site) => ctx.sw.evaluate(async (s) => {
  const { autoPauses } = await chrome.storage.local.get('autoPauses');
  return (autoPauses && autoPauses[s]) || null;
}, site);

// The site's automatic pauses once they are written; an error if there are none after timeout ms.
async function waitForAutoPause(site, timeout = 15000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const pause = await autoPauseOf(site);
    if (pause) return pause;
    if (Date.now() >= deadline) throw new Error(`No automatic pause of ${site} after ${timeout} ms`);
    await sleep(200);
  }
}

const hasEngineStyle = (page) => page.evaluate(() => Boolean(document.querySelector('style#autoconsent-css-rules')));
const policyOf = (tabId) => ctx.sw.evaluate((id) => CJPolicy.forTab(id), tabId);

// From now on the worker notes, by tab, each GET_PAGE_STATE sample it sends: its
// chrome.tabs.sendMessage is wrapped once, and still sends every message.
const watchSamples = () => ctx.sw.evaluate(() => {
  if (self.cjSamples) return;
  self.cjSamples = [];
  const send = chrome.tabs.sendMessage;
  chrome.tabs.sendMessage = function sendMessage(tabId, message, ...rest) {
    if (message && message.type === 'GET_PAGE_STATE' && message.op === 'sample') self.cjSamples.push(tabId);
    return send.call(this, tabId, message, ...rest);
  };
});
const samplesOf = (tabId) => ctx.sw.evaluate((id) => self.cjSamples.filter((sampled) => sampled === id).length, tabId);

// The number of samples sent to the tab once there are count; an error if there are
// fewer after timeout ms.
async function waitForSamples(tabId, count, timeout = 15000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const sent = await samplesOf(tabId);
    if (sent >= count) return sent;
    if (Date.now() >= deadline) throw new Error(`${sent} samples of tab ${tabId} after ${timeout} ms, not ${count}`);
    await sleep(200);
  }
}

// Opens path on host and waits until the engine is done with the page's banner (cmp).
async function openDone(t, host, path, cmp) {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url(host, path));
  const tabId = await tabIdOf(ctx.sw, page);
  const tab = await waitForSettled(ctx.sw, tabId);
  const { state, cmp: found } = tab.docs[tab.topDocumentId].engine;
  assert.deepEqual([state, found], ['done', cmp], `${host}: the engine is done with the banner`);
  return { page, tabId };
}

// The page stepped back from: the banner shows again, the engine's style is gone, the
// site's banners are off for 7 days with reason, and the tab shows '!'.
async function assertSteppedBack(page, tabId, site, reason) {
  const pauses = await waitForAutoPause(site);
  assert.deepEqual([Object.keys(pauses), pauses.banners.reason, pauses.banners.until - pauses.banners.since], [['banners'], reason, WEEK]);
  assert.equal(await hasEngineStyle(page), false, "the engine's style is gone");
  assert.equal(await page.locator('#cwarn-box').isVisible(), true, 'the banner is back');
  assert.equal((await readTab(ctx.sw, tabId)).mark, '!');
  const policy = await policyOf(tabId);
  assert.deepEqual([policy.mode, policy.reasons.map((r) => r.reason)], ['banners-off', [reason]]);
}

test('cmp-leftover-overlay: a backdrop left over the page brings the banner back, and banners go off for the site', { timeout: 90000 }, async (t) => {
  const { page, tabId } = await openDone(t, 'overlay.test', '/cmp-leftover-overlay.html', 'cwarn');
  await assertSteppedBack(page, tabId, 'overlay.test', 'auto-page-covered');
  assert.equal(await page.locator('#cwarn-backdrop').isVisible(), true, "the page's own backdrop is left as it is");
});

test('cmp-wall-backdrop: a backdrop that lay beneath a full-viewport banner, left over the page, brings the banner back', { timeout: 90000 }, async (t) => {
  const { page, tabId } = await openDone(t, 'wall.test', '/cmp-wall-backdrop.html', 'cwarn');
  await assertSteppedBack(page, tabId, 'wall.test', 'auto-page-covered');
  assert.equal(await page.locator('#cwarn-backdrop').isVisible(), true, "the page's own backdrop is left as it is");
});

test('cmp-wrapper-backdrop: a wrapper left over the page, whose only content the hide took away, brings the banner back', { timeout: 90000 }, async (t) => {
  const { page, tabId } = await openDone(t, 'wrap.test', '/cmp-wrapper-backdrop.html', 'cwarn');
  await assertSteppedBack(page, tabId, 'wrap.test', 'auto-page-covered');
  assert.equal(await page.locator('#cwarn-wrapper').isVisible(), true, "the page's own wrapper is left as it is");
});

test('cmp-cosmetic-lock: a lock the hide left brings the banner back, and banners go off for the site', { timeout: 90000 }, async (t) => {
  const { page, tabId } = await openDone(t, 'lock.test', '/cmp-cosmetic-lock.html', 'cwarn');
  await assertSteppedBack(page, tabId, 'lock.test', 'auto-page-locked');
  assert.equal(await page.evaluate(() => getComputedStyle(document.body).overflowY), 'hidden', 'Cookie Jar never unlocks a page');
});

test("scroll-lock-after-mount: an app's own lock is left as it is", { timeout: 90000 }, async (t) => {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('mount.test', '/scroll-lock-after-mount.html'));
  const tabId = await tabIdOf(ctx.sw, page);
  const tab = await waitForSettled(ctx.sw, tabId);
  assert.equal(tab.docs[tab.topDocumentId].engine.state, 'nothing');
  await page.waitForFunction(() => document.documentElement.classList.contains('app-mounted'));
  await sleep(2000);
  const styles = await page.evaluate(() => ({
    overflow: getComputedStyle(document.documentElement).overflowY,
    html: document.documentElement.getAttribute('style'),
    body: document.body.getAttribute('style'),
  }));
  assert.deepEqual(styles, { overflow: 'hidden', html: null, body: null }, 'still locked, and no style written to html or body');
  assert.equal(await autoPauseOf('mount.test'), null);
});

test('fullscreen-app-cmp: a full-screen app root is not a cover: the banner is rejected and nothing else happens', { timeout: 90000 }, async (t) => {
  await watchSamples();
  const { page, tabId } = await openDone(t, 'app.test', '/fullscreen-app-cmp.html', 'truyo');
  assert.match(await page.evaluate(() => document.cookie), /consent=rejected/, 'the banner was rejected');
  // The check has run: 1.5 s after the banner, sample A, then sample B 3 s later.
  await waitForSamples(tabId, 2);
  await sleep(1000); // the verdict on sample B
  assert.equal(await samplesOf(tabId), 2, 'samples A and B');
  assert.equal(await autoPauseOf('app.test'), null);
  assert.equal(await page.locator('#app').isVisible(), true, 'the app root shows');
  assert.equal((await readTab(ctx.sw, tabId)).mark, null);
  assert.equal((await policyOf(tabId)).mode, 'active');
});

// The SVG page has no body. Chromium shows an XML file in its tree viewer, whose
// document has an html root and a body of its own.
test('no-body-documents: content.js runs in an SVG and an XML page, and finds them neither covered nor locked', { timeout: 90000 }, async (t) => {
  for (const [host, path] of [['svg.test', '/plain.svg'], ['xml.test', '/plain.xml']]) {
    const page = await ctx.context.newPage();
    t.after(() => page.close());
    await page.goto(server.url(host, path));
    const tabId = await tabIdOf(ctx.sw, page);
    await waitForState(ctx.sw, tabId, (tab) => tab.docs[tab.topDocumentId]?.contentReady === true, { timeout: 15000 });
    const answer = await ctx.sw.evaluate((id) => chrome.tabs.sendMessage(id, { type: 'GET_PAGE_STATE', op: 'sample' }), tabId);
    assert.deepEqual([answer.cover.covered, answer.locked], [false, false], path);
  }
});
