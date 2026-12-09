'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// "Answered here", Choose again, and the person's banners off per site (spec 5.9 and 5.11,
// D-28, story E5).
// - A banner the engine answered (CJEngine: an optOut that succeeded, with a rule that
//   clicks) is recorded for the tab's site, with its platform and the time: local
//   `answered`, the 500 sites answered last; session `incognitoAnswered` for an incognito
//   tab. The status says so on the site, with "Choose again on this site" (CJMessages).
// - Choose again runs only on the person's click: CHOOSE_AGAIN, from one of Cookie Jar's own
//   pages, for the site the tab shows (CJMessages). It turns banner handling off for the
//   site, in sync `bannersOffSites`; in local `unsyncedBannersOff` when sync is full
//   (reported as not synced); in session `incognitoBannersOff` when chosen in incognito.
//   Then the site's consent-state cookies (CookieClassifier.isConsentCookie) go, in the
//   tab's store, partitions under the site included, and the engine's styles leave the
//   site's pages. Nothing reloads, and no page's localStorage is touched.
// - The person's banners-off holds as their pauses do: a choice made in a regular window
//   holds in incognito too, and one made in incognito holds there only (sites). Turn back
//   on ends the choice of the context it is asked in; in incognito it also lifts a regular
//   window's choice for that incognito session only, in session `incognitoBannersOn`, as
//   resuming a pause there lifts a regular pause (`incognitoResumes`) (turnBackOn).
// Every change is one task on the writer. Nothing learned in incognito reaches local or
// sync storage. All of `answered` is kept here: storage only, nothing of it in memory.
const CJBannersOff = (() => {
  const P = CookieJarPauses;
  const { listOf } = P;
  // The most sites with an answered record, and the longest platform name kept in one.
  const MAX_ANSWERED = 500;
  const PLATFORM_CHARS = 100;
  // The sites this worker is turning banners off for now (chooseAgain), from just before
  // their write to sync until their engine styles are out. The storage change that write
  // causes is this device's own: CJPauses.onStorageChanged leaves these sites to the Choose
  // again that wrote them (isWriting), as it leaves a pause in flight to the pause. Each goes
  // as its Choose again ends, whatever its end, so this holds only those in flight.
  const writing = new Set();

  const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

  // Chrome rejects a storage.sync write over a quota with a message that names it, as
  // CJPauses reads it: Chrome 149 says 'Resource::kQuotaBytesPerItem quota exceeded' (or
  // kQuotaBytes, or kMaxItems), or the MAX_WRITE_OPERATIONS_PER_MINUTE quota.
  const isQuotaError = (e) => /quota/i.test(String(e && e.message));

  // A stored list of the person's banners-off sites, as every reader here reads it: each
  // entry through normaliseSiteInput (a URL reads as its site), and what is no site (a public
  // suffix, a wildcard, a number, null) dropped. A value that is no list reads as none.
  const sitesOf = (value) => listOf(value).map((entry) => CookieJarSite.normaliseSiteInput(entry)).filter(Boolean);

  // A stored list without the entries that read as site (sitesOf); every other entry stays
  // as stored.
  const without = (list, site) => listOf(list).filter((entry) => CookieJarSite.normaliseSiteInput(entry) !== site);

  // In one set, the lists in `next` that differ from those in `stored` (an absent key reads
  // as []), as CJPauses writes its own. Writer tasks write with this, never CJState.update:
  // that queues on the same writer, so it would wait for the task that called it.
  async function writeLists(area, stored, next) {
    const changed = Object.entries(next).filter(([key, list]) => JSON.stringify(listOf(stored[key])) !== JSON.stringify(list));
    if (changed.length) await chrome.storage[area].set(Object.fromEntries(changed));
  }

  // The sites where the person turned banner handling off, for a page in a regular tab or an
  // incognito one, sorted: sync's and those kept on this device while sync was full; in
  // incognito, less those lifted for this incognito session (incognitoBannersOn), and with
  // those chosen in it (incognitoBannersOff). CJPolicy.inputFor reads them.
  async function sites(incognito) {
    const [sync, local, session] = await Promise.all([
      chrome.storage.sync.get('bannersOffSites'), chrome.storage.local.get('unsyncedBannersOff'),
      incognito ? chrome.storage.session.get(['incognitoBannersOff', 'incognitoBannersOn']) : {},
    ]);
    const lifted = new Set(sitesOf(session.incognitoBannersOn));
    const regular = [...sitesOf(sync.bannersOffSites), ...sitesOf(local.unsyncedBannersOff)].filter((site) => !lifted.has(site));
    return [...new Set([...regular, ...sitesOf(session.incognitoBannersOff)])].sort();
  }

  // The sites whose banners-off is kept on this device only, while sync was full (local
  // unsyncedBannersOff): the full page marks them "not synced" (GET_PAUSES {detail}).
  async function unsynced() {
    const local = await chrome.storage.local.get('unsyncedBannersOff');
    return [...new Set(sitesOf(local.unsyncedBannersOff))].sort();
  }

  // A regular window's choice of the sites in list holds in incognito again: they leave the
  // lift list (incognitoBannersOn), as a pause made in a regular window, here or synced in,
  // leaves incognitoResumes (CJPauses). For a Choose again in a regular window, one synced in
  // from another device (CJPauses.onBannersOffChanged), and a regular Turn back on, which
  // tidies the list with it. Called inside a writer task. Session storage is memory, not disk.
  async function unlift(list) {
    const session = await chrome.storage.session.get('incognitoBannersOn');
    const lifted = listOf(session.incognitoBannersOn).filter((entry) => !list.includes(CookieJarSite.normaliseSiteInput(entry)));
    await writeLists('session', session, { incognitoBannersOn: lifted });
  }

  // Where a tab's answered records are kept: [area, key].
  const answeredKey = (incognito) => (incognito ? ['session', 'incognitoAnswered'] : ['local', 'answered']);

  // The record a time and a platform name make, or null for junk.
  const validRecord = (record) => (isObject(record) && Number.isFinite(record.at) && typeof record.platform === 'string'
    ? { platform: record.platform, at: record.at } : null);

  // The records, the MAX_ANSWERED answered last kept (junk counts as answered first).
  function capped(records) {
    const entries = Object.entries(records);
    if (entries.length <= MAX_ANSWERED) return records;
    const at = ([, record]) => (validRecord(record) ? record.at : -Infinity);
    return Object.fromEntries(entries.sort((a, b) => (at(b) > at(a)) - (at(b) < at(a))).slice(0, MAX_ANSWERED));
  }

  // The engine answered a banner of platform on site in the tab's page (CJEngine): the
  // site's record is now, in the tab's own storage (an incognito tab's in session storage;
  // a tab that cannot be read counts as incognito, so it reaches no disk). One writer task.
  // A failed write is logged; never rejects.
  async function recordAnswered(tabId, site, platform) {
    if (typeof site !== 'string' || !site || typeof platform !== 'string' || !platform) return;
    try {
      await CJState.writer.run(async () => {
        let incognito = true;
        try { incognito = Boolean((await chrome.tabs.get(tabId)).incognito); } catch (_) { /* gone */ }
        const [area, key] = answeredKey(incognito);
        const stored = await CJState.get(area, key, {});
        const records = isObject(stored) ? { ...stored } : {};
        delete records[site];
        records[site] = { platform: platform.slice(0, PLATFORM_CHARS), at: CJState.now() };
        await chrome.storage[area].set({ [key]: capped(records) });
      });
    } catch (e) {
      console.warn('Cookie Jar: could not record an answered banner', e);
    }
  }

  // The site's answered record, {platform, at}, in a regular or an incognito context: each
  // shows only in its own (a regular answer is in the regular store's cookies). null when
  // there is none, or it cannot be read.
  async function answered(site, incognito) {
    if (typeof site !== 'string' || !site) return null;
    const [area, key] = answeredKey(incognito);
    try {
      const records = await CJState.get(area, key, {});
      return isObject(records) && Object.hasOwn(records, site) ? validRecord(records[site]) : null;
    } catch (_) {
      return null;
    }
  }

  // The cookies Choose again deletes: where a consent platform keeps the person's answer.
  const consentState = (cookie) => CookieClassifier.isConsentCookie(cookie.name);

  // The site's answered record goes, in a writer task: its answer went with its cookies.
  async function forgetAnswered(site, incognito) {
    const [area, key] = answeredKey(incognito);
    const stored = await CJState.get(area, key, {});
    if (!isObject(stored) || !Object.hasOwn(stored, site)) return;
    const { [site]: _gone, ...rest } = stored;
    await chrome.storage[area].set({ [key]: rest });
  }

  // CHOOSE_AGAIN, only ever for the person's click (CJMessages): site is the one the popup
  // named, and it must be the site the tab shows, the one its status names
  // (CJPolicy.pageUrlOf). Finding the tab's site, that check and every write are one writer
  // task, queued at once: the site is banners-off (synced false only when sync was full and
  // the choice stays on this device), and its answered record goes. Then, with banners off
  // already, so no page load in between can answer the banner again, the site's consent
  // cookies go in the tab's store, through Reset's own deletion (CJCookies.clearSiteCookies,
  // limited to CookieClassifier.isConsentCookie's names: partitions under the site included,
  // a removal that would take another site's cookie skipped, each deletion reaching the
  // breakage rules as Reset's do), and the engine's styles leave the site's pages; a choice
  // made in incognito reaches incognito tabs only. Resolves to {ok: true, deleted, synced},
  // or {ok: false} when the tab is gone, shows no site, or shows another, and then nothing
  // is deleted or written. Rejects when a write fails other than on the sync quota: then
  // nothing is deleted.
  function chooseAgain(tabId, site) {
    let marked = null;
    const done = CJState.writer.run(async () => {
      let tab = null;
      try { tab = await chrome.tabs.get(tabId); } catch (_) { /* gone */ }
      const shown = tab ? CookieJarSite.siteOf(CJPolicy.pageUrlOf(await CJTabs.getTab(tabId), tab)) : null;
      if (!shown || shown !== site) return null;
      const incognito = Boolean(tab.incognito);
      const storeId = await CJCookies.storeIdFor(tabId);
      let synced = true;
      if (incognito) {
        // The session's own choice; a lift of the site in this session has no more to do.
        const session = await chrome.storage.session.get(['incognitoBannersOff', 'incognitoBannersOn']);
        await writeLists('session', session, {
          incognitoBannersOff: P.add(session.incognitoBannersOff, site), incognitoBannersOn: without(session.incognitoBannersOn, site),
        });
      } else {
        const sync = await chrome.storage.sync.get('bannersOffSites');
        marked = site;
        writing.add(site);
        try {
          await writeLists('sync', sync, { bannersOffSites: P.add(sync.bannersOffSites, site) });
        } catch (e) {
          if (!isQuotaError(e)) throw e;
          const local = await chrome.storage.local.get('unsyncedBannersOff');
          await writeLists('local', local, { unsyncedBannersOff: P.add(local.unsyncedBannersOff, site) });
          synced = false;
        }
        await unlift([site]);
      }
      await forgetAnswered(site, incognito);
      return { incognito, storeId, synced };
    });
    return done.then(async (chosen) => {
      if (!chosen) return { ok: false };
      const deleted = await CJCookies.clearSiteCookies(site, chosen.storeId, { only: consentState });
      await CJPauses.removeEngineStylesForSite(site, chosen.incognito);
      return { ok: true, deleted, synced: chosen.synced };
    }).finally(() => {
      if (marked) writing.delete(marked);
    });
  }

  // Whether this worker's own Choose again is writing site to sync now (writing).
  const isWriting = (site) => writing.has(site);

  // Turn back on, for the person's banners-off on a site (TURN_BACK_ON, CJMessages): it ends
  // the choice of the context it was asked in, as resuming a pause does (task-18-rulings-1,
  // rulings 2 and 3). Entries that read as the site go (sitesOf); every other entry stays as
  // stored. One writer task. Resolves to {ok: true}, or {ok: false} for no site.
  // - In incognito, the site leaves this incognito session's list, and a choice of it made
  //   in a regular window (sync's list, or the one kept on this device while sync was full)
  //   is lifted for this incognito session only: incognitoBannersOn. Nothing is written to
  //   sync or local. This write, the only one that adds to the lift list, keeps only the
  //   lifts of sites still off through the regular lists: the list is never larger than
  //   they were at its last write (its bound; the regular lists are bounded by sync's quota
  //   and by the person's own Choose agains).
  // - In a regular window, the site leaves sync's list and the unsynced one, its lift goes
  //   with them (unlift), and an incognito session's own choice stays.
  function turnBackOn(site, incognito) {
    return CJState.writer.run(async () => {
      const s = CookieJarSite.normaliseSiteInput(site);
      if (!s) return { ok: false };
      const [sync, local, session] = await Promise.all([
        chrome.storage.sync.get('bannersOffSites'), chrome.storage.local.get('unsyncedBannersOff'),
        incognito ? chrome.storage.session.get(['incognitoBannersOff', 'incognitoBannersOn']) : {},
      ]);
      if (incognito) {
        const regular = new Set([...sitesOf(sync.bannersOffSites), ...sitesOf(local.unsyncedBannersOff)]);
        const lifted = sitesOf(session.incognitoBannersOn).filter((entry) => regular.has(entry));
        await writeLists('session', session, {
          incognitoBannersOff: without(session.incognitoBannersOff, s),
          incognitoBannersOn: regular.has(s) ? P.add(lifted, s) : lifted,
        });
        return { ok: true };
      }
      await writeLists('sync', sync, { bannersOffSites: without(sync.bannersOffSites, s) });
      await writeLists('local', local, { unsyncedBannersOff: without(local.unsyncedBannersOff, s) });
      await unlift([s]);
      return { ok: true };
    });
  }

  // "Forget Cookie Jar's history" (FORGET_HISTORY, CJMessages), inside its writer task: the
  // answered records go, local `answered` and session `incognitoAnswered`
  // (task-22-additions item 1). They are kept in storage only, and every change to them is a
  // writer task of its own, so nothing waits in memory to write them back. The person's
  // banners-off sites stay. It queues nothing on the writer, so it may be called inside a
  // writer task. Rejects when a removal fails.
  async function clear() {
    await Promise.all([chrome.storage.local.remove('answered'), chrome.storage.session.remove('incognitoAnswered')]);
  }

  return { recordAnswered, answered, sites, sitesOf, unsynced, chooseAgain, isWriting, turnBackOn, unlift, clear };
})();
