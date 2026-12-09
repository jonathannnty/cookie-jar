'use strict';

// One decision for "should this cookie be deleted?", used by every cookie path.
// The floor (necessary, session, authentication) and the keep list can never be
// deleted, whatever the patterns, age rule, per-site chips, imports or mode say.
// Needs CookieJarSite (utils/site.js) and CookiePrefs (utils/prefs.js); it does not call chrome.* itself.
const CookieJarRules = (() => {
  const FLOOR = new Set(['necessary', 'session', 'authentication']);
  const TRACKERS = new Set(['tracking', 'advertising', 'analytics']);
  const CHIP_CATEGORIES = ['tracking', 'advertising', 'analytics', 'functional'];
  const MICROSOFT_SITES = new Set(['office.com', 'cloud.microsoft']);
  const MICROSOFT_KEPT = new Set(['MUID', 'MC1', 'MUIDB']);

  // Cookies that look like tracking by name but a site needs. test_cookie is
  // doubleclick.net's ad probe, but other sites use the name to check cookies work.
  function isKept(name, domain) {
    const site = CookieJarSite.siteOf(domain);
    if (name === 'test_cookie') return site !== 'doubleclick.net';
    if (MICROSOFT_KEPT.has(name)) return MICROSOFT_SITES.has(site);
    return false;
  }

  // Glob patterns: `*` any run, `?` one character; whole name, case-insensitive.
  function patternToRegex(pattern) {
    const escaped = String(pattern).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
    return new RegExp('^' + escaped + '$', 'i');
  }

  // A pattern a person may add, typed or imported (spec 5.5, no pattern that matches
  // everything): an exact cookie name of any length (fr, _ga), or a pattern with a
  // wildcard (* or ?) and at least 3 other characters (__utm*), so *, .*, ab* and *a*
  // are not. Stored patterns are not checked again.
  function isAcceptablePattern(pattern) {
    if (typeof pattern !== 'string' || pattern === '') return false;
    if (!/[*?]/.test(pattern)) return true;
    return pattern.replace(/[*?]/g, '').length >= 3;
  }

  // customRules.blockedPatterns as RegExps, skipping entries that are not strings. A
  // batch of cookies compiles them once and passes them in as ctx.compiledPatterns.
  function compilePatterns(customRules) {
    const patterns = customRules && Array.isArray(customRules.blockedPatterns) ? customRules.blockedPatterns : [];
    return patterns.filter((p) => typeof p === 'string').map(patternToRegex);
  }

  // Why the rule deletes a cookie: the step of spec 5.5's order that decided, 'chip' (the
  // site's chip for its category is off), 'pattern', 'age' or 'mode' (Simple or Advanced);
  // null when it keeps the cookie. Visit scoping (CJVisits, PC16) defers only what the mode
  // decided. ctx: {name, domain, site, expirationDate, now}, and optionally compiledPatterns
  // (compilePatterns(customRules)), used in place of customRules.blockedPatterns.
  function deleteReason(classification, prefs, customRules, ctx) {
    if (!ctx) return null;
    prefs = CookiePrefs.mergePrefs(prefs || {});
    if (prefs.autoApply === false) return null;
    const category = classification && classification.category;
    if (FLOOR.has(category) || isKept(ctx.name, ctx.domain)) return null;

    const rules = customRules || {};
    const domains = Array.isArray(rules.domains) ? rules.domains : [];
    const rule = ctx.site ? domains.find((r) => r && r.domain === ctx.site) : undefined;
    const chip = rule && rule.overrides && CHIP_CATEGORIES.includes(category) ? rule.overrides[category] : undefined;
    if (typeof chip === 'boolean') return chip ? null : 'chip';

    const patterns = Array.isArray(ctx.compiledPatterns) ? ctx.compiledPatterns : compilePatterns(rules);
    if (patterns.some((re) => re.test(ctx.name))) return 'pattern';
    // The age rule: 1 day at least. A smaller number (a negative one would take every
    // persistent cookie) is no rule.
    if (category !== 'functional' && Number.isFinite(rules.maxAgeDays) && rules.maxAgeDays >= 1 &&
        typeof ctx.expirationDate === 'number' &&
        ctx.expirationDate * 1000 - ctx.now > rules.maxAgeDays * 86400 * 1000) return 'age';

    let byMode;
    if (prefs.mode === 'advanced') {
      byMode = (TRACKERS.has(category) || category === 'functional') && prefs.categories[category] === false;
    } else if (TRACKERS.has(category)) {
      byMode = !prefs.simple.optional;
    } else {
      byMode = category === 'functional' && prefs.simple.functional === false;
    }
    return byMode ? 'mode' : null;
  }

  // Whether the rule deletes the cookie (deleteReason gives a step).
  function shouldDelete(classification, prefs, customRules, ctx) {
    return deleteReason(classification, prefs, customRules, ctx) !== null;
  }

  function migrateCustomRules(rules) {
    if (!rules || !Array.isArray(rules.domains)) return { rules, changed: false };
    const bySite = new Map();
    for (const entry of rules.domains) {
      const site = CookieJarSite.normaliseSiteInput(entry && entry.domain);
      if (!site) continue;
      if (!bySite.has(site)) bySite.set(site, {});
      const merged = bySite.get(site);
      const overrides = (entry.overrides && typeof entry.overrides === 'object') ? entry.overrides : {};
      for (const key of Object.keys(overrides)) {
        if (CHIP_CATEGORIES.includes(key) && typeof overrides[key] === 'boolean') merged[key] = overrides[key];
      }
    }
    const domains = [...bySite].map(([domain, overrides]) => ({ domain, overrides }));
    return { rules: { ...rules, domains }, changed: JSON.stringify(domains) !== JSON.stringify(rules.domains) };
  }

  return { FLOOR, TRACKERS, isKept, patternToRegex, isAcceptablePattern, compilePatterns, deleteReason, shouldDelete, migrateCustomRules };
})();
