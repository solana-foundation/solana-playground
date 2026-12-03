---
name: quality-spec-coverage
description: >
  Runs the scenario coverage gate, which fails on a spec scenario with no test, no `(manual)` mark, and no line in
  the exclude list, and in the `fidelity` mode judges whether each test follows its scenario. Use for
  /quality-spec-coverage, a red "Scenario coverage" step in CI, "which scenarios lack tests", "why does spec:coverage
  fail", shrinking the exclude list, /quality-spec-coverage fidelity, "do the tests follow their scenarios", and "was
  this test written from the spec".
argument-hint: "[--base <ref> | --strict | fidelity [--all]]"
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

## Fidelity

`/quality-spec-coverage fidelity [--all]` runs the `spec-tests-review` agent over scenario-test pairs. The rules are
the `scenario-tests` requirement "A reviewer judges whether each test follows its scenario" in the
[`gates-engine` change](../../../openspec/changes/gates-engine/specs/scenario-tests/spec.md).

1. `<file>` is `<root>/.github/reviews/<branch>.spec-pairs.tsv`, with `/` in the branch name replaced by `-`.
2. Without `--all`, resolve `<merge-base>` as step 1 of the `quality-gates` skill does, and write the pairs that
   changed since it:

   ```sh
   node <root>/.claude/skills/quality-spec-coverage/scripts/spec-coverage.mjs --pairs --base <merge-base> > <file>
   ```

   With `--all`, run the same command without `--base <merge-base>`, which writes every pair.
3. No row in `<file>` → print `quality-spec-coverage: no pairs in scope` and stop.
4. Launch the `spec-tests-review` agent with the absolute path of `<file>`. Print its lines as they come. Every
   finding is `important`, and none blocks the merge.
