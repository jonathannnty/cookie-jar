'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// Live sessions and presenting (spec 5.7; stories A4, A5, A7, A8): while someone is in a
// call, in fullscreen or presenting, Cookie Jar holds still and leaves the page exactly as
// it is. content.js reports each frame's state, LIVE_STATE {active, kinds, display}, from
// every frame it runs in: when the state changes, and every 10 s while it is active (the
// heartbeat). A frame's report lapses 30 s after its last message.
// - A tab is live while a report from one of its frames is active, and for 60 s after the
//   last one ends or lapses. Its top site's cookies are held, its own and those partitioned
//   under it, never a framed site's (heldSites, A8), and the engine stands down in the tab
//   (CJPolicy). A live hold's end, by time or by "Not in a call?", has the site's cookies
//   judged again (B13): at the first read or change that sees it, or by the timer set for
//   it, whichever comes first. A closed tab's record goes, and its hold with it.
// - The reports of documents that have gone end (task-12-concern-rulings A and B; round 1
//   D and E). A new top document in the tab ends the old page's: on another site its hold
//   ends at once, and the new page is not held; on the same site the hold ends at the
//   commit, then 60 s more. A frame taken out of the page ends its report when the tab is
//   next heard from: each report that changes a frame's, and a heartbeat at most every
//   10 s, has the tab's other active reports checked against the frames Chrome lists. An
//   active report unheard for 12 s (a missed heartbeat) has them checked too, by the timer
//   or a read, at most every 10 s, so a frame that was the tab's only reporter ends 12 s
//   after its last message at most; one still listed lapses 30 s after it, as before. A
//   report that would start a record, or add a frame the record does not know, counts
//   only from a document Chrome lists in the tab.
// - A window in fullscreen or locked fullscreen, or a display capture a frame reports,
//   makes every tab presenting until 60 s after it ends. Presenting holds no cookie. "Turn
//   back on now" ignores the signal (signature: the fullscreen windows and the capturing
//   tabs) until it changes. While a window holds it, the windows are asked for again on a
//   read of presenting, at most every 10 s, and on each report that changes a frame's
//   (round 1 C): a window found out of fullscreen ended then, with no event needed.
// - Chrome is given 2 s to list the frames or the windows; a list that does not come, or a
//   call that fails, changes nothing: reports lapse as before, and presenting stays as it
//   was. So no wait the writer makes on Chrome is longer.
// Neither hold removes an engine style: they only stand the engine down (spec 5.3).
// The state is session `live`: {tabs: {[tabId]: {incognito, site, endedAt, frames:
// {[documentId]: {active, kinds, display, at}}}}, presenting: {signature, endedAt,
// ignoredSignature}}. The worker keeps it in memory (the mirror) with each frame's last
// message (heard), which is never written: `live` is written when a report's active, kinds
// or display changes, or at most every 20 s to refresh its at, so a call's heartbeats cost
// the writer nothing in between. Each change is one writer task, and the last change of a
// burst writes. A write that fails leaves the mirror ahead of storage until a later one.
const CJLive = (() => {
  const LAPSE_MS = 30 * 1000;
  const HOLD_MS = 60 * 1000;
  const REFRESH_MS = 20 * 1000;
  // How often a tab's frames, or the windows, are checked again, at most.
  const CHECK_MS = 10 * 1000;
  // How long an active report goes unheard before its tab's frames are checked: one missed
  // heartbeat, and 2 s more.
  const SILENT_MS = 12 * 1000;
  // How long Chrome is given to list a tab's frames or the windows.
  const ANSWER_MS = 2 * 1000;
  const MAX_FRAMES = 16;
  const FULLSCREEN_STATES = new Set(['fullscreen', 'locked-fullscreen']);
  // LIVE_STATE's kinds, in content.js's order (CookieJarLive); any other is dropped.
  const KINDS = ['fullscreen', 'pointer-lock', 'pip', 'media', 'frame-allow'];

  const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);
  // A web page's site; null for any other page (about:blank, data:, chrome:).
  const webSiteOf = (url) => (/^https?:\/\//i.test(typeof url === 'string' ? url : '') ? CookieJarSite.siteOf(url) || null : null);
  const emptyPresenting = () => ({ signature: '', endedAt: null, ignoredSignature: null });

  // The mirror: session `live` as this worker has it, read at its first use. Its values are
  // replaced, never changed in place.
  let latest = null;
  // What storage has, as JSON (undefined for nothing), so a write that changes nothing is skipped.
  let written;
  // Whether the mirror may be ahead of storage.
  let unsaved = false;
  // Changes queued on the writer and not yet applied; whether a read's write is queued.
  let queued = 0;
  let writeQueued = false;
  // Each frame's last active message, by tab id then documentId: in memory only.
  const heard = new Map();
  // When each tab's frames were last checked against Chrome's list, by tab id: in memory only.
  const checked = new Map();
  // The ids of the windows in fullscreen or locked fullscreen, ascending, as Chrome last
  // listed them, and when that list was asked for: a window it no longer has left
  // fullscreen then.
  let fullscreen = [];
  let fullscreenAt = null;
  // When the windows were last asked for; how many lists have been asked for, and the number
  // of the last one taken (one asked for before it is out of date).
  let windowsAsked = null;
  let windowsBegun = 0;
  let windowsTaken = 0;
  // The timer set for the earliest end a live hold may have, and that time.
  let timer = null;
  let timerAt = null;
  // The mirror's first load, shared by every caller; a load that fails is tried again.
  let loading = null;
  let warned = false;

  // An unexpected failure: logged once, and the state goes on as it was.
  function warn(e) {
    if (warned) return;
    warned = true;
    console.warn('Cookie Jar: could not follow a live session', e);
  }

  function hear(tabId, documentId, at) {
    if (!heard.has(tabId)) heard.set(tabId, new Map());
    heard.get(tabId).set(documentId, at);
  }

  function forget(tabId, documentId) {
    const frames = heard.get(tabId);
    if (!frames) return;
    frames.delete(documentId);
    if (!frames.size) heard.delete(tabId);
  }

  // A tab whose record goes: what memory has of it goes too.
  function forgetTab(tabId) {
    heard.delete(tabId);
    checked.delete(tabId);
  }

  // When a frame's report was last heard from: its last message to this worker, else the
  // time it was last written (a worker that has just started).
  function lastSeen(tabId, documentId, report) {
    const frames = heard.get(tabId);
    const at = frames ? frames.get(documentId) : undefined;
    return Math.max(Number.isFinite(at) ? at : -Infinity, Number.isFinite(report.at) ? report.at : -Infinity);
  }

  const fresh = (tabId, documentId, report, now) => now < lastSeen(tabId, documentId, report) + LAPSE_MS;

  // When an active report whose document has gone ended: at `at`, or at its lapse if that
  // came first.
  const endOf = (tabId, documentId, report, at) => Math.min(at, lastSeen(tabId, documentId, report) + LAPSE_MS);

  // When the tab's live hold ends if no report comes: 60 s after its last report ended, or
  // after its last active one lapses. null for a record with nothing that holds.
  function holdEnd(tabId, record) {
    let end = Number.isFinite(record.endedAt) ? record.endedAt : -Infinity;
    for (const [documentId, report] of Object.entries(record.frames)) {
      if (report.active) end = Math.max(end, lastSeen(tabId, documentId, report) + LAPSE_MS);
    }
    return end === -Infinity ? null : end + HOLD_MS;
  }

  // The tab's live hold at now: {until: null} while an active report is fresh, {until} in
  // the 60 s after, else null.
  function liveOf(tabId, record, now) {
    if (Object.entries(record.frames).some(([documentId, report]) => report.active && fresh(tabId, documentId, report, now))) {
      return { until: null };
    }
    const until = holdEnd(tabId, record);
    return until !== null && now < until ? { until } : null;
  }

  // The signal presenting follows, as one sorted string ('' for none): each window in
  // fullscreen (w<id>), and each tab with a fresh active report of a display capture (t<id>).
  function signatureAt(now) {
    const capturing = Object.entries(latest.tabs).filter(([tabId, record]) => Object.entries(record.frames)
      .some(([documentId, report]) => report.active && report.display && fresh(tabId, documentId, report, now)));
    return [...fullscreen.map((id) => `w${id}`), ...capturing.map(([tabId]) => `t${tabId}`)].sort().join(',');
  }

  // When the sources of signature `from` that `to` no longer has ended: a window when the
  // list of windows without it was asked for; a tab's capture when its last report of it
  // lapsed, if it has (a report saying it ended changed the signal at once); a closed tab or
  // a capture just ended, now.
  function sourcesEnd(from, to, now) {
    const still = new Set(to ? to.split(',') : []);
    let end = null;
    for (const source of from ? from.split(',') : []) {
      if (still.has(source)) continue;
      let at = source[0] === 'w' && Number.isFinite(fullscreenAt) ? Math.min(now, fullscreenAt) : now;
      const tabId = source.slice(1);
      const record = source[0] === 't' ? latest.tabs[tabId] : null;
      if (record) {
        const lapses = Object.entries(record.frames).filter(([, report]) => report.active && report.display)
          .map(([documentId, report]) => lastSeen(tabId, documentId, report) + LAPSE_MS);
        if (lapses.length) at = Math.min(now, Math.max(...lapses));
      }
      end = end === null ? at : Math.max(end, at);
    }
    return end;
  }

  // Presenting follows its signal at now. A signal that ends starts the 60 s after it, unless
  // the person had turned it back on; any change of the signal ends that.
  function observe(now) {
    const presenting = latest.presenting;
    const signature = signatureAt(now);
    if (signature === presenting.signature) return;
    const ignored = presenting.signature === presenting.ignoredSignature;
    const endedAt = signature || ignored ? null : sourcesEnd(presenting.signature, signature, now);
    latest = { ...latest, presenting: { signature, endedAt, ignoredSignature: null } };
  }

  // Presenting at now, once a look has brought it up to date: {until: null} while its signal
  // is on and not ignored, {until} in the 60 s after it ends, else null.
  function presentingOf(now) {
    const { signature, endedAt, ignoredSignature } = latest.presenting;
    if (signature) return signature === ignoredSignature ? null : { until: null };
    return Number.isFinite(endedAt) && now < endedAt + HOLD_MS ? { until: endedAt + HOLD_MS } : null;
  }

  // A look at now, by every read and change, and the timer: presenting follows its signal,
  // and the tabs whose live hold has ended leave the mirror; they are returned, to be
  // released. A tab with a report gone silent has its frames checked (checkDue). The timer
  // is set again for the earliest end or check that may come.
  function look(now) {
    const before = latest;
    observe(now);
    const ended = Object.entries(latest.tabs).filter(([tabId, record]) => !liveOf(tabId, record, now));
    if (ended.length) {
      const tabs = { ...latest.tabs };
      for (const [tabId] of ended) {
        delete tabs[tabId];
        forgetTab(tabId);
      }
      latest = { ...latest, tabs };
    }
    if (latest !== before) unsaved = true;
    for (const [tabId, record] of Object.entries(latest.tabs)) {
      const due = checkDue(tabId, record);
      if (due !== null && due <= now) checkSilent(tabId, now);
    }
    schedule(now);
    return ended.map(([tabId, record]) => ({ tabId: Number(tabId), site: record.site, incognito: record.incognito }));
  }

  // The timer is set for the earliest end among the live holds, as their reports stand, or
  // the earliest frames check a silent report needs; a report that comes meanwhile moves
  // them later, and the look at the timer sets it again.
  function schedule(now) {
    let at = null;
    for (const [tabId, record] of Object.entries(latest.tabs)) {
      for (const time of [holdEnd(tabId, record), checkDue(tabId, record)]) {
        if (time !== null && (at === null || time < at)) at = time;
      }
    }
    if (at !== null && timer !== null && timerAt <= at) return;
    if (timer !== null) clearTimeout(timer);
    timerAt = at;
    timer = at === null ? null : setTimeout(onTimer, Math.max(0, at - now));
  }

  function onTimer() {
    timer = null;
    timerAt = null;
    ensureLoaded().then(() => afterRead(look(CJState.now()))).catch(warn);
  }

  // Writes the mirror when it is ahead of storage. Runs inside a writer task. A set that
  // fails leaves it unsaved, with no word logged: reads use the mirror, and the next change
  // or look writes it again.
  async function flush() {
    writeQueued = false;
    if (!unsaved || !latest) return;
    const value = latest;
    const json = JSON.stringify(value);
    if (json === written) {
      unsaved = false;
      return;
    }
    try {
      await chrome.storage.session.set({ live: value });
      written = json;
      if (latest === value) unsaved = false;
    } catch (_) { /* still unsaved */ }
  }

  // What a read's look found: a change of the mirror is written behind whatever the writer is
  // doing, and the holds it ended are released in the background, as a read may be on the
  // way to judging a cookie.
  function afterRead(released) {
    if (unsaved && !writeQueued && queued === 0) {
      writeQueued = true;
      CJState.writer.run(flush).catch(() => {});
    }
    if (released.length) release(released).catch(warn);
  }

  // The cookie stores of a tab's half: the regular one, or the incognito one while it is open.
  async function storesOf(incognito) {
    if (!incognito) return ['0'];
    try {
      return (await chrome.cookies.getAllCookieStores()).map((store) => store.id).filter((id) => id !== '0');
    } catch (_) {
      return [];
    }
  }

  // Live holds that have ended (task-12-additions item 5, B13): each site's cookies in its
  // store are judged again, its own and those partitioned under it, and the cookies of the
  // live tab when it is still open. The rules decide as for any cookie: the floor keeps
  // sign-in and session cookies, and a site still held (by another live tab, a sign-in, a
  // pause or the snooze) keeps its own.
  async function release(released) {
    await Promise.all(released.map(async ({ tabId, site, incognito }) => {
      let tab = null;
      try { tab = await chrome.tabs.get(tabId); } catch (_) { /* closed */ }
      const stores = await storesOf(incognito);
      await Promise.all([
        ...stores.map((storeId) => CJCookies.applyToSite(site, storeId)),
        ...(tab ? [CJCookies.applyPreferences(tab.url, tabId)] : []),
      ]);
    }));
  }

  // Chrome's answer to ask(), or null when the call fails or has not answered in 2 s (task-12
  // round 1): no wait on Chrome holds the writer longer, and what does not come changes
  // nothing.
  function answer(ask) {
    return new Promise((resolve) => {
      let waiting = null;
      const done = (value) => {
        clearTimeout(waiting);
        resolve(value);
      };
      waiting = setTimeout(() => resolve(null), ANSWER_MS);
      try {
        Promise.resolve(ask()).then(done, () => done(null));
      } catch (_) {
        done(null);
      }
    });
  }

  const windowsNow = () => answer(() => chrome.windows.getAll());

  const fullscreenIds = (windows) => (windows || [])
    .filter((win) => isObject(win) && Number.isInteger(win.id) && FULLSCREEN_STATES.has(win.state))
    .map((win) => win.id).sort((a, b) => a - b);

  // The windows a signature has in fullscreen (its w<id> parts), ascending.
  const windowIdsOf = (signature) => signature.split(',').filter((part) => /^w\d+$/.test(part))
    .map((part) => Number(part.slice(1))).sort((a, b) => a - b);

  // The windows, asked for now: those in fullscreen become the ones Chrome lists, unless a
  // list asked for later has been taken already, or none comes. Resolves to whether they
  // changed. Once the mirror is loaded.
  async function readWindows() {
    const number = ++windowsBegun;
    const at = CJState.now();
    windowsAsked = at;
    const windows = await windowsNow();
    if (!windows || number < windowsTaken) return false;
    windowsTaken = number;
    const ids = fullscreenIds(windows);
    if (ids.join() === fullscreen.join()) return false;
    fullscreen = ids;
    fullscreenAt = at;
    return true;
  }

  // The windows check (task-12 round 1, C): while a window in fullscreen holds presenting,
  // the windows are asked for again, at most every 10 s, or at once (force: a report that
  // changes a frame's). A window found out of fullscreen ended at the check, and presenting
  // follows by a change, behind the writer, which never waits for the list.
  function checkWindows(force) {
    const { signature, ignoredSignature } = latest.presenting;
    if (!fullscreen.length || !signature || signature === ignoredSignature) return;
    if (!force && Number.isFinite(windowsAsked) && CJState.now() - windowsAsked < CHECK_MS) return;
    readWindows().then((changed) => (changed ? change(() => []) : null)).catch(warn);
  }

  const kindsOf = (kinds) => (Array.isArray(kinds) ? KINDS.filter((kind) => kinds.includes(kind)) : []);

  // A frame's report as stored; display counts only in an active one.
  function reportOf(value, at) {
    const active = isObject(value) && value.active === true;
    return { active, kinds: kindsOf(value && value.kinds), display: active && value.display === true, at };
  }

  const sameReport = (a, b) => a.active === b.active && a.display === b.display && a.kinds.join() === b.kinds.join();

  // session `live` as stored, in the mirror's shape; what cannot be read counts as nothing.
  function readState(stored) {
    const state = { tabs: {}, presenting: emptyPresenting() };
    if (!isObject(stored)) return state;
    for (const [tabId, record] of Object.entries(isObject(stored.tabs) ? stored.tabs : {})) {
      if (!isObject(record) || typeof record.site !== 'string' || !isObject(record.frames)) continue;
      const frames = {};
      for (const [documentId, report] of Object.entries(record.frames).slice(-MAX_FRAMES)) {
        if (isObject(report) && Number.isFinite(report.at)) frames[documentId] = reportOf(report, report.at);
      }
      const endedAt = Number.isFinite(record.endedAt) ? record.endedAt : null;
      state.tabs[tabId] = { incognito: record.incognito === true, site: record.site, endedAt, frames };
    }
    const presenting = isObject(stored.presenting) ? stored.presenting : {};
    state.presenting = {
      signature: typeof presenting.signature === 'string' ? presenting.signature : '',
      endedAt: Number.isFinite(presenting.endedAt) ? presenting.endedAt : null,
      ignoredSignature: typeof presenting.ignoredSignature === 'string' ? presenting.ignoredSignature : null,
    };
    return state;
  }

  // Reads session `live` and the windows into memory: once per worker. With no incognito
  // window open, the incognito records are what a purge whose write failed left behind:
  // they go, and that is written, behind whatever the writer is doing. When Chrome does not
  // list the windows, those the stored signal has in fullscreen stay so (presenting stays as
  // it was) until a windows check lists them.
  function ensureLoaded() {
    if (!loading) {
      loading = (async () => {
        const at = CJState.now();
        const [stored, windows] = await Promise.all([CJState.get('session', 'live', undefined), windowsNow()]);
        const state = readState(stored);
        if (windows && !windows.some((win) => win.incognito)) {
          state.tabs = Object.fromEntries(Object.entries(state.tabs).filter(([, record]) => !record.incognito));
        }
        fullscreen = windows ? fullscreenIds(windows) : windowIdsOf(state.presenting.signature);
        fullscreenAt = at;
        if (windows) windowsAsked = at;
        written = stored === undefined ? undefined : JSON.stringify(stored);
        latest = state;
        unsaved = stored !== undefined && JSON.stringify(state) !== written;
        if (unsaved) {
          writeQueued = true;
          CJState.writer.run(flush).catch(() => {});
        }
      })();
      loading.catch(() => { loading = null; });
    }
    return loading;
  }

  // One change, as one writer task queued now: apply(now, given) replaces what it changes in
  // the mirror and returns the holds it ends; given is what input, a promise begun before the
  // task was queued (a frames check), resolved to, or null. It counts as queued until apply
  // runs, so nothing that waits for no queued change comes between. The task looks at now,
  // and the last change of a burst (none queued behind it) writes. The holds ended are
  // released once the task is done. Never rejects; an unexpected failure is logged once.
  function change(apply, input = null) {
    queued += 1;
    let counted = true;
    const begun = () => {
      if (counted) queued -= 1;
      counted = false;
    };
    const task = CJState.writer.run(async () => {
      let released = [];
      try {
        const given = input ? await input.catch(() => null) : null;
        await ensureLoaded();
        begun();
        const now = CJState.now();
        const before = latest;
        released = apply(now, given);
        if (latest !== before) unsaved = true;
        released = released.concat(look(now));
      } finally {
        begun();
        if (queued === 0 && latest) await flush();
      }
      return released;
    });
    return task.then(release).catch(warn);
  }

  // The tab's record goes, and its hold ends now. Inside a change.
  function dropTab(tabId, now) {
    const record = latest.tabs[tabId];
    forgetTab(tabId);
    if (!record) return [];
    // A capture that lapsed before the tab went ended then, not now.
    observe(now);
    const { [tabId]: _gone, ...tabs } = latest.tabs;
    latest = { ...latest, tabs };
    return [{ tabId: Number(tabId), site: record.site, incognito: record.incognito }];
  }

  // The tab shows a new top document (onTopCommit): the reports of the documents before it go,
  // as those documents have. A page of another site, or no web page, ends the old page's hold
  // at once, and it is released. On the same site the hold ends at the commit if a report was
  // still active (at that report's lapse, if it came first), and lasts 60 s more. A report
  // from the new document, had one come first, stays. Inside a change.
  function leavePage(tabId, documentId, site, now) {
    const record = latest.tabs[tabId];
    checked.delete(tabId);
    if (!record) return [];
    if (record.site !== site) return dropTab(tabId, now);
    // A capture that lapsed before the commit ended then, not now.
    observe(now);
    let endedAt = Number.isFinite(record.endedAt) ? record.endedAt : null;
    const frames = {};
    for (const [id, report] of Object.entries(record.frames)) {
      if (id === documentId) {
        frames[id] = report;
        continue;
      }
      if (report.active) {
        const end = endOf(tabId, id, report, now);
        endedAt = endedAt === null ? end : Math.max(endedAt, end);
      }
      forget(tabId, id);
    }
    latest = { ...latest, tabs: { ...latest.tabs, [tabId]: { ...record, endedAt, frames } } };
    return [];
  }

  // The documents Chrome lists in the tab now (webNavigation.getAllFrames), as a set of
  // documentIds; null when it cannot say: the tab has gone, the call fails, or no list comes
  // in 2 s.
  async function documentsOf(tabId) {
    const frames = await answer(() => chrome.webNavigation.getAllFrames({ tabId: Number(tabId) }));
    if (!Array.isArray(frames)) return null;
    return new Set(frames.filter(isObject).map((f) => f.documentId).filter((id) => typeof id === 'string'));
  }

  // A check of the tab's frames, begun now: resolves to {documents, at}, documentsOf's
  // answer and the check's time.
  function listFrames(tabId, now) {
    checked.set(tabId, now);
    return documentsOf(tabId).then((documents) => ({ documents, at: now }));
  }

  // The frames check for a report from documentId, when one is due: the report must be from
  // a document the tab still has (verify: it would start a record, or add a frame the record
  // does not know; round 1 E), or the tab has another frame's report active and this report
  // changes its frame's (changes), or the tab's frames were last checked 10 s ago or more
  // (task-12-concern-rulings B). Begins at once (listFrames). null when none is due.
  function checkFrames(tabId, documentId, verify, changes, now) {
    if (!verify) {
      const record = latest.tabs[tabId];
      if (!record || !Object.entries(record.frames).some(([id, report]) => id !== documentId && report.active)) return null;
      const last = checked.get(tabId);
      if (!changes && Number.isFinite(last) && now - last < CHECK_MS) return null;
    }
    return listFrames(tabId, now);
  }

  // When the tab's frames are next to be checked for a report gone silent (task-12 round 1,
  // D): an active report unheard for 12 s, before it lapses, at most 10 s after the last
  // check. null when no report needs one.
  function checkDue(tabId, record) {
    const last = checked.get(tabId);
    const after = Number.isFinite(last) ? last + CHECK_MS : -Infinity;
    let due = null;
    for (const [documentId, report] of Object.entries(record.frames)) {
      if (!report.active) continue;
      const seen = lastSeen(tabId, documentId, report);
      const at = Math.max(seen + SILENT_MS, after);
      if (at < seen + LAPSE_MS && (due === null || at < due)) due = at;
    }
    return due;
  }

  // A report gone silent: the tab's frames are checked now, and the reports of the documents
  // Chrome no longer lists end at the check (endGone), by a change behind the writer, which
  // never waits for the list.
  function checkSilent(tabId, now) {
    listFrames(tabId, now).then((listing) => {
      if (!goneFrom(tabId, latest.tabs[tabId], listing, null).length) return null;
      return change((at) => {
        endGone(tabId, listing, null, at);
        return [];
      });
    }).catch(warn);
  }

  // The documentIds of the record's active reports, but except's, that a frames check found
  // gone: not in Chrome's list, and last heard from before the check began (a document heard
  // from since, even in the same millisecond, may be too new for the list). None when Chrome
  // could not say.
  function goneFrom(tabId, record, listing, except) {
    if (!record || !listing || !listing.documents) return [];
    return Object.entries(record.frames)
      .filter(([id, report]) => id !== except && report.active && !listing.documents.has(id) && lastSeen(tabId, id, report) < listing.at)
      .map(([id]) => id);
  }

  // A frames check's result: the reports goneFrom finds end at the check (at their lapse, if
  // that came first), and go. Inside a change.
  function endGone(tabId, listing, except, now) {
    const record = latest.tabs[tabId];
    const gone = goneFrom(tabId, record, listing, except);
    if (!gone.length) return;
    // A capture that lapsed before the check ended then, not now.
    observe(now);
    let endedAt = Number.isFinite(record.endedAt) ? record.endedAt : null;
    const frames = { ...record.frames };
    for (const id of gone) {
      const end = endOf(tabId, id, frames[id], listing.at);
      endedAt = endedAt === null ? end : Math.max(endedAt, end);
      delete frames[id];
      forget(tabId, id);
    }
    latest = { ...latest, tabs: { ...latest.tabs, [tabId]: { ...record, endedAt, frames } } };
  }

  // LIVE_STATE's change: the frame's report becomes `report`, heard at its time; `before` is
  // when the frame was heard from before it, and listing a frames check's result, or null. A
  // tab's record starts with its first active report. An active report that would start a
  // record, or add a frame the record does not know, from a document the check found gone (a
  // late report from a page the tab has left) counts for nothing (round 1 E); when Chrome
  // could not say, it counts. When the tab shows another site's page, or Chrome moved it to
  // the other store, the old page's hold ends at once and a record starts for the new one.
  // The tab's reports from frames the check found gone end. A frame that ends ends the hold
  // at that time, or its report's lapse if that came first; past 16 frames, the one heard
  // from longest ago goes.
  function applyReport(tabId, documentId, site, incognito, report, before, now, listing) {
    let released = [];
    let record = latest.tabs[tabId];
    const same = Boolean(record) && record.site === site && record.incognito === incognito;
    if (report.active && !(same && record.frames[documentId]) && listing && listing.documents && !listing.documents.has(documentId)) {
      forget(tabId, documentId);
      if (same) endGone(tabId, listing, documentId, now);
      return released;
    }
    if (record && !same) {
      released = dropTab(tabId, now);
      if (report.active) hear(tabId, documentId, report.at);
      record = null;
    }
    if (record) {
      endGone(tabId, listing, documentId, now);
      record = latest.tabs[tabId];
    }
    const known = record ? record.frames[documentId] : undefined;
    if (!known && !report.active) return released;
    const frames = { ...(record ? record.frames : {}), [documentId]: report };
    let endedAt = record ? record.endedAt : null;
    const ends = (at) => { endedAt = Number.isFinite(endedAt) ? Math.max(endedAt, at) : at; };
    if (known && known.active && !report.active) {
      ends(Math.min(report.at, Math.max(Number.isFinite(before) ? before : -Infinity, known.at) + LAPSE_MS));
    }
    const ids = Object.keys(frames);
    if (ids.length > MAX_FRAMES) {
      ids.sort((a, b) => lastSeen(tabId, a, frames[a]) - lastSeen(tabId, b, frames[b]));
      for (const id of ids.slice(0, ids.length - MAX_FRAMES)) {
        if (frames[id].active) ends(endOf(tabId, id, frames[id], report.at));
        delete frames[id];
        forget(tabId, id);
      }
    }
    latest = { ...latest, tabs: { ...latest.tabs, [tabId]: { incognito, site, endedAt, frames } } };
    return released;
  }

  // content.js's LIVE_STATE from a frame of a tab showing a web page; a frame not shown
  // (prerendering, in the back/forward cache), or a sender with no tab or document, counts
  // for nothing. A report that changes nothing, from a frame whose report was written less
  // than 20 s ago, costs the writer nothing: it is heard, and the look a read makes is made;
  // a frames check it makes costs the writer something only when it finds a frame gone. An
  // active report from a frame the record does not know, or one handled while other changes
  // are queued (the record may change before it is applied), has its document checked. A
  // report that changes a frame's has the windows checked while one holds presenting.
  // Never rejects.
  async function onLiveState(sender, msg) {
    try {
      const tab = sender && sender.tab;
      if (!tab || !Number.isInteger(tab.id) || tab.id < 0 || typeof sender.documentId !== 'string' || !sender.documentId) return;
      if (sender.documentLifecycle !== undefined && sender.documentLifecycle !== 'active') return;
      const site = webSiteOf(tab.url);
      if (!site) return;
      const tabId = String(tab.id);
      const { documentId } = sender;
      const incognito = tab.incognito === true;
      const now = CJState.now();
      const report = reportOf(msg, now);
      const frames = heard.get(tabId);
      const before = frames ? frames.get(documentId) : undefined;
      if (report.active) hear(tabId, documentId, now);
      else forget(tabId, documentId);
      if (!latest) await ensureLoaded();
      const record = latest.tabs[tabId];
      const same = Boolean(record) && record.site === site && record.incognito === incognito;
      const known = same ? record.frames[documentId] : undefined;
      // Whether the report changes its frame's; else it is a heartbeat, or says again that a
      // frame the record does not have is not live.
      const changes = known ? !sameReport(known, report) : report.active;
      const verify = report.active && (!known || queued > 0);
      const listing = verify || same ? checkFrames(tabId, documentId, verify, changes, now) : null;
      if (queued === 0 && (known ? !changes && now - known.at < REFRESH_MS : !report.active && (!record || record.site === site))) {
        afterRead(look(now));
        const found = listing && await listing;
        if (found && goneFrom(tabId, latest.tabs[tabId], found, documentId).length) {
          await change((at) => {
            endGone(tabId, found, documentId, at);
            return [];
          });
        }
        return;
      }
      await change((at, found) => applyReport(tabId, documentId, site, incognito, report, before, at, found), listing);
      if (changes) checkWindows(true);
    } catch (e) {
      warn(e);
    }
  }

  // webNavigation.onCommitted (task-12-concern-rulings A): a new top document in the tab, as
  // CJHolds and CJTabs take one: a top-frame commit, not a prerendering page's (a prerendered
  // page that is shown commits again, and counts). The old page's reports end (leavePage).
  // With no change queued, that is at once, as a read's look is, so every read sees it
  // straight away, even one that does not wait for the writer (the holds a cookie is judged
  // against); its write and release follow behind the writer. Else it is a change, after
  // those queued. Nothing is queued for a tab with no record. Never rejects.
  async function onTopCommit(details) {
    try {
      if (!isObject(details) || details.parentFrameId !== -1 || details.documentLifecycle === 'prerender') return;
      if (!Number.isInteger(details.tabId) || details.tabId < 0) return;
      const tabId = String(details.tabId);
      const leave = (now) => leavePage(tabId, details.documentId, webSiteOf(details.url), now);
      if (!latest) await ensureLoaded();
      if (queued > 0) {
        await change(leave);
        return;
      }
      if (!latest.tabs[tabId]) {
        forgetTab(tabId);
        return;
      }
      const now = CJState.now();
      const before = latest;
      const released = leave(now);
      if (latest !== before) unsaved = true;
      afterRead(released.concat(look(now)));
    } catch (e) {
      warn(e);
    }
  }

  // windows.onBoundsChanged, onCreated and onRemoved: the windows in fullscreen, as Chrome
  // lists them now. A window's fullscreen starts or ends presenting. Never rejects.
  async function onWindowsChanged() {
    try {
      await ensureLoaded();
      if (await readWindows()) await change(() => []);
    } catch (e) {
      warn(e);
    }
  }

  // A closed tab, or one Chrome replaced: its record goes, and its site's cookies are judged
  // again. Nothing is queued for a tab with no record. Never rejects.
  async function onTabRemoved(tabId) {
    try {
      const key = String(tabId);
      await ensureLoaded();
      if (!latest.tabs[key] && queued === 0) {
        forgetTab(key);
        return;
      }
      await change((now) => dropTab(key, now));
    } catch (e) {
      warn(e);
    }
  }

  // The popup's actions. "Not in a call?" (live-session): the live hold of the tab's site ends
  // now, its frame reports go, and no report holds the site for an hour (CJHolds' live
  // suppression). "Turn back on now" (presenting): the signal is ignored until it changes,
  // and a presenting hold in its 60 s after ends now. {ok: false} for a tab that is gone or
  // not on a web page ("Not in a call?"), and for any other reason.
  async function turnBackOn(tabId, reason) {
    if (reason === 'live-session') {
      const result = await CJHolds.turnBackOn(tabId, 'live');
      if (!result || !result.ok) return { ok: false };
      await change((now) => dropTab(String(tabId), now));
      return { ok: true };
    }
    if (reason === 'presenting') {
      await change((now) => {
        observe(now);
        const { signature } = latest.presenting;
        latest = { ...latest, presenting: { ...latest.presenting, ...(signature ? { ignoredSignature: signature } : { endedAt: null }) } };
        return [];
      });
      return { ok: true };
    }
    return { ok: false };
  }

  // The live holds for a tab: {live: {until} | null, presenting: {until} | null}. until is
  // null while the signal is on. Live is the tab's own; presenting is every tab's. "Not in a
  // call?" is the policy's to apply (holdSuppress). Read-only, but for the holds a look ends,
  // and the checks it begins: a window that holds presenting is looked for again at most
  // every 10 s (checkWindows), and what that finds follows behind the writer.
  async function forTab(tabId) {
    try {
      await ensureLoaded();
      const now = CJState.now();
      afterRead(look(now));
      checkWindows(false);
      const record = latest.tabs[String(tabId)];
      return { live: record ? liveOf(String(tabId), record, now) : null, presenting: presentingOf(now) };
    } catch (e) {
      warn(e);
      return { live: null, presenting: null };
    }
  }

  // The top sites of one store's live tabs (CJPauses.heldState): their own cookies and those
  // partitioned under them are held, unless "Not in a call?" suppresses the site. Presenting
  // holds none.
  async function heldSites(incognito) {
    try {
      await ensureLoaded();
      const now = CJState.now();
      afterRead(look(now));
      const sites = Object.values(latest.tabs).filter((record) => record.incognito === Boolean(incognito)).map((record) => record.site);
      if (!sites.length) return new Set();
      const { suppress } = await CJHolds.current(Boolean(incognito));
      const suppressed = (site) => isObject(suppress[site]) && Number.isFinite(suppress[site].live) && suppress[site].live > now;
      return new Set(sites.filter((site) => !suppressed(site)));
    } catch (e) {
      warn(e);
      return new Set();
    }
  }

  // Whether a live session is known in any tab, its 60 s after included (CJLifecycle.welcome).
  // When that cannot be read, it counts as known: the welcome page waits.
  async function anyLive() {
    try {
      await ensureLoaded();
      afterRead(look(CJState.now()));
      return Object.keys(latest.tabs).length > 0;
    } catch (e) {
      warn(e);
      return true;
    }
  }

  // The last incognito window closed (CJLifecycle.onWindowRemoved): the incognito tabs'
  // records go, and the incognito store goes with its cookies, so nothing is released. It
  // runs inside that writer task, so it writes at once. A write that fails is made by the
  // next change, or at the next worker's first load (ensureLoaded). Never rejects.
  async function purgeIncognito() {
    try {
      await ensureLoaded();
      const tabs = {};
      for (const [tabId, record] of Object.entries(latest.tabs)) {
        if (record.incognito) forgetTab(tabId);
        else tabs[tabId] = record;
      }
      if (Object.keys(tabs).length !== Object.keys(latest.tabs).length) {
        latest = { ...latest, tabs };
        unsaved = true;
      }
      const released = look(CJState.now());
      await flush();
      if (released.length) release(released).catch(warn);
    } catch (e) {
      warn(e);
    }
  }

  return { onLiveState, onTopCommit, onWindowsChanged, onTabRemoved, turnBackOn, forTab, heldSites, anyLive, purgeIncognito };
})();
