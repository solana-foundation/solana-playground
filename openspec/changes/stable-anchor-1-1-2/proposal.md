# Proposal

## Why

The stable `/build` route compiles user programs against Anchor 0.29 and Solana 1.17, so a program written for
Anchor 1.x does not build in the Playground. The route also produces the IDL in-process with `anchor-syn`'s
`idl-parse`, which Anchor removed in 0.30: on 1.x the only IDL path is the `idl-build` feature, which compiles and
runs user code on the server. This change moves the stable route to Anchor 1.1.2 without `idl-build`, and gives
users a guided way to build the IDL on their own machine and upload it.

## What Changes

- **BREAKING** `server/programs` moves to Anchor 1.1.2 (`anchor-lang`, `anchor-spl`) and Solana 3.1.10, the pair the
  unstable `anchor-1.1.2` template used at `4ded9979`. Every crate is pinned exactly. The crates of the "*" list that have
  a release building on Solana 3 against the one `solana-program` 3.0.0 stay, each at that release:
  `spl-pod` 0.7.4, `spl-token` 9.0.0, `spl-token-2022` 10.0.0, `spl-associated-token-account` 8.0.0,
  `spl-token-metadata-interface` 0.8.0, `spl-transfer-hook-interface` 2.1.0, `spl-tlv-account-resolution` 0.11.4,
  `spl-type-length-value` 0.9.1, `mpl-bubblegum` 4.0.0, `mpl-token-metadata` 5.1.2-alpha.2, `pyth-sdk` 0.8.0, and
  the Solana-independent `arrayref`, `borsh-derive`, `bytemuck_derive`, `num-derive`, `num-traits`, `serde`, and
  `thiserror`. Beside them sit `anchor-spl` (`governance`, `memo`, `metadata`), `solana-program`, `bytemuck`,
  `borsh`, the interface crates `spl-token-interface`, `spl-token-2022-interface`, and
  `spl-associated-token-account-interface`, and `spl-token-group-interface` 0.7.1, which `spl-token-2022` 10.0.0
  needs. Four crates stay below their newest release, because interop with
  `anchor-spl` 1.1.2 and `anchor-lang` 1.1.2 is the limit: `spl-token-2022` 10.0.0, `spl-token-group-interface`
  0.7.1, `spl-token-metadata-interface` 0.8.0, and `thiserror` 1.0.69. The `stable-build-server` spec gives the
  error each newer release hits.
- **BREAKING** `switchboard-solana`, `switchboard-v2`, `pyth-sdk-solana`, `spl-account-compression`, and
  `mpl-token-auth-rules` are removed, because no release of any of them supports Solana 3. The
  `stable-build-server` spec gives the Solana version each needs; `pyth-sdk-solana` 0.10.6 resolves against Solana 3
  but fails to build, since its borsh 0.10 derives need a borsh 0.10 implementation on `Pubkey`. A user program that
  imports a removed crate (these, `clockwork-sdk`, and other crates outside the list) stops compiling, and so does a
  native program written against `solana-program` 1.x APIs that 3.0 removed.
- **BREAKING** Features of the Anchor 0.29 setup that Anchor removed are dropped: `anchor-spl`'s `dex` feature, which
  `anchor-spl` removed in 0.31.0, and the `[registry]` section of the exported `Anchor.toml`, which the `client-v2`
  export no longer writes because Anchor 1.0.0 stopped reading it
  ([release notes](https://github.com/otter-sec/anchor/blob/master/docs-v2/src/content/docs/updates/release-notes/1-0-0.mdx):
  "The `[registry]` section is no longer recognized."). `anchor-lang`'s `anchor-debug` stays on, as on Anchor 0.29:
  Anchor 1.1.2 still defines it, and inside `anchor-lang` it fails a write to an `Account` that was not passed as
  writable, with "The given Account is not mutable". The logs Anchor's macros generate under the same feature name are
  checked against the program's own features, and the build workspace defines none, so they stay out, as on 0.29.
- **BREAKING** `/build` returns `"idl": null` for every program. The field stays in the response so upstream's
  `client/` and `client-v2` keep parsing it. The server drops its `anchor-syn` dependency. IDL generation stays off
  until the build backend that returns an IDL replaces this route, the backend tasks 2.7 and 2.8 of
  [tasks.md](tasks.md) wait for.
- The server image installs Solana 3.1.10 in place of 1.17.34; the toolchain files follow it.
- The stable route builds sBPF v3, with platform tools v1.58 in place of the SDK's default v1.52, which ships no v3
  sysroot (HOO-3097). Devnet, testnet and mainnet-beta refuse to deploy v0 to v2 programs since SIMD-0500, so the
  v0 builds of the first release could not be deployed to any of them.
- `client-v2` keeps the IDL it already holds when a build returns `null`, so an uploaded IDL survives a rebuild.
  Today `build` overwrites it with the build's `idl`.
- `client-v2`'s Anchor project export writes an `idl-build` feature into the program's `Cargo.toml`, so
  `anchor idl build` works on the downloaded project. The Anchor and native exports also write the features the build
  server enables on each crate and ship the server's `Cargo.lock`, so a local build resolves the same crate versions
  and features as the server.
- `client-v2` regenerates its editor crates and export versions from the new `server/programs/Cargo.lock` through
  the existing `generate-crates.mjs`: Rust Analyzer completes against Anchor 1.1.2. The editor serves no
  `mpl-token-metadata`, `mpl-bubblegum`, or `zerocopy`, whose raw-identifier modules (`mod r#ref` in `zerocopy`) the
  expansion tool cannot open (HOO-2753); programs that use them still build. No tutorial imports either `mpl-*`
  crate directly; Battle Coins reaches `mpl_token_metadata` through `anchor_spl::metadata`, so the editor does not
  resolve `MetadataAccount` and `DataV2` there until HOO-2753 lands. `zerocopy` is only a transitive dependency, and the Zero Copy tutorial does not import it: its code uses `anchor-lang`'s `AccountLoader`
  and `#[account(zero_copy)]`, which derives `bytemuck`'s `Pod` and `Zeroable`, and the editor serves `anchor-lang`
  and `bytemuck`.
- New feature slice `features/idl-build-guide`: a dialog with two methods to build the IDL locally, Docker with
  `quay.io/ottersec/anchor:v1.1.2`, or a local Rust, Solana and `avm` install, each a list of copyable commands that
  starts with downloading the project and ends at a drop zone that loads the IDL, then offers Interact. The local
  method folds its install into one step. The Flow's Build, Deploy, and Interact stages open it where they offer the
  IDL.
- The Build stage stops saying the IDL reflects the build: after a successful build it says the build has no IDL and
  offers the guide. While the browser holds no IDL, "Download IDL" is not shown and the guide is offered in its place.
- Lesson steps checked against the program's IDL are left unchanged: offering the guide there waits for the build
  backend that returns an IDL again (tasks 2.7 and 2.8).
- The design system's `CopyButton` gains an `onCopied` callback, so a copy is counted only when it succeeds.
- Telemetry, slice `idl-build-guide`, prefix `idl_guide`: adds seven events, `idl_guide_opened`,
  `idl_guide_method_picked`, `idl_guide_command_copied`, `idl_guide_project_downloaded`, `idl_guide_export_failed`,
  and `idl_guide_idl_loaded` and `idl_guide_idl_refused`, sent when a file dropped on the last step is loaded or
  refused. Renames and removes none.

## Capabilities

### New Capabilities

- `stable-build-server`: what the stable `/build` route compiles against, which crates a program may use, and the
  shape of its response, including the absent IDL.
- `client-v2-idl-build-guide`: how `client-v2` tells a user to build an IDL locally, where the guide opens, the
  exported project it relies on, keeping an uploaded IDL across builds, and the guide's telemetry.

### Modified Capabilities

- `client-v2-editor-crates`: the generated crates include every dependency a supported crate reaches, and the
  exceptions are `mpl-bubblegum` and `mpl-token-metadata`, whose raw-identifier modules the expansion tool cannot
  open.

## Impact

- **Deliberate exception to the project constraint "server/ is not modified".** Production needs Anchor 1.x builds,
  and upstream's newer build backend cannot be configured for production within the time available, so the stable
  backend this fork already deploys is updated in place. `server/programs`, `server/Dockerfile`, `server/Cargo.toml`, `server/src/program.rs`, and
  `server/src/routes/build.rs` change. The unstable routes and templates do not. The same exception covers
  `wasm/rust-analyzer`, which learns each crate's Cargo features so the editor resolves feature-gated items of the
  Solana 3 crates.
- The build server's CORS allow-list admits the two `client-v2` deployments that call it: the Foundation's domain
  `https://playground.solana.com` and its Vercel project `https://solana-playground-two.vercel.app`. The list lives in
  three places: the `CLIENT_URLS` default in `server/src/config.rs`, `PG_CLIENT_URLS` in `server/app.yaml`, and
  `PG_CLIENT_URLS` in `.env.example`. The three lists change together, or production, a local server, and the code's
  default accept different origins.
- **Depends on the change `dual-idl-reader`**. `anchor idl build` on 1.1.2 writes the IDL format of Anchor 0.30 and
  later, which `client-v2` reads through `entities/idl`, mapped onto the shape of the 0.29 client. Without it, an IDL
  built with the guide passes "Upload IDL" and fails in Interact.
- Production: App Engine deploys the server from a tagged `master` commit (`cicd.yml`), and Vercel deploys
  `client-v2` on every push to `master`. Both halves land in one PR, so no deployment returns `null` IDLs while the
  client still reads them as authoritative.
- Users of upstream's `client/` against this server lose the generated IDL with no guide. `client/` is not edited.
- Users of the default "*" crate list: programs that import a removed crate stop compiling. The build output names
  the missing crate.
- Seahorse (Python) projects compile to Anchor code through the same route; the default Seahorse starter builds on
  Anchor 1.1.2 (task 1.4).
- Tutorials that fail on 1.1.2 are fixed in upstream's assets repository, and reach `client-v2/public/` through the
  sync-upstream skill's assets step; this change does no work for them.
- Out of scope: Anchor 1.2.x on the stable backend (a later change; its Solana pairing is disputed in
  otter-sec/anchor#5031), while the unstable template already moved to `anchor-1.2.2` in the upstream sync of #85;
  IDL generation on the server in any form; the unstable route and its templates; editing
  `client/`; the `REACT_APP_SERVER_URL` requirement, which is its own change on this branch.
