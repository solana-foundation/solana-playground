# Design

## Context

See [proposal.md](proposal.md), "Why".

- At foundation `master` `9eda879d1`, the root `CLAUDE.md` imports the root `AGENTS.md`.
- Read from Linear on 30 Nov 2026: the `spg-` labels sit in the multi-select group `spg`. The project's "Labels"
  document lists them.
- Read from Linear on 2 Dec 2026: the team has an issue template for a feature and one for a bug. Each sets the
  kind-of-work label, a set of description sections, and a project.

## Goals / Non-Goals

**Goals:**

- A contributor reads what each milestone delivers and by when.
- An issue's product area outlives the milestone it belonged to.
- The rules name no team and no issue, so a fork keeps them.

**Non-Goals:**

- Ordering milestones or issues, choosing the next issue, and defining issue priority.
- Enforcing the rules with a script or an automation. The weekly update checks the labels.
- Changing how issues are written, their statuses, or the pull request flow.
- Moving existing issues and milestones to these rules.

## Decisions

### 1. A milestone is a deliverable with a date and a complete scope

A milestone ends, so it can carry a target date and a `Done when:` scope. A product area never ends, so it becomes a
label instead. A deliverable that outgrows a milestone converts into a project later.

- A project per deliverable under an initiative: rejected. A guest cannot see initiatives, and each project needs
  its own weekly update.

### 2. The product area is a team label `spg-<area>` in the multi-select group `spg`

The `spg-` prefix is part of the name, because a group's name is not. A plain name such as `infra` would collide
with other products' workspace labels. A team label stays out of other teams' pickers. The group is multi-select, so
an issue that changes two parts shows in a view of either. Only the lead or the deputy adds a label, so one part
never gets two names.

- A single-select group: rejected. An issue that changes two parts would show under one.
- Another product's label group: rejected. Its labels describe that product.
- A label per deliverable: rejected. The milestone records the deliverable, and the area must outlive it.

### 3. The list of area labels lives in the tracker

The team's labels and the project's "Labels" document are the list. The repository holds no copy. The areas started
from the old milestones that named product areas.

`spg-upstream` is the one label of the group that is not an area. It marks upstream syncs, contributions back, and
changes to the fork's copy of the upstream build server. The next sync has to keep such a change. An issue in a
milestone of upstream work that does none of these carries only its area labels, because the milestone already
records the deliverable.

- A label table in this design: rejected. It drifts, and a fork inherits names it lacks.
- Labels named after parts of the code: rejected. The team already plans by the areas its milestones named.

### 4. A kind of work keeps its workspace label

Bugs, technical debt, and audit work use the workspace's labels. A workspace view then lists one kind of work across
products.

### 5. Automation files issues from the team's templates

A template sets the kind-of-work label and the description sections, so an issue an agent files reads like one a
person files. A template may set another project of the team, so the issue keeps this project.

- A body shape defined in this spec: rejected. It would be a second copy of the template.

### 6. A due date is an outside commitment

The milestone's target date is the planned finish. A due date on its issues would be a second planned finish that
drifts from the first.

### 7. Project updates carry what the overview cannot show

Linear shows a milestone's completion only as a percentage, so an update names it finished. The same update records
a created milestone and a moved target date. A weekly update makes a missed week visible in the Updates tab.

- An update only when milestones change: rejected. A quiet week looks the same as a week nobody checked.

### 8. Agents find the rules through the root `AGENTS.md`

A `## Project tracking` section of the root `AGENTS.md` links the spec and names the "Labels" document. The root
`CLAUDE.md` imports `AGENTS.md`, so Claude Code and other agents read one reviewed copy. The section names no team
and no project.

- A copy in `.claude/rules/`: rejected. Two copies drift.
- A paragraph in `CLAUDE.md` only: rejected. Other agents read `AGENTS.md`.
- Claude Code's auto memory in the repository: rejected. Its path must be absolute, and it holds unreviewed private
  notes.

## Risks / Trade-offs

- [The "Labels" document and the labels drift] → the weekly update names each unlisted `spg-` label.
- [An agent files by old habits] → the root `AGENTS.md` points it at the spec.
- [No area label fits an issue] → the issue names the part in its description, and no label is created.
- [The import loads all of `AGENTS.md` into every session] → the section is a few lines.

## Migration Plan

None in this repository. The team moves its issues and milestones on its own plan. The labels and the "Labels"
document already exist.

## Open Questions

- Is a Slack channel selected for the project's updates? If not, the author pastes the update's link.
