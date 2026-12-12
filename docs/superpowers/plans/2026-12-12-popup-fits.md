# The popup fits: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The popup's body never scrolls. Its status area shows the site's top reason, at most two buttons and one note, with "More" leading to a This site view that has everything; and its sheets and questions take the popup's hand-drawn look.

**Architecture:** Two pure functions in a new `utils/status-view.js` decide, from the worker's unchanged `GET_SITE_STATUS` reply, what the popup shows (`forPopup`) and what the This site view shows (`forSite`). One DOM renderer, `utils/site-view.js`, draws `forSite`'s model on the full page's Home and in the popup's incognito sheet. The status buttons' messages move into a shared `utils/status-actions.js`, so both pages send exactly what the popup sends today. A new worker message, `OPEN_FULL_PAGE`, opens the full page by the report's placement rule (`placeFor`).

**Tech Stack:** Chrome MV3 extension; plain JS modules as global IIFEs (`<script>` in pages, `importScripts` in the worker); `node --test` unit tests (`loadScripts` from `test/helpers/load.js`); Playwright browser tests (`test/e2e/harness.js`).

**Spec:** `docs/superpowers/specs/2026-12-12-popup-fits-design.md`, approved by the owner on 2026-12-12. It amends section 5.9 of `docs/superpowers/specs/2026-12-04-do-no-harm-design.md` and stories G1, G5, G6 and G7 in `docs/user-stories.md`.

## Global Constraints

- **Git:** work on branch `feat/do-no-harm` and commit locally. Never push, amend or rewrite history. Stage files by name, never with `git add -A` or `git add .`.
- **Leave alone:**
  - the owner's uncommitted deletions: `screenshots/stats-mockup.html`, `test-consent-banners.cjs`;
  - the untracked `.claude/`, `cookie-jar/` and `.superpowers/` (except this plan's workspace, `.superpowers/sdd/2026-12-12-popup-fits/`);
  - the CRLF-only changes in `vendor/autoconsent/*`;
  - `dist/`;
  - `package.json`'s scripts.
- **Version:** stays 1.1.2.
- **Unit tests:** run with `npm test`, with no network.
- **Browser tests:**
  - Run one file at a time: `node --test --test-concurrency=1 test/e2e/<file>.spec.js`. Add `--test-name-pattern="<name>"` to run one test.
  - Run only with at least 4 GB free; check with `node -e "console.log((require('os').freemem()/2**30).toFixed(2))"`.
  - If memory gets tight or a run is stopped, stop and report.
- **Web guidance:** before an HTML or CSS edit, run `npx -y modern-web-guidance@latest search "<2-5 word query>" --skill-version 2026_11_09-5bcc021b` and `retrieve` the matching guides. Name the guides you applied in your report.
- **Text safety:** every stored or site-derived string reaches a page through `textContent` (story H11).
- **Incognito:** nothing of an incognito tab shows in a regular window. The full page never asks the worker for an incognito tab's status (stories H3, H8).
- **Size and alignment:** the popup stays 374×353. The owner's alignments from 2026-12-10 stay:
  - the status dot's left edge at x = 44;
  - "Something broken?"'s right edge at x = 330;
  - Snooze's left edge at x = 44.
- **Colours:**
  - main button: `#8B5A2B` (`--c-primary`) with white text, `#7B4B1F` on hover;
  - other buttons: `#EDE0C8` with `#4A3018` (`--c-fg`) text, `#E4D3B4` on hover;
  - hand-drawn outline: an `::after` border, `1px solid #665747`, `filter: url('#hd')`.
- **Copy, exactly:**
  - In the popup only: "Paused here: page kept reloading" (`auto-reloads`), "Paused here: site kept redirecting" (`auto-redirect-loop`), and the incognito suffix " (incognito)". The full wording stays everywhere else.
  - More: visible text "More", accessible name "More about this site".
  - "The full page opened in a new tab." when More or ⤢ opened it behind the tab.
  - This site headings: "This site: <site>"; "This tab" when the status names no site; "This site" for a closed or incognito tab, or one whose status could not be read.
  - "The tab you came from is closed."
  - "The tab you came from is in an incognito window. What Cookie Jar does there shows only in that window's popup."
  - "This site could not be read. Try again."
  - "Your settings". Each settings line's button is "Turn on".
  - "Apply automatically is off in Options", on inactive rows, in place of "all sites".
  - Not saved: "The change was not saved. Try again." No reply: "Cookie Jar did not respond. Try again."
- **Reports:** every task's report lists each popup wording change and each call it made, for the owner.

## Review Focus

These are the conditions most likely to bite a person that the spec implies but does not test. Each has its test in the task that owns the code.

1. The tab the This site view is about goes to another site while the view is open. The view names the new site and its reasons, never the old one's. Task 8, `fullpage-site-follows`.
2. That tab closes while the view is open. The view says "The tab you came from is closed.", its buttons go, and "Your settings" stays. Task 8, `fullpage-site-follows`.
3. The worker does not answer the view. The view says "This site could not be read. Try again.", keeps "Your settings", and shows no button that would act on what it showed before. Task 8, `fullpage-site-no-reply`.
4. A 63-character site in the popup's incognito sheet, or in the full page's heading. It wraps, and nothing reaches past the popup's width or the card's. Task 9, `popup-site-sheet`; Task 8, `fullpage-site-shows`.
5. Choose again's question on the full page, left with Escape. Nothing reloads, focus stays in the card (on its heading, once Choose again has gone with its note), and the banners stay left to the person. Task 8, `fullpage-site-choose-again`, in `test/e2e/consent.spec.js`.

## Calls this plan makes (the spec left them to the builder)

- **Module names:**
  - `utils/status-view.js` (`CookieJarStatusView`): what shows where;
  - `utils/site-view.js` (`CookieJarSiteView`): draws the This site view;
  - `utils/status-actions.js` (`CookieJarActions`): the buttons' messages;
  - `CookieJarPolicy.settingsReasons(prefs)`: the two settings reasons, from the preferences alone.
- **"Something broken?" in place:** it stays after the status row in the DOM, so focus still reaches it after that row's own buttons (story G5, as `popup-states (G5)` asserts). It is positioned absolutely at the line's top right. A hidden twin with the same label floats right at the start of the row's text, so the text wraps around the link.
- **Full site name for screen readers:** a shortened status or note text is `aria-hidden`. A `.sr-only` sibling holds the full text, and the buttons' `aria-describedby` names it.
- **Choose again's question on the full page:** the full page loads `popup/ask.js` and gets its own `#askSheet` dialog, in the Settings modal's look.
- **⤢ with no answer from the worker:** the popup says "Cookie Jar did not respond. Try again." and opens nothing. Opening in front could switch an exam's tab (stories A4, A7).
- **"Turn on" for an incognito or closed tab:** writes the preference and sends `APPLY_PREFS` only when the status names a page.

---

### Task 1: The sheets and questions in the hand-drawn look (spec 5.6)

**Files:**
- Modify: `popup/popup.css`: `.settings-overlay`, `.settings-title`, `.settings-footer`, `.report-sheet`, `.report-title`, `.btn`, `.btn-save` and `.btn-cancel` (about lines 637–800).
- Test: `test/e2e/popup.spec.js`, one new test.
- Evidence, not committed: `.superpowers/sdd/2026-12-12-popup-fits/evidence/before/` and `…/after/`.

**Interfaces:** Produces the pill look of `.btn`, `.btn-save` and `.btn-cancel`, and the card look of `.settings-overlay`. Task 9's sheet uses both.

- [ ] **Step 1: Capture the "before" screenshots.** Write a throwaway script, `test/e2e/zz-sheet-shots.tmp.mjs`. Never commit it, and delete it in Step 7.
  - It launches the extension as `popup.spec.js`'s `before` hook does, and opens the popup at 374×353 on a served page.
  - It saves one PNG per view into the folder given as its first argument:
    - `broken.png`: Something broken? on "Active here";
    - `broken-paused.png`: after Pause on this site;
    - `report.png`;
    - `ask-g7.png`: "Only this site? Pause here instead.";
    - `ask-choose-again.png`, `ask-mixed.png`, `ask-split.png`: through `CookieJarAsk.ask`, with the texts and answers `popup.js` gives them;
    - `welcome.png` and `notice-banners.png`: through `chrome.storage.local.set({ notices: … })`, as `setNotices` does.
  - Run it with `.superpowers/sdd/2026-12-12-popup-fits/evidence/before`.

- [ ] **Step 2: Write the failing test** in `test/e2e/popup.spec.js`:

```js
// Each visible match of selector: its label, its corners, fill, text colour and shadow, and
// its ::after outline and filter (the hand-drawn border).
const looks = (popup, selector) => popup.evaluate((sel) => [...document.querySelectorAll(sel)]
  .filter((el) => el.getClientRects().length).map((el) => {
    const s = getComputedStyle(el);
    const a = getComputedStyle(el, '::after');
    return { label: el.textContent, radius: s.borderTopLeftRadius, bg: s.backgroundColor, color: s.color, shadow: s.boxShadow,
      outline: `${a.borderTopWidth} ${a.borderTopStyle} ${a.borderTopColor}`, filter: a.filter };
  }), selector);
const PILL = { radius: '999px', shadow: 'none', outline: '1px solid rgb(102, 87, 71)', filter: 'url("#hd")' };
const MAIN = { ...PILL, bg: 'rgb(139, 90, 43)', color: 'rgb(255, 255, 255)' };
const OTHER = { ...PILL, bg: 'rgb(237, 224, 200)', color: 'rgb(74, 48, 24)' };

test("popup-look (5.6): the sheets' and questions' buttons are the popup's pills, the main one brown and the others cream, with the hand-drawn outline; the sheets are cards titled in the notices' font", …
```

  Assertions, in order:
  - **Something broken? sheet** (on `look.test`, "Active here"): `#brokenSheet .settings-footer .btn` gives `[{ label: 'Pause on this site', ...MAIN }, { label: 'Cancel', ...OTHER }]`.
  - **The sheet itself:**
    - `#brokenSheet`'s `borderTopLeftRadius` is `'16px'`;
    - its `::after` is `'1.5px solid rgb(102, 87, 71)'` with `filter` `'url("#hd")'`;
    - `.settings-footer`'s `borderTopStyle` is `'none'`;
    - `#brokenTitle`'s `fontFamily` matches `/Fredoka One/` and its `color` is `'rgb(122, 99, 80)'`.
  - **After Pause on this site:** `[{ label: 'Reload page', ...MAIN }, { label: 'Report this site', ...OTHER }, { label: 'Done', ...OTHER }]`.
  - **Report this site:** `#reportSheet .settings-footer .btn` gives `[{ label: 'Open on GitHub', ...MAIN }, { label: 'Send privately', ...OTHER }, { label: 'Copy', ...OTHER }]`.
  - **The G7 question** (turn Auto-reject banners off): `#askButtons .btn` gives `[{ label: 'Pause on look.test', ...MAIN }, { label: 'Off on all sites', ...OTHER }]`.
  - **Hover** (Playwright `hover()`): the main button turns `'rgb(123, 75, 31)'` and an other `'rgb(228, 211, 180)'`. Both keep opacity `'1'`.
  - **The welcome notice's "Got it"** is `MAIN`.

- [ ] **Step 3: Run it to see it fail.** `node --test --test-concurrency=1 --test-name-pattern="popup-look" test/e2e/popup.spec.js`. Expected: FAIL, with radius `'10px'` and a `box-shadow` on `.btn-save`.

- [ ] **Step 4: Restyle in `popup/popup.css`.**
  - **Buttons:**
    - `.btn` becomes the status pills' look at the sheets' size: `position: relative`, `border-radius: 999px`, an `::after` hand-drawn outline (as `.status-action::after`), no `box-shadow`, and no opacity fade on hover;
    - `.btn-save` hovers to `#7B4B1F`, `.btn-cancel` to `#E4D3B4`;
    - the focus ring, `.notice .btn`'s size and `.report-buttons .btn:disabled` stay.
  - **Sheets:**
    - `.settings-overlay` becomes a card: rounded 16px, a 1.5px hand-drawn `::after` outline, and an opaque cream fill, so nothing under it shows through;
    - titles (`.settings-title`, `.report-title`) take `'Fredoka One'` in `#7A6350`;
    - `.settings-footer` loses its `border-top`.
  - Exact sizes, insets and padding are yours.

- [ ] **Step 5: Run it to see it pass, then run the whole popup file.** Expected: `popup-look` passes, and so does every test in `popup.spec.js`. Those tests are the proof that keyboard behaviour (Escape, Tab order, focus going back) is unchanged.

- [ ] **Step 6: Capture the "after" screenshots.** Run the same script with `…/evidence/after`.

- [ ] **Step 7: Delete the script and commit.**

```bash
rm test/e2e/zz-sheet-shots.tmp.mjs
git add popup/popup.css test/e2e/popup.spec.js
git commit -m "feat(popup): the sheets and questions take the popup's hand-drawn pills and card look"
```

---

### Task 2: The popup's wording and what it shows (spec 5.1, 5.3, 5.5)

**Files:**
- Modify: `utils/status-copy.js`.
- Create: `utils/status-view.js`.
- Test: `test/status-copy.test.js` (extended), `test/status-view.test.js` (new).

**Interfaces:**
- Produces, in `CookieJarStatus`:
  - `SETTINGS_REASONS: Set<string>`, equal to `{'banners-off-by-you', 'cookies-off-by-you'}`.
  - `popupText(reason: string, ctx: {site, incognito, until, now}) -> string`. As `text()`, but with the two popup wordings and the " (incognito)" suffix (for the reasons `text()` suffixes). It does not shorten the site.
  - `shortSite(site: string | null) -> string | null`. Unchanged up to 30 characters. A longer site becomes its first 11 characters, then "…", then its last 18: 30 characters.
  - `popupNoteText(note) -> string`. As `noteText()`, but "Also holding" names at most two sites, each through `shortSite`, then " and N more".
  - `doneText(action: string, remaining: Array<{reason, until}>, ctx: {site, incognito, now}) -> string`. Moved from `popup.js` unchanged, except that it leaves out `SETTINGS_REASONS`.
- Produces, in `CookieJarStatusView`:

```
forPopup(status, { keptPaused: Set<string>, handles: (action) => boolean, now: number }) -> {
  mode: string,          // status.mode, the dot's colour
  reason: string,        // the first reason in status.reasons not in SETTINGS_REASONS, else 'active'
  text: string,          // popupText(reason, ctx) with ctx.site through shortSite
  fullText: string,      // popupText(reason, ctx) with the full site (=== text when nothing was shortened)
  actions: string[],     // at most two, main ('keep-paused') first
  note: null | { note, text: popupNoteText(note), fullText: noteText(note) },
  more: boolean,
}
```

  - `actions`: the actions in `status.actions` for `reason` that `handles(action)` accepts. Left out: `'something-broken'`, `'clear-and-reload'`, and `'keep-paused'` when `keptPaused.has(reason)`. Main first, then the first two.
  - `note`: the first of `status.notes` whose `noteText` is not empty.
  - `more` is true when any of these holds:
    - another reason not in `SETTINGS_REASONS` applies;
    - `reason` has a handled action, other than `'something-broken'` and a closed Keep paused, that `actions` leaves out;
    - a second note has text.

- [ ] **Step 1: Write the failing tests.** In `test/status-copy.test.js`:
  - `popupText: the two automatic pauses read "Paused here: …"; every other reason reads as text() does`. `'auto-reloads'` gives `'Paused here: page kept reloading'` and `'auto-redirect-loop'` gives `'Paused here: site kept redirecting'`. Every other key of the file's `TEXT` table equals `S.text(key, ctx)`.
  - `popupText: in incognito the suffix is " (incognito)", and text() keeps " (this incognito session)"`. `popupText('paused-by-you', { site: 'zara.com', incognito: true })` gives `'Paused on zara.com (incognito)'`, and `text()` gives `'Paused on zara.com (this incognito session)'`.
  - `shortSite: up to 30 characters a site stays; a longer one keeps its first 11 and last 18 around "…"`. With `long = 'a'.repeat(30) + 'b'.repeat(28) + '.test'` (63 characters), `shortSite(long)` is `'aaaaaaaaaaa…bbbbbbbbbbbbb.test'`. `shortSite('x'.repeat(30))` is unchanged, and `shortSite(null)` is `null`.
  - `popupNoteText: Also holding names at most two sites, then "and N more"; every other note reads as noteText does`:
    - four sites give `'Also holding: a.test, b.test and 2 more'`;
    - two give `'Also holding: a.test, b.test'`;
    - `left-alone`, `answered`, `no-banner-back` and `incognito-reset` equal `noteText`.
  - `doneText: the settings reasons are left out; Run on local sites says what it turned on`:
    - `doneText('resume', [{ reason: 'snoozed', until: null }, { reason: 'cookies-off-by-you' }], ctx)` gives `'Done. Still applies: Snoozed everywhere'`;
    - `doneText('turn-back-on', [{ reason: 'banners-off-by-you' }], ctx)` gives `'Done.'`;
    - `doneText('run-on-local-sites', [], ctx)` gives `'On for local sites. Reload the tab to apply.'`.

  In `test/status-view.test.js` (new), load `utils/status-copy.js` and `utils/status-view.js` with `loadScripts`, as `status-copy.test.js` does. Write the reason order by hand, in the spec's order:
  - `forPopup: the first reason that is not a setting shows, with at most two buttons, main first, and More for the one left out`. `auto-redirect-loop` with the policy's three actions gives `actions` `['keep-paused', 'turn-back-on']`, `text` `'Paused here: site kept redirecting'` and `more` `true`.
  - `forPopup: in the owner's state a paused site shows alone with its note, and no More`. Reasons `[paused-by-you, banners-off-by-you, cookies-off-by-you]`, with an answered note, give:
    - `text` `'Paused on zara.com'`;
    - `actions` `['resume']`;
    - `note.text` `'Cookie Jar answered the banner here (rejected, 12 Dec)'`;
    - `more` `false`.
  - `forPopup: the settings reasons alone give "Active here" with the decision's mode, no buttons, no More`.
  - `forPopup: another reason, a second note, or an action left out shows More`: three cases.
  - `forPopup: Keep paused, once clicked, goes and does not count toward More`. `keptPaused` `{'auto-reloads'}` gives `actions` `['turn-back-on']` and `more` `false`.
  - `forPopup: Something broken? and an action the page cannot run are never buttons and never show More`.
  - `forPopup: for every pair of reasons, the first that is not a setting shows, with More`. Loop over every pair, in order.
  - `forPopup: in incognito the text ends " (incognito)"`.
  - `forPopup: a 63-character site is shortened in text, and fullText keeps it`.
  - `forPopup: Also holding with five sites shows two and "and 3 more", and fullText names all five`.

- [ ] **Step 2: Run them to see them fail.** `node --test test/status-copy.test.js test/status-view.test.js`. Expected: FAIL, because `popupText` and `CookieJarStatusView` are not defined.

- [ ] **Step 3: Implement.**
  - Add `SETTINGS_REASONS`, `popupText`, `shortSite`, `popupNoteText` and `doneText` to `utils/status-copy.js`. `doneText` moves from `popup.js` with its `DONE` map, and `popup.js` keeps calling its own copy until Task 4.
  - Create `utils/status-view.js`: a global IIFE `CookieJarStatusView = { forPopup }`. It depends only on `CookieJarStatus`.

- [ ] **Step 4: Run `npm test`.** Expected: PASS, the existing tests included.

- [ ] **Step 5: Commit.**

```bash
git add utils/status-copy.js utils/status-view.js test/status-copy.test.js test/status-view.test.js
git commit -m "feat(status): the popup's wording, and a pure budget of what its status area shows"
```

---

### Task 3: The worker opens the full page where report tabs open (spec 5.4)

**Files:**
- Modify:
  - `worker/report.js`: a new `openFullPage`, added to the module's `return` (line 518).
  - `worker/messages.js`: a new `OPEN_FULL_PAGE` handler.
  - `popup/popup.js`: the ⤢ handler (about line 929).
- Test:
  - `test/report-wiring.test.js` and `test/engine-wiring.test.js` (its `MESSAGES` table);
  - `test/e2e/popup.spec.js`.

**Interfaces:**
- Produces: `CJReport.openFullPage(tabId: number | null, panel: 'site' | null) -> Promise<{ ok: true, active: boolean }>`.
  - It opens `fullpage/fullpage.html`, with `?from=<tabId>` when `tabId` is an integer and `&panel=site` after it when `panel` is `'site'`.
  - It places the tab with `placeFor(tab)`: `tab` is `chrome.tabs.get(tabId)`, or `null` when gone or absent.
  - It returns `active` as `placeFor` gave it.
- Produces the message `OPEN_FULL_PAGE {tabId, panel}`. Like every type, it is answered only for Cookie Jar's own pages.
- The popup keeps `OPENED_BEHIND = 'The full page opened in a new tab.'`. Task 4's More uses it.

- [ ] **Step 1: Write the failing tests.**
  - **`report-wiring.test.js`**, mirroring the `OPEN_REPORT opens in the background…` test: `OPEN_FULL_PAGE opens the full page in front, and in the background while the tab is live or its window fullscreen`.
    - `{tabId: 1}` gives `{ ok: true, active: true }` and one tab at `${FULL_PAGE}?from=1`.
    - `{tabId: 2, panel: 'site'}` opens `${FULL_PAGE}?from=2&panel=site`.
    - After `h.live(2)` it opens with `active: false`, and the reply says `active: false`.
    - With tab 3's window full screen, it opens with `active: false`.
    - With no `tabId`, it opens `${FULL_PAGE}` in front.
  - **`engine-wiring.test.js`:** add `OPEN_FULL_PAGE: { tabId: 1 }` to `MESSAGES`, so that "every CJMessages type from a content script … gets no reply" covers it.
  - **`popup.spec.js`:** `popup-full-page (A4, A7): ⤢ opens the full page in front, and behind the tab during a call, saying so; the exam tab stays in front and full screen`. Set it up as the `popup-broken-flow (F3)` test does, with `exam.test`, `/live/exam.html` and `#start`:
    - before the call, ⤢ opens a tab at `/fullpage/fullpage.html?from=<tabId>` with `active: true`;
    - during the call, ⤢ opens one with `active: false`, the toast reads `'The full page opened in a new tab.'`, and the exam tab stays active with `document.fullscreenElement` set.
  - **`popup.spec.js`:** `popup-full-page: in a full-screen window ⤢ opens the full page behind the tab`. Use `chrome.windows.update(windowId, { state: 'fullscreen' })`, as the `presenting` test does, and expect `active: false` and the toast.

- [ ] **Step 2: Run them to see them fail.** `node --test test/report-wiring.test.js test/engine-wiring.test.js`. Expected: FAIL, with the reply `undefined`.

- [ ] **Step 3: Implement.**
  - Write `openFullPage` beside `open()` in `worker/report.js`, and export it.
  - In `messages.js`, add `OPEN_FULL_PAGE: (msg) => CJReport.openFullPage(Number.isInteger(msg.tabId) ? msg.tabId : null, msg.panel === 'site' ? 'site' : null)`.
  - In the popup, ⤢ sends `{ type: 'OPEN_FULL_PAGE', tabId }`:
    - a reply with `active: false` gives the toast `OPENED_BEHIND`;
    - no reply gives `NO_REPLY` and opens nothing.

- [ ] **Step 4: Run `npm test`, then the two browser tests** with `--test-name-pattern="popup-full-page"`. Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add worker/report.js worker/messages.js popup/popup.js test/report-wiring.test.js test/engine-wiring.test.js test/e2e/popup.spec.js
git commit -m "feat(worker): OPEN_FULL_PAGE opens the full page where report tabs open; the popup's ⤢ uses it"
```

---

### Task 4: The status area draws the budget, with More (spec 5.1, 5.2, 5.5)

**Files:**
- Modify:
  - `popup/popup.js`: `renderStatus`, `noteRow`, `runAction` and `siteLabel` (lines 199–445);
  - `popup/popup.css`: `.status-line` to `.status-note` (lines 179–287), plus a `.sr-only` rule;
  - `popup/popup.html`: load `../utils/status-view.js` after `status-copy.js`.
- Test: `test/e2e/popup.spec.js` and `test/e2e/snooze.spec.js`.

**Interfaces:**
- Consumes: `CookieJarStatusView.forPopup` and `CookieJarStatus.doneText` (Task 2); `OPEN_FULL_PAGE` and `OPENED_BEHIND` (Task 3).
- Produces the popup's status DOM, which Task 5's fit test measures:
  - `#statusRows` holds one `.status-row[data-reason]`, then `#btnBroken`.
  - The row holds `.status-dot` and `.status-body`. The body holds:
    - `.status-broken-space`: the twin, `aria-hidden`, floated right;
    - `.status-text#status-text-0`, `aria-hidden="true"` when shortened;
    - `.sr-only#status-full-0`: the full text, only when shortened;
    - the buttons, `.status-action[data-action]`;
    - More: `button.status-link.status-more#btnMore[data-action="more"]`, with text "More" and `aria-label` "More about this site".
  - `#statusNotes` holds at most one `p.status-note`, whose first child is the note's text `span`.
- More sends `{ type: 'OPEN_FULL_PAGE', tabId, panel: 'site' }`. A reply with `active: false` gives the toast `OPENED_BEHIND`; no reply gives `NO_REPLY`. Task 9 changes this for incognito tabs.

- [ ] **Step 1: Write the new browser tests, and change the existing ones to the new rule.** New:
  - `popup-more: an automatic pause for a redirect loop shows [Keep paused] [Turn back on] and More; More opens the full page at This site`.
    - `actionsOf` gives `['Keep paused', 'Turn back on']`.
    - `#btnMore` is visible, its accessible name is `'More about this site'` (`getAttribute('aria-label')`), and its text is `'More'`.
    - A click opens a tab at `/fullpage/fullpage.html?from=<tabId>&panel=site` with `active: true`.
  - `popup-more (A4, A7): during a call, and in a full-screen window, More opens the full page behind the tab, and the popup says so`.
    - **During a call:** use `exam.test`, `#start`, then `PAUSE_SITE`. The status reads `['Paused on exam.test']` with More, because `live-session` is left out. Expect the tab `active: false`, the toast `'The full page opened in a new tab.'`, and the exam tab still in front and full screen.
    - **In a full-screen window:** set the window as Task 3's test does, on a paused site with an automatic pause too, so More shows. Expect `active: false` and the toast.
  - `popup-status (5.5): the settings lines never show, in the status line or its toasts`.
    - Set `autoApply: false` and `autoConsent.enabled: false`, and pause the site. The status reads `['Paused on settings.test']`, with no More.
    - Resume gives the toast `'Done.'`.
    - With nothing paused, the status reads `['Active here']`, and `dotsOf` gives `['status-dot--banners-off']`.

  Changed in `popup.spec.js`. Rename each test where its name says what it no longer checks:
  - **L423** (`with auto-reject off, a paused site reads "Paused on cwarn.test" over …`): first `['Active here']` with the dot `status-dot--banners-off`, then `['Paused on cwarn.test']` alone, with `#btnMore` hidden.
  - **L482 and L651:** `['Active here']`.
  - **L534:** `['Paused on burst.test']`.
  - **L613** (popup-rows): the trackers row's part stays. The `[Turn on]` part moves to Task 8's `fullpage-site-settings`, and the status reads `['Active here']`.
  - **L767:** keep the Run on local sites case. Drop the Turn on case; Task 8 covers it.
  - **L1268:** the status text becomes `'Paused here: page kept reloading'`. Toasts keep the full wording ("Done. Still applies: This site broke while Cookie Jar was on: page reloaded repeatedly").
  - **L1324:**
    - the actions become `['Keep paused', 'Turn back on']`, with More shown;
    - the real Clear moves to Task 8's `fullpage-site-actions`;
    - "Keep paused alone shows as the main button" stays;
    - "this popup session asks again after the reload" stays, with the tab reloaded through the worker (`RELOAD_TAB`) instead of by Clear: after `popup.evaluate(() => render())`, Keep paused is still offered, first and main.
  - **L1418:** the status reads `['Active here']`. Drop the `[Turn on]` click; Task 8 covers it. Task 5 changes the `toggle-scope` assertion at L1431.
  - **L1516:** the status reads `['Active here']`.
  - **L1567:** `'Paused here: page kept reloading'`.
  - **L1682** (G5):
    - the status reads `'Paused here: site kept redirecting'`;
    - `names` becomes `['Open full page', 'Pause protection on <site>', 'Keep paused', 'Turn back on', 'More about this site', 'Something broken?', …rows…, 'Snooze…']`;
    - the comment says two buttons and More.
  - **L712** (focus):
    - the first step stays: a pause from elsewhere while focus is on "Something broken?" keeps it there;
    - then a snooze from elsewhere while focus is on Resume: the status reads `['Snoozed everywhere until …']` with More, and focus moves to "Something broken?", because Resume went with its reason;
    - then focus on Resume now while the pause ends from elsewhere: More goes, and focus stays on Resume now;
    - `__brokenRemoved` stays `0`.

  Changed in `snooze.spec.js`:
  - **L298** (`popup-unhandled-action`): the status reads `` [`Snoozed everywhere until ${endPattern(until)}`] ``, `actionsOf` gives `['Resume now']`, `#btnMore` is visible because another reason applies, and nothing is logged.

- [ ] **Step 2: Run them to see them fail.** Run `popup.spec.js`, then `snooze.spec.js`, one at a time. Expected: the new tests and the changed expectations FAIL.

- [ ] **Step 3: Implement.**
  - **`renderStatus`:**
    - it draws `forPopup(status, { keptPaused, handles: hasButton, now: Date.now() })` in the DOM above;
    - it replaces the row only when `JSON.stringify(view)` changes;
    - focus goes back to the same `data-action` (More included), as today;
    - each button is described by `#status-full-0` when the text is shortened, else by `#status-text-0`.
  - **`noteRow`:** it draws `view.note`. A shortened note's span is `aria-hidden`, with an `.sr-only` full text after it. `#sheetNotes` (the Something broken? sheet) stays as it is.
  - **`runAction`'s toast:** it uses `CookieJarStatus.doneText`. Delete `popup.js`'s `DONE` and `doneText`.
  - **`siteLabel`:** it shows `CookieJarStatus.shortSite(site)`, and its `title` holds the label with the full site.
  - **`popup.css`:**
    - `.status-line` becomes a block with `position: relative`;
    - `#btnBroken` moves to `position: absolute`, `top: 0`, `right: 16px`;
    - `.status-broken-space` floats right: `visibility: hidden`, the link's font, `white-space: nowrap`, and a left margin as the grid gap had;
    - add a standard `.sr-only` rule;
    - More takes `.status-link`'s look.

- [ ] **Step 4: Run them to see them pass.** Run `popup.spec.js`, `snooze.spec.js`, `consent.spec.js` and `signin.spec.js`, one at a time. Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add popup/popup.js popup/popup.css popup/popup.html test/e2e/popup.spec.js test/e2e/snooze.spec.js
git commit -m "feat(popup): the status area shows the top reason, two buttons and one note, with More to the full page"
```

---

### Task 5: The fit matrix, and inactive rows that keep their height (spec 5.2)

**Files:**
- Create: `test/e2e/popup-fit.spec.js`.
- Modify:
  - `popup/popup.js`: `renderRows` (about line 138);
  - `popup/popup.css`: `.toggle-scope` and `.toggle-note`;
  - `utils/status-copy.js`: only if a case fails.
- Test: the L1431 assertion in `test/e2e/popup.spec.js`.

**Interfaces:**
- Consumes: Task 4's status DOM, and `CookieJarStatusView.forPopup`, which the test calls in the popup to know what each case should show.
- While a row is inactive, `#scope-<id>` is hidden and `#note-<id>` shows on one line. The switch's `aria-describedby` stays `scope-<id> note-<id>`.

- [ ] **Step 1: Write the failing test.** `popup-fit (5.2): in every state the body does not scroll, the rows stay 8 px apart, nothing passes x = 330, the alignments hold, and the status and its note take at most two lines each`.
  - **Setup:** launch as `popup.spec.js` does and open one popup at 374×353 on a served page.
  - **The stub:** set up as `snooze.spec.js`'s `popup-unhandled-action` stubs `CJMessages.handle`. For `GET_SITE_STATUS`, reply `{ ...real, ...self.__fitStatus }`, and restore the real handler in `t.after`.
  - **Each case:** write `self.__fitStatus` with `ctx.sw.evaluate`, then measure with one `popup.evaluate` that awaits `render()`.
  - **Failures:** collect them all, each named with its case, and end with `assert.deepEqual(failures, [])`. One run then lists every failing case.
  - **Timeout:** `{ timeout: 600000 }`.

  The cases are every combination of:
  - **reason:**
    - `active`, `needs-reload`, `snoozed`, `paused-by-you`;
    - `auto-reloads` and `auto-redirect-loop`, both `shown: false`, so Keep paused shows;
    - `auto-banner-loop`, `auto-page-covered`, `auto-page-locked`;
    - `tab-unknown`, `local-site`, `signin-page`, `signin-page` with `structural: true`, `signin-hold`;
    - `live-session`, `presenting`, `site-banners-off-by-you`, `not-web`, `no-access`.

    Each case always adds both settings reasons. Actions come from `CookieJarPolicy.ACTIONS`, read with `ctx.sw.evaluate`; a structural sign-in page has `['not-signing-in']`. A timed reason ends tomorrow, so its end shows as a weekday, the longer form.
  - **incognito:** `false`, `true`.
  - **site:** `'zara.com'` and `LONG_SITE = 'a'.repeat(30) + 'b'.repeat(28) + '.test'` (63 characters). `not-web` and `no-access` have site `null`.
  - **note:**
    - none;
    - `left-alone` for each of `typing`, `paused`, `snoozed` and `holding`;
    - `answered` (`at` 12 Dec, `action: 'choose-again'`);
    - `no-banner-back`;
    - `also-holding` with five sites, one of them `LONG_SITE`;
    - `incognito-reset`.
  - **More:**
    - without;
    - with: add the first reason after the case's reason in the policy's order, not counting the settings reasons. Where there is none (`site-banners-off-by-you`, `active`), add a second note, `incognito-reset`, or `no-banner-back` when the case's note is `incognito-reset`;
    - `not-web` and `no-access` have no More case.
  - **rows:** active; then the whole matrix again with `autoApply: false` stored, once the rows show inactive.

  Measured in the popup, per case:

```js
const box = (el) => el.getBoundingClientRect();
const body = document.getElementById('widgetBody');
const rows = [...document.querySelectorAll('#rows .toggle-row')].map(box);
// linesOf(el): how many line boxes el's content takes: the client rects of its text (a Range
// over each text node) and of its buttons, two rects on one line when their vertical
// centres are less than 8 px apart.
({
  scroll: body.scrollHeight - body.clientHeight,                     // must be <= 0
  gaps: rows.slice(1).map((r, i) => r.top - rows[i].bottom),         // each >= 8
  past: [...document.querySelectorAll('.status-line *, .status-notes *')]
    .filter((el) => el.getClientRects().length && box(el).right > 330.5).map((el) => el.id || el.className), // []
  sideways: body.scrollWidth - body.clientWidth,                     // <= 0
  dot: box(document.querySelector('.status-dot')).left,              // 44 ± 0.5
  broken: box(document.getElementById('btnBroken')).right,           // 330 ± 0.5
  snooze: box(document.getElementById('btnSnooze')).left,            // 44 ± 0.5
  statusLines: linesOf(document.querySelector('#statusRows .status-row')), // <= 2
  noteLines: note ? linesOf(note) : 0,                               // <= 2
});
```

  Also check, per case:
  - the row shows `forPopup`'s `text`, `actions` and `more`;
  - no settings text shows anywhere in `#widgetBody`;
  - when rows are inactive, each inactive row is as tall as the active `banners` row, within 0.5 px.

- [ ] **Step 2: Run it to see it fail.** `node --test --test-concurrency=1 test/e2e/popup-fit.spec.js`. Expected: FAIL. At least the inactive-rows cases fail on the row height and the gaps, because the note adds a third line today.

- [ ] **Step 3: Implement the rows.** In `renderRows`, an inactive row hides `#scope-<id>` and shows `#note-<id>`; an active row does the reverse. `aria-describedby` stays `scope-<id> note-<id>` while inactive. The note keeps to one line.

- [ ] **Step 4: Update `popup.spec.js` L1431.** The rows' visible second lines read `['all sites', 'Apply automatically is off in Options', 'Apply automatically is off in Options']`, and each inactive switch's description names both `scope-<id>` and `note-<id>`.

- [ ] **Step 5: Run the fit test until it passes.** For each case that still fails, shorten that case's popup wording only: a `POPUP_TEXTS` entry in `status-copy.js`, or the note text. Do not shorten type, spacing or row gaps; the owner asked for the space on 2026-12-10. If "Apply automatically is off in Options" wraps, it becomes "Apply automatically is off". Add each change to the unit tests' expected copy, and list it in your report as a wording change for the owner.

- [ ] **Step 6: Run `npm test`, `popup-fit.spec.js` and `popup.spec.js`.** Expected: PASS.

- [ ] **Step 7: Commit.**

```bash
git add test/e2e/popup-fit.spec.js popup/popup.js popup/popup.css test/e2e/popup.spec.js
# and utils/status-copy.js and test/status-copy.test.js if Step 5 changed wording
git commit -m "test(popup): the fit matrix; an inactive row's note takes the place of 'all sites'"
```

---

### Task 6: The status actions, shared (spec 5.4, "each button sends the message the popup's does")

**Files:**
- Create: `utils/status-actions.js`.
- Modify:
  - `popup/popup.js`: the `ACTIONS` map (lines 208–256);
  - `popup/popup.html`: load `../utils/status-actions.js` after `pref-rows.js`;
  - `utils/status-copy.js`: `LABELS['banners-on'] = 'Turn on'` and `CLEARS['banners-on'] = (r) => r.reason === 'banners-off-by-you'`.
- Test: `test/status-actions.test.js` (new), `test/status-copy.test.js`.

**Interfaces:**
- Produces:

```
CookieJarActions.QUIET = 'quiet'
CookieJarActions.create({
  send: (msg) => Promise<reply | undefined>,
  tabId: () => number | null,
  status: () => ({ site, url, incognito } | null),
  save: (change: (prefs) => prefs) => Promise<boolean>,  // true once stored
  ask: (text: string, answers: Array<{label, value, main?}>) => Promise<value | null>,
  beforeAsk?: () => void,
}) -> { [action: string]: (reason?: string) => Promise<true | false | 'quiet'> }
```

- The actions:
  - `'resume-now'`, `'resume'`, `'turn-back-on'`, `'clear-and-reload'`, `'not-signing-in'`, `'not-in-call'`, `'turn-back-on-now'`, `'reload-tab'`: each sends today's message and resolves `true` on `{ok: true}`, else `false`.
  - `'run-on-local-sites'`: saves `runOnLocalSites: true`.
  - `'turn-on'`: saves as today, then sends `APPLY_PREFS {url, tabId}`, but only when `status()` has a `url`.
  - `'banners-on'`: saves `CookieJarRows.withChange('banners', true, prefs)` and sends nothing, as the popup's switch does for that row.
  - `'choose-again'`: today's flow, calling `beforeAsk` before the question.
- The popup keeps `'keep-paused'` itself: `ACTIONS = { ...CookieJarActions.create({ send: bg, tabId: () => tabId, status: () => status, save: saved, ask: CookieJarAsk.ask, beforeAsk: () => { if (byId('brokenSheet').open) byId('brokenSheet').close(); } }), 'keep-paused': … }`. `QUIET` comes from `CookieJarActions.QUIET`.

- [ ] **Step 1: Write the failing tests** in `test/status-actions.test.js`. Load `utils/prefs.js`, `utils/pref-rows.js`, `utils/status-copy.js` and `utils/status-actions.js`. The harness records sent messages, answers each type with a given reply, applies `save`'s change to given prefs, and records the questions asked, answering with a given value.
  - `each status action sends the message the popup sends, and says whether it was done`. With `tabId: 7` and `status: { site: 'zara.com', url: 'https://zara.com/', incognito: false }`:
    - `resume-now` sends `{ type: 'UNSNOOZE' }`;
    - `resume` sends `{ type: 'RESUME_SITE', tabId: 7, site: 'zara.com', incognito: false }`;
    - `turn-back-on('auto-reloads')`, `not-signing-in('signin-hold')`, `not-in-call('live-session')` and `turn-back-on-now('presenting')` each send `{ type: 'TURN_BACK_ON', tabId: 7, reason }`;
    - `clear-and-reload` sends `{ type: 'RESET_SITE', tabId: 7 }`;
    - `reload-tab` sends `{ type: 'RELOAD_TAB', tabId: 7 }`;
    - each resolves `true` on `{ok: true}`, and `false` on `{ok: false}` and on no reply.
  - `Run on local sites, Turn on and the banners' Turn on write what the popup's switches write`:
    - `run-on-local-sites` saves `runOnLocalSites: true` and sends nothing;
    - `turn-on` with `autoApply: false` saves `autoApply: true`, then sends `{ type: 'APPLY_PREFS', url: 'https://zara.com/', tabId: 7 }`;
    - `turn-on` with `autoApply` on saves `CookieJarRows.withChange('trackers', true, prefs)`;
    - `banners-on` saves `CookieJarRows.withChange('banners', true, prefs)`, so `autoConsent.enabled` is `true`, and sends nothing;
    - a failed save resolves `false` and sends no `APPLY_PREFS`;
    - with `status()` `null`, `turn-on` saves and sends nothing.
  - `Choose again sends CHOOSE_AGAIN, asks whether to reload, and reloads only on Reload page`:
    - it sends `{ type: 'CHOOSE_AGAIN', site: 'zara.com', tabId: 7 }`;
    - `beforeAsk` runs before the question;
    - the question is `'Banners on zara.com are left to you now. Reload the page to answer its banner yourself.'`, with `[{ label: 'Reload page', value: 'reload', main: true }, { label: 'Done', value: 'done' }]`;
    - `'reload'` sends `RELOAD_TAB {tabId: 7}`, while `'done'` and `null` send nothing more;
    - it resolves `'quiet'`;
    - `{ok: false}` resolves `false`, with no question;
    - `{ok: true, synced: false}` asks `'Banners on zara.com are left to you now. It is kept on this device only: sync is full. Reload the page to answer its banner yourself.'`.

  In `test/status-copy.test.js`: `banners-on: its label is Turn on, and it clears banners-off-by-you`, through `remainingAfter`.

- [ ] **Step 2: Run them to see them fail.** `node --test test/status-actions.test.js test/status-copy.test.js`. Expected: FAIL, because `CookieJarActions` is not defined.

- [ ] **Step 3: Implement** `utils/status-actions.js`, the two `status-copy.js` entries, and the popup's `ACTIONS` built from `CookieJarActions.create`.

- [ ] **Step 4: Run `npm test`, then `popup.spec.js` and `consent.spec.js`.** Those two files are the proof that the popup's actions are unchanged. Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add utils/status-actions.js utils/status-copy.js popup/popup.js popup/popup.html test/status-actions.test.js test/status-copy.test.js
git commit -m "refactor(status): the status buttons' messages move to a shared module, with Turn on for banners"
```

---

### Task 7: What the This site view shows (spec 5.4)

**Files:**
- Modify:
  - `utils/status-view.js`: adds `forSite`;
  - `utils/policy.js`: adds `settingsReasons`, used by `decide` (lines 152–153), and exports it at line 182.
- Test: `test/status-view.test.js` and `test/policy.test.js`.

**Interfaces:**
- Produces:

```
CookieJarPolicy.settingsReasons(prefs) -> string[]
  // 'banners-off-by-you' when !(prefs.autoConsent && prefs.autoConsent.enabled), then
  // 'cookies-off-by-you' when cookiesOffByYou(prefs): the rule decide uses, now in one place.

CookieJarStatusView.forSite(status | null, settingsReasons: string[], { handles, now }) -> {
  site: string | null,
  reasons: Array<{ reason, text, actions: Array<{ action, label }> }>,
  settings: Array<{ reason, text, action: { action, label } }>,
  notes: Array<{ text, action: null | { action, label } }>,
}
```

  - **`reasons`:** every reason in `status.reasons` not in `SETTINGS_REASONS`, top first, or `[{ reason: 'active', text: 'Active here', actions: [] }]` when there is none.
    - Each `text` is `CookieJarStatus.text(reason, { site, incognito, others: reasons.length > 1, until, now })`.
    - Each reason's actions are its `status.actions` that `handles` accepts, without `'keep-paused'` and `'something-broken'`. An action offered on a reason above it, whose `remainingAfter(offered, [r])` is empty, shows only there, as `renderStatus`'s rule did.
  - **`settings`:**
    - `'banners-off-by-you'` gives `text` `'Banners left to you on all sites'` and `action` `{ action: 'banners-on', label: 'Turn on' }`;
    - `'cookies-off-by-you'` gives `'Trackers are not deleted on any site (your settings)'` and `{ action: 'turn-on', label: 'Turn on' }`.
  - **`notes`:** every note whose `noteText` is not empty, in full, with its handled action.
  - **With `status` `null`:** `{ site: null, reasons: [], settings, notes: [] }`.

- [ ] **Step 1: Write the failing tests.** In `test/status-view.test.js`:
  - `forSite: every reason, top first, in its full words, with all its buttons but Keep paused and Something broken?`. Reasons `[paused-by-you, auto-redirect-loop, banners-off-by-you, cookies-off-by-you]` give:
    - `'Paused on zara.com'` with `['Resume']`;
    - `'This site broke while Cookie Jar was on: site kept redirecting'` with `['Turn back on', "Clear this site's cookies and reload (signs you out)"]`.
  - `forSite: a button that would do what one above it does shows only there`. A structural `signin-page`, then `signin-hold`, give `['Not signing in? Turn back on here']` and `[]`.
  - `forSite: Your settings lists each settings line with Turn on`, as above.
  - `forSite: every note in full, with Choose again on the answered note`. Also holding with four sites names all four.
  - `forSite: with no status, only Your settings`.
  - `forSite: with no reason that applies, "Active here" with no button`.
  - `forSite: in incognito the full words keep " (this incognito session)"`.

  In `test/policy.test.js`, using the file's own setup: `settingsReasons: the settings reasons from the preferences alone, as decide gives them for a web page`. Check four preferences:
  - the defaults give `[]`;
  - auto-reject off gives `['banners-off-by-you']`;
  - `autoApply: false` gives `['cookies-off-by-you']`;
  - both give both.

  For each, the result equals `decide(...)`'s reasons in `SETTINGS_REASONS` for a web page.

- [ ] **Step 2: Run them to see them fail.** `node --test test/status-view.test.js test/policy.test.js`. Expected: FAIL.

- [ ] **Step 3: Implement** `forSite` and `settingsReasons`. `decide` calls `settingsReasons` for those two reasons, and its behaviour does not change.

- [ ] **Step 4: Run `npm test`.** Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add utils/status-view.js utils/policy.js test/status-view.test.js test/policy.test.js
git commit -m "feat(status): what the This site view shows; the settings reasons in one place"
```

---

### Task 8: The This site card on the full page (spec 5.4)

**Files:**
- Create: `utils/site-view.js`.
- Modify:
  - `fullpage/fullpage.html`:
    - a card as the first child of `.info-column`;
    - an `#askSheet` dialog;
    - scripts: `../utils/policy.js` after `site.js`, then `../utils/status-view.js`, `../utils/site-view.js`, `../utils/status-actions.js` and `../popup/ask.js`, all before `fullpage.js`.
  - `fullpage/fullpage.js`: a new "This site" section and its boot.
  - `fullpage/fullpage.css`: the card, its lines and the question's modal.
  - `popup/popup.js`: `FOLLOWED_KEYS` moves to `CookieJarStatusView.FOLLOWED_KEYS`.
  - `utils/status-view.js`: adds `FOLLOWED_KEYS`.
  - `popup/ask.js`: its header comment says both pages use it.
- Test: `test/e2e/fullpage.spec.js` and `test/e2e/consent.spec.js`.

**Interfaces:**
- Consumes: `forSite` and `settingsReasons` (Task 7), `CookieJarActions.create` (Task 6), `CookieJarStatus.doneText` and `remainingAfter`, and `CookieJarAsk.ask`.
- Produces: `CookieJarSiteView.render(container: Element, model, { onAction: (action, reason) => void, buttonClass: string, heading?: Element }) -> void`. Task 9 uses it.
  - It draws `model.reasons` as `ul.site-lines > li.site-line[data-reason]`, each with a `span.site-text` and its buttons.
  - Then, when there are settings, `h3.site-subheading` "Your settings" and `ul.site-lines.site-settings`.
  - Then `ul.site-lines.site-notes`.
  - Each button is `button[type=button]` with the classes `<buttonClass> site-action` and `data-key="<reason or note-n>:<action>"`. Its `aria-describedby` names its line's text. A click calls `onAction(action, reason)`.
  - It redraws only when the model changed. After a redraw, focus that was on a `[data-key]` button returns to the same key, else to `heading`.
  - Every string goes in through `textContent`.
- Produces the card's ids: `#siteCard`, `#siteHeading` (`tabindex="-1"`), `#siteMessage`, `#siteView` and `#siteResult` (`role="status"`). The card is hidden as the page hides its panels when the URL has no `from`.
- How the card renders:
  1. The from tab is gone: heading "This site", the "closed" message, and `forSite(null, …)`.
  2. It is incognito: heading "This site", the "incognito" message, and `forSite(null, …)`. No `GET_SITE_STATUS` is sent. Of the tab, only `incognito` is read.
  3. Otherwise it sends `GET_SITE_STATUS {tabId: from}`, with no session.
     - No reply: heading "This site", "This site could not be read. Try again.", and `forSite(null, …)`.
     - A reply: heading `This site: <site>`, or "This tab" when `site` is `null`, and `forSite(status, …)`.
  - The settings always come from `CookieJarPolicy.settingsReasons` of the preferences read as the popup reads them.
- When the card renders again:
  - on `CookieJarSettings.follow(CookieJarStatusView.FOLLOWED_KEYS, …)`;
  - on `chrome.tabs.onUpdated` for the from tab, on `status: 'complete'` or a `url`;
  - on `chrome.tabs.onRemoved` for it;
  - at the next `until` it shows, plus 1 s.
  - A read that a later read overtook draws nothing.
- What a button does: it runs `siteActions = CookieJarActions.create({ send, tabId: () => from, status: () => lastStatus, save: CookieJarSettings.write('sync', 'preferences', …) as true/false, ask: CookieJarAsk.ask })`. `forSite`'s `handles` is `(action) => Object.hasOwn(siteActions, action)`. Then `#siteResult` says:
  - `doneText(action, remainingAfter({reason, action}, lastStatus?.reasons || []), {site, incognito, now})` when done;
  - `'The change was not saved. Try again.'` when not;
  - nothing for `'quiet'`.
  - Then the card renders again.
- `?panel=site`: after the first render, it shows Home, scrolls `#siteCard` into view and focuses `#siteHeading`.

- [ ] **Step 1: Write the failing tests** in `fullpage.spec.js`. Add a helper, `openSiteView(t, fromTabId)`: `openFullPageFrom` with `&panel=site`.
  - `fullpage-site-shows: opened from a tab, This site is Home's first card, with every reason and all its buttons, Your settings, and every note; panel=site focuses its heading`.
    - The scenario: `loop.test` is paused by `PAUSE_SITE`, auto-paused for `auto-redirect-loop` (store it as `popup.spec.js`'s `autoPause` does), with auto-reject off and `autoApply: false`.
    - The heading reads `'This site: loop.test'`, and `document.activeElement.id` is `'siteHeading'`.
    - The lines and buttons are:
      - `'Paused on loop.test'` with `['Resume']`;
      - `'This site broke while Cookie Jar was on: site kept redirecting'` with `['Turn back on', "Clear this site's cookies and reload (signs you out)"]`.
    - "Your settings" lists `'Banners left to you on all sites'` with `['Turn on']` and `'Trackers are not deleted on any site (your settings)'` with `['Turn on']`.
    - With a 63-character site, the heading wraps, and no element of `#siteCard` reaches past the card's right edge.
  - `fullpage-site-actions: Clear this site's cookies signs the site out and reloads its tab, and Resume ends the pauses; the card says what still applies`.
    - After Clear, the tab reloaded and `document.cookie` is empty.
    - `#siteResult` reads `'Done. Still applies: Paused on loop.test; This site broke while Cookie Jar was on: site kept redirecting'`.
    - After Resume, it reads `'Done.'`, and the lines read `['Active here']`.
  - `fullpage-site-settings: each Turn on writes what the popup's switch, or its Turn on, writes`:
    - banners' Turn on makes `preferences.autoConsent.enabled` `true`;
    - trackers' Turn on with `autoApply: false` makes `autoApply` `true`;
    - with `autoApply` on and the trackers row off, it makes the row on (`CookieJarRows.stateOf('trackers', prefs) === 'on'`);
    - a failed write (`failWrites`) shows `'The change was not saved. Try again.'`.
  - `fullpage-site-states: a closed tab, an incognito tab and a page off the web show what they can, and Your settings still shows`.
    - **Closed:** heading `'This site'` and `'The tab you came from is closed.'`.
    - **Incognito:** stub `chrome.tabs.get` in the full page with `page.addInitScript`, so the from tab reads `incognito: true`. The card shows the incognito message, and nothing in `#siteCard` names the site. Wrapping `CJMessages.handle` in the worker shows no `GET_SITE_STATUS` for that tab.
    - **Off the web:** a `chrome://version/` tab gives heading `'This tab'` and the line `"Cookie Jar doesn't run on this page"`.
    - Each shows `'Banners left to you on all sites'` with auto-reject off.
  - `fullpage-site-none: the full page opened with no from shows no This site card`.
  - `fullpage-site-follows: the card follows its tab: a pause from elsewhere, a snooze that ends, the tab going to another site, and the tab closing` (Review Focus 1 and 2).
    - `PAUSE_SITE` through the worker gives `'Paused on follow.test'` within a second.
    - `SNOOZE` until now + 3 s gives `'Snoozed everywhere until …'`, then not, without a reload.
    - `page.goto` to `other.test` gives the heading `'This site: other.test'`, with no `follow.test` anywhere in the card.
    - `page.close()` gives `'The tab you came from is closed.'`, with no `.site-action` left but the Turn on buttons.
  - `fullpage-site-no-reply: with no answer from Cookie Jar, the card says the site could not be read and keeps Your settings` (Review Focus 3). Wrap `CJMessages.handle` so that `GET_SITE_STATUS` returns `undefined`.

  In `consent.spec.js`, reuse the `undo-reject` test's `lecture.test` setup:
  - `fullpage-site-choose-again: on This site, Choose again leaves the banners to the person and asks, in the full page's modal, whether to reload; Escape reloads nothing, Reload page reloads the tab` (Review Focus 5).
    - `#askSheet[open]` on the full page reads `'Banners on lecture.test are left to you now. Reload the page to answer its banner yourself.'`, with `['Reload page', 'Done']`.
    - Escape closes it, and the tab did not reload.
    - Choose again is gone, because the note is gone, and focus is on `#siteHeading`. "Banners left to you on this site" shows with Turn back on.
    - A second round with Reload page reloads the tab. To set it up, turn back on, reload, and let Cookie Jar answer the banner again.

- [ ] **Step 2: Run them to see them fail.** Run `fullpage.spec.js`, then `consent.spec.js`. Expected: FAIL, because `#siteCard` does not exist.

- [ ] **Step 3: Implement** `utils/site-view.js`, the card, its section in `fullpage.js`, the modal in `fullpage.css` (the `.fp-settings-modal` look) and the moved `FOLLOWED_KEYS`. The card's lines and buttons use the page's existing look: buttons `cust-add-btn`, text `card-body`.

- [ ] **Step 4: Run `npm test`, `fullpage.spec.js`, `consent.spec.js` and `popup.spec.js`.** `popup.spec.js` checks the moved `FOLLOWED_KEYS`. Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add utils/site-view.js utils/status-view.js fullpage/fullpage.html fullpage/fullpage.js fullpage/fullpage.css popup/popup.js popup/ask.js test/e2e/fullpage.spec.js test/e2e/consent.spec.js
git commit -m "feat(fullpage): the This site card: every reason, button and note for the tab the full page came from"
```

---

### Task 9: More on an incognito tab opens This site in the popup (spec 5.4)

**Files:**
- Modify:
  - `popup/popup.html`: a `#siteSheet` dialog, and `../utils/site-view.js` before `ask.js`;
  - `popup/popup.js`: More's click, the sheet, and `render()` redrawing an open sheet;
  - `popup/popup.css`: the sheet's lines.
- Test: `test/e2e/popup.spec.js`.

**Interfaces:**
- Consumes: `CookieJarSiteView.render` (Task 8), `forSite` (Task 7), the popup's `ACTIONS` (Task 6) and the sheet look (Task 1).
- Produces the sheet:
  - `<dialog class="settings-overlay site-sheet" id="siteSheet" aria-labelledby="siteSheetTitle">`;
  - inside it, `h2.settings-title#siteSheetTitle[tabindex="-1"]`, `#siteSheetView`, `p#siteSheetResult[role="status"]`, and a footer with `button.btn.btn-cancel#btnSiteSheetClose` "Close".
- How it works:
  - More on a status with `incognito: true` opens the sheet with `showModal()`. It sends no `OPEN_FULL_PAGE`.
  - The title reads `This site: <site>`, with the full name. It draws `forSite(status, status.reasons.map((r) => r.reason).filter((r) => CookieJarStatus.SETTINGS_REASONS.has(r)), { handles: hasButton, now })` with `buttonClass: 'status-action'`, and focuses the title.
  - Its actions run the popup's `ACTIONS`. The result goes to `#siteSheetResult`, with the same words as Task 8's card, not to the toast. Then comes `render()`, which redraws the open sheet.
  - Close, or Escape (the dialog's `cancel`), closes it. Focus goes back to More, or to "Something broken?" if More has gone.
  - The sheet scrolls inside itself; the popup's body never does.

- [ ] **Step 1: Write the failing tests** in `popup.spec.js`. Stub `GET_SITE_STATUS` as Task 5 does, with `incognito: true` and `site: 'zara.com'`. The reasons are `paused-by-you`, `auto-redirect-loop` and both settings reasons, with the policy's actions. The notes are answered and also-holding with three sites.
  - `popup-site-sheet (H3, H8): on an incognito tab More opens This site as a sheet in the popup, with every reason, button and note; Escape closes it and focus goes back to More; no tab opens`.
    - The title reads `'This site: zara.com'`.
    - The lines and buttons are:
      - `'Paused on zara.com (this incognito session)'` with `['Resume']`;
      - `'This site broke while Cookie Jar was on: site kept redirecting (this incognito session)'` with `['Turn back on', "Clear this site's cookies and reload (signs you out)"]`.
    - "Your settings" has two lines, each with `['Turn on']`.
    - The notes are the answered one with `['Choose again on this site']`, and `'Also holding: a.test, b.test, c.test'`.
    - `chrome.tabs.query({})` counts the same before and after More.
    - After Escape, `#siteSheet` is not `open`, and the focused element's `aria-label` is `'More about this site'`.
    - The Close button is `OTHER` in Task 1's `looks()`.
  - `popup-site-sheet: with a 63-character site the sheet wraps, and nothing in it reaches past the popup's width` (Review Focus 4). Check `#siteSheet *` rects against `document.scrollingElement.clientWidth`, as the D-19 test does.

- [ ] **Step 2: Run them to see them fail.** `--test-name-pattern="popup-site-sheet"`. Expected: FAIL, because a tab opens.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run `npm test` and `popup.spec.js`.** Expected: PASS.

- [ ] **Step 5: Commit.**

```bash
git add popup/popup.html popup/popup.js popup/popup.css test/e2e/popup.spec.js
git commit -m "feat(popup): on an incognito tab, More opens This site as a sheet in the popup"
```

---

### Task 10: The spec and stories say what this built (spec 5.7)

**Files:**
- Modify:
  - `docs/superpowers/specs/2026-12-04-do-no-harm-design.md`: section 5.9, and D-14 in section 8;
  - `docs/user-stories.md`: G1, G5, G6, G7;
  - `docs/superpowers/specs/2026-12-12-popup-fits-design.md`: its 5.3 table, for any wording Task 5 shortened.

- [ ] **Step 1: Make the changes 5.7 lists.**
  - **Spec 5.9:**
    - the status line: the top reason, at most two of its buttons and one note, with More when anything is left out;
    - the reasons table gains the popup wordings;
    - `banners-off-by-you`, `cookies-off-by-you` and "Clear this site's cookies and reload" are marked "This site only";
    - the sketch, the notes list, the incognito line and the "Something broken?" sheet's description change to match;
    - the full page gains the This site card;
    - in the header, an inactive row's note takes the place of "all sites";
    - ⤢ and More open the full page by `placeFor`.
  - **D-14:** "amended by the owner's choice of 2026-12-12 (B)".
  - **Stories:** G1, G5, G6 and G7 change as 5.7 says.

- [ ] **Step 2: Check the words against the code.** Every string the docs quote is in the code, verbatim. Check with `grep -F` for each quoted string.

- [ ] **Step 3: Commit.**

```bash
git add docs/superpowers/specs/2026-12-04-do-no-harm-design.md docs/user-stories.md docs/superpowers/specs/2026-12-12-popup-fits-design.md
git commit -m "docs: the spec and stories say what the popup-fits work built"
```
