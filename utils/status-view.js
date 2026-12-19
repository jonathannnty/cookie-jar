'use strict';

// What the popup's status area shows, from the worker's status (spec 5.1): one reason, at
// most two buttons, at most one note, and whether More shows; what the full page's This
// site view lists (spec 5.4); and the stored keys both follow. Pure: popup.js and
// CookieJarSiteView draw it.
const CookieJarStatusView = (() => {
  const S = CookieJarStatus;
  const MAX_BUTTONS = 2;
  // Never a button in the popup: Something broken? is its own link, and Clear and reload
  // signs people out, so it waits for its warning in the This site view.
  const NEVER_BUTTONS = new Set(['something-broken', 'clear-and-reload']);

  // status: the worker's reply. opts: {keptPaused: Set of reasons whose Keep paused was
  // clicked, handles(action): can this page run it, now, shorten(site): the form of a site
  // the text and the note draw (the popup's fitSite; CookieJarStatus.shortSite by default)}.
  function forPopup(status, { keptPaused, handles, now, shorten = S.shortSite }) {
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
      ? { note: withText[0], text: S.popupNoteText(withText[0], shorten), fullText: S.noteText(withText[0]) }
      : null;

    return {
      mode: status.mode,
      reason,
      text: S.popupText(reason, { ...ctx, site: shorten(site) }),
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
  // {handles(action): can this page run it, now}.
  function forSite(status, settingsReasons, { handles, now }) {
    const button = (action) => ({ action, label: S.actionLabel(action) });
    const settings = settingsReasons.filter((r) => SETTINGS_LINES[r]).map((reason) => ({
      reason, text: SETTINGS_LINES[reason].text, action: button(SETTINGS_LINES[reason].action),
    }));
    if (!status) return { site: null, reasons: [], settings, notes: [] };

    const shown = status.reasons.filter((r) => !S.SETTINGS_REASONS.has(r.reason));
    // A reply with no actions or no notes has none.
    const statusActions = status.actions || [];
    const statusNotes = status.notes || [];
    const offered = [];
    const reasons = shown.map((r) => {
      const actions = statusActions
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

    const notes = statusNotes.filter((n) => S.noteText(n)).map((n) => ({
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

  // The stored values that change what the popup and the This site view show, which each
  // follows while open (spec 5.9, finding F1): the preferences, in sync or an older
  // install's local copy (the rows, the settings lines and the status); snoozeUntil (the
  // snooze row and the status); the pause lists the worker reads for a site (the status):
  // the person's pauses (CJPauses) and the automatic ones (CJBreakage); and the person's
  // banners-off sites, with those turned back on for the incognito session, and Cookie
  // Jar's answered records (CJBannersOff: the status and its notes). A change to any other
  // key draws nothing.
  // CJPolicy.INPUT_KEYS has every key a decision reads; the tab records, holds and live
  // states among them are not followed here.
  const FOLLOWED_KEYS = ['preferences', 'snoozeUntil', 'pausedSites', 'pausedDomains', 'unsyncedPauses',
    'incognitoPauses', 'incognitoResumes', 'autoPauses', 'incognitoAutoPauses',
    'bannersOffSites', 'unsyncedBannersOff', 'incognitoBannersOff', 'incognitoBannersOn', 'answered', 'incognitoAnswered'];

  // What the full page's This site card and its list of paused sites both follow (spec 5.4):
  // the popup's keys, and those the paused list shows besides: the breakage records, the
  // sign-in holds and their suppressions (CJHolds), and the live states (CJLive). One list, so
  // the card reads again whenever the list could show something new.
  const SITE_KEYS = [...FOLLOWED_KEYS, 'breakage', 'holds', 'holdSuppress', 'live'];

  // Whether a storage change (chrome.storage.onChanged's changes and area) changes the record
  // of the tab tabId: session `tabs`, by tab id, which content.js's report changes with no
  // load event. The popup and the This site card follow it while the tab waits for content.js
  // (tab-unknown).
  function recordChanged(changes, area, tabId) {
    if (area !== 'session' || !changes.tabs) return false;
    const key = String(tabId);
    return JSON.stringify(changes.tabs.oldValue?.[key]) !== JSON.stringify(changes.tabs.newValue?.[key]);
  }

  return { forPopup, forSite, FOLLOWED_KEYS, SITE_KEYS, recordChanged };
})();
