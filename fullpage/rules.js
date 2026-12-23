'use strict';

// Global namespace for MV3 compatibility (<script src>)
// The stored per-site rules (customRules), as the full page's parts that show them read and
// change them: Settings' Extra rules (the age rule and the cookie names) and Sites (the
// per-site rules). current() is what was last read or written; each load and each edit then
// tells every onChange listener, so each part draws what is stored. It follows customRules,
// so a change made elsewhere (the popup, another device by sync) shows at once.
const FullPageRules = (() => {
  // No per-site rules, no age rule, no patterns: what an install with none stored has.
  const noRules = () => ({ domains: [], maxAgeDays: null, blockedPatterns: [] });
  let rules = noRules();
  const listeners = [];
  // Each read's token: a read that an edit or a later read overtook keeps nothing.
  let reads = 0;

  const changed = () => {
    for (const fn of listeners) fn(rules);
  };

  // The per-site rules in force (CookieJarSettings.read: sync's, else an older install's
  // local copy; finding F2), or none; those shown stay when they cannot be read.
  async function load() {
    const read = ++reads;
    try {
      const stored = (await CookieJarSettings.read('sync', 'customRules')) || noRules();
      if (read === reads) rules = stored;
    } catch (e) { /* unavailable outside extension context */ }
    if (read === reads) changed();
  }

  // A change to the per-site rules: edit(rules) changes the rules stored when the write runs
  // (CookieJarSettings.write), so rules stored since the page loaded, by sync or another
  // page, are kept (finding M3). Resolves true once stored; a write that fails (sync is full,
  // say, or edit throws) changes nothing, and resolves false once the stored rules are read
  // again. Either way the parts then show what is stored.
  async function edit(change) {
    reads += 1;
    try {
      rules = await CookieJarSettings.write('sync', 'customRules', (fresh) => {
        const next = structuredClone(fresh || noRules());
        change(next);
        return next;
      });
    } catch {
      await load();
      return false;
    }
    changed();
    return true;
  }

  CookieJarSettings.follow(['customRules'], () => load());
  // The first read, once every section script has said what it draws of the rules (Home's
  // count, Settings' Extra rules and Sites): they load after this one, and DOMContentLoaded
  // comes once they have all run.
  document.addEventListener('DOMContentLoaded', () => load());

  return {
    current: () => rules,
    load,
    edit,
    onChange: (fn) => { listeners.push(fn); },
  };
})();
