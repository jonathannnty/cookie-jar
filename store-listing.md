# Cookie Jar — Chrome Web Store Listing

*This text describes the version after 1.1.2. Paste it into the Developer Dashboard when that version is submitted, not before: 1.1.2 behaves differently.*

## Short Description
*(132-character limit — appears in search results)*

Deletes tracking and advertising cookies and rejects cookie banners where it can, while keeping you signed in. No accounts.

---

## Full Description

Cookie Jar puts you in control of what websites store in your browser, without breaking the sites you rely on.

Websites set dozens of cookies. Some keep you signed in and remember your choices. Others follow you across the web and feed advertising networks. Cookie Jar sorts them out and deletes the ones you don't want. It also answers cookie banners for you, choosing "reject" where the banner offers it.


WHAT IT DOES

- Deletes trackers
Tracking, advertising and third-party analytics cookies are deleted a few seconds after a site sets them. A site's own analytics cookies are deleted after you leave the site, or after 24 hours if you stay, because removing them mid-visit can break pages.

- Rejects cookie banners
When Cookie Jar recognises a banner, it chooses "reject" where the banner offers it. It uses the open-source DuckDuckGo autoconsent engine and about 1,600 rules that ship inside the extension. Some banners offer no way to reject: those may be hidden, or closed with the button they have. A banner Cookie Jar doesn't recognise is left for you to answer. You can turn this off for one site or for all of them.

- Keeps you signed in
Cookies that keep you signed in or keep a site secure are kept. When Cookie Jar recognises a sign-in, it leaves that site's banners and cookies alone for about 15 minutes after the last step, one hour at most.


IT STEPS BACK WHEN IT MATTERS

- Calls and full screen
While a tab is in a call or full screen, Cookie Jar answers no banners there and leaves that site's own cookies alone. Trackers from other sites may still be deleted.

- Sites that misbehave
If a site keeps reloading or redirecting right after Cookie Jar acts, Cookie Jar pauses itself there and tells you why.

- Pause and Snooze
Pause one site, or snooze Cookie Jar everywhere for 1 hour, 3 hours or until tomorrow.

- "Something broken?"
It pauses the site and offers to reload it. If you want, you can report the problem. You see the whole report first, and nothing is sent until you choose to.


KINDS OF COOKIE

- Necessary: sign-in and security. Always kept.
- Session: goes when you close the browser, or its purpose is not recognised. Always kept.
- Authentication: keeps you signed in. Always kept.
- Functional: your choices on a site, such as language and theme. Kept unless you turn it off.
- Tracking: follows you across sites. Deleted by default.
- Advertising: picks and measures ads. Deleted by default.
- Analytics: measures how people use a site. Deleted by default.

Cookies marked "always kept" are never deleted automatically, unless you confirm a cookie's exact name.


SEE IT AND TUNE IT

- Statistics
See how many cookies were deleted: by website for today, and over time or by kind for up to 90 days. Download the daily counts as a CSV file. Statistics keep site names for one day only.

- Sites
See every site you treat differently in one list. Allow or delete a single site's own tracking, advertising, analytics or functional cookies.

- Extra rules
Delete tracking, advertising and analytics cookies that last longer than a number of days you choose, or delete cookies by name, with patterns such as _ga*. Cookies kept for sign-in, security or the session, and cookies Cookie Jar doesn't recognise, are not affected unless you confirm an exact name.

- Backup
Export your settings to a file and import them on another computer. You see what would change before anything does.

- Badge
The toolbar icon shows how many cookies were deleted for the current page's site and the sites embedded in it. It shows ! when Cookie Jar paused itself there or the tab needs a reload.


PRIVACY

Cookie Jar has no servers of its own and sends nothing on its own. It has no analytics, no crash reporting and no advertising.

Your settings, rules, paused sites, and the sites where you answer banners yourself are kept in Chrome's sync storage. If Chrome sync is on, Google copies them to your Google account and your other devices. Statistics and history stay in this browser, and you can clear them at any time.

To answer a banner, the bundled rules may check the page and its cookies, including their values, to see whether a choice was made. Cookie values are never stored or sent.

Something reaches us only if you send it: through the contact form, which is delivered by Formspree, or as a report you open on GitHub, which is public.


PERMISSIONS EXPLAINED

- cookies: to read cookie details and delete the cookies you don't want
- access to websites: to do that, to answer banners, and to notice sign-ins, calls and pages that broke, on the sites you visit
- tabs and activeTab: to know which site is open, so your rules apply to the right one
- storage: to save your settings, rules and statistics
- scripting: to answer cookie banners, and to start or undo Cookie Jar's own work in open tabs
- webNavigation: to act as pages load, and to notice sign-ins and redirects

Cookie Jar does not read your Chrome history or record what you type into websites. To avoid interrupting a sign-in, it checks whether a password box is filled in, but never stores or sends what is in it.


No accounts. No subscriptions. Just a cookie jar that keeps the right cookies in and the wrong ones out.

---

## Permission Justifications
*(paste into Developer Dashboard → "Privacy practices" → each permission's justification box; all are within the 1,000-character limit)*

**cookies**
The cookies permission is the core of this extension. It reads the cookies of the sites the user visits, classifies them by kind (necessary, session, authentication, functional, tracking, advertising, analytics), and deletes the kinds the user has chosen to delete. It listens to cookies.onChanged so that new tracking and advertising cookies are deleted a few seconds after they are set. A site's own analytics cookies are deleted after the user leaves the site, or after 24 hours of a continuous visit.

**activeTab**
Used when the user opens the popup, to read the URL of the active tab so the popup can show that site's status and cookie count and apply the user's rules for that site.

**storage**
Stores the user's preferences, custom rules, paused sites and the sites where the user answers banners in chrome.storage.sync, and daily counts, automatic pauses and records of sites that broke, answered-banner records, the snooze, and any pause that did not fit in sync in chrome.storage.local. Data about incognito browsing is kept only in chrome.storage.session, which is not written to disk. The extension sends none of this to the developer on its own.

**tabs**
Used to read tab URLs, so that the user's rules, pauses and holds apply to the right site, to show the deleted-cookie count in the toolbar badge, to open the welcome page after a first install and the full page when asked, to reload a tab when the user asks, and to return the user to the tab they came from.

**scripting**
Used by the automatic banner rejection. chrome.scripting.executeScript runs a fixed set of functions, bundled inside the extension, in the page (world: 'MAIN'), so the engine can read the page's consent API and its stored consent choice (cookies and local storage), and apply the choice. It also puts the extension's own bundled content scripts into open tabs where they are not running, such as after an install or update, and removes the styles the engine or an older version added when the extension pauses, holds still, is turned off or updates. No remote or dynamically fetched code is ever executed.

**webNavigation**
Used to know when a page or frame starts, commits and finishes loading, so the extension can apply the user's rules for that page, recognise a sign-in or a redirect in progress and hold still during it, delay deletions while a page is loading, notice when the user has left a site so its analytics cookies can go, and notice a page that keeps reloading or redirecting so it can pause itself there.

**host permissions (&lt;all_urls&gt;)**
Required so the extension can read and delete cookies, and recognise and reject cookie banners, on any website the user visits, not just a predetermined list. The extension's page script also notices sign-in forms, calls, full screen and pages that broke, so the extension can hold still; it does not record what is typed. Cookie processing happens on the device, and the extension sends no cookie data on its own.

**Are you using remote code?** — **No.** All logic ships inside the package: the consent engine's helpers are a fixed, bundled set of functions and the consent rules are bundled JSON. Nothing is fetched from a remote source and executed.
