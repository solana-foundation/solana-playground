# Tasks

All tasks belong to HOO-2904 and land in one PR, in this order.

## 1. Build refuses Seahorse

- [x] 1.1 Add the Seahorse detector and the two messages to `utils/framework`;
  Anchor's `getIsCurrent` uses it. Verify: unit test that a `seahorse.prelude`
  repository is refused with the Seahorse message and a plain crate with the
  new two-framework message.
- [x] 1.2 `commands/build` refuses a Seahorse project before any request and
  sends no event; drop `buildPythonFor`, `SeahorseCompileError` and `seahorse`
  from `BuildFramework`. Verify: `build.test.ts` asserts the error text, no
  fetch, no `build_started`. Depends on 1.1.

## 2. Remove the framework and tutorial

- [x] 2.1 Delete `frameworks/seahorse` and `tutorials/hello-seahorse`; drop
  Seahorse from the framework and tutorial types, `tutorial.schema.json`, the
  catalog filter, the cover art, the IDL build guide, `effects/fetch-idl`,
  Start from scratch's filter, the export and project-files profiles and
  `Monaco/program-id`'s Python rewrite. Verify: `yarn test-types`,
  `yarn test-unit`, `git grep -i seahorse -- client-v2/src` lists only the
  detector and its tests. Depends on 1.2.
- [x] 2.2 Move the e2e specs that opened Hello Seahorse to Hello Solana and
  update the import refusal text. Verify: those specs pass in CI.

## 3. Remove the compiler

- [x] 3.1 Delete `wasm/seahorse-compile`, its workspace member, its line in
  `wasm/build.sh` and `wasm/stub-packages.sh`, regenerate `wasm/Cargo.lock`;
  drop `@solana-playground/seahorse-compile` from `client-v2/package.json`,
  `yarn.lock`, `utils/package.ts` and `scripts/wasm-stubs.*`. Verify:
  `cargo metadata` in `wasm/` succeeds, `yarn install --frozen-lockfile`
  passes, the `wasm` CI job is green.

## 4. Docs

- [x] 4.1 Update `client-v2/README.md`, `docs/testing.md`, the
  `funnel-events` change's `seahorse` telemetry values; record the divergence
  in the fork's register (outside this repository). Verify:
  `yarn spec:validate`.
