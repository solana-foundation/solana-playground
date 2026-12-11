## MODIFIED Requirements

### Requirement: A build sends only the program's sources

A build SHALL send the build server only the Rust sources under `src/`. Any
other file under `src/` SHALL stay out of the request. A build through the
unstable routes (`experimental.unstable` on) SHALL also send the project's
root `Cargo.toml`, unchanged, as `Cargo.toml`, when the project has one. A
stable build SHALL never send it.

#### Scenario: A file in src/ that is not a source

- **WHEN** a user builds a project whose `src/` holds `lib.rs` and `notes.txt`
- **THEN** the build sends `lib.rs` and not `notes.txt`

#### Scenario: An unstable build sends the project's manifest

- **WHEN** a user with `experimental.unstable` on builds a project with a
  root `Cargo.toml`
- **THEN** the build sends the Rust sources and `Cargo.toml`, with the
  file's text unchanged

#### Scenario: A stable build leaves the manifest out

- **WHEN** a user with `experimental.unstable` off builds a project with a
  root `Cargo.toml`
- **THEN** the build sends only the Rust sources

#### Scenario: A template project builds on an unstable server (manual)

- **WHEN** a user makes a project from each template version the dialog
  offers and builds it against a server with the unstable routes
- **THEN** the server picks that version's template and the build succeeds
