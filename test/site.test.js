import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/load.js';

const { CookieJarSite: S } = loadScripts(['vendor/tldts/tldts.bundle.js', 'utils/site.js'], {}, ['CookieJarSite']);

const rows = [ // [input, siteOf, isLocal, isPublic]
  ['https://www.hackerrank.com/test', 'hackerrank.com', false, true],
  ['.www.example.co.uk', 'example.co.uk', false, true],
  ['https://Example.COM:8443/x', 'example.com', false, true],
  ['a.github.io', 'a.github.io', false, true], ['b.github.io', 'b.github.io', false, true],
  ['http://[::1]:3000/', '::1', true, false], ['[fd12::1]', 'fd12::1', true, false],
  ['fe80::1', 'fe80::1', true, false], ['LOCALHOST', 'localhost', true, false],
  ['localhost.', 'localhost', true, false], ['app.localhost', 'app.localhost', true, false],
  ['printer.local.', 'printer.local', true, false], ['192.168.1.10:8080', '192.168.1.10', true, false],
  ['172.20.0.1', '172.20.0.1', true, false], ['172.32.0.1', '172.32.0.1', false, false],
  ['8.8.8.8', '8.8.8.8', false, false], ['nas', 'nas', true, false],
  ['shop.test', 'shop.test', false, true], ['www.shop.test', 'shop.test', false, true],
  ['example.internal', 'example.internal', false, false], ['x.home.arpa', 'x.home.arpa', false, false],
];
for (const [input, site, local, pub] of rows) test(`site table: ${input}`, () => {
  assert.equal(S.siteOf(input), site); assert.equal(S.isLocal(input), local); assert.equal(S.isPublic(input), pub);
});
test('normaliseSiteInput', () => {
  assert.equal(S.normaliseSiteInput('https://www.Example.com:8080/path'), 'example.com');
  for (const bad of ['*.example.com', 'co.uk', 'github.io', '', '  ']) assert.equal(S.normaliseSiteInput(bad), null);
  assert.equal(S.normaliseSiteInput('localhost:3000'), 'localhost');
});

test('hostOf accepts hosts, URLs, cookie domains and IPv6 forms', () => {
  assert.equal(S.hostOf('.Example.com.'), 'example.com');
  assert.equal(S.hostOf('[::1]:3000'), '::1');
  assert.equal(S.hostOf('fe80::1'), 'fe80::1');
  assert.equal(S.hostOf('example.com:8080'), 'example.com');
  assert.equal(S.hostOf('http://user@Example.com/p?q=1'), 'example.com');
  for (const bad of ['chrome://extensions', 'file:///C:/x.txt', 'about:blank', '', null, undefined, 42]) {
    assert.equal(S.hostOf(bad), null, String(bad));
  }
  assert.equal(S.siteOf('about:blank'), null);
});

test('sameSite compares sites and rejects nulls', () => {
  assert.equal(S.sameSite('www.example.com', 'https://example.com/x'), true);
  assert.equal(S.sameSite('a.github.io', 'b.github.io'), false);
  assert.equal(S.sameSite('about:blank', 'about:blank'), false);
});

test('isLocal covers the spec ranges by number, not string prefix', () => {
  for (const h of ['127.0.0.1', '127.9.9.9', '10.1.2.3', '172.16.0.1', '172.31.255.1', '192.168.0.1',
    '169.254.1.1', 'fe80::1', 'febf::1', 'fc00::1', 'fdff::1', '::1', '::ffff:192.168.0.1', 'x.local', 'a.b.localhost']) {
    assert.equal(S.isLocal(h), true, h);
  }
  for (const h of ['172.15.0.1', '172.32.0.1', '192.169.0.1', '11.0.0.1', 'fec0::1', 'fb00::1', '::ffff:8.8.8.8',
    '10.1.2.300', 'localhost.com', 'mylocal.com']) {
    assert.equal(S.isLocal(h), false, h);
  }
});

test('isPublic is false for private suffixes and IPs', () => {
  for (const h of ['x.corp', 'x.lan', 'x.internal', 'x.home.arpa', '1.2.3.4', 'nas']) assert.equal(S.isPublic(h), false, h);
  assert.equal(S.isPublic('about:blank'), false);
});

test('throws a clear error when the tldts bundle is missing', () => {
  const { CookieJarSite: bare } = loadScripts(['utils/site.js'], {}, ['CookieJarSite']);
  assert.throws(() => bare.siteOf('example.com'), /tldts bundle not loaded/);
});
