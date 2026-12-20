// GET_SITE_STATUS, the popup's view of a tab: the policy's decision for the tab's top
// page, passed through as CookieJarPolicy.decide gives it (reasons and actions, top
// first), with shown on each automatic reason and Keep paused only until it was shown
// (PC14); the site and incognito of the page the decision was made for; whether the
// person paused the site; the notes under the status line; and the panes of a split
// view. A web tab whose page has not reported is probed first: no access when Chrome
// refuses the probe, else the page is unknown until its re-injected content.js reports.
// Also RELOAD_TAB, which reloads only a tab it names. Driven through background.js's
// listeners against the chrome stub.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { loadBackground } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';

// Cookie Jar's popup page, as a message's sender: only the extension's own pages are answered (CJMessages.handle).
const POPUP = { url: 'chrome-extension://cookiejar-test/popup/popup.html' };

// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => (value === undefined ? undefined : structuredClone(value));
// Lets every queued promise chain finish: nothing here waits on a timer.
const flush = () => new Promise((resolve) => setImmediate(resolve));
// promise's value, or NO_REPLY when it has not settled within 2 s of real time.
const NO_REPLY = Symbol('no reply');
const within = (promise) => Promise.race([promise, delay(2000, NO_REPLY, { ref: false })]);

const SHOP = 'https://shop.com/';
const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const WEEK = 7 * 24 * HOUR;
// The fake clock's start (createClock).
const T0 = 1_700_000_000_000;

// A frame as webNavigation.getAllFrames lists it.
const frame = (frameId, parentFrameId, documentId, url) => ({ frameId, parentFrameId, documentId, url, documentLifecycle: 'active' });

// A document of a tab record, as CJTabs keeps it: the top one unless over says otherwise.
const docAt = (url, site, over = {}) => ({
  frameId: 0, top: true, prerender: false, url, site, contentReady: true,
  engine: { state: 'nothing', cmp: null, isCosmetic: false, at: 0 }, leftAlone: null, ...over,
});

// A tab record (CJTabs's shape) whose top page is url, in document D, which has reported.
const recordAt = (url, site, over = {}) => ({
  incognito: false, topDocumentId: 'D', topUrl: url, topSite: site, topCommittedAt: null, frameSites: [], unknown: false,
  needsReload: false, mark: null, inflight: null, seenTopDocs: ['D'], docs: { D: docAt(url, site) }, ...over,
});

// tabs: [{id, url, incognito, frames, tab}], tab: more of Chrome's fields (index,
// windowId, splitViewId); records: session `tabs`; sync, local, session: what storage
// holds, in a session the worker has run in already (its start injects nothing).
function setup({ tabs = [{ id: 1, url: SHOP }], records = {}, sync = {}, local = {}, session = {} } = {}) {
  const clock = createClock();
  const chrome = createChrome({ clock });
  Object.assign(chrome._.storage.sync, plain(sync));
  Object.assign(chrome._.storage.local, plain(local));
  Object.assign(chrome._.storage.session, { meta: { startedAt: 0, incognitoReset: false } }, plain(session), { tabs: plain(records) });
  for (const t of tabs) {
    chrome._.addTab({ id: t.id, windowId: t.incognito ? 2 : 1, active: true, incognito: Boolean(t.incognito), url: t.url, ...(t.tab || {}) });
    if (t.frames) chrome._.setFrames(t.id, t.frames);
  }
  const bg = loadBackground({ chrome, clock });
  bg.get('CJState').now = clock.now;
  const h = {
    chrome,
    bg,
    clock,
    // A popup message through background.js's listener; resolves with its reply.
    async message(msg) {
      const reply = await chrome._.emit('runtime.onMessage', msg, POPUP);
      await flush();
      return plain(reply);
    },
    // The popup's GET_SITE_STATUS; session, when given, is the popup session's token (its
    // open time).
    status: (tabId = 1, session) => h.message({ type: 'GET_SITE_STATUS', tabId, ...(session === undefined ? {} : { session }) }),
    // executeScript's calls so far, as given (a func does not clone).
    scripts: () => chrome._.calls.filter((c) => c.api === 'scripting.executeScript').map((c) => c.args[0]),
    record: async (tabId = 1) => plain(await bg.get('CJTabs').getTab(tabId)),
    policy: async (tabId = 1) => plain(await bg.get('CJPolicy').forTab(tabId)),
    autoPauses: (incognito = false) => plain(incognito ? chrome._.storage.session.incognitoAutoPauses : chrome._.storage.local.autoPauses),
  };
  return h;
}

const names = (status) => status.reasons.map((r) => r.reason);

test('active tab: Active here with Something broken', async () => {
  const h = setup({ records: { 1: recordAt(SHOP, 'shop.com') } });
  assert.deepEqual(await h.status(1), {
    site: 'shop.com', url: SHOP, incognito: false, mode: 'active', reasons: [],
    actions: [{ reason: 'active', action: 'something-broken' }], notes: [], paused: false, split: null,
  });
  assert.deepEqual(h.scripts(), [], 'a page that has reported is not probed');
});

test('paused site with a typing note and frame sites', async () => {
  const h = setup({
    tabs: [{ id: 1, url: SHOP, frames: [frame(0, -1, 'D', SHOP), frame(3, 0, 'T', 'https://px.tracker.net/f')] }],
    records: { 1: recordAt(SHOP, 'shop.com', { docs: { D: docAt(SHOP, 'shop.com', { leftAlone: 'typing' }) } }) },
    sync: { pausedSites: ['shop.com'] },
  });
  const status = await h.status(1);
  assert.deepEqual(names(status), ['paused-by-you']);
  assert.deepEqual(status.actions, [{ reason: 'paused-by-you', action: 'resume' }]);
  assert.deepEqual(status.notes, [{ kind: 'left-alone', why: 'typing' }, { kind: 'also-holding', sites: ['tracker.net'] }]);
  assert.deepEqual([status.mode, status.paused, status.site], ['stand-down', true, 'shop.com']);
});

test('notes: banners left alone for typing or a pause, once each; frame sites only while paused, as the tab shows them now', async () => {
  const docs = {
    D: docAt(SHOP, 'shop.com', { leftAlone: 'paused' }),
    E: docAt('https://cmp.net/a', 'cmp.net', { frameId: 4, top: false, leftAlone: 'typing' }),
    F: docAt('https://cmp.net/b', 'cmp.net', { frameId: 5, top: false, leftAlone: 'typing' }),
    G: docAt('https://cmp.net/c', 'cmp.net', { frameId: 6, top: false, leftAlone: 'gone' }),
    H: docAt('https://cmp.net/d', 'cmp.net', { frameId: 7, top: false, leftAlone: 'banners-off-by-you' }),
  };
  // The record knows an old frame site; the tab now shows a tracker.net frame and a shop.com one.
  const frames = [frame(0, -1, 'D', SHOP), frame(4, 0, 'E', 'https://cmp.net/a'), frame(8, 0, 'S', 'https://cdn.shop.com/x'),
    frame(9, 0, 'T', 'https://tracker.net/p')];
  const paused = setup({
    tabs: [{ id: 1, url: SHOP, frames }],
    records: { 1: recordAt(SHOP, 'shop.com', { docs, frameSites: ['shop.com', 'old.net'] }) },
    sync: { pausedSites: ['shop.com'] },
  });
  assert.deepEqual((await paused.status(1)).notes, [
    { kind: 'left-alone', why: 'typing' }, { kind: 'left-alone', why: 'paused' },
    { kind: 'also-holding', sites: ['cmp.net', 'tracker.net'] },
  ]);
  assert.deepEqual((await paused.record(1)).frameSites, ['shop.com', 'old.net'], 'read from getAllFrames, and nothing written');

  // Not paused: no frame sites are held, so none are named.
  const active = setup({ tabs: [{ id: 1, url: SHOP, frames }], records: { 1: recordAt(SHOP, 'shop.com', { docs }) } });
  assert.deepEqual((await active.status(1)).notes, [{ kind: 'left-alone', why: 'typing' }, { kind: 'left-alone', why: 'paused' }]);

  // Paused, with only the top site's frames: nothing else is held.
  const alone = setup({
    tabs: [{ id: 1, url: SHOP, frames: [frame(0, -1, 'D', SHOP), frame(8, 0, 'S', 'https://cdn.shop.com/x')] }],
    records: { 1: recordAt(SHOP, 'shop.com') },
    sync: { pausedSites: ['shop.com'] },
  });
  assert.deepEqual((await alone.status(1)).notes, []);
});

test('no record and executeScript fails: no-access', async () => {
  const h = setup({ tabs: [{ id: 1, url: 'https://x.com/' }] });
  h.chrome._.onExecuteScript(() => { throw new Error('Cannot access contents of the page.'); });
  const status = await h.status(1);
  assert.deepEqual(names(status), ['no-access']);
  assert.deepEqual([status.mode, status.site, status.paused], ['stand-down', 'x.com', false]);
  assert.deepEqual(status.actions, [{ reason: 'no-access', action: 'something-broken' }]);
  const [probe, ...rest] = h.scripts();
  assert.deepEqual(plain(probe.target), { tabId: 1 });
  assert.equal(probe.func(), 1);
  assert.deepEqual(rest, [], 'no second executeScript: nothing is re-injected');

  // A record whose top page never reported (Chrome kept every script out of it) is probed the same way.
  const quiet = setup({
    tabs: [{ id: 1, url: 'https://x.com/' }],
    records: { 1: recordAt('https://x.com/', 'x.com', { docs: {} }) },
  });
  quiet.chrome._.onExecuteScript(() => { throw new Error('Cannot access contents of the page.'); });
  assert.deepEqual(names(await quiet.status(1)), ['no-access']);
  assert.equal(quiet.scripts().length, 1);
});

test('no record and executeScript works: tab-unknown and content.js injected', async () => {
  const h = setup({ tabs: [{ id: 1, url: 'https://x.com/', frames: [frame(0, -1, 'X', 'https://x.com/')] }] });
  h.chrome._.onExecuteScript(() => [{ frameId: 0, documentId: 'X', result: 1 }]);
  const status = await h.status(1);
  assert.deepEqual(names(status), ['tab-unknown']);
  assert.deepEqual(status.actions, [{ reason: 'tab-unknown', action: 'reload-tab' }]);
  assert.equal(status.mode, 'stand-down');
  const scripts = h.scripts();
  assert.deepEqual(plain(scripts[0].target), { tabId: 1 }, 'the probe');
  // Then CJLifecycle.reinjectTab: its own probe of the page, the page scripts, and the cleanup.
  const X = { tabId: 1, documentIds: ['X'] };
  assert.deepEqual(scripts.slice(1).map((s) => [plain(s.target), s.files ? plain(s.files) : typeof s.func]), [
    [X, 'function'],
    [X, ['utils/page-check.js', 'utils/login-signals.js', 'utils/live-detect.js', 'content.js']],
    [X, 'function'],
  ]);
  assert.equal((await h.record(1)).unknown, true);
});

test('a probe the page does not answer within 500 ms: the reply comes, and shows tab-unknown', async () => {
  const h = setup({ tabs: [{ id: 1, url: 'https://x.com/', frames: [frame(0, -1, 'X', 'https://x.com/')] }] });
  h.chrome._.onExecuteScript(() => new Promise(() => {})); // a busy page: no script in it ever finishes
  const reply = within(h.status(1));
  await h.clock.advance(500); // the probe gives up: the page is there, but busy
  await h.clock.advance(500); // and so does CJLifecycle's own, before it flags the tab
  const status = await reply;
  assert.notEqual(status, NO_REPLY, 'a reply came');
  assert.deepEqual(names(status), ['tab-unknown']);
  assert.equal((await h.record(1)).unknown, true);
  assert.ok(h.scripts().some((s) => Array.isArray(s.files) && s.files.includes('content.js')), 'content.js is on its way');
});

test('a message whose handler fails still gets a reply (undefined), and the failure is logged', async () => {
  const h = setup();
  h.bg.get('CJMessages').handle = () => Promise.reject(new Error('handler failed'));
  const warnings = [];
  const warn = console.warn;
  console.warn = (...args) => warnings.push(args);
  let reply;
  try {
    reply = await within(h.message({ type: 'GET_SITE_STATUS', tabId: 1 }));
  } finally {
    console.warn = warn;
  }
  assert.equal(reply, undefined, 'a reply came, with nothing in it');
  assert.equal(warnings.length, 1);
  assert.match(String(warnings[0].at(-1)), /handler failed/);
});

test('chrome:// tab: not-web without probing', async () => {
  const h = setup({ tabs: [{ id: 1, url: 'chrome://version/' }] });
  const status = await h.status(1);
  assert.deepEqual(names(status), ['not-web']);
  assert.deepEqual([status.mode, status.site, status.url, status.paused, status.notes], ['stand-down', null, 'chrome://version/', false, []]);
  assert.deepEqual(status.actions, [{ reason: 'not-web', action: 'something-broken' }]);
  assert.deepEqual(h.scripts(), []);

  // A sign-in provider's page that never reported (Cookie Jar's scripts stay out of it) is not probed either.
  const signin = setup({ tabs: [{ id: 1, url: 'https://accounts.google.com/signin' }] });
  assert.ok(names(await signin.status(1)).includes('signin-page'));
  assert.deepEqual(signin.scripts(), []);

  // Nor is a tab that has gone: there is no page.
  assert.deepEqual(names(await h.status(9)), ['not-web']);
  assert.deepEqual(h.scripts(), []);
});

test('several reasons show together, top first', async () => {
  const sync = { pausedSites: ['shop.com'], preferences: { autoConsent: { enabled: false } } };
  const h = setup({ records: { 1: recordAt(SHOP, 'shop.com') }, sync });
  const status = await h.status(1);
  assert.deepEqual(names(status), ['paused-by-you', 'banners-off-by-you']);
  assert.deepEqual(status.actions, [
    { reason: 'paused-by-you', action: 'resume' }, { reason: 'banners-off-by-you', action: 'something-broken' },
  ]);
  // Exactly what the policy decides for the same input: nothing re-sorted or filtered.
  const decided = h.bg.get('CookieJarPolicy').decide({
    url: SHOP, topUrl: SHOP, incognito: false, now: h.clock.now(),
    prefs: h.bg.get('CookiePrefs').mergePrefs(sync.preferences), pausedSites: ['shop.com'], autoPauses: {},
    tab: { unknown: false, needsReload: false, topCommittedAt: null }, access: 'ok',
  });
  assert.deepEqual({ mode: status.mode, reasons: status.reasons, actions: status.actions }, plain(decided));
  assert.equal(status.paused, true);
});

test("incognito is the decision's, and an incognito tab notes that a restart reset its session's pauses", async () => {
  const reset = { meta: { startedAt: 0, incognitoReset: true } };
  const tabs = [{ id: 1, url: SHOP, incognito: true }, { id: 2, url: 'https://news.org/' }, { id: 3, url: SHOP, incognito: true }];
  // Tab 3's record says regular, where Chrome says incognito: the decision, and so the
  // status, go by the record once it knows the page (task-16-additions item 9).
  const records = {
    1: recordAt(SHOP, 'shop.com', { incognito: true }), 2: recordAt('https://news.org/', 'news.org'), 3: recordAt(SHOP, 'shop.com'),
  };
  const h = setup({ tabs, records, session: reset });
  const incognito = await h.status(1);
  assert.equal(incognito.incognito, true);
  assert.deepEqual(incognito.notes, [{ kind: 'incognito-reset' }]);
  const regular = await h.status(2);
  assert.deepEqual([regular.incognito, regular.notes], [false, []], 'only in incognito');
  assert.deepEqual([(await h.status(3)).incognito, (await h.policy(3)).page.incognito], [false, false]);

  // A tab with no record yet: Chrome's tab says.
  const unknown = setup({ tabs: [{ id: 1, url: SHOP, incognito: true, frames: [frame(0, -1, 'X', SHOP)] }], session: reset });
  unknown.chrome._.onExecuteScript(() => [{ frameId: 0, documentId: 'X', result: 1 }]);
  assert.equal((await unknown.status(1)).incognito, true);

  const quiet = setup({ tabs, records });
  assert.deepEqual((await quiet.status(1)).notes, [], 'no reset, no note');
});

test('RELOAD_TAB reloads only a tab it names', async () => {
  const h = setup();
  const reloads = () => h.chrome._.calls.filter((c) => c.api === 'tabs.reload').map((c) => plain(c.args));
  for (const msg of [{}, { tabId: undefined }, { tabId: null }, { tabId: '1' }, { tabId: 1.5 }]) {
    assert.deepEqual(await h.message({ type: 'RELOAD_TAB', ...msg }), { ok: false }, JSON.stringify(msg));
  }
  assert.deepEqual(reloads(), [], 'tabs.reload(undefined) would reload the active tab');
  assert.deepEqual(await h.message({ type: 'RELOAD_TAB', tabId: 1 }), { ok: true });
  assert.deepEqual(await h.message({ type: 'RELOAD_TAB', tabId: 7 }), { ok: false }, 'a tab that has gone');
  assert.deepEqual(reloads(), [[1], [7]]);
});

// ── Phase 2 (task 16): every reason's actions, Keep paused once, split view, the site ──

// An automatic pause of reason, from an hour ago for a week.
const autoPause = (reason) => ({ reason, since: T0 - HOUR, until: T0 - HOUR + WEEK });
// A sign-in hold on site, as CJHolds keeps it (session `holds`).
const signinHold = (site) => ({ regular: { holds: { [site]: { kind: 'signin', since: T0, until: T0 + 15 * MIN, cap: T0 + HOUR } }, tabs: {}, popups: {} } });
const LOGIN_RETURN = 'https://shop.com/cb?code=z&state=y';

test('every Phase 2 reason comes with all its actions, in order', async () => {
  const until = T0 - HOUR + WEEK;
  const cases = [
    {
      local: { snoozeUntil: T0 + HOUR },
      reasons: [{ reason: 'snoozed', until: T0 + HOUR }],
      actions: [['snoozed', 'resume-now']],
    },
    {
      local: { autoPauses: { 'shop.com': { standDown: autoPause('auto-reloads'), banners: autoPause('auto-banner-loop') } } },
      reasons: [{ reason: 'auto-reloads', until, shown: false }, { reason: 'auto-banner-loop', until, shown: false }],
      actions: [['auto-reloads', 'keep-paused'], ['auto-reloads', 'turn-back-on'], ['auto-banner-loop', 'turn-back-on']],
    },
    {
      local: { autoPauses: { 'shop.com': { standDown: autoPause('auto-redirect-loop'), banners: autoPause('auto-page-covered') } } },
      reasons: [{ reason: 'auto-redirect-loop', until, shown: false }, { reason: 'auto-page-covered', until, shown: false }],
      actions: [
        ['auto-redirect-loop', 'keep-paused'], ['auto-redirect-loop', 'turn-back-on'], ['auto-redirect-loop', 'clear-and-reload'],
        ['auto-page-covered', 'turn-back-on'],
      ],
    },
    {
      local: { autoPauses: { 'shop.com': { banners: autoPause('auto-page-locked') } } },
      reasons: [{ reason: 'auto-page-locked', until, shown: false }],
      actions: [['auto-page-locked', 'turn-back-on']],
    },
    {
      url: LOGIN_RETURN,
      session: { holds: signinHold('shop.com') },
      reasons: [{ reason: 'signin-page', until: null, structural: true }, { reason: 'signin-hold', until: T0 + 15 * MIN }],
      actions: [['signin-page', 'not-signing-in'], ['signin-hold', 'not-signing-in']],
    },
    {
      // A call that ended a second ago, and a capture that stopped then: each holds 60 s more.
      session: {
        live: {
          tabs: { 1: { incognito: false, site: 'shop.com', endedAt: T0 - SEC, frames: {} } },
          presenting: { signature: '', endedAt: T0 - SEC, ignoredSignature: null },
        },
      },
      reasons: [{ reason: 'live-session', until: T0 + 59 * SEC }, { reason: 'presenting', until: T0 + 59 * SEC }],
      actions: [['live-session', 'not-in-call'], ['presenting', 'turn-back-on-now']],
    },
    {
      url: 'http://localhost:3000/',
      reasons: [{ reason: 'local-site', until: null }],
      actions: [['local-site', 'run-on-local-sites']],
    },
    {
      sync: { preferences: { autoApply: false } },
      reasons: [{ reason: 'cookies-off-by-you', until: null }],
      actions: [['cookies-off-by-you', 'turn-on']],
    },
  ];
  for (const c of cases) {
    const url = c.url || SHOP;
    const site = url.startsWith('http://localhost') ? 'localhost' : 'shop.com';
    const h = setup({ tabs: [{ id: 1, url }], records: { 1: recordAt(url, site) }, local: c.local, sync: c.sync, session: c.session });
    const status = await h.status(1);
    const label = c.reasons.map((r) => r.reason).join(', ');
    assert.deepEqual(status.reasons, c.reasons, label);
    assert.deepEqual(status.actions, c.actions.map(([reason, action]) => ({ reason, action })), label);
  }
});

// PC14 and task-16-round-1-findings I1: the popup session that first shows an automatic pause
// (its token: the popup's open time, at or before the stamp) is offered Keep paused for as
// long as it lasts, its later replies too; a later session, or a reply with no token, is not.
test('the first status that shows an automatic pause stamps it shown, once; that popup session keeps Keep paused, later sessions get none', async () => {
  const until = T0 - HOUR + WEEK;
  const pauses = { 'shop.com': { standDown: autoPause('auto-redirect-loop'), banners: autoPause('auto-page-covered') } };
  const opened = T0 - SEC; // the first popup session's token
  for (const incognito of [false, true]) {
    const stored = incognito ? { session: { incognitoAutoPauses: pauses } } : { local: { autoPauses: pauses } };
    const h = setup({ tabs: [{ id: 1, url: SHOP, incognito }], records: { 1: recordAt(SHOP, 'shop.com', { incognito }) }, ...stored });
    const first = await h.status(1, opened);
    assert.deepEqual(first.reasons, [
      { reason: 'auto-redirect-loop', until, shown: false }, { reason: 'auto-page-covered', until, shown: false },
    ]);
    assert.deepEqual(first.actions.map((a) => a.action), ['keep-paused', 'turn-back-on', 'clear-and-reload', 'turn-back-on']);
    // The reply stamped each kind it showed, once (CJBreakage.markShown, PC14).
    const shownAt = h.clock.now();
    const stamped = {
      'shop.com': { standDown: { ...pauses['shop.com'].standDown, shownAt }, banners: { ...pauses['shop.com'].banners, shownAt } },
    };
    assert.deepEqual(h.autoPauses(incognito), stamped, incognito ? 'incognito' : 'regular');

    // The same session asks again (its tab finished loading, say): Keep paused stays, and the
    // stamp is not moved.
    await h.clock.advance(MIN);
    const again = await h.status(1, opened);
    assert.deepEqual(again.reasons, first.reasons, 'the same session');
    assert.deepEqual(again.actions, first.actions, 'Keep paused still offered');
    assert.deepEqual(h.autoPauses(incognito), stamped, 'stamped once');

    // A later session, opened after the stamp, and a reply with no token: no Keep paused.
    const noKeep = [
      { reason: 'auto-redirect-loop', action: 'turn-back-on' }, { reason: 'auto-redirect-loop', action: 'clear-and-reload' },
      { reason: 'auto-page-covered', action: 'turn-back-on' },
    ];
    for (const later of [await h.status(1, shownAt + SEC), await h.status(1)]) {
      assert.deepEqual(later.reasons, [
        { reason: 'auto-redirect-loop', until, shown: true }, { reason: 'auto-page-covered', until, shown: true },
      ]);
      assert.deepEqual(later.actions, noKeep, 'no keep-paused');
    }
    assert.deepEqual(h.autoPauses(incognito), stamped, 'stamped once');
  }

  // A status with no automatic reason stamps nothing; one that shows only the banners kind
  // stamps only that kind.
  const quiet = setup({ local: { autoPauses: { 'other.net': { standDown: autoPause('auto-reloads') } } }, records: { 1: recordAt(SHOP, 'shop.com') } });
  assert.deepEqual(names(await quiet.status(1)), []);
  assert.equal(quiet.autoPauses()['other.net'].standDown.shownAt, undefined);
});

// task-16-round-1-findings I1 (the review's M4): the stamp is a side effect of the reply. A
// write that fails is logged, and the reply still comes, offering Keep paused as for a pause
// not stamped yet; the next reply stamps it.
test('a stamp that cannot be written still gives the status, with Keep paused; the next reply stamps it', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const until = T0 - HOUR + WEEK;
  const h = setup({ local: { autoPauses: { 'shop.com': { standDown: autoPause('auto-reloads') } } }, records: { 1: recordAt(SHOP, 'shop.com') } });
  h.chrome._.failNextSet('local', new Error('IO error: the disk is full'));
  const first = await h.status(1, T0 - SEC);
  assert.deepEqual(first && first.reasons, [{ reason: 'auto-reloads', until, shown: false }]);
  assert.deepEqual(first.actions.map((a) => a.action), ['keep-paused', 'turn-back-on']);
  assert.equal(h.autoPauses()['shop.com'].standDown.shownAt, undefined, 'not stamped');
  assert.equal(warn.mock.callCount(), 1, 'the failed write is logged');

  await h.clock.advance(MIN);
  const next = await h.status(1, T0 + SEC);
  assert.deepEqual(next.actions.map((a) => a.action), ['keep-paused', 'turn-back-on'], 'the first stamped reply offers it');
  assert.equal(h.autoPauses()['shop.com'].standDown.shownAt, T0 + MIN, 'stamped now');
});

test('split view: two tabs sharing a splitViewId give both sites', async () => {
  const NEWS = 'https://news.org/a';
  const tabs = [
    { id: 1, url: SHOP, tab: { index: 1, splitViewId: 7 } },
    { id: 2, url: NEWS, tab: { index: 0, splitViewId: 7 } },
    { id: 3, url: 'https://other.net/', tab: { index: 2, splitViewId: -1 } },
    { id: 4, url: 'https://more.net/', tab: { index: 3, splitViewId: -1 } },
    // A split whose other pane is in no tab of this window, and a tab from before split view.
    { id: 5, url: 'https://alone.net/', tab: { index: 4, splitViewId: 9 } },
    { id: 6, url: 'https://old.net/', tab: { index: 5 } },
    { id: 7, url: 'https://elsewhere.net/', tab: { index: 0, windowId: 3, splitViewId: 9 } },
  ];
  const records = Object.fromEntries(tabs.map((t) => [t.id, recordAt(t.url, new URL(t.url).hostname)]));
  const h = setup({ tabs, records });
  const both = { tabs: [{ tabId: 2, site: 'news.org' }, { tabId: 1, site: 'shop.com' }] };
  assert.deepEqual((await h.status(1)).split, both, 'the panes left to right');
  assert.deepEqual((await h.status(2)).split, both);
  for (const id of [3, 5, 6, 7]) assert.equal((await h.status(id)).split, null, `tab ${id}`);
});

// task-16-additions item 9: the site the status names is the one its reasons are about.
test("on Chrome's error page after a link from a paused site, the status names the paused site, and Resume ends its pause", async () => {
  const A = 'https://a.test/page';
  const ERROR = 'https://b.test/missing';
  // A link from A failed: Chrome shows its error page at the link's URL, with no commit.
  const h = setup({ tabs: [{ id: 1, url: ERROR }], records: { 1: recordAt(A, 'a.test') }, sync: { pausedSites: ['a.test'] } });
  const status = await h.status(1);
  assert.deepEqual([status.site, status.url, status.paused, names(status)], ['a.test', ERROR, true, ['paused-by-you']]);
  assert.deepEqual(await h.message({ type: 'RESUME_SITE', site: status.site, incognito: status.incognito }), { ok: true });
  const after = await h.status(1);
  assert.deepEqual([after.site, after.paused, names(after)], ['a.test', false, []]);
  // The decision says which page it was made for.
  assert.deepEqual((await h.policy(1)).page, { url: A, incognito: false });
});

// Every action acts on the site whose reasons the status shows (item 9's why): the ‖
// button's and G7's pause, and "Not signing in?", which the popup names that site for.
test("on Chrome's error page, PAUSE_SITE pauses the site the status names, not the failed URL's", async () => {
  const A = 'https://a.test/page';
  const ERROR = 'https://b.test/missing';
  const h = setup({ tabs: [{ id: 1, url: ERROR }], records: { 1: recordAt(A, 'a.test') } });
  assert.equal((await h.status(1)).site, 'a.test');
  assert.deepEqual(await h.message({ type: 'PAUSE_SITE', tabId: 1 }), { site: 'a.test', synced: true });
  const after = await h.status(1);
  assert.deepEqual([after.site, after.paused, names(after)], ['a.test', true, ['paused-by-you']]);
  assert.deepEqual(plain(h.chrome._.storage.sync.pausedSites), ['a.test']);
});

test("split view: a pane on Chrome's error page is named by the site its status names, the one PAUSE_SITE pauses", async () => {
  const A = 'https://a.test/page';
  const tabs = [
    { id: 1, url: SHOP, tab: { index: 0, splitViewId: 7 } },
    { id: 2, url: 'https://b.test/missing', tab: { index: 1, splitViewId: 7 } },
  ];
  const h = setup({ tabs, records: { 1: recordAt(SHOP, 'shop.com'), 2: recordAt(A, 'a.test') } });
  assert.deepEqual((await h.status(1)).split, { tabs: [{ tabId: 1, site: 'shop.com' }, { tabId: 2, site: 'a.test' }] });
  assert.deepEqual(await h.message({ type: 'PAUSE_SITE', tabId: 2 }), { site: 'a.test', synced: true });
});

test("on Chrome's error page, Not signing in? ends the sign-in hold of the site the status names", async () => {
  const A = 'https://a.test/account';
  const ERROR = 'https://b.test/missing';
  const h = setup({ tabs: [{ id: 1, url: ERROR }], records: { 1: recordAt(A, 'a.test') }, session: { holds: signinHold('a.test') } });
  const status = await h.status(1);
  assert.deepEqual([status.site, names(status)], ['a.test', ['signin-hold']]);
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason: 'signin-hold' }), { ok: true });
  const after = await h.status(1);
  assert.deepEqual([after.site, names(after)], ['a.test', []]);
});
