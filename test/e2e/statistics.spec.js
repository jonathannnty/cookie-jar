// The full page's Statistics (spec 4.4): one card, the same size in every view, with By
// website, Over time and Breakdown; the headline's big number and its sentence; By website
// as ten ranked rows that share the card's height, skeleton rows where there are fewer
// sites, and one "other sites" bar whose list opens beside it, by pointer or keyboard,
// without moving focus; the view and period in the address; the daily counts as a CSV.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { startServer } from './server.js';
import { prepareExtension, launch } from './harness.js';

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

// Writes local stats in CookieJarStats' format (utils/stats.js:4-23), in the worker: today's
// tracking deletions by site (sites), today's with no site (unlinked), today's by kind with no
// site (kinds), and earlier days' kinds ({daysBack: {category: n}}), dates from
// CookieJarStats.dateKey(new Date(y, m, d - back, 12)).
const seedStats = (counts = {}) => ctx.sw.evaluate((c) => {
  const now = new Date();
  const keyOf = (back) => CookieJarStats.dateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - back, 12).getTime());
  const today = keyOf(0);
  const days = {};
  const count = (key, category, n) => {
    if (!n) return;
    if (!Object.hasOwn(days, key)) days[key] = { total: 0, byCategory: {} };
    days[key].total += n;
    days[key].byCategory[category] = (Object.hasOwn(days[key].byCategory, category) ? days[key].byCategory[category] : 0) + n;
  };
  const sites = c.sites ?? {};
  for (const n of Object.values(sites)) count(today, 'tracking', n);
  count(today, 'tracking', c.unlinked ?? 0);
  for (const [category, n] of Object.entries(c.kinds ?? {})) count(today, category, n);
  for (const [back, kinds] of Object.entries(c.days ?? {})) {
    for (const [category, n] of Object.entries(kinds)) count(keyOf(Number(back)), category, n);
  }
  const hours = new Array(24).fill(0);
  hours[now.getHours()] = Object.hasOwn(days, today) ? days[today].total : 0;
  const stats = { format: CookieJarStats.FORMAT, days, today: { date: today, hours, bySite: { ...sites } } };
  return CJState.writer.run(() => chrome.storage.local.set({ stats }));
}, counts);
// #statsRank's rows as drawn.
const rowsOf = (page) => page.locator('#statsRank > li').evaluateAll((els) => els.map((li) => {
  const bar = li.querySelector('.bar').getBoundingClientRect();
  const row = li.getBoundingClientRect();
  return { name: li.querySelector('.nm').textContent, value: li.querySelector('.val')?.textContent ?? '', sk: li.classList.contains('sk'),
    other: li.classList.contains('other'), hidden: li.getAttribute('aria-hidden'), label: li.getAttribute('aria-label'),
    width: bar.width, top: row.top, bottom: row.bottom, height: row.height };
}));
const sites23 = Object.fromEntries(Array.from({ length: 23 }, (_, i) => [`site${String(i + 1).padStart(2, '0')}.example`, 23 - i]));

test('stats-by-website-few: three sites: three bars ranked, seven silent skeleton rows, today only', { timeout: 60000 }, async (t) => {
  await seedStats({ sites: { 'a.example': 30, 'b.example': 20, '<img src=x>': 10 } });
  const page = await openFull(t, '', '#statistics');
  await page.waitForFunction(() => document.querySelectorAll('#statsRank > li').length === 10);
  const rows = await rowsOf(page);
  assert.deepEqual(rows.filter((r) => !r.sk).map((r) => [r.name, r.value, r.label]),
    [['a.example', '30', 'a.example, 30 cookies'], ['b.example', '20', 'b.example, 20 cookies'], ['<img src=x>', '10', '<img src=x>, 10 cookies']]);
  const sk = rows.filter((r) => r.sk);
  assert.equal(sk.length, 7);
  assert.ok(sk.every((r) => r.hidden === 'true' && r.name === '' && r.value === '' && Math.abs(r.width - sk[0].width) < 0.5));
  assert.ok(sk[0].width <= rows[2].width + 0.5, 'no longer than the smallest real bar');
  assert.equal(await page.textContent('#statsHeadline'), '60 cookies blocked today, on 3 sites');
  assert.equal(await page.textContent('#statsWhen'), 'Today, since midnight. Site names are kept for one day.');
  assert.equal(await page.locator('#statsPeriods').isVisible(), false);
  assert.equal(await page.locator('#statsRank img').count(), 0);
});

test('stats-by-website-many: 23 sites: ten bars and "13 other sites"; pointing lists them beside it without moving focus, the list keeps it open, a click pins it, Esc or × closes it', { timeout: 60000 }, async (t) => {
  await seedStats({ sites: sites23, unlinked: 5 });
  const page = await openFull(t, '', '#statistics');
  await page.waitForFunction(() => document.querySelectorAll('#statsRank > li').length === 11);
  const rows = await rowsOf(page);
  assert.deepEqual(rows.slice(0, 10).map((r) => r.name), Object.keys(sites23).slice(0, 10));
  assert.deepEqual([rows[10].name, rows[10].value, rows[10].other], ['13 other sites', '91', true]);
  assert.equal(await page.textContent('#statsHeadline'), '281 cookies blocked today, on 23 sites');
  assert.equal(await page.textContent('#statsNote'), '5 more not linked to a site');
  const dialog = page.locator('#otherSites');
  const otherBar = page.locator('#statsRank .other .bar');
  await page.evaluate(() => { window.focusedBefore = document.activeElement; });
  await otherBar.hover();
  await page.waitForFunction(() => document.getElementById('otherSites').open);
  assert.equal(await dialog.evaluate((d) => d.matches(':modal')), false, 'it does not lock the page');
  assert.equal(await page.evaluate(() => document.activeElement === window.focusedBefore), true, 'pointing moves no focus');
  assert.deepEqual([await page.locator('#readout').isHidden(), await otherBar.evaluate((el) => el.classList.contains('hover'))], [true, true], 'the other bar shows its list and .hover, not the readout');
  assert.deepEqual([await page.textContent('#otherSitesTitle'), await page.textContent('#otherSitesSub')], ['13 other sites', '91 cookies blocked today']);
  assert.deepEqual(await page.locator('#otherSitesList li').evaluateAll((els) => els.map((li) => [li.querySelector('.site').textContent, li.querySelector('.count').textContent])),
    Object.entries(sites23).slice(10).map(([s, n]) => [s, String(n)]));
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('otherSites').open);
  assert.equal(await page.evaluate(() => document.activeElement === window.focusedBefore), true, 'Esc closes a list opened by pointing, and focus stays where it was');
  await page.hover('#statsHeadline');
  await otherBar.hover();
  await page.waitForFunction(() => document.getElementById('otherSites').open);
  await page.hover('#otherSitesList');
  await sleep(500);
  assert.equal(await dialog.evaluate((d) => d.open), true, 'the pointer in the list keeps it open');
  await page.hover('#statsHeadline');
  await page.waitForFunction(() => !document.getElementById('otherSites').open);
  await page.click('#statsRank .other .bar');
  await page.hover('#statsHeadline');
  await sleep(500);
  assert.equal(await dialog.evaluate((d) => d.open), true, 'a click keeps it open');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('otherSites').open);
  await otherBar.click();
  await page.click('#otherSitesClose');
  await page.waitForFunction(() => !document.getElementById('otherSites').open);
  await sleep(300);
  assert.deepEqual(await page.evaluate(() => [document.getElementById('otherSites').open, document.activeElement.classList.contains('other')]), [false, true], '× closes it, and focus goes back to the bar without opening it again');
});

test('stats-other-more: with 101 sites the list holds ranks 11 to 100, then "and 1 more"', { timeout: 60000 }, async (t) => {
  await seedStats({ sites: Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`s${String(i + 1).padStart(3, '0')}.example`, 200 - i])) });
  const page = await openFull(t, '', '#statistics');
  await page.click('#statsRank .other .bar');
  await page.waitForFunction(() => document.getElementById('otherSites').open);
  assert.equal(await page.textContent('#otherSitesTitle'), '91 other sites');
  assert.equal(await page.locator('#otherSitesList li:not(.more)').count(), 90);
  assert.deepEqual(await page.locator('#otherSitesList li:not(.more) .site').evaluateAll((els) => [els[0].textContent, els[89].textContent]), ['s011.example', 's100.example']);
  assert.equal(await page.textContent('#otherSitesList li.more'), 'and 1 more');
});

test('stats-other-sliver: when one site dominates the day, the other sites\' bar is a sliver but can still be pointed at and clicked', { timeout: 60000 }, async (t) => {
  await seedStats({ sites: { 'big.example': 5000, ...Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`small${String(i + 1).padStart(2, '0')}.example`, 1])) } });
  const page = await openFull(t, '', '#statistics');
  await page.waitForFunction(() => document.querySelectorAll('#statsRank > li').length === 11);
  const bar = await page.locator('#statsRank .other .bar').evaluate((el) => {
    const b = el.getBoundingClientRect();
    const row = el.closest('li').getBoundingClientRect();
    return { left: b.left, width: b.width, middle: (row.top + row.bottom) / 2 };
  });
  assert.ok(bar.width < 24, `the drawn bar is ${bar.width} px wide`);
  await page.mouse.move(bar.left + 12, bar.middle);
  await page.waitForFunction(() => document.getElementById('otherSites').open);
  await page.mouse.click(bar.left + 12, bar.middle);
  await page.hover('#statsHeadline');
  await sleep(500);
  assert.equal(await page.evaluate(() => document.getElementById('otherSites').open), true, 'a click there pins it');
});

// Where the other sites' list is, against its bar, the bar's count and the card.
const otherPlace = (page) => page.evaluate(() => {
  const r = (el) => el.getBoundingClientRect();
  const list = r(document.getElementById('otherSites'));
  const bar = r(document.querySelector('#statsRank .other .bar'));
  const val = r(document.querySelector('#statsRank .other .val'));
  const card = r(document.getElementById('card-statistics'));
  const over = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  return {
    coversCount: over(list, val), coversBar: over(list, bar), beside: list.left >= val.right, above: list.bottom <= bar.top,
    inCard: list.top >= card.top && list.bottom <= card.bottom && list.left >= card.left && list.right <= card.right,
  };
});

test("stats-other-place: the other sites' list never covers its bar's count: beside it past the count when there is room, else above the bar, inside the card", { timeout: 60000 }, async (t) => {
  // The other sites' bar is the longest: no room beside it.
  await seedStats({ sites: sites23 });
  const page = await openFull(t, '', '#statistics');
  await page.setViewportSize({ width: 1280, height: 650 });
  await page.waitForFunction(() => document.querySelectorAll('#statsRank > li').length === 11);
  await page.locator('#statsRank .other .bar').focus();
  await page.waitForFunction(() => document.getElementById('otherSites').open);
  assert.deepEqual(await otherPlace(page), { coversCount: false, coversBar: false, beside: false, above: true, inCard: true }, 'a long bar: above it');
  // A sliver: room beside it, past its count.
  await seedStats({ sites: { 'big.example': 5000, ...Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`small${String(i + 1).padStart(2, '0')}.example`, 1])) } });
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll('#statsRank > li').length === 11);
  await page.locator('#statsRank .other .bar').focus();
  await page.waitForFunction(() => document.getElementById('otherSites').open);
  const sliver = await otherPlace(page);
  assert.deepEqual([sliver.coversCount, sliver.beside, sliver.inCard], [false, true, true], `a sliver: beside it ${JSON.stringify(sliver)}`);
});

test('stats-sizes: at 1280×650 the rows share the card: about 27 px with 11 rows and 31 px with 10, 10 px apart; the card is the same size in every view and section', { timeout: 60000 }, async (t) => {
  await seedStats({ sites: sites23 });
  const page = await openFull(t, '', '#statistics');
  await page.setViewportSize({ width: 1280, height: 650 });
  await page.waitForFunction(() => document.querySelectorAll('#statsRank > li').length === 11);
  const rows = await rowsOf(page);
  assert.ok(rows.every((r) => Math.abs(r.height - 27) <= 4), JSON.stringify(rows.map((r) => r.height)));
  for (let i = 1; i < rows.length; i++) assert.ok(Math.abs(rows[i].top - rows[i - 1].bottom - 10) <= 0.5, `gap ${i}`);
  const card = () => page.locator('#card-statistics').evaluate((el) => JSON.stringify(el.getBoundingClientRect()));
  const first = await card();
  for (const view of ['over-time', 'breakdown', 'by-website']) {
    await page.click(`#statsViews [data-view="${view}"]`);
    assert.equal(await card(), first, view);
  }
  await seedStats({ sites: Object.fromEntries(Object.entries(sites23).slice(0, 10)) });
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll('#statsRank > li').length === 10);
  assert.ok((await rowsOf(page)).every((r) => Math.abs(r.height - 31) <= 4));
});

// The last element matching selector in the Statistics card, once each scroller in the card
// that holds it (the rows', the card's under its views) is scrolled to its end, the inner
// one first, as the person scrolls: its text, whether it is inside the card and inside each
// of those scrollers, whether the card ends inside the window, and whether the page itself
// has scrolled (it never may: html and body hide their overflow).
const lastReached = (page, selector) => page.evaluate((sel) => {
  const card = document.getElementById('card-statistics');
  const all = card.querySelectorAll(sel);
  const el = all[all.length - 1];
  const scrollers = [];
  for (let up = el.parentElement; up !== card; up = up.parentElement) {
    if (['auto', 'scroll'].includes(getComputedStyle(up).overflowY)) scrollers.push(up);
  }
  for (const scroller of scrollers) scroller.scrollTop = scroller.scrollHeight;
  const inside = (a, b) => a.top >= b.top - 0.5 && a.bottom <= b.bottom + 0.5;
  const r = el.getBoundingClientRect();
  const c = card.getBoundingClientRect();
  return {
    text: el.textContent,
    inCard: inside(r, c),
    inScroller: scrollers.every((scroller) => inside(r, scroller.getBoundingClientRect())),
    cardInWindow: c.top >= 0 && c.bottom <= innerHeight + 0.5,
    pageScrolled: document.documentElement.scrollTop + document.body.scrollTop > 0,
  };
}, selector);

test('stats-short-window: in a short window and at 200% zoom the rows stay inside the card and the last one can be reached', { timeout: 90000 }, async (t) => {
  await seedStats({ sites: sites23, days: { 1: { tracking: 40, analytics: 20, unknown: 9, advertising: 5, functional: 3, 'third-party': 1 } } });
  const page = await openFull(t, '', '#statistics');
  const reachedAll = { inCard: true, inScroller: true, cardInWindow: true, pageScrolled: false };
  for (const [width, height] of [[1280, 500], [640, 360]]) {
    const size = `${width}×${height}`;
    await page.setViewportSize({ width, height });
    await page.evaluate(() => { location.hash = '#statistics/by-website'; });
    await page.waitForFunction(() => document.querySelectorAll('#statsRank > li').length === 11);
    const last = await lastReached(page, '#statsRank > li');
    assert.deepEqual(last, { text: last.text, ...reachedAll }, `${size}: By website's last row`);
    assert.match(last.text, /^13 other sites/, size);
    // The other sites' list, opened from its bar there, is inside the card and the window.
    await page.locator('#statsRank .other .bar').focus();
    await page.waitForFunction(() => document.getElementById('otherSites').open);
    assert.equal(await page.evaluate(() => {
      const r = document.getElementById('otherSites').getBoundingClientRect();
      const c = document.getElementById('card-statistics').getBoundingClientRect();
      return r.top >= c.top - 0.5 && r.bottom <= c.bottom + 0.5 && r.left >= c.left - 0.5 && r.right <= c.right + 0.5 && r.bottom <= innerHeight;
    }), true, `${size}: the other sites' list is inside the card`);
    await page.keyboard.press('Escape');
    // Over time's chart, then its table's last row; Breakdown's last kind.
    await page.click('#statsViews [data-view="over-time"]');
    await page.waitForFunction(() => document.querySelectorAll('#statsLine .pt').length === 7);
    const line = await lastReached(page, '#statsLine');
    assert.deepEqual(line, { text: line.text, ...reachedAll }, `${size}: Over time's chart`);
    await page.click('#statsTableToggle');
    const row = await lastReached(page, '#statsTable tbody tr');
    assert.deepEqual(row, { text: row.text, ...reachedAll }, `${size}: the table's last row`);
    await page.click('#statsTableToggle');
    await page.click('#statsViews [data-view="breakdown"]');
    await page.waitForFunction(() => document.querySelectorAll('#statsKinds > li').length === 6);
    const kind = await lastReached(page, '#statsKinds > li');
    assert.deepEqual(kind, { text: kind.text, ...reachedAll }, `${size}: Breakdown's last kind`);
  }
});

test('stats-address: the view and period are in the address; Over time and Breakdown share the period; By website has none', { timeout: 60000 }, async (t) => {
  const page = await openFull(t, '', '#statistics/over-time/30-days');
  const pressed = (group) => page.locator(`${group} [aria-pressed="true"]`).evaluate((el) => el.dataset.view ?? el.dataset.period);
  assert.deepEqual([await pressed('#statsViews'), await pressed('#statsPeriods')], ['over-time', '30-days']);
  await page.click('#statsViews [data-view="breakdown"]');
  assert.deepEqual([new URL(page.url()).hash, await pressed('#statsPeriods')], ['#statistics/breakdown/30-days', '30-days']);
  await page.click('#statsViews [data-view="by-website"]');
  assert.equal(new URL(page.url()).hash, '#statistics/by-website');
  assert.equal(await page.locator('#statsPeriods').isVisible(), false);
  await page.reload();
  assert.equal(await pressed('#statsViews'), 'by-website');
});

test('stats-one-other: with 11 sites the row, its list\'s title and its bar\'s name say "1 other site"', { timeout: 60000 }, async (t) => {
  await seedStats({ sites: Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`one${String(i + 1).padStart(2, '0')}.example`, 20 - i])) });
  const page = await openFull(t, '', '#statistics');
  await page.waitForFunction(() => document.querySelectorAll('#statsRank > li').length === 11);
  assert.deepEqual(await page.evaluate(() => [document.querySelector('#statsRank .other .nm').textContent, document.querySelector('#statsRank .other .bar').getAttribute('aria-label'),
    document.getElementById('otherSitesTitle').textContent]), ['1 other site', '1 other site, 10 cookies', '1 other site']);
});

test('stats-address-return: back at Statistics from the list or from Home, the address names the view and period shown, so reload shows them; "See Over time" switches in place, with no new history entry', { timeout: 60000 }, async (t) => {
  await seedStats({ sites: { 'a.example': 3 }, days: { 1: { tracking: 5 } } });
  const page = await openFull(t, '', '#statistics/over-time/30-days');
  const pressed = (group) => page.locator(`${group} [aria-pressed="true"]`).evaluate((el) => el.dataset.view ?? el.dataset.period);
  await page.click('#nav-home');
  await page.click('#nav-statistics');
  await page.waitForFunction(() => document.activeElement?.id === 'heading-statistics');
  assert.deepEqual([new URL(page.url()).hash, await pressed('#statsViews'), await pressed('#statsPeriods')], ['#statistics/over-time/30-days', 'over-time', '30-days'], 'from the list');
  await page.click('#statsViews [data-view="breakdown"]');
  await page.click('#nav-home');
  await page.getByRole('link', { name: 'See Statistics' }).click();
  await page.waitForFunction(() => !document.getElementById('section-statistics').hidden);
  assert.equal(new URL(page.url()).hash, '#statistics/breakdown/30-days', "from Home's See Statistics");
  await page.reload();
  assert.deepEqual([await pressed('#statsViews'), await pressed('#statsPeriods')], ['breakdown', '30-days'], 'reload shows them');
  await page.goBack();
  await page.waitForFunction(() => !document.getElementById('section-home').hidden);
  await page.goForward();
  await page.waitForFunction(() => !document.getElementById('section-statistics').hidden);
  assert.deepEqual([new URL(page.url()).hash, await pressed('#statsViews')], ['#statistics/breakdown/30-days', 'breakdown'], 'Back and Forward land where the address says');

  await ctx.sw.evaluate(() => chrome.storage.local.remove('stats'));
  const empty = await openFull(t, '', '#statistics');
  await empty.getByRole('link', { name: 'See Over time' }).waitFor();
  const entries = await empty.evaluate(() => history.length);
  await empty.getByRole('link', { name: 'See Over time' }).click();
  await empty.waitForFunction(() => document.querySelector('#statsViews [aria-pressed="true"]').dataset.view === 'over-time');
  assert.deepEqual([new URL(empty.url()).hash, await empty.evaluate(() => history.length)], ['#statistics/over-time/7-days', entries], 'in place: the address replaced, no new entry');
  assert.equal(await empty.evaluate(() => document.activeElement?.dataset.view), 'over-time', 'focus on the Over time button, the link having gone');
});

test('stats-headlines: counts have no thousands separators; the CSV downloads every kept day', { timeout: 60000 }, async (t) => {
  await seedStats({ sites: { 'a.example': 11 }, days: { 1: { tracking: 1500 }, 3: { analytics: 1600 } } });
  const page = await openFull(t, '', '#statistics/over-time/7-days');
  await page.waitForFunction(() => document.getElementById('statsHeadline').textContent === '3111 cookies blocked in the last 7 days');
  await page.click('#statsViews [data-view="breakdown"]');
  await page.waitForFunction(() => document.getElementById('statsHeadline').textContent === '3111 cookies blocked in the last 7 days, by kind');
  await page.click('#statsPeriods [data-period="today"]');
  await page.waitForFunction(() => document.getElementById('statsHeadline').textContent === '11 cookies blocked today, by kind');
  const download = page.waitForEvent('download');
  await page.click('#statsExportBtn');
  assert.match((await download).suggestedFilename(), /^cookie-jar-stats-\d{4}-\d{2}-\d{2}\.csv$/);
});

test('stats-readout: pointing at a bar shows its count and name, and darkens its edge', { timeout: 60000 }, async (t) => {
  await seedStats({ sites: { 'a.example': 30 } });
  const page = await openFull(t, '', '#statistics');
  await page.hover('#statsRank li:not(.sk) .bar');
  await page.waitForFunction(() => !document.getElementById('readout').hidden);
  assert.deepEqual([await page.textContent('#readout b'), await page.textContent('#readout span')], ['30 cookies', 'a.example']);
  assert.equal(await page.locator('#statsRank li:not(.sk) .bar').evaluate((el) => el.classList.contains('hover')), true);
  await page.hover('#statsHeadline');
  await page.waitForFunction(() => document.getElementById('readout').hidden);
});

// Review Focus 1.
test('stats-refresh-on-return: coming back to the page shows what is stored now', { timeout: 60000 }, async (t) => {
  await seedStats({ sites: { 'a.example': 2 } });
  const page = await openFull(t, '', '#statistics');
  await page.waitForFunction(() => document.getElementById('statsHeadline').textContent === '2 cookies blocked today, on 1 site');
  await seedStats({ sites: { 'a.example': 2, 'b.example': 3 } });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForFunction(() => document.getElementById('statsHeadline').textContent === '5 cookies blocked today, on 2 sites');
});

// Review Focus 3.
test('stats-nothing-yet: with nothing counted every view says so, and the CSV says there is nothing to download', { timeout: 60000 }, async (t) => {
  await ctx.sw.evaluate(() => chrome.storage.local.remove('stats'));
  const page = await openFull(t, '', '#statistics');
  await page.waitForFunction(() => document.querySelectorAll('#statsRank > li.sk').length === 10);
  assert.equal(await page.textContent('#statsHeadline'), '0 cookies blocked today');
  assert.equal(await page.textContent('#statsNote'), 'No cookies blocked yet today. See Over time');
  await page.getByRole('link', { name: 'See Over time' }).click();
  assert.equal(new URL(page.url()).hash, '#statistics/over-time/7-days');
  await page.waitForFunction(() => document.getElementById('statsEmpty').textContent === 'No cookies blocked in this period.');
  await page.click('#statsViews [data-view="breakdown"]');
  assert.equal(await page.locator('#statsEmpty').isVisible(), true);
  let downloaded = false;
  page.on('download', () => { downloaded = true; });
  await page.click('#statsExportBtn');
  await page.waitForFunction(() => document.getElementById('statsExportStatus').textContent === 'Nothing counted yet.');
  await sleep(1000);
  assert.equal(downloaded, false);
});

// Review Focus 5.
test('stats-other-keyboard: Tab to "other sites" opens its list with focus left on the bar, Enter keeps it, Tab reaches its ×, Esc closes it and focus is back on the bar with the list closed', { timeout: 60000 }, async (t) => {
  await seedStats({ sites: sites23 });
  const page = await openFull(t, '', '#statistics');
  const bar = page.locator('#statsRank .other .bar');
  const onBar = () => page.evaluate(() => document.activeElement.classList.contains('other'));
  await bar.focus();
  await page.waitForFunction(() => document.getElementById('otherSites').open);
  assert.equal(await bar.getAttribute('aria-expanded'), 'true');
  assert.equal(await onBar(), true, 'opening the list leaves focus on the bar');
  await page.keyboard.press('Enter');
  assert.deepEqual([await page.evaluate(() => document.getElementById('otherSites').open), await onBar()], [true, true], 'Enter pins it and leaves focus on the bar');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'otherSitesClose');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('otherSites').open);
  assert.equal(await onBar(), true);
  await sleep(300);
  assert.equal(await page.evaluate(() => document.getElementById('otherSites').open), false, 'focus put back on the bar does not open the list again');
});

// The local date daysBack days ago, as the page writes it.
const dayLabel = (daysBack, options) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysBack).toLocaleDateString('en-GB', options); };

test('stats-over-time: 7, 30 and 90 days draw every day with round-number ticks; Today is by hour', { timeout: 60000 }, async (t) => {
  await seedStats({ sites: { 'a.example': 20 }, days: { 2: { tracking: 520 }, 5: { tracking: 100 } } });
  const page = await openFull(t, '', '#statistics/over-time/7-days');
  await page.waitForFunction(() => document.querySelectorAll('#statsLine .pt').length === 7);
  assert.deepEqual(await page.locator('#statsLine .x-label').allTextContents(),
    [6, 5, 4, 3, 2, 1].map((back) => dayLabel(back, { weekday: 'short', day: 'numeric' })).concat('Today'));
  assert.deepEqual(await page.locator('#statsLine .y-tick').allTextContents(), ['0', '200', '400', '600']);
  for (const [period, n] of [['30-days', 30], ['90-days', 90], ['today', 24]]) {
    await page.click(`#statsPeriods [data-period="${period}"]`);
    await page.waitForFunction((count) => document.querySelectorAll('#statsLine .pt').length === count, n);
  }
  assert.equal(await page.locator('#statsCanvas, #chartTooltip').count(), 0, 'the canvas has gone');
});

test('stats-over-time-hover: pointing shows a crosshair and the nearest day: "520 cookies" over its date', { timeout: 60000 }, async (t) => {
  await seedStats({ days: { 2: { tracking: 520 } } });
  const page = await openFull(t, '', '#statistics/over-time/7-days');
  const point = page.locator('#statsLine .pt[data-index="4"]');
  await point.hover();
  await page.waitForFunction(() => !document.getElementById('readout').hidden);
  assert.deepEqual([await page.textContent('#readout b'), await page.textContent('#readout span')],
    ['520 cookies', dayLabel(2, { weekday: 'long', day: 'numeric', month: 'long' })]);
  assert.equal(await page.locator('#statsLine .crosshair').isVisible(), true);
});

test('stats-table: the numbers as a table, in the same card', { timeout: 60000 }, async (t) => {
  await seedStats({ days: { 2: { tracking: 520 } } });
  const page = await openFull(t, '', '#statistics/over-time/7-days');
  const card = await page.locator('#card-statistics').evaluate((el) => JSON.stringify(el.getBoundingClientRect()));
  await page.click('#statsTableToggle');
  assert.equal(await page.textContent('#statsTableToggle'), 'Show the chart');
  const rows = await page.locator('#statsTable tbody tr').evaluateAll((trs) => trs.map((tr) => [...tr.cells].map((c) => c.textContent)));
  assert.equal(rows.length, 7);
  assert.deepEqual(rows[4], [dayLabel(2, { weekday: 'long', day: 'numeric', month: 'long' }), '520']);
  assert.equal(await page.locator('#card-statistics').evaluate((el) => JSON.stringify(el.getBoundingClientRect())), card);
});

test('stats-breakdown: one 24 px bar per kind counted, Third-party included, largest first with its share; the readout says what the kind is; the table gives each count and share; a stored kind name shows as text', { timeout: 60000 }, async (t) => {
  await seedStats({ days: { 1: { tracking: 1493, analytics: 871, unknown: 496, advertising: 250, 'third-party': 1 } } });
  const page = await openFull(t, '', '#statistics/breakdown/7-days');
  await page.waitForFunction(() => document.querySelectorAll('#statsKinds > li').length === 5);
  assert.deepEqual(await page.locator('#statsKinds > li').evaluateAll((els) => els.map((li) => [li.querySelector('.nm').textContent, li.querySelector('.val').textContent])),
    [['Tracking', '48%'], ['Analytics', '28%'], ['Unknown', '16%'], ['Advertising', '8%'], ['Third-party', '<1%']]);
  assert.ok((await page.locator('#statsKinds .bar').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))).every((h) => Math.abs(h - 24) <= 0.5));
  await page.hover('#statsKinds > li[data-kind="tracking"] .bar');
  await page.waitForFunction(() => !document.getElementById('readout').hidden);
  assert.deepEqual([await page.textContent('#readout b'), await page.textContent('#readout span')],
    ['1493 cookies (48%)', 'Tracking: monitor your behavior to build advertising profiles.']);
  // The readout never holds the only copy of a number (spec 4.4): the table has the counts.
  await page.click('#statsTableToggle');
  assert.deepEqual(await page.locator('#statsTable thead th').allTextContents(), ['Kind', 'Cookies blocked', 'Share']);
  assert.deepEqual(await page.locator('#statsTable tbody tr').evaluateAll((trs) => trs.map((tr) => [...tr.cells].map((c) => c.textContent))),
    [['Tracking', '1493', '48%'], ['Analytics', '871', '28%'], ['Unknown', '496', '16%'], ['Advertising', '250', '8%'], ['Third-party', '1', '<1%']]);
  await page.click('#statsTableToggle');
  assert.equal(await page.locator('#statsKinds').isVisible(), true);
  await seedStats({ days: { 1: { '<img src=x>': 2 } } });
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#statsKinds .nm')?.textContent === '<img src=x>');
  await page.hover('#statsKinds .bar');
  assert.equal(await page.locator('#statsKinds img, #readout img').count(), 0);
  await page.click('#statsKindsHelp');
  assert.equal(new URL(page.url()).hash, '#help/kinds');
});
