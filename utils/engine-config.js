'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// The vendored consent engine's config (autoconsent 18.14.0). It sets every key of
// the engine's Config, so no engine default applies unseen. The engine runs
// detect-only: it finds a banner and waits; it never rejects one on its own.
const CookieJarEngineConfig = (() => {
  // Rules the engine never runs (spec 5.4). The engine-rules lint flags
  // aws.amazon.com and automattic-cmp-optout (generic clicks) and no-transit-consent
  // (detection by utility classes), and rosbalt.ru (it hides a direct child of the
  // page's app root, #__next). sourcepoint-top answers nothing: its optOut only hides
  // the notice, which may be a "consent or pay" wall, and undoes the page's scroll lock,
  // and Cookie Jar never unlocks scrolling (spec 5.4, story D2). With no cosmetic flag,
  // Cookie Jar would count each hide as an answer. Sourcepoint-frame still answers
  // ordinary notices inside their frame; a wall is left to the person.
  // 'cookie-notice' and 'notice-cookie' are not rules in 18.14.0, so they are not listed.
  const DISABLED_CMPS = Object.freeze([
    'healthline-media', 'pornhub-compact-cookie-banner', 'no-transit-consent', 'automattic-cmp-optout', 'aws.amazon.com',
    'rosbalt.ru', 'sourcepoint-top',
  ]);

  // The Sourcepoint frame rule (sourcepoint-frame.ts detectCmp) recognises its
  // frame by URL: these paths, with one of these query parameters.
  const SP_PATHS = new Set(['/index.html', '/privacy-manager/index.html', '/ccpa_pm/index.html', '/us_pm/index.html']);
  const SP_PARAMS = ['message_id', 'requestUUID', 'consentUUID'];

  function build(enabled) {
    return {
      enabled: Boolean(enabled),
      autoAction: null, // detect-only: the worker sends optOut itself
      disabledCmps: [...DISABLED_CMPS],
      enablePrehide: false, // no page-wide speculative hiding
      enableCosmeticRules: true,
      enableGeneratedRules: true,
      enableHeuristicDetection: false,
      heuristicMode: 'off',
      enableHeuristicHitTest: false,
      enablePopupMutationObserver: false,
      detectRetries: 20,
      isMainWorld: false,
      prehideTimeout: 2000,
      visualTest: false,
      performanceLoggingEnabled: false,
      heuristicPopupSearchTimeout: 100,
      logs: { lifecycle: false, rulesteps: false, detectionsteps: false, evals: false, errors: false, messages: false, waits: false },
    };
  }

  // True when the vendored Sourcepoint frame rule would recognise a frame at url.
  function isSourcepointFrameUrl(url) {
    let u;
    try { u = new URL(url); } catch (_) { return false; }
    if (u.hostname === 'ccpa-notice.sp-prod.net' && u.searchParams.has('message_id')) return true;
    if (u.hostname === 'ccpa-pm.sp-prod.net') return true;
    return SP_PATHS.has(u.pathname) && SP_PARAMS.some((p) => u.searchParams.has(p));
  }

  return { DISABLED_CMPS, build, isSourcepointFrameUrl };
})();
