// Cookie Jar's page script. It reads the page and reports to the service worker;
// it never writes to the page (test/lint-content.test.js holds it to that).
// - CONTENT_READY {legacyTraces}: once per frame, when the document is parsed.
// - PAGE_EVENT {kind}: 'prerender-activated' and 'pageshow-persisted'.
// - With utils/login-signals.js, injected before this file, by field name only, never a value:
//   LOGIN_SUBMIT {activated, authFields}: a person's submit, Enter or button press in a form
//   or box with a credential field, or a submitted form with auth fields; at most once per 10 s.
//   AUTH_FORM {fields, actionSite}: a form with auth fields, once per form, found by the
//   forms scan when the document is parsed, or as it is sent (submit, formdata).
//   POPUP_EVIDENCE {kind} (top frame, once per document per kind): 'auth-field' when a
//   credential field is found, 'activation' at the first trusted pointerdown or keydown.
// - GET_INPUT_STATE -> {inputSeen, focusInChildFrame}: has the person typed into a text
//   field here, and is focus in a child frame?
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

  // ── Sign-in signals (CookieJarLoginSignals) ────────────────────────────────
  const signals = globalThis.CookieJarLoginSignals;
  const topFrame = window.top === window;
  const reportedForms = new WeakSet(); // the forms AUTH_FORM has gone for
  const evidenceSent = new Set(); // the POPUP_EVIDENCE kinds sent from this document
  let lastLoginAt = null; // performance.now() when LOGIN_SUBMIT last went

  // Runs a reader; one that throws (a page it does not expect) gives undefined.
  function guarded(read) {
    try {
      return read();
    } catch (_) {
      return undefined;
    }
  }

  function evidence(kind) {
    if (!topFrame || evidenceSent.has(kind)) return;
    evidenceSent.add(kind);
    send({ type: 'POPUP_EVIDENCE', kind });
  }

  function reportForm(form, names) {
    if (reportedForms.has(form)) return;
    const message = signals.authFormMessage(names, signals.actionUrlOf(form, document));
    if (!message) return;
    reportedForms.add(form);
    send(message);
  }

  // A sign-in attempt in container (a form, or an element with a credential field in it),
  // whose fields have these names. LOGIN_SUBMIT goes only when it can count: with the
  // person's activation and a credential field, or with auth fields. One that cannot (a
  // script's requestSubmit() on a page with a password) does not use up the 10 s.
  function attempt(container, names) {
    const credential = signals.hasCredential(container);
    if (credential) evidence('auth-field');
    const message = signals.loginMessage(Boolean(navigator.userActivation && navigator.userActivation.isActive), names);
    if (!(credential && message.activated) && !message.authFields.length) return;
    const now = performance.now();
    if (!signals.due(lastLoginAt, now)) return;
    lastLoginAt = now;
    send(message);
  }

  // A person's Enter or button press, with the event's composedPath(): its form, or the box
  // around it with a credential field.
  function attemptAt(path) {
    const container = signals.containerOf(path);
    if (container) attempt(container, signals.namesIn(container));
  }

  // One scan of document.forms: AUTH_FORM for each with auth fields, and in a top frame,
  // a credential field is popup evidence.
  function scanForms() {
    guarded(() => {
      for (const form of document.forms) {
        reportForm(form, signals.namesIn(form));
        if (topFrame && !evidenceSent.has('auth-field') && signals.hasCredential(form)) evidence('auth-field');
      }
    });
  }

  // Capture-phase listeners; each costs nothing but a check of the event where it cannot
  // be a sign-in. A key other than Enter (or Enter held down, or ending an IME
  // composition) reads nothing of the page, and Enter in a text area or a contenteditable
  // element (a code editor) adds a line, so it stops there too.
  if (signals) {
    window.addEventListener('keydown', (event) => {
      if (!event.isTrusted) return;
      evidence('activation');
      if (event.key !== 'Enter' || event.repeat || event.isComposing) return;
      guarded(() => {
        const path = event.composedPath();
        if (!signals.enterAddsLine(path[0])) attemptAt(path);
      });
    }, true);
    window.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      guarded(() => {
        const path = event.composedPath();
        if (signals.pressesButton(path)) attemptAt(path);
      });
    }, true);
    window.addEventListener('submit', (event) => {
      if (!event.isTrusted) return;
      guarded(() => {
        const names = signals.namesIn(event.target);
        reportForm(event.target, names);
        attempt(event.target, names);
      });
    }, true);
    // formdata also fires for form.submit(), which fires no submit event.
    window.addEventListener('formdata', (event) => {
      if (!event.isTrusted || reportedForms.has(event.target)) return;
      guarded(() => reportForm(event.target, signals.entryNames(event.formData)));
    }, true);
    if (topFrame) {
      window.addEventListener('pointerdown', (event) => {
        if (event.isTrusted) evidence('activation');
      }, true);
    }
  }

  // Answers at once and never holds a message channel open.
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message) return;
    if (message.type === 'GET_INPUT_STATE') {
      sendResponse({ inputSeen, focusInChildFrame: Boolean(signals && guarded(() => signals.focusInChildFrame(document))) });
    }
    if (message.type === 'GET_PAGE_STATE' && (message.op === 'snapshot' || message.op === 'sample')) sendResponse(pageState(message.op));
  });

  document.addEventListener('prerenderingchange', () => {
    send({ type: 'PAGE_EVENT', kind: 'prerender-activated' });
  }, { once: true });

  window.addEventListener('pageshow', (event) => {
    if (event.persisted) send({ type: 'PAGE_EVENT', kind: 'pageshow-persisted' });
  });

  // The report, then the forms scan: at DOMContentLoaded, or at once when the document has
  // been parsed already (a re-injection).
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      baselineScrollable = isScrollable();
      send({ type: 'CONTENT_READY', legacyTraces: hasLegacyTraces() });
      if (signals) scanForms();
    }, { once: true });
  } else {
    send({ type: 'CONTENT_READY', legacyTraces: hasLegacyTraces() });
    if (signals) scanForms();
  }
})();
