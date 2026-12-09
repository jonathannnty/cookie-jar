'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// The stats (spec 5.5, "Stats"; stories H5, H10). Every confirmed deletion (CJCookies.count)
// is counted in the counters of the cookie's store (CookieJarStats): the regular store's in
// local `stats`, the incognito store's in session `incognitoStats` only, so nothing of them
// reaches the disk (spec 5.11), and they go with the last incognito window
// (CJLifecycle.onWindowRemoved). The counts are buffered in memory and written through the
// writer 5 s after the first one buffered since the last write, so a burst of deletions makes
// one write per 5 s at most (finding M4: 1.1.2's log was rewritten whole on each batch). A
// worker that stops within those 5 s loses them.
const CJStats = (() => {
  const S = CookieJarStats;
  const WRITE_MS = 5000;
  // Where each store's counters are kept.
  const PLACES = {
    regular: { area: 'local', key: 'stats' },
    incognito: { area: 'session', key: 'incognitoStats' },
  };
  const HALVES = Object.keys(PLACES);
  // half -> the counts buffered since the last write, as counters of their own; null for none.
  const pending = { regular: null, incognito: null };
  // The write waiting for its 5 s, or null.
  let timer = null;
  // Whether a write is under way, from its 5 s to its end; and whether counts came meanwhile:
  // their write waits 5 s from its end.
  let writing = false;
  let more = false;
  // Bumped by clear(): a write under way then stores nothing, and keeps nothing for later.
  let epoch = 0;

  // The regular store is '0'; any other is incognito's.
  const halfOf = (storeId) => ((storeId || '0') === '0' ? 'regular' : 'incognito');

  // Whether an incognito window is open; true when Chrome cannot say, so nothing is dropped.
  async function incognitoOpen() {
    try {
      return (await chrome.windows.getAll()).some((win) => win.incognito);
    } catch (_) {
      return true;
    }
  }

  // JSON with each object's keys in order: counters compared whatever order storage gave them in.
  const canonical = (value) => JSON.stringify(value, (_, v) => (v !== null && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));

  // Confirmed deletions in a store ([{category, site}], CJCookies.count) counted now: buffered,
  // and written 5 s after the first count buffered since the last write.
  function add(storeId, entries) {
    if (!Array.isArray(entries) || !entries.length) return;
    const half = halfOf(storeId);
    const now = CJState.now();
    pending[half] = S.addAll(pending[half] || S.empty(now), entries, now);
    if (writing) more = true;
    else schedule();
  }

  function schedule() {
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      writing = true;
      CJState.writer.run(write).catch(() => {}).finally(() => {
        writing = false;
        if (!more) return;
        more = false;
        schedule();
      });
    }, WRITE_MS);
  }

  // One writer task: each store's buffered counts are merged into its stored counters, both
  // rolled over to now (CookieJarStats.merge), and written; the incognito store's only while an
  // incognito window is open: with none, that session is over, and its counts go. Counters that
  // cannot be read are not written over. A write that fails keeps its counts for the next write,
  // which the next count starts. A write under way when clear() runs stores nothing.
  async function write() {
    const mine = epoch;
    for (const half of HALVES) {
      const counts = pending[half];
      if (!counts) continue;
      pending[half] = null;
      const { area, key } = PLACES[half];
      try {
        if (half === 'incognito' && !(await incognitoOpen())) continue;
        const stored = await CJState.get(area, key, undefined);
        if (epoch !== mine) return;
        await chrome.storage[area].set({ [key]: S.merge(stored, counts, CJState.now()) });
      } catch (e) {
        if (epoch !== mine) return;
        pending[half] = pending[half] ? S.merge(counts, pending[half], CJState.now()) : counts;
        console.warn('Cookie Jar: could not store the stats', e);
      }
    }
  }

  // Stored counters rolled over to now (a past day's hours and sites go, and days older than
  // 90), written only when that changes them. Inside a writer task.
  async function rollStored(area, key, stored, now) {
    const rolled = S.rollover(stored, now);
    if (canonical(rolled) !== canonical(stored)) await chrome.storage[area].set({ [key]: rolled });
  }

  // At the start (CJLifecycle.start), one writer task. 1.1.2's local blockedLog, when there is
  // one, becomes counts with no site names (fromLog) merged into the stats, once: the counts and
  // an emptied log are one write, so a start after a removal of the log that failed adds nothing
  // again; then the log goes (finding M4). Each store's counters roll over to now (rollStored).
  // With no incognito window open, incognito counters that a purge whose removal failed left
  // behind go. Never rejects: a failure is logged, and the start goes on.
  async function migrate() {
    try {
      await CJState.writer.run(async () => {
        const now = CJState.now();
        const { stats, blockedLog } = await chrome.storage.local.get(['stats', 'blockedLog']);
        if (blockedLog !== undefined) {
          await chrome.storage.local.set({ stats: S.merge(stats, S.fromLog(blockedLog, now), now), blockedLog: [] });
          await chrome.storage.local.remove('blockedLog');
        } else if (stats !== undefined) {
          await rollStored('local', 'stats', stats, now);
        }
        const { incognitoStats } = await chrome.storage.session.get('incognitoStats');
        if (incognitoStats === undefined) return;
        if (await incognitoOpen()) await rollStored('session', 'incognitoStats', incognitoStats, now);
        else await chrome.storage.session.remove('incognitoStats');
      });
    } catch (e) {
      console.warn('Cookie Jar: could not migrate the stats', e);
    }
  }

  // The last incognito window closed (CJLifecycle.onWindowRemoved, inside the writer task that
  // removes session incognitoStats): the incognito counts buffered go too.
  function purgeIncognito() {
    pending.incognito = null;
  }

  // "Forget Cookie Jar's history" (FORGET_HISTORY, Task 22): every count goes, in both stores.
  // The counts buffered go, the write waiting for its 5 s is cancelled, a write under way stores
  // nothing, and local stats and session incognitoStats are removed. It queues nothing on the
  // writer, so it may be called inside a writer task. Counts after it are counted as before.
  // Rejects when a removal fails.
  async function clear() {
    pending.regular = null;
    pending.incognito = null;
    more = false;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    epoch += 1;
    await Promise.all([chrome.storage.local.remove('stats'), chrome.storage.session.remove('incognitoStats')]);
  }

  return { add, migrate, purgeIncognito, clear };
})();
