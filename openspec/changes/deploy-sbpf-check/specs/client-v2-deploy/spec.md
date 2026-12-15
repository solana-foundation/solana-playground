# Spec Delta

## ADDED Requirements

### Requirement: An imported program the cluster refuses stops the deploy

Before any transaction, a deploy SHALL read the sBPF version in the binary's ELF header (`e_flags`) and whether the
selected cluster has activated SIMD-0500, which refuses sBPF v0 to v2. When an imported binary is v0 to v2 and the
cluster refuses it, the deploy SHALL stop with nothing sent and nothing built, with a message that names
`cargo build-sbf --arch v3`.

#### Scenario: An imported sBPF v0 program

- **WHEN** the imported binary declares sBPF v0, the selected cluster has SIMD-0500 active, and the user deploys
- **THEN** the deploy stops before any transaction, nothing is built, and the error names
  `cargo build-sbf --arch v3`

### Requirement: A Playground build the cluster cannot take is built again

When the build server no longer holds the program's build, or the build is sBPF v0 to v2 and the cluster refuses
it, the deploy SHALL print a warning in the terminal, build the program again and deploy the new build. The
warning SHALL say which of the two it is.

#### Scenario: A build the server no longer holds

- **WHEN** the user deploys a Playground build and the build server answers "Program is not built"
- **THEN** the terminal prints "Warning: The build server no longer holds this program's build. Building it
  again.", the program is built again, and the deploy goes on with the new build

#### Scenario: A build from before sBPF v3

- **WHEN** the user deploys a Playground build that declares sBPF v0 on a cluster with SIMD-0500 active
- **THEN** the terminal prints a warning that starts "Warning: This build is from before the build server moved to
  sBPF v3", the program is built again, and the deploy goes on with the new build

### Requirement: A new build that still cannot deploy stops the deploy

When the check built the program again and that build failed, the server holds no binary for it, or the binary is
still a version the cluster refuses, the deploy SHALL stop before any transaction. The message SHALL say what to do:
fix the build errors, build again, or choose a build server that builds sBPF v3.

#### Scenario: The build fails again

- **WHEN** the check builds the program again and the build fails
- **THEN** the deploy stops before any transaction with "The program did not build. Fix the build errors, then
  deploy again."

#### Scenario: The build server still builds old sBPF

- **WHEN** the check builds the program again and the new binary still declares sBPF v0 on a cluster with
  SIMD-0500 active
- **THEN** the deploy stops before any transaction, and the error names the version and says to choose a build
  server that builds sBPF v3

### Requirement: A binary the cluster may take goes on

The check SHALL NOT stop or rebuild a binary that declares sBPF v3 or later, one whose bytes are not a 64-bit ELF
(the cluster judges it), or a v0 to v2 binary on a cluster where SIMD-0500 is not active. When the feature cannot be
read, a v0 to v2 binary SHALL count as refused, as every public cluster refuses it.

#### Scenario: A v3 build

- **WHEN** the user deploys a Playground build that declares sBPF v3
- **THEN** the deploy goes on without building again

#### Scenario: A cluster without SIMD-0500

- **WHEN** the user deploys a Playground build that declares sBPF v0 on a cluster where SIMD-0500 is not active
- **THEN** the deploy goes on with that build, without building again

#### Scenario: The cluster's feature cannot be read

- **WHEN** the user deploys a Playground build that declares sBPF v0 and reading SIMD-0500's account fails
- **THEN** the program is built again, as on a cluster that refuses v0

#### Scenario: A binary that is not an ELF

- **WHEN** the user deploys an imported binary whose bytes are not a 64-bit ELF
- **THEN** the check lets the deploy go on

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
