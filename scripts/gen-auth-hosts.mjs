// Generates the sign-in provider list (data/auth-hosts.generated.json) from the curated
// data file (data/auth-providers.json) and the sources it names. It keeps the extension's
// copies in step with the list: the module the service worker loads
// (utils/auth-hosts.generated.js), and both content scripts' exclude_matches in manifest.json.
//
//   node scripts/gen-auth-hosts.mjs [--live | --offline <dir> | --seed <prototype.json>]
//     [--psl <file>] [--previous <file>] [--health <file>] [--health-out <file>]
//     [--summary <file>] [--crossed <file>] [--removals-out <dir>] [--out <dir>] [--write]
//   node scripts/gen-auth-hosts.mjs --render | --check
//
// Without --write it prints the summary and writes nothing. With it, it writes the list, the
// module and the manifest in place, or under --out <dir> at the same paths. It exits 0, or 2
// when the size cap is passed (nothing is written). Only the weekly job runs it with --live.
//
// --render rewrites the module and the manifest from the committed list. --check exits 1
// when either is not in step with it, and 0 when both are.
//
// It never removes an entry: every carried and every previous entry stays in the list. A
// host that fails DNS for 8 ISO weeks, and that no source lists, is only left out of the
// removal list (--removals-out), which waits for the owner.
import fs from 'node:fs';
import path from 'node:path';
import { promises as dnsPromises } from 'node:dns';
import { fileURLToPath } from 'node:url';
import { parse as tldtsParse } from 'tldts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_FILE = 'data/auth-providers.json';
const LIST_FILE = 'data/auth-hosts.generated.json';
const MODULE_FILE = 'utils/auth-hosts.generated.js';
const MANIFEST_FILE = 'manifest.json';

export const BOT_USER_AGENT = 'CookieJar-auth-list-bot (+https://github.com/jonathannnty/cookie-jar)';
const TIMEOUT_MS = 15000;
const REMOVAL_WEEKS = 8;
const CAPS = { hosts: 400, suffixes: 100, pathRules: 100 };
const CAP_NAMES = { hosts: 'hosts', suffixes: 'suffixes', pathRules: 'path rules' };
const MAX_FEDCM_CONFIGS = 5;
// What one source may give in a run, and what the health file keeps of it.
const MAX_CANDIDATES = 200;
const MAX_CANDIDATE_LENGTH = 2048;
// Microsoft's endpoint service wants one GUID per client. A fixed one keeps the URL, and
// so the stored ETag and last good copy, the same from week to week.
const M365_CLIENT_ID = 'a909577e-1bfa-4dfd-9213-9c26ebd2b2eb';
const m365Url = (instance) => `https://endpoints.office.com/endpoints/${instance}?clientrequestid=${M365_CLIENT_ID}`;

const isString = (value) => typeof value === 'string';
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const strings = (value) => (Array.isArray(value) ? value.filter(isString) : []);
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (values) => [...values].sort(byCodeUnit);
const lf = (text) => text.replace(/\r\n/g, '\n');

// ── Names ───────────────────────────────────────────────────────────────────

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
// What a path prefix may hold: unreserved characters, "%" and "/".
const PATH = /^\/[A-Za-z0-9._~%/-]*$/;

// True only for a lowercase hostname. Other characters must arrive in punycode (xn--).
export function isHostname(text) {
  if (!isString(text) || text.length < 2 || text.length > 253) return false;
  return text.split('.').every((label) => LABEL.test(label));
}

// A small Public Suffix List reader: exact, wildcard and exception rules.
export function parsePsl(text) {
  const rules = new Set();
  const wildcards = new Set();
  const exceptions = new Set();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('//')) continue;
    if (line.startsWith('!')) exceptions.add(line.slice(1));
    else if (line.startsWith('*.')) wildcards.add(line.slice(2));
    else rules.add(line);
  }
  function publicSuffix(host) {
    const labels = host.split('.');
    for (let i = 0; i < labels.length; i++) {
      const candidate = labels.slice(i).join('.');
      if (exceptions.has(candidate)) return labels.slice(i + 1).join('.');
      if (rules.has(candidate)) return candidate;
      if (i + 1 < labels.length && wildcards.has(labels.slice(i + 1).join('.'))) return candidate;
    }
    return labels[labels.length - 1];
  }
  return {
    isPublicSuffix: (host) => publicSuffix(host) === host,
    registrable(host) {
      const suffix = publicSuffix(host);
      if (host === suffix) return null;
      const rest = host.slice(0, host.length - suffix.length - 1).split('.');
      return `${rest[rest.length - 1]}.${suffix}`;
    },
  };
}

// The same API from the tldts package, private suffixes included (web.app is one).
export function bundledPsl() {
  const parsed = (host) => tldtsParse(host, { allowPrivateDomains: true });
  return {
    isPublicSuffix: (host) => parsed(host).publicSuffix === host,
    registrable: (host) => parsed(host).domain,
  };
}

// ── Admission ───────────────────────────────────────────────────────────────

// What a source may give is its form: 'url' (a scheme is required), 'host' (the bare
// name) or 'suffix' (the bare name, to be listed as a suffix; only the data file and the
// seed ask). Without a form, a candidate with a scheme is read as a URL and any other as
// a host. A leading dot is never read as anything: it fails isHostname.
function parseCandidate(candidate, form) {
  if (!isString(candidate)) return { host: null, path: null };
  const url = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]*)([^?#]*)/i.exec(candidate);
  if (form === 'url' && !url) return { scheme: '', host: candidate.split(/[/?#]/)[0], path: null };
  if (url && (form === 'url' || form === undefined)) return { scheme: url[1].toLowerCase(), host: url[2], path: url[3] || '/' };
  return { host: candidate, path: null };
}

// The data file's path prefixes for one product host or host suffix. A rule without
// `hosts` and `hostSuffixes` applies to all of the provider's.
function rulesFor(provider, scope, name) {
  return (provider.pathRules || []).filter((rule) => (
    !rule.hosts && !rule.hostSuffixes ? true : (rule[scope] || []).includes(name)
  ));
}
const prefixesFor = (provider, scope, name) => (
  sorted(new Set(rulesFor(provider, scope, name).flatMap((rule) => rule.prefixes || [])))
);

const NO_SUFFIXES = new Set();

// Decides what one candidate may become. Nothing is listed that did not pass here.
export function admit(candidate, provider, psl, coveredSuffixes, form) {
  const review = (why) => ({ kind: 'review', why });
  const { scheme, host, path: urlPath } = parseCandidate(candidate, form);
  const wantsSuffix = form === 'suffix';
  if (!isHostname(host)) return review('not a hostname');
  if (scheme !== undefined && scheme !== 'https') return review('not https');
  if (!wantsSuffix && (provider.hostSuffixes || []).includes(host)) {
    // Curated, and often a public suffix (web.app): a path rule with the data file's prefixes only.
    return { kind: 'path', entry: { suffix: host, prefixes: prefixesFor(provider, 'hostSuffixes', host) } };
  }
  if (psl.isPublicSuffix(host)) return review('public suffix');
  const entityDomains = provider.entityDomains || [];
  if (!entityDomains.includes(psl.registrable(host)) && !entityDomains.includes(host)) return review('outside entity domains');

  const covering = [...coveredSuffixes].find((suffix) => host.endsWith(`.${suffix}`) || (!wantsSuffix && host === suffix));
  if (wantsSuffix) return covering ? { kind: 'dropped', why: `under suffix ${covering}` } : { kind: 'suffix', entry: host };
  if ((provider.productHosts || []).includes(host)) {
    // A product host is never listed whole: only some of its paths are sign-in.
    if (urlPath === null) return { kind: 'path', entry: { host, prefixes: prefixesFor(provider, 'hosts', host) } };
    if (urlPath === '/') return review('product host without a path');
    if (!PATH.test(urlPath)) return review('unexpected path');
    return { kind: 'path', entry: { host, prefixes: [urlPath] } };
  }
  if (covering) return { kind: 'dropped', why: `under suffix ${covering}` };
  // A bare domain listed whole would stop tracker deletion on all of a site (linkedin.com):
  // only the data file may name one (finding F13).
  if (psl.registrable(host) === host && !(provider.staticHosts || []).includes(host)) return review('bare domain');
  return { kind: 'host', entry: host };
}

// ── The run ─────────────────────────────────────────────────────────────────

// '2026-12-07' gives '2026-W50'.
function isoWeek(date) {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + 4 - (day.getUTCDay() || 7)); // the Thursday of this week
  const yearStart = Date.UTC(day.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((day - yearStart) / 86400000 + 1) / 7);
  return `${day.getUTCFullYear()}-W${String(week).padStart(2, '0')}`;
}

function checkData(data) {
  const fail = (what) => { throw new Error(`data file: ${what}`); };
  if (!isObject(data) || data.format !== 1) fail('format must be 1');
  if (!isObject(data.carried) || !Array.isArray(data.providers)) fail('carried and providers are required');
  for (const name of [...(data.carried.hosts || []), ...(data.carried.suffixes || [])]) {
    if (!isHostname(name)) fail(`carried entry ${JSON.stringify(name)} is not a hostname`);
  }
  const ids = new Set();
  for (const provider of data.providers) {
    if (!isObject(provider) || !isString(provider.id) || ids.has(provider.id)) fail('every provider needs its own id');
    ids.add(provider.id);
    const bad = (what) => fail(`provider ${provider.id} ${what}`);
    for (const url of [...(provider.discovery || []), ...(provider.canaries || [])]) {
      if (!isString(url) || !url.startsWith('https://')) bad(`names a URL that is not https: ${url}`);
    }
    for (const domain of provider.fedcm || []) if (!isHostname(domain)) bad(`names a FedCM domain that is not a hostname: ${domain}`);
    for (const rule of provider.pathRules || []) {
      if ((rule.hosts || []).some((host) => !(provider.productHosts || []).includes(host))) bad('has a path rule for a host outside productHosts');
      if ((rule.hostSuffixes || []).some((suffix) => !(provider.hostSuffixes || []).includes(suffix))) bad('has a path rule for a suffix outside hostSuffixes');
      if ((rule.prefixes || []).some((prefix) => !isString(prefix) || !PATH.test(prefix))) bad('has a path prefix with unexpected characters');
      if (rule.regex === undefined) continue;
      try { new RegExp(rule.regex); } catch { bad(`has a path rule regex that does not compile: ${rule.regex}`); }
    }
    if (provider.m365) {
      if (strings(provider.m365.instances).some((instance) => !/^[A-Za-z0-9]+$/.test(instance))) bad('has an unexpected m365 instance');
      // Set ids are numbered per instance: the same id is another set in another instance.
      const setIds = provider.m365.endpointSetIds;
      if (!isObject(setIds)) bad('needs m365.endpointSetIds as an object keyed by instance');
      for (const instance of strings(provider.m365.instances)) {
        const ids = Object.hasOwn(setIds, instance) ? setIds[instance] : null;
        if (!Array.isArray(ids) || ids.length === 0 || !ids.every(Number.isInteger)) {
          bad(`needs integer m365.endpointSetIds for instance ${instance}`);
        }
      }
    }
  }
}

// How entries are named in the summary, and compared with the previous list.
const suffixName = (suffix) => `*.${suffix}`;
const targetName = (rule) => (rule.host !== undefined ? rule.host : suffixName(rule.suffix));
function itemsOf(list) {
  const items = [];
  for (const { host, providers } of list?.hosts || []) items.push({ kind: 'host', entry: host, providers });
  for (const { suffix, providers } of list?.suffixes || []) items.push({ kind: 'suffix', entry: suffixName(suffix), providers });
  for (const rule of list?.pathRules || []) {
    for (const prefix of rule.prefixes || []) items.push({ kind: 'path', entry: `${targetName(rule)}${prefix}`, providers: rule.providers });
    if (rule.regex !== undefined) items.push({ kind: 'path', entry: `${targetName(rule)} regex ${rule.regex}`, providers: rule.providers });
  }
  return items;
}

const describe = (answer) => (
  answer.status ? `answered ${answer.status}` : `did not answer${answer.error ? ` (${answer.error})` : ''}`
);

// `fetchers` is { json(url, { etag, lastModified }), dns(host), head(url) }. Without it (the
// seed run) no source is read and no name is looked up. `seed` is the prototype's list:
// its entries are candidates like any other.
export async function generate({ data, psl, fetchers = null, previous = null, health = null, today, seed = null }) {
  checkData(data);
  const carriedHosts = new Set(data.carried.hosts || []);
  const carriedSuffixes = new Set(data.carried.suffixes || []);
  const providerById = new Map(data.providers.map((provider) => [provider.id, provider]));
  const storedSources = isObject(health?.sources) ? health.sources : {};

  const hosts = new Map(); // host -> provider ids
  const suffixes = new Map(); // suffix -> provider ids
  const paths = new Map(); // 'host <name>' | 'suffix <name>' -> { rule, prefixes, regexes, providers }
  const covered = new Set(carriedSuffixes);
  const produced = new Set(); // itemsOf() names that a source gave this run
  const curated = new Set(); // listed hosts that the data file's staticHosts name
  const unread = new Set(); // providers with a source that gave nothing, not even a last good copy
  const review = [];
  const problems = [];
  const sources = fetchers ? {} : storedSources;

  const flag = (provider, candidate, why, source) => review.push({ provider, candidate, why, source });
  const addTo = (map, name, providers) => {
    if (!map.has(name)) map.set(name, new Set());
    for (const id of providers) map.get(name).add(id);
  };
  const pathGroup = (rule) => {
    const key = rule.host !== undefined ? `host ${rule.host}` : `suffix ${rule.suffix}`;
    if (!paths.has(key)) paths.set(key, { rule, prefixes: new Set(), regexes: new Set(), providers: new Set() });
    return paths.get(key);
  };
  const addPath = (rule, prefixes, providers) => {
    const group = pathGroup(rule);
    for (const prefix of prefixes) group.prefixes.add(prefix);
    for (const id of providers) group.providers.add(id);
  };

  // Every candidate, from every source, comes through here.
  function offer(candidate, provider, source, form, shown = candidate) {
    const { kind, entry, why } = admit(candidate, provider, psl, covered, form);
    if (kind === 'review') flag(provider.id, shown, why, source);
    if (kind === 'host') {
      produced.add(entry);
      if (!carriedHosts.has(entry)) addTo(hosts, entry, [provider.id]);
    }
    if (kind === 'suffix') {
      produced.add(suffixName(entry));
      covered.add(entry);
      if (!carriedSuffixes.has(entry)) addTo(suffixes, entry, [provider.id]);
    }
    if (kind === 'path') {
      const { prefixes, ...rule } = entry;
      for (const prefix of prefixes) produced.add(`${targetName(rule)}${prefix}`);
      addPath(rule, prefixes, [provider.id]);
    }
    return kind;
  }

  // The data file's own path rules. This is the only place a regex comes from.
  function offerRuleTarget(provider, scope, name) {
    if (offer(name, provider, 'data', 'host') !== 'path') return;
    const rule = scope === 'hosts' ? { host: name } : { suffix: name };
    for (const { regex } of rulesFor(provider, scope, name)) {
      if (regex === undefined) continue;
      produced.add(`${targetName(rule)} regex ${regex}`);
      pathGroup(rule).regexes.add(regex);
    }
  }

  // Reads one JSON source. Anything but a fresh, well-formed answer is inconclusive: the
  // last good copy is used, and the problem is listed.
  // What it returns is offered; what it stores is only what names a host. A refused name
  // is shown for review in the run that fetched it, and written nowhere.
  async function readSource(provider, url, form, source, extract) {
    const storable = (candidate) => candidate.length <= MAX_CANDIDATE_LENGTH && isHostname(parseCandidate(candidate, form).host);
    const stored = isObject(storedSources[url]) && Array.isArray(storedSources[url].lastGood)
      ? {
        etag: isString(storedSources[url].etag) ? storedSources[url].etag : null,
        lastModified: isString(storedSources[url].lastModified) ? storedSources[url].lastModified : null,
        lastGood: strings(storedSources[url].lastGood).filter(storable).slice(0, MAX_CANDIDATES),
      }
      : null;
    const conditional = {};
    if (stored?.etag) conditional.etag = stored.etag;
    if (stored?.lastModified) conditional.lastModified = stored.lastModified;
    let answer;
    try {
      answer = await fetchers.json(url, conditional);
    } catch (error) {
      answer = { status: 0, error: error.message };
    }
    let what = describe(answer);
    if (answer.status === 200) {
      const found = answer.body === undefined ? null : extract(answer.body);
      if (found) {
        if (found.length > MAX_CANDIDATES) {
          problems.push({ provider: provider.id, url, what: `listed ${found.length} names: only the first ${MAX_CANDIDATES} were read`, usedLastGood: false });
        }
        const read = found.slice(0, MAX_CANDIDATES);
        for (const candidate of read) {
          if (candidate.length > MAX_CANDIDATE_LENGTH) flag(provider.id, `${candidate.slice(0, 80)}...`, 'too long', source);
        }
        sources[url] = { etag: answer.etag ?? null, lastModified: answer.lastModified ?? null, lastGood: read.filter(storable) };
        return read.filter((candidate) => candidate.length <= MAX_CANDIDATE_LENGTH);
      }
      what = 'answered 200 without the expected JSON';
    } else if (answer.status === 304 && stored) {
      sources[url] = stored;
      return stored.lastGood;
    }
    problems.push({ provider: provider.id, url, what, usedLastGood: stored !== null });
    if (stored) {
      sources[url] = stored;
      return stored.lastGood;
    }
    unread.add(provider.id);
    return [];
  }

  async function readDiscovery(provider, url) {
    const endpoints = await readSource(provider, url, 'url', 'discovery', (doc) => {
      if (!isObject(doc)) return null;
      // OIDC Discovery 4.3: the issuer is on the discovery document's own site. Reported, not blocked.
      const issuer = parseCandidate(doc.issuer, 'url').host;
      if (isHostname(issuer) && psl.registrable(issuer) !== psl.registrable(parseCandidate(url, 'url').host)) {
        flag(provider.id, doc.issuer, 'issuer differs from the discovery host', 'discovery');
      }
      // Browser-facing endpoints only; a templated value ({tenantid}) names no host.
      return ['authorization_endpoint', 'end_session_endpoint', 'check_session_iframe']
        .map((key) => doc[key]).filter((value) => isString(value) && !value.includes('{'));
    });
    for (const endpoint of endpoints) offer(endpoint, provider, 'discovery', 'url');
  }

  async function readFedcm(provider, domain) {
    const configs = await readSource(provider, `https://${domain}/.well-known/web-identity`, 'url', 'fedcm:provider_urls', (doc) => (
      isObject(doc) ? strings(doc.provider_urls).slice(0, MAX_FEDCM_CONFIGS) : null
    ));
    for (const config of configs) {
      // The config file is the one URL a fetched file names. It is read only when it would
      // itself be admitted as a URL: https, inside the provider's entity domains.
      const verdict = admit(config, provider, psl, NO_SUFFIXES, 'url');
      if (verdict.kind === 'review') {
        flag(provider.id, config, verdict.why, 'fedcm:provider_urls');
        continue;
      }
      const origin = `https://${parseCandidate(config, 'url').host}`;
      const logins = await readSource(provider, config, 'url', 'fedcm', (doc) => (
        isObject(doc) ? strings([doc.login_url]).map((url) => (/^\/(?!\/)/.test(url) ? origin + url : url)) : null
      ));
      for (const login of logins) offer(login, provider, 'fedcm', 'url');
    }
  }

  async function readM365(provider, instance) {
    const ids = provider.m365.endpointSetIds[instance];
    // Endpoint sets are chosen by this instance's ids, never by what their names look like.
    // Its `urls` are bare hosts and wildcards, never URLs.
    const names = await readSource(provider, m365Url(instance), 'host', `m365:${instance}`, (sets) => (
      Array.isArray(sets)
        ? sets.filter((set) => isObject(set) && ids.includes(set.id)).flatMap((set) => strings(set.urls))
        : null
    ));
    for (const name of names) offer(name, provider, `m365:${instance}`, 'host');
  }

  async function readCanary(provider, url) {
    let answer;
    try {
      answer = await fetchers.head(url);
    } catch (error) {
      answer = { status: 0, error: error.message };
    }
    // A bot wall (403), a timeout or a 5xx says nothing. Only "gone" is worth a line.
    if (answer.status === 404 || answer.status === 410 || answer.error === 'ENOTFOUND') {
      problems.push({ provider: provider.id, url, what: `${describe(answer)}: the endpoint may have moved`, usedLastGood: false });
    }
  }

  // 1. The previous list is kept, entry by entry. A path rule's regex is not: the data file gives those.
  const named = (providers) => strings(providers);
  for (const { host, providers } of previous?.hosts || []) {
    if (!isHostname(host)) flag(named(providers).join(', '), host, 'not a hostname', 'previous');
    else if (!carriedHosts.has(host)) addTo(hosts, host, named(providers));
  }
  for (const { suffix, providers } of previous?.suffixes || []) {
    if (!isHostname(suffix)) flag(named(providers).join(', '), suffix, 'not a hostname', 'previous');
    else if (!carriedSuffixes.has(suffix)) { addTo(suffixes, suffix, named(providers)); covered.add(suffix); }
  }
  for (const { host, suffix, prefixes, providers } of previous?.pathRules || []) {
    const name = host !== undefined ? host : suffix;
    if (!isHostname(name)) { flag(named(providers).join(', '), name, 'not a hostname', 'previous'); continue; }
    const kept = strings(prefixes).filter((prefix) => PATH.test(prefix));
    for (const prefix of strings(prefixes)) if (!PATH.test(prefix)) flag(named(providers).join(', '), `${name}${prefix}`, 'unexpected path', 'previous');
    addPath(host !== undefined ? { host } : { suffix }, kept, named(providers));
  }

  // 2. Suffixes first, so that a host under one is dropped whatever order the sources come in.
  const seedProvider = (id, candidate) => {
    if (!providerById.has(id)) flag(String(id), candidate, 'unknown provider', 'seed');
    return providerById.get(id);
  };
  for (const provider of data.providers) {
    for (const suffix of provider.suffixes || []) offer(suffix, provider, 'data', 'suffix');
  }
  for (const { suffix, provider: id } of seed?.suffixes || []) {
    if (isString(suffix) && carriedSuffixes.has(suffix.replace(/^\./, ''))) continue;
    const provider = seedProvider(id, suffix);
    // The prototype wrote its suffixes with a leading dot.
    if (provider) offer(isString(suffix) ? suffix.replace(/^\./, '') : suffix, provider, 'seed', 'suffix', suffix);
  }

  // 3. Hosts and path rules: the data file, then what its sources say, then the seed.
  for (const provider of data.providers) {
    for (const host of provider.staticHosts || []) {
      if (offer(host, provider, 'data', 'host') === 'host' && !carriedHosts.has(host)) curated.add(host);
    }
    for (const host of provider.productHosts || []) offerRuleTarget(provider, 'hosts', host);
    for (const suffix of provider.hostSuffixes || []) offerRuleTarget(provider, 'hostSuffixes', suffix);
    if (!fetchers) continue;
    for (const url of provider.discovery || []) await readDiscovery(provider, url);
    for (const domain of provider.fedcm || []) await readFedcm(provider, domain);
    for (const instance of strings(provider.m365?.instances)) await readM365(provider, instance);
    for (const url of provider.canaries || []) await readCanary(provider, url);
  }
  for (const { host, providers } of seed?.hosts || []) {
    if (carriedHosts.has(host)) continue;
    for (const id of strings(providers)) {
      const provider = seedProvider(id, host);
      if (provider) offer(host, provider, 'seed', 'host');
    }
  }
  for (const rule of seed?.pathRules || []) {
    const provider = seedProvider(rule.provider, JSON.stringify(rule.hosts || rule.hostSuffixes));
    if (!provider) continue;
    // A seeded prefix reaches a product host only. A host suffix takes the data file's prefixes.
    for (const host of strings(rule.hosts)) for (const prefix of strings(rule.pathPrefixes)) offer(`https://${host}${prefix}`, provider, 'seed', 'url');
    for (const suffix of strings(rule.hostSuffixes)) offer(suffix.replace(/^\./, ''), provider, 'seed', 'host', suffix);
  }

  // 4. The list.
  const withProviders = (map, key) => sorted(map.keys()).map((name) => ({ [key]: name, providers: sorted(map.get(name)) }));
  const pathRules = [];
  for (const key of sorted(paths.keys())) {
    const { rule, prefixes, regexes, providers } = paths.get(key);
    const base = { ...rule, prefixes: sorted(prefixes) };
    if (regexes.size === 0) {
      if (prefixes.size > 0) pathRules.push({ ...base, providers: sorted(providers) });
      continue;
    }
    // A rule matches by prefix or by regex. A second regex for the same target gets its own rule.
    sorted(regexes).forEach((regex, i) => {
      pathRules.push({ ...rule, prefixes: i === 0 ? base.prefixes : [], regex, providers: sorted(providers) });
    });
  }
  const list = {
    format: 1,
    carried: { hosts: sorted(carriedHosts), suffixes: sorted(carriedSuffixes) },
    hosts: withProviders(hosts, 'host'),
    suffixes: withProviders(suffixes, 'suffix'),
    pathRules,
  };
  const over = Object.keys(CAPS).filter((key) => list[key].length > CAPS[key]);
  if (over.length > 0) {
    const sizes = over.map((key) => `${list[key].length} ${CAP_NAMES[key]} (the cap is ${CAPS[key]})`).join(', ');
    throw Object.assign(new Error(`Size cap passed: ${sizes}. Nothing was written.`), { code: 'SIZE_CAP' });
  }

  // 5. Liveness: one DNS lookup per listed host. Tenants under a suffix are never looked up.
  const week = isoWeek(today);
  const hostHealth = {};
  const proposals = [];
  const crossed = [];
  const carriedNx = [];
  const curatedNx = [];
  for (const host of sorted(new Set([...carriedHosts, ...hosts.keys()]))) {
    const before = isObject(health?.hosts?.[host]) ? health.hosts[host] : {};
    const entry = {
      nx: Number.isInteger(before.nx) && before.nx > 0 ? before.nx : 0,
      nxWeek: isString(before.nxWeek) ? before.nxWeek : null,
      lastOk: isString(before.lastOk) ? before.lastOk : null,
      proposedAt: isString(before.proposedAt) ? before.proposedAt : null,
    };
    let answer = 'transient';
    if (fetchers) {
      try { answer = await fetchers.dns(host); } catch { /* inconclusive */ }
    }
    if (answer === 'ok') Object.assign(entry, { nx: 0, lastOk: today, proposedAt: null });
    if (answer === 'nxdomain' && entry.nxWeek !== week) Object.assign(entry, { nx: entry.nx + 1, nxWeek: week });

    if (carriedHosts.has(host)) {
      // Never proposed, only reported.
      entry.proposedAt = null;
      if (entry.nx > 0) carriedNx.push({ host, nx: entry.nx });
    } else {
      // A provider whose source could not be read may still list the host: that starts no proposal.
      const maybeListed = [...hosts.get(host)].some((id) => unread.has(id));
      const stands = entry.nx >= REMOVAL_WEEKS && !produced.has(host) && (entry.proposedAt !== null || !maybeListed);
      if (stands && entry.proposedAt === null) {
        entry.proposedAt = today;
        crossed.push(host);
      }
      if (!stands) entry.proposedAt = null;
      if (stands) proposals.push({ host, nx: entry.nx, lastOk: entry.lastOk });
      // The data file lists it, so it is never proposed: only the owner can take it out of there.
      if (curated.has(host) && entry.nx > 0) curatedNx.push({ host, nx: entry.nx });
    }
    hostHealth[host] = entry;
  }

  const proposed = new Set(proposals.map((proposal) => proposal.host));
  const before = new Set(itemsOf(previous).map((item) => item.entry));
  const items = itemsOf(list);
  const reviewKey = (r) => [r.provider, r.candidate, r.why, r.source].join('\n');
  const uniqueReview = [...new Map(review.map((r) => [reviewKey(r), r])).values()];
  return {
    list,
    removals: proposals.length > 0 ? { ...list, hosts: list.hosts.filter(({ host }) => !proposed.has(host)) } : null,
    health: {
      format: 1,
      hosts: hostHealth,
      sources: Object.fromEntries(sorted(Object.keys(sources)).map((url) => [url, sources[url]])),
    },
    summary: {
      added: items.filter((item) => !before.has(item.entry)),
      notProduced: items.filter((item) => before.has(item.entry) && !produced.has(item.entry)),
      proposals,
      crossed,
      review: uniqueReview.sort((a, b) => byCodeUnit(reviewKey(a), reviewKey(b))),
      problems: problems.sort((a, b) => byCodeUnit(`${a.provider}\n${a.url}`, `${b.provider}\n${b.url}`)),
      carriedNx,
      curatedNx,
    },
  };
}

// ── Summaries ───────────────────────────────────────────────────────────────

// Inline code, with any backtick removed: a fetched candidate cannot break out of it.
const code = (text) => `\`${String(text).replaceAll('`', '').replace(/\s+/g, ' ')}\``;
const weeks = (count) => `${count} ${count === 1 ? 'week' : 'weeks'} of DNS failure`;
const lastGood = (lastOk) => (lastOk ? `last good ${lastOk}` : 'never seen good');
const section = (title, lines) => [`## ${title}: ${lines.length}`, '', ...lines, ...(lines.length > 0 ? [''] : [])];
const item = ({ entry, providers }) => `- ${code(entry)} (${(providers || []).join(', ')})`;

export function renderSummary(summary, list) {
  const crossed = new Set(summary.crossed);
  return [
    '# Sign-in provider list',
    '',
    `Generated entries: hosts ${list.hosts.length}, suffixes ${list.suffixes.length}, path rules ${list.pathRules.length}. `
      + `Carried over: hosts ${list.carried.hosts.length}, suffixes ${list.carried.suffixes.length}.`,
    '',
    ...section('Added', summary.added.map(item)),
    ...section('No longer produced (kept)', summary.notProduced.map(item)),
    ...section('Removal proposals (waiting for the owner)', summary.proposals.map(({ host, nx, lastOk }) => (
      `- ${code(host)}: ${weeks(nx)}, ${lastGood(lastOk)}${crossed.has(host) ? ' (new this run)' : ''}`
    ))),
    ...section('Needs review', summary.review.map(({ provider, candidate, why, source }) => (
      `- ${code(candidate)}: ${why} (${provider}, from ${source})`
    ))),
    ...section('Source problems', summary.problems.map(({ provider, url, what, usedLastGood }) => (
      `- ${provider}: ${code(url)} ${what}${usedLastGood ? '; its last good copy was used' : ''}`
    ))),
    ...section('Carried-over hosts that fail DNS (kept)', summary.carriedNx.map(({ host, nx }) => `- ${code(host)}: ${weeks(nx)}`)),
    ...section('Curated hosts that fail DNS (kept)', summary.curatedNx.map(({ host, nx }) => `- ${code(host)}: ${weeks(nx)}`)),
  ].join('\n');
}

export function renderRemovalSummary(summary) {
  return [
    `# Removed on this branch: ${REMOVAL_WEEKS} or more weekly DNS failures, and no source lists it`,
    '',
    ...summary.proposals.map(({ host, nx, lastOk }) => `- ${code(host)}: ${weeks(nx)}, ${lastGood(lastOk)}`),
    '',
  ].join('\n');
}

// Sorted input gives the same bytes on every run: two spaces, LF, one final newline.
export const serialize = (value) => `${JSON.stringify(value, null, 2)}\n`;

// ── What the extension loads ────────────────────────────────────────────────

// A name goes into a match pattern only as a hostname: Chrome refuses to load a manifest
// with a malformed pattern.
function patternName(name) {
  if (!isHostname(name)) throw new Error(`The list names ${JSON.stringify(name)}, which is not a hostname.`);
  return name;
}

// The content scripts' exclude_matches: the carried hosts, the carried suffixes, the generated
// hosts and the generated suffixes, each group sorted by name. A host is excluded on https; a
// suffix, with every host under it, on any scheme. Path rules are not written (PC3): on a
// product host such as github.com, content.js must still see a login.
export function excludeMatches(list) {
  const hostPattern = (host) => `https://${patternName(host)}/*`;
  const suffixPattern = (suffix) => `*://*.${patternName(suffix)}/*`;
  return [
    ...sorted(list.carried.hosts).map(hostPattern),
    ...sorted(list.carried.suffixes).map(suffixPattern),
    ...sorted(list.hosts.map(({ host }) => host)).map(hostPattern),
    ...sorted(list.suffixes.map(({ suffix }) => suffix)).map(suffixPattern),
  ];
}

// The module the service worker loads: data only, frozen. The data is written only as
// JSON.stringify output, between a fixed head and tail, so nothing in the list becomes code.
const MODULE_HEAD = `'use strict';

// Generated by scripts/gen-auth-hosts.mjs from data/auth-hosts.generated.json: do not edit.
// After changing that file, run \`node scripts/gen-auth-hosts.mjs --render\`.
// Data only, frozen: CookieJarSigninList (utils/signin-list.js) matches with it.
const CookieJarAuthHosts = ((list) => {
  const freeze = (value) => {
    if (value !== null && typeof value === 'object') Object.values(value).forEach(freeze);
    return Object.freeze(value);
  };
  return freeze(list);
})(`;
const MODULE_TAIL = ');\n';

const pick = (object, keys) => Object.fromEntries(keys.filter((key) => object[key] !== undefined).map((key) => [key, object[key]]));

export function renderModule(list) {
  const data = {
    carried: { hosts: list.carried.hosts, suffixes: list.carried.suffixes },
    hosts: list.hosts.map(({ host }) => host),
    suffixes: list.suffixes.map(({ suffix }) => suffix),
    pathRules: list.pathRules.map((rule) => pick(rule, ['host', 'suffix', 'prefixes', 'regex'])),
  };
  return `${MODULE_HEAD}${JSON.stringify(data, null, 2)}${MODULE_TAIL}`;
}

// Where each value of a JSON text (one that parses) starts and ends: [start, end), keyed by its
// path written as JSON, such as '["content_scripts",0,"exclude_matches"]'.
function valueSpans(text) {
  const spans = new Map();
  let at = 0;
  const space = () => { while (at < text.length && ' \t\n\r'.includes(text[at])) at++; };
  const string = () => {
    const start = at++;
    while (text[at] !== '"') at += text[at] === '\\' ? 2 : 1;
    at++;
    return JSON.parse(text.slice(start, at));
  };
  const value = (where) => {
    space();
    const start = at;
    const open = text[at];
    if (open === '{' || open === '[') {
      const close = open === '{' ? '}' : ']';
      at++;
      space();
      for (let index = 0; text[at] !== close; index++) {
        if (open === '{') {
          const key = string();
          space();
          at++; // the colon
          value([...where, key]);
        } else {
          value([...where, index]);
        }
        space();
        if (text[at] === ',') at++;
        space();
      }
      at++;
    } else if (open === '"') {
      string();
    } else {
      while (at < text.length && !',]} \t\n\r'.includes(text[at])) at++;
    }
    spans.set(JSON.stringify(where), [start, at]);
  };
  value([]);
  return spans;
}

// Writes `patterns` into each content script's exclude_matches array, in the manifest's own
// text. Only those arrays change: every other byte stays as it was, line endings and spacing
// included, and the manifest is never re-serialised. Each array holds one pattern a line,
// indented under its key, with the line endings the manifest has.
export function syncManifest(manifestText, patterns) {
  const scripts = JSON.parse(manifestText).content_scripts;
  if (!Array.isArray(scripts) || scripts.length === 0) throw new Error('manifest.json has no content_scripts');
  const spans = valueSpans(manifestText);
  const eol = manifestText.includes('\r\n') ? '\r\n' : '\n';
  let text = manifestText;
  // From the last array to the first, so that the spans before it still hold.
  for (let i = scripts.length - 1; i >= 0; i--) {
    if (!Array.isArray(scripts[i]?.exclude_matches)) {
      throw new Error(`manifest.json: content script ${i} has no exclude_matches array, so it would run on sign-in pages`);
    }
    const [start, end] = spans.get(JSON.stringify(['content_scripts', i, 'exclude_matches']));
    const indent = /^[ \t]*/.exec(manifestText.slice(manifestText.lastIndexOf('\n', start) + 1, start))[0];
    const lines = patterns.map((pattern) => `${indent}  ${JSON.stringify(pattern)}`);
    const array = lines.length === 0 ? '[]' : `[${eol}${lines.join(`,${eol}`)}${eol}${indent}]`;
    text = text.slice(0, start) + array + text.slice(end);
  }
  return text;
}

// ── Fetchers ────────────────────────────────────────────────────────────────

// ENOTFOUND: the name does not exist. ENODATA: it exists, without this record type.
const dnsState = (answer) => (
  answer === 'ENOTFOUND' ? 'nxdomain' : answer === 'ENODATA' || answer === 'ok' ? 'ok' : 'transient'
);
const failure = (error) => ({ status: 0, error: String(error.cause?.code || error.name) });

export function liveFetchers({
  fetch = globalThis.fetch,
  resolve = (host) => dnsPromises.resolve(host),
  timeout = (ms) => AbortSignal.timeout(ms),
} = {}) {
  const discard = async (response) => { try { await response.body?.cancel(); } catch { /* nothing to cancel */ } };
  return {
    async json(url, { etag, lastModified } = {}) {
      const headers = { 'User-Agent': BOT_USER_AGENT, Accept: 'application/json' };
      if (etag) headers['If-None-Match'] = etag;
      if (lastModified) headers['If-Modified-Since'] = lastModified;
      try {
        const response = await fetch(url, { headers, redirect: 'follow', signal: timeout(TIMEOUT_MS) });
        const answer = { status: response.status, etag: response.headers.get('etag'), lastModified: response.headers.get('last-modified') };
        if (response.status !== 200) await discard(response);
        else try { answer.body = await response.json(); } catch { /* not JSON: no body */ }
        return answer;
      } catch (error) {
        return failure(error);
      }
    },
    // A canary: one GET that follows no redirect and reads no body.
    async head(url) {
      try {
        const response = await fetch(url, { headers: { 'User-Agent': BOT_USER_AGENT }, redirect: 'manual', signal: timeout(TIMEOUT_MS) });
        await discard(response);
        return { status: response.status };
      } catch (error) {
        return failure(error);
      }
    },
    async dns(host) {
      try {
        await resolve(host);
        return 'ok';
      } catch (error) {
        return dnsState(error.code);
      }
    },
  };
}

// Answers from a recorded run: <dir>/responses.json is { today, urls: { [url]: answer } },
// and <dir>/dns.json is { [host]: 'ok' | 'ENOTFOUND' | 'ENODATA' | another error code }.
export function offlineFetchers(dir) {
  const readJson = (name, fallback) => {
    const file = path.join(dir, name);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : fallback;
  };
  const { today, urls = {} } = readJson('responses.json', {});
  const names = readJson('dns.json', {});
  const answer = async (url) => urls[url] ?? { status: 0, error: 'not recorded' };
  return { today, json: answer, head: answer, dns: async (host) => dnsState(names[host]) };
}

// ── Command line ────────────────────────────────────────────────────────────

const FLAGS = ['--live', '--write', '--render', '--check'];
const VALUED = ['--offline', '--seed', '--psl', '--previous', '--health', '--health-out', '--summary', '--crossed', '--removals-out', '--out'];

function parseArgs(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i];
    if (FLAGS.includes(name)) options[name] = true;
    else if (VALUED.includes(name) && i + 1 < argv.length) options[name] = argv[++i];
    else throw new Error(`Unknown or incomplete option: ${name}`);
  }
  // --render and --check read the committed list alone.
  const alone = ['--render', '--check'].find((name) => options[name]);
  if (alone) {
    if (argv.length !== 1) throw new Error(`${alone} takes no other option.`);
    return options;
  }
  if (['--live', '--offline', '--seed'].filter((mode) => options[mode] !== undefined).length !== 1) {
    throw new Error('Choose one of --live, --offline <dir> or --seed <file>.');
  }
  return options;
}

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
const writeLf = (file, text) => write(file, lf(text));

// The module and the manifest that `list` gives, from the manifest under `root`.
function renderFor(root, list) {
  const manifest = fs.readFileSync(path.join(root, MANIFEST_FILE), 'utf8');
  return { [MODULE_FILE]: renderModule(list), [MANIFEST_FILE]: syncManifest(manifest, excludeMatches(list)) };
}

// Writes each file under `dir` with LF, except the manifest, which keeps its own line endings.
function writeUnder(dir, files) {
  for (const [name, text] of Object.entries(files)) (name === MANIFEST_FILE ? write : writeLf)(path.join(dir, name), text);
}

// --render rewrites the module and the manifest from the list under `root`. --check resolves
// to 1 when either is not in step with that list, and to 0 when both are.
function renderOrCheck(root, check, log) {
  const files = renderFor(root, JSON.parse(fs.readFileSync(path.join(root, LIST_FILE), 'utf8')));
  const names = Object.keys(files).join(' and ');
  if (!check) {
    writeUnder(root, files);
    log(`Rendered ${names} from ${LIST_FILE}.`);
    return 0;
  }
  const stale = Object.keys(files).filter((name) => {
    const file = path.join(root, name);
    return !fs.existsSync(file) || lf(fs.readFileSync(file, 'utf8')) !== lf(files[name]);
  });
  for (const name of stale) log(`${name} is not in step with ${LIST_FILE}: run node scripts/gen-auth-hosts.mjs --render`);
  if (stale.length === 0) log(`${names} are in step with ${LIST_FILE}.`);
  return stale.length > 0 ? 1 : 0;
}

// Resolves to the exit code. `root` is the checkout whose files are read and written in place.
export async function main(argv, { log = console.log, root = ROOT } = {}) {
  const options = parseArgs(argv);
  if (options['--render'] || options['--check']) return renderOrCheck(root, options['--check'] === true, log);
  const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
  // --offline <dir> names every input: the data file, the suffix list, the previous list and the health file.
  const offlineFile = (name) => {
    const file = options['--offline'] ? path.join(options['--offline'], name) : null;
    return file && fs.existsSync(file) ? file : null;
  };
  const inPlace = path.join(root, LIST_FILE);
  const pslFile = options['--psl'] ?? offlineFile('psl.dat');
  const previousFile = options['--previous']
    ?? (options['--offline'] ? offlineFile('previous.json') : fs.existsSync(inPlace) ? inPlace : null);
  // A missing health file is a first run: every counter starts at 0.
  const healthFile = [options['--health'], offlineFile('health.json')].find((file) => file && fs.existsSync(file));
  const fetchers = options['--live'] ? liveFetchers() : options['--offline'] ? offlineFetchers(options['--offline']) : null;

  let result;
  try {
    result = await generate({
      data: readJson(offlineFile('providers.json') ?? path.join(root, DATA_FILE)),
      psl: pslFile ? parsePsl(fs.readFileSync(pslFile, 'utf8')) : bundledPsl(),
      fetchers,
      previous: previousFile ? readJson(previousFile) : null,
      health: healthFile ? readJson(healthFile) : null,
      today: fetchers?.today ?? new Date().toISOString().slice(0, 10),
      seed: options['--seed'] ? readJson(options['--seed']) : null,
    });
  } catch (error) {
    if (error.code !== 'SIZE_CAP') throw error;
    log(error.message);
    return 2;
  }
  const { list, removals, health, summary } = result;
  const text = renderSummary(summary, list);
  log(text);
  if (!options['--write']) return 0;

  // Everything is rendered before anything is written.
  const listFiles = { [LIST_FILE]: serialize(list), ...renderFor(root, list) };
  const removalFiles = options['--removals-out'] && removals
    ? { [LIST_FILE]: serialize(removals), ...renderFor(root, removals), 'summary.md': renderRemovalSummary(summary) }
    : null;
  writeUnder(options['--out'] ?? root, listFiles);
  if (options['--summary']) writeLf(options['--summary'], text);
  if (options['--health-out']) writeLf(options['--health-out'], serialize(health));
  if (options['--crossed']) writeLf(options['--crossed'], serialize(summary.crossed));
  if (removalFiles) writeUnder(options['--removals-out'], removalFiles);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (exitCode) => { process.exitCode = exitCode; },
    (error) => { console.error(error.message); process.exitCode = 1; },
  );
}
