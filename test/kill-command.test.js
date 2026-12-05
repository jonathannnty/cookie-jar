// The harness's browser kill command, pinned per platform (test/e2e/kill-command.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { killCommand } from './e2e/kill-command.js';

test('Linux kill puts -- before the escaped pattern', () => {
  const { cmd, args, env } = killCommand('/tmp/cj-profile-a.b+c', 'linux');
  assert.equal(cmd, 'pkill');
  assert.deepEqual(args, ['-9', '-f', '--', '--user-data-dir=/tmp/cj-profile-a\\.b\\+c']);
  assert.deepEqual(env, {});
});

test('the kill refuses anything but a cj-profile-* dir', () => {
  for (const platform of ['linux', 'win32']) {
    for (const profile of ['', undefined, null, '/tmp', '/tmp/cj-profile-', 'C:\\Users\\x\\Documents', '/tmp/other-profile-abc', '/tmp/cj-profile-abc/sub']) {
      assert.equal(killCommand(profile, platform), null, `${platform} ${profile}`);
    }
  }
  assert.notEqual(killCommand('/tmp/cj-profile-abc/', 'linux'), null);
});

test('Windows kill passes the profile through CJ_PROFILE, not the command text', () => {
  const profile = 'C:\\Users\\x\\AppData\\Local\\Temp\\cj-profile-abc';
  const { cmd, args, env } = killCommand(profile, 'win32');
  assert.equal(cmd, 'powershell');
  assert.deepEqual(env, { CJ_PROFILE: profile });
  assert.ok(args.at(-1).includes('$env:CJ_PROFILE'));
  assert.ok(args.at(-1).includes("'--user-data-dir=' + $env:CJ_PROFILE"));
  assert.ok(!args.join(' ').includes(profile));
});
