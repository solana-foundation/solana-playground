# Spec Delta

## ADDED Requirements

### Requirement: An imported program the cluster refuses stops the deploy

Before any transaction, a deploy SHALL read the sBPF version in the binary's ELF header (`e_flags`: 0 to 4, or the
legacy `0x20` for v2) and, only when it is v0 to v2, whether the selected cluster has activated SIMD-0500. When an
imported binary is v0 to v2 and the cluster refuses it, the deploy SHALL stop with nothing sent and nothing built,
with a message that names `cargo build-sbf --arch v3`.

#### Scenario: An imported sBPF v0 program

- **WHEN** the imported binary declares sBPF v0, the selected cluster has SIMD-0500 active, and the user deploys
- **THEN** the deploy stops before any transaction, nothing is built, and the error names
  `cargo build-sbf --arch v3`

### Requirement: A Playground build the cluster cannot take is built again

When the build server holds no binary for the program's build, or the build is sBPF v0 to v2 and the cluster
refuses it, the deploy SHALL print a warning in the terminal that says which of the two it found, build the program
again and deploy the new build.

#### Scenario: A build the server no longer holds

- **WHEN** the user deploys a Playground build and the build server answers "Program is not built"
- **THEN** the terminal prints "Warning: The build server holds no binary for this program's build. Building it
  again.", the program is built again, and the deploy goes on with the new build

#### Scenario: A build the cluster refuses

- **WHEN** the user deploys a Playground build that declares sBPF v0 on a cluster with SIMD-0500 active
- **THEN** the terminal prints "Warning: This build is sBPF v0, which the cluster refuses. Building it again.", the
  program is built again, and the deploy goes on with the new build

### Requirement: A new build that still cannot deploy stops the deploy

When the check built the program again and that build failed, the server holds no binary for it, or the binary is
still a version the cluster refuses, the deploy SHALL stop before any transaction. The message SHALL say what to do:
fix the build errors, build again, or choose a build server that builds sBPF v3. A rebuild that is refused or throws
(signed out, a busy server) SHALL stop the deploy with its own error.

#### Scenario: The build fails again

- **WHEN** the check builds the program again and the build fails to compile
- **THEN** the deploy stops before any transaction with "The program did not build. Fix the build errors, then
  deploy again."

#### Scenario: The new build holds no binary

- **WHEN** the check builds the program again and the build server still answers "Program is not built"
- **THEN** the deploy stops before any transaction with "The build server holds no binary for the build it just
  made. Build again, then deploy."

#### Scenario: The build server still builds old sBPF

- **WHEN** the check builds the program again and the new binary still declares sBPF v0 on a cluster with
  SIMD-0500 active
- **THEN** the deploy stops before any transaction, and the error names the version and says to choose a build
  server that builds sBPF v3

### Requirement: A build-server answer that is not a program stops the deploy

When the build server answers a Playground build's download with bytes that are not a 64-bit little-endian ELF, the
deploy SHALL stop before building or sending anything, with "The build server answered with something that is not a
program binary. Build again, then deploy.", and SHALL report the failure to error tracking.

#### Scenario: The build server answers with no program binary

- **WHEN** the user deploys a Playground build and the build server's download answers with an HTML page
- **THEN** the deploy stops before building or sending anything, with the message naming that the answer is not a
  program binary

### Requirement: A binary the cluster may take goes on

The check SHALL NOT stop or rebuild a binary that declares sBPF v3 or later, an imported binary whose version cannot
be read (bytes that are not a 64-bit ELF, or flags no loader version knows; the cluster judges it), or a v0 to v2
binary on a cluster where SIMD-0500 is not active. When the feature cannot be read, a v0 to v2 binary SHALL count as
refused, the terminal SHALL say the refusal was not checked, and an error SHALL say the cluster may not deploy it.

#### Scenario: A v3 build

- **WHEN** the user deploys a Playground build that declares sBPF v3
- **THEN** the deploy goes on without building again or reading the cluster's feature

#### Scenario: A cluster without SIMD-0500

- **WHEN** the user deploys a Playground build that declares sBPF v0 on a cluster where SIMD-0500 is not active
- **THEN** the deploy goes on with that build, without building again

#### Scenario: The cluster's feature cannot be read

- **WHEN** the user deploys a Playground build that declares sBPF v0 and reading SIMD-0500's account fails
- **THEN** the terminal prints "Warning: Could not read whether this cluster deploys sBPF v0; treating it as
  refused.", the rebuild warning says the cluster "may refuse" the build, and the program is built again, as on a
  cluster that refuses v0

#### Scenario: A binary that is not an ELF

- **WHEN** the user deploys an imported binary whose bytes are not a 64-bit ELF
- **THEN** the check lets the deploy go on without reading the cluster's feature

### Requirement: The check stops when the project or network changes

The deploy SHALL stop, before any SOL moves, when the open project or the selected network changed between the
start of the binary check and its end, since its verdict and any rebuild then belong to another program or cluster.
That stop SHALL replace whatever else the check ended with.

#### Scenario: The project or network changes during the check

- **WHEN** the user opens another project while the check builds again, or selects another network while it reads
  the cluster's feature
- **THEN** the deploy stops with "The project changed while the deploy checked its binary. Open the project to
  deploy, then deploy again." or "The network changed while the deploy checked its binary. Deploy again."

## MODIFIED Requirements

### Requirement: A failed last build asks in the panel

When the last build failed and a deploy is started from the stage, the stage
SHALL ask in a dialog titled "The last build failed", with "Deploy last
build" and "Cancel", before anything is sent. "Cancel" SHALL stop the deploy
with nothing sent and no failure shown; "Deploy last build" SHALL deploy the
last good build when the binary check passes it, and otherwise build again
as "A Playground build the cluster cannot take is built again" says. The
terminal SHALL NOT ask the same question for that run.

#### Scenario: Cancel the stale deploy (manual)

- **WHEN** the last build failed and the user presses Deploy, then "Cancel"
- **THEN** no transaction is sent and the stage shows no failure callout
