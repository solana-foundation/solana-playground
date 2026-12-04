# Spec Delta

## ADDED Requirements

### Requirement: A reviewer judges whether each test follows its scenario

`yarn spec:coverage --pairs` SHALL print one row per test titled with a scenario that has no `(manual)` mark,
`<capability>: <scenario>\topenspec/<spec file>:<line>\t<test file>:<line>`, sorted by key, with paths relative to
the repository root. A scenario's block is its heading through the line before the next heading. `<ref>` SHALL be read
at the merge base of `<ref>` and `HEAD`. With `--base <ref>`, it SHALL keep a row only when the scenario's block differs from the block of the same key at `<ref>` or is absent
there, or when the test file differs from `<ref>` or is untracked. A row of a key that `openspec/specs/` and an active
change both hold SHALL point at a copy whose block differs from every block of the key at `<ref>`. Without such a
copy, or without `--base`, the row SHALL point at the active change's copy. The `spec-tests-review` agent SHALL read
each pair's scenario block and test. It SHALL report a pair whose test arranges a condition other than the WHEN,
holds no assertion that fails when a THEN or AND outcome is missing, takes an expected value from the code's output
rather than the scenario text, or asserts internal calls or mocks the code under test. Every finding SHALL be
`important`. The agent SHALL edit nothing.

#### Scenario: The pairs of a branch

- **WHEN** `yarn spec:coverage --pairs --base <ref>` runs on a branch that changes one scenario's text, changes the
  test file of a second, and adds an untracked test file for a third
- **THEN** prints a row for each of the three scenarios and no other row

#### Scenario: Every pair

- **WHEN** `yarn spec:coverage --pairs` runs without `--base`
- **THEN** prints a row for every scenario that has a test

#### Scenario: A rewritten copy of a scenario

- **WHEN** `yarn spec:coverage --pairs --base <ref>` runs on a branch that rewrites one copy of a scenario that
  `openspec/specs/` and an active change both hold
- **THEN** prints the row with the rewritten copy's spec file and line

#### Scenario: A scenario an active change holds

- **WHEN** `yarn spec:coverage --pairs` runs without `--base` over a scenario that `openspec/specs/` and an active
  change both hold
- **THEN** prints the row with the active change's spec file and line

#### Scenario: An outcome no assertion checks (manual)

- **WHEN** `spec-tests-review` judges a pair whose test asserts the THEN clause and not the AND clause
- **THEN** reports the pair, naming the AND clause

#### Scenario: An expected value copied from the code (manual)

- **WHEN** `spec-tests-review` judges a pair whose expected value is a snapshot or the return value of the code
  under test
- **THEN** reports the pair

### Requirement: A test title names exactly one scenario

The scenario check SHALL report a finding of the gate `specs/test-names-one-scenario` for each key
`<capability>: <scenario>` that two scenarios hold within `openspec/specs/`, or within one delta file of an active
change. The finding SHALL name every copy's spec file and line. A delta's scenario whose key a scenario of
`openspec/specs/` holds SHALL NOT count as a second copy. The check SHALL report a finding for each literal test
title that equals no scenario's key and whose text before the first colon and space names a capability that holds a
scenario. That finding SHALL name the test file and line. A title whose prefix names no capability SHALL be ignored.
A finding's key SHALL be the scenario key or the test title, so the exclude list can hold it.

#### Scenario: Two scenarios with one key

- **WHEN** two scenarios of `openspec/specs/` share one capability and name
- **THEN** reports a finding, naming the key and both spec files and lines

#### Scenario: A delta that modifies a scenario

- **WHEN** an active change's delta repeats the key of a scenario of `openspec/specs/`
- **THEN** reports no finding

#### Scenario: A test that names no scenario

- **WHEN** a test is titled with a known capability and a name no scenario has
- **THEN** reports a finding, naming the title and its test file and line
