'use strict';

importScripts('./utils/cookie-classifier.js');
importScripts('./utils/prefs.js');
importScripts('./utils/store.js');
importScripts('./utils/engine-state.js');
importScripts('./worker/state.js');
importScripts('./vendor/tldts/tldts.bundle.js');
importScripts('./utils/site.js');
importScripts('./utils/pauses.js');
importScripts('./utils/signin-list.js');
importScripts('./utils/policy.js');
importScripts('./utils/engine-config.js');
importScripts('./worker/tabs.js');
importScripts('./worker/policy.js');
importScripts('./worker/pauses.js');
importScripts('./vendor/autoconsent/background-helpers.bundle.js');
importScripts('./worker/engine.js');
importScripts('./worker/messages.js');

// Startup work: 1.1.2's paused hostnames merge into pausedSites (it never rejects).
// Every listener below is registered at top level and waits for it first.
CJState.ready = CJPauses.migrate();

// ── Per-tab blocked-cookie counts (in-memory, cleared on navigation) ──────
const tabBlockedCounts = new Map();

function updateBadge(tabId, count) {
  if (!tabId) return;
  const text = count > 0 ? (count > 999 ? '999+' : String(count)) : '';
  chrome.action.setBadgeText({ text, tabId });
  chrome.action.setBadgeBackgroundColor({ color: '#665747', tabId });
}

function incrementBadge(tabId, amount) {
  if (!tabId || !amount) return;
  const prev = tabBlockedCounts.get(tabId) || 0;
  const next = prev + amount;
  tabBlockedCounts.set(tabId, next);
  updateBadge(tabId, next);
}

function clearBadge(tabId) {
  tabBlockedCounts.delete(tabId);
  try { updateBadge(tabId, 0); } catch (_) {}
}

// ── Storage helpers (customRules use sync; logs stay local) ────────────────
// Prefs and paused domains are read through CJPolicy (worker/policy.js).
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

// ── Cookie helpers ─────────────────────────────────────────────────────────
async function getClassifiedCookies(url) {
  try {
    const urlObj = new URL(url);
    const cookies = await chrome.cookies.getAll({ url });
    return cookies.map(c => ({
      ...c,
      classification: CookieClassifier.classifyCookie(c, urlObj.hostname),
    }));
  } catch {
    return [];
  }
}

async function removeCookie(cookie) {
  const scheme = cookie.secure ? 'https' : 'http';
  const domain = cookie.domain.startsWith('.') ? cookie.domain.slice(1) : cookie.domain;
  const result = await chrome.cookies.remove({ url: `${scheme}://${domain}${cookie.path}`, name: cookie.name });
  return result !== null;
}

function patternToRegex(pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp('^' + escaped + '$', 'i');
}

// Returns false to block, true to allow, null to fall back to global prefs.
function checkCustomRules(cookie, hostname, category, rules) {
  if (rules.blockedPatterns?.length) {
    for (const p of rules.blockedPatterns) {
      if (patternToRegex(p).test(cookie.name)) return false;
    }
  }
  if (rules.maxAgeDays !== null && cookie.expirationDate) {
    const maxMs = rules.maxAgeDays * 86400 * 1000;
    if (cookie.expirationDate * 1000 - Date.now() > maxMs) return false;
  }
  if (rules.domains?.length) {
    const rule = rules.domains.find(d => hostname === d.domain || hostname.endsWith('.' + d.domain));
    if (rule?.overrides?.[category] !== undefined) return rule.overrides[category];
  }
  return null;
}

async function appendBlockedLog(entries) {
  if (!entries.length) return;
  const data = await chrome.storage.local.get('blockedLog');
  const log = data.blockedLog || [];
  log.push(...entries);
  if (log.length > 50000) log.splice(0, log.length - 50000);
  await chrome.storage.local.set({ blockedLog: log });
}

// ── Core apply logic ───────────────────────────────────────────────────────
async function applyPreferences(url, tabId) {
  if (!url?.startsWith('http')) return;
  try {
    const urlObj = new URL(url);
    if (CookieJarSigninList.isProviderHost(urlObj.hostname)) return;

    const [prefs, rules, paused] = await Promise.all([CJPolicy.getPrefs(), getCustomRules(), CJPolicy.getPausedDomains()]);
    if (!prefs.autoApply) return;

    if (paused.has(urlObj.hostname)) return;

    const cookies = await getClassifiedCookies(url);
    const blocked = [];

    for (const cookie of cookies) {
      const { category } = cookie.classification;
      const custom = checkCustomRules(cookie, urlObj.hostname, category, rules);
      let allowed;
      if (custom !== null) {
        allowed = custom;
      } else if (prefs.mode === 'simple') {
        const needed = CookieClassifier.isNecessaryCategory(category);
        allowed = needed ? prefs.simple.necessary : prefs.simple.optional;
      } else {
        allowed = prefs.categories[category] !== false;
      }

      if (!allowed) {
        const removed = await removeCookie(cookie);
        if (removed) {
          blocked.push({ ts: Date.now(), domain: urlObj.hostname, category });
        }
      }
    }

    if (blocked.length) {
      await appendBlockedLog(blocked);
      incrementBadge(tabId, blocked.length);
    }
  } catch {
    // silently skip non-http URLs or permission errors
  }
}

// ── Lifecycle ──────────────────────────────────────────────────────────────
chrome.runtime.onInstalled.addListener(async (details) => {
  await CJState.ready;
  if (details.reason === 'install') {
    await chrome.storage.sync.set({ preferences: CookiePrefs.DEFAULT_PREFS });
    chrome.tabs.create({ url: chrome.runtime.getURL('fullpage/fullpage.html') });
  }
});

// ── Tab events ─────────────────────────────────────────────────────────────
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  await CJState.ready;
  if (changeInfo.status === 'loading') {
    clearBadge(tabId);
  }
  if (changeInfo.status === 'complete' && tab.url) {
    let oauthPage = false;
    try { oauthPage = CookieJarSigninList.isProviderHost(new URL(tab.url).hostname); } catch (_) {}
    if (!oauthPage) {
      applyPreferences(tab.url, tabId);
    }
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  await CJState.ready;
  tabBlockedCounts.delete(tabId);
  await CJTabs.onTabRemoved(tabId);
});

// A new top-level page: the tab record follows it (CJTabs.onTopCommit). A page
// back from the back/forward cache is restored (CJEngine.onRestore).
chrome.webNavigation.onCommitted.addListener(async (details) => {
  await CJState.ready;
  if (await CJTabs.onTopCommit(details)) await CJEngine.onRestore(details.tabId, details.documentId);
});

// A tab replaced by another (Chrome swaps in a tab it loaded out of sight): the
// record moves to the new tab id.
chrome.webNavigation.onTabReplaced.addListener(async ({ replacedTabId, tabId }) => {
  await CJState.ready;
  await CJTabs.onTabReplaced(replacedTabId, tabId);
});

// Auto-reject turned off in sync preferences applies live: the engine's styles leave
// open pages (CJPauses.onStorageChanged).
chrome.storage.onChanged.addListener(async (changes, area) => {
  await CJState.ready;
  await CJPauses.onStorageChanged(changes, area);
});

// ── Real-time cookie interception ──────────────────────────────────────────
chrome.cookies.onChanged.addListener(async ({ removed, cookie, cause }) => {
  await CJState.ready;
  if (removed) return;
  if (cause === 'expired' || cause === 'expired_overwrite' || cause === 'evicted') return;

  try {
    const [prefs, rules, paused] = await Promise.all([CJPolicy.getPrefs(), getCustomRules(), CJPolicy.getPausedDomains()]);
    if (!prefs.autoApply) return;

    const domain = cookie.domain.replace(/^\./, '');
    if (CookieJarSigninList.protectsCookieDomain(domain)) return;
    if (paused.has(domain)) return;

    const classification = CookieClassifier.classifyCookie(cookie, domain);
    const { category } = classification;

    const custom = checkCustomRules(cookie, domain, category, rules);
    let allowed;
    if (custom !== null) {
      allowed = custom;
    } else if (prefs.mode === 'simple') {
      const needed = CookieClassifier.isNecessaryCategory(category);
      allowed = needed ? prefs.simple.necessary : prefs.simple.optional;
    } else {
      allowed = prefs.categories[category] !== false;
    }

    if (!allowed) {
      const removed = await removeCookie(cookie);
      if (removed) {
        await appendBlockedLog([{ ts: Date.now(), domain, category }]);
        // Update badge for any active tab on this domain
        const tabs = await chrome.tabs.query({ url: `*://${domain}/*` });
        for (const t of tabs) incrementBadge(t.id, 1);
      }
    }
  } catch {
    // best-effort — ignore errors
  }
});

// ── Messages ───────────────────────────────────────────────────────────────
// The engine's messages go to CJEngine, which answers by tabs.sendMessage, so
// they get no response here; so do content.js's page events. All others go to
// CJMessages; the channel stays open (return true) only for the types it answers.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const type = msg && msg.type;
  if (CJEngine.TYPES.has(type)) {
    CJState.ready
      .then(() => CJEngine.handle(msg, sender))
      .catch((e) => console.warn('Cookie Jar: engine message failed', type, e));
    return false;
  }
  if (type === 'PAGE_EVENT') {
    CJState.ready
      .then(() => CJEngine.onPageEvent(sender, msg.kind))
      .catch((e) => console.warn('Cookie Jar: page event failed', msg.kind, e));
    return false;
  }
  if (!CJMessages.TYPES.has(type)) return false;
  CJState.ready
    .then(() => CJMessages.handle(msg, sender))
    .then(sendResponse, (e) => console.warn('Cookie Jar: could not answer', type, e));
  return true;
});

// The engine's content script opens a port named 'instance-<id>' in each document
// it runs in; with no listener here the page logs "Could not establish connection".
// Accepting the port is all it needs: nothing is sent over it, and its disconnect
// is not frame teardown.
chrome.runtime.onConnect.addListener(async () => {
  await CJState.ready;
});
