'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// The person's own pauses, by site, and what they do at once. A pause goes to sync
// `pausedSites`; to local `unsyncedPauses` when sync is full (reported as not
// synced); and to session `incognitoPauses` when made in incognito. 1.1.2's sync
// `pausedDomains` still counts, and is kept for devices on 1.1.2. Each change is one
// task on the writer. A pause, or auto-reject turned off, takes the engine's own
// style elements (style#autoconsent-*) out of the pages it covers; nothing else on a
// page is touched.
const CJPauses = (() => {
  const P = CookieJarPauses;
  const ENGINE_STYLE_IDS = ['autoconsent-css-rules', 'autoconsent-prehide'];
  const siteOf = (url) => CookieJarSite.siteOf(url);
  const listOf = (value) => (Array.isArray(value) ? value : []);

  // Chrome rejects a storage.sync write over a quota with a message that names it.
  // Chrome 149 says 'Resource::kQuotaBytesPerItem quota exceeded' (or kQuotaBytes, or
  // kMaxItems), or 'This request exceeds the MAX_WRITE_OPERATIONS_PER_MINUTE quota.';
  // older versions said 'QUOTA_BYTES_PER_ITEM quota exceeded'. All of them say quota.
  const isQuotaError = (e) => /quota/i.test(String(e && e.message));

  // In one set, the lists in `next` that differ from those in `stored` (an absent key
  // reads as []). Writer tasks write with this, never CJState.update: that queues on
  // the same writer, so it would wait for the task that called it.
  async function writeLists(area, stored, next) {
    const changed = Object.entries(next).filter(([key, list]) => JSON.stringify(listOf(stored[key])) !== JSON.stringify(list));
    if (changed.length) await chrome.storage[area].set(Object.fromEntries(changed));
  }

  // Every stored list effective() reads; incognitoPauses only for incognito.
  async function stored(incognito) {
    const [sync, local, session] = await Promise.all([
      chrome.storage.sync.get(['pausedSites', 'pausedDomains']),
      chrome.storage.local.get('unsyncedPauses'),
      incognito ? chrome.storage.session.get('incognitoPauses') : {},
    ]);
    return { ...sync, ...local, ...session };
  }

  // The sites paused for a page in an incognito tab, or in a regular one.
  async function effective(incognito) {
    return P.effective(await stored(incognito), incognito);
  }

  // At startup: 1.1.2's paused hostnames join pausedSites, written only when that
  // changes it. pausedDomains itself is never changed here. Never rejects.
  async function migrate() {
    try {
      await CJState.writer.run(async () => {
        const sync = await chrome.storage.sync.get(['pausedSites', 'pausedDomains']);
        await writeLists('sync', sync, { pausedSites: P.mergeLegacy(sync.pausedSites, sync.pausedDomains) });
      });
    } catch (e) {
      console.warn('Cookie Jar: could not merge 1.1.2 pauses', e);
    }
  }

  // GET_PAUSES: the sites paused in that context, and those kept on this device only
  // because sync was full. Read behind every change already queued on the writer.
  function list(incognito) {
    return CJState.writer.run(async () => {
      const data = await stored(incognito);
      return { sites: [...P.effective(data, incognito)].sort(), unsynced: listOf(data.unsyncedPauses) };
    });
  }

  // PAUSE_SITE: pauses the site of the tab's page. Finding the site and every write are
  // one writer task, queued as soon as this is called; the styles go after it. synced
  // is false only when sync was full and the pause stays on this device. A tab with no
  // site (not a web page, or gone) pauses nothing: {site: null, synced: true}.
  function pause(tabId) {
    const done = CJState.writer.run(async () => {
      let tab = null;
      try { tab = await chrome.tabs.get(tabId); } catch (_) { /* tab gone */ }
      const site = tab ? siteOf(tab.url) : null;
      if (!site) return { site: null, synced: true, incognito: false };
      const incognito = Boolean(tab.incognito);
      if (incognito) {
        const session = await chrome.storage.session.get('incognitoPauses');
        await writeLists('session', session, { incognitoPauses: P.add(session.incognitoPauses, site) });
        return { site, synced: true, incognito };
      }
      const sync = await chrome.storage.sync.get('pausedSites');
      try {
        await writeLists('sync', sync, { pausedSites: P.add(sync.pausedSites, site) });
        return { site, synced: true, incognito };
      } catch (e) {
        if (!isQuotaError(e)) throw e;
        const local = await chrome.storage.local.get('unsyncedPauses');
        await writeLists('local', local, { unsyncedPauses: P.add(local.unsyncedPauses, site) });
        return { site, synced: false, incognito };
      }
    });
    return done.then(async ({ site, synced, incognito }) => {
      if (site) await removeEngineStylesForSite(site, incognito);
      return { site, synced };
    });
  }

  // RESUME_SITE: one writer task, queued as soon as this is called. In incognito the
  // session pause goes. Otherwise the synced and unsynced pauses go, and so do 1.1.2's
  // hostnames on the site, so the startup merge cannot bring the pause back.
  function resume(site, incognito) {
    return CJState.writer.run(async () => {
      const s = siteOf(site);
      if (!s) return;
      if (incognito) {
        const session = await chrome.storage.session.get('incognitoPauses');
        await writeLists('session', session, { incognitoPauses: P.remove(session.incognitoPauses, s) });
        return;
      }
      const [sync, local] = await Promise.all([
        chrome.storage.sync.get(['pausedSites', 'pausedDomains']), chrome.storage.local.get('unsyncedPauses'),
      ]);
      await writeLists('sync', sync, {
        pausedSites: P.remove(sync.pausedSites, s), pausedDomains: P.legacyAfterResume(sync.pausedDomains, s),
      });
      await writeLists('local', local, { unsyncedPauses: P.remove(local.unsyncedPauses, s) });
    });
  }

  // IMPORT_PAUSES: sites (typed or from a file) through normaliseSiteInput; anything
  // that is not a site is dropped. 'merge' adds them to pausedSites. 'replace' makes
  // them pausedSites, and keeps only the legacy hostnames and unsynced pauses on them.
  function importSites(sites, mode) {
    return CJState.writer.run(async () => {
      const list = listOf(sites).map((s) => CookieJarSite.normaliseSiteInput(s)).filter(Boolean).reduce(P.add, []);
      const sync = await chrome.storage.sync.get(['pausedSites', 'pausedDomains']);
      if (mode !== 'replace') {
        await writeLists('sync', sync, { pausedSites: list.reduce(P.add, listOf(sync.pausedSites)) });
        return;
      }
      const keep = new Set(list);
      const local = await chrome.storage.local.get('unsyncedPauses');
      await writeLists('sync', sync, {
        pausedSites: list, pausedDomains: listOf(sync.pausedDomains).filter((host) => keep.has(siteOf(host))),
      });
      await writeLists('local', local, { unsyncedPauses: listOf(local.unsyncedPauses).filter((s) => keep.has(s)) });
    });
  }

  // Runs in the page (isolated world): takes out the engine's style elements by id.
  function removeStyleElements(ids) {
    for (const id of ids) {
      for (const style of document.querySelectorAll(`style#${id}`)) style.remove();
    }
  }

  // Takes the engine's style elements (ids) out of the tab's documents, or out of all
  // its frames. A tab or document that is gone, or cannot be scripted, is no error.
  async function removeEngineStyles(tabId, documentIds, ids = ENGINE_STYLE_IDS) {
    if (Array.isArray(documentIds) && !documentIds.length) return;
    const target = documentIds === 'all' ? { tabId, allFrames: true } : { tabId, documentIds };
    try {
      await chrome.scripting.executeScript({ target, func: removeStyleElements, args: [ids] });
    } catch (_) { /* gone, or not scriptable */ }
  }

  // The tab's showing web frames that the pauses of `sites` reach: every one when its
  // top page is on a paused site, else those on a paused site. The top frame comes from
  // the same getAllFrames list, so the frames and their top are of one moment. That
  // list never holds frames in the back/forward cache; a prerendering page is not
  // showing (and has no engine styles before it is shown). Nor has an error page, and
  // one in executeScript's documentIds would fail the call for every frame.
  async function framesReached(tabId, sites) {
    let frames = null;
    try { frames = await chrome.webNavigation.getAllFrames({ tabId }); } catch (_) { /* tab gone */ }
    const showing = (frames || []).filter((f) => f.documentLifecycle === 'active' && !f.errorOccurred && siteOf(f.url));
    const top = showing.find((f) => f.parentFrameId === -1);
    const all = Boolean(top) && sites.has(siteOf(top.url));
    return showing.filter((f) => all || sites.has(siteOf(f.url)));
  }

  // Every tab, or every incognito tab when incognitoOnly; [] when tabs cannot be read.
  async function openTabs(incognitoOnly = false) {
    let tabs = [];
    try { tabs = await chrome.tabs.query({}); } catch (_) { /* none to read */ }
    return tabs.filter((tab) => !incognitoOnly || tab.incognito);
  }

  // A new pause of site: engine styles leave every frame it reaches, in every tab. A
  // pause made in incognito reaches incognito tabs only.
  async function removeEngineStylesForSite(site, incognitoOnly) {
    const sites = new Set([site]);
    await Promise.all((await openTabs(incognitoOnly)).map(async (tab) => {
      await removeEngineStyles(tab.id, (await framesReached(tab.id, sites)).map((f) => f.documentId));
    }));
  }

  // A page back from the back/forward cache, whose own site is not paused: engine
  // styles leave the frames of sites paused (for the tab's incognito state) while it
  // sat in the cache, where executeScript could not reach it.
  async function removeEngineStylesInPausedFrames(tabId) {
    let tab;
    try { tab = await chrome.tabs.get(tabId); } catch (_) { return; }
    const sites = await effective(Boolean(tab.incognito));
    await removeEngineStyles(tabId, (await framesReached(tabId, sites)).map((f) => f.documentId));
  }

  const autoRejectOn = (prefs) => Boolean(CookiePrefs.mergePrefs(prefs).autoConsent.enabled);

  // storage.onChanged. Auto-reject turned off applies live (G3): engine styles leave
  // every frame of every open web page. Nothing else here reacts to storage.
  async function onStorageChanged(changes, area) {
    const change = area === 'sync' ? changes.preferences : null;
    if (!change || !autoRejectOn(change.oldValue) || autoRejectOn(change.newValue)) return;
    const tabs = (await openTabs()).filter((tab) => /^https?:/i.test(tab.url || ''));
    await Promise.all(tabs.map((tab) => removeEngineStyles(tab.id, 'all')));
  }

  // What Cookie Jar holds back from deletion in cookie store storeId ('0' is the
  // regular one; any other is incognito's), in CookieJarPolicy.cookieHeld's shape: the
  // paused sites; the sites of the frames those pauses reach in open tabs (G4); the top
  // sites of tabs whose state is unknown; and whether local sites run.
  async function heldState(storeId) {
    const [pausedSites, prefs, records, tabs] = await Promise.all([
      effective(storeId !== '0'), CJPolicy.getPrefs(), CJState.get('session', 'tabs', {}), openTabs(),
    ]);
    const pausedFrameSites = new Set();
    const narrowSites = new Set();
    await Promise.all(tabs.map(async (tab) => {
      for (const f of await framesReached(tab.id, pausedSites)) pausedFrameSites.add(siteOf(f.url));
      const record = records[String(tab.id)];
      // A record made before its page is known has no topSite yet: the tab's URL tells.
      const site = record && record.unknown ? (record.topSite || siteOf(tab.url)) : null;
      if (site) narrowSites.add(site);
    }));
    return { pausedSites, pausedFrameSites, narrowSites, runOnLocalSites: prefs.runOnLocalSites === true };
  }

  return {
    migrate, effective, list, pause, resume, importSites, removeEngineStyles, removeEngineStylesForSite,
    removeEngineStylesInPausedFrames, onStorageChanged, heldState,
  };
})();
