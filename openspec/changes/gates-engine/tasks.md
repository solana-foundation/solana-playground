# Tasks

Tasks 1.1 to 3.5 land in one pull request, one commit each, in this order; each commit leaves `yarn run check` green.
Tasks 4.1, 5.1, 5.2, and 6.1 are pull requests of their own after that one reaches `master`, and the change stays
open until they land.

## 1. The engine

- [x] 1.1 Add `.claude/skills/quality-gates/settled-by.json`, mapping every gate under `.agents/gates/` to ESLint or
  judgement (`architecture/shared-has-no-domain` as judgement with `"partly": "layers/owned-literal"`), and
  `yarn gates:check` (`.claude/skills/quality-gates/scripts/gates-check.mjs`, the `gates:check` script of
  `client-v2/package.json`) with the map errors, the verification of each ESLint entry against the lint configuration,
  the listing of ESLint and judgement gates, the weight rule (fail at 0.6 or more, warn below), the per-gate report,
  and an empty `checks/` folder; add the CI step "Gates" to the `checks` job of
  `.github/workflows/reusable-client-v2.yml` and `yarn gates:check` to the `check` script; verify with `node --test`
  covering the scenarios of "Every gate names how it is settled", "An ESLint entry names a rule the lint turns on",
  "Gates settled elsewhere are listed, not run", and "The report is one block per gate", and `yarn gates:check`
  exiting 0 (ticket to file)

## 2. The import-graph check

- [x] 2.1 Move the analysis of `architecture.mjs` to `.claude/skills/quality-gates/checks/import-graph.mjs` behind the
  check contract (design.md, decision 2), with each finding kind's message; add the gate
  `architecture/ui-in-current-structure` (0.6) and map the graph gates to the check; add the shared list
  `.claude/skills/quality-gates/excluded.txt` from the architecture list's lines, with the stale, duplicate, update,
  and base rules; remove `yarn arch:check`, the "Architecture" CI step, the `quality-architecture` Makefile targets and
  skill, and edit the `architecture-checks` delta for the new command; depends on 1.1; verify with `node --test`
  covering "A run executes each check once", "A light gate's finding warns", "One exclude list holds the findings the
  code has", "The exclude list only shrinks" (except the old-list scenario), and the `architecture-checks` scenarios,
  and `yarn gates:check --base foundation/master` exiting 0 (ticket to file)

## 3. The scenario check

- [x] 3.1 Move `spec-tests.mjs` behind the check contract as `checks/scenario-coverage.mjs`, with its
  `(manual)`-on-base rule as the check's accepted additions; add the gate `specs/scenario-has-test` (0.8) and its map
  entry; move the lines of `.claude/skills/quality-spec-coverage/excluded.txt` into the shared list; add the reader
  of the base branch's old scenario list (design.md, Risks); fold the "Scenario coverage" CI step into "Gates"; keep
  `yarn spec:coverage` as an alias for `/quality-spec-tests`; depends on 2.1; verify with the `scenario-tests`
  checker tests passing through the engine, `node --test` covering "A base branch with only the old scenario list",
  and `yarn gates:check --base foundation/master` exiting 0 (ticket to file)
- [x] 3.2 Add `--pairs` to `spec-tests.mjs`, the `spec-tests-review` agent, its row in the `## Review` table of
  `AGENTS.md`, and the `review` mode of `/quality-spec-tests`, by the `scenario-tests` requirement "A reviewer
  judges whether each test follows its scenario". Depends on 3.1. Verify with `node --test` covering "The pairs of a
  branch" and "Every pair", and `yarn gates:check --base foundation/master` exiting 0 (ticket to file)
- [x] 3.3 Add the gate `specs/test-names-one-scenario` (0.8), mapped to the `scenario-coverage` check, by the
  `scenario-tests` requirement "A test title names exactly one scenario"; list the existing findings in the shared
  list. Depends on 3.1. Verify with `node --test` covering "Two scenarios with one key", "A delta that modifies a
  scenario", and "A test that names no scenario", and `yarn gates:check --base foundation/master` exiting 0 (ticket
  to file)
- [x] 3.4 Move the scenario rules of `spec-tests.mjs` into `checks/scenario-coverage.mjs`, and leave `spec-tests.mjs`
  its scenario and title readers and `--pairs`, which `yarn spec:coverage` keeps for the `spec-tests-review` agent.
  Remove the `quality-spec-tests` and `quality-spec-tests-update` Makefile targets, and point `/quality-spec-tests`
  at `yarn gates:check`. Depends on 3.3. Verify with `node --test` running the scenario tests through the engine,
  and `yarn gates:check --base <merge base>` exiting 0 (ticket to file)
- [x] 3.5 Require a reason on each line of the manual register, by the `scenario-tests` requirement "A manual
  scenario names its reason": a line without one is a `missing-reason` finding of `specs/scenario-has-test`, the
  accepted URL patterns move into `quality.config.json`, and `manual-section.mjs` prints a pull request's
  `## Manual scenarios` section from the register. Depends on 3.4. Verify with `node --test` covering "A register
  line without a reason" and "The manual section of a pull request", and `yarn gates:check --base <merge base>`
  exiting 0 (ticket to file)

## 4. Cleanup

- [ ] 4.1 After the pull request of 1.1 to 3.5 reaches `master`, remove from `gates-check.mjs` `OLD_LISTS`, the reader
  of the old scenario list, and `OLD_MAP_PATH`, the reader of a base branch's `settled-by.json`. Depends on 3.1.
  Verify with `yarn run check` and `git grep` finding neither path (ticket to file)

## 5. Binding checked at run time

- [ ] 5.1 Count a scenario as tested only when the CI run selected its test and the test passed; a test the run did not
  select falls back to the title check (design.md, decision 9). Take the selection from the flags the run used: vitest
  `--changed <base>` or `vitest related`, Playwright `--only-changed=<base>`; `node --test` files always run. Write a
  vitest JSON report in CI, and join it, the Playwright report, and the `node --test` results to the scenario keys.
  Depends on 3.3. Verify with `node --test` covering a selected test that is skipped (a finding) and a test the change
  did not affect (no finding), and `yarn gates:check --base foundation/master` exiting 0 (ticket filed)
- [ ] 5.2 Check two parts of each assertion step without an agent (design.md, decision 9): every `THEN` and `AND` step
  executes at least one assertion, through `expect.requireAssertions` or `jest/expect-expect`; each backticked span,
  quoted string, and number of a `THEN` or `AND` clause occurs in that step's body. Hand the findings to
  `spec-tests-review` as input. Depends on 3.2. Verify with `node --test` covering an empty `THEN` step and a step that
  asserts a value its clause does not state, and `yarn gates:check --base foundation/master` exiting 0 (ticket filed)

## 6. Review of the fork's Rust code

- [ ] 6.1 Route `gates-review` to pull requests that change `server/` and `wasm/` (design.md, decision 12): its row in
  the `## Review` table of `AGENTS.md` keeps only the `chore(upstream): sync` exception, and the `quality-gates`
  requirement "Review is routed to the gates" drops the two folders from its exception, with a scenario for a fork
  pull request into `server/` or `wasm/`. Run `/quality-gates` over the last ten fork pull requests that changed
  either folder first, and fix or list what it finds before the row changes. Verify with a `node --test` case in
  `agents-md.test.mjs` that pins the row, and `yarn gates:check --base foundation/master` exiting 0 (ticket to file)
