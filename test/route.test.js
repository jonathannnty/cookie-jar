import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/load.js';

const { CookieJarRoute: R } = loadScripts(['utils/route.js'], { URLSearchParams }, ['CookieJarRoute']);
const plain = (v) => JSON.parse(JSON.stringify(v));

test('parse: no hash is Home; panel=site and panel=contact&report=1 still work; a plain panel=contact does not', () => {
  assert.deepEqual(plain(R.parse('', '')), { section: 'home', from: null });
  assert.deepEqual(plain(R.parse('', '?from=12&panel=site')), { section: 'home', site: true, from: 12 });
  assert.deepEqual(plain(R.parse('', '?panel=contact&report=1&from=7')), { section: 'help', report: true, from: 7 });
  assert.deepEqual(plain(R.parse('', '?panel=contact')), { section: 'home', from: null });
  assert.deepEqual(plain(R.parse('#', '?from=abc')), { section: 'home', from: null });
  assert.deepEqual(plain(R.parse('', '?from=-3')), { section: 'home', from: null });
});

test('parse: a hash names the section and wins over panel; an unknown one is Home', () => {
  assert.deepEqual(plain(R.parse('#statistics', '?from=3&panel=site')), { section: 'statistics', from: 3 });
  assert.deepEqual(plain(R.parse('#sites', '?panel=contact&report=1')), { section: 'sites', from: null });
  assert.deepEqual(plain(R.parse('#nowhere', '')), { section: 'home', from: null });
  assert.deepEqual(plain(R.parse('#terms', '')), { section: 'terms', from: null });
});

test('parse: Statistics views and periods; By website has none; unknown ones are dropped', () => {
  assert.deepEqual(plain(R.parse('#statistics/over-time/30-days', '')), { section: 'statistics', view: 'over-time', period: '30-days', from: null });
  assert.deepEqual(plain(R.parse('#statistics/breakdown', '')), { section: 'statistics', view: 'breakdown', from: null });
  assert.deepEqual(plain(R.parse('#statistics/by-website/7-days', '')), { section: 'statistics', view: 'by-website', from: null });
  assert.deepEqual(plain(R.parse('#statistics/pie/7-days', '')), { section: 'statistics', from: null });
  assert.deepEqual(plain(R.parse('#statistics/over-time/year', '')), { section: 'statistics', view: 'over-time', from: null });
});

test('parse: Settings and Help parts', () => {
  assert.deepEqual(plain(R.parse('#settings/backup', '')), { section: 'settings', part: 'backup', from: null });
  assert.deepEqual(plain(R.parse('#settings/nothing', '')), { section: 'settings', from: null });
  assert.deepEqual(plain(R.parse('#help/kinds', '')), { section: 'help', part: 'kinds', from: null });
  assert.deepEqual(plain(R.parse('#sites/backup', '')), { section: 'sites', from: null });
});

test('toHash writes what parse reads', () => {
  for (const hash of ['#home', '#statistics/by-website', '#statistics/over-time/90-days', '#statistics/breakdown/today',
    '#sites', '#settings', '#settings/history', '#help', '#help/kinds', '#terms', '#privacy']) {
    assert.equal(R.toHash(R.parse(hash, '')), hash);
  }
  assert.equal(R.toHash({ section: 'statistics' }), '#statistics');
  assert.equal(R.toHash({ section: 'statistics', view: 'by-website', period: '7-days' }), '#statistics/by-website');
});
