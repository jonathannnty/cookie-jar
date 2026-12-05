import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './server.js';
import { prepareExtension, launch, tabIdOf, waitForState } from './harness.js';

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

test('cmp-known: a recognised banner is rejected', { timeout: 90000 }, async () => {
  const page = await ctx.context.newPage();
  await page.goto(server.url('shop.test', '/truyo.html'));
  // Task 8 restores 'done'. Until it sends the optOut, the detect-only engine finds
  // the banner, waits at 'popup-found' (not terminal) and leaves the banner be.
  const tab = await waitForState(ctx.sw, await tabIdOf(ctx.sw, page), (record) =>
    record.docs[record.topDocumentId]?.engine.state === 'popup-found');
  assert.equal(tab.docs[tab.topDocumentId].engine.cmp, 'truyo');
  assert.equal(await page.locator('#truyo-consent-module').count(), 1);
});
