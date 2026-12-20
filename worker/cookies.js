'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// Cookie deletion. A cookie the rule deletes (CookieJarRules.deleteReason, with the
// cookie classified by its own host) and that nothing holds (CookieJarPolicy.cookieHeld:
// a pause, a local site, a sign-in provider's domain, a tab whose state is unknown)
// waits in the queue (CookieJarQueue): 5 s, or while a top-level navigation involves its
// site, until that navigation ends (30 s at most). When it is due it is read again and
// both checks run again, behind every change already queued on the writer. Its removal,
// by its exact URL, store and partition, takes every cookie of that name the URL
// carries, so it goes ahead only if each of those passes both checks too. Each cookie
// counts only once Chrome no longer has it: in its store's stats (CJStats; the incognito
// store's never reach the disk), and on the badge of every tab of its store whose top
// site, or one of whose frame sites (spec 5.5, "Badge"), is the site of the cookie's own
// domain. Its partition plays no part. Batches run one at a time. The queue is in
// memory: a worker that stops drops it, and the next time the site sets the cookie it is
// queued again.
// A site's own analytics IDs that the mode alone deletes wait while a tab of their store is
// on the site, and are judged again as a sweep when the visit ends, or when its 24-hour window
// is released (CJVisits, story D8): a release's are exempt from the wait, when queued and when
// due, so the new window it begins spares none of them. The person's own rules (a chip, a
// pattern, the age rule) delete them at once (PC16).
// The breakage rules (CJBreakage) hear of every confirmed deletion, and whether Cookie
// Jar made it as the site set the cookie ('real-time') or judged cookies already there
// ('sweep'); of every cookie set after a deletion on its site; and of each tab whose own
// site lost a cookie outside analytics and advertising (F2). A stand-down automatic
// pause holds its site's cookies, as a sign-in hold does (spec 5.8, "Scope").
const CJCookies = (() => {
  // F2: a deletion of these is no action on the site (B10's Check: _ga's deletions pause nothing).
  const NOT_ACTED = new Set(['analytics', 'advertising']);

  const queue = CookieJarQueue.create();
  // A queued key -> the cookie it stands for: {name, domain, path, secure, storeId,
  // partitionKey, source, exempt}. source: 'real-time' when the site set it while queued, else
  // 'sweep' (task-14-additions item 11). exempt: a visit's 24-hour release queued it (consider).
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

  // The one reader of customRules (CJPolicy.readSetting): sync's; else an older install's
  // local copy, also when sync cannot be read (R58); no rules when neither holds them or can
  // be read. It only reads: CJLifecycle.copyLegacyLocal copies the local ones to sync.
  async function getCustomRules() {
    return (await CJPolicy.readSetting('customRules')) ?? { domains: [], maxAgeDays: null, blockedPatterns: [] };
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

  // The cookie's classification, the rule that deletes it (CookieJarRules.deleteReason: 'chip',
  // 'pattern', 'age', 'mode', or null), and whether it goes now: a deletion the mode alone
  // decided of a site's own analytics ID waits while a tab of its store is on the site
  // (CJVisits.defers, PC16), unless exempt (a visit's 24-hour release judges it).
  function judge(cookie, prefs, rules, compiledPatterns, now, exempt = false) {
    const host = hostOfCookie(cookie);
    const classification = CookieClassifier.classifyCookie(cookie, host);
    const reason = CookieJarRules.deleteReason(classification, prefs, rules, {
      name: cookie.name, domain: cookie.domain, site: CookieJarSite.siteOf(host),
      expirationDate: cookie.expirationDate, now, compiledPatterns,
    });
    const del = reason !== null && (exempt || !CJVisits.defers(cookie, reason, classification.category, (cookie.storeId || '0') !== '0'));
    return { classification, reason, del };
  }

  // What Cookie Jar holds back from deletion in a store (CJPauses.heldState), with the sites
  // a stand-down automatic pause holds there (CJBreakage.heldSites): their own cookies and
  // those partitioned under them, as a sign-in hold's. For queueing, an expired automatic
  // pause that a tab still relies on holds nothing: the deletion judges that (process).
  async function heldFor(storeId, { queueing = false } = {}) {
    const [held, autoSites] = await Promise.all([
      CJPauses.heldState(storeId), CJBreakage.heldSites(storeId, { reliance: !queueing }),
    ]);
    return { ...held, narrowSites: new Set([...held.narrowSites, ...autoSites]) };
  }

  // The store's holds (heldFor), for queueing only: a read in flight is shared. A deletion
  // re-checks against a read of its own (process).
  function holdsForQueueing(storeId) {
    if (!holdReads.has(storeId)) {
      holdReads.set(storeId, heldFor(storeId, { queueing: true }).finally(() => holdReads.delete(storeId)));
    }
    return holdReads.get(storeId);
  }

  // Queues the cookies the rule deletes and nothing holds, as seen now; source says why
  // they are judged ('real-time': the site has just set it; 'sweep': already there, as a
  // visit's end judges its site's analytics IDs, CJVisits). exempt: a visit's 24-hour release
  // judges them (CJVisits), which the visit's wait does not hold back, now or when they are
  // due (process): the window it begins spares none of them. A cookie queued as the site set
  // it stays so, and one queued exempt stays so. The timer is set even when a later cookie
  // fails, for those queued before it.
  async function consider(cookies, source, { exempt = false } = {}) {
    const now = CJState.now();
    if (!cookies.length) return;
    try {
      const [prefs, rules] = await Promise.all([CJPolicy.getPrefs(), getCustomRules()]);
      const compiledPatterns = CookieJarRules.compilePatterns(rules);
      const holds = new Map();
      for (const cookie of cookies) {
        if (!judge(cookie, prefs, rules, compiledPatterns, now, exempt).del) continue;
        const storeId = cookie.storeId || '0';
        if (!holds.has(storeId)) holds.set(storeId, holdsForQueueing(storeId));
        if (CookieJarPolicy.cookieHeld(cookie, await holds.get(storeId))) continue;
        const key = keyOf(cookie);
        const queued = refs.get(key);
        refs.set(key, {
          name: cookie.name, domain: cookie.domain, path: cookie.path || '/', secure: Boolean(cookie.secure),
          storeId, partitionKey: cookie.partitionKey,
          source: queued && queued.source === 'real-time' ? 'real-time' : source,
          exempt: exempt || Boolean(queued && queued.exempt),
        });
        queue.add(key, CookieJarSite.siteOf(hostOfCookie(cookie)), now);
      }
    } finally {
      schedule();
    }
  }

  // One timer, for the next item due; none while nothing waits. It is process's only
  // caller: a batch it starts while another runs waits for that one, then takes what
  // is due at the time it starts. A batch that rejects is logged, and the chain goes on
  // (as the writer's does), so one failure cannot stop deletion for the worker's life.
  function schedule() {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const now = CJState.now();
    const at = queue.nextDueAt(now);
    if (at === null) return;
    timer = setTimeout(() => {
      timer = null;
      batches = batches.then(() => process(CJState.now())).catch((e) => {
        console.warn('Cookie Jar: cookie deletion failed', e);
      });
    }, Math.max(0, at - now));
  }

  // A cookie set (a removal changes nothing): queued if the rule deletes it and nothing
  // holds it, as the site's set ('real-time'). The breakage rules hear of the set first: a
  // cookie set again after Cookie Jar deleted one of its site's is a loop's evidence
  // (R2(b)). A visit of its site whose window has passed its 24 hours has the window
  // released, and goes on with a new one (CJVisits.onCookieSet). Never rejects.
  async function onChanged({ removed, cookie } = {}) {
    if (removed || !cookie) return;
    CJBreakage.cookieEvent(cookie.storeId || '0', CookieJarSite.siteOf(hostOfCookie(cookie)), cookie.name, 'set');
    const visit = CJVisits.onCookieSet(cookie, CJState.now());
    try {
      await consider([cookie], 'real-time');
    } catch (e) {
      console.warn('Cookie Jar: could not queue a cookie', e);
    }
    await visit;
  }

  // The cookies a request to the page carries, from the tab's store and every
  // partition, queued as a set cookie is, as a sweep; none on a sign-in provider's page.
  async function applyPreferences(url, tabId) {
    if (!/^https?:\/\//i.test(url || '') || CookieJarSigninList.isProviderHost(CookieJarSite.hostOf(url))) return;
    try {
      const storeId = await storeIdFor(tabId);
      await consider(await chrome.cookies.getAll({ url, storeId, partitionKey: {} }), 'sweep');
    } catch (e) {
      console.warn('Cookie Jar: could not apply the preferences', e);
    }
  }

  // A site's cookies in one store: its own, on any of its hosts and paths, and those
  // partitioned under it, for https and http. A partition key Chrome refuses (an http one,
  // in some versions) reads nothing.
  async function siteCookies(site, storeId) {
    const partitioned = async (topLevelSite) => {
      try {
        return await chrome.cookies.getAll({ partitionKey: { topLevelSite }, storeId });
      } catch (_) {
        return [];
      }
    };
    const lists = await Promise.all([
      chrome.cookies.getAll({ domain: site, storeId }), partitioned(`https://${site}`), partitioned(`http://${site}`),
    ]);
    return lists.flat();
  }

  // A site's cookies in one store (siteCookies), whatever tab shows them, queued as set
  // cookies are, as a sweep. A sign-in hold's end has them judged again (CJHolds): while it
  // held, nothing queued them. Never rejects.
  async function applyToSite(site, storeId) {
    try {
      await consider(await siteCookies(site, storeId), 'sweep');
    } catch (e) {
      console.warn("Cookie Jar: could not judge a site's cookies again", e);
    }
  }

  // RESET_SITE (CJBreakage.reset; PC13): every cookie of a site in one store goes
  // (siteCookies), whatever holds it, so a site still looping while paused starts clean. A
  // cookie whose removal would take one of another site's too stays. Each confirmed deletion
  // reaches the breakage rules as Reset's ('reset': no loop's evidence, no name kept); none
  // is counted on a badge or in the stats. With only, a test of each cookie, just the cookies
  // it passes go, and a removal that would take one it does not pass too is skipped: Choose
  // again deletes the site's consent state that way (CJBannersOff). Resolves to the number
  // deleted; never rejects.
  async function clearSiteCookies(site, storeId, { only = () => true } = {}) {
    // A cookie of the site: its own, or one partitioned under it.
    const ofSite = (c) => CookieJarSite.siteOf(c.partitionKey ? c.partitionKey.topLevelSite : hostOfCookie(c)) === site;
    let cookies = [];
    try {
      cookies = (await siteCookies(site, storeId)).filter(only);
    } catch (e) {
      console.warn("Cookie Jar: could not read a site's cookies", e);
    }
    let deleted = 0;
    for (const cookie of cookies) {
      try {
        const details = detailsOf({
          name: cookie.name, domain: cookie.domain, path: cookie.path || '/', secure: Boolean(cookie.secure),
          storeId: cookie.storeId || storeId, partitionKey: cookie.partitionKey,
        });
        const reach = await reachOf(details);
        // Gone already (the removal of one of its siblings took it), or not the site's alone,
        // or not all passed by only.
        if (!reach.some((c) => keyOf(c) === keyOf(cookie)) || !reach.every((c) => ofSite(c) && only(c))) continue;
        await chrome.cookies.remove(details);
        const left = new Set((await reachOf(details)).map(keyOf));
        for (const c of reach) {
          if (left.has(keyOf(c))) continue;
          deleted += 1;
          CJBreakage.cookieEvent(c.storeId || storeId, CookieJarSite.siteOf(hostOfCookie(c)), c.name, 'deleted', 'reset');
        }
      } catch (e) {
        console.warn('Cookie Jar: could not delete a cookie', e);
      }
    }
    return deleted;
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

  // A tab's top site: the record's, else its URL's, when the record does not know its page yet.
  function topSiteOf(tab, records) {
    const record = records[String(tab.id)];
    return (record && record.topSite) || CookieJarSite.siteOf(tab.url);
  }

  // The sites a tab's deletions are counted for (spec 5.5, "Badge"): its top site
  // (topSiteOf), and the sites its frames show (the record's frameSites).
  function sitesOf(tab, records) {
    const record = records[String(tab.id)];
    return new Set([topSiteOf(tab, records), ...((record && record.frameSites) || [])].filter(Boolean));
  }

  // Confirmed deletions ({cookie, category, rule, source}): to the breakage rules, each with
  // the source of the removal that took it; on the badge of each tab of the cookie's store
  // (regular tabs for '0', incognito ones otherwise) whose top site, or one of whose frame
  // sites, is the cookie's site, one refresh per tab (showDeleted joins them), and in that
  // tab's report diagnostics, by category and rule, with its name, for the tab's top site
  // (CJReport); as Cookie Jar's action on each such tab whose top site it is, outside
  // analytics and advertising (F2), once per tab; and in the stats of its store, with the
  // site of its own domain (CJStats, which writes them later).
  async function count(deleted) {
    if (!deleted.length) return;
    for (const { cookie, source } of deleted) {
      CJBreakage.cookieEvent(cookie.storeId || '0', CookieJarSite.siteOf(hostOfCookie(cookie)), cookie.name, 'deleted', source);
    }
    let tabs = [];
    try { tabs = await chrome.tabs.query({}); } catch (_) { /* no badge to count on */ }
    let records = {};
    try { records = (await CJTabs.getTabs()) || {}; } catch (_) { /* their URLs tell */ }
    const sites = new Map(tabs.map((tab) => [tab.id, sitesOf(tab, records)]));
    // tabId -> the tab's top site, where a deletion was an action.
    const acted = new Map();
    for (const { cookie, category, rule } of deleted) {
      const incognito = (cookie.storeId || '0') !== '0';
      const site = CookieJarSite.siteOf(cookie.domain);
      for (const tab of tabs) {
        if (Boolean(tab.incognito) !== incognito || !site) continue;
        if (sites.get(tab.id).has(site)) {
          showDeleted(tab.id, 1);
          CJReport.deleted(tab.id, { category, rule, name: cookie.name, site: topSiteOf(tab, records) });
        }
        if (!NOT_ACTED.has(category) && topSiteOf(tab, records) === site) acted.set(tab.id, site);
      }
    }
    for (const [tabId, site] of acted) CJBreakage.acted(tabId, site, 'deletion');
    for (const storeId of new Set(deleted.map(({ cookie }) => cookie.storeId || '0'))) {
      CJStats.add(storeId, deleted.filter(({ cookie }) => (cookie.storeId || '0') === storeId)
        .map(({ cookie, category }) => ({ category, site: CookieJarSite.siteOf(hostOfCookie(cookie)) })));
    }
  }

  // One batch (the timer's, one at a time): deletes the items due at now, each one still
  // there, that nothing holds and the rule still deletes, when every other cookie its
  // removal takes passes the same checks. An item a visit's 24-hour release queued is
  // judged, with the cookies its removal takes (of its name, and so its site's), exempt from
  // the visit's wait (consider). The holds are read once per store, behind every change
  // already queued on the writer (a pause asked for before the batch counts); the patterns
  // compiled once. Never rejects.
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
          if (!holds.has(ref.storeId)) holds.set(ref.storeId, heldFor(ref.storeId));
          const held = await holds.get(ref.storeId);
          if (CookieJarPolicy.cookieHeld(fresh, held)) continue;
          const { classification, reason, del } = judge(fresh, prefs, rules, compiledPatterns, now, ref.exempt);
          if (!del) continue;
          // The removal takes every cookie in reach: key -> the category of each, and the rule
          // that deletes it, once it may go.
          const verdicts = new Map([[keyOf(fresh), { category: classification.category, rule: reason }]]);
          const reach = await reachOf(details);
          // The queued cookie gone by now (fresh may be an older sibling: get gives the
          // first the URL carries): nothing is removed or counted; a sibling goes with
          // an item of its own.
          if (!reach.some((c) => keyOf(c) === keyOf(ref))) continue;
          let kept = false;
          for (const other of reach) {
            if (verdicts.has(keyOf(other))) continue;
            if (CookieJarPolicy.cookieHeld(other, held)) { kept = true; break; }
            const verdict = judge(other, prefs, rules, compiledPatterns, now, ref.exempt);
            if (!verdict.del) { kept = true; break; }
            verdicts.set(keyOf(other), { category: verdict.classification.category, rule: verdict.reason });
          }
          if (kept) continue;
          await chrome.cookies.remove(details);
          const left = new Set((await reachOf(details)).map(keyOf));
          for (const c of reach) {
            if (!left.has(keyOf(c))) deleted.push({ cookie: c, ...verdicts.get(keyOf(c)), source: ref.source });
          }
        } catch (e) {
          console.warn('Cookie Jar: could not delete a cookie', e);
        }
      }
      await count(deleted);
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
    getCustomRules, storeIdFor, consider, onChanged, applyPreferences, applyToSite, clearSiteCookies,
    onBeforeNavigate, onNavigationCommitted, onNavigationFailed,
    // tabs.onRemoved, and webNavigation.onTabReplaced for the tab replaced.
    onTabGone: endNavigation,
  };
})();
