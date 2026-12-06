// Cookie Jar's live-session signals, as content.js reads them from a page (spec 5.7, stories
// A4, A5, A7 and A8): pure helpers that tell which tracks and states count as live, and DOM
// readers that only read (test/lint-content.test.js holds the file to that). The readers find
// every media element and allow-carrying frame of the light tree with querySelectorAll, and
// those inside open shadow roots with a walk that searches at most 50,000 light elements for
// shadow hosts and visits at most 2,000 elements inside shadow trees.
// Injected after utils/login-signals.js and before content.js, into the same isolated world;
// one IIFE that sets CookieJarLive once, so a second injection changes nothing.
(() => {
  'use strict';

  if (globalThis.CookieJarLive) return;

  // The kinds of track that count as live, in an element big enough or audible, once the tab
  // has sticky activation (A8). 'synthetic' never does.
  const LIVE_KINDS = new Set(['camera', 'microphone', 'display', 'remote']);
  // The smallest element, in CSS pixels each way, whose tracks count without being heard.
  const MIN_SIDE = 64;
  // The features of an iframe's allow attribute that a call needs.
  const CALL_FEATURES = new Set(['camera', 'microphone', 'display-capture']);
  // The label Chromium gives a WebAudio destination's track, and its clones.
  const WEBAUDIO_LABEL = 'MediaStreamAudioDestinationNode';
  // The label Chromium gives a canvas capture's track (64 random bytes in base64). It stays
  // with tracks of the same source that are not of the canvas class: the stream read back from
  // an element the page called captureStream() on.
  const CANVAS_LABEL = /^[A-Za-z0-9+/]{86}==$/;
  // LIVE_STATE's kinds, in this order.
  const KINDS = ['fullscreen', 'pointer-lock', 'pip', 'media', 'frame-allow'];
  // How many elements inside open shadow trees a walk visits at most.
  const MAX_ELEMENTS = 2000;
  // How many light-tree elements a walk searches for shadow hosts at most.
  const HOST_SEARCH_LIMIT = 50000;
  const MEDIA = new Set(['video', 'audio']);

  // How many scans this frame has run: mediaIn's calls, one in each of content.js's scans.
  let scans = 0;

  // ── Pure helpers ───────────────────────────────────────────────────────────

  // A track's getSettings(), or {} when it has none to give.
  function settingsOf(track) {
    try {
      return (typeof track.getSettings === 'function' && track.getSettings()) || {};
    } catch (_) {
      return {};
    }
  }

  // What made a track, as Chromium marks it (Task 11's Step 1); null unless it is live.
  // - 'synthetic': a canvas capture (its class, or its source's label) or a WebAudio
  //   destination (its label). A page makes these without a prompt or a click.
  // - 'display': a screen, window or tab capture (getDisplayMedia), which has a displaySurface.
  // - 'camera' or 'microphone': a device capture (getUserMedia), which has a groupId.
  // - 'remote': any other live track. An RTCPeerConnection's track has its sender's track id
  //   for a label and no device settings; a MediaStreamTrackGenerator's and an element capture
  //   of a file look the same.
  function trackKind(track) {
    if (!track || track.readyState !== 'live') return null;
    const Canvas = globalThis.CanvasCaptureMediaStreamTrack;
    const label = typeof track.label === 'string' ? track.label : '';
    if ((typeof Canvas === 'function' && track instanceof Canvas) || label === WEBAUDIO_LABEL || CANVAS_LABEL.test(label)) return 'synthetic';
    const settings = settingsOf(track);
    if (settings.displaySurface) return 'display';
    if (settings.groupId) return track.kind === 'audio' ? 'microphone' : 'camera';
    return 'remote';
  }

  // Whether a playing track counts as live (A8): a camera, microphone, display or remote
  // track, in an element that renders at least 64x64 CSS pixels or is audible, in a tab with
  // sticky activation.
  function isLiveMedia({ kind, width, height, audible, hasBeenActive } = {}) {
    return LIVE_KINDS.has(kind) && hasBeenActive === true && ((width >= MIN_SIDE && height >= MIN_SIDE) || audible === true);
  }

  // Whether an iframe's allow attribute grants camera, microphone or display-capture: a
  // directive naming one, unless its allowlist holds only 'none' (Chromium skips 'none',
  // and an empty allowlist grants nothing; no allowlist at all means the frame's origin).
  function allowGrants(allow) {
    if (typeof allow !== 'string') return false;
    return allow.split(';').some((directive) => {
      const [feature, ...allowlist] = directive.trim().split(/\s+/);
      return CALL_FEATURES.has(feature) && (allowlist.length === 0 || allowlist.some((item) => item.toLowerCase() !== "'none'"));
    });
  }

  // A frame's live state, from what content.js read of it: fullscreen, pointerLock and pip;
  // media, a {kind, width, height, audible} for each live track of each playing element;
  // frameAllow, whether an iframe's allow grants a call's features; and hasBeenActive, the
  // tab's sticky activation. kinds: what is live, in KINDS' order. display: a live
  // display-capture track is among the media.
  function state({ fullscreen, pointerLock, pip, media, frameAllow, hasBeenActive } = {}) {
    const activated = hasBeenActive === true;
    const live = (Array.isArray(media) ? media : []).filter((track) => isLiveMedia({ ...track, hasBeenActive: activated }));
    const on = {
      fullscreen: fullscreen === true,
      'pointer-lock': pointerLock === true,
      pip: pip === true,
      media: live.length > 0,
      'frame-allow': frameAllow === true && activated,
    };
    const kinds = KINDS.filter((kind) => on[kind]);
    return { active: kinds.length > 0, kinds, display: live.some((track) => track.kind === 'display') };
  }

  // ── DOM readers ────────────────────────────────────────────────────────────

  // Walks root's tree in document order, each element's open shadow tree before its children,
  // and calls onShadowElement(el) for each element inside a shadow tree. Two bounds: it
  // searches at most HOST_SEARCH_LIMIT light-tree elements for shadow hosts, and visits at
  // most limit elements inside shadow trees, nested ones included. A light element is never
  // taken from the stack before the shadow trees found ahead of it, so the walk can stop at
  // either bound.
  function walkShadowTrees(root, limit, onShadowElement) {
    let lightLeft = HOST_SEARCH_LIMIT;
    let shadowLeft = limit;
    const stack = [[root, false]];
    while (stack.length) {
      const [node, inShadow] = stack.pop();
      if (node !== root && node.nextElementSibling) stack.push([node.nextElementSibling, inShadow]);
      if (node.nodeType !== 1) {
        if (node.firstElementChild) stack.push([node.firstElementChild, inShadow]); // a document
        continue;
      }
      if (inShadow) {
        if (shadowLeft-- <= 0) return;
        onShadowElement(node);
      } else if (lightLeft-- <= 0) {
        return;
      }
      if (node.firstElementChild) stack.push([node.firstElementChild, inShadow]);
      const shadow = node.shadowRoot;
      if (shadow && shadow.firstElementChild) stack.push([shadow.firstElementChild, true]);
    }
  }

  // Every video and audio element in root's light tree (querySelectorAll, unbounded), then
  // those in its open shadow trees, within the walk's two bounds (limit for the elements
  // inside shadow trees).
  function mediaIn(root, limit = MAX_ELEMENTS) {
    scans++;
    const found = [...root.querySelectorAll('video, audio')];
    walkShadowTrees(root, limit, (el) => {
      if (MEDIA.has(el.localName)) found.push(el);
    });
    return found;
  }

  // Every iframe with an allow attribute, found as mediaIn finds media.
  function framesWithAllow(root, limit = MAX_ELEMENTS) {
    const found = [...root.querySelectorAll('iframe[allow]')];
    walkShadowTrees(root, limit, (el) => {
      if (el.localName === 'iframe' && el.getAttribute('allow') !== null) found.push(el);
    });
    return found;
  }

  // How many scans this frame has run. Only perf-budget's typing variant reads it.
  const scanCount = () => scans;

  globalThis.CookieJarLive = { trackKind, isLiveMedia, allowGrants, state, mediaIn, framesWithAllow, scanCount, HOST_SEARCH_LIMIT };
})();
