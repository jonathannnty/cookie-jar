// Produces an upload-ready Chrome Web Store zip containing ONLY the files the
// extension loads at runtime — no dev tooling, tests, docs, or node_modules.
// Run: npm run package  ->  dist/cookie-jar-v<version>.zip   (--out <dir> to write elsewhere)
import { createWriteStream, mkdirSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import archiver from 'archiver';
import { FILES, DIRS, listShipped } from './ship-list.mjs';
import { checkPackage } from './package-guard.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const { version } = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8'));

// The vendored engine must be built before packaging.
if (!existsSync(path.join(root, 'vendor/autoconsent/content.bundle.js'))) {
  console.error('Missing vendor/autoconsent/content.bundle.js — run `npm run build` first.');
  process.exit(1);
}

// Arguments: only --out <dir> (or --out=<dir>), which writes the zip there instead of dist/.
// Anything else is refused before anything is touched, so a mistyped --out cannot put a zip
// in dist/.
const USAGE = 'Usage: node scripts/package.mjs [--out <dir>]';
let outOption = null;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--out' && args[i + 1]) outOption = args[++i];
  else if (args[i].startsWith('--out=') && args[i].length > 6) outOption = args[i].slice(6);
  else {
    console.error(`Unknown or incomplete argument: ${args[i]}\n${USAGE}`);
    process.exit(1);
  }
}
const outDir = outOption === null ? path.join(root, 'dist') : path.resolve(outOption);
const outFile = path.join(outDir, `cookie-jar-v${version}.zip`);

// --- The exact set of files that will ship (root-relative, posix): scripts/ship-list.mjs. ---
const shipped = new Set(listShipped(root));
const iconFiles = [...shipped].filter((p) => p.startsWith('icons/'));

// --- Guard: every file the manifest, background.js and the shipped pages name is in the
// build, or the published extension is broken (scripts/package-guard.mjs). ---
const { missing } = checkPackage([...shipped], root);
if (missing.length) {
  console.error('Refusing to package: files the extension loads are not in the build:');
  for (const line of missing) console.error(`  ${line}`);
  process.exit(1);
}

mkdirSync(outDir, { recursive: true });
rmSync(outFile, { force: true });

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
