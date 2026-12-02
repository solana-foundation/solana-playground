---
name: quality-architecture
description: >
  Runs the architecture check over the slices of `client-v2/src` (cohesion, coupling, unused entry exports, domain
  values outside their owner, new `.tsx` files under a legacy root) against its shrink-only exclude list, and explains
  each finding and its fix. Use for /quality-architecture, a red "Architecture" step in CI, "why does arch:check
  fail", "which slices are coupled", and shrinking the exclude list.
argument-hint: "[--base <ref> | --report]"
---

# quality-architecture

The check reads the production files of `client-v2/src` and `client-v2/api` with the TypeScript compiler API and
judges the slices under `features/`, `entities/`, and `widgets/`. It settles the tests of the gates under
`.agents/gates/architecture/`. The rules are the `architecture-checks` spec
([spec](../../../openspec/specs/architecture-checks/spec.md)).

`<root>` is `git rev-parse --show-toplevel`. Run commands from `<root>` with absolute paths, never `cd`.

## Run

```sh
make quality-architecture                        # what `yarn run check` and CI's push runs run
make quality-architecture ARGS="--base <ref>"    # what CI's pull request runs run, against the fetched base
make quality-architecture-report                 # Ca and Ce per slice; gates nothing
```

## Read a finding

| Finding | Means | Fix |
| --- | --- | --- |
| `cohesion: <layer>/<slice>` | Without `index.ts` and `server.mjs`, the slice's files form groups that never import each other | Split the slice where the groups part, or move the stray group to the slice that uses it |
| `coupling: <layer>/<slice>` | The slice imports more other slices than `COUPLING_LIMIT` in `scripts/architecture.mjs` | Move the composition up a layer, or merge the slices that always change together |
| `unused-export: <layer>/<slice>#<name>` | No production file outside the slice imports `<name>` from its `index.ts`; an import in a test file or an in-source test block does not count | Drop the export from `index.ts`; keep the symbol if the slice's own files use it |
| `concept: <name> <path>` | The file holds a value of a concept in [`concepts.json`](concepts.json) outside the concept's owner | Call the owner's predicate or constant instead of the literal; under `src/shared/`, pass the value in from the caller |
| A path under "New .tsx files under a legacy root" | A `.tsx` file added or moved in since the base under a folder of `client-v2/src` outside the five layers | Put the component in a slice; the exclude list cannot name it |

The other groups of the report concern the list itself: a line the base branch's list lacks, a line that names no
current finding, and a line written twice. Each fails the run; remove the line, or fix the finding a new line hid.

## The exclude list

[`excluded.txt`](excluded.txt) names the findings the code has, one per line; `#` starts a comment line. On a pull
request, a line the base branch's list lacks fails the run, so the list only shrinks: a new finding is fixed in the PR
that adds it. After fixing a listed finding, remove its line, or run `make quality-architecture-update`, which rewrites
the list from the current findings. Run the rewrite only on a branch that fixed findings; a line it adds fails the
base comparison on the pull request.

A domain concept goes into `concepts.json` with its owner folder, its literals, and its patterns. Its findings are
new lines the base branch's list lacks, so the base comparison fails on each one: the PR that adds a concept also
moves every value it finds into the owner.
