'use strict';

// The popup: what Cookie Jar is doing on the active tab and why (the status line,
// from GET_SITE_STATUS), with an action for each reason; the three rows, which act on
// all sites (CookieJarRows); Snooze, which stops Cookie Jar in every tab of the profile
// for a while (CookieJarSnooze); and "Something broken?". The tab is resolved once, and
// every message carries it. The popup is never an incognito page itself, even when
// opened from an incognito window: incognito is the tab's, from the status. Its
// questions (G2, G7, split view) are CookieJarAsk's (popup/ask.js).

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
  // The trackers and site-preference rows' text while they are inactive: nothing is
  // deleted then, whatever the switch shows (PC21, G7).
  inactive: {
    body: 'Apply automatically is off in Settings: Cookie Jar is not deleting any cookies now. Turn it back on there for this switch to take effect.',
  },
};

let tabId = null;  // the active tab, resolved once
let status = null; // the last GET_SITE_STATUS reply
let renders = 0;   // render() calls so far: only the latest one draws
// The rows' reads so far, and the row changes about to write: only the latest read draws the
// switches, and a read begun before a change's write is dropped (renderRows).
let rowReads = 0;
let shownRow = ''; // what the status row shows now (the view without its note), so a render that changes nothing leaves it
let shownNote = ''; // the status note shown now, so a render that changes none leaves it
let shownSheetNotes = ''; // the answered notes in the Something broken? sheet (status.notes)
const inactiveRows = new Set(); // the rows that change nothing now (CookieJarRows.rowsActive)
const rowStates = {}; // what each row's switch shows: 'on', 'off' or 'mixed' (CookieJarRows.stateOf)
// This popup session's token: when it opened, by the popup's clock. Every GET_SITE_STATUS
// carries it, so the worker keeps offering Keep paused to the session that first showed an
// automatic pause, in its later replies too, and to no later session
// (task-16-round-1-findings I1).
const SESSION = Date.now();
// The reasons whose Keep paused the person clicked in this session: their notice stays
// closed while their pause lasts, though the worker still offers it to this session. A
// status without the reason (the pause ended) forgets it, so a new pause for the same
// reason is a new notice (render).
const keptPaused = new Set();

// What the popup says when the worker sends no answer (undefined) to a change.
const NO_REPLY = 'Cookie Jar did not respond. Try again.';
const OPENED_BEHIND = 'The full page opened in a new tab.';
// What the popup says when a change could not be stored.
const NOT_SAVED = 'The change was not saved. Try again.';

// ── Helpers ────────────────────────────────────────────
function bg(msg) {
  return new Promise(res => chrome.runtime.sendMessage(msg, res));
}

// Shows msg for 2 s, or longer for a long one ("Done. Still applies: ..."); a newer toast
// is not cut short by an older one's timer. The toast is a status region: it is announced.
let toastTimer = null;
function toast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), Math.max(2000, msg.length * 50));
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
// The preferences in force, as the worker reads them (CookieJarSettings.read): sync's, else
// an older install's local copy until the worker's start copies it to sync (finding F2). The
// defaults when they cannot be read.
async function readPrefs() {
  try {
    return await CookieJarSettings.read('sync', 'preferences');
  } catch {
    return CookiePrefs.mergePrefs(null);
  }
}

// After any earlier write of the popup's, reads the preferences in force again, merged, and
// writes change(prefs) to sync (CookieJarSettings.write). Rejects when the read or the write
// fails; a failed read writes nothing.
const writePrefs = (change) => CookieJarSettings.write('sync', 'preferences', change);

// writePrefs(change), resolving true once stored and false when it was not.
const saved = (change) => writePrefs(change).then(() => true, () => false);

// ── Rows (all sites) ───────────────────────────────────
// Each row: its switch, named by its label; its label, with "all sites" under it, and
// while the row is inactive why; and its ⓘ.
function buildRows() {
  const list = byId('rows');
  CookieJarRows.ROWS.forEach(({ id, flavour, thumb, label }, i) => {
    if (i) list.append(make('div', { className: 'toggle-divider' }));
    const input = make('input', { type: 'checkbox', id: `tog-${id}` });
    input.setAttribute('aria-labelledby', `label-${id}`);
    input.setAttribute('aria-describedby', `scope-${id}`);
    // An inactive row changes nothing: its click is undone before the switch changes.
    input.addEventListener('click', (event) => {
      if (inactiveRows.has(id)) event.preventDefault();
    });
    input.addEventListener('change', () => changeRow(id, input.checked));
    const toggle = make('label', { className: 'cookie-toggle' }, input,
      make('div', { className: 'cookie-track' },
        make('div', { className: 'cookie-thumb' }, make('img', { src: `../icons/${thumb}`, alt: '' }))));
    toggle.dataset.flavor = flavour;
    const info = make('button', { type: 'button', className: 'info-btn', id: `info-${id}` }, make('img', { src: '../figma/svg/InfoIcon.svg', alt: '' }));
    info.setAttribute('aria-label', `About ${label}`);
    info.setAttribute('aria-describedby', 'infoPopover');
    infoOpens(info, id);
    const text = make('span', { className: 'toggle-text' },
      make('span', { className: 'toggle-label', id: `label-${id}`, textContent: label }),
      make('span', { className: 'toggle-scope', id: `scope-${id}`, textContent: 'all sites' }),
      make('button', { type: 'button', className: 'toggle-note hidden', id: `note-${id}`, textContent: 'Apply automatically is off in Settings' }));
    text.querySelector('.toggle-note').addEventListener('click', () => openFullPage({ panel: 'automation' }));
    list.append(make('div', { className: 'toggle-row', id: `row-${id}` }, toggle, text, info));
  });
}

// Each switch shows on, off or mixed (CookieJarRows.stateOf). While "Apply automatically"
// is off, the trackers and site-preference rows are inactive: aria-disabled, dimmed, and
// they say why (PC21), on the line "all sites" has while active. A read that a later read
// or a row change overtook draws nothing: it holds what was stored before.
async function renderRows() {
  const read = ++rowReads;
  const prefs = await readPrefs();
  if (read !== rowReads) return;
  const active = CookieJarRows.rowsActive(prefs);
  for (const { id } of CookieJarRows.ROWS) {
    const input = byId(`tog-${id}`);
    const state = CookieJarRows.stateOf(id, prefs);
    rowStates[id] = state;
    input.checked = state === 'on';
    input.indeterminate = state === 'mixed';
    const inactive = id !== 'banners' && !active[id];
    if (inactive) {
      inactiveRows.add(id);
      input.setAttribute('aria-disabled', 'true');
    } else {
      inactiveRows.delete(id);
      input.removeAttribute('aria-disabled');
    }
    input.setAttribute('aria-describedby', inactive ? `scope-${id} note-${id}` : `scope-${id}`);
    byId(`row-${id}`).classList.toggle('inactive', inactive);
    // The note takes the place of "all sites", so the row keeps its two lines.
    byId(`scope-${id}`).classList.toggle('hidden', inactive);
    byId(`note-${id}`).classList.toggle('hidden', !inactive);
  }
}

// A row changed; checked is what its switch shows now. A row that showed mixed first asks
// to set every category under it (G2). Turning a protection off (Auto-reject banners, Block
// trackers & ads: CookieJarRows' protection) first asks whether to pause the site instead
// (G7). Turning "Keep site preferences" off applies at once: it makes Cookie Jar delete
// more, the opposite of a pause (task-16-round-1-findings I2). A protection's off applies at
// once too with no site (a page that is not on the web), and where the person's own pause
// covers the site already (status.paused): a pause there would change nothing. A pause that
// ends by itself (automatic, a hold, a snooze) still gets the question (task-16-rulings-1,
// 2). Nothing is written before the answer. Then the setting is written, and the open
// page's cookies are judged again under a changed cookie row. A write that fails says so;
// the rows then show what is stored.
async function changeRow(id, checked) {
  const { label, protection } = CookieJarRows.ROWS.find((row) => row.id === id);
  try {
    if (rowStates[id] === 'mixed') {
      const sure = await CookieJarAsk.ask(`Set every category under ${label} to ${checked ? 'on' : 'off'}?`, [
        { label: 'Change all', value: true, main: true },
        { label: 'Cancel', value: false },
      ]);
      if (!sure) return;
    } else if (!checked && protection && status && status.site && !status.paused) {
      const answer = await CookieJarAsk.ask('Only this site? Pause here instead.', [
        { label: `Pause on ${CookieJarStatus.shortSite(status.site)}`, fullLabel: `Pause on ${status.site}`, value: 'pause', main: true },
        { label: 'Off on all sites', value: 'all' },
      ]);
      if (answer === 'pause') await pauseSite(tabId);
      if (answer !== 'all') return;
    }
    rowReads++; // a read of the rows begun before this write is overtaken
    if (!await saved((prefs) => CookieJarRows.withChange(id, checked, prefs))) toast(NOT_SAVED);
    else if (id !== 'banners' && status && status.url) await bg({ type: 'APPLY_PREFS', url: status.url, tabId });
  } finally {
    await render();
  }
}

// ── Status line ────────────────────────────────────────
// What Keep paused gives: it writes nothing, and says nothing.
const QUIET = CookieJarActions.QUIET;

// The status actions, by name; reason is the reason of the row the button is on. Each
// resolves true when it did what it says, false when it did not (a write that failed, or
// a message refused or unanswered), or QUIET (runAction says which, and renders). The
// messages are the shared module's (utils/status-actions.js); Keep paused is the popup's.
const ACTIONS = {
  ...CookieJarActions.create({
    send: bg,
    tabId: () => tabId,
    status: () => status,
    save: saved,
    ask: CookieJarAsk.ask,
    // Choose again closes the "Something broken?" sheet before its question.
    beforeAsk: () => { if (byId('brokenSheet').open) byId('brokenSheet').close(); },
  }),
  // Leaves the automatic pause as it is, and closes its notice (PC14) for the rest of this
  // popup session (keptPaused). A popup opened later offers no Keep paused: the status that
  // first showed the pause stamped it shown (the worker's shownOf).
  'keep-paused': (reason) => {
    keptPaused.add(reason);
    return QUIET;
  },
};

// Runs a status action. Done, it says so, and what still applies after it (G6:
// CookieJarStatus.remainingAfter, from the status its button was on); not done, that the
// change was not saved. Then the status shows again, and focus that was on a button it
// no longer shows stays on the line (keepFocus). The snooze menu's Resume now runs one
// with no status from the worker too: then nothing else is known to apply. A note's action
// (Choose again) has no reason. say(text) says what happened: the toast, or, for a button
// of the This site sheet, the sheet's result line (runSheetAction); focus left on nothing
// then goes to the sheet's title. While one runs, until the status shows again, a click on
// any action's button (a second click on the same one included) does nothing (acting):
// no second message, nothing said. The buttons stay as they are, and so does focus.
let acting = false;
async function runAction(action, reason, say = toast) {
  if (acting) return;
  acting = true;
  const shown = status || { reasons: [], site: null, incognito: false };
  try {
    const done = await ACTIONS[action](reason);
    if (done === QUIET) return;
    if (!done) {
      say(NOT_SAVED);
      return;
    }
    const remaining = CookieJarStatus.remainingAfter({ reason, action }, shown.reasons);
    say(CookieJarStatus.doneText(action, remaining, { site: shown.site, incognito: shown.incognito, now: Date.now() }));
  } finally {
    try {
      await render();
      if (siteSheet.open) {
        if (!siteSheet.contains(document.activeElement)) byId('siteSheetTitle').focus();
      } else {
        keepFocus(reason);
      }
    } finally {
      acting = false;
    }
  }
}

// Focus left on nothing (its button went with a render) goes to the first button of the
// same reason's row, else to "Something broken?".
function keepFocus(reason) {
  if (document.activeElement && document.activeElement !== document.body) return;
  const row = [...byId('statusRows').querySelectorAll('.status-row')].find((el) => el.dataset.reason === reason);
  const next = (row && row.querySelector('.status-action')) || byId('btnBroken');
  if (!next.classList.contains('hidden')) next.focus();
}

// Whether a status action gets a button: "Something broken?" is the one link on the
// right, and an action the popup has no handler for gets none (its reason's text shows).
const hasButton = (action) => action !== 'something-broken' && Object.hasOwn(ACTIONS, action);

// ── A site's name in the status row and its note (spec 5.1) ──────────
// They draw it at most this wide, in px of the status font: a wider name is shortened in
// the middle, its end kept (CookieJarStatus.fitSite). As measured in the popup, the row's
// second line holds a name of up to 182 px with Resume and More in a regular window, and
// of up to 120 px in incognito, where " (incognito)" follows it; each cap leaves about 6 px
// of that to spare, and the fit test (popup-fit.spec.js) draws a name at each cap. Everywhere
// else the full name shows: the site bar's title, the This site views and the text screen
// readers read.
const SITE_WIDTHS = Object.freeze({ regular: 176, incognito: 114 });
// The status font, as the status row's text has it. It is a web font (font-display: swap):
// until it has loaded, Chrome draws, and a canvas measures, a fallback, so render() waits
// for it (statusFontLoaded) before it draws a name.
const STATUS_FONT = (() => {
  const text = make('span', { className: 'status-text' });
  const row = make('div', { className: 'status-row' }, text);
  document.body.append(row);
  const style = getComputedStyle(text);
  const font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  row.remove();
  return font;
})();
const statusFontLoaded = document.fonts.load(STATUS_FONT).catch(() => []);
const siteMeasure = document.createElement('canvas').getContext('2d');

// The popup's form of site in the status row and its note, in a window that is incognito
// or not.
function fitSite(site, incognito) {
  siteMeasure.font = STATUS_FONT;
  return CookieJarStatus.fitSite(site, (text) => siteMeasure.measureText(text).width,
    incognito ? SITE_WIDTHS.incognito : SITE_WIDTHS.regular);
}

// What the status area shows now (CookieJarStatusView.forPopup).
function statusView() {
  return CookieJarStatusView.forPopup(status, {
    keptPaused, handles: hasButton, now: Date.now(), shorten: (site) => fitSite(site, status.incognito),
  });
}

// A text that may be shortened (a site's name cut in the middle): its span, and, when it is
// shortened, that span `aria-hidden` with the whole text after it in an `.sr-only` span
// (fullId). Gives {nodes, describedBy}: what to append, and the id a button is described by.
function shortenedText(id, fullId, text, fullText) {
  if (text === fullText) return { nodes: [make('span', { id, textContent: text })], describedBy: id };
  const full = make('span', { className: 'sr-only', id: fullId, textContent: fullText });
  const shown = make('span', { id, textContent: text });
  shown.setAttribute('aria-hidden', 'true');
  return { nodes: [shown, full], describedBy: full.id };
}

// A note: its text, and a button for its action when it has one the popup handles ("Choose
// again on this site" on the answered note), described by the text. id: the text's id. text
// and fullText: the popup's wording of it and the whole of it (the status view's), else
// both the note's own.
function noteRow(note, id, text = CookieJarStatus.noteText(note), fullText = text) {
  if (!text) return null;
  const { nodes, describedBy } = shortenedText(id, `${id}-full`, text, fullText);
  const row = make('p', { className: 'status-note' }, ...nodes);
  if (note.action && hasButton(note.action)) {
    const button = make('button', { type: 'button', className: 'status-action', textContent: CookieJarStatus.actionLabel(note.action) });
    button.setAttribute('aria-describedby', describedBy);
    button.addEventListener('click', () => runAction(note.action));
    row.append(' ', button);
  }
  return row;
}

// The actions that show as their row's main button: "Keep paused", which keeps the site
// working (spec 5.8; task-16-rulings-1, 1). The others keep the secondary look.
const MAIN_ACTIONS = new Set(['keep-paused']);

// More on a regular tab: the full page's This site view, where every line and button of the
// site is. It opens in front, or behind the tab while a call or full screen has it (the
// popup says so). On an incognito tab, More opens the same view in the popup (openSiteSheet).
async function openFullPage(extra = {}) {
  const reply = await bg({ type: 'OPEN_FULL_PAGE', tabId: Number.isInteger(tabId) ? tabId : null, ...extra });
  if (!reply || !reply.ok) toast(NO_REPLY);
  else if (reply.active === false) toast(OPENED_BEHIND);
}

// The status area (CookieJarStatusView.forPopup, spec 5.1): one row (the dot, the top
// reason's text, at most two of its buttons, and More when the popup leaves out anything
// about the site) and at most one note. "Something broken?" is the one link at the line's
// top right, in every state: it follows the row in the markup, so focus meets it after the
// row's own buttons, and the row's text wraps around the hidden twin of it that floats right
// at the start of the body. It stays in place while the row is replaced, so focus on it
// stays and it is not announced again. The row is replaced only when what it shows changes;
// focus on one of its buttons (More included) goes back to the same button, else to the
// first, else to "Something broken?". The row is in a live region.
function renderStatus() {
  const view = statusView();
  const { note, ...rowView } = view;
  const rowKey = JSON.stringify(rowView);
  const list = byId('statusRows');
  const broken = byId('btnBroken');
  let focusWas = null;
  if (rowKey !== shownRow) {
    shownRow = rowKey;
    const focused = document.activeElement;
    if (focused && focused !== broken && list.contains(focused) && focused.dataset.action) {
      focusWas = { reason: focused.closest('.status-row')?.dataset.reason, action: focused.dataset.action };
    }
    // Each button is described by the row's text: the row says what it turns back on; the
    // full text when the site's name is shortened in the one that shows.
    const text = shortenedText('status-text-0', 'status-full-0', view.text, view.fullText);
    text.nodes[0].className = 'status-text';
    const buttons = view.actions.map((action) => {
      const className = MAIN_ACTIONS.has(action) ? 'status-action status-action--main' : 'status-action';
      const button = make('button', { type: 'button', className, textContent: CookieJarStatus.popupActionLabel(action) });
      button.dataset.action = action;
      button.setAttribute('aria-describedby', text.describedBy);
      button.addEventListener('click', () => runAction(action, view.reason));
      return button;
    });
    if (view.more) {
      const more = make('button', { type: 'button', className: 'status-link status-more', id: 'btnMore', textContent: 'More' });
      more.dataset.action = 'more';
      more.setAttribute('aria-label', 'More about this site');
      more.addEventListener('click', () => (status && status.incognito ? openSiteSheet() : openFullPage({ panel: 'site' })));
      buttons.push(more);
    }
    const dot = make('span', { className: `status-dot status-dot--${view.mode}` });
    dot.setAttribute('aria-hidden', 'true');
    const space = make('span', { className: 'status-broken-space', textContent: CookieJarStatus.actionLabel('something-broken') });
    space.setAttribute('aria-hidden', 'true');
    const row = make('div', { className: 'status-row' }, dot, make('span', { className: 'status-body' }, space, ...text.nodes, ...buttons));
    row.dataset.reason = view.reason;
    for (const child of [...list.children]) if (child !== broken) child.remove();
    broken.before(row);
  }
  broken.classList.remove('hidden');
  if (focusWas) {
    const row = list.querySelector('.status-row');
    const buttons = row && row.dataset.reason === focusWas.reason ? [...row.querySelectorAll('[data-action]')] : [];
    (buttons.find((b) => b.dataset.action === focusWas.action) || buttons[0] || broken).focus();
  }
  // The status note, and the answered one in the Something broken? sheet, each replaced
  // only when it changes, as the row is.
  const noteKey = JSON.stringify(note);
  if (noteKey !== shownNote) {
    shownNote = noteKey;
    const made = note && noteRow(note.note, 'status-note-0', note.text, note.fullText);
    byId('statusNotes').replaceChildren(...(made ? [made] : []));
  }
  const sheetKey = JSON.stringify(status.notes);
  if (sheetKey !== shownSheetNotes) {
    shownSheetNotes = sheetKey;
    byId('sheetNotes').replaceChildren(...status.notes.filter((n) => n.kind === 'answered')
      .map((n, i) => noteRow(n, `sheet-note-${i}`)).filter(Boolean));
  }
}

// In split view (status.split), the panes whose sites can be paused, one for each site,
// left to right.
function splitPanes() {
  const seen = new Set();
  return ((status && status.split && status.split.tabs) || [])
    .filter((pane) => pane.site && !seen.has(pane.site) && seen.add(pane.site));
}

// ‖ pauses or resumes the whole site; there is none to pause where Cookie Jar does not act.
// Its label names the site, or, in split view with two sites, the choice it offers.
function renderPause() {
  const btn = byId('btnPause');
  btn.classList.toggle('hidden', notActing());
  btn.classList.toggle('paused', status.paused);
  const site = status.site || 'this site';
  let label = `Pause protection on ${site}`;
  if (status.paused) label = `Resume protection on ${site}`;
  else if (splitPanes().length > 1) label = 'Pause protection: choose a site';
  btn.title = label;
  btn.setAttribute('aria-label', label);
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
    const tail = count > 0 ? `${count} blocked` : `${total} cookie${total === 1 ? '' : 's'}`;
    return { label: `${CookieJarStatus.shortSite(site)} · ${tail}`, title: `${site} · ${tail}` };
  } catch {
    return '';
  }
}

// Everything that shows the tab's state and the settings, again from the worker and
// storage. With no status from the worker, what shows stays, and "Something broken?"
// shows: it can pause the site all the same.
async function render() {
  const seq = ++renders;
  const [next] = await Promise.all([
    bg({ type: 'GET_SITE_STATUS', tabId, session: SESSION }), renderRows(), renderSnooze(), statusFontLoaded,
  ]);
  if (seq !== renders) return;
  if (!next) {
    byId('btnBroken').classList.remove('hidden');
    return;
  }
  status = next;
  for (const reason of keptPaused) if (!next.reasons.some((r) => r.reason === reason)) keptPaused.delete(reason);
  renderStatus();
  renderPause();
  renderSiteSheet();
  const bar = await siteLabel(next);
  if (seq === renders) {
    byId('siteLabel').textContent = bar ? bar.label : '';
    byId('siteLabel').title = bar ? bar.title : '';
  }
}

// ── This site, on an incognito tab (spec 5.4; stories H3, H8) ──────────
// The full page never shows an incognito tab, so More opens its This site view here, in a
// modal sheet: every reason in full words with all its buttons, Your settings, every note
// (CookieJarSiteView, from CookieJarStatusView.forSite). A button runs the status's action
// as the status line's does, and says what happened in the sheet's result line, not the
// toast. The sheet is drawn again by each render() while it is open. It is never emptied
// by hand: the view draws again only when its model changes, and a sheet opened again
// shows what it showed, drawn again at once when the status has changed since.
const siteSheet = byId('siteSheet');
// The result line's text while it waits for the draw after its action, what the sheet drew
// when the line was written, and what it draws now: the line goes once the sheet draws
// anything else, as the full page's This site card's does.
let sheetPending = null;
let sheetResultDrawn = null;
let sheetDrawn = null;

function renderSiteSheet() {
  if (!siteSheet.open || !status) return;
  const title = byId('siteSheetTitle');
  const text = status.site ? `This site: ${status.site}` : 'This site';
  if (title.textContent !== text) title.textContent = text;
  const settings = status.reasons.map((r) => r.reason).filter((r) => CookieJarStatus.SETTINGS_REASONS.has(r));
  const model = CookieJarStatusView.forSite(status, settings, { handles: hasButton, now: Date.now() });
  CookieJarSiteView.render(byId('siteSheetView'), model, { onAction: runSheetAction, buttonClass: 'status-action', heading: title });
  sheetDrawn = JSON.stringify([text, model]);
  const result = byId('siteSheetResult');
  if (sheetPending !== null) writeSheetResult();
  else if (result.textContent && sheetResultDrawn !== sheetDrawn) result.textContent = '';
}

function writeSheetResult() {
  byId('siteSheetResult').textContent = sheetPending;
  sheetResultDrawn = sheetDrawn;
  sheetPending = null;
}

// An action's result is written by the sheet's first draw after it (runAction's render),
// which read what the action left; if no draw came (the worker did not answer), against
// what the sheet shows.
async function runSheetAction(action, reason) {
  if (acting) return;
  byId('siteSheetResult').textContent = '';
  sheetPending = null;
  await runAction(action, reason, (text) => { sheetPending = text; });
  if (sheetPending !== null) writeSheetResult();
}

function openSiteSheet() {
  byId('siteSheetResult').textContent = '';
  sheetPending = null;
  siteSheet.showModal();
  renderSiteSheet();
  byId('siteSheetTitle').focus();
}

// Close and Escape both end in the dialog's close: focus goes back to More, or to
// "Something broken?" when More is gone (the status changed under the sheet).
byId('btnSiteSheetClose').addEventListener('click', () => siteSheet.close());
siteSheet.addEventListener('close', () => {
  const more = byId('btnMore');
  (more || byId('btnBroken')).focus();
});

// PAUSE_SITE for the site of tab target; the toast names the site paused.
async function pauseSite(target) {
  const reply = await bg({ type: 'PAUSE_SITE', tabId: target });
  if (reply?.site) toast(`Protection paused on ${reply.site}`);
}

// In split view with two sites, a pause first asks which pane's site (spec 5.8).
byId('btnPause').addEventListener('click', async () => {
  if (!status) return;
  const { site, incognito, paused } = status;
  try {
    if (paused) {
      const reply = await bg({ type: 'RESUME_SITE', tabId, site, incognito });
      if (reply?.ok) toast(`Protection resumed on ${site}`);
      return;
    }
    const panes = splitPanes();
    let target = tabId;
    if (panes.length > 1) {
      target = await CookieJarAsk.ask('Two sites are side by side here. Pause which one?', [
        ...panes.map((pane) => ({
          label: `Pause on ${CookieJarStatus.shortSite(pane.site)}`, fullLabel: `Pause on ${pane.site}`, value: pane.tabId, main: pane.tabId === tabId,
        })),
        { label: 'Cancel', value: null },
      ]);
      if (target === null) return;
    }
    await pauseSite(target);
  } finally {
    await render();
  }
});

// The tab's page finished loading (a reload, say): the status line follows it.
chrome.tabs.onUpdated.addListener((id, changeInfo) => {
  if (id === tabId && changeInfo.status === 'complete') render();
});

// A render 200 ms after the last of a burst of storage changes: the burst renders once.
let renderTimer = null;
function renderSoon() {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(render, 200);
}

// While the tab waits for content.js (tab-unknown), the status line follows the tab's
// record (session `tabs`, by tab id), which content.js's report changes with no load
// event. The This site card follows it the same way.
chrome.storage.onChanged.addListener((changes, area) => {
  if (reasonsOf().includes('tab-unknown') && CookieJarStatusView.recordChanged(changes, area, tabId)) renderSoon();
});

// ── Snooze (every tab of this Chrome profile) ──────────
// A menu button: 1 hour, 3 hours or until tomorrow, and Resume now while snoozed. The
// worker keeps the snooze (SNOOZE, UNSNOOZE); the popup reads its end from storage, as
// the worker does, so the row shows it on any page, the worker answering or not.
const snoozeBtn = byId('btnSnooze');
const snoozeMenu = byId('snoozeMenu');
// The button's label while not snoozed, "Snooze…", as the markup gives it.
const SNOOZE_LABEL = snoozeBtn.textContent;
// The room the menu keeps from its button and from the edges of the popup.
const MENU_GAP = 4;

// The snooze's end while one runs, else null. A junk value, or one past, is no snooze
// (CookieJarSnooze.activeUntil), so only a finite end is ever shown.
async function snoozedUntil() {
  try {
    const { snoozeUntil } = await chrome.storage.local.get('snoozeUntil');
    return CookieJarSnooze.activeUntil(snoozeUntil, Date.now());
  } catch {
    return null;
  }
}

// "Snooze…", or "Snoozed until 14:32" while snoozed; Resume now is in the menu only then.
async function renderSnooze() {
  const until = await snoozedUntil();
  snoozeBtn.textContent = until === null ? SNOOZE_LABEL : `Snoozed until ${CookieJarStatus.clock(until, Date.now())}`;
  byId('snoozeResume').classList.toggle('hidden', until === null);
}

// A length from the menu: the snooze runs until then, in every tab. One that gets no
// answer, or is refused, says so.
async function snoozeFor(choice) {
  try {
    const reply = await bg({ type: 'SNOOZE', until: CookieJarSnooze.untilFor(choice, Date.now()) });
    if (!reply) toast(NO_REPLY);
    else if (!reply.ok) toast(NOT_SAVED);
  } finally {
    await render();
  }
}

// The menu's items that show now.
const menuItems = () => [...snoozeMenu.querySelectorAll('[role="menuitem"]')].filter((item) => !item.classList.contains('hidden'));

// A keyboard open enters the menu; a pointer open leaves focus on the button. The
// button opens the menu itself (popovertarget), and a click that Enter, Space or
// ArrowDown makes has no click count.
let enterOnOpen = false;
snoozeBtn.addEventListener('click', (event) => { enterOnOpen = event.detail === 0; });

// ArrowDown on the button opens the menu if it is closed, and enters it at once, so a
// key pressed straight after it lands in the menu.
snoozeBtn.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowDown') return;
  event.preventDefault();
  if (!snoozeMenu.matches(':popover-open')) snoozeBtn.click();
  menuItems()[0].focus();
});

// The menu opens above its button, at the foot of the popup, in the height there is
// room for. Placed before it shows, so it never shows anywhere else first.
snoozeMenu.addEventListener('beforetoggle', (event) => {
  if (event.newState !== 'open') return;
  const rect = snoozeBtn.getBoundingClientRect();
  snoozeMenu.style.left = `${Math.max(MENU_GAP, rect.left)}px`;
  snoozeMenu.style.bottom = `${window.innerHeight - rect.top + MENU_GAP}px`;
  snoozeMenu.style.maxHeight = `${Math.max(0, rect.top - 2 * MENU_GAP)}px`;
});

// aria-expanded follows the menu, set here only. A keyboard open enters the menu here,
// unless focus has left the button since.
snoozeMenu.addEventListener('toggle', (event) => {
  const open = event.newState === 'open';
  snoozeBtn.setAttribute('aria-expanded', String(open));
  if (open && enterOnOpen && document.activeElement === snoozeBtn) menuItems()[0].focus();
  enterOnOpen = false;
});

// In the menu, ArrowDown and ArrowUp move through the items that show, round the ends,
// and Home and End go to the first and the last. Escape closes it, as the browser
// closes any popover, and focus goes back to the button.
snoozeMenu.addEventListener('keydown', (event) => {
  const items = menuItems();
  const last = items.length - 1;
  const at = items.indexOf(document.activeElement);
  const next = { ArrowDown: at < last ? at + 1 : 0, ArrowUp: at > 0 ? at - 1 : last, Home: 0, End: last }[event.key];
  if (next === undefined) return;
  event.preventDefault();
  items[next].focus();
});

// The item under the pointer is the focused one.
snoozeMenu.addEventListener('pointermove', (event) => {
  const item = event.target.closest('[role="menuitem"]');
  if (item && item !== document.activeElement) item.focus();
});

// An item chosen: the menu closes, which gives focus back to the button, and the snooze
// starts, or ends with Resume now.
snoozeMenu.addEventListener('click', (event) => {
  const item = event.target.closest('[role="menuitem"]');
  if (!item) return;
  snoozeMenu.hidePopover();
  if (item.dataset.choice) snoozeFor(item.dataset.choice);
  else runAction('resume-now', 'snoozed');
});

// Focus that leaves the menu and its button closes the menu: focusin on another control
// (a click, or Shift+Tab past the button), or Tab, which moves on past the button. Nothing
// in the popup follows the button, so that Tab leaves the page and no focusin comes; the
// menu closes first, which gives focus back to the button, so none stays in it.
document.addEventListener('focusin', (event) => {
  if (snoozeMenu.matches(':popover-open') && !snoozeMenu.contains(event.target) && event.target !== snoozeBtn) {
    snoozeMenu.hidePopover();
  }
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Tab' && !event.shiftKey && snoozeMenu.matches(':popover-open')) snoozeMenu.hidePopover();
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
  byId('snoozeRow').classList.toggle('hidden', firstOpen || bannersVisible);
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
// Under its text, the answered note with Choose again, as under the status line
// (renderStatus).
const sheet = byId('brokenSheet');
byId('brokenText').after(make('div', { className: 'status-notes', id: 'sheetNotes' }));
const SHEET_STEPS = {
  ask: ['btnSheetPause', 'btnSheetCancel'],
  paused: ['btnSheetReload', 'btnSheetReport', 'btnSheetDone'],
  'not-acting': ['btnSheetReport', 'btnSheetDone'],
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

// ── "Report this site" ───────────────────────────────
// A non-modal sheet over "Something broken?": the report's exact text, as the worker
// builds it (BUILD_REPORT), built again at each change of its boxes or text. Nothing leaves
// the browser until the person picks a route: Open on GitHub (after a second step), Send
// privately (the full page's contact form, filled in; not from an incognito tab, D-19) or
// Copy. A route waits, disabled, for the text built for the boxes as they show, and sends
// that build's text and nothing else: after a build fails, there is none to send (F5).
// While the sheet shows, what it covers is inert, out of reach of Tab and of a screen
// reader, all but the question it may ask (CookieJarAsk). Back or Escape returns.
const reportSheet = byId('reportSheet');
const ROUTES = ['btnReportGithub', 'btnReportPrivate', 'btnReportCopy'];
let builds = 0; // BUILD_REPORTs asked for: only the latest one's reply shows
let built = null; // {reply, asked} of the latest build, once it shows

// The choices the report is built with, as the sheet shows them now.
const choices = () => ({
  includeSite: byId('reportSite').checked,
  includeNames: byId('reportNames').checked,
  whatHappened: byId('reportWhat').value,
});

// The report as the boxes and the text say now: shown, the routes on again, and resolved
// with; null when a later build takes its place, or the worker does not answer: the sheet
// says the preview could not be updated (or, before it shows, a toast that nothing
// answered), and the routes stay off.
function buildReport() {
  const n = ++builds;
  const asked = choices();
  built = null;
  for (const id of ROUTES) byId(id).disabled = true;
  return bg({ type: 'BUILD_REPORT', tabId, ...asked }).then((reply) => {
    if (n !== builds) return null;
    if (!reply) {
      if (reportSheet.open) byId('reportPreview').textContent = 'The preview could not be updated. Change a box or the text to try again.';
      else toast(NO_REPLY);
      return null;
    }
    byId('reportPreview').textContent = reply.text;
    built = { reply, asked };
    for (const id of ROUTES) byId(id).disabled = false;
    return reply;
  });
}

// The build the preview shows, when it is for the choices the sheet shows; else null.
function current() {
  const now = choices();
  return built && Object.keys(now).every((key) => now[key] === built.asked[key]) ? built.reply : null;
}

// What the sheet covers: inert while it shows (on), all but the question's sheet.
function cover(on) {
  for (const el of reportSheet.parentElement.children) {
    if (el !== reportSheet && el.id !== 'askSheet') el.inert = on;
  }
}

// The site's box starts ticked for a public site only: a local or private host is left
// out unless the person ticks it (F7). With no site, there is no box. From an incognito
// tab, Send privately is not offered, and a line says why (D-19).
byId('btnSheetReport').addEventListener('click', async () => {
  byId('reportSite').checked = false;
  byId('reportNames').checked = false;
  byId('reportWhat').value = '';
  const first = await buildReport();
  if (!first) return;
  byId('reportSiteRow').classList.toggle('hidden', !first.site);
  byId('reportSiteLabel').textContent = first.site ? `Include the site (${first.site})` : '';
  byId('reportSite').checked = Boolean(first.site) && first.isPublic;
  byId('btnReportPrivate').classList.toggle('hidden', first.incognito === true);
  byId('reportPrivateNote').classList.toggle('hidden', first.incognito !== true);
  if (byId('reportSite').checked && !await buildReport()) return;
  cover(true);
  reportSheet.show();
  byId('reportPreview').focus();
});

for (const id of ['reportSite', 'reportNames']) byId(id).addEventListener('change', buildReport);
byId('reportWhat').addEventListener('input', buildReport);

function closeReport() {
  reportSheet.close();
  cover(false);
  byId('btnSheetReport').focus();
}
byId('btnReportBack').addEventListener('click', closeReport);

// OPEN_REPORT with the fields of the text the preview shows.
async function openReport(route, fields) {
  const reply = await bg({ type: 'OPEN_REPORT', tabId, route, fields });
  toast(reply && reply.ok ? 'Opened in a new tab.' : NO_REPLY);
}

// GitHub only after the second step says the report becomes a public issue (D-16).
byId('btnReportGithub').addEventListener('click', async () => {
  const reply = current();
  if (!reply) return;
  const answer = await CookieJarAsk.ask('This becomes a public issue under your GitHub account.', [
    { label: 'Continue to GitHub', value: 'github', main: true },
    { label: 'Back', value: null },
  ]);
  if (answer === 'github') await openReport('github', reply.fields);
});

byId('btnReportPrivate').addEventListener('click', async () => {
  const reply = current();
  if (reply) await openReport('private', reply.fields);
});

// Copy, from the click. Where the clipboard refuses, the preview's text is selected instead.
byId('btnReportCopy').addEventListener('click', async () => {
  const reply = current();
  if (!reply) return;
  const preview = byId('reportPreview');
  try {
    await navigator.clipboard.writeText(reply.text);
    toast('Copied.');
  } catch {
    preview.focus();
    getSelection().selectAllChildren(preview);
    toast('Select the text and press Ctrl+C to copy.');
  }
});

// Escape closes the report sheet, else the sheet, else the info popover. A question
// (CookieJarAsk) open on top takes its own Escape.
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || byId('askSheet').open) return;
  if (reportSheet.open) {
    event.preventDefault();
    closeReport();
  } else if (sheet.open) {
    event.preventDefault();
    closeSheet();
  } else if (popover.classList.contains('visible')) {
    hidePopover();
  }
});

// ── Info popover ───────────────────────────────────────
// Each ⓘ shows its text on focus, on click and on hover (G5), and hides it as focus
// leaves, or the pointer while it has no focus, or on Escape. A row that is inactive
// says why instead.
const popover  = document.getElementById('infoPopover');
const infoBody = document.getElementById('infoBody');
let   hideTimer = null;

function infoOpens(btn, cat) {
  const open = () => showPopover(cat, btn);
  btn.addEventListener('mouseenter', open);
  btn.addEventListener('mouseleave', () => {
    if (document.activeElement !== btn) hidePopover();
  });
  btn.addEventListener('focus', open);
  btn.addEventListener('blur', hidePopover);
  btn.addEventListener('click', open);
}

function showPopover(cat, btn) {
  const info = COOKIE_INFO[inactiveRows.has(cat) ? 'inactive' : cat];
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
byId('btnFullPage').addEventListener('click', () => openFullPage());

// ── Boot ───────────────────────────────────────────────
(async () => {
  const brokenLabel = CookieJarStatus.actionLabel('something-broken');
  byId('btnBroken').textContent = brokenLabel;
  byId('brokenTitle').textContent = brokenLabel;
  byId('snoozeResume').textContent = CookieJarStatus.actionLabel('resume-now');
  buildRows();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  tabId = tab ? tab.id : null;
  // From here on, with the tab known, a change to what the popup shows renders it again
  // (renderSoon; the keys are CookieJarStatusView's, which the This site card follows too,
  // with the paused list's own). A change before this shows in the render below.
  CookieJarSettings.follow(CookieJarStatusView.FOLLOWED_KEYS, () => renderSoon());
  await Promise.all([renderNotices(), render()]);
})();
