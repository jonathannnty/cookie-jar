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

// What the page says when Save, Reset or an import could not store the change, and, as the
// full page says it (CookieJarSettingsFileUI), when the settings to export or to compare an
// import with could not be read.
const NOT_SAVED = 'The change was not saved. Try again.';
const { SETTINGS_UNREAD } = CookieJarSettingsFileUI;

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
// The flow both settings pages share (CookieJarSettingsFileUI.wireImport): what a file would
// change shows first, each name it would take off the floor with its own question, and
// nothing is written until Import. This page says how it went in its status line, and once
// the file is stored, shows the preferences in force.

// An element with the given properties (className, textContent, ...) and children: a
// file's strings reach the page only this way, as text.
function make(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

CookieJarSettingsFileUI.wireImport({
  ids: {
    open: 'btnImport', input: 'importFile', preview: 'importPreview', changes: 'importChanges', pauses: 'importPauses',
    merge: 'importMerge', replace: 'importReplace', confirm: 'importConfirm', cancel: 'importCancel',
  },
  make,
  heading: 'h3',
  classes: {
    heading: 'import-area', list: 'import-list', matches: 'import-matches', matchesList: '',
    question: 'import-question', toggle: 'btn btn-outline btn-sm', empty: 'import-intro',
  },
  on: {
    invalid: () => setStatus('Import failed — invalid file', 3000),
    tooBig: () => setStatus(CookieJarSettingsFileUI.FILE_TOO_BIG),
    unread: () => setStatus(SETTINGS_UNREAD),
    notSaved: () => setStatus(NOT_SAVED),
    imported: async ({ pauses }) => {
      try {
        await load();
      } catch {
        // the follower shows it
      }
      if (pauses) setStatus('Imported ✓', 2500);
      else setStatus(CookieJarSettingsFileUI.PAUSES_NOT_IMPORTED);
    },
  },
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
