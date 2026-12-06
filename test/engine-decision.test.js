// Cookie Jar decides when the engine acts. The engine runs detect-only and reports a
// banner (popupFound); the worker sends optOut to that document only when the policy
// is active and nobody has typed on the page, and records why when it leaves a banner
// alone. Driven through background.js's listeners against the chrome stub and the
// fake clock (the vm's global setTimeout).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadBackground } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';

const TOP_URL = 'https://www.shop.example/cart';
const FRAME_URL = 'https://widget.example/w';
const NEXT_URL = 'https://www.news.example/story';
const OTHER_URL = 'https://www.other.example/';
const CMP_URL = 'https://cmp.example/index.html?message_id=1'; // a consent platform's frame, where the engine runs
const TAB = { id: 1, incognito: false, url: TOP_URL };
// A message sender: a document in tab 1.
const sender = (frameId, documentId, url, over = {}) => ({ tab: TAB, frameId, documentId, url, ...over });
const A = sender(0, 'A', TOP_URL); // the top document
const B = sender(3, 'B', FRAME_URL); // a sub-frame's document
// webNavigation's view of a sender's frame.
const frameOf = (s, parentFrameId, documentLifecycle = 'active') => ({
  frameId: s.frameId, parentFrameId, documentId: s.documentId, url: s.url, documentLifecycle,
});
const FRAMES = [frameOf(A, -1), frameOf(B, 0)];
const INIT = { type: 'init', url: TOP_URL };
const POPUP = { type: 'popupFound', cmp: 'truyo', url: TOP_URL };
const OPT_OUT_TO = (documentId) => ({ tabId: 1, msg: { type: 'optOut' }, options: { documentId } });
// webNavigation.onCommitted's details for a top-level document of tab 1.
const commitOf = (documentId, url, over = {}) => ({
  tabId: 1, frameId: 0, parentFrameId: -1, documentId, url, documentLifecycle: 'active',
  frameType: 'outermost_frame', transitionType: 'link', transitionQualifiers: [], ...over,
});

// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => structuredClone(value);
// Lets every queued promise chain finish; the fake clock's timers wait for advance().
const flush = () => new Promise((resolve) => setImmediate(resolve));

function setup({ sync = {}, frames = FRAMES } = {}) {
  const clock = createClock();
  const chrome = createChrome({ clock });
  Object.assign(chrome._.storage.sync, structuredClone(sync));
  // A worker that has run in this session already: its start re-injects nothing.
  chrome._.storage.session.meta = { startedAt: 0, incognitoReset: false };
  chrome._.addTab({ id: 1, windowId: 1, active: true, incognito: false, url: TOP_URL });
  chrome._.setFrames(1, frames);
  const sent = [];
  // The pages' answers by message type: (documentId, msg) => the reply. By default
  // nobody has typed, and every other message gets no reply.
  const answers = { GET_INPUT_STATE: () => ({ inputSeen: false }) };
  chrome._.onTabMessage((tabId, msg, options) => {
    sent.push(plain({ tabId, msg, options }));
    return answers[msg.type] ? answers[msg.type](options && options.documentId, msg) : undefined;
  });
  const bg = loadBackground({ chrome, clock });
  bg.get('CJState').now = clock.now;
  const CJTabs = bg.get('CJTabs');
  const h = {
    clock,
    chrome,
    bg,
    CJTabs,
    answers,
    // The tab messages sent so far with this type.
    sent: (type) => sent.filter((s) => s.msg.type === type),
    // A message through background.js's listener; resolves with the tab messages it caused.
    async message(msg, from) {
      const before = sent.length;
      await chrome._.emit('runtime.onMessage', msg, from);
      await flush();
      return sent.slice(before);
    },
    // webNavigation.onCommitted for a top-level document of tab 1.
    async commit(documentId, url, over = {}) {
      await chrome._.emit('webNavigation.onCommitted', commitOf(documentId, url, over));
      await flush();
    },
    record: async (tabId = 1) => plain(await CJTabs.getTab(tabId)),
    doc: async (documentId, tabId = 1) => plain((await CJTabs.getTab(tabId)).docs[documentId]),
    // Tab 1 shows TOP_URL in document A, whose engine has started.
    async start() {
      await h.commit('A', TOP_URL);
      await h.message(INIT, A);
    },
  };
  return h;
}

test('popupFound on an active, idle page sends optOut to that document only', async () => {
  const h = setup();
  await h.start();
  let stateAtSend = null;
  h.answers.optOut = () => { stateAtSend = h.chrome._.storage.session.tabs['1'].docs.A.engine.state; };
  await h.message(POPUP, A);
  assert.deepEqual(h.sent('GET_INPUT_STATE').map((s) => s.options), [{ documentId: 'A' }, { documentId: 'B' }]);
  assert.deepEqual(h.sent('optOut'), [OPT_OUT_TO('A')]);
  assert.equal(stateAtSend, 'opting-out', "'opting-out' is recorded before the send");
  const doc = await h.doc('A');
  assert.deepEqual([doc.engine.state, doc.engine.cmp, doc.leftAlone], ['opting-out', 'truyo', null]);
});

test('typing in any frame leaves the banner alone', async () => {
  const h = setup();
  h.answers.GET_INPUT_STATE = (documentId) => ({ inputSeen: documentId === 'B' });
  await h.start();
  await h.message(POPUP, A);
  assert.deepEqual(h.sent('optOut'), []);
  const doc = await h.doc('A');
  assert.deepEqual([doc.engine.state, doc.leftAlone], ['left-alone', 'typing']);
});

test('silent frame does not block optOut', async () => {
  const h = setup();
  h.answers.GET_INPUT_STATE = (documentId) => (documentId === 'B' ? new Promise(() => {}) : { inputSeen: false });
  await h.start();
  await h.message(POPUP, A);
  await h.clock.advance(499);
  assert.deepEqual(h.sent('optOut'), [], 'the silent frame has 500 ms');
  await h.clock.advance(1);
  assert.deepEqual(h.sent('optOut'), [OPT_OUT_TO('A')]);
});

test('a frame that cannot be reached counts as not typing at once', async () => {
  const h = setup();
  h.answers.GET_INPUT_STATE = (documentId) => {
    if (documentId === 'B') throw new Error('Could not establish connection. Receiving end does not exist.');
    return { inputSeen: false };
  };
  await h.start();
  await h.message(POPUP, A);
  assert.deepEqual(h.sent('optOut'), [OPT_OUT_TO('A')], 'sent without waiting for the 500 ms timeout');
});

test('focus in a frame Cookie Jar cannot reach counts as typing; a reachable frame with no input does not', async () => {
  // C: an embedded sign-in frame, where Cookie Jar's scripts never run.
  const C = sender(5, 'C', 'https://accounts.google.com/gsi/iframe');
  const frames = [frameOf(A, -1), frameOf(B, 0), frameOf(C, 0)];
  const UNREACHABLE = new Error('Could not establish connection. Receiving end does not exist.');
  // Each frame's answer: A, the top frame, has focus on one of its child frames.
  const decided = async (answerOf, wait = 0) => {
    const h = setup({ frames });
    h.answers.GET_INPUT_STATE = answerOf;
    await h.start();
    await h.message(POPUP, A);
    await h.clock.advance(wait);
    const doc = await h.doc('A');
    return [doc.engine.state, doc.leftAlone, h.sent('optOut').length];
  };
  const focusInA = (documentId) => ({ inputSeen: false, focusInChildFrame: documentId === 'A' });

  assert.deepEqual(await decided((documentId) => {
    if (documentId === 'C') throw UNREACHABLE;
    return focusInA(documentId);
  }), ['left-alone', 'typing', 0], 'the focused frame may be the one that cannot be reached');
  // A frame that never answers cannot be reached either: after 500 ms, the same.
  assert.deepEqual(await decided((documentId) => (documentId === 'C' ? new Promise(() => {}) : focusInA(documentId)), 500),
    ['left-alone', 'typing', 0]);
  // An answer that is not content.js's (no inputSeen) is no reach either.
  assert.deepEqual(await decided((documentId) => (documentId === 'C' ? {} : focusInA(documentId))), ['left-alone', 'typing', 0]);

  // Every frame reached: the focused one has seen no input, so nobody is typing.
  assert.deepEqual(await decided(focusInA), ['opting-out', null, 1]);
  // A frame that cannot be reached, with focus in no child frame: nobody is typing.
  assert.deepEqual(await decided((documentId) => {
    if (documentId === 'C') throw UNREACHABLE;
    return { inputSeen: false, focusInChildFrame: false };
  }), ['opting-out', null, 1]);
});

test('a pause landing during the input check wins', async () => {
  const h = setup();
  h.answers.GET_INPUT_STATE = async () => {
    await h.chrome.storage.sync.set({ pausedDomains: ['shop.example'] }); // the top site
    return { inputSeen: false };
  };
  await h.start();
  await h.message(POPUP, A);
  assert.equal(h.sent('GET_INPUT_STATE').length, 2, 'the pause landed during the check');
  assert.deepEqual(h.sent('optOut'), []);
  const doc = await h.doc('A');
  assert.deepEqual([doc.engine.state, doc.leftAlone], ['left-alone', 'paused']);
});

test('auto-reject turned off after init leaves a later banner alone', async () => {
  const h = setup();
  await h.commit('A', TOP_URL);
  const [init] = await h.message(INIT, A);
  assert.equal(init.msg.config.enabled, true, 'enabled at init');
  await h.chrome.storage.sync.set({ preferences: { autoConsent: { enabled: false } } });
  await h.message(POPUP, A);
  assert.deepEqual(h.sent('optOut'), []);
  assert.deepEqual(h.sent('GET_INPUT_STATE'), [], 'left alone before any frame is asked');
  const doc = await h.doc('A');
  assert.deepEqual([doc.engine.state, doc.leftAlone], ['left-alone', 'banners-off-by-you']);
});

test("a banner on a page that stands down is left alone: 'paused', 'holding', or the top reason", async () => {
  const cases = [
    { url: 'http://localhost:3000/', expect: 'local-site' },
    // On a sign-in page Cookie Jar holds still (snooze.test.js has 'snoozed' first).
    { url: 'https://accounts.google.com/signin', expect: 'holding' },
    { url: TOP_URL, flags: { needsReload: true }, expect: 'needs-reload' },
    // 'needs-reload' is the top reason here, but a pause by the person names it.
    { url: TOP_URL, flags: { needsReload: true }, sync: { pausedDomains: ['shop.example'] }, expect: 'paused' },
  ];
  for (const c of cases) {
    const top = sender(0, 'T', c.url, { tab: { ...TAB, url: c.url } });
    const h = setup({ sync: c.sync, frames: [frameOf(top, -1)] });
    await h.commit('T', c.url);
    if (c.flags) await h.CJTabs.updateTab(1, (tab) => Object.assign(tab, c.flags));
    await h.message({ ...POPUP, url: c.url }, top);
    const doc = await h.doc('T');
    assert.deepEqual([doc.engine.state, doc.leftAlone], ['left-alone', c.expect], c.expect);
    assert.deepEqual(h.sent('optOut'), [], c.expect);
  }
});

test('prerendered popupFound waits for activation, then decides', async () => {
  // Tab 1 shows A while page R is prerendered in it (an outermost frame that is not frame 0).
  const R = sender(7, 'R', NEXT_URL, { documentLifecycle: 'prerender' });
  const h = setup({ frames: [frameOf(A, -1), frameOf(R, -1, 'prerender')] });
  await h.start();
  const [init] = await h.message({ type: 'init', url: NEXT_URL }, R);
  assert.equal(init.msg.config.enabled, true, 'a prerendered top frame is answered as one');
  await h.message({ ...POPUP, url: NEXT_URL }, R);
  assert.deepEqual(h.sent('GET_INPUT_STATE'), [], 'nothing is checked while prerendering');
  assert.deepEqual(h.sent('optOut'), []);
  let record = await h.record();
  assert.equal(record.topDocumentId, 'A', 'a prerendering page does not take over the record');
  assert.deepEqual(
    [record.docs.R.prerender, record.docs.R.pendingPopup, record.docs.R.engine.state],
    [true, true, 'popup-found'],
  );

  // R is shown: it becomes the tab's main frame, and content.js reports the activation.
  const shown = sender(0, 'R', NEXT_URL, { tab: { ...TAB, url: NEXT_URL }, documentLifecycle: 'active' });
  h.chrome._.setFrames(1, [frameOf(shown, -1)]);
  await h.message({ type: 'PAGE_EVENT', kind: 'prerender-activated' }, shown);
  assert.deepEqual(h.sent('GET_INPUT_STATE').map((s) => s.options), [{ documentId: 'R' }]);
  assert.deepEqual(h.sent('optOut'), [OPT_OUT_TO('R')]);
  record = await h.record();
  assert.deepEqual([record.topDocumentId, record.topUrl, record.topSite], ['R', NEXT_URL, 'news.example']);
  assert.deepEqual(Object.keys(record.docs), ['R'], 'the page it replaced is dropped');
  assert.deepEqual(record.seenTopDocs, ['A', 'R']);
  const { prerender, pendingPopup, engine } = record.docs.R;
  assert.deepEqual([prerender, pendingPopup, engine.state], [false, undefined, 'opting-out']);
});

test('a prerendered page shown with a banner in a frame: its frames stay in the record and that banner is decided', async () => {
  // When the page is shown, Chrome commits its document again as frame 0 (webNavigation
  // onCommitted, documentLifecycle 'active') and content.js reports prerender-activated.
  // Either can reach the worker first.
  for (const commitFirst of [true, false]) {
    const order = commitFirst ? 'commit first' : 'prerender-activated first';
    // Tab 1 shows A, with frame B. Page R is prerendered with a consent frame S, and so
    // is page Q, which is never shown. Banners show in S and in Q.
    const prerendering = (frameId, documentId, url) => sender(frameId, documentId, url, { documentLifecycle: 'prerender' });
    const R = prerendering(7, 'R', NEXT_URL);
    const S = prerendering(8, 'S', CMP_URL);
    const Q = prerendering(9, 'Q', OTHER_URL);
    const h = setup({ frames: [...FRAMES, frameOf(R, -1, 'prerender'), frameOf(S, 7, 'prerender'), frameOf(Q, -1, 'prerender')] });
    await h.start();
    await h.message({ type: 'init', url: FRAME_URL }, B);
    await h.message({ type: 'init', url: NEXT_URL }, R);
    await h.message({ type: 'init', url: CMP_URL }, S);
    await h.message({ type: 'init', url: OTHER_URL }, Q);
    await h.message({ ...POPUP, url: CMP_URL }, S);
    await h.message({ ...POPUP, url: OTHER_URL }, Q);
    assert.equal((await h.doc('Q')).pendingPopup, true, order);
    assert.deepEqual(h.sent('GET_INPUT_STATE'), [], `${order}: nothing is checked while prerendering`);
    assert.equal((await h.doc('S')).pendingPopup, true, order);

    // R is shown with its frame S. Chrome drops Q, and A leaves the tab's frames.
    const shown = { tab: { ...TAB, url: NEXT_URL }, documentLifecycle: 'active' };
    const shownR = sender(0, 'R', NEXT_URL, shown);
    const shownS = sender(8, 'S', CMP_URL, shown);
    h.chrome._.setFrames(1, [frameOf(shownR, -1), frameOf(shownS, 0)]);
    const activated = () => h.message({ type: 'PAGE_EVENT', kind: 'prerender-activated' }, shownR);
    if (commitFirst) {
      await h.commit('R', NEXT_URL);
      await activated();
    } else {
      await activated();
      await h.commit('R', NEXT_URL);
    }
    await h.message({ type: 'PAGE_EVENT', kind: 'prerender-activated' }, shownS); // every frame of the page sends one
    assert.deepEqual(h.sent('GET_INPUT_STATE').map((s) => s.options), [{ documentId: 'R' }, { documentId: 'S' }], order);
    assert.deepEqual(h.sent('optOut'), [OPT_OUT_TO('S')], order);
    const record = await h.record();
    assert.deepEqual([record.topDocumentId, record.seenTopDocs], ['R', ['A', 'R']], order);
    assert.deepEqual(Object.keys(record.docs).sort(), ['R', 'S'], `${order}: the page it replaced and the page never shown go`);
    assert.equal(record.docs.R.prerender, false, order);
    const { prerender, pendingPopup, engine } = record.docs.S;
    assert.deepEqual([prerender, pendingPopup, engine.state], [false, undefined, 'opting-out'], order);
  }
});

test('a late prerender-activated for a page the tab has left changes nothing', async () => {
  // R was prerendered, but the tab went on to page S before R's activation event came in.
  const R = sender(7, 'R', NEXT_URL, { documentLifecycle: 'prerender' });
  const S = sender(0, 'S', OTHER_URL, { tab: { ...TAB, url: OTHER_URL } });
  const h = setup({ frames: [frameOf(A, -1), frameOf(R, -1, 'prerender')] });
  await h.start();
  await h.message({ type: 'init', url: NEXT_URL }, R);
  h.chrome._.setFrames(1, [frameOf(S, -1)]);
  await h.commit('S', OTHER_URL);
  await h.message({ type: 'PAGE_EVENT', kind: 'prerender-activated' }, sender(0, 'R', NEXT_URL, { tab: { ...TAB, url: NEXT_URL } }));
  const record = await h.record();
  assert.deepEqual([record.topDocumentId, record.topUrl, record.seenTopDocs], ['S', OTHER_URL, ['A', 'S']]);
  await h.message({ type: 'init', url: OTHER_URL }, S);
  assert.equal((await h.record()).docs.S?.engine.state, 'detecting', "S's engine is recorded");
});

test('optOut to a document that is gone is recorded, not thrown', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);
  t.after(() => process.off('unhandledRejection', onUnhandled));
  const h = setup();
  h.answers.optOut = () => { throw new Error('No frame with id 0 in tab 1.'); };
  await h.start();
  await h.message(POPUP, A);
  await flush();
  assert.equal(h.sent('optOut').length, 1);
  const doc = await h.doc('A');
  assert.deepEqual([doc.engine.state, doc.leftAlone], ['left-alone', 'gone']);
  assert.deepEqual(unhandled, []);
  assert.equal(warn.mock.callCount(), 0);
});

test('engine ports are accepted', async () => {
  const h = setup();
  assert.equal(h.chrome._.listeners('runtime.onConnect').length, 1);
  const port = (name) => ({ name, onDisconnect: { addListener() {} }, onMessage: { addListener() {} } });
  await assert.doesNotReject(h.chrome._.emit('runtime.onConnect', port('instance-1')));
  await assert.doesNotReject(h.chrome._.emit('runtime.onConnect', port('other')));
});

test('one decision per document: a later popupFound for a document opting out or done starts none', async () => {
  const h = setup();
  await h.start();
  await h.message(POPUP, A);
  assert.equal((await h.doc('A')).engine.state, 'opting-out');
  await h.message({ ...POPUP, cmp: 'other' }, A); // the engine reports each banner it sees
  assert.equal(h.sent('GET_INPUT_STATE').length, 2, 'one check: A and B');
  assert.deepEqual(h.sent('optOut'), [OPT_OUT_TO('A')]);

  await h.message({ type: 'autoconsentDone', cmp: 'truyo', isCosmetic: false, url: TOP_URL }, A);
  await h.message(POPUP, A);
  assert.equal((await h.doc('A')).engine.state, 'done');
  assert.equal(h.sent('GET_INPUT_STATE').length, 2);
  assert.deepEqual(h.sent('optOut'), [OPT_OUT_TO('A')]);
});

test('one decision per document: a banner left alone stays left alone', async () => {
  const h = setup();
  h.answers.GET_INPUT_STATE = () => ({ inputSeen: true });
  await h.start();
  await h.message(POPUP, A);
  h.answers.GET_INPUT_STATE = () => ({ inputSeen: false }); // no longer typing
  await h.message(POPUP, A);
  assert.equal(h.sent('GET_INPUT_STATE').length, 2, 'one check: A and B');
  assert.deepEqual(h.sent('optOut'), []);
  const doc = await h.doc('A');
  assert.deepEqual([doc.engine.state, doc.leftAlone], ['left-alone', 'typing']);
});

test('one decision per document: two popupFound at once start one decision', async () => {
  const h = setup();
  await h.start();
  await Promise.all([
    h.chrome._.emit('runtime.onMessage', POPUP, A),
    h.chrome._.emit('runtime.onMessage', { ...POPUP, cmp: 'other' }, A),
  ]);
  await flush();
  assert.equal(h.sent('GET_INPUT_STATE').length, 2, 'one check: A and B');
  assert.deepEqual(h.sent('optOut'), [OPT_OUT_TO('A')]);
});

test('one decision per document: a popupFound after the engine reports more starts none', async () => {
  // The engine sends a popupFound for each consent platform whose banner is open, and a
  // report can move the recorded state back; neither starts a second decision.
  for (const lifecycles of [['runningOptOut', 'optOutSucceeded'], ['cmpDetected']]) {
    const h = setup();
    await h.start();
    await h.message(POPUP, A);
    for (const lifecycle of lifecycles) await h.message({ type: 'report', state: { lifecycle } }, A);
    const before = await h.doc('A');
    await h.message({ ...POPUP, cmp: 'other' }, A);
    assert.equal(h.sent('GET_INPUT_STATE').length, 2, `${lifecycles}: one check, A and B`);
    assert.deepEqual(h.sent('optOut'), [OPT_OUT_TO('A')], `${lifecycles}`);
    assert.deepEqual(await h.doc('A'), before, `${lifecycles}: the later popupFound changes nothing`);
  }
});

test('no optOut for a document whose page was replaced during the input check', async () => {
  const h = setup();
  await h.start();
  let navigated = false;
  h.answers.GET_INPUT_STATE = async () => {
    if (!navigated) {
      navigated = true;
      await h.chrome._.emit('webNavigation.onCommitted', commitOf('NEW', NEXT_URL)); // the tab moves on
    }
    return { inputSeen: false };
  };
  await h.message(POPUP, A);
  assert.equal(h.sent('GET_INPUT_STATE').length, 2, 'the check ran');
  assert.deepEqual(h.sent('optOut'), []);
  const record = await h.record();
  assert.deepEqual([record.topDocumentId, record.docs], ['NEW', {}]);
});

// Record integrity around top documents (ledger ruling R11).

test('a late message from a replaced top document leaves the record on the new page', async () => {
  const OLD = sender(0, 'DOC-OLD', TOP_URL);
  const NEW = sender(0, 'DOC-NEW', NEXT_URL, { tab: { ...TAB, url: NEXT_URL } });
  const h = setup({ frames: [frameOf(OLD, -1)] });
  await h.commit('DOC-OLD', TOP_URL);
  await h.message(INIT, OLD);
  h.chrome._.setFrames(1, [frameOf(NEW, -1)]);
  await h.commit('DOC-NEW', NEXT_URL);
  await h.message({ type: 'init', url: NEXT_URL }, NEW);
  const before = await h.record();

  const [reply] = await h.message(INIT, OLD); // late: the old page's engine was still starting
  assert.deepEqual([reply.msg.type, reply.options], ['initResp', { documentId: 'DOC-OLD' }], 'still answered');
  await h.message({ type: 'cmpDetected', cmp: 'truyo', url: TOP_URL }, OLD);
  await h.message({ type: 'report', state: { lifecycle: 'nothingDetected' } }, OLD);
  await h.message(POPUP, OLD);
  assert.deepEqual(await h.record(), before);
  assert.deepEqual(h.sent('GET_INPUT_STATE'), [], 'no decision for a page that is gone');
});

test('a top-frame init from a page whose commit is not in yet ignores the last page\'s flags', async () => {
  const PAGE_A = 'https://a.example/';
  const PAGE_B = 'https://b.example/';
  const DOC_A = sender(0, 'DOC-A', PAGE_A, { tab: { ...TAB, url: PAGE_A } });
  const DOC_B = sender(0, 'DOC-B', PAGE_B, { tab: { ...TAB, url: PAGE_B } });
  const h = setup({ frames: [frameOf(DOC_A, -1)] });
  await h.commit('DOC-A', PAGE_A);
  // needsReload: `unknown` never holds back an engine in its own page's top frame (ruling R17).
  await h.CJTabs.updateTab(1, (tab) => Object.assign(tab, { needsReload: true }));
  const [held] = await h.message({ type: 'init', url: PAGE_A }, DOC_A);
  assert.equal(held.msg.config.enabled, false, 'the flag holds back its own page');

  h.chrome._.setFrames(1, [frameOf(DOC_B, -1)]);
  const [reply] = await h.message({ type: 'init', url: PAGE_B }, DOC_B);
  assert.equal(reply.msg.config.enabled, true);
});

test("a top document's init that takes over the record leaves the last page's flags behind", async () => {
  const PAGE_A = 'https://a.example/';
  const PAGE_B = 'https://b.example/';
  const DOC_B = sender(0, 'DOC-B', PAGE_B, { tab: { ...TAB, url: PAGE_B } });
  const h = setup({ frames: [frameOf(sender(0, 'DOC-A', PAGE_A), -1)] });
  await h.commit('DOC-A', PAGE_A);
  await h.CJTabs.updateTab(1, (tab) => Object.assign(tab, { unknown: true, needsReload: true }));
  h.chrome._.setFrames(1, [frameOf(DOC_B, -1)]);
  await h.message({ type: 'init', url: PAGE_B }, DOC_B); // DOC-B's commit is not in yet
  const record = await h.record();
  assert.deepEqual([record.topDocumentId, record.unknown, record.needsReload], ['DOC-B', false, false]);

  h.chrome._.onExecuteScript(() => [{ result: true }]);
  const [evalReply] = await h.message({ type: 'eval', id: 'E1', code: '', snippetId: 'EVAL_0' }, DOC_B);
  assert.equal(evalReply.msg.result, true, 'its next message is not held back');
  await h.message({ ...POPUP, url: PAGE_B }, DOC_B);
  assert.deepEqual(h.sent('optOut'), [OPT_OUT_TO('DOC-B')]);
});

test('a closed tab stays closed: late engine messages do not re-create its record', async () => {
  const h = setup();
  await h.start();
  await h.chrome._.emit('tabs.onRemoved', 1, { windowId: 1, isWindowClosing: false });
  assert.deepEqual(h.chrome._.storage.session.closedTabs, [1]);
  for (const msg of [INIT, { type: 'cmpDetected', cmp: 'truyo', url: TOP_URL }, POPUP, { type: 'report', state: { lifecycle: 'started' } }]) {
    await h.message(msg, A);
  }
  assert.deepEqual(h.chrome._.storage.session.tabs, {});
  assert.deepEqual(h.sent('GET_INPUT_STATE'), []);

  for (let tabId = 2; tabId <= 60; tabId++) await h.chrome._.emit('tabs.onRemoved', tabId, { windowId: 1, isWindowClosing: false });
  assert.deepEqual(h.chrome._.storage.session.closedTabs, Array.from({ length: 50 }, (_, i) => i + 11), 'the last 50');
});

test('a sender without a documentId gets no reply and leaves no record', async () => {
  const h = setup();
  const { documentId, ...noDocument } = A;
  assert.equal(documentId, 'A');
  for (const msg of [INIT, { type: 'eval', id: 'E1', code: '', snippetId: 'EVAL_0' }, POPUP, { type: 'report', state: { lifecycle: 'started' } }]) {
    assert.deepEqual(await h.message(msg, noDocument), [], msg.type);
  }
  assert.equal(h.chrome._.storage.session.tabs, undefined);
});

// content.js's sign-in signals: LOGIN_SUBMIT and AUTH_FORM go to CJHolds (test/holds-wiring.test.js),
// and POPUP_EVIDENCE is not routed yet. Each is taken quietly: no reply, no warning, and the
// tab record is unchanged.
test('LOGIN_SUBMIT, AUTH_FORM and POPUP_EVIDENCE are taken quietly: no reply, no warning, and the tab record is unchanged', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const error = t.mock.method(console, 'error', () => {});
  const h = setup();
  await h.start();
  const before = await h.record();
  const [listener] = h.chrome._.listeners('runtime.onMessage');
  for (const msg of [
    { type: 'LOGIN_SUBMIT', activated: true, authFields: ['SAMLResponse'] },
    { type: 'AUTH_FORM', fields: ['SAMLResponse'], actionSite: 'sp.test' },
    { type: 'POPUP_EVIDENCE', kind: 'auth-field' },
    { type: 'POPUP_EVIDENCE', kind: 'activation' },
  ]) {
    let answered = false;
    assert.equal(listener(msg, A, () => { answered = true; }), false, `${msg.type}: no message channel is held open`);
    await flush();
    assert.equal(answered, false, `${msg.type}: no reply`);
  }
  assert.deepEqual([warn.mock.callCount(), error.mock.callCount()], [0, 0]);
  assert.deepEqual(await h.record(), before);
});

test('an eval whose document is gone answers false and warns nothing', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const h = setup();
  h.chrome._.onExecuteScript(() => { throw new Error('No frame with id 0 in tab 1.'); });
  const replies = await h.message({ type: 'eval', id: 'E9', code: '', snippetId: 'EVAL_0' }, A);
  assert.deepEqual(replies, [{ tabId: 1, msg: { id: 'E9', type: 'evalResp', result: false }, options: { documentId: 'A' } }]);
  assert.equal(warn.mock.callCount(), 0);
});

// Tabs replaced and pages restored.

test('a replaced tab: its record moves to the new tab id, and the old id stays closed', async () => {
  const h = setup();
  await h.start();
  const record = await h.record();
  await h.chrome._.emit('webNavigation.onTabReplaced', { replacedTabId: 1, tabId: 2, timeStamp: 0 });
  assert.deepEqual(await h.record(2), record);
  assert.equal(await h.CJTabs.getTab(1), null);
  await h.message({ type: 'report', state: { lifecycle: 'started' } }, A); // late, for the old id
  assert.equal(await h.CJTabs.getTab(1), null);

  // A new tab whose own documents reported first keeps its own record.
  await h.CJTabs.updateTab(3, (tab) => Object.assign(tab, { topDocumentId: 'OLD-PAGE' }));
  await h.CJTabs.updateTab(4, (tab) => Object.assign(tab, { topDocumentId: 'OWN-PAGE' }));
  await h.chrome._.emit('webNavigation.onTabReplaced', { replacedTabId: 3, tabId: 4, timeStamp: 0 });
  assert.equal((await h.record(4)).topDocumentId, 'OWN-PAGE');
  assert.equal(await h.CJTabs.getTab(3), null);
});

// The restore's page: A and B, plus frames that are not part of it.
const RESTORED_FRAMES = [
  frameOf(A, -1),
  frameOf(B, 0),
  frameOf(sender(4, 'BLANK', 'about:blank'), 0),
  frameOf(sender(9, 'PRE', 'https://prerendered.example/'), -1, 'prerender'),
];

// Where CJPauses.removeEngineStyles ran executeScript so far.
const styleRemovals = (h) => h.chrome._.calls.filter((c) => c.api === 'scripting.executeScript').map((c) => plain(c.args[0].target));

test('a back/forward cache restore rebuilds frameSites and, on a stood-down site, removes engine styles', async () => {
  const h = setup({ sync: { pausedDomains: ['www.shop.example'] }, frames: RESTORED_FRAMES });
  const frameReads = () => h.chrome._.calls.filter((c) => c.api === 'webNavigation.getAllFrames').length;
  await h.commit('A', TOP_URL);
  await h.commit('C', NEXT_URL);
  await h.commit('D', TOP_URL, { transitionQualifiers: ['forward_back'] }); // back, but to a new document
  assert.equal(frameReads(), 0, 'not a restore');
  assert.deepEqual(styleRemovals(h), []);

  await h.commit('A', TOP_URL, { transitionQualifiers: ['forward_back'] }); // A again, from the cache
  assert.deepEqual((await h.record()).frameSites, ['shop.example', 'widget.example']);
  assert.deepEqual(styleRemovals(h), [{ tabId: 1, allFrames: true }]);
});

test('pageshow from the cache in the top frame runs the restore; an active site keeps its styles', async () => {
  const h = setup({ frames: RESTORED_FRAMES });
  await h.start();
  const [listener] = h.chrome._.listeners('runtime.onMessage');
  let answered = false;
  assert.equal(listener({ type: 'PAGE_EVENT', kind: 'pageshow-persisted' }, A, () => { answered = true; }), false);
  await flush();
  assert.equal(answered, false);
  assert.deepEqual((await h.record()).frameSites, ['shop.example', 'widget.example']);
  assert.deepEqual(styleRemovals(h), []);
});

test('a restore whose style removal fails warns nothing', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const h = setup({ sync: { pausedDomains: ['www.shop.example'] }, frames: RESTORED_FRAMES });
  h.chrome._.onExecuteScript(() => { throw new Error('Frame with ID 0 is showing error page'); });
  await h.commit('A', TOP_URL);
  await h.commit('C', NEXT_URL);
  await h.commit('A', TOP_URL, { transitionQualifiers: ['forward_back'] });
  assert.deepEqual((await h.record()).frameSites, ['shop.example', 'widget.example']);
  assert.deepEqual(styleRemovals(h), [{ tabId: 1, allFrames: true }], 'the removal was tried');
  assert.equal(warn.mock.callCount(), 0);
});

test("a new page starts with no frame sites: a commit or a top init drops the last page's", async () => {
  const h = setup({ frames: RESTORED_FRAMES });
  const restore = async () => {
    await h.commit('C', NEXT_URL);
    await h.commit('A', TOP_URL, { transitionQualifiers: ['forward_back'] });
    assert.deepEqual((await h.record()).frameSites, ['shop.example', 'widget.example'], 'A is back from the cache');
  };
  await h.commit('A', TOP_URL);
  await restore();
  await h.commit('D', NEXT_URL);
  assert.deepEqual((await h.record()).frameSites, [], 'after a commit');

  await restore();
  await h.message({ type: 'init', url: NEXT_URL }, sender(0, 'E', NEXT_URL, { tab: { ...TAB, url: NEXT_URL } }));
  const record = await h.record();
  assert.equal(record.topDocumentId, 'E', 'E took over the record');
  assert.deepEqual(record.frameSites, [], 'after a top init from a new document');
});
