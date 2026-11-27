# Tasks

All four tasks land in one PR, in this order; [the plan](plans/1-architecture-check.md) holds their steps.

## 1. The architecture check

- [ ] 1.1 Move `parseExcluded` and the shrink-only comparison from `.claude/skills/quality-spec-coverage/scripts/spec-coverage.mjs`
  to `.claude/skills/quality-shared/scripts/exclude-list.mjs` with its test, the scenario coverage gate passing its
  `(manual)` keys as the allowed set (design.md, decision 7); verify with
  `node --test .claude/skills/quality-shared/scripts/exclude-list.test.mjs .claude/skills/quality-spec-coverage/scripts/spec-coverage.test.mjs`
  passing and `yarn spec:coverage` exiting 0 (ticket to file)
- [ ] 1.2 Add the gates `one-owner-per-concept`, `shared-has-no-domain`, `cohesive-module`, and `narrow-coupling` under
  `.agents/gates/architecture/` and regenerate `.agents/gates/INDEX.md`; verify with `make quality-lint-gates` exiting
  0 (ticket to file)
- [ ] 1.3 Add `.claude/skills/quality-architecture/scripts/architecture.mjs` with `concepts.json`, its test, and the
  exclude list it generates with `--update-excluded`, reporting the five findings of the `architecture-checks` spec
  and recording the coupling limit in design.md, decision 6; depends on 1.1; verify with `node --test` over
  `architecture.test.mjs` covering every scenario of the spec, and `yarn arch:check` exiting 0 (ticket to file)
- [ ] 1.4 Wire the check: the `arch:check` script and its place in `check` in `client-v2/package.json`, the
  "Architecture" step of the `checks` job in `.github/workflows/reusable-client-v2.yml`, the three
  `quality-architecture` targets of `Makefile.quality`, the `quality-architecture` skill, and a pointer from "Layers"
  in `client-v2/CLAUDE.md`; depends on 1.3; verify with `make help` listing the targets, `yarn run check` passing, and
  `yarn arch:check --base foundation/master` exiting 0 (ticket to file)

## Workflow follow-up

- Archive the change once a human says yes, in the PR that ticks its last task (`client-v2/CLAUDE.md`, "Specs and
  changes", step 5).
