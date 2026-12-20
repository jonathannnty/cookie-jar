// The allow-list of files the extension ships: what `npm run package` zips and
// what the scenario tests load. Only these files reach the Chrome Web Store.
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const REPO_ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Exactly the runtime files/dirs the manifest references.
export const FILES = ['manifest.json', 'background.js', 'content.js'];
export const DIRS = ['popup', 'options', 'fullpage', 'utils', 'worker', 'styles', 'vendor/autoconsent', 'vendor/tldts', 'figma/svg'];
// Icon assets the UI uses — manifest PNGs plus the cookie-*.svg thumbnails
// referenced by popup/options. Excludes any dev-only HTML in icons/.
const ICON_EXTS = new Set(['.png', '.svg']);

// The exact set of files that ship, as root-relative posix paths.
export function listShipped(root = REPO_ROOT) {
  const shipped = new Set();
  const rel = (abs) => path.relative(root, abs).split(path.sep).join('/');
  const walk = (abs) => {
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      const child = path.join(abs, entry.name);
      if (entry.isDirectory()) walk(child);
      else shipped.add(rel(child));
    }
  };
  for (const f of FILES) shipped.add(f);
  for (const d of DIRS) walk(path.join(root, d));
  const iconFiles = readdirSync(path.join(root, 'icons'))
    .filter((n) => ICON_EXTS.has(path.extname(n).toLowerCase()));
  for (const n of iconFiles) shipped.add(`icons/${n}`);
  return [...shipped];
}
