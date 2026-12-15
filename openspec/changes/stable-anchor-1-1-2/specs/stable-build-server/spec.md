# Spec Delta

## Purpose

What the stable `/build` route of the build server compiles user programs against, which crates a program may
depend on, and what its response carries.

## ADDED Requirements

### Requirement: The stable route compiles against Anchor 1.1.2

The stable `/build` route SHALL compile a submitted program with the Solana 3.1.10 toolchain and platform tools v1.56
against `anchor-lang` and `anchor-spl` 1.1.2, resolved from a committed lockfile with no network access during the
build.

#### Scenario: An Anchor 1.1.2 program (manual)

- **WHEN** the Playground's default Anchor starter, written for Anchor 1.1.2, is sent to `/build`
- **THEN** the response's `stderr` ends without `error: could not compile`, and `/deploy/<uuid>` returns the
  program binary

#### Scenario: A program written for Anchor 0.29 only (manual)

- **WHEN** a program that calls an API Anchor removed after 0.29 is sent to `/build`
- **THEN** the response's `stderr` holds the compiler error that names the missing item

### Requirement: The stable route emits sBPF v3

The stable `/build` route SHALL compile every program for sBPF v3, since every cluster refuses to deploy or upgrade
an sBPF v0, v1 or v2 program once `disable_sbpf_v0_v1_v2_deployment` (SIMD-0500) is active, and it is active on
devnet, testnet and mainnet-beta.

#### Scenario: The default program is built (manual)

- **WHEN** the Playground's default Anchor starter is sent to `/build`, and its binary fetched from `/deploy/<uuid>`
- **THEN** the binary's ELF header has `e_flags` 3, and `solana program deploy` of it to devnet succeeds

### Requirement: Every build uses the image's pinned platform tools

The server image SHALL pin platform tools that ship an `sbpfv3-solana-solana` sysroot (prebuilt `core` and `std`),
which the Solana 3.1.10 SDK's default (v1.52) lacks. Every `cargo-build-sbf` in the image and in `program::build` SHALL pass the same `--arch` and
`--tools-version`, so each build slot reuses the `target` the image warmed.

#### Scenario: A build slot is warm (manual)

- **WHEN** a fresh server's first build of the default starter runs
- **THEN** its `stderr` shows only the program crate compiled, no dependency

### Requirement: The image refuses a toolchain it did not pin

The server image SHALL fail to build when a program it builds, the default program or a warmed slot's, is not
sBPF v3, and when the Solana SDK fetched platform tools other than the pinned ones during any of those builds.

#### Scenario: The SDK fetches its default platform tools (manual)

- **WHEN** any of the image's builds leaves platform tools other than the pinned version in `~/.cache/solana`
- **THEN** the image build fails with a message that begins "the Solana SDK fetched tools other than the pinned ones"

#### Scenario: The image builds a program for another sBPF version (manual)

- **WHEN** one of the image's builds emits a binary whose `e_flags` is not 3
- **THEN** the image build fails with "<binary path> is not sBPF v3"

### Requirement: A program may depend only on the pinned crate set

The build workspace SHALL declare exactly these dependencies, each pinned to one version: `anchor-lang` with the
`allow-missing-optionals`, `anchor-debug`, `event-cpi`, `init-if-needed`, and `lazy-account` features,
`anchor-spl` with the `governance`, `memo`, and `metadata` features, `solana-program`, `bytemuck`, `borsh`,
`spl-token-interface`, `spl-token-2022-interface`, `spl-associated-token-account-interface`, `spl-pod`, `spl-token`,
`spl-token-2022`, `spl-associated-token-account`, `spl-token-group-interface`, `spl-token-metadata-interface`,
`spl-transfer-hook-interface`, `spl-tlv-account-resolution`, `spl-type-length-value`, `mpl-bubblegum`,
`mpl-token-metadata`, `pyth-sdk`, `arrayref`, `borsh-derive`, `bytemuck_derive`, `num-derive`, `num-traits`, `serde`,
and `thiserror`. No dependency SHALL use the `*` version, and the lockfile SHALL hold one version of `solana-program`.

`spl-token-2022` SHALL share its `spl-token-2022-interface` version with `anchor-spl`, so its state types are the ones
`anchor_spl::token_interface` dereferences to. `thiserror` SHALL be the version the `anchor-lang` prelude re-exports,
since a second version makes `thiserror::` ambiguous in a program that imports the prelude.

Four crates SHALL stay below their newest release, since each newer release breaks interop with `anchor-spl` or
`anchor-lang` 1.1.2. Each newer release was relocked from the committed lock, which kept one `solana-program` 3.0.0 and
`anchor-lang` and `anchor-spl` at 1.1.2, and built with the Solana 3.1.10 toolchain, first on its default platform
tools, v1.52, then for sBPF v3 on v1.56, where each hit the same error. A newer `spl-token-2022` was relocked with
the other `spl-*` pins loosened to caret, since an exact `spl-token-group-interface` pin does not resolve beside it:

| Crate | Pinned | Newer releases and the error each hits |
| ----- | ------ | -------------------------------------- |
| `spl-token-2022` | 10.0.0 | 11.0.0 and 11.1.0 depend on `spl-token-2022-interface` 3, so `spl_token_2022::state::Mint` is not the type `anchor_spl::token_interface::Mint` dereferences to: `` E0308 expected `&Mint`, found `&InterfaceAccount<'_, Mint>` ``. 12.0.0 depends on `spl-token-2022-interface` 4: with a fresh lock it fails the same way, and relocked from the committed lock its `spl-token-confidential-transfer-proof-extraction` 0.7.0 fails first with `` E0308 expected `Instruction`, found `solana_instruction::Instruction` `` |
| `spl-token-group-interface` | 0.7.1 | 0.7.2 changes `TokenGroup::update_authority` to `MaybeNull<Pubkey>`, and `spl-token-2022` 10.0.0 fails: `` E0308 expected `&OptionalNonZeroPubkey`, found `&MaybeNull<Pubkey>` `` |
| `spl-token-metadata-interface` | 0.8.0 | 1.0.0 and 1.0.1 compile, but `spl-token-2022` 10.0.0 implements `Extension` only for 0.8's `TokenMetadata`, so reading the metadata extension fails: `` E0277 the trait bound `TokenMetadata: Extension` is not satisfied `` |
| `thiserror` | 1.0.69 | `anchor-lang` 1.1.2 depends on `thiserror` ^1 and its prelude re-exports it. 2.0.18 to 2.0.21 fail with `` E0659 `thiserror` is ambiguous ``; 2.0.0 to 2.0.17 do not resolve, since `spl-list-view` 0.1.1 requires ^2.0.18 |

`serde` 1.0.229, the pinned release, was yanked after the lock was generated. The committed lock still builds under
`--locked`, but a lock generated afresh from the manifest fails to resolve until the pin moves to another release.

The Anchor 0.29 crate list's remaining crates stay out, because no release of any of them supports Solana 3:

| Crate | Newest release and what it needs |
| ----- | -------------------------------- |
| `pyth-sdk-solana` | 0.10.6 accepts `solana-program` >=1.10 but fails to build on 3.0.0: it derives borsh 0.10 traits on `Pubkey`, which Solana 3 implements for borsh 1 only, `` the trait bound `Pubkey: BorshSerialize` is not satisfied `` |
| `spl-account-compression` | 1.0.0 requires `anchor-lang` ^0.31 and `solana-program` ^2 |
| `mpl-token-auth-rules` | 1.5.1 requires `solana-program` <1.19 and borsh <0.11 |
| `switchboard-solana` | 0.30.4 requires `anchor-lang` ^0.30.1, which requires `solana-program` ^1.17.3 |
| `switchboard-v2` | 0.4.0 requires `anchor-lang` ^0.28 and `solana-program` >=1.16, <1.17 |

#### Scenario: A native program (manual)

- **WHEN** the Playground's default Native starter, which imports `solana_program`, is sent to `/build`
- **THEN** the response's `stderr` ends without `error: could not compile`

#### Scenario: A Token-2022 program (manual)

- **WHEN** a program that unpacks a `spl_token_2022::state::Mint` with `StateWithExtensions` and invokes
  `spl_token_2022::instruction::transfer_checked` is sent to `/build`
- **THEN** the response's `stderr` ends without `error: could not compile`

#### Scenario: An import outside the set (manual)

- **WHEN** a program that imports `switchboard_solana` is sent to `/build`
- **THEN** the response's `stderr` holds the unresolved crate error that names `switchboard_solana`

#### Scenario: The manifest is read (manual)

- **WHEN** a reviewer reads `server/programs/Cargo.toml`
- **THEN** every dependency carries an exact version, and the list matches the requirement

### Requirement: The stable route builds no IDL

The stable `/build` route SHALL NOT compile or run the `idl-build` feature and SHALL NOT parse the program source for
an IDL. Every response SHALL carry the key `idl` with the value `null`, so clients that read the key keep parsing
the response.

#### Scenario: An Anchor program is built (manual)

- **WHEN** an Anchor program that compiles is sent to `/build`
- **THEN** the response is HTTP 200 with the keys `stderr`, `uuid`, and `idl`, and `idl` is `null`

#### Scenario: The server's dependencies are read (manual)

- **WHEN** a reviewer reads `server/Cargo.toml`
- **THEN** it has no `anchor-syn` dependency

### Requirement: A build that fails outside the compiler is a server failure

When `cargo-build-sbf` exits non-zero and its output carries no compile error, the stable `/build` route SHALL
answer with the error "Build failed on the server" and SHALL NOT return the build output, which names server paths
and the toolchain. The server SHALL log the output's last 4096 characters. A compile error SHALL still return its
full output.

#### Scenario: A dependency that does not resolve (manual)

- **WHEN** a program's build fails before compiling, for example on a dependency the lock cannot resolve
- **THEN** `/build` answers with "Build failed on the server", and the server log holds the cargo error
