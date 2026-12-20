'use strict';

// Global namespace for MV3 compatibility (importScripts / <script src>)
// The breakage rules (spec 5.8; stories B10, E4, E6, F2, F5, F6, G6): how Cookie Jar
// notices that it broke a site, so that it stands down there. Pure: no chrome.*, no
// timers, no storage. Every function takes its state and the time (epoch ms) and returns
// new state; what it is given is never changed, and everything stays JSON-serialisable.
// Sites are registrable domains from CookieJarSite.siteOf, or null for a page that is not
// a web page. Reads CookieJarAuth and CookieJarSigninList, for what a commit's URL is.
//
// A tab's window (emptyTab), fed by onEvent:
//   reloads: [{ key, at }]                 the reload commits R1 counts; at most 10
//   chain:   [{ site, at, signal, driven }] the sites the tab's top frame went through, a site
//                                          committing itself again being one visit (`at` is
//                                          its first commit); `signal` when a commit of the
//                                          visit was a sign-in or payment URL, `driven` when
//                                          the person drove one (R2(b) starts over after
//                                          it); at most 10. Its last entry is the tab's top
//                                          site now
//   cookies: [{ site, events }]            R2(b)'s evidence, a pool for each site: Cookie
//                                          Jar's deletions of the site's cookies, and the
//                                          sets that followed one, each { name, change, at }.
//                                          Only events that can still count are kept
//                                          (countable). A pool keeps at most 50 events, three
//                                          for a cookie; past 50, whole cookies go (fitted).
//                                          At most 3 pools; past 3, the site whose last
//                                          counted visit is oldest loses its pool (pooled).
//                                          So one site's events never push out another
//                                          site's evidence that could still count
//   engine:  [{ site, platform, at }]      banners the engine finished; at most 10
//   acted:   { [site]: at }                Cookie Jar's last action on a site, from the last
//                                          2 minutes only; at most 10 sites
//   loaded:  boolean                       the tab's document has finished loading
// No URL is kept beyond a reload's key (origin + path, cut to 256 characters).
//
// A site's record (pauseFor, turnedBackOn, ended, sweep):
//   { at, standDown: { lastEnd, cool: { R1, R2 } }, banners: { lastEnd, cool: { R3, R4 } }, names? }
//   at       the record's last change
//   lastEnd  when the kind's last automatic pause ended (ran out, or was turned back on)
//   cool     until when "Turn back on" keeps each rule from pausing the site again
//   names    cookie names for a report, only while the site is marked "breaks repeatedly"
const CookieJarBreakage = (() => {
  const SEC = 1000;
  const MIN = 60 * SEC;
  const DAY = 86400000;

  const RELOADS = 3;          // R1: this many reloads of one URL key
  const RELOAD_MS = 20 * SEC; //     within this long
  const ACTED_MS = 2 * MIN;   // R1, R2(a): how recent Cookie Jar's action has to be
  const LOOP_MS = 2 * MIN;    // R2(b): the cycle's visits and the cookie's changes fall in this
  const LOOP_VISITS = 3;      // R2(b): visits to the site within the cycle
  const BANNERS = 3;          // R3: this many banners of one platform on one site
  const BANNER_MS = 60 * SEC; //     within this long
  const PAUSE_MS = 7 * DAY;   // a first automatic pause
  const COOL_MS = 7 * DAY;    // a rule's cool-down after "Turn back on"
  const STRIKE_MS = 30 * DAY; // a trip this soon after the kind's last pause ended is a repeat
  const NAMES = 10;           // cookie names kept for a report

  const MAX_RELOADS = 10;
  const MAX_CHAIN = 10;
  const MAX_COOKIES = 50;     // cookie events of one site
  const MAX_PER_COOKIE = 3;   // deleted, set, deleted: all R2(b) asks of one cookie
  const MAX_ENGINE = 10;
  const MAX_ACTED = 10;
  const MAX_CYCLE_SITES = 3;
  const MAX_POOLS = MAX_CYCLE_SITES; // sites with cookie events: as many as a cycle can have
  const MAX_RECORDS = 500;
  // A cookie's name can be 4 KB and a path far longer: what is kept of each.
  const NAME_CHARS = 128;
  const KEY_CHARS = 256;

  const REDIRECT_LIMIT = 'net::ERR_TOO_MANY_REDIRECTS';
  // webNavigation transition types that only a person makes.
  const DRIVEN_TRANSITIONS = new Set(['typed', 'auto_bookmark', 'keyword', 'keyword_generated', 'generated', 'start_page']);
  const KINDS = { standDown: ['R1', 'R2'], banners: ['R3', 'R4'] };
  const KIND_OF = { R1: 'standDown', R2: 'standDown', R3: 'banners', R4: 'banners' };
  const PAGE_REASONS = { 'page-covered': 'auto-page-covered', 'page-locked': 'auto-page-locked', 'page-blank': 'auto-page-covered' };

  const emptyTab = () => ({ reloads: [], chain: [], cookies: [], engine: [], acted: {}, loaded: false });

  // Is `then` at or before `at`, by at most `ms`?
  const within = (then, at, ms) => typeof then === 'number' && then <= at && at - then <= ms;
  const cut = (text, chars) => String(text).slice(0, chars);
  const tripOf = (rule, reason, site) => ({ rule, kind: KIND_OF[rule], reason, site });

  // A rule hears nothing of a site that is local (D7), or that already stands down in the
  // rule's kind (G6): its events there are dropped, not kept for later.
  const deaf = (ctx, site, rule) => ctx.local(site) || ctx.stoodDown(site, KIND_OF[rule]);
  // A rule that hears a site still does not pause it during its cool-down (F5).
  const armed = (ctx, site, rule) => !deaf(ctx, site, rule) && !ctx.cooled(site, rule);

  // Whether a URL is a sign-in page, by the same check that holds a site for a sign-in
  // (CJHolds.onCommitted), or belongs to a payment.
  function carriesSignal(url) {
    return CookieJarAuth.classifyUrl(url).isAuth || CookieJarSigninList.matchPage(url) !== null || CookieJarAuth.isPaymentUrl(url);
  }

  // Whether the person drove a commit: Back or Forward, the address bar, a bookmark, a
  // search from the address bar, the start page, or a page restored. A link or a form may
  // be the page's own doing, so they are not signs of a person.
  function personDrove(event) {
    const qualifiers = event.qualifiers || [];
    return qualifiers.includes('forward_back') || qualifiers.includes('from_address_bar')
      || DRIVEN_TRANSITIONS.has(event.transition) || Boolean(event.restored);
  }

  // The chain after a commit on `site`.
  function chainAfter(chain, site, at, signal, driven) {
    const last = chain.at(-1);
    if (!last || last.site !== site) return [...chain, { site, at, signal, driven }].slice(-MAX_CHAIN);
    if ((!signal || last.signal) && (!driven || last.driven)) return chain;
    return [...chain.slice(0, -1), { ...last, signal: last.signal || signal, driven: last.driven || driven }];
  }

  // The visits R2(b) counts at `at`: those of the last LOOP_MS, after the last one the
  // person drove.
  function countedVisits(chain, at) {
    const inTime = chain.filter((c) => at - c.at <= LOOP_MS);
    return inTime.slice(inTime.findLastIndex((c) => c.driven) + 1);
  }

  // The pools without the events that can no longer count towards a trip. R2(b) counts a
  // site's events from the first of its last LOOP_VISITS counted visits on, and that visit
  // only moves later; so an event before it, or of a site with no counted visit, never
  // will. `visits` are the counted visits (countedVisits).
  function countable(pools, visits) {
    const kept = [];
    for (const { site, events } of pools) {
      const own = visits.filter((c) => c.site === site);
      if (own.length === 0) continue;
      const start = (own.at(-LOOP_VISITS) || own[0]).at;
      const left = events.filter((c) => c.at >= start);
      if (left.length > 0) kept.push({ site, events: left });
    }
    return kept;
  }

  // A site's cookie events cut to MAX_COOKIES, a whole cookie at a time: the cookie with the
  // fewest events goes, and of those the one heard of last. So the cookies furthest towards
  // deleted, set, deleted keep their whole history (16 of them fit), and cookies deleted
  // once cannot push them out, however many there are.
  function fitted(events) {
    let kept = events;
    while (kept.length > MAX_COOKIES) {
      const counts = new Map();
      for (const c of kept) counts.set(c.name, (counts.get(c.name) || 0) + 1);
      const fewest = Math.min(...counts.values());
      const victim = kept.findLast((c) => counts.get(c.name) === fewest).name;
      kept = kept.filter((c) => c.name !== victim);
    }
    return kept;
  }

  // At most MAX_POOLS pools: past that, the pool of the site whose last counted visit is
  // oldest goes. That loses nothing R2(b) could count. A cycle starts at one of the site's
  // visits and counts its events from there on, so a cycle that could count an event already
  // kept starts at or before the site's last visit so far, and runs through every site
  // visited since. Once MAX_POOLS other sites were visited after that visit, that is more
  // than MAX_CYCLE_SITES sites.
  function pooled(pools, visits) {
    const sites = visits.map((c) => c.site);
    const last = (pool) => sites.lastIndexOf(pool.site);
    const newest = [...pools].sort((a, b) => last(b) - last(a)).slice(0, MAX_POOLS);
    return pools.filter((pool) => newest.includes(pool));
  }

  // The pools after one more cookie event. The event goes into its own site's pool, and only
  // that pool is cut (fitted). Every pool loses the events that can no longer count
  // (countable), and when a fourth site needs a pool, the site whose last counted visit is
  // oldest loses its own (pooled). A set is kept only when it follows a deletion of that
  // cookie, and a deletion right after a deletion replaces it, so that a page setting many
  // cookies, or one cookie again and again, cannot push the evidence out.
  function cookiesAfter(pools, { site, name, change, at }, chain) {
    const visits = countedVisits(chain, at);
    const kept = countable(pools, visits);
    // Of a site with no counted visit: it could never count.
    if (!visits.some((c) => c.site === site)) return kept;
    const pool = kept.find((p) => p.site === site);
    const events = pool ? pool.events : [];
    const own = events.filter((c) => c.name === name);
    const last = own.at(-1);
    if (change === 'set' && (!last || last.change === 'set')) return kept;
    const dropped = last && last.change === change ? last : own.length === MAX_PER_COOKIE ? own[0] : null;
    const next = { site, events: fitted([...events.filter((c) => c !== dropped), { name, change, at }]) };
    return pooled(pool ? kept.map((p) => (p === pool ? next : p)) : [...kept, next], visits);
  }

  // The start of the cycle `site` is in at `at`: the first of its last LOOP_VISITS visits in
  // the last LOOP_MS, when 2 or 3 sites were visited from then on. null when there is none,
  // and when a commit in that time was a sign-in or payment URL. A site committing itself
  // again is one visit, so it never makes a cycle. A commit the person drove ends a cycle:
  // only the visits after the last such one count, and its own visit is not one of them.
  function cycleStart(chain, site, at) {
    if (chain.some((c) => c.signal && at - c.at <= LOOP_MS)) return null;
    const recent = countedVisits(chain, at);
    const visits = recent.filter((c) => c.site === site);
    if (visits.length < LOOP_VISITS) return null;
    const first = visits.at(-LOOP_VISITS);
    const sites = new Set(recent.slice(recent.indexOf(first)).map((c) => c.site));
    return sites.size <= MAX_CYCLE_SITES ? first.at : null;
  }

  // Whether Cookie Jar deleted one cookie of a site twice since `start`, with the site
  // setting it again in between. `events` are the site's pool.
  function deletedTwice(events, start) {
    const steps = new Map();
    for (const c of events) {
      if (c.at < start) continue;
      // 0: nothing yet; 1: deleted; 2: deleted, then set again.
      const step = steps.get(c.name) || 0;
      if (c.change === 'deleted' && step === 2) return true;
      if (c.change === (step === 0 ? 'deleted' : 'set') && step < 2) steps.set(c.name, step + 1);
    }
    return false;
  }

  // R2(b): the first site with a pool that is in a cycle, with a cookie deleted twice during
  // it. The trip uses up the site's pool.
  function loopTrip(win, at, ctx) {
    for (const { site, events } of win.cookies) {
      if (!armed(ctx, site, 'R2')) continue;
      const start = cycleStart(win.chain, site, at);
      if (start === null || !deletedTwice(events, start)) continue;
      return { win: { ...win, cookies: win.cookies.filter((pool) => pool.site !== site) }, trip: tripOf('R2', 'auto-redirect-loop', site) };
    }
    return { win, trip: null };
  }

  // A top-frame commit: R1's reloads, and R2(b)'s chain.
  function onCommit(win, event, ctx) {
    const { site, at } = event;
    const next = { ...win, loaded: false };
    if (!site) return { win: next, trip: null };
    next.chain = chainAfter(win.chain, site, at, carriesSignal(event.url), personDrove(event));
    next.cookies = countable(win.cookies, countedVisits(next.chain, at));
    // A reload by the browser of a page that had loaded. Not counted: back or forward, and
    // the first commit after a session restore or a tab discard, which commit as reloads.
    const reload = event.transition === 'reload' && !(event.qualifiers || []).includes('forward_back')
      && !event.restored && win.loaded && !deaf(ctx, site, 'R1');
    if (reload) {
      const key = cut(event.key, KEY_CHARS);
      next.reloads = [...win.reloads, { key, at }].slice(-MAX_RELOADS);
      const same = next.reloads.filter((r) => r.key === key && within(r.at, at, RELOAD_MS));
      if (same.length >= RELOADS && within(next.acted[site], at, ACTED_MS) && armed(ctx, site, 'R1')) {
        return { win: { ...next, reloads: next.reloads.filter((r) => r.key !== key) }, trip: tripOf('R1', 'auto-reloads', site) };
      }
    }
    return loopTrip(next, at, ctx);
  }

  // A cookie of `site` deleted by Cookie Jar, or set: R2(b)'s other half.
  function onCookie(win, event, ctx) {
    const { site, at } = event;
    if (!site || (event.change !== 'deleted' && event.change !== 'set') || deaf(ctx, site, 'R2')) return { win, trip: null };
    const cookies = cookiesAfter(win.cookies, { site, name: cut(event.name, NAME_CHARS), change: event.change, at }, win.chain);
    return loopTrip({ ...win, cookies }, at, ctx);
  }

  // R3: the engine finished a banner.
  function onEngineDone(win, event, ctx) {
    const { site, platform, at } = event;
    if (!site || deaf(ctx, site, 'R3')) return { win, trip: null };
    const engine = [...win.engine.filter((e) => at - e.at <= BANNER_MS), { site, platform, at }].slice(-MAX_ENGINE);
    const same = (e) => e.site === site && e.platform === platform;
    if (engine.filter(same).length < BANNERS || !armed(ctx, site, 'R3')) return { win: { ...win, engine }, trip: null };
    return { win: { ...win, engine: engine.filter((e) => !same(e)) }, trip: tripOf('R3', 'auto-banner-loop', site) };
  }

  // Cookie Jar acted on `site`: the latest MAX_ACTED sites.
  function actedAfter(acted, site, at) {
    const others = Object.entries(acted).filter(([s]) => s !== site).sort((a, b) => a[1] - b[1]);
    return Object.fromEntries([...others, [site, at]].slice(-MAX_ACTED));
  }

  // One event of a tab, in the order it happened: { type, site, at } and
  //   commit         key (origin + path), url, transition, qualifiers, restored
  //   loaded         key
  //   error          key, error
  //   acted          by: 'engine' | 'deletion'
  //   cookie         name, change: 'deleted' | 'set'
  //   engine-done    platform
  //   page-covered, page-locked, page-blank
  // ctx is what the worker knows of a site:
  //   stoodDown(site, kind)  Cookie Jar already stands down there ('standDown'), or its
  //                          banner handling is off there ('banners')
  //   local(site)            a local site
  //   cooled(site, rule)     the rule is in its cool-down there
  //   deletedAt(site)        when Cookie Jar last deleted a cookie of the site in the tab's
  //                          store, in any tab and of any category; or null
  // Returns { win, trip }: trip is null, or { rule, kind, reason, site } for the automatic
  // pause to make. A trip uses up what made it.
  function onEvent(win, event, ctx) {
    const { site, at } = event;
    const acted = Object.fromEntries(Object.entries(win.acted).filter(([, then]) => at - then <= ACTED_MS));
    const now = { ...win, acted };
    switch (event.type) {
      case 'commit': return onCommit(now, event, ctx);
      case 'loaded': return { win: { ...now, loaded: true }, trip: null };
      case 'acted': return { win: site ? { ...now, acted: actedAfter(acted, site, at) } : now, trip: null };
      case 'cookie': return onCookie(now, event, ctx);
      case 'engine-done': return onEngineDone(now, event, ctx);
      case 'error': {
        // R2(a): a server's redirect loop never commits; Chrome reports only this error.
        // The deletion is the store's fact (ctx.deletedAt): an engine action is not one.
        const looped = site && event.error === REDIRECT_LIMIT && armed(ctx, site, 'R2') && within(ctx.deletedAt(site), at, ACTED_MS);
        return { win: now, trip: looped ? tripOf('R2', 'auto-redirect-loop', site) : null };
      }
      case 'page-covered':
      case 'page-locked':
      case 'page-blank':
        // R4: a page check's verdict. A blanked page is reported as a covered one (PC15).
        return { win: now, trip: site && armed(ctx, site, 'R4') ? tripOf('R4', PAGE_REASONS[event.type], site) : null };
      default: return { win: now, trip: null };
    }
  }

  // ── Site records ─────────────────────────────────────────────────────────

  const numberOrNull = (value) => (typeof value === 'number' ? value : null);

  // A copy of a record with every field present; of nothing, an empty record.
  function recordOf(record) {
    const from = record || {};
    const copy = { at: numberOrNull(from.at) };
    for (const [kind, rules] of Object.entries(KINDS)) {
      const stored = from[kind] || {};
      const cool = stored.cool || {};
      copy[kind] = { lastEnd: numberOrNull(stored.lastEnd), cool: Object.fromEntries(rules.map((rule) => [rule, numberOrNull(cool[rule])])) };
    }
    if (Array.isArray(from.names)) copy.names = [...from.names];
    return copy;
  }

  // The automatic pause for a trip at `now`, and the site's record after it: { record, auto }.
  // A first pause lasts PAUSE_MS. One within STRIKE_MS of the kind's last pause ending is a
  // repeat (F6): it has no expiry, and it alone stores `names`, the cookie names of the trip
  // (at most NAMES, each once and cut short); a repeat given none leaves the record's as they are.
  function pauseFor(record, kind, reason, now, names) {
    const next = recordOf(record);
    const repeat = next[kind].lastEnd !== null && now - next[kind].lastEnd <= STRIKE_MS;
    next.at = now;
    if (!repeat) return { record: next, auto: { reason, since: now, until: now + PAUSE_MS } };
    const kept = [...new Set((names || []).map((name) => cut(name, NAME_CHARS)))].slice(0, NAMES);
    if (kept.length > 0) next.names = kept;
    return { record: next, auto: { reason, since: now, until: null, repeat: true } };
  }

  // "Turn back on" at `now` for the kind's pause that `rule` made: the rule cools down for
  // COOL_MS, the pause counts as ended now, and the names go with the mark.
  function turnedBackOn(record, kind, rule, now) {
    const next = recordOf(record);
    next.at = now;
    next[kind].lastEnd = now;
    if (KINDS[kind].includes(rule)) next[kind].cool[rule] = now + COOL_MS;
    delete next.names;
    return next;
  }

  // An automatic pause of `kind` that ran out at `at`, its until.
  function ended(record, kind, at) {
    const next = recordOf(record);
    next[kind].lastEnd = at;
    next.at = Math.max(next.at ?? at, at);
    return next;
  }

  // A site's stored automatic pauses by kind. Phase 1's { kind: 'banner', ... } is the banners one (PC12).
  const pausesOf = (stored) => (stored && stored.kind === 'banner' ? { banners: stored } : stored || {});

  // Both stores without what is stale at `now`: { records, autoPauses }.
  //  - An automatic pause whose until has come goes, and the site's record takes that until
  //    as the kind's lastEnd (ended). One with no expiry stays, and so does one that
  //    relied(site, until) says an open tab still relies on.
  //  - A record with no change in the last STRIKE_MS goes, unless the site is still paused.
  //  - Past MAX_RECORDS records, the least recently changed go.
  function sweep({ records = {}, autoPauses = {} } = {}, now, relied = () => false) {
    const nextRecords = { ...records };
    const nextPauses = {};
    for (const [site, stored] of Object.entries(autoPauses)) {
      const kept = {};
      for (const [kind, pause] of Object.entries(pausesOf(stored))) {
        const over = pause && typeof pause.until === 'number' && pause.until <= now && !relied(site, pause.until);
        if (over) nextRecords[site] = ended(nextRecords[site], kind, pause.until);
        else kept[kind] = pause;
      }
      if (Object.keys(kept).length > 0) nextPauses[site] = kept;
    }
    const fresh = Object.entries(nextRecords)
      .filter(([site, record]) => site in nextPauses || now - record.at <= STRIKE_MS)
      .sort((a, b) => a[1].at - b[1].at)
      .slice(-MAX_RECORDS);
    return { records: Object.fromEntries(fresh), autoPauses: nextPauses };
  }

  return {
    RELOADS, RELOAD_MS, ACTED_MS, LOOP_MS, LOOP_VISITS, BANNERS, BANNER_MS, PAUSE_MS, COOL_MS, STRIKE_MS, NAMES,
    emptyTab, onEvent, pauseFor, turnedBackOn, ended, sweep,
  };
})();
