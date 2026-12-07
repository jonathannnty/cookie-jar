'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// The covered-page and locked-page checks after a banner action (R4, spec 5.4 and
// 5.8). Before optOut, the top document keeps a snapshot of every layer at its sample
// points (content.js, GET_PAGE_STATE). 1.5 s after the engine reports a banner done,
// while the policy is active, the top document is sampled once it has loaded, and
// again 3 s later. When both samples find it covered by the same layer of the
// snapshot, or both find it locked after a cosmetic (hide-only) action, Cookie Jar
// steps back: the engine's style leaves, so the banner returns for the person. That
// follows the verdict alone. The verdict then goes to the breakage rules
// (CJBreakage.pageVerdict): when R4 trips, banner handling is off for the site
// automatically (a first time for 7 days), the engine's style leaves the other open
// tabs whose top page is on the site, as a pause of the person's would, and the tab
// shows '!'. A tab whose engine acted too late for that sweep takes its own style off
// when its check starts. R4 never trips on a local site, or on one whose banner
// handling is already off: there the style removal is all. The page's own styles are
// never touched, and nothing unlocks it.
const CJPageCheck = (() => {
  // How long a page has to answer GET_PAGE_STATE.
  const ANSWER_TIMEOUT_MS = 500;
  // After autoconsentDone, how long until the check starts.
  const SETTLE_MS = 1500;
  // While the page has not loaded, how often sample A is asked again, and for how long.
  const RETRY_MS = 500;
  const LOAD_WAIT_MS = 10000;
  // From sample A to sample B.
  const GAP_MS = 3000;
  // Only this style returns the banner; the prehide style is not the engine's action.
  const STYLE_IDS = ['autoconsent-css-rules'];

  // The checks under way, by top documentId: one for each page.
  const checks = new Map();

  const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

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

  // Cookie Jar steps back from the page whose top document is top, on the check's verdict
  // ('covered' or 'locked'): the engine's style leaves the documents it acted in and the
  // top one. Then the verdict goes to R4 (CJBreakage.pageVerdict). When it trips, banner
  // handling is off for the site, in the tab's store, and the engine's style has left
  // every frame of the store's other tabs whose top page is on the site, where the pause
  // now holds too: their own checks stop at the policy, and they get no mark (the
  // policy's reason explains). This tab shows '!' while it shows that page. No trip (a
  // local site, banners already off, R4 cooling down) leaves the style removal alone,
  // and no mark.
  async function stepBack(tabId, top, record, documentIds, verdict) {
    await CJPauses.removeEngineStyles(tabId, [...new Set([...documentIds, top])], STYLE_IDS);
    if (!record.topSite) return;
    const trip = await CJBreakage.pageVerdict(tabId, record.topSite, verdict);
    if (!trip) return;
    let marked = false;
    await CJTabs.updateTab(tabId, (tab) => {
      if (tab.topDocumentId === top) {
        tab.mark = '!';
        marked = true;
      }
      return tab;
    });
    if (marked) await CJTabs.refreshBadge(tabId);
  }

  async function run(tabId, top, check) {
    await wait(SETTLE_MS);
    const { mode, reasons } = await CJPolicy.forTab(tabId);
    // The site was paused automatically (another tab's trip) after the engine here was
    // let act: its style leaves this tab's documents too, as the trip's sweep would have
    // taken it had it come later. A stand-down reason beside the pause changes nothing.
    // Nothing is recorded and no mark comes: the policy's reason explains.
    if (reasons.some((r) => CJBreakage.AUTO_REASONS.has(r.reason))) {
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
    await stepBack(tabId, top, record, check.documentIds, covered ? 'covered' : 'locked');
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

  return { snapshot, afterDone };
})();
