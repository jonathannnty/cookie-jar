// The full page's scripts (spec anti-goals 2.4, 2.5): no browser pop-up, no thousands
// separators, no markup from strings in the section scripts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers/load.js';
const files = (dir) => fs.readdirSync(path.join(ROOT, dir)).filter((f) => f.endsWith('.js')).map((f) => `${dir}/${f}`);
const pages = [...files('fullpage'), 'utils/stats-view.js', 'utils/sites-model.js', 'utils/kinds.js', 'utils/route.js'].filter((f) => fs.existsSync(path.join(ROOT, f)));
test('no confirm(), alert(), toLocaleString() or Intl.NumberFormat in the full page', () => {
  for (const file of pages) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const banned of [/\bconfirm\s*\(/, /\balert\s*\(/, /\.toLocaleString\s*\(/, /Intl\.NumberFormat/]) assert.doesNotMatch(text, banned, file);
  }
});
test('no innerHTML in the section scripts', () => {
  for (const file of pages.filter((f) => f !== 'fullpage/fullpage.js')) assert.doesNotMatch(fs.readFileSync(path.join(ROOT, file), 'utf8'), /\.innerHTML\b/, file);
});
