// Cookie Jar acts only on consent platforms the engine recognises. When the engine
// finds nothing, the page stays exactly as the site made it, at no real cost.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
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

// How many distinct RGB values a PNG holds, counting no further than 2. It is
// decoded in a blank page of the same browser, so no image library is needed.
async function distinctColours(context, png) {
  const page = await context.newPage();
  try {
    return await page.evaluate(async (base64) => {
      const blob = await (await fetch(`data:image/png;base64,${base64}`)).blob();
      const bitmap = await createImageBitmap(blob);
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const g = canvas.getContext('2d');
      g.drawImage(bitmap, 0, 0);
      const { data } = g.getImageData(0, 0, bitmap.width, bitmap.height);
      for (let i = 4; i < data.length; i += 4) {
        if (data[i] !== data[0] || data[i + 1] !== data[1] || data[i + 2] !== data[2]) return 2;
      }
      return 1;
    }, png.toString('base64'));
  } finally {
    await page.close();
  }
}

test('hackerrank-like: the app stays visible after the engine finds nothing', { timeout: 90000 }, async (t) => {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('assess.test', '/hackerrank-like.html'));
  const tab = await waitForSettled(ctx.sw, await tabIdOf(ctx.sw, page));
  assert.equal(tab.docs[tab.topDocumentId].engine.state, 'nothing');   // observed past the 1.1.2 failure point
  assert.equal(await page.locator('#root').isVisible(), true);
  assert.equal(await page.locator('#root').evaluate(e => getComputedStyle(e).display), 'block');
});

test('root-classes: a cookie-ish class on html, body or the app root hides nothing', { timeout: 120000 }, async (t) => {
  const cases = ['show-cookie-banner', 'gdpr-on', 'with-cookie-banner', 'cookie-consent-open']
    .flatMap((cls) => ['html', 'body', 'root'].map((on) => ({ cls, on })));
  const pages = await Promise.all(cases.map(() => ctx.context.newPage()));
  t.after(() => Promise.all(pages.map((page) => page.close())));
  await Promise.all(pages.map((page, i) => page.goto(server.url('app.test', `/root-classes.html?cls=${cases[i].cls}&on=${cases[i].on}`))));
  const tabs = await Promise.all(pages.map(async (page) => waitForSettled(ctx.sw, await tabIdOf(ctx.sw, page))));
  for (const [i, page] of pages.entries()) {
    const label = `${cases[i].cls} on ${cases[i].on}`;
    assert.equal(tabs[i].docs[tabs[i].topDocumentId].engine.state, 'nothing', label);
    assert.equal(await page.locator('#root').isVisible(), true, `${label}: #root is visible`);
    assert.equal(await distinctColours(ctx.context, await page.screenshot()), 2, `${label}: the screenshot is not a single colour`);
  }
});

test('unknown-banner: a banner no rule knows stays visible and clickable', { timeout: 90000 }, async (t) => {
  const page = await ctx.context.newPage();
  t.after(() => page.close());
  await page.goto(server.url('notes.test', '/unknown-banner.html'));
  // Cookie deletion by name goes on as usual. Polled from load: settling takes longer than 10 s.
  assert.equal(await page.evaluate(() => window.__fbpSet), true, 'the page set _fbp');
  await page.waitForFunction(() => !document.cookie.split('; ').some((c) => c.startsWith('_fbp=')), null, { polling: 100, timeout: 10000 });

  const tab = await waitForSettled(ctx.sw, await tabIdOf(ctx.sw, page));
  assert.equal(tab.docs[tab.topDocumentId].engine.state, 'nothing');
  assert.equal(await page.locator('.cookie-banner').isVisible(), true);
  const hidden = await page.evaluate(() => [...document.querySelectorAll('*')]
    .filter((el) => el.style && el.style.getPropertyValue('display') === 'none' && el.style.getPropertyPriority('display') === 'important')
    .map((el) => el.localName + (el.className ? `.${el.className}` : '')));
  assert.deepEqual(hidden, [], 'no element has inline display: none !important');

  await page.getByRole('button', { name: 'Reject' }).click({ timeout: 5000 });
  assert.equal(await page.evaluate(() => window.__rejected), true, 'the page handled the click');
  assert.equal(await page.locator('.cookie-banner').count(), 0, 'the page removed its banner');
});

// Both arms start from an equally quiet browser, because startup biased the result unevenly
// (medians: extension 0.567 s loading at once vs 0.474 s after 2 s; none 0.514 s vs 0.555 s).
// QUIET_MS lets the browser's and the worker's start-up work settle. Then every page is
// closed and heavy.html loads in a fresh one.
const QUIET_MS = 8000;

// ScriptDuration (CDP Performance.getMetrics) of one page load in a fresh, quiet browser:
// from goto until the engine settles with the extension, or for waitMs without it.
async function scriptDuration(url, options, waitMs) {
  const run = await launch(options);
  try {
    await sleep(QUIET_MS);
    await Promise.all(run.context.pages().map((page) => page.close()));
    const page = await run.context.newPage();
    const cdp = await run.context.newCDPSession(page);
    await cdp.send('Performance.enable');
    const start = Date.now();
    await page.goto(url);
    if (run.sw) await waitForSettled(run.sw, await tabIdOf(run.sw, page));
    else await sleep(Math.max(0, waitMs - (Date.now() - start)));
    const elapsed = Date.now() - start;
    const { metrics } = await cdp.send('Performance.getMetrics');
    return { elapsed, script: metrics.find((m) => m.name === 'ScriptDuration').value };
  } finally {
    await run.close();
  }
}

test('perf-budget: a heavy, busy page costs no real script time', { timeout: 300000 }, async (t) => {
  const url = server.url('heavy.test', '/heavy.html');
  // Interleaved pairs: each baseline runs right after, and for as long as, its with-extension run.
  const withExtension = [];
  const without = [];
  for (let i = 0; i < 3; i++) {
    const run = await scriptDuration(url, { extensionDir: await prepareExtension() });
    withExtension.push(run);
    without.push(await scriptDuration(url, { withExtension: false }, run.elapsed));
  }

  const median = (runs) => runs.map((run) => run.script).sort((a, b) => a - b)[1];
  const budget = Math.max(median(without) * 1.1, median(without) + 0.05);
  const list = (runs) => runs.map((run) => `${run.script.toFixed(3)} s in ${(run.elapsed / 1000).toFixed(1)} s`).join(', ');
  const summary = `ScriptDuration with the extension: ${list(withExtension)}; without: ${list(without)}; ` +
    `medians ${median(withExtension).toFixed(3)} s and ${median(without).toFixed(3)} s; budget ${budget.toFixed(3)} s`;
  t.diagnostic(summary);
  assert.ok(median(withExtension) <= budget, summary);
});
