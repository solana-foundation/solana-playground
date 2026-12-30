# client-v2-deploy Specification

## Purpose

The Flow's Deploy stage puts the built program on the picked network from the
panel alone: it names who pays, shows the run's steps, asks its questions in
the panel, and keeps a history whose links open each record's network.

## Requirements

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

#### Scenario: Kora path

- **WHEN** the current path is Kora on the built Deploy stage
- **THEN** the who-pays line reads "Free, paid by Kora"

### Requirement: A deploy from the stage creates the wallet it needs

When the user presses the stage's deploy action and no wallet is connected,
the stage SHALL connect the Playground wallet before the deploy runs: the
first existing account, or a new account when the browser has none. No
dialog and no terminal question SHALL appear for it. A deploy typed in the
terminal SHALL keep the terminal's connect question.

#### Scenario: First deploy in a fresh browser (manual)

- **WHEN** a fresh browser builds the program and presses "Deploy to devnet"
- **THEN** a Playground wallet exists afterwards and no wallet dialog or
  terminal question appeared

### Requirement: The stage shows the run as steps

While a deploy started from the stage or the terminal runs, the stage SHALL
show, above its held deploy action, a progress region (`role="status"`,
`aria-label="Deploy progress"`) listing the steps in order: "Funding wallet"
(only when the run funds the wallet), "Preparing buffer", "Writing program,
{percent}%" and "Deploying" ("Upgrading" when the program exists). Each step
SHALL read as done, running or waiting. The terminal SHALL keep printing its
own lines.

#### Scenario: Steps of a first deploy (manual)

- **WHEN** a funded wallet deploys a program for the first time on devnet
- **THEN** the progress region shows "Preparing buffer", then "Writing
  program" with a rising percent, then "Deploying", and no "Funding wallet"

### Requirement: The stage funds the wallet only when the user asks

The Playground SHALL NOT request an airdrop the user did not ask for:
`wallet.automaticAirdrop` ("Automatic airdrop" in Settings) SHALL default to
off. When a deploy started from the stage finds the wallet's balance below
what the deploy needs, the run SHALL stop before anything is sent and the
stage SHALL show a "Not enough devnet SOL" card (`role="alert"`,
`aria-label="Not enough SOL"`; the title names the network) with the
balance, the amount needed, the wallet address with copy, a reason and
"Open faucet" (opens `https://faucet.solana.com` in a new tab, devnet and
testnet only). The reason and the card's first action SHALL be:

- on a network with a faucet while automatic airdrop is off: "Request devnet
  SOL from the faucet, or send SOL to the wallet below." and "Request
  airdrop", which runs the deploy again and requests the airdrop;
- when a public faucet needs a session and the user is signed out: "Sign in
  with GitHub to request devnet SOL." and "Sign in", after which the deploy
  runs again and requests the airdrop;
- on a network without a faucet: "This network has no faucet. Send SOL to
  the wallet below." and "Try again" (runs the deploy again);
- when the airdrop fails: "The faucet did not send SOL.", the faucet's
  answer, and "Try again" (runs the deploy again and requests the airdrop
  again);

An airdrop the run requests, on that press, or without a question when the
user turned automatic airdrop on, SHALL be the shortfall plus fee headroom,
capped at the network's faucet amount, and the stage SHALL show "Funding
wallet" as the first step. A deploy typed in the terminal SHALL keep its
airdrop question.

#### Scenario: Short wallet with automatic airdrop off (manual)

- **WHEN** a signed-in user with 0 SOL deploys on devnet from the stage with
  the default settings
- **THEN** the "Not enough SOL" card shows "Request airdrop", no airdrop is
  requested and the terminal asked nothing; pressing "Request airdrop"
  shows "Funding wallet" and deploys

#### Scenario: Airdrop refused (manual)

- **WHEN** a wallet with 0 SOL deploys on devnet from the stage, the user
  presses "Request airdrop", and the faucet refuses the airdrop
- **THEN** the "Not enough SOL" card shows the balance, the amount needed,
  the address, "Try again" and "Open faucet", and the terminal asked nothing;
  pressing "Try again" requests the airdrop again, with automatic airdrop off

### Requirement: A failed last build asks in the panel

When the last build failed and a deploy is started from the stage, the stage
SHALL ask in a dialog titled "The last build failed", with "Deploy last
build" and "Cancel", before anything is sent. "Cancel" SHALL stop the deploy
with nothing sent and no failure shown; "Deploy last build" SHALL deploy the
last good build. The terminal SHALL NOT ask the same question for that
run.

#### Scenario: Cancel the stale deploy (manual)

- **WHEN** the last build failed and the user presses Deploy, then "Cancel"
- **THEN** no transaction is sent and the stage shows no failure callout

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

#### Scenario: Kora result

- **WHEN** a first Kora deploy succeeds from the stage on 4 December
- **THEN** the card reads "Deployed to devnet", shows "Free, paid by Kora",
  "Closes after 7 days with no transactions · 11 Dec" and no cost

### Requirement: The backup line shows once per wallet

After a successful deploy paid by a Playground wallet, the result card SHALL
show a backup line (`aria-label="Keypair backup"`): "Your program on
{network} is tied to this browser's Playground wallet. Save the keypair so you
can update it from another browser.", `{network}` lowercase ("devnet"), with
"Save keypair" and "Not now". "Save
keypair" SHALL download the wallet's keypair file and hide the line for that
wallet; "Not now" SHALL hide it for that wallet. The choice SHALL be kept per
wallet address in this browser.

#### Scenario: Not now sticks (manual)

- **WHEN** the user presses "Not now" and deploys again with the same wallet
- **THEN** the backup line does not show

### Requirement: History links open each record's network

Each history record SHALL keep the network it was deployed to, the deploy's
transaction signature and its cost. Each row's Explorer link SHALL open the
record's network, whatever network is picked now, and its accessible name
SHALL name the deployment and that network capitalised ("View deployment
({program id}) on Explorer (Devnet)"). On a desk the link's text SHALL read
"Explorer (Devnet)"; on a phone it SHALL read "Explorer", since the row names
its network. Records written without a signature or cost SHALL still list.

#### Scenario: A devnet record viewed on testnet

- **WHEN** the history holds a devnet record and the picked network is testnet
- **THEN** that row's Explorer link reads "Explorer (Devnet)" and its address
  carries `cluster=devnet`

#### Scenario: A history link on a phone (manual)

- **WHEN** a 390 px wide screen shows a devnet record in the history
- **THEN** its link reads "Explorer" and is named "View deployment ({program
  id}) on Explorer (Devnet)"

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

#### Scenario: Kora approval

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

A press that ends before its path is known (a network or paymaster that did not
answer, a program no deploy can reach) SHALL send none of the first three, and
`deploy_succeeded` SHALL follow only a `deploy_started`.

No event SHALL carry an address, a program id, a signature or an amount.

#### Scenario: Events of a stage deploy (manual)

- **WHEN** a deploy from the stage succeeds
- **THEN** `deploy_started` and `deploy_succeeded` are sent with the same
  `cluster` and `path`

### Requirement: The facts of a first deploy sit in one card

Before the first deploy on the network picked (Spec 08's EMPTY-03), the Deploy
stage SHALL show the deploy's facts as rows of one card, under the title and
its line: a row named "Network" with the network's name and a "Change" link
that opens the settings on the network choice; a row named "IDL" with the
loaded IDL's program name, only while an IDL is loaded; once the program is
built and no deploy runs, the who-pays line of "The stage names who pays"; and
last, the program id, which unfolds into its keypair. The card SHALL leave out
the Network row while the cluster is unknown. After a deploy on the network
picked, the stage SHALL keep a card under the history with the IDL row, when an
IDL is loaded, and the program id.

#### Scenario: A built program before its first deploy (manual)

- **WHEN** a built project with a loaded IDL named "counter" opens the Deploy
  stage on devnet with no deployment there
- **THEN** one card lists Network "Devnet" with Change, IDL "counter", the
  who-pays line and the program id, in that order

#### Scenario: Change opens the network choice (manual)

- **WHEN** the user presses Change in the card's Network row
- **THEN** the settings open with focus on the network choice

### Requirement: A network with no deploy names where the others are

When the network picked has no deployment of the project and another network
has one (Spec 08's EMPTY-14), the Deploy stage, once the program is built and
the network is known, SHALL title itself "Nothing on {network}" and SHALL say
"This project has deploys on {other network}." with "Show {other network}" as a
link when the settings offer that network. Pressing the link SHALL switch the
connection to that network. The link SHALL be off while a deploy runs, because
a deploy stays on the network it started on (see "A deploy stays on the network
it started on") and the stage would then show another one.

#### Scenario: Deployed on devnet, mainnet picked (manual)

- **WHEN** the project has a devnet deployment and the picked network is
  mainnet
- **THEN** the title reads "Nothing on mainnet" and the line "This project has
  deploys on devnet. Show devnet"

#### Scenario: The switch waits for a running deploy (manual)

- **WHEN** a deploy runs on the network picked
- **THEN** "Show {other network}" is disabled

### Requirement: A deploy stays on the network it started on

A deploy SHALL send, simulate and confirm every transaction of its run on the
connection it took when it started, and its record and `deploy_succeeded`
SHALL name that connection's network, whatever network is picked while it runs.
The airdrop is the exception: the faucet funds the network picked now, so a
deploy that needs SOL SHALL end with "The network changed during the deploy,
so an airdrop would fund another network. Deploy again." when the endpoint
changed since it started, before it asks the faucet. When the starting
connection's network cannot be read (a custom endpoint whose genesis hash does
not answer), the run's network SHALL be unknown: the deploy goes on, and SHALL
add no history record and send no `deploy_succeeded`, rather than name the
network selected now. The scenarios are held by unit tests
(`deploy-run.test.ts`, `bpf-loader-upgradeable.test.ts`, `deploy-history.test.ts`,
`Deploy.test.tsx`).

#### Scenario: The network changes during the first reads (manual)

- **WHEN** the endpoint changes while a deploy reads its balance
- **THEN** the buffer, its writes and the deploy or upgrade are sent and
  confirmed on the starting network, and the record names it

#### Scenario: The network changes before an airdrop (manual)

- **WHEN** a deploy that needs SOL finds the endpoint changed since it started
- **THEN** it ends with the network-changed error and requests no airdrop

#### Scenario: The run's network cannot be read (manual)

- **WHEN** a deploy succeeds on a custom endpoint whose network cannot be read
- **THEN** the history gets no record and no `deploy_succeeded` is sent

### Requirement: A deploy from a connected wallet names its two approvals

When an extension wallet is current, the Deploy stage's who-pays line SHALL name it ("From {wallet} ·
{short address} · {balance} SOL") and, before a run, SHALL add "{wallet} asks twice: to send SOL for the
deploy, then to deploy." While the run waits on the extension's signature, the running step SHALL add
"Approve in {wallet} (1 of 2)" for the transfer and "Approve in {wallet} (2 of 2)" for the final deploy or
upgrade, and "Approve in {wallet} to close the buffer" when a failed or stopped deploy closes a buffer whose
authority already went to the wallet. The extension SHALL be the program's upgrade authority afterwards.

#### Scenario: Deploy from Phantom on devnet (manual)

- **WHEN** Phantom is current and holds enough devnet SOL, and the user presses "Deploy to devnet"
- **THEN** Phantom asks twice, the progress names each approval, and the program's upgrade authority is
  Phantom's address

### Requirement: Leftover SOL goes back to the connected wallet

After a deploy from an extension wallet ends — succeeded, failed, stopped or cancelled — and its buffer is
settled, the Playground wallet SHALL send the extension what it holds over its balance before the run,
less the transfer's fee, when that is more than the fee. SOL the Playground wallet held before the run
SHALL stay. A return that fails SHALL print how much stayed in the Playground wallet and SHALL NOT change
the deploy's result.

#### Scenario: Leftover after a deploy (manual)

- **WHEN** a deploy from Phantom succeeds and the Playground wallet holds 0.09 SOL over its balance
  before the run
- **THEN** the Playground wallet sends Phantom that amount less the fee, and its balance is back to what
  it was

#### Scenario: A failed deploy closes the buffer (manual)

- **WHEN** a deploy from Phantom fails after the buffer was written, before its authority went to Phantom,
  and the buffer is closed
- **THEN** the buffer's rent and the fee headroom go back to Phantom

### Requirement: A refused buffer write shows in the terminal

While a deploy writes its buffer, the first write in each round that the cluster refuses SHALL print one warning line:
"Warning: The cluster refused a buffer write ({message}), sending it again...". {message} is the first line of the
cluster's message for the refusal, or of the error's message when the cluster sent none, cut to 200 characters and ended with an ellipsis. Further refusals in the same
round SHALL print nothing more, and a send that fails after the deploy is stopped SHALL print nothing. This holds for
the Deploy stage, the terminal and a tutorial's deploy.

#### Scenario: A round of refused writes prints one line (manual)

- **WHEN** a deploy writes its buffer and the cluster refuses several writes in one round with "Transaction simulation
  failed: Insufficient funds for fee"
- **THEN** the terminal prints "Warning: The cluster refused a buffer write (Transaction simulation failed: Insufficient
  funds for fee), sending it again..." once for that round, and the refused chunks are sent again in the next round

#### Scenario: Each round that refuses a write prints its own line (manual)

- **WHEN** two rounds of a buffer write each land some chunks and have others refused
- **THEN** the terminal prints the refusal line twice, once per round

#### Scenario: A send that fails after a stop prints nothing (manual)

- **WHEN** a deploy is stopped while a buffer write is in flight, and that write then fails
- **THEN** the terminal prints no refusal line for it

### Requirement: A write the browser could not send counts as refused

A buffer write the browser could not send at all, or whose blockhash it could not fetch, SHALL print the refusal line with "Failed to fetch" as its message,
in every browser, whatever the browser's own words for it ("Load failed" in Safari, a "NetworkError" in Firefox). The
browser reports an RPC that is down, and a 429 sent without CORS headers, this way.

#### Scenario: A stopped validator prints a refusal line (manual)

- **WHEN** a deploy to Localnet is writing its buffer and the local validator stops
- **THEN** the terminal prints "Warning: The cluster refused a buffer write (Failed to fetch), sending it again..."

### Requirement: A buffer write with no answer counts as refused

A buffer write that gets no answer within 20 seconds SHALL print the refusal line with "No answer in 20 s" as its
message, under the once-per-round rule of "A refused buffer write shows in the terminal", and SHALL end its round: no
further chunk is sent in that round, and the stalled-round limit counts the round as any other. A write the cluster
answers within 20 seconds SHALL be unaffected by the limit. A stop while a write waits for its answer SHALL end the
deploy at once, with no refusal line.

#### Scenario: A write with no answer prints a refusal line (manual)

- **WHEN** a deploy to Localnet is writing its buffer and the local validator is paused, so a write gets no answer
- **THEN** 20 seconds after that write the terminal prints "Warning: The cluster refused a buffer write (No answer
  in 20 s), sending it again...", and the round sends no further chunk

#### Scenario: Writes that never answer end the deploy (manual)

- **WHEN** an RPC answers reads of the buffer but never answers its writes
- **THEN** each round prints the refusal line once, and after 5 rounds that land nothing the deploy fails with "The RPC
  kept refusing buffer writes: no chunk landed in 5 rounds in a row (last refusal: No answer in 20 s)"

### Requirement: A round prints one line for its refusals and rate limits

A buffer write the RPC answers with a rate limit it names (an HTTP 429 or a provider's rate-limit error) SHALL print
the "Reached rate-limits" warning line, and no refusal line; a tutorial's deploy prints it as a warning as the Deploy
stage does. A round SHALL print one of the two lines at most: the first that
happens. A round that printed the refusal line and is then rate-limited SHALL print no rate-limit line, and SHALL
still wait out the rate limit before the next round.

#### Scenario: A rate limit prints no refusal line (manual)

- **WHEN** the RPC answers a buffer write with a rate limit
- **THEN** the terminal prints "Warning: Reached rate-limits" and no refusal line

#### Scenario: A refusal and then a rate limit print one line (manual)

- **WHEN** the cluster refuses a buffer write and later in the same round the RPC rate-limits another
- **THEN** the terminal prints the refusal line only, and the next round starts after the rate-limit wait

### Requirement: The payer line offers Change on the Kora path

While the Kora path is offered (`client-v2-kora-deploy`), the stage's deploy action SHALL read "Deploy to devnet" ("Redeploy to devnet" for an existing program), and the who-pays line under it SHALL end in a "Change" link (`aria-label="Change who pays"`). Elsewhere the action and the line SHALL stay as they are.

#### Scenario: Devnet with the flag on

- **WHEN** a signed-in user opens the built Deploy stage on devnet in a build with the flag on
- **THEN** the action reads "Deploy to devnet", and the line under it reads "Free, paid by Kora · Change"

#### Scenario: Signed out on devnet

- **WHEN** a signed-out user opens the built Deploy stage on devnet in a build with the flag on
- **THEN** the action reads "Deploy to devnet", and the line under it names the Playground wallet as in "The stage names who pays", followed by " · Change"

#### Scenario: Flag off

- **WHEN** the same stage opens in a build without the flag
- **THEN** the action reads "Deploy to devnet", and the line names the wallet and has no "Change"

### Requirement: Change lists both ways

"Change" SHALL open a menu (`role="menu"`) of two `menuitemradio` items, the current one checked: "Deploy free with Kora", described "Solana's devnet paymaster pays the rent. Closes after 7 days with no transactions.", and "Deploy with your own wallet", described "Your wallet pays about {cost} SOL in rent and keeps the upgrade authority." ("Upgrade …" for an existing program). Picking one SHALL set the path for the project's next deploy without deploying.

#### Scenario: Pick own SOL

- **WHEN** the user presses "Change" and picks "Deploy with your own wallet"
- **THEN** the menu closes, the line names the Playground wallet as in "The stage names who pays", and no deploy starts

#### Scenario: Signed out

- **WHEN** a signed-out user presses "Change"
- **THEN** the Kora item's description ends "Asks you to sign in with GitHub."

### Requirement: The menu locks the way an upgrade cannot take

For an existing program, the item for the path its upgrade authority rules out SHALL be disabled (`aria-disabled="true"`) and say why: "The Kora paymaster holds this program's upgrade authority. To use your own wallet, deploy it as a new program.", "Your wallet holds this program's upgrade authority, so upgrades use your own SOL.", "Neither the Kora paymaster nor your wallet holds this program's upgrade authority.", or "This program has no upgrade authority, so nobody can upgrade it."

#### Scenario: Redeploy of a Kora program

- **WHEN** the user presses "Change" for a program whose upgrade authority is the paymaster
- **THEN** "Upgrade with your own wallet" is disabled with the first reason, and "Upgrade free with Kora" is checked

#### Scenario: Program someone else holds

- **WHEN** the user presses "Change" for a program whose upgrade authority is another address, or that has none
- **THEN** "Upgrade free with Kora" is disabled with the third reason, or with the fourth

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

### Requirement: A deploy succeeds only when its own transaction landed

This requirement covers deploys paid with the wallet's own SOL. A Kora deploy settles its final transaction and its
buffer as `client-v2-kora-deploy` says ("A failed Kora deploy returns the buffer's rent").

A deploy or upgrade SHALL succeed only when a final transaction it sent confirmed without an error, or, after a failed
confirmation, when the RPC names one of the final transactions it sent as successful. It SHALL report that
transaction's signature, never a failed one's. A buffer that reads as missing SHALL NOT count as success, since an RPC
can answer so for one that exists, and neither SHALL a newer deploy slot of the program, since an extend or another
deploy moves it too.

When no sent transaction is known to have succeeded, the deploy SHALL have failed if the buffer still shows, or if it
reads as missing and the program's deploy slot is the one read before the final send, or the program still does not
exist. In every other case, a failed read of the buffer or the program included, the outcome is unknown: the deploy
SHALL send no close and SHALL end with "Could not confirm whether the program was deployed. Check {program id} before
deploying again. Its buffer {address} may still hold SOL. Run `solana program close --buffers` to get it back."

The deploy SHALL keep the buffer's record until a final transaction is known to have succeeded or a close of the buffer
confirms. When a deploy fails after its buffer's creation confirmed, a buffer that reads as missing SHALL be named, in
the terminal or in the error the Deploy stage shows, with the last two sentences of that line, and with "Check {program
id} before deploying again." before them once the final transaction was tried. The command SHALL name the read-buffer
RPC with `-u '<url>'` when the cluster has one.

#### Scenario: A failed deploy whose buffer reads as missing

- **WHEN** the final transaction of a first deploy or an upgrade fails, the RPC answers no account for the buffer, and
  the program did not change
- **THEN** the deploy fails, no close is sent, the terminal names the program to check, the buffer and the close
  command, and the buffer's record is kept

#### Scenario: A deploy that landed though its confirmation failed

- **WHEN** the final transaction lands while its confirmation times out, and the retry fails on the consumed buffer
- **THEN** the deploy succeeds with the landed transaction's signature, and the buffer's record is removed

#### Scenario: Another transaction moved the program's deploy slot

- **WHEN** the final transaction fails, the buffer reads as missing, and the program's deploy slot is newer than before
  the send, but no transaction the deploy sent is known to have succeeded
- **THEN** the deploy ends with "Could not confirm whether the program was deployed.", names the program and the buffer,
  sends no close, and keeps the buffer's record

#### Scenario: The program cannot be read after the final transaction

- **WHEN** the final transaction fails, and the buffer cannot be read, or it reads as missing and the program could not
  be read before or after the send
- **THEN** the deploy ends with "Could not confirm whether the program was deployed.", names the program and the buffer,
  sends no close, and keeps the buffer's record
