'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
const CookiePrefs = (() => {
  const DEFAULT_PREFS = {
    mode: 'simple',
    autoApply: true,
    runOnLocalSites: false,
    categories: {
      necessary:      true,
      session:        true,
      authentication: true,
      tracking:       false,
      advertising:    false,
      analytics:      false,
      functional:     true,
      'third-party':  false,
      unknown:        false,
    },
    simple: {
      necessary:  true,
      functional: true,
      optional:   false,
    },
    autoConsent: {
      enabled: true,
    },
  };

  function mergePrefs(saved) {
    return Object.assign({}, DEFAULT_PREFS, saved, {
      // One canonical mode: only the exact string 'advanced' is Advanced.
      mode:        saved?.mode === 'advanced' ? 'advanced' : 'simple',
      categories:  Object.assign({}, DEFAULT_PREFS.categories, saved?.categories),
      simple:      Object.assign({}, DEFAULT_PREFS.simple,     saved?.simple),
      autoConsent: Object.assign({}, DEFAULT_PREFS.autoConsent, saved?.autoConsent),
    });
  }

  return { DEFAULT_PREFS, mergePrefs };
})();
