import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadScripts, ROOT } from './helpers/load.js';

// The detector parses with URL, so its context has it (without it, every URL would read as
// "not a web page", silently).
const { CookieJarAuth: A } = loadScripts(
  ['vendor/tldts/tldts.bundle.js', 'utils/site.js', 'utils/auth-detect.js'], { URL }, ['CookieJarAuth']);

// Results are built in the vm context; this brings them into this realm for deepEqual.
const classify = (url) => JSON.parse(JSON.stringify(A.classifyUrl(url)));
const corpus = JSON.parse(fs.readFileSync(path.join(ROOT, 'test/fixtures/auth-urls.json'), 'utf8'));
const NOT_AUTH = { isAuth: false, signals: [], relatedSites: [] };

// url, wrapped as the `next` of a page on a.test, `times` deep.
function nest(url, times, param = 'next') {
  let out = url;
  for (let i = 0; i < times; i++) out = `https://a.test/page?${param}=${encodeURIComponent(out)}`;
  return out;
}

test('the corpus: every positive is detected with its signal, every negative is not', () => {
  assert.ok(corpus.positives.length >= 12 && corpus.negatives.length >= 8);
  for (const { name, url, signals } of corpus.positives) {
    const result = classify(url);
    assert.equal(result.isAuth, true, name);
    for (const signal of signals) assert.ok(result.signals.includes(signal), `${name}: ${signal} missing from ${result.signals}`);
  }
  for (const { name, url } of corpus.negatives) {
    const { isAuth, signals } = classify(url);
    assert.deepEqual({ isAuth, signals }, { isAuth: false, signals: [] }, name);
  }
});

test('B4: structure alone catches Microsoft, Google, Okta and Auth0 authorize URLs', () => {
  const query = '?client_id=abc&response_type=code&redirect_uri=https%3A%2F%2Fapp.example.test%2Fcb&scope=openid&state=s1';
  const rows = [ // [path, shape]; the host is one no list names
    ['/common/oauth2/v2.0/authorize', '/{tenant}/oauth2/v2.0/authorize'], // Microsoft
    ['/oauth20_authorize.srf', '/oauth20_authorize.srf'], // Microsoft accounts
    ['/o/oauth2/v2/auth', '/o/oauth2/v2/auth'], // Google
    ['/oauth2/v1/authorize', '/oauth2/v1/authorize'], // Okta, the org server
    ['/oauth2/default/v1/authorize', '/oauth2/{as}/v1/authorize'], // Okta, a custom server
    ['/authorize', '/authorize'], // Auth0
    ['/u/login', '/u/login'], // Auth0 Universal Login
  ];
  for (const [urlPath, shape] of rows) {
    // The path alone is enough: a provider may redirect to it without the parameters.
    assert.deepEqual(classify(`https://id.unlisted.test${urlPath}`),
      { isAuth: true, signals: [`path:${shape}`], relatedSites: [] }, urlPath);
    assert.deepEqual(classify(`https://id.unlisted.test${urlPath}${query}`),
      { isAuth: true, signals: ['response_type+client_id', `path:${shape}`], relatedSites: ['example.test'] }, urlPath);
  }
  // The parameters alone are enough too: a path no shape names.
  assert.deepEqual(classify(`https://id.unlisted.test/custom/start${query}`),
    { isAuth: true, signals: ['response_type+client_id'], relatedSites: ['example.test'] });
});

test('B8: /openid_connect/authorize (login.gov) and /oauth/authorize (id.me) match by structure', () => {
  assert.deepEqual(classify('https://secure.login.gov/openid_connect/authorize').signals, ['path:/openid_connect/authorize']);
  assert.deepEqual(classify('https://api.id.me/oauth/authorize').signals, ['path:/oauth/authorize']);
  assert.deepEqual(
    classify('https://secure.login.gov/openid_connect/authorize?acr_values=urn%3Aacr.login.gov%3Aauth-only&client_id=urn%3Agov%3Aapp&response_type=code&nonce=n&state=s').signals,
    ['response_type+client_id', 'path:/openid_connect/authorize']);
});

test('a path shape matches the whole path, or up to a "/" or "."; a placeholder is one segment', () => {
  const shapes = (urlPath) => classify(`https://id.test${urlPath}`).signals;
  // The controller's four examples.
  assert.deepEqual(shapes('/adfs/ls/'), ['path:/adfs/ls']);
  assert.deepEqual(shapes('/.auth/login/aad/callback'), ['path:/.auth/login/{p}']);
  assert.deepEqual(shapes('/u/login/identifier'), ['path:/u/login']);
  assert.deepEqual(shapes('/authorized-apps'), []);

  assert.deepEqual(shapes('/cas/login.jsp'), ['path:/cas/login']);
  assert.deepEqual(shapes('/idp/profile/SAML2/POST/SSO'), ['path:/idp/profile/SAML2/']); // ends with '/': a prefix
  assert.deepEqual(shapes('/idp/profile/SAML2'), []);
  assert.deepEqual(shapes('/login/oauth2/code/okta'), ['path:/login/oauth2/code/{id}']);
  assert.deepEqual(shapes('/.auth/login/'), []); // a placeholder is never empty
  assert.deepEqual(shapes('/.auth/login'), []);
  assert.deepEqual(shapes('/oauth2/a/b/v1/authorize'), []); // nor two segments
  assert.deepEqual(shapes('/app/authorize'), []); // a shape starts the path
  assert.deepEqual(shapes('/Authorize'), []); // and is case-sensitive, as Task 2's prefixes are
  assert.deepEqual(shapes('/oauth2/v2x0/authorize'), []); // a '.' in a shape is a '.'
});

test('every path shape of the brief is known', () => {
  const paths = ['/o/oauth2/v2/auth', '/oauth2/v2/auth', '/oauth2/auth', '/t/oauth2/v2.0/authorize', '/oauth20_authorize.srf',
    '/oauth2/v2.1/authorize', '/oauth2/v1/authorize', '/oauth2/s/v1/authorize', '/oauth2/authorize', '/oauth/authorize',
    '/authorize', '/auth/authorize', '/services/oauth2/authorize', '/login/oauth/authorize', '/signin/authorize',
    '/id/authorize', '/api/oauth2/authorize', '/u/login', '/dialog/oauth', '/oauth/v2/authorization', '/oauth2/request_auth',
    '/openid/connect/authorize', '/openid_connect/authorize', '/auth/realms/r/protocol/openid-connect/auth',
    '/realms/r/protocol/openid-connect/auth', '/ims/authorize/v2', '/as/authorization.oauth2', '/adfs/ls',
    '/idp/profile/SAML2/Redirect/SSO', '/cas/login', '/__/auth/handler', '/.auth/login/aad', '/signin-oidc',
    '/api/auth/callback/google', '/auth/v1/authorize', '/auth/v1/callback', '/oauth2/idpresponse', '/login/oauth2/code/x'];
  assert.equal(paths.length, 38);
  const seen = new Set();
  for (const urlPath of paths) {
    const { isAuth, signals } = classify(`https://id.test${urlPath}`);
    assert.equal(isAuth, true, urlPath);
    assert.equal(signals.length, 1, `${urlPath}: ${signals}`);
    seen.add(signals[0]);
  }
  assert.equal(seen.size, 38, 'each path matches its own shape');
});

test('oauth1: oauth_token counts with oauth_verifier, or on an authorize path', () => {
  assert.deepEqual(classify('https://app.test/cb?oauth_token=t&oauth_verifier=v').signals, ['oauth1']);
  assert.deepEqual(classify('https://api.test/oauth/authenticate?oauth_token=t').signals, ['oauth1']);
  assert.deepEqual(classify('https://api.test/oauth/authorize?oauth_token=t').signals, ['oauth1', 'path:/oauth/authorize']);
  assert.deepEqual(classify('https://api.test/photos?oauth_token=t'), NOT_AUTH);
  assert.deepEqual(classify('https://api.test/cb?oauth_verifier=v'), NOT_AUTH);
});

test("relatedSites: redirect_uri and return targets, never the URL's own site, at most 4", () => {
  const to = (site) => encodeURIComponent(`https://www.${site}/cb`);
  assert.deepEqual(
    classify(`https://idp.test/authorize?client_id=c&response_type=code&redirect_uri=${to('app.test')}`).relatedSites,
    ['app.test']); // the site, not the host
  // The URL's own site is never related, whatever host of it the target names.
  assert.deepEqual(
    classify(`https://login.idp.test/authorize?redirect_uri=${to('idp.test')}&continue=${to('other.test')}`).relatedSites,
    ['other.test']);
  // A relative target is on the URL's own site.
  assert.deepEqual(classify('https://idp.test/authorize?next=%2Fhome').relatedSites, []);
  // A target inside a nested sign-in URL counts: GitHub's login page names the app through return_to.
  const github = corpus.positives.find(({ name }) => name.startsWith('GitHub'));
  assert.deepEqual(classify(github.url).relatedSites, ['example.test']);
  // Only http(s) targets; one site is listed once.
  assert.deepEqual(
    classify(`https://idp.test/authorize?redirect_uri=com.app%3A%2F%2Fcb&continue=javascript%3Aalert(1)&dest=${to('b.test')}&goto=${to('b.test')}`).relatedSites,
    ['b.test']);
  // At most 4, in the order the detector reads the parameters.
  const many = classify(`https://idp.test/authorize?continue=${to('a1.test')}&return_to=${to('a2.test')}&returnTo=${to('a3.test')}`
    + `&redirect_uri=${to('a4.test')}&redirect=${to('a5.test')}&dest=${to('a6.test')}`);
  assert.deepEqual(many.relatedSites, ['a1.test', 'a2.test', 'a3.test', 'a4.test']);
  // Related sites do not wait for isAuth: a sign-in page that only the provider list knows
  // (bare /login never counts here) still names the site it returns to.
  assert.deepEqual(classify('https://github.com/login?return_to=https://app.test/x'),
    { isAuth: false, signals: [], relatedSites: ['app.test'] });
});

test('every return parameter of the brief is read, and gives nested:<param>', () => {
  const params = ['continue', 'return_to', 'returnTo', 'redirect_uri', 'redirect', 'dest', 'goto', 'next', 'fromURI', 'RelayState'];
  for (const param of params) {
    assert.deepEqual(classify(nest('https://idp.test/sso?SAMLRequest=abc', 1, param)),
      { isAuth: true, signals: ['saml', `nested:${param}`], relatedSites: ['idp.test'] }, param);
  }
  assert.deepEqual(classify(nest('https://idp.test/sso?SAMLRequest=abc', 1, 'url')), NOT_AUTH); // not a return parameter
  // Relative values are resolved against the URL: a path with or without its leading '/',
  // and a host without a scheme.
  assert.deepEqual(classify('https://github.com/?next=login/oauth/authorize'),
    { isAuth: true, signals: ['path:/login/oauth/authorize', 'nested:next'], relatedSites: [] });
  assert.deepEqual(classify('https://shop.test/?next=home'), NOT_AUTH);
  // A bare word resolves under the URL's own directory: it counts only where that makes a shape.
  assert.deepEqual(classify('https://shop.test/?RelayState=authorize').signals, ['path:/authorize', 'nested:RelayState']);
  assert.deepEqual(classify('https://shop.test/acs/?RelayState=authorize'), NOT_AUTH);
  assert.deepEqual(classify('https://shop.test/?RelayState=ss%3Amem%3A1a2b'), NOT_AUTH); // another scheme is not read
  assert.deepEqual(classify('https://a.test/login?next=%2Fsso%3FSAMLRequest%3Dabc').signals, ['saml', 'nested:next']);
  assert.deepEqual(classify('https://a.test/login?next=%2F%2Fidp.test%2Fsso%3FSAMLRequest%3Dabc'),
    { isAuth: true, signals: ['saml', 'nested:next'], relatedSites: ['idp.test'] });
});

test('nesting stops at depth 3', () => {
  const signIn = 'https://idp.test/sso?SAMLRequest=abc';
  for (const depth of [1, 2, 3]) {
    assert.deepEqual(classify(nest(signIn, depth)),
      { isAuth: true, signals: ['saml', 'nested:next'], relatedSites: ['idp.test'] }, `depth ${depth}`);
  }
  assert.deepEqual(classify(nest(signIn, 4)), NOT_AUTH);
  // Each parameter on the way down is named.
  const mixed = `https://a.test/?continue=${encodeURIComponent(nest(signIn, 1, 'dest'))}`;
  assert.deepEqual(classify(mixed).signals, ['saml', 'nested:dest', 'nested:continue']);
});

test('only 50 parameters per level and 8 KB of each value are examined', () => {
  const filler = (count) => Array.from({ length: count }, (_, i) => `p${i}=1`).join('&');
  assert.equal(classify(`https://a.test/?${filler(49)}&SAMLRequest=abc`).isAuth, true);
  assert.deepEqual(classify(`https://a.test/?${filler(50)}&SAMLRequest=abc`), NOT_AUTH);
  assert.equal(classify(`https://a.test/#${filler(48)}&id_token=t&state=s`).isAuth, true);
  assert.deepEqual(classify(`https://a.test/#${filler(49)}&id_token=t&state=s`), NOT_AUTH);

  const target = (padding) => encodeURIComponent(`/p?x=${'a'.repeat(padding)}&SAMLRequest=abc`);
  assert.equal(classify(`https://a.test/?next=${target(100)}`).isAuth, true);
  assert.deepEqual(classify(`https://a.test/?next=${target(8192)}`), NOT_AUTH);
  // A long value is still read up to the bound: cutting it mid-escape does not lose what came before.
  assert.equal(classify(`https://a.test/?ticket=ST-1-${'%E0%A4%A4'.repeat(1000)}`).isAuth, true);
});

test('hostile URLs return in bounds and never throw', () => {
  const deep = nest('https://idp.test/sso?SAMLRequest=abc', 10, 'return_to');
  const everyReturn = ['continue', 'return_to', 'returnTo', 'redirect_uri', 'redirect', 'dest', 'goto', 'next', 'fromURI', 'RelayState']
    .map((param) => `${param}=${encodeURIComponent(deep)}`).join('&');
  const hostile = [
    '%E0%A4%A',
    'https://a.test/?return_to=%E0%A4%A&next=%&code=%ZZ&state=%E0',
    `https://a.test/?${'a=1&'.repeat(16 * 1024)}`, // a 64 KB query of parameters
    `https://a.test/?next=${'%2F'.repeat(22 * 1024)}`, // a 64 KB value
    `https://a.test/?q=${'a'.repeat(64 * 1024)}#${'b=2&'.repeat(16 * 1024)}`,
    `https://a.test/${'a/'.repeat(32 * 1024)}`, // a 64 KB path
    deep,
    `https://a.test/?${everyReturn}`,
    'https://a.test/?next=https%3A%2F%2F%5B%3A%3A%3A%5D%2F&redirect_uri=http%3A%2F%2F', // targets that are not URLs
    'https://[::1]:8443/authorize?redirect_uri=https%3A%2F%2F127.0.0.1%2Fcb',
    'data:,x', 'blob:https://a.test/x', 'chrome-error://chromewebdata/',
    'about:blank', 'javascript:void(0)', 'file:///C:/authorize', 'ftp://a.test/authorize?SAMLRequest=abc',
    'chrome-extension://abcdefghijklmnop/authorize?code=1&state=2', '//a.test/authorize', '/authorize', '',
    null, undefined, 42, {}, [], Symbol('s'), { toString() { throw new Error('no'); } },
  ];
  A.classifyUrl('https://warm.test/?next=%2Fup'); // the first call loads the suffix list
  for (const url of hostile) {
    const label = typeof url === 'string' ? url.slice(0, 60) : typeof url;
    const started = performance.now();
    let result;
    assert.doesNotThrow(() => { result = classify(url); }, label);
    const took = performance.now() - started;
    assert.ok(took < 50, `${label} took ${took} ms`);
    assert.deepEqual(Object.keys(result), ['isAuth', 'signals', 'relatedSites'], label);
    assert.ok(result.relatedSites.length <= 4, label);
    assert.doesNotThrow(() => A.isPaymentUrl(url), label);
    if (typeof url !== 'string' || !/^https?:\/\//.test(url)) {
      assert.deepEqual(result, NOT_AUTH, label);
      assert.equal(A.isPaymentUrl(url), false, label);
    }
  }
  assert.deepEqual(classify(deep), NOT_AUTH); // ten deep is past depth 3
});

test('isPaymentUrl: PaReq, creq, threeDSSessionData, token=EC-, payment_intent and /checkoutnow; not ?token=abc', () => {
  const yes = [
    'https://acs.bank.test/3ds?PaReq=eJxVUt1&MD=1234&TermUrl=https%3A%2F%2Fshop.test%2F3ds',
    'https://shop.test/3ds/return?PaRes=eJzVWF&MD=1234',
    'https://acs.bank.test/challenge?creq=eyJ0aHJlZURTU2VydmVyVHJhbnNJRCI6IjEifQ',
    'https://shop.test/3ds/return?cres=eyJ0cmFuc1N0YXR1cyI6IlkifQ',
    'https://acs.bank.test/challenge?threeDSSessionData=abc',
    'https://shop.test/order/return?token=EC-5RT12345AB678901C&PayerID=ABCDEFGHIJKLM',
    'https://shop.test/order/complete?payment_intent=pi_3Mtw&payment_intent_client_secret=pi_3Mtw_secret_x&redirect_status=succeeded',
    'https://www.paypal.com/checkoutnow?token=5RT12345AB678901C',
    'https://www.paypal.com/checkoutnow/2?fundingSource=paypal',
  ];
  for (const url of yes) assert.equal(A.isPaymentUrl(url), true, url);
  const no = [
    'https://shop.test/reset?token=abc',
    'https://shop.test/3ds?MD=1234', // MD counts only with PaReq or PaRes
    'https://shop.test/checkout',
    'https://shop.test/checkoutnow-offers',
    'https://shop.test/shop/checkoutnow',
    'https://shop.test/?pareq=x&CReq=y', // parameter names are case-sensitive
    'https://shop.test/?PaReq=&payment_intent=',
    'https://shop.test/#payment_intent=pi_1',
    'https://shop.test/?token=ec-123',
    'https://shop.test/',
  ];
  for (const url of no) assert.equal(A.isPaymentUrl(url), false, url);
});
