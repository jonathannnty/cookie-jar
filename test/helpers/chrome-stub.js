// In-memory chrome.* stub. Method handlers live in one table (createHandlers);
// anything not in the table (unknown namespace or method) resolves undefined.
// Every call is recorded in chrome._.calls as {api, args}.
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './load.js';

const EXT_ORIGIN = 'chrome-extension://cookiejar-test/';
const clone = (v) => (v === undefined ? undefined : structuredClone(v));
const cookieDomain = (c) => String(c.domain || '').replace(/^\./, '');
const domainCovers = (host, domain) => host === domain || host.endsWith('.' + domain);

function matchesFilter(item, filter) {
  return Object.entries(filter || {}).every(([k, v]) => v === undefined || item[k] === v);
}

// A request path is the cookie's path or under it (RFC 6265 path-match).
function pathMatches(requestPath, cookiePath) {
  if (requestPath === cookiePath) return true;
  return requestPath.startsWith(cookiePath) && (cookiePath.endsWith('/') || requestPath[cookiePath.length] === '/');
}

// Whether a request to url carries the cookie: its host (exactly, for a host-only cookie:
// one whose domain has no leading dot), its path, and https for a secure cookie.
function urlCarries(url, c) {
  let u;
  try { u = new URL(url); } catch { return false; }
  const hostOnly = c.hostOnly ?? !String(c.domain || '').startsWith('.');
  if (hostOnly ? u.hostname !== cookieDomain(c) : !domainCovers(u.hostname, cookieDomain(c))) return false;
  if (!pathMatches(u.pathname || '/', c.path || '/')) return false;
  return !c.secure || u.protocol === 'https:';
}

function cookieMatches(c, d) {
  if (d.name !== undefined && c.name !== d.name) return false;
  if (d.storeId !== undefined && (c.storeId ?? '0') !== d.storeId) return false;
  if (d.path !== undefined && c.path !== d.path) return false;
  if (d.domain !== undefined && !domainCovers(cookieDomain(c), String(d.domain).replace(/^\./, ''))) return false;
  if (d.url !== undefined && !urlCarries(d.url, c)) return false;
  return true;
}

// The partitions a cookies call reaches, as Chromium 149 answers it: with no partitionKey,
// unpartitioned cookies only; with partitionKey {} (getAll), every partition; with a
// topLevelSite, that partition only, and for remove the unpartitioned cookies as well.
function partitionMatches(c, partitionKey, { andUnpartitioned = false } = {}) {
  const site = (c.partitionKey && c.partitionKey.topLevelSite) || null;
  if (partitionKey === undefined) return site === null;
  if (!partitionKey.topLevelSite) return true;
  return site === partitionKey.topLevelSite || (andUnpartitioned && site === null);
}

function storageChanges(area, next) {
  const changes = {};
  for (const [key, newValue] of Object.entries(next)) {
    const had = Object.prototype.hasOwnProperty.call(area, key);
    if (had && JSON.stringify(area[key]) === JSON.stringify(newValue)) continue;
    changes[key] = had ? { oldValue: clone(area[key]), newValue: clone(newValue) } : { newValue: clone(newValue) };
  }
  return changes;
}

// Method table: 'namespace.method' -> (...args) => result. Extend here.
function createHandlers(ctl, fire) {
  const h = {
    'runtime.getURL': (p = '') => EXT_ORIGIN + String(p).replace(/^\/+/, ''),
    'runtime.getManifest': () => JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8')),

    'tabs.get': (tabId) => {
      if (!ctl.tabs.has(tabId)) throw new Error(`No tab with id: ${tabId}.`);
      return clone(ctl.tabs.get(tabId));
    },
    'tabs.query': (filter = {}) => [...ctl.tabs.values()].filter((t) => matchesFilter(t, filter)).map(clone),
    'tabs.sendMessage': (tabId, msg, options) => (ctl.tabMessageHandler ? ctl.tabMessageHandler(tabId, msg, options) : undefined),
    'tabs.reload': (tabId) => {
      if (!ctl.tabs.has(tabId)) throw new Error(`No tab with id: ${tabId}.`);
    },

    'windows.get': (windowId) => {
      if (!ctl.windows.has(windowId)) throw new Error(`No window with id: ${windowId}.`);
      return clone(ctl.windows.get(windowId));
    },
    'windows.getAll': () => [...ctl.windows.values()].map(clone),

    'scripting.executeScript': (injection) => (ctl.scriptHandler ? ctl.scriptHandler(injection) : undefined),

    'webNavigation.getAllFrames': ({ tabId }) => (ctl.frames.has(tabId) ? clone(ctl.frames.get(tabId)) : null),
    'webNavigation.getFrame': ({ tabId, frameId, documentId }) => {
      const found = (ctl.frames.get(tabId) || []).find((f) =>
        documentId !== undefined ? f.documentId === documentId : f.frameId === frameId);
      return found ? clone(found) : null;
    },

    'cookies.getAll': (details = {}) => ctl.cookies
      .filter((c) => cookieMatches(c, details) && partitionMatches(c, details.partitionKey)).map(clone),
    // The cookie of that name a request to the URL carries first: the longest path, then
    // the one set first. null when there is none.
    'cookies.get': (details) => {
      const found = ctl.cookies.filter((c) => cookieMatches(c, details) && partitionMatches(c, details.partitionKey))
        .sort((a, b) => (b.path || '/').length - (a.path || '/').length);
      return found.length ? clone(found[0]) : null;
    },
    // Removes every cookie of that name the URL carries in the partitions reached, and
    // answers with the details even when nothing matched, as Chrome does.
    // onCookieRemove(fn) answers in its place.
    'cookies.remove': (details) => {
      if (ctl.cookieRemoveHandler) return ctl.cookieRemoveHandler(clone(details));
      for (let i = ctl.cookies.length - 1; i >= 0; i--) {
        const c = ctl.cookies[i];
        if (cookieMatches(c, details) && partitionMatches(c, details.partitionKey, { andUnpartitioned: true })) ctl.cookies.splice(i, 1);
      }
      const { url, name, storeId, partitionKey } = details;
      return { url, name, storeId: storeId ?? '0', ...(partitionKey ? { partitionKey: clone(partitionKey) } : {}) };
    },
    // The regular store ('0') with the regular tabs, and the incognito one ('1') while an
    // incognito tab is open.
    'cookies.getAllCookieStores': () => {
      const tabs = [...ctl.tabs.values()];
      const stores = [{ id: '0', tabIds: tabs.filter((t) => !t.incognito).map((t) => t.id) }];
      const incognito = tabs.filter((t) => t.incognito).map((t) => t.id);
      if (incognito.length) stores.push({ id: '1', tabIds: incognito });
      return stores;
    },
  };

  for (const areaName of ['session', 'local', 'sync']) {
    const area = () => ctl.storage[areaName];
    const apply = (changes) => { if (Object.keys(changes).length) fire('storage.onChanged', changes, areaName); };
    h[`storage.${areaName}.get`] = (keys) => {
      // A failure failNextGet(areaName, error) asked for: this get rejects.
      if (ctl.failingGets.has(areaName)) {
        const error = ctl.failingGets.get(areaName);
        ctl.failingGets.delete(areaName);
        throw error;
      }
      const a = area();
      if (keys === null || keys === undefined) return clone(a);
      const out = {};
      if (typeof keys === 'string' || Array.isArray(keys)) {
        for (const k of [].concat(keys)) if (k in a) out[k] = clone(a[k]);
      } else {
        for (const [k, dflt] of Object.entries(keys)) out[k] = k in a ? clone(a[k]) : clone(dflt);
      }
      return out;
    };
    h[`storage.${areaName}.set`] = (items) => {
      // A failure failNextSet(areaName, error) asked for: this set rejects, writing nothing.
      if (ctl.failingSets.has(areaName)) {
        const error = ctl.failingSets.get(areaName);
        ctl.failingSets.delete(areaName);
        throw error;
      }
      if (areaName === 'sync') {
        for (const [k, v] of Object.entries(items)) {
          if (JSON.stringify(k).length + JSON.stringify(v).length > ctl.syncItemQuota) {
            // Chrome 149's text (older versions said 'QUOTA_BYTES_PER_ITEM quota exceeded').
            throw new Error('Resource::kQuotaBytesPerItem quota exceeded');
          }
        }
      }
      const changes = storageChanges(area(), items);
      for (const [k, v] of Object.entries(items)) area()[k] = clone(v);
      apply(changes);
    };
    h[`storage.${areaName}.remove`] = (keys) => {
      const changes = {};
      for (const k of [].concat(keys)) {
        if (k in area()) { changes[k] = { oldValue: clone(area()[k]) }; delete area()[k]; }
      }
      apply(changes);
    };
    h[`storage.${areaName}.clear`] = () => {
      const changes = {};
      for (const k of Object.keys(area())) { changes[k] = { oldValue: clone(area()[k]) }; delete area()[k]; }
      apply(changes);
    };
    h[`storage.${areaName}.getBytesInUse`] = () => JSON.stringify(area()).length;
  }
  return h;
}

// Methods that return synchronously in real Chrome (all others return promises).
const SYNC_METHODS = new Set(['runtime.getURL', 'runtime.getManifest']);
const VALUES = { 'runtime.id': 'cookiejar-test' };
const isEventName = (p) => /^on[A-Z]/.test(p);

export function createChrome({ clock } = {}) {
  void clock; // reserved: the stub has no timers of its own yet
  const eventMap = new Map();
  const getEvent = (eventPath) => {
    if (!eventMap.has(eventPath)) {
      const listeners = [];
      eventMap.set(eventPath, {
        listeners,
        addListener: (fn) => { listeners.push(fn); },
        removeListener: (fn) => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); },
        hasListener: (fn) => listeners.includes(fn),
      });
    }
    return eventMap.get(eventPath);
  };

  const ctl = {
    calls: [],
    tabs: new Map(),
    windows: new Map(),
    frames: new Map(),
    cookies: [],
    tabMessageHandler: null,
    scriptHandler: null,
    cookieRemoveHandler: null,
    storage: { session: {}, local: {}, sync: {} },
    syncItemQuota: 8192,
    // area -> the error its next storage set rejects with (failNextSet).
    failingSets: new Map(),
    // area -> the error its next storage get rejects with (failNextGet).
    failingGets: new Map(),
  };

  // Fire-and-forget (used for storage.onChanged); listeners start synchronously.
  const fire = (eventPath, ...args) => { emit(eventPath, ...args).catch(() => {}); };

  async function emit(eventPath, ...args) {
    const listeners = [...getEvent(eventPath).listeners];
    if (eventPath === 'runtime.onMessage') {
      return new Promise((resolve, reject) => {
        let willRespondLater = false;
        for (const fn of listeners) {
          try { if (fn(...args, resolve) === true) willRespondLater = true; } catch (e) { reject(e); return; }
        }
        if (!willRespondLater) resolve(undefined);
      });
    }
    const results = await Promise.allSettled(listeners.map(async (fn) => fn(...args)));
    const failed = results.find((r) => r.status === 'rejected');
    if (failed) throw failed.reason;
    return undefined;
  }

  const handlers = createHandlers(ctl, fire);
  const prefixes = new Set(Object.keys(handlers).flatMap((k) => {
    const parts = k.split('.');
    return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('.'));
  }));

  const namespaces = new Map();
  const makeNamespace = (nsPath) => new Proxy({}, {
    get(_t, prop) {
      if (typeof prop !== 'string' || prop === 'then') return undefined;
      const key = `${nsPath}.${prop}`;
      if (key in VALUES) return VALUES[key];
      if (isEventName(prop)) return getEvent(key);
      if (prefixes.has(key)) return namespace(key);
      return (...args) => {
        ctl.calls.push({ api: key, args });
        if (SYNC_METHODS.has(key)) return handlers[key](...args);
        try { return Promise.resolve(handlers[key] ? handlers[key](...args) : undefined); } catch (e) { return Promise.reject(e); }
      };
    },
  });
  const namespace = (nsPath) => {
    if (!namespaces.has(nsPath)) namespaces.set(nsPath, makeNamespace(nsPath));
    return namespaces.get(nsPath);
  };

  Object.assign(ctl, {
    emit,
    listeners: (eventPath) => [...getEvent(eventPath).listeners],
    addTab: (tab) => { ctl.tabs.set(tab.id, clone(tab)); },
    addWindow: (win) => { ctl.windows.set(win.id, clone(win)); },
    removeWindow: (windowId) => { ctl.windows.delete(windowId); },
    setFrames: (tabId, frames) => { ctl.frames.set(tabId, clone(frames)); },
    setCookies: (cookies) => { ctl.cookies = clone(cookies); },
    onTabMessage: (fn) => { ctl.tabMessageHandler = fn; },
    // fn(injection) gives executeScript's results (an array of {documentId, frameId, result}).
    onExecuteScript: (fn) => { ctl.scriptHandler = fn; },
    // fn(details) answers cookies.remove in place of the stub's own removal.
    onCookieRemove: (fn) => { ctl.cookieRemoveHandler = fn; },
    // The next chrome.storage[area].set rejects with error and writes nothing (a quota
    // error, say); the sets after it write as before.
    failNextSet: (area, error) => { ctl.failingSets.set(area, error); },
    // The next chrome.storage[area].get rejects with error (an area that cannot be read);
    // the gets after it read as before.
    failNextGet: (area, error) => { ctl.failingGets.set(area, error); },
  });

  return new Proxy({}, {
    get(_t, prop) {
      if (prop === '_') return ctl;
      if (typeof prop !== 'string' || prop === 'then') return undefined;
      return namespace(prop);
    },
  });
}
