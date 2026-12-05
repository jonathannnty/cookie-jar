// Cookie Jar's page script. It reads the page and reports to the service worker;
// it never writes to the page (test/lint-content.test.js holds it to that).
// - CONTENT_READY {legacyTraces}: once per frame, when the document is parsed.
// - PAGE_EVENT {kind}: 'prerender-activated' and 'pageshow-persisted'.
// - GET_INPUT_STATE -> {inputSeen}: has the person typed into a text field here?
// - GET_PAGE_STATE {op} (top frame), with utils/page-check.js, injected before this file:
//   'snapshot' -> {ok}: keeps every layer at the 5 sample points (under the topmost
//   element too), as a banner is found;
//   'sample' -> {readyState, cover, locked}: is the page covered by one of those layers,
//   or locked when it could scroll at DOMContentLoaded?
// - __cookieJarLegacyStyles(): the <style> elements 1.1.2 added, found as for
//   legacyTraces. The worker's cleanup after an update (CJLifecycle) runs in this
//   isolated world and removes them; this script only finds them.
// The file is one IIFE behind a flag, so a second injection into a frame does nothing.
(() => {
  'use strict';

  if (globalThis.__cookieJarContentV2) return;
  globalThis.__cookieJarContentV2 = true;

  // The hide block of the <style> elements Cookie Jar 1.1.2 added to pages.
  const LEGACY_HIDE_BLOCK = '{display:none !important;visibility:hidden !important;opacity:0 !important;pointer-events:none !important;}';
  const LEGACY_HIDE_PROPS = ['display', 'visibility', 'opacity', 'pointer-events'];
  // Text-like input types. An input's `type` reads 'text' when the attribute is empty or missing.
  const TEXT_INPUT_TYPES = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number']);

  let inputSeen = false;
  // Whether the page could scroll at DOMContentLoaded: true, false, or null when
  // unknown (no body, or injected after DOMContentLoaded). The page checks read it.
  let baselineScrollable = null;
  // The page checks' layer keys: a small number for each layer met, for this document.
  const layerKeys = new WeakMap();
  let lastKey = 0;
  // The keys of every layer at the sample points when the last snapshot was taken.
  let snapshotKeys = new Set();

  // A send fails while the background has no handler for the type, and throws
  // once the extension is reloaded and this script is orphaned. Both are fine.
  function send(message) {
    try {
      chrome.runtime.sendMessage(message).catch(() => {});
    } catch (_) {
      // Orphaned: there is no one to tell.
    }
  }

  // 1.1.2's <style> elements: no id, and its hide block in the text.
  function legacyStyles() {
    return [...document.querySelectorAll('style:not([id])')].filter((style) => style.textContent.includes(LEGACY_HIDE_BLOCK));
  }
  globalThis.__cookieJarLegacyStyles = legacyStyles;

  // 1.1.2's marks: its <style> element, or an element it hid with inline styles.
  function hasLegacyTraces() {
    if (legacyStyles().length) return true;
    for (const el of document.querySelectorAll('[style]')) {
      const inline = el.style; // missing on elements outside HTML, SVG and MathML
      if (inline && inline.getPropertyValue('display') === 'none'
        && LEGACY_HIDE_PROPS.every((prop) => inline.getPropertyPriority(prop) === 'important')) return true;
    }
    return false;
  }

  // html and body neither hide nor clip vertical overflow, and body is not fixed
  // (CookieJarPageCheck.isLockedNow). null with no body.
  function isScrollable() {
    const check = globalThis.CookieJarPageCheck;
    return check && document.body ? !check.isLockedNow(document, window) : null;
  }

  function keyOf(layer) {
    if (!layerKeys.has(layer)) layerKeys.set(layer, ++lastKey);
    return layerKeys.get(layer);
  }

  // GET_PAGE_STATE's answer (CookieJarPageCheck): 'snapshot' keeps every layer at the
  // sample points (layersAt); 'sample' checks the topmost one at each point (layerAt)
  // against them, and the page against the baseline.
  // When it cannot answer (the checks did not load, or a reader threw): no snapshot is
  // kept, and the page is neither covered nor locked.
  function pageState(op) {
    const check = globalThis.CookieJarPageCheck;
    try {
      const points = check.samplePoints(window.innerWidth, window.innerHeight);
      if (op === 'snapshot') {
        snapshotKeys = new Set(); // until it is complete: one that fails keeps nothing
        const keys = new Set();
        for (const [x, y] of points) {
          for (const layer of check.layersAt(document, x, y)) keys.add(keyOf(layer));
        }
        snapshotKeys = keys;
        return { ok: true };
      }
      const candidates = new Map(); // each layer is described once per sample
      const hits = points.map(([x, y]) => {
        const layer = check.layerAt(document, x, y);
        if (!layer) return null;
        if (!candidates.has(layer)) candidates.set(layer, check.isCoverCandidate(check.describe(layer, window)));
        return candidates.get(layer) ? keyOf(layer) : null;
      });
      const lockedNow = check.isLockedNow(document, window);
      // Modals are looked for only when one could change the verdict.
      const visibleModal = baselineScrollable === true && lockedNow && check.hasVisibleModal(document);
      return {
        readyState: document.readyState,
        cover: check.coverVerdict({ hits, snapshotKeys }),
        locked: check.lockVerdict({ baselineScrollable, lockedNow, visibleModal }),
      };
    } catch (_) {
      return op === 'snapshot' ? { ok: false } : { readyState: document.readyState, cover: { covered: false, layerKey: null }, locked: false };
    }
  }

  function isTextField(el) {
    if (el instanceof HTMLTextAreaElement) return true;
    if (el instanceof HTMLInputElement) return TEXT_INPUT_TYPES.has(el.type);
    return el instanceof HTMLElement && el.isContentEditable;
  }

  // Trusted edits of text fields, including inside open shadow roots. Values are never read.
  window.addEventListener('input', (event) => {
    if (inputSeen || !event.isTrusted) return;
    if (isTextField(event.composedPath()[0] || event.target)) inputSeen = true;
  }, true);

  // Answers at once and never holds a message channel open.
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message) return;
    if (message.type === 'GET_INPUT_STATE') sendResponse({ inputSeen });
    if (message.type === 'GET_PAGE_STATE' && (message.op === 'snapshot' || message.op === 'sample')) sendResponse(pageState(message.op));
  });

  document.addEventListener('prerenderingchange', () => {
    send({ type: 'PAGE_EVENT', kind: 'prerender-activated' });
  }, { once: true });

  window.addEventListener('pageshow', (event) => {
    if (event.persisted) send({ type: 'PAGE_EVENT', kind: 'pageshow-persisted' });
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      baselineScrollable = isScrollable();
      send({ type: 'CONTENT_READY', legacyTraces: hasLegacyTraces() });
    }, { once: true });
  } else {
    send({ type: 'CONTENT_READY', legacyTraces: hasLegacyTraces() });
  }
})();
