// Nothing leaves the browser (story H7, finding M9). A fresh install, the fixtures, and the
// popup, Options and the full page make no request to any host outside the machine. A web
// page cannot load or probe the extension's files. The popup needs no remote font.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.js';
import { prepareExtension, launch, tabIdOf, waitForState, waitForSettled, openPopup } from './harness.js';

const SEC = 1000;
// The fixtures' own hosts (*.test, mapped to 127.0.0.1). Loopback itself is not exempt: a
// request to a service on the person's machine is recorded and failed like any other.
const LOCAL_HOST = /(^|\.)test$/;
// The probes the scenario makes itself.
const PROBE = /probe\.invalid|127\.0\.0\.1:9\//;
const FONT_HOSTS = ['fonts.googleapis.com', 'fonts.gstatic.com'];
// Everything that leaves the machine, by the browser's own interception.
const NETWORK = ['http://*', 'https://*', 'ws://*', 'wss://*'];
// *.test goes to the server and every other host is not found, so a request the
// interception missed fails in the browser too (Chrome keeps the last flag, so this holds
// the harness's own rule as well).
const HOST_RULES = '--host-resolver-rules=MAP *.test 127.0.0.1, MAP * ~NOTFOUND, EXCLUDE 127.0.0.1';

let server;
let ctx;
let logDir;

// Every request the browser makes to a host outside the machine. Each is failed, so nothing
// leaves it. Two recorders, because each misses what the other sees (Playwright 1.61,
// Chromium 149): the browser's own interception (CDP Fetch on the browser target) sees a tab
// the extension opens in the background, which context.route does not, and context.route
// sees the service worker's fetch, which the browser target's Fetch does not. A request to a
// host in `held` is recorded and left unanswered, as a network that goes nowhere leaves it.
const outside = [];
const held = new Set();
async function recordOutside(context) {
  const cdp = await context.browser().newBrowserCDPSession();
  cdp.on('Fetch.requestPaused', ({ requestId, request }) => {
    const { hostname } = new URL(request.url);
    if (LOCAL_HOST.test(hostname)) {
      cdp.send('Fetch.continueRequest', { requestId }).catch(() => {});
      return;
    }
    outside.push({ url: request.url, method: request.method });
    if (held.has(hostname)) return;
    cdp.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }).catch(() => {}); // the tab may be gone
  });
  await cdp.send('Fetch.enable', { patterns: NETWORK.map((urlPattern) => ({ urlPattern })) });
  await context.route('**/*', (route) => {
    const { hostname, href } = new URL(route.request().url());
    if (LOCAL_HOST.test(hostname) || !/^(https?|wss?):$/.test(new URL(href).protocol)) return route.fallback();
    outside.push({ url: href, method: route.request().method() });
    return held.has(hostname) ? undefined : route.abort('blockedbyclient');
  });
}
// What was recorded that is not one of the probes.
const unexpected = () => outside.filter(({ url }) => !PROBE.test(url));

// The browser's own log of every request since it started (--log-net-log), as {initiator, url}
// for each request to a host outside the machine. It reaches back to the worker's first start,
// which the two recorders above are too late for, and it names who asked: the extension
// (chrome-extension://<id>) or a fixture page (a *.test origin). The browser's own requests
// (its clock, its sign-in check) name no initiator and are left out.
const REQUEST = /"initiator":"([^"]+)","load_flags":\d+,"method":"[A-Z]+","network_isolation_key":"[^"]*","request_type":"[^"]*","site_for_cookies":"[^"]*","url":"([^"]+)"/g;
function loggedOutside() {
  const text = fs.readFileSync(path.join(logDir, 'net.json'), 'utf8');
  return [...text.matchAll(REQUEST)]
    .map(([, initiator, url]) => ({ initiator, url }))
    .filter(({ url }) => /^(https?|wss?):/.test(url) && !LOCAL_HOST.test(new URL(url).hostname))
    .filter(({ initiator }) => initiator.startsWith('chrome-extension://')
      || (/^https?:\/\/[^/:]+(:\d+)?$/.test(initiator) && LOCAL_HOST.test(new URL(initiator).hostname)));
}

before(async () => {
  server = await startServer();
  // firstRun: the profile is a fresh install's, so its first-run work is in this run.
  logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cj-netlog-'));
  ctx = await launch({
    extensionDir: await prepareExtension(), firstRun: true, args: [HOST_RULES, `--log-net-log=${path.join(logDir, 'net.json')}`],
  });
  // A worker's fetch before the recorders are on: only the browser's own log can have it.
  await ctx.sw.evaluate(() => fetch('https://probe.invalid/before-recorders').catch(() => {}));
  await recordOutside(ctx.context);
});

after(async () => {
  try {
    await ctx?.close();
  } finally {
    await server?.close();
    if (logDir) fs.rmSync(logDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

// Resolves once the worker has seen the page's document and its content script (a page with
// no banner never settles the engine's detection), or, with settled, once the engine is done.
async function pageSeen(page, { settled = false } = {}) {
  const tabId = await tabIdOf(ctx.sw, page);
  if (settled) await waitForSettled(ctx.sw, tabId);
  else await waitForState(ctx.sw, tabId, (tab) => tab.docs[tab.topDocumentId]?.contentReady === true);
}

// A page of the extension in a new tab, once it has loaded.
async function openExtensionPage(t, file) {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(`chrome-extension://${ctx.extensionId}/${file}`);
  return page;
}

test('no-network: the worker, a fresh install, the fixtures and the three pages make no request outside the machine', { timeout: 180000 }, async (t) => {
  // The recording sees what it must: a worker's fetch (to a remote host, and to loopback), a tab
  // the extension opens, and a page's fetch.
  const worker = await ctx.sw.evaluate(() => fetch('https://probe.invalid/worker').then(() => 'resolved', () => 'failed'));
  const loopback = await ctx.sw.evaluate(() => fetch('http://127.0.0.1:9/').then(() => 'resolved', () => 'failed'));
  // The tab's page is Chromium's error page once the request fails (Playwright reports it as
  // chrome-error://chromewebdata/), so it is followed by its id, in the worker.
  const probeTab = await ctx.sw.evaluate(async () => (await chrome.tabs.create({ url: 'https://probe.invalid/tab', active: false })).id);
  for (const start = Date.now(); !outside.some(({ url }) => url === 'https://probe.invalid/tab'); await sleep(100)) {
    assert.ok(Date.now() - start < 5000, "the extension's tab was never recorded");
  }
  let frame;
  for (const start = Date.now(); !frame?.errorOccurred; await sleep(100)) {
    assert.ok(Date.now() - start < 5000, `the extension's tab was recorded but its load did not fail: ${JSON.stringify(frame)}`);
    frame = await ctx.sw.evaluate((tabId) => chrome.webNavigation.getFrame({ tabId, frameId: 0 }), probeTab);
  }
  await ctx.sw.evaluate((tabId) => chrome.tabs.remove(tabId), probeTab);
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('probe.test', '/plain.html'));
  const fromPage = await page.evaluate(() => fetch('https://probe.invalid/page').then(() => 'resolved', () => 'failed'));
  assert.deepEqual([worker, loopback, fromPage], ['failed', 'failed', 'failed']);
  const seen = outside.filter(({ url }) => PROBE.test(url)).map(({ url }) => url).sort();
  assert.deepEqual(seen, ['http://127.0.0.1:9/', 'https://probe.invalid/page', 'https://probe.invalid/tab', 'https://probe.invalid/worker'],
    'the worker fetches (remote and loopback), the tab the extension opened and the page fetch are all recorded');

  // The first install's own work (the welcome page opens 5 s after it).
  await sleep(7 * SEC);
  // The first install opened no remote tab: each open tab is an extension page, about:blank or a
  // fixture (the recorders and the net log were not on yet when it started).
  const tabs = await ctx.sw.evaluate(async () => (await chrome.tabs.query({})).map((tab) => tab.pendingUrl || tab.url));
  assert.deepEqual(tabs.filter((url) => !(url === 'about:blank' || url.startsWith(`chrome-extension://${ctx.extensionId}/`) || LOCAL_HOST.test(new URL(url).hostname))), []);

  // Fixtures: a plain page, trackers, a consent banner (the engine answers it), a page with frames.
  for (const [host, file, settled] of [['plain.test', '/plain.html', false], ['ads.test', '/trackers.html', false], ['legit.test', '/consent/legit.html', true], ['frames.test', '/frames.html', true]]) {
    await page.goto(server.url(host, file));
    await pageSeen(page, { settled });
  }

  // The popup (it asks the worker for the tab's cookies), Options and the full page.
  const popup = await openPopup(ctx, page);
  t.after(() => popup.close());
  for (const file of ['options/options.html', 'fullpage/fullpage.html']) {
    const extensionPage = await openExtensionPage(t, file);
    await extensionPage.waitForLoadState('load');
    await sleep(500);
  }
  await sleep(2 * SEC);

  assert.deepEqual(unexpected(), []);
  // The browser's log has the probe from before the recorders, so it was watching, and nothing else.
  assert.deepEqual(loggedOutside().map(({ url }) => url), ['https://probe.invalid/before-recorders']);
});

test('extension-probe: a web page cannot load or fetch the extension\'s files', { timeout: 60000 }, async (t) => {
  // What a page on a web site sees of the extension's icon, loaded as an image and fetched.
  const asPage = async (context, extensionId) => {
    const page = await context.newPage();
    try {
      await page.goto(server.url('probe.test', '/plain.html'));
      return await page.evaluate(async (id) => {
        const url = `chrome-extension://${id}/icons/icon16.png`;
        const image = await new Promise((resolve) => {
          const img = new Image();
          img.onload = () => resolve('loaded');
          img.onerror = () => resolve('failed');
          img.src = url;
        });
        const fetched = await fetch(url).then((r) => r.ok, () => false);
        return { image, fetched };
      }, extensionId);
    } finally {
      await page.close();
    }
  };

  assert.deepEqual(await asPage(ctx.context, ctx.extensionId), { image: 'failed', fetched: false });

  // The probe can tell: in a build that does expose the icon, the same page loads it.
  const dir = await prepareExtension();
  const manifestFile = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  manifest.web_accessible_resources = [{ resources: ['icons/*'], matches: ['<all_urls>'] }];
  fs.writeFileSync(manifestFile, JSON.stringify(manifest));
  const exposed = await launch({ extensionDir: dir });
  t.after(() => exposed.close());
  assert.equal((await asPage(exposed.context, exposed.extensionId)).image, 'loaded');
});

test('popup-offline-fonts: with the font hosts unreachable, the popup\'s rows are visible within 1 s and it asks for no font', { timeout: 60000 }, async (t) => {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('fonts.test', '/plain.html'));
  await pageSeen(page);
  // A network that goes nowhere: a request for a font host is held, so a page that waited
  // for one would stay blank.
  for (const host of FONT_HOSTS) held.add(host);
  t.after(() => { for (const host of FONT_HOSTS) held.delete(host); });
  const before = outside.length;

  await page.bringToFront();
  const opened = ctx.context.waitForEvent('page', { predicate: (p) => p.url().endsWith('/popup/popup.html') });
  await ctx.sw.evaluate(() => chrome.tabs.create({ url: chrome.runtime.getURL('popup/popup.html'), active: false }));
  const popup = await opened;
  t.after(() => popup.close());
  const start = Date.now();
  await popup.locator('#rows .toggle-row').first().waitFor({ state: 'visible', timeout: 1000 });
  assert.ok(Date.now() - start <= 1000);
  assert.equal(await popup.locator('#rows .toggle-row').count(), 3);
  assert.deepEqual(outside.slice(before).filter(({ url }) => FONT_HOSTS.some((host) => url.includes(host))), []);
});
