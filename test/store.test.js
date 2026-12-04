import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadScripts } from './helpers/load.js';

const { CookieJarStore } = loadScripts(['utils/store.js'], {}, ['CookieJarStore']);

test('200 interleaved read-modify-write tasks end at 200', async () => {
  const w = CookieJarStore.createWriter(); let v = 0;
  const get = async () => { await new Promise(r => setImmediate(r)); return v; };
  await Promise.all(Array.from({ length: 200 }, () => w.run(async () => { const x = await get(); v = x + 1; })));
  assert.equal(v, 200);
});

test('a failing task does not stop the next one', async () => {
  const w = CookieJarStore.createWriter();
  await assert.rejects(w.run(async () => { throw new Error('quota'); }));
  assert.equal(await w.run(async () => 7), 7);
});
