'use strict';

// The page's sections (FullPageFrame, frame.js) show its parts: today's content, which
// the later sections' scripts take over. The helpers every script uses are in shared.js.

// The stored per-site rules, read once every section script has said what it draws of them
// (Settings' Extra rules and Sites); FullPageRules then follows them.
FullPageRules.load();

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

