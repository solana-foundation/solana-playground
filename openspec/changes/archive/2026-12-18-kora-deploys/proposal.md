# Proposal

## Why

A first deploy on devnet needs about 1 SOL per 150 KB of program, and devnet
SOL is hard to get: the RPC faucet is closed and the web faucet is rate
limited. The Solana Foundation runs a Kora paymaster at
`deployer.devnet.solana.com` that pays the rent and the fees of a devnet
deploy (HOO-3053). Deploying through it lets a signed-in user put a program on
devnet with an empty wallet.

## What Changes

- A second way to deploy on devnet, through the Kora paymaster, behind the
  build flag `REACT_APP_KORA_DEPLOY` (on locally and in previews, off in
  production). With the flag off, nothing the user sees changes.
- One rule decides the way for each deploy: Kora for a new devnet program
  when the flag is on and the user is signed in; for an upgrade, the way the
  program was first deployed, read from its upgrade authority; the user's own
  SOL on every other network. The path is fixed per program at its first
  deploy, because the paymaster keeps the upgrade authority of a program it
  paid for.
- The Kora deploy flow, ported from the `kora-deploy` tool in
  `solana-foundation/kora`: the paymaster pays the buffer and the program's
  rent and every fee, holds the upgrade authority, and the user's wallet is
  recorded in the deployer's registry as the only key that can upgrade the
  program. The browser calls the deployer directly, through a small transport
  object: the Foundation keeps the deployer public, with no authentication
  (2026-12-09).
- A new route of ours, `api/deploy-quota`, that a Kora deploy asks before its
  first transaction. It refuses a signed-out user, finds the user's tier
  (newcomer or established GitHub account) and returns the `user_id` the
  deployer counts its limits by. Its allowances approve every request until we
  set them. User-visible consequence: a signed-out user is asked to sign in
  before a Kora deploy. The check is advisory: a client can skip it and call
  the deployer directly. Protecting the deployer from abuse is the
  Foundation's job, on its side.
- The Flow's Deploy stage, while the Kora path is offered: a plain "Deploy to
  devnet" button, and under it the who-pays line, "Free, paid by Kora" on the
  Kora path, ending in "Change", which lists both ways. The result card and
  the assistant's approval name Kora on that path.
- After a Kora deploy, the stage bar shows when the program closes: 7 days
  after its latest transaction, a date that moves with every transaction.
  From 2 days before, the Deploy stage warns that the next deploy will get a
  new program id.
- The terminal's `deploy` takes `--kora` and `--own-sol` to force a way. The
  assistant's `deploy_program` tool takes the default way. The tutorial's
  deploy step keeps the user's own SOL: its engine assumes the wallet pays,
  and a Kora path for it is follow-up work, HOO-3113 (the assignee's call, 2026-12-07).
- Telemetry, in the `features/deploy` slice: `deploy_started`,
  `deploy_succeeded` and `deploy_failed` gain `path` (`kora`, `own_sol`), and
  `deploy_failed` gains the step `quota`. New events: `deploy_path_picked`,
  `deploy_quota_refused` and `deploy_closing_warned`. No funnel event is
  removed or renamed; no funnel step's code changes.

## Capabilities

### New Capabilities

- `client-v2-kora-deploy`: which way a deploy pays, and the deploy through
  the Kora paymaster: its flow, its refusals, its closing date, its terminal
  flags and its build flag.
- `client-v2-deploy-quota`: our route that grants a Kora deploy, refuses a
  signed-out user, finds the tier and issues the `user_id` sent to the
  deployer.

### Modified Capabilities

- `client-v2-deploy`: the plain deploy button and "Change" on the Kora path;
  the who-pays line, the result card and the assistant's approval on the Kora
  path; the deploy events' `path` parameter and three new events.

## Impact

- Code: `client-v2/src/features/deploy` (the Kora flow, the path rule, the
  path menu, the closing date, telemetry, the quota's server module),
  `client-v2/src/commands/deploy` (the `deploy` command's flags and its
  hand-off to the Kora flow), `client-v2/src/views/flow/stages/BaseDeploy.tsx`,
  `client-v2/src/views/flow/header/StageBar.tsx`, a new
  `client-v2/api/deploy-quota.mjs` and the assistant's deploy tool.
- External system: `deployer.devnet.solana.com`, a Kora 2.2.0-beta.8 node run
  by the Solana Foundation for Playground, public and without authentication
  by the Foundation's decision (2026-12-09). The Foundation mitigates abuse
  (draining the payer, flooding the node) on its side. Its limits,
  balance and reaper settings are not published; the questions are with its
  maintainer.
- Out of scope:
  - binding allowances: with the deployer public, our check stays advisory,
    so no ledger table and no `api/` proxy are planned;
  - testnet, and Kora on mainnet;
  - a new program id chosen automatically after the deployer closes an idle
    program (HOO-1786); this change only detects the closed program and says
    so;
  - reworking the own-SOL deploy flow (`processDeploy`): it changes only to
    share the binary checks with the Kora path and to drop its extend step,
    since SIMD-0433 makes `Upgrade` resize the program data and no network
    takes the extend any more;
  - production: the flag stays off there until the product owners pick the
    default way.
- Linear: HOO-3053 and its children HOO-1780, HOO-1781, HOO-1783, HOO-1786,
  HOO-1787 and HOO-1789. HOO-1784 is superseded: the paymaster keeps the
  upgrade authority, and the wallet is registered instead.
