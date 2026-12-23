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
// when it is pointed at or focused, without moving focus. Over time: a line of straight
// segments in an SVG drawn at the chart area's pixel size, pointing showing the nearest
// point. Breakdown: one 24 px bar per kind counted. In either of those two, the same numbers
// can be shown as a table instead (one choice for both, while the page is open), so the
// readout never holds the only copy of a count.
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
  const kinds = $('statsKinds');
  const tableWrap = $('statsTableWrap');
  const table = $('statsTable');
  const empty = $('statsEmpty');
  const foot = $('statsFoot');
  const note = $('statsNote');
  const tableToggle = $('statsTableToggle');
  const readout = $('readout');
  const dialog = $('otherSites');
  const list = $('otherSitesList');
  const body = $('statsBody');

  const NOTHING_TODAY = 'No cookies blocked yet today.';
  const SEE_OVER_TIME = 'See Over time';
  const NOTHING_COUNTED = 'Nothing counted yet.';
  const SHOW_TABLE = 'Show the numbers as a table';
  const SHOW_CHART = 'Show the chart';
  const KINDS_HELP = 'What these kinds mean';
  // How long the list of the other sites stays open after the pointer leaves it and its bar.
  const LEAVE_MS = 200;
  // The list's distance from its bar, and the readout's from the pointer and the window's edge.
  const LIST_GAP = 12;
  const READOUT_GAP = 14;
  const EDGE = 8;
  // The other sites' bar's narrowest target (statistics.css, .bar.other::before).
  const OTHER_TARGET = 24;
  // The least the list of the other sites is cut to, to fit a short card.
  const LIST_MIN = 48;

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
  // The bar or marker the readout is for.
  let pointed = null;
  // Over time and Breakdown as a table instead of the chart.
  let tableShown = false;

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
    rank.hidden = view !== 'by-website';
    if (view === 'by-website') {
      empty.hidden = true;
      kinds.hidden = true;
      tableWrap.hidden = true;
      tableToggle.hidden = true;
      line.remove();
      drawRank(model);
    } else {
      closeOthers();
      drawPeriod(model);
    }
    drawNote(model);
  }

  // Over time or Breakdown: the chart, or the table when it was chosen; nothing counted in
  // the period says so instead, with neither.
  function drawPeriod(model) {
    const nothing = model.total === 0;
    const chartShown = !nothing && !tableShown;
    empty.hidden = !nothing;
    tableToggle.hidden = nothing;
    tableToggle.textContent = tableShown ? SHOW_CHART : SHOW_TABLE;
    tableWrap.hidden = nothing || !tableShown;
    kinds.hidden = !chartShown || view !== 'breakdown';
    if (!chartShown || view !== 'over-time') line.remove();
    if (nothing) return;
    if (tableShown) drawTable(model);
    else if (view === 'over-time') drawLine(model);
    else drawKinds(model);
  }

  // The line under the chart: in By website, the deletions no site was kept for, or, with
  // nothing counted today, a way to the earlier days; in Breakdown, the way to what the kinds
  // are (kept, so focus on it stays through a redraw). The table's toggle sits beside it.
  function drawNote(model) {
    if (view === 'breakdown') {
      if (note.childNodes.length !== 1 || note.firstChild !== kindsHelp) note.replaceChildren(kindsHelp);
    } else {
      note.replaceChildren();
      if (view === 'by-website') {
        if (model.total === 0) {
          note.append(NOTHING_TODAY, ' ', seeOverTime());
        } else if (model.unlinked > 0) {
          note.textContent = `${model.unlinked} more not linked to a site`;
        }
      }
    }
    note.hidden = !note.hasChildNodes();
    foot.hidden = note.hidden && tableToggle.hidden;
  }
  const kindsHelp = make('a', { id: 'statsKindsHelp', href: '#help/kinds', textContent: KINDS_HELP });
  // "See Over time" does what the Over time button does: the view changes in place, and the
  // address is replaced, not added to. Focus, on the link that goes with the note, moves to
  // that button. A modified click is the browser's (its address is Over time's).
  function seeOverTime() {
    const link = make('a', { href: CookieJarRoute.toHash({ section: 'statistics', view: 'over-time', period }), textContent: SEE_OVER_TIME });
    link.addEventListener('click', (event) => {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      change({ view: 'over-time' });
      viewButtons.find((button) => button.dataset.view === 'over-time')?.focus();
    });
    return link;
  }

  // ── By website ──
  // A bar of length f (its share of the longest).
  const barOf = (tag, className, f) => {
    const bar = make(tag, { className });
    bar.style.setProperty('--f', String(f));
    return bar;
  };

  // A bar that shows its readout while it is pointed at.
  const pointable = (bar, value, label) => {
    const point = (event) => showReadout(bar, value, label, event.clientX, event.clientY);
    bar.addEventListener('pointerenter', point);
    bar.addEventListener('pointermove', point);
    bar.addEventListener('pointerleave', hideReadout);
    return bar;
  };

  function siteRow({ site, count, f }) {
    const bar = pointable(barOf('span', 'bar', f), View.cookies(count), site);
    const row = make('li', { className: 'rank-row' },
      make('span', { className: 'nm', textContent: site, title: site }),
      make('div', { className: 'track' }, bar, make('span', { className: 'val', textContent: String(count) })));
    row.setAttribute('aria-label', `${site}, ${View.cookies(count)}`);
    return row;
  }

  // "1 other site", "13 other sites".
  const otherSites = (n) => `${n} other ${n === 1 ? 'site' : 'sites'}`;

  function otherRow(other) {
    const name = otherSites(other.sites);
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

  // ── Over time ──
  // Built in the SVG namespace, every string as text.
  const SVG_NS = 'http://www.w3.org/2000/svg';
  function svgOf(tag, attributes = {}, ...children) {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, String(value));
    node.append(...children);
    return node;
  }
  // Room for the y labels on the left and the x labels under the axis; the first and last
  // points sit INSET in from the axis' ends.
  const PAD = { top: 16, right: 20, bottom: 28, left: 44 };
  const INSET = 20;
  const TICK_GAP = 8; // a y label's end to the axis
  const TICK_DROP = 4; // a y label's baseline under its grid line
  const LABEL_DROP = 20; // an x label's baseline under the axis
  const MARKER = 4.5;
  const MARKER_DENSE = 2.5; // at 90 days
  const DENSE = 90;
  // The crosshair's foot is this far right of its top: an upright line's box is 0 wide, which
  // reads as not shown (Playwright's isVisible), and a hundredth of a pixel draws the same.
  const LEAN = 0.01;

  // The chart, kept across draws; in the chart area only while Over time's chart shows. A
  // picture named by the headline: its numbers are in the table.
  const line = svgOf('svg', { id: 'statsLine', role: 'img', 'aria-labelledby': 'statsHeadline' });
  // The drawn chart's parts the pointer moves: each point's x, marker and label (null when it
  // has none), the crosshair, and the label shown bold.
  let drawnLine = null;

  function drawLine(model) {
    const { points, ticks } = model;
    const width = Math.max(chart.clientWidth, PAD.left + PAD.right + 2 * INSET);
    const height = Math.max(chart.clientHeight, PAD.top + PAD.bottom + 1);
    const right = width - PAD.right;
    const base = height - PAD.bottom;
    const topTick = ticks[ticks.length - 1];
    const yOf = (count) => base - (count / topTick) * (base - PAD.top);
    const step = points.length > 1 ? (right - PAD.left - 2 * INSET) / (points.length - 1) : 0;
    const xs = points.map((_, i) => PAD.left + INSET + i * step);
    const ys = points.map((p) => yOf(p.count));
    const path = xs.map((x, i) => `${i ? 'L' : 'M'}${x},${ys[i]}`).join(' ');
    const r = points.length >= DENSE ? MARKER_DENSE : MARKER;

    const grid = ticks.filter((tick) => tick > 0).map((tick) => svgOf('line', { class: 'grid', x1: PAD.left, x2: right, y1: yOf(tick), y2: yOf(tick) }));
    const yLabels = ticks.map((tick) => svgOf('text', { class: 'y-tick', x: PAD.left - TICK_GAP, y: yOf(tick) + TICK_DROP }, String(tick)));
    const crosshair = svgOf('line', { class: 'crosshair', x1: 0, x2: 0, y1: PAD.top, y2: base, visibility: 'hidden' });
    const marks = points.map((_, i) => svgOf('circle', { class: 'pt', 'data-index': i, cx: xs[i], cy: ys[i], r }));
    const labels = points.map((p, i) => (p.axis ? svgOf('text', { class: 'x-label', x: xs[i], y: base + LABEL_DROP }, p.axis) : null));

    line.setAttribute('viewBox', `0 0 ${width} ${height}`);
    line.replaceChildren(
      ...grid,
      svgOf('line', { class: 'axis', x1: PAD.left, x2: right, y1: base, y2: base }),
      ...yLabels,
      svgOf('path', { class: 'area', d: `M${xs[0]},${base} ${path.replace('M', 'L')} L${xs[xs.length - 1]},${base} Z` }),
      svgOf('path', { class: 'line', d: path }),
      crosshair,
      ...marks,
      ...labels.filter(Boolean),
    );
    drawnLine = { points, xs, marks, labels, crosshair, on: null };
    if (!line.isConnected) chart.append(line);
  }

  // The point nearest the pointer across: its crosshair, marker and label, and the readout.
  function pointLine(event) {
    if (!drawnLine) return;
    const x = event.clientX - line.getBoundingClientRect().left;
    const { points, xs, marks, labels, crosshair } = drawnLine;
    let i = 0;
    for (let j = 1; j < xs.length; j++) if (Math.abs(xs[j] - x) < Math.abs(xs[i] - x)) i = j;
    crosshair.setAttribute('x1', String(xs[i]));
    crosshair.setAttribute('x2', String(xs[i] + LEAN));
    crosshair.setAttribute('visibility', 'visible');
    drawnLine.on?.classList.remove('on');
    drawnLine.on = labels[i];
    labels[i]?.classList.add('on');
    showReadout(marks[i], View.cookies(points[i].count), points[i].readout, event.clientX, event.clientY);
  }
  function unpointLine() {
    if (!drawnLine) return;
    drawnLine.crosshair.setAttribute('visibility', 'hidden');
    drawnLine.on?.classList.remove('on');
    drawnLine.on = null;
  }
  line.addEventListener('pointermove', pointLine);
  line.addEventListener('pointerleave', hideReadout);

  // ── Breakdown ──
  function kindRow({ kind, label, count, shareText, f, readout: said }) {
    const bar = pointable(barOf('span', 'bar', f), said.value, said.label);
    const row = make('li', { className: 'rank-row' },
      make('span', { className: 'nm', textContent: label, title: label }),
      make('div', { className: 'track' }, bar, make('span', { className: 'val', textContent: shareText })));
    row.dataset.kind = kind;
    row.setAttribute('aria-label', `${label}, ${View.cookies(count)}, ${shareText}`);
    return row;
  }
  const drawKinds = (model) => kinds.replaceChildren(...model.rows.map(kindRow));

  // ── The table ──
  // Over time: each hour or day and its count; Breakdown: each kind, its count and share.
  function drawTable(model) {
    const overTime = view === 'over-time';
    const heads = overTime ? [period === 'today' ? 'Hour' : 'Day', 'Cookies blocked'] : ['Kind', 'Cookies blocked', 'Share'];
    const rows = overTime ? model.points.map((p) => [p.readout, String(p.count)])
      : model.rows.map((r) => [r.label, String(r.count), r.shareText]);
    table.replaceChildren(
      make('thead', {}, make('tr', {}, ...heads.map((text) => make('th', { scope: 'col', textContent: text })))),
      make('tbody', {}, ...rows.map(([name, ...cells]) => make('tr', {},
        make('th', { scope: 'row', textContent: name }), ...cells.map((text) => make('td', { textContent: text }))))));
  }

  tableToggle.addEventListener('click', () => {
    tableShown = !tableShown;
    draw();
  });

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
    $('otherSitesTitle').textContent = otherSites(other.sites);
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

  // Never over its bar or the bar's count: beside them, past the count (or past the bar's
  // target, when that reaches further), its bottom level with the bar's; with no room there
  // across the chart area, at the chart area's right above the bar (below it when there is
  // no room above). Up and down it stays inside what the card shows under its views
  // (.st-body, which scrolls in a short card); in a card too short for it (a short window, or
  // 150-200% zoom), its list is cut to fit, and scrolls.
  function placeOthers() {
    if (!otherBar) return;
    const box = body.getBoundingClientRect();
    list.style.maxHeight = '';
    const over = dialog.offsetHeight - (box.height - 2 * EDGE);
    if (over > 0) list.style.maxHeight = `${Math.max(LIST_MIN, list.clientHeight - over)}px`;
    const area = chart.getBoundingClientRect();
    const bar = otherBar.getBoundingClientRect();
    const count = otherBar.parentElement.querySelector('.val')?.getBoundingClientRect() ?? bar;
    const { offsetWidth: width, offsetHeight: height } = dialog;
    const highest = box.top + EDGE - area.top;
    const lowest = box.bottom - EDGE - area.top - height;
    const beside = Math.max(count.right, bar.left + OTHER_TARGET) - area.left + LIST_GAP;
    let left;
    let top;
    if (beside + width <= area.width) {
      left = beside;
      top = bar.bottom - area.top - height;
    } else {
      left = Math.max(0, area.width - width);
      const above = bar.top - area.top - LIST_GAP - height;
      const below = bar.bottom - area.top + LIST_GAP;
      top = above >= highest || below > lowest ? above : below;
    }
    dialog.style.left = `${left}px`;
    dialog.style.top = `${Math.max(highest, Math.min(top, lowest))}px`;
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

  // The rows scroll in a short chart area, and the card under its views in a short card: the
  // open list follows its bar.
  for (const scroller of [rank, body]) {
    scroller.addEventListener('scroll', () => {
      if (dialog.open) placeOthers();
    }, { passive: true });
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
  // A bar's or marker's value over its label, by the pointer and inside the window; the bar's
  // edge darkens, the marker fills.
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
    unpointLine();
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

  // Statistics shows the address's view and period, else the last shown. An address that
  // names less than is shown (the list's link and Home's See Statistics name no view) is then
  // replaced by one that names it all, so reload, Back and Forward show what is shown now; a
  // bare #statistics is By website already, so it stays as it is (and at load nothing the
  // person did not choose is written).
  FullPageFrame.on('statistics', {
    show: (route) => {
      shown = true;
      if (route.view) view = route.view;
      if (route.period) period = route.period;
      const named = { section: 'statistics', view, period };
      if (CookieJarRoute.toHash(route) !== CookieJarRoute.toHash(named) && (route.view || view !== 'by-website')) FullPageFrame.replace(named);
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
