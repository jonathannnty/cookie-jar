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

  const SETTINGS_LINES = {
    'banners-off-by-you': { text: 'Banners left to you on all sites', action: 'banners-on' },
    'cookies-off-by-you': { text: 'Trackers are not deleted on any site (your settings)', action: 'turn-on' },
  };
  // Never in the full page's reason rows either: Keep paused is the popup's, and Something
  // broken? is its own link.
  const NOT_IN_ROWS = new Set(['keep-paused', 'something-broken']);

  // What the full page's This site view lists (spec 5.4): every reason in its full words with
  // all its buttons, the settings lines, and every note. status: the worker's reply, or null
  // when there is none. settingsReasons: CookieJarPolicy.settingsReasons(prefs). opts:
  // {handles(action): can this page run it, now, now}.
  function forSite(status, settingsReasons, { handles, now }) {
    const button = (action) => ({ action, label: S.actionLabel(action) });
    const settings = settingsReasons.filter((r) => SETTINGS_LINES[r]).map((reason) => ({
      reason, text: SETTINGS_LINES[reason].text, action: button(SETTINGS_LINES[reason].action),
    }));
    if (!status) return { site: null, reasons: [], settings, notes: [] };

    const shown = status.reasons.filter((r) => !S.SETTINGS_REASONS.has(r.reason));
    const offered = [];
    const reasons = shown.map((r) => {
      const actions = status.actions
        .filter((a) => a.reason === r.reason && !NOT_IN_ROWS.has(a.action) && handles(a.action)
          // A button that would do what one on a row above does shows only there.
          && !offered.some((o) => o.action === a.action && S.remainingAfter(o, [r]).length === 0))
        .map((a) => a.action);
      offered.push(...actions.map((action) => ({ reason: r.reason, action })));
      return {
        reason: r.reason,
        text: S.text(r.reason, { site: status.site, incognito: status.incognito, others: shown.length > 1, until: r.until, now }),
        actions: actions.map(button),
      };
    });

    const notes = status.notes.filter((n) => S.noteText(n)).map((n) => ({
      text: S.noteText(n),
      action: n.kind === 'answered' && handles('choose-again') ? button('choose-again') : null,
    }));

    return {
      site: status.site,
      reasons: reasons.length ? reasons : [{ reason: 'active', text: 'Active here', actions: [] }],
      settings,
      notes,
    };
  }

  return { forPopup, forSite };
})();
