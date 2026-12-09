// Visit-scoped analytics IDs (spec 5.5, stories D8 and D9): a site's own analytics ID stays
// while a tab is on the site, so a page that picks its A/B variant from it keeps the variant
// from page to page, and it goes once the last tab has left; a sign-in page that checks its
// own test cookie before it lets anyone sign in finds it there.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.js';
import { prepareExtension, launch, tabIdOf } from './harness.js';

const SEC = 1000;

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

// A new tab, closed when the scenario ends.
async function newPage(t) {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  return page;
}

// The cookies of that name Chrome has for the site's hosts.
const cookiesOf = (site, name) => ctx.sw.evaluate(({ s, n }) => chrome.cookies.getAll({ domain: s, name: n }), { s: site, n: name });

// The site's visits in the regular store, as Cookie Jar keeps them (session `visits`).
const visitOf = (site) => ctx.sw.evaluate(async (s) => {
  const { visits } = await chrome.storage.session.get('visits');
  return (visits && visits.regular && visits.regular[s]) || null;
}, site);

// Polls read() every 200 ms until ok(value); then the value. Fails after timeout ms.
async function waitFor(what, read, ok, timeout) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() >= deadline) throw new Error(`Timed out after ${timeout} ms waiting for ${what}; last: ${JSON.stringify(value)}`);
    await sleep(200);
  }
}

// D8. Each page of ab.test reads _ga and writes it again, and shows the variant its client ID
// gives. The person spends 6 s on each page, longer than a deletion's 5 s grace: were _ga
// deleted as the site set it, the next page would make a new client ID.
test('ab-stable: a page that picks its variant from _ga shows the same variant on 5 pages in a row; _ga is gone 10 s after the last tab leaves', { timeout: 120000 }, async (t) => {
  const page = await newPage(t);
  await page.goto(server.url('ab.test', '/visits/ab.html?p=1'));
  const tabId = await tabIdOf(ctx.sw, page);
  const pages = [];
  for (let p = 1; p <= 5; p += 1) {
    await page.waitForFunction((n) => window.__page === n, p);
    pages.push(await page.evaluate(() => ({ page: window.__page, variant: window.__variant, client: window.__client })));
    await sleep(6 * SEC);
    if (p < 5) await Promise.all([page.waitForURL(`**/visits/ab.html?p=${p + 1}`), page.click('#next')]);
  }
  t.diagnostic(`pages: ${JSON.stringify(pages)}`);
  assert.deepEqual(pages.map((p) => p.page), [1, 2, 3, 4, 5]);
  assert.equal(new Set(pages.map((p) => p.client)).size, 1, `one client ID on every page: ${JSON.stringify(pages)}`);
  assert.equal(new Set(pages.map((p) => p.variant)).size, 1, 'one variant on every page');
  assert.deepEqual((await cookiesOf('ab.test', '_ga')).map((c) => c.value), [pages[0].client], 'kept while the tab is on the site');
  assert.deepEqual((await visitOf('ab.test')).tabs, [tabId]);

  // The last tab leaves the site: _ga is gone within 10 s, and so is the visit.
  await page.goto(server.url('away.test', '/plain.html'));
  await waitFor('_ga to go from ab.test', () => cookiesOf('ab.test', '_ga'), (list) => list.length === 0, 10 * SEC);
  assert.equal(await visitOf('ab.test'), null);
});

// D9. The page sets test_cookie as it loads, and lets the person sign in only if the cookie is
// still there 10 s later; the server signs them in only if the POST carries it.
test('cookie-check-login: a page that sets test_cookie and checks for it 10 s later allows the sign-in POST, which succeeds', { timeout: 90000 }, async (t) => {
  const page = await newPage(t);
  await page.goto(server.url('check.test', '/visits/cookie-check.html'));
  await page.locator('#signin:enabled').waitFor({ timeout: 20 * SEC });
  assert.equal(await page.textContent('#check'), 'Cookies work');
  assert.ok(await page.evaluate(() => window.__checkedAt) > 0, 'the page looked');
  await Promise.all([page.waitForURL(/\/visits\/cookie-check\.html\?view=(home|failed)$/), page.click('#signin')]);
  assert.equal(await page.textContent('#state'), 'Signed in');
  assert.equal((await cookiesOf('check.test', 'test_cookie')).length, 1, 'test_cookie is kept');
});
