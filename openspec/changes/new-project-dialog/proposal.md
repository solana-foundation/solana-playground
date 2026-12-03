# Proposal

## Why

New project starts a program from a row of segmented buttons inside the
`/new` page, and nothing in it names the Anchor version the project gets.
The build server compiles Anchor 1.1.2 today, and more templates and
versions will follow, so a person has to see which version a project gets,
and later pick one. Almaz's Oak prototype
(https://playground-oak-prototype.vercel.app) puts the start in a New
project window with a version select beside Create. This change takes that
window and that select, and leaves the rest of Oak's New project redesign
out.

## What Changes

- New project opens as a dialog. The "New project" button in the navigation
  and the New project tile on Home open it, and on the `/new` page a "New
  project" button takes the place of the Start from scratch row. Import from
  GitHub, Tutorials and Programs stay on `/new`.
- The dialog offers three starts as a radio list: Anchor, Native and
  TypeScript client, Anchor first and chosen. A "Follow a tutorial" button
  sits under the list. Then the Name field. The primary button reads
  "Create <start> project".
- TypeScript client creates a client project: no program, opened as "Client
  project".
- Pressing Follow a tutorial closes the dialog and opens the Tutorials page.
- A framework declares its `versions` and makes a project from one of them
  (`getTemplateFiles(version)`), as upstream does. The dialog lists the
  chosen framework's versions newest first and chooses the newest. With one
  version it shows the version as text, with more as a select. Anchor
  declares one version, 1.1.2, made from its existing starter files.
- On a desktop the version sits in the dialog's footer beside Create. Below
  768 px the dialog fills the screen and the version sits under the option
  list.
- Telemetry, slice `features/new-project`:
  - adds `new_project_dialog_opened` with `entry`;
  - adds `new_project_tutorial_chosen`;
  - `new_project_started` and `new_project_start_failed` gain `version`, and
    their `framework` takes the value `TypeScript client`.
  - The New project funnel step keeps `new_project_started` and
    `new_project_start_failed`; the code that sends them moves from
    `StartFromScratch` to the dialog.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `client-v2-layout`: Start from scratch becomes the New project dialog, with
  three starts, a tutorial button, a version, and its events; the project name rule moves with
  the Name field.

## Impact

- Code: `features/new-project` (the dialog, its `Base` pair, telemetry;
  `StartFromScratch` goes), `src/utils/framework.ts` (`FrameworkParam`),
  `src/frameworks/create.ts`, `src/frameworks/anchor`, `widgets/app-nav`,
  `widgets/home`, `widgets/catalog` (the `/new` page),
  `e2e/new-project.e2e.spec.ts`.
- Open changes that describe Start from scratch get the same edit:
  `ui-migration` (the Home tile and "New project is measured") and
  `funnel-events` (the New project row's location).
- Out of scope: Oak's card grid, its tabs (Starter, Example, GitHub,
  Describe), the rest of its New project redesign; Pinocchio and Quasar;
  upstream's template pipeline (`server/templates` copied into
  `public/templates`), which is ported with the second template; a build
  that targets a chosen version; showing the version anywhere but New
  project, since a project's version is fixed when it is created.
