# Spec Delta

## ADDED Requirements

### Requirement: New project imports files from the computer

Under the Import from GitHub field, the card SHALL show a link named "Import
files", with a paperclip icon, in the muted text colour, so Import stays the
card's one button. It SHALL be disabled while the card's import or another
of New project's actions runs. Pressing it SHALL open the "Import project"
dialog that Settings > Project > Import > Files opens. A project imported
there SHALL close New project and be the one open; closing the dialog SHALL
leave New project as it was. The card SHALL send no event of its own for
it: the dialog sends `project_imported` or `project_import_failed` with
`via: files`, as it does from Settings.

#### Scenario: Files from the computer

- **WHEN** a user presses "Import files" on New project
- **THEN** the Import project dialog opens, showing "Drop a program or a
  workspace"
