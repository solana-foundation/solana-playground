# client-v2-auth Specification

## Purpose

What `features/auth` reports about sign-in and sign-out, so the share of
sign-ins that fail, and the step they fail at, can be measured.

## Requirements

### Requirement: Sign-in and sign-out are tracked

`features/auth` SHALL track these events and no parameters beyond those
listed:

- `auth_sign_in_started`: the user asked to sign in with GitHub, before the
  popup opens. No parameters.
- `auth_signed_in`: the popup reported success and the session was re-read.
  No parameters.
- `auth_sign_in_failed`: the sign-in ended without a session. `reason`, one
  of `request-failed` (the sign-in request failed, returned no authorize
  URL, or any other step failed without a reason of its own), `popup-blocked` (the browser blocked the popup), `cancelled` (the
  user closed the popup), `rejected` (a reply arrived that did not match this
  sign-in), `expired` (no reply arrived in time).
- `auth_signed_out`: the server accepted the user's sign-out. No parameters.
- `auth_session_expired`: a session read found that a session ended without a
  sign-out; once per tab when that state starts. No parameters.
- `auth_account_deleted`: the server accepted the user's account deletion. No
  parameters.

#### Scenario: A completed sign-in

- **WHEN** the popup reports success
- **THEN** `auth_sign_in_started` and then `auth_signed_in` are tracked

#### Scenario: A blocked popup

- **WHEN** the browser blocks the sign-in popup
- **THEN** `auth_sign_in_started` and then `auth_sign_in_failed` with reason
  `popup-blocked` are tracked

#### Scenario: The sign-in request does not reach the server

- **WHEN** the request that starts the sign-in rejects
- **THEN** `auth_sign_in_failed` with reason `request-failed` is tracked, and
  the error still reaches the caller

#### Scenario: A sign-out

- **WHEN** the user signs out and the server accepts the request
- **THEN** `auth_signed_out` is tracked

#### Scenario: A sign-out that fails

- **WHEN** the sign-out request is refused or does not reach the server
- **THEN** `auth_signed_out` is not tracked, the user stays signed in, and the
  error reaches the caller

#### Scenario: A session expires (manual)
- **WHEN** a session read finds that the session ended without a sign-out
- **THEN** `auth_session_expired` is tracked once, however many reads follow

#### Scenario: An account deletion (manual)
Pinned by `client-v2/src/features/auth/model/telemetry.test.ts`, under `yarn test-unit`.

- **WHEN** the user deletes their account and the server accepts the request
- **THEN** `auth_account_deleted` is tracked and `auth_signed_out` is not

#### Scenario: An account deletion that fails (manual)
Pinned by `client-v2/src/features/auth/model/telemetry.test.ts`, under `yarn test-unit`.

- **WHEN** the deletion request is refused or does not reach the server
- **THEN** `auth_account_deleted` is not tracked, the user stays signed in, and
  the error reaches the caller

### Requirement: A session read that times out is counted, and a sign-in outlives one

A session read that gets no answer within its time limit SHALL be logged at
`warn`, not reported to Sentry, and SHALL track `auth_session_read_timed_out`
with no parameters. After the popup reports success, a session read that fails,
rather than answering that nobody is signed in, SHALL be tried once more before
the sign-in counts as failed.

Telemetry counts only visitors who allowed it, so the server SHALL report to
Sentry a session read it has not answered within 8 s, before the browser's
10 s limit.

#### Scenario: A session read times out on load

- **WHEN** the page's session read gets no answer within its time limit
- **THEN** `auth_session_read_timed_out` is tracked, a `warn` entry without
  `report` is logged, and the user stays as they were

#### Scenario: The server is slow to answer a session read

- **WHEN** a session read with a session cookie is still unanswered after 8 s
- **THEN** the server logs an error with `report`

#### Scenario: The session read after the popup times out once

- **WHEN** the popup reports success, the session read that follows times out,
  and the next one finds the user
- **THEN** `auth_session_read_timed_out` and then `auth_signed_in` are
  tracked, and the user is signed in
