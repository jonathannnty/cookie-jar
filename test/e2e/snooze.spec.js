// Snooze (story A6; E8's change after init): from the popup, Cookie Jar stands down in
// every tab of this Chrome profile for 1 hour, 3 hours or until tomorrow, and takes off
// the banner hiding it had already applied. A page opened during a snooze has its
// engine told enabled: false at start, so its banner stays; a banner that turns up later
// in a page loaded before the snooze is left alone; every cookie is held. [Resume now]
// ends it at once. The popup is opened as a page in an inactive tab of the window, so
// its active tab is the scenario's page.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.js';
import { prepareExtension, launch, tabIdOf, waitForState, waitForSettled } from './harness.js';

const WIDTH = 374;
const HEIGHT = 353;
const HOUR = 3600000;
const YEAR = 60 * 60 * 24 * 365;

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

// local.snoozeUntil as stored, or undefined.
const storedUntil = () => ctx.sw.evaluate(async () => (await chrome.storage.local.get('snoozeUntil')).snoozeUntil);
// UNSNOOZE, sent from inside the worker: no scenario leaves a snooze to the next.
const unsnooze = () => ctx.sw.evaluate(() => CJMessages.handle({ type: 'UNSNOOZE' }, { url: chrome.runtime.getURL('popup/popup.html') }));

// An end time as the popup shows it (CookieJarStatus.clock), as a RegExp source: "HH:MM"
// on this machine's clock, after the weekday when it falls on another day.
function endPattern(until) {
  const end = new Date(until);
  const two = (n) => String(n).padStart(2, '0');
  return `(?:[A-Z][a-z]{2} )?${two(end.getHours())}:${two(end.getMinutes())}`;
}

const hasEngineStyle = (page) => page.evaluate(() => Boolean(document.querySelector('style#autoconsent-css-rules')));

// The page sets a cookie, as its own scripts would.
const setCookie = (page, pair) => page.evaluate(([p, age]) => { document.cookie = `${p}; path=/; max-age=${age}`; }, [pair, YEAR]);
const hasCookie = (page, name) => page.evaluate((n) => document.cookie.split('; ').some((c) => c.startsWith(`${n}=`)), name);
// Resolves once the page can no longer read the cookie; Playwright's TimeoutError if it
// still can after timeout ms.
const gone = (page, name, timeout) => page.waitForFunction(
  (n) => !document.cookie.split('; ').some((c) => c.startsWith(`${n}=`)), name, { polling: 100, timeout },
);

// Resolves once check() resolves true; an error naming what if it has not after timeout ms.
async function waitUntil(what, check, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (!await check()) {
    if (Date.now() >= deadline) throw new Error(`Timed out after ${timeout} ms waiting until ${what}`);
    await sleep(200);
  }
}

// path on host in a new tab, once the engine is done with it: the page, its tab id and
// its settled record.
async function openPage(t, host, path) {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url(host, path));
  const tabId = await tabIdOf(ctx.sw, page);
  return { page, tabId, tab: await waitForSettled(ctx.sw, tabId) };
}

// What each popup logs as an error (a page error or console.error), from its start.
const errorsOf = new WeakMap();

// The popup, as a page in an inactive tab of the window whose active tab is page's, at
// the popup's size, once its status line shows.
async function openPopup(t, page) {
  await page.bringToFront();
  const opened = ctx.context.waitForEvent('page', { predicate: (p) => p.url().endsWith('/popup/popup.html') });
  await ctx.sw.evaluate(() => chrome.tabs.create({ url: chrome.runtime.getURL('popup/popup.html'), active: false }));
  const popup = await opened;
  const errors = [];
  errorsOf.set(popup, errors);
  popup.on('pageerror', (err) => errors.push(err.message));
  popup.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  t.after(() => popup.close());
  await popup.setViewportSize({ width: WIDTH, height: HEIGHT });
  await popup.waitForSelector('#statusRows .status-row');
  return popup;
}

const statusOf = (popup) => popup.locator('#statusRows .status-text').allTextContents();
const actionsOf = (popup) => popup.locator('#statusRows .status-action').allTextContents();
const snoozeText = (popup) => popup.locator('#btnSnooze').textContent();

// Resolves once the status line's texts match patterns (RegExp sources), top first.
async function waitForStatus(popup, patterns) {
  try {
    await popup.waitForFunction((sources) => {
      const texts = [...document.querySelectorAll('#statusRows .status-text')].map((el) => el.textContent);
      return texts.length === sources.length && texts.every((text, i) => new RegExp(`^${sources[i]}$`).test(text));
    }, patterns, { timeout: 10000 });
  } catch (err) {
    throw new Error(`The status line shows ${JSON.stringify(await statusOf(popup))}, not ${JSON.stringify(patterns)}: ${err.message}`);
  }
}

// From the popup: Snooze, then the menu's item named label. Resolves with the end stored.
async function snoozeFrom(popup, label) {
  await popup.click('#btnSnooze');
  await popup.getByRole('menuitem', { name: label }).click();
  let until;
  await waitUntil('the snooze is stored', async () => Number.isFinite(until = await storedUntil()));
  return until;
}

test('snooze: 1 hour from the popup stands Cookie Jar down in every tab, and [Resume now] ends it at once', { timeout: 120000 }, async (t) => {
  t.after(unsnooze);
  // A banner the engine hid before the snooze.
  const { page: hidden, tab: hiddenTab } = await openPage(t, 'before.test', '/cwarn.html');
  assert.equal(hiddenTab.docs[hiddenTab.topDocumentId].engine.state, 'done');
  assert.equal(await hasEngineStyle(hidden), true, 'the engine hid the banner');

  // 1. From the popup, Snooze, then "1 hour". The banner hidden before shows again.
  const popup = await openPopup(t, hidden);
  await waitForStatus(popup, ['Active here']);
  assert.equal(await snoozeText(popup), 'Snooze…');
  const chosenAt = Date.now();
  const until = await snoozeFrom(popup, '1 hour');
  assert.ok(Math.abs(until - (chosenAt + HOUR)) < 60000, `the snooze ends in an hour, not in ${until - chosenAt} ms`);
  await hidden.waitForFunction(() => !document.querySelector('style#autoconsent-css-rules'), null, { timeout: 5000 });
  assert.equal(await hidden.locator('#cwarn-box').isVisible(), true, 'the banner hidden before the snooze shows');
  await popup.waitForFunction(() => document.getElementById('btnSnooze').textContent !== 'Snooze…');
  assert.match(await snoozeText(popup), new RegExp(`^Snoozed until ${endPattern(until)}$`));

  // 2. Pages opened while snoozed: each engine is told enabled: false at start (spec 5.4;
  // a terminal state, D-29), so each banner stays, and the tab stands down for the snooze.
  const opened = [];
  for (const [host, path, banner] of [['cwarn.test', '/cwarn.html', '#cwarn-box'], ['shop.test', '/truyo.html', '#truyo-consent-module']]) {
    const { page, tabId, tab } = await openPage(t, host, path);
    assert.equal(tab.docs[tab.topDocumentId].engine.state, 'disabled', `${host}: the engine never looked`);
    const { mode, reasons } = await ctx.sw.evaluate((id) => CJPolicy.forTab(id), tabId);
    assert.deepEqual([mode, reasons[0]], ['stand-down', { reason: 'snoozed', until }], host);
    assert.equal(await page.locator(banner).isVisible(), true, `${host}: the banner shows`);
    assert.equal(await hasEngineStyle(page), false, `${host}: nothing hides it`);
    opened.push({ host, page });
  }
  const shop = opened[1].page;
  assert.equal(await shop.locator('#declineAllCookieButton').count(), 1, 'nothing was clicked');
  assert.doesNotMatch(await shop.evaluate(() => document.cookie), /consent=/, 'no consent answer');

  // 3. A tracker-named cookie each page sets survives 10 s (the grace is 5 s).
  for (const { page } of opened) await setCookie(page, '_fbp=snoozed');
  await sleep(10000);
  for (const { host, page } of opened) assert.equal(await hasCookie(page, '_fbp'), true, `${host}: _fbp is held`);

  // 4. The popup reads "Snoozed everywhere until HH:MM", with [Resume now].
  const cwarn = opened[0].page;
  const status = await openPopup(t, cwarn);
  await waitForStatus(status, [`Snoozed everywhere until ${endPattern(until)}`]);
  assert.deepEqual(await actionsOf(status), ['Resume now']);

  // 5. [Resume now]: active again at once, and deletion runs again.
  await status.locator('#statusRows .status-action', { hasText: 'Resume now' }).click();
  await waitForStatus(status, ['Active here']);
  assert.equal(await storedUntil(), undefined);
  assert.equal(await snoozeText(status), 'Snooze…');
  await setCookie(cwarn, '_fbp=resumed');
  await gone(cwarn, '_fbp', 10000);

  // A fresh load of cwarn.test is answered: Cookie Jar opts out, and the engine hides it.
  const { page: fresh, tab } = await openPage(t, 'cwarn.test', '/cwarn.html');
  const top = tab.docs[tab.topDocumentId];
  assert.deepEqual([top.engine.state, top.engine.cmp, top.engine.isCosmetic], ['done', 'cwarn', true]);
  assert.equal(top.leftAlone, null, 'not left alone');
  assert.equal(await fresh.locator('#cwarn-box').isVisible(), false, 'the banner is answered');
  for (const p of [popup, status]) assert.deepEqual(errorsOf.get(p), []);
});

test('snooze-late: a banner that turns up after a snooze, in a page loaded before it, is left alone', { timeout: 120000 }, async (t) => {
  t.after(unsnooze);
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('late.test', '/late-banner.html?delay=10000'));
  const loadedAt = Date.now(); // goto resolves on the load event; the banner comes 10 s after it
  const tabId = await tabIdOf(ctx.sw, page);
  await waitForState(ctx.sw, tabId, (tab) => tab.docs[tab.topDocumentId]?.engine?.state === 'detecting');

  // Snoozed from the popup 5 s after load, while the engine is still detecting.
  const popup = await openPopup(t, page);
  await waitForStatus(popup, ['Active here']);
  await sleep(Math.max(0, loadedAt + 5000 - Date.now()));
  const until = await snoozeFrom(popup, '1 hour');
  assert.equal(await page.locator('#truyo-consent-module').count(), 0, 'snoozed before the banner came');

  const tab = await waitForState(ctx.sw, tabId, (record) => Boolean(record.docs[record.topDocumentId]?.leftAlone));
  const top = tab.docs[tab.topDocumentId];
  assert.deepEqual([top.engine.state, top.engine.cmp, top.leftAlone], ['left-alone', 'truyo', 'snoozed']);
  assert.equal(await page.locator('#truyo-consent-module').isVisible(), true, 'the banner shows');
  assert.equal(await page.locator('#declineAllCookieButton').count(), 1, 'nothing was clicked');
  assert.doesNotMatch(await page.evaluate(() => document.cookie), /consent=/, 'no consent answer');

  const status = await openPopup(t, page);
  await waitForStatus(status, [`Snoozed everywhere until ${endPattern(until)}`]);
  assert.deepEqual(await status.locator('#statusNotes .status-note').allTextContents(), ['Banner left alone: you snoozed Cookie Jar']);
  for (const p of [popup, status]) assert.deepEqual(errorsOf.get(p), []);
});

test('snooze-menu: the keyboard opens the menu and moves through it; focus goes back to the button', { timeout: 90000 }, async (t) => {
  t.after(unsnooze);
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('menu.test', '/plain.html'));
  const popup = await openPopup(t, page);
  const press = (key) => popup.keyboard.press(key);
  const focused = () => popup.evaluate(() => (document.activeElement.id === 'btnSnooze' ? 'the button' : document.activeElement.textContent));
  // Resolves once the menu is open (or closed) and its toggle event has run: the button's
  // aria-expanded says so, and a keyboard open has entered the menu.
  const menuOpen = (open) => popup.waitForFunction((o) => document.getElementById('snoozeMenu').matches(':popover-open') === o
    && document.getElementById('btnSnooze').getAttribute('aria-expanded') === String(o), open);

  // ArrowDown on the button opens the menu and enters it. The arrows go round the ends,
  // past no hidden item: Resume now shows only while snoozed.
  await popup.focus('#btnSnooze');
  await press('ArrowDown');
  await menuOpen(true);
  assert.equal(await focused(), '1 hour');
  for (const [key, item] of [['ArrowUp', 'Until tomorrow'], ['ArrowDown', '1 hour'], ['ArrowDown', '3 hours'], ['Home', '1 hour'], ['End', 'Until tomorrow']]) {
    await press(key);
    assert.equal(await focused(), item, key);
  }
  // The menu sits above its button, inside the popup.
  const [menu, button] = await Promise.all([popup.locator('#snoozeMenu').boundingBox(), popup.locator('#btnSnooze').boundingBox()]);
  assert.ok(menu.y >= 0 && menu.y + menu.height <= button.y && menu.x >= 0 && menu.x + menu.width <= WIDTH,
    `the menu at ${JSON.stringify(menu)}, its button at ${JSON.stringify(button)}`);

  // Escape closes it, and focus is back on the button.
  await press('Escape');
  await menuOpen(false);
  assert.equal(await focused(), 'the button');

  // Enter opens it too; Enter on "3 hours" snoozes for 3 hours, and focus is back on the button.
  await press('Enter');
  await menuOpen(true);
  assert.equal(await focused(), '1 hour');
  await press('ArrowDown');
  const chosenAt = Date.now();
  await press('Enter');
  let until;
  await waitUntil('the snooze is stored', async () => Number.isFinite(until = await storedUntil()));
  assert.ok(Math.abs(until - (chosenAt + 3 * HOUR)) < 60000, `the snooze ends in 3 hours, not in ${until - chosenAt} ms`);
  await menuOpen(false);
  assert.equal(await focused(), 'the button');
  await popup.waitForFunction(() => document.getElementById('btnSnooze').textContent !== 'Snooze…');
  assert.match(await snoozeText(popup), new RegExp(`^Snoozed until ${endPattern(until)}$`));

  // While snoozed the menu ends with Resume now, which ends the snooze. A key pressed
  // straight after ArrowDown already lands in the menu.
  await press('ArrowDown');
  await press('End');
  await menuOpen(true);
  assert.equal(await focused(), 'Resume now');
  await press('Enter');
  await waitUntil('the snooze has ended', async () => (await storedUntil()) === undefined);
  await popup.waitForFunction(() => document.getElementById('btnSnooze').textContent === 'Snooze…');
  assert.equal(await focused(), 'the button');

  // Tab leaves the menu, and closes it.
  await press('ArrowDown');
  await menuOpen(true);
  await press('Tab');
  await menuOpen(false);
  assert.equal(await popup.evaluate(() => document.activeElement.id), 'btnBroken', 'focus moved on to "Something broken?", beside Snooze');

  // A click opens it with focus left on the button; a second click closes it.
  await popup.click('#btnSnooze');
  await menuOpen(true);
  assert.equal(await focused(), 'the button');
  await popup.click('#btnSnooze');
  await menuOpen(false);

  // Tab from the button closes the open menu too, and goes on to "Something broken?".
  await popup.click('#btnSnooze');
  await menuOpen(true);
  await press('Tab');
  await menuOpen(false);
  assert.equal(await popup.evaluate(() => document.activeElement.id), 'btnBroken', 'focus moved on to "Something broken?", beside Snooze');
  assert.deepEqual(errorsOf.get(popup), []);
});

test('popup-unhandled-action: a reason whose action the popup has no handler for shows no button, and nothing is logged', { timeout: 90000 }, async (t) => {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('handlers.test', '/plain.html'));
  // GET_SITE_STATUS answers with an action the popup has no handler for (every action the
  // policy offers has one since choose-again's), here on signin-hold's row, under snoozed,
  // whose action (resume-now) it has.
  const until = Date.now() + HOUR;
  await ctx.sw.evaluate((end) => {
    self.__realHandle = self.__realHandle || CJMessages.handle;
    const real = self.__realHandle;
    CJMessages.handle = async (msg, sender) => (msg && msg.type === 'GET_SITE_STATUS'
      ? {
        ...await real(msg, sender),
        mode: 'stand-down',
        reasons: [{ reason: 'snoozed', until: end }, { reason: 'signin-hold', until: end }],
        actions: [{ reason: 'snoozed', action: 'resume-now' }, { reason: 'signin-hold', action: 'no-such-action' }],
        notes: [],
      }
      : real(msg, sender));
  }, until);
  t.after(() => ctx.sw.evaluate(() => {
    if (self.__realHandle) CJMessages.handle = self.__realHandle;
    delete self.__realHandle;
  }));

  const popup = await openPopup(t, page);
  await waitForStatus(popup, [`Snoozed everywhere until ${endPattern(until)}`]);
  assert.deepEqual(await actionsOf(popup), ['Resume now']);
  // The signin-hold reason is behind More, with its unhandled action.
  assert.equal(await popup.locator('#btnMore').isVisible(), true, 'another reason applies');
  assert.deepEqual(errorsOf.get(popup), []);
});
