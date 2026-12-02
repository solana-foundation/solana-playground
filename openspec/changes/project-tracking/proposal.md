# Proposal

## Why

The order of work on Solana Playground was agreed in calls and written nowhere. Linear milestones named product
areas, which have no order and no end. Issue priority was defined against one release date. An issue outside every
milestone had no place in the plan. While the lead was away, nobody could read from Linear what to take next.

## What Changes

- A new capability `project-tracking` states how planned work is recorded in the Linear project.
- Linear holds the order between pieces of work. A change's `tasks.md` holds the steps inside one piece. An order
  agreed in Slack or a call takes effect when Linear shows it.
- A milestone is one piece of work that can finish. Its description states `Done when:` and `Owner:`.
- The order of the open milestones in the project overview is the priority order. Only the lead or the deputy
  changes it. The project description names the deputy.
- The next issue comes from the first open milestone with work for the taker. An issue with no milestone waits for
  the lead's or the deputy's agreement.
- Issue priority orders the issues of one milestone. Urgent marks an issue that stops production or someone's work
  today, and goes first wherever it sits.
- The product area is a team label `spg-<area>` in the multi-select group `spg`. The project's "Labels" document
  lists the areas, and the repository holds no copy.
- `spg-upstream` marks upstream syncs, contributions back, and changes to the fork's copy of the upstream build
  server. It is not an area label.
- The kind of work keeps its workspace label, such as `Bug` or `Tech Debt`.
- A weekly project update records each milestone change and checks the labels.
- An issue carries a due date only when someone outside the team depends on it.
- `openspec/config.yaml` accepts `process` as a layer of the `**Area:**` line.
- The root `AGENTS.md` gains a `## Project tracking` section that points agents at the spec and the "Labels"
  document.
- Telemetry: no slice under `features/` or `widgets/` changes, and no event changes.

User-visible consequence: none in the product. A contributor reads the plan from the project overview.

## Capabilities

### New Capabilities

- `project-tracking`: milestones and their order, the next issue, priority, due dates, labels, the deputy, and
  project updates.

### Modified Capabilities

None.

## Impact

- Linear: the rules govern the project's milestones, labels, priority, due dates, description, and updates. No task
  of this change edits Linear.
- Repository: `openspec/config.yaml` and one section of the root `AGENTS.md`. No code under `client-v2/`, `server/`,
  or `wasm/` changes.
- Order: one docs-only PR. Nothing in the repository waits for Linear.
- Out of scope: moving existing issues, milestones, views, and due dates to these rules; other projects; splitting
  the work into several projects or an initiative; cycles and estimates; a check through Linear's API; Slack
  automation.
