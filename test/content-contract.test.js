// content.js's contract with the worker. The engine bundle's message listener sits in the
// same isolated world and returns a Promise for every message, so content.js's answer to
// GET_INPUT_STATE wins only because it is given synchronously. Loaded twice into one
// context, as a re-injection into the same frame would be.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';

const FILE = path.join(ROOT, 'content.js');

// A parsed page with no 1.1.2 traces: content.js reports at once.
function loadTwice() {
  const chrome = createChrome({ clock: createClock() });
  const noop = () => {};
  const ctx = vm.createContext({
    chrome,
    document: { readyState: 'complete', querySelectorAll: () => [], addEventListener: noop },
    window: { addEventListener: noop },
  });
  const code = fs.readFileSync(FILE, 'utf8');
  vm.runInContext(code, ctx, { filename: FILE });
  assert.doesNotThrow(() => vm.runInContext(code, ctx, { filename: FILE }), 'the second load');
  return chrome;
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

test('content.js answers no other message', () => {
  const [listener] = loadTwice()._.listeners('runtime.onMessage');
  for (const message of [{ type: 'optOut' }, { type: 'initResp' }, { type: 'PAGE_EVENT', kind: 'pageshow-persisted' }, {}, null]) {
    let answered = false;
    assert.equal(listener(message, {}, () => { answered = true; }), undefined, JSON.stringify(message));
    assert.equal(answered, false, JSON.stringify(message));
  }
});
