'use strict';

// Sign-in, recognised by the shape of a URL (spec 5.6). A list of sign-in providers can never
// be complete, so this reads what every provider's URLs have in common: the parameters of
// OAuth, OpenID, SAML, WS-Federation and CAS, the well-known authorize paths, and the same
// again inside a return URL that a login page carries (GitHub's return_to, Spotify's continue).
// The host is never read: that is CookieJarSigninList's job.
//
// Pure, and safe on any input. A page chooses its own URLs, so every read is bounded: only
// http(s); at most MAX_URLS URLs for one call, the URL itself and its return URLs to depth
// MAX_DEPTH; of each, MAX_PARAMS parameters, of which only the ones read here are decoded, to
// MAX_VALUE characters of a value; and MAX_PATH of the path. Nothing here throws.
const CookieJarAuth = (() => {
  const MAX_VALUE = 8 * 1024;
  const MAX_PATH = 2 * 1024; // no shape is longer than 60 characters
  const MAX_PARAMS = 50;
  const MAX_NAME = 64; // as written; the longest name read is 54 with every character escaped
  const MAX_DEPTH = 3;
  const MAX_URLS = 16;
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

  // Where a login page keeps the URL to go back to, in the order they are read: redirect_uri
  // first, as the one OAuth names.
  const RETURN_PARAMS = ['redirect_uri', 'continue', 'return_to', 'returnTo', 'redirect', 'dest', 'goto', 'next', 'fromURI',
    'RelayState'];

  // "MD" is a payment signal only beside PaReq or PaRes, and each of those is one already.
  const PAYMENT_PARAMS = ['PaReq', 'PaRes', 'creq', 'cres', 'threeDSSessionData', 'payment_intent'];

  // Every parameter name read below: in a query, and in a fragment. readParams keeps no other.
  const QUERY_PARAMS = new Set([
    'response_type', 'client_id', 'request_uri', 'code', 'state', 'error', 'SAMLRequest', 'SAMLResponse', 'SAMLart', 'wa',
    'openid.mode', 'ticket', 'oauth_token', 'oauth_verifier',
    ...RETURN_PARAMS, ...PAYMENT_PARAMS, 'token',
  ]);
  const FRAGMENT_PARAMS = new Set(['id_token', 'access_token', 'state']);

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

  // The first MAX_VALUE characters of a name or value, decoded. Where that has a malformed or
  // cut-off escape, only the ASCII escapes are decoded and the others stay as they are: every
  // name, prefix and URL delimiter read here is ASCII. Two native calls at most, however many
  // escapes are malformed.
  function decode(raw) {
    const text = raw.slice(0, MAX_VALUE).replace(/\+/g, ' ');
    try { return decodeURIComponent(text); } catch { /* the ASCII escapes, below */ }
    try { return decodeURIComponent(text.replace(/%(?![0-7][0-9a-f])/gi, '%25')); } catch { return text; }
  }

  // The parameters named in `names`, among the first MAX_PARAMS of a query or fragment
  // (without its '?' or '#'). Only those are decoded: a name longer than MAX_NAME as written is
  // none of them, and no other name's value is looked at. A name that repeats keeps its first
  // value.
  function readParams(text, names) {
    const params = new Map();
    for (const pair of text.split('&', MAX_PARAMS)) {
      const eq = pair.indexOf('=');
      const nameLength = eq === -1 ? pair.length : eq;
      if (nameLength === 0 || nameLength > MAX_NAME) continue;
      const name = decode(pair.slice(0, nameLength));
      if (names.has(name) && !params.has(name)) params.set(name, eq === -1 ? '' : decode(pair.slice(eq + 1)));
    }
    return params;
  }

  // The signals of one URL, without its return URLs. A parameter counts when it has a value.
  function signalsOf(parsed, query) {
    const fragment = readParams(parsed.hash.slice(1), FRAGMENT_PARAMS);
    const path = parsed.pathname.slice(0, MAX_PATH);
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

  // What a relative return value is resolved against: the page without its query and fragment,
  // and with at most MAX_PATH of its path (a longer one is cut back to a '/'). So a return URL
  // never carries more of the page than that, and a value such as '#' is this base, not the
  // page again.
  function baseOf(parsed) {
    const path = parsed.pathname;
    const kept = path.length <= MAX_PATH ? path : path.slice(0, path.lastIndexOf('/', MAX_PATH - 1) + 1);
    return `${parsed.protocol}//${parsed.host}${kept}`;
  }

  // A URL as the already-read set knows it: an empty query or fragment is none.
  const readKey = (parsed) => `${parsed.protocol}//${parsed.host}${parsed.pathname}${parsed.search}${parsed.hash}`;

  // {isAuth, signals, relatedSites} for a URL. `signals` names what was found: the brief's
  // names, 'path:<shape>', and 'nested:<param>' for each return parameter a signal was found
  // through. `relatedSites` are the sites the URL returns to (redirect_uri and the other
  // return targets, as far as they were read): never the URL's own site, at most MAX_RELATED.
  // They are given whether or not isAuth is true: a sign-in page that only the provider list
  // knows (github.com/login?return_to=...) still names the site to hold, and the caller decides.
  //
  // The URL is depth 0, and its return URLs are read down to depth MAX_DEPTH, a level at a
  // time: all of one level before any of the next, so the URL's own redirect_uri is never
  // crowded out by what another return URL nests. At most MAX_URLS are read in all, each
  // once. A relative value is resolved (baseOf), so a plain word (next=home, an opaque
  // RelayState) is a page beside this one, on its own site: it adds no related site, and counts
  // only if its path makes a shape. A wrong guess there holds still, which is the safe side.
  function classifyUrl(url) {
    const page = parseWebUrl(url);
    if (!page) return { isAuth: false, signals: [], relatedSites: [] };
    const signals = new Set();
    const targetHosts = [];
    const seen = new Set([readKey(page)]);
    const queue = [{ parsed: page, depth: 0, param: null, from: null }]; // never longer than MAX_URLS

    for (let i = 0; i < queue.length; i++) {
      const node = queue[i];
      const query = readParams(node.parsed.search.slice(1), QUERY_PARAMS);
      const own = signalsOf(node.parsed, query);
      for (const signal of own) signals.add(signal);
      if (own.length > 0) {
        for (let step = node; step.from; step = step.from) signals.add(`nested:${step.param}`);
      }
      if (node.depth === MAX_DEPTH) continue;
      const base = baseOf(node.parsed);
      seen.add(base); // this URL without its query: its path has been read, and it has no parameters
      for (const param of RETURN_PARAMS) {
        if (queue.length === MAX_URLS) break;
        const value = query.get(param);
        const target = value ? parseWebUrl(value, base) : null;
        if (!target) continue;
        const key = readKey(target);
        if (seen.has(key)) continue;
        seen.add(key);
        targetHosts.push(target.hostname);
        queue.push({ parsed: target, depth: node.depth + 1, param, from: node });
      }
    }

    const ownSite = CookieJarSite.siteOf(page.hostname);
    const relatedSites = [];
    for (const host of targetHosts) {
      if (relatedSites.length === MAX_RELATED) break;
      const site = CookieJarSite.siteOf(host);
      if (site && site !== ownSite && !relatedSites.includes(site)) relatedSites.push(site);
    }
    return { isAuth: signals.size > 0, signals: [...signals], relatedSites };
  }

  // Whether a URL belongs to a payment: a 3-D Secure challenge or its return (PaReq, PaRes,
  // creq, cres, threeDSSessionData), Stripe's payment_intent, or PayPal's token=EC-... and
  // /checkoutnow. A redirect chain through one is a payment, not a tracker's bounce.
  function isPaymentUrl(url) {
    const parsed = parseWebUrl(url);
    if (!parsed) return false;
    const query = readParams(parsed.search.slice(1), QUERY_PARAMS);
    return PAYMENT_PARAMS.some((name) => Boolean(query.get(name)))
      || (query.get('token') || '').startsWith('EC-')
      || CHECKOUT_NOW.test(parsed.pathname.slice(0, MAX_PATH));
  }

  return { classifyUrl, isPaymentUrl };
})();
