import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadScripts, ROOT } from './helpers/load.js';

// The generated list as the service worker loads it, and the matching that reads it.
const { CookieJarAuthHosts: H, CookieJarSigninList: L } = loadScripts(
  ['utils/auth-hosts.generated.js', 'utils/signin-list.js'], { URL }, ['CookieJarAuthHosts', 'CookieJarSigninList']);

const tierOf = (url) => {
  const match = L.matchPage(url);
  return match === null ? null : match.tier;
};

// 1.1.2's protectsCookieDomain, copied from utils/signin-list.js at 614a59e, over the carried entries.
function protected112(domain) {
  const PROVIDER_HOSTS = new Set(H.carried.hosts);
  const PROVIDER_SUFFIXES = H.carried.suffixes.map((suffix) => `.${suffix}`);
  const isProviderHost = (h) => PROVIDER_HOSTS.has(h) || PROVIDER_SUFFIXES.some((s) => h === s.slice(1) || h.endsWith(s));
  const h = domain.toLowerCase();
  if (isProviderHost(h)) return true;
  for (const host of PROVIDER_HOSTS) if (host.endsWith(`.${h}`)) return true;
  for (const suffix of PROVIDER_SUFFIXES) {
    const bare = suffix.slice(1);
    if (bare === h || bare.endsWith(`.${h}`)) return true;
  }
  return false;
}

test('B4: the list has login.microsoft.com, *.b2clogin.com, *.ciamlogin.com, login.microsoftonline.us and login.partner.microsoftonline.cn', () => {
  for (const host of ['login.microsoft.com', 'login.microsoftonline.us', 'login.partner.microsoftonline.cn']) {
    assert.ok(H.hosts.includes(host), host);
    assert.equal(L.isProviderHost(host), true, host);
    assert.equal(L.protectsCookieDomain(host), true, host);
    assert.equal(tierOf(`https://${host}/common/oauth2/v2.0/authorize?client_id=1`), 'generated', host);
  }
  for (const suffix of ['b2clogin.com', 'ciamlogin.com']) {
    assert.ok(H.suffixes.includes(suffix), suffix);
    assert.equal(L.isProviderHost(`contoso.${suffix}`), true, suffix);
    assert.equal(L.protectsCookieDomain(`contoso.${suffix}`), true, suffix);
    assert.equal(tierOf(`https://contoso.${suffix}/contoso.onmicrosoft.com/oauth2/v2.0/authorize`), 'generated', suffix);
  }
});

test('B8: secure.login.gov and api.id.me are listed', () => {
  for (const host of ['secure.login.gov', 'api.id.me']) {
    assert.ok(H.hosts.includes(host), host);
    assert.equal(L.isProviderHost(host), true, host);
    assert.equal(L.protectsCookieDomain(host), true, host);
    assert.equal(tierOf(`https://${host}/openid_connect/authorize`), 'generated', host);
  }
  // A generated host exempts no parent: login.gov and id.me keep their trackers deleted.
  for (const parent of ['login.gov', 'id.me']) {
    assert.equal(L.isProviderHost(parent), false, parent);
    assert.equal(L.protectsCookieDomain(parent), false, parent);
  }
});

test('no keyword-filter CDN suffix is listed: msauth.net, msftauth.net', () => {
  const names = [...H.carried.hosts, ...H.carried.suffixes, ...H.hosts, ...H.suffixes,
    ...H.pathRules.map((rule) => rule.host ?? rule.suffix)];
  for (const cdn of ['msauth.net', 'msftauth.net']) {
    assert.deepEqual(names.filter((name) => name === cdn || name.endsWith(`.${cdn}`)), [], cdn);
    for (const host of [cdn, `aadcdn.${cdn}`, `logincdn.${cdn}`]) {
      assert.equal(L.isProviderHost(host), false, host);
      assert.equal(L.protectsCookieDomain(host), false, host);
      assert.equal(tierOf(`https://${host}/shared/1.0/content/js/ConvergedLogin.js`), null, host);
    }
  }
});

test('three tiers: google.com and microsoft.com stay protected; secure.login.gov protects itself, not login.gov; contoso.b2clogin.com yes, b2clogin.com no; facebook.com no', () => {
  const protects = L.protectsCookieDomain;
  // 1. Carried: the host or any parent of it, as in 1.1.2.
  for (const domain of ['google.com', 'accounts.google.com', 'microsoft.com', 'live.com', 'apple.com', 'okta.com', 'acme.okta.com']) {
    assert.equal(protects(domain), true, domain);
  }
  // 2. Generated: a host protects only itself; a suffix only the tenants strictly under it.
  assert.equal(protects('secure.login.gov'), true);
  assert.equal(protects('login.gov'), false);
  assert.equal(protects('www.secure.login.gov'), false);
  assert.equal(protects('contoso.b2clogin.com'), true);
  assert.equal(protects('b2clogin.com'), false);
  // 3. Path rules protect nothing.
  for (const domain of ['facebook.com', 'www.facebook.com', 'github.com', 'web.app', 'x.web.app', 'slack.com']) {
    assert.equal(protects(domain), false, domain);
  }

  // Nothing protected in 1.1.2 stops being protected, and a domain no generated entry names
  // is protected exactly as 1.1.2 protected it.
  const generatedNames = (domain) => H.hosts.includes(domain) || H.suffixes.some((suffix) => domain.endsWith(`.${suffix}`));
  const probes = new Set(['com', 'www.google.com', 'mozilla.com', 'services.mozilla.com', 'atlassian.net', 'example.com']);
  for (const name of [...H.carried.hosts, ...H.carried.suffixes, ...H.hosts, ...H.suffixes]) {
    const labels = name.split('.');
    labels.forEach((_, i) => probes.add(labels.slice(i).join('.')));
    probes.add(`tenant.${name}`);
    probes.add(`x${name}`);
  }
  for (const domain of probes) {
    if (protected112(domain)) assert.equal(protects(domain), true, `${domain} is protected in 1.1.2`);
    if (!generatedNames(domain)) assert.equal(protects(domain), protected112(domain), domain);
  }
  assert.deepEqual([H.carried.hosts.length, H.carried.suffixes.length], [18, 9]);
});

test('matchPage: www.facebook.com/dialog/oauth and x.web.app/__/auth/handler are tier path; www.facebook.com/ is null; accounts.google.com is tier carried', () => {
  assert.equal(tierOf('https://www.facebook.com/dialog/oauth?client_id=1&redirect_uri=https%3A%2F%2Fa.test'), 'path');
  assert.equal(tierOf('https://x.web.app/__/auth/handler?apiKey=k'), 'path');
  assert.equal(tierOf('https://www.facebook.com/'), null);
  assert.equal(tierOf('https://accounts.google.com/o/oauth2/v2/auth?client_id=1'), 'carried');
  assert.deepEqual(JSON.parse(JSON.stringify(L.matchPage('https://github.com/login'))), { tier: 'path' });

  // A rule's regex matches the path too: Facebook's versioned dialog.
  assert.equal(tierOf('https://www.facebook.com/v19.0/dialog/oauth?client_id=1'), 'path');
  assert.equal(tierOf('https://www.facebook.com/v19.0/me'), null);
  // A host rule needs that host; a suffix rule, a host strictly under the suffix.
  assert.equal(tierOf('https://facebook.com.evil.test/dialog/oauth'), null);
  assert.equal(tierOf('https://web.app/__/auth/handler'), null);
  assert.equal(tierOf('https://x.web.app/'), null);
  // Hosts are read as Chrome reads them: in lower case, without a trailing dot.
  assert.equal(tierOf('https://WWW.Facebook.com./dialog/oauth'), 'path');
  // A generated host or suffix, and a carried suffix with its tenants.
  assert.equal(tierOf('https://secure.login.gov/'), 'generated');
  assert.equal(tierOf('https://contoso.b2clogin.com/'), 'generated');
  assert.equal(tierOf('https://acme.okta.com/app/sso'), 'carried');
  // Not a web page, or not a URL.
  for (const url of ['chrome://settings/', 'about:blank', 'file:///C:/login', 'not a url', '', undefined]) {
    assert.equal(tierOf(url), null, String(url));
  }
});

test("a path rule's prefix ends on a boundary: github.com/login, /login/oauth/authorize, /login?return_to=x, /session, /sessions/two-factor, x.web.app/__/auth/handler and Facebook's /login.php are tier path; github.com/loginxyz, www.paypal.com/connected, slack.com/signin-help and www.facebook.com/loginxyz are not", () => {
  for (const url of [
    'https://github.com/login', 'https://github.com/login/oauth/authorize', 'https://github.com/login?return_to=x',
    'https://github.com/session', 'https://github.com/sessions/two-factor', 'https://x.web.app/__/auth/handler',
    'https://www.facebook.com/login.php', 'https://m.facebook.com/login.php?next=x',
    'https://www.facebook.com/login/device-based/regular/login/',
  ]) {
    assert.equal(tierOf(url), 'path', url);
  }
  // Another page that only shares the prefix's letters holds no one back.
  for (const url of [
    'https://github.com/loginxyz', 'https://www.paypal.com/connected', 'https://slack.com/signin-help',
    'https://www.facebook.com/loginxyz', 'https://github.com/login-help', 'https://github.com/login_check',
  ]) {
    assert.equal(tierOf(url), null, url);
  }
  // Every prefix on the list still finds its pages: itself, a page under it, and itself
  // with a query and a fragment.
  for (const rule of H.pathRules) {
    const host = rule.host ?? `tenant.${rule.suffix}`;
    for (const prefix of rule.prefixes) {
      const under = prefix.endsWith('/') ? `${prefix}next` : `${prefix}/next`;
      for (const page of [prefix, under, `${prefix}?q=1#f`]) assert.equal(tierOf(`https://${host}${page}`), 'path', `${host}${page}`);
    }
  }
});

test('isProviderHost follows the manifest exactly: every excluded host or suffix, and nothing else', () => {
  const scripts = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8')).content_scripts;
  assert.equal(scripts.length, 2);
  assert.deepEqual(scripts[1].exclude_matches, scripts[0].exclude_matches);
  // The exclusions as Chrome reads them, by host: https://<host>/* names that host;
  // *://*.<suffix>/* names the suffix and every host under it.
  const excluded = scripts[0].exclude_matches.map((pattern) => {
    const host = /^https:\/\/([a-z0-9.-]+)\/\*$/.exec(pattern);
    const suffix = /^\*:\/\/\*\.([a-z0-9.-]+)\/\*$/.exec(pattern);
    assert.ok(host || suffix, `an unexpected pattern: ${pattern}`);
    return host ? { host: host[1] } : { suffix: suffix[1] };
  });
  const excludedByManifest = (host) => excluded.some((entry) => (
    entry.host !== undefined ? host === entry.host : host === entry.suffix || host.endsWith(`.${entry.suffix}`)
  ));

  // Every excluded host and suffix, and the tenants of each suffix.
  for (const entry of excluded) {
    assert.equal(L.isProviderHost(entry.host ?? entry.suffix), true, entry.host ?? entry.suffix);
    if (entry.suffix !== undefined) assert.equal(L.isProviderHost(`a.b.${entry.suffix}`), true, entry.suffix);
  }
  // Nothing else: each name, its parent, a tenant, a look-alike and a name under another domain.
  const probes = new Set(['google.com', 'www.google.com', 'example.com', 'login.gov', 'id.me', 'web.app']);
  for (const name of [...excluded.map((entry) => entry.host ?? entry.suffix), ...H.pathRules.map((rule) => rule.host ?? rule.suffix)]) {
    for (const probe of [name, name.slice(name.indexOf('.') + 1), `tenant.${name}`, `x${name}`, `${name}.evil.test`]) probes.add(probe);
  }
  for (const probe of probes) assert.equal(L.isProviderHost(probe), excludedByManifest(probe), probe);
  // A host is compared in lower case, as Chrome compares it.
  assert.equal(L.isProviderHost('Accounts.Google.COM'), true);
  for (const nothing of ['', null, undefined]) assert.equal(L.isProviderHost(nothing), false);
});

test('a path rule whose regex does not compile is dropped with one warning; its prefixes still match, and loading never throws', () => {
  const warnings = [];
  const hosts = {
    carried: { hosts: [], suffixes: [] }, hosts: [], suffixes: [],
    pathRules: [
      { host: 'a.test', prefixes: ['/login'], regex: '(oauth' },
      { host: 'b.test', prefixes: [], regex: '^/v\\d+/auth' },
      { suffix: 'c.test', prefixes: ['/__/auth/'], regex: '[z' },
    ],
  };
  const { CookieJarSigninList: list } = loadScripts(['utils/signin-list.js'],
    { URL, CookieJarAuthHosts: hosts, console: { warn: (...args) => warnings.push(args.join(' ')) } }, ['CookieJarSigninList']);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /\(oauth/);
  assert.match(warnings[0], /\[z/);
  assert.doesNotMatch(warnings[0], /v\\d/);
  const tier = (url) => list.matchPage(url)?.tier ?? null;
  assert.equal(tier('https://a.test/login'), 'path');
  assert.equal(tier('https://a.test/(oauth'), null);
  assert.equal(tier('https://b.test/v2/auth'), 'path');
  assert.equal(tier('https://app.c.test/__/auth/handler'), 'path');
  assert.equal(tier('https://app.c.test/z'), null);
});

// Without URL in its context, matchPage would find nothing, silently: its catch would take the
// ReferenceError too. So every test context that loads the module has URL.
test('every test context that loads utils/signin-list.js has URL; loaded as test/policy.test.js and test/status-copy.test.js load it, www.facebook.com/dialog/oauth is tier path', () => {
  const loads = [];
  for (const file of fs.readdirSync(path.join(ROOT, 'test')).filter((name) => name.endsWith('.test.js'))) {
    const source = fs.readFileSync(path.join(ROOT, 'test', file), 'utf8');
    for (const [, list, globals] of source.matchAll(/loadScripts\(\s*\[([^\]]*)\]\s*,\s*\{([^}]*)/g)) {
      const scripts = [...list.matchAll(/'([^']+)'/g)].map((match) => match[1]);
      if (scripts.includes('utils/signin-list.js')) loads.push({ file, scripts, globals });
    }
  }
  for (const { file, globals } of loads) assert.match(globals, /\bURL\b/, `${file} loads utils/signin-list.js without URL`);
  for (const file of ['policy.test.js', 'status-copy.test.js']) {
    const load = loads.find((entry) => entry.file === file);
    assert.ok(load, `${file} loads utils/signin-list.js`);
    const { CookieJarSigninList: list } = loadScripts(load.scripts, { URL }, ['CookieJarSigninList']);
    assert.equal(list.matchPage('https://www.facebook.com/dialog/oauth')?.tier, 'path', file);
  }
});
