# Tasks

Tasks 1.1 to 3.2 land in one pull request, one commit each, in this order; each commit leaves `yarn run check` green.
Task 4.1 is a pull request of its own after that one reaches `master`, and the change stays open until 4.1 lands.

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

- [x] 3.1 Move `spec-coverage.mjs` behind the check contract as `checks/scenario-coverage.mjs`, with its
  `(manual)`-on-base rule as the check's accepted additions; add the gate `specs/scenario-has-test` (0.8) and its map
  entry; move the lines of `.claude/skills/quality-spec-coverage/excluded.txt` into the shared list; add the reader
  of the base branch's old scenario list (design.md, Risks); fold the "Scenario coverage" CI step into "Gates"; keep
  `yarn spec:coverage` as an alias for `/quality-spec-tests`; depends on 2.1; verify with the `scenario-tests`
  checker tests passing through the engine, `node --test` covering "A base branch with only the old scenario list",
  and `yarn gates:check --base foundation/master` exiting 0 (ticket to file)
- [x] 3.2 Add `--pairs` to `spec-coverage.mjs`, the `spec-tests-review` agent, its row in the `## Review` table of
  `AGENTS.md`, and the `fidelity` mode of `/quality-spec-coverage`, by the `scenario-tests` requirement "A reviewer
  judges whether each test follows its scenario". Depends on 3.1. Verify with `node --test` covering "The pairs of a
  branch" and "Every pair", and `yarn gates:check --base foundation/master` exiting 0 (ticket to file)

## 4. Cleanup

- [ ] 4.1 After the pull request of 1.1 to 3.2 reaches `master`, remove the reader of the old scenario list and the
  `yarn spec:coverage` alias, and point `/quality-spec-tests` at `yarn gates:check`; depends on 3.1; verify with
  `yarn run check` and `git grep` finding neither old list path (ticket to file)
