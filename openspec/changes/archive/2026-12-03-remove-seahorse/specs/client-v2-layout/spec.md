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

### Requirement: A Seahorse project opens as any project

A project holding Seahorse's Python (a `.py` file under `src/` that imports
`seahorse.prelude`), whether the user already had it, it came from a shared
link, or it is a started Hello Seahorse tutorial, SHALL open with its files
unchanged, as any project does. The Playground SHALL give Seahorse no handling
of its own: Build sends its `src/` files to the build server as for any
project, and Export downloads it as is (`project-export`).

#### Scenario: Building a Seahorse project

- **WHEN** a user builds a project whose only file under `src/` is
  `fizzbuzz.py`, importing `seahorse.prelude`
- **THEN** Build sends `src/fizzbuzz.py` to the build server, as it sends
  any project's `src/` files, and shows the server's answer
