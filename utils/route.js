'use strict';

// Global namespace for MV3 compatibility (<script src>)
// The full page's address (the redesign's router). Pure: the page scripts read the address
// through parse and write it through toHash; nothing here touches window or history.
//   #section[/view[/period]]   Statistics (a period only for Over time and Breakdown)
//   #section[/part]            Settings and Help
// Deep links that predate sections keep working when the address has no known section:
// ?panel=site is Home with the site panel, ?panel=contact&report=1 is Help with the report
// (a plain ?panel=contact is nothing). ?from=<tab id> is the tab the page was opened from.
const CookieJarRoute = (() => {
  const SECTIONS = ['home', 'statistics', 'sites', 'settings', 'help', 'terms', 'privacy'];
  const PARTS = {
    settings: ['on-every-site', 'cookie-kinds', 'extra-rules', 'automation', 'backup', 'history'],
    help: ['questions', 'kinds', 'contact'],
  };
  const VIEWS = ['by-website', 'over-time', 'breakdown'];
  const PERIODS = ['today', '7-days', '30-days', '90-days'];
  // By website has no period.
  const HAS_PERIOD = ['over-time', 'breakdown'];

  const parse = (hash, search) => {
    const params = new URLSearchParams(search || '');
    const fromText = params.get('from');
    const from = fromText !== null && /^\d+$/.test(fromText) ? Number(fromText) : null;
    const [name, second, third] = String(hash || '').replace(/^#/, '').split('/');

    if (!SECTIONS.includes(name)) {
      if (params.get('panel') === 'site') return { section: 'home', site: true, from };
      if (params.get('panel') === 'contact' && params.get('report') === '1') {
        return { section: 'help', report: true, from };
      }
      return { section: 'home', from };
    }

    const route = { section: name };
    if (name === 'statistics' && VIEWS.includes(second)) {
      route.view = second;
      if (HAS_PERIOD.includes(second) && PERIODS.includes(third)) route.period = third;
    } else if (PARTS[name] && PARTS[name].includes(second)) {
      route.part = second;
    }
    route.from = from;
    return route;
  };

  const toHash = (route) => {
    const pieces = [route.section];
    if (route.section === 'statistics' && VIEWS.includes(route.view)) {
      pieces.push(route.view);
      if (HAS_PERIOD.includes(route.view) && PERIODS.includes(route.period)) pieces.push(route.period);
    } else if (PARTS[route.section] && PARTS[route.section].includes(route.part)) {
      pieces.push(route.part);
    }
    return '#' + pieces.join('/');
  };

  return { SECTIONS, PARTS, VIEWS, PERIODS, parse, toHash };
})();
