'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// Answers the messages of the popup, options and full page; the engine's go to
// CJEngine. The cookie helpers and badge counts used here (getClassifiedCookies,
// removeCookie, applyPreferences, tabBlockedCounts) stay in background.js until
// Tasks 11 and 13 move them.
const CJMessages = (() => {
  async function setPausedDomains(set) {
    await chrome.storage.sync.set({ pausedDomains: [...set] });
  }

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
    GET_TAB: async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return { tab: tab || null };
    },
    APPLY_PREFS: async (msg) => {
      await applyPreferences(msg.url, msg.tabId);
      return { ok: true };
    },
    GET_TAB_BLOCKED_COUNT: async (msg) => ({ count: tabBlockedCounts.get(msg.tabId) || 0 }),
    PAUSE_DOMAIN: async (msg) => {
      const set = await CJPolicy.getPausedDomains();
      set.add(msg.domain);
      await setPausedDomains(set);
      return { ok: true };
    },
    RESUME_DOMAIN: async (msg) => {
      const set = await CJPolicy.getPausedDomains();
      set.delete(msg.domain);
      await setPausedDomains(set);
      return { ok: true };
    },
    GET_PAUSED_DOMAINS: async () => ({ domains: [...await CJPolicy.getPausedDomains()] }),
  };

  // The types answered here. Any other message (CONTENT_READY, PAGE_EVENT, ...) gets no reply.
  const TYPES = new Set(Object.keys(HANDLERS));

  // Resolves with the reply to msg, or undefined when its type is not answered here.
  async function handle(msg, sender) {
    return TYPES.has(msg && msg.type) ? HANDLERS[msg.type](msg, sender) : undefined;
  }

  return { TYPES, handle };
})();
