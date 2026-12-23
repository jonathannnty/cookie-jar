'use strict';

// Global namespace for MV3 compatibility (<script src>)
// The full page's Settings (spec 4.6): one card that scrolls, in six parts
// (CookieJarRoute.PARTS.settings), listed under Settings on the left. On every site holds
// the popup's three switches (CookieJarRows), Cookie kinds one switch per kind
// (CookieJarKinds) and Automation its two; each change saves at once and says so beside its
// switch (showSaved), and the switches follow what is stored.
//
// The part shown is marked in the list (FullPageFrame.markPart). Opening Settings chooses
// the address's part, or the first, and writes no address; a part's link chooses its part.
// A chosen part is scrolled as near the card's top as it can go and kept there (placePart)
// until the person scrolls the card; from then on the part in view is marked, and written
// to the address in place (FullPageFrame.replace).
const FullPageSettings = (() => {
  const PARTS = CookieJarRoute.PARTS.settings;
  const section = document.getElementById('section-settings');
  const scroller = document.querySelector('#card-settings .card-scroll');

  // What each of the popup's rows does, under its label.
  const DESCRIPTIONS = {
    banners: 'Rejects the cookie banners Cookie Jar recognises. Off: banners stay for you to answer.',
    trackers: 'Deletes tracking, advertising and analytics cookies a few seconds after a site sets them.',
    functional: 'Keeps the cookies that remember your language, layout and other choices on a site.',
  };
  // Automation's rows: each a preference that is true or false.
  const AUTOMATION = [
    { id: 'autoApply', label: 'Apply automatically', description: 'Off: Cookie Jar deletes no cookies, whatever the switches above say.' },
    { id: 'runOnLocalSites', label: 'Run on local development sites', description: 'localhost, private addresses and .local names. Off by default.' },
  ];
  const INACTIVE_NOTE = 'Apply automatically is off in Settings';

  // The rows that change nothing now (CookieJarRows.rowsActive), and what each of the
  // popup's rows shows: 'on', 'off' or 'mixed' (CookieJarRows.stateOf), as the popup keeps them.
  const inactiveRows = new Set();
  const rowStates = {};
  // Whether "Apply automatically" is off: no kind is deleted then, whatever its switch shows.
  let kindsInactive = false;
  // The part marked in the list, and the hold of the part last chosen (placePart).
  let marked = null;
  let hold = { held: () => false };

  // A setting row: its label and description, the note it shows while inactive, "Mixed",
  // its switch (named by the label, described by the description and, while inactive, the
  // note) and the status that says how its last change went.
  function settingRow(id, label, description, onChange) {
    const input = make('input', { type: 'checkbox', id: `fp-tog-${id}`, className: 'sw' });
    input.setAttribute('aria-labelledby', `fp-label-${id}`);
    input.setAttribute('aria-describedby', `fp-desc-${id}`);
    // An inactive row changes nothing: its click is undone before the switch changes.
    input.addEventListener('click', (event) => {
      if (inactiveRows.has(id)) event.preventDefault();
    });
    input.addEventListener('change', () => onChange(input.checked));
    const saved = make('span', { className: 'saved', id: `fp-saved-${id}` });
    saved.setAttribute('role', 'status');
    return make('div', { className: 'set', id: `fp-row-${id}` },
      make('span', { className: 't', id: `fp-label-${id}`, textContent: label }),
      make('span', { className: 'd', id: `fp-desc-${id}`, textContent: description }),
      make('span', { className: 'fp-toggle-note', id: `fp-note-${id}`, hidden: true },
        make('a', { href: '#settings/automation', textContent: INACTIVE_NOTE })),
      make('span', { className: 'state', id: `fp-state-${id}` }),
      input,
      saved);
  }

  // Cookie kinds: "Choose kind by kind" shows the list of kinds, one switch each, and hides
  // it again; "Back to the simple switches" shows while the kinds are mixed.
  const kindsOpen = document.getElementById('kindsOpen');
  const kindsList = document.getElementById('kindsList');
  const kindsSimple = document.getElementById('kindsSimple');

  // A kind's row: its label and description, Keep or Delete, its switch (named by the label,
  // described by the description and Keep or Delete, so that what checked means is said) and
  // the status of its last change. A locked kind's switch is disabled and on, and the row
  // says it is always kept.
  function kindRow({ id, label, description, locked }) {
    const input = make('input', { type: 'checkbox', className: 'sw', disabled: locked, checked: locked });
    input.dataset.kind = id;
    input.setAttribute('aria-labelledby', `fp-kind-label-${id}`);
    input.setAttribute('aria-describedby', `fp-kind-desc-${id} fp-kind-keep-${id}${locked ? ` fp-kind-tag-${id}` : ''}`);
    // While the kinds are inactive a click is undone before the switch changes, as in settingRow.
    input.addEventListener('click', (event) => {
      if (kindsInactive) event.preventDefault();
    });
    // The value is taken at the click: a drawing before the write runs (the previous save's,
    // or a change followed from elsewhere) may set the switch back to what is stored.
    input.addEventListener('change', () => {
      const keep = input.checked;
      save(document.getElementById(`fp-kind-saved-${id}`), (prefs) => CookieJarKinds.withKind(prefs, id, keep));
    });
    const saved = make('span', { className: 'saved', id: `fp-kind-saved-${id}` });
    saved.setAttribute('role', 'status');
    const row = make('div', { className: 'set kind-row' },
      make('span', { className: 't', id: `fp-kind-label-${id}`, textContent: label }),
      make('span', { className: 'd', id: `fp-kind-desc-${id}`, textContent: description }),
      make('span', { className: 'keep', id: `fp-kind-keep-${id}`, textContent: locked ? 'Keep' : '' }),
      input,
      ...(locked ? [make('span', { className: 'tag', id: `fp-kind-tag-${id}`, textContent: 'Always kept' })] : []),
      saved);
    row.dataset.kind = id;
    return row;
  }
  // One note for the whole list, over it, says why its switches are inactive.
  const kindsNote = make('p', { className: 'fp-toggle-note', id: 'fp-note-kinds', hidden: true },
    make('a', { href: '#settings/automation', textContent: INACTIVE_NOTE }));
  kindsList?.append(kindsNote, ...CookieJarKinds.KINDS.map(kindRow));

  // Shows the list of kinds (open) or hides it. It writes nothing.
  function showKinds(open) {
    kindsList.hidden = !open;
    kindsOpen.setAttribute('aria-expanded', String(open));
    kindsOpen.textContent = open ? 'Hide the kinds' : 'Choose kind by kind';
  }
  kindsOpen?.addEventListener('click', () => showKinds(kindsList.hidden));

  // Back to the simple switches: asks first, naming the kinds that change; only a yes writes
  // mode simple, on the preferences stored when the write runs (the kinds stay stored).
  kindsSimple?.addEventListener('click', async () => {
    let prefs;
    try {
      prefs = await CookieJarSettings.read('sync', 'preferences');
    } catch {
      prefs = CookiePrefs.mergePrefs(null);
    }
    if (!CookieJarKinds.isMixed(prefs)) {
      render();
      return;
    }
    const { changes } = CookieJarKinds.toSimple(prefs);
    const yes = await CookieJarAsk.ask(CookieJarKinds.askText(changes),
      [{ label: 'Use the simple switches', value: true, main: true }, { label: 'Cancel', value: false }]);
    if (yes !== true) return;
    const focused = document.activeElement === kindsSimple;
    await save(document.getElementById('kindsSimpleSaved'), (stored) => CookieJarKinds.toSimple(stored).prefs);
    // The button has gone with the mixed kinds: focus moves to the list's button.
    if (focused && kindsSimple.hidden) kindsOpen.focus();
  });

  // The status beside the switch of one of the popup's rows or of Automation's.
  const savedOf = (id) => document.getElementById(`fp-saved-${id}`);
  document.getElementById('part-on-every-site')?.append(...CookieJarRows.ROWS.map(({ id, label }) =>
    settingRow(id, label, DESCRIPTIONS[id], (checked) => changeRow(id, checked))));
  document.getElementById('part-automation')?.append(...AUTOMATION.map(({ id, label, description }) =>
    settingRow(id, label, description, (checked) => save(savedOf(id), (prefs) => ({ ...prefs, [id]: checked })))));

  // Each switch shows the preferences in force (CookieJarSettings.read: sync's, else an
  // older install's local copy; finding F2), or the defaults when they cannot be read. The
  // popup's rows show on, off or mixed (CookieJarRows.stateOf), as in the popup (G2, G5);
  // while "Apply automatically" is off, the trackers and site-preference rows are inactive:
  // aria-disabled, dimmed, and they say why (PC21), and so are the kinds that can be deleted,
  // under one note. The kinds show what applies now
  // (CookieJarKinds.keptNow: in Simple mode, what the simple switches imply), whether their
  // list is open or not; drawing them writes nothing.
  async function render() {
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
      rowStates[id] = state;
      input.checked = state === 'on';
      input.indeterminate = state === 'mixed';
      document.getElementById(`fp-state-${id}`).textContent = state === 'mixed' ? 'Mixed' : '';
      const inactive = id !== 'banners' && !active[id];
      if (inactive) {
        inactiveRows.add(id);
        input.setAttribute('aria-disabled', 'true');
      } else {
        inactiveRows.delete(id);
        input.removeAttribute('aria-disabled');
      }
      input.setAttribute('aria-describedby', inactive ? `fp-desc-${id} fp-note-${id}` : `fp-desc-${id}`);
      document.getElementById(`fp-row-${id}`).classList.toggle('inactive', inactive);
      document.getElementById(`fp-note-${id}`).hidden = !inactive;
    }
    const automation = { autoApply: prefs.autoApply !== false, runOnLocalSites: prefs.runOnLocalSites === true };
    for (const { id } of AUTOMATION) {
      const input = document.getElementById(`fp-tog-${id}`);
      if (input) input.checked = automation[id];
    }
    const kept = CookieJarKinds.keptNow(prefs);
    kindsInactive = prefs.autoApply === false;
    kindsNote.hidden = !kindsInactive;
    for (const { id, locked } of CookieJarKinds.KINDS) {
      const input = kindsList?.querySelector(`input[data-kind="${id}"]`);
      if (!input) continue;
      input.checked = kept[id];
      document.getElementById(`fp-kind-keep-${id}`).textContent = kept[id] ? 'Keep' : 'Delete';
      if (locked) continue; // always kept, on or off: its switch is disabled already
      input.closest('.kind-row').classList.toggle('inactive', kindsInactive);
      if (kindsInactive) input.setAttribute('aria-disabled', 'true');
      else input.removeAttribute('aria-disabled');
      input.setAttribute('aria-describedby', `fp-kind-desc-${id} fp-kind-keep-${id}${kindsInactive ? ' fp-note-kinds' : ''}`);
    }
    if (kindsSimple) kindsSimple.hidden = !CookieJarKinds.isMixed(prefs);
  }

  // After the page's earlier writes, the stored preferences are read again and written with
  // this one change (CookieJarSettings.write, which runs the page's writes one after another,
  // so a quick second change reads the first one's result). Beside the control, in its
  // status: "Saved", or that it was not; the switches then show what is stored, so a failed
  // one goes back.
  async function save(status, update) {
    let ok = true;
    try {
      await CookieJarSettings.write('sync', 'preferences', update);
    } catch {
      ok = false;
    }
    showSaved(status, ok);
    await render();
  }

  // One of the popup's rows changed; checked is what its switch shows now. A row that showed
  // mixed writes nothing and asks nothing: its kinds disagree, so Cookie kinds opens with its
  // list shown, where they are set one by one, and the switch shows mixed again.
  function changeRow(id, checked) {
    if (rowStates[id] === 'mixed') {
      showKinds(true);
      choose('cookie-kinds', { address: true, focus: true });
      render();
      return;
    }
    save(savedOf(id), (prefs) => CookieJarRows.withChange(id, checked, prefs));
  }

  // Marks part in the list; the address, when it says, names it in place of the current entry.
  function mark(part, { address = false } = {}) {
    marked = part;
    FullPageFrame.markPart(part);
    if (address) FullPageFrame.replace({ section: 'settings', part });
  }

  // Chooses part: marks it, and places it as near the card's top as it can go. address:
  // the address names it too; focus: its heading takes focus, where it is.
  function choose(part, { address = false, focus = false } = {}) {
    const element = document.getElementById(`part-${part}`);
    if (!element) return;
    mark(part, { address });
    hold = placePart(scroller, element);
    if (focus) element.querySelector('h2.ph')?.focus({ preventScroll: true });
  }

  // The part the person has scrolled to: the last one when the card is at its end; else the
  // topmost whose heading is in view, or, with no heading in view, the one at the card's top.
  function partInView() {
    if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1) return PARTS[PARTS.length - 1];
    const view = scroller.getBoundingClientRect();
    const parts = PARTS.map((part) => ({ part, element: document.getElementById(`part-${part}`) })).filter((p) => p.element);
    const headed = parts.find(({ element }) => {
      const box = element.querySelector('h2.ph').getBoundingClientRect();
      return box.top >= view.top && box.bottom <= view.bottom;
    });
    const atTop = parts.findLast(({ element }) => element.getBoundingClientRect().top <= view.top);
    return (headed ?? atTop ?? parts[0]).part;
  }

  // The person's own scrolling marks the part in view. Nothing is marked while Settings is
  // hidden or a chosen part holds: the scrolls placePart makes, and scroll anchoring's.
  scroller?.addEventListener('scroll', () => {
    if (section.hidden || hold.held()) return;
    const part = partInView();
    if (part !== marked) mark(part, { address: true });
  }, { passive: true });

  // A link to the part already in the address (in the list, or the inactive rows' note)
  // changes no address, so no hashchange comes: it chooses that part again and focuses its
  // heading, as the frame does for a part's link. A modified click is the browser's.
  document.addEventListener('click', (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.('#settingsParts a[data-part], #section-settings a[href^="#settings/"]');
    if (!link) return;
    const route = CookieJarRoute.parse(link.hash, location.search);
    if (!route.part || CookieJarRoute.toHash(route) !== CookieJarRoute.toHash(FullPageFrame.route())) return;
    event.preventDefault();
    choose(route.part, { focus: true });
  });

  // Opening Settings chooses the address's part, or the first, and writes no address; it
  // shows the switches as stored now (the popup may have changed them since).
  FullPageFrame.on('settings', {
    show(route) {
      choose(route.part ?? PARTS[0]);
      render();
    },
    hide() {
      marked = null;
      FullPageFrame.markPart(null);
    },
  });

  // A change made elsewhere (the popup, another device by sync) shows at once.
  CookieJarSettings.follow(['preferences'], () => render());
  render();

  return { render };
})();
