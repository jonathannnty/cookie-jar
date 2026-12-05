'use strict';

// One decision for a page or frame: does Cookie Jar act or stand down, and why.
// Pure; reads CookieJarSite and CookieJarSigninList lazily as globals.
const CookieJarPolicy = (() => {
  // The action offered for each reason.
  const ACTIONS = {
    'active': 'something-broken',
    'paused-by-you': 'resume',
    'auto-page-covered': 'turn-back-on',
    'auto-page-locked': 'turn-back-on',
    'local-site': 'run-on-local-sites',
    'tab-unknown': 'reload-tab',
    'needs-reload': 'reload-tab',
    'signin-page': 'something-broken',
    'banners-off-by-you': 'something-broken',
    'not-web': 'something-broken',
    'no-access': 'something-broken',
    'cookies-off-by-you': 'turn-on',
  };

  const STAND_DOWN = new Set(['needs-reload', 'paused-by-you', 'tab-unknown', 'local-site', 'signin-page', 'not-web', 'no-access']);
  const BANNERS_OFF = new Set(['auto-page-covered', 'auto-page-locked', 'banners-off-by-you']);
  const ORDER = ['needs-reload', 'paused-by-you', 'auto-page-covered', 'auto-page-locked', 'tab-unknown',
    'local-site', 'signin-page', 'banners-off-by-you', 'cookies-off-by-you'];

  const isWeb = (url) => typeof url === 'string' && /^https?:\/\//i.test(url.trim());

  function siteOrNull(url) {
    try { return CookieJarSite.siteOf(url) || null; } catch (_) { return null; }
  }

  function cookiesOffByYou(prefs) {
    if (prefs.autoApply === false) return true;
    if (prefs.mode === 'advanced') {
      const c = prefs.categories || {};
      return c.tracking !== false && c.advertising !== false && c.analytics !== false;
    }
    return !!(prefs.simple && prefs.simple.optional === true);
  }

  function result(list) {
    const reasons = list.map(([reason, until]) => ({ reason, until }));
    let mode = 'active';
    if (reasons.some((r) => STAND_DOWN.has(r.reason))) mode = 'stand-down';
    else if (reasons.some((r) => BANNERS_OFF.has(r.reason))) mode = 'banners-off';
    const actions = reasons.length
      ? reasons.map((r) => ({ reason: r.reason, action: ACTIONS[r.reason] }))
      : [{ reason: 'active', action: ACTIONS.active }];
    return { mode, reasons, actions };
  }

  function decide(input) {
    const { url, topUrl, now, tab, access } = input;
    const prefs = input.prefs || {};
    if (!isWeb(topUrl)) return result([['not-web', null]]);
    if (access === 'none') return result([['no-access', null]]);

    const topSite = siteOrNull(topUrl);
    const frameSite = siteOrNull(url);
    const paused = input.pausedSites || [];
    // An automatic pause holds in a tab until the tab's next top-level commit after its
    // until (spec 5.8 "Expiry"): until is compared with the time the tab's page was
    // committed, tab.topCommittedAt, or with now when that is not known.
    const auto = topSite && input.autoPauses ? input.autoPauses[topSite] : null;
    const committedAt = tab && typeof tab.topCommittedAt === 'number' ? tab.topCommittedAt : now;
    const autoLive = auto && (typeof auto.until !== 'number' || auto.until > committedAt) ? auto : null;
    const autoReason = autoLive && (autoLive.reason === 'auto-page-covered' || autoLive.reason === 'auto-page-locked')
      ? autoLive.reason : null;

    const has = {
      'needs-reload': !!(tab && tab.needsReload),
      'paused-by-you': (topSite && paused.includes(topSite)) || (frameSite && paused.includes(frameSite)),
      'auto-page-covered': autoReason === 'auto-page-covered',
      'auto-page-locked': autoReason === 'auto-page-locked',
      'tab-unknown': !!(tab && tab.unknown),
      'local-site': CookieJarSite.isLocal(topUrl) && !prefs.runOnLocalSites,
      'signin-page': CookieJarSigninList.isProviderHost(CookieJarSite.hostOf(url))
        || CookieJarSigninList.isProviderHost(CookieJarSite.hostOf(topUrl)),
      'banners-off-by-you': !(prefs.autoConsent && prefs.autoConsent.enabled),
      'cookies-off-by-you': cookiesOffByYou(prefs),
    };
    return result(ORDER.filter((r) => has[r]).map((r) => [r, autoReason === r ? (typeof autoLive.until === 'number' ? autoLive.until : null) : null]));
  }

  // Is this cookie held back from deletion? `held` is
  // {pausedSites, pausedFrameSites, narrowSites: Set, runOnLocalSites: boolean}.
  function cookieHeld(cookie, held) {
    const domain = cookie.domain || '';
    const s = siteOrNull(domain);
    const p = siteOrNull(cookie.partitionKey && cookie.partitionKey.topLevelSite);
    if (CookieJarSigninList.protectsCookieDomain(domain.replace(/^\./, ''))) return true;
    if ((s && held.pausedSites.has(s)) || (p && held.pausedSites.has(p))) return true;
    if (s && held.pausedFrameSites.has(s)) return true;
    if (!held.runOnLocalSites && (CookieJarSite.isLocal(domain) || (p && CookieJarSite.isLocal(p)))) return true;
    return !!((s && held.narrowSites.has(s)) || (p && held.narrowSites.has(p)));
  }

  return { decide, cookieHeld, ACTIONS };
})();
