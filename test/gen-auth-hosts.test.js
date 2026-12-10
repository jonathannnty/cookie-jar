import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BOT_USER_AGENT, admit, bundledPsl, excludeMatches, generate, isHostname, liveFetchers, main, offlineFetchers,
  parsePsl, renderModule, renderRemovalSummary, renderSummary, serialize, syncManifest,
} from '../scripts/gen-auth-hosts.mjs';
import { ROOT } from './helpers/load.js';

const FIX = path.join(ROOT, 'test/fixtures/auth-gen');
// What --write writes, at these paths under the checkout or under --out.
const LIST_FILES = ['data/auth-hosts.generated.json', 'manifest.json', 'utils/auth-hosts.generated.js'];
const lf = (text) => text.replace(/\r\n/g, '\n');
const read = (file) => lf(fs.readFileSync(file, 'utf8'));
const fixture = (name) => read(path.join(FIX, name));
const fixtureJson = (name) => JSON.parse(fixture(name));
const psl = parsePsl(fixture('psl.dat'));
const realPsl = bundledPsl();
const quiet = { log() {} };
const NONE = new Set();

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-gen-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Every file under a directory, as sorted posix paths.
const filesUnder = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
  .sort();

// The manifest a list gives: the checkout's, with the list's exclude_matches.
const manifestOf = (list) => lf(syncManifest(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'), excludeMatches(list)));

// Fetchers that answer from two maps and record every request.
function stubFetchers({ urls = {}, dns = {} } = {}) {
  const calls = [];
  return {
    calls,
    json: async (url, conditional) => { calls.push({ kind: 'json', url, conditional }); return urls[url] ?? { status: 0 }; },
    head: async (url) => { calls.push({ kind: 'head', url }); return urls[url] ?? { status: 0 }; },
    dns: async (host) => { calls.push({ kind: 'dns', host }); return dns[host] ?? 'ok'; },
  };
}

const dataOf = (providers, carried = { hosts: [], suffixes: [] }) => ({ format: 1, carried, providers });
const run = (options) => generate({
  psl, previous: null, health: null, today: '2026-12-07', fetchers: stubFetchers(), ...options,
});
const fixtureRun = () => run({
  data: fixtureJson('providers.json'),
  fetchers: offlineFetchers(FIX),
  previous: fixtureJson('previous.json'),
  health: fixtureJson('health.json'),
});
const hostsOf = (list) => list.hosts.map((h) => h.host);
const addDays = (date, days) => new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);

// Runs `weeks` weekly runs from `start`, carrying the health file forward. Returns the last result.
async function weekly({ weeks, start, health = null, ...options }) {
  let result = null;
  for (let i = 0; i < weeks; i++) {
    result = await run({ ...options, health, today: addDays(start, 7 * i) });
    health = result.health;
  }
  return result;
}

// A list whose only non-carried host, lost.old.test, comes from the previous file alone.
const LOST = 'lost.old.test';
const previousWithLost = {
  format: 1, carried: { hosts: [], suffixes: [] },
  hosts: [{ host: LOST, providers: ['old'] }], suffixes: [], pathRules: [],
};
const oldProvider = { id: 'old', entityDomains: ['old.test'] };

test('admit: https only; a public suffix or a host outside entityDomains goes to review; product hosts become path rules; suffix-covered hosts are dropped', () => {
  const x = { id: 'x', entityDomains: ['x.test'] };
  assert.deepEqual(admit('https://login.x.test/authorize', x, psl, NONE), { kind: 'host', entry: 'login.x.test' });
  assert.deepEqual(admit('login.x.test', x, psl, NONE), { kind: 'host', entry: 'login.x.test' });
  assert.deepEqual(admit('http://login.x.test/authorize', x, psl, NONE), { kind: 'review', why: 'not https' });
  assert.deepEqual(admit('co.uk', x, realPsl, NONE), { kind: 'review', why: 'public suffix' });
  assert.deepEqual(admit('https://co.test/authorize', x, psl, NONE), { kind: 'review', why: 'public suffix' });
  assert.deepEqual(admit('login.evil.test', x, psl, NONE), { kind: 'review', why: 'outside entity domains' });

  const facebook = {
    id: 'facebook', entityDomains: ['facebook.com'], productHosts: ['www.facebook.com', 'm.facebook.com'],
    pathRules: [{ prefixes: ['/login', '/dialog/oauth'], regex: '^/v\\d+\\.\\d+/dialog/oauth' },
      { hosts: ['m.facebook.com'], prefixes: ['/checkpoint'] }],
  };
  assert.deepEqual(admit('https://www.facebook.com/dialog/oauth/', facebook, realPsl, NONE),
    { kind: 'path', entry: { host: 'www.facebook.com', prefixes: ['/dialog/oauth/'] } });
  // A bare product host takes the data file's prefixes for it, and never a regex.
  assert.deepEqual(admit('www.facebook.com', facebook, realPsl, NONE),
    { kind: 'path', entry: { host: 'www.facebook.com', prefixes: ['/dialog/oauth', '/login'] } });
  assert.deepEqual(admit('m.facebook.com', facebook, realPsl, NONE),
    { kind: 'path', entry: { host: 'm.facebook.com', prefixes: ['/checkpoint', '/dialog/oauth', '/login'] } });
  // A product host is never listed whole.
  assert.deepEqual(admit('https://www.facebook.com/', facebook, realPsl, NONE),
    { kind: 'review', why: 'product host without a path' });
  assert.deepEqual(admit('https://www.facebook.com/a b', facebook, realPsl, NONE),
    { kind: 'review', why: 'unexpected path' });

  const okta = { id: 'okta', entityDomains: ['okta.com'], suffixes: ['okta.com'] };
  assert.deepEqual(admit('acme.okta.com', okta, realPsl, new Set(['okta.com'])),
    { kind: 'dropped', why: 'under suffix okta.com' });
  assert.deepEqual(admit('https://okta.com/login', okta, realPsl, new Set(['okta.com'])),
    { kind: 'dropped', why: 'under suffix okta.com' });

  const firebase = {
    id: 'firebase', entityDomains: ['firebaseapp.com', 'web.app'], hostSuffixes: ['firebaseapp.com', 'web.app'],
    pathRules: [{ prefixes: ['/__/auth/'] }],
  };
  assert.deepEqual(admit('web.app', firebase, realPsl, NONE),
    { kind: 'path', entry: { suffix: 'web.app', prefixes: ['/__/auth/'] } });

  // A suffix entry must be asked for. Only the data file and the seed ask.
  const microsoft = { id: 'microsoft', entityDomains: ['b2clogin.com', 'microsoft.com'] };
  assert.deepEqual(admit('b2clogin.com', microsoft, realPsl, NONE, 'suffix'), { kind: 'suffix', entry: 'b2clogin.com' });
  assert.deepEqual(admit('auth.microsoft.com', microsoft, realPsl, NONE, 'suffix'), { kind: 'suffix', entry: 'auth.microsoft.com' });
  assert.deepEqual(admit('msauth.net', microsoft, realPsl, NONE, 'suffix'), { kind: 'review', why: 'outside entity domains' });
  assert.deepEqual(admit('co.uk', microsoft, realPsl, NONE, 'suffix'), { kind: 'review', why: 'public suffix' });
  assert.deepEqual(admit('t.b2clogin.com', microsoft, realPsl, new Set(['b2clogin.com']), 'suffix'),
    { kind: 'dropped', why: 'under suffix b2clogin.com' });
  // A leading dot asks for nothing: it is no hostname, in any form.
  for (const form of [undefined, 'url', 'host', 'suffix']) {
    assert.deepEqual(admit('.b2clogin.com', microsoft, realPsl, NONE, form), { kind: 'review', why: 'not a hostname' }, String(form));
  }

  // A source says what it may give. A URL field needs a scheme, and a host field takes none.
  assert.deepEqual(admit('https://login.x.test/authorize', x, psl, NONE, 'url'), { kind: 'host', entry: 'login.x.test' });
  assert.deepEqual(admit('login.x.test', x, psl, NONE, 'url'), { kind: 'review', why: 'not https' });
  assert.deepEqual(admit('login.x.test/authorize', x, psl, NONE, 'url'), { kind: 'review', why: 'not https' });
  assert.deepEqual(admit('login.x.test', x, psl, NONE, 'host'), { kind: 'host', entry: 'login.x.test' });
  assert.deepEqual(admit('https://login.x.test/authorize', x, psl, NONE, 'host'), { kind: 'review', why: 'not a hostname' });
  assert.deepEqual(admit('https://login.x.test/authorize', x, psl, NONE, 'suffix'), { kind: 'review', why: 'not a hostname' });
});

test('admit: a bare domain goes to review unless the data file names it in staticHosts; a bare product host stays a path rule', async () => {
  // Listed whole, a big site's bare domain would stop tracker deletion on all of it.
  const linkedin = { id: 'linkedin', entityDomains: ['linkedin.com'] };
  assert.deepEqual(admit('https://linkedin.com/oauth/v2/authorization', linkedin, realPsl, NONE), { kind: 'review', why: 'bare domain' });
  assert.deepEqual(admit('linkedin.com', linkedin, realPsl, NONE, 'host'), { kind: 'review', why: 'bare domain' });
  assert.deepEqual(admit('https://x.test/authorize', { id: 'x', entityDomains: ['x.test'] }, psl, NONE), { kind: 'review', why: 'bare domain' });
  // A host under it is listed as before.
  assert.deepEqual(admit('https://www.linkedin.com/oauth/v2/authorization', linkedin, realPsl, NONE), { kind: 'host', entry: 'www.linkedin.com' });
  // The data file may name one.
  const curated = { ...linkedin, staticHosts: ['linkedin.com'] };
  assert.deepEqual(admit('linkedin.com', curated, realPsl, NONE, 'host'), { kind: 'host', entry: 'linkedin.com' });
  assert.deepEqual(admit('https://linkedin.com/oauth/v2/authorization', curated, realPsl, NONE), { kind: 'host', entry: 'linkedin.com' });
  // A bare product host stays a path rule, and a suffix the data file asks for stays a suffix.
  const github = { id: 'github', entityDomains: ['github.com'], productHosts: ['github.com'], pathRules: [{ prefixes: ['/login'] }] };
  assert.deepEqual(admit('github.com', github, realPsl, NONE), { kind: 'path', entry: { host: 'github.com', prefixes: ['/login'] } });
  assert.deepEqual(admit('https://github.com/login/oauth/authorize', github, realPsl, NONE),
    { kind: 'path', entry: { host: 'github.com', prefixes: ['/login/oauth/authorize'] } });
  assert.deepEqual(admit('b2clogin.com', { id: 'microsoft', entityDomains: ['b2clogin.com'] }, realPsl, NONE, 'suffix'), { kind: 'suffix', entry: 'b2clogin.com' });

  // In a run: a source that names the bare domain lists nothing, and the review says why.
  const discovery = 'https://www.linkedin.com/oauth/.well-known/openid-configuration';
  const fetchers = stubFetchers({
    urls: { [discovery]: { status: 200, body: { authorization_endpoint: 'https://linkedin.com/oauth/v2/authorization', end_session_endpoint: 'https://www.linkedin.com/oauth/v2/logout' } } },
  });
  const { list, summary } = await run({ psl: realPsl, data: dataOf([{ ...linkedin, discovery: [discovery] }]), fetchers });
  assert.deepEqual(hostsOf(list), ['www.linkedin.com']);
  assert.deepEqual(summary.review.map((r) => [r.provider, r.candidate, r.why, r.source]),
    [['linkedin', 'https://linkedin.com/oauth/v2/authorization', 'bare domain', 'discovery']]);
});

test('isHostname: *.evil.test, a.okta.com/*, okta.com:443, a name with a quote, upper case and raw Unicode are refused before anything is written', async () => {
  const refused = ['*.evil.test', 'a.okta.com/*', 'okta.com:443', 'x".alpha.test', 'Login.Alpha.test', 'bücher.test',
    '', 'a', '-a.test', 'a-.test', 'a..test', '.a.test', 'a.test.', 'a b.test', 'a`b.test',
    `${'a'.repeat(64)}.test`, `${'a.'.repeat(127)}test`];
  for (const name of refused) assert.equal(isHostname(name), false, JSON.stringify(name));
  for (const name of ['login.alpha.test', 'xn--bcher-kva.test', 'a-b.c9.test', 'ab', `${'a'.repeat(63)}.test`]) {
    assert.equal(isHostname(name), true, name);
  }
  assert.equal(isHostname(null), false);

  const alpha = { id: 'alpha', entityDomains: ['alpha.test', 'evil.test', 'okta.com'] };
  for (const name of refused) {
    const forms = [name, `.${name}`, ...(name.includes('/') ? [] : [`https://${name}/authorize`])];
    for (const candidate of forms) {
      assert.deepEqual(admit(candidate, alpha, psl, NONE), { kind: 'review', why: 'not a hostname' }, candidate);
    }
    for (const form of ['host', 'suffix']) {
      assert.deepEqual(admit(name, alpha, psl, NONE, form), { kind: 'review', why: 'not a hostname' }, `${form} ${name}`);
    }
  }

  // From every source: the data file, a fetched document, the previous list and the seed.
  const bad = 'x".alpha.test';
  const discovery = 'https://login.alpha.test/.well-known/openid-configuration';
  const { list, removals, health, summary } = await run({
    data: dataOf([{ ...alpha, staticHosts: ['*.evil.test'], suffixes: ['okta.com:443'], discovery: [discovery] }]),
    fetchers: stubFetchers({ urls: { [discovery]: { status: 200, body: { authorization_endpoint: `https://${bad}/authorize` } } } }),
    previous: {
      format: 1, carried: { hosts: [], suffixes: [] },
      hosts: [{ host: 'Login.Alpha.test', providers: ['alpha'] }],
      suffixes: [{ suffix: 'a.okta.com/*', providers: ['alpha'] }],
      pathRules: [{ host: 'bücher.test', prefixes: ['/login'], providers: ['alpha'] }],
    },
    seed: { hosts: [{ host: 'a b.test', providers: ['alpha'] }], suffixes: [{ suffix: '.a`b.test', provider: 'alpha' }], pathRules: [] },
  });
  assert.deepEqual([list.hosts, list.suffixes, list.pathRules, removals], [[], [], [], null]);
  // Not in the health file either: no host, and no last good copy of a refused name.
  assert.deepEqual(health, { format: 1, hosts: {}, sources: { [discovery]: { etag: null, lastModified: null, lastGood: [] } } });
  const fixtureHealth = JSON.stringify((await fixtureRun()).health);
  for (const name of ['*.evil.test', 'a.okta.com/*', 'okta.com:443', 'x\\".alpha.test']) assert.ok(!fixtureHealth.includes(name), name);
  assert.ok(fixtureHealth.includes('login.alpha.test'));
  assert.deepEqual(summary.review.map((r) => [r.candidate, r.why]).sort(), [
    ['*.evil.test', 'not a hostname'], ['.a`b.test', 'not a hostname'],
    ['Login.Alpha.test', 'not a hostname'], ['a b.test', 'not a hostname'], ['a.okta.com/*', 'not a hostname'],
    ['bücher.test', 'not a hostname'], [`https://${bad}/authorize`, 'not a hostname'], ['okta.com:443', 'not a hostname'],
  ]);
  // The summary shows a candidate as inline code, without any backtick of its own.
  assert.match(renderSummary(summary, list), /^- `\.ab\.test`: not a hostname \(alpha, from seed\)$/m);
});

test('only the data file gives path rules a regex; nothing fetched becomes one', async () => {
  const discovery = 'https://www.p.test/.well-known/openid-configuration';
  const p = {
    id: 'p', entityDomains: ['p.test'], productHosts: ['www.p.test'], discovery: [discovery],
    pathRules: [{ prefixes: ['/login'], regex: '^/v\\d+/oauth' }],
  };
  const fetchers = stubFetchers({
    urls: {
      [discovery]: {
        status: 200,
        body: {
          authorization_endpoint: 'https://www.p.test/oauth/(a+)+$',
          end_session_endpoint: 'https://www.p.test/logout',
          regex: '^/fetched', pathRegex: '^/fetched', pathRules: [{ prefixes: ['/x'], regex: '^/fetched' }],
        },
      },
    },
  });
  const previous = {
    format: 1, carried: { hosts: [], suffixes: [] }, hosts: [], suffixes: [],
    pathRules: [{ host: 'www.p.test', prefixes: ['/old'], regex: '^/(a+)+$', providers: ['p'] }],
  };
  const seed = {
    hosts: [], suffixes: [],
    pathRules: [{ provider: 'p', hosts: ['www.p.test'], pathPrefixes: ['/seeded'], pathRegex: '^/seed-regex', source: 'static' }],
  };
  const { list, summary } = await run({ data: dataOf([p]), fetchers, previous, seed });
  assert.deepEqual(list.pathRules, [
    { host: 'www.p.test', prefixes: ['/login', '/logout', '/old', '/seeded'], regex: '^/v\\d+/oauth', providers: ['p'] },
  ]);
  assert.deepEqual(summary.review.map((r) => [r.candidate, r.why]),
    [['https://www.p.test/oauth/(a+)+$', 'unexpected path']]);

  // A regex in the data file must compile, or the run stops.
  await assert.rejects(run({ data: dataOf([{ ...p, pathRules: [{ prefixes: [], regex: '(' }] }]) }), /regex/);
  // The seeded list holds exactly the regexes of the data file.
  const data = JSON.parse(read(path.join(ROOT, 'data/auth-providers.json')));
  const dataRegexes = data.providers.flatMap((provider) => (provider.pathRules || []).map((rule) => rule.regex)).filter(Boolean);
  const listRegexes = JSON.parse(read(path.join(ROOT, 'data/auth-hosts.generated.json'))).pathRules.map((rule) => rule.regex).filter(Boolean);
  assert.deepEqual([...new Set(listRegexes)].sort(), [...new Set(dataRegexes)].sort());
});

test('generate keeps every carried and every previous entry: the list it writes never drops one', async () => {
  const carried = { hosts: ['login.keep.test'], suffixes: ['keep-idp.test'] };
  const previous = {
    format: 1, carried,
    hosts: [{ host: 'old.one.test', providers: ['gone'] }, { host: 'login.keep.test', providers: ['gone'] }],
    suffixes: [{ suffix: 'old-idp.test', providers: ['gone'] }],
    pathRules: [
      { host: 'www.old.test', prefixes: ['/login'], providers: ['gone'] },
      { suffix: 'oldapps.test', prefixes: ['/__/auth/'], providers: ['gone'] },
    ],
  };
  // No provider produces anything, and every host fails DNS.
  const { list, summary } = await run({
    data: dataOf([], carried), previous,
    fetchers: stubFetchers({ dns: { 'old.one.test': 'nxdomain', 'login.keep.test': 'nxdomain' } }),
  });
  assert.deepEqual(list, {
    format: 1, carried,
    // A carried entry is never repeated.
    hosts: [{ host: 'old.one.test', providers: ['gone'] }],
    suffixes: previous.suffixes,
    pathRules: previous.pathRules,
  });
  assert.deepEqual(summary.added, []);
  assert.deepEqual(summary.notProduced.map((item) => item.entry),
    ['old.one.test', '*.old-idp.test', 'www.old.test/login', '*.oldapps.test/__/auth/']);

  const fixtureResult = await fixtureRun();
  for (const host of fixtureJson('previous.json').hosts) assert.ok(hostsOf(fixtureResult.list).includes(host.host), host.host);
  assert.deepEqual(fixtureResult.list.carried, { hosts: ['dead.carried.test', 'login.carried.test'], suffixes: ['carried-idp.test'] });
});

test('an offline run over the fixtures gives expected.json and expected-summary.md, compared with \\r\\n normalised to \\n', async (t) => {
  const { list, summary } = await fixtureRun();
  assert.equal(serialize(list), fixture('expected.json'));
  assert.equal(renderSummary(summary, list), fixture('expected-summary.md'));
  // What the fixtures drop: a tenant under a generated suffix, and one under a carried suffix.
  assert.ok(!serialize(list).includes('tenant.beta-idp.test') && !serialize(list).includes('sso.carried-idp.test'));

  // The same run end to end: --offline alone names every input.
  const out = tmpDir(t);
  const printed = [];
  const code = await main(['--offline', FIX, '--out', out, '--summary', path.join(out, 'summary.md'), '--write'],
    { log: (text) => printed.push(text) });
  assert.equal(code, 0);
  assert.equal(read(path.join(out, 'data/auth-hosts.generated.json')), fixture('expected.json'));
  assert.equal(read(path.join(out, 'summary.md')), fixture('expected-summary.md'));
  assert.equal(lf(printed.join('\n')), fixture('expected-summary.md'));
});

test('M2: 7 weekly DNS failures keep the host; the 8th, with no source listing it, drops it from the removal list and names it in the removal summary; a host any source still lists is never dropped', async () => {
  const options = {
    data: dataOf([oldProvider]), previous: previousWithLost,
    fetchers: stubFetchers({ dns: { [LOST]: 'nxdomain' } }), start: '2026-10-05',
  };
  const seventh = await weekly({ ...options, weeks: 7 });
  assert.equal(seventh.health.hosts[LOST].nx, 7);
  assert.deepEqual([seventh.removals, seventh.summary.proposals, seventh.summary.crossed], [null, [], []]);
  assert.deepEqual(hostsOf(seventh.list), [LOST]);

  const eighth = await run({ ...options, health: seventh.health, today: '2026-11-23' });
  assert.deepEqual(eighth.health.hosts[LOST], { nx: 8, nxWeek: '2026-W48', lastOk: null, proposedAt: '2026-11-23' });
  // The offered list keeps the host. Only the removal list drops it.
  assert.deepEqual(hostsOf(eighth.list), [LOST]);
  assert.deepEqual(eighth.removals, { ...eighth.list, hosts: [] });
  assert.deepEqual(eighth.summary.proposals, [{ host: LOST, nx: 8, lastOk: null }]);
  assert.deepEqual(eighth.summary.crossed, [LOST]);
  assert.equal(renderRemovalSummary(eighth.summary), [
    '# Removed on this branch: 8 or more weekly DNS failures, and no source lists it',
    '',
    `- \`${LOST}\`: 8 weeks of DNS failure, never seen good`,
    '',
  ].join('\n'));

  // The proposal stands in later weeks, but it crosses only once.
  const ninth = await run({ ...options, health: eighth.health, today: '2026-11-30' });
  assert.deepEqual(ninth.summary.proposals, [{ host: LOST, nx: 9, lastOk: null }]);
  assert.deepEqual(ninth.summary.crossed, []);
  assert.equal(ninth.health.hosts[LOST].proposedAt, '2026-11-23');
  assert.deepEqual(hostsOf(ninth.removals), []);

  // A host a source still lists: here the data file's static hosts.
  const listed = await weekly({ ...options, data: dataOf([{ ...oldProvider, staticHosts: [LOST] }]), weeks: 12 });
  assert.equal(listed.health.hosts[LOST].nx, 12);
  assert.deepEqual([listed.removals, listed.summary.proposals, listed.summary.crossed], [null, [], []]);

  // A host whose only source could not be read, with no last good copy, is not known to be unlisted.
  const unread = await weekly({
    ...options, weeks: 12,
    data: dataOf([{ ...oldProvider, discovery: ['https://old.test/.well-known/openid-configuration'] }]),
  });
  assert.equal(unread.health.hosts[LOST].nx, 12);
  assert.deepEqual([unread.removals, unread.summary.proposals], [null, []]);
});

test('NXDOMAIN counts once per ISO week: a second run in the same week adds nothing; ENODATA counts as alive', async () => {
  const options = { data: dataOf([oldProvider]), previous: previousWithLost, fetchers: stubFetchers({ dns: { [LOST]: 'nxdomain' } }) };
  const monday = await run({ ...options, today: '2026-12-07' });
  assert.deepEqual(monday.health.hosts[LOST], { nx: 1, nxWeek: '2026-W50', lastOk: null, proposedAt: null });
  const sunday = await run({ ...options, health: monday.health, today: '2026-12-13' });
  assert.deepEqual(sunday.health.hosts[LOST], monday.health.hosts[LOST]);
  const nextMonday = await run({ ...options, health: sunday.health, today: '2026-12-14' });
  assert.deepEqual(nextMonday.health.hosts[LOST], { nx: 2, nxWeek: '2026-W51', lastOk: null, proposedAt: null });
  // ISO weeks at the turn of the year: 2027-01-03 is still 2026-W53, and 2027-01-04 is 2027-W01.
  const newYear = await run({ ...options, health: { format: 1, hosts: { [LOST]: { nx: 4, nxWeek: '2026-W53', lastOk: null, proposedAt: null } }, sources: {} }, today: '2027-01-03' });
  assert.equal(newYear.health.hosts[LOST].nx, 4);
  const afterNewYear = await run({ ...options, health: newYear.health, today: '2027-01-04' });
  assert.deepEqual([afterNewYear.health.hosts[LOST].nx, afterNewYear.health.hosts[LOST].nxWeek], [5, '2027-W01']);

  const failing = (code) => liveFetchers({ resolve: async () => { throw Object.assign(new Error(code), { code }); } }).dns('a.test');
  assert.equal(await failing('ENODATA'), 'ok');
  assert.equal(await failing('ENOTFOUND'), 'nxdomain');
  assert.equal(await failing('ETIMEOUT'), 'transient');
  assert.equal(await failing('ESERVFAIL'), 'transient');
  assert.equal(await liveFetchers({ resolve: async () => ['192.0.2.1'] }).dns('a.test'), 'ok');

  // In the fixtures id.delta.test answers ENODATA: it is alive.
  const { health } = await fixtureRun();
  assert.deepEqual(health.hosts['id.delta.test'], { nx: 0, nxWeek: null, lastOk: '2026-12-07', proposedAt: null });
});

test('a host that answers again clears its proposal; 8 more failing weeks propose it again', async () => {
  const options = { data: dataOf([oldProvider]), previous: previousWithLost };
  const failing = stubFetchers({ dns: { [LOST]: 'nxdomain' } });
  const proposed = await weekly({ ...options, fetchers: failing, weeks: 8, start: '2026-06-01' });
  assert.deepEqual(proposed.summary.crossed, [LOST]);

  const answered = await run({ ...options, fetchers: stubFetchers(), health: proposed.health, today: '2026-07-27' });
  assert.deepEqual(answered.health.hosts[LOST], { nx: 0, nxWeek: '2026-W30', lastOk: '2026-07-27', proposedAt: null });
  assert.deepEqual([answered.removals, answered.summary.proposals, answered.summary.crossed], [null, [], []]);

  const seventh = await weekly({ ...options, fetchers: failing, weeks: 7, start: '2026-08-03', health: answered.health });
  assert.deepEqual([seventh.removals, seventh.summary.crossed], [null, []]);
  const eighth = await run({ ...options, fetchers: failing, health: seventh.health, today: '2026-09-21' });
  assert.deepEqual(eighth.summary.crossed, [LOST]);
  assert.deepEqual(eighth.summary.proposals, [{ host: LOST, nx: 8, lastOk: '2026-07-27' }]);
  assert.match(renderRemovalSummary(eighth.summary), /^- `lost\.old\.test`: 8 weeks of DNS failure, last good 2026-07-27$/m);
});

test('--removals-out writes the list minus every standing proposal, with its module, manifest and summary; nothing when none stands', async (t) => {
  const out = tmpDir(t);
  const removalsDir = path.join(out, 'removals');
  const crossedFile = path.join(out, 'crossed.json');
  assert.equal(await main(['--offline', FIX, '--out', out, '--removals-out', removalsDir, '--crossed', crossedFile, '--write'], quiet), 0);
  const offered = JSON.parse(read(path.join(out, 'data/auth-hosts.generated.json')));
  const removal = JSON.parse(read(path.join(removalsDir, 'data/auth-hosts.generated.json')));
  assert.deepEqual(hostsOf(offered), ['gone.example.test', 'id.delta.test', 'login.alpha.test']);
  assert.deepEqual(removal, { ...offered, hosts: offered.hosts.filter((h) => h.host !== 'gone.example.test') });
  // Each variant has its own module and manifest: only the offered one still names the host.
  assert.deepEqual(filesUnder(removalsDir), [...LIST_FILES, 'summary.md'].sort());
  assert.equal(read(path.join(removalsDir, 'utils/auth-hosts.generated.js')), renderModule(removal));
  assert.equal(read(path.join(removalsDir, 'manifest.json')), manifestOf(removal));
  assert.equal(read(path.join(out, 'manifest.json')), manifestOf(offered));
  assert.ok(read(path.join(out, 'manifest.json')).includes('"https://gone.example.test/*"'));
  assert.ok(!read(path.join(removalsDir, 'manifest.json')).includes('gone.example.test'));
  assert.ok(!read(path.join(removalsDir, 'utils/auth-hosts.generated.js')).includes('gone.example.test'));
  assert.equal(read(path.join(removalsDir, 'summary.md')), [
    '# Removed on this branch: 8 or more weekly DNS failures, and no source lists it',
    '',
    '- `gone.example.test`: 8 weeks of DNS failure, last good 2026-10-05',
    '',
  ].join('\n'));
  assert.deepEqual(JSON.parse(read(crossedFile)), ['gone.example.test']);

  // The same fixtures without the health file: one failing week, so no proposal stands.
  const offline = path.join(out, 'offline');
  fs.cpSync(FIX, offline, { recursive: true });
  fs.rmSync(path.join(offline, 'health.json'));
  const out2 = path.join(out, 'second');
  const removalsDir2 = path.join(out2, 'removals');
  assert.equal(await main(['--offline', offline, '--out', out2, '--removals-out', removalsDir2, '--crossed', path.join(out2, 'crossed.json'), '--write'], quiet), 0);
  assert.ok(fs.existsSync(path.join(out2, 'data/auth-hosts.generated.json')));
  assert.equal(fs.existsSync(removalsDir2), false);
  assert.deepEqual(JSON.parse(read(path.join(out2, 'crossed.json'))), []);
});

test('a timeout, 403, 429 or 5xx is inconclusive: last good is used, nx does not move, the problem is listed', async () => {
  const url = 'https://login.e.test/.well-known/openid-configuration';
  const canary = 'https://login.e.test/authorize?client_id=x';
  const data = dataOf([{ id: 'e', entityDomains: ['e.test'], discovery: [url], canaries: [canary] }]);
  const stored = { etag: '"v1"', lastModified: 'Mon, 23 Nov 2026 08:00:00 GMT', lastGood: ['https://login.e.test/authorize'] };
  const health = {
    format: 1,
    hosts: { 'login.e.test': { nx: 3, nxWeek: '2026-W47', lastOk: '2026-10-26', proposedAt: null } },
    sources: { [url]: stored },
  };
  const answers = [{ status: 0, error: 'TimeoutError' }, { status: 403 }, { status: 429 }, { status: 500 }, { status: 503 },
    { status: 200 }, { status: 200, body: 'not an object' }];
  for (const answer of answers) {
    // The source, the canary and the DNS lookup are all inconclusive.
    const fetchers = stubFetchers({ urls: { [url]: answer, [canary]: answer }, dns: { 'login.e.test': 'transient' } });
    const result = await run({ data, health, fetchers });
    assert.deepEqual(hostsOf(result.list), ['login.e.test'], JSON.stringify(answer));
    assert.deepEqual(result.health.sources[url], stored);
    assert.deepEqual(result.health.hosts['login.e.test'], health.hosts['login.e.test']);
    assert.equal(result.summary.problems.length, 1);
    assert.deepEqual({ ...result.summary.problems[0], what: null }, { provider: 'e', url, what: null, usedLastGood: true });
  }
  const timedOut = await run({ data, health, fetchers: stubFetchers({ urls: { [url]: answers[0] } }) });
  assert.match(renderSummary(timedOut.summary, timedOut.list),
    /^- e: `https:\/\/login\.e\.test\/\.well-known\/openid-configuration` did not answer \(TimeoutError\); its last good copy was used$/m);

  // A fetcher that throws is a timeout too.
  const throwing = { ...stubFetchers(), json: async () => { throw new Error('socket hang up'); } };
  assert.deepEqual(hostsOf((await run({ data, health, fetchers: throwing })).list), ['login.e.test']);

  // With no last good copy the host is simply not produced; nothing else changes.
  const first = await run({ data, fetchers: stubFetchers({ urls: { [url]: { status: 503 } } }) });
  assert.deepEqual(first.list.hosts, []);
  assert.deepEqual(first.summary.problems, [{ provider: 'e', url, what: 'answered 503', usedLastGood: false }]);
  assert.deepEqual(first.health.sources, {});

  // A canary reports only an endpoint that is gone: 404, 410 or a name that does not resolve.
  for (const [answer, what] of [[{ status: 404 }, 'answered 404'], [{ status: 410 }, 'answered 410'], [{ status: 0, error: 'ENOTFOUND' }, 'did not answer (ENOTFOUND)']]) {
    const good = { status: 200, body: { authorization_endpoint: 'https://login.e.test/authorize' } };
    const result = await run({ data, fetchers: stubFetchers({ urls: { [url]: good, [canary]: answer } }) });
    assert.deepEqual(result.summary.problems, [{ provider: 'e', url: canary, what: `${what}: the endpoint may have moved`, usedLastGood: false }]);
    assert.deepEqual(hostsOf(result.list), ['login.e.test']);
  }
});

test('a carried host that fails DNS is listed under "Carried-over hosts that fail DNS (kept)" and never proposed', async () => {
  const carried = { hosts: ['dead.keep.test', 'login.keep.test'], suffixes: [] };
  const result = await weekly({
    data: dataOf([], carried), weeks: 12, start: '2026-09-07',
    fetchers: stubFetchers({ dns: { 'dead.keep.test': 'nxdomain' } }),
  });
  assert.equal(result.health.hosts['dead.keep.test'].nx, 12);
  assert.equal(result.health.hosts['dead.keep.test'].proposedAt, null);
  assert.deepEqual(result.summary.carriedNx, [{ host: 'dead.keep.test', nx: 12 }]);
  assert.deepEqual([result.removals, result.summary.proposals, result.summary.crossed], [null, [], []]);
  assert.deepEqual(result.list.carried, carried);
  assert.match(renderSummary(result.summary, result.list),
    /## Carried-over hosts that fail DNS \(kept\): 1\n\n- `dead\.keep\.test`: 12 weeks of DNS failure\n/);

  const fixtureResult = await fixtureRun();
  assert.deepEqual(fixtureResult.summary.carriedNx, [{ host: 'dead.carried.test', nx: 1 }]);
  assert.ok(!hostsOf(fixtureResult.removals).includes('gone.example.test'));
  assert.deepEqual(fixtureResult.removals.carried, fixtureResult.list.carried);
});

test('requests send the stored ETag and Last-Modified; a 304 reuses lastGood', async () => {
  const url = 'https://login.e.test/.well-known/openid-configuration';
  const data = dataOf([{ id: 'e', entityDomains: ['e.test'], discovery: [url] }]);
  const stored = { etag: '"v1"', lastModified: 'Mon, 23 Nov 2026 08:00:00 GMT', lastGood: ['https://login.e.test/authorize'] };
  const health = { format: 1, hosts: {}, sources: { [url]: stored } };

  const unchanged = stubFetchers({ urls: { [url]: { status: 304 } } });
  const reused = await run({ data, health, fetchers: unchanged });
  assert.deepEqual(unchanged.calls.filter((c) => c.kind === 'json'),
    [{ kind: 'json', url, conditional: { etag: '"v1"', lastModified: 'Mon, 23 Nov 2026 08:00:00 GMT' } }]);
  assert.deepEqual(hostsOf(reused.list), ['login.e.test']);
  assert.deepEqual(reused.summary.problems, []);
  assert.deepEqual(reused.health.sources[url], stored);

  // A fresh answer replaces the stored copy and its validators.
  const changed = stubFetchers({ urls: { [url]: { status: 200, etag: '"v2"', body: { issuer: 'https://login.other.test', authorization_endpoint: 'https://signin.e.test/authorize' } } } });
  const fresh = await run({ data, health, fetchers: changed });
  assert.deepEqual(hostsOf(fresh.list), ['signin.e.test']);
  // An issuer on another site than its discovery document is reported, not blocked.
  assert.deepEqual(fresh.summary.review, [{ provider: 'e', candidate: 'https://login.other.test', why: 'issuer differs from the discovery host', source: 'discovery' }]);
  assert.deepEqual(fresh.health.sources[url], { etag: '"v2"', lastModified: null, lastGood: ['https://signin.e.test/authorize'] });

  // With nothing stored, the request is unconditional.
  const first = stubFetchers({ urls: { [url]: { status: 200, body: {} } } });
  await run({ data, fetchers: first });
  assert.deepEqual(first.calls.find((c) => c.kind === 'json').conditional, {});

  // The live fetcher turns them into request headers, and reads the answer's validators.
  const requests = [];
  const fetch = async (requested, init) => {
    requests.push({ requested, init });
    return { status: 200, headers: new Headers({ ETag: '"v3"', 'Last-Modified': 'Tue, 01 Dec 2026 08:00:00 GMT' }), json: async () => ({ ok: true }) };
  };
  const live = liveFetchers({ fetch });
  assert.deepEqual(await live.json(url, { etag: '"v1"', lastModified: 'Mon, 23 Nov 2026 08:00:00 GMT' }),
    { status: 200, body: { ok: true }, etag: '"v3"', lastModified: 'Tue, 01 Dec 2026 08:00:00 GMT' });
  assert.equal(requests[0].init.headers['If-None-Match'], '"v1"');
  assert.equal(requests[0].init.headers['If-Modified-Since'], 'Mon, 23 Nov 2026 08:00:00 GMT');
  await live.json(url, {});
  assert.ok(!('If-None-Match' in requests[1].init.headers) && !('If-Modified-Since' in requests[1].init.headers));
});

test('Microsoft endpoint sets are read by id only: a CDN suffix from another set never enters the list', async () => {
  const microsoft = {
    id: 'microsoft', entityDomains: ['micro.test', 'cdn-micro.test'],
    // Set ids are numbered per instance: 13 is a CDN set in Worldwide and a sign-in set in China.
    m365: { instances: ['Worldwide', 'China'], endpointSetIds: { Worldwide: [56, 97], China: [13, 17] } },
  };
  const url = (instance) => `https://endpoints.office.com/endpoints/${instance}?clientrequestid=a909577e-1bfa-4dfd-9213-9c26ebd2b2eb`;
  const fetchers = stubFetchers({
    urls: {
      [url('Worldwide')]: {
        status: 200,
        body: [
          { id: 56, urls: ['login.micro.test', '*.auth.micro.test'] },
          { id: 97, urls: ['account.micro.test'] },
          // Another set, even one whose names say "login" and "auth".
          { id: 47, urls: ['*.cdn-micro.test', 'login.cdn-micro.test', 'auth.micro.test'] },
          { id: 13, urls: ['static.cdn-micro.test', 'worldwide13.micro.test'] },
          { id: 96, ips: ['192.0.2.0/24'] },
        ],
      },
      [url('China')]: {
        status: 200,
        body: [
          { id: 13, urls: ['login.china.micro.test'] },
          { id: 17, urls: ['login.partner.micro.test'] },
          // Worldwide's ids mean other sets here.
          { id: 56, urls: ['china56.micro.test', 'img.cdn-micro.test'] },
          { id: 97, urls: ['china97.micro.test'] },
        ],
      },
    },
  });
  const { list, summary, health } = await run({ data: dataOf([microsoft]), fetchers });
  assert.deepEqual(hostsOf(list), ['account.micro.test', 'login.china.micro.test', 'login.micro.test', 'login.partner.micro.test']);
  assert.deepEqual(list.suffixes, []);
  for (const name of ['cdn-micro', 'worldwide13', 'china56', 'china97']) assert.ok(!JSON.stringify([list, summary, health]).includes(name), name);
  // A fetched wildcard is never a suffix: it waits for the owner.
  assert.deepEqual(summary.review, [{ provider: 'microsoft', candidate: '*.auth.micro.test', why: 'not a hostname', source: 'm365:Worldwide' }]);

  const fixtureResult = await fixtureRun();
  assert.ok(!JSON.stringify([fixtureResult.list, fixtureResult.summary]).includes('cdn.alpha.test'));

  // The data file must give every instance its own ids, as integers. The old array form is refused.
  const withIds = (m365) => run({ data: dataOf([{ ...microsoft, m365 }]) });
  await assert.rejects(withIds({ instances: ['Worldwide', 'China'], endpointSetIds: [56, 97, 116] }), /data file: provider microsoft .*endpointSetIds/);
  await assert.rejects(withIds({ instances: ['Worldwide', 'China'], endpointSetIds: { Worldwide: [56] } }), /data file: provider microsoft .*China/);
  await assert.rejects(withIds({ instances: ['Worldwide'], endpointSetIds: { Worldwide: [] } }), /data file: provider microsoft .*Worldwide/);
  await assert.rejects(withIds({ instances: ['Worldwide'], endpointSetIds: { Worldwide: ['56'] } }), /data file: provider microsoft .*Worldwide/);
  await assert.rejects(withIds({ instances: ['Worldwide'], endpointSetIds: { Worldwide: [56.5] } }), /data file: provider microsoft .*Worldwide/);
  await assert.rejects(withIds({ instances: ['Worldwide'], endpointSetIds: { Worldwide: 56 } }), /data file: provider microsoft .*Worldwide/);
  await assert.rejects(withIds({ instances: ['Worldwide'] }), /data file: provider microsoft .*endpointSetIds/);
});

test('a fetched name with a leading dot, or a URL field without a scheme, goes to review: nothing fetched becomes a suffix, and no such config file is fetched', async () => {
  const discovery = 'https://www.facebook.test/.well-known/openid-configuration';
  const wellKnown = 'https://facebook.test/.well-known/web-identity';
  const config = 'https://id.facebook.test/fedcm.json';
  const endpoints = 'https://endpoints.office.com/endpoints/Worldwide?clientrequestid=a909577e-1bfa-4dfd-9213-9c26ebd2b2eb';
  const facebook = {
    id: 'facebook', entityDomains: ['facebook.test'], productHosts: ['www.facebook.test'], pathRules: [{ prefixes: ['/login'] }],
    discovery: [discovery], fedcm: ['facebook.test'],
  };
  const microsoft = { id: 'microsoft', entityDomains: ['microsoft.test'], m365: { instances: ['Worldwide'], endpointSetIds: { Worldwide: [56] } } };
  const fetchers = stubFetchers({
    urls: {
      [discovery]: { status: 200, body: { authorization_endpoint: '.facebook.test', end_session_endpoint: 'login.facebook.test/logout', check_session_iframe: 'login.facebook.test' } },
      [wellKnown]: { status: 200, body: { provider_urls: ['id.facebook.test', '.facebook.test', 'id.facebook.test/fedcm.json', config] } },
      [config]: { status: 200, body: { login_url: '.facebook.test' } },
      [endpoints]: { status: 200, body: [{ id: 56, urls: ['.microsoft.test', 'https://login.microsoft.test/authorize', 'login.microsoft.test'] }] },
    },
  });
  const { list, summary, health } = await run({ data: dataOf([facebook, microsoft]), fetchers });
  assert.deepEqual(list.suffixes, []);
  assert.deepEqual(hostsOf(list), ['login.microsoft.test']);
  assert.deepEqual(list.pathRules, [{ host: 'www.facebook.test', prefixes: ['/login'], providers: ['facebook'] }]);
  assert.deepEqual(summary.added.map((item) => item.entry), ['login.microsoft.test', 'www.facebook.test/login']);
  // Only the one https config file inside the entity domains was fetched.
  assert.deepEqual(fetchers.calls.filter((c) => c.kind === 'json').map((c) => c.url), [discovery, wellKnown, config, endpoints]);
  assert.deepEqual(summary.problems, []);
  assert.deepEqual(summary.review.map((r) => [r.provider, r.candidate, r.why, r.source]), [
    ['facebook', '.facebook.test', 'not a hostname', 'discovery'],
    ['facebook', '.facebook.test', 'not a hostname', 'fedcm'],
    ['facebook', '.facebook.test', 'not a hostname', 'fedcm:provider_urls'],
    ['facebook', 'id.facebook.test', 'not https', 'fedcm:provider_urls'],
    ['facebook', 'id.facebook.test/fedcm.json', 'not https', 'fedcm:provider_urls'],
    ['facebook', 'login.facebook.test', 'not https', 'discovery'],
    ['facebook', 'login.facebook.test/logout', 'not https', 'discovery'],
    ['microsoft', '.microsoft.test', 'not a hostname', 'm365:Worldwide'],
    ['microsoft', 'https://login.microsoft.test/authorize', 'not a hostname', 'm365:Worldwide'],
  ]);
  assert.deepEqual(Object.keys(health.hosts), ['login.microsoft.test']);
});

test('the health file keeps only candidates whose host is a hostname: at most 200 per source, each at most 2,048 characters', async () => {
  const discovery = 'https://login.e.test/.well-known/openid-configuration';
  const endpoints = 'https://endpoints.office.com/endpoints/Worldwide?clientrequestid=a909577e-1bfa-4dfd-9213-9c26ebd2b2eb';
  const e = { id: 'e', entityDomains: ['e.test'], discovery: [discovery], m365: { instances: ['Worldwide'], endpointSetIds: { Worldwide: [56] } } };
  const names = Array.from({ length: 250 }, (_, i) => `h${String(i).padStart(3, '0')}.e.test`);
  const longest = `https://login.e.test/${'a'.repeat(2048 - 'https://login.e.test/'.length)}`;
  const tooLong = `${longest}a`;
  const refused = ['*.evil.test', 'x".e.test', 'E.test', 'e.test:443'];
  const fresh = await run({
    data: dataOf([e]),
    fetchers: stubFetchers({
      urls: {
        [discovery]: { status: 200, body: { authorization_endpoint: longest, end_session_endpoint: tooLong, check_session_iframe: 'https://x".e.test/session' } },
        [endpoints]: { status: 200, body: [{ id: 56, urls: [...refused, 'co.test', ...names] }] },
      },
    }),
  });
  assert.equal(longest.length, 2048);
  assert.deepEqual(fresh.health.sources[discovery].lastGood, [longest]);
  // The first 200 names are read; the refused ones among them are not stored.
  assert.deepEqual(fresh.health.sources[endpoints].lastGood, ['co.test', ...names.slice(0, 195)]);
  assert.deepEqual(hostsOf(fresh.list), [...names.slice(0, 195), 'login.e.test']);
  assert.deepEqual(fresh.summary.problems, [{ provider: 'e', url: endpoints, what: 'listed 255 names: only the first 200 were read', usedLastGood: false }]);
  // Refused candidates are still shown for review, a long one cut short.
  assert.deepEqual(fresh.summary.review.map((r) => [r.candidate, r.why]), [
    ['*.evil.test', 'not a hostname'], ['E.test', 'not a hostname'], ['co.test', 'public suffix'], ['e.test:443', 'not a hostname'],
    [`${tooLong.slice(0, 80)}...`, 'too long'], ['https://x".e.test/session', 'not a hostname'], ['x".e.test', 'not a hostname'],
  ]);
  const written = serialize(fresh.health);
  for (const name of [...refused, 'x\\".e.test', tooLong]) assert.ok(!written.includes(name), name.slice(0, 40));

  // A stored copy is held to the same rules when it is read back.
  const stored = {
    format: 1, hosts: {},
    sources: { [endpoints]: { etag: '"v1"', lastModified: null, lastGood: [...refused, 7, ...names, ...names.map((name) => `second.${name}`)] } },
  };
  const reused = await run({ data: dataOf([{ ...e, discovery: [] }]), health: stored, fetchers: stubFetchers({ urls: { [endpoints]: { status: 304 } } }) });
  assert.deepEqual(reused.health.sources[endpoints], { etag: '"v1"', lastModified: null, lastGood: names.slice(0, 200) });
  assert.deepEqual(hostsOf(reused.list), names.slice(0, 200));
});

test('a static host that fails DNS is listed under "Curated hosts that fail DNS (kept)" and never proposed', async () => {
  const carried = { hosts: ['dead.keep.test'], suffixes: [] };
  const old = { ...oldProvider, entityDomains: ['old.test', 'keep.test'], staticHosts: [LOST, 'fine.old.test', 'dead.keep.test'] };
  const result = await weekly({
    data: dataOf([old], carried), previous: previousWithLost, weeks: 12, start: '2026-09-07',
    fetchers: stubFetchers({ dns: { [LOST]: 'nxdomain', 'dead.keep.test': 'nxdomain' } }),
  });
  assert.equal(result.health.hosts[LOST].nx, 12);
  assert.equal(result.health.hosts[LOST].proposedAt, null);
  assert.deepEqual([result.removals, result.summary.proposals, result.summary.crossed], [null, [], []]);
  assert.deepEqual(hostsOf(result.list), ['fine.old.test', LOST]);
  // A carried host is reported once, as carried.
  assert.deepEqual(result.summary.curatedNx, [{ host: LOST, nx: 12 }]);
  assert.deepEqual(result.summary.carriedNx, [{ host: 'dead.keep.test', nx: 12 }]);
  assert.match(renderSummary(result.summary, result.list),
    /## Curated hosts that fail DNS \(kept\): 1\n\n- `lost\.old\.test`: 12 weeks of DNS failure\n$/);

  // One failing week is enough for a line. A host from a fetched source is not curated.
  const url = 'https://old.test/.well-known/openid-configuration';
  const first = await run({
    data: dataOf([{ ...oldProvider, staticHosts: [LOST], discovery: [url] }]),
    fetchers: stubFetchers({
      urls: { [url]: { status: 200, body: { authorization_endpoint: 'https://login.old.test/authorize' } } },
      dns: { [LOST]: 'nxdomain', 'login.old.test': 'nxdomain' },
    }),
  });
  assert.deepEqual(first.summary.curatedNx, [{ host: LOST, nx: 1 }]);
  assert.deepEqual((await fixtureRun()).summary.curatedNx, []);
});

test('the size cap (400 hosts, 100 suffixes, 100 path rules) stops the run with exit code 2 and writes nothing', async (t) => {
  const names = (count, tail) => Array.from({ length: count }, (_, i) => `h${i}.${tail}`);
  const big = (count) => ({ id: 'big', entityDomains: ['big.test'], staticHosts: names(count, 'big.test') });
  assert.equal((await run({ data: dataOf([big(400)]) })).list.hosts.length, 400);
  await assert.rejects(run({ data: dataOf([big(401)]) }), { code: 'SIZE_CAP', message: /401 hosts/ });

  const tenants = (count) => ({ id: 'tenants', entityDomains: ['big.test'], suffixes: names(count, 'big.test') });
  assert.equal((await run({ data: dataOf([tenants(100)]) })).list.suffixes.length, 100);
  await assert.rejects(run({ data: dataOf([tenants(101)]) }), { code: 'SIZE_CAP', message: /101 suffixes/ });

  const products = (count) => ({ id: 'products', entityDomains: ['big.test'], productHosts: names(count, 'big.test'), pathRules: [{ prefixes: ['/login'] }] });
  assert.equal((await run({ data: dataOf([products(100)]) })).list.pathRules.length, 100);
  await assert.rejects(run({ data: dataOf([products(101)]) }), { code: 'SIZE_CAP', message: /101 path rules/ });

  // Carried entries do not count.
  const carried = { hosts: names(30, 'keep.test'), suffixes: [] };
  assert.equal((await run({ data: dataOf([big(400)], carried) })).list.hosts.length, 400);

  // From the command line: exit code 2, and no file at all.
  const dir = tmpDir(t);
  const offline = path.join(dir, 'offline');
  fs.mkdirSync(offline);
  fs.writeFileSync(path.join(offline, 'providers.json'), JSON.stringify(dataOf([big(401)])));
  const out = path.join(dir, 'out');
  const printed = [];
  const code = await main(['--offline', offline, '--out', out, '--write',
    '--summary', path.join(out, 'summary.md'), '--health-out', path.join(out, 'auth-health.json'),
    '--crossed', path.join(out, 'crossed.json'), '--removals-out', path.join(out, 'removals')],
  { log: (text) => printed.push(text) });
  assert.equal(code, 2);
  assert.equal(fs.existsSync(out), false);
  assert.match(printed.join('\n'), /401 hosts/);
});

test('two runs over the same inputs write byte-identical files, with LF line endings', async (t) => {
  const dir = tmpDir(t);
  const files = ['data/auth-hosts.generated.json', 'summary.md', 'auth-health.json', 'crossed.json',
    'removals/data/auth-hosts.generated.json', 'removals/summary.md',
    'utils/auth-hosts.generated.js', 'removals/utils/auth-hosts.generated.js'];
  const runInto = async (name) => {
    const out = path.join(dir, name);
    const code = await main(['--offline', FIX, '--out', out, '--write',
      '--summary', path.join(out, 'summary.md'), '--health-out', path.join(out, 'auth-health.json'),
      '--crossed', path.join(out, 'crossed.json'), '--removals-out', path.join(out, 'removals')], quiet);
    assert.equal(code, 0);
    return files.map((file) => fs.readFileSync(path.join(out, file)));
  };
  const [first, second] = [await runInto('first'), await runInto('second')];
  files.forEach((file, i) => {
    assert.ok(first[i].length > 0, file);
    assert.ok(first[i].equals(second[i]), file);
    assert.ok(!first[i].includes('\r'), `${file} has a carriage return`);
    assert.ok(first[i].toString('utf8').endsWith('\n'), `${file} ends with a newline`);
  });
  // No timestamp: the list is the same on any day. Only the health file knows the date.
  assert.ok(!first[0].includes('2026-12-07'));
  const health = JSON.parse(first[2].toString('utf8'));
  assert.deepEqual(health.hosts['gone.example.test'], { nx: 8, nxWeek: '2026-W50', lastOk: '2026-10-05', proposedAt: '2026-12-07' });
  assert.deepEqual(Object.keys(health.hosts), [...Object.keys(health.hosts)].sort());
  assert.deepEqual(health.sources['https://login.alpha.test/.well-known/openid-configuration'],
    { etag: '"alpha-1"', lastModified: null, lastGood: ['https://login.alpha.test/authorize', 'http://login.alpha.test/authorize'] });
});

test('only URLs named in the data file are fetched, with the bot User-Agent and a 15 s timeout', async () => {
  const data = JSON.parse(read(path.join(ROOT, 'data/auth-providers.json')));
  // The data file itself: 1.1.2's 18 hosts and 9 suffixes, and the prototype's providers without its demo entry.
  assert.deepEqual([data.format, data.carried.hosts.length, data.carried.suffixes.length, data.providers.length], [1, 18, 9, 27]);
  assert.ok(data.carried.suffixes.every((suffix) => isHostname(suffix)));
  assert.ok(!data.providers.some((provider) => provider.id === 'legacy-dead-entries-for-health-demo'));
  assert.deepEqual(data.providers.find((provider) => provider.id === 'microsoft').m365,
    { instances: ['Worldwide', 'USGovGCCHigh', 'China'], endpointSetIds: { Worldwide: [56, 97, 116], USGovGCCHigh: [13, 14], China: [13, 17] } });

  const named = new Set(data.providers.flatMap((provider) => [
    ...(provider.discovery || []),
    ...(provider.canaries || []),
    ...(provider.fedcm || []).map((domain) => `https://${domain}/.well-known/web-identity`),
    ...(provider.m365?.instances || []).map((instance) => `https://endpoints.office.com/endpoints/${instance}?clientrequestid=a909577e-1bfa-4dfd-9213-9c26ebd2b2eb`),
  ]));
  const silent = stubFetchers();
  const unanswered = await run({ data, psl: realPsl, fetchers: silent });
  const asked = silent.calls.filter((c) => c.kind !== 'dns').map((c) => c.url);
  assert.equal(asked.length, named.size);
  assert.deepEqual([...new Set(asked)].sort(), [...named].sort());
  for (const url of named) assert.match(url, /^https:\/\//);
  // DNS is asked only about listed hosts: never a tenant under a suffix, never a product host.
  const lookedUp = silent.calls.filter((c) => c.kind === 'dns').map((c) => c.host).sort();
  assert.deepEqual(lookedUp, [...data.carried.hosts, ...hostsOf(unanswered.list)].sort());

  // A FedCM file names its config file. It is read only inside the provider's entity domains, over https.
  const wellKnown = 'https://delta.test/.well-known/web-identity';
  const delta = { id: 'delta', entityDomains: ['delta.test'], fedcm: ['delta.test'] };
  const fedcm = stubFetchers({
    urls: {
      [wellKnown]: { status: 200, body: { provider_urls: ['https://id.evil.test/fedcm.json', 'http://id.delta.test/fedcm.json', 'https://id.delta.test/fedcm.json'] } },
      'https://id.delta.test/fedcm.json': { status: 200, body: { login_url: 'https://id.delta.test/signin' } },
    },
  });
  const result = await run({ data: dataOf([delta]), fetchers: fedcm });
  assert.deepEqual(fedcm.calls.filter((c) => c.kind === 'json').map((c) => c.url), [wellKnown, 'https://id.delta.test/fedcm.json']);
  assert.deepEqual(hostsOf(result.list), ['id.delta.test']);
  assert.deepEqual(result.summary.review, [
    { provider: 'delta', candidate: 'http://id.delta.test/fedcm.json', why: 'not https', source: 'fedcm:provider_urls' },
    { provider: 'delta', candidate: 'https://id.evil.test/fedcm.json', why: 'outside entity domains', source: 'fedcm:provider_urls' },
  ]);

  // The live fetchers: the bot's User-Agent, a 15 s timeout, and no redirect followed for a canary.
  assert.equal(BOT_USER_AGENT, 'CookieJar-auth-list-bot (+https://github.com/jonathannnty/cookie-jar)');
  const requests = [];
  const timeouts = [];
  const live = liveFetchers({
    fetch: async (url, init) => { requests.push({ url, init }); return { status: 302, headers: new Headers(), json: async () => { throw new Error('no body'); } }; },
    timeout: (ms) => { timeouts.push(ms); return AbortSignal.abort(); },
  });
  assert.deepEqual(await live.json('https://a.test/x.json', {}), { status: 302, etag: null, lastModified: null });
  assert.deepEqual(await live.head('https://a.test/authorize'), { status: 302 });
  assert.deepEqual(requests.map((r) => r.url), ['https://a.test/x.json', 'https://a.test/authorize']);
  for (const request of requests) {
    assert.equal(request.init.headers['User-Agent'], BOT_USER_AGENT);
    assert.ok(request.init.signal instanceof AbortSignal);
  }
  assert.deepEqual(timeouts, [15000, 15000]);
  assert.equal(requests[1].init.redirect, 'manual');
  // A request that fails resolves as "did not answer": it never throws.
  const failing = liveFetchers({ fetch: async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }); } });
  assert.deepEqual(await failing.json('https://a.test/x.json', {}), { status: 0, error: 'ENOTFOUND' });
  assert.deepEqual(await failing.head('https://a.test/authorize'), { status: 0, error: 'ENOTFOUND' });
});

test('--out writes the three files under the directory and nothing in place', async (t) => {
  const inPlace = () => LIST_FILES.map((file) => {
    const at = path.join(ROOT, file);
    return fs.existsSync(at) ? fs.readFileSync(at) : null;
  });
  const before = inPlace();
  const out = tmpDir(t);

  // Without --write: the summary is printed and nothing is written.
  const printed = [];
  assert.equal(await main(['--offline', FIX, '--out', out, '--summary', path.join(out, 'summary.md'),
    '--health-out', path.join(out, 'auth-health.json'), '--crossed', path.join(out, 'crossed.json'),
    '--removals-out', path.join(out, 'removals')], { log: (text) => printed.push(text) }), 0);
  assert.deepEqual(fs.readdirSync(out), []);
  assert.equal(lf(printed.join('\n')), fixture('expected-summary.md'));

  assert.equal(await main(['--offline', FIX, '--out', out, '--write'], quiet), 0);
  assert.deepEqual(filesUnder(out), LIST_FILES);
  const list = fixtureJson('expected.json');
  assert.equal(read(path.join(out, 'data/auth-hosts.generated.json')), fixture('expected.json'));
  assert.equal(read(path.join(out, 'utils/auth-hosts.generated.js')), renderModule(list));
  assert.equal(read(path.join(out, 'manifest.json')), manifestOf(list));
  assert.ok(read(path.join(out, 'manifest.json')).includes('"https://login.alpha.test/*"'));

  assert.deepEqual(inPlace(), before);

  // A run needs exactly one mode, and never guesses "live".
  await assert.rejects(main(['--out', out, '--write'], quiet), /--live, --offline <dir> or --seed <file>/);
  await assert.rejects(main(['--offline', FIX, '--live'], quiet), /--live, --offline <dir> or --seed <file>/);
  await assert.rejects(main(['--offline', FIX, '--nonsense'], quiet), /--nonsense/);
});
