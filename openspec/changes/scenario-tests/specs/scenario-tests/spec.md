# Spec Delta

## Purpose

**Area:** the spec coverage report, the generated `tests.md` of each capability, the exclude list gate, which
`yarn run check` and the `checks` job of `client-v2` run (CI), and the `quality-spec-tests` skill.

How each OpenSpec scenario of `client-v2` maps to a test, at which level, and clause by clause, and how the coverage
report, the generated `tests.md` of each capability, and the exclude list gate check that mapping.

## ADDED Requirements

### Requirement: Every scenario is a test or is marked manual

Every `#### Scenario:` in a spec under `openspec/specs/` or an active change SHALL be checked by a test titled
`<capability>: <scenario name>`, where `<capability>` is the folder that holds the `spec.md`, or SHALL end its heading
with `(manual)`. An unconditionally skipped or unwritten test SHALL NOT count. Unconditional skips are `.skip`,
`.fixme`, or `.todo` on `test`, `it`, or `describe` (`test.describe.skip` and `test.describe.fixme` included), a test
whose body calls `test.skip()` or `test.fixme()` with no condition, and a `node:test` call whose `skip` or `todo`
option is the literal `true` or a string. A conditionally skipped test SHALL count. Conditional skips are an in-body
`test.skip(<condition>, …)` or `test.fixme(<condition>, …)`, a `skip` or `todo` option holding any other expression,
and vitest's `skipIf` and `runIf`. A scenario that only a `## REMOVED` section of a delta names SHALL owe no test
from the delta. A scenario marked `(manual)` that a test cites SHALL be reported as a conflict. `yarn gates:check`
SHALL exit with an error on the conflict. A `(manual)` scenario SHALL name its reason as the requirement "A manual
scenario names its reason" sets out.

#### Scenario: A scenario with a browser test

- **GIVEN** a Playwright test in `e2e/` titled with the scenario's capability and name
- **WHEN** `yarn gates:check` runs
- **THEN** counts the scenario as tested at the end-to-end level

#### Scenario: A scenario with neither a test nor the mark

- **WHEN** `yarn gates:check` runs over a scenario no test cites and whose heading has no `(manual)` mark
- **THEN** lists the scenario as uncovered, with its spec file and line

#### Scenario: A skipped test

- **WHEN** the only test titled with a scenario is a `test.skip`
- **THEN** lists the scenario as uncovered

#### Scenario: A test that skips itself under a condition

- **WHEN** the only test titled with a scenario calls `test.fixme(browserName === "firefox", …)` inside its body
- **THEN** counts the scenario as tested

#### Scenario: A node test skipped without a database

- **WHEN** the only test titled with a scenario is a `node:test` call with `{ skip: !DB && "DATABASE_URL not set" }`
- **THEN** counts the scenario as tested

#### Scenario: A test that skips itself with no condition

- **WHEN** the only test titled with a scenario calls `test.fixme()` with no argument inside its body
- **THEN** lists the scenario as uncovered

#### Scenario: A manual scenario

- **WHEN** a scenario's heading ends with `(manual)`
- **THEN** counts it as manual and asks for no test

#### Scenario: A manual scenario a test cites

- **WHEN** a test is titled with a scenario whose heading ends with `(manual)`
- **THEN** exits with an error, naming the scenario and the test as a conflict

#### Scenario: A scenario only a removal names

- **WHEN** a scenario appears only under the `## REMOVED Requirements` heading of an active change's delta
- **THEN** asks no test for that copy of the scenario

### Requirement: A scenario is checked at the integration or the end-to-end level

A scenario SHALL be checked at the integration level, by a vitest file the `include` globs of
`client-v2/vitest.config.ts` collect or a `node --test` file `yarn test-api` runs, when layers or slices working
together show the behaviour without a browser. It SHALL be checked at the end-to-end level, by Playwright under
`e2e/`, when it needs a real browser with user clicks or an environment: a running validator, a connected wallet, or
the real wasm CLIs. An
in-source unit block SHALL NOT cite a scenario. The checker SHALL take a test's level from its file's path, not from
the kind of test the file holds.

#### Scenario: A scenario checked by a vitest file

- **GIVEN** a vitest file under `src/` whose `describe` is titled with the scenario's capability and name
- **WHEN** `yarn gates:check` runs
- **THEN** counts the scenario as tested at the integration level

#### Scenario: A scenario checked by a `.test.mts` file

- **GIVEN** a vitest file under `src/` named `<name>.test.mts` whose `describe` is titled with the scenario's capability
  and name
- **WHEN** `yarn gates:check` runs
- **THEN** counts the scenario as tested at the integration level

#### Scenario: A scenario checked by a node test file

- **GIVEN** a `*.test.mjs` file under `scripts/` whose `describe` is titled with the scenario's capability and name
- **WHEN** `yarn gates:check` runs
- **THEN** counts the scenario as tested at the integration level

#### Scenario: A scenario title in an in-source block

- **WHEN** the only `describe` titled with a scenario sits in a module's in-source block
- **THEN** lists the scenario as uncovered

#### Scenario: Review of the level a test was written at (manual)

- **WHEN** a pull request adds a test for a scenario
- **THEN** passes review only when the level matches the criteria: integration without a browser, end-to-end for
  user clicks in a real browser or a real environment

### Requirement: Each clause of a scenario is a titled step of its test

A scenario's clauses SHALL be list items that start with `**GIVEN**`, `**WHEN**`, `**THEN**`, or `**AND**`. GIVEN is
optional and SHALL come first, used only when a precondition must be stated apart from the action. An AND belongs to
the clause before it. Each clause SHALL be a step of the test, titled with the clause text, in the scenario's order.

#### Scenario: A clause wrapped over two lines

- **GIVEN** a clause whose text continues on an indented second line
- **WHEN** `yarn gates:check` reads the scenario
- **THEN** reads one clause, with both lines joined by a single space

#### Scenario: A test with a step for every clause

- **WHEN** a test has a step for each clause of its scenario, in order
- **THEN** lists no missing clause for the scenario

#### Scenario: A clause without a step

- **WHEN** a test has no step titled with one clause of its scenario
- **THEN** names that clause as missing for that test

#### Scenario: Steps in another order

- **WHEN** a test titles every clause but puts a THEN step before the WHEN step
- **THEN** names that THEN clause as missing

### Requirement: A Playwright test carries its clauses as steps

A Playwright test that checks a scenario SHALL be titled `<capability>: <scenario name>` and SHALL hold one
`test.step` per WHEN, THEN, and AND clause, titled with the clause. A GIVEN SHALL be either a `test.step` in the test
or a `test.describe` (or `test.describe.serial`) titled with the clause that encloses the test, whose hook runs the
precondition. Steps whose title starts with no clause keyword SHALL be ignored.

#### Scenario: A GIVEN as an enclosing describe

- **GIVEN** a Playwright test inside a `test.describe` titled with the scenario's GIVEN clause
- **WHEN** the test's body has a step for every other clause
- **THEN** lists no missing clause for the scenario

#### Scenario: A step that names no clause

- **WHEN** a Playwright test has an extra `test.step` whose title starts with no clause keyword
- **THEN** ignores that step

### Requirement: A vitest or node test carries its clauses as nested titles

A vitest or `node --test` test that checks a scenario SHALL be a `describe` titled `<capability>: <scenario name>`
holding an optional `describe` titled with the GIVEN clause, then a `describe` titled with the WHEN clause, then one
`it` per THEN and per AND after a THEN. An AND after a GIVEN or a WHEN SHALL be a `describe` nested in the one
before it. Each precondition and action SHALL run in a hook of its `describe`. A clause step SHALL count only inside
the `describe` of the GIVEN, WHEN, or AND clause before it. A flat `it` or `test` titled
`<capability>: <scenario name>` SHALL cite its scenario. Every clause of that scenario SHALL be missing for it.

#### Scenario: A vitest test with a nested WHEN

- **GIVEN** a `describe` for the scenario that holds a `describe` titled with the WHEN clause
- **WHEN** that `describe` holds an `it` titled with each THEN clause and each AND after a THEN
- **THEN** lists no missing clause for the scenario

#### Scenario: A THEN beside the WHEN

- **WHEN** an `it` titled with a THEN clause sits beside the WHEN `describe` instead of inside it
- **THEN** names that THEN clause as missing

#### Scenario: An AND after the WHEN

- **GIVEN** a scenario whose WHEN clause is followed by an AND clause and then a THEN clause
- **WHEN** a vitest test nests a `describe` titled with the AND inside the WHEN `describe`, with the THEN `it` in it
- **THEN** lists no missing clause for the scenario

#### Scenario: A flat test titled with the scenario

- **WHEN** a `node --test` file holds a `test` titled with a scenario's capability and name and no clause step
- **THEN** counts the scenario as tested and names every clause as missing for that test

### Requirement: Titles are string literals

Every scenario, step, and clause title SHALL be a string literal or a template literal without a substitution. A
title built from a variable, a concatenation, or a substitution SHALL NOT count as the scenario or the clause it
would name.

#### Scenario: A title built from a variable

- **WHEN** a test's title is a variable that holds a scenario's capability and name
- **THEN** does not count that test for the scenario

### Requirement: Clause text matches after whitespace and emphasis are normalised

The checker SHALL compare a clause with a step title after joining wrapped lines, collapsing each run of whitespace
to one space, and removing the `**` emphasis around the keyword. Every other character, backticks included, SHALL
match exactly. A clause reworded in the spec SHALL be missing until its step is retitled.

#### Scenario: A reworded clause

- **GIVEN** a test whose steps matched its scenario
- **WHEN** a THEN clause is reworded in the spec and the test is not changed
- **THEN** names the reworded clause as missing for that test

#### Scenario: A clause with code in backticks

- **WHEN** a clause holds a path in backticks and its step title holds the same backticks
- **THEN** lists no missing clause for that step

### Requirement: An assertion clause starts with a verb

Every THEN clause, and every AND after a THEN, SHALL start with a verb after its keyword. A GIVEN, a WHEN, and an
AND after either SHALL keep their subject. For a scenario not on the exclude list, `yarn gates:check` SHALL exit with
an error on an assertion clause whose first word is on this closed list: the, a, an, it, its, no, nothing, that,
each, every, both, neither, one. It SHALL also exit with an error on an assertion clause whose first character is a
backtick. For a scenario on the exclude list, it SHALL report how many such clauses each capability holds.

#### Scenario: A THEN that starts with an article in a scenario not on the exclude list

- **GIVEN** a scenario not on the exclude list
- **WHEN** the scenario has a THEN clause that starts with "the"
- **THEN** exits with an error, naming the scenario and the clause

#### Scenario: An AND after a THEN that starts with a backtick in a scenario not on the exclude list

- **GIVEN** a scenario not on the exclude list
- **WHEN** the scenario has an AND clause after a THEN that starts with a backtick
- **THEN** exits with an error, naming the scenario and the clause

#### Scenario: A THEN that starts with an article on the exclude list

- **WHEN** a scenario on the exclude list has a THEN clause that starts with "the"
- **THEN** counts the clause in the capability's report line and exits without an error

#### Scenario: A WHEN and its AND with a subject

- **GIVEN** a scenario not on the exclude list
- **WHEN** the scenario has a WHEN clause and an AND after it that both start with "the"
- **THEN** accepts both clauses

#### Scenario: A first word the list does not name

- **GIVEN** a scenario not on the exclude list
- **WHEN** the scenario has a THEN clause whose first word is not on the closed list
- **THEN** accepts the clause

### Requirement: The coverage report lists tests, levels, missing clauses, and duplicates

The scenario check of `yarn gates:check` SHALL report, per scenario, each test that cites it (file and title), the
test's level, and the clauses each test is missing. It SHALL list every scenario that more than one test cites as a
candidate duplicate. It SHALL NOT fail on a candidate duplicate.

#### Scenario: Two tests cite one scenario

- **WHEN** a Playwright test and a vitest test are both titled with one scenario's capability and name
- **THEN** lists the scenario among candidate duplicates, naming both tests
- **AND** exits without an error

### Requirement: Each capability has a generated tests.md

Each capability with a `spec.md` under `openspec/specs/` SHALL have a committed `tests.md` beside it, generated from
`openspec/specs/` only. It SHALL hold one row per clause per test: clause, test file, test title, and level. A clause
the test has no step for SHALL have a row naming that test's file and title, with "missing" in place of the level. A
manual scenario SHALL have one row reading "manual". An uncovered scenario SHALL have one row reading "none". The
generator SHALL delete a `tests.md` whose folder has no `spec.md`.

#### Scenario: A tested scenario's rows

- **WHEN** the generator runs over a scenario with three clauses that one test checks
- **THEN** writes three rows for it to the capability's `tests.md`, each naming the test file, the test title, and the
  level

#### Scenario: A clause without a step in tests.md

- **WHEN** the generator runs over a scenario with three clauses whose one test has a step for two of them
- **THEN** writes three rows for it, the row of the clause without a step reading "missing" in place of the level

#### Scenario: A manual scenario's row

- **WHEN** the generator runs over a scenario marked `(manual)`
- **THEN** writes one row for it to the capability's `tests.md`, reading "manual"

#### Scenario: An uncovered scenario's row

- **WHEN** the generator runs over a scenario no test cites and whose heading has no `(manual)` mark
- **THEN** writes one row for it to the capability's `tests.md`, reading "none"

#### Scenario: A scenario only an active change adds

- **WHEN** an active change's delta adds a scenario to a capability
- **THEN** leaves that scenario out of the capability's `tests.md`

#### Scenario: A retired capability

- **WHEN** the generator runs over a folder under `openspec/specs/` that holds a `tests.md` and no `spec.md`
- **THEN** deletes that `tests.md`

### Requirement: CI fails on a stale tests.md

CI SHALL fail, in the job that runs the checks and without a production build, when a committed `tests.md` differs
from the generator's output or a capability lacks one, naming each file and the command that regenerates it.

#### Scenario: A test renamed without regenerating

- **GIVEN** a committed `tests.md` that names a test title
- **WHEN** the test is retitled and `tests.md` is not regenerated
- **THEN** fails the freshness check, naming the `tests.md` and the command that regenerates it

#### Scenario: A capability without tests.md

- **WHEN** a capability's folder under `openspec/specs/` has a `spec.md` and no `tests.md`
- **THEN** fails the freshness check, naming the missing file

### Requirement: The exclude list gates every scenario

The gates' committed exclude list, `.claude/skills/quality-gates/excluded.txt`, SHALL name the scenarios of
`openspec/specs/` that are not yet up to standard, one `specs/scenario-has-test: <capability>: <scenario>` per line,
with `#` starting a comment line. A scenario is up to standard when a test cites it, every clause is a step of that
test, and every assertion clause starts with a verb. `yarn gates:check` SHALL exit with an error on a scenario of
`openspec/specs/` that is not on the list, not `(manual)`, and not up to standard. It SHALL exit with an error on a
listed scenario that is up to standard, on a listed name that is no scenario of `openspec/specs/` or is a `(manual)`
one, and on a line that appears twice. A listed scenario that is not up to standard SHALL be reported only.

#### Scenario: An uncovered scenario not on the exclude list

- **WHEN** a scenario of `openspec/specs/` has no test, no `(manual)` mark, and no line in the exclude list
- **THEN** exits with an error, naming the scenario

#### Scenario: A listed scenario that now has a test

- **WHEN** a scenario on the exclude list is up to standard
- **THEN** exits with an error, naming the line to remove

#### Scenario: A listed name that is no scenario

- **WHEN** the exclude list names a scenario that `openspec/specs/` does not hold
- **THEN** exits with an error, naming the line to remove

#### Scenario: A listed manual scenario

- **WHEN** the exclude list names a scenario whose heading ends with `(manual)`
- **THEN** exits with an error, naming the line to remove

#### Scenario: A duplicate line

- **WHEN** the exclude list holds one line twice
- **THEN** exits with an error, naming the line

#### Scenario: A missing clause in a scenario not on the exclude list

- **GIVEN** a scenario not on the exclude list
- **WHEN** a test of the scenario has no step for one clause
- **THEN** exits with an error, naming the scenario and the clause

#### Scenario: A missing clause in a scenario on the exclude list

- **WHEN** a test of a scenario on the exclude list has no step for one clause
- **THEN** reports the clause and exits without an error

### Requirement: The exclude list only shrinks

Given a base branch with `--base <ref>`, `yarn gates:check` SHALL exit with an error on each line of the exclude
list that the base branch's list lacks, unless the line's scenario is marked `(manual)` in `openspec/specs/` on the
base branch. The base branch SHALL be read at the merge base of `<ref>` and `HEAD`, in this and every other
comparison of the scenario check. A base branch without the file SHALL skip the comparison. Without `--base`, it
SHALL compare nothing.

#### Scenario: A line added to the list

- **GIVEN** a base branch whose exclude list lacks a line
- **WHEN** `yarn gates:check --base <ref>` runs over an exclude list that holds the line
- **THEN** exits with an error, naming the line

#### Scenario: A line added for a scenario manual on the base branch

- **GIVEN** a base branch whose exclude list lacks a line and whose `openspec/specs/` marks the line's scenario
  `(manual)`
- **WHEN** `yarn gates:check --base <ref>` runs over an exclude list that holds the line
- **THEN** passes the comparison

#### Scenario: A line removed from the list

- **GIVEN** a base branch whose exclude list holds a line
- **WHEN** `yarn gates:check --base <ref>` runs over an exclude list without the line
- **THEN** passes the comparison

#### Scenario: A base branch without the list

- **WHEN** `yarn gates:check --base <ref>` runs and the base branch has no exclude list
- **THEN** skips the comparison

#### Scenario: A run without a base branch

- **WHEN** `yarn gates:check` runs without `--base`
- **THEN** compares no exclude lists

### Requirement: A manual scenario names its reason

A committed register, at `layout.manualRegister.path` of `quality.config.json`, SHALL name the reason of each
`(manual)` scenario a PR adds, one `<capability>: <scenario> <url> <reason>` per line. The key omits the `(manual)`
suffix and the space before it. The URL is the first whitespace-separated field holding `://`. The reason is the rest
of the line, and it is required. `#` starts a comment line. An accepted URL matches one of the `urlPatterns` beside
that path. A missing register file SHALL fail the run. Specs SHALL hold no issue id or Linear URL. A renamed
`(manual)` scenario is a new key and needs a line, which may link the old reason.

On every run, `yarn gates:check` SHALL exit with an error on a line whose key is no `(manual)` scenario of
`openspec/specs/` or an active change. It SHALL exit with an error on a line with no accepted URL, on a line with no
reason, and on a key listed twice. Given a base branch with `--base <ref>`, it SHALL also exit with an error on each
`(manual)` scenario whose key the base branch's `openspec/specs/` and active changes do not mark `(manual)` and no line
of the register with an accepted URL lists. Without `--base`, it SHALL compare no marks.

`.claude/skills/quality-spec-tests/scripts/manual-section.mjs <url>` SHALL print the `## Manual scenarios` section of
the pull request at `<url>`. The section holds one line naming the capabilities, then one bullet per register line
whose URL is `<url>` or continues it with `#`, `/`, or `?`. Each bullet names the scenario and gives its reason. The
script SHALL exit 1 when no line links `<url>`, and SHALL exit 1 naming each linking line that lacks a reason or a
`<capability>: <scenario>` key.

#### Scenario: A new manual scenario without a reason

- **GIVEN** a base branch on which a scenario is not `(manual)`
- **WHEN** `yarn gates:check --base <ref>` runs over the scenario marked `(manual)` with no line in `manual.txt`
- **THEN** exits with an error, naming the scenario with its spec file and line

#### Scenario: A new manual scenario with a reason

- **GIVEN** a base branch on which a scenario is not `(manual)`
- **WHEN** `yarn gates:check --base <ref>` runs over the scenario marked `(manual)` with a line in `manual.txt`
  holding an accepted URL and a reason
- **THEN** passes the comparison

#### Scenario: A manual scenario of the base branch

- **GIVEN** a base branch on which a scenario is `(manual)`
- **WHEN** `yarn gates:check --base <ref>` runs over the scenario marked `(manual)` with no line in `manual.txt`
- **THEN** passes the comparison

#### Scenario: A new manual scenario in an active change

- **GIVEN** a base branch on which a scenario is not `(manual)`
- **WHEN** `yarn gates:check --base <ref>` runs over the scenario marked `(manual)` only in an active change's
  delta, with no line in `manual.txt`
- **THEN** exits with an error, naming the scenario

#### Scenario: A delta marks a specified scenario manual

- **GIVEN** a base branch on which a scenario of `openspec/specs/` is not `(manual)`
- **WHEN** `yarn gates:check --base <ref>` runs over an active change's delta that marks the scenario `(manual)`,
  with no line in `manual.txt`
- **THEN** exits with an error, naming the scenario with the delta's file and line

#### Scenario: A manual scenario the archive moves

- **GIVEN** a base branch on which an active change marks a scenario `(manual)`
- **WHEN** `yarn gates:check --base <ref>` runs over the scenario marked `(manual)` in `openspec/specs/` and no
  longer in the change
- **THEN** passes the comparison

#### Scenario: A reason for a scenario that is not manual

- **WHEN** `yarn gates:check` runs over a line of `manual.txt` whose key is no `(manual)` scenario
- **THEN** exits with an error, naming the line to remove

#### Scenario: A reason without an accepted link

- **WHEN** `yarn gates:check` runs over a line of `manual.txt` whose URL is no accepted URL
- **THEN** exits with an error, naming the line

#### Scenario: A duplicate reason

- **WHEN** `yarn gates:check` runs over `manual.txt` holding two lines with one key
- **THEN** exits with an error, naming the key

#### Scenario: A register line without a reason

- **WHEN** `yarn gates:check` runs over a line of `manual.txt` holding an accepted URL and nothing after it
- **THEN** exits with an error, naming the line

#### Scenario: The manual section of a pull request

- **WHEN** `manual-section.mjs <url>` runs over a register whose lines link that pull request and another
- **THEN** prints `## Manual scenarios`, one line naming the capabilities, and one bullet per line that links the pull
  request, with the scenario's name and reason

### Requirement: An active change does not gate its own scenarios

The scenario check SHALL owe a test only for the scenarios of `openspec/specs/`. A scenario only an active change adds
SHALL NOT fail the run.

#### Scenario: A proposal adds a scenario

- **WHEN** an active change's delta adds a scenario and no test cites it
- **THEN** exits without an error

### Requirement: A skill writes the test of a listed scenario

The `quality-spec-tests` skill SHALL take a capability or one `<capability>: <scenario>` key from the exclude list,
write each scenario's test from the scenario's clauses, remove the scenario's line from the list, and run the test and
`yarn gates:check`. It SHALL take assertions from the THEN clauses, never from what the product code does. It SHALL
NOT edit product code, specs, or other tests. A test that fails SHALL stay as written and be reported to the
developer with its output.

#### Scenario: A listed scenario gets its test (manual)

- **WHEN** the developer runs `/quality-spec-tests <capability>: <scenario>` on a line of the exclude list
- **THEN** writes a test titled with the key, removes the line, and reports the test file and its result

#### Scenario: A key not on the list (manual)

- **WHEN** the developer runs `/quality-spec-tests` with a key the exclude list does not hold
- **THEN** stops with "not on the exclude list" and writes nothing

#### Scenario: A test that fails against the product (manual)

- **WHEN** the written test fails
- **THEN** reports the failing output to the developer and leaves the product code unchanged
