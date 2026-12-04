'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
const CookieJarStore = (() => {
  // Serializes state changes: tasks run one at a time, in call order.
  // A rejected task rejects only its own promise; the chain continues.
  function createWriter() {
    let chain = Promise.resolve();
    return {
      run(task) {
        const r = chain.then(() => task());
        chain = r.catch(() => {});
        return r;
      },
    };
  }

  return { createWriter };
})();
