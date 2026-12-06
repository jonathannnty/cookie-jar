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
// - A window in fullscreen or locked fullscreen, or a display capture a frame reports,
//   makes every tab presenting until 60 s after it ends. Presenting holds no cookie. "Turn
//   back on now" ignores the signal (signature: the fullscreen windows and the capturing
//   tabs) until it changes.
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
  // Changes queued on the writer and not yet begun; whether a read's write is queued.
  let queued = 0;
  let writeQueued = false;
  // Each frame's last active message, by tab id then documentId: in memory only.
  const heard = new Map();
  // The ids of the windows in fullscreen or locked fullscreen, ascending.
  let fullscreen = [];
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

  // When a frame's report was last heard from: its last message to this worker, else the
  // time it was last written (a worker that has just started).
  function lastSeen(tabId, documentId, report) {
    const frames = heard.get(tabId);
    const at = frames ? frames.get(documentId) : undefined;
    return Math.max(Number.isFinite(at) ? at : -Infinity, Number.isFinite(report.at) ? report.at : -Infinity);
  }

  const fresh = (tabId, documentId, report, now) => now < lastSeen(tabId, documentId, report) + LAPSE_MS;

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

  // When the sources of signature `from` that `to` no longer has ended: a tab's capture when
  // its last report of it lapsed, if it has (a report saying it ended changed the signal at
  // once); a window, a closed tab or a capture just ended, now.
  function sourcesEnd(from, to, now) {
    const still = new Set(to ? to.split(',') : []);
    let end = null;
    for (const source of from ? from.split(',') : []) {
      if (still.has(source)) continue;
      let at = now;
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

  // A look at now, by every read and change: presenting follows its signal, and the tabs
  // whose live hold has ended leave the mirror; they are returned, to be released. The
  // timer is set again for the earliest end that may come.
  function look(now) {
    const before = latest;
    observe(now);
    const ended = Object.entries(latest.tabs).filter(([tabId, record]) => !liveOf(tabId, record, now));
    if (ended.length) {
      const tabs = { ...latest.tabs };
      for (const [tabId] of ended) {
        delete tabs[tabId];
        heard.delete(tabId);
      }
      latest = { ...latest, tabs };
    }
    if (latest !== before) unsaved = true;
    schedule(now);
    return ended.map(([tabId, record]) => ({ tabId: Number(tabId), site: record.site, incognito: record.incognito }));
  }

  // The timer is set for the earliest end among the live holds, as their reports stand; a
  // report that comes meanwhile moves the end later, and the look at the timer sets it again.
  function schedule(now) {
    let at = null;
    for (const [tabId, record] of Object.entries(latest.tabs)) {
      const end = holdEnd(tabId, record);
      if (end !== null && (at === null || end < at)) at = end;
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

  const windowsNow = async () => {
    try {
      return await chrome.windows.getAll();
    } catch (_) {
      return null;
    }
  };

  const fullscreenIds = (windows) => (windows || [])
    .filter((win) => isObject(win) && Number.isInteger(win.id) && FULLSCREEN_STATES.has(win.state))
    .map((win) => win.id).sort((a, b) => a - b);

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
  // they go, and that is written, behind whatever the writer is doing.
  function ensureLoaded() {
    if (!loading) {
      loading = (async () => {
        const [stored, windows] = await Promise.all([CJState.get('session', 'live', undefined), windowsNow()]);
        const state = readState(stored);
        if (windows && !windows.some((win) => win.incognito)) {
          state.tabs = Object.fromEntries(Object.entries(state.tabs).filter(([, record]) => !record.incognito));
        }
        fullscreen = fullscreenIds(windows);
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

  // One change, as one writer task queued now: apply(now) replaces what it changes in the
  // mirror and returns the holds it ends. The task looks at now, and the last change of a
  // burst (none queued behind it) writes. The holds ended are released once the task is
  // done. Never rejects; an unexpected failure is logged once.
  function change(apply) {
    queued += 1;
    const task = CJState.writer.run(async () => {
      queued -= 1;
      let released = [];
      try {
        await ensureLoaded();
        const now = CJState.now();
        const before = latest;
        released = apply(now);
        if (latest !== before) unsaved = true;
        released = released.concat(look(now));
      } finally {
        if (queued === 0 && latest) await flush();
      }
      return released;
    });
    return task.then(release).catch(warn);
  }

  // The tab's record goes, and its hold ends now. Inside a change.
  function dropTab(tabId, now) {
    const record = latest.tabs[tabId];
    heard.delete(tabId);
    if (!record) return [];
    // A capture that lapsed before the tab went ended then, not now.
    observe(now);
    const { [tabId]: _gone, ...tabs } = latest.tabs;
    latest = { ...latest, tabs };
    return [{ tabId: Number(tabId), site: record.site, incognito: record.incognito }];
  }

  // LIVE_STATE's change: the frame's report becomes `report`, heard at its time; `before` is
  // when the frame was heard from before it. A tab's record starts with its first active
  // report. When the tab shows another site's page, or Chrome moved it to the other store,
  // the old page's hold ends at once and a record starts for the new one. A frame that ends
  // ends the hold at that time, or its report's lapse if that came first; past 16 frames,
  // the one heard from longest ago goes.
  function applyReport(tabId, documentId, site, incognito, report, before, now) {
    let released = [];
    let record = latest.tabs[tabId];
    if (record && (record.site !== site || record.incognito !== incognito)) {
      released = dropTab(tabId, now);
      if (report.active) hear(tabId, documentId, report.at);
      record = null;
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
        if (frames[id].active) ends(Math.min(report.at, lastSeen(tabId, id, frames[id]) + LAPSE_MS));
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
  // than 20 s ago, costs the writer nothing: it is heard, and the look a read makes is made.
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
      if (latest && queued === 0) {
        const record = latest.tabs[tabId];
        const known = record && record.site === site && record.incognito === incognito ? record.frames[documentId] : undefined;
        if (known ? sameReport(known, report) && now - known.at < REFRESH_MS : !report.active && (!record || record.site === site)) {
          afterRead(look(now));
          return;
        }
      }
      await change((at) => applyReport(tabId, documentId, site, incognito, report, before, at));
    } catch (e) {
      warn(e);
    }
  }

  // windows.onBoundsChanged, onCreated and onRemoved: the windows in fullscreen, as Chrome
  // lists them now. A window's fullscreen starts or ends presenting. Never rejects.
  async function onWindowsChanged() {
    try {
      await ensureLoaded();
      const windows = await windowsNow();
      if (!windows) return;
      const ids = fullscreenIds(windows);
      if (ids.join() === fullscreen.join()) return;
      fullscreen = ids;
      await change(() => []);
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
        heard.delete(key);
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
  // call?" is the policy's to apply (holdSuppress). Read-only, but for the holds a look ends.
  async function forTab(tabId) {
    try {
      await ensureLoaded();
      const now = CJState.now();
      afterRead(look(now));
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
        if (record.incognito) heard.delete(tabId);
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

  return { onLiveState, onWindowsChanged, onTabRemoved, turnBackOn, forTab, heldSites, anyLive, purgeIncognito };
})();
