# Design

The rules are in the [spec](specs/scenario-tests/spec.md). This file holds the facts they rest on, the reasons, and
the alternatives rejected.

## Context

The facts in this section were read at `8c8d5460b`. The first two were read again at `ff96996b2`, and the `test.step`
and conditional-skip facts at `3b4f79837`.

- `.claude/skills/quality-spec-tests/scripts/spec-tests.mjs` reads scenarios from `openspec/specs/` and active changes,
  and literal test titles from the `tests` groups of `quality.config.json`. It keeps no nesting. The scenario check of
  `yarn gates:check`, `.claude/skills/quality-gates/checks/scenario-coverage.mjs`, imports these readers.
- The "Gates" step of the `checks` job in `.github/workflows/reusable-client-v2.yml` fetches the base branch on
  `pull_request` runs and passes `--base FETCH_HEAD`.
- Only `e2e/client-v2-layout.e2e.spec.ts` uses `test.step`, and its one step is titled with a variable. No test title
  in `e2e/`, `src/`, or `api/` starts with a clause keyword. The `node --test` files of the quality tools under
  `.claude/skills/` and `scripts/eslint-layers.test.mjs` hold titles that do.
- `openspec validate --all --strict` passes with a `tests.md` beside a `spec.md`, and ignores a `#### Scenario:`
  heading inside it. `/opsx:archive` writes only `spec.md`, and retiring a capability deletes only `spec.md`.
- `jest/valid-title` warns on "unit", "integration", and "e2e" in a `describe` title. A warning fails `yarn lint` only
  when the total passes `--max-warnings`.
- `client-v2/CLAUDE.md`, "A test title says what the code does", accepts "should", a verb, or the scenario format. It
  sets no rule for the first word of a clause.
- `api/ai.test.mjs`, `src/app/ShareGistDialog/ShareGistDialog.test.tsx`, and `scripts/server-url-gate.test.mjs` title a
  flat `it` or `test` with a scenario. The last cites "A preview build without the variable" and "A CI build", which
  `client-v2-build-server-endpoint` marks `(manual)`.
- `vitest.config.ts` names the files vitest collects in `include`. It also sets `mockReset: true`, which clears every
  mock's recorded calls before each test.
- Some tests skip themselves under a condition known only at run time:
  - `client-v2-layout: The editor's keyboard button on an iPhone` calls `test.fixme(browserName === "firefox", …)`. The
    `ui-migration` change's delta of `client-v2-layout` holds its scenario.
  - The database cases of `node --test` files such as `api/projects.test.mjs` hold
    `{ skip: !DB && "DATABASE_URL not set" }`.
  - `e2e/two-tabs.e2e.spec.ts` and `e2e/account-sync.e2e.spec.ts` each call `test.fixme(!!process.env.CI, …)` in one
    test. Neither test cites a scenario.
- A unit test that calls `vi.mock` or renders React keeps a `*.test.ts` file (`client-v2/AGENTS.md`), so a file under
  `src/` is not always an integration test.

### The spike

A spike applied this design to `client-v2-custom-rpcs`: the checker, the rewritten spec, and the converted tests. It is
uncommitted work on top of `8c8d5460b` in a local worktree, so its own numbers cannot be derived again from the
repository. It ran before the exclude list existed: its gate was `yarn spec:coverage`, with the capability on a list of
strict capabilities.

- The conversion covered 20 tests, with 60 clause steps and 2 steps with no clause keyword. The file grew from 465 to
  615 lines, and the tests gained 4 assertions.
- `yarn spec:coverage` passed, and `yarn test-e2e e2e/client-v2-custom-rpcs.e2e.spec.ts` gave 20 passed. A renamed
  leaf, a THEN moved beside its WHEN, and a renamed WHEN each made `yarn spec:coverage` fail.
- The longest `test.step` line is 149 columns, and 6 exceed 120.
- The spike's checker read `e2e/` only. The `describe` and `it` form has not run under a checker.

## Goals / Non-Goals

**Goals:**

- One parser of test sources for the scenario check, the coverage report, and the `tests.md` generator, so the three
  agree on which test checks which clause.
- One rule that matches a clause to its step in every runner.
- A failure name that reads as the scenario's clauses.

**Non-Goals:**

- Running the tests. The checker reads source text.
- Checking that a scenario has the clause format. `openspec/config.yaml` asks for it, and review checks it. A scenario
  with no clause keyword has no clause to miss.
- Splitting a compound THEN. At `8c8d5460b`, 916 of the 966 scenarios in `openspec/specs/` hold exactly two clauses, so
  one THEN often holds several assertions.

## Decisions

### 1. Vitest and node tests: GIVEN and WHEN as nested `describe`s

Why: a hook has no title, so a WHEN run in a bare `beforeEach` leaves the checker nothing to read. A nested `describe`
carries the title and holds the hook, and vitest's failure name reads
`<capability>: <scenario> > WHEN ... > THEN ...`. An AND after a GIVEN or a WHEN is a `describe` too, because it
extends a precondition or an action.

Where a step runs is the test author's choice. A GIVEN whose precondition is a constant fixture has no hook.

| Hook         | Cost                                                                                                  | Use when                                       |
| ------------ | ----------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `beforeEach` | The action runs once per `it`                                                                         | The action is fast, or an `it` changes the result |
| `beforeAll`  | The `it`s share one result: an `it` that changes it breaks the next, and a failed action fails them all | The action is slow and every `it` only reads   |

A THEN that asserts on a mock needs `beforeEach`, or a `beforeAll` that copies the spy's calls into a variable.
`mockReset` clears the calls before the first `it` reads them, so "sends no request" would pass whatever the action
did.

A flat `it` or `test` titled with a scenario cites it with no clause step. Counting the test as complete would hide the
difference this change exists to report. Not counting it would show a scenario with a passing test as uncovered.

Rejected alternative:

- One `it` per scenario with the clauses as comments. A comment is not part of the failure name, and the checker reads
  only titles.

### 2. Playwright: nested `test.step`s; a GIVEN may be an enclosing `test.describe`

Why: Playwright adds the enclosing steps to a failure's name. For a failed assertion the spike's run printed:

```text
client-v2-custom-rpcs: A local validator over plain HTTP is accepted › WHEN a person saves `http://localhost:8899` › THEN saves and picks it
```

`formatTestHeader`, in the Playwright version `client-v2/yarn.lock` locks, adds the steps only when every failed
attempt fails along one step path. A retry that fails in another step gives a name without steps.

Nesting also gives a place to a THEN observed while its action still runs. "A URL that answers is saved" asserts the
spinner in "Save" while the health request is held, then lets the request answer.

Why the enclosing `test.describe`: a precondition several scenarios share belongs in a hook, and a `test.step` inside a
hook is not in the test's body.

Rejected alternative:

- One `test.step` per clause, side by side in the test body. The failure name held only the scenario and the THEN, the
  checker needed a second matching rule, and a THEN observed during its action had no place.

### 3. Sources are parsed with the TypeScript compiler API

The checker parses each file with `ts.createSourceFile` and keeps the nesting of `test`, `test.describe`, `test.step`,
`describe`, and `it`. `typescript` is a dependency of `client-v2`, so `yarn gates:check` runs only where those
dependencies are installed.

Why: decision 1 depends on which `it` sits in which `describe`. A regular expression reads one title per call, loses
the nesting, and reads only the quote style it names.

A member call that is no skip form reads as its base call. A list of the other members would lack the next one a runner
adds. `skipIf` and `runIf` are curried: in `describe.skipIf(condition)("title", fn)` the callee is itself a call, which
reads as a `describe` skipped under a condition.

A conditional skip counts as covering its scenario, because the checker cannot evaluate a condition such as
`browserName === "firefox"`. Counting it as skipped would report the iPhone scenario of Context as uncovered, though CI
runs it on Chromium. `test.skip()` and `test.skip(true, …)` need no evaluation as a statement of the body, so there
they are unconditional. Inside an `if` they depend on its condition.

Rejected alternative:

- A listing reporter (`vitest list`, `playwright test --list`). Playwright's list omits `test.step` titles, and the
  listing needs the real wasm packages and a configured environment, which the `checks` job does not build.

### 4. Sources and levels follow the file's path

| Source                                                                | Level       |
| --------------------------------------------------------------------- | ----------- |
| `client-v2/e2e/**/*.ts`                                               | end-to-end  |
| the files the `include` globs of `client-v2/vitest.config.ts` collect | integration |
| the `*.test.mjs` files the `test-api` script of `package.json` runs   | integration |

The `vitest` test group of `quality.config.json` copies the `include` globs, and a test fails when the two differ. A
file vitest runs, such as a `<name>.test.mts`, is therefore always read. In-source blocks are not a source.

The path cannot tell a single-module test from an integration test. Such a test cites no scenario. If it cites one,
the checker reports it at the integration level, and review judges the level.

Why a `node --test` row: the checker's own tests and the tests of `api/` modules run there.

### 5. A clause matches a step by normalised text and by nesting

Why nesting: a THEN outside its WHEN never saw the action. An `it` beside the WHEN `describe` runs without its hook.
The order inside one container catches a leaf written before the leaf of an earlier clause.

Why backticks stay: removing them would need a second rule for what counts as formatting.

Why a missing container is named alone: one renamed WHEN left every clause under it without a step, and the spike
printed up to 6 lines for one renamed step.

Why a later WHEN nests in the WHEN before it: the failure name then says that the later THEN ran after both actions,
the later step sees the locals of the first, and in vitest the first WHEN's hook still runs. A container beside the
first loses all three.

Why a step with no clause keyword is ignored: a test keeps its helper steps and its assertions beyond the clauses. The
spike needed this for a test that runs one scenario over two values in a loop.

Why a clause step that matches no clause is reported: it is left behind when its clause is removed or reworded, and a
check of missing clauses alone passes the test.

The checker does not follow calls, so a clause step inside a helper function is not seen.

### 6. Report shape

The scenario check prints the scenarios with a finding, the count of clauses that break the verb rule, the candidate
duplicates, and the totals line, with the integration and end-to-end counts.

Why one line for a listed scenario's test with no clause step: at `8c8d5460b` no test held a clause step, so every test
missed every clause. The spike's report was 2,661 lines with every clause named, and 838 in the compact form, 513 of
them the one-line findings.

Why a `(manual)` scenario that a test cites fails the run: the mark says that the scenario needs no test, and the test
says that it has one. Only the author knows which is right. The exclude list cannot name a `(manual)` scenario, so no
line exempts the conflict.

### 7. `tests.md`: one per capability, generated, checked in the `checks` job

`yarn spec:tests` writes the files. `yarn spec:tests --check` writes nothing and exits with an error that names each
file that would change, and the command to run.

```markdown
# <capability> tests

Generated by `yarn spec:tests` from [spec.md](spec.md) and the tests that cite it. Do not edit.

## <scenario name>

| Clause | Test file | Test title | Level |
|---|---|---|---|
| WHEN ... | `client-v2/e2e/<file>.ts` | <capability>: <scenario name> | end-to-end |
```

A row that reads `manual` or `none` leaves its other cells empty. A `|` in a cell is escaped. File paths are relative
to the repository root. Scenarios are `##` headings, so no reader of spec headings takes the file for a spec. A clause
under a missing container has a row, unlike in the report, so the file lists every clause.

Why every capability: the file answers "which tests check this capability" for any reader. Why the `checks` job: the
check reads only source text and needs no build.

### 8. The exclude list is a plain text file beside the gates

Until task 2.2 lands, a scenario is up to standard when a test is titled with its key. Task 2.2 adds the clause
findings, and the scenarios that have one return to the list in its PR.

Why a list of gaps: it gates every scenario from the start and records each gap by name. Why a scenario up to standard
may not stay listed: its line would exempt nothing. Why no flag: a local run fails where CI fails. Why outside
`openspec/`: the OpenSpec CLI and `/opsx:archive` never read or write the file.

Why a clause step that matches no clause is part of the standard: without it, a scenario whose test has such a step
could be neither listed nor unlisted.

Rejected alternative:

- A strict list, `client-v2/scripts/spec-coverage-strict.txt`, of gated capabilities. An uncovered scenario anywhere
  outside the list passed.

### 9. The list only shrinks; a line may be added for a scenario `(manual)` on the base branch

A gap a PR adds needs a test or the `(manual)` mark, not a line. The requirement "The exclude list only shrinks" of the
`quality-gates` capability holds the comparison of the list with the base branch's list. A retired capability's lines
leave the list in the PR that deletes its `spec.md`, because a line that names no scenario is stale.

A line may be added when the base branch marks its scenario `(manual)`. The PR that drops a wrong mark turns the
scenario into a gap, and must be able to list it.

The set of `(manual)` scenarios without a reason cannot grow, because each added mark needs a register line. The marks
that predate the register pass: at `3b4f79837`, 705 of the 1,290 scenarios in `openspec/specs/` are `(manual)`. The
printed count shows how many are left, and the `quality-spec-tests` skill writes their tests.

Rejected alternative:

- Moving every such scenario to the exclude list at once. It would drop the right marks with the wrong ones, and only a
  reader can tell them apart.

### 10. Active changes: only `openspec/specs/` is gated

A proposal lands before its code, so a scenario that only a delta holds has no test yet. A scenario an active change
modifies or removes keeps its test until the archive PR, which changes the scenario and the test together.

Why a heading under `## REMOVED Requirements` is no scenario: a delta that names a scenario there and adds it under
another requirement would otherwise hold two scenarios with one key, which the gate `specs/test-names-one-scenario`
reports.

### 11. Order of pull requests

The proposal lands as a docs-only PR (`client-v2/CLAUDE.md`, "Specs and changes", step 3). The tasks follow in PRs of
their own, in the order [tasks.md](tasks.md) gives. Until the change is archived the capability exists only as this
change's delta, so the pointers of task 1.1 name the delta, and the archive PR re-points them (task 6.1).

### 12. An assertion clause starts with a verb; the checker holds a positive rule on its first word

Why a verb: the clause is the test's step title verbatim, and its subject is the system under test, which the
scenario's title and its WHEN already name. A subject-first THEN repeats that subject in every failure name.

Why a positive rule: finding a verb needs a language parser, which adds a dependency and still misreads a word that is
both a noun and a verb ("reports", "lists"). An assertion clause states what the system does in the third person, and
that form of an English verb ends in "s". A quoted label, a proper noun, and a number fail the rule without being
listed.

At `8c8d5460b` the rule rejects 975 of the 977 assertion clauses in `openspec/specs/` outside `client-v2-custom-rpcs`.
Of the two it passes, one starts with a verb (`AND reads "Build the program first."` in `client-v2-stages`) and one
with a plural noun ("requests to the server carry …" in `assistant-tool-config`), which review catches.

On the deny list only `its` comes from the specs: it starts 26 of the 977 clauses. The other words are function words
that end in "s", listed without an occurrence.

Rejected alternative:

- A closed list of first words that are not verbs. It rejected 879 of the 977 clauses. The 98 it passed start with a
  quoted label (30), a capitalised word (38), a number (2), a lower-case word the list does not name, such as "step" or
  "once" (27), or bold emphasis (1). Such a list grows with every subject a spec author picks.

**Scope.** A scenario written after task 1.1 follows the rule through `openspec/config.yaml`. An existing scenario's
clauses are rewritten when its line leaves the exclude list.

**What a pilot may edit.** A pilot edits its capability's `spec.md` directly, without changing behaviour. It may:

- reword the first word of an assertion clause;
- drop a `(manual)` mark;
- move a condition into a GIVEN, or split a clause into a later WHEN and its THEN (decision 13);
- replace a placeholder or an example value (decision 14);
- add a scenario for a case that a narrowed scenario leaves out, with a test or the `(manual)` mark in the same PR.

The conversion of the tests adds an assertion for a clause part that had none.

Why directly: a delta would leave the old clauses in `openspec/specs/` until archive, and the gate reads only those
(decision 10). The pilot would not prove the gate on the rewritten clauses.

**Why two pilots.** `client-v2-custom-rpcs` (task 5.1) proves the Playwright form. `client-v2-build-server-endpoint`
(task 5.3) proves the vitest and `node --test` form, a scenario that moves from `(manual)` to tested, and the rule that
an in-source block cites no scenario. No active change edits either. The second pilot's scenarios have no GIVEN and no
AND, so the checker's own tests (task 2.2) cover those `describe`s.

**Open details.** Task 5.1 settles two:

- "Editing renames the chip" covers only a picked RPC once its condition is a GIVEN. The task decides whether an RPC
  that is not picked gets a scenario of its own.
- The THEN after "Use anyway" in "Offline, nothing is sent" reads "saves the RPC" in the spike, while its test asserts
  that the chip is checked. The task rewords the clause to name what the test asserts.

### 13. An assertion clause holds no user action and no condition

Why: a leaf holds only assertions, so an action inside a THEN has no step of its own, and the failure name does not say
that it ran. In the spike five clauses of `client-v2-custom-rpcs` broke the rule. One of them,
`AND pressing "Use anyway" saves the RPC and checks its chip`, became `WHEN the person presses "Use anyway"` and
`THEN saves the RPC and checks its chip`. At `8c8d5460b` nine scenarios already hold two WHENs.

Why review holds the rest of the clause: past the first word, telling an action from an assertion needs the meaning of
the clause.

### 14. A clause names the values its test uses

Why: the step title is the clause verbatim, and a literal title cannot substitute a value. A title with another value
than the test's describes a run that did not happen. At `8c8d5460b` six clauses of `client-v2-custom-rpcs` broke the
rule.

Where the value is incidental, the clause takes the test's value: `"Already saved as {that RPC's name}."` became
`"Already saved as Helius."`. Where the requirement depends on the value, the test takes the clause's.

A JSON object in a clause holds a quote or a colon, so the check on placeholders passes it. Review holds whether the
values are the test's, because the checker reads titles, not the values a test types.

## Risks / Trade-offs

- [Almost every existing assertion clause breaks the verb rule, so naming each one would make the other findings hard
  to find] → For a listed scenario the report prints one count per capability.
- [An active change that edits a scenario off the exclude list brings back subject-first clauses when it is archived] →
  The archive PR fails until it rewrites them, and the failure names each clause.
- [A clause that contains "unit", "integration", or "e2e", or a scenario of `client-v2-unit-tests`, becomes a `describe`
  title that `jest/valid-title` warns on, and the warnings count towards `--max-warnings`] → Task 2.3 narrows the
  rule's `mustNotMatch.describe` pattern.
- [`CLUSTER_URL_SELECTORS` in `client-v2/eslint.config.mjs` refuses a literal that holds a cluster address, so a clause
  that names one cannot be a step title] → The clause moves to a test host when its scenario leaves the exclude list,
  or the title takes an `eslint-disable-next-line` with a reason. In the spike the examples moved to `rpc.example.com`
  and `*.rpc.test`, in the clauses and the tests. At `8c8d5460b`, 11 clauses in 4 specs name a cluster address, 8 of
  them in `(manual)` scenarios, which have no step.
- [An unconditional `.fixme` on the test of a scenario off the exclude list fails every PR] → Intended: the gate makes
  the quarantine visible. The PR that adds the skip fixes the test, or marks the scenario `(manual)` with a reason in
  `manual.txt`. The checker does not read `e2e/known-skips.txt`.
- [A test whose skip condition holds in CI counts as covered, though CI never runs it] → Accepted, because the checker
  cannot evaluate a condition. At `3b4f79837` no test that cites a scenario is in that state (Context). The database
  cases run in CI, because the `checks` job sets `DATABASE_URL`.
- [Two PRs that retitle tests of one capability conflict in its `tests.md`] → The second PR rebases and runs
  `yarn spec:tests`.
- [A long clause makes a long test name and a long source line] → Accepted: the failure name reads as the spec,
  Prettier keeps a title on one line, and no lint rule limits the line.
- [A title built in a loop (`it.each`, `it(label, ...)`) cannot cite a scenario] → Such a test checks one module's table
  of cases, which is the unit level. A test that runs one scenario over several values keeps literal clause steps
  inside a step titled with each value (decision 5).
- [Task 2.2 raises the standard, so its PR adds lines to the exclude list and fails the base comparison] → A maintainer
  merges that PR past the failed check, which names each added line. The same holds for a line added in an emergency.
