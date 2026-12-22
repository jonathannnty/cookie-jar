'use strict';

// The helpers every full page script uses, top-level so each script loaded after this one
// sees them: make, redrawKeepingFocus, showMessage, NOT_SAVED and download.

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

// Saves blob as a file named name: a click on a link to it, which is then let go.
function download(name, blob) {
  const url = URL.createObjectURL(blob);
  make('a', { href: url, download: name }).click();
  URL.revokeObjectURL(url);
}
