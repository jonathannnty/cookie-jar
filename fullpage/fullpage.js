'use strict';

// An element with the given properties (className, textContent, ...) and children.
// Stored strings reach the page only this way, as text.
function make(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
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

// The popup's three rows, which act on all sites (CookieJarRows), each a cookie switch
// named by its label. Per-category switches are in Options' Advanced mode.
function buildRows() {
  document.getElementById('fpRows')?.replaceChildren(...CookieJarRows.ROWS.map(({ id, flavour, label }) => {
    const input = make('input', { type: 'checkbox', id: `fp-tog-${id}` });
    input.setAttribute('aria-labelledby', `fp-label-${id}`);
    input.addEventListener('change', () => changeRow(id, input.checked));
    const toggle = make('label', { className: 'fp-toggle' }, input,
      make('div', { className: 'fp-track' },
        make('div', { className: 'fp-thumb' }, make('img', { src: `../icons/cookie-${flavour}.svg`, alt: '', loading: 'lazy' }))));
    toggle.dataset.flavor = flavour;
    return make('div', { className: 'fp-toggle-row' }, toggle,
      make('span', { className: 'fp-toggle-label', id: `fp-label-${id}`, textContent: label }));
  }));
}

// Each row's switch shows the preferences in force (CookieJarSettings.read: sync's, else an
// older install's local copy; finding F2); the defaults when they cannot be read.
async function renderRows() {
  let prefs;
  try {
    prefs = await CookieJarSettings.read('sync', 'preferences');
  } catch {
    prefs = CookiePrefs.mergePrefs(null);
  }
  for (const { id } of CookieJarRows.ROWS) {
    const input = document.getElementById(`fp-tog-${id}`);
    if (input) input.checked = CookieJarRows.isChecked(id, prefs);
  }
}

// What the page says when a change could not be stored.
const NOT_SAVED = 'The change was not saved. Try again.';

// A row changed: after the page's earlier writes, the stored preferences are read again
// and written with this one change (CookieJarSettings.write, which runs the page's
// writes one after another, so a quick second change reads the first one's result); a
// failed read or write says so. The switches then show what is stored.
async function changeRow(id, checked) {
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
// value, as text. Labels come from the blocked log (sites, categories).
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
function getPeriodStart(period) {
  const now = Date.now();
  const d = new Date();
  switch (period) {
    case 'today': {
      d.setHours(0, 0, 0, 0);
      return d.getTime();
    }
    case 'week':  return now - 7  * 86400000;
    case 'month': return now - 30 * 86400000;
    case 'year':  return now - 365 * 86400000;
    default:      return 0;
  }
}

function getFilteredLog(log, period) {
  const start = getPeriodStart(period);
  return log.filter(e => e.ts >= start);
}

function aggregateByDomain(entries) {
  const map = {};
  for (const e of entries) {
    if (!map[e.domain]) map[e.domain] = { value: 0, cats: {} };
    map[e.domain].value++;
    const cat = e.category || 'unknown';
    map[e.domain].cats[cat] = (map[e.domain].cats[cat] || 0) + 1;
  }
  return Object.entries(map)
    .sort((a, b) => b[1].value - a[1].value)
    .slice(0, 15)
    .map(([label, d]) => ({ label, value: d.value, cats: d.cats }));
}

function aggregateByTime(entries, period) {
  if (!entries.length) return [];

  const buckets = new Map();

  if (period === 'today') {
    // Bucket by hour (0–23)
    for (let h = 0; h < 24; h++) {
      const label = h === 0 ? '12am' : h < 12 ? `${h}am` : h === 12 ? '12pm' : `${h - 12}pm`;
      buckets.set(h, { label, value: 0 });
    }
    for (const e of entries) {
      const h = new Date(e.ts).getHours();
      buckets.get(h).value++;
    }
  } else if (period === 'week') {
    // Bucket by day (last 7 days)
    const DAY_NAMES = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
    const today = new Date(); today.setHours(0,0,0,0);
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today.getTime() - i * 86400000);
      buckets.set(d.toDateString(), { label: DAY_NAMES[d.getDay()], value: 0 });
    }
    for (const e of entries) {
      const key = new Date(e.ts).toDateString();
      if (buckets.has(key)) buckets.get(key).value++;
    }
  } else if (period === 'month') {
    // Bucket by day (last 30 days, every 3rd labeled)
    const today = new Date(); today.setHours(0,0,0,0);
    for (let i = 29; i >= 0; i--) {
      const d = new Date(today.getTime() - i * 86400000);
      const label = i % 5 === 0 ? `${d.getMonth()+1}/${d.getDate()}` : '';
      buckets.set(d.toDateString(), { label, value: 0 });
    }
    for (const e of entries) {
      const key = new Date(e.ts).toDateString();
      if (buckets.has(key)) buckets.get(key).value++;
    }
  } else {
    // year / all — bucket by month
    const now = new Date();
    const MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
    const count = period === 'year' ? 12 : 24;
    for (let i = count - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${d.getMonth()}`;
      buckets.set(key, { label: MONTH_NAMES[d.getMonth()], value: 0 });
    }
    for (const e of entries) {
      const d = new Date(e.ts);
      const key = `${d.getFullYear()}-${d.getMonth()}`;
      if (buckets.has(key)) buckets.get(key).value++;
    }
  }

  return Array.from(buckets.values());
}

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

    // Legend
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
    // The preset as the person asked: off if it shows on, else on.
    item.addEventListener('click', () => editRules((rules) => {
      rules.blockedPatterns = rules.blockedPatterns.filter((pattern) => pattern !== p.pattern);
      if (!active) rules.blockedPatterns.push(p.pattern);
    }));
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
      editRules((rules) => { rules.blockedPatterns = rules.blockedPatterns.filter((pattern) => pattern !== p); });
    });
    return make('span', { className: 'cust-pattern-chip' }, `${p} `, remove);
  }));
}

// Each rule: its site, as text, and a chip per category it can decide.
function renderDomainList() {
  const container = document.getElementById('custDomainList');
  if (!container) return;
  container.replaceChildren(...customRules.domains.map((rule) => {
    const remove = make('button', { className: 'cust-remove-btn', textContent: '×' });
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
    return make('div', { className: 'cust-domain-item' },
      make('div', { className: 'cust-domain-header' }, make('span', { className: 'cust-domain-name', textContent: rule.domain }), remove),
      make('div', { className: 'cust-domain-cats' }, ...chips),
      make('p', { className: 'cust-domain-hint', textContent: 'Tap a category to cycle: allow (green) → block (red) → inherit global' }));
  }));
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

// A pattern that would match every cookie (a wildcard with fewer than 3 other
// characters, such as * or .*) is not saved; an exact name of any length is.
custAddPattern?.addEventListener('click', async () => {
  const p = custPatternInput?.value.trim() ?? '';
  if (!CookieJarRules.isAcceptablePattern(p)) {
    showMessage('custPatternError', 'Use a full cookie name, or a pattern with at least 3 letters or digits, like _ga or __utm*');
    return;
  }
  showMessage('custPatternError', '');
  if (customRules.blockedPatterns.includes(p)) return;
  const saved = await editRules((rules) => { if (!rules.blockedPatterns.includes(p)) rules.blockedPatterns.push(p); });
  if (saved) custPatternInput.value = '';
});

custPatternInput?.addEventListener('keydown', e => { if (e.key === 'Enter') custAddPattern?.click(); });
custPatternInput?.addEventListener('input', () => showMessage('custPatternError', ''));

loadCustomRules();

// A change made elsewhere (the popup, Options, another device by sync) shows at once: the
// rows, and the per-site rules with their count. The pauses do not show here; a change to
// them renders the page again.
CookieJarSettings.follow(['preferences', 'customRules', 'pausedSites', 'bannersOffSites'], async () => {
  renderRows();
  await loadCustomRules();
  if (customizeVisible) renderCustomize();
});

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

// ── Render orchestrator ────────────────────────────────
async function renderStats() {
  if (!statsCanvas) return;

  const statsLoading = document.getElementById('statsLoading');
  statsCanvas.style.display = 'none';
  statsEmpty.style.display  = 'none';
  if (statsLoading) statsLoading.classList.add('visible');

  let log = [];
  try {
    const data = await chrome.storage.local.get('blockedLog');
    log = data.blockedLog || [];
  } catch (e) { /* chrome.storage unavailable outside extension context */ }

  if (statsLoading) statsLoading.classList.remove('visible');

  const filtered = getFilteredLog(log, activePeriod);
  statsCount.textContent = `${filtered.length} cookie${filtered.length === 1 ? '' : 's'} blocked`;

  const isEmpty = filtered.length === 0;
  statsEmpty.style.display  = isEmpty ? '' : 'none';
  statsCanvas.style.display = '';

  requestAnimationFrame(() => {
    if (activeType === 'bar') {
      chartHitData = drawBarChart(statsCanvas, isEmpty ? [] : aggregateByDomain(filtered));
    } else if (activeType === 'line') {
      chartHitData = drawLineChart(statsCanvas, isEmpty ? [] : aggregateByTime(filtered, activePeriod));
    } else {
      chartHitData = drawDonutChart(statsCanvas, isEmpty ? [] : aggregateByCategory(filtered));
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

function aggregateByCategory(entries) {
  const map = {};
  for (const e of entries) {
    const cat = e.category || 'unknown';
    map[cat] = (map[cat] || 0) + 1;
  }
  return Object.entries(map)
    .sort((a, b) => b[1] - a[1])
    .map(([label, value]) => ({ label, value }));
}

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
document.getElementById('statsExportBtn')?.addEventListener('click', async () => {
  let log = [];
  try {
    const data = await chrome.storage.local.get('blockedLog');
    log = data.blockedLog || [];
  } catch (e) {}
  const filtered = getFilteredLog(log, activePeriod);
  if (!filtered.length) return;
  const rows = [['Date', 'Time', 'Domain', 'Category']];
  for (const e of filtered) {
    const d = new Date(e.ts);
    rows.push([d.toLocaleDateString(), d.toLocaleTimeString(), e.domain, e.category]);
  }
  const csv  = rows.map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
  const blob = new Blob([csv], { type: 'text/csv' });
  const url  = URL.createObjectURL(blob);
  const a    = Object.assign(document.createElement('a'), { href: url, download: `cookie-jar-${activePeriod}-${new Date().toISOString().slice(0,10)}.csv` });
  a.click();
  URL.revokeObjectURL(url);
});

// ── Export / Import settings ───────────────────────────
// The same file as Options'. pausedSites: the sites paused outside incognito, this
// device's unsynced ones included; the synced list alone if the worker does not
// answer. pausedDomains: 1.1.2's paused hostnames, for 1.1.2 to read.
document.getElementById('fpExportSettings')?.addEventListener('click', async () => {
  try {
    const data = await chrome.storage.sync.get(['preferences', 'customRules', 'pausedSites', 'pausedDomains']);
    let pausedSites = data.pausedSites || [];
    try {
      const pauses = await chrome.runtime.sendMessage({ type: 'GET_PAUSES', incognito: false });
      if (Array.isArray(pauses?.sites)) pausedSites = pauses.sites;
    } catch {
      // keep the synced list
    }
    const payload = JSON.stringify({
      version: 1,
      exportedAt: new Date().toISOString(),
      preferences: data.preferences || null,
      customRules: data.customRules || null,
      pausedSites,
      pausedDomains: data.pausedDomains || [],
    }, null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const url  = URL.createObjectURL(blob);
    const a    = Object.assign(document.createElement('a'), { href: url, download: `cookie-jar-settings-${new Date().toISOString().slice(0,10)}.json` });
    a.click();
    URL.revokeObjectURL(url);
  } catch (e) {}
});

// A settings file's contents, through the normalisers typed input goes through:
// preferences merged; per-site rules keyed by site, with only the patterns a person
// could add and an age rule only as a whole number of days from 1 (the age input's
// minimum); and the paused sites of either format (the worker checks each). Throws on
// a file that is not JSON, has no settings part, or whose parts are not the shapes
// Cookie Jar writes, before anything is written. (Options reads files the same way.)
function readSettingsFile(text) {
  const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const absent = (value) => value === undefined || value === null;
  const file = JSON.parse(text);
  if (!isObject(file)) throw new Error('not a settings file');
  const { preferences, customRules, pausedSites, pausedDomains } = file;
  if ([preferences, customRules, pausedSites, pausedDomains].every(absent)) throw new Error('no settings in the file');
  if (!absent(preferences) && !(isObject(preferences) &&
      ['categories', 'simple', 'autoConsent'].every((key) => absent(preferences[key]) || isObject(preferences[key])))) {
    throw new Error('malformed preferences');
  }
  if (!absent(customRules) && !(isObject(customRules) && Array.isArray(customRules.domains) && Array.isArray(customRules.blockedPatterns))) {
    throw new Error('malformed per-site rules');
  }
  if (![pausedSites, pausedDomains].every((list) => absent(list) || Array.isArray(list))) throw new Error('malformed pauses');
  const kept = (rules) => ({
    ...rules,
    maxAgeDays: Number.isInteger(rules.maxAgeDays) && rules.maxAgeDays >= 1 ? rules.maxAgeDays : null,
    blockedPatterns: rules.blockedPatterns.filter((pattern) => CookieJarRules.isAcceptablePattern(pattern)),
  });
  return {
    preferences: absent(preferences) ? null : CookiePrefs.mergePrefs(preferences),
    customRules: absent(customRules) ? null : kept(CookieJarRules.migrateCustomRules(customRules).rules),
    sites: [pausedSites, pausedDomains].filter(Array.isArray).flat(),
  };
}

// Writes what readSettingsFile read. The pauses go first, through the worker
// (IMPORT_PAUSES): unless it answers {ok: true}, nothing else is written and the
// import fails. Then the per-site rules, the part that can be over the sync item quota
// (nothing more is written then), and the preferences, each through the page's writer.
async function importSettings({ preferences, customRules, sites }) {
  if (sites.length) {
    const reply = await chrome.runtime.sendMessage({ type: 'IMPORT_PAUSES', sites, mode: 'merge' });
    if (reply?.ok !== true) throw new Error('the pauses were not imported');
  }
  if (customRules) await CookieJarSettings.write('sync', 'customRules', () => customRules);
  if (preferences) await CookieJarSettings.write('sync', 'preferences', () => preferences);
}

document.getElementById('fpImportSettings')?.addEventListener('click', () => {
  document.getElementById('fpImportFile')?.click();
});

document.getElementById('fpImportFile')?.addEventListener('change', async function () {
  const file = this.files?.[0];
  if (!file) return;
  const btn = document.getElementById('fpImportSettings');
  try {
    await importSettings(readSettingsFile(await file.text()));
    await renderRows();
    await loadCustomRules();
    // An open Customize view shows the imported rules, so its × and chips act on them.
    if (customizeVisible) renderCustomize();
    if (btn) { btn.textContent = '✓ Imported'; setTimeout(() => btn.textContent = '↑ Import Settings', 2000); }
  } catch (e) {
    if (btn) { btn.textContent = '✗ Invalid file'; setTimeout(() => btn.textContent = '↑ Import Settings', 2000); }
  }
  this.value = '';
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
