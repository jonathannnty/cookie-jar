// The packaging guard (story M6): every file the extension loads must be in the shipped
// list and exist under root, or the uploaded zip is a broken extension and only the
// packaging step can say so. It reads files under root and writes nothing.
//   - every file manifest.json names (worker, content scripts and their CSS, icons, popup,
//     options page);
//   - every file background.js loads with importScripts;
//   - every <script src>, <link href> and CSS url() of each shipped HTML or CSS page.
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

// Remote, inline-data, anchors and SVG filter refs such as url('#hd') name no shipped file.
const NOT_A_FILE = /^(https?:|data:|mailto:|tel:|#)/i;
const REF = /(?:src|href)\s*=\s*["']([^"']+)["']|url\(\s*['"]?([^'")]+?)['"]?\s*\)/gi;
const IMPORT_SCRIPTS = /importScripts\(\s*(['"])([^'"]+)\1\s*\)/g;

// Every string under a manifest key that names a file: icons maps, the page keys, lists of files.
function manifestFiles(manifest) {
  const files = [];
  const add = (value) => { if (typeof value === 'string' && value) files.push(value); };
  const addAll = (values) => { for (const v of Array.isArray(values) ? values : []) add(v); };
  add(manifest.background?.service_worker);
  for (const script of manifest.content_scripts || []) {
    addAll(script.js);
    addAll(script.css);
  }
  for (const icons of [manifest.icons, manifest.action?.default_icon]) {
    for (const file of Object.values(icons || {})) add(file);
  }
  add(manifest.action?.default_popup);
  add(manifest.options_page);
  add(manifest.options_ui?.page);
  return files;
}

// `shipped`: the array listShipped(root) returns. `missing`: lines naming the referrer and the
// file, for each file that is not in it or not under root.
export function checkPackage(shipped, root) {
  const inList = new Set(shipped);
  const missing = [];
  const need = (from, file, written = file) => {
    if (!inList.has(file) || !existsSync(path.join(root, file))) {
      missing.push(written === file ? `${from}  ->  ${file}` : `${from}  ->  ${written}  (resolves to ${file})`);
    }
  };
  const needFrom = (page, raw) => {
    const ref = raw.trim();
    if (!ref || NOT_A_FILE.test(ref)) return;
    need(page, path.posix.normalize(path.posix.join(path.posix.dirname(page), ref.split(/[?#]/)[0])), ref);
  };
  const read = (file) => readFileSync(path.join(root, file), 'utf8');

  for (const file of manifestFiles(JSON.parse(read('manifest.json')))) need('manifest.json', file);

  for (const match of read('background.js').matchAll(IMPORT_SCRIPTS)) {
    need('background.js', path.posix.normalize(match[2]), match[2]);
  }

  for (const page of inList) {
    if (!/\.(html|css)$/i.test(page) || !existsSync(path.join(root, page))) continue;
    for (const match of read(page).matchAll(REF)) needFrom(page, match[1] ?? match[2] ?? '');
  }
  return { missing: [...new Set(missing)] };
}
