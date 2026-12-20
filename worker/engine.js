'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// The worker's side of the vendored consent engine (DuckDuckGo autoconsent,
// MPL-2.0). The engine's isolated-world content script finds consent banners and
// reports them; the worker answers its init with rules and the detect-only
// config, records what it reports, and runs its fixed MAIN-world snippet
// functions (no eval, no remote code). Every reply goes to the sender's document
// by documentId, never to a frame id that a newer document may have taken.
// The engine acts on a banner only when the worker says so (optOut), after the
// policy and a check that nobody is typing on the page (decide).
const CJEngine = (() => {
  // The message types the engine's content script sends.
  const TYPES = new Set([
    'init', 'eval', 'cmpDetected', 'popupFound', 'optOutResult', 'optInResult',
    'autoconsentDone', 'selfTestResult', 'autoconsentError', 'report', 'visualDelay',
  ]);

  // How long a frame has to answer GET_INPUT_STATE; one that has not answered by
  // then counts as not typing, and as not reached.
  const INPUT_TIMEOUT_MS = 500;

  // The policy reasons a banner left alone for counts as 'holding' (standDownWhy).
  const HOLDING = ['signin-page', 'signin-hold', 'live-session', 'presenting'];

  let compactRules = null;

  // The decisions under way, by documentId: one at a time for a document.
  const deciding = new Map();

  async function loadRules() {
    if (!compactRules) {
      compactRules = await fetch(chrome.runtime.getURL('vendor/autoconsent/rules/compact-rules.json')).then((r) => r.json());
    }
    return compactRules;
  }

  // The sender document's URL; a document without one (opaque) falls back to its origin.
  const urlOf = (sender) => sender.url || `${sender.origin}/`;

  // A document that has gone away by now needs no answer, so that is not an error.
  function reply(sender, message) {
    return chrome.tabs.sendMessage(sender.tab.id, message, { documentId: sender.documentId }).catch(() => {});
  }

  // The policy for the sender's document. Its top page comes from the message, not
  // the tab record, which may still show the page before (onCommitted can arrive
  // after this message): a top frame is its own top page, and a sub-frame's is the
  // tab's URL as Chrome sent it with the message. A top frame's documentId tells the
  // policy whether the record's flags are about its page, and that this instance's
  // scripts run there (CJPolicy's vouches), unless its page is prerendering.
  async function policyFor(sender) {
    const url = urlOf(sender);
    const top = await CJTabs.isTopFrame(sender);
    const hint = {
      topUrl: top ? url : sender.tab.url,
      incognito: sender.tab.incognito,
      topDocumentId: top ? sender.documentId : undefined,
      prerender: sender.documentLifecycle === 'prerender',
    };
    return { url, top, decision: await CJPolicy.forFrame(sender.tab.id, url, hint) };
  }

  // The site of the tab's page a document's message is about, for the tab's report: a top
  // frame's own (a message it sent as the tab moved on names the page it came from); a
  // sub-frame's, the tab's as Chrome sent it with the message.
  const pageSiteOf = (sender) => CookieJarSite.siteOf(sender.frameId === 0 ? urlOf(sender) : sender.tab.url);

  // What the engine reported or Cookie Jar decided in a document, for the tab's report
  // (CJReport): not while its page is prerendering.
  function note(sender, platform, action, why) {
    if (sender.documentLifecycle === 'prerender') return;
    CJReport.record(sender.tab.id, { kind: 'engine', platform, action, ...(why ? { why } : {}) }, pageSiteOf(sender));
  }

  // The names of the engine's rules limited to certain sites, for a report that leaves its
  // site out (CJReport.build): a compact rule whose run context has a URL pattern (rule[3]),
  // as the engine itself tells a site-specific rule from a generic one (findCmp). The rules in
  // its own code have none. null when the rules cannot be read.
  let siteRuleNames = null;
  async function siteRules() {
    try {
      if (!siteRuleNames) siteRuleNames = new Set((await loadRules()).r.filter((rule) => rule[3]).map((rule) => rule[1]));
      return siteRuleNames;
    } catch (_) {
      return null;
    }
  }

  // The engine runs in the top frame, and in a sub-frame only where one of its
  // frame rules could match: a compact frame rule's urlPattern, or the URL check
  // of the Sourcepoint frame rule. Nowhere while the policy is not active. A top
  // document's init, unless its page is prerendering, records the state it found
  // for the tab's report (CJReport), ahead of what the engine reports there.
  async function onInit(sender) {
    const { url, top, decision } = await policyFor(sender);
    if (top && sender.documentLifecycle !== 'prerender') await CJReport.recordMode(sender.tab.id, decision, CookieJarSite.siteOf(url));
    const compact = self.autoconsentFilterCompactRules(await loadRules(), { url, mainFrame: top });
    const enabled = decision.mode === 'active'
      && (top || compact.r.length > 0 || CookieJarEngineConfig.isSourcepointFrameUrl(url));
    // Not awaited, but queued before the reply, so the writer records it ahead
    // of every later engine message from this document.
    CJTabs.recordInit(sender, { enabled, top, url });
    await reply(sender, { type: 'initResp', rules: { autoconsent: [], compact }, config: CookieJarEngineConfig.build(enabled) });
  }

  // A frame where the policy stands down gets false and nothing runs. So does a
  // document that is gone or in the back/forward cache by the time the snippet would run.
  async function onEval(sender, msg) {
    const { decision } = await policyFor(sender);
    let result = false;
    if (decision.mode === 'active') {
      try {
        const [res] = await chrome.scripting.executeScript({
          target: { tabId: sender.tab.id, documentIds: [sender.documentId] },
          world: 'MAIN',
          func: self.autoconsentEvalSnippets[msg.snippetId],
        });
        result = res ? res.result : false;
      } catch (_) { /* the document is gone */ }
    }
    await reply(sender, { id: msg.id, type: 'evalResp', result });
  }

  // popupFound: a banner is open in the sender's document. Decided now, or, while
  // its page is prerendering, once the page is shown (onPageEvent).
  async function onPopupFound(sender, msg) {
    if (await CJTabs.recordPopup(sender, msg.cmp) === 'decide') await decide(sender.tab.id, sender.documentId);
  }

  // Before Cookie Jar lets the engine act on a page: the top document keeps a snapshot
  // of the layers at its sample points, for the covered-page check (CJPageCheck).
  async function beforeAction(tabId, _documentId) {
    await CJPageCheck.snapshot(tabId);
  }

  // Why Cookie Jar stands down for the document at url, or null when it is active. In
  // this order: 'snoozed' when the person snoozed Cookie Jar; 'paused' when they paused
  // the site; 'holding' when Cookie Jar holds still for a sign-in, a call or a
  // presentation; else the first reason.
  async function standDownWhy(tabId, url) {
    const { mode, reasons } = await CJPolicy.forFrame(tabId, url);
    if (mode === 'active') return null;
    const has = (names) => reasons.some((r) => names.includes(r.reason));
    if (has(['snoozed'])) return 'snoozed';
    if (has(['paused-by-you'])) return 'paused';
    if (has(HOLDING)) return 'holding';
    return reasons[0].reason;
  }

  // A document's input state, as its content.js answers GET_INPUT_STATE: {reached,
  // inputSeen, focusInChildFrame}. A document that content.js does not answer for is not
  // reached: at once when it cannot be reached (no content script, gone, a sign-in frame
  // Cookie Jar is kept out of), and after 500 ms when it is silent.
  function inputState(tabId, documentId) {
    const unreached = { reached: false, inputSeen: false, focusInChildFrame: false };
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(unreached), INPUT_TIMEOUT_MS);
      const settle = (state) => { clearTimeout(timer); resolve(state); };
      chrome.tabs.sendMessage(tabId, { type: 'GET_INPUT_STATE' }, { documentId }).then((answer) => {
        if (!answer || typeof answer.inputSeen !== 'boolean') return settle(unreached);
        return settle({ reached: true, inputSeen: answer.inputSeen, focusInChildFrame: answer.focusInChildFrame === true });
      }, () => settle(unreached));
    });
  }

  // Whether the person is typing in the tab: a frame has seen them type, or one has focus
  // in a child frame while one of the tab's frames is not reached, which may be the
  // focused one (PC10: it errs toward leaving the banner alone).
  async function typingSeen(tabId) {
    let frames = null;
    try { frames = await chrome.webNavigation.getAllFrames({ tabId }); } catch (_) { /* tab gone */ }
    const states = await Promise.all((frames || []).filter((f) => f.documentId).map((f) => inputState(tabId, f.documentId)));
    return states.some((s) => s.inputSeen) || (states.some((s) => s.focusInChildFrame) && states.some((s) => !s.reached));
  }

  async function decideNow(tabId, documentId) {
    await beforeAction(tabId, documentId);
    const record = await CJTabs.getTab(tabId);
    const doc = record && record.docs[documentId];
    if (!doc) return 'left-alone'; // its page has been replaced
    let why = await standDownWhy(tabId, doc.url);
    if (!why && await typingSeen(tabId)) why = 'typing';
    // A pause, or auto-reject turned off, may have landed during the input check.
    if (!why) why = await standDownWhy(tabId, doc.url);
    // For the tab's report (CJReport): the banner's platform, what was decided, and why, on
    // the page the record shows (its site not known when the record has none).
    const decided = (action, reason) => CJReport.record(tabId, {
      kind: 'engine', platform: doc.engine && doc.engine.cmp, action, ...(reason ? { why: reason } : {}),
    }, record.topSite ?? undefined);
    if (why) {
      await CJTabs.recordDecision(tabId, documentId, 'left-alone', why);
      decided('left-alone', why);
      return 'left-alone';
    }
    // Not when the doc has left the record meanwhile: its page has been replaced.
    if (!await CJTabs.recordDecision(tabId, documentId, 'opting-out')) return 'left-alone';
    try {
      await chrome.tabs.sendMessage(tabId, { type: 'optOut' }, { documentId });
    } catch (_) {
      await CJTabs.recordDecision(tabId, documentId, 'left-alone', 'gone');
      decided('left-alone', 'gone');
      return 'left-alone';
    }
    decided('opt-out');
    // Cookie Jar acted on the tab's site: the reloads that follow can count (R1, F2).
    if (record.topSite) CJBreakage.acted(tabId, record.topSite, 'engine');
    return 'opt-out';
  }

  // Cookie Jar's go-ahead for the engine in one document: optOut, sent to that
  // document only, when the policy is active for it before and after a check that
  // nobody is typing in the tab. Otherwise the banner is left alone and the record
  // says why. A second call while one runs for the document shares its result.
  function decide(tabId, documentId) {
    if (!deciding.has(documentId)) {
      deciding.set(documentId, decideNow(tabId, documentId).finally(() => deciding.delete(documentId)));
    }
    return deciding.get(documentId);
  }

  // Frame sites again for a page back from the back/forward cache, and no engine
  // styles left on it where Cookie Jar now stands down: in all its frames when the
  // tab's policy is not active, else in the frames of paused sites. A pause made while
  // the page sat in the cache could not reach it there, so it applies now. A live
  // session or presenting alone changes nothing on the page (spec 5.3): the frames of
  // paused sites still lose theirs.
  async function onRestore(tabId, _documentId) {
    await CJTabs.refreshFrameSites(tabId);
    const { mode, reasons } = await CJPolicy.forTab(tabId);
    if (mode !== 'active' && !CJPolicy.onlyLiveHolds(reasons)) await CJPauses.removeEngineStyles(tabId, 'all');
    else await CJPauses.removeEngineStylesInPausedFrames(tabId);
  }

  // content.js's PAGE_EVENT, from a page's top frame: the prerendered page is shown
  // (each banner waiting in its frames is decided now, with that page as the top), or
  // the page is back from the back/forward cache.
  async function onPageEvent(sender, kind) {
    if (!sender.tab || !sender.documentId) return;
    if (kind !== 'prerender-activated' && kind !== 'pageshow-persisted') return;
    if (!await CJTabs.isTopFrame(sender)) return;
    const tabId = sender.tab.id;
    if (kind === 'pageshow-persisted') {
      await onRestore(tabId, sender.documentId);
      return;
    }
    const waiting = await CJTabs.onActivated(tabId, sender.documentId, urlOf(sender));
    await Promise.all(waiting.map((documentId) => decide(tabId, documentId)));
  }

  // R57: an engine report (optOutResult, autoconsentDone) from a document whose policy is
  // no longer active. A hide that landed just after a pause, a snooze, auto-reject turned
  // off, an automatic pause or a hold, takes the engine's styles off that document. Under
  // an automatic pause the page check's gate may take them off too: a removal is idempotent,
  // and not every report reaches the gate (an optOutResult never does). Under a live
  // session or presenting alone the styles stay (PC26): those holds change nothing on the page.
  async function afterReport(sender) {
    const { decision } = await policyFor(sender);
    if (decision.mode === 'active' || CJPolicy.onlyLiveHolds(decision.reasons)) return;
    await CJPauses.removeEngineStyles(sender.tab.id, [sender.documentId]);
  }

  // Whether the engine's optOut for platform cmp only hides its banner: a compact rule
  // marked cosmetic (rule[2], which the engine decodes as true when it is 1). A rule in the
  // engine's own code (Onetrust, Cookiebot, ...) is never cosmetic. When the rules cannot be
  // read, it counts as a hide: no answer is claimed.
  async function hidesOnly(cmp) {
    try {
      return (await loadRules()).r.some((rule) => rule[1] === cmp && rule[2] === 1);
    } catch (_) {
      return true;
    }
  }

  // A sender without a documentId gets nothing: a reply to {documentId: undefined}
  // would reach every frame in the tab.
  async function handle(msg, sender) {
    if (!sender.tab || !sender.documentId) return;
    switch (msg.type) {
      case 'init':
        await onInit(sender);
        return;
      case 'eval':
        await onEval(sender, msg);
        return;
      case 'cmpDetected':
        note(sender, msg.cmp, 'detected');
        await CJTabs.recordEngine(sender, 'cmp-detected', { cmp: msg.cmp });
        return;
      case 'popupFound':
        note(sender, msg.cmp, 'popup-found');
        await onPopupFound(sender, msg);
        return;
      // The page checks run behind it, for seconds (CJPageCheck.afterDone never rejects). A
      // banner the engine answered on the tab's site counts toward a banner loop (R3), unless
      // its page is still prerendering. One it only hid does not: a hide stores no answer, so
      // the banner comes back on every page by design (task-14-round-1-findings, finding 4).
      case 'autoconsentDone':
        note(sender, msg.cmp, msg.isCosmetic === true ? 'hidden' : 'done');
        if (sender.documentLifecycle !== 'prerender' && msg.isCosmetic !== true) {
          CJBreakage.engineDone(sender.tab.id, CookieJarSite.siteOf(sender.tab.url), msg.cmp);
        }
        await CJTabs.recordEngine(sender, 'done', { cmp: msg.cmp, isCosmetic: msg.isCosmetic });
        CJPageCheck.afterDone(sender.tab.id, sender.documentId);
        await afterReport(sender);
        return;
      // An optOut that succeeded with a rule that clicks is the site's answer to its banner:
      // it is recorded for the tab's site (CJBannersOff), unless its page is still
      // prerendering, and the status says so there. A cosmetic rule's only hides the banner,
      // and a hide stores no answer.
      case 'optOutResult':
        note(sender, msg.cmp, msg.result === true ? 'opted-out' : 'opt-out-failed');
        if (msg.result === true && sender.documentLifecycle !== 'prerender' && !await hidesOnly(msg.cmp)) {
          await CJBannersOff.recordAnswered(sender.tab.id, CookieJarSite.siteOf(sender.tab.url), msg.cmp);
        }
        await afterReport(sender);
        return;
      case 'report': {
        const state = msg.state ? CookieJarEngineState.fromLifecycle(msg.state.lifecycle) : null;
        if (state) await CJTabs.recordEngine(sender, state);
        return;
      }
      // An error the engine reports is noted for the tab's report, without its details.
      case 'autoconsentError':
        note(sender, msg.cmp, 'error');
        return;
      // optInResult, selfTestResult and visualDelay need nothing.
      default:
        return;
    }
  }

  return { TYPES, handle, onPopupFound, decide, beforeAction, onPageEvent, onRestore, siteRules };
})();
