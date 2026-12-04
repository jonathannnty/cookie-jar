# Do No Harm, Phase 1 ("stop the harm") Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cookie Jar never again breaks a page it does not understand. It acts only on recognised consent platforms, and only after its own checks say yes. It stands down on sign-in pages, local sites, paused sites and tabs it cannot see. It notices when its own action left a page covered or locked, and every state is explained in the popup.

**Architecture:**
- **Engine.** The vendored DuckDuckGo engine runs detect-only (`autoAction: null`). The service worker sends `optOut` itself, after one policy decision (`utils/policy.js`) and a typing check.
- **Pure modules.** Every decision lives in a pure `utils/` module that is unit-tested with `node:test` and `vm`.
- **Worker wiring.** `worker/*.js` classic scripts wire Chrome events to those modules. They write state through one serialized writer.
- **`content.js`.** It becomes a read-only signal script.
- **Scenarios.** Playwright scenarios run the real extension against fixture pages and wait for each frame's engine to reach a terminal state.

**Tech Stack:**
- Chrome MV3 classic scripts (`'use strict'`, IIFE namespaces, `importScripts`).
- Vendored engines, bundled with esbuild into IIFE globals: `@duckduckgo/autoconsent` 18.14.0 and `tldts` 7.6.4.
- Node 24 `node:test` + `vm` for unit tests.
- The Playwright library (installed 1.61) with `launchPersistentContext` for scenarios.
- GitHub Actions for CI.

**Spec:** `docs/superpowers/specs/2026-12-04-do-no-harm-design.md` (section 6, item 1 is this plan's scope). Scenario names come from
`docs/user-stories.md`; each story's "Check" names its test.

## Global Constraints

- **Platform.** Manifest V3, Chrome only. Permissions stay exactly: `cookies`, `activeTab`, `storage`, `tabs`, `scripting`, `webNavigation`, host `<all_urls>`. No `webRequest`, `alarms` or `notifications`.
- **Chrome Web Store policy.** All logic ships in the package. Only data may ever be fetched.
- **Code style.**
  - Classic scripts with `'use strict'` and global IIFE namespaces (`const X = (() => {...})()`). The service worker loads them with `importScripts`.
  - Only vendored engines are bundled, with esbuild. Tests use `node:test` and `vm`.
  - Commits use conventional prefixes (`feat|fix|docs|build|chore|refactor|test`).
  - The version stays `1.1.2` throughout this plan; the version bump is Phase 3.
- **Packaging.** `scripts/package.mjs` ships an allow-list (`FILES`, `DIRS`). New runtime files must sit under a shipped directory, or the lists must be extended.
- **Promises kept.** "No data collection", "no external API calls", "never signed out".
- **Service worker lifetime.**
  - Listeners are registered synchronously at top level, and each awaits a single `ready` promise.
  - `chrome.storage.session` is lost on any extension reload.
  - One serialized writer applies every state change.
  - All worker code reads time through `CJState.now()` and schedules with the global `setTimeout`, so tests can inject both.
- **The page rule.** Cookie Jar never writes the site's own styles. It only adds or removes the engine's own style elements (`style#autoconsent-*`) and lets the engine click. `content.js` and `utils/page-check.js` never write to the DOM.
- **Git.**
  - Work on `feat/do-no-harm` and commit locally only; never push.
  - Stage files by name; never `git add -A` or `git add .`. The tree holds the owner's own uncommitted deletions (`screenshots/stats-mockup.html`, `test-consent-banners.cjs`) and untracked `.claude/`, `.superpowers/` and `cookie-jar/`.
- **Copy.** The status-line texts and actions are fixed by spec section 5.9. They are pinned in Task 6 and must be used verbatim.

### Builder's calls that refine the spec

1. **Frame gating.** A sub-frame's `init` is enabled only if the engine's own `filterCompactRules(rules, {url, mainFrame: false})` returns at least one rule, or if the URL is a Sourcepoint frame URL. This replaces the build-time `utils/cmp-frames.generated.js` in spec section 5.4. It is the same rule set with nothing to drift, and Task 7 pins it with tests.
2. **`disabledCmps`** is `['healthline-media','pornhub-compact-cookie-banner','no-transit-consent','automattic-cmp-optout','aws.amazon.com']`. `cookie-notice` and `notice-cookie` are not in 18.14.0, and the lint requires every name to exist.
3. **The engine-rules lint** reads the engine's source rules in `node_modules/@duckduckgo/autoconsent/rules/{autoconsent,generated}/` and checks names against `compact-rules.json`. CI rebuilds `vendor/` and fails on a diff, so the two cannot disagree.
   - Measured on 18.14.0, the lint flags exactly `aws.amazon.com` and `automattic-cmp-optout` (generic `all: true` clicks) and `no-transit-consent` (utility-class detection on every site). All three are disabled.
4. **Worker files.** Service-worker code is split into `worker/*.js` classic scripts. `background.js` keeps only `importScripts` and listener registration. `worker/` is added to `DIRS`.
5. **New messages.**
   - `PAGE_EVENT {kind: 'prerender-activated' | 'pageshow-persisted'}` goes from `content.js` to the background.
   - `GET_PAGE_STATE` takes `{op: 'snapshot' | 'sample'}`.
6. **Per-site rules keep the field name `domain`.** It now holds a site, so devices still on 1.1.2, which match by hostname suffix, read migrated rules correctly.
7. **`minimum_chrome_version: "120"`.** Cookie reads with `partitionKey: {}` and `documentId` targeting need it.
8. **`perf-budget` tolerance.** It compares medians of 3 runs with a tolerance of 10% or 50 ms, whichever is larger, because single CI runs vary by more than 10%.
9. **Incognito context is passed explicitly.** Extension pages have no `sender.tab`, so the popup and Options pass `incognito: chrome.extension.inIncognitoContext` in pause messages.
10. **No status before the first report.** When a tab has no record yet, `GET_SITE_STATUS` probes it with `executeScript`. If the probe fails, the reason is `no-access`. If it succeeds, the tab is treated as `tab-unknown` and `content.js` is injected.

## Review Focus

1. **A frame that never answers `GET_INPUT_STATE`** (hung, navigating or excluded). The person expects the banner to be handled anyway. Each frame gets 500 ms; a silent frame counts as "no input". Test: Task 8 Step 1, `silent frame does not block optOut`.
2. **Pause then resume within milliseconds** (a double-click, or two popups). The person expects the last click to win, on every device. Test: Task 9 Step 1, `pause then resume without awaiting ends unpaused`.
3. **Unusual host spellings.** Expected: these are recognised as the same sites as their plain spellings, and local hosts as local.
   - `http://[::1]:3000/`, `[fd12::1]`, `LOCALHOST`, `localhost.`, `printer.local.`, `192.168.1.10:8080`.
   - Cookie domains with a leading dot (`.www.example.co.uk`).
   - Mixed case with ports (`https://Example.COM:8443/x`).

   Test: Task 5 Step 1, rows in `site table`.
4. **Secure-prefixed and partitioned cookies** (`__Host-`, `__Secure-`, CHIPS). The person expects them really deleted and counted only when gone. Chrome removes nothing if the URL scheme or the `partitionKey` is wrong, yet still returns details. Test: Task 13 Step 1, `removal targets the cookie exactly` and `counts only a confirmed deletion`.
5. **Documents without a `body`** (a top-level SVG or XML document). The person expects no extension errors there. The page checks answer "not covered, not locked". Test: Task 14 Step 6, scenario `no-body-documents`.

---

### Task 1: Unit-test helpers

**Files:**
- Create: `test/helpers/load.js`, `test/helpers/clock.js`, `test/helpers/chrome-stub.js`, `test/helpers/helpers.test.js`
- Modify: `package.json` (the `test` script)

**Interfaces:**
- Produces:
  - `loadScripts(paths: string[], globals: object, names: string[]) -> object`. It runs each repo-relative classic script in one `vm` context that has `globals`, then returns `{[name]: value}` evaluated in that context. Top-level `const` is not a context property, so names are read by evaluation.
  - `loadBackground({chrome, clock}) -> {ctx, get(expr: string): any}`. It runs `background.js` with these globals:
    - `self`/`globalThis` set to the context;
    - `importScripts(...paths)` running each file in the same context;
    - `fetch(url)` serving repo files for `chrome-extension://` URLs;
    - `setTimeout`/`clearTimeout` from `clock`;
    - `chrome`.
  - `createClock(start = 1_700_000_000_000) -> {now(), setTimeout(fn, ms), clearTimeout(id), advance(ms): Promise<void>}`. `advance` runs due timers in time order and flushes microtasks between them.
  - `createChrome({clock}) -> chrome` stubbing `runtime`, `storage.{session,local,sync}`, `tabs`, `windows`, `webNavigation`, `scripting`, `cookies` and `action`. Test controls live on `chrome._`:
    - `emit(path, ...args): Promise<any>`, e.g. `emit('runtime.onMessage', msg, sender)` resolves with the `sendResponse` value;
    - `calls: {api: string, args: any[]}[]`;
    - `addTab(tab)`, `setFrames(tabId, frames[])`, `setCookies(cookies[])`;
    - `onTabMessage(fn(tabId, msg, options) -> any)` scripts `tabs.sendMessage` replies; a thrown error rejects;
    - `storage: {session, local, sync}` (plain objects);
    - `syncItemQuota` (default 8192 bytes, like Chrome).

- [ ] **Step 1: Write the failing tests** in `test/helpers/helpers.test.js`

```js
test('loadScripts returns top-level consts', () => {
  const { CookiePrefs } = loadScripts(['utils/prefs.js'], {}, ['CookiePrefs']);
  assert.equal(CookiePrefs.DEFAULT_PREFS.mode, 'simple');
});
test('clock runs timers in order on advance', async () => {
  const c = createClock(0); const seen = [];
  c.setTimeout(() => seen.push('b'), 20); c.setTimeout(() => seen.push('a'), 10);
  await c.advance(15); assert.deepEqual(seen, ['a']);
  await c.advance(10); assert.deepEqual(seen, ['a', 'b']); assert.equal(c.now(), 25);
});
test('sync storage rejects an item over the quota', async () => {
  const chrome = createChrome({ clock: createClock() });
  await assert.rejects(chrome.storage.sync.set({ big: 'x'.repeat(9000) }), /QUOTA_BYTES_PER_ITEM/);
  assert.equal(chrome._.storage.sync.big, undefined);
});
test('runtime.onMessage emit resolves with the async sendResponse value', async () => {
  const chrome = createChrome({ clock: createClock() });
  chrome.runtime.onMessage.addListener((m, s, reply) => { Promise.resolve().then(() => reply(m.n + 1)); return true; });
  assert.equal(await chrome._.emit('runtime.onMessage', { n: 1 }, {}), 2);
});
test('storage.onChanged fires with old and new values', async () => { /* set twice, assert {key: {oldValue, newValue}} and area name */ });
```

- [ ] **Step 2: Run and confirm failure**

Run: `node --test test/helpers/helpers.test.js`
Expected: FAIL with "Cannot find module './load.js'" (or similar)

- [ ] **Step 3: Implement the helpers** with the signatures above. Storage semantics:
  - `get(keys)` accepts a string, an array, an object of defaults or `null`. It returns structured clones.
  - `set` and `remove` fire `storage.onChanged(changes, areaName)`.
  - Sync quota: when `JSON.stringify(key).length + JSON.stringify(value).length > syncItemQuota`, reject with `new Error('QUOTA_BYTES_PER_ITEM quota exceeded')`.

  Unknown chrome methods resolve `undefined` and are recorded in `calls`, so tests can assert on them.

- [ ] **Step 4: Quote the test glob** so sh does not expand `**` to a single directory level: in `package.json`, change `"test"` to `node --test "test/**/*.test.js"`.

- [ ] **Step 5: Run all unit tests and confirm they pass**

Run: `npm test`
Expected: PASS, including the existing classifier and prefs tests

- [ ] **Step 6: Commit**

```bash
git add test/helpers/load.js test/helpers/clock.js test/helpers/chrome-stub.js test/helpers/helpers.test.js package.json
git commit -m "test: add vm loader, fake clock and chrome stub for unit tests"
```

---

### Task 2: Serialized writer and engine-state module

**Files:**
- Create: `utils/store.js`, `utils/engine-state.js`, `test/store.test.js`, `test/engine-state.test.js`

**Interfaces:**
- Consumes: `loadScripts` (Task 1).
- Produces:
  - `CookieJarStore.createWriter() -> {run<T>(task: () => Promise<T>): Promise<T>}`. Tasks run one at a time in call order. A rejected task rejects its own `run` promise and does not stop later tasks. Body:
    ```js
    const r = chain.then(() => task());
    chain = r.catch(() => {});
    return r;
    ```
  - `CookieJarEngineState.fromLifecycle(lifecycle: string) -> string | null`. The mapping:

    | Engine lifecycle | State |
    |---|---|
    | `waitingForInitResponse` | `init` |
    | `loading`, `initialized`, `started` | `detecting` |
    | `nothingDetected` | `nothing` |
    | `cmpDetected` | `cmp-detected` |
    | `openPopupDetected` | `popup-found` |
    | `runningOptOut` | `opting-out` |
    | `optOutSucceeded` | `opted-out-intermediate` |
    | `optOutFailed` | `opt-out-failed` |
    | `done` | `done` |
    | `runningOptIn`, `optInSucceeded`, `optInFailed` | `null` (ignored) |

  - `CookieJarEngineState.TERMINAL`: `Set(['nothing','opt-out-failed','done','disabled','left-alone'])`.
  - `CookieJarEngineState.next(prev: string|undefined, incoming: string) -> string`:
    - a terminal `prev` never changes;
    - `incoming === 'popup-found'` never replaces `'opting-out'`;
    - otherwise the result is `incoming`.
  - `CookieJarEngineState.isSettled(engine: {state, at}, now: number) -> boolean`: the state is terminal, or it is `'cmp-detected'` and `now - at > 5000`.

- [ ] **Step 1: Write the failing tests**

```js
// test/store.test.js
test('200 interleaved read-modify-write tasks end at 200', async () => {
  const w = CookieJarStore.createWriter(); let v = 0;
  const get = async () => { await new Promise(r => setImmediate(r)); return v; };
  await Promise.all(Array.from({ length: 200 }, () => w.run(async () => { const x = await get(); v = x + 1; })));
  assert.equal(v, 200);
});
test('a failing task does not stop the next one', async () => {
  const w = CookieJarStore.createWriter();
  await assert.rejects(w.run(async () => { throw new Error('quota'); }));
  assert.equal(await w.run(async () => 7), 7);
});
// test/engine-state.test.js
test('every LifecycleState in the vendored types.ts is mapped or ignored', () => {
  const ts = readFileSync('node_modules/@duckduckgo/autoconsent/lib/types.ts', 'utf8');
  const block = ts.match(/export type LifecycleState =([^;]+);/)[1];
  for (const name of block.match(/'([A-Za-z]+)'/g).map(s => s.slice(1, -1)))
    assert.ok(name in MAP_OR_IGNORED, name); // MAP_OR_IGNORED: the table above as a test fixture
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
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/store.test.js test/engine-state.test.js` gives FAIL (files missing).
- [ ] **Step 3: Implement both modules** as specified.
- [ ] **Step 4: Run and confirm they pass**: `npm test` gives PASS.
- [ ] **Step 5: Commit**

```bash
git add utils/store.js utils/engine-state.js test/store.test.js test/engine-state.test.js
git commit -m "feat: add serialized state writer and engine-state mapping"
```

---

### Task 3: Scenario harness and the failing `hackerrank-like` check

The harness first; the incident reproduced red against today's behaviour, and one green known-banner case proving the harness.

**Files:**
- Create:
  - harness: `scripts/ship-list.mjs`, `test/e2e/server.js`, `test/e2e/harness.js`;
  - fixtures: `test/e2e/fixtures/hackerrank-like.html`, `test/e2e/fixtures/truyo.html`;
  - scenarios: `test/e2e/incident.spec.js`;
  - worker code: `worker/state.js`, `worker/tabs.js`.
- Modify: `scripts/package.mjs` (import `FILES`, `DIRS` and `listShipped` from `ship-list.mjs`; add `'worker'` to `DIRS`), `background.js` (import and record engine states), `package.json` (`test:e2e`)

**Interfaces:**
- Consumes: `CookieJarStore`, `CookieJarEngineState` (Task 2).
- Produces:
  - `scripts/ship-list.mjs`: `export const FILES`, `export const DIRS`, `export function listShipped(root: string) -> string[]` (repo-relative paths that ship).
  - `test/e2e/server.js`: `startServer() -> Promise<{port, url(host: string, path: string): string, close()}>`. It serves `test/e2e/fixtures/` as static files on `127.0.0.1`.
  - `test/e2e/harness.js`:
    - `prepareExtension({ref}: {ref?: string}) -> Promise<string>`. It copies `listShipped(repo)` to a temp dir; with `ref`, it extracts `git archive <ref>` instead.
    - `launch({extensionDir, withExtension = true}) -> Promise<{context, sw, extensionId, close()}>`. It uses `chromium.launchPersistentContext(tmpProfile, {channel: 'chromium', headless: true, args: ['--disable-extensions-except=<dir>', '--load-extension=<dir>', '--host-resolver-rules=MAP *.test 127.0.0.1']})`.
    - `tabIdOf(sw, page) -> Promise<number>`, by matching `page.url()` with `chrome.tabs.query({})` in the worker.
    - `readTab(sw, tabId) -> Promise<TabRecord|null>`, which reads `chrome.storage.session` key `tabs`.
    - `waitForState(sw, tabId, predicate: (tab) => boolean, {timeout = 45000}) -> Promise<TabRecord>` polls `readTab` every 200 ms.
    - `waitForSettled(sw, tabId, {timeout = 45000, stableMs = 1000}) -> Promise<TabRecord>`. It is built on `waitForState` and resolves when all of these hold:
      - the tab has a `topDocumentId`, and that doc has an `engine` entry;
      - every doc that has an `engine` entry satisfies `CookieJarEngineState.isSettled` (evaluated in the worker); docs without one, such as `about:blank` frames that only ran `content.js`, are ignored;
      - nothing changed for `stableMs`.
  - `worker/state.js`, `CJState`:
    - `writer` (one `CookieJarStore` writer);
    - `ready: Promise<void>` (assigned by `background.js`);
    - `now() -> number`;
    - `get(area, key, fallback) -> Promise<any>`;
    - `update(area, key, fn: (old) => new) -> Promise<new>`. It runs inside `writer.run` and writes only when `fn` returns a different value.
  - `worker/tabs.js`, `CJTabs`:
    - `getTab(tabId) -> Promise<TabRecord|null>`;
    - `updateTab(tabId, fn) -> Promise<TabRecord>`;
    - `isTopFrame(sender) -> Promise<boolean>`: `webNavigation.getFrame({tabId, documentId})` has `parentFrameId === -1`, falling back to `sender.frameId === 0`;
    - `recordInit(sender, {enabled, top, url})`;
    - `recordEngine(sender, state: string, extra?: {cmp?, isCosmetic?})`, which applies `CookieJarEngineState.next`.
  - `TabRecord` (key `session.tabs[tabId]`):
    ```
    { incognito, topDocumentId, topUrl, topSite, frameSites: [], unknown: false, needsReload: false,
      mark: null, inflight: null, seenTopDocs: [],
      docs: { [documentId]: { frameId, top, prerender, url, site,
                              engine: { state, cmp, isCosmetic, at }, leftAlone: null } } }
    ```
    Fields this task does not fill stay at these defaults until their tasks.

- [ ] **Step 1: Write the fixtures.**
  - `hackerrank-like.html`:
    - `<body style="margin:0;background:#111">`;
    - `<div id="root" class="root-container show-cookie-banner">` holding a heading "Question 1: Two Sum", a paragraph, a `contenteditable` `#editor` with white background and a `<button id="run">Run code</button>`;
    - a script that replaces a `<span id="tick">` inside `#root` every 100 ms, like a live editor.
  - `truyo.html`:
    - a fixed bottom banner `#truyo-consent-module > #truyo-cookieBarContent` with `button#acceptAllCookieButton` and `button#declineAllCookieButton`;
    - the decline click sets `document.cookie = 'consent=rejected; path=/'` and removes the module;
    - with `?delay=<ms>`, the module is inserted after that delay instead of at parse time (later tasks use this).

- [ ] **Step 2: Write the failing scenario** `test/e2e/incident.spec.js`

```js
test('hackerrank-like: the app stays visible after the engine finds nothing', { timeout: 90000 }, async () => {
  const page = await ctx.context.newPage();
  await page.goto(server.url('assess.test', '/hackerrank-like.html'));
  const tab = await waitForSettled(ctx.sw, await tabIdOf(ctx.sw, page));
  assert.equal(tab.docs[tab.topDocumentId].engine.state, 'nothing');   // observed past the 1.1.2 failure point
  assert.equal(await page.locator('#root').isVisible(), true);
  assert.equal(await page.locator('#root').evaluate(e => getComputedStyle(e).display), 'block');
});
test('cmp-known: a recognised banner is rejected', { timeout: 90000 }, async () => {
  const page = await ctx.context.newPage();
  await page.goto(server.url('shop.test', '/truyo.html'));
  const tab = await waitForSettled(ctx.sw, await tabIdOf(ctx.sw, page));
  assert.equal(tab.docs[tab.topDocumentId].engine.state, 'done');
  assert.equal(await page.locator('#truyo-consent-module').count(), 0);
  assert.match(await page.evaluate(() => document.cookie), /consent=rejected/);
});
```
`before` starts the server, prepares the extension from the working tree and launches; `after` closes both.

- [ ] **Step 3: Record engine states in the worker** (no behaviour change):
  - Create `worker/state.js` and `worker/tabs.js`.
  - `background.js` imports `utils/store.js`, `utils/engine-state.js`, `worker/state.js` and `worker/tabs.js`.
  - In the existing `handleAutoconsentMessage`:
    - `init` calls `recordInit`.
    - `report` calls `recordEngine(sender, fromLifecycle(msg.state.lifecycle))` when that is non-null.
    - `popupFound` records `'popup-found'` with `cmp`.
    - `autoconsentDone` records `'done'` with `cmp` and `isCosmetic`.
  - The first `init` from a top frame sets `topDocumentId`, `topUrl`, `topSite` (hostname until Task 5 adds `siteOf`) and `incognito`.

- [ ] **Step 4: Add the script** `"test:e2e": "node --test --test-concurrency=1 \"test/e2e/*.spec.js\""`, and run it.

Run: `npx playwright install chromium` (once), then `npm run test:e2e`
Expected: `cmp-known` PASS; `hackerrank-like` FAIL at the `isVisible` assertion. This is the incident reproduced: 1.1.2 hides `#root` after `nothingDetected`.

- [ ] **Step 5: Commit the red scenario with the harness**

```bash
git add scripts/ship-list.mjs scripts/package.mjs test/e2e/server.js test/e2e/harness.js test/e2e/fixtures/hackerrank-like.html test/e2e/fixtures/truyo.html test/e2e/incident.spec.js worker/state.js worker/tabs.js background.js package.json
git commit -m "test: add scenario harness and failing hackerrank-like reproduction"
```

---

### Task 4: Remove generic hiding; read-only `content.js`

**Files:**
- Rewrite: `content.js`
- Modify:
  - `background.js`: delete `CONSENT_BANNER_SELECTORS`, `HIDE_PROPS`, `CONSENT_BANNER_CSS`, `injectConsentCSS` and its `onCommitted` caller, `clearScrollLockIn` and its callers, the `IS_AUTOCONSENT_ON` case, and the `nothingDetected` → `AUTOCONSENT_NOTHING_DETECTED` send;
  - `options/options.html:223`.
- Create:
  - lints: `test/lint-content.test.js`, `test/lint-selectors.test.js`;
  - fixtures: `test/e2e/fixtures/root-classes.html`, `test/e2e/fixtures/unknown-banner.html`, `test/e2e/fixtures/heavy.html`;
  - scenarios: `test/e2e/no-hiding.spec.js`.

**Interfaces:**
- Consumes: the harness (Task 3); `listShipped` (Task 3).
- Produces: the `content.js` message contract.
  - **Sends** `CONTENT_READY {legacyTraces: boolean}` once per frame at start.
    - `legacyTraces` is true when 1.1.2 left its marks: a `style:not([id])` whose text includes `{display:none !important;visibility:hidden !important;opacity:0 !important;pointer-events:none !important;}`, or an element whose inline `display`, `visibility`, `opacity` and `pointer-events` all have priority `important` with `display: none`.
    - It is computed at `DOMContentLoaded`, or at once if the document is already parsed.
  - **Sends** `PAGE_EVENT {kind: 'prerender-activated'}` on `prerenderingchange`, and `PAGE_EVENT {kind: 'pageshow-persisted'}` on `pageshow` with `persisted`.
  - **Answers** `GET_INPUT_STATE` with `{inputSeen: boolean}`. A capture-phase `input` listener on `window` sets `inputSeen` when `e.isTrusted` and the target is a `textarea`, a text-like `input`, or `isContentEditable`. Text-like means type `text`, `search`, `email`, `url`, `tel`, `password`, `number` or empty. It never reads values.
  - **Records** `baselineScrollable` at `DOMContentLoaded`: `html` and `body` `overflow-y` are neither `hidden` nor `clip`, and `body` is not `position: fixed`. A missing `body` gives `null`. Task 14 reads it.
  - **Runs once per frame.** The whole file is one IIFE that returns early if `globalThis.__cookieJarContentV2` is set, then sets it.

- [ ] **Step 1: Write the failing lints.**
  - `test/lint-content.test.js` fails if `content.js` (and, from Task 14, `utils/page-check.js`) matches any of:
    ```js
    [/\.style\s*(\.[A-Za-z-]+)?\s*=(?!=)/, /\.style\.(setProperty|removeProperty)\s*\(/,
     /\.(setAttribute|removeAttribute|toggleAttribute|appendChild|insertBefore|replaceChild|removeChild|append|prepend|replaceWith|after|before|insertAdjacent\w*)\s*\(/,
     /\.classList\b/, /\.remove\s*\(/, /\b(innerHTML|outerHTML|cssText)\b/, /insertCSS/, /\.textContent\s*=(?!=)/,
     /document\.(write|createElement)\s*\(/]
    ```
    It also asserts the file's first statement is `'use strict'` inside an IIFE.
  - `test/lint-selectors.test.js` fails if any `listShipped()` file outside `vendor/autoconsent/` contains `[class*=` or `[id*=`.

- [ ] **Step 2: Run and confirm failure**: `node --test test/lint-content.test.js test/lint-selectors.test.js` gives FAIL on today's `content.js` and `background.js`.

- [ ] **Step 3: Rewrite `content.js`** to the contract above. Delete the legacy hide, its observers and sweeps, and the `document.cookie` hook. Then make the `background.js` deletions listed under Files.

- [ ] **Step 4: Fix the Options copy** (`options.html:223`) to exactly: "When a cookie consent popup appears, Cookie Jar automatically rejects it for you. When this is off, banners stay visible for you to answer."

- [ ] **Step 5: Add scenarios** in `no-hiding.spec.js`, using `waitForSettled`:
  - **`hackerrank-like`** (moved from `incident.spec.js`, which keeps `cmp-known`).
  - **`root-classes`.** One page per class in `show-cookie-banner`, `gdpr-on`, `with-cookie-banner`, `cookie-consent-open`, placed on `html`, on `body` and on the app root (12 pages; the fixture reads `?cls=&on=`). Open them concurrently, then settle each. Each page's root is visible and its screenshot is not a single colour (at least 2 distinct pixel values in the PNG).
  - **`unknown-banner`.** A fixed `div.cookie-banner` with "Accept"/"Reject" buttons that no rule knows. After settling (`nothing`):
    - the banner is visible, and a click on "Reject" runs its handler;
    - no element in the page has inline `display: none !important`;
    - a tracking cookie (`_fbp`) the page set is gone within 10 s (poll `document.cookie`).
  - **`perf-budget`.** On `heavy.html` (20,000 elements, a mutation every 50 ms), compare CDP `Performance.getMetrics` `ScriptDuration` at settle time against the same elapsed time without the extension (`launch({withExtension: false})`). Take medians of 3 runs each; with-extension ≤ max(baseline × 1.10, baseline + 0.05 s).

- [ ] **Step 6: Run all tests**: `npm test && npm run test:e2e` gives PASS. `hackerrank-like` is now green.

- [ ] **Step 7: Commit**

```bash
git add content.js background.js options/options.html test/lint-content.test.js test/lint-selectors.test.js test/e2e/no-hiding.spec.js test/e2e/incident.spec.js test/e2e/fixtures/root-classes.html test/e2e/fixtures/unknown-banner.html test/e2e/fixtures/heavy.html
git commit -m "fix: stop hiding unrecognised banners; content.js becomes read-only"
```

---

### Task 5: Site identity

**Files:**
- Create: `src/tldts/entry.js`, `utils/site.js`, `test/site.test.js`
- Generated and committed: `vendor/tldts/tldts.bundle.js`, `vendor/tldts/LICENSE`
- Modify: `scripts/build-autoconsent.mjs` (one more IIFE build: entry `src/tldts/entry.js`, `globalName: 'tldts'`, target `chrome120`, and copy `node_modules/tldts/LICENSE`); `package.json` (devDependency `"tldts": "7.6.4"`, exact); `scripts/ship-list.mjs` (`DIRS` gains `'vendor/tldts'`); `background.js` (`importScripts` the bundle and `utils/site.js`); `worker/tabs.js` (use `siteOf`)

**Interfaces:**
- Produces `CookieJarSite`:
  - `hostOf(urlOrHost: string) -> string|null`. It takes a lowercase host from a URL, a host, a host with port, or a cookie domain. It strips the leading dot, the trailing dot, IPv6 brackets and the port. It returns `null` for anything unparsable or for non-http(s) URLs other than bare hosts.
  - `siteOf(urlOrHost) -> string|null`. For an IP it returns the host. Otherwise it returns `tldts.getDomain(host, {allowPrivateDomains: true}) ?? host`. So `localhost`, single-label names and public suffixes return themselves.
  - `sameSite(a, b) -> boolean`: both sites non-null and equal.
  - `isLocal(urlOrHost) -> boolean`, following spec section 5.2 exactly:
    - `localhost` and `*.localhost`;
    - `127.0.0.0/8` and `::1`;
    - `10/8`, `172.16/12` and `192.168/16`;
    - `169.254/16` and `fe80::/10`;
    - `fc00::/7`;
    - single-label hosts;
    - `*.local`.
  - `isPublic(urlOrHost) -> boolean`. It is false for local hosts, IP literals, `.internal`, `.corp`, `.lan` and `.home.arpa`.
  - `normaliseSiteInput(text: string) -> string|null`, for typed or imported sites. It strips scheme, path, port and a leading dot. It returns `null` for wildcards (`*`), for empty input, and for a public suffix itself, i.e. when `getDomain` is null and the host is neither local nor an IP. Otherwise it returns `siteOf`.

- [ ] **Step 1: Write the failing table test** `test/site.test.js` (loads the bundle, then `utils/site.js`)

```js
const rows = [ // [input, siteOf, isLocal, isPublic]
  ['https://www.hackerrank.com/test', 'hackerrank.com', false, true],
  ['.www.example.co.uk', 'example.co.uk', false, true],
  ['https://Example.COM:8443/x', 'example.com', false, true],
  ['a.github.io', 'a.github.io', false, true], ['b.github.io', 'b.github.io', false, true],
  ['http://[::1]:3000/', '::1', true, false], ['[fd12::1]', 'fd12::1', true, false],
  ['fe80::1', 'fe80::1', true, false], ['LOCALHOST', 'localhost', true, false],
  ['localhost.', 'localhost', true, false], ['app.localhost', 'app.localhost', true, false],
  ['printer.local.', 'printer.local', true, false], ['192.168.1.10:8080', '192.168.1.10', true, false],
  ['172.20.0.1', '172.20.0.1', true, false], ['172.32.0.1', '172.32.0.1', false, false],
  ['8.8.8.8', '8.8.8.8', false, false], ['nas', 'nas', true, false],
  ['shop.test', 'shop.test', false, true], ['www.shop.test', 'shop.test', false, true],
  ['example.internal', 'example.internal', false, false], ['x.home.arpa', 'x.home.arpa', false, false],
];
for (const [input, site, local, pub] of rows) test(`site table: ${input}`, () => {
  assert.equal(S.siteOf(input), site); assert.equal(S.isLocal(input), local); assert.equal(S.isPublic(input), pub);
});
test('normaliseSiteInput', () => {
  assert.equal(S.normaliseSiteInput('https://www.Example.com:8080/path'), 'example.com');
  for (const bad of ['*.example.com', 'co.uk', 'github.io', '', '  ']) assert.equal(S.normaliseSiteInput(bad), null);
  assert.equal(S.normaliseSiteInput('localhost:3000'), 'localhost');
});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/site.test.js` gives FAIL.
- [ ] **Step 3: Implement.**
  - `src/tldts/entry.js` is `export { getDomain, parse } from 'tldts';`.
  - Add the build step and run `npm run build`.
  - Implement `utils/site.js`. Use `tldts.parse(host).isIp` to detect IPs. Do the IPv4 and IPv6 range checks on parsed numbers or hextets, not string prefixes.
- [ ] **Step 4: Run and confirm they pass**: `npm test` gives PASS. Then run `npm run build && git status --short vendor/`; the expected output is only the new `vendor/tldts/` files.
- [ ] **Step 5: Commit**

```bash
git add src/tldts/entry.js utils/site.js test/site.test.js vendor/tldts/tldts.bundle.js vendor/tldts/LICENSE scripts/build-autoconsent.mjs scripts/ship-list.mjs package.json package-lock.json background.js worker/tabs.js
git commit -m "feat: site identity with vendored tldts (eTLD+1, local and public hosts)"
```

---

### Task 6: Sign-in list, policy and status copy

**Files:**
- Create: `utils/signin-list.js`, `utils/policy.js`, `utils/status-copy.js`, `test/policy.test.js`, `test/status-copy.test.js`
- Modify: `background.js` (delete `OAUTH_PASSLIST`, `OAUTH_PASSLIST_SUFFIXES`, `isOAuthDomain` and `isOAuthCookieDomain`; import `utils/signin-list.js`; callers use `CookieJarSigninList`)

**Interfaces:**
- Consumes: `CookieJarSite` (Task 5).
- Produces:
  - **`CookieJarSigninList`.** The 18 hosts and 9 suffixes move from `background.js` unchanged (Phase 2 replaces the data).
    - `isProviderHost(host) -> boolean`: today's `isOAuthDomain`.
    - `protectsCookieDomain(domain) -> boolean`: today's `isOAuthCookieDomain`, including its parent-domain reach.
  - **`CookieJarPolicy.decide(input) -> {mode, reasons: {reason, until}[], actions: {reason, action}[]}`.**
    - The input:
      ```
      input = { url, topUrl, incognito, now,
                prefs,                 // CookiePrefs.mergePrefs(...) result
                pausedSites: string[], // effective set for this context (Task 9)
                autoPauses: {[site]: {reason, since, until}},
                tab: {unknown, needsReload} | null,
                access: 'ok' | 'none' }
      ```
    - **Replacing reasons.** `topUrl` not http(s) gives exactly `[not-web]`; `access === 'none'` gives exactly `[no-access]`. Both are `stand-down`.
    - **Stand-down reasons:**
      - `needs-reload` and `tab-unknown`, from `tab`;
      - `paused-by-you`, when `siteOf(topUrl)` or `siteOf(url)` is in `pausedSites`;
      - `local-site`, when `isLocal(topUrl)` and not `prefs.runOnLocalSites`;
      - `signin-page`, when `isProviderHost(hostOf(url))` or `isProviderHost(hostOf(topUrl))`.
    - **Banners-off reasons:** `auto-page-covered` and `auto-page-locked`, from `autoPauses[siteOf(topUrl)]`; `banners-off-by-you`, when `!prefs.autoConsent.enabled`.
    - **Listed in any mode:** `cookies-off-by-you`, when any of these holds:
      - `prefs.autoApply === false`;
      - Simple mode with `prefs.simple.optional === true`;
      - Advanced mode with `tracking`, `advertising` and `analytics` all `!== false`.
    - **Mode.** Any stand-down reason gives `stand-down`; else any banners-off reason gives `banners-off`; else `active`.
    - **Order**, top first: `needs-reload`, `paused-by-you`, `auto-page-covered`, `auto-page-locked`, `tab-unknown`, `local-site`, `signin-page`, `banners-off-by-you`, `cookies-off-by-you`.
    - **`until`:** the auto record's `until` for auto reasons; otherwise `null`.
  - **`CookieJarPolicy.ACTIONS`**, the action for each reason:

    | Reason | Action |
    |---|---|
    | `active` | `something-broken` |
    | `paused-by-you` | `resume` |
    | `auto-page-covered`, `auto-page-locked` | `turn-back-on` |
    | `local-site` | `run-on-local-sites` |
    | `tab-unknown`, `needs-reload` | `reload-tab` |
    | `signin-page`, `banners-off-by-you`, `not-web`, `no-access` | `something-broken` |
    | `cookies-off-by-you` | `turn-on` |

    `decide` returns one `{reason, action}` per reason. An active result with no reasons returns `[{reason: 'active', action: 'something-broken'}]`.
  - **`CookieJarPolicy.cookieHeld(cookie: {domain, partitionKey?}, held) -> boolean`.**
    - `held` is `{pausedSites: Set, pausedFrameSites: Set, narrowSites: Set, runOnLocalSites: boolean}`.
    - Let `s = siteOf(cookie.domain)` and `p = siteOf(cookie.partitionKey?.topLevelSite)`.
    - The cookie is held when any of these is true:
      - `CookieJarSigninList.protectsCookieDomain(cookie.domain)`;
      - `pausedSites` has `s` or `p`;
      - `pausedFrameSites` has `s`;
      - `!runOnLocalSites` and (`isLocal(cookie.domain)` or `p` is local);
      - `narrowSites` has `s` or `p`.
  - **`CookieJarStatus`.** It holds the spec section 5.9 copy for the Phase 1 reasons.
    - `text(reason, {site, incognito}) -> string`. In incognito, `paused-by-you` and the two auto reasons append " (this incognito session)". The texts:

      | Reason | Text |
      |---|---|
      | `active` | "Active here" |
      | `paused-by-you` | "Paused on {site}" |
      | `auto-page-covered` | "Banner handling off here: page looked blocked" |
      | `auto-page-locked` | "Banner handling off here: page could not scroll" |
      | `signin-page` | "Sign-in page: Cookie Jar stays out of the way" |
      | `local-site` | "Local site: Cookie Jar stays out of the way" |
      | `tab-unknown` | "Cookie Jar just updated: waiting for this tab" |
      | `needs-reload` | "Reload this tab to finish updating Cookie Jar" |
      | `banners-off-by-you` | "Active here (banners left to you on all sites)" |
      | `cookies-off-by-you` | "Trackers are not deleted on any site (your settings)" |
      | `not-web` | "Cookie Jar doesn't run on this page" |
      | `no-access` | "Cookie Jar has no access to this page" |

    - `actionLabel(action) -> string`:

      | Action | Label |
      |---|---|
      | `something-broken` | "Something broken?" |
      | `resume` | "Resume" |
      | `turn-back-on` | "Turn back on" |
      | `run-on-local-sites` | "Run on local sites" |
      | `reload-tab` | "Reload this tab" |
      | `turn-on` | "Turn on" |

    - `noteText(note) -> string`:

      | Note | Text |
      |---|---|
      | `{kind: 'left-alone', why: 'typing'}` | "Banner left alone: you were typing" |
      | `{kind: 'left-alone', why: 'paused'}` | "Banner left alone: you paused this site" |
      | `{kind: 'also-holding', sites}` | "Also holding: " + `sites.join(', ')` |
      | `{kind: 'incognito-reset'}` | "Pauses made in this incognito session were reset when Cookie Jar restarted" |

- [ ] **Step 1: Write the failing tests**

```js
// test/policy.test.js  (base = active input on https://www.hackerrank.com/, default prefs)
test('active with no reasons offers Something broken', () => {
  assert.deepEqual(P.decide(base), { mode: 'active', reasons: [], actions: [{ reason: 'active', action: 'something-broken' }] });
});
test('a pause on the top site stands down every frame of the tab', () => {
  const d = P.decide({ ...base, url: 'https://cdn.other.com/x', pausedSites: ['hackerrank.com'] });
  assert.equal(d.mode, 'stand-down'); assert.equal(d.reasons[0].reason, 'paused-by-you');
});
test('not-web and no-access replace everything', () => {
  assert.deepEqual(P.decide({ ...base, topUrl: 'chrome://settings', url: 'chrome://settings', pausedSites: ['settings'] }).reasons.map(r => r.reason), ['not-web']);
  assert.deepEqual(P.decide({ ...base, access: 'none' }).reasons.map(r => r.reason), ['no-access']);
});
test('order: needs-reload > paused > auto > unknown > local > sign-in > banners-off > cookies-off', () => { /* all at once on http://localhost/ */ });
test('auto-page-covered is banners-off, not stand-down; cookies still handled', () => { /* mode 'banners-off' */ });
test('cookies-off-by-you is listed while active, for each of its three causes', () => {});
test('every reason has at least one action', () => { for (const r of ALL_PHASE1_REASONS) assert.ok(P.ACTIONS[r]); });
test('cookieHeld scopes', () => {
  const held = { pausedSites: new Set(['paused.com']), pausedFrameSites: new Set(['tracker.net']), narrowSites: new Set(['unknown.org']), runOnLocalSites: false };
  assert.equal(P.cookieHeld({ domain: '.www.paused.com' }, held), true);
  assert.equal(P.cookieHeld({ domain: 'x.com', partitionKey: { topLevelSite: 'https://paused.com' } }, held), true);
  assert.equal(P.cookieHeld({ domain: '.tracker.net' }, held), true);
  assert.equal(P.cookieHeld({ domain: 'localhost' }, held), true);
  assert.equal(P.cookieHeld({ domain: '.google.com' }, held), true);   // sign-in list parent reach, unchanged from 1.1.2
  assert.equal(P.cookieHeld({ domain: '.ads.example' }, held), false);
});
// test/status-copy.test.js
test('every Phase 1 reason maps to text and its action label', () => {});
test('incognito suffix only on record-based reasons', () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/policy.test.js test/status-copy.test.js` gives FAIL.
- [ ] **Step 3: Implement the three modules** as specified. In `background.js`, replace the OAuth helpers with `CookieJarSigninList` calls. Behaviour is unchanged for now.
- [ ] **Step 4: Run all tests and confirm they pass**: `npm test` and `npm run test:e2e` give PASS.
- [ ] **Step 5: Commit**

```bash
git add utils/signin-list.js utils/policy.js utils/status-copy.js test/policy.test.js test/status-copy.test.js background.js
git commit -m "feat: one policy decision with reasons, actions and status copy"
```

---

### Task 7: Worker split, tab records, engine start and frame gating

**Files:**
- Create:
  - modules: `utils/engine-config.js`, `worker/policy.js`, `worker/engine.js`, `worker/messages.js`;
  - tests: `test/engine-config.test.js`, `test/engine-wiring.test.js`;
  - fixtures: `test/e2e/fixtures/frames.html`, `test/e2e/fixtures/index.html` (Sourcepoint-style frame), `test/e2e/fixtures/widget.html`, `test/e2e/fixtures/cmp-iframe.html`;
  - scenarios: `test/e2e/frames.spec.js`.
- Modify: `background.js` (it shrinks to `importScripts` plus listener registration; the engine, message-switch and prefs helpers move to `worker/`); `worker/tabs.js`; `manifest.json` (engine bundle `match_about_blank: false`)

**Interfaces:**
- Consumes: `CJState`, `CJTabs` (Task 3); `CookieJarPolicy` (Task 6); `CookiePrefs`.
- Produces:
  - **`CookieJarEngineConfig.DISABLED_CMPS`**: the five names above.
  - **`CookieJarEngineConfig.build(enabled: boolean) -> Config`.** It sets every key in spec section 5.4:
    - `autoAction: null`, `disabledCmps: DISABLED_CMPS`;
    - `enablePrehide: false`, `enableCosmeticRules: true`, `enableGeneratedRules: true`;
    - `enableHeuristicDetection: false`, `heuristicMode: 'off'`, `enableHeuristicHitTest: false`, `enablePopupMutationObserver: false`;
    - `detectRetries: 20`, `isMainWorld: false`, `prehideTimeout: 2000`, `visualTest: false`;
    - `performanceLoggingEnabled: false`, `heuristicPopupSearchTimeout: 100`;
    - `logs`: all seven keys `false`.
  - **`CookieJarEngineConfig.isSourcepointFrameUrl(url) -> boolean`.** True when any of these holds:
    - the host is `ccpa-notice.sp-prod.net` and the URL has `message_id`;
    - the host is `ccpa-pm.sp-prod.net`;
    - the path is `/index.html`, `/privacy-manager/index.html`, `/ccpa_pm/index.html` or `/us_pm/index.html`, and the URL has `message_id`, `requestUUID` or `consentUUID`.
  - **`CJPolicy.forFrame(tabId, url) -> Promise<Decision>` and `CJPolicy.forTab(tabId) -> Promise<Decision>`.** They assemble `CookieJarPolicy.decide` input from storage and the tab record. Until Tasks 9 to 14 add pauses and the auto records, `pausedSites` comes from today's helper and `autoPauses` is `{}`.
  - **`CJEngine.handle(msg, sender) -> Promise<void>`** handles the engine message types. `'cmpDetected'` is added to the set.
    - **`init`**:
      - `top = await CJTabs.isTopFrame(sender)`;
      - `decision = await CJPolicy.forFrame(tabId, url)`;
      - `compact = self.autoconsentFilterCompactRules(rules, {url, mainFrame: top})`;
      - `enabled = decision.mode === 'active' && (top || compact.r.length > 0 || isSourcepointFrameUrl(url))`.
      - Reply `{type: 'initResp', rules: {autoconsent: [], compact}, config: build(enabled)}` to the sender's `documentId` (`chrome.tabs.sendMessage(tabId, m, {documentId})`).
      - Call `recordInit`, which records `'disabled'` when not enabled.
    - **`eval`** replies `{id, type: 'evalResp', result: false}` without running anything when `forFrame` is not `active`.
    - **Every reply** targets `{documentId: sender.documentId}`.
  - **`CJTabs.onTopCommit(details)`**, for `webNavigation.onCommitted` in an outermost frame (`parentFrameId === -1`) that is not prerendering:
    - set `topDocumentId`, `topUrl`, `topSite` and `incognito`;
    - drop `docs` of other documents;
    - push the id to `seenTopDocs` (last 20);
    - clear `unknown`, `needsReload` and `mark`.
  - **`CJTabs.onTabRemoved(tabId)`** deletes the record.
  - **`CJMessages.handle(msg, sender) -> Promise<any>`** keeps today's non-engine cases, moved unchanged.
  - **What stays put.** Cookie handling and the badge stay in `background.js` until Tasks 11 and 13 move them.

- [ ] **Step 1: Write the failing tests**

```js
// test/engine-config.test.js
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
// test/engine-wiring.test.js (loadBackground + chrome stub; sender = {tab:{id:1, incognito:false}, frameId, documentId, url})
test('init: top frame gets enabled detect-only config, replied by documentId', async () => {});
test('init: unrelated sub-frame and about:blank-like frames get enabled:false', async () => {});
test('init: Sourcepoint frame URL gets enabled:true', async () => {});
test('init: auto-reject off gives enabled:false', async () => {});
test('eval from a stood-down frame answers false and runs nothing', async () => {
  // no scripting.executeScript call recorded; reply {type:'evalResp', result:false}
});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/engine-config.test.js test/engine-wiring.test.js` gives FAIL.

- [ ] **Step 3: Implement.**
  - Create the modules and move the code.
  - `background.js` registers at top level:
    - `runtime.onMessage`: engine types go to `CJEngine.handle`, others to `CJMessages.handle`;
    - `webNavigation.onCommitted` to `CJTabs.onTopCommit`;
    - `tabs.onRemoved` to `CJTabs.onTabRemoved`.
  - Each listener does `await CJState.ready` first.
  - In `manifest.json`, set the engine bundle's `match_about_blank` to `false`.

- [ ] **Step 4: Add scenarios** in `frames.spec.js`:
  - **`preview-frames`** (A3, C1). A top page with a cross-origin `preview.test` frame and a 3-D Secure-like `pay.test/acs` frame, each holding a truyo-shaped banner. After settling, both frame docs are `'disabled'`, their banners are untouched, and the top doc is `'nothing'`.
  - **`editor-iframe`** (D1). `about:blank` and `srcdoc` frames with editable content get no engine doc record. `CONTENT_READY` arrived from them (Task 11 records it; until then, assert on no engine record).
  - **`cmp-iframe`** (E3). Build the fixtures first:
    - `cmp-iframe.html` locks the top page (`html{overflow:hidden}` set by script after `DOMContentLoaded`). It frames `http://cmp.test:<port>/index.html?message_id=1` (a visible `button.sp_choice_type_13`; shape it to satisfy the vendored `sourcepoint-frame.ts` `detectPopup` and `optOut`) and `http://widget.test:<port>/widget.html`.
    - On a `postMessage('sp-reject')` from the frame, the top page's own script removes its lock and the frame.

    After settling:
    - the Sourcepoint doc reached `'done'` and its button was clicked;
    - the widget doc is `'disabled'`;
    - `html` and `body` have no `style` attribute;
    - `document.scrollingElement.scrollTop` can be set to 100.

  Note that the frame's `optOut` arrives only after Task 8. In this task, use `waitForState` to assert just the gating: the frame doc reached `'popup-found'`, and the widget doc is `'disabled'`. Task 8 completes the assertions.

- [ ] **Step 5: Run all tests**: `npm test && npm run test:e2e` gives PASS.
  - With `autoAction: null` the engine now waits at `'popup-found'`, which is not terminal. Until Task 8 lands, `cmp-known` therefore uses `waitForState` for `'popup-found'` instead of `waitForSettled` and `'done'`; mark it with a `// Task 8 restores 'done'` comment.

- [ ] **Step 6: Commit**

```bash
git add utils/engine-config.js worker/policy.js worker/engine.js worker/messages.js worker/tabs.js background.js manifest.json test/engine-config.test.js test/engine-wiring.test.js test/e2e/frames.spec.js test/e2e/incident.spec.js test/e2e/fixtures/frames.html test/e2e/fixtures/index.html test/e2e/fixtures/widget.html test/e2e/fixtures/cmp-iframe.html
git commit -m "feat: detect-only engine config, frame gating and documentId targeting"
```

---

### Task 8: Cookie Jar decides when the engine acts

**Files:**
- Modify: `worker/engine.js`, `worker/tabs.js`, `background.js` (`runtime.onConnect`)
- Create: `test/engine-decision.test.js`, `test/e2e/decide.spec.js`, `test/e2e/fixtures/prerender-host.html`, `test/e2e/fixtures/late-form.html`

**Interfaces:**
- Consumes: Task 7 interfaces; `content.js` `GET_INPUT_STATE` and `PAGE_EVENT` (Task 4).
- Produces:
  - **`CJEngine.onPopupFound(sender, msg)`.** It records `'popup-found'` with `cmp`. If the doc is prerendering, it sets `doc.pendingPopup = true` and returns. Otherwise it calls `CJEngine.decide(tabId, documentId)`.
  - **`CJEngine.decide(tabId, documentId) -> Promise<'opt-out' | 'left-alone'>`:**
    1. `await CJEngine.beforeAction(tabId, documentId)`. This is a no-op hook here; Task 14 makes it take the snapshot.
    2. Run `CJPolicy.forFrame(tabId, doc.url)`. If it is not `active`, record `left-alone` with `leftAlone` set to `'paused'` when the reasons include `paused-by-you`, otherwise to the top reason, and return.
    3. Call `getAllFrames({tabId})`, then send `GET_INPUT_STATE` to each frame's `documentId`. Use `Promise.all` with a 500 ms timeout per frame; a reject or timeout counts as `false`. If any frame is `true`, record `left-alone` with `leftAlone: 'typing'` and return.
    4. Re-run `forFrame`. A pause may have landed during the input check; if it did, treat it as in step 2.
    5. Record `'opting-out'`, then `tabs.sendMessage(tabId, {type: 'optOut'}, {documentId})`. A failed send (the document is gone) records `left-alone` with `leftAlone: 'gone'`.
  - **`CJEngine.onPageEvent(sender, kind)`:**
    - `prerender-activated` from an outermost doc runs `CJTabs.onActivated(tabId, documentId, url)`: it sets the top fields, clears `prerender` and drops other docs. Then, if `pendingPopup`, it runs `decide`.
    - `pageshow-persisted` runs `CJEngine.onRestore(tabId, documentId)`.
  - **`CJEngine.onRestore(tabId, documentId)`.** It also fires from `onCommitted` with a `forward_back` qualifier for an id in `seenTopDocs`.
    - It rebuilds `frameSites` from `getAllFrames`.
    - If `CJPolicy.forTab` is not `active`, it calls `CJPauses.removeEngineStyles(tabId, 'all')`. Task 9 provides it; until then, the call is behind a `typeof` guard.
  - **`runtime.onConnect`** accepts ports whose name starts with `instance-` and does nothing with them. A disconnect is not frame teardown.
  - **Prerender handling.** `webNavigation` events whose `documentLifecycle` is `prerender` are ignored by `onTopCommit`. `webNavigation.onTabReplaced` moves the record to the new tab id.

- [ ] **Step 1: Write the failing tests** `test/engine-decision.test.js` (stub, fake clock)

```js
test('popupFound on an active, idle page sends optOut to that document only', async () => {
  // frames: top (doc A) + iframe (doc B); onTabMessage answers GET_INPUT_STATE {inputSeen:false}
  // emit popupFound from doc A -> exactly one tabs.sendMessage({type:'optOut'}, {documentId:'A'})
});
test('typing in any frame leaves the banner alone', async () => {
  // doc B answers {inputSeen:true} -> no optOut; record.docs.A.leftAlone === 'typing', state 'left-alone'
});
test('silent frame does not block optOut', async () => {
  // doc B's GET_INPUT_STATE never resolves; advance clock 500 ms -> optOut sent to A
});
test('a pause landing during the input check wins', async () => {
  // GET_INPUT_STATE handler pauses the site before answering -> no optOut, leftAlone 'paused'
});
test('auto-reject turned off after init leaves a later banner alone', async () => {});
test('prerendered popupFound waits for activation, then decides', async () => {
  // sender.documentLifecycle 'prerender' -> no GET_INPUT_STATE sent; PAGE_EVENT prerender-activated -> optOut
});
test('optOut to a document that is gone is recorded, not thrown', async () => {
  // onTabMessage throws "No frame with id" for optOut -> leftAlone 'gone', no unhandled rejection
});
test('engine ports are accepted', () => { /* emit runtime.onConnect with {name:'instance-1'} -> no throw */ });
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/engine-decision.test.js` gives FAIL.
- [ ] **Step 3: Implement** the interfaces above. Restore `cmp-known` in `incident.spec.js` to assert `'done'`, and complete the `cmp-iframe` assertions in `frames.spec.js`.
- [ ] **Step 4: Add scenarios** in `decide.spec.js`:
  - **`late-cmp-form`** (E8). `late-form.html` has a text field; the test types into it, then the page inserts the truyo banner after 3 s (`truyo.html?delay=3000` style). After settling: the doc is `'left-alone'`, the banner is visible and unclicked, and `CJTabs.getTab` shows `leftAlone: 'typing'`.
  - **`prerender-cmp`** (E1). `prerender-host.html` holds speculation rules that prerender `/truyo.html?p=1`, plus a link to it.
    - Wait up to 10 s for a doc with `prerender: true` and state `'popup-found'`. If none appears, `t.skip('prerender not available in this Chromium')`.
    - Assert no `'opting-out'` while prerendering.
    - Click the link; after settling, the state is `'done'`.
  - **`auto-reject-off`** (G3):
    - With `preferences.autoConsent.enabled = false` set through `chrome.storage.sync` in the worker before load, `truyo.html` and `unknown-banner.html` docs are `'disabled'`, and 10 s after load both banners are visible.
    - Live case: load `truyo.html?delay=4000`, turn it off at 1 s; the banner that appears is visible and unclicked (`'left-alone'`).
  - **`console-clean`** (H6). Across `truyo.html`, `unknown-banner.html`, `hackerrank-like.html` and `cmp-iframe.html`, after settling, collect `page.on('console')` messages. None may contain `chrome-extension://` or "Could not establish connection".
- [ ] **Step 5: Run all tests**: `npm test && npm run test:e2e` gives PASS.
- [ ] **Step 6: Commit**

```bash
git add worker/engine.js worker/tabs.js background.js test/engine-decision.test.js test/e2e/decide.spec.js test/e2e/incident.spec.js test/e2e/frames.spec.js test/e2e/fixtures/prerender-host.html test/e2e/fixtures/late-form.html
git commit -m "feat: background sends optOut only after policy and typing checks"
```

---

### Task 9: Pause by site

**Files:**
- Create: `utils/pauses.js`, `worker/pauses.js`, `test/pauses.test.js`, `test/pause-wiring.test.js`, `test/e2e/pause.spec.js`
- Modify:
  - `worker/messages.js`: delete `PAUSE_DOMAIN`, `RESUME_DOMAIN` and `GET_PAUSED_DOMAINS`; add `PAUSE_SITE`, `RESUME_SITE`, `GET_PAUSES` and `IMPORT_PAUSES`;
  - `worker/policy.js`: use `CJPauses.effective`;
  - `popup/popup.js`: `loadPauseState` and the `#btnPause` handler;
  - `options/options.js`: export and import;
  - `background.js`: imports, and the startup migration inside `ready`.

**Interfaces:**
- Consumes: `CookieJarSite` (Task 5), `CJState` (Task 3), `CJTabs` (Task 7), `CookieJarPolicy.cookieHeld` (Task 6).
- Produces:
  - **`CookieJarPauses`** (pure):
    - `mergeLegacy(sites: string[], legacyHosts: string[]) -> string[]`: sorted, unique and site-normalised; invalid entries dropped.
    - `add(list, site) -> string[]` and `remove(list, site) -> string[]`.
    - `legacyAfterResume(legacyHosts, site) -> string[]`: drops every hostname whose `siteOf` equals `site`.
    - `effective({pausedSites, pausedDomains, unsyncedPauses, incognitoPauses}, incognito: boolean) -> Set<string>`: the union of all three, plus `incognitoPauses` only when `incognito`.
  - **`CJPauses`** (worker):
    - `migrate()`, run in `ready`: `sync.pausedSites = mergeLegacy(sync.pausedSites, sync.pausedDomains)`, written only if changed. `pausedDomains` is never deleted.
    - `effective(incognito) -> Promise<Set>`.
    - `pause(tabId) -> Promise<{site, synced: boolean}>`:
      - In an incognito tab it adds to `session.incognitoPauses`.
      - Otherwise it adds to `sync.pausedSites`; on a rejection matching `/QUOTA/` it adds to `local.unsyncedPauses` and returns `synced: false`.
      - Then it calls `removeEngineStylesForSite(site, incognitoOnly)`.
    - `resume(site, incognito) -> Promise<void>`:
      - In incognito it removes the site from `session.incognitoPauses`.
      - Otherwise it removes it from `sync.pausedSites` and `local.unsyncedPauses`, and sets `sync.pausedDomains = legacyAfterResume(...)` (written only if changed).
    - `importSites(sites: string[], mode: 'merge' | 'replace')`:
      - Inputs go through `normaliseSiteInput`.
      - `replace` sets `pausedSites` to the list, and filters `pausedDomains` and `unsyncedPauses` to sites in it.
    - `removeEngineStyles(tabId, documentIds: string[] | 'all', ids = ['autoconsent-css-rules', 'autoconsent-prehide']) -> Promise<void>`. It runs `scripting.executeScript({target: {tabId, documentIds}, func, args: [ids]})`, or targets `allFrames: true` for `'all'`. `func` removes `style#<id>` for each id. Errors are swallowed.
    - `removeEngineStylesForSite(site, incognitoOnly)`. For each matching tab, call `getAllFrames` and select frames when the tab's `topSite` or the frame's own site equals `site`. Then call `removeEngineStyles` with their `documentId`s. A regular pause covers regular and incognito tabs; an incognito pause covers incognito tabs only.
    - **Auto-reject turned off applies live (G3).** A `storage.onChanged` listener for sync `preferences` watches `autoConsent.enabled`. When it changes from true to false, it calls `removeEngineStyles(tabId, 'all')` for every open http(s) tab.
    - `heldState(storeId) -> Promise<{pausedSites, pausedFrameSites, narrowSites, runOnLocalSites}>`:
      - `pausedFrameSites` holds the frame sites (from `getAllFrames`) of tabs whose top site is paused.
      - `narrowSites` holds the top sites of tabs with `unknown: true`.
      - Store `'0'` uses the regular set; any other store adds `incognitoPauses`.
  - **Messages:**
    - `PAUSE_SITE {tabId}` returns `{site, synced}`.
    - `RESUME_SITE {site, incognito}`.
    - `GET_PAUSES {incognito}` returns `{sites: string[], unsynced: string[]}`.
    - `IMPORT_PAUSES {sites, mode}`.
  - **Popup and Options:**
    - The popup's pause button uses `PAUSE_SITE {tabId}`, `RESUME_SITE {site, incognito: chrome.extension.inIncognitoContext}` and `GET_PAUSES`, with the site taken from `GET_PAUSES`/`GET_TAB`. Task 15 replaces this with `GET_SITE_STATUS`.
    - Options export writes `pausedSites`, and keeps `pausedDomains` for 1.1.2 readers. Import sends `IMPORT_PAUSES {sites: [...pausedSites, ...pausedDomains], mode: 'merge'}`.

- [ ] **Step 1: Write the failing tests**

```js
// test/pauses.test.js
test('two devices: 1.1.2 legacy hostnames merge idempotently and resume removes both', () => {
  const sites = Pa.mergeLegacy([], ['www.example.com', 'example.com', 'shop.example.co.uk', 'bad host']);
  assert.deepEqual(sites, ['example.co.uk', 'example.com']);
  assert.deepEqual(Pa.mergeLegacy(sites, ['www.example.com']), sites);
  assert.deepEqual(Pa.legacyAfterResume(['www.example.com', 'example.com', 'other.org'], 'example.com'), ['other.org']);
});
// test/pause-wiring.test.js (stub; one shared sync area plays both devices)
test('pause then resume without awaiting ends unpaused', async () => {
  const a = h.message({ type: 'PAUSE_SITE', tabId: 1 }); const b = h.message({ type: 'RESUME_SITE', site: 'example.com', incognito: false });
  await Promise.all([a, b]);
  assert.deepEqual(chrome._.storage.sync.pausedSites, []);
});
test('a quota failure keeps the pause locally and reports synced:false', async () => {});
test('an incognito pause stays in session storage and does not hold regular cookies', async () => {});
test('pausing removes engine styles in every frame of tabs on that site, and in frames of that site elsewhere', async () => {});
test('turning auto-reject off removes engine styles in every open web tab', async () => {});
test('a pause holds cookies of frame sites inside the paused tab (G4)', async () => {
  // tab top paused.com with a tracker.net frame -> heldState('0').pausedFrameSites has tracker.net
});
test('startup merge runs once per change and never deletes pausedDomains', async () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/pauses.test.js test/pause-wiring.test.js` gives FAIL.
- [ ] **Step 3: Implement** the interfaces. Also wire `CJEngine.onRestore` to `removeEngineStylesForSite` by dropping the guard from Task 8.
- [ ] **Step 4: Add scenarios** in `pause.spec.js`:
  - **`pause-whole-site`** (A2). Two tabs, `www.cwarn.test/cwarn.html` and `cwarn.test/cwarn.html`, each with a cosmetic `cwarn` banner that ends `'done'` with `style#autoconsent-css-rules` present. Calling `CJMessages.handle({type: 'PAUSE_SITE', tabId})` from one tab removes the style in both within 2 s. A tracking cookie set afterwards by either tab is still present 8 s later.
    - Add the fixture `cwarn.html`: `#cwarn-box` (fixed, bottom) containing `#cwarn-button`.
  - **`pause-mid-detection`** (A2, E8). `truyo.html?delay=4000`; pause at 1 s. The banner appears, is visible and unclicked, and the doc's `leftAlone` is `'paused'`.
  - **`bfcache-pause`** (A2). Load `cwarn.html` on `cwarn.test` until done, navigate the same tab to `other.test/plain.html`, pause `cwarn.test` from a second tab, then go back. Within 2 s of `pageshow`, `style#autoconsent-css-rules` is absent and the banner is visible.
    - If `performance.getEntriesByType('navigation')[0].type !== 'back_forward'`, or the page was not restored from the cache (check `event.persisted` via a page flag), skip with a message.
- [ ] **Step 5: Run all tests**: `npm test && npm run test:e2e` gives PASS.
- [ ] **Step 6: Commit**

```bash
git add utils/pauses.js worker/pauses.js worker/messages.js worker/policy.js worker/engine.js popup/popup.js options/options.js background.js test/pauses.test.js test/pause-wiring.test.js test/e2e/pause.spec.js test/e2e/fixtures/cwarn.html test/e2e/fixtures/plain.html
git commit -m "feat: pause whole sites live, synced as pausedSites with legacy merge"
```

---

### Task 10: Local sites stand down

**Files:**
- Modify: `utils/prefs.js` (`DEFAULT_PREFS.runOnLocalSites = false`, `DEFAULT_PREFS.simple.functional = true`; `mergePrefs` keeps top-level unknown keys and deep-merges `simple`), `options/options.html`, `options/options.js`, `test/prefs.test.js`
- Create: `test/e2e/local.spec.js`

**Interfaces:**
- Consumes: `CookieJarPolicy` `local-site` (Task 6); the `cookieHeld` local rule (Task 6).
- Produces:
  - **`prefs.runOnLocalSites: boolean`** (default `false`) and **`prefs.simple.functional: boolean`** (default `true`), backfilled by `mergePrefs`.
  - **The Options switch** `#runOnLocalSites` in the global settings card:
    - label "Run on local development sites";
    - help text exactly: "Local sites are localhost, loopback, private and link-local addresses, single-label names and .local names. Cookie Jar stays out of the way on them unless this is on. Local sites never get an automatic pause, even with this on."

- [ ] **Step 1: Write the failing tests** in `test/prefs.test.js`

```js
test('mergePrefs backfills runOnLocalSites and simple.functional for 1.1.2 prefs', () => {
  const m = CookiePrefs.mergePrefs({ mode: 'simple', simple: { necessary: true, optional: false } });
  assert.equal(m.runOnLocalSites, false); assert.equal(m.simple.functional, true); assert.equal(m.simple.optional, false);
});
test('mergePrefs keeps a saved runOnLocalSites', () => { assert.equal(CookiePrefs.mergePrefs({ runOnLocalSites: true }).runOnLocalSites, true); });
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/prefs.test.js` gives FAIL.
- [ ] **Step 3: Implement** the prefs change and the Options switch. The switch reads and writes `preferences.runOnLocalSites` the way the neighbouring Options switches do.
- [ ] **Step 4: Add the scenario** `localhost-cmp` (D7) in `local.spec.js`. Load `http://localhost:<port>/truyo.html`.
  - The doc is `'disabled'` and the banner is visible. `CJPolicy.forTab` reasons are `['local-site']`. A tracker cookie set there survives 8 s.
  - With `runOnLocalSites` set true and the page reloaded, the doc reaches `'done'`.
- [ ] **Step 5: Run all tests**: `npm test && npm run test:e2e` gives PASS.
- [ ] **Step 6: Commit**

```bash
git add utils/prefs.js options/options.html options/options.js test/prefs.test.js test/e2e/local.spec.js
git commit -m "feat: stand down on local development sites unless switched on"
```

---

### Task 11: Updates and reloads

**Files:**
- Create: `worker/lifecycle.js`, `test/lifecycle.test.js`, `test/e2e/update.spec.js`
- Modify: `background.js` (`ready = CJLifecycle.start()`; `onInstalled` goes to `CJLifecycle.onInstalled`; `CONTENT_READY` to `CJLifecycle.onContentReady`; `windows.onRemoved` to `CJLifecycle.onWindowRemoved`), `worker/messages.js`, the badge code (honour `mark`)

**Interfaces:**
- Consumes: `CJTabs` (Tasks 3, 7), `CJPauses.migrate` (Task 9), `CookieJarSigninList` (Task 6), the badge helper in today's `background.js` (moved to `worker/tabs.js` as `CJTabs.refreshBadge(tabId)`).
- Produces:
  - **`CJLifecycle.start() -> Promise<void>`**, which is `CJState.ready`:
    1. Run `CJPauses.migrate()`, then `CookieJarRules.migrateCustomRules` (Task 13 adds that step). Then delete `local._originTabUrl` (Task 16 stops writing it).
    2. If `session.meta` is missing, set `{startedAt, incognitoReset: <any incognito window open>}` and call `reinjectAll()`.
  - **`CJLifecycle.reinjectTab(tabId)`.** For a tab with an http(s) URL whose host is not `isProviderHost`:
    - set `unknown: true`;
    - inject `files: ['content.js']` with `allFrames: true` (Task 14 prepends `utils/page-check.js`);
    - run a cleanup `func` in all frames. It removes `style#autoconsent-prehide`, and every `style:not([id])` whose text includes the 1.1.2 hide block (Task 4's string).

    Errors are swallowed.
  - **`CJLifecycle.reinjectAll()`** calls `reinjectTab` for every open tab.
  - **`CJLifecycle.onContentReady(sender, {legacyTraces})`:**
    - set `contentReady: true` on the sender's doc record, creating `{frameId, top, url, site}` if absent;
    - from an outermost doc, set `unknown: false`;
    - if `legacyTraces` (any frame), set `needsReload: true` and `mark: '!'`, then `refreshBadge`.
  - **`CJLifecycle.onInstalled({reason})`.** On `update`, when `prefs.autoConsent.enabled === false`, set `local.notices.bannersVisible = 'pending'` (if absent). Install handling comes in Task 18.
  - **`CJLifecycle.onWindowRemoved()`.** When no incognito window remains, clear `session.meta.incognitoReset` and `session.incognitoPauses`.
  - **`CJTabs.refreshBadge(tabId)`** shows `mark` when set, otherwise today's count behaviour. `onTopCommit` clears `mark` (Task 7) and calls it.
  - **`CJPolicy.forTab`** now feeds `tab.unknown` and `tab.needsReload`.

- [ ] **Step 1: Write the failing tests** `test/lifecycle.test.js`

```js
test('a worker start without session state marks open web tabs unknown and re-injects content.js', async () => {
  // tabs: https://a.test (frames 2), chrome://newtab, https://accounts.google.com -> executeScript twice for a.test only
});
test('CONTENT_READY from the top frame clears unknown; legacy traces set needsReload and the ! mark', async () => {});
test('the next top-level commit clears needsReload and the mark', async () => {});
test('update with auto-reject off queues the banners-visible notice once', async () => {});
test('policy reasons: tab-unknown, then needs-reload, each with reload-tab', async () => {});
test('incognito reset note while an incognito window stays open', async () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/lifecycle.test.js` gives FAIL.
- [ ] **Step 3: Implement** the interfaces. `CJMessages` gains a `reload-tab` helper used by the popup later: `RELOAD_TAB {tabId}` calls `tabs.reload`.
- [ ] **Step 4: Add the scenario** `update-cleanup` (H2) in `update.spec.js`:
  - `prepareExtension({ref: 'e589faf'})` (1.1.2); launch; open `root-classes.html?cls=show-cookie-banner&on=root` and `truyo.html`; wait 15 s (1.1.2's legacy hide is applied).
  - Empty the extension dir and copy in the working tree's shipped files, then `sw.evaluate(() => chrome.runtime.reload())`, and re-acquire the new worker with `context.waitForEvent('serviceworker')`.
  - Assertions:
    - within 5 s, every `style:not([id])` holding the 1.1.2 block is gone from both pages;
    - the first tab's record has `needsReload: true` and badge text `'!'` (`chrome.action.getBadgeText({tabId})`);
    - after `page.reload()`, `needsReload` is false and `#root` is visible.
- [ ] **Step 5: Run all tests**: `npm test && npm run test:e2e` gives PASS.
- [ ] **Step 6: Commit**

```bash
git add worker/lifecycle.js worker/tabs.js worker/messages.js worker/policy.js background.js test/lifecycle.test.js test/e2e/update.spec.js
git commit -m "feat: recover open tabs after updates; flag tabs that need a reload"
```

---

### Task 12: Cookie rules and classifier

**Files:**
- Create: `utils/cookie-rules.js`, `test/cookie-rules.test.js`
- Modify: `utils/cookie-classifier.js`, `test/cookie-classifier.test.js`

**Interfaces:**
- Consumes: `CookieJarSite` (Task 5); `CookieClassifier.classifyCookie(cookie, currentDomain)` (existing).
- Produces:
  - **`CookieJarRules.FLOOR`** = `Set(['necessary','session','authentication'])`; **`TRACKERS`** = `Set(['tracking','advertising','analytics'])`.
  - **`CookieJarRules.isKept(name, domain) -> boolean`**, the keep list:
    - `test_cookie` unless `siteOf(domain) === 'doubleclick.net'`;
    - `MUID`, `MC1` and `MUIDB` when `siteOf(domain)` is `office.com` or `cloud.microsoft`.
  - **`CookieJarRules.shouldDelete(classification: {category}, prefs, customRules, ctx: {name, domain, site, expirationDate?, now}) -> boolean`**, in this order:
    0. `prefs.autoApply === false` gives false.
    1. Floor or `isKept` gives false.
    2. Per-site rule: `customRules.domains.find(r => r.domain === ctx.site)`. If its `overrides[category]` is defined (only `tracking`, `advertising`, `analytics` and `functional` count), the result is `!overrides[category]`.
    3. A `blockedPatterns` match on `name` (today's `patternToRegex` semantics) gives true. The age rule (`maxAgeDays` not null, an expiry date, more than `maxAgeDays` days left) gives true, except for `functional`.
    4. Mode:
       - Simple deletes `TRACKERS` when `!prefs.simple.optional`, and `functional` only when `prefs.simple.functional === false`.
       - Advanced deletes a category in `TRACKERS ∪ {functional}` whose `prefs.categories[category] === false`.
       - Every other category is kept.
  - **`CookieJarRules.migrateCustomRules(rules) -> {rules, changed: boolean}`**, applied to each entry in `domains`:
    - `domain` becomes `normaliseSiteInput(domain)`; entries that return `null` are dropped;
    - entries for the same site are merged, later overrides winning;
    - overrides other than the four chip categories are dropped.
  - **Classifier changes:**
    - `c_user` and `xs` move to `authentication`;
    - `datr` and `sb` move to `necessary`;
    - `intercom-session-*`, `intercom-id-*` and `intercom-device-id-*` move to `functional`;
    - the tracking pattern becomes `/^intercom[-_](?!session-|id-|device-id-)/`;
    - `fr`, `_fbp` and `_fbc` stay `tracking`.

- [ ] **Step 1: Write the failing tests**

```js
// test/cookie-rules.test.js
const MUST_KEEP = [ // C1, C3, B11: bot defence, load balancer, queue, payment, CDN, consent, sign-in
  ['__cf_bm', '.example.com'], ['cf_clearance', '.example.com'], ['_abck', '.shop.com'], ['bm_sz', '.shop.com'],
  ['AWSALB', 'app.com'], ['AWSALBCORS', 'app.com'], ['QueueITAccepted-SDFrts345E-V3_x', '.tickets.com'],
  ['__stripe_mid', '.shop.com'], ['__stripe_sid', '.shop.com'], ['OptanonConsent', '.news.com'],
  ['euconsent-v2', '.news.com'], ['CookieConsent', 'site.com'], ['c_user', '.facebook.com'], ['xs', '.facebook.com'],
  ['datr', '.facebook.com'], ['sb', '.facebook.com'], ['test_cookie', '.example.com'], ['MUID', '.office.com'],
];
for (const [name, domain] of MUST_KEEP) test(`kept in every mode: ${name}`, () => {
  for (const prefs of [simpleStrict, advancedAllOff]) assert.equal(R.shouldDelete(classify(name, domain), prefs, patternsMatchingEverything, ctx(name, domain)), false);
});
test('test_cookie on doubleclick.net is deleted as advertising', () => {});
test('functional kept in Simple by default, deleted when simple.functional is false', () => {});
test('age rule deletes a long-lived tracker but never functional or floor cookies', () => {});
test('per-site chip decides before patterns and mode', () => {});
test('autoApply off deletes nothing', () => {});
test('migrateCustomRules normalises, merges, drops suffixes, wildcards and floor overrides', () => {
  const { rules, changed } = R.migrateCustomRules({ domains: [
    { domain: 'https://www.shop.com/x', overrides: { tracking: true, session: false } },
    { domain: 'shop.com', overrides: { analytics: false } }, { domain: 'co.uk', overrides: {} }, { domain: '*.ads.com', overrides: {} },
  ], maxAgeDays: null, blockedPatterns: [] });
  assert.equal(changed, true);
  assert.deepEqual(rules.domains, [{ domain: 'shop.com', overrides: { tracking: true, analytics: false } }]);
});
// test/cookie-classifier.test.js additions: the reclassification table and intercom split
```
Any MUST_KEEP name the classifier does not already put in the floor shows up as a failure. Fix those by adding the name to `necessary` in the classifier, citing the cookie's documented purpose in a comment. Do not add a special case in `shouldDelete`.

- [ ] **Step 2: Run and confirm failure**: `node --test test/cookie-rules.test.js test/cookie-classifier.test.js` gives FAIL.
- [ ] **Step 3: Implement** the module and the classifier edits.
- [ ] **Step 4: Run and confirm they pass**: `npm test` gives PASS.
- [ ] **Step 5: Commit**

```bash
git add utils/cookie-rules.js utils/cookie-classifier.js test/cookie-rules.test.js test/cookie-classifier.test.js
git commit -m "feat: one cookie rule with a floor that patterns, imports and modes cannot break"
```

---

### Task 13: Deletion queue and cookie wiring

**Files:**
- Create: `utils/deletion-queue.js`, `worker/cookies.js`, `test/deletion-queue.test.js`, `test/cookie-wiring.test.js`, `test/e2e/cookies.spec.js`, `test/e2e/fixtures/trackers.html`
- Modify:
  - `background.js`: `cookies.onChanged` goes to `CJCookies.onChanged`; `webNavigation.onBeforeNavigate`, `onCommitted` and `onErrorOccurred` feed the queue's navigation state;
  - `worker/messages.js`: delete `DELETE_COOKIE` and `DELETE_CATEGORY`; `GET_COOKIES` strips `value` and reads with `storeId` and `partitionKey: {}`; `APPLY_PREFS` goes through `CJCookies.applyPreferences`;
  - `worker/lifecycle.js`: the customRules migration at start;
  - `manifest.json`: `"minimum_chrome_version": "120"`.

**Interfaces:**
- Consumes: `CookieJarRules` (Task 12), `CookieJarPolicy.cookieHeld` (Task 6), `CJPauses.heldState` (Task 9), `CookieClassifier`.
- Produces:
  - **`CookieJarQueue.create({graceMs = 5000, maxDeferMs = 30000}) -> queue`:**
    - `add(key: string, site: string, now: number)` keeps the first `seenAt` for a key.
    - `setNavigation(tabId, sites: string[] | null)`: `null` clears it.
    - `takeDue(now) -> {key, site, seenAt}[]` removes the due items. An item is due when `now >= seenAt + graceMs`, and, while its site is in any tab's in-flight navigation sites, also `now >= seenAt + maxDeferMs`.
    - `nextDueAt(now) -> number | null`.
  - **`CJCookies.onChanged({removed, cookie, cause})`.** It ignores removals.
    - For a set, it classifies with the cookie's own host. If `!cookieHeld(...)` and `shouldDelete(...)`, it enqueues the key.
    - Key: `storeId|domain|path|name|partitionKey.topLevelSite`.
    - Then it schedules `process` at `nextDueAt`.
  - **`CJCookies.applyPreferences(url, tabId)`** runs `cookies.getAll({url, storeId, partitionKey: {}})` and enqueues the same way.
  - **`CJCookies.process(now)`.** For each due item:
    1. Re-read the cookie with `cookies.get({url, name, storeId, partitionKey})`.
    2. If it still exists, re-check the hold and the rule against fresh `heldState`, prefs and custom rules.
    3. Call `cookies.remove({url, name, storeId, partitionKey})`.
    4. Count the deletion only if a second `cookies.get` returns `null`.

    The URL is `(secure ? 'https://' : 'http://') + host (leading dot stripped) + path`. Counting appends to `local.blockedLog` only for store `'0'` and bumps today's badge count.
  - **`CJCookies.storeIdFor(tabId) -> Promise<string>`**, via `cookies.getAllCookieStores()`.
  - **Navigation feed.** `onBeforeNavigate` in an outermost frame calls `setNavigation(tabId, [topSite, siteOf(target url)])`. `onCommitted` and `onErrorOccurred` in that frame call `setNavigation(tabId, null)`.

- [ ] **Step 1: Write the failing tests**

```js
// test/deletion-queue.test.js
test('due after 5 s', () => { const q = Q.create(); q.add('k', 'a.com', 0); assert.equal(q.takeDue(4999).length, 0); assert.equal(q.takeDue(5000).length, 1); });
test('a navigation involving the site defers up to 30 s, other sites keep 5 s', () => {
  const q = Q.create(); q.add('k1', 'a.com', 0); q.add('k2', 'b.com', 0); q.setNavigation(7, ['a.com', 'idp.com']);
  assert.deepEqual(q.takeDue(5000).map(i => i.key), ['k2']); assert.equal(q.takeDue(29999).length, 0);
  assert.deepEqual(q.takeDue(30000).map(i => i.key), ['k1']);
});
test('navigation end releases deferred items at once', () => {});
// test/cookie-wiring.test.js (stub + clock)
test('removal targets the cookie exactly', async () => {
  // __Host-sid {secure:true, path:'/', domain:'shop.com'} -> remove url 'https://shop.com/'
  // partitioned {partitionKey:{topLevelSite:'https://top.com'}} -> remove called with that partitionKey and storeId '1' for incognito
});
test('counts only a confirmed deletion', async () => {
  // stub remove resolves details but cookie stays -> nothing appended to blockedLog
});
test('a held cookie is not deleted at its re-check (paused site, unknown tab, sign-in list)', async () => {});
test('incognito deletions are not written to local storage', async () => {});
test('GET_COOKIES carries no values', async () => {});
test('DELETE_COOKIE and DELETE_CATEGORY no longer exist', async () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/deletion-queue.test.js test/cookie-wiring.test.js` gives FAIL.
- [ ] **Step 3: Implement** the interfaces. Delete `getClassifiedCookies`, `removeCookie`, `checkCustomRules` and the old `applyPreferences` body from the worker code.
- [ ] **Step 4: Add the scenario** `tracker-deleted` in `cookies.spec.js`. `trackers.html` sets `_gcl_au=1` (advertising), `_fbp=1` (tracking), `sessionid=1` (session) and `lang=en` (functional; the classifier matches `/^lang$/i`). After 8 s: `_gcl_au` and `_fbp` are gone, and `sessionid` and `lang` remain.
- [ ] **Step 5: Run all tests**: `npm test && npm run test:e2e` gives PASS. `unknown-banner`'s 10 s tracker check still passes.
- [ ] **Step 6: Commit**

```bash
git add utils/deletion-queue.js worker/cookies.js worker/messages.js worker/lifecycle.js background.js manifest.json test/deletion-queue.test.js test/cookie-wiring.test.js test/e2e/cookies.spec.js test/e2e/fixtures/trackers.html
git commit -m "feat: deletion queue with grace, re-checks, exact removal and honest counts"
```

---

### Task 14: Covered-page and locked-page checks (R4)

**Files:**
- Create: `utils/page-check.js`, `worker/pagecheck.js`, `test/page-check.test.js`, `test/pagecheck-wiring.test.js`, `test/e2e/page-checks.spec.js`, and fixtures `cmp-leftover-overlay.html`, `cmp-cosmetic-lock.html`, `scroll-lock-after-mount.html`, `fullscreen-app-cmp.html`, `plain.svg`, `plain.xml`
- Modify:
  - `content.js`: answer `GET_PAGE_STATE`;
  - `manifest.json`: the `content.js` entry's `js` becomes `["utils/page-check.js", "content.js"]`;
  - `worker/lifecycle.js`: re-inject both files;
  - `worker/engine.js`: `beforeAction` takes the snapshot; `autoconsentDone` calls `CJPageCheck.afterDone`;
  - `worker/policy.js`: feed `autoPauses`;
  - `worker/messages.js`: `TURN_BACK_ON`; `RESUME_SITE` also clears the site's auto record;
  - `worker/tabs.js`: expiry at the top commit;
  - `test/lint-content.test.js`: also lint `utils/page-check.js`.

**Interfaces:**
- Consumes: `CJEngine.beforeAction` hook (Task 8), `CJPauses.removeEngineStyles` (Task 9), `CJTabs.refreshBadge` (Task 11), `CookieJarSite.isLocal`.
- Produces:
  - **`CookieJarPageCheck`**, assigned to `globalThis` only if absent. Its pure functions:
    - `samplePoints(w, h) -> [x, y][]`: the centre plus `(w*0.25, h*0.25)`, `(w*0.75, h*0.25)`, `(w*0.25, h*0.75)` and `(w*0.75, h*0.75)`.
    - `isCoverCandidate(d) -> boolean` takes `d = {tag, position, isDialog, ariaModal, coverage, hasText, hasInteractive, containsFocus, busy, hasMedia}`. It is true only when all of these hold:
      - `tag` is not one of `html`, `body`, `video`, `canvas`, `iframe`, `img`, `svg`, `picture`, `embed`, `object`;
      - `position` is `fixed` or `sticky`;
      - the element is not a dialog and not `aria-modal`;
      - `coverage >= 0.9`;
      - `hasText`, `hasInteractive`, `containsFocus`, `busy` and `hasMedia` are all false.
    - `coverVerdict({hits: (layerKey|null)[], snapshotKeys: Set}) -> {covered: boolean, layerKey}`: at least 4 of 5 hits share one non-null `layerKey` that is in `snapshotKeys`.
    - `lockVerdict({baselineScrollable, lockedNow, visibleModal}) -> boolean`: `baselineScrollable === true && lockedNow && !visibleModal`.

    Its DOM readers (read-only):
    - `layerAt(doc, x, y)`: the nearest fixed or sticky ancestor-or-self of the topmost element, looking into open shadow roots;
    - `describe(el, win)`;
    - `isLockedNow(doc, win)`: `html` or `body` `overflow-y` is `hidden` or `clip`, or `body` is `position: fixed`;
    - `hasVisibleModal(doc)`.

    A missing `body` means not locked and not covered.
  - **`GET_PAGE_STATE {op}`** in `content.js`. Layer keys come from a `WeakMap` counter.
    - `'snapshot'` stores the set of layer keys at the 5 points and answers `{ok: true}`.
    - `'sample'` answers `{readyState, cover: coverVerdict(...), locked: lockVerdict(...)}`.
  - **`CJPageCheck`** (worker):
    - `snapshot(tabId)` sends `GET_PAGE_STATE {op: 'snapshot'}` to `topDocumentId`, with a 500 ms timeout.
    - `afterDone(tabId, documentId)`:
      1. After 1.5 s, run `CJPolicy.forTab`; stop unless it is `active`.
      2. Sample the top doc until `readyState === 'complete'`, retrying every 500 ms for up to 10 s. That is sample A; 3 s later, take sample B.
      3. `covered` = A and B covered by the same `layerKey`. `locked` = `doc.engine.isCosmetic` and both samples locked.
      4. If either holds, call `CJPauses.removeEngineStyles(tabId, [documentId, topDocumentId], ['autoconsent-css-rules'])`.
      5. Unless `isLocal(topUrl)`, write `autoPauses[topSite] = {kind: 'banner', reason: covered ? 'auto-page-covered' : 'auto-page-locked', since, until: since + 7 * 86400000}`. It goes to `local.autoPauses`, or `session.incognitoAutoPauses` in incognito.
      6. Set the tab's `mark: '!'` and call `refreshBadge`.
    - `turnBackOn(tabId)` deletes the record for the tab's top site.
    - `expireOnCommit(tabId, site, now)` deletes the record when `now >= until`. `onTopCommit` calls it.
  - **`TURN_BACK_ON {tabId, reason}`** calls `turnBackOn` for the auto reasons.
  - **`CJLifecycle.onWindowRemoved`** also clears `session.incognitoAutoPauses` when the last incognito window closes.

- [ ] **Step 1: Write the failing tests**

```js
// test/page-check.test.js
test('samplePoints', () => assert.deepEqual(K.samplePoints(800, 600), [[400, 300], [200, 150], [600, 150], [200, 450], [600, 450]]));
test('a textless full-viewport fixed layer is a candidate; an app root with text is not', () => {
  const base = { tag: 'div', position: 'fixed', isDialog: false, ariaModal: false, coverage: 1, hasText: false,
                 hasInteractive: false, containsFocus: false, busy: false, hasMedia: false };
  assert.equal(K.isCoverCandidate(base), true);
  for (const k of ['hasText', 'hasInteractive', 'containsFocus', 'busy', 'hasMedia', 'isDialog', 'ariaModal'])
    assert.equal(K.isCoverCandidate({ ...base, [k]: true }), false, k);
  assert.equal(K.isCoverCandidate({ ...base, coverage: 0.89 }), false);
  assert.equal(K.isCoverCandidate({ ...base, tag: 'iframe' }), false);
});
test('a layer that appeared after the snapshot never counts', () => {
  assert.equal(K.coverVerdict({ hits: [5, 5, 5, 5, 1], snapshotKeys: new Set([1]) }).covered, false);
  assert.equal(K.coverVerdict({ hits: [5, 5, 5, 5, 1], snapshotKeys: new Set([5]) }).covered, true);
});
test('locked only when scrollable at load and no modal remains', () => {});
// test/pagecheck-wiring.test.js
test('covered twice by the same layer: styles removed, 7-day banners-off record, ! mark', async () => {});
test('local sites get the style removal but no record', async () => {});
test('a pause that lands before the check cancels it', async () => {});
test('the record ends only at a top-level commit after until; Turn back on and Resume end it at once', async () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/page-check.test.js test/pagecheck-wiring.test.js` gives FAIL.
- [ ] **Step 3: Implement** the interfaces.
- [ ] **Step 4: Run the lint and unit tests**: `npm test` gives PASS, and `utils/page-check.js` passes the read-only lint.
- [ ] **Step 5: Add scenarios** (D2, E6) in `page-checks.spec.js`:
  - **`cmp-leftover-overlay`.** A cwarn banner plus `#cwarn-backdrop`: fixed, `inset: 0`, textless, a sibling the hide rule does not hide. After `'done'` and about 6 s:
    - `style#autoconsent-css-rules` is absent and `#cwarn-box` is visible;
    - `local.autoPauses['overlay.test'].reason === 'auto-page-covered'`.
  - **`cmp-cosmetic-lock`.** The cwarn script locks `body` overflow after `DOMContentLoaded`; hiding the box leaves the lock. Same assertions, with `'auto-page-locked'`.
  - **`scroll-lock-after-mount`.** An app with no CMP locks `html` after mount. After settling (`'nothing'`), `html` stays `overflow: hidden`, `html` and `body` carry no `style` written by Cookie Jar, and there is no record.
  - **`fullscreen-app-cmp`.** A fixed full-viewport app root with text and buttons, plus a truyo banner. The banner is rejected (`'done'`), the root is visible, and there is no record.
- [ ] **Step 6: Add the scenario** `no-body-documents` (Review Focus 5): load `plain.svg` and `plain.xml` top-level.
  - `CONTENT_READY` arrived. Check through a `session.tabs` doc field set by `onContentReady` (add `contentReady: true` to the doc record).
  - `chrome.tabs.sendMessage(tabId, {type: 'GET_PAGE_STATE', op: 'sample'})` from the worker answers `cover.covered === false` and `locked === false`.
- [ ] **Step 7: Run all tests**: `npm test && npm run test:e2e` gives PASS.
- [ ] **Step 8: Commit**

```bash
git add utils/page-check.js worker/pagecheck.js content.js manifest.json worker/lifecycle.js worker/engine.js worker/policy.js worker/messages.js worker/tabs.js test/page-check.test.js test/pagecheck-wiring.test.js test/lint-content.test.js test/e2e/page-checks.spec.js test/e2e/fixtures/cmp-leftover-overlay.html test/e2e/fixtures/cmp-cosmetic-lock.html test/e2e/fixtures/scroll-lock-after-mount.html test/e2e/fixtures/fullscreen-app-cmp.html test/e2e/fixtures/plain.svg test/e2e/fixtures/plain.xml
git commit -m "feat: notice covered or locked pages after a banner action and step back"
```

---

### Task 15: Popup status line, rows and "Something broken?"

**Files:**
- Modify: `popup/popup.html`, `popup/popup.css`, `popup/popup.js`, `worker/messages.js`
- Create: `test/site-status.test.js`, `test/e2e/popup.spec.js`

**Interfaces:**
- Consumes: `CJPolicy.forTab` (Task 7); `CookieJarStatus` (Task 6); `PAUSE_SITE`/`RESUME_SITE` (Task 9); `TURN_BACK_ON` (Task 14); `RELOAD_TAB` (Task 11); `local.notices` (Tasks 11, 18).
- Produces:
  - **`GET_SITE_STATUS {tabId}`** returns:
    ```
    { site, url, incognito, mode, reasons, actions, notes, paused: boolean }
    ```
    - A tab record with no outermost doc is probed with `executeScript({target: {tabId}, func: () => 1})`, unless the URL is not http(s) or is a sign-in provider page. A failure means `no-access`. Success calls `CJLifecycle.reinjectTab(tabId)`, which marks the tab `unknown`.
    - `notes` holds:
      - `left-alone` notes from docs whose `leftAlone` is `typing` or `paused`;
      - `{kind: 'also-holding', sites}` when paused and `frameSites` holds sites other than the top;
      - `{kind: 'incognito-reset'}` in incognito when `session.meta.incognitoReset` is set.
  - **Popup markup.**
    - The `.site-info-bar` shows "{site} · {n} blocked", as today but with the site from the status.
    - New `#statusLine` (`aria-live="polite"`) with one row per reason: a dot (classes `status-dot--active`, `--banners-off`, `--stand-down`), the `CookieJarStatus.text`, and its action buttons, except `something-broken`, which renders once as the `#btnBroken` link on the right. Below it is `#statusNotes`.
    - Three cookie-toggle rows replace `#autoConsentRow` and the four `.toggle-row`s:

      | Id | Flavour | Label | Checked when | A change writes |
      |---|---|---|---|---|
      | `tog-banners` | choc | "Auto-reject banners" | `autoConsent.enabled` | that value |
      | `tog-trackers` | the old tracking row's flavour | "Block trackers & ads" | Simple: `!simple.optional`; Advanced: tracking, advertising and analytics all `false` | Simple: `simple.optional = !checked`; Advanced: all three categories `= !checked` |
      | `tog-functional` | matcha | "Keep site preferences" | Simple: `simple.functional !== false`; Advanced: `categories.functional !== false` | the matching field |

      Each row keeps its `ⓘ` info button. Update `COOKIE_INFO` for `banners`, `trackers` and `functional`; each text begins with "On all sites:", so the rows say they act everywhere. Delete `TOGGLE_CATS` and the Session, Auth and Third-party rows.
    - The dead settings modal (`#settingsOverlay` content, `syncSettingsToggles` and the modal handlers) is removed. First verify that nothing opens it. Its styles are reused for `#brokenSheet`:
      1. Step 1: "Pause Cookie Jar on {site}? It stops changing this site right away." with [Pause on this site] [Cancel].
      2. Step 2: [Reload page] [Done].

      In `not-web` and `no-access`, the sheet says "Cookie Jar is not acting on this page." with [Done].
  - **Action handlers:**

    | Action | What it does |
    |---|---|
    | `resume` | `RESUME_SITE` |
    | `turn-back-on` | `TURN_BACK_ON` |
    | `run-on-local-sites` | sets `prefs.runOnLocalSites = true`, then toasts "On for local sites. Reload the tab to apply." |
    | `reload-tab` | `RELOAD_TAB` |
    | `turn-on` | sets `autoApply = true` if it was false; else Simple `simple.optional = false`; else Advanced sets the three tracker categories `false`; then `APPLY_PREFS` |

    After every action, the popup re-renders from `GET_SITE_STATUS`.
  - **First-open view.** While `local.notices.firstOpen` is absent, `#firstOpen` replaces the rows. It holds the title "Welcome to Cookie Jar", the text "Cookie Jar rejects cookie banners it recognises and deletes tracking cookies. It stays out of the way on sign-in pages, local sites and any site you pause." and [Got it]. The button sets `firstOpen = 'shown'`.
  - **Banners-visible notice.** While `local.notices.bannersVisible === 'pending'`, `#noticeBanners` shows "Auto-reject is off, so cookie banners now stay visible. Cookie Jar no longer hides them." with [OK]. The button sets it to `'shown'`.
  - **Full page.** `#btnFullPage` opens `fullpage/fullpage.html?from=<tabId>` and no longer writes `_originTabUrl`.

- [ ] **Step 1: Write the failing tests** `test/site-status.test.js` (stub)

```js
test('active tab: Active here with Something broken', async () => {});
test('paused site with a typing note and frame sites', async () => {
  // reasons ['paused-by-you'], actions [{reason:'paused-by-you', action:'resume'}],
  // notes [{kind:'left-alone', why:'typing'}, {kind:'also-holding', sites:['tracker.net']}]
});
test('no record and executeScript fails: no-access', async () => {});
test('no record and executeScript works: tab-unknown and content.js injected', async () => {});
test('chrome:// tab: not-web without probing', async () => {});
test('several reasons show together, top first', async () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/site-status.test.js` gives FAIL.
- [ ] **Step 3: Implement** the handler and the popup changes. Keep the 374×353 size, palette and hand-drawn borders. Render every string with `textContent`.
- [ ] **Step 4: Add scenarios** in `popup.spec.js`. Open the popup as a page in an inactive tab of the same window: `sw.evaluate(() => chrome.tabs.create({url: chrome.runtime.getURL('popup/popup.html'), active: false}))`, then take that `Page` from `context.waitForEvent('page')`. Its `tabs.query({active, currentWindow})` then resolves to the fixture tab.
  - **`popup-states`** (G1, Phase 1 subset). Check each state's exact text and that its action does what it says:
    - active: "Active here";
    - paused: "Paused on cwarn.test", then [Resume] gives "Active here";
    - local: "Local site: Cookie Jar stays out of the way", then [Run on local sites] sets the pref;
    - not-web: a `chrome://version` tab (opened with `tabs.create`) shows "Cookie Jar doesn't run on this page";
    - auto-page-covered, from the Task 14 fixture: [Turn back on] removes the record.
  - **`popup-broken-flow`** (F1, without Report). "Something broken?", then [Pause on this site]: the site is paused, the engine style is removed live, and the sheet shows [Reload page] [Done]. [Done] closes the sheet.
  - **The `typing` note.** After `late-cmp-form`, the popup shows "Banner left alone: you were typing".
- [ ] **Step 5: Run all tests**: `npm test && npm run test:e2e` gives PASS.
- [ ] **Step 6: Commit**

```bash
git add popup/popup.html popup/popup.css popup/popup.js worker/messages.js test/site-status.test.js test/e2e/popup.spec.js
git commit -m "feat: popup explains every state with an action; new rows and Something broken"
```

---

### Task 16: Options and full page

**Files:**
- Modify: `options/options.js`, `options/options.html`, `fullpage/fullpage.html`, `fullpage/fullpage.js`
- Create: `test/e2e/fullpage.spec.js`

**Interfaces:**
- Consumes: `CookieJarSite.normaliseSiteInput` (Task 5), `CookieJarRules.migrateCustomRules` (Task 12), `?from=<tabId>` (Task 15).
- Produces:
  - **Options, Advanced.**
    - `ADVANCED_DEFS` loses `third-party` and `unknown`.
    - `necessary`, `session` and `authentication` are `required` and show the tag "Always kept" (instead of "Always on").
    - Simple mode gains a "Site preferences" switch, `#simpleFunctional`: description "Remember settings like language and layout (functional cookies).", bound to `preferences.simple.functional`.
  - **Full page, per-site rules.**
    - Load `../vendor/tldts/tldts.bundle.js` and `../utils/site.js` before `fullpage.js`.
    - The add-rule input uses `normaliseSiteInput`. On `null`, show inline "Enter a site like example.com" and do not save.
    - Chips cover only `tracking`, `advertising`, `analytics` and `functional`.
    - Each rule's `domain` renders with `textContent`.
    - The age-rule copy (`fullpage.html:261`) becomes exactly: "Block any cookie that persists longer than the chosen number of days. Functional cookies and cookies Cookie Jar always keeps are not affected."
  - **Full page, Back.** `#btnBack` reads `from` from `location.search`.
    - If `chrome.tabs.get(from)` succeeds, it calls `chrome.windows.update(tab.windowId, {focused: true})` and `chrome.tabs.update(from, {active: true})`, then closes its own tab (`chrome.tabs.getCurrent` → `chrome.tabs.remove`).
    - If the tab is gone, it only closes.
    - It never navigates. All `_originTabUrl` reads are deleted.

- [ ] **Step 1: Write the failing scenario** `fullpage-back` (H8) in `fullpage.spec.js`:
  - Open `cwarn.test/plain.html` (tab A) and remember its URL. Open `fullpage/fullpage.html?from=<A>` in a new tab and click `#btnBack`.
  - The full page closes, tab A is active, and A's URL is unchanged.
  - A second case: close A first; Back only closes the full page, and no new tab or navigation happens.
- [ ] **Step 2: Run and confirm failure**: `npm run test:e2e -- --test-name-pattern=fullpage-back` gives FAIL.
- [ ] **Step 3: Implement** the Options and full-page changes. Add one more scenario check: typing `co.uk` in the per-site input shows the inline message and saves nothing (read `sync.customRules` from the worker).
- [ ] **Step 4: Run all tests**: `npm test && npm run test:e2e` gives PASS.
- [ ] **Step 5: Commit**

```bash
git add options/options.js options/options.html fullpage/fullpage.html fullpage/fullpage.js test/e2e/fullpage.spec.js
git commit -m "feat: floor categories always kept in settings; site-normalised rules; Back by tab id"
```

---

### Task 17: Bundled fonts and a clean CSP

**Files:**
- Create: `styles/fonts.css`, `test/lint-fonts.test.js`
- Generated and committed: `styles/fonts/fredoka-latin-wght-normal.woff2`, `styles/fonts/fredoka-one-latin-400-normal.woff2`, `styles/fonts/inter-latin-wght-normal.woff2`, `styles/fonts/OFL.txt`
- Modify: `scripts/build-autoconsent.mjs` (copy the three latin woff2 files and the OFL licence); `package.json` (exact devDependencies `@fontsource-variable/fredoka@5.3.0`, `@fontsource/fredoka-one@5.3.0`, `@fontsource-variable/inter@5.3.0`); `popup/popup.css:3`; `styles/common.css:4`; `fullpage/fullpage.html:7-9`; `manifest.json` CSP

**Interfaces:**
- Produces:
  - **`styles/fonts.css`**, with `font-display: swap` throughout:
    - `@font-face` "Fredoka" (weights 300 to 700, variable);
    - `@font-face` "Fredoka One" (400);
    - `@font-face` "Inter" (weights 100 to 900, variable).
  - **Font fallbacks.** Existing `font-family` stacks keep their system fallbacks.
  - **CSP** `extension_pages` becomes exactly `"script-src 'self'; object-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self';"`.

- [ ] **Step 1: Write the failing lint** `test/lint-fonts.test.js`. It fails if any `listShipped()` `.css`, `.html` or `manifest.json` contains `fonts.googleapis.com` or `fonts.gstatic.com`, or an `@import url(http`, or if the CSP allows any `https:` source.
- [ ] **Step 2: Run and confirm failure**: `node --test test/lint-fonts.test.js` gives FAIL.
- [ ] **Step 3: Implement.** Install the packages and extend the build. If a file name differs in the installed package version, copy that package's latin file under the destination names above. Run `npm run build`. Replace the imports: `popup.css` gets `@import url('../styles/fonts.css');`, `common.css` gets `@import url('fonts.css');`, and `fullpage.html` gets `<link rel="stylesheet" href="../styles/fonts.css">`. Update the CSP.
- [ ] **Step 4: Run all tests**: `npm test && npm run test:e2e` gives PASS. Add one popup check in `popup.spec.js`:
  - while the popup loads, no request leaves the extension origin (`page.on('request')`);
  - after `document.fonts.ready`, both `document.fonts.check('16px "Fredoka One"')` and `document.fonts.check('16px "Inter"')` are true.
- [ ] **Step 5: Commit**

```bash
git add styles/fonts.css styles/fonts/fredoka-latin-wght-normal.woff2 styles/fonts/fredoka-one-latin-400-normal.woff2 styles/fonts/inter-latin-wght-normal.woff2 styles/fonts/OFL.txt scripts/build-autoconsent.mjs package.json package-lock.json popup/popup.css styles/common.css fullpage/fullpage.html manifest.json test/lint-fonts.test.js test/e2e/popup.spec.js
git commit -m "fix: bundle fonts; no requests to Google font hosts"
```

---

### Task 18: Install behaviour and no suggested shortcut

**Files:**
- Modify: `worker/lifecycle.js`, `manifest.json`
- Create: `test/install.test.js`

**Interfaces:**
- Consumes: `CJLifecycle.onInstalled` (Task 11), `local.notices` (Task 15).
- Produces:
  - **`onInstalled({reason: 'install'})`** writes nothing to `storage.sync`. After `setTimeout(5000)`, it reads `sync.preferences` and `chrome.windows.getAll()`.
    - With no synced preferences and no window in `state: 'fullscreen'`, it calls `tabs.create({url: chrome.runtime.getURL('fullpage/fullpage.html'), active: false})` and sets `local.notices.firstOpen = 'shown'`.
    - Otherwise it opens nothing, and the popup shows its first-open view.
  - **`onInstalled({reason: 'update'})`** sets `notices.firstOpen = 'shown'` if absent, so existing users never see the welcome view.
  - **Manifest.** `commands._execute_action` keeps only `"description": "Open Cookie Jar"`; there is no `suggested_key`.

- [ ] **Step 1: Write the failing tests** `test/install.test.js`

```js
test('install writes nothing to sync', async () => { /* emit onInstalled install; advance 6 s; no storage.sync.set call */ });
test('fresh install opens the welcome page in the background after 5 s', async () => {
  // advance 4999 -> no tabs.create; advance 1 -> tabs.create with active:false; notices.firstOpen 'shown'
});
test('synced preferences arriving means no welcome page', async () => {});
test('a fullscreen window means no welcome page', async () => {});
test('update marks the first-open view as seen', async () => {});
test('manifest has no suggested shortcut', () => {
  const m = JSON.parse(readFileSync('manifest.json', 'utf8'));
  assert.equal(m.commands._execute_action.suggested_key, undefined);
});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/install.test.js` gives FAIL.
- [ ] **Step 3: Implement.** Delete today's `sync.set(DEFAULT_PREFS)` at install and its immediate `tabs.create`.
- [ ] **Step 4: Run all tests**: `npm test` gives PASS.
- [ ] **Step 5: Commit**

```bash
git add worker/lifecycle.js manifest.json test/install.test.js
git commit -m "fix: write nothing at install, open the welcome page quietly, drop Ctrl+Shift+Y"
```

---

### Task 19: CI and the engine-rules lint

**Files:**
- Create: `test/engine-rules-lint.test.js`, `.github/workflows/ci.yml`
- Modify: `scripts/package.mjs` (only if the run shows a missing file)

**Interfaces:**
- Consumes: `CookieJarEngineConfig.DISABLED_CMPS` (Task 7), `listShipped` (Task 3).
- Produces:
  - **The lint.** It walks `optOut` and `detectCmp` steps recursively (`then`, `else`, `any`, `steps`, `if`) over every JSON rule in `node_modules/@duckduckgo/autoconsent/rules/{autoconsent,generated}/`.
    - **(a)** Every `DISABLED_CMPS` name exists among `compact-rules.json` rule names (`x[1]`, a string or an index into `s`).
    - **(b)** A `click` or `waitForThenClick` step with `all: true` is flagged unless its rule is disabled, when any comma-separated part of its selector (split at depth 0) meets all of these after stripping `:not()`/`:is()`/`:where()`/`:has()` and pseudo-classes:
      - no `#`, no `.` and no combinator;
      - attribute selectors limited to `type`, `role`, `aria-checked`, `checked`, `disabled` and `aria-pressed`.
    - **(c)** A `detectCmp` `exists` selector is flagged unless its rule is disabled, when the rule has no `runContext.urlPattern` and every part consists only of Tailwind-style utility classes (an optional `div`, `section`, `aside`, `footer` or `span` tag). A class counts as a utility class when its last `:`-separated segment, with backslash escapes removed, matches:
      ```js
      /^(fixed|absolute|relative|sticky|static|inset(-.*)?|(top|bottom|left|right)-.*|z-.*|flex(-.*)?|grid(-.*)?|block|hidden|p[xytrbl]?-.*|m[xytrbl]?-.*|w-.*|h-.*|bg-.*|text-.*|font-.*|shadow(-.*)?|rounded(-.*)?|border(-.*)?|items-.*|justify-.*|gap-.*|space-[xy]-.*|max-w-.*|min-h-.*|overflow-.*|opacity-.*|transition(-.*)?|duration-.*|container)$/
      ```
      Parts with `#`, `[`, whitespace or a combinator, after the pseudo-class stripping in (b), are not utility-only.
    - The test also asserts that, with the disabled list emptied, it flags exactly `automattic-cmp-optout`, `aws.amazon.com` and `no-transit-consent` on 18.14.0. The heuristics are therefore pinned too.
  - **`ci.yml`:**
    - Triggers: `pull_request`, `push` to `master` and `feat/**`, `workflow_dispatch`. Node 24.
    - Job `unit`: `npm ci`, `npm run build`, `git diff --exit-code -- vendor/ styles/fonts/`, `npm test`.
    - Job `scenarios`: `actions/checkout` with `fetch-depth: 0` (the update scenario needs `e589faf`), `npm ci`, `npx playwright install --with-deps chromium`, `npm run test:e2e`.
    - Job `package`: `npm ci`, `npm run package`.

- [ ] **Step 1: Write the lint test** with the assertions above. Run `node --test test/engine-rules-lint.test.js`; the expected result is PASS, since the disabled list already covers the three.
- [ ] **Step 2: Prove the lint catches a regression.** Temporarily remove `no-transit-consent` from `DISABLED_CMPS`, run the test and confirm FAIL naming `no-transit-consent`. Restore it.
- [ ] **Step 3: Write `ci.yml`**, then run each job's commands locally: `npm ci && npm run build && git diff --exit-code -- vendor/ styles/fonts/ && npm test && npm run test:e2e && npm run package`. Everything passes, and the package step reports no missing referenced assets.
- [ ] **Step 4: Commit**

```bash
git add test/engine-rules-lint.test.js .github/workflows/ci.yml
git commit -m "ci: unit, scenario and package jobs; lint the engine's rules on every change"
```

---

## Not in this plan (Phase 2 and 3, spec section 6)

- **Phase 2:**
  - the sign-in detector and holds, the generated provider list and the weekly job;
  - live-session holds;
  - breakage rules R1 to R3, strikes and budgets;
  - snooze;
  - the remaining popup reasons, `setTitle`, reflow and accessible names, the rows' "mixed" state (G2) and "Only this site? Pause here instead." (G7);
  - the settings writers, "Choose again on this site", the import preview and per-site chips on paused sites;
  - "Forget Cookie Jar's history", the Report route, stats and the badge attribution fix;
  - removing `web_accessible_resources`;
  - visit-scoped analytics IDs (Q4).
- **Phase 3:** the canary, the documents and privacy texts, the issue template and the version bump to 1.2.0.
