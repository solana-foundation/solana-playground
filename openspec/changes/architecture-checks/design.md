# Design

## Context

`client-v2/eslint-layers.js` checks each import against the layer direction and the slice entries; it has no view of
a slice as a whole (see proposal.md, Why). The scenario coverage gate already established the shape of a quality
check in this repository: code in a skill folder under `.claude/skills/quality-<name>/`, a committed exclude list that
only shrinks against the base branch, a yarn script that `yarn run check` and the `checks` job run, and Make targets
for developer flows. The weighted gates under `.agents/gates/` hold rules a reviewer applies; a gate's `test` names
what settles it.

## Goals / Non-Goals

**Goals:**

- One finding per line, stable across runs, so a sorted exclude list can name each one.
- The same slice boundaries as `eslint-layers.js`: a folder under `features/`, `entities/`, or `widgets/`.
- A run of seconds in CI.

**Non-Goals:**

- Metrics beyond the four the gates name; instability ratios and abstractness are not computed.
- Judging `app`, `shared`, or the legacy roots as slices. `shared` is judged only through the concept lines of its
  files.

## Decisions

### 1. Gates are portable rules; the check is this repository's test for them

The four gates under `.agents/gates/architecture/` name no path, tool, or symbol, as `.agents/gates/README.md`
requires, and their `test` fields describe a count a reviewer could make anywhere. The check is this repository's way
to make each count. Alternative considered: one gate per finding kind of the check. Rejected: `unused-export` and
`coupling` are two tests of one rule (`narrow-coupling`), and the concept lines in `src/shared/` are the test of
`shared-has-no-domain`, not a separate finding.

### 2. The TypeScript compiler API, with a resolver for local files only

`typescript` is a dependency of `client-v2`; the check loads it from there, since the skill folder has no
`node_modules`. Each file is parsed with `ts.createSourceFile` for its imports, re-exports, dynamic imports,
`require` calls, `import()` types, and string and template texts. Specifiers are resolved with `ts.resolveModuleName`
and the `@/` alias of `client-v2/tsconfig.json`; a package import resolves to nothing, so it never places a file in a
slice. Only the exports of each slice's `index.ts` go through a program and its type checker, which resolves
`export *` to names; that program's host resolves local files only and loads no lib, so it stays small.
Alternative considered: ESLint's import resolver, as the layer check uses. Rejected: it gives an import's target but
not the names behind an `export *`.

### 3. What counts as a use of an entry export

A named or default import counts for that name; `import * as`, a dynamic `import()`, `require`, `import x = require`,
and `export * from` of the entry count for every name. An `import("…").Name` type counts for `Name`. Test files never
count, so an export kept alive only by a test is reported. The slice's own files never count, since they import the
modules behind the entry.

### 4. Cohesion leaves the entry files out

`index.ts` and `server.mjs` re-export from every part of a slice, so with them in the graph every slice would be one
component. Edges are undirected: a file that imports another and the file it imports belong to one group.

### 5. Concepts are data

`concepts.json` maps a concept to its owner folder, its literals (whole string values), and its patterns (regular
expressions over any string or template text). The cluster concept lists `devnet`, `testnet`, `mainnet`, and
`localnet`, and the public RPC hosts. A file in the owner folder is never reported. A file under `src/shared/` gives
the same line as any other file; the `shared-has-no-domain` gate counts those lines. Alternative considered: a
concept list in the script. Rejected: adding a concept is a data change a reviewer reads without the code.

### 6. The coupling limit is 4

The limit is `COUPLING_LIMIT` in `scripts/architecture.mjs`. The first run (`--report`, at the commit that adds the
check) counted, for each of the 48 slices, the distinct other slices it imports:

| Other slices imported | Slices |
| --- | --- |
| 0 | 28 |
| 1 | 5 |
| 2 | 8 |
| 3 | 2 |
| 4 | 5 |

The 90th percentile, by nearest rank (the 44th of 48), is 4, and so is the maximum. A limit of 4 lists no slice
today and fails the first slice that reaches a fifth dependency. Alternative considered: 3, which lists the five
widgets at 4. Rejected: widgets compose features by design, and listing them would hold the list at five lines no
task plans to remove.

### 7. The exclude list and the shrink-only comparison are shared

`parseExcluded`, `duplicateLines`, `addedLines`, and `readExcludedAt` move to
`.claude/skills/quality-shared/scripts/exclude-list.mjs`. `addedLines` takes the set of keys a caller allows; the
scenario coverage gate passes the scenarios `(manual)` on the base branch, and the architecture check passes none.
The shared folder has no `SKILL.md`: it is a module, not a tool a person starts.

### 8. New legacy UI is checked against the merge base, never listed

`git diff --name-only --diff-filter=A <base>...HEAD` names the files a branch adds. A `.tsx` file there, under a
top-level folder of `client-v2/src` outside the five layers and not a test, fails the run. Such a file cannot be
listed: the finding exists only with `--base`, and a line naming it would be stale on every other run. The `checks`
job checks out two commits (`fetch-depth: 2`), so the pull request's merge commit and its base parent are present and
`git diff` finds the merge base with the fetched base branch.

## Risks / Trade-offs

- [An unused-export line for a type only a legacy `.d.ts` or a JavaScript file uses] → both are production files and
  count as callers; a file outside `client-v2/src` and `client-v2/api`, such as `e2e/`, does not, and its use is
  reported as unused.
- [A literal that is a cluster name in one place and an unrelated word in another] → the concept list holds only
  values specific to the domain; a false positive is listed or fixed like any other line.
- [The exclude list starts long, mostly `unused-export` lines] → each line is a small fix; the list shrinks as slices
  are touched.
- [A top-level file of `client-v2/src` is outside every legacy root] → a new `src/<name>.tsx` passes the legacy rule;
  the folder rule matches how the roots are defined in `client-v2/CLAUDE.md`.
