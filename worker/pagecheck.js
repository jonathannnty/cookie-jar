'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// The covered-page and locked-page checks after a banner action (R4, spec 5.4 and
// 5.8). Before optOut, the top document keeps a snapshot of every layer at its sample
// points (content.js, GET_PAGE_STATE). 1.5 s after the engine reports a banner done,
// while the policy is active, the top document is sampled once it has loaded, and
// again 3 s later. When both samples find it covered by the same layer of the
// snapshot, or both find it locked after a cosmetic (hide-only) action, Cookie Jar
// steps back: the engine's style leaves, so the banner returns for the person; banner
// handling is off for the site for 7 days (`autoPauses`), and the tab shows '!'. The
// engine's style also leaves the other open tabs whose top page is on the site, as a
// pause of the person's would; a tab whose engine acted too late for that sweep takes
// its own style off when its check starts. A local site gets the style removal only:
// no automatic pause, so no mark. The page's own styles are never touched, and
// nothing unlocks it.
// An automatic pause made in incognito lives in session `incognitoAutoPauses` only; the
// store is the tab's as Chrome reports it (incognitoOf).
const CJPageCheck = (() => {
  const LOCAL_KEY = 'autoPauses';
  const SESSION_KEY = 'incognitoAutoPauses';
  const AUTO_REASONS = new Set(['auto-page-covered', 'auto-page-locked']);
  // How long a page has to answer GET_PAGE_STATE.
  const ANSWER_TIMEOUT_MS = 500;
  // After autoconsentDone, how long until the check starts.
  const SETTLE_MS = 1500;
  // While the page has not loaded, how often sample A is asked again, and for how long.
  const RETRY_MS = 500;
  const LOAD_WAIT_MS = 10000;
  // From sample A to sample B.
  const GAP_MS = 3000;
  const PAUSE_MS = 7 * 86400000;
  // Only this style returns the banner; the prehide style is not the engine's action.
  const STYLE_IDS = ['autoconsent-css-rules'];

  // The checks under way, by top documentId: one for each page.
  const checks = new Map();

  const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
  const areaOf = (incognito) => (incognito ? ['session', SESSION_KEY] : ['local', LOCAL_KEY]);

  // A message to the tab's document gone, or a page that cannot be reached.
  const GONE = Symbol('gone');

  // GET_PAGE_STATE {op} to one document: its answer, undefined when it has not answered
  // in 500 ms, or GONE when the message fails (no such document, or no listener).
  function ask(tabId, documentId, op) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(undefined), ANSWER_TIMEOUT_MS);
      const settle = (answer) => { clearTimeout(timer); resolve(answer); };
      chrome.tabs.sendMessage(tabId, { type: 'GET_PAGE_STATE', op }, { documentId }).then(settle, () => settle(GONE));
    });
  }

  // The tab's record, read behind every change already queued on the writer (a commit
  // of a new page among them). Never from inside a writer task.
  const recordOf = (tabId) => CJState.writer.run(() => CJTabs.getTab(tabId));

  async function stillTop(tabId, documentId) {
    const record = await recordOf(tabId);
    return record && record.topDocumentId === documentId ? record : null;
  }

  // Before Cookie Jar lets the engine act (CJEngine.beforeAction): the tab's top
  // document keeps the layers at its sample points. Never rejects.
  async function snapshot(tabId) {
    try {
      const record = await CJTabs.getTab(tabId);
      if (record && record.topDocumentId) await ask(tabId, record.topDocumentId, 'snapshot');
    } catch (_) { /* no snapshot: the page will not count as covered */ }
  }

  // A sample of the top document, while it is still the tab's top: the answer, or GONE
  // when the tab shows another page, or the document cannot be reached.
  async function sample(tabId, top) {
    if (!await stillTop(tabId, top)) return GONE;
    return ask(tabId, top, 'sample');
  }

  const loaded = (answer) => Boolean(answer && answer !== GONE && answer.readyState === 'complete' && answer.cover);

  // Sample A: the first sample of the loaded page, asked every 500 ms for 10 s. null when
  // the page has not loaded by then; GONE as sample's.
  async function sampleWhenLoaded(tabId, top) {
    const deadline = CJState.now() + LOAD_WAIT_MS;
    for (;;) {
      const answer = await sample(tabId, top);
      if (answer === GONE || loaded(answer)) return answer;
      if (CJState.now() + RETRY_MS > deadline) return null;
      await wait(RETRY_MS);
    }
  }

  // Whether tabId is incognito, as Chrome reports it now: the store of an automatic pause
  // made or ended in it. Not the tab record's flag, false by default (CJTabs.newTab). A
  // tab that cannot be read counts as incognito, so nothing goes to disk on a guess.
  async function incognitoOf(tabId) {
    try {
      return Boolean((await chrome.tabs.get(tabId)).incognito);
    } catch (_) {
      return true;
    }
  }

  // The site's automatic pause, written in the writer: in session storage for an
  // incognito tab, else in local storage.
  function writeAutoPause(site, incognito, reason) {
    const [area, key] = areaOf(incognito);
    const since = CJState.now();
    return CJState.update(area, key, (all) => ({ ...all, [site]: { kind: 'banner', reason, since, until: since + PAUSE_MS } }));
  }

  // Cookie Jar steps back from the page whose top document is top: the engine's style
  // leaves the documents it acted in and the top one. Then banner handling is off for
  // the site, and the tab shows '!' while it shows that page. The engine's style also
  // leaves every frame of the store's other tabs whose top page is on the site, where
  // the pause now holds too: their own checks stop at the policy, and they get no mark
  // (the policy's reason explains). A local site never gets an automatic pause (spec
  // 5.3), and the mark comes only with one (5.8): it gets the style removal alone.
  async function stepBack(tabId, top, record, documentIds, reason) {
    await CJPauses.removeEngineStyles(tabId, [...new Set([...documentIds, top])], STYLE_IDS);
    if (CookieJarSite.isLocal(record.topUrl) || !record.topSite) return;
    const incognito = await incognitoOf(tabId);
    await writeAutoPause(record.topSite, incognito, reason);
    let marked = false;
    await CJTabs.updateTab(tabId, (tab) => {
      if (tab.topDocumentId === top) {
        tab.mark = '!';
        marked = true;
      }
      return tab;
    });
    if (marked) await CJTabs.refreshBadge(tabId);
    await CJPauses.removeEngineStylesForTopSite(record.topSite, incognito, STYLE_IDS, tabId);
  }

  async function run(tabId, top, check) {
    await wait(SETTLE_MS);
    const { mode, reasons } = await CJPolicy.forTab(tabId);
    // The site's banners went off automatically (another tab's check stepped back) after
    // the engine here was let act: its style leaves this tab's documents too, as the
    // step back's sweep would have taken it had it come later. A stand-down reason
    // beside the pause changes nothing. Nothing is recorded and no mark comes: the
    // policy's reason explains.
    if (reasons.some((r) => AUTO_REASONS.has(r.reason))) {
      await CJPauses.removeEngineStyles(tabId, [...new Set([...check.documentIds, top])], STYLE_IDS);
      return;
    }
    // R4 always runs: a live session or presenting alone stands the engine down, and
    // leaves the check to run (task-12-additions item 1).
    if (mode !== 'active' && !CJPolicy.onlyLiveHolds(reasons)) return;
    const a = await sampleWhenLoaded(tabId, top);
    if (!a || a === GONE) return;
    await wait(GAP_MS);
    const b = await sample(tabId, top);
    if (!loaded(b)) return;
    const record = await stillTop(tabId, top);
    if (!record) return;
    const covered = a.cover.covered === true && b.cover.covered === true && a.cover.layerKey === b.cover.layerKey;
    const cosmetic = [...check.documentIds].some((id) => {
      const doc = record.docs[id];
      return Boolean(doc && doc.engine && doc.engine.isCosmetic);
    });
    const locked = cosmetic && a.locked === true && b.locked === true;
    if (!covered && !locked) return;
    // The check ends here: a document of the page that reports done from now on starts
    // its own, which stops at the gate above once the pause is written, and takes its
    // style off. Joining this one, its style would stay.
    end(top, check);
    await stepBack(tabId, top, record, check.documentIds, covered ? 'auto-page-covered' : 'auto-page-locked');
  }

  // The check under way for the page whose top document is top ends, if it is check.
  function end(top, check) {
    if (checks.get(top) === check) checks.delete(top);
  }

  // autoconsentDone from documentId: the engine has acted on its banner. One check for
  // each page: a document of the page that reports while the check is under way joins
  // it (its style leaves too, and its cosmetic action counts), until the check steps
  // back. Nothing for a document the tab's record no longer holds (its page is gone).
  // Resolves when the check it started has ended, or at once when it joined one; never
  // rejects.
  async function afterDone(tabId, documentId) {
    try {
      const record = await recordOf(tabId);
      const doc = record && record.docs[documentId];
      const top = record && record.topDocumentId;
      if (!doc || !doc.engine || doc.engine.state !== 'done' || !top) return;
      if (checks.has(top)) {
        checks.get(top).documentIds.add(documentId);
        return;
      }
      const check = { documentIds: new Set([documentId]) };
      checks.set(top, check);
      try {
        await run(tabId, top, check);
      } finally {
        end(top, check);
      }
    } catch (e) {
      console.warn('Cookie Jar: the page check failed', e);
    }
  }

  // The automatic pauses the policy reads (CJPolicy): an incognito tab's, or a regular one's.
  function autoPauses(incognito) {
    const [area, key] = areaOf(incognito);
    return CJState.get(area, key, {});
  }

  // The site's automatic pause ends. One writer task.
  function clearSite(site, incognito) {
    const s = CookieJarSite.siteOf(site);
    const [area, key] = areaOf(incognito);
    return CJState.update(area, key, (all) => {
      if (!s || !all || !all[s]) return all;
      const { [s]: _ended, ...rest } = all;
      return rest;
    });
  }

  // TURN_BACK_ON: the automatic pause of the tab's top site ends, in the tab's store
  // (incognitoOf). The site is the record's, else the tab's, as the policy finds it
  // (CJPolicy).
  async function turnBackOn(tabId) {
    const record = await recordOf(tabId);
    let tab = null;
    try { tab = await chrome.tabs.get(tabId); } catch (_) { /* gone, or cannot be read */ }
    const site = (record && record.topSite) || (tab && tab.url);
    return site ? clearSite(site, tab ? Boolean(tab.incognito) : true) : undefined;
  }

  // A top-level commit at now on site in tabId (CJTabs.onTopCommit, which has recorded
  // it). The site's automatic pause holds in a tab until the tab's next commit after its
  // until (CookieJarPolicy.decide), so the record goes once until has come, unless an
  // open tab of the same cookie store shows a page of the site committed before until:
  // there it still holds, and a later commit on the site ends it once no tab relies on
  // it. (The committing tab's own page counts only when the commit did not change it: a
  // late commit for the page it already shows.) The store is the tab's (incognitoOf).
  // The tab records and the pause are read in one writer task. A tab closed since
  // changes nothing.
  async function expireOnCommit(tabId, site, now) {
    if (!site) return;
    const incognito = await incognitoOf(tabId);
    await CJState.writer.run(async () => {
      const tabs = await CJTabs.getTabs();
      if (!tabs[String(tabId)]) return;
      const [area, key] = areaOf(incognito);
      const all = (await CJState.get(area, key, {})) || {};
      const pause = all[site];
      if (!pause || typeof pause.until !== 'number' || now < pause.until) return;
      const reliedOn = Object.values(tabs).some((tab) => Boolean(tab.incognito) === incognito
        && tab.topSite === site && typeof tab.topCommittedAt === 'number' && tab.topCommittedAt < pause.until);
      if (reliedOn) return;
      const { [site]: _ended, ...rest } = all;
      await chrome.storage[area].set({ [key]: rest });
    });
  }

  return { AUTO_REASONS, snapshot, afterDone, autoPauses, clearSite, turnBackOn, expireOnCommit };
})();
