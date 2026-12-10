import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './helpers/load.js';
import { isHostname as generatorIsHostname } from '../scripts/gen-auth-hosts.mjs';
import {
  checkArtifact, commandRunner, isHostname, main, planPublish, renderBodies, runPublish,
} from '../scripts/auth-list-publish.mjs';

const FIX = path.join(ROOT, 'test/fixtures/auth-gen');
const SCRIPT = path.join(ROOT, 'scripts/auth-list-publish.mjs');
const REPO = 'jonathannnty/cookie-jar';
const DATA = 'data/auth-hosts.generated.json';
const MODULE = 'utils/auth-hosts.generated.js';
const MANIFEST = 'manifest.json';
const LIST_FILES = [DATA, MODULE, MANIFEST];
const TODAY = '2026-12-07';
const LIST_BRANCH = 'bot/auth-list-20261207';
const LIST_SUBJECT = 'chore: refresh the sign-in provider list (2026-12-07)';
const REMOVAL_SUBJECT = 'chore: propose removing hosts that no longer resolve (2026-12-07)';
const GONE = 'gone.example.test';
const BOT = 'git -c user.name=github-actions[bot] -c user.email=41898282+github-actions[bot]@users.noreply.github.com';
const BASE = 'f'.repeat(40);
const BLOB = 'a'.repeat(40);
const TREE = 'b'.repeat(40);
const COMMIT = 'c'.repeat(40);

const lf = (text) => text.replace(/\r\n/g, '\n');
const read = (file) => lf(fs.readFileSync(file, 'utf8'));
const fixture = (name) => read(path.join(FIX, name));
const SUMMARY = fixture('summary.md');
const REMOVAL_SUMMARY = '# Removed on this branch: 8 or more weekly DNS failures, and no source lists it\n\n'
  + '- `gone.example.test`: 8 weeks of DNS failure, last good 2026-10-05\n';
// The health file of the run in which gone.example.test crossed the threshold.
const CROSSED_HEALTH = {
  format: 1,
  hosts: { [GONE]: { nx: 8, nxWeek: '2026-W50', lastOk: '2026-10-05', proposedAt: TODAY } },
  sources: {},
};
const PROPOSALS = [{ host: GONE, nx: 8, lastOk: '2026-10-05' }];
const PR_URL = `https://github.com/${REPO}/pull/42`;
const ISSUE_TITLE = 'Sign-in provider list: a refresh is ready for review (2026-12-07)';
// What a refused pull request falls back to, and the step that carries it.
const FALLBACK = { do: 'issue', kind: 'list', number: null, title: ISSUE_TITLE, bodyFile: 'list-issue.md' };
const createPr = (fallback = FALLBACK) => ({
  do: 'create-pr', branch: LIST_BRANCH, title: LIST_SUBJECT, bodyFile: 'list-pr.md', label: 'auth-list', fallback,
});
const DISPATCH = { do: 'dispatch-ci', branch: LIST_BRANCH };
const REFUSED = { code: 1, stderr: 'pull request create failed: GraphQL: GitHub Actions is not permitted to create or approve pull requests (createPullRequest)\n' };
const OLDER = { number: 30, branch: 'bot/auth-list-20261130' };
// How gh names the Actions bot as an author.
const BOT_AUTHOR = { login: 'app/github-actions', is_bot: true };
const NOTHING = {
  listChanged: false, crossed: [], proposals: [], removalsChanged: false, today: TODAY, openListIssues: [], openRemovalIssue: null, openPrs: [],
};

function tmpDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-publish-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function put(dir, name, text) {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

// A stand-in for the checkout: its three list files, with the line endings asked for. A
// publish run copies into it, so no test hands the real checkout to runPublish or to main.
function checkout(t, eol = '\n') {
  const root = tmpDir(t);
  for (const name of LIST_FILES) put(root, name, read(path.join(ROOT, name)).replaceAll('\n', eol));
  return root;
}

// The checkout's three list files, with `add` as further hosts.
function variant(add = []) {
  const list = JSON.parse(read(path.join(ROOT, DATA)));
  list.hosts = [...list.hosts, ...add.map((host) => ({ host, providers: ['alpha'] }))];
  const patterns = add.map((host) => `\n        ${JSON.stringify(`https://${host}/*`)},`).join('');
  return {
    [DATA]: `${JSON.stringify(list, null, 2)}\n`,
    [MODULE]: read(path.join(ROOT, MODULE)),
    [MANIFEST]: read(path.join(ROOT, MANIFEST)).replaceAll('"exclude_matches": [', `"exclude_matches": [${patterns}`),
  };
}

// An artifact as the generate job uploads it. `list` and `removals` name the hosts each variant
// adds to the checkout's list; `files` overwrites or adds any file.
function artifact(t, { list = [], removals = null, crossed = [], health = JSON.parse(fixture('health.json')), files = {} } = {}) {
  const dir = tmpDir(t);
  const all = {
    'summary.md': SUMMARY,
    'crossed.json': JSON.stringify(crossed),
    'auth-health.json': JSON.stringify(health),
  };
  for (const [name, text] of Object.entries(variant(list))) all[`list/${name}`] = text;
  if (removals) {
    for (const [name, text] of Object.entries(variant(removals))) all[`removals/${name}`] = text;
    all['removals/summary.md'] = REMOVAL_SUMMARY;
  }
  for (const [name, text] of Object.entries({ ...all, ...files })) put(dir, name, text);
  return dir;
}

// The week gone.example.test crosses the threshold: the list still holds it, the removal
// variant does not.
const crossingArtifact = (t, options = {}) => artifact(t, {
  list: ['login.alpha.test', GONE], removals: ['login.alpha.test'], crossed: JSON.parse(fixture('crossed.json')), health: CROSSED_HEALTH, ...options,
});

// What git and gh answer when a test says nothing else: no bot branch, no open issue, no open pull request.
const ANSWERS = [
  [/^git rev-parse HEAD$/, { stdout: `${BASE}\n` }],
  [/^git rev-parse --verify --quiet /, { code: 1 }],
  [/^git hash-object /, { stdout: `${BLOB}\n` }],
  [/^git mktree$/, { stdout: `${TREE}\n` }],
  [/ commit-tree /, { stdout: `${COMMIT}\n` }],
  [/^gh (issue|pr) list /, { stdout: '[]\n' }],
  [/^gh pr create /, { stdout: `${PR_URL}\n` }],
  [/^gh issue create /, { stdout: `https://github.com/${REPO}/issues/7\n` }],
];

// A command runner that runs nothing: it records each call and answers from `answers`, then ANSWERS.
function fakeExec(answers = []) {
  const calls = [];
  const exec = async (cmd, args, options = {}) => {
    const line = [cmd, ...args].join(' ');
    calls.push({ cmd, args, line, input: options.input });
    const found = [...answers, ...ANSWERS].find(([pattern]) => pattern.test(line));
    return { code: 0, stdout: '', stderr: '', ...(found ? found[1] : {}) };
  };
  const lines = (pattern = /./) => calls.map((call) => call.line).filter((line) => pattern.test(line));
  return { exec, calls, lines };
}

// Runs a plan as the command line does: the bodies are written to a work directory first.
async function publish(t, steps, { dir, answers = [], root = checkout(t), proposals = [], crossed = [] } = {}) {
  const work = tmpDir(t);
  const bodies = renderBodies({ repo: REPO, today: TODAY, summary: read(path.join(dir, 'summary.md')), proposals, crossed });
  for (const [name, text] of Object.entries(bodies)) put(work, name, text);
  const fake = fakeExec(answers);
  const result = await runPublish(steps, { exec: fake.exec, repo: REPO, artifact: dir, work, root });
  return { ...fake, result, root, work };
}

// The value of an option in a recorded call, such as the file after --body-file.
const option = (call, name) => call.args[call.args.indexOf(name) + 1];

test('no list change and no new crossing: only the health branch is pushed', async (t) => {
  const steps = planPublish(NOTHING);
  assert.deepEqual(steps, [{ do: 'push-health' }]);

  const dir = artifact(t);
  const run = await publish(t, steps, { dir });
  assert.deepEqual(run.lines(), [
    `git hash-object -w -- ${path.join(dir, 'auth-health.json')}`,
    'git rev-parse --verify --quiet refs/remotes/origin/bot/auth-health:auth-health.json',
    'git mktree',
    'git rev-parse --verify --quiet refs/remotes/origin/bot/auth-health^{commit}',
    `${BOT} commit-tree ${TREE} -m chore: record the sign-in provider list's health`,
    `git push origin ${COMMIT}:refs/heads/bot/auth-health`,
  ]);
  // The commit's tree holds auth-health.json and nothing else.
  assert.equal(run.calls.find((call) => call.line === 'git mktree').input, `100644 blob ${BLOB}\tauth-health.json\n`);
  assert.deepEqual(run.result, { outcome: 'none' });
  // The checkout's files are as they were.
  for (const name of LIST_FILES) assert.equal(read(path.join(run.root, name)), read(path.join(ROOT, name)));

  // On an existing branch the commit follows its tip, and the push is not forced.
  const tip = 'd'.repeat(40);
  const next = await publish(t, steps, {
    dir,
    answers: [[/auth-health:auth-health\.json$/, { stdout: `${'e'.repeat(40)}\n` }], [/auth-health\^\{commit\}$/, { stdout: `${tip}\n` }]],
  });
  assert.deepEqual(next.lines(/commit-tree|^git push/), [
    `${BOT} commit-tree ${TREE} -p ${tip} -m chore: record the sign-in provider list's health`,
    `git push origin ${COMMIT}:refs/heads/bot/auth-health`,
  ]);

  // When the branch already holds this health file, nothing is committed or pushed.
  const same = await publish(t, steps, { dir, answers: [[/auth-health:auth-health\.json$/, { stdout: `${BLOB}\n` }]] });
  assert.deepEqual(same.lines(/mktree|commit-tree|^git push/), []);
});

test('a changed list: a pull request is opened with the summary and label auth-list, and ci.yml is dispatched on the branch', async (t) => {
  const steps = planPublish({ ...NOTHING, listChanged: true });
  assert.deepEqual(steps, [
    { do: 'label', name: 'auth-list' },
    { do: 'push-branch', branch: LIST_BRANCH, from: 'list', subject: LIST_SUBJECT },
    createPr(),
    DISPATCH,
    { do: 'push-health' },
  ]);

  const dir = artifact(t, { list: ['login.alpha.test'] });
  const run = await publish(t, steps, { dir });
  // One commit on top of the checked-out commit, of the three files by name, then a force-push.
  const commitFile = path.join(run.work, 'commit-list.txt');
  assert.deepEqual(run.lines(/^git (rev-parse HEAD|checkout|add|push --force)|commit -F/), [
    'git rev-parse HEAD',
    `git checkout --detach ${BASE}`,
    `git add -- ${LIST_FILES.join(' ')}`,
    `${BOT} commit -F ${commitFile}`,
    `git push --force origin HEAD:refs/heads/${LIST_BRANCH}`,
  ]);
  for (const name of LIST_FILES) assert.equal(read(path.join(run.root, name)), read(path.join(dir, 'list', name)));
  assert.ok(read(path.join(run.root, DATA)).includes('"login.alpha.test"'));

  const created = run.calls.filter((call) => /^gh pr /.test(call.line));
  assert.equal(created.length, 1);
  assert.deepEqual(created[0].args, [
    'pr', 'create', '--repo', REPO, '--base', 'master', '--head', LIST_BRANCH, '--title', LIST_SUBJECT,
    '--body-file', path.join(run.work, 'list-pr.md'), '--label', 'auth-list',
  ]);
  assert.equal(read(option(created[0], '--body-file')), SUMMARY);
  // A pull request opened with the job's token starts no workflow, so CI is started by hand:
  // after the push, and after the pull request exists.
  const lines = run.lines();
  const dispatched = lines.indexOf(`gh workflow run ci.yml --repo ${REPO} --ref ${LIST_BRANCH}`);
  assert.ok(dispatched > lines.indexOf(created[0].line) && lines.indexOf(created[0].line) > lines.findIndex((line) => line.startsWith('git push --force')));
  // No issue, and nothing that merges, approves or reviews.
  assert.deepEqual(run.lines(/^gh issue |merge|approve|review/), []);
  assert.deepEqual(run.result, { outcome: 'pr' });
});

test('pull request creation refused: one auth-list issue is opened, or the open one updated, naming the branch and its compare link; no dispatch', async (t) => {
  const dir = artifact(t, { list: ['login.alpha.test'] });
  const steps = planPublish({ ...NOTHING, listChanged: true });
  const refusals = [REFUSED, { code: 1, stderr: 'GRAPHQL: GITHUB ACTIONS IS NOT PERMITTED TO CREATE OR APPROVE PULL REQUESTS' }];
  for (const refusal of refusals) {
    const run = await publish(t, steps, { dir, answers: [[/^gh pr create/, refusal]] });
    const issues = run.calls.filter((call) => /^gh issue /.test(call.line));
    assert.equal(issues.length, 1);
    assert.deepEqual(issues[0].args, [
      'issue', 'create', '--repo', REPO, '--title', ISSUE_TITLE, '--body-file', path.join(run.work, 'list-issue.md'), '--label', 'auth-list',
    ]);
    const body = read(option(issues[0], '--body-file'));
    assert.ok(body.startsWith(
      "The weekly job could not open a pull request: the repository setting 'Allow GitHub Actions to create and approve pull requests' is off.\n\n"
      + 'The weekly job refreshed the sign-in provider list, and its unit and browser tests passed. Branch `bot/auth-list-20261207` is ready for review: '
      + 'https://github.com/jonathannnty/cookie-jar/compare/master...bot/auth-list-20261207?expand=1\n\n',
    ));
    assert.ok(body.endsWith(SUMMARY));
    assert.deepEqual(run.lines(/^gh workflow/), []);
    // The branch is there for the owner, and the health file is still recorded.
    assert.deepEqual(run.lines(/^git push/), [
      `git push --force origin HEAD:refs/heads/${LIST_BRANCH}`,
      `git push origin ${COMMIT}:refs/heads/bot/auth-health`,
    ]);
    assert.deepEqual(run.result, { outcome: 'issue' });
  }

  // With an issue already open, that one is updated in place. The older pull request and
  // the issue stay open: there is no new pull request to point them to.
  const again = planPublish({ ...NOTHING, listChanged: true, openListIssues: [12], openPrs: [OLDER] });
  const rerun = await publish(t, again, { dir, answers: [[/^gh pr create/, REFUSED]] });
  assert.deepEqual(rerun.lines(/^gh (issue|workflow) |^gh pr close/), [
    `gh issue edit 12 --repo ${REPO} --title ${ISSUE_TITLE} --body-file ${path.join(rerun.work, 'list-issue.md')}`,
  ]);

  // Any other failure is a failure: no issue hides it. GitHub's general "no permission" answer
  // is one of them: it does not say that the setting is off.
  for (const stderr of ['HTTP 502: Bad Gateway', 'GraphQL: Resource not accessible by integration (addLabelsToLabelable)', 'a pull request for branch "bot/auth-list-20261207" into branch "master" already exists']) {
    const fake = fakeExec([[/^gh pr create/, { code: 1, stderr }]]);
    await assert.rejects(runPublish(steps, { exec: fake.exec, repo: REPO, artifact: dir, work: tmpDir(t), root: checkout(t) }), /gh pr create .* failed \(exit 1\)/);
    assert.deepEqual(fake.lines(/^gh (issue|workflow) |^gh pr close/), []);
  }
  // A pull request that gh does not name cannot be linked or checked.
  const unnamed = fakeExec([[/^gh pr create/, { stdout: 'Warning: 1 uncommitted change\n' }]]);
  await assert.rejects(runPublish(steps, { exec: unnamed.exec, repo: REPO, artifact: dir, work: tmpDir(t), root: checkout(t) }), /did not name the pull request/);
});

test('an older open bot pull request is closed as superseded, with a link to the new one', async (t) => {
  const steps = planPublish({ ...NOTHING, listChanged: true, openPrs: [OLDER] });
  assert.deepEqual(steps, [
    { do: 'label', name: 'auth-list' },
    { do: 'push-branch', branch: LIST_BRANCH, from: 'list', subject: LIST_SUBJECT },
    createPr(),
    DISPATCH,
    { do: 'close-pr', number: 30, comment: "Superseded by {pr}, which holds this week's list." },
    { do: 'push-health' },
  ]);
  const run = await publish(t, steps, { dir: artifact(t, { list: ['login.alpha.test'] }) });
  const lines = run.lines(/^gh pr /);
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^gh pr create .* --head bot\/auth-list-20261207 /);
  // Its branch goes with it: a dated branch is the bot's own and is never used again.
  assert.equal(lines[1], `gh pr close 30 --repo ${REPO} --comment Superseded by ${PR_URL}, which holds this week's list. --delete-branch`);
  assert.deepEqual(run.result, { outcome: 'pr' });
});

test("a re-run after a run that opened today's pull request but failed before close-pr closes the older pull request and deletes its branch", async (t) => {
  // The plan: today's pull request is open, so none is opened, and it is named by its number.
  const steps = planPublish({ ...NOTHING, listChanged: true, openListIssues: [12], openPrs: [OLDER, { number: 42, branch: LIST_BRANCH }] });
  assert.deepEqual(steps, [
    { do: 'label', name: 'auth-list' },
    { do: 'push-branch', branch: LIST_BRANCH, from: 'list', subject: LIST_SUBJECT },
    DISPATCH,
    { do: 'close-pr', number: 30, comment: "Superseded by #42, which holds this week's list." },
    { do: 'close-issue', number: 12, comment: 'The weekly job opened #42 for this list.' },
    { do: 'push-health' },
  ]);

  // The command line: the first run opened #42 and stopped at the dispatch. The second finishes.
  const dir = artifact(t, { list: ['login.alpha.test'] });
  const open = (prs, issues = []) => [
    [/^gh pr list /, { stdout: JSON.stringify(prs) }],
    [/^gh issue list .*--label auth-list --state/, { stdout: JSON.stringify(issues) }],
  ];
  const older = { number: 30, headRefName: 'bot/auth-list-20261130', author: BOT_AUTHOR };
  const leftover = [{ number: 12, author: BOT_AUTHOR }];
  const run = (answers) => {
    const fake = fakeExec(answers);
    return main(['--artifact', dir], { env: { GITHUB_REPOSITORY: REPO }, exec: fake.exec, log() {}, root: checkout(t), today: TODAY }).then(() => fake);
  };
  await assert.rejects(run([...open([older], leftover), [/^gh workflow run/, { code: 1, stderr: 'HTTP 500' }]]), /gh workflow run .* failed/);

  const second = await run(open([older, { number: 42, headRefName: LIST_BRANCH, author: BOT_AUTHOR }], leftover));
  assert.deepEqual(second.lines(/^gh (pr|issue) (create|edit|close)|^gh workflow/), [
    `gh workflow run ci.yml --repo ${REPO} --ref ${LIST_BRANCH}`,
    `gh pr close 30 --repo ${REPO} --comment Superseded by #42, which holds this week's list. --delete-branch`,
    `gh issue close 12 --repo ${REPO} --comment The weekly job opened #42 for this list.`,
  ]);

  // The third finds nothing left, and closes nothing.
  const third = await run(open([{ number: 42, headRefName: LIST_BRANCH, author: BOT_AUTHOR }]));
  assert.deepEqual(third.lines(/^gh (pr|issue) (create|edit|close)/), []);
});

test('two superseded pull requests are both closed', async (t) => {
  const older = [OLDER, { number: 21, branch: 'bot/auth-list-20261123' }];
  const closes = (steps) => steps.filter((step) => step.do === 'close-pr').map((step) => step.number);
  assert.deepEqual(closes(planPublish({ ...NOTHING, listChanged: true, openPrs: older })), [30, 21]);
  assert.deepEqual(closes(planPublish({ ...NOTHING, listChanged: true, openPrs: [...older, { number: 42, branch: LIST_BRANCH }] })), [30, 21]);

  const steps = planPublish({ ...NOTHING, listChanged: true, openListIssues: [12, 13], openPrs: older });
  const run = await publish(t, steps, { dir: artifact(t, { list: ['login.alpha.test'] }) });
  assert.deepEqual(run.lines(/^gh (pr|issue) close/), [
    `gh pr close 30 --repo ${REPO} --comment Superseded by ${PR_URL}, which holds this week's list. --delete-branch`,
    `gh pr close 21 --repo ${REPO} --comment Superseded by ${PR_URL}, which holds this week's list. --delete-branch`,
    `gh issue close 12 --repo ${REPO} --comment The weekly job opened ${PR_URL} for this list.`,
    `gh issue close 13 --repo ${REPO} --comment The weekly job opened ${PR_URL} for this list.`,
  ]);
  // Only a superseded pull request loses its branch: today's branch is never deleted.
  for (const line of run.lines(/--delete-branch/)) assert.match(line, /^gh pr close (30|21) /);
});

test('a run with nothing superseded plans no close', () => {
  const closes = (input) => planPublish({ ...NOTHING, ...input }).filter((step) => step.do.startsWith('close'));
  assert.deepEqual(closes({ listChanged: true }), []);
  assert.deepEqual(closes({ listChanged: true, openPrs: [{ number: 42, branch: LIST_BRANCH }] }), []);
  assert.deepEqual(closes({}), []);
  assert.deepEqual(closes({ crossed: [GONE], proposals: PROPOSALS, removalsChanged: true, openRemovalIssue: 5 }), []);
});

test('a week whose list matches master closes the open bot pull request and the bot fallback issue, and pushes no list branch', async (t) => {
  const comment = "This week's list matches `master` again, so there is nothing to merge. The weekly job closed this pull request.";
  const issueComment = "This week's list matches `master` again, so there is nothing to merge. The weekly job closed this issue.";
  const steps = planPublish({ ...NOTHING, openListIssues: [12], openPrs: [OLDER, { number: 21, branch: 'bot/auth-list-20261123' }] });
  assert.deepEqual(steps, [
    { do: 'close-pr', number: 30, comment },
    { do: 'close-pr', number: 21, comment },
    { do: 'close-issue', number: 12, comment: issueComment },
    { do: 'push-health' },
  ]);
  const run = await publish(t, steps, { dir: artifact(t) });
  assert.deepEqual(run.lines(/^gh /), [
    `gh pr close 30 --repo ${REPO} --comment ${comment} --delete-branch`,
    `gh pr close 21 --repo ${REPO} --comment ${comment} --delete-branch`,
    `gh issue close 12 --repo ${REPO} --comment ${issueComment}`,
  ]);
  assert.deepEqual(run.lines(/^git push/), [`git push origin ${COMMIT}:refs/heads/bot/auth-health`]);
  assert.deepEqual(run.result, { outcome: 'none' });

  // The removal branch, its issue and the health file go on as in any week.
  const withRemoval = planPublish({ ...NOTHING, crossed: [GONE], proposals: PROPOSALS, removalsChanged: true, openRemovalIssue: 5, openPrs: [OLDER] });
  assert.deepEqual(withRemoval.map((step) => (step.do === 'issue' ? `issue ${step.kind} ${step.number}` : step.branch ? `${step.do} ${step.branch}` : step.do)), [
    'label', 'close-pr', 'push-branch bot/auth-removals', 'issue removal 5', 'push-health',
  ]);

  // The command line: an unchanged list, with the bot's pull request and a person's still open.
  const fake = fakeExec([
    [/^gh pr list /, { stdout: JSON.stringify([
      { number: 30, headRefName: 'bot/auth-list-20261130', author: BOT_AUTHOR },
      { number: 31, headRefName: 'bot/auth-list-20261130', author: { login: 'jonathannnty', is_bot: false } },
    ]) }],
    [/^gh issue list .*--label auth-list --state/, { stdout: JSON.stringify([{ number: 12, author: BOT_AUTHOR }, { number: 9, author: { login: 'jonathannnty' } }]) }],
  ]);
  assert.equal(await main(['--artifact', artifact(t)], { env: { GITHUB_REPOSITORY: REPO }, exec: fake.exec, log() {}, root: checkout(t), today: TODAY }), 0);
  assert.deepEqual(fake.lines(/^gh (pr|issue) (create|edit|close)|^gh (workflow|label)|^git push --force/), [
    `gh pr close 30 --repo ${REPO} --comment ${comment} --delete-branch`,
    `gh issue close 12 --repo ${REPO} --comment ${issueComment}`,
  ]);
});

test('only what the Actions bot opened is the bot\'s: a person\'s issue or pull request that carries a label is never edited or closed', async (t) => {
  const person = { login: 'jonathannnty', is_bot: false };
  const listIssues = (issues) => [/^gh issue list .*--label auth-list --state/, { stdout: JSON.stringify(issues) }];
  const removalIssues = (issues) => [/^gh issue list .*--label auth-list-removal --state/, { stdout: JSON.stringify(issues) }];
  const prs = (found) => [/^gh pr list /, { stdout: JSON.stringify(found) }];
  const run = async (dir, answers) => {
    const fake = fakeExec(answers);
    assert.equal(await main(['--artifact', dir], { env: { GITHUB_REPOSITORY: REPO }, exec: fake.exec, log() {}, root: checkout(t), today: TODAY }), 0);
    return fake;
  };
  const touched = (fake) => fake.lines(/^gh (issue|pr) (edit|close|create)/).map((line) => line.split(' ').slice(0, 4).join(' '));
  const changed = artifact(t, { list: ['login.alpha.test'] });

  // A person's open issue under auth-list: the fallback opens the bot's own, and a pull request closes nothing.
  const refused = await run(changed, [listIssues([{ number: 9, author: person }]), [/^gh pr create/, REFUSED]]);
  assert.deepEqual(touched(refused), ['gh pr create --repo', 'gh issue create --repo']);
  const opened = await run(changed, [listIssues([{ number: 9, author: person }])]);
  assert.deepEqual(touched(opened), ['gh pr create --repo']);

  // The same under auth-list-removal: a new issue, and the person's is left as it is.
  const crossing = await run(crossingArtifact(t), [removalIssues([{ number: 9, author: person }])]);
  assert.deepEqual(touched(crossing).filter((line) => line.startsWith('gh issue')), ['gh issue create --repo']);
  assert.equal(crossing.lines(/^gh issue create .* --label auth-list-removal$/).length, 1);

  // A person's pull request from a bot/auth-list-… branch is never closed, and is not today's.
  const theirs = await run(changed, [prs([
    { number: 31, headRefName: 'bot/auth-list-20261130', author: person },
    { number: 43, headRefName: LIST_BRANCH, author: person },
    { number: 44, headRefName: 'bot/auth-list-20261123', author: { login: 'github-actions', is_bot: false } },
    { number: 45, headRefName: 'bot/auth-list-20261116' },
  ])]);
  assert.deepEqual(touched(theirs), ['gh pr create --repo']);

  // The bot's own are found under each way gh may name the Actions bot.
  for (const author of [BOT_AUTHOR, { login: 'github-actions[bot]' }, { login: 'github-actions', is_bot: true }]) {
    const own = await run(crossingArtifact(t), [
      listIssues([{ number: 12, author }]), removalIssues([{ number: 5, author }]),
      prs([{ number: 30, headRefName: 'bot/auth-list-20261130', author }]),
    ]);
    assert.deepEqual(touched(own), ['gh pr create --repo', 'gh pr close 30', 'gh issue close 12', 'gh issue edit 5']);
  }
});

test('the removal branch never gets a pull request from the bot', async (t) => {
  const crossing = { crossed: [GONE], proposals: PROPOSALS, removalsChanged: true };
  const inputs = [
    crossing,
    { ...crossing, listChanged: true },
    { ...crossing, listChanged: true, openPrs: [OLDER] },
    { ...crossing, openPrs: [OLDER] },
    { proposals: PROPOSALS, openRemovalIssue: 5, openPrs: [OLDER] },
  ];
  for (const input of inputs) {
    const steps = planPublish({ ...NOTHING, ...input });
    assert.ok(steps.some((step) => step.do === 'push-branch' && step.branch === 'bot/auth-removals'));
    for (const step of steps) {
      if (['create-pr', 'dispatch-ci'].includes(step.do)) assert.equal(step.branch, LIST_BRANCH);
      if (step.do === 'close-pr') assert.equal(step.number, 30);
    }
    // Without a list change, no pull request is opened and no CI is started.
    if (!input.listChanged) assert.deepEqual(steps.filter((step) => ['create-pr', 'dispatch-ci'].includes(step.do)), []);
  }

  const dir = crossingArtifact(t);
  const alone = await publish(t, planPublish({ ...NOTHING, ...crossing }), { dir, proposals: PROPOSALS, crossed: [GONE] });
  assert.deepEqual(alone.lines(/^gh (pr|workflow) /), []);
  assert.deepEqual(alone.lines(/^git push --force/), ['git push --force origin HEAD:refs/heads/bot/auth-removals']);

  const both = await publish(t, planPublish({ ...NOTHING, ...crossing, listChanged: true }), { dir, proposals: PROPOSALS, crossed: [GONE] });
  assert.equal(both.lines(/^gh pr create /).length, 1);
  for (const line of both.lines(/^gh (pr|workflow) /)) assert.ok(!line.includes('auth-removals'), line);
  // The removal waits in its issue, even when the list's pull request was opened.
  assert.equal(both.lines(/^gh issue create .* --label auth-list-removal$/).length, 1);
});

test("the branch commit's body is the summary, so a pull request opened from the compare link starts with it", async (t) => {
  const dir = crossingArtifact(t);
  const steps = planPublish({ ...NOTHING, listChanged: true, crossed: [GONE], proposals: PROPOSALS, removalsChanged: true });
  const run = await publish(t, steps, { dir, proposals: PROPOSALS, crossed: [GONE] });
  const messages = run.calls.filter((call) => / commit -F /.test(call.line)).map((call) => read(option(call, '-F')));
  assert.deepEqual(messages, [`${LIST_SUBJECT}\n\n${SUMMARY}`, `${REMOVAL_SUBJECT}\n\n${REMOVAL_SUMMARY}`]);
});

test('a re-run the same day reuses the branch and the open pull request: nothing is duplicated', async (t) => {
  // The plan: the force-push updates the open pull request, and CI is started again, because a
  // push made with the job's token starts no workflow either.
  assert.deepEqual(planPublish({ ...NOTHING, listChanged: true, openPrs: [{ number: 42, branch: LIST_BRANCH }] }), [
    { do: 'label', name: 'auth-list' },
    { do: 'push-branch', branch: LIST_BRANCH, from: 'list', subject: LIST_SUBJECT },
    DISPATCH,
    { do: 'push-health' },
  ]);

  const dir = artifact(t, { list: ['login.alpha.test'] });
  const root = checkout(t);
  // Each run starts from a fresh checkout, as each job does.
  const run = async (answers) => {
    for (const name of LIST_FILES) put(root, name, read(path.join(ROOT, name)));
    const fake = fakeExec(answers);
    const code = await main(['--artifact', dir], { env: { GITHUB_REPOSITORY: REPO }, exec: fake.exec, log() {}, root, today: TODAY });
    assert.equal(code, 0);
    return fake;
  };
  const first = await run([]);
  assert.equal(first.lines(/^gh pr create /).length, 1);

  // The second run finds the first one's pull request. Someone else's pull request that
  // carries the label is not the bot's.
  const open = JSON.stringify([{ number: 50, headRefName: 'feature/x', author: BOT_AUTHOR }, { number: 42, headRefName: LIST_BRANCH, author: BOT_AUTHOR }]);
  const second = await run([[/^gh pr list /, { stdout: open }]]);
  assert.deepEqual(second.lines(/^gh (pr|issue) list/), [
    `gh issue list --repo ${REPO} --label auth-list --state open --json number,author`,
    `gh issue list --repo ${REPO} --label auth-list-removal --state open --json number,author`,
    `gh pr list --repo ${REPO} --label auth-list --state open --json number,headRefName,author`,
  ]);
  assert.deepEqual(second.lines(/^gh (pr|issue) (create|edit|close)/), []);
  assert.deepEqual(second.lines(/^git push --force/), first.lines(/^git push --force/));
  assert.deepEqual(second.lines(/^git push --force/), [`git push --force origin HEAD:refs/heads/${LIST_BRANCH}`]);
  assert.deepEqual(second.lines(/^gh workflow/), [`gh workflow run ci.yml --repo ${REPO} --ref ${LIST_BRANCH}`]);

  // Only the bot's branches count: with nothing but another pull request open, one is opened.
  const other = await run([[/^gh pr list /, { stdout: JSON.stringify([{ number: 50, headRefName: 'feature/x', author: BOT_AUTHOR }]) }]]);
  assert.equal(other.lines(/^gh pr create /).length, 1);
  assert.deepEqual(other.lines(/^gh pr close/), []);
});

test('a pull request opened while a fallback issue is open closes that issue with a link', async (t) => {
  const steps = planPublish({ ...NOTHING, listChanged: true, openListIssues: [12] });
  assert.deepEqual(steps, [
    { do: 'label', name: 'auth-list' },
    { do: 'push-branch', branch: LIST_BRANCH, from: 'list', subject: LIST_SUBJECT },
    createPr({ ...FALLBACK, number: 12 }),
    DISPATCH,
    { do: 'close-issue', number: 12, comment: 'The weekly job opened {pr} for this list.' },
    { do: 'push-health' },
  ]);
  const dir = artifact(t, { list: ['login.alpha.test'] });
  const run = await publish(t, steps, { dir });
  assert.deepEqual(run.lines(/^gh issue /), [`gh issue close 12 --repo ${REPO} --comment The weekly job opened ${PR_URL} for this list.`]);
  assert.ok(run.lines().indexOf(run.lines(/^gh issue close/)[0]) > run.lines().indexOf(run.lines(/^gh pr create/)[0]));

  // Refused again: the issue is updated, and stays open.
  const refused = await publish(t, steps, { dir, answers: [[/^gh pr create/, REFUSED]] });
  assert.deepEqual(refused.lines(/^gh issue /).map((line) => line.split(' ').slice(0, 4).join(' ')), ['gh issue edit 12']);
  // A pull request that is already open closes the leftover issue too, and is named by its number.
  const updated = planPublish({ ...NOTHING, listChanged: true, openListIssues: [12], openPrs: [{ number: 42, branch: LIST_BRANCH }] });
  assert.deepEqual(updated.filter((step) => step.do.startsWith('close')), [{ do: 'close-issue', number: 12, comment: 'The weekly job opened #42 for this list.' }]);
});

test('a host first crossing the threshold: bot/auth-removals is pushed without it, and the removal issue is opened or updated, naming it with its weeks of failure', async (t) => {
  const steps = planPublish({ ...NOTHING, crossed: [GONE], proposals: PROPOSALS, removalsChanged: true });
  const title = 'Sign-in provider list: hosts proposed for removal';
  assert.deepEqual(steps, [
    { do: 'label', name: 'auth-list-removal' },
    { do: 'push-branch', branch: 'bot/auth-removals', from: 'removals', subject: REMOVAL_SUBJECT },
    { do: 'issue', kind: 'removal', number: null, title, bodyFile: 'removal-issue.md' },
    { do: 'push-health' },
  ]);

  const dir = crossingArtifact(t);
  const run = await publish(t, steps, { dir, proposals: PROPOSALS, crossed: [GONE] });
  assert.deepEqual(run.lines(/^git push --force/), ['git push --force origin HEAD:refs/heads/bot/auth-removals']);
  // The pushed list is the removal variant: the week's list without the host.
  const pushed = JSON.parse(read(path.join(run.root, DATA))).hosts.map(({ host }) => host);
  assert.ok(pushed.includes('login.alpha.test'));
  assert.ok(!pushed.includes(GONE));
  for (const name of LIST_FILES) assert.equal(read(path.join(run.root, name)), read(path.join(dir, 'removals', name)));

  const issue = run.calls.find((call) => /^gh issue create/.test(call.line));
  assert.deepEqual(issue.args, [
    'issue', 'create', '--repo', REPO, '--title', title, '--body-file', path.join(run.work, 'removal-issue.md'), '--label', 'auth-list-removal',
  ]);
  const body = read(option(issue, '--body-file'));
  assert.ok(body.includes('- `gone.example.test`: 8 weeks of DNS failure, last good 2026-10-05 (new this week)\n'));
  assert.ok(body.includes('https://github.com/jonathannnty/cookie-jar/compare/master...bot/auth-removals?expand=1'));
  assert.ok(body.includes('Removals wait for the owner. The bot never merges this branch; a pull request opened from it names the same hosts in its summary.'));
  assert.deepEqual(run.lines(/^gh pr /), []);
  assert.deepEqual(run.result, { outcome: 'issue' });

  // An issue that is already open is updated, not doubled.
  const open = planPublish({ ...NOTHING, crossed: [GONE], proposals: PROPOSALS, removalsChanged: true, openRemovalIssue: 5 });
  assert.deepEqual(open[2], { do: 'issue', kind: 'removal', number: 5, title, bodyFile: 'removal-issue.md' });
});

test("a standing proposal rebuilds bot/auth-removals on the week's list without reopening the issue; with no proposal left, nothing is pushed there", () => {
  const kinds = (input) => planPublish({ ...NOTHING, ...input }).map((step) => (step.branch ? `${step.do} ${step.branch}` : step.do));
  const standing = { proposals: PROPOSALS };
  // Nothing new and no change: the branch is rebuilt, and no issue is touched.
  assert.deepEqual(kinds({ ...standing, openRemovalIssue: 5 }), ['push-branch bot/auth-removals', 'push-health']);
  // The branch changed: the open issue's body is refreshed.
  const refreshed = planPublish({ ...NOTHING, ...standing, removalsChanged: true, openRemovalIssue: 5 });
  assert.deepEqual(refreshed.map((step) => step.do), ['label', 'push-branch', 'issue', 'push-health']);
  assert.equal(refreshed[2].number, 5);
  // The owner closed the issue: a standing proposal does not reopen it.
  assert.deepEqual(kinds({ ...standing, removalsChanged: true }), ['push-branch bot/auth-removals', 'push-health']);
  // No proposal left.
  assert.deepEqual(kinds({ removalsChanged: true, openRemovalIssue: 5 }), ['push-health']);
  // The removal body lists every standing proposal, and marks only the new ones.
  const body = renderBodies({
    repo: REPO, today: TODAY, summary: SUMMARY, crossed: [], proposals: [...PROPOSALS, { host: 'never.example.test', nx: 11, lastOk: null }],
  })['removal-issue.md'];
  assert.ok(body.includes('- `gone.example.test`: 8 weeks of DNS failure, last good 2026-10-05\n'));
  assert.ok(body.includes('- `never.example.test`: 11 weeks of DNS failure, never seen good\n'));
});

test('checkArtifact refuses an extra file, a manifest change outside exclude_matches, a host that is not a hostname, and a health file that does not parse', async (t) => {
  assert.deepEqual(await checkArtifact(artifact(t), ROOT), { ok: true, problems: [] });
  assert.deepEqual(await checkArtifact(artifact(t, { list: ['login.alpha.test'] }), ROOT), { ok: true, problems: [] });
  assert.deepEqual(await checkArtifact(crossingArtifact(t), ROOT), { ok: true, problems: [] });

  const refused = async (options, pattern) => {
    const { ok, problems } = await checkArtifact(artifact(t, options), ROOT);
    assert.equal(ok, false);
    assert.equal(problems.length, 1, problems.join('\n'));
    assert.match(problems[0], pattern);
  };
  const good = variant();
  const withList = (change) => {
    const list = JSON.parse(good[DATA]);
    change(list);
    return JSON.stringify(list);
  };

  await refused({ files: { 'list/background.js': '// not a list file\n' } }, /unexpected file: list\/background\.js/);
  await refused({ files: { 'package.json': '{}' } }, /unexpected file: package\.json/);
  await refused({ files: { 'removals/summary.md': REMOVAL_SUMMARY } }, /removals\/ is incomplete: it lacks data\/auth-hosts\.generated\.json, utils\/auth-hosts\.generated\.js, manifest\.json/);

  await refused(
    { files: { 'list/manifest.json': good[MANIFEST].replace('"storage",', '"storage",\n    "webRequest",') } },
    /list\/manifest\.json differs from the checkout outside exclude_matches/,
  );
  // Closing the array early, to write another key after it, is a change outside it too.
  await refused(
    { files: { 'list/manifest.json': good[MANIFEST].replace('"exclude_matches": [', '"exclude_matches": [], "js": ["evil.js"], "x": [') } },
    /list\/manifest\.json differs from the checkout outside exclude_matches/,
  );
  await refused(
    { files: { 'list/manifest.json': good[MANIFEST].replace('"exclude_matches": [', '"exclude_matches": [\n        "<all_urls>",') } },
    /list\/manifest\.json: "<all_urls>" is not a pattern the list gives/,
  );

  for (const name of ['*.evil.test', 'a.okta.com/*', 'okta.com:443', 'x".alpha.test', 'Login.Alpha.test', '.alpha.test']) {
    await refused(
      { files: { 'list/data/auth-hosts.generated.json': withList((list) => list.hosts.push({ host: name, providers: ['alpha'] })) } },
      /list\/data\/auth-hosts\.generated\.json: .* is not a hostname/,
    );
  }
  await refused(
    { files: { 'list/data/auth-hosts.generated.json': withList((list) => list.suffixes.push({ suffix: '*.evil.test', providers: ['alpha'] })) } },
    /is not a hostname/,
  );
  await refused(
    { files: { 'list/data/auth-hosts.generated.json': withList((list) => list.carried.suffixes.push('evil test')) } },
    /is not a hostname/,
  );
  await refused(
    { files: { 'list/data/auth-hosts.generated.json': withList((list) => list.pathRules.push({ host: 'evil.test/x', prefixes: ['/login'], providers: ['alpha'] })) } },
    /is not a hostname/,
  );
  // The module is the checkout's own code around data: nothing else.
  await refused(
    { files: { 'list/utils/auth-hosts.generated.js': good[MODULE].replace(');\n', '); fetch("https://evil.test");\n') } },
    /list\/utils\/auth-hosts\.generated\.js differs from the checkout outside its data/,
  );

  await refused({ files: { 'auth-health.json': '{"format":1,' } }, /auth-health\.json does not parse/);
  await refused({ files: { 'crossed.json': 'gone.example.test' } }, /crossed\.json does not parse/);
  // A new crossing without the branch that proposes it.
  await refused({ crossed: [GONE], health: CROSSED_HEALTH }, /removals\/ is missing/);
  // A proposal's name goes into an issue: it is a hostname or the artifact is refused.
  await refused(
    { health: { format: 1, hosts: { '[x](https://evil.test)': { nx: 8, lastOk: null, proposedAt: TODAY } } }, removals: [] },
    /auth-health\.json: .* is not a hostname/,
  );
});

test('checkArtifact compares with \\r\\n normalised: a checkout with CRLF line endings passes', async (t) => {
  const crlf = checkout(t, '\r\n');
  assert.ok(fs.readFileSync(path.join(crlf, MANIFEST), 'utf8').includes('\r\n'));
  assert.deepEqual(await checkArtifact(artifact(t, { list: ['login.alpha.test'] }), crlf), { ok: true, problems: [] });

  // And the other way round: an artifact written with CRLF, against a checkout with LF.
  const files = Object.fromEntries(Object.entries(variant()).map(([name, text]) => [`list/${name}`, text.replaceAll('\n', '\r\n')]));
  assert.deepEqual(await checkArtifact(artifact(t, { files }), checkout(t)), { ok: true, problems: [] });

  // Line endings alone are no change to the list: the command line plans no list branch.
  const printed = [];
  const code = await main(['--artifact', artifact(t), '--dry-run'], {
    env: { GITHUB_REPOSITORY: REPO }, exec: async () => { throw new Error('a dry run runs nothing'); }, log: (text) => printed.push(text), root: crlf, today: TODAY,
  });
  assert.equal(code, 0);
  assert.ok(!printed.join('\n').includes('bot/auth-list-'));
});

test('labels are created (gh label create --force) before first use', async (t) => {
  const steps = planPublish({ ...NOTHING, listChanged: true, crossed: [GONE], proposals: PROPOSALS, removalsChanged: true });
  assert.deepEqual(steps.slice(0, 2), [{ do: 'label', name: 'auth-list' }, { do: 'label', name: 'auth-list-removal' }]);
  const run = await publish(t, steps, { dir: crossingArtifact(t), proposals: PROPOSALS, crossed: [GONE] });
  const lines = run.lines();
  for (const label of ['auth-list', 'auth-list-removal']) {
    const created = lines.indexOf(`gh label create ${label} --repo ${REPO} --force`);
    const used = lines.findIndex((line) => line.endsWith(`--label ${label}`));
    assert.ok(created >= 0 && used > created, `${label}: created at ${created}, used at ${used}`);
  }
  // A plan that uses no label creates none.
  assert.ok(!planPublish({ ...NOTHING, proposals: PROPOSALS }).some((step) => step.do === 'label'));
});

test('no token appears in any command argument or URL', async (t) => {
  const token = 'ghs_0123456789abcdefSENTINEL';
  const saved = { GH_TOKEN: process.env.GH_TOKEN, GITHUB_TOKEN: process.env.GITHUB_TOKEN };
  t.after(() => {
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  process.env.GH_TOKEN = token;
  process.env.GITHUB_TOKEN = token;

  const fake = fakeExec();
  const printed = [];
  const code = await main(['--artifact', crossingArtifact(t)], {
    env: { GITHUB_REPOSITORY: REPO, GH_TOKEN: token, GITHUB_TOKEN: token }, exec: fake.exec, log: (text) => printed.push(text), root: checkout(t), today: TODAY,
  });
  assert.equal(code, 0);
  assert.ok(fake.lines(/^git push/).length >= 3);
  assert.equal(fake.lines(/^gh issue create/).length, 1);
  assert.equal(fake.lines(/^gh pr create/).length, 1);
  assert.equal(fake.lines(/^gh workflow run/).length, 1);
  for (const call of fake.calls) {
    const said = `${call.line}\n${call.input ?? ''}`;
    assert.ok(!said.includes(token), call.line);
    // No credential in a URL, and no header that carries one.
    assert.doesNotMatch(said, /:\/\/[^/\s]*@|x-access-token|authorization|extraheader/i, call.line);
  }
  // Every push names the remote, never a URL.
  for (const line of fake.lines(/^git push/)) assert.match(line, /^git push (--force )?origin \S+:refs\/heads\/bot\/auth-[a-z0-9-]+$/);
  assert.ok(!printed.join('\n').includes(token));
  // The script never reads a token: git and gh take it from the job's environment themselves.
  assert.doesNotMatch(read(SCRIPT), /GH_TOKEN|GITHUB_TOKEN/);
});

test('any gh or git failure fails the run', async (t) => {
  const dir = crossingArtifact(t);
  const steps = planPublish({ ...NOTHING, listChanged: true, crossed: [GONE], proposals: PROPOSALS, removalsChanged: true });
  const failing = [
    /^gh label create/, /^git checkout/, /^git add/, / commit -F /, /^git push --force/, /^gh issue create/,
    /^gh pr create/, /^gh workflow run/,
    /^git hash-object/, /^git mktree/, / commit-tree /, /^git push origin/,
  ];
  for (const pattern of failing) {
    await assert.rejects(
      publish(t, steps, { dir, proposals: PROPOSALS, crossed: [GONE], answers: [[pattern, { code: 1, stderr: 'fatal: it broke' }]] }),
      /^Error: (git|gh) .* failed \(exit 1\): fatal: it broke$/,
      String(pattern),
    );
  }
  // A lookup that fails for another reason than "not there" is a failure too.
  await assert.rejects(
    publish(t, steps, { dir, proposals: PROPOSALS, crossed: [GONE], answers: [[/^git rev-parse --verify/, { code: 128, stderr: 'fatal: not a git repository' }]] }),
    /failed \(exit 128\)/,
  );
  const closing = planPublish({ ...NOTHING, listChanged: true, openListIssues: [12], openPrs: [OLDER] });
  for (const pattern of [/^gh pr close/, /^gh issue close/]) {
    await assert.rejects(publish(t, closing, { dir, answers: [[pattern, { code: 1, stderr: 'fatal: it broke' }]] }), /failed \(exit 1\): fatal: it broke$/, String(pattern));
  }
  // So is a command that could not be started.
  const broken = async () => { throw new Error('spawn gh ENOENT'); };
  await assert.rejects(runPublish(steps, { exec: broken, repo: REPO, artifact: dir, work: tmpDir(t), root: checkout(t) }), /spawn gh ENOENT/);

  // The command line: a failed lookup of the open issues rejects, before anything is pushed.
  const fake = fakeExec([[/^gh issue list/, { code: 4, stderr: 'gh: authentication required' }]]);
  await assert.rejects(
    main(['--artifact', dir], { env: { GITHUB_REPOSITORY: REPO }, exec: fake.exec, log() {}, root: checkout(t), today: TODAY }),
    /gh issue list .* failed \(exit 4\)/,
  );
  assert.deepEqual(fake.lines(/push|create/), []);
  // A checkout that is not on master is refused: the bot's branches are built on master.
  const offMaster = fakeExec([[/^git merge-base --is-ancestor HEAD origin\/master$/, { code: 1 }]]);
  const printed = [];
  assert.equal(await main(['--artifact', dir], {
    env: { GITHUB_REPOSITORY: REPO }, exec: offMaster.exec, log: (text) => printed.push(text), root: checkout(t), today: TODAY,
  }), 1);
  assert.match(printed.join('\n'), /not on master/);
  assert.deepEqual(offMaster.lines(), ['git merge-base --is-ancestor HEAD origin/master']);
});

test('--dry-run prints the steps and runs no command', async (t) => {
  const exec = async (cmd, args) => { throw new Error(`a dry run ran ${cmd} ${args.join(' ')}`); };
  const root = checkout(t);
  const printed = [];
  const run = (argv, env = { GITHUB_REPOSITORY: REPO }) => main(argv, { env, exec, log: (text) => printed.push(text), root, today: TODAY });

  assert.equal(await run(['--artifact', crossingArtifact(t), '--dry-run']), 0);
  const out = printed.join('\n');
  assert.ok(out.includes(JSON.stringify({ do: 'push-branch', branch: LIST_BRANCH, from: 'list', subject: LIST_SUBJECT })));
  assert.ok(out.includes(JSON.stringify({ do: 'push-branch', branch: 'bot/auth-removals', from: 'removals', subject: REMOVAL_SUBJECT })));
  // It plans as if no pull request and no issue were open.
  assert.ok(out.includes(JSON.stringify(createPr())));
  assert.ok(out.includes(JSON.stringify(DISPATCH)));
  assert.ok(!out.includes('"do":"close-'));
  assert.ok(out.includes('"do":"issue","kind":"removal","number":null'));
  assert.ok(out.includes('{"do":"push-health"}'));
  // The bodies are printed too: the pull request's, the issue it falls back to, and the
  // removal issue, which names the host.
  for (const name of ['list-pr.md', 'list-issue.md', 'removal-issue.md']) assert.ok(out.includes(`--- ${name} ---`), name);
  assert.ok(out.includes('- `gone.example.test`: 8 weeks of DNS failure, last good 2026-10-05 (new this week)'));
  // Nothing was copied into the checkout.
  for (const name of LIST_FILES) assert.equal(read(path.join(root, name)), read(path.join(ROOT, name)));

  // A problem in the artifact ends the run with exit code 1 before any command, dry run or not.
  for (const flags of [['--dry-run'], []]) {
    printed.length = 0;
    assert.equal(await run(['--artifact', artifact(t, { files: { 'list/extra.js': '' } }), ...flags]), 1);
    assert.match(printed.join('\n'), /unexpected file: list\/extra\.js/);
  }
  // The repository is named by GITHUB_REPOSITORY, and by nothing else.
  await assert.rejects(run(['--artifact', artifact(t), '--dry-run'], {}), /GITHUB_REPOSITORY/);
  await assert.rejects(run(['--artifact', artifact(t), '--dry-run'], { GITHUB_REPOSITORY: 'x/y --web' }), /GITHUB_REPOSITORY/);
  await assert.rejects(run(['--dry-run']), /--artifact/);
  await assert.rejects(run(['--artifact', artifact(t), '--force']), /--force/);
});

test('the command runner passes arguments as they are, without a shell, and resolves to the exit code and the output', async (t) => {
  const exec = commandRunner(tmpDir(t));
  const node = process.execPath;
  const echo = 'process.stdin.on("data", (d) => process.stdout.write(`${process.argv[1]}|${d}`))';
  assert.deepEqual(await exec(node, ['-e', echo, '$(x) "y" && z'], { input: 'in' }), { code: 0, stdout: '$(x) "y" && z|in', stderr: '' });
  assert.deepEqual(await exec(node, ['-e', 'console.error("no"); process.exit(3)']), { code: 3, stdout: '', stderr: 'no\n' });
  await assert.rejects(exec('no-such-command-cookie-jar', []), /ENOENT/);
});

test('the script imports only node: modules', () => {
  const source = read(SCRIPT);
  const specifiers = [...source.matchAll(/^\s*(?:import|export)\b[^'"\n]*?\bfrom\s*['"]([^'"]+)['"]/gm)].map((match) => match[1]);
  assert.ok(specifiers.length > 0);
  for (const specifier of specifiers) assert.match(specifier, /^node:/);
  // No other way in: a bare import, a dynamic import or require.
  assert.doesNotMatch(source, /^\s*import\s*['"]/m);
  assert.doesNotMatch(source, /\bimport\s*\(|\brequire\s*\(|createRequire/);
  assert.doesNotMatch(source, /node_modules|gen-auth-hosts\.mjs['"]/);
});

test("isHostname: the publish script's copy answers as the generator's does", () => {
  const cases = [
    ['login.alpha.test', true], ['a.b', true], ['xn--bcher-kva.example', true], ['a-b.c0.test', true], ['localhost', true],
    ['*.evil.test', false], ['a.okta.com/*', false], ['okta.com:443', false], ['x".alpha.test', false], ['Login.Alpha.test', false],
    ['bücher.example', false], ['.alpha.test', false], ['alpha.test.', false], ['a..test', false], ['-a.test', false], ['a-.test', false],
    ['a_b.test', false], ['a b.test', false], ['https://a.test', false], ['a', false], ['', false],
    [`${'a'.repeat(63)}.test`, true], [`${'a'.repeat(64)}.test`, false],
    [Array(50).fill('abcd').join('.'), true], [Array(51).fill('abcd').join('.'), false],
    [null, false], [undefined, false], [42, false], [['a.test'], false], [{}, false],
  ];
  for (const [name, expected] of cases) {
    assert.equal(isHostname(name), expected, `the publish script, for ${JSON.stringify(name)}`);
    assert.equal(generatorIsHostname(name), expected, `the generator, for ${JSON.stringify(name)}`);
  }
});
