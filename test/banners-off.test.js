// "Answered here", Choose again, and banners off per site (CJBannersOff; spec 5.9 and 5.11,
// D-28, story E5). A banner the engine answered (an optOutResult that succeeded, not a hide)
// is recorded for the tab's site, with its platform and date, and the status says so there,
// with "Choose again on this site". That runs only on the person's click: CHOOSE_AGAIN, from
// one of Cookie Jar's own pages, for the tab's own site. It deletes the site's consent-state
// cookies in the tab's store, partitions included, and turns banner handling off for the
// site: sync bannersOffSites, local unsyncedBannersOff when sync is full, session
// incognitoBannersOff in incognito. Turn back on ends it, in the context it is asked in
// (sync's and the unsynced list, or the incognito session's). A choice synced in from another
// device applies live. Driven through background.js's listeners against the chrome stub
// and the fake clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadBackground, ROOT } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';

// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => (value === undefined ? undefined : structuredClone(value));
// Lets every queued promise chain finish; the fake clock's timers wait for advance().
const flush = () => new Promise((resolve) => setImmediate(resolve));

const SEC = 1000;
const DAY = 24 * 60 * 60 * SEC;
// The fake clock's start (createClock).
const T0 = 1_700_000_000_000;
// A cookie's expiry (s), far beyond the fake clock.
const FAR = 1_800_000_000;
const A = 'a.test';
const A_URL = 'https://www.a.test/watch';
const B_URL = 'https://b.test/';
// The popup page, as a message's sender: one of Cookie Jar's own pages.
const POPUP = { url: 'chrome-extension://cookiejar-test/popup/popup.html' };
const TURN = 'site-banners-off-by-you';
// The answer a page gives to the covered-page check's samples (CJPageCheck): nothing covered.
const CLEAR = { readyState: 'complete', cover: { covered: false, layerKey: null }, locked: false };

// A cookie as chrome.cookies reports it.
const cookie = (name, domain, extra = {}) => ({
  name, value: '1', domain, path: '/', secure: false, httpOnly: false, hostOnly: !domain.startsWith('.'),
  session: false, expirationDate: FAR, sameSite: 'lax', storeId: '0', ...extra,
});
// Partitions under a.test and b.test.
const P_A = { hasCrossSiteAncestor: true, topLevelSite: 'https://a.test' };
const P_B = { hasCrossSiteAncestor: true, topLevelSite: 'https://b.test' };
// A sub-frame of the tab's top document, as webNavigation.getAllFrames lists it.
const frame = (frameId, documentId, url) => ({ frameId, parentFrameId: 0, documentId, url, documentLifecycle: 'active', frameType: 'sub_frame' });

// sync, local, session and cookies: what the browser holds when the worker starts, in a
// session the worker has run in already (its start re-injects nothing). Window 1 is a
// regular one, window 2 an incognito one.
function setup({ sync = {}, local = {}, session = {}, cookies = [] } = {}) {
  const clock = createClock();
  const chrome = createChrome({ clock });
  Object.assign(chrome._.storage.sync, plain(sync));
  Object.assign(chrome._.storage.local, plain(local));
  Object.assign(chrome._.storage.session, { meta: { startedAt: 0, incognitoReset: false } }, plain(session));
  chrome._.addWindow({ id: 1, incognito: false, type: 'normal' });
  chrome._.addWindow({ id: 2, incognito: true, type: 'normal' });
  chrome._.setCookies(cookies);
  // The pages: no one types, and nothing covers them.
  const sent = [];
  chrome._.onTabMessage((tabId, msg, options) => {
    sent.push(plain({ tabId, msg, options }));
    if (msg.type === 'GET_INPUT_STATE') return { inputSeen: false };
    if (msg.type === 'GET_PAGE_STATE') return msg.op === 'snapshot' ? { ok: true } : CLEAR;
    return undefined;
  });
  const bg = loadBackground({ chrome, clock });
  bg.get('CJState').now = clock.now;
  const scriptCalls = () => chrome._.calls.filter((c) => c.api === 'scripting.executeScript').map((c) => c.args[0]);
  const h = {
    clock,
    chrome,
    bg,
    get CJBannersOff() { return bg.get('CJBannersOff'); },
    ready: () => bg.get('CJState').ready,
    async emit(event, ...args) {
      await chrome._.emit(event, ...args);
      await flush();
    },
    // A message through background.js's listener, from the popup unless sender says
    // otherwise; resolves with its reply.
    async message(msg, sender = POPUP) {
      const reply = await chrome._.emit('runtime.onMessage', msg, sender);
      await flush();
      return plain(reply);
    },
    // The tab's page at url loads: its top document (documentId, T<tabId> unless given)
    // commits, with frames under it, and the engine starts in each (init).
    async open(tabId, url, { incognito = false, documentId = `T${tabId}`, frames = [] } = {}) {
      chrome._.addTab({ id: tabId, windowId: incognito ? 2 : 1, active: false, incognito, url });
      chrome._.setFrames(tabId, [{ frameId: 0, parentFrameId: -1, documentId, url, documentLifecycle: 'active', frameType: 'outermost_frame' }, ...frames]);
      await h.emit('webNavigation.onCommitted', {
        tabId, frameId: 0, parentFrameId: -1, documentId, url, documentLifecycle: 'active', frameType: 'outermost_frame',
        transitionType: 'link', transitionQualifiers: [], timeStamp: 0,
      });
      for (const f of chrome._.frames.get(tabId)) {
        if (/^https?:/.test(f.url)) await h.engine(tabId, { type: 'init', url: f.url }, f.documentId);
      }
    },
    // The document documentId of the tab (its top one by default), as a message's sender.
    sender(tabId, documentId = chrome._.frames.get(tabId)[0].documentId) {
      const tab = plain(chrome._.tabs.get(tabId));
      const f = chrome._.frames.get(tabId).find((x) => x.documentId === documentId);
      return { tab, frameId: f.frameId, documentId, url: f.url, origin: new URL(f.url).origin, documentLifecycle: 'active' };
    },
    // An engine message from the tab's document (its top one by default).
    engine(tabId, msg, documentId) {
      return h.message(msg, h.sender(tabId, documentId));
    },
    // The engine finds the banner of platform cmp in the tab's document (its top one by
    // default), Cookie Jar sends optOut, and the engine reports its result: answered, it
    // then reports done (hidden only for a cosmetic rule's platform).
    async answer(tabId, cmp, { result = true, documentId, isCosmetic = false, hidOnly } = {}) {
      const url = h.sender(tabId, documentId).url;
      await h.engine(tabId, { type: 'popupFound', cmp, url }, documentId);
      await h.engine(tabId, { type: 'optOutResult', cmp, result, scheduleSelfTest: false, url, ...(hidOnly ? { hidOnly } : {}) }, documentId);
      if (result) await h.engine(tabId, { type: 'autoconsentDone', cmp, isCosmetic, url, ...(hidOnly ? { hidOnly } : {}) }, documentId);
    },
    status: (tabId) => h.message({ type: 'GET_SITE_STATUS', tabId }),
    // The policy's reasons for the tab's page, and for a frame at url in it.
    reasons: async (tabId) => plain(await bg.get('CJPolicy').forTab(tabId)).reasons.map((r) => r.reason),
    frameReasons: async (tabId, url) => plain(await bg.get('CJPolicy').forFrame(tabId, url, {})).reasons.map((r) => r.reason),
    // The engine's config.enabled in each initResp so far, with where it went.
    inits: () => sent.filter((s) => s.msg.type === 'initResp').map((s) => [s.tabId, s.options.documentId, s.msg.config.enabled]),
    // Where the engine's styles were taken out ({tabId, documentIds}), in call order.
    styleTargets: () => scriptCalls().filter((c) => c.func.name === 'removeStyleElements').map((c) => plain(c.target)),
    // The functions run in pages, by name.
    scripts: () => scriptCalls().map((c) => c.func.name),
    reloads: () => chrome._.calls.filter((c) => c.api === 'tabs.reload').map((c) => c.args[0]),
    cookieNames: () => chrome._.cookies.map((c) => `${c.name}@${c.domain}:${c.storeId}${c.partitionKey ? ` in ${c.partitionKey.topLevelSite}` : ''}`).sort(),
    sync: () => plain(chrome._.storage.sync),
    local: () => plain(chrome._.storage.local),
    session: () => plain(chrome._.storage.session),
  };
  return h;
}

test('an optOut that succeeded records the site as answered, with platform and date; 501 sites keep the 500 most recent', async () => {
  // 500 sites answered before, a second apart, site0.test the longest ago.
  const before = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`site${i}.test`, { platform: 'onetrust', at: T0 - (500 - i) * SEC }]));
  const h = setup({ local: { answered: before } });
  await h.ready();
  await h.open(1, A_URL);
  await h.answer(1, 'truyo');
  let answered = h.local().answered;
  assert.equal(Object.keys(answered).length, 500);
  assert.deepEqual(answered[A], { platform: 'truyo', at: T0 }, "the tab's site, its platform and the time");
  assert.equal(answered['site0.test'], undefined, 'the site answered longest ago went');
  assert.deepEqual(answered['site1.test'], before['site1.test']);
  // On the site, the status says so, with Choose again.
  assert.deepEqual((await h.status(1)).notes, [{ kind: 'answered', at: T0, platform: 'truyo', action: 'choose-again' }]);

  // A day later, a site answered before is answered again: its record is now, and no other goes.
  await h.clock.advance(DAY);
  await h.open(2, 'https://www.site1.test/');
  await h.answer(2, 'onetrust');
  answered = h.local().answered;
  assert.equal(Object.keys(answered).length, 500);
  assert.deepEqual(answered['site1.test'], { platform: 'onetrust', at: T0 + DAY });
  assert.deepEqual(answered['site2.test'], before['site2.test']);

  // A Sourcepoint frame's answer is the tab's site's: the page's consent is the site's.
  await h.open(3, 'https://news.test/', { frames: [frame(1, 'F3', 'https://cmp.consent.test/index.html?message_id=1')] });
  await h.answer(3, 'Sourcepoint-frame', { documentId: 'F3' });
  assert.deepEqual(h.local().answered['news.test'], { platform: 'Sourcepoint-frame', at: T0 + DAY });
  assert.equal(h.local().answered['consent.test'], undefined);

  // Nothing for an optOut that failed, nor for a banner the engine only hid (a cosmetic
  // rule's platform: a hide stores no answer), and no note on those sites.
  await h.open(4, 'https://failed.test/');
  await h.answer(4, 'truyo', { result: false });
  await h.open(5, 'https://hidden.test/');
  await h.answer(5, 'cwarn', { isCosmetic: true });
  answered = h.local().answered;
  assert.equal(answered['failed.test'], undefined);
  assert.equal(answered['hidden.test'], undefined);
  assert.deepEqual((await h.status(4)).notes, []);
  assert.deepEqual((await h.status(5)).notes, []);
  // Nor for a rule that can click but only hid the banner here (webflow with no deny button).
  await h.open(16, 'https://branch.test/');
  await h.answer(16, 'webflow', { hidOnly: true });
  assert.equal(h.local().answered['branch.test'], undefined);
  assert.deepEqual((await h.status(16)).notes, []);
  assert.equal((await h.bg.get('CJTabs').getTab(16)).docs[h.sender(16).documentId].engine.isCosmetic, true, 'the page checks see a hide');
  // Nor for a page still prerendering, which the person has not seen.
  await h.open(9, 'https://prerendered.test/');
  await h.message({ type: 'optOutResult', cmp: 'truyo', result: true, scheduleSelfTest: false, url: 'https://prerendered.test/' },
    { ...h.sender(9), documentLifecycle: 'prerender' });
  assert.equal(h.local().answered['prerendered.test'], undefined);

  // An incognito tab's answer is kept in session storage, and shown only in incognito.
  await h.open(6, 'https://private.test/', { incognito: true });
  await h.answer(6, 'truyo');
  assert.deepEqual(h.session().incognitoAnswered, { 'private.test': { platform: 'truyo', at: T0 + DAY } });
  assert.equal(h.local().answered['private.test'], undefined);
  assert.deepEqual((await h.status(6)).notes, [{ kind: 'answered', at: T0 + DAY, platform: 'truyo', action: 'choose-again' }]);
  await h.open(7, 'https://www.a.test/', { incognito: true });
  assert.deepEqual((await h.status(7)).notes, [], "the regular record of a.test is not the incognito store's answer");
  await h.open(8, 'https://private.test/');
  assert.deepEqual((await h.status(8)).notes, [], 'nor the incognito one outside incognito');

  // A tab gone before its answer is recorded counts as an incognito one: what cannot be told
  // reaches no disk.
  await h.open(10, 'https://gone.test/');
  const gone = h.sender(10);
  h.chrome._.tabs.delete(10);
  await h.message({ type: 'optOutResult', cmp: 'truyo', result: true, scheduleSelfTest: false, url: 'https://gone.test/' }, gone);
  assert.equal(h.local().answered['gone.test'], undefined);
  assert.deepEqual(h.session().incognitoAnswered['gone.test'], { platform: 'truyo', at: T0 + DAY });
});

// The state this task adds has a bound (global constraints): answered keeps 500 sites, and a
// platform's name is cut to 100 characters.
test('answered stays small at its bound: 500 sites with the longest names, each platform name at most 100 characters', async () => {
  const label = (i) => `${String(i).padStart(3, '0')}${'x'.repeat(60)}`; // 63 characters, the longest a label can be
  const longSite = (i) => `${label(i)}.${'y'.repeat(63)}.${'z'.repeat(63)}.${'w'.repeat(56)}.test`; // 253 characters
  const before = Object.fromEntries(Array.from({ length: 499 }, (_, i) => [longSite(i), { platform: 'p'.repeat(100), at: T0 - (500 - i) * SEC }]));
  const h = setup({ local: { answered: before } });
  await h.ready();
  // A page on a site that is one long label, whose engine reports a 1000-character platform.
  const site = `${label(999)}.test`;
  await h.open(1, `https://${site}/`);
  await h.answer(1, 'q'.repeat(1000));
  const answered = h.local().answered;
  assert.equal(Object.keys(answered).length, 500);
  assert.deepEqual(answered[site], { platform: 'q'.repeat(100), at: T0 });
  const most = 500 * JSON.stringify({ [longSite(0)]: { platform: 'p'.repeat(100), at: T0 } }).length;
  assert.ok(JSON.stringify(answered).length <= most, `${JSON.stringify(answered).length} characters, at most ${most}`);
  assert.ok(most < 210_000, `${most}`);
});

test("CHOOSE_AGAIN deletes only the site's consent-state cookies in the tab's store, partitions included, and turns banners off for the site", async () => {
  const h = setup({
    local: { answered: { [A]: { platform: 'truyo', at: T0 - DAY } } },
    cookies: [
      // The site's consent state: its own, on its hosts and paths, and a platform's partitioned under it.
      cookie('OptanonConsent', '.a.test'),
      cookie('OptanonAlertBoxClosed', 'www.a.test', { path: '/watch' }),
      cookie('cc_cookie', 'a.test'),
      cookie('euconsent-v2', 'cmp.example', { secure: true, sameSite: 'no_restriction', partitionKey: P_A }),
      // The site's sign-in, security, load-balancing, queue and tracking cookies stay.
      cookie('__Host-sid', 'www.a.test', { secure: true }),
      cookie('__Secure-x', '.a.test', { secure: true }),
      cookie('sid', 'a.test'),
      cookie('cf_clearance', '.a.test'),
      cookie('AWSALB', 'www.a.test'),
      cookie('QueueITAccepted-x', '.a.test'),
      cookie('_fbp', '.a.test'),
      // A widget's consent cookie partitioned under the site, whose removal would take the
      // widget's own of that name too: both stay.
      cookie('CONSENT', 'video.example', { secure: true, sameSite: 'no_restriction', partitionKey: P_A }),
      cookie('CONSENT', 'video.example', { secure: true, sameSite: 'no_restriction' }),
      // The incognito store's, another site's, and one partitioned under another site stay.
      cookie('OptanonConsent', '.a.test', { storeId: '1' }),
      cookie('OptanonConsent', '.b.test'),
      cookie('euconsent-v2', 'cmp.example', { secure: true, sameSite: 'no_restriction', partitionKey: P_B }),
    ],
  });
  await h.ready();
  await h.open(1, A_URL, { frames: [frame(1, 'F1', 'https://ads.other.test/')] });
  await h.open(2, B_URL, { frames: [frame(1, 'F2', 'https://embed.a.test/player'), frame(2, 'G2', 'https://ads.other.test/')] });
  assert.deepEqual((await h.status(1)).notes, [{ kind: 'answered', at: T0 - DAY, platform: 'truyo', action: 'choose-again' }]);
  // The deletions go through Reset's own function, CJCookies.clearSiteCookies, limited to
  // the consent-state names (task-18-rulings-1, ruling 1): Cookie Jar has one way to delete a
  // site's cookies, and CJBannersOff calls no chrome.cookies API of its own.
  const CJCookies = h.bg.get('CJCookies');
  const clearSiteCookies = CJCookies.clearSiteCookies;
  const clears = [];
  CJCookies.clearSiteCookies = (...args) => { clears.push(args); return clearSiteCookies(...args); };
  assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'worker/banners-off.js'), 'utf8'), /chrome\.cookies\./);

  const scriptsBefore = h.scripts().length;
  assert.deepEqual(await h.message({ type: 'CHOOSE_AGAIN', site: A, tabId: 1 }), { ok: true, deleted: 4, synced: true });
  assert.deepEqual(clears.map(([site, storeId]) => [site, storeId]), [[A, '0']]);
  const { only } = clears[0][2];
  assert.deepEqual(['cc_cookie', 'OptanonConsent', 'euconsent-v2', 'gdpr.sid', 'sid', '_fbp', 'cf_clearance'].map((name) => only(cookie(name, A))),
    [true, true, true, false, false, false, false]);
  assert.deepEqual(h.cookieNames(), [
    'AWSALB@www.a.test:0', 'CONSENT@video.example:0', 'CONSENT@video.example:0 in https://a.test', 'OptanonConsent@.a.test:1',
    'OptanonConsent@.b.test:0', 'QueueITAccepted-x@.a.test:0', '__Host-sid@www.a.test:0', '__Secure-x@.a.test:0',
    '_fbp@.a.test:0', 'cf_clearance@.a.test:0', 'euconsent-v2@cmp.example:0 in https://b.test', 'sid@a.test:0',
  ]);
  assert.deepEqual(h.sync().bannersOffSites, [A]);
  // The engine's styles leave the site's pages: every frame of the tab whose page is on the
  // site, and the site's frame in another tab. Nothing else runs in a page (its localStorage
  // is never touched), and no tab reloads.
  assert.deepEqual(h.styleTargets(), [{ tabId: 1, documentIds: ['T1', 'F1'] }, { tabId: 2, documentIds: ['F2'] }]);
  assert.deepEqual(h.scripts().slice(scriptsBefore), ['removeStyleElements', 'removeStyleElements']);
  assert.deepEqual(h.reloads(), []);
  // The site's banners are the person's now, and Cookie Jar's answer is gone with its cookies.
  assert.equal(h.local().answered[A], undefined);
  const status = await h.status(1);
  assert.deepEqual([status.mode, status.reasons, status.actions, status.notes], [
    'banners-off', [{ reason: TURN, until: null }], [{ reason: TURN, action: 'turn-back-on' }], [{ kind: 'no-banner-back' }],
  ]);
  assert.deepEqual(await h.reasons(2), [], "the other site's page is not");
  assert.deepEqual(await h.frameReasons(2, 'https://embed.a.test/player'), [TURN], "the site's frame in it is left to the person too");
});

test("CHOOSE_AGAIN answers only Cookie Jar's own pages, for the tab's own site: anything else deletes and writes nothing", async () => {
  const h = setup({ cookies: [cookie('OptanonConsent', '.a.test'), cookie('OptanonConsent', '.b.test')] });
  await h.ready();
  await h.open(1, A_URL);
  await h.open(2, 'chrome://newtab/');
  const all = h.cookieNames();
  // Not from one of Cookie Jar's own pages: no reply at all (CJMessages.handle). From one, {ok: false}.
  for (const [msg, sender, reply, why] of [
    [{ type: 'CHOOSE_AGAIN', site: A, tabId: 1 }, h.sender(1), undefined, 'from the page itself'],
    [{ type: 'CHOOSE_AGAIN', site: A, tabId: 1 }, {}, undefined, 'from no page'],
    [{ type: 'CHOOSE_AGAIN', site: 'b.test', tabId: 1 }, POPUP, { ok: false }, 'for a site the tab is not on'],
    [{ type: 'CHOOSE_AGAIN', tabId: 1 }, POPUP, { ok: false }, 'for no site'],
    [{ type: 'CHOOSE_AGAIN', site: A }, POPUP, { ok: false }, 'for no tab'],
    [{ type: 'CHOOSE_AGAIN', site: A, tabId: 99 }, POPUP, { ok: false }, 'for a tab that is gone'],
    [{ type: 'CHOOSE_AGAIN', site: 'newtab', tabId: 2 }, POPUP, { ok: false }, 'on a page that is not on the web'],
  ]) {
    assert.deepEqual(await h.message(msg, sender), reply, why);
  }
  assert.deepEqual(h.cookieNames(), all);
  assert.equal(h.sync().bannersOffSites, undefined);
  assert.equal(h.local().unsyncedBannersOff, undefined);
  assert.deepEqual(h.styleTargets(), []);
});

test("CHOOSE_AGAIN in an incognito tab deletes the incognito store's consent cookies and keeps the choice in that session", async () => {
  const h = setup({ cookies: [cookie('OptanonConsent', '.a.test'), cookie('OptanonConsent', '.a.test', { storeId: '1' })] });
  await h.ready();
  await h.open(1, A_URL);
  await h.open(2, A_URL, { incognito: true });
  assert.deepEqual(await h.message({ type: 'CHOOSE_AGAIN', site: A, tabId: 2 }), { ok: true, deleted: 1, synced: true });
  assert.deepEqual(h.cookieNames(), ['OptanonConsent@.a.test:0']);
  assert.deepEqual(h.session().incognitoBannersOff, [A]);
  assert.equal(h.sync().bannersOffSites, undefined);
  assert.equal(h.local().unsyncedBannersOff, undefined);
  assert.deepEqual(h.styleTargets(), [{ tabId: 2, documentIds: ['T2'] }], 'only incognito tabs');
  assert.deepEqual(await h.reasons(2), [TURN]);
  assert.deepEqual(await h.reasons(1), [], 'the regular tab is not affected');
});

test('a banners-off site is site-banners-off-by-you with Turn back on, and the engine is told enabled: false there', async () => {
  const h = setup({
    sync: { bannersOffSites: [A] },
    local: { answered: { [A]: { platform: 'truyo', at: T0 - DAY } } },
  });
  await h.ready();
  // Tab 2's page is on another site, with a.test's Sourcepoint frame in it, where the engine
  // runs while Cookie Jar is active there (as it does in tab 3's frame of c.test).
  await h.open(1, A_URL);
  await h.open(2, B_URL, { frames: [frame(1, 'F2', 'https://cmp.a.test/index.html?message_id=1')] });
  await h.open(3, 'https://c.test/', { frames: [frame(1, 'F3', 'https://cmp.c.test/index.html?message_id=1')] });
  assert.deepEqual(h.inits(), [[1, 'T1', false], [2, 'T2', true], [2, 'F2', false], [3, 'T3', true], [3, 'F3', true]]);
  const status = await h.status(1);
  assert.deepEqual([status.mode, status.reasons, status.actions], ['banners-off', [{ reason: TURN, until: null }], [{ reason: TURN, action: 'turn-back-on' }]]);
  assert.deepEqual(status.notes, [{ kind: 'no-banner-back' }], 'no answered note while the banners are the person\'s');

  // Turn back on, from the popup: the person's banners-off ends for the site the status names.
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason: TURN }), { ok: true });
  assert.deepEqual(h.sync().bannersOffSites, []);
  const after = await h.status(1);
  assert.deepEqual([after.mode, after.reasons, after.notes], ['active', [], [{ kind: 'answered', at: T0 - DAY, platform: 'truyo', action: 'choose-again' }]]);
  await h.open(1, A_URL, { documentId: 'T1b' });
  assert.deepEqual(h.inits().at(-1), [1, 'T1b', true], "the engine runs on the site's next page");

  // From the full page, by site, in the context it names (task-18-rulings-1, rulings 2 and
  // 3): an incognito one clears the site from the incognito session's list, lifts the regular
  // choice for this incognito session (session incognitoBannersOn), and writes nothing to
  // sync or local; a regular one clears it from sync's list and the unsynced one, the lift
  // goes with them, and the incognito session's own choice stays. Another site's choice stays.
  const lists = () => [h.sync().bannersOffSites, h.local().unsyncedBannersOff, h.session().incognitoBannersOff, h.session().incognitoBannersOn];
  const writes = () => h.chrome._.calls.filter((c) => c.api === 'storage.sync.set' || c.api === 'storage.local.set').length;
  await h.chrome.storage.sync.set({ bannersOffSites: [A, 'c.test'] });
  await h.chrome.storage.local.set({ unsyncedBannersOff: [A] });
  await h.chrome.storage.session.set({ incognitoBannersOff: [A, 'c.test'] });
  const before = writes();
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', site: A, incognito: true, reason: TURN }), { ok: true });
  assert.deepEqual(lists(), [[A, 'c.test'], [A], ['c.test'], [A]]);
  assert.equal(writes(), before, 'nothing is written to sync or local');
  await h.chrome.storage.session.set({ incognitoBannersOff: [A, 'c.test'] });
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', site: A, incognito: false, reason: TURN }), { ok: true });
  assert.deepEqual(lists(), [['c.test'], [], [A, 'c.test'], []]);

  // A page cannot turn it back on (it gets no reply), nor can a message with no site; nothing changes.
  await h.chrome.storage.sync.set({ bannersOffSites: [A, 'c.test'] });
  assert.equal(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason: TURN }, h.sender(1)), undefined);
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', site: '*', incognito: false, reason: TURN }), { ok: false });
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 99, reason: TURN }), { ok: false });
  assert.deepEqual(h.sync().bannersOffSites, [A, 'c.test']);
});

// task-18-rulings-1, rulings 2 and 3: Turn back on ends the choice of its own context. In
// incognito it also lifts a regular window's choice for this incognito session (session
// incognitoBannersOn), as resuming a pause there lifts a regular pause (incognitoResumes).
test("Turn back on in incognito ends the session's choice and lifts the regular one there, writing nothing to sync or local; in a regular window it ends sync's and the unsynced one, not the session's", async () => {
  const h = setup({ sync: { bannersOffSites: [A] }, local: { unsyncedBannersOff: [A] }, session: { incognitoBannersOff: [A] } });
  await h.ready();
  await h.open(1, A_URL);
  await h.open(2, A_URL, { incognito: true });
  const lists = () => [h.sync().bannersOffSites, h.local().unsyncedBannersOff, h.session().incognitoBannersOff, h.session().incognitoBannersOn];
  const writes = () => h.chrome._.calls.filter((c) => c.api === 'storage.sync.set' || c.api === 'storage.local.set').length;
  const reasons = async () => [await h.reasons(1), await h.reasons(2)];

  // From the incognito tab: the session's choice ends, and the regular window's is lifted for
  // this incognito session. The incognito status no longer shows banners-off; sync and local
  // are unchanged, and the regular tab still shows it off.
  const before = writes();
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 2, reason: TURN }), { ok: true });
  assert.deepEqual(lists(), [[A], [A], [], [A]]);
  assert.equal(writes(), before, 'nothing is written to sync or local');
  assert.deepEqual(await reasons(), [[TURN], []]);
  assert.deepEqual([(await h.status(1)).mode, (await h.status(2)).mode], ['banners-off', 'active']);

  // From the regular tab, with the site off in incognito again by a choice made there: sync's
  // and the unsynced choice end, the lift goes with them, and the incognito session's own stays.
  await h.chrome.storage.session.set({ incognitoBannersOff: [A] });
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason: TURN }), { ok: true });
  assert.deepEqual(lists(), [[], [], [A], []]);
  assert.deepEqual(await reasons(), [[], [TURN]]);

  // Then from the incognito tab, its own ends too; with no regular choice, nothing is lifted.
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 2, reason: TURN }), { ok: true });
  assert.deepEqual(lists(), [[], [], [], []]);
  assert.deepEqual(await reasons(), [[], []]);
});

// task-18-rulings-1, ruling 3: the lift behaves as incognitoResumes does. A later choice of the
// site in a regular window, made here or synced in from another device, holds in incognito
// again, as does a choice made in incognito; a site that is off nowhere is not lifted.
test('a lifted site is off in incognito again after a later regular choice, made here or synced in, or an incognito one; a site off nowhere is not lifted', async () => {
  const h = setup({ sync: { bannersOffSites: [A] } });
  await h.ready();
  await h.open(1, A_URL);
  await h.open(2, A_URL, { incognito: true });
  const lifts = () => h.session().incognitoBannersOn;
  const lift = async (site = A) => assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', site, incognito: true, reason: TURN }), { ok: true });

  // Choose again in the regular tab.
  await lift();
  assert.deepEqual([lifts(), await h.reasons(2)], [[A], []]);
  assert.equal((await h.message({ type: 'CHOOSE_AGAIN', site: A, tabId: 1 })).ok, true);
  assert.deepEqual([lifts(), await h.reasons(2)], [[], [TURN]]);

  // Another device turns the site's banners back on, then off again: the choice synced in
  // holds in incognito again, and the engine's styles leave the incognito tab's page too.
  await lift();
  await h.chrome.storage.sync.set({ bannersOffSites: [] });
  await flush();
  const runs = h.styleTargets().length;
  await h.chrome.storage.sync.set({ bannersOffSites: [A] });
  await flush();
  assert.deepEqual([lifts(), await h.reasons(2)], [[], [TURN]]);
  assert.deepEqual(h.styleTargets().slice(runs).sort((x, y) => x.tabId - y.tabId), [{ tabId: 1, documentIds: ['T1'] }, { tabId: 2, documentIds: ['T2'] }]);

  // Choose again in the incognito tab: the session's own choice, and the lift goes.
  await lift();
  assert.equal((await h.message({ type: 'CHOOSE_AGAIN', site: A, tabId: 2 })).ok, true);
  assert.deepEqual([lifts(), h.session().incognitoBannersOff, await h.reasons(2)], [[], [A], [TURN]]);

  // A site that is off nowhere: nothing to lift.
  await lift('d.test');
  assert.deepEqual(lifts(), []);
});

// task-18-rulings-1, ruling 3: as for a pause, a site off here already (kept on this device
// while sync was full) is not newly off when the same choice syncs in, so its lift stays.
test('a site kept off on this device stays turned back on in incognito when the same choice syncs in', async () => {
  const h = setup({ local: { unsyncedBannersOff: ['kept.test'] } });
  await h.ready();
  await h.open(2, 'https://kept.test/', { incognito: true });
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 2, reason: TURN }), { ok: true });
  assert.deepEqual([h.session().incognitoBannersOn, await h.reasons(2)], [['kept.test'], []]);
  await h.chrome.storage.sync.set({ bannersOffSites: ['kept.test'] });
  await flush();
  assert.deepEqual([h.session().incognitoBannersOn, await h.reasons(2)], [['kept.test'], []]);
  assert.deepEqual(h.styleTargets(), []);
});

// task-18-rulings-1, ruling 3: the lift list's bound. It holds only sites that a regular
// window's choice turned off (sync's list, at most what fits in sync's 8 KB item quota, and
// the unsynced one), each once: each incognito Turn back on, the only write that adds to it,
// keeps only the lifts of sites still off there.
test('the incognito lift list holds only sites off through the regular lists, each once: it is no larger than they were at its last write', async () => {
  const name = (i) => `${'s'.repeat(58)}${i}.test`;
  const synced = [];
  while (JSON.stringify({ bannersOffSites: [...synced, name(synced.length)] }).length <= 8192) synced.push(name(synced.length));
  const unsynced = Array.from({ length: 20 }, (_, i) => name(1000 + i));
  const h = setup({ sync: { bannersOffSites: synced }, local: { unsyncedBannersOff: unsynced } });
  await h.ready();
  const regular = [...synced, ...unsynced];
  // Each is turned back on in incognito (from the full page) twice, and so are 50 sites that are off nowhere.
  const others = Array.from({ length: 50 }, (_, i) => `other${i}.test`);
  for (const site of [...regular, ...regular, ...others]) {
    assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', site, incognito: true, reason: TURN }), { ok: true });
  }
  const lifted = h.session().incognitoBannersOn;
  assert.deepEqual(lifted, [...regular].sort());
  assert.ok(JSON.stringify(lifted).length <= JSON.stringify(synced).length + JSON.stringify(unsynced).length,
    `${JSON.stringify(lifted).length} characters`);
  assert.deepEqual(plain(await h.CJBannersOff.sites(true)), []);
  assert.deepEqual(plain(await h.CJBannersOff.sites(false)), [...regular].sort(), 'the regular choices are as they were');

  // Another device turns half of sync's sites back on: the next lift keeps only those still off.
  const kept = synced.slice(0, Math.ceil(synced.length / 2));
  await h.chrome.storage.sync.set({ bannersOffSites: kept });
  await flush();
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', site: kept[0], incognito: true, reason: TURN }), { ok: true });
  assert.deepEqual(h.session().incognitoBannersOn, [...kept, ...unsynced].sort());
});

test('a quota failure keeps the site in local.unsyncedBannersOff, reported as not synced', async () => {
  const h = setup({ cookies: [cookie('cc_cookie', 'a.test')] });
  h.chrome._.syncItemQuota = 20; // smaller than any bannersOffSites list
  await h.ready();
  await h.open(1, A_URL);
  assert.deepEqual(await h.message({ type: 'CHOOSE_AGAIN', site: A, tabId: 1 }), { ok: true, deleted: 1, synced: false });
  assert.equal(h.sync().bannersOffSites, undefined, 'nothing reached sync');
  assert.deepEqual(h.local().unsyncedBannersOff, [A]);
  assert.deepEqual(plain(await h.CJBannersOff.sites(false)), [A]);
  assert.deepEqual(await h.reasons(1), [TURN]);
  assert.deepEqual(h.styleTargets(), [{ tabId: 1, documentIds: ['T1'] }]);
  // Turn back on ends it on this device.
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason: TURN }), { ok: true });
  assert.deepEqual(h.local().unsyncedBannersOff, []);
  assert.deepEqual(await h.reasons(1), []);
});

test('junk in bannersOffSites reads as valid sites only', async () => {
  // ['https://a.test/x', 'co.uk', '*', 42, null, 'b.test'] -> ['a.test', 'b.test']; nothing throws
  const h = setup({
    sync: { bannersOffSites: ['https://a.test/x', 'co.uk', '*', 42, null, 'b.test'] },
    local: { unsyncedBannersOff: ['*.c.test', {}, 'https://d.test/'] },
  });
  await h.ready();
  assert.deepEqual(plain(await h.CJBannersOff.sites(false)), ['a.test', 'b.test', 'd.test']);
  await h.open(1, A_URL);
  await h.open(2, 'https://www.example.co.uk/');
  assert.deepEqual(await h.reasons(1), [TURN]);
  assert.deepEqual(await h.reasons(2), [], 'a public suffix is no site');
  assert.equal((await h.status(1)).mode, 'banners-off');
  // Turn back on takes out the entries that read as the site, and leaves the rest as stored.
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason: TURN }), { ok: true });
  assert.deepEqual(h.sync().bannersOffSites, ['co.uk', '*', 42, null, 'b.test']);
  assert.deepEqual(await h.reasons(1), []);
  // A list that is no list reads as none.
  await h.chrome.storage.sync.set({ bannersOffSites: 'a.test' });
  await h.chrome.storage.local.set({ unsyncedBannersOff: { 'a.test': true } });
  assert.deepEqual(plain(await h.CJBannersOff.sites(false)), []);
  assert.deepEqual(await h.reasons(1), []);
});

test('a banners-off choice synced in from another device removes engine styles live', async () => {
  const h = setup({ local: { unsyncedBannersOff: ['kept.test'] } });
  await h.ready();
  await h.open(1, A_URL, { frames: [frame(1, 'F1', 'https://ads.other.test/')] });
  await h.open(2, B_URL, { frames: [frame(1, 'F2', 'https://embed.a.test/player'), frame(2, 'G2', 'https://ads.other.test/')] });
  await h.open(3, 'https://c.test/');
  await h.open(4, 'https://kept.test/');
  await h.open(5, 'https://private.test/', { incognito: true, frames: [frame(1, 'F5', 'https://www.a.test/embed')] });
  assert.deepEqual(h.styleTargets(), []);

  // Another device turns banners off for a.test; the list carries junk too, which reads as no site.
  await h.chrome.storage.sync.set({ bannersOffSites: ['https://a.test/x', 'co.uk', '*'] });
  await flush();
  assert.deepEqual(h.styleTargets().sort((x, y) => x.tabId - y.tabId), [
    { tabId: 1, documentIds: ['T1', 'F1'] }, { tabId: 2, documentIds: ['F2'] }, { tabId: 5, documentIds: ['F5'] },
  ]);

  // kept.test arrives too, which was banners-off here already (kept on this device while
  // sync was full): not newly off, so nothing runs. Nor for a site taken out.
  let runs = h.styleTargets().length;
  await h.chrome.storage.sync.set({ bannersOffSites: ['https://a.test/x', 'co.uk', '*', 'kept.test'] });
  await h.chrome.storage.sync.set({ bannersOffSites: ['kept.test'] });
  await flush();
  assert.deepEqual(h.styleTargets().slice(runs), []);

  // This device's own Choose again: its styles go once, by the Choose again, and not again
  // when its write to sync comes back as a change.
  runs = h.styleTargets().length;
  assert.equal((await h.message({ type: 'CHOOSE_AGAIN', site: 'c.test', tabId: 3 })).ok, true);
  await flush();
  assert.deepEqual(h.styleTargets().slice(runs), [{ tabId: 3, documentIds: ['T3'] }]);
});

// task-18-rulings-1, ruling 3: a choice synced in holds in incognito again as a synced pause
// does; when its write to the incognito session fails, that is logged, and its engine styles
// still go, as for a pause (CJPauses.onPausedSitesChanged).
test('a synced banners-off choice whose incognito write fails is logged, and its engine styles still go', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const h = setup({ session: { incognitoBannersOn: [A] } });
  await h.ready();
  await h.open(1, A_URL);
  h.chrome._.failNextSet('session', new Error('session storage is gone'));
  await h.chrome.storage.sync.set({ bannersOffSites: [A] });
  await flush();
  assert.ok(warn.mock.calls.some((c) => /^Cookie Jar: could not apply a banners-off choice synced from another device/.test(c.arguments[0])));
  assert.deepEqual(h.styleTargets(), [{ tabId: 1, documentIds: ['T1'] }]);
});

// The marks of Choose again's own writes (CJBannersOff's writing) last only while one is in
// flight, whatever its end; a mark left behind would stop that site's synced choices
// applying live, silently. They are the marks' bound: the most they hold is the Choose
// agains in flight.
test("the marks of this device's own writes clear: after a Choose again that stores, one kept locally, and one whose write fails, a choice synced in still applies live", async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const h = setup();
  await h.ready();
  await h.open(1, A_URL);
  // Another device's choice of the site, after this one turned it back on.
  const synced = async () => {
    const runs = h.styleTargets().length;
    await h.chrome.storage.sync.set({ bannersOffSites: [A] });
    await flush();
    assert.deepEqual(h.styleTargets().slice(runs), [{ tabId: 1, documentIds: ['T1'] }]);
    assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason: TURN }), { ok: true });
  };

  assert.equal((await h.message({ type: 'CHOOSE_AGAIN', site: A, tabId: 1 })).ok, true);
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason: TURN }), { ok: true });
  await synced();

  h.chrome._.syncItemQuota = 20;
  assert.equal((await h.message({ type: 'CHOOSE_AGAIN', site: A, tabId: 1 })).synced, false);
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason: TURN }), { ok: true });
  h.chrome._.syncItemQuota = 8192;
  await synced();

  // Not a quota error: the writer task throws, and the Choose again gets no answer.
  h.chrome._.failNextSet('sync', new Error('test: sync cannot be written'));
  const runs = h.styleTargets().length;
  assert.equal(await h.message({ type: 'CHOOSE_AGAIN', site: A, tabId: 1 }), undefined);
  assert.ok(warn.mock.calls.some((c) => c.arguments[0] === 'Cookie Jar: could not answer' && c.arguments[1] === 'CHOOSE_AGAIN'));
  assert.deepEqual(h.sync().bannersOffSites, [], 'nothing stored');
  assert.deepEqual(h.styleTargets().slice(runs), [], 'a Choose again that failed removes no styles');
  await synced();
});

test('Choose again never runs by itself', async () => {
  const consent = [cookie('cc_cookie', 'a.test'), cookie('OptanonConsent', '.a.test')];
  const h = setup({ cookies: consent });
  await h.ready();
  // A banner answered on the site, its status read, the page reloaded, a day later, another
  // device's choice for another site, an incognito window closed: nothing of it chooses again.
  await h.open(1, A_URL);
  await h.answer(1, 'truyo');
  await h.status(1);
  await h.open(1, A_URL, { documentId: 'T1b' });
  await h.answer(1, 'truyo', { documentId: 'T1b' });
  await h.clock.advance(DAY);
  await h.chrome.storage.sync.set({ bannersOffSites: ['other.test'] });
  await flush();
  h.chrome._.removeWindow(2);
  await h.emit('windows.onRemoved', 2);
  await h.status(1);
  // A page cannot make it run: its CHOOSE_AGAIN gets no reply.
  assert.equal(await h.message({ type: 'CHOOSE_AGAIN', site: A, tabId: 1 }, h.sender(1)), undefined);
  assert.deepEqual(h.cookieNames(), ['OptanonConsent@.a.test:0', 'cc_cookie@a.test:0']);
  assert.deepEqual(h.sync().bannersOffSites, ['other.test']);
  assert.deepEqual(h.local().answered[A], { platform: 'truyo', at: T0 });
  assert.equal(h.local().unsyncedBannersOff, undefined);
  assert.deepEqual((await h.status(1)).notes, [{ kind: 'answered', at: T0, platform: 'truyo', action: 'choose-again' }]);

  // In the worker's code, the CHOOSE_AGAIN handler is the one caller of CJBannersOff's chooseAgain.
  const files = ['background.js', ...fs.readdirSync(path.join(ROOT, 'worker')).map((f) => `worker/${f}`)];
  const calls = files.flatMap((file) => fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n')
    .filter((line) => /\bchooseAgain\(/.test(line) && !/\bfunction chooseAgain\(/.test(line))
    .map((line) => `${file}: ${line.trim()}`));
  assert.deepEqual(calls, ['worker/messages.js: return CJBannersOff.chooseAgain(msg.tabId, msg.site);']);
});
