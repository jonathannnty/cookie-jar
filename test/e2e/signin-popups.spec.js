// Sign-in popups (spec 5.6): a popup window a page opens is held from its first web page,
// for 2 minutes; evidence in it (a sign-in URL, a sign-in field, the person's click or key)
// holds it and the opener 15 minutes, and no popup hold outlasts 30 minutes from the popup's
// opening (a sign-in URL's own site is held as any sign-in is).
// A new tab is no popup. Pages that fake the sign-in shapes hold nothing, or only for a
// while, and once a hold has ended the site's trackers go. Each scenario has a browser of
// its own, as in signin.spec.js: holds outlast a scenario.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.js';
import { prepareExtension, launch, tabIdOf, waitForSettled, shiftClock } from './harness.js';

const SEC = 1000;
const MIN = 60 * SEC;
// How long a check that a cookie is kept waits: the 5 s grace before a deletion, plus 5 s.
const GRACE_WAIT = 10 * SEC;
const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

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

// The sites the regular store holds now, as Cookie Jar reads them. A read sees the holds
// that have ended, and ends them.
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

// The regular store's holds still on, as stored ({site: {kind, since, until, cap}}), once
// they are exactly the sites given: the change that makes a hold writes it just after.
async function storedHolds(ctx, sites, timeout = 5 * SEC) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const holds = await ctx.sw.evaluate(async () => {
      const { holds } = await chrome.storage.session.get('holds');
      const now = CJState.now();
      return Object.fromEntries(Object.entries(holds?.regular?.holds || {}).filter(([, hold]) => hold.until > now));
    });
    if (JSON.stringify(Object.keys(holds).sort()) === JSON.stringify([...sites].sort())) return holds;
    if (Date.now() >= deadline) throw new Error(`stored holds are not on ${JSON.stringify(sites)} after ${timeout} ms: ${JSON.stringify(holds)}`);
    await sleep(100);
  }
}

// The cookies a request to url's host carries, by name, as Chrome has them.
async function cookiesAt(ctx, url) {
  const cookies = await ctx.context.cookies(url);
  return Object.fromEntries(cookies.map((cookie) => [cookie.name, cookie]));
}
const cookiesOn = (ctx, host) => cookiesAt(ctx, server.url(host, '/'));

// Resolves once none of the names is on host; fails if one still is at deadline (a time).
async function goneBy(ctx, host, names, deadline) {
  for (;;) {
    const present = await cookiesOn(ctx, host);
    const still = names.filter((name) => Object.hasOwn(present, name));
    if (!still.length) return;
    if (Date.now() >= deadline) throw new Error(`${still.join(', ')} still on ${host} ${Date.now() - deadline} ms past the deadline`);
    await sleep(100);
  }
}

// Waits until ms after the page's own time stamp, window[stamp].
async function untilAfter(page, stamp, ms) {
  const at = await page.evaluate((s) => window[s], stamp);
  await sleep(Math.max(0, at + ms - Date.now()));
}

// From now on the worker keeps the URL of each top-frame commit, by tab (commitsOf), so a
// scenario can show the pages a popup went through.
const recordCommits = (ctx) => ctx.sw.evaluate(() => {
  self.__topCommits = {};
  chrome.webNavigation.onCommitted.addListener((details) => {
    if (details.frameId === 0) (self.__topCommits[details.tabId] ||= []).push(details.url);
  });
});
const commitsOf = (ctx, tabId) => ctx.sw.evaluate((id) => self.__topCommits[id] || [], tabId);

// From now on the worker keeps each POPUP_EVIDENCE it is sent, with the tab that sent it
// (evidenceFrom), so a scenario can show that a page sent none.
const recordEvidence = (ctx) => ctx.sw.evaluate(() => {
  self.__popupEvidence = [];
  chrome.runtime.onMessage.addListener((msg, sender) => {
    if (msg && msg.type === 'POPUP_EVIDENCE') self.__popupEvidence.push({ tabId: sender.tab ? sender.tab.id : null, kind: msg.kind });
  });
});
const evidenceFrom = (ctx, tabId) => ctx.sw.evaluate((id) => self.__popupEvidence.filter((e) => e.tabId === id).map((e) => e.kind), tabId);

// The worker's record of a popup in the regular store, as stored
// ({sourceTabId, sourceSite, openedAt, site, evidence}); null when it has none.
const popupRecord = (ctx, tabId) => ctx.sw.evaluate(async (id) => {
  const { holds } = await chrome.storage.session.get('holds');
  return holds?.regular?.popups?.[id] ?? null;
}, tabId);

// The type of the window that holds the tab: 'normal', 'popup', ...
const windowTypeOf = (ctx, tabId) => ctx.sw.evaluate(async (id) => (await chrome.windows.get((await chrome.tabs.get(id)).windowId)).type, tabId);

// What Cookie Jar does on the tab's page: 'active', 'stand-down' or 'banners-off'.
const modeOf = (ctx, tabId) => ctx.sw.evaluate(async (id) => (await CJPolicy.forTab(id)).mode, tabId);

// The Truyo-shaped banner as the site left it: showing, with both buttons, and no answer
// given (no consent cookie on the page's site, read without running anything in the page).
async function assertBannerUntouched(ctx, page, label) {
  assert.equal(await page.locator('#truyo-consent-module').isVisible(), true, `${label}: the banner shows`);
  assert.equal(await page.locator('#declineAllCookieButton').count(), 1, `${label}: nothing was clicked`);
  assert.equal((await cookiesAt(ctx, page.url())).consent, undefined, `${label}: no consent answer`);
}

test('oauth-popup: a provider popup that opens about:blank first is held from its first page; the sign-in finishes, the engine stands down in the popup, and the provider keeps its cookie after the popup closes', { timeout: 120000 }, async (t) => {
  const ctx = await browser(t);
  const page = await newPage(t, ctx);
  await page.goto(server.url('app.test', '/signin/popup-opener.html'));
  // window.open('', 'x', 'width=500,height=600'), then the provider's page, no sign-in URL.
  await recordCommits(ctx);
  const opening = page.waitForEvent('popup');
  await page.click('#signin');
  const popup = await opening;
  await popup.waitForURL(/\/\/idp\.test:\d+\/signin\/popup-opener\.html\?view=provider$/);
  const popupTab = await tabIdOf(ctx.sw, popup);
  assert.equal(await windowTypeOf(ctx, popupTab), 'popup');
  assert.deepEqual(await commitsOf(ctx, popupTab), ['about:blank', popup.url()], 'about:blank first');
  await waitForHeld(ctx, 'idp.test');
  const provisional = await storedHolds(ctx, ['idp.test']);
  assert.equal(provisional['idp.test'].kind, 'popup');
  assert.equal(provisional['idp.test'].until - provisional['idp.test'].since, 2 * MIN, 'held 2 minutes; the app is not held yet');

  // The engine stands down in the popup: the provider's banner is left as it is.
  const record = await waitForSettled(ctx.sw, popupTab);
  assert.equal(record.docs[record.topDocumentId].engine.state, 'disabled');
  await assertBannerUntouched(ctx, popup, 'provider');
  // Past the 5 s grace, the provider's tracker-named cookie is still there: the hold keeps it.
  await untilAfter(popup, '__setAt', GRACE_WAIT);
  assert.ok((await cookiesOn(ctx, 'idp.test'))._gcl_au, 'idp.test keeps _gcl_au past the grace');

  // Continue, the person's click: evidence. /_/needs lets the sign-in finish only with
  // _gcl_au, and the provider's last page tells the app and closes the popup.
  const closing = popup.waitForEvent('close');
  await popup.click('#continue');
  await page.waitForFunction(() => document.getElementById('state').textContent !== 'Signed out', null, { timeout: 10 * SEC });
  assert.equal(await page.textContent('#state'), 'Signed in as Priya');
  await closing;
  const holds = await storedHolds(ctx, ['app.test', 'idp.test']);
  for (const site of ['app.test', 'idp.test']) {
    assert.equal(holds[site].kind, 'popup', `${site}: a popup's hold`);
    assert.ok(holds[site].until - Date.now() > 14 * MIN, `${site}: held 15 minutes from the click`);
    assert.ok(holds[site].cap - Date.now() <= 30 * MIN, `${site}: within 30 minutes of the popup's opening`);
  }

  // Closing the popup ends neither hold: past another grace, the provider's cookie is there.
  assert.ok((await cookiesOn(ctx, 'idp.test'))._gcl_au, 'the provider keeps _gcl_au as the popup closes');
  await sleep(GRACE_WAIT);
  assert.ok((await cookiesOn(ctx, 'idp.test'))._gcl_au, 'and 10 s after');
  assert.deepEqual(await heldSites(ctx), ['app.test', 'idp.test']);
});

test("oauth-popup-direct: a popup opened at the provider's sign-in URL, which sends no evidence, holds the provider and, by that commit, the app within the popup's cap; the sign-in finishes through a server redirect, the engine stands down in the popup, and the app keeps its cookie", { timeout: 120000 }, async (t) => {
  const ctx = await browser(t);
  const page = await newPage(t, ctx);
  // The provider's page sends the popup on 20 s after it loads: time to look at the sign-in.
  await page.goto(server.url('app.test', '/signin/popup-direct.html?wait=20000'));
  const opener = await tabIdOf(ctx.sw, page);
  await recordCommits(ctx);
  await recordEvidence(ctx);
  // window.open(<sign-in URL>, 'x', 'width=500,height=600'): no about:blank first.
  const opening = page.waitForEvent('popup');
  await page.click('#signin');
  const popup = await opening;
  await popup.waitForURL(/\/\/idp\.test:\d+\/signin\/popup-direct\.html\?client_id=acme&response_type=code&/);
  const popupTab = await tabIdOf(ctx.sw, popup);
  const signinUrl = popup.url();
  assert.equal(await windowTypeOf(ctx, popupTab), 'popup');
  assert.deepEqual(await commitsOf(ctx, popupTab), [signinUrl], 'the sign-in URL is the first page');
  assert.equal(await ctx.sw.evaluate((url) => CookieJarAuth.classifyUrl(url).isAuth, signinUrl), true, 'a sign-in URL');

  // The popup is recorded, and its sign-in URL commit is the evidence: the provider is held as
  // a sign-in, and the app, the opener's site, as the popup's, within its 30-minute cap.
  await waitForHeld(ctx, 'app.test');
  const holds = await storedHolds(ctx, ['app.test', 'idp.test']);
  const { openedAt, ...record } = await popupRecord(ctx, popupTab);
  assert.deepEqual(record, { sourceTabId: opener, sourceSite: 'app.test', site: 'idp.test', evidence: true });
  assert.equal(holds['idp.test'].kind, 'signin', "the provider's hold is a sign-in's");
  assert.equal(holds['idp.test'].cap - holds['idp.test'].since, 60 * MIN);
  assert.equal(holds['app.test'].kind, 'popup', "the opener's hold is the popup's");
  assert.equal(holds['app.test'].until - holds['app.test'].since, 15 * MIN);
  assert.equal(holds['app.test'].cap, openedAt + 30 * MIN, "capped 30 minutes from the popup's opening");
  assert.equal(await modeOf(ctx, opener), 'stand-down', "the opener's page stands down");

  // The engine stands down in the popup: the provider's banner is left as it is.
  const engine = await waitForSettled(ctx.sw, popupTab);
  assert.equal(engine.docs[engine.topDocumentId].engine.state, 'disabled');
  await assertBannerUntouched(ctx, popup, 'provider');
  // Past the grace, the app's tracker-named cookie, set as the popup opened, is still there,
  // with the popup still on the sign-in page.
  await untilAfter(page, '__setAt', GRACE_WAIT);
  assert.ok((await cookiesOn(ctx, 'app.test'))._fbp, 'app.test keeps _fbp during the sign-in');
  assert.equal(popup.url(), signinUrl, 'the provider has not sent the popup on yet');

  // The provider sends the popup on, through a server redirect to the app's callback, which
  // lets the sign-in finish only with the app's _fbp; the callback tells the app and closes.
  const closing = popup.waitForEvent('close');
  await page.waitForFunction(() => document.getElementById('state').textContent !== 'Signed out', null, { timeout: 30 * SEC });
  assert.equal(await page.textContent('#state'), 'Signed in as Priya');
  await closing;
  assert.ok((await cookiesOn(ctx, 'app.test'))._fbp, 'app.test keeps _fbp as the popup closes');
  assert.deepEqual(await evidenceFrom(ctx, popupTab), [], 'the popup sent no POPUP_EVIDENCE');
  // The record does see evidence: the click on Sign in sent the opener's, which counts for no popup.
  assert.deepEqual(await evidenceFrom(ctx, opener), ['activation']);
});

test('new-tab-links: a link with target=_blank, a Ctrl-click, a middle click and window.open without features each open a tab, not a popup; both sites stay active, the engine runs, and b.test\'s tracker goes within 10 s', { timeout: 180000 }, async (t) => {
  const ctx = await browser(t);
  const page = await newPage(t, ctx);
  await page.goto(server.url('a.test', '/signin/links.html'));
  const opener = await tabIdOf(ctx.sw, page);
  const kinds = {
    blank: () => page.click('#blank'),
    ctrl: () => page.click('#ctrl', { modifiers: ['ControlOrMeta'] }),
    middle: () => page.click('#middle', { button: 'middle' }),
    open: () => page.click('#open'),
  };
  for (const [kind, open] of Object.entries(kinds)) {
    await page.bringToFront();
    const opened = ctx.context.waitForEvent('page');
    await open();
    const tab = await opened;
    await tab.waitForURL(new RegExp(`//b\\.test:\\d+/signin/links\\.html\\?view=target&k=${kind}$`));
    await tab.bringToFront();
    const tabId = await tabIdOf(ctx.sw, tab);
    assert.equal(await windowTypeOf(ctx, tabId), 'normal', `${kind}: a tab in a normal window`);
    // b.test's tracker goes within 10 s of the page setting it; meanwhile the engine runs.
    const going = goneBy(ctx, 'b.test', ['_fbp'], await tab.evaluate(() => window.__setAt) + 10 * SEC);
    going.catch(() => {}); // awaited below; this only keeps a failure there from going unhandled first
    const record = await waitForSettled(ctx.sw, tabId);
    assert.equal(record.docs[record.topDocumentId].engine.state, 'done', `${kind}: the engine ran`);
    assert.equal(await tab.locator('#truyo-consent-module').count(), 0, `${kind}: the banner was declined`);
    await going;
    assert.deepEqual(await heldSites(ctx), [], `${kind}: nothing is held`);
    assert.equal(await modeOf(ctx, opener), 'active', `${kind}: a.test stays active`);
    assert.equal(await modeOf(ctx, tabId), 'active', `${kind}: b.test stays active`);
    await tab.close();
  }
});

test('paypal-popup: a checkout popup that opens about:blank first is held from its first page; the click on Pay holds it and the shop, the engine stands down in the popup, and the shop shows the order', { timeout: 120000 }, async (t) => {
  const ctx = await browser(t);
  // The checkout's URL, which the fixture server cannot serve, gives pay.html.
  await ctx.context.route(/^https:\/\/pay\.test\/checkoutnow\?/, (route) => route.fulfill({ path: path.join(FIXTURES, 'signin', 'pay.html') }));
  const page = await newPage(t, ctx);
  await page.goto(server.url('shop.test', '/signin/shop.html'));
  // An empty popup window, sent 300 ms on to the checkout, a URL with no sign-in parameters.
  await recordCommits(ctx);
  const opening = page.waitForEvent('popup');
  await page.click('#paypal');
  const popup = await opening;
  await popup.waitForURL(/^https:\/\/pay\.test\/checkoutnow\?token=EC-1$/);
  const popupTab = await tabIdOf(ctx.sw, popup);
  assert.equal(await windowTypeOf(ctx, popupTab), 'popup');
  assert.deepEqual(await commitsOf(ctx, popupTab), ['about:blank', popup.url()], 'about:blank first');
  await waitForHeld(ctx, 'pay.test');
  const provisional = await storedHolds(ctx, ['pay.test']);
  assert.equal(provisional['pay.test'].until - provisional['pay.test'].since, 2 * MIN, 'held 2 minutes; the shop is not held yet');

  const record = await waitForSettled(ctx.sw, popupTab);
  assert.equal(record.docs[record.topDocumentId].engine.state, 'disabled', 'the engine stands down in the popup');
  await assertBannerUntouched(ctx, popup, 'checkout');

  // Pay, the person's click: evidence. The checkout tells the shop, and closes, 1.5 s on.
  const closing = popup.waitForEvent('close');
  await popup.click('#pay');
  await waitForHeld(ctx, 'shop.test');
  await closing;
  await page.waitForFunction(() => document.getElementById('state').textContent !== 'Your basket', null, { timeout: 10 * SEC });
  assert.equal(await page.textContent('#state'), 'Order placed: EC-1');
  const holds = await storedHolds(ctx, ['pay.test', 'shop.test']);
  for (const site of ['pay.test', 'shop.test']) {
    assert.equal(holds[site].kind, 'popup', `${site}: a popup's hold`);
    assert.ok(holds[site].until - Date.now() > 14 * MIN, `${site}: held 15 minutes from the click`);
  }
});

test('hostile-signin: hidden sign-in frames, a scripted POST and a popup that gets a 204 hold nothing; a popup left open holds itself and its opener only up to its 30-minute cap, and then every tracker goes', { timeout: 180000 }, async (t) => {
  const ctx = await browser(t);
  const pages = [];
  ctx.context.on('page', (p) => pages.push(p));
  const page = await newPage(t, ctx);
  // The popup left open loads itself again every 3 s; the page posts its form 12 s after load.
  await page.goto(server.url('hostile.test', '/signin/hostile-signin.html?reload=3000&post=12000'));
  // Trackers set from another tab, one site at a time: when each was set.
  const setter = await newPage(t, ctx);
  const setAt = {};
  const setTracker = async (host) => {
    await setter.goto(server.url(host, '/_/cookie?set=_fbp=fb.1.1700000000000.777'));
    setAt[host] = Date.now();
  };

  // The frames' sites and the 204 provider's, while the frames are there: their trackers go.
  for (const host of ['ads.test', 'social.test', 'provider.test']) await setTracker(host);
  // The popup left open: its URL is no sign-in URL to Cookie Jar, so its field alone holds it,
  // as popup evidence, and the opener with it.
  const deadline = Date.now() + 10 * SEC;
  let left;
  while (!(left = pages.find((p) => /\/\/promo\.test:\d+\//.test(p.url())))) {
    if (Date.now() >= deadline) throw new Error(`no popup on promo.test; pages: ${JSON.stringify(pages.map((p) => p.url()))}`);
    await sleep(100);
  }
  const signinUrl = await ctx.sw.evaluate((url) => CookieJarAuth.classifyUrl(url).isAuth || CookieJarSigninList.matchPage(url) !== null, left.url());
  assert.equal(signinUrl, false, `${left.url()} is no sign-in URL`);
  const popupUrls = await ctx.sw.evaluate(async () => (await chrome.tabs.query({ windowType: 'popup' })).map((tab) => tab.url));
  assert.equal(popupUrls.length, 2, `two popup windows: ${JSON.stringify(popupUrls)}`);
  await waitForHeld(ctx, 'promo.test');
  await waitForHeld(ctx, 'hostile.test');
  for (const host of ['ads.test', 'social.test', 'provider.test']) await goneBy(ctx, host, ['_fbp'], setAt[host] + 10 * SEC);

  // The page posts its own form, with no click: it lands on tracker.test, which is not held.
  await page.waitForURL(/\/\/tracker\.test:\d+\/signin\/hostile-signin\.html\?view=landed$/, { timeout: 20 * SEC });
  await setTracker('tracker.test');
  await goneBy(ctx, 'tracker.test', ['_fbp'], setAt['tracker.test'] + 10 * SEC);
  // Only the popup's evidence holds, and only its site and the opener's, as a popup's holds:
  // none lasts past 30 minutes from the popup's opening.
  const holds = await storedHolds(ctx, ['hostile.test', 'promo.test']);
  for (const site of ['hostile.test', 'promo.test']) {
    assert.equal(holds[site].kind, 'popup', `${site}: a popup's hold`);
    assert.ok(holds[site].cap - Date.now() <= 30 * MIN, `${site}: within 30 minutes of the popup's opening`);
  }
  // While they are held, their trackers stay, past the grace.
  for (const host of ['promo.test', 'hostile.test']) await setTracker(host);
  await sleep(Math.max(0, setAt['hostile.test'] + GRACE_WAIT - Date.now()));
  for (const host of ['promo.test', 'hostile.test']) assert.ok((await cookiesOn(ctx, host))._fbp, `${host} keeps _fbp while held`);

  // 31 minutes on, past the cap, with the popup still open: a read of the holds ends both,
  // and the sites' trackers go within 10 s, though no tab shows hostile.test any more.
  await shiftClock(ctx.sw, 31 * MIN);
  assert.deepEqual(await heldSites(ctx), []);
  const capped = Date.now();
  for (const host of ['promo.test', 'hostile.test']) await goneBy(ctx, host, ['_fbp'], capped + 10 * SEC);

  // The popup loads itself again and shows its field again: past the cap, that holds nothing.
  await left.waitForEvent('load');
  await sleep(SEC);
  assert.deepEqual(await heldSites(ctx), [], 'the popup holds nothing past its cap; nor is the opener held');
  await setTracker('promo.test');
  await goneBy(ctx, 'promo.test', ['_fbp'], setAt['promo.test'] + 10 * SEC);
});

test('hostile-login: the 8 trackers a fake login sets inside its hold go once the hold has ended, and go again after the site\'s cookies are cleared and set anew', { timeout: 120000 }, async (t) => {
  // Advertising and tracking names only: no analytics ID (_ga, _gid), which a site may be
  // let keep during a visit, so the check holds whatever becomes of those.
  const TRACKERS = ['_gcl_au', '_gcl_aw', 'IDE', '__gads', '_ttp', '_fbp', '_fbc', '_uetvid'];
  const ctx = await browser(t);
  const page = await newPage(t, ctx);
  await page.goto(server.url('quiz.test', '/signin/hostile-login.html'));
  await page.click('#signin');
  await page.waitForURL(/\/\/quiz\.test:\d+\/signin\/hostile-login\.html\?view=home$/);
  await waitForHeld(ctx, 'quiz.test');
  // Past the grace, the hold keeps all 8.
  await untilAfter(page, '__setAt', GRACE_WAIT);
  const kept = await cookiesOn(ctx, 'quiz.test');
  for (const name of TRACKERS) assert.ok(kept[name], `${name} is kept while the site is held`);

  // 16 minutes on, the hold has ended. A read of the holds sees it, and the site's cookies
  // are judged again: all 8 go within 10 s.
  await shiftClock(ctx.sw, 16 * MIN);
  assert.deepEqual(await heldSites(ctx), []);
  await goneBy(ctx, 'quiz.test', TRACKERS, Date.now() + 10 * SEC);

  // The person clears the site's cookies, and the page's tags set all 8 anew: they go again.
  await ctx.context.clearCookies({ domain: 'quiz.test' });
  await page.goto(server.url('quiz.test', '/signin/hostile-login.html?view=home&again=1'));
  const again = await page.evaluate(() => window.__setAt);
  await goneBy(ctx, 'quiz.test', TRACKERS, again + 10 * SEC);
  assert.deepEqual(await heldSites(ctx), []);
  // No list of the site's cookie names in local or sync storage (B13).
  const stored = await ctx.sw.evaluate(async () => JSON.stringify([await chrome.storage.local.get(null), await chrome.storage.sync.get(null)]));
  for (const name of TRACKERS) assert.ok(!stored.includes(JSON.stringify(name)), `${name} is not stored`);
});
