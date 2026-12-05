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
