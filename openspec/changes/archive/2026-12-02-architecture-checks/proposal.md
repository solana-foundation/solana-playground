# Proposal

## Why

The layer check in `client-v2/eslint-layers.js` judges each import on its own: the direction between layers and the
entry a slice is reached through. It does not see what the whole import graph shows: a slice whose files fall into
unrelated groups, a slice that depends on many others, an entry that exports what no caller uses, a domain value such
as a cluster name copied into many files, and new UI added to the legacy roots. Review finds these by hand, if at
all, and nothing stops the count from growing.

## What Changes

- Four architecture gates under `.agents/gates/architecture/`, in the format of `.agents/gates/README.md`:
  `one-owner-per-concept` (0.8), `shared-has-no-domain` (0.6), `cohesive-module` (0.6), and `narrow-coupling` (0.6).
  Each names its rule and a test a reviewer can run; `.agents/gates/INDEX.md` is regenerated from them.
- An architecture check, `.claude/skills/quality-architecture/scripts/architecture.mjs`, reads the import graph of
  the production files of `client-v2/src` and `client-v2/api` with the TypeScript compiler API and reports four kinds
  of finding for the slices under `features/`, `entities/`, and `widgets/`: a slice whose internal import graph has
  more than one component, a slice that imports more than a set number of other slices, an export of a slice's
  `index.ts` that no file outside the slice imports, and, against a base branch, a `.tsx` file added under a legacy
  root. Each finding the list lacks prints under a heading that names its fix.
- A committed exclude list, `.claude/skills/quality-architecture/excluded.txt`, names the findings the code has
  today. The check fails on a finding the list does not name, on a stale or duplicate line, and, on a pull request,
  on a line the base branch's list lacks, so the list only shrinks. A new legacy `.tsx` file is never listable.
- A cluster name outside `entities/cluster` is a single-file rule, so ESLint holds it, not the graph check:
  `layers/owned-literal` in `client-v2/eslint-plugin-layers/`, configured in `client-v2/eslint-layers.js` with the
  files that spelled one before the rule as a shrink-only baseline. The public RPC hosts were already ESLint errors
  through `CLUSTER_URL_SELECTORS` in `client-v2/eslint.config.mjs`.
- The parsing of an exclude list and the shrink-only comparison move from the scenario coverage gate to
  `.claude/skills/quality-shared/scripts/exclude-list.mjs`, which both checks import.
- Wiring: the `arch:check` script of `client-v2/package.json`, run by `yarn run check` after `spec:coverage`; an
  "Architecture" step in the `checks` job of `.github/workflows/reusable-client-v2.yml`; three targets in
  `Makefile.quality`; and a `quality-architecture` skill that says how to run the check and keep the list.
- Telemetry: no slice under `features/` or `widgets/` changes; the change adds, renames, and removes no telemetry
  event, and touches no funnel step's code.

User-visible consequence: none in the product. A contributor's pull request fails when it adds a slice that imports
too many others, a cluster name outside `entities/cluster`, an unused entry export, a slice of unrelated parts, or a
`.tsx` file under a legacy root, and names the finding and its fix.

## Capabilities

### New Capabilities

- `architecture-checks`: the findings the architecture check reports, the exclude list and its shrink-only rule,
  and the base-branch rule for new legacy UI files.
- `client-v2-layers`: its first requirement in `openspec/specs/`, "A domain value stays in its owner", the ESLint rule
  for cluster names; the requirements the `ui-migration` delta adds join it when that change is archived.

### Modified Capabilities

None. `scenario-tests` keeps its requirements: the shared exclude-list module changes where the comparison lives,
not what it does.

## Impact

- Code: `.agents/gates/architecture/*.md`, `.agents/gates/INDEX.md`, `.claude/skills/quality-architecture/`,
  `.claude/skills/quality-shared/scripts/`, `.claude/skills/quality-spec-coverage/scripts/` (imports the shared
  module), `Makefile.quality`, `client-v2/package.json`, `.github/workflows/reusable-client-v2.yml`,
  `client-v2/eslint-layers.js`, `client-v2/eslint-plugin-layers/`, and `client-v2/CLAUDE.md`.
- CI: the `checks` job gains one step; the TypeScript program it builds covers local files only, so the step adds
  seconds, not minutes.
- Out of scope: fixing any finding the exclude list names; a gate on the legacy roots beyond new `.tsx` files; the
  `app` and `shared` layers as slices; concepts other than the cluster; any change to product code under
  `client-v2/src`.
