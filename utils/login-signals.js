// Cookie Jar's sign-in signals, as content.js sends them from a page (spec 5.6, stories
// B3, B6 and B9): pure helpers that build LOGIN_SUBMIT and AUTH_FORM from field names,
// never from values, and DOM readers that only read (test/lint-content.test.js holds the
// file to that). The readers find fields inside open shadow roots too, read a field's
// value only to tell whether a password field is empty, and stop after visiting 2,000
// elements or reading 500 fields, so a click in a large page costs a bounded walk.
// Injected after utils/page-check.js and before content.js, into the same isolated world;
// one IIFE that sets CookieJarLoginSignals once, so a second injection changes nothing.
(() => {
  'use strict';

  if (globalThis.CookieJarLoginSignals) return;

  // The fields that carry a sign-in response a form posts: a SAML response, a
  // WS-Federation result, an OpenID Connect id token, and an authorization code with its
  // state. code and state count only together.
  const LOGIN_FIELDS = ['SAMLResponse', 'wresult', 'id_token', 'code', 'state'];
  // AUTH_FORM's fields: those, and a SAML request.
  const FORM_FIELDS = ['SAMLResponse', 'SAMLRequest', 'wresult', 'id_token', 'code', 'state'];
  // The autocomplete tokens of a credential field, empty or not: a one-time code, a passkey.
  const CREDENTIAL_TOKENS = new Set(['one-time-code', 'webauthn']);
  // The elements a form posts.
  const FIELDS = new Set(['input', 'textarea', 'select']);
  // How often LOGIN_SUBMIT may go from a frame, each kind on a clock of its own: with the
  // person's activation once a second, so that their latest press refreshes the worker's
  // submit; without it (auth fields only, which a page can send on its own) once in 10 s.
  const LOGIN_EVERY_MS = { activated: 1000, unactivated: 10 * 1000 };
  // A walk's bounds: the elements it visits, open shadow roots included, and the fields it reads.
  const MAX_ELEMENTS = 2000;
  const MAX_FIELDS = 500;
  // How far above an event's target its button or its container may be.
  const MAX_STEPS = 10;
  // How deep focus is followed into open shadow roots.
  const MAX_SHADOW_DEPTH = 32;

  // ── Pure helpers ───────────────────────────────────────────────────────────

  // The names in fields' order that names holds, each once; code and state only together.
  function pick(fields, names) {
    const present = new Set(Array.isArray(names) ? names : []);
    const paired = present.has('code') && present.has('state');
    return fields.filter((name) => present.has(name) && (paired || (name !== 'code' && name !== 'state')));
  }

  // The auth fields among a form's field names, as LOGIN_SUBMIT reports them.
  const authFieldsOf = (names) => pick(LOGIN_FIELDS, names);

  // The auth fields among a form's field names, as AUTH_FORM reports them: a SAML request too.
  const authFormFieldsOf = (names) => pick(FORM_FIELDS, names);

  // Whether a field holds a credential: a password field that is not empty, or a field
  // whose autocomplete tokens name a one-time code or a passkey (webauthn).
  function isCredentialInput(input) {
    const { type, autocomplete, filled } = input || {};
    if (String(type).toLowerCase() === 'password' && filled === true) return true;
    return typeof autocomplete === 'string'
      && autocomplete.toLowerCase().split(/\s+/).some((token) => CREDENTIAL_TOKENS.has(token));
  }

  // Whether LOGIN_SUBMIT, with the person's activation or without (activated), may go at now
  // (ms), the last one of the same kind having gone at lastAt (null when none has). A clock
  // that went back holds nothing back.
  function due(lastAt, now, activated) {
    const every = activated === true ? LOGIN_EVERY_MS.activated : LOGIN_EVERY_MS.unactivated;
    return !Number.isFinite(lastAt) || now < lastAt || now - lastAt >= every;
  }

  // LOGIN_SUBMIT: whether the frame had the person's activation, and the names of the auth
  // fields its form carries.
  const loginMessage = (activated, names) => ({ type: 'LOGIN_SUBMIT', activated: activated === true, authFields: authFieldsOf(names) });

  // The hostname of a web URL, else null.
  function hostOf(url) {
    try {
      const { protocol, hostname } = new URL(url);
      return (protocol === 'https:' || protocol === 'http:') && hostname ? hostname : null;
    } catch (_) {
      return null;
    }
  }

  // AUTH_FORM: the names of a form's auth fields, and its action URL's hostname (the worker
  // takes the site from it, PC9); null when the form has no auth field.
  function authFormMessage(names, actionUrl) {
    const fields = authFormFieldsOf(names);
    return fields.length ? { type: 'AUTH_FORM', fields, actionSite: hostOf(actionUrl) } : null;
  }

  // ── DOM readers ────────────────────────────────────────────────────────────

  // The URL a form posts to: its action attribute resolved against the document's base
  // URL, or the document's URL when the attribute is missing or empty. The attribute is read
  // through Element.prototype: a form's named fields stand in for its properties, so a field
  // named action or getAttribute changes nothing.
  function actionUrlOf(form, doc) {
    const action = Element.prototype.getAttribute.call(form, 'action');
    if (!action) return doc.URL;
    try {
      return new URL(action, doc.baseURI).href;
    } catch (_) {
      return null;
    }
  }

  // The auth field names a form's entry list holds (a formdata event's), asked one by one:
  // no value is read.
  const entryNames = (formData) => FORM_FIELDS.filter((name) => formData.has(name));

  // A walk's allowance, spent as it goes; walks may share one (the forms scan's do).
  const allowance = () => ({ elements: MAX_ELEMENTS, fields: MAX_FIELDS });
  const spent = (budget) => budget.elements <= 0 || budget.fields <= 0;

  // Walks root's tree in tree order, root first, each element's open shadow tree before its
  // children, and calls onField(field) for each field. Returns true as soon as onField
  // does; false when the tree ends, or when budget runs out of elements or of fields.
  // skip: a node whose tree was walked already (an element, or a shadow root), left out.
  function walk(root, budget, onField, skip = null) {
    const stack = [root];
    while (stack.length) {
      const node = stack.pop();
      if (node !== root && node.nextElementSibling) stack.push(node.nextElementSibling);
      if (node === skip) continue;
      if (node.nodeType !== 1) {
        if (node.firstElementChild) stack.push(node.firstElementChild); // a document or a shadow root
        continue;
      }
      if (budget.elements <= 0) return false;
      budget.elements--;
      if (FIELDS.has(node.localName)) {
        if (budget.fields <= 0) return false;
        budget.fields--;
        if (onField(node)) return true;
      }
      if (node.firstElementChild) stack.push(node.firstElementChild);
      const shadow = node.shadowRoot;
      if (shadow && shadow !== skip && shadow.firstElementChild) stack.push(shadow.firstElementChild);
    }
    return false;
  }

  // Whether a field holds a credential (isCredentialInput). Only a password field's value
  // is read, and only to tell whether it is empty.
  function isCredentialField(field) {
    const password = field.type === 'password';
    return isCredentialInput({ type: field.type, autocomplete: field.getAttribute('autocomplete'), filled: password && field.value !== '' });
  }

  // The names of the fields in root's tree, in tree order, from its first 500 fields. budget:
  // the allowance the walk spends, its own unless one is given.
  function namesIn(root, budget = allowance()) {
    const names = [];
    if (root) walk(root, budget, (field) => { if (field.name) names.push(String(field.name)); });
    return names;
  }

  // Whether root's tree holds a credential field. budget: as namesIn's.
  const hasCredential = (root, budget = allowance()) => Boolean(root) && walk(root, budget, isCredentialField);

  // The container of a person's Enter or button press, given the event's composedPath():
  // the nearest form on the path; else the nearest node on it, from the target to 10 steps
  // above it, whose tree holds a credential field; else null. The search for the form and
  // the walks up the path share one walk's bounds, each walk leaving out the tree below it,
  // searched already.
  function containerOf(path) {
    if (!Array.isArray(path)) return null;
    const budget = allowance();
    for (const node of path) {
      if (!node || node.nodeType !== 1) continue;
      if (budget.elements-- <= 0) return null;
      if (node.localName === 'form') return node;
    }
    let below = null;
    for (const node of path.slice(0, MAX_STEPS + 1)) {
      if (!node || !node.nodeType) break; // the window: the path has left the document
      if (walk(node, budget, isCredentialField, below)) return node;
      if (spent(budget)) break;
      below = node;
    }
    return null;
  }

  const lower = (value) => (typeof value === 'string' ? value.toLowerCase() : null);

  // Whether a click with this composedPath() presses a button: a button, or an element of
  // type submit or role button, at the target or up to 10 steps above it.
  function pressesButton(path) {
    if (!Array.isArray(path)) return false;
    return path.slice(0, MAX_STEPS + 1).some((node) => Boolean(node) && node.nodeType === 1
      && (node.localName === 'button' || lower(node.getAttribute('type')) === 'submit' || lower(node.getAttribute('role')) === 'button'));
  }

  // Whether Enter at el adds a line rather than sending a form: el is a text area, or el or
  // an element up to 10 steps above it takes text as the code editors do: through an
  // EditContext (Monaco), as a multi-line text box (aria-multiline="true"), or as a
  // contenteditable element (CodeMirror, Ace), where contenteditable="false" makes an
  // island that is not editable. Attributes are read, not computed state.
  function enterAddsLine(el) {
    let node = el;
    for (let step = 0; node && node.nodeType === 1 && step <= MAX_STEPS; step++, node = node.parentElement) {
      if (step === 0 && node.localName === 'textarea') return true;
      if (node.editContext || lower(node.getAttribute('aria-multiline')) === 'true') return true;
      const editable = node.getAttribute('contenteditable');
      if (editable !== null) return editable.toLowerCase() !== 'false';
    }
    return false;
  }

  // Whether focus is in a child frame (PC10): the focused element, followed into open
  // shadow roots, is an iframe or a frame.
  function focusInChildFrame(doc) {
    let el = doc ? doc.activeElement : null;
    for (let depth = 0; el && el.shadowRoot && el.shadowRoot.activeElement && depth < MAX_SHADOW_DEPTH; depth++) {
      el = el.shadowRoot.activeElement;
    }
    return Boolean(el) && (el.localName === 'iframe' || el.localName === 'frame');
  }

  globalThis.CookieJarLoginSignals = {
    authFieldsOf, authFormFieldsOf, isCredentialInput, due, loginMessage, authFormMessage, actionUrlOf, entryNames,
    allowance, spent, containerOf, namesIn, hasCredential, pressesButton, enterAddsLine, focusInChildFrame,
  };
})();
