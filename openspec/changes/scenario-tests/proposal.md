# Proposal

## Why

The scenario check of `yarn gates:check` finds a test titled `<capability>: <scenario>` and never reads what the test
does. A test can keep its title after the scenario's WHEN or THEN is reworded, and nothing reports the difference.
The rule itself, "Scenarios are the test plan", lives only in `client-v2/CLAUDE.md`, so no spec states it and no
requirement can be checked against it.

## What Changes

- **Rule.** A capability `scenario-tests` owns the rule that every scenario has a test or the `(manual)` mark, and the
  two levels a scenario is checked at: integration and end-to-end. A unit test cites no scenario.
- **Clause steps.** Each GIVEN, WHEN, THEN, and AND of a scenario is a titled step of its test. The steps nest, with
  one matching rule for Playwright, vitest, and `node --test`. A reworded clause is missing until its step is
  retitled, and a step whose clause the scenario does not hold is reported.
- **Clause wording.** An assertion clause (a THEN, or an AND after one) starts with a verb and holds no user action and
  no condition. A clause names the values its test uses, with no placeholder such as `{name}`. A script checks the
  first word and the placeholder, and review checks the rest.
- **Exclude list.** `.claude/skills/quality-gates/excluded.txt` names the scenarios of `openspec/specs/` that are not up
  to standard. CI fails on any other scenario with a finding, and on a line the base branch lacks, so the list only
  shrinks. The `quality-gates` capability holds the rules of the list and of its comparison with the base branch.
- **Manual scenarios.** Each `(manual)` mark a PR adds needs a reason in `manual.txt`. `yarn gates:check` prints how
  many marks have no reason, per capability.
- **`tests.md`.** Each capability gets a generated, committed file that names the test, the title, and the level of
  each clause. CI fails when the file is stale.
- **Skill.** `quality-spec-tests` holds the checker and writes the test of a listed scenario, or of a `(manual)` one
  without a reason.
- **Pointers.** `client-v2/CLAUDE.md` points at the spec instead of restating the rule. A `rules.specs` line in
  `openspec/config.yaml` gives the clause rules to every `/opsx:*` command. `jest/valid-title` accepts "unit",
  "integration", and "e2e" in a clause `describe` and a scenario `describe`.
- **Pilots.** `client-v2-custom-rpcs` proves the Playwright form, and `client-v2-build-server-endpoint` the vitest and
  `node --test` form. Each pilot rewrites its capability's clauses, converts its tests, and takes its lines off the
  exclude list.
- **Telemetry.** No slice under `features/` or `widgets/` changes. The change adds, renames, and removes no telemetry
  event, and touches no funnel step's code.

User-visible consequence: none in the product. A contributor sees which clause has no step, which step has no clause,
and which tests check a capability.

## Capabilities

### New Capabilities

- `scenario-tests`: how a spec scenario maps to a test, the test levels, the clause steps and their wording, the
  coverage report, the generated `tests.md`, the scenarios the exclude list names, the register of manual reasons, and
  the `quality-spec-tests` skill.

### Modified Capabilities

None by delta. `client-v2-unit-tests` keeps its requirements.

The pilots edit `openspec/specs/client-v2-custom-rpcs/spec.md` and
`openspec/specs/client-v2-build-server-endpoint/spec.md` directly, with no change of behaviour. `design.md`,
decision 12, says what a pilot may edit and why it uses no delta.

## Impact

- Checker: `.claude/skills/quality-spec-tests/`, `.claude/skills/quality-gates/`, the root `Makefile` and
  `Makefile.quality`, and a `tests.md` generator under `client-v2/scripts/`.
- Configuration: `client-v2/package.json` scripts, `client-v2/eslint.config.mjs`, `client-v2/CLAUDE.md`,
  `openspec/config.yaml`, and the `checks` job of `.github/workflows/reusable-client-v2.yml`.
- Pilot `client-v2-custom-rpcs`: its spec and `client-v2/e2e/client-v2-custom-rpcs.e2e.spec.ts`.
- Pilot `client-v2-build-server-endpoint`: its spec, `client-v2/scripts/server-url-gate.test.mjs`, an added
  `client-v2/src/settings/server/build-server-endpoint.test.ts`, and the scenario comments in `default-endpoint.ts`
  and `server.test.ts` beside it and in `client-v2/src/settings/stored-endpoint.ts`.
- Generated files: one `openspec/specs/<capability>/tests.md` per capability.
- Order: this proposal lands as a docs-only PR. The tasks follow in PRs of their own.

Out of scope:

- mutation testing (Stryker), until its support for vitest 5 is checked;
- a Gherkin runner;
- converting existing tests beyond the pilots and the tests `quality-spec-tests` writes;
- rewriting the clauses of a scenario on the exclude list;
- splitting a THEN that holds several assertions when its scenario leaves the list;
- a script that finds an action or a condition past a clause's first word, or compares a clause's values with its
  test's;
- a `tests.md` for a change's delta spec;
- any change to how unit tests are written.
