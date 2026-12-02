# Proposal

## Why

`/sx:review-pr` launches the reviewers that the `## Review` section of `AGENTS.md` declares and classifies only the
lines that split into its five finding fields. `gates-review` printed `<path>:<line> | <gate id> | <weight> | ...`,
which `/sx:review-pr` lists as unparsed and never counts toward its verdict, so a 1.0 violation could not block the
merge there. A line number in a finding also points at the wrong line after the next edit.

## What Changes

- `gates-review` prints one finding per violation in the `/sx:review-pr` shape:
  `<path>: <symbol> | breaks <gate id> (weight <w>): <what is wrong> | <consequence> | <severity> | <fix direction>`,
  with no line number. The severity follows the weight: 0.2 and 0.4 a suggestion, 0.6 and 0.8 important, 1.0
  important with a sixth field `blocks: "A violation of a gate of weight 1.0 blocks the merge." (AGENTS.md)`, and
  critical at any weight for a concrete production failure.
- `gates-review` accepts either input: the gate text and changed-lines files of `/quality-gates`, or a review context
  and a rules bundle, where the gates arrive as the `.agents/gates/INDEX.md` block. It judges added lines only; under
  a review context, the `+` lines of `diff.patch` and the files under `new/`.
- The root `AGENTS.md` names `.agents/gates/INDEX.md` as the contract of `gates-review`, so `/sx:review-pr` bundles
  the gates, and states `A violation of a gate of weight 1.0 blocks the merge.`, the sentence the `blocks:` field
  quotes.
- `/quality-gates` reads the highest open weight from the `(weight <w>)` of each finding. It still blocks nothing.

User-visible consequence: none in the product. A contributor gets gate findings without line numbers, each with a
severity, and a 1.0 violation holds the `/sx:review-pr` verdict at not ready.

No slice under `features/` or `widgets/` changes, so no telemetry event is added, renamed, or removed, and no funnel
step's code is touched.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `quality-gates`: the `gates-review` output and inputs, and the routing of review through `AGENTS.md`.

## Impact

- Code: `.claude/agents/gates-review.md`, `.claude/skills/quality-gates/SKILL.md`, and `AGENTS.md`.
- `AGENTS.md` also gains the `Modules:` and `Spread:` lines of its `## Blast radius` section, so a review tool rates a
  pull request across more than three modules at least M. `.claude/skills/quality-gates/scripts/agents-md.test.mjs`
  checks them and the `## Review` sentence against the real file.
- Out of scope: the gate format, the linter, and the weight scale in `.agents/gates/README.md`; the rows that
  `scripts/changed-lines.sh` writes; `/sx:review-pr` itself, which lives in the sx plugin; Greptile, which reads the
  same `AGENTS.md` and `INDEX.md` and keeps its own output.
