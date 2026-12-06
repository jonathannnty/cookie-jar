// The engine runs in the top frame and, in a sub-frame, only where a consent
// platform could live. It never runs in about:blank or srcdoc frames, and
// everywhere else it is off: those frames stay exactly as the site made them, and
// the tab's record holds nothing for them.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './server.js';
import { prepareExtension, launch, tabIdOf, waitForSettled } from './harness.js';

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
// The tab record's docs whose URL is on host.
const docsOn = (tab, host) => Object.values(tab.docs).filter((doc) => hostOf(doc.url) === host);

// The page's frame on host, once it has loaded.
async function loadedFrame(page, host) {
  const deadline = Date.now() + 15000;
  for (;;) {
    const frame = page.frames().find((f) => hostOf(f.url()) === host);
    if (frame) {
      await frame.waitForLoadState('load');
      return frame;
    }
    if (Date.now() >= deadline) throw new Error(`No frame on ${host} loaded`);
    await new Promise((resolve) => { setTimeout(resolve, 100); });
  }
}

test('preview-frames: a cross-site preview and a 3-D Secure frame are left alone', { timeout: 90000 }, async (t) => {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('checkout.test', '/frames.html'));
  const tabId = await tabIdOf(ctx.sw, page);
  const frames = { 'preview.test': await loadedFrame(page, 'preview.test'), 'pay.test': await loadedFrame(page, 'pay.test') };
  const tab = await waitForSettled(ctx.sw, tabId);

  assert.equal(tab.docs[tab.topDocumentId].engine.state, 'nothing');
  for (const host of ['preview.test', 'pay.test']) {
    assert.deepEqual(docsOn(tab, host), [], `${host}: the engine does not run there, and the record holds nothing for it`);
    const frame = frames[host];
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
  // content.js runs in the editors (it answers, so typing there is seen), and the
  // record holds nothing for them: the engine does not run there.
  for (const editor of editors) {
    assert.equal(tab.docs[editor.documentId], undefined, `${editor.url}: no doc`);
    const answer = await ctx.sw.evaluate(
      ([id, documentId]) => chrome.tabs.sendMessage(id, { type: 'GET_INPUT_STATE' }, { documentId }),
      [tabId, editor.documentId],
    );
    assert.deepEqual(answer, { inputSeen: false, focusInChildFrame: false }, `${editor.url}: content.js answers`);
  }
  for (const doc of Object.values(tab.docs).filter((d) => d.engine)) assert.match(doc.url, /^https?:/, 'every engine record is a web document');

  const written = await page.evaluate(() => window.__editorsWritten);
  assert.deepEqual(await page.evaluate(() => window.__editors()), {
    blank: { html: written.blank, styles: 0 },
    srcdoc: { html: written.srcdoc, styles: 0 },
  });
});

test('cmp-iframe: the engine rejects in a Sourcepoint frame, not in a widget frame, and the page scrolls', { timeout: 90000 }, async (t) => {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('news.test', '/cmp-iframe.html'));
  const tabId = await tabIdOf(ctx.sw, page);
  // The page removes the notice frame 500 ms after its reject button is clicked. A
  // removed document reports nothing more, so a 'done' here came before or at removal.
  await page.waitForFunction(() => !document.getElementById('sp-notice'), null, { timeout: 45000 });
  const tab = await waitForSettled(ctx.sw, tabId);
  assert.deepEqual(docsOn(tab, 'cmp.test').map((doc) => [doc.engine.state, doc.engine.cmp]), [['done', 'Sourcepoint-frame']]);
  assert.equal(await page.evaluate(() => window.__spRejected), true, 'the reject button was clicked');
  assert.deepEqual(docsOn(tab, 'widget.test'), [], 'the widget frame: the engine does not run there, and the record holds nothing for it');
  assert.deepEqual(
    await page.evaluate(() => [document.documentElement.getAttribute('style'), document.body.getAttribute('style')]),
    [null, null],
    'html and body have no style attribute',
  );
  assert.equal(await page.evaluate(() => {
    document.scrollingElement.scrollTop = 100;
    return document.scrollingElement.scrollTop;
  }), 100, 'the page scrolls');
});
