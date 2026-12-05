'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// Worker state: storage reads, the one serialized writer every change goes
// through, and the clock all worker code reads.
const CJState = (() => {
  const writer = CookieJarStore.createWriter();

  // chrome.storage[area][key], or `fallback` when the key is not stored.
  async function get(area, key, fallback) {
    const data = await chrome.storage[area].get(key);
    return Object.prototype.hasOwnProperty.call(data, key) ? data[key] : fallback;
  }

  // Replaces the stored value with fn(old) inside the writer, so changes never
  // interleave. Writes only when the result differs from the stored value.
  function update(area, key, fn) {
    return writer.run(async () => {
      const old = await get(area, key, undefined);
      const before = JSON.stringify(old); // before fn, which may change old in place
      const value = fn(old);
      if (JSON.stringify(value) !== before) await chrome.storage[area].set({ [key]: value });
      return value;
    });
  }

  return {
    writer,
    // Placeholder until background.js assigns the startup promise every listener awaits.
    ready: Promise.resolve(),
    // All worker time reads go through here, so tests can replace it.
    now: () => Date.now(),
    get,
    update,
  };
})();
