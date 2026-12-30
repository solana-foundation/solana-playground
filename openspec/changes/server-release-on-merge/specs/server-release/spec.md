## ADDED Requirements

### Requirement: Release a merged server change
A push to `master` that changes what deploys from `server/` SHALL deploy a new version, named after the commit, and send
it all traffic once its API keys and its health are checked. A check that fails SHALL leave traffic unchanged.

#### Scenario: A push that changes the server
- **WHEN** a push changes a file under `server/` other than its README
- **THEN** the push is one that releases the server

#### Scenario: A push that leaves the server alone
- **WHEN** a push changes only files outside `server/`, or the server's README
- **THEN** the push is not one that releases the server

#### Scenario: A merged server change goes live (manual)
- **WHEN** a pull request that changes `server/` merges, and its version has API keys and is healthy
- **THEN** the version receives all traffic with no manual step

#### Scenario: A merged change deployed without API keys
- **WHEN** the version of a merged change was deployed without API keys
- **THEN** the run fails, saying so, before the health check and the traffic move

#### Scenario: An unhealthy version (manual)
- **WHEN** the version fails its health check
- **THEN** the run fails, traffic is unchanged, and the version is stopped, so a rollback cannot choose it

### Requirement: Check a version before its release
The health check SHALL run against the version's own URL while it has no traffic, and SHALL pass only when the version
refuses a build without an API key and builds a program that the clusters accept.

#### Scenario: A healthy version
- **WHEN** the version refuses a build without a key, and builds the Anchor template to an sBPF v3 program
- **THEN** the check passes

#### Scenario: A version that answers a build without a key
- **WHEN** the version accepts a build that carries no key
- **THEN** the check fails

#### Scenario: A version that cannot build a program
- **WHEN** the build is answered with an error, or the template does not compile
- **THEN** the check fails, with the server's answer or the compiler's output

#### Scenario: A version that builds what the clusters refuse
- **WHEN** the built program has an sBPF version from v0 to v2, or is no ELF file
- **THEN** the check fails, naming the version flag or the size

### Requirement: Never release older code over newer
A release that follows a merge SHALL move no traffic when `master` holds a different server than the release's commit.

#### Scenario: A newer server change is on master (manual)
- **WHEN** the release of a merge starts after another server change reached `master`
- **THEN** traffic is unchanged, and the run passes with a notice that the newer change's run releases it

#### Scenario: A rollback waits behind a release (manual)
- **WHEN** a rollback is dispatched while a release runs, and another release starts waiting after it
- **THEN** the rollback still runs

### Requirement: Stop the versions of earlier merges
A release that follows a merge and moved traffic SHALL stop the running versions of earlier merges that are older than
the live one, except the version that was live before. It SHALL stop no version made by hand, and a failure to stop one
SHALL NOT fail the release.

#### Scenario: Older merged versions are running
- **WHEN** a merge's version goes live, and versions of earlier merges still run
- **THEN** each is chosen to be stopped but the one that was live before

#### Scenario: Versions the cleanup leaves alone
- **WHEN** the list also holds versions made by hand, stopped ones, and one newer than the live version
- **THEN** none of them is chosen

#### Scenario: No older version was live before
- **WHEN** traffic was split before the release, or the version live before is not older than the live one
- **THEN** no version is chosen

### Requirement: Tag what a merge released
After a release that follows a merge, the run SHALL tag the commit `server-<version>`. A failure to tag SHALL NOT fail
the run.

#### Scenario: A merge's version went live (manual)
- **WHEN** the version of a merge was read back as holding all traffic
- **THEN** its commit has the tag `server-<version>`

### Requirement: A manual deploy keeps a tag's name for its own code
A **Server: deploy** run by hand SHALL name the version after the latest tag that a person made, and SHALL fail when
what deploys from `server/` has changed since that tag.

#### Scenario: The latest tag holds the server being deployed
- **WHEN** the latest tag is on the commit being built, or only files outside `server/` changed after it
- **THEN** the version is named after the tag

#### Scenario: The server changed since the latest tag
- **WHEN** a file under `server/` other than its README changed after the latest tag
- **THEN** the run fails before the deploy, naming the tag

#### Scenario: The latest tag marks a released merge
- **WHEN** the latest tag is one the release of a merge made
- **THEN** it is passed over for the latest tag a person made, and with none the run fails

### Requirement: A manual deploy starts from master
A **Server: deploy** run by hand SHALL fail on any ref other than `refs/heads/master`, before the checks and the
sign-in to GCP.

#### Scenario: A deploy dispatched from another branch
- **WHEN** **Server: deploy** is dispatched from a branch other than `master`
- **THEN** the run fails, naming the ref, and deploys nothing

## MODIFIED Requirements

### Requirement: Deploy stays parked
A deploy that does not come from a push changing the server SHALL NOT move traffic.

#### Scenario: Tagged release (manual)
- **WHEN** a push that leaves the server alone brings a tagged commit, or **Server: deploy** is dispatched
- **THEN** the new version is uploaded with no traffic, and going live takes a promote run
