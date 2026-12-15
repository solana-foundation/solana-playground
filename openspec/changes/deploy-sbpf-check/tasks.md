# Tasks

All tasks belong to HOO-3097 and land in one PR. They run in order.

## 1. Reading a binary's version and the cluster's feature

- [x] 1.1 Add `sbpfVersionOf`, `isProgramElf`, `isOldSbpf` and `fetchIsOldSbpfRefused` in `client-v2/src/entities/program-binary/model/sbpf.ts`, exported
      from the entity's `index.ts` (HOO-3097). Verify: its in-source tests read `e_flags` of a v0 and a v3 header, of
      bytes inside a larger buffer, read the legacy `0x20` as v2, give no version for unknown flags and for bytes that
      are not a 64-bit ELF, refuse v0 to v2 and not v3 or v4, and read devnet's feature
      account as refused and a missing, pending or foreign account as not.
- [x] 1.2 Move the "Program is not built" test to `isNotBuiltError` in `client-v2/src/utils/server-error.ts` and use
      it in `features/cli-deploy/model/program.ts` (HOO-3097). Verify: the in-source tests of both modules pass, and
      `DownloadProgram.test.tsx` passes unchanged.

## 2. The deploy's binary check

- [x] 2.1 Add `checkBinary` in `client-v2/src/commands/deploy/check-binary.ts` and make it the last of the deploy
      command's `preChecks`, make the handler upload the bytes it passed, and have the Flow open Build with a request for
      a new build when the check stops for the build (HOO-3097; depends on 1.1 and 1.2). Verify: `check-binary.test.ts`, and
      `views/flow/state/stage.test.ts` for the Build step, have an outer `describe` per scenario of the
      `client-v2-deploy` delta not marked `(manual)`, titled `client-v2-deploy: <scenario>`, and each passes;
      `deploy.test.ts`, `deploy-run.test.ts`, `BaseBuild.test.tsx` and `status.test.ts` pass with the check in place.

## 3. Before the PR

- [x] 3.1 Run `yarn lint`, `yarn check-format`, `yarn test-types`, the unit tests and `yarn gates:check` in
      `client-v2` (HOO-3097; depends on 2.1). Verify: each passes, and `gates:check` names no scenario of this change.
- [ ] 3.2 Deploy from the Deploy stage against a local build server (HOO-3097; depends on 2.1). Verify: a build from
      a build the server no longer holds stops with "Build it again, then deploy" and nothing is built; after
      Build, then Deploy, the deploy to devnet succeeds; an imported v0 `.so` stops before any transaction with the
      `--arch v3` message.

## Workflow follow-up

- Archive the change in the PR that ticks its last task, on a human's yes.
