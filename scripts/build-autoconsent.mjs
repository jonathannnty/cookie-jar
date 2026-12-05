import { build } from 'esbuild';
import { copyFileSync, mkdirSync, existsSync, writeFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'vendor', 'autoconsent');
const rulesOut = path.join(outDir, 'rules');
mkdirSync(rulesOut, { recursive: true });

await build({
  entryPoints: {
    'content.bundle': path.join(root, 'src/autoconsent/content.entry.js'),
    'background-helpers.bundle': path.join(root, 'src/autoconsent/background-helpers.entry.js'),
  },
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'chrome102',
  outdir: outDir,
  legalComments: 'inline',
});

// Rules: resolve via the package's exported subpaths. autoconsent 16+ dropped
// consent-o-matic rules, so the compact ruleset is the only file we ship.
const compactSrc = require.resolve('@duckduckgo/autoconsent/rules/compact-rules.json');
const pkgRulesDir = path.dirname(compactSrc);
copyFileSync(compactSrc, path.join(rulesOut, 'compact-rules.json'));
// Remove rule files left over from older engine versions.
for (const stale of ['consentomatic.json']) {
  rmSync(path.join(rulesOut, stale), { force: true });
}

// License/attribution: rules/ is a direct child of the package root.
const licenseSrc = path.join(pkgRulesDir, '..', 'LICENSE');
if (existsSync(licenseSrc)) {
  copyFileSync(licenseSrc, path.join(outDir, 'LICENSE'));
} else {
  writeFileSync(
    path.join(outDir, 'LICENSE'),
    'This directory contains a bundled build of @duckduckgo/autoconsent,\n' +
    'licensed under the Mozilla Public License 2.0 (MPL-2.0).\n' +
    'See https://github.com/duckduckgo/autoconsent and https://www.mozilla.org/MPL/2.0/\n',
  );
  console.warn('autoconsent LICENSE not found in package; wrote MPL-2.0 attribution stub.');
}

console.log('autoconsent build complete ->', outDir);

// tldts (Public Suffix List) for site identity: one IIFE defining `var tldts`.
const tldtsOut = path.join(root, 'vendor', 'tldts');
mkdirSync(tldtsOut, { recursive: true });
await build({
  entryPoints: { 'tldts.bundle': path.join(root, 'src/tldts/entry.js') },
  bundle: true,
  format: 'iife',
  globalName: 'tldts',
  platform: 'browser',
  target: 'chrome120',
  outdir: tldtsOut,
  legalComments: 'inline',
});
copyFileSync(path.join(root, 'node_modules', 'tldts', 'LICENSE'), path.join(tldtsOut, 'LICENSE'));
console.log('tldts build complete ->', tldtsOut);
