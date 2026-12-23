// Sign-in holds (spec 5.6): while someone signs in, Cookie Jar holds still on the site. It
// keeps the site's own cookies, stands the engine down, and can be turned back on; once a
// hold ends, the site's trackers go again. Each scenario has a browser of its own: a hold
// lasts 15 minutes and "Not signing in?" 60, so one scenario's holds would stand in for
// the next one's.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.js';
import { prepareExtension, launch, tabIdOf, waitForState, waitForSettled, shiftClock } from './harness.js';

const SEC = 1000;
const enc = encodeURIComponent;

let server;

before(async () => {
  server = await startServer();
});

after(async () => {
  await server?.close();
});

// A browser of the scenario's own, closed when the scenario ends.
async function browser(t) {
  const ctx = await launch({ extensionDir: await prepareExtension() });
  t.after(() => ctx.close());
  return ctx;
}

// A new tab, closed when the scenario ends.
async function newPage(t, ctx) {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  return page;
}

// The sites the regular store holds now, as Cookie Jar reads them.
const heldSites = (ctx) => ctx.sw.evaluate(async () => [...await CJHolds.heldSites(false)].sort());

// Resolves once site is held; fails after timeout ms.
async function waitForHeld(ctx, site, timeout = 5 * SEC) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const held = await heldSites(ctx);
    if (held.includes(site)) return;
    if (Date.now() >= deadline) throw new Error(`${site} is not held after ${timeout} ms; held: ${JSON.stringify(held)}`);
    await sleep(100);
  }
}

// The cookies a request to host carries, by name, as Chrome has them (HttpOnly ones too).
async function cookiesOn(ctx, host) {
  const cookies = await ctx.context.cookies(server.url(host, '/'));
  return Object.fromEntries(cookies.map((cookie) => [cookie.name, cookie]));
}

// Resolves once host's cookie named name is gone; fails after timeout ms.
async function goneFrom(ctx, host, name, timeout) {
  const deadline = Date.now() + timeout;
  while (Object.hasOwn(await cookiesOn(ctx, host), name)) {
    if (Date.now() >= deadline) throw new Error(`${name} is still on ${host} after ${timeout} ms`);
    await sleep(100);
  }
}

const hasCookie = (page, name) => page.evaluate((n) => document.cookie.split('; ').some((c) => c.startsWith(`${n}=`)), name);
const cookieNames = (page) => page.evaluate(() => document.cookie.split('; ').filter(Boolean).map((c) => c.split('=')[0]).sort());

// Resolves once the page can no longer read the cookie; Playwright's TimeoutError if it
// still can after timeout ms.
const gone = (page, name, timeout) => page.waitForFunction(
  (n) => !document.cookie.split('; ').some((c) => c.startsWith(`${n}=`)), name, { polling: 100, timeout },
);

// Waits until ms after the page's own time stamp, window[stamp].
async function untilAfter(page, stamp, ms) {
  const at = await page.evaluate((s) => window[s], stamp);
  await sleep(Math.max(0, at + ms - Date.now()));
}

// The popup, as a page in an inactive tab of the window whose active tab is page's, once
// its status line shows.
async function openPopup(t, ctx, page) {
  await page.bringToFront();
  const opened = ctx.context.waitForEvent('page', { predicate: (p) => p.url().endsWith('/popup/popup.html') });
  await ctx.sw.evaluate(() => chrome.tabs.create({ url: chrome.runtime.getURL('popup/popup.html'), active: false }));
  const popup = await opened;
  t.after(() => popup.close());
  await popup.waitForSelector('#statusRows .status-row');
  return popup;
}

const statusOf = (popup) => popup.locator('#statusRows .status-text').allTextContents();

// "Not signing in? Turn back on here": TURN_BACK_ON for the tab's sign-in hold, sent from
// the popup page as the popup's actions send it.
const notSigningIn = (popup, tabId) => popup.evaluate(
  (id) => chrome.runtime.sendMessage({ type: 'TURN_BACK_ON', tabId: id, reason: 'signin-hold' }), tabId,
);

test('oauth-redirect: a provider no list knows keeps the cookie its way back needs; the app is held when the tab returns, until the holds end', { timeout: 120000 }, async (t) => {
  const ctx = await browser(t);
  const page = await newPage(t, ctx);
  await page.goto(server.url('a.test', '/signin/app.html'));
  await page.click('#signin');
  await page.waitForURL(/\/\/idp\.test:\d+\/signin\/idp\.html\?response_type=code&client_id=x&state=y$/);
  await waitForHeld(ctx, 'idp.test');
  // Past the 5 s grace, the provider's tracker-named cookie is still there: the hold keeps it.
  await untilAfter(page, '__setAt', 7 * SEC);
  assert.equal(await hasCookie(page, '_gcl_au'), true, 'idp.test keeps _gcl_au past the grace');

  // Allow: back through /_/needs, which lets the sign-in finish only with _gcl_au, and the
  // app's return (?code=z&state=y), to the app's signed-in page. A->B->A holds a.test.
  await page.click('#allow');
  await page.waitForURL(/\/\/a\.test:\d+\/signin\/app\.html\?view=home$/);
  assert.equal(await page.textContent('#state'), 'Signed in');
  await waitForHeld(ctx, 'a.test');
  await untilAfter(page, '__trackedAt', 10 * SEC);
  assert.ok((await cookiesOn(ctx, 'idp.test'))._gcl_au, "idp.test's _gcl_au is still there 10 s after the return");
  assert.equal(await hasCookie(page, '_fbp'), true, "a.test's own tracker is kept while a.test is held");

  // 16 minutes on, both holds have ended. The next read of the holds sees it, and re-applies
  // the preferences to the app's tab: its tracker goes (PC24). So does the provider's, though
  // no tab shows idp.test: each site whose hold ends has its cookies judged again (B13).
  await shiftClock(ctx.sw, 16 * 60 * SEC);
  assert.deepEqual(await heldSites(ctx), []);
  await gone(page, '_fbp', 10 * SEC);
  await goneFrom(ctx, 'idp.test', '_gcl_au', 10 * SEC);
});

test('saml-post: a SAML sign-in that posts back with form.submit() keeps the IdP cookie and holds the service provider', { timeout: 120000 }, async (t) => {
  const ctx = await browser(t);
  const page = await newPage(t, ctx);
  await page.goto(server.url('sp.test', '/signin/saml-sp.html'));
  await page.click('#signin');
  await page.waitForURL(/\/\/idp\.test:\d+\/signin\/saml-idp\.html\?SAMLRequest=/);
  await waitForHeld(ctx, 'idp.test');
  // The IdP posts 6 s after load, past the grace, only if its _gcl_au is still there.
  await page.waitForURL(/\/\/sp\.test:\d+\/signin\/saml-sp\.html\?view=home$/, { timeout: 20 * SEC });
  const landedAt = Date.now();
  assert.equal(await page.textContent('#state'), 'Signed in');
  await waitForHeld(ctx, 'sp.test');
  await sleep(Math.max(0, landedAt + 10 * SEC - Date.now()));
  assert.ok((await cookiesOn(ctx, 'idp.test'))._gcl_au, "idp.test's _gcl_au is still there 10 s after landing");

  // Opened at the IdP, the tab never was on the service provider it posts to (portal.test):
  // AUTH_FORM, reported for a form that form.submit() sends, is what holds it.
  const direct = await newPage(t, ctx);
  await direct.goto(server.url('idp.test', '/signin/saml-idp.html?SAMLRequest=fZJNT8MwDIb&RelayState=courses&acs=portal.test'));
  await direct.waitForURL(/\/\/portal\.test:\d+\/signin\/saml-sp\.html\?view=home$/, { timeout: 20 * SEC });
  await waitForHeld(ctx, 'portal.test');
});

test('password-login: the login keeps the cookies it needs; once turned back on, the trackers go and the HttpOnly session cookie stays', { timeout: 120000 }, async (t) => {
  const ctx = await browser(t);
  const page = await newPage(t, ctx);
  await page.goto(server.url('pw.test', '/signin/login.html'));
  await page.fill('#password', 'correct horse');
  await page.click('#signin');
  // The way in passes /_/needs only with _gcl_au, which the submit set.
  await page.waitForURL(/\/\/pw\.test:\d+\/signin\/login\.html\?view=home$/);
  const landedAt = Date.now();
  assert.equal(await page.textContent('#state'), 'Signed in');
  const tabId = await tabIdOf(ctx.sw, page);
  await waitForHeld(ctx, 'pw.test');

  // The cookie the signed-in page needs is still there 10 s after landing, and none of the
  // trackers the page writes every 2 s went.
  await sleep(Math.max(0, landedAt + 10 * SEC - Date.now()));
  assert.equal(await hasCookie(page, '_gcl_au'), true, '_gcl_au is still there 10 s after landing');
  assert.deepEqual(await page.evaluate(() => window.__lost), [], 'nothing the page wrote went during the hold');

  // Not signing in?, from the popup page: the hold ends, and with the tab still on the site
  // _fbp goes within 10 s (B13, PC24).
  const popup = await openPopup(t, ctx, page);
  assert.match((await statusOf(popup))[0], /^Signing in: standing down/);
  assert.deepEqual(await notSigningIn(popup, tabId), { ok: true });
  await gone(page, '_fbp', 10 * SEC);
  assert.match(page.url(), /\/\/pw\.test:\d+\//, 'the tab is still on the site');

  // Off the site, _ga is gone within 10 s.
  await page.goto(server.url('other.test', '/plain.html'));
  await goneFrom(ctx, 'pw.test', '_ga', 10 * SEC);

  const session = (await cookiesOn(ctx, 'pw.test')).pw_session;
  assert.ok(session && session.httpOnly, 'the HttpOnly session cookie is kept');
  // No list of the site's cookie names in local or sync storage (PC18).
  const stored = await ctx.sw.evaluate(async () => JSON.stringify([await chrome.storage.local.get(null), await chrome.storage.sync.get(null)]));
  for (const name of ['_ga', '_fbp', '_gcl_au', 'pw_session']) assert.ok(!stored.includes(name), `${name} is not stored`);
});

test("password-login with Facebook's names: c_user, xs, datr and sb are still there 60 s after the hold is turned back on; fr goes", { timeout: 150000 }, async (t) => {
  const ctx = await browser(t);
  const page = await newPage(t, ctx);
  await page.goto(server.url('social.test', '/signin/login.html?names=facebook'));
  await page.fill('#password', 'correct horse');
  await page.click('#signin');
  await page.waitForURL(/\/\/social\.test:\d+\/signin\/login\.html\?view=home&names=facebook$/);
  const tabId = await tabIdOf(ctx.sw, page);
  await waitForHeld(ctx, 'social.test');
  assert.ok((await cookiesOn(ctx, 'social.test')).fr, 'the hold keeps fr');

  const popup = await openPopup(t, ctx, page);
  assert.deepEqual(await notSigningIn(popup, tabId), { ok: true });
  const clearedAt = Date.now();
  await goneFrom(ctx, 'social.test', 'fr', 10 * SEC);
  await sleep(Math.max(0, clearedAt + 60 * SEC - Date.now()));
  const left = await cookiesOn(ctx, 'social.test');
  for (const name of ['c_user', 'xs', 'datr', 'sb']) assert.ok(left[name], `${name} is still there 60 s after`);
  assert.equal(left.fr, undefined, 'fr is gone');
});

test("login-signals: a login form in an open shadow root holds its site when a click or Enter submits it; the page's own requestSubmit() holds nothing", { timeout: 120000 }, async (t) => {
  const ctx = await browser(t);

  const clicked = await newPage(t, ctx);
  await clicked.goto(server.url('click.test', '/signin/login.html?shadow=1&filled=1'));
  await clicked.click('#signin');
  await waitForHeld(ctx, 'click.test');

  // Enter in the password field the page focused. Nothing runs in the page first (each of
  // Playwright's evaluations counts as a user gesture), so the key press is the person's
  // only input: navigator.userActivation must be active inside its keydown (ruling 11).
  const entered = await newPage(t, ctx);
  await entered.goto(server.url('enter.test', '/signin/login.html?shadow=1&filled=1&autofocus=1'));
  await entered.bringToFront();
  await entered.keyboard.press('Enter');
  await entered.waitForURL(/\?view=home$/);
  await waitForHeld(ctx, 'enter.test');

  // The page submits the form itself, 1 s after load, with nothing in the page before it:
  // in the shadow root, where the submit event does not leave it, and in the page itself,
  // where content.js sees a trusted submit without activation.
  for (const [host, shadow] of [['script.test', '1'], ['script-page.test', '0']]) {
    const page = await newPage(t, ctx);
    await page.goto(server.url(host, `/signin/login.html?shadow=${shadow}&autosubmit=1000`));
    await page.waitForURL(/\?view=home$/, { timeout: 10 * SEC });
    await sleep(2 * SEC);
    assert.equal((await heldSites(ctx)).includes(host), false, `${host} is not held`);
  }
});

test('silent-bounce: a bounce through idp.test with no sign-in parameters lands signed in; 10 s on, the floor names stay and the tracker names go', { timeout: 60000 }, async (t) => {
  const ctx = await browser(t);
  const page = await newPage(t, ctx);
  // bounce.test -> idp.test -> bounce.test, which sets _gcl_au and sessionid, then the page.
  const third = server.url('bounce.test', `/_/cookie?set=_gcl_au=1.1.bounce&set=sessionid=s1&to=${enc('/signin/bounce.html')}`);
  const second = server.url('idp.test', `/_/redirect?status=303&to=${enc(third)}`);
  await page.goto(server.url('bounce.test', `/_/redirect?to=${enc(second)}`));
  assert.match(page.url(), /\/\/bounce\.test:\d+\/signin\/bounce\.html$/);
  assert.equal(await page.textContent('#state'), 'Signed in', 'the landing page had _gcl_au');
  await untilAfter(page, '__landedAt', 10 * SEC);
  assert.deepEqual(await cookieNames(page), ['sessionid']);
  assert.deepEqual(await heldSites(ctx), [], 'nothing is held');
});

test('hold-after-init: a sign-in 5 s after load stands the engine down; the banner it finds at 10 s is left alone', { timeout: 90000 }, async (t) => {
  const ctx = await browser(t);
  const page = await newPage(t, ctx);
  await page.goto(server.url('late.test', '/signin/late-hold.html'));
  const tabId = await tabIdOf(ctx.sw, page);
  await waitForState(ctx.sw, tabId, (tab) => tab.docs[tab.topDocumentId]?.engine?.state === 'detecting');
  await untilAfter(page, '__loadedAt', 5 * SEC);
  await page.click('#signin');
  await waitForHeld(ctx, 'late.test');

  const tab = await waitForSettled(ctx.sw, tabId);
  const top = tab.docs[tab.topDocumentId];
  assert.deepEqual([top.engine.state, top.engine.cmp], ['left-alone', 'truyo']);
  const record = await ctx.sw.evaluate((id) => CJTabs.getTab(id), tabId);
  assert.equal(record.docs[record.topDocumentId].leftAlone, 'holding');
  assert.equal(await page.locator('#truyo-consent-module').isVisible(), true, 'the banner shows');
  assert.equal(await page.locator('#declineAllCookieButton').count(), 1, 'nothing was clicked');
  assert.doesNotMatch(await page.evaluate(() => document.cookie), /consent=/, 'no consent answer');

  const popup = await openPopup(t, ctx, page);
  await popup.waitForFunction((text) => [...document.querySelectorAll('#statusNotes .status-note')].some((note) => note.textContent === text),
    'Banner left alone: Cookie Jar is holding still here', { timeout: 10 * SEC });
});

test('detector-in-chrome: the worker classifies hostile URLs of shapes P5(1), N2 and N9 in under 250 ms each', { timeout: 60000 }, async (t) => {
  const ctx = await browser(t);
  // The shapes of test/auth-detect.test.js, built in the worker; each URL is classified
  // three times, the first time cold. 250 ms, as there: a slow machine passes, a quadratic does not.
  const times = await ctx.sw.evaluate(() => {
    const returns = ['continue', 'return_to', 'returnTo', 'redirect_uri', 'redirect', 'dest', 'goto', 'next', 'fromURI', 'RelayState'];
    const selfRefs = returns.map((param) => `${param}=%23`).join('&');
    const forty = (value) => Array.from({ length: 40 }, (_, i) => `p${i}=${value}`).join('&');
    const filled = (unit, end = '') => {
      const text = unit.repeat(Math.floor((8 * 1024 - end.length) / unit.length)) + end;
      return Array.from({ length: 50 }, () => `${text}=${text}`).join('&');
    };
    const shapes = {
      'P5(1)': `https://idp.test/authorize?${selfRefs}&${forty('%E0x'.repeat(256))}`,
      N2: `https://a.test/?${filled('%41', '%E0')}#${filled('%41', '%E0')}`,
      N9: `https://a.test/?${filled('+')}#${filled('+')}`,
    };
    return Object.fromEntries(Object.entries(shapes).map(([shape, url]) => [shape, [0, 1, 2].map(() => {
      const start = performance.now();
      CookieJarAuth.classifyUrl(url);
      return performance.now() - start;
    })]));
  });
  t.diagnostic(`classifyUrl in the worker, ms: ${JSON.stringify(times, (_, v) => (typeof v === 'number' ? Math.round(v * 10) / 10 : v))}`);
  for (const [shape, runs] of Object.entries(times)) {
    assert.ok(Math.max(...runs) < 250, `${shape} took ${runs.map((ms) => ms.toFixed(1)).join(', ')} ms`);
  }
});
