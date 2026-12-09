// The broken-site report (CookieJarReport, utils/report.js; spec 5.10, stories F3, F7, M7): its
// text in a fixed order (site, version, what happened, diagnostics), the diagnostics in a
// fenced text block, only the registrable domain, cookie names only when ticked and never a
// value, and the GitHub link that pre-fills the issue form's fields, 6,000 characters at most.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/load.js';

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
