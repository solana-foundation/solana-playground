# Design

## Context

See proposal.md, "Why". Before this change, two scripts settled gates deterministically, each with its own command,
list, report, CI step, and skill:

- `.claude/skills/quality-architecture/scripts/architecture.mjs` (`yarn arch:check`): cohesion, coupling, unused
  entry export, and, with `--base`, a new `.tsx` file under a legacy root. Its exclude list keys are
  `<kind>: <slice>`. The legacy-root files are never listable.
- `.claude/skills/quality-spec-tests/scripts/spec-tests.mjs` (`yarn spec:coverage`): a scenario with no test,
  the manual register (`manual.txt`), and, with `--base`, new `(manual)` marks. Its list keys are
  `<capability>: <scenario>`. Its base comparison allows a line whose scenario is `(manual)` on the base branch.

Two gates are settled by ESLint (`architecture/one-owner-per-concept` through `layers/owned-literal`; part of
`architecture/shared-has-no-domain`). The rest are judgement. Nothing records which.

The skills under `.claude/skills/` depend in one direction. `quality-shared` imports no skill. `quality-spec-tests`
imports only `quality-shared`. `quality-gates` may import both. The line-list reading the exclude list and the manual
register share sits in `.claude/skills/quality-shared/scripts/line-list.mjs`. The exclude list's line format and base
comparison sit in `.claude/skills/quality-gates/scripts/exclude-list.mjs`. The manual register's reader sits in
`.claude/skills/quality-spec-tests/scripts/spec-tests.mjs`, the skill that owns `manual.txt`.

The production build drops the `if (import.meta.vitest)` block of a production file and runs its `else` branch. The
import-graph check and `layers/owned-literal` therefore ignore the block and count the branch.

`/quality-gates` reads the gates at the merge base, so a pull request cannot weaken the gates that judge it.
`.agents/gates/INDEX.md` holds every gate, so a reviewer that takes one file per rule source reads every gate.

## Goals / Non-Goals

**Goals:**

- One command and one CI step run every deterministic gate test.
- Adding a gate of any kind costs a gate file. A scripted or ESLint gate adds a binding, and a new check adds one
  module.
- The report prints each broken gate's rule and fix from its gate file, so no script, skill, or doc restates them.

**Non-Goals:**

- Running ESLint inside the engine: `yarn lint` already runs, and a second run doubles the slowest step.
- Changing how `gates-review` judges changed lines.

## Decisions

### 1. Bindings live in `quality.config.json`

The `bindings` array of `quality.config.json` ties a gate to a check and the finding kinds that settle it,
`{ "gate", "check", "kinds" }`, or to an ESLint rule, `{ "gate", "eslint" }`. A binding with `"partly": true` settles
part of its gate. A gate no binding settles in full is judgement and needs no entry, unless it weighs 1.0. The
configuration also owns the layout and the limits, so the scripts hold no fact about the repository. Gates name no
repository command (`.agents/gates/README.md`), so the link cannot sit in the gate file.

- A `settled-by:` field in the gate frontmatter: rejected, because it makes the gates folder name this repository's
  tools.
- A map in the skill keyed by gate id (`settled-by.json`, the first version): rejected, because one key per gate cannot
  express a rule that settles part of two gates, and `JSON.parse` hides a gate bound twice.
- An object keyed by gate id inside the configuration: rejected for the same reason.

The engine reads a finding's gate from its kind, so a check holds no gate id. A kind no binding names, or one that two
bindings name, has no single gate and is an error. `layers/owned-literal` binds `architecture/one-owner-per-concept`
and `architecture/shared-has-no-domain` as `partly`. The rule catches a cluster name compared outside its owner, not
every copied domain value.

### 2. A check is a module with one function

`checks/<name>.mjs` exports `run({ root, base, config })`, which returns findings `{ kind, key, where }`. It may also
export `allowAdded({ root, base, config })`, which returns the `{ kind, key }` pairs the base comparison accepts as new
(the scenario check's "`(manual)` on the base branch" rule). A finding whose `key` is `undefined` is never listable (a
new UI file under a legacy root, a register error). It fails whatever the list says. The engine owns the bindings, the
list, the base comparison, the stale and duplicate lines, the update, and the output. A check owns only its analysis.

- One process per check with its own CLI: rejected, because it keeps the duplicated list handling.

A finding carries no message. The gate file owns the rule and a tool-neutral `Fix:` line, and the engine prints both
once under the gate's heading, so a reworded rule or fix never means editing a script. A finding whose kind needs a
detail the fix lacks carries it in `where`. A coupling finding holds the slice's count and the limit. A register
finding names the register rule it breaks. One kind settles one gate, so each gate has one fix. For that,
`architecture/narrow-coupling` was split: `unused-export` settles `architecture/narrow-exports`, at weight 0.6 like the
gate it left. A gate a check settles without a `Fix:` line is an error.

- A message per finding kind in the check: rejected, because the check then held the rule and the fix, and the gate
  file and the message drifted apart.

### 3. One exclude list, `<gate id>: <key>`

`.claude/skills/quality-gates/excluded.txt` holds every listed finding. A gate id holds no colon followed by a space,
so a line splits at its first one. A line whose gate no check settles is stale.

- One list per check: rejected, because every new check would repeat the base comparison wiring.

A line for a gate the base branch does not compare is an allowed addition. The pull request that adds a scripted gate
lists the violations the code already has, and the base comparison would otherwise fail it. From the next pull request
on, the gate's lines only shrink. The base branch compares a finding kind when its `quality.config.json`, read with
`git show`, binds the kind to a check. Until task 4.1, a base branch without the configuration compares the kinds of a
gate its `settled-by.json` maps to a check. Until then, a base branch that holds a gate's old list also compares that
gate's kind (Migration Plan). The base's configuration is JSON, so no code of the base branch runs.

The comparison is keyed on the kind, not the gate. A gate key let a pull request re-bind a kind to a gate the base
did not compare and list any number of its findings. Every comparison reads the merge base of `<ref>` and `HEAD`. The
tip of `<ref>` holds removals the branch has not merged, so a branch behind it saw each removed line as added.

- Keying on the gate id: rejected, because re-binding a kind escapes the comparison.
- Comparing with the tip of `<ref>`: rejected, because a branch behind the base fails on lines the base removed.

A check exports `KINDS`, and the engine compares them with the bindings. Without the export, a mistyped kind in a
binding marked its gate settled while no check reported it, and review skipped the gate.

The coupling key carries the count over the limit, so a listed slice that imports one more slice yields a new line.
The import-graph check accepts a line with a lower count than the base's, so a slice that sheds an import can update
its line.

- The count in the place only: rejected, because the base comparison reads keys, and the slice could grow unseen.

### 4. Gate files for the two checks

- `specs/scenario-has-test` (weight 0.8, test: a scenario count): a spec scenario is checked by a test titled with it,
  or is marked as checked by hand with a linked reason. `specs/testable-scenario` stays judgement.
- `specs/test-names-one-scenario` (weight 0.8, test: a count of shared keys and of titles that name no scenario):
  Cucumber fails an ambiguous step, and jest-cucumber fails a test that names no scenario. Without the gate, one test
  covers two scenarios, and a test of a renamed scenario passes unnoticed.
- `architecture/shared-has-no-domain` is bound `partly` to `layers/owned-literal` (decision 1).
- `architecture/narrow-exports` (weight 0.6, test: entry exports no caller imports) takes the unused-export findings
  of `architecture/narrow-coupling` (decision 2).
- `architecture/ui-in-current-structure` (weight 0.6, test: a count of new UI files): new UI goes into the current
  module structure, never into a folder being retired. No gate held the legacy-root finding before this change.

### 5. Weight decides whether a finding fails

An unlisted finding of a gate of weight 0.6 or more fails the run. One of a lighter gate prints as a warning and never
fails. This follows the scale of `.agents/gates/README.md`. Breaking a 0.2 or 0.4 gate there is "worth fixing": the
author fixes it in this pull request or in a follow-up pull request, and it does not block the merge. Breaking a 0.6
gate is "important". The list's own errors (stale, duplicate, a line the base lacks) and the binding errors fail at
any weight, because they concern the list and the bindings, not the code. A finding without a key also fails at any
weight. Such a finding is a list or register error that no line can hold, so a warning would let it merge for good. A
light gate's findings may still be listed, so a later raise of its weight does not fail every open pull request at
once.

`--update-excluded` refuses to write while a finding kind has no binding or a binding has an error. A finding with no
gate has no line yet, so a rewrite would drop its exclusion and report success.

### 6. An ESLint binding is verified against the lint configuration

For each ESLint binding, `partly` ones included, the engine asks ESLint for the configuration of the files
`yarn lint` lints. It fails the run when no file has the rule at `warn` or `error`. A renamed or removed rule would
otherwise leave the gate bound to nothing while the run stays green. The engine reads the configuration and lints
nothing.

- One sample file per linted folder: rejected, because it misses a rule scoped to a subfolder such as
  `src/entities/cluster`.

### 7. Spec ownership

`quality-gates` owns the engine requirements. `architecture-checks` keeps the analysis requirements (what counts as a
finding) and loses its command, list, and headings to `quality-gates`. `scenario-tests` keeps its requirements while
its change is active. The task that moves the scenario check edits that delta.

- Folding both into `quality-gates`: rejected, because it turns one capability into a catch-all for every rule any
  check enforces.

### 8. Output

One block per gate id, sorted by weight then id: `<gate id> (weight <w>) settled by <check | yarn lint (<rule>) |
gates-review>`. A gate with unlisted findings adds its rule and fix, then each finding's key and `where`. The list's
own errors follow. The last line counts findings per gate and lines on the list.

### 9. What Cucumber binds and what it leaves to review

Cucumber binds each step text to one piece of code when the suite runs. It fails a step with no binding or with two.
It never checks that a `Then` step asserts what its text says: a step passes when its code throws nothing. Tasks 3.3,
5.1, and 5.2 take the parts of that model a script can check, and leave the rest to `spec-tests-review`.

- The scenario check reads test titles from the source, so a test that never runs still covers its scenario: a
  conditional skip that holds in every CI job, a file outside the runner's globs, or a title inside a comment. Task
  5.1 counts a scenario only when the run selected its test and the test passed. A test that a run of the affected
  tests did not select falls back to the title check, because nothing it depends on changed.
- A step that asserts nothing passes in every runner, and a step can assert a value other than the one its clause
  states. Task 5.2 fails both without an agent, so `spec-tests-review` judges only whether the assertion checks the
  outcome its clause names.
- Running Cucumber on the specs: rejected. Its Markdown parser reads `- Given` list items, not the `- **WHEN**` clauses
  of the specs. Its single registry of step definitions lets one definition serve many scenarios, whose meaning drifts
  when one of them changes.

### 10. One parser reads a gate file

`yarn gates:check` takes each gate's weight from the parser of the gates linter (`splitGate` in `lint-gates.mjs`). A
second parser that read only `"` quotes turned `'0.8'` into `NaN`. The gate then never failed while the linter
accepted the file.

### 11. `gates-review` skips what the index settles

`gates-review` skips a gate whose index line says `settled by` and not `left to gates-review`, and judges every other
gate. `/quality-gates` hands it the merge base's `INDEX.md`, which can predate both phrases.

- Judging only a gate marked `left to gates-review`: rejected, because it judges no gate on such an index.

### 12. The fork's Rust code is reviewed later

`gates-review` skips `server/` and `wasm/` because those folders are upstream's. The fork also writes Rust there, such
as the build queue limits in `server/` and the wallet's deferred signer in `wasm/`, and none of it gets a gate review.
Upstream's code arrives through `chore(upstream): sync` pull requests, which stay excluded. The reviewer judges only
added lines, so the folder exception is not what keeps upstream's lines out. The gates name no language, so they read
the same on Rust. Task 6.1 lifts the exception in a pull request of its own, after a trial run over recent fork pull
requests, so the first findings on Rust do not land in unrelated pull requests at once.

### 13. A shrink-only list is data the engine compares

An exemption list inside a lint configuration, such as the cluster-name baseline of `layers/owned-literal`, grows
without a check: its test finds only stale entries. The list moves to a JSON file,
`client-v2/cluster-name-baseline.json`, and `layout.shrinkOnly` of `quality.config.json` names it. With
`--base <ref>`, the engine fails on an entry the file at `<ref>` lacks. It reads the file at `<ref>` with `git show`,
so no base code runs. The lists the base's configuration declares count too, so a pull request cannot drop a
declaration to grow its list.

- A test that compares the list with the base branch: rejected, because it needs a base ref that `yarn lint` and
  `yarn test-api` do not have.

### 14. The layer model and the cluster monikers have one owner each

The layered root, the layers, the slice layers, the entry files, and the test-file names live in
`client-v2/layers.json`. `eslint-layers.js`, `eslint-plugin-layers`, and `eslint.config.mjs` read it with `require`.
The import-graph check reads it through `layout.importGraph.layers`, because the lint configuration cannot import
from `.claude/`. The `lint:layers` script cannot read JSON, so it keeps a copy that `scripts/eslint-layers.test.mjs`
compares with the model.

`layers/owned-literal` takes its literals from `MONIKERS` in `src/entities/cluster/model/clusters.ts`, read from
the source with TypeScript's parser. `Cluster` is derived from that array, so the type and the rule share one list.

- A JSON list of monikers that `clusters.ts` imports: rejected, because a JSON import types as `string[]`, and
  `Cluster` would become a second copy.
- A test that fails when the lint list and `Cluster` differ: rejected, because it keeps two lists.

### 15. Two judgement gates land with the engine

`architecture/record-with-operations` and `tests/mock-what-cannot-load` weigh 0.6 and are tested by judgement. No
binding settles either, so `INDEX.md` lists both as left to `gates-review`. From the merge on, `gates-review` reports
a violation of either as `important` on every pull request it reviews.

### 16. Cognitive complexity is a warning absorbed once

`yarn lint` warns on a function whose cognitive complexity passes 25 (`sonarjs/cognitive-complexity`). The functions
already over the limit raise `--max-warnings` once, in this change, to the rebased tree's total. That raise is the one
exception to the `client-v2/CLAUDE.md` rule that a pull request never adds a warning. From the next pull request on, the
total only falls. Decided on 2026-12-03.

- An exclude list of the functions over the limit: rejected, because `--max-warnings` already counts the same debt.
- A disable comment on each function over the limit: rejected, because it takes the debt out of the warning total.
- The rule at `error`: rejected, because `yarn lint` would fail until every function over the limit is rewritten.

## Risks / Trade-offs

- [The pull request's base, foundation `master`, has the scenario list
  (`.claude/skills/quality-spec-coverage/excluded.txt`) but no map, no shared list, and no architecture list, so a
  comparison that reads only the shared list skips, and one that allows every gate the base map lacks allows every
  line] → Until task 4.1, the engine also reads the base branch's scenario list, translates each line to
  `specs/scenario-has-test: <key>`, and counts that gate as compared on the base branch. The scenario lines keep
  shrinking through this pull request, with the check's "`(manual)` on the base branch" rule still applied. The
  import-graph gates have no list on the base branch, so their lines enter as allowed additions, as they would for
  any new scripted gate.
- [A finding key changes format between the old lists and the new one, so every line looks new] → The translation in
  the compatibility reader is the only one, and its test pins a scenario line read from a base branch.
- [Checking ESLint entries reads the configuration of every linted file and slows the run] → The configuration is
  computed, never applied. If the cost shows, the engine caches it per file pattern.
- [Two tools can claim one gate, or two gates one kind] → A gate two bindings settle in full and a kind two bindings
  name are binding errors.
- [CI and `/quality-spec-tests` ran the scenario check through `yarn spec:coverage`] → Task 3.4 moves both callers to
  `yarn gates:check`. `yarn spec:coverage` keeps only `--pairs`, for the `spec-tests-review` agent.

## Migration Plan

Tasks 1.1 to 3.5 land in one pull request, one commit each, in order. Each commit leaves `yarn run check` green.

1. Engine with the map, gate discovery, ESLint verification and judgement listing, the weight rule, and the map
   errors; no check yet. CI gains "Gates" beside the existing steps.
2. The import-graph check moves behind the engine, with the shared list and the new legacy-root gate. `arch:check`,
   its CI step, Makefile targets, and the `quality-architecture` skill go.
3. The scenario check moves behind the engine with `specs/scenario-has-test` and the compatibility reader of the
   base branch's scenario list. "Scenario coverage" folds into "Gates". `yarn spec:coverage` keeps only `--pairs`.
4. After that pull request reaches `master`, the compatibility readers go, in a pull request of their own. The change
   stays open until then.

Rollback: the pull request squashes into one commit on `master`. Reverting it restores both commands and both lists.
