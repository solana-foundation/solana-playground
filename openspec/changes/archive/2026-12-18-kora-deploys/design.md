# Design

## Context

See [proposal.md](proposal.md) for why. What shapes the approach:

- **The deployer.** `deployer.devnet.solana.com` is a standard Kora node
  (2.2.0-beta.8 on 2026-12-02) with the `deploy_authority` plugin and a deploy
  registry program. Its documented setup is
  `examples/devnet-deploy-paymaster/` in `solana-foundation/kora`, and its
  reference client is `crates/kora-deploy/`, both read at
  `bd2b3731779ad8854f76486f59f7f326ba71ef7d`. Clients use only the generic
  methods `getPayerSigner` and `signAndSendTransaction`; the node fills the
  fee payer's signature. It asks for no credentials, and will stay public: the
  Foundation runs it for Playground and mitigates abuse on its side
  (2026-12-09). `getConfig` answers 405, so its live limits are unknown. A probe deploy with `kora-deploy` 0.2.0
  on 2026-12-02 (program `7YXCuLYZpgJx62muThviyCf5uumMRb2A8rUBP29uKVX`) left the
  payer `FEvT5nka9qBSXryv65P8ScjvGtfLUE7LgPu1rzuJ38h8` as upgrade authority.
- **`kora-deploy`'s sequence** (loader v3):
  1. create and initialise the buffer, the payer as rent payer and buffer
     authority, signed by the buffer keypair;
  2. one `Write` per chunk, authority the payer;
  3. one transaction with `DeployWithMaxDataLen` (payer as payer and upgrade
     authority, the buffer marked signer) and the registry's `Register`
     (accounts: payer, program, owner wallet, entry PDA `[program]` under the
     registry program, System program; data `[0]`), signed by the program
     keypair, the buffer and the wallet. Registering in the same transaction
     keeps anyone from registering first.
  4. an upgrade writes a new buffer the same way, then sends `Upgrade` with
     the owner wallet appended as a read-only signer, which the plugin checks
     against the registry. A binary that outgrew the program data needs no
     extend: since SIMD-0433, active on devnet, `Upgrade` resizes the program
     data to the new binary from the buffer's rent. `kora-deploy` sent
     `ExtendProgramChecked` first until solana-foundation/kora#853, which the loader no longer has (SIMD-0164
     was closed and agave#11685 removed it), and the plugin refuses plain
     `ExtendProgram`, so the flow sends neither.
  5. a failed run closes the buffer with `close_any`, authority and recipient
     the payer.
- **Today's deploy.** `processDeploy` in
  `client-v2/src/commands/deploy/deploy.ts` (about 730 lines) runs the own-SOL
  flow; `BpfLoaderUpgradeable` holds the paced, retried buffer writes and
  `PgDeployRun` the progress the stage shows. The command has no options;
  `createOptions` in `commands/create.ts` adds them.
- **Tiers.** The agent route's tier rule (`ledger.mjs`: `githubCreatedAt`
  older than the newcomer age) and `learnAccountAge` live in
  `features/agent`, reachable from `api/` through `features/agent/server.mjs`.
  The session comes from `features/auth/server.mjs` (`readSession`).

## Goals / Non-Goals

**Goals:**

- The Kora flow reuses today's pacing helpers and progress, and leaves
  `BpfLoaderUpgradeable.loadBuffer` as it is. `processDeploy` changes only to
  share the binary checks and to drop its extend step, which no network takes
  any more.
- The deployer's calls go through one object, so a new address or transport
  changes one place.
- Every rule in `client-v2-kora-deploy` is testable without the network,
  against a fake deployer.

**Non-Goals:**

- Resuming an interrupted deploy (`kora-deploy --resume`): a failed run
  closes its buffer and starts over.
- Reading the deployer's limits, balance or reaper settings.

## Decisions

### D1. Where the code lives

- `features/deploy/model/kora/`: the transport, the transaction builders
  (registry, deploy, upgrade, close), the flow, the refusal mapping.
- `features/deploy/model/path.ts`: `deployPathFor`, the one rule for the
  path, and the per-project pick.
- `features/deploy/ui/BaseDeployPathMenu.tsx` (the "Change" menu) and
  `BaseProgramCloses.tsx` (the closing date), composed by
  `views/flow/stages/BaseDeploy.tsx` and `views/flow/header/StageBar.tsx`.
- `features/deploy/server/quota.mjs`, exported through a new
  `features/deploy/server.mjs`: the grant, the user id, the allowance.
  `api/deploy-quota.mjs` composes it with `features/auth/server.mjs` and
  `features/agent/server.mjs`. A route may reach several slices through
  their `server.mjs`; a feature may not import another, so the tier rule is
  read in the route, not in `features/deploy`.
- `commands/deploy/deploy.ts` gets the options and hands a Kora run to the
  flow; it may import from `features/deploy`.

*Alternative:* a new `features/kora-deploy` slice. Rejected: the stage's
button needs both paths, and two features cannot import each other.

### D2. The transport

```ts
interface KoraTransport {
  getPayer(): Promise<PublicKey>;
  signAndSend(txBase64: string, userId: string): Promise<string>; // signature
}
```

`transportFor(url)` posts JSON-RPC to `REACT_APP_KORA_URL`; tests use a
recording fake. The browser calls the deployer directly; no proxy is planned,
since the deployer is public by the Foundation's decision.

### D3. Transaction format

`kora-deploy` sends v1 transactions (`solana-foundation/kora#686`) and sizes
chunks for v1's larger packet. `@solana/web3.js`, which the client uses,
builds legacy and v0 only. The flow sends **legacy transactions** with the
chunk size `BpfLoaderUpgradeable` uses today. Kora's validator accepts legacy
messages, which is what its TypeScript SDK sends; that the live deployer does
is checked by task 1.1 before anything else is built.

*Alternative:* v1 through `@solana/kit`. Kept as the fallback if 1.1 fails;
it adds a second transaction library to the bundle.

### D4. The flow

`runKoraDeploy({ transport, connection, wallet, programKeypair, bytes,
grant, signal })`:

1. Check the connection's cluster is devnet, else throw (spec "runs on devnet
   only").
2. Read the program account: closed means reaped (refuse); absent means a
   first deploy; present means an upgrade, whose authority must be the payer
   and whose registry entry's owner must be the current wallet.
3. Build each transaction with the payer as fee payer, partially sign it with
   the keypairs it needs (buffer, program) and the wallet when it is an
   owner signer, then `transport.signAndSend`. The wallet signs through
   `PgWallet`, so an extension wallet signs as it does today.
4. Report steps through `PgDeployRun` ("buffer", "write", "deploy"). The
   writes go through a Kora writer of their own, not `loadBuffer`:
   `loadBuffer` simulates each write with the wallet as fee payer, which
   fails for an empty wallet, and adds ComputeBudget instructions, which the
   deployer's `allowed_programs` leaves out in the example config. The Kora
   writer sends plain `Write` instructions and reuses only the pacing and
   backoff helpers of `bpf-loader-upgradeable.ts`, exported for it.
5. On an error or a stop after the buffer exists, send `close_any` for it.

The registry program id and the payer come from the deployer
(`getPayerSigner`) and from a constant pinned to the example config,
`CPoBCCbvawmR2S6joHjXgfFkh9pGqzSixBe2BaBwbVkx`.

### D5. The path rule

`deployPathFor({ flagOn, cluster, signedIn, programAccount, payer, pick })`:
`own_sol` unless the flag is on and the cluster is devnet; for an existing
program, `kora` exactly when its authority is the payer; for a new one, the
pick, else `kora` when signed in and `own_sol` when signed out. The assignee
chose the signed-out default (2026-12-04) so that signed-out deploys from the
stage, the assistant and the tutorial, which airdrops fund today, keep
working. `features/deploy` may not import `features/auth`, so each caller
passes `signedIn`. A forced path that contradicts the authority returns a
refusal with the spec's sentence. The stage's pick is kept per project in
memory for the session; it is not persisted. The assistant's deploy resolves
with no pick (`withDefaultDeployPath`). The tutorial's deploy runner does not
go through the `deploy` command and stays on own SOL: its engine is built
around the wallet paying (balance, airdrop beat, cost card), and a Kora
branch there is follow-up work, HOO-3113 (the assignee's call, 2026-12-07).

### D6. The quota route

- **Grant:** a stateless token, `base64url(json).hmac`, holding the user id
  hash, the tier, the lamports reserved and an expiry one hour on, signed with
  `AUTH_SECRET`. Settle verifies the token and that its user matches the
  session; no table is needed until an enforcing ledger exists.
- **User id:** `HMAC-SHA256(AUTH_SECRET, "kora-user-id:" + user.id)`, hex.
  `AUTH_SECRET` is set in every environment; the label keeps this value from
  matching any other HMAC of the same secret.
- **Allowance:** `KORA_DEPLOY_MAX_LAMPORTS_NEWCOMER` and
  `KORA_DEPLOY_MAX_LAMPORTS_ESTABLISHED`, unset meaning no cap.

*Alternative:* a per-day ledger in Postgres. Rejected: the browser calls the
public deployer directly, so a client can skip our check, and a ledger would
bind nothing. The check stays advisory by design. It asks for sign-in and
gives the deployer a stable `user_id` per account; abuse protection is the
Foundation's (2026-12-09).

### D7. The stage and the stage bar

The designer's review of the first prototype (2026-12-04) set the shape: a
plain `BrandButton` reading "Deploy to devnet" with no play mark, the
who-pays line under it ending in "Change", which opens the installed
`shared/ui` dropdown menu; no info button. The 7-day rule is said after a
deploy, where it applies: the result card, the stage bar's "Closes {date}"
(`features/deploy/ui/BaseProgramCloses.tsx`, mounted by `StageBar`) and the
warning callout.

The closing date is the `blockTime` of `getSignaturesForAddress(program,
{ limit: 1 })` plus 7 days, the same reading the deployer's reaper makes. It
is read when the stage opens on a Kora program, after a deploy and after a
send from the Interact stage, and not on a timer.

### D8. Telemetry

`deploy_started`, `deploy_succeeded` and `deploy_failed` gain `path`;
`deploy_failed`'s `step` gains `quota`. The new events go into
`features/deploy/model/telemetry.ts` with doc comments, asserted through the
memory provider.

## Risks / Trade-offs

- [The live deployer refuses legacy transactions] → task 1.1 checks it before
  anything else is built; the fallback is D3's alternative.
- [The deployer changes its registry, plugin rules or limits] → the registry
  id and instruction layout sit in one module with tests pinned to
  `kora-deploy` at `bd2b373`; the question is with the maintainer.
- [Our check is advisory: a script can skip `api/deploy-quota`] → accepted:
  the deployer is public by the Foundation's decision, and the Foundation
  mitigates abuse (draining the payer, flooding the node) on its side.
- [Kora programs are closed after a week idle, and their ids die] → the
  result card, the stage bar and the warning say so; HOO-1786 handles a new
  id.
- [The reaper runs once a day, so a program may close up to a day after the
  date shown] → the date is the earliest closing; the warning starts 2 days
  before it.
- [An extension wallet must sign transactions it does not pay for] → the
  approval texts of the own-SOL path do not apply; the wallet's own prompt
  shows the deployer as fee payer.

## Migration Plan

Nothing migrates. `client-v2/.env.development` sets
`REACT_APP_KORA_DEPLOY=true`, so `yarn dev` has it on. Previews get it by
hand: set `REACT_APP_KORA_DEPLOY=true` in the Vercel project's Preview scope
only. The flag stays unset in Production; turning it on there is a separate
decision, after the product owners pick the default path. Rollback is unsetting the flag.

## Open Questions

- The allowance values per tier, once the deployer's own limits are known.
- The reaper's real threshold, if the maintainer's answer differs from the
  documented 7 days; one constant and the texts change with it.
