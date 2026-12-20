// Fake clock: deterministic time and timers for worker code that reads time
// through an injected now() and schedules with an injected setTimeout.
const flushMicrotasks = () => new Promise((resolve) => setImmediate(resolve));

export function createClock(start = 1_700_000_000_000) {
  let current = start;
  let nextId = 0;
  const timers = new Map();

  function setTimeout(fn, ms = 0, ...args) {
    const id = ++nextId;
    timers.set(id, { id, at: current + Math.max(0, Number(ms) || 0), fn, args });
    return id;
  }

  function clearTimeout(id) {
    timers.delete(id);
  }

  function nextDue(limit) {
    let best = null;
    for (const t of timers.values()) {
      if (t.at <= limit && (!best || t.at < best.at || (t.at === best.at && t.id < best.id))) best = t;
    }
    return best;
  }

  async function advance(ms) {
    const target = current + ms;
    await flushMicrotasks();
    for (let t = nextDue(target); t; t = nextDue(target)) {
      timers.delete(t.id);
      current = Math.max(current, t.at);
      t.fn(...t.args);
      await flushMicrotasks();
    }
    current = target;
  }

  return { now: () => current, setTimeout, clearTimeout, advance };
}
