// The consent engine's config and frame check, pinned to the vendored
// @duckduckgo/autoconsent 18.14.0 source, so an engine update that changes
// what they rely on fails here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadScripts, ROOT } from './helpers/load.js';

// Vendored files are read from the repo root, wherever the tests run from.
const readFileSync = (file, encoding) => fs.readFileSync(path.join(ROOT, file), encoding);
const readdirSync = (dir) => fs.readdirSync(path.join(ROOT, dir));

const { CookieJarEngineConfig: C } = loadScripts(['utils/engine-config.js'], { URL }, ['CookieJarEngineConfig']);

test('config keys equal the vendored Config keys', () => {
  const ts = readFileSync('node_modules/@duckduckgo/autoconsent/lib/types.ts', 'utf8');
  const body = ts.match(/export type Config = \{([\s\S]*?)\n\};/)[1];
  const keys = [...body.matchAll(/^ {4}(\w+)\??:/gm)].map(m => m[1]).sort();
  assert.deepEqual(Object.keys(C.build(true)).sort(), keys);
});

test('autoAction is null and normalizeConfig keeps an explicit null', () => {
  assert.equal(C.build(true).autoAction, null);
  assert.match(readFileSync('node_modules/@duckduckgo/autoconsent/lib/utils.ts', 'utf8'), /typeof providedConfig\[key\] !== 'undefined'/);
});

test('handlePopup waits for optOut when autoAction is null', () => {
  const web = readFileSync('node_modules/@duckduckgo/autoconsent/lib/web.ts', 'utf8');
  const body = web.slice(web.indexOf('async handlePopup('), web.indexOf('async doOptOut('));
  assert.match(body, /if \(this\.config\.autoAction === 'optOut'\) \{\s*return await this\.doOptOut\(\);/);
  assert.match(body, /\} else if \(this\.config\.autoAction === 'optIn'\) \{\s*return await this\.doOptIn\(\);/);
  assert.match(body, /\} else \{[^{}]*return true;\s*\}/);   // null: wait for an explicit optOut
});

test('Sourcepoint frame check matches the vendored rule', () => {
  const src = readFileSync('node_modules/@duckduckgo/autoconsent/lib/cmps/sourcepoint-frame.ts', 'utf8');
  for (const s of ['ccpa-notice.sp-prod.net', 'ccpa-pm.sp-prod.net', "'/index.html'", "'/privacy-manager/index.html'",
                   "'/ccpa_pm/index.html'", "'/us_pm/index.html'", "'message_id'", "'requestUUID'", "'consentUUID'"])
    assert.ok(src.includes(s), s);
  assert.equal(C.isSourcepointFrameUrl('https://cdn.example/index.html?message_id=4'), true);
  assert.equal(C.isSourcepointFrameUrl('https://cdn.example/index.html'), false);
});

test('only sourcepoint-frame.ts among code rules runs in frames', () => {
  const dir = 'node_modules/@duckduckgo/autoconsent/lib/cmps/';
  const framed = readdirSync(dir).filter(f => /frame:\s*true/.test(readFileSync(dir + f, 'utf8')));
  assert.deepEqual(framed, ['sourcepoint-frame.ts']);
});

test('every compact frame rule carries a urlPattern', () => {
  const r = JSON.parse(readFileSync('vendor/autoconsent/rules/compact-rules.json', 'utf8'));
  const [a, b] = r.index.frameRuleRange;
  for (const rule of r.r.slice(a, b)) assert.ok(rule[3] && rule[3].length > 0);
});

test('build sets every value of spec section 5.4, with enabled from its argument', () => {
  const expected = (enabled) => ({
    enabled,
    autoAction: null,
    disabledCmps: ['healthline-media', 'pornhub-compact-cookie-banner', 'no-transit-consent', 'automattic-cmp-optout', 'aws.amazon.com', 'rosbalt.ru', 'sourcepoint-top'],
    enablePrehide: false,
    enableCosmeticRules: true,
    enableGeneratedRules: true,
    enableHeuristicDetection: false,
    heuristicMode: 'off',
    enableHeuristicHitTest: false,
    enablePopupMutationObserver: false,
    detectRetries: 20,
    isMainWorld: false,
    prehideTimeout: 2000,
    visualTest: false,
    performanceLoggingEnabled: false,
    heuristicPopupSearchTimeout: 100,
    logs: { lifecycle: false, rulesteps: false, detectionsteps: false, evals: false, errors: false, messages: false, waits: false },
  });
  assert.deepEqual(structuredClone(C.build(true)), expected(true));
  assert.deepEqual(structuredClone(C.build(false)), expected(false));
  assert.equal(C.build(undefined).enabled, false);
  assert.deepEqual([...C.DISABLED_CMPS], expected(true).disabledCmps);
});

test('isSourcepointFrameUrl follows the vendored detectCmp', () => {
  const cases = [
    ['https://ccpa-notice.sp-prod.net/?message_id=7', true],
    ['https://ccpa-notice.sp-prod.net/', false],
    ['https://ccpa-pm.sp-prod.net/', true],
    ['https://cdn.example/privacy-manager/index.html?requestUUID=1', true],
    ['https://cdn.example/ccpa_pm/index.html?consentUUID=1', true],
    ['https://cdn.example/us_pm/index.html?message_id=1', true],
    ['https://cdn.example/index.html?consentUUID=', true], // present, though empty
    ['https://cdn.example/other/index.html?message_id=1', false],
    ['https://cdn.example/index.htm?message_id=1', false],
    ['https://cdn.example/index.html?id=1#message_id', false],
    ['about:blank', false],
    ['not a url', false],
  ];
  for (const [url, expected] of cases) assert.equal(C.isSourcepointFrameUrl(url), expected, url);
});
