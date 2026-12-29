# Spec Delta

## Purpose

**Area:** Preview sign-in through the staging sign-in host (client-v2 API)

Which deployment signs a preview build in, so that a preview holds no secret
of production's sign-in.

## ADDED Requirements

Its scenarios are checked by Node tests, not in the browser, so they carry the
`(manual)` mark: `src/features/auth/model/oauth-proxy.test.mjs`,
`src/features/auth/lib/preview-hosts.test.mjs`,
`scripts/check-auth-env.test.mjs` and `scripts/env-overlap.test.mjs`
(`yarn test-api`, under `client-v2/`).

### Requirement: Only a flagged deployment hosts preview sign-in

A deployment SHALL act as the OAuth proxy's host only when
`AUTH_OAUTH_PROXY_HOST` is exactly `true`, `AUTH_OAUTH_PROXY_SECRET` is set
and `VERCEL_ENV` is not `preview`. The host SHALL NOT serve the proxy's
completion endpoints. A deployment outside a preview without the host flag
SHALL install no proxy. A preview whose proxy URL names one of its own
hostnames SHALL keep the proxy without its completion endpoints.

#### Scenario: The staging app is the host (manual)

- **WHEN** a production deployment has `AUTH_OAUTH_PROXY_HOST=true` and the proxy secret
- **THEN** it installs the proxy without its completion endpoints

#### Scenario: Production handed the secret by mistake (manual)

- **WHEN** a production deployment has the proxy secret and no host flag
- **THEN** it installs no proxy

### Requirement: The host redirects only to previews it lists

The host SHALL redirect a proxied sign-in only to itself or to an https URL
whose hostname `AUTH_OAUTH_PROXY_PREVIEW_HOSTS` lists: in full, as
`<project>-*-<team>.vercel.app` where `*` is a nine-character deployment hash,
or as `*.<domain>` for one label under a domain other than `vercel.app`. It
SHALL answer any other with `403` and no `Location`. A host with no entry, or
with an entry of another form, SHALL report sign-in as not configured.

#### Scenario: A listed preview signs in (manual)

- **WHEN** GitHub answers a sign-in that started on a listed preview hostname
- **THEN** the host redirects there with the sealed profile and the preview sets a session

#### Scenario: A forged callback origin (manual)

- **WHEN** a `state` sealed with the proxy secret names a hostname no entry covers
- **THEN** the host answers `403` and sends the profile nowhere

### Requirement: Builds refuse a sign-in environment that mixes roles

A Vercel build SHALL fail when its environment would let production take part
in preview sign-in, would leave a role half set up, or would reuse one secret
for two purposes: a production build with any `AUTH_OAUTH_PROXY_*` variable
but no host flag, a production build with `AUTH_OAUTH_PROXY_URL`, a host flag
that is not exactly `true`, the host flag without the proxy secret, without
`AUTH_BASE_URL`, without `DISALLOW_ROBOTS=true` or without a valid
`AUTH_OAUTH_PROXY_PREVIEW_HOSTS`, a preview build with the host flag, a preview build with the
proxy secret but no `AUTH_OAUTH_PROXY_URL`, or a build whose `AUTH_SECRET`
equals its `AUTH_OAUTH_PROXY_SECRET`. The failure SHALL name the variables and
never print a value.

#### Scenario: Production with a proxy variable (manual)

- **WHEN** a production build has `AUTH_OAUTH_PROXY_SECRET` and no `AUTH_OAUTH_PROXY_HOST`
- **THEN** the build fails naming `AUTH_OAUTH_PROXY_SECRET`

#### Scenario: Production given the host's variables (manual)

- **WHEN** a production build has every variable of the host and no `DISALLOW_ROBOTS`
- **THEN** the build fails naming `DISALLOW_ROBOTS`

#### Scenario: Production without proxy variables (manual)

- **WHEN** a production build has none of the `AUTH_OAUTH_PROXY_*` variables
- **THEN** the check passes

### Requirement: Preview and production share no value

The repository SHALL provide a script that, given two environment files,
names every variable whose non-empty value appears in both, ignoring public
`REACT_APP_*` and `VERCEL_*` names and boolean flags, exits non-zero when it
names any, and never prints a value.

#### Scenario: A shared secret (manual)

- **WHEN** the preview file and the production file hold the same `GITHUB_CLIENT_SECRET`
- **THEN** the script names `GITHUB_CLIENT_SECRET` and exits 1
