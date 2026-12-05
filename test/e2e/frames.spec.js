// The engine runs in the top frame and, in a sub-frame, only where a consent
// platform could live. It never runs in about:blank or srcdoc frames, and
// everywhere else it is off: those frames stay exactly as the site made them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './server.js';
import { prepareExtension, launch, tabIdOf, waitForState, waitForSettled } from './harness.js';

let server;
let ctx;

before(async () => {
  server = await startServer();
  ctx = await launch({ extensionDir: await prepareExtension() });
});

after(async () => {
  try {
    await ctx?.close();
  } finally {
    await server?.close();
  }
});

const hostOf = (url) => { try { return new URL(url).hostname; } catch { return ''; } };
// The tab record's docs (engine records) whose URL is on host.
const docsOn = (tab, host) => Object.values(tab.docs).filter((doc) => hostOf(doc.url) === host);

test('preview-frames: a cross-site preview and a 3-D Secure frame are left alone', { timeout: 90000 }, async (t) => {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('checkout.test', '/frames.html'));
  const tabId = await tabIdOf(ctx.sw, page);
  await waitForState(ctx.sw, tabId, (tab) => docsOn(tab, 'preview.test').length > 0 && docsOn(tab, 'pay.test').length > 0);
  const tab = await waitForSettled(ctx.sw, tabId);

  assert.equal(tab.docs[tab.topDocumentId].engine.state, 'nothing');
  for (const host of ['preview.test', 'pay.test']) {
    assert.deepEqual(docsOn(tab, host).map((doc) => doc.engine.state), ['disabled'], host);
    const frame = page.frames().find((f) => hostOf(f.url()) === host);
    assert.equal(await frame.locator('#truyo-consent-module').isVisible(), true, `${host}: the banner still shows`);
    assert.equal(await frame.locator('#declineAllCookieButton').count(), 1, `${host}: nothing was clicked`);
    assert.doesNotMatch(await frame.evaluate(() => document.cookie), /consent=/, `${host}: no consent answer`);
  }
});

test('editor-iframe: about:blank and srcdoc editors get no engine', { timeout: 90000 }, async (t) => {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('mail.test', '/frames.html'));
  const tabId = await tabIdOf(ctx.sw, page);
  const tab = await waitForSettled(ctx.sw, tabId);

  // Chrome's own list of the tab's frames, to find the editors' documents.
  const frames = await ctx.sw.evaluate((id) => chrome.webNavigation.getAllFrames({ tabId: id }), tabId);
  const editors = frames.filter((f) => f.url === 'about:blank' || f.url === 'about:srcdoc');
  assert.deepEqual(editors.map((f) => f.url).sort(), ['about:blank', 'about:srcdoc']);
  for (const editor of editors) assert.equal(tab.docs[editor.documentId], undefined, `${editor.url} has no engine record`);
  for (const doc of Object.values(tab.docs)) assert.match(doc.url, /^https?:/, 'every engine record is a web document');

  const written = await page.evaluate(() => window.__editorsWritten);
  assert.deepEqual(await page.evaluate(() => window.__editors()), {
    blank: { html: written.blank, styles: 0 },
    srcdoc: { html: written.srcdoc, styles: 0 },
  });
});

test('cmp-iframe: the engine runs in a Sourcepoint frame, not in a widget frame', { timeout: 90000 }, async (t) => {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('news.test', '/cmp-iframe.html'));
  // Only the gating for now. Task 8 sends the optOut and asserts that the frame
  // doc reaches 'done', its button was clicked, and the page is unlocked and scrolls.
  const tab = await waitForState(ctx.sw, await tabIdOf(ctx.sw, page), (record) =>
    docsOn(record, 'cmp.test').some((doc) => doc.engine.state === 'popup-found')
    && docsOn(record, 'widget.test').some((doc) => doc.engine.state === 'disabled'));
  assert.deepEqual(docsOn(tab, 'cmp.test').map((doc) => [doc.engine.state, doc.engine.cmp]), [['popup-found', 'Sourcepoint-frame']]);
  assert.deepEqual(docsOn(tab, 'widget.test').map((doc) => doc.engine.state), ['disabled']);
});
