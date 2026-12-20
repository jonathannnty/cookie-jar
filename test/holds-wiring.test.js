// Sign-in holds in the worker (spec 5.6, CJHolds), driven through background.js's listeners
// against the chrome stub and the fake clock: committed sign-in evidence in a tab's top frame
// (a sign-in URL, LOGIN_SUBMIT, AUTH_FORM) holds a site; while it is held Cookie Jar keeps the
// site's own cookies and those partitioned under it, and stands down on its pages; a hold
// that ends, by "Not signing in?" (TURN_BACK_ON) or by time, has the site's cookies in its
// store judged again, whatever tab shows them, and its open tabs' (PC24, B13). The state is
// session `holds` and `holdSuppress`, each {regular, incognito}.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBackground } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';

// Cookie Jar's popup page, as a message's sender: only the extension's own pages are answered (CJMessages.handle).
const POPUP = { url: 'chrome-extension://cookiejar-test/popup/popup.html' };

const SEC = 1000;
const MIN = 60 * SEC;

// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => (value === undefined ? undefined : structuredClone(value));
// Lets every queued promise chain finish; the fake clock's timers wait for advance().
const flush = () => new Promise((resolve) => setImmediate(resolve));

const APP = 'https://app.test/';
const APP_HOME = 'https://app.test/home';
// A sign-in URL on app.test: a provider's return, with code and state.
const APP_RETURN = 'https://app.test/cb?code=z&state=y';
// A provider's authorize URL, which names app.test as the site it returns to.
const IDP = 'https://idp.test/authorize?response_type=code&client_id=x&state=y&redirect_uri=https%3A%2F%2Fapp.test%2Fcb';
// A provider's page in a popup, at a URL that is no sign-in URL: a popup is told by its window.
const IDP_PAGE = 'https://idp.test/consent';
const ENGINE_STYLE_IDS = ['autoconsent-css-rules', 'autoconsent-prehide'];

// A frame as webNavigation.getAllFrames lists it.
const frame = (frameId, parentFrameId, documentId, url) => ({ frameId, parentFrameId, documentId, url, documentLifecycle: 'active' });
const names = (decision) => decision.reasons.map((r) => r.reason);

// A wrap for setup: the worker's chrome, with namespace.method answered by answer(call,
// ...args), where call is the stub's own method. Only the calls that reach the stub are in
// chrome._.calls.
const answering = (namespace, method, answer) => (chrome) => {
  const wrapped = new Proxy(chrome[namespace], {
    get: (target, name) => (name !== method ? target[name] : (...args) => answer((...a) => target[method](...a), ...args)),
  });
  return new Proxy(chrome, { get: (target, prop) => (prop === namespace ? wrapped : target[prop]) });
};

// A wrap whose namespace.method calls that pick(...args) chooses get no answer until
// release(), as from a busy browser; the others are answered at once. waiting() counts those
// not answered yet.
function holdBack(namespace, method, pick = () => true) {
  const waiting = [];
  return {
    wrap: answering(namespace, method, (call, ...args) => (pick(...args)
      ? new Promise((resolve) => waiting.push(() => resolve(call(...args))))
      : call(...args))),
    waiting: () => waiting.length,
    release: () => waiting.splice(0).forEach((answer) => answer()),
  };
}

// tabs: [{id, url, incognito, frames}] open in a session the worker has run in already (its
// start re-injects nothing, and finds session visits, so it sweeps no analytics ID; as with
// its other records of a tab, a tab's visit (CJVisits) starts at its next commit). share: a
// setup whose browser this worker starts in, as after a restart: its storage, tabs, windows,
// frames and cookies, at its time; the worker's memory and timers start again (the stopped
// worker's never fire: its clock no longer moves). wrap(chrome): the chrome the worker is
// given (answering, holdBack), around the stub.
function setup({ tabs = [{ id: 1, url: APP }], sync = {}, share = null, wrap = null } = {}) {
  const clock = share ? createClock(share.clock.now()) : createClock();
  const chrome = createChrome({ clock });
  if (share) {
    for (const key of ['storage', 'tabs', 'windows', 'frames', 'cookies']) chrome._[key] = share.chrome._[key];
  } else {
    Object.assign(chrome._.storage.sync, plain(sync));
    chrome._.storage.session.meta = { startedAt: 0, incognitoReset: false };
    chrome._.storage.session.visits = { regular: {}, incognito: {} };
    chrome._.addWindow({ id: 1, incognito: false, type: 'normal' });
    if (tabs.some((t) => t.incognito)) chrome._.addWindow({ id: 2, incognito: true, type: 'normal' });
    for (const t of tabs) {
      chrome._.addTab({ id: t.id, windowId: t.incognito ? 2 : 1, active: false, incognito: Boolean(t.incognito), url: t.url });
      if (t.frames) chrome._.setFrames(t.id, t.frames);
    }
  }
  const bg = loadBackground({ chrome: wrap ? wrap(chrome) : chrome, clock });
  bg.get('CJState').now = clock.now;
  let documents = 0;
  const tops = new Map(share ? share.tops : []);
  const h = {
    clock,
    chrome,
    bg,
    tops,
    get CJHolds() { return bg.get('CJHolds'); },
    async emit(event, ...args) {
      await chrome._.emit(event, ...args);
      await flush();
    },
    // A message through background.js's listener; resolves with its reply.
    async message(msg, sender = POPUP) {
      const reply = await chrome._.emit('runtime.onMessage', msg, sender);
      await flush();
      return plain(reply);
    },
    // The tab's page becomes url: Chrome's tab and frames show it, its top-level commit comes
    // (over sets transitionType, transitionQualifiers, documentLifecycle), and content.js
    // reports from it unless ready is false (a provider's page, which content.js stays out of).
    async navigate(tabId, url, { ready = true, ...over } = {}) {
      const documentId = `D${tabId}-${++documents}`;
      chrome._.addTab({ ...chrome._.tabs.get(tabId), url });
      chrome._.setFrames(tabId, [frame(0, -1, documentId, url)]);
      tops.set(tabId, documentId);
      await h.emit('webNavigation.onCommitted', {
        tabId, frameId: 0, parentFrameId: -1, documentId, url, documentLifecycle: 'active', frameType: 'outermost_frame',
        transitionType: 'link', transitionQualifiers: [], ...over,
      });
      if (ready) await h.message({ type: 'CONTENT_READY', legacyTraces: false }, h.sender(tabId));
      return documentId;
    },
    // A page in tab `from` opens tab tabId (webNavigation.onCreatedNavigationTarget): in a
    // popup window of its own, window 100 + tabId (window.open with window features), or with
    // popup false in the opener's normal window (a link opened in a new tab, window.open
    // without features). Its first page is still to come. Resolves once the worker has judged it.
    open(tabId, { from = 1, popup = true, url = 'about:blank' } = {}) {
      const opener = chrome._.tabs.get(from);
      const windowId = popup ? 100 + tabId : opener.windowId;
      const incognito = Boolean(opener.incognito);
      if (popup) chrome._.addWindow({ id: windowId, incognito, type: 'popup' });
      chrome._.addTab({ id: tabId, windowId, active: true, incognito, url: '' });
      return h.emit('webNavigation.onCreatedNavigationTarget', {
        sourceTabId: from, sourceProcessId: 1, sourceFrameId: 0, tabId, url, timeStamp: clock.now(),
      });
    },
    // content.js in the tab's top document, as a message's sender.
    sender(tabId) {
      const tab = plain(chrome._.tabs.get(tabId));
      return { tab, frameId: 0, documentId: tops.get(tabId), url: tab.url };
    },
    status: (tabId = 1) => h.message({ type: 'GET_SITE_STATUS', tabId }),
    forTab: async (tabId = 1) => plain(await bg.get('CJPolicy').forTab(tabId)),
    // The sites a store's cookies are held for by a sign-in (heldState's narrowSites, no tab unknown here).
    held: async (storeId = '0') => [...(await bg.get('CJPauses').heldState(storeId)).narrowSites].sort(),
    holds: () => plain(chrome._.storage.session.holds),
    suppress: () => plain(chrome._.storage.session.holdSuppress),
    // A cookie set: Chrome's store has it, and cookies.onChanged tells the worker.
    async setCookie(cookie) {
      const c = { path: '/', storeId: '0', secure: false, value: 'v', ...cookie };
      chrome._.cookies.push(plain(c));
      await h.emit('cookies.onChanged', { removed: false, cookie: plain(c), cause: 'explicit' });
    },
    // The cookies Chrome still has, as store|domain|name, and |partition when partitioned.
    cookies: () => chrome._.cookies.map((c) => [c.storeId || '0', c.domain, c.name, ...(c.partitionKey ? [c.partitionKey.topLevelSite] : [])].join('|')).sort(),
    // The URLs whose cookies were read to apply the preferences (CJCookies.applyPreferences), in order.
    applied: () => chrome._.calls.filter((c) => c.api === 'cookies.getAll' && 'url' in c.args[0] && !('name' in c.args[0]))
      .map((c) => c.args[0].url),
    // A site's cookies read to be judged again (CJCookies.applyToSite), as store|domain, and
    // store|topLevelSite for those partitioned under it; sorted. applyToSite reads the site's
    // own cookies and, in the same breath, those partitioned under https://site; the end of a
    // visit (CJVisits) reads a site's own only, and is not counted.
    siteReads: () => {
      const reads = chrome._.calls.filter((c) => c.api === 'cookies.getAll' && !('url' in c.args[0])).map((c) => c.args[0]);
      const next = (i) => (reads[i + 1] && reads[i + 1].partitionKey ? reads[i + 1].partitionKey.topLevelSite : null);
      return reads.filter((r, i) => r.partitionKey || (r.domain && next(i) === `https://${r.domain}`))
        .map((r) => `${r.storeId}|${r.domain || r.partitionKey.topLevelSite}`).sort();
    },
    // Where the engine's styles were taken out (CJPauses.removeEngineStyles), in order.
    styleRemovals: () => chrome._.calls.filter((c) => c.api === 'scripting.executeScript' && c.args[0].func.name === 'removeStyleElements')
      .map((c) => ({ ...plain(c.args[0].target), ids: plain(c.args[0].args[0]) })),
  };
  return h;
}

test('a sign-in URL committed in the top frame holds its site; GET_SITE_STATUS shows signin-hold with its end time', async () => {
  const h = setup();
  await h.navigate(1, APP);
  assert.deepEqual(names(await h.status(1)), [], 'an ordinary page holds nothing');
  assert.deepEqual(h.holds().regular.holds, {});

  await h.clock.advance(SEC);
  const at = h.clock.now();
  await h.navigate(1, APP_RETURN);
  assert.deepEqual(h.holds().regular.holds, { 'app.test': { kind: 'signin', since: at, until: at + 15 * MIN, cap: at + 60 * MIN } });
  assert.deepEqual(await h.status(1), {
    site: 'app.test', url: APP_RETURN, incognito: false, mode: 'stand-down',
    reasons: [{ reason: 'signin-page', until: null, structural: true }, { reason: 'signin-hold', until: at + 15 * MIN }],
    actions: [{ reason: 'signin-page', action: 'not-signing-in' }, { reason: 'signin-hold', action: 'not-signing-in' }],
    notes: [], paused: false, split: null,
  });
  assert.deepEqual(await h.held('0'), ['app.test']);

  // The site's next page is no sign-in page: the hold goes on, and keeps its end.
  await h.clock.advance(MIN);
  await h.navigate(1, APP_HOME);
  const status = await h.status(1);
  assert.equal(status.mode, 'stand-down');
  assert.deepEqual(status.reasons, [{ reason: 'signin-hold', until: at + 15 * MIN }]);
  assert.deepEqual(status.actions, [{ reason: 'signin-hold', action: 'not-signing-in' }]);

  // At its end Cookie Jar is active there again.
  await h.clock.advance(14 * MIN);
  assert.deepEqual(names(await h.status(1)), []);
  assert.deepEqual(await h.held('0'), []);
});

test('a new or extended sign-in hold takes the engine\'s styles off the tabs whose top page is on its site, in its store', async () => {
  const h = setup({
    tabs: [
      { id: 1, url: APP },
      { id: 2, url: 'https://www.app.test/settings', frames: [frame(0, -1, 'T2', 'https://www.app.test/settings'), frame(4, 0, 'W2', 'https://widget.test/w')] },
      { id: 3, url: 'https://other.test/', frames: [frame(0, -1, 'T3', 'https://other.test/'), frame(4, 0, 'A3', 'https://app.test/embed')] },
      { id: 4, url: APP, incognito: true, frames: [frame(0, -1, 'T4', APP)] },
    ],
  });
  await h.navigate(1, APP);
  assert.deepEqual(h.styleRemovals(), []);
  const top = await h.navigate(1, APP_RETURN);
  assert.deepEqual(h.styleRemovals(), [
    { tabId: 1, documentIds: [top], ids: ENGINE_STYLE_IDS },
    { tabId: 2, documentIds: ['T2', 'W2'], ids: ENGINE_STYLE_IDS },
  ], "the site's top pages, in the regular store; not a page where the site is only a frame");

  // A person's login submit extends the hold: the styles go again.
  await h.clock.advance(MIN);
  await h.message({ type: 'LOGIN_SUBMIT', activated: true, authFields: [] }, h.sender(1));
  assert.equal(h.styleRemovals().length, 4);
  // A signal that holds nothing new (the hold already ends later) takes nothing off.
  await h.message({ type: 'AUTH_FORM', fields: ['SAMLResponse'], actionSite: 'sp.test' }, h.sender(1));
  assert.equal(h.styleRemovals().length, 4);
});

test("a held site's cookies and cookies partitioned under it are held; a third-party frame's own cookies are not", async () => {
  const h = setup();
  await h.navigate(1, APP);
  await h.navigate(1, APP_RETURN);
  h.chrome._.setFrames(1, [frame(0, -1, h.tops.get(1), APP_RETURN), frame(4, 0, 'W', 'https://widget.test/w')]);
  await h.setCookie({ name: '_fbp', domain: '.app.test' });
  await h.setCookie({ name: '_fbp', domain: '.widget.test', partitionKey: { topLevelSite: 'https://app.test' } });
  await h.setCookie({ name: '_fbp', domain: '.widget.test' });
  await h.clock.advance(6 * SEC);
  assert.deepEqual(h.cookies(), ['0|.app.test|_fbp', '0|.widget.test|_fbp|https://app.test']);
});

test('B7: a hold created inside the grace window cancels the queued deletion', async () => {
  const h = setup();
  await h.navigate(1, APP);
  await h.setCookie({ name: '_fbp', domain: '.app.test' });
  await h.setCookie({ name: '_fbp', domain: '.other.test' });
  await h.clock.advance(2 * SEC);
  await h.navigate(1, APP_RETURN);
  await h.clock.advance(4 * SEC);
  assert.deepEqual(h.cookies(), ['0|.app.test|_fbp'], 'the held site keeps its cookie; the other site\'s goes on time');
  assert.equal(h.chrome._.calls.filter((c) => c.api === 'cookies.remove' && c.args[0].url === 'http://app.test/').length, 0);
});

test('a sub-frame on a sign-in URL stands that frame down only; no site is held', async () => {
  const h = setup();
  const top = await h.navigate(1, APP);
  h.chrome._.setFrames(1, [frame(0, -1, top, APP), frame(4, 0, 'SUB', IDP)]);
  await h.emit('webNavigation.onCommitted', {
    tabId: 1, frameId: 4, parentFrameId: 0, documentId: 'SUB', url: IDP, documentLifecycle: 'active', frameType: 'sub_frame',
    transitionType: 'auto_subframe', transitionQualifiers: [],
  });
  // A prerendering page on a sign-in URL holds nothing either.
  await h.emit('webNavigation.onCommitted', {
    tabId: 1, frameId: 0, parentFrameId: -1, documentId: 'PRE', url: IDP, documentLifecycle: 'prerender', frameType: 'outermost_frame',
    transitionType: 'link', transitionQualifiers: [],
  });
  const P = h.bg.get('CJPolicy');
  const inFrame = plain(await P.forFrame(1, IDP));
  assert.equal(inFrame.mode, 'stand-down');
  assert.deepEqual(inFrame.reasons, [{ reason: 'signin-page', until: null, structural: true }]);
  assert.deepEqual(names(await h.forTab(1)), [], 'the page around it is active');
  assert.deepEqual(h.holds().regular.holds, {});
  assert.deepEqual(await h.held('0'), []);
});

test('LOGIN_SUBMIT and AUTH_FORM from a sub-frame hold nothing (PC23)', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const h = setup();
  const top = await h.navigate(1, APP);
  const sub = { tab: plain(h.chrome._.tabs.get(1)), frameId: 4, documentId: 'SUB', url: 'https://widget.test/login' };
  h.chrome._.setFrames(1, [frame(0, -1, top, APP), frame(4, 0, 'SUB', sub.url)]);
  assert.equal(await h.message({ type: 'LOGIN_SUBMIT', activated: true, authFields: ['SAMLResponse'] }, sub), undefined, 'no reply');
  assert.equal(await h.message({ type: 'AUTH_FORM', fields: ['SAMLResponse'], actionSite: 'sp.test' }, sub), undefined, 'no reply');
  await h.navigate(1, 'https://sp.test/acs', { transitionType: 'form_submit' });
  assert.deepEqual(h.holds().regular.holds, {});
  assert.deepEqual(await h.held('0'), []);

  // The same from the top frame: AUTH_FORM's site is held when the tab's form submit lands on it,
  // and a person's login submit holds the tab's top site.
  await h.navigate(1, APP);
  await h.message({ type: 'AUTH_FORM', fields: ['SAMLResponse'], actionSite: 'www.sp.test' }, h.sender(1));
  assert.deepEqual(h.holds().regular.holds, {}, 'AUTH_FORM alone holds nothing');
  await h.navigate(1, 'https://sp.test/acs', { transitionType: 'form_submit' });
  assert.deepEqual(Object.keys(h.holds().regular.holds), ['sp.test']);
  await h.message({ type: 'LOGIN_SUBMIT', activated: true, authFields: [] }, h.sender(1));
  await h.navigate(1, APP);
  await h.message({ type: 'LOGIN_SUBMIT', activated: true, authFields: [] }, h.sender(1));
  assert.deepEqual(Object.keys(h.holds().regular.holds).sort(), ['app.test', 'sp.test']);
  assert.equal(warn.mock.callCount(), 0);
});

test('a late LOGIN_SUBMIT or AUTH_FORM from a tab Chrome no longer has records nothing and holds nothing', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const h = setup({ tabs: [{ id: 1, url: APP }, { id: 2, url: APP }] });
  await h.navigate(1, APP);
  await h.navigate(2, APP);
  const closed = h.sender(1);
  // Tab 1 closes; the signals its page sent as it closed arrive after.
  h.chrome._.tabs.delete(1);
  h.chrome._.frames.delete(1);
  await h.emit('tabs.onRemoved', 1, { windowId: 1, isWindowClosing: false });
  await h.message({ type: 'LOGIN_SUBMIT', activated: true, authFields: [] }, closed);
  await h.message({ type: 'AUTH_FORM', fields: ['SAMLResponse'], actionSite: 'sp.test' }, closed);
  assert.deepEqual(Object.keys(h.holds().regular.tabs), ['2']);
  assert.deepEqual(h.holds().regular.holds, {});
  assert.deepEqual(await h.held('0'), []);
  assert.equal(warn.mock.callCount(), 0);
});

test('LOGIN_SUBMIT and AUTH_FORM from a page not shown, prerendering or in the back/forward cache, hold nothing', async () => {
  const h = setup();
  await h.navigate(1, APP);
  const before = h.holds();
  for (const documentLifecycle of ['prerender', 'cached']) {
    const hidden = { ...h.sender(1), documentId: `HIDDEN-${documentLifecycle}`, url: 'https://sp.test/login', documentLifecycle };
    await h.message({ type: 'LOGIN_SUBMIT', activated: true, authFields: [] }, hidden);
    await h.message({ type: 'AUTH_FORM', fields: ['SAMLResponse'], actionSite: 'sp.test' }, hidden);
  }
  assert.deepEqual(h.holds(), before, 'nothing recorded');
  await h.navigate(1, 'https://sp.test/acs', { transitionType: 'form_submit' });
  assert.deepEqual(h.holds().regular.holds, {});

  // From the page shown, the same signal holds.
  await h.navigate(1, APP);
  await h.message({ type: 'LOGIN_SUBMIT', activated: true, authFields: [] }, { ...h.sender(1), documentLifecycle: 'active' });
  assert.deepEqual(Object.keys(h.holds().regular.holds), ['app.test']);
});

test('a hold that ends, turned back on or expired, re-applies preferences to the open tabs of its site', async () => {
  const SETTINGS = 'https://www.app.test/settings';
  const h = setup({
    tabs: [{ id: 1, url: APP }, { id: 2, url: SETTINGS }, { id: 3, url: 'https://other.test/' }, { id: 4, url: APP, incognito: true }],
  });
  await h.navigate(1, APP_RETURN);
  // The trackers the page set while it was held: nothing queued them.
  await h.setCookie({ name: '_fbp', domain: '.app.test' });
  // An incognito cookie that nothing queued: no hold of its store ends here.
  h.chrome._.cookies.push({ name: '_fbp', domain: '.app.test', path: '/', storeId: '1', secure: false, value: 'v' });
  await h.clock.advance(10 * SEC);
  assert.deepEqual(h.cookies(), ['0|.app.test|_fbp', '1|.app.test|_fbp']);

  // Expired: the timer at its end re-applies the preferences to the regular tabs on app.test.
  const before = h.applied().length;
  await h.clock.advance(15 * MIN - 10 * SEC - 1);
  assert.deepEqual(h.applied().slice(before), [], 'not before its end');
  await h.clock.advance(1);
  assert.deepEqual(h.applied().slice(before), [APP_RETURN, SETTINGS]);
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.cookies(), ['1|.app.test|_fbp'], 'the incognito store had no hold to end');

  // Turned back on: the same.
  await h.clock.advance(MIN);
  await h.navigate(1, APP_RETURN);
  assert.deepEqual(await h.held('0'), ['app.test']);
  await h.setCookie({ name: '_fbp', domain: '.app.test' });
  await h.clock.advance(10 * SEC);
  assert.deepEqual(h.cookies(), ['0|.app.test|_fbp', '1|.app.test|_fbp']);
  const beforeTurn = h.applied().length;
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason: 'signin-hold' }), { ok: true });
  assert.deepEqual(h.applied().slice(beforeTurn), [APP_RETURN, SETTINGS]);
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.cookies(), ['1|.app.test|_fbp']);
});

// B13: once a hold ends, the site's cookies follow the normal rules again, the ones no open
// tab's page reaches as well. The tracker on another host of the site is ajs_uid: an analytics
// ID of the site's own (_ga) would be kept while tab 1 is on it (CJVisits, D8).
test("a hold that ends, expired or turned back on, judges its site's cookies again in its store, with or without a tab: on any host or path, and partitioned under it", async () => {
  const h = setup({ tabs: [{ id: 1, url: APP }, { id: 2, url: APP, incognito: true }] });
  // Tab 1 signs in at idp.test and comes back to app.test: both are held, and no tab shows idp.test.
  await h.navigate(1, IDP);
  await h.navigate(1, APP_RETURN);
  await h.navigate(1, APP_HOME);
  assert.deepEqual(await h.held('0'), ['app.test', 'idp.test']);
  // Set while they are held: nothing queued them.
  await h.clock.advance(10 * SEC);
  await h.setCookie({ name: '_gcl_au', domain: '.idp.test' });
  await h.setCookie({ name: 'ajs_uid', domain: 'login.app.test' });
  await h.setCookie({ name: '_fbp', domain: '.app.test', path: '/billing' });
  await h.setCookie({ name: '_fbp', domain: '.widget.test', partitionKey: { topLevelSite: 'https://app.test' } });
  await h.setCookie({ name: 'sessionid', domain: 'app.test' });
  // The incognito store has no hold that ends.
  h.chrome._.cookies.push({ name: '_fbp', domain: '.app.test', path: '/', storeId: '1', secure: false, value: 'v' });
  const all = ['0|.app.test|_fbp', '0|.idp.test|_gcl_au', '0|.widget.test|_fbp|https://app.test', '0|app.test|sessionid', '0|login.app.test|ajs_uid', '1|.app.test|_fbp'];
  await h.clock.advance(15 * MIN - 10 * SEC - 1);
  assert.deepEqual(h.cookies(), all);
  assert.deepEqual(h.siteReads(), [], 'not before their end');

  // Expired: each site's own cookies, and those partitioned under it, are read in the regular store.
  await h.clock.advance(1);
  assert.deepEqual(h.siteReads(), ['0|app.test', '0|http://app.test', '0|http://idp.test', '0|https://app.test', '0|https://idp.test', '0|idp.test']);
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.cookies(), ['0|app.test|sessionid', '1|.app.test|_fbp'], 'the trackers go; the floor keeps the session cookie');
  await h.clock.advance(5 * SEC); // the stats write (CJStats)
  assert.deepEqual(plain(h.chrome._.storage.local.stats.today.bySite), { 'app.test': 2, 'idp.test': 1, 'widget.test': 1 }, 'counted as any deletion is');

  // Turned back on: the same.
  await h.navigate(1, APP_RETURN);
  await h.setCookie({ name: '_fbp', domain: '.widget.test', partitionKey: { topLevelSite: 'https://app.test' } });
  await h.setCookie({ name: 'ajs_uid', domain: 'login.app.test' });
  await h.clock.advance(10 * SEC);
  assert.deepEqual(h.cookies(), ['0|.widget.test|_fbp|https://app.test', '0|app.test|sessionid', '0|login.app.test|ajs_uid', '1|.app.test|_fbp']);
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason: 'signin-hold' }), { ok: true });
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.cookies(), ['0|app.test|sessionid', '1|.app.test|_fbp']);
});

// Some Chrome versions refuse an http:// partition key.
test("a hold's end whose http:// partition read Chrome refuses still judges the site's own cookies and its https:// partition, and logs nothing", async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const refused = [];
  const h = setup({
    tabs: [{ id: 1, url: APP }],
    wrap: answering('cookies', 'getAll', (call, details) => {
      if (details && details.partitionKey && details.partitionKey.topLevelSite === 'http://app.test') {
        refused.push(plain(details));
        return Promise.reject(new Error('Invalid partition key'));
      }
      return call(details);
    }),
  });
  await h.navigate(1, APP_RETURN);
  // The tab leaves the site: only the hold's end judges its cookies again.
  await h.navigate(1, 'https://other.test/');
  await h.setCookie({ name: '_fbp', domain: '.app.test' });
  await h.setCookie({ name: '_fbp', domain: '.widget.test', partitionKey: { topLevelSite: 'https://app.test' } });
  await h.clock.advance(15 * MIN);
  assert.deepEqual(h.siteReads(), ['0|app.test', '0|https://app.test']);
  assert.deepEqual(refused, [{ partitionKey: { topLevelSite: 'http://app.test' }, storeId: '0' }]);
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.cookies(), []);
  assert.equal(warn.mock.callCount(), 0);
});

// ajs_uid, a tracker: an analytics ID of the site's own (_ga) would be kept while tab 2 is on
// the site (CJVisits, D8).
test('a site another tab holds again as its hold ends keeps its cookies; they go when the new hold ends', async () => {
  const h = setup({ tabs: [{ id: 1, url: APP }, { id: 2, url: 'https://other.test/' }] });
  await h.navigate(1, APP_RETURN);
  await h.navigate(1, 'https://other.test/x');
  await h.clock.advance(10 * SEC);
  await h.setCookie({ name: '_fbp', domain: '.app.test' });
  await h.setCookie({ name: 'ajs_uid', domain: 'login.app.test' });
  await h.setCookie({ name: '_fbp', domain: '.widget.test', partitionKey: { topLevelSite: 'https://app.test' } });
  const all = ['0|.app.test|_fbp', '0|.widget.test|_fbp|https://app.test', '0|login.app.test|ajs_uid'];
  // The hold ends, its cookies are judged again, and a second later tab 2 signs in at app.test.
  await h.clock.advance(15 * MIN - 10 * SEC);
  assert.equal(h.siteReads().length, 3, 'judged again');
  await h.clock.advance(SEC);
  await h.navigate(2, 'https://app.test/cb?code=q&state=r');
  assert.deepEqual(await h.held('0'), ['app.test']);
  await h.clock.advance(10 * SEC);
  assert.deepEqual(h.cookies(), all, 'held again before they were due');

  // The new hold ends: they go.
  await h.clock.advance(15 * MIN - 10 * SEC);
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.cookies(), []);
});

// The test above holds the site again once its cookies are queued, which only the
// deletion's own check catches; here it is held again before they are read.
test("a site held again before its hold's end has read its cookies has them skipped as they are queued: none waits to be deleted", async () => {
  // The slow read is the hold's end's first read of the site's own cookies: the end of tab 1's
  // visit to app.test reads them before that (CJVisits), and gets its answer at once.
  let ending = false;
  let domainReads = 0;
  const slow = holdBack('cookies', 'getAll', (details) => ending && Boolean(details) && details.domain === 'app.test' && ++domainReads === 1);
  const h = setup({ tabs: [{ id: 1, url: APP }, { id: 2, url: 'https://other.test/' }], wrap: slow.wrap });
  await h.navigate(1, APP_RETURN);
  await h.navigate(1, 'https://other.test/x');
  await h.setCookie({ name: '_fbp', domain: '.app.test' });
  await h.setCookie({ name: '_fbp', domain: '.widget.test', partitionKey: { topLevelSite: 'https://app.test' } });
  const all = ['0|.app.test|_fbp', '0|.widget.test|_fbp|https://app.test'];
  // The hold ends, and Chrome is slow to give the site's own cookies.
  ending = true;
  await h.clock.advance(15 * MIN);
  assert.equal(slow.waiting(), 1);
  // Meanwhile tab 2 signs in at app.test; then the read answers.
  await h.navigate(2, 'https://app.test/cb?code=q&state=r');
  assert.deepEqual(await h.held('0'), ['app.test']);
  slow.release();
  await flush();
  await h.clock.advance(10 * SEC);
  assert.deepEqual(h.chrome._.calls.filter((c) => c.api === 'cookies.get'), [], 'none was queued, so none was read to be deleted');
  assert.deepEqual(h.cookies(), all);

  // The new hold ends: they go.
  await h.clock.advance(15 * MIN - 10 * SEC);
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.cookies(), []);
});

test('TURN_BACK_ON signin-hold clears the hold and stops it re-forming for 1 hour; on a listed provider page it is refused', async () => {
  const h = setup({ tabs: [{ id: 1, url: APP }, { id: 2, url: 'https://www.google.com/' }] });
  await h.navigate(1, APP);
  await h.navigate(1, APP_RETURN);
  assert.deepEqual(names(await h.status(1)), ['signin-page', 'signin-hold']);
  const at = h.clock.now();
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason: 'signin-hold' }), { ok: true });
  assert.deepEqual(h.holds().regular.holds, {});
  assert.deepEqual(h.suppress(), { regular: { 'app.test': { signin: at + 60 * MIN } } });
  assert.deepEqual(names(await h.status(1)), [], 'Not signing in? clears the structural sign-in page too');
  assert.deepEqual(await h.held('0'), []);

  // It does not re-form for an hour.
  await h.clock.advance(60 * MIN - 1);
  await h.navigate(1, `${APP_RETURN}&again=1`);
  await h.message({ type: 'LOGIN_SUBMIT', activated: true, authFields: [] }, h.sender(1));
  assert.deepEqual(h.holds().regular.holds, {});
  assert.deepEqual(names(await h.status(1)), []);
  await h.clock.advance(1);
  await h.navigate(1, `${APP_RETURN}&again=2`);
  assert.deepEqual(Object.keys(h.holds().regular.holds), ['app.test']);
  assert.deepEqual(h.suppress(), {}, 'an ended suppression is dropped at the next change');

  // A listed provider's page: refused, whatever the reason, and its hold stays.
  await h.navigate(2, 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x&response_type=code', { ready: false });
  assert.deepEqual(plain(await h.status(2)).reasons.map((r) => [r.reason, r.structural === true]), [['signin-page', false], ['signin-hold', false]]);
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 2, reason: 'signin-hold' }), { ok: false });
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 2, reason: 'signin-page' }), { ok: false });
  assert.deepEqual(Object.keys(h.holds().regular.holds).sort(), ['app.test', 'google.com']);
  assert.deepEqual(h.suppress(), {});
});

// Ruling 5: TURN_BACK_ON's gate passed only Phase 1's automatic reasons.
test('TURN_BACK_ON passes signin-hold, and signin-page only on a structural sign-in page; other reasons are refused', async () => {
  const h = setup({ tabs: [{ id: 1, url: APP }, { id: 2, url: APP_HOME }, { id: 3, url: 'chrome://newtab/' }] });
  await h.navigate(1, IDP);
  assert.deepEqual(plain(await h.status(1)).reasons, [{ reason: 'signin-page', until: null, structural: true }, { reason: 'signin-hold', until: h.clock.now() + 15 * MIN }]);
  // A structural sign-in page: "Not signing in?" from either reason turns its site back on.
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason: 'signin-page' }), { ok: true });
  assert.deepEqual(names(await h.status(1)), []);
  assert.deepEqual(Object.keys(h.suppress().regular), ['idp.test']);
  // signin-page on a page that is no sign-in page; reasons no action turns back on; a tab not on a web page.
  await h.navigate(2, APP_HOME);
  for (const reason of ['signin-page', 'paused-by-you', 'snoozed', 'local-site', undefined]) {
    assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 2, reason }), { ok: false }, String(reason));
  }
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 3, reason: 'signin-hold' }), { ok: false });
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 99, reason: 'signin-hold' }), { ok: false });
  assert.deepEqual(Object.keys(h.suppress().regular), ['idp.test']);
  // signin-hold on an ordinary page of a site with no hold: no sign-in holds it for the hour.
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 2, reason: 'signin-hold' }), { ok: true });
  assert.deepEqual(Object.keys(h.suppress().regular).sort(), ['app.test', 'idp.test']);
});

test('an incognito hold applies only to incognito tabs and the incognito store', async () => {
  const h = setup({ tabs: [{ id: 1, url: APP }, { id: 2, url: APP, incognito: true }] });
  await h.navigate(1, APP);
  await h.navigate(2, APP);
  await h.navigate(2, APP_RETURN);
  assert.deepEqual(h.holds().regular.holds, {});
  assert.deepEqual(Object.keys(h.holds().incognito.holds), ['app.test']);
  assert.deepEqual(names(await h.forTab(2)), ['signin-page', 'signin-hold']);
  assert.deepEqual(names(await h.forTab(1)), []);
  assert.deepEqual(await h.held('1'), ['app.test']);
  assert.deepEqual(await h.held('0'), []);
  await h.setCookie({ name: '_fbp', domain: '.app.test', storeId: '1' });
  await h.setCookie({ name: '_fbp', domain: '.app.test', storeId: '0' });
  await h.clock.advance(6 * SEC);
  assert.deepEqual(h.cookies(), ['1|.app.test|_fbp']);
  // A regular tab's "Not signing in?" ends nothing in incognito.
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason: 'signin-hold' }), { ok: true });
  assert.deepEqual(Object.keys(h.holds().incognito.holds), ['app.test']);
  assert.deepEqual(Object.keys(h.suppress()), ['regular']);
});

// The incognito half's stores are read from Chrome (storesOf).
test("an incognito hold's end judges the site's cookies in the incognito store, never in the regular one", async () => {
  const h = setup({ tabs: [{ id: 1, url: 'https://other.test/' }, { id: 2, url: APP, incognito: true }] });
  await h.navigate(2, APP_RETURN);
  await h.navigate(2, 'https://other.test/x');
  await h.setCookie({ name: '_fbp', domain: '.app.test', storeId: '1' });
  // A regular cookie of the site that nothing queued: no hold of its store ends.
  h.chrome._.cookies.push({ name: '_fbp', domain: '.app.test', path: '/', storeId: '0', secure: false, value: 'v' });
  await h.clock.advance(15 * MIN);
  assert.deepEqual(h.siteReads(), ['1|app.test', '1|http://app.test', '1|https://app.test']);
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.cookies(), ['0|.app.test|_fbp']);
});

test('a worker restart keeps every hold', async () => {
  const h = setup({ tabs: [{ id: 1, url: APP }, { id: 2, url: APP, incognito: true }, { id: 3, url: APP_HOME }] });
  await h.navigate(1, APP_RETURN);
  await h.navigate(2, IDP);
  await h.navigate(3, IDP);
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 3, reason: 'signin-hold' }), { ok: true });
  const stored = { holds: h.holds(), suppress: h.suppress() };

  const next = setup({ share: h });
  assert.deepEqual(names(await next.forTab(1)), ['signin-page', 'signin-hold']);
  assert.deepEqual(names(await next.forTab(2)), ['signin-page', 'signin-hold']);
  assert.deepEqual(names(await next.forTab(3)), [], 'the suppression holds too');
  assert.deepEqual(await next.held('0'), ['app.test']);
  assert.deepEqual(await next.held('1'), ['idp.test']);
  assert.deepEqual({ holds: next.holds(), suppress: next.suppress() }, stored);

  // The new worker's timer ends them on time, as the old one's would have.
  const before = next.applied().length;
  await next.clock.advance(15 * MIN);
  assert.deepEqual(next.applied().slice(before).sort(), [APP_RETURN, IDP]);
  assert.deepEqual(await next.held('0'), []);
  assert.deepEqual(await next.held('1'), []);
});

test('a hold that ended while the worker was stopped is released at its first look', async () => {
  const h = setup({ tabs: [{ id: 1, url: APP }, { id: 2, url: APP_HOME }] });
  await h.navigate(1, APP_RETURN);
  // The worker stops; the hold ends 15 minutes later; a cookie write wakes a new worker.
  const next = setup({ share: h });
  await next.clock.advance(16 * MIN);
  const before = next.applied().length;
  await next.setCookie({ name: '_fbp', domain: '.app.test' });
  assert.deepEqual(next.applied().slice(before), [APP_RETURN, APP_HOME]);
});

test("a hold that ended 20 minutes, or 2 hours, before the worker's first look is released then", async () => {
  for (const gap of [20 * MIN, 2 * 60 * MIN]) {
    const h = setup({ tabs: [{ id: 1, url: APP }, { id: 2, url: APP_HOME }] });
    await h.navigate(1, APP_RETURN);
    await h.setCookie({ name: '_fbp', domain: '.app.test' });
    await h.setCookie({ name: '_ga', domain: '.widget.test', partitionKey: { topLevelSite: 'https://app.test' } });
    // The worker stops; the hold ends 15 minutes later; gap after that, a cookie set on another site wakes a new worker.
    const next = setup({ share: h });
    await next.clock.advance(15 * MIN + gap);
    const before = next.applied().length;
    await next.setCookie({ name: '_ga', domain: '.other.test' });
    assert.deepEqual(next.applied().slice(before), [APP_RETURN, APP_HOME], `${gap / MIN} min`);
    assert.equal(next.siteReads().length, 3, `${gap / MIN} min`);
    await next.clock.advance(5 * SEC);
    assert.deepEqual(next.cookies(), [], `${gap / MIN} min: the hold's cookies go`);
  }
});

// A hold the first look released used to stay stored until a sign-in signal swept its half,
// so in a quiet stretch each worker's start read the site's cookies again.
test("a hold released at a worker's first look leaves the stored state: the next worker's first look reads nothing again", async () => {
  const h = setup({ tabs: [{ id: 1, url: APP }, { id: 2, url: APP_HOME }] });
  await h.navigate(1, APP_RETURN);
  // The worker stops; the hold ends 15 minutes later; 20 minutes after that, a cookie set on
  // another site wakes a new worker, whose first look releases the hold.
  const next = setup({ share: h });
  await next.clock.advance(35 * MIN);
  await next.setCookie({ name: '_ga', domain: '.other.test' });
  assert.equal(next.siteReads().length, 3);
  await flush();
  assert.deepEqual(next.holds().regular.holds, {}, 'the ended hold is no longer stored');
  assert.deepEqual(Object.keys(next.holds().regular.tabs).sort(), ['1'], "the tab's sign-in record stays");

  // The worker stops again. The next one's first look has nothing to release.
  const third = setup({ share: next });
  await third.setCookie({ name: '_ga', domain: '.other.test' });
  assert.deepEqual(third.siteReads(), []);
  assert.deepEqual(third.applied(), []);
});

test('a failed session write never drops a hold', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const h = setup();
  await h.navigate(1, APP);
  h.chrome._.failNextSet('session', new Error('Resource::kQuotaBytes quota exceeded'));
  await h.message({ type: 'LOGIN_SUBMIT', activated: true, authFields: [] }, h.sender(1));
  assert.deepEqual(h.holds().regular.holds, {}, 'the write failed');
  assert.deepEqual(names(await h.forTab(1)), ['signin-hold']);
  assert.deepEqual(await h.held('0'), ['app.test']);
  await h.setCookie({ name: '_fbp', domain: '.app.test' });
  await h.clock.advance(6 * SEC);
  assert.deepEqual(h.cookies(), ['0|.app.test|_fbp']);

  // The next change writes it.
  await h.message({ type: 'AUTH_FORM', fields: ['SAMLResponse'], actionSite: 'sp.test' }, h.sender(1));
  assert.deepEqual(Object.keys(h.holds().regular.holds), ['app.test']);
  assert.equal(warn.mock.callCount(), 0, 'a failed write is not logged');
});

test('a closed or replaced tab drops its sign-in state; the holds it made stay', async () => {
  const h = setup({ tabs: [{ id: 1, url: APP }, { id: 2, url: APP }] });
  await h.navigate(1, APP_RETURN);
  await h.navigate(2, IDP);
  assert.deepEqual(Object.keys(h.holds().regular.tabs).sort(), ['1', '2']);
  await h.emit('tabs.onRemoved', 1, { windowId: 1, isWindowClosing: false });
  assert.deepEqual(Object.keys(h.holds().regular.tabs), ['2']);
  await h.emit('webNavigation.onTabReplaced', { replacedTabId: 2, tabId: 7, timeStamp: 0 });
  assert.deepEqual(h.holds().regular.tabs, {});
  assert.deepEqual(Object.keys(h.holds().regular.holds).sort(), ['app.test', 'idp.test']);
});

test('a commit in a tab Chrome cannot read, or a signal from no tab, changes nothing and warns nothing', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const h = setup();
  // The worker's first events: nothing has read the holds yet.
  await h.emit('webNavigation.onCommitted', {
    tabId: 9, frameId: 0, parentFrameId: -1, documentId: 'GONE', url: IDP, documentLifecycle: 'active',
    frameType: 'outermost_frame', transitionType: 'link', transitionQualifiers: [],
  });
  assert.equal(await h.message({ type: 'LOGIN_SUBMIT', activated: true, authFields: [] }, { frameId: 0, documentId: 'X', url: APP }), undefined);
  assert.equal(h.holds(), undefined, 'nothing written');
  assert.deepEqual(await h.held('0'), []);
  assert.equal(warn.mock.callCount(), 0);
});

// Ruling 6: classifyUrl names return sites whether or not the URL is a sign-in URL.
test("a return site is held only after a sign-in URL: a plain ?redirect= link holds nothing; github.com/login's return_to is held when the tab lands there", async () => {
  const h = setup();
  await h.navigate(1, 'https://app.test/?redirect=https://ads.test/');
  await h.navigate(1, 'https://ads.test/');
  assert.deepEqual(h.holds().regular.holds, {});

  await h.navigate(1, 'https://github.com/login?return_to=https://app.test/x');
  assert.deepEqual(Object.keys(h.holds().regular.holds), ['github.com'], 'a listed path is a sign-in URL');
  await h.clock.advance(14 * MIN);
  await h.navigate(1, 'https://app.test/x');
  assert.deepEqual(Object.keys(h.holds().regular.holds).sort(), ['app.test', 'github.com']);
});

test('hold state stays bounded: 50 tabs × 200 signals keep session.holds under 128 KB', async () => {
  // Task 7's workload through the worker: each round, every tab sends one signal, all at once;
  // the kind changes once per round, and the rounds are 50 s apart, so each tab's signals are.
  const tabs = Array.from({ length: 50 }, (_, i) => ({ id: i + 1, url: `https://t${i}.test/` }));
  const h = setup({ tabs });
  const CJHolds = h.CJHolds;
  await h.bg.get('CJState').ready;
  let largest = 0;
  let sets = 0;
  for (let round = 0; round < 200; round++) {
    const signals = tabs.map(({ id: tabId }, t) => {
      const i = round * 50 + t;
      const site = `s${i}.test`;
      const returns = ['a', 'b', 'c', 'd', 'e'].map((x) => `redirect_uri=${encodeURIComponent(`https://r${i}${x}.test/cb`)}`).join('&');
      const sender = { tab: { id: tabId, incognito: false }, frameId: 0, documentId: `D${i}`, url: `https://${site}/` };
      const commit = (url, transitionType, transitionQualifiers) => CJHolds.onCommitted({
        tabId, frameId: 0, parentFrameId: -1, documentId: `D${i}`, url, documentLifecycle: 'active', transitionType, transitionQualifiers,
      });
      switch (round % 4) {
        case 0: return commit(`https://${site}/authorize?response_type=code&client_id=x&${returns}`, 'link', []);
        case 1: return CJHolds.onLoginSubmit(sender, { activated: true, authFields: ['code', 'state'] });
        case 2: return CJHolds.onAuthForm(sender, { fields: ['SAMLResponse'], actionSite: `www.${site}` });
        default: return commit(`https://${site}/acs`, 'form_submit', ['server_redirect']);
      }
    });
    await Promise.all(signals);
    largest = Math.max(largest, JSON.stringify(h.chrome._.storage.session.holds).length);
    sets += h.chrome._.calls.filter((c) => c.api === 'storage.session.set').length;
    h.chrome._.calls.length = 0;
    await h.clock.advance(50 * SEC);
  }
  assert.ok(largest > 64 * 1024 && largest < 128 * 1024, `session.holds peaked at ${largest} bytes`);
  assert.equal(Object.keys(h.holds().regular.tabs).length, 50);
  assert.ok(sets <= 200, `a round of signals that come together is written once: ${sets} writes`);
});

test("the hold rules get a commit's site and what its URL says, never the URL, so no path is stored", async () => {
  const h = setup();
  const rules = h.bg.get('CookieJarHolds');
  const onTopCommit = rules.onTopCommit;
  const commits = [];
  rules.onTopCommit = (state, commit, ...rest) => {
    commits.push(Object.keys(commit).sort());
    return onTopCommit(state, commit, ...rest);
  };
  await h.navigate(1, APP_RETURN);
  await h.navigate(1, IDP);
  assert.deepEqual(commits, [['auth', 'qualifiers', 'site', 'tabId', 'transition'], ['auth', 'qualifiers', 'site', 'tabId', 'transition']]);
  const stored = JSON.stringify(h.holds());
  for (const part of ['/cb', 'code=', 'authorize', 'redirect_uri']) assert.equal(stored.includes(part), false, part);
});

test('holdSuppress stays bounded: 200 sites a store at most, those that end soonest go first, and ended ones go at every write', async () => {
  const h = setup({ tabs: [{ id: 1, url: APP }, { id: 2, url: APP, incognito: true }] });
  for (let i = 0; i < 250; i++) {
    h.chrome._.addTab({ ...h.chrome._.tabs.get(1), url: `https://s${i}.test/` });
    assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 1, reason: 'signin-hold' }), { ok: true });
    await h.clock.advance(SEC);
  }
  const kept = Object.keys(h.suppress().regular).sort();
  assert.deepEqual(kept, Array.from({ length: 200 }, (_, i) => `s${i + 50}.test`).sort(), 'the 50 that end soonest went');
  const size = JSON.stringify(h.suppress()).length;
  assert.ok(size < 10 * 1024, `session.holdSuppress is ${size} bytes`);

  // An hour on they have all ended: a change in the incognito half drops them from the regular one too.
  await h.clock.advance(60 * MIN);
  await h.navigate(2, IDP);
  assert.deepEqual(h.suppress(), {});
});

test("incognito halves a failed purge left behind go at the next worker's first load, when no incognito window is open", async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const h = setup({ tabs: [{ id: 1, url: APP }, { id: 2, url: APP, incognito: true }, { id: 3, url: APP_HOME, incognito: true }] });
  await h.navigate(1, APP_RETURN);
  await h.navigate(2, IDP);
  assert.deepEqual(await h.message({ type: 'TURN_BACK_ON', tabId: 3, reason: 'signin-hold' }), { ok: true });
  assert.deepEqual(Object.keys(h.holds()).sort(), ['incognito', 'regular']);
  assert.deepEqual(Object.keys(h.suppress()), ['incognito']);
  // The last incognito window closes, and the purge's write fails.
  for (const tabId of [2, 3]) {
    h.chrome._.tabs.delete(tabId);
    await h.emit('tabs.onRemoved', tabId, { windowId: 2, isWindowClosing: true });
  }
  h.chrome._.removeWindow(2);
  h.chrome._.failNextSet('session', new Error('Resource::kQuotaBytes quota exceeded'));
  await h.emit('windows.onRemoved', 2);
  assert.deepEqual(Object.keys(h.holds()).sort(), ['incognito', 'regular'], 'the purge was not written');

  // The worker stops. The next one drops them at its first load, and writes that.
  const next = setup({ share: h });
  assert.deepEqual(await next.held('1'), []);
  await flush();
  assert.deepEqual(Object.keys(next.holds()), ['regular']);
  assert.deepEqual(next.suppress(), {});
  assert.deepEqual(await next.held('0'), ['app.test']);
  assert.equal(warn.mock.callCount(), 0);
});

// Sign-in popups (spec 5.6, B1, C2, B12): a tab a page opens in a popup window is recorded
// (webNavigation.onCreatedNavigationTarget) and judged at its first web page: on another site
// than its opener's it holds that site 2 minutes. Evidence in it (content.js's POPUP_EVIDENCE,
// or an activated login submit) holds it 15 minutes and adds the opener's site; no popup hold
// outlasts 30 minutes from the popup's opening.

test('B1: a popup window judged at its first http(s) commit on another site holds it 2 min; evidence extends it to 15 min and adds the opener', async () => {
  const h = setup();
  await h.navigate(1, APP);
  const openedAt = h.clock.now();
  await h.open(5);
  assert.deepEqual(h.holds().regular.popups, { 5: { sourceTabId: 1, sourceSite: 'app.test', openedAt, site: null, evidence: false } });
  // about:blank first, then the provider: the popup is judged at its first web page.
  await h.navigate(5, 'about:blank', { ready: false });
  assert.deepEqual(h.holds().regular.holds, {});
  await h.clock.advance(SEC);
  const at = h.clock.now();
  await h.navigate(5, IDP_PAGE);
  assert.deepEqual(h.holds().regular.holds, { 'idp.test': { kind: 'popup', since: at, until: at + 2 * MIN, cap: openedAt + 30 * MIN } });
  assert.deepEqual(names(await h.forTab(5)), ['signin-hold']);
  assert.deepEqual(names(await h.forTab(1)), [], 'without evidence the opener is not held');

  // A minute on, the page shows a password field: 15 minutes, for its site and the opener's.
  await h.clock.advance(MIN);
  const evidence = h.clock.now();
  await h.message({ type: 'POPUP_EVIDENCE', kind: 'auth-field' }, h.sender(5));
  assert.deepEqual(h.holds().regular.holds, {
    'idp.test': { kind: 'popup', since: at, until: evidence + 15 * MIN, cap: openedAt + 30 * MIN },
    'app.test': { kind: 'popup', since: evidence, until: evidence + 15 * MIN, cap: openedAt + 30 * MIN },
  });
  assert.deepEqual(await h.held('0'), ['app.test', 'idp.test']);
  assert.deepEqual(names(await h.forTab(1)), ['signin-hold']);
});

test('C2: about:blank, then pay.test/checkoutnow?token=EC-1, then a click (POPUP_EVIDENCE activation) holds pay.test and the shop', async () => {
  const SHOP = 'https://shop.test/cart';
  const h = setup({ tabs: [{ id: 1, url: SHOP }] });
  await h.navigate(1, SHOP);
  const openedAt = h.clock.now();
  await h.open(6);
  await h.navigate(6, 'about:blank', { ready: false });
  await h.clock.advance(2 * SEC);
  const at = h.clock.now();
  await h.navigate(6, 'https://pay.test/checkoutnow?token=EC-1');
  // A checkout URL carries no sign-in parameters: 2 minutes for the popup's site, none for the shop.
  assert.deepEqual(h.holds().regular.holds, { 'pay.test': { kind: 'popup', since: at, until: at + 2 * MIN, cap: openedAt + 30 * MIN } });

  // The person clicks Pay.
  await h.clock.advance(30 * SEC);
  const click = h.clock.now();
  await h.message({ type: 'POPUP_EVIDENCE', kind: 'activation' }, h.sender(6));
  assert.deepEqual(h.holds().regular.holds, {
    'pay.test': { kind: 'popup', since: at, until: click + 15 * MIN, cap: openedAt + 30 * MIN },
    'shop.test': { kind: 'popup', since: click, until: click + 15 * MIN, cap: openedAt + 30 * MIN },
  });

  // The popup closes as the payment completes: closing it ends neither hold.
  h.chrome._.tabs.delete(6);
  h.chrome._.removeWindow(106);
  await h.emit('tabs.onRemoved', 6, { windowId: 106, isWindowClosing: true });
  assert.deepEqual(h.holds().regular.popups, {});
  assert.deepEqual(await h.held('0'), ['pay.test', 'shop.test']);
  assert.deepEqual(names(await h.forTab(1)), ['signin-hold']);
});

// To Chrome these differ from a popup by their window only: each opens in the opener's normal
// window. The e2e new-tab-links opens each kind for real.
test('a tab opened by target=_blank, Ctrl-click or window.open without features is not a popup', async () => {
  const h = setup();
  await h.navigate(1, APP);
  for (const tabId of [5, 6, 7]) {
    await h.open(tabId, { popup: false });
    await h.navigate(tabId, 'https://b.test/');
    for (const kind of ['auth-field', 'activation']) await h.message({ type: 'POPUP_EVIDENCE', kind }, h.sender(tabId));
  }
  assert.deepEqual(h.holds().regular.popups, {});
  assert.deepEqual(h.holds().regular.holds, {});
  for (const tabId of [1, 5, 6, 7]) assert.deepEqual(names(await h.forTab(tabId)), [], `tab ${tabId}`);

  // A new tab on a sign-in URL is held as any tab is: 15 minutes, within 60.
  await h.open(8, { popup: false });
  const at = h.clock.now();
  await h.navigate(8, IDP);
  assert.deepEqual(h.holds().regular.holds, { 'idp.test': { kind: 'signin', since: at, until: at + 15 * MIN, cap: at + 60 * MIN } });
});

test('a popup that never commits (a 204) holds nothing', async () => {
  const h = setup();
  await h.navigate(1, APP);
  const PROVIDER = 'https://provider.test/204';
  await h.open(5, { url: PROVIDER });
  // The provider answers 204: the navigation starts and ends, and no page commits.
  const nav = { tabId: 5, frameId: 0, parentFrameId: -1, url: PROVIDER, documentLifecycle: 'active', frameType: 'outermost_frame', timeStamp: 0 };
  await h.emit('webNavigation.onBeforeNavigate', nav);
  await h.emit('webNavigation.onErrorOccurred', { ...nav, error: 'net::ERR_ABORTED' });
  assert.equal(h.holds().regular.popups['5'].site, null, 'never judged');
  assert.deepEqual(h.holds().regular.holds, {});
  assert.deepEqual(await h.held('0'), []);
  assert.deepEqual(names(await h.forTab(1)), []);
  // The opener's trackers, and the provider's, go as ever.
  await h.setCookie({ name: '_fbp', domain: '.app.test' });
  await h.setCookie({ name: '_fbp', domain: '.provider.test' });
  await h.clock.advance(6 * SEC);
  assert.deepEqual(h.cookies(), []);
  // Past the popup's cap the next signal drops its record.
  await h.clock.advance(30 * MIN);
  await h.navigate(1, APP_HOME);
  assert.deepEqual(h.holds().regular.popups, {});
  assert.deepEqual(h.holds().regular.holds, {});
});

test('POPUP_EVIDENCE from a tab that is not a recorded popup, or from a sub-frame, is ignored', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const NEWS = 'https://news.test/';
  const h = setup({ tabs: [{ id: 1, url: APP }, { id: 2, url: NEWS }] });
  await h.navigate(1, APP);
  await h.navigate(2, NEWS);
  await h.open(5);
  const top = await h.navigate(5, IDP_PAGE);
  const provisional = h.holds().regular.holds;
  assert.deepEqual(Object.keys(provisional), ['idp.test']);
  // The opener, and a tab no page opened.
  for (const tabId of [1, 2]) {
    for (const kind of ['auth-field', 'activation']) await h.message({ type: 'POPUP_EVIDENCE', kind }, h.sender(tabId));
  }
  // A frame inside the popup, on another site.
  const sub = { tab: plain(h.chrome._.tabs.get(5)), frameId: 4, documentId: 'SUB', url: 'https://widget.test/login' };
  h.chrome._.setFrames(5, [frame(0, -1, top, IDP_PAGE), frame(4, 0, 'SUB', sub.url)]);
  for (const kind of ['auth-field', 'activation']) {
    assert.equal(await h.message({ type: 'POPUP_EVIDENCE', kind }, sub), undefined, 'no reply');
  }
  assert.deepEqual(h.holds().regular.holds, provisional, 'still the 2 minutes, and not the opener');
  assert.equal(h.holds().regular.popups['5'].evidence, false);
  assert.deepEqual(await h.held('0'), ['idp.test']);

  // From the popup's top frame it counts.
  await h.message({ type: 'POPUP_EVIDENCE', kind: 'auth-field' }, h.sender(5));
  assert.equal(h.holds().regular.popups['5'].evidence, true);
  assert.deepEqual(await h.held('0'), ['app.test', 'idp.test']);
  assert.equal(warn.mock.callCount(), 0);
});

// Page signals have one way in (fromTopFrame): POPUP_EVIDENCE is taken as LOGIN_SUBMIT and AUTH_FORM are.
test('POPUP_EVIDENCE from a popup Chrome no longer has, or from its page not shown (prerendering, cached), records nothing and holds nothing', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const h = setup();
  await h.navigate(1, APP);
  await h.open(5);
  await h.navigate(5, IDP_PAGE);
  const before = h.holds();
  assert.deepEqual(Object.keys(before.regular.holds), ['idp.test'], 'the popup is recorded, and held 2 minutes');
  for (const documentLifecycle of ['prerender', 'cached']) {
    const hidden = { ...h.sender(5), documentId: `HIDDEN-${documentLifecycle}`, documentLifecycle };
    for (const kind of ['auth-field', 'activation']) await h.message({ type: 'POPUP_EVIDENCE', kind }, hidden);
  }
  assert.deepEqual(h.holds(), before, 'nothing recorded');

  // The popup closes; the evidence its page sent as it closed arrives after.
  const closed = h.sender(5);
  h.chrome._.tabs.delete(5);
  h.chrome._.frames.delete(5);
  h.chrome._.removeWindow(105);
  await h.emit('tabs.onRemoved', 5, { windowId: 105, isWindowClosing: true });
  for (const kind of ['auth-field', 'activation']) await h.message({ type: 'POPUP_EVIDENCE', kind }, closed);
  assert.deepEqual(h.holds().regular.holds, before.regular.holds, 'the 2 minutes it had, and not the opener');
  assert.deepEqual(h.holds().regular.popups, {});
  assert.deepEqual(Object.keys(h.holds().regular.tabs), ['1']);
  assert.equal(warn.mock.callCount(), 0);
});

// A sign-in signal's tab is judged as the signal arrives (fromTopFrame), not when the writer
// reaches its change: a slow change ahead of it stands for a busy worker. busyWriter() queues
// one, which holds the writer until release().
function busyWriter(h) {
  let release;
  const done = h.bg.get('CJState').writer.run(() => new Promise((resolve) => { release = resolve; }));
  return { done, release: () => release() };
}

test("a popup that closes before the busy writer reaches its click's POPUP_EVIDENCE still has it counted: the popup and its opener are held 15 minutes", async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const h = setup();
  await h.navigate(1, APP);
  const openedAt = h.clock.now();
  await h.open(5);
  await h.navigate(5, IDP_PAGE);
  assert.deepEqual(Object.keys(h.holds().regular.holds), ['idp.test'], 'the 2 minutes, before the click');
  await h.clock.advance(20 * SEC);
  const click = h.clock.now();

  // "Continue as ...": the person's click is the popup's last, and it closes at once.
  const writer = busyWriter(h);
  await h.message({ type: 'POPUP_EVIDENCE', kind: 'activation' }, h.sender(5));
  h.chrome._.tabs.delete(5);
  h.chrome._.frames.delete(5);
  h.chrome._.removeWindow(105);
  const removing = h.emit('tabs.onRemoved', 5, { windowId: 105, isWindowClosing: true });
  await flush();
  writer.release();
  await Promise.all([writer.done, removing]);
  await flush();

  assert.deepEqual(h.holds().regular.holds, {
    'idp.test': { kind: 'popup', since: openedAt, until: click + 15 * MIN, cap: openedAt + 30 * MIN },
    'app.test': { kind: 'popup', since: click, until: click + 15 * MIN, cap: openedAt + 30 * MIN },
  });
  assert.deepEqual(h.holds().regular.popups, {}, "the popup's record went with its tab, after its evidence counted");
  assert.deepEqual(await h.held('0'), ['app.test', 'idp.test']);
  assert.equal(warn.mock.callCount(), 0);
});

test('a sign-in signal from a tab already gone as it arrives creates nothing, however long the writer takes to reach it', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const h = setup();
  await h.navigate(1, APP);
  await h.open(5);
  await h.navigate(5, IDP_PAGE);
  const before = h.holds();
  const sender = h.sender(5);

  // The popup closes; its page's last signals arrive after, while the writer is busy, and
  // Chrome's removal comes last.
  h.chrome._.tabs.delete(5);
  h.chrome._.frames.delete(5);
  h.chrome._.removeWindow(105);
  const writer = busyWriter(h);
  for (const kind of ['auth-field', 'activation']) await h.message({ type: 'POPUP_EVIDENCE', kind }, sender);
  await h.message({ type: 'LOGIN_SUBMIT', activated: true, authFields: ['SAMLResponse'] }, sender);
  await h.message({ type: 'AUTH_FORM', fields: ['SAMLResponse'], actionSite: 'sp.test' }, sender);
  const removing = h.emit('tabs.onRemoved', 5, { windowId: 105, isWindowClosing: true });
  await flush();
  writer.release();
  await Promise.all([writer.done, removing]);
  await flush();

  assert.deepEqual(h.holds().regular.holds, before.regular.holds, 'the 2 minutes it had, and not the opener');
  assert.deepEqual(h.holds().regular.popups, {});
  assert.deepEqual(Object.keys(h.holds().regular.tabs), ['1']);
  assert.equal(warn.mock.callCount(), 0);
});

test('a popup hold ends at its 30-minute cap even with the popup still open', async () => {
  const h = setup();
  await h.navigate(1, APP);
  const openedAt = h.clock.now();
  const cap = openedAt + 30 * MIN;
  await h.open(5);
  await h.navigate(5, IDP_PAGE);
  await h.message({ type: 'POPUP_EVIDENCE', kind: 'auth-field' }, h.sender(5));
  await h.setCookie({ name: '_fbp', domain: '.idp.test' });
  await h.setCookie({ name: '_fbp', domain: '.app.test' });
  // Every 10 minutes the page loads itself again, and each new page shows its password field again.
  for (let i = 0; i < 2; i++) {
    await h.clock.advance(10 * MIN);
    await h.navigate(5, IDP_PAGE);
    await h.message({ type: 'POPUP_EVIDENCE', kind: 'auth-field' }, h.sender(5));
  }
  assert.deepEqual(h.holds().regular.holds, {
    'idp.test': { kind: 'popup', since: openedAt, until: cap, cap },
    'app.test': { kind: 'popup', since: openedAt, until: cap, cap },
  });
  assert.deepEqual(h.cookies(), ['0|.app.test|_fbp', '0|.idp.test|_fbp']);

  // At the cap both end, the popup still open: the sites' cookies are judged again, and go.
  await h.clock.advance(cap - h.clock.now() - 1);
  assert.deepEqual(await h.held('0'), ['app.test', 'idp.test']);
  await h.clock.advance(1);
  assert.deepEqual(await h.held('0'), []);
  assert.deepEqual(h.siteReads(), ['0|app.test', '0|http://app.test', '0|http://idp.test', '0|https://app.test', '0|https://idp.test', '0|idp.test']);
  await h.clock.advance(5 * SEC);
  assert.deepEqual(h.cookies(), []);

  // Past its cap, the page that loads itself again and shows its field holds nothing.
  await h.navigate(5, IDP_PAGE);
  await h.message({ type: 'POPUP_EVIDENCE', kind: 'auth-field' }, h.sender(5));
  assert.deepEqual(await h.held('0'), []);
  assert.deepEqual(names(await h.forTab(5)), []);
});

// The worker takes a popup and its opener from Chrome (onCreatedNavigationTarget and the
// window's type), never from the page: a page whose Cross-Origin-Opener-Policy cuts
// window.opener, or one opened with noopener, sends its evidence like any other: content.js
// sends it from every top frame.
test('a popup whose page has no window.opener (COOP) still sends its evidence and is held', async () => {
  const h = setup();
  await h.navigate(1, APP);
  const openedAt = h.clock.now();
  await h.open(5, { url: IDP_PAGE });
  await h.navigate(5, IDP_PAGE);
  await h.clock.advance(20 * SEC);
  const click = h.clock.now();
  await h.message({ type: 'POPUP_EVIDENCE', kind: 'activation' }, h.sender(5));
  assert.deepEqual(h.holds().regular.holds, {
    'idp.test': { kind: 'popup', since: openedAt, until: click + 15 * MIN, cap: openedAt + 30 * MIN },
    'app.test': { kind: 'popup', since: click, until: click + 15 * MIN, cap: openedAt + 30 * MIN },
  });
  assert.deepEqual(names(await h.forTab(5)), ['signin-hold']);
  assert.deepEqual(names(await h.forTab(1)), ['signin-hold']);
});

// The common "Sign in with Google" popup: window.open with the provider's sign-in page itself.
// No POPUP_EVIDENCE comes from it: content.js never runs on a listed provider's host, and a
// provider's page may show no field to fill. Then the sign-in URL commit is the evidence that
// adds the opener's site (B1). popupAt(url) has tab 1, on app.test, open tab 5 in a popup
// window at url, which commits there a second later (ready as for navigate), and nothing else.
async function popupAt(url, { ready = true } = {}) {
  const h = setup();
  await h.navigate(1, APP);
  const openedAt = h.clock.now();
  await h.open(5, { url });
  await h.clock.advance(SEC);
  const at = h.clock.now();
  await h.navigate(5, url, { ready });
  return { h, openedAt, at };
}

test("a popup whose first page is a sign-in URL, with no POPUP_EVIDENCE, holds its site as a sign-in (60-minute cap) and the opener as the popup's (30-minute cap)", async () => {
  const SIGNIN = 'http://idp.test/oauth2/authorize?client_id=app&response_type=code&redirect_uri=http%3A%2F%2Fapp.test%2Fcb&state=s';
  const { h, openedAt, at } = await popupAt(SIGNIN);
  assert.equal(h.bg.get('CookieJarAuth').classifyUrl(SIGNIN).isAuth, true, 'a sign-in URL by its shape');
  // A sign-in in a popup is a sign-in: its site gets a sign-in hold. The opener's is the popup's.
  assert.deepEqual(h.holds().regular.holds, {
    'idp.test': { kind: 'signin', since: at, until: at + 15 * MIN, cap: at + 60 * MIN },
    'app.test': { kind: 'popup', since: at, until: at + 15 * MIN, cap: openedAt + 30 * MIN },
  });
  assert.deepEqual(h.holds().regular.popups, { 5: { sourceTabId: 1, sourceSite: 'app.test', openedAt, site: 'idp.test', evidence: true } });
  assert.deepEqual(await h.held('0'), ['app.test', 'idp.test']);
  assert.deepEqual(names(await h.forTab(1)), ['signin-hold'], 'the opener stands down');

  // Both sites keep their trackers past the grace.
  await h.setCookie({ name: '_fbp', domain: '.app.test' });
  await h.setCookie({ name: '_fbp', domain: '.idp.test' });
  await h.clock.advance(6 * SEC);
  assert.deepEqual(h.cookies(), ['0|.app.test|_fbp', '0|.idp.test|_fbp']);
});

test("a popup whose first page is on a listed provider host, where content.js never runs, holds the provider as a sign-in and the opener as the popup's", async () => {
  const PROVIDER = 'https://accounts.spotify.com/en/login';
  // A provider's own page: the list names its host, and its URL has no sign-in shape.
  const { h, openedAt, at } = await popupAt(PROVIDER, { ready: false });
  assert.equal(h.bg.get('CookieJarAuth').classifyUrl(PROVIDER).isAuth, false);
  assert.deepEqual(plain(h.bg.get('CookieJarSigninList').matchPage(PROVIDER)), { tier: 'generated' });
  assert.deepEqual(h.holds().regular.holds, {
    'spotify.com': { kind: 'signin', since: at, until: at + 15 * MIN, cap: at + 60 * MIN },
    'app.test': { kind: 'popup', since: at, until: at + 15 * MIN, cap: openedAt + 30 * MIN },
  });
  assert.deepEqual(h.holds().regular.popups, { 5: { sourceTabId: 1, sourceSite: 'app.test', openedAt, site: 'spotify.com', evidence: true } });
  assert.deepEqual(names(await h.forTab(1)), ['signin-hold'], 'the opener stands down');
  await h.setCookie({ name: '_fbp', domain: '.app.test' });
  await h.clock.advance(6 * SEC);
  assert.deepEqual(h.cookies(), ['0|.app.test|_fbp']);
});

test('a popup whose first page is an ordinary page on another site, with no evidence, holds that site 2 minutes and not the opener', async () => {
  const { h, openedAt, at } = await popupAt(IDP_PAGE);
  assert.deepEqual(h.holds().regular.holds, { 'idp.test': { kind: 'popup', since: at, until: at + 2 * MIN, cap: openedAt + 30 * MIN } });
  assert.deepEqual(h.holds().regular.popups, { 5: { sourceTabId: 1, sourceSite: 'app.test', openedAt, site: 'idp.test', evidence: false } });
  assert.deepEqual(await h.held('0'), ['idp.test']);
  assert.deepEqual(names(await h.forTab(1)), [], 'the opener is not held');
  // The opener's tracker goes; the popup's site keeps its own for its 2 minutes.
  await h.setCookie({ name: '_fbp', domain: '.app.test' });
  await h.setCookie({ name: '_fbp', domain: '.idp.test' });
  await h.clock.advance(6 * SEC);
  assert.deepEqual(h.cookies(), ['0|.idp.test|_fbp']);
});

// Judging a new tab takes Chrome's answers (tabs.get, then windows.get), and its first commit
// can come before them: the tab is recorded before that commit is judged.
test('a popup whose first page commits before windows.get has answered is held all the same: 2 minutes', async () => {
  const slow = holdBack('windows', 'get');
  const h = setup({ wrap: slow.wrap });
  await h.navigate(1, APP);
  const openedAt = h.clock.now();
  const opening = h.open(5);
  const committing = h.navigate(5, IDP_PAGE);
  await flush();
  assert.equal(slow.waiting(), 1, 'windows.get has not answered');
  assert.equal(h.holds().regular.tabs['5'], undefined, 'the commit waits for the judgement');
  slow.release();
  await Promise.all([opening, committing]);
  assert.deepEqual(h.holds().regular.holds, { 'idp.test': { kind: 'popup', since: openedAt, until: openedAt + 2 * MIN, cap: openedAt + 30 * MIN } });
  assert.equal(h.holds().regular.popups['5'].site, 'idp.test');
});

test('a tab in a normal window is delayed no longer than its judgement: its commit counts as soon as windows.get answers', async () => {
  const slow = holdBack('windows', 'get');
  const h = setup({ wrap: slow.wrap });
  await h.navigate(1, APP);
  const opening = h.open(5, { popup: false });
  const at = h.clock.now();
  const committing = h.navigate(5, IDP);
  await flush();
  assert.equal(h.holds().regular.tabs['5'], undefined, 'the commit waits for the judgement');
  // windows.get answers, and nothing else is waited for: the clock does not move.
  slow.release();
  await Promise.all([opening, committing]);
  assert.deepEqual(h.holds().regular.popups, {});
  assert.deepEqual(h.holds().regular.holds, { 'idp.test': { kind: 'signin', since: at, until: at + 15 * MIN, cap: at + 60 * MIN } });
  assert.equal(h.holds().regular.tabs['5'].lastSite, 'idp.test');
});

test('a judgement that fails, the window or the tab gone, lets the commit that waited count as an ordinary one', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const slow = holdBack('windows', 'get');
  const h = setup({ wrap: slow.wrap });
  await h.navigate(1, APP);
  // The popup's window is gone before windows.get answers: no popup, and its sign-in URL holds as any tab's.
  const opening = h.open(5);
  const at = h.clock.now();
  const committing = h.navigate(5, IDP);
  await flush();
  h.chrome._.removeWindow(105);
  slow.release();
  await Promise.all([opening, committing]);
  assert.deepEqual(h.holds().regular.popups, {});
  assert.deepEqual(h.holds().regular.holds, { 'idp.test': { kind: 'signin', since: at, until: at + 15 * MIN, cap: at + 60 * MIN } });

  // The tab is gone too: its commit records nothing, and nothing waits for good.
  const reopening = h.open(6);
  const recommitting = h.navigate(6, 'https://b.test/', { ready: false });
  await flush();
  h.chrome._.tabs.delete(6);
  h.chrome._.removeWindow(106);
  slow.release();
  await Promise.all([reopening, recommitting]);
  assert.deepEqual(h.holds().regular.popups, {});
  assert.equal(h.holds().regular.tabs['6'], undefined);
  assert.equal(warn.mock.callCount(), 0);
});
