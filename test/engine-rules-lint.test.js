// Lints the vendored consent engine's rules (@duckduckgo/autoconsent) against
// the spec 5.4 hazards, so an engine update that adds one fails here:
//  (a) every disabled rule name still exists;
//  (b) a click with `all: true` on a selector that matches generic elements
//      (clicks every checkbox on the page);
//  (c) detection by Tailwind utility classes alone (matches ordinary layout).
// A rule listed in DISABLED_CMPS never runs, so it is not flagged.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadScripts, ROOT } from './helpers/load.js';

const { CookieJarEngineConfig: C } = loadScripts(['utils/engine-config.js'], { URL }, ['CookieJarEngineConfig']);

const RULES_DIR = path.join(ROOT, 'node_modules/@duckduckgo/autoconsent/rules');
const GENERIC_ATTRIBUTES = new Set(['type', 'role', 'aria-checked', 'checked', 'disabled', 'aria-pressed']);
const UTILITY_CLASS = /^(fixed|absolute|relative|sticky|static|inset(-.*)?|(top|bottom|left|right)-.*|z-.*|flex(-.*)?|grid(-.*)?|block|hidden|p[xytrbl]?-.*|m[xytrbl]?-.*|w-.*|h-.*|bg-.*|text-.*|font-.*|shadow(-.*)?|rounded(-.*)?|border(-.*)?|items-.*|justify-.*|gap-.*|space-[xy]-.*|max-w-.*|min-h-.*|overflow-.*|opacity-.*|transition(-.*)?|duration-.*|container)$/;

// Selector helpers

// Splits at separator where it is not inside (), [] or quotes.
function splitAtDepthZero(selector, separator) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let current = '';
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (quote) {
      if (ch === '\\') { current += ch + (selector[++i] ?? ''); continue; }
      if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (ch === separator && depth === 0) { parts.push(current); current = ''; continue; }
    current += ch;
  }
  parts.push(current);
  return parts.map((part) => part.trim()).filter(Boolean);
}

// Removes every pseudo-class and pseudo-element (with its parenthesised argument,
// so :not(), :is(), :where(), :has() go too) outside attribute brackets.
function stripPseudo(part) {
  let out = '';
  for (let i = 0; i < part.length; i++) {
    const ch = part[i];
    if (ch === '\\') {
      out += ch + (part[++i] ?? '');
    } else if (ch === '[') {
      let quote = null;
      for (; i < part.length; i++) {
        const c = part[i];
        out += c;
        if (quote) { if (c === quote) quote = null; } else if (c === '"' || c === "'") quote = c;
        else if (c === ']') break;
      }
    } else if (ch === ':') {
      while (part[i + 1] === ':') i++;
      while (/[\w-]/.test(part[i + 1] ?? '')) i++;
      if (part[i + 1] === '(') {
        let depth = 0;
        let quote = null;
        for (i++; i < part.length; i++) {
          const c = part[i];
          if (quote) { if (c === quote) quote = null; } else if (c === '"' || c === "'") quote = c;
          else if (c === '(') depth++;
          else if (c === ')' && --depth === 0) break;
        }
      }
    } else out += ch;
  }
  return out;
}

// The selectors a step value can match anywhere on the page. An array selector is a path:
// each later part is searched only inside the previous match (its shadow root, frame or
// element), so only the first part is page-wide. That part is judged, unless it is
// specific: a custom element (tag with a hyphen, in every part of a comma list) or XPath.
function pageWideSelectors(value) {
  if (typeof value === 'string') return [value];
  if (!Array.isArray(value) || typeof value[0] !== 'string') return [];
  const first = value[0];
  const customElements = splitAtDepthZero(first, ',').every((part) => /^[a-z][a-z0-9]*(-[a-z0-9]+)+/i.test(part));
  return first.startsWith('xpath/') || customElements ? [] : [first];
}
const attributeNames = (part) => [...part.matchAll(/\[\s*([^\s~|^$*=\]]+)/g)].map((m) => m[1]);
const withoutAttributes = (part) => part.replace(/\[(?:[^\]"']|"[^"]*"|'[^']*')*\]/g, '');

// Predicates

// True when a part of the selector is nothing but a bare tag with generic attributes.
function isGenericClickTarget(selector) {
  return splitAtDepthZero(selector, ',').some((raw) => {
    const part = stripPseudo(raw);
    if (!part || /[\s>+~]/.test(withoutAttributes(part))) return false;
    if (/[#.]/.test(withoutAttributes(part))) return false;
    return attributeNames(part).every((name) => GENERIC_ATTRIBUTES.has(name));
  });
}

// True when every part of the selector is an optional tag plus Tailwind-style utility classes.
function isUtilityOnly(selector) {
  const parts = splitAtDepthZero(selector, ',');
  return parts.length > 0 && parts.every((raw) => {
    const part = stripPseudo(raw);
    const m = part.match(/^(?:div|section|aside|footer|span)?((?:\.(?:\\.|[^\s.#[>+~,\\])+)+)$/);
    if (!m) return false;
    const classes = [...m[1].matchAll(/\.((?:\\.|[^\s.#[>+~,\\])+)/g)].map((c) => c[1]);
    return classes.every((cls) => UTILITY_CLASS.test(cls.replace(/\\/g, '').split(':').pop()));
  });
}

// Step walker: calls visit(node) for every object under steps, whatever it is nested in
// (then, else, any, steps, if).
function walk(steps, visit) {
  if (Array.isArray(steps)) steps.forEach((s) => walk(s, visit));
  else if (steps && typeof steps === 'object') {
    visit(steps);
    Object.values(steps).forEach((v) => walk(v, visit));
  }
}

// The lint

function readRules() {
  return ['autoconsent', 'generated'].flatMap((dir) => fs.readdirSync(path.join(RULES_DIR, dir))
    .filter((file) => file.endsWith('.json'))
    .map((file) => JSON.parse(fs.readFileSync(path.join(RULES_DIR, dir, file), 'utf8'))));
}

// Names of the rules that break (b) or (c), minus the disabled ones.
function flaggedRules(disabled) {
  const flagged = new Set();
  for (const rule of readRules()) {
    if (disabled.includes(rule.name)) continue;
    walk(rule.optOut, (step) => {
      if (step.all !== true) return;
      for (const key of ['click', 'waitForThenClick']) {
        if (pageWideSelectors(step[key]).some(isGenericClickTarget)) flagged.add(rule.name);
      }
    });
    if (rule.runContext?.urlPattern) continue;
    walk(rule.detectCmp, (step) => {
      if (pageWideSelectors(step.exists).some(isUtilityOnly)) flagged.add(rule.name);
    });
  }
  return [...flagged].sort();
}

test('selector helpers split and strip as the lint relies on', () => {
  assert.deepEqual(splitAtDepthZero('a, b:not(c, d), e[x="1,2"]', ','), ['a', 'b:not(c, d)', 'e[x="1,2"]']);
  assert.equal(stripPseudo('input[type=checkbox][checked]:not([disabled]):first-child'), 'input[type=checkbox][checked]');
  assert.equal(stripPseudo('div.a:has(> .b:not(.c)).d'), 'div.a.d');
  assert.equal(isGenericClickTarget('input[type=checkbox][checked]:not([disabled])'), true);
  assert.equal(isGenericClickTarget('#banner input[type=checkbox]'), false);
  assert.equal(isGenericClickTarget('input.opt[type=checkbox]'), false);
  assert.equal(isGenericClickTarget('.x, input[aria-checked=true]'), true);
  assert.equal(isGenericClickTarget('input[name=x]'), false);
  assert.equal(isUtilityOnly('div.fixed.rounded-2xl.bg-background-secondary:has(> div.flex)'), true);
  assert.equal(isUtilityOnly('div.md\\:flex.p-4'), true);
  assert.equal(isUtilityOnly('div.fixed.cookie-banner'), false);
  assert.equal(isUtilityOnly('.fixed, #banner'), false);
  assert.equal(isUtilityOnly('.fixed .flex'), false);
  assert.equal(isUtilityOnly('div[class*="fixed"]'), false);
  assert.equal(isUtilityOnly('div'), false);
});

test('array selectors are judged by their first part', () => {
  const flagged = (selector) => pageWideSelectors(selector).some(isGenericClickTarget);
  assert.equal(flagged(['cmm-cookie-banner', 'input[type=checkbox]']), false);
  assert.equal(flagged(['wookie-consent, cookie-consent', 'input']), false);
  assert.equal(flagged(['input[type=checkbox]', 'x']), true);
  assert.equal(flagged(['div', 'input']), true);
  assert.equal(flagged(["xpath///div[@id='x']", 'input']), false);
  assert.equal(flagged(['input[type=checkbox]']), true);
});

test('every disabled rule name exists in the engine', () => {
  const compact = JSON.parse(fs.readFileSync(path.join(RULES_DIR, 'compact-rules.json'), 'utf8'));
  const names = new Set(compact.r.map((x) => (typeof x[1] === 'number' ? compact.s[x[1]] : x[1])));
  for (const name of C.DISABLED_CMPS) assert.ok(names.has(name), `${name} is not a rule in the engine`);
});

test('no enabled rule clicks generic elements or detects by utility classes', () => {
  assert.deepEqual(flaggedRules(C.DISABLED_CMPS), []);
});

test('with nothing disabled the lint flags exactly the known three on 18.14.0', () => {
  assert.deepEqual(flaggedRules([]), ['automattic-cmp-optout', 'aws.amazon.com', 'no-transit-consent']);
});
