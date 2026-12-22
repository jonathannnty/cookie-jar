'use strict';

// Global namespace for MV3 compatibility (<script src>)
// The full page's Statistics (spec 4.4): one card with three views (By website, Over time,
// Breakdown), the headline over them, and the chart area. The view and period are kept here
// (By website and 7 days at first), taken from the address when it names them, and written
// to it at each change (FullPageFrame.replace). The stored counts are read when Statistics
// shows, at each change, and when the page is returned to; a resize draws the last read
// again. The drawing is CookieJarStatsView's models, every stored string as text.
//
// By website: ten ranked rows sharing the chart area, skeleton rows where there are fewer
// sites, and one "other sites" bar, a button whose list (a non-modal dialog) opens beside it
// when it is pointed at or focused, without moving focus. Over time and Breakdown keep the
// canvas charts (fullpage.js) until they are rebuilt.
const FullPageStatistics = (() => {
  const View = CookieJarStatsView;
  const $ = (id) => document.getElementById(id);
  const viewButtons = [...document.querySelectorAll('#statsViews [data-view]')];
  const periodButtons = [...document.querySelectorAll('#statsPeriods [data-period]')];
  const periods = $('statsPeriods');
  const when = $('statsWhen');
  const total = $('statsTotal');
  const sentence = $('statsSentence');
  const chart = $('statsChart');
  const rank = $('statsRank');
  const canvas = $('statsCanvas');
  const empty = $('statsEmpty');
  const note = $('statsNote');
  const readout = $('readout');
  const dialog = $('otherSites');
  const list = $('otherSitesList');
  const card = $('card-statistics');

  const NOTHING_TODAY = 'No cookies blocked yet today.';
  const SEE_OVER_TIME = 'See Over time';
  const NOTHING_COUNTED = 'Nothing counted yet.';
  // How long the list of the other sites stays open after the pointer leaves it and its bar.
  const LEAVE_MS = 200;
  // The list's distance from its bar, and the readout's from the pointer and the window's edge.
  const LIST_GAP = 12;
  const READOUT_GAP = 14;
  const EDGE = 8;
  // The other sites' bar's narrowest target (statistics.css, .bar.other::before).
  const OTHER_TARGET = 24;

  let view = 'by-website';
  let period = '7-days';
  let shown = false;
  // The stats as last read (undefined before the first read), and the reads under way.
  let stored;
  let reads = 0;
  // By website's rows as last drawn, so a redraw of the same rows keeps them (and focus).
  let rankDrawn = null;
  // The other sites: the bar that opens their list, whether a click keeps it open, and the
  // timer that closes it after the pointer has left. quiet: a focus move the page makes
  // itself (opening the list, putting focus back), which neither opens nor closes it.
  let otherBar = null;
  let pinned = false;
  let leaveTimer = null;
  let quiet = false;
  // The bar the readout is for.
  let pointed = null;

  // The stats as stored (local `stats`, CookieJarStats), or null when they cannot be read.
  // This page never loads in incognito (spanning mode), so it shows the regular store's counts.
  async function read() {
    try {
      return (await chrome.storage.local.get('stats')).stats ?? null;
    } catch {
      return null;
    }
  }

  // Reads the stats and draws the view in force; a later read draws over an earlier one.
  async function render() {
    const at = ++reads;
    const stats = await read();
    if (at !== reads) return;
    stored = stats;
    draw();
  }

  // The view and period buttons, the line or the period buttons on the right of the headline.
  function drawControls() {
    for (const button of viewButtons) button.setAttribute('aria-pressed', String(button.dataset.view === view));
    for (const button of periodButtons) button.setAttribute('aria-pressed', String(button.dataset.period === period));
    const byWebsite = view === 'by-website';
    periods.hidden = byWebsite;
    when.hidden = !byWebsite;
  }

  function draw() {
    if (stored === undefined) return;
    const now = Date.now();
    drawControls();
    hideReadout();
    const model = view === 'by-website' ? View.byWebsite(stored, now)
      : view === 'over-time' ? View.overTime(stored, period, now)
        : View.breakdown(stored, period, now);
    total.textContent = String(model.total);
    sentence.textContent = View.headline(view, model, period);
    if (view === 'by-website') {
      canvas.hidden = true;
      empty.hidden = true;
      chartHitData = null;
      hideTooltip();
      rank.hidden = false;
      drawRank(model);
    } else {
      closeOthers();
      rank.hidden = true;
      drawCanvas(model.total, now);
    }
    drawNote(model);
  }

  // Over time and Breakdown, on the canvas until they are rebuilt; nothing counted in the
  // period says so instead.
  function drawCanvas(periodTotal, now) {
    hideTooltip();
    if (periodTotal === 0) {
      canvas.hidden = true;
      empty.hidden = false;
      chartHitData = null;
      return;
    }
    empty.hidden = true;
    canvas.hidden = false;
    if (view === 'over-time') {
      chartHitData = drawLineChart(canvas, CookieJarStats.series(stored, View.PERIODS[period], now).map((p) => ({ label: p.label, value: p.total })));
    } else {
      const totals = CookieJarStats.totals(stored, View.PERIODS[period], now);
      chartHitData = drawDonutChart(canvas, Object.entries(totals.byCategory).sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value })));
    }
  }

  // The line under the chart: in By website, the deletions no site was kept for, or, with
  // nothing counted today, a way to the earlier days.
  function drawNote(model) {
    note.replaceChildren();
    if (view === 'by-website') {
      if (model.total === 0) {
        note.append(NOTHING_TODAY, ' ', make('a', { href: '#statistics/over-time/7-days', textContent: SEE_OVER_TIME }));
      } else if (model.unlinked > 0) {
        note.textContent = `${model.unlinked} more not linked to a site`;
      }
    }
    note.hidden = !note.hasChildNodes();
  }

  // ── By website ──
  // A bar of length f (its share of the longest).
  const barOf = (tag, className, f) => {
    const bar = make(tag, { className });
    bar.style.setProperty('--f', String(f));
    return bar;
  };

  function siteRow({ site, count, f }) {
    const bar = barOf('span', 'bar', f);
    const point = (event) => showReadout(bar, View.cookies(count), site, event.clientX, event.clientY);
    bar.addEventListener('pointerenter', point);
    bar.addEventListener('pointermove', point);
    bar.addEventListener('pointerleave', hideReadout);
    const row = make('li', { className: 'rank-row' },
      make('span', { className: 'nm', textContent: site, title: site }),
      make('div', { className: 'track' }, bar, make('span', { className: 'val', textContent: String(count) })));
    row.setAttribute('aria-label', `${site}, ${View.cookies(count)}`);
    return row;
  }

  function otherRow(other) {
    const name = `${other.sites} other sites`;
    const bar = barOf('button', 'bar other', other.f);
    bar.type = 'button';
    bar.setAttribute('aria-label', `${name}, ${View.cookies(other.count)}`);
    bar.setAttribute('aria-haspopup', 'dialog');
    bar.setAttribute('aria-controls', 'otherSites');
    bar.setAttribute('aria-expanded', 'false');
    bar.addEventListener('pointerenter', () => {
      clearTimeout(leaveTimer);
      openOthers();
    });
    bar.addEventListener('pointerleave', closeSoon);
    bar.addEventListener('focus', () => {
      if (!quiet) openOthers();
    });
    bar.addEventListener('focusout', focusLeft);
    // Enter and Space click a button: a click (or a tap) keeps the list open.
    bar.addEventListener('click', () => {
      openOthers();
      pinned = true;
    });
    return make('li', { className: 'rank-row other' },
      make('span', { className: 'nm other', textContent: name }),
      make('div', { className: 'track' }, bar, make('span', { className: 'val', textContent: String(other.count) })));
  }

  function skeletonRow(f) {
    const row = make('li', { className: 'rank-row sk' }, make('span', { className: 'nm sk' }), make('div', { className: 'track' }, barOf('span', 'bar sk', f)));
    row.setAttribute('aria-hidden', 'true');
    return row;
  }

  function drawRank(model) {
    const drawn = JSON.stringify([model.rows, model.other, model.skeleton]);
    if (drawn === rankDrawn) {
      if (dialog.open) placeOthers();
      return;
    }
    rankDrawn = drawn;
    // The rows change: the list closes, and focus on the old bar moves to the new one.
    const onBar = otherBar !== null && (otherBar === document.activeElement || dialog.contains(document.activeElement));
    closeOthers();
    otherBar = null;
    const rows = model.rows.map(siteRow);
    if (model.other) {
      const row = otherRow(model.other);
      otherBar = row.querySelector('.bar');
      rows.push(row);
      fillOthers(model.other);
    }
    for (let i = 0; i < model.skeleton.rows; i++) rows.push(skeletonRow(model.skeleton.f));
    rank.replaceChildren(...rows);
    if (onBar && otherBar) quietly(() => otherBar.focus({ preventScroll: true }));
  }

  // ── The other sites' list ──
  const quietly = (move) => {
    quiet = true;
    try {
      move();
    } finally {
      quiet = false;
    }
  };

  function fillOthers(other) {
    $('otherSitesTitle').textContent = `${other.sites} other sites`;
    $('otherSitesSub').textContent = `${View.cookies(other.count)} blocked today`;
    const items = other.list.map(({ site, count }) => make('li', {},
      make('span', { className: 'site', textContent: site }), make('b', { className: 'count', textContent: String(count) })));
    if (other.more > 0) items.push(make('li', { className: 'more', textContent: `and ${other.more} more` }));
    list.replaceChildren(...items);
  }

  // Opens the list beside its bar. Pointing or focusing never moves focus (WCAG 3.2.1):
  // show() focuses the list's ×, so focus goes back where it was, or off the × when
  // nothing had it.
  function openOthers() {
    if (!otherBar || dialog.open) return;
    const before = document.activeElement;
    quietly(() => {
      dialog.show();
      if (before && before !== document.body && before.isConnected) before.focus({ preventScroll: true });
      else $('otherSitesClose').blur();
    });
    hideReadout();
    otherBar.classList.add('hover');
    otherBar.setAttribute('aria-expanded', 'true');
    document.addEventListener('keydown', escapeCloses);
    placeOthers();
  }

  // Closes the list; focus in it goes to its bar.
  function closeOthers() {
    clearTimeout(leaveTimer);
    leaveTimer = null;
    pinned = false;
    document.removeEventListener('keydown', escapeCloses);
    if (!dialog.open) return;
    const inList = dialog.contains(document.activeElement);
    quietly(() => {
      dialog.close();
      if (inList && otherBar?.isConnected) otherBar.focus({ preventScroll: true });
    });
    otherBar?.classList.remove('hover');
    otherBar?.setAttribute('aria-expanded', 'false');
  }

  // Beside the bar's end (or its target's, when the bar is narrower), its bottom level with
  // the bar's, inside the chart area across and inside the card up and down.
  function placeOthers() {
    if (!otherBar) return;
    const area = chart.getBoundingClientRect();
    const box = card.getBoundingClientRect();
    const bar = otherBar.getBoundingClientRect();
    const { offsetWidth: width, offsetHeight: height } = dialog;
    const end = Math.max(bar.right, bar.left + OTHER_TARGET);
    const left = Math.max(0, Math.min(end - area.left + LIST_GAP, area.width - width));
    const top = Math.max(box.top + EDGE - area.top, Math.min(bar.bottom - area.top - height, box.bottom - EDGE - area.top - height));
    dialog.style.left = `${left}px`;
    dialog.style.top = `${top}px`;
  }

  function closeSoon() {
    if (pinned) return;
    clearTimeout(leaveTimer);
    leaveTimer = setTimeout(() => {
      leaveTimer = null;
      if (!pinned) closeOthers();
    }, LEAVE_MS);
  }

  // Focus left the bar or the list: unless it went to the other, the list closes.
  function focusLeft(event) {
    if (quiet || pinned || !dialog.open) return;
    const to = event.relatedTarget;
    if (to instanceof Node && (otherBar?.contains(to) || dialog.contains(to))) return;
    closeOthers();
  }

  // A non-modal dialog has no Escape of its own: while the list is open, Escape closes it
  // wherever focus is (it may have been opened by pointing, focus left elsewhere).
  function escapeCloses(event) {
    if (event.key !== 'Escape' || !dialog.open) return;
    event.preventDefault();
    closeOthers();
  }

  dialog.addEventListener('pointerenter', () => clearTimeout(leaveTimer));
  dialog.addEventListener('pointerleave', closeSoon);
  dialog.addEventListener('focusout', focusLeft);
  $('otherSitesClose').addEventListener('click', closeOthers);
  // A press outside the bar and the list closes it.
  document.addEventListener('pointerdown', (event) => {
    if (!dialog.open || !(event.target instanceof Node)) return;
    if (otherBar?.contains(event.target) || dialog.contains(event.target)) return;
    closeOthers();
  });

  // ── The readout ──
  // A bar's value over its label, by the pointer and inside the window; the bar's edge darkens.
  function showReadout(bar, value, label, x, y) {
    if (pointed && pointed !== bar) pointed.classList.remove('hover');
    pointed = bar;
    bar.classList.add('hover');
    readout.querySelector('b').textContent = value;
    readout.querySelector('span').textContent = label;
    readout.hidden = false;
    const { offsetWidth: width, offsetHeight: height } = readout;
    const left = x + READOUT_GAP + width > window.innerWidth - EDGE ? x - READOUT_GAP - width : x + READOUT_GAP;
    const top = Math.min(Math.max(EDGE, y - height - READOUT_GAP), window.innerHeight - EDGE - height);
    readout.style.left = `${Math.max(EDGE, left)}px`;
    readout.style.top = `${top}px`;
  }
  function hideReadout() {
    readout.hidden = true;
    pointed?.classList.remove('hover');
    pointed = null;
  }

  // ── Changes ──
  function change(next) {
    if (next.view) view = next.view;
    if (next.period) period = next.period;
    FullPageFrame.replace({ section: 'statistics', view, period });
    drawControls();
    render();
  }
  for (const button of viewButtons) button.addEventListener('click', () => change({ view: button.dataset.view }));
  for (const button of periodButtons) button.addEventListener('click', () => change({ period: button.dataset.period }));

  FullPageFrame.on('statistics', {
    show: (route) => {
      shown = true;
      if (route.view) view = route.view;
      if (route.period) period = route.period;
      drawControls();
      render();
    },
    hide: () => {
      shown = false;
      closeOthers();
      hideReadout();
    },
  });

  // Coming back to the page shows what is stored now.
  window.addEventListener('focus', () => {
    if (shown) render();
  });
  document.addEventListener('visibilitychange', () => {
    if (shown && document.visibilityState === 'visible') render();
  });
  // A resize draws the last read again.
  new ResizeObserver(() => {
    if (shown) draw();
  }).observe(chart);

  // ── Download daily counts (CSV) ──
  // Every day kept (90 at most), one row each (CookieJarStats.toCsv); before the first
  // count, it says there is nothing to download.
  $('statsExportBtn').addEventListener('click', async () => {
    const now = Date.now();
    const stats = CookieJarStats.rollover(await read(), now);
    const status = $('statsExportStatus');
    if (!Object.keys(stats.days).length) {
      status.textContent = NOTHING_COUNTED;
      return;
    }
    status.textContent = '';
    download(`cookie-jar-stats-${CookieJarStats.dateKey(now)}.csv`, new Blob([CookieJarStats.toCsv(stats)], { type: 'text/csv' }));
  });

  return { render };
})();
