# Sign-in provider list

Generated entries: hosts 3, suffixes 1, path rules 2. Carried over: hosts 2, suffixes 1.

## Added: 5

- `id.delta.test` (delta)
- `login.alpha.test` (alpha)
- `*.beta-idp.test` (beta)
- `www.gamma.test/dialog/oauth` (gamma)
- `*.web.test/__/auth/` (gamma)

## No longer produced (kept): 1

- `gone.example.test` (legacy-dead-entries-for-health-demo)

## Removal proposals (waiting for the owner): 1

- `gone.example.test`: 8 weeks of DNS failure, last good 2026-10-05 (new this run)

## Needs review: 7

- `*.evil.test`: not a hostname (alpha, from m365:Worldwide)
- `a.okta.com/*`: not a hostname (alpha, from m365:Worldwide)
- `co.test`: public suffix (alpha, from m365:Worldwide)
- `http://login.alpha.test/authorize`: not https (alpha, from discovery)
- `login.evil.test`: outside entity domains (alpha, from m365:Worldwide)
- `okta.com:443`: not a hostname (alpha, from m365:Worldwide)
- `x".alpha.test`: not a hostname (alpha, from m365:Worldwide)

## Source problems: 1

- beta: `https://beta.test/.well-known/openid-configuration` answered 503; its last good copy was used

## Carried-over hosts that fail DNS (kept): 1

- `dead.carried.test`: 1 week of DNS failure

## Curated hosts that fail DNS (kept): 0
