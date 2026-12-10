## MODIFIED Requirements

### Requirement: The export reports what it did

The `project-export` slice SHALL send these events:

- `export_downloaded`, when a zip download starts, with `profile`
  (`anchor`, `native`, `typescript`, or `as-is` for an export
  without changes or a fallback) and `files` (the number of files in the
  zip).
- `export_convert_failed`, when "Convert and export" could not convert and
  the dialog falls back to the plain zip, with `profile` (as above, without
  `as-is`; `unknown` when no framework recognised the program) and
  `reason` (`unknown-framework`, or `error` for any other failure, which is
  also reported).
- `export_failed`, when the zip did not download, with `profile` (as in
  `export_downloaded`: the conversion that made it, or `as-is`). A converted
  zip that did not download SHALL NOT be retried as is.

A Seahorse project, which no framework recognises since Seahorse was
removed, SHALL fall back to the plain zip like any unrecognised program.

#### Scenario: A TypeScript export is counted (manual)

- **WHEN** the user converts and exports a project with no program holding
  two files
- **THEN** `export_downloaded` is sent with `profile` `typescript` and
  `files` 7 (the two files and the five the profile adds)

#### Scenario: An unknown framework falls back (manual)

- **WHEN** "Convert and export" meets a program no framework recognises
- **THEN** `export_convert_failed` is sent with `profile` `unknown` and
  `reason` `unknown-framework`, then `export_downloaded` with `profile`
  `as-is`
