// What the engine did to a page (src/autoconsent/acts.js): its reports say hidOnly when it
// hid the banner and nothing answered it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers/load.js';
import { SETTINGS_CLICKS, hidingStyle, watchActs } from '../src/autoconsent/acts.js';

// The engine's page actions, as DomActions has them: a click is async and answers whether it
// reached an element (missing: the selectors that reach none); hide writes the engine's style.
function setup({ missing = [] } = {}) {
  const style = { textContent: '' };
  const clicks = [];
  const actions = {
    async click(selector, all) { clicks.push([selector, all]); return !missing.includes(selector); },
    async clickElement() { return true; },
    async waitForThenClick(selector) { return this.click(selector); },
    hide(selector) { style.textContent += `${selector} { display: none !important; z-index: -1 !important; } `; return true; },
    setStyle: () => true,
    addStyle: () => true,
  };
  const acts = watchActs(actions, () => hidingStyle({
    querySelectorAll: (selector) => (selector === 'style#autoconsent-css-rules' && style.textContent ? [style] : []),
  }));
  acts.received({ type: 'optOut' });
  const hidOnly = () => ['optOutResult', 'autoconsentDone'].map((type) => acts.marked({ type, cmp: 'x' }).hidOnly === true);
  return { style, clicks, actions, acts, hidOnly };
}
const YES = [true, true];
const NO = [false, false];

test('a hide alone is hidOnly, on both reports and no other message', () => {
  const { actions, acts, hidOnly } = setup();
  actions.hide('#banner');
  assert.deepEqual(hidOnly(), YES);
  assert.deepEqual(acts.marked({ type: 'popupFound', cmp: 'x' }), { type: 'popupFound', cmp: 'x' });
});

test('a click that reached an element answers, before or after the hide', async () => {
  for (const name of ['click', 'clickElement', 'waitForThenClick']) {
    const before = setup();
    assert.equal(await before.actions[name]('#reject'), true, name);
    before.actions.hide('#banner');
    assert.deepEqual(before.hidOnly(), NO, name);
    const after = setup();
    after.actions.hide('#banner');
    await after.actions[name]('#reject');
    assert.deepEqual(after.hidOnly(), NO, name);
  }
});

test('a click that found nothing does not answer', async () => {
  const { actions, hidOnly } = setup({ missing: ['#reject'] });
  assert.equal(await actions.waitForThenClick('#reject'), false);
  actions.hide('#banner');
  assert.deepEqual(hidOnly(), YES);
});

// TrustArc-top: a dead "reject" button, then the style written past domActions, then the
// settings, whose decline button may not be there. Evidon and consentmanager.net are alike.
test('a click that only opens the settings does not answer, nor does a dead one before it; the decline click after it does', async () => {
  const { style, actions, hidOnly } = setup();
  await actions.click('#truste-consent-required');
  style.textContent = '#truste-consent-track { display: none !important; }';
  assert.equal(await actions.click('#truste-show-consent'), true);
  assert.deepEqual(hidOnly(), YES);
  await actions.click(['.truste_popframe', '.trustarc-declineall-btn']);
  assert.deepEqual(hidOnly(), NO);

  const gone = setup({ missing: ['#truste-show-consent'] });
  await gone.actions.click('#truste-consent-required');
  gone.actions.hide('#truste-consent-track');
  await gone.actions.click('#truste-show-consent');
  assert.deepEqual(gone.hidOnly(), YES, 'settings that are not there');
});

test('each settings click does not answer', async () => {
  for (const selector of ['#truste-show-consent', '#_evidon-option-button', '.cmpboxbtncustom', '.cmptdchoice > a[aria-checked=true]', ".alert:has(.accept-cookies) a[href='/account/cookies']"]) {
    const { actions, hidOnly } = setup();
    actions.hide('#banner');
    await actions.waitForThenClick(selector);
    assert.deepEqual(hidOnly(), YES, selector);
  }
});

test('a watched click passes on all its arguments', async () => {
  const { actions, clicks } = setup();
  await actions.click('.toggle', true);
  assert.deepEqual(clicks, [['.toggle', true]]);
});

test("every settings click is one the engine's own code or rules make", () => {
  const dir = path.join(ROOT, 'node_modules/@duckduckgo/autoconsent');
  const code = fs.readdirSync(path.join(dir, 'lib/cmps')).map((file) => fs.readFileSync(path.join(dir, 'lib/cmps', file), 'utf8')).join('\n');
  const rules = fs.readFileSync(path.join(dir, 'rules/rules.json'), 'utf8');
  for (const selector of SETTINGS_CLICKS) assert.ok(code.includes(`'${selector}'`) || rules.includes(JSON.stringify(selector)), selector);
});

test('a snippet that returned true answers; one that returned false does not', () => {
  for (const [result, expected] of [[true, NO], [false, YES]]) {
    const { actions, acts, hidOnly } = setup();
    actions.hide('#banner');
    acts.received({ type: 'evalResp', id: '1', result });
    assert.deepEqual(hidOnly(), expected, String(result));
  }
});

test('a style hides only with a hiding declaration', () => {
  for (const [css, expected] of [['#b { display: none !important }', YES], ['#b{visibility:hidden}', YES], ['body { overflow: auto }', NO]]) {
    const { style, hidOnly } = setup();
    style.textContent = css;
    assert.deepEqual(hidOnly(), expected, css);
  }
  for (const [name, css, expected] of [['addStyle', 'visibility: hidden', YES], ['setStyle', 'opacity: 0', YES], ['setStyle', 'overflow: auto', NO]]) {
    const { actions, hidOnly } = setup();
    actions[name]('#b', css);
    assert.deepEqual(hidOnly(), expected, `${name} ${css}`);
  }
});

test('each optOut starts anew, and nothing done is not a hide', async () => {
  const { actions, acts, hidOnly } = setup();
  assert.deepEqual(hidOnly(), NO, 'nothing done');
  await actions.click('#reject');
  actions.hide('#banner');
  assert.deepEqual(hidOnly(), NO);
  acts.received({ type: 'optOut' });
  assert.deepEqual(hidOnly(), YES, 'still hidden, and this time nothing answered');
});
