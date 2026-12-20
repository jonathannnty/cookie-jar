// Publishes what the weekly job generated: the `publish` job of
// .github/workflows/refresh-auth-list.yml runs it on the artifact that the `generate` job
// uploaded. It proposes and never merges: every change waits for the owner.
//
//   node scripts/auth-list-publish.mjs --artifact <dir> [--dry-run]
//
// The artifact holds:
//   list/       data/auth-hosts.generated.json, utils/auth-hosts.generated.js and manifest.json
//   removals/   the same three files without the hosts proposed for removal, and summary.md;
//               only when a proposal stands
//   auth-health.json, summary.md, crossed.json
//
// It checks the artifact first, and exits 1 on any problem before it runs a command. Then:
//   - a changed list goes to bot/auth-list-YYYYMMDD (UTC), and a pull request is opened from it,
//     with CI started on the branch. If the repository does not let the job open one, an issue
//     names the branch instead;
//   - standing removal proposals go to bot/auth-removals, with an issue and never a pull request;
//   - auth-health.json goes to bot/auth-health, which holds nothing else.
// --dry-run prints the steps and runs no command at all.
//
// This job can push, so it trusts nothing the other job installed: this file imports only
// node: modules, and the artifact is data it checks. git and gh take the token from the job's
// environment (gh auth setup-git installs the credential helper); it never passes through here.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA = 'data/auth-hosts.generated.json';
const MODULE = 'utils/auth-hosts.generated.js';
const MANIFEST = 'manifest.json';
const LIST_FILES = [DATA, MODULE, MANIFEST];
const VARIANTS = ['list', 'removals'];
const TOP_FILES = ['auth-health.json', 'summary.md', 'crossed.json'];

const LIST_LABEL = 'auth-list';
const REMOVAL_LABEL = 'auth-list-removal';
const REMOVALS_BRANCH = 'bot/auth-removals';
const HEALTH_BRANCH = 'bot/auth-health';
const HEALTH_FILE = 'auth-health.json';
const BOT_IDENTITY = ['-c', 'user.name=github-actions[bot]', '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com'];
// GitHub refuses an issue or pull request body past 65,536 characters.
const MAX_BODY = 60000;
// What gh pr create says when the repository does not let Actions open pull requests. Only
// this: GitHub's general "Resource not accessible by integration" has other causes too.
const REFUSAL = /GitHub Actions is not permitted to create or approve pull requests/i;

const isString = (value) => typeof value === 'string';
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const lf = (text) => text.replace(/\r\n/g, '\n');

// ── Names ───────────────────────────────────────────────────────────────────

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

// True only for a lowercase hostname. A copy of the generator's rule (scripts/gen-auth-hosts.mjs),
// not an import: test/auth-list-publish.test.js runs both over one table.
export function isHostname(text) {
  if (!isString(text) || text.length < 2 || text.length > 253) return false;
  return text.split('.').every((label) => LABEL.test(label));
}

// ── The artifact ────────────────────────────────────────────────────────────

const readText = (file) => lf(fs.readFileSync(file, 'utf8'));

// The hosts that auth-health.json marks as proposed for removal, with what the issue says of each.
function proposalsOf(health) {
  return Object.entries(isObject(health?.hosts) ? health.hosts : {})
    .filter(([, entry]) => isObject(entry) && isString(entry.proposedAt))
    .map(([host, entry]) => ({ host, nx: entry.nx, lastOk: entry.lastOk ?? null }));
}

// A manifest's text with every exclude_matches array emptied. The array is cut at its first
// "]": text that closes it early, to write something after it, stays in what is compared.
const outsideExcludes = (text) => text.replace(/"exclude_matches"\s*:\s*\[[^\]]*\]/g, '"exclude_matches": []');

// The generated module is fixed code around one JSON value. This is that code, without the value.
function outsideData(text) {
  const start = text.indexOf('})(');
  const tail = ');\n';
  if (start < 0 || !text.endsWith(tail)) return null;
  try {
    JSON.parse(text.slice(start + 3, -tail.length));
  } catch {
    return null;
  }
  return text.slice(0, start + 3) + tail;
}

// Every name in a list file that becomes a host or a suffix.
function namesIn(list) {
  const rows = (value) => (Array.isArray(value) ? value : []);
  return {
    hosts: [...rows(list.carried?.hosts), ...rows(list.hosts).map((row) => row?.host)],
    suffixes: [...rows(list.carried?.suffixes), ...rows(list.suffixes).map((row) => row?.suffix)],
    ruleTargets: rows(list.pathRules).map((rule) => rule?.host ?? rule?.suffix),
  };
}

function checkVariant(dir, variant, repoRoot, problems) {
  const at = (name) => path.join(dir, variant, name);
  const missing = LIST_FILES.filter((name) => !fs.existsSync(at(name)));
  if (missing.length > 0) {
    problems.push(`${variant}/ is incomplete: it lacks ${missing.join(', ')}`);
    return;
  }

  let names = null;
  try {
    const list = JSON.parse(readText(at(DATA)));
    if (!isObject(list)) throw new Error('not an object');
    names = namesIn(list);
    const bad = [...names.hosts, ...names.suffixes, ...names.ruleTargets].filter((name) => !isHostname(name));
    for (const name of bad) problems.push(`${variant}/${DATA}: ${JSON.stringify(name)} is not a hostname`);
    if (bad.length > 0) names = null;
  } catch {
    problems.push(`${variant}/${DATA} does not parse`);
  }

  const manifest = readText(at(MANIFEST));
  if (outsideExcludes(manifest) !== outsideExcludes(readText(path.join(repoRoot, MANIFEST)))) {
    problems.push(`${variant}/${MANIFEST} differs from the checkout outside exclude_matches`);
  } else if (names) {
    // Inside the arrays: the patterns of this variant's own list, each one, and no other.
    const given = new Set([...names.hosts.map((host) => `https://${host}/*`), ...names.suffixes.map((suffix) => `*://*.${suffix}/*`)]);
    try {
      const written = JSON.parse(manifest).content_scripts.map((script) => script.exclude_matches);
      const extra = new Set(written.flat().filter((pattern) => !given.has(pattern)));
      for (const pattern of extra) problems.push(`${variant}/${MANIFEST}: ${JSON.stringify(pattern)} is not a pattern the list gives`);
      if (written.some((patterns) => [...given].some((pattern) => !patterns.includes(pattern)))) {
        problems.push(`${variant}/${MANIFEST} lacks a pattern the list gives`);
      }
    } catch {
      problems.push(`${variant}/${MANIFEST} does not parse`);
    }
  }

  const code = outsideData(readText(path.join(repoRoot, MODULE)));
  if (code === null || outsideData(readText(at(MODULE))) !== code) {
    problems.push(`${variant}/${MODULE} differs from the checkout outside its data`);
  }
}

// Resolves to { ok, problems }. `dir` is the downloaded artifact, and `repoRoot` the checkout
// it is compared with. Every comparison is made with \r\n read as \n.
export async function checkArtifact(dir, repoRoot) {
  const problems = [];
  const allowed = new Set([...TOP_FILES, ...VARIANTS.flatMap((variant) => LIST_FILES.map((name) => `${variant}/${name}`)), 'removals/summary.md']);
  const present = new Set();
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const name = path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join('/');
    if (!allowed.has(name)) problems.push(`unexpected file: ${name}`);
    else if (!entry.isFile()) problems.push(`not a regular file: ${name}`);
    else present.add(name);
  }
  for (const name of TOP_FILES) if (!present.has(name)) problems.push(`${name} is missing`);
  if (problems.length > 0) return { ok: false, problems };

  const hasRemovals = [...present].some((name) => name.startsWith('removals/'));
  if (hasRemovals && !present.has('removals/summary.md')) problems.push('removals/ is incomplete: it lacks summary.md');
  checkVariant(dir, 'list', repoRoot, problems);
  if (hasRemovals) checkVariant(dir, 'removals', repoRoot, problems);

  let proposals = [];
  try {
    const health = JSON.parse(readText(path.join(dir, HEALTH_FILE)));
    if (!isObject(health)) throw new Error('not an object');
    proposals = proposalsOf(health);
    // What an issue will say of a proposal: a hostname, a count of weeks and a date.
    for (const { host, nx, lastOk } of proposals) {
      if (!isHostname(host)) problems.push(`${HEALTH_FILE}: ${JSON.stringify(host)} is not a hostname`);
      if (!Number.isInteger(nx) || nx < 0) problems.push(`${HEALTH_FILE}: ${JSON.stringify(host)} has no count of weeks`);
      if (lastOk !== null && !/^\d{4}-\d{2}-\d{2}$/.test(lastOk)) problems.push(`${HEALTH_FILE}: ${JSON.stringify(host)} has a last good date that is not a date`);
    }
  } catch {
    problems.push(`${HEALTH_FILE} does not parse`);
  }
  let crossed = [];
  try {
    crossed = JSON.parse(readText(path.join(dir, 'crossed.json')));
    if (!Array.isArray(crossed)) throw new Error('not an array');
    for (const host of crossed) if (!isHostname(host)) problems.push(`crossed.json: ${JSON.stringify(host)} is not a hostname`);
  } catch {
    problems.push('crossed.json does not parse');
  }
  if ((crossed.length > 0 || proposals.length > 0) && !hasRemovals) problems.push('a removal is proposed, but removals/ is missing');

  return { ok: problems.length === 0, problems };
}

// ── The plan ────────────────────────────────────────────────────────────────

const listBranch = (today) => `bot/auth-list-${today.replaceAll('-', '')}`;
const compareLink = (repo, branch) => `https://github.com/${repo}/compare/master...${branch}?expand=1`;

// Pure: what to do, in order. Everything "open" is what the bot itself opened: `openListIssues`
// the numbers of its list issues, `openRemovalIssue` the number of its removal issue or null,
// and `openPrs` its list pull requests, each as { number, branch }. `removalsChanged` says
// whether bot/auth-removals would get other files than it holds.
//
// One proposal is in front of the owner: whenever today's pull request is open or is opened,
// every older one is closed and its branch deleted, and so is every issue that a refused pull
// request left. A run repeated after a failure plans whatever is still to do. In a week whose
// list is master's again, they are all closed: there is nothing left to merge.
// A comment's `{pr}` stands for the link of the pull request that `create-pr` opens.
//
// The health file goes last. It records that a proposal was announced (`proposedAt`), and the
// next run reads it: if a run fails halfway, the run after it sees the same crossing again.
export function planPublish({ listChanged, crossed, proposals, removalsChanged, today, openListIssues, openRemovalIssue, openPrs }) {
  const labels = [];
  const steps = [];
  if (listChanged) {
    const branch = listBranch(today);
    const subject = `chore: refresh the sign-in provider list (${today})`;
    labels.push(LIST_LABEL);
    steps.push({ do: 'push-branch', branch, from: 'list', subject });
    // A pull request that is open on today's branch was updated by the push.
    const todays = openPrs.find((pr) => pr.branch === branch);
    if (!todays) {
      steps.push({
        do: 'create-pr',
        branch,
        title: subject,
        bodyFile: 'list-pr.md',
        label: LIST_LABEL,
        // What is done instead when the repository does not let the job open a pull request.
        fallback: {
          do: 'issue', kind: 'list', number: openListIssues[0] ?? null, title: `Sign-in provider list: a refresh is ready for review (${today})`, bodyFile: 'list-issue.md',
        },
      });
    }
    // Neither a push nor a pull request made with the job's token starts a workflow.
    steps.push({ do: 'dispatch-ci', branch });
    const pr = todays ? `#${todays.number}` : '{pr}';
    for (const { number } of openPrs.filter((open) => open !== todays)) {
      steps.push({ do: 'close-pr', number, comment: `Superseded by ${pr}, which holds this week's list.` });
    }
    // Issues left by weeks in which no pull request could be opened.
    for (const number of openListIssues) steps.push({ do: 'close-issue', number, comment: `The weekly job opened ${pr} for this list.` });
  }
  if (!listChanged) {
    // The list is master's again: a proposal that is still open has nothing left to merge.
    const comment = (what) => `This week's list matches \`master\` again, so there is nothing to merge. The weekly job closed this ${what}.`;
    for (const { number } of openPrs) steps.push({ do: 'close-pr', number, comment: comment('pull request') });
    for (const number of openListIssues) steps.push({ do: 'close-issue', number, comment: comment('issue') });
  }
  if (proposals.length > 0) {
    steps.push({
      do: 'push-branch', branch: REMOVALS_BRANCH, from: 'removals', subject: `chore: propose removing hosts that no longer resolve (${today})`,
    });
    // Opened when a host first crosses the threshold. After that its body follows the branch,
    // while it is open: an issue the owner closed is not opened again for the same hosts.
    if (crossed.length > 0 || (removalsChanged && openRemovalIssue !== null)) {
      labels.push(REMOVAL_LABEL);
      steps.push({
        do: 'issue', kind: 'removal', number: openRemovalIssue, title: 'Sign-in provider list: hosts proposed for removal', bodyFile: 'removal-issue.md',
      });
    }
  }
  return [...labels.map((name) => ({ do: 'label', name })), ...steps, { do: 'push-health' }];
}

const clip = (text) => (
  text.length <= MAX_BODY ? text : `${text.slice(0, MAX_BODY)}\n\n(Cut short here. The whole summary is in the run's \`auth-list\` artifact.)\n`
);

// Pure: the text of each `bodyFile` a plan can name. `summary` is the list summary the
// generator wrote, and `proposals` every standing removal proposal as { host, nx, lastOk }.
export function renderBodies({ repo, today, summary, proposals, crossed }) {
  const branch = listBranch(today);
  const bodies = {
    'list-pr.md': clip(summary),
    'list-issue.md': clip(
      "The weekly job could not open a pull request: the repository setting 'Allow GitHub Actions to create and approve pull requests' is off.\n\n"
      + `The weekly job refreshed the sign-in provider list, and its unit and browser tests passed. Branch \`${branch}\` is ready for review: ${compareLink(repo, branch)}\n\n${summary}`,
    ),
  };
  if (proposals.length > 0) {
    const isNew = new Set(crossed);
    bodies['removal-issue.md'] = clip([
      'These hosts on the sign-in provider list have failed DNS for 8 weeks or more, and no source lists them any longer:',
      '',
      ...proposals.map(({ host, nx, lastOk }) => (
        `- \`${host}\`: ${nx} weeks of DNS failure, ${lastOk ? `last good ${lastOk}` : 'never seen good'}${isNew.has(host) ? ' (new this week)' : ''}`
      )),
      '',
      `Branch \`${REMOVALS_BRANCH}\` holds this week's list without them: ${compareLink(repo, REMOVALS_BRANCH)}`,
      '',
      'Removals wait for the owner. The bot never merges this branch; a pull request opened from it names the same hosts in its summary.',
      '',
    ].join('\n'));
  }
  return bodies;
}

// ── Running it ──────────────────────────────────────────────────────────────

// `run` resolves to a command's output, and rejects when it fails. `lookup` asks for something
// that may not be there: it resolves to null on exit code 1, and rejects on any other failure.
function runner(exec) {
  const failed = (cmd, args, { code, stderr }) => Object.assign(
    new Error(`${cmd} ${args.join(' ')} failed (exit ${code}): ${String(stderr ?? '').trim()}`),
    { stderr: String(stderr ?? '') },
  );
  return {
    async run(cmd, args, options) {
      const result = await exec(cmd, args, options);
      if (result.code !== 0) throw failed(cmd, args, result);
      return result.stdout;
    },
    async lookup(cmd, args) {
      const result = await exec(cmd, args);
      if (result.code !== 0 && result.code !== 1) throw failed(cmd, args, result);
      return result.code === 0 ? result.stdout : null;
    },
  };
}

// Runs the steps through `exec(cmd, args, { input })`, which resolves to { code, stdout, stderr }.
// Any failure rejects. `artifact` is the checked artifact, `work` a directory that holds each
// step's `bodyFile` and takes the commit messages, and `root` the checkout the branches are
// built in. Resolves to { outcome: 'none' | 'issue' | 'pr' }: what waits for the owner, a
// pull request before an issue. It opens and closes, and never merges.
export async function runPublish(steps, { exec, repo, artifact, work, root }) {
  const { run, lookup } = runner(exec);
  let base = null;
  let outcome = 'none';
  let pr = null; // the link of the pull request opened in this run
  let refused = false; // the repository did not let the job open it

  // One commit of the variant's three files on the commit that was checked out, force-pushed.
  async function pushBranch({ branch, from, subject }) {
    base ??= (await run('git', ['rev-parse', 'HEAD'])).trim();
    await run('git', ['checkout', '--detach', base]);
    for (const name of LIST_FILES) fs.copyFileSync(path.join(artifact, from, name), path.join(root, name));
    // The body is the variant's summary: a pull request opened from the compare link starts with it.
    const summary = readText(path.join(artifact, from === 'list' ? 'summary.md' : 'removals/summary.md'));
    const message = path.join(work, `commit-${from}.txt`);
    fs.writeFileSync(message, `${subject}\n\n${summary}`);
    await run('git', ['add', '--', ...LIST_FILES]);
    await run('git', [...BOT_IDENTITY, 'commit', '-F', message]);
    await run('git', ['push', '--force', 'origin', `HEAD:refs/heads/${branch}`]);
  }

  // One commit whose tree is auth-health.json alone, after the branch's tip. The working tree
  // and the index are not touched. Nothing is pushed when the branch already holds this file.
  async function pushHealth() {
    const remote = `refs/remotes/origin/${HEALTH_BRANCH}`;
    const blob = (await run('git', ['hash-object', '-w', '--', path.join(artifact, HEALTH_FILE)])).trim();
    const held = await lookup('git', ['rev-parse', '--verify', '--quiet', `${remote}:${HEALTH_FILE}`]);
    if (held !== null && held.trim() === blob) return;
    const tree = (await run('git', ['mktree'], { input: `100644 blob ${blob}\t${HEALTH_FILE}\n` })).trim();
    const tip = await lookup('git', ['rev-parse', '--verify', '--quiet', `${remote}^{commit}`]);
    const parent = tip === null ? [] : ['-p', tip.trim()];
    const commit = (await run('git', [...BOT_IDENTITY, 'commit-tree', tree, ...parent, '-m', "chore: record the sign-in provider list's health"])).trim();
    await run('git', ['push', 'origin', `${commit}:refs/heads/${HEALTH_BRANCH}`]);
  }

  // Opens the issue, or updates the open one in place.
  async function issue({ kind, number, title, bodyFile }) {
    const text = ['--title', title, '--body-file', path.join(work, bodyFile)];
    if (number === null) await run('gh', ['issue', 'create', '--repo', repo, ...text, '--label', kind === 'list' ? LIST_LABEL : REMOVAL_LABEL]);
    else await run('gh', ['issue', 'edit', String(number), '--repo', repo, ...text]);
    if (outcome === 'none') outcome = 'issue';
  }

  // Opens the list's pull request. With the repository setting "Allow GitHub Actions to create
  // and approve pull requests" off, GitHub refuses: the issue is opened or updated instead.
  async function createPr({ branch, title, bodyFile, label, fallback }) {
    let printed;
    try {
      printed = await run('gh', [
        'pr', 'create', '--repo', repo, '--base', 'master', '--head', branch, '--title', title, '--body-file', path.join(work, bodyFile), '--label', label,
      ]);
    } catch (error) {
      if (!REFUSAL.test(error.stderr ?? '')) throw error;
      refused = true;
      await issue(fallback);
      return;
    }
    // gh prints the new pull request's link last.
    const link = printed.trim().split('\n').pop().trim();
    const pulls = `https://github.com/${repo}/pull/`;
    if (!link.startsWith(pulls) || !/^\d+$/.test(link.slice(pulls.length))) throw new Error('gh pr create did not name the pull request it opened.');
    pr = link;
    outcome = 'pr';
  }

  async function dispatchCi({ branch }) {
    await run('gh', ['workflow', 'run', 'ci.yml', '--repo', repo, '--ref', branch]);
    outcome = 'pr';
  }

  // Closes an older pull request or issue with a comment that links this week's pull request.
  // A superseded pull request's dated branch is the bot's own, and goes with it.
  const close = (what, { number, comment }) => run('gh', [
    what, 'close', String(number), '--repo', repo, '--comment', comment.replaceAll('{pr}', pr), ...(what === 'pr' ? ['--delete-branch'] : []),
  ]);

  for (const step of steps) {
    if (step.do === 'label') await run('gh', ['label', 'create', step.name, '--repo', repo, '--force']);
    else if (step.do === 'push-branch') await pushBranch(step);
    else if (step.do === 'push-health') await pushHealth();
    else if (step.do === 'issue') await issue(step);
    else if (step.do === 'create-pr') await createPr(step);
    // Without the pull request there is nothing to run CI for, and nothing to point to.
    else if (['dispatch-ci', 'close-pr', 'close-issue'].includes(step.do) && refused) continue;
    else if (step.do === 'dispatch-ci') await dispatchCi(step);
    else if (step.do === 'close-pr') await close('pr', step);
    else if (step.do === 'close-issue') await close('issue', step);
    else throw new Error(`Unknown step: ${JSON.stringify(step)}`);
  }
  return { outcome };
}

// ── Command line ────────────────────────────────────────────────────────────

// Runs a command in `cwd` without a shell. Resolves to { code, stdout, stderr }, and rejects
// only when the command could not be run at all.
export function commandRunner(cwd) {
  return (cmd, args, { input = '' } = {}) => new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { cwd, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error && !Number.isInteger(error.code)) reject(error);
      else resolve({ code: error ? error.code : 0, stdout, stderr });
    });
    child.stdin?.on('error', () => { /* the command ended without reading it */ });
    child.stdin?.end(input);
  });
}

function parseArgs(argv) {
  const options = { dryRun: false, artifact: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--dry-run') options.dryRun = true;
    else if (argv[i] === '--artifact' && i + 1 < argv.length) options.artifact = argv[++i];
    else throw new Error(`Unknown or incomplete option: ${argv[i]}`);
  }
  if (options.artifact === null) throw new Error('Usage: node scripts/auth-list-publish.mjs --artifact <dir> [--dry-run]');
  return options;
}

// True for what the Actions bot opened, under each way gh may name it. A label alone does not
// make an issue or a pull request the bot's: anyone can put one on their own.
function byActionsBot({ author }) {
  if (!isObject(author)) return false;
  return ['app/github-actions', 'github-actions[bot]'].includes(author.login) || (author.login === 'github-actions' && author.is_bot === true);
}

// What the bot has open and pushed already. A dry run asks nothing: it plans as if nothing were.
async function readState({ run, lookup }, { repo, artifact, hasProposals }) {
  // The bot's open issues under a label, oldest first.
  const openIssues = async (label) => (
    JSON.parse(await run('gh', ['issue', 'list', '--repo', repo, '--label', label, '--state', 'open', '--json', 'number,author']))
      .filter(byActionsBot).map((issue) => issue.number).sort((a, b) => a - b)
  );
  const removalsChanged = async () => {
    const remote = `refs/remotes/origin/${REMOVALS_BRANCH}`;
    if (await lookup('git', ['rev-parse', '--verify', '--quiet', `${remote}^{commit}`]) === null) return true;
    for (const name of LIST_FILES) {
      if (lf(await run('git', ['show', `${remote}:${name}`])) !== readText(path.join(artifact, 'removals', name))) return true;
    }
    return false;
  };
  // The bot's open list pull requests, newest first: its own, from one of its dated branches.
  const openPrs = async () => (
    JSON.parse(await run('gh', ['pr', 'list', '--repo', repo, '--label', LIST_LABEL, '--state', 'open', '--json', 'number,headRefName,author']))
      .filter((pr) => byActionsBot(pr) && String(pr.headRefName).startsWith('bot/auth-list-'))
      .map((pr) => ({ number: pr.number, branch: pr.headRefName }))
      .sort((a, b) => b.number - a.number)
  );
  return {
    openListIssues: await openIssues(LIST_LABEL),
    openRemovalIssue: (await openIssues(REMOVAL_LABEL))[0] ?? null,
    openPrs: await openPrs(),
    removalsChanged: hasProposals ? await removalsChanged() : false,
  };
}

// Resolves to the exit code. `root` is the checkout: the artifact is compared with it, and the
// branches are built in it.
export async function main(argv, {
  env = process.env, root = ROOT, exec = commandRunner(root), log = console.log, today = new Date().toISOString().slice(0, 10),
} = {}) {
  const { artifact, dryRun } = parseArgs(argv);
  const repo = env.GITHUB_REPOSITORY;
  if (!isString(repo) || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new Error('GITHUB_REPOSITORY must name the repository, as owner/name.');

  const { problems } = await checkArtifact(artifact, root);
  if (problems.length > 0) {
    log('The artifact was refused, and nothing was run:');
    for (const problem of problems) log(`- ${problem}`);
    return 1;
  }
  const proposals = proposalsOf(JSON.parse(readText(path.join(artifact, HEALTH_FILE))));
  const crossed = JSON.parse(readText(path.join(artifact, 'crossed.json')));
  const listChanged = LIST_FILES.some((name) => readText(path.join(artifact, 'list', name)) !== readText(path.join(root, name)));

  const commands = runner(exec);
  let state = { openListIssues: [], openRemovalIssue: null, openPrs: [], removalsChanged: proposals.length > 0 };
  if (!dryRun) {
    // Each branch is one commit on the checked-out commit, so that commit has to be master's.
    if (await commands.lookup('git', ['merge-base', '--is-ancestor', 'HEAD', 'origin/master']) === null) {
      log('The checkout is not on master: the bot builds its branches on master. Nothing was run.');
      return 1;
    }
    state = await readState(commands, { repo, artifact, hasProposals: proposals.length > 0 });
  }
  const steps = planPublish({ listChanged, crossed, proposals, today, ...state });
  const bodies = renderBodies({ repo, today, summary: readText(path.join(artifact, 'summary.md')), proposals, crossed });

  log(dryRun ? 'Dry run: no command is run. The steps would be:' : 'The steps:');
  for (const step of steps) log(JSON.stringify(step));
  if (dryRun) {
    for (const [name, text] of Object.entries(bodies)) {
      if (steps.some((step) => step.bodyFile === name || step.fallback?.bodyFile === name)) log(`\n--- ${name} ---\n${text}`);
    }
    return 0;
  }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'auth-list-publish-'));
  try {
    for (const [name, text] of Object.entries(bodies)) fs.writeFileSync(path.join(work, name), text);
    const { outcome } = await runPublish(steps, { exec, repo, artifact, work, root });
    log({ none: 'Done: nothing to review this week.', issue: 'Done: an issue waits for the owner.', pr: 'Done: a pull request waits for the owner.' }[outcome]);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (exitCode) => { process.exitCode = exitCode; },
    (error) => { console.error(error.message); process.exitCode = 1; },
  );
}
