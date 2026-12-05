// Produces an upload-ready Chrome Web Store zip containing ONLY the files the
// extension loads at runtime — no dev tooling, tests, docs, or node_modules.
// Run: npm run package  ->  dist/cookie-jar-v<version>.zip
import { createWriteStream, mkdirSync, readFileSync, rmSync, existsSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import archiver from 'archiver';
import { FILES, DIRS, listShipped } from './ship-list.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8'));

// The vendored engine must be built before packaging.
if (!existsSync(path.join(root, 'vendor/autoconsent/content.bundle.js'))) {
  console.error('Missing vendor/autoconsent/content.bundle.js — run `npm run build` first.');
  process.exit(1);
}

const outDir = path.join(root, 'dist');
mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, `cookie-jar-v${version}.zip`);
rmSync(outFile, { force: true });

// --- The exact set of files that will ship (root-relative, posix): scripts/ship-list.mjs. ---
const shipped = new Set(listShipped(root));
const iconFiles = [...shipped].filter((p) => p.startsWith('icons/'));

// --- Regression guard: every asset referenced by a shipped HTML/CSS page must
// itself be shipped, or the published build renders broken (404) images. ---
const refRe = /(?:src|href)\s*=\s*["']([^"']+)["']|url\(\s*['"]?([^'")]+?)['"]?\s*\)/gi;
const missing = [];
for (const p of shipped) {
  if (!/\.(html|css)$/i.test(p)) continue;
  const text = readFileSync(path.join(root, p), 'utf8');
  const baseDir = path.posix.dirname(p);
  for (const m of text.matchAll(refRe)) {
    const raw = (m[1] ?? m[2] ?? '').trim();
    // Skip remote, inline-data, anchors, and SVG filter refs like url('#hd').
    if (!raw || /^(https?:|data:|mailto:|tel:|#)/i.test(raw)) continue;
    const resolved = path.posix.normalize(path.posix.join(baseDir, raw.split(/[?#]/)[0]));
    if (!shipped.has(resolved)) missing.push(`${p}  ->  ${raw}  (resolves to ${resolved})`);
  }
}
if (missing.length) {
  console.error('Refusing to package: referenced assets are not in the build:');
  for (const line of [...new Set(missing)]) console.error(`  ${line}`);
  process.exit(1);
}

// --- Build the zip. ---
const output = createWriteStream(outFile);
const archive = archiver('zip', { zlib: { level: 9 } });
const closed = new Promise((resolve, reject) => {
  output.on('close', resolve);
  archive.on('error', reject);
  archive.on('warning', (err) => { if (err.code !== 'ENOENT') reject(err); });
});
archive.pipe(output);

for (const f of FILES) archive.file(path.join(root, f), { name: f });
for (const d of DIRS) archive.directory(path.join(root, d), d);
for (const p of iconFiles) archive.file(path.join(root, p), { name: p });

await archive.finalize();
await closed;
console.log(
  `Packaged cookie-jar v${version} -> ${path.relative(root, outFile)} ` +
  `(${(archive.pointer() / 1048576).toFixed(2)} MB, ${shipped.size} files, ` +
  `${[...shipped].filter((p) => /\.(html|css)$/i.test(p)).length} pages verified)`,
);
