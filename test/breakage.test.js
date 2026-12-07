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

// The loop A, B, A, B, A, B, A, a commit a second. `onA(t, at, visit)` is what happens to
// a.test's cookies on each visit to A. Returns the index of the commit or visit that
// tripped a.test (0, 2, 4 or 6 for A's visits), or null.
function loopOnA(onA, t = tab()) {
  for (let step = 0; step < 7; step++) {
    const site = step % 2 ? 'b.test' : 'a.test';
    const at = T0 + step * SEC;
    const trips = [t.visit(site, '/', at)];
    if (site === 'a.test') trips.push(...onA(t, at, step / 2));
    const tripped = tripsOf(trips);
    if (tripped.length) { assert.deepEqual(tripped, [R2('a.test')]); return step; }
  }
  return null;
}
// n cookies of a.test, each set again and deleted, one after another.
const setAndDeleted = (n) => (t, at) => Array.from({ length: n }, (_, i) => i).flatMap((i) => [
  t.cookie('a.test', `c${i}`, 'set', at + 10 + i), t.cookie('a.test', `c${i}`, 'deleted', at + 100 + i)]);

test('R2(b): a cycle in which 25 or more cookies are deleted and set again on each visit still trips', () => {
  for (const n of [24, 25, 26, 30, 60, 200]) assert.notEqual(loopOnA(setAndDeleted(n)), null, `${n} cookies`);
});

test('R2(b): with 30 cookies looping, the trip comes on the visit where it comes with 1', () => {
  const one = loopOnA(setAndDeleted(1));
  assert.equal(one, 4, "A's third visit");
  for (const n of [2, 16, 17, 30, 100]) assert.equal(loopOnA(setAndDeleted(n)), one, `${n} cookies`);
});

test('R2(b): a flood of one-off deletions and sets after the looping cookie, on each visit, does not hide the cookie that keeps being deleted and set again', () => {
  // On each visit: sid is set again and deleted, then 80 cookies never seen before are
  // deleted once each, and 80 others are set and never deleted. The same on B, of its own.
  let serial = 0;
  const flooded = (t, at) => {
    const trips = [t.cookie('a.test', 'sid', 'set', at + 10), t.cookie('a.test', 'sid', 'deleted', at + 20)];
    for (let i = 0; i < 80; i++) {
      serial += 1;
      trips.push(t.cookie('a.test', `once${serial}`, 'deleted', at + 100 + i));
      trips.push(t.cookie('a.test', `kept${serial}`, 'set', at + 100 + i));
      trips.push(t.cookie('b.test', `once${serial}`, 'deleted', at + 100 + i));
    }
    return trips;
  };
  assert.equal(loopOnA(flooded), 4, "A's third visit, as with no flood");
});

test('R2(b): two pages of a site whose 16 or more trackers are deleted and set again, then a link into a loop: the loop trips on the third visit', () => {
  for (const n of [15, 16, 18, 19, 25, 40]) {
    const t = tab();
    // Two pages of s.test, 10 s apart: each tracker is deleted on the first, and set again and
    // deleted on the second, so the window is full of complete histories of a site in no cycle.
    for (const [page, at] of [['/one', T0 - 20 * SEC], ['/two', T0 - 10 * SEC]]) {
      t.visit('s.test', page, at);
      for (let i = 0; i < n; i++) {
        t.cookie('s.test', `tracker${i}`, 'set', at + 10 + i);
        t.cookie('s.test', `tracker${i}`, 'deleted', at + 100 + i);
      }
    }
    assert.equal(loopOnA(setAndDeleted(1), t), 4, `${n} trackers`);
  }
});

test('R2(b): 50 one-off deletions of the other site ahead of the looping cookie, on each visit, do not hide it', () => {
  for (const flood of [50, 80]) {
    let serial = 0;
    const behind = (t, at) => {
      const trips = [];
      for (let i = 0; i < flood; i++) { serial += 1; trips.push(t.cookie('b.test', `once${serial}`, 'deleted', at + 10 + i)); }
      return [...trips, t.cookie('a.test', 'sid', 'set', at + 200), t.cookie('a.test', 'sid', 'deleted', at + 201)];
    };
    assert.equal(loopOnA(behind), 4, `${flood} one-offs`);
  }
  // The other site setting its own trackers again on each of its visits does not hide it either.
  for (const n of [16, 25]) {
    const t = tab();
    const trips = [];
    for (let step = 0; step < 7 && tripsOf(trips).length === 0; step++) {
      const site = step % 2 ? 'b.test' : 'a.test';
      const at = T0 + step * SEC;
      trips.push(t.visit(site, '/', at));
      const names = site === 'a.test' ? ['sid'] : Array.from({ length: n }, (_, i) => `tracker${i}`);
      for (const name of names) trips.push(t.cookie(site, name, 'set', at + 10), t.cookie(site, name, 'deleted', at + 100));
      if (tripsOf(trips).length) assert.equal(step, 4, `${n} trackers on b.test`);
    }
    assert.deepEqual(tripsOf(trips), [R2('a.test')], `${n} trackers on b.test`);
  }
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

test('a tab window stays bounded: 10 000 events keep at most 10 commits, 50 cookie events, 10 engine results, and acted from the last 2 minutes', () => {
  assert.deepEqual(plain(B.emptyTab()), { reloads: [], chain: [], cookies: [], engine: [], acted: {}, loaded: false });

  // Nothing trips (every rule is cooled), so nothing is used up: the caps alone bound it.
  const t = tab({ cooled: () => true, deletedAt: () => T0 });
  const big = 'x'.repeat(5000);
  let at = T0;
  let largest = 0;
  for (let n = 0; n < 10000; n++) {
    at += 150;
    const site = `site${n % 37}.test`;
    const path = `/p${n % 23}/${big}`;
    switch (n % 6) {
      case 0: t.visit(site, path, at); break;
      case 1: t.reload(site, path, at); break;
      case 2: t.acted(site, n % 4 ? 'engine' : 'deletion', at); break;
      case 3: t.cookie(site, `name${n % 91}${big}`, 'deleted', at); break;
      case 4: t.cookie(site, `name${(n - 1) % 91}${big}`, 'set', at); break;
      default: t.engineDone(site, `platform${n % 13}`, at);
    }
    const win = t.win;
    assert.ok(win.reloads.length <= 10 && win.chain.length <= 10 && win.cookies.length <= 50 && win.engine.length <= 10, `sizes at event ${n}`);
    assert.ok(Object.keys(win.acted).length <= 10, `acted sites at event ${n}`);
    for (const then of Object.values(win.acted)) assert.ok(at - then <= 2 * MIN, `acted age at event ${n}`);
    largest = Math.max(largest, JSON.stringify(win).length);
  }
  const win = t.win;
  assert.deepEqual([win.reloads.length, win.chain.length, win.cookies.length, win.engine.length], [10, 10, 50, 10], 'each list filled up');
  // 5 000-character names and paths are cut, so the whole window stays small.
  assert.ok(largest < 20000, `the window reached ${largest} characters`);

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
  assert.deepEqual(busy.win.cookies.map((c) => c.change), ['set', 'deleted', 'set']);
});
