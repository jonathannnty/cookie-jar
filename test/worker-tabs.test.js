import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';

const SCRIPTS = ['vendor/tldts/tldts.bundle.js', 'utils/site.js', 'utils/store.js', 'utils/engine-state.js', 'worker/state.js', 'worker/tabs.js'];

// Loads the worker modules against a chrome stub; `wrap` can replace parts of the stub.
function setup({ wrap = (c) => c, warnings = null } = {}) {
  const clock = createClock();
  const chrome = createChrome({ clock });
  const logger = warnings ? { warn: (...args) => warnings.push(args) } : console;
  const { CJState, CJTabs } = loadScripts(SCRIPTS, { chrome: wrap(chrome), console: logger, URL }, ['CJState', 'CJTabs']);
  CJState.now = clock.now;
  return { clock, chrome, CJState, CJTabs };
}

// Replaces one chrome namespace with `replacement`; everything else stays the stub's.
const withNamespace = (name, replacement) => (chrome) =>
  new Proxy(chrome, { get: (target, prop) => (prop === name ? replacement(target) : target[prop]) });

const TAB = { id: 7, incognito: false };
const TOP = { tab: TAB, frameId: 0, documentId: 'DOC-TOP', url: 'https://www.shop.test/cart' };
const SUB = { tab: TAB, frameId: 4, documentId: 'DOC-SUB', url: 'https://widget.test/embed' };
const sessionWrites = (chrome) => chrome._.calls.filter((c) => c.api === 'storage.session.set').length;
const engineOf = async (CJTabs, documentId) => (await CJTabs.getTab(7)).docs[documentId].engine;

test('CJState.get returns the stored value or the fallback', async () => {
  const { chrome, CJState } = setup();
  assert.equal(await CJState.get('session', 'missing', 'fallback'), 'fallback');
  await chrome.storage.local.set({ count: 5 });
  assert.equal(await CJState.get('local', 'count', 0), 5);
});

test('CJState.update writes nothing when fn returns an equal value', async () => {
  const { chrome, CJState } = setup();
  await chrome.storage.session.set({ k: { a: 1, list: [1, 2] } });
  const changes = [];
  chrome.storage.onChanged.addListener((c, area) => changes.push({ c, area }));
  const before = sessionWrites(chrome);

  assert.deepEqual(await CJState.update('session', 'k', (old) => old), { a: 1, list: [1, 2] });
  await CJState.update('session', 'k', (old) => JSON.parse(JSON.stringify(old)));
  await CJState.update('session', 'k', (old) => { old.a = 1; return old; });
  assert.equal(sessionWrites(chrome), before, 'no storage.session.set call');
  assert.deepEqual(changes, [], 'no storage.onChanged');

  // A real change is written, including one made by mutating the old value in place.
  assert.deepEqual(await CJState.update('session', 'k', (old) => { old.a = 2; return old; }), { a: 2, list: [1, 2] });
  assert.equal(sessionWrites(chrome), before + 1);
  assert.equal(changes.length, 1);
  assert.deepEqual(chrome._.storage.session.k, { a: 2, list: [1, 2] });
});

test('CJState.update: two concurrent updates on the same key both apply', async () => {
  const { chrome, CJState } = setup();
  const add = (name) => CJState.update('session', 'k', (old) => ({ ...(old || {}), [name]: true }));
  await Promise.all([add('first'), add('second')]);
  assert.deepEqual(chrome._.storage.session.k, { first: true, second: true });
});

test('updateTab creates a record with the defaults; getTab reads it back', async () => {
  const { chrome, CJTabs } = setup();
  assert.equal(await CJTabs.getTab(3), null);
  const rec = await CJTabs.updateTab(3, (tab) => { tab.unknown = true; return tab; });
  assert.equal(rec.unknown, true);
  assert.deepEqual(await CJTabs.getTab(3), {
    incognito: false, topDocumentId: null, topUrl: null, topSite: null, topCommittedAt: null, frameSites: [], unknown: true,
    needsReload: false, mark: null, inflight: null, seenTopDocs: [], docs: {},
  });
  assert.deepEqual(Object.keys(chrome._.storage.session.tabs), ['3'], 'session.tabs is keyed by String(tabId)');
});

test('recordInit from a top frame sets the top fields and creates the doc', async () => {
  const { clock, CJTabs } = setup();
  await CJTabs.recordInit({ ...TOP, tab: { id: 7, incognito: true } }, { enabled: true, top: true, url: TOP.url });
  assert.deepEqual(await CJTabs.getTab(7), {
    incognito: true, topDocumentId: 'DOC-TOP', topUrl: TOP.url, topSite: 'shop.test', topCommittedAt: clock.now(),
    frameSites: [], unknown: false, needsReload: false, mark: null, inflight: null, seenTopDocs: [],
    docs: {
      'DOC-TOP': {
        frameId: 0, top: true, prerender: false, url: TOP.url, site: 'shop.test',
        engine: { state: 'detecting', cmp: null, isCosmetic: false, at: clock.now() }, leftAlone: null,
      },
    },
  });
});

test('a sub-frame init adds a doc only where the engine runs, and leaves the top fields alone', async () => {
  const { clock, CJTabs } = setup();
  await CJTabs.recordInit(SUB, { enabled: true, top: false, url: SUB.url });
  let tab = await CJTabs.getTab(7);
  assert.deepEqual([tab.topDocumentId, tab.topUrl, tab.topSite], [null, null, null]);
  assert.deepEqual(tab.docs['DOC-SUB'], {
    frameId: 4, top: false, prerender: false, url: SUB.url, site: 'widget.test',
    engine: { state: 'detecting', cmp: null, isCosmetic: false, at: clock.now() }, leftAlone: null,
  });

  // Where the engine does not run (enabled: false), nothing later can need a doc.
  await CJTabs.recordInit({ ...SUB, documentId: 'DOC-SUB-OFF' }, { enabled: false, top: false, url: SUB.url });
  // A top frame's init always adds its doc, the engine on or not.
  await CJTabs.recordInit(TOP, { enabled: false, top: true, url: TOP.url });
  tab = await CJTabs.getTab(7);
  assert.deepEqual([tab.topDocumentId, tab.topUrl, tab.topSite], ['DOC-TOP', TOP.url, 'shop.test']);
  assert.deepEqual(Object.keys(tab.docs), ['DOC-SUB', 'DOC-TOP']);
  assert.equal(tab.docs['DOC-TOP'].engine.state, 'disabled');
});

test('recordInit re-initialising a document keeps a terminal state', async () => {
  const { CJTabs } = setup();
  await CJTabs.recordInit(TOP, { enabled: true, top: true, url: TOP.url });
  await CJTabs.recordEngine(TOP, 'nothing');
  await CJTabs.recordInit(TOP, { enabled: true, top: true, url: TOP.url });
  await CJTabs.recordInit(TOP, { enabled: false, top: true, url: TOP.url });
  assert.equal((await engineOf(CJTabs, 'DOC-TOP')).state, 'nothing');

  await CJTabs.recordInit(SUB, { enabled: true, top: false, url: SUB.url });
  await CJTabs.recordEngine(SUB, 'nothing');
  await CJTabs.recordInit(SUB, { enabled: false, top: false, url: SUB.url });
  await CJTabs.recordInit(SUB, { enabled: true, top: false, url: SUB.url });
  assert.equal((await engineOf(CJTabs, 'DOC-SUB')).state, 'nothing');
});

test('a top init from a new document replaces the top fields and keeps the old docs', async () => {
  const { CJTabs } = setup();
  await CJTabs.recordInit(TOP, { enabled: true, top: true, url: TOP.url });
  const next = { ...TOP, documentId: 'DOC-TOP-2', url: 'https://news.test/story' };
  await CJTabs.recordInit(next, { enabled: true, top: true, url: next.url });
  const tab = await CJTabs.getTab(7);
  assert.deepEqual([tab.topDocumentId, tab.topUrl, tab.topSite], ['DOC-TOP-2', next.url, 'news.test']);
  assert.deepEqual(Object.keys(tab.docs).sort(), ['DOC-TOP', 'DOC-TOP-2']);
  assert.deepEqual(tab.seenTopDocs, []);
});

test('records apply in call order without awaiting', async () => {
  const { CJTabs } = setup();
  const init = CJTabs.recordInit(TOP, { enabled: true, top: true, url: TOP.url });
  const detected = CJTabs.recordEngine(TOP, 'cmp-detected');
  await Promise.all([init, detected]);
  assert.equal((await engineOf(CJTabs, 'DOC-TOP')).state, 'cmp-detected');
});

test("recordEngine and recordPopup add a missing doc for frame 0 only: a sub-frame's messages need its init's doc", async () => {
  const { clock, CJTabs } = setup();
  await CJTabs.recordEngine({ ...TOP, documentId: 'DOC-FRAME-0' }, 'detecting');
  let tab = await CJTabs.getTab(7);
  assert.deepEqual(tab.docs['DOC-FRAME-0'], {
    frameId: 0, top: true, prerender: false, url: TOP.url, site: 'shop.test',
    engine: { state: 'detecting', cmp: null, isCosmetic: false, at: clock.now() }, leftAlone: null,
  });
  assert.equal(tab.topDocumentId, null, 'only a top-frame init sets the top fields');

  // The engine reports from every frame before its init is answered; a sub-frame's
  // report, banner or done adds nothing, and its banner gets no decision.
  await CJTabs.recordEngine(SUB, 'detecting');
  assert.equal(await CJTabs.recordPopup(SUB, 'truyo'), null);
  await CJTabs.recordEngine(SUB, 'done', { cmp: 'truyo', isCosmetic: true });
  assert.deepEqual(Object.keys((await CJTabs.getTab(7)).docs), ['DOC-FRAME-0']);

  // Once its init has added the doc (the engine runs there), they apply to it.
  await CJTabs.recordInit(SUB, { enabled: true, top: false, url: SUB.url });
  assert.equal(await CJTabs.recordPopup(SUB, 'truyo'), 'decide');
  tab = await CJTabs.getTab(7);
  assert.deepEqual([tab.docs['DOC-SUB'].engine.state, tab.docs['DOC-SUB'].engine.cmp], ['popup-found', 'truyo']);
});

// A sub-frame of tab 7 whose document is documentId, at url.
const subFrame = (i, url, documentId = `DOC-F${i}`) => ({ tab: TAB, frameId: 100 + i, documentId, url, documentLifecycle: 'active' });
// An ad slot's URL, of the length ad URLs run to.
const adUrl = (i) => `https://ads.tracker.test/slot?i=${i}&${'k=v&'.repeat(100)}`;
// A consent platform's frame, where the engine runs.
const cmpUrl = (i) => `https://cmp.example/index.html?message_id=${i}`;
const docIds = async (CJTabs) => Object.keys((await CJTabs.getTab(7)).docs);

test('500 sub-frame inits on one page leave a bounded record', async () => {
  const { chrome, CJTabs } = setup();
  await CJTabs.recordInit(TOP, { enabled: true, top: true, url: TOP.url });
  await CJTabs.recordContentReady(TOP, { top: true, url: TOP.url, legacyTraces: false });
  const before = JSON.stringify(await CJTabs.getTab(7));
  const writes = sessionWrites(chrome);
  for (let i = 0; i < 500; i++) {
    // What an ad frame's engine and content.js send: a report, the init (answered
    // enabled: false), a report while it waits, and CONTENT_READY. Then an about:blank
    // frame's content.js.
    const ad = subFrame(i, adUrl(i));
    await CJTabs.recordEngine(ad, 'detecting');
    await CJTabs.recordInit(ad, { enabled: false, top: false, url: ad.url });
    await CJTabs.recordEngine(ad, 'init');
    await CJTabs.recordContentReady(ad, { top: false, url: ad.url, legacyTraces: false });
    const blank = subFrame(i, 'about:blank', `DOC-BLANK-${i}`);
    await CJTabs.recordContentReady(blank, { top: false, url: blank.url, legacyTraces: false });
  }
  assert.equal(JSON.stringify(await CJTabs.getTab(7)), before, 'the record holds the top document only');
  assert.equal(sessionWrites(chrome), writes, 'nothing was written');

  // Frames where the engine runs, each of which finds no banner: the record keeps the
  // newest, up to the limit.
  for (let i = 0; i < 500; i++) {
    const frame = subFrame(1000 + i, cmpUrl(i));
    await CJTabs.recordInit(frame, { enabled: true, top: false, url: frame.url });
    await CJTabs.recordEngine(frame, 'nothing');
  }
  const ids = await docIds(CJTabs);
  assert.equal(ids.length, 32);
  assert.deepEqual(ids, ['DOC-TOP', ...Array.from({ length: 31 }, (_, k) => `DOC-F${1469 + k}`)]);
});

test('a full record drops finished docs first, oldest first, and keeps those still at work', async () => {
  const { clock, CJTabs } = setup();
  await CJTabs.recordInit(TOP, { enabled: true, top: true, url: TOP.url });
  // A banner being decided, an optOut under way, and a banner action just reported done
  // (its page check reads the doc): still at work.
  const deciding = subFrame(1, cmpUrl(1));
  const optingOut = subFrame(2, cmpUrl(2));
  const acted = subFrame(3, cmpUrl(3));
  for (const frame of [deciding, optingOut, acted]) await CJTabs.recordInit(frame, { enabled: true, top: false, url: frame.url });
  assert.equal(await CJTabs.recordPopup(deciding, 'cwarn'), 'decide');
  await CJTabs.recordEngine(optingOut, 'opting-out');
  await CJTabs.recordEngine(acted, 'done', { cmp: 'cwarn', isCosmetic: true });
  // Then 100 frames whose engines have ended: nothing found, or an optOut that failed.
  for (let i = 0; i < 100; i++) {
    const frame = subFrame(10 + i, cmpUrl(10 + i));
    await CJTabs.recordInit(frame, { enabled: true, top: false, url: frame.url });
    await CJTabs.recordEngine(frame, i % 2 ? 'nothing' : 'opt-out-failed');
  }
  const ids = await docIds(CJTabs);
  assert.equal(ids.length, 32);
  assert.deepEqual(ids.slice(0, 4), ['DOC-TOP', 'DOC-F1', 'DOC-F2', 'DOC-F3'], 'the top doc, and the docs still at work');
  assert.deepEqual(ids.slice(4), Array.from({ length: 28 }, (_, k) => `DOC-F${82 + k}`), 'the newest finished docs');
  const record = await CJTabs.getTab(7);
  assert.deepEqual(
    [record.docs['DOC-F1'].engine.state, record.docs['DOC-F2'].engine.state, record.docs['DOC-F3'].engine.isCosmetic],
    ['popup-found', 'opting-out', true],
  );
  assert.equal(await CJTabs.recordDecision(7, 'DOC-F1', 'opting-out'), true, 'the decision under way still lands');

  // Ten minutes on, nothing is under way in a state unchanged that long: those docs go
  // as new ones come.
  await clock.advance(10 * 60000);
  for (let i = 0; i < 4; i++) {
    const frame = subFrame(500 + i, cmpUrl(500 + i));
    await CJTabs.recordInit(frame, { enabled: true, top: false, url: frame.url });
  }
  const later = await docIds(CJTabs);
  assert.equal(later.length, 32);
  assert.deepEqual(later.filter((id) => ['DOC-F1', 'DOC-F2', 'DOC-F3'].includes(id)), []);
  assert.equal(later[0], 'DOC-TOP');
});

test('when every doc is at work, a new sub-frame doc is not kept, and its messages stand down', async () => {
  const { CJTabs } = setup();
  await CJTabs.recordInit(TOP, { enabled: true, top: true, url: TOP.url });
  for (let i = 0; i < 31; i++) {
    const frame = subFrame(i, cmpUrl(i));
    await CJTabs.recordInit(frame, { enabled: true, top: false, url: frame.url });
    assert.equal(await CJTabs.recordPopup(frame, 'cwarn'), 'decide');
  }
  const full = JSON.stringify(await CJTabs.getTab(7));
  const late = subFrame(99, cmpUrl(99));
  await CJTabs.recordInit(late, { enabled: true, top: false, url: late.url });
  await CJTabs.recordEngine(late, 'detecting');
  assert.equal(await CJTabs.recordPopup(late, 'cwarn'), null, 'no decision');
  assert.equal(await CJTabs.recordDecision(7, late.documentId, 'opting-out'), false, 'no optOut');
  await CJTabs.recordEngine(late, 'done', { cmp: 'cwarn', isCosmetic: true });
  assert.equal(JSON.stringify(await CJTabs.getTab(7)), full, 'the record is as it was');

  // A new top document's doc is always kept.
  const next = { ...TOP, documentId: 'DOC-TOP-2', url: 'https://www.shop.test/next' };
  await CJTabs.recordInit(next, { enabled: true, top: true, url: next.url });
  const record = await CJTabs.getTab(7);
  assert.equal(record.topDocumentId, 'DOC-TOP-2');
  assert.equal(record.docs['DOC-TOP-2'].engine.state, 'detecting');
});

// A page Chrome prerenders in tab 7: its top document (an outermost frame that is not
// frame 0), at PRE_URL.
const PRE_URL = 'https://www.shop.test/checkout';
const PRE = { tab: TAB, frameId: 9, documentId: 'DOC-PRE', url: PRE_URL, documentLifecycle: 'prerender' };
const frameOf = ({ frameId, documentId, url, documentLifecycle = 'active' }, parentFrameId) => ({ frameId, parentFrameId, documentId, url, documentLifecycle });

test('recordEngine and recordPopup decide top by isTopFrame: a prerendered top document is top', async () => {
  const { chrome, clock, CJTabs } = setup();
  const PRE_2 = { ...PRE, frameId: 11, documentId: 'DOC-PRE-2' };
  chrome._.setFrames(7, [frameOf(TOP, -1), frameOf(PRE, -1), frameOf(PRE_2, -1)]);
  // Its engine reports before its init is seen: the doc it adds is the page's top one.
  await CJTabs.recordEngine(PRE, 'detecting');
  assert.deepEqual((await CJTabs.getTab(7)).docs['DOC-PRE'], {
    frameId: 9, top: true, prerender: true, url: PRE_URL, site: 'shop.test',
    engine: { state: 'detecting', cmp: null, isCosmetic: false, at: clock.now() }, leftAlone: null,
  });
  // Its banner waits until the page is shown.
  assert.equal(await CJTabs.recordPopup(PRE, 'cwarn'), 'wait');
  assert.equal((await CJTabs.getTab(7)).docs['DOC-PRE'].pendingPopup, true);
  // A banner found first, in another prerendered page, adds its top doc too.
  assert.equal(await CJTabs.recordPopup(PRE_2, 'cwarn'), 'wait');
  const doc = (await CJTabs.getTab(7)).docs['DOC-PRE-2'];
  assert.deepEqual([doc.top, doc.prerender, doc.engine.state, doc.engine.cmp], [true, true, 'popup-found', 'cwarn']);
  // Neither takes the tab's top: that waits until its page is shown.
  assert.equal((await CJTabs.getTab(7)).topDocumentId, null);
});

test("R56(2): at 32 docs, a prerendering page's top doc is kept until activation, and its frame docs survive the activation", async () => {
  const { chrome, CJTabs } = setup({ warnings: [] });
  const CMP = { tab: TAB, frameId: 10, documentId: 'DOC-PRE-CMP', url: cmpUrl(0), documentLifecycle: 'prerender' };
  chrome._.setFrames(7, [frameOf(TOP, -1), frameOf(PRE, -1), frameOf(CMP, 9)]);
  await CJTabs.recordInit(TOP, { enabled: true, top: true, url: TOP.url });
  // The prerendering page's engine found no banner in its top document (nothing under way
  // there), and one in its consent frame, which waits until the page is shown.
  await CJTabs.recordInit(PRE, { enabled: true, top: true, url: PRE_URL });
  await CJTabs.recordEngine(PRE, 'nothing');
  await CJTabs.recordInit(CMP, { enabled: true, top: false, url: CMP.url });
  assert.equal(await CJTabs.recordPopup(CMP, 'cwarn'), 'wait');
  // The shown page's frames fill the record, their engines done with nothing found.
  for (let i = 0; i < 60; i++) {
    const frame = subFrame(i, cmpUrl(100 + i));
    await CJTabs.recordInit(frame, { enabled: true, top: false, url: frame.url });
    await CJTabs.recordEngine(frame, 'nothing');
  }
  const ids = await docIds(CJTabs);
  assert.equal(ids.length, 32);
  assert.deepEqual(ids.slice(0, 3), ['DOC-TOP', 'DOC-PRE', 'DOC-PRE-CMP'], "the prerendering page's top doc stays, and its frame's, at work");

  // The page is shown: it becomes the tab's top page with its frame's doc, whose banner is decided now.
  chrome._.setFrames(7, [frameOf({ ...PRE, frameId: 0, documentLifecycle: 'active' }, -1), frameOf({ ...CMP, documentLifecycle: 'active' }, 0)]);
  assert.deepEqual([...await CJTabs.onActivated(7, 'DOC-PRE', PRE_URL)], ['DOC-PRE-CMP']);
  let record = await CJTabs.getTab(7);
  assert.equal(record.topDocumentId, 'DOC-PRE');
  assert.deepEqual(Object.keys(record.docs), ['DOC-PRE', 'DOC-PRE-CMP']);
  assert.deepEqual(Object.values(record.docs).map((d) => d.prerender), [false, false]);
  // Its commit, which follows, changes nothing.
  await CJTabs.onTopCommit({
    tabId: 7, frameId: 0, parentFrameId: -1, documentId: 'DOC-PRE', url: PRE_URL, documentLifecycle: 'active', transitionQualifiers: [],
  });
  record = await CJTabs.getTab(7);
  assert.deepEqual([record.topDocumentId, Object.keys(record.docs)], ['DOC-PRE', ['DOC-PRE', 'DOC-PRE-CMP']]);
});

test('a page that prerenders 50 pages: the record keeps the top docs of the newest 10 of them, beside its 32', async () => {
  const { CJTabs } = setup();
  await CJTabs.recordInit(TOP, { enabled: true, top: true, url: TOP.url });
  // 31 consent frames of the shown page whose banners are being decided: at work, so the
  // record is full of docs that stay.
  for (let i = 0; i < 31; i++) {
    const frame = subFrame(i, cmpUrl(i));
    await CJTabs.recordInit(frame, { enabled: true, top: false, url: frame.url });
    assert.equal(await CJTabs.recordPopup(frame, 'cwarn'), 'decide');
  }
  // Then the page prerenders 50 pages, one after another, as Chrome cancels the one before;
  // the engine in each top document finds nothing.
  for (let i = 0; i < 50; i++) {
    const pre = { ...PRE, frameId: 200 + i, documentId: `DOC-PRE-${i}`, url: `${PRE_URL}?i=${i}` };
    await CJTabs.recordInit(pre, { enabled: true, top: true, url: pre.url });
    await CJTabs.recordEngine(pre, 'nothing');
  }
  const ids = await docIds(CJTabs);
  assert.equal(ids.length, 42);
  assert.deepEqual(ids.slice(0, 32), ['DOC-TOP', ...Array.from({ length: 31 }, (_, k) => `DOC-F${k}`)]);
  assert.deepEqual(ids.slice(32), Array.from({ length: 10 }, (_, k) => `DOC-PRE-${40 + k}`));
});

test('recordEngine: a terminal state is sticky', async () => {
  const { CJTabs } = setup();
  await CJTabs.recordEngine(TOP, 'done', { cmp: 'truyo', isCosmetic: false });
  for (const later of ['detecting', 'cmp-detected', 'popup-found', 'opting-out', 'nothing']) {
    await CJTabs.recordEngine(TOP, later, { cmp: 'other', isCosmetic: true });
  }
  const engine = await engineOf(CJTabs, 'DOC-TOP');
  assert.deepEqual([engine.state, engine.cmp, engine.isCosmetic], ['done', 'truyo', false]);
});

test('recordEngine: popup-found does not replace opting-out', async () => {
  const { CJTabs } = setup();
  await CJTabs.recordEngine(TOP, 'popup-found', { cmp: 'truyo' });
  await CJTabs.recordEngine(TOP, 'opting-out');
  await CJTabs.recordEngine(TOP, 'popup-found', { cmp: 'other' });
  const engine = await engineOf(CJTabs, 'DOC-TOP');
  assert.deepEqual([engine.state, engine.cmp], ['opting-out', 'truyo']);
});

test('recordEngine: at changes only when the state changes', async () => {
  const { clock, CJTabs } = setup();
  const t0 = clock.now();
  await CJTabs.recordEngine(TOP, 'cmp-detected');
  await clock.advance(1000);
  await CJTabs.recordEngine(TOP, 'cmp-detected');
  assert.equal((await engineOf(CJTabs, 'DOC-TOP')).at, t0);

  await clock.advance(1000);
  await CJTabs.recordEngine(TOP, 'popup-found', { cmp: 'truyo' });
  await clock.advance(1000);
  await CJTabs.recordEngine(TOP, 'done', { cmp: 'truyo', isCosmetic: true });
  await clock.advance(1000);
  await CJTabs.recordEngine(TOP, 'done');
  assert.deepEqual(await engineOf(CJTabs, 'DOC-TOP'), { state: 'done', cmp: 'truyo', isCosmetic: true, at: t0 + 3000 });
});

test('isTopFrame asks webNavigation.getFrame by documentId', async () => {
  const { chrome, CJTabs } = setup();
  chrome._.setFrames(7, [
    { frameId: 0, parentFrameId: -1, documentId: 'DOC-TOP' },
    { frameId: 4, parentFrameId: 0, documentId: 'DOC-SUB' },
    { frameId: 9, parentFrameId: -1, documentId: 'DOC-PRERENDER' },
  ]);
  assert.equal(await CJTabs.isTopFrame(TOP), true);
  assert.equal(await CJTabs.isTopFrame(SUB), false);
  assert.equal(await CJTabs.isTopFrame({ tab: TAB, frameId: 9, documentId: 'DOC-PRERENDER' }), true);
  const { args } = chrome._.calls.find((c) => c.api === 'webNavigation.getFrame');
  assert.deepEqual(args.map((a) => ({ ...a })), [{ tabId: 7, documentId: 'DOC-TOP' }]); // copied out of the vm realm
});

test('isTopFrame falls back to frameId 0 when getFrame returns null or rejects', async () => {
  const empty = setup();
  assert.equal(await empty.CJTabs.isTopFrame(TOP), true);
  assert.equal(await empty.CJTabs.isTopFrame(SUB), false);

  const rejecting = setup({
    wrap: withNamespace('webNavigation', () => ({ getFrame: () => Promise.reject(new Error('No frame with id 4.')) })),
  });
  assert.equal(await rejecting.CJTabs.isTopFrame(TOP), true);
  assert.equal(await rejecting.CJTabs.isTopFrame(SUB), false);
});

test('recording errors are logged with console.warn, never thrown', async () => {
  const warnings = [];
  const { CJTabs } = setup({
    warnings,
    wrap: withNamespace('storage', (chrome) => ({
      session: {
        get: (keys) => chrome.storage.session.get(keys),
        set: () => Promise.reject(new Error('QUOTA_BYTES quota exceeded')),
      },
    })),
  });
  assert.equal(await CJTabs.recordInit(TOP, { enabled: true, top: true, url: TOP.url }), null);
  assert.equal(await CJTabs.recordEngine(TOP, 'nothing'), null);
  assert.equal(await CJTabs.recordEngine({ frameId: 0, documentId: 'NO-TAB' }, 'detecting'), null);
  assert.equal(warnings.length, 3);
  assert.match(String(warnings[0].at(-1)), /QUOTA_BYTES/);
});

test("a sub-frame's site that cannot be recorded is logged with console.warn, never thrown", async () => {
  const warnings = [];
  const { CJTabs } = setup({
    warnings,
    wrap: withNamespace('storage', (chrome) => ({
      session: {
        get: (keys) => chrome.storage.session.get(keys),
        set: () => Promise.reject(new Error('QUOTA_BYTES quota exceeded')),
      },
    })),
  });
  const details = { tabId: 7, frameId: 4, parentFrameId: 0, documentId: 'DOC-SUB', url: 'https://ads.tracker.net/f', documentLifecycle: 'active' };
  assert.equal(await CJTabs.onFrameCommit(details), undefined);
  assert.equal(warnings.length, 1);
  assert.match(String(warnings[0].at(-1)), /QUOTA_BYTES/);
});

test('flagPages leaves a page whose content.js has reported as it is, and does not count it as flagged', async () => {
  const { chrome, CJTabs } = setup();
  const page = (documentId, url) => ({ documentId, url, incognito: false });
  const SHOWN = page('DOC-TOP', TOP.url);
  // Tab 7's page has reported (its top frame's CONTENT_READY). Tab 8 has no record. In
  // tab 9 only a sub-frame has reported, which says nothing about its page.
  await CJTabs.recordContentReady(TOP, { top: true, url: TOP.url, legacyTraces: false });
  await CJTabs.recordContentReady({ ...SUB, tab: { id: 9, incognito: false } }, { top: false, url: SUB.url, legacyTraces: false });
  const reported = await CJTabs.getTab(7);
  assert.equal(reported.docs['DOC-TOP'].contentReady, true);

  let writes = sessionWrites(chrome);
  const flagged = await CJTabs.flagPages([
    { tabId: 7, page: SHOWN, flags: { unknown: true } },
    { tabId: 8, page: page('DOC-8', 'https://b.test/'), flags: { unknown: true } },
    { tabId: 9, page: page('DOC-9', 'https://c.test/'), flags: { unknown: true } },
  ]);
  assert.deepEqual([...flagged], [8, 9]);
  assert.deepEqual(await CJTabs.getTab(7), reported, 'left as it is');
  assert.deepEqual([(await CJTabs.getTab(8)).unknown, (await CJTabs.getTab(9)).unknown], [true, true]);
  assert.equal(sessionWrites(chrome) - writes, 1, 'one write');

  // Nothing to flag: nothing is written.
  writes = sessionWrites(chrome);
  assert.deepEqual([...await CJTabs.flagPages([{ tabId: 7, page: SHOWN, flags: { unknown: true } }])], []);
  assert.equal(sessionWrites(chrome) - writes, 0);

  // Only unknown is left out: its other flags apply, as 1.1.2's stylesheet holds the page
  // whether its content.js has reported or not.
  assert.deepEqual([...await CJTabs.flagPages([{ tabId: 7, page: SHOWN, flags: { unknown: true, needsReload: true, mark: '!' } }])], [7]);
  const marked = await CJTabs.getTab(7);
  assert.deepEqual([marked.unknown, marked.needsReload, marked.mark], [false, true, '!']);

  // A page that could not be read has no doc to have reported: it is flagged.
  assert.deepEqual([...await CJTabs.flagPages([{ tabId: 10, page: null, flags: { unknown: true } }])], [10]);
  assert.equal((await CJTabs.getTab(10)).unknown, true);
});
