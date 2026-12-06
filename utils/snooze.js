'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// Snooze lengths, and the window a snooze's end must fall in (PC7): 1 hour, 3 hours, or
// until tomorrow, which ends at the next local 06:00 that is at least 1 hour away. An end
// counts only while it is after now and at most 30 hours ahead, so a junk or skewed value
// never snoozes for good. Pure: times are epoch ms, in the local time zone.
const CookieJarSnooze = (() => {
  const HOUR_MS = 3600000;
  const MAX_MS = 30 * HOUR_MS;
  const MORNING_HOUR = 6;

  // The next local 06:00 at least 1 hour after now: today's, else tomorrow's. Built from
  // the calendar date, so a night with a DST change still ends at 06:00 on the clock.
  function nextMorning(now) {
    const date = new Date(now);
    const morning = (days) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days, MORNING_HOUR).getTime();
    const today = morning(0);
    return today - now >= HOUR_MS ? today : morning(1);
  }

  // When a snooze chosen at now ends: choice is '1h', '3h' or 'tomorrow'; null for any other.
  function untilFor(choice, now) {
    if (choice === '1h') return now + HOUR_MS;
    if (choice === '3h') return now + 3 * HOUR_MS;
    if (choice === 'tomorrow') return nextMorning(now);
    return null;
  }

  // value, when it is a finite number with now < value <= now + MAX_MS; else null.
  function activeUntil(value, now) {
    return Number.isFinite(value) && value > now && value <= now + MAX_MS ? value : null;
  }

  return { MAX_MS, untilFor, activeUntil };
})();
