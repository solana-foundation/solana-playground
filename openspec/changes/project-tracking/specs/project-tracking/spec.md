# Spec Delta

## Purpose

**Area:** the Linear project of Solana Playground: its milestones, issue labels, issue priority, due dates, and
project updates (process).

A contributor reads from the project alone which piece of work comes first and which issue to take next.

## ADDED Requirements

### Requirement: Linear holds the order of the work

The Linear project SHALL be the only record of the order between pieces of work. A change's `tasks.md` SHALL order
only the steps inside one piece. An order agreed in Slack or a call SHALL take effect when the project shows it.

#### Scenario: An order agreed in Slack (manual)

- **WHEN** a contributor picks the next issue after the lead agreed in Slack to an order the overview does not show
- **THEN** takes the issue the order in the overview gives

### Requirement: A milestone is one complete piece of work

Each milestone SHALL name one outcome that can be finished. Its description SHALL hold a `Done when:` line and an
`Owner:` line. The owner answers questions about the milestone's scope. A milestone SHALL NOT name a product area or
a kind of work.

#### Scenario: A milestone for an outcome (manual)

- **WHEN** the lead creates a milestone
- **THEN** names an outcome in its title and states `Done when:` and `Owner:` in its description

#### Scenario: A product area proposed as a milestone (manual)

- **WHEN** someone proposes a milestone named for a product area, such as "Deploys"
- **THEN** gets no milestone, and the area label of its issues records it

### Requirement: A finished milestone stays finished

A milestone SHALL be finished when every issue in it is closed and a project update names it finished. A finished
milestone SHALL keep its issues and SHALL receive no new ones. Later work SHALL go to an open milestone that needs
it, or to none.

#### Scenario: The outcome is reached (manual)

- **WHEN** the lead or the deputy sees that a milestone's `Done when:` holds
- **THEN** moves each open issue in it to another milestone or to none
- **AND** posts a project update that names the milestone finished

#### Scenario: A follow-up to a finished milestone (manual)

- **WHEN** a review finds a follow-up to a finished milestone's work
- **THEN** files it with no milestone, or in an open milestone that needs it

### Requirement: The milestone order is the priority order

The open milestones SHALL stand in one strict order in the project overview, the most important first. No other
text SHALL copy that order. Only the lead or the deputy SHALL create, reorder, or finish a milestone.

#### Scenario: Reading the priorities (manual)

- **WHEN** a contributor opens the project overview
- **THEN** reads the open milestones from the most important to the least

#### Scenario: A contributor disagrees with the order (manual)

- **WHEN** a contributor thinks a milestone stands too low
- **THEN** raises it with the lead or the deputy and leaves the order as it is

### Requirement: The project description names the deputy

The project description SHALL name one deputy, who acts for the lead while the lead is away. It SHALL explain how to
read the project: the milestone order, the rule for the next issue, and the area labels. It SHALL hold no list of
milestones.

#### Scenario: The lead is away (manual)

- **WHEN** a contributor needs an unplanned issue agreed while the lead is away
- **THEN** finds the deputy's name in the project description

### Requirement: The next issue comes from the first milestone with work

A taker SHALL first take an open Urgent issue they can work on. Otherwise they SHALL take an unassigned issue from
the first open milestone that holds one they can work on. An issue with no milestone SHALL start only after the lead
or the deputy agrees, unless it is Urgent.

#### Scenario: Work is available in the first milestone (manual)

- **WHEN** the first milestone holds an unassigned issue a contributor can work on
- **THEN** the contributor takes an issue from the first milestone

#### Scenario: No suitable work in the first milestone (manual)

- **WHEN** the first milestone holds no unassigned issue a contributor can work on
- **THEN** the contributor takes one from the next milestone that holds one

#### Scenario: An Urgent issue in a later milestone (manual)

- **WHEN** the third milestone holds an open Urgent issue a contributor can work on
- **THEN** the contributor takes it before any issue of the first milestone

#### Scenario: An unplanned issue (manual)

- **WHEN** a contributor wants to start an issue that has no milestone and is not Urgent
- **THEN** asks the lead or the deputy first

### Requirement: Priority orders issues inside a milestone

Within one milestone, the highest-priority issue a taker can work on SHALL go first. Priority SHALL NOT rank an issue
above the issues of an earlier milestone, except Urgent. Urgent SHALL mark only an issue that stops production or
someone's work today. Anyone who finds such an issue SHALL set Urgent without asking the lead.

#### Scenario: A High issue in a later milestone (manual)

- **WHEN** a contributor picks between a High issue of the third milestone and a Medium issue of the first
- **THEN** takes the Medium issue first

#### Scenario: Two priorities in one milestone (manual)

- **WHEN** a contributor picks between a High and a Medium unassigned issue of the first milestone
- **THEN** takes the High issue first

#### Scenario: Production is broken (manual)

- **WHEN** a contributor or an agent finds that production does not serve users
- **THEN** sets the reporting issue to Urgent and starts it without waiting for the lead

### Requirement: An area label names the part of the product

The area labels SHALL be the `spg-` labels the project's "Labels" document lists as areas. An open issue SHALL carry
the area label of each part it changes. An issue that changes a part with no label SHALL name that part in its
description.

#### Scenario: An issue that changes two parts (manual)

- **WHEN** a person or an agent files an issue that changes two labelled parts
- **THEN** sets both area labels

#### Scenario: A part of the product without a label (manual)

- **WHEN** no area label names the part an issue changes
- **THEN** files the issue without one and names the part in its description

### Requirement: An origin label marks upstream work

An issue SHALL carry `spg-upstream` beside its area labels when it syncs work from the upstream repository,
contributes work back to it, or changes the fork's copy of the upstream build server. `spg-upstream` SHALL NOT count
as an area label.

#### Scenario: An upstream sync (manual)

- **WHEN** a person or an agent files an issue to bring an upstream change into the fork
- **THEN** sets `spg-upstream` and the area label of the part the change touches

#### Scenario: An issue in a milestone of upstream work (manual)

- **WHEN** an issue in a milestone that adopts upstream code neither syncs, contributes back, nor changes the build
  server
- **THEN** carries its area labels and no `spg-upstream`

### Requirement: Only the lead or the deputy decides on an area label

An `spg-` label SHALL be created only when the lead or the deputy decides so. It SHALL be a label of the team that
owns the project. It SHALL name a part of the product, carry a description, and be listed in the "Labels" document.

#### Scenario: A new area label (manual)

- **WHEN** the lead or the deputy decides that a part needs an `spg-` label
- **THEN** adds the team label `spg-<part>` with a description and lists it in the "Labels" document
- **AND** sets it on the open issues that name that part

#### Scenario: Someone else wants a label that does not exist (manual)

- **WHEN** anyone else judges that no `spg-` label fits an issue
- **THEN** creates no label

### Requirement: A kind of work uses a workspace label

A kind of work, such as a bug or technical debt, SHALL use a label the workspace already has. It SHALL NOT get an
`spg-` label or a milestone.

#### Scenario: A technical-debt issue (manual)

- **WHEN** a person or an agent files technical debt in the language server
- **THEN** sets the workspace's technical-debt label and `spg-lsp`

### Requirement: A project update records each change to the milestones

A project update SHALL record each milestone created, finished, or moved, with the reason. While the project is in
progress, an update SHALL be posted at least once a week. The lead posts it, or the deputy while the lead is away.
The weekly update SHALL count the open issues with no area label. It SHALL name each `spg-` label the "Labels"
document does not list.

#### Scenario: The order changes (manual)

- **WHEN** the lead moves a milestone
- **THEN** posts an update naming the milestone, both positions, and the reason

#### Scenario: The lead is away (manual)

- **WHEN** the weekly update is due and the lead is away
- **THEN** the deputy posts it

#### Scenario: The weekly check (manual)

- **WHEN** the author finds an `spg-` label the "Labels" document does not list
- **THEN** names the label in the update

### Requirement: A due date states an outside commitment

An issue SHALL carry a due date only when someone outside the team depends on that date. A planned finish SHALL be
the milestone's target date.

#### Scenario: A planned finish (manual)

- **WHEN** the lead plans when a piece of work finishes
- **THEN** sets the milestone's target date and no due date on its issues

#### Scenario: A date someone outside the team depends on (manual)

- **WHEN** someone outside the team needs an issue done by a stated date
- **THEN** sets that date as the issue's due date
