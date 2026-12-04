# Spec Delta

## MODIFIED Requirements

### Requirement: The project name says what is wrong under the field

The New project dialog SHALL be a short form: its title, the "Start" radio
list, then a "Name" row with its label, and Create in the footer. A
message about the project name SHALL show under the name field, linked to it
with `aria-describedby`, and SHALL name the rule ("Use letters, numbers,
spaces, - or \_."). The dialog SHALL keep one line for the message under the
field. Showing the message SHALL neither move nor resize anything. The field SHALL be
marked invalid with a red edge while the message shows. A valid name SHALL
get no edge of its own: the field stays quiet while the name is fine.
Whether a name is taken SHALL be checked as the user types. The message about
a taken name SHALL stay when another start is picked. Typing a name no
project has SHALL clear the message.

#### Scenario: An invalid name

- **WHEN** a user types `my.project` and presses Create
- **THEN** the message "Use letters, numbers, spaces, - or \_." shows under the
  name field, the field is `aria-invalid` and described by the message, and
  no project is created

#### Scenario: The message moves nothing

- **WHEN** a user types `my.project` and presses Create on a 1920 px wide
  window
- **THEN** the message shows and the dialog keeps its place and its size

#### Scenario: A valid name

- **WHEN** a user types `my-project`
- **THEN** no message shows and the field has no red edge

#### Scenario: An empty name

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
project". In the phone layout the dialog SHALL fill the screen. The `/new` page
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

### Requirement: The New project dialog fits a short window

In the desktop and tablet layouts the dialog SHALL be no taller than the
window. Its title, its
close button and Create SHALL stay in view. The part above the Name field
SHALL scroll.

#### Scenario: The dialog fits a short window

- **WHEN** a user opens the dialog in a 1280 by 400 px window
- **THEN** the title, the close button and Create lie inside the window
- **AND** nothing covers Create

### Requirement: The New project dialog keeps Name and Create above a phone's keyboard

In the phone layout the dialog SHALL fill the part of the screen the user
sees, in
height and in width. The dialog SHALL keep filling that part after an
on-screen keyboard opens and after a zoom. The Name field SHALL sit at the
foot of the dialog, with Create directly under it. The "Start" label, the
list, the version, and "Follow a tutorial" SHALL scroll together in one area
above the field. The field and Create SHALL stay in view while that area
scrolls.

#### Scenario: Name and Create above the keyboard

- **WHEN** the visible part of a 390 by 844 px screen shrinks to 480 px tall,
  120 px from its top, while the Name field has focus
- **THEN** the dialog fills that part, and the field and Create lie inside it,
  Create directly under the field

#### Scenario: Name and Create in a zoomed view

- **WHEN** the visible part of a 390 by 844 px screen becomes 300 by 400 px,
  50 px from its left and 120 px from its top, while the Name field has focus
- **THEN** the dialog fills that part, and the field and Create lie inside it

#### Scenario: The starts scroll above Name and Create

- **WHEN** the visible part of a 390 by 844 px screen shrinks to 400 px tall,
  and the user scrolls to "Follow a tutorial", then back to Anchor
- **THEN** Anchor shows whole, and the field and Create stay inside the
  visible part

#### Scenario: The keyboard on a phone (manual)

- **WHEN** a user taps the Name field in iOS Safari or Android Chrome
- **THEN** the keyboard opens and the field and Create show right above it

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

### Requirement: Follow a tutorial waits for a project being made

"Follow a tutorial" SHALL be disabled while Create makes a project. A
press on it then SHALL do nothing.

#### Scenario: Follow a tutorial while a project is being made

- **WHEN** a user presses Create, then "Follow a tutorial" before the project
  is made
- **THEN** `/tutorials` does not open and the project opens once it is made

### Requirement: The New project dialog names the framework's version

The dialog SHALL list the chosen framework's versions newest first, the
newest chosen. No version SHALL be labelled "latest". One version SHALL show
as text, `<framework> <version>`. More SHALL show as a select named
"Version". In the desktop and tablet layouts it SHALL sit in the footer
beside Create, and in the phone layout under the radio list. A start
with no versions SHALL show none. The project SHALL be made from the chosen
version.

#### Scenario: Anchor's one version

- **WHEN** a user opens the dialog with Anchor checked
- **THEN** the footer reads `Anchor <version>`, with the one version Anchor
  declares, and no "Version" select shows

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
  `new_project_started` with `framework` `Anchor` and `version` the one
  version Anchor declares

#### Scenario: A client project is measured

- **WHEN** a user creates a TypeScript client
- **THEN** `new_project_started` is sent with `framework` `TypeScript client`
  and no `version`

#### Scenario: Following a tutorial is measured

- **WHEN** a user presses "Follow a tutorial"
- **THEN** `new_project_tutorial_chosen` is sent

### Requirement: Focusing a field on iOS does not zoom the page

On iPhone and iPad, the page SHALL keep its zoom when a text field takes
focus. A pinch SHALL still zoom the page. Other platforms SHALL keep the
browser's default zoom behaviour.

#### Scenario: A field at 75% page zoom (manual)

- **WHEN** a user with the browser's page zoom at 75% taps a text field on an
  iPhone
- **THEN** the keyboard opens and the page keeps its zoom
- **AND** a pinch still zooms the page
