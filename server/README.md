# Server

Anything that can be done client-side should be done client-side.

Ideally this server shouldn't exist and everything should be done on clients but unfortunately it's not yet possible to build programs on browsers with the current tooling. This is more of a `rustc` issue and progress is being made in:

- https://github.com/rust-lang/miri/issues/722.
- https://github.com/bytecodealliance/wasmtime/issues/2566

## Setup

The easiest way to run the server is via [Docker Compose](https://github.com/docker/compose):

```sh
docker compose -f ../compose.yaml --profile dev up server --build
```

This will:

1. Build the server from source
2. Start the server

See the [root README](../README.md#run-with-docker) for more options.

# Deployment

The server is deployed to **Google App Engine** as the `playground-server` service via [`.github/workflows/cicd.yml`](../.github/workflows/cicd.yml). A merge to `master` that changes this folder deploys a version, checks it and sends it all traffic. Tagged deploys are parked instead, and going live is a separate step. [Server release](../docs/server-release.md) describes both, and the rollback.

## Versioning

A merged change needs no tag: its version is named after the commit. To park a version under a tag, tag a commit on `master`, push the tag, and run **Actions → Server: deploy → Run workflow**, which fails if this folder has changed since the latest tag. Its App Engine version is the tag with periods replaced by dashes (e.g. `1.2.3` → `1-2-3`).

## Required GitHub secrets

| Secret            | Purpose                                          |
| ----------------- | ------------------------------------------------ |
| `GCP_KEY`         | Service-account JSON for `google-github-actions/auth`. |
| `SERVICE_ACCOUNT` | Service-account email used by `gcloud config`.   |
| `PROJECT_ID`      | GCP project that owns the App Engine app.       |

Repository variable `GCP_WORKLOAD_IDENTITY_PROVIDER`: set, deploys and releases sign in through OIDC and ignore `GCP_KEY`; see [Server release](../docs/server-release.md).

Every runtime setting has a default in [`src/config.rs`](src/config.rs); [`app.yaml`](app.yaml) sets the ones production overrides.
