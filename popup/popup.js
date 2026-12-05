'use strict';

// The popup: what Cookie Jar is doing on the active tab and why (the status line,
// from GET_SITE_STATUS), with an action for each reason; the three rows, which act on
// all sites (CookieJarRows); and "Something broken?". The tab is resolved once, and
// every message carries it. The popup is never an incognito page itself, even when
// opened from an incognito window: incognito is the tab's, from the status.

const COOKIE_INFO = {
  banners: {
    body: 'On all sites: Cookie Jar rejects the cookie banners it recognises, so you don\'t have to click through them. Turn this off and banners are left for you to answer.',
  },
  trackers: {
    body: 'On all sites: Cookie Jar deletes tracking, advertising and analytics cookies a few seconds after a site sets them. Sign-in and other essential cookies are always kept.',
  },
  functional: {
    body: 'On all sites: functional cookies remember your preferences, like your language or layout, so you don\'t have to set them again every visit. Turn this off and Cookie Jar deletes them too.',
  },
};

let tabId = null;  // the active tab, resolved once
let status = null; // the last GET_SITE_STATUS reply
let renders = 0;   // render() calls so far: only the latest one draws
let shownRows = ''; // what the status rows show now, so a render that changes nothing leaves them

// What the popup says when the worker sends no answer (undefined) to a change.
const NO_REPLY = 'Cookie Jar did not respond. Try again.';
// What the popup says when a change could not be stored.
const NOT_SAVED = 'The change was not saved. Try again.';

// ── Helpers ────────────────────────────────────────────
function bg(msg) {
  return new Promise(res => chrome.runtime.sendMessage(msg, res));
}

function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  setTimeout(() => el.classList.remove('show'), 2000);
}

const byId = (id) => document.getElementById(id);

// An element with the given properties (className, textContent, ...) and children.
function make(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

const reasonsOf = () => (status ? status.reasons.map((r) => r.reason) : []);
// A page Cookie Jar does not act on at all.
const notActing = () => reasonsOf().some((reason) => reason === 'not-web' || reason === 'no-access');

// ── Preferences ────────────────────────────────────────
async function readPrefs() {
  try {
    const { preferences } = await chrome.storage.sync.get('preferences');
    return CookiePrefs.mergePrefs(preferences);
  } catch {
    return CookiePrefs.mergePrefs(null);
  }
}

// Preference writes run one after another (one chain for the popup), so a quick second
// change reads the first one's result, not the same snapshot.
let prefsWrites = Promise.resolve();

// After any earlier write, reads the stored preferences again, merged, and writes
// change(prefs). Rejects when the read or the write fails; a failed read writes nothing.
function writePrefs(change) {
  const write = prefsWrites.then(async () => {
    const { preferences } = await chrome.storage.sync.get('preferences');
    await chrome.storage.sync.set({ preferences: change(CookiePrefs.mergePrefs(preferences)) });
  });
  prefsWrites = write.catch(() => {});
  return write;
}

// ── Rows (all sites) ───────────────────────────────────
function buildRows() {
  const list = byId('rows');
  CookieJarRows.ROWS.forEach(({ id, flavour, label }, i) => {
    if (i) list.append(make('div', { className: 'toggle-divider' }));
    const input = make('input', { type: 'checkbox', id: `tog-${id}` });
    input.setAttribute('aria-labelledby', `label-${id}`);
    input.addEventListener('change', () => changeRow(id, input.checked));
    const toggle = make('label', { className: 'cookie-toggle' }, input,
      make('div', { className: 'cookie-track' },
        make('div', { className: 'cookie-thumb' }, make('img', { src: `../icons/cookie-${flavour}.svg`, alt: '' }))));
    toggle.dataset.flavor = flavour;
    const info = make('button', { type: 'button', className: 'info-btn' }, make('img', { src: '../figma/svg/InfoIcon.svg', alt: 'Info' }));
    info.addEventListener('mouseenter', () => showPopover(id, info));
    info.addEventListener('mouseleave', hidePopover);
    list.append(make('div', { className: 'toggle-row' }, toggle, make('span', { className: 'toggle-label', id: `label-${id}`, textContent: label }), info));
  });
}

async function renderRows() {
  const prefs = await readPrefs();
  for (const { id } of CookieJarRows.ROWS) byId(`tog-${id}`).checked = CookieJarRows.isChecked(id, prefs);
}

// A row changed: its setting is written, and the open page's cookies are judged again
// under a changed cookie row. A write that fails says so; the rows then show what is
// stored.
async function changeRow(id, checked) {
  try {
    const saved = await writePrefs((prefs) => CookieJarRows.withChange(id, checked, prefs)).then(() => true, () => false);
    if (!saved) toast(NOT_SAVED);
    else if (id !== 'banners' && status && status.url) await bg({ type: 'APPLY_PREFS', url: status.url, tabId });
  } finally {
    await render();
  }
}

// ── Status line ────────────────────────────────────────
// The status actions, by name; reason is the reason of the row it is on. An action
// whose preference write fails says so, as a row does, and goes no further; the status
// line then shows what is stored (runAction renders).
const ACTIONS = {
  resume: () => bg({ type: 'RESUME_SITE', tabId, site: status.site, incognito: status.incognito }),
  'turn-back-on': (reason) => bg({ type: 'TURN_BACK_ON', tabId, reason }),
  'run-on-local-sites': async () => {
    const saved = await writePrefs((prefs) => ({ ...prefs, runOnLocalSites: true })).then(() => true, () => false);
    toast(saved ? 'On for local sites. Reload the tab to apply.' : NOT_SAVED);
  },
  'reload-tab': () => bg({ type: 'RELOAD_TAB', tabId }),
  'turn-on': async () => {
    const saved = await writePrefs((prefs) => (prefs.autoApply === false
      ? { ...prefs, autoApply: true }
      : CookieJarRows.withChange('trackers', true, prefs))).then(() => true, () => false);
    if (!saved) toast(NOT_SAVED);
    else await bg({ type: 'APPLY_PREFS', url: status.url, tabId });
  },
};

async function runAction(action, reason) {
  try {
    await ACTIONS[action](reason);
  } finally {
    await render();
  }
}

// One row per reason, top first ('active' when there is none): the dot, the text and
// the reason's actions. Each text knows whether other reasons show beside it. The rows
// are in a live region, so they are replaced only when what they show changes.
// "Something broken?" is the one link on the right, in every state.
function renderStatus() {
  const { mode, reasons, actions, site, incognito } = status;
  const shown = reasons.length ? reasons.map((r) => r.reason) : ['active'];
  const rows = shown.map((reason) => ({
    reason,
    text: CookieJarStatus.text(reason, { site, incognito, others: shown.length > 1 }),
    actions: actions.filter((a) => a.reason === reason && a.action !== 'something-broken').map((a) => a.action),
  }));
  const rowsKey = JSON.stringify([mode, rows]);
  if (rowsKey !== shownRows) {
    shownRows = rowsKey;
    byId('statusRows').replaceChildren(...rows.map(({ reason, text, actions: names }) => {
      const buttons = names.map((action) => {
        const button = make('button', { type: 'button', className: 'status-action', textContent: CookieJarStatus.actionLabel(action) });
        button.addEventListener('click', () => runAction(action, reason));
        return button;
      });
      const dot = make('span', { className: `status-dot status-dot--${mode}` });
      dot.setAttribute('aria-hidden', 'true');
      return make('div', { className: 'status-row' }, dot, make('span', { className: 'status-body' },
        make('span', { className: 'status-text', textContent: text }), ...buttons));
    }));
  }
  byId('btnBroken').classList.remove('hidden');
  byId('statusNotes').replaceChildren(...status.notes.map((note) => CookieJarStatus.noteText(note)).filter(Boolean)
    .map((text) => make('p', { className: 'status-note', textContent: text })));
}

// ‖ pauses or resumes the whole site; there is none to pause where Cookie Jar does not act.
function renderPause() {
  const btn = byId('btnPause');
  btn.classList.toggle('hidden', notActing());
  btn.classList.toggle('paused', status.paused);
  btn.title = status.paused ? 'Resume protection on this site' : 'Pause protection on this site';
}

// "{site} · {n} blocked", or the page's cookie count while nothing was deleted; empty
// without a web page.
async function siteLabel({ site, url }) {
  if (!site || !/^https?:/i.test(url || '')) return '';
  try {
    const [{ cookies }, { count }] = await Promise.all([
      bg({ type: 'GET_COOKIES', url, tabId }),
      bg({ type: 'GET_TAB_BLOCKED_COUNT', tabId }),
    ]);
    const total = CookieClassifier.countByGroup(cookies || []).total;
    return count > 0 ? `${site} · ${count} blocked` : `${site} · ${total} cookie${total === 1 ? '' : 's'}`;
  } catch {
    return '';
  }
}

// Everything that shows the tab's state and the settings, again from the worker and
// storage. With no status from the worker, what shows stays, and "Something broken?"
// shows: it can pause the site all the same.
async function render() {
  const seq = ++renders;
  const [next] = await Promise.all([bg({ type: 'GET_SITE_STATUS', tabId }), renderRows()]);
  if (seq !== renders) return;
  if (!next) {
    byId('btnBroken').classList.remove('hidden');
    return;
  }
  status = next;
  renderStatus();
  renderPause();
  const label = await siteLabel(next);
  if (seq === renders) byId('siteLabel').textContent = label;
}

byId('btnPause').addEventListener('click', async () => {
  if (!status) return;
  const { site, incognito, paused } = status;
  try {
    if (paused) {
      const reply = await bg({ type: 'RESUME_SITE', tabId, site, incognito });
      if (reply?.ok) toast(`Protection resumed on ${site}`);
    } else {
      const reply = await bg({ type: 'PAUSE_SITE', tabId });
      if (reply?.site) toast(`Protection paused on ${reply.site}`);
    }
  } finally {
    await render();
  }
});

// The tab's page finished loading (a reload, say): the status line follows it.
chrome.tabs.onUpdated.addListener((id, changeInfo) => {
  if (id === tabId && changeInfo.status === 'complete') render();
});

// While the tab waits for content.js (tab-unknown), the status line follows the tab's
// record (session `tabs`, by tab id), which content.js's report changes with no load
// event. A burst of changes renders once.
let recordTimer = null;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'session' || !changes.tabs || !reasonsOf().includes('tab-unknown')) return;
  const key = String(tabId);
  if (JSON.stringify(changes.tabs.oldValue?.[key]) === JSON.stringify(changes.tabs.newValue?.[key])) return;
  clearTimeout(recordTimer);
  recordTimer = setTimeout(render, 200);
});

// ── One-time notices ───────────────────────────────────
// The first-open view, then the notice that banners stay visible, each in place of
// the rows until it is answered.
async function renderNotices() {
  const { notices } = await chrome.storage.local.get('notices');
  const firstOpen = !notices?.firstOpen;
  const bannersVisible = !firstOpen && notices?.bannersVisible === 'pending';
  byId('firstOpen').classList.toggle('hidden', !firstOpen);
  byId('noticeBanners').classList.toggle('hidden', !bannersVisible);
  byId('rows').classList.toggle('hidden', firstOpen || bannersVisible);
}

async function noticeShown(key) {
  const { notices } = await chrome.storage.local.get('notices');
  await chrome.storage.local.set({ notices: { ...notices, [key]: 'shown' } });
  await renderNotices();
}

byId('btnGotIt').addEventListener('click', () => noticeShown('firstOpen'));
byId('btnNoticeOk').addEventListener('click', () => noticeShown('bannersVisible'));

// ── "Something broken?" ────────────────────────────────
// A non-modal sheet: it traps nothing, Escape closes it, and focus goes back to the link.
const sheet = byId('brokenSheet');
const SHEET_STEPS = {
  ask: ['btnSheetPause', 'btnSheetCancel'],
  paused: ['btnSheetReload', 'btnSheetDone'],
  'not-acting': ['btnSheetDone'],
};
// The tab the sheet is about, as it opened: {site, incognito}.
let sheetTab = null;

function sheetStep(step, site = sheetTab.site) {
  const text = {
    ask: () => `Pause Cookie Jar on ${site}? It stops changing this site right away.`,
    paused: () => CookieJarStatus.text('paused-by-you', { site, incognito: sheetTab.incognito }),
    'not-acting': () => 'Cookie Jar is not acting on this page.',
  }[step];
  byId('brokenText').textContent = text();
  for (const id of Object.values(SHEET_STEPS).flat()) byId(id).classList.toggle('hidden', !SHEET_STEPS[step].includes(id));
  byId(SHEET_STEPS[step][0]).focus();
}

// The sheet is about the status's site; with no status, about the tab's site as the
// worker gives it (GET_TAB), so a page Cookie Jar breaks can always be paused.
byId('btnBroken').addEventListener('click', async () => {
  if (status) {
    sheetTab = { site: status.site, incognito: status.incognito };
    sheet.show();
    sheetStep(notActing() ? 'not-acting' : status.paused ? 'paused' : 'ask');
    return;
  }
  const reply = await bg({ type: 'GET_TAB' });
  if (!reply) {
    toast(NO_REPLY);
    return;
  }
  sheetTab = { site: reply.site, incognito: Boolean(reply.tab && reply.tab.incognito) };
  sheet.show();
  sheetStep(reply.site ? 'ask' : 'not-acting');
});

// A pause with no answer keeps the question, and says so.
byId('btnSheetPause').addEventListener('click', async () => {
  const reply = await bg({ type: 'PAUSE_SITE', tabId });
  if (reply) sheetStep(reply.site ? 'paused' : 'not-acting', reply.site);
  else toast(NO_REPLY);
  await render();
});

function closeSheet() {
  sheet.close();
  byId('btnBroken').focus();
}

byId('btnSheetReload').addEventListener('click', () => bg({ type: 'RELOAD_TAB', tabId }));
byId('btnSheetCancel').addEventListener('click', closeSheet);
byId('btnSheetDone').addEventListener('click', closeSheet);

document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && sheet.open) {
    event.preventDefault();
    closeSheet();
  }
});

// ── Info popover (hover-triggered) ────────────────────
const popover  = document.getElementById('infoPopover');
const infoBody = document.getElementById('infoBody');
let   hideTimer = null;

function showPopover(cat, btn) {
  const info = COOKIE_INFO[cat];
  if (!info) return;
  if (hideTimer) { clearTimeout(hideTimer); hideTimer = null; }

  infoBody.textContent = info.body;

  // Park off-screen so the browser lays out the popover before we measure it.
  // The fade-in transition begins here; by the time a frame is painted the
  // opacity is still ~0, so there is no visible jump.
  popover.style.top = '-9999px';
  popover.classList.add('visible');

  requestAnimationFrame(() => {
    const row   = btn.closest('.toggle-row');
    const rect  = row.getBoundingClientRect();
    const popH  = popover.offsetHeight;
    const viewH = window.innerHeight;
    const GAP   = 6;

    // Prefer below the row; flip above if it would overflow the bottom edge.
    let top = rect.bottom + GAP;
    if (top + popH > viewH - 4) {
      top = rect.top - popH - GAP;
    }

    // Hard clamp — never clip against the top or bottom of the popup window.
    top = Math.max(4, Math.min(top, viewH - popH - 4));

    popover.style.top = top + 'px';
  });
}

function hidePopover() {
  hideTimer = setTimeout(() => {
    popover.classList.remove('visible');
    hideTimer = null;
  }, 80);
}

// ── Full page ──────────────────────────────────────────
// Its Back returns to this tab (?from=).
byId('btnFullPage').addEventListener('click', () => {
  const from = Number.isInteger(tabId) ? `?from=${tabId}` : '';
  chrome.tabs.create({ url: chrome.runtime.getURL(`fullpage/fullpage.html${from}`) });
});

// ── Boot ───────────────────────────────────────────────
(async () => {
  const brokenLabel = CookieJarStatus.actionLabel('something-broken');
  byId('btnBroken').textContent = brokenLabel;
  byId('brokenTitle').textContent = brokenLabel;
  buildRows();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab ? tab.id : null;
  await Promise.all([renderNotices(), render()]);
})();
