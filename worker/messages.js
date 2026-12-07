'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// Answers the messages of the popup, options and full page; the engine's go to
// CJEngine. Nothing here deletes a cookie: deletion is CJCookies's alone.
const CJMessages = (() => {
  // The cookies a request to the page carries, from the tab's store (store '0'
  // without a tab) and every partition, classified by the page's host. Without their
  // values: the popup never shows one.
  async function pageCookies(url, tabId) {
    const host = CookieJarSite.hostOf(url);
    if (!host) return [];
    try {
      const storeId = await CJCookies.storeIdFor(tabId);
      const cookies = await chrome.cookies.getAll({ url, storeId, partitionKey: {} });
      return cookies.map(({ value: _value, ...cookie }) => ({
        ...cookie, classification: CookieClassifier.classifyCookie(cookie, host),
      }));
    } catch (_) {
      return [];
    }
  }

  // The tab's record, read behind every change already queued on the writer. Never from
  // inside a writer task.
  const recordOf = (tabId) => CJState.writer.run(() => CJTabs.getTab(tabId));

  // Whether the page in the record's top document has reported (content.js or the
  // engine): the record holds a doc for it.
  const reported = (record) => Boolean(record && record.topDocumentId && record.docs[record.topDocumentId]);

  // How long a page has to answer the probe, as CJLifecycle's own gives it.
  const PROBE_TIMEOUT_MS = 500;

  // Whether Chrome lets a script run in the tab's page: 'ok', 'refused', or 'busy' when
  // the page has not answered within PROBE_TIMEOUT_MS (it is there, but busy).
  async function probe(tabId) {
    const answered = (async () => {
      try {
        await chrome.scripting.executeScript({ target: { tabId }, func: () => 1 });
        return 'ok';
      } catch (_) {
        return 'refused';
      }
    })();
    let timer;
    const busy = new Promise((resolve) => { timer = setTimeout(() => resolve('busy'), PROBE_TIMEOUT_MS); });
    try {
      return await Promise.race([answered, busy]);
    } finally {
      clearTimeout(timer);
    }
  }

  // The policy's decision for the tab's page, as CJPolicy.forTab gives it. A web page
  // that has not reported is probed first: when Chrome refuses the probe, Cookie Jar has
  // no access to the page; else (a busy page too) content.js goes in again
  // (CJLifecycle.reinjectTab, which flags the tab and does not wait for the
  // injection), and the tab stands down (tab-unknown) until content.js reports. So
  // the decision comes within about a second, however busy the page. A sign-in
  // provider's page is never probed: Cookie Jar's scripts stay out of it.
  async function decisionFor(tabId, url) {
    const web = /^https?:\/\//i.test(url || '') && !CookieJarSigninList.isProviderHost(CookieJarSite.hostOf(url));
    if (web && !reported(await recordOf(tabId))) {
      if (await probe(tabId) === 'refused') return CookieJarPolicy.decide({ url, topUrl: url, now: CJState.now(), access: 'none' });
      await CJLifecycle.reinjectTab(tabId);
    }
    return CJPolicy.forTab(tabId);
  }

  // Whether the tab's page is a sign-in page by its shape alone, as the policy's
  // structural signin-page reason is (CJHolds.structuralSignin).
  async function structuralPage(tabId) {
    try {
      return CJHolds.structuralSignin((await chrome.tabs.get(tabId)).url);
    } catch (_) {
      return false; // gone
    }
  }

  // Why a banner was left alone, in the order spec 5.9 names them.
  const LEFT_ALONE = ['typing', 'paused', 'snoozed', 'holding'];

  // The notes under the status line: each reason a banner on the page was left alone
  // for; while the site is paused, the other sites the tab's frames show now
  // (CJTabs.showingSites, read without writing), which the pause holds too; and in
  // incognito, that Cookie Jar's restart reset the session's pauses.
  async function notesFor(tabId, site, incognito, paused) {
    const [record, meta, showing] = await Promise.all([
      recordOf(tabId), CJState.get('session', 'meta', null), paused ? CJTabs.showingSites(tabId) : null,
    ]);
    const docs = Object.values((record && record.docs) || {});
    const notes = LEFT_ALONE.filter((why) => docs.some((doc) => doc.leftAlone === why)).map((why) => ({ kind: 'left-alone', why }));
    const top = (record && record.topSite) || site;
    const others = (showing || []).filter((frameSite) => frameSite !== top);
    if (others.length) notes.push({ kind: 'also-holding', sites: others });
    if (incognito && meta && meta.incognitoReset) notes.push({ kind: 'incognito-reset' });
    return notes;
  }

  // GET_SITE_STATUS: the popup's view of the tab. The site, URL and incognito are the
  // tab's as Chrome reports them; mode, reasons and actions the decision's, untouched.
  async function siteStatus(tabId) {
    let tab = null;
    try { tab = await chrome.tabs.get(tabId); } catch (_) { /* gone */ }
    const url = (tab && tab.url) || null;
    const incognito = Boolean(tab && tab.incognito);
    const site = CookieJarSite.siteOf(url);
    const { mode, reasons, actions } = await decisionFor(tabId, url);
    const paused = reasons.some((r) => r.reason === 'paused-by-you');
    const notes = await notesFor(tabId, site, incognito, paused);
    return { site, url, incognito, mode, reasons, actions, notes, paused };
  }

  // type -> async (msg, sender) => the reply
  const HANDLERS = {
    GET_COOKIES: async (msg) => ({ cookies: await pageCookies(msg.url, msg.tabId) }),
    // site: the tab's site (eTLD+1), or null; the popup needs no site code of its own.
    GET_TAB: async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return { tab: tab || null, site: tab ? CookieJarSite.siteOf(tab.url) : null };
    },
    // The page's cookies queued for deletion as a set cookie is (CJCookies), from the
    // tab's store.
    APPLY_PREFS: async (msg) => {
      await CJCookies.applyPreferences(msg.url, msg.tabId);
      return { ok: true };
    },
    GET_TAB_BLOCKED_COUNT: async (msg) => ({ count: CJTabs.blockedCount(msg.tabId) }),
    GET_SITE_STATUS: (msg) => siteStatus(msg.tabId),
    // The popup's "Reload this tab" (tab-unknown, needs-reload) and "Reload page":
    // {ok: false} when the tab cannot be reloaded (gone), or none is named:
    // chrome.tabs.reload() with no id reloads the window's active tab, which the person
    // did not choose.
    RELOAD_TAB: async (msg) => {
      if (!Number.isInteger(msg.tabId)) return { ok: false };
      try {
        await chrome.tabs.reload(msg.tabId);
        return { ok: true };
      } catch (_) {
        return { ok: false };
      }
    },
    // A pause or resume is one writer task, queued as the message arrives (nothing is
    // awaited first), so a resume sent right after a pause, unawaited, ends resumed. A
    // resume ends the site's automatic pauses too, both kinds (CJBreakage), queued with it.
    PAUSE_SITE: (msg) => CJPauses.pause(msg.tabId),
    RESUME_SITE: async (msg) => {
      const incognito = Boolean(msg.incognito);
      await Promise.all([CJPauses.resume(msg.site, incognito), CJBreakage.clearSite(msg.site, incognito)]);
      return { ok: true };
    },
    // The popup's "Turn back on" for an automatic pause of the tab's site (the pause of
    // that reason's kind ends, and the rule that made it cools down: CJBreakage), and its
    // "Not signing in?" for a sign-in hold, or for a sign-in page known by its shape alone
    // (structural): Cookie Jar handles the tab's site again (CJHolds; never on a listed
    // provider's page). Its "Not in a call?" and "Turn back on now" for a live session and
    // presenting (CJLive). {ok: false} for any other reason.
    TURN_BACK_ON: async (msg) => {
      if (CJBreakage.AUTO_REASONS.has(msg.reason)) {
        await CJBreakage.turnBackOn(msg.tabId, msg.reason);
        return { ok: true };
      }
      if (msg.reason === 'signin-hold' || (msg.reason === 'signin-page' && await structuralPage(msg.tabId))) {
        return CJHolds.turnBackOn(msg.tabId, 'signin');
      }
      if (msg.reason === 'live-session' || msg.reason === 'presenting') return CJLive.turnBackOn(msg.tabId, msg.reason);
      return { ok: false };
    },
    // The popup's "Reset" for an automatically paused site (PC13): every cookie of the tab's
    // site goes, in the tab's store, and the tab reloads; the pause stays (CJBreakage.reset).
    // {ok: false} when no tab is named, or it is gone or not on a web page.
    RESET_SITE: (msg) => (Number.isInteger(msg.tabId) ? CJBreakage.reset(msg.tabId) : { ok: false }),
    GET_PAUSES: (msg) => CJPauses.list(Boolean(msg.incognito)),
    // {ok: true}, or {ok: false, error} for a replace without a list of sites.
    IMPORT_PAUSES: (msg) => CJPauses.importSites(msg.sites, msg.mode),
    // The snooze, one record for every tab of the profile, from any window, incognito
    // too (CJSnooze). Like a pause, each is queued on the writer as the message arrives.
    // SNOOZE {until}: {ok: true, until}, or {ok: false} for an end outside the window.
    SNOOZE: (msg) => CJSnooze.snooze(msg.until),
    UNSNOOZE: () => CJSnooze.unsnooze(),
  };

  // The types answered here. Any other message (CONTENT_READY, PAGE_EVENT, ...) gets no reply.
  const TYPES = new Set(Object.keys(HANDLERS));

  // Resolves with the reply to msg, or undefined when its type is not answered here.
  async function handle(msg, sender) {
    return TYPES.has(msg && msg.type) ? HANDLERS[msg.type](msg, sender) : undefined;
  }

  return { TYPES, handle };
})();
