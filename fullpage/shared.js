'use strict';

// The helpers every full page script uses, top-level so each script loaded after this one
// sees them: make, redrawKeepingFocus, showMessage, NOT_SAVED, showSaved and SAVED_MS,
// download, placePart and MATCH_CLASSES.

// An element with the given properties (className, textContent, ...) and children.
// Stored strings reach the page only this way, as text.
function make(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

// Redraws a list, then puts keyboard focus back where it was in it: on the same site's same
// button (data-site and data-action), or, when that button has gone, on the list's heading.
// Focus outside the list is left alone.
function redrawKeepingFocus(list, heading, redraw) {
  const focused = document.activeElement;
  const was = list && focused && list.contains(focused) ? { site: focused.dataset?.site, action: focused.dataset?.action } : null;
  redraw();
  if (!was || list.contains(document.activeElement)) return;
  const same = [...list.querySelectorAll('button[data-action]')].find((b) => b.dataset.site === was.site && b.dataset.action === was.action);
  (same || heading)?.focus();
}

// The inline message with this id (an alert under its input or switches); '' hides it.
function showMessage(id, message) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = message;
  el.hidden = !message;
}

// What the page says when a change could not be stored.
const NOT_SAVED = 'The change was not saved. Try again.';

// How long "Saved" shows beside a control after its change is stored.
const SAVED_MS = 3000;
// Each status element's timer that clears its "Saved".
const savedTimers = new WeakMap();

// Says beside a control how its change went (status: its role="status" element, so it is
// announced politely): ok, "Saved", gone after SAVED_MS unless something else shows by
// then; not ok, NOT_SAVED in red (.failed), kept until the next change of that control.
function showSaved(status, ok) {
  if (!status) return;
  clearTimeout(savedTimers.get(status));
  const text = ok ? 'Saved' : NOT_SAVED;
  status.textContent = text;
  status.classList.toggle('failed', !ok);
  if (!ok) return;
  savedTimers.set(status, setTimeout(() => {
    if (status.textContent === text) status.textContent = '';
  }, SAVED_MS));
}

// The classes of the stored cookies a pattern would delete, as Extra rules (extra-rules.js)
// and an import's preview (backup.js) list them (CookieJarSettingsFileUI.matchesOf).
const MATCH_CLASSES = { matches: 'fp-preview-matches', matchesList: 'fp-preview-list' };

// Saves blob as a file named name: a click on a link to it, which is then let go.
function download(name, blob) {
  const url = URL.createObjectURL(blob);
  make('a', { href: url, download: name }).click();
  URL.revokeObjectURL(url);
}

// What each scroller holds in place (placePart): its release, so a later choice replaces it.
const placedParts = new WeakMap();
// The person's own scrolling in a scroller: each of these ends a hold, but a press on a
// control in it, or a control's own Space or Enter, does not: it scrolls nothing, and the
// scroll anchoring that follows when the control changes sizes above it is not the person's.
// Space on a link does end it: a link is not pressed by Space, which scrolls. Focus coming
// into the scroller from outside it (Tab from the list) ends it too, since what takes focus
// is brought into view; but not focus the page moves itself, to a heading (tabindex="-1",
// which only the page focuses), nor the focus a press on a control brings (placePart).
const OWN_SCROLLING = ['wheel', 'touchmove', 'pointerdown', 'keydown', 'focusin'];
const CONTROL = 'input, button, select, textarea, a[href], label';
function scrollsItself(event, scroller) {
  if (event.type === 'pointerdown') return event.target === scroller || event.button === 1 || !event.target.closest?.(CONTROL);
  if (event.type === 'keydown') {
    if (event.key === ' ' && event.target.closest?.('a[href]')) return true;
    return !([' ', 'Enter'].includes(event.key) && event.target.closest?.(CONTROL));
  }
  if (event.type === 'focusin') return event.relatedTarget instanceof Node && !scroller.contains(event.relatedTarget) && !event.target.matches?.('[tabindex="-1"]');
  return true;
}

// Scrolls part as near the top of scroller as it can go (the browser stops at the end), and
// keeps it there while sizes in scroller change (fonts arriving, rows drawn), until the
// person scrolls scroller themselves; held() says whether it still holds. A later
// placePart on the same scroller replaces this one.
function placePart(scroller, part) {
  placedParts.get(scroller)?.();
  let holding = true;
  const place = () => {
    const top = scroller.scrollTop + part.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    scroller.scrollTo({ top, behavior: 'instant' });
  };
  const observer = new ResizeObserver(() => { if (holding) place(); });
  // A press on a control just now: the focus it brings is the press's, not the person's
  // moving in (it comes in the same task as the pointerdown).
  let pressing = false;
  function release(event) {
    if (event?.type === 'focusin' && pressing) return;
    if (event && !scrollsItself(event, scroller)) {
      if (event.type === 'pointerdown') {
        pressing = true;
        setTimeout(() => { pressing = false; });
      }
      return;
    }
    holding = false;
    observer.disconnect();
    for (const type of OWN_SCROLLING) scroller.removeEventListener(type, release);
    if (placedParts.get(scroller) === release) placedParts.delete(scroller);
  }
  observer.observe(scroller);
  for (const child of scroller.children) observer.observe(child);
  for (const type of OWN_SCROLLING) scroller.addEventListener(type, release, { passive: true });
  placedParts.set(scroller, release);
  place();
  return { held: () => holding };
}
