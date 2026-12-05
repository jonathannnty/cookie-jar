'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// Answers the messages of the popup, options and full page; the engine's go to
// CJEngine. The cookie helpers used here (getClassifiedCookies, removeCookie,
// applyPreferences) stay in background.js until Task 13 moves them.
const CJMessages = (() => {
  // type -> async (msg, sender) => the reply
  const HANDLERS = {
    GET_COOKIES: async (msg) => ({ cookies: await getClassifiedCookies(msg.url) }),
    DELETE_COOKIE: async (msg) => ({ ok: await removeCookie(msg.cookie) }),
    DELETE_CATEGORY: async (msg) => {
      const cookies = await getClassifiedCookies(msg.url);
      const targets = cookies.filter(c => c.classification.category === msg.category);
      let removed = 0;
      for (const c of targets) {
        if (await removeCookie(c)) removed++;
      }
      return { count: targets.length, removed };
    },
    // site: the tab's site (eTLD+1), or null; the popup needs no site code of its own.
    GET_TAB: async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return { tab: tab || null, site: tab ? CookieJarSite.siteOf(tab.url) : null };
    },
    APPLY_PREFS: async (msg) => {
      await applyPreferences(msg.url, msg.tabId);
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
    // awaited first), so a resume sent right after a pause, unawaited, ends resumed.
    PAUSE_SITE: (msg) => CJPauses.pause(msg.tabId),
    RESUME_SITE: async (msg) => {
      await CJPauses.resume(msg.site, Boolean(msg.incognito));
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
