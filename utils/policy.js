'use strict';

// One decision for a page or frame: does Cookie Jar act or stand down, and why.
// Pure; reads CookieJarSite and CookieJarSigninList lazily as globals.
const CookieJarPolicy = (() => {
  // The actions offered for each reason, in spec 5.9's order. A structural sign-in page
  // offers STRUCTURAL_SIGNIN_ACTIONS instead of its row here, which is the listed kind's.
  const ACTIONS = {
    'active': ['something-broken'],
    'snoozed': ['resume-now'],
    'paused-by-you': ['resume'],
    'auto-reloads': ['keep-paused', 'turn-back-on'],
    'auto-redirect-loop': ['keep-paused', 'turn-back-on', 'clear-and-reload'],
    'auto-banner-loop': ['turn-back-on'],
    'auto-page-covered': ['turn-back-on'],
    'auto-page-locked': ['turn-back-on'],
    'signin-page': ['something-broken'],
    'signin-hold': ['not-signing-in'],
    'live-session': ['not-in-call'],
    'presenting': ['turn-back-on-now'],
    'local-site': ['run-on-local-sites'],
    'tab-unknown': ['reload-tab'],
    'needs-reload': ['reload-tab'],
    'banners-off-by-you': ['something-broken'],
    'site-banners-off-by-you': ['turn-back-on'],
    'cookies-off-by-you': ['turn-on'],
    'not-web': ['something-broken'],
    'no-access': ['something-broken'],
  };
  Object.values(ACTIONS).forEach(Object.freeze);
  Object.freeze(ACTIONS);
  const STRUCTURAL_SIGNIN_ACTIONS = ['not-signing-in'];

  const STAND_DOWN = new Set(['needs-reload', 'snoozed', 'paused-by-you', 'auto-reloads', 'auto-redirect-loop', 'tab-unknown',
    'local-site', 'signin-page', 'signin-hold', 'live-session', 'not-web', 'no-access']);
  const BANNERS_OFF = new Set(['auto-banner-loop', 'auto-page-covered', 'auto-page-locked', 'presenting',
    'site-banners-off-by-you', 'banners-off-by-you']);
  const ORDER = ['needs-reload', 'snoozed', 'paused-by-you', 'auto-reloads', 'auto-redirect-loop', 'auto-banner-loop',
    'auto-page-covered', 'auto-page-locked', 'tab-unknown', 'local-site', 'signin-page', 'signin-hold', 'live-session',
    'presenting', 'site-banners-off-by-you', 'banners-off-by-you', 'cookies-off-by-you'];
  // The reasons each kind of automatic record may carry.
  const AUTO_REASONS = {
    standDown: ['auto-reloads', 'auto-redirect-loop'],
    banners: ['auto-banner-loop', 'auto-page-covered', 'auto-page-locked'],
  };

  const isWeb = (url) => typeof url === 'string' && /^https?:\/\//i.test(url.trim());

  function siteOrNull(url) {
    try { return CookieJarSite.siteOf(url) || null; } catch (_) { return null; }
  }

  // Is the site in the list? The list is an array or a Set, or absent.
  const inList = (sites, site) => !!sites && !!site && (typeof sites.has === 'function' ? sites.has(site) : sites.includes(site));

  // Is a record that ends at `until` still on at time `at`? With no usable time to compare
  // with, it is: an unknown clock fails toward standing down.
  const lasts = (until, at) => typeof until === 'number' && (!Number.isFinite(at) || until > at);
  // The same, for a record that is open-ended while its until is not a number.
  const lastsOrOpen = (until, at) => typeof until !== 'number' || lasts(until, at);
  // A suppression counts only while it is known to hold.
  const suppressed = (until, now) => typeof until === 'number' && Number.isFinite(now) && until > now;

  const numberOrNull = (value) => (typeof value === 'number' ? value : null);

  function cookiesOffByYou(prefs) {
    if (prefs.autoApply === false) return true;
    if (prefs.mode === 'advanced') {
      const c = prefs.categories || {};
      return c.tracking !== false && c.advertising !== false && c.analytics !== false;
    }
    return !!(prefs.simple && prefs.simple.optional === true);
  }

  // The two reasons the preferences alone give, in the policy's order (spec 5.4).
  function settingsReasons(prefs) {
    const out = [];
    if (!(prefs.autoConsent && prefs.autoConsent.enabled)) out.push('banners-off-by-you');
    if (cookiesOffByYou(prefs)) out.push('cookies-off-by-you');
    return out;
  }

  // The top site's automatic records, {standDown?, banners?}. Phase 1 stored one record,
  // {kind: 'banner', reason, since, until}: it reads as the banners one.
  function autoRecords(input) {
    const topSite = siteOrNull(input.topUrl);
    const stored = (topSite && input.autoPauses && input.autoPauses[topSite]) || {};
    return stored.kind === 'banner' ? { banners: stored } : stored;
  }

  // The automatic record that gives this reason, or null: only a reason of the record's own kind counts.
  function autoRecordFor(reason, input) {
    const records = autoRecords(input);
    const kind = Object.keys(AUTO_REASONS).find((k) => AUTO_REASONS[k].includes(reason));
    const record = kind ? records[kind] : null;
    return record && record.reason === reason ? record : null;
  }

  // When the reason ends by itself, or null: open-ended, or not a timed reason.
  function untilOf(reason, input) {
    if (reason === 'snoozed') return numberOrNull(input.snoozeUntil);
    if (reason === 'signin-hold') return numberOrNull(input.holds[siteOrNull(input.topUrl)].until);
    if (reason === 'live-session') return numberOrNull(input.live.until);
    if (reason === 'presenting') return numberOrNull(input.presenting.until);
    const auto = autoRecordFor(reason, input);
    return auto ? numberOrNull(auto.until) : null;
  }

  function result(reasons) {
    let mode = 'active';
    if (reasons.some((r) => STAND_DOWN.has(r.reason))) mode = 'stand-down';
    else if (reasons.some((r) => BANNERS_OFF.has(r.reason))) mode = 'banners-off';
    const shown = reasons.length ? reasons : [{ reason: 'active' }];
    const actions = shown.flatMap((r) => (r.structural ? STRUCTURAL_SIGNIN_ACTIONS : ACTIONS[r.reason])
      .map((action) => ({ reason: r.reason, action })));
    return { mode, reasons, actions };
  }

  function decide(input) {
    const { url, topUrl, now, tab, access } = input;
    const prefs = input.prefs || {};
    if (!isWeb(topUrl)) return result([{ reason: 'not-web', until: null }]);
    if (access === 'none') return result([{ reason: 'no-access', until: null }]);

    const topSite = siteOrNull(topUrl);
    const frameSite = siteOrNull(url);
    const onEitherSite = (sites) => inList(sites, topSite) || inList(sites, frameSite);
    // An automatic pause holds in a tab until the tab's next top-level commit after its
    // until (spec 5.8 "Expiry"): until is compared with the time the tab's page was
    // committed, tab.topCommittedAt, or with now when that is not known.
    const committedAt = tab && typeof tab.topCommittedAt === 'number' ? tab.topCommittedAt : now;
    const auto = (reason) => {
      const record = autoRecordFor(reason, input);
      return !!record && lastsOrOpen(record.until, committedAt);
    };
    const suppress = (topSite && input.holdSuppress && input.holdSuppress[topSite]) || {};
    const hold = topSite && input.holds ? input.holds[topSite] : null;
    // A listed provider page is one the manifest keeps Cookie Jar's scripts out of. A
    // structural one only has a sign-in URL's shape, so the person can say it is not one.
    const listedSignin = CookieJarSigninList.isProviderHost(CookieJarSite.hostOf(url))
      || CookieJarSigninList.isProviderHost(CookieJarSite.hostOf(topUrl));
    const structuralSignin = !listedSignin && input.structuralSignin === true && !suppressed(suppress.signin, now);

    const settings = settingsReasons(prefs);
    const has = {
      'needs-reload': !!(tab && tab.needsReload),
      'snoozed': lasts(input.snoozeUntil, now),
      'paused-by-you': onEitherSite(input.pausedSites),
      'auto-reloads': auto('auto-reloads'),
      'auto-redirect-loop': auto('auto-redirect-loop'),
      'auto-banner-loop': auto('auto-banner-loop'),
      'auto-page-covered': auto('auto-page-covered'),
      'auto-page-locked': auto('auto-page-locked'),
      'tab-unknown': !!(tab && tab.unknown),
      'local-site': CookieJarSite.isLocal(topUrl) && !prefs.runOnLocalSites,
      'signin-page': listedSignin || structuralSignin,
      'signin-hold': !!hold && lasts(hold.until, now) && !suppressed(suppress.signin, now),
      'live-session': !!input.live && lastsOrOpen(input.live.until, now) && !suppressed(suppress.live, now),
      'presenting': !!input.presenting && lastsOrOpen(input.presenting.until, now),
      'site-banners-off-by-you': onEitherSite(input.bannersOffSites),
      'banners-off-by-you': settings.includes('banners-off-by-you'),
      'cookies-off-by-you': settings.includes('cookies-off-by-you'),
    };
    return result(ORDER.filter((reason) => has[reason]).map((reason) => ({
      reason,
      until: untilOf(reason, input),
      // Marks the sign-in page the person can turn back on: its action differs, and
      // "Not signing in?" clears it (CookieJarStatus.remainingAfter).
      ...(reason === 'signin-page' && structuralSignin ? { structural: true } : {}),
    })));
  }

  // Is this cookie held back from deletion? `held` is {snoozed: boolean, pausedSites,
  // pausedFrameSites, narrowSites, runOnLocalSites: boolean}; each list is an array or a Set.
  function cookieHeld(cookie, held) {
    if (held.snoozed === true) return true; // a snooze holds every cookie (spec 5.3)
    const domain = cookie.domain || '';
    const s = siteOrNull(domain);
    const p = siteOrNull(cookie.partitionKey && cookie.partitionKey.topLevelSite);
    if (CookieJarSigninList.protectsCookieDomain(domain.replace(/^\./, ''))) return true;
    if (inList(held.pausedSites, s) || inList(held.pausedSites, p)) return true;
    if (inList(held.pausedFrameSites, s)) return true;
    if (!held.runOnLocalSites && (CookieJarSite.isLocal(domain) || (p && CookieJarSite.isLocal(p)))) return true;
    return inList(held.narrowSites, s) || inList(held.narrowSites, p);
  }

  // Whether a reason sets the decision's mode (stand-down or banners-off). Only
  // cookies-off-by-you sets none.
  const setsMode = (reason) => STAND_DOWN.has(reason) || BANNERS_OFF.has(reason);

  return { decide, cookieHeld, setsMode, settingsReasons, ACTIONS };
})();
