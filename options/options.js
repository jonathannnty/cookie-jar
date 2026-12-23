'use strict';

// Chrome's "Extension options" opens the full page's Settings. A full page already open is
// shown instead of a second one: Chrome itself looks only for a tab still at options.html.
// It keeps its ?from= and, when it is in Settings, the part it is at. With none open, or
// one that cannot be shown, this tab becomes the full page. Of several, one in this window
// comes first, then the one used last (lastAccessed, Chrome 121).
(async () => {
  const fullPage = chrome.runtime.getURL('fullpage/fullpage.html');
  try {
    const [tabs, self] = await Promise.all([chrome.tabs.query({}), chrome.tabs.getCurrent()]);
    const open = tabs.filter((tab) => tab.url?.split(/[?#]/)[0] === fullPage && tab.incognito === self.incognito)
      .sort((a, b) => (b.windowId === self.windowId) - (a.windowId === self.windowId) || (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0))[0];
    if (open) {
      const [address, hash = ''] = open.url.split('#');
      const inSettings = /^settings(\/|$)/.test(hash);
      await chrome.tabs.update(open.id, { active: true, ...(inSettings ? {} : { url: `${address}#settings` }) });
      await chrome.windows.update(open.windowId, { focused: true });
      await chrome.tabs.remove(self.id);
      return;
    }
  } catch { /* the tab closed meanwhile, or could not be shown */ }
  location.replace(`${fullPage}#settings`);
})();
