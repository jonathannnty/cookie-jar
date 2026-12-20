import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadScripts, ROOT } from './helpers/load.js';

const S = loadScripts(['utils/engine-state.js'], {}, ['CookieJarEngineState']).CookieJarEngineState;

// The brief's lifecycle table written out as a fixture. Ignored names map to null.
const MAP_OR_IGNORED = {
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

test('every LifecycleState in the vendored types.ts is mapped or ignored', () => {
  const ts = readFileSync(`${ROOT}/node_modules/@duckduckgo/autoconsent/lib/types.ts`, 'utf8');
  const block = ts.match(/export type LifecycleState =([^;]+);/)[1];
  for (const name of block.match(/'([A-Za-z]+)'/g).map(s => s.slice(1, -1)))
    assert.ok(name in MAP_OR_IGNORED, name);
});

test('fromLifecycle returns the fixture value for every lifecycle name', () => {
  for (const [name, expected] of Object.entries(MAP_OR_IGNORED))
    assert.equal(S.fromLifecycle(name), expected, name);
});

test('fromLifecycle returns null for an unknown name', () => {
  assert.equal(S.fromLifecycle('notALifecycle'), null);
});

test('terminal states are sticky; popup-found never overwrites opting-out', () => {
  assert.equal(S.next('left-alone', 'popup-found'), 'left-alone');
  assert.equal(S.next('opting-out', 'popup-found'), 'opting-out');
  assert.equal(S.next('done', 'detecting'), 'done');
  assert.equal(S.next('cmp-detected', 'popup-found'), 'popup-found');
});

test('cmp-detected settles after 5 s', () => {
  assert.equal(S.isSettled({ state: 'cmp-detected', at: 0 }, 5000), false);
  assert.equal(S.isSettled({ state: 'cmp-detected', at: 0 }, 5001), true);
});

test('isSettled is false for a missing engine or missing state', () => {
  assert.equal(S.isSettled(undefined, 10000), false);
  assert.equal(S.isSettled({ at: 0 }, 10000), false);
});
