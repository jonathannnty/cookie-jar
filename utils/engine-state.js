'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// Maps the vendored consent engine's lifecycle names to Cookie Jar states.
const CookieJarEngineState = (() => {
  const LIFECYCLE_TO_STATE = {
    waitingForInitResponse: 'init',
    loading: 'detecting',
    initialized: 'detecting',
    started: 'detecting',
    nothingDetected: 'nothing',
    cmpDetected: 'cmp-detected',
    openPopupDetected: 'popup-found',
    runningOptOut: 'opting-out',
    optOutSucceeded: 'opted-out-intermediate',
    optOutFailed: 'opt-out-failed',
    done: 'done',
    runningOptIn: null,
    optInSucceeded: null,
    optInFailed: null,
  };

  const TERMINAL = new Set(['nothing', 'opt-out-failed', 'done', 'disabled', 'left-alone']);

  const SETTLE_MS = 5000;

  // Returns the Cookie Jar state for an engine lifecycle name, null if ignored or unknown.
  function fromLifecycle(lifecycle) {
    return Object.prototype.hasOwnProperty.call(LIFECYCLE_TO_STATE, lifecycle)
      ? LIFECYCLE_TO_STATE[lifecycle]
      : null;
  }

  // Terminal states are sticky; popup-found never overwrites opting-out.
  function next(prev, incoming) {
    if (TERMINAL.has(prev)) return prev;
    if (incoming === 'popup-found' && prev === 'opting-out') return prev;
    return incoming;
  }

  // True when the state is terminal, or cmp-detected has waited more than 5 s.
  function isSettled(engine, now) {
    if (!engine || !engine.state) return false;
    if (TERMINAL.has(engine.state)) return true;
    return engine.state === 'cmp-detected' && now - engine.at > SETTLE_MS;
  }

  return { fromLifecycle, TERMINAL, next, isSettled };
})();
