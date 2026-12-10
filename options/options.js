'use strict';

// Necessary, Session and Authentication are the floor: Cookie Jar always keeps them,
// in every mode, so they have no switch to turn off.
const ADVANCED_DEFS = [
  { cat: 'necessary',     icon: '🔒', bg: '#EBF5EC', required: true,  label: 'Necessary',    desc: 'Core site functionality. Cannot be disabled.' },
  { cat: 'session',       icon: '⏱️', bg: '#EBF3FA', required: true,  label: 'Session',      desc: 'Temporary cookies deleted when you close your browser.' },
  { cat: 'authentication',icon: '🔑', bg: '#F3EEF8', required: true,  label: 'Authentication',desc: 'Keep you logged in and verify your identity.' },
  { cat: 'functional',    icon: '⚙️', bg: '#E8F8F5', required: false, label: 'Functional',   desc: 'Remember preferences like language, theme, and saved settings.' },
  { cat: 'analytics',     icon: '📊', bg: '#FDF0E8', required: false, label: 'Analytics',    desc: 'Measure site traffic and user behaviour.' },
  { cat: 'tracking',      icon: '👁️', bg: '#FDECEA', required: false, label: 'Tracking',     desc: 'Monitor your behaviour across sites to build ad profiles.' },
  { cat: 'advertising',   icon: '📢', bg: '#FDECEA', required: false, label: 'Advertising',  desc: 'Deliver targeted ads and measure conversions.' },
];

// The preferences in force when last read or written (loaded: CookieJarSettings.read, sync's
// else an older install's local copy), and what the controls show (edited): loaded with the
// person's unsaved changes. Save writes only those changes, onto the preferences in force
// then (finding M8).
let loaded = CookiePrefs.mergePrefs(null);
let edited = structuredClone(loaded);

// What the page says when Save, Reset or an import could not store the change, and when
// the settings to export or to compare an import with could not be read.
const NOT_SAVED = 'The change was not saved. Try again.';
const SETTINGS_UNREAD = 'The settings could not be read. Try again.';

function setStatus(msg, timeout = 0) {
  const el = document.getElementById('saveStatus');
  el.textContent = msg;
  if (timeout) setTimeout(() => { if (el.textContent === msg) el.textContent = ''; }, timeout);
}

// ── Load ───────────────────────────────────────────────
// The controls show edited.
function render() {
  document.getElementById('autoApply').checked = edited.autoApply !== false;
  document.getElementById('runOnLocalSites').checked = edited.runOnLocalSites === true;
  document.getElementById('simpleOptional').checked = edited.simple.optional ?? false;
  document.getElementById('simpleFunctional').checked = edited.simple.functional !== false;

  const autoConsentEnabled = edited.autoConsent?.enabled !== false;
  document.getElementById('autoConsentEnabled').checked = autoConsentEnabled;
  setMode(edited.mode || 'simple', false);
  applySavedToAdvanced();
}

// The preferences in force, shown with no unsaved changes (finding F2).
async function load() {
  loaded = await CookieJarSettings.read('sync', 'preferences');
  edited = structuredClone(loaded);
  render();
}

// next is stored now (written by this page, or changed elsewhere): the person's unsaved
// changes stay on top of it, and the controls show the result.
function rebase(next) {
  const edits = CookieJarSettings.diff(loaded, edited);
  loaded = next;
  edited = CookieJarSettings.applyDiff(next, edits);
  render();
}

// ── Mode ───────────────────────────────────────────────
function setMode(mode, updatePrefs = true) {
  edited.mode = mode;
  document.getElementById('modeSimpleCard').classList.toggle('selected', mode === 'simple');
  document.getElementById('modeAdvancedCard').classList.toggle('selected', mode === 'advanced');
  document.getElementById('sectionSimple').classList.toggle('hidden', mode !== 'simple');
  document.getElementById('sectionAdvanced').classList.toggle('hidden', mode !== 'advanced');
  if (updatePrefs) setStatus('Unsaved changes');
}

document.getElementById('modeSimpleCard').addEventListener('click',   () => setMode('simple'));
document.getElementById('modeAdvancedCard').addEventListener('click', () => setMode('advanced'));

// ── Advanced rows ──────────────────────────────────────
function buildAdvancedRows() {
  const container = document.getElementById('advancedRows');
  container.innerHTML = '';

  ADVANCED_DEFS.forEach(({ cat, icon, bg, required, label, desc }) => {
    const row = document.createElement('div');
    row.className = 'pref-row';
    row.innerHTML = `
      <div class="pref-row-info">
        <div class="pref-icon" style="background:${bg}">${icon}</div>
        <div>
          <div class="pref-name">${label}</div>
          <div class="pref-desc">${desc}</div>
          ${required ? '<span class="tag tag-required">Always kept</span>' : '<span class="tag tag-optional">Optional</span>'}
        </div>
      </div>
      <label class="toggle">
        <input type="checkbox" data-cat="${cat}" ${required ? 'checked disabled' : ''}>
        <span class="toggle-track"></span>
      </label>
    `;
    container.appendChild(row);
  });

  // Listen for changes
  container.querySelectorAll('input[data-cat]:not([disabled])').forEach(input => {
    input.addEventListener('change', () => {
      edited.categories[input.dataset.cat] = input.checked;
      setStatus('Unsaved changes');
    });
  });
}

function applySavedToAdvanced() {
  document.querySelectorAll('[data-cat]:not([disabled])').forEach(input => {
    const cat = input.dataset.cat;
    if (edited.categories[cat] !== undefined) {
      input.checked = edited.categories[cat];
    }
  });
}

// ── Listen for simple changes ──────────────────────────
document.getElementById('autoApply').addEventListener('change', e => {
  edited.autoApply = e.target.checked;
  setStatus('Unsaved changes');
});

document.getElementById('runOnLocalSites').addEventListener('change', e => {
  edited.runOnLocalSites = e.target.checked;
  setStatus('Unsaved changes');
});

document.getElementById('autoConsentEnabled').addEventListener('change', e => {
  edited.autoConsent.enabled = e.target.checked;
  setStatus('Unsaved changes');
});

document.getElementById('simpleOptional').addEventListener('change', e => {
  edited.simple.optional = e.target.checked;
  setStatus('Unsaved changes');
});

document.getElementById('simpleFunctional').addEventListener('change', e => {
  edited.simple.functional = e.target.checked;
  setStatus('Unsaved changes');
});

// ── Save ───────────────────────────────────────────────
// Only what the person changed, onto the preferences stored when the write runs
// (CookieJarSettings.write): a change made elsewhere since the page loaded is kept.
document.getElementById('btnSave').addEventListener('click', async () => {
  try {
    rebase(await CookieJarSettings.write('sync', 'preferences',
      (fresh) => CookieJarSettings.applyDiff(fresh, CookieJarSettings.diff(loaded, edited))));
    setStatus('Saved ✓', 2500);
  } catch {
    setStatus(NOT_SAVED);
  }
});

// ── Reset ──────────────────────────────────────────────
document.getElementById('btnReset').addEventListener('click', async () => {
  if (!confirm('Reset preferences to their defaults? Paused sites, per-site rules, blocked patterns and the age rule are kept.')) return;
  try {
    loaded = await CookieJarSettings.write('sync', 'preferences', () => CookiePrefs.mergePrefs(CookiePrefs.DEFAULT_PREFS));
    edited = structuredClone(loaded);
    render();
    setStatus('Reset to defaults ✓', 2500);
  } catch {
    setStatus(NOT_SAVED);
  }
});

// ── Export ─────────────────────────────────────────────
// The settings in force (CookieJarSettings.forFile: sync's, else an older install's local
// copy, and the person's paused sites), as the full page exports them (CookieJarSettingsFile.build).
document.getElementById('btnExport')?.addEventListener('click', async () => {
  let text;
  try {
    text = CookieJarSettingsFile.build(await CookieJarSettings.forFile());
  } catch {
    setStatus(SETTINGS_UNREAD);
    return;
  }
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `cookie-jar-settings-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  setStatus('Exported ✓', 2500);
});

// ── Import ─────────────────────────────────────────────
// A file is read through the normalisers typed input goes through (CookieJarSettingsFile.read);
// what it would change shows first, each new pattern with the stored cookies it would delete
// (B11), and nothing is written until Import (H11). Its paused sites merge with the person's,
// or replace them. "Invalid file" is said only of a file that cannot be read; a write that
// cannot be stored says the change was not saved, and the preview stays to try again.
const PAUSES_NOT_IMPORTED = 'Imported, but not the paused sites. Try again.';
// The file waiting for Import: {settings, errors, current, cookies, mode}.
let pendingImport = null;

const el = (tag, className = '', text = '') => Object.assign(document.createElement(tag), { className, textContent: text });

// The stored cookies, every partition, as {name, domain}: each value is dropped as they are
// read, before anything else sees them.
async function storedCookies() {
  try {
    return (await chrome.cookies.getAll({ partitionKey: {} })).map(({ name, domain }) => ({ name, domain }));
  } catch {
    return [];
  }
}

function closeImport() {
  pendingImport = null;
  document.getElementById('importPreview').hidden = true;
}

// The stored cookies a new pattern would delete: 50 at most shown, then how many more.
function matchesOf(matches) {
  const block = el('div', 'import-matches');
  if (!matches.length) {
    block.textContent = 'It deletes none of the cookies stored now.';
    return block;
  }
  const list = el('ul');
  list.append(...matches.slice(0, 50).map((m) => el('li', '', `${m.name} on ${m.domain}`)));
  if (matches.length > 50) list.append(el('li', '', `and ${matches.length - 50} more`));
  block.append(matches.length === 1 ? 'It would delete this stored cookie:' : `It would delete these ${matches.length} stored cookies:`, list);
  return block;
}

// The changes by area, each new pattern with the cookies it would delete, then what the file
// held that was not imported. Every string from the file is set as text.
function renderImport() {
  const { settings, errors, current, cookies, mode } = pendingImport;
  const parts = [];
  const section = (title) => {
    const list = el('ul', 'import-list');
    parts.push(el('h3', 'import-area', title), list);
    return list;
  };
  let list = null;
  let area = null;
  for (const entry of CookieJarSettingsFile.preview(current, settings, mode, cookies)) {
    if (entry.area !== area) list = section(CookieJarSettingsFile.AREAS[(area = entry.area)]);
    const item = el('li', '', entry.text);
    if (entry.matches) item.append(matchesOf(entry.matches));
    list.append(item);
  }
  if (!parts.length) parts.push(el('p', 'import-intro', 'This file changes nothing.'));
  if (errors.length) section('Not imported').append(...errors.map((note) => el('li', '', note)));
  document.getElementById('importChanges').replaceChildren(...parts);
  document.getElementById('importPauses').hidden = !Array.isArray(settings.sites);
  document.getElementById('importMerge').setAttribute('aria-pressed', String(mode === 'merge'));
  document.getElementById('importReplace').setAttribute('aria-pressed', String(mode === 'replace'));
  document.getElementById('importPreview').hidden = false;
}

document.getElementById('btnImport')?.addEventListener('click', () => {
  document.getElementById('importFile').click();
});

document.getElementById('importFile')?.addEventListener('change', async e => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  const { ok, settings, errors } = CookieJarSettingsFile.read(await file.text().catch(() => null));
  if (!ok) {
    closeImport();
    setStatus('Import failed — invalid file', 3000);
    return;
  }
  let current;
  try {
    current = await CookieJarSettings.forFile();
  } catch {
    closeImport();
    setStatus(SETTINGS_UNREAD);
    return;
  }
  pendingImport = { settings, errors, current, cookies: await storedCookies(), mode: 'merge' };
  renderImport();
});

for (const [id, mode] of [['importMerge', 'merge'], ['importReplace', 'replace']]) {
  document.getElementById(id)?.addEventListener('click', () => {
    if (!pendingImport) return;
    pendingImport.mode = mode;
    renderImport();
  });
}

document.getElementById('importCancel')?.addEventListener('click', closeImport);

// Its preferences and rules in one set, then its paused sites (CookieJarSettings.importFile).
document.getElementById('importConfirm')?.addEventListener('click', async e => {
  if (!pendingImport) return;
  const button = e.currentTarget;
  button.disabled = true;
  let result = null;
  try {
    result = await CookieJarSettings.importFile(pendingImport.settings, pendingImport.mode);
  } catch {
    setStatus(NOT_SAVED);
  } finally {
    button.disabled = false;
  }
  if (!result) return;
  closeImport();
  try {
    await load();
  } catch {
    // the follower shows it
  }
  if (result.pauses) setStatus('Imported ✓', 2500);
  else setStatus(PAUSES_NOT_IMPORTED);
});

// A change made elsewhere (the popup, the full page, another device by sync) shows at
// once. A change to the preferences, in sync or local, moves loaded to the preferences in
// force, read again, and the unsaved changes stay on top; a read that fails leaves the page
// as it is. The per-site rules and the pauses do not show here; a change to them renders
// the page again.
CookieJarSettings.follow(['preferences', 'customRules', 'pausedSites', 'bannersOffSites'], async (changes) => {
  if (!changes.preferences) {
    render();
    return;
  }
  try {
    rebase(await CookieJarSettings.read('sync', 'preferences'));
  } catch {
    // keep what shows
  }
});

buildAdvancedRows();
load();
