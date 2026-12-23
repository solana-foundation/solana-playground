## ADDED Requirements

### Requirement: Show the versions
A deploy that fails after it signed in to GCP, and every **Server: delete version** run, SHALL write every
`playground-server` version to the job summary. A **Server: delete version** run given no version SHALL change nothing.

#### Scenario: The version list is shown
- **WHEN** a run shows the version list
- **THEN** each version has its traffic share, serving status and creation time, newest first
- **AND** a version whose record lacks one of them is still shown

### Requirement: Delete a version without traffic
A **Server: delete version** run given a version SHALL delete it only when it receives no traffic and is not the last
version an empty-input rollback can choose. It SHALL run only on `master` of `solana-foundation/solana-playground`, never
at the same time as a promote or rollback run. It SHALL NOT replace a waiting promote or rollback run.

#### Scenario: A version without traffic is named
- **WHEN** the run names a version that receives no traffic, serving or stopped, and is not the last to roll back to
- **THEN** that version is chosen for deletion

#### Scenario: A stale version is named by its tag
- **WHEN** the run names `v1.1.2`, version `v1-1-2` receives no traffic, and an older serving version exists
- **THEN** version `v1-1-2` is chosen for deletion

#### Scenario: The named version receives traffic
- **WHEN** the named version receives any share of traffic, however small
- **THEN** the run fails, names the version, and nothing is deleted

#### Scenario: The last version to roll back to is named
- **WHEN** the named version is the only serving one created before the version that receives all traffic
- **THEN** the run fails, names the version, and nothing is deleted

#### Scenario: One of several versions to roll back to is named
- **WHEN** the named version receives no traffic and another serving version was created before the live one
- **THEN** the named version is chosen for deletion, even if an empty-input rollback would choose it

#### Scenario: No version receives traffic
- **WHEN** the list shows no version with traffic
- **THEN** the run fails and nothing is deleted

#### Scenario: The version to delete does not exist
- **WHEN** the run names a version that does not exist
- **THEN** the run fails, names the version and lists the existing ones

#### Scenario: The version is still listed after the delete
- **WHEN** the version is still in the list after the delete
- **THEN** the run fails
