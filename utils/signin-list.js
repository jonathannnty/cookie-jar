'use strict';

// Sign-in providers: hosts where Cookie Jar must never touch cookies or pages.
// Data moved unchanged from background.js (Phase 2 replaces it).
const CookieJarSigninList = (() => {
  // ── OAuth / Identity-Provider passlist ───────────────────────────────────────
  // These domains exist solely for authentication. Any interference (cookie
  // deletion or consent CSS) breaks OAuth flows with ERR_TOO_MANY_REDIRECTS.
  const PROVIDER_HOSTS = new Set([
    'accounts.google.com',
    'login.microsoftonline.com',
    'login.live.com',
    'account.live.com',
    'login.windows.net',
    'account.microsoft.com',
    'accounts.microsoft.com',
    'appleid.apple.com',
    'auth.apple.com',
    'idmsa.apple.com',
    'gsa.apple.com',
    'auth.atlassian.com',
    'id.atlassian.com',
    'login.atlassian.net',
    'login.salesforce.com',
    'identity.salesforce.com',
    'auth.services.mozilla.com',
    'accounts.firefox.com',
  ]);

  // Any subdomain of these is also exempt.
  const PROVIDER_SUFFIXES = [
    '.okta.com', '.oktapreview.com',
    '.auth0.com',
    '.onelogin.com',
    '.pingidentity.com',
    '.duosecurity.com', '.duo.com',
    '.forgerock.io', '.forgerock.com',
  ];

  function isProviderHost(hostname) {
    if (!hostname) return false;
    const h = hostname.toLowerCase();
    if (PROVIDER_HOSTS.has(h)) return true;
    return PROVIDER_SUFFIXES.some(s => h === s.slice(1) || h.endsWith(s));
  }

  // Whether a cookie on `domain` belongs to a sign-in provider. `domain` is a cookie's
  // domain WITHOUT its leading dot: '.google.com' gives false, so a raw cookie.domain
  // would silently drop the parent-domain cookies below. Cookie code asks through
  // CookieJarPolicy.cookieHeld, which strips the dot.
  // OAuth providers set cookies on their PARENT domain (e.g. .google.com, .live.com),
  // not the specific auth subdomain (accounts.google.com). isProviderHost() misses these
  // because 'google.com' isn't in the passlist — only 'accounts.google.com' is.
  // This function also protects any parent domain whose subdomain is in the passlist.
  function protectsCookieDomain(domain) {
    if (!domain) return false;
    const h = domain.toLowerCase();
    if (isProviderHost(h)) return true;
    // If any passlist hostname ends with '.h', then h is a parent of an OAuth provider.
    // e.g. 'accounts.google.com'.endsWith('.google.com') → protect 'google.com' cookies.
    for (const host of PROVIDER_HOSTS) {
      if (host.endsWith('.' + h)) return true;
    }
    // Same for suffix-based entries: .okta.com covers okta.com as a parent domain.
    for (const suffix of PROVIDER_SUFFIXES) {
      const bare = suffix.slice(1); // '.okta.com' → 'okta.com'
      if (bare === h || bare.endsWith('.' + h)) return true;
    }
    return false;
  }

  return { isProviderHost, protectsCookieDomain };
})();
