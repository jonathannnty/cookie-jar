// Breakage in the worker (spec 5.8; stories B10, E4, F2, F6 and G6). Three reloads of a page
// the engine acted on pause its site, and the tab shows the mark until its next document,
// its toolbar title naming the reason, while three reloads after only analytics and
// advertising deletions pause nothing; on Chrome's error page for a load of a site the person
// paused, the title still names the pause; a server's redirect loop after Cookie Jar deleted a
// cookie it needs pauses its site, in a tab in front or not, and the next attempt signs in;
// a page that sends the tab to its login whenever a polled cookie is gone is paused within
// 2 minutes; a page that drives its tab through another site from a window of its own gets
// that site alone paused, for the standard 7 days (an accepted limit); a banner that reloads
// the page after each answer turns banner handling off for its site; and an automatic pause
// that expires while a tab is open on its site, then trips again. The worker's own record of
// top-frame navigation starts, commits and errors, and of cookie changes, is kept as each
// scenario runs (trace), and shown when one fails.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.js';
import { prepareExtension, launch, tabIdOf, openPopup, statusOf, badgeOf, waitForBadge, waitForSettled, waitForState } from './harness.js';

const SEC = 1000;
const MIN = 60 * SEC;
const WEEK = 7 * 24 * 60 * MIN;
const REDIRECTS = 'net::ERR_TOO_MANY_REDIRECTS';
// Past the 5 s a deletion waits after a cookie is set, with time to spare.
const GRACE_WAIT = 7 * SEC;
// The toolbar titles (G6): Chrome's default, and those naming a stand-down's reason.
const TITLE = 'Cookie Jar';
const RELOADS_TITLE = 'Cookie Jar: This site broke while Cookie Jar was on: page reloaded repeatedly';
const REDIRECTS_TITLE = 'Cookie Jar: This site broke while Cookie Jar was on: site kept redirecting';
const PAUSED_TITLE = 'Cookie Jar: Paused on quire.test';

let server;
let ctx;

before(async () => {
  server = await startServer();
  ctx = await launch({ extensionDir: await prepareExtension() });
  // From now on the worker notes each top-frame navigation start, commit and error, and each
  // cookie change, in order (self.cjTrace).
  await ctx.sw.evaluate(() => {
    self.cjTrace = [];
    const note = (entry) => self.cjTrace.push({ t: Date.now(), ...entry });
    chrome.webNavigation.onBeforeNavigate.addListener((d) => {
      if (d.frameId === 0) note({ event: 'before', tabId: d.tabId, url: d.url });
    });
    chrome.webNavigation.onCommitted.addListener((d) => {
      if (d.frameId !== 0) return;
      note({ event: 'commit', tabId: d.tabId, url: d.url, transitionType: d.transitionType, transitionQualifiers: d.transitionQualifiers });
    });
    chrome.webNavigation.onErrorOccurred.addListener((d) => {
      if (d.frameId === 0) note({ event: 'error', tabId: d.tabId, url: d.url, error: d.error });
    });
    chrome.cookies.onChanged.addListener(({ removed, cookie, cause }) => {
      note({ event: removed ? 'cookie-removed' : 'cookie-set', name: cookie.name, domain: cookie.domain, cause });
    });
  });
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

// The trace from `since` on (Date.now()), times relative to `since`: [ms, event, details].
// With a tab or hosts, only what the tab did and what came of the hosts' URLs and cookies.
async function traceOf(since, { tabId = null, hosts = [] } = {}) {
  const trace = await ctx.sw.evaluate(() => self.cjTrace);
  const ofHosts = (text) => hosts.some((host) => String(text || '').includes(host));
  const all = tabId === null && hosts.length === 0;
  return trace.filter((e) => e.t >= since && (all || e.tabId === tabId || ofHosts(e.url) || ofHosts(e.domain)))
    .map(({ t, event, ...rest }) => [t - since, event, rest]);
}

// Polls read() every 200 ms until ok(value); then the value. Fails after timeout ms, with
// what more() gives, if anything.
async function waitFor(what, read, ok, timeout, more = async () => '') {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await read();
    if (ok(value)) return value;
    if (Date.now() >= deadline) throw new Error(`Timed out after ${timeout} ms waiting for ${what}; last: ${JSON.stringify(value)} ${await more()}`);
    await sleep(200);
  }
}

// The site's automatic pauses in local storage ({standDown?, banners?}), or null.
const autoPausesOf = (site) => ctx.sw.evaluate(async (s) => {
  const { autoPauses } = await chrome.storage.local.get('autoPauses');
  return (autoPauses && autoPauses[s]) || null;
}, site);

// Every site's automatic pauses in local storage.
const allAutoPauses = () => ctx.sw.evaluate(async () => (await chrome.storage.local.get('autoPauses')).autoPauses || {});

// The site's record in local storage, or null.
const recordOf = (site) => ctx.sw.evaluate(async (s) => {
  const { breakage } = await chrome.storage.local.get('breakage');
  return (breakage && breakage[s]) || null;
}, site);

// The cookies of that name Chrome has for the site's hosts.
const cookiesOf = (site, name) => ctx.sw.evaluate(({ s, n }) => chrome.cookies.getAll({ domain: s, name: n }), { s: site, n: name });

const policyOf = (tabId) => ctx.sw.evaluate(async (id) => {
  const { mode, reasons } = await CJPolicy.forTab(id);
  return { mode, reasons: reasons.map((r) => r.reason) };
}, tabId);

// The tab's toolbar title, as Chrome shows it.
const titleOf = (tabId) => ctx.sw.evaluate((id) => chrome.action.getTitle({ tabId: id }), tabId);

// Watches the toolbar of every tab whose URL matches pattern and not exclude (RegExp
// sources), every 150 ms, for scenario t. The returned stop() ends the watch, and resolves
// to each change seen in a tab: {ms (since the watch began), tabId, url, badge, title}. The
// watch also ends when t does, or when the worker can no longer be asked.
function watchToolbar(t, pattern, exclude = '$^') {
  const start = Date.now();
  const seen = [];
  const last = new Map();
  let stopped = false;
  const running = (async () => {
    while (!stopped) {
      let states;
      try {
        states = await ctx.sw.evaluate(async ({ p, x }) => {
          const tabs = (await chrome.tabs.query({})).filter((tab) => new RegExp(p).test(tab.url) && !new RegExp(x).test(tab.url));
          const read = async (tab) => {
            try {
              const [badge, title] = await Promise.all([chrome.action.getBadgeText({ tabId: tab.id }), chrome.action.getTitle({ tabId: tab.id })]);
              return { tabId: tab.id, url: tab.url, badge, title };
            } catch (_) {
              return null; // closed meanwhile
            }
          };
          return (await Promise.all(tabs.map(read))).filter(Boolean);
        }, { p: pattern, x: exclude });
      } catch (_) {
        break; // the worker or the browser has gone
      }
      for (const state of states) {
        const key = JSON.stringify([state.url, state.badge, state.title]);
        if (last.get(state.tabId) === key) continue;
        last.set(state.tabId, key);
        seen.push({ ms: Date.now() - start, ...state });
      }
      await sleep(150);
    }
  })();
  const stop = async () => {
    stopped = true;
    await running;
    return seen;
  };
  t.after(stop);
  return stop;
}

// F2 and G6. The engine hides cwarn.html's banner as each load comes, so Cookie Jar acted on
// the page; then the person reloads it three times within 20 s.
test('rapid-reloads: three reloads within 20 s after the engine hid a banner pause the site; the mark stays through pushState, a new document clears it, and the title names the reason', { timeout: 120000 }, async (t) => {
  const page = await newPage(t);
  const start = Date.now();
  await page.goto(server.url('rapid.test', '/cwarn.html'));
  const tabId = await tabIdOf(ctx.sw, page);
  const trace = () => traceOf(start, { tabId }).then((list) => `trace: ${JSON.stringify(list)}`);
  const first = await waitForSettled(ctx.sw, tabId);
  const { state, cmp } = first.docs[first.topDocumentId].engine;
  assert.deepEqual([state, cmp], ['done', 'cwarn'], 'the engine hid the banner');
  assert.equal(await page.locator('#cwarn-box').isVisible(), false);
  assert.equal(await titleOf(tabId), TITLE);

  const stop = watchToolbar(t, '^https?://rapid\\.test');
  for (let i = 0; i < 3; i += 1) {
    await sleep(2 * SEC);
    await page.reload();
  }
  const pauses = await waitFor('a pause of rapid.test', () => autoPausesOf('rapid.test'), (p) => Boolean(p && p.standDown), 10 * SEC, trace);
  assert.deepEqual([Object.keys(pauses), pauses.standDown.reason, pauses.standDown.until - pauses.standDown.since],
    [['standDown'], 'auto-reloads', WEEK]);
  assert.deepEqual(await policyOf(tabId), { mode: 'stand-down', reasons: ['auto-reloads'] });
  // The tab shows the mark, and its title names the reason.
  await waitForBadge(ctx.sw, tabId, (text) => text === '!');
  await waitFor('the title to name the reason', () => titleOf(tabId), (title) => title === RELOADS_TITLE, 5 * SEC, trace);
  // The page the trip came with runs without Cookie Jar: its banner is left to the person.
  await page.locator('#cwarn-box').waitFor({ state: 'visible', timeout: 10 * SEC });

  // A route change within the page (pushState) is no new document: the mark and the title stay.
  await page.evaluate(() => history.pushState(null, '', '/cwarn.html?view=settings'));
  await sleep(2 * SEC);
  const seen = (await stop()).filter((s) => s.tabId === tabId);
  t.diagnostic(`toolbar: ${JSON.stringify(seen)}`);
  const marked = seen.findIndex((s) => s.badge === '!');
  assert.ok(marked >= 0, 'the mark showed');
  assert.deepEqual(seen.slice(marked).filter((s) => s.badge !== '!'), [], 'the mark never left before the next document');
  assert.ok(seen.some((s) => s.url.endsWith('?view=settings') && s.badge === '!' && s.title === RELOADS_TITLE), 'pushState kept them');
  assert.deepEqual([await badgeOf(ctx.sw, tabId), await titleOf(tabId)], ['!', RELOADS_TITLE]);

  // The fourth load is a new document: the mark goes. The pause still holds there, and the
  // title still names it; the banner is left to the person.
  await page.reload();
  await waitForBadge(ctx.sw, tabId, (text) => text !== '!');
  await waitFor('the title of the new document', () => titleOf(tabId), (title) => title === RELOADS_TITLE, 5 * SEC, trace);
  await page.locator('#cwarn-box').waitFor({ state: 'visible', timeout: 10 * SEC });
  assert.deepEqual(await policyOf(tabId), { mode: 'stand-down', reasons: ['auto-reloads'] });

  // On another site Cookie Jar is active: the title says no more.
  await page.goto(server.url('plain.test', '/plain.html'));
  await waitFor('the title on plain.test', () => titleOf(tabId), (title) => title === TITLE, 5 * SEC, trace);
  assert.notEqual(await badgeOf(ctx.sw, tabId), '!');
});

// F2's negative case. stats.test's page sets _ga (analytics) and _gcl_au (advertising) as each
// load comes, and has no banner: Cookie Jar deletes _gcl_au, and keeps _ga, the site's own
// analytics ID, while the tab is on the site (D8). The deletion is no action on the site (F2),
// so three reloads within 20 s pause nothing.
test('rapid-reloads, after only analytics and advertising deletions: three reloads within 20 s pause nothing, and the tab shows no mark', { timeout: 120000 }, async (t) => {
  const page = await newPage(t);
  const start = Date.now();
  await page.goto(server.url('stats.test', '/breakage/analytics.html'));
  const tabId = await tabIdOf(ctx.sw, page);
  const trace = () => traceOf(start, { tabId, hosts: ['stats.test'] }).then((list) => `trace: ${JSON.stringify(list)}`);
  assert.deepEqual(await page.evaluate(() => window.__present), ['_ga', '_gcl_au'], 'the page set its cookies');
  const settled = await waitForSettled(ctx.sw, tabId);
  assert.equal(settled.docs[settled.topDocumentId].engine.state, 'nothing', 'no banner: the engine did nothing');

  // Cookie Jar deletes _gcl_au once its grace is up: the deletion happened. _ga is kept
  // during the visit.
  await waitFor('_gcl_au to go on stats.test', () => cookiesOf('stats.test', '_gcl_au'), (list) => list.length === 0, 15 * SEC, trace);
  const removed = (await traceOf(start, { hosts: ['stats.test'] }))
    .filter(([, event, e]) => event === 'cookie-removed' && e.cause === 'explicit').map(([, , e]) => e.name);
  assert.deepEqual([...new Set(removed)].sort(), ['_gcl_au'], 'Cookie Jar removed _gcl_au');
  assert.deepEqual((await cookiesOf('stats.test', '_ga')).map((c) => c.name), ['_ga'], '_ga is kept during the visit');

  // Then the person reloads it three times within 20 s; each load sets both again.
  const stop = watchToolbar(t, '^https?://stats\\.test');
  const reloadsFrom = Date.now();
  for (let i = 0; i < 3; i += 1) {
    await sleep(2 * SEC);
    await page.reload();
  }
  assert.ok(Date.now() - reloadsFrom < 20 * SEC, 'the reloads came within 20 s');
  // Time for a trip to show, and for the _gcl_au the reloads set to go too.
  await sleep(GRACE_WAIT);
  assert.equal(await autoPausesOf('stats.test'), null, `no pause; ${await trace()}`);
  assert.deepEqual(await policyOf(tabId), { mode: 'active', reasons: [] });
  const seen = (await stop()).filter((s) => s.tabId === tabId);
  t.diagnostic(`toolbar: ${JSON.stringify(seen)}`);
  assert.ok(seen.length > 0, 'the toolbar was watched');
  assert.deepEqual(seen.filter((s) => s.badge === '!' || s.title !== TITLE), [], 'no mark, and the title "Cookie Jar", throughout');
  assert.deepEqual([await badgeOf(ctx.sw, tabId) === '!', await titleOf(tabId)], [false, TITLE]);
});

// G6 on an error page. The person pauses quire.test, and the tab's title names the pause. A
// load of the site then ends in Chrome's error page, with no commit: a redirect loop on
// quire.test itself, which trips nothing (the site is paused, and nothing was deleted). Chrome
// drops the tab's title with the page it leaves, and Cookie Jar sets it again. Chrome may
// load the page again about a second after the error (its retry), which ends in an error page
// too and drops the title again: 2 s after the first error the title still names the pause.
test("error-page-title: on the error page of a load of a paused site, the title still names the pause, after Chrome's retry too", { timeout: 60000 }, async (t) => {
  const opened = Date.now();
  const page = await newPage(t);
  await page.goto(server.url('quire.test', '/plain.html'));
  const tabId = await tabIdOf(ctx.sw, page);
  await waitForState(ctx.sw, tabId, (tab) => tab.topSite === 'quire.test', { timeout: 10 * SEC });
  const paused = await ctx.sw.evaluate((id) => CJMessages.handle({ type: 'PAUSE_SITE', tabId: id }, { url: chrome.runtime.getURL('popup/popup.html') }), tabId);
  t.after(() => ctx.sw.evaluate((id) => CJMessages.handle({ type: 'RESUME_SITE', tabId: id, site: 'quire.test', incognito: false }, { url: chrome.runtime.getURL('popup/popup.html') }), tabId));
  assert.deepEqual(paused, { site: 'quire.test', synced: true });
  // Should this wait fail, it says whether the tab was in front, what the policy decided and
  // what the tab did.
  const state = async () => {
    const [tab, policy, list] = await Promise.all([
      ctx.sw.evaluate((id) => chrome.tabs.get(id).then(({ active, windowId, url }) => ({ active, windowId, url })), tabId),
      policyOf(tabId),
      traceOf(opened, { tabId }),
    ]);
    return `tab: ${JSON.stringify(tab)}; policy: ${JSON.stringify(policy)}; trace: ${JSON.stringify(list)}`;
  };
  await waitFor('the title to name the pause', () => titleOf(tabId), (title) => title === PAUSED_TITLE, 5 * SEC, state);

  const since = Date.now();
  const trace = () => traceOf(since, { tabId }).then((list) => `trace: ${JSON.stringify(list)}`);
  const errorsOf = (list) => list.filter(([, event]) => event === 'error');
  await page.goto(server.url('quire.test', '/_/loop?other=quire.test&cookie=none')).catch(() => {});
  // At least one top-frame error, the first the redirect loop's: Chrome's retry may have
  // added another by the time the trace is read.
  const events = await waitFor('the error page', () => traceOf(since, { tabId }), (list) => errorsOf(list).length > 0, 10 * SEC, trace);
  const [[firstAt, , first]] = errorsOf(events);
  assert.equal(first.error, REDIRECTS, `the first error is the redirect loop's; ${await trace()}`);
  await waitFor('the title on the error page to name the pause', () => titleOf(tabId), (title) => title === PAUSED_TITLE, 5 * SEC, trace);

  // Past Chrome's retry (about 1.1 s after the error): the title names the pause still, set
  // again after any later error page, and the tab committed nothing.
  await sleep(Math.max(0, since + firstAt + 2 * SEC - Date.now()));
  await waitFor("the title after Chrome's retry to name the pause", () => titleOf(tabId), (title) => title === PAUSED_TITLE, 5 * SEC, trace);
  const after = await traceOf(since, { tabId });
  t.diagnostic(`top-frame errors: ${JSON.stringify(errorsOf(after).map(([at, , e]) => [at, e.error]))}`);
  assert.deepEqual(after.filter(([, event]) => event === 'commit'), [], 'an error page, with no commit');
  assert.equal(await autoPausesOf('quire.test'), null, 'nothing tripped');
  assert.deepEqual(await policyOf(tabId), { mode: 'stand-down', reasons: ['paused-by-you'] });
});

// The login-loop fixture on site, with `other` as the loop's other host: the page sets _fbp,
// Cookie Jar deletes it, and "Continue" runs the server's loop until Chrome gives up. Resolves
// with the error Chrome reported, and the trace from the page's load.
async function loopAfterDeletion(page, site, other) {
  const since = Date.now();
  await page.goto(server.url(site, `/breakage/login-loop.html?other=${other}`));
  const tabId = await tabIdOf(ctx.sw, page);
  const trace = () => traceOf(since, { tabId, hosts: [site, other] }).then((list) => `trace: ${JSON.stringify(list)}`);
  // D-11 can defer a deletion by up to 30 s; the wait is that plus 5 s (plan line 144).
  await waitFor(`_fbp to go on ${site}`, () => cookiesOf(site, '_fbp'), (list) => list.length === 0, 35 * SEC, trace);
  await page.click('#continue', { noWaitAfter: true });
  const errors = await waitFor(`the loop's error in tab ${tabId}`, () => traceOf(since, { tabId }),
    (list) => list.some(([, event]) => event === 'error'), 15 * SEC, trace);
  const [, , error] = errors.find(([, event]) => event === 'error');
  return { tabId, error, trace };
}

test('redirect-loop-302: a server that 302-loops once Cookie Jar deleted the cookie it set at sign-in pauses its site, and the next attempt signs in', { timeout: 120000 }, async (t) => {
  const page = await newPage(t);
  const { tabId, error, trace } = await loopAfterDeletion(page, 'bank.test', 'portal.test');
  t.diagnostic(`Chrome reported the loop's error at ${error.url} (${error.error})`);
  assert.equal(error.error, REDIRECTS);
  const pauses = await waitFor('a pause of bank.test', () => autoPausesOf('bank.test'), (p) => Boolean(p && p.standDown), 10 * SEC, trace);
  const { reason, since, until } = pauses.standDown;
  assert.deepEqual([Object.keys(pauses), reason, until - since], [['standDown'], 'auto-redirect-loop', WEEK]);
  assert.equal(await autoPausesOf('portal.test'), null, 'only the site whose cookie was deleted is paused');
  assert.deepEqual(await policyOf(tabId), { mode: 'stand-down', reasons: ['auto-redirect-loop'] });

  // The next attempt: the cookie set at sign-in stays, and the loop lets the person in.
  await page.goto(server.url('bank.test', '/breakage/login-loop.html?other=portal.test'));
  await sleep(GRACE_WAIT);
  assert.equal((await cookiesOf('bank.test', '_fbp')).length, 1, 'the paused site keeps its cookie');
  await page.click('#continue');
  await page.waitForSelector('#signed-in', { timeout: 15 * SEC });
});

// Chrome reports the loop's error at the redirect it refused (here clerk.test's URL), and it
// retries a failed navigation by itself only in a tab in front. R2(a) also judges the URL the
// navigation started at, so the site is paused at the first error (task-14-rulings-1, Q1).
test('redirect-loop-302, in a tab that is not in front: the site is paused at the first error, with no retry and the tab left where it is', { timeout: 120000 }, async (t) => {
  const page = await newPage(t);
  await page.goto(server.url('teller.test', '/breakage/login-loop.html?other=clerk.test'));
  const tabId = await tabIdOf(ctx.sw, page);
  await waitFor('_fbp to go on teller.test', () => cookiesOf('teller.test', '_fbp'), (list) => list.length === 0, 15 * SEC);
  // Another tab comes to the front, and the loop starts out of sight.
  const front = await newPage(t);
  await front.goto(server.url('front.test', '/plain.html'));
  await front.bringToFront();
  const since = Date.now();
  await ctx.sw.evaluate(({ id, url }) => chrome.tabs.update(id, { url }), { id: tabId, url: server.url('teller.test', '/_/loop?other=clerk.test&cookie=_fbp') });
  const trace = () => traceOf(since, { tabId }).then((list) => `trace: ${JSON.stringify(list)}`);
  const pauses = await waitFor('a pause of teller.test', () => autoPausesOf('teller.test'), (p) => Boolean(p && p.standDown), 5 * SEC, trace);
  assert.deepEqual([Object.keys(pauses), pauses.standDown.reason, pauses.standDown.until - pauses.standDown.since],
    [['standDown'], 'auto-redirect-loop', WEEK]);
  // One navigation and one error came before the pause: no retry. The error names clerk.test.
  const events = (await traceOf(since, { tabId })).filter(([ms]) => since + ms <= pauses.standDown.since + SEC);
  assert.deepEqual(events.filter(([, event]) => event === 'before').map(([, , e]) => new URL(e.url).hostname), ['teller.test'], await trace());
  assert.deepEqual(events.filter(([, event]) => event === 'error').map(([, , e]) => [new URL(e.url).hostname, e.error]), [['clerk.test', REDIRECTS]]);
  assert.equal(await autoPausesOf('clerk.test'), null, 'clerk.test had no deletion');
  assert.equal(await ctx.sw.evaluate(async (id) => (await chrome.tabs.get(id)).active, tabId), false, 'the tab stayed behind');
});

test('slow-loop: a page that sends the tab to its login on another site whenever a polled tracker is gone is paused within 2 minutes', { timeout: 180000 }, async (t) => {
  const page = await newPage(t);
  const start = Date.now();
  await page.goto(server.url('desk.test', '/breakage/slow-loop.html?gate=gate.test'));
  const tabId = await tabIdOf(ctx.sw, page);
  const trace = () => traceOf(start, { tabId, hosts: ['desk.test', 'gate.test'] }).then((list) => `trace: ${JSON.stringify(list)}`);
  const pauses = await waitFor('a pause of desk.test', () => autoPausesOf('desk.test'), (p) => Boolean(p && p.standDown), 2 * MIN, trace);
  t.diagnostic(`desk.test was paused ${Date.now() - start} ms after the first load`);
  assert.deepEqual([Object.keys(pauses), pauses.standDown.reason, pauses.standDown.until - pauses.standDown.since],
    [['standDown'], 'auto-redirect-loop', WEEK]);
  assert.equal(await autoPausesOf('gate.test'), null, 'the login site is not paused');

  // The loop has stopped: the app keeps its cookie, and the tab stays on it.
  await waitFor('the tab back on desk.test', () => page.url(), (url) => url.includes('desk.test'), 10 * SEC);
  await page.waitForLoadState('load');
  const url = page.url();
  await sleep(GRACE_WAIT);
  assert.equal(page.url(), url, 'the tab stays on the app');
  assert.equal((await cookiesOf('desk.test', '_fbp')).length, 1, 'the app keeps its cookie');
});

// An accepted limit (spec 5.8, B10; task-14-rulings-1, Q2). A page that drives its tab through
// victim.test from a window of its own, paced to Cookie Jar's deletions, gives R2(b) the same
// commits and cookie events as a real loop, and no API without webRequest tells who started a
// navigation. So victim.test is paused: this pins the bounded outcome. Cookie Jar deleted
// victim.test's tracker on each visit before the trip (a real oscillation, as R2(b) needs);
// victim.test alone is paused, with R2(b)'s standard stand-down; hostile.test never is. The
// tab shows the mark on victim.test's page that tripped, its title naming the reason, and
// neither once it is back on hostile.test. A later guard against such pages changes this
// test on purpose.
test('hostile-bounce (an accepted limit): a page that drives its tab through victim.test from a popup of its own gets victim.test alone paused, for the standard 7 days', { timeout: 180000 }, async (t) => {
  const page = await newPage(t);
  const start = Date.now();
  const pausedBefore = Object.keys(await allAutoPauses());
  const stop = watchToolbar(t, '^https?://(hostile|victim)\\.test', 'view=driver');
  // The page opens its driver as it loads: the only page this scenario does not open itself.
  const opened = ctx.context.waitForEvent('page', { timeout: 15 * SEC });
  await page.goto(server.url('hostile.test', '/breakage/bounce.html'));
  const driver = await opened;
  t.after(() => driver.close());
  await driver.waitForURL(/view=driver/);
  // Three visits to victim.test, 7 s each, and three back to hostile.test.
  await driver.waitForFunction(() => document.title === 'done', null, { timeout: 2 * MIN });
  await sleep(3 * SEC);
  const tabId = (await traceOf(start)).find(([, event, e]) => event === 'commit' && /bounce\.html$/.test(e.url))[2].tabId;
  const trace = await traceOf(start, { tabId, hosts: ['victim.test'] });
  t.diagnostic(`trace: ${JSON.stringify(trace)}`);
  const commits = trace.filter(([, event, e]) => event === 'commit' && e.tabId === tabId);
  const visits = commits.filter(([, , e]) => e.url.includes('victim.test'));
  assert.equal(visits.length, 3, 'the tab went through victim.test three times');

  // victim.test alone is paused, with R2(b)'s standard stand-down: a first trip, 7 days.
  const paused = await allAutoPauses();
  assert.deepEqual(Object.keys(paused).filter((site) => !pausedBefore.includes(site)), ['victim.test'], `trace: ${JSON.stringify(trace)}`);
  assert.equal(paused['hostile.test'], undefined, 'hostile.test is never paused');
  const pause = paused['victim.test'];
  assert.deepEqual([Object.keys(pause), pause.standDown.reason, pause.standDown.until - pause.standDown.since, 'repeat' in pause.standDown],
    [['standDown'], 'auto-redirect-loop', WEEK, false]);

  // Before the trip, each visit's tracker was deleted by Cookie Jar before the tab moved on.
  const before = visits.filter(([ms]) => start + ms < pause.standDown.since - SEC);
  assert.ok(before.length >= 2, `the trip came after two visits at least: ${before.length}`);
  for (const [ms] of before) {
    const next = commits.find(([at]) => at > ms);
    const deleted = trace.some(([at, event, e]) => event === 'cookie-removed' && e.name === '_fbp' && e.cause === 'explicit'
      && at > ms && (!next || at < next[0]));
    assert.ok(deleted, `Cookie Jar deleted victim.test's tracker on the visit ${ms} ms in`);
  }

  // The tab showed the mark on victim.test's page after the trip, and only there, its title
  // naming the reason; back on hostile.test, neither.
  const toolbar = (await stop()).filter((s) => s.tabId === tabId);
  t.diagnostic(`toolbar: ${JSON.stringify(toolbar)}`);
  const onVictim = (s) => new URL(s.url).hostname === 'victim.test';
  assert.ok(toolbar.some((s) => onVictim(s) && s.badge === '!' && s.title === REDIRECTS_TITLE), 'the mark and the title on victim.test');
  assert.deepEqual(toolbar.filter((s) => s.badge === '!' && !onVictim(s)), [], 'the mark nowhere else');
  assert.equal(new URL(toolbar.at(-1).url).hostname, 'hostile.test');
  // The title can name a sign-in popup hold here (an earlier task's race: CJHolds.popupOf reads the opener's site late).
  const autoTexts = await ctx.sw.evaluate(() => [...CJBreakage.AUTO_REASONS].map((reason) => CookieJarStatus.text(reason, {})));
  assert.ok(autoTexts.some((text) => REDIRECTS_TITLE.endsWith(text)), `the automatic reasons' texts include the redirect pause: ${autoTexts}`);
  const title = await titleOf(tabId);
  assert.equal(await badgeOf(ctx.sw, tabId) === '!', false, 'no mark on hostile.test');
  assert.deepEqual(autoTexts.filter((text) => title.includes(text)), [], `the title on hostile.test names no automatic pause: ${title}`);
});

test('cmp-reload-loop: a banner that reloads the page after each answer turns banner handling off for its site after the third time', { timeout: 120000 }, async (t) => {
  const page = await newPage(t);
  const start = Date.now();
  await page.goto(server.url('reload.test', '/breakage/reload-cmp.html'));
  const tabId = await tabIdOf(ctx.sw, page);
  const trace = () => traceOf(start, { tabId }).then((list) => `trace: ${JSON.stringify(list)}`);
  const pauses = await waitFor('banners off on reload.test', () => autoPausesOf('reload.test'), (p) => Boolean(p && p.banners), MIN, trace);
  assert.deepEqual([Object.keys(pauses), pauses.banners.reason, pauses.banners.until - pauses.banners.since],
    [['banners'], 'auto-banner-loop', WEEK]);

  // The engine stops acting on the site: the banner stays for the person, and the page stops reloading.
  await waitFor('the page to stop reloading', async () => {
    const before = await page.locator('#loads').textContent();
    await sleep(3 * SEC);
    return [before, await page.locator('#loads').textContent()];
  }, ([before, after]) => before === after, 30 * SEC, trace);
  assert.equal(await page.locator('#loads').textContent(), '4', 'three answers, three reloads, and the fourth load is left alone');
  assert.equal(await page.locator('#truyo-consent-module').isVisible(), true, 'the banner is left to the person');
  assert.deepEqual(await policyOf(tabId), { mode: 'banners-off', reasons: ['auto-banner-loop'] });

  // The popup gives the reason.
  const popup = await openPopup(ctx, page);
  t.after(() => popup.close());
  assert.ok((await statusOf(popup)).includes('Banner handling off here: banner kept returning'), 'the popup gives the reason');

  // Cookie handling goes on: a tracker set now is deleted within 10 s.
  await page.evaluate(() => { document.cookie = `_fbp=fb.1.${Date.now()}.1; path=/; max-age=31536000`; });
  await waitFor('_fbp to go on reload.test', () => cookiesOf('reload.test', '_fbp'), (list) => list.length === 0, 10 * SEC);
});

test('auto-pause-expiry: the open tab keeps working across the expiry, and a second trip leaves the site paused with no expiry', { timeout: 180000 }, async (t) => {
  const page = await newPage(t);
  const { tabId, trace } = await loopAfterDeletion(page, 'ledger.test', 'gateway.test');
  const first = await waitFor('a pause of ledger.test', () => autoPausesOf('ledger.test'), (p) => Boolean(p && p.standDown), 10 * SEC, trace);
  assert.equal(first.standDown.until - first.standDown.since, WEEK);

  // Signed in, in the open tab.
  await page.goto(server.url('ledger.test', '/breakage/login-loop.html?other=gateway.test'));
  await sleep(GRACE_WAIT);
  await page.click('#continue');
  await page.waitForSelector('#signed-in', { timeout: 15 * SEC });
  // The worker learns of the commit separately from the page showing it: wait until its
  // record shows the signed-in page, so the expiry is set from that page's commit.
  await waitForState(ctx.sw, tabId, (tab) => typeof tab.topUrl === 'string' && new URL(tab.topUrl).pathname === '/_/loop', { timeout: 10 * SEC });

  // The harness moves the expiry into the past: just after the open tab's page came.
  const until = await ctx.sw.evaluate(({ site, id }) => CJState.writer.run(async () => {
    const { tabs } = await chrome.storage.session.get('tabs');
    const { autoPauses } = await chrome.storage.local.get('autoPauses');
    const end = tabs[String(id)].topCommittedAt + 1;
    autoPauses[site].standDown.until = end;
    await chrome.storage.local.set({ autoPauses });
    return end;
  }), { site: 'ledger.test', id: tabId });
  assert.ok(until <= Date.now(), 'the pause has expired');

  // The open tab keeps working: Cookie Jar still stands down there, and deletes nothing.
  assert.deepEqual(await policyOf(tabId), { mode: 'stand-down', reasons: ['auto-redirect-loop'] });
  await page.evaluate(() => { document.cookie = `_fbp=fb.1.${Date.now()}.2; path=/; max-age=31536000`; });
  await sleep(GRACE_WAIT);
  assert.equal((await cookiesOf('ledger.test', '_fbp')).length, 1, 'the open tab keeps its cookie across the expiry');
  assert.equal(await page.locator('#signed-in').isVisible(), true, 'still signed in');

  // The site's next top-level page ends the pause, which ended at its until; the loop comes
  // back, and trips again: a repeat, with no expiry.
  const second = await loopAfterDeletion(page, 'ledger.test', 'gateway.test');
  assert.equal(second.error.error, REDIRECTS);
  const again = await waitFor('a second pause of ledger.test', () => autoPausesOf('ledger.test'),
    (p) => Boolean(p && p.standDown && p.standDown.since > first.standDown.since), 10 * SEC, second.trace);
  assert.deepEqual([again.standDown.reason, again.standDown.until, again.standDown.repeat], ['auto-redirect-loop', null, true]);
  assert.equal((await recordOf('ledger.test')).standDown.lastEnd, until, 'the first pause ended at its until');
  assert.deepEqual(await policyOf(tabId), { mode: 'stand-down', reasons: ['auto-redirect-loop'] });
});
