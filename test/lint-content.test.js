// content.js, and utils/page-check.js, utils/login-signals.js and utils/live-detect.js
// before it, run in every page, so they may only read the page: they never write to the DOM
// (the page rule), and each is one IIFE, so a second injection into the same frame declares
// nothing at top level.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers/load.js';

// Scripts that run in pages.
const PAGE_SCRIPTS = ['utils/page-check.js', 'utils/login-signals.js', 'utils/live-detect.js', 'content.js'];

// DOM writes. Matched against the whole file, comments included.
const DOM_WRITES = [
  /\.style\s*(\.[A-Za-z-]+)?\s*=(?!=)/, /\.style\.(setProperty|removeProperty)\s*\(/,
  /\.(setAttribute|removeAttribute|toggleAttribute|appendChild|insertBefore|replaceChild|removeChild|append|prepend|replaceWith|after|before|insertAdjacent\w*)\s*\(/,
  /\.classList\b/, /\.remove\s*\(/, /\b(innerHTML|outerHTML|cssText)\b/, /insertCSS/, /\.textContent\s*=(?!=)/,
  /document\.(write|createElement)\s*\(/,
];

const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');

for (const file of PAGE_SCRIPTS) {
  test(`${file} makes no DOM writes`, () => {
    const text = read(file);
    const hits = [];
    for (const pattern of DOM_WRITES) {
      for (const match of text.matchAll(new RegExp(pattern.source, 'g'))) {
        const line = text.slice(0, match.index).split('\n').length;
        hits.push(`${file}:${line}: ${JSON.stringify(match[0])} matches ${pattern}`);
      }
    }
    assert.deepEqual(hits, []);
  });
}

for (const file of PAGE_SCRIPTS) {
  test(`${file} is one IIFE whose first statement is 'use strict'`, () => {
    const text = read(file);
    const gap = String.raw`(?:\s|//[^\n]*|/\*[\s\S]*?\*/)*`; // whitespace and comments
    const opens = new RegExp(
      String.raw`^﻿?` + gap + String.raw`\(\s*(?:\(\s*\)\s*=>|function\s*\(\s*\))\s*\{` + gap + String.raw`(['"])use strict\1`,
    );
    const closes = new RegExp(String.raw`\}\s*(?:\)\s*\(\s*\)|\(\s*\)\s*\))\s*;?` + gap + '$');
    assert.ok(opens.test(text), "the first statement must be an IIFE whose body starts with 'use strict'");
    assert.ok(closes.test(text), 'the file must end by invoking that IIFE');
  });
}
