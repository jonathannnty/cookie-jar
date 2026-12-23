# Cookie Jar

A Chrome extension that deletes tracking, advertising and analytics cookies and rejects cookie banners where it can, while keeping you signed in. When it isn't sure, it steps back rather than risk breaking a page.

## What it does

Cookie Jar sorts every cookie a website sets into a kind, and deletes the kinds you don't want:

| Kind | Default | What it is |
|---|---|---|
| Necessary | Always kept | Sign-in and security |
| Session | Always kept | Goes when you close the browser, or its purpose is not recognised |
| Authentication | Always kept | Keeps you signed in |
| Functional | Kept | Your choices on a site, such as language and theme |
| Tracking | Deleted | Follows you across sites |
| Advertising | Deleted | Picks and measures ads |
| Analytics | Deleted | Measures how people use a site |

"Always kept" cookies are never deleted automatically, unless you confirm a cookie's exact name in the extra rules.

It also answers the cookie banners it recognises, choosing "reject" where the banner offers it.

## Features

- **Tracker deletion:** tracking, advertising and third-party analytics cookies are deleted a few seconds after a site sets them. A site's own analytics cookies are deleted after you leave the site, or after 24 hours if you stay, because removing them mid-visit can break pages.
- **Banner rejection:** the vendored DuckDuckGo autoconsent engine (v18.14.0, about 1,600 rules) finds a banner and chooses "reject" where the banner offers it. A banner with no way to reject may be hidden, or closed with the button it has. A banner it doesn't recognise is left alone. When auto-reject is off, every banner is left for you to answer.
- **Sign-in protection:** major sign-in providers are left out entirely, and other sign-ins are recognised by the shape of their address and form. Cookie Jar then leaves that site's banners and cookies alone for about 15 minutes after the last sign-in step, one hour at most.
- **Calls and full screen:** in a tab that is in a call or full screen, Cookie Jar answers no banners and leaves the site's own cookies alone. Trackers from other sites may still be deleted.
- **Automatic pause:** if a site keeps reloading or redirecting right after Cookie Jar acts, Cookie Jar pauses itself there and says so.
- **Pause and Snooze:** pause one site, or snooze Cookie Jar everywhere for 1 hour, 3 hours or until tomorrow. Both work at once.
- **"Something broken?":** pauses the site, offers a reload, and helps you report it. Nothing is sent until you choose to.
- **Badge:** the number of cookies deleted for the current page's site and the sites embedded in it, or `!` when Cookie Jar paused itself there or the tab needs a reload.
- **The full page:**
  - **Home:** what Cookie Jar is doing on the site you came from, and today's numbers.
  - **Statistics:** by website (today), over time, and by kind, for up to 90 days, with a CSV download.
  - **Sites:** every site treated differently, with rules for that site's own cookies.
  - **Settings:** the switches, one switch per kind, extra rules (trackers that last too long, or cookies by name), backup and history.
  - **Help:** common questions, the kinds of cookie, and the contact form.

## Privacy

Cookie Jar has no servers and sends nothing on its own. Settings, rules, paused sites and the sites where you answer banners yourself are kept in Chrome's sync storage, so Chrome copies them to your Google account when sync is on. Statistics and history stay in the browser. See the [Privacy Policy](docs/privacy.html).

## Installation (developer mode)

Needs Chrome 120 or later.

1. Clone or download this repository.
2. Open `chrome://extensions` in Chrome.
3. Turn on **Developer mode** (top right).
4. Click **Load unpacked** and select the repository folder.

The files in `vendor/` are committed, so no build is needed. To rebuild them, run `npm install` and `npm run build`. CI fails if the rebuilt files differ from the committed ones.

## Project structure

```
manifest.json          MV3 manifest: permissions and content scripts
background.js          Service worker entry: registers the listeners
worker/                Service worker modules: cookies, banner engine, pauses, holds, statistics, reports
content.js             Content script: sign-in, call and page checks
utils/                 Shared logic, mostly pure: classifier, rules, policy, sign-in detection, statistics
popup/                 Toolbar popup
fullpage/              The full page: Home, Statistics, Sites, Settings and Help
options/               Chrome's "Extension options": opens the full page's Settings
icons/, styles/        Icons, shared styles and fonts
figma/                 Artwork used by the pages
data/                  Sign-in provider list and its sources
vendor/                Bundled autoconsent engine and rules, and tldts
src/                   Build entries for vendor/
scripts/               Build, packaging, smoke test and sign-in list tools
test/                  Unit tests; test/e2e/ holds the browser tests
docs/                  Privacy Policy (published with GitHub Pages), user stories and design docs
store-listing.md       Chrome Web Store text
```

## Testing

```bash
npm install
npm test                           # unit tests

npx playwright install chromium    # first run only
npm run test:e2e                   # browser tests, on local pages
npm run smoke                      # loads the extension and tries a few real sites
npm run test:integration           # visits 22 popular sites and reports banners still showing
```

CI runs the build check, the unit tests, the packaging and the browser tests on every pull request, and on pushes to `master` and `feat/` branches. `npm run package` writes the Web Store zip to `dist/`.

## Acknowledgements

- **[DuckDuckGo autoconsent](https://github.com/duckduckgo/autoconsent)** (v18.14.0), vendored in `vendor/autoconsent/` under the [Mozilla Public License 2.0](vendor/autoconsent/LICENSE).
