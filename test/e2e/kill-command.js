// The command that kills every process started with a given Chromium profile dir
// (--user-data-dir=<profile>). Pure, so a unit test can pin it without Playwright.

const POWERSHELL_KILL = 'Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:CJ_PROFILE) } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }';

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Returns { cmd, args, env } for the platform; env holds extra variables to set.
// pkill -f takes a regex, so the path is escaped, and '--' stops pkill reading the
// pattern (it starts with --) as a long option.
export function killCommand(profile, platform = process.platform) {
  if (platform === 'win32') {
    return {
      cmd: 'powershell',
      args: ['-NoProfile', '-NonInteractive', '-Command', POWERSHELL_KILL],
      env: { CJ_PROFILE: profile },
    };
  }
  return { cmd: 'pkill', args: ['-9', '-f', '--', escapeRegex(`--user-data-dir=${profile}`)], env: {} };
}
