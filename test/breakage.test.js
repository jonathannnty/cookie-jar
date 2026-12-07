// The breakage rules R1 to R4 (spec 5.8; stories B10, E4, F2, F5, F6, G6, D7): the unit
// check `breakage`. CookieJarBreakage is pure: every function takes its state and the
// time, so these tests move time by passing it. Each window and record handed in is
// frozen, which shows that nothing given is ever changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/load.js';

// R2(b) asks CookieJarAuth and CookieJarSigninList what a commit's URL is, so they load too.
const { CookieJarBreakage: B, CookieJarAuth: A, CookieJarSigninList: L } = loadScripts(
  ['vendor/tldts/tldts.bundle.js', 'utils/site.js', 'utils/auth-detect.js', 'utils/auth-hosts.generated.js',
    'utils/signin-list.js', 'utils/breakage.js'], { URL }, ['CookieJarBreakage', 'CookieJarAuth', 'CookieJarSigninList']);

const SEC = 1000;
const MIN = 60 * SEC;
const DAY = 86400000;
const T0 = 1_800_000_000_000;
const REDIRECT_LIMIT = 'net::ERR_TOO_MANY_REDIRECTS';

// Values are built in the vm context; this brings them into this realm for deepEqual, and
// fails on anything storage could not keep.
const plain = (value) => JSON.parse(JSON.stringify(value));
function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(deepFreeze);
  }
  return value;
}

// What the worker tells the rules about a site. Each part is a function, or left out.
function context(parts = {}) {
  return {
    stoodDown: parts.stoodDown || (() => false),
    local: parts.local || (() => false),
    cooled: parts.cooled || (() => false),
    deletedAt: parts.deletedAt || (() => null),
  };
}

// One tab's window, fed one event at a time. Each call returns that event's trip, or null.
function tab(parts) {
  const ctx = context(parts);
  let win = B.emptyTab();
  const send = (event) => {
    const result = B.onEvent(deepFreeze(win), event, ctx);
    win = result.win;
    return plain(result.trip);
  };
  const commit = (site, path, at, more = {}) => send({
    type: 'commit', site, at, key: `https://${site}${path}`, url: `https://${site}${path}`,
    transition: 'link', qualifiers: [], restored: false, ...more,
  });
  const loaded = (site, path, at) => send({ type: 'loaded', site, at, key: `https://${site}${path}` });
  return {
    get win() { return plain(win); },
    // The window as onEvent returned it, with no copy: for a check after every event of a long run.
    get raw() { return win; },
    send,
    commit,
    loaded,
    // A page that commits and finishes loading.
    visit(site, path, at, more) { const trip = commit(site, path, at, more); loaded(site, path, at); return trip; },
    // The Reload button on a page: a reload commit, and the page loads again.
    reload(site, path, at, more) { const trip = commit(site, path, at, { transition: 'reload', ...more }); loaded(site, path, at); return trip; },
    acted: (site, by, at) => send({ type: 'acted', site, by, at }),
    cookie: (site, name, change, at) => send({ type: 'cookie', site, name, change, at }),
    error: (site, path, at, error = REDIRECT_LIMIT) => send({ type: 'error', site, at, key: `https://${site}${path}`, error }),
    engineDone: (site, platform, at) => send({ type: 'engine-done', site, platform, at }),
    page: (type, site, at) => send({ type, site, at }),
  };
}

const R1 = (site) => ({ rule: 'R1', kind: 'standDown', reason: 'auto-reloads', site });
const R2 = (site) => ({ rule: 'R2', kind: 'standDown', reason: 'auto-redirect-loop', site });
const R3 = (site) => ({ rule: 'R3', kind: 'banners', reason: 'auto-banner-loop', site });
const R4 = (site, reason) => ({ rule: 'R4', kind: 'banners', reason, site });

// Every trip of a run of events.
const tripsOf = (results) => results.filter((trip) => trip !== null);

test('the constants are the plan\'s', () => {
  assert.deepEqual(
    plain({ RELOADS: B.RELOADS, RELOAD_MS: B.RELOAD_MS, ACTED_MS: B.ACTED_MS, LOOP_MS: B.LOOP_MS, LOOP_VISITS: B.LOOP_VISITS,
      BANNERS: B.BANNERS, BANNER_MS: B.BANNER_MS, PAUSE_MS: B.PAUSE_MS, COOL_MS: B.COOL_MS, STRIKE_MS: B.STRIKE_MS, NAMES: B.NAMES }),
    { RELOADS: 3, RELOAD_MS: 20 * SEC, ACTED_MS: 2 * MIN, LOOP_MS: 2 * MIN, LOOP_VISITS: 3, BANNERS: 3, BANNER_MS: 60 * SEC,
      PAUSE_MS: 7 * DAY, COOL_MS: 7 * DAY, STRIKE_MS: 30 * DAY, NAMES: 10 });
});

test('F2: three browser reloads of one URL key within 20 s after an engine action trip R1; two, or three spread over 21 s, do not', () => {
  // Three within 20 s, the third exactly 20 s after the first.
  let t = tab();
  assert.equal(t.visit('a.test', '/page', T0), null);
  assert.equal(t.acted('a.test', 'engine', T0 + SEC), null);
  assert.equal(t.reload('a.test', '/page', T0 + 2 * SEC), null);
  assert.equal(t.reload('a.test', '/page', T0 + 12 * SEC), null, 'two reloads');
  assert.deepEqual(t.reload('a.test', '/page', T0 + 22 * SEC), R1('a.test'));

  // A deletion counts as an action too.
  t = tab();
  t.visit('a.test', '/page', T0);
  t.acted('a.test', 'deletion', T0);
  t.reload('a.test', '/page', T0 + SEC);
  t.reload('a.test', '/page', T0 + 2 * SEC);
  assert.deepEqual(t.reload('a.test', '/page', T0 + 3 * SEC), R1('a.test'));

  // Three spread over 21 s: no 20 s holds three of them.
  t = tab();
  t.visit('a.test', '/page', T0);
  t.acted('a.test', 'engine', T0);
  const spread = [T0 + SEC, T0 + 11.5 * SEC, T0 + 22 * SEC].map((at) => t.reload('a.test', '/page', at));
  assert.deepEqual(spread, [null, null, null]);

  // No action on the site: none at all, one on another site, and one 2 min + 1 ms before.
  for (const act of [() => {}, (x) => x.acted('b.test', 'engine', T0), (x) => x.acted('a.test', 'engine', T0 + 3 * SEC - 2 * MIN - 1)]) {
    t = tab();
    t.visit('a.test', '/page', T0 - 3 * MIN);
    act(t);
    const results = [1, 2, 3].map((n) => t.reload('a.test', '/page', T0 + n * SEC));
    assert.deepEqual(results, [null, null, null]);
  }
  // An action exactly 2 minutes before the third reload still counts.
  t = tab();
  t.visit('a.test', '/page', T0 - 3 * MIN);
  t.acted('a.test', 'engine', T0 + 3 * SEC - 2 * MIN);
  assert.deepEqual(tripsOf([1, 2, 3].map((n) => t.reload('a.test', '/page', T0 + n * SEC))), [R1('a.test')]);

  // Reloads of three different URL keys are not reloads of one page.
  t = tab();
  t.visit('a.test', '/one', T0);
  t.acted('a.test', 'engine', T0);
  const keys = ['/one', '/two', '/three'].map((path, n) => t.reload('a.test', path, T0 + (n + 1) * SEC));
  assert.deepEqual(keys, [null, null, null]);
});

test('F2: a reload with forward_back, the first commit after a restore, and a page that never loaded are not counted', () => {
  const uncounted = [
    ['forward_back', (t, at) => t.reload('a.test', '/page', at, { qualifiers: ['forward_back'] })],
    ['restored', (t, at) => t.reload('a.test', '/page', at, { restored: true })],
    // A reload commit of a page whose last document never finished loading.
    ['never loaded', (t, at) => { t.commit('a.test', '/page', at - 1); return t.commit('a.test', '/page', at, { transition: 'reload' }); }],
    // What a page reloading itself commits as (location.reload(), a meta refresh).
    ['script reload', (t, at) => t.visit('a.test', '/page', at, { transition: 'link', qualifiers: ['client_redirect'] })],
  ];
  for (const [label, odd] of uncounted) {
    const t = tab();
    t.visit('a.test', '/page', T0);
    t.acted('a.test', 'engine', T0);
    assert.equal(t.reload('a.test', '/page', T0 + SEC), null, label);
    assert.equal(t.reload('a.test', '/page', T0 + 2 * SEC), null, label);
    assert.equal(odd(t, T0 + 3 * SEC), null, `${label}: not a third reload`);
    if (label === 'never loaded') t.loaded('a.test', '/page', T0 + 3 * SEC);
    assert.deepEqual(t.reload('a.test', '/page', T0 + 4 * SEC), R1('a.test'), `${label}: the next real reload is the third`);
  }
});

test('B10: ERR_TOO_MANY_REDIRECTS after deleting a cookie on A pauses A and nothing else', () => {
  // The worker keeps the time of Cookie Jar's last confirmed deletion for each site of the
  // tab's store; any category counts (here an advertising name, _gcl_au, on a.test).
  const deletions = (map) => ({ deletedAt: (site) => map[site] ?? null });

  let t = tab(deletions({ 'a.test': T0 }));
  assert.deepEqual(t.error('a.test', '/login', T0 + 5 * SEC), R2('a.test'));
  // The tab's window never saw the site before the error: the fact is the store's.
  assert.deepEqual(plain(B.onEvent(B.emptyTab(), { type: 'error', site: 'a.test', at: T0 + 2 * MIN, key: 'https://a.test/', error: REDIRECT_LIMIT },
    context(deletions({ 'a.test': T0 }))).trip), R2('a.test'), 'exactly 2 minutes after');

  // An engine action alone is not a deletion.
  t = tab();
  t.acted('a.test', 'engine', T0);
  assert.equal(t.error('a.test', '/login', T0 + 5 * SEC), null);

  // A deletion 2 min + 1 ms before the error.
  t = tab(deletions({ 'a.test': T0 }));
  assert.equal(t.error('a.test', '/login', T0 + 2 * MIN + 1), null);

  // A deletion on B, then the error on A: neither is paused.
  t = tab(deletions({ 'b.test': T0 }));
  assert.equal(t.error('a.test', '/login', T0 + 5 * SEC), null);

  // Another error, and the same error in a tab with no deletion.
  t = tab(deletions({ 'a.test': T0 }));
  assert.equal(t.error('a.test', '/login', T0 + 5 * SEC, 'net::ERR_ABORTED'), null);
  assert.equal(tab().error('a.test', '/login', T0 + 5 * SEC), null);
});

test('B10: six script bounces between A and B after a _ga deletion pause nothing; five same-URL script reloads pause nothing', () => {
  const script = { transition: 'link', qualifiers: ['client_redirect'] };

  let t = tab({ deletedAt: (site) => (site === 'a.test' ? T0 : null) });
  t.visit('a.test', '/', T0 - SEC);
  t.cookie('a.test', '_ga', 'deleted', T0);
  const bounces = [0, 1, 2, 3, 4, 5].map((n) => t.visit(n % 2 ? 'a.test' : 'b.test', '/', T0 + SEC + n * 200, script));
  assert.deepEqual(bounces, [null, null, null, null, null, null]);

  t = tab();
  t.visit('a.test', '/page', T0);
  t.acted('a.test', 'engine', T0);
  const reloads = [1, 2, 3, 4, 5].map((n) => t.visit('a.test', '/page', T0 + n * 200, script));
  assert.deepEqual(reloads, [null, null, null, null, null]);
});

// A loop over `sites`, one commit a second from `start`, `rounds` times round, ending back on
// the first site. `each(tab, site, at)` runs after every commit. Returns every trip.
function loop(t, sites, rounds, start, each = () => null, urlOf = (site) => `https://${site}/`) {
  const trips = [];
  let at = start;
  const step = (site) => {
    trips.push(t.visit(site, '/', at, { url: urlOf(site), qualifiers: ['client_redirect'] }));
    trips.push(each(t, site, at));
    at += SEC;
  };
  for (let round = 0; round < rounds; round++) sites.forEach(step);
  step(sites[0]);
  return tripsOf(trips);
}

// On each visit to `site`, the site sets `name` again and Cookie Jar deletes it.
const oscillating = (site, name) => (t, visited, at) => {
  if (visited !== site) return null;
  return t.cookie(site, name, 'set', at + 100) || t.cookie(site, name, 'deleted', at + 200);
};

test('B10: a 2-site cycle revisited 3 times in 2 min, with one cookie deleted twice and set again, trips R2(b) for that site only', () => {
  // A, B, A, B, A: the second deletion of a.test's cookie comes on A's second visit, and the
  // third visit to A completes the cycle.
  assert.deepEqual(loop(tab(), ['a.test', 'b.test'], 2, T0, oscillating('a.test', 'sid')), [R2('a.test')]);
  // The site whose cookie was deleted is the one paused, whichever it is.
  assert.deepEqual(loop(tab(), ['a.test', 'b.test'], 3, T0, oscillating('b.test', 'sid')), [R2('b.test')]);
  // A cycle of three sites.
  assert.deepEqual(loop(tab(), ['a.test', 'b.test', 'c.test'], 2, T0, oscillating('a.test', 'sid')), [R2('a.test')]);

  // The trip can come with the cookie's event: the cycle is already there, and the second
  // deletion lands late.
  let t = tab();
  assert.deepEqual(loop(t, ['a.test', 'b.test'], 2, T0, (x, site, at) => (at === T0 ? x.cookie('a.test', 'sid', 'deleted', at) : null)), []);
  assert.equal(t.cookie('a.test', 'sid', 'set', T0 + 5 * SEC), null);
  assert.deepEqual(t.cookie('a.test', 'sid', 'deleted', T0 + 6 * SEC), R2('a.test'));

  // Two visits only.
  assert.deepEqual(loop(tab(), ['a.test', 'b.test'], 1, T0, oscillating('a.test', 'sid')), []);
  // One deletion only.
  assert.deepEqual(loop(tab(), ['a.test', 'b.test'], 4, T0, (x, site, at) => (at === T0 ? x.cookie('a.test', 'sid', 'deleted', at) : null)), []);
  // Deleted twice, never seen set again in between.
  assert.deepEqual(loop(tab(), ['a.test', 'b.test'], 4, T0, (x, site, at) => (site === 'a.test' ? x.cookie('a.test', 'sid', 'deleted', at) : null)), []);
  // Two different cookies, each deleted once.
  let n = 0;
  assert.deepEqual(loop(tab(), ['a.test', 'b.test'], 4, T0, (x, site, at) => {
    if (site !== 'a.test' || n >= 2) return null;
    n += 1;
    return x.cookie('a.test', `c${n}`, 'set', at) || x.cookie('a.test', `c${n}`, 'deleted', at);
  }), []);
  // A cycle of four sites.
  assert.deepEqual(loop(tab(), ['a.test', 'b.test', 'c.test', 'd.test'], 2, T0, oscillating('a.test', 'sid')), []);
  // A site committing itself again and again is no cycle.
  assert.deepEqual(loop(tab(), ['a.test'], 6, T0, oscillating('a.test', 'sid')), []);

  // Three visits spread over more than 2 minutes.
  t = tab();
  const slow = [0, 1, 2, 3, 4].map((i) => {
    const site = i % 2 ? 'b.test' : 'a.test';
    const at = T0 + i * 31 * SEC;
    return t.visit(site, '/', at) || oscillating('a.test', 'sid')(t, site, at);
  });
  assert.deepEqual(tripsOf(slow), []);

  // Deletions from before the cycle began are not the loop's: the cookie was last deleted
  // before the first of the three visits. The same deletions during the cycle are.
  for (const [during, expected] of [[false, []], [true, [R2('a.test')]]]) {
    t = tab();
    t.visit('a.test', '/', T0 - 30 * SEC);
    t.cookie('a.test', 'sid', 'deleted', T0 - 29 * SEC);
    t.cookie('a.test', 'sid', 'set', T0 - 28 * SEC);
    t.cookie('a.test', 'sid', 'deleted', T0 - 27 * SEC);
    t.visit('x.test', '/', T0 - 20 * SEC);
    t.visit('y.test', '/', T0 - 10 * SEC);
    assert.deepEqual(loop(t, ['a.test', 'b.test'], 2, T0, during ? oscillating('a.test', 'sid') : undefined), expected);
  }
});

// Ruling A: R2(b) counts only commits nobody drove. Each step is [site, more]; the cookie
// 'name' of 'site' is set again and deleted on every visit to it. Returns each step's trip.
function walkSteps(steps, site, name) {
  const t = tab();
  return steps.map(([visited, more], n) => {
    const at = T0 + n * SEC;
    return t.visit(visited, '/', at, more) || oscillating(site, name)(t, visited, at);
  });
}

test('R2(b): a cycle whose every return to A is a forward_back commit never trips', () => {
  const back = { qualifiers: ['forward_back'] };
  const steps = [['a.test'], ['b.test'], ['a.test', back], ['b.test'], ['a.test', back], ['b.test'], ['a.test', back], ['b.test']];
  assert.deepEqual(tripsOf(walkSteps(steps, 'b.test', '_fbp')), []);
});

test('R2(b): a cycle whose every return to A is typed in the address bar never trips', () => {
  const typed = { transition: 'typed', qualifiers: ['from_address_bar'] };
  const steps = [['a.test'], ['b.test'], ['a.test', typed], ['b.test'], ['a.test', typed], ['b.test'], ['a.test', typed], ['b.test']];
  assert.deepEqual(tripsOf(walkSteps(steps, 'b.test', '_fbp')), []);
  // Each sign of a person on its own ends the cycle too.
  const signs = [{ qualifiers: ['from_address_bar'] }, { restored: true },
    ...['typed', 'auto_bookmark', 'keyword', 'keyword_generated', 'generated', 'start_page'].map((transition) => ({ transition }))];
  for (const sign of signs) {
    const one = [['a.test'], ['b.test'], ['a.test', sign], ['b.test'], ['a.test', sign], ['b.test'], ['a.test', sign], ['b.test']];
    assert.deepEqual(tripsOf(walkSteps(one, 'b.test', '_fbp')), [], JSON.stringify(sign));
  }
});

test('R2(b): a commit the person drove starts the count over: the cycle trips after 3 further visits nobody drove', () => {
  const typed = { transition: 'typed', qualifiers: ['from_address_bar'] };
  // Without the typed commit, the third visit to A (step 4) would trip.
  const steps = [['a.test'], ['b.test'], ['a.test'], ['b.test', typed], ['a.test'], ['b.test'], ['a.test'], ['b.test'], ['a.test']];
  const trips = walkSteps(steps, 'a.test', 'sid');
  assert.deepEqual(trips.map((trip) => trip !== null), [false, false, false, false, false, false, false, false, true]);
  assert.deepEqual(trips[8], R2('a.test'));
  // The person's own commit is not a visit of the new count, wherever it lands.
  const onA = [['a.test'], ['b.test'], ['a.test', typed], ['b.test'], ['a.test'], ['b.test'], ['a.test'], ['b.test'], ['a.test']];
  assert.deepEqual(walkSteps(onA, 'a.test', 'sid').map((trip) => trip !== null), [false, false, false, false, false, false, false, false, true]);
  // Nor is a later commit of the same visit: a person-driven commit on the site the tab is on.
  const same = [['a.test'], ['b.test'], ['a.test'], ['a.test', typed], ['b.test'], ['a.test'], ['b.test'], ['a.test'], ['b.test'], ['a.test']];
  assert.deepEqual(walkSteps(same, 'a.test', 'sid').map((trip) => trip !== null), [false, false, false, false, false, false, false, false, false, true]);
});

test('R2(b): plain link and form_submit commits with no qualifiers form a cycle that trips', () => {
  for (const transition of ['link', 'form_submit']) {
    const more = { transition, qualifiers: [] };
    const steps = [['a.test', more], ['b.test', more], ['a.test', more], ['b.test', more], ['a.test', more]];
    assert.deepEqual(tripsOf(walkSteps(steps, 'a.test', 'sid')), [R2('a.test')], transition);
  }
  // With redirect qualifiers too, as the B10 cycle above.
  const redirect = { qualifiers: ['server_redirect'] };
  assert.deepEqual(tripsOf(walkSteps([['a.test', redirect], ['b.test', redirect], ['a.test', redirect], ['b.test', redirect], ['a.test', redirect]], 'a.test', 'sid')), [R2('a.test')]);
});

// ── R2(b) on sites that delete and set many cookies ────────────────────────────────────
// The window keeps a pool of cookie events for each of at most 3 sites, at most 50 events in
// each, so which ones it keeps decides whether a loop is seen. Most cases below are the loop
// A, B, A, B, … at one commit a second, in which a.test's `sid` (or its named cookies) is set
// again and deleted on each visit to A. Each must pause a.test on A's third visit (the commit
// of step 4, or a cookie event of that visit), with no other site paused before it. The R4
// rows also start the loop at B, loop three sites, or put the looping cookie on B; the
// looping site must still trip on its own third visit, and no other site before it.

// The cookie events of a window, each with its pool's site.
const eventsOf = (win) => win.cookies.flatMap(({ site, events }) => events.map((c) => ({ site, ...c })));

// Runs a loop: `before(t)` first, then up to `steps` commits round `sites`, with
// onA(t, at, visit) after each commit on a.test, onB after each on b.test and onC after each
// on c.test. A site that trips stands down from then on, as it would. Stops when `looping`
// trips. `watch(win)`, if given, sees the window after every visit and cookie event. Returns
// every trip as { site, step }.
function runLoop({ before = () => {}, onA = () => {}, onB = () => {}, onC = () => {}, sites = ['a.test', 'b.test'], looping = 'a.test', steps = 12, watch = null }) {
  const down = new Set();
  const trips = [];
  let step = -1;
  const t = tab({ stoodDown: (site) => down.has(site) });
  const noted = (trip) => {
    if (trip) { down.add(trip.site); trips.push({ site: trip.site, step }); }
    if (watch) watch(t.win);
  };
  const feed = { visit: (...args) => noted(t.visit(...args)), cookie: (...args) => noted(t.cookie(...args)) };
  before(feed);
  for (step = 0; step < steps && !down.has(looping); step++) {
    const site = sites[step % sites.length];
    const at = T0 + step * SEC;
    feed.visit(site, '/', at);
    ({ 'a.test': onA, 'b.test': onB, 'c.test': onC })[site](feed, at, Math.floor(step / sites.length));
  }
  return trips;
}
const ON_THIRD_VISIT = [{ site: 'a.test', step: 4 }];

const named = (prefix, n) => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
const all = (...parts) => (t, at, visit) => parts.forEach((part) => part(t, at, visit));
// Each of `names` of `site` is set again, and then deleted.
const setAgain = (site, names) => (t, at) => names.forEach((name, i) => {
  t.cookie(site, name, 'set', at + 10 + i);
  t.cookie(site, name, 'deleted', at + 300 + i);
});
const sid = setAgain('a.test', ['sid']);
// `site`'s sid set again and deleted late in the visit, after whatever came `ahead` of it.
const sidAfter = (ahead, site = 'a.test') => all(ahead, (t, at) => { t.cookie(site, 'sid', 'set', at + 400); t.cookie(site, 'sid', 'deleted', at + 401); });
// n cookies of `site` never seen before, each deleted once, from `offset` ms into the visit.
let oneOffs = 0;
const once = (site, n, offset = 600) => (t, at) => {
  for (let i = 0; i < n; i++) { oneOffs += 1; t.cookie(site, `once${oneOffs}`, 'deleted', at + offset + i); }
};
// Two pages of `site`, 10 s apart from `start`: n trackers deleted on the first, and set
// again and deleted on the second, which leaves the window their complete histories.
const twoPages = (site, n, start) => (t) => {
  for (const [page, at] of [['/one', start], ['/two', start + 10 * SEC]]) {
    t.visit(site, page, at);
    setAgain(site, named('tracker', n))(t, at);
  }
};
// The person types t.test's address 10 s before the loop; `lone` cookies are deleted there once.
const typedSite = (lone = 0) => (t) => {
  t.visit('t.test', '/', T0 - 10 * SEC, { transition: 'typed', qualifiers: ['from_address_bar'] });
  once('t.test', lone, 10)(t, T0 - 10 * SEC);
};
// s, t, s by links within a few seconds before the loop, s setting n trackers again on each
// of its pages.
const revisitedS = (n) => (t) => {
  t.visit('s.test', '/one', T0 - 9 * SEC);
  setAgain('s.test', named('tracker', n))(t, T0 - 9 * SEC);
  t.visit('t.test', '/', T0 - 6 * SEC);
  t.visit('s.test', '/two', T0 - 3 * SEC);
  setAgain('s.test', named('tracker', n))(t, T0 - 3 * SEC);
};

test('R2(b) R1-1, R1-3: a loop in which 1 to 200 cookies are set again and deleted on each visit trips on the visit where it trips with 1', () => {
  assert.deepEqual(runLoop({ onA: sid }), ON_THIRD_VISIT);
  for (const n of [1, 2, 16, 17, 24, 25, 26, 30, 60, 100, 200]) {
    assert.deepEqual(runLoop({ onA: setAgain('a.test', named('c', n)) }), ON_THIRD_VISIT, `${n} cookies`);
  }
});

test('R2(b) R1-2: a flood of one-off deletions and sets after the looping cookie, on each visit, does not hide it', () => {
  // After sid: 80 new cookies of a.test deleted once each, 80 others set and never deleted,
  // and 80 new cookies of b.test deleted once each.
  const sets = (t, at) => named(`kept${at}-`, 80).forEach((name, i) => t.cookie('a.test', name, 'set', at + 700 + i));
  assert.deepEqual(runLoop({ onA: all(sid, once('a.test', 80), sets, once('b.test', 80, 800)) }), ON_THIRD_VISIT);
});

test('R2(b) R2-1: two pages of a site whose 15 to 40 trackers are deleted and set again, then a link into the loop', () => {
  for (const n of [15, 16, 18, 19, 25, 40]) {
    assert.deepEqual(runLoop({ before: twoPages('s.test', n, T0 - 20 * SEC), onA: sid }), ON_THIRD_VISIT, `${n} trackers`);
  }
});

test('R2(b) R2-2: 50 and 80 one-off deletions of the other site ahead of the looping cookie, on each visit', () => {
  for (const n of [50, 80]) assert.deepEqual(runLoop({ onA: sidAfter(once('b.test', n, 1)) }), ON_THIRD_VISIT, `${n} one-offs`);
});

test('R2(b) R2-3: the other site sets 16 or 25 trackers again on each of its visits', () => {
  for (const n of [16, 25]) {
    assert.deepEqual(runLoop({ onA: sid, onB: setAgain('b.test', named('tracker', n)) }), ON_THIRD_VISIT, `${n} trackers`);
  }
});

test("R2(b) R3-1: A's two earlier pages with 8 to 15 trackers, a typed commit, then the loop, in which B sets 5 to 25 trackers again", () => {
  for (const m of [8, 10, 12, 15]) {
    for (const nb of [5, 10, 16, 25]) {
      const trips = runLoop({ before: all(twoPages('a.test', m, T0 - 30 * SEC), typedSite()), onA: sid, onB: setAgain('b.test', named('tracker', nb)) });
      assert.deepEqual(trips, ON_THIRD_VISIT, `m = ${m}, nb = ${nb}`);
    }
  }
});

test('R2(b) R3-2: as R3-1, with B deleting 2, 10 or 20 new one-offs on each visit; and with 4 lone deletions on the typed site', () => {
  for (const m of [8, 10, 12, 15]) {
    const before = all(twoPages('a.test', m, T0 - 30 * SEC), typedSite());
    for (const j of [2, 10, 20]) {
      assert.deepEqual(runLoop({ before, onA: sid, onB: once('b.test', j, 10) }), ON_THIRD_VISIT, `m = ${m}, j = ${j}`);
      const trackersToo = all(setAgain('b.test', named('tracker', 10)), once('b.test', j));
      assert.deepEqual(runLoop({ before, onA: sid, onB: trackersToo }), ON_THIRD_VISIT, `m = ${m}, j = ${j}, and B sets 10 trackers again`);
    }
  }
  const lone = all(twoPages('a.test', 15, T0 - 30 * SEC), typedSite(4));
  assert.deepEqual(runLoop({ before: lone, onA: sid }), ON_THIRD_VISIT, 'm = 15, 4 lone deletions on the typed site');
  assert.deepEqual(runLoop({ before: lone, onA: sid, onB: once('b.test', 2, 10) }), ON_THIRD_VISIT, 'the same, and B deletes 2 one-offs');
});

test('R2(b) R3-3: A deletes 30 or 40 cookies once on its first loop visit, ahead of the looping cookie; B sets 10 or 25 trackers again', () => {
  for (const k of [30, 40]) {
    for (const nb of [10, 25]) {
      const onA = sidAfter((t, at, visit) => { if (visit === 0) once('a.test', k, 1)(t, at); });
      assert.deepEqual(runLoop({ onA, onB: setAgain('b.test', named('tracker', nb)) }), ON_THIRD_VISIT, `k = ${k}, nb = ${nb}`);
    }
  }
});

test("R2(b) R3-4: 16 and 40 trackers on A's own two earlier pages, then a commit the person drove, then the loop", () => {
  for (const m of [16, 40]) {
    assert.deepEqual(runLoop({ before: all(twoPages('a.test', m, T0 - 30 * SEC), typedSite()), onA: sid }), ON_THIRD_VISIT, `m = ${m}`);
  }
});

test('R2(b) R3-5: a three-site loop in which B and C each set 5 to 25 trackers again: A trips on its third visit, and neither B nor C before it', () => {
  for (const nb of [5, 16, 25]) {
    const trips = runLoop({ sites: ['a.test', 'b.test', 'c.test'], onA: sid,
      onB: setAgain('b.test', named('tracker', nb)), onC: setAgain('c.test', named('tracker', nb)) });
    assert.deepEqual(trips, [{ site: 'a.test', step: 6 }], `nb = ${nb}`);
  }
});

test('R2(b) R3-6: s, t, s by links, s setting 15 to 40 trackers again on each of its pages, then a link into the loop', () => {
  for (const n of [15, 16, 19, 40]) {
    assert.deepEqual(runLoop({ before: revisitedS(n), onA: sid }), ON_THIRD_VISIT, `${n} trackers`);
  }
});

test('R2(b) R4-1: two pages of a site with 19 to 40 trackers set again, or s, t, s with 40, then a link into a three-site loop in which B and C set 16 or 25 trackers again', () => {
  const befores = [
    ...[19, 25, 40].map((n) => [`two pages of s.test with ${n} trackers`, twoPages('s.test', n, T0 - 20 * SEC)]),
    ['s, t, s with 40 trackers', revisitedS(40)],
  ];
  for (const [label, before] of befores) {
    for (const nb of [16, 25]) {
      const trips = runLoop({ before, sites: ['a.test', 'b.test', 'c.test'], onA: sid,
        onB: setAgain('b.test', named('tracker', nb)), onC: setAgain('c.test', named('tracker', nb)) });
      assert.deepEqual(trips, [{ site: 'a.test', step: 6 }], `${label}, nb = ${nb}`);
    }
  }
});

test('R2(b) R4-2a: R2-2 with the loop starting at B: 50 and 80 one-offs of b.test ahead of the looping cookie on each visit', () => {
  for (const n of [50, 80]) {
    const trips = runLoop({ sites: ['b.test', 'a.test'], onA: sidAfter(once('b.test', n, 1)) });
    assert.deepEqual(trips, [{ site: 'a.test', step: 5 }], `${n} one-offs`);
  }
});

test("R2(b) R4-2b: the looping cookie on B, the loop's second site: 50 and 80 one-offs of a.test ahead of it, on each of A's visits, or once on A's first", () => {
  const sidOnB = setAgain('b.test', ['sid']);
  for (const n of [50, 80]) {
    const cases = [
      ["a.test one-offs ahead of B's sid on each B visit", { onB: sidAfter(once('a.test', n, 1), 'b.test') }],
      ['A deletes its own one-offs on each visit', { onA: once('a.test', n), onB: sidOnB }],
      ["one burst on A's first visit only", { onA: (t, at, visit) => { if (visit === 0) once('a.test', n)(t, at); }, onB: sidOnB }],
    ];
    for (const [label, parts] of cases) {
      assert.deepEqual(runLoop({ ...parts, looping: 'b.test' }), [{ site: 'b.test', step: 5 }], `${label}: ${n}`);
    }
  }
});

test('R2(b) R4-2c: R3-3 mirrored: B deletes 30 or 40 cookies once on its first loop visit, ahead of its looping cookie; A deletes 10 or 20 one-offs on each visit', () => {
  for (const k of [30, 40]) {
    for (const j of [10, 20]) {
      const onB = sidAfter((t, at, visit) => { if (visit === 0) once('b.test', k, 1)(t, at); }, 'b.test');
      assert.deepEqual(runLoop({ onA: once('a.test', j), onB, looping: 'b.test' }), [{ site: 'b.test', step: 5 }], `k = ${k}, j = ${j}`);
    }
  }
});

test('R2(b) R4-3a: the loop A, B, C, B, A, B, C, B, A, in which B and C delete 20 or 30 one-offs on each visit: A trips on its third visit', () => {
  for (const n of [20, 30]) {
    const trips = runLoop({ sites: ['a.test', 'b.test', 'c.test', 'b.test'], onA: sid, onB: once('b.test', n), onC: once('c.test', n) });
    assert.deepEqual(trips, [{ site: 'a.test', step: 8 }], `${n} one-offs`);
  }
});

test('R2(b) R4-3b: the loop A, B, A, C, A, B, A, C, A, B with the looping cookie on B, in which A and C delete 20 or 30 one-offs on each visit: B trips on its third visit', () => {
  for (const n of [20, 30]) {
    const trips = runLoop({ sites: ['a.test', 'b.test', 'a.test', 'c.test'], onA: once('a.test', n), onB: setAgain('b.test', ['sid']),
      onC: once('c.test', n), looping: 'b.test' });
    assert.deepEqual(trips, [{ site: 'b.test', step: 9 }], `${n} one-offs`);
  }
});

test("R2(b) R4-4: s, t, then the loop, every site deleting trackers that are set again: the window keeps at most 3 sites' pools, s's goes first, and A trips on its third visit", () => {
  // 20 trackers make 60 events a site, so each site's pool fills up to its 50.
  const trackers = named('tracker', 20);
  // The loop after `before`: its trips, the sites with a pool each time they changed, and
  // the most cookie events the window held. Every window keeps the bounds.
  const watched = (before) => {
    const windows = [];
    const trips = runLoop({ before, onA: setAgain('a.test', trackers), onB: setAgain('b.test', trackers), watch: (win) => windows.push(win) });
    windows.forEach((win, n) => {
      assert.ok(win.cookies.length <= 3, `at most 3 pools, at event ${n}`);
      assert.ok(win.cookies.every((pool) => pool.events.length <= 50), `at most 50 events in a pool, at event ${n}`);
      assert.ok(eventsOf(win).length <= 150, `at most 150 events in all, at event ${n}`);
    });
    const held = windows.map((win) => win.cookies.map((pool) => pool.site).sort().join(' '));
    return { trips, held: held.filter((sites, n) => n === 0 || sites !== held[n - 1]), most: Math.max(...windows.map((win) => eventsOf(win).length)) };
  };

  // B's first deletion needs a fourth pool, and s.test, visited longest ago, loses its own.
  // A's trip uses up A's.
  const st = watched(all(twoPages('s.test', 20, T0 - 40 * SEC), twoPages('t.test', 20, T0 - 20 * SEC)));
  assert.deepEqual(st.trips, ON_THIRD_VISIT);
  assert.deepEqual(st.held, ['', 's.test', 's.test t.test', 'a.test s.test t.test', 'a.test b.test t.test', 'b.test t.test']);
  assert.equal(st.most, 150, 'three full pools');

  // s, t, s: the pool that goes is that of the site whose last visit is oldest, t.test's,
  // though s.test's pool is the older one.
  const sts = watched((t) => {
    for (const [site, page, at] of [['s.test', '/one', T0 - 30 * SEC], ['t.test', '/', T0 - 20 * SEC], ['s.test', '/two', T0 - 10 * SEC]]) {
      t.visit(site, page, at);
      setAgain(site, trackers)(t, at);
    }
  });
  assert.deepEqual(sts.trips, ON_THIRD_VISIT, 's, t, s');
  assert.deepEqual(sts.held, ['', 's.test', 's.test t.test', 'a.test s.test t.test', 'a.test b.test s.test', 'b.test s.test'], 's, t, s');
});

test('R2(b): the window drops the cookie events that can no longer count', () => {
  const names = (t) => eventsOf(t.win).map((c) => `${c.site} ${c.name} ${c.change}`);
  const t = tab();
  // Of a site the tab has not been to: never kept.
  t.visit('a.test', '/', T0);
  t.cookie('z.test', 'x', 'deleted', T0 + 1);
  assert.deepEqual(names(t), []);
  t.cookie('a.test', 'sid', 'deleted', T0 + 2);
  assert.deepEqual(names(t), ['a.test sid deleted']);
  // From before the first of the site's last three visits: gone at the fourth.
  t.visit('b.test', '/', T0 + SEC);
  t.visit('a.test', '/', T0 + 2 * SEC);
  t.cookie('a.test', 'other', 'deleted', T0 + 2 * SEC + 1);
  t.visit('b.test', '/', T0 + 3 * SEC);
  t.visit('a.test', '/', T0 + 4 * SEC);
  assert.deepEqual(names(t), ['a.test sid deleted', 'a.test other deleted']);
  t.visit('b.test', '/', T0 + 5 * SEC);
  t.visit('a.test', '/', T0 + 6 * SEC);
  assert.deepEqual(names(t), ['a.test other deleted']);
  // From before a commit the person drove: gone with it, the site's own events too.
  t.visit('a.test', '/typed', T0 + 7 * SEC, { transition: 'typed' });
  assert.deepEqual(names(t), []);
  t.cookie('a.test', 'sid', 'deleted', T0 + 7 * SEC + 1);
  assert.deepEqual(names(t), [], 'the driven visit is not one that counts');
  // Over 2 minutes old: gone at the next commit or cookie event.
  t.visit('b.test', '/', T0 + 8 * SEC);
  t.cookie('b.test', 'old', 'deleted', T0 + 8 * SEC + 1);
  t.visit('c.test', '/', T0 + 8 * SEC + 2 * MIN);
  assert.deepEqual(names(t), ['b.test old deleted'], 'exactly 2 minutes after the visit');
  t.visit('d.test', '/', T0 + 8 * SEC + 2 * MIN + 1);
  assert.deepEqual(names(t), []);
});

test('B10: SSO and 3-D Secure chains never trip', () => {
  const chains = {
    sso: 'https://idp.test/oauth2/authorize?client_id=app&response_type=code&redirect_uri=https%3A%2F%2Fa.test%2Fcallback',
    'a listed provider page with no sign-in parameters': 'https://accounts.google.com/ServiceLogin?continue=https://a.test/',
    '3-D Secure': 'https://bank.test/acs?PaReq=eJxVUt1ugjAUfhXC',
    PayPal: 'https://pay.test/checkoutnow?token=EC-1',
  };
  // What each URL is to the two detectors, so the cases test what they say they test.
  assert.equal(A.classifyUrl(chains.sso).isAuth, true);
  const google = chains['a listed provider page with no sign-in parameters'];
  assert.equal(A.classifyUrl(google).isAuth, false);
  assert.deepEqual(plain(L.matchPage(google)), { tier: 'carried' });
  assert.equal(A.isPaymentUrl(chains['3-D Secure']), true);
  assert.equal(A.isPaymentUrl(chains.PayPal), true);

  for (const [label, url] of Object.entries(chains)) {
    const other = new URL(url).hostname.split('.').slice(-2).join('.');
    const urlOf = (site) => (site === other ? url : `https://${site}/`);
    // The same loop and the same cookie as the case that trips, through the sign-in or payment page.
    assert.deepEqual(loop(tab(), ['a.test', other], 4, T0, oscillating('a.test', 'sid'), urlOf), [], label);
    // The control: the same sites with ordinary URLs do trip.
    assert.deepEqual(loop(tab(), ['a.test', other], 2, T0, oscillating('a.test', 'sid')), [R2('a.test')], `${label}: control`);
  }

  // A sign-in page of the looping site itself, committed between two visits to its other pages.
  const t = tab();
  const trips = loop(t, ['a.test', 'b.test'], 4, T0, (x, site, at) => {
    if (site !== 'a.test') return null;
    const own = x.visit('a.test', '/saml/sso', at + 300, { url: 'https://a.test/saml/sso?SAMLRequest=abc' });
    return own || oscillating('a.test', 'sid')(x, site, at);
  });
  assert.equal(A.classifyUrl('https://a.test/saml/sso?SAMLRequest=abc').isAuth, true);
  assert.deepEqual(trips, []);
});

test('E4: the same platform handled on a site 3 times within 60 s trips R3', () => {
  let t = tab();
  assert.equal(t.engineDone('a.test', 'Cookiebot', T0), null);
  assert.equal(t.engineDone('a.test', 'Cookiebot', T0 + 30 * SEC), null);
  assert.deepEqual(t.engineDone('a.test', 'Cookiebot', T0 + 60 * SEC), R3('a.test'), 'the third exactly 60 s after the first');
  // The trip used its evidence: two more are not a new loop, a third is.
  assert.equal(t.engineDone('a.test', 'Cookiebot', T0 + 61 * SEC), null);
  assert.equal(t.engineDone('a.test', 'Cookiebot', T0 + 62 * SEC), null);
  assert.deepEqual(t.engineDone('a.test', 'Cookiebot', T0 + 63 * SEC), R3('a.test'));

  t = tab();
  const late = [T0, T0 + 30 * SEC, T0 + 60 * SEC + 1].map((at) => t.engineDone('a.test', 'Cookiebot', at));
  assert.deepEqual(late, [null, null, null], 'three over 60 s + 1 ms');

  t = tab();
  const platforms = ['Cookiebot', 'Onetrust', 'Cookiebot', 'Onetrust'].map((platform, n) => t.engineDone('a.test', platform, T0 + n * SEC));
  assert.deepEqual(platforms, [null, null, null, null], 'two platforms, twice each');

  t = tab();
  const sites = ['a.test', 'b.test', 'a.test', 'b.test'].map((site, n) => t.engineDone(site, 'Cookiebot', T0 + n * SEC));
  assert.deepEqual(sites, [null, null, null, null], 'two sites, twice each');
});

test('F5: after Turn back on from a reload pause, three more reloads give no pause, a redirect loop still trips', () => {
  // The site's record after its reload pause was turned back on at T0.
  const paused = B.pauseFor(undefined, 'standDown', 'auto-reloads', T0 - MIN, []);
  const record = B.turnedBackOn(deepFreeze(paused.record), 'standDown', 'R1', T0);
  assert.deepEqual(plain(record.standDown), { lastEnd: T0, cool: { R1: T0 + 7 * DAY, R2: null } });
  assert.deepEqual(plain(record.banners), { lastEnd: null, cool: { R3: null, R4: null } });

  const run = (now) => {
    const t = tab({
      cooled: (site, rule) => site === 'a.test' && ({ ...record.standDown.cool, ...record.banners.cool })[rule] > now,
      deletedAt: (site) => (site === 'a.test' ? now : null),
    });
    t.visit('a.test', '/page', now);
    t.acted('a.test', 'engine', now);
    return {
      reloads: tripsOf([1, 2, 3, 4].map((n) => t.reload('a.test', '/page', now + n * SEC))),
      redirect: t.error('a.test', '/page', now + 10 * SEC),
      covered: t.page('page-covered', 'a.test', now + 11 * SEC),
    };
  };
  // Inside the 7 days only R1 is quiet.
  assert.deepEqual(run(T0 + DAY), { reloads: [], redirect: R2('a.test'), covered: R4('a.test', 'auto-page-covered') });
  // After them, R1 is armed again.
  assert.deepEqual(run(T0 + 7 * DAY).reloads, [R1('a.test')]);

  // The same for each other rule: only the one that fired is cooled.
  const cooledOnly = (rule) => tab({ cooled: (site, r) => r === rule, deletedAt: () => T0 });
  let t = cooledOnly('R2');
  assert.equal(t.error('a.test', '/', T0), null);
  assert.deepEqual(loop(t, ['a.test', 'b.test'], 4, T0, oscillating('a.test', 'sid')), []);
  t = cooledOnly('R3');
  assert.deepEqual([0, 1, 2].map((n) => t.engineDone('a.test', 'Cookiebot', T0 + n)), [null, null, null]);
  assert.deepEqual(t.page('page-locked', 'a.test', T0), R4('a.test', 'auto-page-locked'));
  t = cooledOnly('R4');
  assert.equal(t.page('page-covered', 'a.test', T0), null);
  assert.equal(t.page('page-locked', 'a.test', T0), null);
  assert.equal(t.page('page-blank', 'a.test', T0), null);
  assert.deepEqual(tripsOf([0, 1, 2].map((n) => t.engineDone('a.test', 'Cookiebot', T0 + n))), [R3('a.test')]);
});

test('F6: a second trip of the same kind within 30 days gives a pause with no expiry', () => {
  const first = B.pauseFor(undefined, 'standDown', 'auto-reloads', T0, ['sid']);
  assert.deepEqual(plain(first.auto), { reason: 'auto-reloads', since: T0, until: T0 + 7 * DAY });
  assert.equal(first.record.at, T0);

  // It ran out at its until; the other stand-down rule trips 30 days after that, to the millisecond.
  const ended = B.ended(deepFreeze(first.record), 'standDown', T0 + 7 * DAY);
  assert.equal(ended.standDown.lastEnd, T0 + 7 * DAY);
  assert.equal(ended.at, T0 + 7 * DAY, "the record's last change");
  const second = B.pauseFor(deepFreeze(ended), 'standDown', 'auto-redirect-loop', T0 + 37 * DAY, []);
  assert.deepEqual(plain(second.auto), { reason: 'auto-redirect-loop', since: T0 + 37 * DAY, until: null, repeat: true });
  assert.equal(second.record.at, T0 + 37 * DAY);

  // One millisecond later it is a first strike again.
  const late = B.pauseFor(ended, 'standDown', 'auto-redirect-loop', T0 + 37 * DAY + 1, []);
  assert.deepEqual(plain(late.auto), { reason: 'auto-redirect-loop', since: T0 + 37 * DAY + 1, until: T0 + 44 * DAY + 1 });

  // A pause the person turned back on counts as ended then.
  const turned = B.turnedBackOn(first.record, 'standDown', 'R1', T0 + DAY);
  assert.equal(B.pauseFor(turned, 'standDown', 'auto-redirect-loop', T0 + 2 * DAY, []).auto.repeat, true);

  // ended never moves the record's last change back.
  assert.equal(B.ended(second.record, 'standDown', T0).at, T0 + 37 * DAY);
});

test('F6: a banner loop after an expired reload pause is a first strike of its own kind and lasts 7 days', () => {
  const reloads = B.pauseFor(undefined, 'standDown', 'auto-reloads', T0, []);
  const ended = B.ended(reloads.record, 'standDown', T0 + 7 * DAY);
  const banners = B.pauseFor(deepFreeze(ended), 'banners', 'auto-banner-loop', T0 + 8 * DAY, ['sid']);
  assert.deepEqual(plain(banners.auto), { reason: 'auto-banner-loop', since: T0 + 8 * DAY, until: T0 + 15 * DAY });
  assert.deepEqual(plain(banners.record), {
    at: T0 + 8 * DAY,
    standDown: { lastEnd: T0 + 7 * DAY, cool: { R1: null, R2: null } },
    banners: { lastEnd: null, cool: { R3: null, R4: null } },
  });
  // And the other way round: a covered page that ended does not make a reload pause a repeat.
  const covered = B.ended(B.pauseFor(undefined, 'banners', 'auto-page-covered', T0, []).record, 'banners', T0 + 7 * DAY);
  assert.deepEqual(plain(B.pauseFor(covered, 'standDown', 'auto-reloads', T0 + 8 * DAY, []).auto),
    { reason: 'auto-reloads', since: T0 + 8 * DAY, until: T0 + 15 * DAY });
});

test('names: a first trip stores none; a repeat stores at most 10; turnedBackOn drops them', () => {
  const names = Array.from({ length: 14 }, (_, n) => `cookie${n}`);
  const first = B.pauseFor(undefined, 'standDown', 'auto-redirect-loop', T0, names);
  assert.equal('names' in first.record, false);

  const ended = B.ended(first.record, 'standDown', T0 + 7 * DAY);
  const repeat = B.pauseFor(deepFreeze(ended), 'standDown', 'auto-redirect-loop', T0 + 8 * DAY, deepFreeze([...names, 'cookie0']));
  assert.deepEqual(plain(repeat.record.names), names.slice(0, 10));

  // A name is kept short, and once: a cookie's name can be 4 KB.
  const long = B.pauseFor(ended, 'standDown', 'auto-redirect-loop', T0 + 8 * DAY, ['x'.repeat(5000), 'sid', 'sid']);
  assert.deepEqual(plain(long.record.names), ['x'.repeat(128), 'sid']);
  // A repeat with no names (a sign-in was near, PC28) stores none.
  assert.equal('names' in B.pauseFor(ended, 'standDown', 'auto-redirect-loop', T0 + 8 * DAY, []).record, false);

  // A first strike of the other kind leaves the names of the mark alone.
  const other = B.pauseFor(deepFreeze(repeat.record), 'banners', 'auto-banner-loop', T0 + 9 * DAY, ['other']);
  assert.deepEqual(plain(other.record.names), names.slice(0, 10));

  const turned = B.turnedBackOn(deepFreeze(repeat.record), 'standDown', 'R2', T0 + 9 * DAY);
  assert.equal('names' in turned, false);
  assert.deepEqual(plain(turned), {
    at: T0 + 9 * DAY,
    standDown: { lastEnd: T0 + 9 * DAY, cool: { R1: null, R2: T0 + 16 * DAY } },
    banners: { lastEnd: null, cool: { R3: null, R4: null } },
  });
});

test('G6: events for a site already stood down are ignored by R1 and R2', () => {
  let paused = true;
  const t = tab({
    stoodDown: (site, kind) => paused && site === 'a.test' && kind === 'standDown',
    deletedAt: (site) => (site === 'a.test' ? T0 : null),
  });
  t.visit('a.test', '/page', T0);
  t.acted('a.test', 'engine', T0);
  assert.deepEqual([1, 2, 3, 4].map((n) => t.reload('a.test', '/page', T0 + n * SEC)), [null, null, null, null]);
  // Ignored, not kept for later: once the pause is over, one more reload is the first of three.
  paused = false;
  assert.equal(t.reload('a.test', '/page', T0 + 5 * SEC), null);
  assert.equal(t.reload('a.test', '/page', T0 + 6 * SEC), null);
  assert.deepEqual(t.reload('a.test', '/page', T0 + 7 * SEC), R1('a.test'));

  paused = true;
  assert.equal(t.error('a.test', '/page', T0 + 8 * SEC), null);
  assert.deepEqual(loop(t, ['a.test', 'b.test'], 4, T0 + 9 * SEC, oscillating('a.test', 'sid')), []);
  // The other site of the loop is not stood down: its own cookie still counts.
  assert.deepEqual(loop(t, ['a.test', 'b.test'], 3, T0 + 20 * SEC, oscillating('b.test', 'sid')), [R2('b.test')]);

  // The banner rules ignore a site whose banner handling is already off, and only those.
  const off = tab({ stoodDown: (site, kind) => site === 'a.test' && kind === 'banners', deletedAt: () => T0 });
  assert.deepEqual([0, 1, 2, 3].map((n) => off.engineDone('a.test', 'Cookiebot', T0 + n)), [null, null, null, null]);
  for (const type of ['page-covered', 'page-locked', 'page-blank']) assert.equal(off.page(type, 'a.test', T0), null, type);
  assert.deepEqual(off.error('a.test', '/', T0 + SEC), R2('a.test'));
});

test('D7: a local site never trips', () => {
  const t = tab({ local: (site) => site === 'localhost', deletedAt: () => T0 });
  t.visit('localhost', '/app', T0);
  t.acted('localhost', 'engine', T0);
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => t.reload('localhost', '/app', T0 + n * SEC)), [null, null, null, null, null]);
  assert.equal(t.error('localhost', '/app', T0 + 6 * SEC), null);
  assert.deepEqual(loop(t, ['localhost', 'b.test'], 4, T0 + 7 * SEC, oscillating('localhost', 'sid')), []);
  assert.deepEqual([0, 1, 2].map((n) => t.engineDone('localhost', 'Cookiebot', T0 + 20 * SEC + n)), [null, null, null]);
  for (const type of ['page-covered', 'page-locked', 'page-blank']) assert.equal(t.page(type, 'localhost', T0 + 21 * SEC), null, type);
  // A page that is not a web page has no site, and never trips either.
  for (const type of ['page-covered', 'engine-done', 'error', 'cookie', 'acted', 'commit', 'loaded']) {
    assert.equal(t.send({ type, site: null, at: T0 + 22 * SEC, error: REDIRECT_LIMIT }), null, type);
  }
});

test('page-blank trips R4 as auto-page-covered', () => {
  assert.deepEqual(tab().page('page-blank', 'a.test', T0), R4('a.test', 'auto-page-covered'));
  assert.deepEqual(tab().page('page-covered', 'a.test', T0), R4('a.test', 'auto-page-covered'));
  assert.deepEqual(tab().page('page-locked', 'a.test', T0), R4('a.test', 'auto-page-locked'));
  // An event the rules do not know changes nothing.
  const t = tab();
  const before = t.win;
  assert.equal(t.send({ type: 'page-fine', site: 'a.test', at: T0 }), null);
  assert.deepEqual(t.win, before);
});

const autoPause = (reason, since, until) => (until === null ? { reason, since, until, repeat: true } : { reason, since, until });

test('sweep drops expired automatic pauses and calls ended with their until; it keeps open-ended ones and those an open tab relies on', () => {
  const now = T0 + 20 * DAY;
  const rec = (at) => B.pauseFor(undefined, 'standDown', 'auto-reloads', at, []).record;
  const state = deepFreeze({
    autoPauses: {
      'expired.test': { standDown: autoPause('auto-reloads', T0, T0 + 7 * DAY) },
      'both.test': { standDown: autoPause('auto-reloads', T0, T0 + 7 * DAY), banners: autoPause('auto-banner-loop', T0 + 15 * DAY, T0 + 22 * DAY) },
      'open.test': { standDown: autoPause('auto-redirect-loop', T0, null) },
      'relied.test': { banners: autoPause('auto-page-covered', T0 + 1 * DAY, T0 + 8 * DAY) },
      'now.test': { banners: autoPause('auto-page-covered', now - 7 * DAY, now) },
      // Phase 1's shape reads as a banners pause (PC12).
      'phase1.test': { kind: 'banner', reason: 'auto-page-locked', since: T0, until: T0 + 7 * DAY },
      'phase1-live.test': { kind: 'banner', reason: 'auto-page-locked', since: T0 + 18 * DAY, until: T0 + 25 * DAY },
    },
    records: {
      'expired.test': plain(rec(T0)),
      'both.test': plain(rec(T0)),
      'open.test': plain(rec(T0)),
    },
  });
  const asked = [];
  const relied = (site, until) => { asked.push([site, until]); return site === 'relied.test'; };
  const swept = plain(B.sweep(state, now, relied));

  assert.deepEqual(swept.autoPauses, {
    'both.test': { banners: autoPause('auto-banner-loop', T0 + 15 * DAY, T0 + 22 * DAY) },
    'open.test': { standDown: autoPause('auto-redirect-loop', T0, null) },
    'relied.test': { banners: autoPause('auto-page-covered', T0 + 1 * DAY, T0 + 8 * DAY) },
    'phase1-live.test': { banners: { kind: 'banner', reason: 'auto-page-locked', since: T0 + 18 * DAY, until: T0 + 25 * DAY } },
  });
  // Only pauses whose until has come are asked about, each with its until.
  assert.deepEqual(asked.sort(), [['both.test', T0 + 7 * DAY], ['expired.test', T0 + 7 * DAY], ['now.test', now],
    ['phase1.test', T0 + 7 * DAY], ['relied.test', T0 + 8 * DAY]].sort());

  // ended, with the pause's until: the strike window starts when the pause ran out, not at the sweep.
  assert.equal(swept.records['expired.test'].standDown.lastEnd, T0 + 7 * DAY);
  assert.equal(swept.records['expired.test'].at, T0 + 7 * DAY);
  assert.equal(swept.records['both.test'].standDown.lastEnd, T0 + 7 * DAY);
  assert.equal(swept.records['both.test'].banners.lastEnd, null);
  assert.equal(swept.records['now.test'].banners.lastEnd, now);
  assert.equal(swept.records['phase1.test'].banners.lastEnd, T0 + 7 * DAY, 'a site with no record yet gets one');
  assert.equal(swept.records['open.test'].standDown.lastEnd, null);
  assert.equal('relied.test' in swept.records, false);
  // A second trip of the swept site within 30 days of that end is a repeat.
  assert.equal(B.pauseFor(swept.records['expired.test'], 'standDown', 'auto-reloads', now, []).auto.repeat, true);

  // Nothing to sweep: empty and missing inputs.
  assert.deepEqual(plain(B.sweep({ records: {}, autoPauses: {} }, now, () => false)), { records: {}, autoPauses: {} });
  assert.deepEqual(plain(B.sweep({}, now)), { records: {}, autoPauses: {} });
});

test('sweep drops sites with no record in the last 30 days, and past 500 sites the least recently changed', () => {
  const now = T0 + 100 * DAY;
  const at = (when) => ({ at: when, standDown: { lastEnd: when, cool: { R1: null, R2: null } }, banners: { lastEnd: null, cool: { R3: null, R4: null } } });
  const swept = plain(B.sweep(deepFreeze({
    autoPauses: {
      'marked.test': { standDown: autoPause('auto-reloads', now - 60 * DAY, null) },
      'ending.test': { standDown: autoPause('auto-reloads', now - 60 * DAY, now - 53 * DAY) },
    },
    records: {
      'old.test': at(now - 30 * DAY - 1),
      'edge.test': at(now - 30 * DAY),
      'fresh.test': at(now - DAY),
      // Still paused with no expiry: its record, names included, stays while the site is marked.
      'marked.test': { ...at(now - 60 * DAY), names: ['sid'] },
      // Its pause ran out 53 days ago, and nothing since.
      'ending.test': at(now - 60 * DAY),
    },
  }), now, () => false));
  assert.deepEqual(Object.keys(swept.records).sort(), ['edge.test', 'fresh.test', 'marked.test']);
  assert.deepEqual(swept.records['marked.test'].names, ['sid']);
  assert.deepEqual(swept.autoPauses, { 'marked.test': { standDown: autoPause('auto-reloads', now - 60 * DAY, null) } });

  // 600 records, changed one a second: the 500 changed last stay.
  const many = {};
  for (let n = 0; n < 600; n++) many[`site${n}.test`] = at(now - DAY + ((n * 7) % 600) * SEC);
  const capped = plain(B.sweep(deepFreeze({ records: many, autoPauses: {} }), now, () => false)).records;
  assert.equal(Object.keys(capped).length, 500);
  const kept = Object.values(capped).map((record) => record.at);
  assert.equal(Math.min(...kept), now - DAY + 100 * SEC);
  for (const [site, record] of Object.entries(many)) assert.equal(site in capped, record.at >= now - DAY + 100 * SEC, site);
});

test('a tab window stays bounded: 10 000 events keep at most 10 commits, 50 cookie events of each of 3 sites (150 in all), 10 engine results, and acted from the last 2 minutes', () => {
  assert.deepEqual(plain(B.emptyTab()), { reloads: [], chain: [], cookies: [], engine: [], acted: {}, loaded: false });

  // Nothing trips (every rule is cooled), so nothing is used up: the caps alone bound it.
  const t = tab({ cooled: () => true, deletedAt: () => T0 });
  const big = 'x'.repeat(5000);
  let at = T0;
  let largest = 0;
  // The most seen of: reloads, chain entries, pools, events in one pool, cookie events in
  // all, engine results.
  let fullest = [0, 0, 0, 0, 0, 0];
  // After every cookie event, not only between rounds: at most 3 pools, at most 50 events in
  // a pool, at most 150 in all.
  const cookie = (n, ...args) => {
    t.cookie(...args);
    const sizes = t.raw.cookies.map((pool) => pool.events.length);
    assert.ok(sizes.length <= 3 && sizes.every((size) => size <= 50) && sizes.reduce((sum, size) => sum + size, 0) <= 150,
      `cookie events after a cookie event at event ${n}: ${sizes}`);
  };
  for (let n = 0; n < 10000; n++) {
    at += 150;
    const site = `site${n % 37}.test`;
    const path = `/p${n % 23}/${big}`;
    switch (n % 6) {
      case 0: t.visit(site, path, at); break;
      case 1: t.reload(site, path, at); break;
      case 2: t.acted(site, n % 4 ? 'engine' : 'deletion', at); break;
      // Thirty cookies of the page just reloaded are deleted, then set again: only the
      // cookies of a site the tab went through are kept at all, and each such site's 60
      // events fill its pool.
      case 3: for (let k = 0; k < 30; k++) cookie(n, `site${(n - 2) % 37}.test`, `name${(n + k) % 91}${big}`, 'deleted', at); break;
      case 4: for (let k = 0; k < 30; k++) cookie(n, `site${(n - 3) % 37}.test`, `name${(n - 1 + k) % 91}${big}`, 'set', at); break;
      default: t.engineDone(site, `platform${n % 13}`, at);
    }
    const win = t.win;
    const pools = win.cookies.map((pool) => pool.events.length);
    const cookieEvents = pools.reduce((sum, size) => sum + size, 0);
    assert.ok(win.reloads.length <= 10 && win.chain.length <= 10 && win.engine.length <= 10, `sizes at event ${n}`);
    assert.ok(pools.length <= 3 && pools.every((size) => size <= 50) && cookieEvents <= 150, `cookie events at event ${n}: ${pools}`);
    assert.equal(new Set(win.cookies.map((pool) => pool.site)).size, pools.length, `one pool a site, at event ${n}`);
    assert.ok(Object.keys(win.acted).length <= 10, `acted sites at event ${n}`);
    for (const then of Object.values(win.acted)) assert.ok(at - then <= 2 * MIN, `acted age at event ${n}`);
    largest = Math.max(largest, JSON.stringify(win).length);
    const sizes = [win.reloads.length, win.chain.length, pools.length, Math.max(0, ...pools), cookieEvents, win.engine.length];
    fullest = sizes.map((size, i) => Math.max(fullest[i], size));
  }
  assert.deepEqual(fullest, [10, 10, 3, 50, 150, 10], 'each list filled up');
  assert.ok(eventsOf(t.win).length >= 120, 'and the cookie events stay near their cap');
  // 5 000-character names and paths are cut, so the whole window stays small: at worst 150
  // cookie events with 128-character names, and 10 reload keys of 256 characters.
  assert.ok(largest < 35000, `the window reached ${largest} characters`);

  // An action leaves the window once it is over 2 minutes old, whatever event comes next.
  const quiet = tab();
  quiet.acted('a.test', 'engine', T0);
  quiet.loaded('b.test', '/', T0 + 2 * MIN);
  assert.deepEqual(quiet.win.acted, { 'a.test': T0 });
  quiet.loaded('b.test', '/', T0 + 2 * MIN + 1);
  assert.deepEqual(quiet.win.acted, {});

  // A site that sets the same cookies over and over fills nothing: a set is kept only after
  // a deletion of that cookie, and each cookie keeps its last three events.
  const busy = tab();
  busy.visit('a.test', '/', T0);
  for (let n = 0; n < 500; n++) busy.cookie('a.test', `c${n % 60}`, 'set', T0 + n);
  assert.equal(busy.win.cookies.length, 0);
  for (let n = 0; n < 500; n++) busy.cookie('a.test', 'sid', n % 2 ? 'set' : 'deleted', T0 + SEC + n);
  assert.deepEqual(eventsOf(busy.win).map((c) => c.change), ['set', 'deleted', 'set']);
});
