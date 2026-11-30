# Design

## Context

See [proposal.md](proposal.md), "Why". The facts below were read on the branch that lands this change.

- Greptile's `customContext.files` in `greptile.json` takes one file per entry.
- Review tools that read a repository's `AGENTS.md` take their reviewers from its `## Review` section and their
  blast radius rows from `## Blast radius`. The root `CLAUDE.md` loads `AGENTS.md` through an `@AGENTS.md` line.
- A called workflow whose jobs were skipped still concludes `success`, so `reusable-client-v2.yml` ends in a `gate`
  job that checks each required job's result.
- Claude Code replaces `$0`, `$1`, and the like in a `SKILL.md` with the skill's arguments, so shell that needs
  positional parameters cannot sit in the skill text.

## Goals / Non-Goals

**Goals:**

- One gate text that the `gates-review` agent, `/quality-gates`, and Greptile all read.
- A pull request is judged by the gates of its base, not by gates it edits itself.

**Non-Goals:**

- Enforcing gates in CI. The linter checks the gate files' format; whether a change breaks a gate is a reviewer's
  call, recorded in review.
- A gate for a rule another rule file already holds. A gate names no path, symbol, or tool of this repository, so
  the folder can move to another repository.

## Decisions

### 1. One file per gate, with a weight from a five-step scale

A gate file holds `weight` and `test` in frontmatter and the rule in one or two sentences. The weights are 0.2 to
1.0 in steps of 0.2, mapped to the sizes XS to XL and to what breaking the gate costs (`.agents/gates/README.md`).

Why one file per gate: a pull request that changes one rule changes one file, and the blast radius row for
`.agents/gates/**` covers every gate. Why a closed scale: a free number invites weights that differ by an amount no
reviewer can act on. Violations are never summed, because two suggestions do not make an important finding.

Alternative: rules in one Markdown list. Rejected: one weight per rule needs a structured field, and a list item has
none that a linter can read.

### 2. A 1.0 gate is settled by a test

A 1.0 gate blocks the merge, so it needs a `test` other than `judgement`: a quoted fragment, a grep, or a count. The
linter rejects a 1.0 gate settled by `judgement`.

Why: a blocking rule that two reviewers can read differently blocks one PR and passes the next.

### 3. A generated `INDEX.md` carries every gate to Greptile

`lint-gates.mjs --write-index` writes `.agents/gates/INDEX.md` from the gate files, and the linter fails while the
committed file differs from that output.

Why: Greptile takes one file per `customContext.files` entry, and an entry per gate would make every new gate a
`greptile.json` edit. Generating the file, and failing on a stale one, keeps it from drifting from the gate files.

### 4. `/quality-gates` reads the gates at the merge base

The skill reads each gate with `git show <merge-base>:<path>` and warns on a gate the range edits. On the PR that
adds the gates, the merge base has none, so it reads the working tree and says so.

Why: a PR that weakens a gate would otherwise pass the weakened gate. The edit takes effect for the PRs after it
merges.

### 5. The agent judges only changed lines and is read-only

`gates-review` has `Read`, `Grep`, and `Glob` only. It reads a gate text file and a changed-lines file
(`<path>\t<line>\t<text>` rows) and prints one line per violation.

Why: a finding on a line the PR did not touch belongs to another PR. A read-only agent can run from any review tool
without a risk of edits during review. The rows are written by `scripts/changed-lines.sh`, not by shell in
`SKILL.md`, because of the `$0` replacement (Context).

### 6. Drafts skip the browser suite, and `ready_for_review` runs it

`client-v2.yml` passes `e2e: false` to `reusable-client-v2.yml` on a draft pull request, which skips `e2e`,
`e2e-key-origin`, and `e2e-report`. The `gate` job then expects exactly those three skipped and every other job
successful. `ready_for_review` joins the `pull_request` types, so marking the draft ready runs the suite on the same
commit.

Why: the `gate` job exists to fail on a skipped job (Context), so the exception names the three jobs and the input
that skips them; any other skipped job still fails it.

Alternative: skip the whole workflow on drafts. Rejected: the `checks` and `build` jobs need no browser, and a draft
still gets their results.

## Risks / Trade-offs

- [A draft that is merged without being marked ready never runs the browser suite] → GitHub does not merge a draft
  pull request; it has to be marked ready first, which runs the suite.
- [A gate settled by `judgement` reads differently to different reviewers] → Only weights below 1.0 may use
  `judgement`, and each gate may carry `Fails:` and `Passes:` lines that fix its reading.
- [`gates-review` reports nothing a CI job enforces, so a violation can merge] → Intended: gates below 1.0 do not
  block, and blocking belongs to the review tool that reads `AGENTS.md`.
