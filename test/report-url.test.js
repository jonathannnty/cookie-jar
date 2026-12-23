// The broken-site report (CookieJarReport, utils/report.js; spec 5.10, stories F3, F7, M7): its
// text in a fixed order (site, version, what happened, diagnostics), the diagnostics in a
// fenced text block, only the registrable domain, nothing that names the site when it is left
// out, cookie names only when ticked and never a value, and the GitHub link that pre-fills the
// issue form's fields, 6,000 characters at most as the browser opens it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadScripts, ROOT } from './helpers/load.js';

const { CookieJarReport: R, CookieJarSite: S } = loadScripts(
  ['vendor/tldts/tldts.bundle.js', 'utils/site.js', 'utils/report.js'], {}, ['CookieJarReport', 'CookieJarSite'],
);

// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => structuredClone(value);

const T0 = 1_700_000_000_000;
const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const ISSUE = 'https://github.com/jonathannnty/cookie-jar/issues/new?template=broken-site.yml';

// A tab's diagnostics as CJReport keeps them: events, count buckets by minute, names.
const DIAGNOSTICS = {
  events: [
    { kind: 'mode', mode: 'simple', autoReject: true, reasons: [], at: T0 },
    { kind: 'engine', platform: 'onetrust', action: 'popup-found', at: T0 + 1200 },
    { kind: 'engine', platform: 'onetrust', action: 'left-alone', why: 'typing', at: T0 + 1900 },
    { kind: 'auto-pause', reason: 'auto-reloads', at: T0 + 2 * MIN + 5 * SEC },
    { kind: 'mode', mode: 'advanced', autoReject: false, reasons: ['auto-reloads', 'cookies-off-by-you'], at: T0 + 2 * HOUR + 3 * MIN },
  ],
  counts: [
    { at: T0, byCategory: { analytics: 2, advertising: 1 }, byRule: { mode: 3 } },
    { at: T0 + MIN, byCategory: { advertising: 1 }, byRule: { chip: 1 } },
  ],
  names: [{ name: '_ga', at: T0 }, { name: '_fbp', at: T0 + MIN }],
};
const OPTIONS = { site: 'example.co.uk', version: '1.1.2', whatHappened: 'The cart stays empty.', includeNames: false };

// The lines of text between its fenced block's opening line and its closing fence, with
// their positions in text: {open, close, body}.
function fenced(text) {
  const open = text.indexOf('\n```text\n');
  assert.ok(open >= 0, 'a fenced text block');
  const start = open + '\n```text\n'.length;
  const close = text.indexOf('\n```', start);
  assert.ok(close >= start, 'the block is closed');
  return { open, start, close, body: text.slice(start, close) };
}

// The link's query, as GitHub reads it.
const paramsOf = (url) => Object.fromEntries(new URL(url).searchParams);

test('the text has Site, Version, What happened and Diagnostics in that order; diagnostics sit in a text code block, names last', () => {
  const fields = plain(R.fieldsOf(DIAGNOSTICS, { ...OPTIONS, includeNames: true }));
  assert.deepEqual(Object.keys(fields), ['title', 'site', 'version', 'whatHappened', 'diagnostics']);
  assert.equal(fields.title, 'Broken site: example.co.uk');
  assert.equal(fields.site, 'example.co.uk');
  assert.equal(fields.version, '1.1.2');
  assert.equal(fields.whatHappened, 'The cart stays empty.');
  // The events with their time since the first, then the deletions by category and by rule
  // (most first), then the names.
  assert.equal(fields.diagnostics, [
    'Events (time since the first):',
    '+0s mode simple, auto-reject on, policy active',
    '+1s engine onetrust popup-found',
    '+1s engine onetrust left-alone (typing)',
    '+2m05s auto-pause auto-reloads',
    '+2h03m mode advanced, auto-reject off, policy auto-reloads cookies-off-by-you',
    'Deleted cookies in the last 10 minutes: 4',
    'by category: advertising 2, analytics 2',
    'by rule: mode 3, chip 1',
    'Cookie names (2):',
    '_fbp',
    '_ga',
  ].join('\n'));

  const text = R.buildText(DIAGNOSTICS, { ...OPTIONS, includeNames: true });
  assert.equal(text, R.textOf(R.fieldsOf(DIAGNOSTICS, { ...OPTIONS, includeNames: true })));
  assert.equal(text, [
    'Site: example.co.uk',
    'Version: 1.1.2',
    '',
    'What happened:',
    'The cart stays empty.',
    '',
    'Diagnostics:',
    '```text',
    fields.diagnostics,
    '```',
  ].join('\n'));
  const at = (part) => text.indexOf(part);
  assert.ok(at('Site:') < at('Version:') && at('Version:') < at('What happened:') && at('What happened:') < at('Diagnostics:'));
  const block = fenced(text);
  assert.equal(block.body, fields.diagnostics, 'the diagnostics, all inside the block');
  assert.ok(block.body.lastIndexOf('Cookie names') > block.body.lastIndexOf('by rule:'), 'the names last');
  assert.equal(text.slice(block.close), '\n```', 'nothing after the block');

  // Nothing said, no events and no deletions: each says so.
  const empty = plain(R.fieldsOf({ events: [], counts: [], names: [] }, { site: null, version: '1.1.2', whatHappened: '  ' }));
  assert.deepEqual(empty, {
    title: 'Broken site',
    site: '(not included)',
    version: '1.1.2',
    whatHappened: '(not given)',
    diagnostics: 'Events: none\nDeleted cookies in the last 10 minutes: none',
  });
});

test('no path, query or cookie value ever appears; only the registrable domain', () => {
  const url = 'https://shop.example.co.uk:8443/cart/checkout?session=SECRET-1&id=7#pay';
  const site = S.siteOf(url);
  assert.equal(site, 'example.co.uk');
  // A name's entry carries no value; one handed in with a value, and an event with a URL,
  // still show only the name and the event's own fields.
  const diagnostics = {
    events: [{ kind: 'engine', platform: 'onetrust', action: 'popup-found', url, at: T0 }],
    counts: [{ at: T0, byCategory: { tracking: 1 }, byRule: { mode: 1 } }],
    names: [{ name: 'sid', value: 'VALUE-42', at: T0 }],
  };
  const leaks = ['/cart', 'checkout', 'session', 'SECRET', 'id=7', '#pay', 'shop.', '8443', 'VALUE-42', 'https:'];
  const check = (text, label) => {
    for (const leak of leaks) assert.equal(text.includes(leak), false, `${label}: ${leak}`);
  };

  const fields = R.fieldsOf(diagnostics, { site, version: '1.1.2', whatHappened: '', includeNames: true });
  const text = R.textOf(fields);
  check(text, 'the text');
  check(decodeURIComponent(R.buildUrl(fields).slice(ISSUE.length)), 'the link');
  assert.ok(text.includes('Site: example.co.uk'));
  assert.ok(text.includes('\nsid\n'), 'the name, alone');

  // A whole URL handed in as the site shows as no site at all.
  const handed = plain(R.fieldsOf(diagnostics, { site: url, version: '1.1.2', whatHappened: '' }));
  assert.equal(handed.site, '(not included)');
  assert.equal(handed.title, 'Broken site');
  check(R.textOf(handed), 'a URL as the site');
  check(decodeURIComponent(R.buildUrl(handed).slice(ISSUE.length)), 'a URL as the site, the link');
});

test('names appear only when ticked: at most 40, each reduced to [A-Za-z0-9_.-] and 40 characters', () => {
  assert.equal(R.sanitiseName('a b/c;d=e_f.g-h'), 'abcde_f.g-h');
  assert.equal(R.sanitiseName('ünïcode\u0000`x`'), 'ncodex');
  assert.equal(R.sanitiseName('x'.repeat(100)), 'x'.repeat(40));
  assert.equal(R.sanitiseName(null), '');

  // 60 names, the newest last; some reduce to the same name, one to nothing.
  const names = Array.from({ length: 60 }, (_, i) => ({ name: `ck ${String(i).padStart(2, '0')}=${'y'.repeat(50)}`, at: T0 + i }));
  names.push({ name: 'ck 59=' + 'y'.repeat(50), at: T0 + 61 }, { name: '€€€', at: T0 + 62 });
  const diagnostics = { events: [], counts: [], names };

  const without = R.buildText(diagnostics, { ...OPTIONS, includeNames: false });
  assert.equal(without.includes('Cookie names'), false);
  assert.equal(without.includes('ck'), false, 'no name when the box is not ticked');

  const fields = plain(R.fieldsOf(diagnostics, { ...OPTIONS, includeNames: true }));
  const lines = fields.diagnostics.split('\n');
  const header = lines.indexOf('Cookie names (40):');
  assert.ok(header > 0, fields.diagnostics);
  const listed = lines.slice(header + 1);
  assert.equal(listed.length, 40);
  for (const name of listed) assert.match(name, /^[A-Za-z0-9_.-]{1,40}$/);
  // The 40 newest, each once, in order.
  const expected = Array.from({ length: 40 }, (_, i) => `ck${String(i + 20).padStart(2, '0')}${'y'.repeat(36)}`);
  assert.deepEqual(listed, expected);
  assert.equal(new Set(listed).size, 40);
});

test('crafted names such as _ga_www.evil.example and ajs_GH-1 appear only inside the code block', () => {
  const diagnostics = {
    events: [{ kind: 'engine', platform: 'cmp```\n### pwned', action: 'popup-found`', at: T0 }],
    counts: [],
    names: [{ name: '_ga_www.evil.example', at: T0 }, { name: 'ajs_GH-1', at: T0 }, { name: 'x`y```z', at: T0 }],
  };
  const fields = R.fieldsOf(diagnostics, { ...OPTIONS, includeNames: true });
  const text = R.textOf(fields);
  const block = fenced(text);
  for (const crafted of ['www.evil.example', 'GH-1', 'xyz']) {
    let from = 0;
    let found = 0;
    for (let at = text.indexOf(crafted); at >= 0; at = text.indexOf(crafted, from)) {
      assert.ok(at >= block.start && at < block.close, `${crafted} at ${at} lies outside the block`);
      found += 1;
      from = at + 1;
    }
    assert.ok(found > 0, `${crafted} is listed`);
  }
  // Nothing inside the block can close its fence, or start a heading of its own.
  assert.equal(block.body.includes('`'), false);
  assert.equal(/^#/m.test(block.body), false);
  // In the link, the names travel in the diagnostics field only.
  const params = paramsOf(R.buildUrl(fields));
  for (const [key, value] of Object.entries(params)) {
    if (key === 'diagnostics') continue;
    for (const crafted of ['evil', 'GH-1']) assert.equal(value.includes(crafted), false, `${key}: ${crafted}`);
  }
  assert.ok(params.diagnostics.includes('_ga_www.evil.example') && params.diagnostics.includes('ajs_GH-1'));

  // Diagnostics handed in with a run of backticks get a longer fence than any run inside.
  const odd = R.textOf({ ...fields, diagnostics: 'a\n````\nb' });
  assert.ok(odd.includes('\n`````text\na\n````\nb\n`````'), odd);
});

test('F7: intranet, wiki.acme.internal, 10.20.30.40, [fd00::1] and nas.local never appear unless the box is ticked', () => {
  const hosts = ['intranet', 'wiki.acme.internal', '10.20.30.40', '[fd00::1]', 'nas.local'];
  assert.equal(S.isPublic('https://www.example.co.uk/'), true, 'a public host, for contrast');
  for (const host of hosts) {
    const url = `http://${host}/wiki/Page?id=1`;
    const site = S.siteOf(url);
    assert.ok(site, host);
    // Not public: the popup's box starts unticked for it.
    assert.equal(S.isPublic(url), false, `${host} is not public`);
    const words = [...new Set([host, host.replace(/^\[|\]$/g, ''), site, 'acme', 'fd00', 'intranet', 'nas'])];
    const unticked = R.fieldsOf(DIAGNOSTICS, { site: null, version: '1.1.2', whatHappened: '', includeNames: true });
    const outputs = [R.textOf(unticked), decodeURIComponent(R.buildUrl(unticked)), ...Object.values(plain(unticked))];
    for (const output of outputs) {
      for (const word of words) assert.equal(output.includes(word), false, `${host}: ${word} in ${JSON.stringify(output)}`);
    }
    // Ticked, the site shows, by its registrable domain (or the address itself).
    const ticked = plain(R.fieldsOf(DIAGNOSTICS, { site, version: '1.1.2', whatHappened: '' }));
    assert.equal(ticked.site, site, host);
    assert.equal(ticked.title, `Broken site: ${site}`);
    assert.ok(R.textOf(ticked).includes(`Site: ${site}`));
  }
});

// F3's Must, "The site appears only while its box stays ticked": with the site left out,
// nothing in the report names it. An engine rule shows by name only when it is a well-known
// consent platform's, else as "unnamed rule" (amex, burpee.com), and so does one whose name
// has the site in it: its registrable domain or that domain's first label, whatever the case
// and separators. A cookie name with the site in it shows as "site-specific name". onetrust
// shows as it is.
test('F1: with the site left out, amazon.com, Amazon and amazon-de never appear for amazon.com, nor a rule named after a site; onetrust does', () => {
  const diagnostics = {
    events: [
      { kind: 'engine', platform: 'amazon.com', action: 'popup-found', at: T0 },
      { kind: 'engine', platform: 'Amazon', action: 'detected', at: T0 + SEC },
      { kind: 'engine', platform: 'amazon-de', action: 'opt-out', at: T0 + 2 * SEC },
      { kind: 'engine', platform: 'tumblr-com', action: 'detected', at: T0 + 3 * SEC },
      { kind: 'engine', platform: 'onetrust', action: 'popup-found', at: T0 + 4 * SEC },
      { kind: 'engine', platform: 'amex', action: 'detected', at: T0 + 5 * SEC },
    ],
    counts: [{ at: T0, byCategory: { tracking: 3 }, byRule: { mode: 3 } }],
    names: [{ name: 'session-id-AMAZON', at: T0 }, { name: 'ad_amazon_de', at: T0 }, { name: '_fbp', at: T0 }],
  };
  // tumblr-com and amex are named after a site other than this one's domain.
  const left = { site: 'amazon.com', includeSite: false, version: '1.1.2', whatHappened: '', includeNames: true };
  const fields = plain(R.fieldsOf(diagnostics, left));
  assert.deepEqual([fields.title, fields.site], ['Broken site', '(not included)']);
  assert.equal(fields.diagnostics, [
    'Events (time since the first):',
    '+0s engine unnamed rule popup-found',
    '+1s engine unnamed rule detected',
    '+2s engine unnamed rule opt-out',
    '+3s engine unnamed rule detected',
    '+4s engine onetrust popup-found',
    '+5s engine unnamed rule detected',
    'Deleted cookies in the last 10 minutes: 3',
    'by category: tracking 3',
    'by rule: mode 3',
    'Cookie names (2):',
    '_fbp',
    'site-specific name',
  ].join('\n'));
  for (const [label, output] of [['text', R.textOf(fields)], ['link', decodeURIComponent(R.buildUrl(fields))]]) {
    assert.equal(/amazon|tumblr|amex/i.test(output), false, `${label}: ${output}`);
    assert.ok(output.includes('engine onetrust popup-found'), `${label}: onetrust stays`);
  }

  // Ticked, the site is in the report, and the rules and names show as they are.
  const ticked = R.textOf(R.fieldsOf(diagnostics, { ...left, includeSite: true }));
  for (const shown of ['Site: amazon.com', 'engine amazon.com popup-found', 'engine Amazon detected', 'engine tumblr-com detected', '\nsession-id-AMAZON\n']) {
    assert.ok(ticked.includes(shown), `${shown} in ${ticked}`);
  }

  // The first label is enough, whatever the case and separators: amazon.co.uk's amazon, and
  // my-shop.de's my-shop in MyShop, my_shop.de and myshop-cmp.
  const uk = R.fieldsOf(diagnostics, { ...left, site: 'amazon.co.uk' }).diagnostics;
  assert.equal(/amazon/i.test(uk), false, uk);
  const shop = {
    events: ['MyShop', 'my_shop.de', 'myshop-cmp', 'onetrust'].map((platform, i) => ({ kind: 'engine', platform, action: 'detected', at: T0 + i })),
    counts: [],
    names: [],
  };
  const shopText = R.fieldsOf(shop, { ...left, site: 'my-shop.de' }).diagnostics;
  assert.equal((shopText.match(/engine unnamed rule detected/g) || []).length, 3, shopText);
  assert.ok(shopText.includes('engine onetrust detected'), shopText);

  // A consent platform's own site: its name is left out too.
  const own = R.fieldsOf(diagnostics, { ...left, site: 'onetrust.com' }).diagnostics;
  assert.equal(/onetrust/i.test(own), false, own);
});

// PLATFORMS names rules the engine has, none of them limited to certain sites.
test('every platform a report may name is a rule of the engine for any site', () => {
  const dir = path.join(ROOT, 'node_modules/@duckduckgo/autoconsent');
  const compact = JSON.parse(fs.readFileSync(path.join(ROOT, 'vendor/autoconsent/rules/compact-rules.json'), 'utf8')).r;
  const inCode = fs.readdirSync(path.join(dir, 'lib/cmps')).flatMap((file) => [...fs.readFileSync(path.join(dir, 'lib/cmps', file), 'utf8').matchAll(/^    name = '([^']+)';/gm)].map((m) => m[1]));
  const anySite = new Set([...compact.filter((rule) => !rule[3]).map((rule) => rule[1]), ...inCode].map((name) => name.toLowerCase()));
  assert.deepEqual([...R.PLATFORMS].filter((name) => !anySite.has(name)), []);
});

// M7: the form the link opens. GitHub fills a field in only when its id is the parameter's name.
test('the GitHub form exists, with a field for each of the link\'s parameters, and the diagnostics as a code block', () => {
  const link = new URL(R.buildUrl(R.fieldsOf(DIAGNOSTICS, OPTIONS)));
  const form = fs.readFileSync(path.join(ROOT, '.github/ISSUE_TEMPLATE', link.searchParams.get('template')), 'utf8');
  const ids = [...form.matchAll(/^    id: (.+)$/gm)].map((m) => m[1].trim());
  assert.deepEqual(ids, [...link.searchParams.keys()].filter((key) => key !== 'template' && key !== 'title'));
  assert.match(form, /id: diagnostics\r?\n(?:      .*\r?\n|    attributes:\r?\n)*      render: text/);
  assert.match(form, /^labels: \["broken-site"\]/m);
});

// The cap is for the URL as the browser opens it. Chrome writes ' in a query as %27 (the
// WHATWG special-query percent-encode set), so the link carries it that way already: the URL
// opened is the link itself.
test("F2: the link is at most 6,000 characters as the browser opens it, with apostrophes in what happened and in the diagnostics", () => {
  const made = plain(R.fieldsOf(DIAGNOSTICS, OPTIONS));
  const cases = [
    // Both long: the diagnostics are cut at a line; what happened stays whole.
    { whatHappened: "It's broken, I can't pay. ".repeat(38), diagnostics: "it's\n".repeat(2000), cut: 'diagnostics' },
    // What happened too long even alone: the diagnostics go, and it is cut too.
    { whatHappened: "'".repeat(2500), diagnostics: "it's\n".repeat(10), cut: 'both' },
    // Short enough as opened: whole.
    { whatHappened: "'".repeat(1000), diagnostics: made.diagnostics, cut: 'none' },
  ];
  for (const { whatHappened, diagnostics, cut } of cases) {
    const link = R.buildUrl({ ...made, whatHappened, diagnostics });
    const opened = new URL(link).href;
    assert.ok(opened.length <= 6000, `${cut}: ${opened.length} characters as opened`);
    assert.equal(opened, link, `${cut}: the browser opens the link as it is`);
    assert.equal(link.includes("'"), false, cut);
    const params = paramsOf(link);
    if (cut === 'none') assert.deepEqual([params['what-happened'], params.diagnostics], [whatHappened, diagnostics]);
    if (cut === 'diagnostics') {
      assert.equal(params['what-happened'], whatHappened);
      assert.ok(params.diagnostics.endsWith('\n[truncated]'), params.diagnostics.slice(-30));
      assert.ok(opened.length > 5900, `${opened.length} characters: no more is cut than needed`);
    }
    if (cut === 'both') {
      assert.equal(params.diagnostics, '[truncated]');
      assert.ok(params['what-happened'].endsWith('\n[truncated]'), params['what-happened'].slice(-30));
    }
  }
});

test('buildUrl uses the field ids site, version, what-happened and diagnostics, and stays within 6000 characters, truncated with a note', () => {
  const fields = plain(R.fieldsOf(DIAGNOSTICS, { ...OPTIONS, includeNames: true }));
  const url = R.buildUrl(fields);
  assert.ok(url.startsWith(`${ISSUE}&`), url);
  const params = paramsOf(url);
  assert.deepEqual(Object.keys(params), ['template', 'title', 'site', 'version', 'what-happened', 'diagnostics']);
  assert.deepEqual(params, {
    template: 'broken-site.yml',
    title: 'Broken site: example.co.uk',
    site: 'example.co.uk',
    version: '1.1.2',
    'what-happened': 'The cart stays empty.',
    // The form's diagnostics field shows it as a code block itself (render: text): no fence.
    diagnostics: fields.diagnostics,
  });
  assert.equal(url.includes('truncated'), false, 'a short report is whole');

  // Long diagnostics are cut first, at a line, ending in the note; what happened stays whole.
  const long = {
    events: Array.from({ length: 50 }, (_, i) => ({
      kind: 'engine', platform: `p${String(i).padStart(2, '0')}${'p'.repeat(38)}`, action: 'left-alone', why: 'w'.repeat(40), at: T0 + i * SEC,
    })),
    counts: [],
    names: Array.from({ length: 40 }, (_, i) => ({ name: `${String(i).padStart(2, '0')}${'n'.repeat(38)}`, at: T0 + i })),
  };
  const big = plain(R.fieldsOf(long, { ...OPTIONS, whatHappened: 'Checkout fails. '.repeat(20), includeNames: true }));
  assert.ok(encodeURIComponent(big.diagnostics).length > 6000, 'too long for one link');
  const cut = R.buildUrl(big);
  assert.ok(cut.length <= 6000, `${cut.length} characters`);
  assert.ok(cut.length > 5800, `${cut.length} characters: no more is cut than needed`);
  const cutParams = paramsOf(cut);
  assert.equal(cutParams['what-happened'], big.whatHappened);
  assert.ok(cutParams.diagnostics.endsWith('\n[truncated]'), cutParams.diagnostics.slice(-40));
  const kept = cutParams.diagnostics.slice(0, -'\n[truncated]'.length);
  assert.ok(big.diagnostics.startsWith(`${kept}\n`), 'the start is kept, whole lines');

  // What happened too long for the link even alone: the diagnostics go, then what happened is
  // cut too. Characters that take several bytes, and ones outside the BMP, are never split.
  for (const whatHappened of ['é'.repeat(3000), '😀'.repeat(2000)]) {
    const huge = plain(R.fieldsOf(long, { ...OPTIONS, whatHappened, includeNames: true }));
    const link = R.buildUrl(huge);
    assert.ok(link.length <= 6000, `${link.length} characters`);
    const hugeParams = paramsOf(link);
    assert.equal(hugeParams.diagnostics, '[truncated]');
    assert.ok(hugeParams['what-happened'].endsWith('\n[truncated]'));
    assert.ok(whatHappened.startsWith(hugeParams['what-happened'].slice(0, -'\n[truncated]'.length)));
    assert.equal(hugeParams.title, 'Broken site: example.co.uk');
  }
});

// OPEN_REPORT hands textOf and buildUrl the fields a page sent, not ones fieldsOf just made:
// whatever they hold, the site shows only in a site's shape and the title follows it, the
// version is a word, and the link stays within 6,000 characters.
test('textOf and buildUrl show the site, its title and the version only as fieldsOf makes them, whatever fields they are given', () => {
  const made = plain(R.fieldsOf(DIAGNOSTICS, OPTIONS));
  const given = {
    ...made,
    title: `Broken site: example.co.uk/cart?session=SECRET ${'t'.repeat(20000)}`,
    site: 'example.co.uk/cart?session=SECRET',
    version: `1.1.2 ${'v'.repeat(20000)}`,
  };
  const text = R.textOf(given);
  assert.ok(text.startsWith('Site: (not included)\nVersion: 1.1.2-vvvv'), text.slice(0, 80));
  assert.equal(text.includes('SECRET'), false);
  assert.ok(text.split('\n')[1].length <= 'Version: '.length + 40, 'the version is a word');

  const link = R.buildUrl(given);
  assert.ok(link.length <= 6000, `${link.length} characters`);
  const params = paramsOf(link);
  assert.deepEqual([params.title, params.site, params.version], ['Broken site', '(not included)', `1.1.2-${'v'.repeat(34)}`]);
  assert.equal(link.includes('SECRET'), false);
  // The fields fieldsOf made come out as they went in.
  assert.deepEqual(paramsOf(R.buildUrl(made)).title, 'Broken site: example.co.uk');
  assert.ok(R.textOf(made).startsWith('Site: example.co.uk\nVersion: 1.1.2\n'));
});
