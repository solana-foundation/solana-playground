# Proposal

## Why

Since SIMD-0500 (HOO-3097), devnet, testnet and mainnet-beta refuse to deploy or upgrade an sBPF v0, v1 or v2
program. The refusal comes at the deploy instruction, after the buffer is paid for and written, and the client then
retries five times and reports "might be an RPC related issue". #269 makes the build server emit sBPF v3, but some
binaries still reach a deploy:

- a Playground build made before that release, which the new server no longer holds ("Program is not built") or
  which an old server instance still serves as v0 during the rollout;
- an imported `.so` built for an old version;
- a build from a custom build server that still emits v0, such as api.solpg.io.

## What Changes

- A deploy checks the binary it would upload before any SOL moves. The check is the deploy command's last pre-check,
  so a deploy from the Deploy stage and a `deploy` typed in the terminal both run it.
- The check reads the binary's sBPF version from its ELF header, and with one account read whether the selected
  cluster has activated SIMD-0500. When the feature cannot be read, an old version counts as refused, as every
  public cluster refuses it. A binary that is not a 64-bit ELF goes on, and the cluster judges it. A v0 binary goes
  on where the feature is not active, as on an older local validator.
- A Playground build the server no longer holds, or one the cluster refuses, prints a warning in the terminal,
  builds again and deploys the new build. When that build fails, holds no binary, or is still an old version, the
  deploy stops before any send and says what to do: fix the build, build again, or choose a build server that builds
  sBPF v3.
- An imported binary the cluster refuses stops the deploy before any send, and the message names
  `cargo build-sbf --arch v3`.
- "Deploy last build", after a failed build, deploys the last good build only when the check passes it; otherwise
  the check builds again as above.
- The test for the build server's "Program is not built" answer is declared once, in `utils/server-error.ts`, and
  shared by the deploy check and the CLI deploy guide's download. The download's behaviour does not change.
- A build-server answer that is not a program binary stops the deploy before building or sending, and is reported
  to error tracking.
- Telemetry: no event is added, renamed or removed. A deploy from the Deploy stage that the check stops is already
  `deploy_failed` with step `checks`; a `deploy` typed in the terminal sends no deploy event, before or after this
  change. The funnel events of the deploy step keep firing as before.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `client-v2-deploy`: adds the binary check before a deploy, and narrows "A failed last build asks in the panel" so
  that "Deploy last build" deploys the last good build only when the check passes it.

## Impact

- Code: `client-v2/src/commands/deploy/check-binary.ts` (new pre-check) and `deploy.ts` (its place in `preChecks`);
  `client-v2/src/entities/program-binary/model/sbpf.ts` (the ELF version and the cluster's feature);
  `client-v2/src/utils/server-error.ts` (`isNotBuiltError`); `client-v2/src/features/cli-deploy/model/program.ts`
  (uses it).
- Network: one `getAccountInfo` of the SIMD-0500 feature account per deploy whose binary is v0 to v2, on the
  selected connection; one more `GET /deploy/<uuid>` from the build server per deploy of a Playground build, since
  the check and the upload each fetch the binary.
- Out of scope: the "Download .so" button of the CLI deploy guide, which still saves an old binary without a
  warning; replacing the retry message "might be an RPC related issue" for other refusals at the deploy
  instruction; a check in the Build stage before any deploy; the server's own refusal of old builds; uploading the bytes the
  check read rather than downloading them again (a `TODO` in `processDeploy` records it).
