'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// The stats counters (spec 5.5, "Stats"; stories H5, H10). Pure: the worker (CJStats) and
// the full page load it. Cookie Jar's confirmed deletions are counted, never listed:
//   {format: 1,
//    days:  {[YYYY-MM-DD]: {total, byCategory: {[category]: n}}},   the 90 days that end today
//    today: {date: YYYY-MM-DD, hours: number[24], bySite: {[site]: n}}}   today only
// Dates and hours are local; days are counted on the calendar, so a day of 23 or 25 hours
// (a daylight-saving change) is one day. A site name is kept for the day it is counted on
// only: when the date changes, `today` goes, its sites with it (rollover; H10). bySite counts
// 500 sites a day at most: a site past that is counted in the day's totals only, and readers
// show the 100 with the largest counts (topSites; task-19-additions item 2). Every function
// takes counters as stored, junk included, and returns a copy: what it is given is unchanged.
const CookieJarStats = (() => {
  const FORMAT = 1;
  const DAYS_KEPT = 90;
  const MAX_SITES = 500;
  const TOP_SITES = 100;
  const DAY_MS = 86400000;
  // The days each period covers, ending today. 'all' is "Last 90 days" (PC17).
  const PERIOD_DAYS = { today: 1, week: 7, month: 30, all: DAYS_KEPT };
  const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  // A count as stored: a whole number above 0, else 0.
  const countOf = (value) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);
  // A category or site a map can hold: a non-empty string, and not '__proto__', which an
  // object takes as no key of its own.
  const usable = (key) => typeof key === 'string' && key !== '' && key !== '__proto__';
  // Adds n to map[key], an own property (a site may be named `constructor`).
  const bump = (map, key, n = 1) => { map[key] = (Object.hasOwn(map, key) ? map[key] : 0) + n; };
  const pad = (n) => String(n).padStart(2, '0');
  const zeros = () => new Array(24).fill(0);

  // The local date of time t: YYYY-MM-DD.
  function dateKey(t) {
    const d = new Date(t);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  // A date's day number (days since 1970-01-01, on the calendar); null for text that is no date.
  function dayNumber(key) {
    const m = typeof key === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(key) : null;
    if (!m) return null;
    const [y, mo, d] = [Number(m[1]), Number(m[2]) - 1, Number(m[3])];
    const at = new Date(Date.UTC(y, mo, d));
    return at.getUTCFullYear() === y && at.getUTCMonth() === mo && at.getUTCDate() === d ? at.getTime() / DAY_MS : null;
  }

  // The date of a day number, YYYY-MM-DD, and its day of the week and its month/day label.
  function dayOf(n) {
    const d = new Date(n * DAY_MS);
    return {
      key: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`,
      weekday: DAY_NAMES[d.getUTCDay()],
      monthDay: `${d.getUTCMonth() + 1}/${d.getUTCDate()}`,
    };
  }

  const emptyToday = (date) => ({ date, hours: zeros(), bySite: {} });

  // No counts, today being now's date.
  function empty(now = Date.now()) {
    return { format: FORMAT, days: {}, today: emptyToday(dateKey(now)) };
  }

  // {[name]: count}: each usable name with a count above 0; past limit, the largest.
  function countsOf(map, limit = Infinity) {
    let entries = Object.entries(isObject(map) ? map : {}).map(([name, n]) => [name, countOf(n)])
      .filter(([name, n]) => usable(name) && n > 0);
    if (entries.length > limit) entries = entries.sort((a, b) => b[1] - a[1]).slice(0, limit);
    const out = {};
    for (const [name, n] of entries) out[name] = n;
    return out;
  }

  // A copy of stored counters with what is well formed only: days under a date, whole counts
  // above 0, 24 hours, and bySite's 500 largest sites at most. today.date is null when none is stored.
  function normalise(stats) {
    const src = isObject(stats) ? stats : {};
    const days = {};
    for (const [key, day] of Object.entries(isObject(src.days) ? src.days : {})) {
      if (dayNumber(key) !== null && isObject(day)) days[key] = { total: countOf(day.total), byCategory: countsOf(day.byCategory) };
    }
    const today = isObject(src.today) ? src.today : {};
    const hours = zeros();
    if (Array.isArray(today.hours)) for (let h = 0; h < 24; h++) hours[h] = countOf(today.hours[h]);
    return {
      format: FORMAT,
      days,
      today: { date: dayNumber(today.date) === null ? null : today.date, hours, bySite: countsOf(today.bySite, MAX_SITES) },
    };
  }

  // The counters at now: today is now's date, emptied when the date has changed, so the hours
  // and sites of an earlier day go (H10); the days kept are the 90 that end today. A day after
  // today (counted while the clock was ahead) goes too: no period can show it.
  function rollover(stats, now) {
    const s = normalise(stats);
    const date = dateKey(now);
    if (s.today.date !== date) s.today = emptyToday(date);
    const last = dayNumber(date);
    for (const key of Object.keys(s.days)) {
      const n = dayNumber(key);
      if (n <= last - DAYS_KEPT || n > last) delete s.days[key];
    }
    return s;
  }

  // Deletions [{category, site}] counted at now, on the counters rolled over to now: each in
  // its day's total and category, today's hour and today's site. A site not counted yet today
  // joins bySite while it holds fewer than 500; past that, and with no site, a deletion counts
  // in the totals only. An entry with no category is no deletion: it counts nowhere.
  function addAll(stats, entries, now) {
    const s = rollover(stats, now);
    const { date, hours, bySite } = s.today;
    const hour = new Date(now).getHours();
    let sites = Object.keys(bySite).length;
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (!isObject(entry) || !usable(entry.category)) continue;
      if (!Object.hasOwn(s.days, date)) s.days[date] = { total: 0, byCategory: {} };
      s.days[date].total += 1;
      bump(s.days[date].byCategory, entry.category);
      hours[hour] += 1;
      if (!usable(entry.site)) continue;
      if (Object.hasOwn(bySite, entry.site)) bySite[entry.site] += 1;
      else if (sites < MAX_SITES) {
        bySite[entry.site] = 1;
        sites += 1;
      }
    }
    return s;
  }

  // One deletion {category, site} counted at now (addAll).
  const add = (stats, entry, now) => addAll(stats, [entry], now);

  // b's counts added to a's, both rolled over to now: the worker's buffered counts into the
  // stored ones, a migrated log's into the stats. b's sites not in a join it largest first,
  // while it holds fewer than 500.
  function merge(a, b, now) {
    const s = rollover(a, now);
    const more = rollover(b, now);
    for (const [key, day] of Object.entries(more.days)) {
      if (!Object.hasOwn(s.days, key)) s.days[key] = { total: 0, byCategory: {} };
      s.days[key].total += day.total;
      for (const [category, n] of Object.entries(day.byCategory)) bump(s.days[key].byCategory, category, n);
    }
    for (let h = 0; h < 24; h++) s.today.hours[h] += more.today.hours[h];
    let sites = Object.keys(s.today.bySite).length;
    for (const [site, n] of Object.entries(more.today.bySite).sort((x, y) => y[1] - x[1])) {
      if (Object.hasOwn(s.today.bySite, site)) s.today.bySite[site] += n;
      else if (sites < MAX_SITES) {
        s.today.bySite[site] = n;
        sites += 1;
      }
    }
    return s;
  }

  // 1.1.2's blockedLog ([{ts, domain, category}]) as counters at now: each entry of the 90 days
  // that end today in its day's total and category, today's in their hour too. No site name is
  // kept (spec 5.5: the log's site names are not carried over). An entry with no time or no
  // category is no deletion record: it is skipped.
  function fromLog(log, now) {
    const s = empty(now);
    const last = dayNumber(s.today.date);
    for (const entry of Array.isArray(log) ? log : []) {
      if (!isObject(entry) || !Number.isFinite(entry.ts) || !usable(entry.category)) continue;
      const date = dateKey(entry.ts);
      const n = dayNumber(date);
      if (n === null || n <= last - DAYS_KEPT || n > last) continue;
      if (!Object.hasOwn(s.days, date)) s.days[date] = { total: 0, byCategory: {} };
      s.days[date].total += 1;
      bump(s.days[date].byCategory, entry.category);
      if (date === s.today.date) s.today.hours[new Date(entry.ts).getHours()] += 1;
    }
    return s;
  }

  const hourLabel = (h) => (h === 0 ? '12am' : h < 12 ? `${h}am` : h === 12 ? '12pm' : `${h - 12}pm`);

  // The counts of a period at now, oldest first, [{label, total, byCategory}]: 'today' by
  // hour (24, labelled 12am to 11pm; hours are counted without categories), 'week' by day (7,
  // labelled by weekday), 'month' by day (30, labelled month/day), and 'all' by day from the
  // first day kept to today (90 at most, labelled month/day). [] for any other period.
  function series(stats, period, now) {
    const s = rollover(stats, now);
    if (period === 'today') return s.today.hours.map((total, h) => ({ label: hourLabel(h), total, byCategory: {} }));
    if (!Object.hasOwn(PERIOD_DAYS, period)) return [];
    const last = dayNumber(s.today.date);
    const first = period === 'all'
      ? Math.min(last, ...Object.keys(s.days).map(dayNumber))
      : last - PERIOD_DAYS[period] + 1;
    const out = [];
    for (let n = first; n <= last; n++) {
      const { key, weekday, monthDay } = dayOf(n);
      const day = Object.hasOwn(s.days, key) ? s.days[key] : null;
      out.push({ label: period === 'week' ? weekday : monthDay, total: day ? day.total : 0, byCategory: day ? { ...day.byCategory } : {} });
    }
    return out;
  }

  // The total of a period at now and its counts by category, over the days series covers:
  // {total, byCategory}; none for any other period.
  function totals(stats, period, now) {
    const s = rollover(stats, now);
    const span = Object.hasOwn(PERIOD_DAYS, period) ? PERIOD_DAYS[period] : 0;
    const last = dayNumber(s.today.date);
    let total = 0;
    const byCategory = {};
    for (const [key, day] of Object.entries(s.days)) {
      if (dayNumber(key) <= last - span) continue;
      total += day.total;
      for (const [category, n] of Object.entries(day.byCategory)) bump(byCategory, category, n);
    }
    return { total, byCategory };
  }

  // Today's sites at now with the largest counts, largest first (equal counts by name), at
  // most limit (100): [{site, count}]. None on a day with no count.
  function topSites(stats, now, limit = TOP_SITES) {
    return Object.entries(rollover(stats, now).today.bySite)
      .sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0))
      .slice(0, limit)
      .map(([site, count]) => ({ site, count }));
  }

  // A CSV field: quoted when it holds a comma, a quote or a line break. One a spreadsheet
  // would take for a formula (=, +, -, @) starts with an apostrophe.
  function csvField(value) {
    const text = /^[=+\-@\t\r]/.test(String(value)) ? `'${value}` : String(value);
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  }

  // One row per day of the counters, oldest first, under a header: date,total, then each
  // category any day has, in name order (0 for a day without it).
  function toCsv(stats) {
    const { days } = normalise(stats);
    const keys = Object.keys(days).sort();
    const categories = [...new Set(keys.flatMap((key) => Object.keys(days[key].byCategory)))].sort();
    const rows = [['date', 'total', ...categories]];
    for (const key of keys) {
      const { total, byCategory } = days[key];
      rows.push([key, total, ...categories.map((c) => (Object.hasOwn(byCategory, c) ? byCategory[c] : 0))]);
    }
    return rows.map((row) => `${row.map(csvField).join(',')}\n`).join('');
  }

  return {
    FORMAT, DAYS_KEPT, MAX_SITES, TOP_SITES,
    dateKey, empty, rollover, add, addAll, merge, fromLog, series, totals, topSites, toCsv,
  };
})();
