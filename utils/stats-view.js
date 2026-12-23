'use strict';

// Global namespace for MV3 compatibility (<script src>)
// The Statistics view models: what the full page's Statistics sections and Home draw, made from
// the stored counters (CookieJarStats). Pure: no DOM, no storage. Each function first reads the
// counters rolled over to `now`. Counts are plain numbers; text that holds one writes it without
// thousands separators. Days are counted on the calendar (new Date(y, m, d - back)), never by
// subtracting milliseconds, so a daylight-saving day of 23 or 25 hours is still one day.
const CookieJarStatsView = (() => {
  const S = CookieJarStats;
  // The route's period, and the CookieJarStats period it reads.
  const PERIODS = { today: 'today', '7-days': 'week', '30-days': 'month', '90-days': 'all' };
  const DAYS = { '7-days': 7, '30-days': 30, '90-days': 90 };
  // The label's spacing on the time axis, in days (the last point, Today, is always labelled).
  const AXIS_STEP = { '7-days': 1, '30-days': 5, '90-days': 15 };
  const WORDS = { '7-days': '7 days', '30-days': '30 days', '90-days': '90 days' };
  const ROWS = 10;
  const LIST = 100; // ranks 11 to 100 are listed under "other sites"
  const SKELETON_F = 0.1;
  const MAX_TICKS = 4;

  const cookies = (n) => `${n} ${n === 1 ? 'cookie' : 'cookies'}`;
  const sitesOf = (n) => `${n} ${n === 1 ? 'site' : 'sites'}`;
  // A period of the route, the last 7 days when it is missing or unknown.
  const periodOf = (period) => (Object.hasOwn(PERIODS, period) ? period : '7-days');
  const readStats = (stats, now) => S.rollover(stats ?? S.empty(now), now);

  // The day back days before now's date, at noon (a time every calendar day has).
  function dayBack(now, back) {
    const d = new Date(now);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() - back, 12);
  }
  const dayText = (date, options) => date.toLocaleDateString('en-GB', options);
  const hourText = (h) => (h === 0 ? '12am' : h < 12 ? `${h}am` : h === 12 ? '12pm' : `${h - 12}pm`);

  // Today's sites, largest first: all of them (500 at most), for the sums.
  const allSites = (s, now) => S.topSites(s, now, S.MAX_SITES);

  // Today by website: the ten largest sites as bars scaled to the longest, the rest as one
  // "other sites" bar with its list; skeleton rows fill what is left of ten.
  function byWebsite(stats, now) {
    const s = readStats(stats, now);
    const all = allSites(s, now);
    const total = S.totals(s, 'today', now).total;
    const linked = all.reduce((sum, row) => sum + row.count, 0);
    const rest = all.slice(ROWS);
    const otherCount = rest.reduce((sum, row) => sum + row.count, 0);
    const longest = Math.max(all.length ? all[0].count : 0, otherCount);
    const rows = all.slice(0, ROWS).map(({ site, count }) => ({ site, count, f: count / longest }));
    const other = rest.length === 0 ? null : {
      sites: rest.length,
      count: otherCount,
      f: otherCount / longest,
      list: rest.slice(0, LIST - ROWS),
      more: Math.max(0, rest.length - (LIST - ROWS)),
    };
    const shown = rows.length + (other ? 1 : 0);
    const smallest = rows.length ? Math.min(...rows.map((r) => r.f)) : SKELETON_F;
    return {
      total,
      sites: all.length,
      unlinked: total - linked,
      rows,
      other,
      skeleton: { rows: Math.max(0, ROWS - shown), f: Math.min(SKELETON_F, smallest) },
    };
  }

  // Ticks for a scale up to max: from 0 in steps of 1, 2 or 5 times a power of ten, the
  // smallest step that needs no more than four ticks above 0, the top at or above max.
  function niceTicks(max) {
    const top = Math.max(1, max);
    for (let power = 1; ; power *= 10) {
      for (const unit of [1, 2, 5]) {
        const step = unit * power;
        if (Math.ceil(top / step) <= MAX_TICKS) return Array.from({ length: Math.ceil(top / step) + 1 }, (_, i) => i * step);
      }
    }
  }

  // Over time: Today by hour (24 points), the others by calendar day, oldest first, zeros
  // where nothing was counted, ending today. A point's axis is its label under the chart ('' for
  // none) and its readout the text a reader gets for it.
  function overTime(stats, route, now) {
    const period = periodOf(route);
    const s = readStats(stats, now);
    let points;
    if (period === 'today') {
      points = s.today.hours.map((count, h) => ({
        axis: h % 3 === 0 ? hourText(h) : '',
        readout: `${hourText(h)} to ${hourText((h + 1) % 24)}`,
        count,
      }));
    } else {
      const span = DAYS[period];
      const step = AXIS_STEP[period];
      points = Array.from({ length: span }, (_, i) => {
        const back = span - 1 - i;
        const date = dayBack(now, back);
        const day = Object.hasOwn(s.days, S.dateKey(date.getTime())) ? s.days[S.dateKey(date.getTime())] : null;
        const label = period === '7-days' ? dayText(date, { weekday: 'short', day: 'numeric' }) : dayText(date, { day: 'numeric', month: 'short' });
        return {
          axis: back === 0 ? 'Today' : back % step === 0 ? label : '',
          readout: dayText(date, { weekday: 'long', day: 'numeric', month: 'long' }),
          count: day ? day.total : 0,
        };
      });
    }
    const total = points.reduce((sum, p) => sum + p.count, 0);
    return { total, points, ticks: niceTicks(Math.max(0, ...points.map((p) => p.count))) };
  }

  // Breakdown: a bar for each kind counted in the period, largest first (then by name), with its
  // share of the total in whole percent (shareText: as it is written, "<1%" for one that
  // rounds to 0, since every kind here was counted), and what a reader says for it.
  function breakdown(stats, route, now) {
    const period = periodOf(route);
    const { total, byCategory } = S.totals(readStats(stats, now), PERIODS[period], now);
    const kinds = CookieClassifier.CATEGORIES;
    const sorted = Object.entries(byCategory).sort(([a, x], [b, y]) => y - x || (a < b ? -1 : a > b ? 1 : 0));
    const largest = sorted.length ? sorted[0][1] : 1;
    const rows = sorted.map(([kind, count]) => {
      const known = Object.hasOwn(kinds, kind) ? kinds[kind] : null;
      const label = known ? known.label : kind;
      const share = Math.round((count / total) * 100);
      const shareText = share === 0 ? '<1%' : `${share}%`;
      const description = known ? known.description : '';
      return {
        kind,
        label,
        count,
        share,
        shareText,
        f: count / largest,
        readout: {
          value: `${cookies(count)} (${shareText})`,
          label: known ? `${label}: ${description.charAt(0).toLowerCase()}${description.slice(1)}` : label,
        },
      };
    });
    return { total, rows };
  }

  // The words after the big number of a view.
  function headline(view, model, route) {
    const period = periodOf(route);
    const noun = model.total === 1 ? 'cookie' : 'cookies';
    if (view === 'by-website') return `${noun} blocked today${model.sites > 0 ? `, on ${sitesOf(model.sites)}` : ''}`;
    const when = period === 'today' ? 'today' : `in the last ${WORDS[period]}`;
    return `${noun} blocked ${when}${view === 'breakdown' ? ', by kind' : ''}`;
  }

  // Home's numbers: blocked today, sites today, and the last 7 days.
  function today(stats, now) {
    const s = readStats(stats, now);
    return {
      blocked: S.totals(s, 'today', now).total,
      sites: Object.keys(s.today.bySite).length,
      week: S.totals(s, 'week', now).total,
    };
  }

  return { PERIODS, cookies, byWebsite, overTime, breakdown, headline, niceTicks, today };
})();
