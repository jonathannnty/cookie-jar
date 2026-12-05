'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// When a cookie the rule would delete may go: graceMs after it was first seen, so a
// page that sets a cookie and reads it back in the same breath still works; and while
// a tab's top-level navigation involves the cookie's site (a sign-in redirect is one),
// not before that navigation ends, nor later than maxDeferMs after it was seen. Holds
// only keys, sites and times; no timers, no chrome.* calls.
const CookieJarQueue = (() => {
  function create({ graceMs = 5000, maxDeferMs = 30000 } = {}) {
    // key -> {key, site, seenAt}, in the order first seen.
    const items = new Map();
    // tabId -> the sites its in-flight top-level navigation involves.
    const navigations = new Map();

    const navigating = (site) => [...navigations.values()].some((sites) => sites.has(site));
    const dueAt = (item) => item.seenAt + (navigating(item.site) ? Math.max(graceMs, maxDeferMs) : graceMs);

    // A key seen again keeps its first sighting: the wait never starts over.
    function add(key, site, now) {
      if (!items.has(key)) items.set(key, { key, site, seenAt: now });
    }

    // sites: the sites tab tabId's navigation involves; null when it has ended.
    function setNavigation(tabId, sites) {
      if (sites === null || sites === undefined) navigations.delete(tabId);
      else navigations.set(tabId, new Set(sites));
    }

    // Removes and returns the items due at now, in the order first seen.
    function takeDue(now) {
      const due = [...items.values()].filter((item) => now >= dueAt(item));
      for (const item of due) items.delete(item.key);
      return due.map((item) => ({ ...item }));
    }

    // When the next item is due (now, for one overdue), or null when none waits.
    function nextDueAt(now) {
      if (!items.size) return null;
      let earliest = Infinity;
      for (const item of items.values()) earliest = Math.min(earliest, dueAt(item));
      return Math.max(now, earliest);
    }

    return { add, setNavigation, takeDue, nextDueAt };
  }

  return { create };
})();
