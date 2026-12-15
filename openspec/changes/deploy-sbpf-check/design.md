# Design

## Context

The deploy command (`client-v2/src/commands/deploy/deploy.ts`) runs its `preChecks` before the handler, and both the
Deploy stage and a typed `deploy` go through it. `checkProgram`, the last of them before this change, already builds
when there is no build and asks about a failed last build. The handler fetches a Playground build's binary with
`PgServer.deploy(uuid)`, or takes the imported bytes, and the first SOL moves when it creates the buffer. The browser
keeps only the build's `uuid`; the binary lives on the build server, and a rebuild reuses the same `uuid`.

## Goals / Non-Goals

**Goals:**

- Decide before any send, on the selected cluster, whether the binary can deploy.
- Recover a Playground build without the user's help, since building again is all it needs.

**Non-Goals:**

- Telling apart why a binary that is not an ELF was refused; the cluster's own error stays as it is.
- Checking binaries anywhere other than a deploy (the Build stage, the CLI guide's download).

## Decisions

**A pre-check, last in `preChecks`.** Pre-checks run before the handler marks the deploy as loading and before
`PgDeployRun` starts, and `checkProgram` already builds from there, so building again here behaves like a build the
user started. Last, because it needs the build `checkProgram` may have just made, and nothing after it builds.
Alternative: check in `processDeploy`, where the binary is fetched. Rejected: building inside the handler would run
a build during a deploy that already shows its progress, and the handler would have to restart its run.

**The cluster's feature account, not a list of clusters.** One `getAccountInfo` of
`B8JJXCy5amZyWG9r7EnUYLwzXSXTxG7GZ1qZ1qggo83g` on the selected connection says whether this cluster refuses
v0 to v2: an account owned by `Feature111…` whose data starts with `1` (bincode `Option<u64>`, then the activation
slot). Read only when the binary is v0 to v2, so a v3 deploy makes no extra call. Alternative: refuse on devnet,
testnet and mainnet-beta by name. Rejected: a local validator and Surfpool differ by version, and a hard-coded
list would refuse a cluster that still deploys v0. When the read fails, an old binary counts as refused: every
public cluster refuses it, and a needless rebuild costs less than a deploy that pays for a buffer and fails.

**The version from `e_flags`.** `cargo-build-sbf --arch` writes the sBPF version into the 64-bit ELF header at
offset 48: 0 to 4, or `0x20`, which toolchains before `--arch v3` wrote for v2. Flags no loader version knows give
no version, and neither do bytes that are not a 64-bit little-endian ELF: the check lets the cluster judge an imported
one. A build-server answer that is not an ELF stops the deploy instead, since the server only ever serves a program,
and uploading anything else pays for a buffer the loader refuses.

**Fetch the binary twice.** The check fetches the Playground build to read its version, and the handler fetches it
again to upload. The two cannot share a cache keyed by `uuid`, because a rebuild keeps the `uuid` and changes the
binary, and passing bytes from a pre-check to the handler would need state between them that nothing else has.
A binary is a few hundred kB, fetched from the same server a moment apart. The handler's second download keeps
no not-built handling, so a build the server drops between the two fails with the raw answer; a `TODO` in
`processDeploy` records the follow-up.

**`isNotBuiltError` in `utils/server-error.ts`.** The deploy check and the CLI guide's download both need the
server's "Program is not built" answer, so the test lives beside `PgServerError` and both import it. The CLI
guide's `downloadFailure` keeps its result type.

**The sBPF reads in their own entity, `entities/program-binary`.** `sbpfVersionOf`, `isProgramElf`, `isOldSbpf` and
`fetchIsOldSbpfRefused` know about Solana programs and nothing about the UI or the deploy, which is what an entity holds; `shared` holds no
domain knowledge. `entities/program` holds the program gallery's listing, which shares nothing with a binary, so
the import-graph check would split them anyway. The check itself stays in `commands/deploy`, beside the other pre-checks, since `src/commands/` is a runtime module
that is never moved.

## Risks / Trade-offs

- [During the rollout an old server instance still builds v0, and the rebuild returns v0 again] → The deploy stops
  before any SOL moves. Its message sends the user to a build server that builds sBPF v3, though a retry minutes
  later, once the new version serves, also passes; the rollout of `v1.1.3` finished on 2026-12-15, so the message
  now fits only a custom server that still builds v0.
- [A rebuild in a pre-check takes as long as a build, with only the terminal saying why] → The warning line names
  the reason before the build starts, and the Build stage shows the build as it runs.
- [A deploy confirmed with "Deploy last build" builds the current sources when the last good build cannot deploy,
  and that build fails] → The deploy stops with "The program did not build", the same outcome as deploying a build
  the cluster refuses, but before any SOL moves.

## Migration Plan

Nothing to migrate: the check reads only what each deploy already has. Rolling back the client removes the check,
and deploys behave as before.
