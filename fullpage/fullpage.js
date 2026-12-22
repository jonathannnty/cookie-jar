'use strict';

// The page's sections (FullPageFrame, frame.js) show its parts: today's content, which
// the later sections' scripts take over. The helpers every script uses are in shared.js.

// ── Settings: the popup's three rows ───────────────
// Settings shows the rows as stored now: the popup or Options may have changed them since
// the page loaded (and the rows follow what is stored, below).
FullPageFrame.on('settings', { show: () => renderRows() });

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

// ── Customize panel ────────────────────────────────────
const customizePanel   = document.getElementById('customizePanel');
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

// Sites shows the per-site rules and the paused sites as last read, and reads the paused
// sites again; while it shows, they follow what is stored.
FullPageFrame.on('sites', {
  show: () => {
    customizeVisible = true;
    renderCustomize();
  },
  hide: () => { customizeVisible = false; },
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

// Sites may show before the stored rules are read (opened at #sites): it draws them once read.
loadCustomRules().then(() => { if (customizeVisible) renderCustomize(); });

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
const siteFrom = FullPageFrame.from;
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
// lines (and the list's Back, its site), and a timer for 1 s after the next end it shows (a
// snooze's, say), which nothing stored marks. A read that a later one overtook draws
// nothing. A result about something else (the tab went to another site, or closed) goes.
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
  // Back names the site drawn: none when the tab is closed, incognito or unread.
  FullPageFrame.setHere(shown.status?.site ?? null);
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
// (?panel=site, which opens Home), the card is in view and focus on its heading.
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
    if (!FullPageFrame.route().site) return;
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
// Help's contact form, with "Broken site report" as the subject and the report the person
// previewed as the message, taken from the worker once (TAKE_REPORT_DRAFT). Nothing is sent
// until the person submits the form.
async function takeReportDraft() {
  if (!FullPageFrame.route().report) return;
  const draft = await chrome.runtime.sendMessage({ type: 'TAKE_REPORT_DRAFT' }).catch(() => null);
  if (!draft || typeof draft.text !== 'string') return;
  document.getElementById('cfSubject').value = 'Broken site report';
  document.getElementById('cfMessage').value = draft.text;
}
takeReportDraft();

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
  download(`cookie-jar-settings-${new Date().toISOString().slice(0, 10)}.json`, new Blob([text], { type: 'application/json' }));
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

