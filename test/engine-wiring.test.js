// The worker's wiring, driven through background.js's listeners against the chrome
// stub: engine start and frame gating, documentId replies, tab records and routing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBackground } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';

// Cookie Jar's popup page, as a message's sender: only the extension's own pages are answered (CJMessages.handle).
const POPUP = { url: 'chrome-extension://cookiejar-test/popup/popup.html' };

const TOP_URL = 'https://www.shop.example/cart';
const TAB = { id: 1, incognito: false };
const frame = (frameId, documentId, url) => ({ tab: TAB, frameId, documentId, url });
const TOP = frame(0, 'DOC-TOP', TOP_URL);
const WIDGET = frame(3, 'DOC-WIDGET', 'https://widget.example/w');
const BLANK = frame(4, 'DOC-BLANK', 'about:blank');
const SRCDOC = frame(5, 'DOC-SRCDOC', 'about:srcdoc');
const SP = frame(6, 'DOC-SP', 'https://cdn.example/index.html?message_id=1');
const CLYM = frame(7, 'DOC-CLYM', 'https://cf.clym-widget.net/latest/consent');
const FRAMES = [TOP, WIDGET, BLANK, SRCDOC, SP, CLYM];

// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => structuredClone(value);
// Lets every queued promise chain finish: nothing here waits on a real timer.
const flush = () => new Promise((resolve) => setImmediate(resolve));
const reasonsOf = (decision) => plain(decision).reasons.map((r) => r.reason);

const commit = (over = {}) => ({
  tabId: 1, frameId: 0, parentFrameId: -1, documentId: 'DOC-NEXT', url: 'https://www.news.example/story',
  documentLifecycle: 'active', frameType: 'outermost_frame', transitionType: 'link', transitionQualifiers: [], ...over,
});

function setup({ sync = {} } = {}) {
  const clock = createClock();
  const chrome = createChrome({ clock });
  Object.assign(chrome._.storage.sync, structuredClone(sync));
  // A worker that has run in this session already: its start re-injects nothing.
  chrome._.storage.session.meta = { startedAt: 0, incognitoReset: false };
  chrome._.addTab({ id: 1, windowId: 1, active: true, incognito: false, url: TOP_URL });
  chrome._.setFrames(1, FRAMES.map((f) => ({
    frameId: f.frameId, parentFrameId: f.frameId === 0 ? -1 : 0, documentId: f.documentId, url: f.url,
  })));
  const sent = [];
  chrome._.onTabMessage((tabId, msg, options) => { sent.push(plain({ tabId, msg, options })); });
  const bg = loadBackground({ chrome, clock });
  bg.get('CJState').now = clock.now;
  return {
    clock,
    chrome,
    bg,
    CJTabs: bg.get('CJTabs'),
    // An engine message through background.js's listener; resolves with the tab messages it caused.
    async engine(msg, sender) {
      const before = sent.length;
      await chrome._.emit('runtime.onMessage', msg, sender);
      await flush();
      return sent.slice(before);
    },
    doc: async (documentId, tabId = 1) => (await bg.get('CJTabs').getTab(tabId)).docs[documentId],
    scriptRuns: () => chrome._.calls.filter((c) => c.api === 'scripting.executeScript'),
  };
}

test('init: top frame gets enabled detect-only config, replied by documentId', async () => {
  const h = setup();
  const replies = await h.engine({ type: 'init', url: TOP_URL }, TOP);
  assert.equal(replies.length, 1);
  const [{ tabId, msg, options }] = replies;
  assert.equal(tabId, 1);
  assert.deepEqual(options, { documentId: 'DOC-TOP' });
  assert.equal(msg.type, 'initResp');
  assert.equal(msg.config.enabled, true);
  assert.equal(msg.config.autoAction, null);
  assert.deepEqual(msg.config, plain(h.bg.get('CookieJarEngineConfig.build(true)')));
  assert.deepEqual(msg.rules.autoconsent, []);
  assert.ok(msg.rules.compact.r.length > 0, 'the top frame gets the generic rules');
  const doc = await h.doc('DOC-TOP');
  assert.equal(doc.engine.state, 'detecting');
  assert.equal(doc.top, true);
});

test('init: unrelated sub-frame and about:blank-like frames get enabled:false, and no doc', async () => {
  const h = setup();
  for (const sender of [WIDGET, BLANK, SRCDOC]) {
    const [reply] = await h.engine({ type: 'init', url: sender.url }, sender);
    assert.equal(reply.msg.config.enabled, false, sender.url);
    assert.deepEqual(reply.options, { documentId: sender.documentId }, sender.url);
    assert.equal(await h.doc(sender.documentId), undefined, sender.url);
  }
});

test('500 sub-frame inits on one page leave a bounded record', async () => {
  const h = setup();
  await h.engine({ type: 'init', url: TOP_URL }, TOP);
  await h.engine({ type: 'CONTENT_READY', legacyTraces: false }, TOP);
  const record = JSON.stringify(await h.CJTabs.getTab(1));
  const writes = h.chrome._.calls.filter((c) => c.api === 'storage.session.set').length;
  for (let i = 0; i < 500; i++) {
    // An ad frame (a new document each refresh): its engine's report, init and report
    // while it waits, and its content.js's CONTENT_READY; then an about:blank frame's.
    const ad = frame(100 + i, `DOC-AD-${i}`, `https://ads${i % 7}.tracker.example/slot?i=${i}&${'k=v&'.repeat(100)}`);
    const report = (lifecycle) => ({ type: 'report', instanceId: `I-${i}`, url: ad.url, mainFrame: false, state: { lifecycle } });
    await h.engine(report('loading'), ad);
    const [reply] = await h.engine({ type: 'init', url: ad.url }, ad);
    assert.equal(reply.msg.config.enabled, false);
    await h.engine(report('waitingForInitResponse'), ad);
    await h.engine({ type: 'CONTENT_READY', legacyTraces: false }, ad);
    await h.engine({ type: 'CONTENT_READY', legacyTraces: false }, frame(600 + i, `DOC-BLANK-${i}`, 'about:blank'));
  }
  assert.equal(JSON.stringify(await h.CJTabs.getTab(1)), record, 'the record holds the top document only');
  assert.equal(h.chrome._.calls.filter((c) => c.api === 'storage.session.set').length, writes, 'nothing was written');
});

test('init: Sourcepoint frame URL gets enabled:true', async () => {
  const h = setup();
  const [reply] = await h.engine({ type: 'init', url: SP.url }, SP);
  assert.equal(reply.msg.config.enabled, true);
  assert.equal(reply.msg.rules.compact.r.length, 0, 'no compact frame rule matched: the Sourcepoint check enabled it');
  assert.equal((await h.doc('DOC-SP')).engine.state, 'detecting');
});

test('init: a sub-frame matching a compact frame rule gets enabled:true with that rule', async () => {
  const h = setup();
  const [reply] = await h.engine({ type: 'init', url: CLYM.url }, CLYM);
  assert.equal(reply.msg.config.enabled, true);
  assert.deepEqual(reply.msg.rules.compact.r.map((rule) => rule[1]), ['clym-tcf-frame']);
});

test('init: auto-reject off gives enabled:false', async () => {
  const h = setup({ sync: { preferences: { autoConsent: { enabled: false } } } });
  const [reply] = await h.engine({ type: 'init', url: TOP_URL }, TOP);
  assert.equal(reply.msg.config.enabled, false);
  assert.equal(reply.msg.config.autoAction, null);
  assert.equal((await h.doc('DOC-TOP')).engine.state, 'disabled');
});

test('eval from a stood-down frame answers false and runs nothing', async () => {
  const h = setup();
  const [init] = await h.engine({ type: 'init', url: TOP_URL }, TOP);
  assert.equal(init.msg.config.enabled, true, 'active at init');
  await h.chrome.storage.sync.set({ pausedDomains: ['www.shop.example'] }); // a 1.1.2 pause, by hostname
  const replies = await h.engine({ type: 'eval', id: 'E1', code: '', snippetId: 'EVAL_0' }, TOP);
  assert.deepEqual(replies, [{ tabId: 1, msg: { id: 'E1', type: 'evalResp', result: false }, options: { documentId: 'DOC-TOP' } }]);
  assert.equal(h.scriptRuns().length, 0);
});

test('eval from an active frame runs the snippet in that document only', async () => {
  const h = setup();
  h.chrome._.onExecuteScript((injection) => injection.target.documentIds.map((documentId) => ({ documentId, frameId: 0, result: true })));
  const replies = await h.engine({ type: 'eval', id: 'E2', code: '', snippetId: 'EVAL_0' }, TOP);
  const runs = h.scriptRuns();
  assert.equal(runs.length, 1);
  const [injection] = runs[0].args;
  assert.deepEqual(plain(injection.target), { tabId: 1, documentIds: ['DOC-TOP'] });
  assert.equal(injection.world, 'MAIN');
  assert.equal(injection.func, h.bg.get('autoconsentEvalSnippets.EVAL_0'));
  assert.deepEqual(replies, [{ tabId: 1, msg: { id: 'E2', type: 'evalResp', result: true }, options: { documentId: 'DOC-TOP' } }]);
});

test('cmpDetected records cmp-detected with its cmp', async () => {
  const h = setup();
  await h.engine({ type: 'init', url: TOP_URL }, TOP);
  assert.deepEqual(await h.engine({ type: 'cmpDetected', cmp: 'truyo', url: TOP_URL }, TOP), []);
  const { engine } = await h.doc('DOC-TOP');
  assert.deepEqual([engine.state, engine.cmp], ['cmp-detected', 'truyo']);
});

test('a top-level commit makes its document the top one, drops other docs and clears the flags', async () => {
  const h = setup();
  h.chrome._.addTab({ id: 1, windowId: 1, active: true, incognito: true, url: 'https://www.news.example/story' });
  await h.engine({ type: 'init', url: TOP_URL }, TOP);
  await h.engine({ type: 'init', url: WIDGET.url }, WIDGET);
  const earlier = Array.from({ length: 20 }, (_, i) => `SEEN-${i}`);
  await h.CJTabs.updateTab(1, (tab) => Object.assign(tab, { unknown: true, needsReload: true, mark: '!', seenTopDocs: earlier }));

  await h.chrome._.emit('webNavigation.onCommitted', commit());
  const tab = await h.CJTabs.getTab(1);
  assert.deepEqual(
    [tab.topDocumentId, tab.topUrl, tab.topSite, tab.incognito],
    ['DOC-NEXT', 'https://www.news.example/story', 'news.example', true],
  );
  assert.deepEqual(tab.docs, {});
  assert.deepEqual(tab.seenTopDocs, [...earlier.slice(1), 'DOC-NEXT']);
  assert.deepEqual([tab.unknown, tab.needsReload, tab.mark], [false, false, null]);
});

test('a top-level commit keeps its own doc; a sub-frame commit adds only its site, a prerender commit nothing', async () => {
  const h = setup();
  const next = frame(0, 'DOC-NEXT', 'https://www.news.example/story');
  h.chrome._.setFrames(1, [{ frameId: 0, parentFrameId: -1, documentId: 'DOC-NEXT', url: next.url }]);
  await h.engine({ type: 'init', url: next.url }, next);
  await h.chrome._.emit('webNavigation.onCommitted', commit());
  await h.chrome._.emit('webNavigation.onCommitted', commit()); // the same document again
  const tab = await h.CJTabs.getTab(1);
  assert.deepEqual(Object.keys(tab.docs), ['DOC-NEXT']);
  assert.equal(tab.docs['DOC-NEXT'].engine.state, 'detecting');
  assert.deepEqual(tab.seenTopDocs, ['DOC-NEXT']);

  await h.chrome._.emit('webNavigation.onCommitted', commit({ frameId: 2, parentFrameId: 0, documentId: 'DOC-SUB', url: WIDGET.url }));
  await h.chrome._.emit('webNavigation.onCommitted', commit({ frameId: 9, documentId: 'DOC-PRE', url: 'https://other.example/', documentLifecycle: 'prerender' }));
  assert.deepEqual(plain(await h.CJTabs.getTab(1)), { ...plain(tab), frameSites: ['widget.example'] });
});

// webNavigation.onCommitted's details for a sub-frame of tab 1's page.
const subCommit = (url, over = {}) => commit({
  frameId: 8, parentFrameId: 0, documentId: `SUB ${url}`, url, frameType: 'sub_frame', transitionType: 'auto_subframe', ...over,
});
const frameSitesOf = async (h) => plain((await h.CJTabs.getTab(1)).frameSites);
const sessionWrites = (h) => h.chrome._.calls.filter((c) => c.api === 'storage.session.set').length;

test("a sub-frame commit adds its site to the tab's frame sites, once", async () => {
  const h = setup();
  await h.chrome._.emit('webNavigation.onCommitted', commit()); // www.news.example
  await h.chrome._.emit('webNavigation.onCommitted', subCommit('https://ads.tracker.net/f'));
  assert.deepEqual(await frameSitesOf(h), ['tracker.net']);
  await flush();
  const writes = sessionWrites(h);
  // More frames of that site: no duplicate, and no storage write.
  await h.chrome._.emit('webNavigation.onCommitted', subCommit('https://ads.tracker.net/f', { frameId: 9, documentId: 'SUB-2' }));
  await h.chrome._.emit('webNavigation.onCommitted', subCommit('https://cdn.tracker.net/g'));
  await flush();
  assert.deepEqual(await frameSitesOf(h), ['tracker.net']);
  assert.equal(sessionWrites(h), writes);
});

test('a sub-frame on the top site, without a web site, or in a prerendering page adds nothing', async () => {
  const h = setup();
  await h.chrome._.emit('webNavigation.onCommitted', commit()); // www.news.example
  await flush();
  const writes = sessionWrites(h);
  for (const url of ['https://static.news.example/x', 'about:blank', 'about:srcdoc', 'data:text/html,<p>ad</p>']) {
    await h.chrome._.emit('webNavigation.onCommitted', subCommit(url));
  }
  await h.chrome._.emit('webNavigation.onCommitted', subCommit('https://ads.tracker.net/f', { documentLifecycle: 'prerender' }));
  await flush();
  assert.deepEqual(await frameSitesOf(h), []);
  assert.equal(sessionWrites(h), writes, 'no storage write');
});

test("a top-level commit afterwards starts the tab's frame sites again", async () => {
  const h = setup();
  await h.chrome._.emit('webNavigation.onCommitted', commit());
  await h.chrome._.emit('webNavigation.onCommitted', subCommit('https://ads.tracker.net/f'));
  assert.deepEqual(await frameSitesOf(h), ['tracker.net']);
  await h.chrome._.emit('webNavigation.onCommitted', commit({ documentId: 'DOC-LATER', url: 'https://www.news.example/next' }));
  assert.deepEqual(await frameSitesOf(h), []);
  // The new page's frames start again too: a site the page before had is recorded anew.
  await h.chrome._.emit('webNavigation.onCommitted', subCommit('https://ads.tracker.net/f', { documentId: 'SUB-LATER' }));
  assert.deepEqual(await frameSitesOf(h), ['tracker.net']);
});

test('a frame site the tab already lists, or its top site, queues no writer task; a new one queues exactly one', async () => {
  const h = setup();
  await h.chrome._.emit('webNavigation.onCommitted', commit()); // www.news.example
  await h.chrome._.emit('webNavigation.onCommitted', subCommit('https://ads.tracker.net/f'));
  await flush();
  const writer = h.bg.get('CJState').writer;
  const run = writer.run;
  let tasks = 0;
  writer.run = (task) => { tasks += 1; return run(task); };
  const tasksFor = async (details) => {
    const before = tasks;
    await h.chrome._.emit('webNavigation.onCommitted', details);
    await flush();
    return tasks - before;
  };
  assert.equal(await tasksFor(subCommit('https://ads.tracker.net/f', { frameId: 9, documentId: 'SUB-2' })), 0, 'a site it lists');
  assert.equal(await tasksFor(subCommit('https://cdn.tracker.net/g')), 0, 'another frame of that site');
  assert.equal(await tasksFor(subCommit('https://static.news.example/x')), 0, 'the top site');
  assert.equal(await tasksFor(subCommit('https://px.other.net/p')), 1, 'a new site');
  assert.deepEqual(await frameSitesOf(h), ['tracker.net', 'other.net']);
});

test("commits that come together keep their order: a sub-frame's site lands on its own page", async () => {
  const h = setup();
  // Both wait for the worker together, as when a navigation wakes it.
  await Promise.all([
    h.chrome._.emit('webNavigation.onCommitted', commit()),
    h.chrome._.emit('webNavigation.onCommitted', subCommit('https://ads.tracker.net/f')),
  ]);
  await flush();
  assert.deepEqual(await frameSitesOf(h), ['tracker.net'], 'a frame of the new page');
  await Promise.all([
    h.chrome._.emit('webNavigation.onCommitted', subCommit('https://ads.other.net/f')), // the page before's
    h.chrome._.emit('webNavigation.onCommitted', commit({ documentId: 'DOC-LATER', url: 'https://www.news.example/next' })),
  ]);
  await flush();
  assert.deepEqual(await frameSitesOf(h), [], "not the page before's frame");
});

test('a top-level commit keeps the previous incognito value when the tab cannot be read', async () => {
  const h = setup();
  await h.CJTabs.updateTab(9, (tab) => Object.assign(tab, { incognito: true })); // no tab 9 in the stub
  await h.chrome._.emit('webNavigation.onCommitted', commit({ tabId: 9 }));
  const tab = await h.CJTabs.getTab(9);
  assert.deepEqual([tab.topDocumentId, tab.incognito], ['DOC-NEXT', true]);
});

test('closing a tab deletes its record and nothing else', async () => {
  const h = setup();
  await h.CJTabs.updateTab(1, (tab) => tab);
  await h.CJTabs.updateTab(2, (tab) => tab);
  await h.chrome._.emit('tabs.onRemoved', 1, { windowId: 1, isWindowClosing: false });
  assert.deepEqual(Object.keys(h.chrome._.storage.session.tabs), ['2']);
  await h.chrome._.emit('tabs.onRemoved', 5, { windowId: 1, isWindowClosing: false });
  assert.deepEqual(Object.keys(h.chrome._.storage.session.tabs), ['2']);
});

test('popup messages are answered through CJMessages; other messages get no reply', async () => {
  const h = setup();
  const ask = async (msg) => plain(await h.chrome._.emit('runtime.onMessage', msg, POPUP));
  assert.deepEqual(await ask({ type: 'GET_PAUSES', incognito: false }), { sites: [], unsynced: [] });
  assert.deepEqual(await ask({ type: 'PAUSE_SITE', tabId: 1 }), { site: 'shop.example', synced: true });
  assert.deepEqual(await ask({ type: 'GET_PAUSES', incognito: false }), { sites: ['shop.example'], unsynced: [] });
  assert.deepEqual(await ask({ type: 'RESUME_SITE', site: 'shop.example', incognito: false }), { ok: true });
  assert.deepEqual(h.chrome._.storage.sync.pausedSites, []);
  assert.deepEqual(await ask({ type: 'GET_TAB_BLOCKED_COUNT', tabId: 1 }), { count: 0 });

  const [listener] = h.chrome._.listeners('runtime.onMessage');
  const removed = [{ type: 'GET_PAUSED_DOMAINS' }, { type: 'PAUSE_DOMAIN', domain: 'www.shop.example' }, { type: 'RESUME_DOMAIN', domain: 'www.shop.example' }];
  for (const msg of [{ type: 'CONTENT_READY', legacyTraces: false }, { type: 'NOT_A_TYPE' }, null, { type: 'report', state: { lifecycle: 'started' } }, ...removed]) {
    let answered = false;
    assert.equal(listener(msg, TOP, () => { answered = true; }), false, JSON.stringify(msg));
    await flush();
    assert.equal(answered, false, JSON.stringify(msg));
  }
});

// CJMessages' one sender guard: every type it answers reveals what the person browses or
// changes their records, so only Cookie Jar's own pages are answered. content.js sends none
// of these types, so one from a content script comes from a page whose renderer is not to be
// trusted: it gets no reply, and nothing runs (no write, and nothing asked of Chrome).
test('every CJMessages type from a content script, or a sender that is no extension page, gets no reply and changes nothing', async () => {
  const HOUR = 60 * 60 * 1000;
  const h = setup({ sync: { pausedSites: ['paused.example'] } });
  await h.bg.get('CJState').ready;
  await flush();
  const M = h.bg.get('CJMessages');
  // One message of each type, as the popup, Options or the full page sends it.
  const MESSAGES = {
    GET_COOKIES: { url: TOP_URL, tabId: 1 },
    GET_TAB: {},
    APPLY_PREFS: { url: TOP_URL, tabId: 1 },
    GET_TAB_BLOCKED_COUNT: { tabId: 1 },
    GET_SITE_STATUS: { tabId: 1 },
    RELOAD_TAB: { tabId: 1 },
    PAUSE_SITE: { tabId: 1 },
    RESUME_SITE: { site: 'paused.example', incognito: false },
    TURN_BACK_ON: { tabId: 1, reason: 'signin-hold' },
    RESET_SITE: { tabId: 1 },
    CHOOSE_AGAIN: { tabId: 1, site: 'shop.example' },
    BUILD_REPORT: { tabId: 1, includeSite: true, includeNames: true, whatHappened: '' },
    OPEN_REPORT: { tabId: 1, route: 'github', fields: {} },
    OPEN_FULL_PAGE: { tabId: 1 },
    TAKE_REPORT_DRAFT: {},
    GET_PAUSES: { incognito: false, detail: true },
    FORGET_HISTORY: {},
    IMPORT_PAUSES: { mode: 'replace', sites: [] },
    SNOOZE: { until: h.clock.now() + HOUR },
    UNSNOOZE: {},
  };
  assert.deepEqual(Object.keys(MESSAGES).sort(), [...M.TYPES].sort(), 'one message for every type answered');

  const storage = () => plain(h.chrome._.storage);
  const before = { storage: storage(), calls: h.chrome._.calls.length };
  const [listener] = h.chrome._.listeners('runtime.onMessage');
  // content.js in the tab's top frame and in a sub-frame, a page whose URL names the
  // extension's origin, and a sender with no URL.
  const senders = [TOP, WIDGET, { ...TOP, url: 'https://evil.example/chrome-extension://cookiejar-test/popup/popup.html' }, {}];
  for (const sender of senders) {
    for (const [type, fields] of Object.entries(MESSAGES)) {
      const replies = [];
      listener({ type, ...fields }, sender, (reply) => replies.push(reply));
      await flush();
      assert.deepEqual(replies, [undefined], `${type} from ${JSON.stringify(sender.url)}: no reply`);
      assert.equal(await M.handle({ type, ...fields }, sender), undefined, `${type}: handle`);
    }
  }
  assert.deepEqual(storage(), before.storage, 'nothing written');
  const asked = h.chrome._.calls.slice(before.calls).map((c) => c.api).filter((api) => api !== 'runtime.getURL');
  assert.deepEqual(asked, [], 'nothing asked of Chrome');

  // The control: from the popup, the same messages are answered and act.
  const ask = async (type) => plain(await M.handle({ type, ...MESSAGES[type] }, POPUP));
  assert.deepEqual(await ask('GET_PAUSES'), { sites: [{ site: 'paused.example', you: true, synced: true, bannersOff: false, bannersSynced: true, auto: [], holds: [] }] });
  assert.deepEqual(await ask('IMPORT_PAUSES'), { ok: true });
  assert.deepEqual(h.chrome._.storage.sync.pausedSites, []);
  assert.equal((await ask('SNOOZE')).ok, true);
  assert.equal(h.chrome._.storage.local.snoozeUntil, MESSAGES.SNOOZE.until);
  assert.deepEqual(await ask('RELOAD_TAB'), { ok: true });
  assert.deepEqual(h.chrome._.calls.filter((c) => c.api === 'tabs.reload').map((c) => c.args[0]), [1]);
});

test('policy input: topUrl from the record, else the tab, else the frame; flags from the record', async () => {
  const h = setup();
  const P = h.bg.get('CJPolicy');
  h.chrome._.addTab({ id: 2, windowId: 1, active: false, incognito: false, url: 'http://localhost:3000/' });
  assert.deepEqual(reasonsOf(await P.forFrame(2, WIDGET.url)), ['local-site'], 'no record: the tab gives topUrl');
  assert.deepEqual(reasonsOf(await P.forFrame(3, 'http://localhost:8080/x')), ['local-site'], 'no tab: the frame is its own top');
  assert.deepEqual(reasonsOf(await P.forFrame(3, WIDGET.url)), []);

  await h.CJTabs.updateTab(1, (tab) => Object.assign(tab, { topUrl: 'http://localhost/', unknown: true }));
  assert.deepEqual(reasonsOf(await P.forFrame(1, WIDGET.url)), ['tab-unknown', 'local-site'], 'the record wins over the tab');
  await h.CJTabs.updateTab(1, (tab) => Object.assign(tab, { topUrl: TOP_URL, unknown: false, needsReload: true }));
  assert.deepEqual(reasonsOf(await P.forTab(1)), ['needs-reload']);

  await h.chrome.storage.sync.set({ pausedDomains: ['www.shop.example', 'not a host', ''] });
  assert.deepEqual(reasonsOf(await P.forTab(1)), ['needs-reload', 'paused-by-you'], '1.1.2 hostnames count as sites');
});

test('policy reads the tab record after changes already queued on the writer', async () => {
  const h = setup();
  await h.CJTabs.updateTab(1, (tab) => Object.assign(tab, { topDocumentId: 'DOC-BLANK', topUrl: 'about:blank' }));
  const committed = h.CJTabs.updateTab(1, (tab) => Object.assign(tab, { topDocumentId: 'DOC-TOP', topUrl: TOP_URL }));
  const [frameDecision, tabDecision] = await Promise.all([h.bg.get('CJPolicy').forFrame(1, TOP_URL), h.bg.get('CJPolicy').forTab(1)]);
  await committed;
  assert.equal(frameDecision.mode, 'active'); // a read ahead of the queued change gives 'not-web'
  assert.equal(tabDecision.mode, 'active');
});

// An engine message can reach the worker before webNavigation.onCommitted has moved
// the tab record to the new page. The decision follows the page the message came
// from (Chrome sends the tab's committed URL with it), not the record's stale topUrl.
const PAGE_A = 'https://a.example/';
const PAGE_B = 'https://b.example/';
// The sender as Chrome describes it once its tab shows tabUrl.
const inTabOn = (sender, tabUrl) => ({ ...sender, tab: { ...sender.tab, url: tabUrl } });
const staleRecord = (h, topUrl) => h.CJTabs.updateTab(1, (tab) => Object.assign(tab, { topDocumentId: 'DOC-OLD', topUrl }));
// A top frame showing url in tab 1.
function topFrameOn(h, documentId, url) {
  h.chrome._.setFrames(1, [{ frameId: 0, parentFrameId: -1, documentId, url }]);
  return inTabOn(frame(0, documentId, url), url);
}

test('stale record, paused target: a top-frame init on a paused site stands down', async () => {
  const h = setup({ sync: { pausedDomains: ['a.example'] } });
  await staleRecord(h, PAGE_B);
  const [reply] = await h.engine({ type: 'init', url: PAGE_A }, topFrameOn(h, 'DOC-A', PAGE_A));
  assert.equal(reply.msg.config.enabled, false);
  assert.equal((await h.doc('DOC-A')).engine.state, 'disabled');
});

// Reasons from the top URL alone (local-site here; the auto pauses later) are where a
// stale record lets the engine start: paused-by-you also checks the frame's own site.
test('stale record: a top-frame init on a local site stands down after a public page', async () => {
  const h = setup();
  await staleRecord(h, PAGE_B);
  const local = 'http://localhost:3000/';
  const [reply] = await h.engine({ type: 'init', url: local }, topFrameOn(h, 'DOC-LOCAL', local));
  assert.equal(reply.msg.config.enabled, false);
  assert.equal((await h.doc('DOC-LOCAL')).engine.state, 'disabled');
});

test('stale record, unpaused target: a top-frame init on an unpaused site runs', async () => {
  const h = setup({ sync: { pausedDomains: ['a.example'] } });
  await staleRecord(h, PAGE_A);
  const [reply] = await h.engine({ type: 'init', url: PAGE_B }, topFrameOn(h, 'DOC-B', PAGE_B));
  assert.equal(reply.msg.config.enabled, true);
  assert.equal((await h.doc('DOC-B')).engine.state, 'detecting');
});

test('stale record: a sub-frame init in a tab now on a paused site stands down', async () => {
  const h = setup({ sync: { pausedDomains: ['a.example'] } });
  await staleRecord(h, PAGE_B);
  const [reply] = await h.engine({ type: 'init', url: SP.url }, inTabOn(SP, PAGE_A)); // a frame the engine would run in
  assert.equal(reply.msg.config.enabled, false);
  assert.equal(await h.doc('DOC-SP'), undefined, 'no doc: the engine does not run there');
});

test('stale record: an eval from a sub-frame in a tab now on a paused site answers false', async () => {
  const h = setup({ sync: { pausedDomains: ['a.example'] } });
  await staleRecord(h, PAGE_B);
  const replies = await h.engine({ type: 'eval', id: 'E3', code: '', snippetId: 'EVAL_0' }, inTabOn(SP, PAGE_A));
  assert.deepEqual(replies, [{ tabId: 1, msg: { id: 'E3', type: 'evalResp', result: false }, options: { documentId: 'DOC-SP' } }]);
  assert.equal(h.scriptRuns().length, 0);
});

// Phase 1's R57: a hide that lands just after a pause, a snooze or a hold is taken off again
// when the engine reports it.
test('R57: an optOutResult or autoconsentDone from a document no longer active removes its engine styles; an active one keeps them', async () => {
  const h = setup();
  await h.chrome._.emit('webNavigation.onCommitted', commit({ documentId: 'DOC-TOP', url: TOP_URL }));
  await h.engine({ type: 'init', url: TOP_URL }, TOP);
  // Where the engine's styles were taken out, as {tabId, documentIds} and the ids.
  const removals = () => h.scriptRuns().filter((c) => c.args[0].func.name === 'removeStyleElements')
    .map((c) => ({ ...plain(c.args[0].target), ids: plain(c.args[0].args[0]) }));
  const ids = ['autoconsent-css-rules', 'autoconsent-prehide'];
  const optOutResult = (sender) => h.engine({ type: 'optOutResult', cmp: 'truyo', result: true, scheduled: false, url: sender.url }, sender);
  const done = (sender) => h.engine({ type: 'autoconsentDone', cmp: 'truyo', isCosmetic: true, url: sender.url }, sender);

  // Active: the reports take nothing off.
  await optOutResult(TOP);
  await done(TOP);
  await optOutResult(SP);
  assert.deepEqual(removals(), []);
  assert.equal((await h.doc('DOC-TOP')).engine.state, 'done');

  // A frame's site paused meanwhile: its report takes its styles off that document only.
  await h.chrome.storage.sync.set({ pausedSites: ['cdn.example'] });
  await optOutResult(SP);
  await done(TOP);
  assert.deepEqual(removals(), [{ tabId: 1, documentIds: ['DOC-SP'], ids }]);

  // The top site on a sign-in hold meanwhile (a person's login submit): both reports from its
  // top document take the styles off it.
  await h.engine({ type: 'LOGIN_SUBMIT', activated: true, authFields: [] }, TOP);
  const before = removals().length;
  await optOutResult(TOP);
  await done(TOP);
  assert.deepEqual(removals().slice(before), [{ tabId: 1, documentIds: ['DOC-TOP'], ids }, { tabId: 1, documentIds: ['DOC-TOP'], ids }]);
});

// PC26: a live-session or presenting hold changes nothing on the page (spec 5.3), so R57
// leaves a document's styles as they are when those holds are the only reasons that set the
// mode. cookies-off-by-you sets none; any other reason that does (a pause of a frame's site,
// auto-reject turned off) makes R57 apply again.
test('R57: under a live-session or presenting hold alone, a late engine report removes no style (PC26)', async () => {
  const h = setup();
  await h.chrome._.emit('webNavigation.onCommitted', commit({ documentId: 'DOC-TOP', url: TOP_URL }));
  await h.engine({ type: 'init', url: TOP_URL }, TOP);
  const removals = () => h.scriptRuns().filter((c) => c.args[0].func.name === 'removeStyleElements')
    .map((c) => ({ ...plain(c.args[0].target), ids: plain(c.args[0].args[0]) }));
  const ids = ['autoconsent-css-rules', 'autoconsent-prehide'];
  const optOutResult = (sender) => h.engine({ type: 'optOutResult', cmp: 'truyo', result: true, scheduled: false, url: sender.url }, sender);
  const done = (sender) => h.engine({ type: 'autoconsentDone', cmp: 'truyo', isCosmetic: true, url: sender.url }, sender);
  const reasons = async () => reasonsOf(await h.bg.get('CJPolicy').forTab(1));
  // content.js's LIVE_STATE from the top document; Chrome's sender names the tab's page.
  const live = () => h.engine({ type: 'LIVE_STATE', active: true, kinds: ['media'], display: false }, { ...TOP, tab: { ...TAB, url: TOP_URL } });
  const windowState = async (state) => {
    const win = { id: 1, incognito: false, type: 'normal', state };
    h.chrome._.addWindow(win);
    await h.chrome._.emit('windows.onBoundsChanged', win);
    await flush();
  };

  // Presenting alone: the window is fullscreen.
  await windowState('fullscreen');
  assert.deepEqual(await reasons(), ['presenting']);
  await optOutResult(TOP);
  await done(TOP);
  await optOutResult(SP);
  assert.deepEqual(removals(), []);
  await windowState('normal');
  await h.clock.advance(60000);
  assert.deepEqual(await reasons(), []);

  // A call in the tab: live-session alone, then beside cookies-off-by-you, which sets no mode.
  await live();
  assert.deepEqual(await reasons(), ['live-session']);
  await optOutResult(TOP);
  await done(TOP);
  await optOutResult(SP);
  await h.chrome.storage.sync.set({ preferences: { autoApply: false } });
  await flush();
  assert.deepEqual(await reasons(), ['live-session', 'cookies-off-by-you']);
  await optOutResult(TOP);
  await done(TOP);
  assert.deepEqual(removals(), []);

  // Beside a reason that sets the mode, R57 applies: a frame's site paused, then auto-reject off.
  await h.chrome.storage.sync.set({ pausedSites: ['cdn.example'] });
  await optOutResult(SP);
  assert.deepEqual(removals(), [{ tabId: 1, documentIds: ['DOC-SP'], ids }]);
  await h.chrome.storage.sync.set({ preferences: { autoApply: false, autoConsent: { enabled: false } } });
  await flush();
  const before = removals().length; // auto-reject turned off takes the styles off every frame first (G3)
  assert.deepEqual(await reasons(), ['live-session', 'banners-off-by-you', 'cookies-off-by-you']);
  await optOutResult(TOP);
  assert.deepEqual(removals().slice(before), [{ tabId: 1, documentIds: ['DOC-TOP'], ids }]);
});
