# CLAUDE.md

Working notes for this repo. Style rules live in `CONTRIBUTING.md` — read it
before writing TypeScript or Rust; it is detailed and upstream-authoritative.
This file records only what the code and git history do not make obvious.

## This is a fork

`solana-foundation/solana-playground`, forked from
`solana-playground/solana-playground`.

`solana-foundation/solana-playground` `master` is the reference. Work lands
there through PRs, and upstream `solana-playground/solana-playground` reaches
it as squashed sync commits, each a chunk of upstream functionality, named
`chore(upstream): sync to <sha> (<range>)`. `hoodieshq/solana-playground`
forks `solana-foundation/solana-playground`; `master` is the default branch
of both.

Feature work is collected in hoodieshq before it reaches `master`: each plan
stage has an integration branch `scope/<stage>`, design polish has
`new-face-polish-2`, and each lands in foundation `master` as a whole through
one PR. A feature branch comes off its integration branch and its PR goes
against it; dev-process changes go straight to `master`.

`ci.yml` checks formatting and clippy for `server/` and the `wasm/` workspace,
and runs the tests of `server/` and of `wasm/rust-analyzer`, which is outside
that workspace and gets no formatting or clippy check;
on a PR it runs the `server/` jobs or the `wasm/` jobs only when its `changes`
job finds that area changed;
`client-v2.yml` guards `client-v2/` on the real wasm packages through
`reusable-client-v2.yml`, whose `build` job runs the production build and the
checks on what that build emits. To run these jobs locally, take the
`act` commands from `client-v2/docs/local-ci-with-act.md`: they run
`reusable-client-v2.yml` with `workflow_call` from `client-v2/`, where its
`.actrc` sits, and need `--trust-project-actrc`. `ci.yml`
and `client-v2.yml` run on pushes to `master` and on every PR, and `ci.yml`
also runs twice a week on a schedule, which builds the template images
whose pinned downloads a PR checks only when it changes them: a
`pull_request` run reads the workflow from the PR's merge commit, and no
`pull_request` workflow runs while the PR has a merge conflict.
Once `PREVIEW_DB_PROVIDER` is `cloud-sql`, the Vercel Git integration's
previews, built only for integration branches (`isIntegrationBranch` in
`client-v2/scripts/vercel-ignore-build.mjs`), read the shared preview database
`solpg_preview`; until then previews stay on Neon. By convention
`preview-shared-db.yml` migrates it on push to `master` and nothing else does;
review of workflow changes enforces that, not the workflow.
`preview.yml` deploys a labelled PR's preview with a database of its own and
`preview-sweep.yml` cleans up after it on a schedule; all three run only in
the repository the `PREVIEW_REPOSITORY` variable names, once
`PREVIEW_DB_PROVIDER` is `cloud-sql` (or, for the Neon path being retired,
`NEON_PROJECT_ID` is set) there.
GitHub runs scheduled workflows only from the default branch.

`cicd.yml` deploys App Engine from a tagged commit on `master`. A push to
`master` also deploys `client-v2` to Vercel production, so run
`migrate-production-db` first when migrations are pending: "migrate first,
then merge to `master`"
([deploy-client-vercel.md, "Conversation and project sync"](client-v2/docs/deploy-client-vercel.md#conversation-and-project-sync)).

Greptile reviews only PRs into `master` on the foundation repository, as
`greptile.json` configures. When adding a file of review rules, add it to `customContext.files` in
`greptile.json`. Specs need no entry: its instructions point at `openspec/`.

## The client

`client-v2/` is the fork's only frontend and **where the fork's work
happens**: the AI assistant panel, the Solana-brand theme, the four-column
frame (`src/widgets/layout-shell`) and the Flow view inside it. The fork
deleted upstream's `client/` (HOO-2686); the `sync-upstream` skill drops
upstream's changes to it, and an upstream `client/` feature the fork wants is
ported to `client-v2/` by hand.

`server/` is the build server. It starts from upstream's code, but we run our
own instance, so the server, its image toolchain and the deploy mechanics are
the fork's: a change there is planned and reviewed as our work. `wasm/` holds
upstream's client-side crates, plus fork-owned changes. In both,
code we have not changed stays as upstream ships it, and every fork-owned
change is listed under "Gotchas", so an upstream sync keeps it.

## Commit messages

The fork uses Conventional Commits (`feat:`, `fix:`, `chore:`, with an optional
`(client-v2)` / `(tutorials)` scope). This **contradicts `CONTRIBUTING.md`**,
which describes upstream's `server: Add feature` / no-prefix-for-client style.
Follow the fork's convention; follow CONTRIBUTING only in a PR meant for
upstream.

## Setup and commands

Node is pinned by `.nvmrc`; package manager is yarn 1.x.
All commands run from `client-v2/`.

```sh
yarn setup                 # REQUIRED first: real wasm/*/pkg, install, generate (see below)
yarn setup:with-stubs      # the same with wasm stubs: USE_WASM_STUBS=true, opt-in only
yarn dev                   # generate-fast + crates (skipped on stubs) + craco start; refuses unrequested stubs
yarn dev:with-stubs        # yarn dev with USE_WASM_STUBS=true
yarn build                 # the whole production build: setup-wasm.sh, build:bundle (~1h on a cold target)
yarn build:bundle          # lint:layers + generate + craco build + secret scan + source-map upload, over whatever wasm/*/pkg holds; Vercel runs this
yarn test                  # test-types + test-unit + build:bundle
yarn test-types            # tsc over the tests program, then over the app (tsconfig.app.json)
yarn test-e2e              # playwright; refuses unrequested stubs (test-e2e:with-stubs)
yarn test-api              # node --test, for api/ and **/server/*.mjs
yarn bundle:info           # rewrite bench/BUNDLE.md from build/; commit it when bundle sizes move
yarn check-format          # prettier; CI enforces this
yarn lint                  # eslint over src/, api/, e2e/; CI enforces this
yarn spec:validate         # openspec validate --all --strict; CI enforces this
yarn run check             # what CI runs, minus the production build and the yarn.lock and db/schema.sql checks;
                           # `run` is required: yarn 1's built-in `check` shadows the script
yarn db-migrate            # dbmate up; reads client-v2/.env
yarn db-status             # which migrations are applied
yarn db-dump               # regenerate db/schema.sql after a migration
```

`make help` at the root lists Vercel deploy targets.

Once per machine, for planning: `npm i -g @fission-ai/openspec@latest`
(or `brew install openspec`). The `/opsx:*` commands committed under
`.claude/` call it.

## Frontend rules and specs

`client-v2/CLAUDE.md` is loaded whenever work happens in that folder and
holds the rules for the client: layers, components, what review keeps
finding, the checklist before a PR, and the OpenSpec workflow. Specs and
change proposals live in `openspec/`; `openspec list` shows the changes
under `openspec/changes/`, which hold work with tasks left. Finished changes
are archived under `openspec/changes/archive/` and are a record, not work.
Asked to build something in the client, look in `openspec/changes/` first.

## Gotchas

- **Production runs one database, Postgres,** for conversation and project
  sync, reached only from `client-v2/api/*.mjs`. The Rust build server in
  `server/` holds no database and serves no share routes. In the local
  `compose.yaml`, the `v2`/`v2-prod` profiles run `server-standalone` beside
  Postgres and a `migrate` service.
  Migrations live in `client-v2/db/migrations`, are applied with
  `yarn db-migrate` (or compose's `migrate`), and are never run from a
  serverless function. `db/schema.sql` is generated by
  `yarn db-dump` (which runs `pg_dump` inside the compose container, so no host
  Postgres client is needed) -- regenerate it whenever a migration changes.
- **`api/*.mjs` is not covered by `yarn test-unit`.** vitest collects
  `.js`, `.jsx`, `.ts` and `.tsx` test files under `src` and the in-source
  test blocks of `src/**/*.{ts,tsx}` (`include` and `includeSource` in
  `vitest.config.ts`), so no `.mjs`, and the server modules need real Node.
  Run `yarn test-api` (`node --test`); it loads `client-v2/.env`, and the
  database-backed cases skip themselves without `DATABASE_URL` rather than
  failing.
- **Secrets live in `client-v2/.env`**, not `.env.local` -- so dbmate and
  `yarn test-api` find them without an env prefix on the command. Both names
  are gitignored.
- **No value from a `.env*` file is ever written to a tracked file**, the
  pulled `.vercel/.env.*.local` included: not in a fixture, a doc, a comment,
  a commit message or a PR body. A test or an example takes a made-up value
  of the same shape. The pre-commit hook (`core.hooksPath .githooks`) runs
  `client-v2/scripts/check-env-leaks.mjs --staged`, which fails a commit whose
  added lines hold such a value; `--range <base>` checks a whole branch.
- **Sync and persistence gotchas** (chat threads, sync mark, merges, push gate, tabs,
  keypairs, diagnostics) live in `.claude/rules/project-sync.md`, which loads when a
  session reads a file under `client-v2/src/features/persistence`, `src/effects`,
  `src/views/sidebar/assistant`, `src/utils/explorer`, `src/components/Editor/Monaco`,
  `client-v2/api` or `client-v2/db`, or the program-info and tutorial modules. Read it
  before touching anything that reads or writes `/.config/chats`, `/.config/sync*` or
  `project_files` from elsewhere.
- **`wasm/` carries two fork-owned pins that an upstream sync must keep:**
  the exact `wasm-bindgen` version under `[workspace.dependencies]` in
  `wasm/Cargo.toml`, which every member that depends on `wasm-bindgen`
  references with `workspace = true`, and the one in
  `wasm/rust-analyzer/Cargo.toml`, outside the workspace. wasm-pack needs a
  `wasm-bindgen` binary at the exact crate version, and
  `client-v2/scripts/vercel-install.sh` installs it from what those pins lock
  (`client-v2/docs/deploy-client-vercel.md`, "wasm-bindgen"). A bump changes
  the pin and the lockfile together. `wasm/anchor-idl-convert`, also outside
  the workspace and built by nothing in the fork, pins the workspace's version
  exactly, so a regenerated lock cannot move it.
- **`wasm/rust-analyzer` converts columns between UTF-16 and UTF-8, which an
  upstream sync must keep.** Monaco counts UTF-16 units and the analyzer UTF-8
  bytes. Without `get_offset` (`src/utils.rs`), a cursor after an emoji can
  panic the analyzer; without the same step in `text_range`
  (`src/to_proto.rs`), highlights and edits land in the wrong columns. Its
  `wasm-bindgen-rayon` is a `wasm32`-only dependency so that `cargo test` runs
  on the host; `.cargo/config` makes it need `--target <host triple>`.
- **`wasm/rust-analyzer` clears `src/lib.rs` when the project has none, which
  an upstream sync must keep.** `set_local_files` (`src/world_state.rs`)
  empties the crate root's text once a reload has no `src/lib.rs`. Without it,
  a `mod x;` left in that text panics the analyzer on the next question about
  any file ("no entry found for key"). The same function takes only the highest
  `src/lib.rs` as the crate root. Matching any `lib.rs` gives two files one id,
  and the last one's text. So of several programs in one project, only one is
  analyzed as a crate.
- **`wasm/rust-analyzer` appends empty `#[lang = "..."]` impls to `core`,
  `alloc` and `std`, which an upstream sync must keep** (`CORE_LANG_IMPLS`,
  `ALLOC_LANG_IMPLS` and `STD_LANG_IMPLS` in `src/world_state.rs`). Without
  them completions miss the inherent methods of `str`, `u64` and the other
  primitive types, such as `len`, and still list trait methods. The pinned
  analyzer finds inherent methods by an attribute the standard library no
  longer has.
- **`wasm/rust-analyzer` keeps library files out of a rename and a jump, which
  an upstream sync must keep.** The client applies every edit and link to the
  open file, so `is_local_file` (`src/world_state.rs`) refuses a rename that
  edits `core.rs`, and drops definitions, implementations and declarations in a
  library.
- **`wasm/` also carries the built-in wallet's CLI signing, which an upstream
  sync must keep:** the wallet signs the CLIs' transactions at the send step
  under the key origin (OpenSpec `wallet-signing`). Keep
  `solana-client/src/deferred_signer.rs` and its call in
  `send_transaction_with_config`, `utils/solana-playground-utils/src/wallet.rs`
  with the `wallet` feature, and the CLIs' `wallet_signer()` calls.
- **`server/` carries fork-owned changes that an upstream sync must keep,**
  so a conflict there is resolved by hand, never by taking upstream's file:
  the share routes and MongoDB are gone (`e5d1cf747`); the stable build runs
  Anchor 1.1.2 without IDL generation (`c45a8dcd9`); `routes/build.rs` gives
  each request `REQUEST_TIME_LIMIT`, wait included, holds the slot until the
  build process ends and sweeps old build directories (HOO-2874, #174); and
  `Permit::acquire` bounds the wait for a slot with `QueueLimits`, answering
  `Error::Busy` (`503` with `Retry-After`) past it (HOO-2908, #182), set by
  `PG_BUILD_QUEUE_LIMIT` and `PG_BUILD_QUEUE_WAIT_SECS` in `config.rs` and
  `server/app.yaml`. The stable build also emits sBPF v3, since devnet,
  testnet and mainnet-beta refuse to deploy v0 to v2 programs (SIMD-0500,
  HOO-3097): `--arch v3` in `program.rs` and in both `cargo-build-sbf` lines
  of `server/Dockerfile`, `PLATFORM_TOOLS_VERSION` there pinned past the SDK's
  default, which ships no v3 sysroot, and the `RUN` that marks that default
  installed so `strip.sh` does not fetch it. The server runs only in its
  image, never on a host, so a host-only failure is not a finding.
  `REQUEST_TIME_LIMIT` fits inside the `maxDuration` of
  `api/build-server.mjs` in `client-v2/vercel.json`: change the two together.
  The unstable server's images carry fork-owned pins too: `images/Dockerfile.program`
  installs Solana, `cargo-build-sbf` (`--locked`), the platform tools and
  Criterion by checksum for each `solana_version` and `cargo_build_sbf_version`
  a template in `src/templates` names (a new version needs its arms there; the
  tool-stage step of `reusable-checks.yml` reads the versions from the
  templates), and `images/Dockerfile.proxy` installs its apt packages from a
  dated Ubuntu snapshot. `setup::build_images` runs `docker build` with
  inherited output, so a refused image build shows Docker's message, and the
  root `compose.yaml` publishes the build server on `127.0.0.1` only, since the
  unstable server holds the Docker socket. `config.rs` refuses to start on a
  `PG_` value that does not parse and on an unstable limit's name from before
  upstream renamed them (`RENAMED`), and the unstable build route's response
  limit defaults to `MAX_RESPONSE_LEN`, the largest response it can give.
  The unstable server bounds its disk (HOO-3125): setup starts a sweep that
  removes the folders under `programs/out` and `packages/out` no request has
  held (`host_fs::InUse`) for 24 hours, and gives each sandbox a default
  storage limit when Docker accepts `--storage-opt` (overlay2 over xfs with
  `pquota`; Docker Desktop does not), refusing to start on a set limit where
  it does not.
  A stable build cannot read the server's files (HOO-3121, SF#259) nor another
  build: the server is non-dumpable, and in the image the builds of slot `<n>`
  run as `solpg-build-<n>` through `sudo` and the wrappers of
  `server/build-user/`, kept out by file permissions alone, since App Engine's
  kernel has no Landlock. A new path in the home that a build must read goes in
  `READABLE` (`isolation.rs`, which closes the rest). A program's UUID is private
  to its client, so nothing a build is given names it: `program.rs` writes the
  sources into the slot and copies the binary out.
  `BUILD_SLOTS` makes the slots and their users, so the server does not start
  with a higher `PG_BUILD_CONCURRENCY`. CI's `Image server` job runs
  `server/build-user/probe.sh` against the image.
  `cicd.yml` gives each version its `PG_API_KEYS` from Secret Manager and
  reports a version that has none (`docs/server-release.md`).
- **The wasm packages are real unless `USE_WASM_STUBS=true` says
  otherwise.** The local `wasm/*/pkg` deps that `REAL_WASM_MARKERS` names
  compile from Rust, and `yarn install` refuses to run while their directories
  are missing. The fork
  has no `wasm/anchor-cli`, since the terminal's `anchor` command is TypeScript
  (`client-v2/src/commands/anchor`), no `wasm/sugar-cli`, taken out until its
  subcommands are validated on Devnet (HOO-2866), and no `wasm/playnet` or
  `wasm/pkgs/playnet`, since Playnet's binary was built from Solana forks the
  repository does not hold; an upstream sync that changes these folders keeps
  them deleted.
  `yarn setup` (`client-v2/scripts/setup-wasm.sh`) builds them into the
  checkout's own `wasm/target` and `wasm/rust-analyzer/target` (rust-analyzer is
  its own workspace). Never share one target folder between worktrees: cargo
  names a path `cdylib` without a hash and judges freshness by mtime, so one
  worktree packages another's `.wasm`. A linked worktree's missing target folder
  is first copied from the main checkout's (an APFS clone on macOS), so a warm
  build takes minutes, not the hour of a cold one. `setup-wasm.sh` unsets
  `CARGO_TARGET_DIR` and fails when a cargo config's `build.target-dir` moves
  either target folder, since both would share one folder again. `setup-wasm.sh` writes the stubs
  (`wasm/stub-packages.sh`) only under `USE_WASM_STUBS=true`, which the `:with-stubs` scripts and
  the manual `client-v2-with-stubs.yml` set; the stubs make Rust intellisense and the `solana`/
  `spl-token` terminal commands throw. `yarn start`, `yarn dev`,
  `yarn dev-cra` (which `vercel dev` runs) and `yarn test-e2e` refuse stubs
  nobody asked for, `vercel-install.sh` refuses the variable, and the
  Vercel build fails on a bundle that carries a stub or lacks any of the
  real packages (`REAL_WASM_MARKERS` in `client-v2/scripts/wasm-stubs.mjs`);
  `openspec/specs/client-v2-build/spec.md` holds these requirements. yarn 1 copies a `file:`
  package again only when its folder is missing, so `setup-wasm.sh` clears
  `node_modules` (all but `.cache`, less webpack's `default-<mode>` caches, which
  identify a package by name and version) before it installs; `--check-files` alone
  keeps the old copy, and an install over an old tree also kept a stale hoisting
  that failed webpack on `@noble/hashes/sha3`. The variable's name lives in `client-v2/scripts/wasm-stubs.sh`
  and `client-v2/scripts/wasm-stubs.mjs`. `client-v2.yml` runs on the real
  packages: the `wasm` job of `reusable-client-v2.yml` builds them once, cached
  under Vercel's `wasm_source_key`, and the other jobs download them.
- **`client-v2/public/` is tracked files**, edited in place: the brand
  icons, `manifest.json`, `og.png`, and the curated program gallery
  (`programs/programs.json`), and `index.html`, whose `%SITE_URL%`
  `craco.config.js` fills from `resolveSiteUrl` (`scripts/site-url.mjs`). The rest
  is the part of upstream's assets
  repository that `client-v2/scripts/assets-import.txt` lists, at the commit
  in `client-v2/scripts/assets-commit.txt`; upstream's `tutorials/` is left
  out, and the ladder tutorials keep their thumbnails in
  `src/tutorials/<slug>/`. An upstream sync imports changes to the listed
  paths with the `sync-upstream` skill's `assets` command. The code fonts
  (npm packages imported in `src/index.tsx`), the icons (`lucide-react`), and
  the framework logos (`src/frameworks/<name>/`) are not in `public/`, and
  neither is `robots.txt`: the build writes it per deployment
  (`scripts/robots.mjs`, emitted by `craco.config.js`). Every
  image there, in `src/tutorials/`, and in `src/frameworks/` goes through
  `client-v2/scripts/optimise-image.mjs` first; `yarn test-api` fails on one
  the script would still change.
  A Markdown tutorial under `public/tutorials/` shows only when
  `client-v2/src/tutorials/markdown-tutorials.json` lists its folder, with
  its date, and the sync then imports its whole folder; a listed folder that
  is missing fails the build. The `generate`
  scripts write `public/crates`, `public/packages`, and each tutorial's
  `content.json`; those stay gitignored.
- **`docs/assistant-context.md` is the in-product assistant's context**, not
  Claude Code's. It is the source of truth; `yarn sync-assistant-context` copies
  it into `client-v2/src/views/sidebar/assistant/content/`. Edit the `docs/` copy.
  It is also the best single description of what the fork is building and what is
  real vs mocked — read it before answering product questions.
- **`docs/decisions.md`, `docs/product-brief.md` and `codebase-map.yaml` are
  referenced throughout but do not exist in this repo.** Don't cite them as if
  they do; the D-numbers in comments (`D6`, `D19`) have no resolvable target here.
- Building against the public server (`https://api.solpg.io`) works from
  `localhost:3000` — CORS allows it. No Docker or Rust toolchain needed to run
  the client.

@AGENTS.md
