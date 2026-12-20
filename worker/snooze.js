'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// The snooze: one global record, local `snoozeUntil` (epoch ms), set from any window.
// A snooze set from incognito is that same record: it is the named exception to the
// incognito rule (spec 5.3), so it has no session copy and outlives the incognito
// session. While it lasts Cookie Jar stands down in every tab of the profile and holds
// every cookie (CJPolicy, CJPauses.heldState). Its end is checked each time the record
// is read (CookieJarSnooze.activeUntil): nothing is written when it ends.
const CJSnooze = (() => {
  // The snooze's end, or null while there is none.
  async function until() {
    return CookieJarSnooze.activeUntil(await CJState.get('local', 'snoozeUntil', null), CJState.now());
  }

  // SNOOZE: {ok: true, until} once the record is stored, or {ok: false} for an end outside
  // (now, now + 30 h]. The write is queued on the writer as soon as this is called. Then
  // the engine's styles leave every frame of every open tab, and the reply does not wait
  // for that: Chrome runs each tab's removal once its document is idle, so that a style
  // the engine adds while the page loads goes too, and a tab still loading must not hold
  // the popup's answer.
  async function snooze(value) {
    if (CookieJarSnooze.activeUntil(value, CJState.now()) === null) return { ok: false };
    await CJState.update('local', 'snoozeUntil', () => value);
    CJPauses.removeEngineStylesEverywhere()
      .catch((e) => console.warn('Cookie Jar: could not remove the engine styles for a snooze', e));
    return { ok: true, until: value };
  }

  // UNSNOOZE: the record goes, at once.
  async function unsnooze() {
    await CJState.writer.run(() => chrome.storage.local.remove('snoozeUntil'));
    return { ok: true };
  }

  return { until, snooze, unsnooze };
})();
