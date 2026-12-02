# Tasks

Both tasks land in one docs-only PR, 1.1 before 1.2. Neither waits for changes in Linear.

## 1. The rule lands in the repository

- [ ] 1.1 Add `process` to the layers of the `**Area:**` rule under `rules.specs` in `openspec/config.yaml`. Verify
  that `yarn spec:validate` passes and `openspec instructions specs --change project-tracking --json` lists
  `process`. Ticket to file.
- [ ] 1.2 Add a `## Project tracking` section to the root `AGENTS.md` (design.md, decision 9). It applies before an
  agent files, takes, relabels, re-prioritises, or moves an issue, or creates a milestone or a label. It links the
  spec as a relative path and sends the agent to the project's "Labels" document. It names no team, project, or
  URL, and restates no requirement or label. Verify that the link resolves, and that a fresh Claude Code session
  asked which rules apply before filing an issue names the spec and the "Labels" document. Depends on 1.1. Ticket
  to file.

## Workflow follow-up

- The PR of 1.1 and 1.2 asks whether to archive the change, as `client-v2/CLAUDE.md`, "Specs and changes", says.
- The link in 1.2 points at `openspec/changes/project-tracking/specs/project-tracking/spec.md`. The PR that
  archives the change re-points it to `openspec/specs/project-tracking/spec.md`.
