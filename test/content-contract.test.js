// content.js's contract with the worker. The engine bundle's message listener sits in the
// same isolated world and returns a Promise for every message, so content.js's answers to
// GET_INPUT_STATE and GET_PAGE_STATE win only because they are given synchronously.
// utils/page-check.js, then content.js, loaded twice into one context, as a re-injection
// into the same frame would load them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';

const FILES = ['utils/page-check.js', 'content.js'].map((file) => path.join(ROOT, file));

// A parsed page with no 1.1.2 traces, and no body (an SVG or XML document has none):
// content.js reports at once. globals: more of the page's globals; a CookieJarPageCheck
// among them stays, as where the checks have loaded already.
function loadTwice(globals = {}) {
  const chrome = createChrome({ clock: createClock() });
  const noop = () => {};
  const ctx = vm.createContext({
    chrome,
    document: { readyState: 'complete', querySelectorAll: () => [], addEventListener: noop },
    window: { addEventListener: noop },
    ...globals,
  });
  for (const load of ['the first load', 'the second load']) {
    for (const file of FILES) {
      const code = fs.readFileSync(file, 'utf8');
      assert.doesNotThrow(() => vm.runInContext(code, ctx, { filename: file }), `${path.basename(file)}, ${load}`);
    }
  }
  return chrome;
}

// The answers the listener gave during the call, and what it returned.
function ask(chrome, message) {
  const [listener] = chrome._.listeners('runtime.onMessage');
  const answers = [];
  const returned = listener(message, {}, (answer) => answers.push(structuredClone(answer)));
  return { answers, returned };
}

test('content.js loaded twice reports once and listens once', () => {
  const chrome = loadTwice();
  const sent = chrome._.calls.filter((c) => c.api === 'runtime.sendMessage').map((c) => structuredClone(c.args[0]));
  assert.deepEqual(sent, [{ type: 'CONTENT_READY', legacyTraces: false }]);
  assert.equal(chrome._.listeners('runtime.onMessage').length, 1);
});

test('GET_INPUT_STATE is answered before the listener returns', () => {
  const [listener] = loadTwice()._.listeners('runtime.onMessage');
  const answers = [];
  const returned = listener({ type: 'GET_INPUT_STATE' }, {}, (answer) => answers.push(structuredClone(answer)));
  assert.deepEqual(answers, [{ inputSeen: false }], 'sendResponse was called during the call');
  assert.equal(returned, undefined, 'no message channel is held open');
});

test("GET_PAGE_STATE 'snapshot' is answered before the listener returns", () => {
  const { answers, returned } = ask(loadTwice(), { type: 'GET_PAGE_STATE', op: 'snapshot' });
  assert.deepEqual(answers, [{ ok: true }], 'sendResponse was called during the call');
  assert.equal(returned, undefined, 'no message channel is held open');
});

test("GET_PAGE_STATE 'sample' is answered before the listener returns: no body, neither covered nor locked", () => {
  const chrome = loadTwice();
  ask(chrome, { type: 'GET_PAGE_STATE', op: 'snapshot' });
  const { answers, returned } = ask(chrome, { type: 'GET_PAGE_STATE', op: 'sample' });
  assert.deepEqual(answers, [{ readyState: 'complete', cover: { covered: false, layerKey: null }, locked: false }]);
  assert.equal(returned, undefined, 'no message channel is held open');
});

// CookieJarPageCheck as utils/page-check.js makes it, loaded on its own.
function pageCheck() {
  const ctx = vm.createContext({});
  vm.runInContext(fs.readFileSync(FILES[0], 'utf8'), ctx, { filename: FILES[0] });
  return ctx.CookieJarPageCheck;
}

test("GET_PAGE_STATE: a snapshot that fails keeps no layer, so no sample finds the page covered", () => {
  // One textless layer over the whole page; the snapshot's reader fails at its third point.
  const layer = {};
  let reads = 0;
  let failAt = 2;
  const chrome = loadTwice({
    CookieJarPageCheck: {
      ...pageCheck(),
      layerAt: () => {
        if (reads++ === failAt) throw new Error('the reader failed');
        return layer;
      },
      describe: () => ({}),
      isCoverCandidate: () => true,
      isLockedNow: () => false,
      hasVisibleModal: () => false,
    },
  });
  const snapshot = { type: 'GET_PAGE_STATE', op: 'snapshot' };
  const sample = { type: 'GET_PAGE_STATE', op: 'sample' };
  assert.deepEqual(ask(chrome, snapshot).answers, [{ ok: false }]);
  assert.deepEqual(ask(chrome, sample).answers, [{ readyState: 'complete', cover: { covered: false, layerKey: null }, locked: false }]);

  // The control: a snapshot that does not fail keeps the layer, and the sample finds it.
  failAt = -1;
  assert.deepEqual(ask(chrome, snapshot).answers, [{ ok: true }]);
  assert.deepEqual(ask(chrome, sample).answers, [{ readyState: 'complete', cover: { covered: true, layerKey: 1 }, locked: false }]);
});

test('content.js answers no other message', () => {
  const [listener] = loadTwice()._.listeners('runtime.onMessage');
  for (const message of [
    { type: 'optOut' }, { type: 'initResp' }, { type: 'PAGE_EVENT', kind: 'pageshow-persisted' }, {}, null,
    { type: 'GET_PAGE_STATE' }, { type: 'GET_PAGE_STATE', op: 'reset' },
  ]) {
    let answered = false;
    assert.equal(listener(message, {}, () => { answered = true; }), undefined, JSON.stringify(message));
    assert.equal(answered, false, JSON.stringify(message));
  }
});
