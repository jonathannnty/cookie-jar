'use strict';

// Global namespace for MV3 compatibility (<script src>); needs CookieJarStatus
// (utils/status-copy.js) loaded first.
// The rows the full page's Sites list draws and the counts Home shows, from the worker's
// paused-site detail (GET_PAUSES, its `sites`) and the per-site rules (`customRules.domains`).
// Pure: no DOM and no storage. Every line's words are written here; the view draws them as
// text (a site's name and a cookie's name are stored data and never reach HTML).
const CookieJarSitesModel = (() => {
  const KINDS = ['tracking', 'advertising', 'analytics', 'functional'];
  const LABELS = { tracking: 'Tracking', advertising: 'Ads', analytics: 'Analytics', functional: 'Functional' };

  // Why Cookie Jar paused or turned banners off by itself, in the words after the colon.
  const WHY = {
    'auto-reloads': 'it kept reloading right after Cookie Jar acted',
    'auto-redirect-loop': 'it kept redirecting right after Cookie Jar acted',
    'auto-banner-loop': 'its banner kept coming back',
    'auto-page-covered': 'the page looked covered after its banner was answered',
    'auto-page-locked': 'the page could not scroll after its banner was answered',
  };
  const whyOf = (reason) => WHY[reason] || 'it broke while Cookie Jar was on';

  // An end time: the clock on the same local day as now, else a short date ("27 Dec").
  function until(t, now) {
    if (Number.isFinite(now) && new Date(t).toDateString() === new Date(now).toDateString()) {
      return CookieJarStatus.clock(t, now);
    }
    return new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  }

  // Typed or pasted text as a site name to look for: no spaces or capitals, no scheme, "www.",
  // path, query, fragment or port.
  function query(text) {
    const bare = String(text == null ? '' : text).trim().toLowerCase()
      .replace(/^[a-z][a-z0-9+.-]*:\/\//, '').replace(/^www\./, '');
    const cut = bare.search(/[/?#:]/);
    return cut === -1 ? bare : bare.slice(0, cut);
  }

  const line = (key, lead, text, marks = [], actions = []) => ({ key, lead, text, marks, actions });

  // Where a name's rules stand: what the site's own rules allow or delete, in KINDS order.
  const tagsOf = (rules) => KINDS.filter((kind) => typeof (rules || {})[kind] === 'boolean').map((kind) => (
    rules[kind]
      ? { kind, text: `${LABELS[kind]} allowed`, choice: 'allow' }
      : { kind, text: `${LABELS[kind]} deleted`, choice: 'block' }));

  function build(site, entry, rules, here, now) {
    const e = entry || {};
    const auto = Array.isArray(e.auto) ? e.auto : [];
    const holds = Array.isArray(e.holds) ? e.holds : [];
    const names = Array.isArray(e.names) ? e.names : null;
    const tags = tagsOf(rules);
    const when = (t) => (Number.isFinite(t) ? until(t, now) : null);
    const out = [];
    // The one Resume goes on the first pause line, whichever kind that is.
    const resume = () => (out.some((l) => l.actions.includes('resume')) ? [] : ['resume']);

    if (e.you) {
      out.push(line('you', 'Paused by you', 'Paused by you. Cookie Jar does nothing here until you resume.',
        e.synced === false ? ['not synced'] : [], resume()));
    }
    for (const a of auto) {
      const standDown = a.kind === 'standDown';
      const lead = standDown ? 'Paused automatically' : 'Banner handling off automatically';
      const end = when(a.until);
      out.push(line(`auto-${a.kind}`, lead, `${lead}${end ? ` until ${end}` : ''}: ${whyOf(a.reason)}.`,
        a.repeat ? ['breaks repeatedly'] : [], resume()));
    }
    if (names) out.push(line('names', null, `Cookie names kept for a report: ${names.join(', ') || 'none'}`, [], ['copy-report']));
    for (const h of holds) {
      const lead = h.kind === 'signin' ? 'Signing in' : 'In a call or full screen';
      const end = when(h.until);
      out.push(line(`hold-${h.kind}`, lead, `${lead}: Cookie Jar stays out of the way until ${end || 'it ends'}.`));
    }
    if (e.bannersOff) {
      out.push(line('banners', 'Banners left to you', 'Banners left to you on this site.',
        e.bannersSynced === false ? ['not synced'] : [], ['turn-back-on']));
    }
    if (rules) {
      const text = tags.length === 0 ? 'Every kind: as on every site.'
        : tags.length < KINDS.length ? 'Other kinds: as on every site.' : '';
      out.push(line('rules', null, text, [], ['edit-rules', 'remove']));
      if (e.you || auto.some((a) => a.kind === 'standDown')) {
        out.push(line('waits', null, 'The rules wait while the site is paused.'));
      }
    }
    return {
      site,
      here: site === here,
      paused: Boolean(e.you) || auto.length > 0 || holds.length > 0,
      bannersOff: Boolean(e.bannersOff),
      rules: rules || null,
      waits: Boolean(rules) && out.some((l) => l.key === 'waits'),
      names,
      lines: out,
      tags,
    };
  }

  // One row per site that has a paused state or rules, the tab you came from first (only when
  // it is in the list), then by name in code-unit order, as the worker sorts.
  function rows(pauses, domains, { here, now } = {}) {
    const entries = new Map();
    for (const e of Array.isArray(pauses) ? pauses : []) if (e && e.site) entries.set(e.site, e);
    const rules = new Map();
    for (const d of Array.isArray(domains) ? domains : []) if (d && d.domain) rules.set(d.domain, d.overrides || {});
    const sites = [...new Set([...entries.keys(), ...rules.keys()])].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const first = sites.indexOf(here);
    if (first > 0) sites.unshift(...sites.splice(first, 1));
    return sites.map((site) => build(site, entries.get(site), rules.get(site), here, now));
  }

  function counts(list) {
    return {
      all: list.length,
      paused: list.filter((r) => r.paused).length,
      rules: list.filter((r) => r.rules !== null).length,
      banners: list.filter((r) => r.bannersOff).length,
    };
  }

  const TABS = {
    all: () => true,
    paused: (r) => r.paused,
    rules: (r) => r.rules !== null,
    banners: (r) => r.bannersOff,
  };

  // The rows whose site contains what was typed, then the tab's.
  function filter(list, { tab, query: typed } = {}) {
    const wanted = query(typed);
    const inTab = TABS[tab] || TABS.all;
    return list.filter((r) => r.site.includes(wanted) && inTab(r));
  }

  return { KINDS, LABELS, rows, until, counts, query, filter };
})();
