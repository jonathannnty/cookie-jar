// The sign-in signals content.js sends (utils/login-signals.js): pure helpers that build
// LOGIN_SUBMIT and AUTH_FORM, by field name only, and DOM readers that only read, find
// credential inputs inside open shadow roots too, and stop after a bounded walk. The file
// runs in this realm, as it runs in a page, so its arrays compare as this file's own. The
// readers get the fake DOM of test/helpers/fake-dom.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers/load.js';
import { createDom, Element } from './helpers/fake-dom.js';

// The page's Element, through which actionUrlOf reads a form's action attribute.
globalThis.Element = Element;
const FILE = path.join(ROOT, 'utils/login-signals.js');
vm.runInThisContext(fs.readFileSync(FILE, 'utf8'), { filename: FILE });
const S = globalThis.CookieJarLoginSignals;

test('the module sets CookieJarLoginSignals once: a second injection changes nothing', () => {
  const first = S;
  vm.runInThisContext(fs.readFileSync(FILE, 'utf8'), { filename: FILE });
  assert.equal(globalThis.CookieJarLoginSignals, first);
});

test('authFieldsOf: SAMLResponse, wresult, id_token, and code only with state', () => {
  assert.deepEqual(S.authFieldsOf(['SAMLResponse', 'RelayState']), ['SAMLResponse']);
  assert.deepEqual(S.authFieldsOf(['wa', 'wresult', 'wctx']), ['wresult']);
  assert.deepEqual(S.authFieldsOf(['id_token', 'session_state']), ['id_token']);
  assert.deepEqual(S.authFieldsOf(['state', 'code']), ['code', 'state']);
  assert.deepEqual(S.authFieldsOf(['code']), [], 'code alone is no sign-in');
  assert.deepEqual(S.authFieldsOf(['state']), []);
  assert.deepEqual(S.authFieldsOf(['SAMLRequest', 'username', 'password']), [], 'a request is no response');
  assert.deepEqual(S.authFieldsOf(['samlresponse', 'ID_TOKEN', 'Code', 'state']), [], 'names match exactly');
  assert.deepEqual(S.authFieldsOf(['id_token', 'SAMLResponse', 'id_token', 'wresult']), ['SAMLResponse', 'wresult', 'id_token'], 'each once, in one order');
  assert.deepEqual(S.authFieldsOf([]), []);
  assert.deepEqual(S.authFieldsOf(null), []);
});

test('authFormFieldsOf also counts SAMLRequest', () => {
  assert.deepEqual(S.authFormFieldsOf(['SAMLRequest', 'RelayState']), ['SAMLRequest']);
  assert.deepEqual(S.authFormFieldsOf(['state', 'code', 'id_token', 'wresult', 'SAMLRequest', 'SAMLResponse']),
    ['SAMLResponse', 'SAMLRequest', 'wresult', 'id_token', 'code', 'state']);
  assert.deepEqual(S.authFormFieldsOf(['code', 'q']), []);
  assert.deepEqual(S.authFormFieldsOf(['username', 'password']), []);
});

test('isCredentialInput: a filled password, one-time-code and webauthn count; an empty password does not', () => {
  assert.equal(S.isCredentialInput({ type: 'password', autocomplete: null, filled: true }), true);
  assert.equal(S.isCredentialInput({ type: 'password', autocomplete: 'current-password', filled: false }), false, 'an empty password');
  assert.equal(S.isCredentialInput({ type: 'text', autocomplete: 'one-time-code', filled: false }), true, 'empty or not');
  assert.equal(S.isCredentialInput({ type: 'text', autocomplete: 'username webauthn', filled: false }), true, 'a passkey field');
  assert.equal(S.isCredentialInput({ type: 'text', autocomplete: 'section-2fa ONE-TIME-CODE', filled: false }), true, 'tokens, any case');
  assert.equal(S.isCredentialInput({ type: 'text', autocomplete: 'username', filled: true }), false);
  assert.equal(S.isCredentialInput({ type: 'text', autocomplete: 'webauthnx one-time-codes', filled: true }), false, 'whole tokens only');
  assert.equal(S.isCredentialInput({ type: 'text', autocomplete: null, filled: true }), false, 'a filled text field');
  assert.equal(S.isCredentialInput({}), false);
});

test("due: with the person's activation once a second, without it once in 10 s, from the last one of the same kind", () => {
  // With activation.
  assert.equal(S.due(null, 0, true), true, 'nothing sent yet');
  assert.equal(S.due(1000, 1000, true), false);
  assert.equal(S.due(1000, 1999, true), false);
  assert.equal(S.due(1000, 2000, true), true, '1 s later');
  // Without.
  assert.equal(S.due(null, 0, false), true, 'nothing sent yet');
  assert.equal(S.due(1000, 2000, false), false);
  assert.equal(S.due(1000, 10999, false), false);
  assert.equal(S.due(1000, 11000, false), true, '10 s later');
  // Anything but true is no activation.
  for (const activated of ['yes', 1, null, undefined]) assert.equal(S.due(1000, 2000, activated), false, String(activated));
  // A clock that went back holds nothing back.
  assert.equal(S.due(50000, 1000, true), true);
  assert.equal(S.due(50000, 1000, false), true);
});

test('B3: loginMessage and authFormMessage carry names and booleans only, never a value', () => {
  const dom = createDom();
  const SECRET = 'secret-value';
  const form = dom.el('form', {
    attrs: { action: `https://sp.test/acs?token=${SECRET}`, method: 'post' },
    children: [
      dom.el('input', { attrs: { type: 'hidden', name: 'SAMLResponse' }, value: SECRET }),
      dom.el('input', { attrs: { type: 'hidden', name: 'RelayState' }, value: SECRET }),
      dom.el('input', { attrs: { type: 'password', name: 'pw' }, value: SECRET }),
      dom.el('textarea', { attrs: { name: 'note' }, value: SECRET }),
    ],
  });
  const names = S.namesIn(form);
  assert.deepEqual(names, ['SAMLResponse', 'RelayState', 'pw', 'note']);
  assert.deepEqual(dom.valueReads, [], 'names are read without a value');

  const login = S.loginMessage(true, names);
  const auth = S.authFormMessage(names, `https://sp.test/acs?token=${SECRET}#${SECRET}`);
  assert.deepEqual(login, { type: 'LOGIN_SUBMIT', activated: true, authFields: ['SAMLResponse'] });
  assert.deepEqual(auth, { type: 'AUTH_FORM', fields: ['SAMLResponse'], actionSite: 'sp.test' }, 'the hostname: no path, query or fragment');
  for (const message of [login, auth]) assert.doesNotMatch(JSON.stringify(message), new RegExp(SECRET));

  // Booleans only: anything but true is no activation.
  for (const activated of ['yes', 1, null, undefined]) assert.equal(S.loginMessage(activated, []).activated, false, String(activated));
  // No auth field: no AUTH_FORM. An action that is no web URL has no site.
  assert.equal(S.authFormMessage(['username', 'password'], 'https://sp.test/'), null);
  assert.deepEqual(S.authFormMessage(['SAMLRequest'], 'javascript:void(0)'), { type: 'AUTH_FORM', fields: ['SAMLRequest'], actionSite: null });
  assert.equal(S.authFormMessage(['wresult'], 'not a url').actionSite, null);

  // The credential check reads the password's value only, to tell it is not empty.
  assert.equal(S.hasCredential(form), true);
  assert.deepEqual(dom.valueReads.map((field) => field.name), ['pw']);
});

test("actionUrlOf: the form's action attribute against the base URL, else the document's URL; a field named action or getAttribute changes nothing", () => {
  const dom = createDom();
  const doc = { URL: 'https://idp.test/sso/post?x=1', baseURI: 'https://idp.test/sso/' };
  const form = (attrs, children = []) => dom.el('form', { attrs, children });
  assert.equal(S.actionUrlOf(form({ action: 'https://sp.test/acs' }), doc), 'https://sp.test/acs');
  assert.equal(S.actionUrlOf(form({ action: 'acs?r=1' }), doc), 'https://idp.test/sso/acs?r=1');
  assert.equal(S.actionUrlOf(form({}), doc), doc.URL, 'no action: the document');
  assert.equal(S.actionUrlOf(form({ action: '' }), doc), doc.URL, 'an empty action: the document');
  // The form's own `action` property would give the field; the attribute is read instead.
  const shadowed = form({ action: 'https://sp.test/acs' }, [dom.el('input', { attrs: { type: 'hidden', name: 'action' } })]);
  shadowed.action = shadowed.children[0];
  assert.equal(S.actionUrlOf(shadowed, doc), 'https://sp.test/acs');
  // Nor is its getAttribute, which a field named getAttribute stands in for.
  const clobbered = form({ action: 'https://sp.test/acs' }, [dom.el('input', { attrs: { type: 'hidden', name: 'getAttribute' } })]);
  clobbered.getAttribute = clobbered.children[0];
  assert.equal(S.actionUrlOf(clobbered, doc), 'https://sp.test/acs');
});

test('entryNames asks an entry list for the auth field names one by one, and reads no value', () => {
  const asked = [];
  const entries = new Map([['SAMLResponse', 'secret-value'], ['RelayState', 'secret-value'], ['code', 'secret-value']]);
  const formData = {
    has: (name) => { asked.push(name); return entries.has(name); },
    get: () => assert.fail('get reads a value'),
    getAll: () => assert.fail('getAll reads values'),
    entries: () => assert.fail('entries reads values'),
    values: () => assert.fail('values reads values'),
    forEach: () => assert.fail('forEach reads values'),
  };
  assert.deepEqual(S.entryNames(formData), ['SAMLResponse', 'code']);
  assert.deepEqual(asked.sort(), ['SAMLRequest', 'SAMLResponse', 'code', 'id_token', 'state', 'wresult']);
});

test('containerOf: the nearest form; else the nearest element within 10 steps that holds a credential input', () => {
  const dom = createDom();
  // A form: the button's nearest form, however deep.
  const deep = dom.el('button');
  let wrapped = deep;
  for (let i = 0; i < 14; i++) wrapped = dom.el('div', { children: [wrapped] });
  const form = dom.el('form', { children: [wrapped] });
  // A sign-in box without a form: the button's container is the box with the password in it.
  const signIn = dom.el('button');
  const box = dom.el('div', { children: [
    dom.el('input', { attrs: { type: 'email', name: 'email' }, value: 'a@b.test' }),
    dom.el('input', { attrs: { type: 'password', name: 'pw' }, value: 'x' }),
    dom.el('div', { children: [signIn] }),
  ] });
  // A button whose only credential input is more than 10 steps up: none.
  const far = dom.el('button');
  let farWrapped = far;
  for (let i = 0; i < 10; i++) farWrapped = dom.el('div', { children: [farWrapped] });
  const farBox = dom.el('div', { children: [dom.el('input', { attrs: { type: 'password' }, value: 'x' }), farWrapped] });
  const html = dom.el('html', { children: [dom.el('body', { children: [form, box, farBox] })] });
  // A button on a page with no credential field.
  const lone = dom.el('button');
  const plainPage = dom.el('html', { children: [dom.el('body', { children: [dom.el('div', { children: [lone] }), dom.el('input', { attrs: { name: 'q' } })] })] });
  const views = [dom.page(html), dom.page(plainPage)];
  let path;
  for (const view of views) view.window.addEventListener('click', (event) => { path = event.composedPath(); }, true);
  const pathTo = (node, view = views[0]) => {
    view.fire('click', node);
    return path;
  };

  assert.equal(S.containerOf(pathTo(deep)), form);
  assert.equal(S.containerOf(pathTo(signIn)), box);
  assert.equal(S.containerOf(pathTo(far)), null, 'more than 10 steps up');
  assert.equal(S.containerOf(pathTo(lone, views[1])), null);
  assert.equal(S.containerOf([]), null);
  assert.equal(S.containerOf(null), null);
});

test('B6: credential inputs and forms inside open shadow roots count', () => {
  const dom = createDom();
  // A login form inside a web component's open shadow root.
  const button = dom.el('button', { attrs: { type: 'submit' } });
  const password = dom.el('input', { attrs: { type: 'password', name: 'password' }, value: 'x' });
  const shadowForm = dom.el('form', { children: [dom.el('input', { attrs: { name: 'user' } }), password, button] });
  const host = dom.el('login-box', { shadow: [shadowForm] });
  // A sign-in box without a form, whose one-time-code field is in a nested component's shadow root.
  const verify = dom.el('span', { attrs: { role: 'button' } });
  const code = dom.el('input', { attrs: { name: 'otp', autocomplete: 'one-time-code' } });
  const box = dom.el('div', { children: [dom.el('otp-field', { shadow: [dom.el('div', { children: [code] })] }), verify] });
  const html = dom.el('html', { children: [dom.el('body', { children: [host, box] })] });
  const view = dom.page(html);
  let path;
  view.window.addEventListener('click', (event) => { path = event.composedPath(); }, true);

  view.fire('click', button);
  assert.equal(S.containerOf(path), shadowForm);
  assert.equal(S.hasCredential(shadowForm), true);
  assert.equal(S.hasCredential(host), true, "the host's shadow tree is read");
  assert.deepEqual(S.namesIn(host), ['user', 'password']);

  view.fire('click', verify);
  assert.equal(S.containerOf(path), box);
  assert.equal(S.hasCredential(box), true);
  assert.deepEqual(S.namesIn(box), ['otp']);

  // A closed shadow root is not open to the page's scripts, nor to Cookie Jar's.
  const closed = dom.el('login-box');
  assert.equal(S.hasCredential(closed), false);
});

test('the readers stop after visiting 2,000 elements, open shadow roots included, and after 500 inputs', () => {
  const dom = createDom();
  const blanks = (n) => Array.from({ length: n }, () => dom.el('div'));
  const password = () => dom.el('input', { attrs: { type: 'password' }, value: 'x' });

  // 10,000 elements and no credential input: false, after visiting at most 2,000.
  const big = dom.el('div', { children: [dom.el('div', { shadow: blanks(3000) }), ...blanks(6999)] });
  assert.equal(S.hasCredential(big), false);
  assert.ok(dom.visited.size > 0 && dom.visited.size <= 2000, `${dom.visited.size} elements visited`);
  dom.reset();
  assert.equal(S.namesIn(big).length, 0);
  assert.ok(dom.visited.size <= 2000, `namesIn: ${dom.visited.size} elements visited`);

  // A credential input is found within the bound, and not past it.
  const within = dom.el('div', { children: [...blanks(1500), password(), ...blanks(8000)] });
  assert.equal(S.hasCredential(within), true);
  const past = dom.el('div', { children: [...blanks(2500), password()] });
  assert.equal(S.hasCredential(past), false);

  // containerOf's walks up the path share one bound: a click in a large app costs at most 2,000 visits.
  const button = dom.el('button');
  let wrapped = button;
  for (let i = 0; i < 9; i++) wrapped = dom.el('div', { children: [wrapped, ...blanks(1500)] });
  const html = dom.el('html', { children: [dom.el('body', { children: [wrapped] })] });
  const view = dom.page(html);
  let path;
  view.window.addEventListener('click', (event) => { path = event.composedPath(); }, true);
  view.fire('click', button);
  dom.reset();
  assert.equal(S.containerOf(path), null);
  assert.ok(dom.visited.size <= 2000, `containerOf: ${dom.visited.size} elements visited`);

  // 500 inputs: a credential input after them is not reached.
  const inputs = (n) => Array.from({ length: n }, (_, i) => dom.el('input', { attrs: { name: `f${i}` } }));
  assert.equal(S.hasCredential(dom.el('form', { children: [...inputs(499), password()] })), true);
  assert.equal(S.hasCredential(dom.el('form', { children: [...inputs(500), password()] })), false);
  assert.equal(S.namesIn(dom.el('form', { children: inputs(800) })).length, 500);
});

test('namesIn and hasCredential spend an allowance they are given, shared across walks, until it is spent', () => {
  const dom = createDom();
  const form = (n) => dom.el('form', { children: Array.from({ length: n }, (_, i) => dom.el('input', { attrs: { name: `f${i}` } })) });
  const passwordForm = () => dom.el('form', { children: [dom.el('input', { attrs: { type: 'password' }, value: 'x' })] });

  // 500 fields between them.
  let budget = S.allowance();
  assert.equal(S.spent(budget), false);
  assert.equal(S.namesIn(form(300), budget).length, 300);
  assert.equal(S.namesIn(form(300), budget).length, 200, 'the fields left');
  assert.equal(S.spent(budget), true);
  assert.equal(S.hasCredential(passwordForm(), budget), false, 'spent: nothing more is read');
  // 2,000 elements between them.
  budget = S.allowance();
  const blanks = dom.el('div', { children: Array.from({ length: 1499 }, () => dom.el('div')) });
  assert.equal(S.hasCredential(blanks, budget), false);
  assert.equal(S.spent(budget), false);
  dom.reset();
  assert.equal(S.namesIn(dom.el('div', { children: Array.from({ length: 1000 }, () => dom.el('div')) }), budget).length, 0);
  assert.equal(dom.visited.size, 500, 'the elements left');
  assert.equal(S.spent(budget), true);
  // Without one, each walk has its own.
  assert.equal(S.namesIn(form(300)).length, 300);
  assert.equal(S.hasCredential(passwordForm()), true);
});

test('enterAddsLine: a text area, an element with an EditContext, or one in a multi-line text box or a contenteditable one; not a field or a button', () => {
  const dom = createDom();
  const textarea = dom.el('textarea');
  const inside = dom.el('span');
  const editor = dom.el('div', { attrs: { contenteditable: 'true' }, children: [dom.el('div', { children: [inside] })] });
  const bare = dom.el('div', { attrs: { contenteditable: '' } });
  const plain = dom.el('div', { attrs: { contenteditable: 'plaintext-only' } });
  const island = dom.el('span');
  const off = dom.el('div', { attrs: { contenteditable: 'true' }, children: [dom.el('div', { attrs: { contenteditable: 'FALSE' }, children: [island] })] });
  // Monaco's EditContext editor: a div that takes its text through an EditContext, with no contenteditable.
  const editContext = dom.el('div');
  editContext.editContext = {};
  // A multi-line text box, and an element in one.
  const multiline = dom.el('div', { attrs: { role: 'textbox', 'aria-multiline': 'TRUE' } });
  const inMultiline = dom.el('span');
  dom.el('div', { attrs: { role: 'textbox', 'aria-multiline': 'true' }, children: [inMultiline] });
  const singleLine = dom.el('div', { attrs: { role: 'textbox', 'aria-multiline': 'false' } });
  for (const node of [textarea, inside, editor, bare, plain, editContext, multiline, inMultiline]) assert.equal(S.enterAddsLine(node), true);
  for (const node of [island, dom.el('input', { attrs: { type: 'password' } }), dom.el('button'), dom.el('div'), off.children[0], singleLine]) {
    assert.equal(S.enterAddsLine(node), false);
  }
  assert.equal(S.enterAddsLine(null), false);
  assert.equal(S.enterAddsLine({}), false, 'not an element');
});

test('pressesButton: a button, [type=submit] or [role=button], at the target or up to 10 steps above it', () => {
  const dom = createDom();
  const icon = dom.el('svg');
  const button = dom.el('button', { children: [dom.el('span', { children: [icon] })] });
  const submit = dom.el('input', { attrs: { type: 'Submit' } });
  const roleButton = dom.el('span');
  const role = dom.el('div', { attrs: { role: 'button' }, children: [roleButton] });
  const text = dom.el('p');
  const link = dom.el('a', { attrs: { href: '/login' } });
  const deep = dom.el('span');
  let wrapped = deep;
  for (let i = 0; i < 11; i++) wrapped = dom.el('div', { children: [wrapped] });
  const html = dom.el('html', { children: [dom.el('body', { children: [button, submit, role, text, link, dom.el('button', { children: [wrapped] })] })] });
  const view = dom.page(html);
  let path;
  view.window.addEventListener('click', (event) => { path = event.composedPath(); }, true);
  const pressed = (node) => { view.fire('click', node); return S.pressesButton(path); };
  for (const node of [icon, button, submit, roleButton]) assert.equal(pressed(node), true);
  for (const node of [text, link, deep]) assert.equal(pressed(node), false);
  assert.equal(S.pressesButton([]), false);
});
