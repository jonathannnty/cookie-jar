// The command that kills every process started with a given Chromium profile dir
// (--user-data-dir=<profile>). Pure, so a unit test can pin it without Playwright.

// The command line has the flag with the path bare or quoted (Windows quotes it).
const POWERSHELL_KILL = 'Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and ($_.CommandLine.Contains(\'--user-data-dir=\' + $env:CJ_PROFILE) -or $_.CommandLine.Contains(\'--user-data-dir="\' + $env:CJ_PROFILE)) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }';

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Only a harness profile dir (named cj-profile-*) may be killed: an empty or missing path
// would match every process.
const isTestProfile = (profile) => typeof profile === 'string' && /(^|[\\/])cj-profile-[^\\/]+[\\/]*$/.test(profile);

// Returns { cmd, args, env } for the platform (env holds extra variables to set), or null
// when profile is not a test profile, so nothing runs. pkill -f takes a regex, so the path
// is escaped, and '--' stops pkill reading the pattern (it starts with --) as an option.
export function killCommand(profile, platform = process.platform) {
  if (!isTestProfile(profile)) return null;
  if (platform === 'win32') {
    return {
      cmd: 'powershell',
      args: ['-NoProfile', '-NonInteractive', '-Command', POWERSHELL_KILL],
      env: { CJ_PROFILE: profile },
    };
  }
  return { cmd: 'pkill', args: ['-9', '-f', '--', escapeRegex(`--user-data-dir=${profile}`)], env: {} };
}
