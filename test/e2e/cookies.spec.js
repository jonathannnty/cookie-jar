// Cookie deletion: a cookie the rule deletes goes once its 5 s grace is up, and the
// cookies the rule keeps stay; a paused site's cookies are held until it is resumed;
// a local site's cookies are held until "Run on local development sites" is on.
// Pauses are made in the worker, as the popup's pause button makes them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.js';
import { prepareExtension, launch, tabIdOf, waitForSettled } from './harness.js';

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

const YEAR = 60 * 60 * 24 * 365;

// PAUSE_SITE and RESUME_SITE, sent from inside the worker.
const pause = (tabId) => ctx.sw.evaluate((id) => CJMessages.handle({ type: 'PAUSE_SITE', tabId: id }, { url: chrome.runtime.getURL('popup/popup.html') }), tabId);
const resume = (tabId, site) => ctx.sw.evaluate(
  ([id, s]) => CJMessages.handle({ type: 'RESUME_SITE', tabId: id, site: s, incognito: false }, { url: chrome.runtime.getURL('popup/popup.html') }), [tabId, site],
);

// "Run on local development sites", saved as Options saves it.
const runOnLocalSites = (on) => ctx.sw.evaluate(async (value) => {
  const { preferences } = await chrome.storage.sync.get('preferences');
  await chrome.storage.sync.set({ preferences: { ...CookiePrefs.mergePrefs(preferences), runOnLocalSites: value } });
}, on);

// The cookies the page can read, as name=value, sorted.
const cookiesOf = (page) => page.evaluate(() => document.cookie.split('; ').filter(Boolean).sort());
const namesOf = async (page) => (await cookiesOf(page)).map((c) => c.split('=')[0]);

// The page sets a cookie, as its own scripts would.
const setCookie = (page, pair) => page.evaluate(([p, age]) => { document.cookie = `${p}; path=/; max-age=${age}`; }, [pair, YEAR]);

// Resolves once the page can no longer read the cookie; Playwright's TimeoutError if it
// still can after timeout ms.
const gone = (page, name, timeout) => page.waitForFunction(
  (n) => !document.cookie.split('; ').some((c) => c.startsWith(`${n}=`)), name, { polling: 100, timeout },
);

// Waits until ms after the page set its cookies (window.__setAt).
async function untilAfterSet(page, ms) {
  const setAt = await page.evaluate(() => window.__setAt);
  await sleep(Math.max(0, setAt + ms - Date.now()));
}

// trackers.html on host, which has set its four cookies.
async function openTrackers(t, host) {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url(host, '/trackers.html'));
  assert.deepEqual(await page.evaluate(() => window.__present), ['_fbp', '_gcl_au', 'lang', 'sessionid'], `${host}: the page set its cookies`);
  return page;
}

test('tracker-deleted: the trackers go after their grace, the sign-in and functional cookies stay', { timeout: 60000 }, async (t) => {
  const page = await openTrackers(t, 'shop.test');
  await untilAfterSet(page, 3000);
  assert.deepEqual(await namesOf(page), ['_fbp', '_gcl_au', 'lang', 'sessionid'], 'nothing goes within the 5 s grace');
  // Then the trackers go: polled until the grace plus 5 s, 10 s after the set (plan line 144).
  const setAt = await page.evaluate(() => window.__setAt);
  while (JSON.stringify(await namesOf(page)) !== '["lang","sessionid"]' && Date.now() < setAt + 10000) await sleep(100);
  assert.deepEqual(await namesOf(page), ['lang', 'sessionid']);
});

test('pause-holds-cookies: a paused site keeps its trackers until it is resumed', { timeout: 90000 }, async (t) => {
  t.after(() => resume(undefined, 'held.test'));
  const page = await openTrackers(t, 'held.test');
  const tabId = await tabIdOf(ctx.sw, page);
  await waitForSettled(ctx.sw, tabId);
  assert.deepEqual(await pause(tabId), { site: 'held.test', synced: true });

  await setCookie(page, '_fbp=2');
  await sleep(8000);
  assert.ok((await cookiesOf(page)).includes('_fbp=2'), 'the paused site keeps _fbp');

  assert.deepEqual(await resume(tabId, 'held.test'), { ok: true });
  await setCookie(page, '_fbp=3');
  await gone(page, '_fbp', 10000);
});

test('local-holds-cookies: a local site keeps its trackers until the local switch is on', { timeout: 60000 }, async (t) => {
  t.after(() => runOnLocalSites(false));
  const page = await openTrackers(t, 'localhost');
  await untilAfterSet(page, 8000);
  const names = await namesOf(page);
  assert.ok(names.includes('_fbp') && names.includes('_gcl_au'), `localhost keeps its trackers: ${names}`);

  await runOnLocalSites(true);
  await page.reload();
  await gone(page, '_fbp', 10000);
});
