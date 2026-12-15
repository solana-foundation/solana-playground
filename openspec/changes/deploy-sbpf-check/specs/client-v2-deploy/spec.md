# Spec Delta

## ADDED Requirements

### Requirement: An imported program the cluster refuses stops the deploy

Before any transaction, a deploy SHALL read the sBPF version in the binary's ELF header (`e_flags`: 0 to 4, or the
legacy `0x20` for v2) and, only when it is v0 to v2, whether the selected cluster has activated SIMD-0500. When an
imported binary is v0 to v2 and the cluster refuses it, the deploy SHALL stop with nothing sent and nothing built,
with a message that names `cargo build-sbf --arch v3`. A deploy call that pauses or resumes a run under way SHALL NOT
check again.

#### Scenario: An imported sBPF v0 program

- **WHEN** the imported binary declares sBPF v0, the selected cluster has SIMD-0500 active, and the user deploys
- **THEN** the deploy stops before any transaction, nothing is built, and the error names
  `cargo build-sbf --arch v3`

### Requirement: A Playground build the cluster cannot take stops the deploy

When the build server holds no binary for the program's build, or the build is sBPF v0 to v2 and the cluster
refuses it, the deploy SHALL stop before any transaction and SHALL NOT build the program itself: the user builds
again from the Build step, then deploys. The message SHALL say which of the two it found. For a refused build it
SHALL also name a build server that builds sBPF v3, since a server that still builds the old version makes the
same build again.

#### Scenario: A build the server no longer holds

- **WHEN** the user deploys a Playground build and the build server answers "Program is not built"
- **THEN** the deploy stops before any transaction, nothing is built, and the error is "The build server no longer
  holds this program's build. Build it again, then deploy."

#### Scenario: A build the cluster refuses

- **WHEN** the user deploys a Playground build that declares sBPF v0 on a cluster with SIMD-0500 active
- **THEN** the deploy stops before any transaction, nothing is built, and the error is "This build is sBPF v0,
  which this cluster no longer deploys (SIMD-0500). Build it again, then deploy; if the new build is still sBPF v0,
  choose a build server that builds sBPF v3, such as the Solana Foundation's."

### Requirement: The Build step asks for the build a deploy could not use

When a deploy stops because the Playground build cannot deploy as it is, the Flow SHALL open the Build step, SHALL
no longer show the build as done, and Build SHALL say why with "Build again" as its one action, until a build
succeeds. A build the person stops SHALL leave that request in place, and the console status SHALL read "Build
again to deploy".

#### Scenario: The Build step asks for a new build

- **WHEN** the user deploys from the Deploy stage and the deploy stops because the build server no longer holds the
  build
- **THEN** the Flow opens Build, the Build step is no longer marked done, Build shows "Build again to deploy" with
  the deploy's reason and a "Build again" button, and a successful build clears it

### Requirement: A build-server answer that is not a program stops the deploy

When the build server answers a Playground build's download with bytes that are not a 64-bit little-endian ELF, the
deploy SHALL stop before sending anything, with "The build server answered with something that is not a
program binary. Build again, then deploy; if it repeats, check the build server in Settings.", and SHALL report the
failure to error tracking.

#### Scenario: The build server answers with no program binary

- **WHEN** the user deploys a Playground build and the build server's download answers with an HTML page
- **THEN** the deploy stops before sending anything, with the message naming that the answer is not a
  program binary

### Requirement: An imported file that is not a program stops the deploy

When the imported bytes are not a 64-bit little-endian ELF, empty bytes included, the deploy SHALL stop before
sending anything, with "The imported file is not a program binary. Import the `.so` that `cargo build-sbf` writes,
then deploy.", since uploading them pays for a buffer the loader refuses.

#### Scenario: An imported file that is not a program

- **WHEN** the user imports a file whose bytes are not a 64-bit ELF and deploys
- **THEN** the deploy stops before any transaction, without reading the cluster's feature, and the error names the
  `.so` that `cargo build-sbf` writes

### Requirement: A binary the cluster may take goes on

The check SHALL NOT stop a program binary that declares sBPF v3 or later, one whose flags no loader version knows
(the cluster judges it), or a v0 to v2 binary on a cluster where SIMD-0500 is not active. The deploy SHALL upload the
Playground build the check passed without downloading it again. When the feature cannot be read, a v0 to v2 binary
SHALL count as refused, the terminal SHALL say the refusal was not checked, and an error SHALL say the cluster may
not deploy it.

#### Scenario: A v3 build

- **WHEN** the user deploys a Playground build that declares sBPF v3
- **THEN** the deploy goes on without building again or reading the cluster's feature, and uploads the bytes the
  check read

#### Scenario: A cluster without SIMD-0500

- **WHEN** the user deploys a Playground build that declares sBPF v0 on a cluster where SIMD-0500 is not active
- **THEN** the deploy goes on with that build, without building again

#### Scenario: The cluster's feature cannot be read

- **WHEN** the user deploys a Playground build that declares sBPF v0 and reading SIMD-0500's account fails
- **THEN** the terminal prints "Warning: Could not read whether this cluster deploys sBPF v0; treating it as
  refused.", and the deploy stops as on a cluster that refuses v0, with an error saying the cluster "may not deploy"
  the build

### Requirement: The check stops when the project or network changes

The deploy SHALL stop, before any SOL moves, when the open project or the selected network changed between the
start of the binary check and its end, since its verdict then belongs to another program or cluster.
That stop SHALL replace whatever else the check ended with, keeping it as the error's cause and in the log, except
a stop the user asked for, which SHALL stay a stop.

#### Scenario: The project or network changes during the check

- **WHEN** the user opens another project while the check downloads the build, or selects another network while it
  reads the cluster's feature
- **THEN** the deploy stops with "The project changed while the deploy checked its binary. Open the project to
  deploy, then deploy again." or "The network changed while the deploy checked its binary. Deploy again."

## MODIFIED Requirements

### Requirement: A failed last build asks in the panel

When the last build failed and a deploy is started from the stage, the stage
SHALL ask in a dialog titled "The last build failed", with "Deploy last
build" and "Cancel", before anything is sent. "Cancel" SHALL stop the deploy
with nothing sent and no failure shown; "Deploy last build" SHALL deploy the
last good build when the binary check passes it, and otherwise stop
as "A Playground build the cluster cannot take stops the deploy" says. The
terminal SHALL NOT ask the same question for that run.

#### Scenario: Cancel the stale deploy (manual)

- **WHEN** the last build failed and the user presses Deploy, then "Cancel"
- **THEN** no transaction is sent and the stage shows no failure callout
