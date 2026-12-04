# Tasks

Tasks 1.1 to 3.5 land in one pull request, one commit each, in this order. Each commit leaves `yarn run check` green.
Tasks 3.6 and 3.7 land in the same pull request, inside the commits of the others.
Tasks 4.1, 5.1, 5.2, and 6.1 are pull requests of their own after that one reaches `master`. The change stays open
until they land.

## 1. The engine

- [x] 1.1 Add the `bindings` of `quality.config.json`, which bind gates under `.agents/gates/` to ESLint and leave the
  rest to judgement (`architecture/shared-has-no-domain` left to judgement, with a `partly` binding to
  `layers/owned-literal`). Add `yarn gates:check` (`.claude/skills/quality-gates/scripts/gates-check.mjs`, the
  `gates:check` script of `client-v2/package.json`) with the binding errors, the verification of each ESLint binding
  against the lint configuration, the listing of ESLint and judgement gates, the weight rule (fail at 0.6 or more, warn
  below), the per-gate report, and an empty `checks/` folder. Add the CI step "Gates" to the `checks` job of
  `.github/workflows/reusable-client-v2.yml`, and `yarn gates:check` to the `check` script. Verify: `node --test`
  covers the scenarios of "Bindings in the configuration name how a gate is settled", "An ESLint binding names a rule
  the lint turns on", "Gates settled elsewhere are listed, not run", and "The report is one block per gate";
  `yarn gates:check` exits 0. Ticket to file. Note: the task first added a map, `settled-by.json`, which the bindings
  replaced (design.md, decision 1).

## 2. The import-graph check

- [x] 2.1 Move the analysis of `architecture.mjs` to `.claude/skills/quality-gates/checks/import-graph.mjs` behind the
  check contract (design.md, decision 2), with its finding kinds. Add the gate
  `architecture/ui-in-current-structure` (0.6), and bind the graph gates to the check. Add the shared list
  `.claude/skills/quality-gates/excluded.txt` from the architecture list's lines, with the stale, duplicate, update,
  and base rules. Remove `yarn arch:check`, the "Architecture" CI step, and the `quality-architecture` Makefile targets
  and skill. Edit the `architecture-checks` delta for the new command. Depends on 1.1. Verify: `node --test` covers
  "A run executes each check once", "A light gate's finding warns", "One exclude list holds the findings the code
  has", "The exclude list only shrinks" (except the old-list scenario), and the `architecture-checks` scenarios;
  `yarn gates:check --base foundation/master` exits 0. Ticket to file. Note: the task first gave each finding kind a
  message, which decision 2 moved to the gate file's rule and `Fix:` line.

## 3. The scenario check

- [x] 3.1 Move `spec-tests.mjs` behind the check contract as `checks/scenario-coverage.mjs`, with its
  `(manual)`-on-base rule as the check's accepted additions. Add the gate `specs/scenario-has-test` (0.8) and its
  binding. Move the lines of `.claude/skills/quality-spec-coverage/excluded.txt` into the shared list. Add the reader of
  the base branch's old scenario list (design.md, Risks). Fold the "Scenario coverage" CI step into "Gates". Keep
  `yarn spec:coverage` as an alias for `/quality-spec-tests`. Depends on 2.1. Verify: the `scenario-tests` checker
  tests pass through the engine; `node --test` covers "A base branch with only the old scenario list";
  `yarn gates:check --base foundation/master` exits 0. Ticket to file.
- [x] 3.2 Add `--pairs` to `spec-tests.mjs`, the `spec-tests-review` agent, its row in the `## Review` table of
  `AGENTS.md`, and the `review` mode of `/quality-spec-tests`, by the `scenario-tests` requirement "A reviewer
  judges whether each test follows its scenario". Depends on 3.1. Verify: `node --test` covers "The pairs of a
  branch" and "Every pair"; `yarn gates:check --base foundation/master` exits 0. Ticket to file.
- [x] 3.3 Add the gate `specs/test-names-one-scenario` (0.8), mapped to the `scenario-coverage` check, by the
  `scenario-tests` requirement "A test title names exactly one scenario". List the existing findings in the shared
  list. Depends on 3.1. Verify: `node --test` covers "Two scenarios with one key", "A delta that modifies a
  scenario", and "A test that names no scenario"; `yarn gates:check --base foundation/master` exits 0. Ticket to
  file.
- [x] 3.4 Move the scenario rules of `spec-tests.mjs` into `checks/scenario-coverage.mjs`. Leave `spec-tests.mjs` its
  scenario and title readers and `--pairs`, which `yarn spec:coverage` keeps for the `spec-tests-review` agent.
  Remove the `quality-spec-tests` and `quality-spec-tests-update` Makefile targets, and point `/quality-spec-tests`
  at `yarn gates:check`. Depends on 3.3. Verify: `node --test` runs the scenario tests through the engine;
  `yarn gates:check --base <merge base>` exits 0. Ticket to file.
- [x] 3.5 Require a reason on each line of the manual register, by the `scenario-tests` requirement "A manual
  scenario names its reason". A line without one is a `missing-reason` finding of `specs/scenario-has-test`. The
  accepted URL patterns move into `quality.config.json`. `manual-section.mjs` prints a pull request's
  `## Manual scenarios` section from the register. Depends on 3.4. Verify: `node --test` covers "A register line
  without a reason" and "The manual section of a pull request"; `yarn gates:check --base <merge base>` exits 0.
  Ticket to file.
- [x] 3.6 Add the judgement gates `architecture/record-with-operations` and `tests/mock-what-cannot-load` (0.6 each)
  (design.md, decision 15). Verify: `node .claude/skills/quality-gates/scripts/lint-gates.mjs .agents/gates` passes,
  and `INDEX.md` lists both as left to `gates-review`. Ticket to file.
- [x] 3.7 Add `sonarjs/cognitive-complexity` at 25, as a warning, to `client-v2/eslint.config.mjs`, with
  `eslint-plugin-sonarjs` in `client-v2/package.json`, and raise `--max-warnings` once to the new total (design.md,
  decision 16). Verify: `yarn lint` passes at the new `--max-warnings`. Ticket to file.

## 4. Cleanup

- [x] 4.1 Remove `layout.legacy` from `quality.config.json`, which names the old scenario list and a base branch's
  `settled-by.json`, with its readers in `baseView` of `gates-check.mjs` and its shape in `config.mjs`, after the
  pull request of 1.1 to 3.5 reaches `master`. Depends on 3.1.
  Verify: `yarn run check` passes; `git grep` outside `openspec/` and Markdown finds neither path. Ticket to file.

## 5. Binding checked at run time

- [ ] 5.1 Count a scenario as tested only when the CI run selected its test and the test passed (design.md, decision
  9). A test the run did not select falls back to the title check. Take the selection from the flags the run used:
  vitest `--changed <base>` or `vitest related`, Playwright `--only-changed=<base>`. `node --test` files always run.
  Write a vitest JSON report in CI, and join it, the Playwright report, and the `node --test` results to the scenario
  keys. Depends on 3.3. Verify: `node --test` covers a selected test that is skipped (a finding) and a test the change
  did not affect (no finding); `yarn gates:check --base foundation/master` exits 0. Ticket filed.
- [ ] 5.2 Check two parts of each assertion step without an agent (design.md, decision 9). Every `THEN` and `AND`
  step executes at least one assertion, through `expect.requireAssertions` or `jest/expect-expect`. Each backticked
  span, quoted string, and number of a `THEN` or `AND` clause occurs in that step's body. Hand the findings to
  `spec-tests-review` as input. Depends on 3.2. Verify: `node --test` covers an empty `THEN` step and a step that
  asserts a value its clause does not state; `yarn gates:check --base foundation/master` exits 0. Ticket filed.

## 6. Review of the fork's Rust code

- [ ] 6.1 Route `gates-review` to pull requests that change `server/` and `wasm/` (design.md, decision 12). Its row in
  the `## Review` table of `AGENTS.md` keeps only the `chore(upstream): sync` exception. The `quality-gates`
  requirement "Review is routed to the gates" drops the two folders from its exception and gains a scenario for a fork
  pull request into `server/` or `wasm/`. Before the row changes, run `/quality-gates` over the last ten fork pull
  requests that changed either folder, and fix or list what it finds. Verify: a `node --test` case in
  `agents-md.test.mjs` pins the row; `yarn gates:check --base foundation/master` exits 0. Ticket to file.
