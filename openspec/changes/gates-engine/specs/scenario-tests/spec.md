# Spec Delta

## ADDED Requirements

### Requirement: A reviewer judges whether each test follows its scenario

`yarn spec:coverage --pairs` SHALL print one row per test titled with a scenario that has no `(manual)` mark,
`<capability>: <scenario>\topenspec/<spec file>:<line>\t<test file>:<line>`, sorted by key, with paths relative to
the repository root. With `--base <ref>` it SHALL keep a row only when the scenario's block, its heading through the
line before the next heading, differs from the block of the same key at `<ref>` or is absent there, or when the test
file differs from `<ref>` or is untracked. The `spec-tests-review` agent SHALL read each pair's scenario block and
test. It SHALL report a pair whose test arranges a condition other than the WHEN, holds no assertion that fails when
a THEN or AND outcome is missing, takes an expected value from the code's output rather than the scenario text, or
asserts internal calls or mocks the code under test. Every finding SHALL be `important`. The agent SHALL edit
nothing.

#### Scenario: The pairs of a branch

- **WHEN** `yarn spec:coverage --pairs --base <ref>` runs on a branch that changes one scenario's text and the test
  file of one other scenario
- **THEN** prints a row for each of the two scenarios and no other row

#### Scenario: Every pair

- **WHEN** `yarn spec:coverage --pairs` runs without `--base`
- **THEN** prints a row for every scenario that has a test

#### Scenario: An outcome no assertion checks (manual)

- **WHEN** `spec-tests-review` judges a pair whose test asserts the THEN clause and not the AND clause
- **THEN** reports the pair, naming the AND clause

#### Scenario: An expected value copied from the code (manual)

- **WHEN** `spec-tests-review` judges a pair whose expected value is a snapshot or the return value of the code
  under test
- **THEN** reports the pair
