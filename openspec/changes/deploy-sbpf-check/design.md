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
- Say what to do when a build cannot deploy, and leave building to the user: a deploy never starts a build the user
  did not ask for.

**Non-Goals:**

- Telling apart why a binary that is not an ELF was refused; the cluster's own error stays as it is.
- Checking binaries anywhere other than a deploy (the Build stage, the CLI guide's download).

## Decisions

**A pre-check, last in `preChecks`.** Pre-checks run before the handler marks the deploy as loading and before
`PgDeployRun` starts, so a stop there sends nothing and leaves no run to unwind. Last, because it needs the build
`checkProgram` may have just made, and nothing after it builds. Like `checkNotMainnet` and `checkNetwork`, it checks
only a fresh deploy: the same command pauses and resumes a run under way, and that call checks nothing.
Alternative: check in `processDeploy`, where the binary was fetched. Rejected: the handler has already started its
run and shows its progress when it gets there.

**Stop, never build.** A build the server no longer holds, or one the cluster refuses, stops the deploy with what to
do, and the user builds again from the Build step. Alternative: build again inside the check and deploy the new
build, which the first version of this change did. Rejected after a manual test on 2026-12-15: the Flow switched to
the Build stage and deployed on its own, which nobody asked for, and a deploy that builds is hard to tell from a
deploy that hangs.

**Build carries the request for a new build.** The check throws a `StaleBuildError`, which the Flow tells from a
failed deploy, as it tells a `NetworkRefusedError`. It opens Build and records a `stale` build failure there, as a
deploy refused for sign-in or a busy service already does (HOO-2919), and both build statuses leave "done", so the
step is not green and a stopped rebuild comes back to the request. The failure clears only when a build finishes.
Alternative: leave Build as it was and rely on the terminal's error. Rejected after the manual test: Build stayed
green, and nothing there said to build again.

**The cluster's feature account, not a list of clusters.** One `getAccountInfo` of
`B8JJXCy5amZyWG9r7EnUYLwzXSXTxG7GZ1qZ1qggo83g` on the selected connection says whether this cluster refuses
v0 to v2: an account owned by `Feature111…` whose data starts with `1` (bincode `Option<u64>`, then the activation
slot). Read only when the binary is v0 to v2, so a v3 deploy makes no extra call. Alternative: refuse on devnet,
testnet and mainnet-beta by name. Rejected: a local validator and Surfpool differ by version, and a hard-coded
list would refuse a cluster that still deploys v0. When the read fails, an old binary counts as refused: every
public cluster refuses it, and a needless rebuild costs less than a deploy that pays for a buffer and fails.

**The version from `e_flags`.** `cargo-build-sbf --arch` writes the sBPF version into the 64-bit ELF header at
offset 48: 0 to 4, or `0x20`, which toolchains before `--arch v3` wrote for v2. Flags no loader version knows give
no version, and the check lets the cluster judge them. Bytes that are not a 64-bit little-endian ELF stop the deploy,
from either source: a program is always an ELF, and uploading anything else pays for a buffer the loader refuses.
An imported file says which file to import; a build-server answer is reported to error tracking, since the server
only ever serves a program.

**Upload the bytes the check passed.** The check keeps the Playground build it passed, with its `uuid`, and the
handler takes it once (`takeCheckedBinary`), so what is uploaded is what was checked and the binary is downloaded
once. Nothing builds between the check and the handler now that the check never builds, so the bytes under that
`uuid` are still the build's. Each check clears what the last one kept, and a check that stops keeps nothing. The
handler downloads only when the check kept no bytes.

**A move during the check stops the deploy.** The check notes the open project and the endpoint of the selected
connection when it starts, and compares them when it ends. The endpoint, not the connection: a commitment change
makes a new connection to the same network. A move replaces whatever the check ended with, since that result
belongs to another program or cluster, and keeps it as the error's `cause` and in the log. A Stop the user pressed
is rethrown as it is, so it stays a quiet stop.

**`isNotBuiltError` in `utils/server-error.ts`.** The deploy check and the CLI guide's download both need the
server's "Program is not built" answer, so the test lives beside `PgServerError` and both import it. The CLI
guide's `downloadFailure` keeps its result type.

**The sBPF reads in their own entity, `entities/program-binary`.** `sbpfVersionOf`, `isProgramElf`, `isOldSbpf` and
`fetchIsOldSbpfRefused` know about Solana programs and nothing about the UI or the deploy, which is what an entity holds; `shared` holds no
domain knowledge. `entities/program` holds the program gallery's listing, which shares nothing with a binary, so
the import-graph check would split them anyway. The check itself stays in `commands/deploy`, beside the other pre-checks, since `src/commands/` is a runtime module
that is never moved.

## Risks / Trade-offs

- [A server that still builds v0 makes the same build again after the user rebuilds] → The refusal's message says
  so in advance and names a build server that builds sBPF v3. The rollout of `v1.1.3` finished on 2026-12-15, so it
  fits a custom server that still builds v0.
- [A user who deploys a stale build must press Build, then Deploy] → One more press, in exchange for a deploy that
  never builds on its own; the message names both steps.

## Migration Plan

Nothing to migrate: the check reads only what each deploy already has. Rolling back the client removes the check,
and deploys behave as before.
