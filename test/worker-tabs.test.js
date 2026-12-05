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

test('recordInit from a sub-frame adds its doc and leaves the top fields alone', async () => {
  const { clock, CJTabs } = setup();
  await CJTabs.recordInit(SUB, { enabled: false, top: false, url: SUB.url });
  let tab = await CJTabs.getTab(7);
  assert.deepEqual([tab.topDocumentId, tab.topUrl, tab.topSite], [null, null, null]);

  await CJTabs.recordInit(TOP, { enabled: true, top: true, url: TOP.url });
  await CJTabs.recordInit({ ...SUB, documentId: 'DOC-SUB-2' }, { enabled: true, top: false, url: SUB.url });
  tab = await CJTabs.getTab(7);
  assert.deepEqual([tab.topDocumentId, tab.topUrl, tab.topSite], ['DOC-TOP', TOP.url, 'shop.test']);
  assert.deepEqual(tab.docs['DOC-SUB'], {
    frameId: 4, top: false, prerender: false, url: SUB.url, site: 'widget.test',
    engine: { state: 'disabled', cmp: null, isCosmetic: false, at: clock.now() }, leftAlone: null,
  });
  assert.equal(tab.docs['DOC-SUB-2'].engine.state, 'detecting');
});

test('recordInit re-initialising a document keeps a terminal state', async () => {
  const { CJTabs } = setup();
  await CJTabs.recordInit(TOP, { enabled: true, top: true, url: TOP.url });
  await CJTabs.recordEngine(TOP, 'nothing');
  await CJTabs.recordInit(TOP, { enabled: true, top: true, url: TOP.url });
  await CJTabs.recordInit(TOP, { enabled: false, top: true, url: TOP.url });
  assert.equal((await engineOf(CJTabs, 'DOC-TOP')).state, 'nothing');

  await CJTabs.recordInit(SUB, { enabled: false, top: false, url: SUB.url });
  await CJTabs.recordInit(SUB, { enabled: true, top: false, url: SUB.url });
  assert.equal((await engineOf(CJTabs, 'DOC-SUB')).state, 'disabled');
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

test('recordEngine creates a missing doc from the sender', async () => {
  const { clock, CJTabs } = setup();
  await CJTabs.recordEngine(SUB, 'detecting');
  await CJTabs.recordEngine({ ...TOP, documentId: 'DOC-FRAME-0' }, 'detecting');
  const tab = await CJTabs.getTab(7);
  assert.deepEqual(tab.docs['DOC-SUB'], {
    frameId: 4, top: false, prerender: false, url: SUB.url, site: 'widget.test',
    engine: { state: 'detecting', cmp: null, isCosmetic: false, at: clock.now() }, leftAlone: null,
  });
  assert.equal(tab.docs['DOC-FRAME-0'].top, true);
  assert.equal(tab.topDocumentId, null, 'only a top-frame init sets the top fields');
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
