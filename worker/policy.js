'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// The worker's policy decisions: builds the CookieJarPolicy.decide input for a
// frame or a whole tab from storage and the tab record. forFrame and forTab read
// the record through the writer, so never call them from inside a writer task.
// Also the one home of the prefs and paused-domain readers, which the cookie code
// in background.js uses too.
const CJPolicy = (() => {
  // Preferences live in sync storage; an older install kept them in local, so
  // they are copied to sync on first read.
  async function getPrefs() {
    try {
      const sync = await chrome.storage.sync.get('preferences');
      if (sync.preferences) return CookiePrefs.mergePrefs(sync.preferences);
      const local = await chrome.storage.local.get('preferences');
      if (local.preferences) {
        await chrome.storage.sync.set({ preferences: local.preferences });
      }
      return CookiePrefs.mergePrefs(local.preferences);
    } catch {
      return CookiePrefs.mergePrefs(null);
    }
  }

  // The hostnames paused in 1.1.2 (sync `pausedDomains`), as a Set.
  async function getPausedDomains() {
    try {
      const data = await chrome.storage.sync.get('pausedDomains');
      return new Set(data.pausedDomains || []);
    } catch {
      return new Set();
    }
  }

  // The paused hostnames as sites (eTLD+1); entries that name no host are dropped.
  async function pausedSites() {
    return [...await getPausedDomains()].map((host) => CookieJarSite.siteOf(host)).filter(Boolean);
  }

  // The tab record, read behind every change already queued on the writer, so a
  // decision for a page's frames sees the commit of that page (CJTabs.onTopCommit
  // queues it as the event arrives). Inside a writer task it would wait for itself.
  function recordOf(tabId) {
    return CJState.writer.run(() => CJTabs.getTab(tabId));
  }

  // The tab's top page: the record's once a commit or a top-frame init has set
  // topUrl (incognito is set with it), otherwise the tab's as Chrome reports it.
  async function topOf(tabId) {
    const record = await recordOf(tabId);
    if (record && record.topUrl) return { record, topUrl: record.topUrl, incognito: Boolean(record.incognito) };
    try {
      const tab = await chrome.tabs.get(tabId);
      return { record, topUrl: tab.url || null, incognito: Boolean(tab.incognito) };
    } catch (_) {
      return { record, topUrl: null, incognito: Boolean(record && record.incognito) };
    }
  }

  // The decide input for a frame at url, or for the top page when url is undefined.
  // A tab with no known top page counts the frame as its own top.
  async function inputFor(tabId, url) {
    const [{ record, topUrl, incognito }, prefs, paused] = await Promise.all([topOf(tabId), getPrefs(), pausedSites()]);
    const frameUrl = url === undefined ? topUrl : url;
    return {
      url: frameUrl,
      topUrl: topUrl || frameUrl,
      incognito,
      now: CJState.now(),
      prefs,
      pausedSites: paused,
      autoPauses: {}, // Tasks 9 to 14 add the auto records
      tab: record ? { unknown: Boolean(record.unknown), needsReload: Boolean(record.needsReload) } : null,
      access: 'ok',
    };
  }

  async function forFrame(tabId, url) {
    return CookieJarPolicy.decide(await inputFor(tabId, url));
  }

  async function forTab(tabId) {
    return CookieJarPolicy.decide(await inputFor(tabId));
  }

  return { getPrefs, getPausedDomains, forFrame, forTab };
})();
