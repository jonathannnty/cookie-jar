'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// Per-tab records in chrome.storage.session `tabs`, keyed by String(tabId).
// Inside a record, each top-level document, and each sub-frame document the engine
// runs in, is keyed by its documentId (docs: at most MAX_DOCS). A closed tab's id
// (session `closedTabs`) never gets a record again.
// Also the toolbar badge: the record's mark, or the tab's count of deleted cookies; and
// the toolbar title, which names the tab's top reason (G6: refreshTitle).
const CJTabs = (() => {
  const KEY = 'tabs';
  const CLOSED_KEY = 'closedTabs';
  // How many of the tab's latest top-level documents seenTopDocs keeps.
  const SEEN_TOP_DOCS = 20;
  // How many closed tab ids closedTabs keeps. Chrome never reuses a tab id in a session.
  const CLOSED_TABS = 50;
  // How many docs a tab's record keeps (makeRoom). Only top frames and the sub-frames
  // the engine runs in get a doc, so a page needs a few; the limit holds however long
  // a tab lives, however many frames its page makes.
  const MAX_DOCS = 32;
  // How many prerendering pages' top docs makeRoom keeps, the newest: Chrome prerenders
  // a page or two of a tab at a time, and cancels the rest.
  const MAX_PRERENDERS = 10;
  // A doc whose engine has not changed state for this long has nothing under way.
  const IDLE_MS = 10 * 60000;
  const BADGE_COLOR = '#665747';
  // The toolbar title Chrome shows by default (manifest.json's action default_title).
  const TITLE = 'Cookie Jar';
  // How many tabs' last titles titles keeps.
  const MAX_TITLES = 500;
  // How long after a storage change the titles follow it (onStorageChanged).
  const TITLE_WAIT_MS = 500;

  // A URL's site (registrable domain); null when the URL has none.
  const siteOf = (url) => CookieJarSite.siteOf(url);

  // Cookies deleted for each tab since its page started loading (the badge count),
  // by tabId. In memory: a worker restart starts the counts again.
  const blocked = new Map();

  // The sites onFrameCommit knows the tab's record lists for the page it shows (its top
  // site and frame sites), by tabId, so a page full of frames of a few sites queues
  // nothing for most of them. In memory: a worker that starts again knows none, and its
  // first commit of each site queues one task that writes nothing when the record lists
  // the site already. A top-level commit starts the tab's set again with the new page's
  // site. Whatever else can take a site off the record's list forgets the set: a
  // prerendered page shown, the frame sites read again, a top document taken over by a
  // report, the tab closed or replaced.
  const listed = new Map();

  // The last toolbar title set for each tab, by tabId, so a title that has not changed is
  // not set again by a storage change's retitle (the forced refreshes set it whatever it
  // was). In memory, at most MAX_TITLES, the least recently set going first: a worker that
  // starts again, or a tab past them, has its title set at its next refresh.
  const titles = new Map();
  // Title refreshes run one at a time, in the order they were asked for (refreshTitle).
  let titling = Promise.resolve();
  // The storage changes a retitle waits for (onStorageChanged): whether every active tab's
  // title may change (all), and the tab records (session tabs) as they were before the first
  // change and after the last, or null while none waits.
  let titleWait = null;

  function newTab() {
    return {
      incognito: false, topDocumentId: null, topUrl: null, topSite: null, topCommittedAt: null, frameSites: [], unknown: false,
      needsReload: false, mark: null, inflight: null, seenTopDocs: [], docs: {},
    };
  }

  // Whether something under way may still need the doc: an engine at work (a state that
  // is not final: a banner being found or decided, an optOut running), or one whose
  // banner action was reported done (its page check reads the doc: CJPageCheck). Not
  // once its state has stood for IDLE_MS.
  function atWork(doc, now) {
    const engine = doc.engine;
    if (!engine || typeof engine.at !== 'number' || now - engine.at >= IDLE_MS) return false;
    return engine.state === 'done' || !CookieJarEngineState.TERMINAL.has(engine.state);
  }

  // The doc for documentId has just joined the record. Past MAX_DOCS, docs with nothing
  // under way go, oldest first. The tab's top document's doc never goes, nor a doc of
  // frame 0 (the tab's main frame: its messages could add it again), nor one at work, nor
  // the top doc of one of the newest MAX_PRERENDERS prerendering pages (R56(2): until
  // onActivated shows its page, which keeps it and the docs of the page's frames). When
  // that leaves no room, the new doc goes again at once, unless it is one of those (a
  // top-level page's): the record then holds more than MAX_DOCS, MAX_PRERENDERS and one
  // more at most, beside docs at work. A sub-frame's doc that goes is never added back
  // (only its init adds one, and the engine sends one init), so its document's later
  // messages change nothing: no decision, no optOut, no page check. A prerendering
  // page's top doc that goes, past the newest MAX_PRERENDERS, has had no decision (its
  // banner waits until the page is shown, and is at work meanwhile). Returns whether the
  // new doc stays.
  function makeRoom(tab, documentId) {
    const ids = Object.keys(tab.docs);
    const excess = ids.length - MAX_DOCS;
    if (excess <= 0) return true;
    const now = CJState.now();
    const prerendering = new Set(ids.filter((id) => tab.docs[id].prerender && tab.docs[id].top).slice(-MAX_PRERENDERS));
    const kept = (id) => id === tab.topDocumentId || tab.docs[id].frameId === 0 || prerendering.has(id);
    const idle = ids.filter((id) => id !== documentId && !kept(id) && !atWork(tab.docs[id], now));
    if (idle.length < excess && !kept(documentId)) {
      delete tab.docs[documentId];
      return false;
    }
    for (const id of idle.slice(0, excess)) delete tab.docs[id];
    return true;
  }

  // The sender's doc. A record without one gets one when `add` allows it and there is
  // room (makeRoom); else null. A prerendering page's documents are marked until the
  // page is shown (onActivated).
  function docFor(tab, sender, url, top, add = true) {
    const id = sender.documentId;
    if (!tab.docs[id] && add) {
      tab.docs[id] = { frameId: sender.frameId, top, prerender: sender.documentLifecycle === 'prerender', url, site: siteOf(url) };
      if (!makeRoom(tab, id)) return null;
    }
    return tab.docs[id] || null;
  }

  // The doc of a document the engine runs in, with the engine's entry (a doc that
  // content.js reported first has none yet), or null as docFor's.
  function engineDocFor(tab, sender, url, top, add = true) {
    const doc = docFor(tab, sender, url, top, add);
    if (doc && !doc.engine) Object.assign(doc, { engine: { state: null, cmp: null, isCosmetic: false, at: null }, leftAlone: null });
    return doc;
  }

  // A top-level document the tab showed before its current one. Its late messages
  // change nothing, so they cannot take the record back to that page.
  const isOldTop = (tab, documentId) => documentId !== tab.topDocumentId && tab.seenTopDocs.includes(documentId);

  // Whether a main-frame document is the tab's top document, or takes the top over as
  // recordInit does: not while its page is prerendering, and not one of the tab's
  // earlier top documents.
  const isOrTakesTop = (tab, documentId, prerender) => documentId === tab.topDocumentId
    || (!prerender && !(tab.seenTopDocs || []).includes(documentId));

  // The document at url becomes the tab's top page: what the record knew about the
  // page before it (its frame sites and flags) goes. topCommittedAt is when that
  // happened (a commit, a prerendered page shown, or a top-frame report that takes the
  // top over): an automatic pause holds in the tab while its until is after it
  // (CookieJarPolicy.decide). A record whose page did not come this way keeps null, as
  // when the worker started with the page already open (flagTab).
  function takeTop(tab, documentId, url) {
    tab.topDocumentId = documentId;
    tab.topUrl = url;
    tab.topSite = siteOf(url);
    tab.topCommittedAt = CJState.now();
    tab.frameSites = [];
    tab.unknown = false;
    tab.needsReload = false;
    tab.mark = null;
  }

  // The document at url becomes the tab's top-level page, one the tab now shows (a
  // commit, or a prerendered page shown): takeTop, and only the docs in keep (by
  // default its own) stay.
  function becomeTop(tab, documentId, url, keep = new Set([documentId])) {
    takeTop(tab, documentId, url);
    tab.docs = Object.fromEntries(Object.entries(tab.docs).filter(([id]) => keep.has(id)));
    tab.seenTopDocs = [...tab.seenTopDocs.filter((seen) => seen !== documentId), documentId].slice(-SEEN_TOP_DOCS);
  }

  // Flags a tab's page (unknown; needsReload and the mark). They are about the document
  // in the tab's main frame then, page: {documentId, url, incognito}, or null when it
  // could not be read. A record that knows no top document takes that one as shown (its
  // own late commit then changes nothing), so the flags hold no later document
  // (CJPolicy's flagsApply).
  function flagTab(tab, page, flags) {
    if (page && !tab.topDocumentId) {
      Object.assign(tab, { topDocumentId: page.documentId, topUrl: page.url, topSite: siteOf(page.url), incognito: page.incognito });
      tab.seenTopDocs = [...tab.seenTopDocs.filter((seen) => seen !== page.documentId), page.documentId].slice(-SEEN_TOP_DOCS);
    }
    return Object.assign(tab, flags);
  }

  // Flags the tabs' pages when the worker starts or the extension updates, all in one
  // writer task that writes the records once. entries: [{tabId, page, flags}] (flagTab).
  // A closed tab gets no record. A page whose content.js has reported (the record's doc
  // for it has contentReady) is never flagged unknown, since it would not report again:
  // its other flags still apply, and with none left its tab is left as it is.
  // Resolves to the ids of the tabs flagged.
  function flagPages(entries) {
    return CJState.writer.run(async () => {
      const [closed, tabs] = await Promise.all([CJState.get('session', CLOSED_KEY, []), CJState.get('session', KEY, {})]);
      const flagged = [];
      for (const { tabId, page, flags } of entries) {
        if (closed.includes(tabId)) continue;
        const record = tabs[String(tabId)];
        const doc = record && page ? record.docs[page.documentId] : null;
        const apply = doc && doc.contentReady
          ? Object.fromEntries(Object.entries(flags).filter(([flag]) => flag !== 'unknown')) : flags;
        if (!Object.keys(apply).length) continue;
        tabs[String(tabId)] = flagTab(record || newTab(), page, apply);
        flagged.push(tabId);
      }
      if (flagged.length) await chrome.storage.session.set({ [KEY]: tabs });
      return flagged;
    });
  }

  // content.js could not be injected into the tab's page (Chrome forbids it there), so
  // no CONTENT_READY can come: the tab is not unknown any more, if its record's top is
  // still documentId (null: the page could not be read, nor its top known). Never throws.
  async function dropUnknown(tabId, documentId) {
    try {
      await CJState.update('session', KEY, (tabs) => {
        const tab = tabs && tabs[String(tabId)];
        if (tab && tab.unknown && tab.topDocumentId === documentId) tab.unknown = false;
        return tabs;
      });
    } catch (e) {
      console.warn('Cookie Jar: could not record a page content.js cannot run in', e);
    }
  }

  // Moves the doc's engine state through CookieJarEngineState.next. `at` changes
  // only when the state does; cmp and isCosmetic go only with an accepted state.
  function applyState(doc, incoming, extra = {}) {
    const engine = doc.engine;
    const state = CookieJarEngineState.next(engine.state, incoming);
    if (state !== incoming) return;
    if (state !== engine.state) {
      engine.state = state;
      engine.at = CJState.now();
    }
    if (extra.cmp !== undefined) engine.cmp = extra.cmp;
    if (extra.isCosmetic !== undefined) engine.isCosmetic = Boolean(extra.isCosmetic);
  }

  async function getTab(tabId) {
    const tabs = await CJState.get('session', KEY, {});
    return tabs[String(tabId)] || null;
  }

  // Every open tab's record, by String(tabId).
  function getTabs() {
    return CJState.get('session', KEY, {});
  }

  // fn receives the tab's record (a new default one if there is none) and returns the
  // record to store. A closed tab gets no record again: fn is not called, nothing is
  // written, and the result is null.
  async function updateTab(tabId, fn) {
    const id = String(tabId);
    let closed = false;
    // Queued just ahead of the update, so a close cannot land between the two.
    CJState.writer.run(() => CJState.get('session', CLOSED_KEY, []).then((ids) => { closed = ids.includes(tabId); }, () => {}));
    const tabs = await CJState.update('session', KEY, (old) => {
      if (closed) return old;
      const all = old || {};
      all[id] = fn(all[id] || newTab());
      return all;
    });
    return closed ? null : tabs[id];
  }

  // The top frame is the outermost one (parentFrameId -1); a prerendered page's
  // outermost frame is not frame 0. Falls back to frame 0 when Chrome cannot say.
  async function isTopFrame(sender) {
    try {
      const frame = await chrome.webNavigation.getFrame({ tabId: sender.tab.id, documentId: sender.documentId });
      if (frame) return frame.parentFrameId === -1;
    } catch (_) { /* document gone or unknown */ }
    return sender.frameId === 0;
  }

  // The engine's init in a document: 'detecting' when enabled, 'disabled' when not.
  // A sub-frame where the engine does not run (enabled: false) gets no doc: nothing
  // will come from it that needs one. A top-frame init from a new document makes it
  // the tab's top document, unless its page is prerendering (the page joins the record
  // when it is shown: onActivated).
  // The vendored engine is never re-injected, so a top-frame init comes from a document
  // loaded under this instance of the extension, where content.js runs too: from the
  // tab's top document, or one that takes the top over, the tab is no longer unknown
  // (needsReload stays). A sub-frame's init proves nothing about its page. An init from
  // one of the tab's earlier top documents changes nothing. When the mark goes, the
  // badge follows. Recording never throws: failures are logged and resolve to null.
  async function recordInit(sender, { enabled, top, url }) {
    let markChanged = false;
    let record;
    try {
      record = await updateTab(sender.tab.id, (tab) => {
        if (isOldTop(tab, sender.documentId)) return tab;
        const doc = engineDocFor(tab, sender, url, top, top || enabled);
        if (doc) {
          doc.top = top;
          applyState(doc, enabled ? 'detecting' : 'disabled');
        }
        if (top && isOrTakesTop(tab, sender.documentId, sender.documentLifecycle === 'prerender')) {
          const mark = tab.mark;
          if (tab.topDocumentId !== sender.documentId) {
            takeTop(tab, sender.documentId, url);
            tab.incognito = Boolean(sender.tab.incognito);
            listed.delete(sender.tab.id);
          }
          tab.unknown = false;
          markChanged = tab.mark !== mark;
        }
        return tab;
      });
    } catch (e) {
      console.warn('Cookie Jar: could not record an engine init', e);
      return null;
    }
    if (markChanged) await refreshBadge(sender.tab.id);
    return record;
  }

  // content.js's CONTENT_READY: content.js runs in the sender's document, and found
  // 1.1.2's traces there or not. A top frame's doc is created if the record has none; a
  // sub-frame gets none (its doc, if the engine runs there, is marked). From the tab's
  // top document, or from a top frame that takes the record over as recordInit does,
  // the tab is no longer unknown; a record that knew no top document keeps what the
  // page's other frames reported first. Traces in any frame of the shown page: the tab
  // needs a reload, and its badge shows the mark. A prerendering document marks its own
  // doc only; one of the tab's earlier top documents and a closed tab change nothing.
  // Never throws: failures are logged.
  async function recordContentReady(sender, { top, url, legacyTraces }) {
    let markChanged = false;
    try {
      await updateTab(sender.tab.id, (tab) => {
        if (isOldTop(tab, sender.documentId)) return tab;
        const doc = docFor(tab, sender, url, top, top);
        if (doc) {
          doc.top = top;
          doc.contentReady = true;
        }
        if (sender.documentLifecycle === 'prerender') return tab;
        const mark = tab.mark;
        if (top) {
          if (tab.topDocumentId !== sender.documentId) {
            const reported = tab.topDocumentId === null ? { needsReload: tab.needsReload, mark: tab.mark } : {};
            takeTop(tab, sender.documentId, url);
            tab.incognito = Boolean(sender.tab.incognito);
            Object.assign(tab, reported);
            listed.delete(sender.tab.id);
          }
          tab.unknown = false;
        }
        if (legacyTraces) Object.assign(tab, { needsReload: true, mark: '!' });
        markChanged = tab.mark !== mark;
        return tab;
      });
    } catch (e) {
      console.warn('Cookie Jar: could not record a content.js report', e);
      return;
    }
    if (markChanged) await refreshBadge(sender.tab.id);
  }

  // An engine state for the sender's document. A top frame's doc (isTopFrame, asked
  // before the writer task: a prerendering page's top frame is not frame 0, R52) is
  // created if its init was not seen; any other frame's message applies only to the doc
  // its init added (the engine reports from every frame before its init is answered). A
  // message from one of the tab's earlier top documents changes nothing.
  async function recordEngine(sender, state, extra = {}) {
    try {
      const top = await isTopFrame(sender);
      return await updateTab(sender.tab.id, (tab) => {
        if (isOldTop(tab, sender.documentId)) return tab;
        const doc = engineDocFor(tab, sender, sender.url, top, top);
        if (doc) applyState(doc, state, extra);
        return tab;
      });
    } catch (e) {
      console.warn('Cookie Jar: could not record an engine state', e);
      return null;
    }
  }

  // popupFound: records 'popup-found' with cmp, as recordEngine does, and resolves to
  // what comes next. 'decide'; 'wait' for a prerendering page, whose doc then holds
  // pendingPopup until onActivated hands it back; or null when there is nothing to
  // decide: Cookie Jar has decided for the document already (it changes nothing
  // then), its state does not take 'popup-found' (opting out, or terminal), the record
  // has no doc for it (a frame other than a top one whose init added none, or whose doc
  // has gone: makeRoom), it is one of the tab's earlier top documents, or the tab has
  // closed. A top frame is decided by isTopFrame, as recordEngine's (R52). Never throws.
  async function recordPopup(sender, cmp) {
    let next = null;
    try {
      const top = await isTopFrame(sender);
      await updateTab(sender.tab.id, (tab) => {
        if (isOldTop(tab, sender.documentId)) return tab;
        const doc = engineDocFor(tab, sender, sender.url, top, top);
        if (!doc || doc.decided) return tab;
        applyState(doc, 'popup-found', { cmp });
        if (doc.engine.state === 'popup-found') {
          if (doc.prerender) doc.pendingPopup = true;
          next = doc.prerender ? 'wait' : 'decide';
        }
        return tab;
      });
    } catch (e) {
      console.warn('Cookie Jar: could not record a banner', e);
      return null;
    }
    return next;
  }

  // Cookie Jar's decision for a document: 'opting-out', or 'left-alone' with why
  // (leftAlone, kept from the first time). The doc is marked decided, so no later
  // popupFound starts another decision. Resolves to whether the doc took the state:
  // not when it is no longer in the record (its page has been replaced, or the record
  // had no room: makeRoom; it is not added back), has no engine entry (only content.js
  // has reported from it), or its state is terminal. Never throws: failures are logged
  // and resolve to false.
  async function recordDecision(tabId, documentId, state, leftAlone = null) {
    let applied = false;
    try {
      await updateTab(tabId, (tab) => {
        const doc = tab.docs[documentId];
        if (!doc || !doc.engine) return tab;
        const before = doc.engine.state;
        applyState(doc, state);
        if (doc.engine.state !== state) return tab;
        applied = true;
        doc.decided = true;
        if (state === 'left-alone' && before !== 'left-alone') doc.leftAlone = leftAlone;
        return tab;
      });
    } catch (e) {
      console.warn('Cookie Jar: could not record a decision', e);
      return false;
    }
    return applied;
  }

  // webNavigation.onCommitted. A new top-level page (outermost frame, not a
  // prerender: onActivated takes a prerendered page when it is shown) becomes the
  // tab's top document. The change is queued on the writer at once, behind a task
  // that reads incognito from the tab (kept when the tab cannot be read), so a policy
  // read for the page's frames, which also goes through the writer, sees it.
  // A prerendered page that is shown is committed again, as the tab's main frame, and
  // content.js reports it (prerender-activated); either can come first. So a commit
  // changes nothing for a document the record holds as prerendering (onActivated
  // takes it, with its frames' docs) or already has as its shown top document.
  // The new page drops the tab's mark, and the badge follows, and the tab's
  // topCommittedAt is now (takeTop). An automatic pause of its site whose 7 days are
  // over ends, unless an open tab still relies on it (CJBreakage.expireOnCommit).
  // Chrome drops the tab's toolbar title with its page: every top-level commit sets it
  // again (refreshTitle, not waited for), naming the top reason that applies now.
  // Resolves to true when the commit shows again a top document the tab showed before
  // (a forward_back qualifier and an id in seenTopDocs: a page back from the
  // back/forward cache), else false. The sites onFrameCommit knows for the tab start
  // again at once, with the page's own (listed), so a frame of the new page that
  // commits next is recorded behind this change. Never throws.
  async function onTopCommit(details) {
    if (details.parentFrameId !== -1 || details.documentLifecycle === 'prerender') return false;
    listed.set(details.tabId, new Set([siteOf(details.url)].filter(Boolean)));
    let incognito; // undefined: keep the record's
    CJState.writer.run(() => chrome.tabs.get(details.tabId).then((tab) => { incognito = Boolean(tab.incognito); }, () => {}));
    let restored = false;
    let markChanged = false;
    try {
      await updateTab(details.tabId, (tab) => {
        const doc = tab.docs[details.documentId];
        const shown = details.documentId === tab.topDocumentId && tab.seenTopDocs.includes(details.documentId);
        if ((doc && doc.prerender) || shown) return tab;
        restored = (details.transitionQualifiers || []).includes('forward_back') && tab.seenTopDocs.includes(details.documentId);
        markChanged = tab.mark !== null;
        becomeTop(tab, details.documentId, details.url);
        if (incognito !== undefined) tab.incognito = incognito;
        return tab;
      });
    } catch (e) {
      console.warn('Cookie Jar: could not record a top-level commit', e);
      return false;
    }
    if (markChanged) await refreshBadge(details.tabId);
    try {
      await CJBreakage.expireOnCommit(details.tabId, siteOf(details.url), CJState.now());
    } catch (e) {
      console.warn('Cookie Jar: could not end an automatic pause', e);
    }
    refreshTitle(details.tabId, { force: true });
    return restored;
  }

  // content.js's prerender-activated: the prerendered page whose top document is
  // documentId, at url, is shown. It becomes the tab's top page, as a commit would
  // make it, keeping the docs of the frames now showing (getAllFrames: the page's
  // own, not another prerendered page's), which are no longer prerendering. Only a
  // document the record holds as prerendering is shown this way, so a late event
  // cannot take the record back to a page the tab has left. Resolves to the
  // documentIds whose banners were waiting for this (pendingPopup, now cleared). As with
  // a commit, the tab's mark goes and the badge follows, and the title is set again.
  // Never throws.
  async function onActivated(tabId, documentId, url) {
    listed.delete(tabId);
    let frames = null;
    try { frames = await chrome.webNavigation.getAllFrames({ tabId }); } catch (_) { /* tab gone */ }
    const showing = (frames || []).filter((f) => f.documentLifecycle === 'active').map((f) => f.documentId);
    const pending = [];
    let shown = false;
    let markChanged = false;
    try {
      await updateTab(tabId, (tab) => {
        const doc = tab.docs[documentId];
        if (!doc || !doc.prerender) return tab;
        shown = true;
        markChanged = tab.mark !== null;
        becomeTop(tab, documentId, url, new Set([documentId, ...showing]));
        for (const [id, kept] of Object.entries(tab.docs)) {
          kept.prerender = false;
          if (kept.pendingPopup) pending.push(id);
          delete kept.pendingPopup;
        }
        return tab;
      });
    } catch (e) {
      console.warn('Cookie Jar: could not record a prerendered page being shown', e);
      return [];
    }
    if (markChanged) await refreshBadge(tabId);
    if (shown) refreshTitle(tabId, { force: true });
    return pending;
  }

  // webNavigation.onCommitted in a sub-frame: the site of the page the frame now shows
  // joins the record's frameSites, so the deletions of that site count on the tab's
  // badge (CJCookies). Not a frame of a prerendering page (not showing yet), nor one
  // without a web site (about:blank, data:, srcdoc and the like), nor one on the tab's
  // top site, which counts already. A site the tab is known to list (listed) queues
  // nothing; any other queues one writer task (addFrameSite), so a page full of ad
  // frames costs a task per new site, not per frame. The tab's next top-level page
  // starts the list again (takeTop). Never throws.
  async function onFrameCommit(details) {
    if (details.parentFrameId === -1 || details.documentLifecycle === 'prerender') return;
    if (!/^https?:\/\//i.test(details.url || '')) return;
    const site = siteOf(details.url);
    if (!site) return;
    const known = listed.get(details.tabId) || new Set();
    if (known.has(site)) return;
    listed.set(details.tabId, known.add(site));
    try {
      await addFrameSite(details.tabId, site);
    } catch (e) {
      known.delete(site); // the next commit of the site tries again
      console.warn('Cookie Jar: could not record a frame\'s site', e);
    }
  }

  // site joins the tab's frameSites, unless it is the record's top site or listed
  // already: one writer task, which writes only on a change. A closed tab gets no
  // record; a tab without one gets one.
  function addFrameSite(tabId, site) {
    return CJState.writer.run(async () => {
      const [closed, tabs] = await Promise.all([CJState.get('session', CLOSED_KEY, []), CJState.get('session', KEY, {})]);
      if (closed.includes(tabId)) return;
      const tab = tabs[String(tabId)] || newTab();
      const sites = tab.frameSites || [];
      if (site === tab.topSite || sites.includes(site)) return;
      tab.frameSites = [...sites, site];
      tabs[String(tabId)] = tab;
      await chrome.storage.session.set({ [KEY]: tabs });
    });
  }

  // The sites of the tab's frames that are showing now, as getAllFrames lists them (a
  // prerendering page is not showing); null when the frames cannot be read. Writes
  // nothing. Never throws.
  async function showingSites(tabId) {
    let frames = null;
    try { frames = await chrome.webNavigation.getAllFrames({ tabId }); } catch (_) { /* tab gone */ }
    if (!frames) return null;
    return [...new Set(frames.filter((f) => f.documentLifecycle === 'active').map((f) => siteOf(f.url)).filter(Boolean))];
  }

  // frameSites: the sites of the tab's frames that are showing now (showingSites).
  // Never throws.
  async function refreshFrameSites(tabId) {
    listed.delete(tabId);
    const sites = await showingSites(tabId);
    if (!sites) return null;
    try {
      return await updateTab(tabId, (tab) => Object.assign(tab, { frameSites: sites }));
    } catch (e) {
      console.warn('Cookie Jar: could not record a tab\'s frame sites', e);
      return null;
    }
  }

  // tabId is closed for good: it joins closedTabs (the last 50), then its record goes,
  // once move(all) has had the chance to keep it under another id. Both changes are
  // queued at once, the close first, so a record change queued later sees it.
  function closeTab(tabId, move = () => {}) {
    return Promise.all([
      CJState.update('session', CLOSED_KEY, (ids) => [...(ids || []).filter((id) => id !== tabId), tabId].slice(-CLOSED_TABS)),
      CJState.update('session', KEY, (tabs) => {
        if (tabs) {
          move(tabs);
          delete tabs[String(tabId)];
        }
        return tabs;
      }),
    ]);
  }

  // tabs.onRemoved: the closed tab's record, count and title go, and no late message
  // brings the record back. Never throws.
  async function onTabRemoved(tabId) {
    blocked.delete(tabId);
    listed.delete(tabId);
    titles.delete(tabId);
    try {
      await closeTab(tabId);
    } catch (e) {
      console.warn('Cookie Jar: could not drop a closed tab\'s record', e);
    }
  }

  // webNavigation.onTabReplaced: the record moves to the tab's new id, unless the new
  // tab's own documents have reported already (that record shows what the tab shows
  // now). The old id is closed for good, and the new tab's title is set at its next
  // refresh, whatever was set last. Never throws.
  async function onTabReplaced(replacedTabId, tabId) {
    listed.delete(replacedTabId);
    listed.delete(tabId);
    titles.delete(replacedTabId);
    titles.delete(tabId);
    try {
      await closeTab(replacedTabId, (tabs) => {
        const record = tabs[String(replacedTabId)];
        if (record && !tabs[String(tabId)]) tabs[String(tabId)] = record;
      });
    } catch (e) {
      console.warn('Cookie Jar: could not move a replaced tab\'s record', e);
    }
  }

  function countText(count) {
    if (count > 999) return '999+';
    return count > 0 ? String(count) : '';
  }

  // The tab's toolbar badge: the record's mark ('!': a trip, or the tab needs a reload),
  // else the tab's count of deleted cookies ('' for none). With unlessMarked, nothing is
  // set while the record has a mark (clearBlocked). The record is read through the
  // writer, behind every change already queued, so never call this from inside a writer
  // task. Never throws.
  function refreshBadge(tabId, { unlessMarked = false } = {}) {
    return CJState.writer.run(async () => {
      const record = await getTab(tabId);
      if (unlessMarked && record && record.mark) return;
      const text = (record && record.mark) || countText(blocked.get(tabId) || 0);
      chrome.action.setBadgeText({ text, tabId }).catch(() => {});
      chrome.action.setBadgeBackgroundColor({ color: BADGE_COLOR, tabId }).catch(() => {});
    }).catch(() => {});
  }

  // amount more cookies deleted for the tab's page.
  function addBlocked(tabId, amount) {
    if (!tabId || !amount) return Promise.resolve();
    blocked.set(tabId, (blocked.get(tabId) || 0) + amount);
    return refreshBadge(tabId);
  }

  // The tab started loading: its count starts again. Its mark stays until a new page
  // commits (onTopCommit), so a change within the page keeps it. While the record has a
  // mark, the badge is left as it is: Chrome keeps it through a change within the page,
  // and a new page's commit sets it again. Chrome sends a new page's tabs.onUpdated
  // loading before its commit reaches the record, so setting it here would show the old
  // page's mark on the new one for a moment.
  function clearBlocked(tabId) {
    blocked.delete(tabId);
    return refreshBadge(tabId, { unlessMarked: true });
  }

  const blockedCount = (tabId) => blocked.get(tabId) || 0;

  // A trip (CJBreakage's R1 to R3; R4's in CJPageCheck): the tab shows the mark '!' until
  // its next page (a top-level commit, or a prerendered page shown: takeTop drops it), and
  // its title names the reason. With documentId, only while that document is the tab's top
  // one (R4's verdict comes seconds after the action it judges). The title is set whatever
  // was set last: an error page, as R2(a)'s, drops Chrome's title with no commit. Reads
  // the record through the writer, so never call it from inside a writer task. Never
  // rejects.
  async function markTrip(tabId, documentId = null) {
    let marked = false;
    try {
      await updateTab(tabId, (tab) => {
        if (documentId !== null && tab.topDocumentId !== documentId) return tab;
        marked = tab.mark !== '!';
        tab.mark = '!';
        return tab;
      });
    } catch (e) {
      console.warn('Cookie Jar: could not mark a tab', e);
    }
    if (marked) await refreshBadge(tabId);
    await refreshTitle(tabId, { force: true });
  }

  // "Forget Cookie Jar's history" (FORGET_HISTORY, CJMessages), once its writer task is done:
  // the trips are forgotten, so every tab that shows a trip's mark (markTrip) shows its count
  // again. A page that needs a reload (needsReload: 1.1.2's traces) keeps its mark, which is
  // about the page it shows, not a record. One writer task writes the records once; then
  // each badge follows. Queues on the writer, so never call it from inside a writer task.
  // Never rejects.
  async function unmarkTrips() {
    let unmarked = [];
    try {
      unmarked = await CJState.writer.run(async () => {
        const tabs = await CJState.get('session', KEY, {});
        const ids = Object.keys(tabs).filter((id) => tabs[id] && tabs[id].mark && tabs[id].needsReload !== true);
        for (const id of ids) tabs[id].mark = null;
        if (ids.length) await chrome.storage.session.set({ [KEY]: tabs });
        return ids.map(Number);
      });
    } catch (e) {
      console.warn('Cookie Jar: could not take the trip marks off the tabs', e);
    }
    await Promise.all(unmarked.map((tabId) => refreshBadge(tabId)));
  }

  // The tab's toolbar title (G6): "Cookie Jar: " and the words of the decision's top
  // reason, as the popup words them (CookieJarStatus.text, with the site and incognito of
  // the page the decision was made for, as the popup's status has them), or "Cookie Jar"
  // while no reason applies. Rejects when the tab is gone.
  async function titleFor(tabId) {
    await chrome.tabs.get(tabId);
    const { reasons, page } = await CJPolicy.forTab(tabId);
    if (!Array.isArray(reasons) || !reasons.length) return TITLE;
    const [top] = reasons;
    const text = CookieJarStatus.text(top.reason, {
      site: siteOf(page.url), incognito: page.incognito, others: reasons.length > 1, until: top.until, now: CJState.now(),
    });
    return text ? `${TITLE}: ${text}` : TITLE;
  }

  async function setTitle(tabId, force) {
    let title;
    try {
      title = await titleFor(tabId);
    } catch (_) {
      titles.delete(tabId); // the tab is gone, or its decision could not be read
      return;
    }
    if (!force && titles.get(tabId) === title) return;
    titles.delete(tabId);
    titles.set(tabId, title);
    if (titles.size > MAX_TITLES) titles.delete(titles.keys().next().value);
    try {
      await chrome.action.setTitle({ tabId, title });
    } catch (_) {
      titles.delete(tabId); // the tab closed meanwhile
    }
  }

  // Sets the tab's toolbar title to titleFor's when it is not the one set last (titles);
  // with force, whatever was set last (a new page: Chrome shows the default title again).
  // Refreshes run one at a time, in the order asked. Reads the decision through the
  // writer, so never call it from inside a writer task. Never rejects.
  function refreshTitle(tabId, { force = false } = {}) {
    titling = titling.then(() => setTitle(tabId, force)).catch(() => {});
    return titling;
  }

  // webNavigation.onErrorOccurred: a navigation of the tab's top frame failed. Chrome shows
  // its error page, with no commit, and drops the tab's toolbar title: it is set again,
  // whatever was set last, naming the top reason that applies. A prerendering page's error,
  // or a sub-frame's, changes nothing the tab shows. Reads the decision through the writer,
  // so never call it from inside a writer task. Never rejects.
  function onTopError(details) {
    if (!details || details.parentFrameId !== -1 || details.documentLifecycle === 'prerender') return Promise.resolve();
    return refreshTitle(details.tabId, { force: true });
  }

  // storage.onChanged: a change to a key a decision reads (CJPolicy.INPUT_KEYS) retitles
  // the active tab of each window TITLE_WAIT_MS after the first such change, once for every
  // change until then: each of them, or only those whose records changed when only the tab
  // records did (session tabs). refreshTitle sets only the titles that changed. A tab in the
  // background, whose title nobody sees, gets its title when it is brought to the front
  // (tabs.onActivated), commits, or trips.
  function onStorageChanged(changes, area) {
    const keys = ((CJPolicy.INPUT_KEYS || {})[area] || []).filter((key) => Object.hasOwn(changes || {}, key));
    if (!keys.length) return;
    if (!titleWait) {
      titleWait = { all: false, records: null };
      setTimeout(() => { retitle().catch(() => {}); }, TITLE_WAIT_MS);
    }
    for (const key of keys) {
      if (area !== 'session' || key !== KEY) titleWait.all = true;
      else if (!titleWait.records) titleWait.records = { before: changes[key].oldValue, after: changes[key].newValue };
      else titleWait.records.after = changes[key].newValue;
    }
  }

  async function retitle() {
    const { all, records } = titleWait;
    titleWait = null;
    let ids = [];
    try { ids = (await chrome.tabs.query({ active: true })).map((tab) => tab.id); } catch (_) { /* none to retitle */ }
    if (!all) {
      const before = (records && records.before) || {};
      const after = (records && records.after) || {};
      ids = ids.filter((id) => JSON.stringify(before[String(id)]) !== JSON.stringify(after[String(id)]));
    }
    await Promise.all(ids.map((id) => refreshTitle(id)));
  }

  return {
    getTab, getTabs, updateTab, isTopFrame, isOrTakesTop, flagPages, dropUnknown,
    recordInit, recordEngine, recordPopup, recordDecision, recordContentReady,
    onTopCommit, onFrameCommit, onActivated, showingSites, refreshFrameSites, onTabReplaced, onTabRemoved,
    refreshBadge, addBlocked, clearBlocked, blockedCount, markTrip, unmarkTrips, refreshTitle, onTopError, onStorageChanged,
  };
})();
