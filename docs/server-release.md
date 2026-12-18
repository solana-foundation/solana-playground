# Server release

How a deployed version of the server goes live, how to roll it back, and how the workflows reach GCP. Covers the App Engine service `playground-server` only; the client rolls back in Vercel.

## Going live and rolling back

A tagged commit on `master` deploys a parked version with no traffic ([cicd.yml](../.github/workflows/cicd.yml)). Traffic moves only through **Actions → Server: release → Run workflow** on `master` ([server-release.yml](../.github/workflows/server-release.yml)):

| `version` input    | What the run does                                                                        |
| ------------------ | ---------------------------------------------------------------------------------------- |
| `1.2.3` or `1-2-3` | Sends all traffic to that version.                                                       |
| empty              | Rolls back: sends all traffic to the newest serving version created before the live one. |

App Engine does not record which versions were ever live, so an empty input goes by creation time. A version that was parked and never went live counts, and a second rollback goes further back rather than undoing the first. If a bad version sits between the two, name the version you want.

Dispatched from another branch, or in a fork such as `hoodieshq/solana-playground`, the run fails and moves nothing. In a fork, **Server: deploy** deploys nothing either: a push passes with a notice, a dispatch fails. GitHub keeps one waiting run per workflow, so a newer dispatch replaces a waiting one; run them one at a time.

The run changes nothing and fails when the version is unknown or not serving, when the input is malformed, when there is nothing older to roll back to, or when an empty input meets split traffic. After a move it reads the traffic back and fails unless the target holds all of it. Its job summary shows the version before (`split` if traffic was divided) and the target, written before traffic moves, so a run that fails afterwards still names the version to go back to. Split traffic is listed with its shares. A run that fails after choosing its target also lists where traffic is now, since a failed move may still have taken.

The steps do not touch the database or anything else: a rollback returns the code, not the data.

## After the move: smoke and checklist

A run that moved traffic, a rollback included, starts two jobs:

- **`smoke`** runs **Server: smoke** ([server-smoke.yml](../.github/workflows/server-smoke.yml)) against the new version.
- **`ticket`** files the release checklist as an Urgent Linear issue, "Server release smoke: `<version>`", in the Solana Playground project with `spg-deploy`, assigned to whoever ran the release when `LINEAR_ASSIGNEES` maps their GitHub login. Walk it ([testing.md, section 12](testing.md#12-server-release-smoke)) and close it. The job fails, after the move, when `LINEAR_API_KEY` is missing or Linear refuses the issue.

A run that changed nothing starts neither.

## Server smoke

**Server: smoke** checks the production build server end to end with no browser and no sign-in: it builds the Anchor template (`client-v2/src/frameworks/anchor/files/src/lib.rs`) with `POST /build`, downloads the binary with `GET /deploy/<uuid>`, deploys it to devnet and testnet with the Solana CLI the server's image pins, and closes the program to take the rent back. It runs on the schedule in [server-smoke.yml](../.github/workflows/server-smoke.yml), by hand, and from a release run, one run at a time ([server-smoke.mjs](../client-v2/scripts/server-smoke.mjs)).

| Result | When                                                                                                                                                                                                   | Run                   | Slack                   |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------- | ----------------------- |
| alert  | the build server failed or answered no binary; a cluster that answers refused the deploy twice                                                                                                         | red                   | `SLACK_ALERTS_CHANNEL`  |
| notice | a cluster did not answer; a smoke wallet holds less than a deploy needs, or less than `LOW_WATER_LAMPORTS` in server-smoke.mjs above it; a cluster has no keypair; a close failed and left rent behind | green, with a warning | `SLACK_NOTICES_CHANNEL` |
| ok     | everything passed                                                                                                                                                                                      | green                 | nothing                 |

Without `SLACK_BOT_TOKEN` or the channel, the report stays in the run's log and summary.

A run spends only fees, about 0.0022 SOL per cluster (measured on a local validator, 17 Dec 2026), since the closes return the rent; one deploy needs about 1.1 SOL while it runs. The public devnet and testnet RPCs no longer airdrop (they answer `410`, "The RPC faucet is closed on this cluster"), so fund each smoke wallet by hand from [faucet.solana.com](https://faucet.solana.com) or another wallet, with a few SOL; a notice asks for more before it runs dry. The job still asks the RPC for an airdrop each run, in case its faucet reopens.

Set in the repository's Actions settings:

| Name                                            | Kind               | What                                                                                                                                                                                                      |
| ----------------------------------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SMOKE_SERVER_URL`                              | variable, optional | A build server to check instead of production. Unset, the job signs in to GCP as the release does and checks `playground-server` at the URL App Engine gives, so no file in the repository names the host |
| `SMOKE_SERVER_API_KEY`                          | secret             | A key of the job's own, added to the server's `PG_API_KEYS`                                                                                                                                               |
| `SMOKE_DEVNET_KEYPAIR`, `SMOKE_TESTNET_KEYPAIR` | secret             | Each wallet's keypair, the JSON byte array `solana-keygen new` writes; one per cluster                                                                                                                    |
| `SMOKE_DEVNET_RPC_URL`, `SMOKE_TESTNET_RPC_URL` | variable, optional | An RPC to use instead of the public one                                                                                                                                                                   |
| `SLACK_BOT_TOKEN`                               | secret, optional   | A Slack app's bot token with `chat:write`, the app invited to both channels                                                                                                                               |
| `SLACK_ALERTS_CHANNEL`, `SLACK_NOTICES_CHANNEL` | variable, optional | Channel IDs                                                                                                                                                                                               |
| `LINEAR_API_KEY`                                | secret             | A Linear API key that can create issues in the team `HOO`                                                                                                                                                 |
| `LINEAR_ASSIGNEES`                              | variable, optional | JSON from GitHub login to Linear email, such as `{"octocat":"octo@example.com"}`                                                                                                                          |

Without `SMOKE_SERVER_API_KEY` the run fails, since the server refuses it. In a fork it passes with a notice and checks nothing.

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
