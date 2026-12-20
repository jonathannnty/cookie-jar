'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// Breakage in the worker (spec 5.8; stories B10, E4, E6, F2, F5, F6, G6). Chrome's top-frame
// navigation events and Cookie Jar's own actions reach the breakage rules (CookieJarBreakage)
// as one window for each tab; a trip pauses the site automatically, in the trip's kind (PC12),
// and takes the engine's styles off the site's pages. Here too is everything that reads or
// ends an automatic pause: the policy's read, the full page's list, Turn back on, Resume, the
// expiry at a commit, the start-up sweep, the stamp of a pause first shown, Reset, and Forget.
//
// Storage:
//   local autoPauses, session incognitoAutoPauses  {[site]: {standDown?, banners?}}, each
//       {reason, since, until, repeat?, shownAt?}. Phase 1's {kind: 'banner', reason, since,
//       until} reads as the banners one, and is rewritten in this shape only when it changes.
//   local breakage, session incognitoBreakage      each site's record (CookieJarBreakage): at
//       most 500, the least recently changed dropped first at every write.
//   session breakageTabs                           {[tabId]: TabWindow}: at most 20; past that,
//       the windows of the tabs whose last event is oldest go (task-14-additions item 13).
//   session breakageRecent                         what the worker knows of each store's last
//       2 minutes: {regular, incognito: {[site]: {deletedAt?, names?: [[name, at]], signinAt?,
//       heldUntil?}}, discarded: [tabId]}. At most 200 sites a store and 10 names a site.
// An incognito tab's pauses, records and names live in session storage only, and go with the
// last incognito window (purgeIncognito).
//
// Every event is stamped with CJState.now() as it arrives, and queued. One writer task, a
// drain, takes everything queued and feeds it in order, so the stamps only grow. The windows
// and what the worker knows of the stores are kept in memory (the mirror), read from session
// storage at the first drain and written by each drain that changes them. A trip is written
// in its drain; the styles it takes off are taken off after it, outside the writer.
const CJBreakage = (() => {
  const B = CookieJarBreakage;
  // Each automatic reason: the rule that gives it, and the kind it pauses.
  const RULE_OF = {
    'auto-reloads': 'R1', 'auto-redirect-loop': 'R2', 'auto-banner-loop': 'R3', 'auto-page-covered': 'R4', 'auto-page-locked': 'R4',
  };
  const KIND_OF = {
    'auto-reloads': 'standDown', 'auto-redirect-loop': 'standDown', 'auto-banner-loop': 'banners',
    'auto-page-covered': 'banners', 'auto-page-locked': 'banners',
  };
  const AUTO_REASONS = new Set(Object.keys(RULE_OF));
  const KINDS = ['standDown', 'banners'];
  const COOL_KIND = { R1: 'standDown', R2: 'standDown', R3: 'banners', R4: 'banners' };
  // The engine's style ids a trip takes off the site's pages: every one when Cookie Jar stands
  // down; for banners, only the one that hides the banner (the prehide style is not an action).
  const STYLE_IDS = { standDown: ['autoconsent-css-rules', 'autoconsent-prehide'], banners: ['autoconsent-css-rules'] };
  const VERDICTS = { covered: 'page-covered', locked: 'page-locked', blank: 'page-blank' };
  const MAX_RECORDS = 500;
  const MAX_WINDOWS = 20;
  // What the worker keeps of a store's deletions and sign-ins: their last 2 minutes, the span
  // of every rule's evidence, for at most 200 sites.
  const RECENT_MS = B.ACTED_MS;
  const MAX_SITES = 200;
  const NAME_CHARS = 128;
  // Tabs discarded and not yet back.
  const MAX_DISCARDED = 200;
  const REDIRECT_LIMIT = 'net::ERR_TOO_MANY_REDIRECTS';
  const WINDOWS_KEY = 'breakageTabs';
  const RECENT_KEY = 'breakageRecent';

  const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
  const halfOf = (incognito) => (incognito ? 'incognito' : 'regular');
  const storeOf = (incognito) => (incognito
    ? { area: 'session', pausesKey: 'incognitoAutoPauses', recordsKey: 'incognitoBreakage' }
    : { area: 'local', pausesKey: 'autoPauses', recordsKey: 'breakage' });
  // A web page's site; null for any other page (about:blank, chrome:, data:).
  const webSiteOf = (url) => (/^https?:\/\//i.test(typeof url === 'string' ? url : '') ? CookieJarSite.siteOf(url) : null);
  // A page's key for R1: its origin and path, never its query.
  function keyOf(url) {
    try {
      const u = new URL(url);
      return u.origin + u.pathname;
    } catch (_) {
      return '';
    }
  }
  // A sign-in URL, by the same check that holds a site for a sign-in (CJHolds.onCommitted).
  const isSigninUrl = (url) => webSiteOf(url) !== null
    && (CookieJarAuth.classifyUrl(url).isAuth || CookieJarSigninList.matchPage(url) !== null);

  // ── Automatic pauses and records ─────────────────────────────────────────

  // A site's stored automatic pauses by kind, {standDown?, banners?}. Phase 1's one record,
  // {kind: 'banner', reason, since, until}, is the banners one (PC12).
  function kindsOf(stored) {
    if (!isObject(stored)) return {};
    if (stored.kind === 'banner') {
      const { kind: _phase1, ...pause } = stored;
      return { banners: pause };
    }
    return Object.fromEntries(KINDS.filter((kind) => isObject(stored[kind])).map((kind) => [kind, stored[kind]]));
  }

  // At most MAX_RECORDS records: the least recently changed go first.
  function capped(records) {
    const entries = Object.entries(records);
    if (entries.length <= MAX_RECORDS) return records;
    const at = (record) => (isObject(record) && typeof record.at === 'number' ? record.at : 0);
    return Object.fromEntries(entries.sort((a, b) => at(a[1]) - at(b[1])).slice(-MAX_RECORDS));
  }

  // Whether an open tab of the store relies on an automatic pause of site that ends at until:
  // its record shows a page of the site committed before until, where the pause holds until
  // the tab's next commit (CookieJarPolicy.decide, spec 5.8 "Expiry"). records: CJTabs.getTabs().
  function reliedOn(records, incognito, site, until) {
    return Object.values(records || {}).some((tab) => isObject(tab) && Boolean(tab.incognito) === incognito
      && tab.topSite === site && typeof tab.topCommittedAt === 'number' && tab.topCommittedAt < until);
  }

  // Whether an automatic pause holds somewhere at `at`: it has no expiry, has not expired, or
  // an open tab still relies on it.
  const inForce = (pause, records, incognito, site, at) => isObject(pause)
    && (typeof pause.until !== 'number' || pause.until > at || reliedOn(records, incognito, site, pause.until));

  // Whether tabId is incognito, as Chrome reports it now. A tab that cannot be read counts as
  // incognito, so nothing goes to disk on a guess.
  async function incognitoOf(tabId) {
    try {
      return Boolean((await chrome.tabs.get(tabId)).incognito);
    } catch (_) {
      return true;
    }
  }

  // The automatic pauses the policy reads (CJPolicy): an incognito tab's, or a regular one's,
  // each site's by kind.
  async function autoPauses(incognito) {
    const { area, pausesKey } = storeOf(Boolean(incognito));
    const stored = await CJState.get(area, pausesKey, {});
    return Object.fromEntries(Object.entries(isObject(stored) ? stored : {})
      .map(([site, pauses]) => [site, kindsOf(pauses)]).filter(([, kinds]) => Object.keys(kinds).length > 0));
  }

  // The full page's list (GET_PAUSES {detail}, CJMessages): the automatic pauses that hold now
  // for a regular page or an incognito one (autoPauses), by site, {[site]: {auto: [{kind,
  // reason, until, repeat}], names?}}. A pause holds as the policy holds it: with no expiry,
  // before its expiry, or while an open tab of the store still relies on it (inForce). names:
  // the cookie names the site's record keeps for a report, only while the site is marked
  // "breaks repeatedly" (a repeat pause; [] when that trip touched a sign-in).
  async function list(incognito) {
    const inc = Boolean(incognito);
    const { area, recordsKey } = storeOf(inc);
    const [pauses, stored, tabs] = await Promise.all([autoPauses(inc), CJState.get(area, recordsKey, {}), CJTabs.getTabs()]);
    const records = isObject(stored) ? stored : {};
    const now = CJState.now();
    const sites = {};
    for (const [site, kinds] of Object.entries(pauses)) {
      const auto = Object.entries(kinds).filter(([kind, pause]) => KIND_OF[pause.reason] === kind && inForce(pause, tabs, inc, site, now))
        .map(([kind, pause]) => ({ kind, reason: pause.reason, until: typeof pause.until === 'number' ? pause.until : null, repeat: pause.repeat === true }));
      if (!auto.length) continue;
      sites[site] = { auto };
      if (!auto.some((pause) => pause.repeat)) continue;
      const kept = isObject(records[site]) && Array.isArray(records[site].names) ? records[site].names : [];
      sites[site].names = kept.filter((name) => typeof name === 'string').slice(0, B.NAMES);
    }
    return sites;
  }

  // The sites whose cookies a stand-down automatic pause holds, in store storeId ('0' is the
  // regular one): those it is in force for, or that an open tab of the store still relies on
  // (F6: nothing is deleted there until the tab's next commit). For CJCookies, which holds them
  // as CookieJarPolicy.cookieHeld's narrowSites: the site's own cookies and those partitioned
  // under it, not the frames of other pages (spec 5.8 "Scope").
  // reliance: false leaves out the pauses that hold only through a tab relying on them. A
  // cookie is queued on a read that may come before the tab record takes a commit (the first
  // page after the expiry sets its cookies as it commits), so the queueing leaves reliance to
  // the deletion, which reads the records behind every change queued (CJCookies.process).
  async function heldSites(storeId, { reliance = true } = {}) {
    const incognito = String(storeId || '0') !== '0';
    const { area, pausesKey } = storeOf(incognito);
    const [stored, records] = await Promise.all([CJState.get(area, pausesKey, {}), reliance ? CJTabs.getTabs() : {}]);
    const now = CJState.now();
    return new Set(Object.entries(isObject(stored) ? stored : {})
      .filter(([site, pauses]) => inForce(kindsOf(pauses).standDown, records, incognito, site, now)).map(([site]) => site));
  }

  // RESUME_SITE: the site's automatic pauses end, both kinds, each recorded as ended now
  // (CookieJarBreakage.ended), so the kind's next trip within 30 days is a repeat (F6); no
  // rule cools down, as only Turn back on does that (F5). The record drops the cookie names
  // kept for a report. One write, in one writer task queued as this is called
  // (task-14-round-1-findings, finding 2).
  function clearSite(site, incognito) {
    return CJState.writer.run(async () => {
      const s = CookieJarSite.siteOf(site);
      if (!s) return;
      const { area, pausesKey, recordsKey } = storeOf(Boolean(incognito));
      const stored = await chrome.storage[area].get([pausesKey, recordsKey]);
      const write = {};
      const pauses = stored[pausesKey];
      const records = isObject(stored[recordsKey]) ? stored[recordsKey] : {};
      let record = records[s];
      if (isObject(pauses) && Object.hasOwn(pauses, s)) {
        const { [s]: ended, ...rest } = pauses;
        write[pausesKey] = rest;
        const now = CJState.now();
        for (const kind of Object.keys(kindsOf(ended))) record = B.ended(record, kind, now);
      }
      if (isObject(record) && Object.hasOwn(record, 'names')) {
        const { names: _names, ...rest } = record;
        record = rest;
      }
      if (record !== records[s]) write[recordsKey] = capped({ ...records, [s]: record });
      if (Object.keys(write).length) await chrome.storage[area].set(write);
    });
  }

  // TURN_BACK_ON for an automatic reason: the automatic pause of that reason's kind ends for
  // the tab's top site, in the tab's store (incognitoOf), and the rule that made it cools down
  // (CookieJarBreakage.turnedBackOn): the stored pause's reason names the rule. The site is the
  // record's, else the tab's, as the policy finds it. Nothing changes without such a pause.
  async function turnBackOn(tabId, reason) {
    const kind = KIND_OF[reason];
    if (!kind) return;
    const record = await CJState.writer.run(() => CJTabs.getTab(tabId));
    let tab = null;
    try { tab = await chrome.tabs.get(tabId); } catch (_) { /* gone, or cannot be read */ }
    const site = (record && record.topSite) || (tab && webSiteOf(tab.url));
    if (!site) return;
    const incognito = tab ? Boolean(tab.incognito) : true;
    await CJState.writer.run(async () => {
      const { area, pausesKey, recordsKey } = storeOf(incognito);
      const stored = await chrome.storage[area].get([pausesKey, recordsKey]);
      const pauses = isObject(stored[pausesKey]) ? stored[pausesKey] : {};
      const kinds = kindsOf(pauses[site]);
      const pause = kinds[kind];
      if (!pause) return;
      const rule = KIND_OF[pause.reason] === kind ? RULE_OF[pause.reason] : RULE_OF[reason];
      const { [kind]: _ended, ...left } = kinds;
      const nextPauses = { ...pauses };
      if (Object.keys(left).length) nextPauses[site] = left;
      else delete nextPauses[site];
      const records = isObject(stored[recordsKey]) ? stored[recordsKey] : {};
      const nextRecords = capped({ ...records, [site]: B.turnedBackOn(records[site], kind, rule, CJState.now()) });
      await chrome.storage[area].set({ [pausesKey]: nextPauses, [recordsKey]: nextRecords });
    });
  }

  // PC14: the time the person was first shown the site's automatic pause of that kind, stamped
  // once. Nothing changes without such a pause. One writer task, queued as this is called.
  function markShown(site, incognito, kind) {
    return CJState.writer.run(async () => {
      const s = CookieJarSite.siteOf(site);
      if (!s || !KINDS.includes(kind)) return;
      const { area, pausesKey } = storeOf(Boolean(incognito));
      const stored = await CJState.get(area, pausesKey, {});
      const pauses = isObject(stored) ? stored : {};
      const kinds = kindsOf(pauses[s]);
      const pause = kinds[kind];
      if (!pause || typeof pause.shownAt === 'number') return;
      await chrome.storage[area].set({ [pausesKey]: { ...pauses, [s]: { ...kinds, [kind]: { ...pause, shownAt: CJState.now() } } } });
    });
  }

  // A top-level commit at now on site in tabId (CJTabs.onTopCommit, which has recorded it).
  // Each kind of the site's automatic pause holds in a tab until the tab's next commit after
  // its until (CookieJarPolicy.decide), so it goes once until has come, unless an open tab of
  // the same store shows a page of the site committed before until: there it still holds, and
  // a later commit on the site ends it once no tab relies on it. A pause that goes has ended at
  // its until (CookieJarBreakage.ended). The store is the tab's (incognitoOf). The tab records
  // and the pauses are read in one writer task. A tab closed since changes nothing.
  async function expireOnCommit(tabId, site, now) {
    if (!site) return;
    const incognito = await incognitoOf(tabId);
    await CJState.writer.run(async () => {
      const tabs = await CJTabs.getTabs();
      if (!tabs[String(tabId)]) return;
      const { area, pausesKey, recordsKey } = storeOf(incognito);
      const stored = await chrome.storage[area].get([pausesKey, recordsKey]);
      const pauses = isObject(stored[pausesKey]) ? stored[pausesKey] : {};
      const kinds = kindsOf(pauses[site]);
      const over = Object.entries(kinds).filter(([, pause]) => typeof pause.until === 'number' && now >= pause.until
        && !reliedOn(tabs, incognito, site, pause.until));
      if (!over.length) return;
      let records = isObject(stored[recordsKey]) ? stored[recordsKey] : {};
      for (const [kind, pause] of over) records = { ...records, [site]: B.ended(records[site], kind, pause.until) };
      const left = Object.fromEntries(Object.entries(kinds).filter(([kind]) => !over.some(([ended]) => ended === kind)));
      const nextPauses = { ...pauses };
      if (Object.keys(left).length) nextPauses[site] = left;
      else delete nextPauses[site];
      await chrome.storage[area].set({ [pausesKey]: nextPauses, [recordsKey]: capped(records) });
    });
  }

  // The same object, top-level keys in any order.
  const sameJson = (a, b) => JSON.stringify(Object.entries(a || {}).sort(([x], [y]) => (x < y ? -1 : 1)))
    === JSON.stringify(Object.entries(b || {}).sort(([x], [y]) => (x < y ? -1 : 1)));

  // At start: CookieJarBreakage.sweep on each store's automatic pauses and records. An expired
  // pause that no open tab of the store relies on goes, and its kind's last pause ended at its
  // until; a record unchanged for 30 days goes unless its site is still paused; at most 500
  // records. A site's pauses that all stay are kept as they were stored (Phase 1's shape too).
  // A key is written only when the sweep changes it, and never created empty. Never rejects.
  async function sweep() {
    try {
      await CJState.writer.run(async () => {
        const now = CJState.now();
        const tabs = await CJTabs.getTabs();
        for (const incognito of [false, true]) {
          const { area, pausesKey, recordsKey } = storeOf(incognito);
          const stored = await chrome.storage[area].get([pausesKey, recordsKey]);
          const pauses = isObject(stored[pausesKey]) ? stored[pausesKey] : {};
          const records = isObject(stored[recordsKey]) ? stored[recordsKey] : {};
          const swept = B.sweep({ records, autoPauses: pauses }, now, (site, until) => reliedOn(tabs, incognito, site, until));
          const nextPauses = {};
          for (const [site, kept] of Object.entries(swept.autoPauses)) {
            const all = Object.keys(kindsOf(pauses[site]));
            const whole = all.length === Object.keys(kept).length && all.every((kind) => Object.hasOwn(kept, kind));
            nextPauses[site] = whole ? pauses[site] : kindsOf(kept);
          }
          const write = {};
          if (Object.hasOwn(stored, pausesKey) && !sameJson(nextPauses, stored[pausesKey])) write[pausesKey] = nextPauses;
          if (!sameJson(swept.records, records) && (Object.hasOwn(stored, recordsKey) || Object.keys(swept.records).length)) {
            write[recordsKey] = swept.records;
          }
          if (Object.keys(write).length) await chrome.storage[area].set(write);
        }
      });
    } catch (e) {
      console.warn('Cookie Jar: could not sweep the automatic pauses', e);
    }
  }

  // RESET_SITE: every cookie of the tab's site in the tab's store goes, its own and those
  // partitioned under it (CJCookies.clearSiteCookies), and the tab reloads. The automatic
  // pause stays. The site is the record's top site, else the tab's, as the policy and Turn
  // back on find it: on Chrome's error page after a redirect loop the tab's URL is the
  // redirect Chrome refused, often on the other site, while the record still shows the site
  // the person was on (task-14-round-1-findings, finding 1). {ok: false} for a tab that is
  // gone, or that has neither.
  async function reset(tabId) {
    let tab;
    try { tab = await chrome.tabs.get(tabId); } catch (_) { return { ok: false }; }
    const record = await CJState.writer.run(() => CJTabs.getTab(tabId));
    const site = (record && record.topSite) || webSiteOf(tab.url);
    if (!site) return { ok: false };
    await CJCookies.clearSiteCookies(site, await CJCookies.storeIdFor(tabId));
    try {
      await chrome.tabs.reload(tabId);
    } catch (_) {
      return { ok: false };
    }
    return { ok: true };
  }

  // ── The mirror: the tabs' windows, and the stores' last 2 minutes ────────

  let mirror = null;
  // What session storage holds of each key, as JSON; undefined when it holds nothing.
  const written = { [WINDOWS_KEY]: undefined, [RECENT_KEY]: undefined };
  // The mirror may be ahead of storage.
  let dirty = false;
  // tabId -> [at, n]: when the tab's last event came, and the how-many-th it was. A window
  // this worker has not touched counts from its own latest time.
  const lastEvent = new Map();
  let counter = 0;
  // The tabs whose top frame has committed under this worker.
  const committed = new Set();

  const emptyRecent = () => ({ regular: {}, incognito: {}, discarded: [] });
  const EMPTY = { [WINDOWS_KEY]: '{}', [RECENT_KEY]: JSON.stringify(emptyRecent()) };

  const isWindow = (win) => isObject(win) && Array.isArray(win.reloads) && Array.isArray(win.chain) && Array.isArray(win.cookies)
    && Array.isArray(win.engine) && isObject(win.acted) && typeof win.loaded === 'boolean';

  // The open tabs' ids; null when Chrome cannot say.
  async function openTabIds() {
    try {
      return new Set((await chrome.tabs.query({})).map((tab) => tab.id));
    } catch (_) {
      return null;
    }
  }

  // Reads both keys into the mirror, once per worker. The windows of tabs closed while no
  // worker ran go. Only from inside a writer task.
  async function loadMirror() {
    if (mirror) return mirror;
    let stored = {};
    try { stored = await chrome.storage.session.get([WINDOWS_KEY, RECENT_KEY]); } catch (_) { /* start empty */ }
    const open = await openTabIds();
    const windows = {};
    for (const [id, win] of Object.entries(isObject(stored[WINDOWS_KEY]) ? stored[WINDOWS_KEY] : {})) {
      if (isWindow(win) && (!open || open.has(Number(id)))) windows[id] = win;
    }
    const recent = emptyRecent();
    const kept = isObject(stored[RECENT_KEY]) ? stored[RECENT_KEY] : {};
    for (const half of ['regular', 'incognito']) {
      if (isObject(kept[half])) recent[half] = Object.fromEntries(Object.entries(kept[half]).filter(([, facts]) => isObject(facts)));
    }
    if (Array.isArray(kept.discarded)) recent.discarded = kept.discarded.filter((id) => Number.isInteger(id) && (!open || open.has(id)));
    for (const key of [WINDOWS_KEY, RECENT_KEY]) written[key] = stored[key] === undefined ? undefined : JSON.stringify(stored[key]);
    mirror = { windows, recent };
    dirty = true;
    return mirror;
  }

  // Writes, in one set, the keys the mirror is ahead of storage on; never an empty value for a
  // key storage does not hold. Inside a writer task. A set that fails leaves the mirror ahead,
  // for the next drain to write.
  async function flushMirror() {
    if (!dirty) return;
    const json = { [WINDOWS_KEY]: JSON.stringify(mirror.windows), [RECENT_KEY]: JSON.stringify(mirror.recent) };
    const keys = [WINDOWS_KEY, RECENT_KEY].filter((key) => json[key] !== written[key] && !(written[key] === undefined && json[key] === EMPTY[key]));
    if (keys.length) {
      try {
        await chrome.storage.session.set({ ...(keys.includes(WINDOWS_KEY) ? { [WINDOWS_KEY]: mirror.windows } : {}),
          ...(keys.includes(RECENT_KEY) ? { [RECENT_KEY]: mirror.recent } : {}) });
        for (const key of keys) written[key] = json[key];
      } catch (_) {
        return;
      }
    }
    dirty = false;
  }

  // What the worker knows of a site in a store, made when it knows nothing yet.
  function factsOf(m, incognito, site) {
    const half = m.recent[halfOf(incognito)];
    if (!isObject(half[site])) half[site] = {};
    return half[site];
  }

  // A cookie name Cookie Jar deleted on a site at `at`: the site's last NAMES, each once.
  function addName(facts, name, at) {
    const cut = String(name).slice(0, NAME_CHARS);
    const names = Array.isArray(facts.names) ? facts.names.filter((entry) => Array.isArray(entry) && entry[0] !== cut) : [];
    facts.names = [...names, [cut, at]].slice(-B.NAMES);
  }

  // Each store's facts without what is older than RECENT_MS at now, at most MAX_SITES sites,
  // those with the latest facts kept. A hold's end counts from that end.
  function tidyRecent(recent, now) {
    const fresh = (t) => typeof t === 'number' && now - t <= RECENT_MS;
    for (const half of ['regular', 'incognito']) {
      const kept = [];
      for (const [site, facts] of Object.entries(recent[half])) {
        const next = {};
        for (const field of ['deletedAt', 'signinAt', 'heldUntil']) if (fresh(facts[field])) next[field] = facts[field];
        const names = (Array.isArray(facts.names) ? facts.names : [])
          .filter((entry) => Array.isArray(entry) && typeof entry[0] === 'string' && fresh(entry[1]));
        if (names.length) next.names = names;
        const times = [next.deletedAt, next.signinAt, next.heldUntil, ...names.map((entry) => entry[1])].filter((t) => typeof t === 'number');
        if (times.length) kept.push([site, next, Math.max(...times)]);
        if (JSON.stringify(next) !== JSON.stringify(facts)) dirty = true;
      }
      if (kept.length !== Object.keys(recent[half]).length) dirty = true;
      const capped = kept.length > MAX_SITES ? [...kept].sort((a, b) => a[2] - b[2]).slice(-MAX_SITES) : kept;
      if (capped.length !== kept.length) dirty = true;
      recent[half] = Object.fromEntries(capped.map(([site, facts]) => [site, facts]));
    }
    if (recent.discarded.length > MAX_DISCARDED) {
      recent.discarded = recent.discarded.slice(-MAX_DISCARDED);
      dirty = true;
    }
  }

  // The latest time a window holds: its last event, for a window this worker has not touched.
  function latestIn(win) {
    const times = [
      ...win.reloads.map((r) => r && r.at), ...win.chain.map((c) => c && c.at), ...win.engine.map((e) => e && e.at),
      ...win.cookies.flatMap((pool) => (pool && Array.isArray(pool.events) ? pool.events.map((c) => c && c.at) : [])),
      ...Object.values(win.acted),
    ];
    return times.reduce((latest, t) => (typeof t === 'number' && t > latest ? t : latest), 0);
  }

  // At most MAX_WINDOWS windows: past that, those of the tabs whose last event is oldest go
  // (task-14-additions item 13). A tab whose window went starts again from an empty one.
  function capWindows(windows) {
    const ids = Object.keys(windows);
    if (ids.length <= MAX_WINDOWS) return;
    const last = (id) => lastEvent.get(Number(id)) || [latestIn(windows[id]), 0];
    ids.sort((a, b) => {
      const [x, i] = last(a);
      const [y, j] = last(b);
      return x - y || i - j;
    });
    for (const id of ids.slice(0, ids.length - MAX_WINDOWS)) {
      delete windows[id];
      lastEvent.delete(Number(id));
    }
    dirty = true;
  }

  // ── The queue and the drain ──────────────────────────────────────────────

  // Events waiting for the drain, each {type, ..., at, resolve, result}.
  let pending = [];
  // A drain is queued on the writer and has not taken the events yet.
  let scheduled = false;
  // Bumped by clear(): the trips of a drain that ran before it carry nothing out after it.
  let epoch = 0;
  // 'half|site' -> how many of its cookie deletions are queued and not yet taken in, so a set
  // that follows one is queued too (mayRoute).
  const pendingDeleted = new Map();
  const deletionKey = (item) => `${halfOf(item.incognito)}|${item.site}`;
  const isDeletion = (item) => item.type === 'cookie' && item.change === 'deleted';
  function deletionTaken(item) {
    const key = deletionKey(item);
    const left = (pendingDeleted.get(key) || 0) - 1;
    if (left > 0) pendingDeleted.set(key, left);
    else pendingDeleted.delete(key);
  }

  // Queues an event, stamped now, and a drain unless one is queued already. Resolves once the
  // drain that took it, and the style removals of its trips, are done: to the trip it made
  // (pageVerdict), or null (also when a Forget dropped it, or its trip: clear). Never rejects.
  function enqueue(item) {
    return new Promise((resolve) => {
      pending.push({ ...item, at: CJState.now(), resolve, result: null });
      if (isDeletion(item)) pendingDeleted.set(deletionKey(item), (pendingDeleted.get(deletionKey(item)) || 0) + 1);
      schedule();
    });
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    let taken = [];
    let ran = epoch;
    const effects = [];
    CJState.writer.run(async () => {
      scheduled = false;
      taken = pending;
      pending = [];
      ran = epoch;
      await drain(taken, effects);
    }).catch((e) => console.warn('Cookie Jar: could not take in breakage events', e))
      .then(() => {
        // A Forget came after the drain (clear): its trips went with it.
        if (epoch !== ran) {
          taken.forEach((item) => { item.result = null; });
          return undefined;
        }
        return Promise.all(effects.map((effect) => Promise.resolve().then(effect)
          .catch((e) => console.warn("Cookie Jar: could not take the engine's styles off a paused site", e))));
      })
      .then(() => taken.forEach((item) => item.resolve(item.result)));
  }

  // One drain: the events in the order they came, then the bounds, then one write. Each trip's
  // style removal goes into effects, run once the writer task is done.
  async function drain(items, effects) {
    const m = await loadMirror();
    // Read once per drain: each tab's store as Chrome reports it, the tab records, and each
    // store's snapshot (what makes a site stand down there, its pauses and records).
    const cache = { tabs: new Map(), records: null, stores: new Map() };
    for (const item of items) {
      try {
        await take(item, m, cache, effects);
      } catch (e) {
        console.warn('Cookie Jar: could not take in a breakage event', item.type, e);
      } finally {
        if (isDeletion(item)) deletionTaken(item);
      }
    }
    tidyRecent(m.recent, CJState.now());
    capWindows(m.windows);
    await flushMirror();
  }

  function take(item, m, cache, effects) {
    switch (item.type) {
      case 'removed': return forget(item.tabId, m, cache);
      case 'discarded': return discarded(item.tabId, m);
      case 'cookie': return onCookie(item, m, cache, effects);
      default: return onTabEvent(item, m, cache, effects);
    }
  }

  // The tab as Chrome reports it, {incognito}; null when it is gone.
  async function tabOf(cache, tabId) {
    if (!cache.tabs.has(tabId)) {
      let tab = null;
      try { tab = { incognito: Boolean((await chrome.tabs.get(tabId)).incognito) }; } catch (_) { /* gone */ }
      cache.tabs.set(tabId, tab);
    }
    return cache.tabs.get(tabId);
  }

  async function recordsOf(cache) {
    if (!cache.records) {
      let records = {};
      try { records = (await CJTabs.getTabs()) || {}; } catch (_) { /* none to read */ }
      cache.records = records;
    }
    return cache.records;
  }

  // A store's snapshot for this drain: the snooze, the person's pauses, the sign-in holds and
  // their suppressions, the preferences, and the store's automatic pauses and records (a
  // trip updates the last two as it writes them).
  function snapshotOf(cache, incognito) {
    if (!cache.stores.has(incognito)) {
      cache.stores.set(incognito, (async () => {
        const { area, pausesKey, recordsKey } = storeOf(incognito);
        const [prefs, snoozeUntil, paused, holding, stored] = await Promise.all([
          CJPolicy.getPrefs(), CJSnooze.until(), CJPauses.effective(incognito), CJHolds.current(incognito),
          chrome.storage[area].get([pausesKey, recordsKey]),
        ]);
        return {
          incognito,
          prefs,
          snoozeUntil,
          paused,
          holds: isObject(holding && holding.holds) ? holding.holds : {},
          suppress: isObject(holding && holding.suppress) ? holding.suppress : {},
          pauses: isObject(stored[pausesKey]) ? stored[pausesKey] : {},
          records: isObject(stored[recordsKey]) ? stored[recordsKey] : {},
          observed: false,
        };
      })());
    }
    return cache.stores.get(incognito);
  }

  const signinSuppressed = (snap, site, at) => isObject(snap.suppress[site])
    && typeof snap.suppress[site].signin === 'number' && snap.suppress[site].signin > at;
  const holdOn = (snap, site, at) => isObject(snap.holds[site]) && typeof snap.holds[site].until === 'number'
    && snap.holds[site].until > at && !signinSuppressed(snap, site, at);

  // PC28: the sign-in holds of the store, seen at each drain, as the time each held its site
  // until. A hold seen before that is gone already held its site until now.
  function observeHolds(m, snap, at) {
    if (snap.observed) return;
    snap.observed = true;
    const facts = m.recent[halfOf(snap.incognito)];
    for (const site of Object.keys(snap.holds)) {
      if (!holdOn(snap, site, at)) continue;
      const known = factsOf(m, snap.incognito, site);
      if (!(typeof known.heldUntil === 'number' && known.heldUntil >= snap.holds[site].until)) {
        known.heldUntil = snap.holds[site].until;
        dirty = true;
      }
    }
    for (const [site, known] of Object.entries(facts)) {
      if (typeof known.heldUntil === 'number' && known.heldUntil > at && !holdOn(snap, site, at)) {
        known.heldUntil = at;
        dirty = true;
      }
    }
  }

  // Whether Cookie Jar stands down on site at `at` in the snapshot's store: a snooze, the
  // person's pause, a sign-in hold, or a stand-down automatic pause still in force. A live
  // session and presenting change nothing on the page (spec 5.3), so they do not count.
  function standsDown(snap, records, site, at) {
    if (typeof snap.snoozeUntil === 'number' && snap.snoozeUntil > at) return true;
    if (snap.paused.has(site) || holdOn(snap, site, at)) return true;
    return inForce(kindsOf(snap.pauses[site]).standDown, records, snap.incognito, site, at);
  }

  // What the rules know of the store at `at` (CookieJarBreakage.onEvent's ctx).
  function ctxFor(m, snap, records, at) {
    const facts = m.recent[halfOf(snap.incognito)];
    return {
      stoodDown: (site, kind) => standsDown(snap, records, site, at) || (kind === 'banners'
        && (!(snap.prefs.autoConsent && snap.prefs.autoConsent.enabled)
          || inForce(kindsOf(snap.pauses[site]).banners, records, snap.incognito, site, at))),
      local: (site) => CookieJarSite.isLocal(site),
      cooled: (site, rule) => {
        const record = snap.records[site];
        const cool = isObject(record) && isObject(record[COOL_KIND[rule]]) ? record[COOL_KIND[rule]].cool : null;
        return isObject(cool) && typeof cool[rule] === 'number' && cool[rule] > at;
      },
      deletedAt: (site) => (isObject(facts[site]) && typeof facts[site].deletedAt === 'number' ? facts[site].deletedAt : null),
    };
  }

  // The cookie names for a trip on a site at `at` (task-14-additions item 12): those Cookie
  // Jar deleted there in the last 2 minutes, oldest first. None when a sign-in URL committed
  // on the site, or a sign-in hold held it, in that time (PC28).
  function namesFor(facts, at) {
    if (!isObject(facts)) return [];
    const recent = (t) => typeof t === 'number' && t <= at && at - t <= RECENT_MS;
    if (recent(facts.signinAt) || (typeof facts.heldUntil === 'number' && facts.heldUntil >= at - RECENT_MS)) return [];
    return (Array.isArray(facts.names) ? facts.names : []).filter((entry) => Array.isArray(entry) && recent(entry[1])).map(([name]) => name);
  }

  // A trip: the automatic pause (CookieJarBreakage.pauseFor) and the site's record, written in
  // the trip's store at once; then, after the drain, the engine's styles leave the pages of
  // the site's tabs in that store: every style id for a stand-down, the banner's for banners.
  // R4's own tab is left out: the page check has taken the style off the documents it acted
  // in, on its verdict, whether or not it tripped (task-14-additions item 7). The tab of an
  // R1 to R3 trip shows the mark, its title naming the reason (CJTabs.markTrip, which reads
  // through the writer, so it is an effect too); R4's is marked by its page check, while
  // the page it judged is still shown. The trip's tab's report diagnostics note the
  // automatic pause and its reason, on the trip's site (CJReport), after the drain.
  async function tripped(trip, snap, m, tabId, at, effects) {
    const { site, kind, reason, rule } = trip;
    const names = namesFor(m.recent[halfOf(snap.incognito)][site], at);
    const { record, auto } = B.pauseFor(snap.records[site], kind, reason, at, names);
    snap.pauses = { ...snap.pauses, [site]: { ...kindsOf(snap.pauses[site]), [kind]: auto } };
    snap.records = capped({ ...snap.records, [site]: record });
    const { area, pausesKey, recordsKey } = storeOf(snap.incognito);
    await chrome.storage[area].set({ [pausesKey]: snap.pauses, [recordsKey]: snap.records });
    const exceptTabId = rule === 'R4' ? tabId : undefined;
    effects.push(() => CJPauses.removeEngineStylesForTopSite(site, snap.incognito, STYLE_IDS[kind], exceptTabId));
    if (rule !== 'R4') effects.push(() => CJTabs.markTrip(tabId));
    effects.push(() => CJReport.record(tabId, { kind: 'auto-pause', reason }, site));
    return trip;
  }

  // The first commit after a session restore or a tab discard: Chrome reported the tab
  // discarded since its last commit, or the tab's record knows no earlier top commit and none
  // came under this worker.
  function isRestored(m, records, tabId) {
    if (m.recent.discarded.includes(tabId)) return true;
    if (committed.has(tabId)) return false;
    const record = records[String(tabId)];
    return !(isObject(record) && typeof record.topCommittedAt === 'number');
  }

  // The rules' event for a tab's event.
  function eventOf(item) {
    const { type, site, at } = item;
    switch (type) {
      case 'commit': return {
        type, site, at, key: item.key, url: item.url, transition: item.transition, qualifiers: item.qualifiers, restored: item.restored,
      };
      case 'loaded': return { type, site, at, key: item.key };
      case 'error': return { type, site, at, key: item.key, error: item.error };
      case 'acted': return { type, site, at, by: item.by };
      case 'engine-done': return { type, site, at, platform: item.platform };
      default: return { type, site, at };
    }
  }

  // An event of one tab, to its window. A tab Chrome cannot read gets none, except a page
  // check's verdict, taken as incognito's with a window that is not kept.
  async function onTabEvent(item, m, cache, effects) {
    const verdict = item.type.startsWith('page-');
    const tab = await tabOf(cache, item.tabId);
    if (!tab && !verdict) return;
    const incognito = tab ? tab.incognito : true;
    const [snap, records] = await Promise.all([snapshotOf(cache, incognito), recordsOf(cache)]);
    observeHolds(m, snap, item.at);
    if (item.type === 'commit') {
      item.restored = isRestored(m, records, item.tabId);
      committed.add(item.tabId);
      if (m.recent.discarded.includes(item.tabId)) m.recent.discarded = m.recent.discarded.filter((id) => id !== item.tabId);
      if (item.signin && item.site) factsOf(m, incognito, item.site).signinAt = item.at;
    }
    const win = (tab && m.windows[item.tabId]) || B.emptyTab();
    const { win: next, trip } = B.onEvent(win, eventOf(item), ctxFor(m, snap, records, item.at));
    if (tab) {
      m.windows[item.tabId] = next;
      lastEvent.set(item.tabId, [item.at, ++counter]);
      dirty = true;
    }
    if (trip) item.result = await tripped(trip, snap, m, item.tabId, item.at, effects);
  }

  // A cookie of a site deleted by Cookie Jar, or set. Any deletion is the store's deletion of
  // the site (R2(a)); one not made by Reset also names a cookie for a report. Only a deletion
  // made as the site set the cookie, and a set after one, reach R2(b) (task-14-additions item
  // 11): in the windows of the store's tabs whose chain went through the site (item 5).
  async function onCookie(item, m, cache, effects) {
    const { incognito, site, change, at } = item;
    if (change === 'deleted') {
      const facts = factsOf(m, incognito, site);
      facts.deletedAt = at;
      if (item.source !== 'reset') addName(facts, item.name, at);
      dirty = true;
      if (item.source !== 'real-time') return;
    } else {
      const facts = m.recent[halfOf(incognito)][site];
      if (!isObject(facts) || typeof facts.deletedAt !== 'number' || at - facts.deletedAt > RECENT_MS) return;
    }
    for (const id of Object.keys(m.windows)) {
      const win = m.windows[id];
      if (!win || !win.chain.some((c) => c.site === site)) continue;
      const tabId = Number(id);
      const tab = cache.tabs.has(tabId) ? cache.tabs.get(tabId) : await tabOf(cache, tabId);
      if (!tab || tab.incognito !== incognito) continue;
      const [snap, records] = await Promise.all([snapshotOf(cache, incognito), recordsOf(cache)]);
      observeHolds(m, snap, at);
      const { win: next, trip } = B.onEvent(win, { type: 'cookie', site, name: item.name, change, at }, ctxFor(m, snap, records, at));
      m.windows[id] = next;
      lastEvent.set(tabId, [at, ++counter]);
      dirty = true;
      if (trip) await tripped(trip, snap, m, tabId, at, effects);
    }
  }

  function forget(tabId, m, cache) {
    cache.tabs.set(tabId, null);
    if (Object.hasOwn(m.windows, String(tabId))) {
      delete m.windows[tabId];
      dirty = true;
    }
    if (m.recent.discarded.includes(tabId)) {
      m.recent.discarded = m.recent.discarded.filter((id) => id !== tabId);
      dirty = true;
    }
    lastEvent.delete(tabId);
    committed.delete(tabId);
  }

  function discarded(tabId, m) {
    if (m.recent.discarded.includes(tabId)) return;
    m.recent.discarded = [...m.recent.discarded, tabId];
    dirty = true;
  }

  // ── Event inputs ─────────────────────────────────────────────────────────

  // The person's own top frame: outermost, and not a prerendering page.
  const topFrame = (details) => isObject(details) && details.parentFrameId === -1 && details.documentLifecycle !== 'prerender';
  const none = () => Promise.resolve(null);

  // Each tab's first URL: where its latest top-level navigation started, until its top frame
  // commits or the tab goes. R2(a) judges it with a redirect loop's error. Kept in memory: the
  // loop fails a moment after its first request, and a worker that starts in between judges
  // the URL Chrome reports alone (task-14-rulings-1, Q1).
  const firstUrls = new Map();

  // webNavigation.onBeforeNavigate: a top-level navigation starts at its URL. A sub-frame's,
  // or a prerendering page's, is not the tab's navigation.
  function onBeforeNavigate(details) {
    if (!topFrame(details) || typeof details.url !== 'string') return;
    firstUrls.set(details.tabId, details.url);
  }

  // webNavigation.onCommitted: a new top-level page, with its transition, its qualifiers and
  // whether it is the first after a restore or a discard (task-14-additions items 6 and 9).
  // Called before CJTabs.onTopCommit, so the tab's record is read as it was before this commit.
  function onCommitted(details) {
    if (!topFrame(details)) return none();
    firstUrls.delete(details.tabId);
    const url = typeof details.url === 'string' ? details.url : '';
    return enqueue({
      type: 'commit', tabId: details.tabId, site: webSiteOf(url), key: keyOf(url), url,
      transition: details.transitionType, qualifiers: details.transitionQualifiers, signin: isSigninUrl(url),
    });
  }

  // webNavigation.onCompleted: the tab's page has loaded. Chrome sends it after the page's commit.
  function onCompleted(details) {
    if (!topFrame(details)) return none();
    return enqueue({ type: 'loaded', tabId: details.tabId, site: webSiteOf(details.url), key: keyOf(details.url) });
  }

  // webNavigation.onErrorOccurred: a top-level navigation failed (R2(a)). For a redirect loop
  // Chrome reports the URL of the redirect it refused, the loop's 22nd (it follows 20
  // redirects and refuses the 21st), not the URL the navigation started at: in a loop between
  // two sites, often the site Cookie Jar did not break. So R2(a) judges the site of each, one
  // error event for each distinct site, the first URL's first (task-14-rulings-1, Q1). With
  // no first URL known, or one that is no web page (a worker that started meanwhile), the
  // reported URL alone. Chrome's own retries of a failed navigation, and a Reload of its
  // error page, start at the reported URL: their first URL is that one.
  // An accepted limit: in a loop through three sites started on A, both URLs are on A, so a
  // deletion on B or C is not seen. R2(b) cannot see it either, since nothing commits, and no
  // API short of webRequest shows the chain. Resolves to each judged site's result, the first
  // URL's first: its trip, or null.
  function onErrorOccurred(details) {
    if (!topFrame(details)) return Promise.resolve([]);
    const reported = typeof details.url === 'string' ? details.url : '';
    const first = details.error === REDIRECT_LIMIT ? firstUrls.get(details.tabId) : null;
    const urls = webSiteOf(first) && webSiteOf(first) !== webSiteOf(reported) ? [first, reported] : [reported];
    return Promise.all(urls.map((url) => enqueue({ type: 'error', tabId: details.tabId, site: webSiteOf(url), key: keyOf(url), error: details.error })));
  }

  // Cookie Jar acted on the tab's top site: 'engine' (optOut sent) or 'deletion' (F2).
  function acted(tabId, site, by) {
    if (!site) return none();
    return enqueue({ type: 'acted', tabId, site, by });
  }

  // The engine answered a banner of platform on the tab's site (R3). CJEngine sends no hide:
  // a hide stores no answer, so its banner coming back is no loop (task-14-round-1-findings,
  // finding 4).
  function engineDone(tabId, site, platform) {
    if (!site) return none();
    return enqueue({ type: 'engine-done', tabId, site, platform });
  }

  // A page check's verdict on the tab's page of site (R4): 'covered', 'locked' or 'blank'.
  // Resolves to the trip, {rule, kind, reason, site}, or null.
  function pageVerdict(tabId, site, verdict) {
    if (!site || !VERDICTS[verdict]) return none();
    return enqueue({ type: VERDICTS[verdict], tabId, site });
  }

  // Whether a set of site's cookie in the store could reach a window: only after Cookie Jar
  // deleted one of the site's cookies there in the last 2 minutes, which the mirror knows or a
  // deletion still queued may show. Every set is queued before the mirror is read.
  function mayRoute(incognito, site) {
    if (!mirror || pendingDeleted.has(deletionKey({ incognito, site }))) return true;
    const facts = mirror.recent[halfOf(incognito)][site];
    return isObject(facts) && typeof facts.deletedAt === 'number' && CJState.now() - facts.deletedAt <= RECENT_MS;
  }

  // A cookie of site in store storeId ('0' is the regular one) that Cookie Jar deleted
  // ('deleted', confirmed), or that was set ('set', cookies.onChanged). A deletion's source:
  // 'real-time' when it followed the cookie's set, 'sweep' when it judged cookies already
  // there, 'reset' for RESET_SITE's.
  function cookieEvent(storeId, site, name, change, source) {
    if (!site || (change !== 'deleted' && change !== 'set')) return none();
    const incognito = String(storeId || '0') !== '0';
    if (change === 'set' && !mayRoute(incognito, site)) return none();
    return enqueue({ type: 'cookie', incognito, site, name: String(name), change, source: change === 'deleted' ? source : undefined });
  }

  // tabs.onRemoved, and webNavigation.onTabReplaced for the tab replaced: its window goes, and
  // so does its first URL.
  function onTabRemoved(tabId) {
    firstUrls.delete(tabId);
    return enqueue({ type: 'removed', tabId });
  }

  // tabs.onUpdated: a tab Chrome discarded commits its page again when shown (restored).
  function onTabUpdated(tabId, changeInfo) {
    if (!isObject(changeInfo) || changeInfo.discarded !== true) return none();
    return enqueue({ type: 'discarded', tabId });
  }

  // The last incognito window closed (CJLifecycle.onWindowRemoved). Inside that writer task, so
  // it writes at once: the incognito store's facts go, the cookie events of that store still
  // queued go, and so do the windows of tabs no longer open (the incognito ones).
  async function purgeIncognito() {
    const m = await loadMirror();
    const dropped = pending.filter((item) => item.type === 'cookie' && item.incognito);
    pending = pending.filter((item) => !(item.type === 'cookie' && item.incognito));
    dropped.forEach((item) => item.resolve(null));
    for (const key of [...pendingDeleted.keys()]) if (key.startsWith('incognito|')) pendingDeleted.delete(key);
    m.recent.incognito = {};
    const open = await openTabIds();
    if (open) {
      for (const id of Object.keys(m.windows)) {
        if (open.has(Number(id))) continue;
        delete m.windows[id];
        lastEvent.delete(Number(id));
      }
      m.recent.discarded = m.recent.discarded.filter((id) => open.has(id));
    }
    dirty = true;
    await flushMirror();
  }

  // "Forget Cookie Jar's history" (FORGET_HISTORY, CJMessages), inside its writer task:
  // everything breakage has recorded goes, in both stores (task-22-additions items 1 and 2).
  // In memory: the events queued and not taken yet (each resolves to null), the tabs' windows
  // and the stores' last 2 minutes (the mirror, read again from storage by the next drain),
  // the 20-window order (lastEvent), the tabs committed under this worker and R2(a)'s first
  // URLs; and a drain that ran before it carries out none of its trips after it (epoch: no
  // style removal, mark or report event). In storage: the automatic pauses and the records
  // (local autoPauses and breakage, session incognitoAutoPauses and incognitoBreakage), and
  // session breakageTabs and breakageRecent. So a new loop builds its evidence from nothing.
  // It queues nothing on the writer, so it may be called inside a writer task, where no drain
  // is under way. Rejects when a removal fails.
  async function clear() {
    epoch += 1;
    const dropped = pending;
    pending = [];
    dropped.forEach((item) => item.resolve(null));
    pendingDeleted.clear();
    mirror = null;
    written[WINDOWS_KEY] = undefined;
    written[RECENT_KEY] = undefined;
    dirty = false;
    lastEvent.clear();
    counter = 0;
    committed.clear();
    firstUrls.clear();
    const regular = storeOf(false);
    const incognito = storeOf(true);
    await Promise.all([
      chrome.storage[regular.area].remove([regular.pausesKey, regular.recordsKey]),
      chrome.storage[incognito.area].remove([incognito.pausesKey, incognito.recordsKey, WINDOWS_KEY, RECENT_KEY]),
    ]);
  }

  return {
    AUTO_REASONS, onBeforeNavigate, onCommitted, onCompleted, onErrorOccurred, acted, cookieEvent, engineDone, pageVerdict,
    onTabRemoved, onTabUpdated, autoPauses, list, heldSites, clearSite, turnBackOn, markShown, expireOnCommit, reset, sweep,
    purgeIncognito, clear,
  };
})();
