# Proposal

## Why

Linear milestones on Solana Playground named product areas, which have no end and no date. A planned finish lived in
each issue's due date, so one plan had many dates. Once a milestone ended, nothing recorded which part of the product
its issues changed.

## What Changes

- A new capability `project-tracking` states how planned work is recorded in the Linear project.
- A milestone is one deliverable with a target date and a complete scope. Its description states `Done when:`.
- The product area is a team label `spg-<area>` in the multi-select group `spg`. The project's "Labels" document
  lists the areas, and the repository holds no copy.
- `spg-upstream` marks upstream syncs, contributions back, and changes to the fork's copy of the upstream build
  server. It is not an area label.
- The kind of work keeps its workspace label, such as `Bug` or `Tech Debt`.
- An agent or an automation files an issue from the team's issue template for its kind of work, and keeps the issue
  in the project.
- The project description names a deputy, who acts for the lead while the lead is away.
- A weekly project update records each milestone change and checks the labels.
- An issue carries a due date only when someone outside the team depends on it.
- `openspec/config.yaml` accepts `process` as a layer of the `**Area:**` line.
- The root `AGENTS.md` gains a `## Project tracking` section that points agents at the spec and the "Labels"
  document.
- Telemetry: no slice under `features/` or `widgets/` changes, and no event changes.

User-visible consequence: none in the product. A contributor reads each deliverable and its date from the project.

## Capabilities

### New Capabilities

- `project-tracking`: milestones as deliverables, labels, due dates, the deputy, and project updates.

### Modified Capabilities

None.

## Impact

- Linear: the rules govern the project's milestones, labels, due dates, description, and updates. No task of this
  change edits Linear.
- Repository: `openspec/config.yaml` and one section of the root `AGENTS.md`. No code under `client-v2/`, `server/`,
  or `wasm/` changes.
- Order: one docs-only PR. Nothing in the repository waits for Linear.
- Out of scope: the order of milestones and of issues, how a contributor picks the next issue, and issue priority;
  moving existing issues, milestones, views, and due dates to these rules; other projects; an initiative or several
  projects; cycles and estimates; a check through Linear's API; Slack automation.
