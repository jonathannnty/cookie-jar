'use strict';

// Global namespace for MV3 compatibility (<script src>)
// Importing a settings file, as Options and the full page show it (spec 5.9, story H11): one
// flow, which each page wires to its own elements (task-23-round-1-findings F2). A chosen file
// is read through the normalisers typed input goes through (CookieJarSettingsFile.read). What
// it would change shows first, by area, each new pattern with the stored cookies it would
// delete (story B11; CookieJarSettings.storedCookies, values dropped), and nothing is written
// until Import. Each cookie name the file would take off the floor asks its own question, in
// typed input's words, with its own Delete {name}: each starts unconfirmed, a press confirms
// that name only, and a second press withdraws it. Import takes only the confirmed names off
// the floor (CookieJarSettingsFile.toImport; finding F1). The file's paused sites merge with
// the person's, or replace them. "Invalid file" is said only of a file that cannot be read;
// a write that cannot be stored says the change was not saved, and the preview stays to try
// again. A file over 256 KB is refused before it is read: a file Cookie Jar exports is far
// smaller (finding F12). Every string from the file reaches the page as text, through the
// page's element factory. Needs CookieJarSettings (utils/settings.js) and CookieJarSettingsFile
// (utils/settings-file.js) loaded first.
const CookieJarSettingsFileUI = (() => {
  // What a page says when the settings to export, or to compare an import with, cannot be
  // read; and when an import stored the settings but the worker took none of its pauses.
  const SETTINGS_UNREAD = 'The settings could not be read. Try again.';
  const PAUSES_NOT_IMPORTED = 'Imported, but not the paused sites. Try again.';
  // The largest file an import reads, and what a page says of a bigger one.
  const MAX_FILE_BYTES = 256 * 1024;
  const FILE_TOO_BIG = 'Import failed: this file is too big to be a Cookie Jar settings file.';
  // The most stored cookies listed under a pattern.
  const SHOWN = 50;

  // The stored cookies a pattern would delete (CookieJarSettingsFile.patternMatches), as a
  // page lists them under it: each "name on site", 50 at most, then how many more. make(tag,
  // props, ...children) is the page's element factory; classes.matches is the block's class,
  // classes.matchesList its list's.
  function matchesOf(make, classes, matches) {
    if (!matches.length) return make('p', { className: classes.matches, textContent: 'It deletes none of the cookies stored now.' });
    const shown = matches.slice(0, SHOWN).map((m) => make('li', { textContent: `${m.name} on ${m.domain}` }));
    if (matches.length > SHOWN) shown.push(make('li', { textContent: `and ${matches.length - SHOWN} more` }));
    return make('div', { className: classes.matches },
      matches.length === 1 ? 'It would delete this stored cookie:' : `It would delete these ${matches.length} stored cookies:`,
      make('ul', { className: classes.matchesList }, ...shown));
  }

  // Wires the import to a page.
  // - ids, the page's element ids: open (the button that asks for a file), input (the file
  //   input), preview (the box the preview shows in, hidden until a file is chosen: a
  //   <dialog>, opened as a modal and closed, or another element, shown and hidden), changes
  //   (where the changes are listed), pauses (the row of merge and replace, the switch for
  //   the file's pauses), confirm (Import) and cancel.
  // - make: the page's element factory, make(tag, props, ...children).
  // - heading: the tag of an area's heading.
  // - classes: heading; list (an area's list); matches and matchesList (matchesOf); question
  //   and toggle (a floor name's question, and its Delete {name}); empty (the line for a file
  //   that changes nothing).
  // - on, what the page says: chosen() once a file is chosen, then invalid() when it cannot
  //   be read, tooBig() when it is over MAX_FILE_BYTES (it is not read), unread() when the
  //   settings in force cannot be read, notSaved() when Import could not store the file, and
  //   imported(result) once stored (result.pauses: the worker took the file's pauses).
  function wireImport({ ids, make, heading = 'h3', classes, on }) {
    const element = (key) => document.getElementById(ids[key]);
    // The file waiting for Import: {settings, errors, current, cookies, mode, confirmed}, where
    // confirmed lists the floor names the person pressed Delete {name} for.
    let pending = null;
    // The preview box: a <dialog> opens as a modal, and another element shows.
    const isDialog = (box) => box.tagName === 'DIALOG';

    function close() {
      pending = null;
      const box = element('preview');
      if (!box) return;
      if (!isDialog(box)) box.hidden = true;
      else if (box.open) box.close();
    }

    // A floor name's question, and its Delete {name}, pressed while the name is confirmed. A
    // press confirms the name, or withdraws it, and the preview shows it so.
    function question(entry) {
      const button = make('button', { type: 'button', className: classes.toggle, textContent: `Delete ${entry.name}` });
      button.setAttribute('aria-pressed', String(entry.confirmed));
      button.addEventListener('click', () => {
        if (!pending) return;
        const { confirmed } = pending;
        pending.confirmed = confirmed.includes(entry.name) ? confirmed.filter((name) => name !== entry.name) : [...confirmed, entry.name];
        render(entry.name);
      });
      return { asked: make('p', { className: classes.question, textContent: entry.question }), button };
    }

    // The changes by area, then what the file held that was not imported. pressed: the floor
    // name whose Delete was just pressed; its button, drawn again, keeps the focus.
    function render(pressed = null) {
      const { settings, errors, current, cookies, mode, confirmed } = pending;
      const parts = [];
      const section = (title) => {
        const list = make('ul', { className: classes.list });
        parts.push(make(heading, { className: classes.heading, textContent: title }), list);
        return list;
      };
      let list = null;
      let area = null;
      let focus = null;
      for (const entry of CookieJarSettingsFile.preview(current, settings, mode, cookies, confirmed)) {
        if (entry.area !== area) list = section(CookieJarSettingsFile.AREAS[(area = entry.area)]);
        const item = make('li', {}, entry.text);
        if (entry.matches) item.append(matchesOf(make, classes, entry.matches));
        if (entry.question) {
          const { asked, button } = question(entry);
          item.append(asked, button);
          if (entry.name === pressed) focus = button;
        }
        list.append(item);
      }
      if (!parts.length) parts.push(make('p', { className: classes.empty, textContent: 'This file changes nothing.' }));
      if (errors.length) section('Not imported').append(...errors.map((note) => make('li', { textContent: note })));
      element('changes')?.replaceChildren(...parts);
      const pauses = element('pauses');
      if (pauses) pauses.hidden = !Array.isArray(settings.sites);
      element('merge')?.setAttribute('aria-pressed', String(mode === 'merge'));
      element('replace')?.setAttribute('aria-pressed', String(mode === 'replace'));
      const box = element('preview');
      if (box && !isDialog(box)) box.hidden = false;
      else if (box && !box.open) box.showModal();
      focus?.focus();
    }

    // A dialog the person closes (Escape) drops its file: Import then imports nothing. A
    // close that comes once the dialog shows again is the earlier one's, and changes nothing.
    const box = element('preview');
    if (box && isDialog(box)) {
      box.addEventListener('close', () => {
        if (!box.open) pending = null;
      });
    }

    element('open')?.addEventListener('click', () => element('input')?.click());

    element('input')?.addEventListener('change', async () => {
      const input = element('input');
      const file = input.files?.[0];
      input.value = '';
      if (!file) return;
      on.chosen?.();
      if (file.size > MAX_FILE_BYTES) {
        close();
        on.tooBig();
        return;
      }
      const { ok, settings, errors } = CookieJarSettingsFile.read(await file.text().catch(() => null));
      if (!ok) {
        close();
        on.invalid();
        return;
      }
      let current;
      try {
        current = await CookieJarSettings.forFile();
      } catch {
        close();
        on.unread();
        return;
      }
      pending = { settings, errors, current, cookies: await CookieJarSettings.storedCookies(), mode: 'merge', confirmed: [] };
      render();
    });

    for (const mode of ['merge', 'replace']) {
      element(mode)?.addEventListener('click', () => {
        if (!pending) return;
        pending.mode = mode;
        render();
      });
    }

    element('cancel')?.addEventListener('click', close);

    // The file's preferences and rules in one set, with only the confirmed names off the
    // floor, then its paused sites (CookieJarSettings.importFile).
    element('confirm')?.addEventListener('click', async () => {
      if (!pending) return;
      const button = element('confirm');
      button.disabled = true;
      let result = null;
      try {
        const { settings, current, confirmed, mode } = pending;
        result = await CookieJarSettings.importFile(CookieJarSettingsFile.toImport(settings, current, confirmed), mode);
      } catch {
        on.notSaved();
      } finally {
        button.disabled = false;
      }
      if (!result) return;
      close();
      await on.imported(result);
    });
  }

  return { SETTINGS_UNREAD, PAUSES_NOT_IMPORTED, MAX_FILE_BYTES, FILE_TOO_BIG, matchesOf, wireImport };
})();
