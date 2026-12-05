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
  await ctx?.close();
  await server?.close();
});

test('hackerrank-like: the app stays visible after the engine finds nothing', { timeout: 90000 }, async () => {
  const page = await ctx.context.newPage();
  await page.goto(server.url('assess.test', '/hackerrank-like.html'));
  const tab = await waitForSettled(ctx.sw, await tabIdOf(ctx.sw, page));
  assert.equal(tab.docs[tab.topDocumentId].engine.state, 'nothing');   // observed past the 1.1.2 failure point
  assert.equal(await page.locator('#root').isVisible(), true);
  assert.equal(await page.locator('#root').evaluate(e => getComputedStyle(e).display), 'block');
});

test('cmp-known: a recognised banner is rejected', { timeout: 90000 }, async () => {
  const page = await ctx.context.newPage();
  await page.goto(server.url('shop.test', '/truyo.html'));
  const tab = await waitForSettled(ctx.sw, await tabIdOf(ctx.sw, page));
  assert.equal(tab.docs[tab.topDocumentId].engine.state, 'done');
  assert.equal(await page.locator('#truyo-consent-module').count(), 0);
  assert.match(await page.evaluate(() => document.cookie), /consent=rejected/);
});
