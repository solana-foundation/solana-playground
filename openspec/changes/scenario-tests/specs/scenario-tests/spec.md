# Spec Delta

## Purpose

**Area:** the spec coverage report, the generated `tests.md` of each capability, the exclude list gate, which
`yarn run check` and the `checks` job of `client-v2` run (CI), and the `quality-spec-tests` skill.

How each OpenSpec scenario of `client-v2` maps to a test, at which level, and clause by clause, and how the coverage
report, the generated `tests.md` of each capability, and the exclude list gate check that mapping.

## ADDED Requirements

### Requirement: Every scenario is a test or is marked manual

Every `#### Scenario:` in a spec under `openspec/specs/` SHALL be checked by a test titled
`<capability>: <scenario name>`, where `<capability>` is the folder that holds the `spec.md`, or SHALL end its heading
with `(manual)`. The scenario check SHALL list a scenario with neither as uncovered, with its spec file and line. A
`(manual)` scenario that a test cites SHALL fail `yarn gates:check` as a conflict. A `#### Scenario:` heading under the
`## REMOVED Requirements` heading of a delta SHALL NOT count as a scenario.

A test skipped unconditionally SHALL NOT count, and a test skipped under a condition SHALL count. A skip on a
`describe` SHALL apply to every test inside it.

| Skip          | Forms |
| ------------- | ----- |
| Unconditional | `.skip`, `.fixme`, or `.todo` on `test`, `it`, `describe`, or `test.describe` |
| Unconditional | `test.skip()` or `test.fixme()`, with no argument or the literal `true` first, as a statement of the test's body |
| Unconditional | a `node:test` option `skip` or `todo` that is the literal `true` or a string |
| Conditional   | `test.skip()` or `test.fixme()` with any other first argument, or anywhere else in the body, such as in an `if` |
| Conditional   | a `node:test` option `skip` or `todo` with any other value |
| Conditional   | vitest's `skipIf` and `runIf` |

Any other member call, such as `test.only`, `describe.concurrent`, or `it.fails`, SHALL be read as its base call.

#### Scenario: A scenario with a browser test

- **GIVEN** a Playwright test in `e2e/` titled with the scenario's capability and name
- **WHEN** `yarn gates:check` runs
- **THEN** counts the scenario as tested at the end-to-end level

#### Scenario: A test skipped unconditionally

- **WHEN** the only test titled with a scenario is skipped by an unconditional form of the table, on the test or on a
  `describe` around it
- **THEN** lists the scenario as uncovered

#### Scenario: A test skipped under a condition

- **WHEN** the only test titled with a scenario is skipped by a conditional form of the table
- **THEN** counts the scenario as tested

#### Scenario: A test with a modifier that skips nothing

- **WHEN** the only test titled with a scenario sits in a `test.describe.only` or a `test.describe.parallel`
- **THEN** counts the scenario as tested

#### Scenario: A manual scenario a test cites

- **WHEN** a test is titled with a scenario whose heading ends with `(manual)`
- **THEN** exits with an error, naming the scenario and the test as a conflict

#### Scenario: A scenario a delta removes and adds

- **WHEN** an active change's delta names a scenario under `## REMOVED Requirements` and adds a scenario with the same
  name under `## ADDED Requirements`
- **THEN** reports no finding of the gate `specs/test-names-one-scenario` for the scenario

### Requirement: A scenario is checked at the integration or the end-to-end level

A scenario SHALL be checked at the integration level, by a vitest file the `include` globs of
`client-v2/vitest.config.ts` collect or a `node --test` file `yarn test-api` runs, when layers or slices working
together show the behaviour without a browser. It SHALL be checked at the end-to-end level, by Playwright under
`e2e/`, when it needs a real browser with user clicks or an environment: a running validator, a connected wallet, or
the real wasm CLIs. An in-source unit block SHALL NOT cite a scenario. The checker SHALL take a test's level from its
file's path, not from the kind of test the file holds.

#### Scenario: A scenario checked by a vitest file

- **GIVEN** a vitest file `src/shared/lib/ids.test.mts` whose `describe` is titled with the scenario's capability and
  name
- **WHEN** `yarn gates:check` runs
- **THEN** counts the scenario as tested at the integration level

#### Scenario: A scenario checked by a node test file

- **GIVEN** a node test file `scripts/server-url-gate.test.mjs` whose `describe` is titled with the scenario's
  capability and name
- **WHEN** `yarn gates:check` runs
- **THEN** counts the scenario as tested at the integration level

#### Scenario: A scenario title in an in-source block

- **WHEN** the only `describe` titled with a scenario sits in a module's in-source block
- **THEN** lists the scenario as uncovered

#### Scenario: Review of the level a test was written at (manual)

- **WHEN** a pull request adds a test for a scenario
- **THEN** gets a review of the test's level against the criteria: integration without a browser, end-to-end for
  user clicks in a real browser or a real environment

### Requirement: Each clause of a scenario is a titled step of its test

A scenario's clauses SHALL be list items that start with `**GIVEN**`, `**WHEN**`, `**THEN**`, or `**AND**`. GIVEN is
optional and SHALL come first. An AND belongs to the clause before it. A later WHEN SHALL be followed by assertion
clauses of its own. A GIVEN, a WHEN, and an AND after either is a container clause. A THEN, and an AND after a THEN,
is an assertion clause. Each clause SHALL be a step of the test, titled with the clause text:

| Runner                   | Scenario           | Container clause                      | Assertion clause |
| ------------------------ | ------------------ | ------------------------------------- | ---------------- |
| Playwright               | the `test`'s title | `test.step`                           | `test.step`      |
| vitest and `node --test` | a `describe`       | `describe`, whose hook runs the clause | `it`             |

A container SHALL hold the step of every clause after it. In Playwright a `test.describe` or `test.describe.serial`
around the test MAY carry the GIVEN instead, and its hook runs the precondition. A THEN observed while its action still
runs SHALL be a leaf in the WHEN container, with the rest of the action after it.

The checker SHALL read the clauses in order, starting in the test's body or the scenario's `describe` as the current
container. Each clause SHALL take the first child of the current container that has its text and comes after the child
the clause before it took there. The step of a container clause SHALL become the current container. A clause with no
such child SHALL be missing. The clauses under a missing container SHALL NOT be compared or named in the report. The
checker SHALL NOT read a step inside a helper function the test calls. A `test.step.skip` SHALL NOT be a step of its
clause. A flat `it` or `test` titled with a scenario SHALL cite it with no clause step.

#### Scenario: A clause wrapped over two lines

- **GIVEN** a clause whose text continues on an indented second line
- **WHEN** `yarn gates:check` reads the scenario
- **THEN** reads one clause, with both lines joined by a single space

#### Scenario: A clause step in a helper function

- **WHEN** a Playwright test calls a helper function that holds the `test.step` titled with a THEN clause of its
  scenario
- **THEN** names that THEN clause as missing

#### Scenario: A skipped step

- **WHEN** a Playwright test titles a THEN clause of its scenario with a `test.step.skip`
- **THEN** names that THEN clause as missing

#### Scenario: A Playwright test with nested steps

- **GIVEN** a Playwright test whose body holds a `test.step` titled with the WHEN clause
- **WHEN** that step holds a `test.step` titled with each THEN clause and each AND after a THEN
- **THEN** lists no missing clause for the scenario

#### Scenario: A GIVEN as an enclosing describe

- **GIVEN** a Playwright test inside a `test.describe` titled with the scenario's GIVEN clause
- **WHEN** the test's body has a step for every other clause
- **THEN** lists no missing clause for the scenario

#### Scenario: A vitest test with a nested WHEN

- **GIVEN** a `describe` for the scenario that holds a `describe` titled with the WHEN clause
- **WHEN** that `describe` holds an `it` titled with each THEN clause and each AND after a THEN
- **THEN** lists no missing clause for the scenario

#### Scenario: A flat test titled with the scenario

- **WHEN** a `node --test` file holds a `test` titled with a scenario's capability and name and no clause step
- **THEN** counts the scenario as tested

#### Scenario: A THEN beside its WHEN

- **WHEN** a test puts the leaf of a THEN clause beside the container of its WHEN, not inside it
- **THEN** names that THEN clause as missing

#### Scenario: Leaves in another order

- **WHEN** a test puts the leaf of an AND clause before the leaf of the THEN clause it follows, in one container
- **THEN** names that AND clause as missing

#### Scenario: An AND after the WHEN

- **GIVEN** a scenario whose WHEN clause is followed by an AND clause and then a THEN clause
- **WHEN** a vitest test nests a `describe` titled with the AND inside the WHEN `describe`, with the THEN `it` in it
- **THEN** lists no missing clause for the scenario

#### Scenario: A later WHEN nested in the first

- **GIVEN** a scenario whose clauses are a WHEN, a THEN, a later WHEN, and a THEN
- **WHEN** a test nests the container of the later WHEN in the container of the first WHEN, after the leaf of the
  first THEN, and holds the leaf of the last THEN in it
- **THEN** lists no missing clause for the scenario

#### Scenario: A later WHEN beside the first

- **GIVEN** a scenario whose clauses are a WHEN, a THEN, a later WHEN, and a THEN
- **WHEN** a test puts the container of the later WHEN beside the container of the first WHEN
- **THEN** names the later WHEN clause as missing

#### Scenario: A missing container names one clause

- **GIVEN** a scenario whose clauses are `WHEN the page reloads`, a THEN, and an AND
- **WHEN** a test holds the leaves of the THEN and the AND in a container titled `WHEN the page reloads twice`
- **THEN** names the clause `WHEN the page reloads` as missing
- **AND** names neither the THEN clause nor the AND clause

### Requirement: A step with no clause keyword is not a clause step

A `test.step`, a `describe`, or an `it` whose title starts with no clause keyword, or is not a literal, SHALL NOT be
a clause step. The clause steps nested in it SHALL count as children of its parent, and the matching SHALL ignore it
among clause steps.

#### Scenario: A clause step inside a step that names no clause

- **WHEN** a Playwright test nests the leaf of a THEN clause in a `test.step` titled `opens the theme menu`, inside
  the WHEN container
- **THEN** lists no missing clause for the scenario
- **AND** reports nothing for the step `opens the theme menu`

#### Scenario: Clause steps in a loop over two values

- **WHEN** a Playwright test runs its clause steps in a loop over two values, inside a `test.step` titled with the
  loop variable
- **THEN** lists no missing clause for the scenario

### Requirement: A clause step that matches no clause is reported

A `test.step`, a `describe`, or an `it` whose title starts with a clause keyword and that no clause of the cited
scenario takes SHALL be reported, an enclosing `test.describe` titled with a GIVEN included. A clause step nested in a
reported one SHALL NOT be reported a second time.

#### Scenario: A clause step that matches no clause

- **WHEN** a test of a scenario holds a `test.step` titled `THEN paints nothing`, which is no clause of the scenario
- **THEN** reports the step

### Requirement: Titles are string literals

Every scenario, step, and clause title SHALL be a string literal or a template literal without a substitution. A
title built from a variable, a concatenation, or a substitution SHALL NOT count as the scenario or the clause it
would name.

#### Scenario: A title built from a variable

- **WHEN** a test's title is a variable that holds a scenario's capability and name
- **THEN** does not count that test for the scenario

#### Scenario: A title in single quotes

- **WHEN** a test is titled `'client-v2-themes: A "Dracula" theme'`, in single quotes
- **THEN** counts that test for the scenario `A "Dracula" theme` of `client-v2-themes`

### Requirement: Clause text matches after whitespace and emphasis are normalised

The checker SHALL compare a clause with a step title after joining wrapped lines, collapsing each run of whitespace
to one space, and removing the `**` emphasis around the keyword. Every other character, backticks included, SHALL
match exactly. A clause reworded in the spec SHALL be missing until its step is retitled.

#### Scenario: A reworded clause

- **GIVEN** a test whose steps matched its scenario
- **WHEN** a THEN clause is reworded in the spec and the test is not changed
- **THEN** names the reworded clause as missing for that test

#### Scenario: A clause with code in backticks

- **WHEN** a clause holds a path in backticks and its step title holds the path without the backticks
- **THEN** names the clause as missing

### Requirement: An assertion clause starts with a verb

Every THEN clause, and every AND after a THEN, SHALL start with a verb after its keyword. The first word after the
keyword, with trailing `,.:;` removed, SHALL be lower-case letters only and end in "s" (shows, saves, sends). It
SHALL NOT be one of: its, this, as, always, unless, across, afterwards, besides, sometimes, towards. A GIVEN, a WHEN,
and an AND after either SHALL keep their subject.

An assertion clause SHALL hold no user action and no condition. An action SHALL be a WHEN, so an action after a THEN
SHALL be a later WHEN. A condition SHALL be a GIVEN or part of the WHEN. The first-word rule rejects a clause that
starts with either, such as "pressing" or "when". Review SHALL hold the rest of the clause.

For a scenario on the exclude list, and for an active change's delta, the report SHALL print one count per capability
of the clauses with another first word, instead of naming each.

#### Scenario: A first word that is no verb

- **GIVEN** a scenario not on the exclude list
- **WHEN** the scenario has assertion clauses that start with `the`, `"Settings"`, `Settings`, and `its`
- **THEN** exits with an error, naming the scenario and the four clauses

#### Scenario: A verb first

- **GIVEN** a scenario not on the exclude list
- **WHEN** the scenario has the clauses `WHEN the user saves`, `AND the page reloads`, `THEN shows the toast`, and
  `AND saves, then checks its chip`
- **THEN** accepts the four clauses

#### Scenario: A first word that is counted, not named

- **WHEN** a scenario on the exclude list and a scenario of an active change's delta each have a THEN clause that
  starts with "the"
- **THEN** counts each clause in its capability's report line and exits without an error

### Requirement: A clause names the values its test uses

A clause SHALL hold no placeholder such as `{name}`: an opening brace, a letter, then only letters, spaces,
apostrophes, and hyphens up to the closing brace. Its example values SHALL be the ones its test types and asserts.
`yarn gates:check` SHALL report a placeholder in `openspec/specs/`. Review SHALL hold the rule on the values.

#### Scenario: A placeholder in a clause

- **WHEN** a scenario has a clause that names a toast with the word "name" in braces in place of the RPC's name
- **THEN** reports the clause

#### Scenario: A JSON object in a clause

- **WHEN** a scenario has the clause `WHEN the route answers { "available": false }`
- **THEN** reports nothing for the clause

### Requirement: The coverage report lists tests, levels, missing clauses, and duplicates

The scenario check of `yarn gates:check` SHALL report, per scenario with a finding, each test that cites it (file and
title), the test's level, and the clauses the test is missing. For a scenario on the exclude list, a test with no clause
step SHALL take one line that names no clause. The check SHALL list every scenario that more than one test cites as a
candidate duplicate, and SHALL NOT fail on it.

#### Scenario: Two tests cite one scenario

- **WHEN** a Playwright test and a vitest test are both titled with one scenario's capability and name
- **THEN** lists the scenario among candidate duplicates, naming both tests
- **AND** exits without an error

#### Scenario: A test with no clause step for a scenario on the exclude list

- **WHEN** a Playwright test titled with a scenario on the exclude list holds no clause step
- **THEN** reports that test on one line
- **AND** names no clause of the scenario

### Requirement: Each capability has a generated tests.md

Each capability with a `spec.md` under `openspec/specs/` SHALL have a committed `tests.md` beside it, generated from
`openspec/specs/` only. It SHALL hold one row per clause per test: clause, test file, test title, and level. A clause
the test has no step for, a clause under a missing container included, SHALL read "missing" in place of the level. A
manual scenario SHALL have one row reading "manual", and an uncovered scenario one row reading "none". The generator
SHALL delete a `tests.md` whose folder has no `spec.md`.

#### Scenario: A tested scenario's rows

- **WHEN** the generator runs over a scenario with three clauses that one test checks
- **THEN** writes three rows for it to the capability's `tests.md`, each naming the test file, the test title, and the
  level

#### Scenario: A clause under a missing container in tests.md

- **GIVEN** a scenario whose clauses are `WHEN the page reloads`, a THEN, and an AND
- **WHEN** the generator runs over it and its one test, which holds the leaves of the THEN and the AND in a container
  titled `WHEN the page reloads twice`
- **THEN** writes three rows for the scenario, each reading "missing" in place of the level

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

The exclude list SHALL name the scenarios of `openspec/specs/` that are not up to standard, each as
`specs/scenario-has-test: <capability>: <scenario>`. A scenario is up to standard when a test cites it and the check
finds none of these:

- a missing clause;
- a clause step that matches no clause;
- an assertion clause that does not start with a verb;
- a placeholder in a clause.

`yarn gates:check` SHALL exit with an error on a scenario of `openspec/specs/` that is not up to standard, neither
listed nor `(manual)`. A listed scenario that is not up to standard SHALL be reported only. The scenario check SHALL
return no finding for a line that names a scenario up to standard, a `(manual)` scenario, or no scenario of
`openspec/specs/`.

The requirement "One exclude list holds the findings the code has" of the `quality-gates` capability holds the list's
file and every rule on its lines. A line with no finding is a stale line of that requirement.

#### Scenario: An uncovered scenario not on the exclude list

- **WHEN** a scenario of `openspec/specs/` has no test, no `(manual)` mark, and no line in the exclude list
- **THEN** exits with an error, naming the scenario

#### Scenario: A missing clause in a scenario not on the exclude list

- **GIVEN** a scenario not on the exclude list
- **WHEN** a test of the scenario has no step for one clause
- **THEN** exits with an error, naming the scenario and the clause

#### Scenario: A missing clause in a scenario on the exclude list

- **WHEN** a test of a scenario on the exclude list has a step for the WHEN clause and none for the THEN clause
- **THEN** names the THEN clause as missing and exits without an error

### Requirement: The exclude list only shrinks

With `--base <ref>`, the scenario check SHALL accept a line of the exclude list as new when `openspec/specs/` on the
base branch marks the line's scenario `(manual)`. The base branch SHALL be read at the merge base of `<ref>` and
`HEAD`, in this and every other comparison of the scenario check. The requirement "The exclude list only shrinks" of
the `quality-gates` capability holds every other rule of the comparison between the list and the base branch's list.

#### Scenario: A line added for a scenario manual on the base branch

- **GIVEN** a base branch whose exclude list lacks a line and whose `openspec/specs/` marks the line's scenario
  `(manual)`
- **WHEN** `yarn gates:check --base <ref>` runs over an exclude list that holds the line
- **THEN** passes the comparison

### Requirement: A manual scenario names its reason

A committed register, at `layout.manualRegister.path` of `quality.config.json`, SHALL name the reason of each
`(manual)` scenario a PR adds, one `<capability>: <scenario> <url> <reason>` per line, without the `(manual)` suffix.
The URL is the first field holding `://`, and SHALL match one of the `urlPatterns` beside that path. The rest of the
line is the reason. `#` starts a comment line. A renamed `(manual)` scenario needs a line. Specs SHALL hold no issue id
or Linear URL.

`yarn gates:check` SHALL exit with an error on a missing register, and on a line that names no `(manual)` scenario of
`openspec/specs/` or an active change, has no accepted URL, has no reason, or repeats a key. With `--base <ref>`, it
SHALL also exit with an error on a `(manual)` scenario that no register line names and that neither `openspec/specs/`
nor an active change marks `(manual)` on the base branch.

`yarn gates:check` SHALL print, per capability, the number of `(manual)` scenarios of `openspec/specs/` that no
register line names, and the total. The count SHALL NOT fail the run.

`.claude/skills/quality-spec-tests/scripts/manual-section.mjs <url>` SHALL print the `## Manual scenarios` section of
the pull request at `<url>`: one line naming the capabilities, then one bullet per register line whose URL is `<url>` or
continues it with `#`, `/`, or `?`, with the scenario's name and reason. It SHALL exit 1 when no line links `<url>`,
and on a linking line without a reason or a `<capability>: <scenario>` key, naming the line.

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

#### Scenario: A count of manual scenarios without a reason

- **GIVEN** a capability with three `(manual)` scenarios in `openspec/specs/`, one of them named in `manual.txt`
- **WHEN** `yarn gates:check` runs
- **THEN** prints the capability with the count 2
- **AND** exits without an error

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
SHALL NOT fail the run. A scenario of `openspec/specs/` that an active change modifies or removes SHALL be gated by
its text in `openspec/specs/` until the change is archived.

#### Scenario: A proposal adds a scenario

- **WHEN** an active change's delta adds a scenario and no test cites it
- **THEN** exits without an error

#### Scenario: A proposal removes a scenario whose test is gone

- **GIVEN** an active change whose delta removes a requirement of `openspec/specs/`
- **WHEN** `yarn gates:check` runs, and no test cites a scenario of the requirement that is not on the exclude list
- **THEN** exits with an error, naming the scenario

### Requirement: A skill writes the test of a listed scenario

The `quality-spec-tests` skill SHALL take a capability or one `<capability>: <scenario>` key from the exclude list,
write each scenario's test from the scenario's clauses, remove the scenario's line from the list, and run the test and
`yarn gates:check`. It SHALL take assertions from the THEN clauses, never from what the product code does. It SHALL
NOT edit product code or other tests. In the spec it SHALL change only the wording of the scenario's clauses, to meet
the clause rules without changing what the scenario asserts, and SHALL report each reworded clause. A test that fails
SHALL stay as written and be reported to the developer with its output.

The skill SHALL also take a `(manual)` scenario of `openspec/specs/` that no line of `manual.txt` names. It SHALL write
the scenario's test and remove the mark from its heading. When no automated test can check the scenario, it SHALL
write nothing and report the reason to the developer, who adds the register line.

#### Scenario: A listed scenario gets its test (manual)

- **WHEN** the developer runs `/quality-spec-tests <capability>: <scenario>` on a line of the exclude list
- **THEN** writes a test titled with the key, removes the line, and reports the test file and its result

#### Scenario: A key not on the list (manual)

- **WHEN** the developer runs `/quality-spec-tests` with a key that is neither on the exclude list nor `(manual)`
- **THEN** stops with "neither on the exclude list nor manual" and writes nothing

#### Scenario: A test that fails against the product (manual)

- **WHEN** the written test fails
- **THEN** reports the failing output to the developer and leaves the product code unchanged
