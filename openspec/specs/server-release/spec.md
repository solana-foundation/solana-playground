# server-release Specification

## Purpose
Defines how a deployed version of the Playground server is made live or rolled back from GitHub Actions, and how release automation authenticates to GCP.

## Requirements

### Requirement: Promote a named version
A manual workflow run given a version SHALL send 100% of `playground-server` traffic to that version. A version written as its git tag (`1.2.3`) SHALL be read as its App Engine label (`1-2-3`).

#### Scenario: Known serving version (manual)
- **WHEN** the run names a version that exists and is serving
- **THEN** that version receives all traffic and the run succeeds

#### Scenario: Version given as a tag (manual)
- **WHEN** the run names `1.2.3` and version `1-2-3` exists and is serving
- **THEN** version `1-2-3` receives all traffic

#### Scenario: Version already live (manual)
- **WHEN** the named version already receives all traffic
- **THEN** traffic is not changed and the run succeeds, saying so in its summary

### Requirement: Refuse an unusable target
A run SHALL fail without changing traffic when its target cannot take traffic.

#### Scenario: Unknown version (manual)
- **WHEN** the run names a version that does not exist
- **THEN** the run fails, names the version and lists the existing ones, and traffic is unchanged

#### Scenario: Stopped version (manual)
- **WHEN** the named version exists but is not serving
- **THEN** the run fails and traffic is unchanged

#### Scenario: Malformed version (manual)
- **WHEN** the version contains anything but lowercase letters, digits, dashes or dots
- **THEN** the run fails before any gcloud traffic command runs

#### Scenario: Unreadable version list (manual)
- **WHEN** a version in the list lacks its id, status or creation time
- **THEN** the run fails and traffic is unchanged

### Requirement: Roll back to the previous version
A manual run given no version SHALL send all traffic to the newest serving version created before the one that receives all traffic now. The version list does not record which versions were ever live, so creation time decides.

#### Scenario: A previous version exists (manual)
- **WHEN** version `b` receives all traffic and `a` is the newest serving version created before it
- **THEN** version `a` receives all traffic

#### Scenario: A newer parked version exists (manual)
- **WHEN** a version newer than the live one is parked
- **THEN** it is not chosen

#### Scenario: Nothing to roll back to (manual)
- **WHEN** no serving version was created before the live one
- **THEN** the run fails and traffic is unchanged

#### Scenario: Traffic is split (manual)
- **WHEN** no single version receives all traffic
- **THEN** the run fails, asks for a named version, and traffic is unchanged

### Requirement: Report what changed
A run SHALL write the version before and the target to its job summary before moving traffic, then read the traffic back, and SHALL fail if the target does not hold all of it.

#### Scenario: Traffic moved (manual)
- **WHEN** a run moves traffic from `b` to `a`
- **THEN** the job summary shows `b` before and `a` as the target, and says `a` holds all traffic

#### Scenario: Traffic did not move (manual)
- **WHEN** the target does not hold all traffic after the move
- **THEN** the run fails and the job summary still names the version before

#### Scenario: Split traffic before the move (manual)
- **WHEN** a run moves traffic that was split between versions
- **THEN** the job summary lists those versions with their shares before traffic moves

#### Scenario: The move fails (manual)
- **WHEN** a step fails after the target was chosen
- **THEN** the run fails and the job summary lists where traffic is now

### Requirement: Runs only from the default branch
The promote and rollback workflow SHALL run only on `master`.

#### Scenario: Dispatched from another branch (manual)
- **WHEN** the workflow is dispatched on any other branch
- **THEN** the run fails and no job that can reach GCP runs

### Requirement: Runs only in the Foundation's repository
The promote and rollback workflow and the deploy SHALL reach GCP only from `solana-foundation/solana-playground`, identified by its repository id.

#### Scenario: Release dispatched in a fork (manual)
- **WHEN** the promote and rollback workflow is dispatched in a fork such as `hoodieshq/solana-playground`
- **THEN** the run fails, naming the repository, and no job that can reach GCP runs

#### Scenario: Deploy dispatched in a fork (manual)
- **WHEN** `cicd.yml` is dispatched in a fork
- **THEN** the run fails before resolving a version, and no deploy runs

#### Scenario: Push to a fork's master (manual)
- **WHEN** a commit, tagged or not, is pushed to a fork's `master`
- **THEN** the `cicd.yml` run passes with a notice and no deploy runs

### Requirement: Authenticate through OIDC when configured
Deploy and promote SHALL authenticate through Workload Identity Federation when the repository variable `GCP_WORKLOAD_IDENTITY_PROVIDER` is set, and with the `GCP_KEY` secret when it is not.

#### Scenario: Provider configured (manual)
- **WHEN** the variable is set
- **THEN** the run authenticates with a short-lived OIDC token and does not use `GCP_KEY`

#### Scenario: Provider not configured (manual)
- **WHEN** the variable is empty
- **THEN** the run authenticates with `GCP_KEY`, as before this change

### Requirement: Deploy stays parked
Deploying a tagged release SHALL NOT move traffic.

#### Scenario: Tagged release (manual)
- **WHEN** a tagged commit deploys
- **THEN** the new version is uploaded with no traffic, and going live takes a promote run

### Requirement: Deploy passes the API keys from Secret Manager
A deploy SHALL read the server's API keys from Secret Manager and pass them to the version it creates as `PG_API_KEYS`. No key SHALL appear in the run's log.

#### Scenario: The secret holds keys
- **WHEN** a deploy reads a secret that holds keys
- **THEN** the `app.yaml` it deploys holds them as `PG_API_KEYS`, and the run prints each key only in the command that masks it

#### Scenario: No keys to pass
- **WHEN** the secret is missing, empty, or closed to the deploy account, and the version is new or has no keys
- **THEN** the deploy goes on, and the run carries an error annotation saying the version gets no API keys

#### Scenario: No keys for a version that has them
- **WHEN** the secret is missing, empty, or closed to the deploy account, and the version already has keys
- **THEN** the run fails before the deploy, which would remove them

#### Scenario: No keys and no answer from App Engine
- **WHEN** the secret is missing, empty, or closed to the deploy account, and App Engine does not answer whether the version exists or has keys
- **THEN** the run fails before the deploy, which could remove them

### Requirement: Deploy reports a version without API keys
After a deploy the run SHALL say whether the version App Engine holds has API keys. It SHALL fail when the deploy passed
keys and App Engine does not say the version has them, and SHALL NOT fail when the deploy had none to pass.

#### Scenario: The deployed version has keys
- **WHEN** the deployed version has `PG_API_KEYS` or `PG_API_KEY`
- **THEN** the run's summary says it has API keys

#### Scenario: The deployed version has no keys
- **WHEN** the deploy had no keys to pass and the deployed version has neither variable
- **THEN** the run passes, with an error annotation and a summary saying the version is deployed without API keys and must not be released

#### Scenario: The deployed version cannot be read
- **WHEN** the deploy had no keys to pass and App Engine does not answer whether the deployed version has keys
- **THEN** the run passes, with an error annotation and a summary saying it is not known whether the version has API keys

#### Scenario: The deploy passed keys the version may not have
- **WHEN** the deploy passed keys, and App Engine answers that the version has none, that it holds no such version, or nothing
- **THEN** the run fails, with an error annotation and a summary saying which
