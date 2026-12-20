'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// Visit-scoped analytics IDs (story D8, spec 5.5 "First-party analytics IDs"). A site's own
// analytics IDs, such as _ga, stay while a tab of their store is on the site, each set of
// them for 24 hours at most, so a page that picks an A/B variant from them keeps it from page
// to page. A visit begins when a tab's top page commits on a site no tab of that store is on,
// and ends when the last of them leaves the site: for another site, for a page that is no web
// page, by closing, or by being replaced by a tab that is not on the site (a tab that replaces
// one joins its own page's site's visit first). While it lasts, the deletion of an
// unpartitioned analytics cookie of the site that the mode alone decided waits (defers); what
// the person's own rules delete (a chip, a pattern, the age rule) still goes at once, as does
// every other cookie the rule deletes (PC16). When a visit ends, the site's first-party
// analytics cookies in the visit's store are judged again as a sweep (CJCookies.consider,
// 'sweep'): those deletions are no loop's evidence for R2(b), though R2(a) hears of them
// (task-20-additions item 2). The 24 hours are a window's, from the visit's start: at the
// site's first cookie set or commit 24 hours or more after its window began (no timer: the 24
// hours are checked as events come), the window is released, once. The visit goes on with a
// new window from then, which is written first, and the site's first-party analytics cookies
// are judged again as a sweep that the visit's wait does not hold back, when queued or when
// due (exempt), so the IDs the window kept go once. The IDs set after are kept again, until
// the last tab leaves or the new window passes its 24 hours (task-20 fix round 1, F1). A
// worker that stops before the release's deletions keeps the IDs until then.
// State: session `visits`, {regular, incognito: {[site]: {since, tabs: [tabId]}}}, since
// being when the visit's window began, where a site has an entry only while a tab of the
// store is on it. The worker keeps it in memory (the mirror), read at its start
// (sweepAtStart); each event is one writer task, queued as the event comes, which writes the
// key when it changed it. A session without `visits` is a fresh one (a new browser session,
// or the extension's reload or update, which empty the session): the open tabs' visits begin
// then, and the analytics IDs of the sites no tab of their store is on are swept. The
// incognito half goes with the last incognito window (purgeIncognito).
const CJVisits = (() => {
  const KEY = 'visits';
  const HALVES = ['regular', 'incognito'];
  // How long a visit's window keeps its site's analytics IDs at most (spec 5.5).
  const LIMIT_MS = 24 * 60 * 60 * 1000;

  const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
  const halfOf = (incognito) => (incognito ? 'incognito' : 'regular');
  const halfOfStore = (storeId) => halfOf(String(storeId || '0') !== '0');
  const hostOfCookie = (cookie) => String(cookie.domain || '').replace(/^\./, '');
  const siteOfCookie = (cookie) => CookieJarSite.siteOf(hostOfCookie(cookie));
  // A web page's site; null for any other page (about:blank, chrome:, a file).
  const webSiteOf = (url) => (/^https?:\/\//i.test(typeof url === 'string' ? url : '') ? CookieJarSite.siteOf(url) : null);
  // A site's own analytics ID: an unpartitioned cookie the classifier puts in analytics by its own host.
  const isFirstPartyAnalytics = (cookie) => !cookie.partitionKey
    && CookieClassifier.classifyCookie(cookie, hostOfCookie(cookie)).category === 'analytics';

  // The mirror: each half's visits, site -> {since, tabs}, null until loaded. Maps, so no
  // site's name can reach an object's prototype; an entry is replaced, never changed in place.
  let mirror = null;
  // What storage holds, as JSON (undefined: nothing), so a write that would change nothing is skipped.
  let written;
  // The mirror's first load, shared by every caller; a load that fails is tried again.
  let loading = null;
  // The windows past their 24 hours this worker has released, as half|site|since: a window
  // is released at most once.
  const limited = new Set();
  const limitKey = (half, site, visit) => `${half}|${site}|${visit.since}`;

  // A stored value as the mirror: its well-formed entries only.
  function fromStored(value) {
    const next = { regular: new Map(), incognito: new Map() };
    for (const half of HALVES) {
      const visits = isObject(value) && isObject(value[half]) ? value[half] : {};
      for (const [site, visit] of Object.entries(visits)) {
        const tabs = isObject(visit) && Array.isArray(visit.tabs) ? [...new Set(visit.tabs.filter(Number.isInteger))] : [];
        if (site && tabs.length && Number.isFinite(visit.since)) next[half].set(site, { since: visit.since, tabs });
      }
    }
    return next;
  }

  const toStored = () => Object.fromEntries(HALVES.map((half) => [half, Object.fromEntries(mirror[half])]));

  // Whether an incognito window is open; true when Chrome cannot say, so nothing is dropped.
  async function incognitoOpen() {
    try {
      return (await chrome.windows.getAll()).some((win) => win.incognito);
    } catch (_) {
      return true;
    }
  }

  // Reads session `visits` into the mirror, once per worker; resolves to whether the session
  // holds it. With no incognito window open, an incognito half is what a purge whose write
  // failed left behind: it goes, and the caller's write stores that. Runs inside a writer task.
  function ensureLoaded() {
    if (!loading) {
      loading = (async () => {
        const stored = await CJState.get('session', KEY, undefined);
        const next = fromStored(stored);
        if (next.incognito.size && !(await incognitoOpen())) next.incognito.clear();
        written = stored === undefined ? undefined : JSON.stringify(stored);
        mirror = next;
        return stored !== undefined;
      })();
      loading.catch(() => { loading = null; });
    }
    return loading;
  }

  // Writes the mirror unless storage holds it already. Runs inside a writer task. A set that
  // fails is made by the next change's write.
  async function flush() {
    const value = toStored();
    const json = JSON.stringify(value);
    if (json === written) return;
    try {
      await chrome.storage.session.set({ [KEY]: value });
      written = json;
    } catch (_) { /* written by the next change */ }
  }

  // The cookie stores of a half: the regular one, or the incognito one while it is open.
  async function storesOf(half) {
    if (half === 'regular') return ['0'];
    try {
      return (await chrome.cookies.getAllCookieStores()).map((store) => store.id).filter((id) => id !== '0');
    } catch (_) {
      return [];
    }
  }

  // A visit's end, or a window's release (exempt): the site's first-party analytics cookies in
  // the half's store, on any of its hosts, are judged again as a sweep; a window's release is
  // exempt from the visit's wait, so the new window it began spares none of them. Never rejects.
  async function release(half, site, exempt = false) {
    try {
      const stores = await storesOf(half);
      const lists = await Promise.all(stores.map((storeId) => chrome.cookies.getAll({ domain: site, storeId })));
      const ids = lists.flat().filter((cookie) => siteOfCookie(cookie) === site && isFirstPartyAnalytics(cookie));
      await CJCookies.consider(ids, 'sweep', { exempt });
    } catch (e) {
      console.warn("Cookie Jar: could not judge a site's analytics IDs again", e);
    }
  }

  // When the half's visit of the site has a window past its 24 hours at now that this worker
  // has not released yet: that window's since, the window being marked as released. Else null.
  function pastLimit(half, site, now) {
    const visit = mirror && mirror[half].get(site);
    if (!visit || now - visit.since < LIMIT_MS) return null;
    const key = limitKey(half, site, visit);
    if (limited.has(key)) return null;
    limited.add(key);
    return visit.since;
  }

  // A window's release (pastLimit): the visit, if it still has the window that began at since,
  // goes on with a new one from now. Returns the site to judge again, exempt, or nothing when
  // the visit has ended meanwhile (its end judges the site) or has a new window already.
  function renew(half, site, since, now) {
    const visit = mirror[half].get(site);
    if (!visit || visit.since !== since) return [];
    mirror[half].set(site, { since: now, tabs: visit.tabs });
    limited.delete(limitKey(half, site, visit));
    return [{ half, site, exempt: true }];
  }

  // The tab joins the half's visit of the site, which begins at now if it has none.
  function join(half, site, tabId, now) {
    const visit = mirror[half].get(site);
    if (!visit) mirror[half].set(site, { since: now, tabs: [tabId] });
    else if (!visit.tabs.includes(tabId)) mirror[half].set(site, { since: visit.since, tabs: [...visit.tabs, tabId] });
  }

  // The tab leaves every visit it is in but the one it stays in (stay: {half, site}, or null).
  // Returns the visits it was the last tab of, which have ended: [{half, site}].
  function leave(tabId, stay = null) {
    const ended = [];
    for (const half of HALVES) {
      for (const [site, visit] of mirror[half]) {
        if (!visit.tabs.includes(tabId) || (stay && stay.half === half && stay.site === site)) continue;
        const tabs = visit.tabs.filter((id) => id !== tabId);
        if (tabs.length) {
          mirror[half].set(site, { since: visit.since, tabs });
        } else {
          mirror[half].delete(site);
          limited.delete(limitKey(half, site, visit));
          ended.push({ half, site });
        }
      }
    }
    return ended;
  }

  // One change, as one writer task queued now: apply() changes the mirror and resolves to the
  // sites to judge again, [{half, site, exempt}], which are judged once the task has written
  // (so a new window is stored before its release queues anything). Never rejects; a failure
  // is logged.
  function change(apply) {
    const task = CJState.writer.run(async () => {
      await ensureLoaded();
      const sites = await apply();
      await flush();
      return sites;
    });
    return task.then((sites) => Promise.all(sites.map(({ half, site, exempt }) => release(half, site, exempt))))
      .then(() => {}, (e) => console.warn('Cookie Jar: could not record a visit', e));
  }

  // The tab's top page is on site (null for a page that is no web page) in the half, at now:
  // the tab leaves the visit it was in unless it stays on that site, and joins the site's
  // visit. Returns the visits it was the last tab of, which have ended.
  function place(tabId, half, site, now) {
    const ended = leave(tabId, site ? { half, site } : null);
    if (site) join(half, site, tabId, now);
    return ended;
  }

  // A tab's top page committed on site (null for a page that is no web page) at now: the tab
  // is placed there in its store (place). incognito is the tab's store, or a promise of it,
  // read in the task: null when the tab is gone, which changes nothing (its removal ends its
  // visit). A window past its 24 hours is released (renew).
  function onTopCommit(tabId, site, incognito, now) {
    return change(async () => {
      const where = await incognito;
      if (where === null || where === undefined) return [];
      const half = halfOf(where);
      const sites = place(tabId, half, site, now);
      const since = site ? pastLimit(half, site, now) : null;
      return since === null ? sites : [...sites, ...renew(half, site, since, now)];
    });
  }

  // Whether the tab is in incognito; null when Chrome no longer has it. Never rejects.
  const incognitoOf = (tabId) => chrome.tabs.get(tabId).then((tab) => Boolean(tab && tab.incognito), () => null);

  // webNavigation.onCommitted: a commit in a tab's top frame, not a prerendering page's, is the
  // tab's top page (onTopCommit), stamped as it comes; its store is read behind.
  function onCommitted(details) {
    if (!details || details.parentFrameId !== -1 || details.documentLifecycle === 'prerender') return Promise.resolve();
    return onTopCommit(details.tabId, webSiteOf(details.url), incognitoOf(details.tabId), CJState.now());
  }

  // tabs.onRemoved: the tab leaves its visit.
  function onTabGone(tabId) {
    return change(async () => leave(tabId));
  }

  // webNavigation.onTabReplaced: Chrome swapped in tab tabId, which it loaded out of sight, for
  // replacedTabId. Its own commit came while no tabs.get could read it, so it joined nothing
  // (incognitoOf): it is placed now on its page's site in its store, as read at the event, and
  // only then does the replaced tab leave its visit. So a replacement on the same site ends no
  // visit, and one on another site ends the replaced tab's part of its old one. A replacing tab
  // Chrome cannot read is placed nowhere; the replaced tab leaves as a closed one does.
  function onTabReplaced(replacedTabId, tabId) {
    const now = CJState.now();
    const read = chrome.tabs.get(tabId).then((tab) => tab || null, () => null);
    return change(async () => {
      const tab = await read;
      const ended = tab ? place(tabId, halfOf(Boolean(tab.incognito)), webSiteOf(tab.url), now) : [];
      return [...ended, ...leave(replacedTabId)];
    });
  }

  // A cookie a site set (CJCookies.onChanged), at now: once the window of its site's visit in
  // its store has passed its 24 hours, it is released (renew), once. Reads the mirror only,
  // unless it releases. Never rejects.
  function onCookieSet(cookie, now) {
    const site = cookie ? siteOfCookie(cookie) : null;
    const half = cookie ? halfOfStore(cookie.storeId) : null;
    const since = site ? pastLimit(half, site, now) : null;
    return since === null ? Promise.resolve() : change(async () => renew(half, site, since, now));
  }

  // Whether the deletion the rule decided (reason, CookieJarRules.deleteReason) waits for the
  // cookie's visit (PC16): the mode decided, the cookie is an analytics one and unpartitioned,
  // and its site has a visit in its store (incognito). The 24 hours are kept by the window's
  // release, which this wait does not hold back (CJCookies.consider, exempt): until it comes,
  // at the site's next event, a window past them still keeps its IDs, so no cookie its site
  // sets as the window passes is judged ahead of the release, and none is deleted as set.
  function defers(cookie, reason, category, incognito) {
    if (reason !== 'mode' || category !== 'analytics' || !cookie || cookie.partitionKey || !mirror) return false;
    const site = siteOfCookie(cookie);
    return Boolean(site) && mirror[halfOf(incognito)].has(site);
  }

  // A fresh session's open tabs, each joining its site's visit from now.
  async function seed(now) {
    let tabs = [];
    try { tabs = await chrome.tabs.query({}); } catch (_) { /* no visit begins */ }
    for (const tab of tabs) {
      const site = webSiteOf(tab.url);
      if (site) join(halfOf(Boolean(tab.incognito)), site, tab.id, now);
    }
  }

  // A fresh session's sweep: in each store, read whole (its unpartitioned cookies), the
  // analytics IDs of the sites no tab of the store is on are judged again as a sweep. Never rejects.
  async function sweep() {
    let stores = ['0'];
    try { stores = (await chrome.cookies.getAllCookieStores()).map((store) => store.id); } catch (_) { /* the regular one */ }
    for (const storeId of stores) {
      try {
        const half = halfOfStore(storeId);
        const ids = (await chrome.cookies.getAll({ storeId })).filter((cookie) => {
          const site = siteOfCookie(cookie);
          return Boolean(site) && !mirror[half].has(site) && isFirstPartyAnalytics(cookie);
        });
        await CJCookies.consider(ids, 'sweep');
      } catch (e) {
        console.warn('Cookie Jar: could not sweep the analytics IDs', e);
      }
    }
  }

  // The worker's start (CJLifecycle.start): the mirror is read from session `visits`. A
  // session without it is fresh: the open tabs' visits begin now and are written, and the
  // sweep runs behind, so the listeners wait for no cookie read. Never rejects.
  async function sweepAtStart() {
    let fresh = false;
    try {
      fresh = await CJState.writer.run(async () => {
        const stored = await ensureLoaded();
        if (!stored) await seed(CJState.now());
        await flush();
        return !stored;
      });
    } catch (e) {
      console.warn('Cookie Jar: could not read the visits', e);
    }
    if (fresh) sweep();
  }

  // The last incognito window closed (CJLifecycle.onWindowRemoved): the incognito half goes.
  // It runs inside that writer task, so it writes at once; a write that fails is made by the
  // next change, or at the next worker's first load. Never rejects.
  async function purgeIncognito() {
    try {
      await ensureLoaded();
      mirror.incognito.clear();
      for (const key of [...limited]) if (key.startsWith('incognito|')) limited.delete(key);
      await flush();
    } catch (e) {
      console.warn('Cookie Jar: could not end the incognito visits', e);
    }
  }

  return { onCommitted, onTopCommit, onTabGone, onTabReplaced, onCookieSet, defers, sweepAtStart, purgeIncognito };
})();
