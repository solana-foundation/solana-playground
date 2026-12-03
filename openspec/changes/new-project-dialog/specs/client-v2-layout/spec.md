# Spec Delta

## MODIFIED Requirements

### Requirement: The project name says what is wrong under the field

The New project dialog SHALL be a short form: its title, the "Start" radio
list, then a "Name" row with its label, and Create in the footer. A
message about the project name SHALL show under the name field, linked to it
with `aria-describedby`, and SHALL name the rule ("Use letters, numbers,
spaces, - or \_."); showing it SHALL move nothing above it. The field SHALL be
marked invalid with a red edge while the message shows. A valid name SHALL
get no edge of its own: the field stays quiet while the name is fine.
Whether a name is taken SHALL still be checked on Create only, and typing
SHALL clear the message.

#### Scenario: An invalid name (manual)

- **WHEN** a user types `my.project` and presses Create
- **THEN** the message "Use letters, numbers, spaces, - or \_." shows under the
  name field, the field is `aria-invalid` and described by the message, and
  no project is created

#### Scenario: A valid name (manual)

- **WHEN** a user types `my-project`
- **THEN** no message shows and the field has no red or green edge

#### Scenario: An empty name (manual)

- **WHEN** the name field is empty
- **THEN** it takes the placeholder and has no red edge

## REMOVED Requirements

### Requirement: A new project starts from Anchor or Native

**Reason**: Start from scratch's "Framework" row is replaced by the New
project dialog's "Start" list.

**Migration**: "The New project dialog offers three starts" holds the
offered frameworks and their order.

## ADDED Requirements

### Requirement: New project opens as a dialog

The "New project" navigation button, Home's New project tile and a "New
project" button on the `/new` page SHALL open a modal dialog titled "New
project". Below 768 px the dialog SHALL fill the screen. The `/new` page
SHALL keep Import from GitHub, Tutorials and Programs, and SHALL NOT hold a
Framework row. Escape and the close button SHALL close the dialog and
create nothing.

#### Scenario: Opening from the navigation

- **WHEN** a user presses "New project" in the navigation
- **THEN** a dialog named "New project" opens

#### Scenario: The /new page

- **WHEN** a user opens `/new`
- **THEN** it shows a "New project" button, Import from GitHub, Tutorials and
  Programs, and no "Framework" radio group

#### Scenario: Closing without a project

- **WHEN** a user opens the dialog and presses Escape
- **THEN** the dialog closes and no project is created

### Requirement: The New project dialog offers three starts

The dialog SHALL offer a radio group named "Start" with the radios Anchor,
Native and TypeScript client, in that order, Anchor checked when it opens.
Create SHALL read "Create <start> project". Anchor and Native SHALL create a
project from the framework's starter. TypeScript client SHALL create a
project with no program. A "Follow a tutorial" button SHALL sit under the
radio group, outside it. Pressing it SHALL close the dialog and open
`/tutorials`.

#### Scenario: The three starts

- **WHEN** a user opens the dialog
- **THEN** the "Start" radio group holds Anchor, Native and TypeScript
  client, in that order, Anchor checked
- **AND** the primary button reads "Create Anchor project"

#### Scenario: Creating a Native project

- **WHEN** a user picks Native, leaves the name empty and presses Create
- **THEN** a project named "native-project" is made from Native's starter and
  the dialog closes

#### Scenario: Creating a TypeScript client

- **WHEN** a user picks TypeScript client and presses Create
- **THEN** a project with no program opens, labelled "Client project"

#### Scenario: Following a tutorial

- **WHEN** a user presses "Follow a tutorial"
- **THEN** the dialog closes and `/tutorials` opens

### Requirement: The New project dialog names the framework's version

The dialog SHALL list the chosen framework's versions newest first, the
newest chosen. No version SHALL be labelled "latest". One version SHALL show
as text, "<framework> <version>". More SHALL show as a select named
"Version". From 768 px it SHALL
sit in the footer beside Create, below that under the radio list. A start
with no versions SHALL show none. The project SHALL be made from the chosen
version.

#### Scenario: Anchor's one version

- **WHEN** a user opens the dialog with Anchor checked
- **THEN** the footer reads "Anchor 1.1.2" and no "Version" select shows

#### Scenario: A framework with two versions

- **WHEN** the dialog is given a framework with the versions `1.0.0` and
  `1.1.2`
- **THEN** a "Version" select offers `1.1.2` then `1.0.0`, with `1.1.2`
  chosen

#### Scenario: A start with no version

- **WHEN** a user picks TypeScript client
- **THEN** no version shows

### Requirement: The New project dialog is measured

New project SHALL send `new_project_dialog_opened` with `entry` (`nav`,
`home`, `new_page`) on open; `new_project_started` on create, or
`new_project_start_failed` on failure, each with `framework` (`Anchor`,
`Native`, `TypeScript client`) and `version` (omitted with none); and
`new_project_tutorial_chosen`, with no parameter, on "Follow a tutorial".

#### Scenario: Creating an Anchor project is measured

- **WHEN** a user opens the dialog from the navigation and presses "Create
  Anchor project"
- **THEN** `new_project_dialog_opened` is sent with `entry` `nav`, then
  `new_project_started` with `framework` `Anchor` and `version` `1.1.2`

#### Scenario: A client project is measured

- **WHEN** a user creates a TypeScript client
- **THEN** `new_project_started` is sent with `framework` `TypeScript client`
  and no `version`

#### Scenario: Following a tutorial is measured

- **WHEN** a user presses "Follow a tutorial"
- **THEN** `new_project_tutorial_chosen` is sent
