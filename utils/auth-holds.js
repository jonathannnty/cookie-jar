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
//   tabs:   { [tabId]: { lastSite, start: { site, at } | null, related: [{ site, until }],
//                        authForm: { site, until } | null,
//                        submit: { at, activated, authFields } | null, added: number[] } }
//   popups: { [tabId]: { sourceTabId, sourceSite, openedAt, site: string | null, evidence } }
//
// Each signal function returns { state, held }: `held` lists the sites that signal newly
// held or extended, the signal's own site first, at most MAX_PER_SIGNAL of them.
// `suppress` is { [site]: { signin?, live? } }: a site with `signin` after now is never held.
const CookieJarHolds = (() => {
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

  const NEW_TAB = { lastSite: null, start: null, related: [], authForm: null, submit: null, added: [] };

  function empty() {
    return { holds: {}, tabs: {}, popups: {} };
  }

  // Sites and tab ids are keys of plain objects, and a host may be named `constructor`.
  const own = (map, key) => (map && Object.hasOwn(map, key) ? map[key] : undefined);
  const isSite = (site) => typeof site === 'string' && site !== '';

  // A copy whose three maps can be written to. Their entries are replaced, never changed.
  function draftOf(state) {
    const s = state || {};
    return { holds: { ...s.holds }, tabs: { ...s.tabs }, popups: { ...s.popups } };
  }

  const liveAdded = (added, now) => added.filter((at) => at > now - BUDGET_MS);

  // The tab's record without what has expired by now.
  function prunedTab(tab, now) {
    return {
      lastSite: tab.lastSite,
      start: tab.start && now - tab.start.at <= RETURN_MS ? tab.start : null,
      related: tab.related.filter((entry) => entry.until > now),
      authForm: tab.authForm && tab.authForm.until > now ? tab.authForm : null,
      submit: tab.submit && now - tab.submit.at <= SUBMIT_MS ? tab.submit : null,
      added: liveAdded(tab.added, now),
    };
  }

  const tabAt = (draft, tabId, now) => prunedTab(own(draft.tabs, tabId) || NEW_TAB, now);

  function suppressed(suppress, site, now) {
    const entry = own(suppress, site);
    return Boolean(entry) && entry.signin > now;
  }

  // Holds `site` for `ms` from now, on behalf of the tab; true when the site is newly held
  // or its hold now ends later. A held site is only extended, within the cap it started
  // with. A new hold needs room in the tab's budget, and spends it.
  function hold(draft, tabId, { site, kind, ms, cap }, now, suppress) {
    if (!isSite(site) || suppressed(suppress, site, now)) return false;
    const current = own(draft.holds, site);
    if (current && current.until > now) {
      const until = Math.min(now + ms, current.cap);
      if (until <= current.until) return false;
      draft.holds[site] = { ...current, until };
      return true;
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
  // What evidence in a popup holds: the popup's site, and the site of the tab that opened it.
  const evidenceTargets = (popup) => [
    popupTarget(popup, popup.site, POPUP_EVIDENCE_MS),
    popupTarget(popup, popup.sourceSite, POPUP_EVIDENCE_MS),
  ];

  // The tab's related sites with a sign-in URL's added: the newest MAX_RELATED.
  function withRelated(related, sites, now) {
    const added = (Array.isArray(sites) ? sites : []).filter(isSite).slice(0, MAX_RELATED);
    const kept = related.filter((entry) => !added.includes(entry.site));
    return [...kept, ...added.map((site) => ({ site, until: now + RELATED_MS }))].slice(-MAX_RELATED);
  }

  // A committed navigation in a tab's top frame. `site` is null for a page that is not a
  // web page: that is no commit here. `auth` is { isAuth, relatedSites }; isAuth is the
  // caller's whole judgement that this is a sign-in URL.
  function onTopCommit(state, commit, now, suppress) {
    const { tabId, site, auth, transition, qualifiers } = commit || {};
    const draft = draftOf(state);
    if (tabId == null || !isSite(site)) return { state: draft, held: [] };

    const tab = tabAt(draft, tabId, now);
    const signIn = Boolean(auth) && auth.isAuth === true;
    const formSubmit = transition === 'form_submit';
    const redirectedSubmit = formSubmit && Array.isArray(qualifiers) && qualifiers.includes('server_redirect');

    // A→B→A: the tab is back on the site its sign-in started from. A form submit that a
    // server redirected here counts only when the submit was a person's, or carried auth fields.
    const submitCounts = Boolean(tab.submit) && (tab.submit.activated || tab.submit.authFields);
    const returned = Boolean(tab.start) && tab.start.site === site && (!redirectedSubmit || submitCounts);
    // The form that AUTH_FORM reported has been submitted, and landed on its action site.
    const authFormLanded = formSubmit && Boolean(tab.authForm) && tab.authForm.site === site;
    const relatedLanded = tab.related.some((entry) => entry.site === site);

    draft.tabs[tabId] = {
      ...tab,
      lastSite: site,
      start: signIn && isSite(tab.lastSite) && tab.lastSite !== site ? { site: tab.lastSite, at: now } : tab.start,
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
    if (popup && popup.evidence && (judgedNow || signIn)) targets.push(...evidenceTargets(popup));
    else if (popup && judgedNow) targets.push(popupTarget(popup, site, POPUP_PROVISIONAL_MS));
    if (signIn || returned || authFormLanded || relatedLanded) targets.push(signinTarget(site));

    const held = applyTargets(draft, tabId, targets, site, now, suppress);
    return { state: draft, held };
  }

  // A LOGIN_SUBMIT from a tab's top frame. `authFields` is the names of the auth fields the
  // form carried; only whether there were any is kept.
  function onLoginSubmit(state, signal, now, suppress) {
    const { tabId, site, activated, authFields } = signal || {};
    const draft = draftOf(state);
    if (tabId == null) return { state: draft, held: [] };

    const wasActivated = activated === true;
    const hasAuthFields = Array.isArray(authFields) ? authFields.length > 0 : authFields === true;
    draft.tabs[tabId] = { ...tabAt(draft, tabId, now), submit: { at: now, activated: wasActivated, authFields: hasAuthFields } };

    // In a popup, an activated submit is evidence.
    const targets = [];
    const popup = own(draft.popups, tabId);
    if (popup && wasActivated) {
      draft.popups[tabId] = { ...popup, evidence: true };
      if (popup.site !== null) targets.push(...evidenceTargets(popup));
    }
    if (wasActivated || hasAuthFields) targets.push(signinTarget(site));
    const held = applyTargets(draft, tabId, targets, site, now, suppress);
    return { state: draft, held };
  }

  // An AUTH_FORM report: the tab has a form that posts auth fields to `site`.
  function onAuthForm(state, signal, now) {
    const { tabId, site } = signal || {};
    const draft = draftOf(state);
    if (tabId != null && isSite(site)) {
      draft.tabs[tabId] = { ...tabAt(draft, tabId, now), authForm: { site, until: now + AUTH_FORM_MS } };
    }
    return { state: draft, held: [] };
  }

  // A popup window opened from `sourceTabId`, whose top-level site is `sourceSite`.
  function onPopupCreated(state, signal, now) {
    const { tabId, sourceTabId, sourceSite } = signal || {};
    const draft = draftOf(state);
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
    const draft = draftOf(state);
    const popup = tabId == null ? undefined : own(draft.popups, tabId);
    if (!popup) return { state: draft, held: [] };
    draft.popups[tabId] = { ...popup, evidence: true };
    const targets = popup.site === null ? [] : evidenceTargets(popup);
    const held = applyTargets(draft, tabId, targets, popup.site, now, suppress);
    return { state: draft, held };
  }

  // Ends the site's hold now.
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
    for (const [site, entry] of Object.entries((state && state.holds) || {})) {
      if (entry.until > now) live[site] = { until: entry.until };
    }
    return live;
  }

  // The state without what has expired by now: holds, each tab's memory and budget, and
  // popups past their cap, which can hold nothing more.
  function sweep(state, now) {
    const draft = draftOf(state);
    for (const [site, entry] of Object.entries(draft.holds)) {
      if (entry.until <= now) delete draft.holds[site];
    }
    for (const [tabId, tab] of Object.entries(draft.tabs)) draft.tabs[tabId] = prunedTab(tab, now);
    for (const [tabId, popup] of Object.entries(draft.popups)) {
      if (popup.openedAt + POPUP_CAP_MS <= now) delete draft.popups[tabId];
    }
    return draft;
  }

  return {
    HOLD_MS, CAP_MS, RETURN_MS, RELATED_MS, POPUP_PROVISIONAL_MS, POPUP_EVIDENCE_MS, POPUP_CAP_MS,
    AUTH_FORM_MS, SUBMIT_MS, BUDGET, BUDGET_MS, SUPPRESS_MS,
    empty, onTopCommit, onLoginSubmit, onAuthForm, onPopupCreated, onPopupEvidence,
    clearSite, dropTab, liveHolds, sweep,
  };
})();
