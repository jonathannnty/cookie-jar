// The full page's frame (spec 4.1): a list of the five sections on the left (Home,
// Statistics, Sites, Settings, Help), each section's heading and card to its right, the
// card running down to the list's bottom edge; Terms of Use and Privacy Policy as pages in
// the frame; an address for each section, so reload and Back keep it, and none added on
// load; Back to the tab the page came from, first in the Tab order; a bar across the top
// in narrow windows.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.js';
import { prepareExtension, launch, tabIdOf } from './harness.js';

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

// fullpage.html with query and hash, in a new tab.
async function openFull(t, query = '', hash = '') {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(10000);
  await page.goto(`chrome-extension://${ctx.extensionId}/fullpage/fullpage.html${query}${hash}`);
  return page;
}
const shown = (page) => page.evaluate(() => [...document.querySelectorAll('#main > section')].filter((s) => !s.hidden).map((s) => s.dataset.section));
const box = (page, selector) => page.locator(selector).evaluate((el) => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
});
const near = (a, b, d = 1) => Math.abs(a - b) <= d;
const words = (page) => page.locator('#sections > li > a').evaluateAll((els) => els.map((el) => el.textContent.trim()));

test('frame-sections: the list shows the version and names the five sections in order; a click shows the section, marks it, moves focus to its heading and sets the address; the current one does nothing', { timeout: 60000 }, async (t) => {
  const page = await openFull(t);
  assert.equal(await page.textContent('#fpVersion'), await page.evaluate(() => `v${chrome.runtime.getManifest().version}`));
  assert.deepEqual(await words(page), ['Home', 'Statistics', 'Sites', 'Settings', 'Help']);
  assert.deepEqual(await shown(page), ['home']);
  assert.equal(await page.getAttribute('#nav-home', 'aria-current'), 'page');
  assert.equal(new URL(page.url()).hash, '', 'no hash added on load');
  for (const s of ['statistics', 'sites', 'settings', 'help', 'home']) {
    await page.click(`#nav-${s}`);
    await page.waitForFunction((id) => document.activeElement?.id === id, `heading-${s}`);
    assert.deepEqual(await shown(page), [s]);
    assert.deepEqual(await page.locator('#sections a[aria-current="page"]').evaluateAll((els) => els.map((el) => el.id)), [`nav-${s}`]);
    assert.ok(new URL(page.url()).hash.startsWith(`#${s}`), page.url());
  }
  const at = page.url();
  await page.click('#nav-home');
  await sleep(300);
  assert.equal(page.url(), at, 'the current section changes nothing');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'nav-home');
});

test('frame-address: reload and Back keep the section; a plain panel=contact opens Home; no hash is added', { timeout: 60000 }, async (t) => {
  const page = await openFull(t, '', '#sites');
  assert.deepEqual(await shown(page), ['sites']);
  await page.reload();
  assert.deepEqual(await shown(page), ['sites']);
  await page.click('#nav-help');
  await page.goBack();
  await page.waitForFunction(() => !document.getElementById('section-sites').hidden);
  assert.equal(await page.getAttribute('#nav-sites', 'aria-current'), 'page');
  assert.deepEqual(await shown(await openFull(t, '?panel=contact')), ['home']);
  const opened = await openFull(t, '?from=999999');
  await sleep(500);
  assert.equal(new URL(opened.url()).hash, '');
  assert.equal(await opened.textContent('#btnBack .back-text'), 'Back to your tab');
});

test("frame-size: at 1280×650 the list is 252 px wide, 24 px from the left and 18 px from the top and bottom, and every card ends at the list's bottom edge; at 1920×1080 the content is at most 1080 px wide and every card still ends there", { timeout: 60000 }, async (t) => {
  const page = await openFull(t);
  // Each section's card, and each page's, ends at the list's bottom edge (spec 4.1).
  const cardsEndAt = async (bottom, size) => {
    for (const s of ['home', 'statistics', 'sites', 'settings', 'help', 'terms', 'privacy']) {
      await page.evaluate((h) => { location.hash = h; }, `#${s}`);
      await page.waitForFunction((id) => !document.getElementById(id).hidden, `section-${s}`);
      assert.ok(near((await box(page, `#card-${s}`)).bottom, bottom), `${size} ${s}: the card ends at the list's bottom edge`);
    }
  };
  await page.setViewportSize({ width: 1280, height: 650 });
  const side = await box(page, '#side');
  assert.ok(near(side.left, 24) && near(side.top, 18) && near(side.width, 252) && near(side.bottom, 632), JSON.stringify(side));
  await cardsEndAt(side.bottom, '1280×650');
  assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), true, 'the page itself does not scroll');
  await page.setViewportSize({ width: 1920, height: 1080 });
  const wide = await box(page, '#side');
  assert.ok(near(wide.left, 24) && near(wide.top, 18) && near(wide.bottom, 1062), JSON.stringify(wide));
  assert.ok((await box(page, '#main')).width <= 1080);
  await cardsEndAt(wide.bottom, '1920×1080');
});

test('frame-narrow: at 900×700 the list is a bar across the top with the five words in one row; at 640×360 (half a 1280 screen, or 200% zoom) the words stay in order inside the window, in one row or two; the card always ends inside the window and scrolls inside', { timeout: 60000 }, async (t) => {
  const page = await openFull(t);
  const links = () => page.locator('#sections > li > a').evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), left: r.left, right: r.right };
  }));
  await page.setViewportSize({ width: 900, height: 700 });
  const row = await links();
  assert.equal(new Set(row.map((l) => l.top)).size, 1, `one row: ${JSON.stringify(row)}`);
  assert.deepEqual(await words(page), ['Home', 'Statistics', 'Sites', 'Settings', 'Help']);
  const side = await box(page, '#side');
  assert.ok(side.height < 130 && side.width > 800, JSON.stringify(side));
  assert.ok((await box(page, '#card-home')).bottom <= 700);
  await page.setViewportSize({ width: 640, height: 360 });
  const small = await links();
  assert.ok(small.every((l) => l.left >= 0 && l.right <= 640), `inside the window: ${JSON.stringify(small)}`);
  assert.ok(small.every((l, i) => i === 0 || l.top > small[i - 1].top || l.left >= small[i - 1].right - 0.5), `in order, none over another: ${JSON.stringify(small)}`);
  assert.ok(new Set(small.map((l) => l.top)).size <= 2, `one row or two: ${JSON.stringify(small)}`);
  assert.ok((await box(page, '#card-home')).bottom <= 360);
  await page.evaluate(() => { location.hash = '#terms'; });
  await page.waitForFunction(() => !document.getElementById('section-terms').hidden);
  assert.ok((await box(page, '#card-terms')).bottom <= 360);
  assert.equal(await page.locator('#card-terms .card-scroll').evaluate((el) => el.scrollHeight > el.clientHeight && ['auto', 'scroll'].includes(getComputedStyle(el).overflowY)), true, 'the card scrolls inside');
  assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), true, 'the page itself does not scroll');
});

test('frame-keyboard: Tab reaches the list first; opened from a tab, Back to <site> comes first', { timeout: 60000 }, async (t) => {
  const page = await openFull(t);
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'nav-home');
  const site = await ctx.context.newPage();
  t.after(() => site.close());
  await site.goto(server.url('keys.test', '/plain.html'));
  const from = await openFull(t, `?from=${await tabIdOf(ctx.sw, site)}`);
  await from.waitForFunction(() => document.querySelector('#btnBack .back-text').textContent === 'Back to keys.test');
  await from.keyboard.press('Tab');
  assert.equal(await from.evaluate(() => document.activeElement.id), 'btnBack');
});

test("frame-click-address: a section's show handler sees its own address, and Back returns to the section left", { timeout: 60000 }, async (t) => {
  const page = await openFull(t);
  // A section script that keeps its state in the address (statistics.js will): each show
  // notes the address it ran at, then writes its view and period with replace.
  await page.evaluate(() => {
    window.shownAt = [];
    FullPageFrame.on('statistics', {
      show() {
        window.shownAt.push(location.hash);
        FullPageFrame.replace({ section: 'statistics', view: 'over-time', period: '7-days' });
      },
    });
  });
  await page.click('#nav-sites');
  await page.waitForFunction(() => document.activeElement?.id === 'heading-sites');
  await page.click('#nav-statistics');
  await page.waitForFunction(() => document.activeElement?.id === 'heading-statistics');
  await sleep(300);
  assert.deepEqual(await page.evaluate(() => window.shownAt), ['#statistics'], 'shown once, at its own address');
  assert.equal(await page.evaluate(() => location.hash), '#statistics/over-time/7-days');
  await page.goBack();
  await page.waitForFunction(() => !document.getElementById('section-sites').hidden);
  assert.deepEqual(await shown(page), ['sites']);
  assert.equal(await page.evaluate(() => location.hash), '#sites');
});

test("frame-title: the tab's title names the section shown, '<heading> – Cookie Jar'", { timeout: 60000 }, async (t) => {
  const page = await openFull(t);
  assert.equal(await page.title(), 'Home – Cookie Jar');
  for (const [s, heading] of [['statistics', 'Statistics'], ['sites', 'Sites'], ['settings', 'Settings'], ['help', 'Help'], ['terms', 'Terms of Use'], ['privacy', 'Privacy Policy']]) {
    await page.click(`#nav-${s}`);
    await page.waitForFunction((title) => document.title === title, `${heading} – Cookie Jar`);
  }
});

test("frame-legal: Terms of Use and Privacy Policy open in the frame from the list's foot", { timeout: 60000 }, async (t) => {
  const page = await openFull(t);
  await page.click('#nav-terms');
  assert.deepEqual(await shown(page), ['terms']);
  assert.equal(await page.textContent('#heading-terms'), 'Terms of Use');
  assert.match(await page.textContent('#card-terms'), /Effective: May 26, 2026/);
  assert.equal(await page.locator('#sections a[aria-current]').count(), 0);
  assert.equal(await page.getAttribute('#nav-terms', 'aria-current'), 'page');
  await page.click('#nav-privacy');
  assert.equal(await page.textContent('#heading-privacy'), 'Privacy Policy');
});

test("options-opens-settings: Chrome's Extension options page opens Settings at On every site", { timeout: 60000 }, async (t) => {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(`chrome-extension://${ctx.extensionId}/options/options.html`);
  await page.waitForURL(/\/fullpage\/fullpage\.html#settings$/);
  await page.waitForFunction(() => !document.getElementById('section-settings').hidden);
  assert.equal(await page.locator('#settingsParts a[aria-current="location"]').getAttribute('data-part'), 'on-every-site');
  assert.equal(await page.locator('#btnSave').count(), 0, 'no Save button');
});

// Chrome's own way in (chrome.runtime.openOptionsPage), with and without a full page open.
test('options-one-tab: Extension options shows a full page already open, in Settings, and opens no second one; it keeps the part it is at', { timeout: 60000 }, async (t) => {
  const tabs = () => ctx.sw.evaluate(async () => (await chrome.tabs.query({})).filter((x) => /\/(fullpage|options)\//.test(x.url || x.pendingUrl || '')).map(({ url, active }) => ({ url: url.replace(/^[^#?]*\//, ''), active })));
  const settled = async (what, want) => {
    let last;
    for (let i = 0; i < 50; i++) { last = await tabs(); if (JSON.stringify(last) === JSON.stringify(want)) return; await sleep(100); }
    assert.deepEqual(last, want, what);
  };
  const page = await openFull(t, '?from=999999', '#help');
  await ctx.sw.evaluate(() => chrome.runtime.openOptionsPage());
  await settled('the open page went to Settings and kept its ?from=', [{ url: 'fullpage.html?from=999999#settings', active: true }]);
  await page.waitForFunction(() => !document.getElementById('section-settings').hidden);
  await page.evaluate(() => { location.hash = '#settings/backup'; });
  const other = await ctx.context.newPage();
  t.after(() => other.close());
  await other.goto(server.url('other.test', '/plain.html'));
  await ctx.sw.evaluate(() => chrome.runtime.openOptionsPage());
  await settled('it is shown at the part it was at', [{ url: 'fullpage.html?from=999999#settings/backup', active: true }]);

  // From another window, of two full pages the one used last is shown, and only it changes.
  await openFull(t, '', '#help');
  const windowId = await ctx.sw.evaluate(async () => (await chrome.windows.create({ url: 'about:blank' })).id);
  t.after(() => ctx.sw.evaluate((id) => chrome.windows.remove(id).catch(() => {}), windowId));
  await ctx.sw.evaluate(() => chrome.runtime.openOptionsPage());
  await settled('the last used one, in the other window', [{ url: 'fullpage.html?from=999999#settings/backup', active: false }, { url: 'fullpage.html#settings', active: true }]);
});

const LONG = `${'s'.repeat(63 - '.test'.length)}.test`;
test('long-site-name: a 63-character site is cut with an ellipsis in Back, By website and Sites, and nothing reaches past its box', { timeout: 90000 }, async (t) => {
  const site = await ctx.context.newPage();
  t.after(() => site.close());
  await site.goto(server.url(LONG, '/plain.html'));
  const tabId = await tabIdOf(ctx.sw, site);
  t.after(() => ctx.sw.evaluate((s) => CJMessages.handle({ type: 'RESUME_SITE', site: s, incognito: false }, { url: chrome.runtime.getURL('popup/popup.html') }), LONG));
  await ctx.sw.evaluate((id) => CJMessages.handle({ type: 'PAUSE_SITE', tabId: id }, { url: chrome.runtime.getURL('popup/popup.html') }), tabId);
  await ctx.sw.evaluate((s) => chrome.storage.local.set({ stats: CookieJarStats.addAll(CookieJarStats.empty(Date.now()), [{ category: 'tracking', site: s }], Date.now()) }), LONG);
  const page = await openFull(t, `?from=${tabId}`);
  await page.setViewportSize({ width: 1280, height: 650 });
  await page.waitForFunction((s) => document.querySelector('#btnBack .back-text').textContent === `Back to ${s}`, LONG);
  const cut = (selector, within) => page.evaluate(([sel, box]) => {
    const el = document.querySelector(sel);
    return { cut: el.scrollWidth > el.clientWidth, inside: el.getBoundingClientRect().right <= document.querySelector(box).getBoundingClientRect().right + 0.5 };
  }, [selector, within]);
  assert.deepEqual(await cut('#btnBack .back-text', '#side'), { cut: true, inside: true });
  await page.click('#nav-statistics');
  await page.waitForFunction((s) => document.querySelector('#statsRank li:not(.sk) .nm')?.textContent === s, LONG);
  assert.deepEqual(await cut('#statsRank li:not(.sk) .nm', '#statsRank li:not(.sk)'), { cut: true, inside: true });
  await page.click('#nav-sites');
  await page.waitForFunction((s) => document.querySelector(`#sitesList > li[data-site="${s}"]`), LONG);
  assert.deepEqual(await cut(`#sitesList > li[data-site="${LONG}"] .site`, `#sitesList > li[data-site="${LONG}"] .site-name`), { cut: true, inside: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});
