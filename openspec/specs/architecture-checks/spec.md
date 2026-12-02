# architecture-checks Specification

## Purpose
**Area:** the architecture check over the slices of `client-v2/src`, which `yarn run check` and the `checks` job of
`client-v2` run (CI).

Reports the import-graph findings the layer lint cannot see, one line per finding, and holds the findings the code has
today in an exclude list that only shrinks.

## Requirements

### Requirement: A slice's files form one connected group

`yarn arch:check` SHALL report `cohesion: <layer>/<slice>` for a slice under `features/`, `entities/`, or `widgets/`
whose production files, with the entry files `index.ts` and `server.mjs` left out, form more than one weakly connected
component of the graph of imports between them. Test files (`*.test.*`, `*.spec.*`, `__tests__/`, `__fixtures__/`)
and the `if (import.meta.vitest)` block of a production file SHALL NOT count, in this and every other finding.

#### Scenario: A slice whose files import each other

- **GIVEN** a slice whose `ui/` file imports its `model/` file
- **WHEN** `yarn arch:check` runs
- **THEN** reports no `cohesion` line for the slice

#### Scenario: Two groups joined only through the entry

- **GIVEN** a slice whose `index.ts` re-exports two files that never import each other
- **WHEN** `yarn arch:check` runs
- **THEN** reports `cohesion: <layer>/<slice>`

### Requirement: A slice imports few other slices

`yarn arch:check` SHALL report `coupling: <layer>/<slice>` for a slice whose production files import more distinct
other slices than the coupling limit, `COUPLING_LIMIT` in `.claude/skills/quality-architecture/scripts/architecture.mjs`.
`yarn arch:check --report` SHALL print one row per slice with Ca, the other modules that import it, and Ce, the other
slices it imports, and SHALL fail nothing.

#### Scenario: A slice at the limit

- **WHEN** a slice imports exactly as many other slices as the limit
- **THEN** reports no `coupling` line for the slice

#### Scenario: A slice over the limit

- **WHEN** a slice imports one slice more than the limit
- **THEN** reports `coupling: <layer>/<slice>`

#### Scenario: The coupling report

- **WHEN** `yarn arch:check --report` runs over a slice that imports two other slices and that one other module
  imports
- **THEN** prints the slice's row with Ca 1 and Ce 2, and exits 0

### Requirement: An entry exports only what callers import

`yarn arch:check` SHALL report `unused-export: <layer>/<slice>#<name>` for each export of a slice's `index.ts`,
`export *` resolved to its names, that no production file outside the slice imports. A namespace import, a dynamic
import, or an `export *` of the entry SHALL count as importing every export. An import inside the
`if (import.meta.vitest)` block of a production file SHALL NOT count, because the production build drops that block.

#### Scenario: An export only a test imports

- **GIVEN** a slice's `index.ts` that re-exports `used` and `unused` with `export *`
- **AND** a production file outside the slice that imports `used` through the `@/` alias
- **AND** a test file outside the slice that imports `unused`
- **WHEN** `yarn arch:check` runs
- **THEN** reports `unused-export: <layer>/<slice>#unused` and no line for `used`

#### Scenario: An entry imported as a namespace

- **WHEN** a production file outside the slice imports the slice's `index.ts` with `import * as`
- **THEN** reports no `unused-export` line for the slice

#### Scenario: An export only an in-source test block imports

- **GIVEN** a slice's `index.ts` that exports `inSource`
- **WHEN** a production file outside the slice imports the entry only inside its `if (import.meta.vitest)` block
- **THEN** reports `unused-export: <layer>/<slice>#inSource`

### Requirement: A domain value stays in its owner

`yarn arch:check` SHALL report `concept: <concept> <path>` for each production file outside a concept's owner folder
that holds a string literal equal to one of the concept's literals, or a string or template text matching one of its
patterns, as `concepts.json` beside the check names them. A file under `src/shared/` SHALL produce the same line. A
string inside the `if (import.meta.vitest)` block of a production file SHALL NOT count; a string in the block's `else`
branch SHALL, because production runs that branch.

#### Scenario: A cluster name outside its owner

- **WHEN** a file outside the cluster concept's owner compares a value with the string `"devnet"`
- **THEN** reports `concept: cluster <path>` for the file

#### Scenario: A cluster name inside its owner

- **WHEN** a file inside the cluster concept's owner holds the string `"devnet"`
- **THEN** reports no `concept` line for the file

#### Scenario: A public RPC host in a template

- **WHEN** a file outside the owner builds a URL with a template whose text holds `api.devnet.solana.com`
- **THEN** reports `concept: cluster <path>` for the file

#### Scenario: A cluster name only in an in-source test block

- **WHEN** a file outside the owner holds the string `"devnet"` only inside its `if (import.meta.vitest)` block
- **THEN** reports no `concept` line for the file

#### Scenario: A cluster name in the else branch of an in-source test block

- **WHEN** a file outside the owner holds the string `"devnet"` in the `else` branch of its `if (import.meta.vitest)`
  block
- **THEN** reports `concept: cluster <path>` for the file

### Requirement: The exclude list names every finding the code has

`yarn arch:check` SHALL exit with an error on a finding that `.claude/skills/quality-architecture/excluded.txt` does
not name, on a line that names no current finding, and on a line that appears more than once. Blank lines and lines
starting with `#` SHALL be ignored. `--update-excluded` SHALL rewrite the list from the current findings, sorted,
under a header comment.

#### Scenario: A finding the list names

- **WHEN** every finding has its line in the list
- **THEN** exits 0

#### Scenario: A finding the list lacks

- **WHEN** a finding has no line in the list
- **THEN** exits with an error naming the finding

#### Scenario: A stale line

- **WHEN** a line names a finding the code no longer has
- **THEN** exits with an error naming the line

#### Scenario: A duplicate line

- **WHEN** a line appears twice in the list
- **THEN** exits with an error naming the line

#### Scenario: Rewriting the list

- **WHEN** `yarn arch:check --update-excluded` runs over code whose findings the analysis yields out of order
- **THEN** writes every finding to the list, sorted, under a header comment

### Requirement: The exclude list only shrinks

With `--base <ref>`, `yarn arch:check` SHALL exit with an error on a line of the list that the list at `<ref>` lacks.
A `<ref>` without the list SHALL skip the comparison. The pull-request run of the `checks` job SHALL pass the fetched
base branch as `<ref>`.

#### Scenario: A line the base list lacks

- **GIVEN** a base branch whose list lacks a line the head's list has
- **WHEN** `yarn arch:check --base <base>` runs
- **THEN** exits with an error naming the line

#### Scenario: A base without the list

- **GIVEN** a base branch that has no exclude list
- **WHEN** `yarn arch:check --base <base>` runs over listed findings
- **THEN** exits 0

### Requirement: No new UI file under a legacy root

With `--base <ref>`, `yarn arch:check` SHALL exit with an error on each `.tsx` file added since the merge base of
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
