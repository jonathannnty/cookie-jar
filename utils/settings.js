'use strict';

// Global namespace for MV3 compatibility (<script src>)
// The settings pages' one reader and one writer (D-26), loaded by the popup, Options and
// the full page. A page reads the settings in force as the worker does (finding F2). A
// write reads the stored value again, applies the page's change to it and writes that
// key alone, so what another page, the popup or sync stored since the page loaded is kept
// (findings M3, M8). A page's writes run one after another, in call order. Also the diff
// Options saves (only what the person changed), and the follower a page renders again
// from when a setting changes. Needs utils/prefs.js (CookiePrefs) loaded first.
const CookieJarSettings = (() => {
  // The page's writes: each starts once the one before it has ended, stored or failed.
  let writes = Promise.resolve();

  // The settings an older install kept in local storage. The worker's start copies them
  // to sync (CJLifecycle.copyLegacyLocal); until that copy lands (sync full, say), the
  // local copy is in force.
  const LEGACY_LOCAL = new Set(['preferences', 'customRules']);

  const stored = async (area, key) => (await chrome.storage[area].get(key))[key];

  // One of LEGACY_LOCAL: sync's value; else the local copy, read only when sync gives
  // nothing, and a rejection when that copy cannot be read. When sync itself cannot be
  // read: for display, the local copy, as the worker's getters read it (R58,
  // CJPolicy.readSetting); for a write, a rejection, since a write is never built on a
  // guess of what sync holds (the F2 correction).
  async function inForce(key, forDisplay) {
    let synced;
    try {
      synced = await stored('sync', key);
    } catch (e) {
      if (!forDisplay) throw e;
      return stored('local', key);
    }
    return synced ?? stored('local', key);
  }

  // area[key] as stored now; for preferences and customRules in sync, the value in force
  // (inForce). Preferences are merged over the defaults (CookiePrefs.mergePrefs). Rejects
  // when it cannot be read.
  async function current(area, key, forDisplay) {
    const value = area === 'sync' && LEGACY_LOCAL.has(key) ? await inForce(key, forDisplay) : await stored(area, key);
    return key === 'preferences' ? CookiePrefs.mergePrefs(value) : value;
  }

  // What a page shows (finding F2): area[key] as stored now, and for preferences and
  // customRules the value in force, the local copy also when sync cannot be read. It only
  // reads.
  const read = (area, key) => current(area, key, true);

  // After the page's earlier writes: change(area[key] as stored then) is written to
  // area[key], and no other key. For preferences and customRules, change gets the value in
  // force then: with none in sync, the local copy or the defaults, so the write finishes
  // the worker's copy to sync. Resolves with the value written, once it is stored. Rejects
  // when the read fails (sync cannot be read: a write never guesses what it holds), when
  // the change throws, or when the write fails (sync is full, say): nothing is written
  // then, and the caller says the change was not saved.
  function write(area, key, change) {
    const run = writes.then(async () => {
      const value = change(await current(area, key, false));
      await chrome.storage[area].set({ [key]: value });
      return value;
    });
    writes = run.catch(() => {});
    return run;
  }

  const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  const own = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
  // Sets an own data property, even for a key such as __proto__ (never the prototype).
  const setOwn = (obj, key, value) => {
    Object.defineProperty(obj, key, { value, writable: true, enumerable: true, configurable: true });
  };

  // The leaves where after differs from before, as [{path, value}]: path is the keys down
  // to the leaf, value is after's there (undefined where after lacks the key). Plain
  // objects are walked, before's keys first; anything else (an array, a string, a number)
  // is one leaf, compared as JSON.
  function diff(before, after, path = []) {
    if (isPlainObject(before) && isPlainObject(after)) {
      const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
      return [...keys].flatMap((key) => diff(own(before, key) ? before[key] : undefined, own(after, key) ? after[key] : undefined, [...path, key]));
    }
    return JSON.stringify(before) === JSON.stringify(after) ? [] : [{ path, value: after }];
  }

  // A copy of obj with each change of diff() applied: the value set at its path (the
  // objects on the path made where obj lacks them), or the key removed where the value is
  // undefined. obj itself is not changed.
  function applyDiff(obj, changes) {
    let result = structuredClone(obj);
    for (const { path, value } of changes) {
      if (!path.length) {
        result = structuredClone(value);
        continue;
      }
      if (!isPlainObject(result)) result = {};
      let node = result;
      for (const key of path.slice(0, -1)) {
        if (!own(node, key) || !isPlainObject(node[key])) setOwn(node, key, {});
        node = node[key];
      }
      const last = path[path.length - 1];
      if (value === undefined) delete node[last];
      else setOwn(node, last, structuredClone(value));
    }
    return result;
  }

  // onChange(changes, area) after each storage change to any of keys, in any area, with
  // only those keys' changes ({oldValue, newValue} each).
  function follow(keys, onChange) {
    const followed = new Set(keys);
    chrome.storage.onChanged.addListener((changes, area) => {
      const mine = Object.fromEntries(Object.entries(changes).filter(([key]) => followed.has(key)));
      if (Object.keys(mine).length) onChange(mine, area);
    });
  }

  return { read, write, diff, applyDiff, follow };
})();
