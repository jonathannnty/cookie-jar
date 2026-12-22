// The popup's fit (spec 5.2): in every state its status area can show, with the rows active
// or inactive or a one-time notice in their place, the 374x353 popup's body does not scroll,
// the rows stay 8 px apart, nothing passes x = 330, the owner's alignments hold, and the
// status and its note take at most two lines each. The worker's
// GET_SITE_STATUS reply is stubbed, as snooze.spec.js's popup-unhandled-action does, with
// each case's reasons, actions and notes. FIT_ONLY (a substring of a case's name) runs a
// slice of the matrix while it is built; the full matrix is the default.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './server.js';
import { prepareExtension, launch } from './harness.js';

const WIDTH = 374;
const HEIGHT = 353;
// The site names, which paused-by-you's text and the Also holding note show (no other text
// names the site). The popup draws a name at most its window's cap wide in the status font
// (popup.js's SITE_WIDTHS and fitSite), shortened in the middle when it is wider. Two names
// bound every one it can draw; each is built once the status font has loaded, from widths
// measured in it:
// - whole: the widest name the popup draws whole in that window (wholeSiteOf), within 1 px
//   of the cap (the test checks both), with no place in it where a line can break;
// - long: 58 of the widest character a host name can have (a to z, 0 to 9, "-") and
//   ".test", 63 characters, which the popup shortens to "head…tail", at most the cap wide.
// Any name the popup draws is at most the cap wide, so within 1 px of whole, and can break
// at least where whole can (a shortened name's "…" and a "-" are places to break). Lines
// break greedily, so a narrower name, or one with more places to break, never takes more
// lines: these cases bound every real site name, to that 1 px (popup.js leaves each cap
// about 6 px below what fits).
const longSiteOf = (char) => `${char.repeat(58)}.test`;
// In the popup: the widest name of a to z and 0 to 9, then ".test", of at most 30
// characters, whose width(name) is at most cap: the widest character while four more of it
// would fit, after the widest set of up to four characters that fits in what is left (in
// front, so the widest character, not one that kerns with it, comes before ".test").
const wholeSiteOf = ([char, cap]) => {
  const context = document.createElement('canvas').getContext('2d');
  const style = getComputedStyle(document.querySelector('.status-text'));
  context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const width = (text) => context.measureText(text).width;
  const fits = (name) => name.length <= 30 && width(name) <= cap;
  let stem = '';
  while (fits(`${stem}${char.repeat(4)}.test`)) stem += char;
  const ends = ['', ...'abcdefghijklmnopqrstuvwxyz0123456789'];
  let best = { name: `${stem}.test`, width: width(`${stem}.test`) };
  for (let a = 0; a < ends.length; a++) for (let b = a; b < ends.length; b++) {
    for (let c = b; c < ends.length; c++) for (let d = c; d < ends.length; d++) {
      const name = `${ends[a]}${ends[b]}${ends[c]}${ends[d]}${stem}.test`;
      if (name.length > 30) continue;
      const w = width(name);
      if (w <= cap && w > best.width) best = { name, width: w };
    }
  }
  return best;
};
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
// [name, note]: the cases' notes. The answered note is of answeredAt, the day whose note is
// the widest (the test's). Also holding names its first two sites, the case's site twice here
// (the long site where the page has none), so the popup draws both, then " and 3 more".
const notesFor = (site, answeredAt) => [
  ['none', null],
  ...['typing', 'paused', 'snoozed', 'holding'].map((why) => [`left-alone-${why}`, { kind: 'left-alone', why }]),
  ['answered', { kind: 'answered', at: answeredAt, platform: 'x', action: 'choose-again' }],
  ['no-banner-back', { kind: 'no-banner-back' }],
  ['also-holding', { kind: 'also-holding', sites: [site, site, 'three.test', 'four.test', 'five.test'] }],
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
// or not, the whole site or the long one, note, with More or without. actionsOf:
// CookieJarPolicy.ACTIONS. worst: {end, answered, long, whole: {regular, incognito}}, the
// test's widest end time, answered date and site names.
function casesFor(actionsOf, worst) {
  const tomorrow = worst.end;
  const cases = [];
  for (const key of REASONS) {
    const [reason, flavour] = key.split(':');
    const structural = flavour === 'structural';
    const webless = reason === 'not-web' || reason === 'no-access';
    for (const incognito of [false, true]) {
      const whole = worst.whole[incognito ? 'incognito' : 'regular'];
      for (const [siteName, site] of webless ? [['no-site', null]] : [['whole', whole], ['long', worst.long]]) {
        for (const [noteName, note] of notesFor(site || worst.long, worst.answered)) {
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

// The states each case is measured in: the rows active; the rows inactive (Apply
// automatically off); and each one-time notice in place of the rows (popup.js's
// renderNotices): the first-open view, while notices.firstOpen is unset, and the notice that
// banners stay visible, while notices.bannersVisible is 'pending'. notices: what the state
// stores; notice: the id of the notice it shows.
const STATES = [
  { name: 'active', inactive: false, notices: { firstOpen: 'shown' }, notice: null },
  { name: 'inactive', inactive: true, notices: { firstOpen: 'shown' }, notice: null },
  { name: 'first-open', inactive: false, notices: {}, notice: 'firstOpen' },
  { name: 'banners-notice', inactive: false, notices: { firstOpen: 'shown', bannersVisible: 'pending' }, notice: 'noticeBanners' },
];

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
      if (!node.textContent.trim() || node.parentElement.closest('.sr-only, button')) continue;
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
  const middle = (el) => (box(el).top + box(el).bottom) / 2;
  const shownNotice = [...document.querySelectorAll('.notice')].find((n) => !n.classList.contains('hidden'));
  const view = statusView();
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
    brokenShown: !broken.classList.contains('hidden') && broken.getClientRects().length > 0,
    brokenInStatus: document.getElementById('statusLine').contains(broken),
    brokenMiddle: middle(broken),
    snoozeMiddle: middle(document.getElementById('btnSnooze')),
    brokenLeft: box(broken).left,
    snoozeRight: box(document.getElementById('btnSnooze')).right,
    brokenTop: box(broken).top,
    noticeBottom: shownNotice ? box(shownNotice).bottom : null,
    snooze: box(document.getElementById('btnSnooze')).left,
    statusLines: linesOf(row),
    noteLines: note ? linesOf(note) : 0,
    text: row.querySelector('.status-text')?.textContent ?? null,
    actions: [...row.querySelectorAll('.status-action')].map((b) => b.dataset.action),
    more: Boolean(document.getElementById('btnMore')),
    view: { text: view.text, actions: view.actions, more: view.more },
    settingsShown: settingsTexts.filter((s) => shown.includes(s.toLowerCase())),
    // The one-time notice that shows, if one does: its id, its height, and the height its
    // content needs (its children, the gaps between them and its padding).
    notice: (() => {
      const el = [...document.querySelectorAll('.notice')].find((n) => !n.classList.contains('hidden'));
      if (!el) return null;
      const style = getComputedStyle(el);
      const kids = [...el.children];
      const need = kids.reduce((sum, kid) => sum + box(kid).height, 0) + parseFloat(style.rowGap) * (kids.length - 1)
        + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom);
      return { id: el.id, height: box(el).height, need };
    })(),
    rowsShown: !document.getElementById('rows').classList.contains('hidden'),
    snoozeShown: !document.getElementById('snoozeRow').classList.contains('hidden'),
    stale: !same(),
  };
})();

function check(m, c, state) {
  const problems = [];
  if (m.stale) return ['stale (the popup never showed this case)'];
  const near = (value, want, what) => { if (Math.abs(value - want) > 0.5) problems.push(`${what} ${value}, wanted ${want}`); };
  if (m.scroll > 0) problems.push(`body scrolls ${m.scroll} px`);
  if (state.notice) {
    // A notice shows in place of the rows and Snooze, which are hidden: the 8 px between the
    // rows, their looks and Snooze's place do not apply while it shows.
    if (m.notice?.id !== state.notice) problems.push(`shows notice ${m.notice?.id}, wanted ${state.notice}`);
    if (m.rowsShown || m.snoozeShown) problems.push('the rows or Snooze show beside the notice');
    // "Something broken?" stays, on the jar's last line, under the notice.
    if (m.noticeBottom !== null && m.brokenTop < m.noticeBottom - 0.5) problems.push(`Something broken? top ${m.brokenTop}, above the notice's bottom ${m.noticeBottom}`);
  } else {
    if (m.notice) problems.push(`notice ${m.notice.id} shows`);
    m.gaps.forEach((gap, i) => { if (gap < 8) problems.push(`rows ${i + 1} and ${i + 2} are ${gap} px apart`); });
    near(m.snooze, 44, 'Snooze left');
    // "Something broken?" is on Snooze's line (2026-12-22, the owner's request): their
    // middles level, it right of Snooze.
    near(m.brokenMiddle, m.snoozeMiddle, 'Something broken? middle vs Snooze');
    if (m.brokenLeft <= m.snoozeRight) problems.push(`Something broken? starts at ${m.brokenLeft}, Snooze ends at ${m.snoozeRight}`);
    if (JSON.stringify(m.inactive) !== JSON.stringify(state.inactive ? [false, true, true] : [false, false, false])) problems.push(`rows inactive: ${m.inactive}`);
    if (state.inactive) m.heights.forEach((h, i) => { if (Math.abs(h - m.heights[0]) > 0.5) problems.push(`row ${i + 1} is ${h} px, the banners row ${m.heights[0]}`); });
  }
  if (m.past.length) problems.push(`passes x = 330: ${m.past.join(', ')}`);
  if (m.sideways > 0) problems.push(`scrolls sideways ${m.sideways} px`);
  near(m.dot, 44, 'dot left');
  if (!m.brokenShown) problems.push('Something broken? does not show');
  if (m.brokenInStatus) problems.push('Something broken? is on the status line');
  near(m.broken, 330, 'Something broken? right');
  if (m.statusLines > 2) problems.push(`status takes ${m.statusLines} lines`);
  if (m.noteLines > 2) problems.push(`note takes ${m.noteLines} lines`);
  if (m.text !== m.view.text) problems.push(`shows "${m.text}", forPopup says "${m.view.text}"`);
  if (JSON.stringify(m.actions) !== JSON.stringify(m.view.actions)) problems.push(`buttons ${m.actions}, forPopup says ${m.view.actions}`);
  if (m.more !== m.view.more) problems.push(`More ${m.more}, forPopup says ${m.view.more}`);
  if (c.withMore && !m.view.more) problems.push('a More case that forPopup gives no More');
  if (m.settingsShown.length) problems.push(`settings text shows: ${m.settingsShown.join('; ')}`);
  return problems;
}

// The whole matrix in one of STATES. For a notice, it logs how tall the notice was at the
// least, and how much room it had to spare at the least (its height less what it needs).
async function sweep(popup, actionsOf, worst, state, failures) {
  await ctx.sw.evaluate(async ([off, notices]) => {
    const { preferences } = await chrome.storage.sync.get('preferences');
    await chrome.storage.sync.set({ preferences: { ...CookiePrefs.mergePrefs(preferences), autoApply: !off } });
    await chrome.storage.local.set({ notices });
  }, [state.inactive, state.notices]);
  await popup.evaluate(() => renderNotices());
  const cases = casesFor(actionsOf, worst);
  const started = Date.now();
  let tightest = null;
  for (const c of cases) {
    await ctx.sw.evaluate((s) => { self.__fitStatus = s; }, c.status);
    const m = await popup.evaluate(measure, [JSON.stringify(STUBBED.map((key) => c.status[key])), STUBBED]);
    for (const problem of check(m, c, state)) failures.push(`[${state.name}] ${c.name}: ${problem}`);
    if (m.notice && (!tightest || m.notice.height - m.notice.need < tightest.room)) {
      tightest = { room: m.notice.height - m.notice.need, height: m.notice.height, need: m.notice.need, name: c.name };
    }
  }
  const notice = tightest ? `; the notice needs ${tightest.need.toFixed(1)} px, and at the least is ${tightest.height.toFixed(1)} px tall, ${tightest.room.toFixed(1)} px to spare (${tightest.name})` : '';
  console.log(`popup-fit ${state.name}: ${cases.length} cases in ${((Date.now() - started) / 1000).toFixed(0)} s${notice}`);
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
  // The site names are made of the widest characters a host name can have, in the same
  // font, for the same reason: see longSiteOf and wholeSiteOf. And the answered note is of
  // the day, of every day of a year (a leap year, at noon), whose note ("... (rejected,
  // 12 Dec)", CookieJarStatus.noteText, as the popup formats it) is the widest in the font the
  // note is drawn in; the widest in the status font is logged too.
  // The status font is a web font (Fredoka, font-display: swap): neither a canvas nor the
  // first measures wait for it, so it is loaded first, and the test fails if it is not, as
  // a fallback font would make every width here, and the proof, meaningless.
  const widest = await popup.evaluate(async () => {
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
    let end = { width: -1, at: 0 };
    for (let minute = 0; minute < 8 * 24 * 60; minute++) {
      const at = start + minute * 60000;
      if (new Date(at).toDateString() === new Date(now).toDateString()) continue;
      const width = context.measureText(CookieJarStatus.clock(at, now)).width;
      if (width > end.width) end = { width, at };
    }
    // Each character as it sits among its own kind, 58 of it: what the long site is made of.
    let letter = { width: -1, char: '' };
    for (const char of 'abcdefghijklmnopqrstuvwxyz0123456789-') {
      const width = context.measureText(char.repeat(58)).width / 58;
      if (width > letter.width) letter = { width, char };
    }
    // The note's own font, from a note drawn for the purpose and gone at once.
    const probe = document.createElement('p');
    probe.className = 'status-note';
    document.getElementById('statusNotes').append(probe);
    const noteStyle = getComputedStyle(probe);
    const noteFont = `${noteStyle.fontStyle} ${noteStyle.fontWeight} ${noteStyle.fontSize} ${noteStyle.fontFamily}`;
    probe.remove();
    if (!(await document.fonts.load(noteFont)).some((face) => face.family.includes('Fredoka') && face.status === 'loaded')) {
      throw new Error(`the note font is not loaded: ${noteFont}`);
    }
    const noteContext = document.createElement('canvas').getContext('2d');
    noteContext.font = noteFont;
    const days = { note: { width: -1, at: 0 }, status: { width: -1, at: 0 } };
    for (let day = 0; day < 366; day++) {
      const at = new Date(2028, 0, 1 + day, 12).getTime();
      const text = CookieJarStatus.noteText({ kind: 'answered', at, platform: 'x', action: 'choose-again' });
      const inNote = noteContext.measureText(text).width;
      const inStatus = context.measureText(text).width;
      if (inNote > days.note.width) days.note = { width: inNote, at, text };
      if (inStatus > days.status.width) days.status = { width: inStatus, at, text };
    }
    return { font, end, letter, noteFont, days };
  });
  const long = longSiteOf(widest.letter.char);
  // The whole site of each window, at its cap (popup.js's SITE_WIDTHS), which the popup must
  // draw whole.
  const caps = await popup.evaluate(() => ({ ...SITE_WIDTHS }));
  const whole = {};
  for (const [kind, cap] of Object.entries(caps)) {
    const built = await popup.evaluate(wholeSiteOf, [widest.letter.char, cap]);
    const drawn = await popup.evaluate(([name, incognito]) => fitSite(name, incognito), [built.name, kind === 'incognito']);
    assert.equal(drawn, built.name, `the popup draws the ${kind} whole site whole`);
    assert.ok(cap - built.width < 1, `the ${kind} whole site, ${built.width} px, is within 1 px of the cap, ${cap} px`);
    whole[kind] = built.name;
    console.log(`popup-fit: the whole site in ${kind === 'incognito' ? 'incognito' : 'a regular window'} is ${built.name} (${built.width.toFixed(3)} px; the cap is ${cap} px)`);
  }
  console.log(`popup-fit: timed reasons end ${new Date(widest.end.at).toString()}`);
  console.log(`popup-fit: the widest answered note in ${widest.noteFont} is "${widest.days.note.text}" (${widest.days.note.width.toFixed(3)} px); in the status font, "${widest.days.status.text}"`);
  console.log(`popup-fit: the widest host name character in ${widest.font} is "${widest.letter.char}" (${widest.letter.width.toFixed(3)} px); the long site is ${long}`);
  const worst = { end: widest.end.at, answered: widest.days.note.at, long, whole };
  const notices = await ctx.sw.evaluate(async () => (await chrome.storage.local.get('notices')).notices);
  t.after(() => ctx.sw.evaluate((n) => (n ? chrome.storage.local.set({ notices: n }) : chrome.storage.local.remove('notices')), notices));
  const failures = [];
  for (const state of STATES) await sweep(popup, actionsOf, worst, state, failures);
  for (const e of errors) failures.push(`popup error: ${e}`);
  // The failures by kind first (their numbers stripped), then each.
  const kinds = new Map();
  for (const f of failures) {
    const kind = f.replace(/^\[[\w-]+\] .*?(?:more=(?:true|false))?: /, '').replace(/[\d.]+/g, '#');
    kinds.set(kind, (kinds.get(kind) || 0) + 1);
  }
  if (kinds.size) console.log([...kinds].map(([k, n]) => `${n} x ${k}`).join('\n'));
  assert.deepEqual(failures, []);
});
