# Full page redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild Cookie Jar's full page as five sections (Home, Statistics, Sites, Settings, Help) in a fixed frame with a list down the left, take in the Options page, and keep every behaviour the page and Options have today.

**Architecture:** Pure logic goes into small utils-style modules with node unit tests: the address router (`utils/route.js`), the Statistics view models (`utils/stats-view.js`), the cookie-kinds mapping (`utils/kinds.js`) and the Sites row model (`utils/sites-model.js`). `fullpage/fullpage.js` is split by section into classic scripts, each defining one global (`FullPageFrame`, `FullPageStatistics`, …) over shared helpers in `fullpage/shared.js`; the frame shows one `<section>` at a time from the address hash. Each task moves one area out of the old file and rewrites the e2e tests that check it; the last task turns `options/options.html` into a redirect to `#settings` and deletes what is left of the old page.

**Tech Stack:** Chrome MV3; classic scripts loaded by `<script>` tags (no bundler, no new dependencies); HTML/CSS with inline SVG; native `<dialog>` and `<details>`; `node:test` unit tests through `test/helpers/load.js`; Playwright e2e through `test/e2e/harness.js`.

**Spec:** docs/superpowers/specs/2026-12-20-fullpage-redesign-design.md

## Global Constraints

- Git: branch `feat/fullpage-redesign`; commit locally after each task; never push; never amend or rewrite history; stage files by name (`git add <file> …`), never `git add -A` or `git add .`.
- Leave alone: the owner's uncommitted deletions `screenshots/stats-mockup.html` and `test-consent-banners.cjs`; untracked `.claude/`, `.superpowers/`, `.vscode/`, `cookie-jar/`; `dist/` (never write into it); the `package.json` scripts.
- "Version stays 1.1.2 until the owner raises it." The list shows `v${chrome.runtime.getManifest().version}`.
- "Chrome 120 or later (manifest `minimum_chrome_version`); no new permissions." No API newer than Chrome 120 (no CSS anchor positioning); `manifest.json` permissions and host permissions stay as they are.
- "Fonts and styles only from the extension (the CSP allows nothing else); no new dependencies." The CSP has `script-src 'self'`: no inline `<script>`, no `on…=` attributes.
- "Existing deep links (`?from=`, `?panel=site`, `?panel=contact&report=1`) keep working." The page never adds a hash on load when it was opened without one (popup.spec.js matches opened URLs against `\?from=(\d+)$` and `&panel=site$`).
- "Every behaviour the full page and Options have today keeps working (paused-site actions, reports, import preview with Merge/Replace, Forget, sync following via `CookieJarSettings.follow`), tested by the existing e2e specs, which are updated for the new structure." An existing e2e assertion changes only where a task says what replaces it.
- Unit tests: `npm test` (node:test over `test/**/*.test.js`), no network. A vm context has only ECMAScript built-ins: pass `URLSearchParams` in `loadScripts`'s globals when a script needs it.
- Browser (e2e) tests: one file at a time, `node --test --test-concurrency=1 test/e2e/<file>.spec.js` (add `--test-name-pattern="<name>"` for one test), and only with at least 4 GB free: `node -e "console.log((require('os').freemem()/2**30).toFixed(2))"`. If memory gets tight or a run stops, stop and report. Stop only browsers you started.
- Use node for scripts, not python.
- Before any HTML, CSS or client JS edit, use the modern-web-guidance skill (`npx -y modern-web-guidance@latest search "<2-5 word query>" --skill-version 2026_11_09-5bcc021b`, then `retrieve` the guides it names) and name the guides applied in the task report.
- Look (spec 4.2), verbatim: "Cards: as today (gradient #f4d6be→#f2dcca, 2 px #665747 hand-drawn edge with the existing `#hd` filter, inset shadows)." "**Inner boxes** inside a card (Home's boxes, Help's questions and kinds, Sites' rows and search box, Settings' rows): fill **#f8e7d8**, a step lighter than the card, with a **1.5 px hand-drawn edge in #c4a185** (duller, slightly darker than the fill). The box for the tab you came from keeps the dark #665747 edge, to stand out." "Dialogs (import preview, Forget, contact, the list of other sites): the existing Settings-modal look; native `<dialog>`; never `confirm()`." Headings Fredoka One, text Fredoka (`styles/fonts.css`).
- Mockups (owner-approved; local and untracked): `.superpowers/brainstorm/1657-1797762328/content/` — `statistics.html`, `sites.html`, `settings.html`, `home-help.html`; not the older `statistics.html` in `.superpowers/brainstorm/311-1797732675/content/`. Each `.shot` is a 1280×650 page; their `cjhd` and `cjhd2` filters are the page's `#hd` and `#hd2`. A step names the mockup selectors whose look it takes; it writes out only the values a test measures and what the mockups do not show.
- "Changes save at once; a short "Saved" appears beside the control for a few seconds (announced politely once to screen readers). A failed save says so beside the control and puts the control back." Use `showSaved` (Task 7): "Saved" for 3000 ms; a failure shows `NOT_SAVED` ('The change was not saved. Try again.') until the next change.
- "Counts are written without thousands separators." Counts are `String(n)`; never `toLocaleString` or `Intl.NumberFormat` on a count (`test/lint-fullpage.test.js`, Task 11).
- No `confirm()` or `alert()`. Questions use `CookieJarAsk.ask(text, answers)` (`popup/ask.js`; answers `[{label, value, main}]`, resolves the value or `null` on Escape).
- Text safety (story H11): site names, cookie names, patterns and report text reach the DOM only as text (`make`, `textContent`); never `innerHTML` with stored data. The section scripts (every `fullpage/*.js` but `fullpage.js`) and the new `utils/route.js`, `stats-view.js`, `kinds.js` and `sites-model.js` use no `innerHTML` at all; SVG is built with `document.createElementNS` (`test/lint-fullpage.test.js` checks this from Task 11).
- Incognito (H3, H8): nothing of an incognito tab shows in the full page; the page sends no GET_SITE_STATUS for it and of the tab reads only `incognito` (fullpage-site-states).
- Hidden stays hidden: an element with `hidden`, and a closed `<dialog>`, never gets `display` from a rule (scope such rules with `:not([hidden])` or `[open]`).
- Quoted strings in this plan are exact copy.
- Text a test compares whole has no whitespace around it in the HTML: a static element's text sits on one line inside its tags (`<p id="statsWhen">Today, since midnight. Site names are kept for one day.</p>`), and an element whose children a test reads as one text has none between them but its own (`<p id="statsHeadline"><span class="big" id="statsTotal"></span> <span id="statsSentence"></span></p>`). An element that also holds an icon is read through its text's own element (`#btnBack .back-text`).

## Review Focus

1. Coming back to an open full page after browsing in other tabs: Statistics shows what is stored now, not what was stored when it drew (Task 4, `stats-refresh-on-return`; Home's Today uses the same trigger, Task 15 `home-boxes`).
2. Find a site with capitals, spaces or a pasted address (`  Zara.COM `, `https://www.zara.com/es/`) finds `zara.com` (Task 12, `filter: capitals, spaces and a pasted address find the site`).
3. A fresh install with nothing counted: By website shows ten skeleton rows and says so, the other views say so, and "Download daily counts (CSV)" says 'Nothing counted yet.' instead of doing nothing (Task 4, `stats-nothing-yet`).
4. A site name of 63 characters in "Back to <site>", a By website row and a Sites row: cut with an ellipsis, nothing past its box, the page no wider than the window (Task 13, `long-site-name`).
5. Keyboard alone on "other sites": Tab to the bar opens the list with focus still on the bar (pointing moves none either), Enter keeps it open, Tab reaches its ×, Esc closes it, and focus is back on the bar with the list staying closed (Task 4, `stats-other-keyboard`, `stats-by-website-many`).

---

## File Structure

New:
- `utils/route.js` — `CookieJarRoute`: an address (hash and query) to a route and back. Pure.
- `utils/stats-view.js` — `CookieJarStatsView`: By website rows (top 10, "other sites", skeleton rows), Over time points over the full span, Breakdown bars, headlines, y ticks, Home's Today. Pure; needs `utils/cookie-classifier.js`, `utils/stats.js`.
- `utils/kinds.js` — `CookieJarKinds`: Options' seven kinds, what applies now, a change by kind, mixed, back to simple, defaults. Pure; needs `utils/prefs.js`.
- `utils/sites-model.js` — `CookieJarSitesModel`: Sites rows from GET_PAUSES detail and per-site rules, tab counts, filter. Pure; needs `utils/status-copy.js`.
- `fullpage/shared.js` — top-level helpers every page script uses: `make`, `redrawKeepingFocus`, `showMessage`, `NOT_SAVED`, `download`, `showSaved`, `placePart`.
- `fullpage/frame.js` — `FullPageFrame`: the list, which section shows, addresses, focus, Back to <site>, the Settings sub-list.
- `fullpage/statistics.js`, `fullpage/statistics.css` — Statistics.
- `fullpage/settings.js`, `fullpage/settings.css` — Settings parts 1, 2 and 4, part marking.
- `fullpage/rules.js` — `FullPageRules`: the `sync.customRules` store Sites and Settings both edit.
- `fullpage/extra-rules.js` — Settings part 3 (age rule, cookie names).
- `fullpage/backup.js` — Settings parts 5 and 6 (export, import dialog, reset, forget).
- `fullpage/sites.js`, `fullpage/sites.css` — Sites.
- `fullpage/help.js`, `fullpage/help.css` — Help, the contact dialog, the report draft.
- `fullpage/home.js`, `fullpage/home.css` — Home: welcome, This site, Today, On every site.
- Tests: `test/route.test.js`, `test/stats-view.test.js`, `test/kinds.test.js`, `test/sites-model.test.js`, `test/lint-fullpage.test.js`, `test/e2e/frame.spec.js`, `test/e2e/statistics.spec.js`.

Modified:
- `fullpage/fullpage.html` (frame, sections, dialogs, script order); `fullpage/fullpage.css` (frame, shared look, dialogs, readout; each old panel's rules go with it).
- `fullpage/fullpage.js` — shrinks task by task; deleted in Task 16.
- `utils/settings-file-ui.js` — an import preview that is a `<dialog>` (Task 11).
- `popup/popup.js`, `popup/popup.css`, `worker/messages.js`, `worker/report.js` — the note's words and link (Task 9).
- `options/options.html`, `options/options.js` — a redirect (Task 16); `README.md` (Task 16).
- Tests: `test/e2e/fullpage.spec.js`, `import.spec.js`, `settings.spec.js`, `popup.spec.js`, `test/report-wiring.test.js`, `test/settings-file-ui.test.js`, `test/package-guard.test.js`.

Script order in `fullpage.html` once all tasks are done: `utils/cookie-classifier.js, prefs.js, settings.js, ../vendor/tldts/tldts.bundle.js, site.js, policy.js, cookie-rules.js, settings-file.js, settings-file-ui.js, pref-rows.js, stats.js, status-copy.js, report.js, status-view.js, site-view.js, status-actions.js, route.js, stats-view.js, kinds.js, sites-model.js, ../popup/ask.js`, then `fullpage/shared.js, frame.js, rules.js, home.js, statistics.js, sites.js, settings.js, extra-rules.js, backup.js, help.js`. Each task adds its own tags in this order.

Stylesheets in `fullpage.html`: `../styles/fonts.css`, `fullpage.css`, then the section stylesheets, each linked by its own task after these (`statistics.css`, `settings.css`, `sites.css`, `help.css`, `home.css`). The shared rules (`.card`, `.box` and its edges, `.pill`, the dialogs) live only in `fullpage.css`, so a section's own rule of the same weight on a shared class comes later and wins (Help's `.q` and `.kind-card` padding over `.box`'s).

## Calls this plan makes

- "Paused by you since <date>…": no start date is stored for a person's pause (`sync.pausedSites` is a list of names), and storing one would be new data. The row says 'Paused by you. Cookie Jar does nothing here until you resume.' Flag for the owner.
- `options_page` stays `options/options.html`, which becomes a redirect to `fullpage/fullpage.html#settings` (the package guard reads `options_page` as a file path; a `#` in it would break the guard).
- The welcome shows on the first visit only (spec 4.3): `local.notices.welcome = 'shown'`, next to the popup's one-time notices, is stored as soon as it shows on a visible page (at load, or at the first `visibilitychange` to visible: the install opens the page in a background tab while the worker writes `notices.firstOpen`, and the person has not seen it yet). It stays on that page until "Got it" hides it, and no later visit shows it, dismissed or not.
- The Settings window's content moves into the Settings section in Task 2 (the new frame has no top bar to open it from); its look stays for dialogs (`.fp-settings-modal`).
- Over time and Breakdown start at 7 days (the mockup's). The view and period stay while the page is open and are written to the address with `history.replaceState` (`#statistics/over-time/30-days`), so reload keeps them and Back moves between sections.
- Over time and Breakdown with nothing counted in the period say 'No cookies blocked in this period.' and draw no chart.
- Breakdown's bar ends show only the share, as spec 4.4's Breakdown bullet says, so its counts would sit only in the readout, which the spec's readout rule forbids: "Show the numbers as a table" is offered in Breakdown too (Kind, Cookies blocked, Share), as well as in Over time, with one choice for both views while the page is open.
- The other sites' list stays a non-modal `<dialog>` opened with `show()`; opened by pointing at or focusing its bar, it leaves focus where it was (focus is put back after `show()`). A click, Enter or Space pins it with focus still on the bar, and Tab goes into it.
- The list's Back reads 'Back to <site>' once This site has read the tab's site, else 'Back to your tab' (incognito, closed, unread, off the web), so it never names an incognito site.
- Settings uses the mockup's plain switches; the popup keeps its cookie-flavoured ones.
- Settings parts: choosing one (a list link or an address) marks it at once and scrolls it as near the top of the card's scroller as it can go, and the page's own scrolling marks nothing. No spacer goes below the last part, so Backup and History may stop short of the top, with the card scrolled to its end. After that, the person's own scrolling marks the topmost part whose heading is in view, and the last part once the card is at its end, and replaces the address (`#settings/backup`), so reload and Back keep the part. `#settings` with no part means its first part: opening it leaves the address `#settings`. Help's parts (`#help/kinds`) are scrolled the same way; they are not listed, so nothing is marked.
- A mixed switch in Settings asks nothing. A click opens Cookie kinds (scrolls there, opens the list, marks the part) and changes nothing, as the story in `.superpowers/brainstorm/1657-1797762328/content/settings.html` has it ('The simple switch above then reads "Mixed" and opens the kinds when clicked'). The popup's mixed switch keeps its question (spec 4.6.2).
- Sites: "Paused" counts the person's pauses, automatic pauses of either kind and holds; "Banners left to you" counts the person's own choice; one Resume per row ends every pause of the site (RESUME_SITE does).
- Help's kind cards (spec 4.7: "rewritten from Home's cards") take the mockup's six short lines, and Session, Authentication and Third-party, which the mockup leaves out, get lines in the same style (Task 14). Necessary's 'Always kept.' moves to its default line, as every card has one. The classifier's longer `description`s (`utils/cookie-classifier.js`) are left as they are.
- The Privacy Policy's "the blocked-cookie log used for Statistics" becomes "the daily counts used for Statistics"; the rest of the legal text, and `store-listing.md`, are left for the owner (they also say everything is in `chrome.storage.local`). Help's answer to "Does anything leave my browser?" (Task 14) says what the code does: `preferences`, `customRules`, `pausedSites` and `bannersOffSites` are in `chrome.storage.sync`. Until the owner changes the policy, the two disagree. Flag for the owner.

---

### Task 1: The address router

**Files:**
- Create: `utils/route.js`
- Test: `test/route.test.js`

**Interfaces:**
- Produces (global `CookieJarRoute`):
  - `SECTIONS = ['home', 'statistics', 'sites', 'settings', 'help', 'terms', 'privacy']`
  - `PARTS = { settings: ['on-every-site', 'cookie-kinds', 'extra-rules', 'automation', 'backup', 'history'], help: ['questions', 'kinds', 'contact'] }`
  - `VIEWS = ['by-website', 'over-time', 'breakdown']`, `PERIODS = ['today', '7-days', '30-days', '90-days']`
  - `parse(hash: string, search: string) → Route`, `Route = { section, view?, period?, part?, site?: true, report?: true, from: number | null }`
  - `toHash(route: Route) → string`

- [ ] **Step 1: Write the failing test** `test/route.test.js`

```js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/load.js';

const { CookieJarRoute: R } = loadScripts(['utils/route.js'], { URLSearchParams }, ['CookieJarRoute']);
const plain = (v) => JSON.parse(JSON.stringify(v));

test('parse: no hash is Home; panel=site and panel=contact&report=1 still work; a plain panel=contact does not', () => {
  assert.deepEqual(plain(R.parse('', '')), { section: 'home', from: null });
  assert.deepEqual(plain(R.parse('', '?from=12&panel=site')), { section: 'home', site: true, from: 12 });
  assert.deepEqual(plain(R.parse('', '?panel=contact&report=1&from=7')), { section: 'help', report: true, from: 7 });
  assert.deepEqual(plain(R.parse('', '?panel=contact')), { section: 'home', from: null });
  assert.deepEqual(plain(R.parse('#', '?from=abc')), { section: 'home', from: null });
  assert.deepEqual(plain(R.parse('', '?from=-3')), { section: 'home', from: null });
});

test('parse: a hash names the section and wins over panel; an unknown one is Home', () => {
  assert.deepEqual(plain(R.parse('#statistics', '?from=3&panel=site')), { section: 'statistics', from: 3 });
  assert.deepEqual(plain(R.parse('#sites', '?panel=contact&report=1')), { section: 'sites', from: null });
  assert.deepEqual(plain(R.parse('#nowhere', '')), { section: 'home', from: null });
  assert.deepEqual(plain(R.parse('#terms', '')), { section: 'terms', from: null });
});

test('parse: Statistics views and periods; By website has none; unknown ones are dropped', () => {
  assert.deepEqual(plain(R.parse('#statistics/over-time/30-days', '')), { section: 'statistics', view: 'over-time', period: '30-days', from: null });
  assert.deepEqual(plain(R.parse('#statistics/breakdown', '')), { section: 'statistics', view: 'breakdown', from: null });
  assert.deepEqual(plain(R.parse('#statistics/by-website/7-days', '')), { section: 'statistics', view: 'by-website', from: null });
  assert.deepEqual(plain(R.parse('#statistics/pie/7-days', '')), { section: 'statistics', from: null });
  assert.deepEqual(plain(R.parse('#statistics/over-time/year', '')), { section: 'statistics', view: 'over-time', from: null });
});

test('parse: Settings and Help parts', () => {
  assert.deepEqual(plain(R.parse('#settings/backup', '')), { section: 'settings', part: 'backup', from: null });
  assert.deepEqual(plain(R.parse('#settings/nothing', '')), { section: 'settings', from: null });
  assert.deepEqual(plain(R.parse('#help/kinds', '')), { section: 'help', part: 'kinds', from: null });
  assert.deepEqual(plain(R.parse('#sites/backup', '')), { section: 'sites', from: null });
});

test('toHash writes what parse reads', () => {
  for (const hash of ['#home', '#statistics/by-website', '#statistics/over-time/90-days', '#statistics/breakdown/today',
    '#sites', '#settings', '#settings/history', '#help', '#help/kinds', '#terms', '#privacy']) {
    assert.equal(R.toHash(R.parse(hash, '')), hash);
  }
  assert.equal(R.toHash({ section: 'statistics' }), '#statistics');
  assert.equal(R.toHash({ section: 'statistics', view: 'by-website', period: '7-days' }), '#statistics/by-website');
});
```

- [ ] **Step 2: Run it**

Run: `node --test test/route.test.js`
Expected: FAIL (ENOENT for `utils/route.js`).

- [ ] **Step 3: Implement `CookieJarRoute` in `utils/route.js`**

A global IIFE like `utils/stats.js`. `parse` splits `hash` (without `#`) on `/`; `from` is `Number(from)` only when `?from=` matches `/^\d+$/` (today's `originTabId`); `panel` counts only when the hash names no known section. `toHash` writes `#section[/view[/period]]` or `#section[/part]`, the period only for Over time and Breakdown.

- [ ] **Step 4: Run it**

Run: `node --test test/route.test.js`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add utils/route.js test/route.test.js
git commit -m "feat(fullpage): the address router (CookieJarRoute)"
```

---

### Task 2: The frame: list, sections, addresses, Back

The five sections appear in the new frame, holding today's content for now: Home the old info column (This site first), Statistics the old stats panel, Sites the whole old Customize panel, Settings the old Settings window's content (rows, export, import, preview), Help the old contact form; Terms and Privacy are pages in the frame.

**Files:**
- Create: `fullpage/shared.js`, `fullpage/frame.js`, `test/e2e/frame.spec.js`
- Modify: `fullpage/fullpage.html`, `fullpage/fullpage.css`, `fullpage/fullpage.js`, `test/e2e/fullpage.spec.js`, `test/e2e/import.spec.js`, `test/e2e/settings.spec.js`

**Interfaces:**
- Consumes: `CookieJarRoute.parse`, `toHash` (Task 1).
- Produces:
  - `fullpage/shared.js` (top-level, moved unchanged from `fullpage.js`): `make(tag, props = {}, ...children) → Element`, `redrawKeepingFocus(list, heading, redraw) → void`, `showMessage(id, message) → void`, `const NOT_SAVED = 'The change was not saved. Try again.'`.
  - `FullPageFrame` (global): `on(section, { show(route), hide() }) → void` (several handlers per section, called in order); `route() → Route` (parsed when frame.js loads); `replace(route) → void` (`history.replaceState(null, '', CookieJarRoute.toHash(route))`, shows nothing); `from` (number or null); `setHere(site: string | null) → void`; `here() → string | null`; `onHere(fn: (site) => void) → void`.
  - Markup: `nav#side.card` with `.logo` (`../icons/icon128.png`, "Cookie Jar", `#fpVersion`), `button#btnBack` (hidden without `from`; its text in `span.back-text`), `ul#sections` of `li > a#nav-<s>[href="#<s>"]` for home, statistics, sites, settings, help (texts 'Home', 'Statistics', 'Sites', 'Settings', 'Help'), `ul#settingsParts` inside the Settings `li` (empty until Task 7), `p.side-foot` with `a#nav-terms[href="#terms"]` 'Terms of Use' · `a#nav-privacy[href="#privacy"]` 'Privacy Policy'. `main#main` holds, for each route `s`, `section#section-<s>[data-section=<s>]` > `h1#heading-<s>[tabindex=-1]` + `div.card.section-card#card-<s>` (tools first, then `div.card-scroll`). Headings: 'Home', 'Statistics', 'Sites', 'Settings', 'Help', 'Terms of Use', 'Privacy Policy'.

- [ ] **Step 1: Write the failing frame tests** in `test/e2e/frame.spec.js`

Boilerplate as `fullpage.spec.js:16-41` (`startServer`, `launch({ extensionDir: await prepareExtension() })`, `notices: { firstOpen: 'shown', welcome: 'shown' }`), plus:

```js
// fullpage.html with query and hash, in a new tab.
async function openFull(t, query = '', hash = '') {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  page.setDefaultTimeout(10000);
  await page.goto(`chrome-extension://${ctx.extensionId}/fullpage/fullpage.html${query}${hash}`);
  return page;
}
const shown = (page) => page.evaluate(() => [...document.querySelectorAll('#main > section')].filter((s) => !s.hidden).map((s) => s.dataset.section));
const box = (page, selector) => page.locator(selector).evaluate((el) => {
  const r = el.getBoundingClientRect();
  return { left: r.left, top: r.top, width: r.width, height: r.height, right: r.right, bottom: r.bottom };
});
const near = (a, b, d = 1) => Math.abs(a - b) <= d;
const words = (page) => page.locator('#sections > li > a').evaluateAll((els) => els.map((el) => el.textContent.trim()));

test('frame-sections: the list shows the version and names the five sections in order; a click shows the section, marks it, moves focus to its heading and sets the address; the current one does nothing', { timeout: 60000 }, async (t) => {
  const page = await openFull(t);
  assert.equal(await page.textContent('#fpVersion'), await page.evaluate(() => `v${chrome.runtime.getManifest().version}`));
  assert.deepEqual(await words(page), ['Home', 'Statistics', 'Sites', 'Settings', 'Help']);
  assert.deepEqual(await shown(page), ['home']);
  assert.equal(await page.getAttribute('#nav-home', 'aria-current'), 'page');
  assert.equal(new URL(page.url()).hash, '', 'no hash added on load');
  for (const s of ['statistics', 'sites', 'settings', 'help', 'home']) {
    await page.click(`#nav-${s}`);
    await page.waitForFunction((id) => document.activeElement?.id === id, `heading-${s}`);
    assert.deepEqual(await shown(page), [s]);
    assert.deepEqual(await page.locator('#sections a[aria-current="page"]').evaluateAll((els) => els.map((el) => el.id)), [`nav-${s}`]);
    assert.ok(new URL(page.url()).hash.startsWith(`#${s}`), page.url());
  }
  const at = page.url();
  await page.click('#nav-home');
  await sleep(300);
  assert.equal(page.url(), at, 'the current section changes nothing');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'nav-home');
});

test('frame-address: reload and Back keep the section; a plain panel=contact opens Home; no hash is added', { timeout: 60000 }, async (t) => {
  const page = await openFull(t, '', '#sites');
  assert.deepEqual(await shown(page), ['sites']);
  await page.reload();
  assert.deepEqual(await shown(page), ['sites']);
  await page.click('#nav-help');
  await page.goBack();
  await page.waitForFunction(() => !document.getElementById('section-sites').hidden);
  assert.equal(await page.getAttribute('#nav-sites', 'aria-current'), 'page');
  assert.deepEqual(await shown(await openFull(t, '?panel=contact')), ['home']);
  const opened = await openFull(t, '?from=999999');
  await sleep(500);
  assert.equal(new URL(opened.url()).hash, '');
  assert.equal(await opened.textContent('#btnBack .back-text'), 'Back to your tab');
});

test("frame-size: at 1280×650 the list is 252 px wide, 24 px from the left and 18 px from the top and bottom, and every card ends at the list's bottom edge; at 1920×1080 the content is at most 1080 px wide and every card still ends there", { timeout: 60000 }, async (t) => {
  const page = await openFull(t);
  // Each section's card, and each page's, ends at the list's bottom edge (spec 4.1).
  const cardsEndAt = async (bottom, size) => {
    for (const s of ['home', 'statistics', 'sites', 'settings', 'help', 'terms', 'privacy']) {
      await page.evaluate((h) => { location.hash = h; }, `#${s}`);
      await page.waitForFunction((id) => !document.getElementById(id).hidden, `section-${s}`);
      assert.ok(near((await box(page, `#card-${s}`)).bottom, bottom), `${size} ${s}: the card ends at the list's bottom edge`);
    }
  };
  await page.setViewportSize({ width: 1280, height: 650 });
  const side = await box(page, '#side');
  assert.ok(near(side.left, 24) && near(side.top, 18) && near(side.width, 252) && near(side.bottom, 632), JSON.stringify(side));
  await cardsEndAt(side.bottom, '1280×650');
  assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), true, 'the page itself does not scroll');
  await page.setViewportSize({ width: 1920, height: 1080 });
  const wide = await box(page, '#side');
  assert.ok(near(wide.left, 24) && near(wide.top, 18) && near(wide.bottom, 1062), JSON.stringify(wide));
  assert.ok((await box(page, '#main')).width <= 1080);
  await cardsEndAt(wide.bottom, '1920×1080');
});

test('frame-narrow: at 900×700 the list is a bar across the top with the five words in one row; at 640×360 (half a 1280 screen, or 200% zoom) the words stay in order inside the window, in one row or two; the card always ends inside the window and scrolls inside', { timeout: 60000 }, async (t) => {
  const page = await openFull(t);
  const links = () => page.locator('#sections > li > a').evaluateAll((els) => els.map((el) => {
    const r = el.getBoundingClientRect();
    return { top: Math.round(r.top), left: r.left, right: r.right };
  }));
  await page.setViewportSize({ width: 900, height: 700 });
  const row = await links();
  assert.equal(new Set(row.map((l) => l.top)).size, 1, `one row: ${JSON.stringify(row)}`);
  assert.deepEqual(await words(page), ['Home', 'Statistics', 'Sites', 'Settings', 'Help']);
  const side = await box(page, '#side');
  assert.ok(side.height < 130 && side.width > 800, JSON.stringify(side));
  assert.ok((await box(page, '#card-home')).bottom <= 700);
  await page.setViewportSize({ width: 640, height: 360 });
  const small = await links();
  assert.ok(small.every((l) => l.left >= 0 && l.right <= 640), `inside the window: ${JSON.stringify(small)}`);
  assert.ok(small.every((l, i) => i === 0 || l.top > small[i - 1].top || l.left >= small[i - 1].right - 0.5), `in order, none over another: ${JSON.stringify(small)}`);
  assert.ok(new Set(small.map((l) => l.top)).size <= 2, `one row or two: ${JSON.stringify(small)}`);
  assert.ok((await box(page, '#card-home')).bottom <= 360);
  await page.evaluate(() => { location.hash = '#terms'; });
  await page.waitForFunction(() => !document.getElementById('section-terms').hidden);
  assert.ok((await box(page, '#card-terms')).bottom <= 360);
  assert.equal(await page.locator('#card-terms .card-scroll').evaluate((el) => el.scrollHeight > el.clientHeight && ['auto', 'scroll'].includes(getComputedStyle(el).overflowY)), true, 'the card scrolls inside');
  assert.equal(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight), true, 'the page itself does not scroll');
});

test('frame-keyboard: Tab reaches the list first; opened from a tab, Back to <site> comes first', { timeout: 60000 }, async (t) => {
  const page = await openFull(t);
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'nav-home');
  const site = await ctx.context.newPage();
  t.after(() => site.close());
  await site.goto(server.url('keys.test', '/plain.html'));
  const from = await openFull(t, `?from=${await tabIdOf(ctx.sw, site)}`);
  await from.waitForFunction(() => document.querySelector('#btnBack .back-text').textContent === 'Back to keys.test');
  await from.keyboard.press('Tab');
  assert.equal(await from.evaluate(() => document.activeElement.id), 'btnBack');
});

test("frame-legal: Terms of Use and Privacy Policy open in the frame from the list's foot", { timeout: 60000 }, async (t) => {
  const page = await openFull(t);
  await page.click('#nav-terms');
  assert.deepEqual(await shown(page), ['terms']);
  assert.equal(await page.textContent('#heading-terms'), 'Terms of Use');
  assert.match(await page.textContent('#card-terms'), /Effective: May 26, 2026/);
  assert.equal(await page.locator('#sections a[aria-current]').count(), 0);
  assert.equal(await page.getAttribute('#nav-terms', 'aria-current'), 'page');
  await page.click('#nav-privacy');
  assert.equal(await page.textContent('#heading-privacy'), 'Privacy Policy');
});
```

- [ ] **Step 2: Update the existing specs for the frame** (only these changes)
  - `fullpage.spec.js`: `openRules` clicks `#nav-sites` (not `#btnCustomize`). `IMPORTS.fullpage.settings` is `'#section-settings'`; `importOn` clicks `#nav-settings` when `#section-settings` is not visible. In the fullpage-settings and fullpage-export tests, `#btnSettings` → `#nav-settings` and `#settingsOverlay .fp-toggle` → `#section-settings .fp-toggle`. fullpage-settings (Apply automatically off): the `#btnSettingsClose` and `#btnSettings` clicks after Apply automatically is turned back on (`fullpage.spec.js:403-404`) go, since the rows follow storage (`CookieJarSettings.follow`) with the section left open; its last wait and assertion stay. fullpage-import: `#btnSettings` → `#nav-settings`; after the import, `await page.click('#nav-sites')` before the `['a.example', 'b.example']` check; the `#btnSettingsClose` step goes. fullpage-stats: `#btnStats` → `#nav-statistics`. fullpage-site-shows: `home: !document.querySelector('.main-wrapper').classList.contains('fp-hidden')` → `home: !document.getElementById('section-home').hidden`. fullpage-site-none: assert only the title `'Tailor your cookies!'` (the frame's spacing replaces the `'24px'`). fullpage-back (first): before `clickBack`, `await fullPage.waitForFunction(() => document.querySelector('#btnBack .back-text').textContent === 'Back to cwarn.test')`; fullpage-back (gone): after the origin closes, wait for `#btnBack .back-text` to read `'Back to your tab'`.
  - `import.spec.js`: `PAGES.fullpage.open` clicks `#nav-settings`; import-preview (fullpage) replaces `#btnSettingsClose` + `#btnCustomize` with `#nav-sites`; custom-pattern-preview clicks `#nav-sites`.
  - `settings.spec.js`: settings-consistency uses `#nav-settings`, `#section-settings .fp-toggle:has(#fp-tog-trackers)` and `#nav-sites` (in place of `#btnSettingsClose` + `#btnCustomize`); `openRules` clicks `#nav-sites`.

- [ ] **Step 3: Run them**

Run: `node --test --test-concurrency=1 test/e2e/frame.spec.js`
Expected: FAIL (`#side` not found).

- [ ] **Step 4: Implement the frame** (modern-web-guidance: "aria-current navigation", "fixed sidebar layout")
  - `fullpage.html`: keep `#hd` and `.table-bg`; add `filter#hd2`, a copy of `filter#cjhd2` (`.superpowers/brainstorm/1657-1797762328/content/home-help.html:6-9`). Replace `header.topbar`, `.main-wrapper`, `footer.site-footer` and `#settingsOverlay` with `nav#side` and `main#main` above. Move whole (ids kept; the moved panels lose their own `fp-hidden`, while `#siteCard` and `#contactSuccess` inside them keep theirs, since `fullpage.js` shows them by removing it): `.info-column` into `#card-home .card-scroll`; `#statsPanel` into `#card-statistics` (its `h2` goes); `#customizePanel` into `#card-sites .card-scroll` (its `h2` goes); the Settings window's rows, `#fpRowsError`, export/import buttons, `#fpImportFile`, `#fpImportError` and `#fpImportPreview` into `#card-settings .card-scroll`; `#contactPanel` into `#card-help .card-scroll`; the Terms and Privacy texts into `#card-terms .card-scroll`/`#card-privacy .card-scroll` (their `h2` goes). The privacy policy's contact link becomes `href="#help"`. Scripts: add `../utils/route.js` after `status-actions.js`, then `shared.js`, `frame.js` before `fullpage.js`. Nav icons: `../figma/svg/Home.svg`, `Stats.svg`, `Settings.svg`; Sites and Help use the mockup's inline SVGs (`.superpowers/brainstorm/1657-1797762328/content/home-help.html:148` and `:150`, `stroke="currentColor"`); 22×22.
  - `fullpage.css`: the look of `.superpowers/brainstorm/1657-1797762328/content/home-help.html`'s rules, without their `.shot` prefix and with `url(#cjhd)` as `url(#hd)`: `#side` is `.b-side` in `.card`'s look, the logo `.logo`, `.logo img`, `.logo-t`, `.logo-v`, `#btnBack` `.back` and `.back img` (plus `max-width: 100%`, its `.back-text` cut with an ellipsis), `#sections` `.b-nav` and its links `.b-nav li`, with `[aria-current="page"]` as `.b-nav li.on`, the icons `.ico`, the foot `.b-foot`, `#main` `.b-main`, the headings `.h1`, `.section-card` `.card` and `.card::after`, and the inner boxes `.box`, `.box.here::after` and `.box:not(.here)::after`; and the buttons every section uses, `.pill`, `.pill.main` and `.pill.warn` as in `.superpowers/brainstorm/1657-1797762328/content/settings.html:132-134`. The boxes and the buttons are both defined only here: the section stylesheets add no copy (File Structure gives the order). The values the tests measure: `#side` `position: fixed`, 24 px from the left, 18 px from the top and bottom, 252 px wide; `#main` 18 px from the bottom and at most 1080 px wide (`position: fixed; left: 300px; right: 40px; top: 22px; bottom: 18px; max-width: 1080px`). Not in the mockups: `html, body { height: 100%; overflow: hidden }` (no `width: 70vw`); `.pill` on a `button` or `a` also has `border: 0; font-family: inherit; text-decoration: none; cursor: pointer` (the mockups draw spans), and `display: inline-block` as in `.superpowers/brainstorm/1657-1797762328/content/home-help.html:113`, so a link pill lays out as a button does; `section:not([hidden])` a flex column of full height; `.section-card { flex: 1; min-height: 0; display: flex; flex-direction: column }`; `.card-scroll { flex: 1; min-height: 0; overflow: auto }`. `@media (max-width: 960px)`: `body` a flex column (`padding: 8px 12px 12px; gap: 10px`); `#side` and `#main` `position: static`; `#side` a wrapping row (`padding: 8px 12px`) and `#sections` a wrapping row too (`flex-direction: row; flex-wrap: wrap`), logo icon only (32 px), links 16px with `padding: 6px 10px`, `#settingsParts` and the foot hidden; `#main { flex: 1; min-height: 0 }`. Remove the `.topbar*`, `.site-footer`, `.main-wrapper*` and `#settingsOverlay` overlay rules and the moved panels' `.fp-hidden` rules (`.main-wrapper`, `.fp-settings-overlay`, `.stats-panel`, `.customize-panel`, `.legal-panel`); `.site-card.fp-hidden`, `.site-card.fp-hidden + .info-card` and `.contact-success.fp-hidden` stay (Task 15 replaces the first two).
  - `frame.js`: on DOMContentLoaded show `route()` without moving focus; on `hashchange` show the new route and focus `#heading-<section>`; a click on the current section's link calls `preventDefault()` and nothing else; `aria-current="page"` on the current section's link (a footer link for Terms and Privacy, and no section link then); `#settingsParts` hidden outside Settings; `#fpVersion` `v${chrome.runtime.getManifest().version}`. Back: shown only when `from !== null`, its `.back-text` 'Back to your tab' until `setHere(site)` gives `Back to ${site}`; its click is today's Back handler (`fullpage.js` `closeFullPage` and the `btnBack` listener, moved).
  - `fullpage.js`: delete what `shared.js` and `frame.js` now hold, `ALL_PANELS`, `showHome`, `showPanel`, the top bar and `[data-panel]` wiring, and the Settings window's open and close. `FullPageFrame.on('statistics', …)` sets `statsVisible` and calls `renderStats()` (hide clears it); `on('sites', …)` sets `customizeVisible` and calls `renderCustomize()`; `on('settings', …)` calls `renderRows()`. `siteFrom = FullPageFrame.from`. After each draw, `renderSite` calls `FullPageFrame.setHere(status?.site ?? null)` (null when the tab is closed, incognito or unread). After the first draw, when `FullPageFrame.route().site`, it focuses `#siteHeading` with `preventScroll` and scrolls it into view (no `showHome`). `takeReportDraft` runs when `FullPageFrame.route().report`.

- [ ] **Step 5: Run the tests**

Run (one at a time): `npm test`; `node --test --test-concurrency=1 test/e2e/frame.spec.js`; then `fullpage.spec.js`, `import.spec.js`, `settings.spec.js`, `consent.spec.js --test-name-pattern="fullpage-site-choose-again"`, `popup.spec.js --test-name-pattern="popup-broken-flow|popup-full-page|popup-more"`, `privacy.spec.js`, `update.spec.js --test-name-pattern="fresh-install-welcome"`.
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add fullpage/shared.js fullpage/frame.js fullpage/fullpage.html fullpage/fullpage.css fullpage/fullpage.js test/e2e/frame.spec.js test/e2e/fullpage.spec.js test/e2e/import.spec.js test/e2e/settings.spec.js
git commit -m "feat(fullpage): the frame: the list of sections, addresses, Back to the tab"
```

---

### Task 3: The Statistics view models

**Files:**
- Create: `utils/stats-view.js`
- Test: `test/stats-view.test.js`

**Interfaces:**
- Consumes: `CookieJarStats.rollover`, `dateKey`, `totals`, `topSites`, `TOP_SITES`; `CookieClassifier.CATEGORIES[kind].label/.description`.
- Produces (global `CookieJarStatsView`):
  - `PERIODS = { today: 'today', '7-days': 'week', '30-days': 'month', '90-days': 'all' }` (route period → `CookieJarStats` period)
  - `cookies(n) → string` ('1 cookie', '520 cookies')
  - `byWebsite(stats, now) → { total, sites, unlinked, rows: [{ site, count, f }], other: null | { sites, count, f, list: [{ site, count }], more }, skeleton: { rows, f } }`
  - `overTime(stats, period, now) → { total, points: [{ axis, readout, count }], ticks: number[] }`
  - `breakdown(stats, period, now) → { total, rows: [{ kind, label, count, share, f, readout: { value, label } }] }`
  - `headline(view, model, period) → string`
  - `niceTicks(max) → number[]`
  - `today(stats, now) → { blocked, sites, week }`

- [ ] **Step 1: Write the failing test** `test/stats-view.test.js`

```js
const { CookieJarStatsView: V, CookieJarStats: S } = loadScripts(
  ['utils/cookie-classifier.js', 'utils/stats.js', 'utils/stats-view.js'], {}, ['CookieJarStatsView', 'CookieJarStats']);
const plain = (v) => JSON.parse(JSON.stringify(v));
// A local time daysBack days before Thursday 17 December 2026, at hour h.
const dec = (daysBack = 0, h = 15) => new Date(2026, 11, 17 - daysBack, h).getTime();
const NOW = dec();
// Stats as the worker counts them: S.addAll day by day, oldest first (stats.test.js:416-421),
// earlier days' kinds ({daysBack: {category: n}}) at noon, then today's at NOW: n tracking
// deletions per site, `unlinked` with no site, and today's `kinds` with no site.
function statsOf({ sites = {}, unlinked = 0, kinds = {}, days = {} } = {}) { /* … */ }
const sites23 = Object.fromEntries(Array.from({ length: 23 }, (_, i) => [`site${String(i + 1).padStart(2, '0')}.example`, 23 - i]));

test('byWebsite: three sites rank by count as shares of the largest, with seven skeleton rows a tenth long', () => {
  const m = plain(V.byWebsite(statsOf({ sites: { 'b.example': 20, 'a.example': 30, 'c.example': 10 } }), NOW));
  assert.deepEqual(m.rows.map((r) => [r.site, r.count, Math.round(r.f * 1000)]), [['a.example', 30, 1000], ['b.example', 20, 667], ['c.example', 10, 333]]);
  assert.deepEqual([m.total, m.sites, m.unlinked, m.other, m.skeleton], [60, 3, 0, null, { rows: 7, f: 0.1 }]);
});

test('byWebsite: a skeleton bar is no longer than the smallest real bar; with no site all ten rows are skeleton', () => {
  assert.equal(V.byWebsite(statsOf({ sites: { 'a.example': 100, 'b.example': 5 } }), NOW).skeleton.f, 0.05);
  assert.deepEqual(plain(V.byWebsite(statsOf(), NOW)).skeleton, { rows: 10, f: 0.1 });
});

test('byWebsite: past ten sites, "other sites" holds the rest on the same scale and lists ranks 11 to 100, then how many more', () => {
  const m = plain(V.byWebsite(statsOf({ sites: sites23, unlinked: 5 }), NOW));
  assert.equal(m.rows.length, 10);
  assert.deepEqual([m.other.sites, m.other.count, m.other.f, m.other.more, m.other.list.length, m.other.list[0]], [13, 91, 1, 0, 13, { site: 'site11.example', count: 13 }]);
  assert.equal(Math.round(m.rows[0].f * 91), 23, 'scaled to the longest bar, the other sites');
  assert.deepEqual([m.total, m.sites, m.unlinked, m.skeleton.rows], [281, 23, 5, 0]);
  const many = plain(V.byWebsite(statsOf({ sites: Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`s${i}.example`, 1])) }), NOW));
  assert.deepEqual([many.other.sites, many.other.list.length, many.other.more], [140, 90, 50]);
});

test('byWebsite: a deletion past the 500th site counts only in the total', () => {
  const m = plain(V.byWebsite(statsOf({ sites: Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`s${i}.example`, 1])) }), NOW));
  assert.deepEqual([m.total, m.sites, m.unlinked], [501, 500, 1]);
});

test('overTime: 7, 30 and 90 days draw the whole span, zeros before the first count, ending today', () => {
  const s = statsOf({ days: { 2: { tracking: 520 }, 5: { tracking: 100 } } });
  const week = plain(V.overTime(s, '7-days', NOW));
  assert.deepEqual(week.points.map((p) => [p.axis, p.count]),
    [['Fri 11', 0], ['Sat 12', 100], ['Sun 13', 0], ['Mon 14', 0], ['Tue 15', 520], ['Wed 16', 0], ['Today', 0]]);
  assert.deepEqual([week.points[4].readout, week.total, week.ticks], ['Tuesday 15 December', 620, [0, 200, 400, 600]]);
  const month = plain(V.overTime(s, '30-days', NOW));
  assert.equal(month.points.length, 30);
  assert.deepEqual(month.points.map((p) => p.axis).filter(Boolean), ['22 Nov', '27 Nov', '2 Dec', '7 Dec', '12 Dec', 'Today']);
  const quarter = plain(V.overTime(s, '90-days', NOW));
  assert.equal(quarter.points.length, 90);
  assert.deepEqual(quarter.points.map((p) => p.axis).filter(Boolean), ['3 Oct', '18 Oct', '2 Nov', '17 Nov', '2 Dec', 'Today']);
});

test('overTime: Today is by hour', () => {
  const today = plain(V.overTime(statsOf({ sites: { 'a.example': 2 } }), 'today', NOW));
  assert.equal(today.points.length, 24);
  assert.deepEqual(today.points.map((p) => p.axis).filter(Boolean), ['12am', '3am', '6am', '9am', '12pm', '3pm', '6pm', '9pm']);
  assert.deepEqual([today.points[9].readout, today.points[23].readout, today.points[15].count], ['9am to 10am', '11pm to 12am', 2]);
});

test('overTime: a daylight-saving change in the span still gives one point per calendar day', () => {
  const zone = process.env.TZ;
  const system = Intl.DateTimeFormat().resolvedOptions().timeZone;
  process.env.TZ = 'America/New_York';
  try {
    const now = new Date(2026, 2, 9, 0, 30).getTime(); // the day after the 23-hour day
    assert.deepEqual(plain(V.overTime(S.empty(now), '7-days', now)).points.map((p) => p.readout),
      ['Tuesday 3 March', 'Wednesday 4 March', 'Thursday 5 March', 'Friday 6 March', 'Saturday 7 March', 'Sunday 8 March', 'Monday 9 March']);
  } finally {
    process.env.TZ = zone === undefined ? system : zone;
  }
});

test('niceTicks: steps of 1, 2 or 5 times a power of ten, at most four, the top at or above the largest', () => {
  for (const [max, ticks] of [[520, [0, 200, 400, 600]], [3, [0, 1, 2, 3]], [4, [0, 1, 2, 3, 4]], [5, [0, 2, 4, 6]],
    [100, [0, 50, 100]], [1493, [0, 500, 1000, 1500]], [1, [0, 1]], [0, [0, 1]]]) {
    assert.deepEqual(plain(V.niceTicks(max)), ticks, String(max));
  }
});

test('breakdown: one bar per kind counted in the period, largest first, with its share and readout', () => {
  const m = plain(V.breakdown(statsOf({ days: { 1: { tracking: 1493, analytics: 871, unknown: 496, advertising: 250, 'third-party': 1 } } }), '7-days', NOW));
  assert.deepEqual(m.rows.map((r) => [r.label, r.count, r.share]),
    [['Tracking', 1493, 48], ['Analytics', 871, 28], ['Unknown', 496, 16], ['Advertising', 250, 8], ['Third-party', 1, 0]]);
  assert.deepEqual(m.rows[0].readout, { value: '1493 cookies (48%)', label: 'Tracking: monitor your behavior to build advertising profiles.' });
  assert.equal(m.rows[4].readout.label, "Third-party: set by a domain different from the site you're on.");
  assert.equal(m.total, 3111);
  assert.deepEqual(plain(V.breakdown(statsOf({ days: { 1: { tracking: 1 } } }), 'today', NOW)).rows, []);
});

test('headline: the words after the big number', () => {
  assert.equal(V.headline('by-website', { total: 480, sites: 23 }), 'cookies blocked today, on 23 sites');
  assert.equal(V.headline('by-website', { total: 1, sites: 1 }), 'cookie blocked today, on 1 site');
  assert.equal(V.headline('by-website', { total: 5, sites: 0 }), 'cookies blocked today');
  assert.equal(V.headline('over-time', { total: 3111 }, '7-days'), 'cookies blocked in the last 7 days');
  assert.equal(V.headline('over-time', { total: 2 }, 'today'), 'cookies blocked today');
  assert.equal(V.headline('breakdown', { total: 3111 }, '90-days'), 'cookies blocked in the last 90 days, by kind');
  assert.deepEqual([V.cookies(1), V.cookies(3111)], ['1 cookie', '3111 cookies']);
});

test("today: Home's numbers: blocked today, sites today, and the last 7 days", () => {
  assert.deepEqual(plain(V.today(statsOf({ sites: { 'a.example': 40, 'b.example': 20, 'c.example': 5 }, days: { 3: { tracking: 347 } } }), NOW)),
    { blocked: 65, sites: 3, week: 412 });
});
```

- [ ] **Step 2: Run it**

Run: `node --test test/stats-view.test.js`
Expected: FAIL (ENOENT for `utils/stats-view.js`).

- [ ] **Step 3: Implement `CookieJarStatsView` in `utils/stats-view.js`**

A classic script defining the global `CookieJarStatsView` (an IIFE, as `utils/stats.js`) with the functions in Interfaces, built on `CookieJarStats.topSites`, `totals` and `dateKey`; the tests above pin its numbers, labels, scales and ticks. What they leave open: each function first reads `CookieJarStats.rollover(stats ?? CookieJarStats.empty(now), now)`; days are counted on the calendar (`new Date(y, m, d - back)` from `now`'s local date, never by subtracting milliseconds); dates are written with `toLocaleDateString('en-GB', …)`, as the e2e tests' `dayLabel` writes them; Breakdown sorts by count, then by name, and its `f` is the count over the largest; a kind `CookieClassifier.CATEGORIES` does not know is labelled by its stored name, and its readout label is that name alone.

- [ ] **Step 4: Run it**

Run: `node --test test/stats-view.test.js` then `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add utils/stats-view.js test/stats-view.test.js
git commit -m "feat(stats): view models for By website, Over time and Breakdown (CookieJarStatsView)"
```

---

### Task 4: Statistics: the card, headline, By website and the other sites

Over time and Breakdown keep today's canvas drawing until Task 5: for them `statistics.js` calls `drawLineChart(statsCanvas, CookieJarStats.series(stats, CookieJarStatsView.PERIODS[period], now).map((p) => ({ label: p.label, value: p.total })))` and `drawDonutChart(statsCanvas, Object.entries(totals.byCategory).sort((a, b) => b[1] - a[1]).map(([label, value]) => ({ label, value })))`, storing the result in `chartHitData` as `renderStats` did.

**Files:**
- Create: `fullpage/statistics.js`, `fullpage/statistics.css`, `test/e2e/statistics.spec.js`
- Modify: `fullpage/fullpage.html`, `fullpage/fullpage.css`, `fullpage/shared.js`, `fullpage/fullpage.js`, `test/e2e/fullpage.spec.js` (fullpage-stats moves to `statistics.spec.js`)

**Interfaces:**
- Consumes: `FullPageFrame.on`, `replace`, `route` (Task 2); `CookieJarStatsView.*` (Task 3).
- Produces:
  - `download(name: string, blob: Blob) → void` in `shared.js` (the exports' object-URL anchor click, moved).
  - `FullPageStatistics.render() → Promise<void>` (reads `local.stats`, draws the view in force).
  - Markup in `#card-statistics`, in this order: the top row `div.st-top` > `#statsViews.seg` buttons `[data-view]` 'By website', 'Over time', 'Breakdown' (`aria-pressed`), then on its right `span.st-dl` > `button#statsExportBtn.dl` 'Download daily counts (CSV)' and `span#statsExportStatus[role=status]`; the headline row `div.st-head` > `p#statsHeadline.hero` > `span.big#statsTotal`, ' ', `span#statsSentence` (that space its only whitespace), then on its right `p#statsWhen.when` 'Today, since midnight. Site names are kept for one day.' (By website only) and `#statsPeriods.seg.small` buttons `[data-period]` 'Today', '7 days', '30 days', '90 days' (hidden for By website); `div#statsChart` > `ol#statsRank.rank.fill`, `dialog#otherSites`, `canvas#statsCanvas` (until Task 5), `p#statsEmpty`; `p#statsNote`; `div#readout[role=tooltip]` > `b` + `span`.
  - Rows: `li.rank-row` (`aria-label` `${site}, ${cookies(count)}`) > `span.nm` (text and `title`, the site) + `div.track` > `span.bar` (`--f`) + `span.val`. The other row: `li.rank-row.other` > `span.nm.other` `${n} other sites` + `div.track` > `button.bar.other` (`aria-haspopup="dialog"`, `aria-controls="otherSites"`, `aria-expanded`) + `span.val`. Skeleton: `li.rank-row.sk[aria-hidden=true]` > `span.nm.sk` + `div.track` > `span.bar.sk`.
  - `dialog#otherSites.fp-ask` > `.fp-settings-modal` > `button#otherSitesClose[aria-label=Close]` '×', `h3#otherSitesTitle` `${n} other sites`, `p#otherSitesSub` `${count} cookies blocked today`, `ul#otherSitesList[tabindex=0]` of `li` > `span.site` + `b.count`, then `li.more` `and ${more} more` when `more > 0`. It comes right after `#statsRank` in the DOM.

- [ ] **Step 1: Write the failing tests** in `test/e2e/statistics.spec.js`

Boilerplate and `openFull` as `frame.spec.js`, plus:

```js
// Writes local stats in CookieJarStats' format (utils/stats.js:4-23), in the worker: today's
// tracking deletions by site (sites), today's with no site (unlinked), today's by kind with no
// site (kinds), and earlier days' kinds ({daysBack: {category: n}}), dates from
// CookieJarStats.dateKey(new Date(y, m, d - back, 12)).
const seedStats = (counts = {}) => ctx.sw.evaluate((c) => { /* … */ }, counts);
// #statsRank's rows as drawn.
const rowsOf = (page) => page.locator('#statsRank > li').evaluateAll((els) => els.map((li) => {
  const bar = li.querySelector('.bar').getBoundingClientRect();
  const row = li.getBoundingClientRect();
  return { name: li.querySelector('.nm').textContent, value: li.querySelector('.val')?.textContent ?? '', sk: li.classList.contains('sk'),
    other: li.classList.contains('other'), hidden: li.getAttribute('aria-hidden'), label: li.getAttribute('aria-label'),
    width: bar.width, top: row.top, bottom: row.bottom, height: row.height };
}));
const sites23 = Object.fromEntries(Array.from({ length: 23 }, (_, i) => [`site${String(i + 1).padStart(2, '0')}.example`, 23 - i]));

test('stats-by-website-few: three sites: three bars ranked, seven silent skeleton rows, today only', { timeout: 60000 }, async (t) => {
  await seedStats({ sites: { 'a.example': 30, 'b.example': 20, '<img src=x>': 10 } });
  const page = await openFull(t, '', '#statistics');
  await page.waitForFunction(() => document.querySelectorAll('#statsRank > li').length === 10);
  const rows = await rowsOf(page);
  assert.deepEqual(rows.filter((r) => !r.sk).map((r) => [r.name, r.value, r.label]),
    [['a.example', '30', 'a.example, 30 cookies'], ['b.example', '20', 'b.example, 20 cookies'], ['<img src=x>', '10', '<img src=x>, 10 cookies']]);
  const sk = rows.filter((r) => r.sk);
  assert.equal(sk.length, 7);
  assert.ok(sk.every((r) => r.hidden === 'true' && r.name === '' && r.value === '' && Math.abs(r.width - sk[0].width) < 0.5));
  assert.ok(sk[0].width <= rows[2].width + 0.5, 'no longer than the smallest real bar');
  assert.equal(await page.textContent('#statsHeadline'), '60 cookies blocked today, on 3 sites');
  assert.equal(await page.textContent('#statsWhen'), 'Today, since midnight. Site names are kept for one day.');
  assert.equal(await page.locator('#statsPeriods').isVisible(), false);
  assert.equal(await page.locator('#statsRank img').count(), 0);
});

test('stats-by-website-many: 23 sites: ten bars and "13 other sites"; pointing lists them beside it without moving focus, the list keeps it open, a click pins it, Esc or × closes it', { timeout: 60000 }, async (t) => {
  await seedStats({ sites: sites23, unlinked: 5 });
  const page = await openFull(t, '', '#statistics');
  await page.waitForFunction(() => document.querySelectorAll('#statsRank > li').length === 11);
  const rows = await rowsOf(page);
  assert.deepEqual(rows.slice(0, 10).map((r) => r.name), Object.keys(sites23).slice(0, 10));
  assert.deepEqual([rows[10].name, rows[10].value, rows[10].other], ['13 other sites', '91', true]);
  assert.equal(await page.textContent('#statsHeadline'), '281 cookies blocked today, on 23 sites');
  assert.equal(await page.textContent('#statsNote'), '5 more not linked to a site');
  const dialog = page.locator('#otherSites');
  const otherBar = page.locator('#statsRank .other .bar');
  await page.evaluate(() => { window.focusedBefore = document.activeElement; });
  await otherBar.hover();
  await page.waitForFunction(() => document.getElementById('otherSites').open);
  assert.equal(await dialog.evaluate((d) => d.matches(':modal')), false, 'it does not lock the page');
  assert.equal(await page.evaluate(() => document.activeElement === window.focusedBefore), true, 'pointing moves no focus');
  assert.deepEqual([await page.locator('#readout').isHidden(), await otherBar.evaluate((el) => el.classList.contains('hover'))], [true, true], 'the other bar shows its list and .hover, not the readout');
  assert.deepEqual([await page.textContent('#otherSitesTitle'), await page.textContent('#otherSitesSub')], ['13 other sites', '91 cookies blocked today']);
  assert.deepEqual(await page.locator('#otherSitesList li').evaluateAll((els) => els.map((li) => [li.querySelector('.site').textContent, li.querySelector('.count').textContent])),
    Object.entries(sites23).slice(10).map(([s, n]) => [s, String(n)]));
  await page.hover('#otherSitesList');
  await sleep(500);
  assert.equal(await dialog.evaluate((d) => d.open), true, 'the pointer in the list keeps it open');
  await page.hover('#statsHeadline');
  await page.waitForFunction(() => !document.getElementById('otherSites').open);
  await page.click('#statsRank .other .bar');
  await page.hover('#statsHeadline');
  await sleep(500);
  assert.equal(await dialog.evaluate((d) => d.open), true, 'a click keeps it open');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('otherSites').open);
  await otherBar.click();
  await page.click('#otherSitesClose');
  await page.waitForFunction(() => !document.getElementById('otherSites').open);
  await sleep(300);
  assert.deepEqual(await page.evaluate(() => [document.getElementById('otherSites').open, document.activeElement.classList.contains('other')]), [false, true], '× closes it, and focus goes back to the bar without opening it again');
});

test('stats-other-more: with 101 sites the list holds ranks 11 to 100, then "and 1 more"', { timeout: 60000 }, async (t) => {
  await seedStats({ sites: Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`s${String(i + 1).padStart(3, '0')}.example`, 200 - i])) });
  const page = await openFull(t, '', '#statistics');
  await page.click('#statsRank .other .bar');
  await page.waitForFunction(() => document.getElementById('otherSites').open);
  assert.equal(await page.textContent('#otherSitesTitle'), '91 other sites');
  assert.equal(await page.locator('#otherSitesList li:not(.more)').count(), 90);
  assert.deepEqual(await page.locator('#otherSitesList li:not(.more) .site').evaluateAll((els) => [els[0].textContent, els[89].textContent]), ['s011.example', 's100.example']);
  assert.equal(await page.textContent('#otherSitesList li.more'), 'and 1 more');
});

test('stats-sizes: at 1280×650 the rows share the card: about 27 px with 11 rows and 31 px with 10, 10 px apart; the card is the same size in every view and section', { timeout: 60000 }, async (t) => {
  await seedStats({ sites: sites23 });
  const page = await openFull(t, '', '#statistics');
  await page.setViewportSize({ width: 1280, height: 650 });
  await page.waitForFunction(() => document.querySelectorAll('#statsRank > li').length === 11);
  const rows = await rowsOf(page);
  assert.ok(rows.every((r) => Math.abs(r.height - 27) <= 4), JSON.stringify(rows.map((r) => r.height)));
  for (let i = 1; i < rows.length; i++) assert.ok(Math.abs(rows[i].top - rows[i - 1].bottom - 10) <= 0.5, `gap ${i}`);
  const card = () => page.locator('#card-statistics').evaluate((el) => JSON.stringify(el.getBoundingClientRect()));
  const first = await card();
  for (const view of ['over-time', 'breakdown', 'by-website']) {
    await page.click(`#statsViews [data-view="${view}"]`);
    assert.equal(await card(), first, view);
  }
  await seedStats({ sites: Object.fromEntries(Object.entries(sites23).slice(0, 10)) });
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll('#statsRank > li').length === 10);
  assert.ok((await rowsOf(page)).every((r) => Math.abs(r.height - 31) <= 4));
});

test('stats-address: the view and period are in the address; Over time and Breakdown share the period; By website has none', { timeout: 60000 }, async (t) => {
  const page = await openFull(t, '', '#statistics/over-time/30-days');
  const pressed = (group) => page.locator(`${group} [aria-pressed="true"]`).evaluate((el) => el.dataset.view ?? el.dataset.period);
  assert.deepEqual([await pressed('#statsViews'), await pressed('#statsPeriods')], ['over-time', '30-days']);
  await page.click('#statsViews [data-view="breakdown"]');
  assert.deepEqual([new URL(page.url()).hash, await pressed('#statsPeriods')], ['#statistics/breakdown/30-days', '30-days']);
  await page.click('#statsViews [data-view="by-website"]');
  assert.equal(new URL(page.url()).hash, '#statistics/by-website');
  assert.equal(await page.locator('#statsPeriods').isVisible(), false);
  await page.reload();
  assert.equal(await pressed('#statsViews'), 'by-website');
});

test('stats-headlines: counts have no thousands separators; the CSV downloads every kept day', { timeout: 60000 }, async (t) => {
  await seedStats({ sites: { 'a.example': 11 }, days: { 1: { tracking: 1500 }, 3: { analytics: 1600 } } });
  const page = await openFull(t, '', '#statistics/over-time/7-days');
  await page.waitForFunction(() => document.getElementById('statsHeadline').textContent === '3111 cookies blocked in the last 7 days');
  await page.click('#statsViews [data-view="breakdown"]');
  await page.waitForFunction(() => document.getElementById('statsHeadline').textContent === '3111 cookies blocked in the last 7 days, by kind');
  await page.click('#statsPeriods [data-period="today"]');
  await page.waitForFunction(() => document.getElementById('statsHeadline').textContent === '11 cookies blocked today, by kind');
  const download = page.waitForEvent('download');
  await page.click('#statsExportBtn');
  assert.match((await download).suggestedFilename(), /^cookie-jar-stats-\d{4}-\d{2}-\d{2}\.csv$/);
});

test('stats-readout: pointing at a bar shows its count and name, and darkens its edge', { timeout: 60000 }, async (t) => {
  await seedStats({ sites: { 'a.example': 30 } });
  const page = await openFull(t, '', '#statistics');
  await page.hover('#statsRank li:not(.sk) .bar');
  await page.waitForFunction(() => !document.getElementById('readout').hidden);
  assert.deepEqual([await page.textContent('#readout b'), await page.textContent('#readout span')], ['30 cookies', 'a.example']);
  assert.equal(await page.locator('#statsRank li:not(.sk) .bar').evaluate((el) => el.classList.contains('hover')), true);
  await page.hover('#statsHeadline');
  await page.waitForFunction(() => document.getElementById('readout').hidden);
});

// Review Focus 1.
test('stats-refresh-on-return: coming back to the page shows what is stored now', { timeout: 60000 }, async (t) => {
  await seedStats({ sites: { 'a.example': 2 } });
  const page = await openFull(t, '', '#statistics');
  await page.waitForFunction(() => document.getElementById('statsHeadline').textContent === '2 cookies blocked today, on 1 site');
  await seedStats({ sites: { 'a.example': 2, 'b.example': 3 } });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForFunction(() => document.getElementById('statsHeadline').textContent === '5 cookies blocked today, on 2 sites');
});

// Review Focus 3.
test('stats-nothing-yet: with nothing counted every view says so, and the CSV says there is nothing to download', { timeout: 60000 }, async (t) => {
  await ctx.sw.evaluate(() => chrome.storage.local.remove('stats'));
  const page = await openFull(t, '', '#statistics');
  await page.waitForFunction(() => document.querySelectorAll('#statsRank > li.sk').length === 10);
  assert.equal(await page.textContent('#statsHeadline'), '0 cookies blocked today');
  assert.equal(await page.textContent('#statsNote'), 'No cookies blocked yet today. See Over time');
  await page.getByRole('link', { name: 'See Over time' }).click();
  assert.equal(new URL(page.url()).hash, '#statistics/over-time/7-days');
  await page.waitForFunction(() => document.getElementById('statsEmpty').textContent === 'No cookies blocked in this period.');
  await page.click('#statsViews [data-view="breakdown"]');
  assert.equal(await page.locator('#statsEmpty').isVisible(), true);
  let downloaded = false;
  page.on('download', () => { downloaded = true; });
  await page.click('#statsExportBtn');
  await page.waitForFunction(() => document.getElementById('statsExportStatus').textContent === 'Nothing counted yet.');
  await sleep(1000);
  assert.equal(downloaded, false);
});

// Review Focus 5.
test('stats-other-keyboard: Tab to "other sites" opens its list with focus left on the bar, Enter keeps it, Tab reaches its ×, Esc closes it and focus is back on the bar with the list closed', { timeout: 60000 }, async (t) => {
  await seedStats({ sites: sites23 });
  const page = await openFull(t, '', '#statistics');
  const bar = page.locator('#statsRank .other .bar');
  const onBar = () => page.evaluate(() => document.activeElement.classList.contains('other'));
  await bar.focus();
  await page.waitForFunction(() => document.getElementById('otherSites').open);
  assert.equal(await bar.getAttribute('aria-expanded'), 'true');
  assert.equal(await onBar(), true, 'opening the list leaves focus on the bar');
  await page.keyboard.press('Enter');
  assert.deepEqual([await page.evaluate(() => document.getElementById('otherSites').open), await onBar()], [true, true], 'Enter pins it and leaves focus on the bar');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'otherSitesClose');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('otherSites').open);
  assert.equal(await onBar(), true);
  await sleep(300);
  assert.equal(await page.evaluate(() => document.getElementById('otherSites').open), false, 'focus put back on the bar does not open the list again');
});
```

Delete the fullpage-stats test from `fullpage.spec.js`: stats-by-website-few, stats-address and stats-headlines replace its checks (the donut tooltip's text check comes back for Breakdown in Task 5).

- [ ] **Step 2: Run them**

Run: `node --test --test-concurrency=1 test/e2e/statistics.spec.js`
Expected: FAIL (`#statsRank` not found).

- [ ] **Step 3: Implement** (modern-web-guidance: "non-modal dialog", "css grid equal rows")
  - Markup as in Interfaces; `#statsPanel`'s old type and period buttons, `#statsCount`, `#statsLoading` and its `h2` go. Link `statistics.css`; add `../utils/stats-view.js` after `route.js` and `statistics.js` after `frame.js`.
  - `statistics.css`: the look of `.superpowers/brainstorm/1657-1797762328/content/statistics.html`'s rules, without their `.shot` prefix and with `url(#cjhd)`/`url(#cjhd2)` as `url(#hd)`/`url(#hd2)`. The top row is `.st-top` (flex, the views on the left, `.st-dl` on the right holding `#statsExportBtn` as `.dl`, a text button, and its status); the headline row is `.st-head` (flex, `#statsHeadline` as `.hero` on the left, `#statsWhen` as `.when` or `#statsPeriods` as `.seg.small` on the right). Then `.seg` and `.seg span` (its buttons; `[aria-pressed="true"]` as `.on`), `.seg.small`, `.big`, `.hs` (`#statsSentence`), `.nm`, `.nm.other`, `.nm.sk`, `.track` (with its `align-items: center`, so the count sits by the bar's middle in a 27–31 px row), `.bar`, `.bar::after`, `.bar.other` and its `::after`, `.bar.sk` and its `::after`, `.bar.hover::after`, `.val`, `.rank-note` and `.link` (`#statsNote` and its links), `.pop` with `.pt`, `.ps`, `ul`, `li`, `li b` and `.x` (`#otherSites`, `#otherSitesTitle`, `#otherSitesSub`, `#otherSitesList`, `.count`, `#otherSitesClose`), and `.tip` with `.tip b` (`#readout`). `.rank` is the `ol` (`display: grid; row-gap: 8px`), and each `li.rank-row` takes the mockup's columns (`display: grid; grid-template-columns: 150px 1fr; column-gap: 12px; align-items: center`). The values the tests measure: `.rank.fill` `grid-auto-rows: 1fr; row-gap: 10px; padding-bottom: 6px; flex: 1; min-height: 0`, its `.track` and `.bar` `height: 100%`. Not in the mockups: `#statsChart` a flex column, `flex: 1; min-height: 0; position: relative`; `#otherSitesList` `max-height: 166px; overflow: auto` (the mockup's hides what is past it).
  - `statistics.js`: view and period kept in memory (start `'by-website'`, `'7-days'`), taken from the route when it has them; each change draws and calls `FullPageFrame.replace({ section: 'statistics', view, period })`. Storage is read (`chrome.storage.local.get('stats')`) on show, on a view or period change, on `window` `focus`, and on `visibilitychange` to visible while Statistics shows; a resize redraws from the last read. Headline: `#statsTotal` `String(model.total)`, `#statsSentence` `CookieJarStatsView.headline(view, model, period)`. `#statsNote`: `${unlinked} more not linked to a site` when `unlinked > 0`; at total 0 'No cookies blocked yet today.', a space, then `a[href="#statistics/over-time/7-days"]` 'See Over time'. Over time or Breakdown with period total 0: `#statsEmpty` 'No cookies blocked in this period.' and no chart. Other list: a closed list opens (`show()`, placed beside the bar inside `#statsChart`, kept inside the card) on `pointerenter` or `focus` of the bar; while it is open the bar has `.hover`, and pointing at the bar shows no readout. Opening leaves focus where it was (pointing or focusing must not move focus, WCAG 3.2.1): `show()` runs the dialog focusing steps, which put focus on `#otherSitesClose`, so `open()` notes `document.activeElement` before it and then focuses that again with `{ preventScroll: true }`, or blurs `#otherSitesClose` when nothing had focus. The focus moves the page makes itself (`show()`'s, that restore, and the bar focused after a close) are flagged, and the bar's `focus` and the `focusout` handlers ignore them, so they neither close nor reopen the list. The list closes 200 ms after the pointer leaves the bar and the list, or when focus leaves both, unless pinned; a click on the bar (Enter and Space click a button) pins it and leaves focus on the bar (`aria-expanded` follows `open`). A non-modal dialog has no Escape of its own, so Escape is a `keydown` handler on the bar and the list; Escape, ×, or a `pointerdown` outside the bar and the list close it; when focus was in the list it goes to the bar. Readout: `pointerenter`/`pointermove` on a real bar fills `#readout` (`b` `cookies(count)`, `span` the site), places it by the pointer inside the window, and adds `.hover`; `pointerleave` hides both. CSV: `const stats = CookieJarStats.rollover(read, now)`; no day kept → `#statsExportStatus` 'Nothing counted yet.'; else clear it and `download(\`cookie-jar-stats-${CookieJarStats.dateKey(now)}.csv\`, new Blob([CookieJarStats.toCsv(stats)], { type: 'text/csv' }))`.
  - `fullpage.js`: delete the stats state and buttons, `readStats`, `BAR_ROWS`, `STATS_EMPTY_TEXT`, `SITES_TODAY_ONLY`, `NO_SITES_TODAY`, `LEGEND_ITEMS`, `drawBarChart`, `renderStats`, the bar branch of the canvas `mousemove`, the CSV handler and the `on('statistics')` registration; keep `setupCanvas`, `drawSpline`, `roughLine`, `drawLineChart`, `roundRect`, `DONUT_COLORS`, `drawDonutChart`, `showTooltip`, `hideTooltip`, `chartHitData` and the line and donut listeners for Task 5. Remove the moved stats rules from `fullpage.css`.

- [ ] **Step 4: Run the tests**

Run (one at a time): `npm test`; `node --test --test-concurrency=1 test/e2e/statistics.spec.js`; `test/e2e/frame.spec.js`; `test/e2e/fullpage.spec.js`.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add fullpage/statistics.js fullpage/statistics.css fullpage/shared.js fullpage/fullpage.html fullpage/fullpage.css fullpage/fullpage.js test/e2e/statistics.spec.js test/e2e/fullpage.spec.js
git commit -m "feat(stats): By website as ten ranked rows with the other sites' list, the headline and the fixed card"
```

---

### Task 5: Statistics: Over time and Breakdown

**Files:**
- Modify: `fullpage/statistics.js`, `fullpage/statistics.css`, `fullpage/fullpage.html`, `fullpage/fullpage.js`, `fullpage/fullpage.css`
- Test: `test/e2e/statistics.spec.js`

**Interfaces:**
- Consumes: `CookieJarStatsView.overTime`, `breakdown`, `cookies` (Task 3); the readout and card (Task 4).
- Produces: in `#statsChart`, `svg#statsLine` (`text.y-tick`, `text.x-label`, `path.area`, `path.line`, `circle.pt[data-index]`, `line.crosshair`), `button#statsTableToggle` 'Show the numbers as a table' / 'Show the chart', `table#statsTable` (Over time: `thead` `th` 'Day' or 'Hour', 'Cookies blocked', and `tbody` rows of readout label, count; Breakdown: `thead` `th` 'Kind', 'Cookies blocked', 'Share', and `tbody` rows of label, count, `${share}%`); `ol#statsKinds.rank` of `li.rank-row[data-kind]` (`aria-label` `${label}, ${cookies(count)}, ${share}%`) > `span.nm` + `div.track` > `span.bar` + `span.val` `${share}%`; `a#statsKindsHelp[href="#help/kinds"]` 'What these kinds mean' in `#statsNote`.

- [ ] **Step 1: Write the failing tests** in `test/e2e/statistics.spec.js`

```js
// The local date daysBack days ago, as the page writes it.
const dayLabel = (daysBack, options) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysBack).toLocaleDateString('en-GB', options); };

test('stats-over-time: 7, 30 and 90 days draw every day with round-number ticks; Today is by hour', { timeout: 60000 }, async (t) => {
  await seedStats({ sites: { 'a.example': 20 }, days: { 2: { tracking: 520 }, 5: { tracking: 100 } } });
  const page = await openFull(t, '', '#statistics/over-time/7-days');
  await page.waitForFunction(() => document.querySelectorAll('#statsLine .pt').length === 7);
  assert.deepEqual(await page.locator('#statsLine .x-label').allTextContents(),
    [6, 5, 4, 3, 2, 1].map((back) => dayLabel(back, { weekday: 'short', day: 'numeric' })).concat('Today'));
  assert.deepEqual(await page.locator('#statsLine .y-tick').allTextContents(), ['0', '200', '400', '600']);
  for (const [period, n] of [['30-days', 30], ['90-days', 90], ['today', 24]]) {
    await page.click(`#statsPeriods [data-period="${period}"]`);
    await page.waitForFunction((count) => document.querySelectorAll('#statsLine .pt').length === count, n);
  }
  assert.equal(await page.locator('#statsCanvas, #chartTooltip').count(), 0, 'the canvas has gone');
});

test('stats-over-time-hover: pointing shows a crosshair and the nearest day: "520 cookies" over its date', { timeout: 60000 }, async (t) => {
  await seedStats({ days: { 2: { tracking: 520 } } });
  const page = await openFull(t, '', '#statistics/over-time/7-days');
  const point = page.locator('#statsLine .pt[data-index="4"]');
  await point.hover();
  await page.waitForFunction(() => !document.getElementById('readout').hidden);
  assert.deepEqual([await page.textContent('#readout b'), await page.textContent('#readout span')],
    ['520 cookies', dayLabel(2, { weekday: 'long', day: 'numeric', month: 'long' })]);
  assert.equal(await page.locator('#statsLine .crosshair').isVisible(), true);
});

test('stats-table: the numbers as a table, in the same card', { timeout: 60000 }, async (t) => {
  await seedStats({ days: { 2: { tracking: 520 } } });
  const page = await openFull(t, '', '#statistics/over-time/7-days');
  const card = await page.locator('#card-statistics').evaluate((el) => JSON.stringify(el.getBoundingClientRect()));
  await page.click('#statsTableToggle');
  assert.equal(await page.textContent('#statsTableToggle'), 'Show the chart');
  const rows = await page.locator('#statsTable tbody tr').evaluateAll((trs) => trs.map((tr) => [...tr.cells].map((c) => c.textContent)));
  assert.equal(rows.length, 7);
  assert.deepEqual(rows[4], [dayLabel(2, { weekday: 'long', day: 'numeric', month: 'long' }), '520']);
  assert.equal(await page.locator('#card-statistics').evaluate((el) => JSON.stringify(el.getBoundingClientRect())), card);
});

test('stats-breakdown: one 24 px bar per kind counted, Third-party included, largest first with its share; the readout says what the kind is; the table gives each count and share; a stored kind name shows as text', { timeout: 60000 }, async (t) => {
  await seedStats({ days: { 1: { tracking: 1493, analytics: 871, unknown: 496, advertising: 250, 'third-party': 1 } } });
  const page = await openFull(t, '', '#statistics/breakdown/7-days');
  await page.waitForFunction(() => document.querySelectorAll('#statsKinds > li').length === 5);
  assert.deepEqual(await page.locator('#statsKinds > li').evaluateAll((els) => els.map((li) => [li.querySelector('.nm').textContent, li.querySelector('.val').textContent])),
    [['Tracking', '48%'], ['Analytics', '28%'], ['Unknown', '16%'], ['Advertising', '8%'], ['Third-party', '0%']]);
  assert.ok((await page.locator('#statsKinds .bar').evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))).every((h) => Math.abs(h - 24) <= 0.5));
  await page.hover('#statsKinds > li[data-kind="tracking"] .bar');
  await page.waitForFunction(() => !document.getElementById('readout').hidden);
  assert.deepEqual([await page.textContent('#readout b'), await page.textContent('#readout span')],
    ['1493 cookies (48%)', 'Tracking: monitor your behavior to build advertising profiles.']);
  // The readout never holds the only copy of a number (spec 4.4): the table has the counts.
  await page.click('#statsTableToggle');
  assert.deepEqual(await page.locator('#statsTable thead th').allTextContents(), ['Kind', 'Cookies blocked', 'Share']);
  assert.deepEqual(await page.locator('#statsTable tbody tr').evaluateAll((trs) => trs.map((tr) => [...tr.cells].map((c) => c.textContent))),
    [['Tracking', '1493', '48%'], ['Analytics', '871', '28%'], ['Unknown', '496', '16%'], ['Advertising', '250', '8%'], ['Third-party', '1', '0%']]);
  await page.click('#statsTableToggle');
  assert.equal(await page.locator('#statsKinds').isVisible(), true);
  await seedStats({ days: { 1: { '<img src=x>': 2 } } });
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#statsKinds .nm')?.textContent === '<img src=x>');
  await page.hover('#statsKinds .bar');
  assert.equal(await page.locator('#statsKinds img, #readout img').count(), 0);
  await page.click('#statsKindsHelp');
  assert.equal(new URL(page.url()).hash, '#help/kinds');
});
```

- [ ] **Step 2: Run them**

Run: `node --test --test-concurrency=1 test/e2e/statistics.spec.js --test-name-pattern="stats-over-time|stats-table|stats-breakdown"`
Expected: FAIL (`#statsLine` not found).

- [ ] **Step 3: Implement** (modern-web-guidance: "accessible svg chart", "data table")
  - Over time SVG, built with `document.createElementNS` (no `innerHTML`; Global Constraints), drawn in the chart area's pixel size (redrawn on resize), in the look of the Over time `svg` in `.superpowers/brainstorm/1657-1797762328/content/statistics.html:227-244` (grid lines, axis, y labels, area, line, markers, x labels, and the pointed day's crosshair, filled r 6 marker and 600 #4A3018 label). Not as there: left padding 44 px for the y labels and bottom 28 px for the x labels; straight segments point to point; the line 2 px (spec 4.4; the mockup's is 2.5); markers r 2.5 at 90 days; x labels from `point.axis`. `pointermove` on the SVG picks the nearest point by x and shows its crosshair, marker and label and the readout `cookies(count)` over `point.readout`; `pointerleave` hides them.
  - The table toggle hides the chart (the SVG in Over time, `#statsKinds` in Breakdown) and shows `#statsTable` (it scrolls inside the chart area), and back. It is shown in Over time and in Breakdown (so the readout never holds the only copy of a count), not in By website; one choice for both views and every period while the page is open.
  - Breakdown: `#statsKinds` is `.rank` without `.fill` (rows 8 px apart, Task 4's rule), its rows from `breakdown().rows`, bars 24 px high (not stretched), `.val` `${share}%`; the readout from `row.readout`; `#statsKindsHelp` in `#statsNote`.
  - `fullpage.js`: delete `setupCanvas`, `drawSpline`, `roughLine`, `drawLineChart`, `roundRect`, `DONUT_COLORS`, `drawDonutChart`, `showTooltip`, `hideTooltip`, `chartHitData`, `_origMouseMove` and both canvas listeners; `fullpage.html` drops `#statsCanvas` and `#chartTooltip`; their CSS goes.

- [ ] **Step 4: Run the tests**

Run: `npm test`; `node --test --test-concurrency=1 test/e2e/statistics.spec.js`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add fullpage/statistics.js fullpage/statistics.css fullpage/fullpage.html fullpage/fullpage.js fullpage/fullpage.css test/e2e/statistics.spec.js
git commit -m "feat(stats): Over time with straight lines, round ticks and a table; Breakdown as ranked bars"
```

---

### Task 6: The cookie kinds mapping

**Files:**
- Create: `utils/kinds.js`
- Test: `test/kinds.test.js`

**Interfaces:**
- Consumes: `CookiePrefs.DEFAULT_PREFS`, `mergePrefs` (`utils/prefs.js`).
- Produces (global `CookieJarKinds`):
  - `KINDS`: `[{ id, label, description, locked }]`, Options' `ADVANCED_DEFS` (`options/options.js:5-13`) in order, labels and descriptions verbatim, `locked` for necessary, session, authentication.
  - `keptNow(prefs) → { necessary, session, authentication, functional, analytics, tracking, advertising }` (booleans; true = kept)
  - `withKind(prefs, id, keep) → prefs`
  - `isMixed(prefs) → boolean`
  - `toSimple(prefs) → { prefs, changes: [{ id, keep }] }`
  - `askText(changes) → string`
  - `byDefault(id) → 'always' | 'kept' | 'deleted'` (any classifier category)

- [ ] **Step 1: Write the failing test** `test/kinds.test.js`

```js
const { CookieJarKinds: K, CookiePrefs: P, CookieJarRows: R } = loadScripts(
  ['utils/prefs.js', 'utils/pref-rows.js', 'utils/kinds.js'], {}, ['CookieJarKinds', 'CookiePrefs', 'CookieJarRows']);
const plain = (v) => JSON.parse(JSON.stringify(v));
const defaults = () => P.mergePrefs(null);
const advanced = (categories) => P.mergePrefs({ mode: 'advanced', categories });

test("KINDS: Options' Advanced list, in its order, the first three locked", () => {
  assert.deepEqual(plain(K.KINDS.map((k) => [k.id, k.label, k.locked])), [['necessary', 'Necessary', true], ['session', 'Session', true],
    ['authentication', 'Authentication', true], ['functional', 'Functional', false], ['analytics', 'Analytics', false],
    ['tracking', 'Tracking', false], ['advertising', 'Advertising', false]]);
  assert.equal(K.KINDS[4].description, 'Measure site traffic and user behaviour.');
});

test('keptNow: simple mode gives what its switches imply; advanced reads each kind', () => {
  assert.deepEqual(plain(K.keptNow(defaults())),
    { necessary: true, session: true, authentication: true, functional: true, analytics: false, tracking: false, advertising: false });
  const simple = P.mergePrefs({ simple: { optional: true, functional: false } });
  assert.deepEqual(plain(K.keptNow(simple)),
    { necessary: true, session: true, authentication: true, functional: false, analytics: true, tracking: true, advertising: true });
  assert.equal(K.keptNow(advanced({ analytics: true })).analytics, true);
});

test('withKind: the first change writes advanced with every kind as it applied, then the change; a locked kind does not change', () => {
  const next = plain(K.withKind(defaults(), 'analytics', true));
  assert.equal(next.mode, 'advanced');
  assert.deepEqual(next.categories, { ...defaults().categories, necessary: true, session: true, authentication: true, functional: true, analytics: true, tracking: false, advertising: false });
  assert.deepEqual([next.simple, next.autoConsent, next.autoApply], [defaults().simple, defaults().autoConsent, true]);
  assert.deepEqual(plain(K.withKind(defaults(), 'necessary', false)), plain(defaults()));
});

test('isMixed: advanced with the tracker kinds disagreeing, as the trackers row says', () => {
  for (const prefs of [defaults(), advanced({ analytics: true }), advanced({ analytics: true, tracking: true, advertising: true }), advanced({})]) {
    assert.equal(K.isMixed(prefs), R.stateOf('trackers', prefs) === 'mixed');
  }
  assert.equal(K.isMixed(advanced({ analytics: true })), true);
});

test('toSimple: mode simple and nothing else; changes are the kinds whose keep changes', () => {
  const { prefs, changes } = K.toSimple(advanced({ analytics: true }));
  assert.equal(prefs.mode, 'simple');
  assert.deepEqual(plain(prefs.categories), plain(advanced({ analytics: true }).categories));
  assert.deepEqual(plain(changes), [{ id: 'analytics', keep: false }]);
  assert.equal(K.askText(changes), 'Use the simple switches again? This changes: Analytics will be deleted.');
  assert.equal(K.askText([{ id: 'analytics', keep: false }, { id: 'functional', keep: true }]),
    'Use the simple switches again? This changes: Analytics will be deleted; Functional will be kept.');
});

test('byDefault: always kept, kept or deleted, for every classifier category', () => {
  assert.deepEqual(['necessary', 'session', 'authentication', 'tracking', 'advertising', 'analytics', 'functional', 'third-party', 'unknown'].map(K.byDefault),
    ['always', 'always', 'always', 'deleted', 'deleted', 'deleted', 'kept', 'kept', 'kept']);
});
```

- [ ] **Step 2: Run it**

Run: `node --test test/kinds.test.js`
Expected: FAIL (ENOENT for `utils/kinds.js`).

- [ ] **Step 3: Implement `CookieJarKinds` in `utils/kinds.js`**

`keptNow`: locked kinds true; simple mode: tracking, advertising, analytics = `Boolean(simple.optional)`, functional = `simple.functional !== false`; advanced: `categories[id] !== false` (the test `utils/cookie-rules.js:103-108` makes). `withKind`: locked → `prefs` unchanged; else `{ ...prefs, mode: 'advanced', categories: { ...prefs.categories, ...keptNow(prefs), [id]: keep } }`. `isMixed`: advanced and the three tracker kinds not all equal by `=== false`. `toSimple`: `{ ...prefs, mode: 'simple' }`, `changes` the switchable kinds whose `keptNow` differs, in `KINDS` order. `byDefault`: locked → 'always'; a switchable kind by `keptNow(CookiePrefs.DEFAULT_PREFS)`; any other category 'kept' (no mode deletes it, `cookie-rules.js:103-108`).

- [ ] **Step 4: Run it**

Run: `node --test test/kinds.test.js` then `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add utils/kinds.js test/kinds.test.js
git commit -m "feat(settings): the cookie kinds mapping (CookieJarKinds)"
```

---

### Task 7: Settings: the six parts, On every site, Automation, "Saved"

**Files:**
- Create: `fullpage/settings.js`, `fullpage/settings.css`
- Modify: `fullpage/fullpage.html`, `fullpage/fullpage.css`, `fullpage/shared.js`, `fullpage/frame.js`, `fullpage/fullpage.js`, `test/e2e/fullpage.spec.js`, `test/e2e/settings.spec.js`

**Interfaces:**
- Consumes: `FullPageFrame.on`, `replace` (Task 2); `CookieJarRows.ROWS`, `stateOf`, `rowsActive`, `withChange`.
- Produces:
  - `showSaved(status: Element, ok: boolean) → void` and `const SAVED_MS = 3000` in `shared.js`: ok → text 'Saved' (cleared after `SAVED_MS` if unchanged); not ok → `NOT_SAVED`, kept until the next call.
  - `placePart(scroller: Element, part: Element) → { held: () => boolean }` in `shared.js`: scrolls `part` as near the top of `scroller` as it can go (`scroller.scrollTo({ top, behavior: 'instant' })`; the browser stops at the end, since nothing is added below the last part) and keeps it there while sizes inside `scroller` change (fonts arriving, rows drawn: a `ResizeObserver` on its children). This holds until the person scrolls `scroller` themselves (a `wheel`, `touchmove`, `pointerdown` or `keydown` in it); `held()` is true until then. A later `placePart` on the same scroller replaces the earlier one. Settings uses it here, and Help in Task 14.
  - `FullPageFrame.markPart(part: string | null) → void` (marks `#settingsParts a[data-part]` with `.cur` and `aria-current="location"`).
  - `FullPageSettings.render() → Promise<void>`.
  - Markup in `#card-settings .card-scroll`: `section.part#part-<id>` for the six `CookieJarRoute.PARTS.settings`, each `h2.ph[tabindex=-1]` + `p.pd`; `#settingsParts` links `a[href="#settings/<id>"][data-part]` with the same names: 'On every site', 'Cookie kinds', 'Extra rules', 'Automation', 'Backup', 'History'. A setting row: `div.set#fp-row-<id>` > `span.t#fp-label-<id>`, `span.d#fp-desc-<id>`, `span.fp-toggle-note#fp-note-<id>` (hidden), `span.state#fp-state-<id>`, `input.sw#fp-tog-<id>[type=checkbox]` (`aria-labelledby` the label, `aria-describedby` `fp-desc-<id>`, plus ` fp-note-<id>` while inactive), `span.saved#fp-saved-<id>[role=status]`. Row ids: banners, trackers, functional (part 1), autoApply, runOnLocalSites (part 4).

Part copy (`pd`): 'The same three switches as the popup. A change here shows there at once, and the other way round.'; 'Choose kind by kind, in place of the two simple switches above. Sign-in and session cookies are always kept.'; 'Apply on every site, on top of the kinds above.'; 'When Cookie Jar acts by itself.'; 'Your settings, rules and paused sites as one file.'; 'What Cookie Jar remembers about what it did.' Row descriptions: banners 'Rejects the cookie banners Cookie Jar recognises. Off: banners stay for you to answer.'; trackers 'Deletes tracking, advertising and analytics cookies a few seconds after a site sets them.'; functional 'Keeps the cookies that remember your language, layout and other choices on a site.'; autoApply label 'Apply automatically', 'Off: Cookie Jar deletes no cookies, whatever the switches above say.'; runOnLocalSites label 'Run on local development sites', 'localhost, private addresses and .local names. Off by default.' The inactive note: `a[href="#settings/automation"]` 'Apply automatically is off in Settings'. `#fp-state-trackers` reads 'Mixed' while mixed.

- [ ] **Step 1: Write the failing tests**
  - `fullpage.spec.js`, the seven fullpage-settings tests, changed only so:
    - (three rows) the rows are `#part-on-every-site .set`, 3 of them, labels `ROW_LABELS`, each switch found by `getByRole('checkbox', { name: label, exact: true })` with count 1 (this takes over options-simple's "named by its row"); `#part-on-every-site [data-cat]` count 0; the flavour assertion goes (the popup keeps its switches).
    - clicks go to `#fp-tog-<id>` instead of `.fp-toggle:has(#fp-tog-<id>)`.
    - (failed write) the message is `#fp-saved-functional` (the switch it changes) with `NOT_SAVED`, and the switch shows the stored state again.
    - (mixed) asks nothing in Settings (Calls). Its title becomes 'fullpage-settings: a row whose categories disagree shows mixed; a click on it asks nothing, writes nothing and opens Cookie kinds'. The `ask` helper and both of its rounds (dismissed, then accepted and every tracker category deleted) go. After the `{ checked: false, mixed: true }` check comes `await page.click('#fp-tog-trackers')`, then:
      - a wait until `#settingsParts a[aria-current="location"]` has `data-part` 'cookie-kinds', `location.hash` is `'#settings/cookie-kinds'`, and `#part-cookie-kinds` is within 4 px of the top of `#card-settings .card-scroll` or the scroller is at its end (`scrollTop + clientHeight >= scrollHeight - 1`);
      - `await sleep(500)`, then `assert.equal(await page.locator('#askSheet').evaluate((d) => d.open), false, 'no question')`, `assert.deepEqual(await readSync('preferences'), mixed, 'nothing written')` and `assert.equal(await page.evaluate(() => document.getElementById('fp-tog-trackers').indeterminate), true, 'still mixed')`.

      Task 8 adds that the kinds list is open.
    - (inactive) note text 'Apply automatically is off in Settings'; `aria-describedby` `fp-desc-banners`, `fp-desc-trackers fp-note-trackers`, `fp-desc-functional fp-note-functional`; and its last assertion, with Apply automatically on again, becomes `[[null, false, 'fp-desc-banners'], [null, false, 'fp-desc-trackers'], [null, false, 'fp-desc-functional']]` (every switch now keeps its description).
  - `settings.spec.js` settings-consistency steps 1-3: `#fp-tog-trackers` is clicked directly.
  - New, in `settings.spec.js` (`openExtensionPage` as there):

```js
test('settings-saved: a switch saves at once, "Saved" shows beside it for a few seconds, and the popup shows the same', { timeout: 90000 }, async (t) => {
  t.after(resetPrefs);
  await resetPrefs();
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings');
  await page.waitForFunction(() => document.getElementById('fp-tog-banners').checked);
  await page.click('#fp-tog-banners');
  await until('auto-reject is off', async () => (await prefs()).autoConsent.enabled === false);
  const saved = page.locator('#fp-saved-banners');
  assert.deepEqual([await saved.textContent(), await saved.getAttribute('role')], ['Saved', 'status']);
  await page.waitForFunction(() => document.getElementById('fp-saved-banners').textContent === '', null, { timeout: 5000 });
  const popup = await openPopup(ctx, await openWebPage(t, 'settings.test', '/plain.html'));
  t.after(() => popup.close());
  assert.equal(await popup.isChecked('#tog-banners'), false);
});

test('settings-automation: Apply automatically and Run on local development sites save at once; with Apply automatically off the tracker and site-preference switches go inactive', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  await resetPrefs();
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/automation');
  // Drawn first: a click on the still-unchecked default would turn Apply automatically on.
  await page.waitForFunction(() => document.getElementById('fp-tog-autoApply').checked);
  await page.click('#fp-tog-autoApply');
  await until('autoApply is off', async () => (await prefs()).autoApply === false);
  await page.waitForFunction(() => document.getElementById('fp-tog-trackers').getAttribute('aria-disabled') === 'true' && !document.getElementById('fp-note-trackers').hidden);
  await page.click('#fp-tog-runOnLocalSites');
  await until('runOnLocalSites is on', async () => (await prefs()).runOnLocalSites === true);
  assert.equal(await page.textContent('#fp-saved-runOnLocalSites'), 'Saved');
});

test("settings-parts: the six parts are listed under Settings; opening Settings marks the first and leaves the address alone; a chosen part is marked and scrolled as near the top of the card as it can go; the person's scrolling marks the part in view, and the last one at the card's end; reload and Back keep it", { timeout: 60000 }, async (t) => {
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings');
  await page.setViewportSize({ width: 1280, height: 650 });
  const parts = page.locator('#settingsParts a');
  assert.deepEqual(await parts.allTextContents(), ['On every site', 'Cookie kinds', 'Extra rules', 'Automation', 'Backup', 'History']);
  // Resolves once part is marked and the address is hash; placed: and the part's top is at the
  // card's top, or the card is at its end (Backup and History cannot reach the top).
  const markedAt = (part, hash, placed = true) => page.waitForFunction(([p, h, check]) => {
    const scroller = document.querySelector('#card-settings .card-scroll');
    const atTop = Math.abs(document.getElementById(`part-${p}`).getBoundingClientRect().top - scroller.getBoundingClientRect().top) < 4;
    const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
    return document.querySelector('#settingsParts a[aria-current="location"]')?.dataset.part === p && location.hash === h && (!check || atTop || atEnd);
  }, [part, hash, placed]);
  await markedAt('on-every-site', '#settings');
  await sleep(300);
  assert.equal(new URL(page.url()).hash, '#settings', 'opening Settings writes no part into the address');
  await page.click('#settingsParts a[data-part="backup"]');
  await markedAt('backup', '#settings/backup');
  // The person's own scrolling: the topmost part whose heading is in view, and at the end the last part.
  await page.locator('#card-settings .card-scroll').hover();
  await page.mouse.wheel(0, -5000);
  await markedAt('on-every-site', '#settings/on-every-site', false);
  await page.mouse.wheel(0, 5000);
  await markedAt('history', '#settings/history', false);
  await page.reload();
  await markedAt('history', '#settings/history');
  await page.click('#nav-home');
  await page.locator('#settingsParts').waitFor({ state: 'hidden' });
  await page.goBack();
  await page.waitForFunction(() => !document.getElementById('section-settings').hidden);
  await markedAt('history', '#settings/history');
});
```

- [ ] **Step 2: Run them**

Run: `node --test --test-concurrency=1 test/e2e/settings.spec.js`
Expected: FAIL (`#fp-saved-banners` not found).

- [ ] **Step 3: Implement** (modern-web-guidance: "switch checkbox accessibility", "scroll spy navigation")
  - `settings.css`: the look of `.superpowers/brainstorm/1657-1797762328/content/settings.html`'s rules, without their `.shot` prefix and with `url(#cjhd)` as `url(#hd)`: `.part`, `.part + .part`, `.ph`, `.pd`, `.set` and `.set::after`, `.set .t`, `.set .d`, `.saved`, and the switch `.sw`, `.sw::after`, `.sw.on` and `.sw.lock`. Not in the mockups: `.sw` is the checkbox itself with `appearance: none`, `:checked` as `.sw.on`, disabled as `.sw.lock`, `:indeterminate` with its knob centred; a failed save's `.saved` is #943030. The parts list (in `fullpage.css`) is the mockup's `.b-nav li.subs`, `li.subs ul`, `li.subs li` and `li.subs li.cur`, on `#settingsParts` and its `a.cur`.
  - `settings.js`: builds part 1 from `CookieJarRows.ROWS` and part 4's two rows; moves `fpInactiveRows`, `fpRowStates`, `renderRows` and `changeRow` from `fullpage.js`. `changeRow`: a mixed row writes nothing and asks nothing (Calls; its `confirm()` goes). It chooses Cookie kinds: `markPart('cookie-kinds')`, `placePart` on `#part-cookie-kinds`, `FullPageFrame.replace({ section: 'settings', part: 'cookie-kinds' })`, and focus on its `h2.ph` with `preventScroll`. A render then shows the switch mixed again. Task 8 also opens the list. Any other change writes `CookieJarSettings.write('sync', 'preferences', (prefs) => CookieJarRows.withChange(id, checked, prefs))`, then `showSaved(#fp-saved-<id>, ok)` and a render (which puts a failed switch back). Part 4 writes `{ ...prefs, autoApply: checked }` or `{ ...prefs, runOnLocalSites: checked }` the same way. Follows `['preferences']` with `CookieJarSettings.follow`.
  - Parts (Calls; nothing below the last part, so Backup and History may stop short of the top with the card at its end):
    - `FullPageFrame.on('settings', { show(route) })` chooses `route.part ?? 'on-every-site'`: `FullPageFrame.markPart(part)` at once, then `placePart(.card-scroll, #part-<part>)`. It writes no address, so `#settings` stays `#settings`.
    - A click on the part link already in the address calls `preventDefault()` and chooses that part again, focusing its `h2` as the frame does on a `hashchange` (none comes for it).
    - A passive `scroll` listener on `.card-scroll` marks nothing while Settings is hidden or the choice holds (`held()`); the scrolls `placePart` makes, and scroll anchoring's, change nothing.
    - After the person's own scrolling, the marked part is the last one when the scroller is at its end (`scrollTop + clientHeight >= scrollHeight - 1`). Otherwise it is the topmost part whose `h2.ph` is in the scroller's view, or, with no heading in view, the part at the scroller's top.
    - Only when that part changes does it call `markPart(part)` and `FullPageFrame.replace({ section: 'settings', part })`.
  - `frame.js`: `markPart`. A `hashchange` that stays in the shown section and names a part focuses that part's `h2` (`#part-<part> h2`, `tabindex="-1"`, with `preventScroll`) instead of `#heading-<section>`, so a part link moves focus to the part chosen.
  - Move the export/import block (from Task 2) into `#part-backup`; parts 2, 3 and 6 hold only their heading and line for now. Remove `#fpRows`, `#fpRowsError` and the old row rules (`.fp-toggle*`, `.fp-toggle-row`) and `buildRows`, `renderRows`, `changeRow`, `fpInactiveRows`, `fpRowStates` from `fullpage.js` (its follow subscription keeps `loadCustomRules` and `renderCustomize`).

- [ ] **Step 4: Run the tests**

Run (one at a time): `npm test`; `test/e2e/settings.spec.js`; `test/e2e/fullpage.spec.js --test-name-pattern="fullpage-settings|fullpage-import|fullpage-export"`; `test/e2e/import.spec.js`; `test/e2e/frame.spec.js`.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add fullpage/settings.js fullpage/settings.css fullpage/shared.js fullpage/frame.js fullpage/fullpage.html fullpage/fullpage.css fullpage/fullpage.js test/e2e/fullpage.spec.js test/e2e/settings.spec.js
git commit -m "feat(settings): six parts that save at once: On every site and Automation, with Saved beside each switch"
```

---

### Task 8: Settings: Cookie kinds

**Files:**
- Modify: `fullpage/settings.js`, `fullpage/settings.css`, `fullpage/fullpage.html`
- Test: `test/e2e/settings.spec.js`, `test/e2e/fullpage.spec.js`

**Interfaces:**
- Consumes: `CookieJarKinds.KINDS`, `keptNow`, `withKind`, `isMixed`, `toSimple`, `askText` (Task 6); `showSaved`, the mixed row's choice of Cookie kinds (Task 7); `CookieJarAsk.ask`.
- Produces: in `#part-cookie-kinds`, `button#kindsOpen` 'Choose kind by kind' / 'Hide the kinds' (`aria-expanded`, `aria-controls="kindsList"`); `div#kindsList` (hidden) of `div.set.kind-row[data-kind]` > `span.t` label, `span.d` description, `span.keep` 'Keep' or 'Delete', `input.sw[data-kind]` (locked: disabled and checked, with `span.tag` 'Always kept'), `span.saved[role=status]`; `button#kindsSimple` 'Back to the simple switches', a direct child of `#part-cookie-kinds` after `#kindsList` (not inside it), shown while `isMixed` whether or not the list is open. `#kindsList` and its rows take the look of `.kinds`, `.kinds .set` and `.kinds .set .t`, and `#kindsOpen` that of `.disc`, in `.superpowers/brainstorm/1657-1797762328/content/settings.html`.

- [ ] **Step 1: Write the failing tests**
  - `fullpage.spec.js` fullpage-settings (mixed), after its wait for Cookie kinds: `await page.waitForFunction(() => document.getElementById('kindsOpen').getAttribute('aria-expanded') === 'true' && !document.getElementById('kindsList').hidden)` (the click opened the list); its no-question, nothing-written and still-mixed checks stay.
  - `settings.spec.js`: next to `readSync`, `const readAllSync = () => ctx.sw.evaluate(() => chrome.storage.sync.get(null));` (the file has none); then:

```js
const kindsShown = (page) => page.locator('#kindsList .kind-row').evaluateAll((rows) => rows.map((r) => {
  const input = r.querySelector('input');
  return [r.querySelector('.t').textContent, input.checked, input.disabled, r.querySelector('.tag')?.textContent ?? ''];
}));

test('settings-kinds: opening the kinds changes nothing and shows what applies now; the first change stores advanced with every kind', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  await resetPrefs();
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/cookie-kinds');
  const before = await readAllSync();
  await page.click('#kindsOpen');
  assert.equal(await page.textContent('#kindsOpen'), 'Hide the kinds');
  assert.deepEqual(await kindsShown(page), [['Necessary', true, true, 'Always kept'], ['Session', true, true, 'Always kept'], ['Authentication', true, true, 'Always kept'],
    ['Functional', true, false, ''], ['Analytics', false, false, ''], ['Tracking', false, false, ''], ['Advertising', false, false, '']]);
  await sleep(500);
  assert.deepEqual(await readAllSync(), before, 'opening the list wrote nothing');
  assert.equal(await page.locator('#kindsSimple').isVisible(), false);
  await page.click('#kindsList input[data-kind="analytics"]');
  await until('advanced is stored', async () => (await prefs()).mode === 'advanced');
  const { categories } = await prefs();
  assert.deepEqual([categories.necessary, categories.session, categories.authentication, categories.functional, categories.analytics, categories.tracking, categories.advertising],
    [true, true, true, true, true, false, false]);
  assert.equal(await page.textContent('#kindsList .kind-row[data-kind="analytics"] .saved'), 'Saved');
  await page.waitForFunction(() => document.getElementById('fp-tog-trackers').indeterminate && document.getElementById('fp-state-trackers').textContent === 'Mixed');
  assert.equal(await page.locator('#kindsSimple').isVisible(), true);
});

test('settings-kinds-simple: "Back to the simple switches" says which kinds change and stores mode simple only when confirmed', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  const defaults = await ctx.sw.evaluate(() => CookiePrefs.DEFAULT_PREFS);
  await writeSync({ preferences: { ...defaults, mode: 'advanced', categories: { ...defaults.categories, analytics: true } } });
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/cookie-kinds');
  await page.click('#kindsSimple');
  assert.equal(await page.textContent('#askText'), 'Use the simple switches again? This changes: Analytics will be deleted.');
  assert.deepEqual(await page.locator('#askButtons button').allTextContents(), ['Use the simple switches', 'Cancel']);
  await page.click('#askButtons button:has-text("Cancel")');
  await sleep(300);
  assert.equal((await prefs()).mode, 'advanced');
  await page.click('#kindsSimple');
  await page.click('#askButtons button:has-text("Use the simple switches")');
  await until('simple is stored', async () => (await prefs()).mode === 'simple');
  assert.equal((await prefs()).categories.analytics, true, 'the kinds stay stored as they were');
});

test('settings-kinds-not-saved: a kind that cannot be stored says so and goes back', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  await resetPrefs();
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/cookie-kinds');
  await page.click('#kindsOpen');
  await failWrites(page);
  await page.click('#kindsList input[data-kind="analytics"]');
  await page.waitForFunction((text) => document.querySelector('#kindsList .kind-row[data-kind="analytics"] .saved').textContent === text, NOT_SAVED);
  assert.equal(await page.isChecked('#kindsList input[data-kind="analytics"]'), false);
  assert.equal((await prefs()).mode, 'simple');
});
```

- [ ] **Step 2: Run them**

Run: `node --test --test-concurrency=1 test/e2e/settings.spec.js --test-name-pattern="settings-kinds"`
Expected: FAIL (`#kindsOpen` not found).

- [ ] **Step 3: Implement in `fullpage/settings.js`**

The list draws from `CookieJarKinds.keptNow(prefs)` on every render (open or not, it writes nothing). A click writes `CookieJarSettings.write('sync', 'preferences', (prefs) => CookieJarKinds.withKind(prefs, id, checked))` (built on the value stored when the write runs, so two quick clicks both land), then `showSaved` and a render. `#kindsSimple`: `const { changes } = CookieJarKinds.toSimple(prefs)`; `CookieJarAsk.ask(CookieJarKinds.askText(changes), [{ label: 'Use the simple switches', value: true, main: true }, { label: 'Cancel', value: false }])`; only `true` writes `(prefs) => CookieJarKinds.toSimple(prefs).prefs`. A click on the mixed trackers switch (Task 7's choice of Cookie kinds) also opens `#kindsList` as `#kindsOpen` does, and still writes nothing. Add `../utils/kinds.js` after `stats-view.js`.

- [ ] **Step 4: Run the tests**

Run (one at a time): `npm test`; `node --test --test-concurrency=1 test/e2e/settings.spec.js`; `test/e2e/fullpage.spec.js --test-name-pattern="fullpage-settings"`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add fullpage/settings.js fullpage/settings.css fullpage/fullpage.html test/e2e/settings.spec.js test/e2e/fullpage.spec.js
git commit -m "feat(settings): Cookie kinds: one switch per kind, and back to the simple switches"
```

---

### Task 9: The popup's note opens Settings > Automation

**Files:**
- Modify: `popup/popup.js`, `popup/popup.css`, `worker/messages.js`, `worker/report.js`
- Test: `test/report-wiring.test.js`, `test/e2e/popup.spec.js`

**Interfaces:**
- Consumes: the `#settings/automation` route (Tasks 1, 7).
- Produces: `OPEN_FULL_PAGE {tabId, panel: 'automation'}` opens `fullpage/fullpage.html?from=<tabId>#settings/automation` (no `?from=` without a tab); `CJReport.openFullPage(tabId, panel)` takes `panel` 'site' or 'automation'.

- [ ] **Step 1: Write the failing tests**
  - `test/report-wiring.test.js`, in 'OPEN_FULL_PAGE opens the full page in front, …', after the `panel: 'site'` case:

```js
  r = await open({ tabId: 1, panel: 'automation' });
  assert.equal(r.tab.url, `${FULL_PAGE}?from=1#settings/automation`);
  r = await open({ panel: 'automation' });
  assert.equal(r.tab.url, `${FULL_PAGE}#settings/automation`);
  r = await open({ tabId: 1, panel: 'stats' });
  assert.equal(r.tab.url, `${FULL_PAGE}?from=1`, 'no other panel');
```

  - `test/e2e/popup.spec.js` popup-states: `'Apply automatically is off in Options'` → `'Apply automatically is off in Settings'` (lines 1690, 1692) and the ⓘ regex → `/^Apply automatically is off in Settings/` (1716). At its end:

```js
  // The note is a link to Settings > Automation.
  const opened = nextPage(/\/fullpage\/fullpage\.html\?from=\d+#settings\/automation$/);
  await popup.click('#note-trackers');
  const full = await opened;
  t.after(() => full.close());
  await full.waitForFunction(() => !document.getElementById('section-settings').hidden);
  assert.equal(await full.locator('#settingsParts a[aria-current="location"]').getAttribute('data-part'), 'automation');
```

- [ ] **Step 2: Run them**

Run: `node --test test/report-wiring.test.js`
Expected: FAIL (the URL is `…?from=1`).

- [ ] **Step 3: Implement**
  - `worker/messages.js:388`: `panel: ['site', 'automation'].includes(msg.panel) ? msg.panel : null`.
  - `worker/report.js` `openFullPage`: the query as today, then `#settings/automation` when `panel === 'automation'`.
  - `popup/popup.js:24`: `'Apply automatically is off in Settings: Cookie Jar is not deleting any cookies now. Turn it back on there for this switch to take effect.'`; `:131`: the note becomes `make('button', { type: 'button', className: 'toggle-note hidden', id: \`note-${id}\`, textContent: 'Apply automatically is off in Settings' })`, and its click calls `openFullPage({ panel: 'automation' })`. `popup.css`: `button.toggle-note` keeps the note's font and colour with no border, background or padding, and is underlined. Because it is a button it also needs `font-family: inherit` (a button does not inherit it; `.toggle-note` still sets the size, line height and colour, which `font: inherit` would override at this specificity), `text-align: start`, `align-self: flex-start` (it sits in the `.toggle-text` flex column, which would stretch it) and `cursor: pointer`.

- [ ] **Step 4: Run the tests**

Run: `npm test`; `node --test --test-concurrency=1 test/e2e/popup.spec.js --test-name-pattern="popup-states"`; `node --test --test-concurrency=1 test/e2e/popup-fit.spec.js`
Expected: PASS (popup-fit's line counts hold for the inactive rows).

- [ ] **Step 5: Commit**

```bash
git add popup/popup.js popup/popup.css worker/messages.js worker/report.js test/report-wiring.test.js test/e2e/popup.spec.js
git commit -m "feat(popup): Apply automatically is off in Settings, and the note opens Settings > Automation"
```

---

### Task 10: Settings: Extra rules

**Files:**
- Create: `fullpage/rules.js`, `fullpage/extra-rules.js`
- Modify: `fullpage/fullpage.html`, `fullpage/fullpage.js`, `fullpage/settings.css`, `fullpage/fullpage.css`, `test/e2e/fullpage.spec.js`, `test/e2e/import.spec.js`, `test/e2e/settings.spec.js`

**Interfaces:**
- Consumes: `showSaved` (Task 7); `CookieJarRules.isAcceptablePattern`, `floorOverridesOf`, `MAX_FLOOR_OVERRIDES`; `CookieJarSettingsFile.floorKeeps`, `patternMatches`; `CookieJarSettingsFileUI.matchesOf`.
- Produces:
  - `FullPageRules` (`rules.js`): `current() → { domains, maxAgeDays, blockedPatterns, floorOverrides? }` (`noRules()` until read); `load() → Promise<void>`; `edit(edit: (rules) => void) → Promise<boolean>` (today's `editRules` without its messages: a write of a `structuredClone` of the stored value; false, after a `load()`, when it is not stored); `onChange(fn: (rules) => void) → void` (after each load or edit); `count() → number` (domains + age rule + patterns; only `#custRuleCount` reads it, and Task 13 deletes both). It follows `['customRules']`.
  - `#part-extra-rules`: the age row `div.set` 'Delete cookies that last longer than' `input#custMaxDays` (number, min 1, max 3650, value 30) 'days', `input.sw#custPersistToggle`, `span.d` 'Functional cookies and the cookies kept for sign-ins are not affected.', `span.saved#extraAgeStatus`; the names row 'Delete cookies by name', `span.d` 'Use * as a wildcard: _ga* matches _ga and _ga_abc.', `#custCustomPatterns` chips (`.cust-pattern-chip` > text + `button.cust-pattern-chip-remove` '×'), `button#extraAddName` '+ Add a name' toggling `div#extraNameForm` (hidden) with `#custPatternInput` and `#custAddPattern` 'Add'; after the form, outside it, `#custPatternError` and `#custPatternPreview`, so a preset's preview shows while the form is closed; `#custPresets` of `button.preset[data-pattern][aria-pressed]` > `span.preset-label`, `code`, `span.preset-why`; `span.saved#extraNamesStatus`.

- [ ] **Step 1: Update and add the tests**
  - `fullpage.spec.js`: the `addPattern` helper goes (no test calls it). fullpage-rules (patterns and age rule) open `#settings/extra-rules`. fullpage-rules (patterns) clicks `#extraAddName` before its first `#custPatternInput` fill: the form starts hidden; a refused pattern leaves it open, and the add at the end closes it. fullpage-rules (stored rule):
    - its rule checks and the Ads chip step stay in Sites (Task 13 rewrites that half);
    - then comes `await page.click('#nav-settings')`, since the pattern chips are in Extra rules now;
    - then the text-safe pattern checks (`.cust-pattern-chip i` count 0, the chip's text `'<i>p</i>* '`) and the pattern's × step, unchanged.

    fullpage-rules (age rule) clicks `#custPersistToggle` (the `.cust-persist-toggle` label goes), and its title ends '; a failed save says so and shows the stored rule', with this at its end:

```js
  await failWrites(page);
  await page.click('#custPersistToggle');
  await page.waitForFunction((text) => document.getElementById('extraAgeStatus').textContent === text, NOT_SAVED);
  assert.deepEqual([await page.isChecked('#custPersistToggle'), await maxAgeDays()], [true, 1], 'the switch shows the stored rule, which is unchanged');
```

  - `import.spec.js`:
    - custom-pattern-preview part 2: `#nav-settings`, `#settingsParts a[data-part="extra-rules"]`, `#extraAddName`, then the same steps; the `#custRuleCount` wait goes.
    - Its part 3 clicks `#extraAddName` again before the `PHPSESSID` fill, because part 2's add closed the form.
    - import-preview (fullpage) loses the `#nav-sites` click before its chip check (Task 2's). The imported pattern's chip is read in Settings > Extra rules, where the page already is after the import; the chips leave Sites in this task.
  - `settings.spec.js`: settings-consistency step 4 opens Settings (`#nav-settings`, `#extraAddName`), reads `#extraNamesStatus` for `NOT_SAVED` (was `#custRulesError`), and its `#custRuleCount` assertion becomes `assert.equal(await full.locator('.cust-pattern-chip').count(), nearQuota.blockedPatterns.length)`. settings-rules adds its pattern in Settings (`#nav-settings`, `#extraAddName`, then the same fill and Add), then opens `#nav-sites` for the chip.
  - New in `fullpage.spec.js`:

```js
test('extra-rules-presets: a named preset shows its reason, previews before it is added, and a second click removes it', { timeout: 60000 }, async (t) => {
  t.after(() => removeSync('customRules'));
  await removeSync('customRules');
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/extra-rules');
  const ga = page.locator('#custPresets .preset[data-pattern="_ga*"]');
  assert.deepEqual([await ga.locator('.preset-label').textContent(), await ga.locator('code').textContent(), await ga.locator('.preset-why').textContent(), await ga.getAttribute('aria-pressed')],
    ['Google Analytics', '_ga*', 'Tracks sessions, page views, and events on sites using GA4', 'false']);
  await ga.click();
  await page.locator('#custPatternPreview').getByRole('button', { name: 'Add pattern' }).click();
  await until('_ga* is stored', async () => (await readSync('customRules'))?.blockedPatterns?.includes('_ga*'));
  await page.waitForFunction(() => document.querySelector('#custPresets .preset[data-pattern="_ga*"]').getAttribute('aria-pressed') === 'true');
  assert.equal(await page.textContent('#extraNamesStatus'), 'Saved');
  await ga.click();
  await until('_ga* is removed', async () => !(await readSync('customRules')).blockedPatterns.includes('_ga*'));
});
```

- [ ] **Step 2: Run them**

Run: `node --test --test-concurrency=1 test/e2e/fullpage.spec.js --test-name-pattern="extra-rules|fullpage-rules"`
Expected: FAIL (`#part-extra-rules` has no `#custPresets`).

- [ ] **Step 3: Implement**
  - `rules.js`: `customRules`, `noRules`, `loadCustomRules` and `editRules` move here as `FullPageRules`.
  - `extra-rules.js`: moves `PATTERN_PRESETS` (unchanged), `renderPresets` (built with `make`, no `innerHTML`), `renderCustomPatterns`, `withoutPattern`, `showPatternPanel`, `panelButtons`, `MATCH_CLASSES`, `matchesOf`, `askPattern`, `previewPattern`, `addPattern`, `PATTERN_HINT`, `FLOOR_FULL`, the pattern input handlers and the persist handlers, over `FullPageRules`; `showSaved(#extraNamesStatus | #extraAgeStatus, saved)` after each edit (a full floor shows `FLOOR_FULL` in `#custPatternError` as today). `#extraAddName` shows the form and focuses the input; Escape in the input or a successful add hides it. Escape also drops an open question or preview, as an edit of the input does: the panel sits outside the form, where a preset's preview shows too. Renders on `FullPageRules.onChange`.
  - `fullpage.js`: delete what moved; the remaining Customize code (paused list, per-site rules, `#custRuleCount`, Forget) reads `FullPageRules.current()`, edits with `FullPageRules.edit` (showing `NOT_SAVED` in `#custRulesError` when it resolves false) and redraws on `FullPageRules.onChange`; `#custRuleCount` keeps its text, `` `${n} rule${n === 1 ? '' : 's'} active` ``, with `n = FullPageRules.count()`. Remove the Block Persistent Cookies and Block by Cookie Name sections from `#customizePanel` and their CSS. Add `rules.js` after `frame.js` and `extra-rules.js` after `settings.js`.

- [ ] **Step 4: Run the tests**

Run (one at a time): `npm test`; `test/e2e/fullpage.spec.js`; `test/e2e/import.spec.js`; `test/e2e/settings.spec.js`.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add fullpage/rules.js fullpage/extra-rules.js fullpage/fullpage.html fullpage/fullpage.js fullpage/settings.css fullpage/fullpage.css test/e2e/fullpage.spec.js test/e2e/import.spec.js test/e2e/settings.spec.js
git commit -m "feat(settings): Extra rules: the age rule and cookie names, with presets, preview and the sign-in question"
```

---

### Task 11: Settings: Backup and History, in dialogs

**Files:**
- Create: `fullpage/backup.js`, `test/lint-fullpage.test.js`
- Modify: `utils/settings-file-ui.js`, `fullpage/fullpage.html`, `fullpage/fullpage.js`, `fullpage/settings.css`, `test/settings-file-ui.test.js`, `test/e2e/fullpage.spec.js`, `test/e2e/import.spec.js`

**Interfaces:**
- Consumes: `CookieJarSettingsFileUI.wireImport`; `CookieJarSettings.forFile`; `CookieJarSettingsFile.build`; `CookieJarAsk.ask`; `showSaved`, `download`.
- Produces:
  - `wireImport` with a preview that is a `<dialog>`: it opens with `showModal()` when it draws, `close()` closes it, and a `close` event (Escape) drops the pending file. A preview that is not a dialog uses `hidden` as today.
  - `#part-backup`: rows Export 'Export settings' ('Saves a .json file. Statistics are not included.', `#fpExportSettings` 'Export'), Import 'Import settings' ('Shows what would change first. Nothing changes until you choose Import.', `#fpImportSettings` 'Choose a file…', `#fpImportError`), Reset 'Reset preferences to their defaults' ('Paused sites, per-site rules, blocked patterns and the age rule are kept.', `button#fpReset` 'Reset…', `span.saved#fpResetSaved`). `dialog#fpImportPreview.fp-ask` > `.fp-settings-modal` holding today's preview content (ids kept).
  - `#part-history`: "Forget Cookie Jar's history", today's description ('Cookie Jar keeps statistics, diagnostics for reports, automatic pauses and the banners it answered on this device. Chrome's "Clear browsing data" does not remove them.'), `button#fpForget.pill.warn` 'Forget…', `p#fpForgetStatus[role=status]`.

- [ ] **Step 1: Write the failing tests**
  - `test/settings-file-ui.test.js`: `page({ dialog: true })` builds the preview with `make('dialog', { id })`, and the stub `Element` of a `dialog` has `open` and `modal` (both false at first), `showModal()` (sets both true), and `close()` (sets both false, then `return this.fire('close')`, as a dialog closed by Escape does). The other elements, and `page()` without `dialog`, stay as they are. Then, with the helpers `page()` returns (`byId`, `choose`, `sets`):

```js
test('a <dialog> preview opens as a modal; closing it (Escape) drops the file, so Import imports nothing, and the next file shows again', async () => {
  const p = page({ dialog: true });
  const file = JSON.stringify({ version: 1, preferences: { mode: 'advanced' } });
  await p.choose(file);
  assert.deepEqual([p.byId.preview.open, p.byId.preview.modal], [true, true]);
  await p.byId.preview.close();
  assert.equal(p.byId.preview.open, false);
  await p.byId.confirm.click();
  assert.deepEqual(p.sets(), [], 'nothing imported');
  await p.choose(file);
  assert.equal(p.byId.preview.open, true);
});
```
  - `test/lint-fullpage.test.js`:

```js
// The full page's scripts (spec anti-goals 2.4, 2.5): no browser pop-up, no thousands
// separators, no markup from strings in the section scripts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers/load.js';
const files = (dir) => fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.js')).map((f) => `${dir}/${f}`);
const pages = [...files('fullpage'), 'utils/stats-view.js', 'utils/sites-model.js', 'utils/kinds.js', 'utils/route.js'].filter((f) => fs.existsSync(path.join(ROOT, f)));
test('no confirm(), alert(), toLocaleString() or Intl.NumberFormat in the full page', () => {
  for (const file of pages) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const banned of [/\bconfirm\s*\(/, /\balert\s*\(/, /\.toLocaleString\s*\(/, /Intl\.NumberFormat/]) assert.doesNotMatch(text, banned, file);
  }
});
test('no innerHTML in the section scripts', () => {
  for (const file of pages.filter((f) => f !== 'fullpage/fullpage.js')) assert.doesNotMatch(fs.readFileSync(path.join(ROOT, file), 'utf8'), /\.innerHTML\b/, file);
});
```

  - e2e: in `fullpage.spec.js` and `import.spec.js`, a preview shows when `(el.tagName === 'DIALOG' ? el.open : !el.hidden)` is true for its element (Options' preview stays a `div` until Task 16). The check is written inline in the page functions that test a preview: `importOn`'s wait (`fullpage.spec.js:184`), `choose`'s wait (`import.spec.js:92`) and import-size's 'no preview' (`import.spec.js:241`, negated). They run in the page, where a helper defined in the spec does not exist. The "preview stays" check (`fullpage.spec.js:686`) already uses `isVisible()`, which reads both, and is unchanged. fullpage-export opens `#settings/backup`. forget-history: `openRules` first (the rows show), then `#nav-settings`, the rendered-while-empty check on `#fpForgetStatus`, `await page.click('#fpForget')`, then `#askText` equals today's question ("Forget Cookie Jar's history? Its statistics, diagnostics, automatic pauses and answered-banner records are cleared. Your paused sites, your rules and the sites where you answer banners yourself are kept."), buttons `['Forget', 'Cancel']`; then Escape first: once `#askSheet` has closed, `await sleep(300)`, and `readLocal('stats')` still has `today.bySite['forgot.test']`, `readLocal('autoPauses')` still has `forgot.test` and `#fpForgetStatus` is still '' ('Escape forgets nothing'); then `#fpForget` again, click 'Forget', `#fpForgetStatus` the same result text as today, then `#nav-sites` and the rows' checks as today. New in `fullpage.spec.js`, taking over options-reset:

```js
test('settings-reset: Reset asks in a dialog what it keeps, and keeps it', { timeout: 60000 }, async (t) => {
  t.after(() => Promise.all([resetPrefs(), removeSync('customRules'), resume(['kept.example'])]));
  const defaults = await defaultPrefs();
  const customRules = { domains: [{ domain: 'kept.example', overrides: { tracking: true } }], maxAgeDays: 30, blockedPatterns: ['_ga*'] };
  await writeSync({ preferences: { ...defaults, mode: 'advanced', simple: { ...defaults.simple, functional: false } }, customRules });
  await pause(['kept.example']);
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings/backup');
  await page.click('#fpReset');
  assert.equal(await page.textContent('#askText'), 'Reset preferences to their defaults? Paused sites, per-site rules, blocked patterns and the age rule are kept.');
  assert.deepEqual(await page.locator('#askButtons button').allTextContents(), ['Reset', 'Cancel']);
  await page.keyboard.press('Escape');
  await sleep(300);
  assert.equal((await readSync('preferences')).mode, 'advanced', 'Escape resets nothing');
  await page.click('#fpReset');
  await page.click('#askButtons button:has-text("Reset")');
  await until('the preferences are reset', async () => (await readSync('preferences')).mode === 'simple');
  assert.deepEqual(await readSync('preferences'), await ctx.sw.evaluate(() => CookiePrefs.mergePrefs(CookiePrefs.DEFAULT_PREFS)));
  assert.deepEqual(await readSync('customRules'), customRules);
  assert.ok((await pausedSites()).includes('kept.example'));
  assert.equal(await page.textContent('#fpResetSaved'), 'Saved');
});
```

(`pause` is defined at `fullpage.spec.js:816`; move it above its first use.)

- [ ] **Step 2: Run them**

Run: `node --test test/settings-file-ui.test.js test/lint-fullpage.test.js`
Expected: FAIL (the preview never calls `showModal`; `fullpage.js` holds `confirm(`).

- [ ] **Step 3: Implement** (modern-web-guidance: "dialog showModal")
  - `utils/settings-file-ui.js`: the preview box behaves as Interfaces says, told apart by `box.tagName === 'DIALOG'`: `close()` closes an open dialog (a `div` is hidden as today), `render()` opens a closed dialog with `showModal()` (a `div` is shown as today), and a dialog's `close` event, listened to once at wiring, drops the pending file (`pending = null`).
  - `backup.js`: moves the settings export (now through `download`), `IMPORT_LABEL` (now 'Choose a file…'), `flashImport` and the `wireImport` call from `fullpage.js`; `imported` re-renders Settings and calls `FullPageRules.load()`. Reset: `CookieJarAsk.ask(<the dialog text above>, [{ label: 'Reset', value: true, main: true }, { label: 'Cancel', value: false }])`, then `CookieJarSettings.write('sync', 'preferences', () => CookiePrefs.mergePrefs(CookiePrefs.DEFAULT_PREFS))` and `showSaved(#fpResetSaved, ok)`. Forget: moves `HISTORY_FORGOTTEN` and the handler from `fullpage.js`, asking `CookieJarAsk.ask(<today's question>, [{ label: 'Forget', value: true, main: true }, { label: 'Cancel', value: false }])` instead of `confirm()`; the result goes to `#fpForgetStatus`.
  - Remove the history section (`#custForget`, `#custForgetStatus`) from `#customizePanel`. Add `backup.js` after `extra-rules.js`.

- [ ] **Step 4: Run the tests**

Run (one at a time): `npm test`; `test/e2e/fullpage.spec.js`; `test/e2e/import.spec.js`.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add fullpage/backup.js utils/settings-file-ui.js fullpage/fullpage.html fullpage/fullpage.js fullpage/settings.css test/settings-file-ui.test.js test/lint-fullpage.test.js test/e2e/fullpage.spec.js test/e2e/import.spec.js
git commit -m "feat(settings): Backup and History: import, reset and forget in dialogs"
```

---

### Task 12: The Sites row model

**Files:**
- Create: `utils/sites-model.js`
- Test: `test/sites-model.test.js`

**Interfaces:**
- Consumes: `CookieJarStatus.clock(until, now)`.
- Produces (global `CookieJarSitesModel`):
  - `KINDS = ['tracking', 'advertising', 'analytics', 'functional']`, `LABELS = { tracking: 'Tracking', advertising: 'Ads', analytics: 'Analytics', functional: 'Functional' }`
  - `rows(pauses, domains, { here, now }) → Row[]`: `pauses` GET_PAUSES detail's `sites`; `domains` `customRules.domains`; `Row = { site, here, paused, bannersOff, rules: overrides | null, waits, names: string[] | null, lines: [{ key, lead: string | null, text, marks: string[], actions: string[] }], tags: [{ kind, text, choice: 'allow' | 'block' }] }`
  - `until(t, now) → string`; `counts(rows) → { all, paused, rules, banners }`; `query(text) → string`; `filter(rows, { tab: 'all' | 'paused' | 'rules' | 'banners', query }) → Row[]`

Copy. Lines in this order: you 'Paused by you. Cookie Jar does nothing here until you resume.' (mark 'not synced' when `synced === false`); each automatic pause: standDown `Paused automatically until ${until}: ${why}.` (no until: `Paused automatically: ${why}.`), banners `Banner handling off automatically until ${until}: ${why}.` (no until: `Banner handling off automatically: ${why}.`), mark 'breaks repeatedly' when `repeat`; names `Cookie names kept for a report: ${names.join(', ') || 'none'}` (action copy-report) when `names` is an array; holds: signin `Signing in: Cookie Jar stays out of the way until ${until}.`, live `In a call or full screen: Cookie Jar stays out of the way until ${until}.` or, with no until, 'In a call or full screen: Cookie Jar stays out of the way until it ends.'; banners 'Banners left to you on this site.' (action turn-back-on; mark 'not synced' when `bannersSynced === false`); rules 'Every kind: as on every site.' with no tag, 'Other kinds: as on every site.' with some, '' with all four (actions edit-rules, remove); waits 'The rules wait while the site is paused.' when the site has rules and `you` or a standDown pause. `why`: 'auto-reloads' 'it kept reloading right after Cookie Jar acted', 'auto-redirect-loop' 'it kept redirecting right after Cookie Jar acted', 'auto-banner-loop' 'its banner kept coming back', 'auto-page-covered' 'the page looked covered after its banner was answered', 'auto-page-locked' 'the page could not scroll after its banner was answered', any other 'it broke while Cookie Jar was on'. Action resume goes on the first pause line only. Tags: `${LABELS[kind]} allowed` (allow) for `true`, `${LABELS[kind]} deleted` (block) for `false`, in `KINDS` order. A line's `lead` is the start of its `text` that the row draws bold (the mockup's `.why b`, `.superpowers/brainstorm/1657-1797762328/content/sites.html:164-173`), or null: you 'Paused by you', standDown 'Paused automatically', banners (automatic) 'Banner handling off automatically', signin 'Signing in', live 'In a call or full screen', banners 'Banners left to you'; names, rules and waits have none.

- [ ] **Step 1: Write the failing test** `test/sites-model.test.js`

```js
const { CookieJarSitesModel: M } = loadScripts(['utils/status-copy.js', 'utils/sites-model.js'], {}, ['CookieJarSitesModel']);
const plain = (v) => JSON.parse(JSON.stringify(v));
const at = (d, h, m = 0) => new Date(2026, 11, d, h, m).getTime();
const NOW = at(20, 10);
const entry = (site, over) => ({ site, you: false, synced: true, bannersOff: false, bannersSynced: true, auto: [], holds: [], ...over });
const PAUSES = [
  entry('again.test', { auto: [{ kind: 'banners', reason: 'auto-banner-loop', until: null, repeat: true }], names: ['<b>x</b>', '_fbp'] }),
  entry('auto.test', { auto: [{ kind: 'standDown', reason: 'auto-reloads', until: at(27, 9), repeat: false }] }),
  entry('hold.test', { holds: [{ kind: 'signin', until: at(20, 10, 40) }] }),
  entry('mine.test', { you: true, synced: false }),
  entry('off.test', { bannersOff: true }),
];
const DOMAINS = [{ domain: 'mine.test', overrides: { analytics: true, functional: false } }, { domain: 'rules.test', overrides: {} }];
const lines = (row) => row.lines.map(({ key, text, marks, actions }) => [key, text, marks, actions]);

test('rows: one row per site, the tab you came from first, then by name, each saying what applies with its buttons', () => {
  const rows = plain(M.rows(PAUSES, DOMAINS, { here: 'off.test', now: NOW }));
  assert.deepEqual(rows.map((r) => [r.site, r.here]), [['off.test', true], ['again.test', false], ['auto.test', false], ['hold.test', false], ['mine.test', false], ['rules.test', false]]);
  const by = Object.fromEntries(rows.map((r) => [r.site, r]));
  assert.deepEqual(lines(by['mine.test']), [
    ['you', 'Paused by you. Cookie Jar does nothing here until you resume.', ['not synced'], ['resume']],
    ['rules', 'Other kinds: as on every site.', [], ['edit-rules', 'remove']],
    ['waits', 'The rules wait while the site is paused.', [], []]]);
  assert.deepEqual(by['mine.test'].tags, [{ kind: 'analytics', text: 'Analytics allowed', choice: 'allow' }, { kind: 'functional', text: 'Functional deleted', choice: 'block' }]);
  assert.deepEqual(lines(by['auto.test']), [['auto-standDown', 'Paused automatically until 27 Dec: it kept reloading right after Cookie Jar acted.', [], ['resume']]]);
  assert.deepEqual(lines(by['again.test']), [
    ['auto-banners', 'Banner handling off automatically: its banner kept coming back.', ['breaks repeatedly'], ['resume']],
    ['names', 'Cookie names kept for a report: <b>x</b>, _fbp', [], ['copy-report']]]);
  assert.deepEqual(lines(by['hold.test']), [['hold-signin', 'Signing in: Cookie Jar stays out of the way until 10:40.', [], []]]);
  assert.deepEqual(lines(by['off.test']), [['banners', 'Banners left to you on this site.', [], ['turn-back-on']]]);
  assert.deepEqual(lines(by['rules.test']), [['rules', 'Every kind: as on every site.', [], ['edit-rules', 'remove']]]);
  assert.deepEqual(plain(M.counts(rows)), { all: 6, paused: 4, rules: 2, banners: 1 });
  // The bold start of each line (the mockup's .why b): the state's name, or none.
  assert.deepEqual(rows.flatMap((r) => r.lines.map((l) => [l.key, l.lead])), [['banners', 'Banners left to you'],
    ['auto-banners', 'Banner handling off automatically'], ['names', null], ['auto-standDown', 'Paused automatically'],
    ['hold-signin', 'Signing in'], ['you', 'Paused by you'], ['rules', null], ['waits', null], ['rules', null]]);
  assert.ok(rows.every((r) => r.lines.every((l) => l.lead === null || l.text.startsWith(l.lead))), 'a lead is the start of its text');
});

test('rows: one Resume per row; a call with no end; all four kinds set', () => {
  const [both] = plain(M.rows([entry('both.test', { you: true, auto: [{ kind: 'standDown', reason: 'auto-redirect-loop', until: null, repeat: false }] })], [], { here: null, now: NOW }));
  assert.deepEqual(both.lines.map((l) => l.actions), [['resume'], []]);
  const [call] = plain(M.rows([entry('call.test', { holds: [{ kind: 'live', until: null }] })], [], { here: null, now: NOW }));
  assert.deepEqual([call.lines[0].lead, call.lines[0].text], ['In a call or full screen', 'In a call or full screen: Cookie Jar stays out of the way until it ends.']);
  const [all] = plain(M.rows([], [{ domain: 'all.test', overrides: { tracking: false, advertising: false, analytics: true, functional: true } }], { here: null, now: NOW }));
  assert.equal(all.lines[0].text, '');
  assert.equal(all.tags.length, 4);
  assert.equal(plain(M.rows([], [], { here: 'none.test', now: NOW })).length, 0, 'the tab you came from shows only when it is in the list');
});

test('until: the time on the same day, else the date', () => {
  assert.deepEqual([M.until(at(20, 10, 40), NOW), M.until(at(27, 9), NOW)], ['10:40', '27 Dec']);
});

// Review Focus 2.
test('filter: capitals, spaces and a pasted address find the site; the tabs filter what Find leaves', () => {
  const rows = M.rows([entry('zara.com', { you: true }), entry('zalando.de', { bannersOff: true })], [], { here: null, now: NOW });
  for (const typed of ['  Zara.COM ', 'https://www.zara.com/es/', 'zar']) assert.deepEqual(M.filter(rows, { tab: 'all', query: typed }).map((r) => r.site), ['zara.com'], typed);
  assert.deepEqual([M.query('  Zara.COM '), M.query('https://www.zara.com/es/')], ['zara.com', 'zara.com']);
  assert.deepEqual(M.filter(rows, { tab: 'banners', query: 'za' }).map((r) => r.site), ['zalando.de']);
  assert.deepEqual(plain(M.counts(M.filter(rows, { tab: 'all', query: 'zara' }))), { all: 1, paused: 1, rules: 0, banners: 0 });
});
```

- [ ] **Step 2: Run it**

Run: `node --test test/sites-model.test.js`
Expected: FAIL (ENOENT for `utils/sites-model.js`).

- [ ] **Step 3: Implement `CookieJarSitesModel` in `utils/sites-model.js`**

Rows are the union of the entries' sites and the rules' domains, sorted by code unit (`a < b`, as the worker sorts), the `here` site first. `paused` = `you || auto.length > 0 || holds.length > 0`. `until`: `CookieJarStatus.clock(t, now)` on `now`'s local day, else `new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })`. `query`: trims, lower-cases, drops a leading `scheme://` and `www.`, and cuts at the first `/`, `?`, `#` or `:`. `filter`: rows whose site includes the query, then the tab (paused, `rules !== null`, `bannersOff`).

- [ ] **Step 4: Run it**

Run: `node --test test/sites-model.test.js` then `npm test`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add utils/sites-model.js test/sites-model.test.js
git commit -m "feat(sites): the Sites row model from the paused sites and the per-site rules"
```

---

### Task 13: Sites

**Files:**
- Create: `fullpage/sites.js`, `fullpage/sites.css`
- Modify: `fullpage/fullpage.html`, `fullpage/fullpage.js`, `fullpage/fullpage.css`, `fullpage/rules.js`, `test/e2e/fullpage.spec.js`, `test/e2e/settings.spec.js`, `test/e2e/frame.spec.js`

**Interfaces:**
- Consumes: `CookieJarSitesModel.*` (Task 12); `FullPageRules.current`, `edit`, `onChange` (Task 10); `FullPageFrame.on`, `here`, `onHere` (Task 2); `showSaved`, `redrawKeepingFocus`; `CookieJarReport.buildText`.
- Produces:
  - `FullPageSites.render() → Promise<void>` (GET_PAUSES `{incognito: false, detail: true}` with a read token; draws nothing when `[date, rows, query, tab, open]` is unchanged).
  - Markup in `#card-sites`: tools `div.find` > `input#sitesFind[type=search]` (placeholder and `aria-label` 'Find a site'), `button#sitesAdd` '+ Add a site', `div#sitesAddForm` (hidden) > `input#sitesAddInput` (`aria-label` 'Site name', placeholder 'example.com'), `button#sitesAddConfirm` 'Add', `button#sitesAddCancel` 'Cancel', `p#sitesAddError[role=alert]`; `div#sitesTabs` buttons `[data-tab]` 'All', 'Paused', 'With rules', 'Banners left to you', each followed by ' ' and `span.n` (`aria-pressed`); `p#sitesError[role=alert]`; in `.card-scroll`, `ul#sitesList` of `li.site-row[data-site]` (`.here` for the tab you came from) > `div.site-name` (`span.site` with `title`, and `small` 'the tab you came from' when here), `div.site-why` of `p.why[data-key]` > `span.text` (the line's `lead`, when it has one, in `span.lead` at its start, then the rest of its `text`) + `span.tag.mark`*; the rules line (`data-key="rules"`) holds its `span.tag.allow|.block` first, then its `span.text` on a line of its own, as `.superpowers/brainstorm/1657-1797762328/content/sites.html:176` has the tags, a `<br>`, then the words; `div.site-buttons` of `button.pill[data-site][data-action]` ('Resume', which is also `.main` as in `sites.html:165`, 'Copy report', 'Turn back on', 'Edit rules' or 'Done', 'Remove'), and when open `div.site-edit` of `div.kind-choice[data-kind]` > `span.kind` (`LABELS`) + `button[data-site][data-action="<kind>:inherit|allow|delete"][aria-pressed]` 'As everywhere', 'Allow', 'Delete' + `span.saved[role=status]`; `div#sitesEmpty` 'No sites yet' (Fredoka One 24px #6B4A2E) and 'Sites you pause, sites Cookie Jar steps back on, and sites with their own rules show here. Pause a site from the popup, or add one here.'; `p#sitesNoMatch` 'No sites match.'

- [ ] **Step 1: Write the failing tests** in `fullpage.spec.js` and `settings.spec.js`
  - `openRules(t)` becomes `openSites(t)` in both files (each has its own; `settings.spec.js:62-67` still waits for `#custRuleCount`, which this task deletes): open `fullpage/fullpage.html#sites`, wait until `#sitesTabs [data-tab="all"] .n` holds digits. Every caller uses it. In `fullpage.spec.js`, `pausedRow(page, site)` becomes `page.locator(\`#sitesList > li[data-site="${site}"]\`)`.
  - paused-list (first) becomes `sites-list`: same seed; `const why = (row) => row.locator('.why .text').allTextContents()`; `const end = await page.evaluate((u) => CookieJarSitesModel.until(u, Date.now()), until)`; then:

```js
  assert.deepEqual(await why(mine), ['Paused by you. Cookie Jar does nothing here until you resume.', 'Every kind: as on every site.', 'The rules wait while the site is paused.']);
  assert.deepEqual(await why(auto), [`Paused automatically until ${end}: it kept reloading right after Cookie Jar acted.`]);
  assert.deepEqual(await why(again), ['Banner handling off automatically: its banner kept coming back.', 'Cookie names kept for a report: <b>x</b>, _fbp']);
  assert.equal(await again.locator('.mark').textContent(), 'breaks repeatedly');
  assert.equal(await again.locator('.why[data-key="names"] .text').evaluate((el) => el.childElementCount), 0, 'a stored name shows as text');
  assert.equal(await mine.locator('.why[data-key="you"] .lead').textContent(), 'Paused by you');
  assert.deepEqual(await mine.locator('.site-buttons button').allTextContents(), ['Resume', 'Edit rules', 'Remove']);
  assert.deepEqual(await again.locator('.site-buttons button').allTextContents(), ['Resume', 'Copy report']);
  assert.deepEqual(await page.locator('#sitesTabs button').allTextContents(), ['All 3', 'Paused 3', 'With rules 1', 'Banners left to you 0']);
  await mine.getByRole('button', { name: 'Resume' }).click();
  await page.waitForFunction(() => document.querySelectorAll('#sitesList > li[data-site="mine.test"] .why').length === 1, 'the rules stay; the pause and the wait go');
  await auto.getByRole('button', { name: 'Resume' }).click();
  await auto.waitFor({ state: 'detached' });
```

then the two storage checks and the two `trackerGoes` as today. The wait for `.cust-domain-paused` to go (`fullpage.spec.js:878`) goes: the wait for one `.why` above covers it.
  - paused-list (second) becomes `sites-focus`:
    - `rule` is `pausedRow(page, 'focus-c.test')` (was `.cust-domain-item`, `fullpage.spec.js:890`);
    - for a button, `focused()` returns `[el.closest('.site-row')?.querySelector('.site')?.textContent, el.textContent]` (was `.cust-paused-item, .cust-domain-item` and `.cust-domain-name`, `:896`);
    - `renderPaused()` → `FullPageSites.render()`;
    - the rule's focus step focuses `rule.getByRole('button', { name: 'Remove' })`, waits for `rule.locator('.why[data-key="waits"]')` once focus-c.test is paused (was `.cust-domain-paused`, `:917`), and expects `['focus-c.test', 'Remove']`;
    - the last step waits for `document.activeElement?.id === 'heading-sites'`.
  - fullpage-rules (domains):
    - its message is `#sitesAddError` (was `#custDomainError`), and it clicks `#sitesAdd` first;
    - 'co.uk' goes in `#sitesAddInput` with a click on `#sitesAddConfirm` and shows 'Enter a site like example.com';
    - 'no rule shows' counts `#sitesList > li` (was `.cust-domain-item`, `:431`);
    - the typed URL is added with Enter in `#sitesAddInput` (was `#custDomainInput`, `:434`);
    - its last check waits for `#sitesList > li[data-site="example.com"]`, then reads the rows' `data-site` as `['example.com']` (was `.cust-domain-name`, `:438`).
  - fullpage-rules (stored rule): the row of `<b>x</b>.com` shows the tag text `'Tracking deleted'` with no `b` element, and its Edit rules 'Allow' on Ads writes `advertising: true`.
  - fullpage-import:
    - its first check waits for `#sitesList > li[data-site="old.example"]`, then reads the rows' `data-site` as `['old.example']` (was `.cust-domain-name`, `:718`);
    - after the import it clicks `#nav-sites`, waits for `[data-site="b.example"]` and reads `['a.example', 'b.example']`, then clicks 'Remove' on b.example.
    - (import-preview (fullpage) already reads its chip in Settings > Extra rules, since Task 10.)
  - `settings.spec.js` settings-rules:
    - its waits are `#sitesList > li[data-site="first.example"]` and then `[data-site="second.example"]` (was `.cust-domain-name`, `:168`, `:172`);
    - its `#custRuleCount` check (`:173`) becomes `assert.equal(await page.textContent('#sitesTabs [data-tab="rules"]'), 'With rules 2')`;
    - its chip click becomes Edit rules, then 'Allow' for Analytics (`button[data-action="analytics:allow"]`) in the first.example row.
    - settings-consistency's chips-count check stays.
  - New:

```js
test('sites-add-and-edit: + Add a site stores it and opens its rules; each choice saves at once; Done closes; Remove takes the rule away', { timeout: 60000 }, async (t) => {
  t.after(() => removeSync('customRules'));
  await removeSync('customRules');
  const page = await openSites(t);
  await page.click('#sitesAdd');
  await page.fill('#sitesAddInput', 'https://www.Example.com/path');
  await page.click('#sitesAddConfirm');
  await until('the site is stored', async () => (await readSync('customRules'))?.domains?.length === 1);
  assert.deepEqual((await readSync('customRules')).domains, [{ domain: 'example.com', overrides: {} }]);
  const row = page.locator('#sitesList > li[data-site="example.com"]');
  const choice = (kind, c) => row.locator(`.kind-choice[data-kind="${kind}"] button[data-action="${kind}:${c}"]`);
  assert.equal(await choice('analytics', 'inherit').getAttribute('aria-pressed'), 'true');
  await choice('analytics', 'allow').click();
  await until('analytics is allowed', async () => (await readSync('customRules')).domains[0].overrides.analytics === true);
  assert.equal(await row.locator('.kind-choice[data-kind="analytics"] .saved').textContent(), 'Saved');
  await choice('functional', 'delete').click();
  await choice('analytics', 'inherit').click();
  await until('only functional is set', async () => JSON.stringify((await readSync('customRules')).domains[0].overrides) === '{"functional":false}');
  assert.deepEqual(await row.locator('.tag.block').allTextContents(), ['Functional deleted']);
  await row.getByRole('button', { name: 'Done' }).click();
  assert.equal(await row.locator('.site-edit').count(), 0);
  await row.getByRole('button', { name: 'Remove' }).click();
  await until('the rule is gone', async () => (await readSync('customRules')).domains.length === 0);
});

test('sites-edit-not-saved: a choice that cannot be stored says so beside it and goes back', { timeout: 60000 }, async (t) => {
  t.after(() => removeSync('customRules'));
  await writeSync({ customRules: { domains: [{ domain: 'nosave.example', overrides: {} }], maxAgeDays: null, blockedPatterns: [] } });
  const page = await openSites(t);
  const row = page.locator('#sitesList > li[data-site="nosave.example"]');
  await row.getByRole('button', { name: 'Edit rules' }).click();
  await failWrites(page);
  await row.locator('button[data-action="analytics:allow"]').click();
  await page.waitForFunction((text) => document.querySelector('#sitesList > li[data-site="nosave.example"] .kind-choice[data-kind="analytics"] .saved').textContent === text, NOT_SAVED);
  assert.deepEqual(await row.locator('.kind-choice[data-kind="analytics"] button[aria-pressed="true"]').allTextContents(), ['As everywhere']);
});

test('sites-find-and-tabs: with 40 paused sites and one with rules, the list scrolls inside the card while Find and the tabs stay put, a tab narrows the list, Find filters, and the tab counts narrow', { timeout: 90000 }, async (t) => {
  const sites = Array.from({ length: 40 }, (_, i) => `site-${i}.test`);
  t.after(() => Promise.all([resume(sites), removeSync('customRules')]));
  await pause(sites);
  await writeSync({ customRules: { domains: [{ domain: 'rules-only.test', overrides: {} }], maxAgeDays: null, blockedPatterns: [] } });
  const page = await openSites(t);
  await page.setViewportSize({ width: 1280, height: 650 });
  await page.waitForFunction(() => document.querySelectorAll('#sitesList > li').length === 41);
  const tops = () => page.evaluate(() => ['sitesFind', 'sitesTabs'].map((id) => document.getElementById(id).getBoundingClientRect().top));
  const before = await tops();
  assert.equal(await page.locator('#card-sites .card-scroll').evaluate((el) => el.scrollHeight > el.clientHeight), true);
  await page.locator('#card-sites .card-scroll').evaluate((el) => { el.scrollTop = el.scrollHeight; });
  assert.deepEqual(await tops(), before, 'Find and the tabs stay put');
  await page.click('#sitesTabs [data-tab="rules"]');
  await page.waitForFunction(() => document.querySelectorAll('#sitesList > li').length === 1);
  assert.deepEqual([await page.getAttribute('#sitesList > li', 'data-site'), await page.getAttribute('#sitesTabs [data-tab="rules"]', 'aria-pressed')], ['rules-only.test', 'true']);
  await page.click('#sitesTabs [data-tab="paused"]');
  await page.waitForFunction(() => document.querySelectorAll('#sitesList > li').length === 40);
  assert.equal(await page.locator('#sitesList > li[data-site="rules-only.test"]').count(), 0);
  await page.click('#sitesTabs [data-tab="all"]');
  await page.fill('#sitesFind', 'site-1');
  await page.waitForFunction(() => document.querySelectorAll('#sitesList > li').length === 11);
  assert.deepEqual(await page.locator('#sitesTabs button').allTextContents(), ['All 11', 'Paused 11', 'With rules 0', 'Banners left to you 0']);
  await page.fill('#sitesFind', 'nothing-here');
  assert.equal(await page.textContent('#sitesNoMatch'), 'No sites match.');
  assert.equal(await page.locator('#sitesEmpty').isVisible(), false);
});

test('sites-here: opened from a tab whose site is in the list, its row comes first, outlined, with "the tab you came from"', { timeout: 90000 }, async (t) => {
  t.after(() => resume(['zz-here.test', 'aa-other.test']));
  await pause(['aa-other.test']);
  const { tabId } = await openWebPage(t, 'zz-here.test');
  await asPopup({ type: 'PAUSE_SITE', tabId });
  const page = await openFullPageFrom(t, tabId, '');
  await page.click('#nav-sites');
  await page.waitForFunction(() => document.querySelector('#sitesList > li')?.dataset.site === 'zz-here.test');
  const first = page.locator('#sitesList > li').first();
  assert.deepEqual([await first.evaluate((li) => li.classList.contains('here')), await first.locator('small').textContent()], [true, 'the tab you came from']);
});

test('sites-empty: with no site, "No sites yet" and what shows here', { timeout: 60000 }, async (t) => {
  const page = await openSites(t);
  await page.waitForFunction(() => !document.getElementById('sitesEmpty').hidden);
  assert.match((await page.textContent('#sitesEmpty')).trim(), /^No sites yet/);
});
```

(Move `pause`, `openWebPage` and `asPopup` above their first use. sites-empty runs where no earlier test left a site; its `t.after`s resume them.)
  - `test/e2e/frame.spec.js` (Review Focus 4):

```js
const LONG = `${'s'.repeat(63 - '.test'.length)}.test`;
test('long-site-name: a 63-character site is cut with an ellipsis in Back, By website and Sites, and nothing reaches past its box', { timeout: 90000 }, async (t) => {
  const site = await ctx.context.newPage();
  t.after(() => site.close());
  await site.goto(server.url(LONG, '/plain.html'));
  const tabId = await tabIdOf(ctx.sw, site);
  t.after(() => ctx.sw.evaluate((s) => CJMessages.handle({ type: 'RESUME_SITE', site: s, incognito: false }, { url: chrome.runtime.getURL('popup/popup.html') }), LONG));
  await ctx.sw.evaluate((id) => CJMessages.handle({ type: 'PAUSE_SITE', tabId: id }, { url: chrome.runtime.getURL('popup/popup.html') }), tabId);
  await ctx.sw.evaluate((s) => chrome.storage.local.set({ stats: CookieJarStats.addAll(CookieJarStats.empty(Date.now()), [{ category: 'tracking', site: s }], Date.now()) }), LONG);
  const page = await openFull(t, `?from=${tabId}`);
  await page.setViewportSize({ width: 1280, height: 650 });
  await page.waitForFunction((s) => document.querySelector('#btnBack .back-text').textContent === `Back to ${s}`, LONG);
  const cut = (selector, within) => page.evaluate(([sel, box]) => {
    const el = document.querySelector(sel);
    return { cut: el.scrollWidth > el.clientWidth, inside: el.getBoundingClientRect().right <= document.querySelector(box).getBoundingClientRect().right + 0.5 };
  }, [selector, within]);
  assert.deepEqual(await cut('#btnBack .back-text', '#side'), { cut: true, inside: true });
  await page.click('#nav-statistics');
  await page.waitForFunction((s) => document.querySelector('#statsRank li:not(.sk) .nm')?.textContent === s, LONG);
  assert.deepEqual(await cut('#statsRank li:not(.sk) .nm', '#statsRank li:not(.sk)'), { cut: true, inside: true });
  await page.click('#nav-sites');
  await page.waitForFunction((s) => document.querySelector(`#sitesList > li[data-site="${s}"]`), LONG);
  assert.deepEqual(await cut(`#sitesList > li[data-site="${LONG}"] .site`, `#sitesList > li[data-site="${LONG}"] .site-name`), { cut: true, inside: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
});
```

- [ ] **Step 2: Run them**

Run: `node --test --test-concurrency=1 test/e2e/fullpage.spec.js --test-name-pattern="sites-"`
Expected: FAIL (`#sitesList` not found).

- [ ] **Step 3: Implement** (modern-web-guidance: "search input filtering", "toggle button group aria-pressed")
  - `sites.css`: the look of `.superpowers/brainstorm/1657-1797762328/content/sites.html`'s rules, without their `.shot` prefix and with `url(#cjhd)` as `url(#hd)`: the tools row `.tools`; `div.find` `.find`, `.find::before` (the search icon) and `.find::after` (its 1.5 px #c4a185 hand-drawn edge, `sites.html:135-136`: the box holds them, since an input draws no `::before` or `::after`); `#sitesAdd` `.addbtn`; `#sitesTabs` `.seg` with its counts `.seg span.n`; `#sitesList` `.list` (gap 8 px; the `.card-scroll` around it scrolls, so not its `overflow: hidden`); `.site-row` `.row` with `.row:not(.here)` and its `::after`, `.site-row.here` `.row.here` and its `::after`; `.site`, `.site small`; `.why`, `.why b` (on `.why .lead`); `.tag`, `.tag.allow`, `.tag.block`; `.site-buttons` `.acts` (its `button.pill`s take `.pill` and `.pill.main` from `fullpage.css`, Task 2); `.site-edit` `.edit`; `.kind-choice` `.kind`, its `span.kind` `.kind > :first-child`, its buttons `.kind .seg span`; `#sitesEmpty` `.empty` and `.empty b`. Not in the mockups: `.site-name` and `.site` `min-width: 0`, so a long name is cut with an ellipsis inside its 210 px column (long-site-name). `#sitesFind` fills its box (`flex: 1; min-width: 0; align-self: stretch; border: 0; background: transparent; font: inherit; color: #4A3018`, its placeholder #8e725a), and focus shows on the box: its own outline is off, and `.find:focus-within::after` draws the edge in #665747, as today's inputs do on `:focus` (`fullpage.css:860`). The rules line's `span.text` is `display: block`, the mockup's `<br>`.
  - `sites.js`: moves `pausedAction` (RESUME_SITE `{site, incognito: false}`, TURN_BACK_ON `{site, incognito: false, reason: 'site-banners-off-by-you'}`; a reply without `ok` shows `NOT_SAVED` in `#sitesError`), `copyReport` (unchanged, its button then reads 'Copied'), `PAUSED_UNREAD` (in `#sitesError`), the read token and the timer at the next `until` + 1 s while Sites shows, from `fullpage.js`. It draws `CookieJarSitesModel.rows(reply.sites, FullPageRules.current().domains, { here: FullPageFrame.here(), now })`, filtered by Find (on `input`) and the pressed tab, counts from the Find filter alone, inside `redrawKeepingFocus(list, #heading-sites, …)`. Add (`#sitesAddConfirm`, or Enter in `#sitesAddInput`, as today's domain input takes it): `CookieJarSite.normaliseSiteInput`; nothing left → 'Enter a site like example.com'; a new site → `FullPageRules.edit` pushing `{ domain, overrides: {} }`, then its row opens Edit rules; a site already there → its row opens Edit rules, nothing written. A choice: `FullPageRules.edit` setting `overrides[kind]` to `true`/`false` or deleting it, then `showSaved` beside it (a failure redraws the stored choice). Remove: `FullPageRules.edit` without the domain. Follows `CookieJarStatusView.SITE_KEYS` and `['pausedSites', 'bannersOffSites']` while Sites shows, `FullPageRules.onChange` and `FullPageFrame.onHere`.
  - Delete `#customizePanel` and the rest of the Customize code from `fullpage.js` (`renderDomainList`, chips, `CHIP_CATS`, `CAT_LABELS`, `pausedNow`, `renderPaused`, `pausedRow`, `pausedReasons`, `reasonLine`, `#custRuleCount`, `#custRulesError`, the domain add handlers, the follow subscriptions) and its CSS, and `FullPageRules.count()` from `rules.js` (nothing reads it once `#custRuleCount` goes: Home counts sites with `CookieJarSitesModel.counts`); add `../utils/sites-model.js` after `kinds.js` and `sites.js` after `statistics.js`.

- [ ] **Step 4: Run the tests**

Run (one at a time): `npm test`; `test/e2e/fullpage.spec.js`; `test/e2e/import.spec.js`; `test/e2e/settings.spec.js`; `test/e2e/frame.spec.js`.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add fullpage/sites.js fullpage/sites.css fullpage/fullpage.html fullpage/fullpage.js fullpage/fullpage.css fullpage/rules.js test/e2e/fullpage.spec.js test/e2e/settings.spec.js test/e2e/frame.spec.js
git commit -m "feat(sites): one list of every site treated differently, with Find, tabs and rules edited in the row"
```

---

### Task 14: Help

**Files:**
- Create: `fullpage/help.js`, `fullpage/help.css`
- Modify: `fullpage/fullpage.html`, `fullpage/fullpage.js`, `fullpage/fullpage.css`, `test/e2e/fullpage.spec.js`, `test/e2e/popup.spec.js`

**Interfaces:**
- Consumes: `CookieClassifier.CATEGORIES`; `CookieJarKinds.byDefault` (Task 6); `FullPageFrame.on`, `route` (Task 2); `placePart` (Task 7).
- Produces:
  - `FullPageHelp.openContact() → void` (`showModal()` on `#contactDialog`).
  - Markup in `#card-help .card-scroll` (each part's `h2` has `tabindex="-1"`, for the frame's focus on an address change within Help, Task 7), in the mockup's two columns (`.superpowers/brainstorm/1657-1797762328/content/home-help.html:200-224`): `div.help-grid` > `#part-questions` (`h2` 'Questions', five `details.q.box[name="help-q"]` with `summary` and `p`) and `div.help-side` > `#part-kinds` (`h2` 'Kinds of cookie', `div.kinds` of `div.kind-card.box[data-kind]` per classifier category in `CATEGORIES` order > `h3` label, `p` the kind's line (below), `p.kind-default` 'Always kept' | 'Kept by default' | 'Deleted by default') and `#part-contact.box` (`h2` 'Get in touch', `p` 'Write to us, or report a broken site from the popup.', `button#helpContact.pill.main` 'Contact us', `a#helpGitHub.pill[target=_blank][rel=noopener]` 'Open on GitHub' (a pill, as in `.superpowers/brainstorm/1657-1797762328/content/home-help.html:221`), `p` with `a[href="#terms"]` 'Terms of Use' · `a[href="#privacy"]` 'Privacy Policy'). `dialog#contactDialog.fp-ask[aria-labelledby=contactTitle]` > `.fp-settings-modal` > `h2#contactTitle` 'Contact us', `button#contactClose[aria-label=Close]` '×', and today's `#contactForm` (ids, robot check, Formspree address unchanged).

Questions and answers:
1. 'A site looks broken. What do I do?' — 'Open the popup on that site and choose "Something broken?". It pauses Cookie Jar there and offers to reload. If you want, it also helps you report the site.'
2. 'Why are some cookies kept?' — 'Cookies that keep you signed in, keep a site secure or remember your choices are kept, so sites keep working. Necessary, session and sign-in cookies are always kept; Settings > Cookie kinds lets you choose the rest.'
3. 'Why did Cookie Jar pause a site by itself?' — 'When a site keeps reloading or redirecting, or its banner keeps coming back, right after Cookie Jar acts, Cookie Jar steps back there for a while. Sites shows why and until when, with Resume.'
4. 'Does anything leave my browser?' — "Cookie Jar sends nothing on its own. Your settings, rules and paused sites, and the sites where you answer banners yourself, are kept in Chrome's sync storage: with Chrome sync on, Chrome copies them to your Google account and your other devices. Everything else, statistics and history included, stays in this browser. Beyond that, only a message you send with Contact us, or a report you open on GitHub, leaves it." (As the code has it: `preferences`, `customRules`, `pausedSites` and `bannersOffSites` are written to `chrome.storage.sync`, everything else to `local` or `session`. The only requests are the contact form's to Formspree and the report link the person opens on GitHub, which carries the report's text.)
5. 'What happens during a call or full screen?' — 'While a tab is in a call or full screen, Cookie Jar holds still there, so nothing reloads or signs you out mid-call. It carries on once the call or full screen ends.'

Kinds of cookie, each card's line after its label, in `CATEGORIES` order. Six are the mockup's (`.superpowers/brainstorm/1657-1797762328/content/home-help.html:212-217`), with Necessary's 'Always kept.' moved to its `p.kind-default`. Session, Authentication and Third-party are written in their style: Necessary 'Sign-in and security.'; Session 'Gone when you close the browser.'; Authentication 'Keeps you signed in.'; Tracking 'Follows you across sites.'; Advertising 'Picks and measures ads.'; Analytics 'How people use a site.'; Functional 'Your choices on a site.'; Third-party 'Set by a site other than the one you are on.'; Unknown 'Purpose not recognised.'

- [ ] **Step 1: Write the failing tests**
  - `popup.spec.js` popup-broken-flow (Send privately): `assert.equal(await full.locator('#contactPanel').isVisible(), true)` → `await full.waitForFunction(() => document.getElementById('contactDialog').open && document.getElementById('contactDialog').matches(':modal'))`; the rest unchanged.
  - New in `fullpage.spec.js`:

```js
test('help: in two columns, the questions open one at a time and say what leaves the browser; one card per kind says what it is and whether it is kept; Contact us opens the form in a dialog; GitHub and the legal pages are linked', { timeout: 60000 }, async (t) => {
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#help');
  // The mockup's two columns: Questions on the left; Kinds of cookie, then Get in touch, on the right.
  assert.equal(await page.evaluate(() => {
    const [q, k, c] = ['part-questions', 'part-kinds', 'part-contact'].map((id) => document.getElementById(id).getBoundingClientRect());
    return k.left >= q.right && Math.abs(c.left - k.left) < 1 && c.top >= k.bottom;
  }), true, 'two columns');
  assert.deepEqual(await page.locator('#part-questions summary').allTextContents(), ['A site looks broken. What do I do?', 'Why are some cookies kept?',
    'Why did Cookie Jar pause a site by itself?', 'Does anything leave my browser?', 'What happens during a call or full screen?']);
  const open = () => page.locator('#part-questions details').evaluateAll((els) => els.map((el) => el.open));
  await page.click('#part-questions details:nth-of-type(1) summary');
  await page.click('#part-questions details:nth-of-type(2) summary');
  assert.deepEqual(await open(), [false, true, false, false, false]);
  await page.click('#part-questions details:nth-of-type(4) summary');
  assert.equal(await page.textContent('#part-questions details:nth-of-type(4) p'),
    "Cookie Jar sends nothing on its own. Your settings, rules and paused sites, and the sites where you answer banners yourself, are kept in Chrome's sync storage: with Chrome sync on, Chrome copies them to your Google account and your other devices. Everything else, statistics and history included, stays in this browser. Beyond that, only a message you send with Contact us, or a report you open on GitHub, leaves it.");
  assert.deepEqual(await page.locator('#part-kinds .kind-card').evaluateAll((els) => els.map((el) => [el.querySelector('h3').textContent, el.querySelector('p').textContent, el.querySelector('.kind-default').textContent])),
    [['Necessary', 'Sign-in and security.', 'Always kept'], ['Session', 'Gone when you close the browser.', 'Always kept'], ['Authentication', 'Keeps you signed in.', 'Always kept'],
      ['Tracking', 'Follows you across sites.', 'Deleted by default'], ['Advertising', 'Picks and measures ads.', 'Deleted by default'], ['Analytics', 'How people use a site.', 'Deleted by default'],
      ['Functional', 'Your choices on a site.', 'Kept by default'], ['Third-party', 'Set by a site other than the one you are on.', 'Kept by default'], ['Unknown', 'Purpose not recognised.', 'Kept by default']]);
  await page.click('#helpContact');
  await page.waitForFunction(() => document.getElementById('contactDialog').matches(':modal'));
  assert.equal(await page.locator('#contactDialog #recaptchaCheck').count(), 1);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.getElementById('contactDialog').open && document.activeElement?.id === 'helpContact');
  assert.match(await page.getAttribute('#helpGitHub', 'href'), /^https:\/\/github\.com\/[^/]+\/cookie-jar$/);
  // Help's own links to the legal pages (the list's foot is hidden in a narrow window).
  await page.click('#part-contact a[href="#terms"]');
  await page.waitForFunction(() => !document.getElementById('section-terms').hidden);
  await page.click('#nav-help');
  await page.click('#part-contact a[href="#privacy"]');
  await page.waitForFunction(() => !document.getElementById('section-privacy').hidden);
  await page.click('#card-privacy a.legal-link');
  await page.waitForFunction(() => document.getElementById('contactDialog').open);
  // #help/kinds scrolls Kinds as near the top of the card as it can go: to the top, or to the
  // card's end when the card cannot scroll that far (in two columns Kinds starts at the grid's
  // top, beside Questions).
  const kinds = await openExtensionPage(t, 'fullpage/fullpage.html#help/kinds');
  await kinds.waitForFunction(() => {
    const scroller = document.querySelector('#card-help .card-scroll');
    return Math.abs(document.getElementById('part-kinds').getBoundingClientRect().top - scroller.getBoundingClientRect().top) < 4
      || scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 1;
  });
});
```

- [ ] **Step 2: Run them**

Run: `node --test --test-concurrency=1 test/e2e/fullpage.spec.js --test-name-pattern="^help"`
Expected: FAIL (`#part-questions` not found).

- [ ] **Step 3: Implement** (modern-web-guidance: "details exclusive accordion", "dialog form")
  - `help.css`: the look of `.superpowers/brainstorm/1657-1797762328/content/home-help.html`'s rules, without their `.shot` prefix and with `url(#cjhd)` as `url(#hd)`: `.help-grid` `.grid2`, and `.help-side` the right column's inline style (`home-help.html:209`); the parts' `h2` `.bh`; `details.q` `.q` (its `display: flex; justify-content: space-between` go on its `summary`, below) and `.q::after` (its `summary` the question, its `p` `.q.open p`); `div.kinds` `.kinds`; `.kind-card` `.kind`, `.kind::after` and `.kind b` (its `h3`; its `p`s take the `.kind` text); `#part-contact` the Get in touch `.box` (`home-help.html:219`), its first `p` `.line`, and the space between its pills (the mockup's `margin: 0 6px 6px 0`; `.box`, `.pill` and `.pill.main` themselves come from `fullpage.css`, Task 2); the legal links' `p` `.note` with its links `.lnk`. `.q`'s and `.kind`'s padding, radius and margin win over `.box`'s, since `help.css` comes after `fullpage.css` (File Structure). Not in the mockups: `summary` is `.q`'s row (`display: flex; justify-content: space-between; list-style: none`), with the mockup's '+' at its right as a `summary::after` while closed; a card's `h3` and `p`s have no margins of their own; below 960 px (the frame's narrow layout) the grid is one column: Questions, Kinds of cookie, Get in touch.
  - `help.js`: builds the kinds cards: label `CATEGORIES[id].label`; its line from help.js's own nine lines ("Kinds of cookie" above), not `CATEGORIES[id].description`; its default from `CookieJarKinds.byDefault(id)` ('always' → 'Always kept', 'kept' → 'Kept by default', 'deleted' → 'Deleted by default'); `#helpGitHub` href is `utils/report.js`'s `ISSUE_URL` up to `/issues/`; moves the robot check, the contact submit and `takeReportDraft` from `fullpage.js` (the draft fills the form, then `openContact()`); `#contactClose` and Escape close the dialog (focus returns to its opener); with a `route.part`, `show(route)` puts `#part-<route.part>` as near the top of `.card-scroll` as it can go with `placePart` (Calls: no spacer, so Kinds and Get in touch may stop short of the top, with the card at its end; nothing is marked, since Help lists no parts); when `route.report` it runs `takeReportDraft` once. `a.legal-link` in the privacy text gets `data-open="contact"` and opens the dialog. The privacy policy's section 3 says "the daily counts used for Statistics" where it said "the blocked-cookie log used for Statistics".
  - Delete `#contactPanel`'s wrapper and the moved code from `fullpage.js`; add `help.js` last.

- [ ] **Step 4: Run the tests**

Run (one at a time): `npm test`; `test/e2e/fullpage.spec.js --test-name-pattern="^help"`; `test/e2e/popup.spec.js --test-name-pattern="popup-broken-flow"`; `test/e2e/privacy.spec.js`.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add fullpage/help.js fullpage/help.css fullpage/fullpage.html fullpage/fullpage.js fullpage/fullpage.css test/e2e/fullpage.spec.js test/e2e/popup.spec.js
git commit -m "feat(help): questions, the kinds of cookie, and the contact form in a dialog"
```

---

### Task 15: Home

**Files:**
- Create: `fullpage/home.js`, `fullpage/home.css`
- Modify: `fullpage/fullpage.html`, `fullpage/fullpage.js`, `fullpage/fullpage.css`, `test/e2e/fullpage.spec.js`, `test/e2e/settings.spec.js`, `test/e2e/import.spec.js`, `test/e2e/consent.spec.js`, `test/e2e/popup.spec.js`

**Interfaces:**
- Consumes: `CookieJarStatsView.today` (Task 3); `CookieJarSitesModel.rows`, `counts` (Task 12); `FullPageRules.current` (Task 10); `CookieJarRows.ROWS`, `stateOf`, `rowsActive`; `FullPageFrame.*` (Task 2).
- Produces:
  - `FullPageHome.render() → Promise<void>`.
  - Markup in `#card-home .card-scroll`: `div#welcome` (hidden but on the first visit) > `b` 'Welcome to Cookie Jar.', `span` 'It rejects banners it recognises and deletes trackers. It steps back by itself when a site breaks.', `button#welcomeDone` 'Got it'; `div.home-grid` > `#siteCard.box.here[hidden]` (no `fp-hidden` or `.site-card` any more; the bootstrap shows it; today's ids inside: `#siteHeading`, `small` 'the tab you came from', `#siteMessage`, `#siteView`, `#siteResult`), `div.home-side` > `#homeToday.box` (`h2` 'Today', `p#homeBlocked` > `span.big` count + ' cookies blocked', `div.mini3` > `div#homeSitesToday` (`b` `${n}`, then ` sites today`) + `div#homeWeek` (`b` `${n}`, then ` in the last 7 days`): the mockup's two blocks, each number above its words (`.superpowers/brainstorm/1657-1797762328/content/home-help.html:169`). The space after the `b` is the block's own text, so it reads '3 sites today' whole. Then `a[href="#statistics"]` 'See Statistics') and `#homeEvery.box` (`h2` 'On every site', `div.sw-row[data-row=<id>]` > label + `span.st` 'On' | 'Off' | 'Mixed' (+ `.off`) + `span.note` 'Apply automatically is off in Settings' while inactive, then `a#homeChange[href="#settings/on-every-site"]` 'Change in Settings' · `a#homeTreated[href="#sites"]` `${n} sites treated differently`). Singulars: '1 cookie blocked', '1 site today', '1 site treated differently'.

- [ ] **Step 1: Write the failing tests** in `fullpage.spec.js`, and store the welcome as shown in the other specs
  - Specs that open the full page and do not test the welcome store it as shown first (as `frame.spec.js` and `statistics.spec.js` do since Tasks 2 and 4), so it never shows in their tests and home-welcome's `t.after` puts back what was there:
    - the `before` hooks of `fullpage.spec.js` (`:32`), `settings.spec.js` (`:20`), `import.spec.js` (`:25`) and `popup.spec.js` (`:53`) set `notices: { firstOpen: 'shown', welcome: 'shown' }` (was `{ firstOpen: 'shown' }`);
    - `consent.spec.js`'s `before` sets the same after `launch` (it sets none: the harness's `{ firstOpen: 'shown' }` stands);
    - popup-first-open's and popup-look's `t.after`s (`popup.spec.js:1393`, `:2146`) put back the same.
    - `privacy.spec.js` and `update.spec.js` run as a fresh install has it (`firstRun`), and stay as they are.
  - fullpage-site-shows: `first: document.querySelector('.info-column').firstElementChild.id` → `first: document.querySelector('#card-home .home-grid').firstElementChild.id`.
  - fullpage-site-none becomes `home-no-tab`:

```js
test('home-no-tab: opened with no tab, Home has no This site box and no Back; Today and On every site take its space; the old cookie lessons are gone', { timeout: 60000 }, async (t) => {
  t.after(handleAsUsual);
  await watchSiteStatus();
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  await sleep(500);
  assert.deepEqual([await page.locator('#siteCard').isVisible(), await page.locator('#btnBack').isVisible()], [false, false]);
  assert.deepEqual(await statusAsks(), [], 'it asks about no tab');
  assert.deepEqual([await page.locator('#homeToday').isVisible(), await page.locator('#homeEvery').isVisible()], [true, true]);
  const text = await page.textContent('#card-home');
  assert.ok(!text.includes('Tailor your cookies!') && !text.includes('Safe vs. Unsafe Cookies'));
});
```

  - New:

```js
test('home-welcome: the welcome shows on the first visit only: it is stored as shown when it appears and stays until Got it, which hides it; a reload without Got it does not show it again', { timeout: 60000 }, async (t) => {
  t.after(() => ctx.sw.evaluate(() => chrome.storage.local.set({ notices: { firstOpen: 'shown', welcome: 'shown' } })));
  await ctx.sw.evaluate(() => chrome.storage.local.set({ notices: { firstOpen: 'shown' } }));
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  await page.locator('#welcome').waitFor();
  assert.equal(await page.textContent('#welcome b'), 'Welcome to Cookie Jar.');
  await until('the welcome is stored as shown', async () => (await readLocal('notices'))?.welcome === 'shown');
  assert.equal((await readLocal('notices')).firstOpen, 'shown', "the popup's notice is kept");
  assert.equal(await page.locator('#welcome').isVisible(), true, 'it stays on this page until Got it');
  await page.reload();
  await sleep(500);
  assert.equal(await page.locator('#welcome').isVisible(), false, 'a later visit does not show it, though Got it was not pressed');
  // A first visit again: Got it hides it and puts focus on the heading.
  await ctx.sw.evaluate(() => chrome.storage.local.set({ notices: { firstOpen: 'shown' } }));
  await page.reload();
  await page.locator('#welcome').waitFor();
  await page.click('#welcomeDone');
  await page.locator('#welcome').waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => document.activeElement.id), 'heading-home');
});

test("home-boxes: Today's counts, read again when the page is shown again; the three switches' states; how many sites are treated differently; the links to Sites and Statistics", { timeout: 60000 }, async (t) => {
  t.after(() => Promise.all([resetPrefs(), removeSync('customRules'), resume(['treated.test'])]));
  await resetPrefs();
  await ctx.sw.evaluate(() => {
    const now = Date.now();
    const d = new Date(now);
    let s = CookieJarStats.addAll(CookieJarStats.empty(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 3, 12).getTime()),
      Array.from({ length: 347 }, () => ({ category: 'tracking' })), new Date(d.getFullYear(), d.getMonth(), d.getDate() - 3, 12).getTime());
    for (const [site, n] of [['a.example', 40], ['b.example', 20], ['c.example', 5]]) s = CookieJarStats.addAll(s, Array.from({ length: n }, () => ({ category: 'tracking', site })), now);
    return chrome.storage.local.set({ stats: s });
  });
  await pause(['treated.test']);
  await writeSync({ customRules: { domains: [{ domain: 'rules.test', overrides: {} }], maxAgeDays: null, blockedPatterns: [] } });
  const page = await openExtensionPage(t, 'fullpage/fullpage.html');
  await page.waitForFunction(() => document.getElementById('homeTreated').textContent === '2 sites treated differently');
  assert.deepEqual([await page.textContent('#homeBlocked'), await page.textContent('#homeSitesToday'), await page.textContent('#homeWeek')],
    ['65 cookies blocked', '3 sites today', '412 in the last 7 days']);
  // Review Focus 1: coming back to the page shows what is stored now.
  await ctx.sw.evaluate(async () => {
    const { stats } = await chrome.storage.local.get('stats');
    await chrome.storage.local.set({ stats: CookieJarStats.addAll(stats, Array.from({ length: 5 }, () => ({ category: 'tracking', site: 'd.example' })), Date.now()) });
  });
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForFunction(() => ['homeBlocked', 'homeSitesToday', 'homeWeek'].map((id) => document.getElementById(id).textContent).join('|') === '70 cookies blocked|4 sites today|417 in the last 7 days');
  assert.deepEqual(await page.locator('#homeEvery .sw-row .st').allTextContents(), ['On', 'On', 'On']);
  await setPrefs({ autoApply: false });
  await page.waitForFunction(() => document.querySelectorAll('#homeEvery .sw-row .note:not([hidden])').length === 2);
  await page.click('#homeTreated');
  assert.equal(new URL(page.url()).hash, '#sites');
  await page.click('#nav-home');
  await page.getByRole('link', { name: 'See Statistics' }).click();
  await page.waitForFunction(() => !document.getElementById('section-statistics').hidden);
  assert.match(new URL(page.url()).hash, /^#statistics/);
});
```

- [ ] **Step 2: Run them**

Run: `node --test --test-concurrency=1 test/e2e/fullpage.spec.js --test-name-pattern="^home|fullpage-site"`
Expected: FAIL (`#homeToday` not found).

- [ ] **Step 3: Implement** (modern-web-guidance: "css grid two columns")
  - `home.css`: the look of `.superpowers/brainstorm/1657-1797762328/content/home-help.html`'s rules, without their `.shot` prefix and with `url(#cjhd)` as `url(#hd)`: `.home-grid` `.grid2`; the boxes' `h2` `.bh` and `small` `.bs` (`.box` and its edges are `fullpage.css`'s, Task 2: no copy here, so its padding cannot override a section's own); `#homeBlocked .big` the mockup's 44 px `.big`; `.mini3`, `.mini3 div` and `.mini3 b`; `.sw-row`, `.st`, `.st.off`; `#welcome` `.welcome`, `.welcome b` and `#welcomeDone` `.welcome .pill`; the links `.lnk`. Not in the mockups: with `#siteCard` hidden, `.home-grid` is one column and `.home-side` puts its two boxes side by side.
  - `home.js`: moves the This site code from `fullpage.js` unchanged (`SITE_CLOSED`, `SITE_INCOGNITO`, `SITE_UNREAD`, `siteSend`, `siteActions`, `readSiteTab`, `renderSite`, `renderSiteSoon`, `runSiteAction`, the bootstrap, `setHere`, the `route().site` focus), except that the bootstrap's `siteCard.classList.remove('fp-hidden')` becomes `siteCard.hidden = false`; the `.site-card.fp-hidden` rules go with the old CSS. Welcome (Calls: first visit only): shown when `(await chrome.storage.local.get('notices')).notices?.welcome !== 'shown'`. Once it shows on a visible page (`document.visibilityState === 'visible'` then, or at the first `visibilitychange` to visible), it is stored as shown: `notices` read again and `{ ...notices, welcome: 'shown' }` written, as `popup.js`'s `noticeShown` does. It stays on that page until Got it, which hides it and focuses `#heading-home` (nothing more to store). Today from `CookieJarStatsView.today`, read on show, on `window` `focus` and on `visibilitychange` to visible while Home shows. On every site from the preferences (follows `['preferences']`). The count is `CookieJarSitesModel.counts(rows(GET_PAUSES detail sites, FullPageRules.current().domains, { here: null, now })).all`, read on show and on the followed keys while Home shows.
  - Delete the old info cards (intro, Safe vs Unsafe, the eight kind cards), `.info-column` and their CSS (`.info-card`, `.float-cookie` and its keyframes); `fullpage.js` is now empty except its `'use strict'` line. Add `home.js` after `rules.js`.

- [ ] **Step 4: Run the tests**

Run (one at a time): `npm test`; `test/e2e/fullpage.spec.js`; `test/e2e/settings.spec.js`; `test/e2e/import.spec.js`; `test/e2e/consent.spec.js --test-name-pattern="fullpage-site-choose-again"`; `test/e2e/popup.spec.js --test-name-pattern="popup-broken-flow|popup-full-page|popup-more|popup-first-open|popup-look"`; `test/e2e/frame.spec.js`; `test/e2e/update.spec.js --test-name-pattern="fresh-install-welcome"`.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add fullpage/home.js fullpage/home.css fullpage/fullpage.html fullpage/fullpage.js fullpage/fullpage.css test/e2e/fullpage.spec.js test/e2e/settings.spec.js test/e2e/import.spec.js test/e2e/consent.spec.js test/e2e/popup.spec.js
git commit -m "feat(home): welcome once, This site, Today and On every site"
```

---

### Task 16: The Options page goes; the old page's leftovers

**Files:**
- Modify: `options/options.html`, `options/options.js`, `fullpage/fullpage.html`, `fullpage/fullpage.css`, `README.md`, `test/package-guard.test.js`, `test/lint-fullpage.test.js`, `test/e2e/fullpage.spec.js`, `test/e2e/import.spec.js`, `test/e2e/settings.spec.js`, `test/e2e/frame.spec.js`
- Delete: `fullpage/fullpage.js`

**Interfaces:**
- Consumes: the `#settings` route (Tasks 1, 7).
- Produces: `options/options.html` loads only `options.js`, which calls `location.replace(chrome.runtime.getURL('fullpage/fullpage.html#settings'))`; `manifest.json` is unchanged.

- [ ] **Step 1: Write the failing tests**
  - `test/e2e/frame.spec.js`:

```js
test("options-opens-settings: Chrome's Extension options page opens Settings at On every site", { timeout: 60000 }, async (t) => {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(`chrome-extension://${ctx.extensionId}/options/options.html`);
  await page.waitForURL(/\/fullpage\/fullpage\.html#settings$/);
  await page.waitForFunction(() => !document.getElementById('section-settings').hidden);
  assert.equal(await page.locator('#settingsParts a[aria-current="location"]').getAttribute('data-part'), 'on-every-site');
  assert.equal(await page.locator('#btnSave').count(), 0, 'no Save button');
});
```

  - `test/lint-fullpage.test.js`: the first test also reads `options/options.js`.
  - `test/package-guard.test.js:36`: `'fullpage/fullpage.js'` → `'fullpage/frame.js'`.
  - Options' tests leave: `IMPORTS.options` and `PAGES.options` go and every `for (const which of ['options', 'fullpage'])` runs the full page alone; fullpage-export (first) asserts the keys `['version', 'exportedAt', 'preferences', 'customRules', 'pausedSites', 'pausedDomains']` and `pausedSites` alone (no comparison with Options); fullpage-export (second) loops over the full page alone; options-advanced, options-simple ×3 and options-reset are deleted (settings-kinds, the three-rows test and settings-reset cover them); custom-pattern-preview part 1 runs the full page alone; sync-quota opens `fullpage/fullpage.html`. settings-options becomes:

```js
test('settings-at-once: a change made elsewhere shows in Settings at once; a change in Settings is stored at once, and one that cannot be stored says so', { timeout: 60000 }, async (t) => {
  t.after(resetPrefs);
  await resetPrefs();
  const page = await openExtensionPage(t, 'fullpage/fullpage.html#settings');
  await page.waitForFunction(() => document.getElementById('fp-tog-banners').checked && document.getElementById('fp-tog-functional').checked);
  const stored = await prefs();
  await writeSync({ preferences: { ...stored, autoConsent: { ...stored.autoConsent, enabled: false } } });
  await page.waitForFunction(() => document.getElementById('fp-tog-banners').checked === false);
  await page.click('#fp-tog-functional');
  await until('the change is stored', async () => (await prefs()).simple.functional === false);
  assert.equal((await prefs()).autoConsent.enabled, false, 'the change made elsewhere is kept');
  await failWrites(page);
  await page.click('#fp-tog-functional');
  await page.waitForFunction((text) => document.getElementById('fp-saved-functional').textContent === text, NOT_SAVED);
  assert.equal((await prefs()).simple.functional, false, 'nothing stored');
  assert.equal(await page.isChecked('#fp-tog-functional'), false, 'the switch went back');
});
```

- [ ] **Step 2: Run them**

Run: `node --test --test-concurrency=1 test/e2e/frame.spec.js --test-name-pattern="options-opens-settings"`; `node --test test/package-guard.test.js`
Expected: options-opens-settings FAILS (Options still draws its own page). package-guard PASSES at once: `fullpage.html` has loaded `frame.js` since Task 2, so leaving it out is already reported. Its line changes because Step 3 deletes `fullpage/fullpage.js`, the file it names now.

- [ ] **Step 3: Implement**
  - `options/options.html`: `<!DOCTYPE html>`, `<meta charset="utf-8">`, `<title>Cookie Jar settings</title>`, `<script src="options.js"></script>`, an empty body; `options/options.js`: the `location.replace` line under `'use strict';`.
  - Delete `fullpage/fullpage.js` and its script tag. Remove every rule from `fullpage.css` whose selector matches nothing in `fullpage/*.html` or `fullpage/*.js` (`#settingsOverlay`, `.fp-settings-overlay`, `.topbar*`, `.legal-panel*`, `.contact-*` layout, …), keeping `.fp-settings-modal` and `.fp-ask`.
  - `README.md`: `options/                   Redirect: Chrome's "Extension options" opens the full page's Settings` and `fullpage/                  The full page: Home, Statistics, Sites, Settings and Help, one script per section`.

- [ ] **Step 4: Run the tests**

Run (one at a time): `npm test`; then each spec: `frame.spec.js`, `statistics.spec.js`, `fullpage.spec.js`, `import.spec.js`, `settings.spec.js`, `consent.spec.js`, `privacy.spec.js`, `update.spec.js`, `popup.spec.js`, `popup-fit.spec.js`.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add options/options.html options/options.js fullpage/fullpage.html fullpage/fullpage.css README.md test/package-guard.test.js test/lint-fullpage.test.js test/e2e/fullpage.spec.js test/e2e/import.spec.js test/e2e/settings.spec.js test/e2e/frame.spec.js
git rm fullpage/fullpage.js
git commit -m "feat(settings): Extension options opens Settings; the Options page and the old full page script go"
```

---

## Spec coverage

| Spec section | Tasks |
|---|---|
| 4.1 Frame and navigation (five sections, the list, fixed cards, 1080 px, narrow bar, addresses, deep links, current section does nothing, keyboard, Back to <site>) | 1, 2; Settings sub-list 7; long names 13 |
| 4.2 Shared look (cards, inner boxes, dialogs, Saved, no separators) | 2 (cards, `.box`, `#hd2`), 7 (`showSaved`), 4, 11 (dialogs, lint) |
| 4.3 Home (welcome, This site, Today, On every site, no tab) | 2 (This site in the frame), 15 |
| 4.4 Statistics (views, headline, By website rows, skeleton, other sites, Over time, Breakdown, readout, CSV) | 3, 4, 5 |
| 4.5 Sites (one list, Find, Add, tabs, rows, Edit rules, the tab you came from, empty) | 12, 13 |
| 4.6 Settings (six parts, On every site, Cookie kinds, Extra rules, Automation and the popup note, Backup, History, Reset, Extension options) | 6, 7, 8, 9, 10, 11, 16 |
| 4.7 Help (questions, kinds, contact dialog, GitHub, Terms and Privacy) | 2 (pages), 14 |
| 5 Stories | first visit 15; zara.com More 2, 15; Extension options 16; reload/Back 2, 7; current section 2; 3 sites 4; 23 sites 4; switching views 4, 5; automatic pause 13; paused with rules 13; 40 sites 13; switch in Settings 7; Forget/Import 11; half screen or 200% zoom 2 (frame-narrow at 640×360); keyboard 2, 4, 13; no tab 15; incognito More 15 (fullpage-site-states kept) |
| 6 Constraints | Global Constraints; deep links 1, 2, 9; Options' behaviours 7, 8, 10, 11, 16 |
| 8 Calls | popup labels 7; "off in Settings" 9; Resume, Copy report, "not synced" 12, 13; mode in storage 6, 8; presets, preview, sign-in question, too-broad hint 10; Reset in Backup 11; Back closes the page 2; robot check 14; other sites 3, 4; every kind a bar and a card 3, 5, 14; Home's old cards leave 15; full 7/30/90 days 3, 5 |
