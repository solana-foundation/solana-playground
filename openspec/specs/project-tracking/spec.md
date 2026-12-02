# project-tracking Specification

## Purpose

**Area:** the Linear project of Solana Playground: its milestones, issue labels, due dates, and project updates
(process).

A contributor reads from the project what each milestone delivers and by when, and which part of the product an
issue changes.

## Requirements

### Requirement: A milestone is one deliverable

Each milestone SHALL be one deliverable with a target date and a complete scope. Its description SHALL hold a line
that starts with `Done when:` and states the scope. A milestone SHALL NOT name a product area or a kind of work.

#### Scenario: A milestone for a deliverable (manual)

- **WHEN** the lead creates a milestone
- **THEN** names the deliverable in its title, sets a target date, and states `Done when:` in its description

#### Scenario: A product area proposed as a milestone (manual)

- **WHEN** someone proposes a milestone named for a product area, such as "Deploys"
- **THEN** gets no milestone, and the area label of its issues records it

### Requirement: The project description names the deputy

The project description SHALL name one deputy, who acts for the lead while the lead is away.

#### Scenario: The lead is away (manual)

- **WHEN** a contributor needs a decision of the lead while the lead is away
- **THEN** finds the deputy's name in the project description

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

### Requirement: Automation files issues from the team's templates

An agent or an automation that files an issue SHALL apply the team's issue template for its kind of work, such as a
feature or a bug. The issue SHALL stay in the project of Solana Playground, whatever project the template sets.

#### Scenario: An agent files a bug (manual)

- **WHEN** an agent files a bug in the project
- **THEN** applies the team's bug template and keeps the issue in the project

### Requirement: A project update records each change to the milestones

A project update SHALL record each milestone created, finished, or given a new target date, with the reason. While
the project is in progress, an update SHALL be posted at least once a week. The lead posts it, or the deputy while
the lead is away. The weekly update SHALL count the open issues with no area label. It SHALL name each `spg-` label
the "Labels" document does not list.

#### Scenario: A target date moves (manual)

- **WHEN** the lead gives a milestone a new target date
- **THEN** posts an update naming the milestone, both dates, and the reason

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

- **WHEN** the lead plans when a deliverable finishes
- **THEN** sets the milestone's target date and no due date on its issues

#### Scenario: A date someone outside the team depends on (manual)

- **WHEN** someone outside the team needs an issue done by a stated date
- **THEN** sets that date as the issue's due date
