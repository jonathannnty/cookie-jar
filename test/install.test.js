// Install (stories H1, A4): an install writes nothing, and only a true first install gets
// the welcome page, 5 s later and in the background; otherwise the popup's first-open
// view welcomes the person. An update marks that view as seen. No keyboard shortcut is
// suggested. Driven through background.js's listeners against the chrome stub and the
// fake clock.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadBackground, ROOT } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';

// Values from the vm are copied into this realm before deepEqual.
const plain = (value) => structuredClone(value);
// Lets every queued promise chain finish.
const flush = () => new Promise((resolve) => setImmediate(resolve));

const INSTALL = { reason: 'install' };
const UPDATE = { reason: 'update', previousVersion: '1.1.2' };
const WELCOME = { url: 'chrome-extension://cookiejar-test/fullpage/fullpage.html', active: false };
const NORMAL = { id: 1, state: 'normal', incognito: false };

// A worker whose startup work is done. windows: what chrome.windows.getAll gives; tabs: the
// tabs open; sync, local: what storage holds when the worker starts.
async function started({ windows = [NORMAL], tabs = [], sync = {}, local = {} } = {}) {
  const clock = createClock();
  const chrome = createChrome({ clock });
  Object.assign(chrome._.storage.sync, plain(sync));
  Object.assign(chrome._.storage.local, plain(local));
  for (const w of windows) chrome._.addWindow(w);
  for (const t of tabs) chrome._.addTab(t);
  const bg = loadBackground({ chrome, clock });
  bg.get('CJState').now = clock.now;
  await bg.get('CJState').ready;
  await flush();
  const calls = (api) => chrome._.calls.filter((c) => api.test(c.api));
  return {
    clock,
    chrome,
    // runtime.onInstalled through background.js's listener.
    async installed(details) {
      await chrome._.emit('runtime.onInstalled', details);
      await flush();
    },
    // The tabs opened so far, as tabs.create was given them.
    opened: () => calls(/^tabs\.create$/).map((c) => plain(c.args[0])),
    // The writes to sync storage so far.
    syncWrites: () => calls(/^storage\.sync\.(set|remove|clear)$/).map((c) => c.api),
    // The writes of local `notices` so far.
    noticeWrites: () => calls(/^storage\.local\.set$/).filter((c) => 'notices' in c.args[0]).length,
    notices: () => plain(chrome._.storage.local.notices),
  };
}

test('install writes nothing to sync', async () => {
  const h = await started();
  await h.installed(INSTALL);
  await h.clock.advance(6000);
  assert.deepEqual(h.syncWrites(), []);
  assert.deepEqual(h.chrome._.storage.sync, {});
});

test('fresh install opens the welcome page in the background after 5 s', async () => {
  const h = await started();
  await h.installed(INSTALL);
  await h.clock.advance(4999);
  assert.deepEqual(h.opened(), [], 'nothing opens before 5 s');
  assert.equal(h.notices(), undefined);
  await h.clock.advance(1);
  assert.deepEqual(h.opened(), [WELCOME]);
  assert.deepEqual(h.notices(), { firstOpen: 'shown' }, "the popup's first-open view does not welcome the person again");
});

// An install, then settings from another device arriving through sync 2 s later, then
// the 5 s check.
async function syncedAfterInstall(settings) {
  const h = await started();
  await h.installed(INSTALL);
  await h.clock.advance(2000);
  await h.chrome.storage.sync.set(settings);
  await h.clock.advance(3000);
  return h;
}

test('synced preferences arriving means no welcome page', async () => {
  const h = await syncedAfterInstall({ preferences: { mode: 'advanced' } });
  assert.deepEqual(h.opened(), []);
  assert.equal(h.notices(), undefined, 'the popup shows its first-open view');
});

test('synced paused sites alone mean no welcome page', async () => {
  const h = await syncedAfterInstall({ pausedSites: ['a.com'] });
  assert.deepEqual(h.opened(), []);
  assert.equal(h.notices(), undefined, 'the popup shows its first-open view');
});

test('synced custom rules alone mean no welcome page', async () => {
  const h = await syncedAfterInstall({
    customRules: { domains: [{ domain: 'a.com', overrides: { tracking: true } }], maxAgeDays: null, blockedPatterns: [] },
  });
  assert.deepEqual(h.opened(), []);
  assert.equal(h.notices(), undefined, 'the popup shows its first-open view');
});

test('a fullscreen or locked-fullscreen window means no welcome page', async () => {
  const FULLSCREEN = { id: 2, state: 'fullscreen', incognito: false };
  // ChromeOS's locked fullscreen, which exam and quiz apps use.
  const LOCKED = { id: 1, state: 'locked-fullscreen', incognito: false };
  for (const windows of [[{ ...FULLSCREEN, id: 1 }], [NORMAL, FULLSCREEN], [LOCKED]]) {
    const label = windows.map((w) => w.state).join(', ');
    const h = await started({ windows });
    await h.installed(INSTALL);
    await h.clock.advance(5000);
    assert.deepEqual(h.opened(), [], label);
    assert.equal(h.notices(), undefined, `${label}: the popup shows its first-open view`);
  }
});

// Spec 5.11: nor while a live session is known. The worker's first start re-injects
// content.js into the open tabs, and its start scan reports a call already running: the
// welcome page's 5 s wait gives it the time.
test('A4: no welcome tab while a live session is known', async () => {
  const call = { id: 5, windowId: 1, active: true, incognito: false, url: 'https://meet.example/room' };
  const h = await started({ tabs: [call] });
  await h.installed(INSTALL);
  await h.clock.advance(2000);
  await h.chrome._.emit('runtime.onMessage', { type: 'LIVE_STATE', active: true, kinds: ['media'], display: false },
    { tab: plain(call), frameId: 0, documentId: 'D5', url: call.url, documentLifecycle: 'active' });
  await flush();
  await h.clock.advance(3000);
  assert.deepEqual(h.opened(), []);
  assert.equal(h.notices(), undefined, 'the popup shows its first-open view');
});

test('first-open view already seen means no welcome page', async () => {
  const h = await started();
  await h.installed(INSTALL);
  await h.clock.advance(3000);
  // The person opened the popup and pressed [Got it].
  await h.chrome.storage.local.set({ notices: { firstOpen: 'shown' } });
  await h.clock.advance(2000);
  assert.deepEqual(h.opened(), []);
  assert.deepEqual(h.notices(), { firstOpen: 'shown' });
});

test('update marks the first-open view as seen', async () => {
  const h = await started();
  await h.installed(UPDATE);
  assert.deepEqual(h.notices(), { firstOpen: 'shown' });
  await h.clock.advance(6000);
  assert.deepEqual(h.opened(), [], 'an update opens nothing');

  // Seen already: nothing changes.
  const notices = { firstOpen: 'shown', bannersVisible: 'shown' };
  const seen = await started({ local: { notices } });
  await seen.installed(UPDATE);
  assert.deepEqual(seen.notices(), notices);
  assert.equal(seen.noticeWrites(), 0, 'nothing written');

  // Task 11's notice is unaffected: with auto-reject off, it is queued as well.
  const off = await started({ sync: { preferences: { autoConsent: { enabled: false } } } });
  await off.installed(UPDATE);
  assert.deepEqual(off.notices(), { firstOpen: 'shown', bannersVisible: 'pending' });
});

test('manifest has no suggested shortcut', () => {
  const m = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
  assert.equal(m.commands._execute_action.suggested_key, undefined);
  assert.deepEqual(m.commands._execute_action, { description: 'Open Cookie Jar' });
});
