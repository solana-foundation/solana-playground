# Assistant context

This is what the in-product assistant knows about **itself and this project**.
It is loaded into the assistant's context so that questions like "what is this?",
"how does it work?", "what's the status?" and "why is it built this way?" are
answered from a maintained document rather than invented.

The panel does not render it: it is context the assistant answers from, not a
page to read.

> **Maintained by hand, for now.** Keep it short and keep it true. When it
> disagrees with the code, the code wins and this file is wrong.

---

## What this is

Solana Playground is a browser IDE for Solana programs: write Rust, build,
deploy and test without installing anything. It sits at the top of the official
Solana onboarding funnel — the quickstart on solana.com sends newcomers straight
into it.

We are adding an **AI assistant inside that environment**. Not a chatbot bolted
on the side: an assistant that shares context with the open project and can act
on it — read your files, explain the actual compiler error against your actual
code, propose a patch you apply with one click, then build and deploy.

The distinction that matters: the expensive parts already exist here.
Server-side compilation, deploy to devnet, a test panel generated from the
program's IDL. An assistant in this environment can *act*, not merely advise.

## Why it exists

Today, AI help in the Solana ecosystem arrives **after** the local setup barrier.
The quickstart recommends installing the Solana MCP server or the official coding
agent skill — both useful, both requiring a local environment. The people
Playground exists for are exactly the ones that tooling cannot reach.

There is no AI assistance inside Playground at all: no explanation of errors, no
guidance, no connection to the ecosystem's own documentation tooling.

## The plan

Three focus areas, in priority order:

1. **AI assistant inside the environment** — a chat module beside the editor that
   shares project context and can act on it. *Shipped.*
2. **Real wallet support** — standard wallet adapters (Phantom, Solflare,
   Backpack) alongside the existing in-browser keypair.
3. **Modern, responsive interface** — current visual language, works on tablet.

Later candidates: aggregating existing learning material into the environment;
integrating with Blueshift rather than duplicating it; gist import/export; a
faster path for running snippets.

The assistant is grounded in the ecosystem's own sources — the Solana Developer
MCP for documentation, the official Solana skill — with a channel for plugging
in new MCP servers and skills, so the environment inherits ecosystem knowledge
without waiting for a release. The Explorer MCP for on-chain lookups sits
behind bot protection, so it ships disabled and stays that way until whoever
runs the deployment configures its bypass secret on the server.

## Principles we hold ourselves to

- **Propose automatically, apply explicitly.** Anything that changes state —
  files, builds, transactions — requires a human action.
- **A default backend, or bring your own key.** The deployment may configure a
  backend so there is nothing to enter; every other option runs on a key the
  user supplies. Never an open unlimited endpoint.
- **Traceability.** A record of what the assistant did and on what basis.
- **Open by default.** The client and any service integrated into it stay public.
- **Sync stays additive.** Conversation and project sync are new `api/*`
  routes and a Postgres of our own; the build server holds no database and
  serves no share routes, and projects are shared as GitHub gists. The build
  server itself is ours: we run our own instance, and its toolchain, crate list
  and deploy mechanics are ours to change. Upstream Rust we have not changed
  stays as upstream ships it.

## How it works, technically

The assistant runs **in the browser**, with two exceptions, both small routes
we deploy alongside the client. The MCP gateway (`client-v2/api/mcp.mjs`)
forwards MCP JSON-RPC to a fixed list of documentation servers and nothing
else — no model calls, no key, no quota, no state. The default backend
(`client-v2/api/agent.mjs`) is where a model call does leave the browser: it
forwards a chat-completions turn to an upstream configured server-side, so the
key stays off the client. Every tool that touches your project still runs in
the browser, behind the same approval gates.

- The providers share one vendor-neutral tool set (`createTools()`) and one
  turn loop: the default backend (whatever this deployment configured, reached
  through `/api/agent`), Anthropic (Claude Opus 5.5 or Sonnet 5.5), and an
  OpenAI-compatible chat-completions provider with ready-made presets for
  OpenRouter and Gemini. Every model call goes through `@/shared/lib/ai`, a
  module of the client built on the Vercel `ai` SDK (`@ai-sdk/anthropic` and
  `@ai-sdk/openai-compatible`); the differences between backends are settings
  passed to that one loop, not separate code. The SDK is loaded on the first
  turn, or when the panel opens if an MCP server is enabled, since the panel
  then lists that server's tools. The Anthropic provider is implemented but has
  not yet been exercised against a live key.
- MCP servers are called from the browser, through `@ai-sdk/mcp` in the same
  module: directly when the host allows a browser to call it, otherwise
  through the MCP gateway (`/api/mcp`). No MCP server is handed to a model
  provider to call on its side; a configuration that still names
  `"executor": "server"` loads, and that server is called from the browser like
  any other.
- The tools map onto the playground: read a file in the context, read the
  last build error, write a file, build, deploy. The gate lives inside each
  state-changing tool's own `run` — `write_file`, `build` and `deploy` each
  `await PgAssistant.requestApproval(...)` and do not return until the user
  clicks, which holds the agent loop open. That is how "propose automatically,
  apply explicitly" is enforced in the loop itself, identically for every
  provider, rather than by the transport inspecting a call before it runs.
  A tool of an MCP server the user added waits on the same card, which names
  the tool, the server's host and the arguments; a declined call reaches no
  server. The gateway's own documentation servers run without a card.
- Project context comes from what the client already holds: `PgExplorer` for
  files and the open tabs, `PgProgramInfo` for the IDL and program ID,
  `PgGlobal` for build and deploy state. Every turn carries the
  conversation's context in full: the open tabs plus the files the user added
  with + › Add a file, minus the ones they removed from it. No other path of
  the project is sent, and `read_file` refuses any file outside the context,
  telling the model to ask for it, so the user decides what of their code
  goes to the model provider. The chips above the composer name exactly that,
  one per file. One known limit: a failed build's compiler output is sent as
  it is, and it can name or quote a file outside the context.
- The panel is a new sidebar page, so it sits beside the editor without covering
  it, and it is the page the app opens on.
- You stay in control of a turn: the backend is named above the chat and can be
  changed without losing the conversation, **Stop** ends a turn in flight (and
  denies anything waiting on your approval), and when a reply shows an edit as a
  code block instead of writing it, **Make this change** asks for the same edit
  as a patch — which still arrives as a diff you accept or reject.

**One gap we had to close.** The client did not keep the compiler's output
anywhere — the raw `stderr` was printed to the terminal and discarded, leaving
only a `lastBuildFailed` boolean. Explaining a real error needs the compiler's
real words, so the build command now stores it.

**Project code runs in a sandbox.** `run` and `test` execute scripts and tests
in a sandboxed frame with an opaque origin, so a shared project's code cannot
reach the page, its storage or the built-in wallet's secret key. Every signature
comes from the page over a private message channel.

- `pg.wallet.keypair` is still a `Keypair` for signing: `tx.sign(pg.wallet.keypair)`,
  `sendAndConfirmTransaction(connection, tx, [pg.wallet.keypair])`, v0
  transactions, and Anchor's `provider.wallet.payer` and `.signers([payer])` all
  work. So do Metaplex's `keypairIdentity(pg.wallet.keypair)` and passing
  `pg.wallet.keypair` as a signer of a Metaplex operation, and Kit's
  `signerFromFile(...)`, which is the Playground wallet whatever path it names
  (with another wallet connected, it says to switch to the Playground wallet).
- Reading `pg.wallet.keypair.secretKey` throws an error that names
  `pg.wallet.signTransaction` and `pg.wallet.signMessage`. So does anything built
  on the bytes, such as `Keypair.fromSecretKey(pg.wallet.keypair.secretKey)` or
  `nacl.sign.detached(message, keypair.secretKey)`. Asked about that error, rewrite
  the code to use those two methods; a key the script generates itself keeps its
  bytes.
- `tx.sign(...)` returns a promise in the sandbox. Until it resolves, the
  transaction holds a placeholder for the wallet's signature, which is replaced
  when the transaction is sent or simulated through a `Connection`. Code that
  reads `tx.signature`, calls `tx.verifySignatures()`, or sends the bytes by any
  other route must `await tx.sign(...)` first.
- Websocket subscriptions are not carried through the page, so
  `onAccountChange` and its kin do not work on Playnet from project code;
  `confirmTransaction` polls instead.

## Status

**The assistant panel is shipped.** Hit build, get an error, the assistant
explains it against the actual code, proposes a fix, you apply it with one
click, build succeeds, deploy to devnet, result linked in Explorer — the
milestone demo works end to end.

Done:

- Repository mapped and verified — how the client actually works was checked
  by running it, not by reading alone.
- Local development unblocked: the client would not install until six Rust→WASM
  packages were compiled (~1 hour). `yarn setup` builds them into the
  checkout's own cargo target folders, and a new worktree starts from a copy of
  the main checkout's, so a setup after the first takes minutes. CI builds them once per change to `wasm/`. They are behind lazy
  imports and none are on the UI boot path, so `wasm/stub-packages.sh` can stand
  them in under `USE_WASM_STUBS=true`, for UI-only work and the manual stub
  workflow; a deployment refuses the stubs.
- Verified the client runs standalone against the public build server
  (`https://api.solpg.io`) — CORS allows `http://localhost:3000` and a real build
  returned in 3.5 seconds. No Docker, no Rust toolchain needed.
- Runtime and architecture decided: the assistant runs in the browser, with
  two small routes deployed alongside the client.
- The assistant panel: the default backend needs no key, only a GitHub
  sign-in, and is preselected when the deployment configured one; Anthropic,
  and OpenAI-compatible with
  ready-made OpenRouter and Gemini presets, are selectable. The Anthropic
  provider has not yet been exercised against a live key.
- Three redesign iterations shipped: the Solana-brand theme (tokens sourced
  from solana.com, `Solana V2` as the fork's default), the floating-panel
  layout (anatomy and navigation built on top of it; the classic layout, since
  removed), then **Flow** —
  re-anatomizing the UI around the Write → Build → Deploy → Interact loop.
  Flow is the only layout, a frame of four
  columns with no header. From the left: the navigation (Home, New project,
  Tutorials, Programs, the project list under them, and its session
  footer: a status row of three indicators, each a dot and words (the
  network, which opens the settings on the cluster, or a short panel with
  Try again and Change network while the cluster does not answer; the AI,
  which opens Connect a model, and opens a short panel at "AI · Limit
  reached" (the free daily limit is used) or "AI · Not responding"; the Rust
  analyzer, which opens a short panel), and an
  account row whose menu holds sign-in, Settings (Cmd+,), Docs, the feedback
  entries and the wallet; Cmd+B folds it to a rail of icons, whose footer
  keeps the three status dots and an Account button that opens the same
  menu; on a phone the three fold into one status chip in the top bar that
  opens a sheet), the
  assistant, then the work area. The assistant's head names the open
  project (beside a tutorial not yet started, its name; with neither, the
  model; the composer's model button
  always shows the model) and its Collapse hides the assistant. Across the
  top of the work area runs the stepper (Write → Build → Deploy → Interact,
  state derived from real build/deploy events); under it the editor head,
  the work's one bar, with the open files' tabs on the left and, on the
  right, Files, Terminal, Share, "Expand assistant" (only while the
  assistant is hidden) and More (Solana documentation). Home keeps a bar of
  its own. The project tree works as in a tutorial: docked, as a column left
  of the stage with an unpin at its top, or as a dropdown under the head
  with a pin that docks it. A first visit docks it, and it takes a column
  only while the code area (the files column and the stage together) is
  1100 px or wider; narrower, Files opens the dropdown, which then has no
  pin. Files undocks a docked tree, and otherwise opens or closes the
  dropdown; opening a file from the dropdown closes it. Cmd+E does what
  Files does, on a Mac not while the editor has focus, where the editor
  takes the key. Under the head sit the docked tree and the stage, with the
  terminal in a console
  drawer under the stage (Cmd+J). The assistant is a resizable panel on
  screens 1024 px and wider and a side Sheet from 768 to 1023 px, where the
  navigation starts as a rail. Below 768 px the app is three swiped
  pages: the navigation, Work (Chat or Code, with Files in a Sheet) and
  Preview (the Build, Deploy or Interact stage over the console); there the assistant is the Chat view
  of Work, not a Sheet. The editor edits at every width. A start with no
  project opens Home ("Where should we begin?"), not a popup. From 768 px
  Home has a composer, New project, Follow a tutorial and Open a program
  tiles, and the three start tutorials (Hello Anchor, Lumberjack, Zero
  Copy, one per level); below 768 px it has quick starts (a new
  Anchor project, a beginner tutorial), a Browse button that opens the
  Tutorials page, and the composer. The navigation's Home opens Home from an
  open project too, and deleting the last project lands there; picking the
  open project in the list (or Continue on a phone) goes back to it with the
  editor, its undo history and the console as they were. Tutorials and
  Programs in the navigation (and Home's tiles, and the `/tutorials` and
  `/programs` links) open pages with a search field and cards, over the open
  project, which comes back as it was; opening a card opens the tutorial or
  imports the program. The Tutorials page lists the same three start
  tutorials by level under a Start here banner, which features the first
  not completed ("Start here", "Continue · Step n of m", or "Completed" once
  all three are done); the other tutorials stay reachable from New project.
  New project, a page of its own beside them (also at `/new`), starts a
  project from scratch, from one of 10 programs that build on the default
  server, or from one of 16 tutorials. The cluster row, the account menu's
  Settings or Cmd+, open Settings as a page of its
  own over the whole window: a list of sections (Network, Project, Block
  Explorer, Build, Connection, Editor, Notification, Server, Test UI, UI,
  Wallet, Experimental) built from the existing settings registry, and "Back
  to app", Escape or Cmd+, to return to the work as it was.
- Deploy history is new: a client-side store in `localStorage`, keyed by
  workspace, that records each real deploy as it happens.
- The user's choices in Sources and tools are kept on the device: skills
  switched, gateway servers turned off, and servers added. Credentials of an
  added server are not kept, so a reload asks for them again.
- Conversations and project code are persisted. Threads are keyed by project
  or tutorial, kept in IndexedDB on the device, and synced to Postgres when
  signed in. A restored thread is history the model can read back, not a
  resumed session: the provider is re-seeded from the text of the
  conversation, and the tool calls behind it are not replayed. What the panel
  showed is what comes back — every message, tool line and approval card. The
  model's own reasoning is not stored because it is never shown in the first
  place; the panel renders a working indicator while a turn runs, not the
  reasoning behind it. A card the user never answered comes back marked as
  unanswered rather than declined, and a device that has dropped the oldest
  messages of a long thread says so at the top of it.
- Project code syncs both ways, so signing in on another device picks up where
  the last one left off. Changes from two devices are merged file by file and,
  within a file, line by line; the user is asked only about lines both devices
  changed. Each device records what the server last accepted from it, which is
  what lets a reload tell a local copy that is behind the account from one
  holding work that never finished uploading, and deleting a project
  propagates rather than coming back on the next load.
- Privacy: the account menu links the Solana Foundation's privacy policy
  (`https://solana.com/privacy-policy`), which covers Playground. A signed-in
  user can delete their account from the account menu: the account's synced
  projects, conversations, sessions and AI usage are deleted from the server,
  their GitHub login is removed from the build records, and Playground asks
  GitHub to revoke its access; if GitHub could not, the menu says to remove
  the app in GitHub's settings. In this browser, projects and
  chats the account held leave as on sign-out; work never saved to the account
  stays. Google Analytics runs only for a visitor who allows it, in a banner
  shown once or later in Settings (Advanced, Analytics). The server deletes
  expired sessions daily and build records after 90 days.

Ecosystem grounding shipped: skills the model loads on demand
(`list_skills` / `load_skill` / `read_skill_reference`), and MCP tools — both
working on every backend, configured in the panel's Sources tab. MCP no longer
needs an Anthropic key: the Solana Developer MCP is reached through a gateway
we deploy with the client, and its tools can be called from a console with no
model connected at all. The `tools/list` and `tools/call` round trips are
verified against the live server; what has not been exercised is a full turn
where a *model* chooses to call one, since that needs a key.

Not started: real wallet adapters.

## What is real and what is mocked

Honesty rule for the demo — never present a mocked step as working.

- **Real:** the editor, file explorer, terminal, build against the build
  server, compiler stderr capture, deploy to devnet, the IDL-driven test
  panel, the wallet. All of it is the existing playground.
- **Real:** the build server. It is the Solana Foundation's deployment, not
  upstream's `api.solpg.io`.
- **Real:** the assistant's tool calls, the diff it proposes, Apply, and the
  Explorer link after a deploy.
- **Real:** the skills — fetched from the Foundation's own repository at
  `raw.githubusercontent.com`, not copies bundled and left to rot. Only the
  playground-environment skill's text is bundled. Which skills exist is the
  server's decision: the Sources tab lists what the deployment's `/api/skills`
  route offers, the same list for every backend, and a skill the deployment
  leaves out is absent. When that route cannot be reached, the panel has no
  skills. One community skill is listed, Surfpool, for a local network on
  localhost:8899. It starts switched off, is read from a fixed commit of its
  repository, and reaches the model only once the user checks it.
- **Real, behind a capability probe:** conversation and project sync. The
  client asks `/api/sync` whether the deployment has a database and stays
  purely local when it does not, so signing out or deploying without one
  changes nothing about how the playground works.
- **Real, behind sign-in:** the default backend. It answers only a user
  signed in with GitHub; signed out, the panel offers sign-in or a backend on
  the user's own key. Each user has a free daily allowance, smaller while
  their GitHub account is under a month old, that resets at 00:00 UTC. At the
  limit the panel says "You have used today's free assistant allowance. It
  resets at 00:00 UTC, or bring your own key to keep going."; when the free
  backend as a whole is out it says "The free assistant is out of capacity for
  now. Try again later," with the same advice. The conversation stays, and a
  backend on the user's own key has no such limit.
- **Real, with a gap:** deploy history. It is a genuine client-side store,
  not seeded or scripted, and records every real deploy — but not the
  transaction signature yet, because the deploy command it hooks into
  returns no signature to record.
- **Honest wording, not new work:** "Download IDL" on the Build surface
  saves the IDL a successful build already produced; "Upload IDL" on
  Deploy and Interact replaces the IDL this browser uses -- neither
  generates anything or writes anything on-chain.
- **Not view-only:** the Programs page's and New project's ecosystem program cards
  import from GitHub through upstream's own mechanism (`PgGithub.import`)
  into a normal, editable project -- they open as a normal project; those
  targeting Anchor newer than the pinned 0.29 will not compile on this build
  server.
- **Not yet verified live:** a full deploy round-trip through Flow. Devnet
  airdrops returned 429 (rate limited) during this pass, so the demo wallet
  needs to be pre-funded ahead of a live run rather than airdropped on
  demand.
- **Real, on every backend:** the Solana Developer MCP tools, including
  `program_autofixer`. That server sends no CORS headers, so a page cannot call
  it; our gateway does, which means the tools work with no Anthropic key at all
  — including in a console with no model connected. The Explorer MCP goes
  through the same gateway and is listed for everyone, signed in or not. Each
  server and each skill has a checkbox in the Sources tab; one switched off
  offers nothing to the next turn, and the choice survives a reload.
- **Real, stubbed only on request:** Rust intellisense and the `solana` and
  `spl-token` terminal commands. A deployment always ships
  the real packages. Local UI work may stub them with `USE_WASM_STUBS=true` to
  skip the WASM build; a stub throws a message pointing at
  `yarn --cwd client-v2 setup`.
- **Prototype-grade:** the default backend's spend: sign-in decides who can
  spend the configured key, but nothing yet caps how much one signed-in user
  spends.
- **Real, held in memory only:** your own key. It is never written to
  browser storage: a reload, a new tab, and a tab the browser duplicates or
  restores all ask for it again, with the backend chosen before (provider,
  model, base URL, effort, kept without the key in `localStorage`) already
  picked. Delete my key, in Settings (Assistant) and in the panel head's More
  menu, removes it and disconnects. It goes from the browser straight to the
  provider as a header on every request, never through our server, and is
  never logged or synced. Project code runs in the same origin and could read
  it while the tab is open.

## Getting SOL

Deploys, runs and calls on devnet cost SOL, paid by the user's Playground
wallet. When someone has none, or shows you an airdrop error, tell them the
ways below. You explain them; you have no tool that airdrops or sends SOL, so
never say you did.

The project state names the Playground wallet's public key, the address of
any wallet connected through the wallet chip, and which of them signs. Use the
signing wallet's address for `<address>` below and in commands for the user's
own wallet, unless the user names another. You never get a secret key or the
address of the user's RPC, so never ask for either. `Cluster: custom` means an
RPC whose network the Playground does not know, or has not read yet: do not
assume a network, a faucet or an airdrop for it; ask the user.

- **Airdrop.** The `airdrop` terminal command, or Get SOL on the wallet chip
  in the console bar, asks the network's faucet: 5 SOL at once on devnet, 1 on
  testnet. Automatic airdrop is off by default. Every network but a local
  validator (localnet) asks for a GitHub sign-in first.
- **The web faucet, when the airdrop is refused.** Once the faucet was asked
  and sent nothing, for a 429, its daily limit or any other failure, the
  terminal, the wallet chip, the wallet menu and the "Not enough SOL" cards
  say so and give these steps with a link filled in:
  1. Open the web faucet and sign in with GitHub. It asks for a GitHub
     account with a public repo: with none, fork solana-playground there.
  2. Confirm the airdrop. The address and the amount are filled in.
  3. Come back to Playground: the SOL shows in the wallet's balance, or press
     Try again on the card that asked.

  The link is
  `https://faucet.solana.com/?walletAddress=<address>&amount=<0.5|1|2.5|5>&cluster=<devnet|testnet>`;
  the faucet ignores any other amount or cluster. It keeps its own limit,
  apart from the RPC's, so it often works when the airdrop did not. A local
  validator has no web faucet.
- **Fund from a wallet.** "Send from your wallet" (the wallet chip, the
  account menu's Fund, the "Not enough SOL" cards) opens the Fund dialog,
  which sends SOL from a browser wallet such as Phantom or Solflare to the
  Playground wallet in one approved transfer.
- **Deploy from a browser wallet.** "Connect a wallet" on the wallet chip (or
  `connect <wallet>` in the terminal) makes an extension such as Phantom the
  current wallet. A deploy from it asks it twice: once to send the SOL for the
  deploy to the Playground wallet, which writes the program, and once to sign
  the deploy itself, so the extension owns the program. Afterwards, whether
  the deploy succeeded or not, the Playground wallet sends back the SOL it did
  not spend; if that transfer fails, the terminal says how much stayed there. Tutorials always deploy from the Playground wallet.

Mainnet has no faucet: there the wallet needs real SOL.

## Answering questions about this project

When someone asks what this is, what is planned, how it works, or why it was
built this way, answer from this file — it is the maintained source.

Lead with the outcome, then the supporting detail. Be concrete: name the actual
mechanism rather than gesturing at it. If something is not built yet, say so
plainly — the credibility of the whole demo rests on not overclaiming.

Answer "why" only from what this file states. If it does not say, say you do
not know rather than reconstructing a reason.
