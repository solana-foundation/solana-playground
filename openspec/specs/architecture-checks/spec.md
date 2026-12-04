# architecture-checks Specification

## Purpose
**Area:** the import-graph check of `yarn gates:check` over the slices of `client-v2/src`, which `yarn run check` and
the `checks` job of `client-v2` run (CI).

Reports the import-graph findings the layer lint cannot see, one line per finding, and holds the findings the code has
today in an exclude list that only shrinks.

## Requirements

### Requirement: A slice's files form one connected group

The import-graph check of `yarn gates:check` SHALL report `cohesion: <layer>/<slice>` for a slice under `features/`,
`entities/`, or `widgets/` whose production files, with the entry files `index.ts` and `server.mjs` left out, form
more than one weakly connected component of the graph of imports between them. Test files (`*.test.*`, `*.spec.*`, `__tests__/`, `__fixtures__/`)
and the `if (import.meta.vitest)` block of a production file SHALL NOT count, in this and every other finding.

#### Scenario: A slice whose files import each other

- **GIVEN** a slice whose `ui/` file imports its `model/` file
- **WHEN** `yarn gates:check` runs
- **THEN** reports no `cohesion` line for the slice

#### Scenario: Two groups joined only through the entry

- **GIVEN** a slice whose `index.ts` re-exports two files that never import each other
- **WHEN** `yarn gates:check` runs
- **THEN** reports `cohesion: <layer>/<slice>`

### Requirement: A slice imports few other slices

The import-graph check of `yarn gates:check` SHALL report `coupling: <layer>/<slice>, <n> over the limit` for a slice whose production
files import more distinct other slices than the coupling limit, `limits.coupling` in `quality.config.json`. The
check's module, `.claude/skills/quality-gates/checks/import-graph.mjs`, run with `--report`, SHALL print one row per
slice with Ca, the other modules that import it, and Ce, the other slices it imports, and SHALL fail nothing.

#### Scenario: A slice at the limit

- **WHEN** a slice imports exactly as many other slices as the limit
- **THEN** reports no `coupling` line for the slice

#### Scenario: A slice over the limit

- **WHEN** a slice imports one slice more than the limit
- **THEN** reports `coupling: <layer>/<slice>, 1 over the limit`

#### Scenario: The coupling report

- **WHEN** the import-graph check runs with `--report` over a slice that imports two other slices and that one other
  module imports
- **THEN** prints the slice's row with Ca 1 and Ce 2, and exits 0

### Requirement: An entry exports only what callers import

The import-graph check of `yarn gates:check` SHALL report `unused-export: <layer>/<slice>#<name>` for each export of
a slice's `index.ts`, `export *` resolved to its names, that no production file outside the slice imports. A namespace import, a dynamic
import, or an `export *` of the entry SHALL count as importing every export. An import inside the
`if (import.meta.vitest)` block of a production file SHALL NOT count, because the production build drops that block;
an import in the block's `else` branch SHALL, because production runs that branch.

#### Scenario: An export only a test imports

- **GIVEN** a slice's `index.ts` that re-exports `used` and `unused` with `export *`
- **AND** a production file outside the slice that imports `used` through the `@/` alias
- **AND** a test file outside the slice that imports `unused`
- **WHEN** `yarn gates:check` runs
- **THEN** reports `unused-export: <layer>/<slice>#unused` and no line for `used`

#### Scenario: An entry imported as a namespace

- **WHEN** a production file outside the slice imports the slice's `index.ts` with `import * as`
- **THEN** reports no `unused-export` line for the slice

#### Scenario: An export only an in-source test block imports

- **GIVEN** a slice's `index.ts` that exports `inSource`
- **WHEN** a production file outside the slice imports the entry only inside its `if (import.meta.vitest)` block
- **THEN** reports `unused-export: <layer>/<slice>#inSource`

#### Scenario: An export the else branch of an in-source test block imports

- **GIVEN** a slice's `index.ts` that exports `inElse`
- **WHEN** a production file outside the slice imports the entry only in the `else` branch of its
  `if (import.meta.vitest)` block
- **THEN** reports no `unused-export` line for the slice

### Requirement: The exclude list names every finding the code has

`yarn gates:check` SHALL exit with an error on a finding that `.claude/skills/quality-gates/excluded.txt` does not
name, on a line that names no current finding, and on a line that appears more than once. Blank lines and lines
starting with `#` SHALL be ignored. `--update-excluded` SHALL rewrite the list from the current findings, sorted,
under a header comment. The report SHALL print the findings the list lacks under one heading per gate, and each
heading SHALL name the fix of its gate file.

#### Scenario: A finding the list names

- **WHEN** every finding has its line in the list
- **THEN** exits 0

#### Scenario: A finding the list lacks

- **WHEN** a finding has no line in the list
- **THEN** exits with an error naming the finding

#### Scenario: The fix of each finding kind

- **WHEN** the code has a cohesion, a coupling, and an unused-export finding that the list lacks
- **THEN** prints each finding under a heading that names its fix

#### Scenario: A stale line

- **WHEN** a line names a finding the code no longer has
- **THEN** exits with an error naming the line

#### Scenario: A duplicate line

- **WHEN** a line appears twice in the list
- **THEN** exits with an error naming the line

#### Scenario: Rewriting the list

- **WHEN** `yarn gates:check --update-excluded` runs over code whose findings the analysis yields out of order
- **THEN** writes every finding to the list, sorted, under a header comment

### Requirement: The exclude list only shrinks

With `--base <ref>`, `yarn gates:check` SHALL compare the list with its copy at the merge base of `<ref>` and `HEAD`,
as the `quality-gates` requirement "The exclude list only shrinks" states. The pull-request run of the `checks` job
SHALL pass the fetched base branch as `<ref>`.

#### Scenario: A line the base list lacks

- **GIVEN** a merge base whose list lacks a line the head's list has
- **WHEN** `yarn gates:check --base <base>` runs
- **THEN** exits with an error naming the line

#### Scenario: A base without the list

- **GIVEN** a base branch that has no exclude list
- **WHEN** `yarn gates:check --base <base>` runs over listed findings
- **THEN** exits 0

### Requirement: No new UI file under a legacy root

With `--base <ref>`, `yarn gates:check` SHALL exit with an error on each `.tsx` file added since the merge base of
`<ref>` and `HEAD` under a top-level folder of `client-v2/src` other than `app`, `widgets`, `features`, `entities`,
and `shared`, a file moved there from elsewhere included. Test files SHALL NOT count. The exclude list SHALL NOT be
able to name such a file.

#### Scenario: A new component under a legacy root

- **WHEN** a commit since the base adds `client-v2/src/components/<name>.tsx`
- **THEN** exits with an error naming the file

#### Scenario: A new test file under a legacy root

- **WHEN** a commit since the base adds `client-v2/src/components/<name>.test.tsx`
- **THEN** reports no line for the file

#### Scenario: A component moved under a legacy root

- **WHEN** a commit since the base moves a slice's `.tsx` file to `client-v2/src/components/<name>.tsx` with `git mv`
- **THEN** exits with an error naming the file
