'use strict';

// Global namespace for MV3 compatibility (<script src>)
// The full page's Home (spec 4.3): the welcome, on the first visit only; This site, the tab
// the page came from; Today, the counts of today and of the last 7 days, with See Statistics;
// and On every site, the popup's three switches as they are, with Change in Settings and how
// many sites are treated differently (Sites). Every count is written as String(n).
const FullPageHome = (() => {
  const $ = (id) => document.getElementById(id);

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
    siteCard.hidden = false;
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

  // ── The welcome (first visit only) ─────────────────────
  // Shown while notices.welcome is not yet 'shown'. Once it is seen, that is once Home is
  // the section on screen and the page is visible (at load, at the first visibilitychange
  // to visible: the install opens the page in a background tab, or at the first switch to
  // Home: a first visit may start in Settings, from Extension options or the popup's note),
  // it is stored as shown, next to the popup's notices, so no later visit shows it,
  // dismissed or not. It stays on this page until Got it hides it.
  const welcome = $('welcome');
  // The welcome is on Home and not yet stored as shown (set once notices are read).
  let welcomeWaits = false;

  // Stores the welcome as shown, keeping the other notices as stored now; a write that fails
  // leaves it for the next visit.
  async function welcomeShown() {
    try {
      const { notices } = await chrome.storage.local.get('notices');
      await chrome.storage.local.set({ notices: { ...notices, welcome: 'shown' } });
    } catch { /* shown again next visit */ }
  }

  async function showWelcome() {
    let notices;
    try {
      ({ notices } = await chrome.storage.local.get('notices'));
    } catch {
      return;
    }
    if (notices?.welcome === 'shown') return;
    welcome.hidden = false;
    welcomeWaits = true;
    welcomeSeen();
  }

  // Stores the welcome as shown once it is seen: Home on screen, the page visible.
  function welcomeSeen() {
    if (!welcomeWaits || !shown || document.visibilityState !== 'visible') return;
    welcomeWaits = false;
    welcomeShown();
  }
  document.addEventListener('visibilitychange', welcomeSeen);

  $('welcomeDone').addEventListener('click', () => {
    welcome.hidden = true;
    $('heading-home').focus();
  });

  // ── Today ──────────────────────────────────────────────
  // Blocked today, the sites today and the last 7 days (CookieJarStatsView.today), from the
  // stored stats, or none when they cannot be read. A later read draws over an earlier one.
  let todayReads = 0;
  async function renderToday() {
    const read = ++todayReads;
    let stats = null;
    try {
      stats = (await chrome.storage.local.get('stats')).stats ?? null;
    } catch { /* none */ }
    if (read !== todayReads) return;
    const { blocked, sites, week } = CookieJarStatsView.today(stats, Date.now());
    $('homeBlocked').replaceChildren(make('span', { className: 'big', textContent: String(blocked) }), ` ${blocked === 1 ? 'cookie' : 'cookies'} blocked`);
    $('homeSitesToday').replaceChildren(make('b', { textContent: String(sites) }), ` ${sites === 1 ? 'site' : 'sites'} today`);
    $('homeWeek').replaceChildren(make('b', { textContent: String(week) }), ' in the last 7 days');
  }

  // ── On every site ──────────────────────────────────────
  // A row for each of the popup's switches (CookieJarRows): its label, On, Off or Mixed
  // (CookieJarRows.stateOf), and, while "Apply automatically" is off, the note on the rows
  // that then change nothing (CookieJarRows.rowsActive).
  const INACTIVE_NOTE = 'Apply automatically is off in Settings';
  const STATES = { on: 'On', off: 'Off', mixed: 'Mixed' };
  const rows = CookieJarRows.ROWS.map(({ id, label }) => {
    const row = make('div', { className: 'sw-row' },
      make('span', { className: 'sw-label', textContent: label }),
      make('span', { className: 'st' }),
      make('span', { className: 'note', textContent: INACTIVE_NOTE, hidden: true }));
    row.dataset.row = id;
    return row;
  });
  $('homeEvery').querySelector('h2').after(...rows);

  let everyReads = 0;
  async function renderEvery() {
    const read = ++everyReads;
    const prefs = await sitePrefs();
    if (read !== everyReads) return;
    const active = CookieJarRows.rowsActive(prefs);
    for (const row of rows) {
      const { row: id } = row.dataset;
      const state = CookieJarRows.stateOf(id, prefs);
      const st = row.querySelector('.st');
      st.textContent = STATES[state];
      st.classList.toggle('off', state === 'off');
      st.classList.toggle('mixed', state === 'mixed');
      row.querySelector('.note').hidden = id === 'banners' || active[id];
    }
  }

  // ── Sites treated differently ──────────────────────────
  // How many rows Sites lists (CookieJarSitesModel), from the paused-site detail (GET_PAUSES)
  // and the stored per-site rules (FullPageRules), without the tab the page came from first.
  // Shown once the paused sites have been read; a read that fails keeps what was shown.
  const treated = $('homeTreated');
  let pauses = null;
  let pauseReads = 0;

  function drawTreated() {
    if (pauses === null) return;
    const Model = CookieJarSitesModel;
    const n = Model.counts(Model.rows(pauses, FullPageRules.current().domains, { here: null, now: Date.now() })).all;
    treated.textContent = `${n} ${n === 1 ? 'site' : 'sites'} treated differently`;
    $('homeTreatedPart').hidden = false;
  }

  async function renderTreated() {
    const read = ++pauseReads;
    const reply = await siteSend({ type: 'GET_PAUSES', incognito: false, detail: true });
    if (read !== pauseReads || !Array.isArray(reply?.sites)) return;
    pauses = reply.sites;
    drawTreated();
  }

  // ── Showing Home ───────────────────────────────────────
  // Home reads its boxes each time it shows. While it shows, Today is read again when the
  // page is come back to (focus, or the tab shown again), and the count follows the stored
  // rules and every change to the paused sites (the keys Sites follows). The switches follow
  // the preferences at all times, as Settings' do.
  let shown = false;
  function render() {
    return Promise.all([renderToday(), renderEvery(), renderTreated()]).then(() => {});
  }
  FullPageFrame.on('home', {
    show: () => {
      shown = true;
      welcomeSeen();
      render();
    },
    hide: () => {
      shown = false;
    },
  });
  window.addEventListener('focus', () => {
    if (shown) renderToday();
  });
  document.addEventListener('visibilitychange', () => {
    if (shown && document.visibilityState === 'visible') renderToday();
  });
  CookieJarSettings.follow(['preferences'], () => renderEvery());
  FullPageRules.onChange(() => { if (shown) drawTreated(); });
  CookieJarSettings.follow([...new Set([...CookieJarStatusView.SITE_KEYS, 'pausedSites', 'bannersOffSites'])], () => {
    if (shown) renderTreated();
  });

  showWelcome();

  return { render };
})();
