'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// The worker's side of the vendored consent engine (DuckDuckGo autoconsent,
// MPL-2.0). The engine's isolated-world content script finds consent banners and
// reports them; the worker answers its init with rules and the detect-only
// config, records what it reports, and runs its fixed MAIN-world snippet
// functions (no eval, no remote code). Every reply goes to the sender's document
// by documentId, never to a frame id that a newer document may have taken.
const CJEngine = (() => {
  // The message types the engine's content script sends.
  const TYPES = new Set([
    'init', 'eval', 'cmpDetected', 'popupFound', 'optOutResult', 'optInResult',
    'autoconsentDone', 'selfTestResult', 'autoconsentError', 'report', 'visualDelay',
  ]);

  let compactRules = null;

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
  // tab's URL as Chrome sent it with the message.
  async function policyFor(sender) {
    const url = urlOf(sender);
    const top = await CJTabs.isTopFrame(sender);
    const hint = { topUrl: top ? url : sender.tab.url, incognito: sender.tab.incognito };
    return { url, top, decision: await CJPolicy.forFrame(sender.tab.id, url, hint) };
  }

  // The engine runs in the top frame, and in a sub-frame only where one of its
  // frame rules could match: a compact frame rule's urlPattern, or the URL check
  // of the Sourcepoint frame rule. Nowhere while the policy is not active.
  async function onInit(sender) {
    const { url, top, decision } = await policyFor(sender);
    const compact = self.autoconsentFilterCompactRules(await loadRules(), { url, mainFrame: top });
    const enabled = decision.mode === 'active'
      && (top || compact.r.length > 0 || CookieJarEngineConfig.isSourcepointFrameUrl(url));
    // Not awaited, but queued before the reply, so the writer records it ahead
    // of every later engine message from this document.
    CJTabs.recordInit(sender, { enabled, top, url });
    await reply(sender, { type: 'initResp', rules: { autoconsent: [], compact }, config: CookieJarEngineConfig.build(enabled) });
  }

  // A frame where the policy stands down gets false and nothing runs.
  async function onEval(sender, msg) {
    const { decision } = await policyFor(sender);
    if (decision.mode !== 'active') {
      await reply(sender, { id: msg.id, type: 'evalResp', result: false });
      return;
    }
    const [res] = await chrome.scripting.executeScript({
      target: { tabId: sender.tab.id, documentIds: [sender.documentId] },
      world: 'MAIN',
      func: self.autoconsentEvalSnippets[msg.snippetId],
    });
    await reply(sender, { id: msg.id, type: 'evalResp', result: res.result });
  }

  async function handle(msg, sender) {
    if (!sender.tab) return;
    switch (msg.type) {
      case 'init':
        await onInit(sender);
        return;
      case 'eval':
        await onEval(sender, msg);
        return;
      case 'cmpDetected':
        await CJTabs.recordEngine(sender, 'cmp-detected', { cmp: msg.cmp });
        return;
      case 'popupFound':
        await CJTabs.recordEngine(sender, 'popup-found', { cmp: msg.cmp });
        return;
      case 'autoconsentDone':
        await CJTabs.recordEngine(sender, 'done', { cmp: msg.cmp, isCosmetic: msg.isCosmetic });
        return;
      case 'report': {
        const state = msg.state ? CookieJarEngineState.fromLifecycle(msg.state.lifecycle) : null;
        if (state) await CJTabs.recordEngine(sender, state);
        return;
      }
      // optOutResult, optInResult, selfTestResult, autoconsentError and visualDelay need nothing.
      default:
        return;
    }
  }

  return { TYPES, handle };
})();
