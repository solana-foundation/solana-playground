# Server release

How a deployed version of the server goes live, how to roll it back, and how the workflows reach GCP. Covers the App Engine service `playground-server` only; the client rolls back in Vercel.

## Going live and rolling back

A tagged commit on `master` deploys a parked version with no traffic ([cicd.yml](../.github/workflows/cicd.yml)). Traffic moves only through **Actions → Server: release → Run workflow** on `master` ([server-release.yml](../.github/workflows/server-release.yml)):

| `version` input | What the run does |
| --------------- | ----------------- |
| `1.2.3` or `1-2-3` | Sends all traffic to that version. |
| empty | Rolls back: sends all traffic to the newest serving version created before the live one. |

App Engine does not record which versions were ever live, so an empty input goes by creation time. A version that was parked and never went live counts, and a second rollback goes further back rather than undoing the first. If a bad version sits between the two, name the version you want.

Dispatched from another branch, or in a fork such as `hoodieshq/solana-playground`, the run fails and moves nothing. In a fork, **Server: deploy** deploys nothing either: a push passes with a notice, a dispatch fails. GitHub keeps one waiting run per workflow, so a newer dispatch replaces a waiting one; run them one at a time.

The run changes nothing and fails when the version is unknown or not serving, when the input is malformed, when there is nothing older to roll back to, or when an empty input meets split traffic. After a move it reads the traffic back and fails unless the target holds all of it. Its job summary shows the version before (`split` if traffic was divided) and the target, written before traffic moves, so a run that fails afterwards still names the version to go back to. Split traffic is listed with its shares. A run that fails after choosing its target also lists where traffic is now, since a failed move may still have taken.

Before a rollback, see what it can choose from: run **Server: delete version** with an empty input ([Listing and deleting versions](#listing-and-deleting-versions)).

The steps do not touch the database or anything else: a rollback returns the code, not the data. It also brings back the API keys that version was deployed with, or none: see [the next section](#the-servers-api-keys).

## The server's API keys

App Engine gives each version only the variables of the `app.yaml` it was deployed with, so keys set on one version by hand are gone from the next. **Server: deploy** therefore reads them from Secret Manager on every deploy and adds them, as `PG_API_KEYS`, to the runner's copy of `app.yaml`. gcloud uploads that file with the source, so anyone who can read the project's staging bucket can read the keys. `KEYS_SECRET` in [cicd.yml](../.github/workflows/cicd.yml) names the secret, in the server's GCP project; the repository variable `BUILD_SERVER_API_KEYS_SECRET` overrides it.

A secret that is missing, empty, or closed to the deploy account does not fail the deploy of a new version, which takes no traffic. It does stop the run when the version already has keys, or when App Engine does not say: a run started by hand deploys the latest tag again, which may be the live version, and would take its keys away. The summary of every deploy says whether the version has keys, and the run fails when it passed keys and App Engine does not confirm that the version has them. **Do not release, or roll back to, a version without keys**: its `/build` and `/deploy` answer anyone who knows its address. A version deployed before a key was revoked still accepts that key, so after a revocation roll back only to a version deployed since.

Setup, once, by someone with rights on the server's project (`SERVER_PROJECT_ID` and `SERVER_SA` as in [step 10 of the runbook](../client-v2/docs/production-runbook.md#step-10-the-build-servers-releases-and-its-sign-in-to-gcp)). `<secret>` is the name `KEYS_SECRET` resolves to, and `<keys file>` holds the list. Its format, and what to set on Vercel first, are in the `PG_API_KEYS` row of [the runbook](../client-v2/docs/production-runbook.md#outside-vercel):

```sh
gcloud services enable secretmanager.googleapis.com --project="$SERVER_PROJECT_ID"
gcloud secrets create <secret> --project="$SERVER_PROJECT_ID" --replication-policy=automatic --data-file=<keys file>
gcloud secrets add-iam-policy-binding <secret> --project="$SERVER_PROJECT_ID" \
  --member="serviceAccount:$SERVER_SA" --role=roles/secretmanager.secretAccessor
```

If the secret exists already, only the last command is needed. To add or revoke a key, add a secret version with the whole new list (`gcloud secrets versions add <secret> --project="$SERVER_PROJECT_ID" --data-file=<keys file>`), then deploy and release: a running version keeps the keys it was deployed with. Anyone who can view the version's configuration in App Engine can read the value.

## Listing and deleting versions

**Actions → Server: delete version → Run workflow** on `master` ([server-delete-version.yml](../.github/workflows/server-delete-version.yml)):

| `version` input | What the run does |
| --------------- | ----------------- |
| empty | Lists every version with its traffic, status and creation time in the job summary. Changes nothing. |
| `v1.2.3` or `v1-2-3` | Lists them, then deletes that version. |

The run deletes nothing and fails when the version receives any traffic, is the only one an empty-input rollback could choose, does not exist or is malformed, or when the list shows no version with traffic. App Engine refuses to delete a version with traffic too. It and **Server: release** run one at a time, and waiting runs queue: cancel one you no longer want, since a second waiting empty-input rollback goes further back. The job runs in the `playground-server` environment. After the delete it fails unless the version is gone from the list.

A deleted version cannot be brought back or rolled back to; deploy its tag again instead. Keep the version that was live before the current one: the run keeps only the last version to roll back to, and cannot tell which were ever live. `SERVING` means only that a version is not stopped: one that crashes at start can have that status, and an empty-input rollback can choose it.

When **Server: deploy** fails after it signed in, its job summary holds the same list. The failed version may or may not be in it. The deploy deletes nothing.

## Signing in to GCP

The three workflows sign in through [gcp-auth](../.github/actions/gcp-auth/action.yml):

- `GCP_WORKLOAD_IDENTITY_PROVIDER` repository variable set: Workload Identity Federation (OIDC). The run gets a short-lived token; `GCP_KEY` is passed to the action but ignored.
- Variable empty: the `GCP_KEY` secret, a service-account JSON key.

`SERVICE_ACCOUNT` and `PROJECT_ID` are read in both cases. Each run's annotations name the path it took.

### Setting up OIDC, and retiring the key

The one-time setup is step 10 of the [production runbook](../client-v2/docs/production-runbook.md#step-10-the-build-servers-releases-and-its-sign-in-to-gcp):
the role that lets the service account move traffic, the Workload Identity pool `github-server` and its provider,
the variable, the checks, and deleting the key.

The provider's condition admits only tokens from `master` of this repository, by its id: a workflow edited on a
branch gets no token, whatever it says, and neither does a **Server: deploy** run dispatched from a branch, so once the
variable is set, deploys start from `master`. Until `GCP_KEY` is deleted, the key path has no such limit: a
workflow file on a branch can read the secret. After the key is deleted, drop the key path from `gcp-auth` and the
`GCP_KEY` row from `server/README.md`.
