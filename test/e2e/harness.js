// Scenario harness: loads the extension into Chromium and reads the worker's
// per-tab records (chrome.storage.session `tabs`) to know when the engine is done.
import { chromium } from 'playwright';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { listShipped } from '../../scripts/ship-list.mjs';
import { killCommand } from './kill-command.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const POLL_MS = 200;
// How long cleanup waits for the browser to close before it moves on.
const CLOSE_TIMEOUT_MS = 15000;
// Extension dirs made by prepareExtension, each with the git ref it holds (null for the
// working tree). The launch that uses one removes it on close, so prepare a fresh dir
// for each launch.
const prepared = new Map();

const removeDir = (dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });

// `git archive <ref> | tar -xf -`, with tar running inside dir: Git Bash's GNU tar
// reads a drive-letter path (C:\...) as a remote host, so no path is passed to it.
function extractRef(ref, dir) {
  return new Promise((resolve, reject) => {
    const git = spawn('git', ['archive', '--format=tar', ref], { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'] });
    const tar = spawn('tar', ['-xf', '-'], { cwd: dir, stdio: ['pipe', 'ignore', 'pipe'] });
    const stderr = [];
    git.stderr.on('data', (d) => stderr.push(String(d)));
    tar.stderr.on('data', (d) => stderr.push(String(d)));
    tar.stdin.on('error', () => {}); // EPIPE if tar exits early; its exit code reports why
    git.stdout.pipe(tar.stdin);
    let running = 2;
    let failed = false;
    const fail = (err) => { if (!failed) { failed = true; reject(err); } };
    const exited = (name) => (code) => {
      if (code !== 0) fail(new Error(`${name} exited with ${code} extracting ${ref}: ${stderr.join('').trim()}`));
      else if (--running === 0 && !failed) resolve();
    };
    git.on('error', fail);
    tar.on('error', fail);
    git.on('close', exited('git archive'));
    tar.on('close', exited('tar'));
  });
}

// A temp dir holding the extension: the working tree's shipped files, or the
// whole tree of a git ref.
export async function prepareExtension({ ref } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cj-ext-'));
  try {
    if (ref) {
      await extractRef(ref, dir);
    } else {
      for (const file of listShipped(REPO)) {
        const target = path.join(dir, file);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.copyFileSync(path.join(REPO, file), target);
      }
    }
  } catch (err) {
    removeDir(dir);
    throw err;
  }
  prepared.set(dir, ref || null);
  return dir;
}

// Kills every process started with this profile (--user-data-dir=<profile>): the browser
// and its children. A Chromium that ignores context.close() would otherwise stay up and
// keep the test run from ever exiting. Playwright gives no pid for a persistent context,
// so the unique profile dir finds them. Best effort; it never throws.
export function killBrowser(profile) {
  try {
    const command = killCommand(profile);
    if (!command) return;
    const { cmd, args, env } = command;
    spawnSync(cmd, args, { env: { ...process.env, ...env }, stdio: 'ignore', timeout: 30000 });
  } catch {
    // nothing more to do
  }
}

// context.close(), or a rejection once it has taken CLOSE_TIMEOUT_MS: a stuck Chromium
// shutdown must not hang the run. On that timeout the browser is killed, so the run ends.
function closeContext(context, profile) {
  if (!context) return undefined;
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      killBrowser(profile);
      reject(new Error(`context.close() did not finish within ${CLOSE_TIMEOUT_MS} ms; the browser was killed`));
    }, CLOSE_TIMEOUT_MS);
  });
  return Promise.race([context.close(), timeout]).finally(() => clearTimeout(timer));
}

// Closes the browser, then removes the profile and the prepared extension dir. It never
// throws, so cleanup can't fail or mask a scenario: every step runs, and any failures
// (a close that hangs included) are warned about once. A temp dir left behind (a
// Windows file lock) is acceptable.
async function cleanUp(context, profile, extensionDir) {
  const errors = [];
  const steps = [
    () => closeContext(context, profile),
    () => removeDir(profile),
    () => { if (prepared.delete(extensionDir)) removeDir(extensionDir); },
  ];
  for (const step of steps) {
    try {
      await step();
    } catch (err) {
      errors.push(err);
    }
  }
  if (errors.length) console.warn(`harness cleanup failed: ${errors.map((err) => err?.message ?? err).join('; ')}`);
}

// The browser's host-resolver rules: *.test is the fixture server (127.0.0.1), localhost and
// 127.0.0.1 are themselves, and every other name is not found, so no scenario reaches the
// network (plan line 77), whatever a page or the extension asks for.
export const HOST_RULES = ['MAP *.test 127.0.0.1', 'MAP * ~NOTFOUND', 'EXCLUDE 127.0.0.1', 'EXCLUDE localhost'];

// Chromium (new headless) with a temp profile, under HOST_RULES.
// Playwright turns the back/forward cache off; bfcache: true keeps it on.
// In a working-tree build (not one from a ref, such as 1.1.2), the popup's first-open
// view is marked as seen as soon as the worker is up, so the welcome page that a fresh
// install may open 5 s later (CJLifecycle) cannot open during a scenario; firstRun:
// true leaves the profile as a fresh install has it.
// Resolves once the worker has done its startup work (CJState.ready; a build before it,
// such as 1.1.2, has none). That first start marks the open web tabs unknown, so a page
// opened before it is done could stand down. waitReady: false resolves without waiting,
// for a scenario about pages that load during that start.
// open: a URL the browser's first tab starts loading at once, before the worker is
// acquired, so the page is open when the worker first starts. Launch then also waits
// for it to load, and gives that tab as `page` (null without open).
// args: more Chromium flags (the fake media devices, say), but no --host-resolver-rules:
// Chrome keeps only the last of that flag, so a spec's own would drop HOST_RULES.
// hostRules: more host-resolver rules ('MAP github.com ~NOTFOUND', say), put before
// HOST_RULES, so that they come first.
// close() closes the browser and removes the profile and the prepared extension dir;
// it never throws (see cleanUp).
export async function launch({
  extensionDir, withExtension = true, bfcache = false, firstRun = false, waitReady = true, open = null, args: extraArgs = [],
  hostRules = [],
} = {}) {
  if (withExtension && !(extensionDir && fs.existsSync(path.join(extensionDir, 'manifest.json')))) {
    throw new Error(`No manifest.json in ${extensionDir}: each launch needs a fresh dir from prepareExtension()`);
  }
  if (extraArgs.some((arg) => arg.startsWith('--host-resolver-rules'))) {
    throw new Error('A spec gives its host-resolver rules as hostRules: a flag of its own would drop the harness\'s');
  }
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'cj-profile-'));
  const args = [`--host-resolver-rules=${[...hostRules, ...HOST_RULES].join(', ')}`, ...extraArgs];
  if (withExtension) args.unshift(`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`);
  const options = { channel: 'chromium', headless: true, args };
  if (bfcache) options.ignoreDefaultArgs = ['--disable-back-forward-cache'];
  let context;
  let sw = null;
  let page = null;
  try {
    context = await chromium.launchPersistentContext(profile, options);
    const opening = open ? openFirstTab(context, open) : null;
    opening?.catch(() => {}); // awaited below; this only keeps an early failure from going unhandled
    if (withExtension) {
      sw = context.serviceWorkers()[0] ?? await context.waitForEvent('serviceworker');
      if (!firstRun && !prepared.get(extensionDir)) {
        await sw.evaluate(() => chrome.storage.local.set({ notices: { firstOpen: 'shown' } }));
      }
      if (waitReady) await sw.evaluate(() => (typeof CJState === 'undefined' ? undefined : CJState.ready));
    }
    page = await opening;
  } catch (err) {
    // Clean up everything, but report the launch failure, not a cleanup failure.
    await cleanUp(context, profile, extensionDir);
    throw err;
  }
  return {
    context,
    sw,
    extensionId: sw ? new URL(sw.url()).host : null,
    page,
    close: () => cleanUp(context, profile, extensionDir),
  };
}

// The browser's first tab, once it has loaded url. The navigation starts as soon as the
// tab is there.
async function openFirstTab(context, url) {
  const page = context.pages()[0] ?? await context.newPage();
  await page.goto(url);
  return page;
}

// The Chrome tab id of a page, matched by URL. If several tabs show the URL,
// the newest (highest id) wins.
export async function tabIdOf(sw, page) {
  const url = page.url();
  const deadline = Date.now() + 10000;
  for (;;) {
    const ids = await sw.evaluate(
      async (u) => (await chrome.tabs.query({})).filter((t) => t.url === u).map((t) => t.id),
      url,
    );
    if (ids.length) return Math.max(...ids);
    if (Date.now() >= deadline) throw new Error(`No tab shows ${url}`);
    await sleep(100);
  }
}

// Moves the worker's clock (CJState.now) forward by ms, on top of any earlier shift, so a
// scenario can outlast a long hold without waiting for it. Timers the worker has set still
// run on real time: what expires is seen at its next read. A worker restart undoes it.
export function shiftClock(sw, ms) {
  return sw.evaluate((by) => {
    if (!self.__cjUnshiftedNow) self.__cjUnshiftedNow = CJState.now;
    self.__cjClockShift = (self.__cjClockShift || 0) + by;
    CJState.now = () => self.__cjUnshiftedNow() + self.__cjClockShift;
  }, ms);
}

// The tab's record from chrome.storage.session `tabs`, or null.
export function readTab(sw, tabId) {
  return sw.evaluate(async (id) => {
    const { tabs } = await chrome.storage.session.get('tabs');
    return (tabs && tabs[String(id)]) || null;
  }, tabId);
}

// Polls the record every 200 ms until predicate(record) is true; predicate may be
// async and is not called while there is no record yet.
export async function waitForState(sw, tabId, predicate, { timeout = 45000 } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const tab = await readTab(sw, tabId);
    if (tab && await predicate(tab)) return tab;
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeout} ms waiting on tab ${tabId}; last record: ${JSON.stringify(tab)}`);
    }
    await sleep(POLL_MS);
  }
}

// Resolves once the top document has an engine entry, every doc with an engine
// entry is settled (judged in the worker), and the record has not changed for
// stableMs. Docs without an engine entry are ignored.
export function waitForSettled(sw, tabId, { timeout = 45000, stableMs = 1000 } = {}) {
  let snapshot = null;
  let unchangedSince = 0;
  return waitForState(sw, tabId, async (tab) => {
    const json = JSON.stringify(tab);
    if (json !== snapshot) {
      snapshot = json;
      unchangedSince = Date.now();
    }
    if (Date.now() - unchangedSince < stableMs) return false;
    const top = tab.topDocumentId ? tab.docs[tab.topDocumentId] : null;
    if (!top || !top.engine) return false;
    const engines = Object.values(tab.docs).map((doc) => doc.engine).filter(Boolean);
    return sw.evaluate(
      (list) => list.every((engine) => CookieJarEngineState.isSettled(engine, Date.now())),
      engines,
    );
  }, { timeout });
}

// ── Updates and reloads (stories H1, H2) ───────────────────────────────────
// The block in the <style> elements 1.1.2 added to pages.
export const HIDE_BLOCK = '{display:none !important;visibility:hidden !important;opacity:0 !important;pointer-events:none !important;}';
// An app whose root (#root) carries a cookie-ish class: 1.1.2 hides it with inline styles.
export const ROOT_PAGE = '/root-classes.html?cls=show-cookie-banner&on=root';

// Chromium disables an unpacked extension that reloads itself unless developer mode
// is on, as it is for anyone who loads one by hand.
export async function developerMode(context) {
  const page = await context.newPage();
  try {
    await page.goto('chrome://extensions/');
    await page.evaluate(() => chrome.developerPrivate.updateProfileConfiguration({ inDeveloperMode: true }));
  } finally {
    await page.close();
  }
}

// Reloads the extension and resolves with its new worker. The extension's own pages (the
// first-run tab) close first, and the worker calls chrome.runtime.reload() once this
// evaluate has returned: else Chromium can start the new worker in the old one's renderer
// process, and then refuses every extension API call from it ("No SW"). With mark, the old
// worker first stores Date.now() under that chrome.storage.local key, so that a spec can
// time from the reload itself.
export async function reloadExtension(context, sw, { mark = null } = {}) {
  for (const page of context.pages()) if (page.url().startsWith('chrome-extension://')) await page.close();
  const next = context.waitForEvent('serviceworker', { timeout: 20000 });
  await sw.evaluate((key) => {
    setTimeout(async () => {
      try {
        if (key) await chrome.storage.local.set({ [key]: Date.now() });
      } finally {
        chrome.runtime.reload();
      }
    }, 100);
  }, mark);
  return next;
}

// An update's files: the extension in dir (one from prepareExtension) becomes the working
// tree's shipped files. Chrome then reloads it (reloadExtension), and the new worker gets
// onInstalled 'update'.
export function copyWorkingTree(dir) {
  for (const entry of fs.readdirSync(dir)) removeDir(path.join(dir, entry));
  for (const file of listShipped(REPO)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.copyFileSync(path.join(REPO, file), path.join(dir, file));
  }
}

// 1.1.2's <style> elements in the page.
export const legacyStyles = (page) => page.evaluate((block) => (
  [...document.querySelectorAll('style:not([id])')].filter((s) => s.textContent.includes(block)).length), HIDE_BLOCK);

// Whether 1.1.2's stylesheet (insertCSS, origin USER) still hides a cookie banner: a new
// element with a class it hides, measured at once, before 1.1.2's leftover script can
// hide it with inline styles. Read once no 1.1.2 <style> element is left in the page.
export const sheetHides = (page) => page.evaluate(() => {
  const probe = document.createElement('div');
  probe.className = 'cookie-banner';
  document.body.appendChild(probe);
  const hidden = getComputedStyle(probe).display === 'none';
  probe.remove();
  return hidden;
});

export const badgeOf = (sw, tabId) => sw.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId);

// Polls the tab's badge text until ok(text); the badge follows a record change a moment later.
export async function waitForBadge(sw, tabId, ok, timeout = 5000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const text = await badgeOf(sw, tabId);
    if (ok(text)) return text;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting on the badge of tab ${tabId}; it reads ${JSON.stringify(text)}`);
    await sleep(100);
  }
}

// ── The popup ──────────────────────────────────────────────────────────────
// The popup, as a page in an inactive tab of the window whose active tab is page's, once
// its status line shows; ctx is launch's. The caller closes it.
export async function openPopup(ctx, page) {
  await page.bringToFront();
  const opened = ctx.context.waitForEvent('page', { predicate: (p) => p.url().endsWith('/popup/popup.html') });
  await ctx.sw.evaluate(() => chrome.tabs.create({ url: chrome.runtime.getURL('popup/popup.html'), active: false }));
  const popup = await opened;
  await popup.waitForSelector('#statusRows .status-row');
  return popup;
}

// The status line's texts, top first.
export const statusOf = (popup) => popup.locator('#statusRows .status-text').allTextContents();
