import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/load.js';

const { CookieJarSitesModel: M } = loadScripts(['utils/status-copy.js', 'utils/sites-model.js'], {}, ['CookieJarSitesModel']);
const plain = (v) => JSON.parse(JSON.stringify(v));
const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();
const NOW = at(20, 10);
const entry = (site, over) => ({ site, you: false, synced: true, bannersOff: false, bannersSynced: true, auto: [], holds: [], ...over });
const PAUSES = [
  entry('again.test', { auto: [{ kind: 'banners', reason: 'auto-banner-loop', until: null, repeat: true }], names: ['<b>x</b>', '_fbp'] }),
  entry('auto.test', { auto: [{ kind: 'standDown', reason: 'auto-reloads', until: at(27, 9), repeat: false }] }),
  entry('hold.test', { holds: [{ kind: 'signin', until: at(20, 10, 40) }] }),
  entry('mine.test', { you: true, synced: false }),
  entry('off.test', { bannersOff: true }),
];
const DOMAINS = [{ domain: 'mine.test', overrides: { analytics: true, functional: false } }, { domain: 'rules.test', overrides: {} }];
const lines = (row) => row.lines.map(({ key, text, marks, actions }) => [key, text, marks, actions]);

test('rows: one row per site, the tab you came from first, then by name, each saying what applies with its buttons', () => {
  const rows = plain(M.rows(PAUSES, DOMAINS, { here: 'off.test', now: NOW }));
  assert.deepEqual(rows.map((r) => [r.site, r.here]), [['off.test', true], ['again.test', false], ['auto.test', false], ['hold.test', false], ['mine.test', false], ['rules.test', false]]);
  const by = Object.fromEntries(rows.map((r) => [r.site, r]));
  assert.deepEqual(lines(by['mine.test']), [
    ['you', 'Paused by you. Cookie Jar does nothing here until you resume.', ['not synced'], ['resume']],
    ['rules', 'Other kinds: as on every site.', [], ['edit-rules', 'remove']],
    ['waits', 'The rules wait while the site is paused.', [], []]]);
  assert.deepEqual(by['mine.test'].tags, [{ kind: 'analytics', text: 'Analytics allowed', choice: 'allow' }, { kind: 'functional', text: 'Functional deleted', choice: 'block' }]);
  assert.deepEqual(lines(by['auto.test']), [['auto-standDown', 'Paused automatically until 27 Dec: it kept reloading right after Cookie Jar acted.', [], ['resume']]]);
  assert.deepEqual(lines(by['again.test']), [
    ['auto-banners', 'Banner handling off automatically: its banner kept coming back.', ['breaks repeatedly'], ['resume']],
    ['names', 'Cookie names kept for a report: <b>x</b>, _fbp', [], ['copy-report']]]);
  assert.deepEqual(lines(by['hold.test']), [['hold-signin', 'Signing in: Cookie Jar stays out of the way until 10:40.', [], []]]);
  assert.deepEqual(lines(by['off.test']), [['banners', 'Banners left to you on this site.', [], ['turn-back-on']]]);
  assert.deepEqual(lines(by['rules.test']), [['rules', 'Every kind: as on every site.', [], ['edit-rules', 'remove']]]);
  assert.deepEqual(plain(M.counts(rows)), { all: 6, paused: 4, rules: 2, banners: 1 });
  // The bold start of each line (the mockup's .why b): the state's name, or none.
  assert.deepEqual(rows.flatMap((r) => r.lines.map((l) => [l.key, l.lead])), [['banners', 'Banners left to you'],
    ['auto-banners', 'Banner handling off automatically'], ['names', null], ['auto-standDown', 'Paused automatically'],
    ['hold-signin', 'Signing in'], ['you', 'Paused by you'], ['rules', null], ['waits', null], ['rules', null]]);
  assert.ok(rows.every((r) => r.lines.every((l) => l.lead === null || l.text.startsWith(l.lead))), 'a lead is the start of its text');
});

test('rows: one Resume per row; a call with no end; all four kinds set', () => {
  const [both] = plain(M.rows([entry('both.test', { you: true, auto: [{ kind: 'standDown', reason: 'auto-redirect-loop', until: null, repeat: false }] })], [], { here: null, now: NOW }));
  assert.deepEqual(both.lines.map((l) => l.actions), [['resume'], []]);
  const [call] = plain(M.rows([entry('call.test', { holds: [{ kind: 'live', until: null }] })], [], { here: null, now: NOW }));
  assert.deepEqual([call.lines[0].lead, call.lines[0].text], ['In a call or full screen', 'In a call or full screen: Cookie Jar stays out of the way until it ends.']);
  const [all] = plain(M.rows([], [{ domain: 'all.test', overrides: { tracking: false, advertising: false, analytics: true, functional: true } }], { here: null, now: NOW }));
  assert.equal(all.lines[0].text, '');
  assert.equal(all.tags.length, 4);
  assert.equal(plain(M.rows([], [], { here: 'none.test', now: NOW })).length, 0, 'the tab you came from shows only when it is in the list');
});

test('until: the time on the same day, else the date', () => {
  assert.deepEqual([M.until(at(20, 10, 40), NOW), M.until(at(27, 9), NOW)], ['10:40', '27 Dec']);
});

// Review Focus 2.
test('filter: capitals, spaces and a pasted address find the site; the tabs filter what Find leaves', () => {
  const rows = M.rows([entry('zara.com', { you: true }), entry('zalando.de', { bannersOff: true })], [], { here: null, now: NOW });
  for (const typed of ['  Zara.COM ', 'https://www.zara.com/es/', 'zar']) assert.deepEqual(plain(M.filter(rows, { tab: 'all', query: typed }).map((r) => r.site)), ['zara.com'], typed);
  assert.deepEqual([M.query('  Zara.COM '), M.query('https://www.zara.com/es/')], ['zara.com', 'zara.com']);
  assert.deepEqual(plain(M.filter(rows, { tab: 'banners', query: 'za' }).map((r) => r.site)), ['zalando.de']);
  assert.deepEqual(plain(M.counts(M.filter(rows, { tab: 'all', query: 'zara' }))), { all: 1, paused: 1, rules: 0, banners: 0 });
});
