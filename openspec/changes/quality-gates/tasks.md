# Tasks

Every task landed in #223, which adds this change. The groups may run at the same time.

## 1. Gates and their linter

- [x] 1.1 Add `.agents/gates/README.md` with the gate format and the weight scale, and the first gate,
  `.agents/gates/writing/restates-code.md` (0.8, `judgement`); verify with `make quality-lint-gates` exiting 0
  (#223, ticket to file)
- [x] 1.2 Add `.claude/skills/quality-gates/scripts/lint-gates.mjs`, which rejects a gate outside a topic folder, a
  weight off the scale, a missing `test`, and a 1.0 gate settled by `judgement`, writes `.agents/gates/INDEX.md` with
  `--write-index`, and fails on a stale index; add the `quality-lint-gates` target to `Makefile.quality`; depends on
  1.1; verify with `node --test .claude/skills/quality-gates/scripts/lint-gates.test.mjs` covering each rejection and
  the stale index (#223, ticket to file)

## 2. The reviewer and the skill

- [x] 2.1 Add the `gates-review` agent, `.claude/agents/gates-review.md`, with `Read`, `Grep`, and `Glob` only,
  judging the rows of a changed-lines file against a gate text and printing one line per violation or
  `no violations`; verify by a `/quality-gates` run on this branch printing findings in that format (#223, ticket to
  file)
- [x] 2.2 Add the `/quality-gates` skill, `.claude/skills/quality-gates/SKILL.md`, and
  `scripts/changed-lines.sh`: resolve the base on the foundation remote, stop on an upstream sync range, read the
  gates at the merge base (the working tree when the base has none), collect the lines of a PR, named files, or a
  draft without `client/`, `server/`, and `wasm/`, run `gates-review`, and print the summary line; depends on 1.2 and
  2.1; verify by a `/quality-gates` run on this branch printing
  `gates read from the working tree: none on <base> yet` and the summary line (#223, ticket to file)

## 3. Routing review to the gates

- [x] 3.1 Add the root `AGENTS.md` with `gates-review` under `## Review` and `.agents/gates/**` at tier L under
  `## Blast radius`, import it from the root `CLAUDE.md` with `@AGENTS.md`, and add `AGENTS.md`,
  `.agents/gates/README.md`, and `.agents/gates/INDEX.md` to `customContext.files` in `greptile.json`; depends on 1.2;
  verify that `greptile.json` parses as JSON and that a review tool reading `AGENTS.md` runs `gates-review` on this
  branch (#223, ticket to file)

## 4. Drafts skip the browser suite

- [x] 4.1 Add the `e2e` input to `.github/workflows/reusable-client-v2.yml`, skip `e2e`, `e2e-key-origin`, and
  `e2e-report` when it is `false`, and make the `gate` job expect those three skipped then and every other job
  successful; in `.github/workflows/client-v2.yml`, pass `e2e: false` on a draft pull request and add
  `ready_for_review` to the `pull_request` types; verify on #223 that a draft run skips the three jobs with a green
  `gate` job, and that marking it ready runs them (#223, ticket to file)

## Workflow follow-up

- Archive the change once a human says yes (`client-v2/CLAUDE.md`, "Specs and changes", step 5); until then the PR
  description says `OpenSpec: quality-gates stays open (<who answered>, <date>)`.
