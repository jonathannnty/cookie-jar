'use strict';

// An element with the given properties (className, textContent, ...) and children.
// Stored strings reach the page only this way, as text.
function make(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

// Redraws a list, then puts keyboard focus back where it was in it: on the same site's same
// button (data-site and data-action), or, when that button has gone, on the list's heading.
// Focus outside the list is left alone.
function redrawKeepingFocus(list, heading, redraw) {
  const focused = document.activeElement;
  const was = list && focused && list.contains(focused) ? { site: focused.dataset?.site, action: focused.dataset?.action } : null;
  redraw();
  if (!was || list.contains(document.activeElement)) return;
  const same = [...list.querySelectorAll('button[data-action]')].find((b) => b.dataset.site === was.site && b.dataset.action === was.action);
  (same || heading)?.focus();
}

// The inline message with this id (an alert under its input or switches); '' hides it.
function showMessage(id, message) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = message;
  el.hidden = !message;
}

// ── Central panel switcher ─────────────────────────────
const ALL_PANELS = ['stats', 'customize', 'contact', 'terms', 'privacy'];

function showHome() {
  ALL_PANELS.forEach(id => {
    document.getElementById(id + 'Panel')?.classList.add('fp-hidden');
  });
  statsVisible    = false;
  customizeVisible = false;
  btnStats?.classList.remove('stats-active');
  btnCustomize?.classList.remove('customize-active');
  mainWrapper?.classList.remove('fp-hidden');
  btnHome?.classList.add('home-active');
}

function showPanel(panelId) {
  showHome();
  mainWrapper?.classList.add('fp-hidden');
  btnHome?.classList.remove('home-active');
  document.getElementById(panelId + 'Panel')?.classList.remove('fp-hidden');
  if (panelId === 'stats') {
    statsVisible = true;
    btnStats?.classList.add('stats-active');
    renderStats();
  }
  if (panelId === 'customize') {
    customizeVisible = true;
    btnCustomize?.classList.add('customize-active');
    renderCustomize();
  }
}

// ── Home button: return to info page ──────────────────
document.getElementById('btnHome')?.addEventListener('click', showHome);

// ── Logo/title home button ─────────────────────────────
document.getElementById('btnLogoHome')?.addEventListener('click', showHome);

// ── Footer links ───────────────────────────────────────
document.querySelectorAll('[data-panel]').forEach(el => {
  el.addEventListener('click', e => {
    e.preventDefault();
    showPanel(el.dataset.panel);
  });
});

// ── Back button: return to the tab the full page came from ──
// The popup opens the full page with that tab's id (?from=<tabId>). Back focuses the
// tab's window, makes the tab active and closes the full page; with the tab gone, it
// only closes. It never navigates, so nothing from an incognito tab reaches another
// window or the disk.
function originTabId() {
  const from = new URLSearchParams(location.search).get('from');
  return from !== null && /^\d+$/.test(from) ? Number(from) : null;
}

async function closeFullPage() {
  try {
    const tab = await chrome.tabs.getCurrent();
    if (tab) {
      await chrome.tabs.remove(tab.id);
      return;
    }
  } catch {
    // closed below
  }
  window.close();
}

document.getElementById('btnBack')?.addEventListener('click', async () => {
  const from = originTabId();
  if (from !== null) {
    try {
      const tab = await chrome.tabs.get(from);
      await chrome.windows.update(tab.windowId, { focused: true });
      await chrome.tabs.update(from, { active: true });
    } catch {
      // The tab is gone: Back only closes.
    }
  }
  await closeFullPage();
});

// ── Settings modal ─────────────────────────────────────
const overlay    = document.getElementById('settingsOverlay');
const closeBtn   = document.getElementById('btnSettingsClose');

// Opening the settings shows the rows as stored now: the popup or Options may have
// changed them since the page loaded.
document.getElementById('btnSettings')?.addEventListener('click', () => {
  overlay?.classList.remove('fp-hidden');
  showMessage('fpRowsError', '');
  renderRows();
});

closeBtn?.addEventListener('click', () => {
  overlay?.classList.add('fp-hidden');
});

overlay?.addEventListener('click', (e) => {
  if (e.target === overlay) overlay.classList.add('fp-hidden');
});

// The rows that change nothing now (CookieJarRows.rowsActive), and what each row's switch
// shows: 'on', 'off' or 'mixed' (CookieJarRows.stateOf), as the popup keeps them.
const fpInactiveRows = new Set();
const fpRowStates = {};

// The popup's three rows, which act on all sites (CookieJarRows), each a cookie switch
// named by its label, with the popup's note while the row is inactive. Per-category
// switches are in Options' Advanced mode.
function buildRows() {
  document.getElementById('fpRows')?.replaceChildren(...CookieJarRows.ROWS.map(({ id, flavour, thumb, label }) => {
    const input = make('input', { type: 'checkbox', id: `fp-tog-${id}` });
    input.setAttribute('aria-labelledby', `fp-label-${id}`);
    // An inactive row changes nothing: its click is undone before the switch changes.
    input.addEventListener('click', (event) => {
      if (fpInactiveRows.has(id)) event.preventDefault();
    });
    input.addEventListener('change', () => changeRow(id, input.checked));
    const toggle = make('label', { className: 'fp-toggle' }, input,
      make('div', { className: 'fp-track' },
        make('div', { className: 'fp-thumb' }, make('img', { src: `../icons/${thumb}`, alt: '', loading: 'lazy' }))));
    toggle.dataset.flavor = flavour;
    return make('div', { className: 'fp-toggle-row', id: `fp-row-${id}` }, toggle,
      make('span', { className: 'fp-toggle-text' },
        make('span', { className: 'fp-toggle-label', id: `fp-label-${id}`, textContent: label }),
        make('span', { className: 'fp-toggle-note', id: `fp-note-${id}`, textContent: 'Apply automatically is off in Options', hidden: true })));
  }));
}

// Each row's switch shows the preferences in force (CookieJarSettings.read: sync's, else an
// older install's local copy; finding F2), or the defaults when they cannot be read: on, off
// or mixed (CookieJarRows.stateOf), as in the popup (G2, G5). While "Apply automatically" is
// off, the trackers and site-preference rows are inactive: aria-disabled, dimmed, and they
// say why (PC21).
async function renderRows() {
  let prefs;
  try {
    prefs = await CookieJarSettings.read('sync', 'preferences');
  } catch {
    prefs = CookiePrefs.mergePrefs(null);
  }
  const active = CookieJarRows.rowsActive(prefs);
  for (const { id } of CookieJarRows.ROWS) {
    const input = document.getElementById(`fp-tog-${id}`);
    if (!input) continue;
    const state = CookieJarRows.stateOf(id, prefs);
    fpRowStates[id] = state;
    input.checked = state === 'on';
    input.indeterminate = state === 'mixed';
    const inactive = id !== 'banners' && !active[id];
    if (inactive) {
      fpInactiveRows.add(id);
      input.setAttribute('aria-disabled', 'true');
      input.setAttribute('aria-describedby', `fp-note-${id}`);
    } else {
      fpInactiveRows.delete(id);
      input.removeAttribute('aria-disabled');
      input.removeAttribute('aria-describedby');
    }
    document.getElementById(`fp-row-${id}`)?.classList.toggle('inactive', inactive);
    const note = document.getElementById(`fp-note-${id}`);
    if (note) note.hidden = !inactive;
  }
}

// What the page says when a change could not be stored.
const NOT_SAVED = 'The change was not saved. Try again.';

// A row changed; checked is what its switch shows now. A row that showed mixed first asks
// to set every category under it, as the popup does (G2); Cancel writes nothing. Then, after
// the page's earlier writes, the stored preferences are read again and written with this
// one change (CookieJarSettings.write, which runs the page's writes one after another, so a
// quick second change reads the first one's result); a failed read or write says so. The
// switches then show what is stored.
async function changeRow(id, checked) {
  const { label } = CookieJarRows.ROWS.find((row) => row.id === id);
  if (fpRowStates[id] === 'mixed' && !confirm(`Set every category under ${label} to ${checked ? 'on' : 'off'}?`)) {
    await renderRows();
    return;
  }
  try {
    await CookieJarSettings.write('sync', 'preferences', (prefs) => CookieJarRows.withChange(id, checked, prefs));
    showMessage('fpRowsError', '');
  } catch {
    showMessage('fpRowsError', NOT_SAVED);
  }
  await renderRows();
}

buildRows();
renderRows();

// ── Stats panel ────────────────────────────────────────
const mainWrapper = document.querySelector('.main-wrapper');
const statsPanel  = document.getElementById('statsPanel');
const btnStats    = document.getElementById('btnStats');
const btnHome     = document.getElementById('btnHome');
btnHome?.classList.add('home-active');
const statsCanvas = document.getElementById('statsCanvas');
const statsEmpty  = document.getElementById('statsEmpty');
const statsCount  = document.getElementById('statsCount');

let statsVisible  = false;
let activeType    = 'bar';
let activePeriod  = 'today';

btnStats?.addEventListener('click', () => {
  if (statsVisible) { showHome(); return; }
  showPanel('stats');
});

// Period / type button clicks
statsPanel?.querySelectorAll('.stats-type-btns .stats-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    statsPanel.querySelectorAll('.stats-type-btns .stats-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    activeType = btn.dataset.type;
    renderStats();
  });
});

statsPanel?.querySelectorAll('.stats-period-btns .stats-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    statsPanel.querySelectorAll('.stats-period-btns .stats-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    activePeriod = btn.dataset.period;
    renderStats();
  });
});

// Redraw on resize
if (statsCanvas) {
  new ResizeObserver(() => { if (statsVisible) renderStats(); }).observe(statsCanvas.parentElement);
}

// ── Chart tooltip + hit testing ────────────────────────
let chartHitData = null;
const chartTooltip = document.getElementById('chartTooltip');

// The tooltip: a dot in the series' colour (when there is one), the label and the
// value, as text. Labels come from the stats (sites, categories).
function showTooltip({ label, value, color }, cx, cy) {
  if (!chartTooltip) return;
  const parts = [make('span', { className: 'tt-label', textContent: label }), make('strong', { textContent: value })];
  if (color) {
    const dot = make('span', { className: 'tt-dot', textContent: '●' });
    dot.style.color = color;
    parts.unshift(dot);
  }
  chartTooltip.replaceChildren(...parts);
  chartTooltip.classList.add('visible');
  const tw = chartTooltip.offsetWidth;
  const th = chartTooltip.offsetHeight;
  let x = cx + 14, y = cy - th / 2;
  if (x + tw > window.innerWidth  - 8) x = cx - tw - 14;
  if (y < 8)                            y = 8;
  if (y + th > window.innerHeight - 8)  y = window.innerHeight - th - 8;
  chartTooltip.style.left = x + 'px';
  chartTooltip.style.top  = y + 'px';
}
function hideTooltip() { chartTooltip?.classList.remove('visible'); }

if (statsCanvas) {
  statsCanvas.addEventListener('mousemove', e => {
    if (!chartHitData) return;
    const rect = statsCanvas.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;

    if (chartHitData.type === 'line') {
      let nearest = null, minDist = 20;
      for (const p of chartHitData.pts) {
        const d = Math.hypot(mx - p.x, my - p.y);
        if (d < minDist) { nearest = p; minDist = d; }
      }
      if (nearest) {
        showTooltip({ label: nearest.label, value: nearest.value }, e.clientX, e.clientY);
      } else {
        hideTooltip();
      }
    } else if (chartHitData.type === 'bar') {
      let hit = null;
      for (const r of chartHitData.regions) {
        if (mx >= r.x && mx <= r.x + r.w && my >= r.y && my <= r.y + r.h) {
          hit = r; break;
        }
      }
      if (hit) {
        showTooltip({ label: hit.label, value: hit.count, color: hit.color }, e.clientX, e.clientY);
      } else {
        hideTooltip();
      }
    }
  });
  statsCanvas.addEventListener('mouseleave', hideTooltip);
}

// ── Data helpers ───────────────────────────────────────
// The stats as stored (local `stats`, CookieJarStats), or null when they cannot be read.
// This page never loads in incognito (spanning mode), so it shows the regular store's
// counts; the incognito store's stay in session storage (task-19-additions item 1).
async function readStats() {
  try {
    return (await chrome.storage.local.get('stats')).stats ?? null;
  } catch {
    return null; // chrome.storage unavailable outside extension context
  }
}

// "By Website" draws this many of today's top sites (CookieJarStats.topSites, the top 100).
const BAR_ROWS = 15;
// What the chart area says when there is nothing to draw: the page's own text when nothing
// was counted; for "By Website" over a longer period, that sites are kept for today only (H10).
const STATS_EMPTY_TEXT = statsEmpty?.textContent ?? '';
const SITES_TODAY_ONLY = 'Websites are kept for today only. Choose Today to see them.';
const NO_SITES_TODAY = 'No websites to show for today.';

// ── Canvas chart drawing ───────────────────────────────
const C = {
  fill:    '#a8876a',
  fillAlt: '#c4a48b',
  text:    '#665747',
  grid:    'rgba(102,87,71,0.12)',
  bg:      'transparent',
  accent:  '#7a5c3f',
};

const LEGEND_ITEMS = [
  { label: 'Tracking',  color: '#c9806a', stroke: '#8b4d3f', cats: ['tracking', 'third-party', 'advertising'] },
  { label: 'Analytics', color: '#c4a84e', stroke: '#8b7030', cats: ['analytics'] },
  { label: 'Safe',      color: '#8aaa7a', stroke: '#4a7a5a', cats: ['session', 'authentication', 'functional'] },
  { label: 'Unknown',   color: '#a8876a', stroke: '#7a5c3f', cats: ['unknown'] },
];

function setupCanvas(canvas) {
  const dpr  = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  canvas.width  = rect.width  * dpr;
  canvas.height = rect.height * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  return { ctx, w: rect.width, h: rect.height };
}

// Catmull-Rom spline — draws bezier segments through pts (no moveTo, call after ctx.moveTo).
// maxY: optional floor clamp (canvas y grows downward) — prevents control points from
// overshooting below the x-axis when adjacent points have value = 0.
function drawSpline(ctx, pts, maxY) {
  const cy = maxY !== undefined ? (y) => Math.min(y, maxY) : (y) => y;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const t  = 0.35;
    ctx.bezierCurveTo(
      p1.x + (p2.x - p0.x) * t / 2, cy(p1.y + (p2.y - p0.y) * t / 2),
      p2.x - (p3.x - p1.x) * t / 2, cy(p2.y - (p3.y - p1.y) * t / 2),
      p2.x, p2.y
    );
  }
}

// Deterministic sine-wobble line — matches the hand-drawn #hd filter aesthetic
function roughLine(ctx, x1, y1, x2, y2, amp) {
  if (amp === undefined) amp = 1.4;
  const dx = x2 - x1, dy = y2 - y1;
  const len = Math.sqrt(dx * dx + dy * dy) || 1;
  const nx  = -dy / len, ny = dx / len;
  const segs = Math.max(4, Math.ceil(len / 10));
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const w = Math.sin(t * Math.PI * 3.8) * amp;
    if (i === 0) ctx.moveTo(x1 + nx * w,          y1 + ny * w);
    else         ctx.lineTo(x1 + dx*t + nx * w,   y1 + dy*t + ny * w);
  }
}

function drawBarChart(canvas, data) {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);

  const isEmpty  = !data.length;
  const maxVal   = isEmpty ? 5 : Math.max(...data.map(d => d.value), 1);
  const padLeft  = isEmpty ? 40 : Math.min(160, w * 0.3);
  const padTop   = 12;
  const padBot   = 48;
  const rowCount = isEmpty ? 5 : data.length;
  const rowH     = (h - padTop - padBot) / rowCount;
  const barH     = Math.min(rowH * 0.52, 24);
  const axisY    = h - padBot + 4;
  const labelFs  = Math.min(11, w * 0.016);
  // Derive padRight from the actual rendered width of the largest value label
  const valFs    = Math.min(13, rowH * 0.45);
  ctx.font = `500 ${valFs}px Fredoka, sans-serif`;
  const padRight = isEmpty ? 20 : Math.ceil(ctx.measureText(String(maxVal)).width) + 10;
  const barArea  = w - padLeft - padRight;

  // Vertical grid lines + x-axis count labels
  ctx.font = `400 ${labelFs}px Fredoka, sans-serif`;
  ctx.textBaseline = 'top';
  ctx.textAlign    = 'center';
  for (let s = 0; s <= 4; s++) {
    const gx = padLeft + (s / 4) * barArea;
    if (s > 0) {
      ctx.lineWidth   = 0.8;
      ctx.strokeStyle = C.grid;
      ctx.beginPath(); roughLine(ctx, gx, padTop, gx, axisY, 0.7); ctx.stroke();
    }
    if (!isEmpty) {
      ctx.fillStyle = C.text;
      ctx.fillText(Math.round((maxVal / 4) * s), gx, axisY + 5);
    }
  }

  // Axes
  const axisColor = isEmpty ? 'rgba(102,87,71,0.3)' : C.text;
  ctx.strokeStyle = axisColor;
  ctx.lineWidth   = 1.3;
  ctx.beginPath(); roughLine(ctx, padLeft, padTop, padLeft, axisY, 1.1); ctx.stroke();
  ctx.beginPath(); roughLine(ctx, padLeft, axisY, w - padRight + 4, axisY, 0.9); ctx.stroke();

  ctx.font = `500 ${Math.min(13, rowH * 0.45)}px Fredoka, sans-serif`;
  ctx.textBaseline = 'middle';

  const hitRegions = [];

  if (isEmpty) {
    const ghostWidths = [0.72, 0.54, 0.40, 0.26, 0.16];
    ghostWidths.forEach((frac, i) => {
      const y  = padTop + i * rowH + rowH / 2;
      const bw = barArea * frac;
      const r  = Math.min(barH / 2, 6);
      ctx.fillStyle = 'rgba(168,135,106,0.09)';
      roundRect(ctx, padLeft, y - barH / 2, bw, barH, r);
      ctx.fill();
      ctx.strokeStyle = 'rgba(168,135,106,0.22)';
      ctx.lineWidth   = 0.9;
      ctx.beginPath(); roughLine(ctx, padLeft, y - barH / 2, padLeft + bw, y - barH / 2, 0.6); ctx.stroke();
      ctx.beginPath(); roughLine(ctx, padLeft, y + barH / 2, padLeft + bw, y + barH / 2, 0.6); ctx.stroke();
    });
  } else {
    data.forEach((d, i) => {
      const y   = padTop + i * rowH + rowH / 2;
      const barW = (d.value / maxVal) * barArea;
      const r   = Math.min(barH / 2, 6);
      const bw  = Math.max(barW, r * 2);

      ctx.fillStyle = C.text;
      ctx.textAlign = 'right';
      ctx.fillText(d.label.length > 22 ? d.label.slice(0, 21) + '…' : d.label, padLeft - 8, y);

      const hasCats = d.cats && Object.keys(d.cats).length > 0;
      if (hasCats) {
        // Stacked segments using clip for rounded corners
        ctx.save();
        roundRect(ctx, padLeft, y - barH / 2, bw, barH, r);
        ctx.clip();
        let segX = padLeft;
        for (const item of LEGEND_ITEMS) {
          const count = item.cats.reduce((s, c) => s + (d.cats[c] || 0), 0);
          if (!count) continue;
          const segW = (count / maxVal) * barArea;
          ctx.fillStyle = item.color;
          ctx.fillRect(segX, y - barH / 2, segW + 1, barH);
          hitRegions.push({ x: segX, y: y - barH / 2, w: segW, h: barH, label: item.label, color: item.color, count });
          segX += segW;
        }
        ctx.restore();
      } else {
        const grad = ctx.createLinearGradient(padLeft, 0, padLeft + barW, 0);
        grad.addColorStop(0, C.fill);
        grad.addColorStop(1, C.fillAlt);
        ctx.fillStyle = grad;
        roundRect(ctx, padLeft, y - barH / 2, bw, barH, r);
        ctx.fill();
        hitRegions.push({ x: padLeft, y: y - barH / 2, w: bw, h: barH, label: d.label, color: C.fill, count: d.value });
      }

      ctx.strokeStyle = hasCats ? 'rgba(102,87,71,0.35)' : C.accent;
      ctx.lineWidth   = 0.9;
      ctx.beginPath(); roughLine(ctx, padLeft, y - barH / 2, padLeft + bw, y - barH / 2, 0.6); ctx.stroke();
      ctx.beginPath(); roughLine(ctx, padLeft, y + barH / 2, padLeft + bw, y + barH / 2, 0.6); ctx.stroke();

      ctx.fillStyle = C.text;
      ctx.textAlign = 'left';
      ctx.fillText(d.value, padLeft + bw + 6, y);
    });

    // Legend, for bars split by category (today's sites are counted without categories)
    if (data.some((d) => d.cats)) {
      ctx.font = `400 ${labelFs}px Fredoka, sans-serif`;
      ctx.textBaseline = 'middle';
      const legY     = h - 14;
      const legItemW = Math.min(88, (w - padLeft - 8) / LEGEND_ITEMS.length);
      LEGEND_ITEMS.forEach((item, i) => {
        const lx = padLeft + i * legItemW;
        ctx.fillStyle = item.color;
        roundRect(ctx, lx, legY - 5, 11, 10, 3);
        ctx.fill();
        ctx.fillStyle = C.text;
        ctx.textAlign = 'left';
        ctx.fillText(item.label, lx + 15, legY);
      });
    }
  }

  return { type: 'bar', regions: hitRegions };
}

function drawLineChart(canvas, data) {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);

  const isEmpty  = !data.length;
  const maxVal   = isEmpty ? 5 : Math.max(...data.map(d => d.value), 1);
  const padLeft  = 44;
  const padRight = 16;
  const padTop   = 16;
  const padBot   = 40;
  const chartW   = w - padLeft - padRight;
  const chartH   = h - padTop - padBot;
  const labelFs  = Math.min(11, w * 0.016);

  // Horizontal grid lines + Y-axis labels
  const ySteps = 4;
  ctx.font = `400 ${labelFs}px Fredoka, sans-serif`;
  ctx.textAlign    = 'right';
  for (let s = 0; s <= ySteps; s++) {
    const val = isEmpty ? s : Math.round((maxVal / ySteps) * s);
    const y   = padTop + chartH - (s / ySteps) * chartH;
    ctx.strokeStyle = C.grid;
    ctx.lineWidth   = 0.8;
    ctx.beginPath(); roughLine(ctx, padLeft, y, padLeft + chartW, y, 0.7); ctx.stroke();
    // avoid cramping the 0 label against the axis
    ctx.textBaseline = s === 0 ? 'bottom' : 'middle';
    ctx.fillStyle    = isEmpty ? 'rgba(102,87,71,0.3)' : C.text;
    ctx.fillText(val, padLeft - 5, s === 0 ? y - 1 : y);
  }

  // Axes
  const axisColor = isEmpty ? 'rgba(102,87,71,0.3)' : C.text;
  ctx.strokeStyle = axisColor;
  ctx.lineWidth   = 1.3;
  ctx.beginPath(); roughLine(ctx, padLeft, padTop, padLeft, padTop + chartH, 1.1); ctx.stroke();
  ctx.beginPath(); roughLine(ctx, padLeft, padTop + chartH, padLeft + chartW, padTop + chartH, 0.9); ctx.stroke();

  if (isEmpty) return;

  const pts = data.map((d, i) => ({
    x: padLeft + (data.length === 1 ? chartW / 2 : (i / (data.length - 1)) * chartW),
    y: padTop + chartH - (d.value / maxVal) * chartH,
    value: d.value,
    label: d.label,
  }));

  // Area fill with bezier spline
  const areaGrad = ctx.createLinearGradient(0, padTop, 0, padTop + chartH);
  areaGrad.addColorStop(0, 'rgba(168,135,106,0.28)');
  areaGrad.addColorStop(1, 'rgba(168,135,106,0.02)');
  ctx.fillStyle = areaGrad;
  const axisY = padTop + chartH;
  ctx.beginPath();
  ctx.moveTo(pts[0].x, axisY);
  ctx.lineTo(pts[0].x, pts[0].y);
  drawSpline(ctx, pts, axisY);
  ctx.lineTo(pts[pts.length - 1].x, axisY);
  ctx.closePath();
  ctx.fill();

  // Line with bezier spline
  ctx.strokeStyle = C.fill;
  ctx.lineWidth   = 2.5;
  ctx.lineJoin    = 'round';
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  drawSpline(ctx, pts, axisY);
  ctx.stroke();

  // Dots
  pts.forEach(p => {
    ctx.beginPath();
    ctx.arc(p.x, p.y, 3.5, 0, Math.PI * 2);
    ctx.fillStyle   = '#f4d6be';
    ctx.strokeStyle = C.fill;
    ctx.lineWidth   = 2;
    ctx.fill();
    ctx.stroke();
  });

  // X-axis labels
  ctx.font = `400 ${labelFs}px Fredoka, sans-serif`;
  ctx.textBaseline = 'top';
  ctx.textAlign    = 'center';
  ctx.fillStyle    = C.text;
  const labelEvery = Math.max(1, Math.ceil(pts.length / 10));
  pts.forEach((p, i) => {
    if (data[i].label && i % labelEvery === 0) {
      ctx.fillText(data[i].label, p.x, padTop + chartH + 6);
    }
  });

  return { type: 'line', pts };
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

// ── Customize panel ────────────────────────────────────
const customizePanel   = document.getElementById('customizePanel');
const btnCustomize     = document.getElementById('btnCustomize');
const custRuleCount    = document.getElementById('custRuleCount');
const custDomainInput  = document.getElementById('custDomainInput');
const custAddDomain    = document.getElementById('custAddDomain');
const custPersistToggle = document.getElementById('custPersistToggle');
const custMaxDays      = document.getElementById('custMaxDays');
const custPatternInput = document.getElementById('custPatternInput');
const custAddPattern   = document.getElementById('custAddPattern');

let customizeVisible = false;
// No per-site rules, no age rule, no patterns: what an install with none stored has.
const noRules = () => ({ domains: [], maxAgeDays: null, blockedPatterns: [] });
// The stored per-site rules as last read or written; the Customize view shows them.
let customRules = noRules();
// The sites whose per-site rules are not applied now (G8): paused by the person, or
// standing down automatically, as the Paused sites section last read them (renderPaused).
let pausedNow = new Set();

const PATTERN_PRESETS = [
  { pattern: '_ga*',   label: 'Google Analytics',         why: 'Tracks sessions, page views, and events on sites using GA4' },
  { pattern: '_gid',   label: 'GA Session',               why: 'Counts you as a unique daily visitor; refreshes every 24 hours' },
  { pattern: '__utm*', label: 'Google UTM Legacy',        why: 'Classic Analytics cookie logging campaign source, medium, and keyword' },
  { pattern: '_fbp',   label: 'Facebook Pixel',           why: 'Meta Pixel tracking cookie placed on all partner sites' },
  { pattern: 'fr',     label: 'Facebook Advertising',     why: 'Stores a browser ID for ad targeting and frequency capping on Facebook' },
  { pattern: 'IDE',    label: 'Google DoubleClick',       why: 'Records and measures clicks on display ads across Google\'s ad network' },
  { pattern: '_tt_*',  label: 'TikTok Tracking',          why: 'TikTok\'s event cookie that measures ad conversion from campaigns' },
  { pattern: 'MUID',   label: 'Microsoft Advertising',    why: 'Cross-site user ID for ad targeting on Bing, MSN, and partner sites' },
];

// The categories a per-site rule has chips for; a rule decides no other category.
const CHIP_CATS = ['tracking', 'advertising', 'analytics', 'functional'];
const CAT_LABELS = { tracking: 'Tracking', advertising: 'Ads', analytics: 'Analytics', functional: 'Functional' };

btnCustomize?.addEventListener('click', () => {
  if (customizeVisible) { showHome(); return; }
  showPanel('customize');
});

// The per-site rules in force (CookieJarSettings.read: sync's, else an older install's
// local copy; finding F2), or none; those shown stay when they cannot be read.
async function loadCustomRules() {
  try {
    customRules = (await CookieJarSettings.read('sync', 'customRules')) || noRules();
  } catch (e) { /* unavailable outside extension context */ }
  updateCustRuleCount();
}

// A change to the per-site rules: edit(rules) changes the rules stored when the write runs
// (CookieJarSettings.write), so rules stored since the page loaded, by sync or another
// page, are kept (finding M3). The Customize view then shows what is stored. A write that
// fails (sync is full, say) says so and changes nothing. Resolves true once stored.
async function editRules(edit) {
  let saved = true;
  try {
    customRules = await CookieJarSettings.write('sync', 'customRules', (fresh) => {
      const rules = structuredClone(fresh || noRules());
      edit(rules);
      return rules;
    });
    showMessage('custRulesError', '');
  } catch {
    saved = false;
    showMessage('custRulesError', NOT_SAVED);
    await loadCustomRules();
  }
  renderCustomize();
  return saved;
}

function updateCustRuleCount() {
  if (!custRuleCount) return;
  const n = customRules.domains.length +
    (customRules.maxAgeDays !== null ? 1 : 0) +
    customRules.blockedPatterns.length;
  custRuleCount.textContent = `${n} rule${n === 1 ? '' : 's'} active`;
}

function renderPresets() {
  const container = document.getElementById('custPresets');
  if (!container) return;
  container.innerHTML = '';
  PATTERN_PRESETS.forEach(p => {
    const active = customRules.blockedPatterns.includes(p.pattern);
    const item = document.createElement('div');
    item.className = 'cust-preset-item' + (active ? ' active' : '');
    item.innerHTML = `
      <div class="cust-preset-check"><div class="cust-preset-check-inner"></div></div>
      <div class="cust-preset-text">
        <span class="cust-preset-name">${p.label}</span><code class="cust-preset-pattern">${p.pattern}</code>
        <p class="cust-preset-why">${p.why}</p>
      </div>`;
    // The preset as the person asked: off if it shows on; else on, once its preview is confirmed.
    item.addEventListener('click', () => {
      if (active) editRules((rules) => withoutPattern(rules, p.pattern));
      else askPattern(p.pattern, false);
    });
    container.appendChild(item);
  });
}

function renderCustomPatterns() {
  const container = document.getElementById('custCustomPatterns');
  if (!container) return;
  const presetSet = new Set(PATTERN_PRESETS.map(p => p.pattern));
  const userPatterns = customRules.blockedPatterns.filter(p => !presetSet.has(p));
  container.replaceChildren(...userPatterns.map(p => {
    const remove = make('span', { className: 'cust-pattern-chip-remove', textContent: '×' });
    remove.addEventListener('click', e => {
      e.stopPropagation();
      editRules((rules) => withoutPattern(rules, p));
    });
    return make('span', { className: 'cust-pattern-chip' }, `${p} `, remove);
  }));
}

// Each rule: its site, as text, and a chip per category it can decide; on a paused site,
// that it is not applied while paused (G8). Focus on a rule's × stays on it through a redraw.
function renderDomainList() {
  const container = document.getElementById('custDomainList');
  if (!container) return;
  redrawKeepingFocus(container, document.getElementById('custDomainHeading'), () => container.replaceChildren(...customRules.domains.map((rule) => {
    const remove = make('button', { className: 'cust-remove-btn', textContent: '×' });
    remove.dataset.site = rule.domain;
    remove.dataset.action = 'remove-rule';
    remove.addEventListener('click', () => editRules((rules) => {
      rules.domains = rules.domains.filter((d) => d.domain !== rule.domain);
    }));
    const chips = CHIP_CATS.map(cat => {
      const state = rule.overrides[cat];
      const chip = make('span', { className: 'cust-cat-chip', textContent: CAT_LABELS[cat] });
      if (state === true) chip.classList.add('allow');
      else if (state === false) chip.classList.add('block');
      chip.dataset.cat = cat;
      // The state after the one shown: allow, then block, then the global setting.
      const next = state === undefined ? true : state === true ? false : undefined;
      chip.addEventListener('click', () => editRules((rules) => {
        const stored = rules.domains.find((d) => d.domain === rule.domain);
        if (!stored?.overrides) return; // removed meanwhile
        if (next === undefined) delete stored.overrides[cat];
        else stored.overrides[cat] = next;
      }));
      return chip;
    });
    const paused = pausedNow.has(rule.domain) ? [make('span', { className: 'cust-domain-paused', textContent: 'not applied while paused' })] : [];
    return make('div', { className: 'cust-domain-item' },
      make('div', { className: 'cust-domain-header' }, make('span', { className: 'cust-domain-name', textContent: rule.domain }), ...paused, remove),
      make('div', { className: 'cust-domain-cats' }, ...chips),
      make('p', { className: 'cust-domain-hint', textContent: 'Tap a category to cycle: allow (green) → block (red) → inherit global' }));
  })));
}

// The days field shows the age rule's days. With the rule off it keeps what it held (30 at
// first), and while the person is typing in it, it keeps what they type.
function renderCustomize() {
  if (custPersistToggle) custPersistToggle.checked = customRules.maxAgeDays !== null;
  if (custMaxDays) {
    if (customRules.maxAgeDays !== null && document.activeElement !== custMaxDays) custMaxDays.value = customRules.maxAgeDays;
    custMaxDays.disabled = customRules.maxAgeDays === null;
  }
  renderPresets();
  renderCustomPatterns();
  renderDomainList();
  updateCustRuleCount();
  renderPaused();
}

// A rule is kept for a site (eTLD+1): scheme, path, port and subdomains are dropped.
// Text that names no site, such as a public suffix (co.uk), is not saved.
custAddDomain?.addEventListener('click', async () => {
  const domain = CookieJarSite.normaliseSiteInput(custDomainInput?.value ?? '');
  if (!domain) {
    showMessage('custDomainError', 'Enter a site like example.com');
    return;
  }
  showMessage('custDomainError', '');
  if (customRules.domains.find(d => d.domain === domain)) return;
  const saved = await editRules((rules) => {
    if (!rules.domains.some((d) => d.domain === domain)) rules.domains.push({ domain, overrides: {} });
  });
  if (saved) custDomainInput.value = '';
});

custDomainInput?.addEventListener('keydown', e => { if (e.key === 'Enter') custAddDomain?.click(); });
custDomainInput?.addEventListener('input', () => showMessage('custDomainError', ''));

// Turned on, the rule takes the days field's number, 1 day at least: the field may still
// hold what was typed before (the change handler below stores its clamp, not the text).
custPersistToggle?.addEventListener('change', () => {
  const maxAgeDays = custPersistToggle.checked ? Math.max(1, parseInt(custMaxDays?.value) || 30) : null;
  if (custMaxDays) custMaxDays.disabled = maxAgeDays === null;
  editRules((rules) => { rules.maxAgeDays = maxAgeDays; });
});

custMaxDays?.addEventListener('change', () => {
  if (customRules.maxAgeDays === null) return;
  const maxAgeDays = Math.max(1, parseInt(custMaxDays.value) || 30);
  editRules((rules) => { if (rules.maxAgeDays !== null) rules.maxAgeDays = maxAgeDays; });
});

// ── Block by cookie name: what a pattern would delete, first (B11) ──
// A pattern, typed or a preset turned on, first shows the stored cookies it would delete
// (CookieJarSettingsFile.patternMatches; names and sites as text), and is written only at
// Add pattern. A typed exact name Cookie Jar keeps to protect sign-ins and settings asks
// first: only Delete {name} takes it off the floor (customRules.floorOverrides, 50 names at
// most), and its preview then lists those cookies too. A pattern that would match every
// cookie (a wildcard with fewer than 3 other characters, such as * or .*) is not saved; an
// exact name of any length is.
const PATTERN_HINT = 'Use a full cookie name, or a pattern with at least 3 letters or digits, like _ga or __utm*';
const FLOOR_FULL = `At most ${CookieJarRules.MAX_FLOOR_OVERRIDES} cookie names can be deleted even though Cookie Jar keeps them. Remove one of those patterns first.`;
const custPatternPreview = document.getElementById('custPatternPreview');
// Each question's token: a later one, or an edit of the input, drops an earlier one.
let patternAsked = 0;

// The pattern and, when the person confirmed it, its name off the floor, out of rules.
function withoutPattern(rules, p) {
  rules.blockedPatterns = rules.blockedPatterns.filter((pattern) => pattern !== p);
  if (Array.isArray(rules.floorOverrides)) {
    rules.floorOverrides = rules.floorOverrides.filter((name) => name !== p);
    if (!rules.floorOverrides.length) delete rules.floorOverrides;
  }
}

// The question or the preview under the pattern input; with no parts, nothing.
function showPatternPanel(...parts) {
  if (!custPatternPreview) return;
  custPatternPreview.replaceChildren(...parts);
  custPatternPreview.hidden = !parts.length;
}

// A row of the panel's buttons: [label, className, onClick] each.
const panelButtons = (...buttons) => make('div', { className: 'fp-preview-row' }, ...buttons.map(([label, className, onClick]) => {
  const button = make('button', { className, textContent: label });
  button.addEventListener('click', onClick);
  return button;
}));

// The stored cookies a pattern would delete, listed as an import's preview lists them.
const MATCH_CLASSES = { matches: 'fp-preview-matches', matchesList: 'fp-preview-list' };
const matchesOf = (matches) => CookieJarSettingsFileUI.matchesOf(make, MATCH_CLASSES, matches);

// Pattern p, typed or a preset: the floor question for a typed exact name Cookie Jar keeps,
// else the preview.
async function askPattern(p, typed) {
  const asked = ++patternAsked;
  showPatternPanel();
  const cookies = await CookieJarSettings.storedCookies();
  if (asked !== patternAsked) return;
  if (!typed || !CookieJarSettingsFile.floorKeeps(p, cookies)) {
    previewPattern(p, cookies, false, asked);
    return;
  }
  const names = CookieJarRules.floorOverridesOf(customRules);
  if (!names.includes(p) && names.length >= CookieJarRules.MAX_FLOOR_OVERRIDES) {
    showMessage('custPatternError', FLOOR_FULL);
    return;
  }
  showPatternPanel(
    make('p', { className: 'cust-section-desc', textContent: `Delete ${p} even though Cookie Jar keeps it to protect sign-ins and settings?` }),
    panelButtons([`Delete ${p}`, 'cust-add-btn', () => previewPattern(p, cookies, true, asked)], ['Cancel', 'fp-io-btn', () => showPatternPanel()]));
}

// What p would delete under the rules stored now (its name off the floor once confirmed),
// with Add pattern, which writes it.
async function previewPattern(p, cookies, confirmed, asked) {
  let prefs;
  try {
    prefs = await CookieJarSettings.read('sync', 'preferences');
  } catch {
    prefs = CookiePrefs.mergePrefs(null);
  }
  if (asked !== patternAsked) return;
  const rules = confirmed ? { ...customRules, floorOverrides: [...CookieJarRules.floorOverridesOf(customRules), p] } : customRules;
  showPatternPanel(
    make('p', { className: 'cust-section-desc', textContent: `Add the pattern ${p}?` }),
    matchesOf(CookieJarSettingsFile.patternMatches(p, cookies, prefs, rules)),
    panelButtons(['Add pattern', 'cust-add-btn', () => addPattern(p, confirmed)], ['Cancel', 'fp-io-btn', () => showPatternPanel()]));
}

// Writes p onto the rules stored now, and its name off the floor when confirmed; a write
// that fails says so (editRules) and leaves the preview to try again. If another page took
// the last of the 50 names meanwhile, nothing is written and the page says why.
async function addPattern(p, confirmed) {
  let full = false;
  const saved = await editRules((rules) => {
    const names = CookieJarRules.floorOverridesOf(rules);
    if (confirmed && !names.includes(p)) {
      full = names.length >= CookieJarRules.MAX_FLOOR_OVERRIDES;
      if (full) throw new Error('no room off the floor');
      rules.floorOverrides = [...names, p];
    }
    if (!rules.blockedPatterns.includes(p)) rules.blockedPatterns.push(p);
  });
  if (full) {
    showMessage('custRulesError', '');
    showMessage('custPatternError', FLOOR_FULL);
    showPatternPanel();
    return;
  }
  if (!saved) return;
  showPatternPanel();
  if (custPatternInput && custPatternInput.value.trim() === p) custPatternInput.value = '';
}

custAddPattern?.addEventListener('click', () => {
  const p = custPatternInput?.value.trim() ?? '';
  if (!CookieJarRules.isAcceptablePattern(p)) {
    patternAsked += 1;
    showPatternPanel();
    showMessage('custPatternError', PATTERN_HINT);
    return;
  }
  showMessage('custPatternError', '');
  if (customRules.blockedPatterns.includes(p)) return;
  askPattern(p, true);
});

custPatternInput?.addEventListener('keydown', e => { if (e.key === 'Enter') custAddPattern?.click(); });
// What was typed changed: an open question or preview no longer applies.
custPatternInput?.addEventListener('input', () => {
  showMessage('custPatternError', '');
  patternAsked += 1;
  showPatternPanel();
});

loadCustomRules();

// ── Paused sites (F4, G1, G8) ──────────────────────────
// Every site where Cookie Jar stands down or holds still outside incognito (GET_PAUSES
// {detail}; the full page never opens in incognito): each reason with its source, its end
// and "not synced" where sync was full, and what the person can do. Resume ends their
// pause and the automatic ones; Turn back on ends their banners-off; a hold has no button
// (G1). A site marked "breaks repeatedly" lists the cookie names kept for a report, with
// Copy report. Every stored string is set as text (H11).
const custPausedList = document.getElementById('custPausedList');
// Each read's token, so a reply a later read overtook is dropped; and the next re-read, at
// the next end shown.
let pausedRead = 0;
let pausedTimer = null;
// What the list shows: the last reply drawn, with the day it was drawn on (an end shows its
// weekday once it is not today). A read that gives the same redraws nothing: during a call,
// the worker's writes to session storage bring a read about every 20 s.
let pausedShown = null;

// A reason: who or what (You, Automatic, Hold), its words, then its marks.
const reasonLine = (source, text, ...marks) => make('li', { className: 'cust-paused-reason' },
  make('span', { className: 'cust-paused-source', textContent: source }), ' ', [text, ...marks.filter(Boolean)].join(' · '));

function pausedReasons(entry, now) {
  const until = (end) => (typeof end === 'number' ? `until ${CookieJarStatus.clock(end, now)}` : '');
  const lines = [];
  if (entry.you) lines.push(reasonLine('You', CookieJarStatus.text('paused-by-you', { site: entry.site }), entry.synced ? '' : 'not synced'));
  for (const pause of entry.auto) {
    lines.push(reasonLine('Automatic', CookieJarStatus.text(pause.reason, {}), pause.repeat ? 'breaks repeatedly' : until(pause.until)));
  }
  for (const hold of entry.holds) {
    lines.push(hold.kind === 'signin' ? reasonLine('Hold', CookieJarStatus.text('signin-hold', { until: hold.until, now }))
      : reasonLine('Hold', CookieJarStatus.text('live-session', {}), until(hold.until)));
  }
  if (entry.bannersOff) lines.push(reasonLine('You', CookieJarStatus.text('site-banners-off-by-you', {}), entry.bannersSynced ? '' : 'not synced'));
  return lines;
}

// Resume or Turn back on, then the list again; a change the worker did not make says so.
async function pausedAction(msg) {
  let reply = null;
  try { reply = await chrome.runtime.sendMessage(msg); } catch { /* no answer */ }
  showMessage('custPausedError', reply?.ok ? '' : NOT_SAVED);
  renderPaused();
}

// The site's report, with the names kept for it, on the clipboard.
async function copyReport(entry, button) {
  const names = entry.names.map((name) => ({ name, at: null }));
  const text = CookieJarReport.buildText({ events: [], counts: [], names }, {
    site: entry.site, includeSite: true, version: chrome.runtime.getManifest().version,
    whatHappened: 'This site breaks repeatedly while Cookie Jar is on', includeNames: true,
  });
  try {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
  } catch {
    showMessage('custPausedError', 'The report could not be copied. Try again.');
  }
}

function pausedRow(entry, now) {
  const buttons = [];
  const button = (label, action, onClick) => {
    const b = make('button', { className: 'cust-add-btn cust-paused-btn', textContent: label });
    b.dataset.site = entry.site;
    b.dataset.action = action;
    b.addEventListener('click', () => onClick(b));
    buttons.push(b);
  };
  if (entry.you || entry.auto.length) button('Resume', 'resume', () => pausedAction({ type: 'RESUME_SITE', site: entry.site, incognito: false }));
  if (entry.bannersOff) {
    button('Turn back on', 'turn-back-on', () => pausedAction({ type: 'TURN_BACK_ON', site: entry.site, incognito: false, reason: 'site-banners-off-by-you' }));
  }
  if (Array.isArray(entry.names)) button('Copy report', 'copy-report', (b) => copyReport(entry, b));
  const parts = [
    make('div', { className: 'cust-domain-header' },
      make('span', { className: 'cust-domain-name', textContent: entry.site }), make('span', { className: 'cust-paused-actions' }, ...buttons)),
    make('ul', { className: 'cust-paused-reasons' }, ...pausedReasons(entry, now)),
  ];
  if (Array.isArray(entry.names)) {
    parts.push(make('p', { className: 'cust-domain-hint', textContent: `Cookie names kept for a report: ${entry.names.join(', ') || 'none'}` }));
  }
  return make('div', { className: 'cust-paused-item' }, ...parts);
}

// Reads the list, shows it, and marks the per-site rules of the paused sites (G8). A read
// that works takes away the message of one that did not. A reply the list shows already
// redraws nothing; a redraw keeps focus on the same site's same button, or puts it on the
// list's heading.
const PAUSED_UNREAD = 'The paused sites could not be read. Try again.';
async function renderPaused() {
  const read = ++pausedRead;
  let reply = null;
  try { reply = await chrome.runtime.sendMessage({ type: 'GET_PAUSES', incognito: false, detail: true }); } catch { /* no answer */ }
  if (read !== pausedRead || !custPausedList) return;
  if (!Array.isArray(reply?.sites)) {
    showMessage('custPausedError', PAUSED_UNREAD);
    return;
  }
  if (document.getElementById('custPausedError')?.textContent === PAUSED_UNREAD) showMessage('custPausedError', '');
  const now = Date.now();
  const shown = JSON.stringify([new Date(now).toDateString(), reply.sites]);
  if (shown !== pausedShown) {
    pausedShown = shown;
    pausedNow = new Set(reply.sites.filter((e) => e.you || e.auto.some((p) => p.kind === 'standDown')).map((e) => e.site));
    redrawKeepingFocus(custPausedList, document.getElementById('custPausedHeading'), () => custPausedList.replaceChildren(
      ...(reply.sites.length ? reply.sites.map((entry) => pausedRow(entry, now)) : [make('p', { className: 'cust-domain-hint', textContent: 'No paused sites.' })])));
    renderDomainList();
  }
  clearTimeout(pausedTimer);
  const ends = reply.sites.flatMap((e) => [...e.auto, ...e.holds].map((p) => p.until)).filter((t) => typeof t === 'number' && t > now);
  if (ends.length) pausedTimer = setTimeout(() => { if (customizeVisible) renderPaused(); }, Math.min(Math.min(...ends) - now + 1000, 2 ** 31 - 1));
}

// ── Forget Cookie Jar's history (H10) ──────────────────
// Asks first; then says what went and what stayed.
const HISTORY_FORGOTTEN = 'Cleared statistics, diagnostics, automatic pauses and answered-banner records. Kept your paused sites, your rules and the sites where you answer banners yourself.';
document.getElementById('custForget')?.addEventListener('click', async () => {
  if (!confirm("Forget Cookie Jar's history? Its statistics, diagnostics, automatic pauses and answered-banner records are cleared. Your paused sites, your rules and the sites where you answer banners yourself are kept.")) return;
  let reply = null;
  try { reply = await chrome.runtime.sendMessage({ type: 'FORGET_HISTORY' }); } catch { /* no answer */ }
  const status = document.getElementById('custForgetStatus');
  if (status) {
    status.textContent = reply?.ok ? HISTORY_FORGOTTEN : "Cookie Jar's history could not be cleared. Try again.";
    status.scrollIntoView({ block: 'nearest' });
  }
  renderPaused();
});

// A change made elsewhere (the popup, Options, another device by sync) shows at once: the
// rows, and the per-site rules with their count and the paused sites (renderCustomize).
CookieJarSettings.follow(['preferences', 'customRules', 'pausedSites', 'bannersOffSites'], async () => {
  renderRows();
  await loadCustomRules();
  if (customizeVisible) renderCustomize();
});
// So does any other change to the paused sites: a pause kept while sync was full, an
// automatic one, a site's record, a sign-in hold, a call. The This site card follows the
// same keys (CookieJarStatusView.SITE_KEYS).
CookieJarSettings.follow(CookieJarStatusView.SITE_KEYS, () => {
  if (customizeVisible) renderPaused();
});

// ── This site (spec 5.4) ───────────────────────────────
// The tab the full page came from (?from=), first on Home, where the popup's More opens the
// page (?panel=site): every reason that applies there, in its full words, with all its
// buttons; "Your settings", the preferences that apply on every site, each with Turn on;
// and every note (CookieJarStatusView.forSite, drawn by CookieJarSiteView). Each button
// sends what the popup's sends (CookieJarActions), and #siteResult then says what still
// applies. Of an incognito tab only that it is incognito is read, and the worker is never
// asked for its status, so nothing of it shows in this window (stories H3, H8). The card
// follows the tab and what it shows. With no from, it stays hidden.
const siteFrom = originTabId();
const siteCard = document.getElementById('siteCard');
const siteHeading = document.getElementById('siteHeading');
const siteView = document.getElementById('siteView');
const siteResult = document.getElementById('siteResult');
const SITE_CLOSED = 'The tab you came from is closed.';
const SITE_INCOGNITO = "The tab you came from is in an incognito window. What Cookie Jar does there shows only in that window's popup.";
const SITE_UNREAD = 'This site could not be read. Try again.';

// The worker's status the card shows: null when it shows none (the tab is closed or
// incognito, or its status could not be read). The result line's text while it waits for
// the draw after its action (sitePending), and what the card drew when the line was written
// (siteResultDrawn), so that the line goes once the card draws anything else. Each read's
// token, so that a read a later one overtook draws nothing; the timer of the next end the
// card shows; and the timer of a burst of stored changes.
let siteStatusShown = null;
let sitePending = null;
let siteResultDrawn = null;
let siteRead = 0;
let siteTimer = null;
let siteSoonTimer = null;

// The worker's reply, or undefined when it does not answer; it never rejects.
async function siteSend(msg) {
  try {
    return await chrome.runtime.sendMessage(msg);
  } catch {
    return undefined;
  }
}

// The buttons' actions, on the card's tab and status. Their save is the switches' write:
// true once stored, false when it was not; it never rejects either.
const siteActions = CookieJarActions.create({
  send: siteSend,
  tabId: () => siteFrom,
  status: () => siteStatusShown,
  save: (change) => CookieJarSettings.write('sync', 'preferences', change).then(() => true, () => false),
  ask: CookieJarAsk.ask,
});
const siteHandles = (action) => Object.hasOwn(siteActions, action);

// The preferences in force, read as the popup reads them; the defaults when they cannot be.
async function sitePrefs() {
  try {
    return await CookieJarSettings.read('sync', 'preferences');
  } catch {
    return CookiePrefs.mergePrefs(null);
  }
}

// What the card shows of the tab: {subject, heading, message, status}. A tab Chrome cannot
// find is closed. Of an incognito tab, nothing else is read and nothing is asked.
async function readSiteTab() {
  let tab;
  try {
    tab = await chrome.tabs.get(siteFrom);
  } catch {
    return { subject: 'closed', heading: 'This site', message: SITE_CLOSED, status: null };
  }
  const { incognito } = tab;
  if (incognito) return { subject: 'incognito', heading: 'This site', message: SITE_INCOGNITO, status: null };
  const status = await siteSend({ type: 'GET_SITE_STATUS', tabId: siteFrom });
  if (!status) return { subject: 'unread', heading: 'This site', message: SITE_UNREAD, status: null };
  return { subject: `site ${status.site}`, heading: status.site ? `This site: ${status.site}` : 'This tab', message: '', status };
}

// Reads the tab and the preferences, then draws the card: its heading, its message, its
// lines, and a timer for 1 s after the next end it shows (a snooze's, say), which nothing
// stored marks. A read that a later one overtook draws nothing. A result about something
// else (the tab went to another site, or closed) goes.
async function renderSite() {
  const read = ++siteRead;
  const [shown, prefs] = await Promise.all([readSiteTab(), sitePrefs()]);
  if (read !== siteRead) return;
  siteStatusShown = shown.status;
  if (siteHeading.textContent !== shown.heading) siteHeading.textContent = shown.heading;
  showMessage('siteMessage', shown.message);
  const now = Date.now();
  const model = CookieJarStatusView.forSite(shown.status, CookieJarPolicy.settingsReasons(prefs), { handles: siteHandles, now });
  CookieJarSiteView.render(siteView, model, { onAction: runSiteAction, buttonClass: 'cust-add-btn', heading: siteHeading });
  // An action's result is written by the first draw after it, which read what the action
  // left; it stays while the card draws the same, and goes when it draws anything else.
  const drawn = JSON.stringify([shown.subject, model]);
  if (sitePending !== null) {
    siteResult.textContent = sitePending;
    siteResultDrawn = drawn;
    sitePending = null;
  } else if (siteResult.textContent && siteResultDrawn !== drawn) {
    siteResult.textContent = '';
  }
  clearTimeout(siteTimer);
  const ends = (shown.status?.reasons || []).map((r) => r.until).filter((until) => typeof until === 'number' && until > now);
  if (ends.length) siteTimer = setTimeout(renderSite, Math.min(Math.min(...ends) - now + 1000, 2 ** 31 - 1));
}

// A draw 200 ms after the last of a burst of stored changes: the burst draws once.
function renderSiteSoon() {
  clearTimeout(siteSoonTimer);
  siteSoonTimer = setTimeout(renderSite, 200);
}

// A button's action. Done, the result line says so, and what still applies after it
// (CookieJarStatus.doneText, from the status its button was on); not done, that the change
// was not saved; Choose again, which asks its own question, says nothing. Then the card is
// drawn again. Focus left on nothing (the question closed after its button went with its
// line, say) goes to the heading. While one runs, until the card is drawn again, a click on
// any of its buttons (a second click on the same one included) does nothing (siteActing): no
// second message, and the result line stays as it is. The buttons, and focus, stay as they
// are.
let siteActing = false;
async function runSiteAction(action, reason) {
  if (siteActing) return;
  siteActing = true;
  try {
    const shown = siteStatusShown;
    siteResult.textContent = '';
    sitePending = null;
    let done;
    try {
      done = await siteActions[action](reason);
    } catch {
      done = false;
    }
    if (done !== CookieJarActions.QUIET) {
      sitePending = done
        ? CookieJarStatus.doneText(action, CookieJarStatus.remainingAfter({ reason, action }, shown?.reasons || []),
          { site: shown?.site ?? null, incognito: shown?.incognito ?? false, now: Date.now() })
        : NOT_SAVED;
    }
    // Its own read again, which a later read can overtake: the one that draws writes the line.
    await renderSite();
    if (!document.activeElement || document.activeElement === document.body) siteHeading.focus();
  } finally {
    siteActing = false;
  }
}

// With a from, the card shows, and draws once; then again on each change to what it
// shows: the stored values it and the paused list follow (SITE_KEYS), the tab's own record
// while the tab waits for content.js (tab-unknown: content.js's report fires no load
// event), the tab loading or going to another page, and the tab closing. Opened by More
// (?panel=site), the page shows Home with the card in view and focus on its heading.
if (siteFrom !== null && siteCard) {
  siteCard.classList.remove('fp-hidden');
  CookieJarSettings.follow(CookieJarStatusView.SITE_KEYS, () => renderSiteSoon());
  chrome.storage.onChanged.addListener((changes, area) => {
    const waiting = (siteStatusShown?.reasons || []).some((r) => r.reason === 'tab-unknown');
    if (waiting && CookieJarStatusView.recordChanged(changes, area, siteFrom)) renderSiteSoon();
  });
  chrome.tabs.onUpdated.addListener((id, changeInfo) => {
    if (id === siteFrom && (changeInfo.status === 'complete' || 'url' in changeInfo)) renderSite();
  });
  chrome.tabs.onRemoved.addListener((id) => {
    if (id === siteFrom) renderSite();
  });
  renderSite().then(() => {
    if (new URLSearchParams(location.search).get('panel') !== 'site') return;
    showHome();
    siteCard.scrollIntoView({ block: 'nearest' });
    siteHeading.focus({ preventScroll: true });
  });
}

// ── Contact form ───────────────────────────────────────
let recaptchaPassed = false;

document.getElementById('recaptchaCheck')?.addEventListener('click', function () {
  recaptchaPassed = !recaptchaPassed;
  this.classList.toggle('checked', recaptchaPassed);
  this.setAttribute('aria-checked', String(recaptchaPassed));
});

document.getElementById('contactForm')?.addEventListener('submit', async e => {
  e.preventDefault();
  const form    = document.getElementById('contactForm');
  const name    = document.getElementById('cfName')?.value.trim();
  const email   = document.getElementById('cfEmail')?.value.trim();
  const subject = document.getElementById('cfSubject')?.value.trim();
  const message = document.getElementById('cfMessage')?.value.trim();
  const success = document.getElementById('contactSuccess');
  const submit  = document.getElementById('contactSubmit');
  if (!name || !email || !subject || !message || !recaptchaPassed) return;

  submit.disabled = true;

  try {
    const res = await fetch('https://formspree.io/f/maqklpga', {
      method: 'POST',
      headers: { 'Accept': 'application/json' },
      body: new FormData(form),
    });

    if (res.ok) {
      if (success) success.classList.remove('fp-hidden');
      form.reset();
      recaptchaPassed = false;
      document.getElementById('recaptchaCheck')?.classList.remove('checked');
      setTimeout(() => {
        if (success) success.classList.add('fp-hidden');
        submit.disabled = false;
      }, 5000);
    } else {
      submit.disabled = false;
      if (success) {
        success.textContent = 'Something went wrong. Please try again.';
        success.classList.remove('fp-hidden');
        setTimeout(() => {
          success.textContent = 'Thanks! Your message has been sent. We\'ll be in touch soon.';
          success.classList.add('fp-hidden');
        }, 4000);
      }
    }
  } catch {
    submit.disabled = false;
  }
});

// The popup's "Send privately" (spec 5.10) opens this page with ?panel=contact&report=1:
// the contact panel, with "Broken site report" as the subject and the report the person
// previewed as the message, taken from the worker once (TAKE_REPORT_DRAFT). Nothing is sent
// until the person submits the form.
async function takeReportDraft() {
  const params = new URLSearchParams(location.search);
  if (params.get('panel') !== 'contact' || params.get('report') !== '1') return;
  showPanel('contact');
  const draft = await chrome.runtime.sendMessage({ type: 'TAKE_REPORT_DRAFT' }).catch(() => null);
  if (!draft || typeof draft.text !== 'string') return;
  document.getElementById('cfSubject').value = 'Broken site report';
  document.getElementById('cfMessage').value = draft.text;
}
takeReportDraft();

// ── Render orchestrator ────────────────────────────────
// The period's counts (CookieJarStats, at the page's time): the headline its total; "By
// Website" today's top sites, today only; "Over Time" its series, by hour for Today and by
// day otherwise; "Breakdown" its categories.
async function renderStats() {
  if (!statsCanvas) return;

  const statsLoading = document.getElementById('statsLoading');
  statsCanvas.style.display = 'none';
  statsEmpty.style.display  = 'none';
  if (statsLoading) statsLoading.classList.add('visible');

  const stats = await readStats();
  const now = Date.now();

  if (statsLoading) statsLoading.classList.remove('visible');

  const { total, byCategory } = CookieJarStats.totals(stats, activePeriod, now);
  statsCount.textContent = `${total} cookie${total === 1 ? '' : 's'} blocked`;

  let data = [];
  let emptyText = STATS_EMPTY_TEXT;
  if (activeType === 'bar') {
    if (activePeriod !== 'today') emptyText = SITES_TODAY_ONLY;
    else {
      data = CookieJarStats.topSites(stats, now).slice(0, BAR_ROWS).map(({ site, count }) => ({ label: site, value: count }));
      if (total && !data.length) emptyText = NO_SITES_TODAY;
    }
  } else if (total) {
    data = activeType === 'line'
      ? CookieJarStats.series(stats, activePeriod, now).map((point) => ({ label: point.label, value: point.total }))
      : Object.entries(byCategory).sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value }));
  }

  const isEmpty = data.length === 0;
  statsEmpty.textContent = emptyText;
  statsEmpty.style.display  = isEmpty ? '' : 'none';
  statsCanvas.style.display = '';

  requestAnimationFrame(() => {
    if (activeType === 'bar') {
      chartHitData = drawBarChart(statsCanvas, data);
    } else if (activeType === 'line') {
      chartHitData = drawLineChart(statsCanvas, data);
    } else {
      chartHitData = drawDonutChart(statsCanvas, data);
    }
  });
}

// ── Donut chart ────────────────────────────────────────
const DONUT_COLORS = {
  tracking:       { fill: '#c9806a', stroke: '#8b4d3f' },
  'third-party':  { fill: '#c9806a', stroke: '#8b4d3f' },
  advertising:    { fill: '#c9806a', stroke: '#8b4d3f' },
  analytics:      { fill: '#c4a84e', stroke: '#8b7030' },
  session:        { fill: '#8aaa7a', stroke: '#4a7a5a' },
  authentication: { fill: '#8aaa7a', stroke: '#4a7a5a' },
  functional:     { fill: '#8aaa7a', stroke: '#4a7a5a' },
  unknown:        { fill: '#a8876a', stroke: '#7a5c3f' },
};

function drawDonutChart(canvas, data) {
  const { ctx, w, h } = setupCanvas(canvas);
  ctx.clearRect(0, 0, w, h);
  if (!data.length) return { type: 'donut', slices: [] };

  const total   = data.reduce((s, d) => s + d.value, 0);
  const cx      = w * 0.4;
  const cy      = h / 2;
  const outerR  = Math.min(cx * 0.82, cy * 0.82);
  const innerR  = outerR * 0.56;
  const labelFs = Math.min(11, w * 0.016);
  let startAngle = -Math.PI / 2;
  const slices = [];

  for (const item of data) {
    const color    = DONUT_COLORS[item.label] || { fill: '#a8876a', stroke: '#7a5c3f' };
    const angle    = (item.value / total) * 2 * Math.PI;
    const endAngle = startAngle + angle;

    ctx.beginPath();
    ctx.moveTo(cx + innerR * Math.cos(startAngle), cy + innerR * Math.sin(startAngle));
    ctx.arc(cx, cy, outerR, startAngle, endAngle);
    ctx.arc(cx, cy, innerR, endAngle, startAngle, true);
    ctx.closePath();
    ctx.fillStyle   = color.fill;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth   = 1;
    ctx.stroke();

    slices.push({ startAngle, endAngle, label: item.label, value: item.value, color: color.fill, cx, cy, innerR, outerR });
    startAngle = endAngle;
  }

  // Center label
  function fmtNum(n) {
    if (n >= 1e9) return (n / 1e9).toFixed(n >= 1e10 ? 0 : 1).replace(/\.0$/, '') + 'B';
    if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
    if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'K';
    return String(n);
  }
  ctx.textAlign    = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle    = C.text;
  ctx.font = `700 ${Math.min(38, h * 0.19)}px Fredoka, sans-serif`;
  ctx.fillText(fmtNum(total), cx, cy - Math.min(12, h * 0.06));
  ctx.font = `400 ${Math.min(15, h * 0.075)}px Fredoka, sans-serif`;
  ctx.fillStyle = 'rgba(102,87,71,0.6)';
  ctx.fillText('blocked', cx, cy + Math.min(16, h * 0.08));

  // Legend
  const legX      = cx + outerR + 18;
  const legItemH  = Math.min(20, (h - 16) / data.length);
  const legStartY = (h - data.length * legItemH) / 2;

  ctx.font      = `400 ${labelFs}px Fredoka, sans-serif`;
  ctx.textAlign = 'left';
  data.forEach((item, i) => {
    const color = DONUT_COLORS[item.label] || { fill: '#a8876a' };
    const ly    = legStartY + i * legItemH + legItemH / 2;
    const pct   = Math.round((item.value / total) * 100);
    ctx.fillStyle = color.fill;
    roundRect(ctx, legX, ly - 5, 10, 10, 3);
    ctx.fill();
    ctx.fillStyle    = C.text;
    ctx.textBaseline = 'middle';
    const cap = item.label.charAt(0).toUpperCase() + item.label.slice(1);
    ctx.fillText(`${cap} — ${pct}%`, legX + 15, ly);
  });

  return { type: 'donut', slices };
}

// ── Export stats CSV ───────────────────────────────────
// Every day kept (90 at most), one row each: date, total, then each category's count
// (CookieJarStats.toCsv). Nothing is exported before the first count.
document.getElementById('statsExportBtn')?.addEventListener('click', async () => {
  const now = Date.now();
  const stats = CookieJarStats.rollover(await readStats(), now);
  if (!Object.keys(stats.days).length) return;
  const blob = new Blob([CookieJarStats.toCsv(stats)], { type: 'text/csv' });
  const url  = URL.createObjectURL(blob);
  const a    = Object.assign(document.createElement('a'), { href: url, download: `cookie-jar-stats-${CookieJarStats.dateKey(now)}.csv` });
  a.click();
  URL.revokeObjectURL(url);
});

// ── Export / Import settings ───────────────────────────
// The same file as Options' (CookieJarSettingsFile.build): the settings in force and the
// person's paused sites (CookieJarSettings.forFile).
const { SETTINGS_UNREAD } = CookieJarSettingsFileUI;
document.getElementById('fpExportSettings')?.addEventListener('click', async () => {
  let text;
  try {
    text = CookieJarSettingsFile.build(await CookieJarSettings.forFile());
  } catch {
    showMessage('fpImportError', SETTINGS_UNREAD);
    return;
  }
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `cookie-jar-settings-${new Date().toISOString().slice(0, 10)}.json` });
  a.click();
  URL.revokeObjectURL(url);
});

// The flow both settings pages share (CookieJarSettingsFileUI.wireImport): what a file would
// change shows first, each name it would take off the floor with its own question, and
// nothing is written until Import. The import button says how it went, and what could not be
// done shows under it. Once the file is stored, the page shows what is stored: the rows, and
// an open Customize view's rules, so its × and chips act on them.
const IMPORT_LABEL = '↑ Import Settings';

// The import button says how an import went, for 2 seconds.
function flashImport(text) {
  const button = document.getElementById('fpImportSettings');
  if (!button) return;
  button.textContent = text;
  setTimeout(() => { button.textContent = IMPORT_LABEL; }, 2000);
}

CookieJarSettingsFileUI.wireImport({
  ids: {
    open: 'fpImportSettings', input: 'fpImportFile', preview: 'fpImportPreview', changes: 'fpImportChanges', pauses: 'fpImportPauses',
    merge: 'fpImportMerge', replace: 'fpImportReplace', confirm: 'fpImportConfirm', cancel: 'fpImportCancel',
  },
  make,
  heading: 'h4',
  classes: {
    heading: 'fp-preview-area', list: 'fp-preview-list', ...MATCH_CLASSES,
    question: 'cust-section-desc', toggle: 'fp-io-btn', empty: 'cust-section-desc',
  },
  on: {
    chosen: () => showMessage('fpImportError', ''),
    invalid: () => flashImport('✗ Invalid file'),
    tooBig: () => showMessage('fpImportError', CookieJarSettingsFileUI.FILE_TOO_BIG),
    unread: () => showMessage('fpImportError', SETTINGS_UNREAD),
    notSaved: () => showMessage('fpImportError', NOT_SAVED),
    imported: async ({ pauses }) => {
      showMessage('fpImportError', pauses ? '' : CookieJarSettingsFileUI.PAUSES_NOT_IMPORTED);
      if (pauses) flashImport('✓ Imported');
      await renderRows();
      await loadCustomRules();
      if (customizeVisible) renderCustomize();
    },
  },
});

// ── Donut tooltip hit-test ─────────────────────────────
const _origMouseMove = statsCanvas?.onmousemove;
if (statsCanvas) {
  statsCanvas.addEventListener('mousemove', e => {
    if (!chartHitData || chartHitData.type !== 'donut') return;
    const rect  = statsCanvas.getBoundingClientRect();
    const mx    = e.clientX - rect.left;
    const my    = e.clientY - rect.top;
    const slice = chartHitData.slices.find(s => {
      const d = Math.hypot(mx - s.cx, my - s.cy);
      if (d < s.innerR || d > s.outerR) return false;
      let a = Math.atan2(my - s.cy, mx - s.cx);
      const norm = ang => ((ang % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      return norm(a) >= norm(s.startAngle) && norm(a) <= norm(s.endAngle);
    });
    if (slice) {
      showTooltip({ label: slice.label, value: slice.value, color: slice.color }, e.clientX, e.clientY);
    } else {
      hideTooltip();
    }
  });
}
