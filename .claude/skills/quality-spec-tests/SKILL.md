---
name: quality-spec-tests
description: >
  Writes the missing test of each scenario the exclude list names, from the scenario's clauses, removes the
  scenario's line from the list, runs the test and the coverage gate, and reports the result. Never edits product
  code and never commits. Also runs the coverage gate alone, which fails on a spec scenario with no test, no
  `(manual)` mark, and no line in the exclude list, and in the `review` mode judges whether each test follows its
  scenario. Use for /quality-spec-tests, "write the tests for the listed scenarios", "cover <capability>", shrinking
  `excluded.txt` by writing tests, a red "Gates" step in CI over a scenario, "which scenarios lack tests", "why does the
  scenario check fail", /quality-spec-tests review, "do the tests follow their scenarios", and "was this test written
  from the spec".
argument-hint: "<capability> | <capability>: <scenario> [--opus] | [--base <ref>] | review [--all]"
---

# quality-spec-tests

`<root>` is `git rev-parse --show-toplevel`. `<list>` is the lines of the exclude list, the `layout.excludeList` path
of `<root>/quality.config.json`, that start with `specs/scenario-has-test:` and a space, read without that prefix; removing a key removes its whole line. Run commands with absolute paths, `git -C <root>`, or
`yarn --cwd <root>/client-v2`, never `cd`. The rules a test follows are the `scenario-tests` spec
([delta](../../../openspec/changes/scenario-tests/specs/scenario-tests/spec.md)) and `client-v2/AGENTS.md`.

| Argument | Section |
| --- | --- |
| `<capability>` or `<capability>: <scenario>`, with `--opus` or without | 1 to 4 |
| none or `--base <ref>` | [Coverage](#coverage) |
| `review` or `review --all` | [Review](#review) |

## 1. Resolve the targets

Read `<list>`, without comment lines, blank lines, or trailing spaces.

- An argument holding a colon followed by a space is one key `<capability>: <scenario>`. A key that is not a line of
  `<list>` stops the run with `not on the exclude list: <key>`, and nothing is written.
- Any other argument is a capability: the targets are every line of `<list>` that starts with the capability, a
  colon, and a space. No such line stops the run with `not on the exclude list: <capability>`.

## 2. Start one subagent per scenario

For each target, start one subagent with the Agent tool, with the model and effort the user set for this skill:

| Argument | Model | Effort |
| --- | --- | --- |
| none | `sonnet` | `xhigh` |
| `--opus` | `opus` | `xhigh` |

Pass these values explicitly; they are not the subagent's choice. Subagents for scenarios of different capabilities
may run at the same time; subagents for one capability run one after another, since they may write to one test file.

The subagent's brief, with `<key>`, `<capability>`, and `<scenario>` filled in:

1. Read the scenario `#### Scenario: <scenario>` and its clauses from `<root>/openspec/specs/<capability>/spec.md`,
   with the requirement above it.
2. Read product code only to learn how to drive it: selectors, routes, function names, and fixtures. Take every
   assertion from a THEN clause, or an AND after one, never from what the code does.
3. Pick the level by decision 4 of `<root>/openspec/changes/scenario-tests/design.md`: integration (a vitest file
   `client-v2/vitest.config.ts` collects, or a `node --test` file `yarn test-api` runs) when slices working together
   show the behaviour without a browser; end-to-end (Playwright under `client-v2/e2e/`) when it needs a real browser
   with user clicks, a running validator, a connected wallet, or the real wasm CLIs. Follow `client-v2/AGENTS.md` for
   where the test file goes. Never cite a scenario from an in-source unit block.
4. Title the test with the key, as a string literal: the Playwright `test("<key>")`, or the outer
   `describe("<key>")` of a vitest or `node --test` test. Write each GIVEN and WHEN as a nested `describe` titled
   with the clause, whose hook runs it, and each THEN as an `it` titled with the clause; in Playwright, each clause is
   a `test.step` titled with the clause, or a GIVEN is an enclosing `test.describe` titled with it.
5. Never edit product code, a spec, or another test. Add to an existing test file only the new `describe` or `test`.
6. Run the one test file: `yarn --cwd <root>/client-v2 test-unit <file>` for vitest,
   `node --test <file>` for a `node --test` file, `yarn --cwd <root>/client-v2 test-e2e <file>` for Playwright.
7. Report the test file, the level, pass or fail, and on a failure the failing output. A failing test stays as
   written: do not change it to pass, and do not change the product.

## 3. Remove the lines and run the gate

After each subagent reports, remove the key's line from `<list>` with the Edit tool. Then run
`yarn --cwd <root>/client-v2 gates:check` once and keep its output.

## 4. Report

One block per scenario:

```text
<key>
  test: <file> (<level>)
  result: pass | fail
  <failing output, on a fail>
  line removed from excluded.txt
```

Then the summary line of `gates:check` and its exit code. A failing test is handed to the developer, who decides
whether the test or the product is wrong. Commit nothing.

## Coverage

Run `make -C <root> quality-gates-check ARGS="<arguments>"` and print the blocks of the gates
`specs/scenario-has-test` and `specs/test-names-one-scenario`. `--base <ref>` compares with the fetched base.

`make quality-gates-update` rewrites every gate's lines from the current findings; run it only on a branch whose
tests caught up, since a line it adds fails the base comparison.

[`manual.txt`](manual.txt), the `layout.manualRegister.path` of `quality.config.json`, holds the link and the reason
of each `(manual)` mark a pull request adds; the `urlPatterns` beside that path are the accepted links. The gate
`specs/testable-scenario` judges whether the reason holds. To print a pull request's `## Manual scenarios` section
from the register:

```sh
node <root>/.claude/skills/quality-spec-tests/scripts/manual-section.mjs <pull request URL>
```

## Review

`/quality-spec-tests review [--all]` runs the `spec-tests-review` agent over scenario-test pairs. The rules are the
`scenario-tests` requirement "A reviewer judges whether each test follows its scenario" in the
[`gates-engine` change](../../../openspec/changes/gates-engine/specs/scenario-tests/spec.md).

1. `<file>` is `<root>/.github/reviews/<branch>.spec-pairs.tsv`, with `/` in the branch name replaced by `-`. Create
   its folder, since the redirect in step 2 does not:

   ```sh
   mkdir -p <root>/.github/reviews
   ```

2. Without `--all`, resolve `<merge-base>` as step 1 of the `quality-gates` skill does, and write the pairs that
   changed since it:

   ```sh
   node <root>/.claude/skills/quality-spec-tests/scripts/spec-tests.mjs --pairs --base <merge-base> > <file>
   ```

   With `--all`, run the same command without `--base <merge-base>`, which writes every pair.
3. No row in `<file>` → print `quality-spec-tests: no pairs in scope` and stop.
4. Launch the `spec-tests-review` agent with the absolute path of `<file>`. Print its lines as they come. Every
   finding is `important`, and none blocks the merge.
