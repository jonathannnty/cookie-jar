'use strict';

// Settings' Backup and History (spec 4.6). Export saves the settings file (the one the
// Options page saved, so older exports still import);
// Import shows what a chosen file would change in a dialog, and nothing is written until
// Import (CookieJarSettingsFileUI.wireImport); Reset puts the preferences back to their
// defaults and keeps the rest. Forget clears Cookie Jar's history (H10) and keeps the
// person's own choices. Reset and Forget ask first, in the page's own dialog
// (CookieJarAsk), never the browser's.
(() => {
  // ── Export / Import settings ─────────────────────────
  // The settings file (CookieJarSettingsFile.build): the settings in force and the person's
  // paused sites (CookieJarSettings.forFile).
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
  // nothing is written until Import. The import button says how it went, and what could not
  // be done shows under it. Once the file is stored, the page shows what is stored: Settings'
  // switches, and the rules Sites and Extra rules draw.
  const IMPORT_LABEL = 'Choose a file…';

  // A file that is no settings file: the import button says so for 2 seconds, and the
  // Import row's alert says it until the next file is chosen.
  const INVALID_FILE = 'Import failed: this is not a Cookie Jar settings file.';

  // The import button says how an import went, for 2 seconds.
  function flashImport(text) {
    const button = document.getElementById('fpImportSettings');
    if (!button) return;
    button.textContent = text;
    setTimeout(() => { button.textContent = IMPORT_LABEL; }, 2000);
  }

  // The preview is a modal dialog: the page behind it is inert, so an import that could not
  // be stored, which keeps the preview open to try again, says so in it, beside Import.
  // Closing the preview clears that; the failures that close it show in the Import row.
  const preview = document.getElementById('fpImportPreview');
  preview?.addEventListener('close', () => showMessage('fpImportNotSaved', ''));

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
      chosen: () => {
        showMessage('fpImportError', '');
        showMessage('fpImportNotSaved', '');
      },
      invalid: () => {
        flashImport('✗ Invalid file');
        showMessage('fpImportError', INVALID_FILE);
      },
      tooBig: () => showMessage('fpImportError', CookieJarSettingsFileUI.FILE_TOO_BIG),
      unread: () => showMessage('fpImportError', SETTINGS_UNREAD),
      notSaved: () => showMessage('fpImportNotSaved', NOT_SAVED),
      imported: async ({ pauses }) => {
        showMessage('fpImportError', pauses ? '' : CookieJarSettingsFileUI.PAUSES_NOT_IMPORTED);
        if (pauses) flashImport('✓ Imported');
        await FullPageSettings.render();
        await FullPageRules.load();
      },
    },
  });

  // Leaving Settings (Back, say) closes the preview, which drops its file as Escape does: a
  // modal left open under a hidden section would leave the page shown inert.
  FullPageFrame.on('settings', {
    hide() {
      if (preview?.open) preview.close();
    },
  });

  // ── Reset preferences to their defaults ──────────────
  // Asks first; then stores the default preferences, and says so beside Reset. The paused
  // sites and the rules are not touched. Settings' switches follow what is stored.
  const RESET_QUESTION = 'Reset preferences to their defaults? Paused sites, per-site rules, blocked patterns and the age rule are kept.';
  document.getElementById('fpReset')?.addEventListener('click', async () => {
    const reset = await CookieJarAsk.ask(RESET_QUESTION, [{ label: 'Reset', value: true, main: true }, { label: 'Cancel', value: false }]);
    if (!reset) return;
    let ok = true;
    try {
      await CookieJarSettings.write('sync', 'preferences', () => CookiePrefs.mergePrefs(CookiePrefs.DEFAULT_PREFS));
    } catch {
      ok = false;
    }
    showSaved(document.getElementById('fpResetSaved'), ok);
  });

  // ── Forget Cookie Jar's history (H10) ────────────────
  // Asks first; then says what went and what stayed. Sites' paused sites follow what is
  // stored, and draw again when Sites shows.
  const FORGET_QUESTION = "Forget Cookie Jar's history? Its statistics, diagnostics, automatic pauses and answered-banner records are cleared. Your paused sites, your rules and the sites where you answer banners yourself are kept.";
  const HISTORY_FORGOTTEN = 'Cleared statistics, diagnostics, automatic pauses and answered-banner records. Kept your paused sites, your rules and the sites where you answer banners yourself.';
  document.getElementById('fpForget')?.addEventListener('click', async () => {
    const forget = await CookieJarAsk.ask(FORGET_QUESTION, [{ label: 'Forget', value: true, main: true }, { label: 'Cancel', value: false }]);
    if (!forget) return;
    let reply = null;
    try { reply = await chrome.runtime.sendMessage({ type: 'FORGET_HISTORY' }); } catch { /* no answer */ }
    const status = document.getElementById('fpForgetStatus');
    if (status) {
      status.textContent = reply?.ok ? HISTORY_FORGOTTEN : "Cookie Jar's history could not be cleared. Try again.";
      // Its row comes into view whole, the result under the button.
      status.parentElement.scrollIntoView({ block: 'nearest' });
    }
  });
})();
