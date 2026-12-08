// The covered-page and locked-page checks' pure verdicts, and their DOM readers, which
// only read (utils/page-check.js). The file runs in this realm, as it runs in a page,
// so its arrays and objects compare as this file's own. The readers get a small fake
// DOM: elements with a computed style, a box, attributes, text, children and an open
// shadow root, in a document that answers elementFromPoint and elementsFromPoint.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers/load.js';

const FILE = path.join(ROOT, 'utils/page-check.js');
vm.runInThisContext(fs.readFileSync(FILE, 'utf8'), { filename: FILE });
const K = globalThis.CookieJarPageCheck;

test('samplePoints', () => assert.deepEqual(K.samplePoints(800, 600), [[400, 300], [200, 150], [600, 150], [200, 450], [600, 450]]));
test('a textless full-viewport fixed layer is a candidate; an app root with text is not', () => {
  const base = { tag: 'div', position: 'fixed', isDialog: false, ariaModal: false, coverage: 1, hasText: false,
                 hasInteractive: false, containsFocus: false, busy: false, hasMedia: false };
  assert.equal(K.isCoverCandidate(base), true);
  for (const k of ['hasText', 'hasInteractive', 'containsFocus', 'busy', 'hasMedia', 'isDialog', 'ariaModal'])
    assert.equal(K.isCoverCandidate({ ...base, [k]: true }), false, k);
  assert.equal(K.isCoverCandidate({ ...base, coverage: 0.89 }), false);
  assert.equal(K.isCoverCandidate({ ...base, tag: 'iframe' }), false);
});
test('a layer that appeared after the snapshot never counts', () => {
  assert.equal(K.coverVerdict({ hits: [5, 5, 5, 5, 1], snapshotKeys: new Set([1]) }).covered, false);
  assert.equal(K.coverVerdict({ hits: [5, 5, 5, 5, 1], snapshotKeys: new Set([5]) }).covered, true);
});
test('locked only when scrollable at load and no modal remains', () => {
  const locked = { baselineScrollable: true, lockedNow: true, visibleModal: false };
  assert.equal(K.lockVerdict(locked), true);
  assert.equal(K.lockVerdict({ ...locked, baselineScrollable: false }), false, 'locked at load already');
  assert.equal(K.lockVerdict({ ...locked, baselineScrollable: null }), false, 'unknown: injected after parsing');
  assert.equal(K.lockVerdict({ ...locked, lockedNow: false }), false, 'scrolls now');
  assert.equal(K.lockVerdict({ ...locked, visibleModal: true }), false, "a modal's own lock");
});

test('the candidate rule: fixed or sticky only; never the page itself or media', () => {
  const base = { tag: 'div', position: 'fixed', isDialog: false, ariaModal: false, coverage: 0.9, hasText: false,
                 hasInteractive: false, containsFocus: false, busy: false, hasMedia: false };
  assert.equal(K.isCoverCandidate(base), true, 'exactly 90% of the viewport');
  assert.equal(K.isCoverCandidate({ ...base, position: 'sticky' }), true);
  for (const position of ['static', 'relative', 'absolute']) assert.equal(K.isCoverCandidate({ ...base, position }), false, position);
  for (const tag of ['html', 'body', 'video', 'canvas', 'iframe', 'img', 'svg', 'picture', 'embed', 'object']) {
    assert.equal(K.isCoverCandidate({ ...base, tag }), false, tag);
  }
});

test('covered: at least 4 of 5 points on one layer from the snapshot; nulls never count', () => {
  const snapshotKeys = new Set([2, 7]);
  assert.deepEqual(K.coverVerdict({ hits: [7, 7, 7, 7, 7], snapshotKeys }), { covered: true, layerKey: 7 });
  assert.deepEqual(K.coverVerdict({ hits: [null, 2, 2, 2, 2], snapshotKeys }), { covered: true, layerKey: 2 });
  assert.deepEqual(K.coverVerdict({ hits: [null, 2, 2, 2, 7], snapshotKeys }), { covered: false, layerKey: null }, '3 of 5');
  assert.deepEqual(K.coverVerdict({ hits: [null, null, null, null, null], snapshotKeys: new Set([null]) }), { covered: false, layerKey: null });
  assert.deepEqual(K.coverVerdict({ hits: [7, 7, 7, 7, 7], snapshotKeys: new Set() }), { covered: false, layerKey: null }, 'no snapshot');
});

test('blankVerdict: a page that lost 90% of its visible text, with 4 of 5 points on html or body, is blank; a short page is not', () => {
  const blank = { beforeChars: 2000, afterChars: 199, rootHits: 4 };
  assert.equal(K.blankVerdict(blank), true);
  assert.equal(K.blankVerdict({ ...blank, afterChars: 0, rootHits: 5 }), true);
  assert.equal(K.blankVerdict({ ...blank, afterChars: 200 }), false, 'a tenth of its text is left');
  assert.equal(K.blankVerdict({ ...blank, rootHits: 3 }), false, '3 of 5 points');
  assert.equal(K.blankVerdict({ beforeChars: 199, afterChars: 0, rootHits: 5 }), false, 'a short page');
  assert.equal(K.blankVerdict({ beforeChars: 200, afterChars: 19, rootHits: 5 }), true, 'exactly 200 characters before');
  assert.equal(K.blankVerdict({ beforeChars: 200, afterChars: 20, rootHits: 5 }), false);
  // A measure that is missing is never a blank page.
  assert.equal(K.blankVerdict({ beforeChars: 2000, rootHits: 5 }), false);
  assert.equal(K.blankVerdict({ afterChars: 0, rootHits: 5 }), false);
  assert.equal(K.blankVerdict({ beforeChars: 2000, afterChars: 0 }), false);
  // Nor is one sent as null for "not measured", or one that is not a finite number
  // (task-15-additions item 4): null would read as 0 characters.
  assert.equal(K.blankVerdict({ beforeChars: 2000, afterChars: null, rootHits: 5 }), false);
  assert.equal(K.blankVerdict({ beforeChars: null, afterChars: 0, rootHits: 5 }), false);
  assert.equal(K.blankVerdict({ beforeChars: 2000, afterChars: 0, rootHits: null }), false);
  assert.equal(K.blankVerdict({ beforeChars: 2000, afterChars: NaN, rootHits: 5 }), false);
  assert.equal(K.blankVerdict({ beforeChars: Infinity, afterChars: 0, rootHits: 5 }), false);
  assert.equal(K.blankVerdict({ beforeChars: '2000', afterChars: 0, rootHits: 5 }), false);
});

// ── A small fake DOM ───────────────────────────────────────────────────────

// The selectors the readers use: lists of compounds made of *, a tag, [attr],
// [attr="value"], :not(compound) and :modal. Anything else fails the test.
function matchesCompound(node, compound) {
  if (compound === '*') return true;
  let rest = compound;
  const tag = /^[a-z][a-z0-9-]*/i.exec(rest);
  if (tag) {
    if (node.localName !== tag[0].toLowerCase()) return false;
    rest = rest.slice(tag[0].length);
  }
  while (rest) {
    let m;
    if ((m = /^\[([\w-]+)(?:="([^"]*)")?\]/.exec(rest))) {
      const value = node.getAttribute(m[1]);
      if (value === null || (m[2] !== undefined && value !== m[2])) return false;
    } else if ((m = /^:not\(([^)]*)\)/.exec(rest))) {
      if (matchesCompound(node, m[1])) return false;
    } else if ((m = /^:modal/.exec(rest))) {
      if (!node.modal) return false;
    } else {
      throw new Error(`the fake DOM does not support ${compound}`);
    }
    rest = rest.slice(m[0].length);
  }
  return true;
}
const matches = (node, list) => list.split(',').some((compound) => matchesCompound(node, compound.trim()));

// Every element under children, in tree order (light tree only).
function under(children) {
  const out = [];
  const walk = (list) => { for (const child of list) { out.push(child); walk(child.children); } };
  walk(children);
  return out;
}

// What elements, shadow roots and the document share: their light tree's children, child
// nodes (a text node of their own text first), text and queries.
function tree(node, children, ownText = '') {
  for (const child of children) child.parentElement = node.nodeType === 1 ? node : null;
  node.children = children;
  node.childNodes = [...(ownText ? [{ nodeType: 3, data: ownText }] : []), ...children];
  Object.defineProperty(node, 'textContent', { get: () => ownText + children.map((child) => child.textContent).join('') });
  node.querySelectorAll = (selector) => under(children).filter((d) => matches(d, selector));
  node.querySelector = (selector) => node.querySelectorAll(selector)[0] || null;
  return node;
}

// An element. box: [left, top, width, height]. shadow: {children, text, hits(x, y),
// all(x, y)} for an open shadow root (with text of its own, if given) whose
// elementFromPoint answers with hits, and whose elementsFromPoint answers with all.
function el(localName, { style = {}, box = [0, 0, 0, 0], attrs = {}, text = '', children = [], shadow = null, modal = false } = {}) {
  const node = {
    nodeType: 1, localName, children, modal, parentElement: null, shadowRoot: null, root: null,
    computed: { position: 'static', overflowY: 'visible', display: 'block', visibility: 'visible', backgroundImage: 'none', ...style },
    getAttribute: (name) => (Object.prototype.hasOwnProperty.call(attrs, name) ? String(attrs[name]) : null),
    getBoundingClientRect: () => ({ left: box[0], top: box[1], width: box[2], height: box[3], right: box[0] + box[2], bottom: box[1] + box[3] }),
    getRootNode() {
      let top = node;
      while (top.parentElement) top = top.parentElement;
      return top.root || top;
    },
    matches: (selector) => matches(node, selector),
    // As Chrome's: false with no box (display: none on it or on an ancestor, across
    // shadow hosts), or, when the options ask, when its visibility is not visible. Its
    // visibility is its own style's, else the nearest ancestor's that sets one (it inherits).
    checkVisibility: (o = {}) => {
      let visibility;
      for (let n = node; n; n = n.parentElement || n.getRootNode().host || null) {
        if (n.computed.display === 'none') return false;
        if (visibility === undefined) visibility = n.ownVisibility;
      }
      return !((o.visibilityProperty || o.checkVisibilityCSS) && (visibility || 'visible') !== 'visible');
    },
    ownVisibility: style.visibility,
  };
  tree(node, children, text);
  if (shadow) {
    const root = tree({ nodeType: 11, host: node, activeElement: shadow.activeElement || null }, shadow.children, shadow.text);
    root.elementFromPoint = (x, y) => (shadow.hits ? shadow.hits(x, y) : null);
    root.elementsFromPoint = (x, y) => (shadow.all ? shadow.all(x, y) : []);
    for (const child of shadow.children) child.root = root;
    node.shadowRoot = root;
  }
  return node;
}

// A page of 800 x 600 whose elementFromPoint answers with hits(x, y), and whose
// elementsFromPoint answers with all(x, y). The window's getComputedStyle reads each
// element's computed style; its document is the page.
function page({ body = el('body'), hits = () => null, all = () => [], html = null, activeElement = null } = {}) {
  const documentElement = html || el('html', { children: body ? [body] : [] });
  const win = { innerWidth: 800, innerHeight: 600, getComputedStyle: (node) => node.computed };
  const doc = tree({ nodeType: 9, body, documentElement, defaultView: win, activeElement: activeElement || body }, [documentElement]);
  documentElement.root = doc;
  win.document = doc;
  doc.elementFromPoint = (x, y) => hits(x, y);
  doc.elementsFromPoint = (x, y) => all(x, y);
  return { doc, win };
}

const FULL = [0, 0, 800, 600];
const FIXED = { position: 'fixed' };

test('layerAt: the nearest fixed or sticky ancestor-or-self of the topmost element', () => {
  const text = el('p', { text: 'Hello' });
  const layer = el('div', { style: FIXED, box: FULL, children: [text] });
  const header = el('header', { style: { position: 'sticky' } });
  const main = el('main');
  const { doc } = page({ body: el('body', { children: [main, header, layer] }), hits: (x) => ({ 1: text, 2: header, 3: main })[x] || null });
  assert.equal(K.layerAt(doc, 1, 1), layer, 'from a child up to the fixed layer');
  assert.equal(K.layerAt(doc, 2, 1), header, 'sticky counts, the element itself included');
  assert.equal(K.layerAt(doc, 3, 1), null, 'nothing fixed or sticky above it');
  assert.equal(K.layerAt(doc, 4, 1), null, 'no element at the point');
});

test('layerAt looks into open shadow roots, and walks up across their hosts', () => {
  // A fixed panel inside a component's shadow root.
  const button = el('button', { text: 'OK' });
  const panel = el('div', { style: FIXED, box: FULL, children: [button] });
  const widget = el('cj-widget', { shadow: { children: [panel], hits: () => button } });
  // A sticky bar whose content lives in nested shadow roots.
  const label = el('span', { text: 'Menu' });
  const inner = el('cj-inner', { shadow: { children: [el('div', { children: [label] })], hits: () => label } });
  const outer = el('cj-outer', { shadow: { children: [inner], hits: () => inner } });
  const bar = el('nav', { style: { position: 'sticky' }, children: [outer] });
  // A host whose shadow root answers with the host itself, or nothing: the descent stops there.
  const self = el('cj-self', { shadow: { children: [], hits: () => self } });
  const empty = el('cj-empty', { style: FIXED, shadow: { children: [], hits: () => null } });
  const body = el('body', { children: [widget, bar, self, empty] });
  const { doc } = page({ body, hits: (x) => ({ 1: widget, 2: outer, 3: self, 4: empty })[x] });
  assert.equal(K.layerAt(doc, 1, 1), panel);
  assert.equal(K.layerAt(doc, 2, 1), bar, 'up from the innermost element, through both hosts');
  assert.equal(K.layerAt(doc, 3, 1), null);
  assert.equal(K.layerAt(doc, 4, 1), empty);
});

test('layerAt and layersAt: a document with no body has no layer, and is not asked', () => {
  const asked = () => { throw new Error('asked'); };
  const { doc } = page({ body: null, hits: asked, all: asked });
  assert.equal(K.layerAt(doc, 400, 300), null);
  assert.deepEqual(K.layersAt(doc, 400, 300), []);
});

test('rootHitsAt: the points whose topmost element is html or body, found inside open shadow roots; none with no body', () => {
  const main = el('main', { text: 'Hello' });
  const inner = el('div');
  const app = el('cj-app', { shadow: { children: [inner], hits: () => inner } });
  const body = el('body', { children: [main, app] });
  const html = el('html', { children: [body] });
  const at = { 1: html, 2: body, 3: main, 4: app };
  const { doc } = page({ body, html, hits: (x) => at[x] || null });
  const points = (...xs) => xs.map((x) => [x, 1]);
  assert.equal(K.rootHitsAt(doc, points(1, 2, 1, 2, 2)), 5);
  assert.equal(K.rootHitsAt(doc, points(1, 2, 3, 4, 5)), 2, "the page's own element, one in a shadow root, and no element do not count");
  const asked = () => { throw new Error('asked'); };
  assert.equal(K.rootHitsAt(page({ body: null, hits: asked }).doc, points(1, 2, 3, 4, 5)), 0, 'no body: not asked');
});

test('textChars: the length of the text the body shows, at most 100,000; null with no body, or no text to read', () => {
  const body = el('body');
  const count = (b) => K.textChars(page({ body: b }).doc);
  body.innerText = 'Tools, parts and paint.';
  assert.equal(count(body), 23);
  body.innerText = 'x'.repeat(150000);
  assert.equal(count(body), 100000);
  body.innerText = undefined;
  assert.equal(count(body), null, 'a body with no innerText (not an HTML element)');
  assert.equal(count(null), null);
});

test('layersAt: the layer of every element at the point, the ones beneath the topmost too', () => {
  // A consent wall over the whole page, and beneath it a textless backdrop of its own.
  const button = el('button', { text: 'OK' });
  const wall = el('div', { style: FIXED, box: FULL, children: [el('p', { text: 'This site uses cookies.' }), button] });
  const backdrop = el('div', { style: FIXED, box: FULL });
  const title = el('h1', { text: 'Garden centre' });
  const main = el('main', { children: [title] });
  const body = el('body', { children: [main, backdrop, wall] });
  const html = el('html', { children: [body] });
  const { doc, win } = page({ body, html, hits: () => button, all: () => [button, wall, backdrop, title, main, body, html] });
  const reads = new Map();
  const style = win.getComputedStyle;
  win.getComputedStyle = (node) => {
    reads.set(node, (reads.get(node) || 0) + 1);
    return style(node);
  };
  assert.deepEqual(K.layersAt(doc, 400, 300), [wall, backdrop]);
  assert.deepEqual([...reads.values()].filter((count) => count > 1), [], "each element's style is read once");
  assert.equal(K.layerAt(doc, 400, 300), wall, 'the topmost element gives the wall only');
});

test('layersAt looks into open shadow roots, each once, and walks up across their hosts', () => {
  // A consent component: in its shadow root, a fixed card over a fixed veil. The root's
  // elementsFromPoint lists its host too, as Chrome's retargeting does.
  let visits = 0;
  const text = el('p', { text: 'This site uses cookies.' });
  const card = el('div', { style: FIXED, box: FULL, children: [text] });
  const veil = el('div', { style: FIXED, box: FULL });
  const consent = el('cj-consent', {
    shadow: { children: [card, veil], all: () => { visits++; return [text, card, veil, consent]; } },
  });
  // A sticky bar whose label lives in nested shadow roots.
  const label = el('span', { text: 'Menu' });
  const inner = el('cj-inner', { shadow: { children: [el('div', { children: [label] })], all: () => [label] } });
  const outer = el('cj-outer', { shadow: { children: [inner], all: () => [inner] } });
  const bar = el('nav', { style: { position: 'sticky' }, children: [outer] });
  const body = el('body', { children: [consent, bar] });
  const html = el('html', { children: [body] });
  const { doc } = page({ body, html, all: () => [consent, outer, bar, body, html] });
  assert.deepEqual(K.layersAt(doc, 400, 300), [card, veil, bar]);
  assert.equal(visits, 1, "the component's root is read once");
});

test('describe: a textless full-viewport backdrop', () => {
  const backdrop = el('div', { style: FIXED, box: FULL });
  const { win } = page({ body: el('body', { children: [backdrop] }) });
  assert.deepEqual(K.describe(backdrop, win), {
    tag: 'div', position: 'fixed', isDialog: false, ariaModal: false, coverage: 1, hasText: false,
    hasInteractive: false, containsFocus: false, busy: false, hasMedia: false,
  });
});

test('describe: geometry, ARIA, text, controls, media, busy and focus, inside open shadow roots too', () => {
  const describe = (node, { activeElement } = {}) => {
    const { win } = page({ body: el('body', { children: [node] }), activeElement });
    return K.describe(node, win);
  };
  const layer = (over = {}) => el('div', { style: FIXED, box: FULL, ...over });
  assert.equal(describe(layer({ box: [-100, 0, 500, 600] })).coverage, 0.5, 'only the part inside the viewport');
  assert.equal(describe(layer({ box: [0, 0, 0, 0] })).coverage, 0);
  assert.equal(describe(layer({ children: [el('div', { text: ' \n\t ' })] })).hasText, false, 'whitespace is no text');
  assert.equal(describe(layer({ children: [el('p', { text: 'Loading' })] })).hasText, true);
  assert.equal(describe(layer({ shadow: { children: [el('p', { text: 'App' })] } })).hasText, true, 'in its shadow root');
  const nested = el('cj-card', { shadow: { children: [el('p', { text: 'Card' })] } });
  assert.equal(describe(layer({ children: [el('div', { children: [nested] })] })).hasText, true, 'in a shadow root under it');

  for (const [control, label] of [
    [el('button'), 'button'], [el('a', { attrs: { href: '/x' } }), 'link'], [el('input'), 'input'],
    [el('textarea'), 'textarea'], [el('select'), 'select'], [el('div', { attrs: { role: 'button' } }), 'role=button'],
    [el('div', { attrs: { tabindex: '0' } }), 'tabindex'], [el('div', { attrs: { contenteditable: '' } }), 'contenteditable'],
  ]) {
    assert.equal(describe(layer({ children: [control] })).hasInteractive, true, label);
  }
  for (const [inert, label] of [
    [el('a'), 'a link with no href'], [el('input', { attrs: { type: 'hidden' } }), 'a hidden input'],
    [el('div', { attrs: { tabindex: '-1' } }), 'tabindex -1'], [el('div', { attrs: { contenteditable: 'false' } }), 'contenteditable false'],
  ]) {
    assert.equal(describe(layer({ children: [inert] })).hasInteractive, false, label);
  }
  assert.equal(describe(layer({ shadow: { children: [el('button')] } })).hasInteractive, true, 'a control in its shadow root');
  assert.equal(describe(el('button', { style: FIXED, box: FULL })).hasInteractive, true, 'the layer itself');

  for (const media of ['img', 'video', 'canvas', 'iframe', 'svg', 'picture', 'embed', 'object']) {
    assert.equal(describe(layer({ children: [el(media)] })).hasMedia, true, media);
  }
  assert.equal(describe(layer({ style: { ...FIXED, backgroundImage: 'url("hero.jpg")' } })).hasMedia, true, 'a background picture');
  assert.equal(describe(layer({ style: { ...FIXED, backgroundImage: 'linear-gradient(red, blue)' } })).hasMedia, false, 'a gradient');

  assert.equal(describe(layer({ attrs: { 'aria-busy': 'true' } })).busy, true);
  assert.equal(describe(layer({ children: [el('div', { attrs: { role: 'progressbar' } })] })).busy, true);
  assert.equal(describe(layer({ shadow: { children: [el('div', { attrs: { 'aria-busy': 'true' } })] } })).busy, true);

  assert.equal(describe(layer({ attrs: { role: 'dialog' } })).isDialog, true);
  assert.equal(describe(layer({ attrs: { role: 'alertdialog' } })).isDialog, true);
  assert.equal(describe(el('dialog', { style: FIXED, box: FULL })).isDialog, true);
  assert.equal(describe(layer({ attrs: { 'aria-modal': 'true' } })).ariaModal, true);
  assert.equal(describe(layer({ attrs: { 'aria-modal': 'false' } })).ariaModal, false);

  const field = el('input');
  assert.equal(describe(layer({ children: [el('div', { children: [field] })] }), { activeElement: field }).containsFocus, true);
  const inShadow = el('span');
  const host = el('cj-field', { shadow: { children: [inShadow], activeElement: inShadow } });
  assert.equal(describe(layer({ children: [host] }), { activeElement: host }).containsFocus, true, 'focus in a shadow root under it');
  assert.equal(describe(layer(), { activeElement: field }).containsFocus, false, 'focus elsewhere');
});

// The engine's hide rule (vendor/autoconsent): display: none, a low z-index and no
// pointer events, on the banner box. Here the box sits in a fixed full-viewport wrapper
// with a backdrop colour and no content of its own (story E6).
const HIDE = { display: 'none', zIndex: '-1', pointerEvents: 'none' };
const wrapperOf = (boxStyle, content = [el('p', { text: 'This site uses cookies.' }), el('button', { text: 'OK' })]) => el('div', {
  style: { ...FIXED, backgroundColor: 'rgba(0, 0, 0, 0.5)' }, box: FULL, children: [el('div', { style: boxStyle, children: content })],
});
const described = (node) => K.describe(node, page({ body: el('body', { children: [node] }) }).win);
const contentOf = (d) => [d.hasText, d.hasInteractive, d.busy, d.hasMedia];

test('describe counts only rendered content: a wrapper whose text and button sit in a hidden box is a cover candidate', () => {
  const textless = {
    tag: 'div', position: 'fixed', isDialog: false, ariaModal: false, coverage: 1, hasText: false,
    hasInteractive: false, containsFocus: false, busy: false, hasMedia: false,
  };
  for (const [boxStyle, label] of [[HIDE, 'display: none'], [{ visibility: 'hidden' }, 'visibility: hidden']]) {
    const d = described(wrapperOf(boxStyle));
    assert.deepEqual(d, textless, label);
    assert.equal(K.isCoverCandidate(d), true, label);
  }
  const shown = described(wrapperOf({}));
  assert.equal(shown.hasText, true, 'with the box shown, its text counts');
  assert.equal(K.isCoverCandidate(shown), false);
});

test('describe: text, controls, busy markers and media count only where the element holding them renders', () => {
  for (const [field, content] of [
    ['hasText', () => el('p', { text: 'This site uses cookies.' })],
    ['hasInteractive', () => el('button')],
    ['busy', () => el('div', { attrs: { role: 'progressbar' } })],
    ['hasMedia', () => el('img')],
  ]) {
    for (const boxStyle of [HIDE, { visibility: 'hidden' }]) {
      assert.deepEqual(contentOf(described(wrapperOf(boxStyle, [content()]))), [false, false, false, false], `${field}, ${JSON.stringify(boxStyle)}`);
    }
    assert.equal(described(wrapperOf({}, [content()]))[field], true, `${field}, shown`);
  }
  // A child that sets visibility: visible again shows inside an invisible box.
  const shownAgain = described(wrapperOf({ visibility: 'hidden' }, [el('p', { style: { visibility: 'visible' }, text: 'Cookies' })]));
  assert.equal(shownAgain.hasText, true);
  // Text right in a shadow root renders as its host's: it counts where the host renders.
  for (const [boxStyle, rendered] of [[{}, true], [HIDE, false]]) {
    const host = el('cj-notice', { shadow: { children: [], text: 'This site uses cookies.' } });
    assert.equal(described(wrapperOf(boxStyle, [host])).hasText, rendered, JSON.stringify(boxStyle));
  }
});

test('describe asks checkVisibility about display and visibility, by both names, and not about opacity', () => {
  const text = el('p', { text: 'This site uses cookies.' });
  const options = [];
  text.checkVisibility = (o) => { options.push(o); return true; };
  assert.equal(described(wrapperOf({}, [text])).hasText, true);
  assert.deepEqual(options.map((o) => [o.opacityProperty, o.visibilityProperty, o.checkOpacity, o.checkVisibilityCSS]),
    [[undefined, true, undefined, true]]);
});

test('describe reads the cheap fields first, and stops at the first rendered match', () => {
  // Each element under the layer notes when it is asked whether it renders.
  const asked = [];
  const watched = (node) => {
    const check = node.checkVisibility;
    node.checkVisibility = (o) => { asked.push(node.localName); return check(o); };
    return node;
  };
  // A sticky header over a tenth of the viewport can never be a cover: what it holds is not read.
  const header = described(el('header', {
    style: { position: 'sticky' }, box: [0, 0, 800, 60], children: [watched(el('a', { attrs: { href: '/' }, text: 'Home' }))],
  }));
  assert.deepEqual([header.coverage, ...contentOf(header)], [0.1, null, null, null, null]);
  assert.deepEqual(asked, []);
  // A full-screen app root: hidden text is passed over, and the first rendered text ends the reading.
  const app = described(el('div', {
    style: FIXED, box: FULL, children: [
      watched(el('div', { style: HIDE, text: 'Settings' })),
      watched(el('h1', { text: 'Board' })),
      watched(el('button', { text: 'New card' })),
    ],
  }));
  assert.deepEqual(contentOf(app), [true, null, null, null]);
  assert.deepEqual(asked, ['div', 'h1']);
});

test('isLockedNow: html or body hides or clips vertical overflow, or body is fixed; no body is not locked', () => {
  const locked = (htmlStyle, bodyStyle) => {
    const body = el('body', { style: bodyStyle });
    const { doc, win } = page({ body, html: el('html', { style: htmlStyle, children: [body] }) });
    return K.isLockedNow(doc, win);
  };
  assert.equal(locked({}, {}), false);
  assert.equal(locked({ overflowY: 'hidden' }, {}), true);
  assert.equal(locked({ overflowY: 'clip' }, {}), true);
  assert.equal(locked({}, { overflowY: 'hidden' }), true);
  assert.equal(locked({}, { overflowY: 'clip' }), true);
  assert.equal(locked({}, { position: 'fixed' }), true);
  assert.equal(locked({ overflowY: 'auto' }, { overflowY: 'scroll' }), false);
  const { doc, win } = page({ body: null, html: el('svg', { style: { overflowY: 'hidden' } }) });
  assert.equal(K.isLockedNow(doc, win), false);
});

test('hasVisibleModal: a shown dialog:modal or [aria-modal=true], in open shadow roots too', () => {
  const visible = (node) => K.hasVisibleModal(page({ body: el('body', { children: [node] }) }).doc);
  const box = [100, 100, 400, 300];
  assert.equal(visible(el('dialog', { box, modal: true })), true);
  assert.equal(visible(el('div', { box, attrs: { 'aria-modal': 'true' } })), true);
  assert.equal(visible(el('dialog', { box })), false, 'a dialog shown without showModal');
  assert.equal(visible(el('div', { box, attrs: { role: 'dialog' } })), false, 'not modal');
  assert.equal(visible(el('div', { box, attrs: { 'aria-modal': 'true' }, style: { display: 'none' } })), false, 'hidden');
  assert.equal(visible(el('div', { box, attrs: { 'aria-modal': 'true' }, style: { visibility: 'hidden' } })), false, 'invisible');
  assert.equal(visible(el('div', { attrs: { 'aria-modal': 'true' } })), false, 'no size');
  assert.equal(visible(el('cj-modal', { shadow: { children: [el('div', { box, attrs: { 'aria-modal': 'true' } })] } })), true);
  // checkVisibility decides, asked about opacity and visibility too, also by the names
  // Chrome 120 knows them by (the manifest's minimum).
  const faded = el('div', { box, attrs: { 'aria-modal': 'true' } });
  const options = [];
  faded.checkVisibility = (o) => { options.push(o); return false; };
  assert.equal(visible(faded), false);
  assert.deepEqual(options.map((o) => [o.opacityProperty, o.visibilityProperty, o.checkOpacity, o.checkVisibilityCSS]),
    [[true, true, true, true]]);
});

test('the file sets CookieJarPageCheck once: a second run changes nothing', () => {
  const before = globalThis.CookieJarPageCheck;
  vm.runInThisContext(fs.readFileSync(FILE, 'utf8'), { filename: FILE });
  assert.equal(globalThis.CookieJarPageCheck, before);
});
