'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// The worker's policy decisions: builds the CookieJarPolicy.decide input for a
// frame or a whole tab from storage, the tab record, the person's pauses (CJPauses)
// and banners-off sites (CJBannersOff), the snooze (CJSnooze), the sign-in holds
// (CJHolds), and the live-session and presenting holds (CJLive). forFrame and forTab
// read the record through the writer, so never call them from inside a writer task.
// Also the one home of the settings reader (readSetting) and the prefs reader, and of the
// 1.1.2 paused-hostname reader that the cookie code in background.js uses until it is
// replaced.
const CJPolicy = (() => {
  // A setting the person keeps in sync (preferences, customRules): sync's value; else an
  // older install's local copy, which CJLifecycle.copyLegacyLocal copies to sync once, at
  // the start. It only reads (finding M5). A sync read that fails falls back to the local
  // copy (R58), which is read only when sync gives nothing; undefined when neither holds
  // the setting or can be read.
  async function readSetting(key) {
    let synced;
    try {
      synced = await CJState.get('sync', key, undefined);
    } catch (_) { /* sync cannot be read: the local copy */ }
    if (synced !== undefined && synced !== null) return synced;
    try {
      return await CJState.get('local', key, undefined);
    } catch (_) {
      return undefined;
    }
  }

  // The preferences (readSetting), merged over the defaults: the defaults only when
  // neither sync nor local storage holds them or can be read.
  async function getPrefs() {
    return CookiePrefs.mergePrefs(await readSetting('preferences'));
  }

  // The hostnames paused in 1.1.2 (sync `pausedDomains`), as a Set.
  async function getPausedDomains() {
    try {
      const data = await chrome.storage.sync.get('pausedDomains');
      return new Set(data.pausedDomains || []);
    } catch {
      return new Set();
    }
  }

  // The tab record, read behind every change already queued on the writer, so a
  // decision for a page's frames sees the commit of that page (CJTabs.onTopCommit
  // queues it as the event arrives). Inside a writer task it would wait for itself.
  function recordOf(tabId) {
    return CJState.writer.run(() => CJTabs.getTab(tabId));
  }

  // The URL of the page a decision for the tab is made for when no engine message says
  // otherwise: the record's top page once a commit or a top-frame init has set topUrl,
  // else the tab's as Chrome reports it (tab may be null: not read yet, or gone); null
  // when neither is known. On Chrome's error page, which commits nothing, the last page
  // the tab committed. The status names its site, and the actions that take only a tab
  // act on it: PAUSE_SITE and "Not signing in?" (task-16-additions item 9). It reads
  // nothing, so it is safe inside a writer task.
  const pageUrlOf = (record, tab) => (record && record.topUrl) || (tab && tab.url) || null;

  // The tab's top page and whether the tab is incognito. Each field of hint wins
  // when given: an engine message's sender shows the page committed when it was
  // sent, which the record may not show yet (webNavigation.onCommitted can come
  // later). Then the record's, once a commit or a top-frame init has set topUrl
  // (incognito is set with it); then the tab's as Chrome reports it (pageUrlOf).
  async function topOf(tabId, hint) {
    const record = await recordOf(tabId);
    const known = Boolean(record && record.topUrl);
    let topUrl = hint.topUrl || pageUrlOf(record, null);
    let incognito = typeof hint.incognito === 'boolean' ? hint.incognito : (known ? Boolean(record.incognito) : undefined);
    if (!topUrl || incognito === undefined) {
      let tab = null;
      try { tab = await chrome.tabs.get(tabId); } catch (_) { /* tab gone */ }
      if (!topUrl) topUrl = pageUrlOf(record, tab);
      if (incognito === undefined) incognito = tab ? Boolean(tab.incognito) : Boolean(record && record.incognito);
    }
    return { record, topUrl, incognito };
  }

  // Whether the record's flags (unknown, needsReload) are about the page of the top
  // document hint.topDocumentId names. They are not when the record knows another top
  // document and has never seen this one: a new page whose commit is not in yet.
  function flagsApply(record, hint) {
    return !hint.topDocumentId || !record.topDocumentId || hint.topDocumentId === record.topDocumentId
      || (record.seenTopDocs || []).includes(hint.topDocumentId);
  }

  // Whether the hint's sender shows that this instance of the extension runs in the page
  // the flags are about. The vendored engine is never re-injected, so an engine message
  // from a main frame (hint.topDocumentId) comes from a document loaded under this
  // instance, where content.js runs too: `unknown`, set when the worker started, does
  // not hold it, when it is the record's top document or takes the top over as
  // recordInit does. needsReload still does.
  const vouches = (record, hint) => Boolean(hint.topDocumentId)
    && CJTabs.isOrTakesTop(record, hint.topDocumentId, Boolean(hint.prerender));

  // Every storage key inputFor reads, by area: a change to any of them can change a
  // decision (CJTabs.onStorageChanged retitles the tabs on one). preferences, in sync or
  // an older install's local, holds banners-off-by-you and local-site; pausedSites,
  // pausedDomains, unsyncedPauses and the incognito ones are the person's pauses
  // (CJPauses); bannersOffSites, unsyncedBannersOff and incognitoBannersOff the sites where
  // the person turned banner handling off, and incognitoBannersOn those of them turned back
  // on for the incognito session (CJBannersOff); autoPauses and incognitoAutoPauses
  // the automatic ones (CJBreakage); snoozeUntil the snooze (CJSnooze); tabs the tab
  // records (topOf); holds and holdSuppress the sign-in holds (CJHolds); live the
  // live-session and presenting holds (CJLive). A key inputFor comes to read is added
  // here, and nowhere else.
  const INPUT_KEYS = Object.freeze({
    sync: Object.freeze(['preferences', 'pausedSites', 'pausedDomains', 'bannersOffSites']),
    local: Object.freeze(['preferences', 'unsyncedPauses', 'autoPauses', 'snoozeUntil', 'unsyncedBannersOff']),
    session: Object.freeze(['tabs', 'incognitoPauses', 'incognitoResumes', 'incognitoAutoPauses', 'holds', 'holdSuppress', 'live',
      'incognitoBannersOff', 'incognitoBannersOn']),
  });

  // The decide input for a frame at url, or for the top page when url is undefined.
  // A tab with no known top page counts the frame as its own top. Reads the keys of
  // INPUT_KEYS.
  async function inputFor(tabId, url, hint = {}) {
    const [{ record, topUrl, incognito }, prefs] = await Promise.all([topOf(tabId, hint), getPrefs()]);
    // Read once the record is, behind every change queued on the writer: a pause, a
    // banners-off choice, a snooze or a hold queued before this decision counts. Incognito
    // pauses and banners-off choices count only for an incognito tab, and an incognito
    // tab's automatic pauses and sign-in holds are its session's own (CJBreakage, CJHolds).
    // The snooze is one record for every tab. A live session holds its own tab; presenting
    // holds every tab (CJLive).
    const [paused, bannersOffSites, autoPauses, snoozeUntil, holding, live] = await Promise.all([
      CJPauses.effective(incognito), CJBannersOff.sites(incognito), CJBreakage.autoPauses(incognito), CJSnooze.until(),
      CJHolds.current(incognito), CJLive.forTab(tabId),
    ]);
    const frameUrl = url === undefined ? topUrl : url;
    const top = topUrl || frameUrl;
    return {
      url: frameUrl,
      topUrl: top,
      incognito,
      now: CJState.now(),
      prefs,
      snoozeUntil,
      pausedSites: [...paused],
      bannersOffSites,
      autoPauses,
      holds: holding.holds,
      holdSuppress: holding.suppress,
      live: live.live,
      presenting: live.presenting,
      // A sign-in page by its shape alone, in the frame or its top page (CJHolds.structuralSignin).
      structuralSignin: CJHolds.structuralSignin(frameUrl) || CJHolds.structuralSignin(top),
      tab: record && flagsApply(record, hint)
        ? {
          unknown: Boolean(record.unknown) && !vouches(record, hint),
          needsReload: Boolean(record.needsReload),
          topCommittedAt: typeof record.topCommittedAt === 'number' ? record.topCommittedAt : null,
        }
        : null,
      access: 'ok',
    };
  }

  // hint, optional: {topUrl, incognito, topDocumentId, prerender} from an engine
  // message's sender (CJEngine); topDocumentId only when the sender is a top frame, and
  // prerender when its page is prerendering.
  async function forFrame(tabId, url, hint) {
    return CookieJarPolicy.decide(await inputFor(tabId, url, hint));
  }

  // The decision for the tab's top page, with the page it was made for: page {url,
  // incognito}, the record's top URL once a commit has set it, else the tab's, as topOf
  // finds them. On Chrome's error page, which commits nothing, that is the last page the
  // tab committed, not the failed URL the tab shows. The popup's status and the toolbar
  // title name page's site, so they name the site the reasons are about, and the actions
  // act on it (task-16-additions item 9).
  async function forTab(tabId) {
    const input = await inputFor(tabId);
    return { ...CookieJarPolicy.decide(input), page: { url: input.topUrl, incognito: input.incognito } };
  }

  // The holds that change nothing on the page (spec 5.3): a live session's and presenting.
  const LIVE_HOLDS = new Set(['live-session', 'presenting']);

  // Whether a decision's reasons are only live holds (task-12-additions item 1): at least
  // one reason sets the mode, and every reason that does is live-session or presenting. A
  // reason that sets no mode (cookies-off-by-you) does not count. Then an engine report
  // (CJEngine, R57's exception PC26) or a page back from the back/forward cache
  // (CJEngine.onRestore) keeps its engine styles, and the covered-page check still runs
  // (CJPageCheck, R4).
  function onlyLiveHolds(reasons) {
    const setting = (Array.isArray(reasons) ? reasons : []).filter((r) => r && CookieJarPolicy.setsMode(r.reason));
    return setting.length > 0 && setting.every((r) => LIVE_HOLDS.has(r.reason));
  }

  return { readSetting, getPrefs, getPausedDomains, forFrame, forTab, pageUrlOf, onlyLiveHolds, INPUT_KEYS };
})();
