'use strict';

// Global namespace for MV3 compatibility (<script src>)
// A settings file (spec 5.9, story H11): reading one through the normalisers typed input
// goes through, building one, previewing what an import would change, and the stored
// cookies a name pattern would delete (story B11). Pure: it reads no storage and no
// cookies itself; a page passes in what it read (CookieJarSettings.forFile, and cookies
// with their values dropped). A file is untrusted: only the keys Cookie Jar knows are
// read from it, each as its own property, into new objects, so a __proto__ or constructor
// key never reaches a prototype. Needs CookiePrefs (utils/prefs.js), CookieClassifier
// (utils/cookie-classifier.js), CookieJarSite (utils/site.js, with tldts) and CookieJarRules
// (utils/cookie-rules.js) loaded first.
const CookieJarSettingsFile = (() => {
  // A preview's areas, in the order it lists them, with the heading a page shows for each.
  const AREAS = {
    floor: 'Cookies kept to protect sign-ins and settings',
    preferences: 'Preferences',
    rules: 'Per-site rules',
    patterns: 'Block by cookie name',
    pauses: 'Paused sites',
  };

  const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const absent = (value) => value === undefined || value === null;
  // obj's own key, or undefined: never a value inherited from a prototype.
  const own = (obj, key) => (isObject(obj) && Object.prototype.hasOwnProperty.call(obj, key) ? obj[key] : undefined);
  const onOff = (value) => (value ? 'on' : 'off');
  const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
  // A value from a file as a note quotes it: as text, cut short.
  function quote(value) {
    let text;
    try {
      text = typeof value === 'string' ? value : String(JSON.stringify(value));
    } catch {
      text = String(value);
    }
    return `“${text.length > 60 ? `${text.slice(0, 59)}…` : text}”`;
  }

  // The preferences a person sets in the full page's Settings (and the popup's switches),
  // the value each may take, and how a preview names it. Only these are read from a file; every other preference keeps its default.
  const isBoolean = (value) => typeof value === 'boolean';
  const PREFERENCES = [
    { group: null, key: 'mode', label: 'Mode', valid: (v) => v === 'simple' || v === 'advanced', show: (v) => (v === 'advanced' ? 'Advanced' : 'Simple') },
    { group: null, key: 'autoApply', label: 'Auto-apply preferences', valid: isBoolean, show: onOff },
    { group: null, key: 'runOnLocalSites', label: 'Run on local development sites', valid: isBoolean, show: onOff },
    { group: 'autoConsent', key: 'enabled', label: 'Automatically reject cookie consent banners', valid: isBoolean, show: onOff },
    { group: 'simple', key: 'optional', label: 'Optional cookies (Simple)', valid: isBoolean, show: onOff },
    { group: 'simple', key: 'functional', label: 'Site preferences (Simple)', valid: isBoolean, show: onOff },
    { group: 'categories', key: 'functional', label: 'Functional (Advanced)', valid: isBoolean, show: onOff },
    { group: 'categories', key: 'analytics', label: 'Analytics (Advanced)', valid: isBoolean, show: onOff },
    { group: 'categories', key: 'tracking', label: 'Tracking (Advanced)', valid: isBoolean, show: onOff },
    { group: 'categories', key: 'advertising', label: 'Advertising (Advanced)', valid: isBoolean, show: onOff },
  ];
  const valueOf = (prefs, { group, key }) => (group ? own(own(prefs, group), key) : own(prefs, key));

  // The defaults, with each preference the file sets as Settings would store it.
  function readPreferences(raw) {
    const prefs = CookiePrefs.mergePrefs(null);
    for (const field of PREFERENCES) {
      const value = valueOf(raw, field);
      if (field.valid(value)) (field.group ? prefs[field.group] : prefs)[field.key] = value;
    }
    return prefs;
  }

  // Per-site rules as the full page keeps them: keyed by site (G8), with only the chips it
  // offers (CookieJarRules.migrateCustomRules); an age rule only as a whole number of days
  // from 1 (the days field's minimum); and the patterns a person could type. The exact names
  // the file would take off the floor are apart (floorNames): each only with its exact
  // pattern (CookieJarRules.floorOverridesOf), and none in the rules. An import takes one off
  // the floor only once the person confirms that name (toImport; task-23-round-1-findings F1).
  function readRules(raw, notes) {
    const entries = own(raw, 'domains');
    for (const entry of entries) {
      if (!CookieJarSite.normaliseSiteInput(own(entry, 'domain'))) {
        notes.push(`Not imported: the rule for ${quote(own(entry, 'domain') ?? entry)}, which names no site.`);
      }
    }
    const domains = CookieJarRules.migrateCustomRules({ domains: entries }).rules.domains;

    const age = own(raw, 'maxAgeDays');
    const maxAgeDays = Number.isInteger(age) && age >= 1 ? age : null;
    if (!absent(age) && maxAgeDays === null) notes.push(`Not imported: the age rule ${quote(age)}, which is not a whole number of days from 1.`);

    const blockedPatterns = [];
    for (const value of own(raw, 'blockedPatterns')) {
      const pattern = typeof value === 'string' ? value.trim() : value;
      if (!CookieJarRules.isAcceptablePattern(pattern)) {
        notes.push(`Not imported: the pattern ${quote(value)}. Use a full cookie name, or a pattern with at least 3 letters or digits.`);
      } else if (!blockedPatterns.includes(pattern)) {
        blockedPatterns.push(pattern);
      }
    }

    const listed = (own(raw, 'floorOverrides') ?? []).map((value) => (typeof value === 'string' ? value.trim() : value));
    const floorOverrides = CookieJarRules.floorOverridesOf({ floorOverrides: listed.filter((name) => blockedPatterns.includes(name)) });
    for (const [i, value] of own(raw, 'floorOverrides')?.entries() ?? []) {
      if (!floorOverrides.includes(listed[i])) {
        notes.push(`Not imported: deleting ${quote(value)} even though Cookie Jar keeps it. That takes an exact cookie name the file also blocks, 50 at most.`);
      }
    }
    return { rules: { domains, maxAgeDays, blockedPatterns }, floorNames: floorOverrides };
  }

  // The paused sites of either format, as sites: 1.1.2's hostnames (H9) and typed text are
  // normalised as a typed site is; each site once, sorted.
  function readSites(list, notes) {
    const sites = [];
    for (const value of list) {
      const site = CookieJarSite.normaliseSiteInput(value);
      if (!site) notes.push(`Not imported: the paused site ${quote(value)}, which is not a site.`);
      else if (!sites.includes(site)) sites.push(site);
    }
    return sites.sort();
  }

  // At most 20 notes, then how many more.
  const capped = (notes) => (notes.length > 20 ? [...notes.slice(0, 20), `And ${notes.length - 20} more not imported.`] : notes);
  const refused = (why) => ({ ok: false, settings: null, errors: [why] });

  // A settings file's text, read: {ok, settings: {preferences, customRules, sites,
  // floorNames}, errors}. A part the file does not hold is null (sites too: its pauses are
  // left as they are); floorNames, the exact names its rules would take off the floor, is a
  // list, empty when there are none. Each value goes through the normaliser typed input goes
  // through, and each one left out is named in errors. A file that is not JSON, holds no
  // settings, or has a part that is not the shape Cookie Jar writes is refused whole: ok
  // false, settings null, errors saying why.
  function read(text) {
    let file;
    try {
      file = JSON.parse(text);
    } catch {
      return refused('This is not a Cookie Jar settings file: it is not JSON.');
    }
    if (!isObject(file)) return refused('This is not a Cookie Jar settings file.');
    const preferences = own(file, 'preferences');
    const customRules = own(file, 'customRules');
    const pausedSites = own(file, 'pausedSites');
    const pausedDomains = own(file, 'pausedDomains');
    if ([preferences, customRules, pausedSites, pausedDomains].every(absent)) return refused('The file holds no Cookie Jar settings.');
    if (!absent(preferences) && !(isObject(preferences) &&
        ['categories', 'simple', 'autoConsent'].every((key) => absent(own(preferences, key)) || isObject(own(preferences, key))))) {
      return refused('The file\'s preferences are not in Cookie Jar\'s format.');
    }
    if (!absent(customRules) && !(isObject(customRules) && Array.isArray(own(customRules, 'domains')) &&
        Array.isArray(own(customRules, 'blockedPatterns')) &&
        (absent(own(customRules, 'floorOverrides')) || Array.isArray(own(customRules, 'floorOverrides'))))) {
      return refused('The file\'s per-site rules are not in Cookie Jar\'s format.');
    }
    if (![pausedSites, pausedDomains].every((list) => absent(list) || Array.isArray(list))) {
      return refused('The file\'s paused sites are not in Cookie Jar\'s format.');
    }
    const notes = [];
    const rules = absent(customRules) ? null : readRules(customRules, notes);
    const settings = {
      preferences: absent(preferences) ? null : readPreferences(preferences),
      customRules: rules && rules.rules,
      sites: absent(pausedSites) && absent(pausedDomains) ? null : readSites([...(pausedSites ?? []), ...(pausedDomains ?? [])], notes),
      floorNames: rules ? rules.floorNames : [],
    };
    return { ok: true, settings, errors: capped(notes) };
  }

  // The file's text: version 1, as 1.1.2 wrote it and reads it, with the sites the person
  // paused (pausedSites) and 1.1.2's paused hostnames (pausedDomains, for 1.1.2 to read).
  function build({ preferences, customRules, sites, pausedDomains = [] }, now = Date.now()) {
    return JSON.stringify({
      version: 1,
      exportedAt: new Date(now).toISOString(),
      preferences: preferences ?? null,
      customRules: customRules ?? null,
      pausedSites: sites ?? [],
      pausedDomains,
    }, null, 2);
  }

  // Stored rules, or none, as lists a preview can compare.
  function rulesOf(rules) {
    const list = (key) => (rules && Array.isArray(rules[key]) ? rules[key] : []);
    return {
      domains: list('domains').filter((rule) => rule && typeof rule.domain === 'string'),
      maxAgeDays: rules && Number.isInteger(rules.maxAgeDays) && rules.maxAgeDays >= 1 ? rules.maxAgeDays : null,
      blockedPatterns: list('blockedPatterns'),
      floorOverrides: CookieJarRules.floorOverridesOf(rules),
    };
  }

  // The names rules take off the floor now: each confirmed (floorOverrides) with its exact
  // pattern (CookieJarRules.floorOverridden).
  const inForce = (rules) => CookieJarRules.floorOverridesOf(rules).filter((name) => CookieJarRules.floorOverridden(rules, name));

  // What an import stores (CookieJarSettings.importFile): the file's settings (read()'s), its
  // rules with only these names off the floor: of the names the file would take off it
  // (floorNames), those the person confirmed, each by its own Delete {name} (confirmed), and
  // those already off it now (current: CookieJarSettings.forFile), which need no question
  // again. Every other name's pattern is stored, and the floor keeps its cookies (story B11;
  // task-23-round-1-findings F1). A name confirmed that the file does not list counts for
  // nothing.
  function toImport(settings, current, confirmed = []) {
    const { preferences = null, customRules = null, sites = null, floorNames = [] } = settings;
    if (!customRules) return { preferences, customRules: null, sites };
    const already = inForce(current && current.customRules);
    const yes = Array.isArray(confirmed) ? confirmed : [];
    const names = floorNames.filter((name) => already.includes(name) || yes.includes(name));
    const { domains, maxAgeDays, blockedPatterns } = customRules;
    const rules = names.length ? { domains, maxAgeDays, blockedPatterns, floorOverrides: names } : { domains, maxAgeDays, blockedPatterns };
    return { preferences, customRules: rules, sites };
  }

  // A rule's chips, as words: "Tracking blocked, Functional allowed".
  const CHIP_LABELS = { tracking: 'Tracking', advertising: 'Advertising', analytics: 'Analytics', functional: 'Functional' };
  function chipsOf(overrides) {
    const set = CookieJarRules.CHIP_CATEGORIES.filter((cat) => typeof own(overrides, cat) === 'boolean');
    return set.length ? set.map((cat) => `${CHIP_LABELS[cat]} ${overrides[cat] ? 'allowed' : 'blocked'}`).join(', ') : 'follows your preferences';
  }

  // What an import would change, as [{area, change, text}] (an added or removed pattern also
  // carries its pattern), by area in AREAS' order: in each, what comes in or changes, in the
  // file's order, then what goes. current: what is in force ({preferences, customRules,
  // sites}: CookieJarSettings.forFile). incoming: read()'s settings, which replace the
  // preferences and the per-site rules (patterns and age rule included) that the file holds.
  // Its pauses are added to the person's (mode 'merge'), or become them ('replace'), so the
  // two modes differ only in pauses. A part the file does not hold changes nothing. Each name
  // the file would take off the floor that is not off it now asks its own question, in typed
  // input's words, and carries name, question and confirmed (whether it is among confirmed,
  // the names the person said Delete to): unconfirmed, its line says the name stays kept
  // (toImport; task-23-round-1-findings F1). Given the stored cookies (values dropped), each
  // pattern the file adds also carries matches: those it would delete once imported
  // (patternMatches, with the preferences and rules the import leaves in force, confirmed
  // names included).
  function preview(current, incoming, mode, cookies, confirmed = []) {
    const entries = { floor: [], preferences: [], rules: [], patterns: [], pauses: [] };
    const note = (area, change, text, extra = {}) => entries[area].push({ area, change, text, ...extra });
    const comesIn = (before, after) => after.filter((item) => !before.includes(item));
    const stored = toImport(incoming, current, confirmed).customRules;

    if (incoming.customRules) {
      const already = inForce(current.customRules);
      const yes = Array.isArray(confirmed) ? confirmed : [];
      for (const name of comesIn(already, incoming.floorNames || [])) {
        const question = `Delete ${name} even though Cookie Jar keeps it to protect sign-ins and settings?`;
        const sure = yes.includes(name);
        note('floor', 'add', sure ? question.slice(0, -1) : `${name} stays kept to protect sign-ins and settings`, { name, confirmed: sure, question });
      }
      for (const name of comesIn(inForce(stored), already)) note('floor', 'remove', `Keep ${name} again to protect sign-ins and settings`);
    }

    if (incoming.preferences) {
      const before = CookiePrefs.mergePrefs(current.preferences);
      const after = CookiePrefs.mergePrefs(incoming.preferences);
      for (const field of PREFERENCES) {
        const [was, now] = [field.show(valueOf(before, field)), field.show(valueOf(after, field))];
        if (was !== now) note('preferences', 'change', `${field.label}: ${was} → ${now}`);
      }
    }

    if (incoming.customRules) {
      const before = rulesOf(current.customRules);
      const after = rulesOf(stored);
      const ruleFor = (rules, domain) => rules.domains.find((rule) => rule.domain === domain);
      for (const rule of after.domains) {
        const was = ruleFor(before, rule.domain);
        if (!was) note('rules', 'add', `Add a rule for ${rule.domain}: ${chipsOf(rule.overrides)}`);
        else if (chipsOf(was.overrides) !== chipsOf(rule.overrides)) {
          note('rules', 'change', `Change the rule for ${rule.domain}: ${chipsOf(was.overrides)} → ${chipsOf(rule.overrides)}`);
        }
      }
      for (const rule of before.domains) if (!ruleFor(after, rule.domain)) note('rules', 'remove', `Remove the rule for ${rule.domain}`);
      if (before.maxAgeDays === null && after.maxAgeDays !== null) {
        note('rules', 'add', `Delete cookies that last longer than ${plural(after.maxAgeDays, 'day')}`);
      } else if (before.maxAgeDays !== null && after.maxAgeDays === null) {
        note('rules', 'remove', `Stop deleting cookies that last longer than ${plural(before.maxAgeDays, 'day')}`);
      } else if (before.maxAgeDays !== after.maxAgeDays) {
        note('rules', 'change', `Delete cookies that last longer than ${plural(after.maxAgeDays, 'day')}, not ${before.maxAgeDays}`);
      }
      const prefs = incoming.preferences ?? current.preferences;
      for (const pattern of comesIn(before.blockedPatterns, after.blockedPatterns)) {
        const matches = Array.isArray(cookies) ? { matches: patternMatches(pattern, cookies, prefs, stored) } : {};
        note('patterns', 'add', `Add the pattern ${pattern}`, { pattern, ...matches });
      }
      for (const pattern of comesIn(after.blockedPatterns, before.blockedPatterns)) note('patterns', 'remove', `Remove the pattern ${pattern}`, { pattern });
    }

    if (Array.isArray(incoming.sites)) {
      const before = Array.isArray(current.sites) ? current.sites : [];
      for (const site of comesIn(before, incoming.sites)) note('pauses', 'add', `Pause ${site}`);
      // Replace ends only the person's own pause: an automatic one may still hold the site.
      if (mode === 'replace') for (const site of comesIn(incoming.sites, before)) note('pauses', 'remove', `End your pause on ${site}`);
    }
    return Object.keys(AREAS).flatMap((area) => entries[area]);
  }

  const hostOfCookie = (cookie) => String(cookie.domain || '').replace(/^\./, '');
  // A stored cookie's classification as the worker makes it: by the cookie's own host.
  const classify = (cookie) => CookieClassifier.classifyCookie({ name: cookie.name, domain: cookie.domain }, hostOfCookie(cookie));

  // The stored cookies pattern would delete, as [{name, domain}] (domain: the cookie's host),
  // each once, by domain then name: those the rule (CookieJarRules.deleteReason) deletes by
  // this pattern once rules hold it, each classified as the worker classifies it. The floor
  // keeps its cookies, unless rules confirm the cookie's exact name (floorOverrides); a
  // site's chip decides before any pattern; and with "Apply automatically" off nothing is
  // deleted. Only each cookie's name and domain are read: a value never comes back.
  function patternMatches(pattern, cookies, prefs, rules) {
    if (typeof pattern !== 'string') return [];
    const stored = rulesOf(rules);
    const withPattern = { ...stored, blockedPatterns: [...stored.blockedPatterns, pattern] };
    const compiledPatterns = [CookieJarRules.patternToRegex(pattern)];
    const found = new Map();
    for (const cookie of Array.isArray(cookies) ? cookies : []) {
      const host = hostOfCookie(cookie);
      const reason = CookieJarRules.deleteReason(classify(cookie), prefs, withPattern, {
        name: cookie.name, domain: cookie.domain, site: CookieJarSite.siteOf(host), compiledPatterns,
      });
      if (reason === 'pattern') found.set(`${host}\n${cookie.name}`, { name: String(cookie.name), domain: host });
    }
    return [...found.values()].sort((a, b) => (a.domain === b.domain ? (a.name < b.name ? -1 : 1) : (a.domain < b.domain ? -1 : 1)));
  }

  // Whether Cookie Jar keeps cookies of this exact name to protect sign-ins and settings, so
  // the person must confirm the name first (B11): a site's own cookie of that name is on
  // the floor (sign-in and unrecognised names), or one of the stored cookies of that name is
  // on the keep list. A pattern with a wildcard never is: only an exact name can be confirmed.
  function floorKeeps(name, cookies) {
    if (typeof name !== 'string' || name === '' || /[*?]/.test(name)) return false;
    const named = (Array.isArray(cookies) ? cookies : []).filter((cookie) => cookie.name === name);
    return [{ name, domain: '' }, ...named].some((cookie) => CookieJarRules.onFloor(classify(cookie).category, name, cookie.domain));
  }

  return { AREAS, read, build, toImport, preview, patternMatches, floorKeeps };
})();
