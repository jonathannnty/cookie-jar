'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// Answers the messages of the popup, options and full page; the engine's go to
// CJEngine. Nothing here deletes a cookie: deletion is CJCookies's, and Choose again's
// (CJBannersOff).
const CJMessages = (() => {
  // The cookies a request to the page carries, from the tab's store (store '0'
  // without a tab) and every partition, classified by the page's host. Without their
  // values: the popup never shows one.
  async function pageCookies(url, tabId) {
    const host = CookieJarSite.hostOf(url);
    if (!host) return [];
    try {
      const storeId = await CJCookies.storeIdFor(tabId);
      const cookies = await chrome.cookies.getAll({ url, storeId, partitionKey: {} });
      return cookies.map(({ value: _value, ...cookie }) => ({
        ...cookie, classification: CookieClassifier.classifyCookie(cookie, host),
      }));
    } catch (_) {
      return [];
    }
  }

  // The tab's record, read behind every change already queued on the writer. Never from
  // inside a writer task.
  const recordOf = (tabId) => CJState.writer.run(() => CJTabs.getTab(tabId));

  // Whether the page in the record's top document has reported (content.js or the
  // engine): the record holds a doc for it.
  const reported = (record) => Boolean(record && record.topDocumentId && record.docs[record.topDocumentId]);

  // How long a page has to answer the probe, as CJLifecycle's own gives it.
  const PROBE_TIMEOUT_MS = 500;

  // Whether Chrome lets a script run in the tab's page: 'ok', 'refused', or 'busy' when
  // the page has not answered within PROBE_TIMEOUT_MS (it is there, but busy).
  async function probe(tabId) {
    const answered = (async () => {
      try {
        await chrome.scripting.executeScript({ target: { tabId }, func: () => 1 });
        return 'ok';
      } catch (_) {
        return 'refused';
      }
    })();
    let timer;
    const busy = new Promise((resolve) => { timer = setTimeout(() => resolve('busy'), PROBE_TIMEOUT_MS); });
    try {
      return await Promise.race([answered, busy]);
    } finally {
      clearTimeout(timer);
    }
  }

  // The policy's decision for the tab's page, with the page it was made for (page {url,
  // incognito}), as CJPolicy.forTab gives them. url and incognito: the tab's, as Chrome
  // reports them. A web page that has not reported is probed first: when Chrome refuses
  // the probe, Cookie Jar has no access to the page, the tab's; else (a busy page too)
  // content.js goes in again (CJLifecycle.reinjectTab, which flags the tab and does not
  // wait for the injection), and the tab stands down (tab-unknown) until content.js
  // reports. So the decision comes within about a second, however busy the page. A
  // sign-in provider's page is never probed: Cookie Jar's scripts stay out of it.
  async function decisionFor(tabId, url, incognito) {
    const web = /^https?:\/\//i.test(url || '') && !CookieJarSigninList.isProviderHost(CookieJarSite.hostOf(url));
    if (web && !reported(await recordOf(tabId))) {
      if (await probe(tabId) === 'refused') {
        return { ...CookieJarPolicy.decide({ url, topUrl: url, now: CJState.now(), access: 'none' }), page: { url, incognito } };
      }
      await CJLifecycle.reinjectTab(tabId);
    }
    return CJPolicy.forTab(tabId);
  }

  // Whether the tab's page is a sign-in page by its shape alone, as the policy's
  // structural signin-page reason is (CJHolds.structuralSignin), for the page the status
  // is about (CJPolicy.pageUrlOf).
  async function structuralPage(tabId) {
    let tab;
    try { tab = await chrome.tabs.get(tabId); } catch (_) { return false; } // gone
    return CJHolds.structuralSignin(CJPolicy.pageUrlOf(await recordOf(tabId), tab));
  }

  // Why a banner was left alone, in the order spec 5.9 names them.
  const LEFT_ALONE = ['typing', 'paused', 'snoozed', 'holding'];

  // The notes under the status line: each reason a banner on the page was left alone
  // for; that Cookie Jar answered the site's banner, with its platform and date and
  // "Choose again on this site", while the site's banners are not the person's
  // (CJBannersOff.answered, for the store of the tab's context); while they are
  // (bannersOff), where to answer the banner when it does not come back; while the site is
  // paused, the other sites the tab's frames show now (CJTabs.showingSites, read without
  // writing), which the pause holds too; and in incognito, that Cookie Jar's restart reset
  // the session's pauses.
  async function notesFor(tabId, site, incognito, paused, bannersOff) {
    const [record, meta, showing, answered] = await Promise.all([
      recordOf(tabId), CJState.get('session', 'meta', null), paused ? CJTabs.showingSites(tabId) : null,
      bannersOff ? null : CJBannersOff.answered(site, incognito),
    ]);
    const docs = Object.values((record && record.docs) || {});
    const notes = LEFT_ALONE.filter((why) => docs.some((doc) => doc.leftAlone === why)).map((why) => ({ kind: 'left-alone', why }));
    if (answered) notes.push({ kind: 'answered', at: answered.at, platform: answered.platform, action: 'choose-again' });
    if (bannersOff) notes.push({ kind: 'no-banner-back' });
    const top = (record && record.topSite) || site;
    const others = (showing || []).filter((frameSite) => frameSite !== top);
    if (others.length) notes.push({ kind: 'also-holding', sites: others });
    if (incognito && meta && meta.incognitoReset) notes.push({ kind: 'incognito-reset' });
    return notes;
  }

  // PC14: whether each automatic reason of the decision counts as shown to this popup
  // session, as a Map from reason to boolean; Keep paused is offered only while it does not.
  // session is the popup session's token: when the popup opened, by its clock. A pause not
  // shown yet is stamped now (CJBreakage.markShown, which stamps shownAt once), before the
  // reply goes. The session that first showed it, whose token is at or before the stamp, is
  // offered Keep paused for as long as it lasts: its later replies too, and a reply that a
  // later render of it superseded (task-16-round-1-findings I1). A later session, or a
  // reply with no token, is not (task-16-additions item 2). A stamp that cannot be written
  // is logged and leaves the pause unshown: this reply offers Keep paused, and the next one
  // stamps it. A reason's pause is the site's record of that reason, of either kind.
  async function shownOf(reasons, site, incognito, session) {
    const shown = new Map();
    const autos = reasons.filter((r) => CJBreakage.AUTO_REASONS.has(r.reason));
    if (!autos.length || !site) return shown;
    const kinds = (await CJBreakage.autoPauses(incognito))[site] || {};
    const token = Number.isFinite(session) ? session : null;
    for (const { reason } of autos) {
      const [kind, pause] = Object.entries(kinds).find(([, p]) => p.reason === reason) || [];
      const shownAt = pause && typeof pause.shownAt === 'number' ? pause.shownAt : null;
      if (shownAt !== null) {
        shown.set(reason, token === null || token > shownAt);
        continue;
      }
      shown.set(reason, false);
      if (!kind) continue;
      try {
        await CJBreakage.markShown(site, incognito, kind);
      } catch (e) {
        console.warn('Cookie Jar: could not record that an automatic pause was shown', e);
      }
    }
    return shown;
  }

  // Chrome's split view (spec 5.8): the tabs side by side in one window share a
  // splitViewId; a tab in none has SPLIT_VIEW_ID_NONE, -1, as every tab of a Chrome
  // without split view has. {tabs: [{tabId, site}]}, the panes left to right, when another
  // tab of the tab's window shares its splitViewId; else null. A pane's site is the one
  // its own status names and PAUSE_SITE pauses for it (CJPolicy.pageUrlOf).
  const SPLIT_VIEW_ID_NONE = -1;
  async function splitOf(tab) {
    if (!tab || !Number.isInteger(tab.splitViewId) || tab.splitViewId === SPLIT_VIEW_ID_NONE) return null;
    let tabs;
    try { tabs = await chrome.tabs.query({ windowId: tab.windowId }); } catch (_) { return null; }
    const panes = tabs.filter((t) => t.splitViewId === tab.splitViewId).sort((a, b) => a.index - b.index);
    if (panes.length < 2) return null;
    const records = await Promise.all(panes.map((t) => recordOf(t.id)));
    return { tabs: panes.map((t, i) => ({ tabId: t.id, site: CookieJarSite.siteOf(CJPolicy.pageUrlOf(records[i], t)) })) };
  }

  // GET_SITE_STATUS: the popup's view of the tab. url is the tab's as Chrome reports it;
  // site and incognito are the page's the decision was made for (on Chrome's error page,
  // the last page the tab committed), so the status names the site its reasons are about
  // and the popup's actions act on it (task-16-additions item 9). mode and reasons are the
  // decision's, with shown on each automatic reason; actions the decision's, but Keep
  // paused only while its pause does not count as shown to the popup session (shownOf;
  // session: its token). split: the panes of the tab's split view, or null.
  async function siteStatus(tabId, session) {
    let tab = null;
    try { tab = await chrome.tabs.get(tabId); } catch (_) { /* gone */ }
    const url = (tab && tab.url) || null;
    const { mode, reasons, actions, page } = await decisionFor(tabId, url, Boolean(tab && tab.incognito));
    const site = CookieJarSite.siteOf(page.url);
    const { incognito } = page;
    const paused = reasons.some((r) => r.reason === 'paused-by-you');
    const bannersOff = reasons.some((r) => r.reason === 'site-banners-off-by-you');
    const [shown, notes, split] = await Promise.all([
      shownOf(reasons, site, incognito, session), notesFor(tabId, site, incognito, paused, bannersOff), splitOf(tab),
    ]);
    return {
      site,
      url,
      incognito,
      mode,
      reasons: reasons.map((r) => (shown.has(r.reason) ? { ...r, shown: shown.get(r.reason) } : r)),
      actions: actions.filter((a) => !(a.action === 'keep-paused' && shown.get(a.reason) === true)),
      notes,
      paused,
      split,
    };
  }

  // Whether a message comes from one of Cookie Jar's own pages (the popup, Options, the
  // full page): their sender.url is the extension's. A content script's is its page's.
  const fromExtensionPage = (sender) => typeof (sender && sender.url) === 'string' && sender.url.startsWith(chrome.runtime.getURL(''));

  // Turn back on, for the person's banners-off on a site (CJBannersOff.turnBackOn): from the
  // popup, for the site its tab's status names (CJPolicy.pageUrlOf), in the tab's context;
  // from the full page, for {site, incognito} (PC25). {ok: false} for a tab that is gone or
  // shows no site.
  async function bannersBackOn(msg) {
    if (!Number.isInteger(msg.tabId)) return CJBannersOff.turnBackOn(msg.site, Boolean(msg.incognito));
    let tab;
    try { tab = await chrome.tabs.get(msg.tabId); } catch (_) { return { ok: false }; } // gone
    const site = CookieJarSite.siteOf(CJPolicy.pageUrlOf(await recordOf(msg.tabId), tab));
    return site ? CJBannersOff.turnBackOn(site, Boolean(tab.incognito)) : { ok: false };
  }

  // The live sessions of the context's open tabs (CJLive.forTab), by the site each tab's
  // status names (CJPolicy.pageUrlOf), as the policy holds them: Map site -> until, null
  // while the call is on. A site live in several tabs holds until the last of them ends.
  async function liveHolds(incognito) {
    let tabs = [];
    try { tabs = (await chrome.tabs.query({})).filter((tab) => Boolean(tab.incognito) === incognito); } catch (_) { /* none to read */ }
    const live = await Promise.all(tabs.map(async (tab) => (await CJLive.forTab(tab.id)).live));
    const holds = new Map();
    for (const [i, tab] of tabs.entries()) {
      if (!live[i]) continue;
      const site = CookieJarSite.siteOf(CJPolicy.pageUrlOf(await recordOf(tab.id), tab));
      if (!site) continue;
      const until = typeof live[i].until === 'number' ? live[i].until : null;
      if (!holds.has(site)) holds.set(site, until);
      else if (holds.get(site) !== null) holds.set(site, until === null ? null : Math.max(holds.get(site), until));
    }
    return holds;
  }

  // GET_PAUSES {detail} (the full page's "Paused sites": F4, G1): one entry per site Cookie
  // Jar treats differently in the caller's context, sorted by site, {site, you, synced,
  // bannersOff, bannersSynced, auto: [{kind, reason, until, repeat}], holds: [{kind: 'signin'
  // | 'live', until}], names?}. you: the person's pause (synced: false while it is kept on this
  // device only, sync being full); auto: the automatic pauses that hold (CJBreakage.list);
  // holds: the sign-in holds and live sessions that hold now, as the policy holds them (not
  // while "Not signing in?" or "Not in a call?" suppresses them; a live session's until is
  // null while the call is on); bannersOff: the person's banners-off (bannersSynced as
  // synced); names: the cookie names kept for a report, only for a site marked "breaks
  // repeatedly". An incognito context's records reach only an incognito caller; a regular
  // choice that holds in incognito is listed there as it holds (D-19). The pauses are read
  // behind every change queued on the writer (CJPauses.list), the rest then.
  async function pauseDetail(incognito) {
    const pauses = await CJPauses.list(incognito);
    const [auto, holding, bannersOff, bannersUnsynced, live] = await Promise.all([
      CJBreakage.list(incognito), CJHolds.current(incognito), CJBannersOff.sites(incognito), CJBannersOff.unsynced(), liveHolds(incognito),
    ]);
    const now = CJState.now();
    const entries = new Map();
    const entry = (site) => {
      if (!entries.has(site)) entries.set(site, { site, you: false, synced: true, bannersOff: false, bannersSynced: true, auto: [], holds: [] });
      return entries.get(site);
    };
    const unsynced = new Set(pauses.unsynced.map((site) => CookieJarSite.siteOf(site)));
    for (const site of pauses.sites) Object.assign(entry(site), { you: true, synced: !unsynced.has(site) });
    for (const [site, { auto: kinds, names }] of Object.entries(auto)) Object.assign(entry(site), { auto: kinds }, names ? { names } : {});
    const suppressed = (site, kind) => {
      const by = (holding.suppress || {})[site];
      return typeof (by && by[kind]) === 'number' && by[kind] > now;
    };
    for (const [site, hold] of Object.entries(holding.holds || {})) {
      if (hold && typeof hold.until === 'number' && hold.until > now && !suppressed(site, 'signin')) entry(site).holds.push({ kind: 'signin', until: hold.until });
    }
    for (const [site, until] of live) if (!suppressed(site, 'live')) entry(site).holds.push({ kind: 'live', until });
    const offUnsynced = new Set(bannersUnsynced);
    for (const site of bannersOff) Object.assign(entry(site), { bannersOff: true, bannersSynced: !offUnsynced.has(site) });
    return { sites: [...entries.values()].sort((a, b) => (a.site < b.site ? -1 : Number(a.site > b.site))) };
  }

  // What "Forget Cookie Jar's history" removes, by area (D-22): the statistics, the tabs'
  // diagnostics and the report draft, the automatic pauses and breakage records with the
  // tabs' windows and the stores' last 2 minutes, and the answered-banner records, of both
  // stores. Its reply names what it keeps: the person's pauses, rules and banners-off sites,
  // with the preferences and the lists kept while sync was full. The visits, holds, live
  // sessions, snooze and tab records, which are about the tabs open now, stay too.
  const FORGOTTEN = {
    local: ['stats', 'autoPauses', 'breakage', 'answered'],
    session: ['incognitoStats', 'diagnostics', 'reportDraft', 'incognitoAutoPauses', 'incognitoBreakage', 'breakageTabs', 'breakageRecent',
      'incognitoAnswered'],
  };
  const KEPT = ['pauses', 'rules', 'banners-off'];

  // FORGET_HISTORY (spec 5.9, D-22, story H10), one writer task, so no change is under way
  // meanwhile (task-22-additions item 4). In it, each module that holds some of it in memory
  // forgets it first and drops the writes it had waiting, so none comes back after (CJStats,
  // CJBreakage, CJReport; CJBannersOff holds none): each queues nothing on the writer. Then
  // every key goes from storage, with direct calls, never CJState.update, which would wait
  // for this task. Once the task is done, the open tabs' trip marks come off
  // (CJTabs.unmarkTrips, which queues on the writer). {ok: true, kept}, or {ok: false, kept}
  // when a removal failed.
  async function forgetHistory() {
    try {
      await CJState.writer.run(async () => {
        await Promise.all([CJStats.clear(), CJBreakage.clear(), CJReport.clear(), CJBannersOff.clear()]);
        await Promise.all([chrome.storage.local.remove(FORGOTTEN.local), chrome.storage.session.remove(FORGOTTEN.session)]);
      });
    } catch (e) {
      console.warn("Cookie Jar: could not forget Cookie Jar's history", e);
      return { ok: false, kept: [...KEPT] };
    }
    await CJTabs.unmarkTrips();
    return { ok: true, kept: [...KEPT] };
  }

  // type -> async (msg, sender) => the reply. Only Cookie Jar's own pages reach them (handle).
  const HANDLERS = {
    GET_COOKIES: async (msg) => ({ cookies: await pageCookies(msg.url, msg.tabId) }),
    // site: the tab's site (eTLD+1), or null; the popup needs no site code of its own.
    GET_TAB: async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      return { tab: tab || null, site: tab ? CookieJarSite.siteOf(tab.url) : null };
    },
    // The page's cookies queued for deletion as a set cookie is (CJCookies), from the
    // tab's store.
    APPLY_PREFS: async (msg) => {
      await CJCookies.applyPreferences(msg.url, msg.tabId);
      return { ok: true };
    },
    GET_TAB_BLOCKED_COUNT: async (msg) => ({ count: CJTabs.blockedCount(msg.tabId) }),
    GET_SITE_STATUS: (msg) => siteStatus(msg.tabId, msg.session),
    // The popup's "Reload this tab" (tab-unknown, needs-reload) and "Reload page":
    // {ok: false} when the tab cannot be reloaded (gone), or none is named:
    // chrome.tabs.reload() with no id reloads the window's active tab, which the person
    // did not choose.
    RELOAD_TAB: async (msg) => {
      if (!Number.isInteger(msg.tabId)) return { ok: false };
      try {
        await chrome.tabs.reload(msg.tabId);
        return { ok: true };
      } catch (_) {
        return { ok: false };
      }
    },
    // A pause or resume is one writer task, queued as the message arrives (nothing is
    // awaited first), so a resume sent right after a pause, unawaited, ends resumed. A
    // resume ends the site's automatic pauses too, both kinds (CJBreakage), queued with it.
    PAUSE_SITE: (msg) => CJPauses.pause(msg.tabId),
    RESUME_SITE: async (msg) => {
      const incognito = Boolean(msg.incognito);
      await Promise.all([CJPauses.resume(msg.site, incognito), CJBreakage.clearSite(msg.site, incognito)]);
      return { ok: true };
    },
    // The popup's "Turn back on" for an automatic pause of the tab's site (the pause of
    // that reason's kind ends, and the rule that made it cools down: CJBreakage), and for
    // the person's banners-off on a site (bannersBackOn, the full page's too); its "Not
    // signing in?" for a sign-in hold, or for a sign-in page known by its shape alone
    // (structural): Cookie Jar handles the tab's site again (CJHolds; never on a listed
    // provider's page). Its "Not in a call?" and "Turn back on now" for a live session and
    // presenting (CJLive). {ok: false} for any other reason.
    TURN_BACK_ON: async (msg) => {
      if (msg.reason === 'site-banners-off-by-you') return bannersBackOn(msg);
      if (CJBreakage.AUTO_REASONS.has(msg.reason)) {
        await CJBreakage.turnBackOn(msg.tabId, msg.reason);
        return { ok: true };
      }
      if (msg.reason === 'signin-hold' || (msg.reason === 'signin-page' && await structuralPage(msg.tabId))) {
        return CJHolds.turnBackOn(msg.tabId, 'signin');
      }
      if (msg.reason === 'live-session' || msg.reason === 'presenting') return CJLive.turnBackOn(msg.tabId, msg.reason);
      return { ok: false };
    },
    // The popup's "Clear this site's cookies and reload" (clear-and-reload, PC13), the one
    // message that signs the person out: every cookie of the tab's site goes, in the tab's
    // store, and the tab reloads; the pause stays (CJBreakage.reset). It acts only on a tab
    // whose decision offers clear-and-reload (an automatic pause for a redirect loop): else
    // {ok: false}, and nothing is deleted (task-16-additions item 8). {ok: false} too when no
    // tab is named, or it is gone or not on a web page.
    RESET_SITE: async (msg) => {
      if (!Number.isInteger(msg.tabId)) return { ok: false };
      const { actions } = await CJPolicy.forTab(msg.tabId);
      if (!actions.some((a) => a.action === 'clear-and-reload')) return { ok: false };
      return CJBreakage.reset(msg.tabId);
    },
    // The popup's "Choose again on this site" (D-28, story E5), and only ever that: the
    // site's banners are left to the person, and its consent cookies go, in the tab's store
    // (CJBannersOff), only for the site the tab shows (PC25): else {ok: false}, and nothing is
    // deleted or written. {ok: false} too when no tab is named, or it is gone or not on a web page.
    CHOOSE_AGAIN: async (msg) => {
      if (!Number.isInteger(msg.tabId) || typeof msg.site !== 'string') return { ok: false };
      return CJBannersOff.chooseAgain(msg.tabId, msg.site);
    },
    // The broken-site report (CJReport; spec 5.10): a tab's diagnostics name the cookies
    // deleted there, and the draft may name its site (task-21-additions item 5).
    // BUILD_REPORT {tabId, includeSite, includeNames, whatHappened}: the preview, {text,
    // fields, site, isPublic}; nothing is opened or sent. null when no tab is named.
    BUILD_REPORT: (msg) => (Number.isInteger(msg.tabId) ? CJReport.build(msg.tabId, msg) : null),
    // OPEN_REPORT {tabId, route: 'github' | 'private', fields}, after the person's confirming
    // click: the issue form, or the full page's contact form with the draft.
    OPEN_REPORT: (msg) => (Number.isInteger(msg.tabId) ? CJReport.open(msg.tabId, msg.route, msg.fields) : { ok: false }),
    // OPEN_FULL_PAGE {tabId, panel: 'site' | 'automation'}: the full page, placed where
    // report tabs open; 'site' (with a tab) opens Home's This site (?panel=site),
    // 'automation' Settings > Automation (#settings/automation, the popup's note). Any other
    // panel opens Home.
    OPEN_FULL_PAGE: (msg) => CJReport.openFullPage(Number.isInteger(msg.tabId) ? msg.tabId : null, ['site', 'automation'].includes(msg.panel) ? msg.panel : null),
    // TAKE_REPORT_DRAFT: the full page's contact form takes the draft, {text}, once.
    TAKE_REPORT_DRAFT: () => CJReport.takeDraft(),
    // GET_PAUSES {incognito}: the sites paused in that context, {sites, unsynced}. With
    // detail: true, the full page's list of every pause, hold and banners-off site there
    // (pauseDetail).
    GET_PAUSES: (msg) => (msg.detail === true ? pauseDetail(Boolean(msg.incognito)) : CJPauses.list(Boolean(msg.incognito))),
    // FORGET_HISTORY: "Forget Cookie Jar's history" (forgetHistory).
    FORGET_HISTORY: () => forgetHistory(),
    // {ok: true}, or {ok: false, error} for a replace without a list of sites.
    IMPORT_PAUSES: (msg) => CJPauses.importSites(msg.sites, msg.mode),
    // The snooze, one record for every tab of the profile, from any window, incognito
    // too (CJSnooze). Like a pause, each is queued on the writer as the message arrives.
    // SNOOZE {until}: {ok: true, until}, or {ok: false} for an end outside the window.
    SNOOZE: (msg) => CJSnooze.snooze(msg.until),
    UNSNOOZE: () => CJSnooze.unsnooze(),
  };

  // The types answered here. Any other message (CONTENT_READY, PAGE_EVENT, ...) gets no reply.
  const TYPES = new Set(Object.keys(HANDLERS));

  // Resolves with the reply to msg; undefined when its type is not answered here, or when it
  // does not come from one of Cookie Jar's own pages. These messages reveal what the person
  // browses (any tab's status, cookies and URL, incognito too) or change their records, so
  // only the extension's pages may send them: content.js sends none of these types, and the
  // engine's messages go to CJEngine, so a content script sending one is a page whose
  // renderer is not to be trusted, and it gets no reply and changes nothing.
  async function handle(msg, sender) {
    if (!TYPES.has(msg && msg.type) || !fromExtensionPage(sender)) return undefined;
    return HANDLERS[msg.type](msg, sender);
  }

  return { TYPES, handle };
})();
