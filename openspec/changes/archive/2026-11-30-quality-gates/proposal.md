# Proposal

## Why

Review rules for this repository live in prose (`CLAUDE.md`, `client-v2/CLAUDE.md`), and nothing says how much a
broken rule costs, so one reviewer blocks a PR on a finding another lets pass. A gate states one checkable rule with
a weight, so every reviewer, human, agent, or Greptile, reads the same rule and the same cost of keeping a violation.

The browser suite also runs on every push to a draft pull request, though a draft is not asking for a merge; each run
costs the full Playwright matrix.

## What Changes

- A gate is one Markdown file under `.agents/gates/<topic>/<name>.md`: YAML frontmatter with `weight` and `test`,
  the rule in one or two sentences, and optional `Fails:` and `Passes:` lines. Its id is the path without `.md`.
  `.agents/gates/README.md` states the format and the weight scale: 0.2, 0.4, 0.6, 0.8, and 1.0, from "acceptable,
  noted" to "blocks the merge". A 1.0 gate needs a test other than `judgement`. The first gate is
  `writing/restates-code` (0.8).
- A linter, `.claude/skills/quality-gates/scripts/lint-gates.mjs`, rejects a gate outside a topic folder, a weight
  off the scale, a missing `test`, and a 1.0 gate settled by `judgement`. It also generates
  `.agents/gates/INDEX.md`, every gate in one file, and fails while that file is stale. `make quality-lint-gates`
  runs it.
- A `gates-review` agent (`.claude/agents/gates-review.md`) checks changed lines against the gate text and prints one
  line per violation with the gate id and weight. It is read-only.
- A `/quality-gates` skill (`.claude/skills/quality-gates/SKILL.md`) resolves the base, reads the gates at the merge
  base so a PR cannot weaken the gates that judge it, collects the changed lines (a PR, named files, or a draft text),
  runs `gates-review`, and prints a summary line with the highest open weight. It reports only.
- A root `AGENTS.md` names `gates-review` under `## Review`, run on every PR except paths under `client/`,
  `server/`, and `wasm/` and `chore(upstream): sync` PRs, and gives `.agents/gates/**` the blast radius tier L. The
  root `CLAUDE.md` imports it.
- `greptile.json` adds `AGENTS.md`, `.agents/gates/README.md`, and `.agents/gates/INDEX.md` to `customContext.files`,
  so Greptile reviews against the same gates.
- `client-v2.yml` skips the browser suite (`e2e`, `e2e-key-origin`, `e2e-report`) on a draft pull request and runs it
  when the pull request is marked ready for review; the `gate` job of `reusable-client-v2.yml` accepts those three
  jobs as skipped only then.

User-visible consequence: none in the product. A contributor gets gate findings, each with an id and a weight, from
`/quality-gates`, from a review tool that reads `AGENTS.md`, and from Greptile; a draft pull request shows a green
`client-v2` check without a browser run, and the browser suite runs once the draft is marked ready.

No slice under `features/` or `widgets/` changes, so no telemetry event is added, renamed, or removed, and no funnel
step's code is touched.

## Capabilities

### New Capabilities

- `quality-gates`: the weighted gate format and scale, the gates linter and the generated index, the `gates-review`
  agent, the `/quality-gates` skill, and the routing of review through `AGENTS.md` and `greptile.json`.

### Modified Capabilities

- `client-v2-build`: "Default paths build the real wasm packages" gains the draft pull request exception to the
  rule that a skipped required job fails the workflow.

## Impact

- Code: `.agents/gates/` (`README.md`, `INDEX.md`, `writing/restates-code.md`), `.claude/agents/gates-review.md`,
  `.claude/skills/quality-gates/` (`SKILL.md`, `scripts/lint-gates.mjs` and its test, `scripts/changed-lines.sh`),
  `AGENTS.md`, `CLAUDE.md`, `Makefile.quality`, `greptile.json`, `.github/workflows/client-v2.yml`, and
  `.github/workflows/reusable-client-v2.yml`.
- Out of scope: a gate that a CI job enforces (gates are read by reviewers, and `/quality-gates` blocks nothing);
  gates for `client/`, `server/`, and `wasm/`, which are upstream's; a score that sums violations; moving the rules
  of `client-v2/CLAUDE.md` into gates; skipping any job other than the browser suite on a draft.
