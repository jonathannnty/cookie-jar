// Text checks on the weekly workflow. The YAML is read as text: no YAML dependency.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers/load.js';
import { BOT_USER_AGENT } from '../scripts/gen-auth-hosts.mjs';

const FILE = path.join(ROOT, '.github/workflows/refresh-auth-list.yml');
const workflow = () => fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n');

// A job's text: every line under its key.
function job(name) {
  const found = new RegExp(`^  ${name}:\\n((?: {4}.*\\n|\\n)+)`, 'm').exec(workflow());
  assert.ok(found, `job ${name}`);
  return found[1];
}
// The mapping under a key at a given indent, as trimmed lines without the comments.
function mapping(text, key, indent) {
  const found = new RegExp(`^ {${indent}}${key}:\\n((?: {${indent + 2}}.*\\n)+)`, 'm').exec(text);
  assert.ok(found, key);
  return found[1].split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
}
// What each `run:` step runs, with a block's lines joined by newlines.
function runs(text) {
  return [...text.matchAll(/^ {6}(?:- | {2})run: (?:\|\n((?: {10}.*\n)+)|(.*)\n)/gm)]
    .map((match) => (match[1] ? match[1].split('\n').map((line) => line.trim()).filter(Boolean).join('\n') : match[2]));
}
const uses = (text) => [...text.matchAll(/^ {6}- uses: (\S+)$/gm)].map((match) => match[1]);
const inOrder = (text, parts) => {
  let from = 0;
  for (const part of parts) {
    const at = text.indexOf(part, from);
    assert.ok(at >= 0, `${JSON.stringify(part)} is missing, or out of order`);
    from = at + part.length;
  }
};

const GENERATOR = 'node scripts/gen-auth-hosts.mjs --live --psl .cache/psl.dat --previous data/auth-hosts.generated.json '
  + '--health .cache/auth-health.json --health-out out/auth-health.json --summary out/summary.md --crossed out/crossed.json '
  + '--removals-out out/removals --write';

test('weekly schedule and workflow_dispatch; every job runs only in jonathannnty/cookie-jar', () => {
  const text = workflow();
  assert.match(text, /^on:\n  schedule:\n    - cron: '23 5 \* \* 1'\n  workflow_dispatch:\n/m);
  assert.deepEqual([...text.matchAll(/^  (\w[\w-]*):$/gm)].map((match) => match[1]).filter((key) => !['schedule', 'workflow_dispatch', 'group', 'cancel-in-progress'].includes(key)), ['generate', 'e2e', 'publish']);
  for (const name of ['generate', 'e2e', 'publish']) {
    assert.match(job(name), /^    if: github\.repository == 'jonathannnty\/cookie-jar'$/m);
  }
  // Nothing else starts it: no push, no pull request, no call from another workflow.
  assert.doesNotMatch(text, /^\s*(push|pull_request|pull_request_target|workflow_call|workflow_run|issue_comment):/m);
});

test('the top level grants nothing; generate and e2e have contents: read only', () => {
  assert.match(workflow(), /^permissions: \{\}$/m);
  assert.deepEqual(mapping(job('generate'), 'permissions', 4), ['contents: read']);
  assert.deepEqual(mapping(job('e2e'), 'permissions', 4), ['contents: read']);
  assert.equal(workflow().match(/^\s*permissions:/gm).length, 4);
});

test('publish has exactly contents, issues, pull-requests and actions: write', () => {
  assert.deepEqual(mapping(job('publish'), 'permissions', 4), ['contents: write', 'issues: write', 'pull-requests: write', 'actions: write']);
  // No job asks for everything, or for a permission by another route.
  assert.doesNotMatch(workflow(), /write-all|read-all|id-token|secrets\./);
});

test('every job has timeout-minutes, and every checkout is actions/checkout@v7 with persist-credentials: false', () => {
  assert.match(job('generate'), /^    timeout-minutes: 20$/m);
  assert.match(job('e2e'), /^    timeout-minutes: 30$/m);
  assert.match(job('publish'), /^    timeout-minutes: 10$/m);
  const text = workflow();
  const checkouts = [...text.matchAll(/^ {6}- uses: actions\/checkout@(\S+)\n {8}with:\n((?: {10}.*\n)+)/gm)];
  assert.equal(checkouts.length, 3);
  assert.equal(text.match(/actions\/checkout/g).length, 3);
  for (const [, version, options] of checkouts) {
    assert.equal(version, 'v7');
    const lines = options.split('\n').filter(Boolean).map((line) => line.trim()).filter((line) => !line.startsWith('#'));
    assert.deepEqual(lines, ['fetch-depth: 0', 'persist-credentials: false']);
  }
  for (const name of ['generate', 'e2e', 'publish']) assert.equal(uses(job(name))[0], 'actions/checkout@v7');
});

test('npm ci runs only in generate and e2e; publish waits for both, and runs gh auth setup-git and the publish script, and nothing from node_modules', () => {
  assert.ok(runs(job('generate')).includes('npm ci'));
  assert.ok(runs(job('e2e')).includes('npm ci'));
  const publish = job('publish');
  assert.match(publish, /^    needs: \[generate, e2e\]$/m);
  assert.deepEqual(runs(publish), ['gh auth setup-git', 'node scripts/auth-list-publish.mjs --artifact out']);
  assert.doesNotMatch(publish, /\bnpm\b|\bnpx\b|node_modules|cache:/);
  assert.deepEqual(uses(publish), ['actions/checkout@v7', 'actions/setup-node@v7', 'actions/download-artifact@v8']);
  assert.match(publish, /uses: actions\/setup-node@v7\n {8}with:\n {10}node-version: 24\n {6}- /);
  assert.match(publish, /uses: actions\/download-artifact@v8\n {8}with:\n {10}name: auth-list\n {10}path: out\n/);

  // The token reaches git and gh through the environment of the two steps that need it, and
  // nowhere else: not a command line, not a URL, not the read-only job.
  const text = workflow();
  const tokenLines = text.split('\n').filter((line) => /github\.token|secrets\.|GH_TOKEN|GITHUB_TOKEN/.test(line));
  assert.deepEqual(tokenLines.map((line) => line.trim()), ['GH_TOKEN: ${{ github.token }}', 'GH_TOKEN: ${{ github.token }}']);
  assert.equal(publish.match(/ {8}env:\n {10}GH_TOKEN: \$\{\{ github\.token \}\}\n/g).length, 2);
  assert.doesNotMatch(job('generate'), /GH_TOKEN|github\.token/);
  assert.doesNotMatch(job('e2e'), /GH_TOKEN|github\.token/);
  // No expression is expanded inside a script.
  for (const script of [...runs(job('generate')), ...runs(job('e2e')), ...runs(publish)]) assert.doesNotMatch(script, /\$\{\{/);
});

test('generate runs the generator live with the downloaded PSL, then npm test, before it uploads the artifact; the scenario tests are not in it', () => {
  const generate = job('generate');
  const steps = runs(generate);
  assert.ok(steps.includes(GENERATOR), steps.join('\n'));
  assert.ok(steps.includes(`curl -fsS --max-time 15 -A "${BOT_USER_AGENT}" -o .cache/psl.dat https://publicsuffix.org/list/public_suffix_list.dat`));
  inOrder(generate, [
    'uses: actions/checkout@v7',
    'uses: actions/setup-node@v7',
    'node-version: 24',
    'cache: npm',
    'run: npm ci',
    'git show origin/bot/auth-health:auth-health.json > .cache/auth-health.json',
    `echo '{"format":1}' > .cache/auth-health.json`,
    'https://publicsuffix.org/list/public_suffix_list.dat',
    `run: ${GENERATOR}`,
    'run: npm test',
    'cp data/auth-hosts.generated.json out/list/data/',
    'cp utils/auth-hosts.generated.js out/list/utils/',
    'cp manifest.json out/list/',
    'uses: actions/upload-artifact@v7',
  ]);
  assert.match(generate, /uses: actions\/upload-artifact@v7\n {8}with:\n {10}name: auth-list\n {10}path: out\/\n {10}retention-days: 7\n {10}if-no-files-found: error\n/);
  // Only this job runs the generator, and only here is it live.
  assert.equal(workflow().match(/gen-auth-hosts\.mjs/g).length, 1);
  assert.doesNotMatch(generate, /test:e2e|test\/e2e|playwright/);
});

test('e2e runs the scenario tests on the generated list in two shards, with the commands ci.yml runs, each on its own runner', () => {
  const e2e = job('e2e');
  assert.match(e2e, /^    needs: generate$/m);
  assert.match(e2e, /^    strategy:\n      fail-fast: false\n      matrix:\n        shard: \['1\/2', '2\/2'\]\n/m);
  assert.deepEqual(uses(e2e), ['actions/checkout@v7', 'actions/setup-node@v7', 'actions/download-artifact@v8']);
  assert.match(e2e, /uses: actions\/download-artifact@v8\n {8}with:\n {10}name: auth-list\n {10}path: out\n/);
  // The artifact's three files go where generate wrote them, before anything runs.
  inOrder(e2e, [
    'uses: actions/checkout@v7',
    'uses: actions/setup-node@v7',
    'node-version: 24',
    'cache: npm',
    'uses: actions/download-artifact@v8',
    'cp out/list/data/auth-hosts.generated.json data/',
    'cp out/list/utils/auth-hosts.generated.js utils/',
    'cp out/list/manifest.json .',
    'run: npm ci',
    'run: npx playwright install --with-deps chromium',
    'run: node --test --test-concurrency=1 --test-shard="$SHARD" "test/e2e/*.spec.js"',
  ]);
  assert.match(e2e, / {8}run: node --test --test-concurrency=1 --test-shard="\$SHARD" "test\/e2e\/\*\.spec\.js"\n {8}env:\n {10}SHARD: \$\{\{ matrix\.shard \}\}\n/);
  // ci.yml's two shard commands, with the shard named.
  const ci = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8').replace(/\r\n/g, '\n');
  for (const shard of ['1/2', '2/2']) {
    assert.ok(ci.includes(`run: node --test --test-concurrency=1 --test-shard=${shard} "test/e2e/*.spec.js"`), shard);
  }
});

test('the artifact actions are pinned: upload-artifact@v7 and download-artifact@v8, with the digest check left on', () => {
  const text = workflow();
  assert.deepEqual(text.match(/actions\/(?:upload|download)-artifact@\S+/g), ['actions/upload-artifact@v7', 'actions/download-artifact@v8', 'actions/download-artifact@v8']);
  assert.deepEqual(uses(job('generate')), ['actions/checkout@v7', 'actions/setup-node@v7', 'actions/upload-artifact@v7']);
  // download-artifact fails the run when the artifact's digest does not match: that default stays.
  assert.doesNotMatch(text, /digest-mismatch/);
});

test('one run at a time: concurrency group refresh-auth-list', () => {
  assert.match(workflow(), /^concurrency:\n  group: refresh-auth-list\n  cancel-in-progress: false\n/m);
});
