// Loads the extension's classic scripts into a vm context, as the service
// worker and tests see them (top-level const is not a context property, so
// values are read back by evaluating names in the context).
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EXTENSION_ORIGIN = 'chrome-extension://cookiejar-test/';

const repoPath = (p) => path.join(ROOT, String(p).replace(/^\.?\//, ''));

function runScript(ctx, repoRelative) {
  const file = repoPath(repoRelative);
  vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
}

export function loadScripts(paths, globals = {}, names = []) {
  const ctx = vm.createContext({ ...globals });
  for (const p of paths) runScript(ctx, p);
  return Object.fromEntries(names.map((name) => [name, vm.runInContext(name, ctx)]));
}

function fakeFetch(url) {
  const u = String(url);
  const file = u.startsWith(EXTENSION_ORIGIN) ? repoPath(u.slice(EXTENSION_ORIGIN.length)) : null;
  if (!file || !fs.existsSync(file)) {
    return Promise.resolve({ ok: false, status: 404, json: async () => { throw new Error('404'); }, text: async () => '' });
  }
  const body = fs.readFileSync(file, 'utf8');
  return Promise.resolve({ ok: true, status: 200, json: async () => JSON.parse(body), text: async () => body });
}

export function loadBackground({ chrome, clock }) {
  const ctx = vm.createContext({
    chrome,
    console,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    structuredClone,
    queueMicrotask,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    fetch: fakeFetch,
  });
  ctx.self = ctx;
  ctx.globalThis = ctx;
  ctx.importScripts = (...paths) => paths.forEach((p) => runScript(ctx, p));
  runScript(ctx, 'background.js');
  return { ctx, get: (expr) => vm.runInContext(expr, ctx) };
}
