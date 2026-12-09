'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// The worker's start, and what an update or reload of the extension leaves in open
// tabs. chrome.storage.session is lost on any reload of the extension, and Chrome does
// not inject content scripts into tabs that were open before it: a start that finds no
// session `meta` injects content.js (after utils/page-check.js, utils/login-signals.js and
// utils/live-detect.js, as the manifest does, and into the frames the manifest reaches)
// into every open web tab whose page does not run this instance's content.js already,
// which stands down (unknown) until its content.js reports (CONTENT_READY). Where
// 1.1.2's hiding remains, only a reload clears it: the tab stands down (needsReload),
// and its badge shows '!'. These flags are about the page the tab shows when they are
// set, never a later one. Discarded tabs are left as they are: nothing runs in them,
// and their next load commits as any page does. Cookie Jar takes out its own leftover
// style elements, never the site's styles.
const CJLifecycle = (() => {
  // How long a page has to answer the probe (runsContent); a busy page then counts as
  // one that did not answer.
  const PROBE_TIMEOUT_MS = 500;
  // How long an install waits before the welcome page: settings synced from another
  // device arrive within it, and then this is no first install.
  const WELCOME_DELAY_MS = 5000;
  // The window states that hold the welcome page back: fullscreen, and ChromeOS's locked
  // fullscreen, which exam and quiz apps use.
  const FULLSCREEN_STATES = new Set(['fullscreen', 'locked-fullscreen']);
  // The page scripts, in the manifest's order.
  const CONTENT_FILES = ['utils/page-check.js', 'utils/login-signals.js', 'utils/live-detect.js', 'content.js'];
  // The frames the manifest's match_about_blank reaches through their parent frame.
  const ABOUT_FRAME = /^about:(blank|srcdoc)([?#]|$)/i;

  // A page Cookie Jar runs in: http(s), and not a sign-in provider's.
  const runsIn = (url) => /^https?:\/\//i.test(url || '') && !CookieJarSigninList.isProviderHost(CookieJarSite.hostOf(url));

  // Whether an incognito window is open. Rejects when the windows cannot be read.
  async function incognitoOpen() {
    return (await chrome.windows.getAll()).some((win) => win.incognito);
  }

  // Runs in each frame, in content.js's isolated world, after content.js: takes out
  // the engine's prehide style (an engine the update left behind cannot), and the
  // <style> elements 1.1.2 added, found by content.js as it finds its legacyTraces.
  function removeLeftStyles() {
    for (const style of document.querySelectorAll('style#autoconsent-prehide')) style.remove();
    const legacyStyles = globalThis.__cookieJarLegacyStyles;
    if (typeof legacyStyles === 'function') for (const style of legacyStyles()) style.remove();
  }

  // The documents of the tab's frames that the manifest's content scripts reach: frames
  // whose URL Cookie Jar runs in (never a sign-in provider's, which exclude_matches keeps
  // out), and about:blank and about:srcdoc frames whose first ancestor that is not one of
  // them is such a frame (match_about_blank, PC30). null when the frames cannot be read.
  async function documentsOf(tabId) {
    let frames;
    try { frames = await chrome.webNavigation.getAllFrames({ tabId }); } catch (_) { return null; }
    if (!frames) return null;
    const byId = new Map(frames.map((frame) => [frame.frameId, frame]));
    const reached = (frame) => {
      let at = frame;
      for (let steps = 0; at && ABOUT_FRAME.test(at.url || '') && steps < frames.length; steps++) at = byId.get(at.parentFrameId);
      return Boolean(at) && runsIn(at.url);
    };
    return frames.filter((frame) => frame.documentId && reached(frame)).map((frame) => frame.documentId);
  }

  // The page scripts into the frames the manifest reaches (documentsOf), then the cleanup
  // where they went. A frame that cannot be scripted is no error, but a document gone since
  // the frames were read fails the whole call: the frames are read again, and the scripts
  // tried once more. When no frame can take them (the frames cannot be read, or none is one
  // Cookie Jar runs in), or Chrome refuses the tab both times (the Chrome Web Store, an
  // https error page), no CONTENT_READY can come, so the tab is not left unknown about its
  // page (CJTabs.dropUnknown).
  async function inject(tabId, page) {
    for (let tries = 0; tries < 2; tries++) {
      const documentIds = await documentsOf(tabId);
      if (!documentIds || !documentIds.length) break;
      const target = { tabId, documentIds };
      try {
        await chrome.scripting.executeScript({ target, files: CONTENT_FILES });
      } catch (_) {
        continue;
      }
      try { await chrome.scripting.executeScript({ target, func: removeLeftStyles }); } catch (_) { /* not scriptable */ }
      return;
    }
    await CJTabs.dropUnknown(tabId, page ? page.documentId : null);
  }

  // The page in the tab's main frame (frame 0): {documentId, url, incognito}, or null
  // when Chrome cannot say.
  async function pageOf(tab) {
    try {
      const main = ((await chrome.webNavigation.getAllFrames({ tabId: tab.id })) || []).find((f) => f.frameId === 0);
      return main && main.documentId ? { documentId: main.documentId, url: main.url, incognito: Boolean(tab.incognito) } : null;
    } catch (_) {
      return null;
    }
  }

  // Whether the document runs this instance's content.js already: its flag is set in
  // this extension's isolated world, the one executeScript uses by default, which a
  // reloaded or updated extension gets fresh. False when the document cannot be asked
  // or does not answer in time.
  async function runsContent(tabId, documentId) {
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve(false), PROBE_TIMEOUT_MS); });
    const answer = (async () => {
      const [frame] = await chrome.scripting.executeScript({
        target: { tabId, documentIds: [documentId] },
        injectImmediately: true,
        func: () => globalThis.__cookieJarContentV2 === true,
      });
      return Boolean(frame && frame.result === true);
    })().catch(() => false);
    try {
      return await Promise.race([answer, late]);
    } finally {
      clearTimeout(timer);
    }
  }

  // The page to flag in a tab Cookie Jar runs in ({page}, page as pageOf reads it), or
  // null: a discarded tab, a page Cookie Jar does not run in, or one that runs this
  // instance's content.js already (it was loaded after this instance started).
  async function pageToFlag(tab) {
    if (tab.discarded || !runsIn(tab.url)) return null;
    const page = await pageOf(tab);
    return page && await runsContent(tab.id, page.documentId) ? null : { page };
  }

  // Each of the tabs whose page Cookie Jar runs in is unknown until its content.js
  // reports, then gets the page scripts and the cleanup; a page that runs this
  // instance's content.js already is left as it is. The tabs are probed at once, and
  // flagged in one writer task (CJTabs.flagPages), about the page each shows now.
  // Resolves once they are flagged: the injections go on behind, so a page that is busy
  // or frozen holds up nothing but its probe. Errors are swallowed.
  async function reinject(tabs) {
    const found = await Promise.all(tabs.map(async (tab) => {
      try {
        const flag = await pageToFlag(tab);
        return flag && { tabId: tab.id, page: flag.page, flags: { unknown: true } };
      } catch (_) {
        return null;
      }
    }));
    const entries = found.filter(Boolean);
    let flagged = [];
    try {
      if (entries.length) flagged = await CJTabs.flagPages(entries);
    } catch (_) {
      return;
    }
    for (const { tabId, page } of entries) if (flagged.includes(tabId)) inject(tabId, page);
  }

  async function reinjectTab(tabId) {
    let tab;
    try { tab = await chrome.tabs.get(tabId); } catch (_) { return; } // gone
    await reinject([tab]);
  }

  async function reinjectAll() {
    let tabs = [];
    try { tabs = await chrome.tabs.query({}); } catch (_) { /* none to read */ }
    await reinject(tabs);
  }

  // The settings an older install kept in local storage, which live in sync now.
  const LEGACY_LOCAL_KEYS = ['preferences', 'customRules'];

  // At the start, each setting an older install kept in local storage is copied to sync,
  // once, unless sync holds it already: the copy reads sync again inside the writer
  // (CJState.update), so a value stored meanwhile stays (finding M5). The readers
  // (CJPolicy.readSetting) only read. A copy that fails (sync is full) is logged, and the
  // readers keep reading the local copy (R58). Never rejects.
  async function copyLegacyLocal() {
    for (const key of LEGACY_LOCAL_KEYS) {
      try {
        const local = await CJState.get('local', key, undefined);
        if (local === undefined || local === null) continue;
        await CJState.update('sync', key, (synced) => synced ?? local);
      } catch (e) {
        console.warn('Cookie Jar: could not copy the settings to sync', key, e);
      }
    }
  }

  // 1.1.2's per-site cookie rules, keyed by hostname, keyed by site instead
  // (CookieJarRules.migrateCustomRules); written to sync only when that changes them.
  // Read through the one reader (CJCookies.getCustomRules). A failed write (sync is
  // full) is logged and leaves them as they were. Never rejects.
  async function migrateCustomRules() {
    try {
      await CJState.writer.run(async () => {
        const { rules, changed } = CookieJarRules.migrateCustomRules(await CJCookies.getCustomRules());
        if (changed) await chrome.storage.sync.set({ customRules: rules });
      });
    } catch (e) {
      console.warn('Cookie Jar: could not migrate the per-site rules', e);
    }
  }

  // The startup work every listener waits for (CJState.ready): the settings an older
  // install kept in local storage are copied to sync (copyLegacyLocal), 1.1.2's paused
  // hostnames merge into pausedSites, its per-site rules are keyed by site, and a key the
  // popup no longer needs goes. The automatic pauses that have expired with no tab relying on
  // them end, and old breakage records go (CJBreakage.sweep). 1.1.2's blockedLog becomes stats
  // once, and the stats roll over to the day (CJStats.migrate). The open tabs' visits are
  // read; a session without them begins them now, and sweeps the analytics IDs of the sites
  // no tab is on, behind (CJVisits.sweepAtStart). A start without session
  // `meta` comes after a reload of the extension or of the browser: it notes whether an
  // incognito window is open (its pauses were lost), and re-injects content.js into the
  // open tabs. Never rejects: a step that fails is logged, and the listeners run.
  async function start() {
    try {
      await copyLegacyLocal();
      await CJPauses.migrate();
      await migrateCustomRules();
      await CJState.writer.run(() => chrome.storage.local.remove('_originTabUrl'));
      await CJBreakage.sweep();
      await CJStats.migrate();
      await CJVisits.sweepAtStart();
      const fresh = await CJState.writer.run(async () => {
        if (await CJState.get('session', 'meta', null)) return false;
        const incognitoReset = await incognitoOpen().catch(() => false);
        await chrome.storage.session.set({ meta: { startedAt: CJState.now(), incognitoReset } });
        return true;
      });
      if (fresh) await reinjectAll();
    } catch (e) {
      console.warn('Cookie Jar: startup work failed', e);
    }
  }

  // content.js's CONTENT_READY from the sender's document, with whether it found 1.1.2's
  // traces (CJTabs.recordContentReady). A sender without a documentId changes nothing.
  async function onContentReady(sender, { legacyTraces } = {}) {
    if (!sender || !sender.tab || !sender.documentId) return;
    const top = await CJTabs.isTopFrame(sender);
    await CJTabs.recordContentReady(sender, { top, url: sender.url, legacyTraces: legacyTraces === true });
  }

  // 1.1.2 added a stylesheet of its own (insertCSS, origin USER) to the open web pages
  // where its auto-reject was off: everywhere with auto-reject off, else on the
  // hostnames in its pausedDomains. The sheet outlives the update and leaves no element
  // content.js could find, so those tabs need a reload: the flag is about the page each
  // tab shows now, and all are flagged in one writer task (CJTabs.flagPages). A
  // discarded tab holds no sheet: its next load has none.
  async function markLegacySheets(prefs) {
    const paused = await CJPolicy.getPausedDomains();
    const hostname = (url) => { try { return new URL(url).hostname; } catch (_) { return null; } };
    let tabs = [];
    try { tabs = await chrome.tabs.query({}); } catch (_) { /* none to read */ }
    const marked = tabs.filter((tab) => !tab.discarded && runsIn(tab.url)
      && (prefs.autoConsent.enabled === false || paused.has(hostname(tab.url))));
    if (!marked.length) return;
    const entries = await Promise.all(marked.map(async (tab) => ({ tabId: tab.id, page: await pageOf(tab), flags: { needsReload: true, mark: '!' } })));
    const flagged = await CJTabs.flagPages(entries);
    await Promise.all(flagged.map((tabId) => CJTabs.refreshBadge(tabId)));
  }

  // The welcome page, on a true first install only: no settings have arrived through
  // sync (Cookie Jar's sync area holds no key at all, whichever settings another device
  // keeps there), the popup's first-open view has not been answered meanwhile, no
  // window is fullscreen or locked fullscreen, and no live session is known (CJLive:
  // the 5 s wait gives content.js, injected again at the first start, time to report a
  // call already under way). It opens in the background, and the first-open view is
  // then marked as seen; otherwise nothing opens, and that view welcomes the person.
  // Never rejects: a step that fails is logged, and the first-open view still welcomes.
  async function welcome() {
    try {
      const [synced, notices, windows] = await Promise.all([
        chrome.storage.sync.get(null),
        CJState.get('local', 'notices', null),
        chrome.windows.getAll(),
      ]);
      if (Object.keys(synced).length || (notices && notices.firstOpen)
        || windows.some((win) => FULLSCREEN_STATES.has(win.state)) || await CJLive.anyLive()) return;
      await chrome.tabs.create({ url: chrome.runtime.getURL('fullpage/fullpage.html'), active: false });
      await CJState.update('local', 'notices', (stored) => ({ ...stored, firstOpen: 'shown' }));
    } catch (e) {
      console.warn('Cookie Jar: could not open the welcome page', e);
    }
  }

  // The last version whose stylesheet (markLegacySheets) an update can leave in open tabs.
  const LEGACY_VERSION = [1, 1, 2];

  // Whether an update came from 1.1.2 or an earlier version, compared as numbers part
  // by part (1.10.0 is after 1.2.0). A version that cannot be read counts as one of
  // them: a reload asked for in vain costs less than a page left hidden.
  function fromLegacy(previousVersion) {
    const text = String(previousVersion === undefined ? '' : previousVersion);
    if (!/^\d+(\.\d+)*$/.test(text)) return true;
    const parts = text.split('.').map(Number);
    for (let i = 0; i < Math.max(parts.length, LEGACY_VERSION.length); i++) {
      const [part, legacy] = [parts[i] || 0, LEGACY_VERSION[i] || 0];
      if (part !== legacy) return part < legacy;
    }
    return true;
  }

  // runtime.onInstalled. An install writes nothing, and the welcome page may open 5 s
  // later. After an update from 1.1.2 or before, the tabs that hold 1.1.2's stylesheet
  // need a reload (versions after it add none): they are marked first. Then, in one
  // write, an update marks the popup's first-open view as seen, since the person has
  // used Cookie Jar before, and with auto-reject off it queues the popup's notice that
  // banners now stay visible (once each: a notice already there is kept). Each step is
  // done when the other fails: a failure is logged.
  async function onInstalled({ reason, previousVersion } = {}) {
    if (reason === 'install') {
      setTimeout(welcome, WELCOME_DELAY_MS);
      return;
    }
    if (reason !== 'update') return;
    const prefs = await CJPolicy.getPrefs();
    if (fromLegacy(previousVersion)) {
      try {
        await markLegacySheets(prefs);
      } catch (e) {
        console.warn("Cookie Jar: could not mark the tabs that hold 1.1.2's stylesheet", e);
      }
    }
    try {
      await CJState.update('local', 'notices', (notices) => {
        const next = { ...notices };
        if (!next.firstOpen) next.firstOpen = 'shown';
        if (prefs.autoConsent.enabled === false && !next.bannersVisible) next.bannersVisible = 'pending';
        return next;
      });
    } catch (e) {
      console.warn("Cookie Jar: could not store the update's notices", e);
    }
  }

  // windows.onRemoved. When no incognito window is left, the incognito session is
  // over: its pauses, resumes, automatic pauses and breakage records, its answered
  // records, banners-off choices and lifts (CJBannersOff), sign-in holds and suppressions go
  // (CJHolds.purgeIncognito), its tabs' live-session records too (CJLive.purgeIncognito),
  // so do the deletions, names and windows of its tabs that breakage keeps
  // (CJBreakage.purgeIncognito), its stats with the counts not yet written
  // (CJStats.purgeIncognito), its tabs' visits (CJVisits.purgeIncognito), a report draft made
  // from one of its tabs and its tabs' report diagnostics (CJReport.purgeIncognito), and the
  // note that a reload reset them. Never rejects.
  async function onWindowRemoved() {
    try {
      await CJState.writer.run(async () => {
        if (await incognitoOpen()) return;
        const { meta } = await chrome.storage.session.get('meta');
        if (meta && meta.incognitoReset) await chrome.storage.session.set({ meta: { ...meta, incognitoReset: false } });
        await chrome.storage.session.remove([
          'incognitoPauses', 'incognitoResumes', 'incognitoAutoPauses', 'incognitoBreakage', 'incognitoAnswered', 'incognitoBannersOff',
          'incognitoBannersOn', 'incognitoStats',
        ]);
        CJStats.purgeIncognito();
        await CJHolds.purgeIncognito();
        await CJLive.purgeIncognito();
        await CJBreakage.purgeIncognito();
        await CJVisits.purgeIncognito();
        await CJReport.purgeIncognito();
      });
    } catch (e) {
      console.warn('Cookie Jar: could not end the incognito session', e);
    }
  }

  return { start, copyLegacyLocal, reinjectTab, reinjectAll, onContentReady, onInstalled, onWindowRemoved };
})();
