'use strict';

// User-facing words for each policy reason, action and note (spec section 5.9).
const CookieJarStatus = (() => {
  const two = (n) => String(n).padStart(2, '0');

  // An end time: "14:32" on the same local day as now, else "Tue 06:00". With no usable
  // now, the weekday is shown.
  function clock(until, now) {
    const end = new Date(until);
    const time = `${two(end.getHours())}:${two(end.getMinutes())}`;
    const today = Number.isFinite(now) && new Date(now).toDateString() === end.toDateString();
    return today ? time : `${end.toLocaleDateString('en-US', { weekday: 'short' })} ${time}`;
  }

  // " until 14:32", or nothing when the end is not known.
  const untilText = ({ until, now }) => (Number.isFinite(until) ? ` until ${clock(until, now)}` : '');

  // Each takes the context {site, others, until, now}.
  const TEXTS = {
    'active': () => 'Active here',
    'snoozed': (ctx) => `Snoozed everywhere${untilText(ctx)}`,
    'paused-by-you': ({ site }) => `Paused on ${site || 'this site'}`,
    'auto-reloads': () => 'This site broke while Cookie Jar was on: page reloaded repeatedly',
    'auto-redirect-loop': () => 'This site broke while Cookie Jar was on: site kept redirecting',
    'auto-banner-loop': () => 'Banner handling off here: banner kept returning',
    'auto-page-covered': () => 'Banner handling off here: page looked blocked',
    'auto-page-locked': () => 'Banner handling off here: page could not scroll',
    'signin-page': () => 'Sign-in page: Cookie Jar stays out of the way',
    'signin-hold': (ctx) => `Signing in: standing down${untilText(ctx)}`,
    'live-session': () => 'Call or fullscreen: holding still',
    'presenting': () => 'Presenting or full screen: holding still in every tab',
    'local-site': () => 'Local site: Cookie Jar stays out of the way',
    'tab-unknown': () => 'Cookie Jar just updated: waiting for this tab',
    'needs-reload': () => 'Reload this tab to finish updating Cookie Jar',
    // "Active here" only while no other reason shows: beside one, the short form.
    'banners-off-by-you': ({ others }) => (others ? 'Banners left to you on all sites' : 'Active here (banners left to you on all sites)'),
    'site-banners-off-by-you': () => 'Banners left to you on this site',
    'cookies-off-by-you': () => 'Trackers are not deleted on any site (your settings)',
    'not-web': () => "Cookie Jar doesn't run on this page",
    'no-access': () => 'Cookie Jar has no access to this page',
  };
  const AUTO_REASONS = ['auto-reloads', 'auto-redirect-loop', 'auto-banner-loop', 'auto-page-covered', 'auto-page-locked'];
  const INCOGNITO_SUFFIXED = new Set(['paused-by-you', ...AUTO_REASONS, 'site-banners-off-by-you']);

  const LABELS = {
    'something-broken': 'Something broken?',
    'resume-now': 'Resume now',
    'resume': 'Resume',
    'keep-paused': 'Keep paused',
    'turn-back-on': 'Turn back on',
    'clear-and-reload': "Clear this site's cookies and reload (signs you out)",
    'not-signing-in': 'Not signing in? Turn back on here',
    'not-in-call': 'Not in a call? Turn back on here',
    'turn-back-on-now': 'Turn back on now',
    'run-on-local-sites': 'Run on local sites',
    'reload-tab': 'Reload this tab',
    'turn-on': 'Turn on',
    'banners-on': 'Turn on',
    'choose-again': 'Choose again on this site',
  };

  const LEFT_ALONE = {
    'typing': 'Banner left alone: you were typing',
    'paused': 'Banner left alone: you paused this site',
    'snoozed': 'Banner left alone: you snoozed Cookie Jar',
    'holding': 'Banner left alone: Cookie Jar is holding still here',
  };

  // A reason's text from a table of texts, with the incognito suffix for the reasons that take
  // one. '' for a reason the table does not know.
  function worded(table, suffix, reason, context) {
    const ctx = context || {};
    const make = table[reason];
    if (!make) return '';
    return make(ctx) + (ctx.incognito && INCOGNITO_SUFFIXED.has(reason) ? suffix : '');
  }

  // The reason's text, for the context {site, incognito, others, until, now}. others: other
  // reasons show beside this one. until and now: the reason's end and the time, for the
  // texts that name an end time.
  const text = (reason, context) => worded(TEXTS, ' (this incognito session)', reason, context);

  // The popup's own wording (spec 5.3): the two automatic pauses are shorter, and the
  // incognito suffix is " (incognito)". The context is text()'s. It does not shorten the site.
  // Where the fit test (spec 5.2) found a state that does not fit in two lines, the wording
  // is shorter there only: the automatic pauses and the banner loop in incognito (the suffix
  // leaves less room), and the sign-in page.
  const POPUP_TEXTS = {
    'auto-reloads': ({ incognito }) => (incognito ? 'Paused here: kept reloading' : 'Paused here: page kept reloading'),
    'auto-redirect-loop': ({ incognito }) => (incognito ? 'Paused here: kept redirecting' : 'Paused here: site kept redirecting'),
    'auto-banner-loop': ({ incognito }) => (incognito ? 'Banner handling off: banner kept returning' : TEXTS['auto-banner-loop']()),
    'signin-page': () => 'Sign-in page: staying out of the way',
  };
  const popupText = (reason, context) => worded({ ...TEXTS, ...POPUP_TEXTS }, ' (incognito)', reason, context);

  // A site longer than 30 characters keeps its first 11 and last 18 around "…".
  function shortSite(site) {
    if (typeof site !== 'string' || site.length <= 30) return site;
    return `${site.slice(0, 11)}…${site.slice(-18)}`;
  }

  // The popup's status row and note draw a site at most cap wide, width(text) being the
  // text's width in the status font: shortSite's form when that fits; else the site
  // shortened further in the middle, as shortSite does it (about 11 characters of its start
  // to 18 of its end around "…"), one character at a time until it fits. The end of the
  // name stays.
  function fitSite(site, width, cap) {
    const short = shortSite(site);
    if (typeof short !== 'string' || width(short) <= cap) return short;
    let fitted = short;
    for (let kept = Math.min(site.length - 1, 29); kept >= 2; kept--) {
      const head = Math.round((kept * 11) / 29);
      fitted = `${site.slice(0, head)}…${site.slice(site.length - (kept - head))}`;
      if (width(fitted) <= cap) break;
    }
    return fitted;
  }

  // noteText for the popup: Also holding names at most two sites, each short (shorten: the
  // popup's form of a site; shortSite by default).
  function popupNoteText(note, shorten = shortSite) {
    if (!note || note.kind !== 'also-holding') return noteText(note);
    const named = note.sites.slice(0, 2).map((site) => shorten(site)).join(', ');
    const more = note.sites.length - 2;
    return `Also holding: ${named}${more > 0 ? ` and ${more} more` : ''}`;
  }

  // The popup status row's own button labels: the row is about this site already.
  const POPUP_LABELS = { 'not-signing-in': 'Not signing in? Turn back on' };
  const popupActionLabel = (action) => POPUP_LABELS[action] || actionLabel(action);

  function actionLabel(action) {
    return LABELS[action] || '';
  }

  function noteText(note) {
    if (!note) return '';
    if (note.kind === 'left-alone') return LEFT_ALONE[note.why] || '';
    if (note.kind === 'answered') {
      const day = new Date(note.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
      return `Cookie Jar answered the banner here (rejected, ${day})`;
    }
    if (note.kind === 'no-banner-back') return "No banner came back? Use the site's own cookie settings link, often in its footer.";
    if (note.kind === 'also-holding') return 'Also holding: ' + note.sites.join(', ');
    if (note.kind === 'incognito-reset') return 'Pauses made in this incognito session were reset when Cookie Jar restarted';
    return '';
  }

  // What each action clears: is this entry of the decision's reasons gone after it? clicked
  // is the action's own {reason, action}. An action with no row here clears nothing:
  // keep-paused, clear-and-reload, something-broken, and choose-again, which adds a reason.
  const CLEARS = {
    'resume': (r) => r.reason === 'paused-by-you' || AUTO_REASONS.includes(r.reason),
    'resume-now': (r) => r.reason === 'snoozed',
    'turn-back-on': (r, clicked) => r.reason === clicked.reason,
    // Only a structural sign-in page can be turned back on; a listed provider page stays.
    'not-signing-in': (r) => r.reason === 'signin-hold' || (r.reason === 'signin-page' && r.structural === true),
    'not-in-call': (r) => r.reason === 'live-session',
    'turn-back-on-now': (r) => r.reason === 'presenting',
    'run-on-local-sites': (r) => r.reason === 'local-site',
    'reload-tab': (r) => r.reason === 'tab-unknown' || r.reason === 'needs-reload',
    'turn-on': (r) => r.reason === 'cookies-off-by-you',
    'banners-on': (r) => r.reason === 'banners-off-by-you',
  };

  // The reasons that still apply after an action (G6). clicked: one entry of a decision's
  // actions; reasons: that decision's reasons.
  function remainingAfter(clicked, reasons) {
    const clears = CLEARS[clicked.action];
    return clears ? reasons.filter((r) => !clears(r, clicked)) : reasons.slice();
  }

  // What an action's toast says: "Done.", then what still applies. ctx: {site, incognito, now}.
  // Each text is the one the reason has beside other reasons: nothing here is "Active here".
  function afterText(remaining, ctx) {
    if (!remaining.length) return 'Done.';
    const texts = remaining.map((r) => text(r.reason, { ...ctx, until: r.until, others: true }));
    return `Done. Still applies: ${texts.join('; ')}`;
  }

  // The settings reasons say nothing about a site: the popup's rows show them, and its
  // toast leaves them out (spec 5.5).
  const SETTINGS_REASONS = new Set(['banners-off-by-you', 'cookies-off-by-you']);

  const DONE = { 'run-on-local-sites': 'On for local sites. Reload the tab to apply.' };

  // The toast of a done action: "Done.", or the action's own words, then what still
  // applies after it (G6), leaving out the settings reasons.
  function doneText(action, remaining, ctx) {
    const after = afterText(remaining.filter((r) => !SETTINGS_REASONS.has(r.reason)), ctx);
    if (!DONE[action]) return after;
    return after.startsWith('Done.') ? DONE[action] + after.slice('Done.'.length) : `${DONE[action]} ${after}`;
  }

  return { text, clock, actionLabel, popupActionLabel, noteText, remainingAfter, afterText, SETTINGS_REASONS, popupText, shortSite, fitSite, popupNoteText, doneText };
})();
