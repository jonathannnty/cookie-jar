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

// What the page says when Save, Reset or an import could not store the change.
const NOT_SAVED = 'The change was not saved. Try again.';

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
// pausedSites: the sites paused outside incognito, this device's unsynced ones
// included; the synced list alone if the worker does not answer. pausedDomains:
// 1.1.2's paused hostnames, for 1.1.2 to read.
document.getElementById('btnExport')?.addEventListener('click', async () => {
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
  const a    = document.createElement('a');
  a.href     = url;
  a.download = `cookie-jar-settings-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  URL.revokeObjectURL(url);
  setStatus('Exported ✓', 2500);
});

// ── Import ─────────────────────────────────────────────
// A settings file's contents, through the normalisers typed input goes through:
// preferences merged; per-site rules keyed by site, with only the patterns a person
// could add and an age rule only as a whole number of days from 1 (the age input's
// minimum); and the paused sites of either format (the worker checks each). Throws on
// a file that is not JSON, has no settings part, or whose parts are not the shapes
// Cookie Jar writes, before anything is written. (The full page reads files the same way.)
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

document.getElementById('btnImport')?.addEventListener('click', () => {
  document.getElementById('importFile').click();
});

document.getElementById('importFile')?.addEventListener('change', async e => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    await importSettings(readSettingsFile(await file.text()));
    await load();
    setStatus('Imported ✓', 2500);
  } catch {
    setStatus('Import failed — invalid file', 3000);
  }
  e.target.value = '';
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
