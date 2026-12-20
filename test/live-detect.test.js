// The unit check live-detect (spec 5.7, stories A4, A5, A7 and A8): utils/live-detect.js's
// pure parts (which tracks count, and what a frame's live state is), its bounded readers,
// and content.js's scans and LIVE_STATE reports with them, in pages of the fake DOM of
// test/helpers/fake-dom.js. The pure parts run in this realm, so their arrays compare as
// this file's own; each page loads the page scripts into a context of its own. The tracks
// are shaped as Chromium 149 makes them (Task 11's Step 1).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';
import { createClock } from './helpers/clock.js';
import { createDom, Element } from './helpers/fake-dom.js';

const PAGE_SCRIPTS = ['utils/page-check.js', 'utils/login-signals.js', 'utils/live-detect.js', 'content.js'];
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

// Stands in for Chromium's class of the tracks canvas.captureStream() makes.
class CanvasCaptureMediaStreamTrack {}
globalThis.CanvasCaptureMediaStreamTrack = CanvasCaptureMediaStreamTrack;
vm.runInThisContext(read('utils/live-detect.js'), { filename: path.join(ROOT, 'utils/live-detect.js') });
const L = globalThis.CookieJarLive;

// ── Tracks, as Step 1 found them ─────────────────────────────────────────────

// A canvas capture's source id: its tracks' label and deviceId (64 random bytes, in base64).
const CANVAS_ID = 'SxdWPXymRwvEb8IBDem8RjJ+poWO9SD3Br2CczYLFC6gXBCuJ0rF8OTmdRf4PUL+Qi2jPYMgTDaMOQ1uGoTq+g==';
// A remote track's label and deviceId: the sender's track id.
const REMOTE_VIDEO_ID = 'df09aa94-5bf5-4e29-9b85-93e23e7b650e';
const REMOTE_AUDIO_ID = 'd62e8105-170f-4fd3-946a-e9002c344956';
const CANVAS_SETTINGS = { aspectRatio: 1, deviceId: CANVAS_ID, frameRate: 60, height: 64, resizeMode: 'none', width: 64 };

// Each track: its kind, label and getSettings(), and whether its class is CanvasCaptureMediaStreamTrack.
const TRACKS = {
  camera: ['video', 'fake_device_0', {
    aspectRatio: 4 / 3, deviceId: 'd1952969b2c9c04d2ff694bd2375cafca3ab1f524895ad731646555e11533e89', frameRate: 20,
    groupId: 'ca8a87353e2ac8f8cd9fb1d0d3512135fb37db1f033ac7b570da043ab38c45f0', height: 480, resizeMode: 'none', width: 640,
  }],
  microphone: ['audio', 'Fake Default Audio Input', {
    autoGainControl: true, channelCount: 1, deviceId: 'default', echoCancellation: true,
    groupId: '8c6d193a6d971add6ba5582f12fbbd1592c5c36ae9521328241e36b1b1c9d565', latency: 0.01, noiseSuppression: true,
    sampleRate: 48000, sampleSize: 16, voiceIsolation: false,
  }],
  display: ['video', 'screen:-3:0', {
    aspectRatio: 16 / 9, cursor: 'never', deviceId: 'screen:-3:0', displaySurface: 'monitor', frameRate: 30, height: 720,
    logicalSurface: true, resizeMode: 'crop-and-scale', screenPixelRatio: 1, width: 1280,
  }],
  remoteVideo: ['video', REMOTE_VIDEO_ID, { aspectRatio: 4 / 3, deviceId: REMOTE_VIDEO_ID, frameRate: 21, height: 480, resizeMode: 'none', width: 640 }],
  remoteAudio: ['audio', REMOTE_AUDIO_ID, { channelCount: 1, deviceId: REMOTE_AUDIO_ID, latency: 0.01, sampleRate: 48000, sampleSize: 16 }],
  canvas: ['video', CANVAS_ID, CANVAS_SETTINGS, true],
  // The canvas stream read back from its element's srcObject after the page called
  // captureStream() on that element: plain MediaStreamTracks, with the source's label.
  canvasRelayed: ['video', CANVAS_ID, CANVAS_SETTINGS],
  webAudio: ['audio', 'MediaStreamAudioDestinationNode', {
    channelCount: 2, deviceId: 'WebAudio-fd93942b-6b5e-4ed0-9501-54a65053b5c6', latency: 0.01, sampleRate: 48000, sampleSize: 16,
  }],
};

// A track of TRACKS, in this readyState.
function track(name, readyState = 'live') {
  const [kind, label, settings, canvas = false] = TRACKS[name];
  return Object.assign(canvas ? new CanvasCaptureMediaStreamTrack() : {}, { kind, label, readyState, getSettings: () => ({ ...settings }) });
}

// ── Pages ────────────────────────────────────────────────────────────────────

// querySelectorAll over the light tree under html, for the selectors content.js asks;
// any other (1.1.2's traces) finds nothing.
const isMedia = (el) => el.tag === 'video' || el.tag === 'audio';
const isAllowFrame = (el) => el.tag === 'iframe' && el.getAttribute('allow') !== null;
const SELECTORS = {
  'video, audio, iframe[allow]': (el) => isMedia(el) || isAllowFrame(el),
};
function select(html, selector) {
  const matches = SELECTORS[selector];
  const found = [];
  const walk = (node) => {
    if (matches(node)) found.push(node);
    for (const child of node.children) walk(child);
  };
  if (matches) walk(html);
  return found;
}

// An event target (documentPictureInPicture, or its window): fire(type, fields) runs its
// listeners with a trusted event.
function eventTarget(props = {}) {
  const listeners = [];
  return Object.assign(props, {
    addEventListener: (type, fn) => { listeners.push({ type, fn }); },
    fire: (type, fields = {}) => {
      for (const listener of listeners.filter((l) => l.type === type)) listener.fn({ type, isTrusted: true, ...fields });
    },
  });
}
// documentPictureInPicture, its window open (or null).
const pipApi = (open = null) => eventTarget({ window: open });

// The page scripts, loaded twice (as a re-injection into the frame would load them) into a
// page of the fake DOM whose root element is html, with a fake clock's timers; fullscreen
// and pointer lock start off. options: the page's (dom.page: readyState, top); hasBeenActive:
// the tab's sticky activation; pip: documentPictureInPicture, where the browser has it.
function livePage(dom, html, { hasBeenActive = false, pip = null, ...options } = {}) {
  const view = dom.page(html, options);
  Object.assign(view.document, { querySelectorAll: (selector) => select(html, selector), fullscreenElement: null, pointerLockElement: null });
  const clock = createClock(0);
  const activation = { isActive: false, hasBeenActive };
  const chrome = createChrome({ clock });
  const ctx = vm.createContext({
    chrome,
    window: view.window,
    document: view.document,
    navigator: { userActivation: activation },
    performance: { now: () => clock.now() },
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    URL,
    Element,
    CanvasCaptureMediaStreamTrack,
    ...(pip ? { documentPictureInPicture: pip } : {}),
  });
  for (const load of ['the first load', 'the second load']) {
    for (const file of PAGE_SCRIPTS) {
      assert.doesNotThrow(() => vm.runInContext(read(file), ctx, { filename: path.join(ROOT, file) }), `${file}, ${load}`);
    }
  }
  return {
    view,
    clock,
    activation,
    // The LIVE_STATE messages content.js has sent so far.
    sent: () => chrome._.calls.filter((c) => c.api === 'runtime.sendMessage').map((c) => structuredClone(c.args[0]))
      .filter((message) => message.type === 'LIVE_STATE'),
    // How many scans the frame has run.
    scans: () => vm.runInContext('CookieJarLive.scanCount()', ctx),
  };
}

// A media element (video or audio) playing a stream of these tracks: playing unless paused,
// rendered width x height CSS pixels, muted unless muted is false.
function mediaElement(dom, tag, tracks, { width = 640, height = 480, paused = false, muted = true, volume = 1 } = {}) {
  return Object.assign(dom.el(tag), { srcObject: { getTracks: () => tracks }, paused, muted, volume, getBoundingClientRect: () => ({ width, height }) });
}

// html whose body holds these children: an array (htmlOf), for pages too large to pass as
// arguments, or the arguments themselves (htmlWith).
const htmlOf = (dom, children) => dom.el('html', { children: [dom.el('body', { children })] });
const htmlWith = (dom, ...children) => htmlOf(dom, children);
// A document of the fake DOM whose root element is html, for the readers alone.
function documentOf(dom, html) {
  const { document } = dom.page(html);
  document.querySelectorAll = (selector) => select(html, selector);
  return document;
}
const LIVE = (kinds, display = false) => ({ type: 'LIVE_STATE', active: true, kinds, display });
const MEDIA = LIVE(['media']);
const ENDED = { type: 'LIVE_STATE', active: false, kinds: [], display: false };
// state() when nothing is live.
const IDLE = { active: false, kinds: [], display: false };

// ── Tests ────────────────────────────────────────────────────────────────────

test('A8: canvas-capture and WebAudio tracks are not live; a fake-camera track is', async () => {
  assert.equal(L.trackKind(track('canvas')), 'synthetic');
  assert.equal(L.trackKind(track('canvasRelayed')), 'synthetic', 'a canvas stream that lost its class keeps its source label');
  assert.equal(L.trackKind(track('webAudio')), 'synthetic');
  assert.equal(L.trackKind(track('camera')), 'camera');
  assert.equal(L.trackKind(track('microphone')), 'microphone');
  assert.equal(L.trackKind(track('display')), 'display');
  assert.equal(L.trackKind(track('remoteVideo')), 'remote');
  assert.equal(L.trackKind(track('remoteAudio')), 'remote');
  // A remote track's label is its sender's track id, which an SFU may name as it likes.
  const sfu = Object.assign(track('remoteAudio'), { label: 'probator', getSettings: () => ({ deviceId: 'probator', sampleRate: 48000 }) });
  assert.equal(L.trackKind(sfu), 'remote');
  for (const name of Object.keys(TRACKS)) assert.equal(L.trackKind(track(name, 'ended')), null, `${name}, ended`);
  assert.equal(L.trackKind(null), null);

  // Large, audible and after a click: a synthetic track still never counts.
  const big = { width: 640, height: 480, audible: true, hasBeenActive: true };
  assert.equal(L.isLiveMedia({ kind: 'synthetic', ...big }), false);
  assert.equal(L.isLiveMedia({ kind: 'camera', ...big }), true);

  // A page that plays canvas and WebAudio streams sends nothing; its camera does.
  const dom = createDom();
  const fake = mediaElement(dom, 'video', [track('canvas'), track('webAudio')], { muted: false });
  const relayed = mediaElement(dom, 'video', [track('canvasRelayed')]);
  const camera = mediaElement(dom, 'video', [track('camera')], { paused: true });
  const page = livePage(dom, htmlWith(dom, fake, relayed, camera), { hasBeenActive: true });
  page.view.fire('play', fake);
  await page.clock.advance(20000);
  assert.deepEqual(page.sent(), [], 'canvas and WebAudio streams, large and audible, after a click');
  camera.paused = false;
  page.view.fire('play', camera);
  await page.clock.advance(600);
  assert.deepEqual(page.sent(), [MEDIA], "the event's scan 100 ms later, and LIVE_STATE 500 ms after it");
});

test('a playing live track counts only at 64×64 or audible, and only after sticky activation', async () => {
  const counts = (width, height, audible = false, hasBeenActive = true) => L.isLiveMedia({ kind: 'remote', width, height, audible, hasBeenActive });
  assert.equal(counts(64, 64), true);
  assert.equal(counts(63, 64), false);
  assert.equal(counts(64, 63), false);
  assert.equal(counts(1, 1), false, 'a 1x1 muted video');
  assert.equal(counts(0, 0, true), true, 'an audio element that can be heard');
  assert.equal(counts(1280, 720, true, false), false, 'no sticky activation');
  for (const kind of ['camera', 'microphone', 'display', 'remote']) {
    assert.equal(L.isLiveMedia({ kind, width: 64, height: 64, audible: false, hasBeenActive: true }), true, kind);
  }
  for (const kind of ['synthetic', null, undefined]) {
    assert.equal(L.isLiveMedia({ kind, width: 640, height: 480, audible: true, hasBeenActive: true }), false, String(kind));
  }

  // A call's tile before and after the person's first click; then it pauses.
  const dom = createDom();
  const tile = mediaElement(dom, 'video', [track('remoteVideo')], { width: 64, height: 64 });
  const page = livePage(dom, htmlWith(dom, tile));
  await page.clock.advance(20000);
  assert.deepEqual(page.sent(), [], 'no sticky activation yet');
  page.activation.hasBeenActive = true;
  page.view.fire('pointerdown', tile);
  await page.clock.advance(1500);
  assert.deepEqual(page.sent(), [MEDIA], "the rescan 1 s after the click, and LIVE_STATE 500 ms later");
  tile.paused = true;
  page.view.fire('pause', tile);
  await page.clock.advance(600);
  assert.deepEqual(page.sent(), [MEDIA, ENDED], 'a paused element plays nothing');

  // A 1x1 video and a muted audio element count for nothing; the audio, once it can be heard, does.
  const tiny = mediaElement(dom, 'video', [track('remoteVideo')], { width: 1, height: 1 });
  const voice = mediaElement(dom, 'audio', [track('remoteAudio')], { width: 0, height: 0 });
  const silent = mediaElement(dom, 'audio', [track('remoteAudio')], { width: 0, height: 0, muted: false, volume: 0 });
  const call = livePage(dom, htmlWith(dom, tiny, voice, silent), { hasBeenActive: true });
  await call.clock.advance(20000);
  assert.deepEqual(call.sent(), [], 'a 1x1 video, a muted audio element and one at volume 0');
  voice.muted = false;
  call.view.fire('playing', voice);
  await call.clock.advance(600);
  assert.deepEqual(call.sent(), [MEDIA], 'the audio element can be heard');

  // Each media event rescans, 100 ms later; a page's own event, or one in a shadow root (it
  // does not reach the window), does not.
  const video = mediaElement(dom, 'video', [track('remoteVideo')]);
  const inShadow = mediaElement(dom, 'video', [track('remoteVideo')]);
  const host = dom.el('call-tile', { shadow: [inShadow] });
  const events = livePage(dom, htmlWith(dom, video, host));
  let scans = events.scans();
  for (const type of ['play', 'playing', 'pause', 'ended', 'emptied']) {
    events.view.fire(type, video);
    await events.clock.advance(100);
    assert.equal(events.scans(), ++scans, type);
    events.view.fire(type, video, { isTrusted: false });
    events.view.fire(type, inShadow);
    await events.clock.advance(100);
    assert.equal(events.scans(), scans, `${type}: a page's own, and one in a shadow root`);
  }
});

test('a burst of media events runs one scan, 100 ms after its first event, and a scan walks the page once', async () => {
  const dom = createDom();
  // A call starting on a page with an ad's autoplaying video and a widget in a shadow root.
  const tile = mediaElement(dom, 'video', [track('remoteVideo')], { paused: true });
  const voice = mediaElement(dom, 'audio', [track('remoteAudio')], { width: 0, height: 0, muted: false, paused: true });
  const ad = Object.assign(dom.el('video'), { srcObject: null, paused: false, muted: true });
  const widget = dom.el('call-widget', { shadow: [dom.el('iframe', { attrs: { allow: 'autoplay' } })] });
  const html = htmlWith(dom, ad, tile, voice, widget);
  // A walk of the page visits html once and reads its shadowRoot there.
  let walks = 0;
  Object.defineProperty(html, 'shadowRoot', { get: () => { walks++; return null; }, configurable: true });
  let queries = 0;
  const page = livePage(dom, html, { hasBeenActive: true });
  const select = page.view.document.querySelectorAll;
  page.view.document.querySelectorAll = (selector) => {
    queries++;
    return select(selector);
  };
  assert.equal(page.scans(), 1, 'the scan at start');
  assert.equal(walks, 1, 'walks the page once');

  // The ad plays on; the call's two elements start: play and playing for each, and the
  // ad's own events in between.
  tile.paused = false;
  voice.paused = false;
  for (const el of [tile, ad, voice, ad]) {
    page.view.fire('play', el);
    page.view.fire('playing', el);
  }
  assert.equal(page.scans(), 1, "no scan inside the page's event dispatch");
  await page.clock.advance(99);
  assert.equal(page.scans(), 1, 'none before 100 ms');
  await page.clock.advance(1);
  assert.deepEqual({ scans: page.scans(), walks, queries }, { scans: 2, walks: 2, queries: 1 }, 'one scan for the burst: one walk and one query');
  await page.clock.advance(499);
  assert.deepEqual(page.sent(), [], 'LIVE_STATE waits 500 ms after the scan');
  await page.clock.advance(1);
  assert.deepEqual(page.sent(), [MEDIA]);

  // An event after the scan starts the next burst; a page's own event starts none.
  page.view.fire('pause', ad, { isTrusted: false });
  await page.clock.advance(1000);
  assert.equal(page.scans(), 2, "a page's own event");
  page.view.fire('pause', ad);
  page.view.fire('emptied', ad);
  await page.clock.advance(100);
  assert.deepEqual({ scans: page.scans(), walks, queries }, { scans: 3, walks: 3, queries: 2 });
});

test('fullscreen, pointer lock and an open Document Picture-in-Picture window are live', async () => {
  assert.deepEqual(L.state({ fullscreen: true }), { active: true, kinds: ['fullscreen'], display: false });
  assert.deepEqual(L.state({ pointerLock: true }), { active: true, kinds: ['pointer-lock'], display: false });
  assert.deepEqual(L.state({ pip: true }), { active: true, kinds: ['pip'], display: false });
  assert.deepEqual(L.state({ fullscreen: true, pointerLock: true, pip: true, hasBeenActive: false }),
    { active: true, kinds: ['fullscreen', 'pointer-lock', 'pip'], display: false }, 'no sticky activation needed: Chrome asks for one to start each');
  assert.deepEqual(L.state({}), IDLE);

  // A game goes fullscreen, locks the pointer, and opens a Picture-in-Picture window; each
  // signal's event rescans 100 ms later (and LIVE_STATE goes 500 ms after that), and each ends.
  const dom = createDom();
  const game = dom.el('canvas');
  const pip = pipApi();
  const page = livePage(dom, htmlWith(dom, game), { pip });
  const doc = page.view.document;
  doc.fullscreenElement = game;
  page.view.fireDocument('fullscreenchange');
  await page.clock.advance(600);
  doc.pointerLockElement = game;
  page.view.fireDocument('pointerlockchange');
  await page.clock.advance(600);
  const pipWindow = eventTarget();
  pip.window = pipWindow;
  pip.fire('enter', { window: pipWindow });
  await page.clock.advance(600);
  assert.deepEqual(page.sent(), [LIVE(['fullscreen']), LIVE(['fullscreen', 'pointer-lock']), LIVE(['fullscreen', 'pointer-lock', 'pip'])]);
  doc.fullscreenElement = null;
  page.view.fireDocument('fullscreenchange');
  doc.pointerLockElement = null;
  page.view.fireDocument('pointerlockchange');
  pipWindow.fire('pagehide', { isTrusted: false });
  await page.clock.advance(600);
  assert.deepEqual(page.sent().at(-1), LIVE(['pip']), "the window's own pagehide only ends it");
  pipWindow.fire('pagehide');
  await page.clock.advance(600);
  assert.deepEqual(page.sent().at(-1), ENDED);

  // Injected while a Picture-in-Picture window is open already: reported until its pagehide.
  const open = eventTarget();
  const reinjected = livePage(dom, htmlWith(dom), { pip: pipApi(open) });
  await reinjected.clock.advance(500);
  assert.deepEqual(reinjected.sent(), [LIVE(['pip'])]);
  open.fire('pagehide');
  await reinjected.clock.advance(600);
  assert.deepEqual(reinjected.sent(), [LIVE(['pip']), ENDED]);
});

test('a frame whose allow grants camera, microphone or display-capture is live once the tab has sticky activation', async () => {
  for (const allow of ['camera', 'microphone', 'display-capture', 'autoplay; camera *', "fullscreen; microphone 'self' https://call.test", ' display-capture https://call.test ', "camera 'none' https://call.test"]) {
    assert.equal(L.allowGrants(allow), true, allow);
  }
  for (const allow of ['', 'autoplay; fullscreen; picture-in-picture', "camera 'none'", "microphone 'NONE'", "display-capture 'none' 'none'", 'camera-x', 'geolocation; midi', null, undefined]) {
    assert.equal(L.allowGrants(allow), false, String(allow));
  }
  assert.deepEqual(L.state({ frameAllow: true, hasBeenActive: false }), IDLE);
  assert.deepEqual(L.state({ frameAllow: true, hasBeenActive: true }), { active: true, kinds: ['frame-allow'], display: false });

  // A page embeds a call granted camera and microphone, and an ad frame: the person's click finds the call.
  const dom = createDom();
  const call = dom.el('iframe', { attrs: { src: 'https://call.test/room', allow: 'camera; microphone' } });
  const ad = dom.el('iframe', { attrs: { src: 'https://ads.test/', allow: 'autoplay' } });
  const page = livePage(dom, htmlWith(dom, ad, call));
  await page.clock.advance(20000);
  assert.deepEqual(page.sent(), [], 'no sticky activation');
  page.activation.hasBeenActive = true;
  page.view.fire('pointerdown', ad);
  await page.clock.advance(1500);
  assert.deepEqual(page.sent(), [LIVE(['frame-allow'])]);

  // An ad frame alone is nothing; a call frame inside an open shadow root is found.
  const adOnly = livePage(dom, htmlWith(dom, dom.el('iframe', { attrs: { allow: 'autoplay; encrypted-media' } })), { hasBeenActive: true });
  const widget = dom.el('call-widget', { shadow: [dom.el('iframe', { attrs: { allow: 'microphone' } })] });
  const shadowed = livePage(dom, htmlWith(dom, widget), { hasBeenActive: true });
  await adOnly.clock.advance(1000);
  await shadowed.clock.advance(1000);
  assert.deepEqual(adOnly.sent(), []);
  assert.deepEqual(shadowed.sent(), [LIVE(['frame-allow'])]);
});

test('display is true only for a display-capture track', async () => {
  const playing = (name, size = { width: 1280, height: 720 }) => ({ kind: L.trackKind(track(name)), ...size, audible: false });
  assert.deepEqual(L.state({ media: [playing('display')], hasBeenActive: true }), { active: true, kinds: ['media'], display: true });
  for (const name of ['camera', 'microphone', 'remoteVideo', 'remoteAudio']) {
    assert.deepEqual(L.state({ media: [playing(name)], hasBeenActive: true }), { active: true, kinds: ['media'], display: false }, name);
  }
  assert.deepEqual(L.state({ media: [playing('display', { width: 1, height: 1 })], hasBeenActive: true }), IDLE, 'a 1x1 preview of the share counts for nothing');
  assert.deepEqual(L.state({ media: [playing('display')], hasBeenActive: false }), IDLE, 'no sticky activation');
  assert.equal(L.state({ fullscreen: true, pointerLock: true, pip: true, frameAllow: true, hasBeenActive: true }).display, false);

  // A page that shares the screen and shows its preview.
  const dom = createDom();
  const preview = mediaElement(dom, 'video', [track('display')], { width: 320, height: 180 });
  const page = livePage(dom, htmlWith(dom, preview), { hasBeenActive: true });
  await page.clock.advance(500);
  assert.deepEqual(page.sent(), [LIVE(['media'], true)]);
});

test('LIVE_STATE goes 500 ms after a scan finds a change (the scan 100 ms after its event) and every 10 s while active; never while inactive', async () => {
  const dom = createDom();
  const player = dom.el('div');
  const page = livePage(dom, htmlWith(dom, player));
  const doc = page.view.document;
  const fullscreen = (on) => {
    doc.fullscreenElement = on ? player : null;
    page.view.fireDocument('fullscreenchange');
  };
  const count = () => page.sent().length;
  await page.clock.advance(60000);
  assert.deepEqual(page.sent(), [], 'inactive: nothing, and no heartbeat');

  fullscreen(true);
  await page.clock.advance(599);
  assert.equal(count(), 0, 'not before 600 ms');
  await page.clock.advance(1);
  assert.deepEqual(page.sent(), [LIVE(['fullscreen'])]);
  await page.clock.advance(9999);
  assert.equal(count(), 1);
  await page.clock.advance(1);
  assert.deepEqual(page.sent(), [LIVE(['fullscreen']), LIVE(['fullscreen'])], 'the heartbeat, 10 s later');
  await page.clock.advance(10000);
  assert.equal(count(), 3, 'and every 10 s');

  // A change undone within 500 ms sends nothing.
  fullscreen(false);
  await page.clock.advance(300);
  fullscreen(true);
  await page.clock.advance(500);
  assert.equal(count(), 3, 'undone within 500 ms');

  // Two changes 300 ms apart: one LIVE_STATE, 500 ms after the second's scan.
  doc.pointerLockElement = player;
  page.view.fireDocument('pointerlockchange');
  await page.clock.advance(300);
  fullscreen(false);
  await page.clock.advance(599);
  assert.equal(count(), 3);
  await page.clock.advance(1);
  assert.deepEqual(page.sent().slice(3), [LIVE(['pointer-lock'])]);

  // It ends: one inactive report, then nothing, however long.
  doc.pointerLockElement = null;
  page.view.fireDocument('pointerlockchange');
  await page.clock.advance(600);
  assert.deepEqual(page.sent().slice(3), [LIVE(['pointer-lock']), ENDED]);
  await page.clock.advance(120000);
  assert.equal(count(), 5, 'nothing while inactive');
});

// Takes el out of its parent's children with no event, as a single-page app unmounts it.
function detach(el) {
  const parent = el.parentNode;
  const i = parent.children.indexOf(el);
  parent.children.splice(i, 1);
  if (i === 0) parent.firstElementChild = parent.children[0] || null;
  else parent.children[i - 1].nextElementSibling = parent.children[i] || null;
  Object.assign(el, { parentNode: null, parentElement: null, nextElementSibling: null });
}

test('a call whose video is removed with no event is reported inactive at the next heartbeat', async () => {
  const dom = createDom();
  const tile = mediaElement(dom, 'video', [track('remoteVideo')]);
  const page = livePage(dom, htmlWith(dom, dom.el('header'), tile, dom.el('footer')), { hasBeenActive: true });
  await page.clock.advance(500);
  assert.deepEqual(page.sent(), [MEDIA]);
  // The other side hangs up and the app unmounts the tile: its pause never reaches the window.
  await page.clock.advance(3000);
  detach(tile);
  await page.clock.advance(6999);
  assert.deepEqual(page.sent(), [MEDIA], 'nothing before the heartbeat');
  await page.clock.advance(1);
  assert.deepEqual(page.sent(), [MEDIA, ENDED], 'the heartbeat, 10 s after the report, scans and says so at once');
  await page.clock.advance(60000);
  assert.deepEqual(page.sent(), [MEDIA, ENDED], 'and stops');
});

test('a call whose allow iframe is removed with no event is reported inactive at the next heartbeat', async () => {
  const dom = createDom();
  const call = dom.el('iframe', { attrs: { src: 'https://call.test/room', allow: 'camera; microphone' } });
  const page = livePage(dom, htmlWith(dom, call), { hasBeenActive: true });
  await page.clock.advance(500);
  assert.deepEqual(page.sent(), [LIVE(['frame-allow'])]);
  detach(call);
  await page.clock.advance(9999);
  assert.deepEqual(page.sent(), [LIVE(['frame-allow'])], 'nothing before the heartbeat');
  await page.clock.advance(1);
  assert.deepEqual(page.sent(), [LIVE(['frame-allow']), ENDED], 'the heartbeat says so at once');
  await page.clock.advance(60000);
  assert.deepEqual(page.sent(), [LIVE(['frame-allow']), ENDED], 'and stops');
});

test('a frame that stays live re-sends its state every 10 s, one scan per tick', async () => {
  const dom = createDom();
  const tile = mediaElement(dom, 'video', [track('remoteVideo')]);
  const page = livePage(dom, htmlWith(dom, tile), { hasBeenActive: true });
  await page.clock.advance(500);
  assert.deepEqual(page.sent(), [MEDIA]);
  const scans = page.scans();
  for (let tick = 1; tick <= 6; tick++) {
    await page.clock.advance(9999);
    assert.equal(page.sent().length, tick, `before tick ${tick}`);
    assert.equal(page.scans(), scans + tick - 1, `before tick ${tick}: no scan`);
    await page.clock.advance(1);
    assert.deepEqual(page.sent().slice(tick), [MEDIA], `tick ${tick}`);
    assert.equal(page.scans(), scans + tick, `tick ${tick}: one scan`);
  }
});

test('every light-DOM video and audio is found; the shadow-root walk stops at 2000 elements', () => {
  const dom = createDom();
  // Only elements inside shadow trees count, in tree order: a host whose shadow tree holds a
  // video (1) and a span (2) with an audio in its own (3); 2,500 light divs, which do not
  // count; a host whose shadow tree holds 1,996 divs (4 to 1,999); a host whose shadow tree
  // holds a video at 2,000 and one at 2,001; then 3,000 media elements in the light tree.
  const videoA = dom.el('video');
  const audioB = dom.el('audio');
  const hostA = dom.el('div', { shadow: [videoA, dom.el('span', { shadow: [audioB] })] });
  const hostB = dom.el('div', { shadow: Array.from({ length: 1996 }, () => dom.el('div')) });
  const at2000 = dom.el('video');
  const at2001 = dom.el('video');
  const hostC = dom.el('div', { shadow: [at2000, at2001] });
  const light = Array.from({ length: 3000 }, (_, i) => dom.el(i % 2 ? 'audio' : 'video'));
  const lightDivs = Array.from({ length: 2500 }, () => dom.el('div'));
  const document = documentOf(dom, htmlOf(dom, [hostA, ...lightDivs, hostB, hostC, ...light]));

  const found = L.liveElementsIn(document).media;
  assert.equal(new Set(found).size, found.length, 'each once');
  assert.deepEqual(found.slice(0, 3000), light, 'every light-DOM media element, first, in tree order');
  assert.deepEqual(found.slice(3000), [videoA, audioB, at2000], 'then the shadow trees, as far as their element 2,000');
  assert.deepEqual(L.liveElementsIn(document, 2).media.slice(3000), [videoA], 'a limit of 2 ends at the span');
  assert.deepEqual(L.liveElementsIn(document, 3).media.slice(3000), [videoA, audioB], 'a nested shadow tree counts too');

  // The same search finds iframes with an allow attribute.
  const light2 = [dom.el('iframe', { attrs: { allow: 'camera' } }), dom.el('iframe'), dom.el('iframe', { attrs: { allow: '' } })];
  const early = dom.el('iframe', { attrs: { allow: 'microphone' } });
  const at2000Frame = dom.el('iframe', { attrs: { allow: 'camera' } });
  const late = dom.el('iframe', { attrs: { allow: 'microphone' } });
  const document2 = documentOf(dom, htmlOf(dom, [
    dom.el('div', { shadow: [early, dom.el('iframe')] }), // 1 and 2
    ...Array.from({ length: 2500 }, () => dom.el('div')),
    dom.el('div', { shadow: [...Array.from({ length: 1997 }, () => dom.el('div')), at2000Frame, late] }), // 3 to 2,001
    ...light2,
  ]));
  assert.deepEqual(L.liveElementsIn(document2).frames, [light2[0], light2[2], early, at2000Frame]);
  assert.deepEqual(L.liveElementsIn(document2, 1).frames, [light2[0], light2[2], early]);
});

test('a shadow host after 5,000 light elements is still searched, and its media and allow-frames are found', async () => {
  const dom = createDom();
  // A call widget appended at the end of a large page, as call SDKs append theirs.
  const tile = dom.el('video');
  const frame = dom.el('iframe', { attrs: { allow: 'camera; microphone' } });
  const widget = dom.el('call-widget', { shadow: [tile, frame] });
  const document = documentOf(dom, htmlOf(dom, [...Array.from({ length: 5000 }, () => dom.el('div')), widget]));
  assert.deepEqual(L.liveElementsIn(document).media, [tile]);
  assert.deepEqual(L.liveElementsIn(document).frames, [frame]);

  // content.js reports the call in it.
  const call = mediaElement(dom, 'video', [track('remoteVideo')]);
  const callFrame = dom.el('iframe', { attrs: { allow: 'camera; microphone' } });
  const callWidget = dom.el('call-widget', { shadow: [call, callFrame] });
  const page = livePage(dom, htmlOf(dom, [...Array.from({ length: 5000 }, () => dom.el('div')), callWidget]), { hasBeenActive: true });
  await page.clock.advance(500);
  assert.deepEqual(page.sent(), [LIVE(['media', 'frame-allow'])]);
});

test('the light search for shadow hosts stops at HOST_SEARCH_LIMIT elements', () => {
  assert.equal(L.HOST_SEARCH_LIMIT, 50000);
  const dom = createDom();
  // Light elements in tree order: html (1), body (2), divs (3 to 49,999), a host at 50,000,
  // searched, and a host at 50,001, not; then a video and a frame in the light tree, which
  // querySelectorAll finds however late they come.
  const inVideo = dom.el('video');
  const inFrame = dom.el('iframe', { attrs: { allow: 'camera' } });
  const lateVideo = dom.el('video');
  const lateFrame = dom.el('iframe', { attrs: { allow: 'microphone' } });
  const document = documentOf(dom, htmlOf(dom, [
    ...Array.from({ length: L.HOST_SEARCH_LIMIT - 3 }, () => dom.el('div')),
    dom.el('div', { shadow: [inVideo, inFrame] }),
    dom.el('div', { shadow: [dom.el('video'), dom.el('iframe', { attrs: { allow: 'camera' } })] }),
    lateVideo,
    lateFrame,
  ]));
  assert.deepEqual(L.liveElementsIn(document).media, [lateVideo, inVideo]);
  assert.deepEqual(L.liveElementsIn(document).frames, [lateFrame, inFrame]);
});

test('content.js injected into a page whose call already plays sends LIVE_STATE within 1 s', async () => {
  const dom = createDom();
  const self = mediaElement(dom, 'video', [track('camera')], { width: 160, height: 120 });
  const other = mediaElement(dom, 'video', [track('remoteVideo')]);
  const voice = mediaElement(dom, 'audio', [track('remoteAudio')], { width: 0, height: 0, muted: false });
  const page = livePage(dom, htmlWith(dom, self, other, voice), { readyState: 'complete', hasBeenActive: true });
  assert.equal(page.scans(), 1, 'one scan at start, for both loads');
  await page.clock.advance(1000);
  assert.deepEqual(page.sent(), [MEDIA]);
});

test('pointerdown schedules rescans at 1, 5 and 15 s; a new activation replaces the schedule', async () => {
  const dom = createDom();
  const join = dom.el('button');
  const page = livePage(dom, htmlWith(dom, join));
  const scansAfter = async (ms) => {
    await page.clock.advance(ms);
    return page.scans();
  };
  assert.equal(page.scans(), 1, 'the scan at start');
  page.view.fire('pointerdown', join, { isTrusted: false });
  assert.equal(await scansAfter(20000), 1, "a page's own pointerdown schedules nothing");

  page.view.fire('pointerdown', join);
  assert.equal(await scansAfter(999), 1);
  assert.equal(await scansAfter(1), 2, 'at 1 s');
  assert.equal(await scansAfter(3999), 2);
  assert.equal(await scansAfter(1), 3, 'at 5 s');
  assert.equal(await scansAfter(9999), 3);
  assert.equal(await scansAfter(1), 4, 'at 15 s');
  assert.equal(await scansAfter(60000), 4, 'and no more');

  // A second click 3 s after the first replaces what is left of its schedule: 4, 8 and 18 s
  // from the first click, and not 5 or 15 s.
  page.view.fire('pointerdown', join);
  assert.equal(await scansAfter(1000), 5, '1 s');
  assert.equal(await scansAfter(2000), 5, '3 s');
  page.view.fire('pointerdown', join);
  assert.equal(await scansAfter(1000), 6, '4 s');
  assert.equal(await scansAfter(1000), 6, '5 s: replaced');
  assert.equal(await scansAfter(3000), 7, '8 s');
  assert.equal(await scansAfter(7000), 7, '15 s: replaced');
  assert.equal(await scansAfter(3000), 8, '18 s');
  assert.equal(await scansAfter(60000), 8);
});

test('Enter or Space in an input, a textarea, a select or a contenteditable starts no scan; on a button it does', async () => {
  const dom = createDom();
  const line = dom.el('div');
  const monaco = dom.el('div'); // takes its text through an EditContext
  monaco.editContext = {};
  const inShadow = dom.el('input');
  // An input that takes text (no type, text, search, password), a select, a text area, and
  // the editors enterAddsLine knows.
  const fields = [
    dom.el('input', { attrs: { name: 'q' } }),
    dom.el('input', { attrs: { type: 'text' } }),
    dom.el('input', { attrs: { type: 'search' } }),
    dom.el('input', { attrs: { type: 'password' } }),
    dom.el('textarea'),
    dom.el('select'),
    dom.el('div', { attrs: { contenteditable: 'true' }, children: [line] }),
    line,
    monaco,
    dom.el('div', { attrs: { role: 'textbox', 'aria-multiline': 'true' } }),
    inShadow,
  ];
  // An input that is a button: Enter or Space presses or checks it, as on a <button>.
  const inputButtons = ['button', 'submit', 'checkbox'].map((type) => dom.el('input', { attrs: { type } }));
  const button = dom.el('button');
  const inLight = fields.filter((field) => field !== line && field !== inShadow); // line is in the contenteditable
  const html = htmlWith(dom, ...inLight, dom.el('search-box', { shadow: [inShadow] }), ...inputButtons, button);
  const page = livePage(dom, html);
  const scansAfter = async (ms) => {
    await page.clock.advance(ms);
    return page.scans();
  };
  for (const target of fields) {
    for (const key of ['Enter', ' ']) page.view.fire('keydown', target, { key });
  }
  assert.equal(await scansAfter(20000), 1, 'typing in fields and editors starts no scan');

  for (const key of ['a', 'Tab', 'Escape', 'ArrowDown']) page.view.fire('keydown', button, { key });
  page.view.fire('keydown', button, { key: ' ', isTrusted: false });
  page.view.fire('keydown', button, { key: 'Enter', repeat: true });
  page.view.fire('keydown', button, { key: ' ', isComposing: true });
  assert.equal(await scansAfter(20000), 1, "other keys, a page's own key, a held key, a composition");

  page.view.fire('keydown', button, { key: ' ' });
  assert.equal(await scansAfter(1000), 2, 'Space on a button: at 1 s');
  assert.equal(await scansAfter(4000), 3, 'at 5 s');
  page.view.fire('keydown', button, { key: 'Enter' });
  assert.equal(await scansAfter(15000), 6, 'Enter on a button replaces what was left: 1, 5 and 15 s after it');
  assert.equal(await scansAfter(60000), 6);

  // Enter and Space on an input of type button, submit or checkbox each start them too.
  let scans = 6;
  for (const target of inputButtons) {
    for (const key of ['Enter', ' ']) {
      const where = `input type=${target.type}, ${JSON.stringify(key)}`;
      page.view.fire('keydown', target, { key });
      assert.equal(await scansAfter(1000), ++scans, `${where}: at 1 s`);
      scans += 2;
      assert.equal(await scansAfter(14000), scans, `${where}: at 5 and 15 s`);
    }
  }
});
