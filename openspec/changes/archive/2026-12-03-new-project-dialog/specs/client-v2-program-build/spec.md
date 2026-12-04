# Spec Delta

## ADDED Requirements

### Requirement: A build sends only the program's sources

A build SHALL send the build server only the Rust sources under `src/`. A
Seahorse program's Python files under `src/` SHALL be compiled into Rust
before the build sends them. Any other file under `src/` SHALL stay out of
the request.

#### Scenario: A file in src/ that is not a source

- **WHEN** a user builds a project whose `src/` holds `lib.rs` and `notes.txt`
- **THEN** the build sends `lib.rs` and not `notes.txt`
