'use strict';

// Sign-in, recognised by the shape of a URL (spec 5.6). A list of sign-in providers can never
// be complete, so this reads what every provider's URLs have in common: the parameters of
// OAuth, OpenID, SAML, WS-Federation and CAS, the well-known authorize paths, and the same
// again inside a return URL that a login page carries (GitHub's return_to, Spotify's continue).
// The host is never read: that is CookieJarSigninList's job.
//
// Pure, and safe on any input. A page chooses its own URLs, so every read is bounded: only
// http(s), at most MAX_PARAMS parameters per level, MAX_VALUE characters of each name, value
// and path, and return URLs MAX_DEPTH deep. Nothing here throws.
const CookieJarAuth = (() => {
  const MAX_VALUE = 8 * 1024;
  const MAX_PARAMS = 50;
  const MAX_DEPTH = 3;
  const MAX_RELATED = 4;

  // auth-discovery signal 10. {name} stands for exactly one path segment. Bare /login, /signin
  // and /auth are not here and never count.
  const PATH_SHAPES = [
    '/o/oauth2/v2/auth', '/oauth2/v2/auth', '/oauth2/auth',
    '/{tenant}/oauth2/v2.0/authorize', '/oauth20_authorize.srf', '/oauth2/v2.1/authorize',
    '/oauth2/v1/authorize', '/oauth2/{as}/v1/authorize', '/oauth2/authorize', '/oauth/authorize', '/authorize',
    '/auth/authorize', '/services/oauth2/authorize', '/login/oauth/authorize', '/signin/authorize', '/id/authorize',
    '/api/oauth2/authorize',
    '/u/login', '/dialog/oauth', '/oauth/v2/authorization', '/oauth2/request_auth',
    '/openid/connect/authorize', '/openid_connect/authorize',
    '/auth/realms/{r}/protocol/openid-connect/auth', '/realms/{r}/protocol/openid-connect/auth', '/ims/authorize/v2',
    '/as/authorization.oauth2', '/adfs/ls', '/idp/profile/SAML2/', '/cas/login',
    '/__/auth/handler', '/.auth/login/{p}', '/signin-oidc', '/api/auth/callback/{p}',
    '/auth/v1/authorize', '/auth/v1/callback', '/oauth2/idpresponse', '/login/oauth2/code/{id}',
  ];

  // Where a login page keeps the URL to go back to.
  const RETURN_PARAMS = ['continue', 'return_to', 'returnTo', 'redirect_uri', 'redirect', 'dest', 'goto', 'next', 'fromURI',
    'RelayState'];

  // "MD" is a payment signal only beside PaReq or PaRes, and each of those is one already.
  const PAYMENT_PARAMS = ['PaReq', 'PaRes', 'creq', 'cres', 'threeDSSessionData', 'payment_intent'];

  // A shape matches a path on a boundary, as a sign-in list prefix does (onPrefix in
  // utils/signin-list.js): the whole path, or the path up to a '/' or '.'; a shape ending in
  // '/' is itself the boundary. '/authorize' is /authorize, /authorize/x and /authorize.do,
  // never /authorized-apps.
  function shapePattern(shape) {
    const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const body = shape.split(/\{[a-z]+\}/).map(literal).join('[^/]+');
    return new RegExp(`^${body}${shape.endsWith('/') ? '' : '(?:$|[/.])'}`);
  }
  const SHAPES = PATH_SHAPES.map((shape) => ({ shape, pattern: shapePattern(shape) }));
  const CHECKOUT_NOW = shapePattern('/checkoutnow');
  // OAuth 1.0a's authorize step: /oauth/authorize or /oauth/authenticate, under any root.
  const OAUTH1_PATH = /\/(?:authorize|authenticate)\/?$/;

  function parseWebUrl(url, base) {
    if (typeof url !== 'string') return null;
    let parsed;
    try { parsed = new URL(url, base); } catch { return null; }
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed : null;
  }

  // The first MAX_VALUE characters of a name or value, decoded. A malformed or cut-off escape
  // stays as it is, and the rest is still decoded.
  function decode(raw) {
    const text = raw.slice(0, MAX_VALUE).replace(/\+/g, ' ');
    try { return decodeURIComponent(text); } catch { /* decode what can be, below */ }
    return text.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
      try { return decodeURIComponent(run); } catch { return run; }
    });
  }

  // The first MAX_PARAMS parameters of a query or fragment (without its '?' or '#'). A name
  // that repeats keeps its first value.
  function readParams(text) {
    const params = new Map();
    for (const pair of text.split('&', MAX_PARAMS)) {
      const eq = pair.indexOf('=');
      const name = decode(eq === -1 ? pair : pair.slice(0, eq));
      if (name !== '' && !params.has(name)) params.set(name, eq === -1 ? '' : decode(pair.slice(eq + 1)));
    }
    return params;
  }

  // The signals of one URL, without its return URLs. A parameter counts when it has a value.
  function signalsOf(parsed, query) {
    const fragment = readParams(parsed.hash.slice(1));
    const path = parsed.pathname.slice(0, MAX_VALUE);
    const has = (name) => Boolean(query.get(name));
    const starts = (name, prefix) => (query.get(name) || '').startsWith(prefix);
    const shapes = SHAPES.filter(({ pattern }) => pattern.test(path)).map(({ shape }) => `path:${shape}`);

    const signals = [];
    if (has('response_type') && has('client_id')) signals.push('response_type+client_id');
    if (starts('request_uri', 'urn:ietf:params:oauth:request_uri:')) signals.push('par');
    if (has('code') && has('state')) signals.push('code+state');
    if ((fragment.get('id_token') || fragment.get('access_token')) && fragment.get('state')) signals.push('fragment-token+state');
    if (has('error') && has('state')) signals.push('error+state');
    if (has('SAMLRequest') || has('SAMLResponse') || has('SAMLart')) signals.push('saml');
    if (query.get('wa') === 'wsignin1.0') signals.push('wsfed');
    if (has('openid.mode')) signals.push('openid2');
    if (starts('ticket', 'ST-')) signals.push('cas-ticket');
    if (has('oauth_token') && (has('oauth_verifier') || shapes.length > 0 || OAUTH1_PATH.test(path))) signals.push('oauth1');
    return [...signals, ...shapes];
  }

  // The URL a return parameter names, or null. A relative value is resolved against the page,
  // so a plain word (next=home, an opaque RelayState) is a page beside it, on the page's own
  // site: it adds no related site, and counts only if its path makes a shape. A wrong guess
  // there holds still, which is the safe side.
  function returnTarget(value, page) {
    return value ? parseWebUrl(value, page) : null;
  }

  // Adds the signals of `parsed` and of its return URLs to `found`, and says whether there
  // were any. The URL itself is depth 0; a return URL is read down to depth MAX_DEPTH.
  function collect(parsed, depth, found) {
    const query = readParams(parsed.search.slice(1));
    const own = signalsOf(parsed, query);
    for (const signal of own) found.signals.add(signal);
    let any = own.length > 0;
    if (depth === MAX_DEPTH) return any;
    for (const param of RETURN_PARAMS) {
      const target = returnTarget(query.get(param), parsed);
      if (!target) continue;
      found.targetHosts.push(target.hostname);
      if (collect(target, depth + 1, found)) {
        found.signals.add(`nested:${param}`);
        any = true;
      }
    }
    return any;
  }

  // {isAuth, signals, relatedSites} for a URL. `signals` names what was found: the brief's
  // names, 'path:<shape>', and 'nested:<param>' for each return parameter a signal was found
  // through. `relatedSites` are the sites the URL returns to (redirect_uri and the other
  // return targets, at any depth read): never the URL's own site, at most MAX_RELATED. They
  // are given whether or not isAuth is true: a sign-in page that only the provider list knows
  // (github.com/login?return_to=...) still names the site to hold, and the caller decides.
  function classifyUrl(url) {
    const parsed = parseWebUrl(url);
    if (!parsed) return { isAuth: false, signals: [], relatedSites: [] };
    const found = { signals: new Set(), targetHosts: [] };
    const isAuth = collect(parsed, 0, found);

    const ownSite = CookieJarSite.siteOf(parsed.hostname);
    const relatedSites = [];
    for (const host of found.targetHosts) {
      if (relatedSites.length === MAX_RELATED) break;
      const site = CookieJarSite.siteOf(host);
      if (site && site !== ownSite && !relatedSites.includes(site)) relatedSites.push(site);
    }
    return { isAuth, signals: [...found.signals], relatedSites };
  }

  // Whether a URL belongs to a payment: a 3-D Secure challenge or its return (PaReq, PaRes,
  // creq, cres, threeDSSessionData), Stripe's payment_intent, or PayPal's token=EC-... and
  // /checkoutnow. A redirect chain through one is a payment, not a tracker's bounce.
  function isPaymentUrl(url) {
    const parsed = parseWebUrl(url);
    if (!parsed) return false;
    const query = readParams(parsed.search.slice(1));
    return PAYMENT_PARAMS.some((name) => Boolean(query.get(name)))
      || (query.get('token') || '').startsWith('EC-')
      || CHECKOUT_NOW.test(parsed.pathname.slice(0, MAX_VALUE));
  }

  return { classifyUrl, isPaymentUrl };
})();
