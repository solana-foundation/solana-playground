# Spec Delta

## MODIFIED Requirements

### Requirement: New project opens as a dialog

The "New project" navigation button, Home's New project tile and the empty
project list's "Start a project" SHALL show the `/new` page, with New
project marked current in the navigation, and SHALL open no dialog. A "New
project" button on the `/new` page SHALL open a modal dialog titled "New
project". In the phone layout the dialog SHALL fill the screen. The `/new`
page SHALL keep Import from GitHub, Tutorials and Programs, and SHALL NOT
hold a Framework row. Escape and the close button SHALL close the dialog
and create nothing.

#### Scenario: Opening from the navigation

- **WHEN** a user presses "New project" in the navigation, then the page's
  own "New project" button
- **THEN** the `/new` page shows first, then a dialog named "New project"
  opens

#### Scenario: The /new page

- **WHEN** a user opens `/new`
- **THEN** it shows a "New project" button, Import from GitHub, Tutorials and
  Programs, and no "Framework" radio group

#### Scenario: Closing without a project

- **WHEN** a user opens the dialog and presses Escape
- **THEN** the dialog closes and no project is created

### Requirement: The New project dialog is measured

New project SHALL send `new_project_dialog_opened` with `entry` (`new_page`,
the only way the dialog opens) on open; `new_project_started` on create, or
`new_project_start_failed` on failure, each with `framework` (`Anchor`,
`Native`, `TypeScript client`) and `version` (omitted with none); and
`new_project_tutorial_chosen`, with no parameter, on "Follow a tutorial".

#### Scenario: Creating an Anchor project is measured

- **WHEN** a user opens the dialog from the `/new` page and presses "Create
  Anchor project"
- **THEN** `new_project_dialog_opened` is sent with `entry` `new_page`, then
  `new_project_started` with `framework` `Anchor` and `version` the one
  version Anchor declares

#### Scenario: A client project is measured

- **WHEN** a user creates a TypeScript client
- **THEN** `new_project_started` is sent with `framework` `TypeScript client`
  and no `version`

#### Scenario: Following a tutorial is measured

- **WHEN** a user presses "Follow a tutorial"
- **THEN** `new_project_tutorial_chosen` is sent
