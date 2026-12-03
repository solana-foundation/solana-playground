## Why

Seahorse (Solana programs in Python) is unmaintained upstream, and its
compiler, `seahorse-dev` 0.2.0, generates Anchor code for an Anchor far older
than the 1.1.2 the build server runs. The Playground stopped offering it for
new projects on 11 Nov (`new-project-without-seahorse`), and its removal was
decided then and confirmed on 26 Nov (HOO-2904). What is left is a wasm
compiler and about fifty client files kept up for a framework nobody can
start a project in.

## What Changes

- **BREAKING** The Seahorse framework is removed from client-v2: it is no
  longer listed anywhere a framework is (the explorer's Create workspace
  modal, the Tutorials page's framework filter, the IDL build guide's
  framework check), has no default files, and Export has no Seahorse profile.
- **BREAKING** The "Hello Seahorse" tutorial is removed. Its link,
  `/tutorials/hello-seahorse`, shows "Tutorial not found: Hello Seahorse", as
  any unknown tutorial does.
- **BREAKING** `wasm/seahorse-compile` and its workspace member are removed,
  with `@solana-playground/seahorse-compile` in `client-v2/package.json` and
  its stub and real-wasm markers.
- A Seahorse project the user already has, or opens from a shared link, still
  opens with its files untouched. Build refuses it before any request with
  "Seahorse is no longer supported, so this project can't be built here. Your
  files are kept: Export downloads them." Export downloads it as is.
- A started "Hello Seahorse" tutorial stays in the user's projects as a
  project of that name, under the rule above.
- Importing a Seahorse repository (a `programs_py/` program importing
  `seahorse.prelude`) is refused with "Seahorse programs are no longer
  supported. Playground opens Anchor and native Rust programs.", and nothing
  is imported. The refusal for any other unrecognised program now names
  Anchor and native Rust only.
- Telemetry: no event is added or renamed. Allowed values are removed:
  `seahorse` from `build_started`/`build_succeeded`/`build_failed`'s
  `framework` (`reason` keeps `compile`, which a Rust compile error still
  sends), `seahorse` from the export events' `profile`, and
  `Seahorse` from `catalog_filtered`'s `framework`. A refused Seahorse build
  sends no build event, as an empty program file sends none. Funnel events
  are otherwise kept as they are.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `client-v2-tutorials`: the framework filter lists All, Anchor and Native;
  scenarios that used Hello Seahorse use Hello Anchor; `catalog_filtered`
  loses `Seahorse`.
- `client-v2-layout`: the Start from scratch requirement no longer promises
  that Seahorse projects and tutorials build; a requirement for what a
  Seahorse project shows after the removal.
- `project-export`: the export events' `profile` loses `seahorse`.
- `project-without-program`: the refusal names Anchor and native Rust only,
  and a Seahorse repository gets its own refusal.

## Impact

- Code: `client-v2/src/frameworks/seahorse`, `src/tutorials/hello-seahorse`,
  the Seahorse branches in `commands/build`, `frameworks/anchor`,
  `utils/framework`, `utils/package`, `effects/fetch-idl`,
  `features/new-project`, `features/project-export`,
  `features/project-files`, `features/program-build`,
  `features/idl-build-guide`, `widgets/catalog`, `entities/tutorial` and
  `components/Editor/Monaco/program-id`; their unit tests and the e2e specs
  that name Seahorse.
- Build: `wasm/seahorse-compile`, `wasm/Cargo.toml`, `wasm/Cargo.lock`,
  `wasm/build.sh`, `wasm/stub-packages.sh`, `client-v2/scripts/wasm-stubs.*`,
  `client-v2/package.json`, `client-v2/yarn.lock`. `yarn setup` builds one
  wasm package fewer.
- Docs: `client-v2/README.md`, `docs/testing.md`. Upstream keeps Seahorse;
  the divergence is recorded in the fork's divergence register, kept outside
  this repository.
- Out of scope: `client/` (upstream's), Playnet (HOO-2903), the design
  system's Seahorse icon in `design-system/`, Python syntax highlighting
  (a kept project still shows its `.py` files highlighted), archived changes,
  and open changes that only mention Seahorse in passing.
