'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// The covered-page, locked-page and blank-page checks after a banner action (R4, spec
// 5.4 and 5.8, PC15). Before optOut, the top document keeps a snapshot of every layer at
// its sample points, and the length of its text (content.js, GET_PAGE_STATE). 1.5 s
// after the engine reports a banner done, while the policy is active, the top document
// is sampled once it has loaded (complete: up to 60 s), and again 3 s later. When both
// samples find it covered by the same layer of the snapshot, or, after a cosmetic
// (hide-only) action, both find it locked, or blank (PC15: sample A shows under a tenth
// of the snapshot's text, and both find 4 of the 5 points on html or body: blankVerdict),
// Cookie Jar steps back: the engine's style leaves, so the banner returns for the
// person. That follows the verdict alone. The verdict then goes to the breakage rules
// (CJBreakage.pageVerdict): when R4 trips, banner handling is off for the site
// automatically (a first time for 7 days), the engine's style leaves the other open
// tabs whose top page is on the site, as a pause of the person's would, and the tab
// shows '!', its title naming the reason (CJTabs.markTrip). A tab whose engine acted too
// late for that sweep takes its own style off when its check starts. R4 never trips on
// a local site, or on one whose banner handling is already off: there the style removal
// is all. The page's own styles are never touched, and nothing unlocks it.
const CJPageCheck = (() => {
  // How long a page has to answer GET_PAGE_STATE.
  const ANSWER_TIMEOUT_MS = 500;
  // After autoconsentDone, how long until the check starts.
  const SETTLE_MS = 1500;
  // While the page has not loaded, how often sample A is asked again: every RETRY_MS for
  // the first FAST_MS, then every SLOW_RETRY_MS, for LOAD_WAIT_MS at most.
  const RETRY_MS = 500;
  const FAST_MS = 10000;
  const SLOW_RETRY_MS = 2000;
  const LOAD_WAIT_MS = 60000;
  // From sample A to sample B.
  const GAP_MS = 3000;
  // Only this style returns the banner; the prehide style is not the engine's action.
  const STYLE_IDS = ['autoconsent-css-rules'];

  // The checks under way, by top documentId: one for each page.
  const checks = new Map();

  const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

  // A message to the tab's document gone, or a page that cannot be reached.
  const GONE = Symbol('gone');

  // GET_PAGE_STATE {op, ...fields} to one document: its answer, undefined when it has not
  // answered in 500 ms, or GONE when the message fails (no such document, or no listener).
  function ask(tabId, documentId, op, fields = {}) {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(undefined), ANSWER_TIMEOUT_MS);
      const settle = (answer) => { clearTimeout(timer); resolve(answer); };
      chrome.tabs.sendMessage(tabId, { type: 'GET_PAGE_STATE', op, ...fields }, { documentId }).then(settle, () => settle(GONE));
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
  // when the tab shows another page, or the document cannot be reached. With measureText,
  // the page measures its text too, once it is complete and 4 of the 5 points hit html or
  // body (content.js): sample A asks, sample B does not, so the text is read at most once
  // in a check after the snapshot's read. Sample A asks whatever the action was: a hide in
  // another document of the page can join the check after it (one check per page).
  async function sample(tabId, top, measureText = false) {
    if (!await stillTop(tabId, top)) return GONE;
    return ask(tabId, top, 'sample', measureText ? { measureText: true } : {});
  }

  const loaded = (answer) => Boolean(answer && answer !== GONE && answer.readyState === 'complete' && answer.cover);

  // Sample A: the first sample of the complete page, asked every 500 ms for the first
  // 10 s, then every 2 s, for 60 s at most (spec 5.4: both samples after the page is
  // complete). null when the page has not completed by then; GONE as sample's.
  async function sampleWhenLoaded(tabId, top) {
    const start = CJState.now();
    for (;;) {
      const answer = await sample(tabId, top, true);
      if (answer === GONE || loaded(answer)) return answer;
      const elapsed = CJState.now() - start;
      const next = elapsed + RETRY_MS <= FAST_MS ? RETRY_MS : SLOW_RETRY_MS;
      if (elapsed + next > LOAD_WAIT_MS) return null;
      await wait(next);
    }
  }

  // The points of 5 that hit html or body in a sample (blank.rootHits), or NaN when it
  // did not say.
  const rootHitsOf = (answer) => (answer.blank && Number.isFinite(answer.blank.rootHits) ? answer.blank.rootHits : NaN);

  // Whether the hide left the page blank (PC15): sample A's text against the snapshot's,
  // and the lower of the two samples' points on html or body (blankVerdict). A measure
  // that is missing is never a blank page. Asked only after a cosmetic action (run).
  function isBlank(a, b) {
    const measured = a.blank || {};
    return CookieJarPageCheck.blankVerdict({
      beforeChars: measured.beforeChars, afterChars: measured.afterChars, rootHits: Math.min(rootHitsOf(a), rootHitsOf(b)),
    });
  }

  // Cookie Jar steps back from the page whose top document is top, on the check's verdict
  // ('covered', 'locked' or 'blank'): the engine's style leaves the documents it acted in
  // and the top one. Then the verdict goes to R4 (CJBreakage.pageVerdict). When it trips,
  // banner handling is off for the site, in the tab's store, and the engine's style has
  // left every frame of the store's other tabs whose top page is on the site, where the
  // pause now holds too: their own checks stop at the policy, and they get no mark (the
  // policy's reason explains; their titles follow the pause: CJTabs.onStorageChanged).
  // This tab shows '!' while it shows that page, and its title names the reason
  // (CJTabs.markTrip). No trip (a local site, banners already off, R4 cooling down)
  // leaves the style removal alone, and no mark.
  async function stepBack(tabId, top, record, documentIds, verdict) {
    await CJPauses.removeEngineStyles(tabId, [...new Set([...documentIds, top])], STYLE_IDS);
    if (!record.topSite) return;
    const trip = await CJBreakage.pageVerdict(tabId, record.topSite, verdict);
    if (trip) await CJTabs.markTrip(tabId, top);
  }

  async function run(tabId, top, check) {
    await wait(SETTLE_MS);
    const { mode, reasons } = await CJPolicy.forTab(tabId);
    // The site was paused automatically (another tab's trip) after the engine here was
    // let act: its style leaves this tab's documents too, as the trip's sweep would have
    // taken it had it come later. A stand-down reason beside the pause changes nothing.
    // Nothing is recorded and no mark comes: the policy's reason explains. The check ends
    // first (R56(1)): a document of the page that reports done during the removal starts
    // its own check, which stops here too and takes its style off. Joining this one, its
    // style would stay.
    if (reasons.some((r) => CJBreakage.AUTO_REASONS.has(r.reason))) {
      end(top, check);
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
    // Blank only after a hide (PC15): a page that went blank after the engine clicked was
    // not blanked by the engine's style, the one thing stepping back takes off.
    const blank = !covered && !locked && cosmetic && isBlank(a, b);
    if (!covered && !locked && !blank) return;
    // The check ends here: a document of the page that reports done from now on starts
    // its own, which stops at the gate above once the pause is written, and takes its
    // style off. Joining this one, its style would stay.
    end(top, check);
    await stepBack(tabId, top, record, check.documentIds, covered ? 'covered' : locked ? 'locked' : 'blank');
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
