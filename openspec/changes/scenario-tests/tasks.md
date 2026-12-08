# Tasks

This change's proposal lands first as a docs-only PR. After it, 1.1, 2.1, and group 4 may run at the same time. 2.3
follows 1.1, because both rewrite the item "A test title says what the code does" in `client-v2/CLAUDE.md`. 2.2
follows 2.1 and 4.1. Group 3 follows 2.2. 5.1 follows 2.2 and 3.1. 5.2 follows 5.1. 5.3 follows 2.2 and 3.1. Each
task that changes the checker titles its `node --test` cases with the `scenario-tests` scenarios it implements, in
the clause shape of design.md, decision 1. The checker is the scenario check
`.claude/skills/quality-gates/checks/scenario-coverage.mjs`, which reads scenarios and test titles through
`.claude/skills/quality-spec-tests/scripts/spec-tests.mjs`. `<checker test>` stands for
`.claude/skills/quality-gates/scripts/scenario-coverage.test.mjs`.

## 1. The rule moves to the spec

- [ ] 1.1 Replace the "Scenarios are the test plan" paragraph in `client-v2/CLAUDE.md` with a pointer to
  `openspec/changes/scenario-tests/specs/scenario-tests/spec.md`. Make the "A test title says what the code does"
  rule cite the spec instead of the paragraph's title. Add a `rules.specs` line to `openspec/config.yaml`, after the
  `**Area:**` rule: a scenario's clauses are GIVEN (optional), WHEN, THEN, and AND, each becoming a titled test step,
  and every THEN and every AND after a THEN starts with a verb after its keyword. Reword the header comment of
  `openspec/config.yaml`, which says the rules live in `client-v2/CLAUDE.md` and are not repeated, since
  `rules.specs` holds spec-writing rules of its own. Verify: `yarn spec:validate` passes;
  `openspec instructions specs --change <any active change> --json` lists the new rule. Ticket to file.

## 2. The checker

- [ ] 2.1 Parse `e2e/`, the vitest files the `include` globs of `client-v2/vitest.config.ts` collect, and the
  `*.test.mjs` files `yarn test-api` runs with `ts.createSourceFile`, into a tree of titled `test`, `test.describe`,
  `test.step`, `describe`, and `it` calls. The `vitest` test group of `quality.config.json` copies those globs, and a
  test fails when the two differ. The tree replaces the checker's title regular expression. Count literal titles only.
  Skip an unconditional skip: `.skip`, `.fixme`, and `.todo` on `test`, `it`, and `describe`
  (`test.describe.skip` and `test.describe.fixme` included), an in-body `test.skip()` or `test.fixme()` with no
  condition, and a `node:test` `skip` or `todo` option that is `true` or a string. Count a conditional one. Report a
  `(manual)` scenario a test cites as a conflict that fails the run, and resolve each conflict the first run finds in
  the same PR. Assign each file its level by path (design.md, decisions 3, 4, and 6, with decision 6 as
  [the 4.1 plan](plans/4.1-exclude-list.md) revises it).
  - Verify: `node --test <checker test>` covers the scenarios of "Every scenario is a test or is marked manual", "A
    scenario is checked at the integration or the end-to-end level", and "Titles are string literals". Ticket to
    file.
- [ ] 2.2 Read each scenario's clauses (GIVEN included, wrapped lines joined), normalise them and the step titles, and
  match them in order for the Playwright shape, and in order and by nesting for the `describe` shape (design.md,
  decision 5). Count a flat `it` or `test` titled with a scenario as citing it with every clause missing (decision 1).
  Report per scenario its tests, levels, missing clauses, and the candidate duplicates. Raise the exclude list's
  standard to every clause a step and every assertion clause starting with a verb. A word of the closed list of "An
  assertion clause starts with a verb" fails a scenario not on the list, and counts per capability for a listed one.
  Regenerate `excluded.txt` with `make quality-gates-update`, so the scenarios that fall short return to it
  ([the 4.1 plan](plans/4.1-exclude-list.md), Decision 8 and Risks). Point the checker's docblock at the capability's
  spec instead of the rule's title.
  - Depends on 2.1 and 4.1. Verify: `node --test <checker test>` covers the scenarios of the four clause
    requirements, "An assertion clause starts with a verb", "The coverage report lists tests, levels, missing
    clauses, and duplicates", and, of "The exclude list gates every scenario", "A missing clause in a scenario not on
    the exclude list" and "A missing clause in a scenario on the exclude list". Ticket to file.
- [ ] 2.3 Narrow `jest/valid-title`'s disallowed words ("unit", "integration", "e2e") in `client-v2/eslint.config.mjs`
  to `describe` titles that start with neither a clause keyword nor the capability prefix (`<capability>:` and a
  space). A GIVEN, WHEN, or AND `describe` and a scenario `describe` such as `client-v2-unit-tests: <scenario>` may
  then hold them. Update the item "A test title says what the code does" in `client-v2/CLAUDE.md` to the narrowed
  rule. Depends on 1.1, which rewrites the same item. Verify, since the rule warns: `yarn eslint <file>` prints no
  `jest/valid-title` warning for `describe("WHEN ... integration ...")` and `describe("client-v2-unit-tests: ...")`,
  and prints one for `describe("integration ...")`. Ticket to file.

## 3. Generated tests.md

- [ ] 3.1 Add `yarn spec:tests`, which writes `openspec/specs/<capability>/tests.md` for every capability with a
  `spec.md`, from `openspec/specs/` only, in the format of design.md, decision 7, a `missing` row for a clause the
  test has no step for included. It deletes a `tests.md` beside no `spec.md`. `yarn spec:tests --check` writes nothing
  and fails naming each stale or missing file and the command. Commit the generated files. Add the `--check` step to
  the `checks` job of `.github/workflows/reusable-client-v2.yml` after "Gates", and `yarn spec:tests --check` to the
  `check` script of `client-v2/package.json` after `yarn gates:check`, so `yarn run check` runs what the job runs.
  Archiving changes `specs/`, so add "run `yarn spec:tests` and commit the result" to the archive procedure, in
  `operations.archive.guidance` of `openspec/config.yaml` and in step 5 of "Specs and changes" in
  `client-v2/CLAUDE.md`. Depends on 2.2. Verify: `node --test scripts/spec-tests.test.mjs` covers the scenarios of
  "Each capability has a generated tests.md" and "CI fails on a stale tests.md"; `yarn spec:validate` passes over the
  generated files. Ticket to file.

## 4. The exclude list gate

- [x] 4.1 Move the checker and its test to `.claude/skills/quality-spec-tests/scripts/`. Read literal titles of
  `test`, `describe`, and `it` from `e2e/`, the vitest files, and the `node --test` files. Gate every scenario of
  `openspec/specs/` on the exclude list `.claude/skills/quality-gates/excluded.txt` (one
  `specs/scenario-has-test: <capability>: <scenario>` per line, `#` comments), generated by
  `yarn gates:check --update-excluded`. An unmatched scenario not on the list, a listed scenario that has a test, a
  listed name that is no scenario or is `(manual)`, and a duplicate line exit with an error. A scenario only an active
  change adds is reported. Revise the `scenario-tests` delta
  spec for the exclude list ("The exclude list gates every scenario", "The exclude list only shrinks", "An active
  change does not gate its own scenarios", and "A skill writes the test of a listed scenario"). Add
  `Makefile.quality` and the coverage run of the `quality-spec-tests` skill. Replace the "Report only" comment above
  the "Scenario coverage" step of `.github/workflows/reusable-client-v2.yml`. Rewrite "Scenarios are the test plan" in
  `client-v2/CLAUDE.md` for the list (Tasks 2, 3, 5, and 6 of [the plan](plans/4.1-exclude-list.md)).
  - Verify: `node --test <checker test>` covers the scenarios of "The exclude list gates every scenario" and "An
    active change does not gate its own scenarios"; `yarn gates:check` exits 0.
  - Note: the `gates-engine` change moved the scenario rules behind `yarn gates:check`, folded the "Scenario coverage"
    step into "Gates", and removed `--strict`. `yarn spec:coverage` keeps only `--pairs`.
- [x] 4.2 Add `--base <ref>`, reading the base branch's list with `git show`; a base branch without the file skips the
  comparison. Fail on a line the base branch's list lacks, unless its scenario is `(manual)` in the base branch's
  `openspec/specs/` (read with `git ls-tree -r` and `git show`). On `pull_request` runs, fetch the base branch and
  pass `--base FETCH_HEAD` from the "Scenario coverage" step of the `checks` job (Task 4 of
  [the plan](plans/4.1-exclude-list.md)). Verify: `node --test <checker test>` covers the scenarios of "The exclude
  list only shrinks" against a temporary git repository. Note: the "Gates" step runs this comparison since the
  `gates-engine` change.
- [x] 4.3 Add the `quality-spec-tests` skill. It writes the test of a listed scenario from its clauses through a
  subagent, removes the scenario's line, runs the test and `yarn gates:check`, and reports a failing test to the
  developer without changing product code (Task 7 of [the plan](plans/4.1-exclude-list.md)). Verify: a dry run on one
  listed scenario covers the manual scenarios of "A skill writes the test of a listed scenario".
- [x] 4.4 Add the register `.claude/skills/quality-spec-tests/manual.txt`, which links the Linear issue or pull
  request that says why each `(manual)` scenario a PR adds has no automated test. Fail every run on a stale line, a
  line without an accepted URL, and a duplicate key. With `--base <ref>`, also fail on a `(manual)` key that the base
  branch's `openspec/specs/` and active changes do not mark and the register does not list. Add the gate
  `specs/testable-scenario` ([the plan](plans/4.4-manual-register.md)). Verify: `node --test <checker test>` covers
  the scenarios of "A manual scenario names its reason".

## 5. Pilots: `client-v2-custom-rpcs` and `client-v2-build-server-endpoint`

- [ ] 5.1 Rewrite every THEN clause, and every AND after a THEN, in `openspec/specs/client-v2-custom-rpcs/spec.md`
  to start with a verb, without changing what it asserts. Give each of its 20 tested scenarios' tests a `test.step`
  per clause, titled with the rewritten clauses, and keep the test titles. All 20 are end-to-end, in
  `client-v2/e2e/client-v2-custom-rpcs.e2e.spec.ts`; no vitest file cites the capability. Regenerate
  `openspec/specs/client-v2-custom-rpcs/tests.md`. Depends on 2.2 and 3.1. Verify: `yarn gates:check` reports no
  uncovered scenario, no missing clause, and no listed first word for `client-v2-custom-rpcs`;
  `yarn test-e2e e2e/client-v2-custom-rpcs.e2e.spec.ts` passes. Ticket to file.
- [ ] 5.2 Remove the `client-v2-custom-rpcs` lines from `.claude/skills/quality-gates/excluded.txt`. Depends on 5.1.
  Verify: the `checks` job passes; renaming one `client-v2-custom-rpcs` step locally makes `yarn gates:check` exit
  with an error. Ticket to file.
- [ ] 5.3 Pilot the vitest and node forms on `client-v2-build-server-endpoint`, whose 6 scenarios are all
  `(manual)`. Rewrite the assertion clauses of `openspec/specs/client-v2-build-server-endpoint/spec.md` as 5.1 does.
  A WHEN may be reworded to the condition the integration test reproduces, again without changing what the scenario
  asserts: for "A fresh
  checkout", `REACT_APP_SERVER_URL` unset and an empty stored profile replace `yarn dev` and a fresh profile. Write
  "A fresh checkout", "The variable is set", and "A stored choice without the variable", which
  `src/settings/server/default-endpoint.ts`, `src/settings/server/server.test.ts`, and
  `src/settings/stored-endpoint.ts` cite in comments, in `src/settings/server/build-server-endpoint.test.ts` as
  `describe(<scenario>) > describe("WHEN ...") > it("THEN ...")` (design.md, decision 1). Convert the two flat
  `test()` cases of `scripts/server-url-gate.test.mjs`, "A preview build without the variable" and "A CI build", to
  that shape with `node:test` (integration, design.md, decision 4). Drop the `(manual)` mark of those five
  scenarios; "The sources are searched" (a search of the tracked tree) keeps it. Remove the scenario comments from the
  unit-level in-source blocks of `default-endpoint.ts` and `stored-endpoint.ts`, keeping their tests, and from
  `server.test.ts` once the new file checks that scenario. Remove any `client-v2-build-server-endpoint` lines from
  `.claude/skills/quality-gates/excluded.txt`, and regenerate
  `openspec/specs/client-v2-build-server-endpoint/tests.md`.
  - Depends on 2.2 and 3.1; may run beside 5.1 and 5.2. Verify: `yarn gates:check` reports nothing for the
    capability; `yarn test-unit src/settings/server/build-server-endpoint.test.ts` and
    `node --test scripts/server-url-gate.test.mjs` pass. Ticket to file.

## 6. Closing the change

- [ ] 6.1 In the archive PR, re-point the pointers 1.1 and 2.2 added from the change's delta to
  `openspec/specs/scenario-tests/spec.md`. Before deleting `tasks.md`, replace the `[tasks.md](tasks.md)` link in
  design.md, decision 11, with a permalink to `tasks.md` at its last commit (`client-v2/CLAUDE.md`, "Specs and
  changes", step 5). Run `yarn spec:tests` so the new capability gets its `tests.md`. Leave
  `.claude/skills/quality-gates/excluded.txt` without a `scenario-tests` line, so the capability that defines the
  gate passes it with every scenario tested or manual. Depends on every other task. Verify: `yarn spec:tests --check`,
  `yarn spec:validate`, and `yarn gates:check` report nothing for `scenario-tests` beyond its manual scenarios.
  Ticket to file.
