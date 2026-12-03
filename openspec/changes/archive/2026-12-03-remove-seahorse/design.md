# Design

## Context

Seahorse reaches client-v2 in three ways: as a framework in
`src/frameworks/` (detection, default files, import and export conversion),
through `commands/build`, which compiles Python to Rust in the browser with
`@solana-playground/seahorse-compile` before the request, and as the Hello
Seahorse tutorial. Everything else (the catalog filter, the cover art, the
IDL build guide, telemetry types, the tutorial schema) only names it. A user
can hold Seahorse files in IndexedDB (a project made before 11 Nov, a started
Hello Seahorse) and in shared links and gists.

## Goals / Non-Goals

**Goals:** nothing in the app offers, compiles or converts Seahorse; nothing a
user saved is lost or silently rewritten.

**Non-Goals:** migrating Seahorse projects to Anchor; Python highlighting,
which stays, since kept projects still show `.py` files; the design system's
icon set.

## Decisions

- **Keep a Seahorse detector after removing the framework.** One predicate,
  "a `.py` file that imports `seahorse.prelude`", the same test the framework
  used, stays in `utils/framework`. Three places need it: Anchor's
  `getIsCurrent` (a Seahorse repository is also a valid Anchor workspace, with
  a placeholder `lib.rs`; without the check it would import as Anchor and lose
  the Python), the import refusal with its own message, and Build's refusal.
  Alternative: drop detection and let Seahorse fall through to "This doesn't
  look like a Solana program". Rejected: a Seahorse repository would import as
  an empty Anchor program, and a user whose project stopped building would get
  a compiler error about missing Rust, not the reason.
- **Build refuses, it does not hide.** A `.py` under `src/` still counts as a
  program (`PgFramework.hasProgram`), so a Seahorse project keeps its Build
  stage and Build says why it cannot run. Alternative: treat Python as no
  program, which would show only the Write stage with no explanation.
- **The refusal sends no event**, like an empty program file: it is not a
  build. The `framework` values lose `seahorse`; `reason` keeps `compile`,
  which a Rust compile error still sends.
- **A started Hello Seahorse becomes a plain project.** `PgTutorial` decides
  a tutorial workspace by the registered names, so with the tutorial gone the
  workspace lists as a project named "Hello Seahorse". Its leftover
  `.tutorial.json` is inert. No migration.
- **Tutorial scenarios move to Hello Solana**, the one remaining tutorial with
  an About page (Native, Rust and TypeScript). The e2e specs that opened
  `/tutorials/hello-seahorse` follow.

## Risks / Trade-offs

- [A Seahorse user loses Build] → the error names the reason and Export still
  downloads the files; Seahorse runs locally with its own CLI.
- [Open changes name Seahorse (`funnel-events`, `stable-anchor-1-1-2`,
  `wbdi-flow`, `tutorial-flow-v2`, `ui-migration`)] → their normative lines
  about build or export telemetry are fixed here where they would contradict
  the code (`funnel-events`' `seahorse` values); passing mentions are left.
- [`wasm/Cargo.lock` loses `seahorse-dev` and its tree] → `cargo` regenerates
  the lock; the `wasm` CI job proves the rest still builds.

## Migration Plan

None in the browser. Rollback is a revert of the PR; no stored data changes.
