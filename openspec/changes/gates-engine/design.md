# Design

## Context

See proposal.md, "Why". Today two scripts settle gates deterministically, each with its own command, list, report,
CI step, and skill:

- `.claude/skills/quality-architecture/scripts/architecture.mjs` (`yarn arch:check`): cohesion, coupling, unused
  entry export, and, with `--base`, a new `.tsx` file under a legacy root. Its exclude list keys are
  `<kind>: <slice>`; the legacy-root files are never listable.
- `.claude/skills/quality-spec-coverage/scripts/spec-coverage.mjs` (`yarn spec:coverage`): a scenario with no test,
  the manual register (`manual.txt`), and, with `--base`, new `(manual)` marks. Its list keys are
  `<capability>: <scenario>`, and its base comparison allows a line whose scenario is `(manual)` on the base branch.
- `.claude/skills/quality-shared/scripts/exclude-list.mjs` already holds the parsing, duplicate, and base comparison
  both use.

Two gates are settled by ESLint (`architecture/one-owner-per-concept` through `layers/owned-literal`; part of
`architecture/shared-has-no-domain`). The rest are judgement. Nothing records which.

## Goals / Non-Goals

**Goals:**

- One command and one CI step run every deterministic gate test.
- Adding a gate of any kind costs a gate file and a map entry; a scripted gate adds one check module.
- A finding's message carries what is wrong, why, and the fix, so no skill or doc restates a gate's rules.

**Non-Goals:**

- Running ESLint inside the engine: `yarn lint` already runs, and a second run doubles the slowest step.
- Changing how `gates-review` judges changed lines.

## Decisions

### 1. The map lives in the skill, keyed by gate id

`.claude/skills/quality-gates/settled-by.json` maps every gate id to exactly one of `{ "check": "<name>" }`,
`{ "eslint": "<rule id>" }`, or `{ "judgement": true }`. Gates name no repository command
(`.agents/gates/README.md`), so the link cannot sit in the gate file. Alternative rejected: a `settled-by:` field in
the gate frontmatter, which makes the gates folder name this repository's tools.

A gate one ESLint rule covers only in part (`shared-has-no-domain`) is mapped to `judgement` with the rule in a
`"partly": "<rule id>"` field, printed as such: a gate is mapped to a tool only when the tool settles all of it.

### 2. A check is a module with one function

`checks/<name>.mjs` exports `run({ root, base })`, returning findings
`{ gate, key, where, message }`, and an optional `allowAdded({ root, base })` returning keys the base comparison
accepts as new (the scenario check's "`(manual)` on the base branch" rule). A finding whose `key` is `undefined` is
never listable (a new UI file under a legacy root, a register error): it fails whatever the list says. The engine owns
the list, the base comparison, the stale and duplicate lines, the update, and the output; a check owns only its
analysis. Alternative rejected: one process per check with its own CLI, which keeps the duplicated list handling.

`message` is written once per finding kind in the check, so the rule that explains a failure sits next to the code
that finds it.

### 3. One exclude list, `<gate id>: <key>`

`.claude/skills/quality-gates/excluded.txt` holds every listed finding. The gate id contains no `: `, so the first
`: ` splits a line. A line whose gate id is not mapped to a check is stale. Alternative rejected: one list per check,
which forces every new check to repeat the base comparison wiring.

A line for a gate the base branch does not compare is an allowed addition: the pull request that adds a scripted gate
lists the violations the code already has, and the base comparison would otherwise fail it. From the next pull request
on, the gate's lines only shrink. The base branch compares a gate when its map names the gate, or, until task 4.1,
when it holds that gate's old list (Migration Plan).

### 4. Gate files for the two checks

- `specs/scenario-has-test` (weight 0.8, test: a scenario count): a spec scenario is checked by a test titled with it,
  or is marked as checked by hand with a linked reason. `specs/testable-scenario` stays judgement.
- `specs/test-names-one-scenario` (weight 0.8, test: a count of shared keys and of titles that name no scenario):
  Cucumber fails an ambiguous step and jest-cucumber fails a test that names no scenario. Without the gate, one test
  covers two scenarios, and a test of a renamed scenario passes unnoticed.
- `architecture/shared-has-no-domain` is mapped to judgement with `"partly": "layers/owned-literal"`: the rule covers
  the cluster names, not every domain value in the lowest layer.
- `architecture/ui-in-current-structure` (weight 0.6, test: a count of new UI files): new UI goes into the current
  module structure, never into a folder being retired. The legacy-root finding has no gate today.

### 5. Weight decides whether a finding fails

An unlisted finding of a gate of weight 0.6 or more fails the run; one of a lighter gate prints as a warning and never
fails. This follows the scale of `.agents/gates/README.md`, where breaking a 0.2 gate is "acceptable, noted" and 0.6 is
"important". The list's own errors (stale, duplicate, a line the base lacks) and the map errors fail at any weight,
because they concern the list and the map, not the code. A light gate's findings may still be listed, so a later raise
of its weight does not fail every open pull request at once.

### 6. An ESLint entry is verified against the lint configuration

For each `{ "eslint": "<rule id>" }` entry, the engine asks ESLint for the configuration of the files `yarn lint`
lints and fails the run when no file has the rule at `warn` or `error`. A renamed or removed rule would otherwise leave
the gate mapped to nothing while the run stays green. The engine reads the configuration only; it lints nothing.
Alternative rejected: one sample file per linted folder, which misses a rule scoped to a subfolder such as
`src/entities/cluster`.

### 7. Spec ownership

`quality-gates` owns the engine requirements. `architecture-checks` keeps the analysis requirements (what counts as a
finding) and loses its command, list, and headings to `quality-gates`. `scenario-tests` keeps its requirements while
its change is active; the task that moves the scenario check edits that delta. Alternative rejected: folding both into
`quality-gates`, which turns one capability into a catch-all for every rule any check enforces.

### 8. Output

One block per gate id, sorted by weight then id: `<gate id> (weight <w>) settled by <check | yarn lint (<rule>) |
gates-review>`, then each unlisted finding's `where` and `message`, then the list's own errors. The last line counts
findings per gate and lines on the list.

### 9. What Cucumber binds and what it leaves to review

Cucumber binds each step text to one piece of code when the suite runs, and it fails a step with no binding or with
two. It never checks that a `Then` step asserts what its text says: a step passes when its code throws nothing.
Tasks 3.3, 5.1, and 5.2 take the parts of that model a script can check, and leave the rest to `spec-tests-review`.

- The scenario check reads test titles from the source, so a test that never runs still covers its scenario: a
  conditional skip that holds in every CI job, a file outside the runner's globs, or a title inside a comment. Task
  5.1 counts a scenario only when the run selected its test and the test passed. A test that a run of the affected
  tests did not select falls back to the title check, because nothing it depends on changed.
- A step that asserts nothing passes in every runner, and a step can assert a value other than the one its clause
  states. Task 5.2 fails both without an agent, so `spec-tests-review` judges only whether the assertion checks the
  outcome its clause names.
- Alternative rejected: running Cucumber on the specs. Its Markdown parser reads `- Given` list items, not the
  `- **WHEN**` clauses of the specs, and its single registry of step definitions lets one definition serve many
  scenarios, whose meaning drifts when one of them changes.

### 10. One parser reads a gate file

`yarn gates:check` takes each gate's weight from the parser of the gates linter (`splitGate` in `lint-gates.mjs`). A
second parser that read only `"` quotes turned `'0.8'` into `NaN`. The gate then never failed while the linter
accepted the file.

### 11. `gates-review` skips what the index settles

`gates-review` skips a gate whose index line says `settled by` and not `left to gates-review`, and judges every other
gate. `/quality-gates` hands it the merge base's `INDEX.md`, which can predate both phrases. Alternative rejected:
judging only a gate marked `left to gates-review`, which judges no gate on such an index.

## Risks / Trade-offs

- [The pull request's base, foundation `master`, has the scenario list
  (`.claude/skills/quality-spec-coverage/excluded.txt`) but no map, no shared list, and no architecture list, so a
  comparison that reads only the shared list skips, and one that allows every gate the base map lacks allows every
  line] → Until task 4.1, the engine also reads the base branch's scenario list, translates each line to
  `specs/scenario-has-test: <key>`, and counts that gate as compared on the base branch. The scenario lines therefore
  keep shrinking through this pull request, with the check's "`(manual)` on the base branch" rule still applied. The
  import-graph gates have no list on the base branch, so their lines enter as allowed additions, as they would for
  any new scripted gate.
- [A finding key changes format between the old lists and the new one, so every line looks new] → The translation in
  the compatibility reader is the only one, and its test pins a scenario line read from a base branch.
- [Checking ESLint entries reads the configuration of every linted file and slows the run] → The configuration is
  computed, never applied; if the cost shows, the engine caches it per file pattern.
- [Two checks can claim one gate] → The map allows one check per gate; a second check for the same gate is a map
  error.
- [`yarn spec:coverage` is called by CI with `--base FETCH_HEAD` and by `/quality-spec-tests`] → Keep the alias until
  both callers move, in the same task.

## Migration Plan

Tasks 1.1 to 3.1 land in one pull request, one commit each, in order; each commit leaves `yarn run check` green.

1. Engine with the map, gate discovery, ESLint verification and judgement listing, the weight rule, and the map
   errors; no check yet. CI gains "Gates" beside the existing steps.
2. The import-graph check moves behind the engine, with the shared list and the new legacy-root gate. `arch:check`,
   its CI step, Makefile targets, and the `quality-architecture` skill go.
3. The scenario check moves behind the engine with `specs/scenario-has-test` and the compatibility reader of the
   base branch's scenario list. "Scenario coverage" folds into "Gates"; `yarn spec:coverage` stays as an alias for its
   callers.
4. After that pull request reaches `master`, the compatibility reader and the alias go, in a pull request of their
   own; the change stays open until then.

Rollback: the pull request squashes into one commit on `master`; reverting it restores both commands and both lists.