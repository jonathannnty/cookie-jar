import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/load.js';

const loaded = loadScripts([
  'vendor/tldts/tldts.bundle.js', 'utils/site.js', 'utils/prefs.js',
  'utils/cookie-classifier.js', 'utils/cookie-rules.js',
], {}, ['CookieJarRules', 'CookieClassifier', 'CookiePrefs', 'CookieJarSite']);
const { CookieClassifier, CookiePrefs, CookieJarSite } = loaded;
const R = loaded.CookieJarRules;

// Objects built inside the vm context have another realm's prototypes; compare as plain data.
const plain = (v) => JSON.parse(JSON.stringify(v));

const NOW = Date.UTC(2026, 11, 4);
const FAR = NOW / 1000 + 400 * 86400;
const days = (n) => NOW / 1000 + n * 86400;

// Third-party on purpose: only an explicit floor pattern or isKept keeps the cookie.
const classify = (name, domain) => CookieClassifier.classifyCookie({ name, domain, expirationDate: FAR }, 'unrelated.test');
const ctx = (name, domain, extra) => ({ name, domain, site: CookieJarSite.siteOf(domain), expirationDate: FAR, now: NOW, ...extra });

const simpleStrict = CookiePrefs.mergePrefs({ mode: 'simple', simple: { necessary: true, optional: false, functional: false } });
const advancedAllOff = CookiePrefs.mergePrefs({ mode: 'advanced', categories: { tracking: false, advertising: false, analytics: false, functional: false, 'third-party': false, unknown: false } });
const patternsMatchingEverything = { domains: [], maxAgeDays: 1, blockedPatterns: ['*'] }; // 1 day: the shortest age rule
const noRules = { domains: [], maxAgeDays: null, blockedPatterns: [] };

const del = (name, domain, prefs, rules, extra) => R.shouldDelete(classify(name, domain), prefs, rules, ctx(name, domain, extra));

const MUST_KEEP = [ // C1, C3, B11: bot defence, load balancer, queue, payment, CDN, consent, sign-in
  ['__cf_bm', '.example.com'], ['cf_clearance', '.example.com'], ['_abck', '.shop.com'], ['bm_sz', '.shop.com'],
  ['AWSALB', 'app.com'], ['AWSALBCORS', 'app.com'], ['QueueITAccepted-SDFrts345E-V3_x', '.tickets.com'],
  ['__stripe_mid', '.shop.com'], ['__stripe_sid', '.shop.com'], ['OptanonConsent', '.news.com'],
  ['euconsent-v2', '.news.com'], ['CookieConsent', 'site.com'], ['c_user', '.facebook.com'], ['xs', '.facebook.com'],
  ['datr', '.facebook.com'], ['sb', '.facebook.com'], ['test_cookie', '.example.com'], ['MUID', '.office.com'],
];
for (const [name, domain] of MUST_KEEP) test(`kept in every mode: ${name}`, () => {
  for (const prefs of [simpleStrict, advancedAllOff]) {
    assert.equal(R.shouldDelete(classify(name, domain), prefs, patternsMatchingEverything, ctx(name, domain)), false);
  }
});

test('the rest of the keep list: MUIDB and MC1 on Microsoft sites, MUID elsewhere is not kept', () => {
  for (const [n, d] of [['MUIDB', '.office.com'], ['MC1', '.cloud.microsoft'], ['MUID', 'cloud.microsoft']]) {
    assert.equal(R.isKept(n, d), true, n + d);
    assert.equal(del(n, d, simpleStrict, patternsMatchingEverything), false, n + d);
  }
  assert.equal(R.isKept('MUID', '.bing.com'), false);
  assert.equal(R.isKept('MUID', null), false);
  assert.equal(R.isKept('test_cookie', null), true);
  assert.equal(R.isKept('test_cookie', '.doubleclick.net'), false);
});

test('FLOOR and TRACKERS are exposed', () => {
  assert.deepEqual(plain([...R.FLOOR].sort()), ['authentication', 'necessary', 'session']);
  assert.deepEqual(plain([...R.TRACKERS].sort()), ['advertising', 'analytics', 'tracking']);
});

test('test_cookie on doubleclick.net is deleted as advertising', () => {
  assert.equal(classify('test_cookie', '.doubleclick.net').category, 'advertising');
  assert.equal(del('test_cookie', '.doubleclick.net', simpleStrict, noRules), true);
  assert.equal(del('test_cookie', '.doubleclick.net', CookiePrefs.mergePrefs({ mode: 'simple', simple: { optional: true } }), noRules), false);
});

test('functional kept in Simple by default, deleted when simple.functional is false', () => {
  const keep = CookiePrefs.mergePrefs({ mode: 'simple', simple: { optional: false } });
  assert.equal(classify('lang', '.site.com').category, 'functional');
  assert.equal(del('lang', '.site.com', keep, noRules), false);
  assert.equal(del('lang', '.site.com', simpleStrict, noRules), true);
  const adv = (f) => CookiePrefs.mergePrefs({ mode: 'advanced', categories: { functional: f } });
  assert.equal(del('lang', '.site.com', adv(false), noRules), true);
  assert.equal(del('lang', '.site.com', adv(true), noRules), false);
});

test('age rule deletes a long-lived tracker but never functional or floor cookies', () => {
  const prefs = CookiePrefs.mergePrefs({ mode: 'simple', simple: { optional: true } });
  const rules = { domains: [], maxAgeDays: 30, blockedPatterns: [] };
  assert.equal(del('_ga', '.site.com', prefs, rules, { expirationDate: days(400) }), true);
  assert.equal(del('_ga', '.site.com', prefs, rules, { expirationDate: days(10) }), false);
  assert.equal(del('lang', '.site.com', prefs, rules, { expirationDate: days(400) }), false);
  assert.equal(del('OptanonConsent', '.site.com', prefs, rules, { expirationDate: days(400) }), false);
  assert.equal(del('_ga', '.site.com', prefs, rules, { expirationDate: undefined }), false);
});

test('an age rule under 1 day is no rule: a negative, zero or fractional maxAgeDays deletes nothing', () => {
  const prefs = CookiePrefs.mergePrefs({ mode: 'simple', simple: { optional: true } });
  for (const maxAgeDays of [-5, -1, 0, 0.5]) {
    const rules = { domains: [], maxAgeDays, blockedPatterns: [] };
    assert.equal(del('_ga', '.site.com', prefs, rules, { expirationDate: days(400) }), false, `maxAgeDays ${maxAgeDays}`);
    assert.equal(del('_fbp', '.site.com', prefs, rules, { expirationDate: days(2) }), false, `maxAgeDays ${maxAgeDays}`);
  }
  // A day is the shortest rule.
  assert.equal(del('_ga', '.site.com', prefs, { domains: [], maxAgeDays: 1, blockedPatterns: [] }, { expirationDate: days(2) }), true);
});

test('blocked pattern uses glob semantics and deletes non-floor cookies', () => {
  const prefs = CookiePrefs.mergePrefs({ mode: 'simple', simple: { optional: true } });
  const rules = { domains: [], maxAgeDays: null, blockedPatterns: ['_ga*'] };
  assert.equal(del('_ga_ABC', '.site.com', prefs, rules), true);
  assert.equal(del('lang', '.site.com', prefs, rules), false);
  assert.equal(R.patternToRegex('a.b*?').test('A.bxyz'), true);
  assert.equal(R.patternToRegex('a.b').test('axb'), false);
  assert.equal(R.patternToRegex('a(b)').test('a(b)'), true);
});

test('isAcceptablePattern: an exact name of any length, or a wildcard pattern with 3 literal characters', () => {
  for (const pattern of ['fr', '_ga', '__utm*']) assert.equal(R.isAcceptablePattern(pattern), true, pattern);
  for (const pattern of ['*', '.*', 'ab*', '*a*']) assert.equal(R.isAcceptablePattern(pattern), false, pattern);
  // `?` is a wildcard too; an empty name, and anything that is not a string, is no pattern.
  for (const pattern of ['a?b*', '???', '', 42, null, undefined, ['_ga']]) assert.equal(R.isAcceptablePattern(pattern), false, String(pattern));
});

test('per-site chip decides before patterns and mode', () => {
  const rules = { domains: [{ domain: 'shop.com', overrides: { tracking: true } }], blockedPatterns: ['*'], maxAgeDays: 0 };
  assert.equal(del('_fbp', '.shop.com', simpleStrict, rules), false);
  assert.equal(del('_fbp', '.other.com', simpleStrict, rules), true);
  const optional = CookiePrefs.mergePrefs({ mode: 'simple', simple: { optional: true } });
  const off = { domains: [{ domain: 'shop.com', overrides: { analytics: false } }], blockedPatterns: [], maxAgeDays: null };
  assert.equal(del('_ga', '.shop.com', optional, off), true);
});

test('per-site overrides ignore non-boolean values and floor categories', () => {
  const rules = { domains: [{ domain: 'shop.com', overrides: { tracking: 'yes', session: false, necessary: false } }] };
  assert.equal(del('_fbp', '.shop.com', simpleStrict, rules), true);
  assert.equal(del('__cf_bm', '.shop.com', simpleStrict, rules), false);
});

test('missing or partial customRules count as empty', () => {
  assert.equal(del('_ga', '.site.com', simpleStrict, undefined), true);
  assert.equal(del('_ga', '.site.com', simpleStrict, {}), true);
  assert.equal(del('_ga', '.site.com', simpleStrict, null), true);
});

test('autoApply off deletes nothing', () => {
  const prefs = CookiePrefs.mergePrefs({ ...simpleStrict, autoApply: false });
  assert.equal(del('_ga', '.site.com', prefs, patternsMatchingEverything), false);
});

test('migrateCustomRules normalises, merges, drops suffixes, wildcards and floor overrides', () => {
  const { rules, changed } = R.migrateCustomRules({ domains: [
    { domain: 'https://www.shop.com/x', overrides: { tracking: true, session: false } },
    { domain: 'shop.com', overrides: { analytics: false } }, { domain: 'co.uk', overrides: {} }, { domain: '*.ads.com', overrides: {} },
  ], maxAgeDays: null, blockedPatterns: [] });
  assert.equal(changed, true);
  assert.deepEqual(plain(rules.domains), [{ domain: 'shop.com', overrides: { tracking: true, analytics: false } }]);
});

test('migrateCustomRules: later wins, clean input unchanged, bad input passed through', () => {
  const merged = R.migrateCustomRules({ domains: [
    { domain: 'a.com', overrides: { tracking: true, functional: 'x' } },
    { domain: 'b.com', overrides: {} },
    { domain: '.a.com', overrides: { tracking: false } },
  ], maxAgeDays: 5, blockedPatterns: ['x'] });
  assert.deepEqual(plain(merged.rules.domains), [
    { domain: 'a.com', overrides: { tracking: false } }, { domain: 'b.com', overrides: {} },
  ]);
  assert.equal(merged.rules.maxAgeDays, 5);
  assert.deepEqual(plain(merged.rules.blockedPatterns), ['x']);
  const clean = { domains: [{ domain: 'a.com', overrides: { tracking: true } }], maxAgeDays: null, blockedPatterns: [] };
  assert.equal(R.migrateCustomRules(clean).changed, false);
  assert.deepEqual(plain(R.migrateCustomRules(null)), { rules: null, changed: false });
  const nodomains = { maxAgeDays: 1 };
  assert.deepEqual(plain(R.migrateCustomRules(nodomains)), { rules: nodomains, changed: false });
});

// Fix round 1
test('migrateCustomRules keeps override insertion order, so clean input is unchanged', () => {
  const clean = { domains: [{ domain: 'a.com', overrides: { analytics: false, tracking: true } }], maxAgeDays: null, blockedPatterns: [] };
  const out = R.migrateCustomRules(clean);
  assert.equal(out.changed, false);
  assert.deepEqual(plain(Object.keys(out.rules.domains[0].overrides)), ['analytics', 'tracking']);
  const merged = R.migrateCustomRules({ domains: [
    { domain: 'a.com', overrides: { functional: true, tracking: true } },
    { domain: 'a.com', overrides: { analytics: false, tracking: false } },
  ] });
  assert.deepEqual(plain(Object.keys(merged.rules.domains[0].overrides)), ['functional', 'tracking', 'analytics']);
  assert.equal(merged.rules.domains[0].overrides.tracking, false);
});

test('a rules entry with no domain never applies to a cookie with no site', () => {
  const rules = { domains: [{ overrides: { tracking: true } }, { domain: null, overrides: { tracking: true } }] };
  for (const site of [null, undefined]) {
    assert.equal(R.shouldDelete({ category: 'tracking' }, simpleStrict, rules, { name: '_fbp', domain: '', site, now: NOW }), true);
  }
});

test('shouldDelete tolerates missing prefs, missing ctx and non-string patterns', () => {
  assert.equal(R.shouldDelete({ category: 'tracking' }, null, noRules, ctx('_fbp', '.x.com')), true); // defaults: Simple, optional off
  assert.equal(R.shouldDelete({ category: 'functional' }, undefined, noRules, ctx('lang', '.x.com')), false);
  assert.equal(R.shouldDelete({ category: 'tracking' }, simpleStrict, noRules, undefined), false);
  assert.equal(R.shouldDelete({ category: 'tracking' }, simpleStrict, noRules, null), false);
  const odd = { domains: [], maxAgeDays: null, blockedPatterns: [null, undefined, 5, {}] };
  const optional = CookiePrefs.mergePrefs({ mode: 'simple', simple: { optional: true } });
  assert.equal(del('null', '.x.com', optional, odd), false);
  assert.equal(del('undefined', '.x.com', optional, odd), false);
  assert.equal(del('5', '.x.com', optional, odd), false);
});

test('advanced mode deletes a tracker when its category is off, keeps it when on', () => {
  const adv = (v) => CookiePrefs.mergePrefs({ mode: 'advanced', categories: { tracking: v } });
  assert.equal(del('_fbp', '.x.com', adv(false), noRules), true);
  assert.equal(del('_fbp', '.x.com', adv(true), noRules), false);
});

test('every other category is kept: third-party and unknown, even with everything off', () => {
  for (const category of ['third-party', 'unknown']) {
    for (const prefs of [simpleStrict, advancedAllOff]) {
      assert.equal(R.shouldDelete({ category }, prefs, noRules, ctx('whatever', '.x.com')), false, category);
    }
  }
});

// Task 13, ruling 12: a batch compiles the patterns once and passes them in.
test('shouldDelete answers the same with the patterns compiled once (ctx.compiledPatterns)', () => {
  const optional = CookiePrefs.mergePrefs({ mode: 'simple', simple: { optional: true } });
  const rulesList = [
    noRules,
    { domains: [], maxAgeDays: null, blockedPatterns: ['_ga*', 'sess?on', 'a.b(c)', null, 5, {}] },
    { domains: [{ domain: 'shop.com', overrides: { tracking: true } }], maxAgeDays: 30, blockedPatterns: ['*'] },
    { blockedPatterns: 'not a list' },
    undefined,
  ];
  const cookies = [
    ['_ga_X', '.site.com'], ['session', '.site.com'], ['a.b(c)', '.x.com'], ['axb(c)', '.x.com'], ['_fbp', '.shop.com'],
    ['lang', '.site.com'], ['__cf_bm', '.x.com'], ['5', '.x.com'], ['null', '.x.com'],
  ];
  for (const rules of rulesList) {
    const compiledPatterns = R.compilePatterns(rules);
    for (const prefs of [optional, simpleStrict]) {
      for (const [name, domain] of cookies) {
        const label = `${name} on ${domain}, rules ${JSON.stringify(rules)}`;
        assert.equal(del(name, domain, prefs, rules, { compiledPatterns }), del(name, domain, prefs, rules), label);
      }
    }
  }
  assert.equal(R.compilePatterns({ blockedPatterns: ['_ga*', 7] }).length, 1, 'only the string patterns');
});

test('a compiled list, when given, is the one shouldDelete uses', () => {
  const optional = CookiePrefs.mergePrefs({ mode: 'simple', simple: { optional: true } });
  const rules = { domains: [], maxAgeDays: null, blockedPatterns: ['nomatch'] };
  assert.equal(del('_ga', '.site.com', optional, rules), false);
  assert.equal(del('_ga', '.site.com', optional, rules, { compiledPatterns: [R.patternToRegex('_ga')] }), true);
  assert.equal(del('_ga', '.site.com', optional, { ...rules, blockedPatterns: ['_ga'] }, { compiledPatterns: [] }), false);
});

test('age rule boundary is in days, with expirationDate in seconds and now in milliseconds', () => {
  const prefs = CookiePrefs.mergePrefs({ mode: 'simple', simple: { optional: true } });
  const rules = { domains: [], maxAgeDays: 30, blockedPatterns: [] };
  assert.equal(del('_ga', '.x.com', prefs, rules, { expirationDate: days(30) - 60 }), false);
  assert.equal(del('_ga', '.x.com', prefs, rules, { expirationDate: days(30) + 60 }), true);
});

// shouldDelete as it was before deleteReason (Task 20), kept as the oracle its results are held to.
function shouldDeleteBefore(classification, prefs, customRules, ctx) {
  if (!ctx) return false;
  prefs = CookiePrefs.mergePrefs(prefs || {});
  if (prefs.autoApply === false) return false;
  const category = classification && classification.category;
  if (R.FLOOR.has(category) || R.isKept(ctx.name, ctx.domain)) return false;
  const rules = customRules || {};
  const domains = Array.isArray(rules.domains) ? rules.domains : [];
  const rule = ctx.site ? domains.find((r) => r && r.domain === ctx.site) : undefined;
  const chip = rule && rule.overrides && ['tracking', 'advertising', 'analytics', 'functional'].includes(category) ? rule.overrides[category] : undefined;
  if (typeof chip === 'boolean') return !chip;
  const patterns = Array.isArray(ctx.compiledPatterns) ? ctx.compiledPatterns : R.compilePatterns(rules);
  if (patterns.some((re) => re.test(ctx.name))) return true;
  if (category !== 'functional' && Number.isFinite(rules.maxAgeDays) && rules.maxAgeDays >= 1 &&
      typeof ctx.expirationDate === 'number' &&
      ctx.expirationDate * 1000 - ctx.now > rules.maxAgeDays * 86400 * 1000) return true;
  if (prefs.mode === 'advanced') {
    return (R.TRACKERS.has(category) || category === 'functional') && prefs.categories[category] === false;
  }
  if (R.TRACKERS.has(category)) return !prefs.simple.optional;
  if (category === 'functional') return prefs.simple.functional === false;
  return false;
}

// Task 20 (PC16): visit scoping defers only what the mode step decided, so the rule names its step.
test('deleteReason names the step that decided; shouldDelete gives the same results as before', () => {
  const optional = CookiePrefs.mergePrefs({ mode: 'simple', simple: { optional: true } });
  const reason = (name, domain, prefs, rules, extra) => R.deleteReason(classify(name, domain), prefs, rules, ctx(name, domain, extra));
  // Each step, in spec 5.5's order.
  const chipOff = { domains: [{ domain: 'shop.com', overrides: { analytics: false } }], maxAgeDays: null, blockedPatterns: [] };
  const chipOn = { domains: [{ domain: 'shop.com', overrides: { analytics: true } }], maxAgeDays: 1, blockedPatterns: ['_ga'] };
  const pattern = { domains: [], maxAgeDays: 1, blockedPatterns: ['_g*'] };
  const age = { domains: [], maxAgeDays: 30, blockedPatterns: [] };
  assert.equal(reason('_ga', '.shop.com', optional, chipOff), 'chip');
  assert.equal(reason('_ga', '.shop.com', simpleStrict, chipOn), null, 'a chip that keeps decides too');
  assert.equal(reason('_ga', '.shop.com', simpleStrict, pattern), 'pattern', 'the pattern before the age rule and the mode');
  assert.equal(reason('_ga', '.shop.com', simpleStrict, age), 'age', 'the age rule before the mode');
  assert.equal(reason('_ga', '.shop.com', optional, age, { expirationDate: days(10) }), null);
  assert.equal(reason('_ga', '.shop.com', simpleStrict, noRules), 'mode');
  assert.equal(reason('_fbp', '.shop.com', advancedAllOff, noRules), 'mode');
  assert.equal(reason('lang', '.shop.com', simpleStrict, noRules), 'mode');
  assert.equal(reason('_ga', '.shop.com', optional, noRules), null);
  // What keeps a cookie whatever the rules say: no reason.
  assert.equal(reason('__cf_bm', '.shop.com', simpleStrict, patternsMatchingEverything), null);
  assert.equal(reason('test_cookie', '.shop.com', simpleStrict, patternsMatchingEverything), null);
  assert.equal(R.deleteReason(classify('_ga', '.shop.com'), CookiePrefs.mergePrefs({ ...simpleStrict, autoApply: false }), pattern, ctx('_ga', '.shop.com')), null);
  assert.equal(R.deleteReason(classify('_ga', '.shop.com'), simpleStrict, pattern, null), null);

  // shouldDelete is deleteReason !== null, and answers as it did, across the rule's inputs.
  const allPrefs = [
    simpleStrict, optional, advancedAllOff, undefined, null,
    CookiePrefs.mergePrefs({ mode: 'advanced', categories: { analytics: true, tracking: false } }),
    CookiePrefs.mergePrefs({ ...simpleStrict, autoApply: false }),
  ];
  const allRules = [
    noRules, chipOff, chipOn, pattern, age, patternsMatchingEverything, undefined, null, {},
    { domains: [{ domain: 'shop.com', overrides: { tracking: 'yes', functional: false } }], maxAgeDays: 0.5, blockedPatterns: [null, '__utm*'] },
  ];
  const cookies = [
    ['_ga', '.shop.com'], ['_ga_X', 'www.shop.com'], ['_fbp', '.shop.com'], ['_gcl_au', '.other.com'], ['lang', 'shop.com'],
    ['sessionid', 'shop.com'], ['__cf_bm', '.shop.com'], ['test_cookie', '.shop.com'], ['test_cookie', '.doubleclick.net'],
    ['__utma', '.shop.com'], ['whatever', '.shop.com'],
  ];
  let checked = 0;
  for (const prefs of allPrefs) {
    for (const rules of allRules) {
      for (const [name, domain] of cookies) {
        for (const extra of [{}, { expirationDate: days(10) }, { expirationDate: undefined }, { site: null }, { compiledPatterns: R.compilePatterns(rules) }]) {
          const c = classify(name, domain);
          const x = ctx(name, domain, extra);
          const label = `${name} on ${domain}, prefs ${JSON.stringify(prefs)}, rules ${JSON.stringify(rules)}, ${JSON.stringify(extra)}`;
          const before = shouldDeleteBefore(c, prefs, rules, x);
          assert.equal(R.shouldDelete(c, prefs, rules, x), before, label);
          assert.equal(R.deleteReason(c, prefs, rules, x) !== null, before, label);
          checked += 1;
        }
      }
    }
  }
  assert.equal(checked, allPrefs.length * allRules.length * cookies.length * 5);
});

// PC20, story B11: one exact cookie name, confirmed by the person, can leave the floor. It is
// stored in customRules.floorOverrides and deleted by an exact-name pattern of the same name.
test('an exact name in floorOverrides is deleted by its exact pattern; every other floor cookie is kept', () => {
  // PHPSESSID and sessionid confirmed with their exact patterns; SID confirmed, but only a
  // wildcard names it; XSRF-TOKEN has an exact pattern, but is not confirmed.
  const rules = {
    domains: [], maxAgeDays: null,
    blockedPatterns: ['PHPSESSID', 'sessionid', 'XSRF-TOKEN', '*SID*'],
    floorOverrides: ['PHPSESSID', 'sessionid', 'SID'],
  };
  const reason = (name, domain, prefs, extra) => R.deleteReason(classify(name, domain), prefs, rules, ctx(name, domain, extra));
  for (const prefs of [simpleStrict, advancedAllOff, CookiePrefs.mergePrefs(null)]) {
    assert.equal(reason('PHPSESSID', 'app.com', prefs), 'pattern');
    assert.equal(reason('sessionid', '.app.com', prefs), 'pattern');
    assert.equal(reason('PHPSESSID', 'app.com', prefs, { compiledPatterns: R.compilePatterns(rules) }), 'pattern', 'with the patterns compiled once');
    // The exact name only: SESSIONID is another cookie, and stays kept.
    for (const [name, domain] of [['SESSIONID', 'app.com'], ['SID', '.google.com'], ['XSRF-TOKEN', 'app.com'], ['JSESSIONID', 'app.com'],
      ['__Secure-3PSID', '.google.com'], ...MUST_KEEP]) {
      assert.equal(reason(name, domain, prefs), null, `${name} on ${domain} is kept`);
    }
  }
  // A keep-list cookie the same way; a site's chip still decides first (G8's order).
  const testCookie = { domains: [], maxAgeDays: null, blockedPatterns: ['test_cookie', 'MUID'], floorOverrides: ['test_cookie'] };
  assert.equal(R.deleteReason(classify('test_cookie', '.example.com'), simpleStrict, testCookie, ctx('test_cookie', '.example.com')), 'pattern');
  assert.equal(R.deleteReason(classify('MUID', '.office.com'), simpleStrict, testCookie, ctx('MUID', '.office.com')), null, 'MUID is not confirmed');
  const allowed = { ...testCookie, domains: [{ domain: 'example.com', overrides: { advertising: true } }] };
  assert.equal(R.deleteReason(classify('test_cookie', '.example.com'), simpleStrict, allowed, ctx('test_cookie', '.example.com')), null);
  // With "Apply automatically" off, nothing.
  assert.equal(reason('PHPSESSID', 'app.com', CookiePrefs.mergePrefs({ autoApply: false })), null);
});

test('floorOverrides keeps at most 50 exact names and refuses wildcards', () => {
  assert.equal(R.MAX_FLOOR_OVERRIDES, 50);
  // A site's own cookies with names the classifier does not know: the floor keeps them (session).
  const own = (name, domain) => CookieClassifier.classifyCookie({ name, domain, expirationDate: FAR }, domain.replace(/^\./, ''));
  const names = Array.from({ length: 60 }, (_, i) => `login_${i}`);
  const rules = {
    domains: [], maxAgeDays: null,
    blockedPatterns: [...names, '*session*', 'PHPSESS?D'],
    floorOverrides: ['*session*', 'PHPSESS?D', '', 42, null, ...names, names[0]],
  };
  assert.deepEqual(plain(R.floorOverridesOf(rules)), names.slice(0, 50), 'the first 50 exact names, each once');
  for (const [i, name] of names.entries()) {
    assert.equal(R.deleteReason(own(name, 'app.com'), simpleStrict, rules, ctx(name, 'app.com')), i < 50 ? 'pattern' : null, name);
  }
  // A wildcard is never confirmed, even with the same pattern stored.
  for (const name of ['my_session', 'PHPSESSID']) {
    assert.equal(R.deleteReason(own(name, 'app.com'), simpleStrict, rules, ctx(name, 'app.com')), null, name);
  }
  // No list: no name.
  for (const floorOverrides of [undefined, null, 'login_0', { 0: 'login_0' }]) {
    assert.deepEqual(plain(R.floorOverridesOf({ ...rules, floorOverrides })), [], JSON.stringify(floorOverrides));
  }
  assert.deepEqual(plain(R.floorOverridesOf(undefined)), []);
});
