'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// Sign-in holds (spec 5.6): while someone signs in, Cookie Jar holds still on that site. The
// rules are CookieJarHolds's (utils/auth-holds.js); this feeds them the committed evidence:
// a sign-in URL committed in a tab's top frame, content.js's LOGIN_SUBMIT and AUTH_FORM from
// a top frame (never a sub-frame's, PC23), and the sign-in popups: a tab a page opened in a
// popup window (webNavigation.onCreatedNavigationTarget), and the POPUP_EVIDENCE of its top
// frame (PC8). Their state is session `holds`, and the person's "Not signing in?" is session
// `holdSuppress`, each {regular, incognito}: a tab's signals go to its store's half, so an
// incognito hold holds incognito pages and cookies only.
// A new or longer hold takes the engine's styles off the site's pages (spec 5.3); a hold that
// ends, by Turn back on or by time (a popup's at its cap too), has the site's cookies in its
// store judged again, its own and those partitioned under it, and the cookies of its open
// tabs (PC24, B13). Only CookieJarHolds.liveHolds says what is held.
// Each change is one writer task, queued as its event arrives. The worker keeps the latest
// value of both keys in memory (the mirror), which reads and changes use: storage is read
// once per worker, and written by the last change of a burst, which also looks for the
// holds that have ended. A write that fails leaves the mirror ahead of storage until a later
// change writes it, so a full session store never drops a hold.
const CJHolds = (() => {
  const H = CookieJarHolds;
  const HALVES = ['regular', 'incognito'];
  const KINDS = ['signin', 'live'];
  const KEYS = ['holds', 'holdSuppress'];
  // At most this many sites suppressed per half; past it, those whose suppression ends soonest go.
  const MAX_SUPPRESSED = 200;

  const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
  const isEmpty = (value) => !isObject(value) || Object.keys(value).length === 0;
  const halfOf = (incognito) => (incognito ? 'incognito' : 'regular');
  // A web page's site; null for any other page (about:blank, data:, chrome:), which the
  // rules take as no web page at all.
  const webSiteOf = (url) => (/^https?:\/\//i.test(typeof url === 'string' ? url : '') ? CookieJarSite.siteOf(url) : null);

  // The mirror: the latest value of each key, read from storage at the worker's first use
  // and this worker's own from then on. Its values are replaced, never changed in place.
  const latest = { holds: undefined, holdSuppress: undefined };
  // What storage has of each key, as JSON, so a write that would change nothing is skipped.
  const written = { holds: undefined, holdSuppress: undefined };
  // The keys the mirror may be ahead of storage on.
  const unsaved = new Set();
  // Changes queued on the writer and not yet begun.
  let queued = 0;
  // The holds in force at each half's last look, {[site]: {until}} (null before the first),
  // and the halves whose state has changed since their last look.
  const seen = { regular: null, incognito: null };
  const stale = new Set();
  // The earliest end among the holds last seen in force, and the timer set for it.
  let nextEnd = null;
  let timer = null;
  // The invariant: seen[half] tells what the half holds at now unless the half is stale or
  // now >= nextEnd (fresh). Every change marks its halves stale; every look at a half sets
  // seen[half] and sets nextEnd again (schedule).

  // The mirror's first load, shared by every caller; a load that fails is tried again.
  let loading = null;

  // Whether an incognito window is open; true when Chrome cannot say, so nothing is dropped.
  async function incognitoOpen() {
    try {
      return (await chrome.windows.getAll()).some((win) => win.incognito);
    } catch (_) {
      return true;
    }
  }

  // Reads both keys into the mirror: once per worker. With no incognito window open, the
  // incognito halves are what a purge whose write failed left behind: they go, and that is
  // written, behind whatever the writer is doing.
  function ensureLoaded() {
    if (!loading) {
      loading = (async () => {
        const [holds, holdSuppress, incognito] = await Promise.all([
          CJState.get('session', 'holds', undefined), CJState.get('session', 'holdSuppress', undefined), incognitoOpen(),
        ]);
        latest.holds = isObject(holds) ? holds : {};
        latest.holdSuppress = isObject(holdSuppress) ? holdSuppress : {};
        KEYS.forEach((key) => { written[key] = JSON.stringify(latest[key]); });
        if (!incognito && KEYS.some((key) => Object.hasOwn(latest[key], 'incognito'))) {
          KEYS.forEach((key) => {
            const { incognito: _dropped, ...rest } = latest[key];
            latest[key] = rest;
            unsaved.add(key);
          });
          CJState.writer.run(flush).catch(() => {});
        }
      })();
      loading.catch(() => { loading = null; });
    }
    return loading;
  }

  const stateOf = (half) => (isObject(latest.holds[half]) ? latest.holds[half] : H.empty());

  // The suppressions on at now, {[site]: {signin?, live?}}, MAX_SUPPRESSED sites at most: an
  // ended one is dropped, and past the cap the sites whose last suppression ends soonest.
  function liveSuppress(map, now) {
    const entries = Object.entries(isObject(map) ? map : {}).map(([site, entry]) => [site, Object.fromEntries(
      KINDS.filter((kind) => isObject(entry) && Number.isFinite(entry[kind]) && entry[kind] > now).map((kind) => [kind, entry[kind]]),
    )]).filter(([, kinds]) => !isEmpty(kinds));
    if (entries.length > MAX_SUPPRESSED) {
      const lastEnd = ([, kinds]) => Math.max(...Object.values(kinds));
      entries.sort((a, b) => lastEnd(b) - lastEnd(a));
      entries.length = MAX_SUPPRESSED;
    }
    return Object.fromEntries(entries);
  }

  // holdSuppress as it is written: each half's live suppressions, and no half left empty.
  function tidySuppress(holdSuppress, now) {
    const next = {};
    for (const half of HALVES) {
      const kept = liveSuppress(holdSuppress[half], now);
      if (!isEmpty(kept)) next[half] = kept;
    }
    return next;
  }

  // Writes, in one set, the keys the mirror is ahead of storage on. Runs inside a writer
  // task. A set that fails leaves them unsaved, with no word logged: reads use the mirror,
  // and the next change writes them again.
  async function flush() {
    const json = {};
    for (const key of [...unsaved]) {
      json[key] = JSON.stringify(latest[key]);
      if (json[key] === written[key]) unsaved.delete(key);
    }
    if (!unsaved.size) return;
    const keys = [...unsaved];
    try {
      await chrome.storage.session.set(Object.fromEntries(keys.map((key) => [key, latest[key]])));
      for (const key of keys) {
        written[key] = json[key];
        unsaved.delete(key);
      }
    } catch (_) { /* still unsaved */ }
  }

  // A look at one half at now: the holds in force are remembered, and the sites whose hold
  // has ended since the last look are returned (released). The worker's first look releases
  // every hold the state still stores that is not in force now (liveHolds since the epoch):
  // one that ended while the worker was stopped, however long ago. A site released again is
  // judged again, which changes nothing.
  function look(half, now) {
    const state = stateOf(half);
    const first = seen[half] === null;
    const before = seen[half] || H.liveHolds(state, 0);
    const live = H.liveHolds(state, now);
    seen[half] = live;
    stale.delete(half);
    // Released, a hold that is no longer remembered leaves the stored half too
    // (CookieJarHolds.sweep), or each worker's first look would release it again. The change
    // or the read that looked writes it.
    if (first && Object.hasOwn(latest.holds, half)) {
      latest.holds = { ...latest.holds, [half]: H.sweep(state, now) };
      unsaved.add('holds');
    }
    return Object.keys(before).filter((site) => !Object.hasOwn(live, site));
  }

  // Whether half's last look still tells what it holds at now: its state has not changed
  // since, and no hold seen in force has ended.
  const fresh = (half, now) => seen[half] !== null && !stale.has(half) && (nextEnd === null || now < nextEnd);

  // Looks again at the halves whose last look no longer tells (all of them when forced),
  // and sets the timer for the earliest end. Returns what each look released, [{half, released}].
  function refresh(now, force = false) {
    const looked = HALVES.filter((half) => force || !fresh(half, now)).map((half) => ({ half, released: look(half, now) }));
    if (looked.length) schedule(now);
    return looked;
  }

  // The timer is set for the earliest end among the holds last seen in force.
  function schedule(now) {
    let at = null;
    for (const half of HALVES) {
      for (const hold of Object.values(seen[half] || {})) if (at === null || hold.until < at) at = hold.until;
    }
    if (at === nextEnd && (at === null || timer !== null)) return;
    if (timer !== null) clearTimeout(timer);
    nextEnd = at;
    timer = at === null ? null : setTimeout(onTimer, Math.max(0, at - now));
  }

  // The earliest end has come: both halves are looked at again, which releases what has ended.
  function onTimer() {
    timer = null;
    ensureLoaded().then(() => reapplyAll(refresh(CJState.now(), true)))
      .catch((e) => console.warn('Cookie Jar: could not end a sign-in hold', e));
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

  // A hold's end (PC24, B13): the released sites' cookies in the half's store, their own and
  // those partitioned under them, are judged again whatever tab shows them, and so are the
  // cookies of each open tab of the store whose top page is on one of them, as a page that
  // has loaded has its cookies judged. The rules decide as for any cookie: the floor keeps
  // sign-in and session cookies, and a site held again, or paused, keeps its own. Never rejects.
  async function reapply(half, sites) {
    if (!sites.length) return;
    const released = new Set(sites);
    let tabs = [];
    try { tabs = await chrome.tabs.query({}); } catch (_) { /* no open tab to judge again */ }
    const stores = await storesOf(half);
    await Promise.all([
      ...tabs.filter((tab) => halfOf(Boolean(tab.incognito)) === half && released.has(webSiteOf(tab.url)))
        .map((tab) => CJCookies.applyPreferences(tab.url, tab.id)),
      ...stores.flatMap((storeId) => sites.map((site) => CJCookies.applyToSite(site, storeId))),
    ]);
  }

  const reapplyAll = (looked) => Promise.all(looked.map(({ half, released }) => reapply(half, released)));

  // A new or longer sign-in hold: the engine's styles leave the pages of the site, in its store.
  function removeStyles(half, sites) {
    return Promise.all(sites.map((site) => CJPauses.removeEngineStylesForTopSite(site, half === 'incognito')));
  }

  // One change, as one writer task queued now. halves() resolves to the halves it is about
  // ([] for none); apply({state, suppress, now}) gives each one's {state, suppress?, held?}:
  // its new CookieJarHolds state, its suppressions when they change, and the sites newly held
  // or extended, whose styles go once the task is done. The last change of a burst (none
  // queued behind it) looks for the holds that have ended, whose tabs are judged again, and
  // writes. Never rejects; an unexpected failure is logged.
  function change(halves, apply) {
    queued += 1;
    const task = CJState.writer.run(async () => {
      queued -= 1;
      const results = [];
      try {
        const picked = await halves();
        if (picked.length) {
          await ensureLoaded();
          const now = CJState.now();
          const next = { holds: { ...latest.holds }, holdSuppress: { ...latest.holdSuppress } };
          for (const half of picked) {
            // The worker's first look at a half is at the state it finds.
            const released = seen[half] === null ? look(half, now) : [];
            const state = stateOf(half);
            const suppress = liveSuppress(latest.holdSuppress[half], now);
            const result = apply({ state, suppress, now });
            // A half is stored once it has something: nothing is written for a store unused.
            if (Object.hasOwn(latest.holds, half) || ['holds', 'tabs', 'popups'].some((part) => !isEmpty(result.state[part]))) {
              next.holds[half] = result.state;
            }
            if (result.suppress) next.holdSuppress[half] = result.suppress;
            results.push({ half, held: result.held || [], released });
          }
          // Every write drops the suppressions that have ended, and keeps each half to its cap.
          next.holdSuppress = tidySuppress(next.holdSuppress, now);
          Object.assign(latest, next);
          picked.forEach((half) => stale.add(half));
          KEYS.forEach((key) => unsaved.add(key));
        }
      } finally {
        // The last change of a burst; with no mirror yet, the worker has nothing to look at.
        if (queued === 0 && latest.holds !== undefined) {
          results.push(...refresh(CJState.now()).map(({ half, released }) => ({ half, held: [], released })));
          await flush();
        }
      }
      return results;
    });
    return task.then((results) => Promise.all(results.map(({ half, held, released }) => Promise.all([
      removeStyles(half, held), reapply(half, released),
    ])))).then(() => {}, (e) => console.warn('Cookie Jar: could not record a sign-in signal', e));
  }

  // The tab Chrome has with that id; null when it has none (the tab is gone).
  async function tabOrNull(tabId) {
    try {
      return await chrome.tabs.get(tabId);
    } catch (_) {
      return null;
    }
  }

  // The half of a tab's store; none when Chrome cannot say (the tab is gone).
  async function halfOfTab(tabId) {
    const tab = await tabOrNull(tabId);
    return tab ? [halfOf(Boolean(tab.incognito))] : [];
  }

  // webNavigation.onCommitted: a commit in a tab's top frame, not a prerendering page's. A
  // sign-in URL is one whose shape says so (CookieJarAuth.classifyUrl) or a page the sign-in
  // list names (CookieJarSigninList.matchPage, any tier); its return sites count only then.
  function onCommitted(details) {
    if (!details || details.parentFrameId !== -1 || details.documentLifecycle === 'prerender') return Promise.resolve();
    const { tabId, url } = details;
    const classified = CookieJarAuth.classifyUrl(url);
    const auth = { ...classified, isAuth: classified.isAuth || CookieJarSigninList.matchPage(url) !== null };
    // The URL itself is not passed on: the rules need its site and what it says, and so
    // nothing of its path can end up stored.
    const commit = { tabId, site: webSiteOf(url), transition: details.transitionType, qualifiers: details.transitionQualifiers, auth };
    return change(() => halfOfTab(tabId), ({ state, suppress, now }) => H.onTopCommit(state, commit, now, suppress));
  }

  // What a tab a page opened is (spec 5.6): a sign-in popup when its window is a popup window,
  // as window.open with window features makes one; then {half, signal}, the signal naming the
  // tab that opened it and that tab's top site. null for a tab in a normal window, as a link
  // opened in a new tab (target=_blank, Ctrl-click, middle-click) or window.open without
  // features gives ("Tabs are not popups"), and when Chrome cannot say: the tab or its window
  // is gone. Never rejects.
  async function popupOf({ tabId, sourceTabId }) {
    const [tab, source] = await Promise.all([tabOrNull(tabId), tabOrNull(sourceTabId)]);
    let type = null;
    try {
      if (tab) type = (await chrome.windows.get(tab.windowId)).type;
    } catch (_) { /* its window is gone */ }
    if (type !== 'popup') return null;
    return {
      half: halfOf(Boolean(tab.incognito)),
      signal: { tabId, sourceTabId, sourceSite: source ? webSiteOf(source.url) : null },
    };
  }

  // webNavigation.onCreatedNavigationTarget: a page opened a tab. A popup is recorded
  // (CookieJarHolds.onPopupCreated), to be judged at its first web page; a tab in a normal
  // window is not. Chrome's answers (popupOf) can come after the tab's first commit, so the
  // judgement starts here and its change is queued here, before any await. The writer runs
  // its tasks in order: every task queued after this one (the change for that commit, the
  // tab's page signals and its removal, and the policy's reads for its page among them) runs
  // once the tab is recorded or found to be no popup, the writer waiting meanwhile for
  // Chrome's answers (tens of milliseconds). A judgement that fails records nothing, and the
  // commits behind it count as any tab's.
  function onCreatedNavigationTarget(details) {
    if (!details || details.tabId == null) return Promise.resolve();
    const judging = popupOf(details);
    let popup = null;
    return change(async () => {
      popup = await judging;
      return popup ? [popup.half] : [];
    }, ({ state, now }) => H.onPopupCreated(state, popup.signal, now));
  }

  // A signal from content.js in the top frame of a page that is shown (documentLifecycle
  // 'active', or none in an older Chrome), in a tab Chrome still has as the signal arrives;
  // one from a sub-frame (PC23), a prerendering or cached page, or a tab already closed holds
  // nothing and records nothing. Its half is the store of the sender's tab. As for a new tab
  // (onCreatedNavigationTarget), the judgement starts here and its change is queued here,
  // before any await: so a popup that closes right after the person's click, its evidence
  // sent, still has that evidence counted however busy the writer is, and the change still
  // runs ahead of the tab's removal, which is queued after it.
  function fromTopFrame(sender, apply) {
    if (!sender || !sender.tab) return Promise.resolve();
    if (sender.documentLifecycle !== undefined && sender.documentLifecycle !== 'active') return Promise.resolve();
    const judging = CJTabs.isTopFrame(sender).then((top) => (top ? halfOfTab(sender.tab.id) : []), () => []);
    return change(() => judging, apply);
  }

  // LOGIN_SUBMIT {activated, authFields}: a login submitted in the tab's top page.
  function onLoginSubmit(sender, msg) {
    const signal = {
      tabId: sender && sender.tab ? sender.tab.id : null, site: webSiteOf(sender && sender.url),
      activated: Boolean(msg) && msg.activated === true, authFields: msg && Array.isArray(msg.authFields) ? msg.authFields : [],
    };
    return fromTopFrame(sender, ({ state, suppress, now }) => H.onLoginSubmit(state, signal, now, suppress));
  }

  // AUTH_FORM {fields, actionSite}: the tab's top page has a form that posts auth fields to
  // actionSite, a hostname.
  function onAuthForm(sender, msg) {
    const actionSite = msg && typeof msg.actionSite === 'string' ? CookieJarSite.siteOf(msg.actionSite) : null;
    const signal = { tabId: sender && sender.tab ? sender.tab.id : null, site: actionSite };
    return fromTopFrame(sender, ({ state, now }) => H.onAuthForm(state, signal, now));
  }

  // POPUP_EVIDENCE {kind}: a sign-in field ('auth-field') or the person's click or key
  // ('activation') in a tab's top page; either kind is evidence. Any top frame sends it, once
  // per document and kind; only a popup the worker recorded counts it (PC8), and in any other
  // tab it holds nothing.
  function onPopupEvidence(sender) {
    const signal = { tabId: sender && sender.tab ? sender.tab.id : null };
    return fromTopFrame(sender, ({ state, suppress, now }) => H.onPopupEvidence(state, signal, now, suppress));
  }

  // A closed tab, or one Chrome replaced: its sign-in record goes; the holds it made stay.
  function onTabRemoved(tabId) {
    return change(async () => HALVES, ({ state }) => ({ state: H.dropTab(state, tabId) }));
  }

  // The holds in force for one store's pages, and the suppressions on: {holds: {[site]:
  // {until}}, suppress: {[site]: {signin?, live?}}}, without what has ended; read-only. A
  // hold that has ended since the last look is released here; its tabs are judged again in
  // the background, as this may be read on the way to judging a cookie.
  async function current(incognito) {
    await ensureLoaded();
    const half = halfOf(Boolean(incognito));
    const now = CJState.now();
    const firstLook = HALVES.some((other) => seen[other] === null);
    reapplyAll(refresh(now));
    // What a first look swept (look) is written behind whatever the writer is doing.
    if (firstLook) CJState.writer.run(flush).catch(() => {});
    return { holds: seen[half], suppress: liveSuppress(latest.holdSuppress[half], now) };
  }

  // The sites held for one store's pages and cookies (CJPauses.heldState).
  async function heldSites(incognito) {
    return new Set(Object.keys((await current(incognito)).holds));
  }

  // Whether url is a sign-in page by its shape alone, which the person can turn back on: a
  // sign-in URL, or a page a path rule of the list names. Never a listed provider's host.
  function structuralSignin(url) {
    const page = CookieJarSigninList.matchPage(url);
    return CookieJarAuth.classifyUrl(url).isAuth || (page !== null && page.tier === 'path');
  }

  // Turn back on, for the site of the tab's top page in its store: for 'signin', the site's
  // sign-in hold ends now ("Not signing in?"), and no sign-in signal holds it for SUPPRESS_MS;
  // for 'live', the same suppression of a live session (Task 12). {ok: false} for a tab that
  // is gone or not on a web page, and for 'signin' on a listed provider's page, which Cookie
  // Jar always stays out of.
  async function turnBackOn(tabId, kind) {
    let tab;
    try { tab = await chrome.tabs.get(tabId); } catch (_) { return { ok: false }; }
    // The page the tab's status is about (CJPolicy.pageUrlOf): on Chrome's error page, the
    // last page the tab committed, whose hold the status shows (task-16-additions item 9).
    const url = CJPolicy.pageUrlOf(await CJState.writer.run(() => CJTabs.getTab(tabId)), tab);
    const site = webSiteOf(url);
    if (!site || !KINDS.includes(kind)) return { ok: false };
    if (kind === 'signin' && CookieJarSigninList.isProviderHost(CookieJarSite.hostOf(url))) return { ok: false };
    await change(async () => [halfOf(Boolean(tab.incognito))], ({ state, suppress, now }) => ({
      state: kind === 'signin' ? H.clearSite(state, site) : state,
      suppress: { ...suppress, [site]: { ...suppress[site], [kind]: now + H.SUPPRESS_MS } },
    }));
    return { ok: true };
  }

  // The last incognito window closed (CJLifecycle.onWindowRemoved): both incognito halves go.
  // It runs inside that writer task, so it writes at once. A write that fails is made by the
  // next change, or at the next worker's first load (ensureLoaded).
  async function purgeIncognito() {
    await ensureLoaded();
    const { incognito: _holds, ...holds } = latest.holds;
    const { incognito: _suppress, ...holdSuppress } = latest.holdSuppress;
    Object.assign(latest, { holds, holdSuppress: tidySuppress(holdSuppress, CJState.now()) });
    KEYS.forEach((key) => unsaved.add(key));
    seen.incognito = {};
    stale.delete('incognito');
    schedule(CJState.now());
    await flush();
  }

  return {
    onCommitted, onCreatedNavigationTarget, onLoginSubmit, onAuthForm, onPopupEvidence, onTabRemoved,
    current, heldSites, structuralSignin, turnBackOn, purgeIncognito,
  };
})();
