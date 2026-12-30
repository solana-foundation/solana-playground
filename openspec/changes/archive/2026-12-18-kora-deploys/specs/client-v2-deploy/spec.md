# Spec Delta

## ADDED Requirements

### Requirement: The deploy action is plain on the Kora path

While the Kora path is offered (`client-v2-kora-deploy`), the stage's deploy action SHALL read "Deploy to devnet" ("Redeploy to devnet" for an existing program) with no play mark and no pill, and the who-pays line under it SHALL end in a "Change" link (`aria-label="Change who pays"`). Elsewhere the action and the line SHALL stay as they are.

#### Scenario: Devnet with the flag on (manual)

- **WHEN** a signed-in user opens the built Deploy stage on devnet in a build with the flag on
- **THEN** the action reads "Deploy to devnet" with no play mark, and the line under it reads "Free, paid by Kora · Change"

#### Scenario: Signed out on devnet (manual)

- **WHEN** a signed-out user opens the built Deploy stage on devnet in a build with the flag on
- **THEN** the action reads "Deploy to devnet" with no play mark, and the line under it names the Playground wallet as in "The stage names who pays", followed by " · Change"

#### Scenario: Flag off (manual)

- **WHEN** the same stage opens in a build without the flag
- **THEN** the action keeps its play mark and the line has no "Change"

### Requirement: Change lists both ways

"Change" SHALL open a menu (`role="menu"`) of two `menuitemradio` items, the current one checked: "Deploy free with Kora", described "Solana's devnet paymaster pays the rent. Closes after 7 days with no transactions.", and "Deploy with your own wallet", described "Your wallet pays about {cost} SOL in rent and keeps the upgrade authority." ("Upgrade …" for an existing program). Picking one SHALL set the path for the project's next deploy without deploying.

#### Scenario: Pick own SOL (manual)

- **WHEN** the user presses "Change" and picks "Deploy with your own wallet"
- **THEN** the menu closes, the line names the Playground wallet as in "The stage names who pays", and no deploy starts

#### Scenario: Signed out (manual)

- **WHEN** a signed-out user presses "Change"
- **THEN** the Kora item's description ends "Asks you to sign in with GitHub."

### Requirement: The menu locks the way an upgrade cannot take

For an existing program, the item for the path its upgrade authority rules out SHALL be disabled (`aria-disabled="true"`) and say why: "The Kora paymaster holds this program's upgrade authority. To use your own wallet, deploy it as a new program." or "Your wallet holds this program's upgrade authority, so upgrades use your own SOL."

#### Scenario: Redeploy of a Kora program (manual)

- **WHEN** the user presses "Change" for a program whose upgrade authority is the paymaster
- **THEN** "Upgrade with your own wallet" is disabled with the first reason, and "Upgrade free with Kora" is checked

### Requirement: Path events

The `features/deploy` slice SHALL emit `deploy_path_picked` when the user picks an item under "Change", with `path` (`kora`, `own_sol`) and `redeploy` (boolean), and `deploy_quota_refused` when the quota route refuses a Kora deploy, with `reason` (`signed_out`, `over_allowance`) and `tier` (`newcomer`, `established`, `unknown`). Neither SHALL carry an address, a program id or an amount.

#### Scenario: Pick events

- **WHEN** the user picks "Deploy with your own wallet" for a new program
- **THEN** `deploy_path_picked` is sent with `path: "own_sol"` and `redeploy: false`

### Requirement: Closing warning event

The `features/deploy` slice SHALL emit `deploy_closing_warned`, with no parameters, once per program and session when the Deploy stage shows the closing warning of `client-v2-kora-deploy`.

#### Scenario: Warning shown twice

- **WHEN** the closing warning shows, the user leaves the Deploy stage and comes back
- **THEN** `deploy_closing_warned` has been sent once

## MODIFIED Requirements

### Requirement: The stage names who pays

Before a deploy, the Deploy stage SHALL show one line naming the wallet that
pays: "From your Playground wallet · {short address} · {balance} SOL",
the address shortened in the middle and the balance to up to four decimals
("0 SOL" when empty). With two or more Playground accounts, the line SHALL
name the paying account in place of the wallet: "From {account} · {short
address} · {balance} SOL", the account the wallet chip's header names. With no Playground wallet yet, the line
SHALL read "From your Playground wallet · free devnet SOL" on devnet, the
only network the design's line names, and "From your Playground wallet" on
every other network, whether or not it airdrops, and while the cluster is
unknown.
While the current path is Kora (`client-v2-kora-deploy`), the line SHALL read
"Free, paid by Kora" in place of all of the above.
The deploy action SHALL stay pressable without a wallet once the program is
built. Inside a sentence the deploy action and every line of the stage SHALL
name the network in lower case ("Deploy to devnet", "Deployed to mainnet");
standalone labels (pickers, chips, Explorer links) keep it capitalised.

#### Scenario: No wallet yet (manual)

- **WHEN** a browser with no Playground wallet opens the built Deploy stage
- **THEN** the who-pays line reads "From your Playground wallet · free devnet
  SOL" and "Deploy to devnet" is pressable

#### Scenario: Two Playground accounts (manual)

- **WHEN** the Playground wallet holds two accounts, "Wallet 2" is current, and the user opens the built
  Deploy stage
- **THEN** the who-pays line reads "From Wallet 2 · {short address} · {balance} SOL"

#### Scenario: Kora path (manual)

- **WHEN** the current path is Kora on the built Deploy stage
- **THEN** the who-pays line reads "Free, paid by Kora"

### Requirement: The result card says what happened and what it cost

After a successful deploy, the stage SHALL show a result card (`role="status"`,
`aria-label="Deploy result"`) headed "Deployed to {network}" for a first
deploy and "Upgraded. The program id stays the same." for an upgrade. The
card SHALL show the program id shortened in the middle with a copy button,
"Cost {amount} SOL" (the SOL the paying wallet spent on the run, fees
included; omitted for a record without one), the time, "View on Explorer
({network})" and, when the record has a signature, "Transaction
({network})". Every Explorer link SHALL name the record's network in its
label and open that network.
After a Kora deploy, the card SHALL show "Free, paid by Kora" in place of the
cost, and "Closes after 7 days with no transactions · {date}", the date of
`client-v2-kora-deploy`'s closing date.

#### Scenario: Upgrade result (manual)

- **WHEN** a deployed program is redeployed from the stage
- **THEN** the card reads "Upgraded. The program id stays the same." and
  shows a cost

#### Scenario: Kora result (manual)

- **WHEN** a first Kora deploy succeeds from the stage on 4 December
- **THEN** the card reads "Deployed to devnet", shows "Free, paid by Kora",
  "Closes after 7 days with no transactions · 11 Dec" and no cost

### Requirement: The assistant's approvals ask with the cost

The assistant's approval card for a deploy SHALL be titled "Deploy {program}
to {network}? It costs about {cost} {network} SOL from your Playground
wallet.", with `{network}` lowercase ("devnet"), where `{cost}` is estimated
from the built program's size. When a connected wallet, not the Playground
wallet, pays, the sentence SHALL end "from your wallet.". While the network is
unknown, the question SHALL name "the network" and the cost SHALL read plain
"SOL" ("It costs about {cost} SOL from …"). When no estimate is available the
second sentence SHALL be left out. When the deploy takes the Kora path, the
second sentence SHALL read "It's free, paid by Kora." The card for a build SHALL be titled "Build
{program}?". `{program}` is the project's name.

#### Scenario: Deploy approval names the cost (manual)

- **WHEN** the assistant asks to deploy a built program on devnet, paid by the
  Playground wallet
- **THEN** the card reads "Deploy {project} to devnet? It costs about
  {cost} devnet SOL from your Playground wallet." with Allow and Deny

#### Scenario: Kora approval (manual)

- **WHEN** the assistant asks to deploy a new program on devnet on the Kora path
- **THEN** the card reads "Deploy {project} to devnet? It's free, paid by
  Kora." with Allow and Deny

### Requirement: Deploy events

The `features/deploy` slice SHALL emit, with prefix `deploy`:

- `deploy_started` when a deploy starts from the stage, with `cluster` (the
  network's name), `redeploy` (boolean) and `path` (`kora`, `own_sol`);
- `deploy_succeeded` when it finishes, with `cluster`, `redeploy` and `path`;
- `deploy_failed` when it stops with an error, with `cluster`, `path` and
  `step` (`funding`, `buffer`, `write`, `deploy`, `checks`, `quota`);
- `deploy_sol_needed_shown` when the "Not enough SOL" card shows, with
  `cluster` and `reason` (`signed_out`, `no_faucet`, `airdrop_off`,
  `airdrop_failed`);
- `deploy_backup_shown`, `deploy_backup_saved` and `deploy_backup_dismissed`
  for the backup line, with no parameters.

No event SHALL carry an address, a program id, a signature or an amount.

#### Scenario: Events of a stage deploy (manual)

- **WHEN** a deploy from the stage succeeds
- **THEN** `deploy_started` and `deploy_succeeded` are sent with the same
  `cluster` and `path`
