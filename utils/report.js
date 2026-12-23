'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// The broken-site report (spec 5.10; stories F3, F7, M7). Pure: the worker (CJReport) loads
// it, and builds every report text and link the popup shows or opens. A tab's diagnostics, as
// CJReport keeps them ({events, counts, names}), become the report's fields: {title, site,
// version, whatHappened, diagnostics}.
// - The site is a registrable domain or an IP address, as CookieJarSite.siteOf gives it, and
//   only when the person leaves it ticked; anything else in its place (a URL, a path) is left
//   out. No path, query or cookie value is ever read. Left out, nothing else names it either
//   (F3): an engine rule shows by name only when it is a well-known consent platform's
//   (PLATFORMS), else as "unnamed rule", for hundreds of rules are named after the one site
//   they are for (amex, burpee.com). A rule or a cookie name ("site-specific name") with the
//   site in it is left out too (namesSite).
// - The diagnostics are plain text: the events, each with its time since the first; then the
//   deletions of the last 10 minutes, by category and by rule; then, only when the person
//   ticks the box, at most 40 cookie names, last. Each name is reduced to [A-Za-z0-9_.-] and
//   40 characters, and every word an event names is reduced the same way (runs of other
//   characters become '-'), so nothing in the diagnostics can close their code block or
//   start a line of markdown.
// textOf gives the text the preview shows, and Copy and the private route carry; buildUrl
// the link to the GitHub issue form, 6,000 characters at most as the browser opens it, the
// diagnostics cut first, then what happened, each ending in "[truncated]".
const CookieJarReport = (() => {
  const ISSUE_URL = 'https://github.com/jonathannnty/cookie-jar/issues/new?template=broken-site.yml';
  // The link's length at most, as opened (encoded).
  const MAX_URL = 6000;
  const MAX_NAMES = 40;
  const NAME_CHARS = 40;
  // What happened is kept to its first 1,000 characters (code points), as the popup's box takes.
  const MAX_WHAT = 1000;
  const TRUNCATED = '[truncated]';
  const NOT_INCLUDED = '(not included)';
  const NOT_GIVEN = '(not given)';
  // What a rule or a cookie name that would name a site left out shows as.
  const UNNAMED_RULE = 'unnamed rule';
  const SITE_NAME = 'site-specific name';
  // The engine's rules for consent platforms many sites use, in lower case: their names say
  // nothing about the site. A new rule of the engine's is unnamed until it is added here.
  const PLATFORMS = new Set([
    'admiral', 'appconsent', 'appconsent legacy', 'axeptio', 'axeptio-tcf', 'bigid', 'borlabs', 'cc_banner', 'civic-cookie-control',
    'complianz banner', 'complianz categories', 'complianz notice', 'complianz opt-out', 'complianz optin', 'consentmanager.net',
    'consentmo', 'cookie information banner', 'cookie-law-info', 'cookie-script', 'cookieconsent-io', 'cookieconsent2',
    'cookieconsent2-legacy', 'cookieconsent3', 'cookiecuttr', 'cookiefirst.com', 'cookiehub', 'cookieyes', 'cookieyes-legacy', 'cwarn',
    'cybotcookiebot', 'datagrail', 'dfactory-cookie-notice', 'didomi', 'drupal', 'ensighten', 'eu cookie law', 'evidon', 'finsweet',
    'funding-choices', 'inmobi', 'iubenda', 'ketch', 'klaro', 'moove', 'onetrust', 'orejime', 'osano', 'pandectes', 'quantcast',
    'react-cookie-consent', 'react-cookie-consent-cosmetic', 'real-cookie-banner', 'shopify', 'sirdata', 'sourcepoint-frame',
    'tarteaucitron deny', 'tarteaucitron.js', 'tealium', 'termly', 'transcend', 'truendo', 'trustarc-newcm', 'trustarc-top', 'truyo',
    'uk cookie consent', 'uniconsent', 'usercentrics-api', 'vue-cookie-accept-decline', 'vue-cookie-law', 'webflow', 'wpcc',
  ]);
  // A site as CookieJarSite.siteOf gives one: a host name, or an IPv4 or IPv6 address.
  const SITE_SHAPE = /^(?:[a-z0-9_-]+(?:\.[a-z0-9_-]+)*|[0-9a-f:.]+)$/i;
  const MAX_SITE = 253;

  const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const list = (value) => (Array.isArray(value) ? value : []);
  const countOf = (value) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);
  const timeOf = (value) => (Number.isFinite(value) ? value : null);

  // A cookie name as the report lists it: only [A-Za-z0-9_.-], 40 characters at most; '' for none.
  function sanitiseName(name) {
    return typeof name === 'string' ? name.replace(/[^A-Za-z0-9_.-]+/g, '').slice(0, NAME_CHARS) : '';
  }

  // A word of an event (a platform, an action, a reason, a category) as the text shows it:
  // runs of characters outside [A-Za-z0-9_.-] become '-', 40 characters at most; 'unknown' for none.
  function word(value) {
    const text = typeof value === 'string'
      ? value.replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, NAME_CHARS) : '';
    return text || 'unknown';
  }

  // The site to show: one shaped as a site, else null.
  function siteShown(site) {
    return typeof site === 'string' && site.length <= MAX_SITE && SITE_SHAPE.test(site) ? site : null;
  }

  // The head of a report as fieldsOf makes it: the site only in a site's shape, else "(not
  // included)"; the title that names it; the version as a word. textOf and buildUrl show the
  // head of whatever fields they are given this way (OPEN_REPORT hands them the fields a page
  // sent), so neither ever shows a path, a query or a long title.
  function headOf(given) {
    const site = siteShown(given.site);
    return {
      title: site ? `Broken site: ${site}` : 'Broken site',
      site: site || NOT_INCLUDED,
      version: typeof given.version === 'string' ? word(given.version) : 'unknown',
    };
  }

  // A time since the first event, floored: +5s, +2m05s, +2h03m.
  function since(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    if (s < 60) return `+${s}s`;
    const m = Math.floor(s / 60);
    if (m < 60) return `+${m}m${String(s % 60).padStart(2, '0')}s`;
    return `+${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`;
  }

  // Letters and digits only, in lower case: how a name is compared with a site, whatever the
  // case and separators of either.
  const squash = (value) => (typeof value === 'string' ? value.toLowerCase().replace(/[^a-z0-9]+/g, '') : '');

  // Whether a name has the site in it: the site's registrable domain, or that domain's first
  // label, whatever the case and separators (amazon.com, Amazon and amazon-de for amazon.com).
  function namesSite(name, site) {
    const n = squash(name);
    const parts = [squash(site), squash(typeof site === 'string' ? site.split('.')[0] : '')].filter(Boolean);
    return n !== '' && parts.some((part) => n.includes(part));
  }

  // hide: what a report that leaves its site out must not name ({site}, see fieldsOf), or
  // null. Whether an engine rule could name the site: any but a well-known platform's, or one
  // with the site in its name (a consent platform's own site).
  const hidesRule = (platform, hide) => Boolean(hide)
    && (!PLATFORMS.has(String(platform).toLowerCase()) || (hide.site !== null && namesSite(platform, hide.site)));

  // An event's line, without its time; null for an event of a kind the report does not know.
  function eventText(event, hide) {
    switch (event.kind) {
      case 'mode': {
        const reasons = list(event.reasons).slice(0, 10).map(word);
        return `mode ${word(event.mode)}, auto-reject ${event.autoReject ? 'on' : 'off'}, policy ${reasons.length ? reasons.join(' ') : 'active'}`;
      }
      case 'engine': {
        const platform = hidesRule(event.platform, hide) ? UNNAMED_RULE : word(event.platform);
        return `engine ${platform} ${word(event.action)}${event.why ? ` (${word(event.why)})` : ''}`;
      }
      case 'auto-pause':
        return `auto-pause ${word(event.reason)}`;
      default:
        return null;
    }
  }

  // A count map's entries as "name n" (shown words, most first, then by name), joined.
  function tally(maps) {
    const totals = new Map();
    for (const map of maps) {
      if (!isObject(map)) continue;
      for (const [key, value] of Object.entries(map)) {
        const n = countOf(value);
        if (n) totals.set(word(key), (totals.get(word(key)) || 0) + n);
      }
    }
    const entries = [...totals].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    return { total: entries.reduce((sum, [, n]) => sum + n, 0), text: entries.map(([key, n]) => `${key} ${n}`).join(', ') };
  }

  // The names to list: the 40 seen last, each once, sanitised (one that reduces to nothing
  // is left out), in order of their characters. With hide, one with the site in it shows as
  // "site-specific name", once.
  function namesOf(names, hide) {
    const newest = list(names).filter(isObject).map((entry, i) => ({ name: sanitiseName(entry.name), at: timeOf(entry.at), i }))
      .filter((entry) => entry.name)
      .sort((a, b) => (b.at ?? -Infinity) - (a.at ?? -Infinity) || b.i - a.i);
    const shown = [];
    for (const { name } of newest) {
      if (shown.length >= MAX_NAMES) break;
      const listed = hide && hide.site !== null && namesSite(name, hide.site) ? SITE_NAME : name;
      if (!shown.includes(listed)) shown.push(listed);
    }
    return shown.sort();
  }

  // The diagnostics as plain text; hide as for eventText.
  function diagnosticsText(diagnostics, includeNames, hide) {
    const d = isObject(diagnostics) ? diagnostics : {};
    const lines = [];
    const events = list(d.events).filter(isObject)
      .map((event) => ({ text: eventText(event, hide), at: timeOf(event.at) })).filter((event) => event.text);
    if (events.length) {
      const first = events.find((event) => event.at !== null);
      lines.push('Events (time since the first):');
      for (const event of events) {
        const time = event.at !== null && first ? since(event.at - first.at) : '+?';
        lines.push(`${time} ${event.text}`);
      }
    } else {
      lines.push('Events: none');
    }
    const buckets = list(d.counts).filter(isObject);
    const byCategory = tally(buckets.map((b) => b.byCategory));
    const byRule = tally(buckets.map((b) => b.byRule));
    if (byCategory.total) {
      lines.push(`Deleted cookies in the last 10 minutes: ${byCategory.total}`, `by category: ${byCategory.text}`);
      if (byRule.total) lines.push(`by rule: ${byRule.text}`);
    } else {
      lines.push('Deleted cookies in the last 10 minutes: none');
    }
    if (includeNames) {
      const names = namesOf(d.names, hide);
      if (names.length) lines.push(`Cookie names (${names.length}):`, ...names);
      else lines.push('Cookie names: none');
    }
    return lines.join('\n');
  }

  // What happened, as the person wrote it: its first 1,000 characters, trimmed.
  function whatOf(text) {
    if (typeof text !== 'string') return '';
    return Array.from(text.replace(/\r\n?/g, '\n')).slice(0, MAX_WHAT).join('').trim();
  }

  // The report's fields. options: {site (the tab's registrable domain, or null for none),
  // includeSite (false leaves the site out; it is in unless said), version, whatHappened,
  // includeNames}. With the site left out, nothing names it (hidesRule, namesOf).
  function fieldsOf(diagnostics, options = {}) {
    const whatHappened = whatOf(options.whatHappened);
    const leftOut = options.includeSite === false;
    const hide = leftOut ? { site: typeof options.site === 'string' ? options.site : null } : null;
    return {
      ...headOf(leftOut ? { ...options, site: null } : options),
      whatHappened: whatHappened || NOT_GIVEN,
      diagnostics: diagnosticsText(diagnostics, options.includeNames === true, hide),
    };
  }

  const text = (value) => (typeof value === 'string' ? value : '');

  // The report's text: Site, Version, What happened and Diagnostics, in that order, the
  // diagnostics in a fenced text block whose fence is longer than any run of backticks in them.
  function textOf(fields) {
    const f = isObject(fields) ? fields : {};
    const head = headOf(f);
    const diagnostics = text(f.diagnostics);
    const longest = Math.max(0, ...(diagnostics.match(/`+/g) || []).map((run) => run.length));
    const fence = '`'.repeat(Math.max(3, longest + 1));
    return [
      `Site: ${head.site}`,
      `Version: ${head.version}`,
      '',
      'What happened:',
      text(f.whatHappened),
      '',
      'Diagnostics:',
      `${fence}text`,
      diagnostics,
      fence,
    ].join('\n');
  }

  // buildText (spec 5.10): the text of a tab's diagnostics with these options.
  function buildText(diagnostics, options) {
    return textOf(fieldsOf(diagnostics, options));
  }

  // A value as the link carries it, and as the browser opens it: Chrome writes ' in a query as
  // %27 (the WHATWG special-query percent-encode set), so the link does too, and its length is
  // the length opened. Lone surrogates become U+FFFD first, so encoding never throws.
  const encode = (value) => encodeURIComponent(text(value).toWellFormed()).replace(/'/g, '%27');

  function linkOf(f, whatHappened, diagnostics) {
    const params = [['title', f.title], ['site', f.site], ['version', f.version], ['what-happened', whatHappened], ['diagnostics', diagnostics]];
    return `${ISSUE_URL}${params.map(([key, value]) => `&${key}=${encode(value)}`).join('')}`;
  }

  // For a value too long for room characters encoded: its longest start that, followed by
  // "\n[truncated]", takes at most room, cut back to its last line break when atLine and it
  // has one; "[truncated]" alone when no start fits; null when even that does not fit.
  // Characters are never split.
  function cut(value, room, { atLine }) {
    if (encode(TRUNCATED).length > room) return null;
    const chars = Array.from(text(value));
    const fits = (n) => encode(`${chars.slice(0, n).join('')}\n${TRUNCATED}`).length <= room;
    let low = 0;
    let high = chars.length;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (fits(mid)) low = mid;
      else high = mid - 1;
    }
    let start = chars.slice(0, low).join('');
    if (atLine && start.includes('\n')) start = start.slice(0, start.lastIndexOf('\n'));
    return start ? `${start}\n${TRUNCATED}` : TRUNCATED;
  }

  // The link to the issue form, with the fields as its parameters (the head as headOf shows
  // it), 6,000 characters at most: past that, the diagnostics are cut at a line; when even
  // "[truncated]" in their place does not fit beside what happened, it is cut too.
  function buildUrl(fields) {
    const given = isObject(fields) ? fields : {};
    const f = { ...given, ...headOf(given) };
    const whole = linkOf(f, f.whatHappened, f.diagnostics);
    if (whole.length <= MAX_URL) return whole;
    const diagnostics = cut(f.diagnostics, MAX_URL - linkOf(f, f.whatHappened, '').length, { atLine: true });
    if (diagnostics !== null) return linkOf(f, f.whatHappened, diagnostics);
    const whatHappened = cut(f.whatHappened, MAX_URL - linkOf(f, '', TRUNCATED).length, { atLine: false });
    return linkOf(f, whatHappened === null ? TRUNCATED : whatHappened, TRUNCATED);
  }

  return { ISSUE_URL, MAX_URL, MAX_NAMES, PLATFORMS, fieldsOf, textOf, buildText, buildUrl, sanitiseName };
})();
