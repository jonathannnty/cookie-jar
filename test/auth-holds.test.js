// Sign-in hold rules (story B12's unit check `auth-holds`, spec 5.6): which sites are held
// still while someone signs in, and for how long. CookieJarHolds is one pure state machine:
// every function takes the state and `now`, so these tests move time by passing it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/load.js';

const H = loadScripts(['utils/auth-holds.js'], {}, ['CookieJarHolds']).CookieJarHolds;

const SEC = 1000;
const MIN = 60 * SEC;
const T0 = 1_800_000_000_000;

// Values are built in the vm context; this brings them into this realm for deepEqual, and
// fails on anything storage.session could not keep.
const plain = (value) => JSON.parse(JSON.stringify(value));
const SIGN_IN = { isAuth: true, signals: ['path'], relatedSites: [] };
const ORDINARY = { isAuth: false, signals: [], relatedSites: [] };

// A run of signals against one state. Each call returns the sites that signal held.
function machine(suppress = {}) {
  let state = H.empty();
  const step = (result) => {
    state = result.state;
    return plain(result.held);
  };
  return {
    get state() { return plain(state); },
    commit: (tabId, site, now, auth = ORDINARY, transition = 'link', qualifiers = []) =>
      step(H.onTopCommit(state, { tabId, site, auth, transition, qualifiers }, now, suppress)),
    submit: (tabId, site, now, { activated = false, authFields = [] } = {}) =>
      step(H.onLoginSubmit(state, { tabId, site, activated, authFields }, now, suppress)),
    authForm: (tabId, site, now) => step(H.onAuthForm(state, { tabId, site }, now)),
    popup: (tabId, sourceTabId, sourceSite, now) => step(H.onPopupCreated(state, { tabId, sourceTabId, sourceSite }, now)),
    evidence: (tabId, now) => step(H.onPopupEvidence(state, { tabId }, now, suppress)),
    dropTab: (tabId) => { state = H.dropTab(state, tabId); },
    clearSite: (site) => { state = H.clearSite(state, site); },
    sweep: (now) => { state = H.sweep(state, now); },
    live: (now) => plain(H.liveHolds(state, now)),
  };
}

test('the constants are the plan\'s', () => {
  assert.deepEqual(
    plain({
      HOLD_MS: H.HOLD_MS, CAP_MS: H.CAP_MS, RETURN_MS: H.RETURN_MS, RELATED_MS: H.RELATED_MS,
      POPUP_PROVISIONAL_MS: H.POPUP_PROVISIONAL_MS, POPUP_EVIDENCE_MS: H.POPUP_EVIDENCE_MS, POPUP_CAP_MS: H.POPUP_CAP_MS,
      AUTH_FORM_MS: H.AUTH_FORM_MS, SUBMIT_MS: H.SUBMIT_MS, BUDGET: H.BUDGET, BUDGET_MS: H.BUDGET_MS, SUPPRESS_MS: H.SUPPRESS_MS,
    }),
    {
      HOLD_MS: 15 * MIN, CAP_MS: 60 * MIN, RETURN_MS: 15 * MIN, RELATED_MS: 15 * MIN,
      POPUP_PROVISIONAL_MS: 2 * MIN, POPUP_EVIDENCE_MS: 15 * MIN, POPUP_CAP_MS: 30 * MIN,
      AUTH_FORM_MS: 5 * MIN, SUBMIT_MS: 10 * SEC, BUDGET: 4, BUDGET_MS: 10 * MIN, SUPPRESS_MS: 60 * MIN,
    });
  assert.deepEqual(plain(H.empty()), { holds: {}, tabs: {}, popups: {} });
});

test('a sign-in URL committed in the top frame holds its site 15 min, sliding, never past 60 min', () => {
  const m = machine();
  assert.deepEqual(m.commit(1, 'idp.test', T0, SIGN_IN), ['idp.test']);
  assert.deepEqual(m.state.holds, { 'idp.test': { kind: 'signin', since: T0, until: T0 + 15 * MIN, cap: T0 + 60 * MIN } });
  assert.deepEqual(m.live(T0 + 15 * MIN - 1), { 'idp.test': { until: T0 + 15 * MIN } });
  assert.deepEqual(m.live(T0 + 15 * MIN), {}, 'the hold is over at its end time');

  // Sliding: a new signal for a held site only extends it; `since` and `cap` stay.
  const again = machine();
  again.commit(1, 'idp.test', T0, SIGN_IN);
  assert.deepEqual(again.commit(1, 'idp.test', T0 + 10 * MIN, SIGN_IN), ['idp.test']);
  assert.deepEqual(again.state.holds['idp.test'], { kind: 'signin', since: T0, until: T0 + 25 * MIN, cap: T0 + 60 * MIN });

  // A page that keeps renewing: the hold ends 60 min after it started at the latest.
  for (let minute = 20; minute < 60; minute += 10) again.commit(1, 'idp.test', T0 + minute * MIN, SIGN_IN);
  assert.equal(again.state.holds['idp.test'].until, T0 + 60 * MIN);
  assert.deepEqual(again.commit(1, 'idp.test', T0 + 55 * MIN, SIGN_IN), [], 'at the cap, nothing is extended');
  assert.deepEqual(again.live(T0 + 60 * MIN), {});
  // Once it has ended at its cap, a new signal does not start a new hold at once (the tests below).
  assert.deepEqual(again.commit(1, 'idp.test', T0 + 61 * MIN, SIGN_IN), []);
  assert.deepEqual(again.live(T0 + 61 * MIN), {});

  // An ordinary URL holds nothing, and a page that is not a web page is no commit at all.
  const none = machine();
  assert.deepEqual(none.commit(1, 'shop.test', T0), []);
  assert.deepEqual(none.commit(1, null, T0, SIGN_IN), []);
  assert.deepEqual(none.state.holds, {});
});

test('a page that signals every 10 s for 180 min is held 60 min at a time, with 15 min unheld after each', () => {
  // A scripted requestSubmit() on a form with hidden code and state inputs: no activation needed.
  let state = H.empty();
  const runs = [];
  for (let tick = 0; tick <= 180 * 6; tick++) {
    const now = T0 + tick * 10 * SEC;
    state = H.onLoginSubmit(state, { tabId: 1, site: 'news.test', activated: false, authFields: ['code', 'state'] }, now, {}).state;
    const held = Object.hasOwn(plain(H.liveHolds(state, now)), 'news.test');
    const last = runs[runs.length - 1];
    if (last && last.held === held) last.ticks++;
    else runs.push({ held, ticks: 1 });
  }
  // In 10-second ticks: 60 min held, 15 min unheld, twice over, then the rest of a third hold.
  assert.deepEqual(runs, [
    { held: true, ticks: 360 }, { held: false, ticks: 90 },
    { held: true, ticks: 360 }, { held: false, ticks: 90 },
    { held: true, ticks: 181 },
  ]);
  assert.deepEqual(plain(state.holds['news.test']), { kind: 'signin', since: T0 + 150 * MIN, until: T0 + 195 * MIN, cap: T0 + 210 * MIN });
  assert.deepEqual(plain(state.tabs[1].added), [], 'three new holds in three hours: the budget never binds');
});

test('an ended hold is remembered 15 min: a signal resumes it under its old cap, and a new hold starts only after that', () => {
  // A signal every 16 minutes lets each hold end a minute before the next: still one hold, one cap.
  const m = machine();
  for (const minute of [0, 16, 32, 48]) {
    assert.deepEqual(m.live(T0 + minute * MIN), {});
    assert.deepEqual(m.commit(1, 'idp.test', T0 + minute * MIN, SIGN_IN), ['idp.test']);
    assert.equal(m.state.holds['idp.test'].since, T0);
  }
  assert.deepEqual(m.state.holds['idp.test'], { kind: 'signin', since: T0, until: T0 + 60 * MIN, cap: T0 + 60 * MIN });
  assert.deepEqual(m.state.tabs[1].added, [], 'resuming is no new hold: only the first one spent budget, 10 min ago and more');
  // Past the cap it is refused, and a refused signal neither moves the end nor stretches the memory.
  assert.deepEqual(m.commit(1, 'idp.test', T0 + 64 * MIN, SIGN_IN), []);
  assert.deepEqual(m.submit(1, 'idp.test', T0 + 70 * MIN, { activated: true }), []);
  assert.deepEqual(m.commit(1, 'idp.test', T0 + 75 * MIN - 1, SIGN_IN), []);
  assert.deepEqual(m.state.holds['idp.test'], { kind: 'signin', since: T0, until: T0 + 60 * MIN, cap: T0 + 60 * MIN });
  assert.deepEqual(m.live(T0 + 75 * MIN - 1), {}, 'a remembered hold is no hold');
  // 15 minutes after the cap, a new hold can start.
  assert.deepEqual(m.commit(1, 'idp.test', T0 + 75 * MIN, SIGN_IN), ['idp.test']);
  assert.deepEqual(m.state.holds['idp.test'], { kind: 'signin', since: T0 + 75 * MIN, until: T0 + 90 * MIN, cap: T0 + 135 * MIN });

  // Resuming spends no budget, even from a tab with none left; a new hold would.
  const full = machine();
  full.commit(2, 'idp.test', T0, SIGN_IN);
  for (const site of ['a.test', 'b.test', 'c.test', 'd.test']) full.commit(1, site, T0 + 14 * MIN, SIGN_IN);
  assert.deepEqual(full.commit(1, 'e.test', T0 + 16 * MIN, SIGN_IN), []);
  assert.deepEqual(full.commit(1, 'idp.test', T0 + 16 * MIN, SIGN_IN), ['idp.test']);
  assert.deepEqual(full.state.holds['idp.test'], { kind: 'signin', since: T0, until: T0 + 31 * MIN, cap: T0 + 60 * MIN });
  assert.equal(full.state.tabs[1].added.length, 4);

  // A single 15-minute hold, then a sign-in 40 minutes after it ended: a new hold, with a new start.
  const later = machine();
  later.commit(1, 'idp.test', T0, SIGN_IN);
  assert.deepEqual(later.commit(1, 'idp.test', T0 + 55 * MIN, SIGN_IN), ['idp.test']);
  assert.deepEqual(later.state.holds['idp.test'], { kind: 'signin', since: T0 + 55 * MIN, until: T0 + 70 * MIN, cap: T0 + 115 * MIN });

  // A remembered popup hold is upgraded by a sign-in signal as a live one is.
  const popup = machine();
  popup.popup(7, 1, 'app.test', T0);
  popup.commit(7, 'idp.test', T0);
  assert.deepEqual(popup.live(T0 + 10 * MIN), {});
  assert.deepEqual(popup.commit(2, 'idp.test', T0 + 10 * MIN, SIGN_IN), ['idp.test']);
  assert.deepEqual(popup.state.holds['idp.test'], { kind: 'signin', since: T0, until: T0 + 25 * MIN, cap: T0 + 60 * MIN });

  // clearSite forgets the hold, memory included.
  const cleared = machine();
  cleared.commit(1, 'idp.test', T0, SIGN_IN);
  cleared.clearSite('idp.test');
  assert.deepEqual(cleared.state.holds, {});
  assert.deepEqual(cleared.commit(1, 'idp.test', T0 + 16 * MIN, SIGN_IN), ['idp.test']);
  assert.equal(cleared.state.holds['idp.test'].since, T0 + 16 * MIN);
});

test('A→B→A within 15 min holds A too; after 15 min it does not', () => {
  const m = machine();
  m.commit(1, 'a.test', T0);
  assert.deepEqual(m.commit(1, 'b.test', T0 + SEC, SIGN_IN), ['b.test'], 'A is not held up front');
  assert.deepEqual(m.state.tabs[1].start, { site: 'a.test', at: T0 + SEC });
  assert.deepEqual(m.commit(1, 'a.test', T0 + SEC + 15 * MIN), ['a.test']);
  assert.deepEqual(m.state.holds['a.test'],
    { kind: 'signin', since: T0 + SEC + 15 * MIN, until: T0 + SEC + 30 * MIN, cap: T0 + SEC + 75 * MIN });

  const late = machine();
  late.commit(1, 'a.test', T0);
  late.commit(1, 'b.test', T0 + SEC, SIGN_IN);
  assert.deepEqual(late.commit(1, 'a.test', T0 + SEC + 15 * MIN + 1), []);

  // A second sign-in page on B does not move the start; another tab's return holds nothing.
  const steps = machine();
  steps.commit(1, 'a.test', T0);
  steps.commit(1, 'b.test', T0 + SEC, SIGN_IN);
  steps.commit(1, 'b.test', T0 + 2 * SEC, SIGN_IN);
  assert.deepEqual(steps.state.tabs[1].start, { site: 'a.test', at: T0 + SEC });
  steps.commit(2, 'c.test', T0 + 3 * SEC);
  assert.deepEqual(steps.commit(2, 'a.test', T0 + 4 * SEC), []);
  assert.deepEqual(steps.commit(1, 'c.test', T0 + 5 * SEC), [], 'A→B→C holds nothing on C');
  assert.deepEqual(steps.commit(1, 'a.test', T0 + 6 * SEC), ['a.test']);

  // A chain keeps its starting site: A → B → C, each a sign-in on from a held site, then back to A.
  const chain = machine();
  chain.commit(1, 'a.test', T0);
  chain.commit(1, 'b.test', T0 + MIN, SIGN_IN);
  chain.commit(1, 'c.test', T0 + 10 * MIN, SIGN_IN);
  assert.deepEqual(chain.state.tabs[1].start, { site: 'a.test', at: T0 + 10 * MIN });
  assert.deepEqual(chain.commit(1, 'a.test', T0 + 25 * MIN), ['a.test'], 'within 15 min of C');
  const chainLate = machine();
  chainLate.commit(1, 'a.test', T0);
  chainLate.commit(1, 'b.test', T0 + MIN, SIGN_IN);
  chainLate.commit(1, 'c.test', T0 + 10 * MIN, SIGN_IN);
  assert.deepEqual(chainLate.commit(1, 'a.test', T0 + 25 * MIN + 1), []);
  // Later pages on B keep the chain; so does a sign-in commit that only extended B's hold.
  const steps2 = machine();
  steps2.commit(1, 'a.test', T0);
  steps2.commit(1, 'b.test', T0 + MIN, SIGN_IN);
  steps2.commit(1, 'b.test', T0 + 2 * MIN);
  assert.equal(steps2.state.tabs[1].viaSignIn, true);
  steps2.commit(1, 'c.test', T0 + 3 * MIN, SIGN_IN);
  assert.deepEqual(steps2.state.tabs[1].start, { site: 'a.test', at: T0 + 3 * MIN });
  // The chain is this tab's own: a site it reached by an ordinary page does not continue it,
  // even when that site is held for another reason (here, a login submit in another tab).
  const unrelated = machine();
  unrelated.commit(1, 'a.test', T0);
  unrelated.commit(1, 'b.test', T0 + MIN, SIGN_IN);
  unrelated.commit(1, 'c.test', T0 + 2 * MIN);
  assert.equal(unrelated.state.tabs[1].viaSignIn, false);
  assert.deepEqual(unrelated.submit(2, 'c.test', T0 + 3 * MIN, { activated: true }), ['c.test']);
  unrelated.commit(1, 'd.test', T0 + 4 * MIN, SIGN_IN);
  assert.deepEqual(unrelated.state.tabs[1].start, { site: 'c.test', at: T0 + 4 * MIN });
  assert.deepEqual(unrelated.commit(1, 'a.test', T0 + 5 * MIN), [], 'A is no longer the starting site');
  // A sign-in commit whose site could not be held (suppressed) does not carry the chain on.
  const refused = machine({ 'b.test': { signin: T0 + 60 * MIN } });
  refused.commit(1, 'a.test', T0);
  refused.commit(1, 'b.test', T0 + MIN, SIGN_IN);
  assert.equal(refused.state.tabs[1].viaSignIn, false);
  refused.commit(1, 'c.test', T0 + 2 * MIN, SIGN_IN);
  assert.deepEqual(refused.state.tabs[1].start, { site: 'b.test', at: T0 + 2 * MIN });

  // A tab that starts on the sign-in page has no starting site.
  const fresh = machine();
  fresh.commit(1, 'b.test', T0, SIGN_IN);
  assert.equal(fresh.state.tabs[1].start, null);
});

test('a site turned back on ends the chain through it: A → B (sign-in), B turned back on, C (sign-in), back to A holds nothing', () => {
  const suppress = {};
  const m = machine(suppress);
  m.commit(1, 'a.test', T0);
  assert.deepEqual(m.commit(1, 'b.test', T0 + MIN, SIGN_IN), ['b.test']);
  assert.equal(m.state.tabs[1].viaSignIn, true);
  // "Not signing in?" on B, as the worker records it: B's hold ends, and B is suppressed.
  suppress['b.test'] = { signin: T0 + 2 * MIN + H.SUPPRESS_MS };
  m.clearSite('b.test');
  assert.deepEqual(m.commit(1, 'c.test', T0 + 3 * MIN, SIGN_IN), ['c.test']);
  assert.deepEqual(m.state.tabs[1].start, { site: 'b.test', at: T0 + 3 * MIN }, 'the start is where this sign-in began');
  assert.deepEqual(m.commit(1, 'a.test', T0 + 4 * MIN), [], 'A is not held');
  assert.deepEqual(m.live(T0 + 4 * MIN), { 'c.test': { until: T0 + 18 * MIN } });
  assert.deepEqual(m.state.tabs[1].added, [T0 + MIN, T0 + 3 * MIN], 'no budget spent on A');
});

test('a popup on another site is held 2 min; evidence extends it to 15 min and adds the source site; the cap is 30 min; dropping the popup tab ends nothing', () => {
  const m = machine();
  m.commit(1, 'app.test', T0);
  assert.deepEqual(m.popup(7, 1, 'app.test', T0), []);
  assert.deepEqual(m.state.popups[7], { sourceTabId: 1, sourceSite: 'app.test', openedAt: T0, site: null, evidence: false });

  // It opens blank: judged at its first http(s) commit, not its first URL.
  assert.deepEqual(m.commit(7, null, T0 + SEC), []);
  assert.deepEqual(m.commit(7, 'idp.test', T0 + 2 * SEC), ['idp.test']);
  assert.deepEqual(m.state.holds, { 'idp.test': { kind: 'popup', since: T0 + 2 * SEC, until: T0 + 2 * SEC + 2 * MIN, cap: T0 + 30 * MIN } });
  assert.equal(m.state.popups[7].site, 'idp.test');
  assert.deepEqual(m.live(T0 + 2 * SEC + 2 * MIN), {}, 'without evidence it ends after 2 min');

  // Evidence: the popup's site to now + 15 min, and the source tab's site.
  assert.deepEqual(m.evidence(7, T0 + MIN), ['idp.test', 'app.test']);
  assert.equal(m.state.popups[7].evidence, true);
  assert.deepEqual(m.state.holds, {
    'idp.test': { kind: 'popup', since: T0 + 2 * SEC, until: T0 + 16 * MIN, cap: T0 + 30 * MIN },
    'app.test': { kind: 'popup', since: T0 + MIN, until: T0 + 16 * MIN, cap: T0 + 30 * MIN },
  });

  // Closing the popup ends nothing.
  m.dropTab(7);
  assert.equal(m.state.popups[7], undefined);
  assert.deepEqual(Object.keys(m.live(T0 + 15 * MIN)).sort(), ['app.test', 'idp.test']);

  // The cap: 30 min after the popup opened, whatever the evidence.
  const long = machine();
  long.popup(7, 1, 'app.test', T0);
  long.commit(7, 'idp.test', T0);
  long.evidence(7, T0 + MIN);
  assert.deepEqual(long.evidence(7, T0 + 14 * MIN), ['idp.test', 'app.test']);
  assert.deepEqual(long.evidence(7, T0 + 28 * MIN), ['idp.test', 'app.test']);
  assert.equal(long.state.holds['idp.test'].until, T0 + 30 * MIN);
  assert.equal(long.state.holds['app.test'].until, T0 + 30 * MIN);
  assert.deepEqual(long.live(T0 + 30 * MIN), {});
  assert.deepEqual(long.evidence(7, T0 + 31 * MIN), [], 'a popup left open past the cap holds nothing more');
  assert.deepEqual(long.live(T0 + 31 * MIN), {});

  // The other kinds of evidence: a sign-in URL commit in the popup, and an activated login submit.
  const byUrl = machine();
  byUrl.popup(7, 1, 'app.test', T0);
  assert.deepEqual(byUrl.commit(7, 'idp.test', T0 + SEC, SIGN_IN), ['idp.test', 'app.test']);
  // A sign-in URL is also an ordinary sign-in signal for its own site: that hold becomes a sign-in hold.
  assert.deepEqual(byUrl.state.holds['idp.test'], { kind: 'signin', since: T0 + SEC, until: T0 + SEC + 15 * MIN, cap: T0 + SEC + 60 * MIN });
  assert.deepEqual(byUrl.state.holds['app.test'], { kind: 'popup', since: T0 + SEC, until: T0 + SEC + 15 * MIN, cap: T0 + 30 * MIN });

  const bySubmit = machine();
  bySubmit.popup(7, 1, 'app.test', T0);
  bySubmit.commit(7, 'idp.test', T0 + SEC);
  assert.deepEqual(bySubmit.submit(7, 'idp.test', T0 + 2 * SEC, { activated: true }), ['idp.test', 'app.test']);
  assert.equal(bySubmit.state.holds['idp.test'].until, T0 + 2 * SEC + 15 * MIN);
  assert.equal(bySubmit.state.holds['idp.test'].kind, 'signin');
  assert.equal(bySubmit.state.holds['idp.test'].cap, T0 + SEC + 60 * MIN);
  assert.equal(bySubmit.state.holds['app.test'].cap, T0 + 30 * MIN);

  // Evidence before the popup has a page (a click in a blank popup) counts once it is judged.
  const early = machine();
  early.popup(7, 1, 'app.test', T0);
  assert.deepEqual(early.evidence(7, T0 + SEC), []);
  assert.deepEqual(early.commit(7, 'idp.test', T0 + 2 * SEC), ['idp.test', 'app.test']);
  assert.equal(early.state.holds['idp.test'].until, T0 + 2 * SEC + 15 * MIN);

  // A sign-in signal upgrades a popup's hold: it keeps its start, and gets a sign-in hold's cap.
  const upgraded = machine();
  upgraded.popup(7, 1, 'app.test', T0);
  upgraded.commit(7, 'idp.test', T0);
  upgraded.evidence(7, T0 + MIN);
  upgraded.evidence(7, T0 + 15 * MIN);
  assert.deepEqual(upgraded.state.holds['idp.test'], { kind: 'popup', since: T0, until: T0 + 30 * MIN, cap: T0 + 30 * MIN });
  assert.deepEqual(upgraded.commit(2, 'idp.test', T0 + 29 * MIN, SIGN_IN), ['idp.test']);
  assert.deepEqual(upgraded.state.holds['idp.test'], { kind: 'signin', since: T0, until: T0 + 44 * MIN, cap: T0 + 60 * MIN });
  assert.deepEqual(upgraded.live(T0 + 44 * MIN - 1), { 'idp.test': { until: T0 + 44 * MIN } });
  assert.deepEqual(upgraded.live(T0 + 44 * MIN), {});
  // A popup signal on a sign-in hold only extends it, within the sign-in hold's own cap.
  const onSignin = machine();
  onSignin.commit(2, 'idp.test', T0, SIGN_IN);
  onSignin.popup(7, 1, 'app.test', T0 + MIN);
  assert.deepEqual(onSignin.commit(7, 'idp.test', T0 + MIN), [], '2 minutes do not reach past the hold');
  assert.deepEqual(onSignin.evidence(7, T0 + 5 * MIN), ['idp.test', 'app.test']);
  assert.deepEqual(onSignin.state.holds['idp.test'], { kind: 'signin', since: T0, until: T0 + 20 * MIN, cap: T0 + 60 * MIN });

  // Evidence holds the site the popup is on now, not the one it was judged on.
  const moved = machine();
  moved.popup(7, 1, 'app.test', T0);
  moved.commit(7, 'idp.test', T0);
  assert.deepEqual(moved.commit(7, 'idp-login.test', T0 + SEC), []);
  assert.deepEqual(moved.evidence(7, T0 + 2 * SEC), ['idp-login.test', 'app.test']);
  assert.deepEqual(moved.state.holds['idp-login.test'], { kind: 'popup', since: T0 + 2 * SEC, until: T0 + 2 * SEC + 15 * MIN, cap: T0 + 30 * MIN });
  assert.equal(moved.state.holds['idp.test'].until, T0 + 2 * MIN, 'the site it left runs out on its own timer');
  assert.deepEqual(moved.submit(7, 'idp-login.test', T0 + 3 * SEC, { activated: true }), ['idp-login.test', 'app.test']);

  // A later ordinary page in the popup is no evidence; a tab that is no popup has none to give.
  const plainNav = machine();
  plainNav.popup(7, 1, 'app.test', T0);
  plainNav.commit(7, 'idp.test', T0);
  assert.deepEqual(plainNav.commit(7, 'idp.test', T0 + MIN), []);
  assert.deepEqual(plainNav.commit(7, 'other.test', T0 + MIN), []);
  assert.deepEqual(plainNav.evidence(3, T0 + MIN), []);
  assert.deepEqual(Object.keys(plainNav.state.holds), ['idp.test']);
});

test("a popup on the source's own site holds nothing", () => {
  const m = machine();
  m.popup(7, 1, 'app.test', T0);
  assert.deepEqual(m.commit(7, 'app.test', T0 + SEC), []);
  assert.deepEqual(m.state.holds, {});
  // It is no sign-in popup, so later evidence in it holds nothing either.
  assert.deepEqual(m.evidence(7, T0 + 2 * SEC), []);
  assert.deepEqual(m.commit(7, 'idp.test', T0 + 3 * SEC), []);
  assert.deepEqual(m.state.holds, {});
  assert.equal(m.state.popups[7], undefined);
});

test('form_submit + server_redirect back to the start site holds it with activation or auth fields; onto another site, never', () => {
  const REDIRECTED = ['server_redirect'];
  // The tab is on A, then on B's login page, whose URL is no sign-in URL (a bare /login on
  // an unlisted host). B's form is submitted, and the server redirects the tab on.
  const atB = (submit, submitAt = T0 + MIN) => {
    const m = machine();
    m.commit(1, 'a.test', T0);
    assert.deepEqual(m.commit(1, 'idp.test', T0 + SEC), []);
    assert.deepEqual(m.state.tabs[1].prev, { site: 'a.test', at: T0 + SEC });
    if (submit) m.held = m.submit(1, 'idp.test', submitAt, submit);
    return m;
  };
  const land = (m, site, now) => m.commit(1, site, now, ORDINARY, 'form_submit', REDIRECTED);

  // (a) An activated submit, then the redirect back to A within 10 s: A is held.
  const activated = atB({ activated: true });
  assert.deepEqual(activated.held, ['idp.test'], 'the submit holds B itself');
  assert.deepEqual(land(activated, 'a.test', T0 + MIN + SEC), ['a.test']);
  assert.deepEqual(activated.state.holds['a.test'],
    { kind: 'signin', since: T0 + MIN + SEC, until: T0 + 16 * MIN + SEC, cap: T0 + 61 * MIN + SEC });
  assert.deepEqual(land(atB({ authFields: ['SAMLResponse'] }), 'a.test', T0 + MIN + SEC), ['a.test']);

  // (b) A scripted POST answered with a 302: no activation, no auth fields. Neither A nor B is held.
  const scripted = atB({});
  assert.deepEqual(scripted.held, []);
  assert.deepEqual(land(scripted, 'a.test', T0 + MIN + SEC), []);
  assert.deepEqual(scripted.state.holds, {});
  assert.deepEqual(land(atB(null), 'a.test', T0 + MIN + SEC), [], 'no submit was reported at all');

  // (c) Onto a third site: never, whatever the submit carried.
  for (const submit of [{ activated: true }, { authFields: ['code', 'state'] }, { activated: true, authFields: ['id_token'] }]) {
    const m = atB(submit);
    assert.deepEqual(land(m, 'tracker.test', T0 + MIN + SEC), []);
    assert.equal(m.state.holds['tracker.test'], undefined);
  }

  // The submit counts for 10 s, and the site the tab left for 15 min.
  assert.deepEqual(land(atB({ activated: true }), 'a.test', T0 + MIN + 10 * SEC), ['a.test']);
  assert.deepEqual(land(atB({ activated: true }), 'a.test', T0 + MIN + 10 * SEC + 1), []);
  assert.deepEqual(land(atB({ activated: true }, T0 + 15 * MIN), 'a.test', T0 + SEC + 15 * MIN), ['a.test']);
  assert.deepEqual(land(atB({ activated: true }, T0 + 15 * MIN), 'a.test', T0 + SEC + 15 * MIN + 1), []);

  // Only that shape of commit: a form submit with no server redirect, or a redirect that is no form submit, holds nothing.
  assert.deepEqual(atB({ activated: true }).commit(1, 'a.test', T0 + MIN + SEC, ORDINARY, 'form_submit', []), []);
  assert.deepEqual(atB({ activated: true }).commit(1, 'a.test', T0 + MIN + SEC, ORDINARY, 'link', REDIRECTED), []);
  // Only the site the tab last left: A → B → C, then back to A, is not a return from C.
  const viaC = atB(null);
  viaC.commit(1, 'c.test', T0 + 2 * SEC);
  viaC.submit(1, 'c.test', T0 + 3 * SEC, { activated: true });
  assert.deepEqual(land(viaC, 'a.test', T0 + 4 * SEC), []);
  // A redirect that stays on the tab's own site is no return.
  const same = atB({ activated: true });
  assert.deepEqual(land(same, 'idp.test', T0 + MIN + SEC), [], 'B is held already, and the commit adds nothing new');
  assert.deepEqual(same.state.tabs[1].prev, { site: 'a.test', at: T0 + SEC });

  // (d) A, then B by a sign-in URL, then A by a plain link: A is held, by the A→B→A return.
  const byUrl = machine();
  byUrl.commit(1, 'a.test', T0);
  byUrl.commit(1, 'idp.test', T0 + SEC, SIGN_IN);
  assert.deepEqual(byUrl.commit(1, 'a.test', T0 + MIN), ['a.test']);
  // (e) The same return needs no submit when it is a redirected form submit: the rows add up, none gates another.
  const posted = machine();
  posted.commit(1, 'a.test', T0);
  posted.commit(1, 'idp.test', T0 + SEC, SIGN_IN);
  assert.deepEqual(land(posted, 'a.test', T0 + MIN), ['a.test']);
});

test('AUTH_FORM, then the next form_submit commit on its action site, holds that site; a later one does not; after 5 min, nothing', () => {
  const m = machine();
  m.commit(1, 'idp.test', T0);
  assert.deepEqual(m.authForm(1, 'sp.test', T0 + SEC), []);
  assert.deepEqual(m.state.tabs[1].authForm, { site: 'sp.test', until: T0 + SEC + 5 * MIN });
  // A commit that is no form submit neither holds nor uses the report up.
  assert.deepEqual(m.commit(1, 'sp.test', T0 + 2 * SEC, ORDINARY, 'link'), []);
  assert.deepEqual(m.commit(1, 'sp.test', T0 + 3 * SEC, ORDINARY, 'form_submit', ['server_redirect']), ['sp.test']);
  assert.deepEqual(m.state.holds['sp.test'], { kind: 'signin', since: T0 + 3 * SEC, until: T0 + 3 * SEC + 15 * MIN, cap: T0 + 3 * SEC + 60 * MIN });
  assert.equal(m.state.tabs[1].authForm, null);
  // A later form submit onto a site not yet held: the report is used up.
  m.clearSite('sp.test');
  assert.deepEqual(m.commit(1, 'sp.test', T0 + 4 * SEC, ORDINARY, 'form_submit'), []);

  // Any form_submit commit uses the report up, even one that lands elsewhere.
  const elsewhere = machine();
  elsewhere.authForm(1, 'sp.test', T0);
  assert.deepEqual(elsewhere.commit(1, 'other.test', T0 + SEC, ORDINARY, 'form_submit'), []);
  assert.deepEqual(elsewhere.commit(1, 'sp.test', T0 + 2 * SEC, ORDINARY, 'form_submit'), []);

  // The report waits 5 minutes at most; another tab's report is not this tab's.
  const late = machine();
  late.authForm(1, 'sp.test', T0);
  assert.deepEqual(late.commit(2, 'sp.test', T0 + SEC, ORDINARY, 'form_submit'), []);
  assert.deepEqual(late.commit(1, 'sp.test', T0 + 5 * MIN, ORDINARY, 'form_submit'), []);
  const inTime = machine();
  inTime.authForm(1, 'sp.test', T0);
  assert.deepEqual(inTime.commit(1, 'sp.test', T0 + 5 * MIN - 1, ORDINARY, 'form_submit'), ['sp.test']);
});

test('LOGIN_SUBMIT with activation or auth fields holds the top site; with neither, nothing', () => {
  const activated = machine();
  assert.deepEqual(activated.submit(1, 'shop.test', T0, { activated: true }), ['shop.test']);
  assert.deepEqual(activated.state.holds['shop.test'], { kind: 'signin', since: T0, until: T0 + 15 * MIN, cap: T0 + 60 * MIN });
  assert.deepEqual(activated.state.tabs[1].submit, { at: T0, activated: true, authFields: false });

  // An auto-posted SAML response: no click, but the form carries the field. Names only are kept out of the state.
  const fields = machine();
  assert.deepEqual(fields.submit(1, 'idp.test', T0, { authFields: ['SAMLResponse'] }), ['idp.test']);
  assert.deepEqual(fields.state.tabs[1].submit, { at: T0, activated: false, authFields: true });

  // A scripted requestSubmit(): trusted, but no activation and no auth fields.
  const scripted = machine();
  assert.deepEqual(scripted.submit(1, 'shop.test', T0), []);
  assert.deepEqual(scripted.state.holds, {});
  assert.deepEqual(scripted.state.tabs[1].submit, { at: T0, activated: false, authFields: false });
});

test('one signal holds at most 2 sites; a tab gets at most 4 new sites per 10 min', () => {
  // A sign-in URL in a popup, on a third site: its own site first, then the opener's. The
  // site the popup has left is not extended: its hold runs out on its own timer.
  const m = machine();
  m.popup(7, 1, 'app.test', T0);
  m.commit(7, 'idp.test', T0);
  assert.deepEqual(m.commit(7, 'second.test', T0 + SEC, SIGN_IN), ['second.test', 'app.test']);
  assert.deepEqual(Object.keys(m.live(T0 + SEC)).sort(), ['app.test', 'idp.test', 'second.test']);
  assert.equal(m.state.holds['idp.test'].until, T0 + 2 * MIN);

  // The budget: 4 newly held sites per 10 minutes, per tab.
  const b = machine();
  for (const [i, site] of ['a.test', 'b.test', 'c.test', 'd.test'].entries()) {
    assert.deepEqual(b.commit(1, site, T0 + i * MIN, SIGN_IN), [site]);
  }
  assert.deepEqual(b.state.tabs[1].added, [T0, T0 + MIN, T0 + 2 * MIN, T0 + 3 * MIN]);
  assert.deepEqual(b.commit(1, 'e.test', T0 + 4 * MIN, SIGN_IN), [], 'over budget, the signal holds nothing');
  assert.equal(b.state.holds['e.test'], undefined);
  // Extending a held site does not count, and still works over budget.
  assert.deepEqual(b.commit(1, 'a.test', T0 + 5 * MIN, SIGN_IN), ['a.test']);
  assert.equal(b.state.tabs[1].added.length, 4);
  // The budget is the tab's own.
  assert.deepEqual(b.commit(2, 'e.test', T0 + 5 * MIN, SIGN_IN), ['e.test']);
  b.clearSite('e.test');
  // 10 minutes after the first one, there is room for one more.
  assert.deepEqual(b.commit(1, 'e.test', T0 + 10 * MIN - 1, SIGN_IN), []);
  assert.deepEqual(b.commit(1, 'e.test', T0 + 10 * MIN, SIGN_IN), ['e.test']);
  assert.deepEqual(b.state.tabs[1].added, [T0 + MIN, T0 + 2 * MIN, T0 + 3 * MIN, T0 + 10 * MIN]);
  assert.deepEqual(b.commit(1, 'f.test', T0 + 10 * MIN, SIGN_IN), []);

  // A popup's evidence spends the popup tab's budget: with one left, the source site is not added.
  const p = machine();
  p.popup(7, 1, 'app.test', T0);
  p.commit(7, 'idp.test', T0);
  p.commit(7, 'w.test', T0 + SEC);
  p.submit(7, 'w.test', T0 + SEC, { authFields: ['id_token'] });
  p.commit(7, 'x.test', T0 + 2 * SEC);
  p.submit(7, 'x.test', T0 + 2 * SEC, { authFields: ['id_token'] });
  assert.equal(p.state.tabs[7].added.length, 3);
  assert.deepEqual(p.commit(7, 'y.test', T0 + 3 * SEC, SIGN_IN), ['y.test']);
  assert.equal(p.state.holds['app.test'], undefined);
  assert.deepEqual(p.evidence(7, T0 + 4 * SEC), ['y.test']);
  assert.equal(p.state.holds['app.test'], undefined);
});

test('relatedSites are held only when the tab commits on them within 15 min', () => {
  const withReturn = { isAuth: true, signals: ['oauth'], relatedSites: ['app.test', 'partner.test'] };
  const m = machine();
  assert.deepEqual(m.commit(1, 'idp.test', T0, withReturn), ['idp.test'], 'not held up front');
  assert.deepEqual(m.state.tabs[1].related, [{ site: 'app.test', until: T0 + 15 * MIN }, { site: 'partner.test', until: T0 + 15 * MIN }]);
  assert.deepEqual(m.commit(2, 'app.test', T0 + SEC), [], 'another tab landing there holds nothing');
  assert.deepEqual(m.commit(1, 'app.test', T0 + MIN), ['app.test']);
  assert.deepEqual(m.state.holds['app.test'], { kind: 'signin', since: T0 + MIN, until: T0 + 16 * MIN, cap: T0 + 61 * MIN });
  assert.equal(m.state.holds['partner.test'], undefined);
  assert.equal(m.state.tabs[1].added.length, 2, 'each counts toward the budget');

  const late = machine();
  late.commit(1, 'idp.test', T0, withReturn);
  assert.deepEqual(late.commit(1, 'partner.test', T0 + 15 * MIN), []);
  const inTime = machine();
  inTime.commit(1, 'idp.test', T0, withReturn);
  assert.deepEqual(inTime.commit(1, 'partner.test', T0 + 15 * MIN - 1), ['partner.test']);

  // Ruling 1: a return parameter on a URL that is no sign-in is not remembered.
  const notSignIn = machine();
  assert.deepEqual(notSignIn.commit(1, 'news.test', T0, { isAuth: false, signals: [], relatedSites: ['ads.test'] }), []);
  assert.deepEqual(notSignIn.state.tabs[1].related, []);
  assert.deepEqual(notSignIn.commit(1, 'ads.test', T0 + SEC), []);
  assert.deepEqual(notSignIn.state.holds, {});
  const signIn = machine();
  signIn.commit(1, 'news.test', T0, { isAuth: true, signals: ['list'], relatedSites: ['ads.test'] });
  assert.deepEqual(signIn.commit(1, 'ads.test', T0 + SEC), ['ads.test']);

  // At most 4 are remembered per tab: the newest ones.
  const many = machine();
  many.commit(1, 'idp.test', T0, { isAuth: true, relatedSites: ['r1.test', 'r2.test', 'r3.test', 'r4.test', 'r5.test', 'r6.test'] });
  assert.deepEqual(many.state.tabs[1].related.map((r) => r.site), ['r1.test', 'r2.test', 'r3.test', 'r4.test']);
  many.commit(1, 'idp.test', T0 + MIN, { isAuth: true, relatedSites: ['r2.test', 'r7.test'] });
  assert.deepEqual(many.state.tabs[1].related, [
    { site: 'r3.test', until: T0 + 15 * MIN }, { site: 'r4.test', until: T0 + 15 * MIN },
    { site: 'r2.test', until: T0 + 16 * MIN }, { site: 'r7.test', until: T0 + 16 * MIN },
  ]);
});

test('a suppressed site is never held', () => {
  const suppress = { 'idp.test': { signin: T0 + 60 * MIN }, 'app.test': { signin: T0 + 60 * MIN }, 'live.test': { live: T0 + 60 * MIN } };
  const m = machine(suppress);
  assert.deepEqual(m.commit(1, 'idp.test', T0, SIGN_IN), []);
  assert.deepEqual(m.submit(1, 'idp.test', T0, { activated: true }), []);
  m.authForm(1, 'idp.test', T0);
  assert.deepEqual(m.commit(1, 'idp.test', T0 + SEC, ORDINARY, 'form_submit'), []);
  // A popup on a suppressed site, with evidence; its suppressed source is not added either.
  m.popup(7, 1, 'app.test', T0);
  assert.deepEqual(m.commit(7, 'idp.test', T0 + SEC, SIGN_IN), []);
  assert.deepEqual(m.evidence(7, T0 + 2 * SEC), []);
  assert.deepEqual(m.state.holds, {});
  assert.deepEqual(m.state.tabs[1].added, [], 'a refused hold spends no budget');

  // Only a sign-in suppression counts, and only until it ends.
  assert.deepEqual(m.commit(1, 'live.test', T0, SIGN_IN), ['live.test']);
  assert.deepEqual(m.commit(1, 'idp.test', T0 + 60 * MIN - 1, SIGN_IN), []);
  assert.deepEqual(m.commit(1, 'idp.test', T0 + 60 * MIN, SIGN_IN), ['idp.test']);

  // A sign-in on a suppressed site still starts the A→B→A return for the site it came from.
  const aba = machine({ 'b.test': { signin: T0 + 60 * MIN } });
  aba.commit(1, 'a.test', T0);
  assert.deepEqual(aba.commit(1, 'b.test', T0 + SEC, SIGN_IN), []);
  assert.deepEqual(aba.commit(1, 'a.test', T0 + 2 * SEC), ['a.test']);
});

test('sweep drops expired holds, budgets, related sites, auth forms and popups', () => {
  const m = machine();
  m.commit(1, 'a.test', T0);
  m.commit(1, 'idp.test', T0 + SEC, { isAuth: true, relatedSites: ['app.test'] });
  m.submit(1, 'idp.test', T0 + 2 * SEC, { activated: true });
  m.authForm(1, 'sp.test', T0 + 3 * SEC);
  m.popup(7, 1, 'idp.test', T0);
  m.commit(7, 'pay.test', T0 + 4 * SEC);
  const before = m.state;

  // Nothing has expired yet: sweep changes nothing.
  m.sweep(T0 + 5 * SEC);
  assert.deepEqual(m.state, before);

  m.sweep(T0 + 3 * MIN);
  assert.deepEqual(Object.keys(m.live(T0 + 3 * MIN)), ['idp.test'], 'the popup\'s 2-minute hold has ended');
  assert.deepEqual(Object.keys(m.state.holds).sort(), ['idp.test', 'pay.test'], 'and is remembered for 15 min more');
  assert.equal(m.state.tabs[1].submit, null, 'a submit is kept 10 s');
  assert.notEqual(m.state.tabs[1].authForm, null);

  m.sweep(T0 + 14 * MIN);
  assert.equal(m.state.tabs[1].authForm, null);
  assert.deepEqual(m.state.tabs[1].added, [], 'budget entries older than 10 min');
  assert.deepEqual(m.state.tabs[7].added, []);
  assert.equal(m.state.tabs[1].related.length, 1);
  assert.notEqual(m.state.tabs[1].start, null);
  assert.deepEqual(m.state.tabs[1].prev, { site: 'a.test', at: T0 + SEC });

  m.sweep(T0 + 4 * SEC + 17 * MIN);
  assert.deepEqual(Object.keys(m.state.holds), ['idp.test']);
  m.sweep(T0 + 30 * MIN);
  assert.deepEqual(m.live(T0 + 30 * MIN), {});
  assert.deepEqual(Object.keys(m.state.holds), ['idp.test'], 'ended at 15 min 2 s, remembered until 30 min 2 s');
  m.sweep(T0 + 2 * SEC + 30 * MIN);
  assert.deepEqual(m.state.holds, {});
  assert.deepEqual(m.state.tabs[1], { lastSite: 'idp.test', viaSignIn: true, prev: null, start: null, related: [], authForm: null, submit: null, added: [] });
  assert.equal(m.state.popups[7], undefined, 'a popup past its 30-minute cap can hold nothing more');
  m.popup(8, 1, 'idp.test', T0 + 20 * MIN);
  m.sweep(T0 + 50 * MIN - 1);
  assert.notEqual(m.state.popups[8], undefined);
  m.sweep(T0 + 50 * MIN);
  assert.deepEqual(m.state.popups, {});
});

test('the state stays bounded: 10 000 signals over 50 tabs keep at most 4 related sites and 4 budget entries per tab', () => {
  let state = H.empty();
  let now = T0;
  let heldMost = 0;
  let holdsMost = 0;
  const apply = (result) => {
    state = result.state;
    heldMost = Math.max(heldMost, result.held.length);
  };
  for (let i = 0; i < 10_000; i++) {
    now += SEC;
    if (i % 50 === 0) holdsMost = Math.max(holdsMost, Object.keys(state.holds).length);
    const tabId = i % 50;
    const site = `s${i}.test`;
    const auth = { isAuth: true, signals: [], relatedSites: [`r${i}a.test`, `r${i}b.test`, `r${i}c.test`, `r${i}d.test`, `r${i}e.test`] };
    // Every tab gets every kind of signal: the kind changes once per round of the 50 tabs.
    switch (Math.floor(i / 50) % 5) {
      case 0: apply(H.onTopCommit(state, { tabId, site, auth, transition: 'link', qualifiers: [] }, now, {})); break;
      case 1: apply(H.onLoginSubmit(state, { tabId, site, activated: true, authFields: ['code', 'state'] }, now, {})); break;
      case 2: apply(H.onAuthForm(state, { tabId, site }, now)); break;
      case 3: apply(H.onTopCommit(state, { tabId, site, auth, transition: 'form_submit', qualifiers: ['server_redirect'] }, now, {})); break;
      default:
        apply(H.onPopupCreated(state, { tabId, sourceTabId: (tabId + 1) % 50, sourceSite: `src${i}.test` }, now));
        apply(H.onPopupEvidence(state, { tabId }, now, {}));
    }
  }
  state = plain(state);
  assert.equal(Object.keys(state.tabs).length, 50);
  assert.ok(Object.keys(state.popups).length <= 50);
  for (const tab of Object.values(state.tabs)) {
    assert.ok(tab.related.length <= 4, `related: ${tab.related.length}`);
    assert.ok(tab.added.length <= 4, `added: ${tab.added.length}`);
  }
  assert.ok(heldMost <= 2, `one signal held ${heldMost} sites`);
  // No sweep from outside: every signal drops what has expired. So holds are bounded by the
  // budget, 4 new ones per tab per 10 minutes, each kept at most 30 minutes (15 held, 15 remembered).
  assert.ok(holdsMost > 0 && holdsMost <= 50 * 4 * 4, `holds: ${holdsMost}`);
  assert.deepEqual(plain(H.sweep(state, now)), state, 'nothing expired is left for sweep');
  for (const tabId of Object.keys(state.tabs)) state = H.dropTab(state, Number(tabId));
  assert.deepEqual(plain(state.tabs), {});
  assert.deepEqual(plain(state.popups), {});
});

test('no function changes the state it is given, and the state survives JSON', () => {
  const freeze = (value) => {
    if (value && typeof value === 'object') {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
    return value;
  };
  // Only what JSON keeps as it is: plain objects, arrays, strings, booleans, null and finite numbers.
  const assertJsonSafe = (value) => {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
    if (typeof value === 'number') return assert.ok(Number.isFinite(value), `${value}`);
    assert.equal(typeof value, 'object', `${String(value)}`);
    Object.values(value).forEach(assertJsonSafe);
  };
  let state = H.empty();
  const run = (fn) => {
    const frozen = freeze(state);
    const snapshot = JSON.stringify(frozen);
    const result = fn(frozen);
    assert.equal(JSON.stringify(frozen), snapshot);
    state = result.state || result;
    assertJsonSafe(state);
  };
  const suppress = freeze({ 'no.test': { signin: T0 + MIN } });
  run((s) => H.onTopCommit(s, { tabId: 1, site: 'a.test', auth: ORDINARY, transition: 'typed', qualifiers: [] }, T0, suppress));
  run((s) => H.onTopCommit(s, { tabId: 1, site: 'b.test', auth: { isAuth: true, relatedSites: ['a.test', 'c.test'] }, transition: 'link', qualifiers: [] }, T0 + 1, suppress));
  run((s) => H.onAuthForm(s, { tabId: 1, site: 'a.test' }, T0 + 2));
  run((s) => H.onLoginSubmit(s, { tabId: 1, site: 'b.test', activated: true, authFields: ['code', 'state'] }, T0 + 3, suppress));
  run((s) => H.onTopCommit(s, { tabId: 1, site: 'a.test', auth: ORDINARY, transition: 'form_submit', qualifiers: ['server_redirect'] }, T0 + 4, suppress));
  run((s) => H.onPopupCreated(s, { tabId: 7, sourceTabId: 1, sourceSite: 'a.test' }, T0 + 5));
  run((s) => H.onTopCommit(s, { tabId: 7, site: 'idp.test', auth: SIGN_IN, transition: 'link', qualifiers: [] }, T0 + 6, suppress));
  run((s) => H.onPopupEvidence(s, { tabId: 7 }, T0 + 7, suppress));
  run((s) => H.clearSite(s, 'b.test'));
  run((s) => H.sweep(s, T0 + 10 * MIN));
  run((s) => H.dropTab(s, 7));
  run((s) => H.dropTab(s, 1));
  assert.deepEqual(Object.keys(plain(state).holds).sort(), ['a.test', 'idp.test']);
  assert.deepEqual(Object.keys(plain(H.liveHolds(Object.freeze(state), T0 + 10 * MIN))).sort(), ['a.test', 'idp.test']);
});

test('odd input never throws and holds nothing', () => {
  const m = machine();
  // Ruling 2: a missing or partial `auth` is not a sign-in.
  for (const auth of [undefined, null, {}, { relatedSites: ['x.test'] }, { isAuth: 'yes' }, { isAuth: true }, { isAuth: true, relatedSites: 'x.test' }]) {
    const result = H.onTopCommit(H.empty(), { tabId: 1, site: 'a.test', auth, transition: 'link', qualifiers: [] }, T0, {});
    assert.deepEqual(plain(result.held), auth && auth.isAuth === true ? ['a.test'] : []);
    assert.deepEqual(plain(result.state.tabs[1].related), []);
  }
  // No qualifiers, no transition, no suppress map, a related site that is no string.
  assert.deepEqual(plain(H.onTopCommit(H.empty(), { tabId: 1, site: 'a.test', auth: { isAuth: true, relatedSites: [null, 7, '', 'b.test'] } }, T0).state.tabs[1].related),
    [{ site: 'b.test', until: T0 + 15 * MIN }]);
  assert.deepEqual(plain(H.onLoginSubmit(H.empty(), { tabId: 1, site: 'a.test', activated: true }, T0).held), ['a.test']);

  // An unknown tab, an unknown site, a null site, a missing argument, a missing state.
  assert.deepEqual(m.evidence(99, T0), []);
  assert.deepEqual(m.submit(1, null, T0, { activated: true }), []);
  assert.deepEqual(m.authForm(1, null, T0), []);
  assert.deepEqual(m.popup(7, 1, null, T0), []);
  assert.deepEqual(m.commit(7, 'idp.test', T0, ORDINARY), ['idp.test'], 'a source that is no web page: any site is another site');
  m.dropTab(42);
  m.clearSite('nowhere.test');
  m.clearSite(null);
  for (const fn of [H.onTopCommit, H.onLoginSubmit, H.onAuthForm, H.onPopupCreated, H.onPopupEvidence]) {
    assert.deepEqual(plain(fn(undefined, undefined, T0)), { state: { holds: {}, tabs: {}, popups: {} }, held: [] });
    assert.deepEqual(plain(fn({}, {}, T0).held), []);
  }
  assert.deepEqual(plain(H.clearSite(undefined, 'a.test')), { holds: {}, tabs: {}, popups: {} });
  assert.deepEqual(plain(H.dropTab(undefined, 1)), { holds: {}, tabs: {}, popups: {} });
  assert.deepEqual(plain(H.sweep(undefined, T0)), { holds: {}, tabs: {}, popups: {} });
  assert.deepEqual(plain(H.liveHolds(undefined, T0)), {});

  // A host named like an Object.prototype member is a site like any other.
  const proto = machine({ constructor: {} });
  assert.deepEqual(proto.commit(1, 'constructor', T0, SIGN_IN), ['constructor']);
  assert.deepEqual(proto.commit(1, 'toString', T0 + SEC), []);
  assert.deepEqual(proto.commit(1, '__proto__', T0 + SEC, SIGN_IN), [], 'no site, so no commit');
  assert.deepEqual(proto.live(T0 + SEC), { constructor: { until: T0 + 15 * MIN } });
});

test('a now that is no time changes nothing and holds nothing', () => {
  const m = machine();
  m.commit(1, 'a.test', T0);
  m.commit(1, 'idp.test', T0 + SEC, { isAuth: true, relatedSites: ['a.test'] });
  m.popup(7, 1, 'idp.test', T0 + SEC);
  const state = m.state;
  for (const now of [NaN, undefined, null, Infinity, -Infinity, '1800000000000', {}]) {
    const signals = [
      H.onTopCommit(state, { tabId: 1, site: 'a.test', auth: SIGN_IN, transition: 'link', qualifiers: [] }, now, {}),
      H.onLoginSubmit(state, { tabId: 1, site: 'idp.test', activated: true, authFields: ['code', 'state'] }, now, {}),
      H.onAuthForm(state, { tabId: 1, site: 'a.test' }, now),
      H.onPopupCreated(state, { tabId: 8, sourceTabId: 1, sourceSite: 'idp.test' }, now),
      H.onPopupEvidence(state, { tabId: 7 }, now, {}),
    ];
    for (const result of signals) assert.deepEqual(plain(result), { state, held: [] }, String(now));
    assert.deepEqual(plain(H.sweep(state, now)), state, String(now));
    assert.deepEqual(plain(H.liveHolds(state, now)), {}, String(now));
  }
  assert.deepEqual(plain(H.onTopCommit(undefined, { tabId: 1, site: 'a.test', auth: SIGN_IN }, NaN)), { state: { holds: {}, tabs: {}, popups: {} }, held: [] });
});

test('state that storage mangled never throws: what is not a record is dropped', () => {
  const hold = { kind: 'signin', since: T0, until: T0 + 15 * MIN, cap: T0 + 60 * MIN };
  const popup = { sourceTabId: 1, sourceSite: 'a.test', openedAt: T0, site: null, evidence: false };
  const mangled = {
    holds: { 'null.test': null, 'empty.test': {}, 'text.test': 'held', 'nan.test': { ...hold, until: 'soon' }, 'kind.test': { ...hold, kind: 7 }, 'good.test': hold },
    tabs: {
      1: {},
      2: null,
      3: 'tab',
      4: { lastSite: 9, viaSignIn: 'yes', prev: 5, start: { site: 'a.test' }, related: [null, 7, {}, { site: 'r.test', until: T0 + MIN }], authForm: 'form', submit: 7, added: 'none' },
      5: { lastSite: 'b.test', related: 'none', added: [null, 'x', T0] },
    },
    popups: { 6: null, 7: {}, 8: 'popup', 9: popup, 10: { ...popup, site: 5 } },
  };
  const blank = { lastSite: null, viaSignIn: false, prev: null, start: null, related: [], authForm: null, submit: null, added: [] };
  const cleaned = {
    holds: { 'good.test': hold },
    tabs: { 1: blank, 4: { ...blank, related: [{ site: 'r.test', until: T0 + MIN }] }, 5: { ...blank, lastSite: 'b.test', added: [T0] } },
    popups: { 9: popup },
  };
  assert.deepEqual(plain(H.sweep(mangled, T0)), cleaned);
  assert.deepEqual(plain(H.liveHolds(mangled, T0)), { 'good.test': { until: T0 + 15 * MIN } });

  const signals = (state, tabId) => [
    H.onTopCommit(state, { tabId, site: 'a.test', auth: SIGN_IN, transition: 'form_submit', qualifiers: ['server_redirect'] }, T0, {}),
    H.onLoginSubmit(state, { tabId, site: 'a.test', activated: true, authFields: ['code', 'state'] }, T0, {}),
    H.onAuthForm(state, { tabId, site: 'a.test' }, T0),
    H.onPopupCreated(state, { tabId, sourceTabId: 1, sourceSite: 'a.test' }, T0),
    H.onPopupEvidence(state, { tabId }, T0, {}),
  ];
  // Every signal, aimed at every tab and popup id in it, the mangled ones included.
  for (const tabId of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]) {
    for (const result of signals(mangled, tabId)) {
      assert.deepEqual(plain(result.state.holds['good.test']), hold);
      if (tabId !== 2) assert.equal(result.state.tabs[2], undefined);
      if (tabId !== 7) assert.equal(result.state.popups[7], undefined);
    }
    assert.equal(typeof H.dropTab(mangled, tabId), 'object');
  }
  assert.deepEqual(plain(H.clearSite(mangled, 'null.test')).holds['good.test'], hold);

  // A state whose maps, or whose whole self, are not objects.
  for (const state of [null, 5, 'state', [], { holds: null, tabs: 'tabs', popups: [] }, { holds: 'abc', tabs: 7, popups: null }]) {
    for (const result of signals(state, 1)) assert.deepEqual(Object.keys(plain(result.state)).sort(), ['holds', 'popups', 'tabs']);
    assert.deepEqual(plain(H.sweep(state, T0)), { holds: {}, tabs: {}, popups: {} });
    assert.deepEqual(plain(H.clearSite(state, 'a.test')), { holds: {}, tabs: {}, popups: {} });
    assert.deepEqual(plain(H.dropTab(state, 1)), { holds: {}, tabs: {}, popups: {} });
    assert.deepEqual(plain(H.liveHolds(state, T0)), {});
  }
});
