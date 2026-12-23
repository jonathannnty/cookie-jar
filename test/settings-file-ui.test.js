// The pages' shared import flow (CookieJarSettingsFileUI.wireImport, utils/settings-file-ui.js;
// task-23-round-1-findings F2), driven as Options and the full page drive it, over a small DOM
// stub: a chosen file shows its preview and writes nothing; each cookie name the file would
// take off the floor asks its own question, starts unconfirmed, and only its [Delete {name}]
// confirms it (F1); Import stores the preferences and rules in one set, then the pauses; a
// file that cannot be read, or a set that fails, says so and stores nothing.
// test/e2e/import.spec.js drives the pages themselves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { loadScripts, ROOT } from './helpers/load.js';
import { createChrome } from './helpers/chrome-stub.js';

const SCRIPTS = [
  'vendor/tldts/tldts.bundle.js', 'utils/site.js', 'utils/prefs.js', 'utils/cookie-classifier.js',
  'utils/cookie-rules.js', 'utils/settings.js', 'utils/settings-file.js', 'utils/settings-file-ui.js',
];
const plain = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const fixture = (name) => fs.readFileSync(path.join(ROOT, 'test/fixtures/import', name), 'utf8');

// An element: its tag, properties, attributes, children (elements or text) and listeners.
class Element {
  constructor(tag) {
    this.tagName = tag.toUpperCase();
    this.childNodes = [];
    this.attributes = {};
    this.listeners = {};
    this.hidden = false;
    this.disabled = false;
    this.className = '';
    this.own = '';
  }

  get textContent() {
    return this.own + this.childNodes.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }

  set textContent(text) {
    this.own = String(text);
    this.childNodes = [];
  }

  get children() { return this.childNodes.filter((c) => typeof c !== 'string'); }
  append(...nodes) { this.childNodes.push(...nodes); }
  replaceChildren(...nodes) { this.own = ''; this.childNodes = nodes; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return name in this.attributes ? this.attributes[name] : null; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  focus() { this.ownerDocument.activeElement = this; }

  // Runs the listeners of type, in order, each to its end.
  async fire(type) {
    for (const fn of this.listeners[type] || []) await fn({ type, target: this, currentTarget: this, preventDefault() {} });
  }

  click() { return this.fire('click'); }

  // Every element under this one, depth first.
  all() { return this.children.flatMap((c) => [c, ...c.all()]); }
}

// A <dialog>: closed at first; showModal() opens it as a modal, and close() closes it and
// fires its close event, as a dialog closed by Escape does.
class Dialog extends Element {
  constructor(tag) {
    super(tag);
    this.open = false;
    this.modal = false;
  }

  showModal() {
    this.open = true;
    this.modal = true;
  }

  close() {
    this.open = false;
    this.modal = false;
    return this.fire('close');
  }
}

// A page: the import's elements by id, and the flow wired to them as a page wires it.
// dialog: the preview is a <dialog>, as the full page's is; otherwise a div, hidden at first.
function page({ sync = {}, cookies = [], answer = () => ({ ok: true }), dialog = false } = {}) {
  const chrome = createChrome();
  Object.assign(chrome._.storage.sync, structuredClone(sync));
  chrome._.setCookies(cookies);
  const messages = [];
  const doc = { activeElement: null };
  const make = (tag, props = {}, ...children) => {
    const node = Object.assign(tag === 'dialog' ? new Dialog(tag) : new Element(tag), props);
    node.ownerDocument = doc;
    node.append(...children);
    return node;
  };
  const ids = { open: 'open', input: 'file', preview: 'preview', changes: 'changes', pauses: 'pauses', merge: 'merge', replace: 'replace', confirm: 'confirm', cancel: 'cancel' };
  const byId = Object.fromEntries(Object.values(ids).map((id) => [id, make(dialog && id === ids.preview ? 'dialog' : 'div', { id })]));
  if (!dialog) byId.preview.hidden = true;
  doc.getElementById = (id) => byId[id] ?? null;
  const said = [];
  const runtime = {
    sendMessage: async (msg) => {
      messages.push(plain(msg));
      if (msg.type === 'GET_PAUSES') return { sites: [], unsynced: [] };
      return answer(msg);
    },
  };
  const loaded = loadScripts(SCRIPTS, { chrome: { storage: chrome.storage, cookies: chrome.cookies, runtime }, document: doc, structuredClone }, ['CookieJarSettingsFileUI']);
  loaded.CookieJarSettingsFileUI.wireImport({
    ids,
    make,
    classes: { heading: 'heading', list: 'list', matches: 'matches', matchesList: 'matches-list', question: 'question', toggle: 'toggle', empty: 'empty' },
    on: {
      chosen: () => said.push('chosen'),
      invalid: () => said.push('invalid'),
      unread: () => said.push('unread'),
      notSaved: () => said.push('not saved'),
      tooBig: () => said.push('too big'),
      imported: (result) => said.push(result.pauses ? 'imported' : 'pauses not imported'),
    },
  });
  // Chooses a file with this text, as the file input does, and waits until the page is done.
  // size: the file's size in bytes, when it matters; reads: how often its text was read.
  const reads = { count: 0 };
  const choose = async (text, size = undefined) => {
    byId.file.files = [{ size, text: async () => { reads.count++; return text; } }];
    await byId.file.fire('change');
  };
  // Every item listed, nested ones too, as its text.
  const lines = () => byId.changes.all().filter((el) => el.tagName === 'LI').map((li) => li.textContent);
  const toggle = (name) => byId.changes.all().find((el) => el.tagName === 'BUTTON' && el.textContent === `Delete ${name}`);
  const sets = () => chrome._.calls.filter((c) => c.api === 'storage.sync.set').map((c) => plain(c.args[0]));
  return { chrome, byId, doc, said, messages, choose, reads, lines, toggle, sets, ui: loaded.CookieJarSettingsFileUI };
}

const NO_RULES_YET = { preferences: { mode: 'simple' } };

test('a chosen file shows its preview and writes nothing; its floor name asks its own question, unconfirmed, and Import alone leaves it kept', async () => {
  const p = page({ sync: NO_RULES_YET, cookies: [{ name: 'remember_me', domain: 'app.example', value: 'SECRET', path: '/' }] });
  await p.choose(fixture('hostile.json'));
  assert.equal(p.byId.preview.hidden, false, 'the preview shows');
  assert.deepEqual(p.said, ['chosen']);
  assert.deepEqual(p.sets(), [], 'nothing written');
  assert.ok(!JSON.stringify(p.lines()).includes('SECRET'), 'no cookie value');
  // The question, in typed input's words, with [Delete remember_me], not pressed.
  const question = p.byId.changes.all().find((el) => el.className === 'question');
  assert.equal(question.textContent, 'Delete remember_me even though Cookie Jar keeps it to protect sign-ins and settings?');
  assert.equal(p.toggle('remember_me').getAttribute('aria-pressed'), 'false');
  assert.ok(p.lines().some((line) => line.includes('remember_me stays kept to protect sign-ins and settings')), JSON.stringify(p.lines()));
  // The file's markup is text: a pattern line holds it as it is.
  assert.ok(p.lines().includes('Add the pattern <img src=x onerror=alert(1)>It deletes none of the cookies stored now.'), JSON.stringify(p.lines()));
  assert.equal(p.byId.pauses.hidden, false, 'Merge and Replace show: the file has pauses');
  assert.equal(p.byId.merge.getAttribute('aria-pressed'), 'true');

  // [Delete remember_me] confirms it, and keeps the focus; a second press withdraws it.
  await p.toggle('remember_me').click();
  assert.equal(p.toggle('remember_me').getAttribute('aria-pressed'), 'true');
  assert.equal(p.doc.activeElement, p.toggle('remember_me'), 'the focus stays on the button');
  assert.ok(p.lines().some((line) => line.includes('Delete remember_me even though Cookie Jar keeps it to protect sign-ins and settings')));
  await p.toggle('remember_me').click();
  assert.equal(p.toggle('remember_me').getAttribute('aria-pressed'), 'false');
  // Replace, then Merge: only the pauses change.
  await p.byId.replace.click();
  assert.equal(p.byId.replace.getAttribute('aria-pressed'), 'true');
  await p.byId.merge.click();
  assert.deepEqual(p.sets(), [], 'still nothing written');

  // Import with remember_me unconfirmed: its pattern is stored, and no name leaves the floor.
  await p.byId.confirm.click();
  assert.deepEqual(p.sets().map((items) => Object.keys(items)), [['preferences', 'customRules']], 'one set');
  const rules = plain(p.chrome._.storage.sync.customRules);
  assert.ok(rules.blockedPatterns.includes('remember_me'));
  assert.equal('floorOverrides' in rules, false, 'remember_me stays kept');
  assert.deepEqual(p.messages.filter((m) => m.type === 'IMPORT_PAUSES'), [{ type: 'IMPORT_PAUSES', sites: ['legacy.example', 'paused.example'], mode: 'merge' }]);
  assert.equal(p.byId.preview.hidden, true, 'the preview closes');
  assert.deepEqual(p.said, ['chosen', 'imported']);
});

test('a file over 256 KB is refused before it is read: it says so, shows no preview and stores nothing', async () => {
  const p = page({ sync: NO_RULES_YET });
  // A preview that shows closes.
  await p.choose(fixture('hostile.json'));
  assert.equal(p.byId.preview.hidden, false);
  assert.equal(p.reads.count, 1);
  await p.choose(fixture('hostile.json'), 256 * 1024 + 1);
  assert.deepEqual(p.said, ['chosen', 'chosen', 'too big']);
  assert.equal(p.reads.count, 1, 'its text is never read');
  assert.equal(p.byId.preview.hidden, true, 'no preview');
  await p.byId.confirm.click();
  assert.deepEqual(p.sets(), [], 'nothing written');
  // A file of 256 KB is read.
  await p.choose(fixture('hostile.json'), 256 * 1024);
  assert.equal(p.reads.count, 2);
  assert.equal(p.byId.preview.hidden, false);
  // What the pages say.
  assert.equal(p.ui.MAX_FILE_BYTES, 256 * 1024);
  assert.equal(p.ui.FILE_TOO_BIG, 'Import failed: this file is too big to be a Cookie Jar settings file.');
});

test('only [Delete {name}] takes the name off the floor; a file that cannot be read, or a set that fails, stores nothing and says so', async () => {
  const p = page({ sync: NO_RULES_YET });
  await p.choose(fixture('hostile.json'));
  await p.toggle('remember_me').click();
  await p.byId.replace.click();
  await p.byId.confirm.click();
  assert.deepEqual(plain(p.chrome._.storage.sync.customRules.floorOverrides), ['remember_me'], 'confirmed, it is stored');
  assert.deepEqual(p.messages.filter((m) => m.type === 'IMPORT_PAUSES').map((m) => m.mode), ['replace']);

  // A file that cannot be read: "invalid", no preview, nothing written.
  const before = p.sets().length;
  await p.choose('{not json');
  assert.deepEqual(p.said.slice(-2), ['chosen', 'invalid']);
  assert.equal(p.byId.preview.hidden, true);
  // A set that fails (over the sync item quota): not saved, nothing stored, no pauses sent,
  // and the preview stays to try again.
  const huge = JSON.stringify({
    preferences: { mode: 'advanced' },
    customRules: { domains: [], maxAgeDays: null, blockedPatterns: Array.from({ length: 1000 }, (_, i) => `pattern_${i}`) },
    pausedSites: ['unsaved.example'],
  });
  const stored = plain(p.chrome._.storage.sync);
  const asked = p.messages.length;
  await p.choose(huge);
  await p.byId.confirm.click();
  assert.equal(p.said.at(-1), 'not saved');
  assert.deepEqual(plain(p.chrome._.storage.sync), stored, 'nothing stored');
  assert.deepEqual(p.messages.slice(asked).filter((m) => m.type === 'IMPORT_PAUSES'), [], 'no pauses sent');
  assert.equal(p.byId.preview.hidden, false, 'the preview stays');
  assert.equal(p.sets().length, before + 1, 'the one set that failed');
  // Cancel closes it.
  await p.byId.cancel.click();
  assert.equal(p.byId.preview.hidden, true);
});

test('a <dialog> preview opens as a modal; closing it (Escape) drops the file, so Import imports nothing, and the next file shows again', async () => {
  const p = page({ dialog: true });
  const file = JSON.stringify({ version: 1, preferences: { mode: 'advanced' } });
  await p.choose(file);
  assert.deepEqual([p.byId.preview.open, p.byId.preview.modal], [true, true]);
  await p.byId.preview.close();
  assert.equal(p.byId.preview.open, false);
  await p.byId.confirm.click();
  assert.deepEqual(p.sets(), [], 'nothing imported');
  await p.choose(file);
  assert.equal(p.byId.preview.open, true);
});
