'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// The broken-site report's worker side (spec 5.10; stories F3, F7, PC18).
// Diagnostics: session `diagnostics`, {[tabId]: {site, events, counts, names}}, one entry per
// tab, for one site: what was recorded while the tab was on it (F3). Each item comes with the
// site of the tab's page it is about (CookieJarSite.siteOf; null for a page with none). A
// top-level commit to another site (onTopCommit), or an item of another site (a page's first
// messages can come before its commit), starts the entry over for that site; the worker
// remembers the site the tab left, in memory only, and an item of it comes late, from the
// page before, and is not kept. A commit within the site keeps the entry, so a reload loop
// stays in view.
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
// The report: BUILD_REPORT's preview (build) opens, stores and sends nothing; it shows the
// entry only when it is for the site the tab is on, and with the site left out nothing in it
// names the site (CookieJarReport.fieldsOf, with the engine's rules limited to certain sites).
// OPEN_REPORT (open) opens the GitHub issue form with the fields the preview showed, or stores
// them as the draft, session `reportDraft` {text, at, incognito}, and opens the full page's
// contact form, which takes the draft once (takeDraft), within 10 minutes. Not for an
// incognito tab, or one that cannot be read (D-19: Chrome opens the full page in a regular
// window). Every tab it opens opens in the background while the reported tab is live (CJLive)
// or its window is fullscreen. A draft marked incognito all the same goes with the last
// incognito window (purgeIncognito), as a safeguard.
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

  // The mirror: String(tabId) -> {site, events, counts, names}; null until read.
  let mirror = null;
  // String(tabId) -> the site the tab's page left when its entry last started over, in
  // memory only: an item of that site comes late, from the page before.
  const left = new Map();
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
  // Bumped by clear(): a read or a write under way then keeps and writes nothing of before it.
  let epoch = 0;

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

  // A site as an item or an entry has it: a registrable domain, null for a page with none, or
  // undefined when it is not known.
  const siteValue = (value) => (typeof value === 'string' || value === null ? value : undefined);

  // An entry as stored, or null for one that cannot be read; each list capped. One whose site
  // cannot be read is shown in no report (build).
  function entryFrom(stored) {
    if (!isObject(stored)) return null;
    const timed = (item) => isObject(item) && Number.isFinite(item.at);
    return {
      site: siteValue(stored.site),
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
  // fails starts it empty (a report then shows less). The changes made meanwhile apply then. A
  // read that a Forget overtook (clear) leaves the mirror as the Forget left it.
  function load() {
    if (!loading) {
      const mine = epoch;
      loading = CJState.get('session', KEY, {}).then((stored) => {
        if (epoch === mine) written = JSON.stringify(stored);
        return stored;
      }, (e) => {
        warn(e);
        return {};
      }).then((stored) => {
        if (epoch !== mine) return;
        mirror = new Map();
        for (const [key, value] of Object.entries(isObject(stored) ? stored : {})) {
          const entry = /^\d+$/.test(key) ? entryFrom(value) : null;
          if (entry) mirror.set(key, entry);
        }
        const changes = early;
        early = [];
        let changed = false;
        for (const apply of changes) changed = apply() !== false || changed;
        if (changed) schedule();
      });
    }
    return loading;
  }

  // A change to the mirror: at once when it is read, else once it is; written later (schedule),
  // unless apply returns false: it changed nothing.
  function change(apply) {
    if (mirror) {
      if (apply() !== false) schedule();
      return;
    }
    early.push(apply);
    load();
  }

  // The tab's entry starts over for site; the site of the one it replaces is the site left.
  function startOver(key, entry, site) {
    if (entry && entry.site !== undefined) left.set(key, entry.site);
    else left.delete(key);
    const fresh = { site, events: [], counts: [], names: [] };
    mirror.set(key, fresh);
    return fresh;
  }

  // The tab's entry for an item about a page of site, or null when the item is not kept. One
  // of another site starts the entry over for it: the tab is there now, or about to be. One
  // of the site the tab left last is late, from the page before. One whose site is not known
  // (undefined) joins the entry there is.
  function entryFor(key, site) {
    const entry = mirror.get(key);
    if (site === undefined || (entry && entry.site === site)) return entry || null;
    if (entry && left.get(key) === site) return null;
    return startOver(key, entry, site);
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
  // what storage holds. A Forget while it asks Chrome for the tabs (clear, called outside a
  // writer task) leaves it nothing to write. Rejects when the write fails: the next change
  // writes again.
  async function flush() {
    if (!mirror) return;
    const mine = epoch;
    let open = null;
    try {
      open = new Set((await chrome.tabs.query({})).map((tab) => String(tab.id)));
    } catch (_) { /* none is taken for closed */ }
    if (epoch !== mine) return;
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

  // What Cookie Jar did in a tab, now (eventOf), about its page on site (entryFor): kept, the
  // last 50; a mode event that says what the tab's last one says adds nothing. Not inside a
  // writer task's queue: it queues nothing.
  function record(tabId, event, site) {
    const key = keyOf(tabId);
    const stored = key && eventOf(event, CJState.now());
    if (!stored) return;
    const page = siteValue(site);
    change(() => {
      const entry = entryFor(key, page);
      if (!entry) return false;
      if (stored.kind === 'mode' && sameMode(lastMode(entry.events), stored)) return true;
      entry.events.push(stored);
      if (entry.events.length > MAX_EVENTS) entry.events.splice(0, entry.events.length - MAX_EVENTS);
      return true;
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

  // A top document's init (CJEngine), on a page of site: the state it found, as a mode event.
  // Never rejects.
  async function recordMode(tabId, decision, site) {
    try {
      record(tabId, await modeEvent(decision), site);
    } catch (e) {
      warn(e);
    }
  }

  // A confirmed deletion counted on the tab (CJCookies.count) while its top site was site: in
  // its minute's bucket, by category and by rule, and its name, sanitised, as seen now. Never
  // an event.
  function deleted(tabId, { category, rule, name, site } = {}) {
    const key = keyOf(tabId);
    if (!key) return;
    const at = CJState.now();
    const minute = Math.floor(at / BUCKET_MS) * BUCKET_MS;
    const byCategory = countKey(category);
    const byRule = countKey(rule);
    const shown = CookieJarReport.sanitiseName(name);
    const page = siteValue(site);
    change(() => {
      const entry = entryFor(key, page);
      if (!entry) return false;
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
      return true;
    });
  }

  // webNavigation.onCommitted, in a tab's top frame and not a prerendering page's: a page of
  // another site starts the tab's entry over for it; one of the same site (a reload, a link
  // within the site) keeps it. With no entry, the site left is not known. Queues nothing.
  function onTopCommit(details) {
    if (!isObject(details) || details.parentFrameId !== -1 || details.documentLifecycle === 'prerender') return;
    const key = keyOf(details.tabId);
    if (!key) return;
    const site = CookieJarSite.siteOf(details.url);
    change(() => {
      const entry = mirror.get(key);
      if (entry && entry.site === site) return false;
      if (!entry) {
        left.delete(key);
        return false;
      }
      startOver(key, entry, site);
      return true;
    });
  }

  // The tab closed, or Chrome replaced it: its entry goes.
  function onTabRemoved(tabId) {
    const key = keyOf(tabId);
    if (!key) return;
    change(() => {
      left.delete(key);
      return mirror.delete(key);
    });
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

  // BUILD_REPORT: the preview of the tab's report, {text, fields, site, isPublic, incognito}:
  // what was recorded while the tab was on its site (an entry of another site is not its).
  // The site is in the fields only with includeSite, and left out, nothing else names it
  // either: the engine's rules limited to certain sites (CJEngine.siteRules) are hidden, as
  // are rules and names with the site in them. The cookie names are in only with
  // includeNames. site and isPublic name the tab's site whichever is ticked, for the popup's
  // box (unticked by default when it is not public, F7); incognito says the private route is
  // not for this tab (open), true too when it cannot be read. The state now ends the events,
  // when it differs from the last one recorded. Nothing is stored, opened or sent.
  async function build(tabId, { includeSite, includeNames, whatHappened } = {}) {
    const { tab, site, isPublic } = await pageOf(tabId);
    await load();
    const now = CJState.now();
    const kept = mirror.get(String(tabId));
    const entry = kept && kept.site === site ? kept : { events: [], counts: [], names: [] };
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
      site,
      includeSite: includeSite === true,
      ...(includeSite === true ? {} : { siteRules: await CJEngine.siteRules() }),
      version: chrome.runtime.getManifest().version,
      whatHappened,
      includeNames: includeNames === true,
    });
    return { text: CookieJarReport.textOf(fields), fields, site, isPublic, incognito: !tab || tab.incognito === true };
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
  // draft and opens the full page's contact form, which takes it, but not for an incognito
  // tab, or one that cannot be read (D-19: Chrome would open the full page, with the report,
  // in a regular window); the draft says incognito: false. Placed as placeFor says. {ok:
  // true}, or {ok: false} for a route it does not know or does not take.
  async function open(tabId, route, fields) {
    if (route !== 'github' && route !== 'private') return { ok: false };
    const f = fieldsFrom(fields);
    let tab = null;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch (_) { /* gone: in front, in the current window */ }
    if (route === 'private' && (!tab || tab.incognito === true)) return { ok: false };
    const place = await placeFor(tab);
    if (route === 'github') {
      await chrome.tabs.create({ url: CookieJarReport.buildUrl(f), ...place });
      return { ok: true };
    }
    const draft = { text: CookieJarReport.textOf(f), at: CJState.now(), incognito: false };
    await CJState.writer.run(() => chrome.storage.session.set({ [DRAFT_KEY]: draft }));
    expireDraft();
    await chrome.tabs.create({ url: chrome.runtime.getURL(`fullpage/fullpage.html?panel=contact&report=1&from=${tabId}`), ...place });
    return { ok: true };
  }

  // OPEN_FULL_PAGE: the full page, placed as placeFor says for the tab it came from (a tab
  // that is gone, or no tabId, gives in front). ?from= names the tab when there is one;
  // panel 'site' adds &panel=site, and panel 'automation' opens at Settings > Automation
  // (#settings/automation). {ok: true, active}: active false means it opened behind.
  async function openFullPage(tabId, panel) {
    let tab = null;
    if (Number.isInteger(tabId)) {
      try {
        tab = await chrome.tabs.get(tabId);
      } catch (_) { /* gone: in front, in the current window */ }
    }
    const place = await placeFor(tab);
    const query = (Number.isInteger(tabId) ? `?from=${tabId}` : '') + (panel === 'site' && Number.isInteger(tabId) ? '&panel=site' : '');
    const hash = panel === 'automation' ? '#settings/automation' : '';
    await chrome.tabs.create({ url: chrome.runtime.getURL(`fullpage/fullpage.html${query}${hash}`), ...place });
    return { ok: true, active: place.active };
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
  // draft not marked regular goes (open makes none from an incognito tab: a safeguard), and so,
  // at once, do the entries of the tabs that closed with it. Queues nothing on the writer.
  // Never rejects.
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

  // "Forget Cookie Jar's history" (FORGET_HISTORY, CJMessages), inside its writer task: every
  // tab's diagnostics go, in memory and in storage, and so does the draft (task-22-additions
  // items 3 and 5). The write waiting for its 5 s goes, with the changes waiting for the
  // mirror's read and the sites the tabs left; a read under way keeps nothing it finds (load),
  // and a write under way writes nothing back (flush: the writer runs one before this task,
  // one queued after it finds the mirror empty, and one outside the writer finds the epoch
  // moved on); the draft's expiry is off. What is recorded after it starts from nothing. It
  // queues nothing on the writer, so it may be called inside a writer task. Rejects when the
  // removal fails.
  async function clear() {
    epoch += 1;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    more = false;
    if (draftTimer !== null) clearTimeout(draftTimer);
    draftTimer = null;
    early = [];
    mirror = new Map();
    loading = Promise.resolve();
    written = JSON.stringify({});
    left.clear();
    await chrome.storage.session.remove([KEY, DRAFT_KEY]);
  }

  return { record, recordMode, deleted, onTopCommit, onTabRemoved, build, open, openFullPage, takeDraft, purgeIncognito, clear };
})();
