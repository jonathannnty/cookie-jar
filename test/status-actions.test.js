// The status buttons' messages (CookieJarActions): each button sends the message the popup
// sends, here and on the full page's This site view.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/load.js';

const { CookiePrefs, CookieJarRows: R, CookieJarActions: A } = loadScripts(
  ['utils/prefs.js', 'utils/pref-rows.js', 'utils/status-copy.js', 'utils/status-actions.js'],
  {}, ['CookiePrefs', 'CookieJarRows', 'CookieJarActions']);

// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => JSON.parse(JSON.stringify(value));
const STATUS = { site: 'zara.com', url: 'https://zara.com/', incognito: false };

// A harness: sent messages (log), answered by type from replies; save applies each change
// to prefs and records the result; ask records the question and answers answer.
function harness({ replies = {}, status = STATUS, prefs = {}, saveOk = true, answer = null } = {}) {
  const h = { log: [], sent: [], saved: [], asked: [], answer };
  const base = plain(CookiePrefs.mergePrefs(prefs));
  const actions = A.create({
    send: async (msg) => { h.log.push(msg.type); h.sent.push(plain(msg)); return replies[msg.type]; },
    tabId: () => 7,
    status: () => status,
    save: async (change) => {
      if (!saveOk) return false;
      h.log.push('save');
      h.saved.push(plain(change(base)));
      return true;
    },
    ask: async (text, answers) => { h.log.push('ask'); h.asked.push({ text, answers: plain(answers) }); return h.answer; },
    beforeAsk: () => h.log.push('beforeAsk'),
  });
  return { h, actions, base };
}

test('each status action sends the message the popup sends, and says whether it was done', async () => {
  const cases = [
    ['resume-now', undefined, { type: 'UNSNOOZE' }],
    ['resume', undefined, { type: 'RESUME_SITE', tabId: 7, site: 'zara.com', incognito: false }],
    ['turn-back-on', 'auto-reloads', { type: 'TURN_BACK_ON', tabId: 7, reason: 'auto-reloads' }],
    ['not-signing-in', 'signin-hold', { type: 'TURN_BACK_ON', tabId: 7, reason: 'signin-hold' }],
    ['not-in-call', 'live-session', { type: 'TURN_BACK_ON', tabId: 7, reason: 'live-session' }],
    ['turn-back-on-now', 'presenting', { type: 'TURN_BACK_ON', tabId: 7, reason: 'presenting' }],
    ['clear-and-reload', undefined, { type: 'RESET_SITE', tabId: 7 }],
    ['reload-tab', undefined, { type: 'RELOAD_TAB', tabId: 7 }],
  ];
  for (const [action, reason, message] of cases) {
    for (const [reply, expected] of [[{ ok: true }, true], [{ ok: false }, false], [undefined, false]]) {
      const { h, actions } = harness({ replies: { [message.type]: reply } });
      assert.equal(await actions[action](reason), expected, `${action} ${JSON.stringify(reply)}`);
      assert.deepEqual(h.sent, [message], action);
    }
  }
});

test("Run on local sites, Turn on and the banners' Turn on write what the popup's switches write", async () => {
  assert.equal(A.QUIET, 'quiet');
  const local = harness();
  assert.equal(await local.actions['run-on-local-sites'](), true);
  assert.equal(local.h.saved[0].runOnLocalSites, true);
  assert.deepEqual(local.h.sent, []);

  const off = harness({ prefs: { autoApply: false } });
  assert.equal(await off.actions['turn-on'](), true);
  assert.equal(off.h.saved[0].autoApply, true);
  assert.deepEqual(off.h.log, ['save', 'APPLY_PREFS']);
  assert.deepEqual(off.h.sent, [{ type: 'APPLY_PREFS', url: 'https://zara.com/', tabId: 7 }]);

  const on = harness({ prefs: { autoApply: true } });
  assert.equal(await on.actions['turn-on'](), true);
  assert.deepEqual(on.h.saved[0], plain(R.withChange('trackers', true, on.base)));

  const banners = harness({ prefs: { autoConsent: { enabled: false } } });
  assert.equal(await banners.actions['banners-on'](), true);
  assert.deepEqual(banners.h.saved[0], plain(R.withChange('banners', true, banners.base)));
  assert.equal(banners.h.saved[0].autoConsent.enabled, true);
  assert.deepEqual(banners.h.sent, []);

  const failed = harness({ saveOk: false });
  assert.equal(await failed.actions['turn-on'](), false);
  assert.deepEqual(failed.h.sent, []);

  const noPage = harness({ status: null });
  assert.equal(await noPage.actions['turn-on'](), true);
  assert.equal(noPage.h.saved.length, 1);
  assert.deepEqual(noPage.h.sent, []);
});

// The full page's This site view has no status for a closed or incognito tab, or one it
// could not read (task-8-additions item 1).
test('Resume with no status resolves false and sends nothing', async () => {
  const { h, actions } = harness({ status: null, replies: { RESUME_SITE: { ok: true } } });
  assert.equal(await actions.resume(), false);
  assert.deepEqual(h.log, []);
});

test('Choose again with no status resolves false, and sends and asks nothing', async () => {
  const { h, actions } = harness({ status: null, replies: { CHOOSE_AGAIN: { ok: true }, RELOAD_TAB: { ok: true } }, answer: 'reload' });
  assert.equal(await actions['choose-again'](), false);
  assert.deepEqual(h.log, []);
});

test('Choose again sends CHOOSE_AGAIN, asks whether to reload, and reloads only on Reload page', async () => {
  const question = 'Banners on zara.com are left to you now. Reload the page to answer its banner yourself.';
  const answers = [{ label: 'Reload page', value: 'reload', main: true }, { label: 'Done', value: 'done' }];

  const reload = harness({ replies: { CHOOSE_AGAIN: { ok: true }, RELOAD_TAB: { ok: true } }, answer: 'reload' });
  assert.equal(await reload.actions['choose-again'](), 'quiet');
  assert.deepEqual(reload.h.log, ['CHOOSE_AGAIN', 'beforeAsk', 'ask', 'RELOAD_TAB']);
  assert.deepEqual(reload.h.sent, [{ type: 'CHOOSE_AGAIN', site: 'zara.com', tabId: 7 }, { type: 'RELOAD_TAB', tabId: 7 }]);
  assert.deepEqual(reload.h.asked, [{ text: question, answers }]);

  for (const answer of ['done', null]) {
    const h = harness({ replies: { CHOOSE_AGAIN: { ok: true } }, answer });
    assert.equal(await h.actions['choose-again'](), 'quiet');
    assert.deepEqual(h.h.log, ['CHOOSE_AGAIN', 'beforeAsk', 'ask'], String(answer));
  }

  const refused = harness({ replies: { CHOOSE_AGAIN: { ok: false } } });
  assert.equal(await refused.actions['choose-again'](), false);
  assert.deepEqual(refused.h.asked, []);

  const full = harness({ replies: { CHOOSE_AGAIN: { ok: true, synced: false } }, answer: 'done' });
  await full.actions['choose-again']();
  assert.equal(full.h.asked[0].text,
    'Banners on zara.com are left to you now. It is kept on this device only: sync is full. Reload the page to answer its banner yourself.');
});
