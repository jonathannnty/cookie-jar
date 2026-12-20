'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// The popup's three cookie rows, which act on all sites (spec 5.9): each row's
// flavour, its cookie's image (in icons/) and label, whether it is a protection,
// whether it shows on, off or mixed, whether it acts at all, and the preferences a
// change of it gives. prefs are as CookiePrefs.mergePrefs gives them; nothing here
// reads or writes storage, and a change returns new preferences without touching its
// input.
const CookieJarRows = (() => {
  // protection: turning the row off makes Cookie Jar do less (it rejects no banners, or
  // deletes no trackers), as pausing a site would there alone; so the popup asks first
  // whether to pause the site instead (story G7). Turning "Keep site preferences" off makes
  // it delete more, so it applies at once (task-16-round-1-findings I2).
  const ROWS = [
    { id: 'banners', flavour: 'choc', thumb: 'cookie-choc.svg', label: 'Auto-reject banners', protection: true },
    { id: 'trackers', flavour: 'redvelvet', thumb: 'cookie-redvelvet.png', label: 'Block trackers & ads', protection: true },
    { id: 'functional', flavour: 'matcha', thumb: 'cookie-matcha.svg', label: 'Keep site preferences', protection: false },
  ];
  // The Advanced categories the trackers row stands for.
  const TRACKERS = ['tracking', 'advertising', 'analytics'];

  const advanced = (prefs) => prefs.mode === 'advanced';

  // Banners: auto-reject is on. Trackers: Simple deletes optional cookies; Advanced
  // deletes all three tracker categories. Site preferences: functional cookies are
  // kept, in the mode in use.
  function isChecked(id, prefs) {
    if (id === 'banners') return Boolean(prefs.autoConsent.enabled);
    if (id === 'trackers') {
      return advanced(prefs) ? TRACKERS.every((category) => prefs.categories[category] === false) : !prefs.simple.optional;
    }
    if (id === 'functional') {
      return advanced(prefs) ? prefs.categories.functional !== false : prefs.simple.functional !== false;
    }
    return false;
  }

  // 'on' or 'off' as isChecked says, or 'mixed' when the Advanced categories behind the
  // row disagree: only the trackers row has more than one (story G2).
  function stateOf(id, prefs) {
    if (id === 'trackers' && advanced(prefs)) {
      const deleted = TRACKERS.filter((category) => prefs.categories[category] === false).length;
      if (deleted > 0 && deleted < TRACKERS.length) return 'mixed';
    }
    return isChecked(id, prefs) ? 'on' : 'off';
  }

  // Which rows act: while "Apply automatically" is off nothing is deleted, so the trackers
  // and site-preference rows change nothing (PC21). The banners row always acts.
  function rowsActive(prefs) {
    const on = prefs.autoApply !== false;
    return { trackers: on, functional: on };
  }

  // prefs with the row checked or not: the one field it stands for, in the mode in use
  // (all three tracker categories in Advanced).
  function withChange(id, checked, prefs) {
    const on = Boolean(checked);
    if (id === 'banners') return { ...prefs, autoConsent: { ...prefs.autoConsent, enabled: on } };
    if (id === 'trackers') {
      return advanced(prefs)
        ? { ...prefs, categories: { ...prefs.categories, ...Object.fromEntries(TRACKERS.map((category) => [category, !on])) } }
        : { ...prefs, simple: { ...prefs.simple, optional: !on } };
    }
    if (id === 'functional') {
      return advanced(prefs)
        ? { ...prefs, categories: { ...prefs.categories, functional: on } }
        : { ...prefs, simple: { ...prefs.simple, functional: on } };
    }
    return { ...prefs };
  }

  return { ROWS, isChecked, stateOf, rowsActive, withChange };
})();
