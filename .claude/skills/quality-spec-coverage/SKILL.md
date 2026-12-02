---
name: quality-spec-coverage
description: >
  Runs the scenario coverage gate, which fails on a spec scenario with no test, no `(manual)` mark, and no line in
  the exclude list. Use for /quality-spec-coverage, a red "Scenario coverage" step in CI, "which scenarios lack
  tests", "why does spec:coverage fail", and shrinking the exclude list.
argument-hint: "[--base <ref> | --strict]"
---

# quality-spec-coverage

The rules are the [`scenario-tests` spec](../../../openspec/changes/scenario-tests/specs/scenario-tests/spec.md); the
report names each group's fix under its heading.

`<root>` is `git rev-parse --show-toplevel`. Run commands from `<root>` with absolute paths, never `cd`.

## Run

```sh
make quality-spec-coverage                          # what `yarn run check` and CI's push runs run
make quality-spec-coverage ARGS="--base <ref>"      # what CI's pull request runs run, against the fetched base
make quality-spec-coverage ARGS=--strict            # ignore the exclude list: every uncovered scenario fails
```

## The exclude list and the manual register

The scenario lines of the gates' shared [`excluded.txt`](../quality-gates/excluded.txt), under
`specs/scenario-has-test`, only shrink: on a pull request, a line the base branch's list lacks fails `yarn gates:check`,
which CI runs. `yarn spec:coverage` remains for this skill and `/quality-spec-tests`, reading the same lines.
`make quality-spec-coverage-update` rewrites only those lines from the scenarios that have no test; run it on a branch
whose tests caught up, since a line it adds fails the base comparison. `/quality-spec-tests <capability>` writes the missing tests
of a capability and removes their lines.

[`manual.txt`](manual.txt) holds the reason link of each `(manual)` mark a pull request adds; the gate
`specs/testable-scenario` judges whether the reason holds.
