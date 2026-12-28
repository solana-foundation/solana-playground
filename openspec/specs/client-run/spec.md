# client-run Specification

## Purpose

**Area:** the stage row's Run, the explorer's Run and Test, and the
callout above the code of a client project (client-v2 UI)

How a client project's scripts run from the stage row: Run, the callout above
the code that says how the run went, and the question Run asks before the
first run of code a docs link opened.

## Requirements

### Requirement: The first Run of a link's code asks first

When a docs link opened the project, the first press of Run SHALL open a
dialog before anything runs and before any wallet setup. The dialog SHALL show
the file's name and code, the source the link claims, and that the code runs
with the Playground wallet. Direction-changing and invisible characters in the
code SHALL show as their code points (such as U+202E), under a warning that
counts them, never rendered as they are. Run in the dialog runs the project; Cancel and
closing the dialog run nothing and leave the callout as it was. Once
confirmed, Run does not ask again for that link; a new link or another opened
project asks again. A project that switches while the dialog shows runs
nothing. A run from the explorer's menu, and its Test on a file, ask the same
question; a bare `test` runs only `tests/`, which holds none of the link's
code, and is not asked about. A project opened after the link's, including
the link's code saved into a workspace, is the user's own and is not asked
about. A project no
docs link opened never shows the dialog.

#### Scenario: The Quickstart after one confirmation

- **WHEN** the user opens the Quickstart link and presses Run
- **THEN** the dialog shows `quickstart.ts` and its code
- **WHEN** the user presses Run in the dialog
- **THEN** the script runs
- **WHEN** the user presses Run again
- **THEN** it runs with no dialog

#### Scenario: Hidden characters

- **WHEN** the link's code holds a right-to-left override
- **THEN** the dialog shows "U+202E" where it stands, and a warning that
  counts the hidden characters

#### Scenario: Cancel

- **WHEN** the user presses Cancel in the dialog
- **THEN** nothing runs and no wallet setup opens

### Requirement: Run a client project from the stage row

A project with no program SHALL have a Run button (`flow-run`) in its stage
row. When a docs link opened the project, its first press asks first
("The first Run of a link's code asks first"); once the
user agrees, and on every press in a project no link opened, pressing it
SHALL:

- run the project's scripts under `client/`, as the terminal's `run` does,
  stopping at the first script that fails (the terminal's `test` still runs
  every test file);
- open the terminal;
- print the scripts' output there.

The button's label SHALL be "Run" before the first run, "Running…", disabled,
while a run is in progress, and "Run again" afterwards. A run started from the
terminal SHALL show on the button the same way. A project with a program SHALL
have no Run button.

#### Scenario: One press
- **WHEN** the user presses Run in a project holding `client/quickstart.ts`
- **THEN** the terminal opens, prints "Running client..." and the script's
  output, the button reads "Running…" until the script ends, then "Run
  again"

#### Scenario: A project with a program
- **WHEN** the open project's `src/` holds `lib.rs`
- **THEN** the stage row has no `flow-run` button

### Requirement: One callout above the editor says how the run went

In a project with no program, one callout (`client-run-callout`) SHALL sit
above the editor. It SHALL show whenever the project came from a docs link or
has been run, and its `data-state` SHALL name the state shown:

| `data-state` | Title | Body |
| --- | --- | --- |
| `source` | "Opened from a link: {title}"; the source is the link's claim (`docs-open-link`, "A link's source is shown as its claim") | With `from`: "The link says it comes from {host}. Playground can't check that, so read the code before you run it with your Playground wallet." plus "View the docs page", which opens `from` in a new tab. Without: "Playground can't check where this code came from, so read the code before you run it with your Playground wallet." |
| `done` | "Ran in {s} s" | "Signatures and Explorer links are in the terminal." |
| `failed` | "Run failed" | The script's error message |
| `missing-package` | "Playground can't load `{package}` yet" | "This script imports it, so nothing ran." |

`source` shows only before the first run of a project from a docs link. A
project the user opened any other way shows the callout only after it is run.
In the callout, every state after a run SHALL offer "Run again", except
`missing-package`: running it again cannot load the package either. When
another project opens, the callout SHALL clear; a run in progress keeps its
state until it ends.

#### Scenario: The Quickstart runs to the end (manual)
- **WHEN** the Quickstart's script finishes without an uncaught error after
  12.4 s
- **THEN** the callout shows `done` with "Ran in 12 s"

#### Scenario: A failure midway
- **WHEN** the script throws "fetch failed" at its third step
- **THEN** the callout shows `failed` with "fetch failed", and the
  terminal keeps the output of the first two steps

#### Scenario: An error the script does not await
- **WHEN** the script starts a promise it never awaits, and that promise
  rejects with "boom" before the script ends
- **THEN** the callout shows `failed` with "boom"

#### Scenario: An import Playground cannot load
- **WHEN** the script imports `@solana-program/memo`
- **THEN** the callout shows `missing-package` naming
  `@solana-program/memo`, and no line of the script ran

### Requirement: Run asks for SOL the link says the script needs

When a project came from a docs link with `sol`, and the Playground wallet's
balance on the current endpoint is below it, Run SHALL NOT start the script.
The callout SHALL instead show "Not enough SOL on devnet"
(`client-run-funding`). It SHALL give:

- the wallet's address, its balance and the amount needed;
- "Copy address";
- "Get devnet SOL", which opens `https://faucet.solana.com` in a new tab;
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

### Requirement: Scripts can use Kit and the Token-2022 client

A script SHALL be able to import `@solana/kit`, `@solana/kit-plugin-rpc`,
`@solana/kit-plugin-signer`, `@solana-program/system` and
`@solana-program/token-2022`. In a script, `signerFromFile(<path>)` SHALL use
the Playground wallet as the client's identity and payer, whatever the path.
When the current wallet is not the Playground wallet, it SHALL fail with
"signerFromFile uses your Playground wallet. Switch to it to run this
script." Scripts SHALL run with ES2020 semantics: BigInt literals, numeric
separators, and `for…of` over a `Map` or `Set` behave as in Node. A script
SHALL run in strict mode, as a module does in Node: an assignment to an
undeclared name fails the run.

#### Scenario: The Quickstart's client
- **WHEN** a script builds `createClient().use(signerFromFile("wallet.json")).use(solanaDevnetRpc()).use(systemProgram()).use(token2022Program())`
- **THEN** `client.identity.address` is the Playground wallet's address

#### Scenario: Iterating a Map
- **WHEN** a script runs `for (const [k] of new Map([["a", 1]])) console.log(k)`
- **THEN** the terminal prints `a`

### Requirement: Runs are measured

The `docs-link` slice SHALL send:

- `docs_link_run_started` when a `run` starts in a project a docs link
  opened, from the stage row's Run or typed in the terminal. Whether a docs
  link opened the project is taken when the run starts. Its `via` is always
  `link`, kept for the reports that read it.
- `docs_link_run_finished` when such a run ends. Its `outcome` is `done`,
  `failed` or `missing-package`, its `via` is `link`, and `seconds` is the
  run's whole seconds.
- `docs_link_run_funding_shown` when the funding card shows. Its `funding_state` is
  `new` when Run had to create the wallet, else `existing`.

A run in a project no docs link opened, from the terminal, the stage row's
Run or a tutorial's act card, SHALL send no `docs_link_run_*` event; the
`run` command's own `run_finished` and `run_errored` count every run. The
scenario on it is marked `(manual)`: `features/docs-link/model/run.test.ts`
holds it, not a Playwright test.

#### Scenario: A funded run (manual)
- **WHEN** a user with enough SOL presses Run on the Quickstart and it
  succeeds
- **THEN** `docs_link_run_started` with `via: "link"` is sent, then
  `docs_link_run_finished` with `via: "link"` and `outcome: "done"`

#### Scenario: A run no docs link opened (manual)
- **WHEN** a user runs a client file in a project no docs link opened
- **THEN** no `docs_link_run_started` or `docs_link_run_finished` is sent
