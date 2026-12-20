# Full page redesign

Status: design for the owner's approval, 2026-12-20. Mockups (local, not in the repo):
`.superpowers/brainstorm/1657-1797762328/content/` — `statistics.html`, `sites.html`, `settings.html`,
`home-help.html`; the layout choice is in `.superpowers/brainstorm/311-1797732675/content/navigation-v2.html` and
`navigation-b-detail.html`.

## 1. Why

The owner, looking at Cookie Jar's full page as an end user (2026-12-12): the design system is satisfactory, but the
organisation and structure are not. The page should be intuitive and easy to move around, worked out through user
stories on laptops and desktops. In particular, the Statistics chart's bars are thin and spread apart; By website
should show a fixed number of sites plus one bar for the rest, with the rest listed on hover; and By website's
Week, Month and Last 90 days buttons draw nothing and should not be there.

What the review of today's page found (screenshots in `.superpowers/sdd/2026-12-05-do-no-harm-phase-2/fullpage-recon/`):

- Settings live in four places that behave differently: the popup's switches; the full page's Settings window (the
  same switches plus export and import); its Customize panel (paused sites, per-site rules, the age rule, name
  patterns, history); and the separate Options page (apply automatically, local sites, Simple/Advanced, export and
  import again), the only one with a Save button.
- The top bar is five icons with no words. Clicking Statistics or Customize a second time jumps back to Home, and a
  reload loses your place.
- Home is a long read about cookie kinds and says nothing about what Cookie Jar did. At 1440×900 the footer covers
  part of its last card.
- By website can only show today (site names are kept for one day, story H10), so its other periods are empty.
- With 3 sites the bars spread over the whole chart; with 15 they are about 20 px thick with gaps almost as wide.
- Breakdown's donut gives Tracking and Advertising the same colour.

## 2. Goals, non-goals, anti-goals

Goals:
- Every section reachable in one click from anywhere, with its name in words.
- Every setting in one place, saving as you change it, like the popup.
- The page says what Cookie Jar is doing for you, first for the site you came from.
- Moving between sections, or between views of one section, never changes the frame's size.
- Works on a 1280×720 laptop (about 650 px of page height under Chrome's bars) and a 1920×1080 desktop.

Non-goals:
- No new design system: keep the colours, fonts (Fredoka One, Fredoka, Inter), cards, hand-drawn edges and the wood
  table backdrop.
- No new data. Statistics keep what `utils/stats.js` keeps today (90 days of counts by kind; today's counts by site,
  at most 500 sites; today by hour). Nothing new is counted (for example, no count of banners rejected).
- No change to what Cookie Jar does on pages, or to the popup (done in popup-fits).
- No mobile layout beyond the narrow fallback in 3.3.

Anti-goals (a failure even if it works):
- A section that scrolls the whole page while its tools scroll away.
- A chart whose card grows or shrinks as you switch views, or with how many sites there are.
- A setting that needs a Save button, or saves silently with no sign it did.
- A browser `confirm()` or `alert()` pop-up.
- Thousands separators in counts (owner: 3111, not 3,111).

## 3. Approaches and the choice

Three ways to move between sections were mocked up (`navigation-v2.html`), all with the same five sections:

- **A. Tabs across the top.** Closest to today's page. Costs page height a laptop has little of, and the Settings
  parts would need a second row.
- **B. A list down the left side.** Every section always in view, with words; Settings' parts sit under it, one
  click away; it costs no page height. **The owner picked B** (2026-12-19).
- **C. Home as a hub of tiles.** Friendly on a first visit, but every move goes back through Home.

The owner also chose to **take in the Options page** (2026-12-12): its settings move to the full page's Settings,
and Chrome's "Extension options" opens that.

## 4. The design

### 4.1 Frame and navigation (layout B)

- Five sections, in this order: **Home, Statistics, Sites, Settings, Help.**
- The list is a card on the left (252 px wide at 1280 px, 24 px from the left, 18 px from the top and bottom of the
  window area), holding the logo and version, "Back to <site>" when the page was opened from a tab, the five
  sections (icon and word; the current one filled dark brown), and at the bottom "Terms of Use · Privacy Policy".
- While in Settings, its six parts are listed under it, indented (4.5); the part in view is marked as you scroll.
- Each section's heading (Fredoka One) sits above its card, to the right of the list. **Every section's card runs
  down to the list's bottom edge**, the same height in every section and every view. Content longer than the card
  scrolls inside the card; the heading, the list and the section's own tools stay put.
- On a 1920×1080 desktop the list stays at the left and the content stops at about 1,080 px wide, so lines stay
  readable.
- Narrow windows (half a screen, or zoom 150–200%): the list becomes a bar across the top with the same five words.
- Each section has its own address (for example `fullpage.html#statistics`, `#settings/backup`), so reload, Back and
  bookmarks keep your place. The existing `?panel=site`, `?panel=contact&report=1` and `?from=<tabId>` keep working:
  `panel=site` opens Home (where This site is); `panel=contact&report=1` opens the contact dialog in Help, filled in
  with the report (a plain `panel=contact` stays unsupported, as today).
- Clicking the section you are in does nothing (today it jumps to Home).
- Keyboard: Tab reaches the list first; the current section has `aria-current="page"`; switching sections moves focus
  to its heading.
- "Back to <site>" does what Back does today: focuses that tab's window, switches to the tab and closes the full
  page; if the tab has closed meanwhile, it only closes the page. It is left out when there is no tab behind the page.

### 4.2 Shared look

- Cards: as today (gradient #f4d6be→#f2dcca, 2 px #665747 hand-drawn edge with the existing `#hd` filter, inset shadows).
- **Inner boxes** inside a card (Home's boxes, Help's questions and kinds, Sites' rows and search box, Settings' rows):
  fill **#f8e7d8**, a step lighter than the card, with a **1.5 px hand-drawn edge in #c4a185** (duller, slightly
  darker than the fill). The box for the tab you came from keeps the dark #665747 edge, to stand out.
- Dialogs (import preview, Forget, contact, the list of other sites): the existing Settings-modal look; native
  `<dialog>`; never `confirm()`.
- Changes save at once; a short "Saved" appears beside the control for a few seconds (announced politely once to
  screen readers). A failed save says so beside the control and puts the control back.
- Counts are written without thousands separators.

### 4.3 Home

From top to bottom:
1. **Welcome** (first visit only): a dark bar, "Welcome to Cookie Jar." plus one line on what it does, and "Got it".
   It never returns once dismissed.
2. **This site** (only when opened from a tab): everything the popup's This site view shows today (every reason in
   full words with all its buttons, "Your settings", every note), in an outlined box headed "This site: <site>",
   with "the tab you came from". It follows the tab as today. An incognito tab shows only that it is incognito.
3. **Today**: cookies blocked today as the big number, then sites today and the count for the last 7 days, and
   "See Statistics".
4. **On every site**: the three switches' states (On/Off), with "Change in Settings" and "<n> sites treated
   differently" (opens Sites).

With no tab behind the page, This site is left out and Today and On every site take its space. The long read
about cookie kinds leaves Home (it moves to Help).

### 4.4 Statistics

One card with three views, chosen by a segmented control: **By website, Over time, Breakdown.** "Download daily
counts (CSV)" stays at the card's top right. The card's height is fixed (4.1) and never changes between views.

Under the controls, the headline: the total as a big number (Fredoka One, 48 px, **heavier than the text after
it**, drawn with a 1.6 px stroke in its own colour), then a sentence ("cookies blocked today, on 23 sites").

**By website**
- Today only, with no period buttons. A line on the right says "Today, since midnight. Site names are kept for one
  day."
- **Ten rows**: the 10 sites with the most cookies blocked today, ranked; when there are more than 10 sites, an
  eleventh bar "<n> other sites" holds the rest. It uses the same scale as the others (it may be the longest), a
  lighter fill (#dcc4aa) and a dashed edge, and its name is bold. Its count is today's total of named sites minus the
  top 10 (so the bars add up), and its list shows ranks 11 to 100 (`CookieJarStats.topSites`) with "and <n> more" past
  that. Deletions with no site, or past the 500th site, count only in the headline; when there are any, a line under
  the chart says "<n> more not linked to a site".
- **The rows fill the card's height**: they share it equally, so the bars grow thicker and the gaps wider to fill it.
  Gaps are 10 px; at 1280×720 bars come out about 27 px with 11 rows and 31 px with 10.
- **Skeleton rows**: with fewer than 10 sites, the remaining rows are placeholders: no name (a faint short pill in the
  name column), one bar length for all of them, no longer than the smallest real bar (about a tenth of the full
  length), in a much lighter colour, with no number. They are hidden from screen readers.
- Bars: one hue (gradient #a98466→#c9aa8e), rounded only at the data end (6 px radius), a 1.5 px hand-drawn
  edge, the count just past the end of each bar. Site names right-aligned in a 150 px column, cut with an ellipsis.
- **The other sites**: pointing at the "other sites" bar opens a list beside it in the dialogs' look: "13 other
  sites", "123 cookies blocked today", then each site and its count, scrolling inside if long. Moving the pointer
  into the list keeps it open. Clicking or tapping the bar keeps it open; Esc or × closes it. It does not lock the
  page. Keyboard: the bar is a button that opens the same list.
- Hovering a real bar shows its readout (below); the bar's edge darkens.

**Over time**
- Period buttons: **Today, 7 days, 30 days, 90 days** (renamed from Today, Week, Month, Last 90 days). Today is by
  hour; the others by day, always drawing the full 7, 30 or 90 days (days before the first count are zero), so the
  axis matches the label.
- Straight lines from point to point (today's spline can dip below real values), a light fill under the line, 2 px
  line, round markers, a y axis with round-number ticks (0, 200, 400, 600, not 0/27/54).
- Hover: a vertical crosshair and the readout for the nearest point ("520 cookies" over "Thursday 17 December").
- "Show the numbers as a table" opens the same numbers as a table.

**Breakdown**
- The same period buttons.
- Ranked bars, one per kind counted in the period (every stored category, Third-party included), each with its share; 24 px bars, not stretched to fill (four bars stretched would be very thick). Replaces the donut,
  so Tracking and Advertising no longer share a colour: all bars share one hue and are told apart by name.
- Hover readout: "1493 cookies (48%)" over "Tracking: monitor your behavior to build advertising profiles."
- "What these kinds mean" links to Help's kinds.

**The readout** (By website and Breakdown bars, Over time points): the cards' hand-drawn edge (2 px #665747,
`#hd`), a fill lighter than the card (gradient #faeee3→#fbf3ea), the value first in bold, then its label. It is a
tooltip: it never holds the only copy of a number (the bar ends and the table view carry them).

### 4.5 Sites

One list of every site Cookie Jar treats differently, one row each, replacing Customize's two lists (Paused sites and
Per-Domain Rules) so a site never appears twice.

- Tools at the top of the card: "Find a site" (filters as you type) and "+ Add a site" (a name, then its rules).
- Tabs with counts: **All, Paused, With rules, Banners left to you.**
- A row: the site (bold, ellipsis when long), then one sentence for each thing that applies, then its buttons:
  - paused by you: "Paused by you since <date>…" — **Resume**;
  - paused automatically: "Paused automatically until <date>: <reason>." — **Resume** (as today, the same action
    as for a pause by you); a site marked as breaking repeatedly also gets **Copy report** and the line "Cookie names
    kept for a report: …", as today;
  - a reason kept while sync was full keeps today's "not synced" mark;
  - a sign-in or call hold: how long Cookie Jar stays out of the way — no button (it ends by itself);
  - banners left to you on this site: — **Turn back on**;
  - its own rules: tags ("Analytics allowed" in green, "Functional deleted" in red), then "Other kinds: as on every
    site" — **Edit rules**, **Remove**. While a pause lasts, the row says the rules wait.
- **Edit rules** opens, inside the row, one control per kind (Tracking, Ads, Analytics, Functional) with three
  choices: **As everywhere, Allow, Delete**. Each click saves. The button becomes **Done**. This replaces today's
  click-to-cycle chips.
- When the page was opened from a tab that is in the list, that row comes first, outlined in dark brown, labelled
  "the tab you came from".
- The list scrolls inside the card; tools and tabs stay put. Empty: "No sites yet" with one line on what shows here
  and how to add a site.
- The site-wide rules that lived in Customize (age rule, name patterns, history) move to Settings.

### 4.6 Settings

One card that scrolls inside, in six parts, each with a heading (Fredoka One) and one line under it. Every change
saves at once (4.2). Chrome's "Extension options" opens Settings at its first part. The separate Options page and
the full page's Settings window go away.

1. **On every site**: the popup's three switches with the popup's current labels (`CookieJarRows.ROWS`: "Auto-reject
   banners", "Block trackers & ads", "Keep site preferences"), each with a one-line description. A change here shows in
   the popup at once and the other way round. When "Apply automatically" is off, the trackers and site-preference
   switches go inactive with today's note, as in the popup. Turning one off here applies to every site and asks
   nothing (the popup's "Only this site?" question belongs to the popup, which has a site).
2. **Cookie kinds**: replaces the Simple/Advanced choice on screen; storage keeps `prefs.mode` as it is. A link
   "Choose kind by kind" opens one switch per kind, listing every category Options' Advanced list has today, in its
   order, with the locked "Always kept" rows (Necessary, Session, Authentication) shown as locked. Opening the list
   changes nothing. The switches start from what applies now (in simple mode, the values the simple switches imply),
   so nothing changes until a switch is clicked; the first change stores `mode: 'advanced'` with all kinds written.
   While the kinds are mixed, a link "Back to the simple switches" sets `mode: 'simple'` after a dialog saying which
   kinds change. The popup is unchanged (its mixed switch keeps its question).
3. **Extra rules**: "Delete cookies that last longer than <n> days" (a number and a switch; functional cookies and
   the cookies kept for sign-ins are not affected) and "Delete cookies by name" (patterns with `*`, shown as
   removable chips, "+ Add a name"), keeping all of today's behaviour: the named presets (Google
   Analytics `_ga*`, Facebook Pixel `_fbp` and the rest, each with its reason), the preview of which stored cookies a
   pattern matches before it is added, the question before deleting a name Cookie Jar keeps for sign-ins (at most 50),
   and the hint when a pattern is too broad.
4. **Automation**: "Apply automatically" (today's `autoApply`, same meaning: off, Cookie Jar deletes no cookies)
   and "Run on local development sites" (off by default). The popup's note "Apply automatically is off in Options"
   changes to "… is off in Settings" (the one popup wording change), and its link opens Settings > Automation.
5. **Backup**: Export (a .json of settings, rules and paused sites; statistics are not included) and Import (a
   dialog lists every change, with Merge or Replace for the file's paused sites, then Import or Cancel; nothing
   changes before Import).
6. **History**: "Forget…" opens a dialog saying what goes (statistics, diagnostics, automatic pauses, answered-banner
   records) and what stays (settings, rules, paused sites, and the sites where you answer banners yourself), in
   today's wording; nothing happens until confirmed.
7. **Reset** (in Backup): Options' "Reset preferences to their defaults" moves here, unchanged in effect (paused
   sites, rules, patterns and the age rule stay), behind a dialog instead of `confirm()`.

### 4.7 Help

- **Questions**: short answers that open one at a time (a `<details>` list), for example "A site looks broken. What
  do I do?", "Why are some cookies kept?", "Why did Cookie Jar pause a site by itself?", "Does anything leave my
  browser?", "What happens during a call or full screen?".
- **Kinds of cookie**: one short card per kind the classifier uses (rewritten from Home's cards, which today cover
  Session, Authentication and Third-party, not Necessary), each saying whether it is kept or deleted by default. This
  takes the place of Home's "Safe vs. Unsafe Cookies"; Home's "Tailor your cookies!" intro is dropped (the welcome and
  Settings replace it).
- **Get in touch**: "Contact us" opens the contact form in a dialog (the same form, robot check and Formspree address as today;
  "Send privately" from a report fills it in); "Open on GitHub".
- Terms of Use and Privacy Policy open from here and from the list's footer, as pages in the same frame.

## 5. Stories (laptop 1280×720 and desktop 1920×1080)

| Situation | What happens |
|---|---|
| First visit | Home shows the welcome once; "Got it" dismisses it for good. |
| From zara.com's popup, More | Home opens with This site for zara.com; the list shows "Back to zara.com". |
| From Chrome's Extension options | Settings opens at On every site. |
| Reload, or Back after moving section | The same section (and Settings part) shows. |
| Clicking the current section | Nothing happens. |
| By website with 3 sites | 3 real bars, 7 skeleton rows, the card at full height. |
| By website with 23 sites | 10 bars and "13 other sites"; hovering it lists the 13. |
| Switching By website → Over time → Breakdown | The card's size does not change. |
| A site was paused automatically | Sites shows why and until when, with Resume. |
| A site is paused and has rules | One row shows both; the rules wait. |
| 40 sites in Sites | Find filters; the tabs narrow; the list scrolls inside the card. |
| Turning off a switch in Settings | It saves; "Saved" shows; the popup shows the same. |
| Forget history / Import | A dialog in the cards' look; nothing changes until confirmed. |
| Half-screen or 200% zoom | The list becomes a top bar. |
| Keyboard or screen reader | The list first; current section announced; focus to the heading on switching; skeleton rows silent. |
| Opened with no tab behind it | No This site box, no Back link. |
| An incognito tab's More | Home's This site says only that the tab is incognito (as today). |

## 6. Constraints

- Chrome 120 or later (manifest `minimum_chrome_version`); no new permissions.
- Fonts and styles only from the extension (the CSP allows nothing else); no new dependencies.
- Statistics data as in `utils/stats.js`; By website is today only.
- Version stays 1.1.2 until the owner raises it.
- Existing deep links (`?from=`, `?panel=site`, `?panel=contact&report=1`) keep working.
- Every behaviour the full page and Options have today keeps working (paused-site actions, reports, import preview
  with Merge/Replace, Forget, sync following via `CookieJarSettings.follow`), tested by the existing e2e specs, which
  are updated for the new structure.

## 7. Left to the builder

- How the page is split into files (today `fullpage/fullpage.js` is 1594 lines and `options/` holds its own copy of
  several settings).
- The narrow-window breakpoint, the exact text of the welcome, the questions' answers and empty states (plain
  language, the popup's words where they overlap).
- How skeleton rows and the ten-row layout are drawn (canvas today, HTML/CSS in the mockups); the mockups' HTML
  approach is preferred because it gives real text and hit targets.
- Whether `options_page` becomes `options_ui` pointing at `fullpage/fullpage.html#settings` or the options file
  redirects there.

## 8. Calls made in this write-up (not asked of the owner)

A review against the code found behaviour the mockups did not show. Each is settled above so nothing is lost by
accident:
- The popup's labels stay as they are; Settings uses them (4.6.1). The one popup change is "off in Options" →
  "off in Settings" (4.6.4).
- Automatic pauses keep Resume (the mockup's "Turn back on" was wrong); Copy report and kept names only for sites
  that break repeatedly; "not synced" marks stay (4.5).
- Simple/Advanced stays in storage; the kinds list changes nothing until a switch is clicked (4.6.2).
- Cookie-name presets, the match preview, the sign-in question and the too-broad hint all stay (4.6.3).
- Reset to defaults moves to Backup, behind a dialog (4.6.7).
- Back still closes the full page (4.1); the contact form keeps its robot check (4.7).
- "Other sites" is today's named total minus the top 10, listing ranks 11–100 (4.4); every stored kind gets a
  Breakdown bar and a Help card; "Tailor your cookies!" and "Safe vs. Unsafe Cookies" leave Home (4.7).
- 7, 30 and 90 days always draw the full span (4.4).
