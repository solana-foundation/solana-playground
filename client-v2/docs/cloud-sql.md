# Cloud SQL for client-v2

How `client-v2`'s serverless functions reach Postgres on Cloud SQL, and every step to set that up in a Google
Cloud project, a Vercel project, and a GitHub repository. The design is the OpenSpec change `cloud-sql`
([proposal](../../openspec/changes/cloud-sql/proposal.md), [design](../../openspec/changes/cloud-sql/design.md));
how previews use their databases is in [Preview databases](preview-databases.md).

Production comes first: steps 1 to 7 set up the production database from nothing, with no data to move, and need
none of the preview steps. Steps 8 to 16 move previews to Cloud SQL after the launch; they reuse steps 1 to 4. The
[production runbook](production-runbook.md) puts the production steps in order with the Vercel project, the
services and the Firewall around them.

> **Not yet run end to end.** The steps below come from the change's design and Google's and Vercel's
> documentation. The steps marked _unverified_ are the ones whose outcome on Cloud SQL for PostgreSQL 17 the
> documentation does not state; tasks 3.1 and 2.1 of the change run them and correct this guide.

## Design

### Identities and what they reach

| Identity | Kind | Reaches | Used by |
| --- | --- | --- | --- |
| `vercel-production` | service account | instance `solpg`, database `solpg` | Vercel's Production environment, through its OIDC token |
| `vercel-preview` | service account | instance `solpg-preview`, every database on it | Vercel's Preview environment, through its OIDC token |
| `github-ci` | service account | instance `solpg-preview` only | `preview.yml`, `preview-sweep.yml`, `preview-shared-db.yml`, through the job's OIDC token |
| `github-migrate-production` | service account | instance `solpg`, database `solpg`, as a member of the production user's role | `production-db.yml`'s `migrate` job, through its OIDC token, only once the `production-db` environment has admitted it |
| An operator | Google user | both instances, as a member of the application's role there | `migrate-production-db`, setup, a hand-run preview script |

No identity has a key or a password. A Vercel deployment's OIDC token and a GitHub job's OIDC token are exchanged
at Google's Security Token Service, through Workload Identity Federation, for a short-lived token of the service
account bound to that subject. The application then logs in to Postgres with IAM database authentication through
the Cloud SQL Node.js Connector; a workflow or an operator logs in through the Cloud SQL Auth Proxy with
`--auto-iam-authn`.

### Databases

| Instance | Database | Owner | Read by | Migrated by |
| --- | --- | --- | --- | --- |
| `solpg` | `solpg` | `vercel-production` | Production | An operator, `migrate-production-db`, or an approved run of `production-db.yml` (both `migration-url production`) |
| `solpg-preview` | `solpg_preview` | `vercel-preview` | Every Git-integration preview | `preview-shared-db.yml`, on push to `master` |
| `solpg-preview` | `solpg_preview_pr_<n>` | `vercel-preview` | A PR labelled `preview` | `preview.yml`, on every push to the PR, after copying `solpg_preview` without its sessions |

Every migration runs with its session role set to the owner (`options=-c role=<user>` in the URL dbmate reads), so
the application's user owns every table it uses and needs no grant per table.

### Four gates between a preview and `solpg`

Each is enforced by a different party, so one mistake does not open the production database:

1. **IAM.** Neither `vercel-preview` nor `github-ci` holds a Cloud SQL role on instance `solpg`. The one CI identity
   that does, `github-migrate-production`, can be impersonated only by a job in the `production-db` GitHub
   environment, which admits `master`'s workflow alone and waits for a reviewer
   ([Production migrations from GitHub Actions](#production-migrations-from-github-actions)).
2. **Postgres.** `CONNECT` on database `solpg` is revoked from `PUBLIC`; only `vercel-production` and its members
   may connect.
3. **The application.** The `cloud-sql` provider decides on the instance and the database together, before any
   token exchange (`src/features/persistence/model/providers/cloud-sql.mjs`): Production opens only database
   `solpg` on instance `solpg`; every other environment is refused instance `solpg` and may open only a preview
   database (`solpg_preview`, `solpg_preview_pr_<n>`, `solpg_preview_br_*`).
4. **The workflows.** A preview database's name comes from the PR number alone
   (`scripts/db/preview-name.mjs`); no workflow input or make variable names a database.

The checks for gates 1 and 2 are in [Checks](#checks).

## Values used below

Set once in the shell where the commands run:

```sh
PROJECT_ID=<google cloud project id>
PROJECT_NUMBER=$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')
REGION=<region of the production instance, for example us-central1>
TEAM_SLUG=<vercel team slug, the path in the team's URL>
VERCEL_PROJECT=<vercel project name>
REPO=<owner>/<name>   # the GitHub repository whose workflows reach the preview instance; previews only
OPERATOR=<operator's google account e-mail, lower case>

PREVIEW_SA=vercel-preview@$PROJECT_ID.iam.gserviceaccount.com
PRODUCTION_SA=vercel-production@$PROJECT_ID.iam.gserviceaccount.com
CI_SA=github-ci@$PROJECT_ID.iam.gserviceaccount.com
# IAM database user names: a service account's e-mail without `.gserviceaccount.com`
PREVIEW_DB_USER=vercel-preview@$PROJECT_ID.iam
PRODUCTION_DB_USER=vercel-production@$PROJECT_ID.iam
CI_DB_USER=github-ci@$PROJECT_ID.iam
```

The commands assume `gcloud` is logged in as someone who may administer IAM and Cloud SQL in the project.

## 1. Google Cloud: the project

```sh
gcloud config set project "$PROJECT_ID"
gcloud services enable sqladmin.googleapis.com iam.googleapis.com \
  iamcredentials.googleapis.com sts.googleapis.com
```

## 2. Google Cloud: federation for Vercel

The provider accepts the audience Vercel puts in its tokens by default, `https://vercel.com/<team>`, which is the
token the application sends (`getVercelOidcToken()` is called without an audience). The team issuer needs the
project's issuer mode set to Team (step 3). Production and previews share this pool and provider; each binds its
own service account to its own environment (steps 4 and 10).

```sh
gcloud iam workload-identity-pools create vercel --location=global --display-name=Vercel
gcloud iam workload-identity-pools providers create-oidc vercel \
  --location=global --workload-identity-pool=vercel \
  --issuer-uri="https://oidc.vercel.com/$TEAM_SLUG" \
  --allowed-audiences="https://vercel.com/$TEAM_SLUG" \
  --attribute-mapping=google.subject=assertion.sub
```

## 3. Vercel: OIDC

In the Vercel project: Settings → Security → Secure backend access with OIDC Federation, enabled, issuer mode
**Team**. The provider in step 2 trusts the team issuer only.

Settings → Functions → Function Region: the Vercel region nearest the instances' region. Each query crosses that
distance; the latency is recorded by task 3.1 for production and task 2.7 for previews.

## 4. Google Cloud: the production service account

`vercel-production` may be impersonated by Vercel's Production environment only:

```sh
gcloud iam service-accounts create vercel-production --display-name="Vercel Production"

POOL=projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools
gcloud iam service-accounts add-iam-policy-binding "$PRODUCTION_SA" --role=roles/iam.workloadIdentityUser \
  --member="principal://iam.googleapis.com/$POOL/vercel/subject/owner:$TEAM_SLUG:project:$VERCEL_PROJECT:environment:production"
```

The Cloud SQL roles are each bound with a condition naming one instance. `roles/cloudsql.client` lets an identity
connect through the connector or the proxy; `roles/cloudsql.instanceUser` lets it log in with IAM. The condition
form is the one Google documents for `roles/cloudsql.client`; that the same form scopes `roles/cloudsql.instanceUser`
is _unverified_. Define the two helpers here:

```sh
only() {
  echo "expression=resource.name == 'projects/$PROJECT_ID/instances/$1' && resource.service == 'sqladmin.googleapis.com',title=only-$1"
}
grant() { # member instance
  for role in roles/cloudsql.client roles/cloudsql.instanceUser; do
    gcloud projects add-iam-policy-binding "$PROJECT_ID" --member="$1" --role="$role" --condition="$(only "$2")"
  done
}
```

`only` and `grant` are used in steps 5 and 10 and in [Adding an operator](#adding-an-operator), in the same shell.

## 5. Google Cloud: the production instance

`solpg` has a public IP and no authorised network: the application's connector asks for the public IP
(`ipType: "PUBLIC"` in `src/features/persistence/model/providers/cloud-sql.mjs`), and connector enforcement admits
only the connector front end on it. `gcloud sql instances describe solpg` says whether it exists.

When it does not, create it with the settings the [design](../../openspec/changes/cloud-sql/design.md) recorded on
2026-10-22, and skip the `describe` and `patch` lines below:

```sh
gcloud sql instances create solpg \
  --database-version=POSTGRES_17 --edition=ENTERPRISE \
  --tier=db-custom-4-16384 --region="$REGION" --availability-type=REGIONAL --storage-size=100GB \
  --backup-start-time=03:00 --enable-point-in-time-recovery \
  --database-flags=cloudsql.iam_authentication=on \
  --connector-enforcement=REQUIRED --ssl-mode=ENCRYPTED_ONLY
```

When it exists, list its flags first: `--database-flags` replaces the whole set, so every flag already set goes into
the command with the new one. Changing flags may restart the instance. The `patch` also clears every authorised
network, which would otherwise open Postgres's port to that network.

The operator who runs this step gets the `cloudsqlsuperuser` role, so the setup needs no password for the built-in
`postgres` user. An operator added later needs only membership of the production user's role ([Adding an
operator](#adding-an-operator)).

```sh
gcloud sql instances describe solpg --format='value(settings.databaseFlags)'
# Append every flag the line above printed: --database-flags=cloudsql.iam_authentication=on,<name>=<value>,...
gcloud sql instances patch solpg --database-flags=cloudsql.iam_authentication=on \
  --connector-enforcement=REQUIRED --ssl-mode=ENCRYPTED_ONLY --clear-authorized-networks
grant "serviceAccount:$PRODUCTION_SA" solpg
grant "user:$OPERATOR" solpg
gcloud sql users create "$PRODUCTION_DB_USER" --instance=solpg --type=cloud_iam_service_account
gcloud sql users create "$OPERATOR" --instance=solpg --type=cloud_iam_user --database-roles=cloudsqlsuperuser
```

Through the proxy, as the operator (install
[`cloud-sql-proxy`](https://cloud.google.com/sql/docs/postgres/sql-proxy#install) and `psql` first):

```sh
cloud-sql-proxy --auto-iam-authn --gcloud-auth --port 5434 "$PROJECT_ID:$REGION:solpg" &
psql "postgres://$(printf %s "$OPERATOR" | sed 's/@/%40/')@127.0.0.1:5434/postgres?sslmode=disable"
```

```sql
-- The operator may then act as the production user, so the migrations it runs create tables that user owns
GRANT "vercel-production@<project id>.iam" TO "<operator e-mail>";
CREATE DATABASE solpg OWNER "vercel-production@<project id>.iam";
REVOKE CONNECT ON DATABASE solpg FROM PUBLIC;
```

On PostgreSQL 16 and later, `GRANT` of a role needs the `ADMIN` option on the target role. Whether
`cloudsqlsuperuser` holds it on the IAM users Cloud SQL creates is _unverified_. If the `GRANT` answers
`permission denied`, run it as the built-in `postgres` user instead: set a password with
`gcloud sql users set-password postgres --instance=solpg --prompt-for-password`, use it for that statement only,
then set it again to a random value nobody records.

**Starting `solpg` again.** Only before production serves anyone, when its schema came out wrong: connected to
`postgres` as above, drop it and run the `CREATE DATABASE` and `REVOKE` above again. The role `GRANT` stays and is not
repeated. `WITH (FORCE)` closes the sessions still open on `solpg`; the operator may close them as a member of the
production user's role.

```sql
DROP DATABASE solpg WITH (FORCE);
CREATE DATABASE solpg OWNER "vercel-production@<project id>.iam";
REVOKE CONNECT ON DATABASE solpg FROM PUBLIC;
```

Then migrate it again (step 7) and run gate 2 of [Checks](#checks).

Stop the proxy (`kill %1`). `github-ci` and `vercel-preview` get nothing here.

## 6. Vercel: the Production environment

Set the database variables on Production, none of them Sensitive: `migrate-production-db` reads them from a pull,
which holds a Sensitive value as empty, and none is a secret. From the repository root, with the checkout linked to
the production project (`VERCEL_DEPLOY_PROJECT_ID`, [One-time setup](deploy-client-vercel.md#one-time-setup)) and the
CLI version pinned as `VERCEL_CLI` in `client-v2/Makefile.vercel`:

```sh
add() { printf %s "$2" | npx vercel@62.7.0 env add "$1" production --no-sensitive --force; }
add DB_PROVIDER cloud-sql
add CLOUD_SQL_INSTANCE "$PROJECT_ID:$REGION:solpg"
add CLOUD_SQL_DATABASE solpg
add CLOUD_SQL_USER "$PRODUCTION_DB_USER"
add GCP_PROJECT_NUMBER "$PROJECT_NUMBER"
add GCP_WORKLOAD_IDENTITY_POOL_ID vercel
add GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID vercel
add GCP_SERVICE_ACCOUNT_EMAIL "$PRODUCTION_SA"
```

Where Doppler syncs Production's variables, as in the [production runbook](production-runbook.md), set them in
Doppler instead, Unmasked, so the sync writes them as Config variables a pull can read. Production sets no
`DATABASE_URL`: that is the Neon provider's variable.

## 7. Migrate, then deploy

From the repository root, `make -f client-v2/Makefile.vercel migrate-production-db`. It names `solpg`, lists every
migration as pending, and applies them after a typed `yes`. Run it again: it reports nothing to apply. Through the
proxy, `\dt` on `solpg` shows every table owned by the production user.

From then on, `migrate-production-db` migrates `solpg`: it reads `DB_PROVIDER` and the `CLOUD_SQL_*` variables from
the Production environment it pulls, prints the database and instance, starts the proxy as `gcloud`'s active
account, lists the pending migrations, and applies them after a typed `yes`, under the production user's role, with
`dbmate migrate`: unlike `up`, it fails on a missing database instead of creating one the operator owns. It needs
`cloud-sql-proxy` and `psql` installed and `gcloud` logged in as an operator. While Production's `DB_PROVIDER` is
`url` or unset, it migrates a Neon database instead. Once [Production migrations from GitHub
Actions](#production-migrations-from-github-actions) is set up, `production-db.yml` migrates `solpg` too, from the
`production-db` environment's variables and never Neon.

The first production deployment needs the rest of the Production environment (sign-in, the model key, Sentry); the
[production runbook](production-runbook.md) sets it and deploys. Its `GET /api/sync` answers
`{ "enabled": true, "db": "ok" }`, and the instance's log shows the production IAM user logging in.

## 8. Google Cloud: the preview instance

A small zonal instance. Public IP with no authorised network: only the connector front end answers, and it checks
the client certificate the connector or the proxy fetched for an IAM identity.

```sh
gcloud sql instances create solpg-preview \
  --database-version=POSTGRES_17 --edition=ENTERPRISE \
  --tier=db-custom-1-3840 --region="$REGION" --availability-type=ZONAL \
  --database-flags=cloudsql.iam_authentication=on \
  --connector-enforcement=REQUIRED --ssl-mode=ENCRYPTED_ONLY
```

## 9. Google Cloud: federation for GitHub Actions

The condition admits tokens from `REPO`'s workflows only; tokens from every other repository are refused at the
exchange.

```sh
gcloud iam workload-identity-pools create github --location=global --display-name="GitHub Actions"
gcloud iam workload-identity-pools providers create-oidc github \
  --location=global --workload-identity-pool=github \
  --issuer-uri=https://token.actions.githubusercontent.com \
  --attribute-mapping=google.subject=assertion.sub,attribute.repository=assertion.repository \
  --attribute-condition="assertion.repository == '$REPO'"
```

## 10. Google Cloud: the preview service accounts and their bindings

Each service account may be impersonated by one subject only:

```sh
gcloud iam service-accounts create vercel-preview --display-name="Vercel Preview"
gcloud iam service-accounts create github-ci --display-name="GitHub Actions, preview databases"

POOL=projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools
gcloud iam service-accounts add-iam-policy-binding "$PREVIEW_SA" --role=roles/iam.workloadIdentityUser \
  --member="principal://iam.googleapis.com/$POOL/vercel/subject/owner:$TEAM_SLUG:project:$VERCEL_PROJECT:environment:preview"
gcloud iam service-accounts add-iam-policy-binding "$CI_SA" --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/$POOL/github/attribute.repository/$REPO"
```

Then the Cloud SQL roles, with the helpers from step 4, each naming `solpg-preview` only:

```sh
grant "serviceAccount:$PREVIEW_SA" solpg-preview
grant "serviceAccount:$CI_SA" solpg-preview
grant "user:$OPERATOR" solpg-preview
```

## 11. Google Cloud: IAM database users on the preview instance

The operator who runs step 12 gets the `cloudsqlsuperuser` role, so the setup needs no password for the built-in
`postgres` user. An operator added later needs only membership of the application's role ([Adding an
operator](#adding-an-operator)).

```sh
gcloud sql users create "$PREVIEW_DB_USER" --instance=solpg-preview --type=cloud_iam_service_account
gcloud sql users create "$CI_DB_USER" --instance=solpg-preview --type=cloud_iam_service_account
gcloud sql users create "$OPERATOR" --instance=solpg-preview --type=cloud_iam_user \
  --database-roles=cloudsqlsuperuser
```

## 12. Postgres: roles and databases on the preview instance

Through the proxy, as the operator, as in step 5:

```sh
cloud-sql-proxy --auto-iam-authn --gcloud-auth --port 5434 "$PROJECT_ID:$REGION:solpg-preview" &
psql "postgres://$(printf %s "$OPERATOR" | sed 's/@/%40/')@127.0.0.1:5434/postgres?sslmode=disable"
```

```sql
-- The operator may then act as the application's role, and so create databases it owns
GRANT "vercel-preview@<project id>.iam" TO "<operator e-mail>";
-- github-ci reads solpg_preview, creates and drops PR databases owned by vercel-preview, and migrates as it
GRANT "vercel-preview@<project id>.iam" TO "github-ci@<project id>.iam";
ALTER ROLE "github-ci@<project id>.iam" CREATEDB;

CREATE DATABASE solpg_preview OWNER "vercel-preview@<project id>.iam";
```

On PostgreSQL 16 and later, `GRANT` of a role and `ALTER ROLE` need the `ADMIN` option on the target role. Whether
`cloudsqlsuperuser` holds it on the IAM users Cloud SQL creates is _unverified_. If either statement answers
`permission denied`, run it as the built-in `postgres` user instead: set a password with
`gcloud sql users set-password postgres --instance=solpg-preview --prompt-for-password`, use it for these
statements only, then set it again to a random value nobody records.

Stop the proxy (`kill %1`). The database is empty; step 15 migrates it.

## 13. GitHub: variables and the label

On `REPO`. None is a secret: a token from the federation goes only to `REPO`'s workflows.

```sh
gh variable set PREVIEW_REPOSITORY --repo "$REPO" --body "$REPO"
gh variable set PREVIEW_DB_PROVIDER --repo "$REPO" --body cloud-sql
gh variable set PREVIEW_CLOUD_SQL_INSTANCE --repo "$REPO" --body "$PROJECT_ID:$REGION:solpg-preview"
gh variable set PREVIEW_CLOUD_SQL_USER --repo "$REPO" --body "$PREVIEW_DB_USER"
gh variable set GCP_CI_WORKLOAD_IDENTITY_PROVIDER --repo "$REPO" \
  --body "projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/github/providers/github"
gh variable set GCP_CI_SERVICE_ACCOUNT --repo "$REPO" --body "$CI_SA"
gh label create preview --repo "$REPO" --description "Deploy a preview with its own database"
```

`preview.yml` also needs `VERCEL_TOKEN` (a secret), `VERCEL_ORG_ID`, and `VERCEL_PROJECT_ID`
([Neon preview databases, Configuration](neon.md#configuration) lists where each comes from). While Neon is still
configured, `NEON_PROJECT_ID` and `NEON_API_KEY` may stay; with `PREVIEW_DB_PROVIDER=cloud-sql` the workflows do
not read them.

## 14. Vercel: the Preview environment

OIDC is already on from step 3. The Preview environment's variables, for every preview the Git integration builds:

```sh
add() { printf %s "$3" | npx vercel env add "$1" "$2" --force; }
add DB_PROVIDER preview cloud-sql
add CLOUD_SQL_INSTANCE preview "$PROJECT_ID:$REGION:solpg-preview"
add CLOUD_SQL_DATABASE preview solpg_preview
add CLOUD_SQL_USER preview "$PREVIEW_DB_USER"
add GCP_PROJECT_NUMBER preview "$PROJECT_NUMBER"
add GCP_WORKLOAD_IDENTITY_POOL_ID preview vercel
add GCP_WORKLOAD_IDENTITY_POOL_PROVIDER_ID preview vercel
add GCP_SERVICE_ACCOUNT_EMAIL preview "$PREVIEW_SA"
npx vercel env rm DATABASE_URL preview --yes
```

Run from a directory linked to the project the Git integration deploys, which is not the staging project
`VERCEL_DEPLOY_PROJECT_ID` holds: `VERCEL_DEPLOY_TEAM=<its team> VERCEL_DEPLOY_PROJECT_ID=prj_… make vercel-link`
with that project's team and ID ([Migrations](deploy-client-vercel.md#migrations)). For Preview the CLI may ask for a Git
branch; leave it empty, for every branch. The dashboard (Settings → Environment Variables) does the same. Leave `SYNC_ENABLED` off on
Preview until step 16 has seen the database answer.

## 15. Migrate the shared preview database

With this change on `master`, run Actions → Preview: shared database → Run workflow. It migrates `solpg_preview` as
`github-ci`. The run proves the GitHub federation, the IAM login, and the role
memberships from step 12 at once; a failure names the step that broke.

## 16. Check the previews

1. An unlabelled PR's preview answers `{ "enabled": false, "db": "ok" }` on `GET /api/sync`: the database answers,
   with sync still off.
2. Set `SYNC_ENABLED=true` on Preview (`add SYNC_ENABLED preview true`) and redeploy that PR's preview from the
   dashboard or with a new push. It answers `{ "enabled": true, "db": "ok" }`.

Then, with sync on:

- A PR labelled `preview` gets the comment naming `solpg_preview_pr_<n>`, and its preview answers
  `{ "enabled": true, "db": "ok" }`.
- Removing the label drops the database; the comment says so.
- A dry run of Actions → Preview: sweep lists nothing for an open labelled PR and never lists `solpg_preview`.

## Adding an operator

For production migrations (`migrate-production-db`):

```sh
OPERATOR=<their google account e-mail, lower case>
grant "user:$OPERATOR" solpg
gcloud sql users create "$OPERATOR" --instance=solpg --type=cloud_iam_user
```

Then, through the proxy as an existing operator, on `solpg`:
`GRANT "vercel-production@<project id>.iam" TO "<their e-mail>";`. It needs what step 5's `GRANT` does, so the
note there on PostgreSQL 16 applies.

For previews as well:

```sh
grant "user:$OPERATOR" solpg-preview
gcloud sql users create "$OPERATOR" --instance=solpg-preview --type=cloud_iam_user
```

and on `solpg-preview`:

```sql
GRANT "vercel-preview@<project id>.iam" TO "<their e-mail>";
-- create-preview-db creates the database as the login user, for a laptop deploy with DB_PROVIDER=cloud-sql
ALTER ROLE "<their e-mail>" CREATEDB;
```

Both statements need what step 12's do. Removing an operator reverses each line: `REVOKE`,
`gcloud sql users delete`, and `gcloud projects remove-iam-policy-binding` with the same condition.

## Production migrations from GitHub Actions

`.github/workflows/production-db.yml` ("Production: migrate database") applies a branch's migrations to `solpg`
without an operator's laptop: "migrate first, then merge to `master`", from the Actions tab. It is started by hand
only, from `master`, with two inputs: the branch whose `client-v2/db/migrations` to apply, and a dry run. The branch
is the head branch of an open PR into `master`, from any fork, read at the PR's head commit, or else a branch of
this repository; a fork's PR whose head branch shares its name with a branch here is refused as ambiguous. A
dispatch from any branch but `master` fails at once and migrates nothing.

The `plan` job, without any Google identity, fails when the branch lacks or changes one of `master`'s migrations, or
adds one whose name is not `<digits>_<letters, digits, _ . ->.sql`, that is not a regular file, or whose version does
not sort after `master`'s newest as dbmate sorts them, as strings; it lists the migrations the branch adds, with a
link to the commit, in the run's summary. The `migrate` job waits for a reviewer of the `production-db` environment,
then signs in as `github-migrate-production` through Workload Identity Federation, starts the Cloud SQL Auth Proxy
and lists what is pending on `solpg`. It reads the versions production holds from `schema_migrations`, since dbmate
sees only the branch's files, and fails when production holds one the branch lacks (another PR's, migrated and not
yet merged), or when a pending migration does not sort after every applied one. It names any migration the branch
adds that production already holds, since an edit made after it ran is never applied. A pending migration the plan
did not show, one of `master`'s merged without being migrated, fails a run for any branch but `master`; a run for
`master` applies it with a warning. Then it applies them with `dbmate migrate --strict` under the production user's
role, and writes production's status after the run, a failed one included, to the log and the summary.
`migrate-production-db` applies with `dbmate migrate` and makes none of these checks. A dry run stops before
applying and warns that production is not migrated. A failure that reaches the proxy, a refused sign-in or a missing
role, prints the proxy's own log. Nothing secret is stored in GitHub: every value
below is an identifier. The scripts are `.github/scripts/production-db-plan.sh` and
`.github/scripts/production-db-migrate.sh`, always run from `master`'s checkout.

Two gates keep a branch's code, its own copy of the workflow included, away from this identity, each enforced by a
different party:

1. **GitHub.** The environment admits deployments from `master` only, and waits for a required reviewer.
2. **Google Cloud.** `github-migrate-production` may be impersonated by the subject
   `repo:<REPO>:environment:production-db` alone, which GitHub writes into a job's token only once the
   environment has admitted the job.

The jobs' `if:`s are no gate: a branch's copy of the workflow carries its own. They make a dispatch of an unchanged
copy from another branch fail instead of ending green with nothing migrated.

Steps 1 to 7 come first. Set these besides [Values used below](#values-used-below), with `REPO` the repository that
runs the workflow, `solana-foundation/solana-playground`:

```sh
REPO=<owner>/<name>
MIGRATE_SA=github-migrate-production@$PROJECT_ID.iam.gserviceaccount.com
MIGRATE_DB_USER=github-migrate-production@$PROJECT_ID.iam
POOL=projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools
```

**a. The GitHub federation pool.** When `gcloud iam workload-identity-pools providers describe github
--location=global --workload-identity-pool=github` finds none, create it as in
[step 9](#9-google-cloud-federation-for-github-actions); the previews use the same one later.

GitHub's token carries `sub` = `repo:<REPO>:environment:production-db` unless the repository or its
organisation customised the claim. `gh api repos/$REPO/actions/oidc/customization/sub` answers
`"use_default": true` when it did not; otherwise the subject in the binding below must follow the custom template.

**b. The service account**, bound to that subject alone, with the two Cloud SQL roles on `solpg` only (`grant` is
the helper from step 4):

```sh
gcloud iam service-accounts create github-migrate-production --display-name="GitHub Actions, production migrations"
gcloud iam service-accounts add-iam-policy-binding "$MIGRATE_SA" --role=roles/iam.workloadIdentityUser \
  --member="principal://iam.googleapis.com/$POOL/github/subject/repo:$REPO:environment:production-db"
grant "serviceAccount:$MIGRATE_SA" solpg
gcloud sql users create "$MIGRATE_DB_USER" --instance=solpg --type=cloud_iam_service_account
```

**c. Postgres.** Through the proxy as an operator (step 5), on `solpg`, so the migrations it runs create tables the
production user owns. It needs what step 5's `GRANT` does, so the note there on PostgreSQL 16 applies:

```sql
GRANT "vercel-production@<project id>.iam" TO "github-migrate-production@<project id>.iam";
```

**d. The GitHub environment.** On `REPO`, as an admin: Settings → Environments → `production-db` (New
environment, when it does not exist). Under Deployment protection rules, Required reviewers names the people who
may approve a production migration (up to six; "Prevent self-review" makes a second person approve what the first
started). Under Deployment branches and tags, Selected branches and tags holds the one rule `master`. Then its
variables, and the provider the workflow shares with the previews (`GCP_CI_WORKLOAD_IDENTITY_PROVIDER` is already
set where the previews run; never reuse `GCP_CI_SERVICE_ACCOUNT`, which every workflow of the repository can
impersonate, nor `GCP_WORKLOAD_IDENTITY_PROVIDER`, the App Engine deploy's own pool):

```sh
gh variable set PRODUCTION_CLOUD_SQL_INSTANCE --repo "$REPO" --env production-db --body "$PROJECT_ID:$REGION:solpg"
gh variable set PRODUCTION_CLOUD_SQL_DATABASE --repo "$REPO" --env production-db --body solpg
gh variable set PRODUCTION_CLOUD_SQL_USER --repo "$REPO" --env production-db --body "$PRODUCTION_DB_USER"
gh variable set GCP_PRODUCTION_MIGRATE_SERVICE_ACCOUNT --repo "$REPO" --env production-db --body "$MIGRATE_SA"
gh variable set GCP_CI_WORKLOAD_IDENTITY_PROVIDER --repo "$REPO" --body "$POOL/github/providers/github"
```

The three `PRODUCTION_CLOUD_SQL_*` values are Production's `CLOUD_SQL_*` on Vercel (step 6); a change there is made
here too. None is a secret.

**e. Check.** Actions → "Production: migrate database" → Run workflow, from `master`, branch `master`, dry run
ticked. The `plan` job passes, `migrate` waits for approval; approved, its summary names `solpg` on the instance and
reports nothing to apply. A dispatch from any other branch fails at its `refuse` job, and no job waits for approval.
The IAM side is in [Checks](#checks).

**Using it.** For a PR that adds a migration, once it is approved and rebased onto `master`: dispatch the workflow
from `master` with the PR's head branch and dry run unticked, read the plan's summary, approve, and merge the PR once
that run is green. A dry run, green or not, migrates nothing. Start one migration at a time: runs share the
concurrency group `production-db`, a run waiting for approval holds it, and GitHub keeps one more queued and cancels
that one when a newer dispatch arrives. A branch whose migration has been applied must not
change that migration afterwards; a fix is a new migration, and the run names an applied migration the branch adds
so the reviewer can check it did not change.
Removing the path reverses the steps: delete the environment, `gcloud iam service-accounts delete "$MIGRATE_SA"`,
`gcloud sql users delete "$MIGRATE_DB_USER" --instance=solpg`, and remove its two conditioned project bindings.

## Checks

Gate 1, no preview identity and no CI identity but `github-migrate-production` on the production instance (it
needs `MIGRATE_SA` from [Production migrations from GitHub Actions](#production-migrations-from-github-actions)):
every Cloud SQL binding of `vercel-preview` and
`github-ci` names `solpg-preview`, and every one of `github-migrate-production` names `solpg`, which only the
`production-db` environment's subject may impersonate.

```sh
for sa in "$PREVIEW_SA" "$CI_SA" "$MIGRATE_SA"; do
  gcloud projects get-iam-policy "$PROJECT_ID" --flatten='bindings[].members' \
    --filter="bindings.members:serviceAccount:$sa AND bindings.role~^roles/cloudsql" \
    --format='table(bindings.role, bindings.condition.expression)'
done
gcloud iam service-accounts get-iam-policy "$MIGRATE_SA" --format='yaml(bindings)'
```

The last command shows one `roles/iam.workloadIdentityUser` member, ending in
`subject/repo:<REPO>:environment:production-db`.

Gate 2, only the production user connects to `solpg`: on `solpg` through the proxy, `\l solpg` shows `CONNECT`
(`c`) for `vercel-production@<project id>.iam` and none for `PUBLIC`, and `\drg` (`\du` before psql 16, which
moved role memberships out of it) shows no member of that role other than the operators and, once it is set up, `github-migrate-production@<project id>.iam`. `PUBLIC`'s entry is the one with no name before the `=`; after the `REVOKE` it still holds
`TEMPORARY` and reads `=T/"vercel-production@<project id>.iam"`, with no `c`.

The instance settings of step 5:

```sh
gcloud sql instances describe solpg \
  --format='yaml(settings.databaseFlags,settings.connectorEnforcement,settings.ipConfiguration.sslMode,settings.ipConfiguration.authorizedNetworks)'
```

It shows `cloudsql.iam_authentication` with value `on`, `connectorEnforcement: REQUIRED`, and
`sslMode: ENCRYPTED_ONLY`, and no `authorizedNetworks` entry: an empty list prints nothing.

The port is closed: `psql "host=<instance public ip> port=5432 user=postgres sslmode=require"` is refused, since
connector enforcement admits only the connector front end. The address is
`gcloud sql instances describe solpg --format='value(ipAddresses[0].ipAddress)'`. Which error psql prints is
_unverified_; the check passes when it never asks for a password.
