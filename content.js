// Cookie Jar's page script. It reads the page and reports to the service worker;
// it never writes to the page (test/lint-content.test.js holds it to that).
// - CONTENT_READY {legacyTraces}: once per frame, when the document is parsed.
// - PAGE_EVENT {kind}: 'prerender-activated' and 'pageshow-persisted'.
// - With utils/login-signals.js, injected before this file, by field name only, never a value,
//   and from the top frame only (the worker counts no sub-frame's sign-in signal, PC23):
//   LOGIN_SUBMIT {activated, authFields}: a person's submit, Enter or button press in a form
//   or box with a credential field, or a submitted form with auth fields; with the person's
//   activation at most once a second, and without it at most once in 10 s.
//   AUTH_FORM {fields, actionSite}: a form with auth fields, once per form and for at most 8
//   forms per document, found by the forms scan when the document is parsed, or as it is
//   sent (submit, formdata).
//   POPUP_EVIDENCE {kind} (once per document per kind): 'auth-field' when a credential field
//   is found, 'activation' at the first trusted pointerdown or keydown.
// - With utils/live-detect.js, injected before this file:
//   LIVE_STATE {active, kinds, display}: the frame's live session (fullscreen, pointer lock,
//   a Document Picture-in-Picture window, a call's media, a frame granted a call's
//   features), 500 ms after a scan finds it changed, and every 10 s from a new scan while it
//   is active. A burst of live signals' events is scanned once, 100 ms after its first.
// - GET_INPUT_STATE -> {inputSeen, focusInChildFrame}: has the person typed into a text
//   field here, and is focus in a child frame?
// - GET_PAGE_STATE {op} (top frame), with utils/page-check.js, injected before this file:
//   'snapshot' -> {ok}: keeps every layer at the 5 sample points (under the topmost
//   element too), and the length of the page's text (beforeChars), as a banner is found;
//   'sample' {measureText} -> {readyState, cover, locked, blank}: is the page covered by one
//   of those layers, or locked when it could scroll at DOMContentLoaded? blank (PC15):
//   {rootHits}, the points of the 5 that hit html or body; with measureText, once the page
//   is complete and 4 of them do, also {beforeChars, afterChars}, the text's length then and now.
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
  // The length of the page's text when the last snapshot was taken (textChars), or null.
  let beforeChars = null;

  // A send fails while the background has no handler for the type, and throws
  // once the extension is reloaded and this script is orphaned. Both are fine.
  function send(message) {
    try {
      chrome.runtime.sendMessage(message).catch(() => {});
    } catch (_) {
      // Orphaned: there is no one to tell.
    }
  }

  // Runs a reader; one that throws (a page it does not expect) gives undefined.
  function guarded(read) {
    try {
      return read();
    } catch (_) {
      return undefined;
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
  // sample points (layersAt), and the length of the page's text, read once; 'sample'
  // checks the topmost one at each point (layerAt) against them, the page against the
  // baseline, and counts the points that hit html or body (rootHitsAt). Only then, and only
  // for a sample asked to measure the text (sample A), on a complete page, after a snapshot
  // that read it, with 4 of the 5 points on html or body (blankVerdict's least), does it
  // read the text again: at most once in a check.
  // When it cannot answer (the checks did not load, or a reader threw): no snapshot is
  // kept, and the page is neither covered nor locked, nor blank.
  function pageState(op, measureText) {
    const check = globalThis.CookieJarPageCheck;
    try {
      const points = check.samplePoints(window.innerWidth, window.innerHeight);
      if (op === 'snapshot') {
        snapshotKeys = new Set(); // until it is complete: one that fails keeps nothing
        beforeChars = null;
        const keys = new Set();
        for (const [x, y] of points) {
          for (const layer of check.layersAt(document, x, y)) keys.add(keyOf(layer));
        }
        snapshotKeys = keys;
        const chars = guarded(() => check.textChars(document));
        beforeChars = Number.isFinite(chars) ? chars : null;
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
      const rootHits = check.rootHitsAt(document, points);
      const measure = measureText === true && document.readyState === 'complete' && beforeChars !== null && rootHits >= 4;
      const afterChars = measure ? guarded(() => check.textChars(document)) : null;
      return {
        readyState: document.readyState,
        cover: check.coverVerdict({ hits, snapshotKeys }),
        locked: check.lockVerdict({ baselineScrollable, lockedNow, visibleModal }),
        blank: measure ? { rootHits, beforeChars, afterChars: Number.isFinite(afterChars) ? afterChars : null } : { rootHits },
      };
    } catch (_) {
      if (op === 'snapshot') return { ok: false };
      return { readyState: document.readyState, cover: { covered: false, layerKey: null }, locked: false, blank: { rootHits: 0 } };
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

  // ── Live-session signals (CookieJarLive) ───────────────────────────────────
  // The frame is scanned at start, 100 ms after a burst of live signals' events, 1, 5 and
  // 15 s after a person's click, or their Enter or Space outside a field or an editor (PC11),
  // and every 10 s while it is live: a call starts a moment after its "Join" button, and
  // typing starts no scan. No observer runs.
  const live = globalThis.CookieJarLive;
  // LIVE_STATE goes this long after the state last changed, then every 10 s while it is
  // active, each time from a new scan: a heartbeat that notices a signal ending with no
  // event, and whose end the worker notices.
  const LIVE_DEBOUNCE_MS = 500;
  const LIVE_HEARTBEAT_MS = 10 * 1000;
  const RESCAN_AFTER_MS = [1000, 5000, 15000];
  // Events come in bursts (a video's play and playing together, from every media element in
  // the frame, an ad's too): their scan runs once, this long after the burst's first event,
  // outside the page's own event dispatch. LIVE_STATE waits 500 ms after a change anyway.
  const EVENT_SCAN_DELAY_MS = 100;
  const MEDIA_EVENTS = ['play', 'playing', 'pause', 'ended', 'emptied'];
  const NOT_LIVE = { active: false, kinds: [], display: false };
  let liveFound = NOT_LIVE; // what the last scan found
  let liveSent = NOT_LIVE; // what LIVE_STATE last said
  let reportTimer = null;
  let heartbeatTimer = null;
  let rescanTimers = [];
  let eventScanTimer = null;
  // The Document Picture-in-Picture window open from this frame, until its pagehide.
  let pipWindow = null;

  const sameLive = (a, b) => a.active === b.active && a.display === b.display && a.kinds.join() === b.kinds.join();

  // A playing element's live tracks, as CookieJarLive.state reads them: each one's kind, the
  // element's rendered size, and whether the track can be heard.
  function tracksOf(el) {
    const stream = el.srcObject;
    if (!stream || typeof stream.getTracks !== 'function' || el.paused) return [];
    const tracks = [];
    let box = null;
    for (const track of stream.getTracks()) {
      const kind = live.trackKind(track);
      if (!kind) continue;
      box = box || el.getBoundingClientRect();
      tracks.push({ kind, width: box.width, height: box.height, audible: track.kind === 'audio' && !el.muted && el.volume > 0 });
    }
    return tracks;
  }

  // The frame's live state now. A media element or a frame that throws (one it does not
  // expect) counts for nothing.
  function liveNow() {
    const found = live.liveElementsIn(document);
    const media = found.media.flatMap((el) => guarded(() => tracksOf(el)) || []);
    const frameAllow = found.frames.some((frame) => guarded(() => live.allowGrants(frame.getAttribute('allow'))) === true);
    return live.state({
      fullscreen: Boolean(document.fullscreenElement),
      pointerLock: Boolean(document.pointerLockElement),
      pip: pipWindow !== null,
      media,
      frameAllow,
      hasBeenActive: Boolean(navigator.userActivation && navigator.userActivation.hasBeenActive),
    });
  }

  // A scan: a state other than the last scan's restarts LIVE_STATE's wait.
  function liveScan() {
    const found = guarded(liveNow);
    if (!found || sameLive(found, liveFound)) return;
    liveFound = found;
    clearTimeout(reportTimer);
    reportTimer = setTimeout(reportLive, LIVE_DEBOUNCE_MS);
  }

  // LIVE_STATE, unless the state is back to what it last said.
  function reportLive() {
    reportTimer = null;
    if (!sameLive(liveFound, liveSent)) sendLive(liveFound);
  }

  // LIVE_STATE with this state; while it is active, the heartbeat follows in 10 s.
  function sendLive(found) {
    liveSent = found;
    clearTimeout(heartbeatTimer);
    heartbeatTimer = found.active ? setTimeout(heartbeat, LIVE_HEARTBEAT_MS) : null;
    send({ type: 'LIVE_STATE', active: found.active, kinds: found.kinds, display: found.display });
  }

  // The heartbeat's tick: a scan, and LIVE_STATE at once with what it finds (a report still
  // waiting then has nothing new to say). A frame no longer live says so, and its heartbeat
  // stops, so a signal that ends with no event (a video the page took out) is noticed (A5).
  // A scan that fails changes nothing, as at any scan.
  function heartbeat() {
    liveFound = guarded(liveNow) || liveFound;
    sendLive(liveFound);
  }

  // The scan after a live signal's event: one for the burst it starts, unless one is waiting.
  function scanAfterEvent() {
    if (eventScanTimer !== null) return;
    eventScanTimer = setTimeout(() => {
      eventScanTimer = null;
      liveScan();
    }, EVENT_SCAN_DELAY_MS);
  }

  // The rescans after a person's activation, in place of any still to come (PC11).
  function rescanSoon() {
    if (!live) return;
    for (const timer of rescanTimers) clearTimeout(timer);
    rescanTimers = RESCAN_AFTER_MS.map((ms) => setTimeout(liveScan, ms));
  }

  // The input types that are buttons: Enter or Space on one presses, checks or opens it, as
  // on a <button>. Every other input takes text.
  const BUTTON_INPUT_TYPES = new Set(['button', 'submit', 'reset', 'image', 'checkbox', 'radio', 'file', 'color', 'range']);

  // An input that takes text, or a select: Enter or Space there types or picks. Text areas
  // and code editors are CookieJarLoginSignals.enterAddsLine's.
  function isFormField(el) {
    if (!el) return false;
    if (el.localName === 'select') return true;
    return el.localName === 'input' && !BUTTON_INPUT_TYPES.has(el.type);
  }

  // Follows a Document Picture-in-Picture window until its pagehide.
  function followPip(win) {
    if (!win || win === pipWindow) return;
    pipWindow = win;
    win.addEventListener('pagehide', (event) => {
      if (!event.isTrusted || pipWindow !== win) return;
      pipWindow = null;
      scanAfterEvent();
    });
  }

  // Each signal's event rescans, once per burst; media events are caught on their way down
  // to the element. A person's Enter or Space starts the rescans from the sign-in signals'
  // keydown listener.
  if (live) {
    const onSignal = (event) => {
      if (event.isTrusted) scanAfterEvent();
    };
    document.addEventListener('fullscreenchange', onSignal, true);
    document.addEventListener('pointerlockchange', onSignal, true);
    for (const type of MEDIA_EVENTS) window.addEventListener(type, onSignal, true);
    window.addEventListener('pointerdown', (event) => {
      if (event.isTrusted) rescanSoon();
    }, true);
    const pip = globalThis.documentPictureInPicture;
    if (pip) {
      guarded(() => followPip(pip.window));
      pip.addEventListener('enter', (event) => {
        if (!event.isTrusted) return;
        followPip(event.window);
        scanAfterEvent();
      });
    }
  }

  // ── Sign-in signals (CookieJarLoginSignals) ────────────────────────────────
  const signals = globalThis.CookieJarLoginSignals;
  // Sign-in signals go from the top frame only: the worker drops a sub-frame's (PC23), after
  // its turn on the writer every module's change waits on.
  const topFrame = window.top === window;
  const reportedForms = new WeakSet(); // the forms AUTH_FORM has gone for
  // AUTH_FORM goes for this many forms of a document at most. Each one takes a turn on the
  // worker's one writer, and new FormData(form) fires formdata with no activation, so a page
  // making form after form could otherwise hold up cookie deletion everywhere. The worker
  // keeps only a tab's latest AUTH_FORM, so a real page loses nothing.
  const MAX_AUTH_FORMS = 8;
  let authFormsSent = 0;
  const evidenceSent = new Set(); // the POPUP_EVIDENCE kinds sent from this document
  // performance.now() when LOGIN_SUBMIT last went, with the person's activation and without.
  const lastLoginAt = { activated: null, unactivated: null };

  function evidence(kind) {
    if (!topFrame || evidenceSent.has(kind)) return;
    evidenceSent.add(kind);
    send({ type: 'POPUP_EVIDENCE', kind });
  }

  // AUTH_FORM for a form whose fields have these names, once, from the top frame, while the
  // document's allowance lasts. A form with no auth field costs nothing more: its action URL
  // is not read.
  function reportForm(form, names) {
    if (!topFrame || authFormsSent >= MAX_AUTH_FORMS || reportedForms.has(form) || !signals.authFormFieldsOf(names).length) return;
    const message = signals.authFormMessage(names, signals.actionUrlOf(form, document));
    reportedForms.add(form);
    authFormsSent += 1;
    send(message);
  }

  const activated = () => Boolean(navigator.userActivation && navigator.userActivation.isActive);

  // LOGIN_SUBMIT from the top frame, unless the clock of its kind holds it back (signals.due):
  // with the person's activation it goes at most once a second, without it at most once in 10 s.
  function sendLogin(message) {
    if (!topFrame) return;
    const kind = message.activated ? 'activated' : 'unactivated';
    const now = performance.now();
    if (!signals.due(lastLoginAt[kind], now, message.activated)) return;
    lastLoginAt[kind] = now;
    send(message);
  }

  // A person's Enter or button press, with the event's composedPath(): LOGIN_SUBMIT when its
  // form, or the box around it, holds a credential field, with their activation. Auth
  // fields alone count only when a form is submitted: a checkout form has code and state.
  function pressAt(path) {
    const container = signals.containerOf(path);
    if (!container || !signals.hasCredential(container)) return;
    evidence('auth-field');
    if (activated()) sendLogin(signals.loginMessage(true, signals.namesIn(container)));
  }

  // A submitted form, whose fields have these names: LOGIN_SUBMIT with a credential field
  // and the person's activation, or with auth fields. One that cannot count (a script's
  // requestSubmit() on a page with a password) sends nothing, and uses up no clock.
  function submitted(form, names) {
    const credential = signals.hasCredential(form);
    if (credential) evidence('auth-field');
    const message = signals.loginMessage(activated(), names);
    if ((credential && message.activated) || message.authFields.length) sendLogin(message);
  }

  // One scan of document.forms, in the top frame: AUTH_FORM for each with auth fields, and a
  // credential field is popup evidence. A sub-frame has neither to send, so it reads nothing.
  // The forms' walks share one allowance (2,000 elements, 500 fields), and the scan stops
  // when it is spent. A form that throws (a field named getAttribute stands in for the form's
  // method) is passed over.
  function scanForms() {
    if (!topFrame) return;
    const budget = signals.allowance();
    guarded(() => {
      for (const form of document.forms) {
        if (signals.spent(budget)) return;
        guarded(() => {
          reportForm(form, signals.namesIn(form, budget));
          if (!evidenceSent.has('auth-field') && signals.hasCredential(form, budget)) evidence('auth-field');
        });
      }
    });
  }

  // Capture-phase listeners; each costs nothing but a check of the event where it cannot
  // be a sign-in. A key other than Enter or Space (or one held down, or ending an IME
  // composition) reads nothing of the page. Enter or Space in a text area or a code editor
  // types there, so it stops at that check too (enterAddsLine). Enter or Space anywhere
  // but an input that takes text or a select starts the live rescans, as a click does, and
  // Enter may be a sign-in. submit and formdata are not composed: a form inside a shadow
  // root is seen only through a click or Enter in it.
  if (signals) {
    window.addEventListener('keydown', (event) => {
      if (!event.isTrusted) return;
      evidence('activation');
      const enter = event.key === 'Enter';
      if ((!enter && event.key !== ' ') || event.repeat || event.isComposing) return;
      guarded(() => {
        const path = event.composedPath();
        if (signals.enterAddsLine(path[0])) return;
        if (!isFormField(path[0])) rescanSoon();
        if (enter) pressAt(path);
      });
    }, true);
    window.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      guarded(() => {
        const path = event.composedPath();
        if (signals.pressesButton(path)) pressAt(path);
      });
    }, true);
    // AUTH_FORM and LOGIN_SUBMIT each behind a guard of its own: a throw in one costs the
    // other nothing.
    window.addEventListener('submit', (event) => {
      if (!event.isTrusted) return;
      const form = event.target;
      const names = guarded(() => signals.namesIn(form));
      if (!names) return;
      guarded(() => reportForm(form, names));
      guarded(() => submitted(form, names));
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
    if (message.type === 'GET_PAGE_STATE' && (message.op === 'snapshot' || message.op === 'sample')) sendResponse(pageState(message.op, message.measureText));
  });

  document.addEventListener('prerenderingchange', () => {
    send({ type: 'PAGE_EVENT', kind: 'prerender-activated' });
  }, { once: true });

  window.addEventListener('pageshow', (event) => {
    if (event.persisted) send({ type: 'PAGE_EVENT', kind: 'pageshow-persisted' });
  });

  // The report, then the forms scan and the live scan: at DOMContentLoaded, or at once when
  // the document has been parsed already (a re-injection, perhaps into a call or a page
  // in fullscreen).
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      baselineScrollable = isScrollable();
      send({ type: 'CONTENT_READY', legacyTraces: hasLegacyTraces() });
      if (signals) scanForms();
      if (live) liveScan();
    }, { once: true });
  } else {
    send({ type: 'CONTENT_READY', legacyTraces: hasLegacyTraces() });
    if (signals) scanForms();
    if (live) liveScan();
  }
})();
