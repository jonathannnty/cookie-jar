'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// Cookie deletion. A cookie the rule deletes (CookieJarRules.shouldDelete, with the
// cookie classified by its own host) and that nothing holds (CookieJarPolicy.cookieHeld:
// a pause, a local site, a sign-in provider's domain, a tab whose state is unknown)
// waits in the queue (CookieJarQueue): 5 s, or while a top-level navigation involves its
// site, until that navigation ends (30 s at most). When it is due it is read again and
// both checks run again, behind every change already queued on the writer. Its removal,
// by its exact URL, store and partition, takes every cookie of that name the URL
// carries, so it goes ahead only if each of those passes both checks too. Each cookie
// counts only once Chrome no longer has it: in the local log for the regular store
// only, and on the badge of every tab of its store whose top host the cookie's own
// domain matches. Its partition plays no part, so a partitioned or other third-party
// cookie counts only on a tab on its own domain, never on the page that embeds it, as
// in 1.1.2. Batches run one at a time. The queue is in memory: a worker that stops
// drops it, and the next time the site sets the cookie it is queued again.
const CJCookies = (() => {
  const LOG_CAP = 50000;

  const queue = CookieJarQueue.create();
  // A queued key -> the cookie it stands for: {name, domain, path, secure, storeId, partitionKey}.
  const refs = new Map();
  // The one timer, set for the next item due; null while nothing waits.
  let timer = null;
  // The batch running, or the last one waiting to: a batch starts once the one before
  // it is done (process never rejects).
  let batches = Promise.resolve();
  // tabId -> the navigation in flight in its top frame: {url}, the URL it started with.
  const navigations = new Map();
  // storeId -> the hold read in flight for queueing, which cookies set meanwhile share.
  const holdReads = new Map();
  // tabId -> deletions waiting for the tab's pending badge refresh.
  const toShow = new Map();

  const hostOfCookie = (cookie) => String(cookie.domain || '').replace(/^\./, '');

  // The one reader of customRules: sync; else 1.1.2's local copy, copied to sync once.
  async function getCustomRules() {
    try {
      const sync = await chrome.storage.sync.get('customRules');
      if (sync.customRules) return sync.customRules;
      const local = await chrome.storage.local.get('customRules');
      if (local.customRules) {
        await chrome.storage.sync.set({ customRules: local.customRules });
      }
      return local.customRules || { domains: [], maxAgeDays: null, blockedPatterns: [] };
    } catch {
      return { domains: [], maxAgeDays: null, blockedPatterns: [] };
    }
  }

  // The store of the tab's cookies: '0' (regular) without a tab, or when Chrome cannot say.
  async function storeIdFor(tabId) {
    if (tabId === undefined || tabId === null) return '0';
    try {
      const store = (await chrome.cookies.getAllCookieStores()).find((s) => s.tabIds.includes(tabId));
      return store ? store.id : '0';
    } catch (_) {
      return '0';
    }
  }

  const keyOf = (cookie) => [cookie.storeId || '0', cookie.domain, cookie.path, cookie.name,
    (cookie.partitionKey && cookie.partitionKey.topLevelSite) || ''].join('|');

  // What reaches exactly this cookie in cookies.get and cookies.remove.
  function detailsOf(ref) {
    const url = (ref.secure ? 'https://' : 'http://') + hostOfCookie(ref) + ref.path;
    const details = { url, name: ref.name, storeId: ref.storeId };
    if (ref.partitionKey) details.partitionKey = ref.partitionKey;
    return details;
  }

  // Every cookie cookies.remove(details) takes (Chromium 149): each of that name the URL
  // carries, host-only or on a parent domain, unpartitioned or, for a partitioned
  // removal, in its partition.
  async function reachOf(details) {
    const site = details.partitionKey ? details.partitionKey.topLevelSite : null;
    const all = await chrome.cookies.getAll({
      url: details.url, name: details.name, storeId: details.storeId, partitionKey: {},
    });
    return all.filter((c) => !c.partitionKey || (site !== null && c.partitionKey.topLevelSite === site));
  }

  // The cookie's classification, and whether the rule deletes it.
  function judge(cookie, prefs, rules, compiledPatterns, now) {
    const host = hostOfCookie(cookie);
    const classification = CookieClassifier.classifyCookie(cookie, host);
    const del = CookieJarRules.shouldDelete(classification, prefs, rules, {
      name: cookie.name, domain: cookie.domain, site: CookieJarSite.siteOf(host),
      expirationDate: cookie.expirationDate, now, compiledPatterns,
    });
    return { classification, del };
  }

  // The store's holds (CJPauses.heldState), for queueing only: a read in flight is
  // shared. A deletion re-checks against a read of its own (process).
  function holdsForQueueing(storeId) {
    if (!holdReads.has(storeId)) {
      holdReads.set(storeId, CJPauses.heldState(storeId).finally(() => holdReads.delete(storeId)));
    }
    return holdReads.get(storeId);
  }

  // Queues the cookies the rule deletes and nothing holds, as seen now. The timer is
  // set even when a later cookie fails, for those queued before it.
  async function consider(cookies) {
    const now = CJState.now();
    if (!cookies.length) return;
    try {
      const [prefs, rules] = await Promise.all([CJPolicy.getPrefs(), getCustomRules()]);
      const compiledPatterns = CookieJarRules.compilePatterns(rules);
      const holds = new Map();
      for (const cookie of cookies) {
        if (!judge(cookie, prefs, rules, compiledPatterns, now).del) continue;
        const storeId = cookie.storeId || '0';
        if (!holds.has(storeId)) holds.set(storeId, holdsForQueueing(storeId));
        if (CookieJarPolicy.cookieHeld(cookie, await holds.get(storeId))) continue;
        const key = keyOf(cookie);
        refs.set(key, {
          name: cookie.name, domain: cookie.domain, path: cookie.path || '/', secure: Boolean(cookie.secure),
          storeId, partitionKey: cookie.partitionKey,
        });
        queue.add(key, CookieJarSite.siteOf(hostOfCookie(cookie)), now);
      }
    } finally {
      schedule();
    }
  }

  // One timer, for the next item due; none while nothing waits. It is process's only
  // caller: a batch it starts while another runs waits for that one, then takes what
  // is due at the time it starts.
  function schedule() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const now = CJState.now();
    const at = queue.nextDueAt(now);
    if (at === null) return;
    timer = setTimeout(() => {
      timer = null;
      batches = batches.then(() => process(CJState.now()));
    }, Math.max(0, at - now));
  }

  // A cookie set (a removal changes nothing): queued if the rule deletes it and nothing
  // holds it. Never rejects.
  async function onChanged({ removed, cookie } = {}) {
    if (removed || !cookie) return;
    try {
      await consider([cookie]);
    } catch (e) {
      console.warn('Cookie Jar: could not queue a cookie', e);
    }
  }

  // The cookies a request to the page carries, from the tab's store and every
  // partition, queued as a set cookie is; none on a sign-in provider's page.
  async function applyPreferences(url, tabId) {
    if (!/^https?:\/\//i.test(url || '') || CookieJarSigninList.isProviderHost(CookieJarSite.hostOf(url))) return;
    try {
      const storeId = await storeIdFor(tabId);
      await consider(await chrome.cookies.getAll({ url, storeId, partitionKey: {} }));
    } catch (e) {
      console.warn('Cookie Jar: could not apply the preferences', e);
    }
  }

  // Appends to local.blockedLog through the writer, keeping the last LOG_CAP entries.
  function appendBlockedLog(entries) {
    if (!entries.length) return Promise.resolve();
    return CJState.writer.run(async () => {
      const stored = await CJState.get('local', 'blockedLog', []);
      const log = Array.isArray(stored) ? stored : [];
      log.push(...entries);
      if (log.length > LOG_CAP) log.splice(0, log.length - LOG_CAP);
      await chrome.storage.local.set({ blockedLog: log });
    });
  }

  // Adds count deletions to the tab's badge (CJTabs.addBlocked). A refresh asked for
  // while one is pending joins it, so a burst of deletions queues one refresh per tab.
  function showDeleted(tabId, count) {
    const pending = toShow.has(tabId);
    toShow.set(tabId, (toShow.get(tabId) || 0) + count);
    if (pending) return;
    // Pending until the writer reaches this point, behind the work already queued.
    CJState.writer.run(() => {}).then(() => {
      const total = toShow.get(tabId);
      toShow.delete(tabId);
      return CJTabs.addBlocked(tabId, total);
    }).catch(() => {});
  }

  // Whether the cookie's own domain matches host: host is its domain or, unless the
  // cookie is host-only, a subdomain of it. The cookie's partition plays no part.
  function domainMatches(host, cookie) {
    const domain = hostOfCookie(cookie);
    const hostOnly = typeof cookie.hostOnly === 'boolean' ? cookie.hostOnly : !String(cookie.domain || '').startsWith('.');
    return host === domain || (!hostOnly && host.endsWith('.' + domain));
  }

  // Confirmed deletions ({cookie, category}): on the badge of each tab of the cookie's
  // store (regular tabs for '0', incognito ones otherwise) whose top host its domain
  // matches, one refresh per tab (showDeleted joins them), and, for the regular store
  // only, in the log (time now).
  async function count(deleted, now) {
    if (!deleted.length) return;
    let tabs = [];
    try { tabs = await chrome.tabs.query({}); } catch (_) { /* no badge to count on */ }
    for (const { cookie } of deleted) {
      const incognito = (cookie.storeId || '0') !== '0';
      for (const tab of tabs) {
        const host = CookieJarSite.hostOf(tab.url);
        if (Boolean(tab.incognito) === incognito && host && domainMatches(host, cookie)) showDeleted(tab.id, 1);
      }
    }
    await appendBlockedLog(deleted.filter(({ cookie }) => (cookie.storeId || '0') === '0')
      .map(({ cookie, category }) => ({ ts: now, domain: hostOfCookie(cookie), category })));
  }

  // One batch (the timer's, one at a time): deletes the items due at now, each one still
  // there, that nothing holds and the rule still deletes, when every other cookie its
  // removal takes passes the same checks. The holds are read once per store, behind
  // every change already queued on the writer (a pause asked for before the batch
  // counts); the patterns compiled once. Never rejects.
  async function process(now) {
    const batch = queue.takeDue(now).map(({ key }) => {
      const ref = refs.get(key);
      refs.delete(key);
      return ref;
    }).filter(Boolean);
    schedule();
    if (!batch.length) return;
    try {
      // Behind every change already queued on the writer. process never runs inside a
      // writer task, so this cannot wait for itself.
      await CJState.writer.run(() => {});
      const [prefs, rules] = await Promise.all([CJPolicy.getPrefs(), getCustomRules()]);
      const compiledPatterns = CookieJarRules.compilePatterns(rules);
      const holds = new Map();
      const deleted = [];
      for (const ref of batch) {
        try {
          const details = detailsOf(ref);
          const fresh = await chrome.cookies.get(details);
          if (!fresh) continue;
          if (!holds.has(ref.storeId)) holds.set(ref.storeId, CJPauses.heldState(ref.storeId));
          const held = await holds.get(ref.storeId);
          if (CookieJarPolicy.cookieHeld(fresh, held)) continue;
          const { classification, del } = judge(fresh, prefs, rules, compiledPatterns, now);
          if (!del) continue;
          // The removal takes every cookie in reach: key -> category of each, once it may go.
          const categories = new Map([[keyOf(fresh), classification.category]]);
          const reach = await reachOf(details);
          // The queued cookie gone by now (fresh may be an older sibling: get gives the
          // first the URL carries): nothing is removed or counted; a sibling goes with
          // an item of its own.
          if (!reach.some((c) => keyOf(c) === keyOf(ref))) continue;
          let kept = false;
          for (const other of reach) {
            if (categories.has(keyOf(other))) continue;
            if (CookieJarPolicy.cookieHeld(other, held)) { kept = true; break; }
            const verdict = judge(other, prefs, rules, compiledPatterns, now);
            if (!verdict.del) { kept = true; break; }
            categories.set(keyOf(other), verdict.classification.category);
          }
          if (kept) continue;
          await chrome.cookies.remove(details);
          const left = new Set((await reachOf(details)).map(keyOf));
          for (const c of reach) {
            if (!left.has(keyOf(c))) deleted.push({ cookie: c, category: categories.get(keyOf(c)) });
          }
        } catch (e) {
          console.warn('Cookie Jar: could not delete a cookie', e);
        }
      }
      await count(deleted, now);
    } catch (e) {
      console.warn('Cookie Jar: cookie deletion failed', e);
    }
  }

  // The person's own navigation: in an outermost frame, and not a prerender.
  const outermost = (details) => details.parentFrameId === -1 && details.documentLifecycle !== 'prerender';

  // A top-level navigation starts: until it ends, the deletions of the tab's site and of
  // the site it goes to wait (30 s at most).
  async function onBeforeNavigate(details) {
    if (!outermost(details)) return;
    const mine = { url: details.url };
    navigations.set(details.tabId, mine);
    let topSite = null;
    try { topSite = CookieJarSite.siteOf((await chrome.tabs.get(details.tabId)).url); } catch (_) { /* tab gone */ }
    if (navigations.get(details.tabId) !== mine) return; // it ended, or another began, meanwhile
    queue.setNavigation(details.tabId, [topSite, CookieJarSite.siteOf(details.url)].filter(Boolean));
    schedule();
  }

  // The tab has no navigation in flight: the deletions it held back are due again.
  function endNavigation(tabId) {
    navigations.delete(tabId);
    queue.setNavigation(tabId, null);
    schedule();
  }

  // webNavigation.onCommitted: the tab's top-level navigation, whichever it was, ended.
  function onNavigationCommitted(details) {
    if (outermost(details)) endNavigation(details.tabId);
  }

  // webNavigation.onErrorOccurred: a top-level navigation failed. It ends the one in
  // flight only if it is that one (the URL it started with): a navigation another
  // replaced reports its error after the new one began.
  function onNavigationFailed(details) {
    const current = navigations.get(details.tabId);
    if (outermost(details) && current && current.url === details.url) endNavigation(details.tabId);
  }

  return {
    getCustomRules, storeIdFor, onChanged, applyPreferences,
    onBeforeNavigate, onNavigationCommitted, onNavigationFailed,
    // tabs.onRemoved, and webNavigation.onTabReplaced for the tab replaced.
    onTabGone: endNavigation,
  };
})();
