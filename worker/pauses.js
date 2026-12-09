'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// The person's own pauses, by site, and what they do at once. A pause goes to sync
// `pausedSites`; to local `unsyncedPauses` when sync is full (reported as not
// synced); and to session `incognitoPauses` when made in incognito. A regular pause
// resumed in incognito is lifted for that incognito session only, in session
// `incognitoResumes`: nothing learned in incognito is written to disk. 1.1.2's sync
// `pausedDomains` still counts, and is kept for devices on 1.1.2. Each change is one
// task on the writer. A pause (made here, or synced in from another device), a snooze
// (CJSnooze), or auto-reject turned off, takes the engine's own style elements
// (style#autoconsent-*) out of the pages it covers; nothing else on a page is touched. So
// does a site's banners turned off on another device (CJBannersOff), synced in.
const CJPauses = (() => {
  const P = CookieJarPauses;
  const { listOf } = P;
  const ENGINE_STYLE_IDS = ['autoconsent-css-rules', 'autoconsent-prehide'];
  const siteOf = (url) => CookieJarSite.siteOf(url);
  // The sites this worker is pausing now (pause, importSites), from before their write to
  // sync until their engine styles are out. The storage change that write causes is this
  // device's own: onStorageChanged leaves these sites to the pause that wrote them. Each
  // goes as its pause ends, so this holds only the pauses in flight.
  const pausing = new Set();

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

  // Every stored list effective() reads; the session lists only for incognito.
  async function stored(incognito) {
    const [sync, local, session] = await Promise.all([
      chrome.storage.sync.get(['pausedSites', 'pausedDomains']),
      chrome.storage.local.get('unsyncedPauses'),
      incognito ? chrome.storage.session.get(['incognitoPauses', 'incognitoResumes']) : {},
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

  // The regular pauses of sites hold in incognito again: the sites leave
  // incognitoResumes. For a pause from a regular window and for an import; a regular
  // resume tidies the list with it. Session storage is memory, not disk.
  async function unlift(sites) {
    const session = await chrome.storage.session.get('incognitoResumes');
    await writeLists('session', session, { incognitoResumes: listOf(session.incognitoResumes).filter((s) => !sites.includes(s)) });
  }

  // PAUSE_SITE: pauses the site of the tab's page, the one the tab's status names
  // (CJPolicy.pageUrlOf: on Chrome's error page, the last page the tab committed, not the
  // failed URL). Finding the site and every write are one writer task, queued as soon as
  // this is called; the styles go after it. A regular pause's site is marked as pausing
  // from its write to sync until then. synced
  // is false only when sync was full and the pause stays on this device. A tab with no
  // site (not a web page, or gone) pauses nothing: {site: null, synced: true}.
  function pause(tabId) {
    let marked = null;
    const done = CJState.writer.run(async () => {
      let tab = null;
      try { tab = await chrome.tabs.get(tabId); } catch (_) { /* tab gone */ }
      const site = tab ? siteOf(CJPolicy.pageUrlOf(await CJTabs.getTab(tabId), tab)) : null;
      if (!site) return { site: null, synced: true, incognito: false };
      const incognito = Boolean(tab.incognito);
      if (incognito) {
        const session = await chrome.storage.session.get(['incognitoPauses', 'incognitoResumes']);
        await writeLists('session', session, {
          incognitoPauses: P.add(session.incognitoPauses, site), incognitoResumes: P.remove(session.incognitoResumes, site),
        });
        return { site, synced: true, incognito };
      }
      const sync = await chrome.storage.sync.get('pausedSites');
      let synced = true;
      marked = site;
      pausing.add(site);
      try {
        await writeLists('sync', sync, { pausedSites: P.add(sync.pausedSites, site) });
      } catch (e) {
        if (!isQuotaError(e)) throw e;
        const local = await chrome.storage.local.get('unsyncedPauses');
        await writeLists('local', local, { unsyncedPauses: P.add(local.unsyncedPauses, site) });
        synced = false;
      }
      await unlift([site]);
      return { site, synced, incognito };
    });
    return done.then(async ({ site, synced, incognito }) => {
      if (site) await removeEngineStylesForSite(site, incognito);
      return { site, synced };
    }).finally(() => {
      if (marked) pausing.delete(marked);
    });
  }

  // RESUME_SITE: one writer task, queued as soon as this is called. In incognito the
  // incognito pause goes, and a regular pause of the site is lifted for this incognito
  // session only (incognitoResumes), with no sync or local write. Otherwise the synced
  // and unsynced pauses go, and so do 1.1.2's hostnames on the site, so the startup
  // merge cannot bring the pause back.
  function resume(site, incognito) {
    return CJState.writer.run(async () => {
      const s = siteOf(site);
      if (!s) return;
      if (incognito) {
        const [regular, session] = await Promise.all([
          effective(false), chrome.storage.session.get(['incognitoPauses', 'incognitoResumes']),
        ]);
        await writeLists('session', session, {
          incognitoPauses: P.remove(session.incognitoPauses, s),
          incognitoResumes: regular.has(s) ? P.add(session.incognitoResumes, s) : listOf(session.incognitoResumes),
        });
        return;
      }
      const [sync, local] = await Promise.all([
        chrome.storage.sync.get(['pausedSites', 'pausedDomains']), chrome.storage.local.get('unsyncedPauses'),
      ]);
      await writeLists('sync', sync, {
        pausedSites: P.remove(sync.pausedSites, s), pausedDomains: P.legacyAfterResume(sync.pausedDomains, s),
      });
      await writeLists('local', local, { unsyncedPauses: P.remove(local.unsyncedPauses, s) });
      await unlift([s]);
    });
  }

  // IMPORT_PAUSES: sites (typed or from a file) through normaliseSiteInput; anything
  // that is not a site is dropped. 'merge' adds them to pausedSites. 'replace' makes
  // them pausedSites, and keeps only the legacy hostnames and unsynced pauses on them;
  // without a list of sites it is refused and writes nothing. Like a pause from a
  // regular window, an import holds in incognito too and applies at once: after the
  // writer task, the styles leave the frames of the sites it newly pauses. Its sites are
  // marked as pausing until then.
  // Resolves {ok: true}, or {ok: false, error}.
  async function importSites(sites, mode) {
    if (mode === 'replace' && !Array.isArray(sites)) return { ok: false, error: 'replace needs a list of sites' };
    const list = listOf(sites).map((s) => CookieJarSite.normaliseSiteInput(s)).filter(Boolean).reduce(P.add, []);
    for (const site of list) pausing.add(site);
    try {
      return await importList(list, mode);
    } finally {
      for (const site of list) pausing.delete(site);
    }
  }

  // importSites' writes, for its list of sites, and its styles.
  async function importList(list, mode) {
    const newlyPaused = await CJState.writer.run(async () => {
      const [data, session] = await Promise.all([stored(false), chrome.storage.session.get('incognitoResumes')]);
      if (mode === 'replace') {
        const keep = new Set(list);
        await writeLists('sync', data, {
          pausedSites: list, pausedDomains: listOf(data.pausedDomains).filter((host) => keep.has(siteOf(host))),
        });
        await writeLists('local', data, { unsyncedPauses: listOf(data.unsyncedPauses).filter((s) => keep.has(s)) });
      } else {
        await writeLists('sync', data, { pausedSites: list.reduce(P.add, listOf(data.pausedSites)) });
      }
      await unlift(list);
      // Not paused before, or paused but lifted in incognito until now.
      const before = P.effective(data, false);
      const lifted = listOf(session.incognitoResumes);
      return list.filter((s) => !before.has(s) || lifted.includes(s));
    });
    if (newlyPaused.length) await removeStylesReached(new Set(newlyPaused), false);
    return { ok: true };
  }

  // Runs in the page (isolated world): takes out the engine's style elements by id.
  function removeStyleElements(ids) {
    for (const id of ids) {
      for (const style of document.querySelectorAll(`style#${id}`)) style.remove();
    }
  }

  // Takes the engine's style elements (ids) out of the tab's documents, or out of all
  // its frames. A tab or document that is gone, or cannot be scripted, is no error.
  // Chrome refuses a whole call when one listed document has gone (a frame that
  // navigated since getAllFrames, such as a rotating ad): then each goes on its own.
  async function removeEngineStyles(tabId, documentIds, ids = ENGINE_STYLE_IDS) {
    const run = async (target) => {
      try {
        await chrome.scripting.executeScript({ target, func: removeStyleElements, args: [ids] });
        return true;
      } catch (_) {
        return false; // gone, or not scriptable
      }
    };
    if (documentIds === 'all') {
      await run({ tabId, allFrames: true });
    } else if (documentIds.length && !await run({ tabId, documentIds }) && documentIds.length > 1) {
      await Promise.all(documentIds.map((documentId) => run({ tabId, documentIds: [documentId] })));
    }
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

  // Engine styles leave every frame that pauses of `sites` reach, in every tab, or in
  // incognito tabs only.
  async function removeStylesReached(sites, incognitoOnly) {
    await Promise.all((await openTabs(incognitoOnly)).map(async (tab) => {
      await removeEngineStyles(tab.id, (await framesReached(tab.id, sites)).map((f) => f.documentId));
    }));
  }

  // A new pause of site: engine styles leave every frame it reaches, in every tab. A
  // pause made in incognito reaches incognito tabs only.
  function removeEngineStylesForSite(site, incognitoOnly) {
    return removeStylesReached(new Set([site]), incognitoOnly);
  }

  // A new automatic pause of site (a CJBreakage trip): the engine's style elements (ids) leave
  // every showing frame of each open tab of its store (incognito or not) whose top page
  // is on the site, but exceptTabId's. Unlike a pause of the person's, it does not reach
  // a page where the site is only a frame (spec 5.8 "Scope").
  async function removeEngineStylesForTopSite(site, incognito, ids, exceptTabId) {
    const tabs = (await openTabs()).filter((tab) => Boolean(tab.incognito) === incognito && tab.id !== exceptTabId);
    await Promise.all(tabs.map(async (tab) => {
      const frames = await framesReached(tab.id, new Set([site]));
      // Its top frame is among them only when its top page is on the site.
      if (frames.some((f) => f.parentFrameId === -1)) await removeEngineStyles(tab.id, frames.map((f) => f.documentId), ids);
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

  // A snooze (CJSnooze): the engine's style elements leave every frame of every open
  // tab, regular and incognito. A tab that cannot be scripted is skipped. Chrome runs
  // each tab's removal once its document is idle, so a tab still loading holds this.
  async function removeEngineStylesEverywhere() {
    await Promise.all((await openTabs()).map((tab) => removeEngineStyles(tab.id, 'all')));
  }

  const autoRejectOn = (prefs) => Boolean(CookiePrefs.mergePrefs(prefs).autoConsent.enabled);

  // A change to sync preferences that turns auto-reject off applies live (G3): engine
  // styles leave every frame of every open web page.
  async function onPrefsChanged(change) {
    if (!change || !autoRejectOn(change.oldValue) || autoRejectOn(change.newValue)) return;
    const tabs = (await openTabs()).filter((tab) => /^https?:/i.test(tab.url || ''));
    await Promise.all(tabs.map((tab) => removeEngineStyles(tab.id, 'all')));
  }

  // The sites a change to a stored list of sites adds: in its new value and not in its
  // old one, each as a site (an entry that is no site is dropped).
  function addedSites(change) {
    const before = new Set(P.mergeLegacy(change.oldValue, []));
    return P.mergeLegacy(change.newValue, []).filter((site) => !before.has(site));
  }

  // A change to sync pausedSites that pauses sites newly, synced in from another device,
  // applies live, as a pause made here does (pause): each site holds in incognito again (it
  // leaves incognitoResumes), and its engine styles leave every frame it reaches
  // (removeEngineStylesForSite, for all the sites in one pass, as importSites does). The
  // storage API does not say which device made a change: the sites this worker is pausing
  // itself are left to that pause, which does both (pausing). A site paused here already,
  // by 1.1.2's hostnames or while sync was full, is not newly paused: the start's merge of
  // 1.1.2's hostnames into pausedSites (migrate), here or on another device, changes
  // nothing, and an incognito resume of the person's stays. A failed read or write is
  // logged, and the styles still go. Never rejects.
  async function onPausedSitesChanged(change) {
    if (!change) return;
    let sites = addedSites(change).filter((site) => !pausing.has(site));
    if (!sites.length) return;
    try {
      const { pausedDomains, unsyncedPauses } = await stored(false);
      const already = new Set(P.mergeLegacy(unsyncedPauses, pausedDomains));
      sites = sites.filter((site) => !already.has(site));
      if (!sites.length) return;
      await CJState.writer.run(() => unlift(sites));
    } catch (e) {
      console.warn('Cookie Jar: could not apply a pause synced from another device in incognito', e);
    }
    await removeStylesReached(new Set(sites), false);
  }

  // A change to sync bannersOffSites that turns banners off for sites newly, synced in
  // from another device, applies live, as a Choose again made here does, and as a synced
  // pause does (onPausedSitesChanged): each site holds in incognito again (it leaves the
  // incognito session's lifts, CJBannersOff.unlift), and the engine's styles leave every
  // frame each site reaches, in every tab (a choice from a regular window holds in
  // incognito too). Its sites read as CJBannersOff reads them for the policy (sitesOf:
  // normaliseSiteInput; a public suffix, a wildcard or junk is no site). The sites this
  // worker's own Choose again is writing are left to it, which does both itself
  // (CJBannersOff.isWriting). A site off here already, kept on this device while sync was
  // full (local unsyncedBannersOff), is not newly off: an incognito Turn back on of the
  // person's stays. A failed read or write is logged, and the styles still go. Never rejects.
  async function onBannersOffChanged(change) {
    if (!change) return;
    const before = new Set(CJBannersOff.sitesOf(change.oldValue));
    let sites = CJBannersOff.sitesOf(change.newValue).filter((site) => !before.has(site) && !CJBannersOff.isWriting(site));
    if (!sites.length) return;
    try {
      const { unsyncedBannersOff } = await chrome.storage.local.get('unsyncedBannersOff');
      const already = new Set(CJBannersOff.sitesOf(unsyncedBannersOff));
      sites = sites.filter((site) => !already.has(site));
      if (!sites.length) return;
      await CJState.writer.run(() => CJBannersOff.unlift(sites));
    } catch (e) {
      console.warn('Cookie Jar: could not apply a banners-off choice synced from another device in incognito', e);
    }
    await removeStylesReached(new Set(sites), false);
  }

  // storage.onChanged: auto-reject turned off (onPrefsChanged), and pauses and banners-off
  // choices synced in from another device (onPausedSitesChanged, onBannersOffChanged), apply
  // live. Nothing else here reacts to storage.
  async function onStorageChanged(changes, area) {
    if (area !== 'sync') return;
    await Promise.all([
      onPrefsChanged(changes.preferences), onPausedSitesChanged(changes.pausedSites), onBannersOffChanged(changes.bannersOffSites),
    ]);
  }

  // What Cookie Jar holds back from deletion in cookie store storeId ('0' is the
  // regular one; any other is incognito's), in CookieJarPolicy.cookieHeld's shape: the
  // paused sites; the sites of the frames those pauses reach (G4); the top sites of
  // tabs whose state is unknown, the sites held for a sign-in (CJHolds), and the top
  // sites of live tabs (CJLive), whose own cookies and those partitioned under them are
  // held; whether local sites run; and whether Cookie Jar is snoozed, which holds every
  // cookie of every store. A store's cookies come only from its own tabs (regular ones
  // for '0', incognito ones otherwise), and its holds from them, so only those count.
  async function heldState(storeId) {
    const incognito = storeId !== '0';
    const [pausedSites, prefs, records, tabs, snoozeUntil, signinSites, liveSites] = await Promise.all([
      effective(incognito), CJPolicy.getPrefs(), CJState.get('session', 'tabs', {}), openTabs(), CJSnooze.until(),
      CJHolds.heldSites(incognito), CJLive.heldSites(incognito),
    ]);
    const pausedFrameSites = new Set();
    const narrowSites = new Set([...signinSites, ...liveSites]);
    await Promise.all(tabs.filter((tab) => Boolean(tab.incognito) === incognito).map(async (tab) => {
      for (const f of await framesReached(tab.id, pausedSites)) pausedFrameSites.add(siteOf(f.url));
      const record = records[String(tab.id)];
      // A record made before its page is known has no topSite yet: the tab's URL tells.
      const site = record && record.unknown ? (record.topSite || siteOf(tab.url)) : null;
      if (site) narrowSites.add(site);
    }));
    return {
      pausedSites, pausedFrameSites, narrowSites, runOnLocalSites: prefs.runOnLocalSites === true, snoozed: snoozeUntil !== null,
    };
  }

  return {
    migrate, effective, list, pause, resume, importSites, removeEngineStyles, removeEngineStylesForSite,
    removeEngineStylesForTopSite, removeEngineStylesInPausedFrames, removeEngineStylesEverywhere, onStorageChanged, heldState,
  };
})();
