// Lints the vendored consent engine's rules (@duckduckgo/autoconsent) against
// the spec 5.4 hazards, so an engine update that adds one fails here:
//  (a) every disabled rule name still exists;
//  (b) a click with `all: true` on a selector that matches generic elements
//      (clicks every checkbox on the page);
//  (c) detection by Tailwind utility classes alone (matches ordinary layout);
//  (d) a step that hides a page's root or a direct child of it (blanks the page: R4
//      cannot see a display:none hide), whichever way the engine hides: a hide step's
//      selector; an addStyle or setStyle step's selector when its value has a hiding
//      declaration (display: none, visibility: hidden, opacity: 0); and the selectors of a
//      stylesheet rule with one, except a ::before or ::after (it hides no element).
// A rule listed in DISABLED_CMPS never runs, so it is not flagged.
// It also pins the enabled rules, not marked cosmetic, that can hide the banner with no click
// but with an eval on the same path: Cookie Jar counts that as the site's answer (a hide with
// neither is hidOnly, src/autoconsent/acts.js), so an engine update that adds one must be
// looked at: its eval must answer, not only read the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadScripts, ROOT } from './helpers/load.js';

const { CookieJarEngineConfig: C } = loadScripts(['utils/engine-config.js'], { URL }, ['CookieJarEngineConfig']);

const RULES_DIR = path.join(ROOT, 'node_modules/@duckduckgo/autoconsent/rules');
const GENERIC_ATTRIBUTES = new Set(['type', 'role', 'aria-checked', 'checked', 'disabled', 'aria-pressed']);
// (d) What a page's root is: html, body, and the ids apps mount under.
const ROOT_TAGS = new Set(['html', 'body']);
const ROOT_IDS = new Set(['root', '__next', 'app']);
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

// A selector value is a string, or an array path: each later part is searched only inside
// the previous match (its shadow root, frame or element).
const selectorParts = (value) => (typeof value === 'string' ? [value] : Array.isArray(value) ? value.filter((p) => typeof p === 'string') : []);
const attributeNames = (part) => [...part.matchAll(/\[\s*([^\s~|^$*=\]]+)/g)].map((m) => m[1]);
const withoutAttributes = (part) => part.replace(/\[(?:[^\]"']|"[^"]*"|'[^']*')*\]/g, '');

// Predicates

// True when a part of the selector is nothing but a bare tag with generic attributes.
function isGenericClickTarget(selector) {
  return splitAtDepthZero(selector, ',').some((raw) => {
    const part = stripPseudo(raw);
    if (/[\s>+~]/.test(withoutAttributes(part))) return false;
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

// (b) for a click value. An array is judged by its last part, the element that is clicked:
// flagged when that part is generic and no earlier part narrows the search. An earlier part
// narrows it when (b)'s test calls it specific, or it is an xpath/ selector. A custom
// element host does not: it can be the site's own app root (app-root).
function clicksGenericElements(value) {
  const parts = selectorParts(value);
  if (!parts.length) return false;
  const earlier = parts.slice(0, -1);
  return isGenericClickTarget(parts.at(-1)) && earlier.every((part) => !part.startsWith('xpath/') && isGenericClickTarget(part));
}

// (c) for an exists value: an array is flagged only when every part is utility-only.
function detectsByUtilityClasses(value) {
  const parts = selectorParts(value);
  return parts.length > 0 && parts.every(isUtilityOnly);
}

// One selector (no top-level comma) as its compound parts, each with the combinator before
// it: ' ' (descendant), '>', '+' or '~', and null for the first. Nothing inside (), [] or
// quotes is split.
function compoundsOf(selector) {
  const parts = [];
  let depth = 0;
  let quote = null;
  let current = '';
  let combinator = null;
  const end = () => {
    if (current) parts.push({ compound: current, combinator: parts.length ? combinator || ' ' : null });
    current = '';
  };
  for (let i = 0; i < selector.length; i++) {
    const ch = selector[i];
    if (quote) {
      if (ch === '\\') { current += ch + (selector[++i] ?? ''); continue; }
      if (ch === quote) quote = null;
    } else if (ch === '\\') { current += ch + (selector[++i] ?? ''); continue; }
    else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (depth === 0 && /[\s>+~]/.test(ch)) {
      if (current) { end(); combinator = null; }
      if (ch.trim()) combinator = ch;
      continue;
    }
    current += ch;
  }
  end();
  return parts;
}

// A compound part's tag (lower case, or null), ids, and whether it names its element by an
// id prefix ([id^=...], as Sourcepoint's sp_message_container_ ids are matched). What sits
// in a pseudo-class's argument or an attribute's value is not the part's own: :has(#x)
// names something the element holds, not the element.
function tagAndIds(compound) {
  const withAttributes = stripPseudo(compound);
  const own = withoutAttributes(withAttributes);
  const tag = own.match(/^[a-zA-Z][\w-]*/);
  return {
    tag: tag ? tag[0].toLowerCase() : null,
    ids: [...own.matchAll(/#((?:\\.|[\w-])+)/g)].map((m) => m[1]),
    idPrefix: /\[\s*id\s*\^=/i.test(withAttributes),
  };
}

// (d) for one hide selector: true when what it hides (its subject, the last compound part)
// is a page's root, or a direct child of one: html, body, #root, #__next or #app. An id
// outside that set, or an id prefix ([id^=...]), on one of the selector's own parts names
// the element, so it exempts the selector; an id on html or body does not, and neither does
// one inside a pseudo-class. A selector list is flagged when any of its selectors is.
function hidesPageRoot(selector) {
  return splitAtDepthZero(selector, ',').some((one) => {
    const parts = compoundsOf(one).map((part) => ({ ...part, ...tagAndIds(part.compound) }));
    if (!parts.length) return false;
    const isRoot = (part) => ROOT_TAGS.has(part.tag) || part.ids.some((id) => ROOT_IDS.has(id));
    const named = parts.some((part) => !ROOT_TAGS.has(part.tag) && (part.idPrefix || part.ids.some((id) => !ROOT_IDS.has(id))));
    if (named) return false;
    const subject = parts.at(-1);
    return isRoot(subject) || (subject.combinator === '>' && isRoot(parts.at(-2)));
  });
}

// (d) for a hide value. The engine writes it into one CSS rule as it is, so a list of
// selectors hides each of them.
const hidesRoot = (value) => selectorParts(value).some(hidesPageRoot);

// A hiding declaration in a style value or a stylesheet rule: display: none,
// visibility: hidden or opacity: 0, with or without !important.
const HIDING_DECLARATION = /(?:^|[;{\s])(?:display\s*:\s*none|visibility\s*:\s*hidden|opacity\s*:\s*0(?:\.0*)?)\s*(?:!\s*important\s*)?(?=;|}|$)/i;
const hidingStyle = (css) => typeof css === 'string' && HIDING_DECLARATION.test(css);

// A stylesheet value as its rules: each rule's selector list and its declarations. The
// engine's stylesheets hold plain rules, with no at-rules.
function stylesheetRules(css) {
  const rules = [];
  let quote = null;
  let depth = 0;
  let start = 0;
  let selector = null;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = null;
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (depth === 0 && ch === '{' && selector === null) { selector = css.slice(start, i).trim(); start = i + 1; }
    else if (depth === 0 && ch === '}' && selector !== null) { rules.push({ selector, declarations: css.slice(start, i) }); selector = null; start = i + 1; }
  }
  return rules;
}

// A ::before or ::after (or its one-colon form) draws content of its own: hiding it hides
// no element.
const hidesOnlyGeneratedContent = (selector) => /::?(?:before|after)(?![\w-])/i.test(withoutAttributes(selector));

// (d) for a step that hides by style: an addStyle or setStyle value with a hiding
// declaration hides what the step's selector matches, and a stylesheet rule with one hides
// what each of its selectors matches.
function stylesHideRoot(step) {
  if ((hidingStyle(step.addStyle) || hidingStyle(step.setStyle)) && hidesRoot(step.selector)) return true;
  if (typeof step.stylesheet !== 'string') return false;
  return stylesheetRules(step.stylesheet).some((rule) => hidingStyle(rule.declarations)
    && splitAtDepthZero(rule.selector, ',').some((one) => !hidesOnlyGeneratedContent(one) && hidesPageRoot(one)));
}

// Whether an optOut step hides something: a hide step, or a style step or stylesheet with a
// hiding declaration. And whether it clicks.
const hidesSomething = (step) => step.hide !== undefined
  || hidingStyle(step.addStyle) || hidingStyle(step.setStyle) || hidingStyle(step.stylesheet);
const clicks = (step) => step.click !== undefined || step.waitForThenClick !== undefined;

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

// Rules are read from the JSON sources in node_modules. The engine ships deduplicated rules
// under the name <first>_+N, so a flagged deduplicated rule makes the lint fail, never
// pass, and it must then be disabled by its shipped name.
function readRules() {
  return ['autoconsent', 'generated'].flatMap((dir) => fs.readdirSync(path.join(RULES_DIR, dir))
    .filter((file) => file.endsWith('.json'))
    .map((file) => JSON.parse(fs.readFileSync(path.join(RULES_DIR, dir, file), 'utf8'))));
}

// Names of the rules that break (b), (c) or (d), minus the disabled ones.
function flaggedRules(disabled, rules = readRules()) {
  const flagged = new Set();
  for (const rule of rules) {
    if (disabled.includes(rule.name)) continue;
    walk(rule.optOut, (step) => {
      if (step.all !== true) return;
      for (const key of ['click', 'waitForThenClick']) {
        if (clicksGenericElements(step[key])) flagged.add(rule.name);
      }
    });
    // A step that hides, wherever the rule has one.
    walk(rule, (step) => {
      if (hidesRoot(step.hide) || stylesHideRoot(step)) flagged.add(rule.name);
    });
    if (rule.runContext?.urlPattern) continue;
    walk(rule.detectCmp, (step) => {
      if (detectsByUtilityClasses(step.exists)) flagged.add(rule.name);
    });
  }
  return [...flagged].sort();
}

// The ways steps can run, each as {hides, clicked, evals}: one for each branch of an if, each
// alternative of an any, and an optional step that did nothing.
function waysOf(steps = []) {
  let ways = [{ hides: false, clicked: false, evals: false }];
  for (const step of steps) {
    let next;
    if (step.if) next = [...waysOf(step.then), ...waysOf(step.else)];
    else if (step.any) next = step.any.flatMap((one) => waysOf([one]));
    else next = [{ hides: hidesSomething(step), clicked: clicks(step), evals: step.eval !== undefined }];
    if (step.optional) next.push({ hides: false, clicked: false, evals: false });
    const joined = ways.flatMap((a) => next.map((b) => ({ hides: a.hides || b.hides, clicked: a.clicked || b.clicked, evals: a.evals || b.evals })));
    ways = [...new Map(joined.map((way) => [JSON.stringify(way), way])).values()];
  }
  return ways;
}

// Names of the enabled rules, not marked cosmetic, whose optOut can run a way that test accepts.
const rulesWithAWay = (disabled, test) => readRules()
  .filter((rule) => !disabled.includes(rule.name) && rule.cosmetic !== true && waysOf(rule.optOut).some(test))
  .map((rule) => rule.name).sort();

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

test('pseudo-class-only parts are generic click targets', () => {
  for (const selector of [':checked', ':is(input, button):checked', ':not([disabled]):checked', '*:checked', 'input:checked']) {
    assert.equal(isGenericClickTarget(selector), true, selector);
  }
});

test('array click selectors are judged by what they click', () => {
  assert.equal(clicksGenericElements(['cmm-cookie-banner', 'input[type=checkbox]']), true);
  assert.equal(clicksGenericElements(['app-root', 'input[type=checkbox]']), true);
  assert.equal(clicksGenericElements(['cmm-cookie-banner', 'input[data-test=x]']), false);
  assert.equal(clicksGenericElements(['#cmp', 'input[type=checkbox]']), false);
  assert.equal(clicksGenericElements(["xpath///div[@id='x']", 'input[type=checkbox]']), false);
  assert.equal(clicksGenericElements(['input[type=checkbox]']), true);
  assert.equal(clicksGenericElements('input[type=checkbox]'), true);
});

test('array exists selectors are flagged only when every part is utility-only', () => {
  assert.equal(detectsByUtilityClasses(['div.fixed.flex', 'div.p-4']), true);
  assert.equal(detectsByUtilityClasses(['div.fixed.flex', '#x']), false);
  assert.equal(detectsByUtilityClasses(['my-host', 'div.fixed']), false);
});

test('every disabled rule name exists in the engine', () => {
  const compact = JSON.parse(fs.readFileSync(path.join(RULES_DIR, 'compact-rules.json'), 'utf8'));
  const names = new Set(compact.r.map((x) => (typeof x[1] === 'number' ? compact.s[x[1]] : x[1])));
  for (const name of C.DISABLED_CMPS) assert.ok(names.has(name), `${name} is not a rule in the engine`);
});

test("no enabled rule clicks generic elements, detects by utility classes or hides a page's root", () => {
  assert.deepEqual(flaggedRules(C.DISABLED_CMPS), []);
});

test('hidesPageRoot: #__next > div[class*="styles_container__"] and body > div.cookie are flagged; body > #cmp-banner and #onetrust-consent-sdk are not', () => {
  const flagged = [
    '#__next > div[class*="styles_container__"]', 'body > div.cookie',
    '#__next > div[class*="styles_container__"]:has(a[href="/pages/privacy_policy"])',
    // The roots themselves, however they are written.
    'html', 'body', '#root', '#__next', '#app', 'body.cookies-open', 'div#app', 'html[lang^="ja"] body', 'BODY', '.wrap #root',
    // Direct children of each root.
    'html > *', 'body>div', '#root > .overlay', '#app > section:first-child', 'html.js body > div[class*="consent"]',
    // An id inside a pseudo-class names what the hidden element holds, not the element.
    '#__next > div:has(#cookie-banner)', 'body > div:not(#main)', 'body > :is(#a, .b)', 'body:has(#cookie-banner)',
    // An id cannot make html or body anything else.
    'body#home', 'html#top > body', 'html#top > body > div',
    // Any selector of a list.
    '.x, body > div', 'body > div, #cmp', '#cmp, .y, #app',
  ];
  const fine = [
    'body > #cmp-banner', '#onetrust-consent-sdk', '#__next > #cookie-banner', 'body > div#cmp.shown',
    // An id of its own on another part of the selector.
    'html[lang^="ja"] #gdpr:has(> button:only-of-type)', 'body.page-ipublic #div-cookies', '#cmp-wrapper > body > div',
    // A descendant of a root, not a direct child; a sibling; a child of a child.
    '#__next div:has(> div > p)', '#__next section[class*="_consentHolder"]', 'body div.cookie', 'body > div > div.cookie', 'body + div', '#root ~ .x',
    // Names that only look like roots.
    '.body', '#rootbeer', '#app-banner', 'tbody', 'body-content > div', '[data-x="body > div"]', 'div[class="a, body"]',
    '.x, #y', '',
  ];
  for (const selector of flagged) assert.equal(hidesPageRoot(selector), true, selector);
  for (const selector of fine) assert.equal(hidesPageRoot(selector), false, selector);
});

// A rule with one optOut step, as the engine's rule sources write it.
const ruleWith = (name, step) => ({ name, detectCmp: [{ exists: '#cmp' }], optOut: [step] });

test('(d) reads every way the engine hides: hide, addStyle, setStyle and stylesheet', () => {
  const flagged = [
    ruleWith('hide', { hide: 'body > div' }),
    ruleWith('add-style', { addStyle: 'display: none !important', selector: 'body > div' }),
    ruleWith('add-style-path', { addStyle: 'opacity: 0', selector: ['#__next'] }),
    ruleWith('set-style', { setStyle: 'visibility:hidden', selector: '#app > section' }),
    ruleWith('sheet', { stylesheet: 'body > div { display: none; }' }),
    ruleWith('sheet-second-rule', { stylesheet: '.x { top: 0 } #root > .overlay { opacity: 0 !important; }' }),
    ruleWith('sheet-list', { stylesheet: '#cmp, html > * { visibility: hidden }' }),
    ruleWith('nested', { if: { exists: '#cmp' }, then: [{ stylesheet: 'body { display: none }' }] }),
  ];
  const fine = [
    ruleWith('add-style-named', { addStyle: 'display: none', selector: 'body > #cmp-banner' }),
    ruleWith('add-style-not-hiding', { addStyle: 'overflow: auto !important', selector: 'body' }),
    ruleWith('set-style-empty', { setStyle: '', selector: 'body' }),
    ruleWith('sheet-not-hiding', { stylesheet: 'html.sp-message-open body { position: relative !important; overflow: auto !important; }' }),
    ruleWith('sheet-hides-other-rule', { stylesheet: 'body { overflow: auto } #cmp { display: none }' }),
    // A ::before or ::after draws content of its own: hiding it hides no element.
    ruleWith('sheet-before', { stylesheet: 'body.gdpr-active { overflow: auto !important; } body.gdpr-active::before { display: none !important; }' }),
    ruleWith('sheet-after', { stylesheet: 'body > div:after { display: none }' }),
    // An id that starts with a known prefix names the element.
    ruleWith('sheet-id-prefix', { stylesheet: "body > div[id^='sp_message_container_'] { visibility: hidden !important; z-index: -1 !important; }" }),
  ];
  assert.deepEqual(flaggedRules([], [...flagged, ...fine]), flagged.map((rule) => rule.name).sort());
  // A brace inside an attribute value or a pseudo-class's argument ends no rule.
  assert.deepEqual(stylesheetRules('a[x="}"] { top: 0 } b:has([y="{"]) { display: none }').map((rule) => rule.selector), ['a[x="}"]', 'b:has([y="{"])']);
});

test('a hide step is read whether its selector is a string or a list of them', () => {
  assert.equal(hidesRoot('body > div'), true);
  assert.equal(hidesRoot(['#cmp', 'body > div']), true);
  assert.equal(hidesRoot(['#polaris-css-lockdown-container', '.polaris-consent-widget']), false);
  assert.equal(hidesRoot(undefined), false);
});

test('a hiding declaration is display: none, visibility: hidden or opacity: 0', () => {
  for (const css of ['display: none', 'display:none!important', 'visibility: hidden !important;', 'opacity: 0', 'top: 0; opacity:0.0; left: 0',
    'x { display: none }', 'a{visibility:hidden}', 'DISPLAY: NONE']) {
    assert.equal(hidingStyle(css), true, css);
  }
  for (const css of ['display: block', 'opacity: 0.5', 'opacity: 0.05', 'visibility: visible', 'z-index: 0', 'overflow: hidden', 'display: none-ish', '', undefined]) {
    assert.equal(hidingStyle(css), false, String(css));
  }
});

// A hide with no click counts as the site's answer only when an eval answered. All four here
// do: cookie-law-info and islamqa.org call CLI.disableAllCookies and CLI.reject_close, Cookie
// Information Banner calls CookieInformation.declineAllCategories, and Tealium calls
// utag.gdpr.setConsentValue(false).
test('the enabled rules that can hide with an eval and no click are exactly the known four on 18.14.0', () => {
  assert.deepEqual(rulesWithAWay(C.DISABLED_CMPS, (way) => way.hides && way.evals && !way.clicked),
    ['Cookie Information Banner', 'Tealium', 'cookie-law-info', 'islamqa.org']);
});

test('the lint sees a hide on a branch, and a stylesheet hide', () => {
  const hideOnly = rulesWithAWay([], (way) => way.hides && !way.clicked && !way.evals);
  for (const name of ['osano', 'cookieyes', 'webflow', 'paypal-us', 'sourcepoint-top']) assert.ok(hideOnly.includes(name), name);
});

test('with nothing disabled the lint flags exactly the known four on 18.14.0', () => {
  // the known three plus the rule hiding '#__next > div[class*="styles_container__"]:has(a[href="/pages/privacy_policy"])' (rosbalt.ru)
  assert.deepEqual(flaggedRules([]), ['automattic-cmp-optout', 'aws.amazon.com', 'no-transit-consent', 'rosbalt.ru']);
});
