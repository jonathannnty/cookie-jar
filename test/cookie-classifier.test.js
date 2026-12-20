import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// cookie-classifier.js is a classic script exposing a global `const CookieClassifier`.
// Load it into a vm sandbox and lift that binding onto the sandbox global.
const src = readFileSync(new URL('../utils/cookie-classifier.js', import.meta.url), 'utf8');
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(src + '\nthis.CookieClassifier = CookieClassifier;', sandbox);
const { CookieClassifier } = sandbox;

// Consent-state / privacy-record cookies that must be classified `necessary`
// so the deletion routine never removes them (removing them re-shows the banner).
const CONSENT_COOKIES = [
  'OptanonConsent', 'OptanonAlertBoxClosed',   // OneTrust
  'CookieConsent',                              // Cookiebot
  'euconsent-v2', 'euconsent',                  // IAB TCF
  'didomi_token', 'didomi_dcs',                 // Didomi
  'addtl_consent',                              // Google Additional Consent
  'CONSENT',                                    // Google
  'cmapi_cookie_privacy', 'notice_gdpr_prefs',  // TrustArc
  'usprivacy',                                  // US Privacy
];

for (const name of CONSENT_COOKIES) {
  test(`consent cookie "${name}" classifies as necessary`, () => {
    const { category } = CookieClassifier.classifyCookie(
      { name, domain: 'example.com', expirationDate: Date.now() / 1000 + 86400 },
      'example.com',
    );
    assert.equal(category, 'necessary', `${name} -> ${category} (expected 'necessary')`);
  });
}

// Task 12: reclassifications. Classified third-party to a different site, so only
// an explicit pattern (not the first-party session fallback) can produce the result.
const RECLASSIFIED = {
  authentication: ['c_user', 'xs', 'sb-abc-auth-token'],
  necessary: ['datr', 'sb', '_abck', 'bm_sz', 'QueueITAccepted-SDFrts345E-V3_x', '__stripe_mid', '__stripe_sid'],
  tracking: ['fr', '_fbp', '_fbc', 'wd', 'intercom-foo', '_intercom_x'],
  functional: ['intercom-session-abc', 'intercom-id-abc', 'intercom-device-id-abc'],
  advertising: ['_gcl_au'],
};
for (const [expected, names] of Object.entries(RECLASSIFIED)) {
  for (const name of names) {
    test(`"${name}" classifies as ${expected}`, () => {
      const { category } = CookieClassifier.classifyCookie(
        { name, domain: '.example.com', expirationDate: Date.now() / 1000 + 86400 }, 'unrelated.test');
      assert.equal(category, expected);
    });
  }
}

// Task 18: the consent-state names "Choose again on this site" deletes (isConsentCookie).
// Each is necessary as well, so automatic deletion never removes one (the floor). It is a
// list of its own: the other names the necessary list keeps (sign-in, security, load
// balancing, bot defence, payments) are not consent state, and no name the classifier keeps
// for sign-in is one either. The case rules are the necessary list's.
const CONSENT_STATE = [
  'CookieConsent', 'cookieconsent', 'COOKIECONSENT',   // Cookiebot
  'cookie_consent', 'Cookie_Consent', 'cookieConsent',
  'cookiefirst-consent', 'CookieFirst-x',              // CookieFirst
  'CONSENT',                                            // Google
  'euconsent', 'euconsent-v2',                          // IAB TCF
  'cmapi_cookie_privacy', 'cmapi_cookie_privacy_x',     // TrustArc
  'OptanonConsent', 'OptanonAlertBoxClosed',            // OneTrust
  'didomi_token', 'didomi_dcs',                         // Didomi
  'addtl_consent',                                      // Google Additional Consent
  'notice_gdpr_prefs', 'notice_preferences', 'TAconsentID', 'cmapi_gtm_bl', // TrustArc
  'gdpr', 'GDPR_consent', 'gdpr-x',
  'usprivacy',                                          // US Privacy
  'cc_cookie',                                          // CookieConsent (orestbida)
];
// Kept as necessary, and not consent state: deleting them could sign people out, or trip a
// bot, queue or fraud check.
const KEPT_NOT_CONSENT = ['__Host-sid', '__Secure-x', 'cf_clearance', 'QueueITAccepted-x', '__stripe_mid', '_abck', 'datr', 'sb', 'AWSALB'];
// A sample name for each of the classifier's authentication patterns.
const SIGNIN_SAMPLES = [
  'c_user', 'xs',
  'auth_token', 'access-token', 'idtoken', 'refresh_token', 'api-token', 'bearertoken', 'jwt_token',
  'JSESSIONID', 'PHPSESSID', 'ASPSESSIONIDQQ',
  'laravel_session', 'laravel_token', 'rails_session', 'flask_session', 'django_session',
  'remember_me', 'remembertoken', 'user_id', 'uid_id', 'account-id',
  'login', 'logged_in', 'signedin',
  'csrftoken', 'xsrf_token', 'XSRF-TOKEN', '_csrf',
  '__Secure-next-auth.session-token', 'next-auth.session-token',
  'supabase-auth-token', 'sb-abc-auth-token',
  'wordpress_logged_in_abc', 'wp-settings-1',
  'ASP.NET_SessionId', '__RequestVerificationToken',
  '_session', '_session_id', 'session',
  'connect.sid', 'sessionid', '__session', 'session_id', 'sails.sid', 'koa.sess', 'koa.sess.sig', 'io',
  '.AspNetCore.Session',
  'SID', 'HSID', 'SSID', 'LSID', 'APISID', 'SAPISID',
  '__Secure-1PSID', '__Secure-3PSID', '__Secure-1PAPISID', '__Secure-3PAPISID',
  '__Secure-1PSIDTS', '__Secure-3PSIDTS', '__Secure-1PSIDCC', '__Secure-3PSIDCC',
  '__Secure-SSID', '__Secure-APISID', '__Secure-SAPISID',
  'NID', '1P_JAR', 'SOCS', 'SIDCC', 'LSCO', 'GAPS', 'G_AUTHUSER_H', 'G_ENABLED_IDPS',
  'ESCTX', 'STSSERVICECOOKIE', 'buid', 'fpc', 'MSPAuth', 'MSPProf', 'MSNRPCAuth', 'OIDCAuthCookie', 'AzureAppProxyAnalyticCookie',
  'user_session', '__Host-user_session_same_site', '_gh_sess', 'dotcom_user', '_device_id',
  'myacinfo', 'itctx', 'acn01', 'dslang', 'aidsp',
  'oauth_state', 'oauth-nonce', 'oidc_nonce', 'oidc-state', 'pkce_verifier',
  'sp_dc', 'sp_t', 'reddit_session',
  'SecureNetflixId', 'NetflixId', 'nfvdid', 'memclid',
  'session-id', 'x-main', 'at-main', 'sess-at-main', 'ubid-main',
  'twilight-user', 'twitch-jid', '__dcfduid', '__sdcfduid',
  'ct0', 'twid', 'kdt', 'sessionid_ss', 'ttwid', 'tt_chain_token',
  'ds_user_id', 'ig_did', 'ig_nonce', '_pinterest_sess',
];
// The authentication patterns as the classifier's source writes them (they are not
// exported), so a pattern added there without a sample here fails the test.
const AUTH_PATTERNS = [...src.slice(src.indexOf('authentication: ['), src.indexOf('advertising: ['))
  .matchAll(/\/(\^(?:\\.|[^/\\\n])+)\/([a-z]*)/g)].map(([, body, flags]) => new RegExp(body, flags));
// Names that start as consent state does, but that the classifier keeps for sign-in: a
// session id named <word>.sid, as connect.sid is. Choose again never deletes them.
const SIGNIN_NOT_CONSENT = ['gdpr.sid', 'GDPR_app.sid', 'cookiefirst-x.sid', 'cmapi_cookie_privacy.sid'];
// Near misses: the exact names, and the case rules, hold.
const NEAR_MISSES = ['consent', 'Consent', 'EUCONSENT-V2', 'euconsent-v3', 'optanonconsent', 'Didomi_token', 'didomi_token_x',
  'cc_cookie2', 'my_cc_cookie', 'USPRIVACY', 'cookie-consent', 'xgdpr', 'TAconsentIDs', ''];

test('isConsentCookie is true for each consent-state name, and nothing else', () => {
  const category = (name) => CookieClassifier.classifyCookie(
    { name, domain: '.example.com', expirationDate: Date.now() / 1000 + 86400 }, 'example.com').category;
  for (const name of CONSENT_STATE) {
    assert.equal(CookieClassifier.isConsentCookie(name), true, name);
    assert.equal(category(name), 'necessary', `${name} is kept by automatic deletion`);
  }
  for (const name of KEPT_NOT_CONSENT) {
    assert.equal(CookieClassifier.isConsentCookie(name), false, name);
    assert.equal(category(name), 'necessary', name);
  }
  assert.ok(AUTH_PATTERNS.length > 100, `${AUTH_PATTERNS.length} authentication patterns read`);
  for (const pattern of AUTH_PATTERNS) assert.ok(SIGNIN_SAMPLES.some((name) => pattern.test(name)), `a sample for ${pattern}`);
  for (const name of SIGNIN_SAMPLES) {
    assert.ok(AUTH_PATTERNS.some((pattern) => pattern.test(name)), `${name} is a sign-in name`);
    assert.equal(CookieClassifier.isConsentCookie(name), false, name);
    assert.ok(['authentication', 'necessary'].includes(category(name)), `${name} is kept for sign-in`);
  }
  for (const name of SIGNIN_NOT_CONSENT) {
    assert.ok(AUTH_PATTERNS.some((pattern) => pattern.test(name)), `${name} is a sign-in name`);
    assert.equal(CookieClassifier.isConsentCookie(name), false, name);
  }
  for (const name of NEAR_MISSES) assert.equal(CookieClassifier.isConsentCookie(name), false, JSON.stringify(name));
  for (const value of [undefined, null, 42, {}, ['CONSENT']]) assert.equal(CookieClassifier.isConsentCookie(value), false, JSON.stringify(value));
});
