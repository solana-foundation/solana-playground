# Proposal

## Why

The navigation's New project, Home's New project tile and the empty project
list's Start a project all open the New project dialog, which starts from
scratch only. The `/new` page, which holds Import from GitHub, can be reached
only by typing its address, and files from the computer import only from
Settings > Project. A user asked on 16 Dec 2026 whether the new Playground
can import files at all.

## What Changes

- The navigation's New project, Home's New project tile and the empty
  project list's Start a project open the `/new` page, as Tutorials and
  Programs open theirs; the navigation marks New project current while it
  shows. The page's own New project button keeps opening the dialog.
- The Import from GitHub card on `/new` gains an "Import files" link with a
  paperclip under the field. It opens the Import project dialog that
  Settings > Project > Import > Files opens. Settings keeps its import.
- Telemetry: `new_project_dialog_opened` keeps its `entry` parameter, which
  now takes only `new_page`; `nav` and `home` are no longer sent. The page
  sends `catalog_shown` with `page: new-project` and `via` `nav` or `home`
  on the way in, as for Tutorials and Programs. A files import from the card
  is counted by the existing `project_imported` and `project_import_failed`
  with `via: files`, sent by the dialog. No event is added or renamed.
- The project-start funnel step keeps `new_project_started` and
  `new_project_start_failed`, sent by the dialog as before.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `client-v2-layout`: "New project opens as a dialog" (the navigation and
  Home show the page) and "The New project dialog is measured" (`entry`
  values).
- `new-project-import`: the card imports files from the computer.

## Impact

- `widgets/app-nav` (New project opens its page), `views/flow/Flow.tsx`
  (Home's tile), `features/new-project` (the card's files link, `entry`'s
  type), the e2e fixtures that reach the dialog through the navigation or
  Home.
- The open change `new-project-page` describes the navigation item; its
  delta is brought in line, since it would otherwise restore the dialog on
  archive.
- Out of scope: the dialog itself, the Settings import, importing an IDL on
  its own, and the phone Home's New Anchor project card.
