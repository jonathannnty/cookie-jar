'use strict';

// Settings' Extra rules (spec 4.6), on top of the kinds, on every site: the age rule
// ("Delete cookies that last longer than … days") and the cookie names (presets, the
// person's own names as chips, "+ Add a name"). Each change saves at once and says so beside
// its control (showSaved); a failed one says so and the part shows what is stored. The part
// draws the stored rules (FullPageRules) after each read or change.
(() => {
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

  const custPersistToggle = document.getElementById('custPersistToggle');
  const custMaxDays = document.getElementById('custMaxDays');
  const ageStatus = document.getElementById('extraAgeStatus');
  const namesStatus = document.getElementById('extraNamesStatus');
  const addName = document.getElementById('extraAddName');
  const nameForm = document.getElementById('extraNameForm');
  const custPatternInput = document.getElementById('custPatternInput');
  const custAddPattern = document.getElementById('custAddPattern');
  const custPatternPreview = document.getElementById('custPatternPreview');
  const presets = document.getElementById('custPresets');
  const chips = document.getElementById('custCustomPatterns');

  // ── The age rule ──
  // The days field shows the age rule's days. With the rule off it keeps what it held (30 at
  // first), and while the person is typing in it, it keeps what they type.
  function renderAge(rules) {
    if (custPersistToggle) custPersistToggle.checked = rules.maxAgeDays !== null;
    if (custMaxDays) {
      if (rules.maxAgeDays !== null && document.activeElement !== custMaxDays) custMaxDays.value = rules.maxAgeDays;
      custMaxDays.disabled = rules.maxAgeDays === null;
    }
  }

  // A change to the age rule, saved at once; beside the switch, how it went.
  async function editAge(edit) {
    showSaved(ageStatus, await FullPageRules.edit(edit));
  }

  // Turned on, the rule takes the days field's number, 1 day at least: the field may still
  // hold what was typed before (the change handler below stores its clamp, not the text).
  custPersistToggle?.addEventListener('change', () => {
    const maxAgeDays = custPersistToggle.checked ? Math.max(1, parseInt(custMaxDays?.value) || 30) : null;
    if (custMaxDays) custMaxDays.disabled = maxAgeDays === null;
    editAge((rules) => { rules.maxAgeDays = maxAgeDays; });
  });

  // The days field's changes are written once they stop for DAYS_WAIT ms, the last one only:
  // each click on its spin buttons and each ArrowUp or ArrowDown is a change, and a held key
  // would otherwise pass sync's 120 writes a minute in seconds, after which every sync write
  // in the extension fails for up to a minute. A change waiting when the page goes is written
  // then. A write that fails puts the stored days back in the field, focused or not.
  const DAYS_WAIT = 500;
  let daysTimer = null;
  async function saveDays() {
    clearTimeout(daysTimer);
    daysTimer = null;
    if (FullPageRules.current().maxAgeDays === null) return;
    const maxAgeDays = Math.max(1, parseInt(custMaxDays.value) || 30);
    const saved = await FullPageRules.edit((rules) => { if (rules.maxAgeDays !== null) rules.maxAgeDays = maxAgeDays; });
    showSaved(ageStatus, saved);
    const stored = FullPageRules.current().maxAgeDays;
    if (!saved && stored !== null && daysTimer === null) custMaxDays.value = stored;
  }
  custMaxDays?.addEventListener('change', () => {
    if (FullPageRules.current().maxAgeDays === null) return;
    clearTimeout(daysTimer);
    daysTimer = setTimeout(saveDays, DAYS_WAIT);
  });
  window.addEventListener('pagehide', () => {
    if (daysTimer !== null) saveDays();
  });

  // ── Cookie names: what a pattern would delete, first (B11) ──
  // A pattern, typed or a preset turned on, first shows the stored cookies it would delete
  // (CookieJarSettingsFile.patternMatches; names and sites as text), and is written only at
  // Add pattern. A typed exact name Cookie Jar keeps to protect sign-ins and settings asks
  // first: only Delete {name} takes it off the floor (customRules.floorOverrides, 50 names at
  // most), and its preview then lists those cookies too. A pattern that would match every
  // cookie (a wildcard with fewer than 3 other characters, such as * or .*) is not saved; an
  // exact name of any length is.
  const PATTERN_HINT = 'Use a full cookie name, or a pattern with at least 3 letters or digits, like _ga or __utm*';
  const FLOOR_FULL = `At most ${CookieJarRules.MAX_FLOOR_OVERRIDES} cookie names can be deleted even though Cookie Jar keeps them. Remove one of those patterns first.`;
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

  // A change to the names, saved at once; beside "+ Add a name", how it went. Resolves
  // whether it was stored.
  async function editNames(edit) {
    const saved = await FullPageRules.edit(edit);
    showSaved(namesStatus, saved);
    return saved;
  }

  // The question or the preview under the names; with no parts, nothing. It sits outside the
  // form, so a preset's preview shows while the form is closed.
  function showPatternPanel(...parts) {
    if (!custPatternPreview) return;
    custPatternPreview.replaceChildren(...parts);
    custPatternPreview.hidden = !parts.length;
  }

  // An open question or preview, and the input's message, no longer apply.
  function dropPanel() {
    showMessage('custPatternError', '');
    patternAsked += 1;
    showPatternPanel();
  }

  // A row of the panel's buttons: [label, className, onClick] each.
  const panelButtons = (...buttons) => make('div', { className: 'fp-preview-row' }, ...buttons.map(([label, className, onClick]) => {
    const button = make('button', { type: 'button', className, textContent: label });
    button.addEventListener('click', onClick);
    return button;
  }));

  const matchesOf = (matches) => CookieJarSettingsFileUI.matchesOf(make, MATCH_CLASSES, matches);

  // Pattern p, typed or a preset: the floor question for a typed exact name Cookie Jar keeps,
  // else the preview.
  async function askPattern(p, typed) {
    const asked = ++patternAsked;
    showPatternPanel();
    const cookies = await CookieJarSettings.storedCookies();
    if (asked !== patternAsked) return;
    if (!typed || !CookieJarSettingsFile.floorKeeps(p, cookies)) {
      previewPattern(p, cookies, false, asked, typed);
      return;
    }
    const names = CookieJarRules.floorOverridesOf(FullPageRules.current());
    if (!names.includes(p) && names.length >= CookieJarRules.MAX_FLOOR_OVERRIDES) {
      showMessage('custPatternError', FLOOR_FULL);
      return;
    }
    showPatternPanel(
      make('p', { className: 'cust-section-desc', textContent: `Delete ${p} even though Cookie Jar keeps it to protect sign-ins and settings?` }),
      panelButtons([`Delete ${p}`, 'cust-add-btn', () => previewPattern(p, cookies, true, asked, typed)], ['Cancel', 'fp-io-btn', () => showPatternPanel()]));
  }

  // What p would delete under the rules stored now (its name off the floor once confirmed),
  // with Add pattern, which writes it.
  async function previewPattern(p, cookies, confirmed, asked, typed) {
    let prefs;
    try {
      prefs = await CookieJarSettings.read('sync', 'preferences');
    } catch {
      prefs = CookiePrefs.mergePrefs(null);
    }
    if (asked !== patternAsked) return;
    const stored = FullPageRules.current();
    const rules = confirmed ? { ...stored, floorOverrides: [...CookieJarRules.floorOverridesOf(stored), p] } : stored;
    showPatternPanel(
      make('p', { className: 'cust-section-desc', textContent: `Add the pattern ${p}?` }),
      matchesOf(CookieJarSettingsFile.patternMatches(p, cookies, prefs, rules)),
      panelButtons(['Add pattern', 'cust-add-btn', () => addPattern(p, confirmed, typed)], ['Cancel', 'fp-io-btn', () => showPatternPanel()]));
  }

  // Writes p onto the rules stored now, and its name off the floor when confirmed; a write
  // that fails says so and leaves the preview to try again. If another page took the last
  // of the 50 names meanwhile, nothing is written and the page says why. Once stored, a
  // typed name's form closes; focus left on nothing (Add pattern went with the preview)
  // goes to what started it.
  async function addPattern(p, confirmed, typed) {
    let full = false;
    const saved = await FullPageRules.edit((rules) => {
      const names = CookieJarRules.floorOverridesOf(rules);
      if (confirmed && !names.includes(p)) {
        full = names.length >= CookieJarRules.MAX_FLOOR_OVERRIDES;
        if (full) throw new Error('no room off the floor');
        rules.floorOverrides = [...names, p];
      }
      if (!rules.blockedPatterns.includes(p)) rules.blockedPatterns.push(p);
    });
    if (full) {
      showMessage('custPatternError', FLOOR_FULL);
      showPatternPanel();
      return;
    }
    showSaved(namesStatus, saved);
    if (!saved) return;
    showPatternPanel();
    if (custPatternInput && custPatternInput.value.trim() === p) custPatternInput.value = '';
    if (typed) showForm(false);
    if (!document.activeElement || document.activeElement === document.body) {
      (typed ? addName : presets?.querySelector(`.preset[data-pattern="${CSS.escape(p)}"]`))?.focus();
    }
  }

  // "+ Add a name" shows the form and puts focus in its input, or hides it again. Hidden, it
  // drops an open question or preview, as an edit of the input does.
  function showForm(open) {
    if (!nameForm || !addName) return;
    nameForm.hidden = !open;
    addName.setAttribute('aria-expanded', String(open));
    if (open) custPatternInput?.focus();
    else dropPanel();
  }
  addName?.addEventListener('click', () => showForm(nameForm.hidden));

  custAddPattern?.addEventListener('click', () => {
    const p = custPatternInput?.value.trim() ?? '';
    if (!CookieJarRules.isAcceptablePattern(p)) {
      patternAsked += 1;
      showPatternPanel();
      showMessage('custPatternError', PATTERN_HINT);
      return;
    }
    showMessage('custPatternError', '');
    if (FullPageRules.current().blockedPatterns.includes(p)) return;
    askPattern(p, true);
  });

  // Enter asks; Escape closes the form, and focus goes back to "+ Add a name".
  custPatternInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') custAddPattern?.click();
    if (e.key === 'Escape') {
      e.preventDefault();
      showForm(false);
      addName?.focus();
    }
  });
  // What was typed changed: an open question or preview no longer applies.
  custPatternInput?.addEventListener('input', dropPanel);

  // The presets: each a button, pressed while its pattern is stored. A press turns it off if
  // it is on; else it shows its preview, and Add pattern turns it on. Built once, so focus
  // stays on a preset through a redraw.
  function renderPresets(rules) {
    if (!presets) return;
    if (!presets.childElementCount) {
      presets.append(...PATTERN_PRESETS.map((p) => {
        const button = make('button', { type: 'button', className: 'preset' },
          make('span', { className: 'preset-label', textContent: p.label }),
          make('code', { textContent: p.pattern }),
          make('span', { className: 'preset-why', textContent: p.why }));
        button.dataset.pattern = p.pattern;
        button.addEventListener('click', () => {
          if (FullPageRules.current().blockedPatterns.includes(p.pattern)) editNames((stored) => withoutPattern(stored, p.pattern));
          else askPattern(p.pattern, false);
        });
        return button;
      }));
    }
    for (const button of presets.querySelectorAll('.preset')) {
      button.setAttribute('aria-pressed', String(rules.blockedPatterns.includes(button.dataset.pattern)));
    }
  }

  // The person's own names, each a chip with its name as text and its ×. Focus on a × whose
  // chip went moves to "+ Add a name".
  function renderCustomPatterns(rules) {
    if (!chips) return;
    const presetSet = new Set(PATTERN_PRESETS.map((p) => p.pattern));
    const userPatterns = rules.blockedPatterns.filter((p) => !presetSet.has(p));
    redrawKeepingFocus(chips, addName, () => chips.replaceChildren(...userPatterns.map((p) => {
      const remove = make('button', { type: 'button', className: 'cust-pattern-chip-remove', textContent: '×' });
      remove.setAttribute('aria-label', `Remove ${p}`);
      remove.dataset.site = p;
      remove.dataset.action = 'remove-pattern';
      remove.addEventListener('click', () => editNames((stored) => withoutPattern(stored, p)));
      return make('span', { className: 'cust-pattern-chip' }, `${p} `, remove);
    })));
  }

  function render(rules) {
    renderAge(rules);
    renderPresets(rules);
    renderCustomPatterns(rules);
  }

  // Drawn now with what is known, and again after each read or change of the stored rules,
  // so a page opened at #settings/extra-rules shows what is stored once it is read.
  FullPageRules.onChange(render);
  render(FullPageRules.current());
})();
