'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// Per-tab records in chrome.storage.session `tabs`, keyed by String(tabId).
// Inside a record, each document the engine runs in is keyed by its documentId.
const CJTabs = (() => {
  const KEY = 'tabs';

  // A URL's site. For now this is the hostname; null when the URL has none.
  function siteOf(url) {
    try { return new URL(url).hostname || null; } catch (_) { return null; }
  }

  function newTab() {
    return {
      incognito: false, topDocumentId: null, topUrl: null, topSite: null, frameSites: [], unknown: false,
      needsReload: false, mark: null, inflight: null, seenTopDocs: [], docs: {},
    };
  }

  function docFor(tab, sender, url, top) {
    if (!tab.docs[sender.documentId]) {
      tab.docs[sender.documentId] = {
        frameId: sender.frameId, top, prerender: false, url, site: siteOf(url),
        engine: { state: null, cmp: null, isCosmetic: false, at: null },
        leftAlone: null,
      };
    }
    return tab.docs[sender.documentId];
  }

  // Moves the doc's engine state through CookieJarEngineState.next. `at` changes
  // only when the state does; cmp and isCosmetic go only with an accepted state.
  function applyState(doc, incoming, extra = {}) {
    const engine = doc.engine;
    const state = CookieJarEngineState.next(engine.state, incoming);
    if (state !== incoming) return;
    if (state !== engine.state) {
      engine.state = state;
      engine.at = CJState.now();
    }
    if (extra.cmp !== undefined) engine.cmp = extra.cmp;
    if (extra.isCosmetic !== undefined) engine.isCosmetic = Boolean(extra.isCosmetic);
  }

  async function getTab(tabId) {
    const tabs = await CJState.get('session', KEY, {});
    return tabs[String(tabId)] || null;
  }

  // fn receives the tab's record (a new default one if there is none) and
  // returns the record to store.
  async function updateTab(tabId, fn) {
    const id = String(tabId);
    const tabs = await CJState.update('session', KEY, (old) => {
      const all = old || {};
      all[id] = fn(all[id] || newTab());
      return all;
    });
    return tabs[id];
  }

  // The top frame is the outermost one (parentFrameId -1); a prerendered page's
  // outermost frame is not frame 0. Falls back to frame 0 when Chrome cannot say.
  async function isTopFrame(sender) {
    try {
      const frame = await chrome.webNavigation.getFrame({ tabId: sender.tab.id, documentId: sender.documentId });
      if (frame) return frame.parentFrameId === -1;
    } catch (_) { /* document gone or unknown */ }
    return sender.frameId === 0;
  }

  // The engine's init in a document: 'detecting' when enabled, 'disabled' when
  // not. A top-frame init from a new document makes it the tab's top document.
  // Recording never throws: failures are logged and resolve to null.
  async function recordInit(sender, { enabled, top, url }) {
    try {
      return await updateTab(sender.tab.id, (tab) => {
        const doc = docFor(tab, sender, url, top);
        doc.top = top;
        applyState(doc, enabled ? 'detecting' : 'disabled');
        if (top && tab.topDocumentId !== sender.documentId) {
          tab.topDocumentId = sender.documentId;
          tab.topUrl = url;
          tab.topSite = siteOf(url);
          tab.incognito = Boolean(sender.tab.incognito);
        }
        return tab;
      });
    } catch (e) {
      console.warn('Cookie Jar: could not record an engine init', e);
      return null;
    }
  }

  // An engine state for the sender's document; creates the doc if its init was not seen.
  async function recordEngine(sender, state, extra = {}) {
    try {
      return await updateTab(sender.tab.id, (tab) => {
        applyState(docFor(tab, sender, sender.url, sender.frameId === 0), state, extra);
        return tab;
      });
    } catch (e) {
      console.warn('Cookie Jar: could not record an engine state', e);
      return null;
    }
  }

  return { getTab, updateTab, isTopFrame, recordInit, recordEngine };
})();
