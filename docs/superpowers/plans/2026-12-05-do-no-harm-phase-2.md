# Do No Harm, Phase 2 ("step back when it matters") Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cookie Jar steps back by itself whenever someone is signing in, on a call, presenting, or watching a site break because of it, and lets them step it back on purpose (Snooze). Its sign-in provider list stays current through a weekly job that regenerates and tests it with no human in the loop and opens a pull request for the owner, who merges every change. Every state can be seen, undone and reported.

**Architecture:**
- **List and job.** `scripts/gen-auth-hosts.mjs` builds the sign-in provider list from `data/auth-providers.json`. The extension reads it from the generated `utils/auth-hosts.generated.js`, and the generator rewrites `manifest.json`'s exclusions from the same data. A weekly GitHub Actions workflow has two jobs. A read-only job regenerates the list against live sources and runs every test. A second job, with write access and no installed dependencies, checks the result and publishes it through `scripts/auth-list-publish.mjs`.
- **Pure decisions.** New pure `utils/` modules hold the rules: the sign-in detector, hold rules, live-media rules, breakage rules, snooze times, stats counters, report text and settings files. `CookieJarPolicy.decide` learns every Phase 2 reason.
- **Worker wiring.** New `worker/*.js` modules (`CJSnooze`, `CJHolds`, `CJLive`, `CJBreakage`, `CJBannersOff`, `CJStats`, `CJVisits`, `CJReport`) feed the policy input and write through `CJState`'s one writer.
- **`content.js`** stays read-only. It adds the login, auth-form, popup-evidence and live-session signals.
- **Pages.** The popup, Options and the full page show every reason with its actions. They write settings through one re-reading writer (`utils/settings.js`).

**Tech Stack:** As in Phase 1: Chrome MV3 classic scripts; vendored `@duckduckgo/autoconsent` 18.14.0 and `tldts` 7.6.4; Node 24 `node:test` + `vm`; Playwright 1.61 `launchPersistentContext`. The weekly job adds GitHub Actions with the `gh` CLI.

**Spec:** `docs/superpowers/specs/2026-12-04-do-no-harm-design.md`, as of commit f962e15. Section 6, item 2 is this plan's scope; sections 5.3 to 5.14 hold its requirements. Scenario names come from `docs/user-stories.md`; each story's "Check" names its test. The code this plan builds on is Phase 1's, described by its plan (`docs/superpowers/plans/2026-12-04-do-no-harm-phase-1.md`). R1 to R4 are spec 5.8's breakage rules. R29 and R50 to R58 are rulings from Phase 1's review: each is glossed where it appears, and anything else this plan needs from that review is quoted in place, so the plan stands alone.

## Decisions after review

The owner should read this section first. An independent review of this plan was ruled on before building; these rulings changed it.

- **Line endings.** This checkout converts to CRLF (`core.autocrlf=true`, no `.gitattributes`). Every byte comparison normalises `\r\n` to `\n` first: the golden tests, `--check`, and every manifest comparison. The generator writes LF. `syncManifest` splices the text of each `exclude_matches` array and keeps the manifest's own line endings. No `.gitattributes` is added: one would renormalise files this checkout already holds as CRLF and show them as changed (Tasks 1 to 3).
- **Removals (corrected PC5).** Story M2's Check stands as written. A host that fails DNS for 8 consecutive ISO weeks, and that no source lists, is dropped on the removal branch `bot/auth-removals`, which the bot never merges. The removal issue names the host, and so does the pull request summary when the owner opens that pull request (Task 3).
- **Live-session holds change nothing on the page.** A fullscreen element, a call or presenting removes no engine style; the spec says so since f962e15 (lines 259-260; stories A4, A5 and A7). The person's pause and snooze, sign-in holds and R4 still remove them (Tasks 9 and 12).
- **Cookie names for broken sites (corrected PC18).** A site marked "breaks repeatedly" keeps at most 10 cookie names, taken from the trip that made it repeat. They are kept only while it is marked, never come from a sign-in, live in session storage only for incognito, and are cleared by "Forget Cookie Jar's history". A single trip stores no names (Tasks 14 and 22).
- **The weekly job opens its own pull request; the owner merges every change (owner's decision, 2026-12-05).** The bot merges nothing, as spec 5.6 says ("Never auto-merged"): PC6 was declined. Task 3 builds the publish job (Steps 1 to 6) and the bot-opened pull request with CI dispatched on its branch (Step 7). The owner turns on "Allow GitHub Actions to create and approve pull requests" before the workflow's first run; while it is off, the job falls back to one issue with a compare link.
- **Phase 1 leftovers (R56 to R58).**
  - R56(1): a page check ends before its gate removes the engine style (Task 15).
  - R56(2): a prerendering page's top doc is kept at the 32-doc cap until the page is shown (Task 15).
  - R57: an engine report from a document whose policy is no longer active removes that document's engine styles (Task 9), except under a live-session or presenting hold (Task 12, PC26).
  - R58: a failed one-time copy into sync returns the local values just read, never the defaults (Task 17).

## Global Constraints

- **Platform.** Manifest V3, Chrome only. Permissions stay exactly: `cookies`, `activeTab`, `storage`, `tabs`, `scripting`, `webNavigation`, host `<all_urls>`. No `webRequest`, `alarms` or `notifications`. Phase 2 adds no permission: `chrome.windows`, `chrome.action.setTitle`, `webNavigation.onCreatedNavigationTarget` and `navigator.clipboard.writeText` from a popup click need none.
- **Chrome Web Store policy.** All logic ships in the package. Only data may ever be fetched.
  - The extension fetches nothing.
  - Only the weekly job fetches. It reads the URLs that `data/auth-providers.json` names, plus the Public Suffix List.
  - No implementer runs the generator against live sources (Task 1 seeds the first list offline).
- **Code style.**
  - Classic scripts with `'use strict'` and global IIFE namespaces (`const X = (() => {...})()`). The service worker loads them with `importScripts`.
  - Node scripts under `scripts/` are ES modules (`.mjs`), as in Phase 1. Only vendored engines are bundled, with esbuild.
  - Tests use `node:test` and `vm`.
  - Commits use conventional prefixes (`feat|fix|docs|build|chore|refactor|test|ci`).
  - The version stays `1.1.2`; the bump to 1.2.0 is Phase 3.
- **Packaging.** `scripts/package.mjs` ships an allow-list (`FILES`, `DIRS` in `scripts/ship-list.mjs`). New runtime files sit under `utils/` or `worker/`. `data/` and `scripts/` never ship.
- **Promises kept.** "No data collection", "no external API calls", "never signed out". The one action that signs a person out is "Clear this site's cookies and reload (signs you out)", and only the person chooses it.
- **Service worker lifetime.**
  - Listeners are registered synchronously at top level in `background.js`, each awaiting `CJState.ready`. That covers Phase 2's `webNavigation.onCreatedNavigationTarget` and `webNavigation.onCompleted`, `windows.onBoundsChanged` and `windows.onCreated` (and `windows.onFocusChanged` if Task 12 needs it), `tabs.onActivated` (Task 15, or Task 12 if its Step 3 needs it; Phase 1 registers none), and its content messages.
  - `chrome.storage.session` is lost on any extension reload.
  - One serialized writer applies every state change. Never call `CJState.update`, `CJTabs.updateTab` or `CJTabs.refreshBadge` inside a writer task.
  - All worker code reads time through `CJState.now()` and schedules with the global `setTimeout`. No expiry depends on a timer surviving: each one is checked when the record is read.
- **Bounded state (fix wave F1).**
  - Every Phase 2 addition to per-tab or per-site state has a cap, and the task that adds it includes a size test.
  - Phase 1's tab records hold at most 32 docs (`MAX_DOCS` in `worker/tabs.js`). Past that, idle docs go first; the tab's top document's doc, frame 0's and any doc at work are kept, and a sub-frame's doc exists only for an enabled engine init.
  - New per-tab state lives in its own session key, keyed by tab id and dropped when the tab closes. It never goes inside the `CJTabs` record.
  - Use the `CJTabs` API (`getTab`, `getTabs`, `updateTab`), never its storage layout.
- **Line endings.** Every byte comparison normalises `\r\n` to `\n` first. Generated files are written with LF. No task adds a `.gitattributes` (see "Decisions after review").
- **Incognito (D-19).** Every Phase 2 record made in incognito:
  - lives in session storage only;
  - is shown only in incognito contexts;
  - is purged when the last incognito window closes. Each task adds its keys to `CJLifecycle.onWindowRemoved`.
- **The page rule.** Cookie Jar never writes the site's own styles. It only adds or removes `style#autoconsent-*` and lets the engine click.
  - `content.js`, `utils/page-check.js`, `utils/login-signals.js` and `utils/live-detect.js` never write to the DOM. `test/lint-content.test.js` covers all four.
  - They never read a field's value beyond "is it non-empty".
- **Git.**
  - Base: Phase 1's head on `feat/do-no-harm`: its final fix wave (through fc10021) and the spec sync f962e15. Commit locally only; never push.
  - Stage files by name; never `git add -A` or `git add .`. The tree holds the owner's uncommitted deletions (`screenshots/stats-mockup.html`, `test-consent-banners.cjs`) and untracked `.claude/`, `.superpowers/` and `cookie-jar/`.
  - Leave `package.json`'s `test:integration` script alone (R53: it names `test-consent-banners.cjs`, which the owner deleted; the owner decides what happens to it).
- **GitHub.** Nothing is pushed or published.
  - The weekly workflow is written and tested locally only, through unit tests with an injected command runner. Its first real run is the owner's.
  - Repository settings are the owner's to change.
  - The bot merges nothing, as spec 5.6 says ("Never auto-merged"); the owner merges every change (PC6 declined, 2026-12-05).
- **"The ledger"** in a step means this phase's own progress ledger, kept by the executing process. Phase 1's ledger is not an input.
- **Phase 1 review findings M3, M4, M5, M8 and M9** are named "finding Mn" here, to keep them apart from the user stories M1 to M7. R51 ruled that all five land before 1.2.0 ships: Task 17 fixes M3, M5 and M8, Task 19 fixes M4, and Task 24 fixes M9.
- **Copy.** Spec 5.9's status texts and actions are verbatim. Task 4 pins them.
- **Tests never touch the network.** The generator's tests use fixtures under `test/fixtures/auth-gen/`. Scenarios use `*.test` hosts, the e2e server, and `context.route` for any outside URL.

### Planner's calls

Each is a gap or conflict in the spec, decided by the spec's intent and the owner's choices.

1. PC1 (settled; no call needed now): the carried-over entries are 1.1.2's 18 hosts and 9 suffixes, as spec line 635 says since f962e15.
2. Planner's call (PC2): `utils/auth-hosts.generated.js` holds data only. The spec's `CookieJarAuthHosts.match(url)` is `CookieJarSigninList.matchPage(url)`. Why: matching logic stays in a hand-written, unit-tested file, and generated code gets no line-by-line review.
3. Planner's call (PC3): host+path rules are not written to `exclude_matches`; only hosts and suffixes are. Why: on product hosts (facebook.com, github.com) `content.js` must still see logins (B5, B6), and the person keeps "Not signing in? Turn back on here".
4. Planner's call (PC4): the first list is seeded offline, from the prototype's live run of 2026-12-04, through the same guardrails. Committed generated files carry no timestamp; health counters, ETags and last-good results live in `auth-health.json` on `bot/auth-health`. Why: no live fetch during implementation, and an unchanged list then gives no diff and no weekly PR.
5. PC5 (corrected after review; ruled): after 8 consecutive weekly NXDOMAIN results (one per ISO week) and absence from every source, a host is dropped on the removal branch `bot/auth-removals`, which the bot never merges. The removal issue names it, and so does the pull request summary when the owner opens that pull request. The list the bot offers for additions keeps the host. Why: story M2's Check as written (story checks are binding, PC22), and the owner's "removals wait for the owner".
6. PC6 (declined by the owner, 2026-12-05): the bot never merges a list pull request, as spec 5.6 says ("Never auto-merged"). The owner chose bot-opened pull requests instead: the job opens the pull request and dispatches CI on its branch (Task 3, Step 7), and the owner reviews and merges every change. There is no auto-merge step.
7. Planner's call (PC7): "until tomorrow" ends at the next local 06:00 that is at least 1 hour away. End times show the short weekday when they are not today ("until Tue 06:00"). `SNOOZE` accepts only `now < until ≤ now + 30 h`. Why: the spec leaves "tomorrow" undefined, and a junk or skewed value must never snooze for good.
8. Planner's call (PC8): a new content message, `POPUP_EVIDENCE {kind: 'auth-field' | 'activation'}`, carries a sign-in popup's in-page evidence. Any top frame sends it, once per document per kind; the worker ignores it from a tab that is not a recorded popup. Why: two of the spec's four kinds of popup evidence are visible only in the page, C2's "Pay" click needs one, and a popup whose page sets COOP has no `window.opener`.
9. Planner's call (PC9): `AUTH_FORM.actionSite` carries the action URL's hostname, and the worker reduces it to the site before storing it. Why: `content.js` has no public-suffix list.
10. Planner's call (PC10): Phase 1 found that "content scripts never run in excluded sign-in frames, so typing inside an embedded sign-in iframe is not seen by the input check". `GET_INPUT_STATE` gains `focusInChildFrame`, and focus inside a child frame that Cookie Jar cannot reach counts as typing. Why: it errs toward leaving the banner alone.
11. Planner's call (PC11): `LIVE_STATE` carries `{active, kinds, display}`. `content.js` scans once when it starts (re-injection included), at each live signal, and 1, 5 and 15 s after a trusted `pointerdown`, or after an Enter or Space `keydown` whose target is not editable. A new activation replaces the pending schedule. Light-DOM media are found with `querySelectorAll`; only the walk through open shadow roots and `allow`-granted frames is bounded, to 2,000 elements. Why: the worker needs `display` for `presenting`. Without observers (D3), this still sees a call that starts after "Join", and typing in an editor such as HackerRank's never starts a scan.
12. Planner's call (PC12): `autoPauses[site]` becomes `{standDown?, banners?}`, and reads accept Phase 1's `{kind: 'banner', ...}` as `banners`. Why: strikes count per kind, and both kinds can apply at once.
13. Planner's call (PC13): `RESET_SITE` keeps the automatic pause. It clears every cookie of the tab's top site in its store (all partitions under it), then reloads the tab. Why: a site still looping while paused needs a clean start. Turning Cookie Jar back on with R2 cooled down could loop with no protection.
14. Planner's call (PC14): "Keep paused" writes nothing. The first `GET_SITE_STATUS` that shows an automatic reason stamps `shownAt`; after that, the popup drops "Keep paused" and keeps "Turn back on". Why: spec 5.8 says "the popup keeps the explanation until it has been shown once".
15. Planner's call (PC15): R50 (Phase 1's ruling that R4 cannot see a page blanked by a cosmetic hide) asked to consider a "blank after hide" verdict. It is a third R4 verdict, reported as `auto-page-covered`, with no new reason or copy. Why: it closes that gap with copy people already see.
16. Planner's call (PC16): visit scoping covers only deletions decided by the mode step. The person's patterns, chips and age rule stay real-time. The 24-hour limit is checked when events arrive. The full startup sweep runs only when session storage holds no visit state. Why: the person's own rules beat the default, there is no `alarms` permission, and a worker restart is not a new session.
17. Planner's call (PC17): stats keep today's 24 hourly counts for the Today chart. The periods become Today, Week, Month and "Last 90 days"; Year is dropped. Why: 90-day retention makes "Year" untrue, and the line chart needs hours.
18. PC18 (corrected after review): names of deleted cookies, for a report, live in `session.diagnostics`, beside the tab's counts by category and rule: at most 40 sanitised names per tab, each kept 10 minutes, never in the tab record. Local and sync storage hold no per-site list of cookie names (B13), with the one exception spec 5.8 makes: a site marked "breaks repeatedly" keeps at most 10 names (see "Decisions after review"). Why: a report must be able to offer names; F1 keeps tab records small; and a ring of one event per deletion would push the engine events out.
19. Planner's call (PC19): the report's "What happened" is an optional text field in the preview (empty: "(not given)"), and the URL carries `what-happened` too. Two new messages carry the routes:
    - `OPEN_REPORT` opens GitHub or the full page with exactly the previewed fields;
    - "Send privately" passes the text through `session.reportDraft`, which the full page takes once with `TAKE_REPORT_DRAFT`.

    Why: the field order names "what happened" without saying who writes it. A URL would leave the text in history, and what is sent must be what was previewed.
20. Planner's call (PC20): an exact-name floor override is stored in `customRules.floorOverrides` (exact names, at most 50) and checked before the floor. The typed-pattern preview (B11) joins the import-preview task. Why: spec 5.5 needs a stored confirmation, and section 6 assigns the pattern preview to no phase.
21. Planner's call (PC21): pages write settings through `CookieJarSettings` (re-read, apply the change, write that one key), with no new worker message. While "Apply automatically" is off, the tracker and site-preference rows show as inactive. Phase 1 found that "the cookie rows show and toggle while Options' autoApply is off, where they change nothing". Why: D-26's rule with the smallest change to three pages, and rows must not look active when they act on nothing.
22. Planner's call (PC22): story checks that no Phase 1 task built join the task that owns their code:
    - `hold-after-init` and `silent-bounce` (Task 9);
    - `incognito-state` (created in Task 9, extended by Tasks 12, 14, 18, 19 and 20);
    - `update-mid-session` (Task 12);
    - `popup-prefs` and `pause-frame-spread` (Task 16);
    - `settings-consistency` (Task 17);
    - `legit-consent-ui` (Task 18);
    - `state-store` and the `blockedLog` part of `storage-migration` (Task 19);
    - `cookie-check-login` (Task 20);
    - `no-network`, `extension-probe` and `popup-offline-fonts` (Task 24).

    `get-cookies` is built already: Phase 1's `test/cookie-wiring.test.js` has "GET_COOKIES carries no values". Why: each story's Check is binding, and Phase 1 left the others unbuilt.
23. Planner's call (PC23): `AUTH_FORM` counts only from the top frame, as `LOGIN_SUBMIT` does in the spec. Why: hidden frames are the abuse path that B12 names, and SAML and WS-Federation auto-posts run in the provider's top frame.
24. Planner's call (PC24): when a sign-in hold ends, by Turn back on or by expiry, the site's open tabs get the same re-application as `APPLY_PREFS`. Expiry is caught by a timer while the worker runs, and at the next read. Why: B13 needs trackers set during a hold deleted after it, and nothing else deletes a cookie that is not set again.
25. Planner's call (PC25): two messages gain fields.
    - `TURN_BACK_ON` also takes `{site, incognito, reason: 'site-banners-off-by-you'}`, so the full page can act without a tab.
    - `CHOOSE_AGAIN` carries `tabId` with `site`, because the tab gives the cookie store.

    Why: spec 5.12's shapes (`{tabId, reason}`, `{site}`) leave out what the full page and the store need.
26. Planner's call (PC26): R57's removal (an engine report from a document whose policy is no longer active) skips a document whose only reasons are `live-session` or `presenting`. Why: since f962e15, spec 5.3 says a live-session hold changes nothing on the page.
27. Planner's call (PC27): there is one removal branch, `bot/auth-removals`, rebuilt each run while any proposal stands. It holds that run's full list minus every standing proposal. Why: a removal can wait weeks for the owner; a fixed branch stays current with `master`, never undoes an addition, and gives the issue one stable compare link.
28. Planner's call (PC28): "never from a sign-in" (spec 5.8) means a trip stores no names when a sign-in hold, or a sign-in URL commit, touched the site within the trip's 2-minute window. Why: those are the moments when the names deleted could belong to someone's sign-in.
29. Planner's call (PC29): two small Phase 1 findings fixed in Task 4 need a direction. A missing or non-finite `now` keeps every timed record applying, and a status text with no site says "this site". Why: the first fails toward standing down, and the second toward readable copy.
30. Planner's call (PC30): re-injection also reaches an `about:blank` or `about:srcdoc` frame whose parent frame passes `runsIn`. Why: the manifest's `match_about_blank` covers those frames at page load, and re-injection should reach the same frames as the manifest, no more and no fewer.
31. Planner's call (PC31): if removing 1.1.2's stylesheet at update works (Task 25), it still changes no tab record: the `!` mark and `needsReload` stay until the tab reloads. Why: `removeCSS` cannot say whether a sheet was there, and the tab may also hold 1.1.2's inline hides, which only a reload clears; a stale mark costs one reload, while a wrongly cleared one leaves a page hidden.

### Values the spec leaves to the builder (section 8), fixed here

- **Per-tab hold budget:** 4 newly held sites per 10 minutes. `relatedSites` keeps at most 4 per URL. An `AUTH_FORM` report waits at most 5 minutes for its commit.
- **Heartbeat:** `LIVE_STATE` repeats every 10 s while active. A frame's report expires 30 s after its last heartbeat. The worker keeps heartbeats in memory and writes `session.live` only when a frame's `active`, `kinds` or `display` changes, or at most every 20 s to refresh `at`.
- **Page-check load wait:** up to 60 s for `complete`, asked every 500 ms for the first 10 s, then every 2 s. No sample is taken before `complete`.
- **Breakage records:** `local.breakage` keeps at most 500 sites, the least recently used dropped first. A tab window's `acted` keeps the last 2 minutes only.
- **Report diagnostics, per tab:** the last 50 events; deletion counts by category and rule in 1-minute buckets for 10 minutes; at most 40 cookie names, each kept 10 minutes. Deletions are written at most every 5 s.
- **Payment signals** that exclude a redirect chain from R2(b): parameters `PaReq`, `PaRes`, `creq`, `cres`, `threeDSSessionData`, `MD` (with `PaReq` or `PaRes`), `payment_intent`, `token=EC-*`, and the path `/checkoutnow`.
- **First commit after a session restore or a tab discard:** the tab's record has no earlier top commit, or Chrome reported `discarded: true` for the tab since its last commit.
- **Popup driving and fixtures:** as in Phase 1. The popup opens as a page in an inactive tab of the same window, and fixtures are plain HTML under `test/e2e/fixtures/`. Dynamic answers come from the server's `/_/` routes (Task 9).
- **Runtime budget:** a wait that only has to outlast an internal timer uses that timer plus 5 s; long holds use `shiftClock`. If the suite takes more than 5 minutes, CI shards it (Task 24).
- **Copy edits:** end times use the spec's 24-hour `HH:MM`. Task 4 pins the new notes.

### Storage added by this plan

| Area | Key | Owner | Shape |
|---|---|---|---|
| sync | `bannersOffSites` | Task 18 | sites (`string[]`) |
| local | `snoozeUntil` | Task 5 | epoch ms |
| local | `autoPauses` (reshaped), and session `incognitoAutoPauses` | Task 14 | `{[site]: {standDown?, banners?}}` |
| local | `breakage` | Task 14 | `{[site]: SiteRecord}` (500 sites, LRU; `names` only while marked "breaks repeatedly") |
| local | `answered`, `unsyncedBannersOff` | Task 18 | `{[site]: {platform, at}}` (500, LRU); `string[]` |
| local | `stats` | Task 19 | `{format, days, today}` (replaces `blockedLog`) |
| session | `holds`, `holdSuppress` | Task 9 | `{regular, incognito}` halves |
| session | `live` | Task 12 | `{tabs, presenting}` |
| session | `breakageTabs`, `incognitoBreakage` | Task 14 | `{[tabId]: TabWindow}`; `{[site]: SiteRecord}` |
| session | `incognitoBannersOff`, `incognitoAnswered` | Task 18 | as the regular ones |
| session | `incognitoStats` | Task 19 | as `stats` |
| session | `visits` | Task 20 | `{regular, incognito}` halves |
| session | `diagnostics`, `reportDraft` | Task 21 | `{[tabId]: {events: Event[≤50], counts, names: [{name, at}] (≤40)}}`; `{text, at}` |

## Review Focus

1. **A worker restart in the middle of a sign-in, a call or a breakage window.** Chrome stops an idle MV3 worker after 30 s. Expected: the hold, the live hold and the half-counted reloads all survive, and the next event acts on them. Tests:
   - Task 9 Step 1, `a worker restart keeps every hold`;
   - Task 12 Step 1, `a worker restart keeps the live hold until heartbeats resume or it expires`;
   - Task 14 Step 1, `two reloads, a worker restart, then a third reload still trips R1`.
2. **Hostile or malformed URLs on every commit.** Examples: bad percent-encoding, a 64 KB query, 10 levels of nested return URLs, and `data:`, `blob:` and `chrome-error:` schemes. Expected: the detector never throws, takes under 50 ms, and returns at most 4 related sites. Test: Task 6 Step 1, `hostile URLs return in bounds and never throw`.
3. **A session-storage write that fails** (quota, F1) just as a hold starts. Expected: the hold still applies to pages and cookies and is written at the next change; nothing is dropped silently. Test: Task 9 Step 1, `a failed session write never drops a hold`.
4. **Junk in stored or synced values**, from another device, another version or a hand-edited import. Examples: `snoozeUntil` as a string or far in the future, `bannersOffSites` holding URLs and public suffixes, `autoPauses` in Phase 1's shape. Expected: valid entries apply, the rest are ignored, and nothing throws. Tests:
   - Task 5 Step 1, `activeUntil ignores junk: null, "x", NaN, the past, and more than 30 h ahead`;
   - Task 14 Step 1, `Phase 1's banner record still reads and expires`;
   - Task 18 Step 1, `junk in bannersOffSites reads as valid sites only`.
5. **"Until tomorrow" near midnight and across a daylight-saving change.** Expected: the snooze ends at the 06:00 the person means, and the popup shows that time, with the weekday when it is not today. Tests: Task 5 Step 1, `untilFor: 1 h and 3 h ahead; tomorrow is the next local 06:00 at least 1 h away` and `until tomorrow across a DST change ends at 06:00 local`.

---

### Task 1: Sign-in provider data and the generator

**Files:**
- Create: `data/auth-providers.json`, `scripts/gen-auth-hosts.mjs`, `test/gen-auth-hosts.test.js`, `data/auth-hosts.generated.json` (Step 5)
- Create fixtures in `test/fixtures/auth-gen/`: `providers.json`, `psl.dat`, `responses.json`, `dns.json`, `previous.json`, `health.json`, `expected.json`, `expected-summary.md`
- Modify: `package.json` (add script `"gen:auth": "node scripts/gen-auth-hosts.mjs"`)

**Interfaces:**
- Consumes:
  - the prototype `.superpowers/research/2026-12-04/artifacts/auth-discovery/gen/gen-idp-list.mjs`. Port its PSL parser, `getJson`, `canary`, `dnsState`, `admit`, and the FedCM and M365 readers;
  - its `providers.json`, which seeds the data file;
  - the 18 hosts and 9 suffixes in `utils/signin-list.js` (PC1).
- Produces:
  - **`data/auth-providers.json`:**
    ```
    { format: 1,
      carried: { hosts: [18], suffixes: [9] },   // suffixes without the leading dot
      providers: [{ id, entityDomains, discovery, fedcm, canaries, staticHosts, suffixes,
                    productHosts, pathRules: [{ prefixes, regex? }], hostSuffixes,
                    m365?: { instances, endpointSetIds } }] }
    ```
    - It holds the prototype's 28 providers minus `legacy-dead-entries-for-health-demo`, which moves to the fixtures.
    - Microsoft's `m365.endpointSetIds` is `[56, 97, 116]`, and the prototype's keyword `urlFilter` is dropped.
    - It is the only source of path-rule regexes. Nothing fetched ever becomes a regex.
  - **`data/auth-hosts.generated.json`** (sorted; no timestamp; LF line endings):
    ```
    { format: 1, carried: { hosts, suffixes },
      hosts: [{ host, providers }], suffixes: [{ suffix, providers }],
      pathRules: [{ host? | suffix?, prefixes, regex?, providers }] }
    ```
    A carried entry is never repeated in `hosts` or `suffixes`.
  - **`auth-health.json`** (written where `--health-out` says; it lives on branch `bot/auth-health`):
    ```
    { format: 1, hosts: { [host]: { nx, nxWeek, lastOk, proposedAt } },
      sources: { [url]: { etag, lastModified, lastGood } } }
    ```
    `nxWeek` is the ISO week (`2026-W50`) of the last NXDOMAIN counted.
  - **Exports of `scripts/gen-auth-hosts.mjs`:**
    - `isHostname(text)` is true only for a lowercase name of 2 to 253 characters whose labels are 1 to 63 of `[a-z0-9-]`, neither starting nor ending with a hyphen. A name with other characters must arrive in punycode (`xn--`). It runs on every candidate before anything is written anywhere.
    - `parsePsl(text)` returns `{isPublicSuffix(host), registrable(host)}`. `bundledPsl()` gives the same API from `tldts` and is used when `--psl` is absent.
    - `admit(candidate, provider, psl, coveredSuffixes)` returns `{kind: 'host' | 'suffix' | 'path' | 'dropped' | 'review', entry?, why?}`. A candidate that fails `isHostname` goes to review as "not a hostname".
    - `generate({data, psl, fetchers, previous, health, today})` resolves to `{list, removals, health, summary}`.
      - `removals` is `null`, or the list minus every standing proposal (PC27).
      - `summary` is `{added, notProduced, proposals, crossed, review, problems, carriedNx}`. `proposals` lists every standing proposal with its `nx` and `lastOk`; `crossed` only those proposed this run.
      - `fetchers` is `{json(url, {etag, lastModified}), dns(host), head(url)}`. `json` and `head` resolve to `{status, body?, etag?, lastModified?}`; `dns` resolves to `'ok' | 'nxdomain' | 'transient'`.
    - `renderSummary(summary, list)` returns markdown with these sections: "Added", "No longer produced (kept)", "Removal proposals (waiting for the owner)", "Needs review", "Source problems", "Carried-over hosts that fail DNS (kept)". Candidates under "Needs review" are shown as inline code, with any backtick removed.
    - `renderRemovalSummary(summary)` returns the removal branch's markdown: "Removed on this branch: 8 or more weekly DNS failures, and no source lists it", with each host, its weeks of failure and its last good date.
    - `liveFetchers()` uses Node `fetch` with `AbortSignal.timeout(15000)`, `redirect: 'manual'` for canaries, and `dns.promises.resolve`. `ENOTFOUND` is `'nxdomain'`; `ENODATA` is `'ok'` (the name exists); any other error is `'transient'`. Its User-Agent is `CookieJar-auth-list-bot (+https://github.com/jonathannnty/cookie-jar)`.
    - `offlineFetchers(dir)` answers from `responses.json` and `dns.json`.
  - **CLI:**
    ```
    node scripts/gen-auth-hosts.mjs [--live | --offline <dir> | --seed <prototype.json>]
      [--psl <file>] [--previous <file>] [--health <file>] [--health-out <file>]
      [--summary <file>] [--crossed <file>] [--removals-out <dir>] [--write]
    ```
    - Without `--write` it prints the summary and writes nothing.
    - It exits 0, or 2 when the size cap is passed (nothing is written).
    - `--crossed` writes the newly proposed hosts as a JSON array, for Task 3.
    - `--removals-out <dir>` writes, when any proposal stands, `<dir>/data/auth-hosts.generated.json` (the `removals` list) and `<dir>/summary.md` (`renderRemovalSummary`); otherwise nothing. Task 2 adds the module and the manifest.
    - Every file is written with LF line endings.

- [ ] **Step 1: Write the failing tests and hand-write the expected files.** Write `expected.json` and `expected-summary.md` by hand, before any generator code exists, from what the fixtures hold. A golden written from the generator's own output would prove nothing. The fixtures use `today = 2026-12-07` (ISO week 2026-W50) and hold:
  - **carried:** hosts `login.carried.test` and `dead.carried.test`; suffix `carried-idp.test`;
  - **hosts:** `login.alpha.test` (provider `alpha`, from its discovery document), `id.delta.test` (`delta`, from its FedCM file; its DNS answers `ENODATA`), and `gone.example.test` (`legacy-dead-entries-for-health-demo`, from `previous.json` only);
  - **suffixes:** `beta-idp.test` (`beta`);
  - **path rules:** `{host: 'www.gamma.test', prefixes: ['/dialog/oauth']}` and `{suffix: 'web.test', prefixes: ['/__/auth/']}`, both `gamma`. `psl.dat` lists `web.test` and `co.test` as public suffixes;
  - **needs review:** `http://login.alpha.test/authorize` (not https), `login.evil.test` (outside entity domains), `co.test` (public suffix), and as "not a hostname": `*.evil.test`, `a.okta.com/*`, `okta.com:443` and `x".alpha.test`;
  - **dropped:** `tenant.beta-idp.test` (under `beta-idp.test`) and `sso.carried-idp.test` (under a carried suffix);
  - **health:** `gone.example.test` has `nx: 7` and `nxWeek: '2026-W49'` and answers NXDOMAIN, so it is proposed and crossed; `dead.carried.test` answers NXDOMAIN and is listed as a carried host that fails DNS;
  - **source problems:** `https://beta.test/.well-known/openid-configuration` answers 503, so `health.json`'s last good copy is used.

  Then the tests, in `test/gen-auth-hosts.test.js`, all offline:

```js
test('admit: https only; a public suffix or a host outside entityDomains goes to review; product hosts become path rules; suffix-covered hosts are dropped', () => {
  // 'http://login.x.test/authorize' -> review 'not https'; 'co.uk' -> review 'public suffix'
  // 'login.evil.test' for entityDomains ['x.test'] -> review 'outside entity domains'
  // productHosts 'www.facebook.com' -> path rule; 'acme.okta.com' with suffix 'okta.com' -> dropped
  // hostSuffixes 'web.app' (a public suffix) -> path rule { suffix: 'web.app', prefixes: ['/__/auth/'] }
});
test('isHostname: *.evil.test, a.okta.com/*, okta.com:443, a name with a quote, upper case and raw Unicode are refused before anything is written', () => {});
test('only the data file gives path rules a regex; nothing fetched becomes one', async () => {});
test('generate keeps every carried and every previous entry: the list it writes never drops one', async () => {});
test('an offline run over the fixtures gives expected.json and expected-summary.md, compared with \\r\\n normalised to \\n', async () => {});
test('M2: 7 weekly DNS failures keep the host; the 8th, with no source listing it, drops it from the removal list and names it in the removal summary; a host any source still lists is never dropped', async () => {});
test('NXDOMAIN counts once per ISO week: a second run in the same week adds nothing; ENODATA counts as alive', async () => {});
test('a host that answers again clears its proposal; 8 more failing weeks propose it again', async () => {});
test('--removals-out writes the list minus every standing proposal and its summary; nothing when none stands', async () => {});
test('a timeout, 403, 429 or 5xx is inconclusive: last good is used, nx does not move, the problem is listed', async () => {});
test('a carried host that fails DNS is listed under "Carried-over hosts that fail DNS (kept)" and never proposed', async () => {});
test('requests send the stored ETag and Last-Modified; a 304 reuses lastGood', async () => {});
test('Microsoft endpoint sets are read by id only: a CDN suffix from another set never enters the list', async () => {});
test('the size cap (400 hosts, 100 suffixes, 100 path rules) stops the run with exit code 2 and writes nothing', async () => {});
test('two runs over the same inputs write byte-identical files, with LF line endings', async () => {});
test('only URLs named in the data file are fetched, with the bot User-Agent and a 15 s timeout', async () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/gen-auth-hosts.test.js` gives FAIL.
- [ ] **Step 3: Implement the generator.** Port the prototype and apply spec 5.6 and section 4.1 of `.superpowers/research/2026-12-04/reports/auth-discovery.md`:
  - **Admission:**
    - `isHostname` first, on every candidate from every source;
    - https only, and never a public suffix;
    - the registrable domain must be inside the provider's `entityDomains`, or the entry goes to review;
    - `productHosts` and `hostSuffixes` become path rules only;
    - hosts under a carried or generated suffix are dropped;
    - customer tenants are never enumerated.
  - **Health:**
    - `ok` sets `nx = 0` and `lastOk = today`, and clears `proposedAt`;
    - `nxdomain` adds 1 to `nx` and sets `nxWeek`, unless `nxWeek` is already this ISO week;
    - `transient` changes nothing.
  - **Removal proposals (PC5, PC27):**
    - a host is proposed when `nx >= 8` and no source produced it this run;
    - carried hosts are never proposed, only reported;
    - `proposedAt` is set only the first time, which is what puts the host in `crossed`;
    - the list `generate` returns keeps every proposed host. Only `removals` drops them.
- [ ] **Step 4: Run**: `node --test test/gen-auth-hosts.test.js` gives PASS.
- [ ] **Step 5: Seed the first list offline (PC4).**
  - Run `node scripts/gen-auth-hosts.mjs --seed .superpowers/research/2026-12-04/artifacts/auth-discovery/gen/idp-list.generated.json --write`. The seed's entries enter as candidates from source `seed`, through the same `admit`.
  - Check the printed summary:
    - under "Needs review": `msauth.net`, `msftauth.net`, `msauth.cn`, `msftauth.cn`, and the `msauthimages`/`msftauthimages` suffixes (outside Microsoft's entity domains);
    - in the list: `login.microsoft.com`, `login.microsoftonline.us`, `login.partner.microsoftonline.cn`, `secure.login.gov`, `api.id.me`, and the suffixes `b2clogin.com` and `ciamlogin.com`.
  - `.superpowers/` is untracked. The seed is read once, here; no test, fixture or script default may point into it.
- [ ] **Step 6: External facts this task cannot verify** (the weekly job verifies them; never fetch them here). These are the providers' current discovery URLs and FedCM files, and the M365 endpoint set ids 56, 97 and 116 (Worldwide, USGovGCCHigh, China). Record that in the commit body.
- [ ] **Step 7: Commit**

```bash
git add data/auth-providers.json data/auth-hosts.generated.json scripts/gen-auth-hosts.mjs package.json test/gen-auth-hosts.test.js test/fixtures/auth-gen/providers.json test/fixtures/auth-gen/psl.dat test/fixtures/auth-gen/responses.json test/fixtures/auth-gen/dns.json test/fixtures/auth-gen/previous.json test/fixtures/auth-gen/health.json test/fixtures/auth-gen/expected.json test/fixtures/auth-gen/expected-summary.md
git commit -m "feat: generate the sign-in provider list from curated data, with guardrails and liveness counters"
```

---

### Task 2: The generated list at runtime: three tiers, page rules, manifest sync

**Files:**
- Modify:
  - `scripts/gen-auth-hosts.mjs`: `--write` also renders the module and the manifest; add `--render` and `--check`;
  - `utils/signin-list.js`;
  - `manifest.json`: both content scripts' `exclude_matches`, regenerated;
  - `background.js`: `importScripts` gains `utils/auth-hosts.generated.js` right before `utils/signin-list.js`;
  - `test/policy.test.js` and `test/status-copy.test.js`, whose `loadScripts` lists name `utils/signin-list.js`: add the generated file before it. Worker tests load `background.js`'s `importScripts` through `test/helpers/load.js` and need no change.
- Create: `utils/auth-hosts.generated.js` (generated), `test/auth-hosts.test.js`, `test/manifest-sync.test.js`

**Interfaces:**
- Consumes: Task 1's list format and CLI.
- Produces:
  - **`CookieJarAuthHosts`** (generated; data only; frozen):
    ```
    { carried: { hosts, suffixes }, hosts: string[], suffixes: string[],
      pathRules: [{ host?, suffix?, prefixes, regex? }] }
    ```
  - **New generator exports:**
    - `excludeMatches(list)` returns `string[]`: first the carried hosts as `https://<host>/*` and the carried suffixes as `*://*.<suffix>/*` (today's 27, in today's order), then the generated hosts and suffixes in the same two forms, sorted. Path rules are not written (PC3).
    - `renderModule(list)` returns the module's text: a fixed header, then data written only as `JSON.stringify` output. No string from the data appears anywhere else.
    - `syncManifest(manifestText, patterns)` splices the text of each content script's `exclude_matches` array. It finds each array's span in the text and replaces only that span, keeping every other byte: the manifest's own line endings and its spacing (such as `"16":  "icons/icon16.png"`). It never re-serialises the manifest.
  - **`--write`** and **`--removals-out`** also write the module and the manifest (the removal variant's go under `<dir>/utils/` and `<dir>/manifest.json`).
  - **`--render`** rewrites the module and the manifest from the committed `data/auth-hosts.generated.json`. **`--check`** exits 1 when either is stale, else 0. Both compare with `\r\n` normalised to `\n`.
  - **`CookieJarSigninList`** (PC2):
    - `isProviderHost(host)`: true for a carried or generated host, or a host under a carried or generated suffix. These are exactly the pages the manifest keeps Cookie Jar's scripts out of.
    - `matchPage(url)` returns `null | {tier: 'carried' | 'generated' | 'path'}`. A path rule matches when the host is equal (or under the suffix) and the path starts with a prefix or matches the regex.
    - `protectsCookieDomain(domain)` works in three tiers (spec 5.6):
      1. carried entries keep 1.1.2's code exactly: the host or any parent of it is protected;
      2. a generated host protects only itself; a generated suffix protects tenants strictly under it;
      3. path rules protect nothing.

- [ ] **Step 1: Write the failing tests.**

`test/auth-hosts.test.js`:

```js
test('B4: the list has login.microsoft.com, *.b2clogin.com, *.ciamlogin.com, login.microsoftonline.us and login.partner.microsoftonline.cn', () => {});
test('B8: secure.login.gov and api.id.me are listed', () => {});
test('no keyword-filter CDN suffix is listed: msauth.net, msftauth.net', () => {});
test('three tiers: google.com and microsoft.com stay protected; secure.login.gov protects itself, not login.gov; contoso.b2clogin.com yes, b2clogin.com no; facebook.com no', () => {});
test('matchPage: www.facebook.com/dialog/oauth and x.web.app/__/auth/handler are tier path; www.facebook.com/ is null; accounts.google.com is tier carried', () => {});
test('isProviderHost follows the manifest exactly: every excluded host or suffix, and nothing else', () => {});
```

`test/manifest-sync.test.js`:

```js
test("both content scripts' exclude_matches equal excludeMatches(data/auth-hosts.generated.json)", () => {});
test('utils/auth-hosts.generated.js equals renderModule(data/auth-hosts.generated.json)', () => {});
test('--check exits 1 when the manifest or the module is stale, and 0 when both are in step', () => {});
test('a generated file stored with CRLF line endings passes --check', () => {});
test('a manifest with CRLF line endings keeps them after a sync', () => {});
test('syncManifest leaves every byte outside the two exclude_matches arrays as it was', () => {});
test('renderModule writes the data only as JSON.stringify output', () => {});
test('background.js imports utils/auth-hosts.generated.js just before utils/signin-list.js', () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/auth-hosts.test.js test/manifest-sync.test.js` gives FAIL.
- [ ] **Step 3: Implement**, then run `node scripts/gen-auth-hosts.mjs --render`. In the diff, `manifest.json` changes only inside the two `exclude_matches` arrays, and keeps its line endings.
- [ ] **Step 4: Run all tests**: `npm test && npm run test:e2e` gives PASS. No fixture host is on the list, so the scenarios must not change.
- [ ] **Step 5: Commit**

```bash
git add scripts/gen-auth-hosts.mjs utils/auth-hosts.generated.js utils/signin-list.js manifest.json background.js test/auth-hosts.test.js test/manifest-sync.test.js test/policy.test.js test/status-copy.test.js
git commit -m "feat: the extension reads the generated sign-in list in three tiers; the manifest's exclusions follow it"
```

---

### Task 3: The weekly refresh job

The bot never merges (spec 5.6, "Never auto-merged"; PC6 declined by the owner, 2026-12-05). Steps 1 to 6 build the job and its publish step. Step 7 makes the bot open its own pull request, as the owner chose; the owner merges every change.

**Files:**
- Create: `.github/workflows/refresh-auth-list.yml`, `scripts/auth-list-publish.mjs`, `test/auth-list-publish.test.js`, `test/refresh-workflow.test.js`
- Create fixtures in `test/fixtures/auth-gen/`: `summary.md` (a sample list summary) and `crossed.json`, which holds `["gone.example.test"]`
- Modify: `scripts/gen-auth-hosts.mjs` (`--out`), `test/gen-auth-hosts.test.js`

**Interfaces:**
- Consumes:
  - the generator, run in the `generate` job as `--live --psl .cache/psl.dat --previous data/auth-hosts.generated.json --health .cache/auth-health.json --health-out out/auth-health.json --summary out/summary.md --crossed out/crossed.json --removals-out out/removals --write`;
  - `npm test` and `npm run test:e2e`.
- Produces:
  - **Generator `--out <dir>`.** With it, `--write` writes the three list files under `<dir>` (same relative paths) instead of in place. Step 4's dry run uses it.
  - **The artifact `auth-list`.** The `generate` job uploads it and the `publish` job downloads it:
    - `list/`: `data/auth-hosts.generated.json`, `utils/auth-hosts.generated.js` and `manifest.json`, copied after the tests passed on them;
    - `removals/`: the same three files plus `summary.md`, only when a proposal stands (PC27);
    - `auth-health.json`, `summary.md` and `crossed.json`.
  - **Exports of `scripts/auth-list-publish.mjs`.** It imports only `node:` modules: it never loads the generator or anything from `node_modules`.
    - `checkArtifact(dir, repoRoot)` resolves to `{ok, problems: string[]}`. It is `ok` only when:
      - the artifact holds nothing but the paths above;
      - each list variant differs from the checkout in those three files only;
      - each variant's `manifest.json` differs from the checkout's only inside the `exclude_matches` arrays;
      - every host and suffix in each variant's data file passes a strict hostname check (the generator's `isHostname` rule, copied here, not imported);
      - `auth-health.json` and `crossed.json` parse, and a non-empty `crossed.json` comes with a `removals/` variant.

      Every comparison normalises `\r\n` to `\n` first.
    - `planPublish({listChanged, crossed, proposals, removalsChanged, today, openListIssue, openRemovalIssue})` (pure) returns `Step[]`. A step is one of:
      - `{do: 'label', name}`;
      - `{do: 'push-health'}`: one commit holding only `auth-health.json` on `bot/auth-health`, when it changed;
      - `{do: 'push-branch', branch, from: 'list' | 'removals'}`: one commit of exactly the variant's three files on top of `master`, as `github-actions[bot]`, then a force-push. The subject is `chore: refresh the sign-in provider list (YYYY-MM-DD)`, or `chore: propose removing hosts that no longer resolve (YYYY-MM-DD)`. The body is the variant's summary, so a pull request opened from the compare link starts with it;
      - `{do: 'issue', kind: 'list' | 'removal', number, title, bodyFile}`, where `number` is null for a new issue.
    - `runPublish(steps, {exec, repo})` resolves to `{outcome: 'none' | 'issue'}`. It runs `git` and `gh` through `exec(cmd, args)`, which resolves to `{code, stdout, stderr}`. Any failure rejects, and the job fails.
  - **CLI:** `node scripts/auth-list-publish.mjs --artifact <dir> [--dry-run]`.
    - It runs `checkArtifact` first, and exits 1 on any problem before any command runs.
    - It reads `GITHUB_REPOSITORY`, and the open issues with `gh issue list --label <label> --state open --json number`.
    - Pushes go through the credential helper that `gh auth setup-git` installs. No token appears in a URL or in any argument.
    - `--dry-run` prints the steps and runs nothing.
  - **Branches and labels.** `bot/auth-list-YYYYMMDD` (UTC date); `bot/auth-removals` (PC27); `bot/auth-health`, which holds only `auth-health.json`. Labels: `auth-list` and `auth-list-removal`.
  - **Issue texts.**
    - The list issue (one open at a time, updated in place) begins: "The weekly job refreshed the sign-in provider list and its tests passed. Branch `bot/auth-list-YYYYMMDD` is ready for review: https://github.com/jonathannnty/cookie-jar/compare/master...bot/auth-list-YYYYMMDD?expand=1". The summary follows.
    - The removal issue is opened, or the open one updated, when a host first crosses the threshold; its body is refreshed whenever `bot/auth-removals` changes. It lists each standing proposal with its weeks of DNS failure and its last good date, links https://github.com/jonathannnty/cookie-jar/compare/master...bot/auth-removals?expand=1, and says: "Removals wait for the owner. The bot never merges this branch; a pull request opened from it names the same hosts in its summary."
  - **Workflow `refresh-auth-list.yml`:**
    - triggers: `schedule: [{cron: '23 5 * * 1'}]` and `workflow_dispatch`;
    - top-level `permissions: {}`, and `concurrency: {group: refresh-auth-list, cancel-in-progress: false}`;
    - both jobs carry `if: github.repository == 'jonathannnty/cookie-jar'`.
  - **Job `generate`:** `permissions: {contents: read}`, `timeout-minutes: 45`. Its steps, in order:
    1. `actions/checkout@v7` with `fetch-depth: 0` (it brings `origin/bot/auth-health`) and `persist-credentials: false`;
    2. `actions/setup-node@v7`, Node 24, `cache: npm`;
    3. `npm ci`;
    4. `.cache/auth-health.json` from `git show origin/bot/auth-health:auth-health.json`, or `{"format":1}` when the branch does not exist;
    5. `curl -fsS --max-time 15 -A "<bot UA>" -o .cache/psl.dat https://publicsuffix.org/list/public_suffix_list.dat`;
    6. the generator, with the arguments under "Consumes";
    7. `npm test`;
    8. `npx playwright install --with-deps chromium`, then `npm run test:e2e`;
    9. copy the three tested files into `out/list/`;
    10. upload `out/` as the artifact `auth-list`, kept 7 days.
  - **Job `publish`:** `needs: generate`, `permissions: {contents: write, issues: write}`, `timeout-minutes: 10`. It runs no `npm ci` and nothing from `node_modules`: only Node built-ins, `git` and `gh`. Its steps, in order:
    1. `actions/checkout@v7` with `fetch-depth: 0` and `persist-credentials: false`;
    2. `actions/setup-node@v7`, Node 24, with no cache;
    3. download the artifact into `out/`;
    4. `gh auth setup-git`, with `GH_TOKEN: ${{ github.token }}`;
    5. `node scripts/auth-list-publish.mjs --artifact out`, with the same `GH_TOKEN`.
  - **Why two jobs.** `npm ci` runs third-party install scripts. They run only in the read-only job, so a poisoned package cannot plant a git hook or edit the publish script in a job that can push.
  - **With the repository setting "Allow GitHub Actions to create and approve pull requests" off** (as today), and as this task builds it, the job:
    - pushes `bot/auth-health`, and the dated list branch when the list changed;
    - opens one `auth-list` issue naming that branch, with its compare link, or updates the open one;
    - when a proposal stands, pushes `bot/auth-removals` and opens or updates the removal issue;
    - opens no pull request and merges nothing. The owner opens the pull request from the compare link, so `ci.yml` runs on it as usual.

- [ ] **Step 1: Write the failing tests.**

`test/auth-list-publish.test.js`, with a fake `exec`. Each test builds its artifact in a temporary directory from the checkout's own list files and the fixtures `summary.md`, `crossed.json` and `health.json`.

```js
test('no list change and no new crossing: only the health branch is pushed', () => {});
test('a changed list: bot/auth-list-20261207 is pushed with exactly the three files, and one auth-list issue is opened, or the open one updated, with the compare link; no pull request is opened', async () => {});
test("the branch commit's body is the summary, so a pull request opened from the compare link starts with it", () => {});
test('a re-run the same day reuses the branch and the open issue: nothing is duplicated', () => {});
test('a host first crossing the threshold: bot/auth-removals is pushed without it, and the removal issue is opened or updated, naming it with its weeks of failure', () => {});
test("a standing proposal rebuilds bot/auth-removals on the week's list without reopening the issue; with no proposal left, nothing is pushed there", () => {});
test('checkArtifact refuses an extra file, a manifest change outside exclude_matches, a host that is not a hostname, and a health file that does not parse', async () => {});
test('checkArtifact compares with \\r\\n normalised: a checkout with CRLF line endings passes', async () => {});
test('labels are created (gh label create --force) before first use', () => {});
test('no token appears in any command argument or URL', async () => {});
test('any gh or git failure fails the run', async () => {});
test('--dry-run prints the steps and runs no command', async () => {});
test('the script imports only node: modules', () => {});
```

`test/refresh-workflow.test.js` (text checks on the YAML; no YAML dependency):

```js
test('weekly schedule and workflow_dispatch; both jobs run only in jonathannnty/cookie-jar', () => {});
test('the top level grants nothing; generate has contents: read only; publish has exactly contents: write and issues: write', () => {});
test('every job has timeout-minutes, and every checkout is actions/checkout@v7 with persist-credentials: false', () => {});
test('npm ci runs only in generate; publish runs gh auth setup-git and the publish script, and nothing from node_modules', () => {});
test('generate runs the generator live with the downloaded PSL, then npm test and npm run test:e2e, before it uploads the artifact', () => {});
test('one run at a time: concurrency group refresh-auth-list', () => {});
```

In `test/gen-auth-hosts.test.js`:

```js
test('--out writes the three files under the directory and nothing in place', async () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/auth-list-publish.test.js test/refresh-workflow.test.js test/gen-auth-hosts.test.js` gives FAIL.
- [ ] **Step 3: Implement** `--out`, the script and the workflow. External fact: pin `actions/upload-artifact` and `actions/download-artifact` at their current major versions (check each action's README; v4 or later), and record them in the ledger.
- [ ] **Step 4: Run**: `node --test test/auth-list-publish.test.js test/refresh-workflow.test.js test/gen-auth-hosts.test.js` gives PASS. Then dry-run the whole path offline, into a temporary directory `$T` outside the repository:
  1. `node scripts/gen-auth-hosts.mjs --offline test/fixtures/auth-gen --previous test/fixtures/auth-gen/previous.json --health test/fixtures/auth-gen/health.json --health-out $T/auth-health.json --summary $T/summary.md --crossed $T/crossed.json --removals-out $T/removals --out $T/list --write`;
  2. `GITHUB_REPOSITORY=jonathannnty/cookie-jar node scripts/auth-list-publish.mjs --artifact $T --dry-run`.

  It prints a list branch, a removal branch for `gone.example.test`, and both issues. `git status` shows no change.
- [ ] **Step 5: Verification (the owner's, after the workflow reaches `master`; record the results in the ledger).**
  - Does a pull request opened from the compare link (`?expand=1`) start with the branch commit's body?
  - Does the bot's weekly health commit count as activity under GitHub's 60-day schedule rule (spec section 9)?
- [ ] **Step 6: Commit**

```bash
git add .github/workflows/refresh-auth-list.yml scripts/auth-list-publish.mjs scripts/gen-auth-hosts.mjs test/auth-list-publish.test.js test/refresh-workflow.test.js test/gen-auth-hosts.test.js test/fixtures/auth-gen/summary.md test/fixtures/auth-gen/crossed.json
git commit -m "ci: weekly sign-in list refresh in a read-only job; a branch and an issue for the owner, removals on their own branch"
```

- [ ] **Step 7: The bot opens its own pull request (the owner's choice, 2026-12-05).** The owner turns on "Allow GitHub Actions to create and approve pull requests" (repository Settings, Actions, General) before the workflow's first run; until then the fallback below keeps the issue.
  - `publish` gains `pull-requests: write`, and `actions: write` to dispatch CI.
  - `planPublish` adds, for the list branch only:
    - `{do: 'create-pr', branch, title, bodyFile, label}` after its `push-branch`;
    - `{do: 'dispatch-ci', branch}`, which runs `gh workflow run ci.yml --ref <branch>`, because a pull request opened with `GITHUB_TOKEN` starts no workflow;
    - `{do: 'close-pr', number, comment}` for an older open bot pull request, superseded, with a link to the new one.
  - `runPublish`'s outcome gains `'pr'`. If `create-pr` fails with stderr matching `/not permitted to create or approve pull requests|Resource not accessible by integration/i`, it skips `dispatch-ci` and opens or updates the list issue instead. That issue then begins: "The weekly job could not open a pull request: the repository setting 'Allow GitHub Actions to create and approve pull requests' is off." The branch and its compare link follow.
  - The removal branch never gets a pull request from the bot.
  - Tests, in `test/auth-list-publish.test.js` and `test/refresh-workflow.test.js`:

```js
test('a changed list: a pull request is opened with the summary and label auth-list, and ci.yml is dispatched on the branch', async () => {});
test('pull request creation refused: one auth-list issue is opened, or the open one updated, naming the branch and its compare link; no dispatch', async () => {});
test('an older open bot pull request is closed as superseded, with a link to the new one', () => {});
test('the removal branch never gets a pull request from the bot', () => {});
test('publish has exactly contents, issues, pull-requests and actions: write', () => {});
```

  - Verification (the owner's, at the first run; record the results in the ledger): does `gh pr create`'s refusal text, with the setting off, match the pattern? Does a dispatched `ci.yml` run on the bot branch show its checks on the pull request?
  - Commit `ci: the weekly job opens its own pull request and runs CI on it`, staging by name `.github/workflows/refresh-auth-list.yml`, `scripts/auth-list-publish.mjs`, `test/auth-list-publish.test.js` and `test/refresh-workflow.test.js`.

---

### Task 4: Policy and status copy for every Phase 2 reason

**Files:**
- Modify: `utils/policy.js`, `utils/status-copy.js`, `test/policy.test.js`, `test/status-copy.test.js`

**Interfaces:**
- Consumes: Phase 1's `CookieJarPolicy.decide(input)`, `cookieHeld(cookie, held)` and `CookieJarStatus`; `CookieJarSigninList.isProviderHost` (Task 2).
- Produces:
  - **New optional `decide` input fields.** An absent field means none. Tasks 5, 9, 12, 14 and 18 fill them in `CJPolicy.inputFor`.
    ```
    snoozeUntil: number | null,
    holds: { [site]: { until } },                   // sign-in holds in the tab's store
    holdSuppress: { [site]: { signin?, live? } },   // epoch ms
    structuralSignin: boolean,                      // a sign-in URL shape or a path rule on url or topUrl
    live: { until: number | null } | null,          // this tab; until null = active now
    presenting: { until: number | null } | null,
    bannersOffSites: string[],
    autoPauses: { [site]: { standDown?: Auto, banners?: Auto } }
    // Auto = { reason, since, until: number | null, repeat?: boolean, shownAt?: number }
    // A stored { kind: 'banner', reason, since, until } reads as { banners: it } (PC12).
    ```
  - **When each new reason applies.** "Top site" means the site of `topUrl`.
    - `snoozed`: `now < snoozeUntil`.
    - The automatic reasons: `standDown` gives `auto-reloads` or `auto-redirect-loop`; `banners` gives `auto-banner-loop`, `auto-page-covered` or `auto-page-locked`. Each applies while `until === null || until > (tab.topCommittedAt ?? now)`.
    - `signin-page`: `isProviderHost` of `url` or `topUrl` (listed). Otherwise `structuralSignin`, unless `holdSuppress[topSite].signin > now`.
    - `signin-hold`: `holds[topSite].until > now`, unless `holdSuppress[topSite].signin > now`.
    - `live-session`: `live` is set and `live.until` is null or after `now`, unless `holdSuppress[topSite].live > now`.
    - `presenting`: `presenting` is set and its `until` is null or after `now`.
    - `site-banners-off-by-you`: `bannersOffSites` holds the top site or the frame's site.
  - **Modes.** `STAND_DOWN` gains `snoozed`, `auto-reloads`, `auto-redirect-loop`, `signin-hold` and `live-session`. `BANNERS_OFF` gains `auto-banner-loop`, `presenting` and `site-banners-off-by-you`.
  - **`ORDER`:** `needs-reload`, `snoozed`, `paused-by-you`, `auto-reloads`, `auto-redirect-loop`, `auto-banner-loop`, `auto-page-covered`, `auto-page-locked`, `tab-unknown`, `local-site`, `signin-page`, `signin-hold`, `live-session`, `presenting`, `site-banners-off-by-you`, `banners-off-by-you`, `cookies-off-by-you`.
  - **`until`** is the snooze end, the automatic record's `until` (null when open-ended), the hold's `until`, or the live or presenting `until` (null while active). It is null for every other reason.
  - **`ACTIONS`** values become arrays, in 5.9's order. `actions` keeps its shape `[{reason, action}]`, with one entry per action.

    | Reason | Actions |
    |---|---|
    | `active`, `banners-off-by-you`, `not-web`, `no-access` | `something-broken` |
    | `snoozed` | `resume-now` |
    | `paused-by-you` | `resume` |
    | `auto-reloads` | `keep-paused`, `turn-back-on` |
    | `auto-redirect-loop` | `keep-paused`, `turn-back-on`, `clear-and-reload` |
    | `auto-banner-loop`, `auto-page-covered`, `auto-page-locked`, `site-banners-off-by-you` | `turn-back-on` |
    | `signin-page` | `something-broken` when listed; `not-signing-in` when structural |
    | `signin-hold` | `not-signing-in` |
    | `live-session` | `not-in-call` |
    | `presenting` | `turn-back-on-now` |
    | `local-site` | `run-on-local-sites` |
    | `tab-unknown`, `needs-reload` | `reload-tab` |
    | `cookies-off-by-you` | `turn-on` |
  - **`cookieHeld(cookie, held)`**: `held.snoozed === true` holds every cookie.
  - **`CookieJarStatus`:**
    - `text(reason, {site, incognito, others, until, now})` gives 5.9's texts verbatim, with `clock(until, now)` filling the time for `snoozed` and `signin-hold`.
    - `clock(until, now)` gives `HH:MM` (24-hour, local) on the same local day, else `Ddd HH:MM` with the `en-US` short weekday (PC7).
    - `INCOGNITO_SUFFIXED` gains `auto-reloads`, `auto-redirect-loop`, `auto-banner-loop` and `site-banners-off-by-you`.
    - `LABELS` gains:

      | Action | Label |
      |---|---|
      | `resume-now` | "Resume now" |
      | `keep-paused` | "Keep paused" |
      | `clear-and-reload` | "Clear this site's cookies and reload (signs you out)" |
      | `not-signing-in` | "Not signing in? Turn back on here" |
      | `not-in-call` | "Not in a call? Turn back on here" |
      | `turn-back-on-now` | "Turn back on now" |
    - `noteText(note)` gains:

      | Note | Text |
      |---|---|
      | left alone, `snoozed` | "Banner left alone: you snoozed Cookie Jar" |
      | left alone, `holding` | "Banner left alone: Cookie Jar is holding still here" |
      | `{kind: 'answered', at}` | "Cookie Jar answered the banner here (rejected, 3 Dec)", with the day and short month in `en-GB` |
      | `{kind: 'no-banner-back'}` | "No banner came back? Use the site's own cookie settings link, often in its footer." |
    - `remainingAfter({reason, action}, reasons)` returns the reasons that still apply after that action (G6):

      | Action | Clears |
      |---|---|
      | `resume` | `paused-by-you` and every automatic reason |
      | `resume-now` | `snoozed` |
      | `turn-back-on` | its own reason |
      | `not-signing-in` | `signin-page` (structural only) and `signin-hold` |
      | `not-in-call` | `live-session` |
      | `turn-back-on-now` | `presenting` |
      | `run-on-local-sites` | `local-site` |
      | `reload-tab` | `tab-unknown` and `needs-reload` |
      | `turn-on` | `cookies-off-by-you` |
      | `keep-paused`, `clear-and-reload` | nothing |
    - `afterText(remaining, ctx)` gives "Done." or "Done. Still applies: " followed by the texts, joined by "; ".
  - **Phase 1 findings fixed here.** Phase 1's review deferred these to the task that rewrites `decide` and `ACTIONS`; each is quoted, then its fix:
    - "decide drops auto records when `now` is missing/NaN (until > now) — unsafe direction": a missing or non-finite `now` keeps every timed record applying (PC29).
    - "ACTIONS exported mutable (Object.freeze)": `ACTIONS` and each of its arrays are frozen.
    - "decide needs an array for pausedSites while cookieHeld takes a Set": both accept an array or a Set.
    - "test plain() JSON round-trip hides undefined (structuredClone)": `test/policy.test.js`'s `plain()` uses `structuredClone`.
    - "CookieJarStatus.text(reason, null) throws; text('paused-by-you', {}) renders 'Paused on undefined'": `text` reads a null context as `{}` and a missing site as "this site" (PC29).
    - "nested ternary for until in utils/policy.js": `until` comes from one small function, `untilOf(reason, input)`.

- [ ] **Step 1: Write the failing tests**

`test/policy.test.js`:

```js
test('snoozed stands every frame down until snoozeUntil, right after needs-reload, with resume-now', () => {});
test('the 5.3 order: needs-reload, snoozed, paused, automatic, unknown, local, sign-in page, sign-in hold, live, presenting, site banners off, banners off, cookies off', () => {});
test('auto-reloads and auto-redirect-loop stand down; auto-banner-loop, presenting and site-banners-off-by-you are banners-off', () => {});
test('both automatic kinds at once list both reasons; an open-ended record (until null) applies until turned back on', () => {});
test("Phase 1's { kind: 'banner' } record reads as a banners pause", () => {});
test('signin-page: a listed provider page offers something-broken, a structural one not-signing-in; suppression hides only the structural kind', () => {});
test('signin-hold, live-session and presenting apply until their until; live and presenting with until null are active', () => {});
test('auto-redirect-loop offers keep-paused, turn-back-on and clear-and-reload, in that order', () => {});
test('cookieHeld: a snooze holds every cookie', () => {});
test('a missing or NaN now keeps every timed record applying', () => {});
test('ACTIONS and each of its arrays are frozen', () => {});
test('pausedSites may be an array or a Set, in decide and in cookieHeld', () => {});
```

`test/status-copy.test.js`:

```js
test('every Phase 2 reason has its 5.9 text; snoozed and signin-hold show the end time', () => {
  // 'Snoozed everywhere until 14:32', 'Signing in: standing down until 14:32'
});
test('clock: HH:MM today; "Tue 06:00" when the end is another day', () => {});
test('incognito suffix on pauses, automatic pauses and site banners off; not on snooze, holds or live', () => {});
test("labels: Resume now, Keep paused, Clear this site's cookies and reload (signs you out), Not signing in? Turn back on here, Not in a call? Turn back on here, Turn back on now", () => {});
test('notes: left alone for snoozed and for holding; answered with its date; the no-banner-back hint', () => {});
test('G6: a pause plus a hold shows both; Resume leaves the hold, and afterText names it', () => {});
test('text with a null context, or with no site, says "this site" and never throws', () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/policy.test.js test/status-copy.test.js` gives FAIL.
- [ ] **Step 3: Implement** the changes. Keep `decide` pure: it never calls the detector. The worker computes `structuralSignin`.
- [ ] **Step 4: Run all tests**: `npm test` gives PASS. Phase 1's site-status tests must still pass, because `actions` keeps its shape.
- [ ] **Step 5: Commit**

```bash
git add utils/policy.js utils/status-copy.js test/policy.test.js test/status-copy.test.js
git commit -m "feat: the policy and its copy know every Phase 2 reason, with several actions each"
```

---

### Task 5: Snooze

**Files:**
- Create: `utils/snooze.js`, `worker/snooze.js`, `test/snooze.test.js`, `test/e2e/snooze.spec.js`, `test/e2e/fixtures/late-banner.html`
- Modify:
  - `background.js`: load `utils/snooze.js` and `worker/snooze.js`;
  - `worker/policy.js`: `snoozeUntil`;
  - `worker/pauses.js`: `heldState().snoozed` and `removeEngineStylesEverywhere`;
  - `worker/engine.js`: `standDownWhy`;
  - `worker/messages.js`: `SNOOZE`, `UNSNOOZE` and `LEFT_ALONE`;
  - `popup/popup.html`, `popup/popup.css`, `popup/popup.js`.

**Interfaces:**
- Consumes: from Task 4, the `snoozed` reason, the `resume-now` action, `clock` and the `snoozed` note; `CJPauses.removeEngineStyles(tabId, 'all')`.
- Produces:
  - **`CookieJarSnooze`** (pure; loaded by the worker and the popup):
    - `untilFor(choice: '1h' | '3h' | 'tomorrow', now)` returns the end time;
    - `activeUntil(value, now)` returns `value` when it is a finite number with `now < value <= now + MAX_MS`, else null;
    - `MAX_MS = 30 * 3600000` (PC7).
  - **`CJSnooze`:**
    - `until()` resolves to `local.snoozeUntil` read through `activeUntil`;
    - `snooze(until)` resolves to `{ok, until?}`. It refuses a value outside the window. Otherwise it writes through `CJState.update`, then calls `CJPauses.removeEngineStylesEverywhere()`;
    - `unsnooze()` removes the key and resolves to `{ok: true}`.
  - **`CJPauses`:** `removeEngineStylesEverywhere()` covers every frame of every open tab, regular and incognito. `heldState(storeId)` gains `snoozed: boolean`.
  - **`CJEngine.standDownWhy`** returns, in this order of precedence: `'snoozed'`, `'paused'`, `'holding'` (any of `signin-page`, `signin-hold`, `live-session` or `presenting`), else the first reason. In `CJMessages`, `LEFT_ALONE` becomes `['typing', 'paused', 'snoozed', 'holding']`.
  - **Messages:** `SNOOZE {until}` replies `{ok: true, until}` or `{ok: false}`; `UNSNOOZE` replies `{ok: true}`. A snooze set from an incognito window is the same single global record in local storage (spec 5.3).
  - **Popup.** A fourth row, `#snoozeRow`, holds:
    - the button `#btnSnooze`, reading "Snooze…" or, while snoozed, "Snoozed until 14:32";
    - the line "everywhere, in this Chrome profile";
    - an ⓘ with `COOKIE_INFO.snooze`: "Snooze stops Cookie Jar in every tab of this Chrome profile: no banners answered, no cookies deleted. Use it for calls, presentations and screen mirroring that Cookie Jar cannot see."

    The button opens `#snoozeMenu` (`role="menu"`) with "1 hour", "3 hours" and "Until tomorrow", plus "Resume now" while snoozed. The popup computes `until` with `CookieJarSnooze.untilFor(choice, Date.now())`.

- [ ] **Step 1: Write the failing tests** in `test/snooze.test.js`. Set `process.env.TZ = 'America/New_York'` at the top of the file, before any `Date` is used; each test file runs in its own process.

```js
test('untilFor: 1 h and 3 h ahead; tomorrow is the next local 06:00 at least 1 h away', () => {
  // 2026-12-05 00:30 -> 2026-12-05 06:00; 05:30 -> 2026-12-06 06:00; 23:00 -> 2026-12-06 06:00
});
test('until tomorrow across a DST change ends at 06:00 local', () => {
  // 2026-03-07 23:00 EST -> 2026-03-08 06:00 EDT, 6 hours later
});
test('activeUntil ignores junk: null, "x", NaN, the past, and more than 30 h ahead', () => {});
test('SNOOZE stores local.snoozeUntil and removes engine styles from every frame of every open tab, regular and incognito', async () => {});
test('SNOOZE refuses an until in the past or more than 30 h ahead', async () => {});
test('while snoozed every cookie is held; after until, deletion resumes with no write', async () => {});
test('UNSNOOZE ends it at once', async () => {});
test('a banner found while snoozed is left alone, recorded why snoozed', async () => {});
test('GET_SITE_STATUS while snoozed: snoozed first, with its until and resume-now; the note names the snooze', async () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/snooze.test.js` gives FAIL.
- [ ] **Step 3: Implement** the modules, the wiring and the popup row. Render every string with `textContent`.
- [ ] **Step 4: Add scenarios** in `snooze.spec.js`:
  - **`snooze`** (A6).
    1. From the popup, click Snooze, then "1 hour".
    2. Open `cwarn.test/cwarn.html` and `shop.test/truyo.html`. Each banner stays: the engine state is left-alone, with the reason `snoozed`.
    3. A tracker-named cookie each page sets survives 10 s.
    4. The popup reads "Snoozed everywhere until HH:MM".
    5. Click [Resume now]. A fresh load of `cwarn.test/cwarn.html` is answered (`opting-out`).
  - **`snooze-late`** (A6; also E8's `hold-after-init` snooze variant). Load `late-banner.html?delay=10000`, whose banner arrives 10 s after load, and snooze 5 s after load. The banner is never clicked, and the popup shows "Banner left alone: you snoozed Cookie Jar".
- [ ] **Step 5: Run all tests**: `npm test && npm run test:e2e` gives PASS.
- [ ] **Step 6: Commit**

```bash
git add utils/snooze.js worker/snooze.js background.js worker/policy.js worker/pauses.js worker/engine.js worker/messages.js popup/popup.html popup/popup.css popup/popup.js test/snooze.test.js test/e2e/snooze.spec.js test/e2e/fixtures/late-banner.html
git commit -m "feat: snooze for 1 hour, 3 hours or until tomorrow, everywhere in the profile"
```

---

### Task 6: Sign-in detector

**Files:**
- Create: `utils/auth-detect.js`, `test/auth-detect.test.js`, `test/fixtures/auth-urls.json`
- Modify: `background.js` (load `utils/auth-detect.js` right after `utils/site.js`)

**Interfaces:**
- Consumes: `CookieJarSite.siteOf`.
- Produces:
  - **`CookieJarAuth.classifyUrl(url)`** returns `{isAuth: boolean, signals: string[], relatedSites: string[]}`. It is pure and never throws.
    - **Signals** (spec 5.6): `response_type+client_id`, `par` (`request_uri=urn:ietf:params:oauth:request_uri:*`), `code+state`, `fragment-token+state` (`id_token` or `access_token` in the fragment, with `state`), `error+state`, `saml` (`SAMLRequest`, `SAMLResponse` or `SAMLart`), `wsfed` (`wa=wsignin1.0`), `openid2` (`openid.mode`), `cas-ticket` (`ticket=ST-`), and `oauth1` (`oauth_token` with `oauth_verifier`, or on an authorize path).
    - **Path shapes** give `path:<shape>`. They come from auth-discovery signal 10:
      - `/o/oauth2/v2/auth`, `/oauth2/v2/auth`, `/oauth2/auth`;
      - `/{tenant}/oauth2/v2.0/authorize`, `/oauth20_authorize.srf`, `/oauth2/v2.1/authorize`;
      - `/oauth2/v1/authorize`, `/oauth2/{as}/v1/authorize`, `/oauth2/authorize`, `/oauth/authorize`, `/authorize`;
      - `/auth/authorize`, `/services/oauth2/authorize`, `/login/oauth/authorize`, `/signin/authorize`, `/id/authorize`, `/api/oauth2/authorize`;
      - `/u/login`, `/dialog/oauth`, `/oauth/v2/authorization`, `/oauth2/request_auth`;
      - `/openid/connect/authorize`, `/openid_connect/authorize`;
      - `/auth/realms/{r}/protocol/openid-connect/auth`, `/realms/{r}/protocol/openid-connect/auth`, `/ims/authorize/v2`;
      - `/as/authorization.oauth2`, `/adfs/ls`, `/idp/profile/SAML2/`, `/cas/login`;
      - `/__/auth/handler`, `/.auth/login/{p}`, `/signin-oidc`, `/api/auth/callback/{p}`;
      - `/auth/v1/authorize`, `/auth/v1/callback`, `/oauth2/idpresponse`, `/login/oauth2/code/{id}`.

      Bare `/login`, `/signin` and `/auth` never count.
    - **Nested values.** The detector also reads the decoded values of `continue`, `return_to`, `returnTo`, `redirect_uri`, `redirect`, `dest`, `goto`, `next`, `fromURI` and `RelayState`. Relative values are resolved against the URL. It recurses to depth 3, and a signal found this way also gives `nested:<param>`.
    - **`relatedSites`:** the sites of `redirect_uri` and of the return targets. Only http(s), never the URL's own site, at most 4.
    - **Bounds.** Only `http:` and `https:` URLs are read. At most 8 KB of each value, and 50 parameters per level, are examined.
  - **`CookieJarAuth.isPaymentUrl(url)`** is true for the payment signals in "Values the spec leaves to the builder". Task 13's R2(b) uses it.

- [ ] **Step 1: Write the failing tests** in `test/auth-detect.test.js`:

```js
test('the corpus: every positive is detected with its signal, every negative is not', () => {
  // test/fixtures/auth-urls.json: GitHub return_to, Spotify continue, Reddit dest, Steam openid.mode and goto,
  // Keycloak /realms/r/protocol/openid-connect/auth, ADFS ?wa=wsignin1.0, Shibboleth /idp/profile/SAML2/Redirect/SSO?SAMLRequest=,
  // CAS /cas/login and ?ticket=ST-1-x. Negatives: shop.test/login, /signin, /auth, ?code=promo, ?state=CA,
  // ?next=/home, ?error=1, #access_token=x without state
});
test('B4: structure alone catches Microsoft, Google, Okta and Auth0 authorize URLs', () => {});
test('B8: /openid_connect/authorize (login.gov) and /oauth/authorize (id.me) match by structure', () => {});
test("relatedSites: redirect_uri and return targets, never the URL's own site, at most 4", () => {});
test('nesting stops at depth 3', () => {});
test('hostile URLs return in bounds and never throw', () => {
  // '%E0%A4%A', a 64 KB query, return_to nested 10 deep, 'data:,x', 'blob:https://a.test/x', 'chrome-error://chromewebdata/'
  // each: no throw, under 50 ms, relatedSites.length <= 4; non-http schemes give isAuth false
});
test('isPaymentUrl: PaReq, creq, threeDSSessionData, token=EC-, payment_intent and /checkoutnow; not ?token=abc', () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/auth-detect.test.js` gives FAIL.
- [ ] **Step 3: Implement** `utils/auth-detect.js`.
- [ ] **Step 4: Run**: `node --test test/auth-detect.test.js` gives PASS.
- [ ] **Step 5: Commit**

```bash
git add utils/auth-detect.js background.js test/auth-detect.test.js test/fixtures/auth-urls.json
git commit -m "feat: recognise sign-in URLs by their shape, nested return URLs included"
```

---

### Task 7: Sign-in hold rules

**Files:**
- Create: `utils/auth-holds.js`, `test/auth-holds.test.js`
- Modify: `background.js` (load `utils/auth-holds.js` before `utils/policy.js`)

**Interfaces:**
- Consumes: the `classifyUrl` result (Task 6).
- Produces:
  - **`CookieJarHolds` constants:**

    | Constant | Value |
    |---|---|
    | `HOLD_MS` | 15 min |
    | `CAP_MS` | 60 min |
    | `RETURN_MS` | 15 min |
    | `RELATED_MS` | 15 min |
    | `POPUP_PROVISIONAL_MS` | 2 min |
    | `POPUP_EVIDENCE_MS` | 15 min |
    | `POPUP_CAP_MS` | 30 min |
    | `AUTH_FORM_MS` | 5 min |
    | `SUBMIT_MS` | 10 s |
    | `BUDGET` | 4 |
    | `BUDGET_MS` | 10 min |
    | `SUPPRESS_MS` | 60 min |
  - **State** (`empty()`):
    ```
    { holds:  { [site]: { kind: 'signin' | 'popup', since, until, cap } },
      tabs:   { [tabId]: { lastSite, start: { site, at } | null, related: [{ site, until }],
                           authForm: { site, until } | null, submit: { at, activated, authFields } | null,
                           added: number[] } },
      popups: { [tabId]: { sourceTabId, sourceSite, openedAt, site: string | null, evidence: boolean } } }
    ```
  - **Functions.** All are pure. Each signal function returns `{state, held}`, where `held` lists the sites newly held or extended (at most 2). `suppress` is `{[site]: {signin?, live?}}`.
    - `onTopCommit(state, {tabId, site, auth, transition, qualifiers}, now, suppress)` covers rows 1, 3, 4 and 5 of 5.6's trigger table, `relatedSites`, and judging a popup and its evidence.
    - `onLoginSubmit(state, {tabId, site, activated, authFields}, now, suppress)` (top frames only) records `submit` and covers row 6.
    - `onAuthForm(state, {tabId, site}, now)` remembers the action site until `now + AUTH_FORM_MS`.
    - `onPopupCreated(state, {tabId, sourceTabId, sourceSite}, now)` and `onPopupEvidence(state, {tabId}, now, suppress)`.
    - `clearSite(state, site)`.
    - `dropTab(state, tabId)`. A popup's holds stay: closing a popup does not end them.
    - `liveHolds(state, now)` returns `{[site]: {until}}`.
    - `sweep(state, now)` returns the state without expired entries.
  - **Rules.**
    - **Length.** A hold's `until` is `min(now + HOLD_MS, cap)`, where `cap = since + CAP_MS`, or `openedAt + POPUP_CAP_MS` for a popup. A new signal for a held site only extends it.
    - **A→B→A.** When a tab commits a sign-in URL on site B and B is not its `lastSite`, the tab remembers `start = {site: lastSite, at: now}`. A later top commit on `start.site` within `RETURN_MS` holds that site.
    - **`form_submit` with `server_redirect`.** It holds the landing site only when that site is `start.site` within `RETURN_MS`, and the tab's `submit` (within `SUBMIT_MS`) was activated or carried auth fields.
    - **`authForm`.** The tab's next `form_submit` commit that lands on the recorded site holds it. Any `form_submit` commit consumes the record.
    - **Popups.** A popup is judged at its tab's first http(s) commit. A site other than `sourceSite` gets a 2-minute provisional hold. Evidence extends the popup's site to `now + 15 min` (never past the cap) and adds the source site. Evidence is a sign-in URL commit in the popup, `onPopupEvidence`, or an activated `onLoginSubmit` in it.
    - **Budget.** A tab gets at most `BUDGET` newly held sites per `BUDGET_MS`; extending a hold does not count. Over budget, a signal holds nothing.
    - **Suppression.** A site with `suppress[site].signin > now` is never held.

- [ ] **Step 1: Write the failing tests** in `test/auth-holds.test.js`. Together they are B12's unit check `auth-holds`.

```js
test('a sign-in URL committed in the top frame holds its site 15 min, sliding, never past 60 min', () => {});
test('A→B→A within 15 min holds A too; after 15 min it does not', () => {});
test('a popup on another site is held 2 min; evidence extends it to 15 min and adds the source site; the cap is 30 min; dropping the popup tab ends nothing', () => {});
test("a popup on the source's own site holds nothing", () => {});
test('form_submit + server_redirect back to the start site holds it with activation or auth fields; onto another site, never', () => {});
test('AUTH_FORM, then the next form_submit commit on its action site, holds that site; a later one does not; after 5 min, nothing', () => {});
test('LOGIN_SUBMIT with activation or auth fields holds the top site; with neither, nothing', () => {});
test('one signal holds at most 2 sites; a tab gets at most 4 new sites per 10 min', () => {});
test('relatedSites are held only when the tab commits on them within 15 min', () => {});
test('a suppressed site is never held', () => {});
test('sweep drops expired holds, budgets, related sites, auth forms and popups', () => {});
test('the state stays bounded: 10 000 signals over 50 tabs keep at most 4 related sites and 4 budget entries per tab', () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/auth-holds.test.js` gives FAIL.
- [ ] **Step 3: Implement** `utils/auth-holds.js`.
- [ ] **Step 4: Run**: `node --test test/auth-holds.test.js` gives PASS.
- [ ] **Step 5: Commit**

```bash
git add utils/auth-holds.js background.js test/auth-holds.test.js
git commit -m "feat: sign-in hold rules: committed evidence, popups, budgets and caps"
```

---

### Task 8: Login, auth-form and popup signals in `content.js`

**Files:**
- Create: `utils/login-signals.js`, `test/login-signals.test.js`
- Modify:
  - `content.js`;
  - `manifest.json`: the first content script's `js` becomes `["utils/page-check.js", "utils/login-signals.js", "content.js"]`;
  - `worker/lifecycle.js`: `CONTENT_FILES` gets the same list; `inject` targets only the frames the manifest reaches;
  - `worker/tabs.js`: `flagPages`;
  - `worker/engine.js`: `typingSeen`;
  - `test/content-contract.test.js`, `test/lint-content.test.js`, `test/engine-decision.test.js`, `test/lifecycle.test.js`, `test/worker-tabs.test.js`.

**Interfaces:**
- Consumes: Phase 1's `content.js` (the once-flag `__cookieJarContentV2`, `send()`, `GET_INPUT_STATE`); `CJLifecycle`'s internal `runsIn(url)`, `inject(tabId, page)` and `reinject(tabs)` (behind its exports `reinjectTab` and `reinjectAll`); `CJTabs.flagPages(entries)` and `dropUnknown(tabId, documentId)`.
- Produces:
  - **`CookieJarLoginSignals`:** one IIFE that sets the global once, like `utils/page-check.js`.
    - **Pure helpers:**
      - `authFieldsOf(names)` returns the present names among `SAMLResponse`, `wresult` and `id_token`, plus `code` and `state` when both are present;
      - `authFormFieldsOf(names)` does the same and also counts `SAMLRequest`;
      - `isCredentialInput({type, autocomplete, filled})` is true for a filled password, or for autocomplete tokens `one-time-code` or `webauthn`;
      - `due(lastAt, now)` allows one message per 10 s;
      - `loginMessage(activated, names)` returns `{type: 'LOGIN_SUBMIT', activated, authFields}`;
      - `authFormMessage(names, actionUrl)` returns `{type: 'AUTH_FORM', fields, actionSite}`, or null when there are no auth fields.
    - **Read-only DOM readers:**
      - `containerOf(path)`, given `composedPath()`, returns the nearest form, or else the nearest ancestor within 10 steps that holds a credential input;
      - `namesIn(root)` returns input names, through open shadow roots, from at most 500 inputs;
      - `hasCredential(root)`.
  - **Messages `content.js` sends:**
    - **`LOGIN_SUBMIT {activated, authFields}`.** Sent at most once per 10 s per frame, when either:
      - a trusted capture-phase `submit`, an Enter `keydown`, or a `click` on `button`, `[type=submit]` or `[role=button]` happens inside a container with a credential input; or
      - a submitted form carries auth fields.

      `activated` is `navigator.userActivation.isActive`.
    - **`AUTH_FORM {fields, actionSite}`.** Sent from one scan of `document.forms`, and from capture-phase `submit` and `formdata` listeners, once per form. The scan runs at `DOMContentLoaded`, or at once when `content.js` starts with `readyState` not `loading`, as after a re-injection. `actionSite` is the action URL's hostname (PC9).
    - **`POPUP_EVIDENCE {kind}`** (PC8), from any top frame, once per document per kind:
      - `'auth-field'`, when the forms scan or a later activation finds a credential input;
      - `'activation'`, at the first trusted `pointerdown` or `keydown`.
  - **`GET_INPUT_STATE`** answers `{inputSeen, focusInChildFrame}`. `focusInChildFrame` is true when `document.activeElement` is an `IFRAME` or a `FRAME` (PC10).
  - **`CJEngine.typingSeen(tabId)`** is true when a frame reports `inputSeen`, or when one reports `focusInChildFrame` while at least one of the tab's frames cannot be reached.
  - **Re-injection reaches only the frames the manifest reaches.** Phase 1's review found: "CJLifecycle.inject re-injects with {tabId, allFrames: true}, which ignores the manifest's exclude_matches, so sign-in provider sub-frames (accounts.google.com, *.okta.com) get content.js and page-check.js (read-only) — fix: target only frames whose URL passes runsIn." This task's listeners make that matter.
    - `inject(tabId, page)` reads `chrome.webNavigation.getAllFrames({tabId})` and targets `{tabId, documentIds}`: the frames whose URL passes `runsIn`, plus `about:blank` and `about:srcdoc` frames whose parent frame passes it (PC30). The cleanup (`removeLeftStyles`) uses the same target.
    - When the frames cannot be read, or none qualifies, nothing is injected, and the tab is handled as one Chrome refused (`CJTabs.dropUnknown`).
  - **A page that has reported is never flagged unknown.** Phase 1's review found: "reinjectTab can mark a page unknown after its content.js has reported (flagPages does not check whether the flagged document reported; a second injection returns early without a new CONTENT_READY), leaving 'waiting for this tab' until reload." `CJTabs.flagPages` leaves a tab as it is when its record's doc for `page.documentId` has `contentReady`, and leaves it out of the ids it resolves to, so `reinject` does not inject there.

- [ ] **Step 1: Write the failing tests**

`test/login-signals.test.js`:

```js
test('authFieldsOf: SAMLResponse, wresult, id_token, and code only with state', () => {});
test('authFormFieldsOf also counts SAMLRequest', () => {});
test('isCredentialInput: a filled password, one-time-code and webauthn count; an empty password does not', () => {});
test('due: once per 10 s per frame', () => {});
test('B3: loginMessage and authFormMessage carry names and booleans only, never a value', () => {
  // inputs hold 'secret-value'; JSON.stringify of each message lacks it; actionSite is a hostname, no path or query
});
```

`test/content-contract.test.js`:

```js
test('GET_INPUT_STATE answers focusInChildFrame', () => {});
test('content.js answers no new message type: LOGIN_SUBMIT, AUTH_FORM and POPUP_EVIDENCE are only sent', () => {});
test('the forms scan runs at start when the document has already parsed, as after a re-injection', () => {});
test('POPUP_EVIDENCE goes from any top frame, with or without window.opener, once per document per kind', () => {});
```

`test/engine-decision.test.js`:

```js
test('focus in a frame Cookie Jar cannot reach counts as typing; a reachable frame with no input does not', async () => {});
```

`test/lifecycle.test.js`:

```js
test("re-injection skips sign-in provider frames: content.js reaches the tab's other frames, and about:blank frames only under a frame it runs in", async () => {});
test('a tab whose frames cannot be read gets no injection and is not left unknown', async () => {});
```

`test/worker-tabs.test.js`:

```js
test('flagPages leaves a page whose content.js has reported as it is, and does not count it as flagged', async () => {});
```

In `test/lint-content.test.js`, add `utils/login-signals.js` to the files the no-DOM-writes and IIFE checks cover.

- [ ] **Step 2: Run and confirm failure**: `node --test test/login-signals.test.js test/content-contract.test.js test/engine-decision.test.js test/lint-content.test.js test/lifecycle.test.js test/worker-tabs.test.js` gives FAIL.
- [ ] **Step 3: Implement** the module, the listeners and the engine change. The worker ignores the three new messages until Tasks 9 and 10 route them. Their behaviour in a real page (B6, B9) is checked in Task 9's `login-signals` scenario.
- [ ] **Step 4: Run all tests**: `npm test && npm run test:e2e` gives PASS.
- [ ] **Step 5: Commit**

```bash
git add utils/login-signals.js content.js manifest.json worker/lifecycle.js worker/tabs.js worker/engine.js test/login-signals.test.js test/content-contract.test.js test/lint-content.test.js test/engine-decision.test.js test/lifecycle.test.js test/worker-tabs.test.js
git commit -m "feat: content.js reports logins, auth forms and popup evidence by name only; re-injection skips sign-in frames"
```

---

### Task 9: Sign-in holds in the worker

**Files:**
- Create: `worker/holds.js`, `test/holds-wiring.test.js`, `test/incognito-state.test.js`, `test/e2e/signin.spec.js`
- Create fixtures in `test/e2e/fixtures/signin/`: `app.html`, `idp.html`, `login.html`, `saml-sp.html`, `saml-idp.html`, `bounce.html`, `late-hold.html`
- Modify:
  - `background.js`: load `worker/holds.js`; route `LOGIN_SUBMIT` and `AUTH_FORM`; call `CJHolds.onCommitted` from the `onCommitted` listener and `CJHolds.onTabRemoved` from `tabs.onRemoved`;
  - `worker/policy.js`, `worker/pauses.js` (`heldState`), `worker/messages.js` (`TURN_BACK_ON`), `worker/lifecycle.js` (`onWindowRemoved`);
  - `worker/engine.js` (R57: `optOutResult` and `autoconsentDone`), `test/engine-wiring.test.js`;
  - `test/e2e/server.js`, `test/e2e/harness.js`.

**Interfaces:**
- Consumes:
  - `CookieJarHolds` (Task 7), `CookieJarAuth.classifyUrl` (Task 6), `CookieJarSigninList.matchPage` (Task 2), Task 4's input fields, Task 8's messages;
  - `CJPauses.removeEngineStylesForTopSite(site, incognito)`, `CJCookies.applyPreferences(url, tabId)`, `CJTabs.isTopFrame(sender)`.
- Produces:
  - **`CJHolds` handlers:**
    - `onCommitted(details)` takes top-frame commits only (`parentFrameId === -1`), ignoring prerendering documents. A URL is a sign-in URL when `classifyUrl(url).isAuth` or `matchPage(url) !== null`.
    - `onLoginSubmit(sender, msg)` and `onAuthForm(sender, msg)` act on top frames only. `actionSite` is reduced to a site with `CookieJarSite.siteOf`.
    - `onTabRemoved(tabId)`.
  - **`CJHolds` reads:**
    - `current(incognito)` resolves to `{holds: {[site]: {until}}, suppress: {[site]: {signin?, live?}}}`. It drops expired entries, and reads an in-memory mirror while the last session write is failing.
    - `heldSites(incognito)` resolves to a `Set`.
    - `structuralSignin(url)` is `classifyUrl(url).isAuth || matchPage(url)?.tier === 'path'`.
  - **`CJHolds` actions:**
    - `turnBackOn(tabId, kind: 'signin' | 'live')` clears the tab's top-site sign-in holds (for `'signin'`) and sets `holdSuppress[site][kind] = now + SUPPRESS_MS`. It resolves to `{ok}`.
    - `purgeIncognito()` empties both incognito halves.
  - **Storage:** `session.holds = {regular: HoldState, incognito: HoldState}` (Task 7's state) and `session.holdSuppress = {regular, incognito}`.
  - **Effects.**
    - A new or extended sign-in hold removes the engine's styles from that site's tabs (`removeEngineStylesForTopSite(site, incognito)`), as spec 5.3 says. A live-session hold removes none (Task 12).
    - When a hold ends, by Turn back on or by expiry, each open tab of that store whose top site is the released site gets `CJCookies.applyPreferences(tab.url, tab.id)` (PC24). Expiry is caught by a `setTimeout` at the earliest end while the worker runs, and by every `current()` read.
  - **R57: a late engine report.** Phase 1 ruled that "when an engine report (optOutResult, autoconsentDone) arrives from a document whose policy is no longer active, the worker removes that document's engine styles". That closes the race where a hide lands just after a pause, a snooze, auto-reject turned off, or a hold. `CJEngine.handle` reads `CJPolicy.forFrame(sender.tab.id, sender.url)` on both messages. When its mode is not `active`, it calls `CJPauses.removeEngineStyles(sender.tab.id, [sender.documentId])`. Task 12 adds the exception for live-session and presenting holds (PC26), with its test.
  - **Wiring.**
    - `CJPolicy.inputFor` adds `holds`, `holdSuppress` and `structuralSignin: structuralSignin(frameUrl) || structuralSignin(topUrl)`.
    - `CJPauses.heldState(storeId)` adds `heldSites(incognito)` to `narrowSites`.
    - `TURN_BACK_ON {tabId, reason}` accepts `signin-hold`, and `signin-page` when it is structural; on a listed provider page it replies `{ok: false}`.
    - `CJLifecycle.onWindowRemoved` calls `CJHolds.purgeIncognito()` with the other incognito keys.
  - **Test server routes** (`test/e2e/server.js`; GET unless marked; later tasks reuse them):

    | Route | Answer |
    |---|---|
    | `/_/redirect?to=<url>&status=302\|303\|307` | redirects |
    | `/_/cookie?set=<name>=<value>[&httponly=1][&to=<url>]` | sets the cookie, then redirects to `to` or answers a small page |
    | `/_/needs?cookie=<name>&ok=<url>&fail=<url>` | redirects to `ok` when the request carries the cookie, else to `fail` |
    | `POST /_/post?to=<url>&status=302\|303` | ignores the body and redirects |
    | `/_/status?code=<n>` | that status, no body |
  - **`shiftClock(sw, ms)`** (`test/e2e/harness.js`) moves `CJState.now` forward by `ms`, adding to any earlier shift. A worker restart undoes it.

- [ ] **Step 1: Write the failing tests**

`test/holds-wiring.test.js`:

```js
test('a sign-in URL committed in the top frame holds its site; GET_SITE_STATUS shows signin-hold with its end time', async () => {});
test("a held site's cookies and cookies partitioned under it are held; a third-party frame's own cookies are not", async () => {});
test('B7: a hold created inside the grace window cancels the queued deletion', async () => {});
test('a sub-frame on a sign-in URL stands that frame down only; no site is held', async () => {});
test('LOGIN_SUBMIT and AUTH_FORM from a sub-frame hold nothing (PC23)', async () => {});
test('a hold that ends, turned back on or expired, re-applies preferences to the open tabs of its site', async () => {});
test('TURN_BACK_ON signin-hold clears the hold and stops it re-forming for 1 hour; on a listed provider page it is refused', async () => {});
test('an incognito hold applies only to incognito tabs and the incognito store', async () => {});
test('a worker restart keeps every hold', async () => {
  // reload the background over the same storage stub: forTab still says signin-hold, heldState still holds the site
});
test('a failed session write never drops a hold', async () => {
  // session.set rejects once (quota): the hold still applies to forTab and heldState; the next change writes it
});
test('hold state stays bounded: 50 tabs × 200 signals keep session.holds under 64 KB', async () => {});
```

`test/incognito-state.test.js`:

```js
test('incognito holds and suppressions are purged when the last incognito window closes; regular ones stay', async () => {});
```

`test/engine-wiring.test.js`:

```js
test('R57: an optOutResult or autoconsentDone from a document no longer active removes its engine styles; an active one keeps them', async () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/holds-wiring.test.js test/incognito-state.test.js test/engine-wiring.test.js` gives FAIL.
- [ ] **Step 3: Implement** `CJHolds` and the wiring. Write through `CJState.update`, and keep the mirror until a write succeeds.
- [ ] **Step 4: Add scenarios** in `signin.spec.js`. Each tracker-named cookie is one the classifier puts in advertising (for example `_fbp`).
  - **`oauth-redirect`** (B2). Assert as the story's Check says; also, `a.test` is held after the return (A→B→A).
  - **`saml-post`** (B3). `saml-idp.html` posts with `form.submit()`, so `AUTH_FORM` carries it.
  - **`password-login`** (B5, B6, B13).
    1. The tracker-named cookie that the post-login page needs is still there 10 s after landing.
    2. The page writes `_ga` every 2 s. The HttpOnly session cookie is kept. Once the hold is cleared with `TURN_BACK_ON` (sent from a popup page), `_ga` is deleted within 10 s.
    3. A variant with Facebook's names: `c_user`, `xs`, `datr` and `sb` are still there 60 s after the hold is cleared, and `fr` is gone.
    4. `chrome.storage.local` and `sync` hold no list of the site's cookie names (PC18).
  - **`login-signals`** (B6, B9). A login form inside an open shadow root holds the site, both submitted by a click and by Enter. `requestSubmit()` from a script with no click holds nothing.
  - **`silent-bounce`** (B7). As the story's Check says, using `/_/redirect` and `/_/cookie`.
  - **`hold-after-init`** (E8). `late-hold.html` submits a password login by a click 5 s after load; a known platform's banner appears at 10 s. The banner is never clicked, and the note reads "Banner left alone: Cookie Jar is holding still here".
- [ ] **Step 5: Run all tests**: `npm test && npm run test:e2e` gives PASS.
- [ ] **Step 6: Commit**

```bash
git add worker/holds.js background.js worker/policy.js worker/pauses.js worker/messages.js worker/lifecycle.js worker/engine.js test/holds-wiring.test.js test/incognito-state.test.js test/engine-wiring.test.js test/e2e/signin.spec.js test/e2e/server.js test/e2e/harness.js test/e2e/fixtures/signin/app.html test/e2e/fixtures/signin/idp.html test/e2e/fixtures/signin/login.html test/e2e/fixtures/signin/saml-sp.html test/e2e/fixtures/signin/saml-idp.html test/e2e/fixtures/signin/bounce.html test/e2e/fixtures/signin/late-hold.html
git commit -m "feat: sign-in holds from committed evidence keep the site's own cookies and stand the engine down"
```

---

### Task 10: Sign-in popups and hostile sign-in pages

**Files:**
- Modify: `worker/holds.js`, `background.js` (register `chrome.webNavigation.onCreatedNavigationTarget` at top level; route `POPUP_EVIDENCE`), `test/holds-wiring.test.js`
- Modify `test/helpers/chrome-stub.js`: add `'windows.get'`, reading `ctl.windows` and throwing `No window with id: N.` as `tabs.get` does. Today an unknown method resolves to `undefined`, so the popup tests would fail or pass for nothing. Test it in `test/helpers/helpers.test.js`.
- Create: `test/e2e/signin-popups.spec.js`
- Create fixtures in `test/e2e/fixtures/signin/`: `popup-opener.html`, `shop.html`, `pay.html`, `links.html`, `hostile-signin.html`, `hostile-login.html`

**Interfaces:**
- Consumes: Task 7's popup rules, Task 8's `POPUP_EVIDENCE`, Task 9's `CJHolds`.
- Produces:
  - **`CJHolds.onCreatedNavigationTarget(details)`.** If the new tab's window has `type: 'popup'` (`chrome.windows.get`), the popup is recorded with `CookieJarHolds.onPopupCreated`. `sourceSite` is the source tab's top site. A tab in a normal window is never a popup (spec 5.6, "Tabs are not popups").
  - **`CJHolds.onPopupEvidence(sender, msg)`** acts only on the top frame of a recorded popup tab, and ignores every other tab's (PC8). An activated `LOGIN_SUBMIT` in a popup counts as evidence too (Task 7).

- [ ] **Step 1: Write the failing tests** in `test/holds-wiring.test.js`:

```js
test('B1: a popup window judged at its first http(s) commit on another site holds it 2 min; evidence extends it to 15 min and adds the opener', async () => {});
test('C2: about:blank, then pay.test/checkoutnow?token=EC-1, then a click (POPUP_EVIDENCE activation) holds pay.test and the shop', async () => {});
test('a tab opened by target=_blank, Ctrl-click or window.open without features is not a popup', async () => {});
test('a popup that never commits (a 204) holds nothing', async () => {});
test('POPUP_EVIDENCE from a tab that is not a recorded popup, or from a sub-frame, is ignored', async () => {});
test('a popup hold ends at its 30-minute cap even with the popup still open', async () => {});
test('a popup whose page has no window.opener (COOP) still sends its evidence and is held', async () => {});
```

In `test/helpers/helpers.test.js`:

```js
test('the stub: windows.get returns a stored window and rejects an unknown id', async () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/holds-wiring.test.js test/helpers/helpers.test.js` gives FAIL.
- [ ] **Step 3: Implement** the listener and both handlers.
- [ ] **Step 4: Add scenarios** in `signin-popups.spec.js`, each as its story's Check says:
  - **`oauth-popup`** (B1);
  - **`new-tab-links`** (B1);
  - **`paypal-popup`** (C2);
  - **`hostile-signin`** (B12), with `shiftClock(sw, 31 * 60000)` for the popup left open past its cap;
  - **`hostile-login`** (B13). The hold ends by `shiftClock` past 15 minutes; the page's next cookie write, or a status read, releases it. All 8 cookies are then deleted, and deleted again after the site's cookies are cleared and set anew.
- [ ] **Step 5: Run all tests**: `npm test && npm run test:e2e` gives PASS.
- [ ] **Step 6: Commit**

```bash
git add worker/holds.js background.js test/holds-wiring.test.js test/helpers/chrome-stub.js test/helpers/helpers.test.js test/e2e/signin-popups.spec.js test/e2e/fixtures/signin/popup-opener.html test/e2e/fixtures/signin/shop.html test/e2e/fixtures/signin/pay.html test/e2e/fixtures/signin/links.html test/e2e/fixtures/signin/hostile-signin.html test/e2e/fixtures/signin/hostile-login.html
git commit -m "feat: sign-in popups are held on evidence, within their caps; tabs are not popups"
```

---

### Task 11: Live-session signals in `content.js`

**Files:**
- Create: `utils/live-detect.js`, `test/live-detect.test.js`, `test/e2e/fixtures/typing.html` (a textarea and a contenteditable editor)
- Modify:
  - `content.js`;
  - `manifest.json`: the first content script's `js` becomes `["utils/page-check.js", "utils/login-signals.js", "utils/live-detect.js", "content.js"]`;
  - `worker/lifecycle.js`: `CONTENT_FILES` gets the same list;
  - `test/content-contract.test.js`, `test/lint-content.test.js`, `test/e2e/no-hiding.spec.js` (the `perf-budget` typing variant).

**Interfaces:**
- Produces:
  - **`CookieJarLive` (pure parts):**
    - `trackKind(track)` returns `'camera' | 'microphone' | 'display' | 'remote' | 'synthetic' | null`. It is null unless `readyState === 'live'`. `'synthetic'` covers `CanvasCaptureMediaStreamTrack` and WebAudio destination tracks.
    - `isLiveMedia({kind, width, height, audible, hasBeenActive})` is true for a camera, microphone, display or remote track, at least 64×64 or audible, with sticky activation.
    - `allowGrants(allow)` is true when the `allow` attribute grants `camera`, `microphone` or `display-capture`.
    - `state({fullscreen, pointerLock, pip, media, frameAllow, hasBeenActive})` returns `{active, kinds, display}`. `kinds` is a subset of `['fullscreen', 'pointer-lock', 'pip', 'media', 'frame-allow']`. `display` is true when a live display track is among the media.
  - **`CookieJarLive` (read-only DOM readers):**
    - `mediaIn(root, limit = 2000)` finds every light-DOM `video` and `audio` with `querySelectorAll`, unbounded, then walks open shadow roots, stopping after `limit` elements.
    - `framesWithAllow(root, limit = 2000)` does the same for `iframe[allow]`.
    - `scanCount()` returns how many scans this frame has run. Only the typing variant of `perf-budget` reads it.
  - **`content.js`** listens for:
    - `fullscreenchange`, `pointerlockchange`, and the capture-phase media events `play`, `playing`, `pause`, `ended` and `emptied`;
    - `documentPictureInPicture`'s `enter`, and that window's `pagehide`.

    It scans once when it starts, re-injection included, so a call already playing or a page already fullscreen is reported without waiting for an event. It rescans at each of the events above, and 1, 5 and 15 s after a trusted `pointerdown`, or after an Enter or Space `keydown` whose target is not editable: not an `input`, `textarea` or `select`, and not inside a `contenteditable` element. A new activation replaces the pending schedule (PC11).
  - **Message:** `LIVE_STATE {active, kinds, display}`. It is sent on a change, debounced by 500 ms, and repeated every 10 s while active. Nothing is sent while the frame stays inactive.

- [ ] **Step 1: Verify in Chromium** (an external fact; Playwright scratch page with `--use-fake-device-for-media-stream`). Record `label`, `getSettings()` and `instanceof` for:
  - a canvas-capture track;
  - a WebAudio destination track;
  - a fake camera and a fake microphone;
  - a `getDisplayMedia` track, if headless allows it;
  - a remote track from a loopback `RTCPeerConnection` pair.

  Base `trackKind` on what that shows, and record the table in the ledger.
- [ ] **Step 2: Write the failing tests** in `test/live-detect.test.js`, the unit check `live-detect`:

```js
test('A8: canvas-capture and WebAudio tracks are not live; a fake-camera track is', () => {});
test('a playing live track counts only at 64×64 or audible, and only after sticky activation', () => {});
test('fullscreen, pointer lock and an open Document Picture-in-Picture window are live', () => {});
test('a frame whose allow grants camera, microphone or display-capture is live once the tab has sticky activation', () => {});
test('display is true only for a display-capture track', () => {});
test('LIVE_STATE goes 500 ms after a change and every 10 s while active; never while inactive', () => {});
test('every light-DOM video and audio is found; the shadow-root walk stops at 2000 elements', () => {});
test('content.js injected into a page whose call already plays sends LIVE_STATE within 1 s', () => {});
test('pointerdown schedules rescans at 1, 5 and 15 s; a new activation replaces the schedule', () => {});
test('Enter or Space in an input, a textarea, a select or a contenteditable starts no scan; on a button it does', () => {});
```

In `test/lint-content.test.js`, add `utils/live-detect.js` to the files the no-DOM-writes check covers. In `test/content-contract.test.js`, add `test('LIVE_STATE is only sent; content.js answers no new message', () => {})`.

- [ ] **Step 3: Run and confirm failure**: `node --test test/live-detect.test.js test/lint-content.test.js test/content-contract.test.js` gives FAIL.
- [ ] **Step 4: Implement.** The worker ignores `LIVE_STATE` until Task 12.
- [ ] **Step 5: Add the `perf-budget` typing variant** in `no-hiding.spec.js`: `test('perf-budget: typing for 30 s into a textarea and a contenteditable runs no live rescan', ...)`.
  - On `typing.html`, focus each editor with `locator.focus()` (no click, so no `pointerdown`), then type 30 s of text with spaces and newlines.
  - Read `CookieJarLive.scanCount()` before and after from the worker, with `chrome.scripting.executeScript({target: {tabId}, func: () => CookieJarLive.scanCount()})`, which runs in the content scripts' isolated world. The count does not change.
  - The existing `perf-budget` case and its budget are unchanged.
- [ ] **Step 6: Run all tests**: `npm test && npm run test:e2e` gives PASS, `perf-budget` included.
- [ ] **Step 7: Commit**

```bash
git add utils/live-detect.js content.js manifest.json worker/lifecycle.js test/live-detect.test.js test/lint-content.test.js test/content-contract.test.js test/e2e/no-hiding.spec.js test/e2e/fixtures/typing.html
git commit -m "feat: content.js reports fullscreen, pointer lock, picture-in-picture and real calls"
```

---

### Task 12: Live-session and presenting holds in the worker

**Files:**
- Create: `worker/live.js`, `test/live-wiring.test.js`, `test/e2e/live.spec.js`
- Create fixtures in `test/e2e/fixtures/live/`:
  - `call.html` (a fake camera stream; variants `?pip=1`, `?shadow=1`, `?frame=1`);
  - `call-frame.html`, `exam.html`, `share.html`, `hostile-live.html`.
- Modify:
  - `background.js`: load the module; route `LIVE_STATE`; register `chrome.windows.onBoundsChanged` and `chrome.windows.onCreated` at top level, and `tabs.onActivated` and `windows.onFocusChanged` too if Step 3(b) needs them; the existing `windows.onRemoved` and `tabs.onRemoved` listeners also call `CJLive`;
  - `worker/policy.js`, `worker/pauses.js` (`heldState`), `worker/messages.js` (`TURN_BACK_ON`), `worker/lifecycle.js` (`welcome`, `onWindowRemoved`);
  - `worker/engine.js`: R57's exception (PC26);
  - `test/e2e/harness.js`, `test/install.test.js`, `test/incognito-state.test.js`, `test/engine-wiring.test.js`.

**Interfaces:**
- Consumes: Task 11's `LIVE_STATE`; `CJHolds.turnBackOn(tabId, 'live')` and `current()`; Task 9's R57 check in `CJEngine.handle`.
- Produces:
  - **`CJLive` handlers:** `onLiveState(sender, msg)`, `onWindowsChanged()` (from `windows.getAll()`) and `onTabRemoved(tabId)`.
  - **`CJLive` reads:**
    - `forTab(tabId)` resolves to `{live: {until} | null, presenting: {until} | null}`.
      - A frame report lapses 30 s after its last message.
      - A tab is live (`until: null`) while any frame's report is active. After that, the hold lasts until `endedAt + 60 s`, where `endedAt` is the inactive report's time or the lapse time.
      - `presenting` is active while a window is in state `fullscreen` or `locked-fullscreen`, or a frame reports `display`, and lasts 60 s after. It does not apply while `ignoredSignature` equals the current signature: the sorted fullscreen window ids plus the display-capturing tab ids.
    - `anyLive()` resolves to a boolean.
    - `heldSites(incognito)` resolves to the top sites of live tabs, leaving out sites with `holdSuppress[site].live` still in the future. Presenting holds no cookies (spec 5.7).
  - **`CJLive.turnBackOn(tabId, reason)`:**
    - `live-session` drops the tab's frame reports and calls `CJHolds.turnBackOn(tabId, 'live')`;
    - `presenting` stores `ignoredSignature`.
  - **Storage:** `session.live`:
    ```
    { tabs: { [tabId]: { incognito, site, endedAt, frames: { [documentId]: { active, kinds, display, at } } } },
      presenting: { signature, endedAt, ignoredSignature } }
    ```
    - At most 16 frames per tab, the oldest dropped first. A closed tab is removed.
    - Heartbeats are kept in memory. The worker writes `session.live` only when a frame's `active`, `kinds` or `display` changes, or at most every 20 s to refresh `at` (the lapse is 30 s). A call's 10 s heartbeats then cost the one writer nothing between changes.
  - **Effects: none on the page.** A live-session or presenting hold removes no engine style: the page stays exactly as it is (spec 5.3 since f962e15; stories A4, A5 and A7). It only stands the engine down, so an engine still detecting gets no `optOut`. The person's pause and snooze, sign-in holds and R4 still remove styles.
  - **R57's exception (PC26).** In `CJEngine.handle`, Task 9's late-report removal skips a document whose only reasons are `live-session` or `presenting`.
  - **Wiring:**
    - `CJPolicy.inputFor` adds `live` and `presenting`;
    - `heldState` adds `CJLive.heldSites(incognito)` to `narrowSites`;
    - `TURN_BACK_ON` accepts `live-session` and `presenting`;
    - `onWindowRemoved` drops incognito tabs' live records.
  - **`welcome()`** also returns without opening the page when `CJLive.anyLive()`. Phase 1 recorded that "'or a live session is known' (spec lines 71-72, 971) cannot be built in Phase 1, which has no live-session state; carried to Phase 2: welcome() gains that condition when live-session holds land". Its 5 s delay gives re-injected `content.js` time to report a call that is already running (Task 11's start scan).
  - **`launch({..., args = []})`** appends extra Chromium flags.

- [ ] **Step 1: Write the failing tests**

`test/live-wiring.test.js`:

```js
test('an active frame makes the tab live-session; the hold ends 60 s after the last active report, or 60 s after a lapsed heartbeat', async () => {});
test("cookies of the live tab's top site and its partitions are held; a third-party frame's cookies are not (A8)", async () => {});
test('a fullscreen window, or a display-capture report, makes every tab presenting until 60 s after it ends; no cookie is held for it', async () => {});
test('Turn back on now ignores the signal until it changes', async () => {});
test('Not in a call? clears the live hold and stops it re-forming on that site for 1 hour', async () => {});
test('a worker restart keeps the live hold until heartbeats resume or it expires', async () => {});
test('live state stays bounded: at most 16 frames per tab; a closed tab leaves nothing', async () => {});
test('a live hold starting removes no style', async () => {});
test('presenting removes no style', async () => {});
test('heartbeats that change nothing write nothing; at is refreshed at most every 20 s', async () => {});
```

`test/engine-wiring.test.js`:

```js
test('R57: under a live-session or presenting hold alone, a late engine report removes no style (PC26)', async () => {});
```

`test/install.test.js`:

```js
test('A4: no welcome tab while a live session is known', async () => {});
```

`test/incognito-state.test.js`:

```js
test('incognito live records go with the last incognito window', async () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/live-wiring.test.js test/engine-wiring.test.js test/install.test.js test/incognito-state.test.js` gives FAIL.
- [ ] **Step 3: Verify in Chromium** (external facts). Record each result in the ledger.
  - **(a)** Does element fullscreen set the window's state to `fullscreen`? Either answer is acceptable: the element holds its own tab through `live-session`, and a fullscreen window makes every tab `presenting`.
  - **(b)** Does `windows.onBoundsChanged` fire on entering and leaving fullscreen? If not, also call `onWindowsChanged` from `tabs.onActivated`, `windows.onFocusChanged` and each `LIVE_STATE`.
  - **(c)** Can headless Chromium run `getDisplayMedia` with `--use-fake-ui-for-media-stream` and `--auto-select-desktop-capture-source=Entire screen`? If not, the display case is unit-only, and the e2e presenting case uses `chrome.windows.update(id, {state: 'fullscreen'})`.
  - **(d)** Does Document Picture-in-Picture work headless? If not, its variant is unit-only.
- [ ] **Step 4: Implement** the module and the wiring.
- [ ] **Step 5: Add scenarios** in `live.spec.js`, launched with `args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream']`. Each is as its story's Check says.
  - **`live-session`:**
    - the fullscreen case (A4);
    - the call case with its variants (A5);
    - the presenting cases (A7).

    "Ends within the heartbeat plus 60 s" is measured with `shiftClock`.
  - **`hostile-live`** (A8).
  - **`live-reinjected`** (H2, A4). Start the call in `call.html`, then reload the extension (the same build) with `chrome.runtime.reload()`, as `update.spec.js` does. The re-injected `content.js` reports the call that was already playing: within 3 s the tab is `live-session` again. (Task 11's unit test pins the 1 s.)
  - **`update-mid-session`** (H2). Use Phase 1's update set-up in `update.spec.js` (1.1.2 from `prepareExtension({ref})`).
- [ ] **Step 6: Run all tests**: `npm test && npm run test:e2e` gives PASS.
- [ ] **Step 7: Commit**

```bash
git add worker/live.js background.js worker/policy.js worker/pauses.js worker/messages.js worker/lifecycle.js worker/engine.js test/live-wiring.test.js test/engine-wiring.test.js test/install.test.js test/incognito-state.test.js test/e2e/live.spec.js test/e2e/harness.js test/e2e/fixtures/live/call.html test/e2e/fixtures/live/call-frame.html test/e2e/fixtures/live/exam.html test/e2e/fixtures/live/share.html test/e2e/fixtures/live/hostile-live.html
git commit -m "feat: calls, fullscreen and presenting hold Cookie Jar still; the welcome page waits for them"
```

---

### Task 13: Breakage rules and the hide lint

**Files:**
- Create: `utils/breakage.js`, `test/breakage.test.js`
- Modify:
  - `background.js`: load `utils/breakage.js`;
  - `utils/page-check.js`: `blankVerdict`;
  - `utils/engine-config.js`: `DISABLED_CMPS` gains the rule (d) flags;
  - `test/page-check.test.js`, `test/engine-rules-lint.test.js`, `test/engine-config.test.js`.

**Interfaces:**
- Consumes: `CookieJarAuth.classifyUrl` and `isPaymentUrl` (Task 6). The worker passes "is local" in through `ctx` (Task 14 uses `CookieJarSite.isLocal`).
- Produces:
  - **`CookieJarBreakage` constants:**

    | Constant | Value |
    |---|---|
    | `RELOADS` | 3 |
    | `RELOAD_MS` | 20 s |
    | `ACTED_MS` | 2 min |
    | `LOOP_MS` | 2 min |
    | `LOOP_VISITS` | 3 |
    | `BANNERS` | 3 |
    | `BANNER_MS` | 60 s |
    | `PAUSE_MS` | 7 days |
    | `COOL_MS` | 7 days |
    | `STRIKE_MS` | 30 days |
    | `NAMES` | 10 |
  - **`emptyTab()`** returns a per-tab window. It holds at most 10 commits, 10 chain sites, 50 cookie events and 10 engine results, plus `acted: {[site]: at}` (entries from the last 2 minutes only) and `loaded`.
  - **`onEvent(win, event, ctx)`** returns `{win, trip: null | {rule: 'R1' | 'R2' | 'R3' | 'R4', kind: 'standDown' | 'banners', reason, site}}`.
    - The events are the spec 5.8 list, each with `site` and `at`:

      | Event | Fields |
      |---|---|
      | `commit` | `key` (origin + path), `url`, `transition`, `qualifiers`, `restored` |
      | `loaded` | `key` |
      | `error` | `key`, `error` |
      | `acted` | `by: 'engine' \| 'deletion'` |
      | `cookie` | `name`, `change: 'deleted' \| 'set'` |
      | `engine-done` | `platform` |
      | `page-covered`, `page-locked`, `page-blank` | none |
    - `ctx` is `{stoodDown(site, kind), local(site), cooled(site, rule)}`.
    - R1 to R4 apply as in spec 5.8's table.
    - `page-blank` trips R4 as `auto-page-covered` (PC15).
    - R1 and R2 ignore a site that is stood down. A local site never trips.
    - R2(b) ignores a chain where any commit's URL is a sign-in or payment URL.
  - **Site records:** `{at, standDown: {lastEnd, cool: {R1, R2}}, banners: {lastEnd, cool: {R3, R4}}, names?}`, where `at` is the record's last change. These functions keep them:
    - `pauseFor(record, kind, reason, now, names)` returns `{record, auto}`. `auto` is `{reason, since: now, until: now + PAUSE_MS}`, or `{reason, since, until: null, repeat: true}` when `record[kind].lastEnd` is within `STRIKE_MS` (F6). `names` are stored, at most `NAMES` of them, only with a repeat: a first trip stores none (spec 5.8).
    - `turnedBackOn(record, kind, rule, now)` sets `cool[rule] = now + COOL_MS` and `lastEnd = now`, and drops `names`, which are kept only while the site is marked "breaks repeatedly".
    - `ended(record, kind, at)` sets `lastEnd = at` for an automatic pause that ran out. Its callers are `CJBreakage.expireOnCommit` and the sweep (Task 14), each with the pause's `until`.
    - `sweep({records, autoPauses}, now, relied)` returns both without what is stale. Phase 1 found that "expired automatic records of never-revisited sites stay in local.autoPauses; Phase 2's strikes need 30 days of history anyway, so sweep there". It drops:
      - an automatic pause whose `until` has passed, calling `ended` with that `until`. It keeps an open-ended one (`until: null`), and one that `relied(site, until)` says an open tab still relies on: a tab whose last top-level commit came before `until` (F6);
      - a site record with nothing in the last 30 days;
      - past 500 site records, the least recently changed first.
  - **`CookieJarPageCheck.blankVerdict({beforeChars, afterChars, rootHits})`** is true when `beforeChars >= 200 && afterChars < beforeChars / 10 && rootHits >= 4`. `rootHits` counts the 5 sample points that hit `html` or `body`.
  - **Lint check (d)** (R50: Phase 1's review found that R4 cannot see a page blanked by a cosmetic `display:none` hide, and that the lint never reads `hide` selectors), in `test/engine-rules-lint.test.js`: `hidesPageRoot(selector)` is true when the selector's subject part is `html`, `body`, `#root`, `#__next` or `#app`, or a direct child of one, unless the selector also carries an id outside that set. `flaggedRules` adds rules with such a `hide` step.

- [ ] **Step 1: Write the failing tests**

`test/breakage.test.js`, the unit check `breakage`:

```js
test('F2: three browser reloads of one URL key within 20 s after an engine action trip R1; two, or three spread over 21 s, do not', () => {});
test('F2: a reload with forward_back, the first commit after a restore, and a page that never loaded are not counted', () => {});
test('B10: ERR_TOO_MANY_REDIRECTS after deleting a cookie on A pauses A and nothing else', () => {});
test('B10: six script bounces between A and B after a _ga deletion pause nothing; five same-URL script reloads pause nothing', () => {});
test('B10: a 2-site cycle revisited 3 times in 2 min, with one cookie deleted twice and set again, trips R2(b) for that site only', () => {});
test('B10: SSO and 3-D Secure chains never trip', () => {});
test('E4: the same platform handled on a site 3 times within 60 s trips R3', () => {});
test('F5: after Turn back on from a reload pause, three more reloads give no pause, a redirect loop still trips', () => {});
test('F6: a second trip of the same kind within 30 days gives a pause with no expiry', () => {});
test('F6: a banner loop after an expired reload pause is a first strike of its own kind and lasts 7 days', () => {});
test('names: a first trip stores none; a repeat stores at most 10; turnedBackOn drops them', () => {});
test('G6: events for a site already stood down are ignored by R1 and R2', () => {});
test('D7: a local site never trips', () => {});
test('page-blank trips R4 as auto-page-covered', () => {});
test('sweep drops expired automatic pauses and calls ended with their until; it keeps open-ended ones and those an open tab relies on', () => {});
test('sweep drops sites with no record in the last 30 days, and past 500 sites the least recently changed', () => {});
test('a tab window stays bounded: 10 000 events keep at most 10 commits, 50 cookie events, 10 engine results, and acted from the last 2 minutes', () => {});
```

`test/page-check.test.js`:

```js
test('blankVerdict: a page that lost 90% of its visible text, with 4 of 5 points on html or body, is blank; a short page is not', () => {});
```

`test/engine-rules-lint.test.js`:

```js
test('hidesPageRoot: #__next > div[class*="styles_container__"] and body > div.cookie are flagged; body > #cmp-banner and #onetrust-consent-sdk are not', () => {});
test('with nothing disabled the lint flags exactly the known four on 18.14.0', () => {
  // the known three plus the rule hiding '#__next > div[class*="styles_container__"]:has(a[href="/pages/privacy_policy"])' (rosbalt.ru)
});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/breakage.test.js test/page-check.test.js test/engine-rules-lint.test.js` gives FAIL.
- [ ] **Step 3: Implement.**
  - The rosbalt rule is `rosbalt.ru`, in the engine's rule sources (`node_modules/@duckduckgo/autoconsent/rules/autoconsent/rosbalt-ru.json`), which the lint reads (spec 5.13 since f962e15). Confirm the name there, then add it to `DISABLED_CMPS` and to `engine-config.test.js`'s expected list.
  - If check (d) flags any rule besides it, stop. List the rules in the ledger for a ruling before disabling them.
- [ ] **Step 4: Run**: `node --test test/breakage.test.js test/page-check.test.js test/engine-rules-lint.test.js test/engine-config.test.js` gives PASS.
- [ ] **Step 5: Commit**

```bash
git add utils/breakage.js utils/page-check.js utils/engine-config.js background.js test/breakage.test.js test/page-check.test.js test/engine-rules-lint.test.js test/engine-config.test.js
git commit -m "feat: breakage rules R1 to R4 with strikes and cool-downs; the lint flags hides of a page's root"
```

---

### Task 14: Breakage in the worker: events, automatic pauses per kind, trips and reset

**Files:**
- Create: `worker/breakage.js`, `test/breakage-wiring.test.js`, `test/e2e/breakage.spec.js`
- Create fixtures in `test/e2e/fixtures/breakage/`: `reload-cmp.html`, `login-loop.html`, `slow-loop.html`, `bounce.html`
- Modify:
  - `background.js`: load the module; register `webNavigation.onCompleted` at top level; send `onErrorOccurred` and `onCompleted` to `CJBreakage`;
  - `worker/pagecheck.js`: hand `autoPauses`, `clearSite`, `turnBackOn` and `expireOnCommit` to `CJBreakage`; its covered and locked verdicts go through `CJBreakage.pageVerdict`;
  - `worker/engine.js`, `worker/cookies.js`, `worker/policy.js`, `worker/messages.js`, `worker/lifecycle.js`;
  - `test/e2e/server.js`: add `/_/loop`;
  - `test/pagecheck-wiring.test.js`, `test/incognito-state.test.js`.

**Interfaces:**
- Consumes: `CookieJarBreakage` (Task 13); `CJPauses.removeEngineStylesForTopSite`; `CookieJarAuth.classifyUrl` (Task 6) and `CJHolds.heldSites` (Task 9), for PC28; `CJTabs.getTabs()`, for the sweep's open tabs.
- Produces:
  - **`CJBreakage` event inputs:**
    - `onCommitted(details)`, `onCompleted(details)` and `onErrorOccurred(details)` take top frames only, and ignore `documentLifecycle === 'prerender'`;
    - `acted(tabId, site, by)`. `CJEngine` sends `'engine'` when it sends `optOut`. `CJCookies` sends `'deletion'` for a confirmed deletion of a top-site cookie outside analytics and advertising (F2);
    - `cookieEvent(storeId, site, name, change)`, from confirmed deletions and from `cookies.onChanged` sets;
    - `engineDone(tabId, site, platform)`, from `autoconsentDone`;
    - `pageVerdict(tabId, site, 'covered' | 'locked' | 'blank')`. `CJPageCheck` sends the first two here; Task 15 adds `'blank'`.
  - **`CJBreakage` reads and actions:**
    - `autoPauses(incognito)` reads both shapes (PC12).
    - `clearSite(site, incognito)` and `expireOnCommit(tabId, site, now)` move here from `CJPageCheck` with the same behaviour. `clearSite` also drops the site's stored names. `expireOnCommit` calls `ended` with the pause's `until`.
    - `turnBackOn(tabId, reason)` clears that kind, and calls `turnedBackOn` with the rule that fired.
    - `markShown(site, incognito, kind)` (PC14).
    - `reset(tabId)` (`RESET_SITE`; PC13).
    - `onTabRemoved(tabId)`.
    - `sweep()` runs at start. It applies Task 13's `sweep` to `local.autoPauses` and `local.breakage`, and to their incognito halves in session storage. An open tab relies on an expired pause when its record's `topSite` is the site and its `topCommittedAt` came before `until`.
  - **Storage:**
    - `local.autoPauses` and `session.incognitoAutoPauses` take the per-kind shape;
    - `local.breakage` and `session.incognitoBreakage` hold the site records. Every write keeps at most 500, the least recently changed dropped first;
    - `session.breakageTabs = {[tabId]: TabWindow}`.
  - **A trip** (never on a local site):
    1. writes the pause through `pauseFor`, passing the names Cookie Jar deleted on the site in the last 2 minutes. `pauseFor` keeps them only for a repeat. None are passed when a sign-in hold, or a sign-in URL commit, touched the site in that window (PC28). In incognito the record, names included, lives in session storage only;
    2. removes engine styles from the site's tabs: every style id for a stand-down, R4's ids for banners.

    Task 15 adds the mark and the title.
  - **Messages:**
    - `TURN_BACK_ON` accepts every automatic reason;
    - `RESUME_SITE` also clears automatic pauses through `CJBreakage.clearSite`;
    - `RESET_SITE {tabId}` replies `{ok}`.
  - **`/_/loop?other=<host>&cookie=<name>`** answers 302 to the same path on `other` while the request lacks the cookie, and 200 when it carries it.

- [ ] **Step 1: Write the failing tests**

`test/breakage-wiring.test.js`:

```js
test('three page reloads after an optOut pause the site: the policy says auto-reloads', async () => {});
test('when only analytics and advertising deletions happened, three reloads pause nothing', async () => {});
test('ERR_TOO_MANY_REDIRECTS after a deletion on A pauses A only', async () => {});
test('two reloads, a worker restart, then a third reload still trips R1', async () => {});
test("Phase 1's banner record still reads and expires", async () => {});
test('F5: Turn back on cools only the rule that fired; a covered page still has the engine styles removed', async () => {});
test('F6: a pause that expires while a tab is open on the site deletes nothing there until a new top-level commit', async () => {});
test('names: one trip leaves no names in local; a second trip within 30 days stores at most 10, and they go when the mark goes', async () => {});
test('a trip whose window held a sign-in stores no names (PC28)', async () => {});
test('the start-up sweep drops expired automatic pauses of sites no tab relies on, and keeps the others', async () => {});
test('local.breakage keeps at most 500 sites, the least recently changed dropped first', async () => {});
test('RESET_SITE deletes every cookie of the top site in its store, partitions included, keeps the pause, and reloads the tab', async () => {});
test('events from a prerendering page are ignored until it activates', async () => {});
test('breakageTabs stays bounded: 200 tabs of 1000 events each stay capped, and closing them leaves nothing', async () => {});
```

`test/incognito-state.test.js`:

```js
test('incognito automatic pauses and breakage records, names included, stay in session and go with the last incognito window', async () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/breakage-wiring.test.js test/pagecheck-wiring.test.js test/incognito-state.test.js` gives FAIL.
- [ ] **Step 3: Implement.** Phase 1's `CJPageCheck` tests must still pass once they point at `CJBreakage`.
- [ ] **Step 4: Add scenarios** in `breakage.spec.js`, each as its story's Check says:
  - **`redirect-loop-302`** (B10), using `/_/loop`;
  - **`slow-loop`** and **`hostile-bounce`** (B10);
  - **`cmp-reload-loop`** (E4), on `reload-cmp.html`;
  - **`auto-pause-expiry`** (F6). The harness moves `until` into the past through `sw.evaluate`.
- [ ] **Step 5: Run all tests**: `npm test && npm run test:e2e` gives PASS.
- [ ] **Step 6: Commit**

```bash
git add worker/breakage.js worker/pagecheck.js worker/engine.js worker/cookies.js worker/policy.js worker/messages.js worker/lifecycle.js background.js test/breakage-wiring.test.js test/pagecheck-wiring.test.js test/incognito-state.test.js test/e2e/breakage.spec.js test/e2e/server.js test/e2e/fixtures/breakage/reload-cmp.html test/e2e/fixtures/breakage/login-loop.html test/e2e/fixtures/breakage/slow-loop.html test/e2e/fixtures/breakage/bounce.html
git commit -m "feat: automatic pauses for reload, redirect and banner loops, with strikes, cool-downs and reset"
```

---

### Task 15: Breakage in the worker: the mark, the title, the page check's timing and the tab records

**Files:**
- Modify:
  - `background.js`: register `tabs.onActivated` at top level, or extend the listener Task 12 registered, if it did;
  - `worker/breakage.js`: a trip sets the mark and the title;
  - `worker/tabs.js`: `refreshTitle`; R52; R56(2);
  - `worker/pagecheck.js`: the load wait; R56(1); the blank verdict;
  - `content.js`: `GET_PAGE_STATE` measures text for the blank verdict;
  - `test/breakage-wiring.test.js`, `test/pagecheck-wiring.test.js`, `test/worker-tabs.test.js`, `test/content-contract.test.js`, `test/e2e/breakage.spec.js`.

**Interfaces:**
- Consumes: Task 14's trips and `CJBreakage.pageVerdict`; `CookieJarPageCheck.blankVerdict` (Task 13); `CookieJarStatus.text` (Task 4); `CJPolicy.forTab`; `CJTabs.refreshBadge(tabId)` and `isTopFrame(sender)`.
- Produces:
  - **The mark.** A trip sets the tab's `!` mark, as R4 does in Phase 1, and refreshes the badge.
  - **Toolbar title (G6).** `CJTabs.refreshTitle(tabId)` sets `title` to "Cookie Jar: " plus `CookieJarStatus.text` of the top reason, or "Cookie Jar" when the tab is active. It runs:
    - on a trip, and on each top-frame cross-document commit;
    - on `tabs.onActivated`. This task registers that listener, or extends the one Task 12 registered if its Step 3(b) needed one. Phase 1 has none: `CJTabs.onActivated` is about prerendered pages being shown, not tab switches;
    - after storage changes to `snoozeUntil`, `autoPauses`, `incognitoAutoPauses`, `holds`, `live`, `pausedSites`, `incognitoPauses` and `bannersOffSites`, debounced by 500 ms. It then recomputes each tab's top reason, and calls `chrome.action.setTitle` only for the tabs whose title changed. The last title set for each tab is kept in memory.

    The mark and the title clear only on a cross-document top-frame commit (spec 5.8).
  - **R52.** Phase 1's review found that `recordEngine` and `recordPopup` "use frameId === 0 as the top test", so "a prerendered top doc created without its init is labelled top:false". Both now decide "top" with `CJTabs.isTopFrame(sender)`, before their writer task, as `CJEngine` does for `recordInit`.
  - **R56(2).** Phase 1 ruled that "a prerendering top doc counts as kept until activation". Today, at the 32-doc cap, a prerendering page's top doc in a final state can be evicted, and its waiting frame docs are then dropped at activation. `makeRoom` now keeps a doc with `prerender` and `top` set, until `onActivated` clears `prerender`.
  - **The load wait.** Phase 1 left "the 10 s load cap — a page reaching complete more than about 11.5 s after the action is never checked". `sampleWhenLoaded` now waits up to 60 s for `complete`, asking every 500 ms for the first 10 s, then every 2 s. No sample is taken before `complete` (spec 5.4: "both after `document.readyState` is `complete`"), and a page still loading after 60 s is not checked.
  - **R56(1).** Phase 1 ruled: "end the check before the gate's removal". Today the gate in `run` awaits `removeEngineStyles` while its check is still registered, so a done from another document of the tab can join the check and end with its style still there. The gate now calls `end(top, check)` before its removal.
  - **The blank verdict (PC15).**
    - `GET_PAGE_STATE {op: 'snapshot'}` also keeps `beforeChars`: `document.body.innerText.length`, capped at 100,000, read once per snapshot.
    - `GET_PAGE_STATE {op: 'sample', measureText}` adds `blank: {rootHits, afterChars?}`. It counts `rootHits` first (the sample points, of 5, that hit `html` or `body`). It reads `innerText` for `afterChars` only when `measureText` is set and `rootHits >= 4`.
    - `run` asks sample A with `measureText: true` and sample B without, so `innerText` is read at most once per check.
    - The page is blank when `blankVerdict({beforeChars, afterChars: A's, rootHits: the lower of A's and B's})`. That goes to `CJBreakage.pageVerdict(tabId, site, 'blank')`.

- [ ] **Step 1: Write the failing tests**

`test/breakage-wiring.test.js`:

```js
test('a trip sets the mark ! and the title names the reason', async () => {});
test('the mark and the title stay through pushState and tabs.onUpdated loading; a new document clears them', async () => {});
test('tabs.onActivated retitles the tab; a storage change retitles only the tabs whose title changed', async () => {});
test('a hide that blanks the page trips R4 as auto-page-covered', async () => {});
```

`test/pagecheck-wiring.test.js`:

```js
test('a page that completes 20 s after the action is checked, with both samples after complete', async () => {});
test('no sample is taken before complete; a page still loading after 60 s is not checked', async () => {});
test("R56(1): a done from another document during the gate's removal starts its own check, and its style goes", async () => {});
test('innerText is read at most once per check, and only when 4 of 5 points hit html or body', async () => {});
```

`test/worker-tabs.test.js`:

```js
test('recordEngine and recordPopup decide top by isTopFrame: a prerendered top document is top', async () => {});
test("R56(2): at 32 docs, a prerendering page's top doc is kept until activation, and its frame docs survive the activation", async () => {});
```

`test/content-contract.test.js`:

```js
test('GET_PAGE_STATE: snapshot keeps beforeChars; sample reads innerText only when asked and 4 of 5 points hit html or body', () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/breakage-wiring.test.js test/pagecheck-wiring.test.js test/worker-tabs.test.js test/content-contract.test.js` gives FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Add the scenario** **`rapid-reloads`** (F2) in `breakage.spec.js`, with `page.reload()` on a known banner fixture, as its story's Check says: the pause, the `!` mark through `pushState`, and a new document clearing it.
- [ ] **Step 5: Run all tests**: `npm test && npm run test:e2e` gives PASS, `perf-budget` included.
- [ ] **Step 6: Commit**

```bash
git add background.js worker/breakage.js worker/tabs.js worker/pagecheck.js content.js test/breakage-wiring.test.js test/pagecheck-wiring.test.js test/worker-tabs.test.js test/content-contract.test.js test/e2e/breakage.spec.js
git commit -m "feat: a trip marks the tab and names the reason in its title; the page check waits for complete and sees blanked pages"
```

---

### Task 16: Popup: every reason, its actions, and the rows

**Files:**
- Modify: `popup/popup.html`, `popup/popup.css`, `popup/popup.js`, `utils/pref-rows.js`, `worker/messages.js` (`GET_SITE_STATUS`)
- Modify tests: `test/pref-rows.test.js`, `test/site-status.test.js`, `test/e2e/popup.spec.js`
- Create: `test/e2e/fixtures/spread.html` (embeds a `tracker.test` frame and an `ads.test` frame, with a button that removes them)

**Interfaces:**
- Consumes:
  - from Task 4: `ACTIONS` arrays, `LABELS`, `remainingAfter` and `afterText`;
  - messages: `UNSNOOZE` (Task 5), `TURN_BACK_ON` (Tasks 9, 12, 14), `RESET_SITE` (Task 14), `PAUSE_SITE`;
  - `CJBreakage.markShown` (Task 14).
- Produces:
  - **`CookieJarRows`:**
    - `stateOf(id, prefs)` returns `'on' | 'off' | 'mixed'`. A row is mixed when the Advanced categories behind it disagree.
    - `rowsActive(prefs)` returns `{trackers, functional}`, both false while `autoApply === false`.
    - `withChange` is unchanged.
  - **`popup.js` `ACTIONS`** gains `resume-now`, `keep-paused`, `turn-back-on` (every automatic reason and `site-banners-off-by-you`), `clear-and-reload`, `not-signing-in`, `not-in-call` and `turn-back-on-now`.
    - A success toasts `afterText(remainingAfter(...))` and renders again.
    - A failure toasts `NOT_SAVED`.
    - `keep-paused` only closes the notice.
  - **Status rows:** each reason's text, then one labelled button for each of its actions, in order.
  - **`GET_SITE_STATUS` adds:**
    - `split: null | {tabs: [{tabId, site}]}` when the active tab's `splitViewId` is shared with another tab in its window (spec 5.8);
    - `shown: boolean` on each automatic reason. The first reply that carries an automatic reason calls `markShown`, and the popup offers "Keep paused" only while `shown` is false (PC14).
  - **G7.** Turning off "Auto-reject banners", "Block trackers & ads" or "Keep site preferences" first asks "Only this site? Pause here instead." with [Pause on {site}] [Off on all sites] (PC21). With no site (not-web), the change applies at once.
  - **G2.** Clicking a mixed row asks "Set every category under {label} to {on|off}?" with [Change all] [Cancel] (a copy edit). Nothing is written before [Change all].
  - **Rows.**
    - Each row says "all sites".
    - While "Apply automatically" is off, the tracker and site-preference rows show inactive (`aria-disabled="true"`), with "Apply automatically is off in Options" (PC21).
  - **Split view.** The pause button offers a choice of the two panes' sites.
  - **G5.**
    - Every switch and button has an accessible name.
    - Focus order follows the visual order.
    - Each ⓘ opens on focus and on click.
    - At 200% zoom (a 400×300 CSS-pixel viewport inside Chrome's 800×600 limit), nothing scrolls sideways.

- [ ] **Step 1: Write the failing tests**

`test/pref-rows.test.js` (unit `popup-prefs`):

```js
test('stateOf: a row whose Advanced categories disagree is mixed', () => {});
test('the popup and Options show the same switch position for the same setting', () => {});
test('rowsActive: the tracker and site-preference rows are inactive while autoApply is off', () => {});
```

`test/site-status.test.js`:

```js
test('every Phase 2 reason comes with all its actions, in order', async () => {});
test('the first status that shows an automatic pause stamps it shown; later replies drop keep-paused', async () => {});
test('split view: two tabs sharing a splitViewId give both sites', async () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/pref-rows.test.js test/site-status.test.js` gives FAIL.
- [ ] **Step 3: Implement** the popup and the status fields. Render every string with `textContent`.
- [ ] **Step 4: Verification (external fact).** Is `tab.splitViewId` present in this Chromium? If not, record that in the ledger. The split branch is then unit-tested only, with a stubbed tab.
- [ ] **Step 5: Add scenarios** in `popup.spec.js`:
  - **`popup-states`** (G1, G2, G5, G7), extending Phase 1's case:
    - each state's action does what it says, for snoozed, paused-by-you, auto-reloads, auto-redirect-loop, signin-hold, live-session, presenting, local-site and cookies-off-by-you (`site-banners-off-by-you` joins in Task 18, which builds it);
    - a `chrome://` page shows "not web";
    - a page where the engine never started shows "no access";
    - the G5 assertions above;
    - with "Apply automatically" off, the popup never says it is deleting trackers.
  - **`pause-frame-spread`** (G4), on `spread.html`, as the story's Check says.
- [ ] **Step 6: Run all tests**: `npm test && npm run test:e2e` gives PASS.
- [ ] **Step 7: Commit**

```bash
git add popup/popup.html popup/popup.css popup/popup.js utils/pref-rows.js worker/messages.js test/pref-rows.test.js test/site-status.test.js test/e2e/popup.spec.js test/e2e/fixtures/spread.html
git commit -m "feat: the popup shows every reason with its actions, mixed rows, the G7 choice and split view"
```

---

### Task 17: Settings writers and synced changes applied live

**Files:**
- Create: `utils/settings.js`, `test/settings.test.js`, `test/e2e/settings.spec.js`
- Modify:
  - `popup/popup.html`, `popup/popup.js`;
  - `options/options.html`, `options/options.js`;
  - `fullpage/fullpage.html`, `fullpage/fullpage.js`;
  - `worker/policy.js` (`getPrefs`), `worker/cookies.js` (`getCustomRules`), `worker/lifecycle.js` (`start`), `worker/pauses.js` (`onStorageChanged`);
  - `test/lifecycle.test.js`, `test/pause-wiring.test.js`.

**Interfaces:**
- Consumes: `CookiePrefs.mergePrefs`; `CJPauses.removeEngineStylesForSite(site, incognitoOnly)`.
- Produces:
  - **`CookieJarSettings`** (loaded by all three pages):
    - `write(area, key, change)` resolves when the write is stored. It re-reads `area[key]` (through `mergePrefs` for `preferences`), applies `change(current)`, and writes only that key. Calls from one page run in order. A failed write rejects, and the caller toasts `NOT_SAVED` or shows its page's error.
    - `diff(before, after)` returns the changed leaves as `[{path, value}]`. `applyDiff(obj, diff)` returns the object with them applied.
    - `follow(keys, onChange)` calls `onChange(changes)` from `chrome.storage.onChanged` for those keys, in any area.
  - **Pages (D-26):**
    - The popup's `writePrefs` becomes `write('sync', 'preferences', change)`.
    - Options' Save writes `write('sync', 'preferences', (fresh) => applyDiff(fresh, diff(loaded, edited)))`. This fixes finding M8: a stale Options page wrote old settings over synced ones. `loaded` follows storage changes.
    - The full page writes each row and each `customRules` edit through `write`. This fixes finding M3, the same problem in a stale full page.
    - Options and the full page follow `preferences`, `customRules`, `pausedSites` and `bannersOffSites`, and render again.
  - **Finding M5: two one-time copies into sync ran outside the writer.** `CJPolicy.getPrefs` and `CJCookies.getCustomRules` only read. The legacy local-to-sync copy becomes `CJLifecycle.copyLegacyLocal()`, run once at `start` through `CJState.update('sync', key, (synced) => synced ?? local)`.
  - **R58.** Phase 1 ruled that "a failed one-time copy to sync returns the local values just read, never defaults". Today a failed copy sends both getters to their `catch`, which returns the defaults. Now `getPrefs` returns `mergePrefs(sync.preferences ?? local.preferences)`, and `getCustomRules` does the same for `customRules`. A sync read that fails falls back to the local value; only when neither can be read do they return the defaults.
  - **Synced pauses.** `CJPauses.onStorageChanged` also handles `sync.pausedSites`. Phase 1 found that "a pausedSites change synced in from another device does not remove engine styles live on this device (applies at the next page load)", and that "a regular pause synced in from another device does not clear this device's session.incognitoResumes". Now:
    - each newly paused site has engine styles removed live (`removeEngineStylesForSite(site, false)`);
    - each is removed from `session.incognitoResumes`.

- [ ] **Step 1: Write the failing tests**

`test/settings.test.js`:

```js
test('write re-reads before writing: a change made elsewhere in between survives', async () => {});
test('write writes only its key, in call order; a quota failure rejects', async () => {});
test('finding M8: Options Save writes only what the person changed; a synced change to another field survives', async () => {});
test('finding M3: a full-page rule edit keeps rules that arrived by sync after the page loaded', async () => {});
test('diff and applyDiff round-trip nested preferences', () => {});
```

`test/lifecycle.test.js`:

```js
test('finding M5: the legacy local-to-sync copy runs once, through the writer; getPrefs and getCustomRules never write', async () => {});
test('R58: a failed copy into sync leaves getPrefs and getCustomRules returning the local values, not the defaults', async () => {});
```

`test/pause-wiring.test.js`:

```js
test('a pause synced in from another device removes engine styles live and clears that site from incognitoResumes', async () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/settings.test.js test/lifecycle.test.js test/pause-wiring.test.js` gives FAIL.
- [ ] **Step 3: Implement** the module, and move every settings write in the three pages onto it.
- [ ] **Step 4: Add the scenario** **`settings-consistency`** (G2) in `settings.spec.js`:
  1. Open the full page.
  2. Change auto-reject in the popup.
  3. Flip a row in the full page. Auto-reject keeps the popup's value.
  4. A `customRules` save over the 8,192-byte sync item quota shows the page's error, and the stored rules are unchanged.
- [ ] **Step 5: Run all tests**: `npm test && npm run test:e2e` gives PASS.
- [ ] **Step 6: Commit**

```bash
git add utils/settings.js popup/popup.html popup/popup.js options/options.html options/options.js fullpage/fullpage.html fullpage/fullpage.js worker/policy.js worker/cookies.js worker/lifecycle.js worker/pauses.js test/settings.test.js test/lifecycle.test.js test/pause-wiring.test.js test/e2e/settings.spec.js
git commit -m "fix: every settings page re-reads before it writes and follows changes; synced pauses apply live"
```

---

### Task 18: "Answered here", Choose again, and banners off per site

**Files:**
- Create: `worker/banners-off.js`, `test/banners-off.test.js`, `test/e2e/consent.spec.js`
- Create fixtures in `test/e2e/fixtures/consent/`:
  - `legit.html`: recording, terms and e-sign dialogs, a required GDPR checkbox form and a floating "manage cookies" button;
  - `video.html`: a known platform's banner gating a video; variant `?store=local` keeps the choice in `localStorage`.
- Modify:
  - `utils/cookie-classifier.js`, `background.js`;
  - `worker/engine.js` (`optOutResult`), `worker/policy.js`, `worker/messages.js`, `worker/pauses.js` (`onStorageChanged`), `worker/lifecycle.js`;
  - `popup/popup.js`;
  - `test/cookie-classifier.test.js`, `test/incognito-state.test.js`, `test/e2e/popup.spec.js`.

**Interfaces:**
- Consumes: `CJPauses.removeEngineStylesForSite`, `CJCookies.storeIdFor(tabId)`, `CookieJarSite.normaliseSiteInput`.
- Produces:
  - **`CookieClassifier.isConsentCookie(name)`** is true exactly for these consent-state names, with the case rules `PATTERNS.necessary` uses for them: `CookieConsent`, `cookie_?consent`, `cookiefirst-*`, `CONSENT`, `euconsent(-v2)`, `cmapi_cookie_privacy*`, `OptanonConsent`, `OptanonAlertBoxClosed`, `didomi_token`, `didomi_dcs`, `addtl_consent`, `notice_gdpr_prefs`, `notice_preferences`, `TAconsentID`, `cmapi_gtm_bl`, `gdpr*`, `usprivacy` and `cc_cookie`.
    - It is its own list, not `PATTERNS.necessary`. That list also keeps `__Host-` and `__Secure-` names, Cloudflare's, AWS ALB's, Incapsula's, Akamai's, Queue-it's, Stripe's, and Facebook's `datr` and `sb`; deleting those could sign people out.
    - It never matches a name the classifier keeps for sign-in, security or load balancing.
  - **`CJBannersOff`:**
    - `recordAnswered(tabId, site, platform)` runs when `optOutResult` arrives with `result: true`. It writes `local.answered[site] = {platform, at}`, keeping the 500 most recent sites, or `session.incognitoAnswered`.
    - `answered(site, incognito)` returns the record or null.
    - `sites(incognito)` reads `sync.bannersOffSites` through `normaliseSiteInput`, drops junk, and adds `local.unsyncedBannersOff`. In incognito it reads `session.incognitoBannersOff`.
    - `chooseAgain(tabId)` resolves to `{ok, deleted}`. It deletes the top site's consent-state cookies in the tab's store, all partitions under it included, and adds the site to banners-off. A sync quota failure goes to `local.unsyncedBannersOff`; incognito goes to session. It removes the engine's styles for the site. It never reloads and never touches `localStorage`.
    - `turnBackOn(site, incognito)` removes the site from all three lists.
  - **Messages:**
    - `CHOOSE_AGAIN {site, tabId}`: the tab gives the store, and the site must be its top site (PC25);
    - `TURN_BACK_ON {tabId, reason: 'site-banners-off-by-you'}`, or `{site, incognito, reason: 'site-banners-off-by-you'}` for the full page (PC25).
  - **`GET_SITE_STATUS` notes** gain:
    - `{kind: 'answered', at, platform}` with the action `choose-again`, while the site is not banners-off;
    - `{kind: 'no-banner-back'}` while the person has banners off for the site.
  - **Policy:** `CJPolicy.inputFor` adds `bannersOffSites: CJBannersOff.sites(incognito)`. `onStorageChanged` removes engine styles live for sites added to `bannersOffSites` by sync.
  - **Popup:**
    - the answered note shows with a "Choose again on this site" button;
    - after `CHOOSE_AGAIN`, it offers [Reload page] [Done], and reloads only on a click;
    - the "Something broken?" sheet shows the same note and button.
  - **Lifecycle:** `onWindowRemoved` drops `incognitoAnswered` and `incognitoBannersOff`.

- [ ] **Step 1: Write the failing tests**

`test/banners-off.test.js`:

```js
test('an optOut that succeeded records the site as answered, with platform and date; 501 sites keep the 500 most recent', async () => {});
test("CHOOSE_AGAIN deletes only the site's consent-state cookies in the tab's store, partitions included, and turns banners off for the site", async () => {});
test('a banners-off site is site-banners-off-by-you with Turn back on, and the engine is told enabled: false there', async () => {});
test('a quota failure keeps the site in local.unsyncedBannersOff, reported as not synced', async () => {});
test('junk in bannersOffSites reads as valid sites only', async () => {
  // ['https://a.test/x', 'co.uk', '*', 42, null, 'b.test'] -> ['a.test', 'b.test']; nothing throws
});
test('a banners-off choice synced in from another device removes engine styles live', async () => {});
test('Choose again never runs by itself', async () => {});
```

`test/cookie-classifier.test.js`:

```js
test('isConsentCookie is true for each consent-state name, and nothing else', () => {
  // false for __Host-sid, __Secure-x, cf_clearance, QueueITAccepted-x, __stripe_mid, _abck, datr, sb and AWSALB,
  // and for every sample name the authentication patterns match
});
```

`test/incognito-state.test.js`:

```js
test('incognito answered records and banners-off choices go with the last incognito window', async () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/banners-off.test.js test/cookie-classifier.test.js test/incognito-state.test.js` gives FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Add scenarios** in `consent.spec.js`, as their stories' Checks say:
  - **`undo-reject`** (E5), with its `localStorage` variant;
  - **`legit-consent-ui`** (A5, D6, E5).

  And extend `popup-states` in `popup.spec.js` (Task 16) with the `site-banners-off-by-you` state: its [Turn back on] does what it says.
- [ ] **Step 5: Run all tests**: `npm test && npm run test:e2e` gives PASS.
- [ ] **Step 6: Commit**

```bash
git add worker/banners-off.js utils/cookie-classifier.js background.js worker/engine.js worker/policy.js worker/messages.js worker/pauses.js worker/lifecycle.js popup/popup.js test/banners-off.test.js test/cookie-classifier.test.js test/incognito-state.test.js test/e2e/consent.spec.js test/e2e/popup.spec.js test/e2e/fixtures/consent/legit.html test/e2e/fixtures/consent/video.html
git commit -m "feat: Cookie Jar says where it answered a banner and lets the person choose again on that site"
```

---

### Task 19: Stats counters

**Files:**
- Create: `utils/stats.js`, `worker/stats.js`, `test/stats.test.js`
- Modify:
  - `background.js`;
  - `worker/cookies.js`: `count` feeds `CJStats`; `appendBlockedLog` and `LOG_CAP` go;
  - `worker/lifecycle.js`: migration at start, incognito purge;
  - `fullpage/fullpage.html` (load `utils/stats.js`; the "Year" button becomes "Last 90 days"), `fullpage/fullpage.js`;
  - `test/store.test.js`, `test/incognito-state.test.js`, `test/e2e/fullpage.spec.js`;
  - `test/cookie-wiring.test.js`: Phase 1's `blockedLog keeps its shape and its 50000 cap…` becomes `stats count batches due together without losing one`.

**Interfaces:**
- Produces:
  - **`CookieJarStats`** (pure; loaded by the worker and the full page):
    - `empty()` returns `{format: 1, days: {}, today: {date, hours: number[24], bySite: {}}}`.
    - `add(stats, {category, site}, now)` counts the deletion three ways: `days[YYYY-MM-DD] = {total, byCategory}` by local date, `today.hours[h]`, and `today.bySite[site]`. `bySite` keeps at most 100 sites; a new site past that is counted in the totals only.
    - `rollover(stats, now)` drops `today` (site names included) when the date changes, and drops days older than 90.
    - `fromLog(blockedLog, now)` returns category counts per day, with no site names.
    - `series(stats, period, now)` returns `[{label, total, byCategory}]`. The period is one of `'today'` (24 hours), `'week'` (7 days), `'month'` (30 days) or `'all'` (up to 90 days, labelled "Last 90 days") (PC17).
    - `toCsv(stats)` gives one row per day: `date,total,` then the categories.
  - **`CJStats`:**
    - `add(storeId, entries)` buffers the entries and flushes at most every 5 s, to `local.stats` or `session.incognitoStats`.
    - `migrate()` runs at start. When `local.blockedLog` exists, it merges `fromLog` into `stats` and removes `blockedLog`, once. This fixes finding M4: `blockedLog` was rewritten whole on each batch.
    - `clear()` is used by `FORGET_HISTORY` (Task 22).
  - **`CJCookies.count`** feeds `CJStats.add` with confirmed removals only.
  - **The badge (spec 1183) is unchanged.** Phase 1 shipped it under R29: a confirmed deletion counts on every same-store tab whose top site, or one of whose frame sites, matches the cookie's site (`CJTabs.addBlocked`). `CJStats.add` sits beside `CJTabs.addBlocked` and never replaces it. Phase 1's badge tests in `test/cookie-wiring.test.js` must still pass.
  - **Full page.** The Stats panel and the CSV export read the counters. Per-site views cover today only. A page in an incognito context (`chrome.extension.inIncognitoContext`) reads `incognitoStats`.

- [ ] **Step 1: Write the failing tests**

`test/stats.test.js` (unit `stats`, H5 and H10):

```js
test('add counts by day and category, with hours and site names for today only', () => {});
test('H10: no site name is kept for any day before today', () => {});
test('days older than 90 are dropped; bySite keeps at most 100 sites', () => {});
test('fromLog turns a 50 000-entry blockedLog into category counts with no site names', () => {});
test('H5: 10 000 deletions in a burst make at most one stats write per 5 s', async () => {});
test('a remove that removed nothing is not counted', async () => {});
test('the migration runs once and removes blockedLog', async () => {});
test('series: today has 24 hours, week 7 days, month 30 days, all at most 90', () => {});
```

`test/store.test.js` (unit `state-store`, H4):

```js
test('200 interleaved hold, pause and stats events lose no update', async () => {});
```

`test/incognito-state.test.js`:

```js
test('incognito stats stay in session and go with the last incognito window', async () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/stats.test.js test/store.test.js test/incognito-state.test.js` gives FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Update** Phase 1's `fullpage-stats` scenario to seed `stats` instead of `blockedLog`. A logged category still shows as text.
- [ ] **Step 5: Run all tests**: `npm test && npm run test:e2e` gives PASS.
- [ ] **Step 6: Commit**

```bash
git add utils/stats.js worker/stats.js background.js worker/cookies.js worker/lifecycle.js fullpage/fullpage.html fullpage/fullpage.js test/stats.test.js test/store.test.js test/incognito-state.test.js test/cookie-wiring.test.js test/e2e/fullpage.spec.js
git commit -m "feat: daily stats counters replace the blocked log; site names are kept for today only"
```

---

### Task 20: Visit-scoped analytics IDs

**Files:**
- Create: `worker/visits.js`, `test/visits.test.js`, `test/e2e/visits.spec.js`
- Create fixtures in `test/e2e/fixtures/visits/`: `ab.html` (picks a variant from `_ga`; `?p=1` to `?p=5` link in a row), `cookie-check.html`
- Modify:
  - `utils/cookie-rules.js`, `worker/cookies.js` (`consider`);
  - `background.js`: load the module; `onCommitted`, `tabs.onRemoved` and `onTabReplaced` call `CJVisits`;
  - `worker/lifecycle.js`: the start-up sweep and the incognito purge;
  - `test/cookie-rules.test.js`, `test/incognito-state.test.js`.

**Interfaces:**
- Consumes: `CJCookies.consider(cookies)` (internal today; this task adds it to `CJCookies`' exports), `CookieClassifier.classifyCookie`, `CookieJarSite.siteOf`.
- Produces:
  - **`CookieJarRules.deleteReason(classification, prefs, customRules, ctx)`** returns `null | 'chip' | 'pattern' | 'age' | 'mode'`: the step of spec 5.5's order that decided. `shouldDelete` becomes `deleteReason(...) !== null`, with unchanged results.
  - **`CJVisits` events:** `onTopCommit(tabId, site, incognito, now)` and `onTabGone(tabId)`.
  - **`CJVisits.defers(cookie, reason, category, incognito, now)`** is true when all of these hold (PC16):
    - `reason === 'mode'`;
    - `category === 'analytics'`;
    - the cookie is unpartitioned;
    - its site has an open visit that started less than 24 h ago.
  - **Releases.** When the last tab leaves a site, or a visit passes 24 h, that site's first-party analytics cookies in that store go to `CJCookies.consider`. The 24-hour limit is checked at that site's next cookie event or commit.
  - **`CJVisits.sweepAtStart()`** runs only when `session.visits` is absent. It queues the first-party analytics cookies of sites with no open tab.
  - **Storage:** `session.visits = {regular: {[site]: {since, tabs: number[]}}, incognito: {...}}`. Each entry exists only while a tab is on its site.

- [ ] **Step 1: Write the failing tests**

`test/visits.test.js` (D8's unit check):

```js
test('D8: a first-party _ga written again while a tab is on the site is not deleted', async () => {});
test('D8: it is deleted when the last tab leaves the site', async () => {});
test('D8: it is deleted after 24 hours with a tab always open (injected clock)', async () => {});
test('D8: the start-up sweep deletes it for sites with no open tab, and runs only on a fresh session', async () => {});
test('D8: a third-party _ga and a first-party _fbp are still deleted within the grace', async () => {});
test("PC16: the person's pattern, chip or age rule still deletes _ga at once", async () => {});
test('visits stay bounded: 500 tabs opened and closed leave session.visits empty', async () => {});
```

`test/cookie-rules.test.js`:

```js
test('deleteReason names the step that decided; shouldDelete gives the same results as before', () => {});
```

`test/incognito-state.test.js`:

```js
test('incognito visits go with the last incognito window', async () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/visits.test.js test/cookie-rules.test.js test/incognito-state.test.js` gives FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Add scenarios** in `visits.spec.js`, as their stories' Checks say:
  - **`ab-stable`** (D8);
  - **`cookie-check-login`** (D9).
- [ ] **Step 5: Run all tests**: `npm test && npm run test:e2e` gives PASS.
- [ ] **Step 6: Commit**

```bash
git add worker/visits.js utils/cookie-rules.js worker/cookies.js background.js worker/lifecycle.js test/visits.test.js test/cookie-rules.test.js test/incognito-state.test.js test/e2e/visits.spec.js test/e2e/fixtures/visits/ab.html test/e2e/fixtures/visits/cookie-check.html
git commit -m "feat: first-party analytics IDs stay for the visit and go when the person leaves or after 24 hours"
```

---

### Task 21: Reporting

**Files:**
- Create: `utils/report.js`, `worker/report.js`, `test/report-url.test.js`, `test/report-wiring.test.js`
- Modify:
  - `background.js`: load both; `tabs.onRemoved` calls `CJReport.onTabRemoved`;
  - `worker/engine.js`, `worker/cookies.js`, `worker/breakage.js`, `worker/messages.js`;
  - `popup/popup.html`, `popup/popup.css`, `popup/popup.js`;
  - `fullpage/fullpage.js`;
  - `test/e2e/popup.spec.js`.

**Interfaces:**
- Consumes: `CJLive.forTab` (Task 12); `chrome.windows.get` for the window state; `CookieJarSite.isPublic`; the version from `chrome.runtime.getManifest().version`.
- Produces:
  - **`CookieJarReport`** (pure; loaded by the worker, the popup and the full page):
    - `fieldsOf(diagnostics, {site, version, whatHappened, includeNames})` returns `{title, site, version, whatHappened, diagnostics}`.
      - `title` is "Broken site: {site}", or "Broken site" when the site is left out.
      - `site` is the registrable domain or "(not included)".
      - `whatHappened` is the text or "(not given)" (PC19).
      - `diagnostics` is plain text: the events, then the deletion counts by category and rule, then the cookie names, only when `includeNames` is set.
    - `textOf(fields)` gives "Site", "Version", "What happened" and "Diagnostics", in that order, with the diagnostics inside a fenced `text` code block.
    - `buildText(diagnostics, options)` is `textOf(fieldsOf(diagnostics, options))` (spec 5.10).
    - `buildUrl(fields)` gives `https://github.com/jonathannnty/cookie-jar/issues/new?template=broken-site.yml` with the parameters `title`, `site`, `version`, `what-happened` and `diagnostics`. It is at most 6,000 characters: the diagnostics are cut first, ending in "[truncated]".
    - `sanitiseName(name)` reduces a name to `[A-Za-z0-9_.-]` and at most 40 characters. At most 40 names are listed, and never a value.
  - **`CJReport`** keeps `session.diagnostics[tabId] = {events, counts, names}` (PC18):
    - `record(tabId, event)` adds to `events`, the last 50. `event` is one of:
      - `{kind: 'mode', mode, autoReject, reasons}`;
      - `{kind: 'engine', platform, action, why?}`;
      - `{kind: 'auto-pause', reason}`.

      Each event stores `at`, and the text shows the time relative to the first event.
    - `deleted(tabId, {category, rule, name})` never adds an event, so a burst of deletions cannot push the engine events out. It counts the deletion in `counts`, one bucket per minute with `byCategory` and `byRule`, kept for 10 minutes (spec 5.10: "counts by category and rule"). It keeps the sanitised name in `names`: at most 40, each kept 10 minutes, a name seen again refreshing its time. Deletions are buffered in memory and written at most every 5 s.
    - `onTabRemoved(tabId)`.
  - **Messages:**

    | Message | Reply or effect |
    |---|---|
    | `BUILD_REPORT {tabId, includeSite, includeNames, whatHappened}` | `{text, fields, site, isPublic}`; nothing opened or sent |
    | `OPEN_REPORT {tabId, route: 'github' \| 'private', fields}` | opens `buildUrl(fields)`, or stores `session.reportDraft = {text: textOf(fields), at}` and opens `fullpage/fullpage.html?panel=contact&report=1&from=<tabId>`; the tab opens with `active: false` while the reported tab is live or its window is fullscreen |
    | `TAKE_REPORT_DRAFT` | `{text}`, then the draft is deleted; null when it is older than 10 minutes |
  - **Popup report sheet.** "Report this site" appears on step 2 of "Something broken?", and is the only offer in the `not-web` and `no-access` sheets. The sheet holds:
    - the preview in a `<pre>` (with `textContent`);
    - "Include the site ({site})", unticked by default when `!isPublic` (F7);
    - "Include cookie names", unticked by default;
    - "What happened (optional)";
    - the buttons [Open on GitHub] [Send privately] [Copy].

    Each change rebuilds the preview.
    - [Open on GitHub] first says "This becomes a public issue under your GitHub account." with [Continue to GitHub] [Back]. Only [Continue to GitHub] sends `OPEN_REPORT`.
    - [Copy] calls `navigator.clipboard.writeText`. If it rejects, the preview text is selected and the toast says "Select the text and press Ctrl+C to copy."
  - **Full page.** With `?panel=contact&report=1`, it opens the contact panel, calls `TAKE_REPORT_DRAFT`, and fills the message ("Broken site report" as the subject). Nothing is sent until the person submits.

- [ ] **Step 1: Write the failing tests**

`test/report-url.test.js` (unit `report-url`: F3, F7, M7):

```js
test('the text has Site, Version, What happened and Diagnostics in that order; diagnostics sit in a text code block, names last', () => {});
test('no path, query or cookie value ever appears; only the registrable domain', () => {});
test('names appear only when ticked: at most 40, each reduced to [A-Za-z0-9_.-] and 40 characters', () => {});
test('crafted names such as _ga_www.evil.example and ajs_GH-1 appear only inside the code block', () => {});
test('F7: intranet, wiki.acme.internal, 10.20.30.40, [fd00::1] and nas.local never appear unless the box is ticked', () => {});
test('buildUrl uses the field ids site, version, what-happened and diagnostics, and stays within 6000 characters, truncated with a note', () => {});
```

`test/report-wiring.test.js`:

```js
test('the diagnostics keep the last 50 events per tab, and go with the tab', async () => {});
test('deletions are counted by category and rule over 10 minutes, apart from the events: 1000 deletions leave the engine events in place', async () => {});
test('names: at most 40 per tab, each kept 10 minutes; deletions are written at most once per 5 s', async () => {});
test('BUILD_REPORT returns the preview and opens nothing', async () => {});
test('OPEN_REPORT opens in the background while the reported tab is live or its window fullscreen, else in front', async () => {});
test('the private route stores the draft; TAKE_REPORT_DRAFT returns it once, and nothing older than 10 minutes', async () => {});
test('diagnostics stay bounded: 200 tabs of 1000 events and 1000 deletions keep 50 events, 10 count buckets and 40 names per tab', async () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/report-url.test.js test/report-wiring.test.js` gives FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Verification (external fact).** Does `navigator.clipboard.writeText` succeed from the popup after a click, with no `clipboardWrite` permission? Record the result in the ledger. The fallback covers a refusal.
- [ ] **Step 5: Add scenarios** in `popup.spec.js`. The harness routes `https://github.com/**` and `https://formspree.io/**` to a recorder that answers 200 with an empty body.
  - **`popup-broken-flow`** (F1, F3, F7):
    - "Report this site" opens the preview with no network request;
    - no github.com request happens before [Continue to GitHub];
    - the private route makes no request before the person submits the form;
    - with a fullscreen tab, GitHub and the contact form each open in the background, and the tab stays fullscreen.
  - **`popup-states`** (G1): Report can be reached from each state on a web page.
- [ ] **Step 6: Run all tests**: `npm test && npm run test:e2e` gives PASS.
- [ ] **Step 7: Commit**

```bash
git add utils/report.js worker/report.js background.js worker/engine.js worker/cookies.js worker/breakage.js worker/messages.js popup/popup.html popup/popup.css popup/popup.js fullpage/fullpage.js test/report-url.test.js test/report-wiring.test.js test/e2e/popup.spec.js
git commit -m "feat: report a broken site after a preview: open on GitHub, send privately or copy"
```

---

### Task 22: Full page: one list of pauses and holds, and "Forget Cookie Jar's history"

**Files:**
- Modify:
  - `fullpage/fullpage.html`: load `utils/status-copy.js` and `utils/report.js`;
  - `fullpage/fullpage.js`, `worker/messages.js` (`GET_PAUSES`, `FORGET_HISTORY`), `test/e2e/fullpage.spec.js`.
- Create: `test/history.test.js`

**Interfaces:**
- Consumes:
  - `CJPauses.list`, `CJBreakage.autoPauses`, `CJHolds.current`, `CJLive.forTab` (for each open tab of the caller's context), `CJBannersOff.sites`;
  - `CJStats.clear`;
  - `CookieJarReport.buildText` (Task 21), `CookieJarStatus.clock`.
- Produces:
  - **`GET_PAUSES {incognito, detail: true}`** returns:
    ```
    { sites: [{ site, you, synced, bannersOff, bannersSynced,
                auto: [{ kind, reason, until, repeat }], holds: [{ kind: 'signin' | 'live', until }], names }] }
    ```
    There is one entry per site, filtered by the caller's incognito context. `names` is present only for a site marked "breaks repeatedly" (Task 13 stores them only on a repeat). Without `detail`, the reply stays Phase 1's.
  - **The "Paused sites" section** (Customize panel) has one row per site:
    - its reasons: "you", each automatic reason's text, and "breaks repeatedly" when `repeat`;
    - the expiry (`clock`), and "not synced";
    - one [Resume], which sends `RESUME_SITE {site, incognito}`.

    Active holds are listed with their end time and no button (G1). Sites where the person turned banners off are listed with [Turn back on], which sends `TURN_BACK_ON {site, incognito, reason: 'site-banners-off-by-you'}`, and "not synced".
  - **A "breaks repeatedly" row** lists its stored cookie names (at most 10, from the trip that made it repeat; none when that trip touched a sign-in) and has [Copy report]. That copies `buildText` for the site with "This site breaks repeatedly while Cookie Jar is on" and the names. The names go when the row does.
  - **Per-site rules** for a paused site show "not applied while paused" (G8).
  - **`FORGET_HISTORY`** replies `{ok, kept: ['pauses', 'rules', 'banners-off']}`.
    - It clears `stats`, `incognitoStats`, `diagnostics`, `autoPauses`, `incognitoAutoPauses`, `breakage`, `incognitoBreakage`, `breakageTabs`, `answered` and `incognitoAnswered`, and the `!` mark on open tabs.
    - It keeps `preferences`, `customRules`, `pausedSites`, `bannersOffSites` and the unsynced lists.
    - The button "Forget Cookie Jar's history" asks first. Afterwards the page says: "Cleared statistics, diagnostics, automatic pauses and answered-banner records. Kept your paused sites, your rules and the sites where you answer banners yourself."

- [ ] **Step 1: Write the failing tests** in `test/history.test.js`:

```js
test('GET_PAUSES detail: one entry per site with every reason, expiry, holds, banners-off and the not-synced marks', async () => {});
test('an incognito caller sees only incognito records; a regular caller sees none of them', async () => {});
test('FORGET_HISTORY clears stats, diagnostics, automatic pauses, breakage and answered records, and keeps pauses, rules and banners-off sites', async () => {});
test('GET_PAUSES lists names only for a site marked breaks repeatedly; FORGET_HISTORY leaves none in local or session storage', async () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/history.test.js` gives FAIL.
- [ ] **Step 3: Implement.** Render every stored string with `textContent` (H11).
- [ ] **Step 4: Add scenarios** in `fullpage.spec.js`, as their stories' Checks say:
  - **`paused-list`** (F4);
  - **`forget-history`** (H10).
- [ ] **Step 5: Run all tests**: `npm test && npm run test:e2e` gives PASS.
- [ ] **Step 6: Commit**

```bash
git add fullpage/fullpage.html fullpage/fullpage.js worker/messages.js test/history.test.js test/e2e/fullpage.spec.js
git commit -m "feat: the full page lists every pause, hold and banners-off site, and forgets Cookie Jar's history on request"
```

---

### Task 23: Import preview and pattern preview

**Files:**
- Create: `utils/settings-file.js`, `test/import.test.js`, `test/e2e/import.spec.js`
- Create fixtures in `test/fixtures/import/`: `v1.json`, `hostile.json`, `session-pattern.json`
- Modify:
  - `options/options.html`, `options/options.js`;
  - `fullpage/fullpage.html`, `fullpage/fullpage.js`: remove the duplicated `readSettingsFile` and `importSettings` and the export builders. Phase 1 deferred this: "extract the byte-identical import/export helpers (options.js, fullpage.js) into utils/ when the import preview with merge/replace lands";
  - `utils/cookie-rules.js`, `test/cookie-rules.test.js`.

**Interfaces:**
- Consumes: `CookieJarSettings.write` (Task 17), `IMPORT_PAUSES {sites, mode}`, `CookieJarSite.normaliseSiteInput`, `CookieJarRules.migrateCustomRules`.
- Produces:
  - **`CookieJarSettingsFile`:**
    - `read(text)` returns `{ok, settings: {preferences, customRules, sites}, errors: string[]}`. It runs every value through the manual-input normalisers, and converts v1 files, including `pausedDomains` hostnames.
    - `build({preferences, customRules, sites})` returns the file text.
    - `preview(current, incoming, mode: 'merge' | 'replace')` returns `[{area: 'preferences' | 'rules' | 'patterns' | 'pauses' | 'floor', change: 'add' | 'remove' | 'change', text}]`.
    - `patternMatches(pattern, cookies, prefs, rules)` returns `[{name, domain}]`: the stored cookies the pattern would delete after the floor. It never returns values. The page reads `chrome.cookies.getAll({partitionKey: {}})` from the regular store and drops every value at once, before it calls `patternMatches`.
  - **`customRules.floorOverrides`** holds at most 50 exact names (PC20). `deleteReason` deletes a floor or keep-list cookie only when its exact name is listed there and an exact-name pattern names it.
  - **Pattern input (B11).** Adding a typed pattern shows `patternMatches` (names and sites, with `textContent`) and writes nothing until [Add pattern].
    - An exact name that hits the floor first asks "Delete {name} even though Cookie Jar keeps it to protect sign-ins and settings?" with [Delete {name}] [Cancel].
    - Only [Delete {name}] adds the name to `floorOverrides`.
  - **Import** (Options and the full page) shows `preview` with [Merge] [Replace] for pauses. Nothing is written before [Import]. It then writes through `CookieJarSettings.write` and `IMPORT_PAUSES`.

- [ ] **Step 1: Write the failing tests**

`test/import.test.js` (unit `import`, H11):

```js
test('malformed and hostile files are rejected or normalised', () => {});
test('B11: a *session* pattern still leaves floor cookies kept', () => {});
test('G8: a rule for co.uk is rejected', () => {});
test("H9: a v1 file's paused hostnames become sites", () => {});
test('preview lists every change; merge and replace differ only in pauses', () => {});
test('patternMatches lists only cookies the rule would delete after the floor, with no values', () => {});
```

`test/cookie-rules.test.js`:

```js
test('an exact name in floorOverrides is deleted by its exact pattern; every other floor cookie is kept', () => {});
test('floorOverrides keeps at most 50 exact names and refuses wildcards', () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/import.test.js test/cookie-rules.test.js` gives FAIL.
- [ ] **Step 3: Implement.** Options and the full page then call the shared helpers only.
- [ ] **Step 4: Add scenarios** in `import.spec.js`, as their stories' Checks say:
  - **`import-preview`** (H11);
  - **`custom-pattern-preview`** (B11).
- [ ] **Step 5: Run all tests**: `npm test && npm run test:e2e` gives PASS.
- [ ] **Step 6: Commit**

```bash
git add utils/settings-file.js options/options.html options/options.js fullpage/fullpage.html fullpage/fullpage.js utils/cookie-rules.js test/import.test.js test/cookie-rules.test.js test/e2e/import.spec.js test/fixtures/import/v1.json test/fixtures/import/hostile.json test/fixtures/import/session-pattern.json
git commit -m "feat: imports and new patterns show what they would change before anything is written"
```

---

### Task 24: Packaging guard, no web-accessible resources, and the privacy checks

**Files:**
- Create: `scripts/package-guard.mjs`, `test/package-guard.test.js`, `test/e2e/privacy.spec.js`
- Modify:
  - `scripts/package.mjs`;
  - `manifest.json`: remove `web_accessible_resources` (finding M9: it exposes `fullpage/*`, `utils/*`, `styles/*` and `icons/*` to every page);
  - `.github/workflows/ci.yml`, only if Step 5 says so.

**Interfaces:**
- Produces:
  - **`checkPackage(shipped: string[], root)`** returns `{missing: string[]}`. `shipped` is the array `listShipped(root)` returns (`scripts/ship-list.mjs`). These files must be in it and exist under `root`:
    - every file `manifest.json` names (background, content scripts, icons, popup, options page);
    - every file in `background.js`'s `importScripts` calls;
    - every `<script src>`, `<link href>` and CSS `url()` of each shipped page.

    A test passes the list with one file removed.
  - **`scripts/package.mjs`** runs the guard on `listShipped()` before it zips. It exits 1 and lists what is missing.
  - **`get-cookies`** (H7) is built already: Phase 1's "GET_COOKIES carries no values" in `test/cookie-wiring.test.js`. It must still pass.

- [ ] **Step 1: Write the failing tests**

`test/package-guard.test.js` (unit `package-guard`, story M6):

```js
test('the packaged tree passes the guard', async () => {});
test('removing any one file named in the manifest, an importScripts call or a page makes the guard fail', async () => {});
test('finding M9: manifest.json has no web_accessible_resources', () => {});
```

- [ ] **Step 2: Run and confirm failure**: `node --test test/package-guard.test.js` gives FAIL.
- [ ] **Step 3: Implement** the guard and the manifest change.
- [ ] **Step 4: Add scenarios** in `privacy.spec.js`:
  - **`no-network`** (H7). Every request not to a `*.test` host or a `chrome-extension:` URL is aborted and recorded with `context.route('**/*')`. This runs across the fixtures, first install included (`launch({firstRun: true})`), and while opening the popup, Options and the full page. Nothing is recorded.
    - Verify first (an external fact) that a service-worker `fetch` reaches `context.route`. Some Playwright versions need `PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS=1`.
    - A probe `fetch('https://probe.invalid/')` evaluated in the worker must be recorded, or the check proves nothing.
  - **`extension-probe`** (H7). A page's `fetch('chrome-extension://<id>/icons/icon16.png')` fails.
  - **`popup-offline-fonts`** (H7). With `fonts.googleapis.com` and `fonts.gstatic.com` aborted, the popup's rows are visible within 1 s.
- [ ] **Step 5: Run all tests**: `npm test && npm run test:e2e && npm run package` gives PASS, and the guard reports nothing missing.
  - Time `npm run test:e2e`. If it takes over 5 minutes, split CI's `scenarios` job into two jobs: `node --test --test-concurrency=1 --test-shard=1/2 "test/e2e/*.spec.js"` and `--test-shard=2/2`, each keeping the job's `actions/checkout@v7` (with `fetch-depth: 0` and `persist-credentials: false`) and `actions/setup-node@v7` steps. Otherwise leave `ci.yml` unchanged.
- [ ] **Step 6: Commit**

```bash
git add scripts/package-guard.mjs scripts/package.mjs manifest.json test/package-guard.test.js test/e2e/privacy.spec.js
git add .github/workflows/ci.yml   # only if Step 5 split the job
git commit -m "build: a packaging guard, no web-accessible resources, and checks that nothing leaves the browser"
```

---

### Task 25: 1.1.2's leftover stylesheet at update (R54)

R54: Phase 1's review recommended trying `chrome.scripting.removeCSS` for 1.1.2's USER-origin stylesheet at update. Phase 1 kept the `!` mark, which the spec specifies. Without this, people with auto-reject off keep 1.1.2's sheet in open tabs until they reload a marked tab. This task finds out whether removal works, and wires it only if it does.

**Files:**
- Modify: `test/e2e/update.spec.js`; `worker/lifecycle.js` and `test/lifecycle.test.js` only if Step 1 finds that removal works

**Interfaces:**
- Consumes:
  - `CJLifecycle.onInstalled({reason, previousVersion})` and two of its internal functions: the numeric gate `fromLegacy(previousVersion)` (true for 1.1.2 and before, and for a version it cannot read), and `markLegacySheets(prefs)`, which marks the open web tabs that may hold 1.1.2's sheet (auto-reject off, or a host paused in 1.1.2);
  - Phase 1's `update-cleanup` case in `update.spec.js`: its 1.1.2 set-up (`prepareExtension({ref: 'e589faf'})`) and its `sheetHides(page)` probe.
- Produces, only if Step 1 finds that removal works:
  - **`LEGACY_SHEET_CSS`** in `worker/lifecycle.js`: the exact text 1.1.2 inserted. 1.1.2 built it rather than writing it out (`git show e589faf:background.js`): `CONSENT_BANNER_SELECTORS` (from line 73), `HIDE_PROPS` (line 157), and `CONSENT_BANNER_CSS` (lines 158 to 160). Copy the selectors and `HIDE_PROPS` verbatim and build the string the same way.
  - **`removeLegacySheets(tabIds)`.** `markLegacySheets(prefs)` now resolves to the tab ids it marked, and `onInstalled` passes them on, inside the same `fromLegacy(previousVersion)` branch. For each tab it calls `chrome.scripting.removeCSS({target: {tabId, allFrames: true}, css: LEGACY_SHEET_CSS, origin: 'USER'})`; a call that throws is logged and skipped. It changes no tab record: the `!` mark and `needsReload` stay until the tab reloads (PC31).

- [ ] **Step 1: Investigate** with a new case, **`legacy-sheet-removal`**, in `update.spec.js`, set up as `update-cleanup` is.
  1. Under 1.1.2, open a page on a host paused there (`pausedDomains`), where 1.1.2 inserts its sheet. Update to this build.
  2. Build 1.1.2's sheet text in the test: evaluate, in `node:vm`, the `CONSENT_BANNER_SELECTORS`, `HIDE_PROPS` and `CONSENT_BANNER_CSS` statements of the 1.1.2 `background.js` the harness extracted.
  3. External fact, checked first: `removeCSS` removes only a sheet whose text matches exactly. From the new worker, call it with that text changed by one byte: `sheetHides(page)` stays true.
  4. Call it with the exact text, and record whether `sheetHides(page)` turns false.

  Record the result in the ledger. (The unit job's checkout is shallow, so only this e2e case, whose job fetches full history, may read `e589faf`.)
- [ ] **Step 2: If removal works,** write the failing tests in `test/lifecycle.test.js`:

```js
test('an update from 1.1.2 or before calls removeCSS with LEGACY_SHEET_CSS, origin USER, on each tab it marks; an update from 1.2.0 or 1.10.0 never calls it', async () => {});
test('a tab where removeCSS throws is skipped; no tab record changes (PC31)', async () => {});
```

  Run `node --test test/lifecycle.test.js`: FAIL. Implement `LEGACY_SHEET_CSS`, `removeLegacySheets` and the call; run again: PASS. The `legacy-sheet-removal` case then drops its own `removeCSS` calls. It asserts that within 5 s of the update `sheetHides(page)` is false with no reload, while the `!` mark still shows (PC31). By the fact Step 1 checked (item 3), that also proves `LEGACY_SHEET_CSS` matches 1.1.2's text byte for byte.
- [ ] **Step 3: If it does not work,** leave `worker/lifecycle.js` and `test/lifecycle.test.js` alone. The case keeps its own calls, and asserts that `sheetHides(page)` stays true and the `!` mark still shows.
- [ ] **Step 4: Run all tests**: `npm test && npm run test:e2e` gives PASS.
- [ ] **Step 5: Commit**

```bash
git add test/e2e/update.spec.js
git add worker/lifecycle.js test/lifecycle.test.js   # only if Step 2 applied
git commit -m "fix: an update from 1.1.2 takes its leftover stylesheet out of open tabs"
# or, after Step 3: git commit -m "test: 1.1.2's leftover stylesheet cannot be removed at update; the mark stays"
```

---

## Not in this plan (Phase 3, spec section 6)

- **Phase 3:**
  - the canary;
  - the documents and privacy texts;
  - the issue template `.github/ISSUE_TEMPLATE/broken-site.yml`. Task 21's URL names it, and a report opened before it exists lands on GitHub's plain new-issue form;
  - the version bump to 1.2.0.
- **For Phase 3's documents:** `store-listing.md` lines 57 and 81 already conflict with Phase 1. Lines 14, 53 and 122 ("in real time", "Real-time blocking", "removed immediately") conflict with Task 20, as does the README's "Real-time blocking".
- **Phase 1's other deferred minor findings**, which this plan does not name, are Phase 3's to triage.
- **The owner's steps:**
  - pushing, opening the PR, and the Web Store upload;
  - before the weekly workflow's first run, turning on "Allow GitHub Actions to create and approve pull requests" (Task 3, Step 7);
  - the verification items in Task 3's Steps 5 and 7, at the workflow's first real runs;
  - `package.json`'s `test:integration` script (R53).

