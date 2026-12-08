# Spec Delta

## MODIFIED Requirements

### Requirement: A slice's files form one connected group

The import-graph check of `yarn gates:check` SHALL report `cohesion: <layer>/<slice>` under the gate
`architecture/cohesive-module` for a slice under `features/`, `entities/`, or `widgets/` whose production files, with
the entry files `index.ts` and `server.mjs` left out, form more than one weakly connected component of the graph of
imports between them. Test files (`*.test.*`, `*.spec.*`, `__tests__/`, `__fixtures__/`) and the
`if (import.meta.vitest)` block of a production file SHALL NOT count, in this and every other finding. The layered
root, the layers, the slice layers, the entry files, and the test-file names SHALL be the ones of the file
`layout.importGraph.layers` of `quality.config.json` names, `client-v2/layers.json`, which the ESLint configuration
reads too.

#### Scenario: A slice whose files import each other

- **GIVEN** a slice whose `ui/` file imports its `model/` file
- **WHEN** `yarn gates:check` runs
- **THEN** reports no `cohesion` line for the slice

#### Scenario: Two groups joined only through the entry

- **GIVEN** a slice whose `index.ts` re-exports two files that never import each other
- **WHEN** `yarn gates:check` runs
- **THEN** reports `cohesion: <layer>/<slice>`

### Requirement: A slice imports few other slices

The import-graph check of `yarn gates:check` SHALL report `coupling: <layer>/<slice>, <n> over the limit` under the
gate `architecture/narrow-coupling` for a slice whose production files import `<n>` more distinct other slices than
the coupling limit, `limits.coupling` in `quality.config.json`, with the slice's count and the limit in the finding's
place. With `--base <ref>`, the check SHALL accept as new a slice's line whose `<n>` is below the `<n>` of the
slice's line on the list at the merge base. The check's module, `.claude/skills/quality-gates/checks/import-graph.mjs`, run with `--report`, SHALL print one row per
slice with Ca, the other modules that import it, and Ce, the other slices it imports. That run SHALL fail nothing.

#### Scenario: A slice at the limit

- **WHEN** a slice imports exactly as many other slices as the limit
- **THEN** reports no `coupling` line for the slice

#### Scenario: A slice over the limit

- **WHEN** a slice imports one slice more than the limit
- **THEN** reports `coupling: <layer>/<slice>, 1 over the limit`

#### Scenario: A listed slice that gains an import

- **GIVEN** a base branch whose exclude list holds the coupling line of a slice over the limit
- **WHEN** `yarn gates:check --base <ref>` runs over the slice importing one slice more, its line rewritten
- **THEN** exits with an error, naming the slice's new line

#### Scenario: A listed slice that drops an import

- **GIVEN** a base branch whose exclude list holds the coupling line of a slice over the limit
- **WHEN** `yarn gates:check --base <ref>` runs over the slice importing one slice fewer, still over the limit, its
  line rewritten
- **THEN** passes the comparison

#### Scenario: The coupling report

- **WHEN** the import-graph check runs with `--report` over a slice that imports two other slices and that one other
  module imports
- **THEN** prints the slice's row with Ca 1 and Ce 2, and exits 0

### Requirement: An entry exports only what callers import

The import-graph check of `yarn gates:check` SHALL report `unused-export: <layer>/<slice>#<name>` under the gate
`architecture/narrow-exports` for each export of a slice's `index.ts`, `export *` resolved to its names, that no
production file outside the slice imports. A namespace import, a dynamic import, or an `export *` of the entry SHALL
count as importing every export. The `--report` run SHALL name each slice such an import exempts. An import inside
the `if (import.meta.vitest)` block of a production file SHALL NOT count. An import in the block's `else` branch SHALL
count.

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

### Requirement: No new UI file under a legacy root

With `--base <ref>`, the import-graph check of `yarn gates:check` SHALL report, under the gate
`architecture/ui-in-current-structure`, each `.tsx` file added since the merge base of `<ref>` and `HEAD` under a
top-level folder of `client-v2/src` other than `app`, `widgets`, `features`, `entities`, and `shared`, a file moved
there from elsewhere included. A file added in the working tree and not yet committed SHALL count. Test files SHALL
NOT count. The finding SHALL have no key, so the exclude list cannot name it.

#### Scenario: A new component under a legacy root

- **WHEN** a commit since the base adds `client-v2/src/components/<name>.tsx`
- **THEN** exits with an error naming the file

#### Scenario: An uncommitted component under a legacy root

- **WHEN** the working tree adds `client-v2/src/components/<name>.tsx` that no commit holds
- **THEN** exits with an error naming the file

#### Scenario: A new test file under a legacy root

- **WHEN** a commit since the base adds `client-v2/src/components/<name>.test.tsx`
- **THEN** reports no line for the file

#### Scenario: A component moved under a legacy root

- **WHEN** a commit since the base moves a slice's `.tsx` file to `client-v2/src/components/<name>.tsx` with `git mv`
- **THEN** exits with an error naming the file

## REMOVED Requirements

### Requirement: The exclude list names every finding the code has

**Reason**: The engine of `quality-gates` holds one exclude list for every check, with the stale, duplicate, and
rewrite rules ("One exclude list holds the findings the code has"), and prints each gate's fix from its gate file.

**Migration**: Lines move to `.claude/skills/quality-gates/excluded.txt` as `<gate id>: <key>`; run
`yarn gates:check --update-excluded` in place of `yarn arch:check --update-excluded`.

### Requirement: The exclude list only shrinks

**Reason**: The engine of `quality-gates` compares the one list with the base branch's ("The exclude list only
shrinks" of `quality-gates`).

**Migration**: CI and `yarn run check` run `yarn gates:check`, with `--base` on a pull request.
