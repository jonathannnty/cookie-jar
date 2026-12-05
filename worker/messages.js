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
    // The popup's "Reload this tab" (tab-unknown, needs-reload): {ok: false} when the tab
    // cannot be reloaded (gone).
    RELOAD_TAB: async (msg) => {
      try {
        await chrome.tabs.reload(msg.tabId);
        return { ok: true };
      } catch (_) {
        return { ok: false };
      }
    },
    // A pause or resume is one writer task, queued as the message arrives (nothing is
    // awaited first), so a resume sent right after a pause, unawaited, ends resumed. A
    // resume ends the site's automatic pause too (CJPageCheck), queued with it.
    PAUSE_SITE: (msg) => CJPauses.pause(msg.tabId),
    RESUME_SITE: async (msg) => {
      const incognito = Boolean(msg.incognito);
      await Promise.all([CJPauses.resume(msg.site, incognito), CJPageCheck.clearSite(msg.site, incognito)]);
      return { ok: true };
    },
    // The popup's "Turn back on" for an automatic pause of the tab's site: {ok: false}
    // for any other reason.
    TURN_BACK_ON: async (msg) => {
      if (!CJPageCheck.AUTO_REASONS.has(msg.reason)) return { ok: false };
      await CJPageCheck.turnBackOn(msg.tabId);
      return { ok: true };
    },
    GET_PAUSES: (msg) => CJPauses.list(Boolean(msg.incognito)),
    // {ok: true}, or {ok: false, error} for a replace without a list of sites.
    IMPORT_PAUSES: (msg) => CJPauses.importSites(msg.sites, msg.mode),
  };

  // The types answered here. Any other message (CONTENT_READY, PAGE_EVENT, ...) gets no reply.
  const TYPES = new Set(Object.keys(HANDLERS));

  // Resolves with the reply to msg, or undefined when its type is not answered here.
  async function handle(msg, sender) {
    return TYPES.has(msg && msg.type) ? HANDLERS[msg.type](msg, sender) : undefined;
  }

  return { TYPES, handle };
})();
