# Cookie Jar: user stories

Cookie Jar exists to reject cookie banners and delete tracking cookies. It must never get in the way of what the person
is actually doing. In version 1.1.2 it did: it blacked out a live HackerRank interview. This catalog covers the
situations Cookie Jar meets on the web, says what the person in each one wants, and says what Cookie Jar must do.
Every story names the automated check that proves it, so a story without a passing check is not done.

Status of current behaviour comes from the investigation of 2026-12-04 (reports in `.superpowers/research/2026-12-04/`):
**reproduced** means we ran it and saw it; **from code** means we read the code path; **inferred** means reasoning only.

Checks never wait a fixed time for the engine, because it can keep looking for a banner for minutes. They wait for the
**terminal state**: in every frame the engine has reported `done`, `nothingDetected` or a failed opt-out, Cookie Jar has
decided to leave a found banner alone, or the frame was told `enabled: false` at start. Each check must be able to fail:
it fails on a build that harms the person in its story.

**Owner decision (Q1 to Q4)** marks a rule the owner settled on 2026-12-04 (design doc §8). Each time, the owner chose
the recommended option.

## The contract every story follows

1. **Act only on evidence.** Cookie Jar changes a page only when the vendored engine recognises a known consent platform
   and runs that platform's own rule. A word in a class name or id is not evidence. When no platform is found,
   Cookie Jar does nothing. Whether to act is decided when the banner is found, not when the page loaded (E8).
   Cookie Jar never writes the site's own styles: it only adds or removes the engine's own style elements and lets the
   engine click (D2).
2. **Off means off.** Pausing a site, snoozing, a hold, or an automatic pause after breakage means no page changes and
   no cookie deletions there. Page changes stop in every frame of the site's tabs. For cookies, the person's own pause
   and snooze also cover the sites framed in those tabs; anything a page can trigger covers only the tab's top-level
   site and cookies partitioned under it (A8, G4). Turning banner handling off for a site (E4, E6) stops only page
   changes. Chrome's own fullscreen (the F11 key) and a screen capture stop page changes in every tab, but do not hold
   cookies browser-wide (A7). No control ever switches on a different kind of interference.
3. **When unsure, step back.** A sign-in in progress, a live call, fullscreen, a page that keeps reloading or redirecting:
   each makes Cookie Jar stand down for a while. Standing down costs a visible banner or a tracker that lives a little
   longer. Interfering wrongly can cost an interview, a payment or a login.
4. **Sign-in is protected by its shape, not by a list.** OAuth, OpenID Connect, SAML, CAS, WS-Federation and password
   logins are recognised from the URL, the navigation and the form. The provider list is a backstop that a bot keeps
   current. A shape counts only once the navigation commits, and a form only with user activation or a sign-in field
   (B12).
5. **Say what happened.** The popup always shows what Cookie Jar is doing on the current site and every reason why, each
   with a one-click way to change it (G1, G6).
6. **Notice breakage.** Repeated reloads, redirect loops and a page left covered or locked after a banner action make
   Cookie Jar pause itself on that site (or, for banner problems, turn banner handling off there), tell the person, and
   offer a report.
7. **Private by default.** Nothing leaves the browser unless the person sends it. A report is shown in full inside
   Cookie Jar first; nothing reaches GitHub before the person clicks "Open on GitHub", and nothing goes through the
   contact form before they submit it (F3, F7). What Cookie Jar keeps on the device is short and can be cleared (H10).
   Nothing about incognito browsing is written to disk.

## People in these stories

- **Maya**: a job candidate. Coding interviews (HackerRank, CoderPad, CodeSignal), take-home tests in preview frames,
  video calls. Often in a fresh or incognito window, because HackerRank tells candidates to use one.
- **Dev**: works at a company that signs in to everything through Okta or Microsoft Entra ID, some on a custom domain
  such as `login.acme.com`. Uses Slack, Jira, Google Workspace and Zoom all day.
- **Sam**: a university student. Shibboleth or CAS sign-in, Canvas, online proctored exams in fullscreen, recorded
  lectures, library databases.
- **Priya**: privacy-minded. Wants banners rejected and trackers gone, wants to see what happened, and will report a
  broken site if reporting is easy.
- **Leo**: installed Cookie Jar once and forgot it. Does not know what an extension does. When a site breaks, Leo will
  not suspect Cookie Jar.
- **Kai**: a web developer. Builds sites on `localhost:3000` and a test server on the home network, and sometimes opens
  the router's admin page. Wants banners and analytics under test to behave as real visitors will see them.
- **The maintainer**: the project owner. Wants breakage found before users find it, the sign-in list kept current
  without manual checks, and releases that cannot ship broken.

---

## A. Live and high-stakes sessions

### A1. A live coding interview on HackerRank
- **Who:** Maya, in a HackerRank interview, often in a fresh window.
- **Wants:** the interview app on screen and working for the whole session.
- **v1.1.2 (reproduced; incognito inferred):** the engine found no consent platform and gave up after 17 to 65 seconds
  in our runs; a page that changes rarely could push this to about 19 minutes (inferred). The fallback hide then
  matched `[class*="cookie-banner"]` on `<div class="root-container show-cookie-banner">`, the root of the whole
  interview app, and the screen went black. The class stays until the person clicks OK on HackerRank's own notice, so
  fresh windows always hit it, and so do incognito windows when Cookie Jar is allowed there ("Allow in Incognito").
  Signed-in users get the class too but are never shown the OK button, so they black out on every visit (read in
  HackerRank's code).
- **Must:** never hide an element because its class or id contains a word. "No consent platform found" leads to no
  action at all.
- **Check:** e2e `hackerrank-like` (synthetic page: dark theme, `show-cookie-banner` root, an editor that mutates
  constantly). With default settings, wait for the terminal state, then assert the root is still displayed and the
  screenshot is not a single colour. With the site paused and with auto-reject off, assert the engine was told
  `enabled: false` and the root is still visible 10 s after load (v1.1.2 went black in about 3 s). The test fails on
  v1.1.2. Unit: the shipped code contains no generic selector list.

### A2. Pausing in a panic must help, immediately
- **Who:** Maya, mid-interview, suspects Cookie Jar and clicks pause.
- **Wants:** Cookie Jar gone from that site right now, without reloading and losing code.
- **v1.1.2 (reproduced):** pause stored only the exact hostname and did nothing until the next load. That load switched
  on the broadest hiding (inline styles plus USER-origin CSS the page cannot override), and on HackerRank the page went
  black within about 3 s.
- **Must:** pausing takes effect live: deletions for the site stop at once, and any style the engine injected in that
  tab is removed. An engine that is still looking for a banner never clicks or hides anything after the pause (E8). A
  paused page restored from the back/forward cache gets the same clean-up, and its framed sites are read again. Pause
  never adds interference. Reloading is offered, not forced.
- **Check:** e2e `pause-whole-site`: the engine rejects a known platform's banner, then the person pauses. After the
  pause: no deletion for the site, no `style#autoconsent-*` left, no element hidden, and no reload (a marker set in
  `window` is still there). E2e `pause-mid-detection`: pause 5 s after load, and the banner appears at 10 s; after the
  terminal state it is still visible and was not clicked. E2e `bfcache-pause`: pause, leave the page and come back; the
  restored page (`pageshow` with `persisted`) has no `style#autoconsent-*` after 2 s, and a cookie that its cross-site
  frame sets after the restore is kept.

### A3. A take-home task that asks for a cookie banner
- **Who:** Maya, building a cookie-consent banner as an interview exercise; the preview renders in a sandboxed frame.
- **Wants:** the preview shows what was built.
- **v1.1.2 (reproduced on fixtures):** USER-origin CSS reached sandboxed preview frames and hid the candidate's own banner
  when the site was paused or auto-reject was off. With default settings, the fallback hid the candidate's own
  `#sketch-pad`, `.cookie-banner` and `#gdpr-settings` in a `srcdoc` preview at about 11 s.
- **Must:** no CSS injection into frames at all; the engine runs in sub-frames only when the frame URL matches a known
  consent platform's frame rule.
- **Check:** e2e `preview-frames`: a cross-origin https preview frame (the shape of `*.hrcdn.net` or `*.csb.app`
  previews) and a `srcdoc` preview, each containing `#cookie-banner`, `.cookie-banner` and `#gdpr-settings`. The engine
  in the https frame is told `enabled: false` at start; after the top frame's terminal state, nothing in either frame
  is hidden or clicked.

### A4. A proctored exam in fullscreen
- **Who:** Sam, in an online exam that records "exited fullscreen" and "switched tabs".
- **Wants:** nothing changes on the page, and nothing opens or takes focus.
- **v1.1.2 (from code):** Cookie Jar opens a tab on every install event, including when Chrome Sync installs it on the
  person's other computers at a time they do not choose; it opens none on update. Page changes were possible at any
  time.
- **Must:** while a tab is fullscreen, Cookie Jar holds all page changes in that tab and cookie deletions for its
  top-level site until 60 s after fullscreen ends. Cookie Jar never opens a tab or window on its own, except the welcome
  page on a true first install: no synced settings arrived within a short wait, no window is fullscreen, and no live
  session is known. The welcome page opens in the background. Otherwise the popup shows a first-open view.
- **Check:** e2e `live-session` (fullscreen case): the page enters fullscreen, and a known platform's banner appears
  5 s later. While fullscreen the engine does not act, a tracker-named cookie the page sets is still there after 10 s,
  and `document.fullscreenElement` is still set at the end. Unit `policy`: the hold expires 60 s after exit. Unit
  `install` (chrome stub): no tab is created when synced settings arrive within the wait or a window is fullscreen;
  otherwise one tab is created with `active: false`.

### A5. A video call with a recording-consent dialog
- **Who:** Maya or Sam joining a call: "By clicking Join, you consent to the recording."
- **Wants:** to see that dialog and answer it, and nothing touched during the call.
- **v1.1.2 (reproduced):** 63 s after load the fallback hide matched `consent-modal` in the dialog's class and hid it,
  leaving the call blocked.
- **Must:** non-cookie consent dialogs are never touched (contract 1). While a live call runs in a tab, Cookie Jar holds
  page changes in that tab and deletions for its top-level site, as in A4. A camera, microphone, screen-capture or
  remote track counts, under the rules of A8. Cookie Jar also notices media inside open shadow roots, a Document
  Picture-in-Picture window, and a frame granted camera, microphone or display capture. A heartbeat notices when the
  signal stops, and the hold ends 60 s later. `content.js` may listen read-only in `about:blank` frames; the engine
  never runs there. A call drawn only to a canvas or with WebGL, or audio played only through WebAudio or a detached
  audio element (inferred), cannot be detected; E8 and the person's pause and snooze cover these.
- **Check:** e2e `legit-consent-ui`: recording, terms and e-sign dialogs. After the terminal state each dialog is
  displayed, and `elementFromPoint` at the centre of its button returns the button. E2e `live-session`: a fake camera
  stream plays and a known platform's banner appears; while it plays the engine does not act and a tracker-named cookie
  on the top site is kept. Variants: the video moved into a Document Picture-in-Picture window (no deletion for 2
  minutes), the video inside a shadow root, and the call inside a frame granted `camera`. Removing the stream or the
  frame ends the hold within the heartbeat plus 60 s.

### A6. Getting Cookie Jar out of the way before something important
- **Who:** Maya, ten minutes before an interview; Sam before an exam.
- **Wants:** one click that makes Cookie Jar stand down everywhere for a while, without remembering to turn it back on.
- **v1.1.2:** no such control; the global auto-reject switch made hiding worse (see G3).
- **Must:** Snooze offers 1 hour, 3 hours and "until tomorrow". It stands Cookie Jar down on every site in this Chrome
  profile, including engines still looking for a banner (E8), and ends by itself. The popup shows the end time, says
  in its status line that the snooze holds everywhere, and offers "Resume now".
- **Check:** unit `policy` (each length, active and expired, with an injected clock); unit `status-copy` (end time and
  "everywhere" wording); e2e `snooze`: snooze, then open two sites that each show a known platform's banner and set a
  tracker cookie. After the terminal state both banners are visible, and both cookies are still there after 10 s. A
  variant snoozes 5 s after load while the engine is still looking; the banner that appears at 10 s is not clicked.

### A7. Presenting or screen sharing
- **Who:** Dev, presenting slides in fullscreen or sharing a tab in a call.
- **Wants:** the shared page left exactly as it is.
- **Must:** Cookie Jar acts on what Chrome lets it see.
  - Chrome's own fullscreen window (the F11 key), and a screen, window or tab capture started in Chrome
    (`getDisplayMedia`), each stop page changes in every tab until 60 s after they end. Cookie deletion continues in
    the other tabs: cookies are not held browser-wide.
  - The status line says "Presenting or full screen: holding still in every tab". Its action, "Turn back on now",
    ignores the signal until it changes.
  - Fullscreen on a page element, pointer lock and a live call keep the A4 and A5 hold on their own tab.
  - Chrome does not tell extensions which tab is being shared, and cannot see a projector or a desktop app's screen
    share. The help text says to use Snooze (A6) for those.
- **Check:** e2e `live-session` (presenting cases): the browser window goes fullscreen, or a page captures a tab with
  `getDisplayMedia` under Chrome's fake-media flags; a second tab then loads a known platform's banner. The engine does
  not act in either tab until 60 s after the window leaves fullscreen or the capture stops, and a tracker-named cookie
  the second tab sets is still deleted within 10 s. Unit `status-copy`: `presenting` maps to its text and to "Turn
  back on now".

### A8. A page cannot shield trackers by faking a call
- **Who:** everyone. Any page or ad frame can play a stream from `canvas.captureStream()` or a WebAudio node without a
  permission prompt. A video in element fullscreen can also start a hold by accident.
- **Wants:** live-session holds only for real calls, shares and games, and only for that site.
- **v1.1.2 (from code; Chrome behaviour reproduced):** v1.1.2 has no live-session hold. The risk is in the planned
  hold: in a Chromium 149 probe, a 1x1 muted video fed by `canvas.captureStream()` played a `live` track with no user
  activation, and a WebAudio stream did the same.
- **Must:**
  - Only camera, microphone, screen-capture or remote (`RTCPeerConnection`) tracks count as live. Canvas-capture and
    WebAudio destination tracks never count.
  - The element must render at least 64x64 CSS pixels or be audible, and the tab must have sticky user activation.
  - A hold a page can trigger (live session, sign-in, automatic pause) covers only the tab's top-level site and cookies
    partitioned under it. Page changes still stop in every frame of that tab. A call SDK in a cross-site frame keeps
    its partitioned cookies; its unpartitioned cookies are not held.
  - Only the person's own pause and snooze also cover the sites framed in the tab (G4).
- **Check:** unit `live-detect`: canvas and WebAudio tracks are not live; a fake-camera track is. E2e `hostile-live`: a
  page plays a 1x1 canvas stream and embeds an `ads.test` frame. A tracking cookie on `ads.test`, set from another
  tab, is still deleted within 10 s, and no live hold is recorded. With A5's fake-camera call on the same page, the
  call's site is held and the engine stands down, but the `ads.test` cookie is still deleted.

---

## B. Signing in

### B1. "Sign in with Google" in a popup
- **Who:** Priya, signing in to a site through a provider popup.
- **Wants:** the popup completes and the site shows Priya as signed in.
- **v1.1.2 (from code):** Google's host was on the list; the site that opened the popup was not. Only tracker-named
  cookies could be deleted mid-flow (Facebook's sign-in cookies aside, B5); the bigger risk was page changes.
- **Must:** a popup is a window of type `popup`. It is judged by its first http(s) navigation, so a popup that opens
  `about:blank` first still counts, and its opener comes from `webNavigation.onCreatedNavigationTarget`. The popup's
  site gets a 2-minute hold at once. Evidence extends the hold to 15 minutes and adds the opener's site: a sign-in URL
  commit, a password or one-time-code field, an activated login submit, or user activation in the popup. No popup hold
  lasts more than 30 minutes (B12), and closing the popup does not end one early. New tabs (a link with
  `target=_blank`, Ctrl-click, middle-click, `window.open` without window features) get no hold unless their URL is a
  sign-in URL.
- **Check:** e2e `oauth-popup`: the page calls `window.open('', 'x', 'width=500,height=600')`, then sends the popup to
  the provider, which needs a tracker-named cookie at the end of the flow. The flow completes, the site shows Priya as
  signed in, the engine does not act in the popup, and the provider's cookie is still there when the popup closes. E2e
  `new-tab-links`: each kind of new tab opens an ordinary page on `b.test`; both sites stay active, the engine runs, and
  a tracker cookie on `b.test` is deleted within 10 s.

### B2. Signing in through a provider no list knows
- **Who:** Dev, at `login.acme.com` (an Okta custom domain), or any of the thousands of university and company login
  servers.
- **Wants:** the login to just work.
- **v1.1.2 (from code):** unlisted login pages got the full content scripts, including the fallback hide.
- **Must:** recognise sign-in from the URL itself: `response_type` with `client_id`, `code` with `state`, PKCE,
  `request_uri`, `SAMLRequest`/`SAMLResponse`/`SAMLart`, `wa=wsignin1.0`, CAS `ticket=ST-`, `openid.mode`,
  `oauth_token`, including inside return parameters such as `return_to`, `continue`, `dest`, `goto`, `next` and
  `RelayState`. A match in a committed top-frame navigation puts the login site on a 15-minute hold. The site that
  started the login is held when the tab comes back to it within 15 minutes (A to B to A). A match in a sub-frame
  stands down only that frame, and a match seen only before a navigation commits holds nothing (B12).
- **Check:** unit `auth-detect` against a corpus of real login URLs (GitHub `return_to`, Spotify `continue`, Reddit
  `dest`, Steam `goto`, Keycloak, ADFS, Shibboleth, CAS) and of ordinary URLs that must not match. E2e
  `oauth-redirect`: `a.test` sends the tab to `idp.test/authorize?response_type=code&client_id=x&state=y`, which
  needs a tracker-named cookie on the way back to `a.test/cb?code=z&state=y`. The login completes, and that cookie is
  still there 10 s after the return.

### B3. University sign-in (SAML)
- **Who:** Sam, going from Canvas to `idp.university.edu` and back through an auto-submitting form.
- **Wants:** to land in Canvas signed in.
- **Must:** a `SAMLRequest` in a committed URL, or a form that posts `SAMLResponse`, holds the identity provider's site.
  The auto-submitting form counts without a click because it carries the `SAMLResponse` field (B12). When the tab
  returns to Canvas (A to B to A), Canvas's site is held too.
  - A form that submits itself with `form.submit()` fires no `submit` event. So `content.js` reports such forms ahead
    (`AUTH_FORM`). Read-only, from one scan at `DOMContentLoaded` and from capture-phase `submit` and `formdata`
    listeners (`formdata` fires for `form.submit()` too), it reports any form with an input named `SAMLResponse`,
    `SAMLRequest`, `wresult` or `id_token`, or `code` together with `state`. No long-lived observer is needed (D3).
  - The report carries field names and the site of the form's action URL only, never values.
  - The tab's next top-frame `form_submit` commit that lands on that action site counts as sign-in evidence. The hold
    covers only the site the person lands on, under B12's rules.
- **Check:** e2e `saml-post`: `sp.test` redirects to `idp.test` with `SAMLRequest`, and `idp.test` posts `SAMLResponse`
  back to `sp.test` from a form that submits itself with `form.submit()`. The IdP needs a tracker-named cookie during
  the flow. The person lands signed in, that cookie is still there 10 s after landing, and `sp.test` is held. Unit
  `login-signals`: a form with a `SAMLResponse` input is reported with its field names and action site, and no field
  value appears in the message.

### B4. Company sign-in through Microsoft Entra ID
- **Who:** Dev, signing in to Teams and SharePoint.
- **Wants:** no sign-in loops.
- **v1.1.2 (from code):** several Microsoft login hosts were missing (`login.microsoft.com`, `*.b2clogin.com`,
  `*.ciamlogin.com`, government clouds).
- **Must:** the generated provider list covers them, and structure covers whatever the list still misses. A bigger
  list must not quietly exempt big sites' cookies, so list-based cookie protection has three tiers:
  - a generated host entry never exempts its parent domain's cookies;
  - host+path entries (such as `github.com/login`) protect pages only and never exempt cookies;
  - entries carried over from 1.1.2 keep their parent-domain reach, so nothing protected today stops being protected.
- **Check:** unit `auth-hosts`: the generated list contains `login.microsoft.com`, `*.b2clogin.com`, `*.ciamlogin.com`
  and the government-cloud login hosts. Unit `auth-detect`: the same sign-in URLs are still caught by structure when
  those hosts are removed from the list. Unit `auth-hosts` also checks the tiers: a cookie on the parent domain of a
  generated host entry is not exempted; no host+path entry exempts any cookie; a carried-over entry still exempts
  cookies on its parent domains (for example `.google.com`).

### B5. Staying signed in to Facebook
- **Who:** Priya, using Facebook and "Continue with Facebook".
- **Wants:** to stay signed in.
- **v1.1.2 (reproduced deletion; logout inferred):** `c_user`, `xs`, `datr` and `sb` were in the tracking list and were
  deleted within seconds, everywhere in the profile.
- **Must:** classify `c_user` and `xs` as sign-in cookies and `sb` as a security cookie (Meta's cookie policy describes
  `sb`). `datr` is classed as a security cookie too, on the Open Cookie Database's description (inferred). `fr`, `_fbp`
  and `_fbc` stay tracking. The floor keeps all four whatever the settings say (B11), and sign-in holds cover the login
  flow itself (B1, B6). When a site's own login cookie has a tracker name, "Something broken?" and Report lead to a
  keep rule for that name, as in D9.
- **Check:** unit `cookie-classifier` (Facebook names); unit `cookie-rules` (the floor keeps `c_user`, `xs`, `datr` and
  `sb` under every pref combination); e2e `password-login` with Facebook's names: after the login, and once the hold is
  cleared with "Not signing in? Turn back on here", `c_user`, `xs`, `datr` and `sb` are still there 60 s later and `fr`
  is gone.

### B6. Logins that live on the product's own host
- **Who:** Maya, signing in to GitHub or LinkedIn, or approving an app on `github.com/login/oauth/authorize`.
- **Wants:** the login and the consent screen to work.
- **Must:** path rules from the generated list (for example `github.com/login/oauth/`) plus the structural signals. A
  password form submitted with user activation (a click or Enter) holds the site for 15 minutes; a submit from a script
  does not count (B12). Password and one-time-code fields inside open shadow roots count too; Cookie Jar finds them
  through composed events and `composedPath()`.
- **Check:** unit `auth-detect` (GitHub `/login?return_to=/login/oauth/authorize?...`). E2e `password-login`: the site
  needs a tracker-named cookie on the page after login; it is still there 10 s after landing. E2e `login-signals`: a
  login form inside an open shadow root, submitted by a click and by Enter, holds the site; the same form submitted by
  a script's `requestSubmit()` without a click does not.

### B7. A sign-in bounce the extension cannot see
- **Who:** Dev, already signed in to the company provider; opening an app bounces through it in a few invisible
  redirects.
- **Wants:** to arrive signed in.
- **v1.1.2 (reproduced; breakage inferred):** deletions landed 0 to 3 s after a cookie was set, in the middle of
  redirect chains. In 8 of 8 runs the next hop still carried the cookie; breakage across several hops is inferred.
- **Must:** deletions wait 5 s and are re-checked against holds before they run. While a tab has a top-level navigation
  in flight, deletions for that tab's current site and its target site wait longer (up to 30 s). Other tabs keep the
  5 s wait.
- **Check:** unit `deletion-queue`: a hold created inside the grace window cancels the deletion, and a navigation in one
  tab does not delay deletions for other tabs' sites. E2e `silent-bounce`: an app bounces through `idp.test` in three
  redirects that carry no sign-in parameters, and the landing page needs a tracker-named cookie set during the bounce.
  The person lands signed in. At least 10 s after landing, floor names are kept and tracker names are deleted.

### B8. Government sign-in
- **Who:** Leo, filing taxes through Login.gov or ID.me.
- **Wants:** the sign-in to work the first time.
- **Must:** listed in the generated provider list, and caught by structure anyway (both use OpenID Connect).
- **Check:** unit `auth-hosts` (the list contains `secure.login.gov` and `api.id.me`); unit `auth-detect`:
  `https://secure.login.gov/openid_connect/authorize?...` and `https://api.id.me/oauth/authorize?...` match by structure
  with both hosts removed from the list.

### B9. Passkeys, magic links and one-time codes
- **Who:** Priya, signing in without a password.
- **Wants:** it to work.
- **v1.1.2 (from code):** unknown first-party cookie names are kept (classified as session), so these flows survive.
- **Must:** keep that fallback. A form with a `one-time-code` or `webauthn` field, submitted with user activation,
  counts as a login (as B6).
- **Check:** unit `cookie-classifier` (unknown names are kept); unit `login-signals`: an activated submit of a form with
  an `autocomplete="one-time-code"` or `webauthn` field counts as a login, and the same submit from a script does not.

### B10. A login loop caused by a deleted cookie
- **Who:** Leo, on a site that bounces between two addresses because a cookie it needs keeps disappearing.
- **Wants:** the loop to stop.
- **v1.1.2 (from code; Chrome behaviour reproduced):** no loop detection. A server-side redirect loop never commits:
  Chrome shows its "redirected you too many times" page and reports only `onErrorOccurred` with
  `net::ERR_TOO_MANY_REDIRECTS`. A script bounce between two sites made 6 commits in 1.3 s, each as `link` with
  `client_redirect`, with no user action.
- **Must:** Cookie Jar pauses a site for a loop only on evidence that its own deletion caused it:
  `net::ERR_TOO_MANY_REDIRECTS` in the top frame within 2 minutes of Cookie Jar deleting a cookie for that URL's site,
  or a real cycle across 2 or 3 sites, repeated at least 3 times within 2 minutes, in which a site keeps setting again
  a cookie Cookie Jar deleted. A page committing itself again on one site never counts. Chains that carry sign-in or
  payment signals never count. Only the site whose cookie was deleted is paused, within its budget (F6). The popup
  says so and offers "Clear this site's cookies and reload (signs you out)".
- **Check:** unit `breakage`: `ERR_TOO_MANY_REDIRECTS` after deleting a cookie on A pauses A and nothing else; six
  script bounces between A and B after a `_ga` deletion pause nothing; five same-URL script reloads pause nothing; SSO
  and 3-D Secure chains never trip. E2e `redirect-loop-302`: a server 302-loops between two hosts when a tracker-named
  cookie set at login is missing; after Cookie Jar deletes it, a pause is recorded and the next attempt loads signed
  in. E2e `slow-loop`: a page sends the tab to its login on another site whenever a polled tracker-named cookie
  disappears; the site is paused within 2 minutes. E2e `hostile-bounce`: a page drives its tab through `victim.test`
  from a popup of its own, paced to Cookie Jar's deletions there. That can pause `victim.test` alone, with the
  standard automatic pause, and `hostile.test` is never paused: an accepted limit (spec 5.8).

### B11. Advanced settings must not sign people out everywhere
- **Who:** Priya, exploring the Advanced mode toggles.
- **Wants:** control over trackers without losing every login.
- **v1.1.2 (reproduced):** in Advanced mode, turning off "Session" deleted every unrecognised first-party cookie
  (logins, carts, bot-protection), and turning off "Auth" deleted the names the classifier knows as sign-in cookies,
  such as `PHPSESSID`, `JSESSIONID` and Google's `SID` family. "Block persistent cookies" deleted sign-in cookies too.
- **Must:** automatic deletion never removes necessary, session or sign-in cookies, whatever the mode, toggles, name
  patterns (typed or imported), per-site rules, imports or age rule say. These rows show as "Always kept". An exact
  cookie name may override this only after a confirmation that names the cookie. Adding or importing a pattern first
  shows what it would delete.
- **Check:** unit `cookie-rules`: the floor holds for every pref combination, for the age rule, for per-site block rules
  and for the patterns `*`, `*session*`, `*token*`, `*sid*` and `*_id`; `PHPSESSID`, `sessionid`, `XSRF-TOKEN`, `SID`
  and `session_id` are kept in each case. E2e `custom-pattern-preview`: adding `*session*` lists the cookies it would
  delete and writes nothing until confirmed; importing a file with the same pattern behaves the same way.

### B12. A page cannot put other sites on a sign-in hold
- **Who:** everyone. Any page or ad frame can fake the sign-in shapes Cookie Jar trusts, to protect its own trackers or
  a partner's.
- **Wants:** holds only for real sign-ins, and short ones.
- **v1.1.2 (from code; Chrome behaviour reproduced):** v1.1.2 has no sign-in holds. The risk is in the planned holds:
  in a Chromium 149 probe, `onBeforeNavigate` fired for navigations that never committed, a scripted `requestSubmit()`
  gave `isTrusted: true` without user activation, and a scripted POST answered with a 302 committed as `form_submit`
  with `server_redirect`.
- **Must:**
  - A hold starts only after a committed navigation in the top frame or in a popup. `onBeforeNavigate` alone never
    starts one. A signal in a sub-frame stands down only that frame.
  - The site that started a sign-in is held only when the tab comes back to it within 15 minutes (A to B to A).
  - A form submit counts only with user activation or a sign-in field (`SAMLResponse`, `wresult`, `code` with `state`,
    `id_token`). A form that submits itself with `form.submit()` counts through `AUTH_FORM` (B3), and holds only the
    site the tab lands on.
  - Popups follow B1: 2 minutes without evidence, 15 minutes with it, never more than 30 minutes.
  - One signal holds at most 2 sites, and each tab has a hold budget. A hold that keeps renewing itself ends after 60
    minutes at most.
  - A hold covers only the tab's top-level site and cookies partitioned under it (A8).
- **Check:** unit `auth-holds`: each hostile shape gives no hold or a bounded one. E2e `hostile-signin`: a page with
  hidden iframes that load sign-in URLs on `ads.test` and `social.test`, a scripted POST that 302s to `tracker.test`, a
  `window.open` to a "provider" that answers 204, and a popup left open past the 30-minute cap (the harness moves the
  clock forward). A tracking cookie on each of those sites, set from another tab, is deleted within 10 s (for the
  popup, once the cap has passed), and the opener is not held. `oauth-redirect`, `saml-post` and `oauth-popup` still
  hold their sites.

### B13. Signing in never stops Cookie Jar deleting a site's trackers
- **Who:** everyone who signs in anywhere. Analytics scripts write `_ga` again within seconds of each deletion, so
  during a login it looks newly created. A hostile site can also time its trackers to land inside a login.
- **Wants:** sign-in protection that lasts while they sign in and then ends, and no lasting record of where they log
  in.
- **v1.1.2 (reproduced):** on HackerRank's login page only the three `_ga*` cookies were deleted, 11 times in 15 s,
  because the page's analytics script kept writing them again. The real session cookies (`_hrank_session`,
  `jwt_access_token`) are HttpOnly and were kept.
- **Must:** a sign-in changes deletion only through holds (B1, B2, B6, B12), and holds end. Once a hold ends, the
  site's cookies follow the normal rules again: tracker names are deleted, and the floor keeps sign-in and session
  cookies (B11). Cookie Jar keeps no per-site list of cookie names from sign-ins: any page could add to such a list,
  and it would survive clearing cookies.
- **Check:** e2e `password-login`: the page writes `_ga` again every 2 s during the login. The HttpOnly session cookie
  is kept; once the hold is cleared, `_ga` is deleted within 10 s; and storage holds no list of cookie names for the
  site. E2e `hostile-login`: a page fakes a login (a password form submitted with a click) and sets 8 tracker-named
  cookies during it. After the hold ends all 8 are deleted, and they are deleted again after the person clears the
  site's cookies and the page sets them anew.

---

## C. Paying and waiting

### C1. Checkout with a 3-D Secure bank check
- **Who:** Priya, paying online; the bank's challenge opens in an iframe.
- **Wants:** the payment to go through.
- **v1.1.2 (from code):** content scripts ran in every frame, payment frames included. No payment cookie was deleted
  (reproduced for Stripe and PayPal session names).
- **Must:** the engine stays out of sub-frames unless a consent platform's frame rule matches; payment cookie names are
  never deleted.
- **Check:** e2e `preview-frames`, 3-D Secure case: a cross-site challenge frame from `https://acs.bank.test` inside the
  checkout, holding a `#gdpr-notice` and a "Decline" button. The engine in the frame is told `enabled: false`; after
  the top frame's terminal state nothing in the frame is hidden or clicked, and its form submits. Unit `cookie-rules`
  must-keep list (Stripe, PayPal, Adyen, Braintree names).

### C2. Paying through a PayPal popup
- **Who:** Priya, at a shop that opens PayPal in a popup.
- **Wants:** the popup to complete and return to the shop.
- **Must:** the popup rule of B1. PayPal's popup opens `about:blank` first and is judged by its first http(s) page.
  Checkout URLs carry no sign-in parameters, so the hold depends on evidence in the popup, such as the person's click.
  Payment cookie names are kept anyway (C1), so the remaining risk is low.
- **Check:** e2e `paypal-popup`: the shop opens `about:blank` in a popup window, then sends it to
  `https://pay.test/checkoutnow?token=EC-1`, where the person clicks "Pay". The popup's site and the shop are held, the
  engine does not act in the popup, and the shop shows the order.

### C3. Ticket queues and bot checks
- **Who:** Leo, in a Queue-it line for concert tickets or passing a Cloudflare check.
- **Wants:** to keep the place in line and not loop through challenges.
- **v1.1.2 (reproduced):** none of these cookies were deleted.
- **Must:** stay that way.
- **Check:** unit `cookie-rules` must-keep list (Queue-it, Cloudflare, Akamai, HUMAN, DataDome, Imperva, load-balancer
  and signed-CDN names): every name is kept under every pref combination, the age rule and any name pattern.

---

## D. Working in web apps

### D1. Writing in a rich-text editor inside an iframe
- **Who:** Priya, writing a blog post in a classic CMS editor (`contenteditable` or `designMode` iframe).
- **Wants:** the saved post to contain only what was written.
- **v1.1.2 (reproduced on fixtures):** hide styles were written into the editor document and would be saved with the post.
- **Must:** the engine never runs in `about:blank` frames: its content script keeps `match_about_blank: false`. The
  read-only `content.js` may run there, for live signals (A5). Nothing writes into editable documents.
- **Check:** e2e `editor-iframe`: a `designMode` iframe and a `contenteditable` iframe, each holding the words "cookie
  banner" and an element with class `cookie-notice`. After the top frame's terminal state, each editor's HTML is
  unchanged and contains no `<style>` element.

### D2. A full-screen app after a banner was rejected
- **Who:** Maya, in a web IDE or whiteboard that locks page scrolling on purpose, on a site that also shows a consent
  banner.
- **Wants:** the app to stay in place.
- **v1.1.2 (reproduced on fixtures):** after any engine success, Cookie Jar forced `overflow: auto !important` on
  `html` and `body`, and one scroll gesture moved the app 600 px into empty space.
- **Must:**
  - Cookie Jar never unlocks scrolling and never writes the site's own styles. It only adds or removes the engine's own
    style elements and lets the engine click. It cannot tell a consent platform's lock from an app's own lock set after
    the page loaded, and web IDEs and whiteboards set exactly that kind of lock.
  - After a hide-only action (the engine hid the banner with its own styles), Cookie Jar checks the top page. If it is
    scroll-locked now, was scrollable at `DOMContentLoaded`, and no visible modal remains, Cookie Jar removes the
    engine's styles so the banner returns for the person to answer, and turns banner handling off for the site. This
    follows the rules for a covered page (E6), with its own reason (`auto-page-locked`): "Banner handling off here:
    page could not scroll".
  - The cost: on an app that locks itself and also has a hide-only consent rule, the banner shows instead of being
    hidden. Contract 3 accepts that: when unsure, step back.
- **Check:** e2e `fullscreen-app-cmp`: a web IDE locks scrolling at load and shows a known platform's banner; after the
  terminal state the page is still locked, and a scroll gesture leaves `scrollY` at 0. E2e `cmp-cosmetic-lock`: a
  hide-only rule hides the banner and leaves the page locked; the engine's styles are removed, the banner is visible,
  and the popup gives the reason. Fixtures `scroll-lock-after-mount` (the app locks scrolling by script after mount,
  before the banner) and `paywall-after-reject` (a paywall modal locks scrolling after the reject) both stay locked.

### D3. A heavy app that changes all the time
- **Who:** Dev, in a large spreadsheet, editor or video grid.
- **Wants:** no lag.
- **v1.1.2 (reproduced on fixtures):** the fallback hide re-ran 129 selector queries on every DOM change: frame rate fell
  from 63 to 17 fps on a 20,000-element page. On a busy 6,100-element replay of HackerRank's page, v1.1.2 added 14 long
  tasks (867 ms) in the first 10 s, most likely from the engine's detection (inferred).
- **Must:** no long-lived observers in pages. Content-script work is event-driven and bounded.
- **Check:** e2e `perf-budget`: on the heavy fixture, script time from navigation start until the terminal state stays
  within 10% of the same span without the extension.

### D4. Keeping a support chat going
- **Who:** Leo, chatting with a shop's support through Intercom.
- **Wants:** the conversation to still be there after the next page load.
- **v1.1.2 (from code):** `intercom-session-*`, `intercom-id-*` and `intercom-device-id-*` were deleted as tracking.
- **Must:** classify Intercom messenger cookies as functional, which is kept by default (D5).
- **Check:** unit `cookie-classifier`: `intercom-session-abc`, `intercom-id-abc` and `intercom-device-id-abc` are
  functional and kept under default settings.

### D5. Language, theme and currency stick
- **Who:** Priya, choosing a language, dark mode or a currency on a site.
- **Wants:** the choice remembered.
- **v1.1.2 (reproduced):** functional cookies (`lang`, `locale`, `theme`, `currency`, `timezone`) were deleted by
  default, although the README says they are allowed. Observed live on LinkedIn and Discord. The "Block persistent
  cookies" age rule deleted them too, whatever their category.
- **Must:** functional cookies are kept by default in both modes; a separate setting can turn that off. The age rule
  never deletes functional or floor cookies, and a per-site allow wins over it. The full page's description of the
  age rule ("regardless of its category") is corrected.
- **Check:** unit `cookie-rules`: defaults keep functional and delete tracking, advertising and analytics; under a
  30-day age rule, `lang` with a one-year expiry is kept; a per-site allow beats the age rule; a one-year `_ga` is still
  deleted by the age rule when optional cookies are allowed.

### D6. Forms where consent is the point
- **Who:** Sam, signing a research-consent form, or anyone submitting a form with a required "GDPR agreement" box,
  or e-signing a document.
- **Wants:** to see the checkbox and submit the form.
- **v1.1.2 (reproduced):** on wpforms.com with the site paused, the required GDPR checkbox was hidden and the form could not
  be submitted, with no visible error.
- **Must:** contract 1: no generic hiding, so these are never touched.
- **Check:** e2e `legit-consent-ui`: a form with a required GDPR checkbox, an e-sign consent panel and a
  privacy-settings panel. After the terminal state, with default settings and again with the site paused, each is
  displayed, the checkbox can be ticked, and the form submits.

### D7. Building a site on your own computer
- **Who:** Kai, building a site on `localhost:3000`; Maya, running a take-home task locally. Also router and NAS admin
  pages on the home network.
- **Wants:** their own banner and analytics behave exactly as their visitors will see them.
- **v1.1.2 (reproduced):** on a page served from `localhost`, the engine clicked react-cookie-consent's decline button
  (`#rcc-decline-button`) 5.26 s after load. A `_fbc` cookie on `b.localhost` was deleted.
- **Must:**
  - A local site stands down by default. Options has a switch, "Run on local development sites", off by default. The
    status line says "Local site: Cookie Jar stays out of the way".
  - Local means: `localhost` and `*.localhost`; loopback (`127.0.0.0/8`, `[::1]`); private IPv4 (`10.0.0.0/8`,
    `172.16.0.0/12`, `192.168.0.0/16`); link-local (`169.254.0.0/16`, `fe80::/10`); IPv6 unique local addresses
    (`fc00::/7`); single-label hostnames; and `*.local`. `.test`, `.example` and other names are not local sites; the
    test harness uses `.test`.
  - No automatic pause is ever recorded for a local site, even with the switch on: developers reload constantly.
  - Reports from local sites are allowed. They leave the site name out unless the person ticks it (F7).
- **Check:** unit `site`: a table of local and public hosts (`localhost:3000`, `app.localhost`, `127.0.0.1`, `[::1]`,
  `10.0.0.5`, `172.16.0.1`, `192.168.1.1`, `169.254.1.1`, `[fe80::1]`, `[fd00::1]`, `nas` and `nas.local` are local;
  `site.test`, `shop.example` and `example.com` are not). Unit `policy`: a local site stands down unless the switch is
  on. Unit `breakage`: with the switch on, three reloads of a `localhost` page after the engine acted record no pause.
  E2e `localhost-cmp`: a react-cookie-consent fixture on `localhost` keeps its banner and its `_ga` cookie for 30 s;
  with the switch on, the banner is rejected.

### D8. A/B tests do not flip between pages
- **Who:** shoppers and readers on sites that run experiments keyed on analytics IDs.
- **Wants:** layout, prices and features stay the same from page to page within one visit.
- **v1.1.2 (from code; impact inferred):** first-party analytics IDs such as `_ga` are deleted within seconds and the
  page writes new ones, so the ID can change on every page. Amplitude documents that a changed device ID can move a
  person to a different variant.
- **Must:** owner decision Q4 chose Option B. The two options were:
  - **Option A, real time (today's behaviour):** every analytics ID is deleted about 5 s after it is set (B7). The
    experiment ID can change on every page.
  - **Option B, visit-scoped (chosen):** first-party analytics IDs stay while any tab is on that site.
    They are deleted after the last tab leaves the site or after 24 hours of continuous presence, whichever comes
    first, and by a sweep at service-worker start for sites with no open tab. Advertising and tracking cookies, and
    third-party analytics, are still deleted about 5 s after they are set. This changes the store listing's "in real
    time", "Real-time blocking" and "removed immediately" claims and the README's "Real-time blocking", which must be
    reworded first.
- **Check:** for Option B, unit `deletion-queue`: a first-party `_ga` written again while a tab is on the site is not
  deleted; it is deleted when the last tab leaves, after 24 hours with a tab always open (injected clock), and by the
  start-up sweep; a third-party `_ga` and a first-party `_fbp` are still deleted within 10 s. E2e `ab-stable`: a
  fixture that picks a variant from `_ga` shows the same variant on 5 pages in a row, and `_ga` is gone 10 s after the
  last tab leaves. Under Option A this story is not met.

### D9. Cookies that look like trackers but do a job
- **Who:** Leo, filling in an anonymous Microsoft Form; anyone on a site that tests cookie support with a cookie
  literally named `test_cookie`.
- **Wants:** the form submits, and the site does not say cookies are disabled.
- **v1.1.2 (from code; impact inferred):** the classifier treats `test_cookie` as advertising and `MUID`, `MC1` and
  `MUIDB` as tracking, on every domain.
- **Must:** keep `test_cookie` unless its domain is `doubleclick.net`. Keep `MUID`, `MC1` and `MUIDB` on `office.com`
  and `cloud.microsoft` until a manual check of an anonymous Microsoft Form shows that deleting them does no harm.
  Breakage reports about a site's own cookies are fixed with keep rules like these (B5).
- **Check:** unit `cookie-classifier`: a table mapping (name, domain) to a decision, including `test_cookie` on
  `shop.test` (kept) and on `doubleclick.net` (deleted), and `MUID` on `forms.office.com` (kept) and on `bing.com`
  (deleted). E2e `cookie-check-login`: a page sets `test_cookie` and checks for it 10 s later before it allows a POST;
  the POST succeeds. Release checklist: the manual Microsoft Forms check, with its result recorded.

---

## E. Everyday browsing with consent banners

### E1. A banner from a known consent platform
- **Who:** Priya, on a news site using OneTrust, Cookiebot, Didomi or one of the other platforms the engine knows.
- **Wants:** "Reject all" clicked, the banner gone, the page usable.
- **Must:** the engine rejects through the platform's rule; the page scrolls and can be clicked afterwards. Cookie Jar
  finds the top frame by `parentFrameId` -1, sends its work to that exact document (`documentId`), and ignores a
  prerendered page until it is shown.
- **Check:** e2e `cmp-known`: after the terminal state, the reject happened, the banner is gone, the page scrolls, and
  clicks reach the page. E2e `prerender-cmp`: a page prerenders a second page with the same platform's banner; nothing
  is clicked before the second page is shown, and after that its banner is rejected once.

### E2. A banner nobody recognises
- **Who:** Priya, on a small site with a home-made banner.
- **Wants:** the site to work. Rejecting the banner would be nice, but not at the cost of breaking pages.
- **v1.1.2 (from code):** a generic hide ran after the engine gave up, which is what broke A1, A5 and D6.
- **Must:** leave the banner visible. The person can click it. Tracking cookies are still deleted by name as usual.
  Owner decision Q1: this is part of approach B, and the store listing drops "hides it instead".
- **Check:** e2e `unknown-banner`: wait for `nothingDetected`, then assert the banner is displayed and clickable and
  nothing on the page is hidden; a tracking cookie the page set is deleted within 10 s.

### E3. A consent platform inside an iframe
- **Who:** Priya, on a site whose Sourcepoint dialog lives in an iframe.
- **Wants:** it rejected and the top page released.
- **v1.1.2 (from code):** scroll unlock ran in the iframe that sent the message, not in the locked top page.
- **Must:** the engine runs in that frame because its URL matches the platform's frame rule. Cookie Jar never unlocks
  scrolling (D2). The checks after a banner action (D2, E6) look at the top page, wherever the platform lived.
- **Check:** e2e `cmp-iframe`: a Sourcepoint-style frame, whose URL matches the platform's frame rule, over a top page
  with scrolling locked, plus an unrelated cross-site frame. After the terminal state the reject happened in the
  platform's frame, the top page scrolls once the platform's own script releases its lock, `html` and `body` carry no
  style written by Cookie Jar, and the unrelated frame's engine was told `enabled: false`.

### E4. A banner that reloads the page after "Reject"
- **Who:** Leo, on a site whose consent platform reloads the page after a choice, and keeps showing the banner.
- **Wants:** the page to stop reloading.
- **Must:** the same platform handled three times on the same site within 60 s turns banner handling off for that site
  for 7 days (cookie handling continues), and the popup says why.
- **Check:** unit `breakage` (banner loop); e2e `cmp-reload-loop`: the platform calls `location.reload()` after each
  reject and shows its banner again. After the third time the engine stops acting on the site, the page stops reloading,
  the popup gives the reason, and a tracking cookie set afterwards is still deleted within 10 s.

### E5. Content that needs consent to show
- **Who:** Sam, on a page whose lecture video only plays after accepting cookies.
- **Wants:** to choose to accept on this site.
- **v1.1.2 (from code):** consent-state cookies are classed as necessary and kept, so after a reject the platform
  remembers the choice for as long as its cookie lasts (a year for OneTrust's `OptanonConsent` in the audit), and the
  banner does not come back. Pausing the site does not change that.
- **Must:** never hide the site's own "manage cookies" or "privacy settings" buttons. When Cookie Jar answered a banner
  on a site, the popup says so and offers "Choose again on this site". Only when the person clicks it does Cookie Jar
  delete that site's consent-state cookies, turn banner handling off for the site, and offer a reload, so the person
  can accept. It resets cookies only, never `localStorage`. If the banner does not come back, the status line points
  to the site's own cookie-settings link. The person's choice to handle banners on that site syncs like a pause (H9),
  under `bannersOffSites`. When Cookie Jar turns banner handling off by itself (E4, E6), the record stays on the
  device.
- **Check:** e2e `legit-consent-ui` includes a floating "manage cookies" button that stays visible. E2e `undo-reject`:
  Cookie Jar rejects a known platform's banner and the video stays blocked. After "Choose again on this site" and the
  reload, the banner is shown and not clicked, accepting plays the video, and the choice still holds on the next load.
  A variant whose platform keeps its choice in `localStorage`: after the reload no banner returns, `localStorage` is
  unchanged, and the status line points to the site's cookie-settings link.

### E6. A banner action that leaves the page covered
- **Who:** Leo, on a site where the engine's hide-only rule removed the banner but left its dark backdrop.
- **Wants:** a usable page.
- **v1.1.2 (from code, engine 18.14.0):** when it finds no working reject shortcut, the `trustarc-top` rule hides
  `.truste_popframe`, `.truste_overlay`, `.truste_box_overlay` and the banner container through
  `style#autoconsent-css-rules`, opens the settings, and removes that style element 10 s later. It runs only in the top
  frame; 18.14.0 has no TrustArc frame rule.
- **Must:** when the banner is found, Cookie Jar records what is on top across the viewport. After the engine finishes,
  it checks the page once `document.readyState` is `complete` and nothing is marked `aria-busy`, with two samples at
  least 3 s apart. The page counts as covered only if a layer meets all of these in both samples:
  - it was already there when the banner was found, and still covers most of the viewport after the action;
  - it is fixed or sticky;
  - it has no text and no controls;
  - it is not a dialog or `aria-modal`.

  A layer that appears after the action never counts: a site's late paywall, newsletter or app modal. The check looks
  inside open shadow roots and ignores `img`, `svg`, `picture`, `embed` and `object`. If the page is covered, Cookie
  Jar removes the engine's injected styles, so the banner returns for the person to answer, turns banner handling off
  for the site for 7 days, and says so. Removing the engine's styles is never held back by a cool-down (F5). Known
  limit: a site's own textless backdrop that is already there when the banner is found can still trip the check. The
  cost is that the banner returns and banner handling is off on that site.
- **Check:** e2e `cmp-leftover-overlay`: a hide-only rule removes the banner and leaves its backdrop; within 10 s of the
  terminal state clicks reach the page, no `style#autoconsent-*` is left, and the popup gives the reason. Unit
  `page-check`: covered for a backdrop left behind, also inside a shadow root; not covered for a full-viewport app root
  that was there before the banner, a textless `aria-modal` layer that was there before the banner, a layer that shows
  a few words such as "Loading", the site's own textless backdrop shown just after the reject, an app or newsletter
  modal that opens 5 s after the action, and a full-viewport hero image.

### E7. A page whose root carries a cookie-ish class
- **Who:** anyone, on a site that marks state with classes like `show-cookie-banner`, `gdpr-on` or
  `with-cookie-banner` on `html`, `body` or the app root. Real sites do this.
- **Wants:** the page to render.
- **Must:** covered by contract 1.
- **Check:** e2e `hackerrank-like` plus a `root-classes` fixture with each real class name found in the audit, on
  `html`, `body` and the app root. After the terminal state every page is displayed and its screenshot is not a single
  colour.

### E8. Cookie Jar decides when it acts, not when the page loaded
- **Who:** Maya, who pauses mid-interview while the engine is still looking for a banner (it can keep looking for
  minutes). Anyone typing into a form or editor when a consent platform that reloads the page after "Reject" appears
  late.
- **Wants:** once they pause, snooze, start signing in or start typing, Cookie Jar does not click, hide or reload
  anything on that page.
- **v1.1.2 (from code):** Cookie Jar told the engine to opt out at start (`autoAction: 'optOut'`). The engine keeps its
  settings from start, reads them when it finds a banner, and has no message that stops it. So a pause or hold set
  after the page loaded never stopped a later click. Cookie Script and Usercentrics document an option that reloads the
  page after the person's choice.
- **Must:** the engine runs in detect-only mode (`autoAction: null`). When it reports a banner, Cookie Jar sends the
  opt-out to that frame only if, at that moment, policy for the tab and frame is active and `content.js` has seen no
  trusted text input on the page since load. `content.js` knows this from a read-only listener on `input`, `textarea`
  and `contenteditable`, and never reads values. Cookie Jar refuses `eval` requests from frames that are standing down.
  In every other case it leaves the banner and the status line says why, for example "Banner left alone: you were
  typing". The note names the reason (typing, paused, snoozed or holding), so a banner is never left unexplained.
- **Check:** unit `engine-wiring`: `initResp` has `autoAction: null`; `optOut` is sent only when policy is active and no
  input was seen; the config's keys equal the engine's `Config` type keys. E2e `pause-mid-detection` (A2). E2e
  `hold-after-init`: a sign-in hold starts 5 s after load and a banner appears at 10 s; it is not clicked, and a snooze
  variant gives the same result. E2e `late-cmp-form`: a platform that reloads on reject appears 8 s after load while
  Playwright types into a form; the text is still there and the page did not reload.

---

## F. When something breaks anyway

### F1. "Something broken?"
- **Who:** Priya or Maya, on a page that is not working.
- **Wants:** to rule Cookie Jar out in one step, then carry on.
- **v1.1.2 (from code):** an icon-only pause button that made things worse. The only report path was a contact form on
  the full page: nothing in the popup, and no diagnostics.
- **Must:** the popup's status line offers "Something broken?". It pauses Cookie Jar on the site live (as A2), then offers
  "Reload page" and "Report this site". Nothing reloads by itself.
- **Check:** e2e `popup-broken-flow` (popup driven by Playwright): the pause is stored for the site, the page did not
  reload, and "Report this site" opens the preview sheet (F3) without any network request.

### F2. Reloading again and again
- **Who:** Leo, reloading a page that will not work, unaware of Cookie Jar.
- **Wants:** the page to work on the next try.
- **v1.1.2 (from code; Chrome behaviour reproduced):** no reload detection. A reload started by a script
  (`location.reload()`, `history.go(0)`, a meta refresh) commits as `link` with `client_redirect`, not as `reload`.
- **Must:** three reloads of the same page within 20 s, when Cookie Jar acted on that page in the last 2 minutes, pause
  Cookie Jar on the site for 7 days (F6 says how the pause ends). "Acted" means the engine changed the page, or Cookie
  Jar deleted a cookie of the top site that is not analytics or advertising; analytics cookies are deleted on almost
  every load, so they do not count. Tracking deletions do count, because real collisions lived in that category:
  Facebook's `c_user` and `xs` were there in 1.1.2. Only `reload` commits count, not back/forward or restored pages,
  and retries of a page that never finished loading are ignored. The next reload loads without Cookie Jar. The toolbar
  icon shows a mark on that tab until the tab moves to another document, and the popup explains what happened; in
  split view it names both panes.
- **Check:** unit `breakage` (threshold, window, the "acted" condition, transition types and qualifiers). E2e
  `rapid-reloads`: after the engine rejected a banner, `page.reload()` three times within 20 s pauses the site and the
  fourth load runs without Cookie Jar. When only `_ga` deletions happened, three reloads give no pause. A `pushState`
  navigation keeps the mark, and a new document clears it.

### F3. Reporting without giving away browsing
- **Who:** Priya, willing to report a broken site.
- **Wants:** a quick report that shares only what is needed.
- **Must:** "Report this site" opens a preview sheet inside Cookie Jar with the exact text: the site (registrable domain
  only, no path or query), the extension version, the settings mode, and what Cookie Jar did on that tab (engine
  platform and action, deletions as rule ids with counts, and any automatic pause). Diagnostics sit in a code block.
  Cookie names appear only if the person ticks "include cookie names"; each is then cut to 40 characters and listed
  last. Values never appear. The site appears only while its box stays ticked (F7). From the sheet the person picks
  "Open on GitHub (public)", "Send privately" or "Copy". Nothing reaches github.com before "Open on GitHub", and the
  person can still edit the issue there before submitting. Nothing is sent by Cookie Jar itself. The link is at most
  6,000 characters, truncated with a note. Owner decision Q2 kept all three routes.
- **Check:** unit `report-url`: no path or query, no cookie values, length cap and truncation; crafted names such as
  `_ga_www.evil.example` and `ajs_GH-1` appear only inside the code block, where GitHub does not turn them into links.
  E2e `popup-broken-flow`: no request reaches github.com before "Open on GitHub" is clicked.

### F4. Seeing and undoing every pause
- **Who:** Priya, wondering why banners show on a few sites.
- **Wants:** a list of where Cookie Jar is standing down and why, with a way to resume each.
- **Must:** the full-page view lists paused sites with the reason, who paused (you or automatic) and the expiry, each with
  "Resume". Export and import include them.
- **Check:** e2e `paused-list`: a site paused by the person and one paused automatically both appear with reason, source
  and expiry; "Resume" on each removes it, and a tracker cookie set on that site afterwards is deleted within 10 s. Unit
  `storage-migration` (old `pausedDomains` hostnames become sites, H9).

### F5. An automatic pause that was wrong
- **Who:** Priya, after refreshing a live score page quickly three times.
- **Wants:** Cookie Jar back on, with one click.
- **Must:** the popup on that site says "This site broke while Cookie Jar was on: page reloaded repeatedly", with
  "Keep paused" and "Turn back on" (F6). Turning it back on stops only the rule that fired from pausing that site again
  for 7 days. The other rules still work: a redirect loop (B10) can still pause the site, and on a covered page (E6)
  the engine's styles are still removed.
- **Check:** unit `breakage`: after a manual resume from a reload pause, three more reloads give no pause, a redirect
  loop still pauses the site, and a covered page still has the engine's styles removed.

### F6. A site that broke because of Cookie Jar stays fixed
- **Who:** Leo, after a sign-in loop on his bank's site was caught (B10). A support agent whose ticketing app was paused
  automatically and stays open in a tab all week.
- **Wants:** the fix to stick, without having to understand why.
- **Must:**
  - An automatic pause ends only at the site's next top-level navigation after it expires, never inside a tab that is
    already open.
  - After a reload or redirect-loop pause (F2, B10), the popup says "This site broke while Cookie Jar was on", with
    "Keep paused" as the main button and "Turn back on" second.
  - Strikes count per kind: the stand-down rules (reloads F2, redirect loops B10) together, and the banner rules
    (banner loop E4, covered or locked page E6 and D2) together. Only one silent automatic pause per site and kind per
    30 days.
  - When the same kind trips again within 30 days of an automatic pause expiring, the new pause has no expiry. The
    site stays paused, or banner handling stays off, until the person turns it back on. A second stand-down pause
    shows "This site broke while Cookie Jar was on", with "Keep paused" as the main button.
  - The full page marks the site "breaks repeatedly", with the cookie names ready for a report (F3).
- **Check:** unit `breakage` with an injected clock: when a pause expires while a tab is open on the site, nothing is
  deleted there until a new top-level commit; a second trip of the same kind within 30 days gives a pause with no
  expiry; a banner loop after an expired reload pause is a first strike of its own kind and expires after 7 days. E2e
  `auto-pause-expiry`: a login-loop fixture (B10) is paused automatically, and the harness moves the expiry into the
  past through the service worker. The open tab keeps working across the expiry, and a second trip leaves the site
  paused with no expiry.

### F7. Reporting never publishes a site by surprise
- **Who:** people on intranet hosts or on sensitive sites (a clinic, a lawyer, a support service), people without a
  GitHub account, and people in the middle of an interview.
- **Wants:** to report breakage without publishing where they were, and without leaving their task.
- **Must:** the preview sheet (F3) says that "Open on GitHub (public)" creates a public issue under the person's GitHub
  account, and shows the exact site name. "Send privately" opens the full page's contact form, filled with the same
  text; nothing is sent until the person submits it. An "Include site name" box is ticked by default, and unticked for
  private or local hosts: every local site (D7: `localhost`, single-label names, `.local` names, and loopback, private
  and link-local addresses), any other IP address, and names under suffixes that are not public, such as `.internal`,
  `.corp`, `.lan` and `.home.arpa`. Reports from local sites are allowed. While the reported tab is fullscreen or in a
  live session, every tab the report flow opens is opened in the background: GitHub, and the contact form for "Send
  privately". Owner decision Q2 kept all three routes.
- **Check:** unit `report-url`: `intranet`, `wiki.acme.internal`, `10.20.30.40`, `[fd00::1]` and `nas.local` never
  appear in the text unless the box is ticked. E2e `popup-broken-flow`: the private route makes no request before the
  person submits the form; with a fullscreen tab, GitHub and the contact form each open in the background and the tab
  is still fullscreen.

---

## G. Controls that tell the truth

### G1. What is Cookie Jar doing here?
- **Who:** anyone opening the popup.
- **Wants:** a plain answer.
- **Must:** the popup names what applies first, and the This site view (More, or the full page's first card) lists
  each reason that applies (G6) with its action: active; paused by you; paused automatically (with the
  reason); signing in, standing down; live call or fullscreen, holding still; presenting or full screen, holding still
  in every tab (A7); snoozed everywhere (until when); a sign-in page Cookie Jar always stays off; banner left alone
  (with the reason, E8); local site (D7); tracker deletion off by you (G7); no access, for hosts blocked by company
  policy, pages Chrome does not let extensions touch, and pages that never started the engine. Every state has an
  action. For a sign-in hold or a sign-in page it is "Not signing in? Turn back on here", and a live session gets the
  same kind of action: it clears that hold and stops it forming again on that site for 1 hour. Presenting or full
  screen gets "Turn back on now", which ignores the signal until it changes. "Something broken?" and Report are offered
  in every state on a web page. The full page lists active holds. The settings lines (banners left to you, trackers not deleted) show in
  the This site view, not in the popup's status line. No hold that keeps renewing itself lasts more than
  60 minutes.
- **Check:** unit `status-copy` (every policy reason maps to text and an action, and several reasons show together);
  unit `status-view` (the This site view lists every reason, its buttons and the settings lines);
  e2e `popup-states`: each state's action does what it says, and Report can be reached from each state on a web page.
  A `chrome://` page shows "not web", and a page where the engine never started shows "no access".

### G2. Every switch does what it says
- **Who:** Priya, flipping "Tracking cookies" in the popup.
- **v1.1.2 (reproduced):** in the default Simple mode the popup's four cookie switches did nothing, while toasts said
  "tracking allowed". Flipping them also loaded hidden Advanced settings that later signed people out (B11).
- **Must:** each switch, in the popup, Options and the full page, changes the effective behaviour in the current mode,
  or it is not shown. Each surface re-reads storage before it writes and writes only the keys it changed. Open pages
  follow `storage.onChanged`. In Advanced mode, a combined row shows "mixed" when the categories under it differ, and
  changes them only after confirmation. A failed save, such as a full sync quota, shows an error. Owner
  decision Q3: the popup rows change meaning as sketched in the design, with the same look and layout.
- **Check:** unit `popup-prefs`: each switch maps to the pref the deletion rule reads, and a mixed row changes its
  categories only after confirmation. E2e `settings-consistency`: open the full page, change auto-reject in the popup,
  then flip a row in the full page; auto-reject keeps the popup's value. A save that hits the sync quota shows an
  error. E2e `popup-states`.

### G3. "Auto-reject banners: off" leaves banners alone
- **Who:** Priya, who would rather answer banners personally.
- **v1.1.2 (reproduced):** off switched on generic hiding everywhere, the most invasive mode.
- **Must:** off means the engine does not run and nothing is hidden. Cookie deletion follows its own settings. Turning
  it off takes effect at once in open tabs: an engine already looking for a banner never acts (E8). People who had it
  off in 1.1.2 get a one-time notice that banners now stay visible. The Options text "falls back to hiding it when this
  is off" (`options.html`) is corrected.
- **Check:** e2e `unknown-banner` and `cmp-known` with auto-reject off: the engine is told `enabled: false`, and 10 s
  after load the banners are visible and nothing is hidden. A live case: turning it off while the engine is still
  looking leaves the banner that appears later unclicked. Unit `storage-migration`: a 1.1.2 profile with auto-reject
  off gets the notice once.

### G4. Pausing covers the whole site
- **Who:** Maya, pausing on `www.hackerrank.com` while the app also uses `hackerrank.com`, `*.hrcdn.net` frames and a
  Zoom frame.
- **v1.1.2 (reproduced):** pause matched the exact hostname, so parent-domain, sibling-subdomain and third-party frame
  cookies were still deleted.
- **Must:** pause is keyed by registrable domain (eTLD+1) and covers every frame in the paused site's tabs. Cookie Jar
  reads the frames with `webNavigation.getAllFrames` at each re-check, so a frame that has gone is no longer covered,
  and it matches partitioned cookies by their top-level site. The popup names the framed sites it also holds ("Also
  holding: ..."). The pause covers every framed site's cookies while the tab is open, advertising frames included:
  there is no exclusion, because off means off (contract 2). Only the person's own pause and snooze reach framed
  sites; holds a page can trigger do not (A8).
- **Check:** unit `site` (eTLD+1, including private suffixes such as `github.io`); unit `policy` (framed sites come and
  go with `getAllFrames`); e2e `pause-whole-site` (parent, sibling and third-party frame cookies all kept); e2e
  `pause-frame-spread`: the paused tab embeds `tracker.test`; while the frame is there, a `tracker.test` cookie is kept
  and the popup lists the site; once the frame is removed, `tracker.test` tracking cookies set from then on are
  deleted within 10 s. A cookie kept while the frame showed is judged again at its next write, with no sweep (spec
  5.3).
  An advertising cookie on an `ads.test` frame in the paused tab is kept the same way.

### G5. Usable by keyboard and screen reader
- **Who:** a person who navigates with a keyboard or screen reader, or zooms the browser.
- **v1.1.2 (from code):** the popup's switches have no accessible names, the info (i) text opens on mouse hover only,
  and the popup is fixed at 374x353 with overflow hidden. The manifest suggests Ctrl+Shift+Y, which Google Docs uses
  for its dictionary.
- **Must:** the status line is announced when it changes; pause, snooze and "Something broken?" are focusable buttons
  with text labels. Every switch has an accessible name, and one setting shows the same switch position on every
  surface. Snooze is a button. The info (i) explanations open on focus and on click. At normal zoom the popup never
  scrolls. At 200% zoom the popup reflows within Chrome's 800x600 popup limit. No keyboard shortcut is suggested.
- **Check:** e2e `popup-states` asserts accessible names, focus order, that keyboard focus on each info (i) shows its
  text, and no horizontal scrolling at 200% zoom. Unit `manifest`: no `suggested_key`. Unit `popup-prefs`: the popup
  and Options show the same switch position for the same setting. E2e `popup-fit` (2520 status cases): the status
  takes at most two lines, the rows stay 8 px apart, and the popup's body never scrolls.

### G6. When two reasons apply, both are shown, and Resume does what it says
- **Who:** someone with a paused site who is also signing in or on a call; someone with a snooze and an automatic pause
  at the same time.
- **Wants:** to see everything that is stopping Cookie Jar, and what each button will change.
- **Must:** the popup shows the top reason, with at most two of its buttons and one note, and says when more applies
  ("More", accessible name "More about this site"). The This site view, on the full page, or in a sheet in the popup
  for an incognito tab, shows every active reason. Each action says what will still apply after it.
  One "Resume" clears everything the person can clear. The reload and redirect rules (F2, B10) ignore events while the
  site is already standing down. The toolbar title is set per tab (`action.setTitle`).
- **Check:** unit `status-copy`: with a pause plus a hold, the This site view shows both; "Resume" on a site paused
  both by the person and automatically clears both. Unit `status-view`: the popup shows the top reason and More, and
  the This site view lists every reason. Unit `breakage`: no trip is recorded while the site is standing down.

### G7. The status line says when tracker deletion is off everywhere
- **Who:** someone who switched off a category or "Apply automatically" months ago, or a 1.1.2 user who allowed
  optional cookies.
- **Wants:** when the popup says Cookie Jar is protecting them, that is true.
- **v1.1.2 (from code):** with "Apply automatically" off, no cookie is deleted (`background.js:422` and `:507`), and the
  popup has no row for that setting.
- **Must:** a status reason "cookies off by you" covers three settings: optional cookies allowed, the tracker
  categories allowed in Advanced mode, or "Apply automatically" off. Its action is "Turn on". The popup's rows say that
  tracker deletion is off (an inactive row shows "Apply automatically is off in Options"), and the This site view says
  it in words, with "Turn on". Global rows are labelled "all sites".
  Turning a protection off asks "Only this site? Pause here instead."
- **Check:** unit `status-copy`: each of the three settings maps to the reason and its action. E2e `popup-states`: with
  "Apply automatically" off, the popup never says it is deleting trackers.

### G8. Per-site rules follow the site and the floor
- **Who:** people who added a per-site rule, such as "allow on bank.com" or "block all on example.com".
- **Wants:** the rule applies to the whole site and never signs them out.
- **v1.1.2 (reproduced; from code):** rules match the cookie's domain, so a rule for `www.site.test` that allows
  functional cookies applied when the tab loaded, while `lang` on `.site.test` was still deleted in real time. The full
  page offers chips for "third-party" and "unknown", categories the classifier never produces.
- **Must:**
  - Rules are keyed by registrable domain (eTLD+1). Input is normalised: scheme, path, port and a leading dot are
    removed.
  - Public suffixes and wildcards are rejected. Existing rules are migrated.
  - Chips are offered only for tracking, advertising, analytics and functional.
  - Order: the floor first (B11), then a per-site allow, then name patterns and the age rule, then the mode.
  - Rules for a paused site are marked "not applied while paused".
- **Check:** unit `domain-rules`: `https://www.bank.com/login` becomes `bank.com`; `co.uk` is rejected; no chip can
  block necessary cookies; the floor wins over a block-all rule.

---

## H. Lifecycle and privacy

### H1. Installing on a second synced device
- **Who:** Priya, installing on a laptop after loosening settings on a desktop.
- **v1.1.2 (from code):** install wrote defaults over synced settings on every device.
- **Must:** install never writes defaults. Settings are read through `mergePrefs`, and only what the person changes is
  written.
- **Check:** unit `install` (chrome stub): `onInstalled` makes no `storage.sync.set` call, and synced settings that
  arrive after install are used as they are.

### H2. An update while tabs are open
- **Who:** anyone, when Chrome updates the extension mid-session.
- **v1.1.2 (reproduced):** an update inside the engine's 2-second pre-hide window left consent-like elements invisible
  and unclickable for good, and the old hide kept running in open tabs.
- **Must:** the engine's pre-hide is off. On update, Cookie Jar removes any leftover engine styles from open tabs and
  injects `content.js` into them again. A tab whose state is unknown stands down until it reports. For cookies, that
  covers only the tab's top-level site and cookies partitioned under it, as for holds a page can trigger (A8). A tab
  that still shows 1.1.2 traces (the legacy style element or an inline-hidden root) gets the badge and "Reload this
  tab to finish updating Cookie Jar", because the old script keeps hiding until the tab reloads. The same applies after
  Chrome reloads the extension when "Allow in Incognito" is switched. It opens no tabs on update.
- **Check:** e2e `update-cleanup`: an update within 2 s of a fixture's load leaves no element hidden and no
  `style#autoconsent-*`. E2e `update-mid-session`: an update during a fake-camera call; within 3 s the live hold is
  back, a tracker-named cookie the page sets afterwards is kept while the stream plays, and a tab with a root hidden by
  1.1.2 shows the badge and the reload message.

### H3. Incognito
- **Who:** Maya, using an incognito window as HackerRank advises, with Cookie Jar allowed there.
- **v1.1.2 (from code):** cookie reads and removals pass no `storeId`, so an incognito page acts on the regular cookie
  store. Cookie Jar uses Chrome's default "spanning" incognito mode, where `storage.local` is shared with normal windows
  and kept on disk.
- **Must:** every cookie call passes the tab's `storeId`, reads included, and reads pass `partitionKey: {}` so
  partitioned cookies are seen. Nothing recorded in incognito (holds, automatic pauses, breakage suppressions, stats,
  report diagnostics) is written to disk. Records from incognito are tagged, shown only in incognito windows, and
  removed when the last incognito window closes. "Split" incognito mode is evaluated as an alternative.
- **Check:** unit `cookie-store`: every call carries the store id, and reads carry `partitionKey: {}`. Unit
  `deletion-queue` (store and partition passed through). Unit `incognito-state`: incognito records stay in session
  storage and are removed when the last incognito window closes. E2e: in incognito, a tracker cookie is deleted from
  the incognito store, the same cookie in the regular store is untouched, and the popup in a normal window shows none of
  the incognito activity.

### H4. The service worker restarts mid sign-in
- **Who:** Dev, during a slow SSO flow.
- **v1.1.2 (reproduced):** a page rewrote a GA cookie 40 times in 4 s, and the deletion log grew by only 2 entries:
  concurrent read-modify-write lost the rest.
- **Must:** holds and per-tab state live in `chrome.storage.session` and survive a worker restart. All state goes
  through a single writer that applies one change at a time, and a storage quota error never drops a hold.
- **Check:** unit `state-store`: state round-trips through the session store; 200 interleaved hold, pause and stats
  events lose no update; with the store full, existing holds stay in force.

### H5. A heavy user's extension stays quick
- **Who:** Priya, after months of use.
- **v1.1.2 (reproduced):** each deletion rewrote a log of up to 50,000 entries; near the cap each took about a second and
  the worker stalled for tens of seconds. A partitioned cookie that was not removed was still logged as deleted.
- **Must:** stats are daily counters, written at most every few seconds. A deletion counts only when the matching
  `cookies.onChanged` removal arrives with cause `explicit`, or when `cookies.get` then finds nothing. Site names are
  kept for the current day only (H10). The toolbar badge counts deletions of cookies on the tab's top site and its
  frame sites, so cookies on `www.` and parent domains are no longer missed.
- **Check:** unit `stats` (bounded size, batched writes; a `remove` that removed nothing is not counted). Unit `badge`
  (chrome stub): on a tab at `www.site.test` that frames `cdn.other.test`, deletions of cookies on `.site.test`,
  `www.site.test` and `other.test` all count toward that tab's badge, and a deletion on an unrelated site does not.

### H6. No console errors on every page
- **Who:** Maya, on an assessment platform that records console errors.
- **v1.1.2 (reproduced):** every injected frame logged "Could not establish connection".
- **Must:** the background accepts the engine's connection; no errors are logged on ordinary pages.
- **Check:** e2e `console-clean`: on every fixture, after the terminal state, the page and frame consoles hold no
  message from the extension, "Could not establish connection" included.

### H7. Nothing leaves the browser unless asked
- **Who:** Priya.
- **v1.1.2 (reproduced):** the popup, Options and the full page load their fonts from `fonts.googleapis.com` and
  `fonts.gstatic.com`. With those hosts unreachable, the popup stayed unstyled and its buttons did nothing for about
  30 s.
- **Must:** no network requests from the extension, except what the person sends from the report sheet: "Open on
  GitHub" or the existing contact form (F3, F7). The owner kept the GitHub route (Q2). Fredoka and Inter (SIL
  Open Font License) are bundled, with system fonts as fallback; no Google Fonts host appears in the pages or the
  content security policy. The privacy policy and store listing say exactly this, including that settings, paused
  sites and the sites where the person turned banner handling off (E5) sync through the person's Chrome account, and
  what Cookie Jar keeps on the device (H10).
  - The popup never receives cookie values: `GET_COOKIES` strips them.
  - Pages cannot detect Cookie Jar through web-accessible resources: `web_accessible_resources` is removed.
- **Check:** e2e `no-network`: no extension-initiated request from the service worker, popup, Options or full page
  across the fixtures, first install included. E2e `popup-offline-fonts`: with the font hosts unreachable, the popup is
  usable within 1 s. A lint rule rejects remote font URLs. Docs review in the release checklist. E2e
  `extension-probe`: a page that fetches `chrome-extension://<id>/icons/...` fails. Unit `get-cookies` (chrome stub):
  the reply carries no cookie values.

### H8. "Back" from the full page returns to the tab without loading anything
- **Who:** anyone who opens the full page from the popup in the middle of a task: on an interview, exam or
  ticket-queue page, on a sign-in callback (`?code=...&state=...`), or from an incognito tab.
- **Wants:** Back takes them to the tab they came from, exactly as they left it.
- **v1.1.2 (from code):** the popup stores the tab's URL (`_originTabUrl`) in `storage.local` and never removes it.
  Back makes the full-page tab load that URL. That opens a second copy of the page (a second interview or queue
  session, or a sign-in code used twice), can load a URL from days ago, and moves an incognito URL into a normal window.
- **Must:** only the tab id and window id are stored, in session storage or the full page's URL. Back focuses that
  window and tab and closes the full page; if the tab is gone, it just closes. Back never loads a page. The migration
  deletes the stored `_originTabUrl`. Nothing from an incognito tab is written to disk.
- **Check:** e2e `fullpage-back`: the original tab is on `/cb?code=x&state=y`; open the full page and press Back. The
  fixture server logs exactly one request for that URL, the original tab is active, the full-page tab is closed, and
  `storage.local` holds no URL. Incognito variant: `storage.local` is unchanged, and no normal window requests the
  incognito URL.

### H9. Paused sites stay paused on every synced computer through the update
- **Who:** someone with Cookie Jar on a work laptop and a home desktop under one Chrome account, who paused sites (for
  example hackerrank.com after the blackout).
- **Wants:** paused sites stay paused on every computer through the update, and a pause made on one computer reaches
  the other.
- **v1.1.2 (from code; capacity reproduced):** pauses live in `storage.sync` under `pausedDomains`, as hostnames. That
  key holds about 408 hostnames of 17 characters (8,192 bytes per item). Once it is full, a new pause gets no reply and
  is not stored, and the popup's button stops responding.
- **Must:**
  - Pauses made by the person stay in `storage.sync`, under a new key `pausedSites` (registrable domains).
  - The old `pausedDomains` key is never deleted in any 1.2.x release. Every computer merges it into `pausedSites` at
    start-up, and merging twice changes nothing. Pauses that a 1.1.2 computer still writes there are merged the same
    way.
  - Resuming a site also removes its matching old hostnames, so a resumed pause cannot come back.
  - If a sync write fails on quota, the pause is kept in `storage.local` and the full page marks it "not synced". The
    failure is shown, never silent.
  - Pauses made in incognito last for the session only.
  - Imports in the old format are converted (H11).
  - The sites where the person turned banner handling off (E5) sync the same way, under `bannersOffSites`, with the
    same quota rule. Records Cookie Jar makes by itself when it turns banner handling off stay on the device.
- **Check:** unit `storage-migration` with two simulated computers sharing one sync store: computer A migrates while
  computer B still has the 1.1.2 shape. B still reads its pauses, and a pause B adds later reaches A at A's next
  start-up. Neither ever calls `storage.sync.remove('pausedDomains')`. Resuming a site on A removes it from both keys,
  and it does not come back after B syncs. With the sync quota full, a new pause or banners-off choice is stored
  locally and shown as "not synced".

### H10. Cookie Jar's record of visited sites is short and can be cleared
- **Who:** people on shared family or library computers; anyone who clears history after visiting a clinic, a lawyer,
  a job site or a support service, including someone hiding visits from an abusive partner.
- **Wants:** after they clear browsing data, Cookie Jar holds no list of where they went.
- **v1.1.2 (from code):** the deletion log keeps the time, site and category of up to 50,000 deletions. The full page
  shows top sites per period and exports a CSV with the date, time and site of each deletion. The privacy page
  (`docs/privacy.html`) already promises that no record of the websites visited is stored.
- **Must:** site names in stats are kept for the current day only; counts by category may stay 90 days. Stats from
  incognito are kept for the session only (H3). The full page offers "Forget Cookie Jar's history", which clears all
  stats (category counts included), report diagnostics and automatic pauses, and says that the person's own pauses are
  kept. The privacy text says what is stored on the device, and that Chrome's "Clear browsing data" does not remove
  it.
- **Check:** unit `stats`: no site name is kept for any day before today. E2e `forget-history`: all stats (category
  counts included), diagnostics and automatic pauses are gone, and the person's own pauses remain.

### H11. Importing settings cannot sign people out or inject markup
- **Who:** people restoring a backup, or loading a settings file shared online.
- **Wants:** an import does only what it shows.
- **v1.1.2 (from code):** Options and the full page write imported settings without checking them, and the full page
  puts stored name patterns into `innerHTML`.
- **Must:** imports go through the same checks as typed input, including the floor (B11) and site keys (G8). Version 1
  files are converted, including their paused hostnames (H9). For pauses, the person chooses to merge or replace.
  Cookie Jar shows the changes before anything is written. Every stored string is shown with `textContent`. "Reset"
  says what it keeps.
- **Check:** unit `import`: malformed and hostile files are rejected or normalised. A `*session*` pattern still leaves
  floor cookies kept (B11), a rule for `co.uk` is rejected (G8), and a v1 file's paused hostnames become sites (H9).
  E2e `import-preview`: nothing is written before the person confirms, and a pattern that contains HTML shows as text.

---

## M. The maintainer

### M1. The sign-in list stays current with no one checking it
- **Wants:** to answer "what if the authentication domains change?" with "a bot handles it, and the extension does not
  depend on the list anyway."
- **Must:** a weekly GitHub Actions job regenerates the provider list from machine-readable sources (OpenID Connect
  discovery documents, FedCM files, Microsoft's endpoint service, plus liveness checks), runs every test, and opens a
  pull request with a summary when something changed; if it cannot open one, it opens an issue. Auto-merge stays off.
  A changed list reaches people only through a Web Store release that a person publishes. GitHub disables scheduled
  workflows in a repository with no activity for 60 days.
- **Check:** unit `gen-auth-hosts` (guardrails: https only, no public suffixes, registrable domain must belong to the
  provider, product hosts become path rules); unit `manifest-sync` (manifest exclusions equal the generated list).

### M2. Removals are never automatic
- **Must:** a host leaves the list only after 8 consecutive weekly DNS failures and absence from every source, and only
  through a human-merged pull request.
- **Check:** unit `gen-auth-hosts` (health counters; timeouts and 403s never count): a host with 7 weekly DNS failures
  stays; after the 8th, with no source listing it, it is dropped and named in the pull request summary; a host that any
  source still lists is never dropped.

### M3. Every change runs the scenarios
- **Must:** CI runs unit tests, the headless scenario suite with the real extension, and the packaging check on every pull
  request and push. A change that brings back a generic selector, or breaks any story above, fails.
- **Check:** `.github/workflows/ci.yml` runs on every pull request and push. A test branch that brings back the 1.1.2
  generic selector list fails it (A1).

### M4. Engine updates are gated too
- **Must:** Dependabot's autoconsent pull requests run the same suite after the bundle is rebuilt. Dependabot does not
  rebuild the bundle, so its pull requests fail until someone rebuilds and commits it. A lint over the engine's
  `compact-rules.json` catches rules that could act outside a banner.
- **Check:** CI on Dependabot branches; unit `engine-rules-lint` fails if a click with `all: true` can reach elements
  outside the rule's container, if a rule detects a banner by utility classes alone, or if a `disabledCmps` entry names
  a rule that does not exist.

### M5. Finding breakage on real sites first
- **Must:** a weekly canary loads a fixed list of real pages (interview platforms, meeting apps, login pages, popular
  sites) with and without Cookie Jar. On each page it waits for every frame's terminal state, and at least 90 s. It
  opens or updates an issue when the extension version looks blank or covered where the plain one does not, or when
  Cookie Jar does not stand down on a login page. A fixture page whose root carries a cookie-ish class runs from the
  local fixture server inside the canary job; it is not hosted publicly, and the canary's live part covers public
  sites only. Bot walls count as inconclusive: some sites, HackerRank among them, return 403 to headless Chromium, and
  the canary does not disguise its user agent to get past them.
- **Check:** `.github/workflows/canary.yml` (non-blocking). Run once against the 1.1.2 build, it flags the cookie-ish
  fixture page as covered.

### M6. A release cannot ship with missing files
- **v1.1.2 (reproduced):** the packager ignored files referenced from the manifest and `importScripts`, so a missing
  runtime file still produced a "verified" zip.
- **Must:** the packaging guard checks every manifest, `importScripts` and page reference.
- **Check:** unit `package-guard`: removing any one file named in the manifest, in an `importScripts` call or in a page
  makes the guard fail.

### M7. Reports arrive ready to act on
- **Must:** reports from F3 arrive as issues with a fixed form (site, what broke, diagnostics) and a `broken-site` label.
  The diagnostics field shows as a code block. Owner decision Q2 kept the GitHub route; private reports arrive
  through the contact form with the same text.
- **Check:** `.github/ISSUE_TEMPLATE/broken-site.yml` exists, its field ids match the report builder (unit
  `report-url`), and the diagnostics field sets `render` so it shows as a code block.

---

## Not handled, on purpose

- **Unknown banners stay visible (E2).** Hiding by guesswork is what broke the interview. uBlock Origin ships
  cookie-notice hiding off by default, Ghostery turns cosmetic rules off, Brave pruned generic rules that kept causing
  breakage, and the engine's authors dropped their filter list in v16. Owner decision Q1 approved this.
- **Calls and shares Chrome cannot see (A5, A7).** A call drawn only to a canvas or with WebGL, audio played only
  through WebAudio or a detached audio element (inferred), a screen share from a desktop app, and a projector are
  invisible to extensions, and Chrome does not say which tab is being shared.
  Detect-only mode with the typing check (E8), the person's pause and Snooze (A6) cover them.
- **FedCM sign-in is invisible to extensions.** It is covered only because the providers' own session cookies are never
  deleted (they are classified as sign-in cookies).
- **Paywalls and login walls** are not consent banners and are left alone.
- **Cookie deletion stays name-based for now.** Moving to context-aware or header-level blocking is a separate project.
- **Remote updates to the provider list between releases** would need a weekly request from every install to GitHub,
  which the privacy promise rules out today. The design keeps the option open.

## Index: story → mechanism

| Mechanism | Stories |
|---|---|
| No generic hiding; engine-only page changes | A1, A3, A5, D1, D3, D6, E2, E5, E7, G3 |
| Detect-only engine: the decision is made when a banner is found | A2, A6, E8, G3 |
| Policy: one stand-down decision, keyed by registrable domain; local sites | A2, A6, D7, F1, F4, G1, G4 |
| Scope: the person's pause covers framed sites; holds a page triggers cover only its top-level site | A8, B12, G4 |
| Live-session hold (fullscreen, live media, display capture, Picture-in-Picture, pointer lock) | A4, A5, A7, A8 |
| Sign-in detection and evidence-gated holds; generated provider list | B1–B4, B6, B8, B9, B12, B13, C2, M1, M2 |
| Cookie rules: reclassification, floor, functional kept, keep rules, per-site rules | B5, B9, B11, B13, C1, C3, D4, D5, D9, G8 |
| Deletion queue: per-tab grace window, correct cookie store, counting only real removals | B7, D8, H3, H5 |
| Breakage detectors and automatic pause | B10, D2, E4, E6, F2, F5, F6, G6 |
| Engine configuration, frame gating, prerender; no scroll unlock; covered-page and locked-page checks | A3, C1, D1, D2, E1, E3, E6, H2 |
| Popup status and actions, "Something broken?" | E5, F1, G1, G5, G6, G7 |
| Reporting: preview, private route, redaction | F1, F3, F7, M7 |
| Settings surfaces, per-site rules and import | G2, G3, G8, H1, H9, H11 |
| Lifecycle, storage and privacy hygiene | H1–H11 |
| CI, canary, packaging | M3–M6 |
