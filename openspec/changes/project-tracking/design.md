# Design

## Context

See [proposal.md](proposal.md), "Why". The facts below were read on 23 Nov 2026 unless marked otherwise.

- A workspace label is shared by every team of the workspace.
- [Members and roles](https://linear.app/docs/members-roles): a team's owners decide who edits the team's labels. A
  guest works inside its teams but cannot open settings or see initiatives and workspace views.
- [Project milestones](https://linear.app/docs/project-milestones): a milestone has a description and a target date.
  It shows completion as a percentage, is reordered by dragging, and converts into a project.
- [Issue labels](https://linear.app/docs/labels): a single-select group allows one label per issue. A workspace
  label created with a team label's name offers to absorb the team label. A label's description shows on hover.
- [Updates](https://linear.app/docs/initiative-and-project-updates): a project update has a health and a text. It
  shows in the Updates tab and can post to a Slack channel.
- [Claude Code memory](https://code.claude.com/docs/en/memory): where a `CLAUDE.md` exists, Claude Code reads
  `AGENTS.md` only through an `@AGENTS.md` import.
- At foundation `master` `9eda879d1`, the root `CLAUDE.md` imports the root `AGENTS.md`.
- Read from Linear on 30 Nov 2026: the `spg-` labels sit in the multi-select group `spg`. The project's "Labels"
  document lists them.

## Goals / Non-Goals

**Goals:**

- A contributor reads the priority order from one place while the lead is away.
- The order has one copy, so no stale copy contradicts it.
- An issue's product area outlives the piece of work it belonged to.
- The rules name no team and no issue, so a fork keeps them.

**Non-Goals:**

- Enforcing the rules with a script or an automation. The weekly update checks the labels.
- Changing how issues are written, their statuses, or the pull request flow.
- Naming the pieces of work or their order. The lead decides both in Linear.
- Moving existing issues and milestones to these rules.

## Decisions

### 1. One project, one milestone per piece of work

The work stays in one project, and each piece of work is a milestone. A piece that outgrows a milestone converts into
a project later.

- A project per piece under an initiative: rejected. A guest cannot see initiatives, and each project needs its own
  weekly update.
- A ranked list in Slack: rejected. An issue would have no link to its rank.

### 2. The drag order of the milestones is the only copy of the order

The project description explains how to read the project and lists no milestones.

- A rank number in each milestone name: rejected. Each reorder renames several milestones.
- A ranked list in the description: rejected. It is a second copy that goes stale.
- Now, Next, and Later buckets: rejected. A strict order with the next-issue rule already focuses the work.

### 3. The product area is a team label `spg-<area>` in the multi-select group `spg`

The `spg-` prefix is part of the name, because a group's name is not. A plain name such as `infra` would collide
with other products' workspace labels. A team label stays out of other teams' pickers. The group is multi-select, so
an issue that changes two parts shows in a view of either. Only the lead or the deputy adds a label, so one part
never gets two names.

- A single-select group: rejected. An issue that changes two parts would show under one.
- Another product's label group: rejected. Its labels describe that product.
- A label per piece of work: rejected. The milestone records the piece, and the area must outlive it.

### 4. The list of area labels lives in the tracker

The team's labels and the project's "Labels" document are the list. The repository holds no copy. The areas started
from the old milestones that named product areas.

`spg-upstream` is the one label of the group that is not an area. It marks upstream syncs, contributions back, and
changes to the fork's copy of the upstream build server. The next sync has to keep such a change. An issue in a
milestone of upstream work that does none of these carries only its area labels, because the milestone already
records the piece of work.

- A label table in this design: rejected. It drifts, and a fork inherits names it lacks.
- Labels named after parts of the code: rejected. The team already plans by the areas its milestones named.

### 5. A kind of work keeps its workspace label

Bugs, technical debt, and audit work use the workspace's labels. A workspace view then lists one kind of work across
products.

### 6. An issue with no milestone is unplanned

Review follow-ups and small bugs often belong to no piece of work. Their area label finds them when the next piece is
planned. A milestone created only to hold them would name no outcome.

### 7. Priority orders inside a milestone, Urgent goes first, and a due date is an outside commitment

The milestone order ranks the pieces, so priority ranks issues inside one. Urgent crosses milestones, and anyone sets
it, because whoever sees production fail should not wait. A due date would be a second planned finish beside the
milestone's target date. A past due date also signals an urgency the order does not give.

### 8. Project updates carry what the overview cannot show

Linear shows a milestone's completion only as a percentage, so an update names it finished. The same update records
created and moved milestones. A weekly update makes a missed week visible in the Updates tab.

- An update only when milestones change: rejected. A quiet week looks the same as a week nobody checked.

### 9. Agents find the rules through the root `AGENTS.md`

A `## Project tracking` section of the root `AGENTS.md` links the spec and names the "Labels" document. The root
`CLAUDE.md` imports `AGENTS.md`, so Claude Code and other agents read one reviewed copy. The section names no team
and no project.

- A copy in `.claude/rules/`: rejected. Two copies drift.
- A paragraph in `CLAUDE.md` only: rejected. Other agents read `AGENTS.md`.
- Claude Code's auto memory in the repository: rejected. Its path must be absolute, and it holds unreviewed private
  notes.

## Risks / Trade-offs

- [The "Labels" document and the labels drift] → the weekly update names each unlisted `spg-` label.
- [Nobody maintains the order] → the weekly update is required, and a gap shows in the Updates tab.
- [An agent files by old habits] → the root `AGENTS.md` points it at the spec.
- [No area label fits an issue] → the issue names the part in its description, and no label is created.
- [The import loads all of `AGENTS.md` into every session] → the section is a few lines.
- [A milestone has no owner field] → the owner is a description line and cannot be filtered on.

## Migration Plan

None in this repository. The team moves its issues and milestones on its own plan. The labels and the "Labels"
document already exist.

## Open Questions

- Is a Slack channel selected for the project's updates? If not, the author pastes the update's link.
