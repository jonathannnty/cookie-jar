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
//   on ends it (turnBackOn).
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

  // The list in `next` written to area's key only when it differs from what is stored there
  // (an absent key reads as []). Writer tasks write with this, never CJState.update: that
  // queues on the same writer, so it would wait for the task that called it.
  async function writeList(area, key, stored, next) {
    if (JSON.stringify(listOf(stored)) !== JSON.stringify(next)) await chrome.storage[area].set({ [key]: next });
  }

  // The sites where the person turned banner handling off, for a page in a regular tab or an
  // incognito one, sorted: sync's and those kept on this device while sync was full, and in
  // incognito also those chosen in this incognito session. CJPolicy.inputFor reads them.
  async function sites(incognito) {
    const [sync, local, session] = await Promise.all([
      chrome.storage.sync.get('bannersOffSites'), chrome.storage.local.get('unsyncedBannersOff'),
      incognito ? chrome.storage.session.get('incognitoBannersOff') : {},
    ]);
    return [...new Set([
      ...sitesOf(sync.bannersOffSites), ...sitesOf(local.unsyncedBannersOff), ...sitesOf(session.incognitoBannersOff),
    ])].sort();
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

  // The site's answered record goes, in a writer task: its answer went with its cookies.
  async function forgetAnswered(site, incognito) {
    const [area, key] = answeredKey(incognito);
    const stored = await CJState.get(area, key, {});
    if (!isObject(stored) || !Object.hasOwn(stored, site)) return;
    const { [site]: _gone, ...rest } = stored;
    await chrome.storage[area].set({ [key]: rest });
  }

  // A site's cookies in one store: its own, on any of its hosts and paths, and those
  // partitioned under it, for https and http, as CJCookies reads them for Reset. A partition
  // key Chrome refuses (an http one, in some versions) reads nothing.
  async function siteCookies(site, storeId) {
    const partitioned = async (topLevelSite) => {
      try {
        return await chrome.cookies.getAll({ partitionKey: { topLevelSite }, storeId });
      } catch (_) {
        return [];
      }
    };
    const lists = await Promise.all([
      chrome.cookies.getAll({ domain: site, storeId }), partitioned(`https://${site}`), partitioned(`http://${site}`),
    ]);
    return lists.flat();
  }

  // The site's consent-state cookies in one store go (siteCookies, by name): a removal by
  // the cookie's exact URL, store and partition. Chrome takes every cookie of that name the
  // URL carries, and for a partitioned removal the unpartitioned ones too, so one whose
  // removal would take another site's cookie stays. Each confirmed deletion reaches the
  // breakage rules as a Reset's does ('reset': the site's deletion for R2(a), no name kept);
  // none is counted on a badge or in the log. Resolves to the number deleted; never rejects.
  async function deleteConsentCookies(site, storeId) {
    const hostOf = (cookie) => String(cookie.domain || '').replace(/^\./, '');
    const keyOf = (cookie) => [cookie.storeId || storeId, cookie.domain, cookie.path, cookie.name,
      (cookie.partitionKey && cookie.partitionKey.topLevelSite) || ''].join('|');
    // A cookie of the site: its own, or one partitioned under it.
    const ofSite = (cookie) => CookieJarSite.siteOf(cookie.partitionKey ? cookie.partitionKey.topLevelSite : hostOf(cookie)) === site;
    let cookies = [];
    try {
      cookies = (await siteCookies(site, storeId)).filter((cookie) => CookieClassifier.isConsentCookie(cookie.name));
    } catch (e) {
      console.warn("Cookie Jar: could not read a site's cookies", e);
    }
    let deleted = 0;
    for (const cookie of cookies) {
      try {
        const details = {
          url: (cookie.secure ? 'https://' : 'http://') + hostOf(cookie) + (cookie.path || '/'),
          name: cookie.name, storeId: cookie.storeId || storeId,
        };
        if (cookie.partitionKey) details.partitionKey = cookie.partitionKey;
        const partition = details.partitionKey ? details.partitionKey.topLevelSite : null;
        // Every cookie the removal takes (Chromium 149).
        const reach = async () => (await chrome.cookies.getAll({
          url: details.url, name: details.name, storeId: details.storeId, partitionKey: {},
        })).filter((c) => !c.partitionKey || (partition !== null && c.partitionKey.topLevelSite === partition));
        const taken = await reach();
        // Gone already (the removal of one of its siblings took it), or not the site's alone.
        if (!taken.some((c) => keyOf(c) === keyOf(cookie)) || !taken.every(ofSite)) continue;
        await chrome.cookies.remove(details);
        const left = new Set((await reach()).map(keyOf));
        for (const c of taken) {
          if (left.has(keyOf(c))) continue;
          deleted += 1;
          CJBreakage.cookieEvent(c.storeId || storeId, CookieJarSite.siteOf(hostOf(c)), c.name, 'deleted', 'reset');
        }
      } catch (e) {
        console.warn('Cookie Jar: could not delete a cookie', e);
      }
    }
    return deleted;
  }

  // CHOOSE_AGAIN, only ever for the person's click (CJMessages): site is the one the popup
  // named, and it must be the site the tab shows, the one its status names
  // (CJPolicy.pageUrlOf). Finding the tab's site, that check and every write are one writer
  // task, queued at once: the site is banners-off (synced false only when sync was full and
  // the choice stays on this device), and its answered record goes. Then, with banners off
  // already, so no page load in between can answer the banner again, the site's consent
  // cookies go in the tab's store and the engine's styles leave the site's pages; a choice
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
        const session = await chrome.storage.session.get('incognitoBannersOff');
        await writeList('session', 'incognitoBannersOff', session.incognitoBannersOff, P.add(session.incognitoBannersOff, site));
      } else {
        const sync = await chrome.storage.sync.get('bannersOffSites');
        marked = site;
        writing.add(site);
        try {
          await writeList('sync', 'bannersOffSites', sync.bannersOffSites, P.add(sync.bannersOffSites, site));
        } catch (e) {
          if (!isQuotaError(e)) throw e;
          const local = await chrome.storage.local.get('unsyncedBannersOff');
          await writeList('local', 'unsyncedBannersOff', local.unsyncedBannersOff, P.add(local.unsyncedBannersOff, site));
          synced = false;
        }
      }
      await forgetAnswered(site, incognito);
      return { incognito, storeId, synced };
    });
    return done.then(async (chosen) => {
      if (!chosen) return { ok: false };
      const deleted = await deleteConsentCookies(site, chosen.storeId);
      await CJPauses.removeEngineStylesForSite(site, chosen.incognito);
      return { ok: true, deleted, synced: chosen.synced };
    }).finally(() => {
      if (marked) writing.delete(marked);
    });
  }

  // Whether this worker's own Choose again is writing site to sync now (writing).
  const isWriting = (site) => writing.has(site);

  // Turn back on, for the person's banners-off on a site (TURN_BACK_ON, CJMessages).
  // incognito says whether it was asked in an incognito context; in either, the site leaves
  // all three lists (sync's, the one kept on this device while sync was full, and this
  // incognito session's), so its banners are Cookie Jar's again in every window. Entries
  // that read as the site go (sitesOf); every other entry stays as stored. One writer task.
  // Resolves to {ok: true}, or {ok: false} for no site.
  function turnBackOn(site, incognito) {
    return CJState.writer.run(async () => {
      const s = CookieJarSite.normaliseSiteInput(site);
      if (!s) return { ok: false };
      const others = (list) => listOf(list).filter((entry) => CookieJarSite.normaliseSiteInput(entry) !== s);
      const [sync, local, session] = await Promise.all([
        chrome.storage.sync.get('bannersOffSites'), chrome.storage.local.get('unsyncedBannersOff'),
        chrome.storage.session.get('incognitoBannersOff'),
      ]);
      await writeList('sync', 'bannersOffSites', sync.bannersOffSites, others(sync.bannersOffSites));
      await writeList('local', 'unsyncedBannersOff', local.unsyncedBannersOff, others(local.unsyncedBannersOff));
      await writeList('session', 'incognitoBannersOff', session.incognitoBannersOff, others(session.incognitoBannersOff));
      return { ok: true };
    });
  }

  return { recordAnswered, answered, sites, sitesOf, chooseAgain, isWriting, turnBackOn };
})();
