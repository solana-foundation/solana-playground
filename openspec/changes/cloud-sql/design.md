# Design

## Context

See `proposal.md`, "Why". The code that reaches Postgres is one module,
`client-v2/src/features/persistence/model/db.mjs`: `getPool()` builds a
`pg.Pool` from `DATABASE_URL` once, synchronously, and `query`, `transaction`,
`conversations.mjs`, and `auth.mjs` (`betterAuth({ database: pool })`) read it.
`GET /api/sync` runs `select 1` on it and answers one of three shapes. The
preview tooling is `.github/scripts/neon.sh` (`ensure`, `uri`, `delete`,
`list`), `scripts/neon-preview-branch.sh`, and the `Makefile.vercel` targets: a
labelled PR gets the Neon branch `preview/pr-<number>`, a laptop deploy gets
`preview/<git-branch>`, both cut from `main` of the preview Neon project, which
is separate from production's Neon project. The workflows that reach
Google Cloud are `cicd.yml` and `server-release.yml`, which deploy and release the
server through a stored JSON key or, once set up, the `github-server` OIDC pool.

The project moves to `solana-foundation`'s Vercel project, which builds a
preview of every integration branch through the Git integration with the
Preview environment's variables (`isIntegrationBranch` in
`scripts/vercel-ignore-build.mjs` skips every ticket branch; `master`,
`master-production`, and `scope/` and `integration/` branches build). A Git-integration build has no step that runs before
it on a runner of ours, and that Vercel project has no preview Neon project.

Verified 2026-10-22: with no change to the instance,
`cloud-sql-proxy --gcloud-auth <project>:us-central1:solpg` reached
Postgres on `solpg` from a laptop, through the connector front end on port
3307, and `psql` was asked for a password. Instance `solpg`: Postgres 17,
Enterprise edition, `db-custom-4-16384`, regional, 100 GB, public IP, no
authorised network, `connectorEnforcement: NOT_REQUIRED`,
`sslMode: ALLOW_UNENCRYPTED_AND_ENCRYPTED`, IAM authentication off, one
database `postgres`, one built-in user `postgres`.

## Goals / Non-Goals

**Goals:**

- Nothing above `db.mjs` knows which provider is behind the pool.
- Production's connection path is proven before any user depends on it:
  production runs on its Vercel-generated domain, where the team exercises it,
  before the custom domain is attached.
- After the launch, every integration branch gets a working preview without
  anyone acting,
  and the production connection path runs on each one, under the Preview
  identity.
- A PR whose preview needs a schema of its own can get one by label.
- Each gate between a preview and the production database is enforced by a
  different party, so one mistake is not enough.

**Non-Goals:**

- A query layer. Both providers are Postgres; `pg` and every statement stay.
- Removing Neon: its scripts, the Neon path of the preview workflows, its
  docs, and its projects. A follow-up does that once the Cloud SQL path has
  run.
- Keeping unlabelled previews' rows apart from one another.
- Keeping the `solpg` and `solpg-preview` instances identical in size.
- Migrating production automatically, on push or on merge. A person starts
  and approves every production migration.

## Decisions

- **`getPool()` becomes async and delegates to a provider.** The Cloud SQL
  connector's `getOptions()` resolves an ephemeral client certificate and the
  instance's address, which takes a network round trip, so a pool cannot be
  built synchronously. `getPool()` memoises the promise, and drops it when it
  rejects, so one failed token exchange or certificate fetch is retried by the
  next request instead of failing every query for the life of a warm
  instance; `query`,
  `transaction`, and `conversations.mjs` await it; `getAuth()` awaits it and
  turns async, and `api/auth.mjs` and `readSession` await `getAuth()`. The
  alternative, a synchronous `pg.Pool` with a `stream` factory that connects
  lazily, would hide the connector's first failure inside a socket and leave
  `/api/sync` reporting a pool that never worked.
- **Selection by `DB_PROVIDER`, not by which variables are set.** Both
  providers could be inferred from `DATABASE_URL` or `CLOUD_SQL_INSTANCE`
  being present, but a deployment that inherits one variable from the project
  and gets another per deploy would then pick a provider nobody chose. An
  explicit value is reviewable, and an unknown value fails closed.
- **Providers live in `features/persistence/model/providers/<name>.mjs`.**
  Each exports `isConfigured(env)` and `createPool(env)`; `db.mjs` picks one by
  `DB_PROVIDER`. `server-env.mjs` grows `databaseEnv()` with `DB_PROVIDER`,
  the `CLOUD_SQL_*` variables, `VERCEL_ENV`, and the `GCP_*` federation
  variables, read at call time as every getter there is.
- **The `cloud-sql` provider's identity is Vercel's OIDC token.**
  `google-auth-library`'s `ExternalAccountClient` takes a
  `subject_token_supplier` whose `getSubjectToken` is `@vercel/oidc`'s
  `getVercelOidcToken`, exchanges it at Google's STS for the service account
  named by `GCP_SERVICE_ACCOUNT_EMAIL`, and the connector takes that client
  with `authType: "IAM"`. No key, no password. The alternative, Application
  Default Credentials from a key file, is what the team has ruled out.
- **The refusal gate reads `VERCEL_ENV`.** Vercel sets it, and the gate
  assumes a deployment's own variables cannot override it (see Open
  Questions). The gate compares `CLOUD_SQL_DATABASE` to the literal `solpg`
  and runs before the token exchange, so a refused preview spends nothing and
  leaves no trace on the instance.
- **One service account per Vercel environment, on separate instances.**
  `vercel-production` (subject `environment:production`) holds Cloud SQL
  Client and Instance User on `solpg`; `vercel-preview` (subject
  `environment:preview`) holds them on `solpg-preview` only. Separate
  instances rather than separate databases on `solpg`: a role on an instance
  grants a connection to the instance, and a preview migration or a runaway
  query on the production instance shares its CPU. A small zonal
  `solpg-preview` costs a fraction of `solpg`.
- **Every preview reads one shared database, `solpg_preview`.** The Preview
  environment on Vercel sets `DB_PROVIDER=cloud-sql` and
  `CLOUD_SQL_DATABASE=solpg_preview` on instance `solpg-preview`, so every
  Git-integration preview reaches it with no workflow involved. The
  alternative, a database per PR for every PR, needs something to create the
  database before the build: no runner step precedes a Git-integration build,
  and creating it from the build or the function would give the Preview
  identity `CREATEDB` and run the PR's code with it. Previews share rows, which
  is accepted; a PR that needs its own takes the label.
- **The shared database is migrated from `master`, never from a PR, by
  convention.** `preview-shared-db.yml` runs on push to `master` that touches
  `client-v2/db/migrations`, and on manual dispatch, as `github-ci`. It
  migrates `solpg_preview`. Nothing technical enforces this: a branch runs its
  own copy of the workflow on manual dispatch, and `github-ci` also runs
  `preview.yml` on `pull_request`. Review of changes to the workflows enforces
  it. A `push` run reads the workflow and the migrations
  from `master`, which a reviewer has seen; a `pull_request` run reads them
  from the PR's merge commit, so a PR that migrated the shared database would
  impose an unreviewed schema on every other preview.
- **A PR that changes migrations is told to take the label.** A job in
  `preview.yml`, on an unlabelled PR from an integration branch (the only PRs
  with an automatic preview), lists the PR's files through the GitHub
  API and, when any is under `client-v2/db/migrations`, writes the PR's
  preview comment: its automatic preview runs on `solpg_preview` without those
  migrations, and the `preview` label gives it a database that has them. The
  label's deploy then overwrites that comment. A PR from a fork gets a
  read-only token, so it gets a warning in the job summary instead.
- **`PREVIEW_DB_PROVIDER` decides where the label's database lives.** The
  repository variable is `cloud-sql` or unset. With `cloud-sql`, `preview.yml`
  and `preview-sweep.yml` call `scripts/db/cloud-sql/*`; unset, they keep the
  Neon path, which a follow-up removes. A variable rather than a second label:
  once foundation's Vercel has no Neon behind it, a Neon label could only
  fail, and switching one variable reverses the move while Neon still exists.
- **A labelled PR's database is a copy of the shared one, without sessions.**
  On its first deploy, `create-preview-db` creates an empty database owned by
  the preview user and restores `pg_dump` of `solpg_preview` into it, with
  `--exclude-table-data` for `session`. The copy carries `master`'s schema,
  `schema_migrations`, and the rows previews have written, so dbmate applies
  only the PR's migrations, and each meets existing data as it will in
  production: a `NOT NULL` column, a backfill, or a unique index fails here
  first. Sessions stay behind so that a sign-in made on another preview is not
  valid on this one. A dump rather than `CREATE DATABASE ... TEMPLATE`:
  Postgres refuses to clone a database while any session is connected to it,
  and every preview is connected to `solpg_preview`, while `pg_dump` reads one
  consistent snapshot with them connected. The rejected alternatives: a
  separate template, migrated from `master` with no rows, which tests a
  migration only against empty tables; and a template refreshed from
  `solpg_preview`, which is as stale as its last refresh and needs a swap that
  races the clones. The database's comment records the copy's state
  (`copying:<epoch>`, then `created-at:<epoch>`): a deploy cancelled
  mid-copy leaves the first, and the next run copies again instead of
  deploying on half the rows. Later pushes reuse the copy; a fresh one takes
  removing and adding the label. `pg_dump` must be at least the server's
  major version, so the runner installs that client.
- **Tables are owned by the application's user.** In Postgres the role that
  creates a table owns it; membership in another role does not change that.
  So every migration connection sets its session role to the user the
  application connects as (`options=-c role=<user>` in the URL dbmate reads),
  on `solpg-preview` and on `solpg`. The application then owns every table and
  needs no per-table grant. A PR's copy is restored under the same role, so
  its tables belong to the preview user too.
- **Preview databases are named by PR number.** The shared database's name,
  `solpg_preview`, is fixed and is set in the Preview environment only. A
  labelled PR's database is
  `solpg_preview_pr_<number>`, as its Neon branch is `preview/pr-<number>`: no
  sanitising, no length limit to meet, no collision. A laptop deploy has no PR,
  so its database is named after the git branch, as its Neon branch is:
  `solpg_preview_br_<id>`, where `<id>` is the branch with every character
  outside `[a-z0-9_]` replaced by `_` (Postgres treats `-` as an operator in an
  unquoted identifier), cut to fit 63 bytes, and suffixed with eight hex
  characters of the branch's SHA-256 so `fix/a-b` and `fix/a_b` stay apart.
  The prefixes differ so a branch called `pr_12` cannot take PR 12's database.
  One module, `scripts/db/preview-name.mjs`, computes both names for the
  workflows, the make targets, and the scripts.
- **Provisioning is one script set per provider under `scripts/db/<provider>/`.**
  `create-preview-db`, `drop-preview-db`, and `migration-url`, each taking
  `--pr <number>` or `--branch <name>` and never a database name, and
  and, in the `cloud-sql` set only, `migration-url production` and
  `migration-url shared` for `solpg_preview`. The `url` set wraps `neon.sh` and
  `neon-preview-branch.sh`; the `cloud-sql` set runs the Cloud SQL Auth Proxy,
  copies the shared database as the CI IAM user, and prints
  `postgres://<user>@127.0.0.1:<port>/<database>?sslmode=disable&options=-c%20role%3D<app user>`
  for dbmate (the proxy carries the TLS). `preview.yml`, `preview-sweep.yml`, and
  `Makefile.vercel` call the generic names, chosen by `PREVIEW_DB_PROVIDER` in
  the workflows and `DB_PROVIDER` in the make targets.
- **`github-ci` reaches `solpg-preview` only.** A second Workload Identity
  pool provider trusts GitHub's OIDC issuer, with an attribute condition
  naming this repository, and `google-github-actions/auth` exchanges the job's
  token for `github-ci`, which holds Cloud SQL Client and Instance User on
  `solpg-preview`, `CREATEDB`, and membership of the preview user's role,
  which owns `solpg_preview`. It holds nothing on `solpg` (the production
  migration workflow has an identity of its own, below):
  `preview.yml` runs on `pull_request`, which reads
  the workflow from the PR's merge commit, so anyone who can push a branch can
  change what the job does with its identity. `cicd.yml`'s stored JSON key is
  not reused and is not touched by this change.
- **Production migrations are started by a person, from a laptop or from
  GitHub Actions.** `migrate-production-db` stays a make target run from a
  laptop. On Cloud SQL it runs the proxy with the operator's own Google
  credentials (`--auto-iam-authn`); each operator is an IAM database user on
  `solpg`, a member of the production user's role, and sets that role per the
  ownership decision above. Operators are named in
  `client-v2/docs/cloud-sql.md`; adding one is an IAM grant and a database
  user, not a shared secret.
  `production-db.yml` does the same from a runner, so a migration does not
  depend on one operator's laptop (decided 2026-12-11, reversing "Migrating
  production from CI" as a non-goal). It runs only on `workflow_dispatch`,
  with two inputs: the branch whose `client-v2/db/migrations` to apply, and a
  dry run. The branch is the head branch of an open PR into `master`, read at
  the PR's head commit, since PRs come from forks, or else a branch of this
  repository; a fork's PR named like a branch here is refused as ambiguous. Two gates keep a branch's code, its own copy of the workflow
  included, away from production's identity: the `migrate` job runs in the
  GitHub environment `production-db`, which admits deployments from `master`
  only and waits for a required reviewer; and the service account
  `github-migrate-production` may be impersonated by the subject
  `repo:<repo>:environment:production-db` alone, which GitHub puts in a job's
  token only once the environment has admitted it. The jobs' `if:`s are no
  gate, since a branch's copy carries its own; they make a dispatch of an
  unchanged copy from another branch fail rather than end green. That
  account holds Cloud SQL Client and Instance User on `solpg` only, is an IAM
  database user there and a member of the production user's role, exactly as
  an operator is; no key, password or connection string is stored. The branch
  input supplies the migrations directory and nothing else, and `master`'s
  scripts in `.github/scripts/` do the work. A `plan` job, without any Google
  identity, compares versions as strings, as dbmate orders them, not file
  names: it fails when the branch lacks or changes one of `master`'s
  migrations, or adds one whose name the scenario "A branch behind master is
  refused" does not allow, a file that is not regular, or a version that does
  not sort after `master`'s newest, and lists the added migrations in the
  run's summary for the reviewer; the name rule keeps a name from hiding SQL
  in the summary.
  The `migrate` job reads the commit the plan read, lists what is pending on
  `solpg`, and reads the versions applied from `schema_migrations`, since
  dbmate's own `--strict` sees only the branch's files. It refuses a version
  production holds that the branch lacks, a pending version that does not
  sort after every applied one, and a pending migration the plan did not
  show unless the run is for `master`; it names an added migration
  production already holds, and runs `dbmate migrate --strict`, never `up`,
  under the production user's role; a dry run warns that it migrated
  nothing. The production instance and
  database come from the environment's variables, which a maintainer keeps
  equal to Production's on Vercel.
- **A production migration has one target: the database production reads.**
  `migrate-production-db` already pulls the Production environment's
  variables. While Production's `DB_PROVIDER` is `url` or unset, it migrates
  the production Neon project through its unpooled URL, as today; once it is
  `cloud-sql`, it migrates `solpg` through the proxy and no longer reaches
  Neon. No database is migrated that production does not read: the preview
  Neon project's `main` and `solpg_preview` are preview
  infrastructure, migrated from `master` by `preview-shared-db.yml` or, for
  Neon's `main`, by the preview that branches from it.
- **Production starts from nothing.** Since 2026-11-05 the Foundation runs
  production in its own Google Cloud and Vercel projects, which have no
  earlier production database, so nothing is copied and there is no cutover.
  Production's variables name `solpg` first, because `migrate-production-db`
  reads them from Production; `solpg` is then migrated from zero as an
  operator, under the production user's role, before the first production
  deployment. With one database there is no window in which two hold the same
  data, so no write freeze. A deployment that already has users needs a copy
  behind a freeze (`pg_dump` and `pg_restore`; a freeze on `SYNC_ENABLED`
  alone would not hold, because Better Auth writes sessions on sign-in and on
  session refresh), and this change does not specify it.
- **The smoke check is `GET /api/sync`, not a new route.** It already runs
  `select 1` and already hides detail. A job in `client-v2.yml` on push to
  `master` waits for the Vercel deployment of that commit (the Vercel CLI
  lists deployments by `githubCommitSha`) and asserts the body. `cicd.yml` is
  the wrong place: it deploys App Engine from a tag.

## Risks / Trade-offs

- [Unlabelled previews share `solpg_preview`, so one PR's preview sees and can
  change another's rows] → accepted for previews; the rows are test data, and
  a PR that needs isolation takes the label.
- [A PR's code meets a schema it was not written for: an unlabelled PR that
  adds a migration, or one based on an older `master` after a migration that
  drops or renames lands] → the migration notice covers the first; the second
  breaks those previews until the PR is rebased, which is accepted, and a
  migration that drops or renames is written in two steps as it is for
  production.
- [Each function instance holds its own pool, and Cloud SQL Enterprise has no
  managed pooler] → `max` stays small, `idleTimeoutMillis` short, and the
  sizing rule in `client-v2-production-database` is recorded with the
  concurrent instance count read from Vercel; an external pooler is added only
  when Cloud SQL reports exhaustion.
- [The first connection of a cold instance pays the token exchange and the
  certificate fetch] → the connector caches both per instance; the pool is
  memoised at module scope so a warm instance pays once. Task 3.1 records the
  cold and warm latency of the first production deployment's
  `GET /api/sync` so the cost is a number before the release; task 2.7
  records it again for previews.
- [`preview-shared-db.yml` fails, and `solpg_preview` falls behind
  `master`] → the run fails red on `master`; a PR's copy still applies what it
  lacks, and a manual dispatch reruns it.
- [A PR's copy carries rows written by other PRs' unmerged code, and the
  account rows with their OAuth tokens] → accepted: the copy stays on the
  preview instance, readable by the same identities as `solpg_preview`, and
  the rows are what previews produce. The copy's time grows with the shared
  database, which holds preview data only.
- [`preview-sweep.yml` lists databases on an instance, which needs a
  connection where the Neon sweep needed only an API key] → the sweep runs
  the proxy under the CI federation; a sweep that cannot connect fails and
  deletes nothing, as the Neon sweep does on an API error.
- [No second production database to fall back to] → Vercel's Instant
  Rollback covers a bad deployment; it does not undo a migration, so a
  migration that has to be undone is undone by another one. Before the
  release nothing depends on `solpg`, so a wrong schema is fixed by creating
  `solpg` again and migrating it (`client-v2/docs/cloud-sql.md`, step 5).
- [Production is the first deployment on the Cloud SQL path, since previews
  move to it only after the launch] → production runs first on its
  Vercel-generated domain, where the team exercises sign-in and sync before
  the custom domain is attached; the `smoke` job of task 3.3 checks every
  later push.
- [Test accounts and rows from the run on the generated domain are still in
  `solpg` at release] → accepted (decided 2026-11-10): they are the team's
  own, and `solpg` is not created again at release.

## Migration Plan

1. Provider layer merged; every deployment still on `DB_PROVIDER` unset, so
   `url`. No behaviour change.
2. The production identity set up by hand and documented in
   `client-v2/docs/cloud-sql.md`: the Vercel federation pool and provider,
   `vercel-production`, the instance flags on `solpg`.
   `migrate-production-db` rewritten; `vercel-production` granted Cloud SQL
   Client and Instance User on `solpg` and added as its IAM database user;
   empty database `solpg` created on instance `solpg`, owned by that user;
   `CONNECT` revoked from `PUBLIC`; the operators' IAM users added;
   `dbmate status` through the proxy as an operator lists every migration
   pending.
3. Production from nothing on the Vercel-generated production domain:
   `DB_PROVIDER=cloud-sql` and the `CLOUD_SQL_*` and `GCP_*` variables set on
   Production, with no `DATABASE_*` variable; every migration applied to
   `solpg` with `migrate-production-db` as an operator; the first production
   deployment answers `{ "enabled": true, "db": "ok" }` on `GET /api/sync`,
   with the instance log naming the production IAM user, which proves the
   production identity's whole path; `migrate-production-db` reports nothing
   to apply; a sign-in and a project edit on that domain land in `solpg`.
   `client-v2/docs/production-runbook.md` orders the steps.
4. Release: `AUTH_BASE_URL` and the GitHub OAuth callback set to the custom
   domain; the domain attached and production redeployed. `solpg` keeps the
   rows written while testing.
5. Rollback of a bad deployment at any point: Vercel's Instant Rollback to
   the last good production deployment. It does not undo a migration.
6. After the launch, previews: `solpg-preview` and its `solpg_preview`, the
   GitHub federation pool and provider, `vercel-preview` and `github-ci`;
   `solpg_preview` created and migrated; the Preview environment switched to
   `DB_PROVIDER=cloud-sql` and `CLOUD_SQL_DATABASE=solpg_preview`; an
   unlabelled PR's preview answers `db: "ok"` on `GET /api/sync`.
   `PREVIEW_DB_PROVIDER=cloud-sql` set; a PR labelled `preview` deploys against
   its own database; sign-in and a two-browser project edit work on both.
   Recorded in that PR.

## Open Questions

- Which Vercel region the functions run in. `solpg` is in `us-central1`; the
  nearest Vercel region is a project setting read from the dashboard, and the
  latency difference is unmeasured. It changes no spec or task.
- Who the operators are: the people who hold an IAM database user on `solpg`
  and may run `migrate-production-db`, and who the required reviewers of the
  `production-db` environment are.
- Whether Vercel lets a project variable named `VERCEL_ENV` shadow the system
  one. The refusal gate assumes not. If it can, that gate is weaker than the
  spec states, and the other three still hold.
