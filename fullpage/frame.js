'use strict';

// Global namespace for MV3 compatibility (<script src>)
// The full page's frame (spec 4.1): the list on the left (#side) and the section #main shows.
// The address says which section (CookieJarRoute): a link in the list sets it, and each
// change of it (a link, Back, a typed address) shows that section, marks its link with
// aria-current="page" and moves focus to its heading. At load the page shows the address's
// section without moving focus, and writes no address: a page opened with none keeps none.
// An address that names a part (#settings/automation, #help/kinds), at load or by any change,
// moves focus to that part's heading instead, so the next Tab goes on from there.
// A click on the link of the section shown does nothing. The section scripts say what they
// do when their section shows and hides (on), read the route (route), and keep their own
// state in the address with replace, which shows nothing. Settings marks the part it shows
// in the list (markPart).
//
// Back returns to the tab the page was opened from (?from=<tabId>), shown only then. It says
// 'Back to <site>' once This site has read the tab's site (setHere), else 'Back to your tab'
// (the tab is closed, incognito, unread or off the web), so it never names an incognito site.
const FullPageFrame = (() => {
  const { SECTIONS } = CookieJarRoute;
  // The route shown, or to be shown at load, and the tab the page came from.
  let current = CookieJarRoute.parse(location.hash, location.search);
  const { from } = current;
  // Each section's handlers ({show(route), hide()}), in the order they were registered.
  const handlers = Object.fromEntries(SECTIONS.map((section) => [section, []]));
  // The section shown; null until the first show.
  let shownSection = null;
  // The site of the tab the page came from, as This site last read it, and who follows it.
  let hereSite = null;
  const hereFollowers = [];

  // The links that name a section: the five in the list, and the legal pages in its foot.
  const links = [...document.querySelectorAll('#sections > li > a, .side-foot a')];
  const sectionOf = (link) => link.hash.slice(1);

  // Shows the route's section, and only it, marks its link, names it in the tab's title
  // ('Settings – Cookie Jar'), and shows the Settings parts only in Settings; then a question left open (#askSheet, popup/ask.js) closes, as Escape
  // closes it (it resolves null), since it was about the section left; then the handlers of
  // the section left say it hides, and the shown section's say it shows, each with the route.
  // Focus then goes to the heading of the route's part, when it names one, without
  // scrolling (the section has placed it); else, when focus says so, to the section's heading.
  function show(route, { focus }) {
    const left = shownSection;
    current = route;
    shownSection = route.section;
    for (const section of SECTIONS) {
      const el = document.getElementById(`section-${section}`);
      if (el) el.hidden = section !== route.section;
    }
    for (const link of links) {
      if (sectionOf(link) === route.section) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    const parts = document.getElementById('settingsParts');
    if (parts) parts.hidden = route.section !== 'settings';
    // The tab's title names the section, so Back's list of pages tells them apart.
    const heading = document.getElementById(`heading-${route.section}`)?.textContent;
    document.title = heading ? `${heading} – Cookie Jar` : 'Cookie Jar';
    if (left !== null && left !== route.section) {
      const question = document.getElementById('askSheet');
      if (question?.open) question.close();
      for (const handler of handlers[left]) handler.hide?.();
    }
    for (const handler of handlers[route.section]) handler.show?.({ ...route });
    const partHeading = route.part ? document.querySelector(`#part-${route.part} h2`) : null;
    if (partHeading) partHeading.focus({ preventScroll: true });
    else if (focus) document.getElementById(`heading-${route.section}`)?.focus();
  }

  // A link sets the address (a new history entry, so Back returns to the section left),
  // then shows its section at once: its show handlers see their own address, and a replace
  // they make rewrites the new entry, not the one left. pushState fires no hashchange.
  for (const link of links) {
    link.addEventListener('click', (event) => {
      // A modified click (a new tab, say) is the browser's.
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      if (sectionOf(link) === shownSection) return;
      history.pushState(null, '', link.hash);
      show(CookieJarRoute.parse(location.hash, location.search), { focus: true });
    });
  }
  // Back, Forward, a typed address or a part's link: the route it names, unless it is shown
  // already; focus to its part's heading, or with none to the section's.
  window.addEventListener('hashchange', () => {
    const next = CookieJarRoute.parse(location.hash, location.search);
    if (CookieJarRoute.toHash(next) === CookieJarRoute.toHash(current)) return;
    show(next, { focus: true });
  });
  // At load, once every section script has said what it does: focus moves only to a part
  // the address names.
  document.addEventListener('DOMContentLoaded', () => show(current, { focus: false }));

  const version = document.getElementById('fpVersion');
  if (version) version.textContent = `v${chrome.runtime.getManifest().version}`;

  // ── Back to the tab the page came from ──
  // The popup opens the full page with that tab's id (?from=<tabId>). Back focuses the
  // tab's window, makes the tab active and closes the full page; with the tab gone, it
  // only closes. It never navigates, so nothing from an incognito tab reaches another
  // window or the disk.
  const back = document.getElementById('btnBack');
  const backText = back?.querySelector('.back-text');
  const BACK_TO_TAB = 'Back to your tab';
  if (back) back.hidden = from === null;
  if (backText) backText.textContent = BACK_TO_TAB;

  async function closeFullPage() {
    try {
      const tab = await chrome.tabs.getCurrent();
      if (tab) {
        await chrome.tabs.remove(tab.id);
        return;
      }
    } catch {
      // closed below
    }
    window.close();
  }

  back?.addEventListener('click', async () => {
    if (from !== null) {
      try {
        const tab = await chrome.tabs.get(from);
        await chrome.windows.update(tab.windowId, { focused: true });
        await chrome.tabs.update(from, { active: true });
      } catch {
        // The tab is gone: Back only closes.
      }
    }
    await closeFullPage();
  });

  // The tab's site, or null when This site shows none; Back names it, and each follower
  // hears of a change.
  function setHere(site) {
    const next = typeof site === 'string' && site !== '' ? site : null;
    if (backText) backText.textContent = next === null ? BACK_TO_TAB : `Back to ${next}`;
    if (next === hereSite) return;
    hereSite = next;
    for (const follower of hereFollowers) follower(next);
  }

  // Marks the Settings part shown in the list (.cur, aria-current="location"); null marks none.
  function markPart(part) {
    for (const link of document.querySelectorAll('#settingsParts a[data-part]')) {
      const here = link.dataset.part === part;
      link.classList.toggle('cur', here);
      if (here) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    }
  }

  return {
    on: (section, handler) => { handlers[section].push(handler); },
    route: () => ({ ...current }),
    // Writes the route to the address in place of the current entry, and shows nothing.
    replace: (route) => {
      history.replaceState(null, '', CookieJarRoute.toHash(route));
      current = CookieJarRoute.parse(location.hash, location.search);
    },
    from,
    setHere,
    here: () => hereSite,
    onHere: (follower) => { hereFollowers.push(follower); },
    markPart,
  };
})();
