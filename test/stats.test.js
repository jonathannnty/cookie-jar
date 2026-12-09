// The stats counters (spec 5.5, "Stats"; stories H5, H10): CookieJarStats counts Cookie
// Jar's confirmed deletions by local day and category for 90 days, and by hour and site for
// today only; CJStats buffers them and writes each store's counters at most once per 5 s,
// the incognito store's in session storage only. 1.1.2's blockedLog is migrated once, with
// no site names. Pure tests load utils/stats.js alone; the worker's run through
// background.js against the chrome stub and the fake clock. Dates are built from local
// parts, so the tests pass in any time zone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts, loadBackground } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';

const { CookieJarStats: S } = loadScripts(['utils/stats.js'], {}, ['CookieJarStats']);

// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => (value === undefined ? undefined : structuredClone(value));
const HOUR = 3600000;
// The local date of time t, YYYY-MM-DD: the test's own reckoning, not the module's.
const keyOf = (t) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
// 24 hourly counts: {[hour]: n}, 0 elsewhere.
const hoursWith = (counts = {}) => Array.from({ length: 24 }, (_, h) => counts[h] || 0);
// A local time: daysBack days before 10 June 2026 (a Wednesday), at hour h.
const june = (daysBack = 0, h = 12, min = 0) => new Date(2026, 5, 10 - daysBack, h, min).getTime();

// A wrap for the worker's chrome: its first chrome.storage.local.remove of blockedLog
// rejects and removes nothing, as a storage error would; the rest go to the stub.
function failingLogRemoval(chrome) {
  let failed = false;
  const local = new Proxy(chrome.storage.local, {
    get: (target, name) => (name !== 'remove' ? target[name] : (keys) => {
      if (failed || ![].concat(keys).includes('blockedLog')) return target.remove(keys);
      failed = true;
      return Promise.reject(new Error('cannot remove'));
    }),
  });
  const storage = new Proxy(chrome.storage, { get: (target, name) => (name === 'local' ? local : target[name]) });
  return new Proxy(chrome, { get: (target, name) => (name === 'storage' ? storage : target[name]) });
}

// The worker, loaded through background.js, with its clock at start. windows: the windows
// open (one regular one by default); local, session: what storage holds at the start;
// wrap(chrome): the chrome the worker is given, around the stub.
function setup({ start = june(), windows = [{ id: 1, incognito: false }], local = {}, session = {}, wrap = null } = {}) {
  const clock = createClock(start);
  const chrome = createChrome({ clock });
  Object.assign(chrome._.storage.local, plain(local));
  Object.assign(chrome._.storage.session, { meta: { startedAt: 1, incognitoReset: false } }, plain(session));
  for (const win of windows) chrome._.addWindow(win);
  const bg = loadBackground({ chrome: wrap ? wrap(chrome) : chrome, clock });
  bg.get('CJState').now = clock.now;
  return {
    clock,
    chrome,
    bg,
    CJStats: bg.get('CJStats'),
    ready: () => bg.get('CJState').ready,
    stats: () => plain(chrome._.storage.local.stats),
    incognitoStats: () => plain(chrome._.storage.session.incognitoStats),
    // The writes of a key so far.
    writes: (area, key) => chrome._.calls.filter((c) => c.api === `storage.${area}.set` && key in c.args[0]).length,
  };
}

test('add counts by day and category, with hours and site names for today only', () => {
  const nine = june(0, 9, 15);
  const two = june(0, 14);
  const empty = S.empty(nine);
  assert.deepEqual(plain(empty), { format: 1, days: {}, today: { date: '2026-06-10', hours: hoursWith(), bySite: {} } });
  let s = S.add(empty, { category: 'tracking', site: 'a.example' }, nine);
  s = S.add(s, { category: 'tracking', site: 'a.example' }, nine);
  s = S.add(s, { category: 'analytics', site: 'b.example' }, two);
  s = S.add(s, { category: 'advertising' }, two); // no site: counted in the totals only
  assert.deepEqual(plain(empty), { format: 1, days: {}, today: { date: '2026-06-10', hours: hoursWith(), bySite: {} } }, 'add changes nothing it is given');
  assert.deepEqual(plain(s), {
    format: 1,
    days: { '2026-06-10': { total: 4, byCategory: { tracking: 2, analytics: 1, advertising: 1 } } },
    today: { date: '2026-06-10', hours: hoursWith({ 9: 2, 14: 2 }), bySite: { 'a.example': 2, 'b.example': 1 } },
  });
  // An entry with no category is no deletion: it counts nowhere.
  assert.deepEqual(plain(S.add(s, { site: 'c.example' }, two)), plain(s));

  // The next day: the day before keeps its counts, and nothing else.
  const next = june(-1, 8);
  s = S.addAll(s, [{ category: 'tracking', site: 'c.example' }, { category: 'tracking', site: 'c.example' }], next);
  assert.deepEqual(plain(s), {
    format: 1,
    days: {
      '2026-06-10': { total: 4, byCategory: { tracking: 2, analytics: 1, advertising: 1 } },
      '2026-06-11': { total: 2, byCategory: { tracking: 2 } },
    },
    today: { date: '2026-06-11', hours: hoursWith({ 8: 2 }), bySite: { 'c.example': 2 } },
  });
});

test('a day that crosses midnight: 23:59:59.999 and 0:00 are counted on their own days', () => {
  const last = new Date(2026, 5, 10, 23, 59, 59, 999).getTime();
  const first = last + 1;
  assert.equal(keyOf(first), '2026-06-11');
  let s = S.add(S.empty(last), { category: 'tracking', site: 'a.example' }, last);
  assert.deepEqual(plain(s.today), { date: '2026-06-10', hours: hoursWith({ 23: 1 }), bySite: { 'a.example': 1 } });
  s = S.add(s, { category: 'analytics', site: 'b.example' }, first);
  assert.deepEqual(plain(s), {
    format: 1,
    days: { '2026-06-10': { total: 1, byCategory: { tracking: 1 } }, '2026-06-11': { total: 1, byCategory: { analytics: 1 } } },
    today: { date: '2026-06-11', hours: hoursWith({ 0: 1 }), bySite: { 'b.example': 1 } },
  });
});

test('a daylight-saving change: the 23-hour and the 25-hour days are one day each, counted by local hour', () => {
  // America/New_York for this test alone, so it checks both changes wherever it runs.
  const zone = process.env.TZ;
  const system = Intl.DateTimeFormat().resolvedOptions().timeZone;
  process.env.TZ = 'America/New_York';
  try {
    // Spring, 8 March 2026: 2:00 became 3:00. 1:30 EST and 3:30 EDT are an hour apart.
    const before = Date.UTC(2026, 2, 8, 6, 30);
    const after = Date.UTC(2026, 2, 8, 7, 30);
    assert.deepEqual([new Date(before).getHours(), new Date(after).getHours()], [1, 3]);
    assert.equal(new Date(2026, 2, 9) - new Date(2026, 2, 8), 23 * HOUR, 'a 23-hour day');
    let s = S.addAll(S.empty(before), [{ category: 'tracking', site: 'a.example' }], before);
    s = S.add(s, { category: 'tracking', site: 'a.example' }, after);
    assert.deepEqual(plain(s.days), { '2026-03-08': { total: 2, byCategory: { tracking: 2 } } });
    assert.deepEqual(plain(s.today), { date: '2026-03-08', hours: hoursWith({ 1: 1, 3: 1 }), bySite: { 'a.example': 2 } });
    // The week ending on Tuesday 10 March has each of its 7 days once, the short one included.
    const tuesday = new Date(2026, 2, 10, 12).getTime();
    assert.deepEqual(plain(S.series(s, 'week', tuesday)).map(({ label, total }) => [label, total]),
      [['Wed', 0], ['Thu', 0], ['Fri', 0], ['Sat', 0], ['Sun', 2], ['Mon', 0], ['Tue', 0]]);

    // Autumn, 1 November 2026: 2:00 became 1:00. 1:30 EDT and 1:30 EST are an hour apart,
    // on one day, in one hour.
    const first = Date.UTC(2026, 10, 1, 5, 30);
    const second = Date.UTC(2026, 10, 1, 6, 30);
    assert.deepEqual([new Date(first).getHours(), new Date(second).getHours()], [1, 1]);
    assert.equal(new Date(2026, 10, 2) - new Date(2026, 10, 1), 25 * HOUR, 'a 25-hour day');
    const late = new Date(2026, 10, 1, 23, 30).getTime(); // its 25th hour
    s = S.addAll(S.empty(first), [{ category: 'analytics' }], first);
    s = S.addAll(s, [{ category: 'analytics' }], second);
    s = S.addAll(s, [{ category: 'analytics' }], late);
    assert.deepEqual(plain(s.days), { '2026-11-01': { total: 3, byCategory: { analytics: 3 } } });
    assert.deepEqual(plain(s.today.hours), hoursWith({ 1: 2, 23: 1 }));

    // The 90 days kept are calendar days, however long: across the spring change, the counts
    // of 1 February to 1 May stay at noon on 1 May, and 31 January's go.
    let days = S.empty(new Date(2026, 0, 31, 12).getTime());
    for (let d = 0; d <= 90; d++) {
      const at = new Date(2026, 0, 31 + d, 12).getTime();
      days = S.add(days, { category: 'tracking' }, at);
    }
    const kept = Object.keys(plain(S.rollover(days, new Date(2026, 4, 1, 12).getTime()).days)).sort();
    assert.equal(kept.length, 90);
    assert.deepEqual([kept[0], kept.at(-1)], ['2026-02-01', '2026-05-01']);
  } finally {
    process.env.TZ = zone === undefined ? system : zone;
  }
});

test('H10: no site name is kept for any day before today', async () => {
  // The counters of a day, rolled over to the next: its counts stay; its hours and sites go.
  const evening = june(0, 20);
  const morning = june(-1, 7);
  const day = S.addAll(S.empty(evening), [{ category: 'tracking', site: 'a.example' }, { category: 'analytics', site: 'b.example' }], evening);
  const rolled = S.rollover(day, morning);
  assert.deepEqual(plain(rolled), { format: 1, days: plain(day.days), today: { date: '2026-06-11', hours: hoursWith(), bySite: {} } });
  assert.equal(/example/.test(JSON.stringify(rolled)), false);
  assert.deepEqual(plain(S.topSites(day, morning)), [], 'no site is shown the next day');
  assert.deepEqual(plain(S.topSites(day, evening)), [{ site: 'a.example', count: 1 }, { site: 'b.example', count: 1 }]);

  // The worker: a count buffered just before midnight and written just after it keeps its day's
  // counts, and its site goes with that day.
  const h = setup({ start: new Date(2026, 5, 10, 23, 59, 58).getTime() });
  await h.ready();
  h.CJStats.add('0', [{ category: 'tracking', site: 'a.example' }]);
  await h.clock.advance(5000); // 0:00:03 on 11 June
  assert.deepEqual(h.stats(), {
    format: 1, days: { '2026-06-10': { total: 1, byCategory: { tracking: 1 } } }, today: { date: '2026-06-11', hours: hoursWith(), bySite: {} },
  });
  // Counted after midnight: today's site is kept.
  h.CJStats.add('0', [{ category: 'tracking', site: 'b.example' }]);
  await h.clock.advance(5000);
  assert.deepEqual(h.stats().today, { date: '2026-06-11', hours: hoursWith({ 0: 1 }), bySite: { 'b.example': 1 } });

  // The next worker's start, the day after, with nothing deleted that day: the stored site
  // of the day before goes.
  const later = setup({ start: june(-2, 9), local: { stats: h.stats() } });
  await later.ready();
  assert.equal(/example/.test(JSON.stringify(later.chrome._.storage.local)), false);
  assert.deepEqual(later.stats().days, h.stats().days);
});

test('days older than 90 are dropped; bySite keeps at most 500 sites, and readers show the top 100', async () => {
  // A deletion a day for 120 days, on a new site each: at the end, the 90 days that end today.
  let s = S.empty(june(119));
  for (let back = 119; back >= 0; back--) s = S.add(s, { category: 'tracking', site: `day${back}.example` }, june(back));
  const kept = Object.keys(plain(s.days)).sort();
  assert.equal(kept.length, 90);
  assert.deepEqual([kept[0], kept.at(-1)], [keyOf(june(89)), keyOf(june(0))]);
  assert.deepEqual(plain(s.today.bySite), { 'day0.example': 1 }, "only today's site");
  // Rolled over a day later: still 90, the oldest gone.
  assert.deepEqual(Object.keys(plain(S.rollover(s, june(-1)).days)).sort()[0], keyOf(june(88)));
  // A day after today, counted while the clock was ahead, goes too: no period shows it.
  const ahead = S.add(S.empty(june(-2)), { category: 'tracking' }, june(-2));
  assert.deepEqual(plain(S.rollover(ahead, june(0)).days), {});

  // 1 000 sites in a day: the first 500 are kept, and all 1 000 are counted in the totals.
  const now = june(0, 10);
  const sites = Array.from({ length: 1000 }, (_, i) => ({ category: 'analytics', site: `s${i}.example` }));
  const full = S.addAll(S.empty(now), sites, now);
  assert.equal(Object.keys(full.today.bySite).length, 500);
  assert.equal(full.today.bySite['s499.example'], 1);
  assert.equal(Object.hasOwn(full.today.bySite, 's500.example'), false, 'a site past the cap is not added that day');
  assert.deepEqual(plain(full.days[keyOf(now)]), { total: 1000, byCategory: { analytics: 1000 } });
  // A site already counted is counted again past the cap.
  assert.equal(S.add(full, { category: 'analytics', site: 's7.example' }, now).today.bySite['s7.example'], 2);
  assert.equal(S.topSites(full, now).length, 100);
  // Counts merged into a day that has room for one more site: the largest new one joins.
  const room = S.addAll(S.empty(now), sites.slice(0, 499), now);
  const buffered = S.addAll(S.empty(now), ['x', 'y', 'y', 'y', 'z', 'z'].map((name) => ({ category: 'analytics', site: `${name}.example` })), now);
  const merged = S.merge(room, buffered, now);
  assert.equal(Object.keys(merged.today.bySite).length, 500);
  assert.deepEqual([merged.today.bySite['y.example'], Object.hasOwn(merged.today.bySite, 'x.example'), Object.hasOwn(merged.today.bySite, 'z.example')], [3, false, false]);
  assert.equal(merged.days[keyOf(now)].total, 505);
  // The size is bounded: 90 days and 500 sites, whatever comes.
  const busiest = S.addAll(s, sites, june(0, 11));
  assert.ok(JSON.stringify(busiest).length < 40000, `${JSON.stringify(busiest).length} characters`);

  // The worker's stored counters keep to the same bounds.
  const h = setup({ start: june(0, 10) });
  await h.ready();
  for (let i = 0; i < 3; i++) {
    h.CJStats.add('0', Array.from({ length: 300 }, (_, j) => ({ category: 'tracking', site: `w${i * 300 + j}.example` })));
    await h.clock.advance(5000);
  }
  assert.equal(Object.keys(h.stats().today.bySite).length, 500);
  assert.equal(h.stats().days[keyOf(june(0))].total, 900);
});

test('top 100, not the first 100: 600 sites with varied counts show the 100 largest', () => {
  const now = june(0, 16);
  // Sites seen in order s0..s599, each once; then s0..s499 counted again up to a varied count
  // (a permutation of 1..500). s500..s599 come past the cap: in the totals only, however many.
  const countOf = (i) => ((i * 7919) % 500) + 1;
  let s = S.addAll(S.empty(now), Array.from({ length: 600 }, (_, i) => ({ category: 'tracking', site: `s${i}.example` })), now);
  const more = [];
  for (let i = 0; i < 500; i++) for (let n = 1; n < countOf(i); n++) more.push({ category: 'tracking', site: `s${i}.example` });
  for (let i = 500; i < 600; i++) for (let n = 0; n < 1000; n++) more.push({ category: 'advertising', site: `s${i}.example` });
  s = S.addAll(s, more, now);
  const expected = Array.from({ length: 500 }, (_, i) => ({ site: `s${i}.example`, count: countOf(i) }))
    .sort((a, b) => b.count - a.count).slice(0, 100);
  assert.deepEqual(plain(S.topSites(s, now)), expected);
  assert.equal(expected[0].count, 500);
  assert.equal(expected.at(-1).count, 401);
  assert.equal(Object.keys(s.today.bySite).length, 500);
  assert.equal(plain(s.days[keyOf(now)]).total, 600 + more.length);
});

test('fromLog turns a 50 000-entry blockedLog into category counts with no site names', () => {
  const now = june(0, 15);
  const CATEGORIES = ['tracking', 'analytics', 'advertising', 'functional'];
  // 500 entries on each of the 100 days that end today, before 15:00, on 700 hosts.
  const log = Array.from({ length: 50000 }, (_, i) => {
    const j = Math.floor(i / 100);
    return { ts: june(i % 100, j % 12, 30), domain: `www.site${i % 700}.example`, category: CATEGORIES[j % 4] };
  });
  log.push({ ts: 'junk', domain: 'x.example', category: 'tracking' }, null, { ts: now, domain: 'y.example', category: 5 }, { ts: now });
  const s = S.fromLog(log, now);
  const each = { total: 500, byCategory: { tracking: 125, analytics: 125, advertising: 125, functional: 125 } };
  const days = Object.fromEntries(Array.from({ length: 90 }, (_, back) => [keyOf(june(back)), each]));
  // Today's 500 in their hours: j % 12 for j = 0..499.
  const hours = hoursWith(Object.fromEntries(Array.from({ length: 12 }, (_, h) => [h, h < 8 ? 42 : 41])));
  assert.deepEqual(plain(s), { format: 1, days, today: { date: '2026-06-10', hours, bySite: {} } });
  assert.equal(/example/.test(JSON.stringify(s)), false, 'no site name');
  assert.deepEqual(plain(S.fromLog('not a log', now)), plain(S.empty(now)));
});

test('H5: 10 000 deletions in a burst make at most one stats write per 5 s', async () => {
  const h = setup();
  await h.ready();
  const written = [];
  h.chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.stats) written.push(h.clock.now());
  });
  const first = h.clock.now();
  // 100 batches of 100 confirmed deletions, one every 120 ms: 12 s of them.
  for (let b = 0; b < 100; b++) {
    h.CJStats.add('0', Array.from({ length: 100 }, (_, i) => ({ category: i % 2 ? 'tracking' : 'advertising', site: `s${(b * 100 + i) % 250}.example` })));
    await h.clock.advance(120);
  }
  await h.clock.advance(10000);
  assert.ok(written.length >= 2 && written.length <= 4, `${written.length} writes`);
  assert.ok(written[0] - first >= 5000, 'none in the first 5 s');
  for (let i = 1; i < written.length; i++) assert.ok(written[i] - written[i - 1] >= 5000, `writes ${i - 1} and ${i} are 5 s apart`);
  assert.equal(h.writes('local', 'stats'), written.length);
  assert.deepEqual(h.stats().days[keyOf(first)], { total: 10000, byCategory: { advertising: 5000, tracking: 5000 } });
  assert.equal(Object.keys(h.stats().today.bySite).length, 250);
  assert.equal(Object.values(h.stats().today.bySite).reduce((a, b) => a + b, 0), 10000);

  // A write that takes long (its read of the stored counters is slow): a count that comes while
  // it runs waits 5 s from its end, not from its own time.
  written.length = 0;
  const at = h.clock.now();
  const state = h.bg.get('CJState');
  const get = state.get;
  let release = null;
  state.get = async (area, key, fallback) => {
    if (key === 'stats') await new Promise((resolve) => { release = resolve; });
    return get(area, key, fallback);
  };
  h.CJStats.add('0', [{ category: 'tracking', site: 'a.example' }]);
  await h.clock.advance(7000); // the write began at 5 s, and is reading
  state.get = get;
  h.CJStats.add('0', [{ category: 'tracking', site: 'b.example' }]);
  await h.clock.advance(1000);
  release();
  await h.clock.advance(0);
  assert.deepEqual(written, [at + 8000], 'the first, at its end');
  assert.equal(Object.hasOwn(h.stats().today.bySite, 'b.example'), false);
  await h.clock.advance(4999);
  assert.deepEqual(written, [at + 8000], 'not 5 s after the count that came meanwhile');
  await h.clock.advance(1);
  assert.deepEqual(written, [at + 8000, at + 13000]);
  assert.equal(h.stats().today.bySite['b.example'], 1);
});

test('a remove that removed nothing is not counted', async () => {
  const h = setup();
  await h.ready();
  const tracker = (value) => ({
    name: '_fbp', value, domain: '.shop.example', path: '/', secure: false, httpOnly: false, hostOnly: false,
    session: false, expirationDate: 1_900_000_000, sameSite: 'lax', storeId: '0',
  });
  const set = async (c) => {
    h.chrome._.setCookies([c]);
    await h.chrome._.emit('cookies.onChanged', { removed: false, cookie: plain(c), cause: 'explicit' });
  };
  h.chrome._.onCookieRemove((details) => details); // Chrome's answer, but the cookie stays
  await set(tracker('1'));
  await h.clock.advance(5000);
  assert.equal(h.chrome._.calls.filter((c) => c.api === 'cookies.remove').length, 1, 'the removal was asked for');
  await h.clock.advance(10000);
  assert.equal(h.stats(), undefined, 'nothing counted');

  // Chrome removes it this time: counted.
  h.chrome._.onCookieRemove(null);
  await set(tracker('2'));
  await h.clock.advance(5000);
  assert.deepEqual(h.chrome._.cookies, []);
  await h.clock.advance(5000);
  assert.deepEqual(h.stats().days, { [keyOf(h.clock.now())]: { total: 1, byCategory: { tracking: 1 } } });
  assert.deepEqual(h.stats().today.bySite, { 'shop.example': 1 });
});

test('the migration runs once and removes blockedLog', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const warned = () => warn.mock.calls.filter((c) => /^Cookie Jar: could not migrate the stats/.test(String(c.arguments[0]))).length;
  const now = june(0, 15);
  const blockedLog = [
    { ts: june(0, 9), domain: 'a.example', category: 'tracking' },
    { ts: june(0, 9, 30), domain: 'www.b.example', category: 'analytics' },
    { ts: june(1, 20), domain: 'a.example', category: 'tracking' },
    { ts: june(120, 12), domain: 'old.example', category: 'tracking' }, // older than 90 days
    { ts: 'junk' }, null,
  ];
  // Counted already today, by this version.
  const stats = plain(S.add(S.empty(now), { category: 'tracking', site: 'c.example' }, june(0, 8)));
  const h = setup({ start: now, local: { blockedLog, stats } });
  await h.ready();
  assert.equal('blockedLog' in h.chrome._.storage.local, false, 'removed');
  const migrated = {
    format: 1,
    days: {
      [keyOf(june(0))]: { total: 3, byCategory: { tracking: 2, analytics: 1 } },
      [keyOf(june(1))]: { total: 1, byCategory: { tracking: 1 } },
    },
    today: { date: '2026-06-10', hours: hoursWith({ 8: 1, 9: 2 }), bySite: { 'c.example': 1 } },
  };
  assert.deepEqual(h.stats(), migrated, "the log's counts join; its site names do not");

  // Once: the start again writes nothing, and the counts stay.
  const writes = h.writes('local', 'stats');
  await h.bg.get('CJLifecycle').start();
  assert.deepEqual(h.stats(), migrated);
  assert.equal(h.writes('local', 'stats'), writes, 'nothing written');

  // The log's removal fails, after the counts were written: the log was emptied in that
  // write, so the next start adds nothing again, and removes it.
  const unremoved = setup({ start: now, local: { blockedLog, stats }, wrap: failingLogRemoval });
  await unremoved.ready();
  assert.equal(warned(), 1, 'the failure is logged');
  assert.deepEqual(unremoved.stats(), migrated);
  assert.deepEqual(plain(unremoved.chrome._.storage.local.blockedLog), [], 'emptied, not removed');
  await unremoved.bg.get('CJLifecycle').start();
  assert.deepEqual(unremoved.stats(), migrated, 'counted once');
  assert.equal('blockedLog' in unremoved.chrome._.storage.local, false);

  // A write that fails migrates nothing: the log stays, and the next migration counts it once.
  const failing = setup({ start: now });
  await failing.ready();
  failing.chrome._.storage.local.blockedLog = plain(blockedLog);
  failing.chrome._.failNextSet('local', new Error('QUOTA_BYTES quota exceeded'));
  await failing.CJStats.migrate();
  assert.equal(warned(), 2, 'the failure is logged');
  assert.equal(failing.stats(), undefined);
  assert.equal(failing.chrome._.storage.local.blockedLog.length, blockedLog.length);
  await failing.CJStats.migrate();
  assert.deepEqual(failing.stats().days, {
    [keyOf(june(0))]: { total: 2, byCategory: { tracking: 1, analytics: 1 } },
    [keyOf(june(1))]: { total: 1, byCategory: { tracking: 1 } },
  });
  assert.equal('blockedLog' in failing.chrome._.storage.local, false);
});

test('series: today has 24 hours, week 7 days, month 30 days, all at most 90', () => {
  const now = june(0, 15);
  // Counted in time order, as the worker counts: a count rolls the counters over to its time.
  let s = S.empty(june(70));
  for (const back of [70, 30, 29, 7, 6, 1]) s = S.add(s, { category: 'advertising' }, june(back));
  s = S.addAll(s, [{ category: 'tracking' }, { category: 'analytics' }], june(0, 9));
  s = S.add(s, { category: 'tracking' }, june(0, 14));
  s = S.rollover(s, now); // what each reader does first

  const today = plain(S.series(s, 'today', now));
  assert.equal(today.length, 24);
  assert.deepEqual(today.map((p) => p.label), ['12am', '1am', '2am', '3am', '4am', '5am', '6am', '7am', '8am', '9am', '10am', '11am',
    '12pm', '1pm', '2pm', '3pm', '4pm', '5pm', '6pm', '7pm', '8pm', '9pm', '10pm', '11pm']);
  assert.deepEqual(today.map((p) => p.total), hoursWith({ 9: 2, 14: 1 }));
  assert.deepEqual(today[9].byCategory, {}, 'hours are counted without categories');

  const week = plain(S.series(s, 'week', now));
  assert.deepEqual(week.map((p) => p.label), ['Thu', 'Fri', 'Sat', 'Sun', 'Mon', 'Tue', 'Wed']);
  assert.deepEqual(week.map((p) => p.total), [1, 0, 0, 0, 0, 1, 3]);
  assert.deepEqual(week[6].byCategory, { tracking: 2, analytics: 1 });

  const month = plain(S.series(s, 'month', now));
  assert.equal(month.length, 30);
  assert.deepEqual([month[0].label, month.at(-1).label], ['5/12', '6/10']);
  assert.equal(month.reduce((n, p) => n + p.total, 0), 7, "the 29th day back is in; the 30th is not");

  // 'all' runs from the first day kept: 70 days back, so 71 days.
  const all = plain(S.series(s, 'all', now));
  assert.equal(all.length, 71);
  assert.deepEqual([all[0].label, all[0].total], ['4/1', 1]);
  assert.equal(all.reduce((n, p) => n + p.total, 0), 9);
  // At most 90: a day 89 days back is the first; one 90 days back is gone.
  const oldest = S.merge(s, S.add(S.empty(june(89)), { category: 'tracking' }, june(89)), now);
  assert.equal(S.series(oldest, 'all', now).length, 90);
  assert.equal(S.series(S.rollover(oldest, june(-1)), 'all', june(-1)).length, 72, 'day 89 went at the next day');
  // No day counted: today alone.
  assert.equal(S.series(S.empty(now), 'all', now).length, 1);

  // The totals of each period are those of its days.
  assert.deepEqual(plain(S.totals(s, 'today', now)), { total: 3, byCategory: { tracking: 2, analytics: 1 } });
  assert.deepEqual(plain(S.totals(s, 'week', now)), { total: 5, byCategory: { tracking: 2, analytics: 1, advertising: 2 } });
  assert.equal(S.totals(s, 'month', now).total, 7);
  assert.equal(S.totals(s, 'all', now).total, 9);
  assert.deepEqual(plain(S.series(s, 'year', now)), [], 'no other period');
});

test('toCsv gives one row per day: date,total, then the categories', () => {
  const s = {
    format: 1,
    days: {
      '2026-06-10': { total: 3, byCategory: { tracking: 2, analytics: 1 } },
      '2026-06-08': { total: 1, byCategory: { 'third-party': 1 } },
      '2026-06-09': { total: 2, byCategory: { '=SUM(A1)': 1, 'a,"b"': 1 } },
    },
    today: { date: '2026-06-10', hours: hoursWith(), bySite: { 'a.example': 3 } },
  };
  assert.equal(S.toCsv(s), [
    'date,total,\'=SUM(A1),"a,""b""",analytics,third-party,tracking',
    '2026-06-08,1,0,0,0,1,0',
    '2026-06-09,2,1,1,0,0,0',
    '2026-06-10,3,0,0,1,0,2',
    '',
  ].join('\n'));
  assert.equal(S.toCsv(S.empty(june())), 'date,total\n');
});

// Task-19-additions item 1: the store each deletion came from decides where it is counted.
test("the incognito store's counts stay in session storage; none reaches local storage", async () => {
  const h = setup({ windows: [{ id: 1, incognito: false }, { id: 2, incognito: true }] });
  await h.ready();
  const diskWrites = () => h.chrome._.calls.filter((c) => /^storage\.(local|sync)\.(set|remove|clear)$/.test(c.api)).length;
  const before = diskWrites();
  h.CJStats.add('1', [{ category: 'tracking', site: 'private.example' }]);
  await h.clock.advance(5000);
  assert.equal(diskWrites(), before, 'nothing written to disk');
  assert.equal(h.stats(), undefined);
  assert.deepEqual(h.incognitoStats().days, { [keyOf(h.clock.now())]: { total: 1, byCategory: { tracking: 1 } } });
  assert.deepEqual(h.incognitoStats().today.bySite, { 'private.example': 1 });

  h.CJStats.add('0', [{ category: 'analytics', site: 'public.example' }]);
  h.CJStats.add('1', [{ category: 'tracking', site: 'private.example' }]);
  await h.clock.advance(5000);
  assert.deepEqual(h.stats().today.bySite, { 'public.example': 1 });
  assert.deepEqual(h.stats().days, { [keyOf(h.clock.now())]: { total: 1, byCategory: { analytics: 1 } } });
  assert.deepEqual(h.incognitoStats().today.bySite, { 'private.example': 2 });
  assert.equal(/private/.test(JSON.stringify([h.chrome._.storage.local, h.chrome._.storage.sync])), false);

  // With no incognito window open, the incognito session is over: its counts are not written.
  h.chrome._.removeWindow(2);
  await h.chrome._.emit('windows.onRemoved', 2);
  assert.equal(h.incognitoStats(), undefined);
  h.CJStats.add('1', [{ category: 'tracking', site: 'late.example' }]);
  await h.clock.advance(5000);
  assert.equal(h.incognitoStats(), undefined);
  assert.equal(/late/.test(JSON.stringify([h.chrome._.storage.local, h.chrome._.storage.session])), false);
});

test("clear() drops the counts buffered, cancels the write waiting, and removes both stores' counters", async () => {
  const h = setup({ windows: [{ id: 1, incognito: false }, { id: 2, incognito: true }] });
  await h.ready();
  h.CJStats.add('0', [{ category: 'tracking', site: 'a.example' }]);
  h.CJStats.add('1', [{ category: 'tracking', site: 'b.example' }]);
  await h.clock.advance(5000);
  assert.equal(h.stats().days[keyOf(h.clock.now())].total, 1);
  assert.equal(h.incognitoStats().days[keyOf(h.clock.now())].total, 1);

  // Buffered, then cleared before their write: nothing is written back, and the write waiting
  // is cancelled: a count after the clear waits its own 5 s.
  h.CJStats.add('0', [{ category: 'tracking', site: 'c.example' }]);
  h.CJStats.add('1', [{ category: 'tracking', site: 'd.example' }]);
  await h.clock.advance(2000);
  await h.CJStats.clear();
  assert.equal(h.stats(), undefined);
  assert.equal(h.incognitoStats(), undefined);
  await h.clock.advance(1000);
  h.CJStats.add('0', [{ category: 'analytics', site: 'g.example' }]);
  await h.clock.advance(2000); // when the cancelled write was due
  assert.equal(h.stats(), undefined, 'the write waiting was cancelled');
  await h.clock.advance(3000);
  assert.deepEqual(h.stats().days, { [keyOf(h.clock.now())]: { total: 1, byCategory: { analytics: 1 } } }, 'nothing from before the clear');
  assert.deepEqual(h.stats().today.bySite, { 'g.example': 1 });
  assert.equal(h.incognitoStats(), undefined);

  // A write under way, its counts read and not yet stored, stores nothing.
  const state = h.bg.get('CJState');
  const get = state.get;
  let release = null;
  let reading = null;
  state.get = async (area, key, fallback) => {
    if (key === 'stats') {
      await new Promise((resolve) => { release = resolve; reading?.(); });
    }
    return get(area, key, fallback);
  };
  const read = new Promise((resolve) => { reading = resolve; });
  h.CJStats.add('0', [{ category: 'tracking', site: 'e.example' }]);
  await h.clock.advance(5000);
  await read;
  await h.CJStats.clear();
  release();
  await h.clock.advance(0);
  state.get = get;
  assert.equal(h.stats(), undefined, 'not written back');

  // Counts after the clear are new history: written as before.
  h.CJStats.add('0', [{ category: 'analytics', site: 'f.example' }]);
  await h.clock.advance(5000);
  assert.deepEqual(h.stats().days, { [keyOf(h.clock.now())]: { total: 1, byCategory: { analytics: 1 } } });
  assert.deepEqual(h.stats().today.bySite, { 'f.example': 1 });
});

test('a write that fails keeps its counts for the next one; a read that fails writes nothing', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const h = setup();
  await h.ready();
  h.CJStats.add('0', [{ category: 'tracking', site: 'a.example' }]);
  await h.clock.advance(5000);
  const stored = h.stats();
  assert.equal(stored.days[keyOf(h.clock.now())].total, 1);

  // The write fails (storage is full, say): the counts wait for the next write.
  h.CJStats.add('0', [{ category: 'tracking', site: 'b.example' }]);
  h.chrome._.failNextSet('local', new Error('QUOTA_BYTES quota exceeded'));
  await h.clock.advance(5000);
  assert.deepEqual(h.stats(), stored);
  assert.ok(warn.mock.calls.some((c) => /^Cookie Jar: could not store the stats/.test(String(c.arguments[0]))));
  await h.clock.advance(60000);
  assert.deepEqual(h.stats(), stored, 'no write until the next count');
  h.CJStats.add('0', [{ category: 'analytics', site: 'a.example' }]);
  await h.clock.advance(5000);
  assert.deepEqual(h.stats().days[keyOf(h.clock.now())], { total: 3, byCategory: { tracking: 2, analytics: 1 } });
  assert.deepEqual(h.stats().today.bySite, { 'a.example': 2, 'b.example': 1 });

  // The stored counters cannot be read: nothing is written over them, and the counts wait.
  h.CJStats.add('0', [{ category: 'tracking', site: 'c.example' }]);
  h.chrome._.failNextGet('local', new Error('cannot read'));
  const writes = h.writes('local', 'stats');
  await h.clock.advance(5000);
  assert.equal(h.writes('local', 'stats'), writes);
  h.CJStats.add('0', [{ category: 'tracking', site: 'c.example' }]);
  await h.clock.advance(5000);
  assert.deepEqual(h.stats().days[keyOf(h.clock.now())], { total: 5, byCategory: { tracking: 4, analytics: 1 } });
});
