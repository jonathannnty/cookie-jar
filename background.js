'use strict';

importScripts('./utils/cookie-classifier.js');
importScripts('./utils/prefs.js');
importScripts('./utils/store.js');
importScripts('./utils/engine-state.js');
importScripts('./worker/state.js');
importScripts('./vendor/tldts/tldts.bundle.js');
importScripts('./utils/site.js');
importScripts('./utils/auth-detect.js');
importScripts('./utils/cookie-rules.js');
importScripts('./utils/deletion-queue.js');
importScripts('./utils/pauses.js');
importScripts('./utils/snooze.js');
importScripts('./utils/auth-hosts.generated.js');
importScripts('./utils/signin-list.js');
importScripts('./utils/breakage.js');
importScripts('./utils/auth-holds.js');
importScripts('./utils/policy.js');
importScripts('./utils/engine-config.js');
importScripts('./utils/status-copy.js');
importScripts('./utils/page-check.js');
importScripts('./utils/stats.js');
importScripts('./utils/report.js');
importScripts('./worker/tabs.js');
importScripts('./worker/policy.js');
importScripts('./worker/pauses.js');
importScripts('./worker/snooze.js');
importScripts('./worker/stats.js');
importScripts('./worker/report.js');
importScripts('./worker/cookies.js');
importScripts('./worker/visits.js');
importScripts('./worker/holds.js');
importScripts('./worker/live.js');
importScripts('./worker/pagecheck.js');
importScripts('./worker/breakage.js');
importScripts('./worker/banners-off.js');
importScripts('./vendor/autoconsent/background-helpers.bundle.js');
importScripts('./worker/engine.js');
importScripts('./worker/messages.js');
importScripts('./worker/lifecycle.js');

// Startup work (CJLifecycle.start; it never rejects). Every listener below is
// registered at top level and waits for it first. The per-tab badge (its count of
// deleted cookies, or a mark) is CJTabs's; cookie deletion is CJCookies's.
CJState.ready = CJLifecycle.start();

// ── Lifecycle ──────────────────────────────────────────────────────────────
chrome.runtime.onInstalled.addListener(async (details) => {
  await CJState.ready;
  await CJLifecycle.onInstalled(details);
});

// The last incognito window closed: that session's pauses, sign-in holds, live-session
// records and stats go (CJLifecycle). A window in fullscreen that closes ends its presenting (CJLive).
chrome.windows.onRemoved.addListener(async () => {
  await CJState.ready;
  await Promise.all([CJLifecycle.onWindowRemoved(), CJLive.onWindowsChanged()]);
});

// A window that enters or leaves fullscreen (its bounds change), or one that opens in it:
// presenting follows the windows in fullscreen (CJLive).
chrome.windows.onBoundsChanged.addListener(async () => {
  await CJState.ready;
  await CJLive.onWindowsChanged();
});
chrome.windows.onCreated.addListener(async () => {
  await CJState.ready;
  await CJLive.onWindowsChanged();
});

// ── Tab events ─────────────────────────────────────────────────────────────
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  await CJState.ready;
  if (changeInfo.status === 'loading') {
    CJTabs.clearBlocked(tabId);
  }
  // The page's cookies are queued as set ones are; never on a sign-in provider's page
  // (CJCookies.applyPreferences).
  if (changeInfo.status === 'complete' && tab.url) {
    CJCookies.applyPreferences(tab.url, tabId);
  }
  // A tab Chrome discarded: its next commit is a restore, which counts as no reload (CJBreakage).
  await CJBreakage.onTabUpdated(tabId, changeInfo);
});

// The person brings a tab to the front: its toolbar title is set, whatever was set last,
// naming its top reason as it applies now (CJTabs.refreshTitle). A storage change retitles
// only the tabs in front, and a reason that ended by its time alone, as a snooze does,
// writes nothing that would retitle a tab.
chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  await CJState.ready;
  await CJTabs.refreshTitle(tabId, { force: true });
});

// A closed tab: its navigation holds nothing back any more (CJCookies), its record and
// count go (CJTabs), and so does its sign-in record; the holds it made stay (CJHolds).
// Its live-session record goes, and its live hold with it (CJLive). Its breakage window
// goes (CJBreakage), and so do its report diagnostics (CJReport). It leaves its site's
// visit, whose analytics IDs go if it was the last tab there (CJVisits).
chrome.tabs.onRemoved.addListener(async (tabId) => {
  await CJState.ready;
  CJCookies.onTabGone(tabId);
  CJReport.onTabRemoved(tabId);
  const holding = CJHolds.onTabRemoved(tabId);
  const live = CJLive.onTabRemoved(tabId);
  const breaking = CJBreakage.onTabRemoved(tabId);
  const visiting = CJVisits.onTabGone(tabId);
  await CJTabs.onTabRemoved(tabId);
  await Promise.all([holding, live, breaking, visiting]);
});

// A top-level navigation starts: deletions for the tab's site and the one it goes
// to wait until it commits or fails (CJCookies, 30 s at most), and the URL it starts at is
// kept for a redirect loop's error (CJBreakage, R2(a)). After the worker's start, as the
// commits and errors are, so all three are taken in the order Chrome sent them.
chrome.webNavigation.onBeforeNavigate.addListener(async (details) => {
  await CJState.ready;
  CJBreakage.onBeforeNavigate(details);
  await CJCookies.onBeforeNavigate(details);
});

// A new top-level page: the tab's navigation has ended (CJCookies), the tab record
// follows it (CJTabs.onTopCommit), a sign-in URL holds its site (CJHolds), the tab's
// breakage window hears of it (CJBreakage), and the old page's live-session reports end
// with it (CJLive). The tab's visit follows its page: a site it leaves as its last tab
// has its analytics IDs judged again (CJVisits). A page of another site starts the tab's
// report diagnostics over (CJReport). A page back from the back/forward cache
// is restored (CJEngine.onRestore). A sub-frame's site joins the record's frame sites
// (CJTabs.onFrameCommit). All are called before anything is awaited, so their writes
// queue on the writer in the order the commits came: a page's top commit and its frames'
// commits can wait for the worker's start together. CJBreakage's comes before the tab
// record's, so it reads the record as it was before this commit.
chrome.webNavigation.onCommitted.addListener(async (details) => {
  await CJState.ready;
  CJCookies.onNavigationCommitted(details);
  CJReport.onTopCommit(details);
  const frameSite = CJTabs.onFrameCommit(details);
  const holding = CJHolds.onCommitted(details);
  const breaking = CJBreakage.onCommitted(details);
  const live = CJLive.onTopCommit(details);
  const visiting = CJVisits.onCommitted(details);
  if (await CJTabs.onTopCommit(details)) await CJEngine.onRestore(details.tabId, details.documentId);
  await Promise.all([frameSite, holding, breaking, live, visiting]);
});

// A top-level page has loaded (CJBreakage: a reload counts only after the page it reloads).
// Chrome sends it after the page's commit.
chrome.webNavigation.onCompleted.addListener(async (details) => {
  await CJState.ready;
  await CJBreakage.onCompleted(details);
});

// A page opened a tab: one in a popup window is a sign-in popup to judge at its first web page
// (CJHolds); a tab in a normal window never is. Its listener is called before the tab's first
// commit's, so the judgement is queued ahead of that commit.
chrome.webNavigation.onCreatedNavigationTarget.addListener(async (details) => {
  await CJState.ready;
  await CJHolds.onCreatedNavigationTarget(details);
});

// A top-level navigation that failed has ended too, if it is the one in flight (CJCookies);
// a redirect loop after a deletion on its site pauses the site (CJBreakage); and Chrome's
// error page has dropped the tab's toolbar title, which is set again (CJTabs.onTopError).
chrome.webNavigation.onErrorOccurred.addListener(async (details) => {
  await CJState.ready;
  CJCookies.onNavigationFailed(details);
  await CJBreakage.onErrorOccurred(details);
  await CJTabs.onTopError(details);
});

// A tab replaced by another (Chrome swaps in a tab it loaded out of sight): the
// replaced tab's navigation holds nothing back any more (CJCookies), the record moves
// to the new tab id, and the replaced tab's sign-in record goes, as a closed tab's does;
// so do its live-session record (CJLive), its breakage window (CJBreakage) and its report
// diagnostics (CJReport). The new tab joins its page's site's visit before the replaced
// tab leaves its own (CJVisits), so a replacement on the same site ends no visit.
chrome.webNavigation.onTabReplaced.addListener(async ({ replacedTabId, tabId }) => {
  await CJState.ready;
  CJCookies.onTabGone(replacedTabId);
  CJReport.onTabRemoved(replacedTabId);
  const holding = CJHolds.onTabRemoved(replacedTabId);
  const live = CJLive.onTabRemoved(replacedTabId);
  const breaking = CJBreakage.onTabRemoved(replacedTabId);
  const visiting = CJVisits.onTabReplaced(replacedTabId, tabId);
  await CJTabs.onTabReplaced(replacedTabId, tabId);
  await Promise.all([holding, live, breaking, visiting]);
});

// Auto-reject turned off in sync preferences, and a pause or a site's banners turned off
// synced in from another device, apply live: the engine's styles leave open pages
// (CJPauses.onStorageChanged). A change to what a decision reads retitles the tabs whose
// top reason it changes, 500 ms later (CJTabs.onStorageChanged).
chrome.storage.onChanged.addListener(async (changes, area) => {
  await CJState.ready;
  CJTabs.onStorageChanged(changes, area);
  await CJPauses.onStorageChanged(changes, area);
});

// ── Cookies ────────────────────────────────────────────────────────────────
// A cookie set: queued for deletion if the rule deletes it and nothing holds it (CJCookies).
chrome.cookies.onChanged.addListener(async (info) => {
  await CJState.ready;
  await CJCookies.onChanged(info);
});

// ── Messages ───────────────────────────────────────────────────────────────
// content.js's sign-in signals, each to its handler in CJHolds.
const SIGNIN_SIGNALS = { LOGIN_SUBMIT: 'onLoginSubmit', AUTH_FORM: 'onAuthForm', POPUP_EVIDENCE: 'onPopupEvidence' };

// The engine's messages go to CJEngine, which answers by tabs.sendMessage, so
// they get no response here; nor do content.js's reports (CONTENT_READY, to
// CJLifecycle), page events, sign-in signals (LOGIN_SUBMIT, AUTH_FORM and
// POPUP_EVIDENCE, to CJHolds) and live states (LIVE_STATE, to CJLive). A failure
// there is logged. All others go to CJMessages;
// the channel stays open (return true) only for the types it answers, and every one of
// them gets a reply: undefined when the handler fails (logged), so no sender waits for good.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const type = msg && msg.type;
  if (CJEngine.TYPES.has(type)) {
    CJState.ready
      .then(() => CJEngine.handle(msg, sender))
      .catch((e) => console.warn('Cookie Jar: engine message failed', type, e));
    return false;
  }
  if (type === 'CONTENT_READY') {
    CJState.ready
      .then(() => CJLifecycle.onContentReady(sender, msg))
      .catch((e) => console.warn('Cookie Jar: content.js report failed', e));
    return false;
  }
  if (type === 'PAGE_EVENT') {
    CJState.ready
      .then(() => CJEngine.onPageEvent(sender, msg.kind))
      .catch((e) => console.warn('Cookie Jar: page event failed', msg.kind, e));
    return false;
  }
  if (type === 'LIVE_STATE') {
    CJState.ready
      .then(() => CJLive.onLiveState(sender, msg))
      .catch((e) => console.warn('Cookie Jar: live state failed', e));
    return false;
  }
  if (Object.hasOwn(SIGNIN_SIGNALS, type)) {
    CJState.ready
      .then(() => CJHolds[SIGNIN_SIGNALS[type]](sender, msg))
      .catch((e) => console.warn('Cookie Jar: sign-in signal failed', type, e));
    return false;
  }
  if (!CJMessages.TYPES.has(type)) return false;
  CJState.ready
    .then(() => CJMessages.handle(msg, sender))
    .then(sendResponse, (e) => {
      console.warn('Cookie Jar: could not answer', type, e);
      sendResponse(undefined);
    });
  return true;
});

// The engine's content script opens a port named 'instance-<id>' in each document
// it runs in; with no listener here the page logs "Could not establish connection".
// Accepting the port is all it needs: nothing is sent over it, and its disconnect
// is not frame teardown.
chrome.runtime.onConnect.addListener(async () => {
  await CJState.ready;
});
