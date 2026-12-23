import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/load.js';

const { CookieJarStatsView: V, CookieJarStats: S } = loadScripts(
  ['utils/cookie-classifier.js', 'utils/stats.js', 'utils/stats-view.js'], {}, ['CookieJarStatsView', 'CookieJarStats']);
const plain = (v) => JSON.parse(JSON.stringify(v));
// A local time daysBack days before Thursday 17 December 2026, at hour h.
const dec = (daysBack = 0, h = 15) => new Date(2026, 11, 17 - daysBack, h).getTime();
const NOW = dec();
// Stats as the worker counts them: S.addAll day by day, oldest first (stats.test.js:416-421),
// earlier days' kinds ({daysBack: {category: n}}) at noon, then today's at NOW: n tracking
// deletions per site, `unlinked` with no site, and today's `kinds` with no site.
function statsOf({ sites = {}, unlinked = 0, kinds = {}, days = {} } = {}) {
  const entries = (counts, site) => Object.entries(counts).flatMap(([category, n]) => Array.from({ length: n }, () => (site ? { category, site } : { category })));
  let s = S.empty(dec(90));
  for (const back of Object.keys(days).map(Number).sort((a, b) => b - a)) s = S.addAll(s, entries(days[back]), dec(back, 12));
  const today = [
    ...Object.entries(sites).flatMap(([site, n]) => entries({ tracking: n }, site)),
    ...entries({ tracking: unlinked }),
    ...entries(kinds),
  ];
  return S.addAll(s, today, NOW);
}
const sites23 = Object.fromEntries(Array.from({ length: 23 }, (_, i) => [`site${String(i + 1).padStart(2, '0')}.example`, 23 - i]));

test('byWebsite: three sites rank by count as shares of the largest, with seven skeleton rows a tenth long', () => {
  const m = plain(V.byWebsite(statsOf({ sites: { 'b.example': 20, 'a.example': 30, 'c.example': 10 } }), NOW));
  assert.deepEqual(m.rows.map((r) => [r.site, r.count, Math.round(r.f * 1000)]), [['a.example', 30, 1000], ['b.example', 20, 667], ['c.example', 10, 333]]);
  assert.deepEqual([m.total, m.sites, m.unlinked, m.other, m.skeleton], [60, 3, 0, null, { rows: 7, f: 0.1 }]);
});

test('byWebsite: a skeleton bar is no longer than the smallest real bar; with no site all ten rows are skeleton', () => {
  assert.equal(V.byWebsite(statsOf({ sites: { 'a.example': 100, 'b.example': 5 } }), NOW).skeleton.f, 0.05);
  assert.deepEqual(plain(V.byWebsite(statsOf(), NOW)).skeleton, { rows: 10, f: 0.1 });
});

test('byWebsite: past ten sites, "other sites" holds the rest on the same scale and lists ranks 11 to 100, then how many more', () => {
  const m = plain(V.byWebsite(statsOf({ sites: sites23, unlinked: 5 }), NOW));
  assert.equal(m.rows.length, 10);
  assert.deepEqual([m.other.sites, m.other.count, m.other.f, m.other.more, m.other.list.length, m.other.list[0]], [13, 91, 1, 0, 13, { site: 'site11.example', count: 13 }]);
  assert.equal(Math.round(m.rows[0].f * 91), 23, 'scaled to the longest bar, the other sites');
  assert.deepEqual([m.total, m.sites, m.unlinked, m.skeleton.rows], [281, 23, 5, 0]);
  const many = plain(V.byWebsite(statsOf({ sites: Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`s${i}.example`, 1])) }), NOW));
  assert.deepEqual([many.other.sites, many.other.list.length, many.other.more], [140, 90, 50]);
});

test('byWebsite: a deletion past the 500th site counts only in the total', () => {
  const m = plain(V.byWebsite(statsOf({ sites: Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`s${i}.example`, 1])) }), NOW));
  assert.deepEqual([m.total, m.sites, m.unlinked], [501, 500, 1]);
});

test('overTime: 7, 30 and 90 days draw the whole span, zeros before the first count, ending today', () => {
  const s = statsOf({ days: { 2: { tracking: 520 }, 5: { tracking: 100 } } });
  const week = plain(V.overTime(s, '7-days', NOW));
  assert.deepEqual(week.points.map((p) => [p.axis, p.count]),
    [['Fri 11', 0], ['Sat 12', 100], ['Sun 13', 0], ['Mon 14', 0], ['Tue 15', 520], ['Wed 16', 0], ['Today', 0]]);
  assert.deepEqual([week.points[4].readout, week.total, week.ticks], ['Tuesday 15 December', 620, [0, 200, 400, 600]]);
  const month = plain(V.overTime(s, '30-days', NOW));
  assert.equal(month.points.length, 30);
  assert.deepEqual(month.points.map((p) => p.axis).filter(Boolean), ['22 Nov', '27 Nov', '2 Dec', '7 Dec', '12 Dec', 'Today']);
  const quarter = plain(V.overTime(s, '90-days', NOW));
  assert.equal(quarter.points.length, 90);
  assert.deepEqual(quarter.points.map((p) => p.axis).filter(Boolean), ['3 Oct', '18 Oct', '2 Nov', '17 Nov', '2 Dec', 'Today']);
});

test('overTime: Today is by hour', () => {
  const today = plain(V.overTime(statsOf({ sites: { 'a.example': 2 } }), 'today', NOW));
  assert.equal(today.points.length, 24);
  assert.deepEqual(today.points.map((p) => p.axis).filter(Boolean), ['12am', '3am', '6am', '9am', '12pm', '3pm', '6pm', '9pm']);
  assert.deepEqual([today.points[9].readout, today.points[23].readout, today.points[15].count], ['9am to 10am', '11pm to 12am', 2]);
});

test('overTime: a daylight-saving change in the span still gives one point per calendar day', () => {
  const zone = process.env.TZ;
  const system = Intl.DateTimeFormat().resolvedOptions().timeZone;
  process.env.TZ = 'America/New_York';
  try {
    const now = new Date(2026, 2, 9, 0, 30).getTime(); // the day after the 23-hour day
    assert.deepEqual(plain(V.overTime(S.empty(now), '7-days', now)).points.map((p) => p.readout),
      ['Tuesday 3 March', 'Wednesday 4 March', 'Thursday 5 March', 'Friday 6 March', 'Saturday 7 March', 'Sunday 8 March', 'Monday 9 March']);
  } finally {
    process.env.TZ = zone === undefined ? system : zone;
  }
});

test('niceTicks: steps of 1, 2 or 5 times a power of ten, at most four, the top at or above the largest', () => {
  for (const [max, ticks] of [[520, [0, 200, 400, 600]], [3, [0, 1, 2, 3]], [4, [0, 1, 2, 3, 4]], [5, [0, 2, 4, 6]],
    [100, [0, 50, 100]], [1493, [0, 500, 1000, 1500]], [1, [0, 1]], [0, [0, 1]]]) {
    assert.deepEqual(plain(V.niceTicks(max)), ticks, String(max));
  }
});

test('breakdown: one bar per kind counted in the period, largest first, with its share and readout', () => {
  const m = plain(V.breakdown(statsOf({ days: { 1: { tracking: 1493, analytics: 871, unknown: 496, advertising: 250, 'third-party': 1 } } }), '7-days', NOW));
  assert.deepEqual(m.rows.map((r) => [r.label, r.count, r.share]),
    [['Tracking', 1493, 48], ['Analytics', 871, 28], ['Unknown', 496, 16], ['Advertising', 250, 8], ['Third-party', 1, 0]]);
  assert.deepEqual(m.rows.map((r) => r.shareText), ['48%', '28%', '16%', '8%', '<1%'], 'a kind that was counted never reads 0%');
  assert.equal(m.rows[4].readout.value, '1 cookie (<1%)');
  assert.deepEqual(m.rows[0].readout, { value: '1493 cookies (48%)', label: 'Tracking: monitor your behavior to build advertising profiles.' });
  assert.equal(m.rows[4].readout.label, "Third-party: set by a domain different from the site you're on.");
  assert.equal(m.total, 3111);
  assert.deepEqual(plain(V.breakdown(statsOf({ days: { 1: { tracking: 1 } } }), 'today', NOW)).rows, []);
});

test('headline: the words after the big number', () => {
  assert.equal(V.headline('by-website', { total: 480, sites: 23 }), 'cookies blocked today, on 23 sites');
  assert.equal(V.headline('by-website', { total: 1, sites: 1 }), 'cookie blocked today, on 1 site');
  assert.equal(V.headline('by-website', { total: 5, sites: 0 }), 'cookies blocked today');
  assert.equal(V.headline('over-time', { total: 3111 }, '7-days'), 'cookies blocked in the last 7 days');
  assert.equal(V.headline('over-time', { total: 2 }, 'today'), 'cookies blocked today');
  assert.equal(V.headline('breakdown', { total: 3111 }, '90-days'), 'cookies blocked in the last 90 days, by kind');
  assert.deepEqual([V.cookies(1), V.cookies(3111)], ['1 cookie', '3111 cookies']);
});

test("today: Home's numbers: blocked today, sites today, and the last 7 days", () => {
  assert.deepEqual(plain(V.today(statsOf({ sites: { 'a.example': 40, 'b.example': 20, 'c.example': 5 }, days: { 3: { tracking: 347 } } }), NOW)),
    { blocked: 65, sites: 3, week: 412 });
});

test('a missing or unknown period means the last 7 days, in every model', () => {
  const s = statsOf({ sites: { 'a.example': 2 }, days: { 2: { tracking: 5 } } });
  const model = (period) => plain(V.overTime(s, period, NOW));
  for (const period of [undefined, 'year']) {
    assert.deepEqual(model(period), model('7-days'), `overTime ${period}`);
    assert.deepEqual(plain(V.breakdown(s, period, NOW)), plain(V.breakdown(s, '7-days', NOW)), `breakdown ${period}`);
    for (const view of ['over-time', 'breakdown']) {
      assert.equal(V.headline(view, { total: 7 }, period), V.headline(view, { total: 7 }, '7-days'), `headline ${view} ${period}`);
    }
  }
});
