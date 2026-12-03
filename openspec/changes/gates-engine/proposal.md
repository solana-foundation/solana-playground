# Proposal

## Why

The deterministic tests of the gates under `.agents/gates/` are wired one by one: `yarn arch:check` settles the
architecture gates with its own exclude list, `yarn spec:coverage` settles the scenario rules with another, and
nothing connects a gate file to the tool that settles it. Each new scripted gate therefore needs a new command, a new
list, a new CI step, a new Makefile target, and a new skill, and a gate can ship with no test at all. The next gates
are the rules the team cares about most, so adding one must cost a gate file, a map entry, and, for a scripted gate,
one check module.

## What Changes

- A map in the `quality-gates` skill names how each gate is settled: by a check module, by an ESLint rule that
  `yarn lint` runs, or by judgement, which `gates-review` applies.
- A check is a module under `.claude/skills/quality-gates/checks/` that returns findings, each naming its gate, a
  stable key, where it is, and a message that says what is wrong, why, and the fix.
- `yarn gates:check [--base <ref>] [--update-excluded]` runs each mapped check once, applies one shared shrink-only
  exclude list of `<gate id>: <key>` lines, compares the list with the base branch's, and prints one block per gate
  with its weight. It fails on an unlisted finding of a gate of weight 0.6 or more, a stale or duplicate line, a line
  the base branch's list lacks, a gate with no map entry, a map entry that names no gate, and an ESLint map entry whose
  rule the lint configuration does not turn on. An unlisted finding of a lighter gate prints as a warning.
- The import-graph analysis becomes the `import-graph` check (cohesion, coupling, unused entry export, new UI under a
  legacy root). A new gate, `architecture/ui-in-current-structure` (weight 0.6), holds the legacy-root rule, which no
  gate states today.
- Scenario coverage becomes the `scenario-coverage` check behind a new gate, `specs/scenario-has-test` (weight 0.8).
  Its manual register stays its own file.
- The scenario check also settles a new gate, `specs/test-names-one-scenario` (weight 0.8). It reports a scenario
  key two scenarios share, and a test titled with a known capability and a name no scenario has.
- `yarn spec:coverage --pairs` prints each scenario with the test titled with it, and the `spec-tests-review` agent
  judges whether each test arranges the WHEN, asserts every THEN and AND, and takes its expected values from the
  scenario text. A script can pair a test with its scenario. Only judgement can tell whether the test follows it.
- Tasks 1.1 to 3.3 land in one pull request; task 4.1, which removes the reader of the old lists, follows once that
  pull request reaches `master`, so the change stays open until then.
- **BREAKING** for contributors: `yarn arch:check` and the `quality-architecture` skill are removed; the CI step
  "Architecture" becomes "Gates"; `.claude/skills/quality-architecture/excluded.txt` and
  `.claude/skills/quality-spec-coverage/excluded.txt` merge into `.claude/skills/quality-gates/excluded.txt`.
  `yarn spec:coverage` stays as an alias of the scenario check during the migration.
- Telemetry: no slice under `features/` or `widgets/` changes; no event is added, renamed, or removed, and no funnel
  step's code is touched.

User-visible consequence: none in the product. A contributor's pull request fails at one CI step, "Gates", which
prints each broken gate with its weight and each finding with its fix.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `quality-gates`: gains the engine: the settlement map, the check contract, the shared exclude list, and the run's
  failures and output.
- `architecture-checks`: its requirements become those of the `import-graph` check, reported through the engine; the
  command, the per-check list, and its headings move to `quality-gates`.
- `scenario-tests`: gains the scenario-test pairs and the `spec-tests-review` agent.

## Impact

- Code: `.claude/skills/quality-gates/` (map, engine, `checks/`, shared list), `.claude/skills/quality-architecture/`
  (removed), `.claude/skills/quality-spec-coverage/` (its script becomes a check), `.claude/skills/quality-shared/`,
  `.agents/gates/` (three new gates and `INDEX.md`), `.claude/agents/spec-tests-review.md`, `client-v2/package.json`, `Makefile.quality`,
  `.github/workflows/reusable-client-v2.yml`, `AGENTS.md`, and `client-v2/CLAUDE.md`.
- CI: one "Gates" step replaces "Architecture"; "Scenario coverage" folds into it in the task that moves the check.
- Out of scope: new gates beyond the two the migration needs and `specs/test-names-one-scenario`; ESLint rules themselves, which stay in
  `client-v2/eslint*.js`; `gates-review` and `/quality-gates`, which keep judging changed lines; the `scenario-tests`
  change's open tasks, which keep their own plan.
