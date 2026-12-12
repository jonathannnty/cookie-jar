'use strict';

// What the popup's status area shows, from the worker's status (spec 5.1): one reason, at
// most two buttons, at most one note, and whether More shows. Pure: popup.js draws it.
const CookieJarStatusView = (() => {
  const S = CookieJarStatus;
  const MAX_BUTTONS = 2;
  // Never a button in the popup: Something broken? is its own link, and Clear and reload
  // signs people out, so it waits for its warning in the This site view.
  const NEVER_BUTTONS = new Set(['something-broken', 'clear-and-reload']);

  // status: the worker's reply. opts: {keptPaused: Set of reasons whose Keep paused was
  // clicked, handles(action): can this page run it, now}.
  function forPopup(status, { keptPaused, handles, now }) {
    const site = status.site;
    const shown = status.reasons.filter((r) => !S.SETTINGS_REASONS.has(r.reason));
    const first = shown[0];
    const reason = first ? first.reason : 'active';
    const ctx = { incognito: status.incognito, until: first ? first.until : null, now };

    // The reason's actions this page can run; a clicked Keep paused is gone.
    const offered = status.actions
      .filter((a) => a.reason === reason && a.action !== 'something-broken' && handles(a.action)
        && !(a.action === 'keep-paused' && keptPaused.has(reason)))
      .map((a) => a.action);
    const actions = offered.filter((a) => !NEVER_BUTTONS.has(a));
    actions.sort((a, b) => (b === 'keep-paused') - (a === 'keep-paused'));
    const buttons = actions.slice(0, MAX_BUTTONS);

    const withText = status.notes.filter((n) => S.noteText(n));
    const note = withText.length
      ? { note: withText[0], text: S.popupNoteText(withText[0]), fullText: S.noteText(withText[0]) }
      : null;

    return {
      mode: status.mode,
      reason,
      text: S.popupText(reason, { ...ctx, site: S.shortSite(site) }),
      fullText: S.popupText(reason, { ...ctx, site }),
      actions: buttons,
      note,
      more: shown.length > 1 || offered.length > buttons.length || withText.length > 1,
    };
  }

  return { forPopup };
})();
