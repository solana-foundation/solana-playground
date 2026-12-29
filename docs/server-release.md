# Server release

How a deployed version of the server goes live, how to roll it back, and how the workflows reach GCP. Covers the App Engine service `playground-server` only; the client rolls back in Vercel.

## Going live and rolling back

**A merge that changes `server/` goes live on its own.** **Server: deploy** ([cicd.yml](../.github/workflows/cicd.yml)) deploys a version named `m-<commit>-<attempt>`, checks it while it has no traffic, and then runs **Server: release**. Before traffic moves, the version must:

- have [API keys](#the-servers-api-keys). Without them the run fails and the version stays parked;
- pass [check-health.mjs](../client-v2/scripts/lib/release/check-health.mjs) on its own URL. A version that fails is stopped, so a rollback cannot pick it.

When `master` already holds a newer server change, the run passes with a notice and moves nothing: the newer change's run releases it. If that newer run fails, fix it or release a parked version by hand.

**Everything else only parks a version:** a push of a tagged commit that leaves `server/` alone, and **Server: deploy** run by hand. The manual run builds `master` and names the version after the latest tag, so it fails when `server/` has changed since that tag: tag the commit first.

After a merge's release, the run tags the commit `server-<version>`, so `git tag --list 'server-m-*'` lists what went live. A rollback goes by App Engine's versions and needs no tag; a manual deploy ignores these tags.

To release a parked version, or to roll back, use **Actions → Server: release → Run workflow** on `master` ([server-release.yml](../.github/workflows/server-release.yml)):

| `version` input | What the run does |
| --------------- | ----------------- |
| `1.2.3` or `1-2-3` | Sends all traffic to that version. |
| empty | Rolls back: sends all traffic to the newest serving version created before the live one. |

App Engine does not record which versions were ever live, so an empty input goes by creation time. A version that was parked and never went live counts, and a second rollback goes further back rather than undoing the first. If a bad version sits between the two, name the version you want.

A rollback lasts until the next merge that changes `server/`, which goes live as usual. Revert the bad change on `master` as well.

Each running version costs an instance. After a merge's release, the run stops the versions of earlier merges and keeps the one that was live before, so a rollback needs no build. For a fault that version has too, merge a fix. A version made by hand is never stopped: stop it yourself when no rollback needs it (`gcloud app versions stop <version> --service=playground-server`).

Dispatched from another branch, or in a fork such as `hoodieshq/solana-playground`, the run fails and moves nothing. In a fork, **Server: deploy** deploys nothing either: a push passes with a notice, a dispatch fails. Release runs wait for each other, and a waiting one still runs, so cancel one you no longer want.

The run changes nothing and fails when the version is unknown or not serving, when the input is malformed, when there is nothing older to roll back to, or when an empty input meets split traffic. After a move it reads the traffic back and fails unless the target holds all of it. Its job summary shows the version before (`split` if traffic was divided) and the target, written before traffic moves, so a run that fails afterwards still names the version to go back to. Split traffic is listed with its shares. A run that fails after choosing its target also lists where traffic is now, since a failed move may still have taken.

The steps do not touch the database or anything else: a rollback returns the code, not the data. It also brings back the API keys that version was deployed with, or none: see [the next section](#the-servers-api-keys).

## The server's API keys

App Engine gives each version only the variables of the `app.yaml` it was deployed with, so keys set on one version by hand are gone from the next. **Server: deploy** therefore reads them from Secret Manager on every deploy and adds them, as `PG_API_KEYS`, to the runner's copy of `app.yaml`. gcloud uploads that file with the source, so anyone who can read the project's staging bucket can read the keys. `KEYS_SECRET` in [cicd.yml](../.github/workflows/cicd.yml) names the secret, in the server's GCP project; the repository variable `BUILD_SERVER_API_KEYS_SECRET` overrides it.

A secret that is missing, empty, or closed to the deploy account does not fail the deploy of a new version, which takes no traffic. It does stop the run when the version already has keys, or when App Engine does not say: a run started by hand deploys the latest tag again, which may be the live version, and would take its keys away. The summary of every deploy says whether the version has keys, and the run fails when it passed keys and App Engine does not confirm that the version has them. A merge's release stops there; a release by hand does not check. **Do not release, or roll back to, a version without keys**: its `/build` and `/deploy` answer anyone who knows its address. A version deployed before a key was revoked still accepts that key, so after a revocation roll back only to a version deployed since.

Setup, once, by someone with rights on the server's project (`SERVER_PROJECT_ID` and `SERVER_SA` as in [step 10 of the runbook](../client-v2/docs/production-runbook.md#step-10-the-build-servers-releases-and-its-sign-in-to-gcp)). `<secret>` is the name `KEYS_SECRET` resolves to, and `<keys file>` holds the list. Its format, and what to set on Vercel first, are in the `PG_API_KEYS` row of [the runbook](../client-v2/docs/production-runbook.md#outside-vercel):

```sh
gcloud services enable secretmanager.googleapis.com --project="$SERVER_PROJECT_ID"
gcloud secrets create <secret> --project="$SERVER_PROJECT_ID" --replication-policy=automatic --data-file=<keys file>
gcloud secrets add-iam-policy-binding <secret> --project="$SERVER_PROJECT_ID" \
  --member="serviceAccount:$SERVER_SA" --role=roles/secretmanager.secretAccessor
```

If the secret exists already, only the last command is needed. To add or revoke a key, add a secret version with the whole new list (`gcloud secrets versions add <secret> --project="$SERVER_PROJECT_ID" --data-file=<keys file>`), then deploy and release: a running version keeps the keys it was deployed with. Anyone who can view the version's configuration in App Engine can read the value.

## Signing in to GCP

Both workflows sign in through [gcp-auth](../.github/actions/gcp-auth/action.yml):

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
