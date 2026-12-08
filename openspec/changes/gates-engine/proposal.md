# Proposal

## Why

The deterministic tests of the gates under `.agents/gates/` are wired one by one. `yarn arch:check` settles the
architecture gates with its own exclude list, and `yarn spec:coverage` settles the scenario rules with another.
Nothing connects a gate file to the tool that settles it. Each new scripted gate therefore needs a new command, list,
CI step, Makefile target, and skill, and a gate can ship with no test at all. The next gates are the rules the team
cares about most, so adding one must cost a gate file, a binding, and, for a scripted gate, one check module.

## What Changes

- The bindings of `quality.config.json` name how a gate is settled: by finding kinds of a check module, or by an
  ESLint rule that `yarn lint` runs. A gate no binding settles in full is judgement, which `gates-review` applies.
- A check is a module under `.claude/skills/quality-gates/checks/` that returns findings, each naming its kind, a
  stable key, and where it is. A gate file gains an optional `Fix:` line. The report prints each broken gate's rule
  and fix from its gate file.
- `yarn gates:check [--base <ref>] [--update-excluded]` runs each bound check once and applies one shared shrink-only
  exclude list of `<gate id>: <key>` lines. It compares the list with the base branch's and prints one block per gate
  with its weight. It fails on an unlisted finding of a gate of weight 0.6 or more, a stale or duplicate line, a line
  the base branch's list lacks, a binding error, and an ESLint binding whose rule the lint configuration does not turn
  on. An unlisted finding of a lighter gate prints as a warning. A finding without a key fails at any weight.
- `layout.shrinkOnly` of `quality.config.json` names JSON lists that `yarn gates:check --base <ref>` fails to grow,
  such as the cluster-name baseline of `layers/owned-literal`.
- The import-graph analysis becomes the `import-graph` check (cohesion, coupling, unused entry export, new UI under a
  legacy root). A new gate, `architecture/ui-in-current-structure` (weight 0.6), holds the legacy-root rule, which no
  gate stated before.
- Scenario coverage becomes the `scenario-coverage` check behind a new gate, `specs/scenario-has-test` (weight 0.8).
  Its manual register stays its own file.
- The scenario check also settles a new gate, `specs/test-names-one-scenario` (weight 0.8). It reports a scenario
  key two scenarios share, and a test titled with a known capability and a name no scenario has.
- Two judgement gates join `.agents/gates/`: `architecture/record-with-operations` (weight 0.6) and
  `tests/mock-what-cannot-load` (weight 0.6). No binding settles either, so `gates-review` judges both.
- `yarn lint` gains `sonarjs/cognitive-complexity` from `eslint-plugin-sonarjs`, at a limit of 25, as a warning.
  `--max-warnings` rises once to hold the functions already over the limit.
- `yarn spec:coverage --pairs` prints each scenario with the test titled with it. The `spec-tests-review` agent
  judges whether each test arranges the WHEN, asserts every THEN and AND, and takes its expected values from the
  scenario text. A script can pair a test with its scenario, and only judgement can tell whether the test follows it.
- **BREAKING** for contributors: `yarn arch:check` and the `quality-architecture` skill are removed. The CI step
  "Architecture" becomes "Gates". `.claude/skills/quality-architecture/excluded.txt` and
  `.claude/skills/quality-spec-coverage/excluded.txt` merge into `.claude/skills/quality-gates/excluded.txt`.
  `yarn gates:check` runs the scenario check, and `yarn spec:coverage` keeps only `--pairs`.
- Telemetry: no slice under `features/` or `widgets/` changes. No event is added, renamed, or removed, and no funnel
  step's code is touched.

User-visible consequence: none in the product. A contributor's pull request fails at one CI step, "Gates", which
prints each broken gate with its weight and each finding with its fix.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `quality-gates`: gains the engine: the bindings, the check contract, the shared exclude list, and the run's
  failures and output.
- `architecture-checks`: its requirements become those of the `import-graph` check, reported through the engine. The
  command, the per-check list, and its headings move to `quality-gates`.
- `scenario-tests`: gains the scenario-test pairs and the `spec-tests-review` agent.
- `client-v2-layers`: the cluster-name baseline moves to `client-v2/cluster-name-baseline.json`, a shrink-only list.

## Impact

- Code: `quality.config.json` (bindings), `.claude/skills/quality-gates/` (engine, `checks/`, shared list),
  `.claude/skills/quality-architecture/` (removed), `.claude/skills/quality-spec-tests/` (its script becomes a check),
  `.claude/skills/quality-shared/`, `.agents/gates/` (six new gates, a `Fix:` line in each gate a check settles, and
  `INDEX.md`), `.claude/agents/spec-tests-review.md`, `client-v2/package.json` (`eslint-plugin-sonarjs` and
  `--max-warnings`), `client-v2/eslint.config.mjs` (`sonarjs/cognitive-complexity`), `Makefile.quality`,
  `.github/workflows/reusable-client-v2.yml`, `AGENTS.md`, and `client-v2/CLAUDE.md`.
- CI: one "Gates" step replaces "Architecture". "Scenario coverage" folds into it in the task that moves the check.
- Out of scope: new gates other than the two the migration needs, `specs/test-names-one-scenario`,
  `architecture/narrow-exports`, `architecture/record-with-operations`, and `tests/mock-what-cannot-load`; ESLint
  rules themselves, which stay in `client-v2/eslint*.js`, except the `sonarjs/cognitive-complexity` warning;
  `gates-review` and
  `/quality-gates`, which keep judging changed lines; the `scenario-tests` change's open tasks, which keep their own
  plan.
