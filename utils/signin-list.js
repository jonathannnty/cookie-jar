'use strict';

// Sign-in providers: where Cookie Jar must never touch cookies or pages. The list is
// CookieJarAuthHosts (utils/auth-hosts.generated.js, loaded just before this file); the
// matching is here, in the three tiers of spec 5.6:
//   1. carried entries (1.1.2's 18 hosts and 9 suffixes) keep 1.1.2's semantics exactly;
//   2. a generated host covers its pages and its own cookies; a generated suffix covers the
//      pages at or under it, and the cookies of the tenants strictly under it;
//   3. a path rule (a host or suffix, and a path) covers pages only, never cookies.
const CookieJarSigninList = (() => {
  const list = CookieJarAuthHosts;
  const CARRIED_HOSTS = new Set(list.carried.hosts);
  const CARRIED_SUFFIXES = list.carried.suffixes; // without the leading dot
  const GENERATED_HOSTS = new Set(list.hosts);
  const GENERATED_SUFFIXES = list.suffixes;

  // The list is checked in Node, whose V8 accepts regex syntax an older Chrome may not. A
  // regex that does not compile here is dropped, and its rule keeps its prefixes: a throw
  // would stop the service worker at importScripts.
  const unusable = [];
  const PATH_RULES = list.pathRules.map((rule) => {
    let regex = null;
    if (typeof rule.regex === 'string') {
      try { regex = new RegExp(rule.regex); } catch { unusable.push(rule.regex); }
    }
    return { host: rule.host, suffix: rule.suffix, prefixes: rule.prefixes, regex };
  });
  if (unusable.length > 0) {
    console.warn(`Cookie Jar: these sign-in path rules match by prefix only; their regex does not compile here: ${unusable.join(', ')}`);
  }

  const atOrUnder = (host, suffix) => host === suffix || host.endsWith(`.${suffix}`);
  const isCarried = (host) => CARRIED_HOSTS.has(host) || CARRIED_SUFFIXES.some((suffix) => atOrUnder(host, suffix));
  const isGenerated = (host) => GENERATED_HOSTS.has(host) || GENERATED_SUFFIXES.some((suffix) => atOrUnder(host, suffix));

  // A prefix names a page and what follows it after a boundary: '/login' is /login, /login/...
  // and /login.php, never /loginxyz or /login-help. A prefix ending in '/' is itself a boundary.
  const onPrefix = (path, prefix) => (prefix.endsWith('/') && path.startsWith(prefix))
    || path === prefix
    || (path.startsWith(prefix) && (path[prefix.length] === '/' || path[prefix.length] === '.'));

  // A carried or generated host, or a host at or under a carried or generated suffix: exactly
  // the hosts whose pages the manifest's exclude_matches keep Cookie Jar's scripts out of.
  function isProviderHost(hostname) {
    if (!hostname) return false;
    const h = hostname.toLowerCase();
    return isCarried(h) || isGenerated(h);
  }

  // Which tier of the list names a page: {tier: 'carried' | 'generated' | 'path'}, or null.
  // A path rule needs its host, or a host strictly under its suffix, and a path on one of its
  // prefixes (onPrefix) or that matches its regex. The query and fragment are never matched.
  function matchPage(url) {
    let parsed;
    try { parsed = new URL(url); } catch { return null; }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.replace(/\.+$/, ''); // as Chrome matches it: no trailing dot
    if (isCarried(host)) return { tier: 'carried' };
    if (isGenerated(host)) return { tier: 'generated' };
    const path = parsed.pathname;
    const onPage = PATH_RULES.some((rule) => (
      (rule.host !== undefined ? host === rule.host : host.endsWith(`.${rule.suffix}`))
      && (rule.prefixes.some((prefix) => onPrefix(path, prefix)) || (rule.regex !== null && rule.regex.test(path)))
    ));
    return onPage ? { tier: 'path' } : null;
  }

  // Whether a cookie on `domain` belongs to a sign-in provider. `domain` is a cookie's
  // domain WITHOUT its leading dot: '.google.com' gives false, so a raw cookie.domain
  // would silently drop the parent-domain cookies below. Cookie code asks through
  // CookieJarPolicy.cookieHeld, which strips the dot.
  function protectsCookieDomain(domain) {
    if (!domain) return false;
    const h = domain.toLowerCase();
    // 1. Carried entries, as in 1.1.2: a carried host, a host at or under a carried suffix,
    //    or any parent of a carried name. Providers set their cookies on a parent domain
    //    (.google.com, .live.com), not on the sign-in host (accounts.google.com).
    if (isCarried(h)) return true;
    for (const name of [...CARRIED_HOSTS, ...CARRIED_SUFFIXES]) {
      if (name.endsWith(`.${h}`)) return true;
    }
    // 2. A generated host protects only itself; a generated suffix, the tenants strictly under it.
    if (GENERATED_HOSTS.has(h)) return true;
    if (GENERATED_SUFFIXES.some((suffix) => h.endsWith(`.${suffix}`))) return true;
    // 3. Path rules protect nothing.
    return false;
  }

  return { isProviderHost, matchPage, protectsCookieDomain };
})();
