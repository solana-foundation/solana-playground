# Deploy the client to Vercel

Vercel's native Git integration deploys every push from the dashboard's Root Directory, `client-v2`: the Production Branch ([settings](#verified-vercel-project-settings)) to production, and `master-production`, `scope/*`, `integration/*` and `new-face-polish-<n>` to a preview. Every other branch is skipped by `vercel.json`'s `ignoreCommand` (`scripts/vercel-ignore-build.mjs`); a ticket branch gets a preview from the `preview` label or a local deploy. A Git-integration preview reads the shared preview database its Preview environment names; `preview.yml` and the Makefile also deploy previews, built outside Vercel (on a runner, or wherever `make` runs), each with a database of its own ([Preview databases](preview-databases.md), and [Neon preview databases](neon.md) while the Neon path remains). Makefile targets pin `client-v2` themselves and work whatever the dashboard holds; see [Which client gets deployed](#which-client-gets-deployed).

Every Makefile target acts on the Vercel project `VERCEL_DEPLOY_PROJECT_ID` names, and the targets listed in [One-time setup](#one-time-setup) step 5 refuse a checkout linked to any other project. The team keeps that variable on its staging project, so `make deploy-client-to-vercel-preview` delivers a build from a laptop there, separate from the production project the Git integration deploys. To migrate or deploy that production project from a laptop, set its ID for the run, as [Migrations](#migrations) shows. The root `Makefile` includes `client-v2/Makefile.vercel`, so every target runs from the repository root as `make <target>`, the same as `make -f client-v2/Makefile.vercel <target>`; `make help` lists them.

## Release checklist: `client-v2` to production

The Foundation's production on Cloud SQL is set up by the [production runbook](production-runbook.md) instead; this
checklist describes a project whose production database is on Neon.

Nothing below has been run end to end yet — see [Known gaps](#known-gaps). The
order is the point: each step assumes the ones above it, and steps 1–7 come
**before** the first production build of `client-v2`. `master` already
holds the persistence code, so any push to it — or a redeploy — ships that code
as soon as the Root Directory points at `client-v2`.

1. **One-time setup is done** — [below](#one-time-setup).
2. **Production env vars**, scoped to Production —
   [Assistant default backend](#assistant-default-backend) and
   [Conversation and project sync](#conversation-and-project-sync):
   - `DATABASE_URL` — the pooled URL of production's Neon database, the same one
     `migrate-production-db` migrates. It is in a Neon project of its own,
     never the preview project ([Neon preview databases](neon.md)). After the
     move to Cloud SQL, `DB_PROVIDER=cloud-sql` and the `CLOUD_SQL_*` and
     `GCP_*` variables replace it ([Cloud SQL for client-v2](cloud-sql.md),
     steps 6 and 7).
   - No `AUTH_OAUTH_PROXY_*` variable: previews sign in through the staging
     sign-in host, never production. The build fails on any
     of them; the host flag belongs only on that host's own project
     ([Sign-in on previews](#sign-in-on-previews)).
   - `SYNC_ENABLED=true`.
   - `AUTH_SECRET` — generated for production, never reused from a preview.
   - `AUTH_BASE_URL` — the production origin. **Required here, not optional:**
     without it `resolveBaseURL()` (`src/features/auth/model/auth.mjs`) falls
     back to Vercel's hostnames for the deployment, its per-deployment URL
     and branch alias, and the production domain is neither: sign-in there
     is refused, and the origin checks (`isAllowedOrigin`) in
     `api/agent.mjs`, `api/mcp.mjs`, `api/projects.mjs` and
     `api/conversations.mjs` answer its writes with `403`. A production build with `PG_AI_API_KEY` fails
     without it (`scripts/check-agent-env.mjs`).
   - `SITE_URL`, optional: the origin the share card's `og:url` and
     `og:image` name. Unset, the build takes Vercel's
     `VERCEL_PROJECT_PRODUCTION_URL`, the project's production domain, which
     Vercel sets on every build, previews included (`resolveSiteUrl` in
     `scripts/site-url.mjs`); a build outside Vercel takes
     `https://playground.solana.com`. Set it only when the card must name
     another origin, such as a Preview environment with a domain of its own.
   - `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` — see step 3.
   - `CACHE_SEAL_KEY`: `openssl rand -hex 32`, Production only, never on
     Preview or Development, stored as Sensitive so nobody who can read the
     project's variables can seal an archive. A production build fails
     without it ([Sealed production cache](#sealed-production-cache)), so a
     production built locally (`make deploy-client-to-vercel-production`),
     which pulls a Sensitive variable as empty, stops at the install; deploy
     production from Vercel's own build.
   - `CRON_SECRET`: generated for production; without it the daily
     retention job and the 6-hourly stale-turn sweep answer `503`
     ([Conversation and project sync](#conversation-and-project-sync)).
   - `SENTRY_AUTH_TOKEN`: a production build fails without it
     (`scripts/upload-sourcemaps.mjs`). A local `vercel build` pulls a
     Sensitive variable as an empty value, which fails the same way, so a
     production built locally needs it stored as a variable that is not
     Sensitive.
   - `PG_AI_*`: set only after sign-in (`AUTH_SECRET`, `GITHUB_CLIENT_ID`,
     `GITHUB_CLIENT_SECRET`, `DATABASE_URL`) and the [firewall](firewall.md)
     rules. `/api/agent` answers only signed-in users, and a production build
     fails when the key is set without sign-in or `AUTH_BASE_URL`
     (`scripts/check-agent-env.mjs`).
3. **GitHub OAuth app for production.** Its callback URL is
   `<AUTH_BASE_URL>/api/auth/callback/github`. It serves production only:
   previews sign in through the staging sign-in host's own app, by the
   [OAuth proxy](#sign-in-on-previews), and production holds no
   `AUTH_OAUTH_PROXY_*` variable.
4. **Build server CORS.** `PG_CLIENT_URLS` on the build server includes the
   production origin.
5. **Dry run on a preview**, from `master`:

   ```sh
   make -f client-v2/Makefile.vercel migrate-preview-db
   make -f client-v2/Makefile.vercel deploy-client-to-vercel-preview
   ```

   This uses the Neon branch `preview/master`, cut from the preview Neon
   project, so the dry run runs on preview data. On the preview URL:
   `/api/sync` answers `{"enabled":true,"db":"ok"}`, sign-in works, and a
   project edited in one browser shows up in a second.
6. **Migrate production**, with the ID of the project the Git integration
   deploys, not the staging project `VERCEL_DEPLOY_PROJECT_ID` holds; see
   [Migrations](#migrations) for the link and the variable:

   ```sh
   make -f client-v2/Makefile.vercel migrate-production-db
   ```

   A deployment that ships ahead of its migration runs against a schema
   missing what it expects — and `/api/sync` still reports `db: "ok"`, because
   it checks reachability, not schema.
7. **Dashboard settings.** Production Branch `master`; Root Directory →
   `client-v2`.
8. **Deploy.** Redeploy the latest `master` commit from the dashboard, or
   push to `master`.
9. **Smoke test production** the same way as step 5.

Rolling back the deployment (`vercel promote <previous-url> --prod`) does not
roll back the schema. Migrations are additive so far, so the previous build
runs against the newer schema; revisit this once one is not.

`installCommand` = `bash scripts/vercel-install.sh` (rustup + `wasm/build.sh` + `yarn install`); `buildCommand` = `bash scripts/vercel-build.sh` (the environment checks, `yarn build:bundle`, then the check that the bundle carries no wasm stub; a script because Vercel rejects a `buildCommand` over 256 characters). It runs `yarn build:bundle`, not `yarn build`, which would compile the wasm packages a second time and miss the install step's cache. Wasm must precede `yarn install` because `client-v2/package.json` has `file://../wasm/*/pkg` deps that don't exist until `wasm-pack` runs.

## Verified Vercel project settings

| Setting | Value |
| --- | --- |
| Plan / Build Machine | Enterprise + **Enhanced** |
| Framework Preset | Other |
| Root Directory | `client-v2` |
| Production Branch | `master` |
| Ignored Build Step | set by `vercel.json` `ignoreCommand` (`scripts/vercel-ignore-build.mjs`) |

The Production Branch row was confirmed on 2026-10-19.

## How long a function may run

`vercel.json` sets `functions."api/agent.mjs".maxDuration = 300`. That
route streams a model's answer, so it is the only one that can outlive a
default; every other `api/*.mjs` handler answers in one round trip and
keeps the platform default.

**Why 300 and not less.** A value in `vercel.json` overrides the
platform default in *both* directions, and which default applies depends
on a project setting nobody has checked here:

| Compute mode | Default | Max (Enterprise) |
| --- | --- | --- |
| Fluid (on by default for projects created since ~2025-04) | 300 s | 800 s |
| Legacy serverless | 15 s | 900 s |

On legacy, 15 s cuts a long streamed answer off mid-sentence, which is
what this setting exists to prevent. On Fluid, a smaller number would
*lower* a limit that is already fine — a `maxDuration` of 60 would have
introduced the very truncation it was meant to fix. 300 is the one value
that is right under either reading: it raises the legacy default and
matches the Fluid one.

**Open, and needs the dashboard:** confirm whether this project runs
Fluid compute (Settings → Functions). Once known, this number can be
chosen on evidence rather than on the safe overlap.

A cut-off stream is not silent on the client side either: `api/agent.mjs`
aborts the upstream request when the browser goes away, and reports a
failed stream as an SSE `error` event rather than ending quietly.

## Which client gets deployed

Both paths build `client-v2`, each from its own setting:

| Path | Root Directory used | Deploys |
| --- | --- | --- |
| `git push` (Git integration) | dashboard: `client-v2` | the fork's client |
| `make -f client-v2/Makefile.vercel deploy-client-to-vercel-preview` | pinned to `client-v2` | the fork's client |

`vercel build` takes the built directory from `settings.rootDirectory` in `.vercel/project.json`, which `vercel pull` caches from the dashboard. `vercel.json` has no `rootDirectory` key, so the dashboard is the only source for the Git path. `vercel-link-preview` rewrites the cached value to `client-v2` after every pull, so the local targets build the fork whatever the dashboard holds.

## One-time setup

1. Create the project. Framework: Other. Root Directory: `client-v2`.
2. Build Machine: Enhanced on Enterprise; default on Pro.
3. Production Branch: `master`. Ignored Build Step: leave it; `vercel.json`'s `ignoreCommand` overrides it.
4. A Vercel token, only if you need one — see [Tokens](#tokens). Local deploys do not: the Makefile targets fall back to your `vercel login` session.
5. Set `VERCEL_DEPLOY_PROJECT_ID` in `client-v2/.env` to the Project ID (`prj_…`) from the project's Settings → General. Two teams each have a project named `solana-playground`, so these targets stop unless `.vercel/project.json` links this project:
   - `vercel-link-preview` and `vercel-link-production`, and the preview and full production deploys, which run them first: the project check, then the login check (`vercel whoami`, see [Tokens](#tokens)).
   - `deploy-client-to-vercel-prod-fast` and `migrate-production-db`: the project check only.
   - `preview-db-branch` and `migrate-preview-db` with `DB_PROVIDER=cloud-sql`: the project check only, because that path reads the link's Preview pull. With `DB_PROVIDER=url` they read `NEON_PROJECT_ID` and need no link.
6. Set `VERCEL_DEPLOY_TEAM` in `client-v2/.env` to the slug or ID of the team that owns that project, for example `hoodies` (`vercel teams ls`, `id` column). Only linking reads it.

   Either value can be given for one run instead, and wins over `client-v2/.env`; an empty value counts as unset:

   ```sh
   VERCEL_DEPLOY_PROJECT_ID=prj_xxx make vercel-link
   make vercel-link VERCEL_DEPLOY_PROJECT_ID=prj_xxx
   ```

7. Log in to the Vercel CLI with an account in that team (from repo root). The target runs the CLI version pinned as `VERCEL_CLI`; the session it stores serves every target that runs without `VERCEL_TOKEN`:

   ```sh
   make vercel-login
   ```

8. Link the local checkout (from repo root):

   ```sh
   make vercel-link
   ```

   No token is needed. The target runs `vercel link --yes --team "$VERCEL_DEPLOY_TEAM" --project "$VERCEL_DEPLOY_PROJECT_ID"` in a temporary directory under `.vercel/`. It accepts only a `prj_` ID, because a project name could make `vercel link --yes` create a project in the team. It copies only `orgId` and `projectId` into `.vercel/project.json`, and copies only `orgId` and `projectId` into `.vercel/project.json`, because `vercel link` also writes a `.env.local` with an OIDC token and edits `.gitignore` in the directory it links.
9. Neon: set `NEON_API_KEY` and `NEON_PROJECT_ID` in `client-v2/.env` and on GitHub (a secret and a variable); see [Neon preview databases](neon.md#configuration).

Add the Vercel deployment origin to the server's [`PG_CLIENT_URLS`](https://github.com/solana-playground/solana-playground/blob/cd5555155c61572c8c49fb351890519af9e493ef/.env.example#L3) environment variable or CORS will reject every request.

## Deploy

- **Automatic:** push. The Git integration builds `client-v2`, the dashboard's Root Directory. A push to the Production Branch deploys to production; a push to `master-production` or to a `scope/*`, `integration/*` or `new-face-polish-<n>` branch deploys a preview (any other branch is skipped), reachable at its per-commit URL, and at the branch's alias; each signs in when the staging host lists it ([Sign-in on previews](#sign-in-on-previews)).
- **Local preview:** `make -f client-v2/Makefile.vercel deploy-client-to-vercel-preview`. Promote later with `vercel promote <url> --prod`.
- **Local production:** `make -f client-v2/Makefile.vercel deploy-client-to-vercel-production`. The target prints the branch and commit, asks for a typed `yes`, and then runs `vercel build --prod` and `vercel deploy --prebuilt --prod`. Run `migrate-production-db` first when migrations are pending. Like the fast deploy below, it deploys to the project `VERCEL_DEPLOY_PROJECT_ID` names; [Migrations](#migrations) shows how to name the Git-integration production project for one run.
- **Local production, fast:** `make -f client-v2/Makefile.vercel deploy-client-to-vercel-prod-fast`. Rebuilds from the working tree in ~5 minutes by skipping `installCommand` (rustup + `wasm/build.sh`, about an hour). It refuses to run unless a previous full build left `client-v2/node_modules` and the real — not stubbed — `wasm/*/pkg` packages on disk. It deploys whatever is in the working tree, committed or not.

`vercel-link-preview` or `vercel-link-production` runs automatically as a prerequisite of the preview and full production targets.

A Git-integration build with no cache does not finish inside Vercel's [build time limit](https://vercel.com/docs/builds#limits-and-resources). A local build has no such limit, and it reuses the Rust state of earlier local builds (see [Build cache](#build-cache)).

To pick up only changed **server-side** variables (anything `api/*.mjs` reads), no rebuild is needed: re-run `npx vercel@<version> deploy --prebuilt --prod --archive=tgz` on the existing `.vercel/output`, with the version pinned as `VERCEL_CLI` in `Makefile.vercel`. Variables are attached to functions when a deployment is created. `REACT_APP_*` are inlined into the bundle and do need a rebuild.

`deploy-client-to-vercel-preview` resolves this git branch's Neon branch first, before building, and passes it as `-e DATABASE_URL=<pooled url>` so the deployment overrides the project-level variable. Resolving first is deliberate: a Neon failure should not cost a full wasm build.

`--archive=tgz` is not optional. The prebuilt output is about 16k files and the upload API rejects more than 15000 (`files should NOT have more than 15000 items`), so the tree goes up as a single tarball.

### Smoke test after a push to `master`

The `smoke` job of `client-v2.yml` runs on every push to `master` in `solana-foundation/solana-playground` and fails unless that commit's production deployment answers `{"enabled":true,"db":"ok"}` on `GET /api/sync`, so a database production cannot reach is a red run, not users staying local unnoticed. It reads the commit's `Production` deployment from the GitHub deployments API, where the Vercel GitHub app records it (no Vercel token), waits up to 30 minutes for a `success` status, and probes that deployment's own URL with `scripts/smoke-sync.mjs <url>`, which you can run by hand against any URL (set `SMOKE_BYPASS_SECRET` for a protected one). A failed probe names the URL and the body in the log and the run summary; a failed or timed-out deployment names the commit and Vercel's log URL. The deployment's URL is behind Deployment Protection, so the job sends Vercel's Protection Bypass for Automation secret from the repository secret `VERCEL_AUTOMATION_BYPASS_SECRET`; without it the job passes with a warning and a summary entry saying production was not checked.

## Build cache

Three caches, one per part of the install:

| What | Where | Why there |
| --- | --- | --- |
| `node_modules` | Vercel's [build cache](https://vercel.com/docs/deployments/troubleshoot-a-build) | Vercel restores it before the install. `yarn install` is skipped when the restored copy was installed from the same `yarn.lock`, `package.json`, wasm packages, and Node version (`node_modules/.cache/install-key`). Otherwise everything but `node_modules/.cache` is removed first: a build whose `yarn install` ran over a restored tree from another install key failed to resolve `@noble/hashes/sha3`, and a clean install of the same commit built. Why the restored tree broke is unverified. |
| The built `wasm/*/pkg` directories | Vercel [Remote Cache](https://vercel.com/docs/monorepos/remote-caching), with a copy in `node_modules/.cache/wasm-pkg` | The build cache is saved only by a successful build, and a build that compiles the wasm packages does not finish in time. Remote Cache takes the upload mid-build. |
| The default crates in `public/crates` (`DEFAULT_CRATE_FILES` in `scripts/vercel-install.sh`) | Vercel Remote Cache, with a copy in `node_modules/.cache/default-crates` | Generating them installs a Rust toolchain and compiles `syn-file-expand-cli`. A hit needs no Rust. |

The default crates follow the same order as the wasm packages: the local copy, then Remote Cache, then `scripts/generate-default-crates.mjs`; `vercel-install.sh` uploads the result before `yarn install`. Their key is derived from the generator's (`generate-default-crates.mjs --key`), which hashes the script, `wasm/rust-analyzer/rust-toolchain.toml`, and the brotli version bundled with Node. During the build, `yarn generate` runs the generator again; it finds `public/crates/.default-crates-key` current and skips.

The supported crates (every other file in `public/crates`) are not cached. `yarn generate` runs `scripts/generate-crates.mjs` in every build, with the Rust in Vercel's image: `cargo fetch --locked` downloads the crates of `server/programs/Cargo.lock` (about 800 MB), the script compiles `syn-file-expand-cli`, and the expansion takes seconds. Locally on 16 cores that was 22.6 s, 11.9 s, and 1.6 s; on Vercel's 4 cores, 20 to 26 s in all (preview `dpl_DHaCX3RVDt1xfDXgffFETouqGBti`). `cargo fetch` is the only step that puts those crates on Vercel; without them the editor receives `index.html` for each crate and Rust Analyzer panics. The script fails the build when a supported crate is missing.

`scripts/vercel-install.sh` stores the wasm packages as one tar named by a hash of every file under `wasm/` except build output. Any change under `wasm/` produces a new hash and rebuilds every wasm package. The tar is looked up locally first, then in Remote Cache. On a miss the script builds, writes both, and only then runs `yarn install` and the client build, so a build that later exceeds the time limit still leaves the tar for the next one. A build that finds the tar locally uploads it when Remote Cache lacks it. An upload failure prints a warning and the build continues.

Remote Cache is reached through its [artifacts API](https://vercel.com/docs/rest-api/artifacts/upload-a-cache-artifact). The script expects the credentials in `VERCEL_ARTIFACTS_TOKEN` and `VERCEL_ARTIFACTS_OWNER`, and the build log says which of the two were set. Without the token only the local tar is used.

### Sealed production cache

Remote Cache is shared by every build of the team, and anything holding `VERCEL_ARTIFACTS_TOKEN` can write any entry: a preview build of a pull request, a CI job, a leaked token. Unpacking such an entry puts its code into the bundle. So a production build (`VERCEL_ENV=production`) takes back only archives a production build stored:

- It stores its archives under artifact keys derived from `CACHE_SEAL_KEY` and the cache key, so a preview build never reads or overwrites one of them by accident. The keys are not secret (the build log prints them); the seal is the control against a deliberate write.
- Beside each archive it stores a seal: HMAC-SHA256 over the artifact key and the archive's bytes under `CACHE_SEAL_KEY` (`scripts/cache-seal.mjs`), as `<archive>.seal` in Build Cache and as a second Remote Cache artifact named after the archive's content, so two overlapping production builds never pair one's archive with the other's seal.
- Before unpacking any copy, from Build Cache or Remote Cache, it checks the seal. A copy without a seal is discarded and treated as a miss. A copy whose seal does not match stops the build with `does not match its seal`: someone other than a production build wrote it. So does a seal check that fails for any other reason.
- Without `CACHE_SEAL_KEY`, or with one under 32 characters, a production build stops before it reads any cache.

This covers the wasm packages and the default crates. Preview and local builds are unchanged and keep the unsealed keys.

Build Cache is written by the project's builds, not through the cache token (unverified beyond Vercel's docs, which give no API to write it), so the restored `node_modules` is not sealed. Its install key holds the production cache name, so the first production build after the seal was introduced installs again from checked packages rather than reusing a tree installed from an unchecked archive.

`CACHE_SEAL_KEY` is set for Production only, so no preview or CI job ever holds it. To recover from a seal that does not match, rotate it: every production key changes with it, so the next production build finds no entries and rebuilds (about an hour for the wasm packages, which may need a second deployment, as on any wasm miss). Rotating it is also the step after any suspected leak.

Rust state (toolchains, cargo registry, and target dir) lives in `client-v2/.cache/rust`, outside `node_modules`. It is larger than the build cache size limit, so on Vercel it is empty at the start of every build. Locally it persists.

### wasm-bindgen

wasm-pack needs a `wasm-bindgen` binary at the exact version a package's lockfile resolves. The version is declared once per root: `[workspace.dependencies]` in `wasm/Cargo.toml` for the workspace members, `wasm/rust-analyzer/Cargo.toml` for `rust-analyzer`, which the workspace excludes. The lockfiles follow the pins; `cargo metadata --locked` fails in a root where they do not.

Without a matching binary on `PATH`, wasm-pack downloads a prebuilt release, and when that fails it runs `cargo install --force wasm-bindgen-cli` without `--locked`. Unlocked, Cargo resolves the newest release of every dependency, whether or not the toolchain of `wasm/rust-toolchain.toml` builds it: under Rust 1.75 that was [`time 0.3.55`](https://crates.io/crates/time/0.3.55), which needs Rust 1.88, and the install stopped with ``feature `edition2024` is required``. The log never says why the download failed: wasm-pack reports that with `log::warn!`, which `env_logger::init()` drops unless `RUST_LOG` is set. Why the download fails on Vercel is unknown; a `>>> wasm-bindgen <version>: prebuilt` line in a Vercel log shows the script's own download works there.

So `scripts/vercel-install.sh` installs each version itself, into `.cache/rust/wasm-bindgen/<version>/`, and runs `wasm/build.sh` one package at a time with that package's version first on `PATH`. Sources, in order:

| Log line | Source |
| --- | --- |
| `>>> wasm-bindgen <version>: cached` | A binary an earlier local build left in place |
| `>>> wasm-bindgen <version>: prebuilt` | The [release](https://github.com/rustwasm/wasm-bindgen/releases) tarball for `x86_64-unknown-linux-musl`, or `x86_64-apple-darwin` on macOS as wasm-pack chooses; arm64 runs it under Rosetta when installed |
| `>>> wasm-bindgen <version>: cargo install --locked` | `cargo install wasm-bindgen-cli --locked`, from the crate's own lockfile, when the tarball cannot be fetched or does not run |

`cargo install` runs on the toolchain of the package that resolves the version (`package_toolchain`): `wasm/rust-analyzer/rust-toolchain.toml` for `rust-analyzer`, `wasm/rust-toolchain.toml` for the workspace members. A later Rust refuses to compile `wasm-bindgen` below 0.2.88 (``older versions of the `wasm-bindgen` crate are incompatible with current versions of Rust``), so the workspace's toolchain cannot compile the version `wasm/rust-analyzer/Cargo.toml` pins.

The version comes from the lockfile, the file wasm-pack reads, after `cargo metadata --locked` has accepted it, so a bump without `cargo update` stops the build before wasm-pack asks for a version the script did not install. To bump: change the two manifests, then `cargo update -p wasm-bindgen` in `wasm/` and in `wasm/rust-analyzer/`.

## Crawlers

Every build writes `robots.txt` per deployment: `RobotsTxtPlugin` in `craco.config.js` emits the text `scripts/robots.mjs` gives, and `public/` holds no copy. The production site gets `Allow: /` and `Disallow: /api/`, and the build log says `allowed crawlers in robots.txt except /api/`. A preview (`VERCEL_ENV=preview`) disallows the whole site without any setting. A project that is not the public site but builds as production, such as a staging project or hoodies' `solana-playground` project, sets `DISALLOW_ROBOTS=true` (a build-time variable, not `REACT_APP_*`; only the exact value `true` counts) and gets the same disallow-all file; the build log then says `disallowed every crawler in robots.txt`. The variable is read at build time, so setting it takes a redeploy. Never set it on the Solana Foundation project that serves `playground.solana.com`: that domain would drop out of crawling.

`vercel.json` also sends `X-Robots-Tag: noindex, nofollow` on every host but `playground.solana.com`, whatever the variable says, since `vercel.json` cannot read the environment. It covers a staging deployment before its project sets the variable, and every page a crawler fetches without reading `robots.txt`. Where `robots.txt` disallows the whole site, a crawler that obeys it never fetches a page and so never reads the header: `Disallow` stops crawling, not listing, and a URL linked from elsewhere can still appear in search results without a snippet.

## Skew Protection

A deploy removes the hashed files it changed, so a tab opened before it asks for chunks that are gone. With [Skew Protection](https://vercel.com/docs/skew-protection) on, Vercel serves such a request from the deployment the tab came from, when the URL names it as `?dpl=<deployment id>`. No framework preset adds that query here, so `pinLazyFiles` (`scripts/skew-protection.mjs`) adds it at build time to JS, CSS and worker chunks, wasm, and media imported from code or CSS. A build adds it only when Vercel sets `VERCEL_SKEW_PROTECTION_ENABLED=1`, so with the setting off no URL changes.

To turn it on: Settings → Environment Variables, check that **Automatically expose System Environment Variables** is on; Settings → Advanced → **Skew Protection**, enable it and set the maximum age; then redeploy production. The build log then says `craco: pinned lazy files to this deployment`. Only deployments built after the switch carry the id, so the first deploy still breaks the tabs opened before it.

- **Maximum age** counts from when the deployment was created, not from when the tab opened. Set it above how long a release stays current plus how long a tab stays open after the next one. Past it, or once the deployment is deleted, the request goes to the current release; for a missing JS or CSS chunk the reload in `src/shared/lib/stale-release` then takes over.
- **A security fix in the client** does not reach a pinned tab until it reloads. To cut old releases off, open the fixed deployment's menu and set **Skew Protection Threshold**.
- **Not pinned:** page loads, `/api/*` calls, SVGs imported from code, files in `public/`, and the Monaco workers (`*.worker.js`), whose fixed names always answer, with the current release's worker. A build made on your machine (`vercel deploy --prebuilt`) has no deployment id and pins nothing.
- **The project-code sandbox** (`runtime.html`) is a page load, so each run gets the current release's sandbox. A chunk that a running sandbox asks for after a deploy can still be missing: its origin is opaque, and Vercel ignores the id on cross-origin requests by default.

## Public variables

Every `REACT_APP_*` variable a build sees is public: every visitor can read it in the bundle. CRA defines `process.env` as one object holding all of them, and third-party code that reads `process.env.<anything>` makes webpack inline that object, values and all, whether or not our code reads the variable. Set no other `REACT_APP_*` in any environment. The client reads only these, all in `src/shared/config/client-env.ts`:

| Variable | Holds |
| --- | --- |
| `REACT_APP_SERVER_URL`, `REACT_APP_SERVER_UNSTABLE` | the build server, and whether to use its `/unstable` routes |
| `REACT_APP_{DEVNET,TESTNET,MAINNET}_RPC_URL` | the platform RPC endpoints |
| `REACT_APP_{DEVNET,TESTNET,MAINNET}_READ_BUFFER_RPC_URL` | the RPC a deploy reads its program buffer through |
| `REACT_APP_{DEVNET,TESTNET,MAINNET}_SEND_TX_PER_SECOND` | a deploy's buffer writes per second |
| `REACT_APP_SENTRY_DSN` | Sentry's DSN, which is public by design; never an auth token |
| `REACT_APP_SENTRY_TRACES_SAMPLE_RATE` | optional: the share of page loads and navigations Sentry traces, `0` to `1`; unset or empty, all of them, and `0` turns tracing off; anything other than a decimal from 0 to 1 fails the build |
| `REACT_APP_GA_MEASUREMENT_ID` | the GA4 id |
| `REACT_APP_LOG_LEVEL` | the console log level |
| `REACT_APP_VERCEL_GIT_COMMIT_SHA`, `REACT_APP_VERCEL_ENV` | set by `scripts/vercel-build.sh`, which also unsets `REACT_APP_VERCEL_OBSERVABILITY_CLIENT_CONFIG`, added by Vercel for `@vercel/analytics` and `@vercel/speed-insights`, which the client does not install; never set them in the project |

Every other variable stays on the server, read by `api/*.mjs` through `src/shared/config/server-env.mjs` and the build scripts; mark each credential among them **Sensitive** in Vercel.

Two checks in `scripts/public-env.mjs` cover both sides:

- **Before webpack runs**, in every production `craco build` (`build-fast` included), `craco.config.js` fails the build on a `REACT_APP_*` the client does not read, whatever its letter case (CRA matches the prefix that way), and on a public value that:
  - is outside its variable's shape in `VALUE_SHAPES`: a log level, a GA4 id, a number, a trace sample rate that is a decimal from 0 to 1 (`SAMPLE_RATE` in `src/shared/lib/sample-rate.mjs`, which the browser's parser reads by too), a sha, a Sentry DSN that is an `https` URL with a public key and no legacy secret key. A name the client reads without an entry there fails too, so a new public variable states what it may hold.
  - is a URL with a user or password before the host, or with a query term, path segment or fragment that `src/shared/lib/url-secret.mjs` reads as a key, the same code the custom RPC list masks by. The query is judged as written, not decoded. Host labels are left out: a keyless provider hostname can hold a long label with a digit.
  - starts like a token (`sk-`, `sntrys_`, `ghp_`, `postgres://`, …), or equals a secret variable's value.
- **After `craco build`**, in `build:bundle`, which every deployment runs, before the source maps go to Sentry: `node scripts/public-env.mjs check-build build` fails when any file in `build/` holds the value of a secret variable, as written or escaped inside a double- or single-quoted string literal. A secret variable is one whose name `isSecretName` matches, in any letter case (it contains `SECRET`, `TOKEN`, `PASSWORD`, `PASSWD`, `CREDENTIAL`, `PRIVATE` or `BYPASS`, is `KEY` or ends in `_KEY`, or starts with `DATABASE_URL`), or one whose value is a URL with a password, such as `POSTGRES_URL`. It reads the process environment and the `.env` files CRA reads, parsed both by `util.parseEnv` and by CRA's dotenv with dotenv-expand. A local `vercel build` sees a Sensitive variable as empty and cannot look for its value; only the build on Vercel can.

Both name variables, never their values. An RPC key the provider restricts to the production origin may be published: list its variable in `PUBLIC_ENV_RESTRICTED_KEYS` (comma-separated; a build-time variable, not `REACT_APP_*`) to skip the key checks of that URL. Credentials before the host still fail, and `check-build` still fails when a secret variable holds the same key. Do that only once the restriction is confirmed in the provider's dashboard; a key that was ever deployed unrestricted is published, so rotate it.

## Tokens

`Makefile.vercel` passes `--token` only when `VERCEL_TOKEN` is set. Unset, the
CLI uses the session from `vercel login`, so local deploys need no token at all.

The targets that link first (`vercel-link-preview`, `vercel-link-production`,
and the preview and full production deploys) run `vercel whoami` with the same
credentials, and stop with the fix when they are rejected. Run
`make -f client-v2/Makefile.vercel vercel-auth` to run only that check; it needs
no link, so it works before `vercel-link`.
`vercel-link` prints the same fix when `vercel link` fails.

**A project-scoped token cannot drive the CLI.** Choosing a single project in
Account Settings → Tokens creates one, and it denies every user-level request.
The CLI calls `/v2/user` and `/v3/user/tokens/current` on startup and enumerates
`/v9/projects?limit=100`, so it fails with a message that blames the wrong thing:

```text
Error: Could not retrieve Project Settings. To link your Project, remove the `.vercel` directory and deploy again.
```

The `.vercel` directory is fine. The tell is that the same token works for a raw
`curl` of `/v9/projects/<id>`, which is project-level: when `curl` succeeds and
the CLI does not, suspect the scope, not the link.

Selecting **All Projects** creates a team-scoped token, which does work, at the
cost of org-wide CLI access. Vercel has had project-scoped CLI support open since
July 2025; the documented `--project` flag still answers `projectId is not
supported (400)`.

In CI, only `preview.yml` needs a Vercel token: it deploys with the
`VERCEL_TOKEN` secret. Vercel's Git integration builds on Vercel's own
infrastructure, authenticated through the GitHub app connection.

## Assistant default backend

`api/agent.mjs` is the assistant's **Default** backend: the panel posts a
chat-completions turn to it and the route forwards that upstream with a key the
browser never sees. The key enables the Default backend; without one the option reports itself
unconfigured and the panel falls back to bring-your-own-key. A Vercel build
without the key fails: `vercel.json`'s `buildCommand` (`scripts/vercel-build.sh`) runs
`scripts/check-agent-env.mjs` first, so set the key for Production and Preview
alike. Store it as a Secret. A production build also fails when the key is set
without sign-in's variables or without a parseable `AUTH_BASE_URL`. On Vercel's
build machine (`CI` set) an empty value counts as unset, as it does at runtime.
A local `vercel build` (the `Makefile.vercel` deploy targets) pulls a Secret as
an empty value; there the check accepts an empty value and warns, since the
deployment reads the real value at runtime:

| Variable | Meaning |
| --- | --- |
| `PG_AI_API_KEY` | Bearer token for the upstream. Required on Vercel |
| `PG_AI_BASE_URL` | Optional, defaults to `https://inference-api.nousresearch.com/v1`. OpenAI-compatible base URL, used as given: no trailing slash and no `/chat/completions`, which the server appends |
| `PG_AI_MODEL` | Optional, defaults to `z-ai/glm-5.3-flash:US`. Model id the upstream runs. The client never picks one. Ids: [Nous catalogue](https://inference-api.nousresearch.com/v1/models) |
| `PG_AI_REASONING_EFFORT` | Optional, defaults to `low`. Sent as `reasoning_effort`; accepted values are the model's `reasoning.supported_efforts` in the [Nous catalogue](https://inference-api.nousresearch.com/v1/models). The panel shows no reasoning, so a high effort looks like a stalled answer |

The defaults for model and effort are Nous-specific: pointing `PG_AI_BASE_URL`
elsewhere usually means setting both as well.

### Renaming from `AGENT_*`

`AGENT_*` (`AGENT_API_KEY`, `AGENT_MODEL` and so on, the same suffixes) is the
deprecated spelling of these variables. When a `PG_AI_*` variable is not set at
all, the server reads its `AGENT_*` twin and logs
`server-env: AGENT_<NAME> is deprecated; rename it PG_AI_<NAME>` once per name
per instance, on the first request that reads it; the build check accepts
`AGENT_API_KEY` the same way. A `PG_AI_*` set to an empty value does not fall
back, and an `AGENT_*` that differs from its set `PG_AI_*` twin is ignored, with
`server-env: AGENT_<NAME> is ignored` in the log.

To rename a project: add each `PG_AI_*` with the old value, for Production and
Preview, and redeploy. Every build logs
`check-agent-env: deprecated AGENT_* names still set: …`; delete the names it
lists, redeploy, and the line is gone. Until then, any step below that sets,
rotates or unsets a `PG_AI_*` variable applies to its `AGENT_*` twin too. The
fallback is removed once no deployment sets them.

Only a signed-in user spends the key. `POST /api/agent` refuses before it reads
the body or calls the upstream:

| Answer | When |
| --- | --- |
| `403` | The `Origin` header names another site (`isAllowedOrigin`, as the sync routes use) |
| `503` | Sign-in is not configured: `SIGN_IN_ENV` in `src/features/auth/config.mjs` names the variables, all listed under [Conversation and project sync](#conversation-and-project-sync) |
| `503` | The session lookup failed, a database or Better Auth outage; logged as `auth: session lookup failed` |
| `401` | No Better Auth session |

The `403` compares against `deploymentOrigins()`, as on the sync routes:
`AUTH_BASE_URL` where it is set, otherwise both of a preview's hostnames (see
[Sign-in on previews](#sign-in-on-previews)). A page opened on any other
hostname of the same deployment, such as a `www` domain or an alias assigned
by hand, gets `403` on turns and sync writes.

An upstream that refuses the default backend with `401` or `403` is answered
`502` and logged as `agent: upstream refused the default backend`, so the panel
never reads it as its own sign-in or origin refusal. The log's `cause`, and the
answer's message, say what to fix. `key` is a `401`: a missing, invalid or
revoked key. The Gateway answers `403` for three other causes, each named from
its error body: `free-tier`, a model outside the free tier while the team has
no paid credits; `payment-method`, a team with no payment method on file; and
`allowlist`, a model or provider the team's allowlist blocks. Any other `403` is
`unknown`, and the log's `body` holds the upstream's reason. Other upstream
errors, `429` included, keep their status.

`GET /api/agent` reports `configured: false` while sign-in is not configured, so
the panel never offers a backend that would refuse every turn. Sign-in limits who
spends the key; [Default backend spend](#default-backend-spend) limits how much,
and the request rate per client is capped by the [firewall](firewall.md) rules.

### Default backend spend

The upstream is Nous Research, the `PG_AI_BASE_URL` default, paid from the
client's prepaid Nous credits (HOO-1751, OpenSpec change
`default-backend-cost-gate`). Vercel AI Gateway is the documented fallback,
for when those credits are used up ([Fallback: Vercel AI
Gateway](#fallback-vercel-ai-gateway)). Three limits stack:

- **The keys' spend limits, the ceiling.** Each tier spends through its own
  Nous key, each with a daily and a monthly spend limit set in the Nous
  dashboard, outside our code, so they hold even when the ledger below is
  wrong. Past its limit a key is refused with `402`
  `key_spend_limit_reached`. The daily limit is a rolling window that starts
  with the key's first request, not a fixed hour. The prepaid balance, with
  no auto top-up, bounds everything beyond the keys.
- **A per-user daily cap, by tier.** A signed-in user is `newcomer` while their
  GitHub account is younger than `PG_AI_NEWCOMER_AGE_DAYS`, or its creation
  date is not stored yet, and `established` after. `/api/agent` keeps a ledger
  in Postgres (`agent_spend`): a turn reserves its worst-case cost before the
  upstream call and settles to what it cost once the response has ended.
  The date is stored at sign-in, or looked up from GitHub after the user's
  first turn when sign-in did not store it. The cap resets at 00:00 UTC.
- **Bounds on one request.** A body over `PG_AI_MAX_BODY_BYTES` is refused, and
  every upstream request carries `max_completion_tokens`, so a turn's worst case is known
  before the call.

The model id `z-ai/glm-5.3-flash:US` is Nous's Fireworks-hosted US SKU, so
turns stay in the US with no routing field.

**Nous setup, once, by a person** (no agent handles the keys):

1. Create two keys in the Nous dashboard, `established` and `newcomer`, each
   with a daily and a monthly spend limit: `newcomer` $10 a day and $250 a
   month, `established` $50 a day and $1,250 a month. The $1,500 monthly
   total needs sign-off before it is set.
2. Name the person who tops up the prepaid balance. There is no auto top-up:
   an empty balance refuses every turn with `pool-exhausted` until credits are
   added, and `/api/agent` reports it to Sentry as the `api:agent` error
   `upstream credit balance is empty`. Nous has no API for the balance or a
   key's limit; read both in the dashboard.
3. Set the variables below in Vercel, for Production and Preview.
   `PG_AI_BASE_URL` and `PG_AI_MODEL` stay unset, on the Nous defaults.

| Variable | Value on Nous |
| --- | --- |
| `PG_AI_API_KEY` | The `established` key. Secret |
| `PG_AI_NEWCOMER_API_KEY` | The `newcomer` key. Secret. Optional: without it newcomers spend through `PG_AI_API_KEY`, still held to the newcomer cap, and the pools are shared |

The limits are optional and default to the starting values in the change's
`design.md`; each is read by `agentEnv` (`src/shared/config/server-env.mjs`):

| Variable | Default | Meaning |
| --- | --- | --- |
| `PG_AI_PROVIDERS` | `baseten,fireworks` when `PG_AI_BASE_URL` is the Gateway, none otherwise | Gateway provider slugs a turn may be served by: the US-region endpoints for the model with zero data retention and no training. Any other upstream refuses the field (Nous: `400 unknown_parameter`), so it gets none by default. Set but empty, it sends no restriction even to the Gateway. Check `/v1/models/<model>/endpoints` before changing it |
| `PG_AI_PRICE_INPUT` / `PG_AI_PRICE_OUTPUT` | `0.2475` / `0.825` | USD per million tokens, Nous's price for the default model. These prices size the reservation and set the floor of the charge: a turn is charged the larger of the `usage.cost` the upstream reports and its tokens at these prices. Above the Gateway's list price ($0.15 / $0.50), so on the fallback they overcharge, never under, even where the Gateway reports `cost: 0` |
| `PG_AI_MAX_BODY_BYTES` | `524288` | A larger body is refused with `413` |
| `PG_AI_MAX_OUTPUT_TOKENS` | `8192` | Sent as `max_completion_tokens` |
| `PG_AI_NEWCOMER_AGE_DAYS` | `30` | Younger GitHub accounts are `newcomer` |
| `PG_AI_NEWCOMER_DAILY_CAP` | `0.10` | USD per user per UTC day |
| `PG_AI_ESTABLISHED_DAILY_CAP` | `0.50` | USD per user per UTC day |

A malformed number falls back to its default and logs `server-env: ...`.

**Order.** The change adds a migration (`agent_spend` and
`"user"."githubCreatedAt"`): run `migrate-production-db` first, then merge to
`master` ([Conversation and project sync](#conversation-and-project-sync)).
The keys and the merge can come in either order: without
`PG_AI_NEWCOMER_API_KEY`, newcomers spend through `PG_AI_API_KEY`, and the
ledger and caps apply already.

#### Fallback: Vercel AI Gateway

The Gateway is a change of variables, with no code. Its budgets play the part
of the Nous key limits: a daily budget per key under a team monthly budget,
refusing with `402` `quota_for_entity_exceeded`, and an empty balance with
`402` `insufficient_funds`; `/api/agent` treats both as it treats the Nous
codes. A budget is soft: the request that crosses it completes, at most one
worst-case turn. Every request to the Gateway is restricted to
`PG_AI_PROVIDERS`.

**Gateway setup, once, by a person** (no agent handles the keys):

1. Buy Gateway credits. That moves the team to the paid tier. Turn on auto
   top-up: the monthly budget refuses requests before the balance can grow the
   bill past it, and an empty balance would switch the default backend off.
2. Register **no** provider credential in the Gateway (Gateway BYOK). BYOK
   spend counts toward no budget, so the budgets would stop nothing.
3. Create two API keys, each with a daily budget: `newcomer` at $10 and
   `established` at $50. A key always belongs to the member who created it,
   and Vercel deactivates it when that member leaves the team, which would
   switch the default backend off: have a long-standing team Owner create
   both. Set each key's **Spend attribution** to **Team** (Edit key in the
   key's menu); new keys default to **User**, which also counts their spend
   against the creator's own user budget. Only a team Owner or an AI Gateway
   Budget Manager sees the setting.
4. Set the team's monthly budget at $1,500 (both keys at their daily budget for
   25 days). It needs sign-off before it is set.
5. Set the variables below in Vercel, for Production and Preview.

| Variable | Value on the Gateway |
| --- | --- |
| `PG_AI_BASE_URL` | `https://ai-gateway.vercel.sh/v1` |
| `PG_AI_MODEL` | `zai/glm-5.3-flash` |
| `PG_AI_API_KEY` | The `established` key. Secret |
| `PG_AI_NEWCOMER_API_KEY` | The `newcomer` key. Secret. Optional: without it newcomers spend through `PG_AI_API_KEY`, still held to the newcomer cap, and the pools are shared |

**The switch** to the Gateway is a change of variables, not of code. In
Vercel, for Production (and Preview, to try it there first):

1. **Set** `PG_AI_BASE_URL` to `https://ai-gateway.vercel.sh/v1` and
   `PG_AI_MODEL` to `zai/glm-5.3-flash`. Setting the base URL is the switch:
   unset, it falls back to Nous. It is also what turns on the default
   `PG_AI_PROVIDERS` restriction, which only the Gateway accepts.
2. **Replace** `PG_AI_API_KEY` with the Gateway's `established` key, and set
   `PG_AI_NEWCOMER_API_KEY` to its `newcomer` key. A Nous key sent to the
   Gateway, or a Gateway key sent to Nous, is answered `502` (`agent: upstream
   refused the default backend`), so change the base URL and the key together.
3. Redeploy: a function reads its variables when the deployment is built.

A day after production traffic moves to the Gateway, revoke the Nous keys, so
nothing can spend outside the budgets.

**Back to Nous**, before the Nous keys are revoked (on a project that still
sets any `AGENT_*` twin, change or delete it alongside: an unset `PG_AI_*`
falls back to it): restore the Nous `PG_AI_API_KEY` and
`PG_AI_NEWCOMER_API_KEY` (a Gateway key sent to Nous gets `502`), and unset
`PG_AI_BASE_URL` and `PG_AI_MODEL`, then redeploy. Unset, `PG_AI_PROVIDERS`
follows the base URL and sends no restriction to Nous; if it was set by hand,
unset it too, since Nous refuses the restriction. The ledger works against any
upstream that reports usage on the stream. After the Nous keys are revoked,
going back needs new ones.

What `POST /api/agent` answers past sign-in:

| Answer | When |
| --- | --- |
| `413` | The body is larger than `PG_AI_MAX_BODY_BYTES`. No charge |
| `429`, `reason: "daily-cap"` | The turn's worst case would pass the user's cap today. Carries `tier` and `Retry-After` (seconds to 00:00 UTC). The upstream is not called |
| `503`, `reason: "pool-exhausted"` | The upstream answered `402`, whatever its code. Carries `tier`, and the upstream's `Retry-After` when it sent one (a key's daily window is the upstream's to know). No charge. Logged by cause: `key_spend_limit_reached` (Gateway: `quota_for_entity_exceeded`) as the `api:agent` warning `tier key limit reached`; `insufficient_credits_for_paid_model` (Gateway: `insufficient_funds`) reported to Sentry as `upstream credit balance is empty`, which needs a person to add credits; any other `402` reported as `upstream 402 with an unknown cause`, with its body |
| `503`, no `reason` | The ledger could not be read; reported to Sentry as an `api:agent` error with the database's message and `code`. The upstream is not called |

A turn is charged the larger of the `usage.cost` the upstream reported and
its tokens at the prices, or the one of the two its usage allows; a turn the caller abandoned, or one that
ended without usage, its whole reservation; a turn the upstream refused,
nothing. A function that dies between reserve and settle leaves the
reservation spent for the day and its `agent_turn` row `started`: the ledger
may overcharge, never undercharge. Failures after the answer are reported as
`api:agent` errors with the database's message (counting a capped turn, with
its `tier` and `day`) and, for the account age, as the `agent:account-age`
warning `account age not learned` or an error with the database's message;
a settle that fails is reported as an `api:agent` error with the database's
message, carrying the turn's `turnId`, `end`, `reserved` and `charge`. A
settle that finds no
`started` row for its turn is reported as the `api:agent` warning `settle
found no started turn`, with the `userId`: harmless when that user was deleted
mid-turn, a lost charge record otherwise.

**After a week**, read:

- `agent_refused` in analytics, by `reason` and `tier`: how often each tier
  reaches its cap (`daily-cap`) or its pool (`pool-exhausted`). Frequent
  `pool-exhausted` for `established` means the key's daily limit is too low
  for the users it serves; frequent `daily-cap` with little `pool-exhausted`
  means the per-user cap binds first.
- The Nous dashboard's spend per key and the balance: how close each key comes
  to its limits, and how long the balance lasts. `agent_turn.charged` holds
  each completed turn's charge, its reported cost unless the tokens at the
  prices came to more, which replaces the design's estimate of a typical
  step.
- `agent_spend` for the spread: `select day, count(*), sum(spent) / 1e6 as usd
  from agent_spend group by day order by day desc`.

- `agent_turn` for usage per account in any window (HOO-2396): one row per
  admitted turn, written when it is reserved, with its reserve `day`, its
  reserve time `at`, its settle time `settled_at`, tier, the `model` the route
  asked the upstream for (`PG_AI_MODEL` or its default), outcome, reported
  tokens and charge, for example `select
  user_id, model, date_trunc('hour', at) as hour, count(*),
  sum(prompt_tokens), sum(completion_tokens), sum(charged) / 1e6 as usd from
  agent_turn group by 1, 2, 3 order by 3 desc`. A turn that never
  settled, killed or with a failed settle, stays `started` until the
  `/api/stale-turns` cron ends it as `unfinished`, charged its reservation. `settled_at - at` is a
  turn's duration (rows from before the `model` column have `at` equal to
  `settled_at`). Grouped by `day`, on a day after the `model` migration has
  deployed, `charged` sums to `agent_spend.spent` plus `agent_spend.reserved`.
  Turns the cap refused are counted in `agent_spend.capped`, not logged. The
  migrations that add both run before the code that writes them merges: until
  then every reserve fails and the route answers 503. The code deployed
  before the `model` migration keeps settling after it, as rows with no
  `model`.

Adjust the caps and key limits together: the sum of per-user caps a pool
serves can exceed its key's limit, but the limit is what binds.

**Rotating the keys.** `PG_AI_API_KEY` and `PG_AI_NEWCOMER_API_KEY` live only
in Vercel's encrypted variables and are read only by server code, through
`agentEnv` in `src/shared/config/server-env.mjs`, on behalf of
`api/agent.mjs`. No `REACT_APP_*` variable carries them, and the route redacts
every run of eight or more of their characters from the error text it relays
or logs (the upstream's own successful stream is forwarded as it comes). To rotate one, or
after a suspected leak:

1. Create a new key at the upstream (the Nous dashboard, or the Gateway on the
   fallback) with the same spend limits as the old one.
2. Set it in Vercel for Production and Preview, replacing the old value.
3. Redeploy, and send one turn as a signed-in user: the upstream's dashboard
   shows its spend under the new key.
4. Revoke the old key. After a leak, do this first and accept the minutes of
   `502` until the redeploy is live.

## Sources catalogue

`api/mcp.mjs` serves the MCP upstreams the assistant panel lists, and
`api/skills.mjs` the skills. Which ones exist is one catalogue,
`SOURCES_CATALOGUE` in
[`src/shared/config/sources.mjs`](../src/shared/config/sources.mjs). Each entry
has a `kind` (`mcp` or `skill`), an `id` unique across the list, a `name`,
the fields of its kind as
[agent-sources-and-tools.md](agent-sources-and-tools.md) lists them, and
optionally `signedIn: true`, which offers it to signed-in callers only. A
`${NAME}` in any string is filled from the environment, `${NAME:-default}`
takes the default when the variable is unset or empty, and an entry naming an
unset variable without a default is left out, so a variable is the switch for
its entry. `${NAME:-}` in a header, a query value, or a bypass secret marks it
as optional: resolved empty, it is not sent. The browser never carries the
list: it asks `GET /api/mcp` and `GET /api/skills` when the panel opens.

An MCP entry's credentials (`authToken`, `headers`, `queryParams`, and
`protection`) go upstream only for a caller signed in on this site. Any other
caller reaches the same upstream without them, so `/api/mcp` cannot be used
from outside to spend the deployment's keys.

`SOURCES` replaces the catalogue whole; there is no merge. To change one
entry, start from the shipped catalogue as JSON, run from `client-v2/`:

```sh
node -e 'import("./src/shared/config/sources.mjs").then((m) => console.log(JSON.stringify(m.SOURCES_CATALOGUE)))'
```

Edit the output and set it as `SOURCES`. A value that is not a JSON array, an
entry with an unknown `kind`, or two entries with one `id` make both routes
answer 500 with a message naming `SOURCES` or the entry, and fail a Vercel
build (`scripts/check-agent-env.mjs`).

| Variable | Meaning |
| --- | --- |
| `SOURCES` | Optional. A JSON array in the catalogue's format that replaces the catalogue entirely; its placeholders are filled the same way |
| `MCP_EXPLORER_BYPASS` | Optional. Vercel's Protection Bypass for Automation secret, for an Explorer deployment behind bot protection. Explorer is listed whether it is set or not. Store it as a Secret |
| `MCP_EXPLORER_URL` | Optional, defaults to `https://explorer.solana.com/mcp` |
| `MCP_EXPLORER_TOKEN` | Optional. A bearer token, for an Explorer deployment that gates on `MCP_ACCESS_KEYS`. Store it as a Secret |
| `MCP_TIMEOUT_MS` | Optional, defaults to `20000`. How long `/api/mcp` waits for an upstream call before answering with a JSON-RPC error (`-32603`). A whole number from 1 to 2147483647; an invalid value falls back to the default with a warning |
| `MCP_MAX_REQUEST_BYTES` | Optional, defaults to `262144`. A larger request body to `/api/mcp` is refused with 413. Same validation |
| `MCP_MAX_RESPONSE_BYTES` | Optional, defaults to `2097152`. A larger upstream response is refused and answered with a JSON-RPC error (`-32603`). Same validation |

## Conversation and project sync

Off unless configured, and off again the moment `SYNC_ENABLED` is not exactly
`true`. The client asks `/api/sync` first and stays purely local when the
answer is no, so a deployment without a database behaves exactly as it did
before this existed.

| Variable | Meaning |
| --- | --- |
| `DATABASE_URL` | Postgres connection string. **Must be a pooled endpoint.** A serverless function opens a connection per invocation and will exhaust `max_connections` against a direct one. TLS is required and the certificate verified unless the URL sets `sslmode` — so a provider needing a looser mode has to say so in the URL, where it is visible in review |
| `SYNC_ENABLED` | Kill switch. Only the exact string `true` enables sync; unset or anything else keeps the app local-only |
| `AUTH_SECRET` | Better Auth signing secret, and the key the stored GitHub tokens are encrypted with ([GitHub tokens at rest](#github-tokens-at-rest)). Generate one per environment; rotating it signs everyone out and makes the stored GitHub tokens unreadable until each user's next sign-in |
| `AUTH_BASE_URL` | The deployment's own origin, e.g. `https://example.vercel.app`. Better Auth builds the OAuth callback from it, so a wrong value breaks sign-in with no error at the browser |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | The OAuth app. Its callback URL must match `AUTH_BASE_URL`; previews carry the staging sign-in host's pair, never production's |
| `AUTH_OAUTH_PROXY_URL` | Previews only: the origin of the staging sign-in host, whose callback is on its GitHub app |
| `AUTH_OAUTH_PROXY_HOST` | Exactly `true` on the staging sign-in host only; unset on production and on previews ([Sign-in on previews](#sign-in-on-previews)) |
| `AUTH_OAUTH_PROXY_PREVIEW_HOSTS` | On the staging sign-in host only: the preview hostnames it may send a sign-in back to ([Which previews the host trusts](#which-previews-the-host-trusts)) |
| `AUTH_OAUTH_PROXY_SECRET` | The OAuth proxy's encryption key. The same value on the host and every preview, never `AUTH_SECRET`'s. Unset, the proxy is off |
| `CRON_SECRET` | Production only. Vercel Cron sends it as `Authorization: Bearer` to `/api/retention`, the daily job that deletes expired sessions and old `build_audit` rows and clears deleted projects' names, and to `/api/stale-turns`, which every 6 hours ends assistant turns that never settled. `refuseCronFor` (`src/features/api/server/cron.mjs`) checks it for both. Unset, both routes answer `503` and neither job runs. Vercel runs crons on production deployments only |

### GitHub tokens at rest

The `account` table holds each user's GitHub access token encrypted with
`AUTH_SECRET` (`encryptOAuthTokens`, `ACCOUNT_OPTIONS` in
`src/features/auth/model/auth.mjs`), so a row read through a leak, a backup or
an operator holds no usable token. Routes read the token only through
`readGithubTokenWith(getAuth)` (`src/features/auth/server.mjs`), which Better
Auth decrypts, never with SQL; only the one-off backfill below reads the
column, to encrypt it. A token that no longer decrypts, after `AUTH_SECRET`
changed, reads as no grant: Share as gist asks the user to sign in again,
which stores a fresh token, and the route reports the failure to Sentry.

Every sign-in rewrites the row's token. Rows written before encryption and not
signed in to since stay plaintext until they are encrypted once, after the
deploy that turned encryption on, never before it (an older deployment would
send the ciphertext to GitHub):

```sh
make -f client-v2/Makefile.vercel encrypt-production-github-tokens
```

It pulls Production's environment as
[`migrate-production-db`](#migrations) does and takes `AUTH_SECRET` and the
connection from it. It counts the plaintext rows and, when there are any,
checks the secret against a token a sign-in already encrypted, then asks for a
typed `yes` in a terminal. It is safe to run again. If `AUTH_SECRET` is a
Sensitive variable, the pull leaves it empty and the target stops; run the
script by hand from `client-v2/`, with `BETTER_AUTH_SECRETS` unset and the
secret in `AUTH_SECRET`:

```sh
# DB_PROVIDER url: the unpooled connection
DATABASE_URL=<unpooled url> AUTH_SECRET=<secret> \
  node scripts/db/encrypt-github-tokens.mjs --apply
# DB_PROVIDER cloud-sql: the connection migrate-production-db opens
CLOUD_SQL_INSTANCE=<instance> CLOUD_SQL_DATABASE=<database> CLOUD_SQL_USER=<user> CLOUD_SQL_LOGIN_USER= \
  AUTH_SECRET=<secret> scripts/db/cloud-sql/migration-url production -- \
  node scripts/db/encrypt-github-tokens.mjs --apply
```

Rolling production back past this change breaks Share as gist, and the
account-age lookup, for every user whose token is encrypted, until they sign in
again: an older deployment sends the ciphertext to GitHub as the token.

A synced project's program keypair is stored unencrypted, on purpose: it keeps
the program id the same on every device, and it can claim the address only
until the program's first deploy. The Program id panel says so.

### Sentry on the API functions

The functions report to the same Sentry project as the browser, through
`withObservability` (`src/features/api/server/with-observability.mjs`). They
share the browser's `REACT_APP_SENTRY_DSN` and `SENTRY_PREVIEW_ENABLED`;
`SENTRY_TRACES_SAMPLE_RATE` alone sets their rate: the browser's rate is
`REACT_APP_SENTRY_TRACES_SAMPLE_RATE`, and the browser sends no `sentry-trace`
or `baggage` header that would carry its sampling decision to a function. All
are described in
`.env.example`. A function loads `@sentry/node` and sends to Sentry only with a
DSN and a Production deployment, or a Preview one with
`SENTRY_PREVIEW_ENABLED=true`; otherwise it does neither.

An error that escapes a handler is captured and rethrown, so the 500 is
unchanged. A handler that answers a failure itself (a driver failure, a broken
catalogue) reports it through the server logger, `log.error(e, { report: true })`
(`src/shared/lib/logger/server.mjs`), whose Sentry provider `withObservability`
installs once the SDK loads; a failure logged without `report: true` reaches
only the function log. Each function flushes before it returns.

An error event carries the stack, release, environment and the request's
method. The route and the status are on the request's span, named
`<METHOD> /api/<route>`. Nothing else from the request travels: the SDK is
told to collect no bodies, cookies, headers, query strings, user or IP;
`scrubEvent` removes them again from error events, together with the
breadcrumbs (the server logger prints upstream bodies and every driver field
to the console), and `scrubSpan` drops the query string from span URLs. Every
error event, the logger's included, passes `scrubEvent`. A `pg` error is sent
as its code and constraint, never its message, which echoes request values;
the routes add its table, column and statement text, never its `detail`. Any
other error is sent with its message as it is, a connection failure's host
included. A `context` passed with `report: true` reaches Sentry as the event's
`extra`, as it is, so a call site keeps values out of it. AI keys never reach
an event because they are only ever sent outbound, from the function's
environment.

**A project write is at most 1 MiB of request body**
(`MAX_PROJECT_BODY_BYTES` in `src/features/persistence/model/project-write.mjs`).
It is twice the 512 KiB project limit (`PROJECT_LIMITS` in
`src/entities/project`), and below Vercel's own cap: Vercel refuses a Function
request body over 4.5 MB with its own `413`
([Functions limits](https://vercel.com/docs/functions/limitations)) on every
plan, before the handler runs. The project limits refuse a project first and
the banner names the limit; a body over the cap with every limit met (content
JSON escapes heavily) is refused by the browser before sending and by
`PUT /api/projects` again, both as `too-large`, with the banner's "This
project is over 1 MiB. Remove or shrink its largest files, then try again."
The user never sees the platform's error.

### Migrations

**Migrations are never applied by a function.** A preview from `preview.yml` or
the Makefile gets its own Neon branch, so its schema is its own problem. A
Git-triggered preview runs on the Preview-scoped `DATABASE_URL`, which nothing
here migrates. A labelled PR's preview is migrated by
`preview.yml` on every deploy (see
[Previews from a PR label](neon.md#previews-from-a-pr-label)); a preview
deployed by hand is migrated by hand:

```sh
make -f client-v2/Makefile.vercel migrate-preview-db
```

What that target does to the preview's Neon branch, and why it asks for no
confirmation, is in [Neon preview databases](neon.md#a-branch-per-git-branch).

The shared database behind the project-level `DATABASE_URL` still needs its own
schema, and that one serves production:

```sh
make -f client-v2/Makefile.vercel migrate-production-db
```

It pulls the **Production** environment's `DATABASE_URL_UNPOOLED` into
`.vercel/.env.production.local` and migrates that — never the preview pull,
which is resolved for the checked-out git branch and so can name a preview
branch's database instead (it did: run from `master-2.0` it checked
`preview/master-2.0` and reported nothing pending while `main` had no schema).
It refuses to run unless the linked project is the one
`VERCEL_DEPLOY_PROJECT_ID` names ([One-time setup](#one-time-setup)).
The team keeps that variable on its staging project, so the production
database the Git integration deploys against is migrated only with that
project's ID set for the run, and the checkout linked to it. Linking also needs
the team that owns that project, which is not the staging team:

```sh
VERCEL_DEPLOY_TEAM=<production team> VERCEL_DEPLOY_PROJECT_ID=prj_… make vercel-link
VERCEL_DEPLOY_PROJECT_ID=prj_… make migrate-production-db
make vercel-link
```

Skip the first `vercel-link` when `.vercel/project.json` already links that
project. Only linking reads the team, so the migration takes the project ID
alone. The last one links the staging project back, since the targets in
[One-time setup](#one-time-setup) step 5 refuse a link to another project.
`deploy-client-to-vercel-production`, `deploy-client-to-vercel-prod-fast`,
and `vercel-link-production` take the production project's ID the same way.

`migrate-production-db` prints the target host first, then the pending migrations, then requires a
typed `yes`. It skips the prompt entirely when nothing is pending, so the warning
never becomes something to click through.

**Nothing migrates production automatically.** The only real databases CI
migrates are labelled PRs' preview branches. Its `yarn db-migrate` in
`client-v2.yml` runs against a throwaway service container, which proves the
history replays from scratch but touches nothing real. The Git integration deploys `master` to production with no
hook before or after it. Production is therefore migrated by a person running
`migrate-production-db` from a laptop, and the ordering is theirs to get right:
migrate first, then merge to `master`. A deployment that ships ahead of its migration runs
against a schema missing the columns it expects.

A preview deployment pointed at a database that has not been migrated will
answer `db: "unreachable"` from `/api/sync` and stay local, which is the
intended failure rather than a broken app. Note the limit of that: it covers a
database that cannot be reached, not one whose schema is merely out of date.

### Sign-in on previews

A preview's origin changes on every deployment and a GitHub OAuth app takes one
callback, so previews sign in through one app with Better Auth's OAuth proxy
(`oauthProxyPlugins` in `src/features/auth/model/auth.mjs`). The app belongs to
the **staging sign-in host**: a Vercel project of its own, deployed from
`master` like production, with its own GitHub OAuth app, `AUTH_SECRET`, proxy
secret and database. Production is never the host. A preview sends GitHub to
the host's callback; the host trades the code for the profile and redirects
back to the preview with it encrypted; the preview creates the user and the
session in the database it runs with.

Every preview holds the host's `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` and
proxy secret, so whoever can get a branch built as a preview can read them.
With a staging host, what they read belongs to staging: no preview holds a
value production uses (HOO-2816).

Set once:

- **The staging host's Production environment:** `AUTH_BASE_URL` (its own
  origin), `AUTH_SECRET`, the staging OAuth app's `GITHUB_CLIENT_ID` and
  `GITHUB_CLIENT_SECRET`, `AUTH_OAUTH_PROXY_SECRET`,
  `AUTH_OAUTH_PROXY_HOST=true`, `AUTH_OAUTH_PROXY_PREVIEW_HOSTS`
  ([below](#which-previews-the-host-trusts)), `SYNC_ENABLED=true` and a Neon
  database of
  its own, never production's. Not Cloud SQL: the host is a Production
  build, and the `cloud-sql` provider lets Production open only instance
  `solpg`, database `solpg`, so a host on `solpg-preview` answers sign-in
  with 503. The staging OAuth app's callback is
  `<staging origin>/api/auth/callback/github`. The host is a Production
  build, so every production build check applies to it too: it also needs
  `REACT_APP_SERVER_URL` (public, production's value is fine),
  `PG_AI_API_KEY` (`scripts/check-agent-env.mjs`; a key of its own with a low
  limit, never production's) and `SENTRY_AUTH_TOKEN`
  (`scripts/upload-sourcemaps.mjs`; a token of its own). It is not the
  public site, so it also sets `DISALLOW_ROBOTS=true` ([Crawlers](#crawlers);
  the build fails without it)
  and `SITE_URL=<staging origin>`, or its share card names
  playground.solana.com. The install step needs a `CACHE_SEAL_KEY` of the
  host's own ([Sealed production cache](#sealed-production-cache)). Apply the
  migrations to its database before the first sign-in.
- **The Preview environment of the project previews build on:**
  `AUTH_OAUTH_PROXY_URL=<staging origin>`, the same `AUTH_OAUTH_PROXY_SECRET`,
  and the staging app's `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET`.
- **Production:** no `AUTH_OAUTH_PROXY_*` variable at all.

Production shares no secret with the staging host and its previews, which hold
the proxy secret and the staging OAuth app's pair in common: each
`AUTH_SECRET` and the proxy secret are generated with
`openssl rand -base64 32`, and the staging OAuth app has a client secret of
its own. The proxy secret never equals any `AUTH_SECRET`, since one key would
then decrypt what was sealed for the other's purpose.

`scripts/check-auth-env.mjs`, run by every Vercel build, fails a build that
breaks these rules: production holding an `AUTH_OAUTH_PROXY_*` variable
without the host flag, any deployment but a preview holding
`AUTH_OAUTH_PROXY_URL`, a preview holding the host flag, a host without
`DISALLOW_ROBOTS=true` or a valid `AUTH_OAUTH_PROXY_PREVIEW_HOSTS`, and an
`AUTH_SECRET` equal to the proxy secret. It also fails a role half set up:
a host flag that is not exactly `true`, a host without the secret or
`AUTH_BASE_URL`, and a preview with only one of the secret
and the URL. It names the
variables, never their values.

`DISALLOW_ROBOTS` is what keeps production from becoming the host. The public
site must never set it, so the host flag on production, with or without the
rest of the `AUTH_OAUTH_PROXY_*` variables, fails the build. A production that
sets `DISALLOW_ROBOTS=true` as well passes, and drops out of search too.

The roles in the code match. Only a deployment with `VERCEL_ENV=preview` and a
proxy URL naming another origin completes a proxied sign-in. Only a
deployment outside a preview with `AUTH_OAUTH_PROXY_HOST=true` is the host,
and it drops the proxy's completion endpoints: on the host they would turn a
forged payload into a session. Every other deployment outside a preview,
production among them, installs no proxy even if it is handed the secret. The host must run this
code before any preview can sign in.

To check that a preview holds nothing production uses, compare the two
environments with `scripts/env-overlap.mjs`. It names every value the two
files share, under the same name or another, and never prints one; public
`REACT_APP_*` names, `VERCEL_*` names without `TOKEN`, `SECRET` or `KEY`, flags and empty values are skipped, and
`--allow` skips public settings both sides share on purpose:

```sh
cd client-v2
umask 077   # the files hold production's secrets
npx vercel@62.7.0 env pull /tmp/preview.env --environment=preview   # linked to the preview project
doppler secrets download --no-file --format env \
  --project <DOPPLER_PROJECT> --config <DOPPLER_CONFIG> > /tmp/production.env
node scripts/env-overlap.mjs --allow PG_BUILD_SERVER_URL \
  /tmp/preview.env /tmp/production.env
rm /tmp/preview.env /tmp/production.env
```

It exits `0` with `0 shared value(s)` when the preview is clean, `1` naming
each shared value's two variables, `2` when a file cannot be read or holds no
entry, and `3` when nothing is shared but some values were empty and so not
compared. `vercel env
pull` delivers a Sensitive variable as an empty value, which cannot be
compared; a line per file names those, and a Sensitive preview variable is
checked by its source instead.

The proxy secret reaches only previews and the staging host. Three rules keep
it away from real accounts:

- **No preview reaches production's data.** A preview from `preview.yml` or the
  Makefile runs on a database of its own
  ([Preview databases](preview-databases.md)). A Git-triggered preview
  runs on the Preview-scoped database, never production's.
- **The staging host's database is not production's either.** Its users are
  the people who signed in to the staging app. A session forged with the
  proxy secret opens on previews only: the host drops the completion
  endpoints, and production installs no proxy.
- **The host redirects a sign-in only to previews it lists.** What it sends back holds
  the user's GitHub token, sealed with the proxy secret, and the address comes
  from a `state` sealed with the same secret. Better Auth does not check that
  address, so `holdRedirects` in `auth.mjs` does.

What is left: whoever holds the proxy secret and controls a hostname the list
matches can read the GitHub token (`read:user user:email`) of anyone they get
to sign in. That is anyone who can get a preview built, and, where the list
holds a `vercel.app` pattern, somebody who registers a name to fit it
([Which previews the host trusts](#which-previews-the-host-trusts)). So grant
preview builds only to people trusted with that, and rotate the proxy secret
when one of them leaves.

A user signed in on a preview has no `login`: the proxy forwards only Better
Auth's own user fields, so `mapProfileToUser` does not reach it. The header
chip shows the GitHub name instead, and the account menu has no `@login` line
and no GitHub profile link.

#### Which previews the host trusts

`AUTH_OAUTH_PROXY_PREVIEW_HOSTS` on the staging host lists the hostnames it
may send a sign-in back to, separated by commas. Every other one gets
`403 UNTRUSTED_PREVIEW`. An entry takes one of three forms
(`src/features/auth/lib/preview-hosts.mjs`):

| Entry | Matches |
| --- | --- |
| `<project>-*-<team>.vercel.app` | The project's per-deployment URLs: `*` is the nine characters of a deployment hash and nothing else |
| `<project>-git-<branch>-<team>.vercel.app` | That one hostname. List a long-lived branch's alias this way |
| `*.<preview domain>` | Any hostname directly under a domain you own, set up as the project's [custom domain suffix](https://vercel.com/docs/deployments/custom-domain-suffix) |

`*.vercel.app`, `*-<team>.vercel.app` and `<project>-git-*-<team>.vercel.app`
are refused, since `*` never stands for a branch: a team named `x-<team>` gets
`<project>-git-<branch>-x-<team>.vercel.app` for a branch of its own.

`vercel.app` names are given out first come, first served, and Vercel does not
say that it holds back names shaped like another team's deployment URLs. The
first form therefore rules out generated URLs of other teams, not a name
somebody registers on purpose. A preview domain of your own, or full hostnames
only, closes that. Nobody has run this with a custom suffix yet: check first
that `VERCEL_URL` carries it, since a preview starts sign-in only on the
hostnames Vercel puts in `VERCEL_URL` and `VERCEL_BRANCH_URL`.

#### Which preview URLs sign in

A preview answers on two hostnames Vercel generates. Both start a sign-in, and
it completes on those the host lists: per-deployment URLs by the project's
pattern, a branch alias only in full. On any other, GitHub's answer ends in `403 UNTRUSTED_PREVIEW`; on an alias, open the per-deployment URL instead.

| Hostname | Variable | Example |
| --- | --- | --- |
| Per-deployment: one commit, never moves | `VERCEL_URL` | `solana-playground-<hash>-<team>.vercel.app` |
| Branch alias: follows the branch's latest deployment | `VERCEL_BRANCH_URL` | `solana-playground-git-new-face-<team>.vercel.app` |

With no `AUTH_BASE_URL`, `resolveBaseURL()` hands Better Auth a dynamic base
URL: `{ allowedHosts: [VERCEL_BRANCH_URL, VERCEL_URL], protocol: "https",
fallback: "https://" + VERCEL_URL }`. Each request resolves
to the host it arrived on, so sign-in starts there, GitHub's answer comes back
there through the host, and the session cookie is set there. The two
hostnames hold separate sessions: signing in on one does not sign in on the
other. `isAllowedOrigin` (`/api/agent`, `/api/mcp`, the sync routes) accepts
either origin.

Any other hostname of the deployment (an alias assigned by hand, a custom
domain, a CLI deployment's author URL) does not sign in. Its requests fall back
to `VERCEL_URL`. Better Auth checks the `Origin` of a sign-in that carries a
cookie, which a protected preview always does (`_vercel_jwt`). So a sign-in
from that host, or from a page on any other site, gets `403 INVALID_ORIGIN`,
its session reads as signed out, and `isAllowedOrigin` answers its writes with
`403`. Without the fallback, Better Auth would throw on every request there: a
`500` from `/api/auth`, and "try again" from the routes that read the session.
Production is unaffected: `AUTH_BASE_URL` wins, and it is the one origin there.

A labelled PR from an integration branch has two deployments per push: the
Git integration's, on the Preview-scoped `DATABASE_URL`, and `preview.yml`'s,
on the PR's Neon branch. The branch alias follows whichever deployed last. A
ticket branch's PR has only `preview.yml`'s, since the Git integration skips it. To be sure of the
database behind it, use the per-commit URL `preview.yml` posts on the PR.

### Known gaps

- **No signed-in end-to-end coverage.** The e2e suite runs signed out, so the
  sync paths it exercises are the ones that decline to do anything. Two-browser
  behaviour has only been checked by hand.
- **`/api/agent` has no spend cap per user.** A signed-in user can spend the
  key without limit apart from the firewall's request rate. See
  [Assistant default backend](#assistant-default-backend).
- The deployed-preview reachability of `DATABASE_URL` has not been verified;
  everything so far has run against a local container.
- **A Git-triggered preview has no Neon branch of its own.** It runs with the
  project's Preview-scoped variables. Only `preview.yml` and the Makefile cut a
  Neon branch and pass it as `DATABASE_URL`
  ([Neon preview databases](neon.md)).
- **The Neon targets are untested against real Neon.** See
  [Neon preview databases](neon.md#known-gaps).

## Endpoint routing

- Every server route → the hardcoded Solana Foundation server URL in `client-v2/src/settings/server/server.ts` (also user-overridable via the `server.endpoint` setting), so forks can point at their own backend.
