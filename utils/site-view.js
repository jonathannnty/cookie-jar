'use strict';

// Global namespace for MV3 compatibility (<script src>)
// Draws the This site view (spec 5.4) from CookieJarStatusView.forSite's model: the reasons,
// top first, each a line of its full words with all its buttons; then, when there are any,
// "Your settings" and its lines, each with Turn on; then the notes, each with its button if
// it has one. The full page's This site card draws it, and the popup's This site sheet.
// Every string is set as text (story H11).
const CookieJarSiteView = (() => {
  // What each container shows, as JSON. A model that has not changed redraws nothing, so
  // focus, and what a screen reader is reading, stay where they are.
  const shown = new WeakMap();

  // A list of lines (ul.site-lines), or nothing when there are none. lines: [{key, reason,
  // text, actions}]; each line's text, then its buttons, each described by that text.
  function list(className, lines, { prefix, count, onAction, buttonClass }) {
    if (!lines.length) return [];
    const ul = document.createElement('ul');
    ul.className = className;
    for (const { key, reason, text, actions } of lines) {
      const li = document.createElement('li');
      li.className = 'site-line';
      if (reason) li.dataset.reason = reason;
      const words = document.createElement('span');
      words.className = 'site-text';
      words.id = `${prefix}-line-${count.next++}`;
      words.textContent = text;
      li.append(words);
      for (const { action, label } of actions) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = `${buttonClass} site-action`;
        button.dataset.key = `${key}:${action}`;
        button.setAttribute('aria-describedby', words.id);
        button.textContent = label;
        button.addEventListener('click', () => onAction(action, reason));
        li.append(button);
      }
      ul.append(li);
    }
    return [ul];
  }

  // container: where the view goes; its id prefixes the lines' ids. model: forSite's
  // {site, reasons, settings, notes}. onAction(action, reason): a button's click (a note's
  // button has no reason). buttonClass: the page's class for these buttons. heading: where
  // focus goes when the button it was on has gone. After a redraw, focus that was on one
  // of the view's buttons is on the button with the same key (data-key: the line's reason,
  // or note-<n>, and the action), else on heading.
  function render(container, model, { onAction, buttonClass, heading }) {
    const drawn = JSON.stringify(model);
    if (shown.get(container) === drawn) return;
    shown.set(container, drawn);
    const active = document.activeElement;
    const focused = active && container.contains(active) ? active.dataset.key : undefined;

    const opts = { prefix: container.id || 'site-view', count: { next: 0 }, onAction, buttonClass };
    const parts = list('site-lines', model.reasons.map((r) => ({ key: r.reason, reason: r.reason, text: r.text, actions: r.actions })), opts);
    if (model.settings.length) {
      const subheading = document.createElement('h3');
      subheading.className = 'site-subheading';
      subheading.textContent = 'Your settings';
      parts.push(subheading, ...list('site-lines site-settings',
        model.settings.map((s) => ({ key: s.reason, reason: s.reason, text: s.text, actions: [s.action] })), opts));
    }
    parts.push(...list('site-lines site-notes',
      model.notes.map((note, i) => ({ key: `note-${i}`, reason: undefined, text: note.text, actions: note.action ? [note.action] : [] })), opts));
    container.replaceChildren(...parts);

    if (focused === undefined) return;
    const same = [...container.querySelectorAll('[data-key]')].find((el) => el.dataset.key === focused);
    (same || heading)?.focus();
  }

  return { render };
})();
