'use strict';

// Global namespace for MV3 compatibility (<script src>)
// The full page's Sites (spec 4.5): one list of every site Cookie Jar treats differently
// outside incognito (the full page never opens in incognito): the sites paused by the person
// or automatically, sign-ins and calls under way, the sites whose banners are left to the
// person, and the sites with their own rules (CookieJarSitesModel's rows, from GET_PAUSES
// {detail} and the stored per-site rules). The tab the page came from comes first, outlined.
// Find a site filters as it is typed, and the four tabs narrow the list, each with its count
// of what Find leaves. Each row says what applies there, every stored string as text (H11),
// with its buttons: Resume ends the person's pause and the automatic ones; Turn back on ends
// their banners-off; Copy report copies a site's report with the names kept for it; Edit
// rules opens the site's choices in its row, each saved at once and said so beside it;
// Remove takes its rules away. "+ Add a site" stores a rule for a site and opens it. While
// Sites shows, the list follows what is stored, and is read again 1 s after the next end it
// shows.
const FullPageSites = (() => {
  const Model = CookieJarSitesModel;
  const $ = (id) => document.getElementById(id);
  const heading = $('heading-sites');
  const find = $('sitesFind');
  const add = $('sitesAdd');
  const addForm = $('sitesAddForm');
  const addInput = $('sitesAddInput');
  const tabs = $('sitesTabs');
  const tabButtons = [...document.querySelectorAll('#sitesTabs [data-tab]')];
  const list = $('sitesList');
  const noMatch = $('sitesNoMatch');
  const empty = $('sitesEmpty');

  const PAUSED_UNREAD = 'The paused sites could not be read. Try again.';
  const NOT_A_SITE = 'Enter a site like example.com';
  const NOT_COPIED = 'The report could not be copied. Try again.';
  const HERE = 'the tab you came from';
  const ACTIONS = { resume: 'Resume', 'copy-report': 'Copy report', 'turn-back-on': 'Turn back on', 'edit-rules': 'Edit rules', remove: 'Remove' };
  // A kind's choices: the stored override each stands for (none, true, false), and its words.
  const CHOICES = [['inherit', 'As everywhere'], ['allow', 'Allow'], ['delete', 'Delete']];

  let shown = false;
  // The paused-site detail as last read (null before the first read), each read's token, so
  // a reply a later read overtook is dropped, and the next read, at the next end shown.
  let pauses = null;
  let reads = 0;
  let timer = null;
  // What was typed in Find, the tab pressed, and the site whose rules are open (or null).
  let query = '';
  let tab = 'all';
  let open = null;
  // What the list shows: [day, rows, query, tab, open] as last drawn. The same draws nothing:
  // during a call, the worker's writes to session storage bring a read about every 20 s.
  let drawn = null;
  // Whether the last read of the paused sites failed: with no rows, "No sites yet" would
  // then claim what is not known, beside a message that says so.
  let unread = false;
  // The open site's "Saved" beside each kind, kept through redraws, so that what it says
  // (and its timer) outlasts the redraw its own change brings.
  const statuses = new Map();

  // Reads the paused sites, then draws. A read that works takes away the message of one that
  // did not; one that does not keeps the list as it was, or, when none has worked yet, draws
  // the list with no paused sites, so that the per-site rules (read from customRules on their
  // own) show, can be edited and removed, and Add opens the new site's row.
  async function render() {
    const read = ++reads;
    let reply = null;
    try { reply = await chrome.runtime.sendMessage({ type: 'GET_PAUSES', incognito: false, detail: true }); } catch { /* no answer */ }
    if (read !== reads) return;
    if (!Array.isArray(reply?.sites)) {
      showMessage('sitesError', PAUSED_UNREAD);
      unread = true;
      pauses ??= [];
      draw();
      return;
    }
    if ($('sitesError').textContent === PAUSED_UNREAD) showMessage('sitesError', '');
    pauses = reply.sites;
    unread = false;
    draw();
    clearTimeout(timer);
    const now = Date.now();
    const ends = pauses.flatMap((e) => [...(e.auto || []), ...(e.holds || [])].map((p) => p.until)).filter((t) => typeof t === 'number' && t > now);
    if (ends.length) timer = setTimeout(() => { if (shown) render(); }, Math.min(Math.min(...ends) - now + 1000, 2 ** 31 - 1));
  }

  // Draws the rows of the last read and the stored rules, as Find and the tab leave them, the
  // tabs' counts, and the empty and no-match lines. A redraw keeps focus on the same site's
  // same button, or puts it on the section's heading.
  function draw() {
    if (pauses === null) return;
    const now = Date.now();
    const rows = Model.rows(pauses, FullPageRules.current().domains, { here: FullPageFrame.here(), now });
    if (open !== null && !rows.some((r) => r.site === open && r.rules)) open = null;
    const key = JSON.stringify([new Date(now).toDateString(), rows, query, tab, open, unread]);
    if (key === drawn) return;
    drawn = key;
    const found = Model.filter(rows, { tab: 'all', query });
    const counts = Model.counts(found);
    for (const button of tabButtons) {
      button.querySelector('.n').textContent = String(counts[button.dataset.tab]);
      button.setAttribute('aria-pressed', String(button.dataset.tab === tab));
    }
    const inTab = Model.filter(found, { tab });
    tabs.hidden = rows.length === 0;
    empty.hidden = rows.length > 0 || unread;
    noMatch.hidden = rows.length === 0 || inTab.length > 0;
    redrawKeepingFocus(list, heading, () => list.replaceChildren(...inTab.map(rowOf)));
  }

  // A row: the site's name (its own title, for one cut short), why, its buttons, and its
  // choices when open. Each button is described by the site's name.
  function rowOf(row, i) {
    const name = make('span', { className: 'site', textContent: row.site, title: row.site, id: `sites-name-${i}` });
    const where = make('div', { className: 'site-name' }, name);
    if (row.here) where.append(make('small', { textContent: HERE }));
    const why = make('div', { className: 'site-why' }, ...row.lines.map((line) => lineOf(row, line)));
    const editId = `sites-edit-${i}`;
    const buttons = make('div', { className: 'site-buttons' }, ...row.lines.flatMap((line) => line.actions).map((action) => buttonOf(row, action, name.id, editId)));
    const li = make('li', { className: row.here ? 'site-row here' : 'site-row' }, where, why, buttons);
    li.dataset.site = row.site;
    if (open === row.site) li.append(editOf(row, editId));
    return li;
  }

  // A line's words, its lead bold at their start; then its marks. The rules line has its tags
  // first, and its words (none when every kind is set) on a line of their own.
  function lineOf(row, line) {
    const p = make('p', { className: 'why' });
    p.dataset.key = line.key;
    const words = [];
    if (line.lead) words.push(make('span', { className: 'lead', textContent: line.lead }), line.text.startsWith(line.lead) ? line.text.slice(line.lead.length) : ` ${line.text}`);
    else if (line.text) words.push(line.text);
    const text = words.length ? [make('span', { className: 'text' }, ...words)] : [];
    const marks = line.marks.map((mark) => make('span', { className: 'tag mark', textContent: mark }));
    if (line.key === 'rules') p.append(...row.tags.map((tag) => make('span', { className: `tag ${tag.choice}`, textContent: tag.text })), ...text);
    else p.append(...text, ...marks);
    return p;
  }

  function buttonOf(row, action, nameId, editId) {
    const editing = action === 'edit-rules' && open === row.site;
    const button = make('button', { type: 'button', className: action === 'resume' ? 'pill main' : 'pill', textContent: editing ? 'Done' : ACTIONS[action] });
    button.dataset.site = row.site;
    button.dataset.action = action;
    button.setAttribute('aria-describedby', nameId);
    if (action === 'edit-rules') {
      button.setAttribute('aria-expanded', String(editing));
      if (editing) button.setAttribute('aria-controls', editId);
    }
    button.addEventListener('click', () => {
      if (action === 'resume') siteAction({ type: 'RESUME_SITE', site: row.site, incognito: false });
      else if (action === 'turn-back-on') siteAction({ type: 'TURN_BACK_ON', site: row.site, incognito: false, reason: 'site-banners-off-by-you' });
      else if (action === 'copy-report') copyReport(row, button);
      else if (action === 'edit-rules') openRules(editing ? null : row.site);
      else if (action === 'remove') removeRules(row.site);
    });
    return button;
  }

  // Edit rules: for each kind its three choices, the stored one pressed, and how its last
  // change went.
  function editOf(row, id) {
    return make('div', { className: 'site-edit', id }, ...Model.KINDS.map((kind) => {
      const stored = row.rules[kind];
      const current = stored === true ? 'allow' : stored === false ? 'delete' : 'inherit';
      const status = statusOf(row.site, kind);
      const group = make('div', { className: 'kind-choice' }, make('span', { className: 'kind', textContent: Model.LABELS[kind] }));
      group.dataset.kind = kind;
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', Model.LABELS[kind]);
      for (const [choice, label] of CHOICES) {
        const button = make('button', { type: 'button', textContent: label });
        button.dataset.site = row.site;
        button.dataset.action = `${kind}:${choice}`;
        button.setAttribute('aria-pressed', String(choice === current));
        button.addEventListener('click', () => choose(row.site, kind, choice, group, status));
        group.append(button);
      }
      group.append(status);
      return group;
    }));
  }

  function statusOf(site, kind) {
    const key = `${site}\n${kind}`;
    if (!statuses.has(key)) {
      const status = make('span', { className: 'saved' });
      status.setAttribute('role', 'status');
      statuses.set(key, status);
    }
    return statuses.get(key);
  }

  // A choice shows pressed at once and is stored (allow true, delete false, as everywhere
  // none); then "Saved" beside it, or that it was not saved, and the stored choice again.
  async function choose(site, kind, choice, group, status) {
    for (const button of group.querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.dataset.action === `${kind}:${choice}`));
    const saved = await FullPageRules.edit((rules) => {
      const rule = rules.domains.find((d) => d.domain === site);
      if (!rule?.overrides) return; // removed meanwhile
      if (choice === 'inherit') delete rule.overrides[kind];
      else rule.overrides[kind] = choice === 'allow';
    });
    showSaved(status, saved);
    if (!saved) {
      drawn = null;
      draw();
    }
  }

  // Opens the site's rules (null closes them), showing its row if Find or the tab hide it.
  function openRules(site) {
    if (site !== open) statuses.clear();
    open = site;
    draw();
    if (site === null) return;
    const rowShown = () => [...list.children].find((li) => li.dataset.site === site);
    if (!rowShown()) {
      query = '';
      find.value = '';
      tab = 'all';
      draw();
    }
    rowShown()?.scrollIntoView({ block: 'nearest' });
  }

  async function removeRules(site) {
    if (open === site) open = null;
    const saved = await FullPageRules.edit((rules) => {
      rules.domains = rules.domains.filter((d) => d.domain !== site);
    });
    if (!saved) showMessage('sitesError', NOT_SAVED);
    else if ($('sitesError').textContent === NOT_SAVED) showMessage('sitesError', unread ? PAUSED_UNREAD : '');
  }

  // Resume or Turn back on, then the list again; a change the worker did not make says so.
  async function siteAction(msg) {
    let reply = null;
    try { reply = await chrome.runtime.sendMessage(msg); } catch { /* no answer */ }
    showMessage('sitesError', reply?.ok ? '' : NOT_SAVED);
    render();
  }

  // The site's report, with the names kept for it, on the clipboard.
  async function copyReport(row, button) {
    const names = row.names.map((name) => ({ name, at: null }));
    const text = CookieJarReport.buildText({ events: [], counts: [], names }, {
      site: row.site, includeSite: true, version: chrome.runtime.getManifest().version,
      whatHappened: 'This site breaks repeatedly while Cookie Jar is on', includeNames: true,
    });
    try {
      await navigator.clipboard.writeText(text);
      button.textContent = 'Copied';
    } catch {
      showMessage('sitesError', NOT_COPIED);
    }
  }

  // ── + Add a site ──
  // A rule is kept for a site (eTLD+1): scheme, path, port and subdomains are dropped. Text
  // that names no site, such as a public suffix (co.uk), is not saved. A new site is stored
  // with no choices; one there already is only opened. Then its rules open, focus on the
  // first kind's stored choice.
  function closeAdd() {
    addForm.hidden = true;
    add.setAttribute('aria-expanded', 'false');
    addInput.value = '';
    showMessage('sitesAddError', '');
  }

  async function addSite() {
    const domain = CookieJarSite.normaliseSiteInput(addInput.value);
    if (!domain) {
      showMessage('sitesAddError', NOT_A_SITE);
      return;
    }
    showMessage('sitesAddError', '');
    if (!FullPageRules.current().domains.some((d) => d.domain === domain)) {
      const saved = await FullPageRules.edit((rules) => {
        if (!rules.domains.some((d) => d.domain === domain)) rules.domains.push({ domain, overrides: {} });
      });
      if (!saved) {
        showMessage('sitesAddError', NOT_SAVED);
        return;
      }
    }
    closeAdd();
    openRules(domain);
    [...list.children].find((li) => li.dataset.site === domain)?.querySelector('.site-edit button[aria-pressed="true"]')?.focus();
  }

  add.addEventListener('click', () => {
    addForm.hidden = false;
    add.setAttribute('aria-expanded', 'true');
    addInput.focus();
  });
  $('sitesAddConfirm').addEventListener('click', addSite);
  $('sitesAddCancel').addEventListener('click', () => {
    closeAdd();
    add.focus();
  });
  // Enter adds, unless it confirms an input method's text; Escape cancels.
  addInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (event.isComposing || event.keyCode === 229) return;
      addSite();
    } else if (event.key === 'Escape') {
      closeAdd();
      add.focus();
    }
  });
  addInput.addEventListener('input', () => showMessage('sitesAddError', ''));

  find.addEventListener('input', () => {
    query = find.value;
    draw();
  });
  for (const button of tabButtons) {
    button.addEventListener('click', () => {
      tab = button.dataset.tab;
      draw();
    });
  }

  // Sites reads the paused sites each time it shows. While it shows, the list follows the
  // stored rules (FullPageRules), the tab's site (FullPageFrame.here), and every other change
  // to the paused sites: a pause kept while sync was full, an automatic one, a site's record,
  // a sign-in hold, a call (the This site card follows the same keys,
  // CookieJarStatusView.SITE_KEYS).
  FullPageFrame.on('sites', {
    show: () => {
      shown = true;
      render();
    },
    hide: () => {
      shown = false;
      clearTimeout(timer);
    },
  });
  FullPageRules.onChange(() => { if (shown) draw(); });
  FullPageFrame.onHere(() => { if (shown) draw(); });
  CookieJarSettings.follow([...new Set([...CookieJarStatusView.SITE_KEYS, 'pausedSites', 'bannersOffSites'])], () => {
    if (shown) render();
  });

  return { render };
})();
