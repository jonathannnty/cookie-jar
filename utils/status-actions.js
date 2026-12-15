'use strict';

// The status buttons' messages (spec 5.4), shared by the popup and the full page's This
// site view, so each button sends the same message in both. A plain global, like
// CookieJarStatus and CookieJarRows. It reads nothing itself: the page hands it what it
// has (send, tabId, status, save, ask).
const CookieJarActions = (() => {
  // What an action resolves to when it did its work and says nothing more: the caller shows
  // no toast (Choose again asks its own question; Keep paused, the popup's, writes nothing).
  const QUIET = 'quiet';

  // send(msg): resolves with the worker's reply, or undefined when the worker does not
  // answer or the send throws. tabId(): the tab's id or null. status(): {site, url,
  // incognito} or null (the full page's This site view has none for a closed or incognito
  // tab, or one it could not read). save(change): resolves true once stored, false when
  // the write fails. send and save never reject: each page's own wraps its call so
  // (popup.js's bg and saved; the full page's This site section). ask(text, answers): the
  // chosen value or null. beforeAsk(): runs before Choose again's question.
  // Each action takes the reason of the row its button is on and resolves true when it did
  // what it says, false when it did not (a write that failed, a message refused or
  // unanswered, or no status to act on), or QUIET.
  function create({ send, tabId, status, save, ask, beforeAsk }) {
    // An action's message, which did what it says when the worker answers {ok: true}.
    const sent = async (msg) => Boolean((await send(msg))?.ok);
    const turnBackOn = (reason) => sent({ type: 'TURN_BACK_ON', tabId: tabId(), reason });

    return {
      // Ends the snooze in every tab.
      'resume-now': () => sent({ type: 'UNSNOOZE' }),
      'resume': async () => {
        const current = status();
        if (!current) return false;
        const { site, incognito } = current;
        return sent({ type: 'RESUME_SITE', tabId: tabId(), site, incognito });
      },
      'turn-back-on': turnBackOn,
      // The one action that signs the person out of the site: its cookies go, and the tab
      // reloads; the automatic pause stays (PC13).
      'clear-and-reload': () => sent({ type: 'RESET_SITE', tabId: tabId() }),
      // A sign-in hold, or a sign-in page known by its shape; a live session; presenting.
      'not-signing-in': turnBackOn,
      'not-in-call': turnBackOn,
      'turn-back-on-now': turnBackOn,
      'run-on-local-sites': () => save((prefs) => ({ ...prefs, runOnLocalSites: true })),
      'reload-tab': () => sent({ type: 'RELOAD_TAB', tabId: tabId() }),
      // The settings line's button: what the trackers switch writes, then the page applies
      // it, when the status names a page.
      'turn-on': async () => {
        const done = await save((prefs) => (prefs.autoApply === false
          ? { ...prefs, autoApply: true }
          : CookieJarRows.withChange('trackers', true, prefs)));
        const current = status();
        if (done && current && current.url) await send({ type: 'APPLY_PREFS', url: current.url, tabId: tabId() });
        return done;
      },
      // What the banners switch writes; it sends nothing, as that switch does not.
      'banners-on': () => save((prefs) => CookieJarRows.withChange('banners', true, prefs)),
      // "Choose again on this site", the answered note's button: the site's banners are left
      // to the person, and the answer Cookie Jar gave goes with the site's consent cookies
      // (CHOOSE_AGAIN). Then it offers a reload, so the site's own banner comes back, and
      // reloads only on that click. Its question says what changed, so no toast follows.
      'choose-again': async () => {
        const current = status();
        if (!current) return false;
        const { site } = current;
        const reply = await send({ type: 'CHOOSE_AGAIN', site, tabId: tabId() });
        if (!reply?.ok) return false;
        if (beforeAsk) beforeAsk();
        const where = reply.synced === false ? ' It is kept on this device only: sync is full.' : '';
        const answer = await ask(`Banners on ${site} are left to you now.${where} Reload the page to answer its banner yourself.`, [
          { label: 'Reload page', value: 'reload', main: true },
          { label: 'Done', value: 'done' },
        ]);
        if (answer === 'reload') await send({ type: 'RELOAD_TAB', tabId: tabId() });
        return QUIET;
      },
    };
  }

  return { QUIET, create };
})();
