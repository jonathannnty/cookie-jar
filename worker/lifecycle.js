'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// The worker's start, and what an update or reload of the extension leaves in open
// tabs. chrome.storage.session is lost on any reload of the extension, and Chrome does
// not inject content scripts into tabs that were open before it: a start that finds no
// session `meta` injects content.js into every open web tab whose page does not run
// this instance's content.js already, which stands down (unknown) until its content.js
// reports (CONTENT_READY). Where 1.1.2's hiding remains, only a reload clears it: the
// tab stands down (needsReload), and its badge shows '!'. These flags are about the
// page the tab shows when they are set, never a later one. Cookie Jar takes out its
// own leftover style elements, never the site's styles.
const CJLifecycle = (() => {
  // How long a page has to answer the probe (runsContent); a busy page then counts as
  // one that did not answer.
  const PROBE_TIMEOUT_MS = 500;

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

  // content.js into all the tab's frames, then the cleanup. A frame or tab that cannot
  // be scripted is no error.
  async function inject(tabId) {
    const target = { tabId, allFrames: true };
    try { await chrome.scripting.executeScript({ target, files: ['content.js'] }); } catch (_) { /* not scriptable */ }
    try { await chrome.scripting.executeScript({ target, func: removeLeftStyles }); } catch (_) { /* not scriptable */ }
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

  // A tab whose page Cookie Jar runs in is unknown until its content.js reports, then
  // gets content.js and the cleanup: unless its page runs this instance's content.js
  // already (it was loaded after this instance started), which is left as it is. The
  // flag is about the page the tab shows now (CJTabs.flagPage). Resolves once the tab
  // is marked: the injection goes on behind it, so a page that is busy or frozen holds
  // up nothing but the probe. Errors are swallowed; a tab that cannot be scripted stays
  // unknown, and stands down, until its next page.
  async function reinjectTab(tabId) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (!runsIn(tab.url)) return;
      const page = await pageOf(tab);
      if (page && await runsContent(tabId, page.documentId)) return;
      if (!await CJTabs.flagPage(tabId, page, { unknown: true })) return; // closed
    } catch (_) {
      return;
    }
    inject(tabId);
  }

  async function reinjectAll() {
    let tabs = [];
    try { tabs = await chrome.tabs.query({}); } catch (_) { /* none to read */ }
    await Promise.all(tabs.map((tab) => reinjectTab(tab.id)));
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

  // The startup work every listener waits for (CJState.ready): 1.1.2's paused hostnames
  // merge into pausedSites, its per-site rules are keyed by site, and a key the popup
  // no longer needs goes. A start without session `meta` comes after a reload of the
  // extension or of the browser: it notes whether an incognito window is open (its
  // pauses were lost), and re-injects content.js into the open tabs. Never rejects: a
  // step that fails is logged, and the listeners run.
  async function start() {
    try {
      await CJPauses.migrate();
      await migrateCustomRules();
      await CJState.writer.run(() => chrome.storage.local.remove('_originTabUrl'));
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
  // tab shows now (CJTabs.flagPage).
  async function markLegacySheets(prefs) {
    const paused = await CJPolicy.getPausedDomains();
    const hostname = (url) => { try { return new URL(url).hostname; } catch (_) { return null; } };
    let tabs = [];
    try { tabs = await chrome.tabs.query({}); } catch (_) { /* none to read */ }
    const marked = tabs.filter((tab) => runsIn(tab.url) && (prefs.autoConsent.enabled === false || paused.has(hostname(tab.url))));
    await Promise.all(marked.map(async (tab) => {
      const record = await CJTabs.flagPage(tab.id, await pageOf(tab), { needsReload: true, mark: '!' });
      if (record) await CJTabs.refreshBadge(tab.id);
    }));
  }

  // runtime.onInstalled. An update with auto-reject off queues the popup's notice that
  // banners now stay visible (once: a notice already there is kept). After an update
  // from 1.x, the tabs that hold 1.1.2's stylesheet need a reload; versions after it
  // add none. An install keeps today's first run (Task 18 replaces it).
  async function onInstalled({ reason, previousVersion } = {}) {
    if (reason === 'install') {
      await CJState.writer.run(() => chrome.storage.sync.set({ preferences: CookiePrefs.DEFAULT_PREFS }));
      chrome.tabs.create({ url: chrome.runtime.getURL('fullpage/fullpage.html') });
      return;
    }
    if (reason !== 'update') return;
    const prefs = await CJPolicy.getPrefs();
    if (prefs.autoConsent.enabled === false) {
      await CJState.update('local', 'notices', (notices) => (
        notices && notices.bannersVisible ? notices : { ...notices, bannersVisible: 'pending' }));
    }
    if (String(previousVersion || '').startsWith('1.')) await markLegacySheets(prefs);
  }

  // windows.onRemoved. When no incognito window is left, the incognito session is
  // over: its pauses and resumes go, and so does the note that a reload reset them.
  // Never rejects.
  async function onWindowRemoved() {
    try {
      await CJState.writer.run(async () => {
        if (await incognitoOpen()) return;
        const { meta } = await chrome.storage.session.get('meta');
        if (meta && meta.incognitoReset) await chrome.storage.session.set({ meta: { ...meta, incognitoReset: false } });
        await chrome.storage.session.remove(['incognitoPauses', 'incognitoResumes']);
      });
    } catch (e) {
      console.warn('Cookie Jar: could not end the incognito session', e);
    }
  }

  return { start, reinjectTab, reinjectAll, onContentReady, onInstalled, onWindowRemoved };
})();
