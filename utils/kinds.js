'use strict';

// Global namespace for MV3 compatibility (<script src>); needs CookiePrefs (utils/prefs.js)
// loaded first.
// The cookie kinds the full page's Settings and Help show: what Cookie Jar keeps or deletes
// kind by kind, from the stored preferences. Pure: prefs are as CookiePrefs.mergePrefs gives
// them, and a change returns new preferences without touching its input. The kinds are the
// Advanced list the Options page had, in its order, with its labels and descriptions; the
// rule for what a mode deletes is the one in utils/cookie-rules.js.
const CookieJarKinds = (() => {
  // Necessary, Session and Authentication are the floor: always kept, in every mode.
  const KINDS = [
    { id: 'necessary', label: 'Necessary', description: 'Core site functionality. Cannot be disabled.', locked: true },
    { id: 'session', label: 'Session', description: 'Temporary cookies deleted when you close your browser.', locked: true },
    { id: 'authentication', label: 'Authentication', description: 'Keep you logged in and verify your identity.', locked: true },
    { id: 'functional', label: 'Functional', description: 'Remember preferences like language, theme, and saved settings.', locked: false },
    { id: 'analytics', label: 'Analytics', description: 'Measure site traffic and user behaviour.', locked: false },
    { id: 'tracking', label: 'Tracking', description: 'Monitor your behaviour across sites to build ad profiles.', locked: false },
    { id: 'advertising', label: 'Advertising', description: 'Deliver targeted ads and measure conversions.', locked: false },
  ];
  const TRACKERS = ['tracking', 'advertising', 'analytics'];
  const lockedOf = (id) => KINDS.some((kind) => kind.id === id && kind.locked);
  const labelOf = (id) => KINDS.find((kind) => kind.id === id).label;

  // Whether each kind is kept now (true) or deleted (false). Simple: the three trackers
  // follow the optional switch, functional its own. Advanced: each kind as stored.
  function keptNow(prefs) {
    const advanced = prefs.mode === 'advanced';
    const kept = {};
    for (const { id, locked } of KINDS) {
      if (locked) kept[id] = true;
      else if (advanced) kept[id] = prefs.categories[id] !== false;
      else if (id === 'functional') kept[id] = prefs.simple.functional !== false;
      else kept[id] = Boolean(prefs.simple.optional);
    }
    return kept;
  }

  // prefs with the kind kept or deleted. The first change from Simple writes Advanced with
  // every kind as it applied until now, so nothing else changes. A locked kind changes nothing.
  function withKind(prefs, id, keep) {
    if (lockedOf(id)) return prefs;
    return { ...prefs, mode: 'advanced', categories: { ...prefs.categories, ...keptNow(prefs), [id]: Boolean(keep) } };
  }

  // Advanced with the three tracker kinds not all alike (the popup's trackers row says mixed).
  function isMixed(prefs) {
    if (prefs.mode !== 'advanced') return false;
    const deleted = TRACKERS.filter((id) => prefs.categories[id] === false).length;
    return deleted > 0 && deleted < TRACKERS.length;
  }

  // Back to the simple switches: the mode changes and nothing else (the Advanced kinds are
  // kept for next time). changes lists the kinds whose keep changes, in KINDS order.
  function toSimple(prefs) {
    const next = { ...prefs, mode: 'simple' };
    const before = keptNow(prefs);
    const after = keptNow(next);
    const changes = KINDS.filter((kind) => !kind.locked && before[kind.id] !== after[kind.id])
      .map((kind) => ({ id: kind.id, keep: after[kind.id] }));
    return { prefs: next, changes };
  }

  // The question asked before toSimple is saved.
  function askText(changes) {
    const list = changes.map(({ id, keep }) => `${labelOf(id)} will be ${keep ? 'kept' : 'deleted'}`).join('; ');
    return `Use the simple switches again? This changes: ${list}.`;
  }

  // What a fresh install does with a cookie of this classifier category: 'always' (kept in
  // every mode), 'kept' or 'deleted'. A category no mode deletes (third-party, unknown) is kept.
  function byDefault(id) {
    if (lockedOf(id)) return 'always';
    const kind = KINDS.find((entry) => entry.id === id);
    if (!kind) return 'kept';
    return keptNow(CookiePrefs.DEFAULT_PREFS)[id] ? 'kept' : 'deleted';
  }

  return { KINDS, keptNow, withKind, isMixed, toSimple, askText, byDefault };
})();
