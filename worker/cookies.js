'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// Cookie deletion. A cookie the rule deletes (CookieJarRules.shouldDelete, with the
// cookie classified by its own host) and that nothing holds (CookieJarPolicy.cookieHeld:
// a pause, a local site, a sign-in provider's domain, a tab whose state is unknown)
// waits in the queue (CookieJarQueue): 5 s, or while a top-level navigation involves its
// site, until that navigation ends (30 s at most). When it is due it is read again and
// both checks run again; then it is removed by its exact URL, store and partition, and
// counts only once Chrome no longer has it: on the badge of the tabs showing its host,
// and in the local log for the regular store only. The queue is in memory: a worker
// that stops drops it, and the next time the site sets the cookie it is queued again.
const CJCookies = (() => {
  const LOG_CAP = 50000;

  const queue = CookieJarQueue.create();
  // A queued key -> the cookie it stands for: {name, domain, path, secure, storeId, partitionKey}.
  const refs = new Map();
  // The one timer, set for the next item due; null while nothing waits.
  let timer = null;
  // tabId -> the number of the navigation in flight in its top frame.
  const navigations = new Map();
  let lastNavigation = 0;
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

  // Queues the cookies the rule deletes and nothing holds, as seen now.
  async function consider(cookies) {
    const now = CJState.now();
    if (!cookies.length) return;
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
    schedule();
  }

  // One timer, for the next item due; none while nothing waits.
  function schedule() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const now = CJState.now();
    const at = queue.nextDueAt(now);
    if (at === null) return;
    timer = setTimeout(() => {
      timer = null;
      process(CJState.now());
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

  // Confirmed deletions: on the badge of each tab of the cookie's store that shows the
  // cookie's host, and, for the regular store only, in the log (time now).
  async function count(deleted, now) {
    if (!deleted.length) return;
    let tabs = [];
    try { tabs = await chrome.tabs.query({}); } catch (_) { /* no badge to count on */ }
    const perTab = new Map();
    for (const { ref } of deleted) {
      const host = hostOfCookie(ref);
      const incognito = ref.storeId !== '0';
      for (const tab of tabs) {
        if (Boolean(tab.incognito) !== incognito || CookieJarSite.hostOf(tab.url) !== host) continue;
        perTab.set(tab.id, (perTab.get(tab.id) || 0) + 1);
      }
    }
    for (const [tabId, n] of perTab) showDeleted(tabId, n);
    await appendBlockedLog(deleted.filter(({ ref }) => ref.storeId === '0')
      .map(({ ref, category }) => ({ ts: now, domain: hostOfCookie(ref), category })));
  }

  // Deletes the items due at now: each one still there, that nothing holds and the rule
  // still deletes. The holds are read once per store, the patterns compiled once.
  // Never rejects.
  async function process(now) {
    const batch = queue.takeDue(now).map(({ key }) => {
      const ref = refs.get(key);
      refs.delete(key);
      return ref;
    }).filter(Boolean);
    schedule();
    if (!batch.length) return;
    try {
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
          if (CookieJarPolicy.cookieHeld(fresh, await holds.get(ref.storeId))) continue;
          const { classification, del } = judge(fresh, prefs, rules, compiledPatterns, now);
          if (!del) continue;
          await chrome.cookies.remove(details);
          if ((await chrome.cookies.get(details)) !== null) continue;
          deleted.push({ ref, category: classification.category });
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
    const mine = ++lastNavigation;
    navigations.set(details.tabId, mine);
    let topSite = null;
    try { topSite = CookieJarSite.siteOf((await chrome.tabs.get(details.tabId)).url); } catch (_) { /* tab gone */ }
    if (navigations.get(details.tabId) !== mine) return; // it ended, or another began, meanwhile
    queue.setNavigation(details.tabId, [topSite, CookieJarSite.siteOf(details.url)].filter(Boolean));
    schedule();
  }

  // The tab's top-level navigation committed (onCommitted) or failed (onErrorOccurred).
  function onNavigationEnd(details) {
    if (!outermost(details)) return;
    navigations.delete(details.tabId);
    queue.setNavigation(details.tabId, null);
    schedule();
  }

  return { getCustomRules, storeIdFor, onChanged, applyPreferences, process, onBeforeNavigate, onNavigationEnd };
})();
