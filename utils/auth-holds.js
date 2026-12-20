'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// Sign-in holds (spec 5.6, story B12): which sites Cookie Jar holds still while someone
// signs in, and for how long. One pure state machine: no chrome.*, no timers, no URL
// parsing. Every function takes the state and `now` (epoch ms) and returns a new state;
// the state it is given is never changed, and stays JSON-serialisable (it is kept in
// storage.session). Sites are registrable domains from CookieJarSite.siteOf, or null for a
// page that is not a web page.
//
// State:
//   holds:  { [site]: { kind: 'signin' | 'popup', since, until, cap } }
//           A hold is in force while until > now. Once it has ended it is remembered for
//           HOLD_MS more: a signal in that time resumes it under the same since and cap,
//           so a page that keeps signalling cannot start a fresh hold at each cap.
//   tabs:   { [tabId]: { lastSite, viaSignIn, prev: { site, at } | null, start: { site, at } | null,
//                        related: [{ site, until }],
//                        authForm: { site, until } | null,
//                        submit: { at, activated, authFields } | null, added: number[] } }
//   popups: { [tabId]: { sourceTabId, sourceSite, openedAt, site: string | null, evidence } }
//
// Each signal function returns { state, held }: `held` lists the sites that signal newly
// held or extended, the signal's own site first, at most MAX_PER_SIGNAL of them. It also
// drops what has expired by now, so the state stays bounded without sweep.
// `suppress` is { [site]: { signin?, live? } }: a site with `signin` after now is never held.
const CookieJarHolds = (() => {
  // Read once: these run for every stored entry on every signal.
  const { isFinite } = Number;
  const { isArray } = Array;

  const SEC = 1000;
  const MIN = 60 * SEC;

  const HOLD_MS = 15 * MIN;              // a hold's length; each new signal slides it
  const CAP_MS = 60 * MIN;               // a sliding hold ends this long after it started, at the latest
  const RETURN_MS = 15 * MIN;            // A→B→A: how long the starting site waits for the tab to come back
  const RELATED_MS = 15 * MIN;           // how long a sign-in URL's return sites are remembered
  const POPUP_PROVISIONAL_MS = 2 * MIN;  // a popup on another site, before any evidence
  const POPUP_EVIDENCE_MS = 15 * MIN;    // the same, from each piece of evidence
  const POPUP_CAP_MS = 30 * MIN;         // a popup's holds end this long after it opened, at the latest
  const AUTH_FORM_MS = 5 * MIN;          // how long an AUTH_FORM report waits for its commit
  const SUBMIT_MS = 10 * SEC;            // how long a LOGIN_SUBMIT counts for the commit that follows it
  const BUDGET = 4;                      // newly held sites per tab ...
  const BUDGET_MS = 10 * MIN;            // ... in this long
  const SUPPRESS_MS = 60 * MIN;          // how long "handle this site anyway" lasts (the caller's record)
  const MAX_PER_SIGNAL = 2;
  const MAX_RELATED = 4;

  const NEW_TAB = { lastSite: null, viaSignIn: false, prev: null, start: null, related: [], authForm: null, submit: null, added: [] };

  function empty() {
    return { holds: {}, tabs: {}, popups: {} };
  }

  // Sites and tab ids are keys of plain objects, and a host may be named `constructor`.
  const own = (map, key) => (map && Object.hasOwn(map, key) ? map[key] : undefined);
  const isSite = (site) => typeof site === 'string' && site !== '' && site !== '__proto__';

  const isObject = (value) => typeof value === 'object' && value !== null && !isArray(value);
  const entriesOf = (map) => (isObject(map) ? Object.entries(map) : []);
  const mapOf = (map) => (isObject(map) ? { ...map } : {});

  // A copy whose three maps can be written to. Their entries are replaced, never changed.
  function draftOf(state) {
    const s = isObject(state) ? state : {};
    return { holds: mapOf(s.holds), tabs: mapOf(s.tabs), popups: mapOf(s.popups) };
  }

  // What stored state must be to count: anything else is dropped, never thrown on.
  const isHold = (entry) => isObject(entry) && (entry.kind === 'signin' || entry.kind === 'popup')
    && isFinite(entry.since) && isFinite(entry.until) && isFinite(entry.cap);
  const isPopup = (popup) => isObject(popup) && isFinite(popup.openedAt) && (popup.site === null || isSite(popup.site));
  const isMark = (mark) => isObject(mark) && isSite(mark.site) && isFinite(mark.at);
  const isWait = (wait) => isObject(wait) && isSite(wait.site) && isFinite(wait.until);

  // The same, without what has expired by now: holds no longer remembered, each tab's
  // memory and budget, and popups past their cap, which can hold nothing more. Tab records
  // themselves stay. Returns null when now is no time at all.
  function liveDraftOf(state, now) {
    if (!isFinite(now)) return null;
    const s = isObject(state) ? state : {};
    // The holds map is the big one, so it is copied with a plain loop.
    const holds = {};
    const stored = isObject(s.holds) ? s.holds : {};
    for (const site of Object.keys(stored)) {
      const entry = stored[site];
      if (isSite(site) && isHold(entry) && entry.until + HOLD_MS > now) holds[site] = entry;
    }
    return {
      holds,
      tabs: Object.fromEntries(entriesOf(s.tabs).filter(([, tab]) => isObject(tab)).map(([tabId, tab]) => [tabId, prunedTab(tab, now)])),
      popups: Object.fromEntries(entriesOf(s.popups).filter(([, popup]) => isPopup(popup) && popup.openedAt + POPUP_CAP_MS > now)),
    };
  }

  // What every function answers when now is no time at all: the state as it is, and no hold.
  const unchanged = (state) => ({ state: draftOf(state), held: [] });

  const within = (mark, now) => (isMark(mark) && now - mark.at <= RETURN_MS ? mark : null);

  // The tab's record without what has expired by now.
  function prunedTab(tab, now) {
    return {
      lastSite: isSite(tab.lastSite) ? tab.lastSite : null,
      viaSignIn: tab.viaSignIn === true,
      prev: within(tab.prev, now),
      start: within(tab.start, now),
      related: isArray(tab.related) ? tab.related.filter((entry) => isWait(entry) && entry.until > now) : [],
      authForm: isWait(tab.authForm) && tab.authForm.until > now ? tab.authForm : null,
      submit: isObject(tab.submit) && now - tab.submit.at <= SUBMIT_MS ? tab.submit : null,
      added: isArray(tab.added) ? tab.added.filter((at) => isFinite(at) && at > now - BUDGET_MS) : [],
    };
  }

  const tabAt = (draft, tabId, now) => prunedTab(own(draft.tabs, tabId) || NEW_TAB, now);

  function suppressed(suppress, site, now) {
    const entry = own(suppress, site);
    return Boolean(entry) && entry.signin > now;
  }

  // Holds `site` for `ms` from now, on behalf of the tab; true when the site is newly held
  // or its hold now ends later. A hold in force, or one still remembered, is only extended,
  // within its cap, and is refused once the cap has passed. A sign-in signal first turns a
  // popup's hold into a sign-in hold, with a sign-in hold's cap from the same start. A new
  // hold needs room in the tab's budget, and spends it.
  function hold(draft, tabId, { site, kind, ms, cap }, now, suppress) {
    if (!isSite(site) || suppressed(suppress, site, now)) return false;
    const current = own(draft.holds, site);
    if (current) {
      const upgraded = kind === 'signin' && current.kind === 'popup';
      const heldCap = upgraded ? current.since + CAP_MS : current.cap;
      if (now >= heldCap) return false;
      const until = Math.max(current.until, Math.min(now + ms, heldCap));
      if (upgraded || until > current.until) draft.holds[site] = { ...current, kind: upgraded ? 'signin' : current.kind, cap: heldCap, until };
      return until > current.until;
    }
    const newCap = cap === undefined ? now + CAP_MS : cap;
    const until = Math.min(now + ms, newCap);
    if (until <= now) return false;
    const tab = tabAt(draft, tabId, now);
    if (tab.added.length >= BUDGET) return false;
    draft.tabs[tabId] = { ...tab, added: [...tab.added, now] };
    draft.holds[site] = { kind, since: now, until, cap: newCap };
    return true;
  }

  // Applies one signal's targets, the ones on its own site first, until MAX_PER_SIGNAL sites are held.
  function applyTargets(draft, tabId, targets, ownSite, now, suppress) {
    const ordered = [...targets.filter((t) => t.site === ownSite), ...targets.filter((t) => t.site !== ownSite)];
    const held = [];
    for (const target of ordered) {
      if (!held.includes(target.site) && held.length >= MAX_PER_SIGNAL) continue;
      if (hold(draft, tabId, target, now, suppress) && !held.includes(target.site)) held.push(target.site);
    }
    return held;
  }

  const signinTarget = (site) => ({ site, kind: 'signin', ms: HOLD_MS });
  const popupTarget = (popup, site, ms) => ({ site, kind: 'popup', ms, cap: popup.openedAt + POPUP_CAP_MS });
  // What evidence in a popup holds: the site the popup is on now, and the site of the tab that opened it.
  const evidenceTargets = (popup, currentSite) => [
    popupTarget(popup, currentSite, POPUP_EVIDENCE_MS),
    popupTarget(popup, popup.sourceSite, POPUP_EVIDENCE_MS),
  ];

  // The tab's related sites with a sign-in URL's added: the newest MAX_RELATED.
  function withRelated(related, sites, now) {
    const added = (isArray(sites) ? sites : []).filter(isSite).slice(0, MAX_RELATED);
    const kept = related.filter((entry) => !added.includes(entry.site));
    return [...kept, ...added.map((site) => ({ site, until: now + RELATED_MS }))].slice(-MAX_RELATED);
  }

  // A committed navigation in a tab's top frame. `site` is null for a page that is not a
  // web page: that is no commit here. `auth` is { isAuth, relatedSites }; isAuth is the
  // caller's whole judgement that this is a sign-in URL.
  function onTopCommit(state, commit, now, suppress) {
    const { tabId, site, auth, transition, qualifiers } = commit || {};
    const draft = liveDraftOf(state, now);
    if (!draft) return unchanged(state);
    if (tabId == null || !isSite(site)) return { state: draft, held: [] };

    const tab = tabAt(draft, tabId, now);
    const signIn = Boolean(auth) && auth.isAuth === true;
    const formSubmit = transition === 'form_submit';
    const redirectedSubmit = formSubmit && isArray(qualifiers) && qualifiers.includes('server_redirect');

    const changedSite = isSite(tab.lastSite) && tab.lastSite !== site;
    // A→B→A: the tab is back on the site its sign-in started from.
    const returned = Boolean(tab.start) && tab.start.site === site;
    // A form submit that a server redirected back to the site the tab last left, when the
    // submit was a person's or carried auth fields: a login on a page whose URL says nothing.
    const submitCounts = Boolean(tab.submit) && (tab.submit.activated || tab.submit.authFields);
    const submitReturned = redirectedSubmit && changedSite && Boolean(tab.prev) && tab.prev.site === site && submitCounts;
    // A sign-in that goes on from a site this tab's own sign-in reached is one chain: its starting
    // site stays. A site the person turned back on ("Not signing in?") ends the chain there.
    const chained = Boolean(tab.start) && tab.viaSignIn && !suppressed(suppress, tab.lastSite, now);
    const startNow = { site: chained ? tab.start.site : tab.lastSite, at: now };
    // The form that AUTH_FORM reported has been submitted, and landed on its action site.
    const authFormLanded = formSubmit && Boolean(tab.authForm) && tab.authForm.site === site;
    const relatedLanded = tab.related.some((entry) => entry.site === site);
    const signal = signIn || returned || submitReturned || authFormLanded || relatedLanded;

    draft.tabs[tabId] = {
      ...tab,
      lastSite: site,
      prev: changedSite ? { site: tab.lastSite, at: now } : tab.prev,
      start: signIn && changedSite ? startNow : tab.start,
      related: signIn ? withRelated(tab.related, auth.relatedSites, now) : tab.related,
      authForm: formSubmit ? null : tab.authForm,
    };

    // A popup is judged at its first web page: on the source's own site it is no sign-in popup.
    let popup = own(draft.popups, tabId);
    const judgedNow = Boolean(popup) && popup.site === null;
    if (judgedNow && site === popup.sourceSite) {
      delete draft.popups[tabId];
      popup = undefined;
    } else if (popup) {
      popup = { ...popup, site: judgedNow ? site : popup.site, evidence: popup.evidence || signIn };
      draft.popups[tabId] = popup;
    }

    const targets = [];
    if (popup && popup.evidence && (judgedNow || signIn)) targets.push(...evidenceTargets(popup, site));
    else if (popup && judgedNow) targets.push(popupTarget(popup, site, POPUP_PROVISIONAL_MS));
    if (signal) targets.push(signinTarget(site));

    const held = applyTargets(draft, tabId, targets, site, now, suppress);
    // Whether the tab is on this site through a sign-in of its own that is held; later
    // pages on the same site keep it.
    const siteHold = own(draft.holds, site);
    const heldBySignal = signal && Boolean(siteHold) && siteHold.until > now;
    draft.tabs[tabId] = { ...draft.tabs[tabId], viaSignIn: heldBySignal || (tab.lastSite === site && tab.viaSignIn) };
    return { state: draft, held };
  }

  // A LOGIN_SUBMIT from a tab's top frame. `authFields` is the names of the auth fields the
  // form carried; only whether there were any is kept.
  function onLoginSubmit(state, signal, now, suppress) {
    const { tabId, site, activated, authFields } = signal || {};
    const draft = liveDraftOf(state, now);
    if (!draft) return unchanged(state);
    if (tabId == null) return { state: draft, held: [] };

    const wasActivated = activated === true;
    const hasAuthFields = isArray(authFields) ? authFields.length > 0 : authFields === true;
    const tab = tabAt(draft, tabId, now);
    draft.tabs[tabId] = { ...tab, submit: { at: now, activated: wasActivated, authFields: hasAuthFields } };

    // In a popup, an activated submit is evidence.
    const targets = [];
    const popup = own(draft.popups, tabId);
    if (popup && wasActivated) {
      draft.popups[tabId] = { ...popup, evidence: true };
      if (popup.site !== null) targets.push(...evidenceTargets(popup, tab.lastSite));
    }
    if (wasActivated || hasAuthFields) targets.push(signinTarget(site));
    const held = applyTargets(draft, tabId, targets, site, now, suppress);
    return { state: draft, held };
  }

  // An AUTH_FORM report: the tab has a form that posts auth fields to `site`.
  function onAuthForm(state, signal, now) {
    const { tabId, site } = signal || {};
    const draft = liveDraftOf(state, now);
    if (!draft) return unchanged(state);
    if (tabId != null && isSite(site)) {
      draft.tabs[tabId] = { ...tabAt(draft, tabId, now), authForm: { site, until: now + AUTH_FORM_MS } };
    }
    return { state: draft, held: [] };
  }

  // A popup window opened from `sourceTabId`, whose top-level site is `sourceSite`.
  function onPopupCreated(state, signal, now) {
    const { tabId, sourceTabId, sourceSite } = signal || {};
    const draft = liveDraftOf(state, now);
    if (!draft) return unchanged(state);
    if (tabId != null) {
      draft.popups[tabId] = {
        sourceTabId: sourceTabId == null ? null : sourceTabId,
        sourceSite: isSite(sourceSite) ? sourceSite : null,
        openedAt: now,
        site: null,
        evidence: false,
      };
    }
    return { state: draft, held: [] };
  }

  // Evidence of a sign-in inside a popup: a password or one-time-code field, or user
  // activation. Before the popup has a web page it is remembered for when it is judged.
  function onPopupEvidence(state, signal, now, suppress) {
    const { tabId } = signal || {};
    const draft = liveDraftOf(state, now);
    if (!draft) return unchanged(state);
    const popup = tabId == null ? undefined : own(draft.popups, tabId);
    if (!popup) return { state: draft, held: [] };
    draft.popups[tabId] = { ...popup, evidence: true };
    const currentSite = tabAt(draft, tabId, now).lastSite;
    const targets = popup.site === null ? [] : evidenceTargets(popup, currentSite);
    const held = applyTargets(draft, tabId, targets, currentSite, now, suppress);
    return { state: draft, held };
  }

  // Ends the site's hold now, and forgets it.
  function clearSite(state, site) {
    const draft = draftOf(state);
    if (isSite(site)) delete draft.holds[site];
    return draft;
  }

  // The tab closed. The holds it made stay: closing a popup does not end them.
  function dropTab(state, tabId) {
    const draft = draftOf(state);
    delete draft.tabs[tabId];
    delete draft.popups[tabId];
    return draft;
  }

  // The holds in force at now: { [site]: { until } }.
  function liveHolds(state, now) {
    const live = {};
    if (!isFinite(now)) return live;
    for (const [site, entry] of entriesOf(isObject(state) ? state.holds : null)) {
      if (isSite(site) && isHold(entry) && entry.until > now) live[site] = { until: entry.until };
    }
    return live;
  }

  // The state without what has expired by now.
  function sweep(state, now) {
    return liveDraftOf(state, now) || draftOf(state);
  }

  return {
    HOLD_MS, CAP_MS, RETURN_MS, RELATED_MS, POPUP_PROVISIONAL_MS, POPUP_EVIDENCE_MS, POPUP_CAP_MS,
    AUTH_FORM_MS, SUBMIT_MS, BUDGET, BUDGET_MS, SUPPRESS_MS,
    empty, onTopCommit, onLoginSubmit, onAuthForm, onPopupCreated, onPopupEvidence,
    clearSite, dropTab, liveHolds, sweep,
  };
})();
