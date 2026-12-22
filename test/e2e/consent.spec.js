// Consent that is the point, and a reject Cookie Jar gave that the person takes back
// (stories A5, D6, E5). Cookie Jar answers only banners the engine knows: a call's
// recording consent, terms, an e-sign consent, a form's required GDPR box, a privacy-settings
// panel and the site's own "Manage cookies" button stay as the site made them, paused or not.
// Where it rejected a banner, the popup says so and offers "Choose again on this site": only
// that click deletes the site's consent cookies (never its localStorage) and leaves the
// site's banners to the person, and a reload waits for the person's click. The full page's
// This site card offers the same Choose again, and asks in its own modal. The popup is
// opened as a page in an inactive tab of the window, so its active tab is the scenario's page.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.js';
import { prepareExtension, launch, tabIdOf, readTab, waitForState, waitForSettled, openPopup } from './harness.js';

const SEC = 1000;
const NO_BANNER_BACK = "No banner came back? Use the site's own cookie settings link, often in its footer.";

let server;
let ctx;

before(async () => {
  server = await startServer();
  ctx = await launch({ extensionDir: await prepareExtension() });
  // The popup's first-open view and the full page's welcome have been answered.
  await ctx.sw.evaluate(() => chrome.storage.local.set({ notices: { firstOpen: 'shown', welcome: 'shown' } }));
});

after(async () => {
  try {
    await ctx?.close();
  } finally {
    await server?.close();
  }
});

// The cookie names the page can read, sorted.
const cookieNames = (page) => page.evaluate(() => document.cookie.split('; ').filter(Boolean).map((c) => c.split('=')[0]).sort());
// The lecture video's state: 'blocked' or 'playing'.
const playerOf = (page) => page.locator('#player').getAttribute('data-state');
// How many cookie banners the page shows (0 or 1).
const bannersOn = (page) => page.locator('#cc-main .cm-wrapper:visible').count();

// Cookie Jar's answered record for site in the regular store, or null.
const answeredOf = (site) => ctx.sw.evaluate(async (s) => ((await chrome.storage.local.get('answered')).answered || {})[s] || null, site);
// The sites whose banners the person left to themselves, as synced.
const bannersOffSites = () => ctx.sw.evaluate(async () => (await chrome.storage.sync.get('bannersOffSites')).bannersOffSites || []);
// The person's banners-off on site ends (no scenario leaves one to the next).
const turnBackOn = (site) => ctx.sw.evaluate((s) => CJBannersOff.turnBackOn(s, false), site);
// PAUSE_SITE and RESUME_SITE, sent from inside the worker.
const pause = (tabId) => ctx.sw.evaluate((id) => CJMessages.handle({ type: 'PAUSE_SITE', tabId: id }, { url: chrome.runtime.getURL('popup/popup.html') }), tabId);
const resume = (site) => ctx.sw.evaluate((s) => CJMessages.handle({ type: 'RESUME_SITE', site: s, incognito: false }, { url: chrome.runtime.getURL('popup/popup.html') }), site);

// The engine's state on the tab's top document once it is done there, and the platform it
// found. After a reload, call reload or reloadFromPopup first: the record shows the new document then.
async function engineOf(tabId) {
  const tab = await waitForSettled(ctx.sw, tabId);
  const { state, cmp } = tab.docs[tab.topDocumentId].engine;
  return [state, cmp ?? null];
}

// Reloads the page (load) and resolves once the tab's record has its new top document.
async function reload(page, tabId) {
  const before = (await readTab(ctx.sw, tabId)).topDocumentId;
  await page.reload();
  await waitForState(ctx.sw, tabId, (tab) => Boolean(tab.topDocumentId) && tab.topDocumentId !== before);
}

// Answers the popup's question with Reload page; resolves once the page has loaded again
// and the tab's record has its new top document.
async function reloadFromPopup(popup, page, tabId) {
  const before = (await readTab(ctx.sw, tabId)).topDocumentId;
  const loaded = page.waitForEvent('load');
  await answer(popup, 'Reload page');
  await loaded;
  await waitForState(ctx.sw, tabId, (tab) => Boolean(tab.topDocumentId) && tab.topDocumentId !== before);
}

// The popup's status line texts and its notes, once they are exactly these.
async function waitForStatus(popup, texts, notes) {
  const read = () => popup.evaluate(() => ({
    texts: [...document.querySelectorAll('#statusRows .status-text')].map((el) => el.textContent),
    notes: [...document.querySelectorAll('#statusNotes .status-note > span')].map((el) => el.textContent),
  }));
  const expected = JSON.stringify({ texts, notes });
  const deadline = Date.now() + 10 * SEC;
  for (;;) {
    const shown = await read();
    if (JSON.stringify(shown) === expected) return;
    if (Date.now() >= deadline) throw new Error(`The popup shows ${JSON.stringify(shown)}, not ${expected}`);
    await sleep(100);
  }
}

// The answered note's text for a record written at `at`, as the popup words it.
const answeredText = (popup, at) => popup.evaluate((time) => CookieJarStatus.noteText({ kind: 'answered', at: time }), at);

// The popup's question (popup/ask.js), once it shows: its text, then its answers in order.
async function askOf(popup) {
  await popup.locator('#askSheet[open]').waitFor();
  return [await popup.locator('#askText').textContent(), ...await popup.locator('#askButtons button').allTextContents()];
}

// Answers the popup's question with the button labelled label; resolves once it has closed.
async function answer(popup, label) {
  await popup.locator('#askButtons button', { hasText: label }).click();
  await popup.locator('#askSheet[open]').waitFor({ state: 'hidden' });
}

test('undo-reject: Cookie Jar rejects the banner and the video stays blocked; after Choose again on this site and the reload, the banner is shown and not clicked, accepting plays the video, and the choice holds on the next load', { timeout: 120000 }, async (t) => {
  t.after(() => turnBackOn('lecture.test'));
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('lecture.test', '/consent/video.html'));
  const tabId = await tabIdOf(ctx.sw, page);
  assert.deepEqual(await engineOf(tabId), ['done', 'cookieconsent3']);
  assert.equal(await bannersOn(page), 0, 'the banner was answered');
  assert.equal(await playerOf(page), 'blocked', 'the reject leaves the video blocked');
  assert.deepEqual(await cookieNames(page), ['cc_cookie'], 'the platform keeps the reject in its cookie');
  const record = await answeredOf('lecture.test');
  assert.equal(record?.platform, 'cookieconsent3');

  // The popup says Cookie Jar answered the banner here, with a button to choose again.
  const popup = await openPopup(ctx, page);
  t.after(() => popup.close());
  await waitForStatus(popup, ['Active here'], [await answeredText(popup, record.at)]);
  const chooseAgain = popup.locator('#statusNotes .status-action');
  assert.deepEqual(await chooseAgain.allTextContents(), ['Choose again on this site']);
  const described = await chooseAgain.getAttribute('aria-describedby');
  assert.equal(await popup.locator(`#${described}`).textContent(), await answeredText(popup, record.at), 'the button is described by its note');

  // Choose again: the consent cookie goes and banners are left to the person on the site,
  // and the popup offers a reload. Nothing reloads before that click.
  await page.evaluate(() => { window.__loaded = 'before'; });
  await chooseAgain.click();
  assert.deepEqual(await askOf(popup), ['Banners on lecture.test are left to you now. Reload the page to answer its banner yourself.', 'Reload page', 'Done']);
  assert.deepEqual(await cookieNames(page), [], 'the consent cookie is gone');
  assert.deepEqual(await bannersOffSites(), ['lecture.test']);
  assert.equal(await answeredOf('lecture.test'), null, 'the answered record goes with it');
  await sleep(SEC);
  assert.equal(await page.evaluate(() => window.__loaded), 'before', 'nothing reloaded before the click');

  await reloadFromPopup(popup, page, tabId);
  assert.equal(await page.evaluate(() => window.__loaded), undefined, 'the page reloaded');
  assert.deepEqual(await engineOf(tabId), ['disabled', null], 'the engine was told enabled: false');
  await sleep(2 * SEC);
  assert.equal(await bannersOn(page), 1, 'the banner is shown');
  assert.deepEqual(await cookieNames(page), [], 'and not clicked');
  await waitForStatus(popup, ['Banners left to you on this site'], [NO_BANNER_BACK]);

  // The person accepts: the video plays. The choice holds on the next load.
  await page.locator('#cc-main [data-role="all"]').click();
  assert.equal(await playerOf(page), 'playing', 'accepting plays the video');
  await reload(page, tabId);
  assert.deepEqual(await engineOf(tabId), ['disabled', null]);
  await sleep(2 * SEC);
  assert.equal(await bannersOn(page), 0, 'no banner on the next load');
  assert.equal(await playerOf(page), 'playing', 'the video plays on the next load');
  assert.deepEqual(await cookieNames(page), ['cc_cookie'], 'Cookie Jar keeps the consent cookie');
});

// The full page as More opens it from the tab (?from=<tabId>&panel=site): a new active tab
// in that tab's window.
async function openSiteView(t, tabId) {
  const url = `chrome-extension://${ctx.extensionId}/fullpage/fullpage.html?from=${tabId}&panel=site`;
  const opened = ctx.context.waitForEvent('page', { predicate: (p) => p.url() === url });
  await ctx.sw.evaluate(async ({ u, id }) => {
    const { windowId } = await chrome.tabs.get(id);
    await chrome.tabs.create({ url: u, windowId, active: true });
  }, { u: url, id: tabId });
  const page = await opened;
  t.after(() => page.close());
  page.setDefaultTimeout(10000);
  await page.waitForLoadState();
  return page;
}

// The This site card's reason lines and notes, each as its text and its buttons' labels,
// once they are exactly these.
async function waitForCard(full, reasons, notes) {
  const read = () => full.evaluate(() => {
    const view = document.getElementById('siteView');
    const lines = (list) => [...(list ? list.querySelectorAll(':scope > li.site-line') : [])]
      .map((li) => [li.querySelector('.site-text').textContent, [...li.querySelectorAll('button.site-action')].map((b) => b.textContent)]);
    return { reasons: lines(view.querySelector(':scope > ul.site-lines:not(.site-settings, .site-notes)')), notes: lines(view.querySelector(':scope > ul.site-notes')) };
  });
  const expected = JSON.stringify({ reasons, notes });
  const deadline = Date.now() + 10 * SEC;
  for (;;) {
    const shown = await read();
    if (JSON.stringify(shown) === expected) return;
    if (Date.now() >= deadline) throw new Error(`The card shows ${JSON.stringify(shown)}, not ${expected}`);
    await sleep(100);
  }
}

test("fullpage-site-choose-again: on This site, Choose again leaves the banners to the person and asks, in the full page's modal, whether to reload; Escape reloads nothing, Reload page reloads the tab", { timeout: 150000 }, async (t) => {
  const cookiesGo = () => ctx.context.clearCookies({ domain: /(^|\.)lecture\.test$/ });
  t.after(() => Promise.all([turnBackOn('lecture.test'), cookiesGo()]));
  // undo-reject's start, with no choice an earlier scenario left: Cookie Jar rejects the banner.
  await Promise.all([turnBackOn('lecture.test'), cookiesGo()]);
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('lecture.test', '/consent/video.html'));
  const tabId = await tabIdOf(ctx.sw, page);
  assert.deepEqual(await engineOf(tabId), ['done', 'cookieconsent3']);
  const record = await answeredOf('lecture.test');
  assert.equal(record?.platform, 'cookieconsent3');

  // This site shows the answered note, with Choose again.
  const full = await openSiteView(t, tabId);
  const noteOf = (at) => full.evaluate((time) => CookieJarStatus.noteText({ kind: 'answered', at: time }), at);
  await waitForCard(full, [['Active here', []]], [[await noteOf(record.at), ['Choose again on this site']]]);
  assert.equal(await full.locator('#siteHeading').textContent(), 'This site: lecture.test');
  const chooseAgain = full.locator('#siteView .site-notes .site-action');

  // Choose again: the banners are left to the person on the site, and the full page's own
  // modal asks whether to reload.
  await page.evaluate(() => { window.__loaded = 'before'; });
  await chooseAgain.click();
  assert.deepEqual(await askOf(full), ['Banners on lecture.test are left to you now. Reload the page to answer its banner yourself.', 'Reload page', 'Done']);
  assert.deepEqual(await full.evaluate(() => {
    const sheet = document.getElementById('askSheet');
    return [sheet.matches(':modal'), Boolean(sheet.querySelector('.fp-settings-modal'))];
  }), [true, true], "a modal dialog, in the Settings modal's look");
  assert.deepEqual(await bannersOffSites(), ['lecture.test']);

  // Escape closes it, and nothing reloads. The note has gone, and Choose again with it;
  // focus is on the card's heading.
  await full.keyboard.press('Escape');
  await full.locator('#askSheet').waitFor({ state: 'hidden' });
  await waitForCard(full, [['Banners left to you on this site', ['Turn back on']]], [[NO_BANNER_BACK, []]]);
  await full.waitForFunction(() => document.activeElement?.id === 'siteHeading');
  await sleep(SEC);
  assert.equal(await page.evaluate(() => window.__loaded), 'before', 'Escape reloads nothing');
  assert.deepEqual(await bannersOffSites(), ['lecture.test'], 'the banners stay left to the person');

  // Again, with Reload page: turned back on, the page loads and Cookie Jar answers its banner again.
  await turnBackOn('lecture.test');
  await page.bringToFront();
  await reload(page, tabId);
  assert.deepEqual(await engineOf(tabId), ['done', 'cookieconsent3']);
  const again = await answeredOf('lecture.test');
  await full.bringToFront();
  await waitForCard(full, [['Active here', []]], [[await noteOf(again.at), ['Choose again on this site']]]);
  await page.evaluate(() => { window.__loaded = 'before'; });
  await chooseAgain.click();
  await askOf(full);
  const loaded = page.waitForEvent('load');
  await answer(full, 'Reload page');
  await loaded;
  assert.equal(await page.evaluate(() => window.__loaded), undefined, 'Reload page reloads the tab');
});

test('undo-reject-done: [Done] after Choose again closes the question and reloads nothing; the banner comes back on the next load', { timeout: 120000 }, async (t) => {
  t.after(() => turnBackOn('lecture-done.test'));
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('lecture-done.test', '/consent/video.html'));
  const tabId = await tabIdOf(ctx.sw, page);
  assert.deepEqual(await engineOf(tabId), ['done', 'cookieconsent3']);
  const record = await answeredOf('lecture-done.test');
  const popup = await openPopup(ctx, page);
  t.after(() => popup.close());
  await waitForStatus(popup, ['Active here'], [await answeredText(popup, record.at)]);

  await page.evaluate(() => { window.__loaded = 'before'; });
  await popup.locator('#statusNotes .status-action').click();
  await askOf(popup);
  await answer(popup, 'Done');
  await waitForStatus(popup, ['Banners left to you on this site'], [NO_BANNER_BACK]);
  await sleep(2 * SEC);
  assert.equal(await page.evaluate(() => window.__loaded), 'before', 'Done reloads nothing');
  assert.deepEqual(await cookieNames(page), [], 'the consent cookie is gone');
  assert.equal(await bannersOn(page), 0, 'the page is as it was until it loads again');

  await reload(page, tabId);
  assert.deepEqual(await engineOf(tabId), ['disabled', null]);
  assert.equal(await bannersOn(page), 1, 'the banner is shown on the next load');
});

test("undo-reject-localstorage: a platform that keeps its choice in localStorage: from the Something broken? sheet's Choose again, after the reload no banner returns, localStorage is unchanged, and the status line points to the site's cookie-settings link", { timeout: 120000 }, async (t) => {
  t.after(() => turnBackOn('lecture-local.test'));
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('lecture-local.test', '/consent/video.html?store=local'));
  const tabId = await tabIdOf(ctx.sw, page);
  assert.deepEqual(await engineOf(tabId), ['done', 'cookieconsent3']);
  assert.equal(await playerOf(page), 'blocked');
  const kept = await page.evaluate(() => localStorage.getItem('cc_choice'));
  assert.deepEqual(JSON.parse(kept).categories, ['necessary'], 'the platform keeps the reject in localStorage');
  assert.deepEqual(await cookieNames(page), []);
  const record = await answeredOf('lecture-local.test');
  assert.equal(record?.platform, 'cookieconsent3');

  // The "Something broken?" sheet shows the same note and button, and closes for the question.
  const popup = await openPopup(ctx, page);
  t.after(() => popup.close());
  const note = await answeredText(popup, record.at);
  await waitForStatus(popup, ['Active here'], [note]);
  await popup.click('#btnBroken');
  assert.deepEqual(await popup.locator('#brokenSheet #sheetNotes .status-note > span').allTextContents(), [note]);
  const chooseAgain = popup.locator('#brokenSheet .status-action');
  assert.deepEqual(await chooseAgain.allTextContents(), ['Choose again on this site']);
  await chooseAgain.click();
  assert.deepEqual(await askOf(popup), ['Banners on lecture-local.test are left to you now. Reload the page to answer its banner yourself.', 'Reload page', 'Done']);
  assert.equal(await popup.locator('#brokenSheet').isVisible(), false, 'the sheet closed');
  assert.deepEqual(await bannersOffSites(), ['lecture-local.test']);

  await reloadFromPopup(popup, page, tabId);
  assert.deepEqual(await engineOf(tabId), ['disabled', null]);
  await sleep(2 * SEC);
  assert.equal(await bannersOn(page), 0, 'no banner returns');
  assert.equal(await page.evaluate(() => localStorage.getItem('cc_choice')), kept, 'localStorage is unchanged');
  assert.equal(await playerOf(page), 'blocked');
  await waitForStatus(popup, ['Banners left to you on this site'], [NO_BANNER_BACK]);

  // The site's own cookie-settings link shows its banner, and Cookie Jar leaves it to the person.
  await page.click('#cookie-settings');
  await sleep(2 * SEC);
  assert.equal(await bannersOn(page), 1, "the site's link shows its banner");
  assert.equal(await page.evaluate(() => localStorage.getItem('cc_choice')), kept, 'nothing was clicked');
  await page.locator('#cc-main [data-role="all"]').click();
  assert.equal(await playerOf(page), 'playing');
});

// Each dialog and panel is displayed; the element at the centre of each button is the
// button; the GDPR box can be ticked and the form submits; and the floating "Manage cookies"
// button was displayed and on top at every sample since the page loaded.
async function assertUntouched(page, label) {
  for (const id of ['recording', 'terms', 'esign', 'signup', 'esign-panel', 'privacy-settings', 'manage-cookies']) {
    assert.equal(await page.locator(`#${id}`).isVisible(), true, `${label}: #${id} is displayed`);
  }
  for (const id of ['join', 'accept-terms', 'agree-esign', 'submit', 'esign-continue', 'save-privacy', 'manage-cookies']) {
    const onTop = await page.locator(`#${id}`).evaluate((button) => {
      const box = button.getBoundingClientRect();
      return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2) === button;
    });
    assert.equal(onTop, true, `${label}: elementFromPoint at the centre of #${id} is the button`);
  }
  await page.locator('#gdpr').check();
  assert.equal(await page.locator('#gdpr').isChecked(), true, `${label}: the GDPR box is ticked`);
  await page.locator('#submit').click();
  assert.equal(await page.evaluate(() => window.__submitted), true, `${label}: the form submits`);
  assert.equal(await page.evaluate(() => window.__manageHidden), false, `${label}: Manage cookies stayed visible`);
}

test('legit-consent-ui: recording, terms and e-sign dialogs, a required GDPR checkbox, an e-sign panel, a privacy-settings panel and a floating Manage cookies button stay usable, with default settings and with the site paused', { timeout: 150000 }, async (t) => {
  t.after(() => resume('legit.test'));
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('legit.test', '/consent/legit.html'));
  const tabId = await tabIdOf(ctx.sw, page);
  assert.deepEqual(await engineOf(tabId), ['nothing', null], 'no platform on the page');
  await assertUntouched(page, 'default settings');

  assert.deepEqual(await pause(tabId), { site: 'legit.test', synced: true });
  await reload(page, tabId);
  assert.deepEqual(await engineOf(tabId), ['disabled', null], 'the engine was told enabled: false');
  await assertUntouched(page, 'paused');
});
