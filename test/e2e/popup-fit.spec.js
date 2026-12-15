// The popup's fit (spec 5.2): in every state its status area can show, the 374x353 popup's
// body does not scroll, the rows stay 8 px apart, nothing passes x = 330, the owner's
// alignments hold, and the status and its note take at most two lines each. The worker's
// GET_SITE_STATUS reply is stubbed, as snooze.spec.js's popup-unhandled-action does, with
// each case's reasons, actions and notes. FIT_ONLY (a substring of a case's name) runs a
// slice of the matrix while it is built; the full matrix is the default.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './server.js';
import { prepareExtension, launch } from './harness.js';

const WIDTH = 374;
const HEIGHT = 353;
const LONG_SITE = 'a'.repeat(30) + 'b'.repeat(28) + '.test';
const SHORT_SITE = 'zara.com';
const FIT_ONLY = process.env.FIT_ONLY || '';
// The fields of the status that a case writes.
const STUBBED = ['site', 'incognito', 'mode', 'reasons', 'actions', 'notes', 'paused', 'split'];

// utils/policy.js's ORDER, which is the order a status lists its reasons in.
const ORDER = ['needs-reload', 'snoozed', 'paused-by-you', 'auto-reloads', 'auto-redirect-loop', 'auto-banner-loop',
  'auto-page-covered', 'auto-page-locked', 'tab-unknown', 'local-site', 'signin-page', 'signin-hold', 'live-session',
  'presenting', 'site-banners-off-by-you', 'banners-off-by-you', 'cookies-off-by-you'];
const SETTINGS = ['banners-off-by-you', 'cookies-off-by-you'];
const STAND_DOWN = new Set(['needs-reload', 'snoozed', 'paused-by-you', 'auto-reloads', 'auto-redirect-loop', 'tab-unknown',
  'local-site', 'signin-page', 'signin-hold', 'live-session', 'not-web', 'no-access']);
const BANNERS_OFF = new Set(['auto-banner-loop', 'auto-page-covered', 'auto-page-locked', 'presenting',
  'site-banners-off-by-you', 'banners-off-by-you']);
const TIMED = new Set(['snoozed', 'signin-hold', 'live-session', 'presenting']);
const AUTOS = new Set(['auto-reloads', 'auto-redirect-loop', 'auto-banner-loop', 'auto-page-covered', 'auto-page-locked']);

// [name, reason entry]: the cases' reasons.
const REASONS = [
  'active', 'needs-reload', 'snoozed', 'paused-by-you', 'auto-reloads', 'auto-redirect-loop', 'auto-banner-loop',
  'auto-page-covered', 'auto-page-locked', 'tab-unknown', 'local-site', 'signin-page', 'signin-page:structural',
  'signin-hold', 'live-session', 'presenting', 'site-banners-off-by-you', 'not-web', 'no-access',
];
const NOTES = [
  ['none', null],
  ...['typing', 'paused', 'snoozed', 'holding'].map((why) => [`left-alone-${why}`, { kind: 'left-alone', why }]),
  ['answered', { kind: 'answered', at: Date.UTC(2026, 11, 12, 12), platform: 'x', action: 'choose-again' }],
  ['no-banner-back', { kind: 'no-banner-back' }],
  ['also-holding', { kind: 'also-holding', sites: ['one.test', 'two.test', LONG_SITE, 'four.test', 'five.test'] }],
  ['incognito-reset', { kind: 'incognito-reset' }],
];

let server;
let ctx;

before(async () => {
  server = await startServer();
  ctx = await launch({ extensionDir: await prepareExtension() });
});

after(async () => {
  try {
    await ctx?.close();
  } finally {
    await server?.close();
  }
});

// The cases of one rows state, each {name, status, more, hasMore}: every reason, incognito
// or not, short site or long, note, with More or without. actionsOf: CookieJarPolicy.ACTIONS.
function casesFor(actionsOf, tomorrow) {
  const cases = [];
  for (const key of REASONS) {
    const [reason, flavour] = key.split(':');
    const structural = flavour === 'structural';
    const webless = reason === 'not-web' || reason === 'no-access';
    for (const incognito of [false, true]) {
      for (const [siteName, site] of webless ? [['no-site', null]] : [['short', SHORT_SITE], ['long', LONG_SITE]]) {
        for (const [noteName, note] of NOTES) {
          for (const withMore of webless ? [false] : [false, true]) {
            const entry = (r, extra = {}) => ({ reason: r, ...(TIMED.has(r) ? { until: tomorrow } : {}), ...(AUTOS.has(r) ? { shown: false } : {}), ...extra });
            const reasons = reason === 'active' ? [] : [entry(reason, structural ? { structural: true } : {})];
            const notes = note ? [note] : [];
            if (withMore) {
              const next = ORDER.slice(ORDER.indexOf(reason) + 1).find((r) => !SETTINGS.includes(r));
              if (reason !== 'active' && next) {
                reasons.push(entry(next));
              } else {
                const extra = note && note.kind === 'incognito-reset' ? { kind: 'no-banner-back' } : { kind: 'incognito-reset' };
                if (!note) notes.push({ kind: 'no-banner-back' });
                notes.push(extra);
              }
            }
            reasons.push(...SETTINGS.map((r) => entry(r)));
            const actions = reasons.flatMap((r) => (r.structural ? ['not-signing-in'] : actionsOf[r.reason])
              .map((action) => ({ reason: r.reason, action })));
            const real = reasons.map((r) => r.reason);
            const mode = real.some((r) => STAND_DOWN.has(r)) ? 'stand-down' : real.some((r) => BANNERS_OFF.has(r)) ? 'banners-off' : 'active';
            cases.push({
              name: `${key} incognito=${incognito} site=${siteName} note=${noteName} more=${withMore}`,
              status: { site, incognito, mode, reasons, actions, notes, paused: real.includes('paused-by-you'), split: null },
              withMore,
            });
          }
        }
      }
    }
  }
  return cases.filter((c) => c.name.includes(FIT_ONLY));
}

// Measured in the popup after render(): everything a case checks, as numbers and lists.
// The popup renders by itself too, and a render the previous case began can overtake ours:
// render until the status on screen is the case's (want: everything the stub writes, in
// STUBBED's order). A case still not shown after the tries is a failure (stale).
const measure = ([want, STUBBED]) => (async () => {
  const same = () => JSON.stringify(STUBBED.map((key) => status[key])) === want;
  for (let tries = 0; tries < 10 && (tries === 0 || !same()); tries++) await render();
  const box = (el) => el.getBoundingClientRect();
  const body = document.getElementById('widgetBody');
  const rows = [...document.querySelectorAll('#rows .toggle-row')];
  const rects = rows.map(box);
  // How many line boxes el's content takes: the client rects of its visible text (a Range
  // over each text node) and of its buttons, two on one line when their vertical centres
  // are less than 8 px apart.
  const linesOf = (el) => {
    const found = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.textContent.trim() || node.parentElement.closest('.status-broken-space, .sr-only, button')) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      found.push(...range.getClientRects());
    }
    for (const button of el.querySelectorAll('button')) found.push(box(button));
    const centres = found.filter((r) => r.width > 0).map((r) => r.top + r.height / 2).sort((a, b) => a - b);
    const lines = [];
    for (const centre of centres) {
      if (!lines.length || centre - lines[lines.length - 1] >= 8) lines.push(centre);
    }
    return lines.length;
  };
  const note = document.querySelector('#statusNotes .status-note');
  const row = document.querySelector('#statusRows .status-row');
  const broken = document.getElementById('btnBroken');
  const twin = row.querySelector('.status-broken-space');
  const view = CookieJarStatusView.forPopup(status, { keptPaused, handles: hasButton, now: Date.now() });
  const settingsTexts = [...CookieJarStatus.SETTINGS_REASONS].flatMap((reason) => [true, false]
    .map((others) => CookieJarStatus.text(reason, { site: status.site, others })));
  const shown = body.innerText.toLowerCase();
  return {
    scroll: body.scrollHeight - body.clientHeight,
    gaps: rects.slice(1).map((r, i) => r.top - rects[i].bottom),
    heights: rects.map((r) => r.height),
    inactive: rows.map((r) => r.classList.contains('inactive')),
    past: [...document.querySelectorAll('.status-line *, .status-notes *')]
      .filter((el) => !el.closest('.sr-only') && el.getClientRects().length && box(el).right > 330.5)
      .map((el) => el.id || el.className),
    sideways: body.scrollWidth - body.clientWidth,
    dot: box(row.querySelector('.status-dot')).left,
    broken: box(broken).right,
    brokenTop: box(broken).top,
    rowTop: box(row).top,
    brokenWidth: box(broken).width,
    twinWidth: twin ? box(twin).width : null,
    snooze: box(document.getElementById('btnSnooze')).left,
    statusLines: linesOf(row),
    noteLines: note ? linesOf(note) : 0,
    text: row.querySelector('.status-text')?.textContent ?? null,
    actions: [...row.querySelectorAll('.status-action')].map((b) => b.dataset.action),
    more: Boolean(document.getElementById('btnMore')),
    view: { text: view.text, actions: view.actions, more: view.more },
    settingsShown: settingsTexts.filter((s) => shown.includes(s.toLowerCase())),
    stale: !same(),
  };
})();

function check(m, c, inactive) {
  const problems = [];
  if (m.stale) return ['stale (the popup never showed this case)'];
  const near = (value, want, what) => { if (Math.abs(value - want) > 0.5) problems.push(`${what} ${value}, wanted ${want}`); };
  if (m.scroll > 0) problems.push(`body scrolls ${m.scroll} px`);
  m.gaps.forEach((gap, i) => { if (gap < 8) problems.push(`rows ${i + 1} and ${i + 2} are ${gap} px apart`); });
  if (m.past.length) problems.push(`passes x = 330: ${m.past.join(', ')}`);
  if (m.sideways > 0) problems.push(`scrolls sideways ${m.sideways} px`);
  near(m.dot, 44, 'dot left');
  near(m.broken, 330, 'Something broken? right');
  near(m.snooze, 44, 'Snooze left');
  near(m.brokenTop, m.rowTop, 'Something broken? top vs the first line');
  if (m.twinWidth === null) problems.push('no hidden twin');
  else near(m.twinWidth, m.brokenWidth, 'twin width vs Something broken?');
  if (m.statusLines > 2) problems.push(`status takes ${m.statusLines} lines`);
  if (m.noteLines > 2) problems.push(`note takes ${m.noteLines} lines`);
  if (m.text !== m.view.text) problems.push(`shows "${m.text}", forPopup says "${m.view.text}"`);
  if (JSON.stringify(m.actions) !== JSON.stringify(m.view.actions)) problems.push(`buttons ${m.actions}, forPopup says ${m.view.actions}`);
  if (m.more !== m.view.more) problems.push(`More ${m.more}, forPopup says ${m.view.more}`);
  if (c.withMore && !m.view.more) problems.push('a More case that forPopup gives no More');
  if (m.settingsShown.length) problems.push(`settings text shows: ${m.settingsShown.join('; ')}`);
  if (JSON.stringify(m.inactive) !== JSON.stringify(inactive ? [false, true, true] : [false, false, false])) problems.push(`rows inactive: ${m.inactive}`);
  if (inactive) m.heights.forEach((h, i) => { if (Math.abs(h - m.heights[0]) > 0.5) problems.push(`row ${i + 1} is ${h} px, the banners row ${m.heights[0]}`); });
  return problems;
}

// The whole matrix, once with the rows active and once with Apply automatically off.
async function sweep(popup, actionsOf, tomorrow, inactive, failures) {
  await ctx.sw.evaluate(async (off) => {
    const { preferences } = await chrome.storage.sync.get('preferences');
    await chrome.storage.sync.set({ preferences: { ...CookiePrefs.mergePrefs(preferences), autoApply: !off } });
  }, inactive);
  const cases = casesFor(actionsOf, tomorrow);
  const started = Date.now();
  for (const c of cases) {
    await ctx.sw.evaluate((s) => { self.__fitStatus = s; }, c.status);
    const m = await popup.evaluate(measure, [JSON.stringify(STUBBED.map((key) => c.status[key])), STUBBED]);
    for (const problem of check(m, c, inactive)) failures.push(`[${inactive ? 'inactive' : 'active'}] ${c.name}: ${problem}`);
  }
  console.log(`popup-fit rows ${inactive ? 'inactive' : 'active'}: ${cases.length} cases in ${((Date.now() - started) / 1000).toFixed(0)} s`);
}

test('popup-fit (5.2): in every state the body does not scroll, the rows stay 8 px apart, nothing passes x = 330, the alignments hold, and the status and its note take at most two lines each', { timeout: 600000 }, async (t) => {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('fit.test', '/plain.html'));
  const actionsOf = await ctx.sw.evaluate(() => JSON.parse(JSON.stringify(CookieJarPolicy.ACTIONS)));
  await ctx.sw.evaluate(() => {
    self.__realHandle = self.__realHandle || CJMessages.handle;
    const real = self.__realHandle;
    CJMessages.handle = async (msg, sender) => (msg && msg.type === 'GET_SITE_STATUS'
      ? { ...await real(msg, sender), ...self.__fitStatus }
      : real(msg, sender));
  });
  t.after(() => ctx.sw.evaluate(() => {
    if (self.__realHandle) CJMessages.handle = self.__realHandle;
    delete self.__realHandle;
    delete self.__fitStatus;
  }));
  const original = await ctx.sw.evaluate(async () => (await chrome.storage.sync.get('preferences')).preferences);
  t.after(() => ctx.sw.evaluate((p) => (p ? chrome.storage.sync.set({ preferences: p }) : chrome.storage.sync.remove('preferences')), original));

  await page.bringToFront();
  const opened = ctx.context.waitForEvent('page', { predicate: (p) => p.url().endsWith('/popup/popup.html') });
  await ctx.sw.evaluate(() => chrome.tabs.create({ url: chrome.runtime.getURL('popup/popup.html'), active: false }));
  const popup = await opened;
  const errors = [];
  popup.on('pageerror', (err) => errors.push(err.message));
  popup.on('console', (message) => { if (message.type() === 'error') errors.push(message.text()); });
  t.after(() => popup.close());
  await popup.setViewportSize({ width: WIDTH, height: HEIGHT });
  await popup.waitForSelector('#statusRows .status-row');

  // Every timed reason ends at the end, in the next 8 days and not today, whose clock text
  // ("Wed 14:32", CookieJarStatus.clock) is the widest in the status text's own font: the
  // weekday and the digits change width, so any other end could pass on one day and fail on
  // another. This is the worst case of every end a timed reason can show on another day.
  // The status font is a web font (Fredoka, font-display: swap): neither a canvas nor the
  // first measures wait for it, so it is loaded first, and the test fails if it is not, as
  // a fallback font would make every width here, and the proof, meaningless.
  const tomorrow = await popup.evaluate(async () => {
    const style = getComputedStyle(document.querySelector('.status-text'));
    const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    const faces = await document.fonts.load(font);
    await document.fonts.ready;
    if (!style.fontFamily.includes('Fredoka') || !document.fonts.check(font)
      || !faces.some((face) => face.family.includes('Fredoka') && face.status === 'loaded')) {
      throw new Error(`the status font is not loaded: ${font}`);
    }
    const context = document.createElement('canvas').getContext('2d');
    context.font = font;
    const now = Date.now();
    const start = Math.ceil(now / 60000) * 60000;
    let widest = { width: -1, at: 0 };
    for (let minute = 0; minute < 8 * 24 * 60; minute++) {
      const at = start + minute * 60000;
      if (new Date(at).toDateString() === new Date(now).toDateString()) continue;
      const width = context.measureText(CookieJarStatus.clock(at, now)).width;
      if (width > widest.width) widest = { width, at };
    }
    return widest.at;
  });
  console.log(`popup-fit: timed reasons end ${new Date(tomorrow).toString()}`);
  const failures = [];
  await sweep(popup, actionsOf, tomorrow, false, failures);
  await sweep(popup, actionsOf, tomorrow, true, failures);
  for (const e of errors) failures.push(`popup error: ${e}`);
  // The failures by kind first (their numbers stripped), then each.
  const kinds = new Map();
  for (const f of failures) {
    const kind = f.replace(/^\[\w+\] .*?(?:more=(?:true|false))?: /, '').replace(/[\d.]+/g, '#');
    kinds.set(kind, (kinds.get(kind) || 0) + 1);
  }
  if (kinds.size) console.log([...kinds].map(([k, n]) => `${n} x ${k}`).join('\n'));
  assert.deepEqual(failures, []);
});
