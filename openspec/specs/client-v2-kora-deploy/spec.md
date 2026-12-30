# client-v2-kora-deploy Specification

## Purpose
**Area:** the Flow's Deploy stage and stage bar, and the terminal's `deploy` command (client-v2 UI)

Decides whether a deploy is paid by the user's own SOL or by the Kora paymaster at `deployer.devnet.solana.com`, and deploys through the paymaster: it pays the rent and fees, keeps the upgrade authority, and lets only the registered wallet upgrade.

## Requirements

### Requirement: A build flag turns Kora deploys on

The Kora path SHALL exist only in a build with `REACT_APP_KORA_DEPLOY` set to `true`. Without it, every deploy SHALL pay with the user's own SOL, the stage SHALL show no way to pick, and `deploy --kora` SHALL end with "Kora deploys are not enabled in this build." before sending anything. `REACT_APP_KORA_URL` SHALL name the deployer, `https://deployer.devnet.solana.com` when unset.

#### Scenario: Flag off

- **WHEN** a build without `REACT_APP_KORA_DEPLOY` runs `deploy --kora` on devnet
- **THEN** the terminal prints "Kora deploys are not enabled in this build." and no request reaches the deployer

#### Scenario: Deployer address from the build

- **WHEN** a build sets `REACT_APP_KORA_URL` to another address and runs a Kora deploy
- **THEN** every request of the deploy goes to that address

### Requirement: A new devnet program defaults to the Kora path

With the flag on and the cluster devnet, a deploy of a program with no account on devnet SHALL take the Kora path when the user is signed in, unless they picked their own SOL. A signed-out user's deploy SHALL take the own-SOL path unless they picked Kora, so a deploy that works signed out today keeps working. On every other cluster a deploy SHALL take the own-SOL path and the Kora path SHALL not be offered.

#### Scenario: First deploy on devnet

- **WHEN** the flag is on, the cluster is devnet, the user is signed in, the program has no account there and the user picked nothing
- **THEN** the deploy takes the Kora path

#### Scenario: Signed out

- **WHEN** the flag is on, the cluster is devnet, the user is signed out, the program has no account there and the user picked nothing
- **THEN** the deploy takes the own-SOL path

#### Scenario: Testnet

- **WHEN** the flag is on and the cluster is testnet
- **THEN** the deploy takes the own-SOL path and no Kora choice is shown

### Requirement: An upgrade keeps the path of the first deploy

For a program that exists on devnet, the path SHALL follow its upgrade authority: the deployer's payer address (from `getPayerSigner`) means the Kora path, any other authority means the own-SOL path. A pick or a flag for the other path SHALL be refused before any transaction with a sentence saying who holds the authority: the paymaster, the user's wallet, neither, or nobody for an immutable program.

#### Scenario: Upgrade of a Kora program

- **WHEN** the program's upgrade authority is the deployer's payer and the user runs `deploy --own-sol`
- **THEN** the terminal prints "This program's upgrade authority is the Kora paymaster, so it upgrades through Kora. To pay with your own SOL, deploy it as a new program." and nothing is sent

#### Scenario: Upgrade of an own-SOL program

- **WHEN** the program's upgrade authority is the user's wallet and the user runs `deploy --kora`
- **THEN** the terminal prints "This program's upgrade authority is your wallet, so it upgrades with your own SOL." and nothing is sent

#### Scenario: Kora flag on someone else's program

- **WHEN** the program's upgrade authority is neither the deployer's payer nor the user's wallet, and the user runs `deploy --kora`
- **THEN** the terminal prints "This program's upgrade authority is neither the Kora paymaster nor your wallet, so you cannot upgrade it. Create a new program id to deploy." and nothing is sent

### Requirement: The Kora path runs on devnet only

The Kora deploy SHALL check the cluster of the connection it sends on before its first request and SHALL refuse any cluster but devnet with "Kora deploys run on devnet only.", sending nothing. A custom RPC whose network cannot be read SHALL be refused with "Could not tell which network {endpoint} serves, so nothing was sent to the Kora paymaster. Check the RPC, or deploy with your own SOL.", sending nothing. The mainnet refusal of `mainnet-deploy-warning` SHALL still come first on mainnet.

#### Scenario: Called on testnet

- **WHEN** the Kora deploy starts on a connection whose cluster is testnet
- **THEN** it ends with "Kora deploys run on devnet only." and no request reaches the deployer

#### Scenario: Network not read

- **WHEN** the Kora deploy starts on a custom RPC whose genesis hash cannot be read
- **THEN** it ends with the sentence naming that RPC and no request reaches the deployer

### Requirement: A Kora deploy checks the binary before it spends the paymaster's SOL

A Kora deploy SHALL take its binary through the same checks as an own-SOL deploy, on the connection it sends on, before its first request to `api/deploy-quota` or the deployer: a build the build server no longer holds, bytes that are no program, and a program whose sBPF version the cluster refuses (SIMD-0500) SHALL each end the deploy with the own-SOL deploy's message, and a Playground build's stop SHALL ask for a new build, so the paymaster pays for no buffer the loader would refuse.

#### Scenario: Build the cluster refuses

- **WHEN** a Kora deploy starts with an sBPF v0 build on a cluster where SIMD-0500 is active
- **THEN** it asks for a new build and no grant is reserved and no request reaches the deployer

#### Scenario: Build no longer held

- **WHEN** a Kora deploy starts and the build server answers that the program is not built
- **THEN** it asks for a new build and no grant is reserved and no request reaches the deployer

#### Scenario: Imported file that is no program

- **WHEN** a Kora deploy starts with an imported file that is not a program binary
- **THEN** it ends asking for the `.so` that `cargo build-sbf` writes, and no grant is reserved and no request reaches the deployer

#### Scenario: Project switched during the download

- **WHEN** the user opens another project while a Kora deploy downloads its binary
- **THEN** the deploy goes on with the program id and the keypair of the project it started from

### Requirement: A Kora deploy needs a grant first

Before its first request to the deployer, a Kora deploy SHALL ask `api/deploy-quota` to reserve the estimated rent. A signed-out user SHALL be asked to sign in, and a refusal SHALL end the deploy with the route's reason, both before any transaction. After the run, the deploy SHALL settle the grant with the rent the paymaster spent.

#### Scenario: Signed out at the grant

- **WHEN** a signed-out user starts a Kora deploy
- **THEN** the deploy ends with "Sign in with GitHub to deploy free with Kora." and no request reaches the deployer

#### Scenario: Over the allowance

- **WHEN** the route answers that the deploy exceeds the user's allowance
- **THEN** the deploy ends with "This deploy is larger than your free allowance. Deploy with your own SOL instead." and no request reaches the deployer

### Requirement: The paymaster pays and keeps the authority

A first Kora deploy SHALL create the buffer, write the program and deploy it with the deployer's payer as fee payer, rent payer, buffer authority and upgrade authority, and SHALL register the user's wallet in the deployer's registry as the program's owner. The user's wallet SHALL sign only the registration and SHALL pay nothing.

#### Scenario: Wallet with no SOL (manual)

- **WHEN** a signed-in user with an empty Playground wallet deploys a program on devnet through Kora
- **THEN** the program is deployed, its upgrade authority is the deployer's payer, and the wallet's balance is still 0

### Requirement: The registered wallet upgrades through the paymaster

A Kora upgrade SHALL write a new buffer through the paymaster and send the upgrade signed by the wallet registered as owner. It SHALL send no extend, also when the new binary is larger than its program data: the loader resizes the program data on upgrade (SIMD-0433), and the deployer accepts no extend. A wallet that is not the registered owner SHALL be refused before any transaction.

A Kora deploy SHALL target the selected program id, a custom id before the id of the program's keypair. An upgrade SHALL NOT need the program's keypair, since only the wallet signs it. A first deploy at an id whose keypair is not set SHALL be refused before any transaction with "A first deploy through Kora needs the keypair of program {id}, and only its address is set. Import its keypair, or pick a new program id."

#### Scenario: Upgrade at a custom id

- **WHEN** a Kora program registered to the current wallet is upgraded at a custom program id whose keypair is not set
- **THEN** that program is upgraded, and no other program is created or changed

#### Scenario: First deploy without the keypair

- **WHEN** a Kora deploy runs at a custom program id that holds nothing and whose keypair is not set
- **THEN** the deploy ends with the keypair sentence naming the id and nothing is sent

#### Scenario: Upgrade by another wallet

- **WHEN** a Kora program registered to wallet A is upgraded while wallet B is current
- **THEN** the deploy ends with "Only the wallet that first deployed this program can upgrade it." and nothing is sent

#### Scenario: Larger binary (manual)

- **WHEN** a Kora program is upgraded with a binary larger than its program data
- **THEN** the program is upgraded with no extend before it, and its id stays the same

### Requirement: Every request carries the grant's user id

Every `signAndSendTransaction` request of a Kora deploy SHALL carry, as `user_id`, the value the grant returned, and no other identifier of the user.

#### Scenario: Requests of one deploy

- **WHEN** a Kora deploy sends its transactions through a recording fake of the deployer
- **THEN** every recorded request carries the grant's `user_id`

### Requirement: A failed Kora deploy returns the buffer's rent

When a Kora deploy fails or is stopped after its buffer may exist (from the send of the buffer's create on) and before the deploy or upgrade lands, it SHALL close the buffer through the paymaster, returning the rent to the paymaster, and SHALL print "Closed the unfinished buffer." on success. The buffer SHALL be read through the RPC its writes are read back through. When the deploy ends before devnet confirmed the create, it SHALL keep reading until the buffer shows, and then close it, or until the create's blockhash expired without it, and then close nothing; when devnet tells neither in time, the buffer's address SHALL be reported to the team. A close the deployer rate-limited, whose answer was lost, or whose blockhash could not be read SHALL be sent again, up to four sends in all. An absent buffer SHALL count as closed only after a close whose outcome was lost, and only when the same RPC showed the buffer before in this run; a read that fails SHALL count as a buffer still held. A close that fails SHALL be reported to the team, with the buffer's address.

The buffer SHALL be recorded in the browser, where own-SOL deploys record theirs, with the paymaster as its authority, before the create is sent. The record SHALL be removed once the buffer is closed, taken by the deploy, or known never to have been created, and SHALL stay otherwise. The deploy SHALL wait at most 5 seconds for the browser to write or remove the record, then go on without it and report it to the team; a stop SHALL end the wait before the create, and no create SHALL be sent after it.

A transaction whose blockhash expires before it lands SHALL be sent again with a fresh blockhash, up to three sends; past them the deploy SHALL end with "Devnet did not take the transaction before its blockhash expired, several times in a row. Try again, or deploy with your own SOL." A wallet's approval that outlives the blockhash it was asked with SHALL send nothing and SHALL count as one of the three, the wallet being asked again. A final deploy or upgrade that was sent and of which devnet tells nothing in time SHALL end with "The Kora paymaster sent the deploy, but devnet has not confirmed it yet: {signature}. Look it up in the explorer before deploying again.", keep the buffer, since the transaction may still take it, and settle the grant as if it landed. A write that does not land SHALL be sent again, as reading the buffer back shows it missing. A create of which devnet tells nothing in time SHALL end the deploy with "Devnet did not confirm a transaction of the deploy in time, so nothing was deployed. Try again, or deploy with your own SOL.", close the buffer and settle the grant as failed.

When the deployer's answer to the final deploy or upgrade is lost, the deploy SHALL find out from devnet whether it landed, from the signatures devnet holds, at `confirmed`, for the program and for the buffer: one that names both and did not fail is the deploy, and the deploy SHALL succeed with it; a buffer still held after the blockhash expired means it cannot land, and the deploy SHALL end with the no-answer sentence and close the buffer; with neither known in time, the deploy SHALL end with "The Kora paymaster may have sent the deploy, but its answer was lost and devnet did not tell in time whether it landed. Look the program up in the explorer before deploying again.", keep the buffer and settle the grant as if it landed.

A stop SHALL end the deploy until the final transaction is handed to the deployer, including while the wallet's approval of it is open, whether or not the wallet answers; a stopped deploy SHALL NOT ask the wallet again. From the hand-off on, a stop SHALL be refused as a step that cannot stop, until that transaction's blockhash expired before it landed: it can take the buffer no more, so a stop SHALL end the deploy again, up to the next hand-off. Every read of the RPC SHALL be bounded in time and end on a stop, the reads of one wait for the buffer together, so an RPC that stops answering holds neither the deploy nor the wallet past the wait.

#### Scenario: Stopped while writing

- **WHEN** the user stops a Kora deploy during the writes
- **THEN** the buffer is closed through the paymaster and the terminal prints "Closed the unfinished buffer."

#### Scenario: Stopped before the create is sent

- **WHEN** the user stops a Kora deploy while it reads the blockhash of the create
- **THEN** nothing is sent to the deployer and the run ends as stopped

#### Scenario: Stopped before the create landed

- **WHEN** the user stops a Kora deploy after the create was sent, and the create lands seconds later
- **THEN** the buffer is closed through the paymaster once it shows
- **AND** a create whose blockhash expires without the buffer showing gets no close, and a buffer devnet tells nothing of is reported with its address

#### Scenario: Buffers only the native RPC returns

- **WHEN** the connection's RPC answers no account for the buffer, the read-back RPC does, and the deploy fails
- **THEN** the buffer is closed through the paymaster, and no write is taken for a deploy whose answer was lost

#### Scenario: Close refused once

- **WHEN** the deployer rate-limits the close, or its answer to a close that landed is lost
- **THEN** the buffer ends closed and the terminal prints "Closed the unfinished buffer."

#### Scenario: Close rate-limited on an RPC that hides the buffer

- **WHEN** the deployer rate-limits the close and the RPC answers no account for the buffer
- **THEN** the close is sent again, and "Closed the unfinished buffer." is printed only once a close landed
- **AND** a close whose answer was lost is sent again when that RPC never showed the buffer

#### Scenario: Lost close found later

- **WHEN** the answer to a close that landed is lost, the next read fails, and the deployer refuses the next close
- **THEN** the buffer, now absent, counts as closed and the terminal prints "Closed the unfinished buffer."

#### Scenario: RPC outage during the close

- **WHEN** reads of the blockhash or of the buffer fail while the buffer is being closed, and then a close can be sent
- **THEN** the close is sent and the terminal prints "Closed the unfinished buffer."

#### Scenario: Tab closed during a deploy

- **WHEN** the tab closes after the buffer's create was sent
- **THEN** the browser holds a record of the buffer's address, with the paymaster as its authority

#### Scenario: Record of a settled buffer

- **WHEN** the deploy took the buffer, the buffer was closed, or the deployer refused its create
- **THEN** the browser holds no record of it
- **AND** the record stays when the close is refused, or while the final deploy may still take the buffer

#### Scenario: Browser storage that never answers

- **WHEN** the browser's storage does not answer while the buffer is recorded or its record removed
- **THEN** the deploy goes on and ends with its own result
- **AND** a stop while the buffer is being recorded ends the deploy with nothing sent, and a record that lands late is removed once the buffer is settled

#### Scenario: Create answer lost

- **WHEN** the deployer's answer to the buffer's create is lost after the create landed, and the deploy fails
- **THEN** the buffer is closed through the paymaster

#### Scenario: Create unconfirmed

- **WHEN** the buffer's create lands and devnet tells nothing of it before the wait ends
- **THEN** the deploy ends with "Devnet did not confirm a transaction of the deploy in time, so nothing was deployed. Try again, or deploy with your own SOL."
- **AND** the buffer is closed through the paymaster, and no deploy is sent

#### Scenario: Expired final transaction

- **WHEN** the final deploy's blockhash expires before it lands, and the second send lands
- **THEN** the deploy succeeds with the second send's signature

#### Scenario: Slow wallet approval

- **WHEN** the wallet approves the final deploy after the blockhash it was asked with expired
- **THEN** the wallet is asked again with a fresh blockhash and the deploy succeeds with the writes it made

#### Scenario: Final transaction that fails on devnet

- **WHEN** the final deploy lands and fails
- **THEN** the deploy ends with an error naming the transaction, and the buffer is closed through the paymaster

#### Scenario: Unconfirmed final transaction

- **WHEN** devnet tells nothing of the final deploy before the wait ends
- **THEN** the deploy ends with the sentence naming its signature and the buffer is not closed

#### Scenario: Final answer lost after it landed

- **WHEN** the final deploy lands and the deployer's answer to it is lost
- **THEN** the deploy succeeds with the signature devnet holds for it, and the buffer is not closed

#### Scenario: Final answer lost before it landed

- **WHEN** the deployer's answer to the final deploy is lost, the deploy never lands and its blockhash expires
- **THEN** the deploy ends with the no-answer sentence and the buffer is closed through the paymaster

#### Scenario: Final answer lost on a lagging read

- **WHEN** the deployer's answer to the final deploy is lost, the deploy never landed, and the connection's own commitment does not show the buffer yet
- **THEN** the deploy ends with the no-answer sentence and closes the buffer, and no write is taken for the deploy

#### Scenario: Stopped during the wallet's approval

- **WHEN** the user stops a Kora deploy while the wallet's approval of the final deploy is open, and the wallet then approves
- **THEN** the final deploy is not handed to the deployer, the buffer is closed through the paymaster, and the deploy ends as stopped
- **AND** a wallet that never answers does not hold the deploy, and an approval that outlived its blockhash is not asked for again

#### Scenario: Stopped while the wallet is asked again

- **WHEN** the final deploy expires before it lands, the wallet is asked again and does not answer, and the user stops the deploy
- **THEN** the deploy ends as stopped and the buffer is closed through the paymaster

#### Scenario: Stalled confirmation

- **WHEN** devnet stops answering the reads of the final deploy's confirmation
- **THEN** the deploy ends with the sentence naming its signature once the wait ends, and the buffer is not closed

#### Scenario: Reads that never answer

- **WHEN** the RPC never answers a read of rent, of a blockhash or of the program's state
- **THEN** a stop ends the deploy at once, closing a buffer that exists, and without a stop the deploy ends once the read's time is up

### Requirement: The deployer's refusals read as sentences

A Kora deploy SHALL end on a refusal from the deployer with one sentence: for a usage limit, "The Kora paymaster's limit for your account is reached. Try again later, or deploy with your own SOL."; for a rejected transaction, "The Kora paymaster refused the transaction: {message}"; for no answer, a network failure, or a failure of the deployer itself (its codes -32090 and -32093, unless the message carries the program's own error, which makes it a rejected transaction), "The Kora paymaster did not answer. Try again, or deploy with your own SOL." A buffer write the deployer did not answer SHALL be sent again; when it takes none for five rounds, the deploy SHALL end with its last refusal's sentence. A rate limit (the deployer's code -32030, or HTTP 429) SHALL NOT read as the usage limit: a buffer write it refuses SHALL be sent again, slower, and a step it ends SHALL end with "The Kora paymaster is busy. Try again in a minute, or deploy with your own SOL."

#### Scenario: Rate-limited write

- **WHEN** the deployer answers a buffer write with its rate-limit code
- **THEN** the write is sent again and the deploy goes on

#### Scenario: Deployer's own failure on a write

- **WHEN** the deployer answers a buffer write with code -32090 or -32093
- **THEN** the write is sent again and the deploy goes on

#### Scenario: Deployer unreachable

- **WHEN** the deployer's address does not answer
- **THEN** the deploy ends with "The Kora paymaster did not answer. Try again, or deploy with your own SOL."

#### Scenario: Rejected transaction

- **WHEN** the deployer answers a JSON-RPC error whose message is "Invalid transaction"
- **THEN** the deploy ends with "The Kora paymaster refused the transaction: Invalid transaction"

### Requirement: A closed program says so

With the flag on and the cluster devnet, a deploy whose program id belongs to a closed program SHALL end before any transaction, on either path, with "This program was closed, and its id cannot be used again. Create a new program id to deploy." Its closer cannot be read once its program data is gone, so the sentence names none.

#### Scenario: Reaped program

- **WHEN** a deploy on devnet targets a program id whose program account the loader marks closed
- **THEN** the deploy ends with that sentence and nothing is sent

### Requirement: An id holding another account says so

With the flag on and the cluster devnet, a deploy whose program id holds an account that is no upgradeable program (another owner, a buffer, or program data that does not read as such) SHALL end before any transaction, on either path, with "This program id holds an account that is not an upgradeable program, so nothing can deploy to it. Create a new program id to deploy." The account's type is read from its tag, never from its length alone.

#### Scenario: Buffer at the program id

- **WHEN** a deploy on devnet targets a program id that holds a loader buffer
- **THEN** the deploy ends with that sentence and nothing is sent

### Requirement: A Kora program shows when it closes

For a program on devnet whose upgrade authority is the deployer's payer, the Flow's stage bar SHALL show "Closes {date}" (`id="flow-program-closes"`), with a tooltip "Closes after 7 days with no transactions." that opens on hover and on keyboard focus. The date SHALL be the time of the program's latest transaction plus 7 days, read again after each deploy from the stage and each transaction the Interact stage sends.

#### Scenario: Header after a deploy

- **WHEN** a Kora program's latest transaction was on 4 December
- **THEN** the stage bar shows "Closes 11 Dec"

#### Scenario: The date moves

- **WHEN** a transaction to the program lands on 6 December and the stage bar reads the date again
- **THEN** it shows "Closes 13 Dec"

### Requirement: The stage warns before a Kora program closes

From 2 days before the closing date, the stage bar's label SHALL carry a warning icon named "Closes soon", so colour is not the only mark, and the Deploy stage SHALL show a callout: "This program closes on {date}. After that, deploying gets a new program id. Send it a transaction to keep it."

#### Scenario: Two days left

- **WHEN** a Kora program's closing date is 2 days away and the user opens the Deploy stage
- **THEN** the callout reads "This program closes on {date}. After that, deploying gets a new program id. Send it a transaction to keep it."

### Requirement: The terminal picks the path with flags

The `deploy` command SHALL accept `--kora` and `--own-sol`. Each SHALL force its path under the rules above; `--kora` off devnet with the flag on SHALL be refused with "Kora deploys run on devnet only.", never fall back to own SOL; both together SHALL be refused with "Pick one of --kora and --own-sol.". Without either, the command SHALL take the stage's current pick, else the default path. A Kora deploy cannot be paused: a second `deploy` during one SHALL print "A Kora deploy can't be paused, so it goes on. Press Stop to end it." and change nothing. A second `deploy` during the checks of the first SHALL end with "Another deploy is starting; nothing was deployed.", leaving the first one's path as it was.

#### Scenario: Both flags

- **WHEN** the user runs `deploy --kora --own-sol`
- **THEN** the terminal prints "Pick one of --kora and --own-sol." and nothing is sent

#### Scenario: Kora flag on testnet

- **WHEN** the flag is on and the user runs `deploy --kora` on testnet
- **THEN** the terminal prints "Kora deploys run on devnet only." and nothing is sent

#### Scenario: Second deploy during a Kora run

- **WHEN** a Kora deploy runs and the user runs `deploy` again
- **THEN** the terminal prints "A Kora deploy can't be paused, so it goes on. Press Stop to end it." and the first deploy finishes

### Requirement: The stage deploys on the path it shows

A deploy from the Deploy stage SHALL run on the path the stage showed when it was pressed, whatever a later read answers. While the path is being read, the stage SHALL name no payer and SHALL hold Deploy. When it could not be read, or the deploy would be refused, the stage SHALL say that who pays is checked at the deploy, and Deploy SHALL stay on. Where the stage showed no path, the deploy SHALL resolve one before it starts; when it cannot be told, or the deploy would be refused, the terminal SHALL print the reason and nothing SHALL run.

#### Scenario: Path changed after the stage was read

- **WHEN** the stage names the user's own wallet as the payer, and a read made after the press would answer Kora
- **THEN** the deploy runs with the user's own SOL

#### Scenario: Deploy pressed while the path is read

- **WHEN** the Kora path is offered and the program's state or its payer is still being read
- **THEN** the stage shows "Checking who pays..." and Deploy is held

#### Scenario: Path that could not be read

- **WHEN** the Kora path is offered and the read of the program's state or its payer failed
- **THEN** the stage shows "Who pays is checked when you deploy" and Deploy is on

### Requirement: The assistant takes the default path

A deploy the assistant's `deploy_program` tool starts SHALL take the path the stage would take with no pick, under the same rules, whatever the stage's pick. The path SHALL be told before the approval card is shown, and the approved deploy SHALL run on the path the card named. When it cannot be told, or the deploy would be refused, no card SHALL show and nothing SHALL be sent.

#### Scenario: Assistant deploy on devnet

- **WHEN** the flag is on, the user is signed in and the assistant deploys a new program on devnet
- **THEN** the deploy takes the Kora path

### Requirement: The tutorial deploys with the user's own SOL

The tutorial's deploy step SHALL deploy with the user's own SOL, funded as today, whether or not the Kora path is offered. Its engine assumes the Playground wallet pays; a Kora path for it is follow-up work (HOO-3113).

#### Scenario: Tutorial deploy signed in (manual)

- **WHEN** the flag is on, the user is signed in and the tutorial's deploy step deploys a new program on devnet
- **THEN** the deploy takes the own-SOL path
