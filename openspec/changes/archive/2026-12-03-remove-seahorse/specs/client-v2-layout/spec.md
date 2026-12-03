## MODIFIED Requirements

### Requirement: A new project starts from Anchor or Native

Start from scratch's "Framework" row SHALL offer Anchor and Native, in that
order, with Anchor chosen when the page opens. The Home page's New project
tile SHALL read "Anchor or Native". The explorer's Create workspace modal
SHALL offer the same two frameworks. Seahorse, removed from the Playground,
SHALL NOT be offered anywhere a framework is chosen.

#### Scenario: Start from scratch without Seahorse (manual)

- **WHEN** a user opens New project
- **THEN** Start from scratch's Framework row shows Anchor and Native, Anchor
  chosen, and no Seahorse
- **AND** the Home page's New project tile reads "Anchor or Native"

## ADDED Requirements

### Requirement: A Seahorse project opens but does not build

A project whose program is Seahorse (a Python file under `src/` that imports
`seahorse.prelude`), whether the user already had it, it came from a shared
link, or it is a started Hello Seahorse tutorial, SHALL open with its files
unchanged. Build SHALL refuse it before sending anything to the build server,
with the error "Seahorse is no longer supported, so this project can't be
built here. Your files are kept: Export downloads them.", and SHALL send no
build event. Export SHALL download it as is (`project-export`).

#### Scenario: Building a saved Seahorse project

- **WHEN** a user builds a project whose `src/fizzbuzz.py` imports
  `seahorse.prelude`
- **THEN** the build fails with "Seahorse is no longer supported, so this
  project can't be built here. Your files are kept: Export downloads them."
- **AND** no request reaches the build server and no `build_started` is sent

#### Scenario: Opening a shared Seahorse project (manual)

- **WHEN** a user opens a shared link to a project whose program is Seahorse
- **THEN** the project opens with its `.py` files in the explorer, unchanged
