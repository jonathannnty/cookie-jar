// Local development sites: Cookie Jar stands down on them unless "Run on local
// development sites" is on. (The cookie half of this is asserted in cookies.spec.js.)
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

// The harness's host rule keeps every scenario off the network: *.test is the fixture
// server, localhost and 127.0.0.1 are themselves, and every other name is not found.
// 127.0.0.2 is a loopback address, so without the rule it would be asked, and refuse.
test('network-off: under the harness\'s host rule a host outside the fixtures is not found; *.test, localhost and 127.0.0.1 load', { timeout: 60000 }, async (t) => {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  for (const host of ['shop.test', 'localhost', '127.0.0.1']) {
    assert.equal((await page.goto(server.url(host, '/plain.html'))).status(), 200, host);
  }
  await assert.rejects(page.goto(server.url('127.0.0.2', '/plain.html')), /net::ERR_NAME_NOT_RESOLVED/);
});

test('localhost-cmp: a banner on localhost is left alone until the local switch is on', { timeout: 90000 }, async (t) => {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('localhost', '/truyo.html'));
  const tabId = await tabIdOf(ctx.sw, page);
  const tab = await waitForSettled(ctx.sw, tabId);
  assert.equal(tab.docs[tab.topDocumentId].engine.state, 'disabled');
  assert.equal(await page.locator('#truyo-consent-module').isVisible(), true, 'the banner shows');
  const decision = await ctx.sw.evaluate((id) => CJPolicy.forTab(id), tabId);
  assert.deepEqual(decision.reasons.map((r) => r.reason), ['local-site']);

  // The switch is on: the saved preference, merged as Options merges it.
  await ctx.sw.evaluate(async () => {
    const { preferences } = await chrome.storage.sync.get('preferences');
    await chrome.storage.sync.set({ preferences: { ...CookiePrefs.mergePrefs(preferences), runOnLocalSites: true } });
  });
  await page.reload();
  await waitForState(ctx.sw, tabId, (rec) => rec.docs[rec.topDocumentId]?.engine?.state === 'done');
});
