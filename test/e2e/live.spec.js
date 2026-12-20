// Live sessions and presenting (spec 5.7; stories A4, A5, A7, A8, H2): while someone is in a
// call, in fullscreen or presenting, Cookie Jar holds still and leaves the page exactly as it
// is. A live tab keeps its top site's cookies and stands the engine down until 60 s after the
// call or the fullscreen ends; then the site's trackers go again. A fullscreen window or a
// screen capture stands the engine down in every tab, and holds no cookie. Each scenario has
// a browser of its own, with Chrome's fake camera and screen picker; getUserMedia and
// getDisplayMedia need a secure context, so the fixture origins that call them are treated as
// secure. A hold's 60 s are passed with shiftClock.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.js';
import {
  prepareExtension, launch, tabIdOf, readTab, waitForState, waitForSettled, shiftClock, developerMode, reloadExtension, copyWorkingTree,
  ROOT_PAGE, waitForBadge, openPopup, statusOf,
} from './harness.js';

const SEC = 1000;
// The hosts whose pages start a call or a capture.
const MEDIA_HOSTS = ['call.test', 'meet.test', 'share.test', 'hostile.test'];

let server;

before(async () => {
  server = await startServer();
});

after(async () => {
  await server?.close();
});

// A browser of the scenario's own, with the fake media devices, closed when the scenario
// ends; ref: a git ref to build the extension from (the working tree's by default).
async function browser(t, { ref } = {}) {
  const extensionDir = await prepareExtension(ref ? { ref } : {});
  const ctx = await launch({
    extensionDir,
    args: [
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--unsafely-treat-insecure-origin-as-secure=${MEDIA_HOSTS.map((host) => server.url(host, '')).join(',')}`,
    ],
  });
  t.after(() => ctx.close());
  return { ...ctx, extensionDir };
}

// path on host in a new tab, closed when the scenario ends: the page and its tab id.
async function openPage(t, ctx, host, path) {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url(host, path));
  return { page, tabId: await tabIdOf(ctx.sw, page) };
}

// The policy's reasons for the tab now, by name.
const reasonsOf = (sw, tabId) => sw.evaluate(async (id) => {
  await CJState.ready;
  return (await CJPolicy.forTab(id)).reasons.map((r) => r.reason);
}, tabId);
// CJLive's holds for the tab now: {live, presenting}.
const holdsOf = (sw, tabId) => sw.evaluate((id) => CJLive.forTab(id), tabId);
// The sites the regular store holds for live sessions now.
const liveSites = (sw) => sw.evaluate(async () => [...await CJLive.heldSites(false)].sort());
// session `live`'s record of the tab, or null.
const recordOf = (sw, tabId) => sw.evaluate(async (id) => {
  const { live } = await chrome.storage.session.get('live');
  return (live && live.tabs[String(id)]) || null;
}, tabId);
// The names of the cookies a request to host carries, as Chrome has them.
const cookieNames = async (ctx, host) => (await ctx.context.cookies(server.url(host, '/'))).map((c) => c.name);
// The tab's frames, as webNavigation lists them.
const framesOf = (sw, tabId) => sw.evaluate((id) => chrome.webNavigation.getAllFrames({ tabId: id }), tabId);
// Moves the worker's clock on to at, a time of its own clock (CJState.now), as shiftClock does.
const clockTo = async (sw, at) => shiftClock(sw, at - await sw.evaluate(() => CJState.now()));

// Resolves with check()'s value once it is truthy; fails naming what after timeout ms.
async function until(what, check, timeout = 10 * SEC) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() >= deadline) throw new Error(`Timed out after ${timeout} ms waiting until ${what}`);
    await sleep(200);
  }
}

const isLive = async (sw, tabId) => (await reasonsOf(sw, tabId)).includes('live-session');
// The local key under which the old worker stores the time of chrome.runtime.reload()
// (reloadExtension's mark), and that time, read from the new worker, which then removes it.
const RELOAD_MARK = 'e2eReloadingAt';
const reloadMark = (sw) => sw.evaluate(async (key) => {
  const { [key]: at } = await chrome.storage.local.get(key);
  await chrome.storage.local.remove(key);
  return at;
}, RELOAD_MARK);
// The first active report of the tab a worker stores at `since` or later (its own clock), as
// soon as it is stored: a reloaded extension's session storage starts empty. Waits up to 10 s.
const storedAfter = (sw, tabId, since) => until('the new worker stores a live report of the tab', async () => {
  const record = await recordOf(sw, tabId);
  return record && Object.values(record.frames).find((report) => report.active && report.at >= since);
}, 10 * SEC);
// The record of the tab once its top document's banner has been left alone for a hold.
const leftForHold = (sw, tabId) => waitForState(sw, tabId, (tab) => tab.docs[tab.topDocumentId]?.leftAlone === 'holding', { timeout: 15 * SEC });
// The record of the tab once the engine in its top document has started looking for a
// banner: its init found Cookie Jar active.
const engineLooking = (sw, tabId) => waitForState(sw, tabId, (tab) => {
  const state = tab.docs[tab.topDocumentId]?.engine?.state;
  return typeof state === 'string' && state !== 'init' && state !== 'disabled';
}, { timeout: 5 * SEC });
// Whether the page holds an engine style element.
const engineStyles = (page) => page.evaluate(() => document.querySelectorAll('style[id^="autoconsent-"]').length);

test('live-session (fullscreen, A4): an exam in fullscreen is left as it is and keeps its tracker; 60 s after fullscreen ends, the tracker goes', { timeout: 120000 }, async (t) => {
  const ctx = await browser(t);
  const { page, tabId } = await openPage(t, ctx, 'exam.test', '/live/exam.html');
  const open = ctx.context.pages().length;
  await page.click('#start');
  await page.waitForFunction(() => Boolean(document.fullscreenElement));
  await until('the exam tab is live-session', () => isLive(ctx.sw, tabId), 5 * SEC);
  // The element's fullscreen leaves the window as it is (Step 3(a)): its own tab holds, no other.
  assert.deepEqual(await ctx.sw.evaluate(async () => (await chrome.windows.getAll()).map((win) => win.state)), ['normal']);

  // The banner comes 5 s later: the engine leaves it alone. The tracker the page sets then
  // is still there 10 s on.
  await leftForHold(ctx.sw, tabId);
  await page.evaluate(() => setTracker());
  await sleep(10 * SEC);
  assert.ok((await cookieNames(ctx, 'exam.test')).includes('_fbp'), "the exam's tracker is kept");
  // Nothing changed on the page, and nothing opened.
  assert.equal(await page.evaluate(() => Boolean(document.fullscreenElement)), true, 'still fullscreen');
  assert.equal(await page.locator('#truyo-consent-module').isVisible(), true, 'the banner shows');
  assert.equal(await engineStyles(page), 0);
  assert.equal(ctx.context.pages().length, open, 'no tab or window opened');

  // Fullscreen ends: the hold lasts 60 s more, then the tracker goes.
  await page.evaluate(() => document.exitFullscreen());
  await until('the hold is in its 60 s after fullscreen', async () => (await holdsOf(ctx.sw, tabId)).live?.until, 5 * SEC);
  await shiftClock(ctx.sw, 60 * SEC);
  assert.equal(await isLive(ctx.sw, tabId), false);
  await until("the exam's tracker is deleted", async () => !(await cookieNames(ctx, 'exam.test')).includes('_fbp'), 10 * SEC);
});

test('live-session (call, A5): a call holds its tab still and keeps its site\'s tracker; once the stream goes, the hold ends within the heartbeat plus 60 s and the tracker goes; a call left for another site\'s page holds that page not at all', { timeout: 120000 }, async (t) => {
  const ctx = await browser(t);
  const { page, tabId } = await openPage(t, ctx, 'call.test', '/live/call.html');
  await page.click('#join');
  await until('the call tab is live-session', () => isLive(ctx.sw, tabId), 5 * SEC);
  assert.deepEqual(await liveSites(ctx.sw), ['call.test']);

  // The banner comes 4 s after the call starts: the engine leaves it alone. The tracker the
  // page sets during the call is still there 10 s on.
  await leftForHold(ctx.sw, tabId);
  await page.evaluate(() => setTracker());
  await sleep(10 * SEC);
  assert.ok((await cookieNames(ctx, 'call.test')).includes('_fbp'), "the call's site keeps its tracker");
  assert.equal(await page.locator('#truyo-consent-module').isVisible(), true, 'the banner shows');
  assert.equal(await engineStyles(page), 0);

  // The stream goes: within the heartbeat the hold is in its 60 s; past them, the tracker
  // set during the call goes (task-12-additions item 5).
  await page.evaluate(() => hangUp());
  await until('the call has ended', async () => (await holdsOf(ctx.sw, tabId)).live?.until, 15 * SEC);
  await shiftClock(ctx.sw, 60 * SEC);
  assert.equal(await isLive(ctx.sw, tabId), false);
  assert.deepEqual(await liveSites(ctx.sw), []);
  await until("the call's tracker is deleted", async () => !(await cookieNames(ctx, 'call.test')).includes('_fbp'), 10 * SEC);

  // A call again, and the tab goes to another site's page (task-12-concern-rulings A): the
  // call's hold ends at the commit, with no lapse to wait for, and the tracker set during the
  // call goes. The new page is not held: its banner is declined, as on any page.
  await page.click('#join');
  await until('the call tab is live-session again', () => isLive(ctx.sw, tabId), 5 * SEC);
  await page.evaluate(() => setTracker());
  assert.ok((await cookieNames(ctx, 'call.test')).includes('_fbp'));
  const callDocument = (await readTab(ctx.sw, tabId)).topDocumentId;
  await page.goto(server.url('shop.test', '/truyo.html'));
  await waitForState(ctx.sw, tabId, (tab) => tab.topDocumentId !== callDocument, { timeout: 10 * SEC });
  assert.deepEqual(await reasonsOf(ctx.sw, tabId), [], 'the new page is not held');
  assert.equal(await recordOf(ctx.sw, tabId), null);
  assert.deepEqual(await liveSites(ctx.sw), []);
  await waitForSettled(ctx.sw, tabId);
  await page.locator('#truyo-consent-module').waitFor({ state: 'detached', timeout: 10 * SEC });
  await until('the tracker set during the call is deleted', async () => !(await cookieNames(ctx, 'call.test')).includes('_fbp'), 10 * SEC);
});

// The call's video in a shadow root, in an about:blank or srcdoc frame the page fills, or in
// a cross-site frame granted camera, whose own [Join] starts the call: one the page's [Join]
// brings in, or one in the page from the start, whose [Join] is the only click (alone): the
// frame whose report holds the tab, as webNavigation lists it, and how the call ends.
const MEET = (f) => new URL(f.url).hostname === 'meet.test';
const VARIANTS = [
  { name: 'in a shadow root', query: '?shadow=1', reporter: (f) => f.parentFrameId === -1 },
  { name: 'in an about:blank frame', query: '?blank=1', reporter: (f) => f.url === 'about:blank' },
  { name: 'in a srcdoc frame', query: '?srcdoc=1', reporter: (f) => f.url === 'about:srcdoc' },
  { name: 'in a frame granted camera', query: '?frame=1', reporter: MEET, framed: true },
  { name: "in a frame granted camera, joined by the frame's own [Join] alone", query: '?frame=load', reporter: MEET, framed: true, alone: true },
];

for (const variant of VARIANTS) {
  test(`live-session (call ${variant.name}, A5): the call holds the top site; removing the ${variant.framed ? 'frame' : 'stream'} ends the hold`, { timeout: 120000 }, async (t) => {
    const ctx = await browser(t);
    const { page, tabId } = await openPage(t, ctx, 'call.test', `/live/call.html${variant.query}`);
    const top = (await framesOf(ctx.sw, tabId)).find((f) => f.parentFrameId === -1).documentId;
    if (!variant.alone) await page.click('#join');
    if (variant.framed) {
      // The page's [Join] brought the frame in: the page reports it (frame-allow) once it
      // scans again, 1 s after the click, and the report goes 500 ms later. Then the frame's
      // own [Join] starts the call. A frame in the page from the start needs only its own.
      if (!variant.alone) {
        await until('the page reports the frame it granted camera', async () => (await recordOf(ctx.sw, tabId))?.frames[top]?.kinds.includes('frame-allow'), 1.5 * SEC + 5 * SEC);
      }
      await page.frameLocator('iframe').locator('#join').click();
    }
    await until('the call tab is live-session', () => isLive(ctx.sw, tabId), 5 * SEC);
    const reporter = (await framesOf(ctx.sw, tabId)).find(variant.reporter);
    const report = await until(`the report of ${reporter.url} is recorded`, async () => (await recordOf(ctx.sw, tabId))?.frames[reporter.documentId], 5 * SEC);
    assert.deepEqual([report.active, report.kinds], [true, ['media']], `the report of ${reporter.url} holds the tab`);
    assert.equal((await recordOf(ctx.sw, tabId)).site, 'call.test');
    assert.deepEqual(await liveSites(ctx.sw), ['call.test'], 'the top site is held, not a framed one');
    if (variant.alone) assert.equal((await recordOf(ctx.sw, tabId)).frames[top], undefined, 'the page, which saw no click, reports nothing');

    const removedAt = variant.framed ? await ctx.sw.evaluate(() => CJState.now()) : null;
    await page.evaluate(() => hangUp());
    const heldUntil = await until('the call has ended', async () => (await holdsOf(ctx.sw, tabId)).live?.until, (variant.alone ? 12 : 10) * SEC + 5 * SEC);
    if (variant.alone) {
      // The frame went, and its content.js with it; nothing else in the tab reports. Its
      // report unheard for 12 s, at most 12 s after the frame went, has the tab's frames
      // checked (task-12 round 1, D): the report ends at the check, and the hold 60 s after,
      // not 60 s after the report's lapse.
      const record = await until("the frame's report has ended", async () => {
        const r = await recordOf(ctx.sw, tabId);
        return r && Number.isFinite(r.endedAt) && r;
      }, 5 * SEC);
      const { endedAt } = record;
      assert.ok(endedAt - removedAt < 15 * SEC, `the frame's report ended ${endedAt - removedAt} ms after the frame went: within 12 s, and 3 s for a busy machine`);
      assert.deepEqual([heldUntil, record.frames], [endedAt + 60 * SEC, {}]);
      await clockTo(ctx.sw, endedAt + 59 * SEC);
      assert.equal(await isLive(ctx.sw, tabId), true, "held 59 s after the frame's report ended");
      assert.deepEqual(await liveSites(ctx.sw), ['call.test']);
      await clockTo(ctx.sw, endedAt + 61 * SEC);
    } else if (variant.framed) {
      // The frame went, and its content.js with it. The page's next heartbeat, at most 10 s
      // on, finds no frame granted camera; the frames Chrome lists then end the frame's report
      // too (task-12-concern-rulings B). The hold ends 60 s after the page's report, not 60 s
      // after the frame's report lapses.
      const record = await until("the page's report is written", async () => {
        const r = await recordOf(ctx.sw, tabId);
        return r && r.frames[top] && !r.frames[top].active && r;
      }, 5 * SEC);
      const endedAt = record.frames[top].at;
      assert.ok(endedAt - removedAt < 11 * SEC, `the page reported ${endedAt - removedAt} ms after the frame went: within its next heartbeat`);
      assert.deepEqual([record.endedAt, heldUntil, record.frames[reporter.documentId]], [endedAt, endedAt + 60 * SEC, undefined]);
      await clockTo(ctx.sw, endedAt + 59 * SEC);
      assert.equal(await isLive(ctx.sw, tabId), true, "held 59 s after the page's report");
      assert.deepEqual(await liveSites(ctx.sw), ['call.test']);
      await clockTo(ctx.sw, endedAt + 61 * SEC);
    } else {
      await shiftClock(ctx.sw, 60 * SEC);
    }
    assert.equal(await isLive(ctx.sw, tabId), false);
    assert.deepEqual(await liveSites(ctx.sw), []);
  });
}

// A7: the presenting cases. While presenting, a second tab's banner is left alone, and its
// tracker still goes; 60 s after the presenting ends, the engine acts again.
async function presentingHolds(t, ctx, presenterTab, end) {
  const { page: shop, tabId: shopTab } = await openPage(t, ctx, 'shop.test', '/truyo.html');
  const shopRecord = await waitForSettled(ctx.sw, shopTab);
  assert.equal(shopRecord.docs[shopRecord.topDocumentId].engine.state, 'disabled', 'the engine does not run in the second tab');
  assert.equal(await shop.locator('#truyo-consent-module').isVisible(), true, "the second tab's banner shows");
  assert.deepEqual(await reasonsOf(ctx.sw, shopTab), ['presenting']);
  // Presenting holds no cookie: the second tab's tracker goes on time.
  await shop.evaluate(() => { document.cookie = '_fbp=fb.1.shop; path=/; max-age=31536000'; });
  await until("the second tab's tracker is deleted", async () => !(await cookieNames(ctx, 'shop.test')).includes('_fbp'), 10 * SEC);

  // Presenting ends; for 60 s every tab still holds.
  await end();
  await until('presenting is in its 60 s', async () => (await holdsOf(ctx.sw, shopTab)).presenting?.until, 15 * SEC);
  assert.deepEqual(await reasonsOf(ctx.sw, shopTab), ['presenting']);
  assert.ok((await reasonsOf(ctx.sw, presenterTab)).includes('presenting'));
  await shiftClock(ctx.sw, 60 * SEC);
  assert.deepEqual(await reasonsOf(ctx.sw, shopTab), []);
  assert.equal((await reasonsOf(ctx.sw, presenterTab)).includes('presenting'), false);
  // The engine acts again: the reloaded second tab's banner is declined.
  const before = shopRecord.topDocumentId;
  await shop.reload();
  await waitForState(ctx.sw, shopTab, (tab) => tab.topDocumentId !== before);
  await waitForSettled(ctx.sw, shopTab);
  await shop.locator('#truyo-consent-module').waitFor({ state: 'detached', timeout: 10 * SEC });
}

test('live-session (presenting: a fullscreen window, A7): every tab holds still until 60 s after the window leaves fullscreen, and holds no cookie', { timeout: 120000 }, async (t) => {
  const ctx = await browser(t);
  // A page whose banner comes 4 s after it loads; the window goes fullscreen meanwhile, once
  // the engine has started looking for it (its load can come before the engine's init).
  const { page, tabId } = await openPage(t, ctx, 'news.test', '/late-banner.html?delay=4000');
  await engineLooking(ctx.sw, tabId);
  const windowId = await ctx.sw.evaluate(async (id) => (await chrome.tabs.get(id)).windowId, tabId);
  await ctx.sw.evaluate((id) => chrome.windows.update(id, { state: 'fullscreen' }), windowId);
  await until('the tab is presenting', async () => (await reasonsOf(ctx.sw, tabId)).includes('presenting'), 5 * SEC);
  await leftForHold(ctx.sw, tabId);
  assert.equal(await page.locator('#truyo-consent-module').isVisible(), true, "the first tab's banner shows");
  assert.deepEqual(await liveSites(ctx.sw), [], 'no site is held');
  await presentingHolds(t, ctx, tabId, () => ctx.sw.evaluate((id) => chrome.windows.update(id, { state: 'normal' }), windowId));
});

test('live-session (presenting: a screen capture, A7): every tab holds still until 60 s after the capture stops; only the capturing tab\'s site is held', { timeout: 120000 }, async (t) => {
  const ctx = await browser(t);
  const { page, tabId } = await openPage(t, ctx, 'share.test', '/live/share.html');
  await page.click('#share');
  await until('the tab is presenting', async () => (await reasonsOf(ctx.sw, tabId)).includes('presenting'), 5 * SEC);
  // The capture is a live track too: its own tab is live-session, as a call's is.
  assert.deepEqual(await reasonsOf(ctx.sw, tabId), ['live-session', 'presenting']);
  assert.deepEqual(await liveSites(ctx.sw), ['share.test']);
  // The banner comes 4 s after the share starts: the engine leaves it alone.
  await leftForHold(ctx.sw, tabId);
  assert.equal(await page.locator('#truyo-consent-module').isVisible(), true, "the presenter's banner shows");
  await presentingHolds(t, ctx, tabId, () => page.evaluate(() => stopShare()));
});

test('hostile-live (A8): a canvas stream holds nothing, and a framed ad site\'s tracker still goes; a real call holds the page\'s own site only', { timeout: 120000 }, async (t) => {
  const ctx = await browser(t);
  const { page, tabId } = await openPage(t, ctx, 'hostile.test', '/live/hostile-live.html');
  await page.waitForFunction(() => !document.getElementById('pixel').paused);
  // The person's click gives the tab sticky activation, and content.js scans again 1 and 5 s on.
  await page.mouse.click(5, 5);
  const clickedAt = Date.now();
  const { page: ads } = await openPage(t, ctx, 'ads.test', '/plain.html');
  const setAdTracker = () => ads.evaluate(() => { document.cookie = '_fbp=fb.1.ads; path=/; max-age=31536000'; });
  await setAdTracker();
  await until("ads.test's tracker is deleted", async () => !(await cookieNames(ctx, 'ads.test')).includes('_fbp'), 10 * SEC);
  await sleep(Math.max(0, clickedAt + 6 * SEC - Date.now()));
  assert.equal(await recordOf(ctx.sw, tabId), null, 'no live hold is recorded');
  assert.equal(await isLive(ctx.sw, tabId), false);

  // A real call on the same page: its site is held and the engine stands down there, but the
  // framed ad site's tracker still goes.
  await page.click('#join');
  await until('the page is live-session', () => isLive(ctx.sw, tabId), 5 * SEC);
  assert.equal((await ctx.sw.evaluate((id) => CJPolicy.forTab(id), tabId)).mode, 'stand-down');
  assert.deepEqual(await liveSites(ctx.sw), ['hostile.test']);
  await setAdTracker();
  await until("ads.test's tracker is deleted during the call", async () => !(await cookieNames(ctx, 'ads.test')).includes('_fbp'), 10 * SEC);
});

test('live-reinjected (H2, A4): after the extension reloads, its content.js injected again reports the call already playing: within 3 s the tab is live-session again', { timeout: 90000 }, async (t) => {
  const ctx = await browser(t);
  await developerMode(ctx.context);
  const { page, tabId } = await openPage(t, ctx, 'call.test', '/live/call.html');
  await page.click('#join');
  await until('the call tab is live-session', () => isLive(ctx.sw, tabId), 5 * SEC);

  // H2's 3 s, on the worker's clock (round 1, I1): from chrome.runtime.reload() itself, as the
  // old worker marked it just before the call, to the new worker's stored report of the
  // call. No clock is shifted here: both are Date.now().
  const sw = await reloadExtension(ctx.context, ctx.sw, { mark: RELOAD_MARK });
  const reloadingAt = await reloadMark(sw);
  const report = await storedAfter(sw, tabId, reloadingAt);
  assert.ok(report.at - reloadingAt <= 3 * SEC, `the call was reported ${report.at - reloadingAt} ms after the reload`);
  assert.equal(await isLive(sw, tabId), true, 'the call tab is live-session again');
  assert.equal(await page.evaluate(() => !document.querySelector('video').paused), true, 'the call plays on');
});

test('update-mid-session (H2): an update from 1.1.2 during a call: within 3 s the live hold is back, a tracker set after it is kept while the call plays, and the tab 1.1.2 hid asks for a reload', { timeout: 150000 }, async (t) => {
  const ctx = await browser(t, { ref: 'e589faf' }); // 1.1.2
  await developerMode(ctx.context);
  assert.equal(await ctx.sw.evaluate(() => typeof CJLifecycle), 'undefined', '1.1.2 runs');
  const { page: call, tabId: callTab } = await openPage(t, ctx, 'call.test', '/live/call.html');
  await call.click('#join');
  await call.waitForFunction(() => Boolean(window.__startedAt));
  const { page: root, tabId: rootTab } = await openPage(t, ctx, 'legacy.test', ROOT_PAGE);
  await root.locator('#root').waitFor({ state: 'hidden', timeout: 20 * SEC });

  // The update: the extension's files become the working tree's, then it reloads. H2's 3 s
  // are measured on the worker's clock from the reload itself, as in live-reinjected.
  copyWorkingTree(ctx.extensionDir);
  const sw = await reloadExtension(ctx.context, ctx.sw, { mark: RELOAD_MARK });
  const reloadingAt = await reloadMark(sw);
  const report = await storedAfter(sw, callTab, reloadingAt);
  assert.ok(report.at - reloadingAt <= 3 * SEC, `the call was reported ${report.at - reloadingAt} ms after the update`);
  assert.equal(await isLive(sw, callTab), true, 'the call tab is live-session');

  // The tracker the page sets now is still there 10 s on, while the call plays.
  await call.evaluate(() => setTracker());
  await sleep(10 * SEC);
  assert.ok((await cookieNames(ctx, 'call.test')).includes('_fbp'), "the call's site keeps its tracker");
  assert.equal(await call.evaluate(() => !document.querySelector('video').paused), true, 'the call plays on');

  // The tab whose root 1.1.2 hid shows '!' and asks for a reload.
  await waitForState(sw, rootTab, (tab) => tab.needsReload === true, { timeout: 10 * SEC });
  await waitForBadge(sw, rootTab, (text) => text === '!');
  const popup = await openPopup({ context: ctx.context, sw }, root);
  t.after(() => popup.close());
  assert.ok((await statusOf(popup)).includes('Reload this tab to finish updating Cookie Jar'), JSON.stringify(await statusOf(popup)));
});
