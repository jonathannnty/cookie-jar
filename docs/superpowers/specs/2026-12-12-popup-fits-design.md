# The popup fits: one line for the site, the rest on the full page

Date: 2026-12-12. Branch: `feat/do-no-harm` (local). Amends the do-no-harm spec
(`docs/superpowers/specs/2026-12-04-do-no-harm-design.md`, section 5.9) and stories G1, G5, G6 and G7
(`docs/user-stories.md`).

## 1. Why

The owner, testing the extension by hand on 2026-12-12, opened the popup on a site they had paused and
found the jar's body scrolling. Their words: "My primary concern is that the container becomes scrollable
when I'd prefer it not be." In that state the status area said:

```
Paused on zara.com [Resume]                                Something broken?
Banners left to you on all sites
Trackers are not deleted on any site (your settings) [Turn on]
Cookie Jar answered the banner here (rejected, 12 Dec) [Choose again on this site]
```

They want lines about this site, such as "Paused on <site>" and "Cookie Jar answered the banner here", to
stay in the popup. Lines that come from their settings belong on the full page, which the popup's ⤢
button opens.

They also found that the question that follows "Choose again on this site" ("Banners on … are left to you
now. … Reload the page …", with Reload page and Done) does not look like the rest of the popup. Its
buttons and colours should match the popup's: the hand-drawn look.

Measured in the test browser at the popup's 374×353 size (evidence in
`.superpowers/sdd/2026-12-05-do-no-harm-phase-2/popup-pass-2-recon/`):
- In the owner's state the body scrolls 34 px, and Snooze is pushed out of view. Without the two settings
  lines it fits, with 8 px between the three rows.
- The scrolling is not only about those lines. With one note under it, an automatic pause scrolls on its
  own:
  - 12 px for "page reloaded repeatedly" and for "site kept redirecting";
  - 46 px for "site kept redirecting" with its third button, "Clear this site's cookies and reload (signs
    you out)";
  - 28 px for either in incognito;
  - 10 px for a sign-in hold.
- The rows' spacing is what gives way first. The three rows share about 92 px with the status area, so
  the space between them is roughly (92 − status height) ÷ 3. A 68 px status area leaves 8 px; 84 px
  leaves 3 px.

## 2. Goals, non-goals, anti-goals

**Goals**
- At normal zoom the popup's body never scrolls, in any state, and the three rows keep at least 8 px
  between them.
- The popup keeps what matters about this site: what Cookie Jar is doing here, the buttons that change
  it, and one note, such as the answered banner with Choose again.
- Nothing about the site is lost. When the popup leaves something out, it says so with a "More" link,
  and More leads to all of it: every reason, every button, every note, and the settings lines.
- The popup's sheets and questions look like the rest of the popup: pill buttons with the hand-drawn
  outline, in the popup's colours.

**Non-goals**
- The policy, its reasons, their order (spec 5.3) and what each action does stay as they are. This
  changes where things show, not what they do.
- The full page's organisation and navigation are a separate design, which comes next (the owner,
  2026-12-12). It decides where the "This site" view (section 5.4) lives for good, and what it is
  called.
- The 374×353 size, the rows, Snooze, the header and the alignments the owner set on 2026-12-10 stay.
  One wording moves: an inactive row's note takes the place of its "all sites" (5.2).

**Anti-goals** (failures even if the popup fits)
- A reason or note left out with no sign that more applies.
- A reason's words cut off mid-sentence. Only a site's name may be shortened, and its full name stays
  available.
- Anything from an incognito tab shown in a regular window (stories H3 and H8).
- "Clear this site's cookies and reload" anywhere without its warning "(signs you out)".
- Rows squeezed together, as in the owner's state, where they were 1 px apart.

## 3. Constraints

- The jar is an image of fixed size: the popup is 374×353 and cannot grow (spec 5.9). At 200% zoom the
  popup reflows within Chrome's limit, and there it may scroll (G5). The no-scroll goal holds at every
  zoom at which the popup keeps its size, which is 100% to about 160%.
- The owner's alignments from 2026-12-10 stay:
  - the status dot starts at x = 44, level with the switches;
  - "Something broken?" ends at x = 330, level with the ⓘ buttons;
  - Snooze starts at x = 44.
- Incognito runs in Chrome's "spanning" mode. The full page never loads in incognito, so it opens in a
  regular window, and it must show nothing of an incognito tab (spec 5.9 "Back", stories H3, H8).
- Every message the popup sends from a status button is one the full page may send too. The worker
  takes them from any extension page (`fromExtensionPage`, `worker/messages.js`).
- Settings writes re-read storage first (`CookieJarSettings.write`, D-26).
- Tests run with no network. Browser (e2e) runs go one at a time, and only with at least 4 GB of memory
  free (the owner, 2026-12-09).

## 4. Approaches

The owner chose between two, on 2026-12-12:
- **A. Take out only the two settings lines.** This fixes the state the owner saw, but automatic pauses
  still scroll by 10 to 46 px.
- **B. A fixed budget for the status area.** The popup shows one line for the site, at most two buttons
  and one note. Anything more goes to a "This site" view on the full page, which has every button, and
  the popup links to it. It never scrolls, but it is more work. **The owner chose B ("Go with B").**

Also weighed and dropped:
- Smaller type or tighter spacing: the owner asked for more space between the rows on 2026-12-10.
- A taller popup: the jar image is fixed.
- Letting the status area expand in place: that brings the scrolling back.

## 5. Design

> **Note, 2026-12-22 (the owner's request):** "Something broken?" moved from the right of the status
> line's first line to the jar's last line, beside Snooze: level with it, at the right, ending at
> x = 330, after Snooze in focus order. The status text now has the line's whole width (no hidden twin).
> Keep paused left the popup: an automatic pause's row shows Turn back on alone (with More as before),
> since doing nothing already keeps the site paused. It is neither a button nor a reason for More. Where
> 5.1 and 5.2 below say otherwise, this note wins.

### 5.1 What the popup's status area shows (the budget)

From the worker's status (`GET_SITE_STATUS`, unchanged), the popup shows:

1. **One reason.** This is the first reason in the policy's order that is not a settings reason. The
   settings reasons are `banners-off-by-you` and `cookies-off-by-you` (5.5). With no other reason, the
   line says "Active here", and the dot keeps the decision's colour, as today (an amber dot while banners
   are off).
2. **At most two buttons:** that reason's actions, the main one first, as today. Keep paused still goes
   once clicked in this popup session. "Something broken?" is never a button here: it is the link on the
   right. The popup never offers "Clear this site's cookies and reload (signs you out)". That action
   signs people out, so it goes where it has room for its warning: the This site view (5.4). No reason
   then has more than two buttons in the popup; "at most two" is the rule should one ever gain more.
3. **At most one note:** the first in the worker's order (spec 5.9): banner left alone, answered,
   no banner came back, also holding, incognito reset. The answered note keeps its words and its "Choose
   again on this site".
4. **"More"**, a link like "Something broken?" (underlined, muted), shown when the popup leaves out
   anything about the site:
   - another reason;
   - an action it does not offer;
   - another note.

   The settings reasons and their Turn on never count: the rows show those settings, and the This
   site view's "Your settings" (5.4) has their buttons.

   Its visible text is "More", and its accessible name is "More about this site" (my call). It follows
   the reason's buttons on the same line. Section 5.4 says where it leads.

A pure function decides what the popup shows: which reason, which buttons, which note, and whether More
shows. It sits in `utils/`, where unit tests can cover every combination. `renderStatus` in
`popup/popup.js` draws what it returns.

### 5.2 How it fits (the guarantee)

- "Something broken?" stays where the owner put it: on the right of the first line, ending at x = 330.
  The reason's words, its buttons and More flow around it, so the lines under it use the whole width
  (a CSS float, my call). Today the first row keeps to its narrow column for all of its lines.
- The reason, its buttons and More take at most two lines. The note takes at most two.
- **The rows keep their height.** While "Apply automatically" is off, the trackers and site-preference
  rows are inactive. Today each then gains a third line, "Apply automatically is off in Options": 14 px
  more per row. The builder check measured the result, the settings lines already out of the status line:
  - "Paused on zara.com [Resume]" with the answered note scrolls 6 px, with the rows 1 px apart;
  - "Active here" with the answered note leaves the rows 5 px apart.

  So on an inactive row the note takes the place of "all sites", on one line (my call). The row stays
  two lines, as an active row is. Its switch is still described by both: the scope and the note.
- The popup's wording changes only where its two lines need it, in the eight ways of 5.3: shorter
  words for four reasons (for one of them only in incognito), a shorter incognito suffix and sign-in
  button, shortened site names, and at most two sites in "Also holding", then "and N more".
- A site name is shortened in the middle, around an ellipsis, so the end of the name stays. In the
  popup a name over 30 characters keeps its first 11 and last 18 characters. In the status row and its
  note, a name still wider than its room keeps fewer of each, about 11 to 18, until it fits: 176 px of
  the status font in a regular window, 114 px in incognito. That room is about 6 px under the most a
  name can take on a line of its own with Resume and More after it (about 182 px; in incognito, with
  " (incognito)" too, about 120 px). Its full name stays in the text that screen readers read, in the
  site bar's title, and in the This site view. The same applies to the sites in "Also holding".
- **The guarantee is a test** (5.8). It covers every reason, in a regular and an incognito tab, with the
  widest whole site name that fits that room and a 63-character one of the widest character a host name
  can have; with no note and with each kind of note, the answered note on its widest date; with More
  and without it; with the rows active and inactive; and with each of the two one-time notices, the
  first-open notice and the banners notice, in place of the rows.
  In each case the popup's body does not scroll, the rows are at least 8 px apart (while they show),
  nothing overflows sideways, and the owner's alignments hold. If a case fails, the builder shortens
  that case's popup wording, and lists each change for the owner.

Sketch of the heaviest common state, an automatic pause seen for the first time with the answered note:

```
┌──────────────────────────────────────────────┐
│ Cookie Jar                             [⤢]   │
│ zara.com · 1 cookie                     [▶]  │
├──────────────────────────────────────────────┤
│ ● Paused here: site kept   Something broken? │
│   redirecting [Keep paused] [Turn back on] More │
│   Cookie Jar answered the banner here        │
│   (rejected, 12 Dec) [Choose again on this site] │
│ (choc)        Auto-reject banners        ⓘ   │
│ (red velvet)  Block trackers & ads       ⓘ   │
│ (matcha)      Keep site preferences      ⓘ   │
│ [Snooze…]                                    │
└──────────────────────────────────────────────┘
```

### 5.3 Popup wording that changes

The popup says less only where its two lines need it. The full wording stays everywhere else: in the
This site view, the toasts ("Done. Still applies: …"), the toolbar title and the full page's list of
paused sites.

| Where | Today | In the popup |
|---|---|---|
| `auto-reloads` | "This site broke while Cookie Jar was on: page reloaded repeatedly" | "Paused here: page kept reloading"; incognito "Paused here: kept reloading (incognito)" |
| `auto-redirect-loop` | "This site broke while Cookie Jar was on: site kept redirecting" | "Paused here: site kept redirecting"; incognito "Paused here: kept redirecting (incognito)" |
| `auto-banner-loop` | "Banner handling off here: banner kept returning" | the same; incognito "Banner handling off: banner kept returning (incognito)" |
| `signin-page` | "Sign-in page: Cookie Jar stays out of the way" | "Sign-in page: staying out of the way", in every window |
| incognito suffix | " (this incognito session)" | " (incognito)" |
| button for `not-signing-in` | "Not signing in? Turn back on here" | "Not signing in? Turn back on" |
| a site name over 30 characters, or wider than its room in the status row and its note (176 px of the status font; 114 px in incognito) | the full name | over 30 characters, its first 11 and last 18 characters around "…"; wider than its room, fewer of each, about 11 to 18, until it fits |
| "Also holding" | every site | at most two sites, then " and N more" |

The fit test (5.8) found that the first two rows and the incognito suffix were not enough: the incognito
forms of the three automatic reasons and the sign-in page's wording are shorter again, so they fit in two
lines. Everything else keeps its words, the answered note included. Measured widths of every text, label and
note are in `popup-pass-2-recon/widths.json`.

### 5.4 Where More leads: the "This site" view

**Regular tab.** More opens the full page in a new tab, as ⤢ does, at its This site view:
`fullpage/fullpage.html?from=<tabId>&panel=site`. The view's heading takes focus.

It opens the way the report's tabs open (spec 5.10, `placeFor` in `worker/report.js`): in front, except
while the tab is in a call or its window is full screen. Then it opens behind, and the popup says so: "The
full page opened in a new tab." That rule exists for stories A4 and A7: an exam can record a tab switch,
even one the person chose. The status cannot tell when this applies, because "Not in a call?" hides the
reason while the call goes on. So the worker opens the tab: it alone knows. ⤢ follows the same rule
(my call, for the same reason). For an incognito tab, ⤢'s page opens in a regular window, as today, in
front or behind by the same rule.

**Incognito tab.** The full page cannot show it, so More opens the same view as a sheet inside the popup,
in the sheet look of 5.6. It has a Close button. Escape closes it, and focus goes back to More. If its
content is ever taller than the popup, the sheet scrolls inside itself; the popup's body never does.

**The view** (both places, drawn by one shared renderer):
- Heading: "This site: zara.com" (the next design may rename it).
- Every reason that applies, top first, in its full wording (`CookieJarStatus.text`, with `others` when
  more than one shows). Each has all its buttons, "Clear this site's cookies and reload (signs you out)"
  included. Two are left out: Keep paused, which only closes the popup's notice, and Something broken?,
  which is the popup's. A button that would do what one above it does shows only there, as the popup's
  rule says today.
- "Your settings", after the site's reasons, each line with a Turn on, so every line in the view has an
  action, as every state in the popup has (D-14):
  - `banners-off-by-you`, "Banners left to you on all sites": Turn on turns Auto-reject banners on
    everywhere. It is the same write as the popup's switch (`CookieJarRows.withChange('banners', true)`),
    so it is a new button, not a new behaviour (my call).
  - `cookies-off-by-you`, "Trackers are not deleted on any site (your settings)": Turn on, as today. It
    turns "Apply automatically" back on when that is off, else the trackers row.

  These settings apply to every site and say nothing about the tab. So "Your settings" shows for every
  tab the view can be about: an incognito tab, a closed tab and a page that is not a web page too.
- Every note, with its button: "Choose again on this site" on the answered note.
- What an action did shows in a status line in the view: "Done.", "Done. Still applies: …" (settings
  reasons left out, 5.5), or the full page's "not saved" message. Each button sends the message the
  popup's does (`popup.js` `ACTIONS`). Choose again then asks the popup's question ("Banners on … are left
  to you now. Reload the page to answer its banner yourself.", Reload page / Done). On the full page it
  asks in the full page's own modal look.
- It reads the status again whenever the popup would show something new:
  - a change to the stored keys the popup and the paused list follow;
  - the snooze;
  - the tab navigating or finishing loading;
  - the next end time it shows.

  A read with no popup session token marks an automatic pause as shown (`shownOf`). That is right: the
  person has now seen it.
- **The tab is gone:** "The tab you came from is closed." **It is incognito:** "The tab you came from is
  in an incognito window. What Cookie Jar does there shows only in that window's popup." The view names
  no site and shows none of the tab's reasons or notes. **Not a web page:** that reason ("Cookie Jar
  doesn't run on this page"), under the heading "This tab". In all three, "Your settings" still shows.
  **No `from`:** the full page opened from Options or a bookmark shows no This site view.

**Its place on the full page, until the full page's redesign decides:** the first card on Home. It shows
whenever the page has a `from` tab, whether opened by ⤢ or by More. `panel=site` scrolls to it and
focuses its heading.

### 5.5 The settings lines leave the popup

- The popup's status line never shows `banners-off-by-you` or `cookies-off-by-you`. The rows below show
  those settings: Auto-reject banners off; Block trackers & ads off; or, while "Apply automatically" is
  off, the trackers and site-preference rows inactive, with "Apply automatically is off in Options" under
  them (existing behaviour).
- The This site view lists both, in words, each with Turn on (5.4).
- After a status action, the popup's toast ("Done. Still applies: …") leaves them out too, for the same
  reason (my call).
- The toolbar title (`action.setTitle`) is unchanged.

### 5.6 The popup's sheets and questions, in the hand-drawn look

This covers every sheet and question in the popup:
- "Something broken?";
- "Report this site";
- the questions (`popup/ask.js`): Choose again's reload question, "Only this site? Pause here instead.",
  the mixed row and the split-view choice;
- the incognito This site sheet;
- the one-time notices' buttons.

The changes:
- **Buttons** (`.btn`, `.btn-save`, `.btn-cancel`) become the popup's pills, the same as the status
  buttons (`.status-action`), at the sheets' larger size:
  - shape: fully rounded, with the hand-drawn outline (an `::after` border, 1px `#665747`,
    `filter: url('#hd')`);
  - main: `#8B5A2B` (`--c-primary`) with white text, `#7B4B1F` on hover;
  - others: `#EDE0C8` with `#4A3018` text, `#E4D3B4` on hover;
  - no drop shadow and no fade on hover;
  - focus rings and the report's disabled state stay.
- **Sheets** take the card look of the popup's notices (`.notice`): rounded corners, the hand-drawn
  outline and a cream fill. Titles use the notices' display font and colour. The footer's straight
  divider goes.
- Wording, button order and keyboard behaviour stay as they are.
- Before and after screenshots of each go to the owner (5.8).

### 5.7 Spec and story changes, made in the same work

- **Spec 5.9**, status line (D-14): the popup shows the top reason, at most two of its buttons and one
  note, plus More when it leaves anything out. The This site view shows everything. The reasons table
  gains the popup wordings of 5.3. It marks the two settings reasons "This site only", and "Clear this
  site's cookies and reload" "This site only". The sketch, the notes list, the incognito line and the
  "Something broken?" sheet's description change to match. The full page's list gains the This site view.
  Header changes: an inactive row's note takes the place of "all sites". ⤢ and More open the full page by
  the report's placement rule (5.4).
- **Spec section 8:** D-14 is amended by the owner's choice of 2026-12-12.
- **Stories:**
  - G1: the popup names what applies first; the This site view lists each reason with its action.
  - G5: the popup never scrolls at normal zoom.
  - G6: the popup shows the top reason and says when more applies; the This site view shows every
    reason; each action still says what still applies.
  - G7: the rows say that tracker deletion is off, and the This site view says it in words. "With 'Apply
    automatically' off, the popup never says it is deleting trackers" still holds.

### 5.8 Tests

- **Unit** (`npm test`): the budget function (5.1) for every reason, every pair of reasons, each note
  kind and the More rule; the popup wordings (5.3); the settings reasons never chosen for the popup;
  site-name shortening.
- **E2e, the fit matrix** (new): the cases of 5.2, the inactive rows and the two notices included. It
  stubs `GET_SITE_STATUS` in the worker, as the existing `popup-unhandled-action` test does, and
  measures the popup at 374×353. It finds its widest cases in the popup's own fonts, by canvas: the
  widest character a host name can have, the widest whole name that fits the room of 5.2, the widest end
  time and the widest answered date of a year.
- **E2e, This site:**
  - More on a regular tab opens the full page with every reason, button and note;
  - Resume, Clear this site's cookies and reload, and Choose again (with its question) do there what
    they do in the popup;
  - a closed tab and an incognito tab show what 5.4 says: the incognito case names no site, and both
    still show "Your settings";
  - each Turn on under "Your settings" writes what the popup's switch, or today's Turn on, writes;
  - More on an incognito tab opens the sheet;
  - during a call, and in a full-screen window, More and ⤢ open the full page behind the tab, and the
    popup says so.
- **E2e, look:**
  - the sheets' and questions' buttons are pills with the hand-drawn outline (computed styles);
  - keyboard behaviour is unchanged (Escape, Tab order, focus going back);
  - before and after screenshots of each sheet and question, for the owner.
- Existing tests that expect several reasons or the settings lines in the popup move to the This site
  view, or change to the new rule.

## 6. Left to the builder

- Exact CSS values. More's exact styling, within 5.1.
- Module names, and how the shared renderer is split between the popup and the full page.
- The full page's modal for Choose again's question, in that page's existing modal look.
- Further popup wording, only if the fit matrix fails a case; each change listed for the owner.
