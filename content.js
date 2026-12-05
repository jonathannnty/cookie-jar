// Cookie Jar's page script. It reads the page and reports to the service worker;
// it never writes to the page (test/lint-content.test.js holds it to that).
// - CONTENT_READY {legacyTraces}: once per frame, when the document is parsed.
// - PAGE_EVENT {kind}: 'prerender-activated' and 'pageshow-persisted'.
// - GET_INPUT_STATE -> {inputSeen}: has the person typed into a text field here?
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

  // html and body neither hide nor clip vertical overflow, and body is not fixed.
  function isScrollable() {
    const body = document.body;
    if (!body) return null;
    const locks = (el) => ['hidden', 'clip'].includes(getComputedStyle(el).overflowY);
    return !locks(document.documentElement) && !locks(body) && getComputedStyle(body).position !== 'fixed';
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
    if (message && message.type === 'GET_INPUT_STATE') sendResponse({ inputSeen });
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
