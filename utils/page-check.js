// Cookie Jar's covered-page, locked-page and blank-page checks, as content.js runs them in
// a page (spec 5.4, PC15): pure verdicts, and DOM readers that only read
// (test/lint-content.test.js holds the file to that). Injected before content.js into the
// same isolated world; one IIFE that sets CookieJarPageCheck once, so a second injection
// changes nothing. The worker loads it too (importScripts), for blankVerdict: nothing here
// touches the DOM until a reader is called.
(() => {
  'use strict';

  if (globalThis.CookieJarPageCheck) return;

  // Never a cover: the page itself, and media, which a full-screen viewer or game fills
  // the viewport with.
  const NOT_COVERS = new Set(['html', 'body', 'video', 'canvas', 'iframe', 'img', 'svg', 'picture', 'embed', 'object']);
  const MEDIA = 'img, video, canvas, iframe, svg, picture, embed, object';
  const INTERACTIVE = [
    'a[href]', 'area[href]', 'button', 'input:not([type="hidden"])', 'select', 'textarea', 'summary',
    '[tabindex]:not([tabindex="-1"])', '[contenteditable]:not([contenteditable="false"])',
    '[role="button"]', '[role="link"]', '[role="checkbox"]', '[role="menuitem"]', '[role="tab"]', '[role="textbox"]',
  ].join(', ');
  const BUSY = '[aria-busy="true"], [role="progressbar"]';
  const MODAL = 'dialog:modal, [aria-modal="true"]';
  const LOCKING = new Set(['hidden', 'clip']);
  // checkVisibility's options, also by the names Chrome 120 knows them by.
  const VISIBLE = { opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true };
  // For a layer's content: rendered, and not hidden by visibility. Opacity does not count.
  const RENDERED = { visibilityProperty: true, checkVisibilityCSS: true };
  // How deep layerAt and layersAt follow shadow roots into one another.
  const MAX_SHADOW_DEPTH = 32;
  // The most of the page's text the blank check counts (textChars).
  const MAX_TEXT_CHARS = 100000;

  // ── Verdicts ─────────────────────────────────────────────────────────────

  // The 5 sample points of a w x h viewport: its centre, then the centres of its quarters.
  function samplePoints(w, h) {
    return [[w / 2, h / 2], [w * 0.25, h * 0.25], [w * 0.75, h * 0.25], [w * 0.25, h * 0.75], [w * 0.75, h * 0.75]];
  }

  // A layer that may cover the page (describe's d): fixed or sticky, not the page or
  // media, not a dialog, at least 90% of the viewport, and nothing in it to read, use,
  // watch or wait for, nor the focus.
  function isCoverCandidate(d) {
    return Boolean(d) && !NOT_COVERS.has(d.tag) && (d.position === 'fixed' || d.position === 'sticky')
      && !d.isDialog && !d.ariaModal && d.coverage >= 0.9
      && !d.hasText && !d.hasInteractive && !d.containsFocus && !d.busy && !d.hasMedia;
  }

  // Covered: at least 4 of the 5 hits are one layer that was in the snapshot (it came
  // with the banner). hits: the key of the candidate layer at each point, or null.
  function coverVerdict({ hits, snapshotKeys }) {
    const counts = new Map();
    for (const key of hits || []) if (key !== null && key !== undefined) counts.set(key, (counts.get(key) || 0) + 1);
    for (const [key, count] of counts) {
      if (count >= 4 && snapshotKeys && snapshotKeys.has(key)) return { covered: true, layerKey: key };
    }
    return { covered: false, layerKey: null };
  }

  // Locked: it could scroll when it was parsed (null is unknown), it cannot now, and no
  // modal that would explain it is showing.
  function lockVerdict({ baselineScrollable, lockedNow, visibleModal }) {
    return baselineScrollable === true && Boolean(lockedNow) && !visibleModal;
  }

  // Whether a hide left the page blank (PC15): it showed at least 200 characters of text
  // before the action, shows under a tenth of them after, and at least 4 of the 5 sample
  // points hit html or body (rootHits), so nothing else is drawn there either. A measure
  // that is missing, null (not measured) or not a finite number is never a blank page.
  function blankVerdict({ beforeChars, afterChars, rootHits }) {
    if (![beforeChars, afterChars, rootHits].every(Number.isFinite)) return false;
    return beforeChars >= 200 && afterChars < beforeChars / 10 && rootHits >= 4;
  }

  // ── DOM readers (read only) ─────────────────────────────────────────────

  // The element an element sits in: its parent, or across a shadow boundary its host.
  const parentOf = (el) => el.parentElement || el.getRootNode().host || null;

  // The open shadow roots in el's subtree, el's own included, and in theirs.
  function shadowRootsIn(el) {
    const roots = [];
    const visit = (nodes) => {
      for (const node of nodes) {
        if (!node.shadowRoot) continue;
        roots.push(node.shadowRoot);
        visit(node.shadowRoot.querySelectorAll('*'));
      }
    };
    visit([el, ...el.querySelectorAll('*')]);
    return roots;
  }

  // The layer an element is in: its nearest fixed or sticky ancestor-or-self, across
  // shadow boundaries through their hosts, or null. memo (element -> layer) keeps what
  // the walk finds, so a later walk stops at an element met before.
  function layerOf(el, win, memo = new Map()) {
    const path = [];
    let layer = null;
    for (let node = el; node; node = parentOf(node)) {
      if (memo.has(node)) {
        layer = memo.get(node);
        break;
      }
      path.push(node);
      const { position } = win.getComputedStyle(node);
      if (position === 'fixed' || position === 'sticky') {
        layer = node;
        break;
      }
    }
    for (const node of path) memo.set(node, layer);
    return layer;
  }

  // The topmost element at a point, found inside open shadow roots. null when there is
  // none, or no body.
  function elementAt(doc, x, y) {
    if (!doc.body) return null;
    let el = doc.elementFromPoint(x, y);
    for (let depth = 0; el && el.shadowRoot && depth < MAX_SHADOW_DEPTH; depth++) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el || null;
  }

  // The layer at a point, as a sample reads it: the layer of the topmost element there
  // (elementAt). null when there is none, or no body.
  function layerAt(doc, x, y) {
    const el = elementAt(doc, x, y);
    return el ? layerOf(el, doc.defaultView) : null;
  }

  // How many of the points show the page itself: the topmost element there (elementAt) is
  // html or body, so nothing the page draws is there (the blank check's rootHits). None
  // with no body.
  function rootHitsAt(doc, points) {
    if (!doc.body) return 0;
    let hits = 0;
    for (const [x, y] of points) {
      const el = elementAt(doc, x, y);
      if (el && (el === doc.documentElement || el === doc.body)) hits++;
    }
    return hits;
  }

  // The length of the text the page shows: body's innerText, which leaves out what does not
  // render, at most MAX_TEXT_CHARS. null with no body, or a body with no innerText (not an
  // HTML element).
  function textChars(doc) {
    const text = doc.body ? doc.body.innerText : null;
    return typeof text === 'string' ? Math.min(text.length, MAX_TEXT_CHARS) : null;
  }

  // Every layer at a point, as the snapshot keeps them (spec 5.4): the layers of all the
  // elements there (elementsFromPoint), not only the topmost one's, and of those at the
  // point inside open shadow roots, each root read once. None with no body.
  function layersAt(doc, x, y) {
    if (!doc.body) return [];
    const win = doc.defaultView;
    const memo = new Map();
    const layers = new Set();
    const roots = new Set();
    const visit = (scope, depth) => {
      for (const el of scope.elementsFromPoint(x, y)) {
        const layer = layerOf(el, win, memo);
        if (layer) layers.add(layer);
        const root = el.shadowRoot;
        if (root && !roots.has(root) && depth < MAX_SHADOW_DEPTH) {
          roots.add(root);
          visit(root, depth + 1);
        }
      }
    };
    visit(doc, 0);
    return [...layers];
  }

  // Whether el, or a node under it, holds the focus, inside open shadow roots too.
  function holdsFocus(el, doc) {
    let focused = doc.activeElement;
    while (focused && focused.shadowRoot && focused.shadowRoot.activeElement) focused = focused.shadowRoot.activeElement;
    for (let node = focused; node; node = parentOf(node)) if (node === el) return true;
    return false;
  }

  // Whether a node has text of its own: a child text node with more than whitespace.
  function ownsText(node) {
    for (const child of node.childNodes) if (child.nodeType === 3 && /\S/.test(child.data)) return true;
    return false;
  }

  // The content an element holds itself, as describe's field for it: its own text (or its
  // open shadow root's), else a control, a busy marker or media; null when none.
  function contentOf(el) {
    if (ownsText(el) || (el.shadowRoot && ownsText(el.shadowRoot))) return 'hasText';
    if (el.matches(INTERACTIVE)) return 'hasInteractive';
    if (el.matches(BUSY)) return 'busy';
    if (el.matches(MEDIA)) return 'hasMedia';
    return null;
  }

  // The field of the first element, el or under it (in open shadow roots too), that holds
  // content which renders: checkVisibility, on display and visibility. null when none does.
  function firstRendered(el) {
    const stack = [el];
    while (stack.length) {
      const node = stack.pop();
      const field = contentOf(node);
      if (field && node.checkVisibility(RENDERED)) return field;
      const next = node.shadowRoot ? [...node.shadowRoot.children, ...node.children] : [...node.children];
      for (let i = next.length - 1; i >= 0; i--) stack.push(next[i]);
    }
    return null;
  }

  // What isCoverCandidate needs to know about a layer: first what its computed style, box,
  // ARIA attributes and the focus tell; then, only if those leave it a possible cover,
  // whether it holds content the person can see (spec 5.4; the engine's hide leaves a
  // banner's text and controls in the page, unrendered). That reading stops at the first
  // rendered match: its field is true, and the content fields not read are null.
  function describe(el, win) {
    const style = win.getComputedStyle(el);
    const box = el.getBoundingClientRect();
    const vw = win.innerWidth;
    const vh = win.innerHeight;
    const width = Math.max(0, Math.min(box.right, vw) - Math.max(box.left, 0));
    const height = Math.max(0, Math.min(box.bottom, vh) - Math.max(box.top, 0));
    const role = el.getAttribute('role');
    const d = {
      tag: el.localName,
      position: style.position,
      isDialog: el.localName === 'dialog' || role === 'dialog' || role === 'alertdialog',
      ariaModal: el.getAttribute('aria-modal') === 'true',
      coverage: vw > 0 && vh > 0 ? (width * height) / (vw * vh) : 0,
      hasText: null,
      hasInteractive: null,
      containsFocus: holdsFocus(el, win.document),
      busy: null,
      hasMedia: null,
    };
    const none = { hasText: false, hasInteractive: false, busy: false, hasMedia: false };
    if (!isCoverCandidate({ ...d, ...none })) return d;
    if (/url\(/i.test(style.backgroundImage || '')) return { ...d, hasMedia: true };
    const field = firstRendered(el);
    return field ? { ...d, [field]: true } : { ...d, ...none };
  }

  // Whether the page cannot scroll now: html or body hides or clips vertical overflow, or
  // body is fixed. A document with no body (SVG, XML) is not locked.
  function isLockedNow(doc, win) {
    const body = doc.body;
    if (!body) return false;
    const locks = (el) => LOCKING.has(win.getComputedStyle(el).overflowY);
    return locks(doc.documentElement) || locks(body) || win.getComputedStyle(body).position === 'fixed';
  }

  // Whether a modal shows: a dialog opened with showModal, or [aria-modal=true], with a
  // box, and visible, inside open shadow roots too.
  function hasVisibleModal(doc) {
    const root = doc.documentElement;
    if (!root) return false;
    for (const scope of [doc, ...shadowRootsIn(root)]) {
      for (const el of scope.querySelectorAll(MODAL)) {
        const box = el.getBoundingClientRect();
        if (box.width > 0 && box.height > 0 && el.checkVisibility(VISIBLE)) return true;
      }
    }
    return false;
  }

  globalThis.CookieJarPageCheck = {
    samplePoints, isCoverCandidate, coverVerdict, lockVerdict, blankVerdict, layerAt, layersAt, rootHitsAt, textChars, describe,
    isLockedNow, hasVisibleModal,
  };
})();
