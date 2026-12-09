'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// The broken-site report's worker side (spec 5.10; stories F3, F7, PC18).
// Diagnostics: session `diagnostics`, {[tabId]: {events, counts, names}}, one entry per tab:
// - events: the last 50 of what Cookie Jar did in the tab, each with its time, at: the state a
//   top document's init found (mode: the mode, whether auto-reject is on, the policy's
//   reasons; the same state again adds none), what the engine reported and decided (engine:
//   platform, action, why), and the automatic pauses (auto-pause: reason);
// - counts: the tab's deletions (CJCookies.count: the cookies of its top site and frame sites,
//   as its badge counts them), one bucket a minute, {at, byCategory, byRule}, kept 10 minutes;
// - names: the deleted cookies' names, sanitised (CookieJarReport.sanitiseName), [{name, at}],
//   the 40 seen last, each kept 10 minutes from when it was last seen. A deletion never adds
//   an event, so a burst of them cannot push the engine's events out.
// The worker keeps them in memory (the mirror), read from storage at its first use. Every
// change is written through the writer 5 s after the first one since the last write, so a
// burst makes one write per 5 s at most; a worker that stops within those 5 s loses them. A
// tab's entry goes when the tab closes or Chrome replaces it (onTabRemoved), and each write
// drops the entries of tabs that are no longer open, so an incognito tab's go with it.
// The report: BUILD_REPORT's preview (build) opens, stores and sends nothing. OPEN_REPORT
// (open) opens the GitHub issue form with the fields the preview showed, or stores them as
// the draft, session `reportDraft` {text, at, incognito}, and opens the full page's contact
// form, which takes the draft once (takeDraft), within 10 minutes. Every tab it opens opens in
// the background while the reported tab is live (CJLive) or its window is fullscreen. A draft
// made from an incognito tab goes with the last incognito window (purgeIncognito).
const CJReport = (() => {
  const KEY = 'diagnostics';
  const DRAFT_KEY = 'reportDraft';
  const MAX_EVENTS = 50;
  const MAX_NAMES = 40;
  const MAX_BUCKETS = 10;
  const KEEP_MS = 10 * 60 * 1000;
  const BUCKET_MS = 60 * 1000;
  const WRITE_MS = 5000;
  const DRAFT_MS = 10 * 60 * 1000;
  // A word an event stores (a mode, platform, action, reason), 64 characters at most; a mode's
  // reasons, 10 at most.
  const WORD_CHARS = 64;
  const MAX_REASONS = 10;
  // The fields OPEN_REPORT takes, each 20,000 characters at most.
  const FIELDS = ['title', 'site', 'version', 'whatHappened', 'diagnostics'];
  const FIELD_CHARS = 20000;
  const FULLSCREEN_STATES = new Set(['fullscreen', 'locked-fullscreen']);

  const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const list = (value) => (Array.isArray(value) ? value : []);
  const warn = (e) => console.warn('Cookie Jar: could not keep the report diagnostics', e);
  // A tab's key in the mirror: its id as a string; null for no tab.
  const keyOf = (tabId) => (Number.isInteger(tabId) && tabId >= 0 ? String(tabId) : null);
  const word = (value) => (typeof value === 'string' ? value.slice(0, WORD_CHARS) : null);
  // A count's key: a word, never one an object takes as no key of its own.
  const countKey = (value) => {
    const key = word(value);
    return key && key !== '__proto__' ? key : 'unknown';
  };

  // The mirror: String(tabId) -> {events, counts, names}; null until read.
  let mirror = null;
  // What storage holds, as JSON, so a write that would change nothing is skipped.
  let written;
  // The changes made before the mirror was read: applied in order once it is.
  let early = [];
  // The mirror's read, shared by every caller.
  let loading = null;
  // The write waiting for its 5 s, or null; whether a write is under way, from its 5 s to its
  // end, and whether changes came meanwhile: their write waits 5 s from its end.
  let timer = null;
  let writing = false;
  let more = false;
  // The draft's expiry, or null.
  let draftTimer = null;

  // An event as stored, at the time given; null for one of a kind not kept.
  function eventOf(event, at) {
    if (!isObject(event)) return null;
    switch (event.kind) {
      case 'mode':
        return {
          kind: 'mode',
          mode: word(event.mode),
          autoReject: event.autoReject === true,
          reasons: list(event.reasons).filter((reason) => typeof reason === 'string').slice(0, MAX_REASONS).map(word),
          at,
        };
      case 'engine':
        return {
          kind: 'engine', platform: word(event.platform), action: word(event.action), ...(event.why ? { why: word(event.why) } : {}), at,
        };
      case 'auto-pause':
        return { kind: 'auto-pause', reason: word(event.reason), at };
      default:
        return null;
    }
  }

  // The last mode event of a list, or null; and whether two say the same.
  const lastMode = (events) => events.findLast((event) => event.kind === 'mode') || null;
  const sameMode = (a, b) => Boolean(a) && Boolean(b) && a.mode === b.mode && a.autoReject === b.autoReject
    && list(a.reasons).join(' ') === list(b.reasons).join(' ');

  // An entry as stored, or null for one that cannot be read; each list capped.
  function entryFrom(stored) {
    if (!isObject(stored)) return null;
    const timed = (item) => isObject(item) && Number.isFinite(item.at);
    return {
      events: list(stored.events).filter((event) => timed(event) && eventOf(event, event.at)).slice(-MAX_EVENTS),
      counts: list(stored.counts).filter((bucket) => timed(bucket) && isObject(bucket.byCategory) && isObject(bucket.byRule))
        .slice(-MAX_BUCKETS),
      names: list(stored.names).filter((entry) => timed(entry) && typeof entry.name === 'string').slice(-MAX_NAMES),
    };
  }

  // The counts and names of the last 10 minutes, each list capped.
  function tidy(entry, now) {
    entry.counts = entry.counts.filter((bucket) => bucket.at > now - KEEP_MS).slice(-MAX_BUCKETS);
    entry.names = entry.names.filter((name) => name.at > now - KEEP_MS).slice(-MAX_NAMES);
  }

  const isEmpty = (entry) => !entry.events.length && !entry.counts.length && !entry.names.length;

  // The mirror, read once from storage: an entry that cannot be read is left out. A read that
  // fails starts it empty (a report then shows less). The changes made meanwhile apply then.
  function load() {
    if (!loading) {
      loading = CJState.get('session', KEY, {}).then((stored) => {
        written = JSON.stringify(stored);
        return stored;
      }, (e) => {
        warn(e);
        return {};
      }).then((stored) => {
        mirror = new Map();
        for (const [key, value] of Object.entries(isObject(stored) ? stored : {})) {
          const entry = /^\d+$/.test(key) ? entryFrom(value) : null;
          if (entry) mirror.set(key, entry);
        }
        const changes = early;
        early = [];
        for (const apply of changes) apply();
        if (changes.length) schedule();
      });
    }
    return loading;
  }

  // A change to the mirror: at once when it is read, else once it is; written later (schedule).
  function change(apply) {
    if (mirror) {
      apply();
      schedule();
      return;
    }
    early.push(apply);
    load();
  }

  function entryOf(key) {
    if (!mirror.has(key)) mirror.set(key, { events: [], counts: [], names: [] });
    return mirror.get(key);
  }

  function schedule() {
    if (writing) {
      more = true;
      return;
    }
    if (timer !== null) return;
    timer = setTimeout(() => {
      timer = null;
      writing = true;
      CJState.writer.run(flush).catch(warn).finally(() => {
        writing = false;
        if (!more) return;
        more = false;
        schedule();
      });
    }, WRITE_MS);
  }

  // Inside a writer task: the entries of tabs no longer open go, so do counts and names older
  // than 10 minutes and the entries left empty, and the mirror is written when that changes
  // what storage holds. Rejects when the write fails: the next change writes again.
  async function flush() {
    if (!mirror) return;
    let open = null;
    try {
      open = new Set((await chrome.tabs.query({})).map((tab) => String(tab.id)));
    } catch (_) { /* none is taken for closed */ }
    const now = CJState.now();
    for (const [key, entry] of mirror) {
      if (open && !open.has(key)) {
        mirror.delete(key);
        continue;
      }
      tidy(entry, now);
      if (isEmpty(entry)) mirror.delete(key);
    }
    const value = Object.fromEntries(mirror);
    const json = JSON.stringify(value);
    if (json === written) return;
    if (mirror.size) await chrome.storage.session.set({ [KEY]: value });
    else await chrome.storage.session.remove(KEY);
    written = json;
  }

  // What Cookie Jar did in a tab, now (eventOf): kept, the last 50; a mode event that says what
  // the tab's last one says adds nothing. Not inside a writer task's queue: it queues nothing.
  function record(tabId, event) {
    const key = keyOf(tabId);
    const stored = key && eventOf(event, CJState.now());
    if (!stored) return;
    change(() => {
      const entry = entryOf(key);
      if (stored.kind === 'mode' && sameMode(lastMode(entry.events), stored)) return;
      entry.events.push(stored);
      if (entry.events.length > MAX_EVENTS) entry.events.splice(0, entry.events.length - MAX_EVENTS);
    });
  }

  // The mode event for a decision, now: the mode, whether auto-reject is on, the policy's reasons.
  async function modeEvent(decision) {
    const prefs = await CJPolicy.getPrefs();
    return {
      kind: 'mode',
      mode: prefs.mode,
      autoReject: Boolean(prefs.autoConsent && prefs.autoConsent.enabled),
      reasons: list(decision && decision.reasons).map((reason) => reason.reason),
    };
  }

  // A top document's init (CJEngine): the state it found, as a mode event. Never rejects.
  async function recordMode(tabId, decision) {
    try {
      record(tabId, await modeEvent(decision));
    } catch (e) {
      warn(e);
    }
  }

  // A confirmed deletion counted on the tab (CJCookies.count): in its minute's bucket, by
  // category and by rule, and its name, sanitised, as seen now. Never an event.
  function deleted(tabId, { category, rule, name } = {}) {
    const key = keyOf(tabId);
    if (!key) return;
    const at = CJState.now();
    const minute = Math.floor(at / BUCKET_MS) * BUCKET_MS;
    const byCategory = countKey(category);
    const byRule = countKey(rule);
    const shown = CookieJarReport.sanitiseName(name);
    change(() => {
      const entry = entryOf(key);
      let bucket = entry.counts[entry.counts.length - 1];
      if (!bucket || bucket.at !== minute) {
        bucket = { at: minute, byCategory: {}, byRule: {} };
        entry.counts.push(bucket);
      }
      bucket.byCategory[byCategory] = (Object.hasOwn(bucket.byCategory, byCategory) ? bucket.byCategory[byCategory] : 0) + 1;
      bucket.byRule[byRule] = (Object.hasOwn(bucket.byRule, byRule) ? bucket.byRule[byRule] : 0) + 1;
      if (shown) {
        const seen = entry.names.findIndex((entryName) => entryName.name === shown);
        if (seen >= 0) entry.names.splice(seen, 1);
        entry.names.push({ name: shown, at });
      }
      tidy(entry, at);
    });
  }

  // The tab closed, or Chrome replaced it: its entry goes.
  function onTabRemoved(tabId) {
    const key = keyOf(tabId);
    if (key) change(() => mirror.delete(key));
  }

  // The tab's page and its site; {tab: null} when it is gone.
  async function pageOf(tabId) {
    let tab = null;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch (_) {
      return { tab: null, site: null, isPublic: false };
    }
    const record = await CJState.writer.run(() => CJTabs.getTab(tabId));
    const url = CJPolicy.pageUrlOf(record, tab);
    const site = CookieJarSite.siteOf(url);
    return { tab, site, isPublic: Boolean(site) && CookieJarSite.isPublic(url) };
  }

  // BUILD_REPORT: the preview of the tab's report, {text, fields, site, isPublic}. The site is
  // in the fields only with includeSite, the cookie names only with includeNames; site and
  // isPublic name the tab's site whichever is ticked, for the popup's box (unticked by default
  // when it is not public, F7). The state now ends the events, when it differs from the last
  // one recorded. Nothing is stored, opened or sent.
  async function build(tabId, { includeSite, includeNames, whatHappened } = {}) {
    const { tab, site, isPublic } = await pageOf(tabId);
    await load();
    const now = CJState.now();
    const entry = mirror.get(String(tabId)) || { events: [], counts: [], names: [] };
    const events = [...entry.events];
    if (tab) {
      try {
        const current = eventOf(await modeEvent(await CJPolicy.forTab(tabId)), now);
        if (!sameMode(lastMode(events), current)) events.push(current);
      } catch (e) {
        warn(e);
      }
    }
    const diagnostics = {
      events: events.slice(-MAX_EVENTS),
      counts: entry.counts.filter((bucket) => bucket.at > now - KEEP_MS),
      names: entry.names.filter((name) => name.at > now - KEEP_MS),
    };
    const fields = CookieJarReport.fieldsOf(diagnostics, {
      site: includeSite === true ? site : null,
      version: chrome.runtime.getManifest().version,
      whatHappened,
      includeNames: includeNames === true,
    });
    return { text: CookieJarReport.textOf(fields), fields, site, isPublic };
  }

  // The fields OPEN_REPORT was given, as strings, each capped.
  const fieldsFrom = (fields) => Object.fromEntries(FIELDS.map((key) => {
    const value = isObject(fields) ? fields[key] : undefined;
    return [key, typeof value === 'string' ? value.slice(0, FIELD_CHARS) : ''];
  }));

  // Where a tab the report opens goes: in front, unless the reported tab is live or its
  // window fullscreen; in the reported tab's window when it is a normal one (Chrome opens an
  // extension page from an incognito one in a regular window).
  async function placeFor(tab) {
    if (!tab) return { active: true };
    let win = null;
    try {
      win = await chrome.windows.get(tab.windowId);
    } catch (_) { /* gone: the current window */ }
    const live = (await CJLive.forTab(tab.id)).live !== null;
    const fullscreen = Boolean(win) && FULLSCREEN_STATES.has(win.state);
    return { active: !live && !fullscreen, ...(win && win.type === 'normal' ? { windowId: win.id } : {}) };
  }

  // The draft goes 10 minutes after the last one was made, if it is still there (a worker
  // that stops before then leaves it: takeDraft never hands over an older one).
  function expireDraft() {
    if (draftTimer !== null) clearTimeout(draftTimer);
    draftTimer = setTimeout(() => {
      draftTimer = null;
      CJState.writer.run(async () => {
        const draft = await CJState.get('session', DRAFT_KEY, undefined);
        if (draft !== undefined && !fresh(draft, CJState.now())) await chrome.storage.session.remove(DRAFT_KEY);
      }).catch(warn);
    }, DRAFT_MS);
  }

  // Whether a stored draft can still be handed over: readable, and less than 10 minutes old.
  const fresh = (draft, now) => isObject(draft) && typeof draft.text === 'string' && Number.isFinite(draft.at) && now - draft.at < DRAFT_MS;

  // OPEN_REPORT, after the person's confirming click: route 'github' opens the issue form
  // with the fields (CookieJarReport.buildUrl); 'private' stores the fields' text as the
  // draft, marked incognito when the reported tab is (or cannot be read), and opens the full
  // page's contact form, which takes it. Placed as placeFor says. {ok: true}, or {ok: false}
  // for a route it does not know.
  async function open(tabId, route, fields) {
    if (route !== 'github' && route !== 'private') return { ok: false };
    const f = fieldsFrom(fields);
    let tab = null;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch (_) { /* gone: in front, in the current window */ }
    const place = await placeFor(tab);
    if (route === 'github') {
      await chrome.tabs.create({ url: CookieJarReport.buildUrl(f), ...place });
      return { ok: true };
    }
    const draft = { text: CookieJarReport.textOf(f), at: CJState.now(), incognito: tab ? tab.incognito === true : true };
    await CJState.writer.run(() => chrome.storage.session.set({ [DRAFT_KEY]: draft }));
    expireDraft();
    await chrome.tabs.create({ url: chrome.runtime.getURL(`fullpage/fullpage.html?panel=contact&report=1&from=${tabId}`), ...place });
    return { ok: true };
  }

  // TAKE_REPORT_DRAFT: {text} of the draft, once: it goes as it is taken. null when there is
  // none, or it is 10 minutes old (it goes too).
  function takeDraft() {
    return CJState.writer.run(async () => {
      const draft = await CJState.get('session', DRAFT_KEY, undefined);
      if (draft === undefined) return null;
      await chrome.storage.session.remove(DRAFT_KEY);
      return fresh(draft, CJState.now()) ? { text: draft.text } : null;
    });
  }

  // The last incognito window closed (CJLifecycle.onWindowRemoved, inside its writer task): a
  // draft made from an incognito tab goes, and so, at once, do the entries of the tabs that
  // closed with it. Queues nothing on the writer. Never rejects.
  async function purgeIncognito() {
    try {
      const draft = await CJState.get('session', DRAFT_KEY, undefined);
      if (draft !== undefined && !(isObject(draft) && draft.incognito === false)) await chrome.storage.session.remove(DRAFT_KEY);
      await load();
      await flush();
    } catch (e) {
      warn(e);
    }
  }

  return { record, recordMode, deleted, onTabRemoved, build, open, takeDraft, purgeIncognito };
})();
