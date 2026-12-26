# Spec Delta

## MODIFIED Requirements

### Requirement: Run asks for SOL the link says the script needs

When a project came from a docs link with `sol`, and the Playground wallet's
balance on the current endpoint is below it, Run SHALL NOT start the script.
The callout SHALL instead show "Not enough SOL on devnet"
(`client-run-funding`). It SHALL give:

- the wallet's address, its balance and the amount needed;
- "Copy address";
- "Get devnet SOL", which opens `https://faucet.solana.com` in a new tab with the
  wallet's address and the devnet cluster filled in:
  `https://faucet.solana.com/?walletAddress=<address>&cluster=devnet`;
- "Check again", which reads the balance again and starts the run once it is
  enough;
- "Not now", which goes back to the callout's previous state.

When no Playground wallet exists, Run SHALL first create one, as the wallet's
own setup does, and then check its balance.

#### Scenario: A new wallet
- **WHEN** a user with an empty Playground wallet presses Run on the
  Quickstart link's project (`sol=0.02`)
- **THEN** the funding card shows the wallet's address, "0 SOL" and
  "0.02 SOL", and no line of the script ran

#### Scenario: Funded while the card shows
- **WHEN** the user funds the wallet at faucet.solana.com and presses
  Check again
- **THEN** the card goes, and the run starts

#### Scenario: The funding card's faucet link (manual)

- **WHEN** a user with an empty Playground wallet presses Run on a docs link's project that needs SOL
- **THEN** "Get devnet SOL" links to `https://faucet.solana.com/?walletAddress=<address>&cluster=devnet` with the
  wallet's address
