// content.js's contract with the worker. The engine bundle's message listener sits in the
// same isolated world and returns a Promise for every message, so content.js's answers to
// GET_INPUT_STATE and GET_PAGE_STATE win only because they are given synchronously.
// utils/page-check.js, utils/login-signals.js, utils/live-detect.js, then content.js,
// loaded twice into one context, as a re-injection into the same frame would load them.
// The sign-in signals run against the fake DOM of test/helpers/fake-dom.js; timers are a
// fake clock's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';
import { createDom, Element } from './helpers/fake-dom.js';

const FILES = ['utils/page-check.js', 'utils/login-signals.js', 'utils/live-detect.js', 'content.js'].map((file) => path.join(ROOT, file));

// A parsed page with no 1.1.2 traces, no form, and no body (an SVG or XML document has
// none): content.js reports at once. Nobody has activated it, its clock (performance.now)
// stands at 0, and its timers are a fake clock's that nobody advances. Its Element is the
// fake DOM's. globals: more of the page's globals; a CookieJarPageCheck,
// CookieJarLoginSignals or CookieJarLive among them stays, as where the file has loaded
// already.
function loadTwice(globals = {}) {
  const timers = createClock();
  const chrome = createChrome({ clock: timers });
  const noop = () => {};
  const ctx = vm.createContext({
    chrome,
    document: { readyState: 'complete', forms: [], querySelectorAll: () => [], addEventListener: noop },
    window: { addEventListener: noop },
    navigator: { userActivation: { isActive: false } },
    performance: { now: () => 0 },
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    URL,
    Element,
    ...globals,
  });
  for (const load of ['the first load', 'the second load']) {
    for (const file of FILES) {
      const code = fs.readFileSync(file, 'utf8');
      assert.doesNotThrow(() => vm.runInContext(code, ctx, { filename: file }), `${path.basename(file)}, ${load}`);
    }
  }
  return chrome;
}

// The answers the listener gave during the call, and what it returned.
function ask(chrome, message) {
  const [listener] = chrome._.listeners('runtime.onMessage');
  const answers = [];
  const returned = listener(message, {}, (answer) => answers.push(structuredClone(answer)));
  return { answers, returned };
}

test('content.js loaded twice reports once and listens once', () => {
  const chrome = loadTwice();
  const sent = chrome._.calls.filter((c) => c.api === 'runtime.sendMessage').map((c) => structuredClone(c.args[0]));
  assert.deepEqual(sent, [{ type: 'CONTENT_READY', legacyTraces: false }]);
  assert.equal(chrome._.listeners('runtime.onMessage').length, 1);
});

test('GET_INPUT_STATE is answered before the listener returns', () => {
  const [listener] = loadTwice()._.listeners('runtime.onMessage');
  const answers = [];
  const returned = listener({ type: 'GET_INPUT_STATE' }, {}, (answer) => answers.push(structuredClone(answer)));
  assert.deepEqual(answers, [{ inputSeen: false, focusInChildFrame: false }], 'sendResponse was called during the call');
  assert.equal(returned, undefined, 'no message channel is held open');
});

test("GET_PAGE_STATE 'snapshot' is answered before the listener returns", () => {
  const { answers, returned } = ask(loadTwice(), { type: 'GET_PAGE_STATE', op: 'snapshot' });
  assert.deepEqual(answers, [{ ok: true }], 'sendResponse was called during the call');
  assert.equal(returned, undefined, 'no message channel is held open');
});

test("GET_PAGE_STATE 'sample' is answered before the listener returns: no body, neither covered nor locked, and no point on html or body", () => {
  const chrome = loadTwice();
  ask(chrome, { type: 'GET_PAGE_STATE', op: 'snapshot' });
  const { answers, returned } = ask(chrome, { type: 'GET_PAGE_STATE', op: 'sample' });
  assert.deepEqual(answers, [{ readyState: 'complete', cover: { covered: false, layerKey: null }, locked: false, blank: { rootHits: 0 } }]);
  assert.equal(returned, undefined, 'no message channel is held open');
});

// CookieJarPageCheck as utils/page-check.js makes it, loaded on its own.
function pageCheck() {
  const ctx = vm.createContext({});
  vm.runInContext(fs.readFileSync(FILES[0], 'utf8'), ctx, { filename: FILES[0] });
  return ctx.CookieJarPageCheck;
}

test("GET_PAGE_STATE: a snapshot that fails keeps no layer, so no sample finds the page covered", () => {
  // One textless layer over the whole page; the snapshot's reader fails at its third point.
  const layer = {};
  let reads = 0;
  let failAt = 2;
  const chrome = loadTwice({
    CookieJarPageCheck: {
      ...pageCheck(),
      layersAt: () => {
        if (reads++ === failAt) throw new Error('the reader failed');
        return [layer];
      },
      layerAt: () => layer,
      describe: () => ({}),
      isCoverCandidate: () => true,
      isLockedNow: () => false,
      hasVisibleModal: () => false,
    },
  });
  const snapshot = { type: 'GET_PAGE_STATE', op: 'snapshot' };
  const sample = { type: 'GET_PAGE_STATE', op: 'sample' };
  assert.deepEqual(ask(chrome, snapshot).answers, [{ ok: false }]);
  assert.deepEqual(ask(chrome, sample).answers, [{ readyState: 'complete', cover: { covered: false, layerKey: null }, locked: false, blank: { rootHits: 0 } }]);

  // The control: a snapshot that does not fail keeps the layer, and the sample finds it.
  failAt = -1;
  assert.deepEqual(ask(chrome, snapshot).answers, [{ ok: true }]);
  assert.deepEqual(ask(chrome, sample).answers, [{ readyState: 'complete', cover: { covered: true, layerKey: 1 }, locked: false, blank: { rootHits: 0 } }]);
});

// A page of 800 x 600 with no shadow roots, as the checks read it: html, body, and more
// elements made with node(), each with the whole viewport as its box, rendered, and with
// no children (a text node of their own text only). shown(): the elements at every
// point, topmost first, as elementsFromPoint gives them; elementFromPoint gives the first.
function pageOf(shown) {
  const noop = () => {};
  const window = { innerWidth: 800, innerHeight: 600, addEventListener: noop, getComputedStyle: (node) => node.computed };
  const document = { readyState: 'complete', querySelectorAll: () => [], addEventListener: noop, defaultView: window };
  window.document = document;
  const node = (localName, parentElement, position = 'static', textContent = '') => ({
    localName, parentElement, textContent, shadowRoot: null, children: [],
    childNodes: textContent ? [{ nodeType: 3, data: textContent }] : [],
    checkVisibility: () => true,
    computed: { position, overflowY: 'visible', backgroundImage: 'none' },
    getRootNode: () => document,
    getAttribute: () => null,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600 }),
    matches: () => false,
    querySelector: () => null,
    querySelectorAll: () => [],
  });
  const html = node('html', null);
  const body = node('body', html);
  Object.assign(document, {
    documentElement: html, body, activeElement: body,
    elementsFromPoint: () => shown(),
    elementFromPoint: () => shown()[0],
  });
  return { window, document, html, body, node };
}

test('GET_PAGE_STATE: the snapshot keeps every layer under the sample points, so a backdrop beneath the banner counts', () => {
  // A consent wall over the whole page, with its text, and beneath it a textless
  // backdrop of its own (or no backdrop until after the snapshot). The hide rule then
  // takes the wall away and leaves the backdrop.
  const sampleAfter = (backdropAtSnapshot) => {
    let wallShown = true;
    const page = pageOf(() => (wallShown
      ? [wall, ...(backdropAtSnapshot ? [backdrop] : []), page.body, page.html]
      : [backdrop, page.body, page.html]));
    const wall = page.node('div', page.body, 'fixed', 'This site uses cookies. OK');
    const backdrop = page.node('div', page.body, 'fixed');
    const chrome = loadTwice({ window: page.window, document: page.document });
    assert.deepEqual(ask(chrome, { type: 'GET_PAGE_STATE', op: 'snapshot' }).answers, [{ ok: true }]);
    wallShown = false;
    return ask(chrome, { type: 'GET_PAGE_STATE', op: 'sample' }).answers;
  };
  // The wall is layer 1 and the backdrop layer 2, in the order the snapshot met them.
  assert.deepEqual(sampleAfter(true), [{ readyState: 'complete', cover: { covered: true, layerKey: 2 }, locked: false, blank: { rootHits: 0 } }]);
  // The control: a backdrop that was not under the sample points at the snapshot never counts.
  assert.deepEqual(sampleAfter(false), [{ readyState: 'complete', cover: { covered: false, layerKey: null }, locked: false, blank: { rootHits: 0 } }]);
});

test('GET_PAGE_STATE: snapshot keeps beforeChars; sample reads innerText only when asked and 4 of 5 points hit html or body', () => {
  // A page of text under a banner. Its body's innerText counts each read.
  let shown = [];
  const page = pageOf(() => shown);
  const main = page.node('main', page.body, 'static', 'Tools, parts and paint.');
  shown = [main, page.body, page.html];
  let text = 'x'.repeat(1200);
  let reads = 0;
  Object.defineProperty(page.body, 'innerText', { get: () => { reads += 1; return text; } });
  const chrome = loadTwice({ window: page.window, document: page.document });
  const snapshot = () => ask(chrome, { type: 'GET_PAGE_STATE', op: 'snapshot' }).answers;
  // The blank part of a sample's answer, asked with measureText or not, while the page is readyState.
  const blankOf = (measureText, readyState = 'complete') => {
    page.document.readyState = readyState;
    const message = { type: 'GET_PAGE_STATE', op: 'sample', ...(measureText ? { measureText: true } : {}) };
    const [answer] = ask(chrome, message).answers;
    page.document.readyState = 'complete';
    return answer.blank;
  };
  assert.deepEqual(snapshot(), [{ ok: true }]);
  assert.equal(reads, 1, 'the snapshot reads the text once');

  // No point hits html or body: the text is not read, asked or not.
  assert.deepEqual(blankOf(true), { rootHits: 0 });
  assert.equal(reads, 1);

  // The hide took the page's content away: every point hits body.
  shown = [page.body, page.html];
  text = 'x'.repeat(40);
  assert.deepEqual(blankOf(false), { rootHits: 5 }, 'sample B: not asked');
  assert.deepEqual(blankOf(true, 'interactive'), { rootHits: 5 }, 'not before the page is complete');
  assert.equal(reads, 1);
  assert.deepEqual(blankOf(true), { rootHits: 5, beforeChars: 1200, afterChars: 40 }, 'sample A');
  assert.equal(reads, 2, 'read once for sample A');

  // 4 of the 5 points: read. 3 of them: not.
  const centre = (x, y) => x === 400 && y === 300;
  page.document.elementFromPoint = (x, y) => (centre(x, y) ? main : page.body);
  assert.deepEqual(blankOf(true), { rootHits: 4, beforeChars: 1200, afterChars: 40 });
  assert.equal(reads, 3);
  page.document.elementFromPoint = (x, y) => (centre(x, y) || y === 150 ? main : page.body);
  assert.deepEqual(blankOf(true), { rootHits: 2 });
  page.document.elementFromPoint = (x, y) => (centre(x, y) || x === 600 && y === 150 ? main : page.body);
  assert.deepEqual(blankOf(true), { rootHits: 3 });
  assert.equal(reads, 3);

  // Each snapshot reads the text again, once; past 100,000 characters it counts 100,000.
  text = 'x'.repeat(150000);
  assert.deepEqual(snapshot(), [{ ok: true }]);
  assert.equal(reads, 4);
  page.document.elementFromPoint = () => page.body;
  text = '';
  assert.deepEqual(blankOf(true), { rootHits: 5, beforeChars: 100000, afterChars: 0 });
  assert.equal(reads, 5);
});

test('GET_PAGE_STATE: a snapshot that cannot read the text keeps none, and no sample reads it', () => {
  // A page with no innerText to read (as an SVG document's has none).
  const page = pageOf(() => [page.body, page.html]);
  let reads = 0;
  Object.defineProperty(page.body, 'innerText', { get: () => { reads += 1; return undefined; } });
  const chrome = loadTwice({ window: page.window, document: page.document });
  assert.deepEqual(ask(chrome, { type: 'GET_PAGE_STATE', op: 'snapshot' }).answers, [{ ok: true }]);
  const [answer] = ask(chrome, { type: 'GET_PAGE_STATE', op: 'sample', measureText: true }).answers;
  assert.deepEqual(answer.blank, { rootHits: 5 });
  assert.equal(reads, 1, 'the snapshot tried once; the sample did not');
});

test('content.js answers no other message', () => {
  const [listener] = loadTwice()._.listeners('runtime.onMessage');
  for (const message of [
    { type: 'optOut' }, { type: 'initResp' }, { type: 'PAGE_EVENT', kind: 'pageshow-persisted' }, {}, null,
    { type: 'GET_PAGE_STATE' }, { type: 'GET_PAGE_STATE', op: 'reset' },
  ]) {
    let answered = false;
    assert.equal(listener(message, {}, () => { answered = true; }), undefined, JSON.stringify(message));
    assert.equal(answered, false, JSON.stringify(message));
  }
});

test('content.js answers no new message type: LOGIN_SUBMIT, AUTH_FORM and POPUP_EVIDENCE are only sent', () => {
  const [listener] = loadTwice()._.listeners('runtime.onMessage');
  for (const message of [
    { type: 'LOGIN_SUBMIT', activated: true, authFields: [] },
    { type: 'AUTH_FORM', fields: ['SAMLResponse'], actionSite: 'sp.test' },
    { type: 'POPUP_EVIDENCE', kind: 'activation' },
  ]) {
    let answered = false;
    assert.equal(listener(message, {}, () => { answered = true; }), undefined, message.type);
    assert.equal(answered, false, message.type);
  }
});

test('LIVE_STATE is only sent; content.js answers no new message', () => {
  const [listener] = loadTwice()._.listeners('runtime.onMessage');
  for (const message of [
    { type: 'LIVE_STATE', active: true, kinds: ['media'], display: false },
    { type: 'LIVE_STATE', active: false, kinds: [], display: false },
    { type: 'LIVE_STATE' },
  ]) {
    let answered = false;
    assert.equal(listener(message, {}, () => { answered = true; }), undefined, JSON.stringify(message));
    assert.equal(answered, false, JSON.stringify(message));
  }
});

// ── The sign-in signals, in pages of the fake DOM ────────────────────────────

// The page scripts loaded twice into a page of the fake DOM whose root element is html.
// options: the page's (dom.page: readyState, url, top, opener); signals and live: a
// CookieJarLoginSignals and a CookieJarLive that stay in place of the files'.
// activation.isActive is the person's activation; clock.now the page's clock
// (performance.now), in ms; timers the fake clock its timers run on (timers.advance).
function loginPage(dom, html, { signals = null, live = null, ...options } = {}) {
  const view = dom.page(html, options);
  const activation = { isActive: false };
  const clock = { now: 0 };
  const timers = createClock();
  const chrome = loadTwice({
    window: view.window,
    document: view.document,
    navigator: { userActivation: activation },
    performance: { now: () => clock.now },
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    ...(signals ? { CookieJarLoginSignals: signals } : {}),
    ...(live ? { CookieJarLive: live } : {}),
  });
  // The messages content.js has sent so far, with this type (any, without one).
  const sent = (type) => chrome._.calls.filter((c) => c.api === 'runtime.sendMessage')
    .map((c) => structuredClone(c.args[0])).filter((message) => !type || message.type === type);
  return { view, activation, clock, timers, chrome, sent };
}

// CookieJarLive as utils/live-detect.js makes it, loaded on its own: its scanCount() is how
// many scans content.js has run with it.
function liveDetect() {
  const file = FILES[2];
  const ctx = vm.createContext({});
  vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
  return ctx.CookieJarLive;
}

// CookieJarLoginSignals as utils/login-signals.js makes it, with its DOM readers counted:
// calls[name] is how often content.js has called each.
function countedSignals() {
  const file = FILES[1];
  const ctx = vm.createContext({ URL, Element });
  vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
  const real = ctx.CookieJarLoginSignals;
  const calls = { containerOf: 0, namesIn: 0, hasCredential: 0, pressesButton: 0, actionUrlOf: 0 };
  const signals = { ...real };
  for (const name of Object.keys(calls)) {
    signals[name] = (...args) => {
      calls[name]++;
      return real[name](...args);
    };
  }
  const reset = () => { for (const name of Object.keys(calls)) calls[name] = 0; };
  return { signals, calls, reset };
}

const NO_CALLS = { containerOf: 0, namesIn: 0, hasCredential: 0, pressesButton: 0, actionUrlOf: 0 };
const READY = { type: 'CONTENT_READY', legacyTraces: false };

test('GET_INPUT_STATE answers focusInChildFrame', () => {
  const dom = createDom();
  const iframe = dom.el('iframe');
  const frame = dom.el('frame');
  const inShadow = dom.el('iframe');
  const host = dom.el('chat-widget', { shadow: [dom.el('div', { children: [inShadow] })] });
  const field = dom.el('input', { attrs: { name: 'q' } });
  const body = dom.el('body', { children: [iframe, frame, host, field] });
  const { chrome, view } = loginPage(dom, dom.el('html', { children: [body] }));
  const focusOn = (el) => {
    view.document.activeElement = el;
    return ask(chrome, { type: 'GET_INPUT_STATE' }).answers;
  };
  const inFrame = [{ inputSeen: false, focusInChildFrame: true }];
  const notInFrame = [{ inputSeen: false, focusInChildFrame: false }];
  assert.deepEqual(focusOn(iframe), inFrame);
  assert.deepEqual(focusOn(frame), inFrame);
  host.shadowRoot.activeElement = inShadow;
  assert.deepEqual(focusOn(host), inFrame, 'an iframe in an open shadow root');
  host.shadowRoot.activeElement = null;
  assert.deepEqual(focusOn(host), notInFrame, 'the host itself holds focus');
  for (const el of [field, body, null]) assert.deepEqual(focusOn(el), notInFrame, String(el && el.tag));
});

test('the forms scan runs at start when the document has already parsed, as after a re-injection', () => {
  const dom = createDom();
  // An identity provider's page that posts a SAML response to the service, and a search form.
  const samlPage = () => dom.el('html', { children: [dom.el('body', { children: [
    dom.el('form', { attrs: { method: 'post', action: 'https://sp.test/acs?x=secret-value' }, children: [
      dom.el('input', { attrs: { type: 'hidden', name: 'SAMLResponse' }, value: 'secret-value' }),
      dom.el('input', { attrs: { type: 'hidden', name: 'RelayState' }, value: 'secret-value' }),
    ] }),
    dom.el('form', { attrs: { action: '/search' }, children: [dom.el('input', { attrs: { name: 'q' } })] }),
  ] })] });
  const AUTH_FORM = { type: 'AUTH_FORM', fields: ['SAMLResponse'], actionSite: 'sp.test' };

  for (const readyState of ['interactive', 'complete']) {
    const { sent } = loginPage(dom, samlPage(), { readyState, url: 'https://idp.test/sso' });
    assert.deepEqual(sent(), [READY, AUTH_FORM], `${readyState}: at start, once, after CONTENT_READY`);
  }

  // Still parsing: the scan waits for DOMContentLoaded.
  const parsing = loginPage(dom, samlPage(), { readyState: 'loading' });
  assert.deepEqual(parsing.sent(), []);
  parsing.view.fireDocument('DOMContentLoaded');
  assert.deepEqual(parsing.sent(), [READY, AUTH_FORM]);
  assert.deepEqual(dom.valueReads, [], 'no value was read');
});

test('the forms scan shares one allowance across all the forms: 5,000 forms cost at most 2,000 element visits, and the scan stops there', () => {
  const dom = createDom();
  const samlForm = () => dom.el('form', { attrs: { action: 'https://sp.test/acs' }, children: [
    dom.el('input', { attrs: { type: 'hidden', name: 'SAMLResponse' } }),
  ] });
  const searchForm = () => dom.el('form', { children: [dom.el('input', { attrs: { name: 'q' } })] });
  const forms = [samlForm(), ...Array.from({ length: 4998 }, searchForm), samlForm()];
  const { sent } = loginPage(dom, dom.el('html', { children: [dom.el('body', { children: forms })] }));
  assert.ok(dom.visited.size > 0 && dom.visited.size <= 2000, `${dom.visited.size} elements visited`);
  // The last form is past the allowance: its submit or formdata reports it.
  assert.deepEqual(sent('AUTH_FORM'), [{ type: 'AUTH_FORM', fields: ['SAMLResponse'], actionSite: 'sp.test' }]);
});

test('the forms scan passes over a form that throws, and goes on to the next', () => {
  const dom = createDom();
  const formOf = (action, ...names) => dom.el('form', { attrs: { action }, children: names.map((name) => dom.el('input', { attrs: { type: 'hidden', name } })) });
  // A form the readers do not expect: here, namesIn throws on it.
  const odd = formOf('https://a.test/acs', 'SAMLResponse');
  // A field named getAttribute stands in for the form's method, as a form's named fields do:
  // its action is read all the same.
  const clobbered = formOf('https://b.test/acs', 'wresult', 'getAttribute');
  clobbered.getAttribute = clobbered.children[1];
  const { signals } = countedSignals();
  const { namesIn } = signals;
  signals.namesIn = (root, budget) => {
    if (root === odd) throw new TypeError('a form it does not expect');
    return namesIn(root, budget);
  };
  const { sent } = loginPage(dom, dom.el('html', { children: [dom.el('body', { children: [odd, clobbered] })] }), { signals });
  assert.deepEqual(sent('AUTH_FORM'), [{ type: 'AUTH_FORM', fields: ['wresult'], actionSite: 'b.test' }]);
});

test('AUTH_FORM goes once per form: a form that has auth fields only when it is sent is reported then, by submit or by formdata', () => {
  const dom = createDom();
  // Forms whose auth fields a script names just before it posts them: the scan finds none.
  const fields = (...names) => names.map((name) => dom.el('input', { attrs: { type: 'hidden', name } }));
  const posted = dom.el('form', { attrs: { action: 'https://sp.test/acs' }, children: fields('RelayState') });
  const later = fields('q', 'pending', 'pending');
  const submitted = dom.el('form', { attrs: { action: 'https://app.test/callback' }, children: later });
  const html = dom.el('html', { children: [dom.el('body', { children: [posted, submitted] })] });
  const { view, sent } = loginPage(dom, html);
  assert.deepEqual(sent('AUTH_FORM'), [], 'the scan found no auth field');

  // form.submit() fires no submit event, only formdata: its entry list is asked by name.
  const entries = (...names) => ({ has: (name) => names.includes(name) });
  view.fire('formdata', posted, { formData: entries('SAMLResponse', 'RelayState') });
  view.fire('formdata', posted, { formData: entries('SAMLResponse', 'RelayState') });
  view.fire('formdata', posted, { formData: entries('SAMLResponse'), isTrusted: false });
  assert.deepEqual(sent('AUTH_FORM'), [{ type: 'AUTH_FORM', fields: ['SAMLResponse'], actionSite: 'sp.test' }], 'once');

  // A submit event reads the form's fields.
  [later[1].name, later[2].name] = ['code', 'state'];
  view.fire('submit', submitted);
  view.fire('formdata', submitted, { formData: entries('code', 'state') });
  assert.deepEqual(sent('AUTH_FORM'), [
    { type: 'AUTH_FORM', fields: ['SAMLResponse'], actionSite: 'sp.test' },
    { type: 'AUTH_FORM', fields: ['code', 'state'], actionSite: 'app.test' },
  ]);
});

test('formdata from a form with no auth field costs only its six has() calls: the action URL is not read', () => {
  const dom = createDom();
  const search = dom.el('form', { attrs: { action: '/search' }, children: [dom.el('input', { attrs: { name: 'q' } })] });
  const { signals, calls, reset } = countedSignals();
  const { view, sent } = loginPage(dom, dom.el('html', { children: [dom.el('body', { children: [search] })] }), { signals });
  reset();
  dom.reset();
  // A page that builds new FormData(form) at each keystroke.
  let asked = 0;
  const formData = { has: () => { asked++; return false; } };
  for (let i = 0; i < 100; i++) view.fire('formdata', search, { formData });
  assert.equal(asked, 600);
  assert.deepEqual(calls, NO_CALLS, 'no reader, and no action URL');
  assert.equal(dom.visited.size, 0, 'no element was read');
  assert.deepEqual(sent('AUTH_FORM'), []);
});

test('PC23: AUTH_FORM and LOGIN_SUBMIT go from the top frame only; a sub-frame sends neither, and its forms scan reads nothing', () => {
  for (const top of [true, false]) {
    const where = top ? 'the top frame' : 'a sub-frame';
    const dom = createDom();
    // An auto-posted SAML response, a form a script posts with form.submit(), and a sign-in form.
    const saml = dom.el('form', { attrs: { action: 'https://sp.test/acs' }, children: [dom.el('input', { attrs: { type: 'hidden', name: 'SAMLResponse' } })] });
    const posted = dom.el('form', { attrs: { action: 'https://rp.test/cb' }, children: [dom.el('input', { attrs: { type: 'hidden', name: 'RelayState' } })] });
    const signIn = dom.el('button', { attrs: { type: 'submit' } });
    const login = dom.el('form', { children: [
      dom.el('input', { attrs: { name: 'user' } }), dom.el('input', { attrs: { type: 'password', name: 'pw' }, value: 'secret-value' }), signIn,
    ] });
    const { signals, calls } = countedSignals();
    const { view, activation, sent } = loginPage(dom, dom.el('html', { children: [dom.el('body', { children: [saml, posted, login] })] }), { signals, top });
    assert.equal(calls.namesIn > 0, top, `${where}: the forms scan at start`);

    view.fire('formdata', posted, { formData: { has: (name) => name === 'wresult' } });
    activation.isActive = true;
    view.fire('click', signIn);
    activation.isActive = false;
    view.fire('submit', saml);
    assert.deepEqual(sent('AUTH_FORM'), top ? [
      { type: 'AUTH_FORM', fields: ['SAMLResponse'], actionSite: 'sp.test' },
      { type: 'AUTH_FORM', fields: ['wresult'], actionSite: 'rp.test' },
    ] : [], where);
    assert.deepEqual(sent('LOGIN_SUBMIT'), top ? [
      { type: 'LOGIN_SUBMIT', activated: true, authFields: [] },
      { type: 'LOGIN_SUBMIT', activated: false, authFields: ['SAMLResponse'] },
    ] : [], where);
  }
});

test('AUTH_FORM goes for at most 8 forms of a document: a page that makes form after form and calls new FormData on each sends no more; LOGIN_SUBMIT keeps its own clocks', () => {
  const dom = createDom();
  const samlForm = (i) => dom.el('form', { attrs: { action: `https://sp${i}.test/acs` }, children: [dom.el('input', { attrs: { type: 'hidden', name: 'SAMLResponse' } })] });
  const body = dom.el('body', { children: Array.from({ length: 5 }, (_, i) => samlForm(i)) });
  const { view, sent } = loginPage(dom, dom.el('html', { children: [body] }));
  assert.equal(sent('AUTH_FORM').length, 5, 'the forms scan found five');

  // A page that appends a form and calls new FormData(form), again and again, with no activation.
  const appended = (i) => Object.assign(samlForm(i), { parentNode: body });
  for (let i = 5; i < 25; i++) view.fire('formdata', appended(i), { formData: { has: (name) => name === 'SAMLResponse' } });
  assert.deepEqual(sent('AUTH_FORM').map((message) => message.actionSite), Array.from({ length: 8 }, (_, i) => `sp${i}.test`));

  // A submit sends no ninth AUTH_FORM; its LOGIN_SUBMIT goes, on its own clock.
  view.fire('submit', appended(25));
  assert.equal(sent('AUTH_FORM').length, 8);
  assert.deepEqual(sent('LOGIN_SUBMIT'), [{ type: 'LOGIN_SUBMIT', activated: false, authFields: ['SAMLResponse'] }]);
});

test('POPUP_EVIDENCE goes from any top frame, with or without window.opener, once per document per kind', () => {
  const dom = createDom();
  // A popup's verification page: a one-time-code field in a form.
  const popupPage = () => {
    const code = dom.el('input', { attrs: { name: 'otp', autocomplete: 'one-time-code' } });
    const html = dom.el('html', { children: [dom.el('body', { children: [dom.el('form', { children: [code, dom.el('button')] })] })] });
    return { html, code };
  };
  const AUTH_FIELD = { type: 'POPUP_EVIDENCE', kind: 'auth-field' };
  const ACTIVATION = { type: 'POPUP_EVIDENCE', kind: 'activation' };

  for (const [opener, first] of [[null, 'pointerdown'], [{}, 'pointerdown'], [null, 'keydown'], [{}, 'keydown']]) {
    const { html, code } = popupPage();
    const { view, sent } = loginPage(dom, html, { opener });
    const label = `opener ${JSON.stringify(opener)}, ${first} first`;
    assert.deepEqual(sent('POPUP_EVIDENCE'), [AUTH_FIELD], `${label}: the forms scan found the one-time-code field`);
    view.fire(first, code, { key: 'a', isTrusted: false });
    assert.deepEqual(sent('POPUP_EVIDENCE'), [AUTH_FIELD], `${label}: a scripted event is no activation`);
    view.fire(first, code, { key: 'a' });
    view.fire('pointerdown', code);
    view.fire('keydown', code, { key: 'b' });
    view.fire('click', code);
    assert.deepEqual(sent('POPUP_EVIDENCE'), [AUTH_FIELD, ACTIVATION], `${label}: once per kind`);
  }

  // A sub-frame sends none.
  const { html, code } = popupPage();
  const sub = loginPage(dom, html, { top: false });
  sub.view.fire('pointerdown', code);
  sub.view.fire('keydown', code, { key: 'Enter' });
  assert.deepEqual(sub.sent('POPUP_EVIDENCE'), []);

  // A page whose credential field appears later: the activation that finds it is the evidence.
  const password = dom.el('input', { attrs: { type: 'password', name: 'pw' } });
  const signIn = dom.el('div', { attrs: { role: 'button' } });
  const box = dom.el('div', { children: [password, signIn] });
  const late = loginPage(dom, dom.el('html', { children: [dom.el('body', { children: [box] })] }));
  late.view.fire('click', signIn);
  assert.deepEqual(late.sent('POPUP_EVIDENCE'), [], 'the password field is still empty: no credential');
  late.view.fire('click', signIn, { isTrusted: false });
  late.view.fire('click', signIn, { isTrusted: false });
  Object.defineProperty(password, 'value', { get: () => 'secret-value' });
  late.view.fire('click', signIn);
  late.view.fire('click', signIn);
  assert.deepEqual(late.sent('POPUP_EVIDENCE'), [AUTH_FIELD]);
});

test('keystrokes cost nothing: no key but Enter and Space reads the page, and Enter or Space typed in a text field or code editor calls no reader and starts no scan', async () => {
  for (const top of [false, true]) {
    const where = top ? 'a top frame' : 'a sub-frame';
    const dom = createDom();
    const password = dom.el('input', { attrs: { type: 'password', name: 'pw' }, value: 'secret-value' });
    const textarea = dom.el('textarea', { attrs: { name: 'note' } });
    const editorLine = dom.el('div');
    const editor = dom.el('div', { attrs: { contenteditable: 'true' }, children: [editorLine] }); // as CodeMirror
    const editContext = dom.el('div'); // as Monaco: a div that takes its text through an EditContext
    editContext.editContext = {};
    const multiline = dom.el('div', { attrs: { role: 'textbox', 'aria-multiline': 'true' } });
    const form = dom.el('form', { children: [dom.el('input', { attrs: { name: 'user' } }), password, textarea, editor, editContext, multiline, dom.el('button')] });
    const editors = [textarea, editor, editorLine, editContext, multiline];
    const { signals, calls, reset } = countedSignals();
    const live = liveDetect();
    const { view, activation, timers, sent } = loginPage(dom, dom.el('html', { children: [dom.el('body', { children: [form] })] }), { signals, live, top });
    activation.isActive = true;
    reset();
    dom.reset();
    const scans = live.scanCount();

    for (const target of [password, ...editors]) {
      for (const key of ['a', 'Shift', 'Tab', 'Backspace', 'Process']) {
        const event = view.fire('keydown', target, { key });
        assert.equal(event.pathReads, 0, `${where}, ${key}: not even the event's path is read`);
      }
    }
    assert.equal(dom.visited.size, 0, `${where}: no element was read`);
    assert.deepEqual(calls, NO_CALLS, where);

    // Enter or Space typed in a text area, a contenteditable element, an EditContext editor
    // and a multi-line text box, and Space in the password field.
    for (const target of editors) {
      for (const key of ['Enter', ' ']) view.fire('keydown', target, { key });
    }
    view.fire('keydown', password, { key: ' ' });
    // Enter or Space that confirms an IME composition, or held down.
    for (const key of ['Enter', ' ']) {
      for (const props of [{ isComposing: true }, { repeat: true }]) {
        const event = view.fire('keydown', password, { key, ...props });
        assert.equal(event.pathReads, 0, `${where}, ${JSON.stringify(key)} ${JSON.stringify(props)}`);
      }
    }
    await timers.advance(20000);
    assert.equal(live.scanCount(), scans, `${where}: no scan, then or in the 20 s after`);
    assert.deepEqual(calls, NO_CALLS, `${where}: no reader was called`);
    assert.deepEqual(dom.valueReads, [], `${where}: no value was read`);
    assert.deepEqual(sent('LOGIN_SUBMIT'), [], where);
    const activations = top ? [{ type: 'POPUP_EVIDENCE', kind: 'activation' }] : [];
    assert.deepEqual(sent('POPUP_EVIDENCE').filter((m) => m.kind === 'activation'), activations, `${where}: the first keydown`);

    // Enter in the password field submits its form; only a top frame says so (PC23).
    view.fire('keydown', password, { key: 'Enter' });
    assert.deepEqual(sent('LOGIN_SUBMIT'), top ? [{ type: 'LOGIN_SUBMIT', activated: true, authFields: [] }] : [], where);
  }
});

test("B6: a person's click or Enter in a sign-in form inside an open shadow root sends LOGIN_SUBMIT, at most once a second, names only", () => {
  const dom = createDom();
  const user = dom.el('input', { attrs: { name: 'username' }, value: 'secret-value' });
  const password = dom.el('input', { attrs: { type: 'password', name: 'password' }, value: 'secret-value' });
  const icon = dom.el('svg');
  const button = dom.el('button', { attrs: { type: 'submit' }, children: [dom.el('span', { children: [icon] })] });
  const login = dom.el('login-form', { shadow: [dom.el('form', { children: [user, password, button] })] });
  const { view, activation, clock, sent } = loginPage(dom, dom.el('html', { children: [dom.el('body', { children: [login] })] }));
  const LOGIN = { type: 'LOGIN_SUBMIT', activated: true, authFields: [] };

  view.fire('click', icon, { isTrusted: false });
  assert.deepEqual(sent('LOGIN_SUBMIT'), [], 'a scripted click counts for nothing');
  activation.isActive = true;
  view.fire('click', icon);
  assert.deepEqual(sent('LOGIN_SUBMIT'), [LOGIN], 'the click on the button, through its icon');
  clock.now = 999;
  view.fire('keydown', password, { key: 'Enter' });
  assert.deepEqual(sent('LOGIN_SUBMIT'), [LOGIN], 'within 1 s: nothing more');
  clock.now = 1000;
  view.fire('keydown', password, { key: 'Enter' });
  assert.deepEqual(sent('LOGIN_SUBMIT'), [LOGIN, LOGIN], 'Enter in the password field, 1 s later');

  // Names and booleans only: no value went out, and only the password field's was read.
  assert.doesNotMatch(JSON.stringify(sent()), /secret-value/);
  assert.deepEqual([...new Set(dom.valueReads)], [password]);
});

test("the person's latest press goes: a show-password button at 0 s, then the real submit at 4 s, both send", () => {
  const dom = createDom();
  const password = dom.el('input', { attrs: { type: 'password', name: 'password' }, value: 'secret-value' });
  const show = dom.el('button', { attrs: { type: 'button', 'aria-label': 'Show password' } });
  const signIn = dom.el('button', { attrs: { type: 'submit' } });
  const form = dom.el('form', { children: [dom.el('input', { attrs: { name: 'username' } }), password, show, signIn] });
  const { view, activation, clock, sent } = loginPage(dom, dom.el('html', { children: [dom.el('body', { children: [form] })] }));
  const LOGIN = { type: 'LOGIN_SUBMIT', activated: true, authFields: [] };
  activation.isActive = true;

  view.fire('click', show);
  assert.deepEqual(sent('LOGIN_SUBMIT'), [LOGIN], 'at 0 s: a button in the form with the filled password');
  // The click on Sign in, and the submit it fires (as Chrome does), are one press: one message.
  clock.now = 4000;
  view.fire('click', signIn);
  clock.now = 4002;
  view.fire('submit', form);
  assert.deepEqual(sent('LOGIN_SUBMIT'), [LOGIN, LOGIN], 'at 4 s: the real submit');
});

test('a sign-in that fails, and the attempt 7 s later, both send', () => {
  const dom = createDom();
  // A single-page app's sign-in box: no form, and a failed attempt shows an error in place.
  const password = dom.el('input', { attrs: { type: 'password', name: 'password' }, value: 'secret-value' });
  const signIn = dom.el('div', { attrs: { role: 'button' } });
  const box = dom.el('div', { children: [dom.el('input', { attrs: { name: 'email' } }), password, signIn] });
  const { view, activation, clock, sent } = loginPage(dom, dom.el('html', { children: [dom.el('body', { children: [box] })] }));
  const LOGIN = { type: 'LOGIN_SUBMIT', activated: true, authFields: [] };
  activation.isActive = true;

  view.fire('click', signIn);
  clock.now = 7000;
  view.fire('click', signIn);
  assert.deepEqual(sent('LOGIN_SUBMIT'), [LOGIN, LOGIN]);
});

test("LOGIN_SUBMIT from a submit: auth fields count without activation, at most once in 10 s on a clock of their own; a credential field alone needs the person", () => {
  const dom = createDom();
  const credentialForm = dom.el('form', { children: [
    dom.el('input', { attrs: { name: 'email' } }),
    dom.el('input', { attrs: { type: 'password', name: 'pw' }, value: 'secret-value' }),
  ] });
  const samlForm = dom.el('form', { attrs: { action: 'https://sp.test/acs' }, children: [
    dom.el('input', { attrs: { type: 'hidden', name: 'SAMLResponse' }, value: 'secret-value' }),
  ] });
  const html = dom.el('html', { children: [dom.el('body', { children: [credentialForm, samlForm] })] });
  const { view, activation, clock, sent } = loginPage(dom, html);
  const SAML = { type: 'LOGIN_SUBMIT', activated: false, authFields: ['SAMLResponse'] };
  const PERSON = { type: 'LOGIN_SUBMIT', activated: true, authFields: [] };

  // A script's requestSubmit(): a trusted submit, with no activation. It could hold nothing:
  // it sends nothing, and uses up no clock.
  view.fire('submit', credentialForm);
  assert.deepEqual(sent('LOGIN_SUBMIT'), []);
  // An auto-posted SAML response, with no activation.
  clock.now = 1;
  view.fire('submit', samlForm, { isTrusted: false });
  assert.deepEqual(sent('LOGIN_SUBMIT'), [], 'a dispatched submit event counts for nothing');
  view.fire('submit', samlForm);
  assert.deepEqual(sent('LOGIN_SUBMIT'), [SAML]);
  // The person's submit, right after it: its clock is its own.
  clock.now = 2;
  activation.isActive = true;
  view.fire('submit', credentialForm);
  assert.deepEqual(sent('LOGIN_SUBMIT'), [SAML, PERSON], "the person's submit");

  // Without activation, once in 10 s.
  activation.isActive = false;
  clock.now = 10000;
  view.fire('submit', samlForm);
  assert.deepEqual(sent('LOGIN_SUBMIT'), [SAML, PERSON], 'within 10 s of the last one without activation');
  clock.now = 10001;
  view.fire('submit', samlForm);
  assert.deepEqual(sent('LOGIN_SUBMIT'), [SAML, PERSON, SAML]);
  assert.doesNotMatch(JSON.stringify(sent()), /secret-value/);
});

test('a press in a checkout form with code and state fields sends nothing: its auth fields count only when the form is submitted', () => {
  const dom = createDom();
  const promo = dom.el('input', { attrs: { name: 'code' }, value: 'secret-value' });
  const apply = dom.el('button', { attrs: { type: 'button' } });
  const placeOrder = dom.el('button', { attrs: { type: 'submit' } });
  const checkout = dom.el('form', { attrs: { action: '/checkout' }, children: [
    promo, apply, dom.el('select', { attrs: { name: 'state' } }), placeOrder,
  ] });
  const { view, activation, sent } = loginPage(dom, dom.el('html', { children: [dom.el('body', { children: [checkout] })] }));
  activation.isActive = true;

  view.fire('click', apply);
  view.fire('keydown', promo, { key: 'Enter' });
  view.fire('click', placeOrder);
  assert.deepEqual(sent('LOGIN_SUBMIT'), [], 'no credential field: no press counts');
  view.fire('submit', checkout);
  assert.deepEqual(sent('LOGIN_SUBMIT'), [{ type: 'LOGIN_SUBMIT', activated: true, authFields: ['code', 'state'] }]);
});

test('a submitted form whose field is named getAttribute: AUTH_FORM reads its action all the same, and LOGIN_SUBMIT never depends on AUTH_FORM', () => {
  const dom = createDom();
  const formOf = (...names) => dom.el('form', { attrs: { action: 'https://app.test/callback' }, children: names.map((name) => dom.el('input', { attrs: { type: 'hidden', name } })) });
  // Still parsing, so the forms scan has not run: the submit is the first to read the form.
  const pageWith = (form, options = {}) => loginPage(dom, dom.el('html', { children: [dom.el('body', { children: [form] })] }), { readyState: 'loading', ...options });
  const LOGIN = { type: 'LOGIN_SUBMIT', activated: false, authFields: ['code', 'state'] };

  // A field named getAttribute stands in for the form's method, as a form's named fields do.
  const clobbered = formOf('code', 'state', 'getAttribute');
  clobbered.getAttribute = clobbered.children[2];
  const first = pageWith(clobbered);
  assert.doesNotThrow(() => first.view.fire('submit', clobbered));
  assert.deepEqual(first.sent('AUTH_FORM'), [{ type: 'AUTH_FORM', fields: ['code', 'state'], actionSite: 'app.test' }]);
  assert.deepEqual(first.sent('LOGIN_SUBMIT'), [LOGIN]);

  // A form whose AUTH_FORM throws (here, its action URL): AUTH_FORM is skipped, and LOGIN_SUBMIT goes all the same.
  const { signals } = countedSignals();
  signals.actionUrlOf = () => { throw new TypeError('a form it does not expect'); };
  const unreadable = formOf('code', 'state');
  const second = pageWith(unreadable, { signals });
  assert.doesNotThrow(() => second.view.fire('submit', unreadable));
  assert.deepEqual(second.sent('AUTH_FORM'), []);
  assert.deepEqual(second.sent('LOGIN_SUBMIT'), [LOGIN]);
});

test('a click outside a button reads only its path, and a button outside any sign-in box finds no container', () => {
  const dom = createDom();
  const link = dom.el('a', { attrs: { href: '/next' } });
  const text = dom.el('p');
  const run = dom.el('button'); // a code-test page's Run button: no form, no credential field
  const editor = dom.el('div', { attrs: { contenteditable: 'true' }, children: Array.from({ length: 50 }, () => dom.el('div')) });
  const body = dom.el('body', { children: [dom.el('div', { children: [link, text] }), editor, dom.el('div', { children: [run] })] });
  const { signals, calls, reset } = countedSignals();
  const { view, activation, sent } = loginPage(dom, dom.el('html', { children: [body] }), { signals, top: false });
  activation.isActive = true;
  reset();
  dom.reset();

  view.fire('click', link);
  view.fire('click', text);
  view.fire('click', editor.children[7]);
  assert.deepEqual(calls, { ...NO_CALLS, pressesButton: 3 }, 'no container is looked for');
  assert.ok(dom.visited.size <= 3 * 11, `${dom.visited.size} elements read: each click's path, at most 11 of them`);

  view.fire('click', run);
  assert.equal(calls.containerOf, 1);
  assert.equal(calls.namesIn + calls.hasCredential, 0, 'no container: nothing more is read');
  assert.deepEqual(sent('LOGIN_SUBMIT'), []);
});
