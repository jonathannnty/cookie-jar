'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// The person's own pauses, by site (eTLD+1), as stored lists: sync `pausedSites`,
// 1.1.2's sync `pausedDomains` (hostnames, still read and kept for devices on 1.1.2),
// local `unsyncedPauses` (sync was full) and session `incognitoPauses`. Pure; reads
// CookieJarSite lazily as a global. Lists come back sorted, each site once.
const CookieJarPauses = (() => {
  // A stored list, or [] for a key that is absent (or holds no array).
  const listOf = (value) => (Array.isArray(value) ? value : []);
  const sorted = (sites) => [...new Set(sites)].sort();
  const siteOf = (host) => CookieJarSite.siteOf(host);

  // sites and 1.1.2's legacy hostnames, as one list of sites. Entries with no site go.
  function mergeLegacy(sites, legacyHosts) {
    return sorted([...listOf(sites), ...listOf(legacyHosts)].map(siteOf).filter(Boolean));
  }

  function add(list, site) {
    return sorted([...listOf(list), site]);
  }

  function remove(list, site) {
    return listOf(list).filter((s) => s !== site);
  }

  // 1.1.2's hostnames without those on site, so a resumed site's legacy pause cannot
  // come back through mergeLegacy. Every other entry stays as 1.1.2 wrote it.
  function legacyAfterResume(legacyHosts, site) {
    return listOf(legacyHosts).filter((host) => siteOf(host) !== site);
  }

  // The sites paused for a regular or an incognito page: every regular pause, and in
  // incognito also the pauses made there.
  function effective({ pausedSites, pausedDomains, unsyncedPauses, incognitoPauses } = {}, incognito) {
    const sites = [...listOf(pausedSites), ...listOf(unsyncedPauses), ...(incognito ? listOf(incognitoPauses) : [])];
    return new Set(mergeLegacy(sites, pausedDomains));
  }

  return { mergeLegacy, add, remove, legacyAfterResume, effective };
})();
