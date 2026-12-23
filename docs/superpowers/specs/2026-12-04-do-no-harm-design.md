# Do no harm: Cookie Jar steps back when it should, and notices when it breaks something

- **Date:** 2026-12-04
- **Status:** approved by the owner on 2026-12-04, with decisions Q1 to Q4 settled (section 8)
- **Branch:** `feat/do-no-harm` (from `master` at `e589faf`, v1.1.2)
- **Companion:** [`docs/user-stories.md`](../../user-stories.md) holds the scenarios. Every requirement here traces to a
  story id (A1, B5, ...).
- **Evidence:** the investigation reports in `.superpowers/research/2026-12-04/reports/`, and the gap review in
  `.superpowers/research/2026-12-04/gaps/` (`consolidated.json`, with the designer's calls in `decisions.md`). Both are
  local and untracked.

## 1. Why

**The incident.** During a live HackerRank interview, Cookie Jar 1.1.2 turned the screen black "after some time". We
reproduced it on a byte-exact replay of HackerRank's page. HackerRank wraps its interview app in
`<div class="root-container show-cookie-banner">`. Cookie Jar's fallback banner hider ran after the consent engine had
given up looking: 17 to 65 seconds after load in our runs, and up to about 19 minutes on a quiet page (inferred). Its
selector `[class*="cookie-banner"]` matched that root and set it to `display: none !important`. Pausing the site or
turning auto-reject off made it worse: neither changed the open page, and the next load went black within about
3 seconds.

**The pattern behind it.** The same investigation found the incident was one case of a general problem. Cookie Jar
acted on guesses:
- 66 of its 129 hide selectors are generic guesses, 48 of them substring matches;
- it deleted cookies by name, so Facebook's login cookies and everyone's language cookies went too;
- its "off" switches turned on a different, more invasive behaviour.

Nothing in the project could notice any of this before a user hit it.

**What the owner asked for:**
1. Account for scenarios up front instead of by trial and error.
2. Never impede what the person is doing, while still doing the job.
3. Write user stories.
4. Answer the interview question "what if the authentication domains change?" with a process that needs no humans.

**The answer to the interview question.**
- At runtime, sign-in is recognised by its shape: OAuth, OIDC and SAML parameters, login popups, password submits. A
  provider that changes or adds domains is protected the first time anyone signs in through it.
- The hostname list becomes a backstop. A weekly GitHub Actions job regenerates it from the providers' own published
  metadata, runs the tests and opens a pull request.
- A human only approves releases, and approves removals, which are never automatic.

## 2. Goals, non-goals, anti-goals

**Goals**
1. Cookie Jar changes a page only on positive evidence of a known consent platform (stories A1, A3, A5, D6, E2, E7).
2. Pausing a site, snoozing, a hold, or an automatic pause after breakage means no page changes and no cookie
   deletions there, effective immediately, even in an engine that is still detecting (A2, E8, G3, G4). Turning banner
   handling off, by the person or automatically (E4, E6), stops only page changes. Section 5.3 says which sites and
   cookies each record covers.
3. Sign-in flows are protected without depending on a hand-kept list (B1 to B9).
4. Cookie Jar notices likely breakage and steps back by itself, visibly (B10, E4, E6, F2).
5. The popup tells the truth about what Cookie Jar is doing and why (G1, G2).
6. Every story has an automated check, and CI runs them on every change (M3, M4).
7. The sign-in list stays current with no manual checking (M1, M2).

**Non-goals**
- Hiding banners the engine does not recognise. They stay visible (E2).
- Context-aware cookie blocking (by request initiator, or header-level with declarativeNetRequest). Deletion stays
  name-based, with the safety changes below.
- Remote configuration fetched at runtime. It is kept as a documented future option (section 7).
- A new visual design. The popup keeps its look; only the meaning of its controls changes.

**Anti-goals** (would make this a failure even if it "works")
- Any control or automatic state that switches on a more invasive behaviour.
- Any network request the person did not start.
- Writing anything learned in incognito to disk.
- A safeguard that a site can trivially abuse to switch protection off everywhere. Abuse must stay bounded to the
  top-level site the person is on (A8, B12).
- Reloading a page, or opening a tab or window, on Cookie Jar's own initiative. The only exception is the welcome page
  on a true first install. It opens in the background, and never while a window is fullscreen or a live session is
  known (section 5.11).

## 3. Constraints

- **Manifest V3, Chrome only.** Permissions stay as they are: cookies, activeTab, storage, tabs, scripting,
  webNavigation, `<all_urls>`. No `webRequest`, `alarms` or `notifications`, so there is no new install warning.
  `webNavigation` cannot see intermediate 302 hops or FedCM. Queue deferral covers the hops: every candidate waits
  5 s, and the navigating tab's sites wait until its navigation ends, up to 30 s (section 5.5). Classification covers
  FedCM (section 5.6).
- **Chrome Web Store policy.** All logic ships in the package. Only data may ever be fetched.
- **Code style.**
  - Classic scripts with `'use strict'` and global IIFE namespaces (`const X = (() => {...})()`).
  - The service worker loads them with `importScripts`.
  - Only vendored engines are bundled, with esbuild.
  - Tests use `node:test` and `vm`.
  - Commits use conventional prefixes (`feat|fix|docs|build|chore|refactor|test`).
  - Version bumps are separate commits.
- **Packaging.** `scripts/package.mjs` ships an allow-list (`FILES`, `DIRS`). New runtime files must sit under a shipped
  directory, or the lists must be extended.
- **Promises in the store listing and privacy policy.** "No data collection", "no external API calls", "never signed
  out". The design must keep them true, and the documents must be corrected where they are already untrue (section 5.13).
- **Service worker lifetime.**
  - Anything that must survive a restart lives in `chrome.storage.session` (in memory, up to 10 MB) or
    `chrome.storage.local`.
  - Listeners are registered synchronously at top level, and each awaits a single `ready` promise that loads state.
  - `chrome.storage.session` survives a worker restart, but it is cleared when the extension is disabled, reloaded or
    updated. Toggling "Allow in Incognito" also reloads the extension (section 5.4, "Updates and reloads").
  - One serialized writer applies every state change (section 5.3).

## 4. Approaches considered

| | Approach | Trade-off | Verdict |
|---|---|---|---|
| A | **Patch the incident.** Remove the matching selectors and fix pause. | Cheap. The next site with an unlucky class name breaks the same way, and still nobody finds out until a user does. | Rejected: it repeats the trial-and-error loop the owner wants to leave. |
| B | **Evidence-gated, fail-safe by default.** Act only on recognised consent platforms; one stand-down decision; sign-in detected by shape; self-detected breakage; scenario tests in CI. | Unknown banners stay visible. More moving parts in the service worker. | **Chosen** (owner decision Q1). The owner handed over the how. Prior art points the same way: uBlock Origin ships cookie-notice hiding off by default, Ghostery turns cosmetic rules off, Brave pruned generic rules that kept causing breakage, and the engine's authors dropped their filter list in v16. |
| C | **Remote kill-switch list** (DuckDuckGo's model). Fixes reach users without a store release. | Every install makes a weekly request, which contradicts "no external API calls". It needs hosting and a review process. | Deferred. B leaves room for it as a data-only, union-only add-on (section 7). |
| D | **Validated heuristic hiding.** Keep a generic fallback, but gate it with text, size and structure checks, and undo it on breakage. | Keeps some coverage of unknown banners. Every heuristic is a new way to hide the wrong thing; the engine's authors removed theirs in v16. | Rejected as a default. It could return later as an opt-in experiment. |

## 5. Design

### 5.1 Shape of the system

```
 page (engine: http/https frames only; content.js: also about:blank and srcdoc)
 ├─ vendor/autoconsent content bundle ── "init" ──►┐
 │      ◄── config: detect-only (autoAction null) ─┤
 │      ── "popupFound" ──────────────────────────►┤
 │      ◄── "optOut" only if policy is active ─────┤
 │          and no typing was seen                 │
 └─ content.js (read-only signals):                │
        LIVE_STATE  (fullscreen / live media / PiP / pointer lock; heartbeat)
        LOGIN_SUBMIT (activated login submit, or auth field names)
        AUTH_FORM   (a form with auth field names; names and action site only)
        input state, page snapshot on request      │
                                                   ▼
 service worker (background.js: thin wiring; one serialized state writer)
 ├─ CookieJarSite     eTLD+1 via vendored tldts; isLocal, isPublic
 ├─ CookieJarPolicy   ONE decision: active | banners-off | stand-down (+ every reason, until, actions)
 │     inputs: snooze, user pauses, automatic pauses, sign-in holds,
 │             live-session holds, sign-in provider list, local sites, tab state, prefs
 ├─ CookieJarAuth     URL / navigation sign-in detector  ─► holds
 ├─ CookieJarBreakage reload / redirect / banner-loop / covered-page / locked-page rules ─► automatic pauses
 ├─ CookieJarRules    should this cookie be deleted? (floor, keep rules, per-site rules, modes)
 ├─ CookieJarQueue    5 s grace, per-tab deferral, re-check, remove with storeId + partitionKey
 ├─ CookieJarReport   report text for the preview sheet (section 5.10)
 └─ state: storage.session (holds, tabs, diagnostics) · storage.local (automatic pauses, stats, answered)
           · storage.sync (prefs, rules, pausedSites, bannersOffSites)
```

Each `CookieJar*` module is a pure file under `utils/`, testable with `node:test` and `vm`. `background.js` only wires
chrome events to them.

### 5.2 Site identity

- **Unit.** A "site" is the registrable domain (eTLD+1), computed with the Public Suffix List including private suffixes.
  So `www.hackerrank.com` and `hackerrank.com` are one site, while `a.github.io` and `b.github.io` are two.
- **Library.** Vendor `tldts` (MIT), bundled by the existing esbuild step into `vendor/tldts/tldts.bundle.js` as an
  IIFE global. Call `getDomain(host, { allowPrivateDomains: true })`.
- **Hosts with no registrable domain.** IP addresses and `localhost` are their own site.
- **Shared wrapper.** `utils/site.js` (`CookieJarSite`) exposes `siteOf(urlOrHost)` and `sameSite(a, b)`. The
  classifier, policy, badge and pause code all use it in place of today's `www.` stripping and exact-hostname matches.
- **Local hosts (D7).** `isLocal(host)` is true for:
  - `localhost` and `*.localhost`;
  - loopback addresses (`127.0.0.0/8`, `[::1]`);
  - private IPv4 ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`);
  - link-local addresses (`169.254.0.0/16`, `fe80::/10`);
  - IPv6 unique local addresses (`fc00::/7`);
  - single-label hostnames;
  - `*.local`.

  `.test`, `.example` and other names are not local, so the e2e harness can use `.test` hosts. Local sites stand down
  by default (section 5.3). No automatic pause is ever recorded for a local site, even with "Run on local development
  sites" on (section 5.8). Reports from local sites are allowed, with the site unticked by default (section 5.10).
- **Public hosts (F7).** `isPublic(host)` is false for every local host (above), for IP literals, and for private-use
  names such as `.internal`, `.corp`, `.lan` and `.home.arpa`. Reports leave such sites unticked by default
  (section 5.10).

### 5.3 The policy: one decision point (contract 2)

`utils/policy.js` (`CookieJarPolicy`) is pure. Given the current state and a context, it returns:

```js
{ mode: 'active' | 'banners-off' | 'stand-down',
  reasons: [{ reason, until }],   // every reason that applies, top first; empty when simply active
  actions: [...] }                // at least one per reason (section 5.9)
// reason: 'snoozed' | 'paused-by-you' | 'auto-reloads' | 'auto-redirect-loop' | 'auto-banner-loop'
//       | 'auto-page-covered' | 'auto-page-locked' | 'signin-page' | 'signin-hold' | 'live-session'
//       | 'presenting' | 'local-site' | 'tab-unknown' | 'needs-reload' | 'banners-off-by-you'
//       | 'site-banners-off-by-you' | 'cookies-off-by-you' | 'not-web' | 'no-access'
// until: <epoch ms> | null
```

New reasons (D-14):
- `local-site`: the top-level host is local (`CookieJarSite.isLocal`, section 5.2) and the Options switch "Run on local
  development sites" is off, which is the default (D7).
- `presenting`: a window is fullscreen (F11) or a display capture runs (section 5.7). Page changes stop in every tab.
  Cookies are not held browser-wide.
- `auto-page-locked`: R4's second trigger. A hide-only action left the page scroll-locked (sections 5.4 and 5.8).
- `no-access`: an http(s) page where Cookie Jar cannot run: a host blocked by enterprise policy, a restricted page, or
  a page that never sent `init`.
- `tab-unknown` and `needs-reload`: a tab's state after the extension updates or reloads (section 5.4).
- `cookies-off-by-you`: tracker deletion is off on all sites, because optional cookies are allowed, every Advanced
  tracker category is allowed, or "Apply automatically" is off (G7). It is listed even when the mode is `active`.
- `site-banners-off-by-you`: the person turned banner handling off for this site with "Choose again on this site"
  (section 5.9).

**State records**

| Record | Key | Scope | Lifetime | Store |
|---|---|---|---|---|
| Snooze | global | stand-down | 1 hour, 3 hours or until tomorrow (`snoozeUntil`) | local |
| User pause | site | stand-down | until resumed | sync `pausedSites`; local if the sync write fails; session if made in incognito (section 5.11) |
| Automatic pause | site (top-level only) | stand-down, or banners-off | 7 days, ending only at the next top-level navigation; open-ended after a second strike of the same kind within 30 days (section 5.8) | local (session if incognito) |
| Sign-in hold | site (top-level only) | stand-down | 15 min, sliding, never more than 60 min in total. Popup holds: 2 min, 15 min with evidence, 30 min at most (section 5.6) | session |
| Hold suppression | site | stops a sign-in or live-session hold re-forming | 1 hour, after "Not signing in? Turn back on here" or its live equivalent | session |
| Live-session hold | tab | stand-down | while active (with a heartbeat) + 60 s | session |
| Whole-browser live signal (`presenting`) | global | banners-off in every tab (page changes only); cookies are not held browser-wide | while a window is fullscreen (F11) or a display capture runs, + 60 s. "Turn back on now" ignores it until the signal changes (section 5.7) | session |
| Local site | host (`isLocal`) | stand-down | while "Run on local development sites" is off (the default) | rule; the switch is in sync prefs |
| Unknown tab state | tab | stand-down | until the tab reports or makes a new top-level navigation (section 5.4) | session |
| Site banners off (by the person) | site | banners-off | until the person turns it back on | sync `bannersOffSites`, under the same rules as `pausedSites`; local if the sync write fails; session if made in incognito (section 5.11) |
| Sign-in provider match | URL (host, suffix or host+path) | stand-down for pages; cookie protection for listed hosts and tenants only (section 5.6) | permanent | bundled data |
| `prefs.autoConsent.enabled = false` | global | banners-off | until switched on | sync |

**How records apply**
- **Pages (engine `init`, and again before each `optOut`).** A frame is affected by records for its own site, and by
  records for its tab's top-level site.
  - A stood-down top-level site covers every frame in that tab.
  - Sign-in provider matches and structural sign-in URLs stand down the matching frame.
  - The engine runs detect-only, so the decision that counts is the one made when it reports a banner (section 5.4).
- **Cookies: two scopes (D-5).** `cookies.onChanged` has no tab context, so a hold on a frame's site would apply to
  that site across the whole profile. The scope therefore depends on who made the record:
  - **The person's own pause** holds the paused site's cookies everywhere, and cookies partitioned under it (G4). It
    also holds the cookies of any site that currently has a frame in a tab whose top-level site is paused. Frame
    presence is read from `webNavigation.getAllFrames` at each re-check. Advertising and tracking frames are included.
    There is no exclusion: contract 2 promises that off means off. Once the frame goes, its site is no longer held: a
    cookie kept while the frame showed is judged again at its next write, with no sweep.
  - **A snooze** holds every cookie.
  - **Everything a page can trigger** holds only the cookies of the tab's top-level site, plus cookies partitioned
    under it (`partitionKey.topLevelSite`). This covers sign-in holds, popup holds, live-session holds and every
    automatic pause (R1 to R4). Local-site stand-down has the same scope.
  - **An unknown tab state** (section 5.4) has the same narrow scope. That is all a hold lost with session storage
    could have covered. Outside incognito, the person's own pauses are in sync or local storage, so they survive and
    keep their wider scope.
- **Page-triggered holds stay narrow.** Sub-frame signals stand down that frame only. One signal holds at most 2 sites,
  and each tab has a budget of newly held sites (section 5.6).
- **Why this bound is enough.** Deletion is by cookie name, so a determined tracker evades it by renaming its cookie.
  A page that fakes a hold shields only its own cookies and those partitioned under it, which it could protect more
  cheaply by renaming them. Trackers in its frames keep none of their unpartitioned cookies. The bound therefore
  targets accidental or cross-site spread, which is what anti-goal 4 is about.
- **Order for display.** `not-web` and `no-access` replace everything else. Otherwise: needs reload > snooze > user
  pause > automatic pause > unknown tab > local site > sign-in page > sign-in hold > live session > presenting > banners
  off for the site > banners off everywhere > cookies off everywhere. Every reason that applies is returned, top
  first. Any stand-down wins over `active`. `banners-off` still allows cookie handling.
- **Every state has an action (D-14).** The policy returns at least one action per reason. Section 5.9 lists them.

**Tab state (D-9)**
- `session.tabs` keys each document's record by `documentId`, not by `frameId`.
- The top frame is the frame whose `parentFrameId` is -1. A prerendered page's outermost frame has a non-zero
  `frameId`, so frame 0 is not a safe test.
- Follow-up work (`optOut`, style clean-up, the covered-page and locked-page checks) targets a `documentId`.

**One writer (D-20, story H4)**
- Every state change (holds, pauses, snooze, tab state, breakage records) goes through one serialized writer in the
  service worker. Each change reads, applies and writes before the next starts, so two events cannot overwrite each
  other.
- A storage quota error never drops a hold.
- An interleaving unit test covers concurrent changes.

**Applying changes live**
- When a pause, snooze or sign-in hold starts, the background removes any engine-injected style elements (`style#autoconsent-*`)
  from that site's frames in open tabs. A live-session hold (fullscreen, a call, presenting) removes none: the page stays exactly as it is (stories A4, A5, A7). Pending deletions for the site are dropped at their re-check.
- An engine that is still detecting gets no `optOut` and no `eval` answers from then on (section 5.4). This is what
  makes the change take effect in a page that loaded before it (E8).
- Turning auto-reject off takes effect the same way in open tabs (G3).
- A page restored from the back/forward cache gets the same clean-up (section 5.4).
- Nothing is reloaded.

### 5.4 Page changes that remain (contract 1)

**The rule.** Cookie Jar never writes the site's own styles. It only adds or removes the engine's own style elements
(`style#autoconsent-*`) and lets the engine click. An engine rule's own opt-out steps are the engine's: a few remove
their platform's scroll-lock class or set styles on their own banner. Cookie Jar adds no unlock of its own.

**Removed entirely**
- The legacy hide in `content.js`: 129 selectors, inline `!important`, sweeps and a permanent MutationObserver.
- The `AUTOCONSENT_NOTHING_DETECTED` fallback.
- `CONSENT_BANNER_SELECTORS` and `injectConsentCSS` (USER-origin CSS).
- The `IS_AUTOCONSENT_ON` round trip.
- The dead `document.cookie` hook.
- `clearScrollLockIn`, which forced `overflow: auto !important` on `html` and `body` after any engine success (D2).
  Nothing replaces it: Cookie Jar never unlocks scrolling (below).
- `web_accessible_resources`, which nothing uses. Today it lets any page detect the extension and frame the full-page UI.

**`content.js` after the change**
- It becomes a read-only signal script (sections 5.6 and 5.7). It also answers `GET_INPUT_STATE` and `GET_PAGE_STATE`
  (below).
- It runs in `about:blank` and `srcdoc` frames too, because editors and call UIs can live there. The engine never does
  (A5).
- It is wrapped in an IIFE and sets a once-flag on its first run. A second injection into the same frame then neither
  collides with top-level names nor adds a second set of listeners (see "Updates and reloads"). Today's `content.js`
  declares top-level functions and `let` bindings.
- A unit test asserts it contains no DOM-writing calls: `style`, `setAttribute`, `classList`, `appendChild`,
  `insertBefore`, `remove`, `innerHTML`, `insertCSS`.

**Engine configuration.** Set every field explicitly, checked against 18.14.0's `lib/types.ts`:

```js
{ enabled, autoAction: null,           // detect-only: the background sends optOut itself (below)
  disabledCmps: ['healthline-media','pornhub-compact-cookie-banner',
                 'no-transit-consent','automattic-cmp-optout','aws.amazon.com',
                 'rosbalt.ru','sourcepoint-top'],
                 // builder's call: 'cookie-notice' and 'notice-cookie' are not rules in 18.14.0
                 // rosbalt.ru: it hides a direct child of the page's app root (#__next)
                 // sourcepoint-top: its optOut only hides the notice, which may be a "consent or pay" wall,
                 // and unlocks scrolling; sourcepoint-frame still answers notices inside their frame
  enablePrehide: false,              // page-wide speculative hide of ~740 selectors; can stick forever on update (dom-audit F12, F13)
  enableCosmeticRules: true,         // platform-specific; guarded by the page checks below
  enableGeneratedRules: true, enableHeuristicDetection: false, heuristicMode: 'off',
  enableHeuristicHitTest: false, enablePopupMutationObserver: false,
  detectRetries: 20, isMainWorld: false, prehideTimeout: 2000, visualTest: false,
  performanceLoggingEnabled: false, heuristicPopupSearchTimeout: 100, logs: { ...all false } }
```

A unit test asserts that these keys equal the keys of `Config` in the vendored `lib/types.ts`, so a new engine field
cannot arrive unset. `normalizeConfig` (`lib/utils.ts`) keeps an explicit `null`.

Turning prehide off means a recognised banner may flash briefly before it is rejected. That is the accepted cost.

**Detect-only (D-1, story E8)**
- The engine detects a banner, reports `popupFound`, and waits. Verified in the vendored `lib/web.ts`: `handlePopup`
  waits for an `optOut` message when `autoAction` is null (lines 413-429), and `receiveMessageCallback` handles
  `optOut` (lines 620-641).
- On `popupFound`, the background first takes the page snapshot (below). It then sends `optOut` to that frame only if
  both of these hold at that moment:
  - policy for that tab and frame is `active`;
  - `content.js` reports no trusted text input on the page, in any frame of the tab, since the top-level page loaded
    (`GET_INPUT_STATE`).
- The input listener is a read-only capture listener on `input`, `textarea` and `contenteditable`. It checks
  `isTrusted` and never reads values.
- Otherwise the banner is left for the person, and the status line says why, for example "Banner left alone: you were
  typing" (section 5.9).
- The background refuses `eval` requests from stood-down frames: it answers `false` and runs nothing.
- A `popupFound` from a prerendering page waits for activation. The checks run then.
- Unit `engine-wiring` checks that `initResp` carries `autoAction: null` and that `optOut` follows only both checks.
  A unit test against the vendored `web.ts` fails CI if an engine update changes how `handlePopup` treats
  `autoAction: null`.

**Where the engine runs**
- **Top frame** (the frame with `parentFrameId` -1): when policy is `active` and `prefs.autoConsent.enabled`.
- **Sub-frames:** only when the frame URL could host a known consent platform. In 18.14.0 that is:
  - the 16 declarative rules with `runContext.frame: true`, each of which carries a `urlPattern`;
  - the code-based Sourcepoint frame rule, which recognises its frame by URL: hosts `ccpa-notice.sp-prod.net` and
    `ccpa-pm.sp-prod.net`, or paths `/index.html`, `/privacy-manager/index.html`, `/ccpa_pm/index.html`,
    `/us_pm/index.html` with `message_id`, `requestUUID` or `consentUUID`.

  At `init`, the background asks the engine's own `filterCompactRules` (with `mainFrame: false`) whether any rule
  matches the frame URL. That covers every rule set the engine receives, generated rules included, with no generated
  file to drift (builder's call; the plan pins it with tests). A unit test pins the Sourcepoint check to the vendored
  `sourcepoint-frame.ts`, so an engine update that changes it fails CI.
- **Never in `about:blank` or `srcdoc` frames (A3, D1).** The engine bundle sets `match_about_blank: false`. The
  read-only `content.js` sets it to `true` (above).
- **Fail closed.** If the service worker does not answer `init`, the engine never starts.

**Prerender and the back/forward cache (D-9, stories E1, A2)**
- **Prerender.** A sender whose `documentLifecycle` is `prerender` and whose frame has `parentFrameId` -1 is a top
  frame, and its `init` is answered as one. `webNavigation` events from a prerendering page are ignored for holds,
  frame sites, in-flight navigations and R1/R2 until the page activates. `webNavigation.onTabReplaced` is handled.
- **Restore from the back/forward cache.** A restore sends only the main frame's commit, and the engine's ports closed
  when the page was cached. On an outermost-frame commit that restores a page (a `forward_back` qualifier with a
  `documentId` seen before, or `content.js` reporting `pageshow` with `persisted: true`), the background re-applies
  policy to that document:
  - it rebuilds the frame sites from `webNavigation.getAllFrames`;
  - if the site is stood down, it removes `style#autoconsent-*` in its frames, and the engine there gets no `optOut`.
- An engine port's disconnect is not treated as frame teardown.

**Updates and reloads (D-21, story H2)**
- Add a `chrome.runtime.onConnect` listener for the engine's port. This removes the "Could not establish connection"
  error that every frame logs today (H6).
- Treat `storage.session` as lost after any reload of the extension: an update, a disable and enable, or a toggle of
  "Allow in Incognito".
- On `onInstalled` with reason `update`, and on any worker start that finds no session state:
  - re-inject the read-only `content.js` into every http(s) frame of open tabs with `chrome.scripting.executeScript`
    (`allFrames`). Chrome does not re-inject manifest scripts into open tabs. `LIVE_STATE`, `LOGIN_SUBMIT` and
    `AUTH_FORM` then resume;
  - until a tab reports (`CONTENT_READY`) or makes a new top-level navigation, it is in an unknown state and stands
    down (`tab-unknown`);
  - remove leftover `style#autoconsent-prehide` elements and v1.1.2's legacy `<style>` elements from open tabs.
- **Orphan notice.** An orphaned 1.1.2 script keeps its MutationObserver and re-applies inline hides until the tab
  reloads. Removing style elements does not stop it. When the re-injected `content.js` finds 1.1.2 traces (the legacy
  style element or inline-hidden roots), that tab gets the `!` badge and the popup line "Reload this tab to finish
  updating Cookie Jar" (`needs-reload`). The release notes say so too.
- In incognito, the popup says that this session's pauses were reset, because the reload cleared them.

**Snapshot at `popupFound` (D-8)**
- When the engine reports `popupFound`, and before any `optOut`, the background asks the top frame's `content.js` to
  take a snapshot (`GET_PAGE_STATE`). It is read-only and records the elements at each of the 5 sample points used
  below (`elementsFromPoint`), looking inside open shadow roots.
- `content.js` keeps the snapshot. The covered-page check compares against it, so a layer that appears after the
  action is never counted.

**No scroll unlock (story D2)**
- Cookie Jar never unlocks scrolling and never restores a saved value. A rule's own opt-out steps that undo its
  platform's lock are the engine's (see "The rule" above).
- **Why.** A `DOMContentLoaded` baseline plus the `popupFound` snapshot cannot tell a consent platform's lock from a web
  app's own lock set after mount. Web IDEs and whiteboards do the latter, which is D2's main case.
- **Instead,** a lock that a hide-only rule leaves behind trips the locked-page check below. The page keeps its own
  styles, and the banner comes back for the person to answer.

**Checks after a banner action (stories D2, E3, E6).** 1.5 s after `autoconsentDone`, the background re-checks policy
and then runs the read-only checks below on the top frame, even when the consent platform lived in an iframe (E3).
Either check trips R4 (section 5.8).

**Covered-page check (story E6)**
- **Covered** means at least 4 of 5 sample points hit one element that:
  - is fixed or sticky;
  - is not `html`, `body`, `video`, `canvas`, `iframe`, `img`, `svg`, `picture`, `embed` or `object`;
  - is not a dialog or `aria-modal`;
  - covers at least 90% of the viewport;
  - has no text;
  - contains no interactive elements;
  - does not contain the focused element.

  Sampling looks inside open shadow roots.
- **Before and after.** The element must already be in the `popupFound` snapshot (it came with the banner) and must
  still cover the page after the action. Elements that appear after the engine acted never count: a site's late
  paywall, newsletter or app modal. E6's real case, a backdrop left behind by a hide-only rule, is present at
  `popupFound`.
- **Timing.** Two samples at least 3 s apart, both after `document.readyState` is `complete`, and with no `aria-busy`
  or `role=progressbar` inside the element.
- **When covered:**
  - remove `style#autoconsent-css-rules` in the affected frames, so the banner returns for the person to answer;
  - record an automatic pause with scope banners-off, reason `auto-page-covered`.

  A full-screen app root has text and controls, so it never counts as covered. R4's style removal is exempt from every
  cool-down (section 5.8).
- **Known limit.** A site's own textless backdrop that is already present at `popupFound` can still make the check
  misfire. The cost is that the banner returns and banner handling is off on that site.

**Locked-page check (R4's second trigger, story D2)**
- **Baseline.** `content.js` records whether the top document is scrollable at `DOMContentLoaded` (the `overflow-y` of
  `html` and `body`), and reports it when asked. This is read-only.
- **When it runs.** Only after a cosmetic (hide-only) action, where the engine hid the banner with its own styles.
- **What counts as hide-only.** A rule marked cosmetic, or any other rule that only hid the banner on this page: some 30
  rules click "reject" where the banner has the button and hide it elsewhere. `src/autoconsent/acts.js` watches what the
  engine does, and its reports say `hidOnly` when it hid something, no click that answers reached an element (a click that
  only opens the banner's settings does not) and no snippet run in the page returned true. A hide-only action never counts as the site's answer.
- **Locked** means all of these hold:
  - the top document is scroll-locked now;
  - it was scrollable at `DOMContentLoaded`;
  - no visible modal remains (no visible `dialog:modal` or `[aria-modal=true]`).
- **When locked:**
  - remove `style#autoconsent-css-rules` in the affected frames, so the banner returns for the person to answer;
  - record an automatic pause with scope banners-off, reason `auto-page-locked`. It follows the same rules as
    `auto-page-covered` (section 5.8).
- **Cost.** On an app that locks itself and also has a hide-only consent rule, the banner shows instead of being
  hidden. That is acceptable under contract 3: when unsure, step back.

### 5.5 Cookie handling

**One rule.** `utils/cookie-rules.js` (`CookieJarRules.shouldDelete(classification, prefs, customRules, ctx)`)
replaces the duplicated logic in `applyPreferences` and the `onChanged` handler.

**Floor (story B11).** Automatic deletion never removes these, whatever the mode, toggles, name patterns, per-site
rules, imports or age rule say (D-10):
- the `necessary`, `session` and `authentication` categories;
- consent-state cookies, which are in `necessary`;
- cookies on the keep list (below).

**Patterns, per-site rules and imports (D-10, story H11)**
- The floor beats user-written name patterns, typed or imported, and per-site rules.
- An exact cookie name can override the floor only after a confirmation that shows that name.
- Adding or importing a pattern first previews which stored cookies it would delete.
- Patterns that match everything are rejected at input and at import: a pattern with a wildcard needs at least 3 literal characters (`*`, `.*` and `a*` are rejected), while an exact name of any length is accepted.
- `DELETE_COOKIE` and `DELETE_CATEGORY` are removed. Nothing calls them (`background.js:552-565`), so there are no
  explicit deletes from the cookie list to keep.

**Order of rules (D-12, D-13, stories D5, G8)**
1. The floor and the keep list: kept, except for an exact name the person confirmed (above).
2. A per-site rule: its category chip decides.
3. Name patterns and the age rule: deleted. The age rule never deletes `functional` cookies.
4. The mode (below).

The full page marks rules on a paused site "not applied while paused".

**Per-site rules (D-13, story G8)**
- Keyed by site (eTLD+1). Input is normalised: scheme, path, port and a leading dot are stripped.
- Public suffixes and wildcards are rejected.
- Chips exist only for tracking, advertising, analytics and functional.
- Existing rules, which today match by hostname suffix, are migrated (section 5.11).

**Modes**
- **Simple.**
  - Delete `tracking`, `advertising` and `analytics` when `simple.optional` is false.
  - Delete `functional` only when the new `simple.functional` is false. It defaults to true, so the README's
    "Functional: Allowed" becomes true (D5).
- **Advanced.** Delete a category when `categories[category] === false`, except the floor.
  - In Options, Necessary, Session and Authentication show as "Always kept".
  - The unreachable `third-party` and `unknown` toggles are removed from every UI.

**Classifier changes**
- Move `c_user` and `xs` to `authentication`, and `datr` and `sb` to `necessary` (security). Basis: Meta's cookie policy
  describes `c_user` and `xs` (keeping people signed in) and `sb` (security). It does not describe `datr`. Its security
  role comes from the Open Cookie Database and is inferred.
- Move `intercom-session-*`, `intercom-id-*` and `intercom-device-id-*` to `functional` (D4).
- `fr`, `_fbp` and `_fbc` stay `tracking`.
- **Keep list (D-30, story D9).** A table of (name, domain) pairs that look like trackers but do a job:
  - `test_cookie`, unless its domain is `doubleclick.net`;
  - `MUID`, `MC1` and `MUIDB` on `office.com` and `cloud.microsoft`, until a manual check of an anonymous Microsoft
    Form shows that deleting them does no harm.

  If a site's own login cookie matches a tracker name, "Something broken?" and Report lead to a new keep rule in a
  release (B5).

**Deletion queue (B7, H3)**
- **Schedule.** `utils/deletion-queue.js` (`CookieJarQueue`) uses an injected clock. A candidate is due 5 s after it is
  seen.
- **In-flight navigations (per tab, D-11).** While a tab has a top-level navigation in flight (between
  `onBeforeNavigate` and `onCommitted` or `onErrorOccurred`), due times move out, up to 30 s in total. This applies
  only to candidates whose site is involved in that navigation (the tab's current top-level site and its target site)
  or is on hold. Every other cookie keeps the 5 s grace, so a navigation in one tab never delays deletions elsewhere.
- **Re-check at due time.** Policy and rules are evaluated again. If deletion still applies, call
  `chrome.cookies.remove({ url, name, storeId: cookie.storeId, partitionKey: cookie.partitionKey })`.
- **Counting (H5, D-11).** A deletion is counted only on the matching `cookies.onChanged` removal with cause
  `explicit`, or when `cookies.get` then returns `null`. `remove` returns details even when nothing was deleted:
  Chromium ignores the delete count, and the audit logged a partitioned cookie as deleted that was not removed.
- **Store and partition (D-19).** Every `cookies` call passes the tab's `storeId`, reads included. Reads pass
  `partitionKey: {}` so partitioned cookies are included.
- **Worker restarts.** If the worker dies with items queued, they are lost. That fails safe; the next page load
  re-applies preferences.

**First-party analytics IDs (story D8): visit-scoped, owner decision Q4 (D-31)**

Pages recreate first-party analytics IDs such as `_ga` on every page. Deleting them within 5 s re-buckets A/B tests
that assign variants from them, so a page's variant can flip from one page to the next. Two options:

| Option | Behaviour |
|---|---|
| **Visit-scoped** (chosen) | First-party analytics IDs stay while any tab is on that site. They are deleted after the last tab leaves or after 24 hours of continuous presence, whichever comes first, and in a sweep at service-worker start for sites with no open tab. Real-time deletion stays for advertising and tracking cookies, and for third-party analytics. |
| **Real time** (today's behaviour; not chosen) | Every analytics cookie is deleted 5 s after it appears, like the other tracker categories. |

Each 24-hour window of continuous presence releases the IDs it kept once, in a sweep (never R2(b) evidence). The
visit then continues with a new window, and IDs set after are kept until the last tab leaves or the next 24 hours
pass. Without an event, the release waits for the site's next commit or cookie set (no timer).

The owner chose visit-scoped (Q4). That changes a store-listing claim: "in real time"
and "Real-time blocking" (`store-listing.md` lines 14 and 53) and "removed immediately" (line 122), plus the README's
"Real-time blocking".

**Other cookie changes**
- **Stats (H5, H10).** `blockedLog` is replaced by daily counters: `stats.days[YYYY-MM-DD] = { total, byCategory }`.
  Site names (`bySite`, top 100) are kept for the current day only. They are dropped at the first write or worker
  start after the day changes, and readers never show a past day's names (D-22).
  - Category counts are kept for 90 days, and writes are debounced to every 5 s.
  - The existing log is migrated into category counters once and deleted. Its site names are not carried over.
  - The full-page Stats panel and CSV export read the counters. Per-site views cover today only.
  - Stats from incognito are session-only (section 5.11). "Forget Cookie Jar's history" clears all stats, category
    counts included (section 5.9).
- **Badge.** Deletions are attributed to a tab when the cookie's site is the tab's top site or one of its frame sites.
  This fixes the `www.` under-count.
- **`GET_COOKIES`** stops sending cookie values to the popup. It never used them, and the listing says values are never
  read.
- **Install (H1).** Nothing is written at install (section 5.11).

### 5.6 Sign-in protection (contract 4, stories B1 to B9, B12, B13)

**Detector**

`utils/auth-detect.js` (`CookieJarAuth.classifyUrl(url)` returns `{ isAuth, signals[], relatedSites[] }`). It is pure.
- **Signals.** Each of these marks a URL as sign-in:
  - `response_type`+`client_id`;
  - PAR `request_uri=urn:ietf:params:oauth:request_uri:*`;
  - `code`+`state`;
  - fragment `id_token|access_token`+`state`;
  - `error`+`state`;
  - `SAMLRequest|SAMLResponse|SAMLart`;
  - `wa=wsignin1.0`;
  - `openid.mode`;
  - CAS `ticket=ST-`;
  - `oauth_token` with `oauth_verifier` or on an authorize path.
- **Nested return parameters.** Detection also applies, recursively up to depth 3, to the decoded values of `continue`,
  `return_to`, `returnTo`, `redirect_uri`, `redirect`, `dest`, `goto`, `next`, `fromURI` and `RelayState`.
- **Specific endpoint path shapes.** Listed in auth-discovery section 1.2, signal 10. Bare `/login` and `/signin` do
  not count.
- **`relatedSites`.** The sites of `redirect_uri` and of the return targets.

**Holds (D-2, D-3, story B12)**

`background.js` creates sign-in holds of 15 minutes, sliding, in `storage.session`. Holds need committed evidence:
- `onBeforeNavigate` alone never creates a hold. It fires even for frames that X-Frame-Options then refuses.
- A hold covers the held site's own cookies and those partitioned under it, never its frame sites (section 5.3).
- One signal holds at most 2 sites. Each tab has a budget of newly held sites per 10 minutes.
- A sliding hold ends at the latest 60 minutes after it started, so a page cannot keep a site on hold for good.
- Sub-frame signals stand down that frame only.

| Trigger | What is held |
|---|---|
| A sign-in URL committed in the top frame (`onCommitted`, `parentFrameId` -1) | the URL's site. The tab's starting site is held only on an A->B->A return: when the tab commits on it again within 15 minutes. |
| A sign-in URL in a sub-frame | that frame only: the engine does not run in it. No site is held. |
| A sign-in popup: a window of `type: 'popup'` (what `window.open` with size features creates), linked to its source tab by `onCreatedNavigationTarget.sourceTabId`, judged by its first http(s) navigation, which is on a different site from the source tab's top-level site | Provisional: the popup tab's top-level site, for 2 minutes. Evidence in the popup extends this to 15 minutes and adds the source tab's top-level site. Evidence means a sign-in URL commit, a password or one-time-code field, an activated login submit, or user activation in the popup. Hard cap: 30 minutes in total. The hold runs on these timers, not on the popup's lifetime: closing the popup does not end it early. |
| `onCommitted` in the top frame with `transitionType: 'form_submit'` and a `server_redirect` qualifier, landing on a different site from the previous top-level commit, when the submit had user activation or carried auth fields (`SAMLResponse`, `wresult`, `code`+`state`, `id_token`) | the landing site, on an A->B->A return only |
| The tab's next top-frame commit with `transitionType: 'form_submit'` that lands on the action site of a form `content.js` reported with `AUTH_FORM` (below). This covers `form.submit()`, which fires no `submit` event | the site the person lands on, within the bounds above |
| A `LOGIN_SUBMIT` from the top frame that had user activation or reports auth fields (below) | the tab's top-level site |

- **Popups that open blank.** PayPal, auth0-spa-js and zoid open `about:blank` first and navigate afterwards. That is
  why a popup is judged by its first http(s) navigation, not its first URL.
- **Tabs are not popups.** Chrome sets `openerTabId` on every tab a page opens (`target=_blank`, Ctrl-click,
  middle-click, `window.open` without features). For some of those it names the active tab rather than the source.
  The builder check verified both in Chromium. New tabs are judged by their URLs, like any other navigation.
- **`relatedSites` are not held up front.** They are remembered for the tab for 15 minutes. When the tab's top frame
  commits on one of them, that site is held. The landing usually carries `code`/`state` and is caught anyway. Each
  counts toward the tab's budget.

**Login signal in `content.js`**
- It listens, in capture phase, for `submit` and for Enter or button activation inside a form or container that holds a
  non-empty `input[type=password]`, or an input with `autocomplete` `one-time-code` or `webauthn`. It also finds these
  fields inside open shadow roots, through composed events and `composedPath()` (B6).
- It sends `LOGIN_SUBMIT` on two clocks, kept apart: with transient user activation at most once per 1 s, and
  without it (auth fields only) at most once per 10 s.
- It reports whether the frame had transient user activation (`navigator.userActivation.isActive`). A scripted
  `requestSubmit()` gives a trusted `submit` event without activation, so it counts only through auth fields.
- For a submitted form that carries auth fields (`SAMLResponse`, `wresult`, `code` and `state`, `id_token`), it reports
  their names, never their values. This is how an auto-posted SAML or WS-Federation response is recognised when it
  fires a `submit` event. `form.submit()` fires none, so `AUTH_FORM` (below) covers it.
- Only the top frame sends it. A sub-frame's sign-in signal would hold nothing, so `content.js` in a sub-frame sends
  neither `LOGIN_SUBMIT` nor `AUTH_FORM`, and skips the forms scan. The background, which knows the sending frame,
  still takes a sign-in signal only from the tab's top frame. It judges the signal's tab as the signal arrives, so
  evidence that a sign-in popup sent just before it closed still counts, however busy the worker is.
- It never reads field values beyond "is it non-empty".

**Auth forms in `content.js` (`AUTH_FORM`, story B3)**
- `content.js` sends `AUTH_FORM`, read-only, from two places. Neither needs a long-lived observer (story D3):
  - one scan at `DOMContentLoaded`;
  - capture-phase `submit` and `formdata` listeners on the document. `formdata` also fires for `form.submit()`, and a
    capture listener receives it even though it does not bubble.

  From the top frame only, it reports each form, once, that contains an input named:
  - `SAMLResponse`, `SAMLRequest`, `wresult` or `id_token`;
  - or `code` together with `state`.
- The report carries the field names and the site of the form's action URL only, never values.
- The background treats the tab's next top-frame `form_submit` commit that lands on that action site as sign-in
  evidence (table above).
- **Bound.** This covers `form.submit()`, which fires no `submit` event. Abuse stays bounded: the hold covers the site
  the person lands on, under the rules above. A document reports at most 8 forms: each report takes a turn on the
  worker's one writer, and the worker keeps only a tab's latest, so a page that makes form after form cannot hold up
  cookie deletion, and a real page loses nothing.

**Learned sign-in cookies: considered and dropped (D-6).** An earlier draft added cookies first created during a sign-in
to the floor. It was dropped. It would have been a page-writable store that survives clearing cookies. Cookie Jar's own
deletions make `_ga` look newly created during every login, so trackers would have been learned. And B5 (Facebook) is
met by reclassification and the floor. If a site's own login cookie matches a tracker name, "Something broken?" and
Report lead to a keep rule (section 5.5). Story B13 now guards the other side: after a sign-in and the end of its hold,
`_ga` on that site is deleted again, and a page that fakes a login keeps no tracker.

**Sign-in provider list (backstop)**

| File | Role |
|---|---|
| `data/auth-providers.json` | Curated once per provider: entity domains, discovery URLs, FedCM files, Microsoft endpoint set, canaries, static hosts, suffixes, product hosts. Seeded from the prototype's 28 providers. |
| `scripts/gen-auth-hosts.mjs` | Ported from the prototype. Applies the guardrails of auth-discovery section 4.1: https only, never a public suffix, registrable domain inside the provider's `entityDomains` (otherwise "needs review"), product hosts become (host, path-prefix) rules, suffix-covered hosts dropped, a fetched host that is its own registrable domain goes to review unless the data file's `staticHosts` names it (listed whole, a bare domain would stop tracker deletion on all of a site), size cap. Writes the three files below and rewrites both content scripts' `exclude_matches` in `manifest.json`. Has an offline mode with fixture inputs for tests. |
| `data/auth-hosts.generated.json` | The generated list. |
| `utils/auth-hosts.generated.js` | `CookieJarAuthHosts.match(url)`, used at runtime. |

- **First run.** Every current `OAUTH_PASSLIST` entry is kept and the machine additions are added (about 34 hosts, the
  missing suffixes and path rules). Nothing is removed in this project.
- **Cookie protection, in three tiers.** These keep the bigger list from quietly exempting big sites:
  - **Carried-over entries.** The 18 hosts and 9 suffixes in today's `OAUTH_PASSLIST` keep today's semantics
    exactly: cookies on the host, or on any parent of it, are never deleted. Nothing protected today stops being
    protected (`.google.com`, `.microsoft.com`, `.live.com`, `.apple.com`, ...).
  - **Generated host and suffix entries.** These protect cookies on that exact host, or on a tenant under the suffix.
    Parent domains get no protection from the list.
  - **Host+path entries.** For example `www.facebook.com/dialog/oauth`, `github.com/login`, `*.web.app/__/auth/`.
    These affect pages only: the engine stands down on matching URLs, and a top-frame visit creates a sign-in hold.
    They never exempt a domain's cookies.

  FedCM, which extensions cannot see, relies on the providers' own session cookies. Classification covers those, not
  the list:
  - Google's `SID` family is already `authentication`.
  - Facebook's `c_user` and `xs` move there (section 5.5).
- **Manifest sync.** A unit test asserts that `manifest.json`'s `exclude_matches` equal what the generator produces from
  the committed JSON.

**Weekly refresh (story M1).** `.github/workflows/refresh-auth-list.yml`.

- **Trigger:** weekly cron plus `workflow_dispatch`.
- **Steps:**
  1. Run the generator against live sources (with a PSL downloaded for the run).
  2. Run unit and scenario tests inside the workflow: the unit tests in the job that generates, and the scenario
     tests on the generated list in two shards (the halves `ci.yml` runs), each a job of its own with its own time
     limit. A pull request opened with `GITHUB_TOKEN` does not trigger other workflows.
  3. If the generated list or the manifest would change, push `bot/auth-list-YYYYMMDD` and open a pull request whose
     body is the generator's summary.
- **Pull request body:** additions, entries no longer produced, items needing review, and removal proposals.
- **Liveness counters live on a bot branch.** The job commits `auth-health.json` to `bot/auth-health`, never to
  `master`. Counter changes therefore open no pull requests and need no merging. A pull request (or issue) is opened
  only when:
  - the list or the manifest would change; or
  - a host first crosses the removal threshold.
- **Removal rule:** a removal is proposed only after 8 consecutive weekly NXDOMAIN results and absence from every
  machine source.
- **Carried-over hosts are never proposed for removal, only reported.** Three of them already fail DNS:
  `auth.apple.com`, `identity.salesforce.com` and `auth.services.mozilla.com`. A host nobody can reach costs
  nothing to keep.
- **When the bot may not open pull requests:** depends on a repository setting (section 8, "Settled without the
  owner"). If pull request creation is refused, the job opens or updates an issue that names the branch.
- **Never auto-merged** in this project.
- **How updates reach people (M1).** A merged list update reaches people only through a Web Store release, which a human
  makes.
- **Schedule lifetime (M1).** GitHub disables scheduled workflows in public repositories after 60 days without
  repository activity, and emails the owner. A quiet project can lose the weekly refresh (section 9).
- **Network etiquette:**
  - conditional requests;
  - 15 s timeouts;
  - a bot User-Agent naming the repository only;
  - never enumerate customer tenants;
  - 403 and timeouts are "inconclusive, keep last good".

### 5.7 Live-session hold (stories A4, A5, A7, A8)

- **What `content.js` watches, in all frames, including `about:blank` and `srcdoc` frames:**
  - `fullscreenchange` and `document.fullscreenElement`;
  - `pointerlockchange`;
  - capture-phase media events (`play`, `playing`, `pause`, `ended`, `emptied`);
  - `documentPictureInPicture` `enter`.
- **What counts as live (D-4):**
  - an element is fullscreen;
  - the pointer is locked;
  - a Document Picture-in-Picture window is open, until its `pagehide`;
  - a media element is playing a `srcObject` that is a `MediaStream` with a track in `readyState === 'live'`, when all
    of these hold:
    - the track is a capture track (camera, microphone or screen) or a remote track (`RTCPeerConnection`).
      `CanvasCaptureMediaStreamTrack` and WebAudio destination tracks do not count: a page can make those without a
      prompt or a click;
    - the element renders at least 64×64 or is audible;
    - the tab has sticky user activation (`navigator.userActivation.hasBeenActive`);
  - a frame whose `allow` attribute grants camera, microphone or display-capture, once the tab has sticky user
    activation.
- **Media in shadow roots.** Media events inside a shadow root do not reach a document listener. When another live
  signal is seen, `content.js` looks for media in open shadow roots on demand, without observers.
- **Whole-browser signals (A7).** A window in the `fullscreen` state (F11, from `chrome.windows`) and a display-capture
  track (`getDisplayMedia`, recognised by its `displaySurface` setting) each stop page changes in every tab until 60 s
  after they end.
  - Cookie deletion continues in other tabs. Cookies are not held browser-wide.
  - Every tab's status line shows `presenting`: "Presenting or full screen: holding still in every tab".
  - Its action, "Turn back on now", ignores the signal until it changes.
- **Reporting.** `content.js` scans the frame once for a burst of these events, 100 ms after the burst's first. It
  sends `LIVE_STATE { active }` to the background when a scan finds a change, debounced by 500 ms, and repeats it as
  a heartbeat while active. A frame's report expires without the heartbeat, so a removed frame, a
  discarded tab or a crashed renderer cannot hold forever.
- **Effect.** Page changes stop in every frame of the tab. Cookies of the tab's top-level site, and cookies partitioned
  under it, are held (section 5.3). The hold lasts while any frame reports active, plus 60 s. A call SDK in a
  cross-site frame keeps its partitioned cookies. Its unpartitioned cookies are not held.
  - A top-frame cross-document commit to another site ends the tab's live hold at once, and the held site's cookies
    are judged again. On the same site, the 60 s run from the commit.
  - A removed frame's report ends when the tab is next heard from (`webNavigation.getAllFrames`), with the 30 s
    lapse as the backstop.
- **Bound.** A page that fakes a call stands down only its own top-level site and the cookies partitioned under it.
  Trackers in its third-party frames are still deleted (A8).
- **Known misses (D-4).** Cookie Jar cannot see:
  - calls drawn only to `canvas` or WebGL;
  - a tab being shared from another tab, by a desktop app, or a screen mirrored to a projector. Chrome gives
    extensions no "this tab is being captured" signal;
  - audio-only calls that play through WebAudio or detached audio elements (inferred).

  Detect-only mitigates these (section 5.4: no `optOut` while the person is typing, and no action without a recognised
  banner), and so do the person's pause and snooze.

### 5.8 Breakage detectors (contract 6, stories B10, D2, E4, E6, F2, F5, F6, G6)

**Module.** `utils/breakage.js` (`CookieJarBreakage`) is a pure state machine fed with per-tab events:
- `commit` (site, URL key = origin + path, transition, qualifiers, time, and whether it is the first commit after a
  session restore or a tab discard);
- `error` (site, URL key, error, time), from `webNavigation.onErrorOccurred` in the top frame (D-7);
- `acted` (site, `engine` or `deletion`, time). It is narrow (F2): an engine change (an `optOut` sent, or engine styles
  applied), or a deletion of a top-site cookie outside analytics and advertising. Tracking deletions still count,
  because the tracking category is where real collisions lived: Facebook's `c_user` and `xs` were there;
- `cookie` (site, name, `deleted` or `set`, time), for R2's oscillation test;
- `engine-done` (site, platform, time), from `autoconsentDone` only when the engine answered the banner
  (`isCosmetic` false and not `hidOnly`), never after a hide-only action;
- `page-covered` (site, time) and `page-locked` (site, time).

R1 and R2 ignore events that arrive while the site is already stood down (G6). Events from a prerendering page are
ignored until it activates (section 5.4). No automatic pause is ever recorded for a local site, even with "Run on local
development sites" on, because developers reload constantly (section 5.2, story D7).

**Rules**

| Rule | Condition | Result |
|---|---|---|
| R1 reloads | 3 browser-initiated reloads of the same URL key within 20 s (commits with `transitionType: 'reload'` and no `forward_back` qualifier), and an `acted` event for that site in that tab within the previous 2 minutes. Not counted: the first commit after a session restore or a tab discard, which Chromium commits as a reload, and reloads of a page that never finished loading | automatic pause, stand-down, `auto-reloads`, 7 days |
| R2 redirect loop | either (a) `net::ERR_TOO_MANY_REDIRECTS` in the top frame for a URL whose site had a Cookie Jar deletion in the previous 2 minutes, or (b) a cycle across 2 or 3 sites, revisited at least 3 times within 2 minutes, in which Cookie Jar deleted the same cookie (site and name) at least twice while the loop kept setting it again. A site re-committing itself never counts. Chains that carry sign-in or payment signals are ignored for (b) | automatic pause of the site whose cookie Cookie Jar deleted, and no other, stand-down, `auto-redirect-loop`, 7 days |
| R3 banner loop | the same platform handled on the same site 3 times within 60 s | automatic pause, banners-off, `auto-banner-loop`, 7 days |
| R4 covered or locked page | either check in section 5.4 trips: the covered-page check, or the locked-page check after a hide-only action | automatic pause, banners-off, `auto-page-covered` or `auto-page-locked`, 7 days |

- **Why R2 reads errors.** A server-side 302 loop never commits. Chrome stops at the redirect limit and reports only
  `onErrorOccurred` with `net::ERR_TOO_MANY_REDIRECTS`. Pressing Reload on that error page also gives only
  `onErrorOccurred`.
  - Chrome reports the URL of the redirect it refused, the loop's 22nd, not the URL the navigation started at. In a
    loop between two sites, that is often the site Cookie Jar did not break. So R2(a) judges both the navigation's
    first URL's site and the reported URL's site.
  - An accepted limit: in a loop through three sites started on A, both URLs are on A, so a deletion on B or C is not
    seen. R2(b) cannot see it either, since nothing commits.
- **What R2(b) counts.**
  - Commits the person drove end a cycle, so R2(b) counts only commits nobody drove. The person drives Back and
    Forward, the address bar, a typed URL, a bookmark, a keyword search, a generated URL, the start page, and
    restores (session restore, tab discard). Back/forward-cache restores carry `forward_back`, so they count as Back
    or Forward.
  - Its cookie evidence comes only from Cookie Jar's real-time deletions: a cookie deleted in reaction to its being
    set, whichever rule deleted it (the age rule included), and the sets that follow. Deletions of cookies already
    there (sweeps) never count, whichever rule made them; the visit-scoped analytics sweep is one. Neither do "Clear
    this site's cookies" and "Choose again on this site". Forget deletes no cookie, and clears the evidence.
  - Per tab, the evidence is bounded. Each site keeps at most 50 cookie events, at most 3 for one cookie, and only
    those that can still count; past 50, whole cookies go, the one with the fewest events first. At most 3 sites keep
    events; past that, the site whose last counted visit is oldest loses its own.
  - An accepted limit (B10's hostile bounce): a page that drives a tab through another site, paced to Cookie Jar's
    deletions there, can pause that site alone, with the standard automatic pause. The bounce and a real slow loop
    give R2(b) the same inputs (link commits with no qualifiers), and no API short of `webRequest` names who started
    a navigation. Every guard considered would drop real loops, miss the bounce or be bypassed, and a missed real
    loop leaves the person on a broken site.
- **Why R1 reads only browser reloads.** `location.reload()`, `history.go(0)`, a meta refresh and
  `location.replace(location.href)` commit as `link` with the `client_redirect` qualifier (measured in Chromium 149).
  Playwright's `page.reload()`, which takes the Reload button's path, commits as `reload` with no qualifiers. A page
  therefore cannot trip R1 by reloading itself. A site's own "Retry" button does not count either; that is the
  accepted cost.
- **Scope.** Every automatic pause covers only the tab's top-level site and cookies partitioned under it (section 5.3).

**After an automatic pause**
- **Mark.** The toolbar badge on that tab shows `!`, and `action.setTitle` names the reason. The mark clears only on a
  cross-document commit in the tab's top frame, never on `tabs.onUpdated` "loading", which single-page apps fire on
  every route change. The popup keeps the explanation until it has been shown once. In split view (`tab.splitViewId`
  set), the popup names both panes' sites and lets the person choose which to pause.
- **Choice.** After a stand-down pause (R1, R2), the popup says "This site broke while Cookie Jar was on", with "Keep
  paused" as the main button and "Turn back on" second (F6). For R2 it adds "Clear this site's cookies and reload
  (signs you out)". After R3 or R4, it says banner handling is off here and offers "Turn back on" (section 5.9).
- **Expiry.** An automatic pause ends only at the site's next top-level navigation, never inside a tab that is already
  open (F6).
- **Cool-down (F5).** After "Turn back on", only the rule that fired is suppressed for that site, for 7 days. The other
  rules stay armed. R4's style removal is exempt from every cool-down: it always runs.
- **Strikes and budget (F6).** Strikes count per kind: the stand-down rules (R1 and R2) together, and the banner rules
  (R3 and R4) together.
  - At most one silent automatic pause per site and kind per 30 days.
  - When the same kind trips again within 30 days of an automatic pause expiring, the new pause has no expiry. The site
    stays paused, or banner handling stays off, until the person turns it back on.
  - A second stand-down pause shows "This site broke while Cookie Jar was on", with "Keep paused" as the main button.
  - The full page marks the site "breaks repeatedly", with the cookie names ready for a report: at most 10 names, taken from the trip that made it repeat, kept only while the site is marked, never from a sign-in, and cleared by "Forget Cookie Jar's history".
- **Incognito.** Automatic pauses, cool-downs and strikes from incognito live in session storage only (section 5.11).

### 5.9 Popup, Options and the full page (stories E5, F1, F4, G1 to G8, H8, H10, H11)

> **Note, 2026-12-22 (the owner's request):** the popup no longer has Keep paused. An automatic pause's row shows Turn
> back on alone, and the site stays paused with no click. "Something broken?" is on the popup's last line, beside Snooze.
> Where 5.8 and this section say otherwise, this note wins (details in the popup-fits spec, section 5).

The visual language stays: palette, hand-drawn borders and the cookie-flavoured toggles. The fonts stay too, now
bundled (section 5.13). The 374×353 size stays at normal zoom, and the popup reflows within Chrome's 800×600 popup
limit at 200% zoom (G5). The owner approved the rows in the sketch (Q3, section 8). What changes:

```
┌──────────────────────────────────────────┐
│ Cookie Jar                         [⤢]   │
│ hackerrank.com · 3 blocked          [‖]  │  ← site = eTLD+1; ‖ pauses the whole site
├──────────────────────────────────────────┤
│ ● Active here          Something broken? │  ← status row: the top reason, at most two buttons, one note; More
│ (choc)     Auto-reject banners       ⓘ   │  ← all sites; off = banners left alone
│ (red velvet) Block trackers & ads    ⓘ   │  ← all sites; simple.optional (advanced: the 3 categories)
│ (matcha)   Keep site preferences     ⓘ   │  ← all sites; functional cookies
│ [Snooze…]                                │  ← button: 1 h, 3 h or until tomorrow; shows the end time
└──────────────────────────────────────────┘
```

**Status line (D-14, amended by the owner's choice of 2026-12-12 (B)).** Every reason has an action. The popup shows one
status row: the top reason (order in section 5.3), at most two of its buttons (Keep paused first), and below it at most
one note. "More" (accessible name "More about this site") shows whenever the popup leaves anything out: another reason,
a button or another note. More opens the This site view, which shows every reason that applies, top first, in its full
words with its buttons, then "Your settings" and every note (design: `2026-12-12-popup-fits-design.md`). It leaves out
Keep paused and "Something broken?", which are the popup's, and a button that a line above already offers. The popup
never shows `banners-off-by-you`, `cookies-off-by-you` or "Clear this site's cookies and reload": the rows below show
those settings, and the view says them in words.

| Reason | Text | Action | In the popup, where it differs |
|---|---|---|---|
| active | "Active here" | Something broken? |  |
| snoozed | "Snoozed everywhere until 14:32" | Resume now |  |
| paused-by-you | "Paused on hackerrank.com" | Resume |  |
| auto-reloads | "This site broke while Cookie Jar was on: page reloaded repeatedly" | Keep paused · Turn back on | "Paused here: page kept reloading"; incognito "Paused here: kept reloading (incognito)" |
| auto-redirect-loop | "This site broke while Cookie Jar was on: site kept redirecting" | Keep paused · Turn back on · Clear this site's cookies and reload (signs you out) (This site view only) | "Paused here: site kept redirecting"; incognito "Paused here: kept redirecting (incognito)" |
| auto-banner-loop | "Banner handling off here: banner kept returning" | Turn back on | incognito "Banner handling off: banner kept returning (incognito)" |
| auto-page-covered | "Banner handling off here: page looked blocked" | Turn back on |  |
| auto-page-locked | "Banner handling off here: page could not scroll" | Turn back on |  |
| signin-page | "Sign-in page: Cookie Jar stays out of the way" | Not signing in? Turn back on here. On listed provider pages, where the manifest keeps the engine out: Something broken? | "Sign-in page: staying out of the way"; button "Not signing in? Turn back on" (where it has one) |
| signin-hold | "Signing in: standing down until 14:32" | Not signing in? Turn back on here | button "Not signing in? Turn back on" |
| live-session | "Call or fullscreen: holding still" | Not in a call? Turn back on here |  |
| presenting | "Presenting or full screen: holding still in every tab" | Turn back on now |  |
| local-site | "Local site: Cookie Jar stays out of the way" | Run on local sites (turns on the Options switch) |  |
| tab-unknown | "Cookie Jar just updated: waiting for this tab" | Reload this tab |  |
| needs-reload | "Reload this tab to finish updating Cookie Jar" | Reload this tab |  |
| banners-off-by-you | "Active here (banners left to you on all sites)" when it is the only reason; beside any other reason, "Banners left to you on all sites" | Something broken?; Turn on, which turns Auto-reject banners on everywhere (This site view only) |  |
| site-banners-off-by-you | "Banners left to you on this site" | Turn back on |  |
| cookies-off-by-you | "Trackers are not deleted on any site (your settings)" | Turn on (This site view only) |  |
| not-web | "Cookie Jar doesn't run on this page" | Something broken? |  |
| no-access | "Cookie Jar has no access to this page" | Something broken? |  |

- **Turning a hold off.** "Not signing in? Turn back on here" and its live equivalent clear that hold and stop it
  re-forming on that site for 1 hour.
- **Turn back on now** (`presenting`) ignores the whole-browser signal until it changes (section 5.7).
- **Keep paused** closes the notice and leaves the automatic pause as it is.
- **Resume.** One Resume clears everything the person can clear on the site: their own pause and any automatic pause.
  Each action says what still applies after it (G6).
- **"Something broken?"** appears in every state. In `not-web` and `no-access`, its sheet says that Cookie Jar is not
  acting there and offers only Report.
- **Notes under the line.**
  - "Banner left alone: <reason>", naming why the background did not send `optOut`: typing, paused, snoozed or holding
    (D-1). Detect-only therefore never leaves a banner unexplained.
  - "Cookie Jar answered the banner here (rejected, 3 Dec)", with "Choose again on this site" (below).
  - "Also holding: {sites}", when the person's pause covers frame sites (G4). In the popup it names at most two sites,
    then " and N more".
  - The popup shows the first note only. The This site view shows every note.
  - In the popup, a site name over 30 characters is shortened to its first 11 and last 18 characters around "…". In the
    status row and its note, a name still wider than its room (176 px of the status font; 114 px in incognito) keeps
    fewer of each, about 11 to 18, until it fits. Its full name stays in the text screen readers read, in the site bar's
    title and in the This site view.
- `action.setTitle` gives each tab a toolbar title that names its top reason (G6).
- In incognito the text adds "(this incognito session)"; in the popup, " (incognito)". On an incognito tab, More opens the
  This site view as a sheet in the popup and opens no tab (H3, H8).
- The line is an `aria-live="polite"` region, and every action is a labelled button (G5).
- When the rows change by themselves (a snooze from another window, a hold that starts or ends), "Something broken?"
  stays in place, so focus on it stays and it is not announced again. Focus on a row's button goes back to the same
  reason's same button, else to that reason's first button, else to "Something broken?".

**"Something broken?" (F1).** "Something broken?" is a link at the status row's top right, in every state. Its sheet, and
the question that follows "Choose again on this site", take the popup's hand-drawn card look and its pill buttons:
1. "Pause Cookie Jar on {site}? It stops changing this site right away." with [Pause on this site] [Cancel].
2. After pausing: [Reload page] [Report this site] [Done].

Nothing reloads by itself.

**"Choose again on this site" (D-28, story E5).** Cookie Jar records, per site, that the engine answered a banner
(platform and date). On that site, the popup and the "Something broken?" sheet say so and offer "Choose again on this
site". It never happens on its own. On click it:
1. deletes that site's consent-state cookies;
2. turns banner handling off for that site (`site-banners-off-by-you`);
3. offers a reload, so the site's own banner comes back for the person to answer.

This is the person's explicit action, so it does not breach the floor.
- It resets cookies only, never `localStorage`. If the banner does not come back, the status line points to the
  site's own cookie-settings link.
- The site's banners-off choice syncs as `sync.bannersOffSites`, under the same rules as `pausedSites` (section 5.11).
  Automatic banners-off records (R3, R4) stay in local storage.

**Header changes.** The pause button keeps its place and now pauses the whole site, live. The old Session, Auth and
Third-party rows are removed: Session and Auth are always kept, and third-party was inert. The owner approved this
(Q3).
- Rows that act on all sites say so ("all sites"). While "Apply automatically" is off, an inactive row shows its note,
  "Apply automatically is off in Options", in place of "all sites".
- Turning off a row that makes Cookie Jar do less (Auto-reject banners, Block trackers & ads) asks: "Only this site?
  Pause here instead." (G7) Turning "Keep site preferences" off applies at once.
- ⤢ and More open the full page through the worker (`OPEN_FULL_PAGE`), placed as report tabs are (`placeFor`, section
  5.10): in front, except while the tab is in a call or its window is full screen, when it opens behind the person's tab
  and the popup says "The full page opened in a new tab."
- A row whose Advanced categories disagree shows a "mixed" state (G2).

**Snooze, keyboard and accessibility (D-24, stories A6, G5)**
- Snooze is a button. It offers 1 hour, 3 hours and until tomorrow, and shows the end time. The status line says the
  snooze holds everywhere ("Snoozed everywhere until 14:32"). The row has no ⓘ and no scope text (owner, 2026-12-10).
- Every switch has an accessible name, and switch polarity is the same everywhere.
- The info popover opens on focus and on click.
- No suggested keyboard shortcut ships. The manifest drops `suggested_key`, because Ctrl+Shift+Y collides with Google
  Docs. People can still set a shortcut at `chrome://extensions/shortcuts`.

**Settings writers (D-26, story G2)**
- Every settings surface (popup, Options, full page) re-reads storage before it writes, and writes only the keys it
  changed. This fixes the overwrite races between them.
- Open pages follow `storage.onChanged`.
- Save errors are shown.

**Options**
- The auto-reject copy loses "falls back to hiding it" (`options.html:223`).
- 1.1.2 users who had auto-reject off see a one-time notice that banners now stay visible instead of being hidden (G3).
- Simple mode gains a "Site preferences" row. Its card reads "Necessary cookies are always kept. One toggle for Optional cookies and one for Site preferences. Great for most users."
- Advanced shows Necessary, Session and Authentication as "Always kept".
- A switch, "Run on local development sites", off by default (D-15). Its help text names what counts as local:
  `localhost`, loopback, private and link-local addresses, single-label names and `.local` names (section 5.2). It also
  says that local sites never get an automatic pause, even with the switch on.

**Full page**
- **This site.** With a `?from=<tabId>`, the first card on Home, `#siteCard`, is the This site view for that tab. More
  opens the page with `&panel=site`, which scrolls to the card and focuses its heading. It lists every reason that
  applies, in its full words, each with its buttons (Clear this site's cookies and reload included; Keep paused,
  "Something broken?" and a button that a line above already offers left out), then "Your settings"
  (`banners-off-by-you` and `cookies-off-by-you`, each with "Turn on") and every note. After a button, a result line
  says what was done and what still applies. For an incognito tab the page never asks the worker for its
  status and names no site (H3, H8); the popup shows the view in a sheet instead. Design:
  `2026-12-12-popup-fits-design.md`.
- **Paused sites.** The Customize panel gains a "Paused sites" section. Each site has one row with all its reasons
  (you, automatic, "breaks repeatedly"), the expiry, "not synced" when the sync write failed, and one Resume that clears
  everything the person can clear. Active holds are listed too (G1). So are the sites where the person turned banner
  handling off, each with "Turn back on" and the same "not synced" mark (section 5.11).
  - The list is redrawn only when what it shows changes. A redraw of it, or of the per-site rules, keeps keyboard
    focus on the same site's same button, or puts it on the list's heading (G5).
- **Rows (G2).** The full page's three rows show what the popup's show. A row whose categories disagree shows
  "mixed", and changing it first asks to set every category under it; nothing is written before OK. While "Apply
  automatically" is off, the trackers and site-preference rows are inactive, say why, and a click on one changes
  nothing.
- **Strings.** Every stored string renders with `textContent`, on every page (H11).
- **Per-site rules (G8).** Input is normalised to a site, chips cover only tracking, advertising, analytics and
  functional, and rules on paused sites are marked "not applied while paused". The age-rule copy loses "regardless of
  its category" (`fullpage.html:261`), because the age rule never deletes functional or floor cookies (D5).
- **Import (D-25, story H11).** Imports run through the same normalisers as manual input and convert v1 files,
  including the old `pausedDomains`. Pauses offer merge or replace. A preview lists the changes, and nothing is written
  before the person confirms. In both places, the full page and Options, a file over 256 KB is refused before it is
  read: "Import failed: this file is too big to be a Cookie Jar settings file." Reset says what it keeps: "Reset preferences to their defaults? Paused sites, per-site rules, blocked patterns and the age rule are kept."
- **Export.** Export and import include user pauses in both places, the full page and Options.
- **Back (D-17, story H8).** The full page gets the origin tab's id in its URL (`?from=<tabId>`). Back focuses that
  window and tab and closes the full page. If the tab is gone, it just closes. Back never navigates, so nothing from an
  incognito tab reaches a regular window or the disk.
- **Forget Cookie Jar's history (D-22, story H10).** It clears all stats, category counts included, and all
  diagnostics, automatic pauses, breakage records and "answered here" records. It keeps the person's own choices
  (pauses, rules and the sites where they answer banners themselves), and says so.

### 5.10 Reporting (stories F3, F7, M7, contract 7)

The owner chose all three routes (Q2, section 8): Open on GitHub, Send privately and Copy.

- **Report text.** `utils/report.js` (`CookieJarReport.buildText(diagnostics, options)`) builds plain text in a fixed
  field order: site, version, what happened, diagnostics.
- **Preview first (D-16).** "Report this site" opens a sheet inside Cookie Jar that shows the exact text. Nothing leaves
  the browser until the person picks a route:
  - **Open on GitHub (public).** A second step says that the report becomes a public issue under the
    person's GitHub account. Only after that click does `CookieJarReport.buildUrl` open
    `https://github.com/jonathannnty/cookie-jar/issues/new?template=broken-site.yml&title=...&site=...&version=...&diagnostics=...`
    with the previewed text. Nothing reaches github.com before it.
  - **Send privately.** Opens the full page's existing contact form, prefilled with the same text. Nothing is sent until
    the person submits it.
  - **Copy.** Copies the text.
- **Site checkbox.** The site is included only if its checkbox stays ticked. Left out, nothing else names it: an engine
  rule is named only when it is a well-known consent platform's, else it shows as "unnamed rule". It is unticked by default for hosts where
  `CookieJarSite.isPublic` is false (private or local hosts). Reports from local sites are allowed.
- **Diagnostics come from a per-tab ring buffer** in session storage (the last 50 events):
  - mode;
  - auto-reject on or off;
  - the policy state for the site;
  - engine events (platform, action, relative time);
  - deleted cookies for the site in the last 10 minutes, as counts by category and rule. Names appear only if the
    person ticks "include cookie names": at most 40, each reduced to `[A-Za-z0-9_.-]` and capped at 40 characters,
    listed last, never values;
  - any automatic pause.
- **Code block.** Diagnostics sit in a code block. The issue form's diagnostics field uses `render: text`, so GitHub
  does not turn text inside cookie names into links.
- **No path or query.** Only the registrable domain is included.
- **Length.** The GitHub URL is capped at 6,000 characters, truncated with a note.
- **Background tabs.** While the reported tab is fullscreen or live, every tab the report flow opens is opened in the
  background. This covers GitHub and the full page for "Send privately".
- **Issue form.** `.github/ISSUE_TEMPLATE/broken-site.yml` defines the matching field ids (`site`, `version`,
  `what-happened`, `diagnostics`) and the label `broken-site`.
- **Nothing is sent by the extension.** The person reads the text in Cookie Jar first, then submits it on GitHub or
  through the contact form. An e2e check asserts that no github.com request happens before the confirming click.

### 5.11 Storage and migration (runs on update and at every startup)

| Old | New |
|---|---|
| `sync.pausedDomains` (hostnames) | `sync.pausedSites`, an array of registrable domains (D-18, story H9). Every device merges the legacy key into it at startup, idempotently, converting hostnames to sites. The legacy key is never deleted during 1.2.x, so devices still on 1.1.2 keep their pauses. Resuming a site also removes its matching legacy hostnames, so a resumed pause cannot come back. |
| `local.blockedLog` (array) | `local.stats` daily counters, with site names for the current day only (section 5.5); old key removed |
| `local._originTabUrl` | removed; the full page gets `?from=<tabId>` (section 5.9) |
| `sync.preferences` | unchanged shape plus `simple.functional: true` and `runOnLocalSites: false` (deep-merged in `mergePrefs`, with a backfill test). Never written at install (below). |
| `sync.customRules.domains` | keyed by site; entries normalised; public suffixes and wildcards dropped; overrides for `session`, `authentication`, `third-party` and `unknown` dropped (section 5.5) |
| (new) | `sync.bannersOffSites`, an array of registrable domains: the sites where the person turned banner handling off ("Choose again on this site", section 5.9). Same rules as `pausedSites`: devices still on 1.1.2 ignore it, a write that fails on quota keeps the site in `local.unsyncedBannersOff`, marked "not synced", and choices made in incognito are session-only. Automatic banners-off records (R3, R4) stay in `local.autoPauses`. |
| (new) | `local.autoPauses`; `local.breakage` (cool-downs, strikes, budgets); `local.snoozeUntil`; `local.answered` (site, platform and date; least recently used, 500 sites); `local.unsyncedPauses`; `local.unsyncedBannersOff`; `local.notices` (one-time notices); `session.holds`; `session.holdSuppress`; `session.tabs` (per document: top site, frame sites, incognito, recent commits, diagnostics ring, input seen) |

- **Sync quota (D-18).** About 408 sites fit in `storage.sync`. If a sync write fails on quota, the pause is kept in
  `local.unsyncedPauses`, and the full page marks it "not synced". Failure is visible, never silent. A banners-off
  choice follows the same rule, with `local.unsyncedBannersOff`.
- **Install (D-27, stories H1, A4).** Nothing is written at install. Preferences are read through `mergePrefs`, and only
  what the person changes is written. The welcome page opens only on a true first install, meaning no synced settings
  arrive within a short wait. It never opens while a window is fullscreen or a live session is known, and it always
  opens in the background (`active: false`). When it does not open, the popup shows a first-open view the first time
  it is opened (A4).
- **Incognito (D-19, story H3).** Cookie Jar runs in spanning mode: one worker and one `storage.session` for regular and
  incognito windows. Session storage is cleared on browser restart or extension reload, not when incognito windows
  close. So:
  - every `cookies` call passes the tab's `storeId`, and reads pass `partitionKey: {}` (section 5.5);
  - records that come from incognito (pauses, automatic pauses, breakage records, holds, "answered here" records, sites
    where banner handling was turned off, stats and diagnostics) are tagged, kept in session storage only, shown only
    in incognito contexts, and purged when the last incognito window closes;
  - the builder evaluates `"incognito": "split"`, which gives incognito its own worker and contexts.
- **Retention (D-22).** Stats keep site names for the current day only. "Forget Cookie Jar's history" (section 5.9)
  clears the records listed there.
- **One writer.** Every write goes through the serialized writer (section 5.3).

### 5.12 Messages

- **Removed:** `IS_AUTOCONSENT_ON`, `AUTOCONSENT_NOTHING_DETECTED`, `PAUSE_DOMAIN`, `RESUME_DOMAIN`,
  `GET_PAUSED_DOMAINS`, and the dead `DELETE_COOKIE` and `DELETE_CATEGORY` (no callers; section 5.5).
- **Added:**
  - `GET_SITE_STATUS { tabId }`, which returns site, mode, every reason with its until and actions, and notes (the popup reads its counts from `GET_TAB_BLOCKED_COUNT` and `GET_COOKIES`);
  - `PAUSE_SITE { tabId }`;
  - `RESUME_SITE { site }`, which clears everything the person can clear on the site;
  - `SNOOZE { until }` (1 hour, 3 hours or until tomorrow);
  - `UNSNOOZE`;
  - `GET_PAUSES`, filtered by the caller's incognito context;
  - `TURN_BACK_ON { tabId, reason }`: ends an automatic pause, or clears a hold and suppresses it for 1 hour. For
    `presenting`, it ignores the whole-browser signal until the signal changes;
  - `CHOOSE_AGAIN { site }` (section 5.9);
  - `RESET_SITE { tabId }`: "Clear this site's cookies and reload" (section 5.8);
  - `BUILD_REPORT { tabId, includeSite, includeNames }`, which returns the preview text (section 5.10);
  - `FORGET_HISTORY`;
  - `IMPORT_PAUSES { sites, mode }`, with `mode` merge or replace, sent after the import preview is confirmed;
  - `LIVE_STATE { active }`, also sent as a heartbeat;
  - `LOGIN_SUBMIT { activated, authFields }`, where `authFields` holds field names only;
  - `AUTH_FORM { fields, actionSite }`, sent from the `DOMContentLoaded` scan or a capture-phase `submit`/`formdata`
    event: field names and the site of the form's action URL only, never values (section 5.6);
  - `CONTENT_READY { legacyTraces }`, sent when `content.js` starts, including after re-injection (section 5.4);
  - `GET_INPUT_STATE` (background to `content.js`): has trusted text input been seen since the page loaded?
  - `GET_PAGE_STATE` (background to `content.js`): the `DOMContentLoaded` baseline (was the page scrollable), whether
    it is scroll-locked now, and the snapshot taken at `popupFound` with its comparison to now. It is read-only.
- **Kept:** `GET_COOKIES` (values stripped; reads use the tab's `storeId` and `partitionKey: {}`), `GET_TAB`,
  `APPLY_PREFS` and `GET_TAB_BLOCKED_COUNT`.
- **Senders.** The messages of Cookie Jar's own pages (the popup, Options and the full page), kept and added alike,
  are answered only when they come from one of those pages. They reveal what the person browses or change their
  records, so a content script that sends one gets no reply and changes nothing. `content.js` sends none of them.
- **The engine's own messages** (`init`, `popupFound`, `optOut`, `eval`, `optOutResult`, `autoconsentDone` and the
  rest) are unchanged. What changes is that the background now sends `optOut` itself (section 5.4).

### 5.13 Privacy and documents (stories H7, H10)

Rewrite these so each claim matches behaviour:
- `README.md`: features table, a short "How Cookie Jar decides" section, the safety model;
- `store-listing.md`: remove "hides it instead" and "falls back to simply hiding banners" (line 57, G3), fix pause
  and login claims, mention reporting, and drop the Ctrl+Shift+Y line (line 81). Because Q4 chose visit-scoped deletion, also reword "in real time", "Real-time blocking" and "removed
  immediately" (lines 14, 53 and 122), and the README's "Real-time blocking";
- `docs/privacy.html` and the in-extension privacy panel, which must match each other.

**Fonts (D-23).** Bundle Fredoka, Fredoka One and Inter (all under the SIL Open Font License) in `styles/fonts/`, with
system fallbacks. `styles/` already ships. Remove `fonts.googleapis.com` and `fonts.gstatic.com` from `popup.css:3`,
`styles/common.css:4`, `fullpage.html:7-9` and the CSP's `style-src` and `font-src`. Reproduced: with the font hosts
black-holed, the popup stayed unstyled and without click handlers for about 30 s. Every open also sent a request to
Google, which contradicts "no external API calls".

Disclose:
- that preferences, custom rules, the person's pauses and the sites where they chose to answer banners themselves sync
  through the person's Chrome account (`storage.sync`);
- what is stored on the device: today's site names in stats, category counts for 90 days, automatic pauses and
  breakage records, "answered here" records, and diagnostics for open tabs. Chrome's "Clear browsing data" does not
  remove these. "Forget Cookie Jar's history" removes all but the person's own choices and what open tabs need right
  now: session `tabs`, `visits`, `holds`, `holdSuppress`, `live`, `closedTabs` and `meta`, and local `notices` and
  `snoozeUntil`, stay (D-22);
- the full permission list;
- the optional contact form (Formspree);
- the GitHub report route, opened only after the preview and a second click.

The version string lives in three places (`manifest.json`, `fullpage.html`, `docs/privacy.html`) and is bumped in a
separate commit at the end.

### 5.14 Tests and automation (stories M3 to M6)

**Unit (`npm test`, `node:test` + `vm`)**
- **Pure modules:** site (including a table of local and public hosts), policy, auth-detect (with a URL corpus from the
  research: real login URLs plus ordinary URLs that must not match), auth holds (each hostile vector gives no hold or a
  bounded one), cookie-rules (including a must-keep list of bot-defence, load-balancer, queue, payment, CDN and consent
  names (C1, C3), and pattern, per-site rule and import cases against the floor), classifier changes and the keep
  list, domain rules, import, deletion-queue, live-signal detection (canvas and WebAudio tracks are not live),
  breakage, report, status (every reason has an action), stats retention, prefs migration, storage migration (two
  devices sharing one sync area), generator guardrails, the three tiers of list-based cookie protection (B4) and
  manifest sync.
- **Engine wiring:** `initResp` carries `autoAction: null`; `optOut` follows only the policy and input checks; the
  config keys equal the vendored `Config` keys; a test against the vendored `web.ts` fails if `handlePopup` stops
  waiting when `autoAction` is null.
- **State writer:** an interleaving test of concurrent changes (H4).
- **Background wiring:** a chrome-API stub (`test/helpers/chrome-stub.js`) loads `background.js` in `vm` and drives
  events: cookie changes, navigations, engine messages and popup messages. It also checks the badge (deletions on the
  tab's top site and frame sites count, H5) and that `GET_COOKIES` replies carry no values (H7).
- **Lint-style tests:** `content.js` performs no DOM writes; no shipped file contains a generic `[class*=` / `[id*=`
  selector list; no extension page or stylesheet loads a remote font.
- **`engine-rules-lint` (M4)** runs over the engine's rule sources (`node_modules/@duckduckgo/autoconsent/rules`), which decode to the shipped `compact-rules.json` (a deduplicated rule ships as `<first>_+N`), and fails if:
  - an `all: true` click targets elements outside the rule's container;
  - detection relies on utility classes alone;
  - a step hides a page's root, or a direct child of it;
  - the rules, not marked cosmetic, that can hide a banner with a snippet and no click are not exactly the known four,
    whose snippets answer;
  - a `disabledCmps` entry does not exist.

**Scenarios (`npm run test:e2e`)**
- **Harness:** Playwright (already a dev dependency) with `launchPersistentContext` (Chromium, headless) and the
  unpacked extension.
- **Fixture server:** a local server in `test/e2e/server.mjs` reached through `--host-resolver-rules` mapping
  `*.test` hosts. Each story's "Check" names its scenario.
- **Terminal-state waits (D-29).** Checks wait until every frame reaches a terminal state, then assert. A frame is
  terminal when its engine reported `done`, `nothingDetected` or a failed opt-out, when Cookie Jar decided to leave a
  found banner alone, or when the frame was told `enabled: false` at start. No check waits a fixed time for the
  engine.
- **The `hackerrank-like` scenario must observe past the point where 1.1.2 failed.** It asserts that the engine reported
  `nothingDetected` before the final visibility check.
- **Script time (D3)** is measured from navigation start until the engine's terminal state, not over a fixed window.
- **Fixtures added by the review (D-29):**
  - a cross-origin https preview frame and a 3-D Secure-like frame: `init` returns `enabled: false` in them, and
    nothing is hidden or clicked (A3, C1);
  - popups opened by `window.open` from the page, including one that opens `about:blank` first and then
    `pay.test/checkoutnow?token=EC-1` (B1, C2), and links that open new tabs, which get no hold (`new-tab-links`);
  - sign-in: `silent-bounce` asserts at least 10 s after landing, once the queue's deferral has ended, that floor names
    are kept and tracker names are deleted (B7);
  - hostile pages: `hostile-signin`, `hostile-live`, `hostile-bounce` and `hostile-login` (B13);
  - lifecycle: `pause-mid-detection`, `hold-after-init`, `late-cmp-form`, `bfcache-pause`, `prerender-cmp` and
    `update-mid-session`;
  - breakage: `redirect-loop-302`, `slow-loop`, `rapid-reloads` (with `page.reload()`, plus a case where only `_ga`
    deletions happen and no pause follows), `cmp-reload-loop` (with `location.reload()`), and SSO and 3-D Secure
    chains that must not trip;
  - page checks: `cmp-cosmetic-lock` (a hide-only rule leaves the page locked; the engine's styles are removed and the
    banner is visible) and `scroll-lock-after-mount` (an app's own lock, set by script after mount, stays locked);
  - interface and privacy: `undo-reject`, `fullpage-back`, `import-preview`, `forget-history`, `localhost-cmp`,
    `popup-offline-fonts` (with the font hosts black-holed, the popup is usable within 1 s), `extension-probe` (a page
    that fetches `chrome-extension://<id>/icons/...` fails, H7), and `no-network` (the service worker, popup, Options
    and full page make no request the person did not start, first install included).
- **Reading state:** through the extension service worker (`context.serviceWorkers()[0].evaluate`), so no test hook ships
  in the product.
- **Fake devices:** media tests use `--use-fake-device-for-media-stream --use-fake-ui-for-media-stream`.

**CI (`.github/workflows/ci.yml`)**
- **Triggers:** pull requests, pushes to `master` and `feat/**`, and `workflow_dispatch`.
- **Jobs:** unit, scenarios (`npx playwright install --with-deps chromium`) and package.
- **Engine freshness:** a step rebuilds the vendored engine and fails if `vendor/` differs. Dependabot's autoconsent
  bumps then fail until someone rebuilds and commits, which is the documented manual step.

**Packaging guard (M6)**
- It also checks `manifest.json` references (content scripts, service worker, popup, options, icons), `importScripts(...)`
  calls and page `<script src>` tags.
- New directories (`vendor/tldts`) are added to `DIRS`.

**Canary (M5, `.github/workflows/canary.yml`)**
- **Schedule:** weekly and non-blocking.
- **Sites:** `data/canary-sites.json`, about 25 public pages: interview platforms' public pages, meeting apps' landing
  pages, provider login pages and popular sites.
- **What it does:** loads each page in two contexts, without and with the extension, and waits for each frame's
  terminal engine state, and at least 90 s (D-29). The incident fired 17 to 65 s after load.
- **Cookie-ish fixture.** A fixture page whose root carries a cookie-ish class, like HackerRank's
  `show-cookie-banner`, runs from the local fixture server inside the canary job. It is not hosted publicly. The
  canary's live part covers public sites only.
- **What it compares:** visible text in the viewport, covering layers, `html`/`body` overflow, screenshot luminance, and
  the policy state for login pages.
- **Result:** it opens or updates one issue when the extension version looks blank or covered where the plain one does
  not.
- **Limits:**
  - 403s and bot challenges count as inconclusive. HackerRank answers 403 to headless Chromium, so the canary cannot
    see the incident on the real site; the fixture stands in for it. There is no user-agent evasion;
  - it never logs in, submits forms or creates sessions. HackerRank's sample-interview launcher creates real sessions,
    so it is excluded.

## 6. Delivery order

Each phase leaves the extension working and fully tested. Phase 1 alone fixes the incident and the pause bug, so it
could ship by itself if needed.

1. **Phase 1: stop the harm.** Phase 1 ships every behaviour change together with its explanation and control.
   - Test harnesses and the failing `hackerrank-like` scenario first, with terminal-state waits.
   - Remove generic hiding.
   - Detect-only engine: `autoAction: null`, `optOut` from the background after the policy and input checks, `eval`
     refused for stood-down frames, the two config fields and the config-keys test.
   - The minimal status line that explains it: active, paused by you, local site, not web and no access, plus the note
     "Banner left alone: <reason>". In Phase 1 the reasons are typing and paused; snoozed and holding arrive with
     those features in Phase 2. Detect-only therefore never leaves a banner unexplained.
   - Engine configuration and frame gating; `documentId` targeting, prerender and back/forward cache handling.
   - Site module (with `isLocal` and `isPublic`) and policy: split cookie scope, the serialized writer, pause by site
     (synced `pausedSites` with the legacy merge), live pause and local-site stand-down.
   - The Options switch "Run on local development sites", which controls the local-site stand-down.
   - Updates and reloads: IIFE-wrapped `content.js`, re-injection, unknown-tab stand-down and the orphan notice, each
     with its status line (`tab-unknown`, `needs-reload`).
   - Cookie rules: the floor over patterns, per-site rules and imports; functional kept; the age-rule order; per-site
     rules keyed by site; the keep list; reclassification; the dead `DELETE_*` handlers removed.
   - Deletion queue: per-tab deferral, counting on `onChanged`, `storeId` and `partitionKey`; incognito tagging.
   - No scroll unlock: `clearScrollLockIn` removed, and Cookie Jar never writes the site's own styles (section 5.4).
   - The covered-page and locked-page checks (R4) ship with it:
     - the snapshot at `popupFound` and `GET_PAGE_STATE`;
     - removal of the engine's styles;
     - the 7-day automatic banners-off record;
     - its status reasons (`auto-page-covered`, `auto-page-locked`), with "Turn back on".

     They are the safety net for the engine's actions, so they cannot wait for Phase 2. Without them, a hide-only rule
     over a platform's scroll lock would leave the page stuck while the popup said "Active here". Strikes and the
     per-site budget for R4 arrive with the other breakage rules in Phase 2.
   - Full-page Back by tab id; `_originTabUrl` removed.
   - Fonts bundled; Google font hosts removed from the CSP.
   - Install: nothing written at install, the welcome page gated; no suggested shortcut.
   - CI, with the engine-rules lint.
2. **Phase 2: step back when it matters.**
   - Sign-in detector and holds (committed evidence, the popup rule, budgets and caps), and the login signal with
     shadow roots and auth fields, plus `AUTH_FORM` for forms sent with `form.submit()`.
   - Generator, generated list, manifest sync and weekly job.
   - Live-session hold, with the full signal list and the heartbeat.
   - Breakage rules R1 to R3 (R2 from errors and cycles, the narrow `acted`, per-rule cool-downs), and strikes per
     kind and the per-site budget for all four rules. R4 itself shipped in Phase 1.
   - Snooze, entirely: the policy record, the button and its lengths (1 hour, 3 hours, until tomorrow).
   - Popup, Options and full-page changes: the remaining reasons with their actions, `setTitle`, reflow and accessible
     names, the settings writers, "answered here" and "Choose again on this site" (with synced `bannersOffSites`), the
     import preview, per-site rule chips and "Forget Cookie Jar's history".
   - Reporting: the preview, then Open on GitHub, Send privately and Copy.
   - Stats (site names for today only) and badge.
   - Packaging guard; `web_accessible_resources` removed.
   - Visit-scoped deletion of first-party analytics IDs (Q4).
3. **Phase 3: keep finding problems.**
   - Canary, with terminal-state waits of at least 90 s and the cookie-ish fixture.
   - Documents and privacy texts.
   - Issue template for the GitHub route.
   - Version bump to 1.2.0.

All commits stay local on `feat/do-no-harm`. Pushing, opening the pull request and uploading to the Web Store are the
owner's steps.

## 7. Future options (not in this project)

- **Remote provider list.** A data-only, union-only JSON on GitHub Pages, fetched weekly with an ETag. Its rules:
  - it can only add hosts inside the bundled providers' entity domains, never public suffixes;
  - it has a size cap;
  - it falls back to the bundled copy.

  It closes the gap between a merged list update and a store release. It costs one request per install per week, and the
  privacy texts would have to change.
- **Store releases from CI** with the Chrome Web Store API. This needs OAuth secrets in the repository.
- **An opt-in, validated hide for unknown banners** (approach D), behind an "experimental" switch.
- **An uninstall survey link** (`chrome.runtime.setUninstallURL`). The HackerRank failure ended in an uninstall, and this
  is the only channel that would have heard about it.
- **Header-level blocking** of known third-party trackers with declarativeNetRequest. This removes the
  delete-after-the-fact race entirely.
- **Found but out of scope:**
  - the contact form's look-alike "reCAPTCHA" box (not a real captcha).

## 8. Decisions

**Decided by the owner (2026-12-04).** The owner approved the design and chose the recommended option each time.
- **Q1.** Approach B: unknown banners stay visible, and the store listing drops "hides it instead".
- **Q2.** Broken-site reports (section 5.10). After the in-extension preview, the person can:
  - open a GitHub issue (public; it needs a GitHub account);
  - send the report privately through the contact form;
  - copy the text.
- **Q3.** The popup's rows change meaning as sketched in 5.9. The layout and look stay.
- **Q4.** First-party analytics IDs are visit-scoped (section 5.5). The store listing's "real time" and "removed
  immediately" claims are reworded.

**Decided by the owner (2026-12-12).** D-14 is amended by the owner's choice of 2026-12-12 (B): the popup shows the top
reason, at most two buttons and one note, with More to the This site view, which shows every reason with its action.
See section 5.9 and `docs/superpowers/specs/2026-12-12-popup-fits-design.md`.

**Settled without the owner.** The weekly job tries to open a pull request and falls back to an issue naming the
branch. The repository currently has "Allow GitHub Actions to create and approve pull requests" off
(`can_approve_pull_request_reviews: false`), so it will open issues until the owner switches that on. Auto-merge stays
off.

**Calls made in this document** (the owner can override any):
- prehide off;
- the engine runs detect-only: the background sends `optOut` only after the policy and input checks;
- automatic pauses last 7 days, end only at the next top-level navigation, and become open-ended after a second strike
  of the same kind (stand-down or banner) within 30 days;
- user pauses keep syncing, under `sync.pausedSites`. The legacy `pausedDomains` key is kept and merged through 1.2.x,
  and a pause that hits the sync quota stays on the device, marked "not synced";
- the sites where the person turned banner handling off sync the same way, under `sync.bannersOffSites`; automatic
  banners-off records stay on the device;
- no scroll unlock: Cookie Jar never writes the site's own styles, and a lock left by a hide-only rule trips R4;
- split hold scope: only the person's own pause and the snooze reach frame sites. Everything a page can trigger covers
  only the tab's top-level site and cookies partitioned under it;
- local development sites (section 5.2) stand down by default and never get an automatic pause;
- learned sign-in cookies dropped (section 5.6);
- the cookie floor, which also beats name patterns, per-site rules and imports;
- functional cookies kept by default;
- `tldts` for the Public Suffix List;
- incognito state kept in session storage only, tagged and purged when the last incognito window closes;
- fonts bundled, so extension pages make no requests to Google;
- no suggested keyboard shortcut;
- stats keep site names for the current day only;
- no removals from the provider list in this project;
- canary included but non-blocking.

From the builder check, as revised by the review:
- **Sign-in popups.** Only windows of type `popup` count, judged by their first http(s) navigation. New tabs are judged
  by URL alone.
- **Reach of holds.** Holds come only from committed top-frame or popup evidence, never from `onBeforeNavigate` alone.
  A sub-frame can stand down only itself. Holds a page can trigger cover only the tab's top-level site and cookies
  partitioned under it. Faked signals can therefore shield only the faking site's own cookies, which name-based
  deletion could never stop anyway: a tracker can simply rename its cookie.
- **Three tiers of list-based cookie protection** (section 5.6). Carried-over entries keep today's parent-domain
  reach; host+path rules protect pages only.
- **Liveness counters** on a bot branch, so the weekly job needs no weekly merge.
- **Redirect-loop pauses** apply only to the site whose cookie Cookie Jar deleted.
- **Auto-merge of list updates stays off.** A merged update still reaches users only through a Web Store release,
  which is a human step, so auto-merge would save one click and remove the only review.

**Left to the builder:**
- exact thresholds inside the covered-page check, within the stated limits;
- the per-tab hold budget (newly held sites per 10 minutes);
- the live-signal heartbeat period;
- the payment signals that exclude a redirect chain from R2;
- the "short wait" that decides a true first install;
- how to recognise the first commit after a session restore or a tab discard;
- whether to switch incognito to split mode;
- the shape of the chrome stub;
- how to drive the popup in scenario tests;
- the fixture markup;
- how to extract frame rules from the engine's rule data;
- test runtime budgets (target: scenario suite under 5 minutes in CI);
- copy edits within the stated meaning.

## 9. Risks

- **R1 sees only browser-initiated reloads.** Chromium commits `location.reload()`, `history.go(0)` and a meta refresh
  as `link` with `client_redirect` (measured in Chromium 149), so a page cannot trip R1 by reloading itself.
  - The cost: breakage that makes a page reload itself, or a site's own "Retry" button, is not caught by R1. R2 and the
    person's pause remain.
  - Chromium also commits the first load after a session restore or a tab discard as a reload, so those commits are
    excluded.
  - If a Chromium update changes these transition types, R1 changes with it. `rapid-reloads` (with `page.reload()`)
    and `cmp-reload-loop` (with `location.reload()`) pin both behaviours.
- **Scheduled workflows stop after 60 days without repository activity** in public repositories. A quiet project can
  lose the weekly refresh silently. GitHub emails the owner when it disables a schedule.
- **Banner flash.** With prehide off, recognised banners may flash before they are rejected.
- **Detect-only leaves more banners on screen.** A banner that appears after the person typed on the page is left for
  them to answer. The status line says why.
- **The covered-page check can still misfire** on a site's own text-free full-viewport layer that is already there when
  the banner appears and stays after it. The snapshot, the two samples and the element exclusions narrow this. The cost
  is that the banner returns and banner handling stays off on that site for 7 days.
- **Self-locking apps show their banner.** On an app that locks scrolling itself and also has a hide-only consent rule,
  the locked-page check trips: the banner shows instead of being hidden, and banner handling is off on that site. That
  is the price of never writing the site's own styles (section 5.4).
- **Live-session detection has blind spots** (section 5.7): calls drawn only to canvas or WebGL, a tab shared from
  another tab or a desktop app, and audio-only calls through WebAudio. Detect-only, pause and snooze are the
  mitigation.
- **An engine update could break detect-only.** If a future autoconsent stops waiting for `optOut` when `autoAction` is
  null, banners would be clicked without the background's checks. The test against the vendored `web.ts` fails CI
  first.
- **Orphaned 1.1.2 scripts need a reload.** Cookie Jar cannot stop them in open tabs. It can only mark those tabs and
  ask for a reload (section 5.4).
- **The sync quota still applies.** About 408 sites fit. Past that, new pauses stay on the device and are marked "not
  synced".
- **The canary cannot reach HackerRank.** Bot walls make some sites inconclusive, and HackerRank answers 403 to headless
  Chromium. The cookie-ish fixture stands in for it.
- **Visit-scoped deletion (Q4)** keeps first-party analytics IDs for as long as a tab stays on the site,
  up to 24 hours of continuous presence for a tab left open.
