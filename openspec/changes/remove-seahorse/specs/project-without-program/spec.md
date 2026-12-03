## MODIFIED Requirements

### Requirement: A repository with no program imports as a TypeScript project

Import from GitHub and from local files SHALL accept a repository, or a
folder of one, in which no supported framework finds a program, which holds
TypeScript or JavaScript files (`ts`, `tsx`, `js`, `jsx`) and no Rust or
Python file. It SHALL be imported as a project with no program. A
repository in which a framework finds a program SHALL be imported as before
this change. Files no framework recognises, whose program source is all Rust
under `src/`, with no Python and no `Cargo.toml` or `Xargo.toml` at the root
(the layout Export writes for a Rust project), SHALL be
imported as they are, with their paths below the imported folder unchanged,
whether they come from the zip Settings › Import reads, a dropped folder or a
GitHub repository, so an exported project returns as it left. A repository
whose Python imports `seahorse.prelude` SHALL be refused with "Seahorse
programs are no longer supported. Playground opens Anchor and native Rust
programs.". Any other repository that holds Rust or Python no framework
recognises SHALL be refused with "This doesn't look like a Solana program.
Playground opens Anchor and native Rust programs.", never imported without
its program.

#### Scenario: A Playground project whose program has no framework marker yet (manual)

- **WHEN** the user imports the zip Export wrote for a project holding
  `src/lib.rs` with only `// Import anchor`, and `client/client.ts`
- **THEN** a project is created holding the same files

#### Scenario: A plain Rust crate (manual)

- **WHEN** the user imports a repository with `Cargo.toml` and
  `src/main.rs`, which no framework recognises
- **THEN** the import fails with "This doesn't look like a Solana
  program. Playground opens Anchor and native Rust programs.",
  and nothing is imported

#### Scenario: A Seahorse repository

- **WHEN** the user imports a repository with `programs_py/hello.py`
  importing `seahorse.prelude`
- **THEN** the import fails with "Seahorse programs are no longer
  supported. Playground opens Anchor and native Rust programs.", and
  nothing is imported

#### Scenario: A client and its tests

- **WHEN** the user imports a repository that holds `index.ts`,
  `lib/rpc.ts` and `tests/rpc.test.ts` and no program
- **THEN** a project is created and opened, holding
  `client/index.ts`, `client/lib/rpc.ts` and `tests/rpc.test.ts`

#### Scenario: A repository with an Anchor program

- **WHEN** the user imports a repository with `programs/<name>/src/lib.rs`
  and a TypeScript client
- **THEN** the project is laid out exactly as an Anchor repository was
  before this change

#### Scenario: A program no framework recognises

- **WHEN** the user imports a repository with `onchain/src/lib.rs` (not
  under a leading `src/`), which no framework recognises, and `client.ts`
- **THEN** the import fails with "This doesn't look like a Solana
  program. Playground opens Anchor and native Rust programs.",
  and nothing is imported

#### Scenario: A repository with neither

- **WHEN** the user imports a repository that holds no program and no
  TypeScript or JavaScript file
- **THEN** the import fails with "No program code found in
  {owner}/{repo}." (or "{folder} in {owner}/{repo}" for a folder of it)
